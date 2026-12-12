import type { Context } from "@deepseek-ai/cordis";
import type {
  SettingsGeneralItemOwnerProps,
  SettingsHeaderOwnerProps,
  SettingsOnboardingOwnerProps,
  SettingsSectionOwnerProps,
} from "@deepseek-ai/dsh-client-ui-settings/client";
import type { SlotRegistry } from "@gaofeng21cn/opl-dsh-adapters/dsh-shell";
import {
  agentEn,
  agentZh,
  conversationEn,
  conversationZh,
  modelEn,
  modelZh,
  settingsEn,
  settingsZh,
  sidebarEn,
  sidebarZh,
  workspaceEn,
  workspaceZh
} from "@gaofeng21cn/opl-dsh-adapters/dsh-locales";
import { createContext, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode, type RefObject } from "react";
export { SettingsNavigationContext } from "../../workbench/settings/types";
import type { OplStudioSurface } from "../oplStudioSurface";
import type { WorkspaceId } from "@deepseek-ai/dsh-api-workspace-controller/client";
import type { DocumentPortalProps } from "@gaofeng21cn/opl-dsh-adapters/dsh-shell";

export function fallbackDocumentPortal({ children }: DocumentPortalProps) { return <>{children}</>; }
export function useFallbackDocumentPortal() { return fallbackDocumentPortal; }
type SidebarPanelActionsOwnerProps = {
  entries: readonly { id: string; label: string; pinned: boolean; active?: boolean }[];
  onOpen(id: string): void;
  onPinnedChange(id: string, pinned: boolean): void;
  onDismiss(): void;
};
type SidebarSectionHookContext = { useSectionScroller: () => { bindScrollerRef: (element: HTMLElement | null) => void } };
type SidebarSectionInjected = { hooks: { sectionScroller: (standard: unknown, context: SidebarSectionHookContext) => SidebarSectionHookContext["useSectionScroller"] } };
type ConversationHeroWorkspaceOwnerProps = {
  open: boolean;
  anchorRef?: RefObject<HTMLElement>;
  selectedId?: WorkspaceId | undefined;
  onPick: (workspaceId: WorkspaceId) => void;
  onClose: () => void;
};

declare module "@deepseek-ai/dsh-client-ui-slots/client" {
  interface SlotMap {
    sidebar: { kind: "single"; scope: "root"; owner: { collapsed: boolean; width: number; drawer: boolean } };
    main: { kind: "keyed"; scope: "root"; owner: object };
    rightbar: { kind: "single"; scope: "root"; owner: { width: number; viewportWidth: number; canShow: boolean } };
    "shell.overlay": { kind: "list"; scope: "root"; owner: object };
    "shell.leading": { kind: "single"; scope: "root"; owner: object };
    "shell.bottom": { kind: "single"; scope: "root"; owner: object };
    "sidebar.workspaces": { kind: "single"; scope: "root"; owner: { wide: boolean; expandSidebar(): void }; hookContext: SidebarSectionHookContext; inject: SidebarSectionInjected };
    "sidebar.settings": { kind: "single"; scope: "root"; owner: { wide: boolean } };
    "sidebar.footer.action": { kind: "list"; scope: "root"; owner: { wide: boolean } };
    "sidebar.panellist": { kind: "list"; scope: "root"; owner: { size: number; active: boolean } };
    "sidebar.panellist.actions": { kind: "list"; scope: "root"; owner: SidebarPanelActionsOwnerProps };
    "conversation.session.header": { kind: "single"; scope: "root"; owner: object };
    "conversation.session": { kind: "single"; scope: "root"; owner: object };
    "conversation.composer.bar": { kind: "single"; scope: "root"; owner: Record<string, unknown> };
    "conversation.input.overlay": { kind: "single"; scope: "root"; owner: object };
    "conversation.input.left": { kind: "list"; scope: "root"; owner: object };
    "conversation.input.right": { kind: "list"; scope: "root"; owner: object };
    "conversation.input.plan": { kind: "single"; scope: "root"; owner: object };
    "conversation.input.permission": { kind: "single"; scope: "root"; owner: object };
    "conversation.input.model": { kind: "single"; scope: "root"; owner: object };
    "conversation.input.dock": { kind: "list"; scope: "root"; owner: object };
    "conversation.composer.dock": { kind: "list"; scope: "root"; owner: object };
    "conversation.hero.workspace": { kind: "single"; scope: "root"; owner: ConversationHeroWorkspaceOwnerProps };
    "conversation.hero.agentPreset": { kind: "single"; scope: "root"; owner: object };
    "settings.trigger": { kind: "single"; scope: "root"; owner: { wide: boolean } };
    "settings.header": { kind: "single"; scope: "root"; owner: SettingsHeaderOwnerProps };
    "settings.action": { kind: "list"; scope: "root"; owner: SettingsHeaderOwnerProps };
    "settings.close": { kind: "single"; scope: "root"; owner: SettingsHeaderOwnerProps };
    "settings.section": { kind: "list"; scope: "root"; owner: SettingsSectionOwnerProps };
    "settings.section.icon": { kind: "list"; scope: "root"; inline: true; owner: { size: number; active: boolean } };
    "settings.general.item": { kind: "list"; scope: "root"; owner: SettingsGeneralItemOwnerProps };
    "settings.onboarding": { kind: "list"; scope: "root"; owner: SettingsOnboardingOwnerProps };
    "composer.palette": { kind: "list"; scope: "root"; owner: object };
    "runtime.detail": { kind: "list"; scope: "root"; owner: object };
  }
}

