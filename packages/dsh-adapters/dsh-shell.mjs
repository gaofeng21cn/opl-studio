export { SlotRegistry } from "../../vendor/deepseek-harness/packages/client/ui-renderer/src/client/registry.ts";
export { createSlotRenderer } from "../../vendor/deepseek-harness/packages/client/ui-renderer/src/client/scoped-slots.tsx";
export { bindSnapshotSelector } from "../../vendor/deepseek-harness/packages/client/ui-renderer/src/client/bind.ts";
export { createDocumentPortal } from "../../vendor/deepseek-harness/packages/client/ui-renderer/src/client/document-portal.tsx";
export { bindDocumentViewport } from "../../vendor/deepseek-harness/packages/client/ui-renderer/src/client/document-viewport.ts";
export { DocumentStyles } from "../../vendor/deepseek-harness/packages/client/ui-renderer/src/client/styles/document-styles.ts";

export { createNavigationStore } from "../../vendor/deepseek-harness/packages/client/ui-plugin-manager/src/client/navigation-store.ts";
export function createPluginHeaderRef() {
  let dispose;
  return (bar) => {
    dispose?.();
    dispose = undefined;
    const body = bar?.parentElement;
    if (!bar || !body) return;
    const update = () => {
      body.style.setProperty("--plugin-page-scrollbar-width", `${body.offsetWidth - body.clientWidth}px`);
      bar.toggleAttribute("data-scrolled", body.scrollTop > 0);
      bar.toggleAttribute("data-compact", body.scrollTop >= 24);
    };
    bar.setAttribute("data-natural", "");
    update();
    const resize = typeof ResizeObserver === "function" ? new ResizeObserver(update) : null;
    resize?.observe(body);
    body.addEventListener("scroll", update, { passive: true });
    dispose = () => {
      resize?.disconnect();
      body.removeEventListener("scroll", update);
      body.style.removeProperty("--plugin-page-scrollbar-width");
    };
  };
}

export { createSettingsShellStore } from "../../vendor/deepseek-harness/packages/client/ui-settings-general/src/client/shell-store.ts";

export { createPanelPins } from "../../vendor/deepseek-harness/packages/client/ui-sidebar/src/client/panel-pins";
export { PanelIcon, PanelTrailing } from "../../vendor/deepseek-harness/packages/client/ui-sidebar/src/client/PanelIcon.tsx";
export { HeaderLeadingControls } from "../../vendor/deepseek-harness/packages/client/ui-sidebar/src/client/HeaderLeadingControls.tsx";

export { ConversationContent } from "../../vendor/deepseek-harness/packages/client/ui-conversation/src/client/skeleton/ConversationContent.tsx";

export { WorkspacePicker } from "../../vendor/deepseek-harness/packages/client/ui-workspace/src/client/WorkspacePicker.tsx";
export { createWorkspaceViewStore } from "../../vendor/deepseek-harness/packages/client/ui-workspace/src/client/stores.ts";
export { SessionRenameDialog } from "../../vendor/deepseek-harness/packages/client/ui-workspace/src/client/session-actions/RenameSession.tsx";
export { EditProjectDialog } from "../../vendor/deepseek-harness/packages/client/ui-workspace/src/client/EditProjectDialog.tsx";

export { TaskManagerPage } from "../../vendor/deepseek-harness/packages/client/ui-schedule/src/client/TaskManagerPage.tsx";
export { createCatalogSource } from "../../vendor/deepseek-harness/packages/client/ui-schedule/src/client/catalog-source.ts";
export { createEditorStore } from "../../vendor/deepseek-harness/packages/client/ui-schedule/src/client/editor-store.ts";

export { apply as applyContextMenus } from "../../vendor/deepseek-harness/packages/client/ui-context-menu/src/client/index.ts";
export { createContextMenuBindings } from "../../vendor/deepseek-harness/packages/client/ui-context-menu/src/client/trigger.ts";

export {
  Button,
  IconAlarmClockOutlineRegular,
  IconAppsAddOutlineRegular,
  IconGaugeOutlineRegular,
  IconPinOutlineRegular,
  isMobileDevice,
  MenuItemButton
} from "../../vendor/deepseek-harness/packages/client/ui-primitives/src/client/index.ts";

export { ResourceRegistry } from "../../vendor/deepseek-harness/packages/client/resources/src/client/resources.ts";
export { SidebarRightTabRegistry } from "../../vendor/deepseek-harness/packages/client/ui-sidebar-right/src/client/tab-registry.ts";
