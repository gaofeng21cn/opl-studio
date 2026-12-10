import { customModelAccessFixture } from "../../scripts/model-policy-fixture.ts";
import { expect, test } from "bun:test";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { Window } from "happy-dom";
import { deriveWorkbenchModelFromState } from "../../plugins/core/opl-studio-client/src/client/workbench/workbenchModel";
import { softwareAttentionItems, softwareCanStart } from "../../plugins/core/opl-studio-client/src/client/workbench/softwareExperience";
import { DshPluginManagerOwner } from "../../plugins/core/opl-studio-client/src/client/composition/dshPluginManagerOwner";
import { McpAppWorkspace } from "../../plugins/core/opl-mcp-apps/src/client/McpAppWorkspace";
import { KnowledgeSourcesSection } from "../../plugins/core/opl-studio-client/src/client/workbench/KnowledgeSourcesSection";
import { readKnowledgeSourcesProjection } from "../../plugins/core/opl-studio-client/src/client/workbench/knowledgeSources";
import { SoftwareSourcesPage } from "../../plugins/core/opl-studio-client/src/client/workbench/SoftwareSourcesPage";
import { readSoftwareSourcesProjection } from "../../plugins/core/opl-studio-client/src/client/workbench/softwareSources";


Object.assign(globalThis, { __OPL_CODEX_MODEL_POLICY__: {
  source: "test-fixture", defaultModel: "codex-fixture", defaultReasoningEffort: "high", visibleModels: [{ id: "codex-fixture" }], reasoningEfforts: ["high"],
  autoLabel: { zh: "自动（推荐）", en: "Auto (recommended)" }, knownModelReasoningEffortOverrides: {}, acceptUnknownCatalogDefault: true, customModelAccess: customModelAccessFixture, useHighestSupportedReasoningForUnknown: true,
} });
const { settingsDefaults } = await import("../../plugins/core/opl-studio-client/src/client/workbench/settingsModel");

function model() {
  return deriveWorkbenchModelFromState({ app_state: { agent_packages: { directory: { entries: [1, 2, 3].map(id => ({
    package_id: `example-${id}`, display_name: `Example ${id}`, catalog_scope: "software", catalog_origin: "opl", installed: true, app_enabled: true,
    presence: { callable: true }, miniapp_entry: { resource_uri: "ui://example/app", arguments: { package_id: `example-${id}`, secret: "must-not-cross" } },
    package_access: { visibility: "authorized_only", status: "expired", source_ref: "registry:private", download_allowed: false },
  })) } } } });
}

test("one source recovery covers its affected products without hiding an independent readiness issue", () => {
  const state = model();
  state.softwareSources = { status: "attention_required", entries: [{ sourceId: "private", displayName: "Private source", sourceKind: "registry", sourceRef: "registry:private", visibility: "authorized_only", status: "expired", enabled: true, credentialHandlePresent: true, availableActions: [] }] };
  const issues = softwareAttentionItems(state, "en");
  expect(issues).toHaveLength(1);
  expect(issues[0]?.products).toEqual(["Example 1", "Example 2", "Example 3"]);
  state.packageLifecycle.find(item => item.packageId === "example-2")!.readiness.callable = false;
  expect(softwareAttentionItems(state, "en").map(item => item.id)).toEqual(["source:private", "package:example-2"]);
  state.packageLifecycle.find(item => item.packageId === "example-3")!.readiness.callable = false;
  expect(softwareAttentionItems(state, "en").map(item => item.id)).toEqual(["source:private", "package:example-2", "package:example-3"]);
});

test("unknown source checks and unused resources do not become user failures", () => {
  const state = model();
  for (const item of state.packageLifecycle) { item.access = undefined; item.currentness = "update_available"; }
  state.softwareSources = { status: "unknown", entries: [{ sourceId: "unknown", displayName: "Unknown", sourceKind: "registry", sourceRef: "registry:unknown", visibility: "public", status: "unknown", enabled: true, credentialHandlePresent: true, availableActions: [] }] };
  state.applicationManagement = { sharedResources: [{ resourceId: "unused", resourceKind: "connection", label: "Unused", status: "attention", sourceRefs: [], consumerPackageIds: [], relationKind: "optional" }] };
  expect(softwareAttentionItems(state, "en")).toEqual([]);
});

test("external software attention issues surface with the same priority as OPL software", () => {
  const state = deriveWorkbenchModelFromState({ app_state: { agent_packages: { directory: { entries: [{
    package_id: "external-pkg", display_name: "External Pkg", catalog_scope: "software", catalog_origin: "external",
    installed: true, app_enabled: true, presence: { callable: false }, readiness: { callable: false, reason: "hosted_agent_source_unavailable" }
  }] } } } });
  const issues = softwareAttentionItems(state, "en");
  expect(issues.map(item => item.packageId)).toEqual(["external-pkg"]);
  expect(issues[0]?.title).toBe("External Pkg");
  expect(issues[0]?.productIds).toEqual(["external-pkg"]);
});

test("use entry survives the bridge and local use does not require download authorization", () => {
  const item = model().packageLifecycle.find(item => item.packageId === "example-1")!;
  expect(item.miniAppEntry).toEqual({ resourceUri: "ui://example/app", arguments: { package_id: "example-1" } });
  expect(softwareCanStart(item)).toBe(true);
  expect(softwareCanStart({ ...item, appEnabled: false })).toBe(false);
  expect(softwareCanStart({ ...item, readiness: { ...item.readiness, launchAllowed: false } })).toBe(false);
  expect(softwareCanStart({ ...item, readiness: { ...item.readiness, callable: false } })).toBe(false);
});

