import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { gunzipSync } from "node:zlib";
import { createLinkCompanion, LINK_SCHEMA } from "../../plugins/core/opl-host-core/src/link-companion.mjs";
import { createLinkHostClient } from "../../plugins/core/opl-host-core/src/link-host-client.mjs";
import { OplHostCore } from "../../plugins/core/opl-host-core/src/service.mjs";
import { LinkLoopback, LINK_VIRTUAL_PORT } from "../../plugins/core/opl-host-core/src/link-loopback.mjs";
import { projectThreadForLink, slimTimelineItem } from "../../plugins/core/opl-host-core/src/link-thread-projection.mjs";
import { createThreadWorkspaceService } from "../../plugins/core/opl-host-core/src/thread-workspace-service.mjs";
import { CodexAppServerTransport } from "../../plugins/core/opl-codex-native/src/app-server-transport.mjs";
import { createWebUiHost } from "./http-host.mjs";
import { createWebUiAuth } from "../../packages/host-kit/webui-auth.mjs";

const fixture = new URL("./fixtures/fake-app-server.mjs", import.meta.url).pathname;

async function hostWithLinkOwner(t, { linkHostClient, linkInternetFactory, env = {} }) {
  const root = await mkdtemp(path.join(os.tmpdir(), "opl-link-owner-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const lifecycle = { start: async () => {}, close: async () => {}, capabilities: () => ({}) };
  const core = new OplHostCore({
    codex: Object.assign(new EventEmitter(), lifecycle, { threads: { readThread: async () => ({}) } }),
    framework: lifecycle,
    mcpApps: { dispose() {} },
    linkHostClient, linkInternetFactory,
    env: { OPL_DATA_DIR: root, OPL_LINK_ALLOW_LOOPBACK_HTTP: "1", ...env }
  });
  const webServer = { register: () => () => {} };
  core.attachHostContext({ get: name => name === "webServer" ? webServer : undefined });
  t.after(() => core.close());
  await core.start();
  return core;
}

const noInstallation = () => ({ menuBarInstalled: false, cliAvailable: false, serviceInstalled: false });

test("standalone Link owns management and relay at Studio startup", async t => {
  const calls = [];
  const status = { running: true, remoteEnabled: true, relay: { status: "ready" } };
  const requests = {
    status,
    enableRemote: status,
    disableRemote: { remoteEnabled: false, relay: { status: "disabled" } },
    reconnectRemote: { remoteEnabled: true, relay: { status: "reconnecting" } },
    pair: { schema: LINK_SCHEMA, code: "fixture-code" },
    revoke: {},
    setHarnesses: { harnesses: [{ id: "codex" }], enabledHarnesses: ["codex"] },
    setPreferences: { config: { singleIconCooperation: false } }
  };
  const core = await hostWithLinkOwner(t, {
    linkHostClient: createLinkHostClient({
      appPaths: [],
      invokeControl: async (_directory, request) => {
        calls.push(request);
        return requests[request.command];
      }
    }),
    linkInternetFactory: () => assert.fail("The embedded Relay must not start while the standalone host owns Link")
  });
  assert.equal(core.standaloneLinkHost, true);
  const devices = await core.invoke("readLinkDevices");
  assert.equal(devices.hostMode, "standalone");
  assert.deepEqual(devices.internet, { status: "ready", enabled: true });
  assert.deepEqual(await core.invoke("enableLinkInternet"), { status: "ready", enabled: true });
  assert.deepEqual(await core.invoke("disableLinkInternet"), { status: "disabled", enabled: false });
  assert.deepEqual(await core.invoke("reconnectLinkInternet"), { status: "reconnecting", enabled: true });
  assert.deepEqual(await core.invoke("createLinkPairing"), requests.pair);
  assert.deepEqual(await core.invoke("revokeLinkDevice", { id: "phone" }), { id: "phone", revoked: true });
  assert.deepEqual(await core.invoke("setLinkHarnesses", { harnesses: ["codex"] }), requests.setHarnesses);
  assert.deepEqual(await core.invoke("setLinkPreferences", { singleIconCooperation: false }), requests.setPreferences);
  assert.deepEqual(calls.filter(request => request.command !== "status"), [
    { command: "enableRemote" },
    { command: "disableRemote" },
    { command: "reconnectRemote" },
    { command: "pair" },
    { command: "revoke", id: "phone" },
    { command: "setHarnesses", harnesses: ["codex"] },
    { command: "setPreferences", singleIconCooperation: false }
  ]);
});

test("desktop delegates Link to Fleet Bridge even when its phone access plugin is stopped", async t => {
  for (const fleetInstalled of [true, false]) {
    const core = await hostWithLinkOwner(t, {
      env: { OPL_DESKTOP_CARRIER: "1", OPL_DISABLE_DESKTOP_EMBEDDED_LINK_INTERNET: fleetInstalled ? "0" : "1" },
      linkHostClient: {
        probeStatus: async () => null,
        detectInstallation: async () => ({ ...noInstallation(),
          fleetBridge: { installed: fleetInstalled, running: false, fleetLinkEnabled: false } })
      },
      linkInternetFactory: () => assert.fail("Desktop must not create a second relay")
    });
    assert.equal((await core.invoke("readLinkDevices")).fleetBridge.installed, fleetInstalled);
  }
});

test("Studio retains embedded Link offline and stops it before delegating to a newly online host", async t => {
  const events = [];
  const status = { running: true };
  let standalone;
  const linkHostClient = {
    probeStatus: async () => standalone,
    detectInstallation: noInstallation,
    readDevices: async () => { events.push("standalone-read"); return { hostMode: "standalone" }; }
  };
  const core = await hostWithLinkOwner(t, {
    linkHostClient,
    linkInternetFactory: async () => {
      const disabled = { status: "disabled", enabled: false };
      let internet = disabled;
      return {
        startAccountLifecycle: () => events.push("embedded-start"),
        close: async () => events.push("embedded-close"),
        status: () => internet,
        enable: async () => internet = { status: "ready", enabled: true },
        disable: async () => internet = disabled,
        reconnect: async () => internet
      };
    }
  });
  assert.deepEqual(events, ["embedded-start"]);
  const embedded = await core.invoke("readLinkDevices");
  assert.equal(embedded.hostMode, "embedded");
  assert.equal(embedded.standaloneAvailable, false);
  assert.deepEqual(embedded.internet, { status: "disabled", enabled: false });
  assert.deepEqual(await core.invoke("enableLinkInternet"), { status: "ready", enabled: true });
  assert.deepEqual(await core.invoke("reconnectLinkInternet"), { status: "ready", enabled: true });
  assert.deepEqual(await core.invoke("disableLinkInternet"), { status: "disabled", enabled: false });
  const pair = await core.invoke("createLinkPairing", { endpoint: "http://127.0.0.1:8765" });
  assert.equal(pair.endpoint, "http://127.0.0.1:8765/");
  assert.deepEqual(await core.invoke("revokeLinkDevice", { id: "phone" }), { id: "phone", revoked: true });
  const narrowed = await core.invoke("setLinkHarnesses", { harnesses: ["codex"] });
  assert.deepEqual(narrowed.enabledHarnesses, ["codex"]);
  assert.equal(narrowed.harnesses.find(item => item.id === "codex")?.enabled, true);
  assert.equal(narrowed.harnesses.some(item => item.id === "antigravity-cli"), false);
  await core.invoke("setLinkHarnesses", { harnesses: ["codex", "antigravity-cli"] });

  standalone = status;
  const [first, second] = await Promise.all([core.invoke("readLinkDevices"), core.invoke("readLinkDevices")]);
  assert.deepEqual([first.hostMode, second.hostMode], ["standalone", "standalone"]);
  assert.deepEqual(events, ["embedded-start", "embedded-close", "standalone-read", "standalone-read"]);
  standalone = null;
  assert.equal((await core.invoke("readLinkDevices")).hostMode, "embedded");
  assert.equal(events.at(-1), "embedded-start");
});

test("Studio fences the embedded relay around standalone service installation and shutdown", async t => {
  const events = [];
  let running = false;
  let installed = false;
  let embeddedEnabled = true;
  const status = () => running ? { running, service: { installed, active: installed } } : null;
  const core = await hostWithLinkOwner(t, {
    linkHostClient: {
      probeStatus: async () => status(),
      detectInstallation: async () => ({ ...noInstallation(), serviceInstalled: installed }),
      startStandaloneDaemon: async ({ installService }) => {
        assert.equal(installService, true);
        events.push("standalone-start");
        running = installed = true;
      },
      serviceAction: async ({ action }) => {
        assert.equal(action, "uninstall");
        events.push("standalone-uninstall");
        installed = false;
      },
      shutdown: async () => { events.push("standalone-stop"); running = false; },
      waitForStatus: async () => status(),
      readDevices: async () => ({ hostMode: "standalone", service: status().service })
    },
    linkInternetFactory: async () => ({
      startAccountLifecycle: () => events.push("embedded-start"),
      close: async () => events.push("embedded-close"),
      async disable() { embeddedEnabled = false; events.push("embedded-unpublish"); },
      async enable() { embeddedEnabled = true; events.push("embedded-enable"); },
      status: () => ({ status: embeddedEnabled ? "ready" : "disabled", enabled: embeddedEnabled })
    })
  });
  assert.deepEqual(await core.invoke("setLinkBackgroundService", { enabled: true }), {
    hostMode: "standalone", service: { installed: true, active: true }
  });
  const embedded = await core.invoke("setLinkBackgroundService", { enabled: false });
  assert.equal(embedded.hostMode, "embedded");
  assert.deepEqual(embedded.internet, { status: "ready", enabled: true });
  assert.deepEqual(embedded.service, { installed: false, active: false });
  assert.deepEqual(events, [
    "embedded-start", "embedded-unpublish", "embedded-close", "standalone-start",
    "standalone-uninstall", "standalone-stop", "embedded-start", "embedded-enable"
  ]);
});

test("Link Host client uses the private JSON-line control socket and rejects unsafe paths", { skip: process.platform === "win32" }, async t => {
  const dataDir = await mkdtemp("/tmp/opl-link-");
  const privatePath = path.join(dataDir, "daemon.sock");
  const socketPath = path.join(dataDir, "control.sock");
  const client = createLinkHostClient({ dataDir, appPaths: [] });
  const requests = [];
  const server = createServer(socket => {
    socket.once("data", data => {
      const request = JSON.parse(data);
      requests.push(request);
      socket.end(JSON.stringify(request.command === "status"
        ? { ok: true, value: { running: true, hostName: "Link computer", devices: [], remoteEnabled: false, config: { singleIconCooperation: false } } }
        : { ok: false, code: "link_account_required", message: "Sign in" }));
    });
  });
  t.after(async () => {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  });
  await writeFile(socketPath, "regular file", { mode: 0o600 });
  assert.equal(await client.probeStatus(), null);
  await rm(socketPath);
  server.listen(privatePath);
  await once(server, "listening");
  await chmod(privatePath, 0o600);
  await symlink(privatePath, socketPath);
  assert.equal(await client.probeStatus(), null);
  assert.deepEqual(requests, []);
  await new Promise(resolve => server.close(resolve));
  await rm(socketPath);
  server.listen(socketPath);
  await once(server, "listening");
  await chmod(socketPath, 0o644);
  assert.equal(await client.probeStatus(), null);
  await chmod(socketPath, 0o600);
  assert.equal((await client.probeStatus()).running, true);
  const readback = await client.readDevices();
  assert.deepEqual(readback.host, { id: "Link computer", name: "Link computer" });
  assert.deepEqual(readback.internet, { status: "disabled", enabled: false });
  assert.equal(readback.menuBar.singleIconCooperation, false);
  await assert.rejects(client.enableInternet(), { code: "link_account_required", message: "Sign in" });
  assert.deepEqual(requests, [{ command: "status" }, { command: "status" }, { command: "enableRemote" }]);
});

async function post(url, route, body, token, headers = {}) {
  return fetch(`${url}${route}`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: JSON.stringify(body) });
}
async function pairing(base, headers = {}) {
  const response = await post(base, "/api/link/pair", { endpoint: base }, undefined, headers);
  assert.equal(response.status, 200); const value = await response.json();
  const claimed = await post(base, "/api/link/claim", { code: value.code, deviceName: "Test iPhone" }, undefined, headers);
  assert.equal(claimed.status, 200); return { pair: value, claim: await claimed.json() };
}
const streamBuffers = new WeakMap();
async function nextFrame(reader) {
  let buffer = streamBuffers.get(reader) ?? "";
  for (;;) {
    const boundary = buffer.indexOf("\n\n");
    if (boundary >= 0) {
      const chunk = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2); streamBuffers.set(reader, buffer);
      const data = chunk.split("\n").find(line => line.startsWith("data: "));
      if (data) return JSON.parse(data.slice(6));
      continue;
    }
    const { value, done } = await reader.read(); if (done) return null;
    buffer += new TextDecoder().decode(value);
  }
}
async function directHost(t, { now, secure = true, auth, core } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "opl-link-http-"));
  const hostCore = core ?? Object.assign(new EventEmitter(), { invoke: async (method, payload) => ({ method, payload }), capabilities: () => ({ appServerAvailable: true }) });
  const env = { OPL_DATA_DIR: root, ...(secure ? { OPL_LINK_ALLOW_LOOPBACK_HTTP: "1" } : {}) };
  const service = await createLinkCompanion({ hostCore, env, now, webAuth: auth, heartbeatMs: 20 });
  const server = http.createServer((req, res) => { void service.handle(req, res); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { await service.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true }); });
  return { root, service, hostCore, base };
}