const focusableSelector = 'summary, button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
export const SettingsContributionSlotContext = createContext<((options?: { only?: string }) => ReactNode) | null>(null);

export function focusableElements(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>(focusableSelector))
    .filter((element) => !element.closest('[hidden], [aria-hidden="true"]') && element.getClientRects().length > 0 && element.checkVisibility?.() !== false);
}

export function useSettingsDialogFocus(rootRef: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    let dialog: HTMLElement | null = null;
    let restoreTarget: HTMLElement | null = null;
    const trapFocus = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || !dialog) return;
      const activeModal = document.activeElement?.closest<HTMLElement>('[role="dialog"][aria-modal="true"]');
      if (activeModal && activeModal !== dialog) return;
      const focusable = focusableElements(dialog);
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const current = document.activeElement as HTMLElement | null;
      const currentIndex = current ? focusable.indexOf(current) : -1;
      const wrapBackward = event.shiftKey && currentIndex <= 0;
      const wrapForward = !event.shiftKey && currentIndex === focusable.length - 1;
      if (!dialog.contains(current) || wrapBackward || wrapForward) {
        event.preventDefault();
        (event.shiftKey ? focusable.at(-1) : focusable[0])?.focus();
      }
    };

    const syncDialog = () => {
      const nextDialog = document.querySelector<HTMLElement>('[data-shortcut-modal="settings"][role="dialog"]');
      if (nextDialog === dialog) return;
      if (nextDialog) {
        dialog = nextDialog;
        restoreTarget = root.querySelector<HTMLElement>('button[aria-haspopup="dialog"]');
        document.addEventListener("keydown", trapFocus, true);
        return;
      }
      if (dialog) {
        dialog = null;
        document.removeEventListener("keydown", trapFocus, true);
        const target = restoreTarget;
        requestAnimationFrame(() => {
          if (target?.isConnected) target.focus();
        });
      }
    };

    const observer = new MutationObserver(syncDialog);
    observer.observe(document.body, { childList: true, subtree: true });
    syncDialog();
    return () => {
      observer.disconnect();
      document.removeEventListener("keydown", trapFocus, true);
    };
  }, [rootRef]);
}

export function useDshSnapshot<T, S>(store: { getSnapshot(): T; subscribe(listener: () => void): () => void }, selector: (value: T) => S): S {
  return selector(useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot));
}

export type StudioContextValue = OplStudioSurface & {
  narrow: boolean;
  detailsOpen: boolean;
  toggleSidebar(): void;
  closeDetails(): void;
};

export const StudioContext = createContext<StudioContextValue | null>(null);
export const ClientContext = createContext<Context | null>(null);
export function useClientContext(): Context {
  const ctx = useContext(ClientContext);
  if (!ctx) throw new Error("OPL Studio slot rendered outside its Cordis client context");
  return ctx;
}

