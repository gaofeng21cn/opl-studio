import { useEffect } from "react";
import type { Context } from "@deepseek-ai/cordis";
import { createSnapshotStore } from "@deepseek-ai/dsh-client-store";
import {
  applyContextMenus, createContextMenuBindings, EditProjectDialog, SessionRenameDialog,
  type ContextMenus, type ContextMenuTarget, type MenuPoint,
  type SessionRenameTarget, type WorkspaceActionRequest,
} from "../../integrations/deepseek-harness/studioMenus.mjs";
import type { SlotRegistry } from "@gaofeng21cn/opl-dsh-adapters/dsh-shell";
import { createEcosystemLocale } from "../../integrations/deepseek-harness/ecosystemClients";
import type { OplStudioSurface } from "../oplStudioSurface";
import { translate, useClientContext, useDshSnapshot, useStudio } from "./studioContext";

const controllers = new WeakMap<Context, ReturnType<typeof createStudioMenus>>();
const emptyUnavailableDirectories: ReadonlySet<string> = new Set();
const emptyEnvironments: readonly never[] = [];

function createStudioMenus(ctx: Context) {
  let surface: OplStudioSurface | undefined;
  let disposed = false;
  let renderedLocale = "en";
  const surfaceRevision = createSnapshotStore(0);
  const workspaceAction = createSnapshotStore<WorkspaceActionRequest | null>(null);
  const editProjectRequest = createSnapshotStore<string | null>(null);
  const renameRequest = createSnapshotStore<SessionRenameTarget | null>(null);
  const shortcutState = createSnapshotStore({ searchRequest: 0, addRequested: false, directoryBusy: false });
  const locale = createEcosystemLocale(() => surface?.locale ?? "en");
  // The native menu service owns only window-local presentation. These isolated
  // projections supply its copy and current shortcut catalog, never DSH sessions.
  ctx.provide("locale", locale);
  const menuScope = ctx.isolate("shortcuts");
  menuScope.provide("shortcuts", { catalog: createSnapshotStore([]) });
  applyContextMenus(menuScope, { resolutionTimeoutMs: 1000 });
  // Both services are already provided by this same constructing fiber; its
  // active flag is published only after this synchronous installer returns.
  const menus = menuScope.get("contextMenus", false) as ContextMenus;
  const slots = menuScope.get("slots", false) as SlotRegistry;
  slots.installLocale(locale);
  const bindings = createContextMenuBindings(
    (target, point, opener) => (opener === undefined ? menus.open(target, point) : menus.open(target, point, { opener })),
    () => !disposed
  );
  const t = (key: string, params?: Record<string, unknown>) => translate(surface?.locale ?? "en", key, params);
  const currentSession = (id: string) => surface?.threadDirectoryStatus === "ready"
    ? surface.threadProjects.flatMap(project => project.threads).find(thread => thread.id === id) : undefined;
  const currentWorkspace = (id: string) => surface?.threadDirectoryStatus === "ready"
    ? surface.threadProjects.find(project => project.id === id && !project.projectless) : undefined;
  const requireSession = (id: string) => {
    if (!currentSession(id) || !surface) throw new Error(t("placeholder.unavailable"));
    return surface;
  };
  const requireWorkspace = (id: string) => {
    if (!currentWorkspace(id) || !surface) throw new Error(t("placeholder.unavailable"));
    return surface;
  };
  const requestSessionRename = (sessionId: string, currentTitle: string) => {
    requireSession(sessionId);
    renameRequest.set({ sessionId, currentTitle });
  };
  const settleSessionRename = () => renameRequest.set(null);
  const renameSession = async (sessionId: string, title: string) => requireSession(sessionId).renameSession(sessionId, title);
  const requestEditProject = (workspaceId: string) => {
    requireWorkspace(workspaceId);
    editProjectRequest.set(workspaceId);
  };
  const settleEditProject = () => editProjectRequest.set(null);
  const saveProject = async (project: { workspaceId: string }, change: { readonly title?: string }) => {
    if (change.title !== undefined) {
      await requireWorkspace(project.workspaceId).renameWorkspace(project.workspaceId, change.title);
    }
  };
  const requestWorkspaceDelete = (workspaceId: string, displayTitle: string) => {
    requireWorkspace(workspaceId);
    workspaceAction.set({ action: "delete", workspaceId, displayTitle });
  };
  const currentWorkspaceItems = () => (surface?.threadProjects ?? [])
    .filter(project => !project.projectless)
    .map(project => ({
      workspaceId: project.id,
      defaultEnvironmentId: `env:${project.id}`,
      path: project.workspace ?? project.label,
      title: project.label,
      sessionIds: project.threads.map(thread => thread.id),
      createdAt: "",
      updatedAt: ""
    }));
  ctx.effect(() => menus.register({
    id: "opl-studio.session", target: "session", order: 100,
    observe: () => [surfaceRevision],
    resolve: ({ sessionId, displayTitle }) => {
      if (!currentSession(sessionId) || !surface) return [];
      const zh = surface.locale === "zh";
      const projects = surface.threadProjects.filter(project => !project.projectless);
      const owningProject = projects.find(project => project.threads.some(thread => thread.id === sessionId));
      const moveChildren = [
        ...projects.map((project) => ({
          id: `move-project:${project.id}`,
          label: owningProject?.id === project.id ? `✓ ${project.label}` : project.label,
          disabled: owningProject?.id === project.id,
          run: () => requireSession(sessionId).assignSessionProject(sessionId, project.id),
        })),
        ...(surface.directoryPickerAvailable ? [{
          id: "move-project:pick",
          label: zh ? "选择其他项目目录…" : "Choose another project folder…",
          separatorBefore: projects.length > 0,
          run: async () => {
            const activeSurface = requireSession(sessionId);
            const picked = await activeSurface.pickDirectory();
            if (!picked) return;
            await activeSurface.createWorkspace(picked);
            activeSurface.assignSessionProject(sessionId, picked);
          },
        }] : []),
      ];
      return [
        { id: "rename", label: t("rename"), run: () => requestSessionRename(sessionId, displayTitle) },
        { id: "fork", label: t("menu.fork"), run: () => requireSession(sessionId).forkThread(sessionId) },
        ...(moveChildren.length > 0 ? [{
          id: "move-to-project",
          label: owningProject
            ? (zh ? "移动到项目" : "Move to project")
            : (zh ? "关联到项目" : "Add to project"),
          separatorBefore: true,
          children: moveChildren,
        }] : []),
        ...(owningProject ? [{
          id: "detach-from-project",
          label: zh ? "移出项目（归入最近）" : "Remove from project",
          run: () => requireSession(sessionId).assignSessionProject(sessionId, null),
        }] : []),
        { id: "archive", label: t("menu.archiveSession"), separatorBefore: true,
          run: () => requireSession(sessionId).archiveThread(sessionId) },
      ];
    },
  }));
  ctx.effect(() => menus.register({
    id: "opl-studio.workspace", target: "workspace", order: 100,
    observe: () => [surfaceRevision],
    resolve: ({ workspaceId, displayTitle }) => currentWorkspace(workspaceId) ? [
      { id: "rename", label: t("rename"), run: () => requestEditProject(workspaceId) },
      { id: "delete", label: t("delete.workspace"), danger: true, separatorBefore: true,
        run: () => requestWorkspaceDelete(workspaceId, displayTitle) },
    ] : [],
  }));
  // Use the upstream dialogs so focus, IME handling, pending writes, and errors
  // follow the same implementation as the Workspace browser's other dialogs.
  slots.inject("shell.overlay", () => slots.register({
    name: "shell.overlay", id: "opl-studio-session-rename", order: 100,
    inject: () => ({ hooks: { renameRequest }, settleSessionRename, renameSession, t }),
  }, SessionRenameDialog));
  slots.inject("shell.overlay", () => slots.register({
    name: "shell.overlay", id: "opl-studio-project-edit", order: 101,
    inject: () => ({ hooks: { editProjectRequest, surfaceRevision } }),
  }, function StudioEditProjectOverlay(props: { useEditProjectRequest: <R>(s: (v: string | null) => R) => R; useSurfaceRevision: <R>(s: (v: number) => R) => R }) {
    props.useSurfaceRevision(v => v);
    const items = currentWorkspaceItems();
    return <EditProjectDialog
      useEditProjectRequest={props.useEditProjectRequest}
      useWorkspaces={(selector: (snapshot: { items: typeof items }) => unknown) => selector({ items })}
      useEnvironments={(selector: (list: readonly never[]) => unknown) => selector(emptyEnvironments)}
      useHostInfo={(selector: (info: { home: undefined }) => unknown) => selector({ home: undefined })}
      useDirectoryFlow={(selector: (occupied: boolean) => unknown) => selector(false)}
      useUnavailableDirectories={(selector: (paths: ReadonlySet<string>) => unknown) => selector(emptyUnavailableDirectories)}
      useRemoteAccess={() => false}
      renderSlot={() => null}
      saveProject={saveProject}
      settleEditProject={settleEditProject}
      checkFolders={() => undefined}
      t={t}
    />;
  }));
  ctx.effect(() => () => { disposed = true; controllers.delete(ctx); });

  const openMenu = (target: ContextMenuTarget, point: MenuPoint, mode?: "toggle") => {
    const active = menus.active.getSnapshot();
    const same = target.kind === "session" && active?.kind === "session"
      ? target.value.sessionId === active.value.sessionId
      : target.kind === "workspace" && active?.kind === "workspace"
        && target.value.workspaceId === active.value.workspaceId;
    if (mode === "toggle" && same) menus.close();
    else menus.open(target, point);
  };
  return {
    updateSurface(next: OplStudioSurface) { surface = next; },
    refresh() {
      surfaceRevision.set(surfaceRevision.getSnapshot() + 1);
      if (surface && renderedLocale !== surface.locale) {
        renderedLocale = surface.locale;
        locale.refresh();
      }
    },
    useContextMenu: () => bindings,
    useContextMenuOpener: <T,>(selector: (opener: string | null) => T): T => useDshSnapshot(menus.opener, selector),
    useContextMenuTarget: <T,>(selector: (target: ContextMenuTarget | null) => T): T => useDshSnapshot(menus.active, selector),
    useWorkspaceActionRequest: <T,>(selector: (request: WorkspaceActionRequest | null) => T): T => useDshSnapshot(workspaceAction, selector),
    useWorkspaceShortcuts: <T,>(selector: (state: ReturnType<typeof shortcutState.getSnapshot>) => T): T => useDshSnapshot(shortcutState, selector),
    openSessionMenu: (sessionId: string, displayTitle: string, point: MenuPoint, mode?: "toggle") => {
      if (currentSession(sessionId)) openMenu({ kind: "session", value: { sessionId, displayTitle } }, point, mode);
    },
    openWorkspaceMenu: (workspaceId: string, path: string, displayTitle: string, point: MenuPoint, mode?: "toggle") => {
      if (currentWorkspace(workspaceId)) openMenu({ kind: "workspace", value: { workspaceId, path, displayTitle } }, point, mode);
    },
    requestSessionRename,
    settleWorkspaceAction: () => workspaceAction.set(null),
    notifyArchivedNotOpenable: () => menus.notify(t("toast.archivedNotOpenable")),
    unarchiveSession: async (_sessionId: string): Promise<void> => {
      throw new Error(surface?.locale === "zh" ? "当前 Codex 会话接口不支持恢复归档。" : "The current Codex thread interface does not support restoring archived threads.");
    },
    requestSearch: () => shortcutState.set({ ...shortcutState.getSnapshot(), searchRequest: shortcutState.getSnapshot().searchRequest + 1 }),
    requestAddWorkspace: () => shortcutState.set({ ...shortcutState.getSnapshot(), addRequested: true }),
    closeAddWorkspace: () => shortcutState.set({ ...shortcutState.getSnapshot(), addRequested: false }),
    setDirectoryBusy: (directoryBusy: boolean) => shortcutState.set({ ...shortcutState.getSnapshot(), directoryBusy }),
  };
}

/** Mount after the shell Slot declarations, once per existing Cordis host. */
export function installStudioMenus(ctx: Context) {
  const existing = controllers.get(ctx);
  if (existing) return existing;
  const controller = createStudioMenus(ctx);
  controllers.set(ctx, controller);
  return controller;
}

/** Bind native menu presentation to the current App-owned surface. */
export function useStudioMenus() {
  const ctx = useClientContext();
  const studio = useStudio();
  const controller = controllers.get(ctx);
  if (!controller) throw new Error("Studio context menus were not installed by the DSH slot host");
  controller.updateSurface(studio);
  useEffect(() => { controller.refresh(); }, [controller, studio.locale, studio.threadProjects, studio.threadDirectoryStatus]);
  return controller;
}