async function withDom(run: (container: HTMLElement, render: (element: any) => void) => Promise<void>) {
  const browser = new Window();
  const keys = ["window", "document", "HTMLElement", "Node", "IS_REACT_ACT_ENVIRONMENT"] as const;
  const originals = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  keys.forEach(key => Object.defineProperty(globalThis, key, { configurable: true, value: key === "IS_REACT_ACT_ENVIRONMENT" ? true : key === "window" ? browser : browser[key] }));
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container);
  try { await run(container, element => act(() => root.render(element))); }
  finally {
    // Flush React's scheduled effects before removing the DOM they still use.
    await act(async () => root.unmount());
    await browser.happyDOM.close();
    keys.forEach((key, index) => { const original = originals[index]; if (original) Object.defineProperty(globalThis, key, original); else Reflect.deleteProperty(globalThis, key); });
  }
}

test("Start using navigates without dispatching a lifecycle or business action", async () => {
  await withDom(async (container, render) => {
    const used: string[] = [], actions: unknown[] = [];
    render(createElement(DshPluginManagerOwner, { kind: "all", model: model(), settings: { ...settingsDefaults, locale: "en" }, actionBusyKey: null, onAction: action => actions.push(action), onUseSoftware: id => used.push(id) }));
    const row = container.querySelector('[data-plugin-owner-package="example-1"]')!;
    const start = [...row.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "Start using")!;
    expect(start).toBeTruthy(); act(() => start.click());
    expect(used).toEqual(["example-1"]); expect(actions).toEqual([]);
  });
});

test("product types group different delivery carriers and keep restricted software browseable", async () => {
  await withDom(async (container, render) => {
    const entries = [
      { package_id: "catalog-extension", display_name: "Catalog Extension", software_type: "extension", catalog_source: { manager: "opl_packages" } },
      { package_id: "codex-extension", display_name: "Codex Extension", software_type: "capability", catalog_origin: "external", catalog_source: { manager: "codex_plugin_manager" } },
      { package_id: "private-app", display_name: "Restricted app", description: "Published summary", software_type: "application",
        package_access: { visibility: "authorized_only", status: "signed_out", discover_allowed: false, download_allowed: false },
        selection_status: "package_install_source_unavailable" },
      { package_id: "chat-channel", display_name: "Chat Channel", software_type: "channel" },
      { package_id: "runtime-helper", display_name: "Runtime Helper", software_type: "dependency" }
    ].map(entry => ({ catalog_scope: "software", catalog_origin: "opl", installed: false, ...entry }));
    const dsh = {
      pluginId: "bundled-extension", packageName: "@example/bundled-extension", tier: "optional_product", origin: "opl", intentCategory: "extension",
      installed: true, enabled: true, active: true, version: "1.0.0",
      labelI18n: { zh: "Bundled Extension", en: "Bundled Extension" }, descriptionI18n: { zh: "", en: "" }, permissionsI18n: { zh: [], en: [] },
      activeVersion: "1.0.0", availableVersion: null, updateAvailable: false, canInstall: false, canUninstall: false, canToggle: false,
    };
    Object.assign(window, { oplStudio: { readDshPluginCatalog: async () => ({ entries: [dsh], activity: [] }) } });
    const actions: unknown[] = [], tabs: string[] = [];
    render(createElement(DshPluginManagerOwner, { kind: "all", model: deriveWorkbenchModelFromState({ app_state: { agent_packages: { directory: { entries } } } }),
      settings: { ...settingsDefaults, locale: "en" }, actionBusyKey: null, onAction: action => actions.push(action), onTabChange: tab => tabs.push(tab) }));
    await act(async () => {});
    const row = (id: string) => container.querySelector(`[data-plugin-owner-package="${id}"]`);
    for (const id of ["catalog-extension", "codex-extension", "bundled-extension"]) {
      expect(row(id)?.closest("[data-plugin-owner-group]")?.getAttribute("data-plugin-owner-group")).toBe("extension");
      expect(row(id)?.querySelector('[data-label="Type"]')?.textContent).toBe("Extension");
    }
    expect(row("chat-channel")?.closest('[data-plugin-owner-group="channel"]')).toBeTruthy();
    expect(row("runtime-helper")).toBeNull();
    const restricted = row("private-app")!;
    expect(restricted.closest('[data-plugin-owner-group="application"]')).toBeTruthy();
    expect(restricted.textContent).toContain("Published summary");
    expect(restricted.textContent).toContain("Authorization required to install");
    expect([...restricted.querySelectorAll("button")].some(button => button.textContent === "Install")).toBe(false);
    act(() => [...restricted.querySelectorAll("button")].find(button => button.textContent === "Manage sources")!.click());
    expect(tabs).toEqual(["sources"]);
    expect(actions).toEqual([]);
    act(() => container.querySelector<HTMLButtonElement>("#opl-catalog-scope-components")!.click());
    expect(row("runtime-helper")?.closest('[data-plugin-owner-group="runtime-components"]')).toBeTruthy();
    expect(row("private-app")).toBeNull();
  });
});

