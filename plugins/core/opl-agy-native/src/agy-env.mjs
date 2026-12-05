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

export function resolveAgyExecutable(env = process.env) {
  const explicit = env.OPL_AGY_BIN?.trim() || env.AGY_CLI_COMMAND?.trim();
  if (explicit) {
    return isExecutable(explicit) ? { path: explicit, source: "env" } : null;
  }

  const home = env.HOME?.trim() || env.USERPROFILE?.trim() || os.homedir();
  const runtimeBins = defaultManagedRuntimeRoots(home, env).map((root) => path.join(root, "current", "bin"));
  const binName = process.platform === "win32" ? "agy.exe" : "agy";

  const candidateDirs = [
    ...runtimeBins,
    "/Applications/Antigravity.app/Contents/Resources/app/bin",
    path.join(home, ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    ...(env.PATH ?? "").split(path.delimiter).map((item) => item.trim()).filter(Boolean)
  ];

  for (const dir of candidateDirs) {
    const candidate = path.join(dir, binName);
    if (isExecutable(candidate)) {
      const isManaged = runtimeBins.some((rb) => path.resolve(dir) === path.resolve(rb));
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
  const manualKey = env.GEMINI_API_KEY?.trim() || null;
  const useManaged = Boolean(stored?.api_key) && (stored.activated === true || !manualKey);

  if (useManaged && stored) {
    for (const key of SCRUBBED_AGY_ENV_VARS) delete nextEnv[key];
    const baseUrl = normalizeGeminiGatewayBaseUrl(stored.base_url);
    nextEnv.GOOGLE_GEMINI_BASE_URL = baseUrl;
    nextEnv.GEMINI_API_KEY = stored.api_key;
    applyDeterministicStartupFlags(nextEnv);
    return { env: nextEnv, source: "opl_gateway", baseUrl, apiKeyPresent: true };
  }

  if (manualKey) {
    for (const key of SCRUBBED_AGY_ENV_VARS) delete nextEnv[key];
    nextEnv.GEMINI_API_KEY = manualKey;
    const baseUrl = env.GOOGLE_GEMINI_BASE_URL?.trim()
      ? normalizeGeminiGatewayBaseUrl(env.GOOGLE_GEMINI_BASE_URL)
      : OPL_GATEWAY_GEMINI_BASE_URL;
    nextEnv.GOOGLE_GEMINI_BASE_URL = baseUrl;
    applyDeterministicStartupFlags(nextEnv);
    return {
      env: nextEnv,
      source: baseUrl === OPL_GATEWAY_GEMINI_BASE_URL ? "opl_gateway" : "manual_env",
      baseUrl,
      apiKeyPresent: true
    };
  }

  applyDeterministicStartupFlags(nextEnv);
  return { env: nextEnv, source: "none", baseUrl: null, apiKeyPresent: false };
}
