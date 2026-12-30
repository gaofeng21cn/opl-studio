import { customModelAccessFixture } from "../../scripts/model-policy-fixture.ts";
import { Context } from "@deepseek-ai/cordis";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { readFileSync } from "node:fs";
import {
  OPL_UI_CONTRIBUTION_SLOTS,
  captureContributionActionInput,
  createOplContributionActionRequest,
  createOplContributionReadInput,
  groupSettingsContributions,
  readChannelAccessResult,
  readRemoteCompanionAccessResult,
  readUiContributionsProjection,
  settingsContributionDestination,
  type OplUiContributionsProjection
} from "../../plugins/core/opl-studio-client/src/client/composition/contributionProjection.ts";

(globalThis as typeof globalThis & { __OPL_CODEX_MODEL_POLICY__?: unknown }).__OPL_CODEX_MODEL_POLICY__ = {
  source: "test-fixture",
  defaultModel: "codex-fixture",
  defaultReasoningEffort: "high",
  visibleModels: [{ id: "codex-fixture", label_zh: "Fixture", label_en: "Fixture" }],
  reasoningEfforts: ["high"],
  autoLabel: { zh: "自动（推荐）", en: "Auto (recommended)" },
  knownModelReasoningEffortOverrides: { "codex-fixture": "high" },
  acceptUnknownCatalogDefault: true,
  customModelAccess: customModelAccessFixture,
  useHighestSupportedReasoningForUnknown: true
};

const { createBrowserBridge, normalizeContributionReadback, normalizeStateReadback, readStartupState } = await import("../../plugins/core/opl-studio-client/src/client/bridge/oplBridge.ts");

test("a real empty Framework snapshot only exposes owner-projected actions and packages", async () => {
  const { deriveWorkbenchModelFromState } = await import("../../plugins/core/opl-studio-client/src/client/workbench/workbenchModel.ts");
  for (const appState of [
    { packages: [], tasks: [] },
    { agent_packages: { directory: { entries: [] } }, actions: [], modules: { items: [{ module_id: "retired" }] } }
  ]) {
    const readback = normalizeStateReadback({ app_state: appState }, "fast");
    const model = deriveWorkbenchModelFromState(readback);
    expect(readback.app_state.actions).toEqual([]);
    expect(readback.app_state.active_project_lines).toEqual([]);
    expect(model.contextActions).toEqual([]);
    expect(model.packageLifecycle).toEqual([]);
    expect(model.sessions).toEqual([]);
  }
});

test("unavailable state and initialization owners do not produce successful readbacks", async () => {
  const bridge = createBrowserBridge();
  await expect(bridge.readState("fast")).rejects.toThrow("opl_state_read_failed");
  await expect(bridge.readInitialize()).rejects.toThrow("unavailable");
  for (const receipt of [undefined, { readback: { exitCode: 0 } }, { exitCode: 0, stdout: "invalid JSON" }]) {
    expect(() => normalizeStateReadback(receipt, "fast")).toThrow("opl_state_read_failed");
  }
});

test("startup recovers a failed owner read into the real contribution projection", async () => {
  let attempts = 0;
  const value = await readStartupState(async () => {
    if (++attempts === 1) return normalizeStateReadback({ readback: { exitCode: 1 } });
    return normalizeStateReadback({ app_state: { app_state: {
      ui_contributions: { surface_kind: "opl_app_ui_contributions_projection.v1", entries: [{
        contribution_key: "sample:inbox", contribution_id: "inbox", package_id: "sample",
        slot: "runtime.detail", view: { view_id: "inbox", view_type: "list_detail" }
      }] }
    } }, readback: { exitCode: 0 } });
  }, () => true);
  expect(attempts).toBe(2);
  expect(readUiContributionsProjection(value).entries).toHaveLength(1);
});

test("startup owner failures remain visible after three attempts", async () => {
  let attempts = 0;
  await expect(readStartupState(async () => {
    attempts += 1;
    throw new Error("opl_state_read_timeout");
  }, () => true)).rejects.toThrow("opl_state_read_timeout");
  expect(attempts).toBe(3);
});

test("a newer state refresh cancels the pending startup retry", async () => {
  let current = true;
  let attempts = 0;
  const pending = readStartupState(async () => {
    attempts += 1;
    throw new Error("opl_state_read_failed");
  }, () => current);
  await Promise.resolve();
  current = false;
  expect(await pending).toBeNull();
  expect(attempts).toBe(1);
});

