import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { createServer } from "node:http";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { readPlistKey } from "./plist.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const defaultProductName = "One Person Lab Preview";
export const SQUIRREL_REPLACEMENT_TIMEOUT_MS = 180_000;
const fakeAppServer = path.join(repositoryRoot, "src", "host", "fixtures", "fake-app-server.mjs");
const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

export function nextPatchVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  invariant(match, `local updater qualification requires a numeric semver package version, observed ${version}`);
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
}

async function run(executable, args, label) {
  const child = spawn(executable, args, {
    cwd: repositoryRoot,
    env: process.env,
    stdio: ["ignore", "inherit", "inherit"]
  });
  const exitCode = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve(signal ? `signal ${signal}` : code));
  });
  invariant(exitCode === 0, `${label} failed with ${exitCode}`);
}

export function updaterFixtureBuildArgs({ output, version, bundleIdentifier, zip, builderConfig = 'electron-builder.yml', architecture = process.arch }) {
  invariant(architecture === "arm64" || architecture === "x64", `unsupported macOS architecture ${architecture}`);
  const args = [
    ...(zip ? ["--mac", "zip"] : ["--dir", "--mac"]),
    `--${architecture}`,
    "--publish",
    "never",
    "--config",
    path.join(repositoryRoot, builderConfig),
    `--config.directories.output=${output}`,
    `--config.extraMetadata.version=${version}`,
    `--config.appId=${bundleIdentifier}`,
    // These targets are temporary updater fixtures, served only on loopback.
    // Keep Developer ID signing; public DMG/ZIP compression and notarization
    // remain owned by the real release builder and exact artifact finalizer.
    '--config.compression=store',
    '--config.mac.notarize=false'
  ];
  return args;
}

async function buildApp(options) {
  const builder = path.join(repositoryRoot, 'node_modules', '.bin', 'electron-builder');
  const args = updaterFixtureBuildArgs(options);
  const { zip } = options;
  await run(builder, args, `${zip ? "updater ZIP" : "directory App"} build`);
}

function resolveSigningIdentityFromBaseApp(baseAppPath, explicitIdentity) {
  if (explicitIdentity) return explicitIdentity;
  const info = spawnSync("/usr/bin/codesign", ["-dvvv", baseAppPath], { encoding: "utf8" });
  const text = `${info.stdout ?? ""}\n${info.stderr ?? ""}`;
  const authority = text.match(/^Authority=(Developer ID Application: .+)$/m)?.[1]?.trim();
  if (!authority) return null;
  const identities = spawnSync("/usr/bin/security", ["find-identity", "-v", "-p", "codesigning"], { encoding: "utf8" });
  if (identities.status !== 0 || !(identities.stdout ?? "").includes(`"${authority}"`)) {
    return null;
  }
  return authority;
}

function computeAsarFileIntegrity(bytes, blockSize = 4 * 1024 * 1024) {
  const effectiveBlockSize = Number.isInteger(blockSize) && blockSize > 0 ? blockSize : 4 * 1024 * 1024;
  const hash = createHash("sha256").update(bytes).digest("hex");
  const blocks = [];
  for (let offset = 0; offset < bytes.length; offset += effectiveBlockSize) {
    blocks.push(createHash("sha256").update(bytes.subarray(offset, offset + effectiveBlockSize)).digest("hex"));
  }
  if (blocks.length === 0) blocks.push(hash);
  return { algorithm: "SHA256", hash, blockSize: effectiveBlockSize, blocks };
}

/**
 * Updates `package.json` inside `Contents/Resources/app.asar` (or `app.asar.unpacked`)
 * plus its ASAR integrity digest in `Contents/Info.plist` so `app.getVersion()`
 * reflects the bumped bundle version in cloned successor fixtures.
 */
