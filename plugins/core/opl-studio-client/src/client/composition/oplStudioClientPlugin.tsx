import { Context } from "@deepseek-ai/cordis";
import { createRoot } from "react-dom/client";
import { DocumentStyles } from "@gaofeng21cn/opl-dsh-adapters/dsh-shell";
import { installThemeStyles } from "@gaofeng21cn/opl-dsh-adapters/dsh-theme";
import {
  OPL_CLIENT_CONTRIBUTIONS_SERVICE,
  provideOplStudioClientContributions,
  type OplClientContributionsService
} from "./clientCordis";
import { OplStudioDshSlotHost } from "./dshSlotHost";
import { McpAppsClientContext } from "./mcpAppsClient";
import { createStudioShellStore } from "./studioShellStore";
import "../integrations/deepseek-harness/theme";

export type { UiRendererService as OplStudioUiRenderer } from "@gaofeng21cn/opl-dsh-adapters/dsh-shell";

export const name = "opl-studio-client";

export const inject = ["oplMcpAppsClient"];

export function apply(ctx: Context) {
  installThemeStyles(ctx);
  const contributions = provideOplStudioClientContributions(ctx);
  const shellStore = createStudioShellStore();
  ctx.provide("oplStudioShell", shellStore);
  const slotHost = new OplStudioDshSlotHost(ctx, contributions, shellStore);
  ctx.effect(() => slotHost.installWorkspaceClient());
  ctx.provide("uiRenderer", {
    mount(container: HTMLElement) {
      const modules = ctx.get("modules") as ConstructorParameters<typeof DocumentStyles>[1] | undefined;
      const styles = modules
        && typeof modules.subscribeModules === "function"
        && typeof modules.activeRecords === "function"
        ? new DocumentStyles(container.ownerDocument.head, modules)
        : undefined;
      styles?.mount();
      const root = createRoot(container);
      try {
        const mcpApps = ctx.get("oplMcpAppsClient") as import("./mcpAppsClient").OplMcpAppsClient;
        root.render(<McpAppsClientContext.Provider value={mcpApps}>{slotHost.renderRoot()}</McpAppsClientContext.Provider>);
      } catch (error) {
        try {
          root.unmount();
        } finally {
          styles?.dispose();
        }
        throw error;
      }
      return () => {
        try {
          root.unmount();
        } finally {
          styles?.dispose();
        }
      };
    }
  });
}

export const oplStudioClientPlugin = { name, inject, apply };
