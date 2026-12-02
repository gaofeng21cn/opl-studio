import { execFile, spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, stat } from "node:fs/promises";
import { createConnection } from "node:net";
import { homedir, hostname } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { ThreadAdapterError } from "@gaofeng21cn/opl-host-contracts/thread-error";

const run = promisify(execFile);
const schema = "opl_link_studio_wire.v2";
const CONTROL_TIMEOUT_MS = 4_000;
const SERVICE_TIMEOUT_MS = 15_000;
const offline = new Set(["ENOENT", "ECONNREFUSED", "ECONNRESET", "ENOTDIR",
  "link_control_socket_invalid", "link_control_unavailable", "link_daemon_not_running"]);
const unsupported = new Set(["invalid_link_control", "link_control_unknown_command"]);
const internetStates = new Set(["disabled", "account_required", "connecting", "reconnecting", "ready", "error"]);
const fail = (code, message, status = 503) => new ThreadAdapterError(code, message, {}, status);

async function callSocket(socketPath, request, timeoutMs) {
  const info = await lstat(socketPath);
  if (!info.isSocket() || (info.mode & 0o777) !== 0o600 ||
      (process.platform !== "win32" && info.uid !== process.getuid())) {
    throw fail("link_control_socket_invalid", "Private OPL Link control socket is unavailable");
  }
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    let buffer = "";
    const timer = setTimeout(() => socket.destroy(fail("link_control_timeout", "OPL Link control request timed out", 504)), timeoutMs);
    const read = line => {
      try { resolve(JSON.parse(line)); }
      catch { reject(fail("link_control_invalid_response", "OPL Link returned an invalid response", 502)); }
      socket.destroy();
    };
    socket.setEncoding("utf8");
    socket.once("connect", () => socket.write(JSON.stringify(request) + "\n"));
    socket.on("data", chunk => {
      buffer += chunk;
      if (buffer.length > 1024 * 1024) {
        socket.destroy(fail("link_control_invalid_response", "OPL Link response exceeds the control limit", 502));
        return;
      }
      const newline = buffer.indexOf("\n");
      if (newline >= 0) read(buffer.slice(0, newline));
    });
    socket.once("end", () => {
      if (buffer) read(buffer);
      else reject(fail("link_control_unavailable", "OPL Link closed the control socket"));
    });
    socket.once("error", reject);
    socket.once("close", () => clearTimeout(timer));
  });
}

async function firstMatch(paths, matches) {
  for (const candidate of new Set(paths.filter(Boolean))) {
    if (await matches(candidate).catch(() => false)) return candidate;
  }
  return null;
}

function internetStatus(value) {
  const relay = value?.relay ?? value?.internet ?? value;
  const status = relay?.status ?? "disabled";
  const enabled = Boolean(value?.remoteEnabled ?? relay?.enabled ??
    (status !== "disabled" && status !== "stopped"));
  return {
    status: internetStates.has(status) ? status : status === "stopped" ? "disabled" : "error",
    enabled,
    ...(relay?.reasonCode ? { reasonCode: relay.reasonCode } : {})
  };
}

export async function findOplBinary(env = process.env, home = env.HOME || homedir(), platform = process.platform) {
  const pathDirs = (env.PATH || "").split(delimiter).filter(Boolean);
  const binNames = platform === "win32" ? ["opl.cmd", "opl.exe", "opl"] : ["opl"];
  const extraDirs = home ? [
    join(home, ".opl", "bin"),
    join(home, ".opl", "one-person-lab", "bin"),
    ...(platform === "darwin" ? [
      join(home, "Library", "Application Support", "OPL", "runtime", "current", "bin"),
      join(home, "Library", "Application Support", "opl-studio", "runtime", "current", "bin")
    ] : [])
  ] : [];
  const candidates = [
    env.OPL_LINK_OPL_BIN,
    env.OPL_BIN,
    env.OPL_FRAMEWORK_BIN,
    ...[...pathDirs, ...extraDirs].flatMap(dir => binNames.map(name => join(dir, name)))
  ];
  return firstMatch(candidates, async candidate => {
    if (!(await stat(candidate)).isFile()) return false;
    await access(candidate, constants.X_OK);
    return true;
  });
}

export async function resolveOplStateDir(env = process.env, home = env.HOME || homedir(), platform = process.platform) {
  if (env.OPL_STATE_DIR) return env.OPL_STATE_DIR;
  if (env.OPL_DATA_DIR || !home || platform !== "darwin") return null;
  const candidate = join(home, "Library", "Application Support", "OPL", "state");
  return (await stat(candidate).then(info => info.isDirectory(), () => false)) ? candidate : null;
}

