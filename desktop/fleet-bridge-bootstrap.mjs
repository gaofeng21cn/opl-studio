import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdtemp, readFile, mkdir, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { extractZstdTar } from "./extract-zstd-tar.mjs";
import { officialProfileStateDirectory } from "../packages/host-kit/official-profile.mjs";

const appName = "OPL Fleet Bridge.app";
const archiveName = "OPL-Fleet-Bridge-Embedded.tar.zst";
const bundleId = "io.github.gaofeng21cn.opl-fleet-bridge";
const requirement = 'anchor apple generic and identifier "' + bundleId
  + '" and certificate leaf[subject.OU] = "SVVC4TA784" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists';
const exec = promisify(execFile);

async function fileInfo(file) {
  try { return await lstat(file); }
  catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function buildNumber(value) {
  const normalized = String(value ?? "");
  if (!/^\d+$/.test(normalized)) throw new Error("Invalid Fleet Bridge build number");
  return BigInt(normalized);
}

async function digest(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

// Older signed installers unconditionally open the app. For a dormant upgrade,
// replace the verified bundle on the same volume and leave Launch Services alone.
async function replaceDormantApp({ source, target, verify, readBuild, incoming, run }) {
  const stage = await mkdtemp(path.join(path.dirname(target), ".opl-fleet-bridge-"));
  const next = path.join(stage, appName);
  const previous = path.join(stage, "previous.app");
  let keepBackup = false;
  try {
    await run("/usr/bin/ditto", [source, next]);
    await verify(next);
    if (await readBuild(target) >= incoming) return false;
    await rename(target, previous);
    try { await rename(next, target); }
    catch (error) {
      keepBackup = true;
      await rename(previous, target);
      keepBackup = false;
      throw error;
    }
    return true;
  } finally {
    if (!keepBackup) await rm(stage, { recursive: true, force: true }).catch(() => {});
  }
}

export async function ensureBundledFleetBridge({
  isPackaged, resourcesPath, homeDir = os.homedir(), env = process.env, platform = process.platform,
  applicationsDir = "/Applications", runCommand = exec, userRequested = false
} = {}) {
  if (!isPackaged || platform !== "darwin" || !resourcesPath) return { status: "skipped" };
  const resources = path.join(resourcesPath, "opl-fleet-bridge");
  const target = path.join(applicationsDir, appName);
  const stateDir = officialProfileStateDirectory({ homeDir, env });
  const receipt = path.join(stateDir, "fleet-bridge-bootstrap-receipt.json");
  const run = (command, args) => runCommand(command, args, {
    env: { ...env, HOME: homeDir, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
    timeout: 90_000
  });
  const verify = app => run("/usr/bin/codesign", ["--verify", "--deep", "--strict", "-R", "=" + requirement, app]);
  const readBuild = async app => buildNumber((await run("/usr/libexec/PlistBuddy", [
    "-c", "Print :CFBundleVersion", path.join(app, "Contents", "Info.plist")
  ])).stdout.trim());

  let stage;
  let pendingReceipt;
  try {
    const manifestPath = path.join(resources, "manifest.json");
    if (!(await fileInfo(manifestPath))) return { status: "skipped" };
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    if (manifest?.schema !== "opl_fleet_bridge_embedded_bundle.v1") throw new Error("Invalid Fleet Bridge manifest");
    const incoming = buildNumber(manifest.build);
    const installed = await fileInfo(target);
    if (!installed && !userRequested && await fileInfo(receipt)) return { status: "opted_out" };
    if (installed && await readBuild(target) >= incoming) return { status: "current" };

    stage = await mkdtemp(path.join(os.tmpdir(), "opl-fleet-bridge-"));
    const source = path.join(stage, appName);
    const archive = path.join(resources, archiveName);
    const archiveInfo = await fileInfo(archive);
    if (archiveInfo) {
      const size = manifest.archive?.size_bytes ?? manifest.archive_size_bytes ?? manifest.size_bytes;
      const sha256 = manifest.archive?.sha256 ?? manifest.archive_sha256 ?? manifest.sha256;
      if (!archiveInfo.isFile() || !Number.isSafeInteger(size) || size <= 0 || archiveInfo.size !== size
        || !/^(?:sha256:)?[a-f0-9]{64}$/i.test(sha256 ?? "")
        || await digest(archive) !== sha256.replace(/^sha256:/i, "").toLowerCase()) {
        throw new Error("Fleet Bridge archive integrity check failed");
      }
      await extractZstdTar(archive, stage, { tarCommand: "/usr/bin/tar" });
    } else {
      const embedded = path.join(resources, appName);
      if (!(await fileInfo(embedded))?.isDirectory()) return { status: "skipped" };
      await run("/usr/bin/ditto", [embedded, source]);
    }
    if (!(await fileInfo(source))?.isDirectory()) throw new Error("Missing staged Fleet Bridge app");
    // Verify before executing the installer contained in the app.
    await verify(source);
    if (await readBuild(source) !== incoming) throw new Error("Fleet Bridge bundle build does not match its manifest");

    const current = await fileInfo(target);
    if (!current && (installed || (!userRequested && await fileInfo(receipt)))) return { status: "opted_out" };
    if (current) {
      await verify(target);
      if (await readBuild(target) >= incoming) return { status: "current" };
    }
    const running = current && (await run("/usr/bin/osascript", [
      "-l", "JavaScript", "-e",
      `ObjC.import("AppKit"); $.NSRunningApplication.runningApplicationsWithBundleIdentifier("${bundleId}").count > 0`
    ])).stdout.trim() === "true";

    if (current && !running) {
      if (!await replaceDormantApp({ source, target, verify, readBuild, incoming, run })) return { status: "current" };
    } else {
      const installer = path.join(source, "Contents", "Resources", "install-from-opl-app.sh");
      await run("/bin/bash", [installer, source]);
    }
    await verify(target);
    const installedBuild = await readBuild(target);
    if (installedBuild < incoming) throw new Error("Fleet Bridge installation did not reach the bundled build");
    await mkdir(stateDir, { recursive: true, mode: 0o700 });
    pendingReceipt = receipt + "." + randomUUID();
    await writeFile(pendingReceipt, JSON.stringify({ build: String(installedBuild), installedAt: new Date().toISOString() }) + "\n", {
      flag: "wx", mode: 0o600
    });
    await rename(pendingReceipt, receipt);
    return { status: current ? "upgraded" : "installed" };
  } catch (error) {
    return { status: "failed", reason: error.code === undefined ? error.message : String(error.code) };
  } finally {
    if (pendingReceipt) await rm(pendingReceipt, { force: true }).catch(() => {});
    if (stage) await rm(stage, { recursive: true, force: true }).catch(() => {});
  }
}
