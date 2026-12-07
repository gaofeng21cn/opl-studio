import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function agyOfflineSeedEnvironment(runtimeRoot, env) {
  const manifestPath = path.join(runtimeRoot, "manifest", "full-package-manifest.json");
  if (!fs.existsSync(manifestPath)) return env;
  const seed = JSON.parse(fs.readFileSync(manifestPath, "utf8")).agy_offline_seed;
  if (!seed) return env;
  if (
    seed.schema !== "opl_full_agy_offline_seed.v1"
    || !/^\d+\.\d+\.\d+/.test(seed.version ?? "")
    || seed.installation_owner !== "one-person-lab"
  ) {
    throw new Error("Invalid Full Antigravity offline seed identity");
  }
  const archive = seed.archive;
  if (
    typeof archive?.path !== "string"
    || !archive.path.startsWith(`runtime-payloads/agy-cli/${seed.version}/`)
    || !/^[a-f0-9]{64}$/i.test(archive.sha256 ?? "")
    || !Number.isSafeInteger(archive.size_bytes)
    || archive.size_bytes <= 0
  ) {
    throw new Error("Invalid Full Antigravity seed archive identity");
  }
  const file = path.join(runtimeRoot, archive.path);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (
    !stat?.isFile()
    || stat.size !== archive.size_bytes
    || !fs.realpathSync(file).startsWith(fs.realpathSync(runtimeRoot) + path.sep)
    || crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex") !== archive.sha256.toLowerCase()
  ) {
    throw new Error("Full Antigravity offline seed archive does not match its manifest");
  }
  return {
    ...env,
    OPL_FIRST_RUN_AGY_ARCHIVE: file,
    OPL_FIRST_RUN_AGY_SHA256: archive.sha256.toLowerCase(),
    OPL_FIRST_RUN_AGY_VERSION: seed.version
  };
}

function executableFile(file) {
  try {
    if (process.platform !== "win32") fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

export function hasAgySeed(env) {
  if (env?.OPL_FIRST_RUN_AGY_ARCHIVE && env?.OPL_FIRST_RUN_AGY_SHA256) return true;
  if (env?.OPL_FULL_RUNTIME_HOME?.trim()) {
    try {
      const manifestPath = path.join(path.resolve(env.OPL_FULL_RUNTIME_HOME.trim()), "manifest", "full-package-manifest.json");
      if (fs.existsSync(manifestPath)) {
        const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
        return Boolean(parsed?.agy_offline_seed);
      }
    } catch {}
  }
  return false;
}

function readEngineSourcePreference(env) {
  const envOverride = env?.OPL_ENGINE_SOURCE?.trim()?.toLowerCase();
  if (envOverride === "external" || envOverride === "managed") return envOverride;
  const home = env?.HOME?.trim() || env?.USERPROFILE?.trim() || os.homedir();
  const stateDir = env?.OPL_STATE_DIR?.trim()
    ? path.resolve(env.OPL_STATE_DIR.trim())
    : process.platform === "darwin"
      ? path.join(home, "Library", "Application Support", "OPL", "state")
      : process.platform === "win32"
        ? path.join(env?.LOCALAPPDATA?.trim() || path.join(home, "AppData", "Local"), "OPL", "state")
        : path.join(env?.XDG_STATE_HOME?.trim() || path.join(home, ".local", "state"), "opl");
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(stateDir, "engine-preferences.json"), "utf8"));
    if (parsed?.engine_source === "external" || parsed?.engine_source === "managed") return parsed.engine_source;
  } catch {}
  return "managed";
}

function hasConfiguredExternalAgy(env, managedBinary, executable) {
  const autoPinned = env?.OPL_AGY_RUNTIME_SOURCE === "opl_managed_current"
    || env?.OPL_AGY_RUNTIME_SOURCE === "opl_desktop_discovered";
  const selected = (!autoPinned ? env?.OPL_AGY_BIN : undefined) || env?.AGY_CLI_COMMAND;
  return Boolean(selected && (!managedBinary || path.resolve(selected) !== path.resolve(managedBinary)) && executable(selected));
}

export async function prepareDesktopAgyRuntime({
  env,
  opl,
  onProgress = () => {},
  executable = executableFile
} = {}) {
  let activatedAgyPath;
  let managedBinary;
  let previewSupported = false;

  if (opl?.executeAction) {
    try {
      const preview = await opl.executeAction({ actionId: "agy_install", dryRun: true, payload: {} });
      const agyInfo = preview?.app_action_execution?.result?.agy ?? preview?.result?.agy;
      if (agyInfo) {
        previewSupported = true;
        managedBinary = agyInfo.managed_binary_path;
        if (typeof agyInfo.runtime_binary_path === "string" && path.isAbsolute(agyInfo.runtime_binary_path) && executable(agyInfo.runtime_binary_path)) {
          activatedAgyPath = agyInfo.runtime_binary_path;
        }
      }
    } catch {
      // Older Framework generations without agy_install fall back cleanly to L2 or PATH discovery.
    }
  }

  const engineSourceMode = readEngineSourcePreference(env);
  const managedSlotReady = Boolean(
    activatedAgyPath
    && (!managedBinary || path.resolve(activatedAgyPath) === path.resolve(managedBinary))
  );
  const satisfied = engineSourceMode === "external" ? Boolean(activatedAgyPath) : managedSlotReady;
  const bundled = hasAgySeed(env);

  if (satisfied || hasConfiguredExternalAgy(env, managedBinary, executable)) {
    return {
      activationStatus: "active",
      activatedAgyPath,
      backgroundPrewarmNeeded: false
    };
  }

  if (bundled && opl?.executeAction) {
    onProgress({ stage: "preparing_agy", source: "bundled" });
    const res = await opl.executeAction({
      actionId: "agy_install",
      dryRun: false,
      payload: { confirmed: true, force_managed: true }
    });
    const installedPath = res?.app_action_execution?.result?.runtime_binary_path ?? res?.result?.runtime_binary_path;
    if (typeof installedPath === "string" && path.isAbsolute(installedPath) && executable(installedPath)) {
      activatedAgyPath = installedPath;
      return {
        activationStatus: "active",
        activatedAgyPath,
        backgroundPrewarmNeeded: false
      };
    }
    throw new Error("Framework could not materialize the bundled Antigravity seed");
  }

  return {
    activationStatus: "deferred_background_or_l2",
    activatedAgyPath,
    backgroundPrewarmNeeded: previewSupported && !bundled && engineSourceMode !== "external"
  };
}
