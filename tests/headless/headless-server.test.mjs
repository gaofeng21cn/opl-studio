import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { closeWithin, createHeadlessSelfRestartUpdater, HEADLESS_CANDIDATE_ACTION_ALLOWLIST, prewarmInstalledFlowAgy, resolveHeadlessConfig, startHeadlessHost } from "../../scripts/headless/server.mjs";
import { createWebUiHost } from "../../src/host/http-host.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const fixture = path.join(root, "src", "host", "fixtures", "fake-app-server.mjs");

async function webRoot() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "opl-headless-web-"));
  await writeFile(path.join(directory, "index.html"), '<div id="root"></div>', "utf8");
  return directory;
}

test("AGY prewarm only projects assets from an enabled, installed Flow package", async t => {
  const data = await mkdtemp(path.join(os.tmpdir(), "opl-flow-agy-prewarm-"));
  t.after(() => rm(data, { recursive: true, force: true }));
  const install = path.join(data, "installed-flow");
  const baseline = path.join(install, "templates", "antigravity");
  await mkdir(baseline, { recursive: true });
  await writeFile(path.join(baseline, "baseline-manifest.json"), "{}");
  const manifest = { identity: { id: "opl-flow" } };
  let record;
  const projected = [];
  const env = { OPL_FRAMEWORK_PACKAGE_ROOT: "/fixture/framework", OPL_DATA_DIR: data };
  const args = {
    client: {
      async call(method, payload) {
        assert.equal(method, "pack.inspect");
        assert.deepEqual(payload, { package_id: "opl-flow" });
        if (!record) throw Object.assign(new Error("missing"), { code: "PACK_NOT_FOUND" });
        return record;
      }
    },
    env,
    async loadPack(root) {
      assert.equal(root, "/fixture/framework");
      return { projectPackageToAgyCarrier: options => { projected.push(options); } };
    }
  };
  await prewarmInstalledFlowAgy(args);
  record = { enabled: false, install_path: install, manifest };
  await prewarmInstalledFlowAgy(args);
  assert.deepEqual(projected, []);
  record.enabled = true;
  await prewarmInstalledFlowAgy(args);
  assert.deepEqual(projected, [{ installPath: install, manifest, env, agyHome: path.join(data, "opl", "state", "carriers", "agy-home") }]);
});

test("headless config validates bind, port, shutdown bound, and renderer root", () => {
  const config = resolveHeadlessConfig({
    OPL_HEADLESS_HOST: "0.0.0.0",
    OPL_HEADLESS_PORT: "8123",
    OPL_HEADLESS_SHUTDOWN_TIMEOUT_MS: "900",
    OPL_WEBUI_ROOT: "/tmp/opl-renderer"
  });
  assert.deepEqual(config, {
    address: "0.0.0.0",
    port: 8123,
    shutdownTimeoutMs: 900,
    webRoot: "/tmp/opl-renderer"
  });
  assert.throws(() => resolveHeadlessConfig({ OPL_HEADLESS_PORT: "70000" }), /OPL_HEADLESS_PORT/);
  assert.throws(() => resolveHeadlessConfig({ OPL_HEADLESS_SHUTDOWN_TIMEOUT_MS: "0" }), /SHUTDOWN_TIMEOUT/);
});

test("standalone host serves health and readiness from the shared host core", async (t) => {
  const directory = await webRoot();
  const project = await mkdtemp(path.join(os.tmpdir(), "opl-headless-health-project-"));
  const service = await startHeadlessHost({
    config: { address: "127.0.0.1", port: 0, shutdownTimeoutMs: 500, webRoot: directory },
    createHost: (options) => createWebUiHost({
      ...options,
      dshHome: path.join(project, "dsh-home"),
      workspaceRoot: project,
      env: {
        ...process.env,
        OPL_DATA_DIR: project,
        CODEX_APP_SERVER_COMMAND: process.execPath,
        CODEX_APP_SERVER_ARGS: fixture
      },
      opl: {
        readState: async () => ({}),
        readInitialize: async () => ({}),
        readFullDrilldown: async () => ({}),
        readDomainDetailView: async () => ({}),
        readContribution: async () => ({}),
        executeAction: async () => ({})
      }
    })
  });
  t.after(() => service.host.close());

  const baseUrl = `http://127.0.0.1:${service.port}`;
  const health = await fetch(`${baseUrl}/healthz`);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).status, "ok");
  const readiness = await fetch(`${baseUrl}/readyz`);
  assert.equal(readiness.status, 200);
  assert.equal((await readiness.json()).status, "ready");
});

test("bounded close reports a stalled shutdown", async () => {
  const result = await closeWithin({ close: () => new Promise(() => {}) }, 20);
  assert.deepEqual(result, { timedOut: true });
});

