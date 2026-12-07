import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveEffectiveStateDir, resolveOplCoreStateDir } from "@gaofeng21cn/opl-host-kit/host-mcp-topology";

export const OPL_GATEWAY_GEMINI_BASE_URL = "https://gateway.medopl.com";

export const SCRUBBED_AGY_ENV_VARS = [
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "GOOGLE_CLOUD_QUOTA_PROJECT",
  "CLOUDSDK_CORE_PROJECT",
  "GCLOUD_PROJECT",
  "VERTEX_PROJECT",
  "VERTEXAI_PROJECT",
  "VERTEXAI_LOCATION"
];

function isExecutable(filePath) {
  if (!filePath || typeof filePath !== "string") return false;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (process.platform !== "win32") {
      fs.accessSync(filePath, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function defaultManagedRuntimeRoots(home, env) {
  if (env.OPL_RUNTIME_ROOT?.trim()) {
    return [path.resolve(env.OPL_RUNTIME_ROOT.trim())];
  }
  if (process.platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim() || path.join(home, "AppData", "Local");
    return [path.join(localAppData, "OPL", "runtime")];
  }
  if (process.platform === "darwin") {
    return [
      path.join(home, "Library", "Application Support", "OPL", "runtime"),
      path.join(home, "Library", "Application Support", "opl-studio", "runtime")
    ];
  }
  const xdgState = env.XDG_STATE_HOME?.trim() || path.join(home, ".local", "state");
  return [path.join(xdgState, "opl", "runtime")];
}

export function readEngineSourcePreference(stateDir, env = process.env) {
  const envOverride = env.OPL_ENGINE_SOURCE?.trim()?.toLowerCase();
  if (envOverride === "external" || envOverride === "managed") return envOverride;
  const dirs = [...new Set([
    resolveOplCoreStateDir(stateDir, env),
    resolveEffectiveStateDir(stateDir, env)
  ].filter(Boolean))];
  for (const dir of dirs) {
    const prefFile = path.join(dir, "engine-preferences.json");
    try {
      const st = fs.lstatSync(prefFile);
      if (st.isSymbolicLink() || !st.isFile()) continue;
      const parsed = JSON.parse(fs.readFileSync(prefFile, "utf8"));
      if (parsed?.engine_source === "external" || parsed?.engine_source === "managed") {
        return parsed.engine_source;
      }
    } catch {
      // Try next candidate state directory.
    }
  }
  return "managed";
}

function isSameDir(dirA, dirB) {
  const normA = path.resolve(dirA);
  const normB = path.resolve(dirB);
  return process.platform === "win32"
    ? normA.toLowerCase() === normB.toLowerCase()
    : normA === normB;
}

export function resolveAgyExecutable(env = process.env, stateDir = undefined) {
  const autoPinnedByDesktop =
    env.OPL_AGY_RUNTIME_SOURCE === "opl_managed_current"
    || env.OPL_AGY_RUNTIME_SOURCE === "opl_desktop_discovered";
  const explicit = (!autoPinnedByDesktop ? env.OPL_AGY_BIN?.trim() : "") || env.AGY_CLI_COMMAND?.trim();
  if (explicit) {
    return isExecutable(explicit) ? { path: explicit, source: "env" } : null;
  }

  const home = env.HOME?.trim() || env.USERPROFILE?.trim() || os.homedir();
  const runtimeBins = defaultManagedRuntimeRoots(home, env).map((root) => path.join(root, "current", "bin"));
  const binName = process.platform === "win32" ? "agy.exe" : "agy";
  const sourceMode = readEngineSourcePreference(stateDir, env);

  const externalDirs = [
    "/Applications/Antigravity.app/Contents/Resources/app/bin",
    path.join(home, ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    ...(env.PATH ?? "").split(path.delimiter).map((item) => item.trim()).filter(Boolean)
  ].filter((dir) => !runtimeBins.some((rb) => isSameDir(dir, rb)));

  const candidateDirs = sourceMode === "external"
    ? [...externalDirs, ...runtimeBins]
    : [...runtimeBins, ...externalDirs];

  for (const dir of candidateDirs) {
    const candidate = path.join(dir, binName);
    if (isExecutable(candidate)) {
      const isManaged = runtimeBins.some((rb) => isSameDir(dir, rb));
      return { path: candidate, source: isManaged ? "managed_runtime" : "discovered" };
    }
    if (process.platform === "win32") {
      const cmdCandidate = path.join(dir, "agy.cmd");
      if (isExecutable(cmdCandidate)) {
        return { path: cmdCandidate, source: "discovered" };
      }
    }
  }
  return null;
}

export function normalizeGeminiGatewayBaseUrl(rawUrl) {
  const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!trimmed) return OPL_GATEWAY_GEMINI_BASE_URL;
  return trimmed.replace(/\/+$/, "").replace(/\/(v1beta|v1)$/i, "") || OPL_GATEWAY_GEMINI_BASE_URL;
}

function readManagedGeminiCredentials(stateDir, env = process.env) {
  const candidates = [...new Set([
    resolveOplCoreStateDir(stateDir, env),
    resolveEffectiveStateDir(stateDir, env)
  ])];
  for (const dir of candidates) {
    const credentialPath = path.join(dir, "gateway", "gemini-credentials.json");
    try {
      const stat = fs.lstatSync(credentialPath);
      if (stat.isSymbolicLink() || !stat.isFile()) continue;
      if (process.platform !== "win32" && (stat.mode & 0o177) !== 0) continue;
      const parsed = JSON.parse(fs.readFileSync(credentialPath, "utf8"));
      if (parsed?.surface_kind === "opl_gateway_gemini_credentials.v1" && typeof parsed.api_key === "string" && parsed.api_key.trim()) {
        return parsed;
      }
    } catch {
      // Try next candidate state directory.
    }
  }
  return null;
}

function readGatewayAccountConnected(stateDir, env = process.env) {
  const effectiveStateDir = resolveEffectiveStateDir(stateDir, env);
  const accountPath = path.join(effectiveStateDir, "gateway", "account.json");
  try {
    const stat = fs.lstatSync(accountPath);
    if (stat.isSymbolicLink() || !stat.isFile()) return false;
    if (process.platform !== "win32" && (stat.mode & 0o177) !== 0) return false;
    const parsed = JSON.parse(fs.readFileSync(accountPath, "utf8"));
    if (parsed?.surface_kind !== "opl_gateway_account_state.v1") return false;
    return !["disconnect_pending", "reauth_required"].includes(String(parsed?.status ?? ""));
  } catch {
    return false;
  }
}

export function resolveAgyManagedHomeDir(stateDir, env = process.env) {
  if (env.OPL_AGY_HOME?.trim()) return path.resolve(env.OPL_AGY_HOME.trim());
  const effectiveStateDir = resolveEffectiveStateDir(stateDir, env);
  return path.join(effectiveStateDir, "carriers", "agy-home");
}

function applyDeterministicStartupFlags(nextEnv) {
  nextEnv.AGY_CLI_DISABLE_AUTO_UPDATE = "true";
  nextEnv.NO_UPDATE_NOTIFIER = "1";
  nextEnv.DO_NOT_TRACK = "1";
  nextEnv.ANTIGRAVITY_SENTRY_SAMPLE_RATE = "0";
}

export function resolveAgyLaunchEnvironment({ stateDir, env = process.env } = {}) {
  const nextEnv = { ...env };
  const stored = readManagedGeminiCredentials(stateDir, env);
  const gatewayConnected = readGatewayAccountConnected(stateDir, env);
  const manualKey = env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim() || null;
  const explicitBaseUrl = env.GOOGLE_GEMINI_BASE_URL?.trim()
    ? normalizeGeminiGatewayBaseUrl(env.GOOGLE_GEMINI_BASE_URL)
    : null;
  const useManaged = Boolean(stored?.api_key) && (stored.activated === true || gatewayConnected || !manualKey);

  if (useManaged && stored) {
    for (const key of SCRUBBED_AGY_ENV_VARS) delete nextEnv[key];
    const baseUrl = normalizeGeminiGatewayBaseUrl(stored.base_url);
    nextEnv.GOOGLE_GEMINI_BASE_URL = baseUrl;
    nextEnv.GEMINI_API_KEY = stored.api_key;
    applyDeterministicStartupFlags(nextEnv);
    return {
      env: nextEnv,
      source: "opl_gateway",
      baseUrl,
      discoveryBaseUrl: baseUrl,
      apiKeyPresent: true,
      gatewayWithoutGemini: false,
      nativeAuthPossible: false
    };
  }

  if (gatewayConnected && !stored?.api_key && !manualKey) {
    applyDeterministicStartupFlags(nextEnv);
    return {
      env: nextEnv,
      source: "opl_gateway_no_gemini_group",
      baseUrl: null,
      discoveryBaseUrl: null,
      apiKeyPresent: false,
      gatewayWithoutGemini: true,
      nativeAuthPossible: false
    };
  }

  if (manualKey) {
    for (const key of SCRUBBED_AGY_ENV_VARS) delete nextEnv[key];
    nextEnv.GEMINI_API_KEY = manualKey;
    if (explicitBaseUrl) {
      nextEnv.GOOGLE_GEMINI_BASE_URL = explicitBaseUrl;
    } else {
      delete nextEnv.GOOGLE_GEMINI_BASE_URL;
    }
    const defaultGoogleEndpoint = ["https:", "", "generativelanguage.googleapis.com"].join("/");
    const discoveryBaseUrl = explicitBaseUrl ?? defaultGoogleEndpoint;
    applyDeterministicStartupFlags(nextEnv);
    return {
      env: nextEnv,
      source: explicitBaseUrl === OPL_GATEWAY_GEMINI_BASE_URL ? "opl_gateway" : "manual_env",
      baseUrl: explicitBaseUrl,
      discoveryBaseUrl,
      apiKeyPresent: true,
      gatewayWithoutGemini: false,
      nativeAuthPossible: false
    };
  }

  // Native AGY CLI mode (e.g., pre-logged Google subscription OAuth or local ADC):
  // keep user's Google auth environment intact until OPL Gateway login overrides it.
  applyDeterministicStartupFlags(nextEnv);
  return {
    env: nextEnv,
    source: "native_agy",
    baseUrl: null,
    discoveryBaseUrl: null,
    apiKeyPresent: false,
    gatewayWithoutGemini: false,
    nativeAuthPossible: Boolean(resolveAgyExecutable(env, stateDir))
  };
}
