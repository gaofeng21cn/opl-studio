import { OfficePreviewEngineService } from "./office-preview-engine.mjs";
import { createWorkspacePreviewService, previewResult } from "./workspace-preview-service.mjs";
import fs from "node:fs";
import path from "node:path";
import { ensureManagedGatewayCodexConfig } from "@gaofeng21cn/opl-host-kit/codex-model-access";
import { checkRegistryUpdates, manageExternalNpmDshPlugin, updateRegistryPlugins } from "@gaofeng21cn/opl-host-kit/profile-plugin-updates";
import { clearProfileBootRecovery, readProfileBootRecovery } from "@gaofeng21cn/opl-host-kit/profile-boot-recovery";
import {
  appendDshPluginActivity,
  buildDshPluginCatalog,
  findDshPluginDescriptor,
  readUserExternalDshPlugins,
  setOptionalPluginEnabled,
  validateExternalDshPackageName
} from "@gaofeng21cn/opl-host-kit/dsh-plugin-catalog";
import { createSettingsSearchLog } from "./settings-search-log.mjs";
import { EventEmitter } from "node:events";
import { createNativeAppUpdaterFromEnvironment } from "./native-app-updater.mjs";
import { ThreadAdapterError } from "@gaofeng21cn/opl-host-contracts/thread-error";
import { resolveCarrierCapabilities } from "@gaofeng21cn/opl-host-kit/carrier-capabilities";
import { isAgyThreadId } from "@gaofeng21cn/opl-host-kit/host-mcp-topology";
import { createLinkCompanion } from "./link-companion.mjs";
import { createLinkHostClient } from "./link-host-client.mjs";
import { createLinkInternet, readLinkGatewayAccount } from "./link-internet.mjs";
import { createThreadWorkspaceService } from "./thread-workspace-service.mjs";
import { OplExecutionRouter } from "./execution-router.mjs";
import { Peer } from "@deepseek-ai/dsh-client-connection";

const linkOperations = new Map([
  ["enableLinkInternet", ["enableInternet", "linkInternet", "enable"]],
  ["disableLinkInternet", ["disableInternet", "linkInternet", "disable"]],
  ["reconnectLinkInternet", ["reconnectInternet", "linkInternet", "reconnect"]],
  ["createLinkPairing", ["createPairing", "linkCompanion", "createPairing"]],
  ["revokeLinkDevice", ["revokeDevice", "linkCompanion", "revokeDevice"]],
  ["setLinkHarnesses", ["setHarnesses", "linkCompanion", "setHarnesses"]],
  ["setLinkPreferences", ["setPreferences", "linkCompanion", "setPreferences"]]
]);
const linkUnavailable = () => new ThreadAdapterError("link_host_unavailable", "OPL Link is unavailable in this host", {}, 503);

function unavailablePlatformCapability(capability) {
  return async () => {
    throw new ThreadAdapterError(
      "desktop_capability_unavailable",
      `${capability} is unavailable in this host`,
      { capability },
      501
    );
  };
}

function defaultPlatformServices() {
  return {
    beginWindowDrag: async () => ({ accepted: false, reasonCode: "host_window_drag_unavailable" }),
    pickFiles: unavailablePlatformCapability("pickFiles"),
    pickDirectory: unavailablePlatformCapability("pickDirectory"),
    classifyInputPaths: unavailablePlatformCapability("classifyInputPaths"),
    releaseInputs: async () => undefined,
    notifyCompletion: async () => undefined,
    accessWorkspacePath: unavailablePlatformCapability("accessWorkspacePath")
  };
}

function defaultNativeUpdater() {
  return createNativeAppUpdaterFromEnvironment();
}

function unavailableCarrierDiagnostics(reasonCode = "carrier_log_directory_unavailable") {
  return {
    schema: "opl_app_carrier_diagnostics.v1",
    owner: "one-person-lab-app_native_host",
    carrier: "standalone_headless_webui",
    status: "unavailable",
    setLogDirectorySupported: false,
    reasonCode
  };
}

function unsupportedLogDirectoryUpdate(reasonCode = "desktop_host_required") {
  return {
    schema: "opl_app_log_directory_update.v1",
    owner: "one-person-lab-app_native_host",
    carrier: "standalone_headless_webui",
    action: "application.setLogDirectory",
    status: "unsupported",
    success: false,
    reasonCode
  };
}

function dockerCarrierConfirmed(env) {
  return env.HOME === "/data"
    && env.OPL_DATA_DIR === "/data"
    && env.OPL_WORKSPACE_ROOT === "/projects";
}

function resolveDockerLogDir(env) {
  const explicitStateDir = env.OPL_STATE_DIR?.trim();
  if (explicitStateDir) return path.join(path.resolve(explicitStateDir), "logs");
  const dataDir = env.OPL_DATA_DIR?.trim() || "/data";
  return path.join(path.resolve(dataDir), "opl", "state", "logs");
}

function defaultCarrierDiagnostics(env) {
  if (dockerCarrierConfirmed(env)) {
    return {
      read: async () => ({
        schema: "opl_app_carrier_diagnostics.v1",
        owner: "one-person-lab-app_native_host",
        carrier: "docker_webui",
        status: "available",
        application: {
          systemInfo: {
            logDir: resolveDockerLogDir(env),
            platform: process.platform,
            arch: process.arch
          }
        },
        setLogDirectorySupported: false
      }),
      setLogDirectory: async () => unsupportedLogDirectoryUpdate("docker_log_directory_is_read_only")
    };
  }
  return {
    read: async () => unavailableCarrierDiagnostics(),
    setLogDirectory: async () => unsupportedLogDirectoryUpdate()
  };
}

export const CLIENT_ONLY_DSH_PACKAGES = new Set([
  "@gaofeng21cn/opl-studio-client",
  "@gaofeng21cn/opl-runtime-status",
  "@gaofeng21cn/opl-flow-workbench"
]);

function isResolvedClientPathInsideProfile(profileNodeModules, pkg, resolvedPath) {
  const normalizedResolved = path.resolve(resolvedPath);
  const directRel = path.relative(profileNodeModules, normalizedResolved);
  if (directRel && !directRel.startsWith("..") && !path.isAbsolute(directRel)) {
    return true;
  }
  const linkedPkgDir = path.join(profileNodeModules, ...pkg.split("/"));
  try {
    if (!fs.existsSync(linkedPkgDir)) return false;
    const realResolved = fs.realpathSync(normalizedResolved);
    const realLinkedPkgDir = fs.realpathSync(linkedPkgDir);
    const realRel = path.relative(realLinkedPkgDir, realResolved);
    return Boolean(realRel && !realRel.startsWith("..") && !path.isAbsolute(realRel));
  } catch {
    return false;
  }
}

/**
 * Reports whether an update batch can safely apply via lightweight renderer reload.
 * First-time carrier-to-profile overrides still resolve outside `dshProfileDir/node_modules`
 * until the host process restarts, so those and any server/mixed updates honestly require restart.
 */
export async function classifyAndRefreshDshPluginUpdate({ installed, dshProfileDir, clientModules }) {
  const installedNames = Object.keys(installed ?? {});
  if (installedNames.length === 0) return "restart_required";
  if (installedNames.some((pkg) => !CLIENT_ONLY_DSH_PACKAGES.has(pkg))) return "restart_required";
  if (typeof dshProfileDir !== "string" || !dshProfileDir.trim()) return "restart_required";
  if (!clientModules || typeof clientModules.clientPath !== "function" || typeof clientModules.rebuilt !== "function") {
    return "restart_required";
  }
  const profileNodeModules = path.resolve(dshProfileDir, "node_modules");
  for (const pkg of installedNames) {
    const resolved = clientModules.clientPath(pkg);
    if (typeof resolved !== "string" || !resolved) return "restart_required";
    if (!isResolvedClientPathInsideProfile(profileNodeModules, pkg, resolved)) return "restart_required";
    try {
      const rev = await clientModules.rebuilt(pkg);
      if (!rev) return "restart_required";
    } catch {
      return "restart_required";
    }
  }
  return "renderer_reload";
}