test("standalone Node command starts the shared renderer and exits cleanly on SIGTERM", async (t) => {
  const directory = await webRoot();
  const project = await mkdtemp(path.join(os.tmpdir(), "opl-headless-project-"));
  await mkdir(path.join(project, "codex"));
  const legacyData = path.join(project, "Library", "Application Support", "One Person Lab", "opl-data");
  await mkdir(legacyData, { recursive: true });
  const legacySource = path.join(legacyData, "aionui-config.txt");
  const retiredBytes = '{"theme":"dark","custom":"keep unchanged"}';
  await writeFile(legacySource, retiredBytes);
  const retiredSha256 = createHash("sha256").update(retiredBytes).digest("hex");
  t.after(async () => {
    await rm(project, { recursive: true, force: true });
    await rm(directory, { recursive: true, force: true });
  });
  const child = spawn(process.execPath, ["scripts/headless/run.mjs"], {
    cwd: root,
    env: {
      ...process.env,
      OPL_WEBUI_ROOT: directory,
      OPL_HEADLESS_HOST: "127.0.0.1",
      OPL_HEADLESS_PORT: "0",
      OPL_HEADLESS_SHUTDOWN_TIMEOUT_MS: "2000",
      OPL_STUDIO_CODEX_CWD: project,
      OPL_DATA_DIR: project,
      HOME: project,
      DSH_HOME: path.join(project, "dsh-home"),
      CODEX_APP_SERVER_COMMAND: process.execPath,
      CODEX_APP_SERVER_ARGS: fixture
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  t.after(() => {
    if (child.exitCode === null) child.kill("SIGKILL");
  });

  const lines = readline.createInterface({ input: child.stdout });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr = `${stderr}${chunk}`.slice(-4000); });
  const listening = await new Promise((resolve, reject) => {
    // Cold profile/module initialization runs in a separate Node process and
    // can take longer on a busy release runner. Keep a bounded startup budget
    // without turning normal cold boot into a false source-gate failure.
    const timeout = setTimeout(() => reject(new Error(`headless runner did not listen within 45s: ${stderr}`)), 45_000);
    child.once("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`headless runner exited early: ${code}: ${stderr}`));
    });
    lines.on("line", (line) => {
      const value = JSON.parse(line);
      if (value.status === "headless_server_listening") {
        clearTimeout(timeout);
        resolve(value);
      }
    });
  });
  assert.equal(listening.renderer, "shared_webui");
  assert.equal(listening.appServerAvailable, true);
  assert.equal((await fetch(`http://127.0.0.1:${listening.port}/readyz`)).status, 200);
  const retainedBytes = await readFile(legacySource);
  assert.equal(retainedBytes.toString("utf8"), retiredBytes);
  assert.equal(createHash("sha256").update(retainedBytes).digest("hex"), retiredSha256);

  child.kill("SIGTERM");
  const exit = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("headless runner did not stop")), 4_000);
    child.once("exit", (code, signal) => {
      clearTimeout(timeout);
      resolve({ code, signal });
    });
  });
  assert.deepEqual(exit, { code: 0, signal: null });
});

test("startHeadlessHost prewarms AGY immediately after official profile completes", async (t) => {
  const directory = await webRoot();
  const sandboxHome = await mkdtemp(path.join(os.tmpdir(), "opl-headless-home-"));
  const resources = await mkdtemp(path.join(os.tmpdir(), "opl-headless-official-"));
  const data = await mkdtemp(path.join(os.tmpdir(), "opl-headless-official-data-"));
  const previousHome = process.env.HOME;
  process.env.HOME = sandboxHome;
  t.after(async () => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    await rm(sandboxHome, { recursive: true, force: true });
    await rm(directory, { recursive: true, force: true });
    await rm(resources, { recursive: true, force: true });
    await rm(data, { recursive: true, force: true });
  });
  const officialRoot = path.join(resources, "opl-official-profile");
  const flowInstall = path.join(data, "installed-flow");
  await mkdir(officialRoot, { recursive: true });
  await mkdir(path.join(flowInstall, "templates", "antigravity"), { recursive: true });
  await writeFile(path.join(flowInstall, "templates", "antigravity", "baseline-manifest.json"), "{}");
  const helper = "import fs from 'node:fs'; const args=process.argv; const idx=args.indexOf('--intent'); const intent=args[idx+1]; const roots=[]; for(let i=0;i<args.length;i++) if(args[i]==='--root-package-id') roots.push(args[i+1]); process.stdout.write(JSON.stringify({official_profile_package_apply:{surface_kind:'opl_app_official_profile_package_apply.v1',intent,dry_run:false,status:'completed',root_package_ids:roots,items:roots.map(id=>({package_id:id,status:'installed',changed:true}))}}));\n";
  const profile = JSON.stringify({
    official_profile: {
      authority: "one-person-lab-app",
      apply_on: ["first_install", "explicit_restore"],
      never_apply_on: ["app_update"],
      desired_root_package_ids: ["opl-flow"]
    }
  });
  await writeFile(path.join(officialRoot, "official-profile-package-apply.ts"), helper);
  await writeFile(path.join(officialRoot, "app-product-profile.json"), profile);
  await writeFile(path.join(officialRoot, "manifest.json"), JSON.stringify({
    schema: "opl_app_official_profile_resources.v1",
    authority: "one-person-lab-app",
    helper_sha256: createHash("sha256").update(helper).digest("hex"),
    profile_sha256: createHash("sha256").update(profile).digest("hex")
  }));

  const applyEnv = path.join(data, "fake-fw");
  await mkdir(applyEnv, { recursive: true });
  const env = {
    ...process.env,
    HOME: sandboxHome,
    OPL_OFFICIAL_PROFILE_RESOURCES: resources,
    OPL_DATA_DIR: data,
    OPL_FRAMEWORK_PACKAGE_ROOT: undefined,
    OPL_APP_OPL_BIN: undefined,
    OPL_COMMAND: undefined
  };
  let prewarmResolve;
  const prewarmCalled = new Promise((resolve) => {
    prewarmResolve = resolve;
  });
  let prewarmCalls = 0;
  const fakeHost = {
    host: "127.0.0.1",
    port: 0,
    close: async () => {},
    core: {
      framework: {
        client: {
          async call(method, payload) {
            if (method === "pack.inspect" && payload?.package_id === "opl-flow") {
              prewarmCalls += 1;
              prewarmResolve();
              return { enabled: true, install_path: flowInstall, manifest: { identity: { id: "opl-flow" } } };
            }
            return {};
          }
        }
      },
      invoke: async () => {
        env.OPL_FRAMEWORK_PACKAGE_ROOT = applyEnv;
        return { readback: { exitCode: 0 } };
      }
    }
  };
  const started = await startHeadlessHost({
    config: { address: "127.0.0.1", port: 0, shutdownTimeoutMs: 500, webRoot: directory },
    createHost: async () => fakeHost,
    env
  });
  t.after(() => started.host.close());
  await prewarmCalled;
  assert.equal(prewarmCalls, 1);
  const repeat = await started.host.core.applyOfficialProfileWhenReady({ readback: { exitCode: 0 } });
  assert.equal(repeat.status, "skipped");
});

