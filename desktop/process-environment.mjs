import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function readEnvPath(env) {
  return env?.PATH ?? env?.Path ?? env?.path ?? "";
}

function uniqueDirectories(values) {
  const seen = new Set();
  return values.filter((value) => {
    if (!value || seen.has(value)) return false;
    seen.add(value);
    return true;
  });
}

function nodeVersionBins(homeDir, readDirectory) {
  const root = path.join(homeDir, ".nvm", "versions", "node");
  try {
    return readDirectory(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((left, right) => right.localeCompare(left, undefined, { numeric: true }))
      .map((name) => path.join(root, name, "bin"));
  } catch {
    return [];
  }
}

function managedEngineSlotBins(homeDir, env) {
  const bins = [];
  if (env?.OPL_RUNTIME_ROOT?.trim()) {
    bins.push(path.join(path.resolve(env.OPL_RUNTIME_ROOT.trim()), "current", "bin"));
  }
  if (process.platform === "win32") {
    const localAppData = env?.LOCALAPPDATA?.trim() || path.join(homeDir, "AppData", "Local");
    bins.push(path.join(localAppData, "OPL", "runtime", "current", "bin"));
  } else if (process.platform === "darwin") {
    bins.push(
      path.join(homeDir, "Library", "Application Support", "OPL", "runtime", "current", "bin"),
      path.join(homeDir, "Library", "Application Support", "opl-studio", "runtime", "current", "bin")
    );
  } else {
    const xdgState = env?.XDG_STATE_HOME?.trim() || path.join(homeDir, ".local", "state");
    bins.push(path.join(xdgState, "opl", "runtime", "current", "bin"));
  }
  return uniqueDirectories(bins);
}

function managedRuntimeBins(homeDir, readDirectory, env) {
  const bins = [
    path.join(homeDir, "Library", "Application Support", "opl-studio", "runtime", "current", "bin"),
    path.join(homeDir, "Library", "Application Support", "OPL", "runtime", "current", "bin"),
    ...managedEngineSlotBins(homeDir, env)
  ];
  const toolchainRoot = path.join(homeDir, ".opl", "toolchain");
  try {
    const toolchains = readDirectory(toolchainRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((left, right) => right.localeCompare(left, undefined, { numeric: true }));
    bins.push(...toolchains.map((name) => path.join(toolchainRoot, name, "bin")));
  } catch {
    // The managed toolchain is optional on clean machines.
  }
  return uniqueDirectories(bins);
}

function packagedFullRuntimeBins(resourcesPath) {
  if (!resourcesPath) return [];
  return [path.join(resourcesPath, "opl-studio-full-runtime", "runtime", "current", "bin")];
}

function findExecutable(name, directories, executable) {
  const candidates = process.platform === "win32" ? [`${name}.exe`, `${name}.cmd`, name] : [name];
  for (const directory of directories) {
    for (const candidateName of candidates) {
      const candidate = path.join(directory, candidateName);
      if (executable(candidate)) return candidate;
    }
  }
  return undefined;
}

function defaultExecutable(candidate) {
  try {
    fs.accessSync(candidate, fs.constants.X_OK);
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function resolveStateDirForPreferences(homeDir, env) {
  if (env?.OPL_STATE_DIR?.trim()) return path.resolve(env.OPL_STATE_DIR.trim());
  if (env?.OPL_DATA_DIR?.trim()) return path.join(path.resolve(env.OPL_DATA_DIR.trim()), "opl", "state");
  if (process.platform === "win32") {
    const localAppData = env?.LOCALAPPDATA?.trim() || path.join(homeDir, "AppData", "Local");
    return path.join(localAppData, "OPL", "state");
  }
  if (process.platform === "darwin") {
    return path.join(homeDir, "Library", "Application Support", "OPL", "state");
  }
  const xdgState = env?.XDG_STATE_HOME?.trim() || path.join(homeDir, ".local", "state");
  return path.join(xdgState, "opl");
}

function readEngineSourceMode(homeDir, env, readFile = fs.readFileSync) {
  const envOverride = env?.OPL_ENGINE_SOURCE?.trim()?.toLowerCase();
  if (envOverride === "external" || envOverride === "managed") return envOverride;
  try {
    const prefFile = path.join(resolveStateDirForPreferences(homeDir, env), "engine-preferences.json");
    const parsed = JSON.parse(readFile(prefFile, "utf8"));
    if (parsed?.engine_source === "external" || parsed?.engine_source === "managed") {
      return parsed.engine_source;
    }
  } catch {
    // Default to Managed-First when no preferences file exists yet.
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

export function resolveDesktopRuntimeEnvironment({
  env = process.env,
  homeDir = os.homedir(),
  resourcesPath = process.resourcesPath,
  activatedCodexPath,
  activatedAgyPath,
  skipEnginePinning = false,
  readDirectory = fs.readdirSync,
  readFile = fs.readFileSync,
  executable = defaultExecutable
} = {}) {
  const engineSourceMode = readEngineSourceMode(homeDir, env, readFile);
  const engineBins = managedEngineSlotBins(homeDir, env);
  const searchDirectories = uniqueDirectories([
    ...String(readEnvPath(env)).split(path.delimiter),
    path.join(homeDir, ".local", "bin"),
    path.join(homeDir, ".npm-global", "bin"),
    path.join(homeDir, ".volta", "bin"),
    path.join(homeDir, ".asdf", "shims"),
    path.join(homeDir, ".bun", "bin"),
    path.join(homeDir, "Library", "pnpm"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    ...nodeVersionBins(homeDir, readDirectory),
    ...managedRuntimeBins(homeDir, readDirectory, env),
    "/Applications/ChatGPT.app/Contents/Resources"
  ]);
  const externalOnlySearchDirs = searchDirectories.filter(
    (dir) => !engineBins.some((mb) => isSameDir(dir, mb))
  );
  const standaloneCodexDir = path.join(
    env.CODEX_HOME || homeDir,
    ...(env.CODEX_HOME ? [] : [".codex"]),
    "packages",
    "standalone",
    "current"
  );
  const codexSearchDirectories = engineSourceMode === "external"
    ? uniqueDirectories([standaloneCodexDir, ...externalOnlySearchDirs, ...engineBins])
    : uniqueDirectories([...engineBins, standaloneCodexDir, ...externalOnlySearchDirs]);
  const agySearchDirectories = engineSourceMode === "external"
    ? uniqueDirectories(["/Applications/Antigravity.app/Contents/Resources/app/bin", ...externalOnlySearchDirs, ...engineBins])
    : uniqueDirectories([...engineBins, "/Applications/Antigravity.app/Contents/Resources/app/bin", ...externalOnlySearchDirs]);
  const oplSearchDirectories = uniqueDirectories([
    ...packagedFullRuntimeBins(resourcesPath),
    ...searchDirectories
  ]);
  const pathOrder = engineSourceMode === "external"
    ? uniqueDirectories([...externalOnlySearchDirs, ...engineBins])
    : uniqueDirectories([...engineBins, ...searchDirectories]);
  const resolved = { ...env, PATH: pathOrder.join(path.delimiter) };
  delete resolved.Path;
  delete resolved.path;

  const bundledCodex = Boolean(env.OPL_CODEX_BIN && (env.OPL_CODEX_RUNTIME_SOURCE === "opl_bundle_seed"
    || resourcesPath && path.resolve(env.OPL_CODEX_BIN).startsWith(path.resolve(resourcesPath) + path.sep)));
  const explicitCodex = env.CODEX_APP_SERVER_COMMAND
    || env.OPL_CODEX_BIN && !bundledCodex
    || env.CODEX_CLI_PATH || env.CODEX_BIN;
  if (bundledCodex) resolved.OPL_CODEX_RUNTIME_SOURCE = "opl_bundle_seed";

  if (!skipEnginePinning) {
    if (!explicitCodex && engineSourceMode !== "external" && activatedCodexPath && path.isAbsolute(activatedCodexPath) && executable(activatedCodexPath)) {
      resolved.OPL_CODEX_BIN = activatedCodexPath;
      resolved.OPL_CODEX_RUNTIME_SOURCE = "opl_managed_current";
      if (!env.OPL_CODEX_PLUGIN_BIN || env.OPL_CODEX_PLUGIN_BIN === env.OPL_CODEX_BIN) {
        resolved.OPL_CODEX_PLUGIN_BIN = activatedCodexPath;
      }
    }

    if (!resolved.OPL_CODEX_BIN && !resolved.CODEX_APP_SERVER_COMMAND) {
      const explicitCliPath = [env.CODEX_CLI_PATH, env.CODEX_BIN].filter(Boolean).find(executable);
      const codex = explicitCliPath ?? findExecutable("codex", codexSearchDirectories, executable);
      if (codex) {
        resolved.OPL_CODEX_BIN = codex;
        if (!explicitCliPath) {
          resolved.OPL_CODEX_RUNTIME_SOURCE ??= "opl_desktop_discovered";
        }
      }
    }

    const explicitAgy = env.OPL_AGY_BIN || env.AGY_CLI_COMMAND;
    if (!explicitAgy && engineSourceMode !== "external" && activatedAgyPath && path.isAbsolute(activatedAgyPath) && executable(activatedAgyPath)) {
      resolved.OPL_AGY_BIN = activatedAgyPath;
      resolved.OPL_AGY_RUNTIME_SOURCE = "opl_managed_current";
    }
    if (!resolved.OPL_AGY_BIN && !resolved.AGY_CLI_COMMAND) {
      const agy = findExecutable("agy", agySearchDirectories, executable);
      if (agy) {
        resolved.OPL_AGY_BIN = agy;
        resolved.OPL_AGY_RUNTIME_SOURCE ??= "opl_desktop_discovered";
      }
    }
  }

  if (!resolved.OPL_APP_OPL_BIN && !resolved.OPL_COMMAND) {
    const opl = findExecutable("opl", oplSearchDirectories, executable);
    if (opl) resolved.OPL_APP_OPL_BIN = opl;
  }
  if (!resolved.OPL_CODEX_PLUGIN_BIN && resolved.OPL_CODEX_BIN) {
    resolved.OPL_CODEX_PLUGIN_BIN = resolved.OPL_CODEX_BIN;
  }
  return resolved;
}
