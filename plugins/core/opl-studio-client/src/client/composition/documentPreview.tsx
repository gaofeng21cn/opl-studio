import { createContext, useContext, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import type { Context } from "@deepseek-ai/cordis";
import { createSnapshotStore } from "@deepseek-ai/dsh-client-store";
import type { FileDragActions } from "@deepseek-ai/dsh-client-ui-primitives/client";
import type { SessionProviderComponent, RenderOpts } from "@deepseek-ai/dsh-client-ui-slots/client";
import { ResourceRegistry, SidebarRightTabRegistry, type SlotRegistry } from "@gaofeng21cn/opl-dsh-adapters/dsh-shell";
import type { WorkspaceFilePreviewProps } from "@gaofeng21cn/opl-dsh-adapters/workspace-preview";
import type { OfficePreviewEngineStatus, OplStudioSurface, WorkspacePreviewBytes, WorkspacePreviewResult } from "@gaofeng21cn/opl-host-contracts";
import type { CodexThreadScope } from "./codexThreadScope";

const previewId = "@deepseek-ai/dsh-client-ui-sidebar-documentpreview";
export const documentPreviewSlot = "sidebar.right.pane.tab";

type Status = OfficePreviewEngineStatus;
type PreviewSlotProps = {
  renderSlot(slot: string, owner: object, options: RenderOpts): ReactNode;
  SessionProvider: SessionProviderComponent;
};
const PreviewContext = createContext<WorkspaceFilePreviewProps | null>(null);
const officeFile = (path: string) => /\.(?:docx?|pptx?)$/i.test(path);
const host = () => window.oplStudio as OplStudioSurface;

function decodeBytes<T extends WorkspacePreviewBytes>(result: WorkspacePreviewResult<T>) {
  if (!result.ok) return result;
  return { ok: true as const, value: { ...result.value, data: Uint8Array.from(atob(result.value.data), c => c.charCodeAt(0)) } };
}

function fileFromAddress(address: string) {
  const prefix = "dsh-resource://file/session/";
  if (!address.startsWith(prefix)) return;
  const [scope, ...segments] = address.slice(prefix.length).split("/");
  if (scope && segments.length) {
    try {
      return { sessionId: decodeURIComponent(scope), path: segments.map(decodeURIComponent).join("/") };
    } catch {
      return undefined;
    }
  }
}

export function installDocumentPreview(ctx: Context, slots: SlotRegistry) {
  const onFailure = (error: unknown) => ({
    ok: false as const, error: { code: "workspace-file/unavailable", message: String(error), details: {} }
  });
  const remote = {
    workspaceFiles: {
      stat: (sessionId: string, path: string) =>
        host().statWorkspacePreviewFile({ sessionId, path }).catch(onFailure),
      read: (sessionId: string, path: string, range: { offset?: number; limit?: number }) =>
        host().readWorkspacePreviewTextPage({ sessionId, path, range }).catch(onFailure),
      readBytes: (sessionId: string, path: string, options: { baseFile?: string; range?: { offset?: number; length?: number } }) =>
        host().readWorkspacePreviewBytes({ sessionId, path, ...options }).then(decodeBytes).catch(onFailure),
    },
    officeKit: {
      generation: () => host().readOfficePreviewEngineStatus().then(value => ({ ok: true, value: value.generation })).catch(onFailure),
      render: (sessionId: string, path: string) =>
        host().renderWorkspaceOfficePreview({ sessionId, path }).then(decodeBytes).catch(onFailure),
    },
  };
  ctx.provide("remote", remote);
  ctx.provide("remote.workspaceFiles", remote.workspaceFiles);
  ctx.provide("remote.officeKit", remote.officeKit);
  ctx.provide("sidebarRightTabs", new SidebarRightTabRegistry(ctx));
  ctx.provide("configForms", { developerTools: { enabled: createSnapshotStore(false) } });

  const resources = new ResourceRegistry(ctx);
  ctx.provide("resources", resources);
  slots.provideRoot({ keyedHooks: { resource: address => resources.source(address) } });
  ctx.effect(() => resources.register({
    protocol: "file" as never,
    async *open(address, { signal }) {
      const file = fileFromAddress(address);
      if (!file) return;
      let previous = "";
      while (!signal.aborted) {
        const result = await remote.workspaceFiles.stat(file.sessionId, file.path);
        if (signal.aborted) break;
        const revision = result.ok ? result.value.version : result.error.code;
        if (revision !== previous) {
          previous = revision;
          yield result as never;
        }
        await new Promise<void>(resolve => {
          const finish = () => { clearTimeout(timer); signal.removeEventListener("abort", finish); resolve(); };
          const timer = setTimeout(finish, 2000);
          signal.addEventListener("abort", finish, { once: true });
          if (signal.aborted) finish();
        });
      }
    }
  }));

  const drag: FileDragActions = {
    async prepare(source, signal) {
      const blob = source.kind === "blob" ? source.blob : await fetch(source.url, { signal }).then(result => result.blob());
      const file = new File([blob], source.name ?? "image", { type: blob.type });
      return { start(transfer) { transfer.items.add(file); return true; }, release() {} };
    },
    reportFailure() {}
  };
  ctx.provide("fileDrag", { actions: drag });

  for (const name of ["sidebar.right.tab.document.actions", "sidebar.right.tab.document.unpreviewable"]) {
    ctx.effect(() => slots.inject(name as never, () => slots.register({
      name, id: "opl-workspace-file-actions"
    } as never, FileActions as never)));
  }
  ctx.effect(() => slots.inject("sidebar.right.tab.document.office.native" as never, () => slots.register({
    name: "sidebar.right.tab.document.office.native"
  } as never, OfficeActivation as never)));
}

export const documentPreviewChildren = {
  [documentPreviewSlot]: {
    kind: "keyed", scope: "session", inject: { hooks: { tabInfo: (_: unknown, hook: unknown) => hook } }
  },
  "sidebar.right.pane.tab.title": {
    kind: "keyed", scope: "session", inject: { hooks: { tabInfo: (_: unknown, hook: unknown) => hook } }
  }
};

export function OfficialWorkspacePreview({ preview, scope, renderSlot, SessionProvider }: PreviewSlotProps & {
  preview: WorkspaceFilePreviewProps; scope: CodexThreadScope;
}) {
  const [generation, setGeneration] = useState("");
  useEffect(() => {
    if (!officeFile(preview.relativePath)) return;
    // Retire the mounted PDF if Settings disables, removes, or updates its engine.
    return host().subscribeEvents(event => {
      if ("method" in event && event.method === "host/dsh-plugins-updated"
        && event.params?.pluginId === "libreoffice-kit" && typeof event.params.generation === "string") {
        setGeneration(event.params.generation);
      }
    });
  }, [preview.relativePath]);
  return <DocumentTab key={generation} {...{ preview, scope, renderSlot, SessionProvider }} />;
}

function DocumentTab({ preview, scope, renderSlot, SessionProvider }: PreviewSlotProps & {
  preview: WorkspaceFilePreviewProps; scope: CodexThreadScope;
}) {
  const id = useId();
  const [ready, setReady] = useState(false);
  const path = preview.relativePath.replaceAll("\\", "/").split("/").map(encodeURIComponent).join("/");
  const address = `dsh-resource://file/session/${encodeURIComponent(preview.sessionId)}/${path}`;
  const [lifecycle] = useState(() => new AbortController());
  useEffect(() => {
    const release = scope.retainPreview(id);
    setReady(true);
    return () => { lifecycle.abort(); release(); };
  }, [scope, lifecycle, id]);
  const useTabInfo = useMemo(() => () => ({
    sidebar: { expanded: true, fullscreen: false },
    panel: { id, isFloating: false },
    tab: {
      id, contentId: address, visible: true, signal: lifecycle.signal,
      navigation: {
        address, revision: 1,
        params: { line: preview.line, startSeconds: preview.startSeconds, endSeconds: preview.endSeconds }
      },
      actions: { bindCommands: () => () => {}, close: preview.onClose, openResource() {}, openTab() {} }
    }
  }), [id, address, lifecycle, preview.line, preview.startSeconds, preview.endSeconds, preview.onClose]);
  if (!ready) return null;
  return <PreviewContext.Provider value={preview}>
    <SessionProvider session={id as never}>
      {renderSlot(documentPreviewSlot, {}, {
        entryKey: previewId, hookContext: useTabInfo,
        fallback: <p role="status">{preview.locale === "zh" ? "正在加载文档预览…" : "Loading document preview…"}</p>
      })}
    </SessionProvider>
  </PreviewContext.Provider>;
}

function FileActions() {
  const preview = useContext(PreviewContext);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!preview) return null;
  const zh = preview.locale === "zh";
  async function access(action: "open" | "reveal" | "download") {
    setBusy(true);
    setError("");
    try { await preview!.accessFile(action); }
    catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }
  return <div className="opl-workspace-file-preview-actions">
    {preview.onCopyPath && <button type="button" className="opl-preview-action-btn" onClick={preview.onCopyPath}>
      {preview.copied ? (zh ? "已复制路径" : "Copied") : (zh ? "复制路径" : "Copy path")}
    </button>}
    {preview.nativeFileAccess ? <>
      <button type="button" className="opl-preview-action-btn" disabled={busy} onClick={() => void access("open")}>
        {zh ? "用系统应用打开" : "Open in system app"}
      </button>
      <button type="button" className="opl-preview-action-btn" disabled={busy} onClick={() => void access("reveal")}>
        {zh ? "在文件管理器中显示" : "Reveal in file manager"}
      </button>
    </> : <button type="button" className="opl-preview-action-btn" disabled={busy} onClick={() => void access("download")}>
      {zh ? "下载文件" : "Download file"}
    </button>}
    {error && <span role="alert">{error}</span>}
  </div>;
}

