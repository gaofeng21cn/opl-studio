import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createWorkbenchServicesAdapter } from "../../plugins/core/opl-framework-bridge/src/workbench-services.mjs";
import { resolveDesktopRuntimeEnvironment } from "../../desktop/process-environment.mjs";
import { resolveAgyExecutable } from "../../plugins/core/opl-agy-native/src/agy-env.mjs";
import { codexLaunchEnvironment } from "../../plugins/core/opl-codex-native/src/service.mjs";

test("Desktop & native transports prioritize OPL-managed engines by default and hot-switch cleanly to external CLI without restart", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-studio-managed-first-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const stateDir = path.join(root, "state");
  const runtimeRoot = path.join(root, "runtime");
  const managedBinDir = path.join(runtimeRoot, "current", "bin");
  const extBinDir = path.join(root, "ext-bin");
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(managedBinDir, { recursive: true });
  fs.mkdirSync(extBinDir, { recursive: true });

  const managedCodex = path.join(managedBinDir, "codex");
  const managedAgy = path.join(managedBinDir, "agy");
  const extCodex = path.join(extBinDir, "codex");
  const extAgy = path.join(extBinDir, "agy");
  for (const bin of [managedCodex, managedAgy, extCodex, extAgy]) {
    fs.writeFileSync(bin, "echo ok\n", { mode: 0o755 });
  }

  const baseEnv = {
    HOME: root,
    OPL_STATE_DIR: stateDir,
    OPL_RUNTIME_ROOT: runtimeRoot,
    PATH: `${extBinDir}:/usr/bin:/bin`
  };

  const defaultDesktop = resolveDesktopRuntimeEnvironment({
    env: baseEnv,
    homeDir: root,
    activatedCodexPath: managedCodex,
    activatedAgyPath: managedAgy,
    readDirectory: () => []
  });
  assert.equal(defaultDesktop.OPL_CODEX_BIN, managedCodex);
  assert.equal(defaultDesktop.OPL_AGY_BIN, managedAgy);
  assert.equal(resolveAgyExecutable(defaultDesktop, stateDir)?.path, managedAgy);
  assert.equal(codexLaunchEnvironment(defaultDesktop, stateDir).PATH.split(path.delimiter)[0], managedBinDir);

  // Live toggle to external CLI while Host still holds boot-time defaultDesktop env!
  fs.writeFileSync(
    path.join(stateDir, "engine-preferences.json"),
    JSON.stringify({ schema: "opl_engine_preferences.v1", engine_source: "external", auto_update_engines: false })
  );

  assert.equal(resolveAgyExecutable(defaultDesktop, stateDir)?.path, extAgy);
  const hotSwitchedCodexEnv = codexLaunchEnvironment(defaultDesktop, stateDir);
  assert.equal(hotSwitchedCodexEnv.OPL_CODEX_BIN, undefined);
  assert.equal(hotSwitchedCodexEnv.PATH.split(path.delimiter)[0], extBinDir);

  const externalDesktop = resolveDesktopRuntimeEnvironment({
    env: baseEnv,
    homeDir: root,
    activatedCodexPath: managedCodex,
    activatedAgyPath: managedAgy,
    readDirectory: () => []
  });
  assert.equal(externalDesktop.OPL_CODEX_BIN, extCodex);
  assert.equal(externalDesktop.OPL_AGY_BIN, extAgy);
});

test("WeChat-style storage inventory accurately scans active engines, old unleased slots, package cache, and protects leased slots", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-studio-storage-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const stateDir = path.join(root, "state");
  const runtimeRoot = path.join(root, "runtime");
  const codexHome = path.join(root, "codex-home");
  const appCache = path.join(root, "app-cache");
  const appLogs = path.join(root, "app-logs");

  const v175 = path.join(runtimeRoot, "engines", "codex", "versions", "0.175.0");
  const v174 = path.join(runtimeRoot, "engines", "codex", "versions", "0.174.0");
  const v173 = path.join(runtimeRoot, "engines", "codex", "versions", "0.173.0");
  for (const d of [v175, v174, v173]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(v175, "codex"), "active-codex-binary-12345");
  fs.writeFileSync(path.join(v174, "codex"), "old-rollback-codex-binary-1234567890");
  fs.writeFileSync(path.join(v173, "codex"), "leased-codex-binary");
  fs.symlinkSync("versions/0.175.0", path.join(runtimeRoot, "engines", "codex", "current"));
  fs.symlinkSync("versions/0.174.0", path.join(runtimeRoot, "engines", "codex", "previous"));

  fs.mkdirSync(path.join(runtimeRoot, "active-leases"), { recursive: true });
  fs.writeFileSync(
    path.join(runtimeRoot, "active-leases", "codex-0.173.0.lease"),
    JSON.stringify({ engine_id: "codex", version: "0.173.0", pid: process.pid })
  );

  fs.mkdirSync(path.join(stateDir, "cache"), { recursive: true });
  fs.writeFileSync(path.join(stateDir, "cache", "agent-pack.tgz"), "cached-pack-archive");
  fs.mkdirSync(path.join(codexHome, "memories"), { recursive: true });
  fs.writeFileSync(path.join(codexHome, "memories", "MEMORY.md"), "precious-memory");

  const adapter = createWorkbenchServicesAdapter({
    client: { async call() { return {}; } },
    env: {
      HOME: root,
      OPL_STATE_DIR: stateDir,
      OPL_RUNTIME_ROOT: runtimeRoot,
      CODEX_HOME: codexHome,
      OPL_STUDIO_CACHE_ROOT: appCache,
      OPL_STUDIO_LOG_ROOT: appLogs
    }
  });

  const inv = await adapter.read("workbench#inventory", { refresh: true });
  assert.equal(inv.schema, "opl_local_data_lifecycle_inventory.v1");
  assert.ok(Array.isArray(inv.segments) && inv.segments.length === 5);

  const oldEngineCat = inv.categories.find((c) => c.id === "engine_old_versions");
  assert.ok(oldEngineCat, "engine_old_versions should be listed");
  assert.deepEqual(
    oldEngineCat.files.map((f) => f.id),
    ["engine_old_versions:engines/codex/versions/0.174.0"]
  );

  const pkgCacheCat = inv.categories.find((c) => c.id === "package_cache");
  assert.ok(pkgCacheCat && pkgCacheCat.reclaimableBytes > 0);

  const activeCodexProtected = inv.protectedCategories.find((c) => c.id === "active_engine_codex");
  assert.equal(activeCodexProtected?.version, "0.175.0");

  const cleanIds = [
    ...oldEngineCat.files.map((f) => f.id),
    ...pkgCacheCat.files.map((f) => f.id)
  ];
  const cleaned = await adapter.execute("workbench#cleanup", { ids: cleanIds });
  assert.equal(cleaned.status, "executed");
  assert.equal(cleaned.result.deletedCount, 2);
  assert.equal(fs.existsSync(v174), false, "unleased old slot should be removed");
  assert.equal(fs.existsSync(v175), true, "active current slot must remain");
  assert.equal(fs.existsSync(v173), true, "leased slot must remain protected");
  assert.equal(fs.existsSync(path.join(codexHome, "memories", "MEMORY.md")), true, "memory must remain untouched");
});