test("software sources refresh the catalog without running Homebrew or an access check", async () => {
  const cache = { cached: true, stale: true, fetched_at: "2026-11-24T00:00:00Z", etag: "internal-value" };
  const projection = readSoftwareSourcesProjection({
    surface_kind: "opl_software_sources_projection.v1", status: "available", entries: [
      { source_id: "public-registry:opl", display_name: "OPL Catalog", source_kind: "registry", provider_id: "opl_catalog", visibility: "public", status: "public",
        catalog_cache: cache, verified_at: "2026-11-25T00:00:00Z", available_actions: [
          { action_id: "source_check" }, { action_id: "source_refresh", payload_fields: ["source_id"] }, { action_id: "source_list" }
        ] }
    ]
  });
  expect(projection?.entries[0]?.catalogCache).toEqual({ cached: true, stale: true, fetchedAt: cache.fetched_at });
  await withDom(async (container, render) => {
    const requests: unknown[] = [];
    render(createElement(SoftwareSourcesPage, { projection, locale: "en", actionBusyKey: null, onAction: request => requests.push(request), onRefresh() {} }));
    const row = container.querySelector('[data-source-id="public-registry:opl"]')!;
    expect(row.textContent).toContain("Using the last synchronized catalog");
    expect(row.textContent).toContain("Last synchronized");
    const buttons = [...row.querySelectorAll("button")];
    expect(buttons.map(button => button.textContent)).toEqual(["Refresh catalog"]);
    act(() => buttons[0]!.click());
    expect(requests).toEqual([{ key: "source:public-registry:opl:source_refresh", actionId: "source_refresh", label: "Refresh catalog",
      payload: { source_id: "public-registry:opl" }, confirmationRequired: false, dryRunSupported: false }]);
  });
});

test("OPL Cloud entitlement source groups under primary OPL sources without GitHub credential chrome", async () => {
  const projection = readSoftwareSourcesProjection({
    surface_kind: "opl_software_sources_projection.v1",
    status: "attention_required",
    entries: [
      { source_id: "public-registry:opl", display_name: "OPL Catalog", source_kind: "registry", provider_id: "opl_catalog", visibility: "public", status: "ready" },
      { source_id: "opl-cloud:default", display_name: "OPL Cloud Access", catalog_origin: "opl", source_kind: "registry", source_ref: "https://medopl.com", visibility: "authorized_only", provider_id: "opl_cloud", status: "authorized", enabled: true, account_login: "member@example.com", entry_count: 1,
        available_actions: [{ action_id: "source_check", payload_fields: ["source_id"], status: "available" }] },
      { source_id: "github-packages:gaofeng21cn", display_name: "GitHub Packages", catalog_origin: "external", source_kind: "registry", source_ref: "ghcr.io/gaofeng21cn/one-person-lab-packages", visibility: "authorized_only", provider_id: "github_packages", status: "signed_out", enabled: true,
        available_actions: [{ action_id: "source_configure", payload_fields: ["source_id", "provider_id", "credential_handle"], default_payload: { provider_id: "github_packages", credential_handle: "provider:github_packages:gh-cli" }, status: "available" }] }
    ]
  });
  await withDom(async (container, render) => {
    const requests: unknown[] = [];
    render(createElement(SoftwareSourcesPage, { projection, locale: "en", actionBusyKey: null, onAction: request => requests.push(request), onRefresh() {} }));
    const oplGroup = container.querySelector('section[data-source-group="opl"]')!;
    const devGroup = container.querySelector('section[data-source-group="external"]')!;
    expect(oplGroup).toBeTruthy();
    expect(devGroup).toBeTruthy();
    expect(oplGroup.querySelector('#opl-source-group-opl')?.textContent).toBe("OPL software sources");
    expect(devGroup.querySelector('#opl-source-group-external')?.textContent).toBe("Developer sources (GitHub Packages)");
    const cloudRow = oplGroup.querySelector('[data-source-id="opl-cloud:default"]')!;
    expect(cloudRow).toBeTruthy();
    expect(cloudRow.textContent).toContain("OPL Account");
    expect(cloudRow.textContent).toContain("OPL account authorized");
    expect(cloudRow.textContent).toContain("member@example.com");
    expect(cloudRow.textContent).not.toContain("Other connection methods");
    expect(cloudRow.textContent).not.toContain("Connect GitHub account");
    expect(devGroup.querySelector('[data-source-id="github-packages:gaofeng21cn"]')).toBeTruthy();
    const checkButton = [...cloudRow.querySelectorAll("button")].find(button => button.textContent?.includes("Check access"))!;
    expect(checkButton).toBeTruthy();
    act(() => checkButton.click());
    expect(requests).toEqual([{ key: "source:opl-cloud:default:source_check", actionId: "source_check", label: "Check access",
      payload: { source_id: "opl-cloud:default" }, confirmationRequired: false, dryRunSupported: false }]);
  });
});