async function threadHost(t, thread) {
  const calls = [];
  const core = Object.assign(new EventEmitter(), {
    async invoke(method, payload) { calls.push({ method, payload }); return thread; }
  });
  const host = await directHost(t, { core });
  const { claim } = await pairing(host.base);
  const request = (method, payload) => post(host.base, "/api/link/invoke", { method, payload: { threadId: thread.id, ...payload } }, claim.token);
  const read = async options => {
    const response = await request("readThread", options);
    assert.equal(response.status, 200);
    return (await response.json()).result;
  };
  return { ...host, calls, request, read, token: claim.token };
}

test("slim Link reads preserve messages and execution metadata while reducing multi-megabyte tool output", async t => {
  const output = "日志".repeat(350_000);
  const diff = "+新增\n".repeat(150_000);
  const reasoning = "分析".repeat(160_000);
  const items = [
    { id: "user", type: "userMessage", content: [{ type: "text", text: "user text ".repeat(250) }] },
    { id: "agent", type: "agentMessage", text: "agent text ".repeat(250) },
    { id: "command", type: "commandExecution", command: "make check", status: "failed", exitCode: 1, aggregatedOutput: output },
    { id: "change", type: "fileChange", status: "completed", changes: [{ path: "report.md", kind: { type: "update" }, diff }] },
    { id: "reasoning", type: "reasoning", summary: ["Reasoning summary"], content: [reasoning, reasoning] },
    { id: "mcp", type: "mcpToolCall", server: "test", tool: "search", arguments: { query: "results ".repeat(300) },
      result: { content: [{ type: "text", text: "result ".repeat(400) }], isError: false } },
    { id: "plan", type: "plan", text: "stage ".repeat(400) },
    { id: "tool", type: "futureTool", output: "output ".repeat(400) }
  ];
  const thread = { id: "thread-1", workspace: "/workspace", updatedAt: 42, status: { type: "idle" },
    turns: [{ id: "turn-1", status: "completed", items }] };
  const { read, calls } = await threadHost(t, thread);
  const legacy = await read({ includeTurns: true });
  assert.match(legacy.revision, /^[0-9a-f]{24}$/);
  assert.deepEqual(legacy, {
    ...thread,
    harnessId: "codex",
    harnessKind: "codex",
    harnessName: "Codex",
    readOnly: false,
    revision: legacy.revision
  });
  const slim = await read({ slim: true });
  assert.equal(slim.revision, legacy.revision);
  assert.ok(Buffer.byteLength(JSON.stringify(legacy)) > 4 * 1024 * 1024);
  assert.ok(Buffer.byteLength(JSON.stringify(slim)) < Buffer.byteLength(JSON.stringify(legacy)) / 100);
  assert.deepEqual(slim.turns[0].items.slice(0, 2), items.slice(0, 2));
  const [, , command, change, thought, mcp, plan, tool] = slim.turns[0].items;
  assert.equal(command.command, "make check");
  assert.equal(command.status, "failed");
  assert.equal(command.exitCode, 1);
  const inlineCommand = "python3 - <<'PY'\n" + "print('line')\n".repeat(400) + "PY";
  const slimmedInline = slimTimelineItem({ id: "cmd2", type: "commandExecution", status: "completed", command: inlineCommand, commandActions: [{ type: "unknown", command: inlineCommand }], aggregatedOutput: "ok" });
  assert.equal(slimmedInline.truncated, true);
  assert.equal(slimmedInline.commandActions, undefined);
  assert.ok(slimmedInline.command.length < 1600);
  const omittedBytes = Buffer.byteLength(output.slice(600, -900));
  assert.equal(command.aggregatedOutput, output.slice(0, 600) + "\n… [已省略 " + omittedBytes + " 字节，点按可查看完整内容] …\n" + output.slice(-900));
  assert.equal(command.fullBytes, Buffer.byteLength(output));
  assert.equal(change.fullBytes, Buffer.byteLength(diff));
  assert.deepEqual({ ...change.changes[0], diff }, items[3].changes[0]);
  assert.deepEqual(thought.summary, items[4].summary);
  assert.equal(thought.fullBytes, Buffer.byteLength(reasoning) * 2);
  assert.ok(thought.content.every(entry => entry.length < 900));
  assert.equal(mcp.tool, "search");
  assert.equal(mcp.result.content[0].type, "text");
  assert.equal(mcp.result.isError, false);
  for (const item of [command, change, thought, mcp, plan, tool]) {
    assert.equal(item.truncated, true);
    assert.ok(item.fullBytes > 1500);
  }
  assert.deepEqual(calls, Array.from({ length: 2 }, () => ({ method: "readThread", payload: { threadId: thread.id, includeTurns: true } })));
});

