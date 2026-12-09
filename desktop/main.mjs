import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, protocol, shell, Tray } from "electron";
import updaterPackage from "electron-updater";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createLocalNodeHost } from "./local-node-host.mjs";
import { createClientModuleResourceHandler } from "./client-module-resources.mjs";
import { createOplPassthrough } from "@gaofeng21cn/opl-framework-bridge";
import { createManagedUpdateMaintenance } from "../src/host/managed-update-maintenance.mjs";
import { captureDesktopAccessibility } from "./accessibility-qualification.mjs";
import { createAppLogDirectoryController } from "./app-log-directory.mjs";
import { resolveDesktopRuntimeEnvironment } from "./process-environment.mjs";
import { prepareDesktopCodexRuntime } from "./codex-offline-seed.mjs";
import { prepareDesktopAgyRuntime } from "./agy-offline-seed.mjs";
import {
  activateInstalledStudioRuntime, checkAndUpgradeWindowsFleetBridge, ensureBundledFleetBridge, ensureStudioDesktopRuntime, ensureDesktopHostNode,
  desktopBootstrapFailure, openWindowsFleetBridge, readWindowsFleetBridgeStatus, setWindowsFleetBridgeLinkEnabled
} from "./runtime-bootstrap.mjs";
import { captureOfficialProfileAdmission, officialProfileStateDirectory, startOfficialProfileFirstInstall } from "../packages/host-kit/official-profile.mjs";
import { createShutdownController } from "./shutdown.mjs";
import { createDesktopTray } from "./tray.mjs";
import { createOplAppBridge } from "./opl-app-bridge.mjs";
import { packagedPreviewPlan, runPreviewHandoff, importPendingHandoff } from "./preview-handoff-runner.mjs";
import { commitPreparedTarget } from "./handoff-installer.mjs";
import { atomicJson } from "./preview-handoff.mjs";
import { createDeepLinkDelivery, extractDeepLinkPayloadFromArgv } from "./deep-links.mjs";
import { createWindowsRuntime } from "./windows-runtime.mjs";
import { createWindowsGuestHost } from "./windows-guest-proxy.mjs";
import {
  configureDesktopUpdaterQualification,
  configureDesktopUpdaterQualificationState,
  performDesktopUpdaterQualification,
  createDesktopUpdater
} from "./updater.mjs";
import { performDesktopRestart, scheduleRendererReload } from "./relaunch.mjs";