async function bumpStagedAppAsarPackageVersion(stagedApp, version) {
  const appAsarPath = path.join(stagedApp, "Contents", "Resources", "app.asar");
  let raw;
  try {
    raw = await readFile(appAsarPath);
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
  invariant(raw.length >= 16, "Invalid app.asar archive: truncated header");
  const headerSize = raw.readUInt32LE(4);
  invariant(headerSize >= 8 && 8 + headerSize <= raw.length, "Invalid app.asar archive: bad header size");
  const headerBuf = raw.subarray(8, 8 + headerSize);
  const headerStrLen = headerBuf.readUInt32LE(4);
  invariant(8 + headerStrLen <= headerBuf.length, "Invalid app.asar archive: bad header string length");
  const header = JSON.parse(headerBuf.subarray(8, 8 + headerStrLen).toString("utf8"));
  const bodyBuf = raw.subarray(8 + headerSize);
  const pkgEntry = header?.files?.["package.json"];
  if (!pkgEntry || typeof pkgEntry !== "object") return;

  const unpackedPkgPath = path.join(stagedApp, "Contents", "Resources", "app.asar.unpacked", "package.json");
  const isUnpacked = pkgEntry.unpacked === true;
  let pkgBytes;
  if (isUnpacked) {
    pkgBytes = await readFile(unpackedPkgPath);
  } else {
    const start = Number(pkgEntry.offset);
    const size = Number(pkgEntry.size);
    invariant(Number.isFinite(start) && Number.isFinite(size) && start >= 0 && start + size <= bodyBuf.length, "Invalid packed package.json slice in app.asar");
    pkgBytes = bodyBuf.subarray(start, start + size);
  }

  const pkgJson = JSON.parse(pkgBytes.toString("utf8"));
  pkgJson.version = version;
  const newPkgBuf = Buffer.from(`${JSON.stringify(pkgJson, null, 2)}\n`, "utf8");
  pkgEntry.size = newPkgBuf.length;
  if (pkgEntry.integrity && typeof pkgEntry.integrity === "object") {
    pkgEntry.integrity = computeAsarFileIntegrity(newPkgBuf, pkgEntry.integrity.blockSize);
  }

  let extraBody = Buffer.alloc(0);
  if (isUnpacked) {
    await writeFile(unpackedPkgPath, newPkgBuf);
  } else {
    pkgEntry.offset = String(bodyBuf.length);
    extraBody = newPkgBuf;
  }

  const newHeaderStr = JSON.stringify(header);
  const strBytes = Buffer.from(newHeaderStr, "utf8");
  const paddedStrLen = Math.ceil(strBytes.length / 4) * 4;
  const headerPayloadLen = 4 + paddedStrLen;
  const newHeaderBuf = Buffer.alloc(4 + headerPayloadLen);
  newHeaderBuf.writeUInt32LE(headerPayloadLen, 0);
  newHeaderBuf.writeUInt32LE(strBytes.length, 4);
  strBytes.copy(newHeaderBuf, 8);

  const newSizeBuf = Buffer.alloc(8);
  newSizeBuf.writeUInt32LE(4, 0);
  newSizeBuf.writeUInt32LE(newHeaderBuf.length, 4);

  await writeFile(appAsarPath, Buffer.concat([newSizeBuf, newHeaderBuf, bodyBuf, extraBody]));

  const infoPlist = path.join(stagedApp, "Contents", "Info.plist");
  const checkAsarIntegrity = spawnSync(
    "/usr/libexec/PlistBuddy",
    ["-c", "Print :ElectronAsarIntegrity:Resources/app.asar:hash", infoPlist],
    { encoding: "utf8" }
  );
  if (checkAsarIntegrity.status === 0) {
    const newHeaderSha = createHash("sha256").update(newHeaderStr, "utf8").digest("hex");
    const updateAsarIntegrity = spawnSync(
      "/usr/libexec/PlistBuddy",
      ["-c", `Set :ElectronAsarIntegrity:Resources/app.asar:hash ${newHeaderSha}`, infoPlist],
      { encoding: "utf8" }
    );
    invariant(
      updateAsarIntegrity.status === 0,
      `PlistBuddy failed updating ElectronAsarIntegrity: ${(updateAsarIntegrity.stderr || updateAsarIntegrity.stdout).trim()}`
    );
  }
}

async function cloneDirectoryFast(src, dst) {
  let cloneResult = spawnSync("/bin/cp", ["-c", "-R", src, dst], { encoding: "utf8" });
  if (cloneResult.status !== 0) {
    await rm(dst, { recursive: true, force: true });
    cloneResult = spawnSync("/bin/cp", ["-R", src, dst], { encoding: "utf8" });
  }
  invariant(cloneResult.status === 0, `clone bundle failed: ${(cloneResult.stderr || cloneResult.stdout).trim()}`);
}

async function sha512File(filePath) {
  const hash = createHash("sha512");
  let size = 0;
  await new Promise((resolve, reject) => {
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => {
      size += chunk.length;
      hash.update(chunk);
    });
    stream.once("error", reject);
    stream.once("end", resolve);
  });
  return {
    sha512: hash.digest("base64"),
    size
  };
}

