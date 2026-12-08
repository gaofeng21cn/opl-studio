import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { buildWindowsRuntimeCommand, createWindowsRuntime, readWindowsRuntimeReceipt, validateWindowsRuntimeIdentity } from "./windows-runtime.mjs";

function identity(overrides = {}) {
  return { schema: "opl_linux_runtime_inspection.v1", protocol_version: 1, logical_distribution: "OPL-Linux",
    physical_distribution: "OPL-Linux", distribution_generation: 1, guest_install_id: "owned-guest", architecture: "x86_64",
    guest_user: "opl", codex_home: "/home/opl/.codex", workspace_root: "/home/opl/code", wsl2: true,
    native_windows_executor_fallback_allowed: false, active_operation_count: 0,
    codex_path: "/opt/opl/carrier/store/sha256/example/codex", codex_realpath: "/opt/opl/carrier/store/sha256/example/codex",
    codex_command_path: "/usr/local/bin/codex", framework_path: "/home/opl/.opl/one-person-lab/bin/opl", framework_ref: "a".repeat(40),
    ...Object.fromEntries(["carrier_activation_digest", "bootstrap_digest", "codex_digest", "codex_command_digest", "framework_digest"].map(key => [key, `sha256:${"b".repeat(64)}`])), ...overrides };
}
function receiptReader(value = identity()) {
  const bytes = Buffer.from(JSON.stringify({ schema: "opl_windows_wsl2_provisioning_receipt.v1", status: "ready", distribution: "OPL-Linux", identity: value }));
  return file => file.endsWith(".sha256") ? crypto.createHash("sha256").update(bytes).digest("hex") : bytes;
}
function fakeSpawn(fresh = identity()) {
  const calls = [];
  const spawnImpl = (command, args, options) => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true });
    calls.push({ command, args, options, child });
    if (!args.includes("codex-app-server")) queueMicrotask(() => {
      if (args.includes("/opt/opl/bootstrap/opl-runtime-inspect")) child.stdout.write(Buffer.from(JSON.stringify(fresh), "utf16le"));
      if (args.includes("opl-cli")) child.stdout.write('{"app_state":{"status":"ready"}}');
      child.emit("close", 0);
    });
    return child;
  };
  return { calls, spawnImpl };
}

test("Windows existing-runtime admission binds the retained receipt to a fresh WSL owner identity", async () => {
  const fake = fakeSpawn();
  const runtime = createWindowsRuntime({ platform: "win32", userDataPath: "C:\\AppData\\One Person Lab", readFile: receiptReader(), spawnImpl: fake.spawnImpl, env: { SystemRoot: "C:\\Windows" } });
  assert.equal((await runtime.ensureReady()).workspaceRoot, "/home/opl/code");
  assert.deepEqual(fake.calls[0].args, ["--distribution", "OPL-Linux", "--user", "opl", "--exec", "/opt/opl/bootstrap/opl-runtime-inspect", "--json"]);
  assert.equal(fake.calls[0].command, "C:\\Windows\\System32\\wsl.exe");
  assert.equal(fake.calls[0].options.shell, false);
  const changed = fakeSpawn(identity({ guest_install_id: "foreign" }));
  await assert.rejects(createWindowsRuntime({ platform: "win32", userDataPath: "fixture", readFile: receiptReader(), spawnImpl: changed.spawnImpl }).ensureReady(), { code: "wsl_foreign_distribution" });
  assert.throws(() => readWindowsRuntimeReceipt("fixture", file => file.endsWith(".sha256") ? "0".repeat(64) : receiptReader()(file)), { code: "wsl_receipt_digest_mismatch" });
});

test("Windows runtime rejects native fallbacks, wrong data owners, digest drift and untyped commands", () => {
  for (const change of [{ codex_home: "C:\\Users\\user\\.codex" }, { native_windows_executor_fallback_allowed: true },
    { wsl2: false }, { physical_distribution: "Ubuntu" }, { codex_command_digest: `sha256:${"f".repeat(64)}` }]) {
    assert.throws(() => validateWindowsRuntimeIdentity(identity(change)));
  }
  assert.throws(() => buildWindowsRuntimeCommand("bash", ["-c", "arbitrary"], "valid"), { code: "wsl_execution_request_invalid" });
  assert.throws(() => buildWindowsRuntimeCommand("opl-cli", [], "invalid;token"), { code: "wsl_execution_request_invalid" });
  const argumentsWithSpaces = ["app", "action", "execute", "--payload", '{"path":"/home/opl/a b"}'];
  assert.deepEqual(buildWindowsRuntimeCommand("opl-cli", argumentsWithSpaces, "safe-token").slice(-argumentsWithSpaces.length), argumentsWithSpaces);
});