export class OplHostCore extends EventEmitter {
  constructor({
    codex,
    agy = null,
    framework,
    mcpApps,
    managedByDsh = false,
    platform = defaultPlatformServices(),
    nativeUpdater = defaultNativeUpdater(),
    carrierDiagnostics,
    threadWorkspace,
    connectionAccessApproval,
    env = process.env
  } = {}) {
    super();
    const options = arguments[0] ?? {};
    if (!codex || !framework || !mcpApps) {
      throw new TypeError("OPL Host Core requires the Codex, Framework and MCP Apps services from its Cordis profile");
    }
    this.codex = codex;
    this.agy = agy;
    this.framework = framework;
    this.env = env;
    this.transport = this.codex.transport;
    this.mcpApps = mcpApps;
    this.threads = this.codex.threads;
    this.router = new OplExecutionRouter({
      codex: this.codex,
      agy: this.agy,
      dshHome: options.dshHome,
      stateDir: options.stateDir,
      env,
      fetchImpl: options.codexFetch ?? options.fetchImpl ?? globalThis.fetch,
      isolatedCodexFixture: Boolean(this.codex?.hasExplicitTransport && !options.codexFetch && !options.fetchImpl)
    });
    this.threadWorkspace = threadWorkspace ?? createThreadWorkspaceService({
      threads: {
        readThread: (req) => (isAgyThreadId(req?.threadId) && this.agy
          ? this.agy.threads.readThread(req)
          : this.threads.readThread(req))
      }
    });
    this.opl = this.framework.opl;
    this.gatewayAccountLogin = this.framework.gatewayAccountLogin;
    this.codexApiKeyConfiguration = this.framework.codexApiKeyConfiguration;
    this.connectionAccessApproval = connectionAccessApproval ?? this.framework.connectionAccessApproval
      ?? (async () => ({ ok: false, errorCode: "connection_authorization_approval_unavailable" }));
    this.managedByDsh = managedByDsh;
    this.hostContext = null;
    this.platform = { ...defaultPlatformServices(), ...platform };
    this.nativeUpdater = nativeUpdater;
    this.carrierDiagnostics = carrierDiagnostics ?? defaultCarrierDiagnostics(env);
    this.settingsSearchLog = options.dshHome
      ? createSettingsSearchLog({ dshHome: options.dshHome, allowOpen: options.settingsSearchLogOpenAllowed === true })
      : async () => ({ status: 503, body: JSON.stringify({ ok: false, reason: "dsh-home-unavailable" }) });
    this.linkOptions = { env, webAuth: options.webAuth, stagedInputs: options.stagedInputs };
    this.desktopLinkManaged = env.OPL_DESKTOP_CARRIER === "1"
      && env.OPL_DISABLE_DESKTOP_EMBEDDED_LINK_INTERNET === "1";
    this.linkOwnershipActiveMs = options.linkOwnershipActiveMs ?? 3_000;
    this.linkOwnershipIdleMs = options.linkOwnershipIdleMs ?? 15_000;
    this.linkHostClient = options.linkHostClient ?? createLinkHostClient({
      env: this.linkOptions.env,
      platformBridge: this.platform
    });
    this.linkInternetFactory = options.linkInternetFactory ?? createLinkInternet;
    this.readLinkAccount = options.readLinkAccount ?? (options.linkInternetFactory || env.NODE_TEST_CONTEXT
      ? undefined
      : () => readLinkGatewayAccount(this.framework.client));
    this.closePromise = null;
    this.startupStateWarmup = null;
    this.enableStartupStateWarmup = options.warmupStartupState ?? !env?.NODE_TEST_CONTEXT;
    this.lastEmbeddedLinkSyncAt = 0;
    this.manualUpdateOperations = new Set();
    this.reloadedPluginVersions = {};
    this.activeUpdateChannel = env?.OPL_UPDATE_CHANNEL === "canary" ? "canary" : "stable";
    this.externalPluginAdapters = new Map();
    this.workspacePreview = createWorkspacePreviewService({
      threadWorkspace: this.threadWorkspace, materialsSpace: () => this.materialsSpace
    });
    if (options.dshHome) {
      this.officePreviewEngine = new OfficePreviewEngineService({
        dshHome: options.dshHome,
        installAnchor: options.dshInstallAnchor,
        env,
        fetch: options.officePreviewFetch,
        onChange: status => this.emit("event", {
          method: "host/dsh-plugins-updated",
          params: { pluginId: "libreoffice-kit", reloadMode: "hot", generation: status.generation }
        })
      });
      this.externalPluginAdapters.set("libreoffice-kit", this.officePreviewEngine);
    }
    this.started = false;
    this.onCodexEvent = (event) => {
      const rewritten = this.router.rewriteOutgoingEvent(event);
      if (rewritten) this.emit("event", rewritten);
    };
    this.onAgyEvent = (event) => {
      const rewritten = this.router.rewriteOutgoingEvent(event);
      if (rewritten) this.emit("event", rewritten);
    };
    this.codex.on("event", this.onCodexEvent);
    this.agy?.on?.("event", this.onAgyEvent);
    this.onFrameworkEvent = (event) => {
      if (event.method === "event.pack.catalog.changed") {
        this.emit("event", { method: "host/app-state-changed", params: { source: "package_catalog" } });
      } else if (event.method === "event.engines.updated") {
        this.router?.clearModelCache?.();
        void this.#reloadCodexConfiguration({ deferredReasonCode: "engine_fast_lane_refresh_deferred" });
        this.linkCompanion?.notifyHarnessesChanged?.();
        this.emit("event", { method: "host/app-state-changed", params: { source: "engines_updated" } });
      } else if (event.method === "event.connect.changed") {
        this.router?.clearModelCache?.();
        void this.agy?.reloadConfiguration?.().then(() => {
          this.linkCompanion?.notifyHarnessesChanged?.();
        }).catch(() => {});
        this.emit("event", { method: "host/app-state-changed", params: { source: "connect_changed" } });
      }
    };
    this.framework.on?.("event", this.onFrameworkEvent);
  }

  setAgy(agy) {
    const nextAgy = agy ?? null;
    if (this.agy === nextAgy) return;
    this.agy?.off?.("event", this.onAgyEvent);
    this.agy = nextAgy;
    if (this.router) {
      this.router.agy = nextAgy;
    }
    this.agy?.on?.("event", this.onAgyEvent);
    if (this.started && !this.closePromise && this.agy) {
      void Promise.resolve(this.agy.start?.()).then(() => {
        this.linkCompanion?.notifyHarnessesChanged?.();
      }).catch(() => {});
    }
  }

