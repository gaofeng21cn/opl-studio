import { execFile, spawn } from "node:child_process";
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
const windowsAppDirName = "OPL Fleet Bridge";
const windowsExeName = "OPLFleetBridge.exe";
const windowsArchiveName = "OPL-Fleet-Bridge-Windows-Embedded.zip";
const bundleId = "io.github.gaofeng21cn.opl-fleet-bridge";
const requirement = 'anchor apple generic and identifier "' + bundleId
  + '" and certificate leaf[subject.OU] = "SVVC4TA784" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists';
const exec = promisify(execFile);

function spawnDetachedCommand(command, args, { env } = {}) {
  const child = spawn(command, args, { env, detached: true, stdio: "ignore" });
  child.unref();
  return child;
}

function buildFromSemver(version) {
  const parts = String(version ?? "").trim().split(".");
  if (parts.length < 3 || !parts.slice(0, 3).every(part => /^\d+$/.test(part))) return null;
  const [major, minor, patch] = parts.slice(0, 3).map(Number);
  return BigInt(major) * 1000000n + BigInt(minor) * 10000n + BigInt(patch) * 100n;
}

export function resolveWindowsFleetBridgePaths({ homeDir = os.homedir(), env = process.env } = {}) {
  const localAppData = env.LOCALAPPDATA?.trim() || path.join(homeDir, "AppData", "Local");
  const installDir = env.OPL_FLEET_BRIDGE_INSTALL_DIR?.trim()
    || path.join(localAppData, "Programs", windowsAppDirName);
  const configDir = path.join(localAppData, "OPLFleetBridge");
  const stateDir = env.OPL_FLEET_BRIDGE_STATE_DIR?.trim() || path.join(configDir, "state");
  return {
    localAppData,
    installDir,
    executable: path.join(installDir, windowsExeName),
    configDir,
    modulesFile: env.OPL_FLEET_BRIDGE_MODULES?.trim() || path.join(configDir, "modules.json"),
    stateDir,
    bridgeSlotFile: path.join(stateDir, "slots", "bridge.json")
  };
}

function resolveWindowsPowershell(env = process.env) {
  const systemRoot = env.SystemRoot || env.SYSTEMROOT || "C:\\Windows";
  return path.win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

function normalizedWindowsEnv(env = process.env) {
  const next = { ...env };
  const inheritedPath = next.PATH ?? next.Path ?? next.path ?? "";
  delete next.Path;
  delete next.path;
  if (inheritedPath) next.PATH = inheritedPath;
  return next;
}

function bridgeProcessEnv({ env = process.env, installDir } = {}) {
  return {
    ...normalizedWindowsEnv(env),
    OPL_FLEET_BRIDGE_ROOT: installDir
  };
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error?.code === "EPERM"; }
}

async function readJsonSafe(file) {
  try {
    const raw = await readFile(file, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function isWindowsBridgeSlotAlive(bridgeSlotFile, checkPid = isProcessAlive) {
  const slot = await readJsonSafe(bridgeSlotFile);
  if (slot?.schema !== "opl.fleet.bridge.slot.v1" || slot.slotId !== "bridge"
    || !Number.isInteger(slot.pid) || slot.pid <= 0) {
    return false;
  }
  const age = Date.now() - Date.parse(slot.updatedAt);
  if (!Number.isFinite(age) || Math.abs(age) > 15_000) return false;
  return Boolean(checkPid(slot.pid));
}

async function readWindowsInstalledBuild(installDir) {
  const embedded = await readJsonSafe(path.join(installDir, ".opl-embedded-manifest.json"));
  const product = await readJsonSafe(path.join(installDir, "product-version.json"));
  const versionBuild = buildFromSemver(product?.version);
  if (embedded?.build && /^\d+$/.test(String(embedded.build))) {
    if (embedded.version && product?.version && product.version !== embedded.version && versionBuild !== null) {
      return versionBuild;
    }
    return BigInt(embedded.build);
  }
  if (versionBuild !== null) return versionBuild;
  const manifest = await readJsonSafe(path.join(installDir, "manifest.json"));
  if (manifest?.build && /^\d+$/.test(String(manifest.build))) return BigInt(manifest.build);
  throw new Error("Installed Windows Fleet Bridge build metadata is missing");
}

async function writeAtomicJsonFile(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true }).catch(() => {});
  }
}

