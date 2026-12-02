import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { listDshSourcePackages } from "../packages/host-kit/src/dsh-source-packages.mjs";
import { initProfile, resolveProfileDir } from "@deepseek-ai/dsh-app-boot";
import { resolveDshHome } from "@deepseek-ai/dsh-home-paths";
import { runPluginCommand } from "@deepseek-ai/dsh-plugin-manager/operations";
import { buildDshPlugins } from "./build-dsh-plugins.mjs";
import { classifyChangedDshPlugins, collectGitChangedFiles } from "./dsh-plugin-changes.mjs";
import { discoverPublishablePackages, inspectProfile, isPublishableManifest, normalizePluginNames, retireLegacyOverrides, updateRegistryPlugins } from "@gaofeng21cn/opl-host-kit/profile-plugin-updates";
export { checkRegistryUpdates, discoverPublishablePackages, ensureProfileNpmrc, inspectProfile, resolveBundledPnpm, resolveRegistryVersions, retireLegacyOverrides, updateRegistryPlugins } from "@gaofeng21cn/opl-host-kit/profile-plugin-updates";

const root = fileURLToPath(new URL("..", import.meta.url));
const profile = "opl-studio";
const installedAnchor = "/Applications/One Person Lab.app/Contents/Resources/app.asar.unpacked/package.json";

export const DEFAULT_PACK_CACHE_RETAIN_COUNT = 2;

export function pruneSourcePluginCache(cacheRoot, packageId, keepArchivePath, maxRetained = DEFAULT_PACK_CACHE_RETAIN_COUNT) {
  const resolvedRoot = path.resolve(cacheRoot);
  const resolvedKeep = keepArchivePath ? path.resolve(keepArchivePath) : null;
  const pattern = new RegExp(`^${packageId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-[0-9a-f]{64}\\.tgz$`);
  const candidates = [];
  for (const entry of fs.readdirSync(resolvedRoot, { withFileTypes: true })) {
    if (!pattern.test(entry.name)) continue;
    const candidate = path.join(resolvedRoot, entry.name);
    let stat;
    try {
      stat = fs.lstatSync(candidate);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) continue;
    candidates.push({ path: candidate, mtimeMs: stat.mtimeMs, keep: candidate === resolvedKeep });
  }
  candidates.sort((left, right) => {
    if (left.keep !== right.keep) return left.keep ? -1 : 1;
    return right.mtimeMs - left.mtimeMs || right.path.localeCompare(left.path);
  });
  const limit = Number.isSafeInteger(maxRetained) && maxRetained >= 1 ? maxRetained : DEFAULT_PACK_CACHE_RETAIN_COUNT;
  const removed = [];
  let retained = 0;
  for (const candidate of candidates) {
    if (candidate.keep || retained < limit) {
      retained += 1;
      continue;
    }
    fs.rmSync(candidate.path, { force: true });
    removed.push(candidate.path);
  }
  return removed;
}

