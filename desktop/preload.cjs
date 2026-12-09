const { contextBridge, ipcRenderer, webUtils } = require("electron");

const invoke = (method, payload = {}) => ipcRenderer.invoke("opl:invoke", { method, payload });
const subscriptions = new Map();
let pendingDeepLinksRequested = false;
const NATIVE_THEME_SOURCE_ATTRIBUTE = "data-ds-theme-source";
const NATIVE_THEME_SOURCE_CHANNEL = "opl:native-theme-source";

function markDocumentPlatform() {
  if (typeof document === "undefined" || typeof window === "undefined") return;
  const mark = () => {
    if (document.documentElement) document.documentElement.dataset.platform = process.platform;
  };
  if (document.documentElement) mark();
  else window.addEventListener("DOMContentLoaded", mark, { once: true });
}

markDocumentPlatform();
function syncNativeThemeSource() {
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
  const root = document.documentElement;
  if (!root) return;
  let sent;
  const send = () => {
    const source = root.getAttribute(NATIVE_THEME_SOURCE_ATTRIBUTE);
    if ((source !== "light" && source !== "dark" && source !== "system") || source === sent) return;
    sent = source;
    ipcRenderer.send(NATIVE_THEME_SOURCE_CHANNEL, source);
  };
  new MutationObserver(send).observe(root, {
    attributes: true,
    attributeFilter: [NATIVE_THEME_SOURCE_ATTRIBUTE]
  });
  send();
}

if (typeof document !== "undefined") {
  if (document.documentElement) syncNativeThemeSource();
  else window.addEventListener("DOMContentLoaded", syncNativeThemeSource, { once: true });
  window.addEventListener("pageshow", syncNativeThemeSource);
}

if (typeof document !== "undefined") ipcRenderer.on("opl:window-fullscreen", (_event, fullscreen) => {
  if (typeof document === "undefined" || typeof window === "undefined") return;
  const mark = () => {
    if (!document.documentElement) return;
    if (fullscreen) document.documentElement.dataset.fullscreen = "true";
    else delete document.documentElement.dataset.fullscreen;
  };
  if (document.documentElement) mark();
  else window.addEventListener("DOMContentLoaded", mark, { once: true });
});

function subscribeEvents(listener) {
  let observedLiveSetup = false;
  const wrapped = (_event, payload) => {
    if (payload?.method === 'desktop/runtime-setup') observedLiveSetup = true;
    listener(payload);
  };
  subscriptions.set(listener, wrapped);
  ipcRenderer.on("opl:event", wrapped);
  // Bootstrap can start before React subscribes. The snapshot endpoint never
  // waits for desktopHost, so progress remains readable during installation.
  void invoke('readDesktopSetupStatus').then(params => {
    if (params && !observedLiveSetup && subscriptions.get(listener) === wrapped) listener({ method: 'desktop/runtime-setup', params });
  }).catch(() => {});
  if (!pendingDeepLinksRequested) {
    pendingDeepLinksRequested = true;
    void invoke("readPendingDeepLinks").then((pending) => {
      if (!Array.isArray(pending)) return;
      for (const payload of pending) {
        for (const subscriber of subscriptions.values()) subscriber(null, { method: "desktop/deep-link", params: payload });
      }
    }).catch(() => { pendingDeepLinksRequested = false; });
  }
  return () => {
    const active = subscriptions.get(listener);
    if (active) ipcRenderer.removeListener("opl:event", active);
    subscriptions.delete(listener);
  };
}