export async function readWindowsFleetBridgeStatus({
  homeDir = os.homedir(), env = process.env, checkPid = isProcessAlive
} = {}) {
  const paths = resolveWindowsFleetBridgePaths({ homeDir, env });
  const exeInfo = await fileInfo(paths.executable);
  if (!exeInfo?.isFile()) {
    return { installed: false, running: false, fleetLinkEnabled: false };
  }
  const [modules, running] = await Promise.all([
    readJsonSafe(paths.modulesFile),
    isWindowsBridgeSlotAlive(paths.bridgeSlotFile, checkPid)
  ]);
  // supervise-modules defaults fleet-link to true on Windows until explicitly disabled.
  const fleetLinkEnabled = modules?.["fleet-link"] !== false;
  return { installed: true, running, fleetLinkEnabled };
}

export async function openWindowsFleetBridge({
  homeDir = os.homedir(), env = process.env, showPanel = true, spawnDetached = spawnDetachedCommand
} = {}) {
  const paths = resolveWindowsFleetBridgePaths({ homeDir, env });
  const exeInfo = await fileInfo(paths.executable);
  if (!exeInfo?.isFile()) return { launched: false };
  const args = showPanel ? ["--tab", "link"] : ["--background"];
  await spawnDetached(paths.executable, args, { env: bridgeProcessEnv({ env, installDir: paths.installDir }) });
  return { launched: true };
}

export async function setWindowsFleetBridgeLinkEnabled({
  enabled, homeDir = os.homedir(), env = process.env, checkPid = isProcessAlive, spawnDetached = spawnDetachedCommand
} = {}) {
  if (typeof enabled !== "boolean") throw new Error("enabled must be a boolean");
  const paths = resolveWindowsFleetBridgePaths({ homeDir, env });
  const existing = (await readJsonSafe(paths.modulesFile)) ?? {};
  if (existing["fleet-link"] !== enabled) {
    await writeAtomicJsonFile(paths.modulesFile, { ...existing, "fleet-link": enabled });
  }
  if (enabled) {
    const exeInfo = await fileInfo(paths.executable);
    if (exeInfo?.isFile() && !(await isWindowsBridgeSlotAlive(paths.bridgeSlotFile, checkPid))) {
      await spawnDetached(paths.executable, ["--background"], { env: bridgeProcessEnv({ env, installDir: paths.installDir }) });
    }
  }
  return { ok: true, enabled };
}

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

async function extractWindowsZip(archive, destination, runCommand, powershellExe) {
  const command = [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName System.IO.Compression.FileSystem",
    `[System.IO.Compression.ZipFile]::ExtractToDirectory('${archive.replace(/'/g, "''")}', '${destination.replace(/'/g, "''")}')`
  ].join("; ");
  await runCommand(powershellExe, ["-NoProfile", "-NonInteractive", "-Command", command], { timeout: 90_000 });
}

async function stopWindowsBridgeProcesses(runCommand, powershellExe) {
  const script = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "Get-Process -Name OPLFleetBridge | Stop-Process -Force",
    "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*supervise-modules.mjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }",
    "Start-Sleep -Milliseconds 300"
  ].join("; ");
  await runCommand(powershellExe, ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 20_000 }).catch(() => {});
}

async function replaceWindowsBridgeDir({ staged, target, stopProcesses }) {
  const parent = path.dirname(target);
  const backup = path.join(parent, `.opl-fleet-bridge-prev-${randomUUID()}`);
  let movedExisting = false;
  let keepBackup = false;
  await stopProcesses();
  try {
    if (await fileInfo(target)) {
      await rename(target, backup);
      movedExisting = true;
    }
    try {
      await rename(staged, target);
    } catch (error) {
      if (movedExisting && !(await fileInfo(target))) {
        keepBackup = true;
        await rename(backup, target).catch(() => {});
        keepBackup = false;
      }
      throw error;
    }
  } finally {
    if (movedExisting && !keepBackup) await rm(backup, { recursive: true, force: true }).catch(() => {});
  }
}

