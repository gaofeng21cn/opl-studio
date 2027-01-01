import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID, verify as cryptoVerify } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdtemp, readFile, mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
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

export function parseSemver(version) {
  const raw = String(version ?? "").trim().replace(/^v/i, "");
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(raw);
  if (!match) return null;
  const major = BigInt(match[1]);
  const minor = BigInt(match[2]);
  const patch = BigInt(match[3]);
  const prerelease = match[4] ? match[4].split(".") : [];
  return { major, minor, patch, prerelease };
}

export function compareSemver(a, b) {
  const pa = typeof a === "string" ? parseSemver(a) : a;
  const pb = typeof b === "string" ? parseSemver(b) : b;
  if (!pa || !pb) return null;
  for (const key of ["major", "minor", "patch"]) {
    if (pa[key] !== pb[key]) return pa[key] > pb[key] ? 1 : -1;
  }
  const preA = pa.prerelease ?? [];
  const preB = pb.prerelease ?? [];
  if (preA.length === 0 && preB.length === 0) return 0;
  if (preA.length === 0) return 1;
  if (preB.length === 0) return -1;
  const len = Math.max(preA.length, preB.length);
  for (let i = 0; i < len; i += 1) {
    if (i >= preA.length) return -1;
    if (i >= preB.length) return 1;
    const sa = preA[i];
    const sb = preB[i];
    if (sa === sb) continue;
    const na = /^\d+$/.test(sa);
    const nb = /^\d+$/.test(sb);
    if (na && nb) return BigInt(sa) > BigInt(sb) ? 1 : -1;
    if (na !== nb) return na ? -1 : 1;
    return sa > sb ? 1 : -1;
  }
  return 0;
}

export function buildFromSemver(version) {
  const parsed = parseSemver(version);
  if (!parsed) return null;
  // Reject values that would collide via base-100 carry or prerelease suffix stripping.
  if (parsed.minor >= 100n || parsed.patch >= 100n || parsed.prerelease.length > 0) return null;
  return parsed.major * 1000000n + parsed.minor * 10000n + parsed.patch * 100n;
}

function canonicalWindowsManifestSignaturePayload(manifest) {
  const archiveSha = String(manifest.archive?.sha256 ?? manifest.archive_sha256 ?? manifest.sha256 ?? "")
    .replace(/^sha256:/i, "")
    .toLowerCase();
  const archiveSize = String(manifest.archive?.size_bytes ?? manifest.archive_size_bytes ?? manifest.size_bytes ?? "");
  return Buffer.from(
    JSON.stringify({
      schema: manifest.schema ?? "",
      platform: manifest.platform ?? "",
      arch: manifest.arch ?? "",
      version: manifest.version ?? "",
      build: String(manifest.build ?? ""),
      archive_name: manifest.archive_name ?? windowsArchiveName,
      size_bytes: archiveSize,
      sha256: archiveSha
    }),
    "utf8"
  );
}