contextBridge.exposeInMainWorld("oplStudio", {
  eventSourceUrl: "electron://opl",
  linkCompanion: {
    readDevices: () => invoke("readLinkDevices"),
    enableInternet: () => invoke("enableLinkInternet"),
    disableInternet: () => invoke("disableLinkInternet"),
    reconnectInternet: () => invoke("reconnectLinkInternet"),
    createPairing: request => invoke("createLinkPairing", request),
    revokeDevice: request => invoke("revokeLinkDevice", request),
    setHarnesses: request => invoke("setLinkHarnesses", request),
    setBackgroundService: request => invoke("setLinkBackgroundService", request),
    setPreferences: request => invoke("setLinkPreferences", request),
    openMenuBar: () => invoke("openLinkMenuBar")
  },
  platformCapabilities: {
    workspaceRootSelection: true,
    nativeWorkspaceFileAccess: true,
    codexInstall: true,
    modelAccessSecretInput: true,
    connectionAccessApproval: true
  },
  readSuperagent: () => invoke("readSuperagent"),
  executeSuperagent: request => invoke("executeSuperagent", request),
  readTeamBots: request => invoke("readTeamBots", request),
  executeTeamBot: request => invoke("executeTeamBot", request),
  readClientModuleGraph: () => invoke("readClientModuleGraph"),
  readClientModuleBoot: () => invoke("readClientModuleBoot"),
  readDshPluginUpdates: request => invoke("readDshPluginUpdates", request),
  updateDshPlugins: request => invoke("updateDshPlugins", request),
  readDshPluginCatalog: request => invoke("readDshPluginCatalog", request),
  manageDshPlugin: request => invoke("manageDshPlugin", request),
  requestSettingsSearchLog: request => invoke("requestSettingsSearchLog", request),
  beginWindowDrag: () => invoke("beginWindowDrag"),
  retryDesktopHost: () => invoke("retryDesktopHost"),
  readState: (profile = "fast", includeSetup) => invoke("readState", { profile, ...(includeSetup === true ? { includeSetup: true } : {}) }),
  readInitialize: () => invoke("readInitialize"),
  readFullDrilldown: () => invoke("readFullDrilldown"),
  readDomainDetailView: (request) => invoke("readDomainDetailView", request),
  readContribution: (request) => invoke("readContribution", request),
  executeAction: (request) => invoke("executeAction", request),
  listMcpApps: request => invoke("listMcpApps", request),
  openMcpApp: request => invoke("openMcpApp", request),
  callMcpAppTool: request => invoke("callMcpAppTool", request),
  readMcpAppResource: request => invoke("readMcpAppResource", request),
  closeMcpApp: request => invoke("closeMcpApp", request),
  readCodexModels: () => invoke("readCodexModels"),
  readBillionContext: () => invoke("readBillionContext"),
  setBillionContext: request => invoke("setBillionContext", request),
  manageBillionContext: request => invoke("manageBillionContext", request),
  readComputerUse: () => invoke("readComputerUse"),
  setComputerUse: request => invoke("setComputerUse", request),
  performComputerUseAction: request => invoke("performComputerUseAction", request),
  readCarrierCapabilities: () => invoke("readCarrierCapabilities"),
  readCodexCapabilities: (threadId) => invoke("readCodexCapabilities", { threadId }),
  readCodexPermissionProfiles: () => invoke("readCodexPermissionProfiles"),
  listPendingServerRequests: () => invoke("listPendingServerRequests"),
  respondToServerRequest: (request) => invoke("respondToServerRequest", request),
  pickFiles: () => invoke("pickFiles"),
  pickDirectory: () => invoke("pickDirectory"),
  revealLocalPath: (request) => invoke("revealLocalPath", request),
  resolveDroppedInputs: (files) => invoke("classifyInputPaths", {
    paths: Array.from(files ?? []).map((file) => webUtils.getPathForFile(file)).filter(Boolean)
  }),
  releaseInputs: (cleanupTokens) => invoke("releaseInputs", { cleanupTokens }),
  notifyCompletion: (request) => invoke("notifyCompletion", request),
  listThreadWorkspace: (request) => invoke("listThreadWorkspace", request),
  readThreadWorkspaceGit: (request) => invoke("readThreadWorkspaceGit", request),
  statWorkspacePreviewFile: (request) => invoke("statWorkspacePreviewFile", request),
  readWorkspacePreviewTextPage: (request) => invoke("readWorkspacePreviewTextPage", request),
  readWorkspacePreviewBytes: (request) => invoke("readWorkspacePreviewBytes", request),
  renderWorkspaceOfficePreview: (request) => invoke("renderWorkspaceOfficePreview", request),
  readOfficePreviewEngineStatus: (request) => invoke("readOfficePreviewEngineStatus", request),
  readThreadWorkspaceBytes: (request) => invoke("readThreadWorkspaceBytes", request),
  readThreadWorkspaceFile: (request) => invoke("readThreadWorkspaceFile", request),
  accessThreadWorkspace: (request) => invoke("accessThreadWorkspace", request),
  searchThreadWorkspace: (request) => invoke("searchThreadWorkspace", request),
  listMaterialSpaces: (request = {}) => invoke("listMaterialSpaces", request),
  scanProjectDeliverables: (request) => invoke("scanProjectDeliverables", request),
  listProjectWorkspace: (request) => invoke("listProjectWorkspace", request),
  searchProjectWorkspace: (request) => invoke("searchProjectWorkspace", request),
  readProjectWorkspaceBytes: (request) => invoke("readProjectWorkspaceBytes", request),
  accessProjectWorkspace: (request) => invoke("accessProjectWorkspace", request),
  openLogDirectory: () => invoke("openLogDirectory"),
  setLogDirectory: (request) => invoke("setLogDirectory", request),
  sendMessage: (request) => invoke("sendMessage", request),
  steerTurn: (request) => invoke("steerTurn", request),
  interruptTurn: (request) => invoke("interruptTurn", request),
  loginGatewayAccount: (request) => invoke("loginGatewayAccount", request),
  configureCodexApiKey: (request) => invoke("configureCodexApiKey", request),
  approveConnectionAccess: (request) => invoke("approveConnectionAccess", request),
  readNativeAppUpdateStatus: () => invoke("readNativeAppUpdateStatus"),
  checkNativeAppUpdate: () => invoke("checkNativeAppUpdate"),
  applyNativeAppUpdate: () => invoke("applyNativeAppUpdate"),
  restartNativeApp: () => invoke("restartNativeApp"),
  reloadRenderer: () => invoke("reloadRenderer"),
  listThreads: (request = {}) => invoke("listThreads", request),
  readThread: (request) => invoke("readThread", request),
  resumeThread: (request) => invoke("resumeThread", request),
  forkThread: (request) => invoke("forkThread", request),
  renameThread: (request) => invoke("renameThread", request),
  deleteThread: (request) => invoke("deleteThread", request),
  setArchived: (request) => invoke("setArchived", request),
  subscribeEvents,
  connectEvents: subscribeEvents
});