function OfficeActivation({ resourceAddress, content, onNativeUnavailable }: {
  resourceAddress: string;
  content: { kind: string; reload?(): void };
  onNativeUnavailable(): void;
}) {
  const preview = useContext(PreviewContext);
  const [status, setStatus] = useState<Status>();
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState("");
  const needsEngine = officeFile(fileFromAddress(resourceAddress)?.path ?? "");
  useEffect(() => {
    if (!needsEngine) return;
    let current = true;
    const refresh = () => host().readOfficePreviewEngineStatus()
      .then(value => { if (current) setStatus(value); })
      .catch(reason => { if (current) setError(String(reason)); });
    const unsubscribe = host().subscribeEvents(event => {
      if ("method" in event && event.method === "host/dsh-plugins-updated") void refresh();
    });
    void refresh();
    return () => { current = false; unsubscribe?.(); };
  }, [needsEngine]);
  useEffect(() => {
    if (!needsEngine || status?.enabled) onNativeUnavailable();
  }, [needsEngine, status?.enabled, onNativeUnavailable]);
  if (!needsEngine || status?.enabled) return null;
  const zh = preview?.locale === "zh";
  async function activate() {
    setInstalling(true);
    setError("");
    try {
      await host().manageDshPlugin!({ pluginId: "libreoffice-kit", operation: status?.installed ? "enable" : "install" });
      const next = await host().readOfficePreviewEngineStatus();
      setStatus(next);
      if (next.enabled) content.reload?.();
    } catch (reason) { setError(String(reason)); }
    finally { setInstalling(false); }
  }
  return <section className="opl-office-preview-activation" aria-busy={installing}>
    <h3>{zh ? "Office 高保真预览引擎" : "Office Document Preview Engine"}</h3>
    <p>{zh ? "启用 LibreOffice Kit，即可在这里预览 Word 和 PowerPoint 的原始排版。" :
      "Enable LibreOffice Kit to preview Word and PowerPoint with their original layout."}</p>
    <button type="button" className="opl-preview-action-btn" disabled={!status || installing} onClick={() => void activate()}>
      {installing ? (zh ? "正在启用…" : "Enabling…") :
        (zh ? "一键启用并预览（免重启）" : "Enable and preview without restarting")}
    </button>
    <FileActions />
    {error && <p role="alert">{error}</p>}
  </section>;
}