export function resolveDesktopAppPath(installAnchor, explicitAppPath) {
  if (explicitAppPath) return path.resolve(explicitAppPath);
  let cursor = path.dirname(path.resolve(installAnchor));
  while (true) {
    if (cursor.endsWith(".app")) return cursor;
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return "/Applications/One Person Lab.app";
}

function isMacAppRunning(appPath, bundleId, exec = spawnSync, platform = process.platform) {
  if (platform !== "darwin") return false;
  const execPrefix = path.join(path.resolve(appPath), "Contents/MacOS/");
  const pgrep = exec("pgrep", ["-f", execPrefix], { encoding: "utf8" });
  if (pgrep.status === 0 && pgrep.stdout.trim().length > 0) return true;
  const escapedId = bundleId.replaceAll('"', '\\"');
  const probe = exec("osascript", ["-e", `application id "${escapedId}" is running`], { encoding: "utf8" });
  return probe.status === 0 && probe.stdout.trim() === "true";
}

export async function restartMacDesktopApp({
  appPath,
  bundleId = "cn.onepersonlab.opl",
  waitTimeoutMs = 10_000,
  pollIntervalMs = 250,
  exec = spawnSync,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  platform = process.platform,
} = {}) {
  if (platform !== "darwin") {
    return { status: "skipped", reason: "unsupported_platform", platform, appPath };
  }
  if (!appPath || !fs.existsSync(appPath)) {
    return { status: "skipped", reason: "app_not_found", appPath };
  }
  const escapedId = bundleId.replaceAll('"', '\\"');
  if (isMacAppRunning(appPath, bundleId, exec, platform)) {
    exec("osascript", ["-e", `tell application id "${escapedId}" to quit`], { encoding: "utf8" });
    const deadline = Date.now() + waitTimeoutMs;
    while (isMacAppRunning(appPath, bundleId, exec, platform)) {
      if (Date.now() >= deadline) {
        return { status: "quit_timeout", appPath, bundleId };
      }
      await sleep(pollIntervalMs);
    }
  }
  const launched = exec("open", ["-a", appPath], { encoding: "utf8" });
  if (launched.status !== 0) {
    return { status: "launch_failed", appPath, bundleId, error: (launched.stderr || launched.stdout || "").trim() };
  }
  return { status: "relaunched", appPath, bundleId };
}

export function resolveSourcePluginDirectories(names, { sourceRoot = root, skipBuild = false } = {}) {
  const directories = listDshSourcePackages(sourceRoot);
  const selected = names.map(name => {
    const entry = directories.find(entry => entry.id === name || entry.manifest.name === name);
    if (!entry) throw new Error(`Unknown DSH source package: ${name}`);
    if (!isPublishableManifest(entry.manifest)) {
      throw new Error(`Package is not an independently publishable DSH package: ${entry.manifest.name}`);
    }
    return entry;
  });
  if (!selected.length || new Set(selected.map(entry => entry.id)).size !== selected.length) {
    throw new Error("Select one or more distinct DSH source packages with --package.");
  }
  if (!skipBuild) {
    buildDshPlugins(selected.map(entry => entry.id));
  }
  return selected;
}

export function packSourcePlugins(names, cacheRoot, { sourceRoot = root, skipBuild = false } = {}) {
  const selected = resolveSourcePluginDirectories(names, { sourceRoot, skipBuild });
  fs.mkdirSync(cacheRoot, { recursive: true });
  const staging = fs.mkdtempSync(path.join(cacheRoot, ".pack-"));
  try {
    return selected.map(entry => {
      const result = spawnSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", staging], {
        cwd: entry.directory, encoding: "utf8"
      });
      if (result.status !== 0) throw new Error(result.stderr || "npm pack failed");
      const parsed = JSON.parse(result.stdout);
      const packed = Array.isArray(parsed) ? parsed[0] : Object.values(parsed)[0];
      const archive = path.join(staging, packed.filename);
      const bytes = fs.readFileSync(archive);
      const hash = createHash("sha256").update(bytes).digest("hex");
      const destination = path.join(cacheRoot, `${entry.id}-${hash}.tgz`);
      fs.writeFileSync(destination, bytes);
      pruneSourcePluginCache(cacheRoot, entry.id, destination);
      return destination;
    });
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
}

function resolveDefaultBaseRef(sourceRoot, explicitBase) {
  if (explicitBase) return explicitBase;
  for (const candidate of ["origin/main", "main", "HEAD"]) {
    const probe = spawnSync("git", ["-C", sourceRoot, "rev-parse", "--verify", "--quiet", candidate], { stdio: "ignore" });
    if (probe.status === 0) return candidate;
  }
  return undefined;
}

