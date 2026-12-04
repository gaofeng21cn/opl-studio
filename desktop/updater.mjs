import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SHELL_FINGERPRINT_PATTERN = /^sha256:[0-9a-f]{64}$/;
const patchedProviders = new WeakSet();

function normalizeShellFingerprint(value) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return SHELL_FINGERPRINT_PATTERN.test(trimmed) ? trimmed : undefined;
}

export function decodeDisplayVersionFromMachineVersion(machineVersion) {
  if (typeof machineVersion !== "string" || !machineVersion.trim()) return undefined;
  const raw = machineVersion.trim();
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-(nightly|preview)\.(\d+))?$/.exec(raw);
  if (!match) return raw;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const encodedPatch = Number(match[3]);
  const preKind = match[4] ?? null;
  const preNum = match[5] !== undefined ? Number(match[5]) : null;
  if (encodedPatch < 100) return raw;

  const day = Math.floor(encodedPatch / 100);
  const slot = encodedPatch % 100;
  const dateBase = `${year}.${month}.${day}`;

  if (preKind === "nightly") {
    const rev = preNum !== null && slot === 91 ? preNum - 1 : preNum;
    return rev && rev > 0 ? `${dateBase}-nightly.r${rev}` : `${dateBase}-nightly`;
  }
  if (preKind === "preview" && preNum !== null && preNum > 0) {
    return `${dateBase}-preview.r${preNum}`;
  }
  const revision = slot >= 91 ? slot - 91 : slot >= 90 ? slot - 90 : slot;
  return revision > 0 ? `${dateBase}-r${revision}` : dateBase;
}

export function resolveOplBlockMapUrls(
  baseUrl,
  { oldVersion, newVersion, oldReleaseVersion, oldBlockMapFileBaseUrl = null } = {}
) {
  const targetUrl = baseUrl instanceof URL ? baseUrl : new URL(String(baseUrl));
  const newBlockMapUrl = new URL(`${targetUrl.pathname}.blockmap`, targetUrl);
  const oldBase = oldBlockMapFileBaseUrl ? new URL(String(oldBlockMapFileBaseUrl)) : targetUrl;
  const effectiveOldDisplay = typeof oldReleaseVersion === "string" && oldReleaseVersion.trim()
    ? oldReleaseVersion.trim().replace(/^v/, "")
    : decodeDisplayVersionFromMachineVersion(oldVersion);

  const ghReleaseAsset = /^(.*\/releases\/download\/)v([^/]+)\/(One-Person-Lab-)(.+?)(-(?:mac|win|linux)-[^/]+)$/.exec(
    targetUrl.pathname
  );
  if (ghReleaseAsset && effectiveOldDisplay) {
    const [, prefix, , assetPrefix, , platformSuffix] = ghReleaseAsset;
    const oldPathname = `${prefix}v${effectiveOldDisplay}/${assetPrefix}${effectiveOldDisplay}${platformSuffix}.blockmap`;
    return [new URL(oldPathname, oldBase), newBlockMapUrl];
  }

  const escapedNew = typeof newVersion === "string" && newVersion
    ? newVersion.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    : "";
  const replacedPath = escapedNew && typeof oldVersion === "string" && oldVersion
    ? targetUrl.pathname.replace(new RegExp(escapedNew, "g"), oldVersion)
    : targetUrl.pathname;
  if (replacedPath !== targetUrl.pathname) {
    return [new URL(`${replacedPath}.blockmap`, oldBase), newBlockMapUrl];
  }

  const genericAsset = /^(.*\/One-Person-Lab-)(.+?)(-(?:mac|win|linux)-[^/]+)$/.exec(targetUrl.pathname);
  if (genericAsset && effectiveOldDisplay) {
    const [, prefix, , suffix] = genericAsset;
    return [new URL(`${prefix}${effectiveOldDisplay}${suffix}.blockmap`, oldBase), newBlockMapUrl];
  }

  return [new URL(`${replacedPath}.blockmap`, oldBase), newBlockMapUrl];
}

function installProviderBlockMapResolver(provider, { installedVersion, installedReleaseVersion }) {
  if (!provider || typeof provider !== "object" || typeof provider.getBlockMapFiles !== "function") return;
  if (patchedProviders.has(provider)) return;
  patchedProviders.add(provider);
  provider.getBlockMapFiles = (baseUrl, oldVersion, newVersion, oldBlockMapFileBaseUrl = null) =>
    resolveOplBlockMapUrls(baseUrl, {
      oldVersion: oldVersion ?? installedVersion,
      newVersion,
      oldReleaseVersion: installedReleaseVersion,
      oldBlockMapFileBaseUrl
    });
}

