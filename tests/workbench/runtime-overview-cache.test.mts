import assert from "node:assert/strict";
import test from "node:test";

import {
  RUNTIME_OVERVIEW_CACHE_KEY,
  readRuntimeOverviewCache,
  runtimeOverviewModelFromCache,
  writeRuntimeOverviewCache
} from "../../plugins/core/opl-studio-client/src/client/workbench/runtimeOverviewCache.ts";

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); }
  };
}

const model = {
  runtimeOverview: { runway: { status: "degraded", scheduleRunner: { running: true, tickIntervalMs: 5000 } }, maintenanceActions: [{ actionId: "settings_check_app_update" }], recommendedActionId: "settings_check_app_update" },
  serviceRecovery: { status: "degraded", scheduleRunnerStatus: "running", detail: { en: "Runway is degraded" } },
  workItemRuntime: { schemaVersion: "work-item-projection.v2", summary: { runningCount: 0 } },
  packageLifecycle: [{
    id: "mas",
    packageId: "mas",
    label: "Med Auto Science",
    description: "Medical research agent",
    publisher: "one-person-lab",
    packageRole: "standard_agent",
    official: true,
    iconUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==",
    displayNameI18n: { zh: "Med Auto Science", en: "Med Auto Science" },
    descriptionI18n: { zh: "医学科研", en: "Medical research agent" },
    sessionRoutingSummaryI18n: { zh: "科研", en: "Research" },
    requiredSkillIds: ["med-autoscience"],
    optionalSkillRefs: [],
    dependencies: [],
    installed: true,
    activated: true,
    appEnabled: true,
    readiness: { status: "ready", selectable: true, launchAllowed: true, callable: true, operationalReady: true },
    roleGroup: "agent",
    currentness: "current",
    sourceMode: "release",
    automaticUpdate: true,
    homeShortcuts: [{ shortcutId: "research", label: "Research", visible: true, route: { routeKind: "agent_package_shortcut", codexVisibleEntry: "med-autoscience" } }],
    recommendedActionId: "agent_package_update",
    status: "ready",
    summary: "",
    sourceRef: "opl-catalog",
    sourceExplanation: "",
    searchMetadata: { query: "mas" },
    refs: [],
    details: [],
    statusAxes: [],
    actions: [{ actionId: "agent_package_update", label: "Update", kind: "update", status: "available", confirmationRequired: false, dryRunSupported: true }],
    authorityBoundary: "opl_framework"
  }],
  stateGeneratedAt: "2026-08-18T06:00:00.000Z"
} as never;

test("runtime overview cache round-trips the derived model snapshot", () => {
  const store = storage();
  writeRuntimeOverviewCache(model, store);
  const entry = readRuntimeOverviewCache(store);
  assert.ok(entry);
  assert.equal(entry.model.stateGeneratedAt, model.stateGeneratedAt);
  const cached = runtimeOverviewModelFromCache(entry);
  assert.equal(cached?.runtimeOverview?.maintenanceActions.length, 0);
  assert.equal(cached?.runtimeOverview?.recommendedActionId, undefined);
  assert.equal(cached?.serviceRecovery?.status, "degraded");
  assert.equal(cached?.serviceRecovery?.scheduleRunnerStatus, "running");
  assert.equal(cached?.packageLifecycle?.length, 1);
  assert.equal(cached?.packageLifecycle?.[0]?.packageId, "mas");
  assert.equal(cached?.packageLifecycle?.[0]?.actions.length, 0);
  assert.equal(cached?.packageLifecycle?.[0]?.recommendedActionId, undefined);
  assert.equal(cached?.packageLifecycle?.[0]?.iconUrl, undefined);
  assert.match(store.getItem(RUNTIME_OVERVIEW_CACHE_KEY) ?? "", /opl_studio_runtime_overview_cache\.v2/);
});

test("runtime overview cache rejects malformed or empty snapshots", () => {
  const store = storage();
  store.setItem(RUNTIME_OVERVIEW_CACHE_KEY, JSON.stringify({ schema: "wrong", cachedAt: new Date().toISOString(), model }));
  assert.equal(readRuntimeOverviewCache(store), undefined);
  store.setItem(RUNTIME_OVERVIEW_CACHE_KEY, JSON.stringify({ schema: "opl_studio_runtime_overview_cache.v2", cachedAt: new Date().toISOString(), model: {} }));
  assert.equal(readRuntimeOverviewCache(store), undefined);
});
