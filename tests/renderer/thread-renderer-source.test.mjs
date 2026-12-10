import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CodexAppServerTransport } from "../../plugins/core/opl-codex-native/src/app-server-transport.mjs";
import { readDshBinding } from "../../scripts/dsh-upstream.mjs";
import { readSlotHostSource } from "../../scripts/opl-studio-gates.mjs";
import { abbreviateHomePath } from "../../plugins/core/opl-studio-client/src/client/integrations/deepseek-harness/runtimeShim.ts";
import { assistantDisplayMarkdown } from "../../plugins/core/opl-studio-client/src/client/workbench/messageDisplay.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");
const app = [read("plugins/core/opl-studio-client/src/client/workbench/App.tsx"), read("plugins/core/opl-studio-client/src/client/workbench/composerAttachments.ts"), read("plugins/core/opl-studio-client/src/client/workbench/useSettingsActions.ts")].join("\n");
const main = read("src/main.tsx");
const bridge = [
  read("plugins/core/opl-studio-client/src/client/bridge/oplBridge.ts"),
  read("packages/host-contracts/src/app-state.ts")
].join("\n");
const passthrough = read("plugins/core/opl-framework-bridge/src/service.mjs");
const webTransport = read("src/bridge/webTransport.ts");
const model = read("plugins/core/opl-studio-client/src/client/workbench/workbenchModel.ts");
const runtimePage = [
  "plugins/extensions/opl-runtime-status/src/client/plugin.tsx",
  "plugins/extensions/opl-runtime-status/src/client/RuntimeStatusPanel.tsx",
  "plugins/extensions/opl-runtime-status/src/client/StageProgressStepper.tsx",
  "plugins/extensions/opl-runtime-status/src/client/ArchiveConfirmDialog.tsx",
  "plugins/extensions/opl-runtime-status/src/client/WorkItemDetailDrawer.tsx",
  "plugins/extensions/opl-runtime-status/src/client/runtimeStatusHelpers.ts"
].map(read).join("\n");
const materialsSpaceSource = [
  "plugins/extensions/opl-materials-space/src/index.mjs",
  "plugins/extensions/opl-materials-space/src/materials-service.mjs",
  "plugins/extensions/opl-materials-space/src/client/plugin.tsx",
  "plugins/extensions/opl-materials-space/src/client/MaterialsSpacePanel.tsx",
  "plugins/extensions/opl-materials-space/src/client/materialsSpaceHelpers.ts"
].map(read).join("\n");
const applicationManagementPage = read("plugins/core/opl-studio-client/src/client/workbench/ApplicationManagementPage.tsx") + read("plugins/core/opl-studio-client/src/client/workbench/SharedResourcesPage.tsx") + read("plugins/core/opl-studio-client/src/client/workbench/KnowledgeSourcesSection.tsx");
const runtimeCache = read("plugins/core/opl-studio-client/src/client/workbench/runtimeOverviewCache.ts");
const settingsPanel = read("plugins/core/opl-studio-client/src/client/workbench/SettingsPanel.tsx") + read("plugins/core/opl-studio-client/src/client/composition/dshPluginManagerOwner.tsx") + fs.readdirSync(path.join(root, 'plugins/core/opl-studio-client/src/client/workbench/settings'), { recursive: true }).filter(file => file.endsWith('.tsx')).map(file => fs.readFileSync(path.join(root, 'plugins/core/opl-studio-client/src/client/workbench/settings', file), 'utf8')).join('\n');
const settingsSurface = read("plugins/core/opl-studio-client/src/client/composition/surfaces/SettingsSurface.tsx");
const softwareCenterSurface = read("plugins/core/opl-studio-client/src/client/composition/surfaces/SoftwareCenterSurface.tsx");
const dshShellAdapter = read("packages/dsh-adapters/dsh-shell.mjs");
const dshThemeAdapter = read("packages/dsh-adapters/dsh-theme.mjs");
const styleSources = [
  "plugins/core/opl-studio-client/src/client/workbench/codexWorkbenchStyleFoundation.ts",
  "plugins/core/opl-studio-client/src/client/workbench/codexWorkbenchStyleStartup.ts",
  "plugins/core/opl-studio-client/src/client/workbench/codexWorkbenchStyleContributions.ts",
  "plugins/core/opl-studio-client/src/client/workbench/codexWorkbenchStyleNavigation.ts",
  "plugins/core/opl-studio-client/src/client/workbench/codexWorkbenchStyleConversation.ts",
  "plugins/core/opl-studio-client/src/client/workbench/codexWorkbenchStyleComposer.ts",
  "plugins/core/opl-studio-client/src/client/workbench/codexWorkbenchStyleSettingsCore.ts",
  "plugins/core/opl-studio-client/src/client/workbench/codexWorkbenchStyleSettingsCapabilities.ts",
  "plugins/core/opl-studio-client/src/client/workbench/codexWorkbenchStyleSettingsActions.ts",
  "plugins/core/opl-studio-client/src/client/workbench/codexWorkbenchStyleRuntime.ts",
  "plugins/core/opl-studio-client/src/client/workbench/codexWorkbenchStyleThreads.ts",
  "plugins/core/opl-studio-client/src/client/workbench/codexWorkbenchStyleDsh.ts",
  "plugins/core/opl-studio-client/src/client/workbench/codexWorkbenchStyleResponsive.ts",
  "plugins/core/opl-studio-client/src/client/workbench/codexWorkbenchStyleSettingsIntegration.ts",
  "plugins/core/opl-studio-client/src/client/workbench/codexWorkbenchStyleApplicationManagement.ts"
];
const styles = styleSources.map(read).join("\n");
const adapterStyles = read("plugins/core/opl-studio-client/src/client/integrations/deepseek-harness/oplAdapter.css");
const slotHost = readSlotHostSource();
const appFrame = read("vendor/deepseek-harness/packages/client/ui-layout/src/client/AppFrame.tsx");
const appFrameStyles = read("vendor/deepseek-harness/packages/client/ui-layout/src/client/AppFrame.module.css");
const conversationStyles = read("vendor/deepseek-harness/packages/client/ui-conversation/src/client/skeleton/ConversationRoot.module.css");
const settingsRoot = read("vendor/deepseek-harness/packages/client/ui-settings-general/src/client/SettingsRoot.tsx");
const desktopMain = read("desktop/main.mjs");
const desktopPreload = read("desktop/preload.cjs");
const rendererShell = read("src/renderer-shell.html");
const hostCore = read("plugins/core/opl-host-core/src/service.mjs");
const dshHost = read("src/host/dsh/host.mjs");
const dshProfile = read("src/host/dsh/cordis.yml");
const dshWebOverlay = read("src/host/dsh/web.patch.yml");
const httpRoutes = read("plugins/core/opl-web-routes/src/service.mjs");
const codexNative = read("plugins/core/opl-codex-native/src/service.mjs");
const dshToolMcp = read("plugins/core/opl-dsh-tool-mcp/src/service.mjs");
const appServerTransport = read("plugins/core/opl-codex-native/src/app-server-transport.mjs");
const detail = read("plugins/core/opl-studio-client/src/client/workbench/threads/ThreadDetailPopover.tsx");
const lifecycle = read("plugins/core/opl-studio-client/src/client/workbench/threads/ThreadLifecycleConfirmationDialog.tsx");
const composerPalette = read("plugins/core/opl-studio-client/src/client/workbench/ComposerCapabilityPalette.tsx");
const projectProgress = read("plugins/core/opl-studio-client/src/client/workbench/projectProgress.ts");
const projectProgressPanel = read("plugins/core/opl-studio-client/src/client/workbench/ProjectProgressPanel.tsx");
const workspaceFilesPanel = read("plugins/core/opl-studio-client/src/client/workbench/WorkspaceFilesPanel.tsx");
const clientCordis = read("plugins/core/opl-studio-client/src/client/composition/clientCordis.ts");
const settings = read("plugins/core/opl-studio-client/src/client/workbench/settingsModel.ts");
const gatewayCache = read("plugins/core/opl-studio-client/src/client/workbench/gatewayAccountCache.ts");
const gatewayLoginHost = read("plugins/core/opl-framework-bridge/src/service.mjs");
const contributionComponents = read("plugins/core/opl-studio-client/src/client/composition/contributionComponents.tsx");
const contributionProjection = [
  "contributionProjection.ts",
  "channelAccessProjection.ts",
  "remoteCompanionAccessProjection.ts",
  "contributionWireValues.ts"
].map(file => read(`plugins/core/opl-studio-client/src/client/composition/${file}`)).join("\n");
const primitiveIndex = read("vendor/deepseek-harness/packages/client/ui-primitives/src/client/index.ts");
const scopedSlots = read("vendor/deepseek-harness/packages/client/ui-renderer/src/client/scoped-slots.tsx");
const runtimeShim = read("plugins/core/opl-studio-client/src/client/integrations/deepseek-harness/runtimeShim.ts");
const rendererBuild = read("scripts/vite-build-renderer-entry.mjs");
const sourceManifest = JSON.parse(read("packages/dsh-adapters/deepseekHarnessSourceManifest.json"));
const candidateEvidence = JSON.parse(read("src/candidateContractEvidence.json"));
const packageJson = JSON.parse(read("package.json"));
const tsconfig = JSON.parse(read("tsconfig.json"));
const typecheckConfig = JSON.parse(read("tsconfig.typecheck.json"));
const dshBinding = readDshBinding({ repositoryRoot: root });

