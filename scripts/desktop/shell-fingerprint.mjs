#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const defaultStudioRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export const SHELL_FINGERPRINT_SCHEMA = "opl_desktop_shell_fingerprint.v1";
export const SHELL_FINGERPRINT_PATTERN = /^sha256:[0-9a-f]{64}$/;

const CARRIER_DIRECTORIES = [
  "desktop",
  "src",
  "packages",
  "plugins/extensions/opl-superagent-engine",
  "contracts",
  "assets/branding",
  "resources/opl-branding"
];

const CARRIER_FILES = [
  "electron-builder.stable.yml",
  "electron-builder.yml",
  "scripts/desktop/write-app-update-config.mjs",
  "scripts/build-renderer.mjs",
  "scripts/vite-build-renderer-entry.mjs",
  "scripts/client-runtime-policy.mjs"
];

const IGNORED_DIR_NAMES = new Set([
  "node_modules",
  ".git",
  "dist",
  "lib",
  "build",
  "out",
  "__tests__",
  "coverage"
]);

const TEST_OR_MAP_FILE_PATTERN = /\.(?:test|spec)\.[^.]+$|\.(?:map|tsbuildinfo)$/;

const CARRIER_DEV_DEP_NAMES = new Set([
  "electron",
  "electron-builder",
  "vite",
  "esbuild",
  "@vitejs/plugin-react"
]);

function sha256Hex(input) {
  return crypto.createHash("sha256").update(input).digest("hex");
}

export function isValidShellFingerprint(value) {
  return typeof value === "string" && SHELL_FINGERPRINT_PATTERN.test(value.trim());
}

