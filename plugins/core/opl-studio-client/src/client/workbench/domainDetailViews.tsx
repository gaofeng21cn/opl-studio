import type { WorkItemRuntimeItem } from "./workbenchModel";
import { useMcpAppsClient } from "../composition/mcpAppsClient";
import type { McpAppProps } from "@gaofeng21cn/opl-host-contracts";

export function DomainDetailViews({ item, locale, mcpApps, initialViewId }: {
  item: WorkItemRuntimeItem; locale: "zh" | "en";
  mcpApps?: Omit<McpAppProps, "locale">; initialViewId?: string;
}) {
  const client = useMcpAppsClient();
  return client && mcpApps
    ? <client.TaskWorkbench {...mcpApps} locale={locale} itemId={item.id} viewId={initialViewId}/>
    : <p role="status">{locale === "zh" ? "任务工作台暂不可用" : "Task workbench is unavailable"}</p>;
}