test("renderer consumes one standard Codex thread adapter", () => {
  assert.match(app, /from "\.\.\/threads\/types"/);
  assert.doesNotMatch(app, /from "\.\/threads\/ThreadRail"/);
  for (const method of ["listThreads", "readThread", "resumeThread", "forkThread", "setArchived"]) {
    assert.match(desktopPreload, new RegExp(`${method}:`));
    assert.match(hostCore, new RegExp(`case "${method}"`));
    assert.match(bridge, new RegExp(`${method}\\(`));
  }
  for (const route of ["/api/threads/list", "/api/threads/read", "/api/threads/resume", "/api/threads/fork", "/api/threads/archive", "/api/threads/unarchive"]) {
    assert.ok(webTransport.includes(route), `missing WebUI thread route ${route}`);
  }

  const runtimeSources = `${app}\n${main}\n${bridge}\n${webTransport}\n${desktopMain}\n${desktopPreload}\n${hostCore}`;
  for (const retired of [
    "prepareCoordination",
    "dispatchCoordination",
    "waitCoordination",
    "subscribeThreadEvents",
    "CoordinationDialog",
    "coordination/lifecycle-proposal",
    "host_queue",
    "CoordinationLedger",
    "ThreadCoordinationHost"
  ]) assert.doesNotMatch(runtimeSources, new RegExp(retired));
});

test("DSH workspace home abbreviation is POSIX-boundary-safe and Windows fail-open", () => {
  assert.equal(abbreviateHomePath("/Users/opl/project", "/Users/opl"), "~/project");
  assert.equal(abbreviateHomePath("/Users/opl/", "/Users/opl/"), "~");
  assert.equal(abbreviateHomePath("/Users/opl-other/project", "/Users/opl"), "/Users/opl-other/project");
  assert.equal(abbreviateHomePath("C:\\Users\\opl\\project", "C:\\Users\\opl"), "C:\\Users\\opl\\project");
  assert.equal(abbreviateHomePath("\\\\server\\share\\project", "\\\\server\\share"), "\\\\server\\share\\project");
});

test("ordinary fallback data and example content stay out of the renderer", () => {
  for (const field of ["sessions", "results", "deliverables", "receipts", "artifactPreviews", "deliveryPackages", "actionReceipts", "confirmations", "questions", "activeProjectLines", "contextSources", "contextActions", "contextTrace"]) {
    assert.match(model, new RegExp(`${field}: \\[\\]`));
  }
  for (const example of ["GlycoFold", "Project brief.md", "Data inventory.csv", "Result summary"]) {
    assert.doesNotMatch(`${app}\n${model}`, new RegExp(example.replace(".", "\\.")));
  }
  assert.doesNotMatch(app, /model\.confirmations\[0\]!/);
  assert.match(settingsPanel, /data-testid="opl-settings-action-confirmation"/);
  assert.match(lifecycle, /data-testid="opl-thread-lifecycle-confirmation"/);
});

