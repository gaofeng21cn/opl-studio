import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

export const PROFILE_RECOVERY_SCHEMA = "opl_dsh_profile_recovery.v1";

export function recoveryFilePath(profileDir) {
  return path.join(profileDir, "profile-boot-recovery.json");
}

function writeAtomicPrivate(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tempPath, content, { mode: 0o600 });
  fs.renameSync(tempPath, filePath);
}

/** Read current `@gaofeng21cn/*` native profile overrides without touching non-OPL packages. */
export function readProfileOplOverrides(profileDir) {
  if (!profileDir) return {};
  try {
    const manifestPath = path.join(profileDir, "package.json");
    if (!fs.existsSync(manifestPath)) return {};
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const deps = manifest?.dependencies;
    if (!deps || typeof deps !== "object" || Array.isArray(deps)) return {};
    return Object.fromEntries(
      Object.entries(deps).filter(([name, version]) =>
        name.startsWith("@gaofeng21cn/") && typeof version === "string" && version.length > 0
      )
    );
  } catch {
    return {};
  }
}

/**
 * Isolate failing OPL plugin overrides on crash so the signed bundled baseline
 * can recover startup without trapping the user on a broken launch.
 */
export function quarantineProfileOverrides(profileDir, error, { now = Date.now } = {}) {
  if (!profileDir) return null;
  const manifestPath = path.join(profileDir, "package.json");
  if (!fs.existsSync(manifestPath)) return null;
  const raw = fs.readFileSync(manifestPath, "utf8");
  const manifest = JSON.parse(raw);
  const deps = manifest?.dependencies;
  if (!deps || typeof deps !== "object" || Array.isArray(deps)) return null;

  const quarantinedPackages = {};
  for (const [name, version] of Object.entries(deps)) {
    if (name.startsWith("@gaofeng21cn/") && typeof version === "string") {
      quarantinedPackages[name] = version;
      delete deps[name];
    }
  }
  if (!Object.keys(quarantinedPackages).length) return null;

  const stamp = now();
  writeAtomicPrivate(path.join(profileDir, `package.json.quarantined.${stamp}`), raw);
  writeAtomicPrivate(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  const record = {
    schema: PROFILE_RECOVERY_SCHEMA,
    recoveredAt: new Date(stamp).toISOString(),
    quarantinedPackages,
    reason: String(error?.message || error || "host_boot_failed").slice(0, 500)
  };
  writeAtomicPrivate(recoveryFilePath(profileDir), `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

export function readProfileBootRecovery(profileDir) {
  if (!profileDir) return null;
  try {
    const file = recoveryFilePath(profileDir);
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed?.schema !== PROFILE_RECOVERY_SCHEMA || typeof parsed.quarantinedPackages !== "object") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearProfileBootRecovery(profileDir) {
  if (!profileDir) return;
  try {
    fs.unlinkSync(recoveryFilePath(profileDir));
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}

function parseSemverTuple(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/^v/, "").split("+")[0];
  const match = trimmed.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] ? match[4].split(".") : []
  };
}

function compareSemver(a, b) {
  const pa = parseSemverTuple(a);
  const pb = parseSemverTuple(b);
  if (!pa || !pb) return null;
  for (const field of ["major", "minor", "patch"]) {
    if (pa[field] !== pb[field]) return pa[field] > pb[field] ? 1 : -1;
  }
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
  if (pa.pre.length === 0) return 1;
  if (pb.pre.length === 0) return -1;
  const maxLen = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < maxLen; i += 1) {
    const x = pa.pre[i];
    const y = pb.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const xNum = /^\d+$/.test(x);
    const yNum = /^\d+$/.test(y);
    if (xNum && yNum) return Number(x) > Number(y) ? 1 : -1;
    if (xNum) return -1;
    if (yNum) return 1;
    return x > y ? 1 : -1;
  }
  return 0;
}

function readPackageVersion(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const version = JSON.parse(fs.readFileSync(filePath, "utf8"))?.version;
    return typeof version === "string" && parseSemverTuple(version) ? version.trim() : null;
  } catch {
    return null;
  }
}

function resolveBundledPackageVersion(packageName, installAnchor) {
  if (!installAnchor) return null;
  try {
    const carrierRequire = createRequire(path.resolve(installAnchor));
    const resolved = readPackageVersion(carrierRequire.resolve(`${packageName}/package.json`));
    if (resolved) return resolved;
  } catch {
    // Workspace packages may omit ./package.json from exports; fall through to direct manifests.
  }
  const rootDir = path.dirname(path.resolve(installAnchor));
  const shortName = packageName.replace(/^@gaofeng21cn\//, "");
  for (const candidate of [
    path.join(rootDir, "node_modules", ...packageName.split("/"), "package.json"),
    path.join(rootDir, "plugins", "core", shortName, "package.json"),
    path.join(rootDir, "plugins", "extensions", shortName, "package.json"),
    path.join(rootDir, "plugins", "channels", shortName, "package.json")
  ]) {
    const resolved = readPackageVersion(candidate);
    if (resolved) return resolved;
  }
  return null;
}

function parseOverrideSpecVersion(spec) {
  if (typeof spec !== "string") return null;
  const trimmed = spec.trim();
  const direct = trimmed.replace(/^[~^=]/, "");
  if (parseSemverTuple(direct)) return direct;
  const tgzMatch = trimmed.match(/-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?:-[0-9a-f]+)?\.tgz$/i);
  if (tgzMatch && parseSemverTuple(tgzMatch[1])) return tgzMatch[1];
  return null;
}

/**
 * Remove stale `@gaofeng21cn/*` profile overrides whose version is strictly older
 * than the bundled carrier version so upgraded App bundles are never shadowed.
 */
export function pruneSupersededProfileOverrides(profileDir, installAnchor) {
  if (!profileDir || !installAnchor) return {};
  try {
    const manifestPath = path.join(profileDir, "package.json");
    if (!fs.existsSync(manifestPath)) return {};
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const deps = manifest?.dependencies;
    if (!deps || typeof deps !== "object" || Array.isArray(deps)) return {};

    const pruned = {};
    for (const [name, spec] of Object.entries(deps)) {
      if (!name.startsWith("@gaofeng21cn/")) continue;
      const bundledVersion = resolveBundledPackageVersion(name, installAnchor);
      if (!bundledVersion) continue;
      const installedPath = path.join(profileDir, "node_modules", ...name.split("/"));
      const overrideVersion = readPackageVersion(path.join(installedPath, "package.json")) ?? parseOverrideSpecVersion(spec);
      const cmp = overrideVersion ? compareSemver(overrideVersion, bundledVersion) : null;
      if (cmp !== null && cmp >= 0) continue;

      delete deps[name];
      try {
        fs.rmSync(installedPath, { recursive: true, force: true });
      } catch {
        // Removing the dependency entry is authoritative; ignore locked cleanup leftovers.
      }
      pruned[name] = { overrideVersion: overrideVersion ?? null, bundledVersion };
    }

    if (Object.keys(pruned).length > 0) {
      writeAtomicPrivate(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    }
    return pruned;
  } catch {
    return {};
  }
}
