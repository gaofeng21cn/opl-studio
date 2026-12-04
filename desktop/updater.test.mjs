import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  configureDesktopUpdaterQualification,
  configureDesktopUpdaterQualificationState,
  performDesktopUpdaterQualification,
  createDesktopUpdater,
  decodeDisplayVersionFromMachineVersion,
  resolveOplBlockMapUrls
} from "./updater.mjs";

class FakeAutoUpdater extends EventEmitter {
  setFeedURL(value) {
    this.feed = value;
  }

  async checkForUpdates() {
    const candidate = this.nextUpdateInfo ?? { version: "1.1.0" };
    if (typeof this.isUpdateSupported === "function") {
      const supported = await this.isUpdateSupported(candidate);
      if (!supported) {
        this.emit("update-not-available", candidate);
        return { isUpdateAvailable: false, updateInfo: candidate };
      }
    }
    this.emit("update-available", candidate);
    return { isUpdateAvailable: true, updateInfo: candidate };
  }

  async downloadUpdate() {
    this.emit("download-progress", { percent: 50 });
    this.emit("update-downloaded", { version: "1.1.0" });
  }

  quitAndInstall() {
    this.quitAndInstallCalled = true;
  }
}

test("updater qualification waits for Host readiness after the window is visible", async () => {
  let ready;
  const hostReady = new Promise(resolve => { ready = resolve; });
  const calls = [];
  const status = { currentVersion: "26.10.2691", state: "idle" };
  const result = performDesktopUpdaterQualification(hostReady, "status");
  await Promise.resolve();
  assert.deepEqual(calls, []);
  ready({ desktopUpdater: { perform: async operation => { calls.push(operation); return status; } } });
  assert.equal(await result, status);
  assert.deepEqual(calls, ["status"]);
});

test("updater qualification preserves Host bootstrap failures", async () => {
  const failure = new Error("node_host_runtime_unavailable");
  await assert.rejects(performDesktopUpdaterQualification(Promise.reject(failure), "status"), error => error === failure);
});

test("desktop updater qualification isolates Electron state inside system temp", () => {
  const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), "opl-desktop-updater-state-test-"));
  const configured = new Map();
  try {
    assert.equal(configureDesktopUpdaterQualificationState({
      electronApp: { setPath: (name, value) => configured.set(name, value) },
      stateRoot
    }), true);
    assert.deepEqual([...configured.keys()], ["userData", "sessionData", "logs", "crashDumps"]);
    const realStateRoot = fs.realpathSync.native(stateRoot);
    for (const directory of configured.values()) {
      assert.equal(directory.startsWith(`${realStateRoot}${path.sep}`), true);
      assert.equal(fs.statSync(directory).isDirectory(), true);
    }
    assert.throws(
      () => configureDesktopUpdaterQualificationState({ electronApp: { setPath() {} }, stateRoot: process.cwd() }),
      /system temp directory/
    );
  } finally {
    fs.rmSync(stateRoot, { recursive: true, force: true });
  }
});

test("desktop updater qualification accepts only an explicit loopback feed", () => {
  const autoUpdater = new FakeAutoUpdater();
  assert.equal(configureDesktopUpdaterQualification({
    autoUpdater,
    feedUrl: "http://127.0.0.1:41781/releases/"
  }), true);
  assert.deepEqual(autoUpdater.feed, {
    provider: "generic",
    url: "http://127.0.0.1:41781/releases/"
  });
  assert.equal(autoUpdater.autoRunAppAfterInstall, false);
  assert.throws(
    () => configureDesktopUpdaterQualification({ autoUpdater, feedUrl: "https://updates.example.com/" }),
    /loopback HTTP/
  );
});

