import type { ComponentType, ReactNode } from "react";

export { SlotRegistry } from "../../vendor/deepseek-harness/packages/client/ui-renderer/src/client/registry.ts";
export type { UiRendererService } from "../../vendor/deepseek-harness/packages/client/ui-renderer/src/client/index.ts";
export { createSlotRenderer } from "../../vendor/deepseek-harness/packages/client/ui-renderer/src/client/scoped-slots.tsx";
export { bindSnapshotSelector } from "../../vendor/deepseek-harness/packages/client/ui-renderer/src/client/bind.ts";
export { createDocumentPortal, type DocumentPortalProps } from "../../vendor/deepseek-harness/packages/client/ui-renderer/src/client/document-portal.tsx";
export { bindDocumentViewport, type DocumentViewport } from "../../vendor/deepseek-harness/packages/client/ui-renderer/src/client/document-viewport.ts";
export { DocumentStyles } from "../../vendor/deepseek-harness/packages/client/ui-renderer/src/client/styles/document-styles.ts";

export { createNavigationStore } from "../../vendor/deepseek-harness/packages/client/ui-plugin-manager/src/client/navigation-store.ts";
export function createPluginHeaderRef(): (element: HTMLDivElement | null) => void;

export { createSettingsShellStore } from "../../vendor/deepseek-harness/packages/client/ui-settings-general/src/client/shell-store.ts";
export { createPanelPins } from "../../vendor/deepseek-harness/packages/client/ui-sidebar/src/client/panel-pins";
export { createWorkspaceViewStore } from "../../vendor/deepseek-harness/packages/client/ui-workspace/src/client/stores.ts";

export type {
  ChainRenderOpts,
  HostObservable,
  RenderOpts,
  SnapshotSelectorHook,
  SlotRenderer,
  ScopedStandardSourceBinding,
  SlotRendererHost,
  SlotScopeAdapter,
  StandardSourceBinding,
  StoreInstanceLike
} from "@deepseek-ai/dsh-client-ui-slots/client";

export const PanelIcon: ComponentType<Record<string, any>>;
export const PanelTrailing: ComponentType<Record<string, any>>;
export const HeaderLeadingControls: ComponentType<Record<string, any>>;

export const ConversationContent: ComponentType<Record<string, any>>;

export type DirectoryFlowOwnerProps = {
  open: boolean;
  busy: boolean;
  onPicked: (path: string) => void;
  onCancel: () => void;
  onError: (message: string) => void;
};

export type WorkspacePickerProps = {
  createWorkspace(input: { path: string }): Promise<any>;
  useDirectoryFlow: any;
  useWorkspaces: (selector: (snapshot: any) => any) => any;
  t(key: string, params?: Record<string, unknown>): string;
  [key: string]: any;
};

export const WorkspacePicker: ComponentType<WorkspacePickerProps>;
export function SessionRenameDialog(props: Record<string, any>): ReactNode;
export function EditProjectDialog(props: Record<string, any>): ReactNode;

export const TaskManagerPage: ComponentType<Record<string, unknown>>;
export function createCatalogSource(deps: Record<string, unknown>): any;
export function createEditorStore(): any;

export function applyContextMenus(ctx: any, config?: { resolutionTimeoutMs?: number }): void;
export function createContextMenuBindings(open: any, active: () => boolean): any;

export {
  Button,
  IconAlarmClockOutlineRegular,
  IconAppsAddOutlineRegular,
  IconGaugeOutlineRegular,
  IconPinOutlineRegular,
  isMobileDevice,
  MenuItemButton
} from "@deepseek-ai/dsh-client-ui-primitives/client";

export { ResourceRegistry } from "../../vendor/deepseek-harness/packages/client/resources/src/client/resources.ts";
export declare class SidebarRightTabRegistry {
  constructor(ctx: import("@deepseek-ai/cordis").Context);
}
