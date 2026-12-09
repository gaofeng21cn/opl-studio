import { chmod, lstat, unlink } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  isRawSessionIdentifier,
  readDesktopTrayActivity,
  resolveRecentThreadTitle,
  sanitizeThreadTitleText,
  threadId
} from "./tray.mjs";

const bridgeActions = new Set([
  "showWindow", "hideWindow", "newTask", "openRuntime", "openThread",
  "checkForUpdates", "restart", "quit", "openLinkSettings"
]);
const MAX_FRAME = 16 * 1024;

async function control(controlPath, request, signal) {
  if (signal?.aborted) {
    throw signal.reason ?? new Error("OPL Link control request aborted");
  }
  const info = await lstat(controlPath);
  if (!info.isSocket() || info.uid !== process.getuid() || (info.mode & 0o777) !== 0o600) {
    throw new Error("Private OPL Link control socket is unavailable");
  }
  if (signal?.aborted) {
    throw signal.reason ?? new Error("OPL Link control request aborted");
  }
  return new Promise((resolve, reject) => {
    const socket = createConnection({ path: controlPath, signal });
    let buffer = "";
    let settled = false;
    let onAbort;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (onAbort) signal?.removeEventListener?.("abort", onAbort);
      fn(value);
    };
    onAbort = () => {
      socket.destroy();
      finish(reject, signal?.reason ?? new Error("OPL Link control request aborted"));
    };
    signal?.addEventListener?.("abort", onAbort, { once: true });
    const read = line => {
      try {
        const reply = JSON.parse(line);
        if (reply.ok !== true) throw new Error(reply.code ?? "link_control_failed");
        finish(resolve, reply.value);
      } catch (error) { finish(reject, error); }
      socket.destroy();
    };
    socket.setEncoding("utf8");
    socket.once("connect", () => {
      if (!settled) socket.write(JSON.stringify(request) + "\n");
    });
    socket.on("data", chunk => {
      buffer += chunk;
      if (buffer.length > 1024 * 1024) {
        const err = new Error("OPL Link response exceeds the control limit");
        socket.destroy(err);
        finish(reject, err);
        return;
      }
      const newline = buffer.indexOf("\n");
      if (newline >= 0) read(buffer.slice(0, newline));
    });
    socket.once("end", () => read(buffer));
    socket.once("error", error => finish(reject, error));
    socket.once("close", () => finish(reject, new Error("OPL Link control socket closed")));
  });
}

export function projectRecentThreads(threads) {
  return threads.slice(0, 8).flatMap(thread => {
    const id = threadId(thread);
    if (!id) return [];
    const cleanTitle = sanitizeThreadTitleText(thread?.title);
    const validTitle = cleanTitle && !isRawSessionIdentifier(cleanTitle, id) ? cleanTitle : "";
    const cleanName = sanitizeThreadTitleText(thread?.name);
    const validName = cleanName && !isRawSessionIdentifier(cleanName, id) ? cleanName : "";
    const resolvedTitle = validTitle || validName || resolveRecentThreadTitle(thread);
    const workspaceRaw = typeof thread?.workspace === "string" && thread.workspace.trim()
      ? thread.workspace.trim()
      : typeof thread?.cwd === "string" && thread.cwd.trim()
        ? thread.cwd.trim()
        : "";
    return [{
      id,
      title: resolvedTitle ? resolvedTitle.slice(0, 256) : undefined,
      name: validName ? validName.slice(0, 256) : undefined,
      ...(workspaceRaw ? { workspace: workspaceRaw.slice(0, 512) } : {}),
      status: typeof thread.status === "string" ? thread.status : thread.status?.type
    }];
  });
}

async function removeStaleSocket(socketPath) {
  const info = await lstat(socketPath);
  if (!info.isSocket() || info.uid !== process.getuid()) return false;
  const error = await new Promise(resolve => {
    const socket = createConnection({ path: socketPath, signal: AbortSignal.timeout(500) });
    const done = value => { socket.destroy(); resolve(value); };
    socket.once("connect", () => done(null));
    socket.once("error", err => done(err));
    socket.once("close", () => done(null));
  });
  if (error?.code !== "ECONNREFUSED") return false;
  const current = await lstat(socketPath);
  if (current.dev !== info.dev || current.ino !== info.ino) return false;
  await unlink(socketPath);
  return true;
}