export async function main(argv = process.argv.slice(2), { sourceRoot = root, restartApp = restartMacDesktopApp } = {}) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: {
    package: { type: "string", multiple: true },
    all: { type: "boolean", default: false },
    changed: { type: "boolean", default: false },
    base: { type: "string" },
    link: { type: "boolean", default: false },
    "skip-build": { type: "boolean", default: false },
    restart: { type: "boolean", default: false },
    app: { type: "string" },
    token: { type: "string" },
    home: { type: "string" },
    "install-anchor": { type: "string", default: installedAnchor },
    "cache-root": { type: "string", default: path.join(os.homedir(), "Library/Caches/One Person Lab/dsh-plugins") },
    help: { type: "boolean" }
  } });
  if (values.help) {
    console.log([
      "DSH profile plugins — manage OPL Host plugin overrides in the native DSH profile.",
      "",
      "Operations:",
      "  inspect                           Show current profile overrides",
      "  update-source  --package <id>     Build from local source and install",
      "                 [--all]            Update every publishable source plugin",
      "                 [--changed]        Auto-detect changed plugins via git + shared deps",
      "                 [--base <ref>]     Git base ref for --changed (default: origin/main)",
      "                 [--link]           Install link:<dir> symlinks for instant dev builds",
      "                 [--skip-build]     Reuse existing built plugin lib/ outputs",
      "                 [--restart]        Gracefully restart One Person Lab.app after update",
      "  update-registry [--all]           Pull latest compatible from GitHub Packages",
      "                 [--package <name>] Pull specific packages only",
      "                 [--token <tok>]    GitHub token with read:packages scope",
      "                                   (defaults to GITHUB_TOKEN env var)",
      "  remove         --package <name>   Remove override; bundled baseline restores on restart",
      "  reset          [--restart]        Remove all first-party @gaofeng21cn/opl-* overrides",
      "",
      "Options:",
      "  --home <dir>              DSH home directory",
      "  --app <path>              macOS .app bundle path for --restart",
      "  --install-anchor <path>   carrier package.json (default: installed macOS App)",
      "  --cache-root <dir>        tarball cache for update-source",
      "",
      "Restart the App to load a saved change.",
    ].join("\n"));
    return;
  }
  const operation = positionals[0] ?? "inspect";
  if (positionals.length > 1 || !["inspect", "update-source", "update-registry", "remove", "reset"].includes(operation)) {
    throw new Error(`Unknown DSH plugin operation: ${operation}. Use inspect | update-source | update-registry | remove | reset`);
  }
  const installAnchor = path.resolve(values["install-anchor"]);
  const home = resolveDshHome(values.home);
  if (!fs.statSync(installAnchor).isFile()) throw new Error("The selected App carrier package.json is unavailable");
  const dir = resolveProfileDir(profile, home);
  const appPath = resolveDesktopAppPath(installAnchor, values.app);

  if (operation === "inspect") {
    console.log(JSON.stringify(await inspectProfile({ installAnchor, home }), null, 2));
    return;
  }

  if (operation === "update-registry") {
    const available = discoverPublishablePackages({ installAnchor });
    const names = values.all ? available : (values.package ?? []);
    if (!names.length) throw new Error("Specify --all or at least one --package for update-registry");
    const token = values.token ?? process.env.GITHUB_TOKEN ?? process.env.NODE_AUTH_TOKEN;
    const result = await updateRegistryPlugins({ installAnchor, home, names, all: values.all, token, cwd: sourceRoot });
    if (values.restart && result.application === "restart-required") {
      result.restart = await restartApp({ appPath });
    }
    console.log(JSON.stringify(result, null, 2));
    if (Object.keys(result.failures ?? {}).length) process.exitCode = 1;
    return;
  }

  if (operation === "reset") {
    initProfile(dir, []);
    const current = await inspectProfile({ installAnchor, home });
    const firstParty = current.overrides
      .map(entry => entry.name)
      .filter(name => name.startsWith("@gaofeng21cn/opl-") || name.startsWith("@one-person-lab/opl-"));
    if (firstParty.length === 0) {
      console.log(JSON.stringify({ operation, removed: [], application: "current", ...current }, null, 2));
      return;
    }
    const result = await runPluginCommand({ profile, dir, installAnchor, home, cwd: sourceRoot }, ["remove", ...firstParty], {
      execution: "service", outputBytes: 16384, lockWaitMs: 120000, lookupTimeoutMs: 30000,
      idleTimeoutMs: 60000, activateNewBundles: false,
      onOutput: text => process.stderr.write(text)
    });
    if (result.exitCode !== 0 || result.timedOut) throw new Error(`Native DSH package operation failed; inspect ${result.logPath}`);
    const payload = { operation, removed: firstParty, application: "restart-required", ...await inspectProfile({ installAnchor, home }) };
    if (values.restart) payload.restart = await restartApp({ appPath });
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  let names;
  let affectedReasons = {};
  if (operation === "update-source") {
    if (values.all) {
      names = discoverPublishablePackages({ sourceRoot });
    } else if (values.package?.length) {
      names = values.package;
    } else if (values.changed) {
      const baseRef = resolveDefaultBaseRef(sourceRoot, values.base);
      const changedFiles = collectGitChangedFiles(sourceRoot, { baseRef, includeWorkingTree: true });
      const { affectedPlugins } = classifyChangedDshPlugins({ root: sourceRoot, changedFiles, baseRef });
      names = affectedPlugins.map(entry => entry.manifest.name);
      affectedReasons = Object.fromEntries(affectedPlugins.map(entry => [entry.manifest.name, entry.reasons]));
      if (names.length === 0) {
        console.log(JSON.stringify({ operation, status: "no_changes", affected: [], ...await inspectProfile({ installAnchor, home }) }, null, 2));
        return;
      }
    } else {
      throw new Error("--package, --all, or --changed is required");
    }
  } else {
    names = values.package ?? [];
    if (!names.length) throw new Error("--package is required");
  }

  if (operation === "update-source") {
    const selected = normalizePluginNames(names, discoverPublishablePackages({ sourceRoot }));
    const carrierPackages = discoverPublishablePackages({ installAnchor });
    if (selected.some(name => !carrierPackages.includes(name))) {
      throw new Error("The selected carrier does not include these plugin identities; update the App carrier first.");
    }
  }
  const installTargets = operation === "update-source"
    ? (values.link
        ? resolveSourcePluginDirectories(names, { sourceRoot, skipBuild: values["skip-build"] }).map(entry => `link:${entry.directory}`)
        : packSourcePlugins(names, path.resolve(values["cache-root"]), { sourceRoot, skipBuild: values["skip-build"] }))
    : [];
  const args = operation === "update-source"
    ? ["add", ...installTargets]
    : ["remove", ...names];
  initProfile(dir, []);
  const result = await runPluginCommand({ profile, dir, installAnchor, home, cwd: sourceRoot }, args, {
    execution: "service", outputBytes: 16384, lockWaitMs: 120000, lookupTimeoutMs: 30000,
    idleTimeoutMs: 60000, activateNewBundles: false,
    onOutput: text => process.stderr.write(text)
  });
  if (result.exitCode !== 0 || result.timedOut) throw new Error(`Native DSH package operation failed; inspect ${result.logPath}`);
  const migration = operation === "update-source" ? await retireLegacyOverrides({ installAnchor, home,
    names: normalizePluginNames(names, discoverPublishablePackages({ sourceRoot })) }) : {};
  const payload = {
    operation,
    mode: operation === "update-source" ? (values.link ? "link" : "tarball") : undefined,
    ...(Object.keys(affectedReasons).length ? { affected: affectedReasons } : {}),
    application: "restart-required",
    ...migration,
    ...await inspectProfile({ installAnchor, home })
  };
  if (values.restart) payload.restart = await restartApp({ appPath });
  console.log(JSON.stringify(payload, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
