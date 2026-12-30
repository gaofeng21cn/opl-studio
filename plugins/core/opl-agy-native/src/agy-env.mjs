import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveAgyManagedHomeDir, resolveEffectiveStateDir, resolveOplCoreStateDir } from "@gaofeng21cn/opl-host-kit/host-mcp-topology";
import { isOplGatewayCodexBaseUrl, readGatewayAccountRecord, resolveCodexModelAccess } from "@gaofeng21cn/opl-host-kit/codex-model-access";

export { resolveAgyManagedHomeDir };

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

function resolveCodexDelegation(stateDir, env) {
  const home = env.HOME?.trim() || env.USERPROFILE?.trim() || os.homedir();
  const runtimeRoots = defaultManagedRuntimeRoots(home, env);
  const runtimeBins = runtimeRoots.map((root) => path.join(root, "current", "bin"));
  const pathEntries = (env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const binName = process.platform === "win32" ? "codex.exe" : "codex";
  const codexPath = [
    env.OPL_CODEX_BIN?.trim(),
    env.CODEX_BIN?.trim(),
    ...[...runtimeBins, "/opt/codex/bin", path.join(home, ".local", "bin"), ...pathEntries]
      .map((directory) => path.join(directory, binName))
  ].find(isExecutable);
  const nativeHome = path.join(home, ".codex");
  const managedHome = path.join(resolveEffectiveStateDir(stateDir, env), "codex");
  return {
    codexPath: codexPath ? path.resolve(codexPath) : null,
    codexHome: env.CODEX_HOME?.trim() || (fs.existsSync(nativeHome) || !fs.existsSync(managedHome) ? nativeHome : managedHome),
    pathEntries: [
      ...runtimeBins,
      ...runtimeRoots.flatMap((root) => ["uv/bin", "current/uv/bin"].map((directory) => path.join(root, directory)))
    ].filter((directory) => fs.existsSync(directory)).concat(pathEntries)
  };
}

export function resolveCodexSupervisorScriptPath(agyHomeDir, env = process.env, scriptName = "codex-ctl.mjs") {
  const home = env.HOME?.trim() || env.USERPROFILE?.trim() || os.homedir();
  const explicitOverride = scriptName === "codex-ctl.mjs"
    ? env.CODEX_SUPERVISOR_CTL?.trim()
    : scriptName === "bridge-daemon.mjs"
      ? env.CODEX_SUPERVISOR_DAEMON?.trim()
      : null;
  const candidates = [
    explicitOverride,
    agyHomeDir
      ? path.join(agyHomeDir, "config", "plugins", "codex-supervisor", "skills", "codex-supervisor", "scripts", scriptName)
      : null,
    home
      ? path.join(home, ".gemini", "config", "plugins", "codex-supervisor", "skills", "codex-supervisor", "scripts", scriptName)
      : null
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) {
        return path.resolve(candidate);
      }
    } catch {
      // Try next candidate path.
    }
  }
  return null;
}

export function resolveCodexSupervisorCtlPath(agyHomeDir, env = process.env) {
  return resolveCodexSupervisorScriptPath(agyHomeDir, env, "codex-ctl.mjs");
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
  const account = readGatewayAccountRecord(stateDir, env);
  const gatewayConnected = Boolean(account && !["disconnect_pending", "reauth_required"].includes(String(account.status ?? "")));
  const manualKey = env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim() || null;
  const explicitBaseUrl = env.GOOGLE_GEMINI_BASE_URL?.trim()
    ? normalizeGeminiGatewayBaseUrl(env.GOOGLE_GEMINI_BASE_URL)
    : null;
  const useManaged = Boolean(stored?.api_key) && (stored.activated === true || gatewayConnected || !manualKey);
  const { codexPath, codexHome, pathEntries } = resolveCodexDelegation(stateDir, env);
  const agyHomeDir = resolveAgyManagedHomeDir(stateDir, env);
  nextEnv.GEMINI_HOME = agyHomeDir;
  nextEnv.CODEX_BRIDGE_STATE_DIR = path.join(resolveEffectiveStateDir(stateDir, env), "carriers", "codex-supervisor-state");
  const codexSupervisorCtl = resolveCodexSupervisorScriptPath(agyHomeDir, env, "codex-ctl.mjs");
  if (codexSupervisorCtl) {
    nextEnv.CODEX_SUPERVISOR_CTL = codexSupervisorCtl;
  } else {
    delete nextEnv.CODEX_SUPERVISOR_CTL;
  }
  const codexSupervisorDaemon = resolveCodexSupervisorScriptPath(agyHomeDir, env, "bridge-daemon.mjs");
  if (codexSupervisorDaemon) {
    nextEnv.CODEX_SUPERVISOR_DAEMON = codexSupervisorDaemon;
  } else {
    delete nextEnv.CODEX_SUPERVISOR_DAEMON;
  }
  if (codexPath) {
    nextEnv.CODEX_BIN = codexPath;
    nextEnv.CODEX_HOME = env.CODEX_HOME?.trim() ? env.CODEX_HOME : codexHome;
    nextEnv.PATH = [...new Set([path.dirname(codexPath), ...pathEntries])].join(path.delimiter);
  }
  const usesGateway = gatewayConnected || useManaged || (manualKey && isOplGatewayCodexBaseUrl(explicitBaseUrl));
  const codexDelegationAvailable = Boolean(codexPath
    && (!usesGateway || resolveCodexModelAccess({ stateDir, env: nextEnv }).ready));
  if (codexDelegationAvailable) delete nextEnv.OPL_CODEX_DELEGATION_UNAVAILABLE;
  else nextEnv.OPL_CODEX_DELEGATION_UNAVAILABLE = "1";
  applyDeterministicStartupFlags(nextEnv);

  if (useManaged && stored) {
    for (const key of SCRUBBED_AGY_ENV_VARS) delete nextEnv[key];
    const baseUrl = normalizeGeminiGatewayBaseUrl(stored.base_url);
    nextEnv.GOOGLE_GEMINI_BASE_URL = baseUrl;
    nextEnv.GEMINI_API_KEY = stored.api_key;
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
