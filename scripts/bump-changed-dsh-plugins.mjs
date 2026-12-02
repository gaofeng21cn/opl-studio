#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import semver from "semver";
import {
  classifyChangedDshPlugins,
  collectGitChangedFiles,
  listPublishableDshTargets,
  readManifestAtGitRef,
} from "./dsh-plugin-changes.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function updatePackageLockVersions(lockfilePath, versionUpdates, dryRun) {
  if (!fs.existsSync(lockfilePath) || versionUpdates.size === 0) return false;
  const lockfile = JSON.parse(fs.readFileSync(lockfilePath, "utf8"));
  if (!lockfile?.packages || typeof lockfile.packages !== "object") return false;
  let updated = false;
  for (const [relativeDirectory, nextVersion] of versionUpdates.entries()) {
    const entry = lockfile.packages[relativeDirectory];
    if (entry && typeof entry === "object" && entry.version !== nextVersion) {
      entry.version = nextVersion;
      updated = true;
    }
  }
  if (updated && !dryRun) {
    fs.writeFileSync(lockfilePath, `${JSON.stringify(lockfile, null, 2)}\n`, "utf8");
  }
  return updated;
}

export function bumpDshPlugins({
  root = repoRoot,
  baseRef = "origin/main",
  level = "patch",
  all = false,
  packages = [],
  includeSdks = true,
  force = false,
  dryRun = false,
} = {}) {
  if (!["patch", "minor"].includes(level)) {
    throw new Error(`Unsupported bump level: ${level}. Use patch or minor.`);
  }
  const { plugins, sdks } = listPublishableDshTargets(root);
  const allTargets = includeSdks ? [...plugins, ...sdks] : [...plugins];

  let selectedTargets;
  if (all) {
    selectedTargets = allTargets.map((entry) => ({ ...entry, reasons: ["all"] }));
  } else if (packages.length > 0) {
    const wanted = [];
    for (const token of packages) {
      const match = allTargets.find((entry) => entry.id === token || entry.manifest.name === token);
      if (!match) throw new Error(`Unknown publishable DSH package: ${token}`);
      if (!wanted.some((item) => item.id === match.id)) {
        wanted.push({ ...match, reasons: ["explicit"] });
      }
    }
    selectedTargets = wanted;
  } else {
    const changedFiles = collectGitChangedFiles(root, { baseRef, includeWorkingTree: true });
    const classified = classifyChangedDshPlugins({ root, changedFiles, baseRef });
    selectedTargets = includeSdks
      ? [...classified.affectedPlugins, ...classified.affectedSdks]
      : classified.affectedPlugins;
  }

  const versionUpdates = new Map();
  const results = [];
  for (const target of selectedTargets) {
    const manifestPath = path.join(target.directory, "package.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const currentVersion = manifest.version;
    const baseManifest = !force && baseRef
      ? readManifestAtGitRef(root, target.relativeDirectory, baseRef, target.kind === "plugin" ? `plugins/${target.id}` : null)
      : null;

    if (!force && baseManifest?.version && semver.valid(currentVersion) && semver.valid(baseManifest.version) && semver.gt(currentVersion, baseManifest.version)) {
      versionUpdates.set(target.relativeDirectory, currentVersion);
      results.push({
        id: target.id,
        name: target.manifest.name,
        kind: target.kind,
        relativeDirectory: target.relativeDirectory,
        previousVersion: baseManifest.version,
        nextVersion: currentVersion,
        status: "already_bumped",
        reasons: target.reasons,
      });
      continue;
    }

    const nextVersion = semver.inc(currentVersion, level);
    if (!nextVersion) {
      throw new Error(`Cannot increment ${target.manifest.name} version "${currentVersion}" by ${level}`);
    }
    if (!dryRun) {
      manifest.version = nextVersion;
      fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    }
    versionUpdates.set(target.relativeDirectory, nextVersion);
    results.push({
      id: target.id,
      name: target.manifest.name,
      kind: target.kind,
      relativeDirectory: target.relativeDirectory,
      previousVersion: currentVersion,
      nextVersion,
      status: dryRun ? "would_bump" : "bumped",
      reasons: target.reasons,
    });
  }

  const lockfileUpdated = updatePackageLockVersions(path.join(root, "package-lock.json"), versionUpdates, dryRun);
  return {
    schema: "opl_dsh_plugin_bump.v1",
    level,
    dryRun,
    lockfileUpdated,
    targets: results,
  };
}

export function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    options: {
      base: { type: "string", default: "origin/main" },
      level: { type: "string", default: "patch" },
      all: { type: "boolean", default: false },
      package: { type: "string", multiple: true },
      force: { type: "boolean", default: false },
      "no-sdk": { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });

  if (values.help) {
    console.log([
      "Usage: npm run dsh:plugins:bump -- [options]",
      "",
      "Increment versions for modified publishable DSH plugins (and SDKs) and sync package-lock.json.",
      "",
      "Options:",
      "  --base <ref>       Git base ref for changed-file detection (default: origin/main)",
      "  --level <lvl>      patch | minor (default: patch)",
      "  --package <id>     Explicit plugin or SDK directory/package name (repeatable)",
      "  --all              Select every publishable DSH plugin and SDK",
      "  --force            Increment even if already bumped vs --base",
      "  --no-sdk           Skip publishable shared SDK packages",
      "  --dry-run          Print planned version bumps without writing files",
      "  --json             Emit JSON output",
    ].join("\n"));
    return;
  }

  const summary = bumpDshPlugins({
    root: repoRoot,
    baseRef: values.base,
    level: values.level,
    all: values.all,
    packages: values.package ?? [],
    includeSdks: !values["no-sdk"],
    force: values.force,
    dryRun: values["dry-run"],
  });

  if (values.json) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  if (summary.targets.length === 0) {
    console.log("No affected publishable DSH plugins or SDKs found.");
    return;
  }
  for (const item of summary.targets) {
    console.log(
      `[${item.status}] ${item.name} (${item.previousVersion} -> ${item.nextVersion}) reasons=${item.reasons.join(",")}`,
    );
  }
  console.log(`package-lock.json ${summary.lockfileUpdated ? (summary.dryRun ? "would update" : "updated") : "already synced"}.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
