import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import test, { after } from "node:test";
import { once } from "node:events";
import { CodexAppServerTransport } from "../../plugins/core/opl-codex-native/src/app-server-transport.mjs";
import { createWebUiHost as createHost } from "./http-host.mjs";

const fixture = new URL("./fixtures/fake-app-server.mjs", import.meta.url).pathname;
const dshHome = await mkdtemp(path.join(os.tmpdir(), "opl-http-test-dsh-"));
after(() => rm(dshHome, { recursive: true, force: true }));
const createWebUiHost = (options) => createHost({ ...options, dshHome });

async function post(baseUrl, route, value) {
  const response = await fetch(`${baseUrl}${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(value)
  });
  return { status: response.status, body: await response.json() };
}


test("HTTP send wait expiry preserves the accepted run and blocks reload until its late result", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "opl-http-wait-expiry-"));
  const appServerLog = path.join(directory, "app-server.jsonl");
  const transport = new CodexAppServerTransport({
    command: process.execPath, args: [fixture], cwd: directory,
    env: { ...process.env, FAKE_WORKSPACE: directory, FAKE_APP_SERVER_LOG: appServerLog,
      FAKE_APP_SERVER_TURN_DELAY_MS: "300" },
    requestTimeoutMs: 2000, turnTimeoutMs: 80
  });
  const host = await createWebUiHost({ transport, webRoot: directory,
    opl: { readState: async () => ({}), readInitialize: async () => ({}), executeAction: async () => ({}) } });
  t.after(async () => { await host.close(); await rm(directory, { recursive: true, force: true }); });
  const started = once(transport, "event").then(([event]) => event);
  const sending = post(host.url, "/api/send-message", { prompt: "Finish this accepted task" });
  const event = await started;
  assert.equal(event.method, "turn/started");
  const turnId = event.params.turn.id;
  let reloads = 0;
  const maintenance = transport.scheduleWhenIdle(() => { reloads += 1; });
  const response = await sending;
  assert.equal(response.body.error.code, "turn_timeout");
  assert.equal(response.body.error.details.waitOnly, true);
  assert.equal(transport.isBusy(), true);
  assert.equal(reloads, 0);
  const late = await transport.waitForTurn(turnId, 2000);
  assert.equal(late.notification.turn.status, "completed");
  assert.equal(late.finalMessage, `completed ${turnId}`);
  await maintenance;
  assert.equal(reloads, 1);
  const calls = (await readFile(appServerLog, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.equal(calls.filter(call => call.direction === "client_to_server" && call.method === "turn/start").length, 1);
  assert.equal(calls.some(call => call.direction === "client_to_server" && call.method === "turn/interrupt"), false);
});

test("loopback HTTP host exposes standard thread lifecycle, subagent projection, SSE, and OPL passthrough", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "opl-webui-http-test-"));
  await writeFile(path.join(directory, "index.html"), "<!doctype html><title>OPL</title>", "utf8");
  await writeFile(path.join(directory, "workspace-note.md"), "# Workspace note\n", "utf8");
  const appServerLog = path.join(directory, "app-server.jsonl");
  const transport = new CodexAppServerTransport({
    command: process.execPath,
    args: [fixture],
    cwd: directory,
    env: { ...process.env, FAKE_APP_SERVER_LOG: appServerLog, FAKE_APP_SERVER_PENDING_APPROVAL: "1", FAKE_WORKSPACE: directory },
    requestTimeoutMs: 2_000,
    turnTimeoutMs: 2_000
  });
  const opl = {
    readState: async (profile, includeSetup) => ({
      profile,
      app_state: { meta: { profile }, ...(includeSetup ? { system_initialize: { readiness: { core_ready: false } } } : {}) },
      readback: { exitCode: 0 }
    }),
    readInitialize: async () => ({ system_initialize: { setup_flow: { is_first_run: false, ready_to_launch: true } } }),
    readFullDrilldown: async () => ({ detail: "full", drilldown: {}, readback: { exitCode: 0 } }),
    readDomainDetailView: async (request) => ({
      schema_version: "opl_domain_detail_view.v1",
      surface_kind: "opl_domain_detail_view",
      item_id: request.itemId,
      view_id: request.viewId,
      view_kind: "research-roadmap",
      availability: "available",
      revision: 5,
      not_modified: false,
      payload: { revision: 5 },
      conditions: []
    }),
    readContribution: async (request) => ({ packageId: request.packageId, ref: request.ref, result: { hypotheses: ["fixture"] } }),
    executeAction: async (request) => ({
      actionId: request.actionId,
      authorityBoundary: "app_bridge_no_domain_authority",
      status: request.dryRun === false ? "executed" : "preview_ready"
    })
  };
  const nativeUpdateOperations = [];
  const host = await createWebUiHost({
    transport,
    opl,
    nativeUpdater: {
      perform: async (operation) => {
        nativeUpdateOperations.push(operation);
        return {
          schema: "opl_native_app_updater.v1",
          owner: "one-person-lab-app_native_host",
          host: "native",
          carrierAdapter: "standalone_headless_webui",
          operation,
          supported: true,
          state: operation === "restart" ? "restart_scheduled" : "idle",
          restartRequired: operation === "apply",
          accepted: true
        };
      }
    },
    webRoot: directory
  });
  t.after(async () => {
    await host.close();
  });
  const baseUrl = host.url;
  const requestOwner = transport.request.bind(transport);
  transport.request = async (method, params, ...rest) => {
    if (method === "mcpServerStatus/list") return { data: [{ name: "review", resources: [], tools: {
      open: { name: "open", annotations: { readOnlyHint: true }, _meta: { ui: { resourceUri: "ui://review" } } },
      save: { name: "save", _meta: { ui: { visibility: ["app"] } } }
    } }] };
    if (method === "mcpServer/tool/call") return { content: [], structuredContent: { tool: params.tool } };
    if (method === "mcpServer/resource/read") return { contents: [{ uri: params.uri, mimeType: "text/html;profile=mcp-app", text: "<h1>Review</h1>" }] };
    return requestOwner(method, params, ...rest);
  };
  const apps = await post(baseUrl, "/api/mcp-apps/list", { threadId: "t1" });
  assert.equal(apps.body.apps[0].tool, "open");
  const view = await post(baseUrl, "/api/mcp-apps/open", { threadId: "t1", server: "review", tool: "open" });
  assert.equal(view.status, 200);
  const binding = { id: view.body.id, threadId: "t1" };
  assert.equal((await post(baseUrl, "/api/mcp-apps/call", { ...binding, name: "save" })).body.structuredContent.tool, "save");
  assert.equal((await post(baseUrl, "/api/mcp-apps/call", { ...binding, threadId: "another", name: "save" })).status, 400);
  assert.equal((await post(baseUrl, "/api/mcp-apps/close", binding)).body.closed, true);
  transport.request = requestOwner;


  const capabilities = await fetch(`${baseUrl}/api/capabilities`).then((response) => response.json());
  assert.equal(capabilities.localHost, true);
  assert.equal(capabilities.threadAdapter.available, true);
  assert.equal(capabilities.threadAdapter.threadStoreOwner, "codex_core_app_server");
  assert.equal(capabilities.threadAdapter.privateCoordinationLayer, false);
  assert.deepEqual(capabilities.oplPassthrough.channelCallback, {
    schema: "opl_channel_canonical_thread_callbacks.v1",
    status: "dormant",
    registered: false
  });
  assert.deepEqual(
    capabilities.threadAdapter.subagentProjection.itemTypes,
    ["collabAgentToolCall", "subAgentActivity"]
  );

  const inventory = await fetch(`${baseUrl}/api/host/plugins`).then((response) => response.json());
  assert.deepEqual(
    inventory.entries
      .filter((entry) => entry.moduleName.startsWith("@gaofeng21cn/opl-") && entry.moduleName !== "@gaofeng21cn/opl-studio-client")
      .map((entry) => [entry.moduleName, entry.enabled, entry.fiberPhase]),
    [
      ["@gaofeng21cn/opl-dsh-tool-mcp", true, "active"],
      ["@gaofeng21cn/opl-codex-native", true, "active"],
      ["@gaofeng21cn/opl-agy-native", true, "active"],
      ["@gaofeng21cn/opl-channel-weixin", true, "active"],
      ["@gaofeng21cn/opl-framework-bridge", true, "active"],
      ["@gaofeng21cn/opl-materials-space", true, "active"],
      ["@gaofeng21cn/opl-mcp-apps", true, "active"],
      ["@gaofeng21cn/opl-host-core", true, "active"],
      ["@gaofeng21cn/opl-media-preview", true, "active"],
      ["@gaofeng21cn/opl-flow-workbench", true, "active"],
      ["@gaofeng21cn/opl-runtime-status", true, "active"],
      ["@gaofeng21cn/opl-team-bots", true, "active"],
      ["@gaofeng21cn/opl-superagent", true, "active"],
      ["@gaofeng21cn/opl-web-routes", true, "active"]
    ]
  );
  for (const entry of inventory.entries.filter((item) => item.moduleName.startsWith("@gaofeng21cn/"))) {
    assert.ok(entry.meta?.description, entry.moduleName);
  }
  const renderer = await fetch(`${baseUrl}/`).then((response) => response.text());
  assert.match(renderer, /<title>OPL<\/title>/);
  assert.equal(host.context.get("connection"), undefined, "Studio must retain its existing WebUI authentication owner");
  assert.equal((await host.webServer.readResource(new Request(`${baseUrl}/`), {})).status, 403);

  const eventAbort = new AbortController();
  const eventResponse = await fetch(`${baseUrl}/api/opl-events`, { signal: eventAbort.signal });
  const eventReader = eventResponse.body.getReader();
  const firstEvent = await eventReader.read();
  assert.match(new TextDecoder().decode(firstEvent.value), /host\/ready/);
  await eventReader.cancel();
  eventAbort.abort();

  const list = await post(baseUrl, "/api/threads/list", { projectKey: "project-a" });
  assert.equal(list.status, 200);
  assert.equal(list.body.data.length, 5);
  assert.equal(list.body.data.find((thread) => thread.id === "thread-idle").sessionId, "session-thread-idle");
  const subagent = list.body.data.find((thread) => thread.id === "thread-subagent");
  assert.equal(subagent.parentThreadId, "thread-source");
  assert.equal(subagent.agentRole, "reviewer");
  assert.equal(subagent.agentNickname, "Scout");
  assert.equal(subagent.sourceKind, "subAgentReview");

  const read = await post(baseUrl, "/api/threads/read", { threadId: "thread-subagent", includeTurns: true });
  assert.equal(read.body.id, "thread-subagent");
  assert.deepEqual(
    read.body.turns[0].items.map((item) => item.type),
    ["collabAgentToolCall", "subAgentActivity"]
  );
  const workspaceListing = await post(baseUrl, "/api/threads/workspace/list", { threadId: "thread-idle" });
  assert.equal(workspaceListing.status, 200);
  assert.equal(workspaceListing.body.entries.some((entry) => entry.relativePath === "workspace-note.md"), true);
  const workspaceFile = await post(baseUrl, "/api/threads/workspace/read", { threadId: "thread-idle", relativePath: "workspace-note.md" });
  assert.equal(workspaceFile.status, 200);
  assert.equal(workspaceFile.body.content, "# Workspace note\n");
  const binary = Buffer.from([0, 255, 10, 128, 0]);
  await writeFile(path.join(directory, "报告.pdf"), binary);
  const download = await fetch(`${baseUrl}/api/threads/workspace/download`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ threadId: "thread-idle", relativePath: "报告.pdf" })
  });
  assert.equal(download.status, 200);
  assert.equal(download.headers.get("content-type"), "application/octet-stream");
  assert.match(download.headers.get("content-disposition"), /attachment;.*filename\*=UTF-8''%E6%8A%A5%E5%91%8A.pdf/);
  assert.equal(download.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), binary);
  const byteWindow = await post(baseUrl, "/api/threads/workspace/bytes", { threadId: "thread-idle", relativePath: "报告.pdf", offset: 1, length: 2 });
  assert.equal(byteWindow.status, 200);
  assert.deepEqual(Buffer.from(byteWindow.body.data, "base64"), binary.subarray(1, 3));
  assert.equal(byteWindow.body.eof, false);
  const unsafeDownload = await post(baseUrl, "/api/threads/workspace/download", { threadId: "thread-idle", relativePath: "../secret.txt" });
  assert.equal(unsafeDownload.status, 400);
  assert.equal(unsafeDownload.body.error.code, "invalid_workspace_path");
  const workspaceSearch = await post(baseUrl, "/api/threads/workspace/search", { threadId: "thread-idle", query: "workspace-note" });
  assert.deepEqual(workspaceSearch.body.entries.map((entry) => entry.relativePath), ["workspace-note.md"]);
  const traversal = await post(baseUrl, "/api/threads/workspace/read", { threadId: "thread-idle", relativePath: "../outside.txt" });
  assert.equal(traversal.status, 400);
  assert.equal(traversal.body.error.code, "invalid_workspace_path");
  const resumed = await post(baseUrl, "/api/threads/resume", { threadId: "thread-unloaded" });
  assert.equal(resumed.body.state, "idle");
  const forked = await post(baseUrl, "/api/threads/fork", { threadId: "thread-idle", throughTurnId: "turn-1" });
  assert.equal(forked.body.parentThreadId, "thread-idle");

  const archiveDenied = await post(baseUrl, "/api/threads/archive", { threadId: "thread-idle" });
  assert.equal(archiveDenied.status, 409);
  assert.equal(archiveDenied.body.error.details.confirmationRequired, true);
  const archived = await post(baseUrl, "/api/threads/archive", {
    threadId: "thread-idle",
    confirmed: true,
    confirmationId: "archive-confirmation"
  });
  assert.equal(archived.body.archived, true);
  const unarchived = await post(baseUrl, "/api/threads/unarchive", { threadId: "thread-idle" });
  assert.equal(unarchived.body.archived, false);
  const deleteDenied = await post(baseUrl, "/api/threads/delete", { threadId: "thread-idle" });
  assert.equal(deleteDenied.status, 409);
  assert.equal(deleteDenied.body.error.details.confirmationRequired, true);
  const deleted = await post(baseUrl, "/api/threads/delete", { threadId: "thread-idle", confirmed: true, confirmationId: "delete-confirmation" });
  assert.deepEqual(deleted.body, { threadId: "thread-idle", deleted: true });
  const afterDelete = await post(baseUrl, "/api/threads/list", { projectKey: "project-a" });
  assert.equal(afterDelete.body.data.some((thread) => thread.id === "thread-idle"), false);

  const steered = await post(baseUrl, "/api/turns/steer", {
    threadId: "thread-running",
    expectedTurnId: "turn-running",
    prompt: "Keep the active turn on the accepted route."
  });
  assert.equal(steered.status, 200);
  assert.deepEqual(steered.body, {
    executor: "codex_app_server",
    transport: "stdio_json_rpc",
    threadId: "thread-running",
    expectedTurnId: "turn-running",
    turnId: "turn-running",
    accepted: true
  });

  const retiredEndpoint = await post(baseUrl, "/api/coordination/prepare", {});
  assert.equal(retiredEndpoint.status, 404);
  assert.equal(retiredEndpoint.body.error.code, "endpoint_not_found");

  const state = await fetch(`${baseUrl}/api/opl/state?profile=full`).then((response) => response.json());
  assert.equal(state.profile, "full");
  assert.equal(state.app_state.system_initialize, undefined);
  const setup = await fetch(`${baseUrl}/api/opl/state?profile=fast&includeSetup=1`).then((response) => response.json());
  assert.equal(setup.app_state.system_initialize.readiness.core_ready, false);
  const ordinary = await fetch(`${baseUrl}/api/opl/state?profile=fast`).then((response) => response.json());
  assert.equal(ordinary.app_state.system_initialize, undefined);
  const initialize = await fetch(`${baseUrl}/api/opl/initialize`).then((response) => response.json());
  assert.equal(initialize.system_initialize.setup_flow.ready_to_launch, true);
  const domainDetail = await post(baseUrl, "/api/opl/view/read", {
    itemId: "project:one:study-one",
    viewId: "research-roadmap"
  });
  assert.equal(domainDetail.status, 200);
  assert.equal(domainDetail.body.payload.revision, 5);
  const contribution = await post(baseUrl, "/api/opl/contribution/read", { packageId: "mas", ref: "mas.research-roadmap.v1#current" });
  assert.deepEqual(contribution.body.result.hypotheses, ["fixture"]);
  const action = await post(baseUrl, "/api/opl/action", { actionId: "preview.test", dryRun: true });
  assert.equal(action.body.authorityBoundary, "app_bridge_no_domain_authority");

  const nativeUpdateStatus = await fetch(`${baseUrl}/api/native-app-update/status`).then((response) => response.json());
  assert.equal(nativeUpdateStatus.supported, true);
  assert.equal(nativeUpdateStatus.host, "native");
  assert.equal(nativeUpdateStatus.carrierAdapter, "standalone_headless_webui");
  for (const operation of ["check", "apply", "restart"]) {
    const updateResult = await post(baseUrl, `/api/native-app-update/${operation}`, {});
    assert.equal(updateResult.status, 200);
    assert.equal(updateResult.body.operation, operation);
    assert.equal(updateResult.body.supported, true);
  }
  assert.deepEqual(nativeUpdateOperations, ["status", "check", "apply", "restart"]);

  const models = await fetch(`${baseUrl}/api/codex/models`).then((response) => response.json());
  assert.equal(models.data[0].id, "gpt-test");

  const permissionProfiles = await fetch(`${baseUrl}/api/codex/permission-profiles`).then((response) => response.json());
  assert.deepEqual(permissionProfiles.data.map((profile) => profile.id), [":read-only", ":workspace", ":danger-full-access"]);

  const codexCapabilities = await fetch(`${baseUrl}/api/codex/capabilities?threadId=thread-idle`).then((response) => response.json());
  assert.equal(codexCapabilities.skills[0].name, "opl-test-skill");
  assert.equal(codexCapabilities.plugins[0].id, "test-plugin");
  assert.equal(codexCapabilities.apps[0].id, "test-app");
  assert.deepEqual(codexCapabilities.errors, []);

  const requestReceived = new Promise((resolve) => transport.once("serverRequest", resolve));
  const chatRequest = post(baseUrl, "/api/send-message", {
    prompt: "Return a fake host response.",
    permissions: ":danger-full-access",
    inputs: [
      { type: "localImage", path: "/tmp/test-image.png", detail: "auto" },
      { type: "mention", name: "notes", path: "/tmp/notes" },
      { type: "skill", name: "opl-test-skill", path: "/skills/opl-test-skill/SKILL.md" }
    ]
  });
  await requestReceived;
  const pending = await fetch(`${baseUrl}/api/codex/pending-requests`).then((response) => response.json());
  assert.equal(pending.length, 1);
  assert.equal(pending[0].method, "item/commandExecution/requestApproval");
  const approval = await post(baseUrl, "/api/codex/respond-request", { id: pending[0].id, response: { result: { decision: "decline" } } });
  assert.deepEqual(approval.body, { id: "approval-1", accepted: true });
  const chat = await chatRequest;
  assert.equal(chat.status, 200);
  assert.equal(chat.body.executor, "codex_app_server");
  assert.equal(chat.body.finalMessage.startsWith("completed turn-created-"), true);
  assert.equal(chat.body.canonicalThread.id, chat.body.threadId);
  assert.equal(chat.body.canonicalThread.state, "idle");
  assert.equal(chat.body.canonicalThreadReadback.thread.id, chat.body.threadId);
  const canonicalTurn = chat.body.canonicalThread.turns.find((turn) => turn.id === chat.body.turnId);
  assert.equal(canonicalTurn.status, "completed");
  assert.equal(canonicalTurn.items.at(-1).type, "agentMessage");
  assert.equal(canonicalTurn.items.at(-1).text, chat.body.finalMessage);
  const frames = (await readFile(appServerLog, "utf8")).trim().split("\n").map(JSON.parse);
  assert.deepEqual(frames.find(frame => frame.method === "initialize").params.capabilities.extensions, { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } });
  const turnStart = frames.find((frame) => frame.method === "turn/start");
  const turnSteer = frames.find((frame) => frame.method === "turn/steer");
  assert.deepEqual(turnStart.params.input.map((input) => input.type), ["text", "localImage", "mention", "skill"]);
  assert.equal(turnStart.params.approvalPolicy, "never");
  assert.deepEqual(turnStart.params.sandboxPolicy, { type: "dangerFullAccess" });
  const threadStart = frames.find((frame) => frame.method === "thread/start");
  assert.equal(threadStart.params.approvalPolicy, "never");
  assert.equal(threadStart.params.sandbox, "danger-full-access");
  assert.equal(Object.hasOwn(threadStart.params, "sandboxPolicy"), false);
  assert.equal(turnSteer.params.expectedTurnId, "turn-running");
  assert.equal(turnSteer.params.input[0].text, "Keep the active turn on the accepted route.");
  const chatThreadStartIndex = frames.findLastIndex((frame) => (
    frame.direction === "client_to_server" && frame.method === "thread/start"
  ));
  const canonicalLaunchSequence = frames
    .slice(chatThreadStartIndex)
    .filter((frame, index) => (
      (index === 0 && frame.method === "thread/start")
      || (frame.method === "turn/start" && frame.params?.threadId === chat.body.threadId)
      || (
        frame.method === "turn/completed"
        && frame.params?.threadId === chat.body.threadId
        && frame.params?.turn?.id === chat.body.turnId
      )
      || (frame.method === "thread/read" && frame.params?.threadId === chat.body.threadId)
    ))
    .map((frame) => frame.method);
  assert.deepEqual(canonicalLaunchSequence, ["thread/start", "turn/start", "turn/completed", "thread/read", "thread/read"]);
  const canonicalReads = frames.slice(chatThreadStartIndex).filter((frame) => frame.method === "thread/read" && frame.params?.threadId === chat.body.threadId);
  assert.deepEqual(canonicalReads.map(frame => frame.params.includeTurns), [false, true]);
  const canonicalRead = canonicalReads[1];
  assert.equal(canonicalRead.direction, "client_to_server");
  assert.equal(canonicalRead.params.threadId, chat.body.threadId);
  assert.equal(canonicalRead.params.includeTurns, true);
});

test("Agent launch fails closed when canonical thread/read omits the completed turn", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "opl-webui-canonical-readback-test-"));
  const transport = new CodexAppServerTransport({
    command: process.execPath,
    args: [fixture],
    cwd: directory,
    env: { ...process.env, FAKE_APP_SERVER_OMIT_COMPLETED_TURN_READBACK: "1" },
    requestTimeoutMs: 2_000,
    turnTimeoutMs: 2_000
  });
  t.after(() => transport.stop());

  await assert.rejects(
    transport.sendMessage({ prompt: "Require canonical completion.", inputs: [] }),
    (error) => (
      error.code === "invalid_app_server_response"
      && error.message === "thread/read did not confirm the completed turn on the canonical thread"
    )
  );
});

test("loopback HTTP host exposes the dedicated Gateway secret route without generic action payloads", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "opl-webui-gateway-test-"));
  const transport = new CodexAppServerTransport({
    command: process.execPath,
    args: [fixture],
    cwd: directory,
    env: process.env,
    requestTimeoutMs: 2_000,
    turnTimeoutMs: 2_000
  });
  const calls = [];
  const host = await createWebUiHost({
    transport,
    opl: {
      readState: async () => ({}),
      readFullDrilldown: async () => ({}),
      readContribution: async () => ({}),
      executeAction: async () => { throw new Error("generic action must not receive Gateway credentials"); }
    },
    gatewayAccountLogin: async (request) => {
      calls.push(request);
      return { ok: true, stateRefreshRequired: true };
    },
    webRoot: directory
  });
  t.after(async () => {
    await host.close();
  });
  const result = await post(host.url, "/api/opl-runtime/gateway-account-login", {
    email: "user@example.com",
    password: "route-secret"
  });
  assert.deepEqual(result, { status: 200, body: { ok: true, stateRefreshRequired: true } });
  assert.deepEqual(calls, [{ email: "user@example.com", password: "route-secret" }]);
});

test("loopback HTTP host exposes the dedicated Connect approval route without generic actions", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "opl-webui-connect-approval-test-"));
  const transport = new CodexAppServerTransport({
    command: process.execPath,
    args: [fixture],
    cwd: directory,
    env: process.env,
    requestTimeoutMs: 2_000,
    turnTimeoutMs: 2_000
  });
  const calls = [];
  const host = await createWebUiHost({
    transport,
    opl: {
      readState: async () => ({}),
      readFullDrilldown: async () => ({}),
      readContribution: async () => ({}),
      executeAction: async () => { throw new Error("approval must not use generic actions"); }
    },
    connectionAccessApproval: async (request) => {
      calls.push(request);
      return { ok: true, stateRefreshRequired: true };
    },
    webRoot: directory
  });
  t.after(async () => { await host.close(); });

  const result = await post(host.url, "/api/opl-runtime/connection-access-approve", { requestId: "request-123" });
  assert.deepEqual(result, { status: 200, body: { ok: true, stateRefreshRequired: true } });
  assert.deepEqual(calls, [{ requestId: "request-123" }]);
});

test("loopback HTTP host sends model credentials only through the dedicated stdin bridge", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "opl-webui-codex-key-test-"));
  const transport = new CodexAppServerTransport({
    command: process.execPath,
    args: [fixture],
    cwd: directory,
    env: process.env,
    requestTimeoutMs: 2_000,
    turnTimeoutMs: 2_000
  });
  const calls = [];
  const host = await createWebUiHost({
    transport,
    opl: {
      readState: async () => ({}),
      readFullDrilldown: async () => ({}),
      readContribution: async () => ({}),
      executeAction: async () => { throw new Error("generic action must not receive API keys"); }
    },
    codexApiKeyConfiguration: async (request) => {
      calls.push(request.apiKey);
      return { ok: true, stateRefreshRequired: true };
    },
    webRoot: directory
  });
  t.after(async () => {
    await host.close();
  });
  const result = await post(host.url, "/api/opl-runtime/configure-codex", {
    apiKey: "route-api-key"
  });
  assert.deepEqual(result, { status: 200, body: { ok: true, stateRefreshRequired: true } });
  assert.deepEqual(calls, ["route-api-key"]);
});

test("cloud-shaped HTTP host protects renderer, APIs, uploads, and SSE with the OPL Studio session ABI", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "opl-webui-cloud-auth-"));
  const appServerLog = path.join(directory, "app-server.jsonl");
  await writeFile(path.join(directory, "index.html"), "<!doctype html><title>Cloud Studio</title>", "utf8");
  await writeFile(path.join(directory, "workspace-note.md"), "# Workspace note\n", "utf8");
  const transport = new CodexAppServerTransport({
    command: process.execPath,
    args: [fixture],
    cwd: directory,
    env: { ...process.env, FAKE_APP_SERVER_LOG: appServerLog, FAKE_APP_SERVER_PENDING_APPROVAL: "1" },
    requestTimeoutMs: 2_000,
    turnTimeoutMs: 2_000
  });
  const host = await createWebUiHost({
    transport,
    opl: {
      readState: async () => ({}),
      readInitialize: async () => ({}),
      readFullDrilldown: async () => ({}),
      readContribution: async () => ({}),
      readDomainDetailView: async () => ({}),
      executeAction: async () => ({})
    },
    webRoot: directory,
    env: {
      ...process.env,
      OPL_DATA_DIR: directory,
      OPL_WEBUI_DEPLOYMENT_MODE: "cloud",
      OPL_WEBUI_AUTH_MODE: "password",
      OPL_WEBUI_USERNAME: "opl",
      OPL_WEBUI_PASSWORD: "cloud-password",
      OPL_WEBUI_SESSION_SECRET: "0123456789abcdef0123456789abcdef"
    }
  });
  t.after(() => host.close());

  const anonymousRenderer = await fetch(`${host.url}/`, { redirect: "manual" });
  assert.equal(anonymousRenderer.status, 302);
  assert.equal(anonymousRenderer.headers.get("location"), "/login");
  const anonymousAsset = await fetch(`${host.url}/workspace-note.md`, { redirect: "manual" });
  assert.equal(anonymousAsset.status, 302);
  assert.equal(anonymousAsset.headers.get("location"), "/login");
  assert.equal((await fetch(`${host.url}/api/capabilities`)).status, 401);
  assert.equal((await fetch(`${host.url}/api/opl-events`)).status, 401);
  assert.equal((await fetch(`${host.url}/healthz`)).status, 200);
  assert.equal((await fetch(`${host.url}/readyz`)).status, 200);

  const failedLogin = await fetch(`${host.url}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "opl", password: "wrong" })
  });
  assert.equal(failedLogin.status, 401);
  const login = await fetch(`${host.url}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "opl", password: "cloud-password" })
  });
  assert.equal(login.status, 200);
  const loginBody = await login.json();
  const cookie = login.headers.get("set-cookie").split(";")[0];
  assert.match(cookie, /^opl-studio-session=/);
  assert.equal((await fetch(`${host.url}/`, { headers: { cookie } })).status, 200);
  assert.equal((await fetch(`${host.url}/api/capabilities`, { headers: { cookie } })).status, 200);
  const asset = await fetch(`${host.url}/workspace-note.md`, { headers: { cookie } });
  assert.equal(asset.status, 200);
  assert.equal(await asset.text(), "# Workspace note\n");
  assert.equal(asset.headers.get("cache-control"), "private, no-cache");
  const missingStatic = await fetch(`${host.url}/missing-static-asset.js`, { headers: { cookie } });
  assert.equal(missingStatic.status, 404);
  assert.equal(missingStatic.headers.get("cache-control"), "no-store");
  const etag = asset.headers.get("etag");
  assert.ok(etag?.startsWith('W/"'));
  const cached = await fetch(`${host.url}/workspace-note.md`, { headers: { cookie, "if-none-match": etag } });
  assert.equal(cached.status, 304);
  const head = await fetch(`${host.url}/workspace-note.md`, { method: "HEAD", headers: { cookie } });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
  const traversal = await fetch(`${host.url}/..%2f..%2fetc/passwd`, { headers: { cookie } });
  assert.equal(traversal.status, 403);
  const postAsset = await fetch(`${host.url}/workspace-note.md`, { method: "POST", headers: { cookie } });
  assert.equal(postAsset.status, 405);

  const noCsrf = await fetch(`${host.url}/api/inputs`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ kind: "files" })
  });
  assert.equal(noCsrf.status, 403);
  const mutationHeaders = { cookie, "x-csrf-token": loginBody.csrfToken };
  const postJson = (route, payload, headers = mutationHeaders) => fetch(host.url + route, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(4_000)
  });
  const acceptanceRoute = "/api/send-message?waitFor=accepted";
  const message = { prompt: "Complete the accepted conversation", permissions: ":workspace" };
  assert.equal((await postJson(acceptanceRoute, message, {})).status, 401);
  assert.equal((await postJson(acceptanceRoute, message, { cookie })).status, 403);
  const pendingApproval = once(transport, "serverRequest").then(([request]) => request);
  const accepted = await postJson(acceptanceRoute, message);
  assert.equal(accepted.status, 202);
  const approvalRequest = await pendingApproval;
  const { threadId, turnId } = approvalRequest.params;
  assert.deepEqual(await accepted.json(), {
    executor: "codex_app_server", transport: "stdio_json_rpc", threadId, turnId
  });
  const readTurn = async () => {
    const response = await postJson("/api/threads/read", { threadId, includeTurns: true });
    assert.equal(response.status, 200);
    const thread = await response.json();
    assert.equal(thread.id, threadId);
    return thread.turns.find(turn => turn.id === turnId);
  };
  assert.equal((await readTurn()).status, "inProgress");
  assert.equal(transport.activeTurns.has(turnId), true);
  assert.equal((await transport.runWhenIdle(() => assert.fail("accepted turn still owns the transport"))).status, "deferred");
  assert.equal((await postJson("/api/codex/respond-request", {
    id: approvalRequest.id, response: { result: { decision: "decline" } }
  })).status, 200);
  await transport.whenIdle();
  assert.equal(transport.activeTurns.has(turnId), false);
  const turn = await readTurn();
  assert.equal(turn.status, "completed");
  assert.equal(turn.items.at(-1).text, `completed ${turnId}`);
  const rpcCalls = (await readFile(appServerLog, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.equal(rpcCalls.filter(call => call.direction === "client_to_server" && call.method === "turn/start").length, 1);

  const workspaceAction = (request) => fetch(`${host.url}/api/opl/action`, {
    method: "POST", headers: { ...mutationHeaders, "content-type": "application/json" },
    body: JSON.stringify({ actionId: "workspace_root_set", ...request })
  });
  const workspaceWrite = await workspaceAction({ dryRun: false, payload: { path: directory } });
  assert.equal(workspaceWrite.status, 403);
  assert.equal((await workspaceWrite.json()).error.code, "workspace_root_read_only");
  assert.equal((await workspaceAction({ mode: "execute", payload: { path: directory } })).status, 403);
  assert.equal((await workspaceAction({ dryRun: true, payload: { path: directory } })).status, 200);
  assert.equal((await workspaceAction({ packageId: "fixture", dryRun: false })).status, 200);
  const createdResponse = await fetch(`${host.url}/api/inputs`, {
    method: "POST",
    headers: { ...mutationHeaders, "content-type": "application/json" },
    body: JSON.stringify({ kind: "files" })
  });
  assert.equal(createdResponse.status, 201);
  const created = await createdResponse.json();
  const uploaded = await fetch(`${host.url}/api/inputs/${created.id}/files?path=note.txt`, {
    method: "PUT",
    headers: mutationHeaders,
    body: "cloud input"
  });
  assert.equal(uploaded.status, 201);
  const completed = await fetch(`${host.url}/api/inputs/${created.id}/complete`, {
    method: "POST",
    headers: { ...mutationHeaders, "content-type": "application/json" },
    body: "{}"
  });
  assert.equal(completed.status, 200);
  assert.equal((await completed.json()).inputs[0].cleanupToken, created.id);
  const logout = await fetch(`${host.url}/api/auth/logout`, { method: "POST", headers: mutationHeaders });
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get("set-cookie"), /Max-Age=0/);
});


test("trusted path entry keeps renderer boot, login, session and SSE in the same Workspace", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "opl-webui-prefix-"));
  await writeFile(path.join(directory, "index.html"), '<!doctype html><html><head><script src="./renderer.js"></script></head><body></body></html>');
  await writeFile(path.join(directory, "renderer.js"), 'globalThis.rendererLoaded = true;');
  const transport = new CodexAppServerTransport({
    command: process.execPath, args: [fixture], cwd: directory, env: process.env,
    requestTimeoutMs: 2_000, turnTimeoutMs: 2_000
  });
  const host = await createWebUiHost({
    transport, webRoot: directory,
    opl: { readState: async () => ({ profile: "fast" }) },
    env: { ...process.env, OPL_DATA_DIR: directory, OPL_WEBUI_DEPLOYMENT_MODE: "cloud",
      OPL_WEBUI_PASSWORD: "cloud-password", OPL_WEBUI_SESSION_SECRET: "0123456789abcdef0123456789abcdef" }
  });
  t.after(async () => { await host.close(); await rm(directory, { recursive: true, force: true }); });
  const prefix = "/w/workspace_0123456789abcdef0123456789abcdef";
  const headers = { "x-forwarded-prefix": prefix };
  for (const entry of ["/settings", "/guid", "/first-run", "/startup-gate"]) {
    const redirect = await fetch(`${host.url}${entry}`, { headers, redirect: "manual" });
    assert.equal(redirect.status, 302);
    assert.equal(redirect.headers.get("location"), `${prefix}/login`);
  }
  const loginPage = await (await fetch(`${host.url}/login`, { headers })).text();
  assert.ok(loginPage.includes("fetch('./api/auth/login'"));
  assert.ok(loginPage.includes("location.replace('./?postLoginSetupCheck=1')"));
  const login = await fetch(`${host.url}/api/auth/login`, {
    method: "POST", headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ username: "opl", password: "cloud-password" })
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  assert.ok(login.headers.get("set-cookie").includes(`; Path=${prefix}/;`));
  const body = await login.json();
  const authenticated = { ...headers, cookie };
  const html = await (await fetch(`${host.url}/`, { headers: authenticated })).text();
  assert.equal(html.match(/<base /g)?.length, 1);
  assert.ok(html.includes(`<base href="${prefix}/">`));
  assert.ok(html.indexOf("<base ") < html.indexOf('src="./renderer.js"'));
  const encodedIndex = await (await fetch(`${host.url}/%69ndex.html`, { headers: authenticated })).text();
  assert.ok(encodedIndex.includes(`<base href="${prefix}/">`));
  assert.equal(html.match(/__DSH_BOOT_READY__.*resolve/g)?.length, 1);
  for (const entry of ["/guid", "/first-run", "/startup-gate"]) {
    const page = await fetch(`${host.url}${entry}`, { headers: authenticated, redirect: "manual" });
    assert.equal(page.status, 200, entry);
    const pageHtml = await page.text();
    assert.ok(pageHtml.includes(`<base href="${prefix}/">`));
    assert.ok(pageHtml.includes("__DSH_BOOT_READY__"));
    const head = await fetch(`${host.url}${entry}`, { method: "HEAD", headers: authenticated });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
  }
  assert.equal((await fetch(`${host.url}/missing.js`, { headers: authenticated })).status, 404);
  const base = new URL(prefix + "/", host.url);
  assert.equal(new URL("./renderer.js", base).pathname, `${prefix}/renderer.js`);
  assert.equal(await (await fetch(`${host.url}/renderer.js`, { headers: authenticated })).text(), 'globalThis.rendererLoaded = true;');
  assert.equal((await fetch(`${host.url}/api/opl/state?profile=fast`, { headers: authenticated })).status, 200);
  const events = await fetch(`${host.url}/api/opl-events`, { headers: authenticated });
  assert.equal(events.status, 200);
  assert.match(events.headers.get("content-type"), /text\/event-stream/);
  await events.body.cancel();
  const logout = await fetch(`${host.url}/api/auth/logout`, {
    method: "POST", headers: { ...authenticated, "x-csrf-token": body.csrfToken }
  });
  assert.equal(logout.status, 200);
  assert.ok(logout.headers.get("set-cookie").includes(`; Path=${prefix}/;`));
});

test("cloud /login CSP allows Cloudflare Insights beacon, supports remember=false session, and /proxy/teams forwards authenticated frames", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "opl-webui-proxy-"));
  await writeFile(path.join(directory, "index.html"), "<!doctype html><html><head></head><body>ok</body></html>");
  const seenEmbedHeaders = [];
  const seenUpstreamUrls = [];
  const upstream = http.createServer((req, res) => {
    seenEmbedHeaders.push(req.headers["x-opl-workbench-embed"] ?? null);
    seenUpstreamUrls.push(req.url ?? "/");
    if ((req.url ?? "/") === "/assets/missing.js") {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=3600" });
      res.end("not found");
      return;
    }
    if ((req.url ?? "/").startsWith("/assets/")) {
      res.writeHead(200, { "content-type": "application/javascript; charset=utf-8", "cache-control": "public, max-age=3600" });
      res.end("console.log('asset-ok');");
      return;
    }
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "set-cookie": "upstream=should-not-leak; Path=/"
    });
    res.end("<!doctype html><html><head><title>Team</title></head><body>team-ok</body></html>");
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const address = upstream.address();
  const upstreamOrigin = `http://127.0.0.1:${address.port}`;

  const transport = new CodexAppServerTransport({
    command: process.execPath, args: [fixture], cwd: directory, env: process.env,
    requestTimeoutMs: 2_000, turnTimeoutMs: 2_000
  });
  const host = await createWebUiHost({
    transport,
    webRoot: directory,
    opl: { readState: async () => ({ profile: "fast" }) },
    env: {
      ...process.env,
      OPL_DATA_DIR: directory,
      OPL_WEBUI_DEPLOYMENT_MODE: "cloud",
      OPL_WEBUI_PASSWORD: "cloud-password",
      OPL_WEBUI_SESSION_SECRET: "0123456789abcdef0123456789abcdef"
    }
  });
  const realTeamBots = host.context.get("oplTeamBots");
  realTeamBots.embedTarget = () => ({ origin: upstreamOrigin, embedSecret: "secret-embed-token-012345" });
  const realSuperagent = host.context.get("oplSuperagent");
  realSuperagent.embedTarget = () => ({ origin: upstreamOrigin, embedSecret: "secret-superagent-token-0123" });
  t.after(async () => {
    await host.close();
    await new Promise((resolve) => upstream.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });

  const loginRes = await fetch(`${host.url}/login`);
  assert.equal(loginRes.status, 200);
  const csp = loginRes.headers.get("content-security-policy") ?? "";
  assert.match(csp, /https:\/\/static\.cloudflareinsights\.com/);
  assert.match(csp, /https:\/\/cloudflareinsights\.com/);

  assert.equal((await fetch(`${host.url}/proxy/teams/`, { redirect: "manual" })).status, 401);

  const loginSessionRes = await fetch(`${host.url}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "opl", password: "cloud-password", remember: false })
  });
  assert.equal(loginSessionRes.status, 200);
  const cookieHeader = loginSessionRes.headers.get("set-cookie");
  assert.doesNotMatch(cookieHeader, /Max-Age=/);

  const cookie = cookieHeader.split(";")[0];
  const redirectRes = await fetch(`${host.url}/proxy/teams`, {
    headers: { cookie },
    redirect: "manual"
  });
  assert.equal(redirectRes.status, 302);
  assert.equal(redirectRes.headers.get("location"), "/proxy/teams/");

  const proxyRes = await fetch(`${host.url}/proxy/teams/`, {
    headers: { cookie }
  });
  assert.equal(proxyRes.status, 200);
  assert.equal(proxyRes.headers.get("set-cookie"), null);
  assert.equal(proxyRes.headers.get("cache-control"), "private, no-cache");
  const proxyHtml = await proxyRes.text();
  assert.match(proxyHtml, /<base href="\/proxy\/teams\/">/);
  assert.match(proxyHtml, /team-ok/);

  const assetRes = await fetch(`${host.url}/proxy/teams/assets/index-DhwETCdw.js`, {
    headers: { cookie }
  });
  assert.equal(assetRes.status, 200);
  assert.match(assetRes.headers.get("cache-control") ?? "", /^private,/);
  assert.doesNotMatch(assetRes.headers.get("cache-control") ?? "", /\bpublic\b/);
  assert.match(await assetRes.text(), /asset-ok/);

  const missingProxyRes = await fetch(`${host.url}/proxy/teams/assets/missing.js`, {
    headers: { cookie }
  });
  assert.equal(missingProxyRes.status, 404);
  assert.equal(missingProxyRes.headers.get("cache-control"), "no-store");

  const pluginsRes = await fetch(`${host.url}/proxy/teams/plugins/?scope=web`, {
    headers: { cookie }
  });
  assert.equal(pluginsRes.status, 200);

  const superagentAssetRes = await fetch(`${host.url}/proxy/superagent/assets/index.js`, {
    headers: { cookie }
  });
  assert.equal(superagentAssetRes.status, 200);

  assert.deepEqual(seenUpstreamUrls, ["/", "/assets/index-DhwETCdw.js", "/assets/missing.js", "/plugins/?scope=web", "/assets/index.js"]);
  assert.deepEqual(seenEmbedHeaders, [
    "secret-embed-token-012345",
    "secret-embed-token-012345",
    "secret-embed-token-012345",
    "secret-embed-token-012345",
    "secret-superagent-token-0123"
  ]);
});
