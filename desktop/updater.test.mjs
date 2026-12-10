import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  chooseFasterDesktopFeedSource,
  compareOplUpdaterVersions,
  configureDesktopUpdaterQualification,
  configureDesktopUpdaterQualificationState,
  performDesktopUpdaterQualification,
  probeDesktopAssetThroughput,
  createDesktopUpdater,
  decodeDisplayVersionFromMachineVersion,
  resolveDesktopProbeUrls,
  resolveOplBlockMapUrls,
  DEFAULT_DESKTOP_MIRROR_ORIGIN,
  parseSimpleAppUpdateConfig,
  resolveDesktopMirrorFeedUrl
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

test("resolveDesktopMirrorFeedUrl gates Stable HK mirror and honors OPL_MIRROR_BASE_URL overrides", () => {
  const stableFallback = { provider: "github", owner: "gaofeng21cn", repo: "one-person-lab-app" };
  assert.equal(DEFAULT_DESKTOP_MIRROR_ORIGIN, "https://dl.medopl.com");
  assert.equal(
    resolveDesktopMirrorFeedUrl({
      releaseChannel: "stable",
      currentVersion: "26.12.391",
      currentReleaseVersion: "26.12.3",
      fallbackFeedConfig: stableFallback,
      env: {}
    }),
    "https://dl.medopl.com/app-releases/latest/"
  );
  assert.equal(
    resolveDesktopMirrorFeedUrl({
      releaseChannel: "stable",
      currentVersion: "26.12.391",
      fallbackFeedConfig: stableFallback,
      env: { OPL_MIRROR_BASE_URL: "https://mirror.example.com/custom/ignored" }
    }),
    "https://mirror.example.com/app-releases/latest/"
  );
  assert.equal(
    resolveDesktopMirrorFeedUrl({
      releaseChannel: "stable",
      currentVersion: "26.12.391",
      fallbackFeedConfig: stableFallback,
      env: { OPL_MIRROR_BASE_URL: "http://127.0.0.1:8080" }
    }),
    "http://127.0.0.1:8080/app-releases/latest/"
  );
  for (const disabled of ["off", "none", "direct", "false", "0", "OFF"]) {
    assert.equal(
      resolveDesktopMirrorFeedUrl({
        releaseChannel: "stable",
        currentVersion: "26.12.391",
        fallbackFeedConfig: stableFallback,
        env: { OPL_MIRROR_BASE_URL: disabled }
      }),
      null
    );
  }
  assert.equal(
    resolveDesktopMirrorFeedUrl({
      releaseChannel: "stable",
      currentVersion: "26.12.391",
      fallbackFeedConfig: stableFallback,
      env: { OPL_MIRROR_BASE_URL: "http://insecure.example.com" }
    }),
    null
  );
  assert.equal(
    resolveDesktopMirrorFeedUrl({
      releaseChannel: "stable",
      currentVersion: "26.12.391",
      qualificationEnabled: true,
      fallbackFeedConfig: stableFallback,
      env: {}
    }),
    null
  );
  assert.equal(
    resolveDesktopMirrorFeedUrl({
      releaseChannel: "preview",
      currentVersion: "0.1.0",
      fallbackFeedConfig: stableFallback,
      env: {}
    }),
    null
  );
  assert.equal(
    resolveDesktopMirrorFeedUrl({
      releaseChannel: "stable",
      currentVersion: "26.12.591-nightly.1",
      currentReleaseVersion: "26.12.5-nightly",
      fallbackFeedConfig: stableFallback,
      env: {}
    }),
    null
  );
  assert.equal(
    resolveDesktopMirrorFeedUrl({
      releaseChannel: "stable",
      currentVersion: "26.12.391",
      allowPrerelease: true,
      fallbackFeedConfig: stableFallback,
      env: {}
    }),
    null
  );
  assert.equal(
    resolveDesktopMirrorFeedUrl({
      releaseChannel: "stable",
      currentVersion: "26.12.391",
      fallbackFeedConfig: { provider: "github", owner: "other", repo: "one-person-lab-app" },
      env: {}
    }),
    null
  );
  assert.deepEqual(
    parseSimpleAppUpdateConfig("provider: github\nowner: gaofeng21cn\nrepo: one-person-lab-app\nupdaterCacheDirName: 'One Person Lab'\n"),
    { provider: "github", owner: "gaofeng21cn", repo: "one-person-lab-app", updaterCacheDirName: "One Person Lab" }
  );
});

