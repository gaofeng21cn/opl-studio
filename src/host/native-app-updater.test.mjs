import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createNativeAppUpdater,
  createNativeAppUpdaterFromEnvironment
} from "../../plugins/core/opl-host-core/src/native-app-updater.mjs";

const commandSet = (executable) => ({
  status: { executable, args: ["status", "--json"] },
  check: { executable, args: ["check", "--json"] },
  apply: { executable, args: ["apply", "--json"] },
  restart: { executable, args: ["restart", "--json"] }
});

test("standalone and Docker carriers execute only their fixed command plans", async () => {
  for (const [carrier, host] of [
    ["standalone_headless_webui", "native"],
    ["docker_webui", "web"]
  ]) {
    const calls = [];
    const updater = createNativeAppUpdater({
      carrier,
      currentVersion: "1.0.0",
      commands: commandSet("/opt/one-person-lab/bin/app-update-runner"),
      execute: async (executable, args, options) => {
        calls.push({ executable, args, options });
        return {
          stdout: JSON.stringify({
            schema: "opl_native_app_updater.v1",
            state: args[0] === "check" ? "available" : "applied",
            targetVersion: "1.1.0",
            restartRequired: args[0] === "apply",
            accepted: true
          })
        };
      }
    });

    const result = await updater.perform("check", {
      executable: "/tmp/request-controlled-command",
      args: ["malicious"]
    });
    assert.equal(result.schema, "opl_native_app_updater.v1");
    assert.equal(result.owner, "one-person-lab-app_native_host");
    assert.equal(result.host, host);
    assert.equal(result.operation, "check");
    assert.equal(result.state, "available");
    assert.equal(result.currentVersion, "1.0.0");
    assert.equal(result.targetVersion, "1.1.0");
    assert.deepEqual(calls, [{
      executable: "/opt/one-person-lab/bin/app-update-runner",
      args: ["check", "--json"],
      options: { timeout: 120_000, windowsHide: true }
    }]);
  }

  const shellSkipUpdater = createNativeAppUpdater({
    carrier: "standalone_headless_webui",
    currentVersion: "26.12.4",
    commands: commandSet("/opt/one-person-lab/bin/app-update-runner"),
    execute: async () => ({
      stdout: JSON.stringify({
        schema: "opl_native_app_updater.v1",
        state: "not_available",
        currentVersion: "26.12.4",
        targetVersion: "26.12.5",
        shellFingerprint: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        shellEquivalentSkipped: true,
        skippedTargetVersion: "26.12.5",
        restartRequired: false
      })
    })
  });
  const skipped = await shellSkipUpdater.perform("check");
  assert.equal(skipped.shellEquivalentSkipped, true);
  assert.equal(skipped.skippedTargetVersion, "26.12.5");
  assert.match(skipped.shellFingerprint ?? "", /^sha256:[0-9a-f]{64}$/);
});

test("environment configuration requires one absolute executable and explicit argv for every operation", async () => {
  const calls = [];
  const updater = createNativeAppUpdaterFromEnvironment({
    env: {
      OPL_NATIVE_APP_UPDATE_CARRIER: "docker_webui",
      OPL_NATIVE_APP_UPDATE_EXECUTABLE: "/usr/local/libexec/opl-webui-update",
      OPL_NATIVE_APP_UPDATE_STATUS_ARGS_JSON: '["status","--json"]',
      OPL_NATIVE_APP_UPDATE_CHECK_ARGS_JSON: '["check","--json"]',
      OPL_NATIVE_APP_UPDATE_APPLY_ARGS_JSON: '["apply","--json"]',
      OPL_NATIVE_APP_UPDATE_RESTART_ARGS_JSON: '["recreate","--json"]',
      OPL_NATIVE_APP_UPDATE_CURRENT_VERSION: "2.0.0"
    },
    execute: async (executable, args) => {
      calls.push([executable, args]);
      return {
        stdout: JSON.stringify({
          schema: "opl_native_app_updater.v1",
          state: "recreated",
          currentVersion: "2.1.0",
          restartRequired: false,
          accepted: true
        })
      };
    }
  });

  const result = await updater.perform("restart");
  assert.equal(result.supported, true);
  assert.equal(result.state, "recreated");
  assert.equal(result.currentVersion, "2.1.0");
  assert.deepEqual(calls, [[
    "/usr/local/libexec/opl-webui-update",
    ["recreate", "--json"]
  ]]);

  const incomplete = createNativeAppUpdaterFromEnvironment({
    env: {
      OPL_NATIVE_APP_UPDATE_CARRIER: "standalone_headless_webui",
      OPL_NATIVE_APP_UPDATE_EXECUTABLE: "relative/runner"
    }
  });
  const unsupported = await incomplete.perform("check");
  assert.equal(unsupported.supported, false);
  assert.equal(unsupported.state, "unsupported");
  assert.equal(unsupported.reasonCode, "carrier_update_config_invalid");
});

test("an unconfigured WebUI host remains truthfully unsupported", async () => {
  const updater = createNativeAppUpdaterFromEnvironment({ env: {} });
  const result = await updater.perform("check");
  assert.deepEqual(result, {
    schema: "opl_native_app_updater.v1",
    owner: "one-person-lab-app_native_host",
    host: "web",
    operation: "check",
    supported: false,
    state: "unsupported",
    restartRequired: false,
    reasonCode: "native_host_required",
    ownerFallback: "one-person-lab-app"
  });
});

test("docker_webui resolves currentVersion from OPL_APP_VERSION or image manifest", async (t) => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "opl-updater-docker-"));
  t.after(() => rm(tmpDir, { recursive: true, force: true }));
  const manifestPath = path.join(tmpDir, "manifest.json");
  await writeFile(manifestPath, JSON.stringify({ app_version: "1.0.4", image_flavor: "full" }));

  const manifestUpdater = createNativeAppUpdaterFromEnvironment({
    env: {
      HOME: "/data",
      OPL_DATA_DIR: "/data",
      OPL_WORKSPACE_ROOT: "/projects",
      OPL_IMAGE_MANIFEST_PATH: manifestPath
    }
  });
  const manifestState = await manifestUpdater.perform("check");
  assert.equal(manifestState.carrierAdapter, "docker_webui");
  assert.equal(manifestState.currentVersion, "1.0.4");

  const envUpdater = createNativeAppUpdaterFromEnvironment({
    env: {
      HOME: "/data",
      OPL_DATA_DIR: "/data",
      OPL_WORKSPACE_ROOT: "/projects",
      OPL_APP_VERSION: "v1.0.5",
      OPL_IMAGE_MANIFEST_PATH: manifestPath
    }
  });
  const envState = await envUpdater.perform("check");
  assert.equal(envState.currentVersion, "1.0.5");
});
