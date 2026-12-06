import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveEffectiveStateDir, resolveOplCoreStateDir } from "@gaofeng21cn/opl-host-kit/host-mcp-topology";

const LEGACY_OPL_GATEWAY_HOSTS = new Set(["gateway.medopl.com", "gflabtoken.cn"]);
const UPSTREAM_MATCH_TTL_MS = 30_000;
const UPSTREAM_EMPTY_TTL_MS = 15_000;
const UPSTREAM_FAIL_OPEN_TTL_MS = 10_000;

function stripTomlComment(line) {
  let quote = null;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote === '"') {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        quote = null;
      }
      continue;
    }
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "#") {
      return line.slice(0, i);
    }
  }
  return line;
}

function unquoteTomlString(raw) {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1);
  }
  return null;
}

function parseTomlKey(raw) {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    return unquoteTomlString(trimmed);
  }
  return /^[A-Za-z0-9_-]+$/.test(trimmed) ? trimmed : null;
}

export function parseCodexConfigMinimal(tomlText) {
  const result = {
    model_provider: null,
    model_providers: {}
  };
  if (typeof tomlText !== "string" || !tomlText.trim()) return result;

  let currentProvider = null;
  let inOtherTable = false;

  for (const rawLine of tomlText.split(/\r?\n/)) {
    const clean = stripTomlComment(rawLine).trim();
    if (!clean) continue;

    if (clean.startsWith("[")) {
      const headerMatch = /^\[\s*([^\]]+?)\s*\]$/.exec(clean);
      if (!headerMatch) {
        currentProvider = null;
        inOtherTable = true;
        continue;
      }
      const header = headerMatch[1].trim();
      const providerMatch = /^model_providers\.(.+)$/.exec(header);
      if (providerMatch) {
        const providerId = parseTomlKey(providerMatch[1]);
        if (providerId) {
          currentProvider = providerId;
          inOtherTable = false;
          result.model_providers[providerId] ??= {};
          continue;
        }
      }
      currentProvider = null;
      inOtherTable = true;
      continue;
    }

    const eqIndex = clean.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = parseTomlKey(clean.slice(0, eqIndex));
    if (!key) continue;
    const rawValue = clean.slice(eqIndex + 1).trim();

    if (!currentProvider && !inOtherTable) {
      if (key === "model_provider") {
        const str = unquoteTomlString(rawValue);
        if (str) result.model_provider = str;
      }
      continue;
    }

    if (currentProvider) {
      const target = result.model_providers[currentProvider];
      if (key === "requires_openai_auth") {
        if (rawValue === "true") target.requires_openai_auth = true;
        else if (rawValue === "false") target.requires_openai_auth = false;
      } else if (["base_url", "experimental_bearer_token", "env_key", "name"].includes(key)) {
        const str = unquoteTomlString(rawValue);
        if (str !== null) target[key] = str;
      }
    }
  }

  return result;
}

export function isOplGatewayCodexBaseUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return LEGACY_OPL_GATEWAY_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function readGatewayAccountRecord(stateDir, env) {
  const dirs = [...new Set([
    resolveOplCoreStateDir(stateDir, env),
    resolveEffectiveStateDir(stateDir, env)
  ])];
  for (const dir of dirs) {
    const accountPath = path.join(dir, "gateway", "account.json");
    try {
      const stat = fs.lstatSync(accountPath);
      if (stat.isSymbolicLink() || !stat.isFile()) continue;
      if (process.platform !== "win32" && (stat.mode & 0o177) !== 0) continue;
      const parsed = JSON.parse(fs.readFileSync(accountPath, "utf8"));
      if (parsed?.surface_kind === "opl_gateway_account_state.v1") return parsed;
    } catch {
      // Try next directory.
    }
  }
  return null;
}

function resolveCodexHome(env = process.env) {
  const explicit = env.CODEX_HOME?.trim();
  if (explicit) return path.resolve(explicit);
  const home = env.HOME?.trim() || env.USERPROFILE?.trim() || os.homedir();
  return path.join(home, ".codex");
}

function nonEmpty(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function resolveCodexModelAccess({ env = process.env, stateDir } = {}) {
  const codexHome = resolveCodexHome(env);
  let configText = "";
  try {
    configText = fs.readFileSync(path.join(codexHome, "config.toml"), "utf8");
  } catch {
    configText = "";
  }
  const config = parseCodexConfigMinimal(configText);
  const auth = readJsonSafe(path.join(codexHome, "auth.json"));
  const gatewayAccount = readGatewayAccountRecord(stateDir, env);
  const gatewayAccountConnected = Boolean(
    gatewayAccount
    && !["disconnect_pending", "reauth_required"].includes(String(gatewayAccount.status ?? ""))
  );

  const envApiKey = nonEmpty(env.OPL_CODEX_API_KEY)
    || nonEmpty(env.CODEX_API_KEY)
    || nonEmpty(env.OPENAI_API_KEY);
  const authChatGpt = auth?.auth_mode === "chatgpt" && Boolean(auth.tokens);
  const authApiKey = nonEmpty(auth?.OPENAI_API_KEY);

  const selectedProviderId = nonEmpty(config.model_provider);
  const selectedProvider = selectedProviderId && Object.hasOwn(config.model_providers, selectedProviderId)
    ? config.model_providers[selectedProviderId]
    : null;

  if (selectedProviderId && selectedProvider) {
    const baseUrl = nonEmpty(selectedProvider.base_url)?.replace(/\/+$/, "") ?? null;
    const envKeyName = nonEmpty(selectedProvider.env_key);
    const providerEnvKey = envKeyName ? nonEmpty(env[envKeyName]) : null;
    const apiKey = nonEmpty(selectedProvider.experimental_bearer_token)
      || providerEnvKey
      || authApiKey
      || envApiKey;
    const isOplGateway = isOplGatewayCodexBaseUrl(baseUrl);

    if (baseUrl && apiKey) {
      return {
        ready: true,
        source: isOplGateway ? "opl_gateway" : "custom_provider",
        isOplGateway,
        discoveryBaseUrl: baseUrl,
        apiKey
      };
    }
    if (baseUrl && !apiKey && selectedProvider.requires_openai_auth === true && authChatGpt) {
      return {
        ready: true,
        source: isOplGateway ? "opl_gateway" : "custom_provider",
        isOplGateway,
        discoveryBaseUrl: null,
        apiKey: null
      };
    }
    return {
      ready: false,
      source: isOplGateway ? "opl_gateway_unconfigured" : "custom_provider_unconfigured",
      isOplGateway,
      discoveryBaseUrl: null,
      apiKey: null
    };
  }

  if (authChatGpt) {
    return {
      ready: true,
      source: "chatgpt_login",
      isOplGateway: false,
      discoveryBaseUrl: null,
      apiKey: null
    };
  }

  if (authApiKey || envApiKey) {
    return {
      ready: true,
      source: "openai_api_key",
      isOplGateway: false,
      discoveryBaseUrl: null,
      apiKey: authApiKey || envApiKey
    };
  }

  if (gatewayAccountConnected && !gatewayAccount?.key_id) {
    return {
      ready: false,
      source: "opl_gateway_no_codex_group",
      isOplGateway: true,
      discoveryBaseUrl: null,
      apiKey: null
    };
  }

  return {
    ready: false,
    source: "unconfigured",
    isOplGateway: false,
    discoveryBaseUrl: null,
    apiKey: null
  };
}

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
