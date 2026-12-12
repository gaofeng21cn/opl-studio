import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import test from "node:test";
import { startWindowsGuestHost } from "./windows-guest-host.mjs";
import { createWindowsGuestHost, verifyGuestPayloadFiles } from "./windows-guest-proxy.mjs";
import { stageWindowsGuestHost } from "./windows-guest-stage.mjs";
import { spawnSync } from "node:child_process";

function fixture({ verifyPayload = () => {} } = {}) {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
  const requests = [], nativeCalls = [], progress = [];
  let bootOptions, busy = false, closed = 0, spawned = false;
  const realCore = Object.assign(new EventEmitter(), {
    capabilities: () => ({ appServerAvailable: true }),
    codex: { capabilities: () => ({ available: true }), reloadConfiguration: async value => ({ reloaded: true, ...value }) },
    transport: { async runWhenIdle(operation) {
      if (busy) return { status: "deferred", reasonCode: "app_server_busy" };
      busy = true;
      try { return { status: "completed", result: await operation() }; } finally { busy = false; }
    } },
    opl: { runManagedUpdate: async operation => ({ operation }), runStartupMaintenance: async () => ({ system_action: { status: "completed" } }) },
    async invoke(method, payload) {
      requests.push({ method, payload });
      if (method === "pickFiles") return bootOptions.platform.pickFiles();
      if (method === "accessThreadWorkspace") return bootOptions.platform.accessWorkspacePath({ path: "/home/opl/code/report.pdf", action: "open" });
      if (method === "readNativeAppUpdateStatus") return bootOptions.nativeUpdater.perform("status");
      if (method === "bytes") return { data: Buffer.from([0, 1, 255]) };
      return { method, payload };
    },
    async close() { closed++; }
  });
  const originalEnv = { ...process.env };
  const worker = startWindowsGuestHost({ input: child.stdin, output: child.stdout, platform: "linux", arch: "x64",
    createCore: async options => { bootOptions = options; return realCore; } });
  const runtime = {
    ensureReady: async () => ({ identity: {
      schema: "opl_linux_runtime_inspection.v1", protocol_version: 1, logical_distribution: "OPL-Linux",
      physical_distribution: "OPL-Linux", guest_user: "opl", architecture: "x86_64", wsl2: true,
      codex_home: "/home/opl/.codex", workspace_root: "/home/opl/code", native_windows_executor_fallback_allowed: false,
      guest_install_id: "owned", distribution_generation: 1, active_operation_count: 0,
      codex_path: "/opt/opl/carrier/store/sha256/example/codex", codex_realpath: "/opt/opl/carrier/store/sha256/example/codex",
      codex_command_path: "/usr/local/bin/codex", framework_path: "/home/opl/.opl/one-person-lab/bin/opl", framework_ref: "a".repeat(40),
      ...Object.fromEntries(["carrier_activation_digest", "bootstrap_digest", "codex_digest", "codex_command_digest", "framework_digest"].map(key => [key, `sha256:${"b".repeat(64)}`]))
    } }),
    projectHostPath: async target => `/mnt/c/${target.replaceAll("\\", "/").replace(/^C:\//, "")}`,
    projectGuestPath: async target => `\\\\wsl.localhost\\OPL-Linux${target.replaceAll("/", "\\")}`,
    stageGuestHost: async (_source, digest) => `/home/opl/.opl/studio-host/${digest}/opl-wsl-host/desktop/windows-guest-host.mjs`,
    spawnGuestHost: entry => { assert.match(entry, /^\/home\/opl\/\.opl\/studio-host\/[0-9a-f]{64}\/opl-wsl-host\/desktop\/windows-guest-host\.mjs$/); spawned = true; return child; },
    close: async () => { child.emit("close", 0); }
  };
  const proxy = (schema = "opl_studio_windows_guest_host.v2") => createWindowsGuestHost({ windowsRuntime: runtime, resourcesPath: "C:\\App\\resources", userDataPath: "C:\\UserData",
    version: "26.9.24", instanceId: "instance", canonicalThreadHost: "NATIVE-WINDOWS", verifyPayload, readFile: () => JSON.stringify({ schema, platform: "linux", arch: "x64",
      entry: "desktop/windows-guest-host.mjs", shell_ref: "a".repeat(40), package_lock_sha256: "b".repeat(64) }),
    platform: {
      pickFiles: async () => [{ kind: "file", name: "a b.pdf", path: "C:\\files\\a b.pdf" }],
      accessWorkspacePath: async value => { nativeCalls.push(value); return { opened: true }; }
    }, nativeUpdater: { perform: async operation => ({ operation }) },
    onProgress: value => progress.push(value),
    carrierDiagnostics: { read: async () => ({ platform: "win32" }) }
  });
  return { proxy, requests, nativeCalls, progress, realCore, spawned: () => spawned, bootOptions: () => bootOptions, closed: () => closed,
    async cleanup() {
      (await worker).rpc.close();
      for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
      Object.assign(process.env, originalEnv);
    }
  };
}

