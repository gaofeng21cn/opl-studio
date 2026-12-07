import { StorageCleanupPanel } from "../../plugins/WorkbenchServicesPanel";

import { storagePresentationStatus, storageReason, storageAmount } from "../presentation";
import { SettingRow, SettingsGroup, StatusValue } from "../primitives";

import { RuntimeActionButton } from "../actions";

import type { SettingsPageContext } from "../useSettingsPageContext";
export function StorageSettingsPage({ projection, workbenchServices, settings, onAction, actionBusyKey, serviceRevision, zh, locale, onNavigate, setSubDestination, onOpenSoftwareCenter }: Pick<SettingsPageContext, "projection" | "workbenchServices" | "settings" | "onAction" | "actionBusyKey" | "serviceRevision" | "zh" | "locale" | "onNavigate" | "setSubDestination" | "onOpenSoftwareCenter">) {

      const agentStore = projection?.storage.agentPackageStore;
      const webuiStore = projection?.storage.webuiDataVolume;
      return (
        <>
          {workbenchServices && <StorageCleanupPanel client={workbenchServices} locale={settings.locale} onAction={onAction} busy={actionBusyKey !== null} revision={serviceRevision} />}

          <SettingsGroup title={zh ? "智能体与扩展空间管理" : "Manage Agents & Extensions"}>
            <SettingRow
              label={zh ? "已安装智能体管理" : "Installed agents"}
              detail={zh ? "如需卸载不再使用的领域智能体或能力包，可前往软件中心逐项管理。" : "Uninstall unused domain agents or capability packages in Software Center."}
            >
              <button
                className="settings-inline-command"
                type="button"
                onClick={() => onOpenSoftwareCenter ? onOpenSoftwareCenter("applications") : onNavigate ? onNavigate("agents") : setSubDestination("agents")}
              >
                {zh ? "打开软件中心管理" : "Open Software Center"}
              </button>
            </SettingRow>
          </SettingsGroup>

          <details className="settings-secondary-details"><summary>{zh ? "框架包仓库与缓存快照读数" : "Framework package store & cache snapshot"}</summary>
          <SettingsGroup title={settings.locale === "zh" ? "智能体数据" : "Agent data"}>
            <SettingRow label={settings.locale === "zh" ? "用量统计" : "Usage"} detail={storageReason(agentStore, settings.locale)}>
              <span className="runtime-setting-control">
                <StatusValue status={storagePresentationStatus(agentStore)} locale={settings.locale} />
                <RuntimeActionButton action={agentStore?.inventoryAction} locale={settings.locale} busyKey={actionBusyKey} onAction={onAction} />
              </span>
            </SettingRow>
            <SettingRow label={settings.locale === "zh" ? "已用空间" : "Used space"}><span>{storageAmount(agentStore?.bytes, agentStore, locale)}</span></SettingRow>
            {agentStore?.reclaimableBytes !== undefined ? <SettingRow label={settings.locale === "zh" ? "可清理" : "Reclaimable"}><span>{storageAmount(agentStore.reclaimableBytes, agentStore, locale)}</span></SettingRow> : null}
          </SettingsGroup>
          <SettingsGroup title={settings.locale === "zh" ? "包下载缓存" : "Package download cache"}>
            <SettingRow label={settings.locale === "zh" ? "使用状态" : "Usage status"} detail={storageReason(webuiStore, settings.locale)}>
              <span className="runtime-setting-control">
                <StatusValue status={storagePresentationStatus(webuiStore)} locale={settings.locale} />
                <RuntimeActionButton action={webuiStore?.inventoryAction} locale={settings.locale} busyKey={actionBusyKey} onAction={onAction} />
              </span>
            </SettingRow>
            <SettingRow label={settings.locale === "zh" ? "已用空间" : "Used space"}><span>{storageAmount(webuiStore?.bytes, webuiStore, locale)}</span></SettingRow>
            {webuiStore?.reclaimableBytes !== undefined ? <SettingRow label={settings.locale === "zh" ? "可清理" : "Reclaimable"}><span>{storageAmount(webuiStore.reclaimableBytes, webuiStore, locale)}</span></SettingRow> : null}
          </SettingsGroup>
          </details>
          {settings.developerDetails && (projection?.localEnvironment.stateDir || projection?.localEnvironment.runtimeSourcesRoot) ? (
            <SettingsGroup title={settings.locale === "zh" ? "本机目录位置" : "Local directory locations"}>
              {projection.localEnvironment.stateDir ? <SettingRow label={settings.locale === "zh" ? "应用数据" : "App data"}><code>{projection.localEnvironment.stateDir}</code></SettingRow> : null}
              {projection.localEnvironment.runtimeSourcesRoot ? <SettingRow label={settings.locale === "zh" ? "运行环境与引擎槽" : "Runtime & engine slots"}><code>{projection.localEnvironment.runtimeSourcesRoot}</code></SettingRow> : null}
            </SettingsGroup>
          ) : null}
        </>
      );

}
