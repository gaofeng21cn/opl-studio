import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { constants, zstdCompressSync } from "node:zlib";
import {
  checkAndUpgradeWindowsFleetBridge,
  ensureBundledFleetBridge,
  openWindowsFleetBridge,
  readWindowsFleetBridgeStatus,
  resolveWindowsFleetBridgePaths,
  setWindowsFleetBridgeLinkEnabled
} from "./fleet-bridge-bootstrap.mjs";

async function fixture(t, { build = 200, current, running = false, corrupted = false, unsigned = false } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "studio-bridge-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const resourcesPath = path.join(root, "resources");
  const resources = path.join(resourcesPath, "opl-fleet-bridge");
  const applicationsDir = path.join(root, "Applications");
  const appName = "OPL Fleet Bridge.app";
  const target = path.join(applicationsDir, appName);
  const receipt = path.join(root, "state", "fleet-bridge-bootstrap-receipt.json");
  const calls = [];
  await mkdir(resources, { recursive: true });
  await mkdir(applicationsDir);
  async function stageApp(app, version) {
    await mkdir(path.join(app, "Contents"), { recursive: true });
    await writeFile(path.join(app, "Contents", "Info.plist"), String(version));
  }
  await stageApp(path.join(root, appName), build);
  const tar = execFileSync("/usr/bin/tar", ["-cf", "-", "-C", root, appName]);
  // Padded blocks after EOF exercise draining the full compressed frame.
  const payload = zstdCompressSync(Buffer.concat([tar, Buffer.alloc(4 * 1024 * 1024)]), {
    params: { [constants.ZSTD_c_checksumFlag]: 1 }
  });
  await writeFile(path.join(resources, "OPL-Fleet-Bridge-Embedded.tar.zst"), payload);
  await writeFile(path.join(resources, "manifest.json"), JSON.stringify({
    schema: "opl_fleet_bridge_embedded_bundle.v1", build: String(build), size_bytes: payload.length,
    sha256: createHash("sha256").update(corrupted ? "bad" : payload).digest("hex")
  }));
  if (current !== undefined) await stageApp(target, current);
  const runCommand = async (command, args) => {
    calls.push([command, ...args]);
    if (command === "/usr/bin/codesign" && unsigned) throw new Error("invalid signature");
    if (command === "/usr/libexec/PlistBuddy") return { stdout: await readFile(args.at(-1), "utf8") };
    if (command === "/usr/bin/osascript") return { stdout: String(running) };
    if (command === "/usr/bin/ditto") await cp(args[0], args[1], { recursive: true });
    if (command === "/bin/bash") await stageApp(target, build);
    return { stdout: "" };
  };
  return { options: { resourcesPath, applicationsDir, homeDir: root, env: { OPL_STATE_DIR: path.dirname(receipt) },
    isPackaged: true, platform: "darwin", runCommand }, receipt, calls, target };
}

test("packaged cold start verifies bytes and signature, delegates first install, and honors subsequent removal", { skip: process.platform === "win32" }, async t => {
  const { options, receipt, calls, target } = await fixture(t);
  assert.deepEqual(await ensureBundledFleetBridge(options), { status: "installed" });
  assert.equal(JSON.parse(await readFile(receipt, "utf8")).build, "200");
  const installAt = calls.findIndex(([command]) => command === "/bin/bash");
  assert.ok(installAt > 0);
  assert.match(calls[installAt][1], /Contents\/Resources\/install-from-opl-app\.sh$/);
  assert.match(calls[installAt][2], /OPL Fleet Bridge\.app$/);
  assert.ok(calls.slice(0, installAt).some(([command, ...args]) =>
    command === "/usr/bin/codesign" && args.some(arg => arg.includes("SVVC4TA784"))));
  await rm(target, { recursive: true });
  calls.length = 0;
  assert.deepEqual(await ensureBundledFleetBridge(options), { status: "opted_out" });
  assert.deepEqual(calls, []);
  assert.deepEqual(await ensureBundledFleetBridge({ ...options, userRequested: true }), { status: "installed" });
});

