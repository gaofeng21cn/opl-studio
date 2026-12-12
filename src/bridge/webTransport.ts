import { normalizeBridgeEvent, parseEventSourceMessage } from "@gaofeng21cn/opl-host-contracts/events";
import type { OplStateReadback, OplBridgeEvent, OplStudioSurface } from "@gaofeng21cn/opl-host-contracts";

type WebSurface = OplStudioSurface;

declare global {
  interface Window {
    oplStudio?: OplStudioSurface;
  }
}

class WebTransportError extends Error {
  code: string;
  details: Record<string, unknown>;

  constructor(code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "WebTransportError";
    this.code = code;
    this.details = details;
  }
}

function deploymentUrl(path: string): string {
  return new URL(`.${path}`, document.baseURI).href;
}

const activeEventClosers = new Set<() => void>();

function closeAllActiveServerEvents(): void {
  for (const close of [...activeEventClosers]) {
    close();
  }
}

function requireAuthentication(response: Response): void {
  if (response.status !== 401) return;
  csrfTokenPromise = undefined;
  closeAllActiveServerEvents();
  globalThis.location?.replace(deploymentUrl("/login"));
  throw new WebTransportError("authentication_required", "Authentication required");
}

let csrfTokenPromise: Promise<string | null> | undefined;

async function csrfToken(): Promise<string | null> {
  csrfTokenPromise ??= fetch(deploymentUrl("/api/auth/user"))
    .then(async (response) => {
      requireAuthentication(response);
      const value = await response.json() as { csrfToken?: unknown };
      return typeof value.csrfToken === "string" ? value.csrfToken : null;
    })
    .catch((error) => {
      csrfTokenPromise = undefined;
      throw error;
    });
  return csrfTokenPromise;
}

async function authenticatedInit(init: RequestInit = {}): Promise<RequestInit> {
  const method = (init.method ?? "GET").toUpperCase();
  if (method === "GET" || method === "HEAD") return init;
  const token = await csrfToken();
  const headers = new Headers(init.headers);
  if (token) headers.set("x-csrf-token", token);
  return { ...init, headers };
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(deploymentUrl(url), await authenticatedInit(init));
  } catch (error) {
    throw new WebTransportError("local_host_unavailable", "Local WebUI host is unavailable", {
      cause: String(error)
    });
  }
  requireAuthentication(response);
  const rawText = await response.text();
  let parsed: unknown = null;
  if (rawText.trim()) {
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = null;
    }
  } else if (response.ok) {
    parsed = {};
  }
  const value = parsed && typeof parsed === "object"
    ? parsed as T & { error?: { code?: string; message?: string; details?: Record<string, unknown> } }
    : null;
  if (!value) {
    throw new WebTransportError(
      "web_transport_invalid_response",
      `Web transport failed with HTTP ${response.status}`,
      { status: response.status, preview: rawText.slice(0, 200) }
    );
  }
  const previewResult = url.startsWith("/api/workspace/preview/") && "ok" in value;
  if (!response.ok || (value.error && !previewResult)) {
    throw new WebTransportError(
      value.error?.code ?? "web_transport_error",
      value.error?.message ?? `Web transport failed with HTTP ${response.status}`,
      value.error?.details
    );
  }
  return value;
}

function postJson<T>(url: string, value: unknown): Promise<T> {
  return requestJson<T>(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(value)
  });
}

function chooseBrowserFiles(directory: boolean): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = !directory;
    if (directory) {
      input.setAttribute("webkitdirectory", "");
      input.setAttribute("directory", "");
    }
    input.addEventListener("change", () => resolve(Array.from(input.files ?? [])), { once: true });
    input.addEventListener("cancel", () => resolve([]), { once: true });
    input.click();
  });
}

async function deleteInputGroup(id: string): Promise<void> {
  await requestJson(`/api/inputs/${encodeURIComponent(id)}`, { method: "DELETE" });
}

