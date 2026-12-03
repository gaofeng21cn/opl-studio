import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { createLocalNodeHost } from "./local-node-host.mjs";
import { assertPatchedHostNode, resolveHostNode, resolveCurrentNodeEntrypoint } from "./node-host-runtime.mjs";

test("Node Host admission keeps the supported baseline and warns below patch floors", () => {
  for (const version of ["22.23.4", "22.24.0", "24.22.3", "26.13.1", "28.0.0"]) assert.doesNotThrow(() => assertPatchedHostNode(version));
  for (const version of ["22.18.0", "22.23.3", "23.0.0", "24.22.2", "25.0.0", "26.13.0"]) {
    assert.doesNotThrow(() => assertPatchedHostNode(version));
  }
  for (const version of ["20.20.0", "21.0.0", "22.17.9", "26.13.1-rc.1"]) {
    assert.throws(() => assertPatchedHostNode(version), { code: "node_host_runtime_unsupported" });
  }
});

test("Node Host refuses Electron and accepts a supported standalone Node before starting a Host", context => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-node-admission-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const command = path.join(root, "node");
  fs.writeFileSync(command, "fixture", { mode: 0o755 });
  const probe = value => () => ({ status: 0, stdout: JSON.stringify(value) });
  assert.throws(() => resolveHostNode({ nodeExecutable: command, probe: probe({ node: "26.13.1", electron: "44.9.1" }) }), { code: "node_host_runtime_unavailable" });
  assert.doesNotThrow(() => resolveHostNode({ nodeExecutable: command, probe: probe({ node: "26.10.0", electron: null }) }));
});

test("Node entrypoints follow carrier upgrades while preserving identity and runtime selection", context => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-node-upgrade-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const directory of ["v1", "v2", "bin", "other"]) fs.mkdirSync(path.join(root, directory));
  const oldNode = path.join(root, "v1", "node");
  const newNode = path.join(root, "v2", "node");
  fs.writeFileSync(oldNode, "#!/bin/sh\nprintf old", { mode: 0o755 });
  fs.writeFileSync(newNode, "#!/bin/sh\nprintf new", { mode: 0o755 });
  fs.symlinkSync(newNode, path.join(root, "other", "node"));
  const command = path.join(root, "bin", "node");
  fs.symlinkSync(oldNode, command);
  const env = { PATH: [path.join(root, "other"), path.join(root, "bin")].join(path.delimiter) };
  assert.equal(resolveCurrentNodeEntrypoint({ env, executable: oldNode }), command);
  assert.equal(resolveCurrentNodeEntrypoint({ env: { PATH: path.join(root, "other") }, executable: oldNode }), oldNode);
  const probe = () => ({ status: 0, stdout: JSON.stringify({ node: "26.13.1", electron: null }) });
  const before = resolveHostNode({ nodeExecutable: command, probe });
  assert.equal(before.command, command);
  fs.unlinkSync(command);
  fs.symlinkSync(newNode, command);
  fs.rmSync(oldNode);
  assert.equal(execFileSync(before.command, [], { encoding: "utf8" }), "new");
  const after = resolveHostNode({ nodeExecutable: command, probe });
  assert.equal(after.command, command);
  assert.notEqual(after.sha256, before.sha256);
  fs.rmSync(newNode);
  assert.throws(() => resolveHostNode({ nodeExecutable: command, probe }), { code: "node_host_runtime_unavailable" });
});

test("real standalone Node Host preserves profile loading, callbacks, buffers, update lease and close", async context => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-node-host-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const native = [];
  const core = await createLocalNodeHost({ nodeExecutable: process.execPath,
    dshHome: path.join(root, "dsh"), workspaceRoot: root,
    env: { ...process.env, OPL_CODEX_BIN: path.join(root, "missing-codex"), OPL_APP_OPL_BIN: path.join(root, "missing-framework"),
      OPL_PROFILE_WORKSPACE: root, OPL_STATE_DIR: path.join(root, "state"), OPL_DATA_DIR: root, OPL_STUDIO_READ_ONLY: "1" },
    platform: { pickFiles: async () => [{ path: path.join(root, "input.txt"), bytes: Buffer.from([0, 1, 255]) }],
      notifyCompletion: async value => { native.push(value); return { accepted: true }; } },
    nativeUpdater: { perform: async operation => ({ operation }) },
    carrierDiagnostics: { read: async () => ({ platform: process.platform }) }
  });
  context.after(() => core.close());
  assert.equal(core.nodeHostIdentity.version, process.versions.node);
  assert.match(core.nodeHostIdentity.sha256, /^[0-9a-f]{64}$/);
  assert.equal(core.capabilities().appServerAvailable, false);
  assert.deepEqual(await core.invoke("pickFiles"), [{ path: path.join(root, "input.txt"), bytes: Buffer.from([0, 1, 255]) }]);
  await core.invoke("notifyCompletion", { title: "fixture" });
  assert.deepEqual(native, [{ title: "fixture" }]);
  assert.deepEqual(await core.invoke("readNativeAppUpdateStatus"), { operation: "status" });
  const inventory = await core.invoke("readHostPluginInventory");
  assert.ok(inventory, "actual shared profile must load before replying");
  let entered, release;
  const inside = new Promise(resolve => { entered = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  const operation = core.transport.runWhenIdle(async () => { entered(); await held; return "done"; });
  await inside;
  assert.deepEqual(await core.transport.runWhenIdle(async () => "must-not-run"), { status: "deferred", reasonCode: "app_server_busy" });
  release();
  assert.deepEqual(await operation, { status: "completed", result: "done" });
  assert.deepEqual(await core.transport.runWhenIdle(() => core.close()), { status: "completed", result: undefined });
  assert.equal(core.transport.initialized, false);
});

test("Node Host startup failure closes its private pipe without waiting for an RPC timeout", async context => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-node-missing-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  await assert.rejects(createLocalNodeHost({ nodeExecutable: process.execPath, hostRoot: root }), { code: "guest_host_closed" });
});


test("failed Host startup retains a bounded private diagnostic", async context => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-host-diagnostic-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const hostLogPath = path.join(root, "logs/host-failure.json");
  await assert.rejects(createLocalNodeHost({ nodeExecutable: process.execPath, hostRoot: root, hostLogPath }), { code: "guest_host_closed" });
  const diagnostic = JSON.parse(fs.readFileSync(hostLogPath, "utf8"));
  assert.equal(diagnostic.code, "guest_host_closed");
  assert.match(diagnostic.diagnostic, /MODULE_NOT_FOUND|Cannot find module/);
  assert.equal(fs.statSync(hostLogPath).mode & 0o777, 0o600);
});

test("Host startup diagnostics include stderr arriving after the RPC pipe closes", async context => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-host-stderr-order-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const hostLogPath = path.join(root, "host-failure.json");
  const spawnChild = () => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
      exitCode: null, signalCode: null, kill() {}
    });
    child.stdout.end();
    setImmediate(() => {
      child.stderr.end("late Host startup diagnostic");
      child.exitCode = 1;
      child.emit("close", child.exitCode);
    });
    return child;
  };
  await assert.rejects(createLocalNodeHost({ nodeExecutable: process.execPath, hostRoot: root, hostLogPath, spawnChild }), { code: "guest_host_closed" });
  const { exitCode, diagnostic } = JSON.parse(fs.readFileSync(hostLogPath, "utf8"));
  assert.equal(exitCode, 1);
  assert.equal(diagnostic, "late Host startup diagnostic");
});
