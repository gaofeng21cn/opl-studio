import type {
  AgentPackageLifecycleRef,
  WorkbenchActionRef,
  WorkbenchStarter
} from "./workbenchModel-contracts";
import {
  asBoolean,
  asRecord,
  asString
} from "./workbenchModel-primitives";
import {
  actionStatus,
  buildStarterFields,
  extractActionId,
  moduleKey,
  pickTaskKey,
  starterPreviewAction,
  compactText
} from "./workbenchModel-presentation";

export type WorkbenchStartersInput = {
  starters: WorkbenchStarter[];
  packageLifecycle?: AgentPackageLifecycleRef[];
  moduleItems: Record<string, unknown>[];
  taskDrilldowns: Record<string, unknown>[];
  actionMap: Map<string, WorkbenchActionRef>;
  contextActions: WorkbenchActionRef[];
};

const legacyStarterIdAliases: Readonly<Record<string, string>> = {
  obf: "bookforge"
};

function dynamicAgentStarters(
  existing: WorkbenchStarter[],
  packageLifecycle: AgentPackageLifecycleRef[]
): WorkbenchStarter[] {
  const coveredIds = new Set<string>(existing.map((starter) => starter.id));
  const coveredSkills = new Set<string>(existing.map((starter) => starter.requiredSkill));
  const generated: WorkbenchStarter[] = [];

  for (const pkg of packageLifecycle) {
    if (
      pkg.packageRole !== "standard_agent"
      || !pkg.appEnabled
      || !(pkg.official || pkg.managementScope === "opl_packages")
    ) {
      continue;
    }
    const normalizedId = legacyStarterIdAliases[pkg.packageId] ?? pkg.packageId;
    const primarySkill = pkg.requiredSkillIds[0] ?? pkg.packageId;
    if (coveredIds.has(normalizedId) || coveredSkills.has(primarySkill)) {
      continue;
    }
    coveredIds.add(normalizedId);
    coveredSkills.add(primarySkill);
    const displayTitle = pkg.displayNameI18n.en ?? pkg.label ?? pkg.packageId;
    const defaultPrompt = pkg.defaultPrompts?.[0] ?? "";
    generated.push({
      id: normalizedId,
      purpose: pkg.packageId,
      title: displayTitle,
      requiredSkill: primarySkill,
      module: displayTitle,
      intent: pkg.sessionRoutingSummaryI18n.en ?? pkg.description ?? `${displayTitle} starter request.`,
      fields: [
        {
          name: "goal",
          label: "Goal",
          input: "textarea",
          value: defaultPrompt
        }
      ],
      available: Boolean(pkg.readiness.selectable),
      status: pkg.readiness.selectable ? "preview" : "unavailable",
      sourceRef: pkg.sourceRef
    });
  }
  return generated;
}

export function deriveWorkbenchStarters({
  starters,
  packageLifecycle = [],
  moduleItems,
  taskDrilldowns,
  actionMap,
  contextActions
}: WorkbenchStartersInput): WorkbenchStarter[] {
  const combinedStarters = [...starters, ...dynamicAgentStarters(starters, packageLifecycle)];
  const moduleAvailability = new Map<WorkbenchStarter["id"], { status: string; sourceRef: string }>();
  const moduleRecords = new Map<WorkbenchStarter["id"], Record<string, unknown>>();
  for (const item of moduleItems) {
    const moduleId = asString(item?.module_id) ?? "";
    const label = asString(item?.label) ?? "";
    const key = moduleKey(`${moduleId} ${label}`);
    if (!key) continue;
    const installed = asBoolean(item?.installed);
    const health = asString(item?.health_status) ?? "unknown";
    moduleAvailability.set(key, {
      status: installed ? health : "not_installed",
      sourceRef: asString(item?.checkout_path) ?? asString(item?.repo_url) ?? moduleId
    });
    moduleRecords.set(key, item);
  }

  const starterTasks = new Map<WorkbenchStarter["id"], Record<string, unknown>>();
  for (const task of taskDrilldowns) {
    const key = pickTaskKey(task);
    if (!key) continue;
    const current = starterTasks.get(key);
    const taskId = asString(task.task_id);
    const domainId = asString(task.domain_id);
    if (!current || (taskId && domainId && taskId === domainId)) {
      starterTasks.set(key, task);
    }
  }

  return combinedStarters.map((starter): WorkbenchStarter => {
    const availability = moduleAvailability.get(starter.id);
    const moduleRecord = moduleRecords.get(starter.id) ?? null;
    const task = starterTasks.get(starter.id) ?? null;
    const taskAction = actionMap.get(asString(asRecord(task?.action_receipt)?.action_id) ?? "");
    const exportAction = actionMap.get(
      asString(asRecord(task?.action_receipt)?.export_bundle_action_id)
      ?? extractActionId(asRecord(task?.artifact_or_blocker)?.export_bundle_action_ref)
      ?? ""
    );
    const starterAction = [taskAction, exportAction, starterPreviewAction(starter, contextActions)]
      .find((action): action is WorkbenchActionRef => Boolean(action?.dryRunSupported));
    const routeStatus = starterAction ? actionStatus(starterAction) : (starter.status ?? "unavailable");
    const taskArtifact = asRecord(task?.artifact_or_blocker);
    const taskActionReceipt = asRecord(task?.action_receipt);
    const starterTitle = asString(task?.title)
      ? `${starter.title.split("/")[0]?.trim() ?? starter.title} / ${asString(task?.title)}`
      : starter.title;
    return {
      ...starter,
      title: starterTitle,
      module: asString(moduleRecord?.label) ?? starter.module,
      intent: compactText(task?.next_visible_step, asString(moduleRecord?.description) ?? starter.intent),
      fields: buildStarterFields(starter, starterAction, task, moduleRecord),
      available: Boolean(starterAction?.dryRunSupported) || Boolean(starter.available),
      status: routeStatus,
      sourceRef: asString(taskActionReceipt?.preview_ref)
        ?? asString(taskArtifact?.current_ref)
        ?? starterAction?.route
        ?? availability?.sourceRef
        ?? starter.sourceRef,
      previewActionId: starterAction?.id,
      dryRunAction: starterAction?.id
    };
  });
}