async function ensureWindowsBundledFleetBridge({
  resourcesPath, homeDir = os.homedir(), env = process.env,
  runCommand = exec, spawnDetached = spawnDetachedCommand, checkPid = isProcessAlive, userRequested = false
} = {}) {
  const resources = path.join(resourcesPath, "opl-fleet-bridge");
  const paths = resolveWindowsFleetBridgePaths({ homeDir, env });
  const target = paths.installDir;
  const targetExe = paths.executable;
  const cleanEnv = normalizedWindowsEnv(env);
  const powershellExe = resolveWindowsPowershell(cleanEnv);
  const stateDir = officialProfileStateDirectory({ homeDir, env: cleanEnv, platform: "win32" });
  const receipt = path.join(stateDir, "fleet-bridge-bootstrap-receipt.json");
  const psRun = (command, args) => runCommand(command, args, { env: cleanEnv, timeout: 90_000, windowsHide: true });

  let stage;
  let pendingReceipt;
  try {
    const manifestPath = path.join(resources, "manifest.json");
    if (!(await fileInfo(manifestPath))) return { status: "skipped" };
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    if (manifest?.schema !== "opl_fleet_bridge_embedded_bundle.v1") throw new Error("Invalid Fleet Bridge manifest");
    if (manifest.platform && manifest.platform !== "win32") throw new Error("Fleet Bridge manifest platform mismatch");
    const incoming = buildNumber(manifest.build);
    const installed = Boolean(await fileInfo(targetExe));
    if (!installed && !userRequested && await fileInfo(receipt)) return { status: "opted_out" };
    if (installed && await readWindowsInstalledBuild(target) >= incoming) return { status: "current" };

    const declaredArchive = typeof manifest.archive_name === "string" && manifest.archive_name.trim()
      ? manifest.archive_name.trim()
      : windowsArchiveName;
    if (declaredArchive.includes("/") || declaredArchive.includes("\\")) throw new Error("Invalid Fleet Bridge archive name");
    const archive = path.join(resources, declaredArchive);
    const archiveInfo = await fileInfo(archive);
    if (!archiveInfo) return { status: "skipped" };
    const size = manifest.archive?.size_bytes ?? manifest.archive_size_bytes ?? manifest.size_bytes;
    const sha256 = manifest.archive?.sha256 ?? manifest.archive_sha256 ?? manifest.sha256;
    if (!archiveInfo.isFile() || !Number.isSafeInteger(size) || size <= 0 || archiveInfo.size !== size
      || !/^(?:sha256:)?[a-f0-9]{64}$/i.test(sha256 ?? "")
      || await digest(archive) !== sha256.replace(/^sha256:/i, "").toLowerCase()) {
      throw new Error("Fleet Bridge archive integrity check failed");
    }

    const wasRunning = installed && await isWindowsBridgeSlotAlive(paths.bridgeSlotFile, checkPid);
    await mkdir(path.dirname(target), { recursive: true });
    stage = await mkdtemp(path.join(path.dirname(target), ".opl-fleet-bridge-stage-"));
    await extractWindowsZip(archive, stage, psRun, powershellExe);
    if (!(await fileInfo(path.join(stage, windowsExeName)))?.isFile()
      || !(await fileInfo(path.join(stage, "scripts", "supervise-modules.mjs")))?.isFile()) {
      throw new Error("Extracted Windows Fleet Bridge payload is incomplete");
    }
    await writeFile(path.join(stage, ".opl-embedded-manifest.json"), JSON.stringify({
      build: String(incoming),
      version: manifest.version ?? null,
      sha256: sha256.replace(/^sha256:/i, "").toLowerCase()
    }) + "\n");

    const current = Boolean(await fileInfo(targetExe));
    if (!current && (installed || (!userRequested && await fileInfo(receipt)))) return { status: "opted_out" };
    if (current && await readWindowsInstalledBuild(target) >= incoming) return { status: "current" };

    await replaceWindowsBridgeDir({
      staged: stage,
      target,
      stopProcesses: () => current ? stopWindowsBridgeProcesses(psRun, powershellExe) : Promise.resolve()
    });
    const installedBuild = await readWindowsInstalledBuild(target);
    if (installedBuild < incoming) throw new Error("Fleet Bridge installation did not reach the bundled build");
    await mkdir(stateDir, { recursive: true });
    pendingReceipt = receipt + "." + randomUUID();
    await writeFile(pendingReceipt, JSON.stringify({ build: String(installedBuild), installedAt: new Date().toISOString() }) + "\n", {
      flag: "wx"
    });
    await rename(pendingReceipt, receipt);
    if (!current || wasRunning) {
      await spawnDetached(targetExe, ["--background"], { env: bridgeProcessEnv({ env, installDir: target }) });
    }
    return { status: current ? "upgraded" : "installed" };
  } catch (error) {
    return { status: "failed", reason: error.code === undefined ? error.message : String(error.code) };
  } finally {
    if (pendingReceipt) await rm(pendingReceipt, { force: true }).catch(() => {});
    if (stage) await rm(stage, { recursive: true, force: true }).catch(() => {});
  }
}