const { autoUpdater } = updaterPackage;
protocol.registerSchemesAsPrivileged([{ scheme: "opl-client", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
const desktopRoot = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(desktopRoot, "..");
const rendererIndex = path.join(repositoryRoot, "dist", "desktop", "index.html");
const packageMetadata = JSON.parse(fs.readFileSync(path.join(repositoryRoot, "package.json"), "utf8"));
const stableIdentity = packageMetadata.oplReleaseChannel === "stable";
const deepLinkPolicy = JSON.parse(fs.readFileSync(path.join(repositoryRoot, "dist", "desktop", "deep-link-policy.json"), "utf8"));
const deepLinks = createDeepLinkDelivery({ policy: deepLinkPolicy, emit: (payload) => sendDesktopRendererEvent("desktop/deep-link", payload) });
if (stableIdentity) {
  deepLinks.acceptArgv(process.argv);
  app.on("open-url", (event, url) => {
    event.preventDefault();
    deepLinks.acceptUrl(url);
    mainWindow?.show();
    mainWindow?.focus();
  });
  app.on("second-instance", (_event, argv, _directory, additionalData) => {
    deepLinks.acceptSecondInstance(argv, additionalData);
    if ((!mainWindow || mainWindow.isDestroyed()) && app.isReady()) createWindow();
    mainWindow?.show();
    mainWindow?.focus();
  });
}
if (app.isPackaged && stableIdentity) {
  app.setName("One Person Lab");
  app.setPath("userData", path.join(app.getPath("appData"), "One Person Lab"));
}
const installerIndex = process.argv.indexOf("--opl-install-preview-handoff");
const installingPreviewHandoff = stableIdentity && installerIndex >= 0;
let importedHandoff;
let terminalPreviewBridge = false;
let hostCore;
let mainWindow;
let desktopTray;
let oplAppBridge;
let desktopUpdater;
let desktopHostPromise;
let desktopHostClosing;
let installingUpdate = false;
let quittingApplication = false;
let updaterQualificationEnabled = false;
let updaterQualificationAutomatic = false;
let workbenchEmbedTargets = new Map();
const configuredEmbedHeaderSessions = new WeakSet();
const appProcessInstanceId = randomUUID();

async function refreshWorkbenchEmbedTargets(core = hostCore) {
  if (!core) return;
  try {
    const targets = await core.invoke("readWorkbenchEmbedTargets", {});
    const next = new Map();
    if (Array.isArray(targets)) {
      for (const entry of targets) {
        if (typeof entry?.origin === "string" && typeof entry?.embedSecret === "string" && entry.embedSecret) {
          next.set(entry.origin, entry.embedSecret);
        }
      }
    }
    workbenchEmbedTargets = next;
  } catch {
    // Host may not expose workbench embed targets during shutdown or legacy boot.
  }
}

function isAllowedExternalOrWorkbenchUrl(rawUrl) {
  if (/^https:\/\//.test(rawUrl)) return true;
  if (!/^http:\/\/127\.0\.0\.1:\d+(?:\/|$)/.test(rawUrl)) return false;
  try {
    return workbenchEmbedTargets.has(new URL(rawUrl).origin);
  } catch {
    return false;
  }
}
// Ephemeral presentation snapshot, replayed before Host readiness. No installed truth.
let desktopSetupSnapshot = null;
function reportDesktopSetup(progress) {
  const previous = desktopSetupSnapshot;
  const sameStage = previous?.stage === progress.stage;
  desktopSetupSnapshot = { source: previous?.source, ...progress,
    startedAt: sameStage ? previous.startedAt : new Date().toISOString(),
    status: progress.status ?? 'running' };
  sendDesktopRendererEvent('desktop/runtime-setup', desktopSetupSnapshot);
}
const nativeAccessibilityQualificationEnabled = process.env.OPL_DESKTOP_NATIVE_ACCESSIBILITY_QUALIFICATION === "1";
if (nativeAccessibilityQualificationEnabled) {
  app.commandLine.appendSwitch("force-renderer-accessibility");
  if (process.platform === "win32") {
    app.commandLine.appendSwitch("enable-features", "UiaProvider");
  }
}
configureDesktopUpdaterQualificationState({
  electronApp: app,
  stateRoot: process.env.OPL_DESKTOP_UPDATE_QUALIFICATION_STATE_ROOT
});
const shutdown = createShutdownController({
  close: async () => {
    await oplAppBridge?.close();
    desktopTray?.destroy();
    desktopTray = null;
    ipcMain.removeHandler("opl:invoke");
    await hostCore?.close();
  },
  quit: async () => {
    if (desktopUpdater?.snapshot().state === "downloaded" && (!updaterQualificationEnabled || updaterQualificationAutomatic)) {
      const installed = await desktopUpdater.perform("installOnQuit");
      if (installed.accepted) return;
    }
    app.quit();
  }
});

function trustedRendererUrl(url) {
  try {
    const candidate = new URL(url);
    candidate.hash = "";
    candidate.search = "";
    return candidate.href === pathToFileURL(rendererIndex).href;
  } catch {
    return false;
  }
}

function chromeFallbackFill() {
  return nativeTheme.shouldUseDarkColors ? "#1b1b1c" : "#f9fafb";
}

function themeSourceFilePath() {
  return path.join(app.getPath("userData"), "theme-source.json");
}

function readPersistedThemeSource() {
  try {
    const raw = JSON.parse(fs.readFileSync(themeSourceFilePath(), "utf8"));
    return raw?.themeSource === "light" || raw?.themeSource === "dark" || raw?.themeSource === "system"
      ? raw.themeSource
      : null;
  } catch {
    return null;
  }
}

function persistThemeSource(source) {
  try {
    atomicJson(themeSourceFilePath(), { themeSource: source });
  } catch {
    // Best-effort theme preference persistence.
  }
}

const windowBackdropRefreshers = new WeakMap();

function createWindow() {
  deepLinks.deactivate();
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    show: false,
    title: "One Person Lab",
    ...(process.platform === "darwin" ? {
      titleBarStyle: "hiddenInset",
      trafficLightPosition: { x: 16, y: 18 },
      vibrancy: "sidebar",
      visualEffectState: "followWindow",
      backgroundColor: "#00000000"
    } : {}),
    webPreferences: {
      preload: path.join(desktopRoot, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  });
  mainWindow = window;
  let windowShown = false;
  const showMainWindow = async () => {
    if (windowShown || window.isDestroyed()) return;
    windowShown = true;
    window.show();
    if (typeof process.send === "function") {
      let accessibilityQualification = null;
      if (process.env.OPL_DESKTOP_ACCESSIBILITY_QUALIFICATION === "1") {
        try {
          accessibilityQualification = await captureDesktopAccessibility(window.webContents);
        } catch (error) {
          accessibilityQualification = {
            schema: "opl_desktop_chromium_ax_tree_smoke.v1",
            status: "failed",
            detail: error instanceof Error ? error.message : String(error)
          };
        }
      }
      process.send({
        type: "opl-desktop-ready",
        version: app.getVersion(),
        visible: window.isVisible(),
        windowCount: BrowserWindow.getAllWindows().length,
        accessibilityQualification
      });
    }
  };
  window.once("ready-to-show", () => { void showMainWindow(); });
  if (!configuredEmbedHeaderSessions.has(window.webContents.session)) {
    configuredEmbedHeaderSessions.add(window.webContents.session);
    window.webContents.session.webRequest.onBeforeSendHeaders(
      { urls: ["http://127.0.0.1:*/*", "ws://127.0.0.1:*/*"] },
      (details, callback) => {
        const requestHeaders = { ...details.requestHeaders };
        for (const key of Object.keys(requestHeaders)) {
          if (key.toLowerCase() === "x-opl-workbench-embed") delete requestHeaders[key];
        }
        if (
          mainWindow
          && !mainWindow.isDestroyed()
          && details.webContentsId === mainWindow.webContents.id
          && trustedRendererUrl(mainWindow.webContents.mainFrame.url)
        ) {
          try {
            const reqUrl = new URL(details.url);
            const normalizedOrigin = reqUrl.protocol === "ws:"
              ? `http://${reqUrl.host}`
              : reqUrl.protocol === "wss:"
                ? `https://${reqUrl.host}`
                : reqUrl.origin;
            const secret = workbenchEmbedTargets.get(reqUrl.origin) ?? workbenchEmbedTargets.get(normalizedOrigin);
            if (secret) requestHeaders["x-opl-workbench-embed"] = secret;
          } catch {}
        }
        callback({ requestHeaders });
      }
    );
  }
  window.webContents.on("will-navigate", (event, url) => {
    if (!trustedRendererUrl(url)) event.preventDefault();
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalOrWorkbenchUrl(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  window.on("close", (event) => {
    if (desktopTray && !quittingApplication && !installingUpdate) {
      event.preventDefault();
      window.hide();
    }
  });
  window.on("closed", () => {
    if (mainWindow === window) mainWindow = null;
  });
  const sendFullscreen = () => {
    if (!window.isDestroyed()) window.webContents.send("opl:window-fullscreen", window.isFullScreen());
  };
  window.on("enter-full-screen", sendFullscreen);
  window.on("leave-full-screen", sendFullscreen);
  window.webContents.on("did-finish-load", sendFullscreen);
  if (process.platform === "darwin") {
    // Reattach native material after hide/minimize or theme change so restoration
    // and theme changes rebuild NSVisualEffectView for the active appearance.
    const applyBackdrop = (options) => {
      if (window.isDestroyed()) return;
      if (window.isMinimized() || !window.isVisible()) {
        window.setVibrancy(null);
        window.setBackgroundColor(chromeFallbackFill());
      } else {
        if (options?.refreshVibrancy === true) window.setVibrancy(null);
        window.setVibrancy("sidebar");
        window.setBackgroundColor("#00000000");
      }
    };
    const refreshBackdrop = () => applyBackdrop({ refreshVibrancy: true });
    windowBackdropRefreshers.set(window, refreshBackdrop);
    window.on("minimize", applyBackdrop);
    window.on("hide", applyBackdrop);
    window.on("restore", applyBackdrop);
    window.on("show", applyBackdrop);
    nativeTheme.on("updated", refreshBackdrop);
    window.once("closed", () => {
      nativeTheme.off("updated", refreshBackdrop);
      windowBackdropRefreshers.delete(window);
    });
  }
  window.webContents.once("did-finish-load", () => {
    // GPU initialization can suppress ready-to-show even after the renderer loaded.
    void showMainWindow();
    if (!desktopUpdater) return;
    sendDesktopRendererEvent("desktop/native-app-update", desktopUpdater.snapshot());
  });
  void window.loadFile(rendererIndex);
  return window;
}

function sendDesktopRendererEvent(method, params = {}) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send("opl:event", { method, params });
}

function restartApplication() {
  quittingApplication = true;
  app.relaunch();
  app.quit();
}

function quitApplication() {
  quittingApplication = true;
  app.quit();
}

function desktopCodexWorkspaceRoot() {
  return process.env.OPL_NATIVE_WORKBENCH_CODEX_CWD
    ?? process.env.OPL_STUDIO_CODEX_CWD
    ?? app.getPath("home");
}

async function createDesktopHost(appLogDirectory) {
  // Local full builds stamp the signed bundle, not the source package.json.
  let buildIdentity = {};
  if (app.isPackaged && process.platform === "darwin") {
    try { buildIdentity = JSON.parse(execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", path.join(process.resourcesPath, "..", "Info.plist")], { encoding: "utf8" })); } catch { /* Other carriers keep their native identity. */ }
  }
  const updateConfigPath = path.join(process.resourcesPath, "app-update.yml");
  const updateConfigAvailable = fs.existsSync(updateConfigPath);
  updaterQualificationEnabled = configureDesktopUpdaterQualification({
    autoUpdater,
    feedUrl: process.env.OPL_DESKTOP_UPDATE_QUALIFICATION_FEED_URL
  });
  updaterQualificationAutomatic = updaterQualificationEnabled && process.env.OPL_DESKTOP_UPDATE_QUALIFICATION_AUTOMATIC === "1";
  let core;
  const updater = createDesktopUpdater({
    autoUpdater,
    isPackaged: app.isPackaged,
    updateConfigAvailable,
    updateConfigPath,
    releaseChannel: packageMetadata.oplReleaseChannel,
    qualificationEnabled: updaterQualificationEnabled,
    platform: process.platform,
    currentVersion: app.getVersion(),
    currentReleaseVersion: packageMetadata.oplReleaseVersion,
    currentShellFingerprint: packageMetadata.oplShellFingerprint,
    buildKind: buildIdentity.OPLBuildKind,
    localBuildId: buildIdentity.OPLLocalBuildID,
    automatic: !updaterQualificationEnabled || updaterQualificationAutomatic,
    onStateChange: (state) => {
      sendDesktopRendererEvent("desktop/native-app-update", state);
      if (updaterQualificationEnabled) process.send?.({ type: "opl-desktop-update-state", state });
    },
    beforeRestart: async ({ quitting }) => {
      const prepare = async () => {
        quittingApplication = true;
        await oplAppBridge?.close();
        await core?.close();
        ipcMain.removeHandler("opl:invoke");
        installingUpdate = true;
      };
      if (quitting || !core) {
        await prepare();
        return true;
      }
      return (await core.transport.runWhenIdle(prepare)).status === "completed";
    }
  });
  // Recovery updates must remain reachable even if Framework or Host boot fails.
  desktopUpdater = updater;
  const homeDir = app.getPath("home");
  const reportWindowsSetup = reportDesktopSetup;
  const windowsRuntime = app.isPackaged && stableIdentity && process.platform === "win32"
    ? createWindowsRuntime({
      userDataPath: app.getPath("userData"), resourcesPath: process.resourcesPath,
      resumeExecutable: process.execPath, env: process.env,
      onProgress: reportWindowsSetup
    }) : null;
  if (windowsRuntime) await windowsRuntime.ensureReady();
  const canonicalStateDir = officialProfileStateDirectory({ homeDir, env: process.env });
  const officialProfileAdmission = app.isPackaged && stableIdentity && !windowsRuntime && !updaterQualificationEnabled
    ? captureOfficialProfileAdmission({ homeDir, env: process.env }) : null;
  let bootstrapStatus = "available";
  let runtime = windowsRuntime ? null : await ensureStudioDesktopRuntime({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    homeDir,
    identity: stableIdentity ? "stable" : "preview",
    env: process.env,
    onProgress: reportDesktopSetup
  }).catch(error => {
    bootstrapStatus = "framework_bootstrap_failed";
    reportDesktopSetup({ stage: desktopSetupSnapshot?.stage ?? 'preparing_framework', status: 'failed',
      source: desktopSetupSnapshot?.source ?? 'network' });
    console.warn("[OPL:bootstrap] " + JSON.stringify(desktopBootstrapFailure(error)));
    return null;
  });
  let nodeHost = windowsRuntime ? null : await ensureDesktopHostNode({ runtime, resourcesPath: process.resourcesPath, homeDir, env: runtime?.env ?? process.env });
  let runtimeEnvironment = nodeHost ? { ...(runtime?.env ?? process.env),
    PATH: [path.dirname(nodeHost.command), (runtime?.env ?? process.env).PATH ?? (runtime?.env ?? process.env).Path].filter(Boolean).join(path.delimiter)
  } : process.env;
  const activationEnvironment = resolveDesktopRuntimeEnvironment({
    env: {
      ...runtimeEnvironment,
      OPL_STATE_DIR: runtimeEnvironment.OPL_STATE_DIR?.trim() || canonicalStateDir
    },
    homeDir,
    skipEnginePinning: true,
    resourcesPath: process.resourcesPath
  });
  // These pre-Host owner CLI processes have no loaded runtime consumers yet.
  // Give the live Host its stable process identity only after activation.
  delete activationEnvironment.OPL_APP_PROCESS_INSTANCE_ID;
  const managedUpdatesEnabled = bootstrapStatus === "available" && app.isPackaged && !updaterQualificationEnabled
    && process.env.OPL_STUDIO_MANAGED_UPDATES !== "0"
    && process.env.OPL_STUDIO_READ_ONLY !== "1" && process.env.OPL_NATIVE_WORKBENCH_READ_ONLY !== "1";
  let activationStatus = "disabled";
  let activatedCodexPath;
  let activatedAgyPath;
  let agyBackgroundPrewarmNeeded = false;
  if (app.isPackaged && !windowsRuntime && !updaterQualificationEnabled
    && process.env.OPL_STUDIO_READ_ONLY !== "1" && process.env.OPL_NATIVE_WORKBENCH_READ_ONLY !== "1") {
    const startupOpl = createOplPassthrough({ env: activationEnvironment, cwd: homeDir, candidateActionAllowlist: ["codex_install", "agy_install"] });
    try {
      ({ activationStatus, activatedCodexPath } = await prepareDesktopCodexRuntime({
        env: activationEnvironment, activatePending: managedUpdatesEnabled, refreshUpdates: managedUpdatesEnabled,
        firstInstall: officialProfileAdmission?.eligible === true && bootstrapStatus === "available",
        onProgress: reportDesktopSetup, opl: startupOpl
      }));
      ({
        activatedAgyPath,
        backgroundPrewarmNeeded: agyBackgroundPrewarmNeeded
      } = await prepareDesktopAgyRuntime({
        env: activationEnvironment,
        onProgress: reportDesktopSetup,
        opl: startupOpl
      }).catch((error) => {
        console.warn("[OPL:agy-seed] " + (error?.message ?? String(error)));
        return { activatedAgyPath: undefined, backgroundPrewarmNeeded: false };
      }));
    } finally { await startupOpl.close(); }
    if (runtime?.env.OPL_FULL_RUNTIME_HOME) {
      runtime = activateInstalledStudioRuntime({ homeDir, env: process.env, identity: stableIdentity ? "stable" : "preview" }) ?? runtime;
    }
    nodeHost = await ensureDesktopHostNode({ runtime, resourcesPath: process.resourcesPath, homeDir, env: runtime?.env ?? process.env });
    runtimeEnvironment = { ...(runtime?.env ?? process.env),
      PATH: [path.dirname(nodeHost.command), (runtime?.env ?? process.env).PATH ?? (runtime?.env ?? process.env).Path].filter(Boolean).join(path.delimiter)
    };
  }
  if (desktopSetupSnapshot?.status === 'running') reportDesktopSetup({ stage: 'checking_components' });
  const hostEnvironment = resolveDesktopRuntimeEnvironment({
    env: {
      ...runtimeEnvironment,
      OPL_STATE_DIR: runtimeEnvironment.OPL_STATE_DIR?.trim() || canonicalStateDir,
      OPL_DESKTOP_CARRIER: "1",
      OPL_APP_PROCESS_INSTANCE_ID: appProcessInstanceId
    },
    homeDir,
    activatedCodexPath,
    activatedAgyPath,
    resourcesPath: process.resourcesPath
  });
  hostEnvironment.OPL_APP_VERSION ??= packageMetadata.oplReleaseVersion ?? app.getVersion();
  if (app.isPackaged) {
    if (process.platform === "darwin" || process.platform === "win32") {
      hostEnvironment.OPL_DISABLE_DESKTOP_EMBEDDED_LINK_INTERNET = "1";
    }
    hostEnvironment.OPL_STUDIO_READ_ONLY ??= "0";
    hostEnvironment.OPL_OFFICIAL_PROFILE_RESOURCES = process.resourcesPath;
  }
  const fleetBridgeBootstrap = {
    isPackaged: app.isPackaged, resourcesPath: process.resourcesPath, homeDir,
    env: {
      ...hostEnvironment,
      ...(nodeHost?.command
        ? { OPL_FLEET_BRIDGE_NODE_BIN: nodeHost.command }
        : process.platform === "win32"
          ? { OPL_FLEET_BRIDGE_NODE_BIN: process.execPath, OPL_FLEET_BRIDGE_NODE_IS_ELECTRON: "1" }
          : {})
    }
  };
  const fleetBridgeSetup = ensureBundledFleetBridge(fleetBridgeBootstrap).then(result => {
    if (result.status === "failed") console.warn("[OPL:fleet-bridge-bootstrap]", result.reason);
    return result;
  }).catch(error => console.warn("[OPL:fleet-bridge-bootstrap]", error.message));
  hostEnvironment.OPL_STUDIO_LOG_ROOT = app.getPath("logs");
  hostEnvironment.OPL_STUDIO_DATA_ROOT = app.getPath("userData");
  hostEnvironment.OPL_STUDIO_CACHE_ROOT = path.join(app.getPath("userData"), "Cache");
  const hostOptions = {
    workspaceRoot: desktopCodexWorkspaceRoot(),
    env: hostEnvironment,
    candidateActionAllowlist: [
      "workspace_root_set", "codex_install", "agy_install", "agy_import",
      "engine_preferences_set", "engines_check_updates",
      "settings_apply_opl_packages", "agent_package_update", "agent_package_repair"
    ],
    channelBindingFile: path.join(app.getPath("userData"), "channel-transport-bindings.json"),
    platform: {
      installFleetBridge: async () => {
        await fleetBridgeSetup;
        return ensureBundledFleetBridge({ ...fleetBridgeBootstrap, userRequested: true });
      },
      ...(process.platform === "win32" ? {
        readFleetBridgeStatus: async () => {
          await fleetBridgeSetup;
          return readWindowsFleetBridgeStatus(fleetBridgeBootstrap);
        },
        setFleetBridgeLinkEnabled: async ({ enabled } = {}) => {
          await fleetBridgeSetup;
          return setWindowsFleetBridgeLinkEnabled({ ...fleetBridgeBootstrap, enabled });
        },
        openFleetBridge: async ({ showPanel = true } = {}) => {
          await fleetBridgeSetup;
          return openWindowsFleetBridge({ ...fleetBridgeBootstrap, showPanel });
        }
      } : {}),
      accessWorkspacePath: async ({ path: filePath, action }) => {
        if (action === "reveal") {
          shell.showItemInFolder(filePath);
          return;
        }
        const failure = await shell.openPath(filePath);
        if (failure) throw new Error(failure);
      },
      pickFiles: async () => {
        const result = await dialog.showOpenDialog({ properties: ["openFile", "multiSelections"] });
        return result.canceled ? [] : result.filePaths.map((filePath) => ({
          kind: /\.(png|jpe?g|gif|webp|bmp|tiff?)$/i.test(filePath) ? "image" : "file",
          name: path.basename(filePath),
          path: filePath,
          previewUrl: pathToFileURL(filePath).href
        }));
      },
      pickDirectory: async () => {
        const result = await dialog.showOpenDialog({ properties: ["openDirectory", "createDirectory"] });
        const directory = result.filePaths[0];
        return result.canceled || !directory
          ? []
          : [{ kind: "folder", name: path.basename(directory), path: directory }];
      },
      classifyInputPaths: async ({ paths = [] } = {}) => {
        const inputs = [];
        for (const filePath of paths) {
          if (typeof filePath !== "string" || !path.isAbsolute(filePath)) continue;
          const metadata = await fs.promises.stat(filePath);
          inputs.push({
            kind: metadata.isDirectory() ? "folder" : /\.(png|jpe?g|gif|webp|bmp|tiff?)$/i.test(filePath) ? "image" : "file",
            name: path.basename(filePath),
            path: filePath,
            ...(metadata.isFile() ? { previewUrl: pathToFileURL(filePath).href } : {})
          });
        }
        return inputs;
      },
      releaseInputs: async () => undefined,
      notifyCompletion: async ({ threadId, title, body } = {}) => {
        if (!Notification.isSupported() || (mainWindow?.isVisible() && mainWindow.isFocused())) return;
        const notification = new Notification({ title: title || "One Person Lab", body: body || "Task completed" });
        notification.on("click", () => {
          if (!mainWindow || mainWindow.isDestroyed()) createWindow();
          mainWindow?.show();
          mainWindow?.focus();
          if (threadId) sendDesktopRendererEvent("desktop/open-thread", { threadId });
        });
        notification.show();
      }
    },
    carrierDiagnostics: {
      read: async () => ({
        schema: "opl_app_carrier_diagnostics.v1",
        owner: "one-person-lab-app_desktop_host",
        carrier: "electron_desktop",
        status: "available",
        frameworkBootstrapStatus: bootstrapStatus,
        frameworkActivationStatus: activationStatus,
        application: { systemInfo: { logDir: app.getPath("logs"), platform: process.platform, arch: process.arch } },
        setLogDirectorySupported: true
      }),
      openLogDirectory: async () => { const error = await shell.openPath(app.getPath("logs")); if (error) throw new Error(error); return { accepted: true }; },
      setLogDirectory: (request) => appLogDirectory.setLogDirectory(request)
    },
    nativeUpdater: updater
  };
  core = windowsRuntime ? await createWindowsGuestHost({
      onProgress: reportWindowsSetup,
    ...hostOptions, windowsRuntime, resourcesPath: process.resourcesPath,
    userDataPath: app.getPath("userData"), version: hostEnvironment.OPL_APP_VERSION,
    instanceId: appProcessInstanceId
  }) : await createLocalNodeHost({ ...hostOptions, nodeExecutable: nodeHost.command, hostLogPath: path.join(app.getPath("logs"), "host-failure.json") });

  core.on("event", (event) => {
    if (event?.method && (
      event.method === "thread/started"
      || event.method === "turn/started"
      || event.method === "turn/completed"
      || event.method === "host/app-state-changed"
      || event.method === "host/availability"
    )) {
      oplAppBridge?.invalidateActivity?.();
    }
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send("opl:event", event);
    }
  });
  if (desktopSetupSnapshot?.status === 'running') reportDesktopSetup({ stage: 'ready', status: 'completed' });
  if (officialProfileAdmission && bootstrapStatus === "available") {
    // The packaged App may run under Electron without a system Node binary.
    // Use the exact managed Node selected by runtime bootstrap.
    const officialNodeCommand = core.nodeHostIdentity.command;
    const officialOptions = {
      admission: officialProfileAdmission, resourcesPath: process.resourcesPath,
      env: { ...hostEnvironment, OPL_STATE_DIR: officialProfileAdmission.stateDir },
      nodeCommand: officialNodeCommand,
      onProgress: progress => reportDesktopSetup({ ...progress, source: runtime?.env?.OPL_FULL_RUNTIME_HOME ? 'bundled' : 'network' }),
      logEvent: (event) => console.warn("[OPL:official-profile] " + JSON.stringify(event))
    };
    core.applyOfficialProfileWhenReady = (initialize) => startOfficialProfileFirstInstall({
      ...officialOptions, readInitialize: async () => initialize, readinessTimeoutMs: 0
    });
    // The renderer may not have mounted yet when the desktop Host starts. A
    // pre-renderer readInitialize call can wait forever on that UI-owned
    // surface, so use the already authoritative Framework state read to gate
    // the background first-install action.
    void startOfficialProfileFirstInstall({ ...officialOptions, readInitialize: () => core.invoke("readState", { profile: "fast" }) });
  }
  if (managedUpdatesEnabled) {
    if (windowsRuntime) {
      try {
        const activation = await core.opl.runManagedUpdate("activate");
        activationStatus = activation.runtime_activation?.status ?? "unknown";
      } catch (error) {
        activationStatus = error.code ?? "failed";
      }
    }
    core.updateMaintenance = createManagedUpdateMaintenance({
      opl: core.opl,
      codex: core.codex,
      stateFile: path.join(app.getPath("userData"), "managed-update-maintenance.json"),
      checkAppUpdate: () => updater.perform("check"),
      checkFleetBridgeUpdate: process.platform === "win32"
        ? () => checkAndUpgradeWindowsFleetBridge(fleetBridgeBootstrap)
        : null,
      syncDshPlugins: () => core.invoke("syncAllDshPluginUpdates"),
      onStateChange: (state) => core.emit("event", {
        method: "host/managed-update", params: { ...state, activationStatus }
      })
    });
    await core.updateMaintenance.start();
    if (agyBackgroundPrewarmNeeded) {
      void core.opl?.executeAction?.({ actionId: "agy_install", dryRun: false, payload: { confirmed: true } }).catch(() => undefined);
    }
  } else if (updater.snapshot().supported && !updaterQualificationEnabled) {
    void updater.perform("check").catch(() => undefined);
  }
  if (windowsRuntime && process.env.OPL_STUDIO_READ_ONLY !== "1" && process.env.OPL_NATIVE_WORKBENCH_READ_ONLY !== "1") {
    try {
      const startup = await core.opl.runStartupMaintenance();
      console.warn("[OPL:startup] " + JSON.stringify({ status: startup.system_action?.status }));
    } catch (error) {
      console.warn("[OPL:startup] " + JSON.stringify({ status: error.code ?? "failed" }));
    }
  }
  return { core, desktopUpdater: updater };
}

async function desktopHost(appLogDirectory, { retry = false } = {}) {
  const closing = desktopHostClosing;
  if (closing) {
    await closing;
    if (desktopHostClosing === closing) desktopHostClosing = undefined;
  }
  if (retry && desktopHostPromise) {
    const previous = desktopHostPromise;
    desktopHostPromise = undefined;
    try {
      const active = await previous;
      await active.core.close();
    } catch {
      // A failed bootstrap has no live Host to dispose.
    }
    hostCore = undefined;
    desktopUpdater = undefined;
  }
  desktopHostPromise ??= createDesktopHost(appLogDirectory).then((desktopHost) => {
    hostCore = desktopHost.core;
    desktopUpdater = desktopHost.desktopUpdater;
    desktopHost.core.once("disconnected", () => {
      if (quittingApplication || installingUpdate) return;
      if (hostCore !== desktopHost.core) return;
      // Future calls boot a fresh Host. The failed request is never replayed.
      desktopHostPromise = undefined;
      hostCore = undefined;
      desktopUpdater = undefined;
      desktopHostClosing = desktopHost.core.close().catch(() => {});
    });
    return desktopHost;
  }).catch(error => {
    if (desktopSetupSnapshot?.status === 'running') reportDesktopSetup({ stage: desktopSetupSnapshot.stage, status: 'failed' });
    throw error;
  });
  return await desktopHostPromise;
}

app.whenReady().then(async () => {
  if (nativeAccessibilityQualificationEnabled) {
    app.setAccessibilitySupportEnabled(true);
  }
  if (installingPreviewHandoff) {
    const transactionRoot = process.argv[installerIndex + 1];
    const sourcePid = Number(process.argv[installerIndex + 2]);
    const allowedRoot = path.join(app.getPath("appData"), "opl-studio", "handoff");
    if (!transactionRoot || path.dirname(fs.realpathSync(transactionRoot)) !== fs.realpathSync(allowedRoot)
      || !/^[0-9a-f]{64}$/.test(path.basename(transactionRoot)) || !Number.isSafeInteger(sourcePid) || sourcePid < 1) throw new Error("invalid_preview_install_request");
    const deadline = Date.now() + 120_000;
    while (true) {
      try { process.kill(sourcePid, 0); }
      catch (error) { if (error.code === "ESRCH") break; throw error; }
      if (Date.now() >= deadline) throw new Error("preview_exit_timeout");
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    // Acquiring the preserved userData singleton also excludes a legacy App writer.
    while (!app.requestSingleInstanceLock()) {
      const choice = await dialog.showMessageBox({ type: "info", title: "One Person Lab", message: "请退出正在运行的 One Person Lab，升级会保留当前任务与数据。", detail: "Quit the running One Person Lab app, then continue the upgrade.", buttons: ["继续 / Continue", "稍后 / Later"], cancelId: 1 });
      if (choice.response === 1) { app.exit(0); return; }
    }
    const installed = commitPreparedTarget({ transactionRoot, selfBundle:path.resolve(process.execPath,"../../.."), targetUserDataRoot:app.getPath("userData") });
    app.releaseSingleInstanceLock();
    const launchError = await shell.openPath(installed.appPath);
    if (launchError) throw new Error(`handoff_target_launch_failed: ${launchError}`);
    app.exit(0); return;
  }
  if (app.isPackaged && !app.requestSingleInstanceLock({ deepLinkPayload: extractDeepLinkPayloadFromArgv(process.argv, deepLinkPolicy) })) { app.exit(0); return; }
  if (app.isPackaged && stableIdentity) app.setAsDefaultProtocolClient("opl");
  // The live accessibility lane must exercise the workbench window itself. A
  // Preview package normally enters its terminal Stable handoff first; keep
  // that product path intact and bypass it only for the explicit qualification
  // mode that owns the window readiness assertion.
  const previewHandoffForQualification = process.env.OPL_DESKTOP_ACCESSIBILITY_QUALIFICATION === "1"
    && process.env.OPL_DESKTOP_SKIP_PREVIEW_HANDOFF === "1";
  const previewPlan = !stableIdentity && !previewHandoffForQualification && process.platform === "darwin"
    ? packagedPreviewPlan(process.resourcesPath, app.isPackaged) : null;
  if (previewPlan) {
    terminalPreviewBridge = true;
    const progress = new BrowserWindow({ width:620,height:300,resizable:false,...(process.platform === "darwin" ? { titleBarStyle:"hiddenInset" } : {}),webPreferences:{ sandbox:true,nodeIntegration:false,contextIsolation:true } });
    await progress.loadFile(path.join(desktopRoot,"migration.html"));
    try {
      await runPreviewHandoff({ app,plan:previewPlan });
      app.exit(0);
    } catch (error) {
      console.warn("[OPL:preview-handoff]", error.message, error.cause?.code ?? "");
      await dialog.showMessageBox(progress,{ type:"error",title:"One Person Lab",message:"自动升级未完成，原应用和数据已保留。重新打开 Preview 可自动重试。",detail:String(error.message),buttons:["关闭 / Close"] });
      app.exit(1);
    }
    return;
  }
  if (stableIdentity) {
    importedHandoff = await importPendingHandoff({ app });
  }
  const appLogDirectory = createAppLogDirectoryController({ electronApp: app });
  await appLogDirectory.restore();
  protocol.handle("opl-client", createClientModuleResourceHandler(async (method, payload) => {
    if (quittingApplication) throw new Error("Application is closing");
    const activeHost = await desktopHost(appLogDirectory);
    return activeHost.core.invoke(method, payload);
  }));
  // Native material follows only the trusted main document's theme preference.
  ipcMain.on("opl:native-theme-source", (event, source) => {
    const owner = mainWindow;
    if (owner === null || owner === undefined || event.sender !== owner.webContents
      || event.senderFrame !== owner.webContents.mainFrame || !trustedRendererUrl(event.senderFrame.url)) return;
    if (source === "light" || source === "dark" || source === "system") nativeTheme.themeSource = source;
    if (source === "light" || source === "dark" || source === "system") {
      persistThemeSource(source);
      windowBackdropRefreshers.get(owner)?.();
    }
  });
  ipcMain.handle("opl:invoke", async (event, request) => {
    if (quittingApplication) throw new Error("Application is closing");
    if (!trustedRendererUrl(event.senderFrame.url)) {
      throw new Error("Untrusted renderer cannot invoke the OPL host");
    }
    if (request?.method === 'readDesktopSetupStatus') return desktopSetupSnapshot;
    if (request?.method === "readPendingDeepLinks") return deepLinks.takePending();
    if (request?.method === "restartNativeApp") {
      return performDesktopRestart({
        desktopUpdater,
        hostCore,
        prepareShutdown: async () => {
          quittingApplication = true;
          await oplAppBridge?.close();
          await hostCore?.close();
          ipcMain.removeHandler("opl:invoke");
          installingUpdate = true;
        },
        relaunchApp: () => app.relaunch(),
        quitApp: () => app.quit()
      });
    }
    if (request?.method === "reloadRenderer") {
      const target = event.sender && !event.sender.isDestroyed()
        ? event.sender
        : (mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null);
      const maintenance = target === mainWindow?.webContents ? hostCore?.updateMaintenance : undefined;
      return scheduleRendererReload(target, maintenance);
    }
    const updateOperation = {
      readNativeAppUpdateStatus: "status", checkNativeAppUpdate: "check",
      applyNativeAppUpdate: "apply"
    }[request?.method];
    if (updateOperation && desktopUpdater) return desktopUpdater.perform(updateOperation);
    const retry = request?.method === "retryDesktopHost";
    const activeHost = await desktopHost(appLogDirectory, { retry });
    if (retry) return { status: "ready" };
    const result = await activeHost.core.invoke(request?.method, request?.payload ?? {});
    if (["readTeamBots", "executeTeamBot", "readSuperagent", "executeSuperagent"].includes(request?.method)) {
      await refreshWorkbenchEmbedTargets(activeHost.core);
    }
    if (request?.method === "readInitialize") void activeHost.core.applyOfficialProfileWhenReady?.(result);
    return result;
  });
  const persistedThemeSource = readPersistedThemeSource();
  if (persistedThemeSource) nativeTheme.themeSource = persistedThemeSource;
  createWindow();
  void desktopHost(appLogDirectory).then(async (activeHost) => {
    if (importedHandoff) {
      // Read real owners after storage import; failure keeps the source and backup.
      const state = await activeHost.core.invoke("readState", { profile:"fast" });
      const threads = await activeHost.core.invoke("listThreads", {});
      if ((state?.readback?.exitCode ?? state?.readback?.status) !== 0
        || !state?.app_state?.app_state?.surface_kind || !Array.isArray(threads?.data)
        || activeHost.core.codex.capabilities().available !== true) {
        throw new Error("handoff_owner_readback_incomplete");
      }
      atomicJson(path.join(app.getPath("userData"),"handoff",`${importedHandoff.digest}.owner-readback.json`), {
        schema:"opl_shell_handoff_owner_readback.v1", digest:importedHandoff.digest,
        version:app.getVersion(), frameworkRead:true, canonicalThreadDirectoryRead:true,
        sharedStateCopied:false, sourceRetained:true
      });
    }
    desktopTray = await createDesktopTray({
      electron: { app, dialog, Menu, nativeImage, Tray },
      repositoryRoot,
      resourcesPath: process.resourcesPath,
      isPackaged: app.isPackaged,
      invokeHost: (method, payload) => activeHost.core.invoke(method, payload),
      checkForUpdates: async () => {
        const [desktopResult, pluginResult, stateResult] = await Promise.allSettled([
          activeHost.desktopUpdater.perform("check"),
          activeHost.core.invoke("readDshPluginUpdates"),
          activeHost.core.invoke("readState", { profile: "fast" })
        ]);
        const desktop = desktopResult.status === "fulfilled"
          ? desktopResult.value
          : { schema: "opl_native_app_updater.v1", supported: false, state: "error", message: String(desktopResult.reason) };
        const plugins = pluginResult.status === "fulfilled" ? pluginResult.value?.plugins ?? {} : {};
        const pluginUpdatesCount = Object.values(plugins).filter((item) => item?.state === "update_available").length;
        const agentPackages = stateResult.status === "fulfilled"
          ? stateResult.value?.app_state?.app_state?.agent_packages ?? stateResult.value?.app_state?.agent_packages ?? {}
          : {};
        const entries = Array.isArray(agentPackages?.directory?.entries) ? agentPackages.directory.entries : [];
        const softwareUpdatesCount = entries.filter((entry) => entry?.installed === true && entry?.package_currentness === "update_available").length;
        const maintenanceSnapshot = activeHost.core.updateMaintenance?.snapshot?.();
        const restartRequired = Boolean(desktop.restartRequired || maintenanceSnapshot?.packageRestartRequired || maintenanceSnapshot?.dshPluginRestartRequired);
        if (pluginUpdatesCount > 0 && activeHost.core.updateMaintenance) {
          void activeHost.core.updateMaintenance.runNow().catch(() => undefined);
        }
        return {
          ...desktop,
          pluginCheckOk: pluginResult.status === "fulfilled",
          pluginUpdatesCount,
          softwareUpdatesCount,
          restartRequired
        };
      },
      getWindow: () => mainWindow,
      sendRendererEvent: sendDesktopRendererEvent,
      restart: restartApplication,
      quit: quitApplication
    });
    if (quittingApplication) {
      desktopTray?.destroy();
      desktopTray = null;
      return;
    }
    if (process.platform === "darwin" && desktopTray) {
      oplAppBridge = createOplAppBridge({
        invokeHost: async (method, payload) => (await desktopHost(appLogDirectory)).core.invoke(method, payload),
        getWindow: () => mainWindow,
        actions: desktopTray.actions,
        onCooperationChanged: yieldTray => desktopTray?.setSuppressed(yieldTray)
      });
    }
  }).catch(() => undefined);
  app.on("activate", () => {
    if (!mainWindow || mainWindow.isDestroyed()) createWindow();
    else {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}).catch(error => {
  dialog.showErrorBox("One Person Lab", `应用启动未完成，原有数据已保留。\n${error.message}`);
  app.exit(1);
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", (event) => {
  quittingApplication = true;
  if (installingUpdate || terminalPreviewBridge || installingPreviewHandoff) return;
  if (!shutdown.exitAllowed) void shutdown.request(event);
});

if (typeof process.send === "function") {
  process.on("message", async (message) => {
    if (message?.type === "opl-desktop-smoke-quit") app.quit();
    if (message?.type === "opl-desktop-update-qualification" && updaterQualificationEnabled) {
      if (!["status", "check", "apply", "restart"].includes(message.operation)) return;
      try {
        const result = await performDesktopUpdaterQualification(desktopHostPromise, message.operation);
        process.send?.({ type: "opl-desktop-update-qualification-result", operation: message.operation, result });
      } catch (error) {
        process.send?.({
          type: "opl-desktop-update-qualification-result",
          operation: message.operation,
          error: error?.message ?? String(error)
        });
      }
    }
  });
}
