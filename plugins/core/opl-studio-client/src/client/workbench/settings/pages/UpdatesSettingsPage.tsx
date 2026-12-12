import { Switch } from "@deepseek-ai/dsh-client-ui-primitives/client";
import { dshPluginFailureMessage, OplSoftwareUpdates, packageUpdateRequests, type SoftwareUpdatesSummary } from "../../OplSoftwareUpdates";
import { ChevronDown, RefreshCw } from "lucide-react";
import { useCallback, useState } from "react";

import type { DshPluginCatalogProjection } from "../../../bridge/oplBridge";
import { formatDate } from "../presentation";

import { SettingsIntentButton } from "../actions";
import { formatUpdateChannel, ManagedUpdateGroup } from "../maintenance";
import { SettingRow, SettingsGroup } from "../primitives";
import type { SettingsActionRequest, SettingsHostActionIntent } from "../../settingsActions";

import type { SettingsPageContext } from "../useSettingsPageContext";

function formatEngineBadge(
  source: string | undefined,
  version: string | undefined,
  binaryPath: string | undefined,
  zh: boolean,
  fallbackUnavailable: string
): { badge: string; detail?: string } {
  if (!source && !version && !binaryPath) {
    return { badge: fallbackUnavailable };
  }
  const verSuffix = version ? ` v${version.replace(/^v/i, "")}` : "";
  if (source === "runtime") {
    return {
      badge: zh ? `OPL 受管${verSuffix}` : `OPL Managed${verSuffix}`,
      detail: binaryPath
    };
  }
  if (source === "path" || source === "env" || source === "explicit") {
    return {
      badge: zh ? `本机外部 CLI${verSuffix}` : `External CLI${verSuffix}`,
      detail: binaryPath
    };
  }
  return {
    badge: version ? `v${version.replace(/^v/i, "")}` : (zh ? "已就绪" : "Ready"),
    detail: binaryPath
  };
}

