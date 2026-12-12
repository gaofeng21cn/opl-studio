import http from "node:http";
import net from "node:net";
import { ThreadAdapterError } from "@gaofeng21cn/opl-host-contracts/thread-error";
import { pipeline } from "node:stream/promises";

function json(res, status, value) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store"
  });
  res.end(JSON.stringify(value));
}

function errorResponse(res, error) {
  if (res.headersSent) { res.destroy(error); return; }
  const typed = error instanceof ThreadAdapterError
    ? error
    : new ThreadAdapterError(
        error.code ?? "host_error",
        error.message ?? String(error),
        error.details ?? {},
        502
      );
  json(res, typed.httpStatus ?? 502, {
    error: { code: typed.code, message: typed.message, details: typed.details ?? {} }
  });
}

async function body(req, limit = 1_048_576) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      throw new ThreadAdapterError("invalid_request", "Request body exceeds its upload limit", {}, 413);
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ThreadAdapterError("invalid_request", "Request body must be valid JSON", {}, 400);
  }
}

async function dispatchApi(req, res, hostCore) {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");

  if (req.method === "POST" && ["/api/superagent/read", "/api/superagent/action"].includes(url.pathname)) {
    json(res, 200, await hostCore.invoke(url.pathname.endsWith("/read") ? "readSuperagent" : "executeSuperagent", await body(req)));
    return true;
  }
  if (req.method === "POST" && ["/api/teams/read", "/api/teams/action"].includes(url.pathname)) {
    json(res, 200, await hostCore.invoke(url.pathname.endsWith("/read") ? "readTeamBots" : "executeTeamBot", await body(req)));
    return true;
  }
  if (url.pathname === "/api/settings-search-log") {
    if (!["GET", "POST"].includes(req.method)) return json(res, 405, { ok: false, reason: "method-not-allowed" });
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 256 * 1024) {
        json(res, 413, { ok: false, reason: "request-too-large" });
        return;
      }
      chunks.push(chunk);
    }
    const result = await hostCore.invoke("requestSettingsSearchLog", {
      method: req.method, count: url.searchParams.get("count") === "1",
      ...(req.method === "POST" ? { body: Buffer.concat(chunks).toString("utf8") } : {}),
    });
    res.writeHead(result.status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(result.body);
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/link-management/devices") { json(res, 200, await hostCore.invoke("readLinkDevices")); return; }
  if (req.method === "POST" && url.pathname === "/api/link-management/enable") { json(res, 200, await hostCore.invoke("enableLinkInternet")); return; }
  if (req.method === "POST" && url.pathname === "/api/link-management/disable") { json(res, 200, await hostCore.invoke("disableLinkInternet")); return; }
  if (req.method === "POST" && url.pathname === "/api/link-management/reconnect") { json(res, 200, await hostCore.invoke("reconnectLinkInternet")); return; }
  if (req.method === "POST" && url.pathname === "/api/link-management/pair") { json(res, 200, await hostCore.invoke("createLinkPairing", await body(req, 16 * 1024))); return; }
  if (req.method === "POST" && url.pathname === "/api/link-management/revoke") { json(res, 200, await hostCore.invoke("revokeLinkDevice", await body(req, 16 * 1024))); return; }
  if (req.method === "POST" && url.pathname === "/api/link-management/harnesses") { json(res, 200, await hostCore.invoke("setLinkHarnesses", await body(req, 16 * 1024))); return; }
  if (req.method === "POST" && url.pathname === "/api/link-management/preferences") { json(res, 200, await hostCore.invoke("setLinkPreferences", await body(req, 16 * 1024))); return; }
  if (req.method === "GET" && url.pathname === "/api/capabilities") {
    json(res, 200, hostCore.capabilities());
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/host/plugins") {
    json(res, 200, await hostCore.invoke("readHostPluginInventory"));
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/host/plugin-updates") {
    const channel = url.searchParams.get("channel");
    json(res, 200, await hostCore.invoke("readDshPluginUpdates", channel ? { channel } : {}));
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/client-modules/graph") {
    json(res, 200, await hostCore.invoke("readClientModuleGraph"));
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/host/plugin-update") {
    json(res, 200, await hostCore.invoke("updateDshPlugins", await body(req)));
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/host/plugin-catalog") {
    const channel = url.searchParams.get("channel");
    json(res, 200, await hostCore.invoke("readDshPluginCatalog", {
      includeUpdates: url.searchParams.get("includeUpdates") === "1",
      ...(channel ? { channel } : {})
    }));
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/host/plugin-manage") {
    json(res, 200, await hostCore.invoke("manageDshPlugin", await body(req)));
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/opl/state") {
    json(res, 200, await hostCore.invoke("readState", {
      profile: url.searchParams.get("profile") ?? "fast",
      includeSetup: url.searchParams.get("includeSetup") === "1"
    }));
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/opl/initialize") {
    json(res, 200, await hostCore.invoke("readInitialize"));
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/opl/drilldown") {
    json(res, 200, await hostCore.invoke("readFullDrilldown"));
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/opl/view/read") {
    json(res, 200, await hostCore.invoke("readDomainDetailView", await body(req)));
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/opl/contribution/read") {
    json(res, 200, await hostCore.invoke("readContribution", await body(req)));
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/opl/action") {
    const action = await body(req);
    if (action?.actionId === "workspace_root_set") {
      const packageId = action.packageId ?? action.payload?.package_id;
      const preview = action.mode === "preview" || (action.mode == null && action.dryRun !== false);
      if (!preview && !(typeof packageId === "string" && packageId.trim())) {
        throw new ThreadAdapterError("workspace_root_read_only", "The working directory is read-only in WebUI.", {}, 403);
      }
    }
    json(res, 200, await hostCore.invoke("executeAction", action));
    return;
  }
  const mcpMethods = { list: "listMcpApps", open: "openMcpApp", call: "callMcpAppTool", read: "readMcpAppResource", close: "closeMcpApp" };
  const mcpOperation = url.pathname.match(/^\/api\/mcp-apps\/(list|open|call|read|close)$/)?.[1];
  if (req.method === "POST" && mcpOperation) {
    json(res, 200, await hostCore.invoke(mcpMethods[mcpOperation], await body(req)));
    return;
  }
  if (url.pathname === "/api/codex/computer-use") {
    if (req.method === "GET") return json(res, 200, await hostCore.invoke("readComputerUse"));
    if (req.method === "POST") return json(res, 200, await hostCore.invoke("setComputerUse", await body(req)));
  }
  if (req.method === "POST" && url.pathname === "/api/codex/computer-use/action") {
    return json(res, 200, await hostCore.invoke("performComputerUseAction", await body(req)));
  }
  if (req.method === "GET" && url.pathname === "/api/codex/models") {
    json(res, 200, await hostCore.invoke("readCodexModels"));
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/codex/capabilities") {
    json(res, 200, await hostCore.invoke("readCodexCapabilities", {
      threadId: url.searchParams.get("threadId") ?? undefined
    }));
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/codex/permission-profiles") {
    json(res, 200, await hostCore.invoke("readCodexPermissionProfiles"));
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/send-message") {
    const request = await body(req);
    if (url.searchParams.get("waitFor") === "accepted") {
      json(res, 202, await hostCore.invoke("acceptMessage", request));
    } else {
      json(res, 200, await hostCore.invoke("sendMessage", request));
    }
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/codex/pending-requests") {
    json(res, 200, await hostCore.invoke("listPendingServerRequests"));
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/codex/respond-request") {
    json(res, 200, await hostCore.invoke("respondToServerRequest", await body(req)));
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/turns/steer") {
    json(res, 200, await hostCore.invoke("steerTurn", await body(req)));
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/turns/interrupt") {
    json(res, 200, await hostCore.invoke("interruptTurn", await body(req)));
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/opl-runtime/gateway-account-login") {
    json(res, 200, await hostCore.invoke("loginGatewayAccount", await body(req)));
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/opl-runtime/configure-codex") {
    json(res, 200, await hostCore.invoke("configureCodexApiKey", await body(req)));
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/opl-runtime/connection-access-approve") {
    json(res, 200, await hostCore.invoke("approveConnectionAccess", await body(req)));
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/native-app-update/status") {
    json(res, 200, await hostCore.invoke("readNativeAppUpdateStatus"));
    return;
  }

  const nativeUpdaterOperation = new Map([
    ["/api/native-app-update/check", "checkNativeAppUpdate"],
    ["/api/native-app-update/apply", "applyNativeAppUpdate"],
    ["/api/native-app-update/restart", "restartNativeApp"]
  ]).get(url.pathname);
  if (req.method === "POST" && nativeUpdaterOperation) {
    await body(req);
    json(res, 200, await hostCore.invoke(nativeUpdaterOperation));
    return;
  }

  if (req.method === "POST" && (url.pathname === "/api/threads/workspace/download" || url.pathname === "/api/materials/workspace/download")) {
    const isMaterials = url.pathname.startsWith("/api/materials/");
    const file = isMaterials
      ? await hostCore.materialsSpace.download(await body(req))
      : await hostCore.threadWorkspace.download(await body(req));
    try {
      res.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-disposition": `attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`)}`,
        "content-length": file.sizeBytes,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff"
      });
      await pipeline(file.stream, res);
    } finally {
      await file.close();
    }
    return;
  }

  const postRoutes = new Map([
    ["/api/threads/list", (value) => hostCore.invoke("listThreads", value)],
    ["/api/threads/read", (value) => hostCore.invoke("readThread", value)],
    ["/api/threads/resume", (value) => hostCore.invoke("resumeThread", value)],
    ["/api/threads/fork", (value) => hostCore.invoke("forkThread", value)],
    ["/api/threads/rename", (value) => hostCore.invoke("renameThread", value)],
    ["/api/threads/delete", (value) => hostCore.invoke("deleteThread", value)],
    ["/api/threads/workspace/list", (value) => hostCore.invoke("listThreadWorkspace", value)],
    ["/api/threads/workspace/git", (value) => hostCore.invoke("readThreadWorkspaceGit", value)],
    ["/api/workspace/preview/stat", (value) => hostCore.invoke("statWorkspacePreviewFile", value)],
    ["/api/workspace/preview/text", (value) => hostCore.invoke("readWorkspacePreviewTextPage", value)],
    ["/api/workspace/preview/bytes", (value) => hostCore.invoke("readWorkspacePreviewBytes", value)],
    ["/api/workspace/preview/office", (value) => hostCore.invoke("renderWorkspaceOfficePreview", value)],
    ["/api/workspace/preview/engine", (value) => hostCore.invoke("readOfficePreviewEngineStatus", value)],
    ["/api/threads/workspace/bytes", (value) => hostCore.invoke("readThreadWorkspaceBytes", value)],
    ["/api/threads/workspace/read", (value) => hostCore.invoke("readThreadWorkspaceFile", value)],
    ["/api/threads/workspace/search", (value) => hostCore.invoke("searchThreadWorkspace", value)],
    ["/api/threads/archive", (value) => hostCore.invoke("setArchived", { ...value, archived: true })],
    ["/api/threads/unarchive", (value) => hostCore.invoke("setArchived", { ...value, archived: false })],
    ["/api/materials/spaces", (value) => hostCore.invoke("listMaterialSpaces", value)],
    ["/api/materials/deliverables", (value) => hostCore.invoke("scanProjectDeliverables", value)],
    ["/api/materials/workspace/list", (value) => hostCore.invoke("listProjectWorkspace", value)],
    ["/api/materials/workspace/search", (value) => hostCore.invoke("searchProjectWorkspace", value)],
    ["/api/materials/workspace/bytes", (value) => hostCore.invoke("readProjectWorkspaceBytes", value)]
  ]);
  const route = req.method === "POST" ? postRoutes.get(url.pathname) : undefined;
  if (route) {
    json(res, 200, await route(await body(req)));
    return;
  }

  json(res, 404, {
    error: { code: "endpoint_not_found", message: `Unknown endpoint: ${url.pathname}`, details: {} }
  });
}