function collectHotUpdatablePluginNames(studioRoot, rootManifest) {
  const excluded = new Set();
  for (const group of ["core", "extensions", "channels"]) {
    const groupDir = path.join(studioRoot, "plugins", group);
    if (!fs.existsSync(groupDir)) continue;
    for (const entry of fs.readdirSync(groupDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory()) continue;
      // opl-superagent-engine is carrier-owned until independently published on dsh-plugins-latest.
      if (group === "extensions" && entry.name === "opl-superagent-engine") continue;
      const manifestPath = path.join(groupDir, entry.name, "package.json");
      if (!fs.existsSync(manifestPath)) continue;
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      if (typeof manifest?.name === "string" && manifest.name) {
        excluded.add(manifest.name);
      }
    }
  }
  const sharedCarrierPackages = new Set();
  const packagesDir = path.join(studioRoot, "packages");
  if (fs.existsSync(packagesDir)) {
    for (const entry of fs.readdirSync(packagesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const manifestPath = path.join(packagesDir, entry.name, "package.json");
      if (!fs.existsSync(manifestPath)) continue;
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      if (typeof manifest?.name === "string" && manifest.name) sharedCarrierPackages.add(manifest.name);
    }
  }
  for (const [depName, spec] of Object.entries(rootManifest?.dependencies ?? {})) {
    if (sharedCarrierPackages.has(depName)) continue;
    if (depName === "dsh-superagent") continue;
    if (depName.startsWith("@gaofeng21cn/opl-") || (typeof spec === "string" && spec.startsWith("file:plugins/") && !spec.includes("opl-superagent-engine"))) {
      excluded.add(depName);
    }
  }
  return [...excluded].sort();
}

function walkCarrierDirectory(studioRoot, relativeDir) {
  const absDir = path.join(studioRoot, relativeDir);
  if (!fs.existsSync(absDir)) return [];
  const entries = [];
  const visit = (currentRel) => {
    const currentAbs = path.join(studioRoot, currentRel);
    for (const dirent of fs.readdirSync(currentAbs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (dirent.name === ".DS_Store") continue;
      const childRel = path.posix.join(currentRel, dirent.name);
      if (dirent.isDirectory()) {
        if (IGNORED_DIR_NAMES.has(dirent.name)) continue;
        visit(childRel);
        continue;
      }
      if (!dirent.isFile()) continue;
      if (TEST_OR_MAP_FILE_PATTERN.test(dirent.name)) continue;
      entries.push([childRel, sha256Hex(fs.readFileSync(path.join(studioRoot, childRel)))]);
    }
  };
  visit(relativeDir);
  return entries;
}

function sortedObjectEntries(record, predicate = () => true) {
  if (!record || typeof record !== "object") return [];
  return Object.entries(record)
    .filter(([key, value]) => predicate(key, value))
    .sort(([a], [b]) => a.localeCompare(b));
}

function extractCarrierLockSlice(studioRoot, excludedSet) {
  const lockPath = path.join(studioRoot, "package-lock.json");
  if (!fs.existsSync(lockPath)) return [];
  const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
  const packages = lock?.packages;
  if (!packages || typeof packages !== "object") return [];
  const slice = [];
  for (const [pkgKey, meta] of Object.entries(packages)) {
    if (!pkgKey || !meta || typeof meta !== "object") continue;
    if (pkgKey.startsWith("plugins/") && !pkgKey.startsWith("plugins/extensions/opl-superagent-engine")) continue;
    if (pkgKey.startsWith("packages/")) continue;
    if (pkgKey.startsWith("node_modules/")) {
      const rest = pkgKey.slice("node_modules/".length);
      const topPkg = rest.startsWith("@") ? rest.split("/").slice(0, 2).join("/") : rest.split("/")[0];
      if (excludedSet.has(topPkg)) continue;
      if (meta.link === true) continue;
    }
    slice.push([
      pkgKey,
      typeof meta.version === "string" ? meta.version : null,
      typeof meta.integrity === "string" ? meta.integrity : null
    ]);
  }
  return slice.sort(([a], [b]) => a.localeCompare(b));
}

export function computeDesktopShellFingerprint({ studioRoot = defaultStudioRoot } = {}) {
  const resolvedRoot = path.resolve(studioRoot);
  const manifestPath = path.join(resolvedRoot, "package.json");
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Studio package.json not found at ${manifestPath}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const excludedPlugins = collectHotUpdatablePluginNames(resolvedRoot, manifest);
  const excludedSet = new Set(excludedPlugins);

  const fileDigests = [];
  for (const relDir of CARRIER_DIRECTORIES) {
    fileDigests.push(...walkCarrierDirectory(resolvedRoot, relDir));
  }
  for (const relFile of CARRIER_FILES) {
    const absFile = path.join(resolvedRoot, relFile);
    if (!fs.existsSync(absFile)) continue;
    fileDigests.push([relFile, sha256Hex(fs.readFileSync(absFile))]);
  }
  fileDigests.sort(([a], [b]) => a.localeCompare(b));

  const carrierDependencies = sortedObjectEntries(manifest.dependencies, (name) => !excludedSet.has(name));
  const carrierOptionalDependencies = sortedObjectEntries(manifest.optionalDependencies, (name) => !excludedSet.has(name));
  const carrierDevDependencies = sortedObjectEntries(
    manifest.devDependencies,
    (name) => CARRIER_DEV_DEP_NAMES.has(name) || name.startsWith("@deepseek-ai/")
  );
  const lockSlice = extractCarrierLockSlice(resolvedRoot, excludedSet);

  const canonicalPayload = {
    schema: SHELL_FINGERPRINT_SCHEMA,
    main: manifest.main ?? null,
    type: manifest.type ?? null,
    engines: manifest.engines ?? null,
    overrides: manifest.overrides ?? null,
    carrierDependencies,
    carrierOptionalDependencies,
    carrierDevDependencies,
    lockSlice,
    fileDigests
  };

  const digest = sha256Hex(JSON.stringify(canonicalPayload));
  return {
    schema: SHELL_FINGERPRINT_SCHEMA,
    fingerprint: `sha256:${digest}`,
    carrierFilesCount: fileDigests.length,
    carrierDependencyCount: carrierDependencies.length + carrierOptionalDependencies.length + carrierDevDependencies.length,
    excludedPlugins
  };
}

function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    strict: true,
    options: {
      root: { type: "string" },
      json: { type: "boolean", default: false },
      "github-output": { type: "string" }
    }
  });
  const summary = computeDesktopShellFingerprint({
    studioRoot: values.root ? path.resolve(values.root) : defaultStudioRoot
  });
  if (values["github-output"]) {
    fs.appendFileSync(values["github-output"], `shell_fingerprint=${summary.fingerprint}\n`);
  }
  if (values.json) {
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } else {
    process.stdout.write(`${summary.fingerprint}\n`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