export function createLinkHostClient({
  env = process.env, dataDir, appPaths, invokeControl, controlCall = callSocket
} = {}) {
  const home = env.HOME || homedir();
  const directory = resolve(dataDir || env.OPL_LINK_HOST_DATA_DIR || join(home, ".opl-link-host"));
  const socketPath = join(directory, "control.sock");
  const servicePlist = process.platform === "darwin"
    ? join(home, "Library", "LaunchAgents", "com.onepersonlab.link-host.plist")
    : process.platform === "linux"
      ? join(env.XDG_CONFIG_HOME || join(home, ".config"), "systemd", "user", "opl-link-host.service")
      : null;

  async function resolveServiceEnv() {
    const [oplBin, stateDir] = await Promise.all([
      env.OPL_LINK_OPL_BIN ? Promise.resolve(env.OPL_LINK_OPL_BIN) : findOplBinary(env, home, process.platform),
      resolveOplStateDir(env, home, process.platform)
    ]);
    return {
      ...env,
      OPL_LINK_HOST_DATA_DIR: directory,
      ...(oplBin && !env.OPL_LINK_OPL_BIN ? { OPL_LINK_OPL_BIN: oplBin } : {}),
      ...(stateDir && !env.OPL_STATE_DIR ? { OPL_STATE_DIR: stateDir } : {})
    };
  }

  async function call(command, payload = {}, timeoutMs = CONTROL_TIMEOUT_MS) {
    let reply;
    const request = { ...payload, command };
    try {
      if (invokeControl) return await invokeControl(directory, request, timeoutMs);
      reply = await controlCall(socketPath, request, timeoutMs);
    } catch (error) {
      if (offline.has(error?.code)) throw fail("link_control_unavailable", "OPL Link Host is offline");
      throw error;
    }
    if (reply?.ok === true) return reply.value;
    if (reply?.ok === false) {
      const status = reply.httpStatus;
      throw fail(reply.code || "link_control_failed", reply.message || "OPL Link control request failed",
        Number.isInteger(status) && status >= 400 && status <= 599 ? status : 503);
    }
    throw fail("link_control_invalid_response", "OPL Link returned an invalid response", 502);
  }

  async function probeStatus({ timeoutMs } = {}) {
    try {
      const status = await call("status", {}, timeoutMs);
      return status?.running === true ? status : null;
    } catch (error) {
      if (offline.has(error?.code)) return null;
      // A daemon that already owns the socket may still be initializing.
      if (error?.code === "link_control_starting") return { running: true, ready: false };
      throw error;
    }
  }

  function findMenuBarApp() {
    return firstMatch([env.OPL_LINK_MENUBAR_APP, ...(appPaths ?? [
      join(home, "Applications", "OPL Link.app"), "/Applications/OPL Link.app"
    ])], async candidate => (await stat(candidate)).isDirectory());
  }

  function findCli() {
    const binPaths = (env.PATH || "").split(delimiter).filter(Boolean);
    return firstMatch([
      env.OPL_LINK_HOST_BIN,
      ...[...binPaths, join(home, ".local", "bin"), join(home, ".npm-global", "bin"),
        "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map(dir => join(dir, "opl-link-host"))
    ], async candidate => {
      if (!(await stat(candidate)).isFile()) return false;
      await access(candidate, constants.X_OK);
      return true;
    });
  }

  function serviceIsInstalled() {
    return servicePlist ? stat(servicePlist).then(info => info.isFile(), () => false) : false;
  }

  async function detectInstallation() {
    const [menuBarApp, cli, serviceInstalled, dataDirExists] = await Promise.all([
      findMenuBarApp(),
      findCli(),
      serviceIsInstalled(),
      stat(directory).then(info => info.isDirectory(), () => false)
    ]);
    return { servicePlist, serviceInstalled, dataDir: directory, dataDirExists, menuBarApp,
      menuBarInstalled: Boolean(menuBarApp), cli, cliAvailable: Boolean(cli) };
  }

  async function readDevices(status) {
    status ??= await call("status");
    const name = status.hostName || hostname();
    // The initial standalone CLI reports only a device count from status.
    const devices = status.devices ?? (typeof status.pairedDevices === "number"
      ? (await call("devices")).devices : []);
    return {
      schema,
      host: { id: name, name },
      endpoint: status.direct ?? null,
      internet: {
        ...internetStatus(status),
        enabled: Boolean(status.remoteEnabled)
      },
      devices: Array.isArray(devices) ? devices : [],
      hostMode: "standalone",
      harnesses: status.harnesses ?? [],
      service: status.service ?? { installed: false, active: false },
      menuBar: {
        installed: status.menuBar?.installed ?? Boolean(await findMenuBarApp()),
        active: Boolean(status.menuBar?.active),
        singleIconCooperation: Boolean(status.config?.singleIconCooperation ?? true),
        hidden: Boolean(status.menuBar?.hidden)
      },
      account: status.account
    };
  }

  async function runService(cli, action) {
    const serviceEnv = await resolveServiceEnv();
    const { stdout } = await run(cli, ["service", action, "--data-dir", directory], { env: serviceEnv, timeout: SERVICE_TIMEOUT_MS });
    return JSON.parse(stdout);
  }

  async function serviceAction({ action }) {
    try { return await call("serviceAction", { action }, SERVICE_TIMEOUT_MS); }
    catch (error) {
      if (!offline.has(error.code) && !unsupported.has(error.code)) throw error;
      const cli = await findCli();
      if (!cli) throw error;
      return runService(cli, action);
    }
  }

  async function launchMenuBarApp() {
    if (process.platform !== "darwin") return { launched: false };
    const [app, serviceEnv] = await Promise.all([findMenuBarApp(), resolveServiceEnv()]);
    const args = [
      "--env", `OPL_LINK_HOST_DATA_DIR=${directory}`,
      ...(serviceEnv.OPL_LINK_OPL_BIN ? ["--env", `OPL_LINK_OPL_BIN=${serviceEnv.OPL_LINK_OPL_BIN}`] : []),
      ...(serviceEnv.OPL_STATE_DIR ? ["--env", `OPL_STATE_DIR=${serviceEnv.OPL_STATE_DIR}`] : []),
      ...(app ? ["-a", app] : ["opllink-menubar://show"])
    ];
    try {
      await run("/usr/bin/open", args, { env: serviceEnv, timeout: CONTROL_TIMEOUT_MS });
      return { launched: true };
    } catch (error) {
      if (!app) return { launched: false };
      throw error;
    }
  }

  async function startStandaloneDaemon({ installService = false } = {}) {
    const installation = await detectInstallation();
    if (process.platform === "darwin" && installation.menuBarInstalled) {
      await launchMenuBarApp();
      if (installService) {
        const status = await waitForStatus();
        if (!status) throw fail("link_standalone_start_timeout", "OPL Link Host did not come online");
        if (!status.service?.installed && !installation.serviceInstalled) {
          await serviceAction({ action: "install" });
        }
      }
      return { launched: true };
    }
    if (installation.cli) {
      if (installService) await runService(installation.cli, installation.serviceInstalled ? "start" : "install");
      else {
        const serviceEnv = await resolveServiceEnv();
        await new Promise((resolve, reject) => {
          const child = spawn(installation.cli, ["start", "--data-dir", directory], {
            env: serviceEnv, detached: true, stdio: "ignore"
          });
          child.once("error", reject);
          child.once("spawn", () => { child.unref(); resolve(); });
        });
      }
      return { launched: true };
    }
    throw fail("link_standalone_unavailable", "Install OPL Link before starting its background service");
  }

  async function waitForStatus(timeoutMs = 3_000, { running = true, serviceUninstalled = false } = {}) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const status = await probeStatus({ timeoutMs: Math.min(300, deadline - Date.now()) }).catch(error => {
        if (error.code !== "link_control_timeout") throw error;
      });
      if (running && status?.running && status.ready !== false) return status;
      if (!running && status === null && (!serviceUninstalled || !await serviceIsInstalled())) return null;
      await delay(Math.max(0, Math.min(100, deadline - Date.now())));
    }
    return undefined;
  }

  return {
    probeStatus,
    detectInstallation,
    readDevices,
    enableInternet: async () => internetStatus(await call("enableRemote")),
    disableInternet: async () => internetStatus(await call("disableRemote")),
    reconnectInternet: async () => internetStatus(await call("reconnectRemote")),
    createPairing: async () => ({ ...await call("pair"), schema }),
    async revokeDevice({ id }) {
      await call("revoke", { id });
      return { id, revoked: true };
    },
    setHarnesses: ({ harnesses }) => call("setHarnesses", { harnesses }),
    setPreferences: ({ singleIconCooperation }) => call("setPreferences", { singleIconCooperation }),
    authorizeAccount: ({ mode }) => call("authorizeAccount", { mode }, mode === "reuse_opl" ? 75_000 : 15_000),
    serviceAction,
    oplAppHeartbeat: payload => call("oplAppHeartbeat", payload),
    oplAppDisconnect: payload => call("oplAppDisconnect", payload, 500),
    launchMenuBarApp,
    startStandaloneDaemon,
    waitForStatus,
    async shutdown() {
      try { return await call("shutdown"); }
      catch (error) {
        // Launchd or systemd may already be stopping the daemon after uninstall.
        if (!offline.has(error.code) && error.code !== "link_control_starting") throw error;
      }
    }
  };
}