  async start() {
    this.started = true;
    try {
      ensureManagedGatewayCodexConfig({ env: this.env });
    } catch {
      // Fail open so manually managed Codex configs or read-only test homes still boot.
    }
    await this.codex.start();
    await this.agy?.start?.();
    const studioWeixin = this.hostContext?.get("oplWeixinChannel");
    const disabledAtBoot = this.hostContext?.get("oplStudioHostOptions")?.dshDisabledAtBoot ?? [];
    // A disabled native plugin keeps channel ownership so that the old Framework
    // Package cannot silently resume polling after a disable/restart.
    await this.framework.start(studioWeixin ?? (disabledAtBoot.includes("opl-channel-weixin") ? null : undefined));
    this.warmStartupState();
    const standalone = await this.linkHostClient.probeStatus().catch(() => null);
    this.standaloneLinkHost = standalone?.running === true;
    const webServer = this.hostContext?.get("webServer");
    if (webServer) {
      // Keep the same local device and HTTP owner when the Relay owner changes.
      if (!this.standaloneLinkHost) await this.startEmbeddedLinkInternet({ deferLifecycle: true });
      const internet = {
        identityDescriptor: () => this.linkInternet?.identityDescriptor?.() ?? { deviceId: "" },
        status: () => this.linkInternet?.status() ?? { status: "disabled" },
        isRemoteAccessEnabled: () => this.linkInternet?.isRemoteAccessEnabled?.() ?? false,
        createInvitation: () => {
          if (!this.linkInternet) throw linkUnavailable();
          return this.linkInternet.createInvitation();
        },
        verifyAccountGrant: request => {
          if (!this.linkInternet) throw linkUnavailable();
          return this.linkInternet.verifyAccountGrant(request);
        },
        revoke: id => this.linkInternet?.revoke(id),
        sendPush: delivery => this.linkInternet?.sendPush?.(delivery)
      };
      try {
        this.linkCompanion = await createLinkCompanion({ hostCore: this, ...this.linkOptions, internet });
        this.disposeLinkRoutes = this.linkCompanion.register(webServer);
        if (this.linkInternet && !this.closePromise) this.linkInternet.startAccountLifecycle?.();
      } catch (error) {
        if (!["ENOENT", "EACCES", "EROFS", "EPERM"].includes(error?.code)) throw error;
        await this.linkInternet?.close?.().catch(() => {});
        this.linkInternet = undefined;
      }
      // Also observe Link started externally while Settings is closed, slowing down when desktop/standalone owns Link.
      this.scheduleLinkOwnershipPoll();
    }
    return this.capabilities();
  }

  currentLinkOwnershipPollMs() {
    return (this.desktopLinkManaged || this.standaloneLinkHost)
      ? this.linkOwnershipIdleMs
      : this.linkOwnershipActiveMs;
  }

  scheduleLinkOwnershipPoll() {
    clearTimeout(this.linkOwnershipTimer);
    this.linkOwnershipTimer = undefined;
    if (this.closePromise || !this.started || !this.hostContext?.get("webServer")) return;
    const delayMs = this.currentLinkOwnershipPollMs();
    this.linkOwnershipTimer = setTimeout(async () => {
      this.linkOwnershipTimer = undefined;
      if (this.closePromise) return;
      try {
        if (!this.linkOperation) {
          await this.runLinkOperation(() => this.resolveActiveStandaloneLink());
        }
      } catch {
        // Ignore background probe failures; next adaptive tick will re-evaluate.
      } finally {
        if (!this.closePromise) this.scheduleLinkOwnershipPoll();
      }
    }, delayMs);
    this.linkOwnershipTimer.unref?.();
  }

  warmStartupState() {
    if (!this.enableStartupStateWarmup || this.closePromise || this.startupStateWarmup) return;
    if (this.framework.capabilities?.()?.available === false || typeof this.opl?.readState !== "function") return;
    const promise = Promise.resolve().then(() => this.opl.readState("fast", true));
    promise.catch(() => {});
    this.startupStateWarmup = { startedAt: Date.now(), promise };
  }

  async consumeStartupStateWarmup(profile, includeSetup) {
    if (profile !== "fast" || includeSetup !== true || !this.startupStateWarmup) return null;
    const warmed = this.startupStateWarmup;
    this.startupStateWarmup = null;
    if (Date.now() - warmed.startedAt >= 15_000) return null;
    try {
      return await warmed.promise;
    } catch {
      return null;
    }
  }

  async startEmbeddedLinkInternet({ deferLifecycle = false } = {}) {
    if (this.linkInternet || this.closePromise) return;
    if (!deferLifecycle && !this.linkCompanion) return;
    if (this.linkOptions.env.OPL_DESKTOP_CARRIER === "1") {
      if (this.desktopLinkManaged) return;
      const installation = await this.linkHostClient.detectInstallation().catch(() => null);
      if (installation?.fleetBridge?.installed) return;
    }
    this.linkInternet = await this.linkInternetFactory({
      env: this.linkOptions.env, handle: (...args) => this.linkCompanion?.handleAuthenticatedPeer?.(...args),
      gatewayClient: this.framework.client,
      readAccount: this.readLinkAccount,
      onAccountChanged: options => this.linkCompanion?.clearRemoteDevices?.(options)
    });
    if (!deferLifecycle && !this.closePromise) this.linkInternet.startAccountLifecycle?.();
  }

  async stopEmbeddedLinkInternet() {
    if (!this.linkInternet) return;
    await this.linkInternet.close?.();
    this.linkInternet = undefined;
  }

  async restoreEmbeddedLinkInternet() {
    await this.startEmbeddedLinkInternet();
    if (this.resumeEmbeddedLink && this.linkInternet) {
      this.resumeEmbeddedLink = false;
      await this.linkInternet.enable().catch(() => {});
    }
  }

  runLinkOperation(operation) {
    const pending = (this.linkOperation ?? Promise.resolve()).catch(() => {}).then(() => {
      if (this.closePromise) throw linkUnavailable();
      return operation();
    }).finally(() => {
      if (this.linkOperation === pending) this.linkOperation = undefined;
    });
    this.linkOperation = pending;
    return pending;
  }

  async resolveActiveStandaloneLink() {
    const status = await this.linkHostClient.probeStatus();
    this.standaloneLinkHost = status?.running === true;
    if (this.standaloneLinkHost) {
      await this.stopEmbeddedLinkInternet();
      return status;
    }
    await this.startEmbeddedLinkInternet();
    return null;
  }

  async syncLinkWithGatewayAccount({ reset = false } = {}) {
    await this.linkInternet?.synchronizeAccount?.(reset ? { reset: true } : undefined).catch(() => {});
    const standaloneOnline = this.standaloneLinkHost
      || Boolean(await this.linkHostClient?.probeStatus?.().catch(() => null));
    if (standaloneOnline && typeof this.linkHostClient?.authorizeAccount === "function") {
      await this.linkHostClient.authorizeAccount({ mode: reset ? "sign_out" : "reuse_opl" }).catch(() => {});
    }
  }

  async readEmbeddedLinkDevices() {
    const info = await this.linkHostClient.detectInstallation();
    let readback = this.linkCompanion?.readDevices() ?? {
      schema: "opl_link_studio_wire.v2", devices: [],
      unavailable: !this.desktopLinkManaged && !info.fleetBridge?.installed
    };
    const statusReason = readback?.internet?.reasonCode;
    const statusValue = readback?.internet?.status;
    const shouldHealStaleAuth = this.linkInternet?.synchronizeAccount
      && (statusValue === "account_required"
        || statusReason === "link_account_required"
        || statusReason === "link_gateway_status_unavailable"
        || (readback?.internet?.enabled === true
          && (statusValue === "error" || statusReason === "link_connection_failed")));
    if (shouldHealStaleAuth && Date.now() - this.lastEmbeddedLinkSyncAt >= 5_000) {
      this.lastEmbeddedLinkSyncAt = Date.now();
      await this.linkInternet.synchronizeAccount().catch(() => {});
      readback = this.linkCompanion?.readDevices() ?? readback;
    }
    return {
      ...readback,
      ...(this.desktopLinkManaged || info.fleetBridge?.installed ? {} : { hostMode: "embedded" }),
      ...(this.desktopLinkManaged || info.fleetBridge?.installed ? {} : { harnesses: readback.harnesses ?? this.linkCompanion?.harnesses?.() ?? [] }),
      desktopLinkManaged: this.desktopLinkManaged,
      fleetBridge: info.fleetBridge,
      standaloneAvailable: Boolean(info.fleetBridge?.installed || info.menuBarInstalled || info.cliAvailable || info.serviceInstalled),
      menuBar: { installed: Boolean(info.menuBarInstalled), active: false, singleIconCooperation: true },
      service: { installed: Boolean(info.serviceInstalled), active: false }
    };
  }