function authError(res, result) {
  json(res, result.status, {
    error: { code: result.code, message: result.message, details: {} }
  });
}

function parseForwardedConsoleUrl(headers) {
  const raw = headers?.["x-opl-console-url"];
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || /[\s\u0000-\u001f\u007f?#]/.test(trimmed)) return undefined;
  const schemeEnd = trimmed.indexOf("://");
  if (schemeEnd === -1) return undefined;
  const authority = trimmed.slice(schemeEnd + 3).split("/")[0] || "";
  if (!authority || authority.includes("@")) return undefined;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname || !parsed.host) {
    return undefined;
  }
  if (parsed.username !== "" || parsed.password !== "" || parsed.search !== "" || parsed.hash !== "") {
    return undefined;
  }
  const path = parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${path}`;
}

function parseForwardedWorkspaceId(headers) {
  const raw = headers?.["x-opl-console-workspace-id"];
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || /[\s\u0000-\u001f\u007f/?#]/.test(trimmed)) return undefined;
  return trimmed;
}

function buildProxyUpstreamHeaders(reqHeaders, targetHost, embedSecret) {
  const headers = {};
  for (const [key, value] of Object.entries(reqHeaders ?? {})) {
    const lower = key.toLowerCase();
    if (
      value === undefined
      || ["host", "cookie", "authorization", "x-csrf-token", "origin", "referer", "connection", "accept-encoding"].includes(lower)
      || lower.startsWith("sec-fetch-")
    ) {
      continue;
    }
    headers[lower] = value;
  }
  headers.host = targetHost;
  headers["x-opl-workbench-embed"] = embedSecret;
  headers["accept-encoding"] = "identity";
  headers["sec-fetch-site"] = "same-origin";
  return headers;
}

async function resolveEmbedTarget(hostCore, kind) {
  const target = await hostCore.invoke("readWorkbenchEmbedTarget", { kind }).catch(() => null);
  if (!target?.origin || !target?.embedSecret) return null;
  try {
    return { url: new URL(target.origin), embedSecret: target.embedSecret };
  } catch {
    return null;
  }
}

async function proxyWorkbenchHttp(req, res, { hostCore, webAuth, kind, prefix }) {
  const auth = webAuth.requireSession(req);
  if (!auth.ok) return authError(res, auth);
  const resolved = await resolveEmbedTarget(hostCore, kind);
  if (!resolved) {
    res.writeHead(503, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end("<!doctype html><html><body style=\"font-family:system-ui,sans-serif;padding:24px\">工作台尚未启动或暂不可用，请稍后重试。</body></html>");
    return;
  }
  const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
  const stripped = reqUrl.pathname.slice(prefix.length);
  const upstreamPath = `${stripped.startsWith("/") ? stripped : `/${stripped}`}${reqUrl.search}`;
  const baseHref = `${webAuth.basePath(req)}proxy/${kind}/`;
  const headers = buildProxyUpstreamHeaders(req.headers, resolved.url.host, resolved.embedSecret);

  await new Promise((resolve) => {
    const upstreamReq = http.request({
      hostname: resolved.url.hostname,
      port: Number(resolved.url.port),
      path: upstreamPath,
      method: req.method,
      headers
    }, (upstreamRes) => {
      const responseHeaders = {};
      for (const [key, value] of Object.entries(upstreamRes.headers)) {
        const lower = key.toLowerCase();
        if (value === undefined || ["content-security-policy", "x-frame-options", "transfer-encoding", "set-cookie"].includes(lower)) continue;
        if (lower === "location" && typeof value === "string" && value.startsWith("/")) {
          responseHeaders[lower] = `${baseHref}${value.slice(1)}`;
        } else {
          responseHeaders[lower] = value;
        }
      }
      const upstreamStatus = upstreamRes.statusCode ?? 200;
      const rawCacheControl = (Array.isArray(responseHeaders["cache-control"])
        ? responseHeaders["cache-control"].join(", ")
        : typeof responseHeaders["cache-control"] === "string"
          ? responseHeaders["cache-control"]
          : "")
        .replace(/\bpublic\b\s*,?\s*/gi, "")
        .trim()
        .replace(/^,|,$/g, "")
        .trim();
      responseHeaders["x-frame-options"] = "SAMEORIGIN";
      responseHeaders["cache-control"] = upstreamStatus >= 400
        ? "no-store"
        : !rawCacheControl
          ? "private, no-cache"
          : /\b(?:no-store|private)\b/i.test(rawCacheControl)
            ? rawCacheControl
            : `private, ${rawCacheControl}`;
      const contentType = String(upstreamRes.headers["content-type"] ?? "");
      if (contentType.includes("text/html")) {
        delete responseHeaders["content-length"];
        const chunks = [];
        let total = 0;
        let overflow = false;
        upstreamRes.on("data", (chunk) => {
          total += chunk.length;
          if (total <= 8 * 1024 * 1024) chunks.push(chunk);
          else overflow = true;
        });
        upstreamRes.once("end", () => {
          if (res.writableEnded) { resolve(); return; }
          if (overflow) {
            res.writeHead(502, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
            res.end("Upstream HTML response too large");
            resolve();
            return;
          }
          let html = Buffer.concat(chunks).toString("utf8");
          if (/<base\s+href=/i.test(html)) {
            html = html.replace(/<base\s+href=["'][^"']*["']\s*>/i, `<base href="${baseHref}">`);
          } else {
            html = html.replace(/<head(?:\s[^>]*)?>/i, (open) => `${open}<base href="${baseHref}">`);
          }
          res.writeHead(upstreamRes.statusCode ?? 200, responseHeaders);
          res.end(html);
          resolve();
        });
        return;
      }
      res.writeHead(upstreamRes.statusCode ?? 200, responseHeaders);
      upstreamRes.pipe(res);
      upstreamRes.once("end", resolve);
    });
    upstreamReq.on("error", () => {
      if (!res.headersSent) json(res, 502, { error: { code: "workbench_proxy_unavailable", message: "Embedded workbench is unreachable", details: {} } });
      else res.destroy();
      resolve();
    });
    req.once("aborted", () => { upstreamReq.destroy(); resolve(); });
    req.pipe(upstreamReq);
  });
}

function registerWorkbenchUpgradeProxy(webServer, { hostCore, webAuth, kind, externalPath, upstreamPath }) {
  if (typeof webServer.registerUpgrade !== "function") return null;
  return webServer.registerUpgrade({
    path: externalPath,
    auth: "anonymous",
    async handler(req, socket, head) {
      const auth = webAuth.requireSession(req);
      if (!auth.ok) {
        socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      const resolved = await resolveEmbedTarget(hostCore, kind);
      if (!resolved) {
        socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      const upstream = net.connect(Number(resolved.url.port), resolved.url.hostname);
      const cleanup = () => {
        if (!socket.destroyed) socket.destroy();
        if (!upstream.destroyed) upstream.destroy();
      };
      socket.on("error", cleanup);
      upstream.on("error", cleanup);
      const reqUrl = new URL(req.url ?? externalPath, "http://127.0.0.1");
      upstream.once("connect", () => {
        const lines = [
          `GET ${upstreamPath}${reqUrl.search} HTTP/1.1`,
          `Host: ${resolved.url.host}`,
          "Connection: Upgrade",
          "Upgrade: websocket",
          `x-opl-workbench-embed: ${resolved.embedSecret}`
        ];
        for (const [key, value] of Object.entries(req.headers ?? {})) {
          const lower = key.toLowerCase();
          if ((lower.startsWith("sec-websocket-") || lower === "sec-websocket-protocol") && value !== undefined) {
            lines.push(`${key}: ${Array.isArray(value) ? value.join(", ") : value}`);
          }
        }
        upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
        if (head?.length) upstream.write(head);
        upstream.pipe(socket);
        socket.pipe(upstream);
      });
    }
  });
}

export function registerOplHttpRoutes(webServer, hostCore, {
  webAuth,
  stagedInputs,
  webRoot
} = {}) {
  if (!webAuth || !stagedInputs || !webRoot) throw new Error("Web routes require authentication, staged inputs, and web root services");
  const eventClients = new Map();
  let closing = false;

  const emitEvent = (event) => {
    const frame = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of eventClients.keys()) client.write(frame);
  };
  hostCore.on("event", emitEvent);

  const loginCsp = webAuth.deploymentMode === "cloud"
    ? "default-src 'none'; script-src 'unsafe-inline' https://static.cloudflareinsights.com; style-src 'unsafe-inline'; connect-src 'self' https://cloudflareinsights.com; form-action 'self'; frame-ancestors 'none'"
    : "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'";

  const disposers = [
    webServer.register({
      kind: "exact",
      path: "/proxy/teams",
      auth: "anonymous",
      handler(req, res) {
        const auth = webAuth.requireSession(req);
        if (!auth.ok) return authError(res, auth);
        res.writeHead(302, { location: `${webAuth.basePath(req)}proxy/teams/`, "cache-control": "no-store" });
        res.end();
      }
    }),
    webServer.register({
      kind: "prefix",
      path: "/proxy/teams",
      auth: "anonymous",
      handler(req, res) {
        return proxyWorkbenchHttp(req, res, { hostCore, webAuth, kind: "teams", prefix: "/proxy/teams" });
      }
    }),
    webServer.register({
      kind: "exact",
      path: "/proxy/superagent",
      auth: "anonymous",
      handler(req, res) {
        const auth = webAuth.requireSession(req);
        if (!auth.ok) return authError(res, auth);
        res.writeHead(302, { location: `${webAuth.basePath(req)}proxy/superagent/`, "cache-control": "no-store" });
        res.end();
      }
    }),
    webServer.register({
      kind: "prefix",
      path: "/proxy/superagent",
      auth: "anonymous",
      handler(req, res) {
        return proxyWorkbenchHttp(req, res, { hostCore, webAuth, kind: "superagent", prefix: "/proxy/superagent" });
      }
    }),
    registerWorkbenchUpgradeProxy(webServer, {
      hostCore,
      webAuth,
      kind: "teams",
      externalPath: "/proxy/teams/api/remote.mux",
      upstreamPath: "/api/remote.mux"
    }),
    registerWorkbenchUpgradeProxy(webServer, {
      hostCore,
      webAuth,
      kind: "superagent",
      externalPath: "/proxy/superagent/api/remote.mux",
      upstreamPath: "/api/remote.mux"
    }),
    webServer.register({
      kind: "exact",
      path: "/healthz",
      auth: "anonymous",
      handler(_req, res) {
        json(res, closing ? 503 : 200, {
          status: closing ? "stopping" : "ok",
          service: "one-person-lab-headless"
        });
      }
    }),
    webServer.register({
      kind: "exact",
      path: "/readyz",
      auth: "anonymous",
      handler(_req, res) {
        const capabilities = hostCore.capabilities();
        const ready = !closing && capabilities.appServerAvailable === true;
        json(res, ready ? 200 : 503, {
          status: ready ? "ready" : "not_ready",
          appServerAvailable: capabilities.appServerAvailable,
          appServerError: capabilities.appServerError
        });
      }
    }),
    webServer.register({
      kind: "exact",
      path: "/login",
      auth: "anonymous",
      handler(_req, res) {
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "content-security-policy": loginCsp
        });
        res.end(webAuth.loginHtml());
      }
    }),
    webServer.register({
      kind: "exact",
      path: "/api/auth/login",
      auth: "anonymous",
      async handler(req, res) {
        if (req.method !== "POST") return json(res, 405, { error: { code: "method_not_allowed", message: "POST required", details: {} } });
        try {
          const value = await body(req);
          if (!webAuth.enabled) {
            const local = webAuth.requireSession(req);
            if (!local.ok) return authError(res, local);
            return json(res, 200, { authenticated: true, username: local.session.username, csrfToken: null });
          }
          const result = webAuth.checkLogin(req, value.username, value.password);
          if (!result.ok) return authError(res, result);
          json(res, 200, { authenticated: true, ...webAuth.issueSession(res, req, { remember: value.remember !== false }) });
        } catch (error) {
          errorResponse(res, error);
        }
      }
    }),
    webServer.register({
      kind: "exact",
      path: "/api/auth/user",
      auth: "anonymous",
      handler(req, res) {
        if (req.method !== "GET") return json(res, 405, { error: { code: "method_not_allowed", message: "GET required", details: {} } });
        const result = webAuth.requireSession(req);
        if (!result.ok) return authError(res, result);
        const consoleUrl = parseForwardedConsoleUrl(req.headers);
        const workspaceId = parseForwardedWorkspaceId(req.headers);
        json(res, 200, {
          authenticated: true,
          username: result.session.username,
          csrfToken: result.session.csrfToken,
          ...(consoleUrl ? { consoleUrl } : {}),
          ...(workspaceId ? { workspaceId } : {})
        });
      }
    }),
    webServer.register({
      kind: "exact",
      path: "/api/auth/logout",
      auth: "anonymous",
      handler(req, res) {
        if (req.method !== "POST") return json(res, 405, { error: { code: "method_not_allowed", message: "POST required", details: {} } });
        const result = webAuth.requireSession(req, { csrf: true });
        if (!result.ok) return authError(res, result);
        webAuth.clearSession(res, req);
        json(res, 200, { authenticated: false });
      }
    }),
    webServer.register({
      kind: "exact",
      path: "/api/opl-events",
      auth: "anonymous",
      handler(req, res) {
        const auth = webAuth.requireSession(req);
        if (!auth.ok) return authError(res, auth);
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
          "x-accel-buffering": "no"
        });
        res.write(`data: ${JSON.stringify({ method: "host/ready", params: hostCore.capabilities().threadAdapter })}\n\n`);
        const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), 15_000);
        eventClients.set(res, heartbeat);
        req.once("close", () => {
          clearInterval(heartbeat);
          eventClients.delete(res);
        });
      }
    }),
    webServer.register({
      kind: "prefix",
      path: "/api",
      auth: "anonymous",
      async handler(req, res) {
        try {
          const linkPath = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
          if (linkPath.startsWith("/api/link/") && hostCore.linkCompanion) return hostCore.linkCompanion.handle(req, res);
          if (req.headers.authorization?.startsWith("Bearer ")) return json(res, 403, { error: { code: "companion_scope_rejected", message: "Device credentials are restricted to companion routes", details: {} } });
          const auth = webAuth.requireSession(req, { csrf: !new Set(["GET", "HEAD"]).has(req.method ?? "") });
          if (!auth.ok) return authError(res, auth);
          const url = new URL(req.url ?? "/", "http://127.0.0.1");
          const inputMatch = /^\/api\/inputs\/([^/]+)(?:\/(files|complete))?$/.exec(url.pathname);
          if (req.method === "POST" && url.pathname === "/api/inputs") {
            return json(res, 201, await stagedInputs.create(await body(req)));
          }
          if (inputMatch) {
            const [, id, operation] = inputMatch;
            if (req.method === "PUT" && operation === "files") {
              return json(res, 201, await stagedInputs.put(id, url.searchParams.get("path"), req));
            }
            if (req.method === "POST" && operation === "complete") {
              await body(req);
              return json(res, 200, await stagedInputs.complete(id));
            }
            if (req.method === "DELETE" && operation === undefined) {
              await stagedInputs.remove(id);
              return json(res, 200, { id, status: "deleted" });
            }
          }
          await dispatchApi(req, res, hostCore);
        } catch (error) {
          errorResponse(res, error);
        }
      }
    })
  ];

  return async () => {
    closing = true;
    hostCore.off("event", emitEvent);
    for (const dispose of disposers.filter(Boolean).reverse()) dispose();
    for (const [client, heartbeat] of eventClients) {
      clearInterval(heartbeat);
      client.end();
    }
    eventClients.clear();
  };
}
