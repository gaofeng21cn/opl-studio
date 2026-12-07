import { Switch } from "@deepseek-ai/dsh-client-ui-primitives/client";
import type { WorkbenchSettings } from "../../settingsModel";

import { codexModelPolicy, modelLabel } from "../../modelPolicy";
import { BillionContextSettingsSection } from "../../../composition/billionContextSettingsSlot";

import { SettingRow, SettingsGroup, StatusValue } from "../primitives";

import type { SettingsPageContext } from "../useSettingsPageContext";

export function ModelsSettingsPage({ onSettingChange, setPermissionAcknowledged, setPermissionConfirmation, zh, unavailableFixedModel, settings, displayedModelId, modelOptions, renderSettingControl, modelAccessState, projection, navigate, billionContext, onOpenSoftwareCenter, onAction, actionBusyKey, renderSettingsContributions, renderSettingsGroupSlot }: Pick<SettingsPageContext, "onSettingChange" | "setPermissionAcknowledged" | "setPermissionConfirmation" | "zh" | "unavailableFixedModel" | "settings" | "displayedModelId" | "modelOptions" | "renderSettingControl" | "modelAccessState" | "projection" | "navigate" | "billionContext" | "onOpenSoftwareCenter" | "renderSettingsContributions" | "renderSettingsGroupSlot"> & Partial<Pick<SettingsPageContext, "onAction" | "actionBusyKey">>) {
      const engineSourceMode = projection?.codex.engineSourcePreference ?? projection?.localEnvironment.engineSource ?? "managed";
      const externalCliEnabled = engineSourceMode === "external";
      const canSetEnginePrefs = Boolean(onAction && projection?.engineActions?.setPreferences);
      const activeSourceBadge = projection?.codex.source === "runtime"
        ? (zh ? `当前生效：OPL 受管引擎${projection.codex.version ? ` (${projection.codex.version})` : ""}` : `Active: OPL Managed${projection.codex.version ? ` (${projection.codex.version})` : ""}`)
        : projection?.codex.source
          ? (zh ? `当前生效：外部 CLI${projection.codex.binaryPath ? ` (${projection.codex.binaryPath})` : ""}` : `Active: External CLI${projection.codex.binaryPath ? ` (${projection.codex.binaryPath})` : ""}`)
          : undefined;

      return <>
        <p className="settings-inline-note">{zh ? "与输入框中的模型选择同步，作用于之后发送的消息和新任务；不会改变正在执行的消息。" : "Shared with the composer. Applies to subsequent messages and new tasks, without changing a running turn."}</p>
        <SettingsGroup title={zh ? "默认模型" : "Default model"}>
          <SettingRow label={zh ? "模型" : "Model"} detail={unavailableFixedModel ? (zh ? "所选模型当前不可用" : "Selected model is unavailable") : settings.modelAccess === "__auto" ? (zh ? `自动选择：${modelLabel(displayedModelId ?? "--", settings.locale, modelOptions)}` : `Auto selects ${modelLabel(displayedModelId ?? "--", settings.locale, modelOptions)}`) : undefined}>{renderSettingControl("modelAccess")}</SettingRow>
          <SettingRow label={zh ? "推理强度" : "Reasoning effort"} detail={zh ? "更高强度通常需要更长时间并消耗更多令牌；手动更改会切换为固定模型。" : "Higher effort usually takes longer and uses more tokens. A manual change switches to a fixed model."}>{renderSettingControl("reasoningLevel")}</SettingRow>
          <SettingRow label={zh ? "模型访问" : "Model access"} detail={modelAccessState === "current" ? "OPL Gateway" : (zh ? "自定义模型服务" : "Custom model service")}><span className="runtime-setting-control"><StatusValue status={projection?.codex.accessStatus} locale={settings.locale} /><button className="settings-inline-command" type="button" onClick={() => navigate("account")}>{zh ? "管理账户" : "Manage account"}</button></span></SettingRow>
        </SettingsGroup>
          <details className="settings-secondary-details" id="advanced-model-options" data-testid="settings-models-advanced">
            <summary>{zh ? "高级模型选项" : "Advanced model options"}</summary>
            <SettingRow label={codexModelPolicy.customModelAccess.label[settings.locale]} detail={codexModelPolicy.customModelAccess.description[settings.locale]}>
              <Switch label={codexModelPolicy.customModelAccess.label[settings.locale]} checked={settings.customModelAccessEnabled} onChange={value => onSettingChange("customModelAccessEnabled", value)} />
            </SettingRow>
            <SettingRow
              label={zh ? "使用本机外部 CLI" : "Use external local CLI"}
              detail={[
                zh
                  ? "默认优先使用 OPL 受管并直通上游自动更新的 Codex / AGY 引擎；开启后优先调用本机 PATH 中的外部 CLI。两种模式均 100% 共享复用现有 $CODEX_HOME、~/.gemini 与网关配置。"
                  : "By default OPL prioritizes its managed, auto-updated Codex / AGY engines. Enable to prefer external CLIs from your system PATH while sharing the exact same $CODEX_HOME, ~/.gemini, and Gateway credentials.",
                activeSourceBadge
              ].filter(Boolean).join(" · ")}
            >
              <Switch
                label={zh ? "使用本机外部 CLI" : "Use external local CLI"}
                checked={externalCliEnabled}
                disabled={!canSetEnginePrefs || actionBusyKey !== null}
                onChange={(nextExternal) => {
                  if (!onAction) return;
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
            {renderSettingsGroupSlot
              ? renderSettingsGroupSlot("models")
              : <BillionContextSettingsSection zh={zh} bridge={billionContext} onManage={onOpenSoftwareCenter ? () => onOpenSoftwareCenter("applications", "billion-context") : undefined} />}
          </details>
          {unavailableFixedModel && !settings.customModelAccessEnabled && !codexModelPolicy.modelOptions.some(option => option.id === settings.modelAccess) ? <p className="settings-inline-note" role="status">{zh ? "自定义模型支持已关闭，当前固定选择已保留但无法发送。请选择自动或列表中的模型，或在高级模型选项中重新开启。" : "Custom models are disabled. Your fixed selection is preserved, but cannot send. Choose Auto or a listed model, or re-enable access in Advanced model options."}</p> : null}
          <SettingsGroup title={zh ? "执行权限" : "Execution permissions"}>
              <SettingRow label={zh ? "任务权限" : "Task permissions"} detail={zh ? "与输入框权限同步，作用于之后发送的任务。设置中的清理、卸载等操作仍需单独确认。" : "Shared with the composer for subsequent tasks. Cleanup and uninstall still require separate confirmation."}><select className="setting-select" aria-label={zh ? "任务权限" : "Task permissions"} value={settings.agentPermissions} onChange={event => { const next = event.currentTarget.value as WorkbenchSettings["agentPermissions"]; if (next === ":danger-full-access" && settings.agentPermissions !== next) { setPermissionAcknowledged(false); setPermissionConfirmation(true); } else onSettingChange("agentPermissions", next); }}><option value=":read-only">{zh ? "只读" : "Read only"}</option><option value=":workspace">{zh ? "可写工作区" : "Workspace write"}</option><option value=":danger-full-access">{zh ? "完全访问" : "Full access"}</option></select></SettingRow>
          </SettingsGroup>
          <SettingsGroup title={zh ? "审阅与上下文" : "Review and context"}>
            <SettingRow label={zh ? "自动安全审阅" : "Auto Review"} detail={zh ? "自动审阅需要确认的操作。完全访问模式不产生此类审批；被拦截的操作仍可在任务中查看。" : "Automatically review approval requests. Full access does not generate these requests; denials remain visible in the task."}><Switch label={zh ? "自动安全审阅" : "Auto Review"} checked={settings.autoReview} onChange={value => onSettingChange("autoReview", value)} /></SettingRow>
            <SettingRow label={zh ? "时间上下文" : "Time context"} detail={zh ? "每次发送时附带当前日期、时间和时区，不读取日历或位置。" : "Include the current date, time and timezone with each message. No calendar or location access."}><Switch label={zh ? "时间上下文" : "Time context"} checked={settings.timeContext} onChange={value => onSettingChange("timeContext", value)} /></SettingRow>
          </SettingsGroup>
          <details className="settings-secondary-details"><summary>{zh ? "连接详情" : "Connection details"}</summary><SettingRow label={zh ? "服务标识" : "Provider ID"}><code>{projection?.codex.providerName ?? "--"}</code></SettingRow></details>
          {renderSettingsContributions?.("models")}
        </>;

}