export function createOplAppBridge({
  dataDir, pid = process.pid, intervalMs = 3_000, activityTtlMs = 30_000, invokeHost, getWindow, actions,
  onCooperationChanged, env = process.env
}) {
  const directory = resolve(dataDir || env.OPL_LINK_HOST_DATA_DIR || join(homedir(), ".opl-link-host"));
  const controlPath = join(directory, "control.sock");
  const bridgeSocket = join(directory, "opl-app-bridge.sock");
  const clients = new Set();
  const lifetime = new AbortController();
  let server;
  let mounting;
  let tick;
  let closePromise;
  let yielded = false;
  let heartbeatSent = false;
  let activityRead;
  let activityFetchedAt = 0;
  let activityDirty = true;
  let activity = { recentThreads: [], runningCount: 0 };

  function setYielded(next) {
    if (yielded === next) return;
    yielded = next;
    onCooperationChanged?.(next);
  }

  function handleClient(socket) {
    clients.add(socket);
    socket.once("close", () => clients.delete(socket));
    socket.on("error", () => {});
    socket.setTimeout(4_000, () => socket.destroy());
    socket.setEncoding("utf8");
    let buffer = "";
    function read(chunk) {
      buffer += chunk;
      if (buffer.length > MAX_FRAME) {
        socket.destroy();
        return;
      }
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      socket.off("data", read);
      let request;
      try { request = JSON.parse(buffer.slice(0, newline)); } catch {}
      const action = request?.action;
      const id = request?.threadId;
      if (!bridgeActions.has(action) || typeof actions?.[action] !== "function" ||
          (action === "openThread" && (typeof id !== "string" || !id.trim()))) {
        socket.end(JSON.stringify({ ok: false, code: "invalid_opl_app_action", message: "Invalid OPL App action" }));
        return;
      }
      // A check for updates may open a dialog. Acknowledge dispatch without waiting for user interaction.
      socket.end(JSON.stringify({ ok: true, value: {} }));
      void Promise.resolve().then(() => {
        if (lifetime.signal.aborted) return;
        return action === "openThread" ? actions.openThread(id) : actions[action]();
      }).catch(() => {});
    }
    socket.on("data", read);
  }

  async function unmount() {
    const mounted = server;
    if (!mounted) return;
    server = undefined;
    for (const socket of clients) socket.destroy();
    await new Promise(resolve => mounted.close(resolve));
  }

  async function mount() {
    // Node's Unix listener has no peer-credential API. The owner-only directory
    // also prevents access during the interval between listen and chmod.
    const dir = await lstat(directory);
    if (!dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o077) !== 0) {
      throw new Error("OPL Link data directory must be private");
    }
    const mounted = createServer(handleClient);
    const listen = () => new Promise((resolve, reject) => {
      mounted.once("error", reject);
      mounted.listen(bridgeSocket, () => { mounted.off("error", reject); resolve(); });
    });
    try { await listen(); }
    catch (error) {
      if (error.code !== "EADDRINUSE" || !await removeStaleSocket(bridgeSocket)) throw error;
      await listen();
    }
    server = mounted;
    await chmod(bridgeSocket, 0o600);
  }

  function runActivityRead() {
    activityRead ??= readDesktopTrayActivity(invokeHost).then(value => {
      activity = value;
      activityFetchedAt = Date.now();
      activityDirty = false;
    }).catch(() => {}).finally(() => {
      activityRead = undefined;
    });
    return activityRead;
  }

  async function poll() {
    try {
      if (!server) {
        const status = await control(controlPath, { command: "status" },
          AbortSignal.any([lifetime.signal, AbortSignal.timeout(500)]));
        if (status?.running !== true || lifetime.signal.aborted) return;
        mounting = mount();
        try { await mounting; } finally { mounting = undefined; }
      }
      const needsActivityRefresh = activityDirty || !activityFetchedAt || (Date.now() - activityFetchedAt >= activityTtlMs);
      if (needsActivityRefresh) {
        // Keep heartbeats responsive while a Host state read is in flight.
        const reading = runActivityRead();
        let timer;
        try {
          await Promise.race([reading, new Promise(resolve => { timer = setTimeout(resolve, 500); })]);
        } finally { clearTimeout(timer); }
      }
      if (lifetime.signal.aborted) return;
      heartbeatSent = true;
      const reply = await control(controlPath, {
        command: "oplAppHeartbeat",
        pid,
        runningCount: activity.runningCount,
        windowVisible: Boolean(getWindow()?.isVisible()),
        recentThreads: projectRecentThreads(activity.recentThreads),
        bridgeSocket
      }, AbortSignal.any([lifetime.signal, AbortSignal.timeout(1_000)]));
      if (lifetime.signal.aborted) return;
      const menu = reply?.menuBar;
      setYielded(Boolean(menu?.active && menu.singleIconCooperation && !menu.hidden));
    } catch {
      if (lifetime.signal.aborted) return;
      setYielded(false);
      await unmount();
    }
  }

  function schedulePoll() {
    if (lifetime.signal.aborted) return;
    tick ??= poll().finally(() => { tick = undefined; });
  }

  const timer = setInterval(schedulePoll, intervalMs);
  timer.unref();
  schedulePoll();

  return {
    invalidateActivity() {
      activityDirty = true;
    },
    close() {
      closePromise ??= (async () => {
        clearInterval(timer);
        lifetime.abort();
        await Promise.all([mounting?.catch(() => {}), tick?.catch(() => {})]);
        await Promise.all([
          heartbeatSent
            ? control(controlPath, { command: "oplAppDisconnect", pid }, AbortSignal.timeout(500)).catch(() => {})
            : undefined,
          unmount()
        ]);
      })();
      return closePromise;
    }
  };
}
