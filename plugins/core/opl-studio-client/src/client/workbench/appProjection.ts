import type { OplActionReceipt } from "../bridge/oplBridge";
import { asRecord, asString, unwrapAppState } from "../composition/contributionWireValues";
import type { SettingsDockerDiagnostic } from "./SettingsPanel";

export const managedUpdateActionSpecs = [
  {
    actionId: "settings_apply_opl_packages",
    operation: "apply",
    componentIds: ["opl_packages"],
    confirmationRequired: true,
    labels: ["更新能力包", "Update packages"]
  }
] as const;

export type ProjectedManagedUpdateAction = {
  actionId: string;
  label: string;
  payloadFields: string[];
  confirmationRequired: boolean;
  dryRunSupported: boolean;
};

export type ProjectedSetupAction = {
  actionId: "workspace_root_set" | "codex_install";
  payloadFields: string[];
  confirmationRequired: boolean;
  dryRunSupported: boolean;
};

export type ProjectedManifestInstallAction = {
  actionId: string;
  payloadFields: string[];
  confirmationRequired: boolean;
  dryRunSupported: boolean;
};

function appStateActionRecords(state: unknown): Record<string, unknown>[] {
  const appState = unwrapAppState(state);
  return Array.isArray(appState?.actions)
    ? appState.actions.map(asRecord).filter((value): value is Record<string, unknown> => value !== null)
    : [];
}

export function readProjectedManagedUpdateActions(state: unknown): ProjectedManagedUpdateAction[] {
  return appStateActionRecords(state).flatMap((action): ProjectedManagedUpdateAction[] => {
    const actionId = typeof action.action_id === "string" ? action.action_id.trim() : "";
    const spec = managedUpdateActionSpecs.find((candidate) => candidate.actionId === actionId);
    if (!spec) return [];
    const payloadFields = Array.isArray(action.payload_fields)
      ? action.payload_fields.filter((field): field is string => typeof field === "string" && Boolean(field.trim()))
      : [];
    return [{
      actionId,
      label: typeof action.label === "string" && action.label.trim() ? action.label : actionId,
      payloadFields,
      confirmationRequired: spec.confirmationRequired || action.confirmation_required === true,
      dryRunSupported: action.dry_run_supported === true
    }];
  });
}

export function readProjectedSetupActions(state: unknown): ProjectedSetupAction[] {
  const supported = new Set<ProjectedSetupAction["actionId"]>(["workspace_root_set", "codex_install"]);
  return appStateActionRecords(state).flatMap((action): ProjectedSetupAction[] => {
    const actionId = typeof action.action_id === "string" ? action.action_id.trim() : "";
    if (!supported.has(actionId as ProjectedSetupAction["actionId"])) return [];
    return [{
      actionId: actionId as ProjectedSetupAction["actionId"],
      payloadFields: Array.isArray(action.payload_fields)
        ? action.payload_fields.filter((field): field is string => typeof field === "string" && Boolean(field.trim()))
        : [],
      confirmationRequired: action.confirmation_required === true,
      dryRunSupported: action.dry_run_supported === true
    }];
  });
}

export function readProjectedManifestInstallAction(state: unknown): ProjectedManifestInstallAction | undefined {
  return appStateActionRecords(state).flatMap((action): ProjectedManifestInstallAction[] => {
    if (action.action_id !== "install_from_manifest_url") return [];
    const payloadFields = Array.isArray(action.payload_fields)
      ? action.payload_fields.filter((field): field is string => typeof field === "string" && Boolean(field.trim()))
      : [];
    if (!payloadFields.includes("manifest_url") || !payloadFields.includes("trust_tier")) return [];
    return [{
      actionId: action.action_id,
      payloadFields,
      confirmationRequired: action.confirmation_required === true,
      dryRunSupported: action.dry_run_supported === true
    }];
  })[0];
}

export function dockerDiagnosticFromReceipt(receipt: OplActionReceipt): SettingsDockerDiagnostic | null {
  const root = asRecord(receipt.stdoutJson);
  const execution = asRecord(root?.app_action_execution);
  const result = asRecord(execution?.result);
  const doctor = asRecord(result?.docker_webui_doctor);
  if (!doctor) return null;
  const diagnosticSummary = asRecord(doctor.diagnostic_summary);
  const summary = asRecord(doctor.summary);
  const startupState = asRecord(doctor.startup_state);
  const text = (value: unknown) => asString(value) ?? undefined;
  const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined;
  return {
    status: text(doctor.status) ?? text(diagnosticSummary?.status) ?? "unknown",
    ...(number(summary?.attention_count) !== undefined ? { attentionCount: number(summary?.attention_count) } : {}),
    ...(text(startupState?.phase) ? { startupPhase: text(startupState?.phase) } : {}),
    ...(text(diagnosticSummary?.docker_runtime_status) ? { dockerRuntimeStatus: text(diagnosticSummary?.docker_runtime_status) } : {}),
    ...(text(diagnosticSummary?.browser_url_status) ? { browserUrlStatus: text(diagnosticSummary?.browser_url_status) } : {}),
    ...(text(diagnosticSummary?.startup_maintenance_status) ? { startupMaintenanceStatus: text(diagnosticSummary?.startup_maintenance_status) } : {})
  };
}