  async setLinkBackgroundService({ enabled }) {
    if (typeof enabled !== "boolean") {
      throw new ThreadAdapterError("invalid_request", "Link background service requires a boolean enabled value", {}, 400);
    }
    let installation = await this.linkHostClient.detectInstallation();
    if (enabled && this.desktopLinkManaged && !installation.fleetBridge?.installed
      && typeof this.platform.installFleetBridge === "function") {
      await this.platform.installFleetBridge();
      installation = await this.linkHostClient.detectInstallation({ forceRefresh: true });
    }
    const fleetBridge = installation.fleetBridge?.installed;
    const standalone = await this.linkHostClient.probeStatus();
    if (enabled) {
      try {
        if (this.linkInternet?.status().enabled) {
          this.resumeEmbeddedLink = true;
          await this.linkInternet.disable();
        }
        await this.stopEmbeddedLinkInternet();
        let status;
        if (fleetBridge) {
          const result = await this.linkHostClient.startStandaloneDaemon({ installService: true });
          status = result?.status ?? await this.linkHostClient.waitForStatus();
        } else if (!standalone) {
          await this.linkHostClient.startStandaloneDaemon({ installService: true });
          status = await this.linkHostClient.waitForStatus();
        } else {
          status = standalone.ready === false ? await this.linkHostClient.waitForStatus() : standalone;
          if (status && !status.service?.installed) {
            await this.linkHostClient.serviceAction({ action: "install" });
            status = await this.linkHostClient.waitForStatus();
          }
        }
        if (!status) throw new ThreadAdapterError("link_standalone_start_timeout", "OPL Link Host did not come online", {}, 503);
        this.standaloneLinkHost = true;
        return this.linkHostClient.readDevices(status);
      } catch (error) {
        // Only restore the embedded owner once the control socket is offline.
        try {
          if (!await this.resolveActiveStandaloneLink()) await this.restoreEmbeddedLinkInternet();
        } catch {}
        throw error;
      }
    }
    if (fleetBridge) {
      await this.linkHostClient.setFleetLinkEnabled(false);
      if (standalone && await this.linkHostClient.waitForStatus(15_000, { running: false }) !== null) {
        throw new ThreadAdapterError("link_standalone_stop_timeout", "Fleet Bridge phone access is still running", {}, 503);
      }
      this.standaloneLinkHost = false;
      return this.readEmbeddedLinkDevices();
    }
    const serviceInstalled = standalone?.service?.installed || installation.serviceInstalled;
    const uninstall = serviceInstalled ? await this.linkHostClient.serviceAction({ action: "uninstall" }) : null;
    if (standalone || uninstall?.accepted) {
      await this.linkHostClient.shutdown();
      if (await this.linkHostClient.waitForStatus(3_000, { running: false, serviceUninstalled: Boolean(uninstall?.accepted) }) !== null) {
        throw new ThreadAdapterError("link_standalone_stop_timeout", "OPL Link Host is still running", {}, 503);
      }
    }
    this.standaloneLinkHost = false;
    await this.restoreEmbeddedLinkInternet();
    return this.readEmbeddedLinkDevices();
  }

  invokeLink(method, payload) {
    return this.runLinkOperation(async () => {
      if (method === "setLinkBackgroundService") return this.setLinkBackgroundService(payload);
      const standalone = await this.resolveActiveStandaloneLink();
      if (method === "readLinkDevices") {
        return standalone ? this.linkHostClient.readDevices(standalone) : this.readEmbeddedLinkDevices();
      }
      if (method === "openLinkMenuBar") return this.linkHostClient.launchMenuBarApp();
      const [standaloneMethod, embeddedOwner, embeddedMethod] = linkOperations.get(method);
      if (standalone) return this.linkHostClient[standaloneMethod](payload);
      if (!embeddedOwner) {
        throw new ThreadAdapterError("link_standalone_required", "Start the standalone OPL Link Host first", {}, 503);
      }
      if (!this[embeddedOwner]) throw linkUnavailable();
      return this[embeddedOwner][embeddedMethod](payload);
    });
  }

  attachHostContext(context) {
    this.hostContext = context;
  }

  get materialsSpace() {
    const service = this.hostContext?.get("oplMaterialsSpace");
    if (!service) throw new ThreadAdapterError("materials_space_unavailable", "Materials Space service is unavailable in this host", {}, 503);
    return service;
  }

  async executeAction(payload) {
    if (this.closePromise) throw new Error("Application is closing");
    this.startupStateWarmup = null;
    if (payload?.actionId === "link_disable_internet") {
      // Older desktop preloads only expose the generic action channel.
      if (payload.mode !== "execute" || payload.dryRun !== false || payload.payload?.confirmed !== true) {
        throw new ThreadAdapterError("invalid_request", "Turning off phone access requires explicit execution", {}, 400);
      }
      await this.invoke("disableLinkInternet");
      return {
        actionId: payload.actionId, dryRun: false, confirmationRequired: false, canExecute: true,
        receiptKind: "execute", requestedMode: "execute", authorityBoundary: "app_bridge_no_domain_authority",
        status: "executed", command: "", commandArgs: [], exitCode: 0, stdout: "", stderr: "", timedOut: false
      };
    }
    const updateActions = ["settings_apply_opl_packages", "agent_package_install", "agent_package_update", "agent_package_repair", "agent_package_uninstall", "agent_package_preferences_set", "install_from_manifest_url", "official_profile_restore"];
    if (payload?.dryRun === false && updateActions.includes(payload?.actionId) && this.transport.runWhenIdle) {
      const operation = this.transport.runWhenIdle(async () => {
        const receipt = await this.opl.executeAction(payload);
        if (receipt.status === "executed" && receipt.exitCode === 0) {
          await this.codex.reloadConfiguration({ maintenanceHeld: true });
          await this.agy?.reloadConfiguration?.();
        }
        return receipt;
      });
      this.manualUpdateOperations.add(operation);
      let lease;
      try { lease = await operation; }
      finally { this.manualUpdateOperations.delete(operation); }
      if (lease.status === "completed") {
        if (lease.result?.status === "executed") this.emit("event", { method: "host/app-state-changed", params: { actionId: payload.actionId } });
        return lease.result;
      }
      return { actionId: payload.actionId, dryRun: false, status: "error", receiptKind: "execute", canExecute: false,
        confirmationRequired: false, command: "", commandArgs: [], timedOut: false,
        reasonCode: "app_server_busy", exitCode: -1, stderr: "app_server_busy", stdout: "" };
    }
    const receipt = await this.opl.executeAction(payload);
    const codexConfigGatewayActions = new Set([
      "gateway_account_use_for_model_access",
      "gateway_account_refresh",
      "gateway_account_repair",
      "gateway_account_complete_setup",
      "gateway_account_disconnect"
    ]);
    const engineHotReloadActions = new Set([
      "engine_preferences_set",
      "engines_check_updates",
      "codex_install",
      "agy_install",
      "agy_import"
    ]);
    if (
      codexConfigGatewayActions.has(payload?.actionId)
      && payload?.dryRun === false
      && receipt?.status === "executed"
      && receipt?.exitCode === 0
    ) {
      await this.#reloadCodexConfiguration({ deferredReasonCode: "gateway_model_access_refresh_deferred" });
      this.router?.clearModelCache?.();
      if (payload.actionId !== "gateway_account_disconnect") {
        this.syncLinkWithGatewayAccount().catch(() => {});
      }
    } else if (
      engineHotReloadActions.has(payload?.actionId)
      && payload?.dryRun === false
      && receipt?.status === "executed"
      && receipt?.exitCode === 0
    ) {
      await this.#reloadCodexConfiguration({ deferredReasonCode: "engine_preference_refresh_deferred" });
      this.router?.clearModelCache?.();
    }
    if (payload?.dryRun === false && payload.actionId === "gateway_account_disconnect") {
      this.syncLinkWithGatewayAccount({ reset: true }).catch(() => {});
    }
    if (payload?.dryRun === false && receipt?.status === "executed") this.emit("event", { method: "host/app-state-changed", params: { actionId: payload.actionId } });
    return receipt;
  }