export const SlotCoreContext = createContext<SlotRegistry | null>(null);

export function useSlotCore(): SlotRegistry {
  const value = useContext(SlotCoreContext);
  if (!value) throw new Error("OPL Studio DSH slot rendered without the slot host core");
  return value;
}

export function useStudio(): StudioContextValue {
  const value = useContext(StudioContext);
  if (!value) throw new Error("OPL Studio DSH slot rendered outside the Studio surface");
  return value;
}

type StudioDirectoryFlowSlot = "conversation.hero.workspace.directoryFlow" | "sidebar.workspaces.directoryFlow";

export function useStudioDirectoryFlow<S>(slot: StudioDirectoryFlowSlot, selector: (occupied: boolean) => S): S {
  const studio = useStudio();
  const core = useSlotCore();
  const source = useMemo(() => ({
    getSnapshot: () => core.entries(slot).length > 0,
    subscribe: (listener: () => void) => core.subscribe(slot, listener)
  }), [core, slot]);
  const occupied = useDshSnapshot(source, value => value);
  return selector(studio.directoryPickerAvailable && occupied);
}

export function translate(locale: "zh" | "en", key: string, params?: Record<string, unknown>): string {
  const copy: Record<string, [string, string]> = {
    "session.new.label": ["新建任务", "New task"], "session.new": ["新建任务", "New task"],
    "toggle.open": ["展开侧栏", "Expand sidebar"], "toggle.collapse": ["收起侧栏", "Collapse sidebar"],
    "panels.label": ["主页面", "App pages"],
    "hero.headline": ["One Person Lab", "One Person Lab"], "hero.preview": ["", ""],
    "hero.chooseWorkspace": ["选择工作区", "Choose workspace"], "placeholder.workspace": ["先选择工作区", "Choose a workspace first"],
    "placeholder.hero": ["向 OPL 描述你的目标", "Describe your goal to OPL"], "placeholder.default": ["向 OPL 描述你的目标", "Describe your goal to OPL"],
    "placeholder.unavailable": ["当前不可输入", "Input unavailable"], "placeholder.parentOffline": ["父任务当前离线", "Parent task is offline"],
    "placeholder.steerQueue": ["输入后续指令", "Add a follow-up"], "placeholder.plan": ["描述计划", "Describe the plan"],
    "input.commands": ["添加文件、Skill 或模块", "Add files, Skills, or modules"], "file.attach": ["添加文件", "Attach files"], "input.send": ["发送", "Send"], "input.stop": ["停止", "Stop"],
    "input.accessMode": ["权限：{name}", "Access: {name}"], "context.aria": ["上下文已用 {percent}", "{percent} of context used"],
    "context.used": ["上下文用量", "Context usage"], "context.system": ["系统", "System"], "context.tools": ["工具", "Tools"], "context.messages": ["消息", "Messages"],
    "access.confirm.title": ["启用完整权限", "Enable full access"], "access.confirm.description": ["完整权限允许任务修改本机文件。", "Full access allows the task to modify local files."],
    "access.confirm.acknowledge": ["我了解此权限", "I understand this access"], "access.confirm.cancel": ["取消", "Cancel"], "access.confirm.enable": ["启用", "Enable"]
    , "queue.count": ["{n} 条排队消息", "{n} queued messages"], "queue.edit": ["编辑排队消息", "Edit queued message"],
    "queue.edit.unsupported": ["包含非文本内容，暂不支持编辑", "Contains non-text content; editing is not supported yet"],
    "queue.save": ["保存", "Save"], "queue.cancelEdit": ["取消编辑", "Cancel editing"], "queue.remove": ["删除排队消息", "Remove queued message"],
    "queue.steer": ["插话发送", "Steer queued message"], "queue.steer.unavailable": ["仅运行中可插话发送", "Steering is available only while the agent is running"],
    "queue.editFailed": ["编辑失败，请重试。", "Editing failed. Try again."], "queue.removeFailed": ["删除失败，请重试。", "Removal failed. Try again."],
    "queue.steerFailed": ["插话发送失败，请重试。", "Steering failed. Try again."],
    "sectionIntro": ["选择智能体的工具与工作方式。日常任务可使用「标准模式」，扩展能力可使用「创造模式」。", "Choose the agent’s tools and how it works. Use Standard mode for everyday tasks, or Creator mode to add capabilities to OPL."],
    "presetCordisDescription": ["通过对话定制扩展：让智能体编写扩展插件、添加新功能或界面，或组合工具与提示词创建专属模式。", "Customize OPL through conversation. Let the agent write extensions that add features or UI, or combine tools and prompts to create your own mode."],
    "createPluginDescription": ["进入创造模式，制作你的专属扩展能力", "Enter Creator mode and create your own extension"],
    "error.sessionInUse": ["当前会话正被其他运行中的实例占用，请关闭或释放后再重试。", "This session is already in use by another running instance. Close it and try again."]
  };
  const dshDictionary = locale === "zh"
    ? { ...sidebarZh, ...conversationZh, ...workspaceZh, ...modelZh, ...agentZh, ...settingsZh }
    : { ...sidebarEn, ...conversationEn, ...workspaceEn, ...modelEn, ...agentEn, ...settingsEn };
  let value = copy[key]?.[locale === "zh" ? 0 : 1] ?? dshDictionary[key as keyof typeof dshDictionary] ?? key;
  for (const [name, replacement] of Object.entries(params ?? {})) value = value.replaceAll(`{${name}}`, String(replacement));
  return value;
}