test("slim projection preserves approval diffs through the 65,536 UTF-8 byte boundary", () => {
  const diff = "界".repeat(21845) + "!";
  assert.equal(Buffer.byteLength(diff), 65536);
  const oversized = diff + "!";
  const changes = (id, status, ...diffs) => ({
    id, type: "fileChange", status,
    changes: diffs.map((value, index) => ({ path: index + ".md", kind: { type: "update" }, diff: value }))
  });
  const active = changes("active", "completed", diff, diff);
  const pending = changes("pending", "pending", diff);
  const progressing = changes("progressing", "inProgress", diff);
  const mixed = changes("mixed", "pending", diff, oversized);
  const historical = changes("historical", "completed", diff);
  const thread = { id: "thread-1", turns: [
    { id: "past", status: "completed", items: [historical, pending, progressing] },
    { id: "active", status: "inProgress", items: [active, mixed] }
  ] };
  const [past, current] = projectThreadForLink(thread, { slim: true }).turns;
  assert.deepEqual(past.items.slice(1), [pending, progressing]);
  assert.deepEqual(current.items[0], active);
  assert.equal(past.items[0].truncated, true);
  assert.ok(past.items[0].changes[0].diff.length < diff.length);
  assert.equal(current.items[1].truncated, true);
  assert.equal(current.items[1].fullBytes, 65536 + 65537);
  assert.equal(current.items[1].changes[0].diff, diff);
  assert.ok(current.items[1].changes[1].diff.length < oversized.length);
});

test("the message guard preserves text at the character limit and caps larger messages", () => {
  const limit = 524288;
  const atLimit = { id: "agent", type: "agentMessage", text: "📄".repeat(limit / 2) };
  assert.equal(slimTimelineItem(atLimit), atLimit);
  const overLimit = atLimit.text + "!";
  const agent = slimTimelineItem({ ...atLimit, text: overLimit });
  const user = slimTimelineItem({ id: "user", type: "userMessage", content: [{ type: "text", text: overLimit }] });
  for (const [item, preview] of [[agent, agent.text], [user, user.content[0].text]]) {
    assert.equal(item.truncated, true);
    assert.equal(item.fullBytes, Buffer.byteLength(overLimit));
    assert.ok(preview.length <= limit);
    assert.ok(preview.isWellFormed());
  }
});

