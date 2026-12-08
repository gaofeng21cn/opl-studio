import { useEffect, useRef, useState } from "react";
import type { OplActionReceipt, OplBridge } from "../bridge/oplBridge";
import { actionReceiptView, type ActionReceiptView } from "./actionReceiptView";
import { gatewayAccountErrorMessage } from "./settings/gatewayAccountMessages";
import { dockerDiagnosticFromReceipt } from "./appProjection";
import { preparePackageOperationRequest } from "./packageOperations";
import type { SettingsActionFeedback, SettingsDockerDiagnostic } from "./settings/types";
import type { SettingsActionRequest } from "./settingsActions";
import type { SettingsActionConfirmation } from "./settings/presentation";
import type { WorkbenchSettings } from "./settingsModel";
import type { WorkbenchModel } from "./workbenchModel";
import type { usePackageOperations } from "./usePackageOperations";

const initializationActionIds = new Set([
  "workspace_root_set",
  "codex_install",
  "gateway_account_complete_setup",
  "gateway_account_use_for_model_access"
]);

const modelRefreshActionIds = new Set([
  "engine_preferences_set",
  "engines_check_updates",
  "codex_install",
  "agy_install",
  "agy_import"
]);

export function humanizeSoftwareActionError(
  rawMessage: string | undefined,
  locale: WorkbenchSettings["locale"],
  fallbackLabel?: string
): string {
  const zh = locale === "zh";
  const cleaned = (rawMessage ?? "")
    .replace(/^Error invoking remote method '[^']+':\s*/i, "")
    .replace(/^Error:\s*/i, "")
    .trim();
  if (!cleaned) {
    return fallbackLabel
      ? (zh ? `${fallbackLabel}未完成。` : `${fallbackLabel} did not complete.`)
      : (zh ? "操作未完成，请稍后重试。" : "The action did not complete. Try again.");
  }
  if (/PACK_LOCK_MISMATCH|integrity_mismatch|sha256.*mismatch|payload_sha256|archive_sha256/i.test(cleaned)) {
    return zh
      ? "安装包完整性校验未通过（软件目录索引可能刚更新）。请先点击「刷新」同步最新目录后重试。"
      : "Package integrity verification failed (the catalog index may have just updated). Refresh the catalog and try again.";
  }
  if (/gateway_session_expired|auth_expired|session_expired|token_expired|oauth_token_expired/i.test(cleaned)) {
    return zh
      ? "OPL 账号登录状态已过期。请前往「设置 - 账号与模型」重新登录 OPL 账号后再试。"
      : "Your OPL account session has expired. Sign in again under Settings - Account & Models and retry.";
  }
  if (/package_not_entitled|entitlement_required|not_entitled|package_access_forbidden/i.test(cleaned)) {
    return zh
      ? "当前 OPL 账号尚未开通此受限软件的安装授权。请确认所登录账号权限，或在「软件源」中重新检查访问状态。"
      : "Your OPL account is not entitled to install this restricted software. Verify your account permissions or re-check access in Software sources.";
  }
  if (/TRUSTED_HOST_REQUIRED|untrusted_manifest_host|untrusted_host/i.test(cleaned)) {
    return zh
      ? "出于安全保护，仅允许从受信任的 HTTPS 软件源导入或安装清单。请核实清单地址后重试。"
      : "For security, software manifests must use a trusted HTTPS host. Verify the manifest URL and try again.";
  }
  if (/ENOSPC|No space left on device|disk_full/i.test(cleaned)) {
    return zh
      ? "本机磁盘可用空间不足，无法完成下载与解压。请释放磁盘空间后重试。"
      : "Not enough free disk space on this device to download and unpack. Free up disk space and try again.";
  }
  if (/app_server_busy|operation_in_progress|package_operation_busy/i.test(cleaned)) {
    return zh
      ? "当前仍有任务或安装操作正在运行，请等待其完成后再试。"
      : "Another task or installation is still running. Wait for it to complete and try again.";
  }
  if (/PACK_DOWNLOAD_FAILED|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|fetch failed|network_unreachable/i.test(cleaned)) {
    return zh
      ? "连接软件下载源超时或网络不可达，请检查网络连接或代理设置后重试。"
      : "Could not reach the software download source. Check your network or proxy settings and try again.";
  }
  return cleaned;
}

type SettingsActionDependencies = {
  bridge: Pick<OplBridge, "executeAction">;
  settings: Pick<WorkbenchSettings, "locale" | "runtimeProfile">;
  model: Pick<WorkbenchModel, "managedCompanions">;
  packageOperations: Pick<ReturnType<typeof usePackageOperations>, "accept" | "supportsBackground">;
  captureManagedUpdateReceipt(receipt: OplActionReceipt): void;
  loadState(profile: WorkbenchSettings["runtimeProfile"]): Promise<WorkbenchModel | null>;
  loadInitialize(): Promise<unknown>;
  loadModels?(): Promise<unknown>;
};