test("native folder selection and owner scope defaults complete a first connection without typing IDs", async () => {
  await withDom(async (container, render) => {
    const actions: any[] = [];
    const projection = readKnowledgeSourcesProjection({ surface_kind: "opl_knowledge_sources_projection.v1", status: "not_configured",
      contexts: [{ context_id: "profile", label: "Personal", selected: true, revision: "r1", available_scope_ids: [], scope_options: [{ id: "personal", label: "Personal knowledge" }], default_scope_ids: ["personal"] }],
      available_consumers: [{ domain_id: "example", package_id: "example-1", label: "Example 1" }],
      available_actions: [{ action_id: "knowledge_source_connect", confirmation_required: true }] })!;
    render(createElement(KnowledgeSourcesSection, { projection, locale: "en", actionBusyKey: null, selectedPackageId: "example-1", onAction: action => actions.push(action), onRefresh() {}, onPickDirectory: async () => "/test/Notes" }));
    const button = (text: string) => [...container.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === text)!;
    act(() => button("Connect library").click());
    act(() => button("Choose folder").click()); await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    act(() => container.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
    expect(actions).toHaveLength(1);
    expect(actions[0].payload).toMatchObject({ context_id: "profile", expected_revision: "r1", vault_path: "/test/Notes", scope_ids: ["personal"], consumer_domain_ids: ["example"], write_domain_ids: [] });
    expect(actions[0].confirmationRequired).toBe(true);
  });
});


test("software selection reaches the requested MiniApp and refresh preserves a later user selection", async () => {
  await withDom(async (container, render) => {
    const opened: any[] = [];
    const apps = ["first", "requested"].map(id => ({ miniAppId: id, server: "fixture", tool: "open", title: id,
      description: "", resourceUri: `ui://fixture/${id}`, readOnly: true, readiness: "input_required" as const,
      inputSchema: { properties: { package_id: { type: "string" }, revision: { type: "string" } }, required: ["revision"] } }));
    const entry = { resourceUri: `ui://fixture/requested`, arguments: { package_id: "software", unknown: "omit" } };
    const props = { bridge: { listMcpApps: async () => ({ apps }), openMcpApp: async (request: any) => { opened.push(request); throw new Error("fixture"); }, closeMcpApp: async () => {}, callMcpAppTool: async () => ({}), readMcpAppResource: async () => ({}) },
      threadId: "thread", locale: "en" as const, preferredEntry: entry, onContext() {}, onMessage() {} };
    render(createElement(McpAppWorkspace, props as any)); await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    expect(container.querySelector<HTMLSelectElement>("select")?.value).toBe("requested");
    expect(container.querySelector<HTMLInputElement>("input")?.value).toBe("software");
    expect(opened).toEqual([]);
    act(() => {
      const picker = container.querySelector<HTMLSelectElement>('select[aria-label="Current app"]')!;
      picker.value = "first";
      picker.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    render(createElement(McpAppWorkspace, { ...props, revision: 1 } as any)); await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    expect(container.querySelector<HTMLSelectElement>("select")?.value).toBe("first");
  });
});

test("ready software opens its declared read-only launcher once and reports failure in the work surface", async () => {
  await withDom(async (container, render) => {
    const opened: any[] = [];
    const app = { miniAppId: "requested", server: "fixture", tool: "open", title: "Requested", description: "", resourceUri: "ui://fixture/requested", readOnly: true, readiness: "ready", inputSchema: { properties: { package_id: { type: "string" } } } };
    render(createElement(McpAppWorkspace, { bridge: { listMcpApps: async () => ({ apps: [app] }), openMcpApp: async (request: any) => { opened.push(request); throw new Error("launcher unavailable"); }, closeMcpApp: async () => {} },
      threadId: "thread", locale: "en", preferredEntry: { resourceUri: app.resourceUri, arguments: { package_id: "software" } }, onContext() {}, onMessage() {} } as any));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    expect(opened).toEqual([{ threadId: "thread", server: "fixture", tool: "open", miniAppId: "requested", arguments: { package_id: "software" } }]);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("could not open");
    expect(container.textContent).toContain("launcher unavailable");
  });
});

test('an active Package task replaces repeat installation controls with its current stage', async () => {
  await withDom(async (container, render) => {
    const state = model();
    const item = state.packageLifecycle.find(item => item.packageId === 'example-1')!;
    item.access = undefined;
    item.installed = false;
    const actions: unknown[] = [];
    render(createElement(DshPluginManagerOwner, { kind: 'all', model: state, settings: { ...settingsDefaults, locale: 'zh' }, actionBusyKey: null, onAction: action => actions.push(action),
      packageOperations: [{ operation_id: 'active', package_id: item.packageId, action_id: 'agent_package_install', status: 'running', stage: 'downloading', can_cancel: true }] }));
    const row = container.querySelector('[data-plugin-owner-package="example-1"]')!;
    expect(row.textContent).toContain('正在下载');
    const pending = [...row.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '进行中');
    expect(pending?.disabled).toBe(true);
    pending?.click();
    expect(actions).toEqual([]);
  });
});

test('background Package tasks are discovered outside Software Center and completion requests fresh state', async () => {
  const { usePackageOperations } = await import('../../plugins/core/opl-studio-client/src/client/workbench/usePackageOperations');
  await withDom(async (_container, render) => {
    let reads = 0, completed = 0;
    const bridge = { executeAction: async (request: any) => {
      expect(request).toEqual({ actionId: 'package_operation_status', payload: {}, dryRun: true });
      reads++;
      return { stdoutJson: { app_action_execution: { result: { operations: [{ operation_id: 'restored', package_id: 'example-1', action_id: 'agent_package_install', status: reads === 1 ? 'running' : 'completed', stage: reads === 1 ? 'checking' : 'completed', can_cancel: false }] } } } };
    } };
    function Probe() { usePackageOperations(bridge as any, () => { completed++; }, false); return null; }
    render(createElement(Probe));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(completed).toBe(1);
  });
});

test("Liquid Glass catalog cards project size, date, sort modes, local CLI host install, and actionable error recovery", async () => {
  const { humanizeSoftwareActionError } = await import("../../plugins/core/opl-studio-client/src/client/workbench/useSettingsActions");
  const { formatDshCatalogError } = await import("../../plugins/core/opl-studio-client/src/client/composition/dshPluginManagerOwner");
  const { DSH_PLUGIN_DESCRIPTORS } = await import("../../packages/host-kit/dsh-plugin-catalog.mjs");

  expect(DSH_PLUGIN_DESCRIPTORS.some((entry: { pluginId: string }) => entry.pluginId === "opl-media-preview")).toBe(true);
  expect(DSH_PLUGIN_DESCRIPTORS.length).toBe(17);
  expect(humanizeSoftwareActionError("Error invoking remote method 'opl:invoke': Error: PACK_LOCK_MISMATCH", "zh")).toContain("完整性校验");
  expect(humanizeSoftwareActionError("gateway_session_expired", "zh")).toContain("重新登录 OPL 账号");
  expect(humanizeSoftwareActionError("package_not_entitled", "zh")).toContain("安装授权");
  expect(humanizeSoftwareActionError("ENOSPC: No space left on device", "zh")).toContain("磁盘可用空间不足");
  expect(formatDshCatalogError("invalid_package_name", true)).toContain("包名格式无效");

  await withDom(async (container, render) => {
    const openedSettings: string[] = [];
    const actions: Array<{ actionId: string; payload: Record<string, unknown> }> = [];
    const state = deriveWorkbenchModelFromState({
      app_state: {
        actions: [{ action_id: "agent_package_install", label: "Install package", dry_run_supported: true, confirmation_required: true }],
        agent_packages: {
          directory: {
            entries: [
              {
                package_id: "alpha-agent",
                display_name: "Alpha Agent",
                catalog_scope: "software",
                catalog_origin: "opl",
                software_type: "agent",
                installed: false,
                selected_version: "0.4.0",
                download_bytes: 65536,
                unpacked_bytes: 196608,
                published_at: "2026-12-06T08:00:00Z",
                installability: { installable: true },
                available_actions: [{
                  action_id: "agent_package_install",
                  action_ref: "app_state.actions#agent_package_install",
                  semantic: "install",
                  status: "available",
                  payload: { package_id: "alpha-agent" },
                  required_payload_fields: ["package_id"]
                }]
              },
              {
                package_id: "zeta-installed",
                display_name: "Zeta Agent",
                catalog_scope: "software",
                catalog_origin: "opl",
                software_type: "agent",
                installed: true,
                installed_version: "1.2.0",
                selected_version: "1.2.0",
                download_bytes: 1572864,
                published_at: "2026-12-07T08:00:00Z"
              },
              {
                package_id: "cli-extension",
                display_name: "CLI Extension",
                catalog_scope: "software",
                catalog_origin: "opl",
                software_type: "extension",
                installed: false,
                selected_version: "0.9.0",
                installability: { installable: true },
                local_installations: [{
                  installation_id: "uv_tool:cli-extension",
                  kind: "uv_tool",
                  version: "0.8.5",
                  mode: "installed",
                  manager: "uv",
                  management_scope: "owner_only",
                  location_ref: "/Users/example/.local/bin/cli-extension",
                  evidence_ref: "uv_tool_receipt",
                  entrypoint_verified: true
                }],
                available_actions: [{
                  action_id: "agent_package_install",
                  action_ref: "app_state.actions#agent_package_install",
                  semantic: "install",
                  status: "available",
                  payload: { package_id: "cli-extension" },
                  required_payload_fields: ["package_id"]
                }]
              },
              {
                package_id: "entitled-suite",
                display_name: "Entitled Suite",
                catalog_scope: "software",
                catalog_origin: "opl",
                software_type: "application",
                installed: false,
                package_access: { visibility: "authorized_only", provider_id: "opl_cloud", status: "signed_out", download_allowed: false }
              }
            ]
          }
        }
      }
    });

    Object.assign(window, {
      oplStudio: {
        readDshPluginCatalog: async () => { throw new Error("ETIMEDOUT registry"); }
      }
    });

    render(createElement(DshPluginManagerOwner, {
      kind: "all",
      model: state,
      settings: { ...settingsDefaults, locale: "zh" },
      actionBusyKey: null,
      onAction: action => actions.push({ actionId: action.actionId, payload: action.payload }),
      onOpenSettings: destination => openedSettings.push(destination),
      onTabChange() {}
    }));
    await act(async () => {});

    // Main-list DSH catalog failure renders humanized dismissible banner
    const errorBanner = container.querySelector('[data-testid="opl-dsh-catalog-error"]')!;
    expect(errorBanner).toBeTruthy();
    expect(errorBanner.textContent).toContain("连接扩展软件源超时");

    // Uninstalled package omits empty "当前版本 —" and displays size & date pills
    const alphaRow = container.querySelector('[data-plugin-owner-package="alpha-agent"]')!;
    expect(alphaRow.querySelector('[data-label="当前版本"]')).toBeNull();
    expect(alphaRow.querySelector('[data-label="可用版本"]')?.textContent).toBe("0.4.0");
    expect(alphaRow.querySelector('[data-label="大小"]')?.textContent).toBe("64 KB");
    expect(alphaRow.querySelector('[data-label="更新"]')?.textContent).toBe("2026-12-06");

    // Up-to-date installed package omits duplicate available version
    const zetaRow = container.querySelector('[data-plugin-owner-package="zeta-installed"]')!;
    expect(zetaRow.querySelector('[data-label="当前版本"]')?.textContent).toBe("1.2.0");
    expect(zetaRow.querySelector('[data-label="可用版本"]')).toBeNull();
    expect(zetaRow.querySelector('[data-label="大小"]')?.textContent).toBe("1.5 MB");

    // Category count heading and recommended sort order (installed Zeta before uninstalled Alpha, then switch to Name A-Z)
    const agentGroup = container.querySelector('[data-plugin-owner-group="agent"]')!;
    expect(agentGroup.querySelector("h3")?.textContent).toBe("智能体 · 2");
    const orderedIds = () => [...agentGroup.querySelectorAll("[data-plugin-owner-package]")].map(el => el.getAttribute("data-plugin-owner-package"));
    expect(orderedIds()).toEqual(["zeta-installed", "alpha-agent"]);
    act(() => {
      const sortSelect = container.querySelector<HTMLSelectElement>('[data-testid="opl-catalog-sort"]')!;
      sortSelect.value = "name";
      sortSelect.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    expect(orderedIds()).toEqual(["alpha-agent", "zeta-installed"]);

    // Standalone uv_tool CLI presence shows "本机 uv" pill without blocking OPL host installation
    const cliRow = container.querySelector('[data-plugin-owner-package="cli-extension"]')!;
    expect(cliRow.textContent).toContain("本机 uv");
    const cliInstallBtn = [...cliRow.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "安装")!;
    expect(cliInstallBtn).toBeTruthy();
    act(() => cliInstallBtn.click());
    expect(actions).toEqual([{ actionId: "agent_package_install", payload: { package_id: "cli-extension" } }]);

    // Restricted OPL package offers 1-click "登录 OPL 账号" button
    const entitledRow = container.querySelector('[data-plugin-owner-package="entitled-suite"]')!;
    const signInBtn = [...entitledRow.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "登录 OPL 账号")!;
    expect(signInBtn).toBeTruthy();
    act(() => signInBtn.click());
    expect(openedSettings).toEqual(["account"]);
  });
});

test("ApplicationManagementPage mounts full built-in DSH plugin catalog (including libreoffice-kit) without slot errors across zh and en", async () => {
  const { buildDshPluginCatalog, DSH_PLUGIN_DESCRIPTORS } = await import("../../packages/host-kit/dsh-plugin-catalog.mjs");
  const { ApplicationManagementPage } = await import("../../plugins/core/opl-studio-client/src/client/workbench/ApplicationManagementPage");

  for (const descriptor of DSH_PLUGIN_DESCRIPTORS) {
    expect(typeof descriptor.labelI18n?.zh).toBe("string");
    expect(descriptor.labelI18n.zh.length).toBeGreaterThan(0);
    expect(typeof descriptor.labelI18n?.en).toBe("string");
    expect(descriptor.labelI18n.en.length).toBeGreaterThan(0);
    expect(typeof descriptor.descriptionI18n?.zh).toBe("string");
    expect(typeof descriptor.descriptionI18n?.en).toBe("string");
    expect(Array.isArray(descriptor.permissionsI18n?.zh)).toBe(true);
    expect(descriptor.permissionsI18n.zh.length).toBeGreaterThan(0);
    expect(Array.isArray(descriptor.permissionsI18n?.en)).toBe(true);
    expect(descriptor.permissionsI18n.en.length).toBeGreaterThan(0);
  }

  const liveCatalog = buildDshPluginCatalog({ nativeWeixin: true });
  const libreOfficeEntry = liveCatalog.entries.find((entry: { pluginId: string }) => entry.pluginId === "libreoffice-kit");
  expect(libreOfficeEntry).toBeTruthy();
  expect(libreOfficeEntry.sourceLabel).toBe("npm · @deepseek-ai/libreoffice-kit");
  expect(libreOfficeEntry.permissionsI18n.zh.length).toBeGreaterThan(0);
  expect(libreOfficeEntry.permissionsI18n.en.length).toBeGreaterThan(0);

  for (const locale of ["zh", "en"] as const) {
    await withDom(async (container, render) => {
      Object.assign(window, {
        oplStudio: {
          readDshPluginCatalog: async () => liveCatalog,
          manageDshPlugin: async () => liveCatalog
        }
      });
      const state = model();
      render(createElement(ApplicationManagementPage, {
        model: state,
        stateStatus: "ready",
        settings: { ...settingsDefaults, locale },
        managedUpdate: null,
        actionViewModel: { actionsById: new Map(), groups: [] } as any,
        nativeAppUpdate: null,
        actionBusyKey: null,
        onAction() {},
        onRefresh() {}
      }));
      await act(async () => {});

      const rootEl = container.querySelector('[data-testid="opl-app-management"]');
      expect(rootEl).toBeTruthy();
      const loRow = container.querySelector('[data-plugin-owner-package="libreoffice-kit"]')!;
      expect(loRow).toBeTruthy();
      expect(loRow.textContent).toContain(locale === "zh" ? "Office 高保真预览引擎" : "Office Document Preview Engine");

      // Open install confirm modal for libreoffice-kit to verify modal permissions rendering
      const installBtn = [...loRow.querySelectorAll<HTMLButtonElement>("button")].find(
        b => b.textContent === (locale === "zh" ? "安装" : "Install")
      )!;
      expect(installBtn).toBeTruthy();
      act(() => installBtn.click());
      const confirmModal = document.querySelector('[data-testid="opl-dsh-confirm-modal"]');
      expect(confirmModal).toBeTruthy();
      expect(confirmModal?.textContent).toContain("@deepseek-ai/libreoffice-kit");
    });
  }
});

test("Catalog-only asset packages distinguish incremental offline packs on both component rows and consumer software details", async () => {
  await withDom(async (container, render) => {
    const actions: Array<{ actionId: string; payload: Record<string, unknown> }> = [];
    const buildModel = (packInstalled: boolean) => deriveWorkbenchModelFromState({
      app_state: {
        actions: [
          { action_id: "package_supplemental_install", label: "Install offline pack", dry_run_supported: true, confirmation_required: true },
          { action_id: "package_supplemental_uninstall", label: "Remove offline pack", dry_run_supported: true, confirmation_required: true }
        ],
        agent_packages: {
          directory: {
            entries: [
              {
                package_id: "studio-director",
                display_name: "Studio Director",
                catalog_scope: "software",
                catalog_origin: "opl",
                software_type: "agent",
                installed: true,
                app_enabled: true,
                installed_version: "0.3.33",
                presence: { present: true, callable: true },
                readiness: { status: "installed", launch_allowed: true, operational_ready: true },
                dependency_readiness: {
                  status: "ready",
                  missing_package_ids: [],
                  checks: [{ package_id: "studio-assets", required: true, present: true, callable: true, status: "ready", reasons: [] }]
                }
              },
              {
                package_id: "studio-assets",
                display_name: "Studio Assets",
                catalog_scope: "dependency",
                catalog_origin: "opl",
                software_type: "dependency",
                installed: true,
                app_enabled: true,
                installed_version: "0.3.0",
                unpacked_bytes: 10_485_760,
                required_by_package_ids: ["studio-director"],
                presence: { present: true, callable: true },
                supplemental_profiles: [{
                  profile_id: "papercut-studio",
                  label_i18n: { "zh-CN": "立体剪纸与音效离线加速包", "en-US": "Papercut & Audio Offline Pack" },
                  summary_i18n: { "zh-CN": "预置活跃立体剪纸无损原件与公共音效，免除联网等待。", "en-US": "Preload active papercut cutouts and shared audio." },
                  approximate_download_bytes: 144_365_247,
                  approximate_unpacked_bytes: 151_010_000,
                  handler_available: true,
                  installed: packInstalled,
                  status: packInstalled ? "installed" : "not_installed",
                  ...(packInstalled ? { installed_bytes: 144_365_247, file_count: 186 } : {}),
                  can_install: !packInstalled,
                  can_uninstall: packInstalled
                }],
                ...(packInstalled ? { supplemental_installed_bytes: 144_365_247 } : {}),
                available_actions: [
                  packInstalled
                    ? {
                        action_id: "package_supplemental_uninstall",
                        action_ref: "app_state.actions#package_supplemental_uninstall",
                        semantic: "uninstall_supplemental",
                        status: "available",
                        payload: { package_id: "studio-assets", profile_id: "papercut-studio" },
                        required_payload_fields: ["package_id", "profile_id"],
                        confirmation_required: true
                      }
                    : {
                        action_id: "package_supplemental_install",
                        action_ref: "app_state.actions#package_supplemental_install",
                        semantic: "install_supplemental",
                        status: "available",
                        payload: { package_id: "studio-assets", profile_id: "papercut-studio" },
                        required_payload_fields: ["package_id", "profile_id"],
                        confirmation_required: true
                      }
                ]
              }
            ]
          }
        }
      }
    });

    Object.assign(window, { oplStudio: { readDshPluginCatalog: async () => ({ entries: [], activity: [] }) } });

    // Phase 1: Catalog-only installed -> consumer row shows "可加装离线加速包", component row shows "已装目录包 · 可加装离线包"
    render(createElement(DshPluginManagerOwner, {
      kind: "all",
      model: buildModel(false),
      settings: { ...settingsDefaults, locale: "zh" },
      actionBusyKey: null,
      onAction: action => actions.push({ actionId: action.actionId, payload: action.payload })
    }));
    await act(async () => {});

    const directorRow = container.querySelector('[data-plugin-owner-package="studio-director"]')!;
    expect(directorRow).toBeTruthy();
    expect(directorRow.textContent).toContain("可加装离线加速包");

    // Open consumer agent detail drawer -> linked supplemental pack card dispatches install for studio-assets
    const detailsBtn = [...directorRow.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "查看详情")!;
    act(() => detailsBtn.click());
    const supSection = container.querySelector('[data-testid="opl-package-supplemental-packs"]')!;
    expect(supSection).toBeTruthy();
    expect(supSection.textContent).toContain("立体剪纸与音效离线加速包");
    expect(supSection.textContent).toContain("未加装 · 按需单件抓取");
    const installFromConsumerBtn = [...supSection.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.includes("下载离线加速包"))!;
    expect(installFromConsumerBtn).toBeTruthy();
    act(() => installFromConsumerBtn.click());
    expect(actions).toEqual([{ actionId: "package_supplemental_install", payload: { package_id: "studio-assets", profile_id: "papercut-studio" } }]);

    // Return to list and switch to "运行组件" scope -> component row itself shows distinct status & direct download button
    const backBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      b => b.textContent === "软件目录" || b.textContent?.includes("返回软件目录") || b.getAttribute("aria-label")?.includes("返回软件目录")
    )!;
    act(() => backBtn.click());
    act(() => container.querySelector<HTMLButtonElement>("#opl-catalog-scope-components")!.click());
    const assetsRow = container.querySelector('[data-plugin-owner-package="studio-assets"]')!;
    expect(assetsRow).toBeTruthy();
    expect(assetsRow.textContent).toContain("已装目录包 · 可加装离线包");
    const rowInstallBtn = [...assetsRow.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.includes("下载离线加速包"))!;
    expect(rowInstallBtn).toBeTruthy();

    // Phase 2: Offline pack installed -> status flips to "已安装 · 含离线加速包" and detail offers "仅卸载离线包（保留目录包）"
    actions.length = 0;
    render(createElement(DshPluginManagerOwner, {
      kind: "all",
      model: buildModel(true),
      settings: { ...settingsDefaults, locale: "zh" },
      actionBusyKey: null,
      onAction: action => actions.push({ actionId: action.actionId, payload: action.payload })
    }));
    await act(async () => {});

    const readyAssetsRow = container.querySelector('[data-plugin-owner-package="studio-assets"]')!;
    expect(readyAssetsRow.textContent).toContain("已安装 · 含离线加速包");
    const openAssetsDetailBtn = [...readyAssetsRow.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "查看详情")!;
    act(() => openAssetsDetailBtn.click());
    const readySupSection = container.querySelector('[data-testid="opl-package-supplemental-packs"]')!;
    expect(readySupSection.textContent).toContain("已加装 · 本机直读");
    const removePackBtn = [...readySupSection.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "仅卸载离线包（保留目录包）")!;
    expect(removePackBtn).toBeTruthy();
    act(() => removePackBtn.click());
    expect(actions).toEqual([{ actionId: "package_supplemental_uninstall", payload: { package_id: "studio-assets", profile_id: "papercut-studio" } }]);
  });
});

test("Recommended application sort ranks core one-person-lab applications above personal utilities and signed-out restricted entries", async () => {
  await withDom(async (container, render) => {
    const buildAppModel = (entitledSignedIn: boolean) => deriveWorkbenchModelFromState({
      app_state: {
        actions: [{ action_id: "agent_package_install", label: "Install package", dry_run_supported: true, confirmation_required: true }],
        agent_packages: {
          directory: {
            entries: [
              {
                package_id: "travel-passport",
                display_name: "Journey Atlas",
                publisher: "gaofeng21cn",
                catalog_scope: "software",
                catalog_origin: "opl",
                software_type: "application",
                installed: false,
                published_at: "2026-12-10T09:00:00Z",
                installability: { installable: true }
              },
              {
                package_id: "rednote-steward",
                display_name: "RedNote Steward",
                publisher: "gaofeng21cn",
                catalog_scope: "software",
                catalog_origin: "opl",
                software_type: "application",
                installed: false,
                installability: { installable: true }
              },
              {
                package_id: "iphone-steward",
                display_name: "iPhone Steward",
                publisher: "gaofeng21cn",
                catalog_scope: "software",
                catalog_origin: "opl",
                software_type: "application",
                installed: false,
                package_access: {
                  visibility: "authorized_only",
                  provider_id: "opl_cloud",
                  status: entitledSignedIn ? "authorized" : "signed_out",
                  download_allowed: entitledSignedIn
                },
                installability: {
                  installable: entitledSignedIn,
                  ...(entitledSignedIn ? {} : { reason: "authorization_required" })
                }
              },
              {
                package_id: "opl-persona",
                display_name: "OPL Persona",
                publisher: "one-person-lab",
                catalog_scope: "software",
                catalog_origin: "opl",
                software_type: "application",
                installed: false,
                installability: { installable: true }
              },
              {
                package_id: "kvm-bridge",
                display_name: "KVM Bridge",
                publisher: "one-person-lab",
                catalog_scope: "software",
                catalog_origin: "opl",
                software_type: "application",
                installed: false,
                published_at: "2026-12-06T01:50:42Z",
                installability: { installable: true }
              }
            ]
          }
        }
      }
    });

    Object.assign(window, { oplStudio: { readDshPluginCatalog: async () => ({ entries: [], activity: [] }) } });

    render(createElement(DshPluginManagerOwner, {
      kind: "all",
      model: buildAppModel(false),
      settings: { ...settingsDefaults, locale: "en" },
      actionBusyKey: null,
      onAction() {}
    }));
    await act(async () => {});

    const orderedAppIds = () =>
      [...container.querySelectorAll('[data-plugin-owner-group="application"] [data-plugin-owner-package]')]
        .map(el => el.getAttribute("data-plugin-owner-package"));

    // Core one-person-lab apps rank ahead of personal utilities even when a personal utility has a newer timestamp,
    // and signed-out authorized_only apps sink below ready-to-install public apps.
    expect(orderedAppIds()).toEqual(["kvm-bridge", "opl-persona", "travel-passport", "rednote-steward", "iphone-steward"]);

    // Once signed in with OPL Cloud entitlement, authorized_only personal apps unlock into the personal tier (ahead of RedNote Steward alphabetically, still below core apps).
    render(createElement(DshPluginManagerOwner, {
      kind: "all",
      model: buildAppModel(true),
      settings: { ...settingsDefaults, locale: "en" },
      actionBusyKey: null,
      onAction() {}
    }));
    await act(async () => {});
    expect(orderedAppIds()).toEqual(["kvm-bridge", "opl-persona", "travel-passport", "iphone-steward", "rednote-steward"]);
  });
});