test("Link windows keep older workspace artifacts and revisions detect streaming changes", async t => {
  const thread = { id: "thread-1", cwd: "/workspace", updatedAt: 42, status: { type: "active", activeFlags: [] },
    turns: Array.from({ length: 20 }, (_, i) => ({ id: "turn-" + i, status: "completed", items: [] })) };
  thread.turns[0].items.push(
    { id: "old-agent", type: "agentMessage", text: [
      "[Changed](./src/changed.mjs)", "[Report](/workspace/docs/report%20one.md#L2)",
      "[Relative](<./docs/report two.md>)", "[Parentheses](docs/report(3).md)", "[Sibling](/workspace-other/private.txt)",
      "[Traversal](/workspace/%2e%2e/private.txt)", "[Remote](https://example.test/file)",
      "[Drive](C%3A%5Cfile)", "[Bad escape](docs/%XX)", "[Backslash](docs%5Cfile)",
      "[NUL](docs/%00file)", "[Anchor](#heading)"
    ].join("\n") },
    { id: "old-change", type: "fileChange", changes: [{ path: "/workspace/src/changed.mjs", diff: "+text" }] }
  );
  const last = thread.turns.at(-1);
  const agent = { id: "live", type: "agentMessage", text: "Streaming A" };
  last.status = "inProgress";
  last.items.push(agent);
  const { read, request, calls } = await threadHost(t, thread);
  const tail = await read({ slim: true, tailTurns: 2 });
  assert.deepEqual(tail.turns.map(turn => turn.id), ["turn-18", "turn-19"]);
  assert.equal(tail.totalTurns, 20);
  assert.equal(tail.hasOlderTurns, true);
  assert.equal(tail.oldestTurnId, "turn-18");
  assert.deepEqual(tail.artifactsSummary, [
    { relativePath: "src/changed.mjs", kind: "changed" },
    { relativePath: "docs/report one.md", kind: "referenced" },
    { relativePath: "docs/report two.md", kind: "referenced" },
    { relativePath: "docs/report(3).md", kind: "referenced" }
  ]);
  assert.deepEqual(await read({ tailTurns: 2, ifRevision: tail.revision }), {
    id: thread.id, threadId: thread.id, totalTurns: 20, revision: tail.revision, unchanged: true
  });
  const page = await read({ beforeTurnId: tail.oldestTurnId, tailTurns: 2, ifRevision: tail.revision });
  assert.deepEqual(page.turns.map(turn => turn.id), ["turn-16", "turn-17"]);
  assert.equal(page.oldestTurnId, "turn-16");
  assert.equal(page.hasOlderTurns, true);
  assert.deepEqual(page.artifactsSummary, tail.artifactsSummary);
  assert.equal((await read({ beforeTurnId: "turn-19" })).turns.length, 15);
  const first = await read({ beforeTurnId: "turn-0" });
  assert.deepEqual(first.turns, []);
  assert.equal(first.oldestTurnId, null);
  assert.equal(first.hasOlderTurns, false);
  const missed = await request("readThread", { beforeTurnId: "compacted" });
  assert.equal(missed.status, 409);
  assert.equal((await missed.json()).error.code, "link_turn_not_found");
  const fallback = await read({ afterTurnId: "compacted" });
  assert.equal(fallback.oldestTurnId, "turn-5");
  assert.equal(fallback.turns.length, 15);
  assert.equal(fallback.hasOlderTurns, true);
  assert.equal((await read({ afterTurnId: "compacted", tailTurns: 200 })).hasOlderTurns, false);

  agent.text = "Streaming B";
  const live = await read({ afterTurnId: "turn-19", ifRevision: tail.revision });
  assert.notEqual(live.revision, tail.revision);
  assert.deepEqual(live.turns, [last]);
  last.items.push({ id: "next", type: "commandExecution", status: "inProgress", aggregatedOutput: "AB" });
  const updated = await read({ afterTurnId: "turn-19", ifRevision: live.revision });
  assert.notEqual(updated.revision, live.revision);
  last.items[1].status = "completed";
  const completed = await read({ afterTurnId: "turn-19", ifRevision: updated.revision });
  assert.notEqual(completed.revision, updated.revision);

  const before = calls.length;
  for (const options of [
    { slim: 1 }, { tailTurns: 0 }, { tailTurns: 201 }, { tailTurns: 1.5 }, { tailTurns: "2" },
    { beforeTurnId: "" }, { afterTurnId: "x".repeat(201) }, { ifRevision: "x".repeat(129) },
    { beforeTurnId: "turn-18", afterTurnId: "turn-19" }
  ]) {
    const response = await request("readThread", options);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, "invalid_link_request");
  }
  assert.equal(calls.length, before);
});

test("readThreadItem returns the canonical item in its own turn and caps extreme JSON by byte size", async t => {
  const normal = { id: "command", type: "commandExecution", aggregatedOutput: "logs ".repeat(800), status: "completed" };
  const huge = { id: "huge", type: "futureTool", blob: "界\0".repeat(1_000_000) };
  const thread = { id: "thread-1", turns: [{ id: "turn-0", items: [normal, huge] }, { id: "turn-1", items: [] }] };
  const { request } = await threadHost(t, thread);
  const response = await request("readThreadItem", { turnId: "turn-0", itemId: normal.id });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).result, {
    threadId: thread.id, turnId: "turn-0", item: normal, fullBytes: Buffer.byteLength(JSON.stringify(normal)), truncated: false
  });
  for (const ids of [{ turnId: "turn-1", itemId: normal.id }, { turnId: "turn-0", itemId: "missing" }]) {
    const missing = await request("readThreadItem", ids);
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).error.code, "link_item_not_found");
  }
  assert.equal((await request("readThreadItem", { turnId: "", itemId: normal.id })).status, 400);
  const capped = await request("readThreadItem", { turnId: "turn-0", itemId: huge.id });
  assert.equal(capped.status, 200);
  const { result } = await capped.json();
  assert.equal(result.truncated, true);
  assert.equal(result.item.id, huge.id);
  assert.equal(result.item.type, huge.type);
  assert.equal(result.fullBytes, Buffer.byteLength(JSON.stringify(huge)));
  assert.ok(result.fullBytes > 8 * 1024 * 1024);
  assert.ok(Buffer.byteLength(JSON.stringify(result.item)) <= 8 * 1024 * 1024);
  assert.equal(huge.blob.length, 2_000_000);
});

test("Link serves identical JSON through HTTP gzip and bounded binary Loopback reads", async t => {
  const thread = { id: "thread-1", turns: [{ id: "turn-1", items: [
    { id: "agent", type: "agentMessage", text: randomBytes(100 * 1024).toString("base64") }
  ] }] };
  const { base, hostCore, token } = await threadHost(t, thread);
  const body = Buffer.from(JSON.stringify({ method: "readThread", payload: { threadId: thread.id, tailTurns: 1 } }));
  const headers = { authorization: "Bearer " + token, "content-type": "application/json" };
  const route = "/api/link/invoke";
  const raw = encoding => new Promise((resolve, reject) => {
    const req = http.request(base + route, { method: "POST", headers: { ...headers, "accept-encoding": encoding } }, async res => {
      try {
        const chunks = [];
        for await (const bytes of res) chunks.push(bytes);
        resolve({ status: res.statusCode, headers: res.headers, bytes: Buffer.concat(chunks) });
      } catch (error) { reject(error); }
    });
    req.once("error", reject);
    req.end(body);
  });
  const plain = await raw("identity");
  assert.equal(plain.status, 200);
  assert.equal(plain.headers["content-encoding"], undefined);
  const compressed = await raw("br, GZip");
  assert.equal(compressed.status, 200);
  assert.equal(compressed.headers["content-encoding"], "gzip");
  assert.equal(compressed.headers.vary, "Accept-Encoding");
  assert.deepEqual(gunzipSync(compressed.bytes), plain.bytes);
  assert.deepEqual(JSON.parse(plain.bytes).result.turns, thread.turns);

  const context = { connectionId: "connection", peerDeviceId: "phone", peerIdentityKey: "identity" };
  const loopbackInternet = {
    identityDescriptor: () => ({ deviceId: "loopback-host" }),
    status: () => ({ status: "ready", enabled: true }),
    isRemoteAccessEnabled: () => true,
    createInvitation: async () => ({
      serverUrl: "https://link.medopl.com",
      accountScope: "s".repeat(43),
      hostDeviceId: "loopback-host",
      hostIdentityKey: randomBytes(32).toString("base64url"),
      enrollmentToken: "loop-enroll",
      expiresAt: Date.now() + 120_000
    }),
    verifyAccountGrant: async () => {},
    revoke: async () => {}
  };
  const loopbackDir = await mkdtemp(path.join(os.tmpdir(), "opl-link-loopback-"));
  t.after(() => rm(loopbackDir, { recursive: true, force: true }));
  const remoteLoopbackService = await createLinkCompanion({
    hostCore,
    env: { OPL_DATA_DIR: loopbackDir, OPL_LINK_ALLOW_LOOPBACK_HTTP: "1" },
    internet: loopbackInternet
  });
  t.after(() => remoteLoopbackService.close());
  const loop = new LinkLoopback({ context, handle: remoteLoopbackService.handleAuthenticatedPeer });
  t.after(() => loop.closeAll());
  const loopClaimId = crypto.randomUUID();
  await loop.call({
    op: "http.open",
    id: loopClaimId,
    port: LINK_VIRTUAL_PORT,
    method: "POST",
    path: "/api/link/account/claim",
    headers: [["content-type", "application/json"]],
    body: Buffer.from(JSON.stringify({ deviceName: "Loopback Phone" })).toString("base64")
  });
  const claimChunks = [];
  for (;;) {
    const { data, done } = await loop.call({ op: "http.read", id: loopClaimId });
    if (data) claimChunks.push(Buffer.from(data, "base64"));
    if (done) break;
  }
  const loopbackToken = JSON.parse(Buffer.concat(claimChunks).toString()).token;
  const id = crypto.randomUUID();
  const head = await loop.call({ op: "http.open", id, port: LINK_VIRTUAL_PORT, method: "POST", path: route,
    headers: [["authorization", `Bearer ${loopbackToken}`], ["content-type", "application/json"], ["accept-encoding", "gzip"]], body: body.toString("base64") });
  assert.equal(head.status, 200);
  assert.equal(Object.fromEntries(head.headers)["content-encoding"], "gzip");
  assert.equal(Object.fromEntries(head.headers).vary, "Accept-Encoding");
  const chunks = [];
  for (;;) {
    const { data, done } = await loop.call({ op: "http.read", id });
    if (done) break;
    const chunk = Buffer.from(data, "base64");
    assert.ok(chunk.length <= 64 * 1024);
    chunks.push(chunk);
  }
  assert.ok(chunks.length > 1);
  assert.deepEqual(gunzipSync(Buffer.concat(chunks)), plain.bytes);
});