test("Track 4 mirror resolves cross-tag blockmap URLs on dl.medopl.com and disables multi-range requests", async () => {
  const capturedFeeds = [];
  const fakeProvider = {
    getBlockMapFiles() {
      throw new Error("should be replaced by OPL cross-tag blockmap resolver");
    }
  };
  const autoUpdater = new FakeAutoUpdater();
  autoUpdater.setFeedURL = (value) => {
    capturedFeeds.push(value);
    autoUpdater.feed = value;
  };
  autoUpdater.updateInfoAndProvider = { provider: fakeProvider };
  autoUpdater.nextUpdateInfo = { version: "26.12.591" };

  const updater = createDesktopUpdater({
    autoUpdater,
    isPackaged: true,
    releaseChannel: "stable",
    fallbackFeedConfig: { provider: "github", owner: "gaofeng21cn", repo: "one-person-lab-app" },
    currentVersion: "26.12.391",
    currentReleaseVersion: "26.12.3",
    automatic: false,
    env: {}
  });
  const checked = await updater.perform("check");
  assert.equal(checked.state, "available");
  assert.equal(checked.feedSource, "mirror");
  assert.deepEqual(capturedFeeds, [{
    provider: "generic",
    url: "https://dl.medopl.com/app-releases/latest/",
    useMultipleRangeRequest: false
  }]);

  const [oldMacBlockmap, newMacBlockmap] = fakeProvider.getBlockMapFiles(
    new URL("https://dl.medopl.com/app-releases/latest/One-Person-Lab-26.12.5-mac-arm64.zip"),
    "26.12.391",
    "26.12.591",
    null
  );
  assert.equal(oldMacBlockmap.href, "https://dl.medopl.com/app-releases/latest/One-Person-Lab-26.12.3-mac-arm64.zip.blockmap");
  assert.equal(newMacBlockmap.href, "https://dl.medopl.com/app-releases/latest/One-Person-Lab-26.12.5-mac-arm64.zip.blockmap");

  const [oldWinBlockmap, newWinBlockmap] = fakeProvider.getBlockMapFiles(
    new URL("https://dl.medopl.com/app-releases/latest/One-Person-Lab-26.12.5-win-x64.exe"),
    "26.12.391",
    "26.12.591",
    null
  );
  assert.equal(oldWinBlockmap.href, "https://dl.medopl.com/app-releases/latest/One-Person-Lab-26.12.3-win-x64.exe.blockmap");
  assert.equal(newWinBlockmap.href, "https://dl.medopl.com/app-releases/latest/One-Person-Lab-26.12.5-win-x64.exe.blockmap");
});