test("guest stdio proxy retains Linux Framework/Codex ownership and forwards events, files and native services", async context => {
  const fx = fixture(); context.after(() => fx.cleanup());
  const proxy = await fx.proxy("opl_studio_windows_guest_host.v2");
  assert.equal(fx.progress.at(-1).stage, "ready");
  assert.equal(fx.bootOptions().env.CODEX_HOME, "/home/opl/.codex");
  assert.equal(fx.bootOptions().workspaceRoot, "/home/opl/code");
  assert.equal(fx.bootOptions().env.OPL_CODEX_BIN, "/usr/local/bin/codex");
  assert.equal(fx.bootOptions().canonicalThreadHost, "NATIVE-WINDOWS");
  assert.equal(fx.bootOptions().channelBindingFile, "/mnt/c/UserData/channel-transport-bindings.json");
  assert.equal(fx.bootOptions().env.OPL_DATA_DIR, "/mnt/c/UserData");
  assert.equal(fx.bootOptions().env.OPL_STATE_DIR, "/home/opl/.local/state/opl");
  assert.equal(fx.bootOptions().env.OPL_LINK_COMPANION_DATA_DIR, "/home/opl/.local/state/opl/link-companion");
  assert.equal(fx.bootOptions().env.OPL_APP_HOST_KIND, "desktop");
  assert.equal(fx.bootOptions().env.OPL_FRAMEWORK_PACKAGE_ROOT, "/home/opl/.opl/one-person-lab");
  assert.equal(fx.bootOptions().env.OPL_FRAMEWORK_UPDATE_TARGET_ROOT, fx.bootOptions().env.OPL_FRAMEWORK_PACKAGE_ROOT);
  const files = await proxy.invoke("pickFiles");
  assert.equal(files[0].path, "/mnt/c/files/a b.pdf");
  await proxy.invoke("accessThreadWorkspace");
  assert.deepEqual(fx.nativeCalls, [{ path: "\\\\wsl.localhost\\OPL-Linux\\home\\opl\\code\\report.pdf", action: "open" }]);
  assert.deepEqual(await proxy.invoke("readNativeAppUpdateStatus"), { operation: "status" });
  assert.deepEqual(await proxy.invoke("bytes"), { data: Buffer.from([0, 1, 255]) });
  const received = new Promise(resolve => proxy.once("event", resolve));
  fx.realCore.emit("event", { method: "codex/thread", params: { id: "guest-thread" } });
  assert.deepEqual(await received, { method: "codex/thread", params: { id: "guest-thread" } });
  assert.deepEqual(await proxy.opl.runManagedUpdate("check"), { operation: "check" });
  assert.deepEqual(await proxy.opl.runStartupMaintenance(), { system_action: { status: "completed" } });
  const unavailable = new Promise(resolve => proxy.once("event", resolve));
  fx.realCore.emit("event", { method: "host/availability", params: { available: false } });
  await unavailable;
  assert.equal(proxy.codex.capabilities().available, false);
  assert.equal(proxy.transport.initialized, false);
  await proxy.close();
  assert.ok(fx.closed() >= 1);
});

