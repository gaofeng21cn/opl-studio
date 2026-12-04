import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveEffectiveStateDir } from "@gaofeng21cn/opl-host-kit/host-mcp-topology";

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

export function resolveAgyExecutable(env = process.env) {
  const explicit = env.OPL_AGY_BIN?.trim() || env.AGY_CLI_COMMAND?.trim();
  if (explicit) {
    return isExecutable(explicit) ? { path: explicit, source: "env" } : null;
  }

  const home = env.HOME?.trim() || env.USERPROFILE?.trim() || os.homedir();
  const runtimeRoot = env.OPL_RUNTIME_ROOT?.trim()
    || path.join(home, "Library", "Application Support", "OPL", "runtime");
  const binName = process.platform === "win32" ? "agy.exe" : "agy";

  const candidateDirs = [
    path.join(runtimeRoot, "current", "bin"),
    "/Applications/Antigravity.app/Contents/Resources/app/bin",
    path.join(home, ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    ...(env.PATH ?? "").split(path.delimiter).map((item) => item.trim()).filter(Boolean)
  ];

  for (const dir of candidateDirs) {
    const candidate = path.join(dir, binName);
    if (isExecutable(candidate)) {
      return { path: candidate, source: "discovered" };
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
  const effectiveStateDir = resolveEffectiveStateDir(stateDir, env);
  const credentialPath = path.join(effectiveStateDir, "gateway", "gemini-credentials.json");
  try {
    const stat = fs.lstatSync(credentialPath);
    if (stat.isSymbolicLink() || !stat.isFile()) return null;
    if (process.platform !== "win32" && (stat.mode & 0o177) !== 0) return null;
    const parsed = JSON.parse(fs.readFileSync(credentialPath, "utf8"));
    if (parsed?.surface_kind === "opl_gateway_gemini_credentials.v1" && typeof parsed.api_key === "string" && parsed.api_key.trim()) {
      return parsed;
    }
  } catch {
    // Missing or unreadable credentials default to unconfigured.
  }
  return null;
}

export function resolveAgyManagedHomeDir(stateDir, env = process.env) {
  if (env.OPL_AGY_HOME?.trim()) return path.resolve(env.OPL_AGY_HOME.trim());
  const effectiveStateDir = resolveEffectiveStateDir(stateDir, env);
  return path.join(effectiveStateDir, "carriers", "agy-home");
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
    nextEnv.AGY_CLI_DISABLE_AUTO_UPDATE = "true";
    return { env: nextEnv, source: "opl_gateway", baseUrl, apiKeyPresent: true };
  }

  if (manualKey) {
    for (const key of SCRUBBED_AGY_ENV_VARS) delete nextEnv[key];
    nextEnv.GEMINI_API_KEY = manualKey;
    const baseUrl = env.GOOGLE_GEMINI_BASE_URL?.trim()
      ? normalizeGeminiGatewayBaseUrl(env.GOOGLE_GEMINI_BASE_URL)
      : null;
    if (baseUrl) nextEnv.GOOGLE_GEMINI_BASE_URL = baseUrl;
    nextEnv.AGY_CLI_DISABLE_AUTO_UPDATE = "true";
    return {
      env: nextEnv,
      source: baseUrl === OPL_GATEWAY_GEMINI_BASE_URL ? "opl_gateway" : "manual_env",
      baseUrl,
      apiKeyPresent: true
    };
  }

  nextEnv.AGY_CLI_DISABLE_AUTO_UPDATE = "true";
  return { env: nextEnv, source: "none", baseUrl: null, apiKeyPresent: false };
}
