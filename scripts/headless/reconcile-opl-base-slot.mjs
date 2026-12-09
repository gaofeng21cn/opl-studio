#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

function readJsonSafe(filePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function compareSemverStrings(leftRaw, rightRaw) {
  const parse = (raw) => {
    const trimmed = typeof raw === "string" ? raw.trim().replace(/^v/i, "") : "";
    const match = trimmed.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
    if (!match) return null;
    return {
      core: [Number(match[1]), Number(match[2]), Number(match[3])],
      pre: match[4] ? match[4].split(".") : []
    };
  };
  const left = parse(leftRaw);
  const right = parse(rightRaw);
  if (!left && !right) return 0;
  if (!left) return -1;
  if (!right) return 1;
  for (let i = 0; i < 3; i += 1) {
    if (left.core[i] !== right.core[i]) return left.core[i] > right.core[i] ? 1 : -1;
  }
  if (left.pre.length === 0 && right.pre.length === 0) return 0;
  if (left.pre.length === 0) return 1;
  if (right.pre.length === 0) return -1;
  const count = Math.max(left.pre.length, right.pre.length);
  for (let i = 0; i < count; i += 1) {
    if (i >= left.pre.length) return -1;
    if (i >= right.pre.length) return 1;
    const a = left.pre[i];
    const b = right.pre[i];
    if (a === b) continue;
    const aNum = /^\d+$/.test(a) ? BigInt(a) : null;
    const bNum = /^\d+$/.test(b) ? BigInt(b) : null;
    if (aNum !== null && bNum !== null) return aNum > bNum ? 1 : -1;
    if ((aNum !== null) !== (bNum !== null)) return aNum !== null ? -1 : 1;
    return a > b ? 1 : -1;
  }
  return 0;
}

function readFrameworkVersion(dirPath) {
  const pkg = readJsonSafe(path.join(dirPath, "package.json"));
  if (pkg?.name !== "opl-framework" || typeof pkg.version !== "string" || !pkg.version.trim()) {
    return null;
  }
  const cliEntry = path.join(dirPath, "bin", "opl");
  try {
    if (!fs.statSync(cliEntry).isFile()) return null;
  } catch {
    return null;
  }
  return pkg.version.trim();
}

function makeTreeWritable(rootDir) {
  const stack = [rootDir];
  while (stack.length > 0) {
    const current = stack.pop();
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) continue;
    if ((stat.mode & 0o200) === 0) {
      fs.chmodSync(current, stat.mode | 0o200);
    }
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(current)) {
        stack.push(path.join(current, entry));
      }
    }
  }
}

function ensureBinWrapper(currentDir) {
  const binDir = path.join(currentDir, "bin");
  const wrapperPath = path.join(binDir, "opl");
  fs.mkdirSync(binDir, { recursive: true });
  const script = [
    "#!/bin/sh",
    "set -eu",
    'SLOT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"',
    'exec node "${SLOT_DIR}/opl/bin/opl" "$@"',
    ""
  ].join("\n");
  const tmpWrapper = `${wrapperPath}.tmp-${process.pid}`;
  fs.writeFileSync(tmpWrapper, script, { mode: 0o755 });
  fs.chmodSync(tmpWrapper, 0o755);
  fs.renameSync(tmpWrapper, wrapperPath);
  return wrapperPath;
}

function swapDirectoryAtomic(sourceDir, targetDir, { copySource = false } = {}) {
  const parent = path.dirname(targetDir);
  fs.mkdirSync(parent, { recursive: true });
  const suffix = `${process.pid}-${Date.now()}`;
  const staged = copySource ? `${targetDir}.stage-${suffix}` : sourceDir;
  const backup = `${targetDir}.prev-${suffix}`;
  fs.rmSync(backup, { recursive: true, force: true });
  if (copySource) {
    fs.rmSync(staged, { recursive: true, force: true });
    fs.cpSync(sourceDir, staged, {
      recursive: true,
      dereference: false,
      verbatimSymlinks: true,
      preserveTimestamps: true
    });
  }
  makeTreeWritable(staged);
  const cliPath = path.join(staged, "bin", "opl");
  if (fs.existsSync(cliPath)) {
    try {
      fs.chmodSync(cliPath, 0o755);
    } catch {
      // Best-effort executable bit on non-symlink entry.
    }
  }
  let movedExisting = false;
  try {
    if (fs.existsSync(targetDir)) {
      fs.renameSync(targetDir, backup);
      movedExisting = true;
    }
    fs.renameSync(staged, targetDir);
    if (movedExisting) {
      fs.rmSync(backup, { recursive: true, force: true });
    }
  } catch (error) {
    if (movedExisting && !fs.existsSync(targetDir) && fs.existsSync(backup)) {
      fs.renameSync(backup, targetDir);
    }
    if (copySource) {
      fs.rmSync(staged, { recursive: true, force: true });
    }
    throw error;
  }
}