test("Windows Codex and Framework reuse one guest and cancellation targets its exact operation", async () => {
  const fake = fakeSpawn();
  const runtime = createWindowsRuntime({ platform: "win32", userDataPath: "fixture", readFile: receiptReader(), spawnImpl: fake.spawnImpl });
  await runtime.ensureReady();
  const codex = runtime.spawnCodex("ignored-native-codex", ["app-server", "--stdio"], { env: { OPL_APP_PROCESS_INSTANCE_ID: "one-process" } });
  const result = await runtime.runOpl("ignored-native-opl", ["app", "state", "--json"]);
  assert.equal(JSON.parse(result.stdout).app_state.status, "ready");
  assert.equal(result.exitCode, 0);
  codex.kill("SIGTERM");
  await runtime.close();
  const execs = fake.calls.filter(call => call.args.includes("/opt/opl/bootstrap/opl-runtime-exec"));
  const controls = fake.calls.filter(call => call.args.includes("/opt/opl/bootstrap/opl-runtime-control"));
  assert.equal(execs.length, 2);
  assert.equal(controls.length, 2);
  for (const execution of execs) {
    const token = execution.args[execution.args.indexOf("--operation-token") + 1];
    assert.equal(controls.filter(call => call.args.includes(token)).length, 1);
    assert.equal(execution.options.shell, false);
  }
  assert.equal(execs[0].options.env.WSLENV, "OPL_APP_PROCESS_INSTANCE_ID");
  assert.equal(fake.calls.some(call => call.args.includes("--shutdown") || call.args.includes("--unregister")), false);
  assert.throws(() => runtime.spawnOpl("opl", ["app", "state"]), { code: "wsl_runtime_not_ready" });
});