/**
 * Clones an already-signed macOS App bundle, bumps its bundle version, re-signs only the outer
 * wrapper bundle (preserving all inner framework/helper signatures), and writes a store-mode ZIP
 * plus latest-mac.yml for loopback Squirrel.Mac update qualification without running electron-builder.
 */
export async function buildSignedSuccessorFixtureFromBaseApp({
  baseAppPath,
  output,
  version,
  productName = defaultProductName,
  architecture = process.arch,
  signingIdentity,
}) {
  invariant(architecture === "arm64" || architecture === "x64", `unsupported macOS architecture ${architecture}`);
  const identity = resolveSigningIdentityFromBaseApp(baseAppPath, signingIdentity);
  if (!identity) {
    return { built: false, reason: "signing_identity_unavailable" };
  }

  const stagingDir = await mkdtemp(path.join(os.tmpdir(), "opl-updater-successor-clone-"));
  try {
    const appBundleName = `${productName}.app`;
    const stagedApp = path.join(stagingDir, appBundleName);
    await cloneDirectoryFast(baseAppPath, stagedApp);

    const infoPlist = path.join(stagedApp, "Contents", "Info.plist");
    for (const key of ["CFBundleShortVersionString", "CFBundleVersion"]) {
      const plistRes = spawnSync("/usr/bin/plutil", ["-replace", key, "-string", version, infoPlist], { encoding: "utf8" });
      invariant(plistRes.status === 0, `plutil failed updating ${key}: ${(plistRes.stderr || plistRes.stdout).trim()}`);
    }
    await bumpStagedAppAsarPackageVersion(stagedApp, version);

    const entResult = spawnSync("/usr/bin/codesign", ["-d", "--entitlements", ":-", "--xml", baseAppPath], { encoding: "utf8" });
    const entRaw = entResult.stdout ?? "";
    const xmlStart = entRaw.indexOf("<?xml");
    let entitlementsPath = null;
    if (entResult.status === 0 && xmlStart >= 0) {
      entitlementsPath = path.join(stagingDir, "entitlements.plist");
      await writeFile(entitlementsPath, entRaw.slice(xmlStart), "utf8");
    }

    const codesignArgs = ["--force", "--sign", identity, "--timestamp=none"];
    if (identity !== "-") codesignArgs.push("--options", "runtime");
    if (entitlementsPath) codesignArgs.push("--entitlements", entitlementsPath);
    codesignArgs.push(stagedApp);
    const signRes = spawnSync("/usr/bin/codesign", codesignArgs, { encoding: "utf8" });
    invariant(signRes.status === 0, `outer bundle resign failed: ${(signRes.stderr || signRes.stdout).trim()}`);

    // Outer seal covers Info.plist and CodeResources; inner frameworks/helpers keep base signatures
    // already deep-verified by macos-distribution.mjs.
    const verifyRes = spawnSync("/usr/bin/codesign", ["--verify", "--strict", stagedApp], { encoding: "utf8" });
    invariant(verifyRes.status === 0, `resigned successor verification failed: ${(verifyRes.stderr || verifyRes.stdout).trim()}`);

    await mkdir(output, { recursive: true });
    const zipPrefix = productName === "One Person Lab" ? "One-Person-Lab" : "one-person-lab-preview";
    const zipName = `${zipPrefix}-${version}-mac-${architecture}.zip`;
    const zipPath = path.join(output, zipName);
    const zipRes = spawnSync("/usr/bin/zip", ["-rq0y", zipPath, appBundleName], { cwd: stagingDir, encoding: "utf8" });
    invariant(zipRes.status === 0, `zip store-mode successor failed: ${(zipRes.stderr || zipRes.stdout).trim()}`);

    const { sha512, size } = await sha512File(zipPath);
    const metadataPath = path.join(output, "latest-mac.yml");
    await writeFile(
      metadataPath,
      [
        `version: ${version}`,
        "files:",
        `  - url: ${zipName}`,
        `    sha512: ${sha512}`,
        `    size: ${size}`,
        `path: ${zipName}`,
        `sha512: ${sha512}`,
        `releaseDate: '${new Date().toISOString()}'`,
        "",
      ].join("\n"),
      "utf8",
    );
    return { built: true, zipPath, metadataPath, method: "cloned_base_app_outer_resign" };
  } finally {
    await rm(stagingDir, { recursive: true, force: true });
  }
}

