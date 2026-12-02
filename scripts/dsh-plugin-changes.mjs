import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { parse } from "@babel/parser";
import { listDshSourcePackages } from "../packages/host-kit/src/dsh-source-packages.mjs";
import { isPublishableManifest } from "../packages/host-kit/src/profile-plugin-updates.mjs";

const RUNTIME_MANIFEST_FIELDS = [
  "name",
  "engines",
  "dependencies",
  "peerDependencies",
  "optionalDependencies",
  "exports",
  "main",
  "module",
  "types",
  "type",
  "imports",
  "dsh",
  "files",
];

const SOURCE_FILE_EXT_RE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const TEST_FILE_RE = /(?:^|\/)(?:tests?\/|[^/]+\.(?:test|spec)\.[^/]+$)/;
const WORKSPACE_SPECIFIER_RE =
  /(?:import\s+(?:[^"'`]*?\s+from\s+)?|export\s+[^"'`]*?\s+from\s+|import\s*\(|require\s*\()\s*["'](@gaofeng21cn\/opl-[a-z0-9-]+)(?:\/[^"']*)?["']/g;

function normalizeRepoPath(filePath) {
  return String(filePath ?? "").replaceAll("\\", "/").replace(/^\.\//, "");
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

/**
 * Normalize an OPL package specifier (including subpaths such as `@gaofeng21cn/opl-dsh-adapters/ui-kit`)
 * to its npm package name (`@gaofeng21cn/opl-dsh-adapters`).
 */
export function normalizeWorkspacePackageName(specifier) {
  if (typeof specifier !== "string") return null;
  const parts = specifier.split("/");
  if (parts.length < 2 || !parts[0].startsWith("@gaofeng21cn")) return null;
  return `${parts[0]}/${parts[1]}`;
}

export function isPublishableSdkManifest(manifest) {
  return (
    manifest?.name?.startsWith("@gaofeng21cn/") &&
    manifest.private !== true &&
    manifest.publishConfig?.registry === "https://npm.pkg.github.com" &&
    typeof manifest.version === "string"
  );
}

export function listWorkspaceSharedPackages(root) {
  const packagesRoot = path.join(root, "packages");
  if (!fs.existsSync(packagesRoot)) return [];
  const entries = [];
  for (const dirEntry of fs.readdirSync(packagesRoot, { withFileTypes: true })) {
    if (!dirEntry.isDirectory()) continue;
    const relativeDirectory = `packages/${dirEntry.name}`;
    const directory = path.join(root, relativeDirectory);
    const manifestPath = path.join(directory, "package.json");
    if (!fs.existsSync(manifestPath)) continue;
    const manifest = readJson(manifestPath);
    entries.push({
      id: dirEntry.name,
      directory,
      relativeDirectory,
      manifest,
      publishable: isPublishableSdkManifest(manifest),
    });
  }
  return entries.sort((left, right) => left.id.localeCompare(right.id));
}

export function listPublishableDshTargets(root) {
  const plugins = listDshSourcePackages(root)
    .filter(({ manifest }) => isPublishableManifest(manifest))
    .map((entry) => ({ ...entry, kind: "plugin" }));
  const sdks = listWorkspaceSharedPackages(root)
    .filter(({ publishable }) => publishable)
    .map((entry) => ({ ...entry, group: null, kind: "sdk" }));
  return { plugins, sdks };
}

function collectSourceFilesRecursive(rootDir, { excludeDirs = new Set(["node_modules", "lib", "dist", "tests"]) } = {}) {
  const files = [];
  if (!fs.existsSync(rootDir)) return files;
  const walk = (currentDir) => {
    for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (excludeDirs.has(entry.name)) continue;
        walk(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!SOURCE_FILE_EXT_RE.test(entry.name)) continue;
      const rel = normalizeRepoPath(path.relative(rootDir, fullPath));
      if (TEST_FILE_RE.test(rel)) continue;
      files.push(fullPath);
    }
  };
  walk(rootDir);
  return files;
}

function extractReferencedWorkspacePackages(sourceFiles, sharedPackageNames) {
  const deps = new Set();
  for (const filePath of sourceFiles) {
    const content = fs.readFileSync(filePath, "utf8");
    for (const match of content.matchAll(WORKSPACE_SPECIFIER_RE)) {
      const pkgName = normalizeWorkspacePackageName(match[1]);
      if (pkgName && sharedPackageNames.has(pkgName)) {
        deps.add(pkgName);
      }
    }
  }
  return deps;
}

/**
 * Build a map from each shared `packages/*` directory package name to the set of
 * publishable plugin IDs (and SDK IDs) that directly or transitively consume it.
 */
export function buildSharedPackageConsumerMap(root) {
  const sharedPackages = listWorkspaceSharedPackages(root);
  const sharedByName = new Map(sharedPackages.map((entry) => [entry.manifest.name, entry]));
  const sharedNames = new Set(sharedByName.keys());
  const sharedDeps = new Map();
  for (const pkg of sharedPackages) {
    const files = collectSourceFilesRecursive(pkg.directory);
    const imported = extractReferencedWorkspacePackages(files, sharedNames);
    for (const depName of Object.keys({
      ...pkg.manifest.dependencies,
      ...pkg.manifest.peerDependencies,
    })) {
      if (sharedNames.has(depName)) imported.add(depName);
    }
    imported.delete(pkg.manifest.name);
    sharedDeps.set(pkg.manifest.name, imported);
  }

  // Transitive closure over `packages/* -> packages/*` dependencies.
  const transitiveClosure = new Map();
  const resolveClosure = (pkgName, seen = new Set()) => {
    if (transitiveClosure.has(pkgName)) return transitiveClosure.get(pkgName);
    const closure = new Set();
    if (seen.has(pkgName)) return closure;
    seen.add(pkgName);
    for (const dep of sharedDeps.get(pkgName) ?? []) {
      closure.add(dep);
      for (const nested of resolveClosure(dep, seen)) {
        closure.add(nested);
      }
    }
    transitiveClosure.set(pkgName, closure);
    return closure;
  };
  for (const pkgName of sharedNames) resolveClosure(pkgName);

  const consumersBySharedName = new Map([...sharedNames].map((name) => [name, { pluginIds: new Set(), sdkIds: new Set() }]));

  const { plugins, sdks } = listPublishableDshTargets(root);
  for (const plugin of plugins) {
    const files = collectSourceFilesRecursive(path.join(plugin.directory, "src"));
    const direct = extractReferencedWorkspacePackages(files, sharedNames);
    for (const depName of Object.keys({
      ...plugin.manifest.dependencies,
      ...plugin.manifest.peerDependencies,
    })) {
      if (sharedNames.has(depName)) direct.add(depName);
    }
    const allDeps = new Set(direct);
    for (const depName of direct) {
      for (const nested of transitiveClosure.get(depName) ?? []) {
        allDeps.add(nested);
      }
    }
    for (const depName of allDeps) {
      consumersBySharedName.get(depName)?.pluginIds.add(plugin.id);
    }
  }

  for (const sdk of sdks) {
    for (const depName of transitiveClosure.get(sdk.manifest.name) ?? []) {
      consumersBySharedName.get(depName)?.sdkIds.add(sdk.id);
    }
  }

  return consumersBySharedName;
}

export function hasRuntimeManifestChange(previousManifest, currentManifest) {
  if (!previousManifest || !currentManifest) return true;
  return RUNTIME_MANIFEST_FIELDS.some(
    (field) => !isDeepStrictEqual(previousManifest[field] ?? null, currentManifest[field] ?? null),
  );
}

export function readManifestAtGitRef(root, relativeDirectory, baseRef, fallbackOldPath = null) {
  if (!baseRef) return null;
  const candidates = [
    `${normalizeRepoPath(relativeDirectory)}/package.json`,
    ...(fallbackOldPath ? [`${normalizeRepoPath(fallbackOldPath)}/package.json`] : []),
  ];
  for (const candidate of candidates) {
    const refSpec = `${baseRef}:${candidate}`;
    const probe = spawnSync("git", ["-C", root, "cat-file", "-e", refSpec], { stdio: "ignore" });
    if (probe.status !== 0) continue;
    const raw = execFileSync("git", ["-C", root, "show", refSpec], { encoding: "utf8" });
    return JSON.parse(raw);
  }
  return null;
}

export function collectGitChangedFiles(root, { baseRef, includeWorkingTree = false } = {}) {
  const changed = new Set();
  const addLines = (output) => {
    for (const line of String(output ?? "").split(/\r?\n/)) {
      const trimmed = normalizeRepoPath(line.trim());
      if (trimmed) changed.add(trimmed);
    }
  };

  if (baseRef) {
    const mergeBase = spawnSync("git", ["-C", root, "merge-base", baseRef, "HEAD"], {
      encoding: "utf8",
    });
    const diffArgs =
      mergeBase.status === 0 && mergeBase.stdout.trim()
        ? ["diff", "--name-only", `${mergeBase.stdout.trim()}..HEAD`]
        : ["diff", "--name-only", baseRef, "HEAD"];
    const diffRes = spawnSync("git", ["-C", root, ...diffArgs], { encoding: "utf8" });
    if (diffRes.status !== 0) {
      throw new Error(`Failed to compute git diff against ${baseRef}: ${diffRes.stderr || diffRes.stdout}`);
    }
    addLines(diffRes.stdout);
  }

  if (includeWorkingTree) {
    for (const args of [
      ["diff", "--name-only"],
      ["diff", "--cached", "--name-only"],
      ["ls-files", "--others", "--exclude-standard", "--", "plugins", "packages"],
    ]) {
      const res = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
      if (res.status === 0) addLines(res.stdout);
    }
  }

  return [...changed].sort();
}

function isIgnoredNonRuntimeFile(relWithinPackage) {
  const norm = normalizeRepoPath(relWithinPackage);
  if (!norm) return true;
  if (norm === "LICENSE" || norm === "NOTICE") return true;
  if (/\.md$/i.test(norm)) return true;
  if (norm === "tsconfig.json" || TEST_FILE_RE.test(norm) || /(?:^|\/)docs\//.test(norm)) return true;
  if (norm.startsWith("lib/") || norm.startsWith("dist/") || norm.startsWith("node_modules/")) return true;
  return false;
}

function sourceSyntax(source) {
  const program = parse(source, { sourceType: "unambiguous", plugins: ["jsx", "typescript"], attachComment: false }).program;
  const removeCommentsAndLocations = (value) => {
    if (Array.isArray(value)) return value.map(removeCommentsAndLocations);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !["start", "end", "loc"].includes(key))
      .map(([key, nested]) => [key, removeCommentsAndLocations(nested)]));
  };
  return removeCommentsAndLocations(program);
}

function isCommentOnlySourceChange(root, baseRef, relativePath) {
  if (!baseRef || !SOURCE_FILE_EXT_RE.test(relativePath)) return false;
  const previous = spawnSync("git", ["-C", root, "show", `${baseRef}:${relativePath}`], { encoding: "utf8" });
  if (previous.status !== 0) return false;
  try {
    const current = fs.readFileSync(path.join(root, relativePath), "utf8");
    return isDeepStrictEqual(sourceSyntax(previous.stdout), sourceSyntax(current));
  } catch {
    return false;
  }
}

function isPluginRuntimeFile(relWithinPlugin, manifest) {
  const norm = normalizeRepoPath(relWithinPlugin);
  if (norm === "package.json" || isIgnoredNonRuntimeFile(norm)) return false;
  if (norm === "src" || norm.startsWith("src/")) {
    return true;
  }
  const declaredFiles = Array.isArray(manifest?.files) ? manifest.files : [];
  for (const entry of declaredFiles) {
    const cleaned = normalizeRepoPath(entry).replace(/\/$/, "");
    if (!cleaned || cleaned === "lib" || cleaned === "dist" || cleaned === "LICENSE") continue;
    if (norm === cleaned || norm.startsWith(`${cleaned}/`)) return true;
  }
  return false;
}

export function classifyChangedDshPlugins({ root, changedFiles = [], baseRef } = {}) {
  const { plugins, sdks } = listPublishableDshTargets(root);
  const sharedPackages = listWorkspaceSharedPackages(root);
  const consumersBySharedName = buildSharedPackageConsumerMap(root);

  const pluginReasons = new Map(plugins.map((entry) => [entry.id, new Set()]));
  const sdkReasons = new Map(sdks.map((entry) => [entry.id, new Set()]));

  const manifestCache = new Map();
  const baseManifestChanged = (entry, fallbackOldPath = null) => {
    if (!baseRef) return true;
    const key = entry.relativeDirectory;
    if (!manifestCache.has(key)) {
      const prev = readManifestAtGitRef(root, entry.relativeDirectory, baseRef, fallbackOldPath);
      manifestCache.set(key, hasRuntimeManifestChange(prev, entry.manifest));
    }
    return manifestCache.get(key);
  };

  for (const rawPath of changedFiles) {
    const file = normalizeRepoPath(rawPath);
    if (!file) continue;

    // 1. Direct plugin file changes
    let matched = false;
    for (const plugin of plugins) {
      const prefix = `${plugin.relativeDirectory}/`;
      if (!file.startsWith(prefix)) continue;
      matched = true;
      const rel = file.slice(prefix.length);
      if (rel === "package.json") {
        if (baseManifestChanged(plugin, `plugins/${plugin.id}`)) {
          pluginReasons.get(plugin.id).add("manifest");
        }
      } else if (isPluginRuntimeFile(rel, plugin.manifest)) {
        if (!isCommentOnlySourceChange(root, baseRef, file)) pluginReasons.get(plugin.id).add("source");
      }
      break;
    }
    if (matched) continue;

    // 2. Shared packages under `packages/*`
    for (const shared of sharedPackages) {
      const prefix = `${shared.relativeDirectory}/`;
      if (!file.startsWith(prefix)) continue;
      const rel = file.slice(prefix.length);
      const isSdkConfig = shared.publishable && rel === "tsconfig.json";
      if (!isSdkConfig && rel !== "package.json" && isIgnoredNonRuntimeFile(rel)) {
        break;
      }
      if (rel !== "package.json" && SOURCE_FILE_EXT_RE.test(rel) && isCommentOnlySourceChange(root, baseRef, file)) break;
      if (rel === "package.json" && baseRef) {
        const prev = readManifestAtGitRef(root, shared.relativeDirectory, baseRef);
        if (!hasRuntimeManifestChange(prev, shared.manifest)) {
          break;
        }
      }
      const consumers = consumersBySharedName.get(shared.manifest.name);
      for (const pluginId of consumers?.pluginIds ?? []) {
        pluginReasons.get(pluginId)?.add(`shared:${shared.id}`);
      }
      for (const sdkId of consumers?.sdkIds ?? []) {
        sdkReasons.get(sdkId)?.add(`shared:${shared.id}`);
      }
      if (shared.publishable) {
        sdkReasons.get(shared.id)?.add(rel === "package.json" ? "manifest" : "source");
      }
      break;
    }
  }

  const affectedPlugins = plugins
    .filter((entry) => pluginReasons.get(entry.id).size > 0)
    .map((entry) => ({
      ...entry,
      reasons: [...pluginReasons.get(entry.id)].sort(),
    }));

  const affectedSdks = sdks
    .filter((entry) => sdkReasons.get(entry.id).size > 0)
    .map((entry) => ({
      ...entry,
      reasons: [...sdkReasons.get(entry.id)].sort(),
    }));

  return {
    affectedPlugins,
    affectedSdks,
    changedFiles: changedFiles.map(normalizeRepoPath),
  };
}