test("Windows runtime syncs guest bootstrap automatically when bundled inspect digest or opld readiness upgrades", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "opl-win-runtime-upgrade-"));
  try {
    const resDir = path.join(tmpDir, "resources", "opl-wsl-host");
    fs.mkdirSync(path.join(resDir, "desktop"), { recursive: true });
    fs.writeFileSync(path.join(resDir, "manifest.json"), JSON.stringify({
      bootstrap: { node: { version: "26.14.0" }, codex: { version: "0.174.0" } }
    }));
    const newInspectBytes = Buffer.from("// upgraded inspect\n");
    fs.writeFileSync(path.join(resDir, "desktop", "windows-guest-inspect.mjs"), newInspectBytes);
    const newDigest = `sha256:${crypto.createHash("sha256").update(newInspectBytes).digest("hex")}`;

    let upgraded = false;
    const calls = [];
    const spawnImpl = (_exe, args) => {
      calls.push(args);
      const child = Object.assign(new EventEmitter(), {
        stdin: Object.assign(new EventEmitter(), { end() {} }),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill() {}
      });
      queueMicrotask(() => {
        if (args.includes("/usr/bin/wslpath")) {
          child.stdout.write("/mnt/c/resources/opl-wsl-host\n");
        } else if (args.some(a => String(a).endsWith("windows-bootstrap.sh"))) {
          upgraded = true;
        } else if (args.some(a => String(a).endsWith("inspect.mjs") || String(a).endsWith("opl-runtime-inspect"))) {
          const id = identity(upgraded
            ? { opld_available: true, node_version: "26.14.0", codex_version: "0.174.0", bootstrap_digest: newDigest }
            : { opld_available: false, node_version: "24.21.0", codex_version: "0.157.0" });
          child.stdout.write(Buffer.from(JSON.stringify(id)));
        }
        child.emit("close", 0);
      });
      return child;
    };

    const userData = path.join(tmpDir, "userData");
    const receiptPath = path.join(userData, "installer", "receipts", "windows-wsl2-ready.json");
    const receiptBytes = Buffer.from(JSON.stringify({
      schema: "opl_windows_wsl2_provisioning_receipt.v1",
      status: "ready",
      distribution: "OPL-Linux",
      identity: identity()
    }));
    fs.mkdirSync(path.dirname(receiptPath), { recursive: true });
    fs.writeFileSync(receiptPath, receiptBytes);
    fs.writeFileSync(`${receiptPath}.sha256`, `${crypto.createHash("sha256").update(receiptBytes).digest("hex")}  windows-wsl2-ready.json\n`);

    const stages = [];
    const runtime = createWindowsRuntime({
      platform: "win32",
      userDataPath: userData,
      resourcesPath: path.join(tmpDir, "resources"),
      spawnImpl,
      onProgress: ev => stages.push(ev.stage)
    });
    const ready = await runtime.ensureReady();
    assert.equal(upgraded, true);
    assert.equal(ready.identity.opld_available, true);
    assert.equal(stages.includes("updating_guest_runtime"), true);
    assert.equal(calls.some(a => a.includes("root") && a.some(x => String(x).endsWith("windows-bootstrap.sh"))), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("maybeSyncBundledGuestRuntime normalizes -linux-x64 suffix on codex_version", async () => {
  const { EventEmitter } = await import("node:events");
  const os = await import("node:os");
  const hexA = `sha256:${"a".repeat(64)}`;
  const hexB = `sha256:${"b".repeat(64)}`;
  const hexC = `sha256:${"c".repeat(64)}`;
  const ref40 = "d".repeat(40);
  const setupFixture = (installedCodexVersion) => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "opl-win-rt-codex-"));
    const userData = path.join(base, "userData");
    const resources = path.join(base, "resources");
    const hostPayload = path.join(resources, "opl-wsl-host");
    fs.mkdirSync(path.join(userData, "installer", "receipts"), { recursive: true });
    fs.mkdirSync(path.join(hostPayload, "desktop"), { recursive: true });
    const inspectBytes = "// fixture inspect\n";
    fs.writeFileSync(path.join(hostPayload, "desktop", "windows-guest-inspect.mjs"), inspectBytes);
    const inspectDigest = `sha256:${crypto.createHash("sha256").update(inspectBytes).digest("hex")}`;
    fs.writeFileSync(path.join(hostPayload, "manifest.json"), JSON.stringify({
      bootstrap: { node: { version: "26.14.0" }, codex: { version: "0.174.0" } }
    }));
    const identity = {
      schema: "opl_studio_linux_runtime_inspection.v1",
      protocol_version: 1,
      logical_distribution: "OPL-Linux",
      physical_distribution: "OPL-Linux",
      distribution_generation: 1,
      guest_install_id: "11111111-1111-4111-8111-111111111111",
      architecture: "x86_64",
      guest_user: "opl",
      wsl2: true,
      codex_home: "/home/opl/.codex",
      workspace_root: "/home/opl/code",
      native_windows_executor_fallback_allowed: false,
      active_operation_count: 0,
      codex_path: "/opt/opl/studio-runtime/codex-root/vendor/x86_64-unknown-linux-musl/bin/codex",
      codex_realpath: "/opt/opl/studio-runtime/codex-root/vendor/x86_64-unknown-linux-musl/bin/codex",
      codex_command_path: "/usr/local/bin/codex",
      codex_digest: hexA,
      codex_command_digest: hexA,
      framework_path: "/home/opl/.opl/one-person-lab/bin/opl",
      framework_digest: hexB,
      framework_ref: ref40,
      carrier_activation_digest: hexC,
      node_version: "26.14.0",
      codex_version: installedCodexVersion,
      opld_available: true,
      bootstrap_digest: inspectDigest
    };
    const receiptPath = path.join(userData, "installer", "receipts", "windows-wsl2-ready.json");
    const receiptBytes = `${JSON.stringify({
      schema: "opl_windows_wsl2_provisioning_receipt.v1",
      status: "ready",
      observed_at: "2026-12-09T00:00:00.000Z",
      distribution: "OPL-Linux",
      identity
    })}\n`;
    fs.writeFileSync(receiptPath, receiptBytes);
    fs.writeFileSync(`${receiptPath}.sha256`, `${crypto.createHash("sha256").update(receiptBytes).digest("hex")}  windows-wsl2-ready.json\n`);
    const calls = [];
    let currentCodex = installedCodexVersion;
    const spawnImpl = (_cmd, args) => {
      calls.push(args);
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => {};
      queueMicrotask(() => {
        if (args.some(a => String(a).endsWith("wslpath"))) {
          child.stdout.emit("data", Buffer.from("/mnt/c/App/resources/opl-wsl-host\n"));
        } else if (args.some(a => String(a).endsWith("windows-bootstrap.sh"))) {
          currentCodex = "0.174.0-linux-x64";
        } else if (args.some(a => String(a).includes("inspect.mjs"))) {
          child.stdout.emit("data", Buffer.from(`${JSON.stringify({ ...identity, codex_version: currentCodex })}\n`));
        }
        child.emit("close", 0);
      });
      return child;
    };
    return { base, userData, resources, calls, spawnImpl };
  };

  const skipFx = setupFixture("0.174.0-linux-x64");
  try {
    await createWindowsRuntime({
      platform: "win32", userDataPath: skipFx.userData, resourcesPath: skipFx.resources,
      readFile: fs.readFileSync, spawnImpl: skipFx.spawnImpl
    }).ensureReady();
    assert.equal(skipFx.calls.some(a => a.some(x => String(x).endsWith("windows-bootstrap.sh"))), false);
  } finally {
    fs.rmSync(skipFx.base, { recursive: true, force: true });
  }

  const upgradeFx = setupFixture("0.173.0-linux-x64");
  try {
    await createWindowsRuntime({
      platform: "win32", userDataPath: upgradeFx.userData, resourcesPath: upgradeFx.resources,
      readFile: fs.readFileSync, spawnImpl: upgradeFx.spawnImpl
    }).ensureReady();
    assert.equal(upgradeFx.calls.some(a => a.some(x => String(x).endsWith("windows-bootstrap.sh"))), true);
  } finally {
    fs.rmSync(upgradeFx.base, { recursive: true, force: true });
  }
});