test("pair codes are one-use; devices persist as hashes; expiry and revoke close existing streams", async t => {
  let clock = Date.now();
  const host = await directHost(t, { now: () => clock });
  const { pair, claim } = await pairing(host.base);
  assert.equal(claim.schema, LINK_SCHEMA); assert.ok(claim.host.id); assert.equal(claim.device.name, "Test iPhone");
  assert.equal((await post(host.base, "/api/link/claim", { code: pair.code, deviceName: "Other phone" })).status, 410);
  const stored = await readFile(path.join(host.root, ".opl-studio/link-companion/link-host-devices.json"), "utf8");
  assert.ok(!stored.includes(claim.token)); assert.ok(!stored.includes(pair.code)); assert.match(stored, /tokenHash/);
  const devices = await fetch(`${host.base}/api/link/devices`).then(r => r.json());
  assert.equal(devices.devices.length, 1); assert.ok(!JSON.stringify(devices).includes("tokenHash"));
  const headers = { authorization: `Bearer ${claim.token}`, "accept-encoding": "gzip" };
  const bootstrap = await fetch(`${host.base}/api/link/bootstrap`, { headers }).then(r => r.json());
  assert.equal(bootstrap.schema, LINK_SCHEMA);
  assert.ok(bootstrap.capabilities.includes("readThread"));
  assert.ok(!bootstrap.harnesses.find(h => h.id === "codex")?.capabilities.includes("listThreadWorkspace"));
  const controller = new AbortController(); t.after(() => controller.abort());
  const stream = await fetch(`${host.base}/api/link/events`, { headers, signal: controller.signal });
  assert.equal(stream.headers.get("content-encoding"), null);
  const reader = stream.body.getReader(); const ready = await nextFrame(reader);
  assert.equal(ready.method, "host/ready");
  for (const capability of ["readThreadItem", "readThreadWindow", "readThreadSlim", "gzipResponse"]) {
    assert.ok(bootstrap.capabilities.includes(capability));
    assert.ok(ready.params.capabilities.includes(capability));
  }
  const revoked = await fetch(`${host.base}/api/link/devices/${claim.device.id}`, { method: "DELETE" });
  assert.equal(revoked.status, 200);
  const streamClosed = await reader.read().then(result => result.done, () => true);
  assert.equal(streamClosed, true);
  assert.equal((await fetch(`${host.base}/api/link/bootstrap`, { headers: { authorization: `Bearer ${claim.token}` } })).status, 401);
  const pending = await host.service.createPairing({ endpoint: host.base }); clock += 121_000;
  assert.equal((await post(host.base, "/api/link/claim", { code: pending.code, deviceName: "Expired" })).status, 410);
  const current = await pairing(host.base); clock += 31 * 24 * 60 * 60 * 1000;
  assert.equal((await fetch(`${host.base}/api/link/bootstrap`, { headers: { authorization: `Bearer ${current.claim.token}` } })).status, 401);
});

test("production routes require TLS; local control rejects hostile Origin and device credentials", async t => {
  const host = await directHost(t, { secure: false });
  assert.equal((await post(host.base, "/api/link/pair", { endpoint: host.base })).status, 400);
  assert.equal((await post(host.base, "/api/link/claim", { code: "unknown", deviceName: "Phone" })).status, 403);
  assert.equal((await post(host.base, "/api/link/pair", { endpoint: "https://example.test" }, undefined, { origin: "https://evil.test" })).status, 403);
  const local = await directHost(t);
  const { claim } = await pairing(local.base);
  assert.equal((await post(local.base, "/api/link/pair", { endpoint: local.base }, claim.token)).status, 403);
  assert.equal((await post(local.base, "/api/link/invoke", { method: "executeAction", payload: {} }, claim.token)).status, 403);
  assert.equal((await post(local.base, "/api/link/invoke", { method: "listThreads", payload: { injected: true } }, claim.token)).status, 400);
  assert.equal((await post(local.base, "/api/link/pair", { endpoint: local.base, padding: "x".repeat(17 * 1024) })).status, 413);
  assert.equal((await post(local.base, "/api/link/claim", { code: "x".repeat(17 * 1024), deviceName: "Phone" })).status, 413);
});

test("desktop password pairing retains session CSRF requirements", async t => {
  const auth = await createWebUiAuth({ env: { OPL_WEBUI_AUTH_MODE: "password", OPL_WEBUI_PASSWORD: "test-only-password", OPL_WEBUI_SESSION_SECRET: "x".repeat(32) } });
  const host = await directHost(t, { auth });
  assert.equal((await post(host.base, "/api/link/pair", { endpoint: host.base })).status, 401);
  const res = { setHeader(name, value) { this[name] = value; } };
  const signed = auth.issueSession(res, {}); const cookie = res["set-cookie"].split(";")[0];
  assert.equal((await post(host.base, "/api/link/pair", { endpoint: host.base }, undefined, { cookie })).status, 403);
  assert.equal((await post(host.base, "/api/link/pair", { endpoint: host.base }, undefined, { cookie, "x-csrf-token": signed.csrfToken })).status, 200);
});

test("mutations reserve request IDs before dispatch, share concurrent results, and never replay recovered outcomes", async t => {
  let writes = 0;
  const core = Object.assign(new EventEmitter(), {
    invoke: async (method, payload) => {
      if (method === "readThread") return { id: payload.threadId, turns: [] };
      if (method === "renameThread") writes++;
      return { accepted: true };
    }
  });
  const host = await directHost(t, { core });
  const { claim } = await pairing(host.base);
  const input = { method: "renameThread", payload: { threadId: "t1", name: "New title" }, requestId: "mutation-request-0001" };
  const results = await Promise.all([post(host.base, "/api/link/invoke", input, claim.token), post(host.base, "/api/link/invoke", input, claim.token)]);
  assert.ok(results.every(result => result.status === 200)); assert.equal(writes, 1);
  assert.equal((await post(host.base, "/api/link/invoke", { ...input, payload: { threadId: "t1", name: "Different" } }, claim.token)).status, 409);
  await host.service.close();
  const restarted = await createLinkCompanion({ hostCore: core, env: { OPL_DATA_DIR: host.root, OPL_LINK_ALLOW_LOOPBACK_HTTP: "1" } });
  const server = http.createServer((req, res) => { void restarted.handle(req, res); }); await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await restarted.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const response = await post(`http://127.0.0.1:${server.address().port}`, "/api/link/invoke", input, claim.token);
  assert.equal(response.status, 409); assert.equal((await response.json()).error.code, "link_outcome_unknown"); assert.equal(writes, 1);
});