// DSH uses null for the current conversation and falls back to the "conversation"
// main-slot key. A non-null id denotes a global panel and clears row selection.
export function useConversationPanelInfo<T>(selector: (info: { activePanelId: string | null }) => T): T {
  const studio = useStudio();
  return selector({ activePanelId: studio.primaryView === "conversation" ? null : studio.primaryView });
}
const BUILTIN_PANEL_LABELS: Record<string, { zh: string; en: string; order: number }> = {
  applications: { zh: "软件中心", en: "Software Center", order: 10 },
  runtime: { zh: "运行状态", en: "Runtime status", order: 20 },
  materials: { zh: "资料空间", en: "Materials Space", order: 25 },
  schedules: { zh: "计划任务", en: "Scheduled tasks", order: 30 },
  "opl-flow": { zh: "OPL Flow 总控", en: "OPL Flow", order: 34 },
  teams: { zh: "智能体协作", en: "Agent collaboration", order: 35 },
  superagent: { zh: "Superagent 工单台", en: "Superagent", order: 36 },
  workspace: { zh: "应用工作台", en: "App workspace", order: 40 }
};

function resolveSidebarPanelLabel(
  entry: { options: { id: string; label?: unknown; labelI18n?: { zh?: string; en?: string } } },
  locale: "zh" | "en"
): string {
  const { id, label, labelI18n } = entry.options;
  if (labelI18n) {
    const localized = locale === "zh" ? labelI18n.zh : labelI18n.en;
    if (localized) return localized;
  }
  const builtin = BUILTIN_PANEL_LABELS[id];
  if (builtin) return locale === "zh" ? builtin.zh : builtin.en;
  if (typeof label === "function") return String((label as (locale: string) => string)(locale) ?? id);
  if (typeof label === "string" && label.trim()) return label;
  return id;
}

export function useStudioPanels<T>(selector: (panels: readonly { id: string; order: number; label: string }[]) => T): T {
  const studio = useStudio();
  const slots = useContext(SlotCoreContext);
  const revision = useSyncExternalStore(
    (listener) => (slots ? slots.subscribe("sidebar.panellist", listener) : () => {}),
    () => (slots ? slots.entries("sidebar.panellist").map((entry) => `${entry.options.id}:${entry.options.order ?? 100}`).join("|") : ""),
    () => ""
  );
  const panels = useMemo(() => {
    void revision;
    const entries = slots?.entries("sidebar.panellist") ?? [];
    const byId = new Map<string, { id: string; order: number; label: string }>();
    for (const entry of entries) {
      const id = entry.options?.id;
      if (!id || byId.has(id)) continue;
      const order = typeof entry.options.order === "number"
        ? entry.options.order
        : BUILTIN_PANEL_LABELS[id]?.order ?? 100;
      byId.set(id, {
        id,
        order,
        label: resolveSidebarPanelLabel(entry as any, studio.locale)
      });
    }
    return Array.from(byId.values()).sort((left, right) => left.order - right.order || left.id.localeCompare(right.id));
  }, [revision, slots, studio.locale]);
  return selector(panels);
}
// Match the official layout injector's browser posture observable. This hook
// reads browser geometry only; it does not introduce a runtime or state owner.
export function useStudioFoldedLandscape<T>(selector: (folded: boolean) => T): T {
  const query = useMemo(() => typeof matchMedia === "function"
    ? matchMedia("(device-posture: folded) and (orientation: landscape)") : undefined, []);
  const folded = useSyncExternalStore(
    listener => {
      query?.addEventListener("change", listener);
      return () => query?.removeEventListener("change", listener);
    },
    () => query?.matches ?? false,
    () => false
  );
  return selector(folded);
}