function plistValue(plistPath, key, { allowFailure = false } = {}) {
  return readPlistKey(plistPath, key, { allowFailure });
}

async function waitFor(predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await delay(250);
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function createFeedServer(root) {
  const requests = [];
  const server = createServer(async (request, response) => {
    try {
      invariant(request.method === "GET" || request.method === "HEAD", "unsupported feed request method");
      const requestUrl = new URL(request.url, "http://127.0.0.1");
      requests.push({ method: request.method, pathname: requestUrl.pathname });
      const name = decodeURIComponent(requestUrl.pathname.slice(1));
      invariant(name && name === path.basename(name) && !name.includes(".."), "invalid feed artifact path");
      const file = path.join(root, name);
      const info = await stat(file);
      const contentType = name.endsWith(".yml") ? "text/yaml; charset=utf-8" : "application/octet-stream";
      response.writeHead(200, {
        "content-type": contentType,
        "content-length": info.size,
        "cache-control": "no-store"
      });
      if (request.method === "HEAD") {
        response.end();
        return;
      }
      await new Promise((resolve, reject) => {
        const stream = createReadStream(file);
        stream.once("error", reject);
        response.once("error", reject);
        response.once("finish", resolve);
        stream.pipe(response);
      });
    } catch (error) {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end(error?.message ?? String(error));
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  invariant(address && typeof address === "object", "loopback updater feed did not bind a TCP port");
  return {
    server,
    requests,
    url: `http://127.0.0.1:${address.port}/`
  };
}

export function updaterQualificationLaunchEnv({
  baseEnv = process.env,
  homeRoot,
  feedUrl,
  stateRoot,
  nodeExecutable = process.execPath
}) {
  const env = {
    ...baseEnv,
    HOME: homeRoot,
    CODEX_HOME: path.join(homeRoot, ".codex"),
    OPL_DATA_DIR: path.join(homeRoot, "opl-data"),
    OPL_STATE_DIR: path.join(homeRoot, "opl-state"),
    OPL_LINK_HOST_DATA_DIR: path.join(homeRoot, ".opl-link-host"),
    OPL_CODEX_BIN: nodeExecutable,
    CODEX_APP_SERVER_ARGS: fakeAppServer,
    OPL_APP_OPL_BIN: "/usr/bin/true",
    OPL_DAEMON_AUTO_START: "0",
    OPL_NATIVE_WORKBENCH_CODEX_CWD: repositoryRoot,
    OPL_NATIVE_WORKBENCH_READ_ONLY: "1",
    OPL_DESKTOP_UPDATE_QUALIFICATION_FEED_URL: feedUrl,
    OPL_DESKTOP_UPDATE_QUALIFICATION_AUTOMATIC: "1",
    OPL_DESKTOP_UPDATE_QUALIFICATION_STATE_ROOT: stateRoot
  };
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.OPL_DAEMON_BIN;
  return env;
}

function launchApp({ appPath, feedUrl, stateRoot, homeRoot, productName = defaultProductName }) {
  const executable = path.join(appPath, "Contents", "MacOS", productName);
  const child = spawn(executable, [], {
    cwd: repositoryRoot,
    env: updaterQualificationLaunchEnv({ homeRoot, feedUrl, stateRoot }),
    stdio: ["ignore", "pipe", "pipe", "ipc"]
  });
  const messages = [];
  let output = "";
  child.on("message", (message) => messages.push(message));
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { output += chunk; });
  return { child, messages, readOutput: () => output.slice(-8_000) };
}

async function waitForReady(running) {
  return waitFor(
    () => running.messages.find((message) => message?.type === "opl-desktop-ready" && message.visible),
    30_000,
    "packaged App readiness"
  );
}

async function invokeUpdater(running, operation, timeoutMs) {
  const startIndex = running.messages.length;
  running.child.send({ type: "opl-desktop-update-qualification", operation });
  const response = await waitFor(
    () => running.messages.slice(startIndex).find((message) =>
      message?.type === "opl-desktop-update-qualification-result" && message.operation === operation
    ),
    timeoutMs,
    `updater ${operation} response`
  );
  invariant(!response.error, `updater ${operation} failed: ${response.error}`);
  return response.result;
}

async function waitForExit(child, timeoutMs, label) {
  await waitFor(() => child.exitCode !== null || child.signalCode !== null, timeoutMs, label);
}

async function stopApp(running) {
  if (!running || running.child.exitCode !== null || running.child.signalCode !== null) return;
  try { running.child.send({ type: "opl-desktop-smoke-quit" }); } catch {}
  try {
    await waitForExit(running.child, 15_000, "packaged App exit");
  } catch {
    running.child.kill("SIGKILL");
    await waitForExit(running.child, 5_000, "forced packaged App exit");
  }
}

export async function assertHostUpdaterPlanDisabled(appPath) {
  const file = path.join(appPath, "Contents", "Resources", "preview-handoff.json");
  let plan;
  try { plan = JSON.parse(await readFile(file, "utf8")); }
  catch (error) { if (error.code === "ENOENT") return; throw error; }
  invariant(plan?.schema === "opl_studio_preview_handoff_plan.v1" && typeof plan.enabled === "boolean", "Invalid packaged Preview handoff plan");
  invariant(plan.enabled === false, "Terminal Preview may only run in isolated Tart VMs; host local updater qualification is forbidden");
}

export async function qualifyLocalUpdater({ baseAppPath, targetArtifactsRoot, identity = "preview", productName = identity === "stable" ? "One Person Lab" : defaultProductName, expectedTargetVersion,
  buildNextTarget = false, buildSuccessor = buildNextTarget, builderConfig = productName === "One Person Lab" ? "electron-builder.stable.yml" : "electron-builder.yml",
  receiptPath: explicitReceiptPath } = {}) {
  invariant(process.platform === "darwin", "local packaged updater qualification requires macOS");
  const pkg = JSON.parse(await readFile(path.join(repositoryRoot, "package.json"), "utf8"));
  invariant(!buildSuccessor || Boolean(baseAppPath) && !targetArtifactsRoot, "successor qualification requires one signed base App and creates its own target artifacts");
  invariant(buildSuccessor || Boolean(baseAppPath) === Boolean(targetArtifactsRoot), "existing updater qualification requires both base App and target artifacts");
  const baseVersion = baseAppPath ? plistValue(path.join(baseAppPath, "Contents", "Info.plist"), "CFBundleShortVersionString") : pkg.version;
  const targetVersion = expectedTargetVersion ?? (buildSuccessor || !baseAppPath ? nextPatchVersion(baseVersion) : pkg.version);
  const runRoot = await mkdtemp(path.join(os.tmpdir(), "opl-desktop-updater-qualification-"));
  const bundleIdentifier = baseAppPath ? plistValue(path.join(baseAppPath, "Contents", "Info.plist"), "CFBundleIdentifier")
    : `cn.onepersonlab.opl.studio.preview.updaterqualification.run${process.pid}`;
  const baseOutput = path.join(runRoot, "base-output");
  const targetOutput = targetArtifactsRoot ?? path.join(runRoot, "target-feed");
  const installRoot = path.join(runRoot, "install");
  const installedApp = path.join(installRoot, `${productName}.app`);
  const homeRoot = path.join(runRoot, "home");
  const electronStateRoot = path.join(runRoot, "electron-state");
  const globalShipItCache = path.join(os.homedir(), "Library", "Caches", `${bundleIdentifier}.ShipIt`);
  const receiptPath = explicitReceiptPath ?? path.join(repositoryRoot, "out", "macos-desktop-updater-qualification.json");
  let feed;
  let running;
  let relaunched;
  let fastFixtureBuilt = false;
  const timingsMs = { fixtureMs: 0, installCopyMs: 0, inspectionMs: 0, downloadMs: 0, replaceMs: 0, relaunchMs: 0 };
  try {
    await mkdir(baseOutput, { recursive: true });
    await mkdir(targetOutput, { recursive: true });
    await mkdir(installRoot, { recursive: true });
    await mkdir(homeRoot, { recursive: true });
    await mkdir(electronStateRoot, { recursive: true });
    const fixtureStartMs = Date.now();
    if (!baseAppPath) {
      await run(process.execPath, [path.join(repositoryRoot, "scripts", "build-desktop.mjs")], "desktop build");
      await buildApp({ output: baseOutput, version: baseVersion, bundleIdentifier, zip: true, builderConfig });
      await buildApp({ output: targetOutput, version: targetVersion, bundleIdentifier, zip: true, builderConfig });
    } else if (buildSuccessor) {
      // This proves the signed candidate can install an ordinary future update.
      // It never claims that an old AionUI or Preview binary reached the candidate.
      const fastFixture = await buildSignedSuccessorFixtureFromBaseApp({
        baseAppPath,
        output: targetOutput,
        version: targetVersion,
        productName,
        architecture: process.arch,
      });
      fastFixtureBuilt = Boolean(fastFixture.built);
      if (!fastFixture.built) {
        await buildApp({ output: targetOutput, version: targetVersion, bundleIdentifier, zip: true, builderConfig });
      }
    }
    timingsMs.fixtureMs = Date.now() - fixtureStartMs;

    const sourceApp = baseAppPath ?? path.join(baseOutput, `mac-${process.arch}`, `${productName}.app`);
    invariant((await stat(sourceApp)).isDirectory(), "base App bundle is missing");
    await assertHostUpdaterPlanDisabled(sourceApp);
    const installCopyStartMs = Date.now();
    await cloneDirectoryFast(sourceApp, installedApp);
    timingsMs.installCopyMs = Date.now() - installCopyStartMs;
    const plist = path.join(installedApp, "Contents", "Info.plist");
    invariant(plistValue(plist, "CFBundleIdentifier") === bundleIdentifier, "base App qualification identity mismatch");
    invariant(plistValue(plist, "CFBundleShortVersionString") === baseVersion, "base App version mismatch");

    const metadata = parse(await readFile(path.join(targetOutput, "latest-mac.yml"), "utf8"));
    invariant(metadata?.version === targetVersion, "target updater metadata version mismatch");
    invariant(typeof metadata?.path === "string" && metadata.path.endsWith(".zip"), "target updater ZIP metadata is missing");
    invariant((await stat(path.join(targetOutput, metadata.path))).isFile(), "target updater ZIP is missing");

    // HOME and Electron state redirection do not isolate /Applications. Inspect
    // the actual signed target before Squirrel can launch its handoff helper.
    const inspectionStartMs = Date.now();
    if (!fastFixtureBuilt) {
      const targetInspection = path.join(runRoot, "target-inspection");
      await mkdir(targetInspection);
      await run("/usr/bin/ditto", ["-x", "-k", path.join(targetOutput, metadata.path), targetInspection], "target updater safety inspection");
      const targetApp = path.join(targetInspection, `${productName}.app`);
      invariant((await stat(targetApp)).isDirectory(), "target updater ZIP product bundle is missing");
      await assertHostUpdaterPlanDisabled(targetApp);
    }
    timingsMs.inspectionMs = Date.now() - inspectionStartMs;

    feed = await createFeedServer(targetOutput);
    running = launchApp({ appPath: installedApp, feedUrl: feed.url, stateRoot: electronStateRoot, homeRoot, productName });
    const downloadStartMs = Date.now();
    const initialWindow = await waitForReady(running);
    const initialStatus = await invokeUpdater(running, "status", 10_000);
    invariant(initialStatus.currentVersion === baseVersion, "running base App reported the wrong version");
    const checked = await invokeUpdater(running, "check", 30_000);
    invariant(
      ["available", "downloading", "downloaded"].includes(checked.state) && checked.targetVersion === targetVersion,
      `packaged App did not discover the target update: state=${JSON.stringify(checked)} requests=${JSON.stringify(feed.requests)} output=${JSON.stringify(running.readOutput())}`
    );
    const applied = await waitFor(
      () => running.messages.find((message) => message.type === "opl-desktop-update-state" && message.state?.state === "downloaded")?.state,
      120_000, "silent update download"
    );
    timingsMs.downloadMs = Date.now() - downloadStartMs;
    invariant(applied.state === "downloaded" && applied.restartRequired, "packaged App did not download the target update");

    const replaceStartMs = Date.now();
    const restartStartIndex = running.messages.length;
    running.child.send({ type: "opl-desktop-smoke-quit" });
    await waitForExit(running.child, 90_000, "base App exit for update installation");
    const restartResponse = running.messages.slice(restartStartIndex).find((message) =>
      message?.type === "opl-desktop-update-qualification-result" && message.operation === "restart"
    );
    if (restartResponse) {
      invariant(!restartResponse.error && restartResponse.result?.accepted, "packaged App rejected update restart");
    }
    const installedVersion = await waitFor(
      () => plistValue(plist, "CFBundleShortVersionString", { allowFailure: true }) === targetVersion ? targetVersion : null,
      SQUIRREL_REPLACEMENT_TIMEOUT_MS,
      "Squirrel.Mac App replacement"
    );
    timingsMs.replaceMs = Date.now() - replaceStartMs;

    const relaunchStartMs = Date.now();
    relaunched = launchApp({ appPath: installedApp, feedUrl: feed.url, stateRoot: electronStateRoot, homeRoot, productName });
    const relaunchedWindow = await waitForReady(relaunched);
    const relaunchedStatus = await invokeUpdater(relaunched, "status", 10_000);
    invariant(relaunchedStatus.currentVersion === targetVersion, "relaunched App did not report the installed target version");
    await stopApp(relaunched);
    timingsMs.relaunchMs = Date.now() - relaunchStartMs;

    const receipt = {
      schema: "opl_macos_desktop_updater_qualification.v1",
      status: "passed",
      carrier: "electron_desktop",
      updater: "Squirrel.Mac via electron-updater",
      activation: "silent_download_then_normal_quit",
      architecture: process.arch,
      qualificationBundleIdentifier: bundleIdentifier,
      baseVersion,
      targetVersion,
      productName,
      qualificationScope: buildSuccessor ? "signed_candidate_to_synthetic_next_version" : "existing_or_fixture_same_identity_update",
      previewHandoffProven: false,
      timingsMs,
      initialWindow,
      initialStatus,
      checked,
      applied,
      restartAccepted: restartResponse?.result?.accepted ?? "process_exited_and_update_installed",
      installedVersion,
      relaunchedWindow,
      relaunchedStatus,
      isolation: {
        loopbackFeed: true,
        temporaryHome: true,
        temporaryElectronState: true,
        temporaryInstall: true,
        productionBundleIdentityUsed: Boolean(baseAppPath),
        existingSignedArtifactsUsed: Boolean(baseAppPath)
      }
    };
    await mkdir(path.dirname(receiptPath), { recursive: true });
    await writeFile(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`);
    return receipt;
  } catch (error) {
    await mkdir(path.dirname(receiptPath), { recursive: true });
    await writeFile(receiptPath, `${JSON.stringify({ status: "failed", baseVersion, targetVersion,
      error: error.message, output: running?.readOutput(), messages: running?.messages.slice(-12) }, null, 2)}\n`);
    throw error;
  } finally {
    await stopApp(relaunched);
    await stopApp(running);
    if (feed) await new Promise((resolve) => feed.server.close(resolve));
    // Reap stray helper daemons (e.g., Fleet Bridge or model manager helpers) spawned under runRoot
    // so recursive cleanup does not fail an otherwise passed qualification run with ENOTEMPTY.
    if (process.platform !== "win32") {
      spawnSync("/usr/bin/pkill", ["-TERM", "-f", runRoot], { stdio: "ignore" });
      await new Promise((resolve) => setTimeout(resolve, 400));
      spawnSync("/usr/bin/pkill", ["-KILL", "-f", runRoot], { stdio: "ignore" });
    }
    try {
      await rm(runRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (cleanupError) {
      console.warn(`Warning: failed to remove qualification scratch directory ${runRoot}: ${cleanupError?.message ?? cleanupError}`);
    }
    if (!baseAppPath) {
      await rm(globalShipItCache, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
    }
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const receipt = await qualifyLocalUpdater();
  process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`);
}
