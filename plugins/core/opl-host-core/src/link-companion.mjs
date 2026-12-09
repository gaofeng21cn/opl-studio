import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { writeFileAtomic } from "@deepseek-ai/dsh-atomic-write";
import { ThreadAdapterError } from "@gaofeng21cn/opl-host-contracts/thread-error";
import { createWebUiAuth } from "@gaofeng21cn/opl-host-kit/webui-auth";
import {
  createLinkCompanion as createUnifiedLinkCompanion,
  DEVICE_STATE,
  LINK_METHODS,
  LINK_SCHEMA,
  LinkError,
  MultiHarnessRouter,
  readDeviceState
} from "../../../../vendor/opl-link-host/embedded.mjs";
import { StudioAgyHarnessAdapter, StudioCodexHarnessAdapter } from "./studio-link-adapters.mjs";

export { LINK_SCHEMA, LINK_METHODS };

const MAX_CONTROL_BODY = 16 * 1024;
const fail = (code, message, status = 400) => new ThreadAdapterError(code, message, {}, status);
const record = (value) => value && typeof value === "object" && !Array.isArray(value);
const isLoopback = (host) => ["127.0.0.1", "::1", "[::1]", "localhost", "::ffff:127.0.0.1"].includes(host);

function string(value, name, max = 8192) {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0")) {
    throw fail("invalid_link_request", `${name} is invalid`);
  }
  return value.trim();
}

function endpointUrl(value, allowLoopback) {
  let url;
  try { url = new URL(string(value, "endpoint")); }
  catch { throw fail("invalid_link_endpoint", "Enter a trusted HTTPS address for this OPL App"); }
  if (url.username || url.password || url.search || url.hash || !url.hostname ||
    (url.protocol !== "https:" && !(allowLoopback && url.protocol === "http:" && isLoopback(url.hostname)))) {
    throw fail("invalid_link_endpoint", "OPL Link requires HTTPS with system-trusted certificates");
  }
  url.pathname = url.pathname.replace(/\/+$/, "") + "/";
  return url.href;
}

function sendJson(res, status, value) {
  const json = Buffer.from(JSON.stringify(value), "utf8");
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  });
  res.end(json);
}

async function readJson(req, limit = MAX_CONTROL_BODY) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw fail("link_request_too_large", "Request exceeds the upload limit", 413);
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    if (!record(value)) throw new Error();
    return value;
  } catch {
    throw fail("invalid_link_json", "Request must be a JSON object");
  }
}

async function migrateLegacyDeviceStore(legacyFile, targetFile) {
  if (fs.existsSync(targetFile) || !fs.existsSync(legacyFile)) return;
  try {
    const parsed = JSON.parse(await readFile(legacyFile, "utf8"));
    if (parsed?.schema !== "opl_link_host_devices.v1" || typeof parsed.hostId !== "string" ||
      !Array.isArray(parsed.devices) || !Array.isArray(parsed.operations)) {
      return;
    }
    await writeFileAtomic(targetFile, JSON.stringify(parsed), { mode: 0o600, dirMode: 0o700 });
  } catch {
    // Ignore corrupt legacy file and start clean if needed.
  }
}

function readSavedHarnessIds(file) {
  try {
    if (!fs.existsSync(file)) return undefined;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed?.schema !== "opl_link_embedded_harnesses.v1" || !Array.isArray(parsed.enabledHarnesses)) {
      return undefined;
    }
    return parsed.enabledHarnesses.filter((id) => typeof id === "string" && id.trim());
  } catch {
    return undefined;
  }
}

function readSavedApprovalMode(file) {
  try {
    if (!fs.existsSync(file)) return "auto";
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed?.approvalMode === "manual" ? "manual" : "auto";
  } catch {
    return "auto";
  }
}