test("primary settings actions keep readable contrast on hover", () => {
  assert.match(
    styles,
    /\.settings-action-button\.primary:hover:not\(:disabled\)\s*\{[\s\S]*?background:\s*color-mix\(in srgb, var\(--opl-text\) 88%, var\(--opl-canvas\)\);[\s\S]*?color:\s*var\(--opl-canvas\);/
  );
});

test("Studio exposes an App-projected first-level runtime overview", () => {
  assert.match(runtimePage, /name: "main",\s*key: "runtime",\s*registrant: "opl-runtime-status"/);
  assert.doesNotMatch(slotHost, /SidebarPrimaryNavigationSlot|opl-primary-navigation/);
  assert.match(runtimePage, /name: "sidebar\.panellist",\s*id: "runtime",\s*order: 20,/);
  assert.match(slotHost, /usePanels=\{useStudioPanels\}/);
  assert.match(slotHost, /slots\?\.entries\("sidebar\.panellist"\)/);
  assert.match(read("plugins/core/opl-studio-client/src/client/composition/oplStudioClientPlugin.tsx"), /ctx\.provide\("oplStudioShell", shellStore\)/);
  assert.match(bridge, /workbench\?: Record<string, unknown>/);
  assert.match(model, /work_item_projection_v2/);
  assert.match(runtimePage, /data-testid="opl-runtime-overview-page"/);
  assert.match(runtimePage, /formatTokens/);
  assert.match(runtimePage, /value === null/);
  assert.match(runtimePage, /aria-expanded=\{open\}/);
  assert.match(runtimePage, /showArchived/);
  assert.match(runtimePage, /runtime-service-notice/);
  assert.match(runtimePage, /onClick=\{onOpenMaintenance\}/);
  assert.doesNotMatch(runtimePage, /onRunServiceRecovery|pendingRecoveryAction/);
  assert.doesNotMatch(runtimePage, /causalRoot\.reasonCode|causalRoot\.rawStatus|mutationGuard\.status/);
  assert.match(app, /openMaintenance:\s*\(\)\s*=>\s*setSettingsNavigation\(current => \(\{ open: true, destination: "services"/);
  assert.match(app, /executeAction:\s*\(request\)\s*=>\s*bridge\.executeAction\(request\)/);
  assert.match(app, /refreshState:\s*\(\)\s*=>\s*loadState\(settings\.runtimeProfile\)/);
  assert.match(app, /writeRuntimeOverviewCache/);
  assert.match(app, /runtimeSnapshotSource/);
  assert.match(runtimePage, /runtime-snapshot-note/);
  assert.match(runtimeCache, /opl_studio_runtime_overview_cache\.v2/);
  assert.match(runtimeCache, /maintenanceActions: \[\]/);
  assert.match(runtimePage, /serviceRecovery\.detail\[locale\]/);
  assert.match(runtimePage, /serviceSnapshotIsCurrent && onExecuteAction/);
});

test("Studio exposes a first-party Tier 2 Materials Space plugin with Desktop and WebUI parity", () => {
  assert.match(materialsSpaceSource, /name: "sidebar\.panellist",\s*id: "materials",\s*order: 25,/);
  assert.match(materialsSpaceSource, /name: "main",\s*key: "materials",\s*registrant: "opl-materials-space"/);
  assert.match(materialsSpaceSource, /ctx\.provide\("oplMaterialsSpace", service\)/);
  assert.match(dshProfile, /id: opl-runtime-status/);
  assert.match(dshProfile, /id: opl-materials-space/);
  for (const method of ["listMaterialSpaces", "scanProjectDeliverables", "listProjectWorkspace", "searchProjectWorkspace", "readProjectWorkspaceBytes", "accessProjectWorkspace"]) {
    assert.match(desktopPreload, new RegExp(`${method}:`));
    assert.match(hostCore, new RegExp(`case "${method}"`));
  }
  for (const route of ["/api/materials/spaces", "/api/materials/deliverables", "/api/materials/workspace/list", "/api/materials/workspace/search", "/api/materials/workspace/bytes", "/api/materials/workspace/download"]) {
    assert.ok(httpRoutes.includes(route), `missing HTTP Materials route ${route}`);
    assert.ok(webTransport.includes(route), `missing WebUI Materials route ${route}`);
  }
});

test("Studio exposes one App-owned application management surface", () => {
  assert.match(slotHost, /name: "main", key: "applications", registrant: "opl-studio"/);
  assert.match(slotHost, /export function ApplicationMainSlot\(\) \{ return <\>\{useStudio\(\)\.applicationManagement\}<\/>; \}/);
  assert.match(app, /<SoftwareCenterSurface/);
  assert.match(softwareCenterSurface, /<ApplicationManagementPage/);
  assert.match(app, /applicationManagement:/);
  assert.match(read("plugins/core/opl-studio-client/src/client/workbench/deepLinkNavigation.ts"), /baseRoute === "\/apps"/);
  assert.match(applicationManagementPage, /data-testid="opl-app-management"/);
  assert.match(applicationManagementPage, /DshPluginManagerOwner/);
  assert.match(read("plugins/core/opl-studio-client/src/client/composition/dshPluginManagerOwner.tsx"), /PluginManagerOwnerPage/);
  assert.match(read("vendor/deepseek-harness/packages/client/ui-plugin-manager/src/client/PluginManagerPage.tsx"), /PluginManagerOwnerPage/);
  assert.match(applicationManagementPage, /UpdatesSettingsPage/);
  assert.match(applicationManagementPage, /model\.applicationManagement\?\.sharedResources/);
  assert.match(applicationManagementPage, /KnowledgeSourcesSection/);
  assert.match(applicationManagementPage, /opl-app-management-knowledge-empty/);
  assert.doesNotMatch(applicationManagementPage, /Open owner|查看 Owner|第二套依赖注册表/);
  assert.match(read("vendor/deepseek-harness/packages/client/ui-primitives/src/client/SegmentedTabs.tsx"), /ArrowRight|ArrowLeft/);
  assert.match(applicationManagementPage, /opl-app-management-receipt/);
  assert.match(model, /application_management/);
  for (const field of ["authorization", "consumer_count", "grant_count", "security_revision", "observed_at", "readiness"]) assert.match(model, new RegExp(field));
  assert.match(styles, /\.opl-app-management/);
});

test("new task and runtime entries use the pinned DSH sidebar controls", () => {
  assert.match(slotHost, /<SidebarRoot/);
  assert.match(runtimePage, /name: "sidebar\.panellist",\s*id: "runtime"/);
  assert.match(slotHost, /usePanels=\{useStudioPanels\}/);
  assert.match(slotHost, /name: "sidebar.panel.icon"/);
  assert.match(slotHost, /name: "sidebar.panellist.actions"/);
  assert.match(read("vendor/deepseek-harness/packages/client/ui-sidebar/src/client/SidebarRoot.module.css"), /\.newSession \{/);
  assert.doesNotMatch(styles, /button\[class\*="newSession"\]/);
  assert.doesNotMatch(styles, /\.opl-primary-nav/);
});

test("DSH More menu does not duplicate the pinned OPL application management entry", () => {
  const navigationSlots = read("plugins/core/opl-studio-client/src/client/composition/slotHost/navigationSlots.tsx");
  assert.match(navigationSlots, /entries\.filter\(entry => !entry\.pinned\)/);
  assert.doesNotMatch(navigationSlots, /管理应用与扩展|Manage apps and extensions/);
});

test("local storage keeps only UI metadata and drafts after one-way legacy backup", () => {
  assert.match(app, /legacyChatSessionsBackupKey/);
  assert.match(app, /storage\.removeItem\(legacyChatSessionsStorageKey\)/);
  assert.match(app, /uiMetadataStorageKey/);
  assert.match(app, /draftStorageKey/);
  assert.doesNotMatch(app, /writeChatSessions|messages:\s*nextMessages|setItem\(legacyChatSessionsStorageKey/);
});

test("DSH workspace browser, lifecycle, and Codex subagent projection stay explicit", () => {
  assert.match(slotHost, /<WorkspaceBrowser/);
  assert.match(slotHost, /const projects = studio\.threadProjects\.filter\(project => !project\.projectless\)/);
  assert.match(slotHost, /studio\.threadProjects\.filter\(project => !project\.projectless\)\.map/);
  assert.match(slotHost, /const projectless = studio\.threadProjects\.find\(project => project\.projectless\)/);
  assert.match(slotHost, /function RecentSessionsSection/);
  assert.match(slotHost, /<section className="opl-recent-sessions" aria-labelledby="opl-recent-sessions-title">/);
  assert.match(slotHost, /<h2 id="opl-recent-sessions-title">/);
  assert.match(slotHost, /className="opl-recent-session-list" role="tree" aria-labelledby="opl-recent-sessions-title"/);
  assert.match(slotHost, /@opl-vendor\/dsh-session-node/);
  assert.match(slotHost, /className="opl-workspace-browser-seat"/);
  assert.ok(slotHost.indexOf("<WorkspaceBrowser") < slotHost.indexOf("<RecentSessionsSection"));
  assert.doesNotMatch(slotHost, /key === "group\.ungrouped"/);
  assert.doesNotMatch(slotHost.slice(slotHost.indexOf("function RecentSessionsSection"), slotHost.indexOf("export function ConversationSlot")), /aria-expanded|<Folder|<Chevron/);
  assert.match(slotHost, /useSectionScroller=\{useSectionScroller\}/);
  assert.match(read("vendor/deepseek-harness/packages/client/ui-sidebar/src/client/SidebarRoot.tsx"), /data-sidebar-scrollport=\{wide \? '' : undefined\}/);
  assert.match(read("vendor/deepseek-harness/packages/client/ui-workspace/src/client/rows/WorkspaceBrowser.tsx"), /data-sidebar-list-area=""/);
  const recentStyles = styles.slice(styles.indexOf(".opl-recent-sessions {"), styles.indexOf(".opl-recent-sessions h2"));
  assert.doesNotMatch(recentStyles, /overflow|max-height/);
  assert.match(slotHost, /project\.threads\.map/);
  assert.match(slotHost, /searchSessions=\{async/);
  assert.match(slotHost, /requireSession\(sessionId\)\.archiveThread\(sessionId\)/);
  assert.match(slotHost, /requireSession\(sessionId\)\.forkThread\(sessionId\)/);
  assert.match(detail, /opl-thread-resume/);
  assert.match(detail, /onRequestArchive/);
  assert.match(detail, /onRequestDelete/);
  assert.doesNotMatch(detail, /onCoordinate|coordinate/);
  assert.match(lifecycle, /opl-thread-lifecycle-confirmation/);
  assert.match(lifecycle, /ThreadLifecycleAction/);
  assert.match(lifecycle, /delete/);
  assert.match(styles, /\.dialog-warning/);
  assert.match(app, /action === "fork"/);
  assert.match(app, /confirmed: true/);
  assert.match(app, /bridge\.deleteThread/);
  assert.match(app, /canonical directory/);
  assert.match(app, /deriveThreadMessages/);
  assert.match(app, /<Streamdown/);
  assert.match(app, /linkSafety=\{assistantMarkdownLinkSafety\}/);
  assert.match(app, /assistantDisplayMarkdown\(/);
  assert.doesNotMatch(app, /opl-assistant-artifact-card/);
  assert.match(app, /async function reconcileCanonicalThread/);
  assert.match(app, /bridge\.readThread\(\{ threadId, includeTurns: true \}\)/);
  assert.match(app, /assistant-pending:\$\{threadId\}:\$\{activeTurnId\}/);
  assert.match(app, /activeTurnRef\.current = \{ threadId, turnId: activeTurnId \}/);
  assert.match(app, /trackedTurnIdsRef\.current\.set\(threadId, turnId\)/);
  assert.match(app, /collectCanonicalReconcileTargets\(/);
  assert.match(app, /settingsRef\.current/);
  assert.doesNotMatch(app, /const resumed = thread\.status === "unloaded"/);
  assert.match(app, /async function resumeThreadAndOpen/);
  assert.match(app, /thread-read-error/);
  assert.match(fs.readFileSync(new URL("../../plugins/core/opl-studio-client/src/client/workbench/ConversationMessages.tsx", import.meta.url), "utf8"), /message\.subagent \? " subagent"/);
  assert.match(model, /"collabAgentToolCall" \| "subAgentActivity"/);
  assert.match(model, /type === "collabagenttoolcall"/);
  assert.match(model, /type === "subagentactivity"/);
  assert.match(model, /parentThreadId/);
  assert.match(model, /sourceKind/);
  assert.match(app, /threadDirectoryError,/);
  assert.match(app, /reloadThreadDirectory:/);
  assert.match(slotHost, /opl-thread-directory-error/);
  assert.match(slotHost, /studio\.reloadThreadDirectory\(\)/);
});

test("composer exposes Auto as a root recommendation action instead of a fake model", () => {
  assert.match(slotHost, /@deepseek-ai\/dsh-client-ui-primitives/);
  assert.match(slotHost, /id:\s*"model"/);
  assert.match(slotHost, /id:\s*"reasoning"/);
  assert.match(slotHost, /id:\s*"automatic"/);
  assert.match(slotHost, /label:\s*autoModelLabel\(studio\.locale\)/);
  assert.match(slotHost, /studio\.selectModel\("__auto"\)/);
  assert.doesNotMatch(slotHost, /\{ id: "__auto", name:/);
});

test("starting a new task clears the previous thread identity and errors", () => {
  const startNewChat = app.match(/function startNewChat\(\) \{([\s\S]*?)\n  \}/)?.[1] ?? "";
  assert.match(startNewChat, /setCodexThreadId\(undefined\)/);
  assert.match(startNewChat, /selectedThreadId: undefined/);
  assert.match(startNewChat, /setThreadActionError\(""\)/);
});

test("standard Agent selection starts a thread or adds turn context without rebinding an existing thread", async () => {
  const requests = [];
  let threadSequence = 0;
  let turnSequence = 0;
  const turnByThread = new Map();
  const transport = new CodexAppServerTransport({ cwd: "/tmp/opl-studio-agent-fixture" });
  transport.request = async (method, params) => {
    requests.push({ method, params });
    if (method === "thread/start") return { thread: { id: `thread-${++threadSequence}` } };
    if (method === "thread/resume") return { thread: { id: params.threadId, cwd: "/tmp/opl-studio-agent-fixture" } };
    if (method === "turn/start") {
      const turnId = `turn-${++turnSequence}`;
      turnByThread.set(params.threadId, turnId);
      return { turn: { id: turnId } };
    }
    if (method === "turn/steer") return { turnId: params.expectedTurnId };
    if (method === "thread/read") {
      return {
        thread: {
          id: params.threadId,
          cwd: "/tmp/opl-studio-agent-fixture",
          status: { type: "idle" },
          turns: [{ id: turnByThread.get(params.threadId), status: "completed" }]
        }
      };
    }
    throw new Error(`unexpected request: ${method}`);
  };
  transport.waitForTurn = async (turnId) => ({
    finalMessage: `completed ${turnId}`,
    events: [],
    notification: { turn: { id: turnId, status: "completed" } }
  });

  const selection = {
    package_id: "mas",
    shortcut_id: "medical-autoscience",
    codex_visible_entry: "med-autoscience:med-autoscience",
    required_skill_ids: ["medical-research-lit", "medical-statistical-review"]
  };
  const first = await transport.sendMessage({
    prompt: "Start the study",
    inputs: [],
    agentSelection: selection
  });
  const firstThreadStart = requests.find((request) => request.method === "thread/start");
  const firstTurnStart = requests.find((request) => request.method === "turn/start");
  assert.equal(first.threadId, "thread-1");
  assert.match(firstThreadStart.params.developerInstructions, /application-owned routing snapshot/);
  assert.ok(firstThreadStart.params.developerInstructions.includes(JSON.stringify(selection)));
  assert.deepEqual(firstTurnStart.params.additionalContext, {
    "opl.standard_agent_selection": {
      kind: "application",
      value: JSON.stringify(selection)
    }
  });

  await assert.rejects(
    transport.sendMessage({
      prompt: "Rebind the existing conversation",
      inputs: [],
      threadId: first.threadId,
      agentSelection: selection
    }),
    (error) => error?.code === "invalid_request" && /cannot be rebound/.test(error.message)
  );

  const existing = await transport.sendMessage({
    prompt: "Invoke the selected Agent for this turn",
    inputs: [],
    threadId: first.threadId,
    turnAgentSelection: selection
  });
  assert.equal(existing.threadId, first.threadId);
  const existingTurnStart = requests.filter((request) => request.method === "turn/start").at(-1);
  assert.deepEqual(existingTurnStart.params.additionalContext, {
    "opl.standard_agent_selection": {
      kind: "application",
      value: JSON.stringify(selection)
    }
  });

  await transport.steerMessage({
    threadId: first.threadId,
    expectedTurnId: existingTurnStart.params.turnId ?? "turn-2",
    prompt: "Steer with the selected Agent",
    inputs: [],
    turnAgentSelection: selection
  });
  const steerFrame = requests.find((request) => request.method === "turn/steer");
  assert.deepEqual(steerFrame.params.additionalContext, {
    "opl.standard_agent_selection": {
      kind: "application",
      value: JSON.stringify(selection)
    }
  });

  const second = await transport.sendMessage({ prompt: "Start another task", inputs: [] });
  assert.equal(second.threadId, "thread-2");
  assert.notEqual(second.threadId, first.threadId);
  assert.equal(requests.filter((request) => request.method === "thread/start").length, 2);
});

test("App session instructions are injected only when a new Codex conversation is created", async () => {
  const requests = [];
  const turnByThread = new Map();
  const transport = new CodexAppServerTransport({ cwd: "/tmp/opl-studio-context-fixture" });
  transport.request = async (method, params) => {
    requests.push({ method, params });
    if (method === "thread/start") return { thread: { id: "thread-context" } };
    if (method === "thread/resume") return { thread: { id: params.threadId, cwd: "/tmp/opl-studio-context-fixture" } };
    if (method === "turn/start") {
      const turnId = `turn-${requests.length}`;
      turnByThread.set(params.threadId, turnId);
      return { turn: { id: turnId } };
    }
    if (method === "thread/read") {
      return {
        thread: {
          id: params.threadId,
          cwd: "/tmp/opl-studio-context-fixture",
          status: { type: "idle" },
          turns: [{ id: turnByThread.get(params.threadId), status: "completed" }]
        }
      };
    }
    throw new Error(`unexpected request: ${method}`);
  };
  transport.waitForTurn = async (turnId) => ({
    finalMessage: `completed ${turnId}`,
    events: [],
    notification: { turn: { id: turnId, status: "completed" } }
  });

  await transport.sendMessage({
    prompt: "Start with App context",
    inputs: [],
    additionalInstructions: "Use the local OPL review conventions."
  });
  const started = requests.find((request) => request.method === "thread/start");
  assert.equal(started.params.developerInstructions, "Use the local OPL review conventions.");

  await transport.sendMessage({
    prompt: "Continue without rebinding context",
    inputs: [],
    threadId: "thread-context",
    additionalInstructions: "This must not replace existing conversation context."
  });
  assert.equal(requests.filter((request) => request.method === "thread/start").length, 1);
  assert.equal(requests.some((request) => request.method === "thread/resume"), true);
  await assert.rejects(
    transport.sendMessage({ prompt: "Oversized", inputs: [], additionalInstructions: "x".repeat(65_537) }),
    (error) => error?.code === "invalid_request" && /64 KiB/.test(error.message)
  );
});

test("turn steering preserves the active thread and expected turn identity", async () => {
  const requests = [];
  let acknowledgedTurnId = "turn-active";
  const transport = new CodexAppServerTransport({ cwd: "/tmp/opl-studio-steer-fixture" });
  transport.request = async (method, params) => {
    requests.push({ method, params });
    assert.equal(method, "turn/steer");
    return { turnId: acknowledgedTurnId };
  };

  const accepted = await transport.steerMessage({
    threadId: "thread-active",
    expectedTurnId: "turn-active",
    prompt: "Prioritize the new evidence",
    inputs: []
  });
  assert.deepEqual(requests[0], {
    method: "turn/steer",
    params: {
      threadId: "thread-active",
      expectedTurnId: "turn-active",
      input: [{ type: "text", text: "Prioritize the new evidence", text_elements: [] }]
    }
  });
  assert.deepEqual(accepted, {
    executor: "codex_app_server",
    transport: "stdio_json_rpc",
    threadId: "thread-active",
    expectedTurnId: "turn-active",
    turnId: "turn-active",
    accepted: true
  });

  acknowledgedTurnId = "turn-other";
  await assert.rejects(
    transport.steerMessage({
      threadId: "thread-active",
      expectedTurnId: "turn-active",
      prompt: "Do not accept a stale acknowledgement",
      inputs: []
    }),
    (error) => error?.code === "invalid_app_server_response"
      && error?.details?.receivedTurnId === "turn-other"
  );
});

test("assistant display consumes Codex UI directives without rewriting Markdown examples", () => {
  const visible = assistantDisplayMarkdown([
    "发布完成。",
    "",
    '::git-stage{cwd="/tmp/example"}',
    '::git-commit{cwd="/tmp/example"}',
    '::git-push{cwd="/tmp/example" branch="main"}',
    '::git-create-branch{cwd="/tmp/example" branch="codex/example"}',
    '::git-create-pr{cwd="/tmp/example" branch="codex/example" url="https://example.test" isDraft=false}',
    '::created-thread{threadId="thread-1"}',
    '::code-comment{title="Review" body="Keep this hidden" file="/tmp/example.ts" start=1}',
    "",
    "普通正文中的 `::git-commit{...}` 示例应保留。",
    "",
    "```text",
    '::git-commit{cwd="/tmp/fenced-example"}',
    "```",
    "::unknown-directive{value=\"visible\"}"
  ].join("\n"));

  for (const hidden of ["::git-stage{", "::git-push{", "::git-create-pr{", "::created-thread{", "::code-comment{"]) {
    assert.equal(visible.includes(hidden), false, `display text leaked ${hidden}`);
  }
  assert.match(visible, /普通正文中的 `::git-commit\{\.\.\.\}` 示例应保留。/);
  assert.match(visible, /```text\n::git-commit\{cwd="\/tmp\/fenced-example"\}\n```/);
  assert.match(visible, /::unknown-directive\{value="visible"\}/);
});

test("Electron desktop hosts the live DeepSeek Harness composition root", () => {
  assert.match(slotHost, /import \{ AppFrame \} from "@opl-vendor\/dsh-app-frame"/);
  assert.match(slotHost, /import \{ SidebarRoot \} from "@opl-vendor\/dsh-sidebar-root"/);
  assert.match(slotHost, /import \{ ConversationRoot \} from "@opl-vendor\/dsh-conversation-root"/);
  assert.match(slotHost, /import \{ InputBar \} from "@opl-vendor\/dsh-input-bar"/);
  assert.match(slotHost, /import \{ QueueDock \} from "@opl-vendor\/dsh-queue-dock"/);
  assert.match(slotHost, /import \{ SettingsRoot \} from "@opl-vendor\/dsh-settings-root"/);
  for (const component of ["AppFrame", "SidebarRoot", "ConversationRoot", "InputBar", "QueueDock", "SettingsRoot"]) {
    assert.match(slotHost, new RegExp(`<${component}`));
  }
  assert.match(app, /return renderShell\(\{/);
  assert.match(app, /threadProjects,/);
  assert.match(app, /agentPresets:/);
  assert.match(app, /modelOptions,/);
  assert.match(app, /conversationBody: studioConversationBody/);
  assert.match(app, /renderSettings: renderStudioSettings/);
  assert.match(main, /bootDesktopDshClient\(rootElement\)/);
  assert.match(main, /document\.documentElement\.dataset\.oplHost = desktopTransportInstalled \? "desktop" : "web"/);
  assert.match(desktopMain, /new BrowserWindow\(/);
  assert.match(desktopMain, /titleBarStyle: "hiddenInset"/);
  assert.match(desktopMain, /contextIsolation: true/);
  assert.match(desktopMain, /nodeIntegration: false/);
  assert.match(desktopMain, /sandbox: true/);
  assert.match(desktopMain, /ipcMain\.handle\("opl:invoke"/);
  assert.match(desktopMain, /trustedRendererUrl\(event\.senderFrame\.url\)/);
  assert.match(desktopPreload, /contextBridge\.exposeInMainWorld\("oplStudio"/);
  assert.match(desktopPreload, /ipcRenderer\.invoke\("opl:invoke"/);
});

test("Web host exposes the product brand while keeping Studio as an internal client id", () => {
  const webHostTransport = read("plugins/core/opl-codex-native/src/app-server-transport.mjs");
  assert.match(webHostTransport, /name: "opl-studio-webui"/);
  assert.match(webHostTransport, /title: "One Person Lab"/);
  assert.doesNotMatch(webHostTransport, /title: "OPL Studio WebUI"/);
  assert.match(
    adapterStyles,
    /\[data-slot="sidebar\.brand\.mark"],\s*\n\.opl-studio-dsh-root \[data-slot="conversation\.hero\.brand\.mark"\] \{\s*display: none;/s,
  );
  assert.doesNotMatch(adapterStyles, /content: "OPL"/);
});

test("desktop exposes a drag region before the DSH application mounts", () => {
  assert.match(rendererShell, /\[data-opl-desktop-drag\][^}]*position: fixed;[\s\S]*-webkit-app-region: drag/s);
  assert.match(rendererShell, /<div data-opl-desktop-drag hidden><\/div>/);
  assert.match(adapterStyles, /html\[data-opl-host="desktop"\] body > \[data-opl-desktop-drag\] \{\s*display: block;/s);
  assert.doesNotMatch(adapterStyles, /padding-top: 28px/);
});

test("wide DSH sidebar gives the product title a deliberate top inset", () => {
  assert.match(slotHost, /className="opl-dsh-sidebar-shell" data-collapsed=\{collapsed \|\| undefined\}/);
  assert.match(adapterStyles, /\.opl-dsh-sidebar-shell \{\s*display: contents;\s*\}/s);
  assert.match(appFrameStyles, /--dsh-frame-top-clearance: 48px;/);
  assert.doesNotMatch(adapterStyles, /padding-top: 18px/);
});

test("App update restart follows the carrier result instead of a host-name special case", () => {
  assert.match(app, /nativeAppUpdate\?\.supported === true && nativeAppUpdate\.restartRequired === true/);
  assert.doesNotMatch(app, /nativeAppUpdate\?\.host === "native"/);
});

test("desktop version and updater state have one main-process source", () => {
  assert.match(desktopMain, /resolveDesktopRuntimeEnvironment/);
  assert.match(desktopMain, /ensureStudioDesktopRuntime\(\{/);
  assert.match(desktopMain, /resourcesPath: process\.resourcesPath/);
  assert.match(desktopMain, /const homeDir = app\.getPath\("home"\)/);
  assert.match(desktopMain, /desktop\/native-app-update/);
  assert.match(desktopMain, /window\.webContents\.once\("did-finish-load"/);
  assert.match(app, /method === "desktop\/native-app-update"/);
  assert.match(app, /nativeAppUpdate\?\.supported === true && nativeAppUpdate\.state === "available"/);
  assert.match(settingsPanel, /nativeAppUpdate\?\.currentVersion/);
  assert.match(settingsPanel, /nativeAppUpdate\?\.state/);
  assert.doesNotMatch(settingsPanel, /<span>0\.1\.0<\/span>/);
});

test("Framework managed updates reuse the projected App action bus", () => {
  const settingsActionFlow = app.match(/async function runSettingsAction\([\s\S]*?\n  return \{/)?.[0] ?? "";
  assert.match(app, /readProjectedManagedUpdateActions\(state\)/);
  assert.match(app, /setProjectedManagedUpdateActions/);
  assert.match(app, /managedUpdateActions: \[[\s\S]*\.\.\.projectedManagedUpdateHostActions/);
  assert.match(app, /runSettingsAction\(\{[\s\S]*actionId: projectedAction\.actionId/);
  assert.match(settingsActionFlow, /dryRun: true/);
  assert.match(settingsActionFlow, /payload: \{ \.\.\.request\.payload, confirmed: true \}[\s\S]*dryRun: false/);
  assert.match(settingsActionFlow, /payload: \{ \.\.\.confirmation\.request\.payload, confirmed: true,[^\n]*confirmationId[^\n]*receiptId[^\n]*\}[\s\S]*dryRun: false/);
  assert.match(settingsActionFlow, /captureManagedUpdateReceipt\(receipt\)/);
  assert.match(settingsActionFlow, /model\.managedCompanions\.some\([^\n]+\? "full" : settings\.runtimeProfile/);
  assert.match(settingsActionFlow, /await loadState\(profile\)/);
  assert.doesNotMatch(app, /Framework 尚未投影此更新操作|Framework has not projected this update operation/);
});

test("Framework managed companions are projected into Capabilities through the App action bus", () => {
  assert.match(settingsPanel, /model\.managedCompanions/);
  assert.match(settingsPanel, /data-testid="opl-managed-companion"/);
  assert.match(app, /model\.managedCompanions\.some/);
});

test("channel_access stays declarative and forwards only owner-projected scoped input", () => {
  assert.match(contributionComponents, /viewType === "channel_access"/);
  assert.match(contributionComponents, /readChannelAccessResult/);
  assert.match(contributionComponents, /owner\.onAction\(entry, command, action\.input\)/);
  assert.match(contributionComponents, /\["channel_access", "settings_form"\]\.includes\(entry\.view\?\.viewType \?\? ""\) \|\| WORKSPACE_VIEW_TYPES\.has\(entry\.view\?\.viewType \?\? ""\) \? null : <ContributionActions/);
  assert.match(contributionComponents, /data-testid="opl-channel-access-pairings"/);
  assert.match(contributionComponents, /data-testid="opl-channel-access-users"/);
  assert.match(contributionComponents, /\["qr_ready", "authorizing"\]\.includes/);
  assert.match(contributionComponents, /qrChallenge\.expiresAtMs > Date\.now\(\)/);
  assert.match(app, /createOplContributionActionRequest\(entry, command, confirmed, input\)/);
  assert.match(contributionProjection, /package_id: entry\.packageId,\s*ref: command\.actionRef,\s*input,\s*confirmed/);
  assert.match(app, /bridge\.readContribution\(\{ packageId: entry\.packageId, ref: entry\.view\.dataRef, input \}\)/);
  assert.doesNotMatch(`${contributionComponents}\n${contributionProjection}`, /transport_bindings|canonical_thread_id|AionCore/);
});

test("search, composer attachments, and Agent permissions route to real renderer and bridge behavior", () => {
  assert.doesNotMatch(app, /data-testid="opl-workspace-rail"/);
  assert.doesNotMatch(app, /setThreadSearchOpen\(true\)/);
  assert.doesNotMatch(app, /<ThreadSearchDialog/);
  assert.match(slotHost, /<SidebarRoot/);
  assert.match(slotHost, /name: "sidebar\.workspaces"/);
  assert.match(slotHost, /<WorkspaceBrowser/);
  assert.match(slotHost, /searchSessions=/);
  assert.match(app, /<ComposerCapabilityPalette/);
  assert.match(app, /function openComposerPalette\(\)/);
  assert.doesNotMatch(app, /openComposerPalette\("capabilities"\)|composerPaletteMode/);
  assert.match(app, /\.\.\.pendingSelections\.map\(\(selection\) => selection\.input\)/);
  assert.match(app, /\.\.\.selectedAgentInputs\(\)/);
  assert.match(app, /agentSelection: codexThreadId \? undefined : selectedAgentSnapshot\(\)/);
  assert.match(app, /turnAgentSelection: codexThreadId \? selectedAgentSnapshot\(\) : undefined/);
  assert.match(app, /permissions: settings\.agentPermissions/);
  assert.doesNotMatch(app, /setComposerSelections\(pendingSelections\)/);
  assert.match(app, /updatePrompt\(mergeComposerSubmissionPrompt\(text, promptRef\.current\)\)/);
  assert.match(app, /mergeComposerSelections\(pendingSelections, current\)/);
  assert.match(app, /trackComposerTurnSelections\(stagedSelectionsByTurnRef\.current/);
  assert.match(app, /terminalTrackedComposerTurns\(stagedSelectionsByTurnRef\.current, readback\)/);
  assert.match(app, /await releaseTrackedTurnSelections\(entry\)/);
  assert.match(app, /if \(cleanupTokens\.length\) await bridge\.releaseInputs\(cleanupTokens\)/);
  assert.match(app, /stagedSelectionsByTurnRef\.current\.delete\(composerTurnKey\(entry\.threadId, entry\.turnId\)\)/);
  assert.doesNotMatch(app, /releaseComposerSelections\(pendingSelections\)/);
  assert.match(app, /if \(text === "\/open"\)/);
  assert.match(app, /void pickComposerFiles\(\)/);
  assert.match(settings, /agentPermissions: ":danger-full-access"/);
  assert.match(app, /permissions: settings\.agentPermissions/);
  assert.match(slotHost, /function StudioPermissionSelect\(/);
  assert.match(slotHost, /完整权限/);
  assert.match(slotHost, /工作区访问/);
  assert.match(slotHost, /只读/);
  assert.match(slotHost, /command\(`\/permission \$\{next\}`\)/);
  assert.match(slotHost, /key === "conversation\.input\.permission"/);
  assert.match(slotHost, /<StudioPermissionSelect/);
  assert.match(slotHost, /function EmptyAttachmentSlot\(\) \{ return null; \}/);
  assert.match(slotHost, /addFiles=\{studio\.addComposerImages\}/);
  assert.match(slotHost, /resolveDraftAttachments=/);
  assert.match(slotHost, /removeAttachment=\{studio\.removeComposerImage\}/);
  assert.match(slotHost, /function HeroActionsSlot\(/);
  for (const method of ["readCodexCapabilities", "readCodexPermissionProfiles", "pickFiles", "pickDirectory", "setLogDirectory"]) {
    assert.match(desktopPreload, new RegExp(`${method}:`));
    assert.match(hostCore, new RegExp(`case "${method}"`));
    assert.match(bridge, new RegExp(`${method}\\(`));
  }
  assert.match(appServerTransport, /this\.request\("permissionProfile\/list"/);
  assert.match(appServerTransport, /DEFAULT_PERMISSION_PROFILE = ":danger-full-access"/);
  assert.match(desktopMain, /dialog\.showOpenDialog/);
  assert.match(composerPalette, /catalog\.skills/);
  assert.match(composerPalette, /seenSkillNames/);
  assert.match(composerPalette, /if \(!open\) \{\s*setQuery\(""\)/s);
  assert.doesNotMatch(composerPalette, /catalog\.(plugins|apps)/);
});

test("DSH details tools project the current OPL project and a contained read-only workspace", () => {
  assert.match(clientCordis, /OPL_STUDIO_DETAIL_TABS/);
  assert.match(clientCordis, /项目进度/);
  assert.match(slotHost, /data-testid="opl-context-inspector-trigger"/);
  assert.match(slotHost, /<Menu[\s\S]*items=\{detailMenuItems\}[\s\S]*studio\.openDetailTab\(tab\.id\)/);
  assert.match(slotHost, /data-testid="opl-context-inspector"/);
  assert.match(slotHost, /data-testid="opl-context-tabs"/);
  assert.match(slotHost, /studio\.openDetailTab\(tab\.id\)/);
  assert.match(slotHost, /function DetailsSlot\(\): null \{ return null; \}/);
  assert.doesNotMatch(slotHost, /DetailToolShortcuts/);
  assert.match(adapterStyles, /\.opl-shell-status-actions \{[^}]*position: absolute;[^}]*top: 34px;[^}]*right: 16px;[^}]*display: flex;/s);
  assert.match(adapterStyles, /\.opl-context-inspector \{[^}]*position: absolute;[^}]*width: clamp\(340px, 29vw, 420px\);/s);
  assert.match(adapterStyles, /\.opl-context-inspector-tabs > button \{[^}]*height: 36px;/s);
  assert.match(adapterStyles, /\.opl-dsh-thread \{[^}]*flex: 1 0 auto;/s);
  assert.match(adapterStyles, /\.opl-studio-dsh-root\[data-inspector-open="true"\] > :first-child \{[^}]*padding-right: clamp\(356px, calc\(29vw \+ 16px\), 436px\);/s);
  assert.doesNotMatch(adapterStyles, /data-inspector-open="true"\][^{]*\.opl-dsh-conversation-shell \{[^}]*padding-right:/s);
  assert.match(app, /const effectiveWorkspacePath = codexThreadId/);
  assert.match(app, /const projectProgressWorkspace = effectiveWorkspacePath;/);
  assert.match(app, /selectProjectProgress\(projectProgressWorkspace/);
  assert.match(app, /tab === "opl-project-progress-panel"[\s\S]*projectProgress\.emptyReason === "projection_unavailable"[\s\S]*stateStatus !== "loading"/);
  assert.match(app, /void loadState\(settings\.runtimeProfile\)/);
  assert.match(projectProgress, /normalizeProjectProgressWorkspace\(project\.workspacePath\) === workspace/);
  assert.match(projectProgress, /const currentStageId = nonEmpty\(item\.currentStageId\)/);
  assert.match(projectProgressPanel, /item\.currentStage \?/);
  assert.match(projectProgressPanel, /item\.attempt \?/);
  for (const method of ["listThreadWorkspace", "readThreadWorkspaceFile", "searchThreadWorkspace"]) {
    assert.match(desktopPreload, new RegExp(`${method}:`));
    assert.match(hostCore, new RegExp(`case "${method}"`));
    assert.match(bridge, new RegExp(`${method}\\(`));
  }
  for (const route of ["/api/threads/workspace/list", "/api/threads/workspace/read", "/api/threads/workspace/search"]) {
    assert.ok(webTransport.includes(route), `missing WebUI workspace route ${route}`);
  }
  assert.match(workspaceFilesPanel, /relativePath/);
  assert.match(app, /className="opl-files-section-nav"/);
  assert.match(app, /setActiveFilesView\("workspace"\)/);
  assert.match(app, /setArtifactPreviewOpen\(true\)/);
  assert.match(workspaceFilesPanel, /className="workspace-file-directory-head"/);
  assert.match(workspaceFilesPanel, /<WorkspaceFilesTree/);
  assert.match(app, /workspace=\{currentSession\?\.workspace \?\? ""\}/);
  assert.match(workspaceFilesPanel, /setPreview\(null\)/);
  assert.doesNotMatch(workspaceFilesPanel, /workspace-file-layout|renderEntries|expanded/);
  assert.doesNotMatch(workspaceFilesPanel, /rename|writeFile|git status|terminal/i);
});

test("DSH QueueDock owns queued follow-ups and steers the exact active Codex turn", () => {
  assert.match(slotHost, /function QueueDockSlot\(\)/);
  assert.match(slotHost, /updateQueue=\{studio\.updateQueue\}/);
  assert.match(slotHost, /name: "conversation\.input\.dock", id: "queue", order: 20/);
  assert.match(app, /await bridge\.steerTurn\(\{\s*threadId: active\.threadId,\s*expectedTurnId: active\.turnId,/s);
  assert.doesNotMatch(`${app}\n${slotHost}`, /host_queue/);
});

test("desktop visual shell uses vendored DeepSeek Harness roots and theme tokens", () => {
  const theme = read("vendor/deepseek-harness/packages/client/ui-theme/src/styles/design-platform.css");
  for (const marker of ["--dsw-static-deepseek-450", "--dsw-alias-bg-base", "--dsw-specific-sidebar-fill", "--dsw-alias-button-primary-fill"]) {
    assert.ok(theme.includes(marker), `missing DeepSeek Harness visual token: ${marker}`);
  }
  assert.match(adapterStyles, /\.opl-studio-dsh-root \{/);
  assert.doesNotMatch(adapterStyles, /\.opl-dsh-conversation-header \{/);
  assert.match(adapterStyles, /\.opl-dsh-context-panel \{/);
  assert.doesNotMatch(adapterStyles, /\.opl-dsh-workspace-rail|\.opl-dsh-hero-actions|composer-model-controls/);
  assert.match(adapterStyles, /letter-spacing: 0/);
  assert.match(styles, /\[data-streamdown="link"\]/);
  assert.match(styles, /\[data-streamdown="inline-code"\]/);
  assert.match(styles, /\[data-streamdown="code-block"\]/);
});

test("DSH controls resolve to the complete pinned source cohort and OPL-owned slots", () => {
  const primitiveAlias = ["./vendor/deepseek-harness/packages/client/ui-primitives/src/client/index.ts"];
  assert.deepEqual(tsconfig.compilerOptions.paths["@deepseek-ai/dsh-client-ui-primitives/client"], primitiveAlias);
  assert.deepEqual(typecheckConfig.compilerOptions.paths["@deepseek-ai/dsh-client-ui-primitives/client"], primitiveAlias);
  assert.match(sourceManifest.upstream.ref, /^[0-9a-f]{40}$/);
  assert.match(sourceManifest.upstream.source_package_version, /^\d+\.\d+\.\d+/);
  assert.equal(sourceManifest.snapshot.file_count, sourceManifest.files.length);
  assert.equal(sourceManifest.snapshot.byte_identical_to_pinned_ref, false);
  assert.equal(sourceManifest.snapshot.provenance, "pinned_upstream_plus_reviewed_compatibility_patches");
  assert.ok(sourceManifest.snapshot.package_roots.includes("packages/client/ui-primitives/src"));
  assert.ok(sourceManifest.snapshot.package_roots.includes("packages/client/ui-renderer/src"));
  assert.equal(candidateEvidence.reused_oss_module_policy.vendored_file_count, sourceManifest.snapshot.file_count);
  assert.equal(candidateEvidence.reused_oss_module_policy.byte_identical_to_pinned_ref, false);
  assert.deepEqual(candidateEvidence.reused_oss_module_policy.compatibility_patches, sourceManifest.compatibility_patches);
  assert.deepEqual(candidateEvidence.reused_oss_module_policy.direct_reuse_modules, [
    ...dshBinding.packageCohort,
    "use-sync-external-store@1.7.0"
  ]);
  for (const { name, version } of dshBinding.packageSpecs) {
    assert.equal(packageJson.dependencies[name], version);
  }
  assert.equal(packageJson.dependencies["@deepseek-ai/dsh-client-web-react"], undefined);
  assert.equal(packageJson.dependencies["@deepseek-ai/dsh-client-ui-renderer"], undefined);
  assert.equal(fs.existsSync(path.join(root, "src/integrations/deepseek-harness/uiPrimitives.tsx")), false);

  for (const [source, primitives] of [
    [app, ["Pill"]],
    [composerPalette, ["Button", "Input"]],
    [contributionComponents, ["Button", "Pill", "StateDot", "Tooltip"]]
  ]) {
    assert.match(source, /from "@deepseek-ai\/dsh-client-ui-primitives\/client"/);
    for (const primitive of primitives) assert.match(primitiveIndex, new RegExp(`export\\s*\\{[^}]*\\b${primitive}\\b[^}]*\\}`));
  }

  assert.match(scopedSlots, /export function createSlotRenderer/);
  assert.match(slotHost, /from "@gaofeng21cn\/opl-dsh-adapters\/dsh-shell"/);
  assert.match(dshShellAdapter, /ui-renderer\/src\/client\/scoped-slots\.tsx/);
  for (const slot of ["sidebar.brand.mark", "sidebar.brand.name", "conversation.hero.brand.mark", "conversation.input.attachments"]) {
    assert.ok(slotHost.includes(`register({ name: "${slot}", registrant: "opl-studio" }`));
  }
  assert.match(slotHost, /function OplBrandMarkSlot\(\): null \{ return null; \}/);
  assert.ok(!slotHost.includes(">\n      OPL\n    </span>"));
  assert.match(slotHost, /function OplBrandNameSlot\(\) \{ return <>One Person Lab<\/>; \}/);
  assert.match(slotHost, /function EmptyAttachmentSlot\(\) \{ return null; \}/);
  assert.match(slotHost, /useHostInfo=\{\(selector: any\) => selector\(\{ home: undefined \}\)\}/);
  assert.match(runtimeShim, /export function abbreviateHomePath/);
  assert.match(runtimeShim, /isWindowsStylePath/);
  assert.match(rendererBuild, /"process\.env\.DSH_CLIENT_COMMIT_HASH": JSON\.stringify\(""\)/);
  assert.match(slotHost, /"hero.headline": \["One Person Lab", "One Person Lab"\]/);
  assert.match(slotHost, /function SettingsHeaderSlot\(\) \{ return <>One Person Lab<\/>; \}/);
  assert.doesNotMatch(main, /--opl-brand-logo/);
  assert.doesNotMatch(main, /branding\/opl-app-logo\.png/);
});

test("Studio boots as the pinned DSH Application Host while Codex remains the thread owner", () => {
  assert.match(dshHost, /initProfile\(profileDir, \[\]\)/);
  assert.match(dshHost, /createRuntimeResolution\(\{ installAnchor, profile: dshProfile, home: dshHome \}\)/);
  assert.match(dshHost, /ctx\.plugin\(PluginPackages, \{ resolution \}\)/);
  assert.match(dshHost, /loadOverlayPatches/);
  assert.doesNotMatch(dshProfile, /dsh-base/);
  for (const id of ["system-prompt", "tools", "webserver", "opl-dsh-tool-mcp", "opl-codex-native", "opl-framework-bridge", "opl-host-core", "plugin-inventory"]) {
    assert.match(dshProfile, new RegExp(`id: ${id}`));
  }
  for (const id of ["client-modules", "opl-studio-client"]) assert.match(dshProfile, new RegExp(`id: ${id}`));
  assert.match(dshWebOverlay, /id: opl-web-routes/);
  assert.doesNotMatch(dshWebOverlay, /id: frontend-static/);
  assert.match(read("plugins/core/opl-web-routes/src/frontend-static.mjs"), /frontend\.plugin\(frontendStatic/);
  assert.match(httpRoutes, /webAuth\.requireSession\(req\)/);
  assert.match(dshToolMcp, /StreamableHTTPServerTransport/);
  assert.match(dshToolMcp, /sendToolListChanged/);
  assert.match(codexNative, /const name = "opl_studio_dsh"/);
  assert.match(codexNative, /codexArgsWithDshToolMcp/);
  assert.match(codexNative, /bearer_token_env_var/);
  assert.match(codexNative, /required=true/);
  assert.equal(candidateEvidence.application_host.codex_runtime_owner, "opl-codex-native");
  assert.equal(candidateEvidence.application_host.dsh_base_loaded, false);
  assert.equal(candidateEvidence.application_host.active_shell_adopted, "app_owned");
  assert.equal(candidateEvidence.application_host.release_ready, false);
});

test("primary surfaces preserve scrolling without conflicting with DSH Chromium scrollbars", () => {
  assert.match(conversationStyles, /\.scrollBody \{[^}]*overflow-y: auto;/s);
  assert.match(styles, /\.settings-detail \{[^}]*overflow-y: auto;/s);
  assert.doesNotMatch(styles, /\.settings-detail \{[^}]*scrollbar-width: thin;/s);
  const workspaceStyles = read("vendor/deepseek-harness/packages/client/ui-workspace/src/client/rows/WorkspaceBrowser.module.css");
  assert.match(workspaceStyles, /\.root:not\(\.rail\) \.listArea \{[\s\S]*overflow-y: auto;/);
  assert.match(workspaceStyles, /@container scroll-state\(scrollable: bottom\)/);
  assert.match(styles, /\.sidebar-scroll > \*,[\s\S]*\.thread-directory-row \{[^}]*min-width: 0;[^}]*max-width: 100%;/s);
  assert.match(styles, /\.history-list li \.thread-directory-open \{[^}]*max-width: 100%;[^}]*overflow: hidden;/s);
  assert.match(styles, /\.history-list li \.thread-directory-open \.thread-directory-copy \{[^}]*max-width: 100%;[^}]*overflow: hidden;/s);
  assert.match(styles, /\.thread-directory-copy strong \{[^}]*max-width: 100%;[^}]*display: block;/s);
  assert.match(adapterStyles, /\.opl-dsh-context-panel \.context-scroll \{[^}]*overflow-y: auto;/s);
  assert.match(styles, /@media \(max-width: 760px\)[\s\S]*\.composer-palette \{[^}]*position: fixed;[^}]*inset: 54px 0 0 56px;/s);
});

test("DSH AppFrame keeps its upstream layout contract while Studio's inspector stays off the details track", () => {
  assert.match(appFrame, /computeColumns\(\s*viewport, drawer \? 0 : sidebarPreference/);
  assert.match(appFrame, /const narrow = viewport < SIDEBAR_AUTO_COLLAPSE/);
  assert.match(appFrame, /actions\.setSidebar\(sidebarBase\.current \+ dx\)/);
  assert.match(appFrame, /actions\.setRightbar\(rightbarBase\.current - dx\)/);
  assert.match(appFrame, /<DragHandle side="sidebar"/);
  assert.match(appFrame, /<DragHandle side="rightbar"/);
  assert.match(appFrame, /useSidebarOccupied/);
  assert.match(slotHost, /useSidebarOccupied=\{useStudioSidebarOccupied\}/);
  const vendorModules = read("plugins/core/opl-studio-client/src/client/integrations/deepseek-harness/vendorModules.d.ts");
  assert.match(vendorModules, /useSidebarOccupied:\s*SnapshotSelectorHook<boolean>/);
  assert.match(appFrameStyles, /grid-template-rows: minmax\(0, 1fr\) auto/);
  assert.match(appFrameStyles, /transition: grid-template-columns/);
  assert.match(slotHost, /useState\(\{ sidebar: 280, rightbar: 0/);
  assert.match(slotHost, /setRightbar: \(\) => undefined/);
  assert.match(slotHost, /openDetails: \(\) => setInspectorOpen\(true\)/);
  assert.match(slotHost, /data-inspector-open=\{inspectorOpen \|\| undefined\}/);
  assert.doesNotMatch(app, /data-testid="opl-sidebar-resizer"/);
});

test("OPL overlays and DSH resize handles expose complete keyboard accessibility", () => {
  assert.match(settingsPanel, /confirmationDialogRef/);
  assert.match(settingsPanel, /trapDialogFocus\(event, confirmationDialogRef\.current\)/);
  assert.match(settingsPanel, /const focusable = focusableElements\(root\)/);
  assert.match(settingsPanel, /event\.key === "Escape"/);
  assert.match(settingsPanel, /previousFocus\.focus\(\)/);

  assert.match(composerPalette, /aria-modal="true"/);
  assert.match(composerPalette, /focusableElements\(rootRef\.current\)/);
  assert.match(composerPalette, /event\.key === "Tab"/);
  assert.match(composerPalette, /previousFocus\.focus\(\)/);
  assert.doesNotMatch(composerPalette, /autoFocus/);
  assert.ok(
    composerPalette.indexOf("const previousFocus") < composerPalette.indexOf('querySelector<HTMLInputElement>("input")?.focus'),
    "composer must capture the trigger before moving focus to search"
  );

  assert.match(slotHost, /className="opl-context-inspector"/);
  assert.match(slotHost, /role=\{studio\.narrow \? "dialog" : "complementary"\}/);
  assert.match(slotHost, /aria-modal=\{studio\.narrow \|\| undefined\}/);
  assert.match(slotHost, /if \(!studio\.narrow \|\| event\.key !== "Tab"\) return/);
  assert.match(slotHost, /className=\{wide \? undefined : "visually-hidden"\}/);
  assert.match(slotHost, /focusableElements\(detailsDialogRef\.current\)/);
  assert.match(slotHost, /closeButtonRef\.current\?\.focus/);
  assert.match(slotHost, /previousFocus !== document\.body && previousFocus\?\.isConnected/);
  assert.match(slotHost, /opl-context-inspector-trigger/);

  assert.match(slotHost, /function useSettingsDialogFocus/);
  assert.match(slotHost, /document\.addEventListener\("keydown", trapFocus, true\)/);
  assert.match(slotHost, /button\[aria-haspopup="dialog"\]/);
  assert.match(slotHost, /target\?\.isConnected/);
  assert.match(adapterStyles, /\.opl-settings-slot-root\s*\{[^}]*display:\s*contents/s);

  assert.match(slotHost, /handle\.setAttribute\("role", "separator"\)/);
  assert.match(slotHost, /handle\.setAttribute\("aria-orientation", "vertical"\)/);
  assert.match(slotHost, /handle\.setAttribute\("aria-valuenow"/);
  assert.match(slotHost, /event\.key === "ArrowLeft"/);
  assert.match(slotHost, /event\.key === "ArrowRight"/);
  assert.match(slotHost, /actions\.setSidebar/);
  assert.doesNotMatch(slotHost, /actions\.setDetails/);
  assert.doesNotMatch(appFrame, /role="separator"|aria-valuenow|onKeyDown/);
  for (const source of [settingsPanel, composerPalette, slotHost]) assert.match(source, /getClientRects\(\)\.length > 0/);
});

test("DSH Settings content consumes the canonical Gateway account read model", () => {
  assert.match(model, /app_settings_read_model/);
  assert.match(model, /opl_gateway_account_read_model\.v1/);
  assert.match(model, /gatewayAccountRecord\?\.display_name/);
  assert.match(model, /gatewayAccountProjection\.connection_mode === "account"/);
  assert.match(model, /gatewayConnectionMode/);
  assert.match(app, /<SettingsSurface/);
  assert.match(settingsSurface, /<SettingsPanel/);
  assert.match(app, /renderSettings: renderStudioSettings/);
  assert.match(slotHost, /<SettingsRoot/);
  assert.match(settingsPanel, /opl-settings-gateway-username/);
  assert.match(settingsPanel, /gatewayConnectionPresentation/);
  assert.match(settingsPanel, /gatewayConnectionMode === "manual_key"/);
  assert.match(settingsPanel, /gateway\.displayName/);
  assert.match(settingsPanel, /gateway\.email/);
  assert.match(settingsPanel, /gateway\.usage\?\.todayTokens/);
  assert.match(settingsPanel, /stateLoading \? "loading" : stateFailed \? "attention_needed"/);
  assert.match(settingsPanel, /正在读取 OPL App 状态/);
  assert.match(settingsPanel, /暂时不可用/);
  assert.doesNotMatch(settingsPanel, /missingGatewayLabel|missingGatewayDetail/);
  assert.doesNotMatch(settingsPanel, /<SettingRow label="AionCore"/);
  assert.doesNotMatch(settingsPanel, /Codex app-server · OPL App state\/action/);
  assert.doesNotMatch(`${app}\n${settingsPanel}\n${model}`, /masked_email/);
  assert.match(app, /readGatewayAccountCache/);
  assert.match(app, /writeGatewayAccountCache\(nextModel\.gatewayAccount\)/);
  assert.match(app, /markGatewayAccountCacheStale/);
  assert.match(gatewayCache, /opl\.app\.gatewayAccount\.lkg\.v1/);
  assert.match(gatewayCache, /sanitizeGatewayAccount/);
  assert.doesNotMatch(gatewayCache, /password|apiKey|receipt|stdout|stderr/);
  assert.doesNotMatch(settingsPanel, /gatewayDeviceLabel|设备名称|Device name/);
  assert.doesNotMatch(gatewayLoginHost, /deviceLabel|device_label/);
});

test("Settings uses the App-owned navigation groups and one shared read model", () => {
  for (const id of ["overview", "account_models", "connections_deployment", "workspace", "agents_capabilities", "runtime_maintenance", "preferences"]) {
    assert.match(settingsPanel, new RegExp(`id: "${id}"`));
  }
  for (const destination of ["account", "models", "resources", "storage", "instructions", "services", "updates", "diagnostics", "about"]) {
    assert.match(settingsPanel, new RegExp(`id: "${destination}"`));
  }
  assert.match(model, /settingsProjection/);
  assert.match(model, /codex_model_policy/);
  assert.match(model, /workspace_services/);
  assert.match(model, /storage_lifecycle/);
  assert.match(model, /codex_personalization/);
  assert.match(model, /ordinary_next_actions/);
  assert.match(model, /readManagedUpdateProjection/);
  assert.match(model, /mergeManagedUpdateProjections/);
  assert.match(app, /captureManagedUpdateReceipt\(receipt\)/);
  assert.match(app, /managedUpdate=\{managedUpdate\}/);
  assert.match(app, /setCarrierDiagnostics\(state\.carrierDiagnostics\)/);
  assert.match(app, /carrierDiagnostics=\{carrierDiagnostics\}/);
  assert.match(app, /capabilityCatalog=\{capabilityCatalog\}/);
  assert.match(app, /capabilityStatus=\{capabilityStatus\}/);
  assert.match(settingsPanel, /opl-settings-capability-directory/);
  assert.match(settingsPanel, /opl-settings-user-instructions-editor/);
  assert.match(settingsPanel, /opl-settings-additional-instructions-editor/);
  assert.match(settingsPanel, /codex_user_instructions_restore_opl_flow_default/);
  assert.match(app, /additionalInstructions: codexThreadId \? undefined : additionalConversationInstructions/);
  assert.match(app, /dockerDiagnosticFromReceipt\(receipt\)/);
  assert.match(settingsPanel, /feedbackDestinationRef\.current === selectedDestination/);
  assert.match(slotHost, /FirstRunOnboardingSlot/);
  assert.match(desktopPreload, /readInitialize:/);
  assert.match(hostCore, /case "readInitialize"/);
  assert.match(settingsPanel, /aria-label=\{refreshLabel\}/);
  assert.match(styles, /\.settings-icon-button \{/);
  assert.match(app, /await bridge\.setLogDirectory\(\{ path: selected\.path \}\)/);
  assert.doesNotMatch(settingsPanel, /createBrowserBridge|\.readState\(/);
  assert.match(settingsPanel, /carrierDiagnostics\.application\?\.systemInfo\.logDir/);
  assert.match(settingsPanel, /carrierDiagnostics\.setLogDirectorySupported/);
  assert.match(webTransport, /setLogDirectory: \(\) => Promise\.resolve/);
  assert.doesNotMatch(webTransport, /\/api\/.*log.*director/i);
  for (const componentId of ["opl_app", "opl_base", "opl_packages"]) {
    assert.match(settingsPanel, new RegExp(`component\\("${componentId}"\\)`));
  }
  assert.match(settingsPanel, /settings_apply_opl_packages/);
  assert.match(settingsPanel, /shortcut_id:/);
  assert.match(settingsPanel, /visible,/);
  assert.match(settingsPanel, /sort_order: sortOrder/);
  assert.match(settingsRoot, /renderFactorySlot\('settings\.section\.view'/);
  assert.match(slotHost, /settingsPages = settingsDestinations\("en"\)/);
  assert.match(slotHost, /settingsPages\.entries\(\)/);
  assert.match(slotHost, /registerFactory\(\{ name: "settings\.section\.view"/);
  assert.match(slotHost, /renderFactorySlot=\{renderFactorySlot\}/);
  assert.match(slotHost, /id: settingsSectionId\(destination\.id\)/);
  assert.match(slotHost, /renderSettings\(selected, renderContribution \?\? undefined, setSelected, close\)/);
  assert.match(settingsPanel, /settings-mobile-nav/);
  assert.match(settingsPanel, /settings-mobile-back/);
  assert.match(settingsPanel, /data-mobile-nav/);
  assert.match(settingsPanel, /role=\{usesDestinationTabs \? "tabpanel" : "region"\}/);
  assert.match(settingsPanel, /event\.key === "Home"/);
  assert.match(settingsPanel, /event\.key === "End"/);
  assert.match(slotHost, /data-opl-settings-auxiliary=\{destination\.id === "about" \? "about" : undefined\}/);
  assert.match(styles, /nav \[class\*="navList"\] > button:has\(\.opl-settings-nav-label\[data-opl-settings-auxiliary="about"\]\)/);
  assert.match(settingsPanel, /setMobileView\("destinations"\)/);
  assert.match(settingsPanel, /setMobileView\("categories"\)/);
  assert.match(settingsPanel, /settings-mobile-about/);
  assert.match(slotHost, /requestedSettings\.open && requestedSettings\.destination/);
  assert.match(slotHost, /requestedSettings\.destination === "about" \? "about" : "destinations"/);
  assert.doesNotMatch(styles, /grid-template-columns: 220px minmax\(0, 1fr\)/);
  assert.doesNotMatch(styles, /\.settings-mobile-navigation/);
});

test("Settings directly reuses DSH appearance controls and applies the selected palette", () => {
  assert.match(settingsPanel, /from "@gaofeng21cn\/opl-dsh-adapters\/dsh-theme"/);
  assert.match(dshThemeAdapter, /vendor\/deepseek-harness\/packages\/client\/ui-theme\/src\/client\/AppearanceRow/);
  assert.match(settingsPanel, /<StudioAppearanceRow/);
  assert.match(app, /document\.body\.toggleAttribute\("data-ds-dark-theme", dark\)/);
  assert.match(app, /matchMedia\?\.\("\(prefers-color-scheme: dark\)"\)/);
  assert.match(settings, /theme: "system" \| "light" \| "dark"/);
  assert.match(styles, /--opl-text: var\(--dsw-alias-label-primary\)/);
  assert.match(styles, /--opl-canvas: var\(--dsw-alias-bg-base\)/);
});

test("ordinary startup renders chat while owner projections load independently", () => {
  assert.doesNotMatch(app, /if \(!startupGateOpen\)/);
  assert.match(app, /loadState\(settings\.runtimeProfile\)/);
  assert.match(app, /loadThreadDirectory\(true\)/);
  assert.match(app, /data-testid="opl-codex-recovery"/);
});

test("composer places dynamic OPL standard agents before Skills and keeps other capabilities separate", () => {
  assert.match(app, /agentPresets: \[/);
  assert.match(app, /id: "opl-daily-work"/);
  assert.match(app, /standardAgentSeatPresentationZh/);
  const appCopy = read("plugins/core/opl-studio-client/src/client/workbench/appCopy.ts");
  assert.match(appCopy, /occ:\s*\{\s*name:\s*"资本配置",\s*order:\s*70\s*\}/);
  assert.match(appCopy, /"med-autopractice":\s*\{\s*name:\s*"临床诊疗",\s*order:\s*15\s*\}/);
  assert.match(app, /item\.packageRole === "standard_agent"/);
  assert.match(app, /item\.official/);
  assert.match(app, /item\.readiness\.selectable/);
  assert.match(app, /item\.homeShortcuts\.some\(\(shortcut\) => Boolean\(shortcut\.route\)\)/);
  assert.match(app, /standardAgentSeatPresentationZh\[left\.packageId\]\?\.order/);
  assert.match(app, /Number\.MAX_SAFE_INTEGER/);
  assert.match(app, /const formalName = agent\.displayNameI18n\.en \?\? agent\.label/);
  assert.match(app, /`\$\{formalName\} · \$\{description\}`/);
  assert.match(slotHost, /<AgentPresetSeat/);
  assert.match(slotHost, /name: "conversation\.hero\.agentPreset"/);
  assert.match(composerPalette, /standardAgents/);
  assert.match(composerPalette, /data-testid="opl-standard-agents"/);
  assert.match(composerPalette, /data-testid="opl-capability-shortcuts"/);
  assert.match(composerPalette, /onSelectOplCapability/);
  assert.match(composerPalette, /onSelectAgent/);
  assert.match(composerPalette, /copy\.agents/);
  assert.match(app, /oplCapabilityOptions/);
  assert.match(app, /function codexSkillMatchesRef/);
  assert.match(app, /normalizedName\.split\(\":\"\)\.at\(-1\)/);
  assert.match(app, /item\.displayNameI18n\.zh/);
  assert.match(app, /A package owns one shortcut/);
  assert.match(app, /\.find\(\(candidate\): candidate is CodexSkillCapability/);
  assert.match(composerPalette, /data-testid="opl-capability-shortcuts"/);
  assert.match(app, /endsWith\(`:\$\{normalizedRef\}`\)/);
  assert.match(composerPalette, /agents\.length[\s\S]*skills\.length/);
  assert.match(composerPalette, /其他模块/);
  assert.match(styles, /\.composer-palette \{[^}]*max-height: min\(520px, calc\(50dvh - 64px\)\);/s);
});

test("capability surfaces project dynamic OPL packages and dependency checks", () => {
  assert.match(app, /id: "opl-modules"/);
  assert.match(app, /model\.packageLifecycle\s*\.filter\(\(item\) => item\.appEnabled && \(item\.official \|\| item\.managementScope === "opl_packages"\) && item\.packageId !== "missing_bridge"\)/s);
  assert.match(app, /model\.packageLifecycle\.filter\(\(owner\) => owner\.appEnabled\)\.flatMap\(\(owner\) => owner\.dependencies\.map/);
  assert.match(app, /group\.id === "opl-modules" \|\| normalizedCapabilityQuery/);
  assert.doesNotMatch(app, /item\.packageId\.startsWith\("opl-"\)/);
  assert.match(settingsPanel, /owner\.dependencies\.map\(\(dependency\)/);
  assert.match(settingsPanel, /packageDependencyPresentationStatus/);
  assert.match(passthrough, /client\.call\("app\.state\.get"/);
  assert.match(passthrough, /readback: readback\("opld app\.state\.get"/);
  assert.match(read("plugins/core/opl-studio-client/src/client/workbench/workbenchModel-package-lifecycle.ts"), /dependency_readiness/);
  assert.match(model, /function packageDependencies\(/);
  assert.match(styles, /\.opl-contribution :where\(h1, h2, h3, h4, h5, h6\)/);
});

test("desktop uses DSH columns and mobile keeps full-height thread dialogs", () => {
  assert.match(appFrame, /gridTemplateColumns:[\s\S]*cols\.sidebar[\s\S]*cols\.rightbar/);
  assert.match(styles, /@media \(max-width: 760px\)/);
  assert.match(styles, /\[role="dialog"\]\[aria-labelledby\]:has\(> nav\) > nav > div:last-child/);
  assert.match(styles, /flex-direction: row/);
  assert.match(slotHost, /<WorkspaceBrowser/);
  assert.match(styles, /\.thread-detail-popover,\s*\.thread-confirmation-dialog \{\s*inset: 0;/s);
  assert.match(styles, /height: 100dvh/);
  assert.match(styles, /border-radius: 0/);
  assert.match(styles, /\.history-list li \.thread-directory-open \.thread-directory-copy/);
  assert.match(styles, /\.message\.system\.subagent \.message-frame/);
  assert.doesNotMatch(styles, /\.coordination-/);
  assert.match(styles, /\.composer-permissions select \{[^}]*max-width: 118px;/s);
});