const DEFAULT_FLEET_BRIDGE_MIRROR_ORIGIN = "https://dl.medopl.com";
const DEFAULT_WINDOWS_BRIDGE_MANIFEST_URLS = (mirrorOrigin = DEFAULT_FLEET_BRIDGE_MIRROR_ORIGIN) => {
  const cleanMirror = typeof mirrorOrigin === "string" ? mirrorOrigin.trim().replace(/\/+$/, "") : "";
  return [
    ...(cleanMirror && /^https:\/\//i.test(cleanMirror)
      ? [`${cleanMirror}/fleet-bridge-releases/latest/OPL-Fleet-Bridge-Windows-Embedded.manifest.json`]
      : []),
    "https://github.com/gaofeng21cn/opl-fleet-bridge/releases/latest/download/OPL-Fleet-Bridge-Windows-Embedded.manifest.json"
  ];
};

function resolveFleetBridgeAssetUrls(manifestUrl, archiveName) {
  const safeName = encodeURIComponent(archiveName);
  const resolved = [new URL(safeName, manifestUrl).href];
  const ghFallback = `https://github.com/gaofeng21cn/opl-fleet-bridge/releases/latest/download/${safeName}`;
  if (!resolved.includes(ghFallback)) resolved.push(ghFallback);
  return resolved;
}

