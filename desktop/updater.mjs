import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_DESKTOP_MIRROR_ORIGIN = "https://dl.medopl.com";
const DEFAULT_DESKTOP_PROBE_BYTES = 512 * 1024;
const DEFAULT_DESKTOP_PROBE_TIMEOUT_MS = 3_500;
const DEFAULT_DESKTOP_PROBE_EARLY_GRACE_MS = 800;
const DEFAULT_DESKTOP_PROBE_EARLY_MIN_BPS = 2_000_000;
const DISABLED_MIRROR_VALUES = new Set(["off", "none", "direct", "false", "0"]);
const LOOPBACK_MIRROR_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const SIMPLE_APP_UPDATE_KEYS = new Set([
  "provider",
  "owner",
  "repo",
  "host",
  "channel",
  "updaterCacheDirName"
]);

export function parseSimpleAppUpdateConfig(rawYaml) {
  if (typeof rawYaml !== "string" || !rawYaml.trim()) return null;
  const config = {};
  for (const rawLine of rawYaml.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^([A-Za-z0-9_]+)\s*:\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    const [, key, rawValue] = match;
    if (!SIMPLE_APP_UPDATE_KEYS.has(key)) continue;
    const unquoted = rawValue.replace(/^(['"])(.*)\1$/, "$2").trim();
    if (unquoted) config[key] = unquoted;
  }
  return config.provider ? config : null;
}

function normalizeDesktopMirrorOrigin(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || DISABLED_MIRROR_VALUES.has(trimmed.toLowerCase())) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) return null;
  const isLoopbackHttp = parsed.protocol === "http:" && LOOPBACK_MIRROR_HOSTS.has(parsed.hostname);
  if (parsed.protocol !== "https:" && !isLoopbackHttp) return null;
  return parsed.origin;
}

function isPrereleaseDesktopVersion(currentVersion, currentReleaseVersion) {
  if (typeof currentVersion === "string" && currentVersion.includes("-")) return true;
  if (typeof currentReleaseVersion === "string" && /-(?:nightly|preview|alpha|beta|rc)\b/i.test(currentReleaseVersion)) {
    return true;
  }
  return false;
}

export function resolveDesktopMirrorFeedUrl({
  mirrorOrigin,
  env = process.env,
  releaseChannel,
  currentVersion,
  currentReleaseVersion,
  qualificationEnabled = false,
  allowPrerelease = false,
  fallbackFeedConfig = null
} = {}) {
  if (qualificationEnabled || releaseChannel !== "stable" || allowPrerelease) return null;
  if (isPrereleaseDesktopVersion(currentVersion, currentReleaseVersion)) return null;
  if (fallbackFeedConfig) {
    if (
      fallbackFeedConfig.provider !== "github"
      || fallbackFeedConfig.owner !== "gaofeng21cn"
      || fallbackFeedConfig.repo !== "one-person-lab-app"
    ) {
      return null;
    }
  }
  const envMirror = typeof env?.OPL_MIRROR_BASE_URL === "string" && env.OPL_MIRROR_BASE_URL.trim()
    ? env.OPL_MIRROR_BASE_URL
    : DEFAULT_DESKTOP_MIRROR_ORIGIN;
  const rawOrigin = mirrorOrigin !== undefined ? mirrorOrigin : envMirror;
  const normalizedOrigin = normalizeDesktopMirrorOrigin(rawOrigin);
  if (!normalizedOrigin) return null;
  return `${normalizedOrigin}/app-releases/latest/`;
}

function computeDesktopProbeScoreBps(bytesRead, ttfbMs, bodyElapsedMs, expectedSizeBytes = 0) {
  if (bytesRead <= 0) return 0;
  const refBytes = expectedSizeBytes > 0 ? expectedSizeBytes : 80 * 1024 * 1024;
  const bodyBps = bytesRead / (Math.max(bodyElapsedMs, 1) / 1000);
  const estTotalSec = (Math.max(ttfbMs, 0) / 1000) + (refBytes / Math.max(bodyBps, 1));
  return Math.max(1, Math.round(refBytes / Math.max(estTotalSec, 0.001)));
}

export async function probeDesktopAssetThroughput(
  url,
  {
    fetchImpl = fetch,
    probeBytes = DEFAULT_DESKTOP_PROBE_BYTES,
    timeoutMs = DEFAULT_DESKTOP_PROBE_TIMEOUT_MS,
    expectedSizeBytes = 0,
    signal: externalSignal
  } = {}
) {
  const targetBytes = Math.max(
    1,
    expectedSizeBytes > 0 ? Math.min(probeBytes, expectedSizeBytes) : probeBytes
  );
  const minValidBytes = Math.max(1, Math.min(16 * 1024, targetBytes));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener("abort", onExternalAbort, { once: true });

  const startedAt = performance.now();
  let firstByteAt = 0;
  let bytesRead = 0;
  let reader = null;
  try {
    const response = await fetchImpl(url, {
      headers: {
        "Accept-Encoding": "identity",
        Range: `bytes=0-${targetBytes - 1}`
      },
      signal: controller.signal
    });
    if (response.status !== 200 && response.status !== 206) {
      await response.body?.cancel().catch(() => {});
      return { ok: false, bytesRead: 0, ttfbMs: 0, bodyElapsedMs: 0, effectiveBps: 0 };
    }
    if (!response.body) {
      return { ok: false, bytesRead: 0, ttfbMs: 0, bodyElapsedMs: 0, effectiveBps: 0 };
    }
    reader = response.body.getReader();
    const activeReader = reader;
    controller.signal.addEventListener(
      "abort",
      () => { void activeReader.cancel().catch(() => {}); },
      { once: true }
    );
    while (bytesRead < targetBytes && !controller.signal.aborted) {
      const { done, value } = await activeReader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (firstByteAt === 0) firstByteAt = performance.now();
      bytesRead += Math.min(value.byteLength, targetBytes - bytesRead);
      if (bytesRead >= targetBytes) {
        void activeReader.cancel().catch(() => {});
        break;
      }
    }
    const doneAt = performance.now();
    const effectiveFirst = firstByteAt > 0 ? firstByteAt : doneAt;
    const ttfbMs = Math.max(0, effectiveFirst - startedAt);
    const bodyElapsedMs = Math.max(1, doneAt - effectiveFirst);
    const contentLen = Number(response.headers.get("content-length") ?? "");
    const shortFull = response.status === 200 && Number.isFinite(contentLen) && contentLen > 0 && contentLen <= targetBytes && bytesRead >= contentLen;
    const ok = !controller.signal.aborted && (bytesRead >= targetBytes || bytesRead >= minValidBytes || shortFull);
    const effectiveBps = ok ? computeDesktopProbeScoreBps(bytesRead, ttfbMs, bodyElapsedMs, expectedSizeBytes) : 0;
    return { ok, bytesRead, ttfbMs, bodyElapsedMs, effectiveBps };
  } catch {
    const doneAt = performance.now();
    const effectiveFirst = firstByteAt > 0 ? firstByteAt : doneAt;
    return {
      ok: false,
      bytesRead,
      ttfbMs: Math.max(0, effectiveFirst - startedAt),
      bodyElapsedMs: Math.max(1, doneAt - effectiveFirst),
      effectiveBps: 0
    };
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", onExternalAbort);
    await reader?.cancel().catch(() => {});
  }
}

export async function chooseFasterDesktopFeedSource({
  mirrorAssetUrl,
  githubAssetUrl,
  expectedSizeBytes = 0,
  fetchImpl = fetch,
  probeBytes = DEFAULT_DESKTOP_PROBE_BYTES,
  timeoutMs = DEFAULT_DESKTOP_PROBE_TIMEOUT_MS,
  earlyFinishGraceMs = DEFAULT_DESKTOP_PROBE_EARLY_GRACE_MS,
  earlyFinishMinBps = DEFAULT_DESKTOP_PROBE_EARLY_MIN_BPS,
  minGithubGainRatio = 1.25,
  minGithubBps = 500_000
}) {
  const raceController = new AbortController();
  let graceTimer = null;
  const triggerGrace = (sample) => {
    if (sample.ok && sample.effectiveBps >= earlyFinishMinBps && !graceTimer && !raceController.signal.aborted) {
      graceTimer = setTimeout(() => raceController.abort(), earlyFinishGraceMs);
      graceTimer.unref?.();
    }
  };
  const [mirror, github] = await Promise.all([
    probeDesktopAssetThroughput(mirrorAssetUrl, {
      fetchImpl,
      probeBytes,
      timeoutMs,
      expectedSizeBytes,
      signal: raceController.signal
    }).then((res) => {
      triggerGrace(res);
      return res;
    }),
    probeDesktopAssetThroughput(githubAssetUrl, {
      fetchImpl,
      probeBytes,
      timeoutMs,
      expectedSizeBytes,
      signal: raceController.signal
    }).then((res) => {
      triggerGrace(res);
      return res;
    })
  ]);
  if (graceTimer) clearTimeout(graceTimer);

  const githubWins =
    github.ok
    && (
      !mirror.ok
      || (github.effectiveBps >= minGithubBps && github.effectiveBps >= mirror.effectiveBps * minGithubGainRatio)
    );
  return {
    feedSource: githubWins ? "github_fallback" : "mirror",
    mirror,
    github
  };
}

export function resolveDesktopProbeUrls({ mirrorFeedUrl, fallbackFeedConfig, updateInfo }) {
  if (!mirrorFeedUrl || !fallbackFeedConfig || fallbackFeedConfig.provider !== "github") return null;
  const owner = fallbackFeedConfig.owner;
  const repo = fallbackFeedConfig.repo;
  if (!owner || !repo || !updateInfo || typeof updateInfo !== "object") return null;
  const rawAsset = (Array.isArray(updateInfo.files) && typeof updateInfo.files[0]?.url === "string" && updateInfo.files[0].url)
    || (typeof updateInfo.path === "string" ? updateInfo.path : "");
  if (!rawAsset) return null;
  const trimmedAsset = rawAsset.split("?")[0].split("#")[0];
  const fileName = trimmedAsset.includes("/") ? trimmedAsset.slice(trimmedAsset.lastIndexOf("/") + 1) : trimmedAsset;
  if (!fileName || fileName === "." || fileName === ".." || fileName.includes("\\")) return null;
  const rawVersion = typeof updateInfo.releaseName === "string" && updateInfo.releaseName.trim()
    ? updateInfo.releaseName.trim()
    : (typeof updateInfo.version === "string" ? decodeDisplayVersionFromMachineVersion(updateInfo.version) : "");
  if (!rawVersion) return null;
  const tag = rawVersion.startsWith("v") ? rawVersion : `v${rawVersion}`;
  let mirrorAssetUrl;
  try {
    mirrorAssetUrl = new URL(fileName, mirrorFeedUrl).href;
  } catch {
    return null;
  }
  const githubAssetUrl = `https://github.com/${owner}/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(fileName)}`;
  const size = Number(updateInfo.files?.[0]?.size ?? 0);
  return {
    mirrorAssetUrl,
    githubAssetUrl,
    expectedSizeBytes: Number.isFinite(size) && size > 0 ? size : 0
  };
}

function resolveFallbackFeedConfig({ fallbackFeedConfig, updateConfigPath, releaseChannel }) {
  if (fallbackFeedConfig && typeof fallbackFeedConfig === "object") {
    return { ...fallbackFeedConfig };
  }
  if (typeof updateConfigPath === "string" && updateConfigPath) {
    try {
      if (fs.existsSync(updateConfigPath)) {
        const parsed = parseSimpleAppUpdateConfig(fs.readFileSync(updateConfigPath, "utf8"));
        if (parsed) return parsed;
      }
    } catch {
      // Ignore transient read errors; fallback configuration stays null unless known stable.
    }
  }
  if (releaseChannel === "stable") {
    return {
      provider: "github",
      owner: "gaofeng21cn",
      repo: "one-person-lab-app"
    };
  }
  return null;
}

const SHELL_FINGERPRINT_PATTERN = /^sha256:[0-9a-f]{64}$/;
const patchedProviders = new WeakSet();

function normalizeShellFingerprint(value) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return SHELL_FINGERPRINT_PATTERN.test(trimmed) ? trimmed : undefined;
}

