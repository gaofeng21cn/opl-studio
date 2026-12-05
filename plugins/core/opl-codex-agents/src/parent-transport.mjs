import { timingSafeEqual } from "node:crypto";
import { EventEmitter } from "node:events";

export const name = "opl-codex-parent-transport";
export const EMBED_HEADER = "x-opl-workbench-embed";
const CHANNEL = "opl-codex-parent.v1";

function readHeader(headers, key) {
  if (!headers) return undefined;
  if (typeof headers.get === "function") return headers.get(key) ?? undefined;
  const direct = headers[key] ?? headers[key.toLowerCase()];
  return typeof direct === "string" ? direct : undefined;
}

function isLoopbackHostHeader(host) {
  if (typeof host !== "string" || !host) return false;
  try {
    const hostname = new URL(`http://${host}`).hostname;
    return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
  } catch {
    return false;
  }
}

function secretMatches(actual, expectedBytes) {
  if (typeof actual !== "string" || !actual) return false;
  const actualBytes = Buffer.from(actual, "utf8");
  return actualBytes.byteLength === expectedBytes.byteLength && timingSafeEqual(actualBytes, expectedBytes);
}

/** A transport reference, never another Codex App Server or execution owner. */
export class ParentTransport extends EventEmitter {
  constructor(channel = process, disconnected = () => {}) {
    super();
    if (!channel.send || !channel.connected) throw Error("Collaboration requires its parent Studio Host.");
    this.channel = channel;
    this.pending = new Map();
    this.next = 0;
    this.onMessage = message => {
      if (message?.channel !== CHANNEL) return;
      if (message.event === "serverRequest") { this.emit("serverRequest", message.value); return; }
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(Object.assign(Error(message.error.message), { code: message.error.code }));
      else pending.resolve(message.result);
    };
    this.onDisconnect = () => { this.dispose(); disconnected(); };
    channel.on("message", this.onMessage);
    channel.on("disconnect", this.onDisconnect);
  }
  call(method, ...args) {
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      if (!this.channel.connected) { this.pending.delete(id); reject(Error("Studio Host disconnected.")); return; }
      this.channel.send({ channel: CHANNEL, id, method, args }, error => {
        if (error) { this.pending.delete(id); reject(error); }
      });
    });
  }
  listModels(...args) { return this.call("listModels", ...args); }
  startThread(...args) { return this.call("startThread", ...args); }
  resumeThread(...args) { return this.call("resumeThread", ...args); }
  readThread(...args) { return this.call("readThread", ...args); }
  startTurn(...args) { return this.call("startTurn", ...args); }
  waitForTurn(...args) { return this.call("waitForTurn", ...args); }
  request(...args) { return this.call("request", ...args); }
  respondToServerRequest(id, response) {
    if (this.channel.connected) this.channel.send({ channel: CHANNEL, event: "toolResponse", id, response });
  }
  dispose() {
    this.channel.off("message", this.onMessage);
    this.channel.off("disconnect", this.onDisconnect);
    for (const pending of this.pending.values()) pending.reject(Error("Studio Host disconnected."));
    this.pending.clear();
    this.removeAllListeners();
  }
}

export function apply(ctx, config) {
  const transport = new ParentTransport(process, () => ctx.get("appExit")?.(0));
  ctx.provide("oplCodexNative", { transport });
  ctx.provide("oplCodexDefaultModel", config.defaultModel);
  ctx.provide("oplStudioHostOptions", {
    dshHome: config.bindingHome ?? config.parentHome,
    workspaceRoot: config.workspaceRoot,
    codexEnvironmentStateDir: config.codexEnvironmentStateDir
  });
  ctx.effect(() => () => transport.dispose(), "parent-owned Codex transport reference");

  if (typeof config?.embedSecret === "string" && config.embedSecret.length >= 16) {
    const expectedBytes = Buffer.from(config.embedSecret, "utf8");
    const isAuthorizedEmbed = (headers) =>
      isLoopbackHostHeader(readHeader(headers, "host"))
      && secretMatches(readHeader(headers, EMBED_HEADER), expectedBytes);

    ctx.inject(["connection", "connection.authentication", "webServer"], (webCtx) => {
      const embedPeer = webCtx.connection.createPeer({ principal: { kind: "owner" } });
      webCtx.effect(() => webCtx.connection.authentication.register({
        authenticate: (request) => isAuthorizedEmbed(request?.headers) ? embedPeer : undefined
      }), "opl-parent-transport: desktop embed authentication");
      webCtx.on("webserver/authorize", (request, policy) => {
        if (policy === "deny") return undefined;
        if (isAuthorizedEmbed(request?.headers)) return { kind: "allow", peer: embedPeer };
        return undefined;
      }, { prepend: true });
      webCtx.on("webserver/request", async (request, _response, next) => {
        if (request?.method === "GET" && isAuthorizedEmbed(request?.headers)) {
          const parsed = new URL(request.url ?? "/", "http://127.0.0.1");
          if (parsed.pathname === "/" && parsed.searchParams.has("token")) {
            request.url = "/";
          }
        }
        await next();
      }, { prepend: true });
    });
  }
}

export { CHANNEL };