test("guest idle lease reserves admission through parent callback and permits updater shutdown without deadlock", async context => {
  const fx = fixture(); context.after(() => fx.cleanup());
  const proxy = await fx.proxy("opl_studio_windows_guest_host.v2");
  let release, entered;
  const inside = new Promise(resolve => { entered = resolve; });
  const hold = new Promise(resolve => { release = resolve; });
  const first = proxy.transport.runWhenIdle(async () => { entered(); await hold; return "done"; });
  await inside;
  assert.deepEqual(await proxy.transport.runWhenIdle(async () => "must-not-run"), { status: "deferred", reasonCode: "app_server_busy" });
  release();
  assert.deepEqual(await first, { status: "completed", result: "done" });
  assert.deepEqual(await proxy.transport.runWhenIdle(() => proxy.close()), { status: "completed", result: undefined });
});

test("guest payload admission validates exact files and bytes before launching Linux code", async context => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-wsl-payload-test-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "package-lock.json"), "fixture");
  const digest = crypto.createHash("sha256").update("fixture").digest("hex");
  const manifest = { package_lock_sha256: digest, files: [{ path: "package-lock.json", sha256: digest }] };
  await verifyGuestPayloadFiles(root, manifest);
  fs.writeFileSync(path.join(root, "unexpected.js"), "unexpected");
  await assert.rejects(verifyGuestPayloadFiles(root, manifest), /bytes differ/);
  fs.unlinkSync(path.join(root, "unexpected.js"));
  fs.writeFileSync(path.join(root, "package-lock.json"), "tampered");
  await assert.rejects(verifyGuestPayloadFiles(root, manifest), /bytes differ/);
});

test("stageWindowsGuestHost cleans corrupted cache directory and extracts large-listing archives safely", async context => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-wsl-stage-test-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const src = path.join(root, "src");
  const cache = path.join(root, "cache");
  fs.mkdirSync(path.join(src, "desktop"), { recursive: true });
  const entryBody = "console.log('ready');\n";
  const sha = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
  fs.writeFileSync(path.join(src, "desktop/windows-guest-host.mjs"), entryBody);
  const tarPath = path.join(src, "guest-host.tar.gz");
  const tarRes = spawnSync("tar", ["-czf", tarPath, "-C", src, "desktop/windows-guest-host.mjs"], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
    encoding: "utf8"
  });
  assert.equal(tarRes.status, 0, tarRes.stderr);
  const tarDigest = sha(fs.readFileSync(tarPath));
  const manifest = {
    schema: "opl_studio_windows_guest_host.v2",
    entry: "desktop/windows-guest-host.mjs",
    files: [
      { path: "guest-host.tar.gz", sha256: tarDigest }
    ],
    archive_files: [
      { path: "desktop/windows-guest-host.mjs", sha256: sha(Buffer.from(entryBody)) }
    ]
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest));
  fs.writeFileSync(path.join(src, "manifest.json"), manifestBytes);
  const expectedDigest = sha(manifestBytes);

  // Seed a corrupted cached extraction first and verify auto-clean + re-extract recovers.
  const cachedRoot = path.join(cache, expectedDigest, "opl-wsl-host", "desktop");
  fs.mkdirSync(cachedRoot, { recursive: true });
  fs.writeFileSync(path.join(cachedRoot, "windows-guest-host.mjs"), "corrupted");

  const first = await stageWindowsGuestHost(src, expectedDigest, cache);
  assert.equal(first.reused, false);
  assert.equal(fs.readFileSync(first.entry, "utf8"), entryBody);
  const second = await stageWindowsGuestHost(src, expectedDigest, cache);
  assert.equal(second.reused, true);
});

test("guest stdio proxy rejects retired opl_studio_windows_guest_host.v1 manifest schema", async context => {
  const fx = fixture();
  context.after(() => fx.cleanup());
  await assert.rejects(() => fx.proxy("opl_studio_windows_guest_host.v1"), /manifest is invalid/);
});


test("guest launch waits for asynchronous payload admission", async context => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const fx = fixture({ verifyPayload: () => gate }); context.after(() => fx.cleanup());
  const waiting = fx.proxy();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fx.spawned(), false);
  release();
  const proxy = await waiting;
  assert.equal(fx.spawned(), true);
  await proxy.close();
});