test("createHeadlessSelfRestartUpdater schedules graceful restart on restart and leaves other ops unsupported", async () => {
  let triggered = 0;
  const updater = createHeadlessSelfRestartUpdater({
    onRequestRestart: () => { triggered += 1; },
    delayMs: 10
  });
  const checkOutcome = await updater.perform("check");
  assert.equal(checkOutcome.supported, false);
  assert.equal(checkOutcome.state, "unsupported");
  const restartOutcome = await updater.perform("restart");
  assert.equal(restartOutcome.supported, true);
  assert.equal(restartOutcome.state, "restart_scheduled");
  assert.equal(restartOutcome.restartRequired, true);
  assert.equal(restartOutcome.accepted, true);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(triggered, 1);
});

test("startHeadlessHost wires candidateActionAllowlist, nativeUpdater, and updateMaintenance consistently", async (t) => {
  const directory = await webRoot();
  const data = await mkdtemp(path.join(os.tmpdir(), "opl-headless-maintenance-"));
  t.after(async () => {
    await rm(directory, { recursive: true, force: true });
    await rm(data, { recursive: true, force: true });
  });
  let receivedOptions;
  let restartCalls = 0;
  const emitted = [];
  const fakeHost = {
    host: "127.0.0.1",
    port: 0,
    async close() {
      await this.core.updateMaintenance?.close();
    },
    core: {
      opl: {
        runManagedUpdate: async () => ({ managed_update: { components: [], execution: { status: "completed" } } })
      },
      codex: {
        transport: {
          runWhenIdle: async (fn) => ({ status: "completed", result: await fn() })
        }
      },
      invoke: async () => ({}),
      emit: (eventName, payload) => { emitted.push({ eventName, payload }); }
    }
  };
  const started = await startHeadlessHost({
    config: { address: "127.0.0.1", port: 0, shutdownTimeoutMs: 500, webRoot: directory },
    createHost: async (options) => {
      receivedOptions = options;
      return fakeHost;
    },
    env: {
      ...process.env,
      OPL_DATA_DIR: data,
      OPL_STUDIO_MANAGED_UPDATES: "1",
      OPL_HEADLESS_ALLOW_SELF_RESTART: "1"
    },
    onRequestRestart: () => { restartCalls += 1; }
  });
  t.after(() => started.host.close());
  assert.deepEqual(receivedOptions.candidateActionAllowlist, HEADLESS_CANDIDATE_ACTION_ALLOWLIST);
  assert.ok(receivedOptions.nativeUpdater, "headless host should expose self-restart nativeUpdater");
  assert.ok(started.host.core.updateMaintenance, "headless host should mount updateMaintenance");
  const snap = started.host.core.updateMaintenance.snapshot();
  assert.equal(snap.schema, "opl_studio_update_maintenance.v1");
  const res = await receivedOptions.nativeUpdater.perform("restart");
  assert.equal(res.accepted, true);
  assert.equal(res.state, "restart_scheduled");
  await new Promise((resolve) => setTimeout(resolve, 260));
  assert.equal(restartCalls, 1);
});
