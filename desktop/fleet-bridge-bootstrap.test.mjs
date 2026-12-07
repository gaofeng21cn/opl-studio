import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { constants, zstdCompressSync } from "node:zlib";
import { ensureBundledFleetBridge } from "./runtime-bootstrap.mjs";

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