const baseState = (currentVersion, shellFingerprint) => ({
  schema: "opl_native_app_updater.v1",
  owner: "one-person-lab-app_desktop_host",
  host: "electron",
  supported: true,
  state: "idle",
  ...(currentVersion ? { currentVersion } : {}),
  ...(shellFingerprint ? { shellFingerprint } : {}),
  restartRequired: false
});

function pathIsInside(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export function configureDesktopUpdaterQualificationState({
  electronApp,
  stateRoot,
  tempRoot = os.tmpdir()
}) {
  if (!stateRoot) return false;
  if (!path.isAbsolute(stateRoot)) {
    throw new Error("Desktop updater qualification state must use an absolute system-temp path");
  }
  const requestedTempRoot = path.resolve(tempRoot);
  const requestedStateRoot = path.resolve(stateRoot);
  if (!pathIsInside(requestedTempRoot, requestedStateRoot)) {
    throw new Error("Desktop updater qualification state must stay inside the system temp directory");
  }
  fs.mkdirSync(requestedStateRoot, { recursive: true });
  const realTempRoot = fs.realpathSync.native(tempRoot);
  const realStateRoot = fs.realpathSync.native(requestedStateRoot);
  if (!pathIsInside(realTempRoot, realStateRoot)) {
    throw new Error("Desktop updater qualification state resolves outside the system temp directory");
  }
  for (const name of ["userData", "sessionData", "logs", "crashDumps"]) {
    const directory = path.join(realStateRoot, name);
    fs.mkdirSync(directory, { recursive: true });
    electronApp.setPath(name, directory);
  }
  return true;
}

export function configureDesktopUpdaterQualification({ autoUpdater, feedUrl }) {
  if (!feedUrl) return false;
  const url = new URL(feedUrl);
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
  if (url.protocol !== "http:" || !loopback || url.username || url.password) {
    throw new Error("Desktop updater qualification requires a credential-free loopback HTTP feed");
  }
  autoUpdater.setFeedURL({ provider: "generic", url: url.href });
  autoUpdater.autoRunAppAfterInstall = false;
  return true;
}

export async function performDesktopUpdaterQualification(hostReady, operation) {
  const host = await hostReady;
  return host.desktopUpdater.perform(operation);
}

export function createDesktopUpdater({
  autoUpdater,
  isPackaged,
  updateConfigAvailable = true,
  currentVersion,
  currentReleaseVersion,
  currentShellFingerprint,
  buildKind,
  localBuildId,
  automatic = true,
  onStateChange = () => undefined,
  beforeRestart = async () => undefined
}) {
  const supported = isPackaged && updateConfigAvailable && buildKind !== "local-development";
  // Electron reports its own version when running an unpackaged source host.
  const installedVersion = isPackaged ? currentVersion : undefined;
  const installedReleaseVersion = isPackaged && typeof currentReleaseVersion === "string" && currentReleaseVersion.trim()
    ? currentReleaseVersion.trim()
    : undefined;
  const installedShellFingerprint = isPackaged ? normalizeShellFingerprint(currentShellFingerprint) : undefined;
  let lastSkippedShellEquivalentVersion = null;

  let state = supported
    ? baseState(installedVersion, installedShellFingerprint)
    : {
        ...baseState(installedVersion, installedShellFingerprint),
        supported: false,
        state: "unsupported",
        reasonCode: buildKind === "local-development" ? "local_development_updates_disabled" : isPackaged ? "desktop_update_config_unavailable" : "desktop_updater_requires_packaged_app"
      };

  state = { ...state, ...(buildKind ? { buildKind } : {}), ...(localBuildId ? { localBuildId } : {}), automatic };

  const update = (next) => {
    state = { ...state, ...next };
    onStateChange({ ...state });
  };

  if (supported) {
    const baseIsUpdateSupported = typeof autoUpdater.isUpdateSupported === "function"
      ? autoUpdater.isUpdateSupported.bind(autoUpdater)
      : null;
    if (installedShellFingerprint) {
      autoUpdater.isUpdateSupported = async (updateInfo) => {
        if (baseIsUpdateSupported && !(await Promise.resolve(baseIsUpdateSupported(updateInfo)))) {
          lastSkippedShellEquivalentVersion = null;
          return false;
        }
        const remoteShellFp = normalizeShellFingerprint(updateInfo?.oplShellFingerprint);
        if (remoteShellFp && remoteShellFp === installedShellFingerprint) {
          lastSkippedShellEquivalentVersion = typeof updateInfo?.version === "string" ? updateInfo.version : null;
          return false;
        }
        lastSkippedShellEquivalentVersion = null;
        return true;
      };
    }

    // Installation is requested after the Host has finished its normal shutdown.
    autoUpdater.autoDownload = automatic;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.on("checking-for-update", () => {
      lastSkippedShellEquivalentVersion = null;
      update({ state: "checking", operation: "check", shellEquivalentSkipped: undefined, skippedTargetVersion: undefined });
    });
    autoUpdater.on("update-not-available", (info) => {
      const remoteShellFp = normalizeShellFingerprint(info?.oplShellFingerprint);
      const skippedByShell = Boolean(
        installedShellFingerprint
        && ((lastSkippedShellEquivalentVersion && lastSkippedShellEquivalentVersion === info?.version)
          || (remoteShellFp && remoteShellFp === installedShellFingerprint && info?.version && info.version !== installedVersion))
      );
      update({
        state: "not_available",
        operation: "check",
        targetVersion: info?.version,
        restartRequired: false,
        shellEquivalentSkipped: skippedByShell || undefined,
        skippedTargetVersion: skippedByShell ? info?.version : undefined
      });
    });
    autoUpdater.on("update-available", (info) => {
      const remoteShellFp = normalizeShellFingerprint(info?.oplShellFingerprint);
      if (installedShellFingerprint && remoteShellFp && remoteShellFp === installedShellFingerprint) {
        update({
          state: "not_available",
          operation: "check",
          targetVersion: info?.version,
          restartRequired: false,
          shellEquivalentSkipped: true,
          skippedTargetVersion: info?.version
        });
        return;
      }
      installProviderBlockMapResolver(autoUpdater.updateInfoAndProvider?.provider, {
        installedVersion,
        installedReleaseVersion
      });
      update({
        state: "available",
        operation: "check",
        targetVersion: info?.version,
        restartRequired: false,
        shellEquivalentSkipped: undefined,
        skippedTargetVersion: undefined
      });
    });
    autoUpdater.on("download-progress", (progress) => update({
      state: "downloading",
      operation: "apply",
      progressPercent: progress?.percent
    }));
    autoUpdater.on("update-downloaded", (info) => update({
      state: "downloaded",
      operation: "apply",
      targetVersion: info?.version ?? state.targetVersion,
      restartRequired: true
    }));
    autoUpdater.on("error", (error) => update({
      state: "error",
      errorCode: "desktop_updater_error",
      message: error?.message ?? String(error)
    }));
  }

  return {
    snapshot(operation = "status") {
      return { ...state, operation };
    },
    async perform(operation) {
      if (operation === "status") return this.snapshot(operation);
      if (!supported) return this.snapshot(operation);
      if (operation === "check") {
        if (["checking", "downloading", "downloaded", "installing"].includes(state.state)) return this.snapshot(operation);
        update({ state: "checking", operation });
        try {
          await autoUpdater.checkForUpdates();
        } catch (error) {
          update({ state: "error", errorCode: "desktop_updater_error", message: error?.message ?? String(error) });
          throw error;
        }
        return this.snapshot(operation);
      }
      if (operation === "apply") {
        if (state.state !== "available") {
          return { ...this.snapshot(operation), accepted: false, reasonCode: "update_not_available" };
        }
        installProviderBlockMapResolver(autoUpdater.updateInfoAndProvider?.provider, {
          installedVersion,
          installedReleaseVersion
        });
        update({ state: "downloading", operation });
        try {
          await autoUpdater.downloadUpdate();
        } catch (error) {
          update({ state: "error", errorCode: "desktop_updater_error", message: error?.message ?? String(error) });
          return { ...this.snapshot(operation), accepted: false };
        }
        return { ...this.snapshot(operation), accepted: state.state === "downloaded" };
      }
      if (operation === "restart" || operation === "installOnQuit") {
        if (state.state !== "downloaded") {
          return { ...this.snapshot(operation), accepted: false, reasonCode: "downloaded_update_required" };
        }
        try {
          if (await beforeRestart({ quitting: operation === "installOnQuit" }) === false) {
            return { ...this.snapshot(operation), accepted: false, reasonCode: "app_server_busy" };
          }
        } catch {
          update({
            state: "error",
            operation,
            restartRequired: true,
            errorCode: "desktop_restart_preparation_failed"
          });
          return { ...this.snapshot(operation), accepted: false };
        }
        update({ state: "installing", operation, restartRequired: true, errorCode: undefined });
        autoUpdater.autoRunAppAfterInstall = operation !== "installOnQuit";
        setImmediate(() => autoUpdater.quitAndInstall(true, operation !== "installOnQuit"));
        return { ...this.snapshot(operation), accepted: true };
      }
      return { ...this.snapshot(operation), accepted: false, reasonCode: "unsupported_update_operation" };
    }
  };
}