export function reconcileOplBaseSlot({
  runtimeRoot,
  seedDir = "/opt/opl-framework/runtime"
} = {}) {
  if (typeof runtimeRoot !== "string" || !runtimeRoot.trim()) {
    throw new Error("runtimeRoot is required");
  }
  const resolvedRuntimeRoot = path.resolve(runtimeRoot);
  const currentDir = path.join(resolvedRuntimeRoot, "current");
  const slotOplDir = path.join(currentDir, "opl");
  const pendingDir = path.join(currentDir, "opl.pending");
  const pendingMetaPath = path.join(currentDir, "opl.pending.json");
  const receiptPath = path.join(currentDir, ".opl-base-slot-receipt.json");

  fs.mkdirSync(currentDir, { recursive: true });

  let slotVersion = readFrameworkVersion(slotOplDir);
  const pendingVersion = readFrameworkVersion(pendingDir);
  const seedVersion = seedDir ? readFrameworkVersion(seedDir) : null;
  let action = "unchanged";

  // 1. Activate a staged pending Framework generation if valid and at least as new as the current slot.
  if (pendingVersion && (!slotVersion || compareSemverStrings(pendingVersion, slotVersion) >= 0)) {
    swapDirectoryAtomic(pendingDir, slotOplDir, { copySource: false });
    fs.rmSync(pendingMetaPath, { force: true });
    slotVersion = readFrameworkVersion(slotOplDir);
    action = "activated_pending";
  } else if (fs.existsSync(pendingDir) && slotVersion && pendingVersion && compareSemverStrings(pendingVersion, slotVersion) < 0) {
    fs.rmSync(pendingDir, { recursive: true, force: true });
    fs.rmSync(pendingMetaPath, { force: true });
  }

  // 2. Seed writable slot on first boot, or refresh it when the underlying image/rootfs carries a newer Base version.
  if (seedVersion && (!slotVersion || compareSemverStrings(seedVersion, slotVersion) > 0)) {
    swapDirectoryAtomic(seedDir, slotOplDir, { copySource: true });
    slotVersion = readFrameworkVersion(slotOplDir);
    action = action === "activated_pending" ? "replaced_by_newer_seed" : (slotVersion ? "seeded_from_image" : "unavailable");
  }

  if (!slotVersion) {
    return {
      status: "unavailable",
      action: "none",
      runtimeRoot: resolvedRuntimeRoot,
      seedVersion
    };
  }

  const oplBin = ensureBinWrapper(currentDir);
  fs.writeFileSync(receiptPath, `${JSON.stringify({
    schema: "opl_writable_base_slot_receipt.v1",
    activeVersion: slotVersion,
    seedVersion,
    action,
    oplBin,
    frameworkRoot: slotOplDir,
    reconciledAt: new Date().toISOString()
  }, null, 2)}\n`, "utf8");

  return {
    status: "ready",
    action,
    activeVersion: slotVersion,
    seedVersion,
    oplBin,
    frameworkRoot: slotOplDir
  };
}

function parseCliOption(argv, flag, fallback) {
  const index = argv.indexOf(flag);
  if (index === -1) return fallback;
  const next = argv[index + 1];
  if (!next || next.startsWith("--")) {
    throw new Error(`${flag} requires a value`);
  }
  return next;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const defaultRuntimeRoot = process.env.OPL_RUNTIME_ROOT
    || path.join(process.env.XDG_STATE_HOME || "/data/.local/state", "opl", "runtime");
  const runtimeRoot = parseCliOption(argv, "--runtime-root", defaultRuntimeRoot);
  const seedDir = parseCliOption(argv, "--seed-dir", "/opt/opl-framework/runtime");
  const quiet = argv.includes("--quiet");
  const result = reconcileOplBaseSlot({ runtimeRoot, seedDir });
  if (!quiet) {
    process.stdout.write(`${JSON.stringify(result)}\n`);
  }
}
