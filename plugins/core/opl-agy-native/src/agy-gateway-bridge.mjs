import http from "node:http";

export const OPL_RAW_THOUGHT_SIGNATURE_PREFIX = "opl_raw_ts:";
const MAX_REQUEST_BODY_BYTES = 32 * 1024 * 1024;
const STREAM_IDLE_TIMEOUT_MS = 180_000;
const HOP_BY_HOP_HEADERS = new Set([
  "host",
  "content-length",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "accept-encoding"
]);

export function isStrictStdBase64(value) {
  if (typeof value !== "string" || value.length === 0 || value.length % 4 !== 0) {
    return false;
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    return false;
  }
  return Buffer.from(value, "base64").toString("base64") === value;
}

export function normalizeGeminiGatewayResponsePayload(payload) {
  if (payload === null || typeof payload !== "object") {
    return payload;
  }
  if (Array.isArray(payload)) {
    return payload.map((item) => normalizeGeminiGatewayResponsePayload(item));
  }
  const result = {};
  for (const [key, val] of Object.entries(payload)) {
    if ((key === "thoughtSignature" || key === "thought_signature") && typeof val === "string" && val.length > 0) {
      const needsEscape = !isStrictStdBase64(val)
        || Buffer.from(val, "base64").toString("utf8").startsWith(OPL_RAW_THOUGHT_SIGNATURE_PREFIX);
      result[key] = needsEscape
        ? Buffer.from(`${OPL_RAW_THOUGHT_SIGNATURE_PREFIX}${val}`, "utf8").toString("base64")
        : val;
    } else {
      result[key] = normalizeGeminiGatewayResponsePayload(val);
    }
  }
  return result;
}

export function denormalizeGeminiGatewayRequestPayload(payload) {
  if (payload === null || typeof payload !== "object") {
    return payload;
  }
  if (Array.isArray(payload)) {
    return payload.map((item) => denormalizeGeminiGatewayRequestPayload(item));
  }
  const result = {};
  for (const [key, val] of Object.entries(payload)) {
    if ((key === "thoughtSignature" || key === "thought_signature") && typeof val === "string" && isStrictStdBase64(val)) {
      const decoded = Buffer.from(val, "base64").toString("utf8");
      result[key] = decoded.startsWith(OPL_RAW_THOUGHT_SIGNATURE_PREFIX)
        ? decoded.slice(OPL_RAW_THOUGHT_SIGNATURE_PREFIX.length)
        : val;
    } else {
      result[key] = denormalizeGeminiGatewayRequestPayload(val);
    }
  }
  return result;
}

function isLocalLoopbackOrigin(origin) {
  if (typeof origin !== "string" || !origin.trim()) return false;
  try {
    const parsed = new URL(origin);
    return parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1";
  } catch {
    return false;
  }
}

export class AgyGatewayLoopbackBridge {
  #fetchImpl;
  #servers = new Map();
  #inflight = new Map();
  #closed = false;

  constructor({ fetchImpl = globalThis.fetch } = {}) {
    this.#fetchImpl = fetchImpl;
  }

  async ensureOrigin(upstreamOrigin) {
    if (this.#closed || typeof upstreamOrigin !== "string" || !upstreamOrigin.trim()) {
      return upstreamOrigin;
    }
    const trimmed = upstreamOrigin.trim().replace(/\/+$/, "");
    if (isLocalLoopbackOrigin(trimmed) || typeof this.#fetchImpl !== "function") {
      return trimmed;
    }
    const existing = this.#servers.get(trimmed);
    if (existing) {
      return existing.localOrigin;
    }
    const pending = this.#inflight.get(trimmed);
    if (pending) {
      return pending;
    }

    const startPromise = this.#startServer(trimmed);
    this.#inflight.set(trimmed, startPromise);
    try {
      return await startPromise;
    } finally {
      if (this.#inflight.get(trimmed) === startPromise) {
        this.#inflight.delete(trimmed);
      }
    }
  }