test("upgrade keeps a stopped Fleet Bridge stopped and leaves newer Sparkle builds in place", { skip: process.platform === "win32" }, async t => {
  const dormant = await fixture(t, { current: 100 });
  assert.deepEqual(await ensureBundledFleetBridge(dormant.options), { status: "upgraded" });
  assert.equal(await readFile(path.join(dormant.target, "Contents", "Info.plist"), "utf8"), "200");
  assert.ok(dormant.calls.every(([command]) => !["/bin/bash", "/usr/bin/open"].includes(command)));
  const live = await fixture(t, { current: 100, running: true });
  assert.deepEqual(await ensureBundledFleetBridge(live.options), { status: "upgraded" });
  assert.ok(live.calls.some(([command]) => command === "/bin/bash"));
  const newer = await fixture(t, { current: 201 });
  assert.deepEqual(await ensureBundledFleetBridge(newer.options), { status: "current" });
  assert.deepEqual(newer.calls.map(([command]) => command), ["/usr/libexec/PlistBuddy"]);
});

test("missing resources, development and non-macOS are quiet and invalid payloads never run the installer", { skip: process.platform === "win32" }, async t => {
  const { options, calls } = await fixture(t, { corrupted: true });
  for (const override of [{ isPackaged: false }, { platform: "linux" }, { resourcesPath: options.homeDir }]) {
    assert.deepEqual(await ensureBundledFleetBridge({ ...options, ...override }), { status: "skipped" });
  }
  assert.equal((await ensureBundledFleetBridge(options)).status, "failed");
  assert.deepEqual(calls, []);
  const unsigned = await fixture(t, { unsigned: true });
  assert.equal((await ensureBundledFleetBridge(unsigned.options)).status, "failed");
  assert.ok(unsigned.calls.every(([command]) => command !== "/bin/bash"));
});