// Match the official layout injector's sidebar-occupancy observable.
export function useStudioSidebarOccupied<T>(selector: (occupied: boolean) => T): T {
  const slots = useContext(SlotCoreContext);
  const occupied = useSyncExternalStore(
    (listener) => (slots ? slots.subscribe("sidebar", listener) : () => {}),
    () => (slots ? slots.entries("sidebar").length > 0 : true),
    () => true
  );
  return selector(occupied);
}

// Plain Enter queues while the agent is busy; the accelerated chord steers.
const studioBusyEnter = "queue" as const;
export const useStudioBusyEnter = (selector: (behavior: typeof studioBusyEnter) => unknown) => selector(studioBusyEnter);
// DSH UI packages receive these hook faces through DSH's runtime injector. The
// Studio host renders the reference components directly, so bind the same
// contracts to the App-owned local projections here.
const studioShortcuts: readonly { id: string; keys: readonly string[]; aria: string }[] = [];
export const useStudioShortcuts = (selector: (entries: typeof studioShortcuts) => unknown) => selector(studioShortcuts);
const studioDeveloperTools = true;
export const useStudioDeveloperTools = (selector: (enabled: boolean) => unknown) => selector(studioDeveloperTools);
const studioStopShortcut: readonly string[] = [];
export const useStudioStopShortcut = (selector: (keys: typeof studioStopShortcut) => unknown) => selector(studioStopShortcut);
const studioWorkspaceShortcutState = { searchRequest: 0, addRequested: false, directoryBusy: false, renameTarget: null, forkError: null };
export const useStudioWorkspaceShortcuts = (selector: (state: typeof studioWorkspaceShortcutState) => unknown) => selector(studioWorkspaceShortcutState);
// Studio queue rows carry text only, so the queue thumbnail loader is inert.
export const loadStudioQueueImage = async (): Promise<string> => "";

// These hooks expose operations supported by the App-owned Codex bridge to
// DSH presentation components. The bridge retains authentication and mutation
// authority; no DSH remote/session ACL or lifecycle is created here.
export function useStudioRemoteAccess(permission: string): boolean {
  const studio = useStudio();
  // The thread directory is a secondary history projection. A failed list
  // must not block creating a new Codex session or submitting a prompt.
  return permission === "session/create" && studio.codexConnectionStatus === "ready";
}
export function useStudioSessionAccess(sessionId: string, permission: string): boolean {
  const studio = useStudio();
  const present = studio.threadProjects.some(project => project.threads.some(thread => thread.id === sessionId));
  return present && studio.codexConnectionStatus === "ready"
    && ["session/rename", "session/fork", "session/archive", "workspace/insertSessionBefore"].includes(permission);
}
export function useStudioWorkspaceAccess(workspaceId: string, permission: string): boolean {
  const studio = useStudio();
  return studio.codexConnectionStatus === "ready"
    && studio.threadProjects.some(project => project.id === workspaceId && !project.projectless)
    && ["session/create", "workspace/rename", "workspace/delete", "workspace/insertBefore"].includes(permission);
}
export function useStudioComposerAccess(permission: string): boolean {
  const studio = useStudio();
  if (permission === "session/prompt") return typeof studio.submitPrompt === "function";
  if (permission === "session/cancel") return typeof studio.stopTurn === "function";
  // The bridge accepts inline image drafts and rejects unsupported file kinds.
  if (permission === "fileUploads/upload") return typeof studio.addComposerImages === "function";
  return false;
}
