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

export function checkDshPluginVersionBumps({
  root = repoRoot,
  baseRef = "origin/main",
  lockfileOnly = false,
} = {}) {
  const { plugins, sdks } = listPublishableDshTargets(root);
  const targets = [...plugins, ...sdks];
  const lockfilePath = path.join(root, "package-lock.json");
  const lockfileMismatches = [];

  if (fs.existsSync(lockfilePath)) {
    const lockfile = JSON.parse(fs.readFileSync(lockfilePath, "utf8"));
    const lockPackages = lockfile?.packages ?? {};
    for (const target of targets) {
      const lockVersion = lockPackages[target.relativeDirectory]?.version ?? null;
      if (lockVersion !== target.manifest.version) {
        lockfileMismatches.push({
          id: target.id,
          name: target.manifest.name,
          relativeDirectory: target.relativeDirectory,
          manifestVersion: target.manifest.version,
          lockfileVersion: lockVersion,
        });
      }
    }
  }

  const unbumped = [];
  let checkedTargets = 0;
  const lockfileRelevantDirectories = new Set();

  if (!lockfileOnly) {
    if (!baseRef) {
      throw new Error("--base <ref> is required unless --lockfile-only is passed");
    }
    const changedFiles = collectGitChangedFiles(root, { baseRef, includeWorkingTree: false });
    const classified = classifyChangedDshPlugins({ root, changedFiles, baseRef });
    const affected = [...classified.affectedPlugins, ...classified.affectedSdks];
    checkedTargets = affected.length;
    for (const target of affected) lockfileRelevantDirectories.add(target.relativeDirectory);

    const changedPaths = new Set(classified.changedFiles);
    for (const target of targets) {
      if (!changedPaths.has(`${target.relativeDirectory}/package.json`)) continue;
      const previous = readManifestAtGitRef(
        root,
        target.relativeDirectory,
        baseRef,
        target.kind === "plugin" ? `plugins/${target.id}` : null,
      );
      if (previous?.version !== target.manifest.version) lockfileRelevantDirectories.add(target.relativeDirectory);
    }

    for (const target of affected) {
      const prev = readManifestAtGitRef(
        root,
        target.relativeDirectory,
        baseRef,
        target.kind === "plugin" ? `plugins/${target.id}` : null,
      );
      if (!prev?.version) continue;
      if (!semver.valid(target.manifest.version) || !semver.valid(prev.version) || !semver.gt(target.manifest.version, prev.version)) {
        unbumped.push({
          id: target.id,
          name: target.manifest.name,
          kind: target.kind,
          relativeDirectory: target.relativeDirectory,
          baseVersion: prev.version,
          currentVersion: target.manifest.version,
          reasons: target.reasons,
        });
      }
    }
  }

  const relevantLockfileMismatches = lockfileOnly
    ? lockfileMismatches
    : lockfileMismatches.filter((entry) => lockfileRelevantDirectories.has(entry.relativeDirectory));
  return {
    schema: "opl_dsh_plugin_bump_check.v1",
    ok: relevantLockfileMismatches.length === 0 && unbumped.length === 0,
    lockfileOnly,
    baseRef: lockfileOnly ? null : baseRef,
    checkedTargets,
    lockfileMismatches: relevantLockfileMismatches,
    unbumped,
  };
}

export function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    options: {
      base: { type: "string", default: "origin/main" },
      "lockfile-only": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });

  if (values.help) {
    console.log([
      "Usage: npm run check:dsh-plugin-bumps -- [--base <ref> | --lockfile-only]",
      "",
      "Require version bumps for runtime changes to publishable DSH plugins/SDKs and check lockfile parity.",
    ].join("\n"));
    return;
  }

  const report = checkDshPluginVersionBumps({
    root: repoRoot,
    baseRef: values.base,
    lockfileOnly: values["lockfile-only"],
  });

  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
  } else if (report.ok) {
    const scope = report.lockfileOnly
      ? "lockfile parity"
      : `${report.checkedTargets} affected plugin/SDK target(s) vs ${report.baseRef}`;
    console.log(`DSH plugin version check passed (${scope}).`);
  } else {
    if (report.unbumped.length > 0) {
      console.error("Modified publishable DSH plugins/SDKs must increment package.json version:");
      for (const item of report.unbumped) {
        console.error(
          `  - ${item.name} (${item.relativeDirectory}): ${item.currentVersion} == base ${item.baseVersion} [reasons: ${item.reasons.join(", ")}]`,
        );
      }
    }
    if (report.lockfileMismatches.length > 0) {
      console.error("package-lock.json plugin versions do not match package.json:");
      for (const item of report.lockfileMismatches) {
        console.error(
          `  - ${item.name} (${item.relativeDirectory}): package.json=${item.manifestVersion} package-lock.json=${item.lockfileVersion ?? "(missing)"}`,
        );
      }
    }
    console.error("Run: npm run dsh:plugins:bump");
  }

  if (!report.ok) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
