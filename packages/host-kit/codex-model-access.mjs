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

function upsertManagedGatewayToml(tomlText, { baseUrl, apiKey, setDefaultProvider }) {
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

  const tailLines = lines.slice(rootEnd);
  let sectionStart = -1;
  let sectionEnd = tailLines.length;
  for (let i = 0; i < tailLines.length; i += 1) {
    const clean = stripTomlComment(tailLines[i]).trim();
    if (!clean.startsWith("[")) continue;
    const match = /^\[\s*model_providers\.(.+)\s*\]$/.exec(clean);
    if (match && parseTomlKey(match[1]) === "oplgateway") {
      sectionStart = i;
      for (let j = i + 1; j < tailLines.length; j += 1) {
        if (stripTomlComment(tailLines[j]).trim().startsWith("[")) {
          sectionEnd = j;
          break;
        }
      }
      break;
    }
  }

  const wanted = {
    name: "OPL Gateway",
    base_url: baseUrl,
    experimental_bearer_token: apiKey
  };
  if (sectionStart === -1) {
    const next = [...rootLines];
    if (next.length && next.at(-1) !== "") next.push("");
    next.push(...tailLines);
    if (next.length && next.at(-1) !== "") next.push("");
    next.push(
      "[model_providers.oplgateway]",
      `name = ${JSON.stringify(wanted.name)}`,
      `base_url = ${JSON.stringify(wanted.base_url)}`,
      `experimental_bearer_token = ${JSON.stringify(wanted.experimental_bearer_token)}`
    );
    return `${next.join("\n").replace(/\n+$/, "")}\n`;
  }

  const section = tailLines.slice(sectionStart, sectionEnd);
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
  for (const key of ["name", "base_url", "experimental_bearer_token"]) {
    if (!seen.has(key)) updatedSection.push(`${key} = ${JSON.stringify(wanted[key])}`);
  }
  const combined = [...rootLines, ...tailLines.slice(0, sectionStart), ...updatedSection, ...tailLines.slice(sectionEnd)];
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
  const currentOplGateway = parsed.model_providers?.oplgateway;
  if (
    (parsed.model_provider === "oplgateway" || !setDefaultProvider)
    && currentOplGateway?.base_url?.replace(/\/+$/, "") === managed.baseUrl
    && currentOplGateway?.experimental_bearer_token === managed.apiKey
    && currentOplGateway?.name
  ) {
    return { configured: true, updated: false, providerId: "oplgateway", baseUrl: managed.baseUrl, configPath };
  }
  const next = upsertManagedGatewayToml(before, {
    baseUrl: managed.baseUrl,
    apiKey: managed.apiKey,
    setDefaultProvider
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
  return { configured: true, updated: true, providerId: "oplgateway", baseUrl: managed.baseUrl, configPath };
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