test("Track 4 falls back cleanly from HK mirror to GitHub on check, manual apply, and automatic download failures", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "opl-updater-fallback-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const appUpdateYml = path.join(tmpDir, "app-update.yml");
  fs.writeFileSync(appUpdateYml, "provider: github\nowner: gaofeng21cn\nrepo: one-person-lab-app\nupdaterCacheDirName: One Person Lab\n");

  // 1. Check failure on HK mirror -> falls back without emitting transient error state.
  {
    const feeds = [];
    const states = [];
    const autoUpdater = new FakeAutoUpdater();
    autoUpdater.setFeedURL = (val) => { feeds.push(val); autoUpdater.feed = val; };
    autoUpdater.checkForUpdates = async () => {
      if (autoUpdater.feed?.provider === "generic") {
        const err = new Error("mirror timeout");
        autoUpdater.emit("error", err);
        throw err;
      }
      autoUpdater.emit("update-available", { version: "26.12.591" });
      return { isUpdateAvailable: true, updateInfo: { version: "26.12.591" } };
    };
    const updater = createDesktopUpdater({
      autoUpdater,
      isPackaged: true,
      updateConfigPath: appUpdateYml,
      releaseChannel: "stable",
      currentVersion: "26.12.391",
      automatic: false,
      onStateChange: (s) => states.push(s),
      env: {}
    });
    const checked = await updater.perform("check");
    assert.equal(checked.state, "available");
    assert.equal(checked.feedSource, "github_fallback");
    assert.equal(states.some((s) => s.state === "error"), false);
    assert.deepEqual(feeds.map((f) => f.provider), ["generic", "github"]);
  }

  // 2. Manual apply failure on HK mirror -> re-checks GitHub, installs blockmap resolver, and downloads.
  {
    const feeds = [];
    const states = [];
    const fakeGithubProvider = {
      getBlockMapFiles() {
        throw new Error("should be replaced on fallback");
      }
    };
    const autoUpdater = new FakeAutoUpdater();
    autoUpdater.setFeedURL = (val) => {
      feeds.push(val);
      autoUpdater.feed = val;
      if (val.provider === "github") {
        autoUpdater.updateInfoAndProvider = { provider: fakeGithubProvider };
      }
    };
    autoUpdater.downloadUpdate = async () => {
      if (autoUpdater.feed?.provider === "generic") {
        const err = new Error("mirror 502");
        autoUpdater.emit("error", err);
        throw err;
      }
      autoUpdater.emit("download-progress", { percent: 100 });
      autoUpdater.emit("update-downloaded", { version: "26.12.591" });
    };
    const updater = createDesktopUpdater({
      autoUpdater,
      isPackaged: true,
      updateConfigPath: appUpdateYml,
      releaseChannel: "stable",
      currentVersion: "26.12.391",
      automatic: false,
      onStateChange: (s) => states.push(s),
      env: {}
    });
    await updater.perform("check");
    const applied = await updater.perform("apply");
    assert.equal(applied.accepted, true);
    assert.equal(applied.state, "downloaded");
    assert.equal(applied.feedSource, "github_fallback");
    assert.equal(states.some((s) => s.state === "error"), false);
    const [oldBm, newBm] = fakeGithubProvider.getBlockMapFiles(
      new URL("https://github.com/gaofeng21cn/one-person-lab-app/releases/download/v26.12.5/One-Person-Lab-26.12.5-mac-arm64.zip"),
      "26.12.391",
      "26.12.591",
      null
    );
    assert.equal(oldBm.pathname, "/gaofeng21cn/one-person-lab-app/releases/download/v26.12.3/One-Person-Lab-26.12.3-mac-arm64.zip.blockmap");
    assert.equal(newBm.pathname, "/gaofeng21cn/one-person-lab-app/releases/download/v26.12.5/One-Person-Lab-26.12.5-mac-arm64.zip.blockmap");
  }

  // 3. Automatic background downloadPromise failure on HK mirror -> falls back to GitHub cleanly.
  {
    const states = [];
    const autoUpdater = new FakeAutoUpdater();
    autoUpdater.setFeedURL = (val) => { autoUpdater.feed = val; };
    autoUpdater.checkForUpdates = async () => {
      const candidate = { version: "26.12.591" };
      autoUpdater.emit("update-available", candidate);
      if (autoUpdater.feed?.provider === "generic" && autoUpdater.autoDownload) {
        const err = new Error("mirror background download 504");
        const downloadPromise = Promise.reject(err);
        downloadPromise.catch(() => {});
        queueMicrotask(() => autoUpdater.emit("error", err));
        return { isUpdateAvailable: true, updateInfo: candidate, downloadPromise };
      }
      return { isUpdateAvailable: true, updateInfo: candidate };
    };
    const updater = createDesktopUpdater({
      autoUpdater,
      isPackaged: true,
      updateConfigPath: appUpdateYml,
      releaseChannel: "stable",
      currentVersion: "26.12.391",
      automatic: true,
      onStateChange: (s) => states.push(s),
      env: {}
    });
    await updater.perform("check");
    await new Promise((resolve) => setTimeout(resolve, 25));
    const snap = updater.snapshot();
    assert.equal(snap.state, "downloaded");
    assert.equal(snap.feedSource, "github_fallback");
    assert.equal(states.some((s) => s.state === "error"), false);
  }

  // 4. Both mirror and GitHub fail -> surfaces structured error.
  {
    const autoUpdater = new FakeAutoUpdater();
    autoUpdater.setFeedURL = (val) => { autoUpdater.feed = val; };
    autoUpdater.checkForUpdates = async () => {
      throw new Error(`failed on ${autoUpdater.feed?.provider}`);
    };
    const updater = createDesktopUpdater({
      autoUpdater,
      isPackaged: true,
      updateConfigPath: appUpdateYml,
      releaseChannel: "stable",
      currentVersion: "26.12.391",
      automatic: false,
      env: {}
    });
    await assert.rejects(() => updater.perform("check"), /failed on github/);
    assert.equal(updater.snapshot().state, "error");
    assert.match(updater.snapshot().message, /failed on github/);
  }
});