test("desktop updater preserves check, download, clean restart, and running-version readback", async () => {
  const lifecycle = [];
  const states = [];
  const autoUpdater = new FakeAutoUpdater();
  autoUpdater.quitAndInstall = () => lifecycle.push("quit-and-install");
  const updater = createDesktopUpdater({
    autoUpdater,
    isPackaged: true,
    currentVersion: "1.0.0",
    automatic: false,
    onStateChange: (state) => states.push(state),
    beforeRestart: async () => lifecycle.push("host-closed")
  });
  assert.equal((await updater.perform("check")).state, "available");
  const applied = await updater.perform("apply");
  assert.equal(applied.state, "downloaded");
  assert.equal(applied.restartRequired, true);
  const restarted = await updater.perform("restart");
  assert.equal(restarted.state, "installing");
  assert.equal(restarted.accepted, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(lifecycle, ["host-closed", "quit-and-install"]);
  assert.deepEqual(states.map((state) => state.state), [
    "checking",
    "available",
    "downloading",
    "downloading",
    "downloaded",
    "installing"
  ]);
  assert.equal(states.every((state) => state.currentVersion === "1.0.0"), true);

  const relaunched = createDesktopUpdater({
    autoUpdater: new FakeAutoUpdater(),
    isPackaged: true,
    currentVersion: "1.1.0"
  });
  assert.equal((await relaunched.perform("status")).currentVersion, "1.1.0");
});

test("desktop updater does not install when host shutdown preparation fails", async () => {
  const autoUpdater = new FakeAutoUpdater();
  const updater = createDesktopUpdater({
    autoUpdater,
    isPackaged: true,
    currentVersion: "1.0.0",
    beforeRestart: async () => { throw new Error("host close failed"); }
  });
  await updater.perform("check");
  await updater.perform("apply");
  const result = await updater.perform("restart");
  assert.equal(result.state, "error");
  assert.equal(result.accepted, false);
  assert.equal(result.errorCode, "desktop_restart_preparation_failed");
  assert.equal(autoUpdater.quitAndInstallCalled, undefined);
});

test("unpackaged desktop omits Electron's version from App identity", async () => {
  const updater = createDesktopUpdater({ autoUpdater: new FakeAutoUpdater(), isPackaged: false, currentVersion: "45.2.3" });
  const result = await updater.perform("check");
  assert.equal(result.supported, false);
  assert.equal(result.reasonCode, "desktop_updater_requires_packaged_app");
  assert.equal(Object.hasOwn(result, "currentVersion"), false);
  assert.equal(Object.hasOwn(updater.snapshot(), "currentVersion"), false);
});

test("desktop defaults to silent download and installs only after normal Host shutdown", async () => {
  const autoUpdater = new FakeAutoUpdater();
  const calls = [];
  autoUpdater.quitAndInstall = (...args) => calls.push(args);
  const updater = createDesktopUpdater({
    autoUpdater, isPackaged: true, currentVersion: "1.0.0",
    beforeRestart: async ({ quitting }) => { calls.push(quitting); return quitting; }
  });
  assert.equal(autoUpdater.autoDownload, true);
  assert.equal(autoUpdater.autoInstallOnAppQuit, false);
  autoUpdater.emit("update-downloaded", { version: "1.1.0" });
  assert.equal((await updater.perform("restart")).reasonCode, "app_server_busy");
  assert.equal(updater.snapshot().state, "downloaded");
  assert.equal((await updater.perform("installOnQuit")).accepted, true);
  assert.equal(autoUpdater.autoRunAppAfterInstall, false);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [false, true, [true, false]]);
});

test("directory package stays truthful until release update metadata is present", async () => {
  const updater = createDesktopUpdater({
    autoUpdater: new FakeAutoUpdater(),
    isPackaged: true,
    updateConfigAvailable: false,
    currentVersion: "0.1.0"
  });
  const result = await updater.perform("check");
  assert.equal(result.supported, false);
  assert.equal(result.reasonCode, "desktop_update_config_unavailable");
});


test("signed local builds retain identity and never start a public update", async () => {
  const autoUpdater = new FakeAutoUpdater();
  const updater = createDesktopUpdater({ autoUpdater, isPackaged: true, updateConfigAvailable: true, currentVersion: "26.9.2691", buildKind: "local-development", localBuildId: "local.src123" });
  const result = await updater.perform("check");
  assert.equal(result.supported, false);
  assert.equal(result.reasonCode, "local_development_updates_disabled");
  assert.equal(result.localBuildId, "local.src123");
  assert.equal(result.currentVersion, "26.9.2691");
  assert.equal(result.state, "unsupported");
});

test("desktop updater catches download errors into structured updater state instead of throwing", async () => {
  const autoUpdater = new FakeAutoUpdater();
  autoUpdater.downloadUpdate = async () => { throw new Error("network reset"); };
  const updater = createDesktopUpdater({ autoUpdater, isPackaged: true, currentVersion: "1.0.0", automatic: false });
  await updater.perform("check");
  const result = await updater.perform("apply");
  assert.equal(result.accepted, false);
  assert.equal(result.state, "error");
  assert.equal(result.errorCode, "desktop_updater_error");
  assert.equal(result.message, "network reset");
});