export async function checkAndUpgradeWindowsFleetBridge({
  homeDir = os.homedir(),
  env = process.env,
  mirrorOrigin = env?.OPL_MIRROR_BASE_URL || DEFAULT_FLEET_BRIDGE_MIRROR_ORIGIN,
  fetchImpl = fetch,
  runCommand = exec,
  spawnDetached = spawnDetachedCommand,
  checkPid = isProcessAlive
} = {}) {
  const paths = resolveWindowsFleetBridgePaths({ homeDir, env });
  const target = paths.installDir;
  const targetExe = paths.executable;
  const installedInfo = await fileInfo(targetExe);
  if (!installedInfo?.isFile()) {
    return { status: "skipped", reason: "not_installed" };
  }

  const cleanEnv = normalizedWindowsEnv(env);
  const powershellExe = resolveWindowsPowershell(cleanEnv);
  const stateDir = officialProfileStateDirectory({ homeDir, env: cleanEnv, platform: "win32" });
  const receipt = path.join(stateDir, "fleet-bridge-bootstrap-receipt.json");
  const psRun = (command, args) => runCommand(command, args, { env: cleanEnv, timeout: 90_000, windowsHide: true });

  let stage;
  let downloadDir;
  let pendingReceipt;
  try {
    let manifest;
    let winningManifestUrl;
    for (const url of DEFAULT_WINDOWS_BRIDGE_MANIFEST_URLS(mirrorOrigin)) {
      try {
        const res = await fetchImpl(url, { signal: AbortSignal.timeout(20_000) });
        if (!res.ok) continue;
        const candidate = await res.json();
        if (candidate?.schema === "opl_fleet_bridge_embedded_bundle.v1" && candidate?.platform === "win32") {
          manifest = candidate;
          winningManifestUrl = url;
          break;
        }
      } catch {
        // Fail open cleanly across mirrors/fallbacks.
      }
    }
    if (!manifest || !winningManifestUrl) {
      return { status: "skipped", reason: "manifest_unavailable" };
    }

    const incoming = buildNumber(manifest.build);
    if (await readWindowsInstalledBuild(target) >= incoming) {
      return { status: "current" };
    }
    const declaredArchive = typeof manifest.archive_name === "string" && manifest.archive_name.trim()
      ? manifest.archive_name.trim()
      : windowsArchiveName;
    if (declaredArchive.includes("/") || declaredArchive.includes("\\")) {
      throw new Error("Invalid remote Fleet Bridge archive name");
    }
    const size = manifest.archive?.size_bytes ?? manifest.archive_size_bytes ?? manifest.size_bytes;
    const rawSha = manifest.archive?.sha256 ?? manifest.archive_sha256 ?? manifest.sha256;
    if (!Number.isSafeInteger(size) || size <= 0 || !/^(?:sha256:)?[a-f0-9]{64}$/i.test(rawSha ?? "")) {
      throw new Error("Invalid remote Fleet Bridge archive metadata");
    }
    const expectedSha = rawSha.replace(/^sha256:/i, "").toLowerCase();

    downloadDir = await mkdtemp(path.join(os.tmpdir(), "opl-fleet-bridge-ota-"));
    const archivePath = path.join(downloadDir, declaredArchive);
    let downloaded = false;
    for (const assetUrl of resolveFleetBridgeAssetUrls(winningManifestUrl, declaredArchive)) {
      try {
        const res = await fetchImpl(assetUrl, { signal: AbortSignal.timeout(120_000) });
        if (!res.ok) continue;
        const bytes = Buffer.from(await res.arrayBuffer());
        if (bytes.length !== size) continue;
        const actualSha = createHash("sha256").update(bytes).digest("hex");
        if (actualSha !== expectedSha) continue;
        await writeFile(archivePath, bytes);
        downloaded = true;
        break;
      } catch {
        await rm(archivePath, { force: true }).catch(() => {});
      }
    }
    if (!downloaded) {
      return { status: "failed", reason: "download_or_digest_mismatch" };
    }

    const wasRunning = await isWindowsBridgeSlotAlive(paths.bridgeSlotFile, checkPid);
    await mkdir(path.dirname(target), { recursive: true });
    stage = await mkdtemp(path.join(path.dirname(target), ".opl-fleet-bridge-ota-stage-"));
    await extractWindowsZip(archivePath, stage, psRun, powershellExe);
    if (!(await fileInfo(path.join(stage, windowsExeName)))?.isFile()
      || !(await fileInfo(path.join(stage, "scripts", "supervise-modules.mjs")))?.isFile()) {
      throw new Error("Downloaded Windows Fleet Bridge payload is incomplete");
    }
    await writeFile(path.join(stage, ".opl-embedded-manifest.json"), JSON.stringify({
      build: String(incoming),
      version: manifest.version ?? null,
      sha256: expectedSha
    }) + "\n");

    if (!(await fileInfo(targetExe))?.isFile()) return { status: "opted_out" };
    if (await readWindowsInstalledBuild(target) >= incoming) return { status: "current" };

    await replaceWindowsBridgeDir({
      staged: stage,
      target,
      stopProcesses: () => stopWindowsBridgeProcesses(psRun, powershellExe)
    });
    const installedBuild = await readWindowsInstalledBuild(target);
    if (installedBuild < incoming) throw new Error("Fleet Bridge OTA installation did not reach remote build");
    await mkdir(stateDir, { recursive: true });
    pendingReceipt = `${receipt}.${randomUUID()}`;
    await writeFile(pendingReceipt, JSON.stringify({ build: String(installedBuild), installedAt: new Date().toISOString() }) + "\n", {
      flag: "wx"
    });
    await rename(pendingReceipt, receipt);
    if (wasRunning) {
      await spawnDetached(targetExe, ["--background"], { env: bridgeProcessEnv({ env, installDir: target }) });
    }
    return { status: "upgraded", build: String(installedBuild) };
  } catch (error) {
    return { status: "failed", reason: error.code === undefined ? error.message : String(error.code) };
  } finally {
    if (pendingReceipt) await rm(pendingReceipt, { force: true }).catch(() => {});
    if (stage) await rm(stage, { recursive: true, force: true }).catch(() => {});
    if (downloadDir) await rm(downloadDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function ensureBundledFleetBridge({
  isPackaged, resourcesPath, homeDir = os.homedir(), env = process.env, platform = process.platform,
  applicationsDir = "/Applications", runCommand = exec, spawnDetached = spawnDetachedCommand,
  checkPid = isProcessAlive, userRequested = false
} = {}) {
  if (!isPackaged || !resourcesPath) return { status: "skipped" };
  if (platform === "win32") {
    return ensureWindowsBundledFleetBridge({
      resourcesPath, homeDir, env, runCommand, spawnDetached, checkPid, userRequested
    });
  }
  if (platform !== "darwin") return { status: "skipped" };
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