function verifyWindowsManifestSignature(manifest, { publicKeyPem, requireSignature = false } = {}) {
  const rawSig = typeof manifest?.signature === "string" ? manifest.signature.trim() : "";
  if (!publicKeyPem) {
    return !requireSignature;
  }
  if (!rawSig) return false;
  try {
    const payload = canonicalWindowsManifestSignaturePayload(manifest);
    const sigBuf = Buffer.from(rawSig, "base64");
    if (sigBuf.length === 0) return false;
    return cryptoVerify(null, payload, publicKeyPem, sigBuf);
  } catch {
    return false;
  }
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
  checkPid = isProcessAlive,
  windowsPublicKeyPem,
  requireSignature = false,
  verifyWindowsSignature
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
    const effectivePubKey = windowsPublicKeyPem ?? env.OPL_FLEET_BRIDGE_WINDOWS_PUBKEY?.trim() ?? "";
    const enforceSignature = requireSignature === true || Boolean(effectivePubKey);
    if (!verifyWindowsManifestSignature(manifest, { publicKeyPem: effectivePubKey, requireSignature: enforceSignature })) {
      return { status: "failed", reason: "signature_invalid" };
    }
    if (typeof verifyWindowsSignature === "function") {
      const ok = await verifyWindowsSignature(manifest);
      if (!ok) return { status: "failed", reason: "signature_invalid" };
    }
    const installedProduct = await readJsonSafe(path.join(target, "product-version.json"));
    const currentInstalledBuild = await readWindowsInstalledBuild(target);
    const semverCmp = manifest.version && installedProduct?.version
      ? compareSemver(installedProduct.version, manifest.version)
      : null;
    if (currentInstalledBuild !== null && currentInstalledBuild >= incoming && (semverCmp === null || semverCmp >= 0)) {
      return { status: "current" };
    }
    if (currentInstalledBuild === null && semverCmp !== null && semverCmp >= 0) {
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

function systemdEscapeArg(value) {
  const text = String(value ?? "");
  if (!text || /[\0\r\n]/.test(text)) throw new Error("Invalid systemd service argument");
  return `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%")}"`;
}

function systemdEscapePath(value) {
  const text = String(value ?? "");
  if (!text || /[\0\r\n]/.test(text) || !path.posix.isAbsolute(text)) {
    throw new Error("Invalid systemd WorkingDirectory path");
  }
  return text
    .replaceAll("\\", "\\x5c")
    .replaceAll(" ", "\\x20")
    .replaceAll("\t", "\\x09")
    .replaceAll('"', "\\x22")
    .replaceAll("'", "\\x27")
    .replaceAll("%", "%%");
}

export function resolveLinuxLinkHostPaths({ homeDir = os.homedir(), env = process.env } = {}) {
  const xdgConfig = env?.XDG_CONFIG_HOME?.trim() || path.posix.join(homeDir, ".config");
  const xdgData = env?.XDG_DATA_HOME?.trim() || path.posix.join(homeDir, ".local", "share");
  const systemdUserDir = path.posix.join(xdgConfig, "systemd", "user");
  const unitFile = path.posix.join(systemdUserDir, "opl-link-host.service");
  const dataDir = env?.OPL_LINK_HOST_DATA_DIR?.trim() || path.posix.join(homeDir, ".opl-link-host");
  const stateDir = officialProfileStateDirectory({ homeDir, env, platform: "linux" });
  const receiptFile = path.posix.join(stateDir, "linux-link-host-bootstrap-receipt.json");
  return { xdgConfig, xdgData, systemdUserDir, unitFile, dataDir, stateDir, receiptFile };
}

async function isExecutableFileFollowSymlink(candidate) {
  if (typeof candidate !== "string" || !candidate.trim()) return false;
  try {
    const info = await stat(candidate);
    return info.isFile() && (info.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

async function findLinuxLinkHostCli({ homeDir, env }) {
  const paths = resolveLinuxLinkHostPaths({ homeDir, env });
  const pathEntries = typeof env?.PATH === "string" && env.PATH.trim()
    ? env.PATH.split(":").map(entry => entry.trim()).filter(Boolean)
    : [];
  const candidates = [
    env?.OPL_LINK_HOST_BIN?.trim(),
    path.posix.join(homeDir, ".local", "bin", "opl-link-host"),
    path.posix.join(homeDir, ".npm-global", "bin", "opl-link-host"),
    path.posix.join(paths.xdgData, "opl", "runtime", "current", "bin", "opl-link-host"),
    path.posix.join(paths.xdgData, "opl-studio", "runtime", "current", "bin", "opl-link-host"),
    ...pathEntries.map(dir => path.posix.join(dir, "opl-link-host"))
  ];
  const seen = new Set();
  for (const candidate of candidates) {
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    if (await isExecutableFileFollowSymlink(candidate)) return candidate;
  }
  return null;
}

function renderLinuxLinkHostUnit({ cliPath, dataDir, homeDir, env }) {
  const oplBin = env?.OPL_LINK_OPL_BIN?.trim() || env?.OPL_APP_OPL_BIN?.trim() || "";
  const stateDir = env?.OPL_STATE_DIR?.trim() || "";
  const servicePath = env?.PATH?.trim() || "/usr/local/bin:/usr/bin:/bin";
  const envEntries = [
    ["HOME", homeDir],
    ["OPL_LINK_HOST_DATA_DIR", dataDir],
    ["PATH", servicePath],
    ...(oplBin ? [["OPL_LINK_OPL_BIN", oplBin]] : []),
    ...(stateDir ? [["OPL_STATE_DIR", stateDir]] : [])
  ].filter(([, val]) => typeof val === "string" && val.length > 0 && !/[\0\r\n]/.test(val));

  return [
    "[Unit]",
    "Description=One Person Lab Link Host (Persistent Remote Companion)",
    "After=network-online.target",
    "Wants=network-online.target",
    "",
    "[Service]",
    "Type=simple",
    `WorkingDirectory=${systemdEscapePath(homeDir)}`,
    `ExecStart=${systemdEscapeArg(cliPath)} "start" "--data-dir" ${systemdEscapeArg(dataDir)}`,
    ...envEntries.map(([k, v]) => `Environment=${systemdEscapeArg(`${k}=${v}`)}`),
    "Restart=on-failure",
    "RestartSec=3",
    "",
    "[Install]",
    "WantedBy=default.target",
    ""
  ].join("\n");
}

export async function ensureLinuxLinkHostService({
  homeDir = os.homedir(),
  env = process.env,
  runCommand = exec,
  userRequested = false
} = {}) {
  const cliPath = await findLinuxLinkHostCli({ homeDir, env });
  if (!cliPath) return { status: "skipped" };

  const paths = resolveLinuxLinkHostPaths({ homeDir, env });
  const unitInfo = await fileInfo(paths.unitFile);
  const unitExisted = Boolean(unitInfo);
  if (!unitExisted && !userRequested && await fileInfo(paths.receiptFile)) {
    return { status: "opted_out" };
  }

  let tempUnit;
  let pendingReceipt;
  try {
    const desiredUnit = renderLinuxLinkHostUnit({
      cliPath,
      dataDir: paths.dataDir,
      homeDir,
      env
    });
    if (unitExisted) {
      const existingContent = await readFile(paths.unitFile, "utf8").catch(() => "");
      if (existingContent === desiredUnit) {
        return { status: "current" };
      }
    }

    await mkdir(paths.systemdUserDir, { recursive: true, mode: 0o755 });
    await mkdir(paths.dataDir, { recursive: true, mode: 0o700 });
    tempUnit = `${paths.unitFile}.${randomUUID()}.tmp`;
    await writeFile(tempUnit, desiredUnit, { encoding: "utf8", mode: 0o644, flag: "wx" });
    await rename(tempUnit, paths.unitFile);
    tempUnit = null;

    const runSystemctl = (args) => runCommand("systemctl", ["--user", ...args], {
      env: { ...env, HOME: homeDir },
      timeout: 30_000
    });
    await runSystemctl(["daemon-reload"]);
    await runSystemctl(["enable", "--now", "opl-link-host.service"]);

    await mkdir(paths.stateDir, { recursive: true, mode: 0o700 });
    pendingReceipt = `${paths.receiptFile}.${randomUUID()}.tmp`;
    await writeFile(
      pendingReceipt,
      `${JSON.stringify({
        schema: "opl_linux_link_host_bootstrap_receipt.v1",
        serviceId: "opl-link-host.service",
        cliPath,
        installedAt: new Date().toISOString()
      }, null, 2)}\n`,
      { encoding: "utf8", mode: 0o600, flag: "wx" }
    );
    await rename(pendingReceipt, paths.receiptFile);
    pendingReceipt = null;
    return { status: unitExisted ? "upgraded" : "installed" };
  } catch (error) {
    if (!unitExisted) {
      await rm(paths.unitFile, { force: true }).catch(() => {});
    }
    return { status: "failed", reason: error.code === undefined ? error.message : String(error.code) };
  } finally {
    if (tempUnit) await rm(tempUnit, { force: true }).catch(() => {});
    if (pendingReceipt) await rm(pendingReceipt, { force: true }).catch(() => {});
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
  if (platform === "linux") {
    return ensureLinuxLinkHostService({
      homeDir, env, runCommand, userRequested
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
