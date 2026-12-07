import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { closeWithin, prewarmInstalledFlowAgy, resolveHeadlessConfig, startHeadlessHost } from "../../scripts/headless/server.mjs";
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
