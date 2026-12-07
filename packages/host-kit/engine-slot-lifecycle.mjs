import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

const HEALTH_FAILURE_WINDOW_MS = 10_000;
const QUARANTINE_FAILURE_THRESHOLD = 2;

function isPidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function isExecutableFile(candidate) {
  if (typeof candidate !== "string" || !candidate.trim()) return false;
  try {
    const st = fs.statSync(candidate);
    if (!st.isFile()) return false;
    if (process.platform !== "win32") {
      fs.accessSync(candidate, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function resolveExecutableOnPath(commandOrPath, env = process.env) {
  if (typeof commandOrPath !== "string" || !commandOrPath.trim()) return null;
  const trimmed = commandOrPath.trim();
  if (path.isAbsolute(trimmed) || trimmed.includes("/") || trimmed.includes("\\")) {
    return isExecutableFile(trimmed) ? path.resolve(trimmed) : null;
  }
  const pathKey = process.platform === "win32"
    ? Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH"
    : "PATH";
  const dirs = String(env[pathKey] ?? "").split(path.delimiter).map((d) => d.trim()).filter(Boolean);
  const names = process.platform === "win32"
    ? [`${trimmed}.exe`, `${trimmed}.cmd`, trimmed]
    : [trimmed];
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * Inspects whether a launched executable resolves into an OPL-managed engine slot:
 * `<runtimeRoot>/engines/<engineId>/versions/<version>/...`
 */
export function inspectManagedExecutableSlot(commandOrPath, engineId, env = process.env) {
  if (engineId !== "codex" && engineId !== "agy") return null;
  const resolved = resolveExecutableOnPath(commandOrPath, env);
  if (!resolved) return null;
  let realBin;
  try {
    realBin = fs.realpathSync(resolved);
  } catch {
    return null;
  }
  const normalized = realBin.replace(/\\/g, "/");
  const marker = `/engines/${engineId}/versions/`;
  const idx = normalized.lastIndexOf(marker);
  if (idx <= 0) return null;
  const runtimeRoot = path.resolve(realBin.slice(0, idx));
  const after = normalized.slice(idx + marker.length);
  const slashIdx = after.indexOf("/");
  if (slashIdx <= 0) return null;
  const version = after.slice(0, slashIdx);
  if (!version || version === "." || version === "..") return null;
  return {
    runtimeRoot,
    engineId,
    version,
    realBinaryPath: realBin
  };
}

function readPointerVersion(pointerPath) {
  try {
    const st = fs.lstatSync(pointerPath);
    if (!st.isSymbolicLink()) return null;
    const target = fs.readlinkSync(pointerPath).replace(/\\/g, "/").replace(/\/+$/, "");
    const parts = target.split("/");
    const idx = parts.lastIndexOf("versions");
    if (idx >= 0 && parts[idx + 1]) return parts[idx + 1];
    return path.basename(target) || null;
  } catch {
    return null;
  }
}

function readHealthState(runtimeRoot, engineId) {
  const filePath = path.join(runtimeRoot, "engines", engineId, "health.json");
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (parsed?.schema === "opl_engine_slot_health.v1" && parsed.failures && typeof parsed.failures === "object") {
      return {
        schema: "opl_engine_slot_health.v1",
        failures: parsed.failures,
        ...(parsed.verified_healthy && typeof parsed.verified_healthy === "object"
          ? { verified_healthy: parsed.verified_healthy }
          : {})
      };
    }
  } catch {
    // Default clean health state.
  }
  return { schema: "opl_engine_slot_health.v1", failures: {} };
}

async function writeHealthState(runtimeRoot, engineId, state) {
  const filePath = path.join(runtimeRoot, "engines", engineId, "health.json");
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomUUID().slice(0, 6)}.tmp`;
  try {
    await fsp.writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    await fsp.rename(tmp, filePath);
  } finally {
    await fsp.rm(tmp, { force: true }).catch(() => {});
  }
}

async function listLiveLeases(runtimeRoot, engineId) {
  const leaseDir = path.join(runtimeRoot, "active-leases");
  if (!fs.existsSync(leaseDir)) return [];
  let entries = [];
  try {
    entries = fs.readdirSync(leaseDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const active = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".lease")) continue;
    const full = path.join(leaseDir, entry.name);
    try {
      const parsed = JSON.parse(fs.readFileSync(full, "utf8"));
      const pid = Number(parsed?.pid);
      if (!parsed?.engine_id || !parsed?.version || !isPidAlive(pid)) {
        await fsp.rm(full, { force: true }).catch(() => {});
        continue;
      }
      if (!engineId || parsed.engine_id === engineId) {
        active.push({ engineId: parsed.engine_id, version: String(parsed.version), pid, leasePath: full });
      }
    } catch {
      await fsp.rm(full, { force: true }).catch(() => {});
    }
  }
  return active;
}

/**
 * Synchronously registers a PID lease in `<runtimeRoot>/active-leases/` for a spawned
 * interactive engine child process so concurrent updates or storage cleanups never delete its slot.
 */
export function acquireManagedEngineProcessLease({ runtimeRoot, engineId, version, pid = process.pid }) {
  if (!runtimeRoot || !engineId || !version || !Number.isSafeInteger(pid) || pid <= 0) {
    return { leasePath: null, releaseSync() {}, async release() {} };
  }
  const safeVersion = String(version).trim().replace(/[^0-9A-Za-z._-]/g, "_");
  const leaseDir = path.join(runtimeRoot, "active-leases");
  let leasePath = null;
  let released = false;
  try {
    fs.mkdirSync(leaseDir, { recursive: true });
    leasePath = path.join(
      leaseDir,
      `${engineId}-${safeVersion}-${pid}-${crypto.randomUUID().slice(0, 8)}.lease`
    );
    fs.writeFileSync(
      leasePath,
      JSON.stringify({
        engine_id: engineId,
        version: safeVersion,
        pid,
        acquired_at: new Date().toISOString()
      }),
      { mode: 0o600 }
    );
  } catch {
    leasePath = null;
  }

  const releaseSync = () => {
    if (released || !leasePath) return;
    released = true;
    try {
      fs.rmSync(leasePath, { force: true });
    } catch {}
  };

  return {
    leasePath,
    releaseSync,
    async release() {
      if (released || !leasePath) return;
      released = true;
      await fsp.rm(leasePath, { force: true }).catch(() => {});
    }
  };
}

async function atomicReplaceSymlink(linkPath, targetRelative, type) {
  const dir = path.dirname(linkPath);
  await fsp.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(linkPath)}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`);
  try {
    await fsp.symlink(targetRelative, tmp, type);
    await fsp.rename(tmp, linkPath);
  } catch (error) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}

async function linkCompatibilityShim(runtimeRoot, engineId, versionDir, binaryRelPath) {
  const binName = process.platform === "win32" ? `${engineId}.exe` : engineId;
  const compatBinDir = path.join(runtimeRoot, "current", "bin");
  const compatBin = path.join(compatBinDir, binName);
  const targetBin = path.join(versionDir, binaryRelPath);
  await fsp.mkdir(compatBinDir, { recursive: true });
  if (process.platform === "win32") {
    const tmp = `${compatBin}.${crypto.randomUUID().slice(0, 8)}.tmp`;
    await fsp.copyFile(targetBin, tmp);
    await fsp.rename(tmp, compatBin);
  } else {
    const relTarget = path.relative(compatBinDir, targetBin);
    await atomicReplaceSymlink(compatBin, relTarget, "file");
  }
  return compatBin;
}

/**
 * Marks a managed engine version healthy after real interactive usage and atomically prunes
 * any unleased `previous` rollback slot so steady-state disk usage stays at 1 copy.
 */
export async function markManagedEngineHealthy({ runtimeRoot, engineId, version }) {
  if (!runtimeRoot || (engineId !== "codex" && engineId !== "agy")) {
    return { verifiedVersion: null, prunedPreviousVersion: null };
  }
  const engineRoot = path.join(runtimeRoot, "engines", engineId);
  const versionsDir = path.join(engineRoot, "versions");
  const currentLink = path.join(engineRoot, "current");
  const previousLink = path.join(engineRoot, "previous");
  const currentVer = readPointerVersion(currentLink);
  const targetVer = version ? String(version).trim() : currentVer;
  if (!targetVer) return { verifiedVersion: null, prunedPreviousVersion: null };

  const health = readHealthState(runtimeRoot, engineId);
  const nextFailures = { ...health.failures };
  if (nextFailures[targetVer] && !nextFailures[targetVer].quarantined) {
    delete nextFailures[targetVer];
  }
  const nextVerified = {
    ...(health.verified_healthy ?? {}),
    [targetVer]: new Date().toISOString()
  };
  await writeHealthState(runtimeRoot, engineId, {
    schema: "opl_engine_slot_health.v1",
    failures: nextFailures,
    verified_healthy: nextVerified
  });

  const previousVer = readPointerVersion(previousLink);
  if (!previousVer || !currentVer || !nextVerified[currentVer]) {
    return { verifiedVersion: targetVer, prunedPreviousVersion: null };
  }
  if (previousVer === currentVer) {
    await fsp.rm(previousLink, { force: true }).catch(() => {});
    return { verifiedVersion: targetVer, prunedPreviousVersion: null };
  }
  const leases = await listLiveLeases(runtimeRoot, engineId);
  if (leases.some((l) => l.version === previousVer)) {
    return { verifiedVersion: targetVer, prunedPreviousVersion: null };
  }
  await fsp.rm(previousLink, { force: true }).catch(() => {});
  const prevDir = path.join(versionsDir, previousVer);
  if (fs.existsSync(prevDir)) {
    await fsp.rm(prevDir, { recursive: true, force: true }).catch(() => {});
  }
  return { verifiedVersion: targetVer, prunedPreviousVersion: previousVer };
}

/**
 * Records a cold-launch crash within 10s for an interactive managed engine process;
 * after 2 consecutive fast failures, quarantines the bad version and rolls back to `previous`.
 */
export async function recordManagedEngineLaunchFailure({ runtimeRoot, engineId, version, elapsedMs }) {
  if (
    !runtimeRoot
    || (engineId !== "codex" && engineId !== "agy")
    || !version
    || typeof elapsedMs !== "number"
    || elapsedMs > HEALTH_FAILURE_WINDOW_MS
  ) {
    return { quarantined: false, rolledBack: false };
  }
  const ver = String(version).trim().replace(/[^0-9A-Za-z._-]/g, "_");
  const health = readHealthState(runtimeRoot, engineId);
  const consecutive = (health.failures[ver]?.consecutive ?? 0) + 1;
  const quarantined = consecutive >= QUARANTINE_FAILURE_THRESHOLD;
  await writeHealthState(runtimeRoot, engineId, {
    schema: "opl_engine_slot_health.v1",
    failures: {
      ...health.failures,
      [ver]: {
        consecutive,
        last_failed_at: new Date().toISOString(),
        quarantined
      }
    },
    ...(health.verified_healthy ? { verified_healthy: health.verified_healthy } : {})
  });

  if (!quarantined) {
    return { quarantined: false, rolledBack: false };
  }

  const engineRoot = path.join(runtimeRoot, "engines", engineId);
  const versionsDir = path.join(engineRoot, "versions");
  const currentLink = path.join(engineRoot, "current");
  const previousLink = path.join(engineRoot, "previous");
  const currentVer = readPointerVersion(currentLink);
  const previousVer = readPointerVersion(previousLink);
  if (!previousVer || previousVer === currentVer) {
    return { quarantined: true, rolledBack: false };
  }
  const prevDir = path.join(versionsDir, previousVer);
  if (!fs.existsSync(prevDir)) {
    await fsp.rm(previousLink, { force: true }).catch(() => {});
    return { quarantined: true, rolledBack: false };
  }
  let binaryRelPath = path.join("bin", process.platform === "win32" ? `${engineId}.exe` : engineId);
  try {
    const receipt = JSON.parse(fs.readFileSync(path.join(prevDir, "engine-receipt.json"), "utf8"));
    if (receipt?.binary_rel_path) binaryRelPath = receipt.binary_rel_path;
  } catch {}
  await atomicReplaceSymlink(currentLink, path.join("versions", previousVer), "dir");
  await linkCompatibilityShim(runtimeRoot, engineId, prevDir, binaryRelPath);
  return { quarantined: true, rolledBack: true, activeVersion: previousVer };
}
