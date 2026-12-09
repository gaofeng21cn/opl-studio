import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createLinkHostClient } from "../../plugins/core/opl-host-core/src/link-host-client.mjs";

test("Fleet Bridge wins discovery and explicit background enable updates its preferences before socket readiness", async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), "studio-link-client-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const legacy = path.join(home, "Applications", "OPL Link.app");
  const app = path.join(home, "Applications", "OPL Fleet Bridge.app");
  const state = path.join(home, ".local", "state", "opl-fleet", "bridge");
  const prefs = path.join(state, "preferences.json");
  await mkdir(legacy, { recursive: true });
  await mkdir(app);
  await mkdir(path.join(state, "slots"), { recursive: true });
  await writeFile(prefs, JSON.stringify({ enabledPlugins: ["gateway", "future_plugin"], unknown: true }));
  const calls = [];
  let ready = false;
  const client = createLinkHostClient({
    env: { HOME: home, OPL_LINK_MENUBAR_APP: legacy }, platform: "darwin", appPaths: [legacy, app],
    runCommand: async (command, args) => {
      assert.equal(command, "/usr/bin/open");
      assert.equal(args.at(-1), app);
      calls.push(args);
      const preferences = JSON.parse(await readFile(prefs, "utf8"));
      assert.deepEqual(preferences.enabledPlugins, ["gateway", "future_plugin", "fleet_link"]);
      assert.equal(preferences.unknown, true);
      ready = true;
    },
    async invokeControl(_, request) {
      assert.equal(request.command, "status");
      return { running: ready, ready, devices: [] };
    }
  });
  const installation = await client.detectInstallation();
  assert.equal(installation.menuBarApp, app);
  assert.deepEqual(installation.fleetBridge, { installed: true, running: false, fleetLinkEnabled: false });
  assert.equal((await client.startStandaloneDaemon({ installService: true })).status.ready, true);
  assert.equal(calls.length, 1);
  await writeFile(path.join(state, "slots", "bridge.json"), JSON.stringify({
    schema: "opl.fleet.bridge.slot.v1", slotId: "bridge", pid: process.pid, updatedAt: new Date().toISOString()
  }));
  assert.deepEqual((await client.readDevices()).fleetBridge, { installed: true, running: true, fleetLinkEnabled: true });
  await client.launchMenuBarApp();
  const actions = path.join(state, "actions");
  const [action] = await readdir(actions);
  assert.deepEqual(JSON.parse(await readFile(path.join(actions, action), "utf8")).arguments, { tab: "link" });
  await client.setFleetLinkEnabled(false);
  assert.deepEqual(JSON.parse(await readFile(prefs, "utf8")).enabledPlugins, ["gateway", "future_plugin"]);
  await rm(app, { recursive: true });
  assert.equal((await client.detectInstallation()).menuBarApp, legacy);
});

test("platform module settings report disabled fleet-link without creating any preference files", async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), "studio-link-modules-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  for (const [platform, config] of [["linux", path.join(home, ".config", "opl-fleet-bridge")],
    ["win32", path.join(home, "OPLFleetBridge")]]) {
    await mkdir(config, { recursive: true });
    await writeFile(path.join(config, "modules.json"), '{"fleet-link":false,"future-plugin":true}');
    const client = createLinkHostClient({ platform, env: { HOME: home, LOCALAPPDATA: home }, appPaths: [] });
    assert.deepEqual((await client.detectInstallation()).fleetBridge,
      { installed: true, running: false, fleetLinkEnabled: false });
  }
});

test("WSL host link client delegates Fleet Bridge status, toggle, and panel open to platformBridge", async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), "studio-link-bridge-proxy-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  let fleetLinkEnabled = false;
  let running = false;
  const openCalls = [];
  const client = createLinkHostClient({
    platform: "linux",
    env: { HOME: home },
    platformBridge: {
      readFleetBridgeStatus: async () => ({ installed: true, running, fleetLinkEnabled }),
      setFleetBridgeLinkEnabled: async ({ enabled }) => {
        fleetLinkEnabled = enabled;
        return { ok: true, enabled };
      },
      openFleetBridge: async ({ showPanel }) => {
        openCalls.push(showPanel);
        running = true;
        return { launched: true };
      }
    },
    async invokeControl(_, request) {
      assert.equal(request.command, "status");
      return running ? { running: true, ready: true, devices: [], harnesses: [] } : { running: false };
    }
  });
  const install = await client.detectInstallation();
  assert.deepEqual(install.fleetBridge, { installed: true, running: false, fleetLinkEnabled: false });
  const started = await client.startStandaloneDaemon({ installService: true });
  assert.equal(started.launched, true);
  assert.equal(started.status.running, true);
  assert.deepEqual(openCalls, [false]);
  await client.launchMenuBarApp({ showPanel: true });
  assert.deepEqual(openCalls, [false, true]);
  assert.deepEqual((await client.readDevices()).fleetBridge, { installed: true, running: true, fleetLinkEnabled: true });
});