test("guest stdio proxy prewarms Windows AGY CLI once on first readInitialize", async context => {
  const actions = [];
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
  let prepareCalls = 0;
  const worker = startWindowsGuestHost({
    input: child.stdin,
    output: child.stdout,
    platform: "linux",
    arch: "x64",
    fullRuntimeRoot: path.join(os.tmpdir(), "nonexistent-opl-full-runtime"),
    prepareAgy: async () => {
      prepareCalls++;
      return { activationStatus: "deferred_background_or_l2", backgroundPrewarmNeeded: true };
    },
    createCore: async () => Object.assign(new EventEmitter(), {
      capabilities: () => ({ appServerAvailable: true }),
      codex: { capabilities: () => ({ available: true }) },
      transport: { runWhenIdle: async op => ({ status: "completed", result: await op() }) },
      opl: {
        executeAction: async action => { actions.push(action); return { status: "executed" }; },
        runManagedUpdate: async op => ({ op }),
        runStartupMaintenance: async () => ({ system_action: { status: "completed" } })
      },
      async invoke(method) { return { method }; },
      async close() {}
    })
  });
  context.after(async () => { await (await worker).close(); child.stdin.end(); });
  const responses = [];
  let onFrame;
  const waitFrame = id => new Promise((resolve, reject) => {
    const existing = responses.find(f => f.id === id);
    if (existing) return existing.error ? reject(new Error(existing.error.message)) : resolve(existing);
    const prev = onFrame;
    onFrame = frame => {
      prev?.(frame);
      if (frame.id === id) {
        if (frame.error) reject(new Error(frame.error.message));
        else resolve(frame);
      }
    };
  });
  let buf = "";
  child.stdout.on("data", chunk => {
    buf += String(chunk);
    for (;;) {
      const idx = buf.indexOf("\n");
      if (idx === -1) break;
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const frame = JSON.parse(line);
      responses.push(frame);
      onFrame?.(frame);
    }
  });
  child.stdin.write(JSON.stringify({
    type: "request",
    id: 1,
    method: "initialize",
    payload: {
      version: "1.0.5",
      instanceId: "win-agy-test",
      canonicalThreadHost: "WIN-HOST",
      guestDataRoot: "/mnt/c/UserData",
      channelBindingFile: "/mnt/c/UserData/bindings.json",
      identity: {
        schema: "opl_studio_linux_runtime_inspection.v1", protocol_version: 1, logical_distribution: "OPL-Linux",
        physical_distribution: "OPL-Linux", guest_user: "opl", architecture: "x86_64", wsl2: true,
        codex_home: "/home/opl/.codex", workspace_root: "/home/opl/code", native_windows_executor_fallback_allowed: false,
        guest_install_id: "owned", distribution_generation: 1, active_operation_count: 0,
        codex_path: "/opt/opl/studio-runtime/codex-root/vendor/x86_64-unknown-linux-musl/bin/codex",
        codex_realpath: "/opt/opl/studio-runtime/codex-root/vendor/x86_64-unknown-linux-musl/bin/codex",
        codex_command_path: "/usr/local/bin/codex",
        framework_path: "/home/opl/.opl/one-person-lab/bin/opl",
        framework_ref: "a".repeat(40),
        ...Object.fromEntries(["carrier_activation_digest", "bootstrap_digest", "codex_digest", "codex_command_digest", "framework_digest"].map(k => [k, `sha256:${"b".repeat(64)}`]))
      }
    }
  }) + "\n");
  await waitFrame(1);
  child.stdin.write(JSON.stringify({ type: "request", id: 2, method: "invoke", payload: { method: "readInitialize", payload: {} } }) + "\n");
  child.stdin.write(JSON.stringify({ type: "request", id: 3, method: "invoke", payload: { method: "readInitialize", payload: {} } }) + "\n");
  await waitFrame(2);
  await waitFrame(3);
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(prepareCalls, 1);
  assert.deepEqual(actions, [{ actionId: "agy_install", dryRun: false, payload: { confirmed: true } }]);
});