export function useSettingsActions({
  bridge, settings, model, packageOperations, captureManagedUpdateReceipt, loadState, loadInitialize, loadModels
}: SettingsActionDependencies) {
  const [settingsActionReceipt, setSettingsActionReceipt] = useState<ActionReceiptView | null>(null);
  const [settingsActionBusyKey, setSettingsActionBusyKey] = useState<string | null>(null);
  const [settingsActionFeedback, setSettingsActionFeedback] = useState<SettingsActionFeedback | null>(null);
  const [dockerDiagnostic, setDockerDiagnostic] = useState<SettingsDockerDiagnostic | null>(null);
  const [settingsActionConfirmation, setSettingsActionConfirmation] = useState<SettingsActionConfirmation | null>(null);
  const workbenchActionResolver = useRef<{ key: string; resolve(value: { status: string; [key: string]: unknown }): void } | null>(null);
  const queuedActionsRef = useRef<SettingsActionRequest[]>([]);
  useEffect(() => () => {
    workbenchActionResolver.current?.resolve({ status: "cancelled" });
    workbenchActionResolver.current = null;
    queuedActionsRef.current = [];
  }, []);
  function settingsReceiptFeedback(receipt: OplActionReceipt, label: string): SettingsActionFeedback {
    if (receipt.status === "preview_ready") {
      return {
        tone: "success",
        message: settings.locale === "zh" ? `${label}已完成，只读检查结果已生成。` : `${label} completed and produced a read-only check result.`
      };
    }
    if (receipt.status === "no_op" || receipt.status === "unsupported") {
      return { tone: "neutral", message: receipt.status === "no_op" ? (settings.locale === "zh" ? "当前已是目标状态，无需变更。" : "Already up to date; no changes needed.") : (settings.locale === "zh" ? "当前软件暂不支持此操作，请刷新后重试。" : "This action is currently unsupported by this software. Refresh and try again.") };
    }
    if (receipt.status === "executed") {
      if (receipt.payload?.package_id === 'opl-workbench-services' && receipt.payload?.ref === 'workbench#task_run') return { tone: 'success', message: settings.locale === 'zh' ? '运行请求已提交；请在执行历史中查看进度与结果。' : 'Run request submitted. Check history for progress and results.' };
      return {
        tone: "success",
        message: settings.locale === "zh" ? `${label}已完成，状态已刷新。` : `${label} completed and state was refreshed.`
      };
    }
    if (receipt.status === "blocked_read_only") {
      return {
        tone: "attention",
        message: settings.locale === "zh" ? "当前以只读评估模式运行，预检查可用，但执行已被阻止。" : "The app is running in read-only evaluation mode. Preview is available, but execution is blocked."
      };
    }
    if (/^(source_|knowledge_source_)/.test(receipt.actionId)) {
      const detail = receipt.blockedReason || receipt.stderr;
      const humanized = detail ? humanizeSoftwareActionError(detail, settings.locale) : "";
      if (humanized && humanized !== detail?.trim()) {
        return { tone: "attention", message: humanized };
      }
      return { tone: "attention", message: settings.locale === "zh" ? `${label}尚未完成，请查看当前状态并重新检查；输入已保留。` : `${label} did not complete. Review the current status and check again; your input is retained.` };
    }
    return {
      tone: "attention",
      message: humanizeSoftwareActionError(receipt.blockedReason || receipt.stderr, settings.locale, label)
    };
  }

  async function finishGatewaySetup() {
    let latest = await loadState("fast");
    const account = latest?.gatewayAccount;
    if (account && !account.managedKey && account.setupActionId) {
      if (!account.resolvedGroupId) {
        throw new Error(gatewayAccountErrorMessage("group_selection_required", settings.locale));
      }
      const receipt = await bridge.executeAction({
        actionId: account.setupActionId,
        payload: { group_id: account.resolvedGroupId, confirmed: true },
        dryRun: false
      });
      if (receipt.status !== "executed") {
        throw new Error(settingsReceiptFeedback(receipt, settings.locale === "zh" ? "账户设置" : "Account setup").message);
      }
      latest = await loadState("fast");
      if (latest?.gatewayAccount?.managedKey) return latest;
    } else if (account?.managedKey) {
      return latest;
    }
    throw new Error(settings.locale === "zh"
      ? "尚未确认账户设置，请刷新账户状态。"
      : "Account setup could not be confirmed. Refresh the account status.");
  }

  function advanceBatchQueue() {
    const [next, ...rest] = queuedActionsRef.current;
    if (!next) return;
    queuedActionsRef.current = rest;
    queueMicrotask(() => {
      void runSettingsAction(next);
    });
  }

  function acceptPackageOperation(receipt: OplActionReceipt, request: SettingsActionRequest) {
    if (request.actionId !== 'package_operation_start' || !packageOperations.accept(receipt)) return false;
    setSettingsActionConfirmation(null);
    setSettingsActionReceipt(null);
    setSettingsActionFeedback(null);
    settleWorkbenchAction(request.key, { status: 'running' });
    advanceBatchQueue();
    return true;
  }

  function settleWorkbenchAction(key: string, result: { status: string; [key: string]: unknown }) {
    const pending = workbenchActionResolver.current;
    if (!pending || pending.key !== key) return;
    workbenchActionResolver.current = null;
    pending.resolve(result);
  }

  function cancelSettingsAction() {
    if (settingsActionBusyKey !== null) return;
    queuedActionsRef.current = [];
    if (settingsActionConfirmation) settleWorkbenchAction(settingsActionConfirmation.request.key, { status: "cancelled" });
    setSettingsActionConfirmation(null);
  }

  async function runSettingsAction(request: SettingsActionRequest) {
    const pendingWorkbench = workbenchActionResolver.current;
    if (pendingWorkbench && pendingWorkbench.key !== request.key) {
      const result = { status: "failed", error: "Another App action is awaiting confirmation." };
      if (request.key.startsWith("workbench:task_")) settleWorkbenchAction(request.key, result);
      setSettingsActionFeedback({ tone: "attention", message: settings.locale === "zh" ? "另一个操作正在等待确认，请先完成或取消该操作。" : "Another action is awaiting confirmation. Finish or cancel it first." });
      return;
    }
    if (settingsActionBusyKey !== null || settingsActionConfirmation !== null) {
      settleWorkbenchAction(request.key, { status: "failed", error: "Another App action is awaiting confirmation." });
      setSettingsActionFeedback({ tone: "attention", message: settings.locale === "zh" ? "请先完成或取消当前操作。" : "Finish or cancel the current action first." });
      return;
    }
    setSettingsActionBusyKey(request.key);
    setSettingsActionFeedback(null);
    setSettingsActionReceipt(null);
    try {
      request = await preparePackageOperationRequest(request, packageOperations.supportsBackground, bridge.executeAction);
      if (request.previewOnly) {
        const preview = await bridge.executeAction({ actionId: request.actionId, payload: request.payload, dryRun: true });
        setSettingsActionReceipt(actionReceiptView(preview));
        setSettingsActionFeedback(settingsReceiptFeedback(preview, request.label));
        return;
      }
      if (request.confirmationRequired) {
        if (request.dryRunSupported === false) {
          setSettingsActionConfirmation({ request, previewStatus: "confirmation_required" });
          return;
        }
        const preview = await bridge.executeAction({ actionId: request.actionId, payload: request.payload, dryRun: true });
        if (!["preview_ready", "confirmation_required"].includes(preview.status)) {
          setSettingsActionReceipt(actionReceiptView(preview));
          setSettingsActionFeedback(settingsReceiptFeedback(preview, request.label));
          settleWorkbenchAction(request.key, { ...preview, status: preview.status });
          return;
        }
        setSettingsActionConfirmation({ request, previewStatus: preview.status, preview: actionReceiptView(preview), confirmationId: preview.confirmationId, receiptId: preview.receiptId });
        return;
      }
      const receipt = await bridge.executeAction({
        actionId: request.actionId,
        payload: { ...request.payload, confirmed: true },
        dryRun: false
      });
      if (acceptPackageOperation(receipt, request)) return;
      const diagnostic = request.actionId === "settings_diagnose_docker_webui"
        ? dockerDiagnosticFromReceipt(receipt)
        : null;
      let stateReadFailed = false;
      if (diagnostic) setDockerDiagnostic(diagnostic);
      if (receipt.status === "executed" || /^(source_|knowledge_source_)/.test(receipt.actionId) && receipt.status !== "blocked_read_only") {
        captureManagedUpdateReceipt(receipt);
        if (request.actionId === "settings_diagnose_docker_webui") {
          // The doctor is a receipt-only read; its result is already authoritative
          // for this check and does not require a second full App-state read.
        } else {
          const profile = model.managedCompanions.some((companion) => companion.actions.some((action) => action.actionId === request.actionId)) ? "full" : settings.runtimeProfile;
          if (request.actionId === "gateway_account_refresh") {
            await finishGatewaySetup();
          } else {
            stateReadFailed = await loadState(profile) === null;
          }
        }
        if (initializationActionIds.has(request.actionId)) await loadInitialize();
        if (request.actionId.startsWith("gateway_account_") || modelRefreshActionIds.has(request.actionId)) await loadModels?.();
      }
      setSettingsActionReceipt(actionReceiptView(receipt));
      settleWorkbenchAction(request.key, { ...receipt, status: receipt.status });
      setSettingsActionFeedback(stateReadFailed ? {
        tone: "attention",
        message: settings.locale === "zh" ? "操作结果已返回，但最新状态暂未读取成功。请刷新核实，无需再次提交。" : "The action returned a result, but its latest state could not be read. Refresh to verify; do not submit it again."
      } : diagnostic ? {
        tone: diagnostic.status === "attention" || (diagnostic.attentionCount ?? 0) > 0 ? "attention" : "success",
        message: settings.locale === "zh"
          ? `诊断完成${diagnostic.attentionCount ? `，发现 ${diagnostic.attentionCount} 项需要处理` : "，未发现需要处理的项目"}。`
          : `Diagnostics completed${diagnostic.attentionCount ? ` with ${diagnostic.attentionCount} item(s) requiring attention` : " with no items requiring attention"}.`
      } : settingsReceiptFeedback(receipt, request.label));
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error);
      setSettingsActionFeedback({ tone: "attention", message: humanizeSoftwareActionError(raw, settings.locale, request.label) });
      settleWorkbenchAction(request.key, { status: "failed", error: String(error) });
    } finally {
      setSettingsActionBusyKey(null);
    }
  }

  async function confirmSettingsAction() {
    const confirmation = settingsActionConfirmation;
    if (!confirmation) return;
    setSettingsActionBusyKey(confirmation.request.key);
    setSettingsActionFeedback(null);
    try {
      const receipt = await bridge.executeAction({
        actionId: confirmation.request.actionId,
        payload: { ...confirmation.request.payload, confirmed: true, ...(confirmation.confirmationId ? { confirmationId: confirmation.confirmationId } : {}), ...(confirmation.receiptId ? { receiptId: confirmation.receiptId } : {}) },
        dryRun: false
      });
      if (acceptPackageOperation(receipt, confirmation.request)) return;
      let stateReadFailed = false;
      if (receipt.status === "executed" || /^(source_|knowledge_source_)/.test(receipt.actionId) && receipt.status !== "blocked_read_only") {
        captureManagedUpdateReceipt(receipt);
        const profile = model.managedCompanions.some((companion) => companion.actions.some((action) => action.actionId === confirmation.request.actionId)) ? "full" : settings.runtimeProfile;
        stateReadFailed = await loadState(profile) === null;
        if (initializationActionIds.has(confirmation.request.actionId)) await loadInitialize();
        if (confirmation.request.actionId.startsWith("gateway_account_") || modelRefreshActionIds.has(confirmation.request.actionId)) await loadModels?.();
      }
      setSettingsActionReceipt(actionReceiptView(receipt));
      settleWorkbenchAction(confirmation.request.key, { ...receipt, status: receipt.status });
      setSettingsActionFeedback(stateReadFailed ? {
        tone: "attention",
        message: settings.locale === "zh" ? "操作结果已返回，但最新状态暂未读取成功。请刷新核实，无需再次提交。" : "The action returned a result, but its latest state could not be read. Refresh to verify; do not submit it again."
      } : settingsReceiptFeedback(receipt, confirmation.request.label));
      setSettingsActionConfirmation(null);
      if (["executed", "preview_ready", "no_op"].includes(receipt.status)) {
        advanceBatchQueue();
      } else {
        queuedActionsRef.current = [];
      }
    } catch (error) {
      queuedActionsRef.current = [];
      const raw = error instanceof Error ? error.message : String(error);
      setSettingsActionFeedback({ tone: "attention", message: humanizeSoftwareActionError(raw, settings.locale, confirmation.request.label) });
      settleWorkbenchAction(confirmation.request.key, { status: "failed", error: String(error) });
      setSettingsActionConfirmation(null);
    } finally {
      setSettingsActionBusyKey(null);
    }
  }

  function runSettingsActionBatch(requests: SettingsActionRequest[]) {
    if (!requests.length) return;
    queuedActionsRef.current = requests.slice(1);
    void runSettingsAction(requests[0]);
  }

  return {
    finishGatewaySetup,
    settingsActionReceipt, settingsActionBusyKey, settingsActionFeedback, dockerDiagnostic,
    settingsActionConfirmation, workbenchActionResolver,
    setSettingsActionReceipt, setSettingsActionBusyKey, setSettingsActionFeedback,
    runSettingsAction, runSettingsActionBatch, confirmSettingsAction, cancelSettingsAction, settingsReceiptFeedback
  };
}