test("approval replies are bound to canonical pending IDs and limited to allow-once, deny, or typed question answers", async t => {
  const pending = [{ id: 9, method: "item/commandExecution/requestApproval", params: { threadId: "t1" } }, { id: "q1", method: "item/tool/requestUserInput", params: { questions: [{ id: "choice" }] } }, { id: "p1", method: "item/permissions/requestApproval", params: {} }, { id: "deny-only", method: "item/fileChange/requestApproval", params: { availableDecisions: ["decline"] } }];
  let answered;
  const core = Object.assign(new EventEmitter(), { invoke: async (method, payload) => { if (method === "listPendingServerRequests") return pending; answered = payload; return { accepted: true }; } });
  const host = await directHost(t, { core }); const { claim } = await pairing(host.base);
  const send = (id, result, requestId) => post(host.base, "/api/link/invoke", { method: "respondToServerRequest", payload: { id, response: { result } }, requestId }, claim.token);
  assert.equal((await send(9, { decision: "acceptForSession" }, "approval-request-0001")).status, 403);
  assert.equal((await send(9, { decision: "accept" }, "approval-request-0002")).status, 200); assert.equal(answered.id, 9);
  assert.equal((await send("q1", { answers: { choice: { answers: ["first"] } } }, "question-request-0001")).status, 200);
  assert.equal((await send("q1", { answers: { unknown: { answers: ["first"] } } }, "question-request-0002")).status, 400);
  assert.equal((await send("p1", { decision: "accept" }, "approval-request-0003")).status, 403);
  assert.equal((await send("missing", { decision: "accept" }, "approval-request-0004")).status, 409);
  assert.equal((await send("deny-only", { decision: "accept" }, "approval-request-0005")).status, 403);
  assert.equal((await send("deny-only", { decision: "decline" }, "approval-request-0006")).status, 200);
});

test("steering stages uploaded bytes in the same turn and rejects runtime setting changes", async t => {
  let steered;
  const workspaceDir = await mkdtemp(path.join(os.tmpdir(), "opl-link-steer-ws-"));
  t.after(() => rm(workspaceDir, { recursive: true, force: true }));
  const core = Object.assign(new EventEmitter(), {
    invoke: async (method, payload) => {
      if (method === "readThread") return { id: payload.threadId, cwd: workspaceDir, workspace: workspaceDir, turns: [] };
      steered = { method, payload };
      if (payload.prompt === "lost response") throw new Error("Response lost after owner dispatch");
      return { threadId: payload.threadId, turnId: payload.expectedTurnId, accepted: true };
    }
  });
  const host = await directHost(t, { core }); const { claim } = await pairing(host.base);
  const input = { method: "steerTurn", payload: { threadId: "thread-1", expectedTurnId: "turn-1", prompt: "Use this context", attachments: [{ name: "context.md", mimeType: "text/markdown", base64: Buffer.from("x".repeat(18 * 1024)).toString("base64") }] }, requestId: "steer-request-0001" };
  assert.equal((await post(host.base, "/api/link/invoke", input, claim.token)).status, 200);
  assert.equal(steered.method, "steerTurn"); assert.equal(steered.payload.expectedTurnId, "turn-1");
  const file = steered.payload.inputs[0]; assert.equal(file.type, "mention"); assert.equal(await readFile(file.path, "utf8"), "x".repeat(18 * 1024));
  assert.equal((await post(host.base, "/api/link/invoke", { ...input, payload: { ...input.payload, model: "forbidden" }, requestId: "steer-request-0002" }, claim.token)).status, 400);
  const unknown = { ...input, payload: { ...input.payload, prompt: "lost response" }, requestId: "steer-request-0003" };
  assert.equal((await post(host.base, "/api/link/invoke", unknown, claim.token)).status, 500);
  assert.equal(await readFile(steered.payload.inputs[0].path, "utf8"), "x".repeat(18 * 1024));
  assert.equal((await post(host.base, "/api/link/invoke", unknown, claim.token)).status, 409);
});

test("real DSH HTTP Host pairs a phone to its single Codex transport, streams and reads the same thread, and confines downloads", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "opl-link-canonical-"));
  const logPath = path.join(root, "rpc.jsonl");
  const report = "# Result from the canonical workspace\n".repeat(64);
  await writeFile(path.join(root, "index.html"), "<!doctype html><title>OPL Link source test</title>");
  await writeFile(path.join(root, "report.md"), report);
  const transport = new CodexAppServerTransport({ command: process.execPath, args: [fixture], cwd: root, env: { ...process.env, FAKE_WORKSPACE: root, FAKE_APP_SERVER_LOG: logPath, FAKE_APP_SERVER_PENDING_APPROVAL: "1" }, requestTimeoutMs: 2000 });
  const host = await createWebUiHost({ transport, dshHome: path.join(root, "dsh"), env: { ...process.env, OPL_DATA_DIR: root, OPL_LINK_ALLOW_LOOPBACK_HTTP: "1" }, webRoot: root, opl: { readState: async () => ({}) } });
  t.after(async () => { await host.close(); await rm(root, { recursive: true, force: true }); });
  const { claim } = await pairing(host.url);
  const invoke = async (method, payload = {}, requestId = crypto.randomUUID()) => {
    const response = await post(host.url, "/api/link/invoke", { method, payload, requestId }, claim.token);
    assert.equal(response.status, 200, await response.clone().text()); return (await response.json()).result;
  };
  assert.equal((await post(host.url, "/api/opl/action", { actionId: "forbidden" }, claim.token)).status, 403);
  assert.equal((await fetch(`${host.url}/api/opl-events`, { headers: { authorization: `Bearer ${claim.token}` } })).status, 403);
  assert.equal((await fetch(`${host.url}/api/opl/state`, { headers: { "x-forwarded-proto": "https", "x-forwarded-host": "app.example.test" } })).status, 401);
  const list = await invoke("listThreads"); assert.ok(list.data.some(item => item.id === "thread-source"));
  await invoke("readThread", { threadId: "thread-source" });
  let rpc = (await readFile(logPath, "utf8")).trim().split("\n").map(JSON.parse);
  assert.ok(!rpc.some(item => item.method === "thread/resume"));
  const abort = new AbortController(); t.after(() => abort.abort());
  const events = await fetch(`${host.url}/api/link/events`, { headers: { authorization: `Bearer ${claim.token}` }, signal: abort.signal });
  const reader = events.body.getReader(); assert.equal((await nextFrame(reader)).method, "host/ready");
  const started = await invoke("startTurn", { threadId: "thread-source", prompt: "Continue this same conversation", attachments: [{ name: "context.md", mimeType: "text/markdown", base64: Buffer.from("Research context").toString("base64") }] });
  assert.equal(started.threadId, "thread-source"); assert.ok(started.turnId);
  let found = false, answered = false;
  for (let index = 0; index < 12 && !found; index++) {
    const frame = await nextFrame(reader);
    if (frame?.method === "codex/server-request") {
      const requests = await invoke("listPendingServerRequests");
      assert.equal(requests.length, 1);
      await invoke("respondToServerRequest", { id: requests[0].id, response: { result: { decision: "accept" } } });
      answered = true;
    }
    found = frame?.method === "turn/completed";
  }
  assert.ok(answered);
  assert.ok(found);
  const readback = await invoke("readThread", { threadId: started.threadId }); assert.ok(readback.turns.some(turn => turn.id === started.turnId));
  const desktop = await host.core.invoke("readThread", { threadId: started.threadId, includeTurns: true }); assert.equal(desktop.id, readback.id);
  const pending = await invoke("listPendingServerRequests"); assert.deepEqual(pending, []);
  rpc = (await readFile(logPath, "utf8")).trim().split("\n").map(JSON.parse);
  const resumed = rpc.find(item => item.direction === "client_to_server" && item.method === "thread/resume");
  assert.deepEqual(resumed.params, { threadId: "thread-source" });
  const turn = rpc.find(item => item.direction === "client_to_server" && item.method === "turn/start");
  assert.ok(turn.params.input.some(item => item.type === "mention" && item.name === "context.md"));
  assert.equal(turn.params.permissions, undefined); assert.equal(turn.params.sandboxPolicy, undefined);
  const files = await invoke("listThreadWorkspace", { threadId: started.threadId }); assert.ok(files.entries.some(item => item.name === "report.md"));
  const download = await post(host.url, "/api/link/download", { threadId: started.threadId, relativePath: "report.md" }, claim.token, { "accept-encoding": "gzip" });
  assert.equal(download.headers.get("content-encoding"), null);
  assert.equal(await download.text(), report);
  assert.equal((await post(host.url, "/api/link/download", { threadId: started.threadId, relativePath: "../private.txt" }, claim.token)).status, 400);
  abort.abort();
});