async function stageBrowserFiles(files: readonly File[], kind: "files" | "directory"): Promise<Array<{
  kind: "file" | "folder" | "image";
  name: string;
  path: string;
  cleanupToken?: string;
  previewUrl?: string;
}>> {
  if (!files.length) return [];
  const oversized = files.find((file) => file.size > 30 * 1024 * 1024);
  if (oversized) throw new WebTransportError("upload_too_large", `${oversized.name} exceeds 30 MiB`);
  const group = await postJson<{ id: string }>("/api/inputs", { kind });
  try {
    for (const file of files) {
      const browserPath = kind === "directory"
        ? ((file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name)
        : file.name;
      await requestJson(`/api/inputs/${encodeURIComponent(group.id)}/files?path=${encodeURIComponent(browserPath)}`, {
        method: "PUT",
        headers: { "content-type": file.type || "application/octet-stream" },
        body: file
      });
    }
    const completed = await postJson<{ inputs: Array<{ kind: "file" | "folder" | "image"; name: string; path: string; cleanupToken?: string }> }>(
      `/api/inputs/${encodeURIComponent(group.id)}/complete`,
      {}
    );
    return completed.inputs.map((input) => {
      if (input.kind !== "image") return input;
      const source = files.find((file) => file.name === input.name);
      return { ...input, ...(source ? { previewUrl: URL.createObjectURL(source) } : {}) };
    });
  } catch (error) {
    await deleteInputGroup(group.id).catch(() => undefined);
    throw error;
  }
}

function createSharedServerEventSubscriber(eventSourceUrl: string): (onEvent: (event: OplBridgeEvent) => void) => () => void {
  const listeners = new Set<(event: OplBridgeEvent) => void>();
  let source: EventSource | null = null;
  let sourceOpen = false;
  let pageUnloading = false;
  let lifecycleBound = false;

  const closeSource = () => {
    sourceOpen = false;
    if (!source) return;
    source.onopen = null;
    source.onmessage = null;
    source.onerror = null;
    source.close();
    source = null;
  };

  const broadcast = (event: OplBridgeEvent) => {
    for (const listener of [...listeners]) {
      if (listeners.has(listener)) listener(event);
    }
  };

  const openSource = () => {
    if (source || pageUnloading || listeners.size === 0) return;
    const next = new EventSource(eventSourceUrl);
    next.onopen = () => {
      sourceOpen = true;
      broadcast(normalizeBridgeEvent({ type: "bridge.ready", source: eventSourceUrl }, "web_transport_sse"));
    };
    next.onmessage = (message) => {
      broadcast(parseEventSourceMessage(message.data, "web_transport_sse"));
    };
    next.onerror = () => {
      sourceOpen = false;
      broadcast(normalizeBridgeEvent({ type: "bridge.error", source: eventSourceUrl }, "web_transport_sse"));
    };
    source = next;
  };

  const onPageHide = () => {
    pageUnloading = true;
    closeSource();
  };
  const onBeforeUnload = () => {
    pageUnloading = true;
    closeSource();
  };
  const onPageShow = (event: PageTransitionEvent) => {
    pageUnloading = false;
    if (event.persisted && listeners.size > 0) openSource();
  };

  const bindLifecycle = () => {
    if (lifecycleBound || typeof window === "undefined" || typeof window.addEventListener !== "function") return;
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("pageshow", onPageShow);
    lifecycleBound = true;
  };

  const unbindLifecycle = () => {
    if (!lifecycleBound || typeof window === "undefined" || typeof window.removeEventListener !== "function") return;
    window.removeEventListener("pagehide", onPageHide);
    window.removeEventListener("beforeunload", onBeforeUnload);
    window.removeEventListener("pageshow", onPageShow);
    lifecycleBound = false;
  };

  activeEventClosers.add(() => {
    listeners.clear();
    closeSource();
    unbindLifecycle();
  });

  return (onEvent: (event: OplBridgeEvent) => void) => {
    listeners.add(onEvent);
    bindLifecycle();
    if (!source) {
      openSource();
    } else if (sourceOpen) {
      queueMicrotask(() => {
        if (listeners.has(onEvent)) {
          onEvent(normalizeBridgeEvent({ type: "bridge.ready", source: eventSourceUrl }, "web_transport_sse"));
        }
      });
    }
    return () => {
      listeners.delete(onEvent);
      if (listeners.size === 0) {
        closeSource();
        unbindLifecycle();
      }
    };
  };
}

async function downloadWorkspaceEndpoint(endpoint: string, request: { relativePath?: string; action: string }) {
  if (request.action !== "download") {
    throw new WebTransportError("desktop_capability_unavailable", "Download files to open them on this device");
  }
  const response = await fetch(deploymentUrl(endpoint), await authenticatedInit({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request)
  }));
  requireAuthentication(response);
  if (!response.ok) {
    const rawText = await response.text();
    let value: { error?: { code?: string; message?: string } } | null = null;
    try {
      value = rawText.trim() ? JSON.parse(rawText) : null;
    } catch {
      value = null;
    }
    throw new WebTransportError(value?.error?.code ?? "workspace_download_failed", value?.error?.message ?? "Unable to download workspace file");
  }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = request.relativePath?.split("/").at(-1) ?? "download";
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return { accepted: true };
}