async function windowsFixture(t, { build = 1001400, current, slotAlive = false, corrupted = false, incomplete = false, extractedVersion = "1.0.14" } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "studio-win-bridge-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const resourcesPath = path.join(root, "resources");
  const resources = path.join(resourcesPath, "opl-fleet-bridge");
  const localAppData = path.join(root, "LocalAppData");
  const stateDir = path.join(root, "opl-state");
  const receipt = path.join(stateDir, "fleet-bridge-bootstrap-receipt.json");
  const paths = resolveWindowsFleetBridgePaths({ homeDir: root, env: { LOCALAPPDATA: localAppData } });
  const archive = path.join(resources, "OPL-Fleet-Bridge-Windows-Embedded.zip");
  const payload = Buffer.from("windows-zip-fixture-bytes");
  const calls = [];
  const launches = [];
  await mkdir(resources, { recursive: true });
  await writeFile(archive, payload);
  await writeFile(path.join(resources, "manifest.json"), JSON.stringify({
    schema: "opl_fleet_bridge_embedded_bundle.v1",
    platform: "win32",
    arch: "x64",
    version: "1.0.14",
    build: String(build),
    archive_name: "OPL-Fleet-Bridge-Windows-Embedded.zip",
    size_bytes: payload.length,
    sha256: createHash("sha256").update(corrupted ? "bad" : payload).digest("hex")
  }));
  if (current !== undefined) {
    await mkdir(path.join(paths.installDir, "scripts"), { recursive: true });
    await writeFile(paths.executable, "exe");
    await writeFile(path.join(paths.installDir, "scripts", "supervise-modules.mjs"), "// supervisor");
    await writeFile(path.join(paths.installDir, "manifest.json"), JSON.stringify({ build: String(current) }));
  }
  if (slotAlive) {
    await mkdir(path.dirname(paths.bridgeSlotFile), { recursive: true });
    await writeFile(paths.bridgeSlotFile, JSON.stringify({
      schema: "opl.fleet.bridge.slot.v1",
      slotId: "bridge",
      pid: process.pid,
      updatedAt: new Date().toISOString()
    }));
  }
  const runCommand = async (command, args) => {
    calls.push([command, ...args]);
    const cmdText = args.join(" ");
    const extractMatch = /ExtractToDirectory\('[^']+', '([^']+)'\)/.exec(cmdText);
    if (extractMatch) {
      const dest = extractMatch[1];
      await mkdir(path.join(dest, "scripts"), { recursive: true });
      await writeFile(path.join(dest, "OPLFleetBridge.exe"), "exe-new");
      if (!incomplete) {
        await writeFile(path.join(dest, "scripts", "supervise-modules.mjs"), "// supervisor");
      }
      await writeFile(path.join(dest, "product-version.json"), JSON.stringify({ version: extractedVersion }));
    }
    return { stdout: "" };
  };
  const spawnDetached = async (command, args, opts) => {
    launches.push({ command, args, env: opts?.env });
  };
  return {
    options: {
      isPackaged: true,
      platform: "win32",
      resourcesPath,
      homeDir: root,
      env: { LOCALAPPDATA: localAppData, OPL_STATE_DIR: stateDir },
      runCommand,
      spawnDetached,
      checkPid: () => slotAlive
    },
    paths,
    receipt,
    calls,
    launches
  };
}

test("win32 Fleet Bridge installs once, launches quietly, honors opt-out, upgrades safely, and handles control helpers", async t => {
  const cold = await windowsFixture(t);
  assert.deepEqual(await ensureBundledFleetBridge(cold.options), { status: "installed" });
  assert.equal(cold.launches.length, 1);
  assert.deepEqual(cold.launches[0].args, ["--background"]);
  assert.equal(JSON.parse(await readFile(cold.receipt, "utf8")).build, "1001400");
  assert.deepEqual(await readWindowsFleetBridgeStatus(cold.options), {
    installed: true, running: false, fleetLinkEnabled: true
  });

  await setWindowsFleetBridgeLinkEnabled({ ...cold.options, enabled: false });
  assert.equal(JSON.parse(await readFile(cold.paths.modulesFile, "utf8"))["fleet-link"], false);
  assert.deepEqual(await readWindowsFleetBridgeStatus(cold.options), {
    installed: true, running: false, fleetLinkEnabled: false
  });
  await openWindowsFleetBridge({ ...cold.options, showPanel: true });
  assert.deepEqual(cold.launches.at(-1).args, ["--tab", "link"]);

  await rm(cold.paths.installDir, { recursive: true, force: true });
  cold.calls.length = 0;
  cold.launches.length = 0;
  assert.deepEqual(await ensureBundledFleetBridge(cold.options), { status: "opted_out" });
  assert.equal(cold.calls.length, 0);
  assert.deepEqual(await ensureBundledFleetBridge({ ...cold.options, userRequested: true }), { status: "installed" });
  assert.equal(cold.launches.length, 1);

  const dormant = await windowsFixture(t, { current: 1001300, slotAlive: false });
  assert.deepEqual(await ensureBundledFleetBridge(dormant.options), { status: "upgraded" });
  assert.equal(dormant.launches.length, 0);

  const live = await windowsFixture(t, { current: 1001300, slotAlive: true });
  assert.deepEqual(await ensureBundledFleetBridge(live.options), { status: "upgraded" });
  assert.equal(live.launches.length, 1);
  assert.deepEqual(live.launches[0].args, ["--background"]);

  const newer = await windowsFixture(t, { current: 1001500 });
  assert.deepEqual(await ensureBundledFleetBridge(newer.options), { status: "current" });
  assert.equal(newer.calls.length, 0);

  const badHash = await windowsFixture(t, { corrupted: true });
  assert.equal((await ensureBundledFleetBridge(badHash.options)).status, "failed");
  assert.equal(badHash.calls.length, 0);

  const badZip = await windowsFixture(t, { incomplete: true });
  assert.equal((await ensureBundledFleetBridge(badZip.options)).status, "failed");
  assert.ok(cold.calls.some(([command]) => command.endsWith("powershell.exe") && command.includes("System32")));
});

test("win32 Fleet Bridge stores receipt under LOCALAPPDATA\\OPL\\state when OPL_STATE_DIR is unset", async t => {
  const defaultEnv = await windowsFixture(t);
  const localAppData = defaultEnv.options.env.LOCALAPPDATA;
  const options = {
    ...defaultEnv.options,
    env: { LOCALAPPDATA: localAppData }
  };
  assert.deepEqual(await ensureBundledFleetBridge(options), { status: "installed" });
  const expectedReceipt = path.join(localAppData, "OPL", "state", "fleet-bridge-bootstrap-receipt.json");
  assert.equal(JSON.parse(await readFile(expectedReceipt, "utf8")).build, "1001400");
  const macFallbackReceipt = path.join(options.homeDir, "Library", "Application Support", "OPL", "state", "fleet-bridge-bootstrap-receipt.json");
  await assert.rejects(() => readFile(macFallbackReceipt, "utf8"), { code: "ENOENT" });
});

test("win32 Fleet Bridge independent OTA respects opt-out, verifies digest, and upgrades installed bridge", async t => {
  const notInstalled = await windowsFixture(t);
  let fetches = 0;
  assert.deepEqual(await checkAndUpgradeWindowsFleetBridge({
    ...notInstalled.options,
    fetchImpl: async () => { fetches++; return { ok: false, status: 404 }; }
  }), { status: "skipped", reason: "not_installed" });
  assert.equal(fetches, 0);

  const live = await windowsFixture(t, { current: 1001400, slotAlive: true, extractedVersion: "1.0.16" });
  const upgradedBytes = Buffer.from("upgraded-windows-zip-bytes");
  const upgradedSha = createHash("sha256").update(upgradedBytes).digest("hex");
  const remoteManifest = {
    schema: "opl_fleet_bridge_embedded_bundle.v1",
    platform: "win32",
    arch: "x64",
    version: "1.0.16",
    build: "1001600",
    archive_name: "OPL-Fleet-Bridge-Windows-Embedded.zip",
    size_bytes: upgradedBytes.length,
    sha256: upgradedSha
  };
  const seenUrls = [];
  const ota = await checkAndUpgradeWindowsFleetBridge({
    ...live.options,
    fetchImpl: async url => {
      seenUrls.push(url);
      if (url.endsWith(".manifest.json")) {
        return { ok: true, json: async () => remoteManifest };
      }
      if (url.endsWith(".zip")) {
        return { ok: true, arrayBuffer: async () => upgradedBytes };
      }
      return { ok: false, status: 404 };
    }
  });
  assert.deepEqual(ota, { status: "upgraded", build: "1001600" });
  assert.ok(seenUrls[0].includes("/fleet-bridge-releases/latest/OPL-Fleet-Bridge-Windows-Embedded.manifest.json"));
  assert.ok(seenUrls[1].includes("/fleet-bridge-releases/latest/OPL-Fleet-Bridge-Windows-Embedded.zip"));
  assert.equal(live.launches.length, 1);
  assert.deepEqual(live.launches[0].args, ["--background"]);
  assert.deepEqual(await checkAndUpgradeWindowsFleetBridge({
    ...live.options,
    fetchImpl: async () => ({ ok: true, json: async () => remoteManifest })
  }), { status: "current" });

  // Corrupted remote zip must fail closed and leave installed build 1001600 untouched.
  const badShaManifest = { ...remoteManifest, build: "1001700", version: "1.0.17" };
  const bad = await checkAndUpgradeWindowsFleetBridge({
    ...live.options,
    fetchImpl: async url => {
      if (url.endsWith(".manifest.json")) return { ok: true, json: async () => badShaManifest };
      return { ok: true, arrayBuffer: async () => Buffer.from("tampered") };
    }
  });
  assert.deepEqual(bad, { status: "failed", reason: "download_or_digest_mismatch" });
});

test("linux systemd --user opl-link-host bootstrap installs, stays current, upgrades when CLI path changes, and honors opt-out", { skip: process.platform === "win32" }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "studio-linux-link-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const resourcesPath = path.join(root, "resources");
  const localBin = path.join(root, ".local", "bin");
  const cliV1 = path.join(localBin, "opl-link-host");
  const cliV2 = path.join(root, "custom-bin", "opl-link-host");
  const stateDir = path.join(root, ".local", "state", "opl");
  const unitFile = path.join(root, ".config", "systemd", "user", "opl-link-host.service");
  const calls = [];
  await mkdir(resourcesPath, { recursive: true });
  await mkdir(localBin, { recursive: true });
  await mkdir(path.dirname(cliV2), { recursive: true });
  await writeFile(cliV1, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  await writeFile(cliV2, "#!/bin/sh\nexit 0\n", { mode: 0o755 });

  const baseOptions = {
    isPackaged: true,
    platform: "linux",
    resourcesPath,
    homeDir: root,
    env: {
      OPL_STATE_DIR: stateDir,
      OPL_APP_OPL_BIN: path.join(root, ".local", "share", "opl", "runtime", "current", "bin", "opl")
    },
    runCommand: async (command, args) => {
      calls.push([command, ...args]);
      return { stdout: "" };
    }
  };

  // 1. Cold start installs and enables opl-link-host.service
  assert.deepEqual(await ensureBundledFleetBridge(baseOptions), { status: "installed" });
  const unitText = await readFile(unitFile, "utf8");
  assert.match(unitText, /ExecStart=.*opl-link-host" "start" "--data-dir"/);
  assert.match(unitText, /OPL_LINK_OPL_BIN=/);
  assert.deepEqual(calls, [
    ["systemctl", "--user", "daemon-reload"],
    ["systemctl", "--user", "enable", "--now", "opl-link-host.service"]
  ]);

  // 2. Identical configuration returns current without reloading systemd
  calls.length = 0;
  assert.deepEqual(await ensureBundledFleetBridge(baseOptions), { status: "current" });
  assert.deepEqual(calls, []);

  // 3. Updated OPL_LINK_HOST_BIN upgrades unit and reloads systemd
  assert.deepEqual(await ensureBundledFleetBridge({
    ...baseOptions,
    env: { ...baseOptions.env, OPL_LINK_HOST_BIN: cliV2 }
  }), { status: "upgraded" });
  assert.match(await readFile(unitFile, "utf8"), /custom-bin\/opl-link-host/);
  assert.equal(calls.length, 2);

  // 4. User removing opl-link-host.service is respected as opt-out unless userRequested: true
  await rm(unitFile, { force: true });
  calls.length = 0;
  assert.deepEqual(await ensureBundledFleetBridge(baseOptions), { status: "opted_out" });
  assert.deepEqual(calls, []);
  assert.deepEqual(await ensureBundledFleetBridge({ ...baseOptions, userRequested: true }), { status: "installed" });
  assert.equal(calls.length, 2);
});

test("macOS ultra-22 arm64 embedded archive extracts cleanly and vendor opl-link-host meets >= 1.2.2 baseline", { skip: process.platform === "win32" }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "studio-bridge-v122-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const resourcesPath = path.join(root, "resources");
  const resources = path.join(resourcesPath, "opl-fleet-bridge");
  const applicationsDir = path.join(root, "Applications");
  const appName = "OPL Fleet Bridge.app";
  const stateDir = path.join(root, "state");
  await mkdir(resources, { recursive: true });
  await mkdir(applicationsDir, { recursive: true });
  await mkdir(path.join(root, appName, "Contents"), { recursive: true });
  await writeFile(path.join(root, appName, "Contents", "Info.plist"), "1020200");
  const tar = execFileSync("/usr/bin/tar", ["-cf", "-", "-C", root, appName]);
  const payload = zstdCompressSync(tar, {
    params: {
      [constants.ZSTD_c_compressionLevel]: 22,
      [constants.ZSTD_c_checksumFlag]: 1
    }
  });
  const sha256 = createHash("sha256").update(payload).digest("hex");
  await writeFile(path.join(resources, "OPL-Fleet-Bridge-Embedded.tar.zst"), payload);
  await writeFile(path.join(resources, "manifest.json"), JSON.stringify({
    schema: "opl_fleet_bridge_embedded_bundle.v1",
    platform: "darwin",
    arch: "arm64",
    version: "1.2.2",
    build: "1020200",
    archive_name: "OPL-Fleet-Bridge-Embedded.tar.zst",
    size_bytes: payload.length,
    sha256
  }));
  const res = await ensureBundledFleetBridge({
    isPackaged: true,
    platform: "darwin",
    resourcesPath,
    applicationsDir,
    homeDir: root,
    env: { OPL_STATE_DIR: stateDir },
    runCommand: async (command, args) => {
      if (command === "/usr/libexec/PlistBuddy") return { stdout: await readFile(args.at(-1), "utf8") };
      if (command === "/bin/bash") {
        await mkdir(path.join(applicationsDir, appName, "Contents"), { recursive: true });
        await writeFile(path.join(applicationsDir, appName, "Contents", "Info.plist"), "1020200");
      }
      return { stdout: "" };
    }
  });
  assert.deepEqual(res, { status: "installed" });
  const provenance = JSON.parse(
    await readFile(new URL("../vendor/opl-link-host/provenance.json", import.meta.url), "utf8")
  );
  const [maj, min, pat] = String(provenance.package_version).split(".").map(Number);
  assert.ok(
    maj > 1 || (maj === 1 && (min > 2 || (min === 2 && pat >= 2))),
    `Expected vendored opl-link-host >= 1.2.2, got ${provenance.package_version}`
  );
});

test("INV-S10-07: Windows SemVer carry/prerelease collision guard and optional Ed25519 manifest signature check", async (t) => {
  const { buildFromSemver, compareSemver } = await import("./fleet-bridge-bootstrap.mjs");
  const { generateKeyPairSync, sign } = await import("node:crypto");
  assert.equal(buildFromSemver("0.99.100"), null);
  assert.equal(buildFromSemver("1.0.0-r1"), null);
  assert.equal(buildFromSemver("1.0.14"), 1001400n);
  assert.equal(compareSemver("1.0.0-r2", "0.99.100-r1"), 1);
  assert.equal(compareSemver("1.0.0", "1.0.0-rc.1"), 1);

  const live = await windowsFixture(t, { current: 1001400, slotAlive: false, extractedVersion: "1.0.16" });
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pubPem = publicKey.export({ type: "spki", format: "pem" });
  const bytes = Buffer.from("signed-windows-zip-bytes");
  const sha = createHash("sha256").update(bytes).digest("hex");
  const baseManifest = {
    schema: "opl_fleet_bridge_embedded_bundle.v1",
    platform: "win32",
    arch: "x64",
    version: "1.0.16",
    build: "1001600",
    archive_name: "OPL-Fleet-Bridge-Windows-Embedded.zip",
    size_bytes: bytes.length,
    sha256: sha
  };
  const payload = Buffer.from(JSON.stringify({
    schema: baseManifest.schema,
    platform: baseManifest.platform,
    arch: baseManifest.arch,
    version: baseManifest.version,
    build: baseManifest.build,
    archive_name: baseManifest.archive_name,
    size_bytes: String(baseManifest.size_bytes),
    sha256: baseManifest.sha256
  }), "utf8");
  const validSig = sign(null, payload, privateKey).toString("base64");

  const unsignedRes = await checkAndUpgradeWindowsFleetBridge({
    ...live.options,
    windowsPublicKeyPem: pubPem,
    fetchImpl: async () => ({ ok: true, json: async () => baseManifest })
  });
  assert.deepEqual(unsignedRes, { status: "failed", reason: "signature_invalid" });

  const signedRes = await checkAndUpgradeWindowsFleetBridge({
    ...live.options,
    windowsPublicKeyPem: pubPem,
    fetchImpl: async (url) => url.endsWith(".manifest.json")
      ? { ok: true, json: async () => ({ ...baseManifest, signature: validSig }) }
      : { ok: true, arrayBuffer: async () => bytes }
  });
  assert.deepEqual(signedRes, { status: "upgraded", build: "1001600" });
});
