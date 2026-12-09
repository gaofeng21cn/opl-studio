import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const DEFAULT_MIRROR_BASE_URL = ["https:", "", "dl.medopl.com"].join("/");
const GITHUB_ARCHIVE_BASE_URL = ["https:", "", "github.com", "gaofeng21cn", "one-person-lab", "archive"].join("/");

// Framework keeps its existing carrier and update authority during WSL repair.
export function ensureGuestFramework({ payload, installRoot = "/home/opl/.opl/one-person-lab", env = process.env } = {}) {
  const mirrorBase = env.OPL_MIRROR_BASE_URL || env.OPL_DL_MIRROR_BASE_URL || DEFAULT_MIRROR_BASE_URL;
  const cli = path.join(installRoot, "bin", "opl");
  const hasExecutableOpld = root => {
    const homeBin = env.HOME ? path.join(env.HOME, ".local", "bin", "opld") : null;
    return [path.join(root, "packages", "daemon", "bin", "opld"), path.join(root, "bin", "opld"), homeBin]
      .filter(Boolean)
      .some(candidate => {
        try { fs.accessSync(candidate, fs.constants.X_OK); return true; } catch { return false; }
      });
  };
  let existingOwner = false;
  try {
    existingOwner = JSON.parse(fs.readFileSync(path.join(installRoot, "package.json"), "utf8")).name === "opl-framework";
    fs.accessSync(cli, fs.constants.X_OK);
  } catch { existingOwner = false; }
  if (existingOwner) {
    const check = spawnSync(cli, ["--version"], { env, stdio: "ignore", timeout: 60_000 });
    if (check.status !== 0) throw new Error("Existing Framework owner is unavailable; repair it through Framework.");
    if (hasExecutableOpld(installRoot)) return { status: "retained_existing_owner" };
    // Legacy v0.3.x installs may lack the daemon `opld` binary required by v2.0.0+.
    // Install into a sibling staging dir because opl-install.sh refuses an existing target dir.
    const manifest = JSON.parse(fs.readFileSync(path.join(payload, "manifest.json"), "utf8"));
    const ref = manifest.bootstrap?.framework_ref;
    const stagingRoot = `${installRoot}.staging-${process.pid}-${Date.now()}`;
    const previousRoot = `${installRoot}.previous-${process.pid}`;
    fs.rmSync(stagingRoot, { recursive: true, force: true });
    try {
      const upgrade = spawnSync("bash", [path.join(payload, "runtime/opl-install.sh"), "--headless", "--skip-packages"], {
        env: {
          ...env,
          OPL_FRAMEWORK_SOURCE_COMMIT: ref,
          OPL_FRAMEWORK_SOURCE_REF: ref,
          OPL_INSTALL_BRANCH: ref,
          OPL_INSTALL_SOURCE_MODE: "archive",
          OPL_SOURCE_ARCHIVE_URL: `${GITHUB_ARCHIVE_BASE_URL}/${ref}.tar.gz`,
          OPL_MIRROR_BASE_URL: mirrorBase,
          OPL_DL_MIRROR_BASE_URL: env.OPL_DL_MIRROR_BASE_URL || mirrorBase,
          OPL_INSTALL_DIR: stagingRoot
        },
        stdio: "inherit",
        timeout: 600_000
      });
      if (upgrade.status !== 0) throw new Error("Existing Framework upgrade failed to stage pinned Framework.");
      fs.rmSync(previousRoot, { recursive: true, force: true });
      fs.renameSync(installRoot, previousRoot);
      try {
        fs.renameSync(stagingRoot, installRoot);
      } catch (swapError) {
        try { fs.renameSync(previousRoot, installRoot); } catch {}
        throw swapError;
      }
      fs.rmSync(previousRoot, { recursive: true, force: true });
      return { status: "upgraded_missing_opld" };
    } finally {
      fs.rmSync(stagingRoot, { recursive: true, force: true });
    }
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(payload, "manifest.json"), "utf8"));
  const ref = manifest.bootstrap?.framework_ref;
  if (!/^[0-9a-f]{40}$/.test(ref)) throw new Error("Framework bootstrap source is unavailable");
  const install = spawnSync("/bin/bash", [path.join(payload, "runtime/opl-install.sh"), "--headless", "--skip-packages"], {
    env: {
      ...env,
      OPL_INSTALL_DIR: installRoot,
      OPL_FRAMEWORK_SOURCE_COMMIT: ref,
      OPL_FRAMEWORK_SOURCE_REF: ref,
      OPL_INSTALL_BRANCH: ref,
      OPL_INSTALL_SOURCE_MODE: "archive",
      OPL_SOURCE_ARCHIVE_URL: `${GITHUB_ARCHIVE_BASE_URL}/${ref}.tar.gz`,
      OPL_MIRROR_BASE_URL: mirrorBase,
      OPL_DL_MIRROR_BASE_URL: env.OPL_DL_MIRROR_BASE_URL || mirrorBase
    },
    stdio: "inherit",
    timeout: 20 * 60_000
  });
  if (install.status !== 0) throw new Error("Framework bootstrap installation failed");
  return { status: "installed" };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(ensureGuestFramework({ payload: process.argv[2] })));
}