test("createLinkHostClient honors injected env.HOME instead of os.homedir()", async t => {
  const tempHome = await mkdtemp(path.join(os.tmpdir(), "opl-link-home-isolation-"));
  t.after(() => rm(tempHome, { recursive: true, force: true }));
  const client = createLinkHostClient({ env: { HOME: tempHome }, appPaths: [] });
  const installation = await client.detectInstallation();
  assert.equal(installation.dataDir, path.join(tempHome, ".opl-link-host"));
  assert.equal(await client.probeStatus(), null);
});

test("unified embedded opl-link-host supports Codex + AGY dual harnesses, android platform, streamingDrafts, resumableEvents, forkThread, harness toggles, and legacy store migration", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "opl-link-unified-embedded-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspaceDir = path.join(root, "workspace");
  await mkdir(workspaceDir, { recursive: true });
  await mkdir(path.join(root, ".opl-studio"), { recursive: true });

  // Seed legacy device store to verify seamless migration without forcing re-pairing
  const legacyToken = randomBytes(32).toString("base64url");
  const legacyTokenHash = createHash("sha256").update(legacyToken).digest("hex");
  await writeFile(path.join(root, ".opl-studio/link-devices.json"), JSON.stringify({
    schema: "opl_link_host_devices.v1",
    hostId: "legacy-host-id",
    devices: [{
      id: "legacy-phone-1",
      name: "Migrated Tablet",
      createdAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      tokenHash: legacyTokenHash
    }],
    operations: []
  }));

  const agyTurns = [];
  const forkedThreads = [];
  const codexThread = { id: "codex-1", cwd: workspaceDir, workspace: workspaceDir, updatedAt: 100, status: { type: "idle" }, turns: [] };
  const agyThread = { id: "agy:conv-1", cwd: workspaceDir, workspace: workspaceDir, updatedAt: 200, status: { type: "idle" }, turns: [] };

  const hostCore = Object.assign(new EventEmitter(), {
    codex: {
      transport: {
        cwd: workspaceDir,
        initialized: true,
        listModels: async () => ({ data: [{ id: "gpt-5" }] }),
        forkThread: async (id) => { forkedThreads.push(id); return { thread: { id: "codex-fork-1" } }; },
        startTurn: async (threadId, prompt) => ({ turn: { id: `turn-for-${threadId}-${prompt.length}` } })
      },
      threads: {
        listThreads: async () => ({ data: [codexThread] }),
        readThread: async ({ threadId }) => threadId === "codex-1" ? codexThread : null
      }
    },
    agy: {
      transport: {
        cwd: workspaceDir,
        isConfigured: () => true,
        listModels: async () => ({ data: [{ id: "gemini-4-neon" }] }),
        acceptMessage: async (req) => { agyTurns.push(req); return { threadId: req.threadId || "agy:conv-new", turnId: "agy-turn-1" }; },
        interruptMessage: async ({ threadId, turnId }) => ({ threadId, turnId, accepted: true })
      },
      threads: {
        listThreads: async () => ({ data: [agyThread] }),
        readThread: async ({ threadId }) => threadId === "agy:conv-1" ? agyThread : null,
        renameThread: async ({ threadId, name }) => ({ id: threadId, name }),
        setArchived: async ({ threadId, archived }) => ({ id: threadId, archived })
      }
    },
    threadWorkspace: createThreadWorkspaceService({
      threads: {
        readThread: async ({ threadId }) => threadId === "agy:conv-1" ? agyThread : codexThread
      }
    }),
    invoke: async (method, payload) => ({ method, payload })
  });

  const service = await createLinkCompanion({
    hostCore,
    env: {
      OPL_DATA_DIR: root,
      OPL_LINK_ALLOW_LOOPBACK_HTTP: "1",
      OPL_LINK_HOST_NAME: "Android Tablet",
      OPL_LINK_HOST_PLATFORM: "android"
    },
    heartbeatMs: 25
  });
  const server = http.createServer((req, res) => { void service.handle(req, res); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await service.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });

  // Legacy migrated device can bootstrap directly
  const headers = { authorization: `Bearer ${legacyToken}` };
  const bootstrap = await fetch(`${base}/api/link/bootstrap`, { headers }).then(r => r.json());
  assert.equal(bootstrap.host.platform, "android");
  assert.equal(bootstrap.host.name, "Android Tablet");
  assert.equal(bootstrap.capabilities.includes("multiHarness"), true);
  assert.equal(bootstrap.capabilities.includes("streamingDrafts"), true);
  assert.equal(bootstrap.capabilities.includes("resumableEvents"), true);
  assert.equal(bootstrap.capabilities.includes("forkThread"), true);
  assert.equal(bootstrap.capabilities.includes("desktopBridge"), false);
  assert.deepEqual(bootstrap.harnesses.map(h => h.id), ["codex", "antigravity-cli"]);

  // Dual-harness listThreads & startTurn on AGY (embedded_gemini_l2 route)
  const listRes = await post(base, "/api/link/invoke", { method: "listThreads", payload: {} }, legacyToken).then(r => r.json());
  assert.deepEqual(listRes.result.data.map(t => [t.id, t.harnessId]), [["agy:conv-1", "antigravity-cli"], ["codex-1", "codex"]]);

  const agyStart = await post(base, "/api/link/invoke", {
    requestId: randomUUID(),
    method: "startTurn",
    payload: { harnessId: "antigravity-cli", threadId: "agy:conv-1", prompt: "hello gemini", model: "gemini-4-neon" }
  }, legacyToken);
  assert.equal(agyStart.status, 200);
  assert.equal(agyTurns.length, 1);
  assert.equal(agyTurns[0].model, "gemini-4-neon");

  // Codex forkFromThreadId
  const forked = await post(base, "/api/link/invoke", {
    requestId: randomUUID(),
    method: "startTurn",
    payload: { forkFromThreadId: "codex-1", prompt: "branch" }
  }, legacyToken);
  assert.equal(forked.status, 200);
  assert.deepEqual(forkedThreads, ["codex-1"]);
  assert.equal((await forked.json()).result.threadId, "codex-fork-1");

  // streamingDrafts (?partial=1) & resumableEvents (afterSeq)
  const controller = new AbortController();
  t.after(() => controller.abort());
  const partialStream = await fetch(`${base}/api/link/events?partial=1`, { headers, signal: controller.signal });
  const partialReader = partialStream.body.getReader();
  assert.equal((await nextFrame(partialReader)).method, "host/ready");

  hostCore.emit("event", { method: "turn/started", params: { threadId: "agy:conv-1", turnId: "agy-turn-1", turn: { id: "agy-turn-1", status: "inProgress", items: [] } } });
  const startedFrame = await nextFrame(partialReader);
  assert.equal(startedFrame.seq, 1);
  assert.equal(startedFrame.params.harnessId, "antigravity-cli");

  hostCore.emit("event", { method: "item/agentMessage/delta", params: { threadId: "agy:conv-1", turnId: "agy-turn-1", itemId: "msg-1", delta: "流式草稿" } });
  const draftFrame = await nextFrame(partialReader);
  assert.equal(draftFrame.method, "agent/draft");
  assert.equal(draftFrame.params.text, "流式草稿");
  assert.equal(draftFrame.params.harnessId, undefined);
  controller.abort();

  // Resumable replay with afterSeq=0 recovers seq=1 turn/started
  const resumeAbort = new AbortController();
  t.after(() => resumeAbort.abort());
  const resumeStream = await fetch(`${base}/api/link/events?afterSeq=0`, { headers, signal: resumeAbort.signal });
  const resumeReader = resumeStream.body.getReader();
  const resumeReady = await nextFrame(resumeReader);
  assert.equal(resumeReady.params.latestSeq, 1);
  resumeAbort.abort();

  // Embedded setHarnesses toggle persists and switches online harnesses
  const toggled = await service.setHarnesses({ harnesses: ["antigravity-cli"] });
  assert.equal(toggled.harnesses.find(h => h.id === "codex")?.enabled, false);
  assert.equal(toggled.harnesses.find(h => h.id === "antigravity-cli")?.enabled, true);
  assert.equal(service.readDevices().harnesses.find(h => h.id === "codex")?.enabled, false);
});