test("desktop updater skips carrier download when oplShellFingerprint matches installed shell", async () => {
  const shellFp = `sha256:${"a".repeat(64)}`;
  const changedShellFp = `sha256:${"b".repeat(64)}`;
  const autoUpdater = new FakeAutoUpdater();
  let downloaded = false;
  autoUpdater.downloadUpdate = async () => { downloaded = true; };
  autoUpdater.nextUpdateInfo = {
    version: "26.12.591",
    oplShellFingerprint: shellFp
  };

  const updater = createDesktopUpdater({
    autoUpdater,
    isPackaged: true,
    currentVersion: "26.12.491",
    currentReleaseVersion: "26.12.4",
    currentShellFingerprint: shellFp,
    automatic: true
  });

  const skipped = await updater.perform("check");
  assert.equal(skipped.state, "not_available");
  assert.equal(skipped.shellEquivalentSkipped, true);
  assert.equal(skipped.skippedTargetVersion, "26.12.591");
  assert.equal(skipped.shellFingerprint, shellFp);
  assert.equal(downloaded, false);

  autoUpdater.nextUpdateInfo = {
    version: "26.12.691",
    oplShellFingerprint: changedShellFp
  };
  const available = await updater.perform("check");
  assert.equal(available.state, "available");
  assert.equal(available.shellEquivalentSkipped, undefined);
  assert.equal(available.targetVersion, "26.12.691");
});

test("resolves cross-tag release blockmap URLs across OPL display and machine versions", async () => {
  assert.equal(decodeDisplayVersionFromMachineVersion("26.12.491"), "26.12.4");
  assert.equal(decodeDisplayVersionFromMachineVersion("26.12.492"), "26.12.4-r1");
  assert.equal(decodeDisplayVersionFromMachineVersion("26.12.491-nightly.1"), "26.12.4-nightly");
  assert.equal(decodeDisplayVersionFromMachineVersion("26.12.491-nightly.2"), "26.12.4-nightly.r1");
  assert.equal(decodeDisplayVersionFromMachineVersion("1.0.0"), "1.0.0");

  const hostOrigin = "http://127.0.0.1:41781";
  const macNewZipUrl = new URL(
    "/org/app/releases/download/v26.12.5/One-Person-Lab-26.12.5-mac-arm64.zip",
    hostOrigin
  );
  const [oldMacBlockmap, newMacBlockmap] = resolveOplBlockMapUrls(macNewZipUrl, {
    oldVersion: "26.12.491",
    newVersion: "26.12.591",
    oldReleaseVersion: "26.12.4"
  });
  assert.equal(
    oldMacBlockmap.pathname,
    "/org/app/releases/download/v26.12.4/One-Person-Lab-26.12.4-mac-arm64.zip.blockmap"
  );
  assert.equal(
    newMacBlockmap.pathname,
    "/org/app/releases/download/v26.12.5/One-Person-Lab-26.12.5-mac-arm64.zip.blockmap"
  );

  const winNewExeUrl = new URL(
    "/org/app/releases/download/v26.12.5-r1/One-Person-Lab-26.12.5-r1-win-x64.exe",
    hostOrigin
  );
  const fakeProvider = {
    getBlockMapFiles() {
      throw new Error("should be replaced by OPL cross-tag blockmap resolver");
    }
  };
  const autoUpdater = new FakeAutoUpdater();
  autoUpdater.updateInfoAndProvider = { provider: fakeProvider };
  autoUpdater.nextUpdateInfo = { version: "26.12.592" };

  const updater = createDesktopUpdater({
    autoUpdater,
    isPackaged: true,
    currentVersion: "26.12.492",
    automatic: false
  });
  await updater.perform("check");
  const [oldWinBlockmap, newWinBlockmap] = fakeProvider.getBlockMapFiles(
    winNewExeUrl,
    "26.12.492",
    "26.12.592",
    null
  );
  assert.equal(
    oldWinBlockmap.pathname,
    "/org/app/releases/download/v26.12.4-r1/One-Person-Lab-26.12.4-r1-win-x64.exe.blockmap"
  );
  assert.equal(
    newWinBlockmap.pathname,
    "/org/app/releases/download/v26.12.5-r1/One-Person-Lab-26.12.5-r1-win-x64.exe.blockmap"
  );
});
