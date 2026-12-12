import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveEffectiveStateDir, resolveOplCoreStateDir } from "./host-mcp-topology.mjs";

const LEGACY_OPL_GATEWAY_HOSTS = new Set(["gateway.medopl.com", "gflabtoken.cn"]);
const DEFAULT_OPL_GATEWAY_BASE_URL = "https://gateway.medopl.com/v1";
const DEFAULT_GATEWAY_SECRET_PATH = "/run/secrets/opl_gateway_api_key";

function readSecretFileSafe(filePath) {
  if (!filePath) return null;
  try {
    return nonEmpty(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

export function readManagedGatewayConfig({ env = process.env } = {}) {
  const explicitKey = nonEmpty(env.OPL_GATEWAY_API_KEY);
  const secretFile = nonEmpty(env.OPL_GATEWAY_API_KEY_FILE)
    || (env.OPL_DATA_DIR?.trim() === "/data" || fs.existsSync(DEFAULT_GATEWAY_SECRET_PATH) ? DEFAULT_GATEWAY_SECRET_PATH : null);
  const fileKey = explicitKey ? null : readSecretFileSafe(secretFile);
  const apiKey = explicitKey || fileKey;
  const baseUrl = (nonEmpty(env.OPL_GATEWAY_BASE_URL) || nonEmpty(env.OPL_CODEX_BASE_URL) || DEFAULT_OPL_GATEWAY_BASE_URL).replace(/\/+$/, "");
  return {
    apiKey,
    baseUrl,
    hasManagedSecret: Boolean(apiKey)
  };
}

function upsertTomlTableEntries(lines, tableName, entries) {
  const nextLines = [...lines];
  let sectionStart = -1;
  let sectionEnd = nextLines.length;
  for (let i = 0; i < nextLines.length; i += 1) {
    const clean = stripTomlComment(nextLines[i]).trim();
    if (!clean.startsWith("[")) continue;
    const match = /^\[\s*([^\]]+?)\s*\]$/.exec(clean);
    if (match && match[1].trim() === tableName) {
      sectionStart = i;
      for (let j = i + 1; j < nextLines.length; j += 1) {
        if (stripTomlComment(nextLines[j]).trim().startsWith("[")) {
          sectionEnd = j;
          break;
        }
      }
      break;
    }
  }

  const wanted = Object.fromEntries(entries);
  if (sectionStart === -1) {
    if (nextLines.length && nextLines.at(-1) !== "") nextLines.push("");
    nextLines.push(`[${tableName}]`, ...entries.map(([key, value]) => `${key} = ${JSON.stringify(value)}`));
    return nextLines;
  }

  const section = nextLines.slice(sectionStart, sectionEnd);
  const seen = new Set();
  const updatedSection = section.map((line, idx) => {
    if (idx === 0) return line;
    const clean = stripTomlComment(line).trim();
    const eq = clean.indexOf("=");
    if (eq <= 0) return line;
    const key = parseTomlKey(clean.slice(0, eq));
    if (!key || !Object.hasOwn(wanted, key)) return line;
    seen.add(key);
    return `${key} = ${JSON.stringify(wanted[key])}`;
  });
  let insertAt = updatedSection.length;
  while (insertAt > 1 && updatedSection[insertAt - 1].trim() === "") {
    insertAt -= 1;
  }
  const missing = entries
    .filter(([key]) => !seen.has(key))
    .map(([key, value]) => `${key} = ${JSON.stringify(value)}`);
  updatedSection.splice(insertAt, 0, ...missing);
  return [...nextLines.slice(0, sectionStart), ...updatedSection, ...nextLines.slice(sectionEnd)];
}

export function isPoisonedSub2ApiModelsCache(cache) {
  const models = Array.isArray(cache?.models) ? cache.models : [];
  return models.some((entry) => {
    if (!entry || typeof entry !== "object") return false;
    if (typeof entry.description === "string" && /sub2api/i.test(entry.description)) {
      return true;
    }
    if (entry.slug === "gpt-6.3-astra") {
      if (entry.default_reasoning_level === "none") return true;
      if (
        Array.isArray(entry.supported_reasoning_levels)
        && entry.supported_reasoning_levels.length > 0
        && entry.supported_reasoning_levels.every((level) => level?.effort === "none")
      ) {
        return true;
      }
    }
    return false;
  });
}

export function prunePoisonedModelsCache(codexHome) {
  const cachePath = path.join(codexHome, "models_cache.json");
  const parsed = readJsonSafe(cachePath);
  if (!parsed || !isPoisonedSub2ApiModelsCache(parsed)) {
    return { pruned: false, cachePath };
  }
  try {
    fs.rmSync(cachePath, { force: true });
    return { pruned: true, cachePath };
  } catch {
    return { pruned: false, cachePath };
  }
}

function upsertManagedGatewayToml(tomlText, { baseUrl, apiKey, setDefaultProvider, disableRemoteModelDiscovery = false }) {
  const lines = tomlText ? tomlText.split(/\r?\n/) : [];
  const firstTableIdx = lines.findIndex((line) => stripTomlComment(line).trim().startsWith("["));
  const rootEnd = firstTableIdx === -1 ? lines.length : firstTableIdx;
  const rootLines = lines.slice(0, rootEnd);
  const hasRootProvider = rootLines.some((line) => {
    const clean = stripTomlComment(line).trim();
    const eq = clean.indexOf("=");
    return eq > 0 && parseTomlKey(clean.slice(0, eq)) === "model_provider";
  });
  if (setDefaultProvider && !hasRootProvider) {
    rootLines.unshift(`model_provider = "oplgateway"`);
  }

  let tailLines = upsertTomlTableEntries(lines.slice(rootEnd), "model_providers.oplgateway", [
    ["name", "OPL Gateway"],
    ["base_url", baseUrl],
    ["experimental_bearer_token", apiKey]
  ]);
  if (disableRemoteModelDiscovery) {
    // Sub2API /v1/models synthesizes custom models with reasoning effort "none", which would poison built-in gpt-6.3-astra metadata.
    tailLines = upsertTomlTableEntries(tailLines, "features", [
      ["remote_models", false],
      ["api_key_model_discovery", false]
    ]);
  }
  const combined = [...rootLines];
  if (combined.length && combined.at(-1) !== "" && tailLines.length) combined.push("");
  combined.push(...tailLines);
  return `${combined.join("\n").replace(/\n+$/, "")}\n`;
}

export function ensureManagedGatewayCodexConfig({ env = process.env } = {}) {
  const managed = readManagedGatewayConfig({ env });
  if (!managed.hasManagedSecret || !managed.apiKey) {
    return { configured: false, reason: "managed_secret_absent" };
  }
  const codexHome = resolveCodexHome(env);
  const configPath = path.join(codexHome, "config.toml");
  let before = "";
  try {
    before = fs.readFileSync(configPath, "utf8");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const parsed = parseCodexConfigMinimal(before);
  const setDefaultProvider = !nonEmpty(parsed.model_provider);
  const disableRemoteModelDiscovery = parsed.model_provider === "oplgateway" || setDefaultProvider;
  const cachePrune = disableRemoteModelDiscovery ? prunePoisonedModelsCache(codexHome) : { pruned: false };
  const currentOplGateway = parsed.model_providers?.oplgateway;
  const discoveryDisabledInConfig = !disableRemoteModelDiscovery
    || (parsed.features?.remote_models === false && parsed.features?.api_key_model_discovery === false);
  if (
    (parsed.model_provider === "oplgateway" || !setDefaultProvider)
    && currentOplGateway?.base_url?.replace(/\/+$/, "") === managed.baseUrl
    && currentOplGateway?.experimental_bearer_token === managed.apiKey
    && currentOplGateway?.name
    && discoveryDisabledInConfig
  ) {
    return {
      configured: true,
      updated: false,
      providerId: "oplgateway",
      baseUrl: managed.baseUrl,
      configPath,
      modelsCachePruned: cachePrune.pruned
    };
  }
  const next = upsertManagedGatewayToml(before, {
    baseUrl: managed.baseUrl,
    apiKey: managed.apiKey,
    setDefaultProvider,
    disableRemoteModelDiscovery
  });
  fs.mkdirSync(codexHome, { recursive: true, mode: 0o700 });
  const tmpPath = path.join(codexHome, `.config.toml.tmp-${process.pid}-${Date.now()}`);
  try {
    fs.writeFileSync(tmpPath, next, { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmpPath, configPath);
  } finally {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // Ignore temporary cleanup failures after atomic rename.
    }
  }
  return {
    configured: true,
    updated: true,
    providerId: "oplgateway",
    baseUrl: managed.baseUrl,
    configPath,
    modelsCachePruned: cachePrune.pruned
  };
}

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
    model_providers: {},
    features: {}
  };
  if (typeof tomlText !== "string" || !tomlText.trim()) return result;

  let currentProvider = null;
  let currentTable = null;
  let inOtherTable = false;

  for (const rawLine of tomlText.split(/\r?\n/)) {
    const clean = stripTomlComment(rawLine).trim();
    if (!clean) continue;

    if (clean.startsWith("[")) {
      const headerMatch = /^\[\s*([^\]]+?)\s*\]$/.exec(clean);
      if (!headerMatch) {
        currentProvider = null;
        currentTable = null;
        inOtherTable = true;
        continue;
      }
      const header = headerMatch[1].trim();
      const providerMatch = /^model_providers\.(.+)$/.exec(header);
      if (providerMatch) {
        const providerId = parseTomlKey(providerMatch[1]);
        if (providerId) {
          currentProvider = providerId;
          currentTable = null;
          inOtherTable = false;
          result.model_providers[providerId] ??= {};
          continue;
        }
      }
      if (header === "features") {
        currentProvider = null;
        currentTable = "features";
        inOtherTable = false;
        continue;
      }
      currentProvider = null;
      currentTable = null;
      inOtherTable = true;
      continue;
    }

    const eqIndex = clean.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = parseTomlKey(clean.slice(0, eqIndex));
    if (!key) continue;
    const rawValue = clean.slice(eqIndex + 1).trim();

    if (!currentProvider && !currentTable && !inOtherTable) {
      if (key === "model_provider") {
        const str = unquoteTomlString(rawValue);
        if (str) result.model_provider = str;
      }
      continue;
    }

    if (currentTable === "features") {
      if (rawValue === "true") result.features[key] = true;
      else if (rawValue === "false") result.features[key] = false;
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

export function readGatewayAccountRecord(stateDir, env) {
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

export function isOfficialOpenAiBaseUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase();
    return host === "api.openai.com" || host === "chatgpt.com";
  } catch {
    return false;
  }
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

  const managedGateway = readManagedGatewayConfig({ env });
  const envApiKey = nonEmpty(env.OPL_CODEX_API_KEY)
    || nonEmpty(env.CODEX_API_KEY)
    || nonEmpty(env.OPENAI_API_KEY)
    || managedGateway.apiKey;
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
    const discoveryBaseUrl = baseUrl && !isOfficialOpenAiBaseUrl(baseUrl) ? baseUrl : null;

    if (baseUrl && apiKey) {
      return {
        ready: true,
        source: isOplGateway ? "opl_gateway" : "custom_provider",
        isOplGateway,
        discoveryBaseUrl,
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

  const envBaseUrl = (nonEmpty(env.OPL_CODEX_BASE_URL) || nonEmpty(env.OPENAI_BASE_URL))?.replace(/\/+$/, "") ?? null;
  if (envBaseUrl && !isOfficialOpenAiBaseUrl(envBaseUrl)) {
    const apiKey = authApiKey || envApiKey;
    const isOplGateway = isOplGatewayCodexBaseUrl(envBaseUrl);
    if (apiKey) {
      return {
        ready: true,
        source: isOplGateway ? "opl_gateway" : "custom_provider",
        isOplGateway,
        discoveryBaseUrl: envBaseUrl,
        apiKey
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
    const resolvedKey = authApiKey || envApiKey;
    if (managedGateway.hasManagedSecret && resolvedKey === managedGateway.apiKey) {
      return {
        ready: true,
        source: "opl_gateway",
        isOplGateway: true,
        discoveryBaseUrl: managedGateway.baseUrl,
        apiKey: resolvedKey
      };
    }
    return {
      ready: true,
      source: "openai_api_key",
      isOplGateway: false,
      discoveryBaseUrl: null,
      apiKey: resolvedKey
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