export function installWebTransport(): void {
  const eventSourceUrl = deploymentUrl("/api/opl-events");
  const subscribeEvents = createSharedServerEventSubscriber(eventSourceUrl);
  const surface: WebSurface = {
    linkCompanion: {
      readDevices: () => requestJson("/api/link-management/devices"),
      enableInternet: () => postJson("/api/link-management/enable", {}),
      disableInternet: () => postJson("/api/link-management/disable", {}),
      reconnectInternet: () => postJson("/api/link-management/reconnect", {}),
      createPairing: request => postJson("/api/link-management/pair", request ?? {}),
      revokeDevice: request => postJson("/api/link-management/revoke", request),
      setHarnesses: request => postJson("/api/link-management/harnesses", request),
      setPreferences: request => postJson("/api/link-management/preferences", request)
    },
    eventSourceUrl,
    readClientModuleGraph: () => requestJson("/api/client-modules/graph"),
    readDshPluginUpdates: (request) => requestJson(`/api/host/plugin-updates${request?.channel ? `?channel=${encodeURIComponent(request.channel)}` : ""}`),
    updateDshPlugins: request => postJson("/api/host/plugin-update", request),
    readDshPluginCatalog: (request) => {
      const params = new URLSearchParams();
      if (request?.includeUpdates) params.set("includeUpdates", "1");
      if (request?.channel) params.set("channel", request.channel);
      const qs = params.toString();
      return requestJson(`/api/host/plugin-catalog${qs ? `?${qs}` : ""}`);
    },
    manageDshPlugin: request => postJson("/api/host/plugin-manage", request),
    platformCapabilities: {
      workspaceRootSelection: false,
      nativeWorkspaceFileAccess: false,
      codexInstall: false,
      modelAccessSecretInput: true,
      connectionAccessApproval: true
    },
    requestSettingsSearchLog: async request => {
      const response = await fetch(deploymentUrl(`/api/settings-search-log${request.count ? "?count=1" : ""}`), await authenticatedInit({
        method: request.method,
        ...(request.method === "POST" ? { body: request.body, headers: { "content-type": "application/json" } } : {}),
      }));
      return { status: response.status, body: await response.text() };
    },
    readSuperagent: () => postJson("/api/superagent/read", {}),
    executeSuperagent: request => postJson("/api/superagent/action", request),
    readTeamBots: () => postJson("/api/teams/read", {}),
    executeTeamBot: request => postJson("/api/teams/action", request),
    beginWindowDrag: () => undefined,
    readState: (profile = "fast", includeSetup) => requestJson<OplStateReadback>(
      `/api/opl/state?profile=${encodeURIComponent(profile)}${includeSetup === true ? "&includeSetup=1" : ""}`
    ),
    readInitialize: () => requestJson("/api/opl/initialize"),
    readFullDrilldown: () => requestJson("/api/opl/drilldown"),
    readDomainDetailView: (request) => postJson("/api/opl/view/read", request),
    readContribution: (request) => postJson("/api/opl/contribution/read", request),
    executeAction: (request) => postJson("/api/opl/action", request),
    listMcpApps: request => postJson("/api/mcp-apps/list", request),
    openMcpApp: request => postJson("/api/mcp-apps/open", request),
    callMcpAppTool: request => postJson("/api/mcp-apps/call", request),
    readMcpAppResource: request => postJson("/api/mcp-apps/read", request),
    closeMcpApp: request => postJson("/api/mcp-apps/close", request),
    readCodexModels: () => requestJson("/api/codex/models"),
    readComputerUse: () => requestJson("/api/codex/computer-use"),
    setComputerUse: request => postJson("/api/codex/computer-use", request),
    performComputerUseAction: request => postJson("/api/codex/computer-use/action", request),
    readCodexCapabilities: (threadId) => requestJson(`/api/codex/capabilities${threadId ? `?threadId=${encodeURIComponent(threadId)}` : ""}`),
    readCodexPermissionProfiles: () => requestJson("/api/codex/permission-profiles"),
    listPendingServerRequests: () => requestJson("/api/codex/pending-requests"),
    respondToServerRequest: (request) => postJson("/api/codex/respond-request", request),
    pickFiles: () => chooseBrowserFiles(false).then((files) => stageBrowserFiles(files, "files")),
    revealLocalPath: () => Promise.reject(new Error("Local installation locations can be opened in the desktop app.")),
    pickDirectory: () => chooseBrowserFiles(true).then((files) => stageBrowserFiles(files, "directory")),
    resolveDroppedInputs: (files) => stageBrowserFiles(files, "files"),
    releaseInputs: async (cleanupTokens) => {
      await Promise.all([...new Set(cleanupTokens)].map((token) => deleteInputGroup(token)));
    },
    notifyCompletion: async ({ threadId, title, body }) => {
      if (!("Notification" in globalThis) || Notification.permission !== "granted") return;
      const notification = new Notification(title, { body });
      notification.onclick = () => {
        globalThis.focus();
        globalThis.dispatchEvent(new CustomEvent("opl:open-thread", { detail: { threadId } }));
        notification.close();
      };
    },
    listThreadWorkspace: (request) => postJson("/api/threads/workspace/list", request),
    readThreadWorkspaceGit: (request) => postJson("/api/threads/workspace/git", request),
    statWorkspacePreviewFile: (request) => postJson("/api/workspace/preview/stat", request ?? {}),
    readWorkspacePreviewTextPage: (request) => postJson("/api/workspace/preview/text", request ?? {}),
    readWorkspacePreviewBytes: (request) => postJson("/api/workspace/preview/bytes", request ?? {}),
    renderWorkspaceOfficePreview: (request) => postJson("/api/workspace/preview/office", request ?? {}),
    readOfficePreviewEngineStatus: (request) => postJson("/api/workspace/preview/engine", request ?? {}),
    readThreadWorkspaceBytes: (request) => postJson("/api/threads/workspace/bytes", request),
    readThreadWorkspaceFile: (request) => postJson("/api/threads/workspace/read", request),
    accessThreadWorkspace: (request) => downloadWorkspaceEndpoint("/api/threads/workspace/download", request),
    searchThreadWorkspace: (request) => postJson("/api/threads/workspace/search", request),
    listMaterialSpaces: (request = {}) => postJson("/api/materials/spaces", request),
    scanProjectDeliverables: (request) => postJson("/api/materials/deliverables", request),
    listProjectWorkspace: (request) => postJson("/api/materials/workspace/list", request),
    searchProjectWorkspace: (request) => postJson("/api/materials/workspace/search", request),
    readProjectWorkspaceBytes: (request) => postJson("/api/materials/workspace/bytes", request),
    accessProjectWorkspace: (request) => downloadWorkspaceEndpoint("/api/materials/workspace/download", request),
    openLogDirectory: () => Promise.reject(new Error("Log folder access requires the desktop app")),
    setLogDirectory: () => Promise.resolve({
      schema: "opl_app_log_directory_update.v1",
      owner: "one-person-lab-app_native_host",
      carrier: "standalone_headless_webui",
      action: "application.setLogDirectory",
      status: "unsupported",
      success: false,
      reasonCode: "desktop_host_required"
    }),
    sendMessage: (request) => postJson("/api/send-message", request),
    steerTurn: (request) => postJson("/api/turns/steer", request),
    interruptTurn: (request) => postJson("/api/turns/interrupt", request),
    loginGatewayAccount: (request) => postJson("/api/opl-runtime/gateway-account-login", request),
    configureCodexApiKey: (request) => postJson("/api/opl-runtime/configure-codex", request),
    approveConnectionAccess: (request) => postJson("/api/opl-runtime/connection-access-approve", request),
    readNativeAppUpdateStatus: () => requestJson("/api/native-app-update/status"),
    checkNativeAppUpdate: () => postJson("/api/native-app-update/check", {}),
    applyNativeAppUpdate: () => postJson("/api/native-app-update/apply", {}),
    restartNativeApp: () => postJson("/api/native-app-update/restart", {}),
    reloadRenderer: async () => {
      if (typeof window !== "undefined" && typeof window.location?.reload === "function") {
        window.location.reload();
        return { accepted: true, mode: "renderer_reload" as const };
      }
      return { accepted: false, mode: "renderer_reload" as const };
    },
    listThreads: (request = {}) => postJson("/api/threads/list", request),
    readThread: (request) => postJson("/api/threads/read", request),
    resumeThread: (request) => postJson("/api/threads/resume", request),
    forkThread: (request) => postJson("/api/threads/fork", request),
    renameThread: (request) => postJson("/api/threads/rename", request),
    deleteThread: (request) => postJson("/api/threads/delete", request),
    setArchived: (request) => postJson(request.archived ? "/api/threads/archive" : "/api/threads/unarchive", request),
    subscribeEvents,
    connectEvents: subscribeEvents
  };
  window.oplStudio = surface;
}
