import crypto from "node:crypto";
export { isOplGatewayCodexBaseUrl, parseCodexConfigMinimal, resolveCodexModelAccess } from "@gaofeng21cn/opl-host-kit/codex-model-access";

const UPSTREAM_MATCH_TTL_MS = 30_000;
const UPSTREAM_EMPTY_TTL_MS = 15_000;
const UPSTREAM_FAIL_OPEN_TTL_MS = 10_000;

function normalizeModelIdentifier(value) {
  return String(value ?? "").replace(/^models\//i, "").trim().toLowerCase();
}

function applyCachedDecision(rows, entry) {
  if (entry.mode === "empty") return [];
  if (entry.mode === "fail_open") return rows;
  return rows.filter((row) => {
    const id = normalizeModelIdentifier(row?.id);
    const model = normalizeModelIdentifier(row?.model);
    return (id && entry.ids.has(id)) || (model && entry.ids.has(model));
  });
}

function candidateModelsUrls(baseUrl) {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (/\/(v1|v1beta)$/i.test(trimmed)) {
    return [`${trimmed}/models`];
  }
  return [`${trimmed}/v1/models`, `${trimmed}/models`];
}

export async function filterCodexCatalogWithUpstream({
  rows,
  access,
  fetchImpl = globalThis.fetch,
  cache = new Map()
}) {
  if (!Array.isArray(rows) || rows.length === 0) return rows;
  if (!access?.discoveryBaseUrl || !access?.apiKey || typeof fetchImpl !== "function") return rows;

  const keyHash = crypto.createHash("sha256").update(access.apiKey).digest("hex").slice(0, 16);
  const cacheKey = `${access.discoveryBaseUrl}::${keyHash}`;
  const now = Date.now();
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return applyCachedDecision(rows, cached);
  }

  const urls = candidateModelsUrls(access.discoveryBaseUrl);
  for (const url of urls) {
    try {
      const res = await fetchImpl(url, {
        method: "GET",
        headers: { Authorization: `Bearer ${access.apiKey}` },
        signal: AbortSignal.timeout(3_500)
      });
      if (res?.ok) {
        const payload = await res.json();
        const rawList = Array.isArray(payload?.data)
          ? payload.data
          : Array.isArray(payload?.models)
            ? payload.models
            : null;
        if (rawList !== null) {
          const ids = new Set();
          for (const item of rawList) {
            const norm = normalizeModelIdentifier(item?.id ?? item?.model ?? item?.name);
            if (norm) ids.add(norm);
          }
          if (ids.size > 0) {
            const entry = { mode: "intersect", ids, expiresAt: Date.now() + UPSTREAM_MATCH_TTL_MS };
            cache.set(cacheKey, entry);
            return applyCachedDecision(rows, entry);
          }
          if (access.isOplGateway) {
            const entry = { mode: "empty", expiresAt: Date.now() + UPSTREAM_EMPTY_TTL_MS };
            cache.set(cacheKey, entry);
            return [];
          }
          const entry = { mode: "fail_open", expiresAt: Date.now() + UPSTREAM_FAIL_OPEN_TTL_MS };
          cache.set(cacheKey, entry);
          return rows;
        }
      } else if ((res?.status === 401 || res?.status === 403) && access.isOplGateway) {
        const entry = { mode: "empty", expiresAt: Date.now() + UPSTREAM_EMPTY_TTL_MS };
        cache.set(cacheKey, entry);
        return [];
      }
    } catch {
      // Fail-open on network errors or timeouts.
    }
  }

  const fallback = { mode: "fail_open", expiresAt: Date.now() + UPSTREAM_FAIL_OPEN_TTL_MS };
  cache.set(cacheKey, fallback);
  return rows;
}