const PRE_V1_CALENDAR_MACHINE_RE = /^26\.(?:[1-9]|1[0-2])\.\d+(?:-(?:nightly|preview)\.\d+)?$/;
const SIMPLE_SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

export function isPreV1CalendarEpochVersion(version) {
  if (typeof version !== "string") return false;
  return PRE_V1_CALENDAR_MACHINE_RE.test(version.trim());
}

function compareSemverPrerelease(leftPre, rightPre) {
  const leftParts = leftPre.split(".");
  const rightParts = rightPre.split(".");
  const count = Math.max(leftParts.length, rightParts.length);
  for (let i = 0; i < count; i += 1) {
    if (i >= leftParts.length) return -1;
    if (i >= rightParts.length) return 1;
    const leftId = leftParts[i];
    const rightId = rightParts[i];
    if (leftId === rightId) continue;
    const leftNum = /^\d+$/.test(leftId);
    const rightNum = /^\d+$/.test(rightId);
    if (leftNum && rightNum) {
      const diff = Number(leftId) - Number(rightId);
      if (diff !== 0) return diff;
      continue;
    }
    if (leftNum !== rightNum) return leftNum ? -1 : 1;
    return leftId < rightId ? -1 : 1;
  }
  return 0;
}

export function compareOplUpdaterVersions(candidateVersion, installedVersion) {
  const leftRaw = typeof candidateVersion === "string" ? candidateVersion.trim() : "";
  const rightRaw = typeof installedVersion === "string" ? installedVersion.trim() : "";
  const leftMatch = SIMPLE_SEMVER_RE.exec(leftRaw);
  const rightMatch = SIMPLE_SEMVER_RE.exec(rightRaw);
  if (!leftMatch || !rightMatch) return 0;

  const leftPreV1 = isPreV1CalendarEpochVersion(leftRaw);
  const rightPreV1 = isPreV1CalendarEpochVersion(rightRaw);
  // Standard SemVer v1.0.0+ (major 1..19) belongs to the post-calendar GA epoch and strictly supersedes 26.M.D pre-1.0 builds.
  if (leftPreV1 !== rightPreV1) {
    return leftPreV1 ? -1 : 1;
  }

  for (let i = 1; i <= 3; i += 1) {
    const diff = Number(leftMatch[i]) - Number(rightMatch[i]);
    if (diff !== 0) return diff;
  }
  const leftPre = leftMatch[4] ?? "";
  const rightPre = rightMatch[4] ?? "";
  if (!leftPre && !rightPre) return 0;
  if (!leftPre) return 1;
  if (!rightPre) return -1;
  return compareSemverPrerelease(leftPre, rightPre);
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
  if (year < 20 || encodedPatch < 100) return raw;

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

  const genericAsset = /^(.*\/One-Person-Lab-)(.+?)(-(?:mac|win|linux)-[^/]+)$/.exec(targetUrl.pathname);
  if (genericAsset && effectiveOldDisplay) {
    const [, prefix, , suffix] = genericAsset;
    return [new URL(`${prefix}${effectiveOldDisplay}${suffix}.blockmap`, oldBase), newBlockMapUrl];
  }

  const escapedNew = typeof newVersion === "string" && newVersion
    ? newVersion.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    : "";
  const replacedPath = escapedNew && typeof oldVersion === "string" && oldVersion
    ? targetUrl.pathname.replace(new RegExp(escapedNew, "g"), oldVersion)
    : targetUrl.pathname;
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
  updateConfigPath,
  fallbackFeedConfig,
  releaseChannel,
  qualificationEnabled = false,
  platform = null,
  mirrorOrigin,
  env = process.env,
  currentVersion,
  currentReleaseVersion,
  currentShellFingerprint,
  buildKind,
  localBuildId,
  automatic = true,
  enableSpeedProbe = true,
  probeFetchImpl = fetch,
  onStateChange = () => undefined,
  beforeRestart = async () => undefined
}) {
  const linuxNonAppImage = platform === "linux" && !env?.APPIMAGE && !qualificationEnabled;
  const supported = isPackaged && updateConfigAvailable && buildKind !== "local-development" && !linuxNonAppImage;
  // Electron reports its own version when running an unpackaged source host.
  const installedVersion = isPackaged ? currentVersion : undefined;
  const installedReleaseVersion = isPackaged && typeof currentReleaseVersion === "string" && currentReleaseVersion.trim()
    ? currentReleaseVersion.trim()
    : undefined;
  const installedShellFingerprint = isPackaged ? normalizeShellFingerprint(currentShellFingerprint) : undefined;
  const resolvedFallbackFeedConfig = supported
    ? resolveFallbackFeedConfig({ fallbackFeedConfig, updateConfigPath, releaseChannel })
    : null;
  const mirrorFeedUrl = supported
    ? resolveDesktopMirrorFeedUrl({
        mirrorOrigin,
        env,
        releaseChannel,
        currentVersion: installedVersion,
        currentReleaseVersion: installedReleaseVersion,
        qualificationEnabled,
        allowPrerelease: autoUpdater?.allowPrerelease === true,
        fallbackFeedConfig: resolvedFallbackFeedConfig
      })
    : null;
  const mirrorConfigured = Boolean(
    mirrorFeedUrl
    && resolvedFallbackFeedConfig
    && typeof autoUpdater?.setFeedURL === "function"
  );
  let activeFeedSource = mirrorConfigured ? "mirror" : undefined;
  let suppressMirrorErrors = 0;
  let lastSkippedShellEquivalentVersion = null;
  let lastAvailableUpdateInfo = null;

  let state = supported
    ? baseState(installedVersion, installedShellFingerprint)
    : {
        ...baseState(installedVersion, installedShellFingerprint),
        supported: false,
        state: "unsupported",
        reasonCode: buildKind === "local-development"
          ? "local_development_updates_disabled"
          : linuxNonAppImage
            ? "linux_deb_uses_package_manager"
            : isPackaged
              ? "desktop_update_config_unavailable"
              : "desktop_updater_requires_packaged_app"
      };

  state = {
    ...state,
    ...(buildKind ? { buildKind } : {}),
    ...(localBuildId ? { localBuildId } : {}),
    ...(activeFeedSource ? { feedSource: activeFeedSource } : {}),
    automatic
  };

  const update = (next) => {
    state = { ...state, ...next };
    onStateChange({ ...state });
  };

  const activateMirrorFeed = () => {
    activeFeedSource = "mirror";
    if ("clientPromise" in autoUpdater) autoUpdater.clientPromise = null;
    autoUpdater.setFeedURL({
      provider: "generic",
      url: mirrorFeedUrl,
      useMultipleRangeRequest: false
    });
  };

  const activateGitHubFallbackFeed = (reason) => {
    activeFeedSource = "github_fallback";
    if (reason) {
      console.warn(`[OPL:updater] HK mirror failed (${reason}); falling back to GitHub`);
    }
    if ("clientPromise" in autoUpdater) autoUpdater.clientPromise = null;
    autoUpdater.setFeedURL({ ...resolvedFallbackFeedConfig });
  };

  const downloadViaGitHubFallback = async (operation, reason = "download_failed") => {
    activateGitHubFallbackFeed(reason);
    const previousAutoDownload = autoUpdater.autoDownload;
    autoUpdater.autoDownload = false;
    try {
      await autoUpdater.checkForUpdates();
      if (state.state !== "available") {
        return false;
      }
      installProviderBlockMapResolver(autoUpdater.updateInfoAndProvider?.provider, {
        installedVersion,
        installedReleaseVersion
      });
      update({ state: "downloading", operation, feedSource: "github_fallback", errorCode: undefined, message: undefined });
      await autoUpdater.downloadUpdate();
      return state.state === "downloaded";
    } finally {
      autoUpdater.autoDownload = previousAutoDownload;
    }
  };

  if (supported) {
    const baseIsUpdateSupported = typeof autoUpdater.isUpdateSupported === "function"
      ? autoUpdater.isUpdateSupported.bind(autoUpdater)
      : null;
    const preV1EpochInstalled = isPreV1CalendarEpochVersion(installedVersion);
    if (preV1EpochInstalled && autoUpdater.allowDowngrade !== true) {
      // Allow electron-updater's SemVer check to pass when upgrading from 26.M.D pre-1.0 builds to 1.0.0+,
      // while enforcing strict monotonic progression via compareOplUpdaterVersions inside isUpdateSupported.
      autoUpdater.allowDowngrade = true;
    }
    if (installedShellFingerprint || preV1EpochInstalled) {
      autoUpdater.isUpdateSupported = async (updateInfo) => {
        if (baseIsUpdateSupported && !(await Promise.resolve(baseIsUpdateSupported(updateInfo)))) {
          lastSkippedShellEquivalentVersion = null;
          return false;
        }
        if (installedVersion && typeof updateInfo?.version === "string") {
          if (compareOplUpdaterVersions(updateInfo.version, installedVersion) <= 0) {
            lastSkippedShellEquivalentVersion = null;
            return false;
          }
        }
        const remoteShellFp = normalizeShellFingerprint(updateInfo?.oplShellFingerprint);
        if (installedShellFingerprint && remoteShellFp && remoteShellFp === installedShellFingerprint) {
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
      lastAvailableUpdateInfo = info ?? null;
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
    autoUpdater.on("error", (error) => {
      if (suppressMirrorErrors > 0) return;
      update({
        state: "error",
        errorCode: "desktop_updater_error",
        message: error?.message ?? String(error)
      });
    });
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
        if (mirrorConfigured) {
          activateMirrorFeed();
          update({ state: "checking", operation, feedSource: "mirror", errorCode: undefined, message: undefined });
          suppressMirrorErrors += 1;
          let mirrorCheckResult;
          try {
            mirrorCheckResult = await autoUpdater.checkForUpdates();
          } catch (mirrorError) {
            suppressMirrorErrors = Math.max(0, suppressMirrorErrors - 1);
            activateGitHubFallbackFeed(mirrorError?.message ?? String(mirrorError));
            update({ state: "checking", operation, feedSource: "github_fallback", errorCode: undefined, message: undefined });
            try {
              await autoUpdater.checkForUpdates();
            } catch (fallbackError) {
              update({ state: "error", errorCode: "desktop_updater_error", message: fallbackError?.message ?? String(fallbackError) });
              throw fallbackError;
            }
            return this.snapshot(operation);
          }
          if (mirrorCheckResult?.downloadPromise && typeof mirrorCheckResult.downloadPromise.then === "function") {
            void mirrorCheckResult.downloadPromise.then(
              () => {
                suppressMirrorErrors = Math.max(0, suppressMirrorErrors - 1);
              },
              async (downloadError) => {
                suppressMirrorErrors = Math.max(0, suppressMirrorErrors - 1);
                if (activeFeedSource !== "mirror") return;
                try {
                  await downloadViaGitHubFallback("apply", downloadError?.message ?? String(downloadError));
                } catch (fallbackError) {
                  update({
                    state: "error",
                    operation: "apply",
                    errorCode: "desktop_updater_error",
                    message: fallbackError?.message ?? String(fallbackError)
                  });
                }
              }
            );
          } else {
            suppressMirrorErrors = Math.max(0, suppressMirrorErrors - 1);
          }
          return this.snapshot(operation);
        }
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
        if (mirrorConfigured && activeFeedSource === "mirror") {
          if (enableSpeedProbe) {
            const probeUrls = resolveDesktopProbeUrls({
              mirrorFeedUrl,
              fallbackFeedConfig: resolvedFallbackFeedConfig,
              updateInfo: autoUpdater.updateInfoAndProvider?.info ?? lastAvailableUpdateInfo
            });
            if (probeUrls) {
              const probeOutcome = await chooseFasterDesktopFeedSource({
                ...probeUrls,
                fetchImpl: probeFetchImpl
              }).catch(() => null);
              if (probeOutcome?.feedSource === "github_fallback") {
                const mirrorMbps = (probeOutcome.mirror.effectiveBps / (1024 * 1024)).toFixed(2);
                const githubMbps = (probeOutcome.github.effectiveBps / (1024 * 1024)).toFixed(2);
                console.warn(
                  `[OPL:updater] speed probe preferred GitHub over throttled mirror (mirror=${mirrorMbps}MB/s, github=${githubMbps}MB/s)`
                );
                try {
                  const downloaded = await downloadViaGitHubFallback(operation, "github_faster_than_mirror");
                  return { ...this.snapshot(operation), accepted: downloaded };
                } catch (fallbackError) {
                  update({
                    state: "error",
                    errorCode: "desktop_updater_error",
                    message: fallbackError?.message ?? String(fallbackError)
                  });
                  return { ...this.snapshot(operation), accepted: false };
                }
              }
            }
          }
          update({ state: "downloading", operation, feedSource: "mirror", errorCode: undefined, message: undefined });
          suppressMirrorErrors += 1;
          let releasedSuppression = false;
          const releaseSuppression = () => {
            if (!releasedSuppression) {
              releasedSuppression = true;
              suppressMirrorErrors = Math.max(0, suppressMirrorErrors - 1);
            }
          };
          try {
            await autoUpdater.downloadUpdate();
            releaseSuppression();
            return { ...this.snapshot(operation), accepted: state.state === "downloaded" };
          } catch (mirrorError) {
            releaseSuppression();
            try {
              const downloaded = await downloadViaGitHubFallback(operation, mirrorError?.message ?? String(mirrorError));
              return { ...this.snapshot(operation), accepted: downloaded };
            } catch (fallbackError) {
              update({
                state: "error",
                errorCode: "desktop_updater_error",
                message: fallbackError?.message ?? String(fallbackError)
              });
              return { ...this.snapshot(operation), accepted: false };
            }
          } finally {
            releaseSuppression();
          }
        }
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