/** Unified embedded OPL Link companion backed by @one-person-lab/opl-link-host. */
export async function createLinkCompanion({
  hostCore,
  env = process.env,
  webAuth,
  now = () => Date.now(),
  heartbeatMs = 15_000,
  internet
} = {}) {
  const root = path.join(env.OPL_DATA_DIR ?? os.homedir(), ".opl-studio");
  const dataDir = env.OPL_LINK_COMPANION_DATA_DIR?.trim()
    ? path.resolve(env.OPL_LINK_COMPANION_DATA_DIR.trim())
    : path.join(root, "link-companion");
  const legacyStoreFile = env.OPL_LINK_DEVICES_FILE ?? path.join(root, "link-devices.json");
  const targetStoreFile = path.join(dataDir, DEVICE_STATE);
  const harnessesFile = path.join(dataDir, "link-embedded-harnesses.json");
  const preferencesFile = path.join(dataDir, "link-embedded-preferences.json");
  await migrateLegacyDeviceStore(legacyStoreFile, targetStoreFile);

  const allowLoopback = env.OPL_LINK_ALLOW_LOOPBACK_HTTP === "1";
  const trustProxy = env.OPL_LINK_TRUST_PROXY === "1" || env.OPL_WEBUI_TRUST_PROXY === "1" || env.OPL_WEBUI_DEPLOYMENT_MODE === "cloud";
  const auth = webAuth ?? await createWebUiAuth({ env });
  const hostName = env.OPL_LINK_HOST_NAME || os.hostname();
  const hostPlatform = env.OPL_LINK_HOST_PLATFORM || process.platform;
  const hostCwd = hostCore?.codex?.transport?.cwd ?? hostCore?.transport?.cwd ?? process.cwd();

  let approvalMode = readSavedApprovalMode(preferencesFile);
  const codexAdapter = new StudioCodexHarnessAdapter(hostCore);
  const agyAdapter = new StudioAgyHarnessAdapter(hostCore);
  codexAdapter.setApprovalMode(approvalMode);
  agyAdapter.setApprovalMode(approvalMode);
  const savedHarnesses = readSavedHarnessIds(harnessesFile);
  const supportedIds = new Set(["codex", "antigravity-cli"]);
  const initialEnabled = savedHarnesses?.filter((id) => supportedIds.has(id));

  const router = new MultiHarnessRouter(
    [codexAdapter, agyAdapter],
    hostCwd,
    initialEnabled
  );
  await router.start();

  const direct = env.OPL_LINK_PUBLIC_URL
    ? { endpoint: endpointUrl(env.OPL_LINK_PUBLIC_URL, allowLoopback), debugLoopback: allowLoopback }
    : undefined;

  const existingState = await readDeviceState(dataDir).catch(() => undefined);
  const normalizedInternet = internet ? {
    status: () => internet.status?.(),
    createInvitation: () => internet.createInvitation(),
    revoke: (id) => internet.revoke?.(id),
    sendPush: typeof internet.sendPush === "function" ? (delivery) => internet.sendPush(delivery) : undefined,
    identityDescriptor: () => {
      const descriptor = typeof internet.identityDescriptor === "function" ? internet.identityDescriptor() : undefined;
      const deviceId = typeof descriptor?.deviceId === "string" && descriptor.deviceId.trim()
        ? descriptor.deviceId.trim()
        : (existingState?.hostId ?? "");
      return deviceId ? { ...descriptor, deviceId } : undefined;
    },
    isRemoteAccessEnabled: () => (
      typeof internet.isRemoteAccessEnabled === "function"
        ? internet.isRemoteAccessEnabled()
        : internet.status?.()?.enabled !== false
    ),
    verifyAccountGrant: (ctx) => (
      typeof internet.verifyAccountGrant === "function"
        ? internet.verifyAccountGrant(ctx)
        : Promise.reject(fail("link_device_unauthorized", "Account discovery is unavailable", 403))
    )
  } : undefined;
  const effectiveInternet = normalizedInternet && normalizedInternet.identityDescriptor()
    ? normalizedInternet
    : normalizedInternet
      ? {
          ...normalizedInternet,
          identityDescriptor: () => ({ deviceId: existingState?.hostId ?? hostName })
        }
      : undefined;

  function assertDirectChannel(req) {
    if (req.headers.origin) {
      let origin;
      try { origin = new URL(req.headers.origin); }
      catch { throw new LinkError("link_origin_rejected", "Untrusted origin", 403); }
      const expected = new Set([`http://${req.headers.host}`, `https://${req.headers.host}`]);
      if (env.OPL_LINK_PUBLIC_URL) expected.add(new URL(endpointUrl(env.OPL_LINK_PUBLIC_URL, allowLoopback)).origin);
      if (!expected.has(origin.origin)) throw new LinkError("link_origin_rejected", "Untrusted origin", 403);
    }
    const incoming = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const forwarded = req.headers["x-forwarded-proto"];
    if (req.socket?.encrypted === true || (trustProxy && forwarded === "https")) return;
    if (allowLoopback && isLoopback(req.socket?.remoteAddress) && isLoopback(incoming.hostname) && !forwarded) return;
    throw new LinkError("link_https_required", "OPL Link requires a trusted HTTPS connection", 403);
  }

  function assertOrigin(req) {
    if (!req.headers.origin) return;
    let origin;
    try { origin = new URL(req.headers.origin); }
    catch { throw fail("link_origin_rejected", "Untrusted origin", 403); }
    const expected = new Set([`http://${req.headers.host}`, `https://${req.headers.host}`]);
    if (env.OPL_LINK_PUBLIC_URL) expected.add(new URL(endpointUrl(env.OPL_LINK_PUBLIC_URL, allowLoopback)).origin);
    if (!expected.has(origin.origin)) throw fail("link_origin_rejected", "Untrusted origin", 403);
  }

  function requireDesktop(req, csrf = false) {
    assertOrigin(req);
    if (req.headers.authorization) throw fail("link_desktop_session_required", "Use the desktop session to manage devices", 403);
    if (!auth.enabled) {
      const incoming = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
      if (!isLoopback(req.socket?.remoteAddress) || !isLoopback(incoming.hostname) ||
        req.headers["x-forwarded-proto"] || req.headers["x-forwarded-host"]) {
        throw fail("link_desktop_session_required", "Sign in to the desktop WebUI first", 401);
      }
    }
    const result = auth.requireSession(req, { csrf });
    if (!result.ok) throw fail(result.code, result.message, result.status);
  }

  const companion = await createUnifiedLinkCompanion({
    hostCore: router,
    dataDir,
    now,
    heartbeatMs,
    direct,
    internet: effectiveInternet,
    hostName,
    platform: hostPlatform,
    enableDesktopBridge: false,
    allowDirectEndpoint: allowLoopback,
    assertDirectChannel
  });

  const securePeers = new WeakMap();
  let closed = false;

  async function createPairing({ endpoint } = {}) {
    if (closed) throw fail("link_host_closed", "The desktop App is closing", 503);
    const resolvedEndpoint = endpoint !== undefined
      ? endpointUrl(endpoint, allowLoopback)
      : (!internet ? endpointUrl(env.OPL_LINK_PUBLIC_URL, allowLoopback) : undefined);
    return companion.createPairing(resolvedEndpoint ? { endpoint: resolvedEndpoint } : undefined);
  }

  function readDevices() {
    return {
      ...companion.readDevices(),
      harnesses: router.harnesses(),
      approvalMode
    };
  }

  async function setPreferences({ approvalMode: nextApprovalMode, singleIconCooperation } = {}) {
    if (nextApprovalMode !== undefined) {
      if (nextApprovalMode !== "auto" && nextApprovalMode !== "manual") {
        throw fail("invalid_link_request", "approvalMode must be 'auto' or 'manual'");
      }
      approvalMode = nextApprovalMode;
      codexAdapter.setApprovalMode(approvalMode);
      agyAdapter.setApprovalMode(approvalMode);
      await writeFileAtomic(
        preferencesFile,
        JSON.stringify({ schema: "opl_link_embedded_preferences.v1", approvalMode }, null, 2) + "\n",
        { mode: 0o600, dirMode: 0o700 }
      );
    }
    return {
      config: {
        approvalMode,
        ...(singleIconCooperation !== undefined ? { singleIconCooperation: Boolean(singleIconCooperation) } : {})
      }
    };
  }

  async function setHarnesses({ harnesses } = {}) {
    if (!Array.isArray(harnesses) || harnesses.some((id) => typeof id !== "string")) {
      throw fail("invalid_link_harness", "harnesses must be an array of Harness IDs");
    }
    try {
      await router.setEnabledHarnesses(harnesses);
    } catch (error) {
      if (error instanceof LinkError) throw fail(error.code, error.message, error.httpStatus);
      throw error;
    }
    await writeFileAtomic(
      harnessesFile,
      JSON.stringify({ schema: "opl_link_embedded_harnesses.v1", enabledHarnesses: harnesses }, null, 2) + "\n",
      { mode: 0o600, dirMode: 0o700 }
    );
    return {
      harnesses: router.harnesses(),
      enabledHarnesses: harnesses
    };
  }

  async function handle(req, res, peerContext) {
    const peer = peerContext ?? securePeers.get(req);
    let suffix = "";
    try {
      if (closed) throw fail("link_host_closed", "The desktop App is closing", 503);
      const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
      suffix = pathname.slice("/api/link".length);
      if (peer && (suffix === "/pair" || suffix === "/devices" || suffix.startsWith("/devices/"))) {
        throw fail("link_remote_management_rejected", "Manage devices in the desktop App", 403);
      }
      if (suffix === "/pair" && req.method === "POST") {
        requireDesktop(req, true);
        return sendJson(res, 200, await createPairing(await readJson(req)));
      }
      if (suffix === "/devices" && req.method === "GET") {
        requireDesktop(req);
        return sendJson(res, 200, readDevices());
      }
      if (suffix.startsWith("/devices/") && req.method === "DELETE") {
        requireDesktop(req, true);
        return sendJson(res, 200, await companion.revokeDevice(decodeURIComponent(suffix.slice(9))));
      }
      return await companion.handle(req, res, peer);
    } catch (error) {
      if (res.headersSent) { res.destroy(error); return; }
      const status = error.httpStatus ?? 500;
      sendJson(res, status, {
        error: {
          code: error.code ?? "link_host_error",
          message: error.httpStatus ? error.message : "The desktop could not complete this request",
          details: {}
        }
      });
    }
  }

  function register(webServer) {
    const dispose = [
      "/pair", "/claim", "/account/claim", "/devices", "/bootstrap",
      "/invoke", "/events", "/download", "/disconnect", "/uploads", "/push/register"
    ].map((routeSuffix) => webServer.register({
      kind: "exact",
      path: `/api/link${routeSuffix}`,
      auth: "anonymous",
      handler: handle
    }));
    dispose.push(webServer.register({ kind: "prefix", path: "/api/link/devices/", auth: "anonymous", handler: handle }));
    dispose.push(webServer.register({ kind: "prefix", path: "/api/link/uploads/", auth: "anonymous", handler: handle }));
    return () => { for (const closeRoute of dispose.reverse()) closeRoute(); };
  }

  async function handleAuthenticatedPeer(req, res, context) {
    if (!context?.connectionId || !context?.peerDeviceId || !context?.peerIdentityKey) {
      throw fail("link_secure_channel_required", "Authenticated desktop channel required", 403);
    }
    securePeers.set(req, context);
    try { return await handle(req, res, context); }
    finally { securePeers.delete(req); }
  }

  async function close() {
    closed = true;
    await companion.close();
    await router.stop();
  }

  return {
    createPairing,
    readDevices,
    harnesses: () => router.harnesses(),
    setHarnesses,
    setPreferences,
    notifyHarnessesChanged: () => router.notifyHarnessesChanged(),
    revokeDevice: ({ id }) => companion.revokeDevice(id),
    clearRemoteDevices: (options) => companion.clearRemoteDevices(options),
    handle,
    handleAuthenticatedPeer,
    register,
    close
  };
}