  async configureCodexApiKey(payload) {
    const result = await this.codexApiKeyConfiguration(payload);
    if (result?.ok === true) {
      this.router?.clearModelCache?.();
      await this.#reloadCodexConfiguration({ deferredReasonCode: "codex_configuration_refresh_deferred" });
    }
    return result;
  }

  // The Framework credential write already succeeded through its atomic merge.
  // Reloading the live app-server is a separate, deferrable step: if a turn or
  // request is in flight the server is busy, so we must not surface that as a
  // failed save. Wait for the quiescent transition and then reload, and keep a
  // busy signal as a deferrable event rather than an error the renderer reads as
  // "the key was not stored".
  async #reloadCodexConfiguration({ deferredReasonCode }) {
    const reportFailure = (error) => this.emit("event", {
      method: "host/codex-configuration-refresh-failed",
      params: { reasonCode: error?.code ?? "codex_configuration_refresh_failed" }
    });
    try {
      await this.agy?.reloadConfiguration?.().catch(() => {});
      if (typeof this.transport?.scheduleWhenIdle === "function") {
        const reload = () => this.codex.reloadConfiguration({ maintenanceHeld: true });
        // Acquire the immediate lease before yielding so another turn cannot
        // turn an apparently idle save into an unbounded wait.
        const immediate = await this.transport.runWhenIdle(reload);
        if (immediate.status === "deferred") {
          this.emit("event", { method: "host/codex-configuration-refresh-deferred", params: { reasonCode: deferredReasonCode } });
          void this.transport.scheduleWhenIdle(reload).catch(reportFailure);
        }
      } else {
        await this.codex.reloadConfiguration();
      }
    } catch (error) {
      // A reload failure cannot reverse the already committed credential write.
      reportFailure(error);
    }
  }

  readHostPluginInventory() {
    const inventory = this.hostContext?.get("pluginInventory");
    if (!inventory || typeof inventory.list !== "function") {
      throw new ThreadAdapterError(
        "host_plugin_inventory_unavailable",
        "DSH Host plugin inventory is unavailable",
        {},
        503
      );
    }
    return inventory.list();
  }

  readClientModuleGraph() {
    const modules = this.hostContext?.get("clientModules");
    if (!modules || typeof modules.graph !== "function") {
      throw new ThreadAdapterError(
        "client_module_registry_unavailable",
        "DSH client module registry is unavailable",
        {},
        503
      );
    }
    return modules.graph();
  }

  async readClientModuleBoot() {
    const webServer = this.hostContext?.get("webServer");
    if (!webServer || typeof webServer.collectIndexInjections !== "function") {
      throw new ThreadAdapterError("client_module_registry_unavailable", "DSH client module boot injections are unavailable", {}, 503);
    }
    const peer = new Peer(this.hostContext, { principal: { kind: "owner" }, interactions: "none" });
    try { return webServer.collectIndexInjections(peer); }
    finally { await peer.dispose(); }
  }

  async readClientModuleBundle(payload = {}) {
    const modules = this.hostContext?.get("clientModules");
    const resource = typeof payload?.url === "string" ? payload.url : "";
    if (!modules || typeof modules.fetchBundle !== "function") {
      throw new ThreadAdapterError("client_module_registry_unavailable", "DSH client module registry is unavailable", {}, 503);
    }
    const url = new URL(resource || "/", "http://opl-client-modules.local");
    if (!resource.startsWith("/plugins/") || url.origin !== "http://opl-client-modules.local" || !url.pathname.startsWith("/plugins/")) {
      throw new ThreadAdapterError("invalid_request", "A DSH client module resource path is required", {}, 400);
    }
    if (payload.method !== undefined && !["GET", "HEAD"].includes(payload.method)) {
      throw new ThreadAdapterError("invalid_request", "A DSH client resource supports GET or HEAD only", {}, 400);
    }
    const response = await modules.fetchBundle(new Request(url.href, {
      method: payload.method ?? "GET",
      headers: typeof payload.ifNoneMatch === "string" ? { "if-none-match": payload.ifNoneMatch } : {}
    }));
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()).toString("base64")
    };
  }

  #resolveRequestedChannel(rawChannel) {
    if (rawChannel === "canary" || rawChannel === "stable") {
      this.activeUpdateChannel = rawChannel;
      return rawChannel;
    }
    return this.activeUpdateChannel;
  }

  async updateDshPlugins(payload = {}) {
    const options = this.hostContext?.get("oplStudioHostOptions");
    if (!options?.dshHome || !options?.dshInstallAnchor) {
      throw new ThreadAdapterError("dsh_profile_unavailable", "The active DSH profile is unavailable", {}, 503);
    }
    const channel = this.#resolveRequestedChannel(payload.channel);
    const names = Array.isArray(payload.packages) ? payload.packages : undefined;
    const result = await updateRegistryPlugins({
      home: options.dshHome,
      installAnchor: options.dshInstallAnchor,
      names,
      all: payload.all === true,
      token: undefined,
      channel,
      cwd: path.dirname(options.dshInstallAnchor)
    });
    const installedCount = Object.keys(result.installed ?? {}).length;
    const reloadMode = installedCount > 0
      ? await classifyAndRefreshDshPluginUpdate({
          installed: result.installed,
          dshProfileDir: options.dshProfileDir,
          clientModules: this.hostContext?.get("clientModules")
        })
      : undefined;
    if (reloadMode === "renderer_reload" && result.installed) {
      Object.assign(this.reloadedPluginVersions, result.installed);
    }
    if (result.application === "restart-required" || installedCount > 0) {
      if (Object.keys(result.failures ?? {}).length === 0) {
        clearProfileBootRecovery(options.dshProfileDir);
        this.profileBootRecovery = null;
      }
      this.emit("event", {
        method: "host/dsh-plugins-updated",
        params: { installed: result.installed ?? {}, reloadMode: reloadMode ?? "restart_required" }
      });
    }
    const now = new Date().toISOString();
    for (const [packageName, targetVersion] of Object.entries(result.installed ?? {})) {
      await appendDshPluginActivity(options.dshProfileDir, {
        packageName,
        action: "update",
        status: reloadMode === "renderer_reload" ? "completed" : "staged_restart",
        startedAt: now,
        finishedAt: now,
        targetVersion,
        restartRequired: reloadMode !== "renderer_reload"
      });
    }
    for (const [packageName, detail] of Object.entries(result.failures ?? {})) {
      await appendDshPluginActivity(options.dshProfileDir, {
        packageName,
        action: "update",
        status: "failed",
        startedAt: now,
        finishedAt: now,
        detail
      });
    }
    const baseResult = reloadMode === "renderer_reload"
      ? { ...result, application: "renderer-reload", reloadMode }
      : (reloadMode ? { ...result, reloadMode } : result);
    return baseResult;
  }

  async readDshPluginCatalog(payload = {}) {
    const options = this.hostContext?.get("oplStudioHostOptions");
    if (!options?.dshHome || !options?.dshInstallAnchor) {
      throw new ThreadAdapterError("dsh_profile_unavailable", "The active DSH profile is unavailable", {}, 503);
    }
    const channel = this.#resolveRequestedChannel(payload?.channel);
    if (payload?.includeUpdates === true) {
      try {
        const projection = await checkRegistryUpdates({
          home: options.dshHome,
          installAnchor: options.dshInstallAnchor,
          channel,
          cwd: path.dirname(options.dshInstallAnchor)
        });
        const profileBootRecovery = this.profileBootRecovery ?? readProfileBootRecovery(options.dshProfileDir);
        this.latestDshPluginUpdates = profileBootRecovery ? { ...projection, profileBootRecovery } : projection;
      } catch {
        // Keep catalog read usable offline when feed checks fail.
      }
    }
    const externalEntries = await Promise.all(
      [...this.externalPluginAdapters.values()].map(adapter => adapter.readEntry().catch(() => null))
    );
    return buildDshPluginCatalog({
      dshProfileDir: options.dshProfileDir,
      dshInstallAnchor: options.dshInstallAnchor,
      disabledAtBoot: options.dshDisabledAtBoot,
      activePluginVersions: options.dshActivePluginVersions
        ? { ...options.dshActivePluginVersions, ...this.reloadedPluginVersions }
        : undefined,
      activeExternalPlugins: options.dshActiveExternalPlugins,
      activeExternalPluginVersions: options.dshActiveExternalPluginVersions,
      nativeWeixin: this.framework.hasNativeWeixinChannel?.() === true,
      externalEntries: externalEntries.filter(Boolean),
      updateProjection: this.latestDshPluginUpdates
    });
  }

  async syncAllDshPluginUpdates() {
    const options = this.hostContext?.get("oplStudioHostOptions");
    if (!options?.dshHome || !options?.dshInstallAnchor || !options?.dshProfileDir) {
      throw new ThreadAdapterError("dsh_profile_unavailable", "The active DSH profile is unavailable", {}, 503);
    }
    const primary = await this.updateDshPlugins({ all: true });
    const externalStaged = [];
    const activeExternal = new Set(options.dshActiveExternalPlugins ?? []);
    const now = new Date().toISOString();

    for (const [pluginId, adapter] of this.externalPluginAdapters.entries()) {
      try {
        const state = await adapter.readEntry();
        if (!state?.installed) continue;
        await adapter.execute("check").catch(() => undefined);
        const latest = await adapter.readEntry();
        if (latest?.updateAvailable && !latest.pendingOperation) {
          const outcome = await adapter.execute("update");
          if (outcome?.staged || outcome?.targetVersion) {
            externalStaged.push(pluginId);
            await appendDshPluginActivity(options.dshProfileDir, {
              pluginId,
              action: "update",
              status: "staged_restart",
              startedAt: now,
              finishedAt: new Date().toISOString(),
              targetVersion: outcome.targetVersion,
              restartRequired: true
            });
          }
        }
      } catch {
        // Keep background maintenance resilient if a single third-party source is unreachable.
      }
    }

    const userExternal = readUserExternalDshPlugins(options.dshProfileDir);
    for (const record of Object.values(userExternal)) {
      if (record.pendingOperation === "remove") continue;
      try {
        const check = await manageExternalNpmDshPlugin({
          home: options.dshHome,
          installAnchor: options.dshInstallAnchor,
          dir: options.dshProfileDir,
          packageName: record.packageName,
          operation: "check",
          activeAtBoot: activeExternal.has(record.packageName)
        });
        if (check.updateAvailable) {
          const outcome = await manageExternalNpmDshPlugin({
            home: options.dshHome,
            installAnchor: options.dshInstallAnchor,
            dir: options.dshProfileDir,
            packageName: record.packageName,
            operation: "update",
            activeAtBoot: activeExternal.has(record.packageName)
          });
          if (outcome.staged) {
            externalStaged.push(record.packageName);
            await appendDshPluginActivity(options.dshProfileDir, {
              pluginId: record.packageName,
              packageName: record.packageName,
              labelI18n: record.labelI18n,
              action: "update",
              status: "staged_restart",
              startedAt: now,
              finishedAt: new Date().toISOString(),
              targetVersion: outcome.version,
              restartRequired: true
            });
          } else if (outcome.updated) {
            await appendDshPluginActivity(options.dshProfileDir, {
              pluginId: record.packageName,
              packageName: record.packageName,
              labelI18n: record.labelI18n,
              action: "update",
              status: "completed",
              startedAt: now,
              finishedAt: new Date().toISOString(),
              targetVersion: outcome.version,
              restartRequired: false
            });
          }
        }
      } catch {
        // Keep community npm plugin check failures isolated.
      }
    }

    if (externalStaged.length === 0) return primary;
    return {
      ...primary,
      externalStaged,
      application: "restart-required",
      reloadMode: "restart_required"
    };
  }

  async manageDshPlugin(payload = {}) {
    const options = this.hostContext?.get("oplStudioHostOptions");
    if (!options?.dshHome || !options?.dshInstallAnchor || !options?.dshProfileDir) {
      throw new ThreadAdapterError("dsh_profile_unavailable", "The active DSH profile is unavailable", {}, 503);
    }
    const { pluginId, packageName, operation } = payload;
    const allowedOps = ["install", "update", "remove", "enable", "disable", "check", "cancel_pending"];
    if (!allowedOps.includes(operation)) {
      throw new ThreadAdapterError("invalid_request", `Unsupported DSH plugin operation: ${String(operation)}`, { operation }, 400);
    }
    const startedAt = new Date().toISOString();
    const descriptor = findDshPluginDescriptor(pluginId ?? packageName);

    if (descriptor?.tier === "core_runtime") {
      if (operation === "update") {
        await this.updateDshPlugins({ packages: [descriptor.packageName] });
        return this.readDshPluginCatalog({ includeUpdates: true });
      }
      throw new ThreadAdapterError("dsh_plugin_core_required", "Core DSH runtime plugins cannot be disabled or removed", { pluginId: descriptor.pluginId }, 409);
    }

    const adapterId = descriptor?.pluginId ?? pluginId;
    const adapter = adapterId ? this.externalPluginAdapters.get(adapterId) : undefined;
    if (adapter) {
      try {
        const result = await adapter.execute(operation);
        if (operation !== "check") {
          await appendDshPluginActivity(options.dshProfileDir, {
            pluginId: descriptor?.pluginId ?? adapterId,
            packageName: descriptor?.packageName ?? adapterId,
            labelI18n: descriptor?.labelI18n,
            action: operation,
            status: result?.staged ? "staged_restart" : "completed",
            startedAt,
            finishedAt: new Date().toISOString(),
            targetVersion: result?.targetVersion,
            restartRequired: Boolean(result?.staged)
          });
        }
      } catch (error) {
        await appendDshPluginActivity(options.dshProfileDir, {
          pluginId: descriptor?.pluginId ?? adapterId,
          packageName: descriptor?.packageName ?? adapterId,
          labelI18n: descriptor?.labelI18n,
          action: operation,
          status: "failed",
          startedAt,
          finishedAt: new Date().toISOString(),
          detail: error instanceof Error ? error.message : String(error)
        });
        throw error;
      }
      return this.readDshPluginCatalog();
    }

    if (descriptor) {
      if (operation === "enable" || operation === "disable") {
        await setOptionalPluginEnabled(options.dshProfileDir, descriptor.pluginId, operation === "enable");
        const disabledAtBoot = new Set(options.dshDisabledAtBoot ?? []);
        const wasActive = !disabledAtBoot.has(descriptor.pluginId);
        const nextEnabled = operation === "enable";
        const restartRequired = nextEnabled !== wasActive;
        await appendDshPluginActivity(options.dshProfileDir, {
          pluginId: descriptor.pluginId,
          packageName: descriptor.packageName,
          action: operation,
          status: restartRequired ? "staged_restart" : "completed",
          startedAt,
          finishedAt: new Date().toISOString(),
          restartRequired
        });
        return this.readDshPluginCatalog();
      }
      if (operation === "update") {
        await this.updateDshPlugins({ packages: [descriptor.packageName] });
        return this.readDshPluginCatalog({ includeUpdates: true });
      }
      if (operation === "check") {
        return this.readDshPluginCatalog({ includeUpdates: true });
      }
      throw new ThreadAdapterError("dsh_plugin_operation_unsupported", "Bundled optional plugin does not support install or uninstall", { pluginId: descriptor.pluginId, operation }, 409);
    }

    let validatedPkg;
    try {
      validatedPkg = validateExternalDshPackageName(packageName ?? pluginId);
    } catch (error) {
      throw new ThreadAdapterError("invalid_request", error instanceof Error ? error.message : `Unknown DSH plugin: ${String(pluginId)}`, { pluginId, packageName }, 400);
    }
    const activeExternal = new Set(options.dshActiveExternalPlugins ?? []);
    try {
      const result = await manageExternalNpmDshPlugin({
        home: options.dshHome,
        installAnchor: options.dshInstallAnchor,
        dir: options.dshProfileDir,
        packageName: validatedPkg,
        operation,
        activeAtBoot: activeExternal.has(validatedPkg)
      });
      if (operation !== "check") {
        const record = readUserExternalDshPlugins(options.dshProfileDir)[validatedPkg];
        await appendDshPluginActivity(options.dshProfileDir, {
          pluginId: validatedPkg,
          packageName: validatedPkg,
          labelI18n: record?.labelI18n ?? { zh: validatedPkg, en: validatedPkg },
          action: operation,
          status: result.restartRequired ? "staged_restart" : "completed",
          startedAt,
          finishedAt: new Date().toISOString(),
          targetVersion: result.version,
          restartRequired: Boolean(result.restartRequired)
        });
      }
      return this.readDshPluginCatalog();
    } catch (error) {
      await appendDshPluginActivity(options.dshProfileDir, {
        pluginId: validatedPkg,
        packageName: validatedPkg,
        action: operation,
        status: "failed",
        startedAt,
        finishedAt: new Date().toISOString(),
        detail: error instanceof Error ? error.message : String(error)
      });
      if (error instanceof ThreadAdapterError) throw error;
      throw new ThreadAdapterError(error?.code ?? "dsh_plugin_operation_failed", error instanceof Error ? error.message : String(error), { pluginId: validatedPkg, operation }, 409);
    }
  }

  readCarrierCapabilities() {
    const env = this.linkOptions?.env ?? process.env;
    return resolveCarrierCapabilities({
      env,
      platform: process.platform,
      arch: process.arch,
      setLogDirectorySupported: typeof this.carrierDiagnostics?.openLogDirectory === "function",
      nativeFileDialogSupported: env.OPL_DESKTOP_CARRIER === "1",
      localPathRevealSupported: env.OPL_DESKTOP_CARRIER === "1",
      standaloneLinkRunning: Boolean(this.standaloneLinkHost),
      desktopLinkManaged: Boolean(this.desktopLinkManaged)
    });
  }

  capabilities() {
    return {
      localHost: true,
      applicationHost: "deepseek_harness",
      dshProfile: "opl-studio",
      appServerAvailable: this.codex.capabilities().available,
      threadAdapter: this.codex.capabilities().threadAdapter,
      appServerError: this.codex.capabilities().appServerError,
      oplPassthrough: this.framework.capabilities(),
      carrierCapabilities: this.readCarrierCapabilities()
    };
  }

  async invoke(method, payload = {}) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new ThreadAdapterError("invalid_request", "Host payload must be an object", {}, 400);
    }

    if (linkOperations.has(method) || ["readLinkDevices", "setLinkBackgroundService", "openLinkMenuBar"].includes(method)) {
      return this.invokeLink(method, payload);
    }
    switch (method) {
      case "requestSettingsSearchLog": return this.settingsSearchLog(payload);
      case "beginWindowDrag": return this.platform.beginWindowDrag();
      case "readHostPluginInventory": return this.readHostPluginInventory();
      case "readClientModuleGraph": return this.readClientModuleGraph();
      case "readClientModuleBoot": return this.readClientModuleBoot();
      case "readClientModuleBundle": return this.readClientModuleBundle(payload);
      case "readDshPluginUpdates": {
        const options = this.hostContext?.get("oplStudioHostOptions");
        if (!options?.dshHome || !options?.dshInstallAnchor) throw new ThreadAdapterError("dsh_profile_unavailable", "The active DSH profile is unavailable", {}, 503);
        const channel = this.#resolveRequestedChannel(payload?.channel);
        const projection = await checkRegistryUpdates({ home: options.dshHome, installAnchor: options.dshInstallAnchor, channel, cwd: path.dirname(options.dshInstallAnchor) });
        const profileBootRecovery = this.profileBootRecovery ?? readProfileBootRecovery(options.dshProfileDir);
        const withRecovery = profileBootRecovery ? { ...projection, profileBootRecovery } : projection;
        this.latestDshPluginUpdates = withRecovery;
        return withRecovery;
      }
      case "updateDshPlugins": return this.updateDshPlugins(payload);
      case "syncAllDshPluginUpdates": return this.syncAllDshPluginUpdates();
      case "readDshPluginCatalog": return this.readDshPluginCatalog(payload);
      case "manageDshPlugin": return this.manageDshPlugin(payload);
      case "readSuperagent": return this.hostContext.get("oplSuperagent").read();
      case "executeSuperagent": {
        const service = this.hostContext.get("oplSuperagent");
        if (payload.operation === "start") return service.start();
        if (payload.operation === "stop") return service.stop();
        throw new ThreadAdapterError("invalid_request", "Unknown Superagent operation", {}, 400);
      }
      case "readTeamBots": return this.hostContext.get("oplTeamBots").read();
      case "executeTeamBot": return this.hostContext.get("oplTeamBots").execute(payload);
      case "readWorkbenchEmbedTargets": return [
        this.hostContext?.get("oplTeamBots")?.embedTarget?.(),
        this.hostContext?.get("oplSuperagent")?.embedTarget?.()
      ].filter(Boolean);
      case "readWorkbenchEmbedTarget": {
        const key = payload?.kind === "superagent" ? "oplSuperagent" : "oplTeamBots";
        return this.hostContext?.get(key)?.embedTarget?.() ?? null;
      }
      case "readState": {
        const profile = payload.profile ?? "fast";
        const includeSetup = payload.includeSetup === true;
        const state = (await this.consumeStartupStateWarmup?.(profile, includeSetup))
          ?? await this.opl.readState(profile, includeSetup);
        let carrierDiagnostics;
        try {
          carrierDiagnostics = await this.carrierDiagnostics.read();
        } catch {
          carrierDiagnostics = unavailableCarrierDiagnostics("carrier_diagnostics_read_failed");
        }
        return {
          ...state, carrierDiagnostics,
          ...(this.updateMaintenance ? { managedUpdateMaintenance: this.updateMaintenance.snapshot() } : {})
        };
      }
      case "readInitialize": return this.opl.readInitialize();
      case "readFullDrilldown": return this.opl.readFullDrilldown();
      case "readDomainDetailView": return this.opl.readDomainDetailView(payload);
      case "readContribution": return this.opl.readContribution(payload);
      case "executeAction": return this.executeAction(payload);
      case "listMcpApps": return this.mcpApps.list(payload);
      case "openMcpApp": return this.mcpApps.open(payload);
      case "callMcpAppTool": return this.mcpApps.call(payload);
      case "readMcpAppResource": return this.mcpApps.read(payload);
      case "closeMcpApp": return this.mcpApps.close(payload);
      case "readCodexModels": return this.router.listModels();
      case "readCarrierCapabilities": return this.readCarrierCapabilities();
      case "readComputerUse": return this.codex.readComputerUse();
      case "setComputerUse": return this.codex.setComputerUse(payload);
      case "performComputerUseAction": return this.codex.performComputerUseAction(payload);
      case "readCodexCapabilities": return this.router.listCapabilities(payload.threadId);
      case "readCodexPermissionProfiles": return this.transport.listPermissionProfiles();
      case "pickFiles": return this.platform.pickFiles(payload);
      case "pickDirectory": return this.platform.pickDirectory(payload);
      case "revealLocalPath": {
        if (typeof payload?.path !== "string" || !path.isAbsolute(payload.path) || payload.path.includes("\0")) throw new Error("An absolute local path is required");
        await this.platform.accessWorkspacePath({ path: payload.path, action: "reveal" });
        return;
      }
      case "classifyInputPaths": return this.platform.classifyInputPaths(payload);
      case "releaseInputs": return this.platform.releaseInputs(payload);
      case "notifyCompletion": return this.platform.notifyCompletion(payload);
      case "statWorkspacePreviewFile": return previewResult(() => this.workspacePreview.stat(payload));
      case "readWorkspacePreviewTextPage": return previewResult(() => this.workspacePreview.readTextPage(payload));
      case "readWorkspacePreviewBytes": return previewResult(() => this.workspacePreview.readBytes(payload));
      case "readOfficePreviewEngineStatus": return this.officePreviewEngine?.status()
        ?? { installed: false, enabled: false, engineState: "not_installed", generation: "", version: null };
      case "renderWorkspaceOfficePreview": return previewResult(() => this.workspacePreview.withFile(payload, file =>
        this.officePreviewEngine?.render(file, payload.sessionId) ?? {
          ok: false, error: { code: "document-render/failed", message: "Office preview engine unavailable",
            details: { reason: "unavailable", engineState: "not_installed" } }
        }), { result: true });
      case "listThreadWorkspace": return this.threadWorkspace.list(payload);
      case "readThreadWorkspaceFile": return this.threadWorkspace.read(payload);
      case "readThreadWorkspaceGit": return this.threadWorkspace.git(payload);
      case "readThreadWorkspaceBytes": return this.threadWorkspace.readBytes(payload);
      case "searchThreadWorkspace": return this.threadWorkspace.search(payload);
      case "accessThreadWorkspace": {
        if (!["open", "reveal"].includes(payload?.action)) throw new ThreadAdapterError("invalid_workspace_action", "Desktop file action must be open or reveal", {}, 400);
        const resolved = await this.threadWorkspace.resolveAccess(payload);
        await this.platform.accessWorkspacePath({ path: resolved.target, action: payload.action });
        return { accepted: true };
      }
      case "listMaterialSpaces": return this.materialsSpace.listSpaces(payload);
      case "scanProjectDeliverables": return this.materialsSpace.scanDeliverables(payload);
      case "listProjectWorkspace": return this.materialsSpace.listWorkspace(payload);
      case "searchProjectWorkspace": return this.materialsSpace.searchWorkspace(payload);
      case "readProjectWorkspaceBytes": return this.materialsSpace.readBytes(payload);
      case "accessProjectWorkspace": {
        if (!["open", "reveal"].includes(payload?.action)) throw new ThreadAdapterError("invalid_workspace_action", "Desktop file action must be open or reveal", {}, 400);
        const resolved = await this.materialsSpace.resolveAccess(payload);
        await this.platform.accessWorkspacePath({ path: resolved.target, action: payload.action });
        return { accepted: true };
      }
      case "openLogDirectory": return this.carrierDiagnostics.openLogDirectory?.()
        ?? Promise.reject(new ThreadAdapterError("desktop_capability_unavailable", "Log folder access is unavailable", {}, 501));
      case "setLogDirectory": return this.carrierDiagnostics.setLogDirectory?.(payload)
        ?? unsupportedLogDirectoryUpdate();
      case "sendMessage": return this.router.sendMessage(payload);
      case "acceptMessage": return this.router.acceptMessage(payload);
      case "listPendingServerRequests": return this.transport.listPendingServerRequests();
      case "respondToServerRequest": return this.transport.respondToServerRequest(payload?.id, payload?.response ?? {});
      case "steerTurn": return this.router.steerMessage(payload);
      case "interruptTurn": return this.router.interruptMessage(payload);
      case "loginGatewayAccount": {
        const result = await this.gatewayAccountLogin(payload);
        if (result?.ok || result?.stateRefreshRequired) {
          this.router?.clearModelCache?.();
          await this.agy?.reloadConfiguration?.().catch(() => {});
          this.linkCompanion?.notifyHarnessesChanged?.();
          this.syncLinkWithGatewayAccount().catch(() => {});
        }
        return result;
      }
      case "configureCodexApiKey": return this.configureCodexApiKey(payload);
      case "approveConnectionAccess": return this.connectionAccessApproval(payload);
      case "readNativeAppUpdateStatus": return this.nativeUpdater.perform("status", payload);
      case "checkNativeAppUpdate": return this.nativeUpdater.perform("check", payload);
      case "applyNativeAppUpdate": return this.nativeUpdater.perform("apply", payload);
      case "restartNativeApp": return this.nativeUpdater.perform("restart", payload);
      case "listThreads": return this.router.listThreads(payload);
      case "readThread": return this.router.readThread(payload);
      case "resumeThread": return this.router.resumeThread(payload);
      case "forkThread": return this.router.forkThread(payload);
      case "renameThread": return this.router.renameThread(payload);
      case "deleteThread": return this.router.deleteThread(payload);
      case "setArchived": return this.router.setArchived(payload);
      default:
        throw new ThreadAdapterError(
          "host_method_not_found",
          `Unknown host method: ${String(method)}`,
          { method },
          404
        );
    }
  }

  async close() {
    if (!this.managedByDsh) this.mcpApps.dispose();
    this.startupStateWarmup = null;
    this.closePromise ??= (async () => {
      this.framework.off?.("event", this.onFrameworkEvent);
      this.codex.off?.("event", this.onCodexEvent);
      this.agy?.off?.("event", this.onAgyEvent);
      clearTimeout(this.linkOwnershipTimer);
      this.linkOwnershipTimer = undefined;
      this.disposeLinkRoutes?.();
      await this.linkOperation?.catch(() => {});
      await this.stopEmbeddedLinkInternet();
      await this.linkCompanion?.close();
      await this.updateMaintenance?.close();
      await this.officePreviewEngine?.close();
      await Promise.allSettled([...this.manualUpdateOperations]);
      if (this.managedByDsh && this.hostContext) {
        await this.framework.close();
        await this.hostContext.get("oplTeamBots")?.dispose();
        await this.hostContext.get("oplSuperagent")?.stop();
        await this.agy?.close?.();
        await this.codex.close();
        await this.hostContext.fiber.dispose();
        return;
      }
      await this.framework.close();
      await this.agy?.close?.();
      await this.codex.close();
    })();
    return this.closePromise;
  }
}