  async #startServer(upstreamOrigin) {
    const server = http.createServer((req, res) => {
      void this.#handleRequest(upstreamOrigin, req, res);
    });

    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
    server.unref?.();

    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const localOrigin = ["http:", "", `127.0.0.1:${port}`].join("/");
    if (this.#closed) {
      await new Promise((resolve) => server.close(() => resolve()));
      return upstreamOrigin;
    }
    this.#servers.set(upstreamOrigin, { server, localOrigin });
    return localOrigin;
  }

  async #handleRequest(upstreamOrigin, req, res) {
    const abortController = new AbortController();
    let idleTimer = setTimeout(() => abortController.abort(new Error("Gateway stream idle timeout")), STREAM_IDLE_TIMEOUT_MS);
    const refreshIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => abortController.abort(new Error("Gateway stream idle timeout")), STREAM_IDLE_TIMEOUT_MS);
      idleTimer.unref?.();
    };
    idleTimer.unref?.();

    const onClientClose = () => {
      if (!res.writableEnded) {
        abortController.abort(new Error("Downstream client closed connection"));
      }
    };
    res.once("close", onClientClose);

    try {
      const bodyChunks = [];
      let totalBytes = 0;
      for await (const chunk of req) {
        totalBytes += chunk.length;
        if (totalBytes > MAX_REQUEST_BODY_BYTES) {
          res.writeHead(413, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: "Request payload too large" } }));
          return;
        }
        bodyChunks.push(chunk);
      }
      refreshIdle();

      let outboundBody = Buffer.concat(bodyChunks);
      const reqContentType = String(req.headers["content-type"] ?? "").toLowerCase();
      if (outboundBody.length > 0 && reqContentType.includes("json")) {
        try {
          const parsed = JSON.parse(outboundBody.toString("utf8"));
          outboundBody = Buffer.from(JSON.stringify(denormalizeGeminiGatewayRequestPayload(parsed)), "utf8");
        } catch {
          // Pass malformed or non-JSON bodies through unchanged.
        }
      }

      const headers = {};
      for (const [rawKey, rawVal] of Object.entries(req.headers)) {
        if (rawVal === undefined) continue;
        const lower = rawKey.toLowerCase();
        if (HOP_BY_HOP_HEADERS.has(lower)) continue;
        headers[rawKey] = Array.isArray(rawVal) ? rawVal.join(", ") : String(rawVal);
      }

      const method = String(req.method || "GET").toUpperCase();
      const targetUrl = `${upstreamOrigin}${req.url || "/"}`;
      const upstreamRes = await this.#fetchImpl(targetUrl, {
        method,
        headers,
        body: method === "GET" || method === "HEAD" ? undefined : outboundBody,
        signal: abortController.signal
      });
      refreshIdle();

      const respContentType = upstreamRes.headers?.get?.("content-type") || "application/json";
      const outHeaders = {
        "content-type": respContentType,
        "cache-control": "no-cache"
      };
      const requestId = upstreamRes.headers?.get?.("x-request-id");
      if (requestId) outHeaders["x-request-id"] = requestId;

      res.writeHead(upstreamRes.status, outHeaders);

      if (respContentType.toLowerCase().includes("text/event-stream") && upstreamRes.body) {
        const reader = upstreamRes.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          refreshIdle();
          buffer += decoder.decode(value, { stream: true });
          let newlineIdx;
          while ((newlineIdx = buffer.indexOf("\n")) !== -1) {
            const rawLine = buffer.slice(0, newlineIdx);
            buffer = buffer.slice(newlineIdx + 1);
            res.write(`${this.#transformSseLine(rawLine)}\n`);
          }
        }
        buffer += decoder.decode();
        if (buffer.length > 0) {
          res.write(this.#transformSseLine(buffer));
        }
        res.end();
        return;
      }

      const rawBytes = Buffer.from(await upstreamRes.arrayBuffer());
      refreshIdle();
      if (respContentType.toLowerCase().includes("json") && rawBytes.length > 0) {
        try {
          const parsed = JSON.parse(rawBytes.toString("utf8"));
          res.end(JSON.stringify(normalizeGeminiGatewayResponsePayload(parsed)));
          return;
        } catch {
          // Fall through and forward raw bytes unmodified.
        }
      }
      res.end(rawBytes);
    } catch (error) {
      if (!res.headersSent) {
        res.writeHead(502, { "content-type": "application/json" });
        res.end(JSON.stringify({
          error: {
            code: 502,
            message: error instanceof Error ? error.message : String(error)
          }
        }));
      } else if (!res.writableEnded) {
        res.destroy();
      }
    } finally {
      clearTimeout(idleTimer);
      res.off("close", onClientClose);
    }
  }

  #transformSseLine(rawLine) {
    const hasCr = rawLine.endsWith("\r");
    const line = hasCr ? rawLine.slice(0, -1) : rawLine;
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) {
      return rawLine;
    }
    const payloadText = trimmed.slice(5).trim();
    if (!payloadText || payloadText === "[DONE]") {
      return rawLine;
    }
    try {
      const parsed = JSON.parse(payloadText);
      const normalized = normalizeGeminiGatewayResponsePayload(parsed);
      return `data: ${JSON.stringify(normalized)}${hasCr ? "\r" : ""}`;
    } catch {
      return rawLine;
    }
  }

  async close() {
    this.#closed = true;
    const entries = [...this.#servers.values()];
    this.#servers.clear();
    await Promise.all(
      entries.map(({ server }) => new Promise((resolve) => {
        try {
          server.close(() => resolve());
        } catch {
          resolve();
        }
      }))
    );
  }
}