test("createLinkCompanion honors OPL_LINK_COMPANION_DATA_DIR when OPL_DATA_DIR is non-private", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "opl-link-drvfs-sim-"));
  const sharedDataRoot = path.join(root, "shared-data");
  const companionDir = path.join(root, "ext4-state", "link-companion");
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(sharedDataRoot, { recursive: true, mode: 0o755 });
  await chmod(sharedDataRoot, 0o755);

  const hostCore = Object.assign(new EventEmitter(), {
    codex: { transport: { cwd: root, initialized: true }, threads: { listThreads: async () => ({ data: [] }), readThread: async () => null } },
    agy: { transport: { cwd: root, isConfigured: () => false }, threads: { listThreads: async () => ({ data: [] }), readThread: async () => null } },
    threadWorkspace: createThreadWorkspaceService({ threads: { readThread: async () => null } }),
    invoke: async () => ({})
  });

  const service = await createLinkCompanion({
    hostCore,
    env: {
      OPL_DATA_DIR: sharedDataRoot,
      OPL_LINK_COMPANION_DATA_DIR: companionDir,
      OPL_LINK_ALLOW_LOOPBACK_HTTP: "1"
    },
    heartbeatMs: 25
  });
  t.after(() => service.close());

  const persisted = await service.setHarnesses({ harnesses: ["codex"] });
  assert.equal(persisted.harnesses.find(h => h.id === "codex")?.enabled, true);
  const saved = JSON.parse(await readFile(path.join(companionDir, "link-embedded-harnesses.json"), "utf8"));
  assert.deepEqual(saved.enabledHarnesses, ["codex"]);

  const prefs = await service.setPreferences({ approvalMode: "manual" });
  assert.equal(prefs.config.approvalMode, "manual");
  assert.equal(service.readDevices().approvalMode, "manual");
  const savedPrefs = JSON.parse(await readFile(path.join(companionDir, "link-embedded-preferences.json"), "utf8"));
  assert.equal(savedPrefs.approvalMode, "manual");
});

test("embedded StudioCodexHarnessAdapter and StudioAgyHarnessAdapter intersect per-harness models with upstream gateway without cross-polluting catalogs", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "opl-link-model-intersect-"));
  const codexHome = path.join(root, "codex-home");
  const stateDir = path.join(root, "state");
  const workspaceDir = path.join(root, "workspace");
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(codexHome, { recursive: true });
  await mkdir(workspaceDir, { recursive: true });

  await writeFile(path.join(codexHome, "config.toml"), [
    'model_provider = "oplgateway"',
    "[model_providers.oplgateway]",
    'base_url = "https://gateway.medopl.com/v1"',
    'experimental_bearer_token = "sk-opl-codex-embedded"'
  ].join("\n"), "utf8");

  const codex = Object.assign(new EventEmitter(), {
    start: async () => {},
    close: async () => {},
    capabilities: () => ({ available: true }),
    transport: {
      cwd: workspaceDir,
      initialized: true,
      listModels: async () => ({
        defaultModel: "gpt-6.2-sol",
        data: [
          { id: "gpt-6.2-astra", model: "gpt-6.2-astra", isDefault: false },
          { id: "gpt-6.2-sol", model: "gpt-6.2-sol", isDefault: true },
          { id: "gpt-6-mini", model: "gpt-6-mini", isDefault: false }
        ]
      })
    },
    threads: {
      listThreads: async () => ({ data: [] }),
      readThread: async () => null
    }
  });

  const agy = Object.assign(new EventEmitter(), {
    start: async () => {},
    close: async () => {},
    transport: {
      cwd: workspaceDir,
      isConfigured: () => true,
      listModels: async () => ({
        data: [{ id: "gemini-4-neon", model: "gemini-4-neon", defaultReasoningEffort: "xhigh" }],
        nextCursor: null
      })
    },
    threads: {
      listThreads: async () => ({ data: [] }),
      readThread: async () => null
    }
  });

  const core = new OplHostCore({
    codex,
    agy,
    framework: { start: async () => {}, close: async () => {}, capabilities: () => ({}) },
    mcpApps: { dispose() {} },
    stateDir,
    linkHostClient: { probeStatus: async () => null, detectInstallation: noInstallation },
    codexFetch: async (url) => {
      assert.equal(url, "https://gateway.medopl.com/v1/models");
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [{ id: "gpt-6.2-astra" }] })
      };
    },
    env: {
      HOME: root,
      CODEX_HOME: codexHome,
      OPL_STATE_DIR: stateDir,
      OPL_DATA_DIR: root,
      OPL_LINK_ALLOW_LOOPBACK_HTTP: "1"
    }
  });
  t.after(() => core.close());
  await core.start();

  const service = await createLinkCompanion({
    hostCore: core,
    env: { OPL_DATA_DIR: root, OPL_LINK_ALLOW_LOOPBACK_HTTP: "1" },
    heartbeatMs: 25
  });
  const server = http.createServer((req, res) => { void service.handle(req, res); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await service.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });

  const { claim } = await pairing(base);
  const codexModelsRes = await post(base, "/api/link/invoke", {
    method: "readCodexModels",
    payload: { harnessId: "codex" }
  }, claim.token).then(r => r.json());
  assert.deepEqual(codexModelsRes.result.data.map(m => m.id), ["gpt-6.2-astra"]);
  assert.equal(codexModelsRes.result.defaultModel, "gpt-6.2-astra");

  const agyModelsRes = await post(base, "/api/link/invoke", {
    method: "readCodexModels",
    payload: { harnessId: "antigravity-cli" }
  }, claim.token).then(r => r.json());
  assert.deepEqual(agyModelsRes.result.data.map(m => m.id), ["gemini-4-neon"]);
});