test("startup does not retry unrelated validation failures", async () => {
  let attempts = 0;
  await expect(readStartupState(async () => {
    attempts += 1;
    throw new Error("invalid_projection");
  }, () => true)).rejects.toThrow("invalid_projection");
  expect(attempts).toBe(1);
});
const contexts: Context[] = [];
const browserGlobals = ["window", "document", "DOMParser", "Element", "HTMLElement", "Node"] as const;
let browser: Window;
let originalGlobals: Map<string, PropertyDescriptor | undefined>;
beforeEach(() => {
  // The native menu and icon plugins own real document nodes/listeners even
  // when these composition tests do not mount React. Use an actual DOM so
  // their installation and disposal are exercised alongside SlotRegistry.
  browser = new Window({ url: "http://localhost/" });
  originalGlobals = new Map(browserGlobals.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of browserGlobals) {
    const value = key === "window" ? browser : browser[key];
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
});
afterEach(async () => {
  try { for (const ctx of contexts.splice(0)) await ctx.fiber.dispose(); }
  finally {
    browser.close();
    for (const key of browserGlobals) {
      const previous = originalGlobals.get(key);
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
function createHost() {
  const ctx = new Context();
  contexts.push(ctx);
  return new OplStudioDshSlotHost(ctx, {} as never);
}
const { OplStudioDshSlotHost } = await import("../../plugins/core/opl-studio-client/src/client/composition/dshSlotHost.tsx");
const { installWorkspaceClientPlugin } = await import("../../plugins/core/opl-studio-client/src/client/composition/workspaceClientPlugin.tsx");
test("native slot stores and factories follow the client plugin lifetime", async () => {
  const ctx = new Context();
  contexts.push(ctx);
  let host!: InstanceType<typeof OplStudioDshSlotHost>;
  const fiber = await ctx.plugin({ name: "studio-slot-lifetime", apply(child: Context) {
    host = new OplStudioDshSlotHost(child, {} as never);
  } });
  expect(document.querySelectorAll("[data-dsh-icon-sprite]")).toHaveLength(1);
  expect(document.querySelectorAll("[data-dsh-icon-sprite] symbol").length).toBeGreaterThan(0);
  expect(host.core.snapshot("shell.overlay")[0]?.occupants.some(entry => entry.id === "context-menu")).toBe(true);
  const rendererHost = (host.renderRoot() as any).props.value;
  expect(rendererHost.scope("session").current.getSnapshot().key).toBeUndefined();
  host.threadScope.select("codex-thread-one");
  const selected = rendererHost.scope("session").current.getSnapshot();
  expect(selected.key).toBe("codex-thread-one");
  expect(host.threadScope.bindingSource("unknown").getSnapshot().key).toBeUndefined();
  host.threadScope.select(undefined);
  await Promise.resolve();
  expect(rendererHost.scope("session").current.getSnapshot().key).toBeUndefined();
  expect(selected.ctx.fiber.uid).toBeNull();
  const settings = host.core.entries("sidebar.settings")[0]!;
  const state = rendererHost.storeOf(settings);
  expect(state).toBeDefined();
  state.actions.openSection("opl-studio-settings-preferences");
  expect(state.getSnapshot()).toEqual({ open: true, activeId: "opl-studio-settings-preferences" });
  expect(rendererHost.storeOf(settings)).toBe(state);

  const { createSettingsShellStore } = await import("../../vendor/deepseek-harness/packages/client/ui-settings-general/src/client/shell-store.ts");
  const child = await ctx.plugin({ name: "native-factory", inject: ["slots"], apply(child: Context) {
    child.get("slots").registerFactory({ name: "test.settings", scope: "root", store: createSettingsShellStore } as never, (() => null) as never);
  } });
  const factory = rendererHost.factoryOf("test.settings");
  const occurrence = {};
  const first = rendererHost.factoryStoreOf(factory, undefined, occurrence);
  const second = rendererHost.factoryStoreOf(factory, undefined, {});
  first.actions.openSection("one");
  expect(first.getSnapshot().activeId).toBe("one");
  expect(second.getSnapshot().activeId).toBeUndefined();
  expect(rendererHost.factoryStoreOf(factory, undefined, occurrence)).toBe(first);
  await child.dispose();
  expect(rendererHost.factoryOf("test.settings")).toBeUndefined();
  await fiber.dispose();
  expect(document.querySelectorAll("[data-dsh-icon-sprite]")).toHaveLength(0);
  expect(host.core.entries("shell.overlay")).toHaveLength(0);
  expect(host.core.entries("root")).toHaveLength(0);
  expect(() => rendererHost.storeOf(settings)).toThrow("store handle is not registered");
});

test("capability workspace installs into DSH main and sidebar panel slots and disposes both", () => {
  const host = createHost();
  const beforeMain = host.core.entries("main").length;
  const beforePanels = host.core.entries("sidebar.panellist");
  const beforeOverlay = host.core.entries("shell.overlay").length;
  const beforeFooter = host.core.entries("sidebar.footer.action");
  const dispose = installWorkspaceClientPlugin(host.core, () => ({} as never));
  expect(host.core.entries("sidebar.panellist").map(entry => entry.options.id)).toContain("workspace");
  expect(host.core.entries("main").length).toBe(beforeMain + 1);
  expect(host.core.entries("shell.overlay").length).toBe(beforeOverlay);
  expect(host.core.entries("sidebar.footer.action")).toEqual(beforeFooter);
  dispose();
  expect(host.core.entries("sidebar.panellist")).toEqual(beforePanels);
  expect(host.core.entries("main").length).toBe(beforeMain);
});
const { buildServiceStatusSummary, channelAttentionMessage } = await import("../../plugins/core/opl-studio-client/src/client/composition/contributionComponents.tsx");

test("channel failures explain the reason and recovery action without exposing raw transport errors", () => {
  expect(channelAttentionMessage("timeout", true)).toContain("超时");
  expect(channelAttentionMessage("qr_expired", true)).toContain("重新");
  expect(channelAttentionMessage("http_error", true)).toContain("网络或代理");
  expect(channelAttentionMessage(undefined, true)).toContain("日志与诊断");
});
const { codexModelPolicy, resolveCodexModelOptions } = await import("../../plugins/core/opl-studio-client/src/client/workbench/modelPolicy.ts");

const projectionState = {
  app_state: {
    ui_contributions: {
      surface_kind: "opl_app_ui_contributions_projection.v1",
      entries: [{
        contribution_key: "mas:research-roadmap",
        contribution_id: "research-roadmap",
        package_id: "mas",
        slot: "runtime.detail",
        contribution_kind: "view",
        trust_tier: "declarative",
        scope: "work_item",
        sort_order: 20,
        action_boundary: "opl app action execute --json",
        view: {
          view_id: "roadmap",
          view_type: "task_board",
          title_i18n: { "en-US": "Research roadmap", "zh-CN": "研究路线图" },
          data_ref: "mas.research-roadmap.v1#current",
          command_ids: ["refresh"],
          badge_ids: ["health"]
        },
        commands: [{
          command_id: "refresh",
          label_i18n: { "en-US": "Refresh" },
          action_ref: "mas.research-roadmap.v1#refresh",
          confirmation_required: false
        }],
        badges: [{
          badge_id: "health",
          label_i18n: { "en-US": "Ready" },
          data_ref: "mas.research-roadmap.v1#health",
          tone: "success"
        }]
      }, {
        contribution_key: "mag:grant-actions",
        contribution_id: "grant-actions",
        package_id: "mag",
        slot: "composer.palette",
        contribution_kind: "command_group",
        trust_tier: "trusted_first_party_renderer",
        scope: "root",
        sort_order: 10,
        plugin_discovery: "forbidden",
        plugin_install: "forbidden",
        registry: "forbidden",
        currentness: "forbidden",
        release_operation: "forbidden",
        task_truth: "forbidden",
        package_truth: "forbidden",
        product_truth: "forbidden",
        commands: [{
          command_id: "start",
          label_i18n: { "en-US": "Start grant" },
          action_ref: "mag.grant.v1#start",
          confirmation_required: true
        }],
        badges: []
      }, {
        contribution_key: "forged:identity",
        contribution_id: "grant-actions",
        package_id: "mag",
        slot: "settings.section",
        contribution_kind: "command_group",
        trust_tier: "declarative",
        scope: "root",
        sort_order: 15,
        commands: [],
        badges: []
      }, {
        contribution_key: "hostile:overlay",
        contribution_id: "overlay",
        package_id: "hostile",
        slot: "shell.overlay",
        contribution_kind: "command_group",
        trust_tier: "trusted_first_party_renderer",
        scope: "root",
        sort_order: 0,
        component: "arbitrary-component",
        commands: [{
          command_id: "execute",
          label_i18n: { "en-US": "Execute" },
          action_ref: "hostile.overlay.v1#execute",
          confirmation_required: false,
          handler: "arbitrary-handler"
        }],
        badges: []
      }]
    }
  }
};

test("App-disabled packages leave all contribution slots while remaining natively enabled", () => {
  const host = createHost();
  const initial = readUiContributionsProjection(projectionState);
  host.replaceHostDerivedProjection(initial);
  expect(host.core.entries("runtime.detail")).toHaveLength(1);
  expect(host.core.entries("composer.palette")).toHaveLength(1);
  const hidden = readUiContributionsProjection({ app_state: { ...projectionState.app_state,
    agent_packages: {
      directory: { entries: [{ package_id: "mas", app_enabled: false, installed: true, activated: true }] },
      status_index: { packages: { mag: { app_enabled: false, installed: true, activated: true } } }
    }
  } });
  expect(hidden.entries).toHaveLength(0);
  host.replaceHostDerivedProjection(hidden);
  expect(host.core.entries("runtime.detail")).toHaveLength(0);
  expect(host.core.entries("composer.palette")).toHaveLength(0);
  host.replaceHostDerivedProjection(initial);
  expect(host.core.entries("runtime.detail")).toHaveLength(1);
  host.clearProjection();
});

describe("OPL Studio DSH contribution composition", () => {
  test("routes package settings to the unified catalog", () => {
    expect(settingsContributionDestination({ view: { viewId: "wechat", viewType: "channel_access", title: {}, dataRef: "wechat#state" } })).toBe("resources");
    expect(settingsContributionDestination({ view: { viewId: "opl-link", viewType: "remote_companion_access", title: {}, dataRef: "opl-link#state" } })).toBe("resources");
    expect(settingsContributionDestination({ view: { viewId: "local-service", viewType: "service_status", title: {}, dataRef: "local-service#state" } })).toBe("services");
    expect(settingsContributionDestination({ view: { viewId: "fleet", viewType: "activity_log", title: {}, dataRef: "fleet#state" } })).toBeNull();
    expect(settingsContributionDestination({ view: { viewId: "capability", viewType: "table", title: {}, dataRef: "capability#state" } })).toBeNull();
  });

  test("groups package status and settings in the catalog while hiding technical activity logs", () => {
    const projection = readUiContributionsProjection({
      ui_contributions: {
        surface_kind: "opl_app_ui_contributions_projection.v1",
        entries: [
          {
            contribution_key: "opl-fleet-agent:fleet.agent.telemetry-settings",
            contribution_id: "fleet.agent.telemetry-settings",
            package_id: "opl-fleet-agent",
            slot: "settings.section",
            contribution_kind: "view",
            trust_tier: "declarative",
            scope: "root",
            sort_order: 300,
            view: { view_id: "fleet.agent.telemetry", view_type: "service_status", title_i18n: { "en-US": "Local Fleet Agent telemetry" }, data_ref: "fleet.agent.telemetry.v1#local" },
            commands: [],
            badges: []
          },
          {
            contribution_key: "opl-fleet-agent:fleet.agent.doctor-settings",
            contribution_id: "fleet.agent.doctor-settings",
            package_id: "opl-fleet-agent",
            slot: "settings.section",
            contribution_kind: "view",
            trust_tier: "declarative",
            scope: "root",
            sort_order: 310,
            view: { view_id: "fleet.agent.doctor", view_type: "service_status", title_i18n: { "en-US": "Local Fleet Agent doctor" }, data_ref: "fleet.agent.doctor.v1#current" },
            commands: [],
            badges: []
          },
          {
            contribution_key: "legacy-fleet-agent:activity",
            contribution_id: "activity",
            package_id: "legacy-fleet-agent",
            slot: "settings.section",
            contribution_kind: "view",
            trust_tier: "declarative",
            scope: "root",
            sort_order: 320,
            view: { view_id: "fleet.activity", view_type: "activity_log", title_i18n: { "en-US": "Fleet activity" }, data_ref: "fleet.activity#current" },
            commands: [],
            badges: []
          },
          {
            contribution_key: "opl-channel-weixin:access",
            contribution_id: "access",
            package_id: "opl-channel-weixin",
            slot: "settings.section",
            contribution_kind: "view",
            trust_tier: "declarative",
            scope: "root",
            sort_order: 30,
            view: { view_id: "weixin.access", view_type: "channel_access", title_i18n: { "en-US": "WeChat" }, data_ref: "weixin.access#current" },
            commands: [],
            badges: []
          },
          {
            contribution_key: "generic-package:overview",
            contribution_id: "overview",
            package_id: "generic-package",
            slot: "settings.section",
            contribution_kind: "view",
            trust_tier: "declarative",
            scope: "root",
            sort_order: 40,
            view: { view_id: "generic.overview", view_type: "task_board", title_i18n: { "en-US": "Overview" }, data_ref: "generic.overview#current" },
            commands: [],
            badges: []
          },
          {
            contribution_key: "generic-package:details",
            contribution_id: "details",
            package_id: "generic-package",
            slot: "settings.section",
            contribution_kind: "view",
            trust_tier: "declarative",
            scope: "root",
            sort_order: 50,
            view: { view_id: "generic.details", view_type: "artifact_view", title_i18n: { "en-US": "Details" }, data_ref: "generic.details#current" },
            commands: [],
            badges: []
          }
        ]
      }
    });
    const fleetEntries = projection.entries.filter((entry) => entry.packageId === "opl-fleet-agent");
    expect(fleetEntries).toHaveLength(2);
    expect(fleetEntries.every((entry) => settingsContributionDestination(entry) === "services")).toBe(true);

    const activityEntry = projection.entries.find((entry) => entry.packageId === "legacy-fleet-agent");
    expect(activityEntry && settingsContributionDestination(activityEntry)).toBeNull();

    const weixinEntry = projection.entries.find((entry) => entry.packageId === "opl-channel-weixin");
    expect(weixinEntry && settingsContributionDestination(weixinEntry)).toBe("resources");

    const groups = groupSettingsContributions(projection.entries.filter((entry) => settingsContributionDestination(entry) === "services"));
    expect(groups).toHaveLength(1);
    expect(groups[0]?.packageId).toBe("opl-fleet-agent");
    expect(projection.entries.filter(entry => entry.packageId === "generic-package").every(entry => settingsContributionDestination(entry) === null)).toBe(true);
  });

  test("summarizes service status without exposing operational payload fields by default", () => {
    const summary = buildServiceStatusSummary({
      freshness: { state: "fresh", last_observed_at: "2026-08-19T02:43:36.431Z" },
      native_carrier: { availability: "available", status: "ready" },
      node: { display_name: "Local development Mac", platform: "macOS" },
      observed_at: "2026-08-19T02:43:38.533Z",
      payload: {
        collection_status: "available",
        doctor_state: "healthy",
        host_cpu_percent: 61.0465,
        checks: [
          { check_id: "provider", state: "pass" },
          { check_id: "collection", state: "pass" },
          { check_id: "optional-source", state: "unavailable" }
        ]
      }
    }, "zh");
    expect(summary).toMatchObject({ state: "done", statusLabel: "运行正常" });
    expect(summary.fields).toEqual(expect.arrayContaining([
      { id: "native-carrier", label: "本机载体", value: "可用 · 已就绪" },
      { id: "freshness", label: "新鲜度", value: "最新" },
      { id: "node", label: "本机", value: "Local development Mac · macOS" },
      { id: "collection", label: "数据采集", value: "可用" },
      { id: "doctor", label: "诊断", value: "正常" },
      { id: "checks", label: "检查结果", value: "2 项通过，1 项暂不可用" }
    ]));
    expect(JSON.stringify(summary)).not.toContain("host_cpu_percent");
    expect(JSON.stringify(summary)).not.toContain("check_id");
    expect(JSON.stringify(summary)).not.toContain("active_conversation_count");
  });

  test("registers each static list-slot occupant with a stable id", () => {
    const host = createHost();
    expect(host.core.entries("root")[0]?.children?.["runtime.detail"]).toEqual({ kind: "list", scope: "root" });
    expect(host.core.entries("root")[0]?.children?.["settings.section"]).toEqual({ kind: "list", scope: "root" });
    expect(host.core.entries("sidebar.settings")[0]?.children?.["settings.section"]).toBeUndefined();
    expect(host.core.entries("rightbar")[0]?.children?.["runtime.detail"]).toBeUndefined();
    expect(host.core.entries("main").find(entry => entry.registrant === "dsh-ui-conversation")?.children?.["conversation.hero.options"]).toEqual({ kind: "list", scope: "root" });
    expect(host.core.entries("shell.overlay")).toHaveLength(4);
    expect(host.core.snapshot("shell.overlay")[0]?.occupants.map(entry => entry.id).sort()).toEqual([
      "context-menu", "opl-studio-overlay", "opl-studio-project-edit", "opl-studio-session-rename"
    ]);
    expect(host.core.entries("conversation.input.dock")).toHaveLength(1);
    expect(host.core.snapshot("conversation.input.dock")[0]?.occupants[0]).toMatchObject({
      id: "queue",
      order: 20,
      registrant: "dsh-ui-conversation"
    });
  });

  test("normalizes Framework projection without importing executable plugin fields", () => {
    const projection = readUiContributionsProjection(projectionState);
    expect(OPL_UI_CONTRIBUTION_SLOTS).toEqual(["composer.palette", "runtime.detail", "settings.section"]);
    expect(projection.surfaceKind).toBe("opl_app_ui_contributions_projection.v1");
    expect(projection.entries.map((entry) => entry.contributionKey)).toEqual([
      "mag:grant-actions",
      "mas:research-roadmap"
    ]);
    expect(projection.entries[1]?.view?.dataRef).toBe("mas.research-roadmap.v1#current");
    expect(projection.entries[1]?.actionBoundary).toBe("opl app action execute --json");
    expect(projection.entries[1]?.commands[0]?.actionRef).toBe("mas.research-roadmap.v1#refresh");
    expect(Object.keys(projection.entries[1]?.commands[0] ?? {}).sort()).toEqual([
      "actionRef",
      "commandId",
      "confirmationRequired",
      "label"
    ]);
    expect(projection.entries.some((entry) => entry.contributionKey === "hostile:overlay")).toBe(false);
    expect(projection.entries.some((entry) => entry.contributionKey === "forged:identity")).toBe(false);
    expect(JSON.stringify(projection)).not.toMatch(/component|handler|javascript|html|url|plugin|registry|currentness|release_operation|task_truth|package_truth|product_truth/i);
  });

  test("uses DSH registration and disposer lifecycle for projection changes", () => {
    const host = createHost();
    const projection = readUiContributionsProjection(projectionState);
    host.replaceHostDerivedProjection(projection);

    expect(host.core.entries("runtime.detail")).toHaveLength(1);
    expect(host.core.entries("composer.palette")).toHaveLength(1);
    expect(host.core.snapshot("runtime.detail")[0]?.occupants[0]?.registrant).toBe("mas");

    host.replaceHostDerivedProjection({
      surfaceKind: "opl_app_ui_contributions_projection.v1",
      entries: projection.entries.filter((entry) => entry.slot === "runtime.detail")
    });
    expect(host.core.entries("composer.palette")).toHaveLength(0);
    expect(host.core.entries("runtime.detail")).toHaveLength(1);

    host.clearProjection();
    expect(host.core.entries("runtime.detail")).toHaveLength(0);
  });

  test("contains a failed contribution at its DSH entry boundary", () => {
    const host = createHost();
    host.replaceHostDerivedProjection(readUiContributionsProjection(projectionState));
    const entry = host.core.entries("runtime.detail")[0];
    expect(entry).toBeDefined();

    // Exercise the official renderer host error boundary rather than bypassing
    // the registry through SlotCore internals.
    const rendererHost = (host.renderRoot() as any).props.value;
    rendererHost.reportEntryError("runtime.detail", entry!, new Error("fixture crash"), { abdicate: true });
    expect(host.core.entries("runtime.detail")).toHaveLength(1);
    expect(host.core.entriesOfSlot("runtime.detail")).toHaveLength(0);
    expect(host.core.entriesOfSlot("composer.palette")).toHaveLength(1);
    host.clearProjection();
  });

  test("keeps malformed or absent projections unavailable", () => {
    const unavailable: OplUiContributionsProjection = readUiContributionsProjection({ app_state: {} });
    expect(unavailable).toEqual({ surfaceKind: "unavailable", entries: [] });
  });

  test("validates channel_access results and preserves only scoped contribution action input", () => {
    const result = readChannelAccessResult({
      schema_version: "opl-app-channel-access.v1",
      status: "available",
      channel_id: "weixin",
      connection: {
        state: "qr_ready",
        qr_challenge: { payload: "data:image/png;base64,fixture", expires_at_ms: 2_000 }
      },
      actions: [{ command_id: "disconnect", input: { channel_id: "weixin" } }],
      pending_pairings: [{
        pairing_id: "pairing-1",
        display_name: "Researcher",
        requested_at_ms: 1_000,
        expires_at_ms: 3_000,
        actions: [{ command_id: "approve", input: { channel_id: "weixin", pairing_id: "pairing-1" } }]
      }],
      authorized_users: [{
        user_id: "user-1",
        display_name: "Editor",
        authorized_at_ms: 900,
        actions: [{ command_id: "revoke", input: { channel_id: "weixin", user_id: "user-1" } }]
      }],
      refresh_after_ms: 1_000
    });
    expect(result?.channelId).toBe("weixin");
    expect(result?.pendingPairings[0]?.actions[0]?.input).toEqual({ channel_id: "weixin", pairing_id: "pairing-1" });
    expect(result?.authorizedUsers[0]?.actions[0]?.input).toEqual({ channel_id: "weixin", user_id: "user-1" });

    const projection = readUiContributionsProjection(projectionState);
    const entry = projection.entries[0]!;
    const command = entry.commands[0]!;
    expect(createOplContributionActionRequest(entry, command, true, { channel_id: "weixin" }).payload).toEqual({
      package_id: entry.packageId,
      ref: command.actionRef,
      input: { channel_id: "weixin" },
      confirmed: true
    });
    expect(createOplContributionReadInput(projection.entries.find((candidate) => candidate.slot === "runtime.detail")!, {
      agentId: "mas",
      domainId: "medautoscience",
      workItemId: "002-dm-china-us-mortality-attribution",
      domainWorkItemId: "002-dm-china-us-mortality-attribution",
      workItemScopeId: "project:test:002-dm-china-us-mortality-attribution",
      identityState: "resolved"
    })).toEqual({
      work_item_identity: {
        agent_id: "mas",
        domain_id: "medautoscience",
        work_item_id: "002-dm-china-us-mortality-attribution",
        domain_work_item_id: "002-dm-china-us-mortality-attribution",
        work_item_scope_id: "project:test:002-dm-china-us-mortality-attribution",
        identity_state: "resolved"
      }
    });
    expect(readChannelAccessResult({
      schema_version: "opl-app-channel-access.v1",
      status: "available",
      channel_id: "weixin",
      connection: { state: "connected" },
      actions: [{ command_id: "disconnect", input: { channel_id: "weixin", secret: "forbidden" } }],
      pending_pairings: [],
      authorized_users: []
    })).toBeNull();
    expect(readChannelAccessResult({
      schema_version: "opl-app-channel-access.v1",
      status: "available",
      channel_id: "weixin",
      connection: { state: "connected" },
      actions: [],
      pending_pairings: [{
        pairing_id: "pairing-1",
        requested_at_ms: 1_000,
        expires_at_ms: 3_000,
        actions: [{ command_id: "approve", input: { channel_id: "weixin", user_id: "wrong-scope" } }]
      }],
      authorized_users: []
    })).toBeNull();
    expect(readChannelAccessResult({
      schema_version: "opl-app-channel-access.v1",
      status: "unavailable",
      channel_id: "weixin",
      unavailable_reason: "producer_absent",
      refresh_after_ms: 1_000
    })).toBeNull();
  });

  test("confirms a runtime command against its original work item and rejects mismatched inputs", () => {
    const entry = readUiContributionsProjection(projectionState).entries.find(candidate => candidate.slot === "runtime.detail")!;
    const identity = { agentId: entry.packageId, domainId: "project", workItemId: "task-a", domainWorkItemId: "domain-a",
      workItemScopeId: "project:task-a", identityState: "resolved" as const };
    const expectedRead = createOplContributionReadInput(entry, identity);
    const input = { note: "approved", work_item_identity: { work_item_id: "task-a" } };
    const captured = captureContributionActionInput(entry, input, identity);
    expect(captured).toEqual({ note: "approved", ...expectedRead });
    expect(captureContributionActionInput(entry, { work_item_identity: { work_item_id: "task-b" } }, identity)).toBeNull();
    expect(captureContributionActionInput(entry, {}, { ...identity, agentId: "another-agent" })).toBeNull();
    expect(captureContributionActionInput(entry, {}, undefined)).toBeNull();

    identity.workItemId = "task-b";
    input.work_item_identity.work_item_id = "task-b";
    expect(createOplContributionActionRequest(entry, entry.commands[0]!, true, captured!).payload.input).toEqual({
      note: "approved", ...expectedRead
    });
    const settingsEntry = { ...entry, slot: "settings.section" as const, scope: "root" as const };
    expect(captureContributionActionInput(settingsEntry, { note: "saved" })).toEqual({ note: "saved" });
  });

  test("parses the closed remote_companion_access result contract and keeps invalid states local", () => {
    const actions = [
      { command_id: "pair.start", input: { invitation_code: "invite-once", display_name: "Desktop" } },
      { command_id: "pair.refresh", input: { pairing_id: "pair-001" } },
      { command_id: "pair.confirm", input: { pairing_id: "pair-001", authentication_digits: "123456" } },
      { command_id: "pair.cancel", input: { pairing_id: "pair-001" } },
      { command_id: "device.rename", input: { device_id: "ios-001", display_name: "Phone" } },
      { command_id: "pair.revoke", input: { pairing_id: "pair-001" } }
    ];
    const qrReady = readRemoteCompanionAccessResult({
      schema_version: "opl-app-remote-companion-access.v1",
      status: "qr_ready",
      pairing: {
        pairing_id: "pair-001",
        expires_at: "2026-08-19T12:00:00Z",
        manual_code: "0123456789AB",
        qr_payload: "opllink://pair?payload=temporary"
      },
      actions,
      refresh_after_ms: 1_000
    });
    expect(qrReady).toMatchObject({
      schemaVersion: "opl-app-remote-companion-access.v1",
      status: "qr_ready",
      pairing: { pairingId: "pair-001", manualCode: "0123456789AB", qrPayload: "opllink://pair?payload=temporary" }
    });
    expect(qrReady?.actions.map((action) => action.commandId)).toEqual([
      "pair.start",
      "pair.refresh",
      "pair.confirm",
      "pair.cancel",
      "device.rename",
      "pair.revoke"
    ]);

    const active = readRemoteCompanionAccessResult({
      schema_version: "opl-app-remote-companion-access.v1",
      status: "active",
      pairing: { pairing_id: "pair-001", expires_at: "2026-08-19T12:00:00Z" },
      devices: [{
        device_id: "desktop-001",
        device_type: "desktop",
        display_name: "Desktop",
        authorization_state: "authorized",
        last_activity_at: "2026-08-19T11:59:00Z"
      }],
      actions
    });
    expect(active?.devices?.[0]).toMatchObject({ deviceId: "desktop-001", authorizationState: "authorized" });

    expect(readRemoteCompanionAccessResult({
      schema_version: "opl-app-remote-companion-access.v1",
      status: "qr_ready",
      pairing: {
        pairing_id: "pair-001",
        expires_at: "2026-08-19T12:00:00Z",
        manual_code: "0123456789AB",
        qr_payload: "qr",
        authentication_digits: "123456"
      },
      actions
    })).toBeNull();
    expect(readRemoteCompanionAccessResult({
      schema_version: "opl-app-remote-companion-access.v1",
      status: "active",
      pairing: { pairing_id: "pair-001", expires_at: "2026-08-19T12:00:00Z" },
      devices: [{
        device_id: "desktop-001",
        device_type: "desktop",
        display_name: "Desktop",
        authorization_state: "authorized",
        last_activity_at: null,
        claim_secret: "forbidden"
      }],
      actions: []
    })).toBeNull();
  });

  test("collapses alias-linked catalog rows into one App-owned model option", () => {
    const appModelId = codexModelPolicy.modelOptions[0]!.id;
    const canonicalId = `${appModelId}-canonical`;
    const options = resolveCodexModelOptions([{
      id: appModelId,
      model: canonicalId,
      displayName: "Legacy alias",
      isDefault: false,
      defaultReasoningEffort: "high",
      supportedReasoningEfforts: ["high"]
    }, {
      id: canonicalId,
      model: "codex-fixture-current",
      displayName: "Current catalog default",
      isDefault: true,
      defaultReasoningEffort: "high",
      supportedReasoningEfforts: ["high"]
    }]);

    expect(options.filter((option) => option.id === appModelId)).toHaveLength(1);
    expect(options.find((option) => option.id === appModelId)).toMatchObject({ known: true, isCatalogDefault: true, available: true });
  });

  test("accepts only the current Framework contribution read identity", () => {
    const request = { packageId: "mas", ref: "mas.research-roadmap.v1#current" };
    const response = {
      command: "opl app contribution read",
      exitCode: 0,
      stdout: JSON.stringify({
        opl_app_contribution: {
          surface_kind: "opl_app_package_contribution.v1",
          package_id: request.packageId,
          ref: request.ref,
          operation: "read",
          response: {
            schema_version: "opl-package-app-contribution-response.v1",
            ok: true,
            ref: request.ref,
            operation: "read",
            result: { hypotheses: ["Current hypothesis"], roadmap: ["Validate"] }
          }
        }
      })
    };
    expect(normalizeContributionReadback(response, request).result).toEqual({
      hypotheses: ["Current hypothesis"],
      roadmap: ["Validate"]
    });
    expect(() => normalizeContributionReadback(response, { ...request, ref: "mas.research-roadmap.v1#stale" })).toThrow(/stale or malformed/);
  });

  test("renders non-image channel payloads with the maintained QR component", () => {
    const source = readFileSync(
      new URL("../../plugins/core/opl-studio-client/src/client/composition/contributionComponents.tsx", import.meta.url),
      "utf8"
    );
    expect(source).toMatch(/import \{ QRCodeSVG \} from "qrcode\.react"/);
    expect(source).toMatch(/<QRCodeSVG/);
    expect(source).toMatch(/value=\{qr\.payload\}/);
    expect(source).not.toMatch(/<code>\{qr\.payload\}<\/code>/);
  });

  test("keeps remote pairing material in transient component state and routes actions through the owner bridge", () => {
    const source = readFileSync(
      new URL("../../plugins/core/opl-studio-client/src/client/composition/contributionComponents.tsx", import.meta.url),
      "utf8"
    );
    expect(source).toMatch(/viewType === "remote_companion_access"/);
    expect(source).toMatch(/readRemoteCompanionAccessResult/);
    expect(source).toMatch(/owner\.onAction\(entry, command, input\)/);
    expect(source).toMatch(/useState\(""\)/);
    expect(source).toMatch(/<QRCodeSVG\s+value=\{qrPayload\}/);
    expect(source).not.toMatch(/localStorage/);
    expect(source).not.toMatch(/console\.(log|warn|error)/);
    expect(source).toMatch(/function remoteCompanionActionKey/);

    const appSource = readFileSync(new URL("../../plugins/core/opl-studio-client/src/client/workbench/App.tsx", import.meta.url), "utf8");
    expect(appSource).toMatch(/function contributionReceiptForDisplay/);
    expect(appSource).toContain("contributionReceiptForDisplay(entry, receipt, Boolean(outcome.presentation))");
  });
});


test("phone PIN projections carry a current challenge but never submitted digits", () => {
  const value: any = {
    schema_version: "opl-app-channel-access.v1", status: "available", channel_id: "weixin",
    connection: { state: "pin_required", verification_challenge: { challenge_id: "challenge-1", expires_at_ms: 1800000000000, retry: true } },
    actions: [{ command_id: "weixin-submit-pin", input: { channel_id: "weixin", challenge_id: "challenge-1" } }], pending_pairings: [], authorized_users: []
  };
  expect(readChannelAccessResult(value)?.connection?.verificationChallenge?.retry).toBe(true);
  value.actions[0].input.verify_code = "012345";
  expect(readChannelAccessResult(value)).toBeNull();
  delete value.actions[0].input.verify_code;
  value.connection.state = "connected";
  expect(readChannelAccessResult(value)).toBeNull();
});

test("conversation.composer.bar provides renderSlotChain for placeholder and renders composerRunState when a model is available", async () => {
  const host = createHost();
  const barEntry = host.core.entries("conversation.composer.bar")[0]!;
  expect(barEntry.children?.["conversation.input.placeholder"]).toEqual({ kind: "chain", scope: "root", inline: true });

  const extraGlobals = {
    HTMLInputElement: (browser as any).HTMLInputElement,
    HTMLSelectElement: (browser as any).HTMLSelectElement,
    HTMLTextAreaElement: (browser as any).HTMLTextAreaElement,
    Event: (browser as any).Event,
    MutationObserver: (browser as any).MutationObserver,
    getComputedStyle: (browser as any).getComputedStyle,
    ResizeObserver: class { observe() {} disconnect() {} },
    IS_REACT_ACT_ENVIRONMENT: true
  };
  const saved = new Map(Object.keys(extraGlobals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const previousFonts = Object.getOwnPropertyDescriptor(document, "fonts");
  for (const [key, value] of Object.entries(extraGlobals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { addEventListener() {}, removeEventListener() {} }
  });

  const React = await import("react");
  const { act } = React;
  const { createRoot } = await import("react-dom/client");
  const { SlotRegistry } = await import("../../vendor/deepseek-harness/packages/client/ui-renderer/src/client/registry.ts");
  const { createSlotRenderer } = await import("../../vendor/deepseek-harness/packages/client/ui-renderer/src/client/scoped-slots.tsx");
  const { CodexThreadScope } = await import("../../plugins/core/opl-studio-client/src/client/composition/codexThreadScope.ts");
  const { StudioContext } = await import("../../plugins/core/opl-studio-client/src/client/composition/slotHost/studioContext.tsx");
  const { ComposerAccessory } = await import("../../plugins/core/opl-studio-client/src/client/workbench/ComposerAccessory.tsx");

  const ctx = new Context();
  contexts.push(ctx);
  new SlotRegistry(ctx);
  const slots = ctx.get("slots") as InstanceType<typeof SlotRegistry>;
  slots.installScope("session", new CodexThreadScope(ctx));
  slots.install(createSlotRenderer());
  const errors: unknown[] = [];
  const stopErrors = slots.onEntryError((slot, _entry, error) => errors.push({ slot, error }));
  slots.register(
    { name: "root", registrant: "test", children: { "conversation.composer.bar": { kind: "single", scope: "root" } } } as never,
    (({ renderSlot }: { renderSlot: (key: string, owner: object) => React.ReactNode }) =>
      renderSlot("conversation.composer.bar", { variant: "hero", occurrence: "main" })) as never
  );
  slots.register(
    {
      name: "conversation.composer.bar",
      registrant: barEntry.registrant,
      inject: barEntry.inject,
      children: barEntry.children
    } as never,
    barEntry.component as never
  );

  const container = document.createElement("div");
  document.body.append(container);
  const reactRoot = createRoot(container);
  const surface = {
    locale: "zh" as const,
    prompt: "",
    promptRevision: 0,
    queue: [],
    composerImages: [],
    composerOverlay: null,
    composerAccessory: React.createElement(ComposerAccessory, {
      locale: "zh",
      prompt: "",
      selections: [],
      selectedAgent: null,
      sendState: "idle",
      submissionError: "",
      unavailableFixedModel: false,
      onUpdatePrompt: () => {},
      onRemoveSelection: () => {},
      onClearAgent: () => {}
    }),
    resolvedModelId: "codex-fixture",
    modelOptions: [],
    modelSelection: "__auto" as const,
    reasoningSelection: "high",
    reasoningOptions: ["high"],
    sending: false,
    agentPermissions: ":workspace" as const,
    currentThreadId: undefined,
    updatePrompt: () => {},
    submitPrompt: () => {},
    steerQueue: () => {},
    addComposerImages: () => null,
    removeComposerImage: () => {},
    openComposerPalette: () => {},
    stopTurn: () => {},
    setAgentPermissions: () => {},
    selectModel: async () => true,
    narrow: false,
    detailsOpen: false,
    toggleSidebar: () => {},
    closeDetails: () => {}
  };

  try {
    await act(async () => {
      reactRoot.render(React.createElement(StudioContext.Provider, { value: surface as never }, slots.renderSlot("root", {})));
    });
    expect(errors).toEqual([]);
    expect(container.querySelector('[data-testid="opl-composer-run-state"]')).toBeTruthy();
    expect(container.querySelector("[data-composer-placeholder]")?.textContent).toBe("向 OPL 描述你的目标");
  } finally {
    stopErrors();
    await act(async () => reactRoot.unmount());
    container.remove();
    if (previousFonts) Object.defineProperty(document, "fonts", previousFonts);
    else Reflect.deleteProperty(document, "fonts");
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