export function UpdatesSettingsPage({ actionViewModel, managedUpdate, projection, settings, nativeAppUpdate, model, actionBusyKey, onAction, onActionBatch, onHostAction, onSettingChange, catalogOrigin, onManageSources, onInspectSoftware, onRefresh, dshCatalog, dshRestartRequired, dshReloadReady, onDshRestartRequired, onDshReloadReady, isDockerWebUi = false }: Pick<SettingsPageContext, "actionViewModel" | "managedUpdate" | "projection" | "settings" | "nativeAppUpdate" | "model" | "actionBusyKey" | "onAction" | "onHostAction"> & {
  onSettingChange?: SettingsPageContext["onSettingChange"];
  catalogOrigin?: "opl" | "all";
  onManageSources?: () => void;
  onInspectSoftware?: (packageId: string) => void;
  onRefresh?: () => void;
  onActionBatch?: (requests: SettingsActionRequest[]) => void;
  dshCatalog?: DshPluginCatalogProjection | null;
  dshRestartRequired?: boolean;
  dshReloadReady?: boolean;
  onDshRestartRequired?: () => void;
  onDshReloadReady?: () => void;
  isDockerWebUi?: boolean;
}) {
      const [refreshRevision, setRefreshRevision] = useState(0);
      const [checkingAll, setCheckingAll] = useState(false);
      const [updatingAll, setUpdatingAll] = useState(false);
      const [pluginSummary, setPluginSummary] = useState<SoftwareUpdatesSummary>({
        dshUpdatesCount: 0,
        externalUpdatablePlugins: []
      });
      const [updateAllNotice, setUpdateAllNotice] = useState<{ tone: "neutral" | "success" | "attention"; message: string } | null>(null);
      const handlePluginSummary = useCallback((summary: SoftwareUpdatesSummary) => {
        setPluginSummary(current => (
          current.dshUpdatesCount === summary.dshUpdatesCount
          && current.externalUpdatablePlugins.length === summary.externalUpdatablePlugins.length
          && current.externalUpdatablePlugins.every((item, idx) => item.pluginId === summary.externalUpdatablePlugins[idx]?.pluginId)
            ? current : summary
        ));
      }, []);
      const zh = settings.locale === "zh";
      const softwareCenterMode = Boolean(catalogOrigin);

      const component = (componentId: "opl_app" | "opl_base" | "opl_packages") => (
        actionViewModel.managedUpdates.find((item) => item.componentId === componentId)
      );
      const selectedTrack = settings.updateChannel ?? "stable";
      const updateChannel = selectedTrack === "canary" ? "canary" : (managedUpdate?.channel ?? projection?.localEnvironment.releaseChannel ?? projection?.statusSummary.releaseChannel ?? "stable");
      const packageComponent = component("opl_packages")?.component;
      const packageStates = packageComponent?.packageStates ?? [];
      const packageAttentionCount = packageStates.filter((item) => ["update_available", "staged", "needs_restart", "needs_reload", "failed_with_repair", "skipped_manual_required"].includes(item.state.toLowerCase())).length;
      const desktopUpdateActionable = Boolean(nativeAppUpdate?.supported && ["available", "downloading", "downloaded", "error"].includes(nativeAppUpdate.state));
      const appCheckIntent = component("opl_app")?.actions.find((intent): intent is SettingsHostActionIntent =>
        intent.transport === "native_app_updater" && intent.operation === "check" && intent.availability === "ready"
      );
      const appApplyIntent = component("opl_app")?.actions.find((intent): intent is SettingsHostActionIntent =>
        intent.transport === "native_app_updater" && intent.operation === "apply" && intent.availability === "ready"
      );
      const packageUpdates = softwareCenterMode ? packageUpdateRequests(model, settings.locale) : [];
      const desktopReadyToApply = Boolean(nativeAppUpdate?.supported && nativeAppUpdate.state === "available" && appApplyIntent && onHostAction);
      const totalAutoUpdatable = (desktopReadyToApply ? 1 : 0)
        + pluginSummary.dshUpdatesCount
        + pluginSummary.externalUpdatablePlugins.length
        + packageUpdates.length;

      const engineSourceMode = projection?.codex.engineSourcePreference ?? projection?.localEnvironment.engineSource ?? "managed";
      const autoUpdateEngines = projection?.codex.autoUpdateEngines ?? projection?.localEnvironment.autoUpdateEngines ?? true;
      const canSetEnginePrefs = Boolean(projection?.engineActions?.setPreferences);
      const canCheckEngineUpdates = Boolean(projection?.engineActions?.checkUpdates);

      const triggerEngineUpdateCheck = () => {
        if (!canCheckEngineUpdates) return;
        onAction({
          key: "engine:check_updates",
          actionId: "engines_check_updates",
          label: zh ? "检查并更新 CLI 引擎" : "Check CLI engine updates",
          payload: {},
          confirmationRequired: false,
          dryRunSupported: true
        });
      };

      const checkAllUpdates = async () => {
        if (checkingAll || updatingAll) return;
        setCheckingAll(true);
        setUpdateAllNotice(null);
        try {
          onRefresh?.();
          setRefreshRevision(value => value + 1);
          const bridge = typeof window === "undefined" ? undefined : window.oplStudio;
          if (typeof bridge?.readDshPluginCatalog === "function") {
            await bridge.readDshPluginCatalog({ includeUpdates: true, channel: selectedTrack }).catch(() => undefined);
          }
          if (nativeAppUpdate?.supported && appCheckIntent && onHostAction) {
            onHostAction(appCheckIntent);
          }
        } finally {
          setCheckingAll(false);
        }
      };

      const updateAll = async () => {
        if (updatingAll || checkingAll || totalAutoUpdatable === 0) return;
        setUpdatingAll(true);
        setUpdateAllNotice(null);
        const failures: string[] = [];
        let appliedCount = 0;
        let restartNeeded = false;
        let reloadNeeded = false;
        try {
          const bridge = typeof window === "undefined" ? undefined : window.oplStudio;
          if (pluginSummary.dshUpdatesCount > 0 && typeof bridge?.updateDshPlugins === "function") {
            try {
              const result = await bridge.updateDshPlugins({ all: true, channel: selectedTrack });
              const installed = Object.keys(result.installed ?? {});
              if (installed.length > 0 && result.reloadMode === "renderer_reload") {
                appliedCount += installed.length;
                reloadNeeded = true;
                onDshReloadReady?.();
              } else if (result.application === "restart-required" || installed.length > 0) {
                appliedCount += Math.max(installed.length, 1);
                restartNeeded = true;
                onDshRestartRequired?.();
              }
              for (const [name, reason] of Object.entries(result.failures ?? {})) {
                failures.push(`${name.replace(/^@gaofeng21cn\//, "")}（${dshPluginFailureMessage(reason, zh)}）`);
              }
            } catch (error) {
              failures.push(error instanceof Error ? error.message : String(error));
            }
          }
          for (const plugin of pluginSummary.externalUpdatablePlugins) {
            try {
              if (typeof bridge?.manageDshPlugin === "function") {
                await bridge.manageDshPlugin({ pluginId: plugin.pluginId, operation: "update" });
                appliedCount += 1;
                restartNeeded = true;
                onDshRestartRequired?.();
              }
            } catch (error) {
              failures.push(`${plugin.label}（${error instanceof Error ? error.message : String(error)}）`);
            }
          }
          if (desktopReadyToApply && appApplyIntent && onHostAction) {
            onHostAction(appApplyIntent);
            appliedCount += 1;
          }
          const queuedRequests = packageUpdates;
          if (queuedRequests.length > 1 && onActionBatch) {
            onActionBatch(queuedRequests);
            appliedCount += queuedRequests.length;
          } else if (queuedRequests.length > 0) {
            onAction(queuedRequests[0]);
            appliedCount += 1;
          }
          onRefresh?.();
          setRefreshRevision(value => value + 1);
          const unqueuedExtra = queuedRequests.length > 1 && !onActionBatch
            ? (zh ? `已发起首项软件更新（共 ${queuedRequests.length} 项软件包需依次确认）。` : `Started first package update (${queuedRequests.length} total require individual confirmation).`)
            : queuedRequests.length > 1
              ? (zh ? `已加入 ${queuedRequests.length} 项软件包按顺序确认并安装。` : `Queued ${queuedRequests.length} software packages for sequential confirmation and installation.`)
              : "";
          if (failures.length) {
            setUpdateAllNotice({
              tone: "attention",
              message: `${zh ? "部分更新未完成：" : "Some updates could not complete: "}${failures.join("、")}${unqueuedExtra ? ` ${unqueuedExtra}` : ""}`
            });
          } else if (appliedCount > 0) {
            setUpdateAllNotice({
              tone: "success",
              message: [
                restartNeeded
                  ? (zh ? "扩展更新已安装，请重启应用以使新版本生效。" : "Extension updates were staged. Restart the app to activate them.")
                  : reloadNeeded
                    ? (zh ? "界面扩展已更新，刷新界面即可立即生效。" : "Interface extensions updated. Reload the interface to apply immediately.")
                    : (zh ? "已触发可用更新。" : "Triggered available updates."),
                unqueuedExtra
              ].filter(Boolean).join(" ")
            });
          }
        } finally {
          setUpdatingAll(false);
        }
      };

      const codexBadge = formatEngineBadge(
        projection?.codex.source,
        projection?.codex.version,
        projection?.codex.binaryPath,
        zh,
        zh ? "未安装" : "Unavailable"
      );
      const agyBadge = formatEngineBadge(
        projection?.agy?.source,
        projection?.agy?.version,
        projection?.agy?.binaryPath,
        zh,
        zh ? "内置兜底 / 按需就绪" : "Built-in fallback / on-demand"
      );

      const enginesGroup = (projection?.codex || projection?.agy || canCheckEngineUpdates || canSetEnginePrefs) ? (
        <SettingsGroup title={zh ? "CLI 执行引擎（直通上游快车道）" : "CLI Execution Engines (Upstream Fast-Lane)"}>
          <SettingRow
            label="Codex CLI"
            detail={settings.developerDetails && codexBadge.detail ? codexBadge.detail : (zh ? "共享复用现有 $CODEX_HOME 会话、记忆与网关配置" : "Shares your existing $CODEX_HOME sessions, memory, and Gateway config")}
          >
            <span className="runtime-setting-control">
              <span>{codexBadge.badge}</span>
              {canCheckEngineUpdates ? (
                <button
                  type="button"
                  className="settings-action-button"
                  data-testid="opl-check-engine-updates"
                  disabled={actionBusyKey !== null}
                  onClick={triggerEngineUpdateCheck}
                >
                  <RefreshCw size={12} aria-hidden="true" />
                  {zh ? "立即检查引擎更新" : "Check engine updates"}
                </button>
              ) : null}
            </span>
          </SettingRow>
          {projection?.agy ? (
            <SettingRow
              label="Antigravity (AGY) CLI"
              detail={settings.developerDetails && agyBadge.detail ? agyBadge.detail : (zh ? "镜像加速 + 官方上游择新直通，切换前自动协议冒烟" : "Mirror + upstream newest-wins with pre-switch smoke check")}
            >
              <span>{agyBadge.badge}</span>
            </SettingRow>
          ) : null}
          {canSetEnginePrefs ? (
            <>
              <SettingRow
                label={zh ? "引擎后台自动追新" : "Auto-update CLI engines"}
                detail={isDockerWebUi
                  ? (zh ? "启动后及每 6 小时静默检查最新稳定版，健康确认后自动清理旧槽位（常态仅留 1 份）。" : "Checks on launch and every 6h independently of image releases, automatically pruning previous slots once healthy.")
                  : (zh ? "不受桌面壳周度门禁阻塞，启动后及每 6 小时静默拉取最新稳定版，健康确认后自动清理旧槽位（常态仅留 1 份）。" : "Decoupled from weekly shell gates; checks on launch and every 6h, automatically pruning previous slots once healthy.")}
              >
                <Switch
                  label={zh ? "引擎后台自动追新" : "Auto-update CLI engines"}
                  checked={autoUpdateEngines}
                  disabled={actionBusyKey !== null || engineSourceMode === "external"}
                  onChange={(nextAuto) => {
                    onAction({
                      key: "engine:preferences_auto_update",
                      actionId: "engine_preferences_set",
                      label: nextAuto
                        ? (zh ? "开启引擎自动追新" : "Enable engine auto-updates")
                        : (zh ? "关闭引擎自动追新" : "Disable engine auto-updates"),
                      payload: { auto_update_engines: nextAuto },
                      confirmationRequired: false,
                      dryRunSupported: true
                    });
                  }}
                />
              </SettingRow>
              <SettingRow
                label={zh ? "使用本机外部 CLI" : "Use external local CLI"}
                detail={zh ? "开启后优先调用本机 PATH 中的外部 codex / agy，关闭后恢复 OPL 受管最新版优先。" : "Prefer external codex / agy binaries from system PATH instead of OPL-managed slots."}
              >
                <Switch
                  label={zh ? "使用本机外部 CLI" : "Use external local CLI"}
                  checked={engineSourceMode === "external"}
                  disabled={actionBusyKey !== null}
                  onChange={(nextExternal) => {
                    onAction({
                      key: "engine:preferences_source",
                      actionId: "engine_preferences_set",
                      label: nextExternal
                        ? (zh ? "切换为本机外部 CLI 优先" : "Prefer external local CLI")
                        : (zh ? "切换为 OPL 受管引擎优先" : "Prefer OPL managed engines"),
                      payload: { engine_source: nextExternal ? "external" : "managed" },
                      confirmationRequired: false,
                      dryRunSupported: true
                    });
                  }}
                />
              </SettingRow>
            </>
          ) : null}
        </SettingsGroup>
      ) : null;

      const appGroup = <ManagedUpdateGroup
        component={component("opl_app")?.component}
        nativeUpdate={nativeAppUpdate}
        fallbackLabel={softwareCenterMode ? (desktopUpdateActionable ? "One Person Lab" : isDockerWebUi ? (zh ? "当前运行容器" : "Current runtime") : (zh ? "当前运行宿主" : "Current host")) : "One Person Lab"}
        actions={component("opl_app")?.actions ?? []}
        locale={settings.locale}
        busyKey={actionBusyKey}
        onAction={onAction}
        onHostAction={onHostAction}
        unavailableActionLabel={zh ? "暂不可用" : "Unavailable"}
        isDockerWebUi={isDockerWebUi}
      />;
      const baseGroup = <ManagedUpdateGroup
        component={component("opl_base")?.component}
        fallbackLabel="OPL Base"
        actions={[]}
        locale={settings.locale}
        busyKey={actionBusyKey}
        onAction={onAction}
        onHostAction={onHostAction}
        unavailableActionLabel={zh ? "暂不可用" : "Unavailable"}
        isDockerWebUi={isDockerWebUi}
      />;
      const hostMaintenance = <>{appGroup}{baseGroup}{enginesGroup}</>;
      return (
        <>
          <div className="settings-page-summary">
            <span>{softwareCenterMode
              ? isDockerWebUi
                ? (zh ? "在线热更新：智能体能力包、界面与宿主插件、OPL 底座可按需更新；应用镜像由云端控制台统一升级。" : "Online updates: capability packages, UI & host plugins, and OPL Base update in place; the app image is upgraded from the cloud console.")
                : (zh ? "四轨独立在线更新：智能体能力包、界面与宿主插件、OPL 底座按需热更新，桌面壳层仅在内核变更时差分升级。" : "Four-lane online updates: capability packages, UI & host plugins, and OPL Base update in place; the desktop shell upgrades differentially only when core inputs change.")
              : (zh ? "检查应用、后台服务与智能体能力的更新状态" : "Check update status for the app, background services, and agent capabilities")}</span>
            {!softwareCenterMode ? <span>{zh ? nativeAppUpdate?.buildKind === "local-development" ? "本地开发版：应用本身不接收公开更新，软件包与扩展按各自策略维护。" : `更新通道：${formatUpdateChannel(updateChannel, settings.locale)}。软件包与扩展按各自策略更新。` : nativeAppUpdate?.buildKind === "local-development" ? "Local development build: public app updates are disabled; packages and extensions follow their own policies." : `Channel: ${formatUpdateChannel(updateChannel, settings.locale)}. Packages and extensions follow their own update policies.`}</span> : null}
            <span>{zh ? `状态刷新于 ${formatDate(model.stateGeneratedAt, settings.locale)}` : `Status refreshed ${formatDate(model.stateGeneratedAt, settings.locale)}`}</span>
            {onSettingChange ? (
              <div className="opl-update-channel-switcher" data-testid="opl-update-channel-switcher" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <span>{zh ? "更新流通道：" : "Update track:"}</span>
                {(["stable", "canary"] as const).map((track) => (
                  <button
                    key={track}
                    type="button"
                    className={selectedTrack === track ? "settings-action-button primary" : "settings-action-button"}
                    aria-pressed={selectedTrack === track}
                    onClick={() => {
                      onSettingChange("updateChannel", track);
                      const bridge = typeof window === "undefined" ? undefined : window.oplStudio;
                      void bridge?.readDshPluginCatalog?.({ includeUpdates: true, channel: track }).catch(() => undefined);
                      setRefreshRevision(value => value + 1);
                      onRefresh?.();
                    }}
                  >
                    {track === "stable" ? (zh ? "稳定版 Stable" : "Stable") : (zh ? "先行版 Canary" : "Canary")}
                  </button>
                ))}
              </div>
            ) : null}
            {softwareCenterMode && totalAutoUpdatable > 0 ? <button type="button" className="settings-action-button primary" data-testid="opl-update-all" disabled={updatingAll || checkingAll || actionBusyKey !== null} onClick={() => void updateAll()}>{updatingAll ? (zh ? "正在更新…" : "Updating…") : (zh ? "更新全部" : "Update all")}</button> : null}
            {softwareCenterMode ? <button type="button" className="settings-action-button" data-testid="opl-check-all-updates" disabled={checkingAll || updatingAll || actionBusyKey !== null} onClick={() => void checkAllUpdates()}><RefreshCw size={13} aria-hidden="true" />{checkingAll ? (zh ? "检查中…" : "Checking…") : (zh ? "检查全部更新" : "Check all updates")}</button> : null}
            {softwareCenterMode && updateAllNotice ? <span className="settings-action-feedback" data-tone={updateAllNotice.tone} role="status">{updateAllNotice.message}</span> : null}
            {!softwareCenterMode && packageStates.length ? <span data-testid="opl-package-update-summary">{zh
              ? packageAttentionCount ? `${packageAttentionCount} 个能力包需要更新或处理` : `已读取 ${packageStates.length} 个已安装能力包`
              : packageAttentionCount ? `${packageAttentionCount} package(s) need an update or action` : `${packageStates.length} installed package(s) read`}</span> : null}
          </div>
          {!softwareCenterMode ? hostMaintenance : desktopUpdateActionable ? appGroup : null}
          {softwareCenterMode ? <OplSoftwareUpdates model={model} locale={settings.locale} updateChannel={selectedTrack} actionBusyKey={actionBusyKey} onAction={onAction} onManageSources={onManageSources} onInspectSoftware={onInspectSoftware} dshCatalog={dshCatalog} dshRestartRequired={dshRestartRequired} dshReloadReady={dshReloadReady} hideBulkDshUpdateButton refreshRevision={refreshRevision} onPluginUpdateSummary={handlePluginSummary} onDshRestartRequired={onDshRestartRequired} onDshReloadReady={onDshReloadReady} /> : <ManagedUpdateGroup
            component={component("opl_packages")?.component}
            fallbackLabel={zh ? "智能体与能力" : "Agents and capabilities"}
            actions={component("opl_packages")?.actions ?? []}
            locale={settings.locale}
            busyKey={actionBusyKey}
            onAction={onAction}
            onHostAction={onHostAction}
            unavailableActionLabel={zh ? "暂不可用" : "Unavailable"}
          />}
          {softwareCenterMode ? <details className="settings-advanced-actions" data-testid="opl-runtime-maintenance-details">
            <summary>{isDockerWebUi ? (zh ? "运行组件与扩展维护" : "Runtime and component maintenance") : (zh ? "桌面宿主与运行组件维护" : "Desktop host and runtime maintenance")}<ChevronDown aria-hidden="true" size={14} /></summary>
            {desktopUpdateActionable ? <>{baseGroup}{enginesGroup}</> : hostMaintenance}
          </details> : null}
          {!softwareCenterMode && actionViewModel.additionalMaintenanceActions.some((intent) => (
            intent.availability === "ready" && (intent.transport === "app_action" || Boolean(onHostAction))
          )) ? (
            <details className="settings-advanced-actions">
              <summary>{zh ? "更多维护操作" : "More maintenance actions"}<ChevronDown aria-hidden="true" size={14} /></summary>
              <div>{actionViewModel.additionalMaintenanceActions.map((intent) => <SettingsIntentButton key={intent.key} intent={intent} locale={settings.locale} busyKey={actionBusyKey} onAction={onAction} onHostAction={onHostAction} />)}</div>
            </details>
          ) : null}
        </>
      );

}