test("Linux updater disables self-OTA on non-AppImage deb installs while enabling AppImage blockmap OTA", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "opl-updater-linux-"));
  try {
    const appUpdateYml = path.join(tmpDir, "app-update.yml");
    fs.writeFileSync(appUpdateYml, "provider: github\nowner: gaofeng21cn\nrepo: one-person-lab-app\nupdaterCacheDirName: One Person Lab\n");

    let checkCalls = 0;
    const debAutoUpdater = new FakeAutoUpdater();
    debAutoUpdater.checkForUpdates = async () => { checkCalls += 1; return {}; };
    const debUpdater = createDesktopUpdater({
      autoUpdater: debAutoUpdater,
      isPackaged: true,
      updateConfigPath: appUpdateYml,
      releaseChannel: "stable",
      platform: "linux",
      currentVersion: "1.0.5",
      env: {}
    });
    const debSnap = await debUpdater.perform("check");
    assert.equal(debSnap.supported, false);
    assert.equal(debSnap.state, "unsupported");
    assert.equal(debSnap.reasonCode, "linux_deb_uses_package_manager");
    assert.equal(checkCalls, 0);

    const appImageUpdater = createDesktopUpdater({
      autoUpdater: new FakeAutoUpdater(),
      isPackaged: true,
      updateConfigPath: appUpdateYml,
      releaseChannel: "stable",
      platform: "linux",
      currentVersion: "1.0.5",
      env: { APPIMAGE: "/opt/One-Person-Lab.AppImage" }
    });
    assert.equal(appImageUpdater.snapshot().supported, true);
    assert.equal(appImageUpdater.snapshot().feedSource, "mirror");

    const [oldBm, newBm] = resolveOplBlockMapUrls(
      new URL("https://dl.medopl.com/app-releases/latest/One-Person-Lab-1.0.6-linux-x64.AppImage"),
      { oldVersion: "1.0.5", newVersion: "1.0.6", oldReleaseVersion: "1.0.5" }
    );
    assert.equal(oldBm.href, "https://dl.medopl.com/app-releases/latest/One-Person-Lab-1.0.5-linux-x64.AppImage.blockmap");
    assert.equal(newBm.href, "https://dl.medopl.com/app-releases/latest/One-Person-Lab-1.0.6-linux-x64.AppImage.blockmap");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("compareOplUpdaterVersions orders multi-digit SemVer prereleases numerically", () => {
  assert.ok(compareOplUpdaterVersions("1.0.1-beta.10", "1.0.1-beta.2") > 0);
  assert.ok(compareOplUpdaterVersions("1.0.1-beta.2", "1.0.1-beta.10") < 0);
  assert.ok(compareOplUpdaterVersions("1.0.1", "1.0.1-beta.10") > 0);
  assert.ok(compareOplUpdaterVersions("26.12.591-nightly.10", "26.12.591-nightly.2") > 0);
  assert.ok(compareOplUpdaterVersions("1.0.0", "26.12.591") > 0);
  assert.equal(compareOplUpdaterVersions("1.0.1-beta.4", "1.0.1-beta.4"), 0);
});

test("desktop updater speed probe selects GitHub automatically when HK mirror is throttled", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "opl-updater-probe-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const appUpdateYml = path.join(tmpDir, "app-update.yml");
  fs.writeFileSync(appUpdateYml, "provider: github\nowner: gaofeng21cn\nrepo: one-person-lab-app\nupdaterCacheDirName: One Person Lab\n");

  const resolvedUrls = resolveDesktopProbeUrls({
    mirrorFeedUrl: "https://dl.medopl.com/app-releases/latest/",
    fallbackFeedConfig: { provider: "github", owner: "gaofeng21cn", repo: "one-person-lab-app" },
    updateInfo: {
      version: "1.0.2",
      files: [{ url: "One-Person-Lab-1.0.2-mac-arm64.zip", size: 120 * 1024 * 1024 }]
    }
  });
  assert.deepEqual(resolvedUrls, {
    mirrorAssetUrl: "https://dl.medopl.com/app-releases/latest/One-Person-Lab-1.0.2-mac-arm64.zip",
    githubAssetUrl: "https://github.com/gaofeng21cn/one-person-lab-app/releases/download/v1.0.2/One-Person-Lab-1.0.2-mac-arm64.zip",
    expectedSizeBytes: 120 * 1024 * 1024
  });

  const makeMockProbeFetch = ({ slowHost }) => async (url, init) => {
    const raw = String(url);
    if (raw.includes(slowHost)) {
      let timer = null;
      const body = new ReadableStream({
        start(ctrl) {
          timer = setInterval(() => {
            if (init?.signal?.aborted) {
              if (timer) clearInterval(timer);
              return;
            }
            try {
              ctrl.enqueue(Buffer.alloc(2048, 0x41));
            } catch {
              if (timer) clearInterval(timer);
            }
          }, 30);
          timer.unref?.();
        },
        cancel() {
          if (timer) clearInterval(timer);
        }
      });
      return new Response(body, { status: 206, headers: { "Content-Range": "bytes 0-524287/125829120" } });
    }
    return new Response(Buffer.alloc(64 * 1024, 0x42), {
      status: 206,
      headers: { "Content-Range": "bytes 0-65535/125829120" }
    });
  };

  const singleProbe = await probeDesktopAssetThroughput(resolvedUrls.githubAssetUrl, {
    fetchImpl: makeMockProbeFetch({ slowHost: "dl.medopl.com" }),
    probeBytes: 64 * 1024,
    timeoutMs: 1_500,
    expectedSizeBytes: resolvedUrls.expectedSizeBytes
  });
  assert.equal(singleProbe.ok, true);
  assert.ok(singleProbe.effectiveBps > 500_000);

  const githubWins = await chooseFasterDesktopFeedSource({
    ...resolvedUrls,
    fetchImpl: makeMockProbeFetch({ slowHost: "dl.medopl.com" }),
    probeBytes: 64 * 1024,
    timeoutMs: 1_500,
    earlyFinishGraceMs: 80,
    earlyFinishMinBps: 200_000
  });
  assert.equal(githubWins.feedSource, "github_fallback");

  const mirrorWins = await chooseFasterDesktopFeedSource({
    ...resolvedUrls,
    fetchImpl: makeMockProbeFetch({ slowHost: "github.com" }),
    probeBytes: 64 * 1024,
    timeoutMs: 1_500,
    earlyFinishGraceMs: 80,
    earlyFinishMinBps: 200_000
  });
  assert.equal(mirrorWins.feedSource, "mirror");

  // Full updater integration: perform("apply") switches to github_fallback before starting slow mirror download.
  const feeds = [];
  const downloadFeeds = [];
  const states = [];
  const autoUpdater = new FakeAutoUpdater();
  autoUpdater.nextUpdateInfo = {
    version: "1.0.2",
    files: [{ url: "One-Person-Lab-1.0.2-mac-arm64.zip", size: 120 * 1024 * 1024 }]
  };
  autoUpdater.setFeedURL = (val) => {
    feeds.push(val.provider);
    autoUpdater.feed = val;
  };
  autoUpdater.downloadUpdate = async () => {
    downloadFeeds.push(autoUpdater.feed?.provider);
    autoUpdater.emit("download-progress", { percent: 100 });
    autoUpdater.emit("update-downloaded", { version: "1.0.2" });
  };

  const updater = createDesktopUpdater({
    autoUpdater,
    isPackaged: true,
    updateConfigPath: appUpdateYml,
    releaseChannel: "stable",
    currentVersion: "1.0.1",
    automatic: false,
    probeFetchImpl: makeMockProbeFetch({ slowHost: "dl.medopl.com" }),
    onStateChange: (s) => states.push(s),
    env: {}
  });
  await updater.perform("check");
  const applied = await updater.perform("apply");
  assert.equal(applied.accepted, true);
  assert.equal(applied.state, "downloaded");
  assert.equal(applied.feedSource, "github_fallback");
  assert.deepEqual(downloadFeeds, ["github"]);
  assert.equal(states.some((s) => s.state === "error"), false);
});
