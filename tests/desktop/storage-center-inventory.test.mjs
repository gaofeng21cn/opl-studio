import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createWorkbenchServicesAdapter } from "../../plugins/core/opl-framework-bridge/src/workbench-services.mjs";
import { resolveDesktopRuntimeEnvironment } from "../../desktop/process-environment.mjs";
import { resolveAgyExecutable } from "../../plugins/core/opl-agy-native/src/agy-env.mjs";
import { codexLaunchEnvironment } from "../../plugins/core/opl-codex-native/src/service.mjs";
import { CodexAppServerTransport } from "../../plugins/core/opl-codex-native/src/app-server-transport.mjs";
import { AgyStreamTransport } from "../../plugins/core/opl-agy-native/src/agy-transport.mjs";
import { prepareDesktopCodexRuntime } from "../../desktop/codex-offline-seed.mjs";
import { prepareDesktopAgyRuntime } from "../../desktop/agy-offline-seed.mjs";

const SHEBANG = String.fromCharCode(35, 33);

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

test("Full offline seeds unpack into managed slots even when external PATH binaries already exist", async () => {
  const managedCodex = "/runtime/current/bin/codex";
  const externalCodex = "/opt/homebrew/bin/codex";
  let codexInstalled = false;
  const codexRes = await prepareDesktopCodexRuntime({
    env: {
      OPL_FIRST_RUN_CODEX_PACKAGE_TARBALL: "/seed/pkg.tgz",
      OPL_FIRST_RUN_CODEX_PLATFORM_PACKAGE_TARBALL: "/seed/plat.tgz"
    },
    activatePending: true,
    executable: (f) => f === managedCodex || f === externalCodex,
    opl: {
      runManagedUpdate: async () => ({
        runtime_activation: {
          status: "active",
          codex: {
            runtime_binary_path: codexInstalled ? managedCodex : externalCodex,
            managed_binary_path: managedCodex
          }
        }
      }),
      executeAction: async (req) => {
        if (req.actionId === "codex_install") codexInstalled = true;
        return { status: "executed" };
      }
    }
  });
  assert.equal(codexInstalled, true, "Codex offline seed must unpack when managed slot is empty despite external CLI");
  assert.equal(codexRes.activatedCodexPath, managedCodex);

  const managedAgy = "/runtime/current/bin/agy";
  const externalAgy = "/opt/homebrew/bin/agy";
  let agyInstalled = false;
  const agyRes = await prepareDesktopAgyRuntime({
    env: {
      OPL_FIRST_RUN_AGY_ARCHIVE: "/seed/agy.tar.gz",
      OPL_FIRST_RUN_AGY_SHA256: "a".repeat(64)
    },
    executable: (f) => f === managedAgy || f === externalAgy,
    opl: {
      executeAction: async (req) => {
        if (req.actionId === "agy_install" && req.dryRun) {
          return {
            result: {
              agy: {
                runtime_binary_path: externalAgy,
                managed_binary_path: managedAgy
              }
            }
          };
        }
        if (req.actionId === "agy_install" && !req.dryRun) {
          agyInstalled = true;
          return { result: { runtime_binary_path: managedAgy } };
        }
        return {};
      }
    }
  });
  assert.equal(agyInstalled, true, "AGY offline seed must unpack when managed slot is empty despite external CLI");
  assert.equal(agyRes.activatedAgyPath, managedAgy);
});

test("Interactive Studio CodexAppServerTransport & AgyStreamTransport hold PID leases, auto-prune previous slot on healthy turn, and auto-rollback on 2 fast crashes", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-studio-interactive-slots-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const runtimeRoot = path.join(root, "runtime");
  const compatBinDir = path.join(runtimeRoot, "current", "bin");
  fs.mkdirSync(compatBinDir, { recursive: true });
  const nodeBin = process.execPath;

  // 1. Codex interactive transport: v0.175.0 (current) + v0.174.0 (previous)
  const codexRoot = path.join(runtimeRoot, "engines", "codex");
  const codexV175 = path.join(codexRoot, "versions", "0.175.0", "bin");
  const codexV174 = path.join(codexRoot, "versions", "0.174.0", "bin");
  fs.mkdirSync(codexV175, { recursive: true });
  fs.mkdirSync(codexV174, { recursive: true });

  const codexScript = [
    `${SHEBANG}${nodeBin}`,
    'const readline = require("node:readline");',
    'const rl = readline.createInterface({ input: process.stdin });',
    'rl.on("line", (line) => {',
    '  const msg = JSON.parse(line);',
    '  if (msg.id !== undefined && msg.method === "initialize") {',
    '    process.stdout.write(JSON.stringify({ id: msg.id, result: { serverInfo: { version: "0.175.0" } } }) + "\\n");',
    '  } else if (msg.id !== undefined && msg.method === "model/list") {',
    '    process.stdout.write(JSON.stringify({ id: msg.id, result: { data: [{ id: "gpt-5.4", model: "gpt-5.4" }], nextCursor: null } }) + "\\n");',
    '  }',
    '});'
  ].join("\n");
  fs.writeFileSync(path.join(codexV175, "codex"), codexScript, { mode: 0o755 });
  fs.writeFileSync(path.join(codexV174, "codex"), codexScript, { mode: 0o755 });
  fs.symlinkSync("versions/0.175.0", path.join(codexRoot, "current"));
  fs.symlinkSync("versions/0.174.0", path.join(codexRoot, "previous"));
  const compatCodex = path.join(compatBinDir, "codex");
  fs.symlinkSync(path.relative(compatBinDir, path.join(codexV175, "codex")), compatCodex);

  const transport = new CodexAppServerTransport({
    command: compatCodex,
    cwd: root,
    env: { ...process.env, HOME: root, OPL_RUNTIME_ROOT: runtimeRoot }
  });
  await transport.start();
  const leaseFilesWhileRunning = fs.readdirSync(path.join(runtimeRoot, "active-leases")).filter((f) => f.startsWith("codex-0.175.0-"));
  assert.equal(leaseFilesWhileRunning.length, 1, "Interactive Codex App Server must hold a live PID lease while running");

  const waitForCondition = async (predicate, timeoutMs = 3_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate()) return true;
      await new Promise((r) => setTimeout(r, 25));
    }
    return predicate();
  };

  const models = await transport.listModels();
  assert.equal(models.data.length, 1);
  assert.equal(
    await waitForCondition(() => !fs.existsSync(path.join(codexRoot, "versions", "0.174.0"))),
    true,
    "Unleased previous Codex slot must be pruned automatically after healthy interactive RPC"
  );
  assert.equal(fs.lstatSync(path.join(codexRoot, "previous"), { throwIfNoEntry: false }), undefined);

  await transport.close();
  const leaseFilesAfterClose = fs.readdirSync(path.join(runtimeRoot, "active-leases")).filter((f) => f.startsWith("codex-0.175.0-"));
  assert.equal(leaseFilesAfterClose.length, 0, "PID lease must be cleaned up on transport close");

  // 2. AGY interactive transport: 2 fast crashes on broken v1.5.26 -> auto-rollback to v1.5.25 -> healthy run succeeds
  const agyRoot = path.join(runtimeRoot, "engines", "agy");
  const agyV26 = path.join(agyRoot, "versions", "1.5.26", "bin");
  const agyV25 = path.join(agyRoot, "versions", "1.5.25", "bin");
  fs.mkdirSync(agyV26, { recursive: true });
  fs.mkdirSync(agyV25, { recursive: true });
  fs.writeFileSync(path.join(agyRoot, "versions", "1.5.25", "engine-receipt.json"), JSON.stringify({
    schema: "opl_engine_slot_receipt.v1",
    engine_id: "agy",
    version: "1.5.25",
    binary_rel_path: "bin/agy"
  }));
  fs.writeFileSync(
    path.join(agyV26, "agy"),
    `${SHEBANG}${nodeBin}\nprocess.stderr.write("fatal startup crash\\n"); process.exit(1);\n`,
    { mode: 0o755 }
  );
  fs.writeFileSync(
    path.join(agyV25, "agy"),
    `${SHEBANG}${nodeBin}\nprocess.stdout.write(JSON.stringify({ type: "result", result: "healthy reply" }) + "\\n");\n`,
    { mode: 0o755 }
  );
  fs.symlinkSync("versions/1.5.26", path.join(agyRoot, "current"));
  fs.symlinkSync("versions/1.5.25", path.join(agyRoot, "previous"));
  const compatAgy = path.join(compatBinDir, "agy");
  fs.symlinkSync(path.relative(compatBinDir, path.join(agyV26, "agy")), compatAgy);

  const agyTransport = new AgyStreamTransport({
    cwd: root,
    stateDir: path.join(root, "state"),
    dshHome: path.join(root, "dsh"),
    env: {
      ...process.env,
      HOME: root,
      OPL_RUNTIME_ROOT: runtimeRoot,
      GEMINI_API_KEY: "test-key"
    }
  });

  await assert.rejects(() => agyTransport.sendMessage({ prompt: "hi 1", cwd: root }));
  await new Promise((r) => setTimeout(r, 60));
  await assert.rejects(() => agyTransport.sendMessage({ prompt: "hi 2", cwd: root }));
  await new Promise((r) => setTimeout(r, 80));

  assert.equal(fs.readlinkSync(path.join(agyRoot, "current")), "versions/1.5.25", "2 fast crashes in interactive AGY must roll current back to previous");
  const agyHealth = JSON.parse(fs.readFileSync(path.join(agyRoot, "health.json"), "utf8"));
  assert.equal(agyHealth.failures["1.5.26"]?.quarantined, true);

  const thirdReply = await agyTransport.sendMessage({ prompt: "hi 3", cwd: root });
  assert.equal(thirdReply.finalMessage, "healthy reply");
});

test("Storage inventory reports OPL family unified data, legacy hygiene status, and cleans stale family caches safely", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-studio-family-hygiene-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const unifiedDataRoot = path.join(root, "Library", "Application Support", "OPL", "data");
  const iphoneData = path.join(unifiedDataRoot, "iphone-steward");
  const photoData = path.join(unifiedDataRoot, "opl-photo-restore");
  fs.mkdirSync(iphoneData, { recursive: true });
  fs.mkdirSync(photoData, { recursive: true });
  fs.writeFileSync(path.join(iphoneData, "state.db"), "iphone-steward-unified-data");
  fs.writeFileSync(path.join(photoData, "jobs.json"), "photo-restore-unified-data-12345");

  const familyCacheRoot = path.join(root, "Library", "Caches", "com.onepersonlab.iphone-steward");
  fs.mkdirSync(familyCacheRoot, { recursive: true });
  const staleCacheFile = path.join(familyCacheRoot, "thumb.cache");
  fs.writeFileSync(staleCacheFile, "stale-thumbnail-cache-bytes");
  const oldTime = new Date(Date.now() - 10 * 60 * 1000);
  fs.utimesSync(staleCacheFile, oldTime, oldTime);

  const legacyDir = path.join(root, ".local", "share", "iphone-steward");
  fs.mkdirSync(legacyDir, { recursive: true });
  fs.writeFileSync(path.join(legacyDir, "old.db"), "legacy-data");

  const adapter = createWorkbenchServicesAdapter({
    client: { async call() { return {}; } },
    env: {
      HOME: root,
      OPL_STATE_DIR: path.join(root, "state"),
      OPL_RUNTIME_ROOT: path.join(root, "runtime"),
      CODEX_HOME: path.join(root, "codex-home"),
      OPL_FAMILY_DATA_ROOT: unifiedDataRoot,
      OPL_FAMILY_CACHE_ROOT: familyCacheRoot
    }
  });

  const invWithLegacy = await adapter.read("workbench#inventory", { refresh: true });
  assert.equal(invWithLegacy.family_hygiene.status, "legacy_detected");
  assert.equal(invWithLegacy.family_hygiene.apps.length, 2);
  assert.equal(invWithLegacy.family_hygiene.legacyRemnants.length, 1);
  assert.equal(invWithLegacy.family_hygiene.legacyRemnants[0].appId, "iphone-steward");

  const protectedUnified = invWithLegacy.protectedCategories.find((c) => c.id === "family_unified_data");
  assert.ok(protectedUnified && protectedUnified.bytes > 0);

  const familyCacheCat = invWithLegacy.categories.find((c) => c.id === "family_caches");
  assert.ok(familyCacheCat && familyCacheCat.files.length === 1);

  const cleaned = await adapter.execute("workbench#cleanup", { ids: familyCacheCat.files.map((f) => f.id) });
  assert.equal(cleaned.status, "executed");
  assert.equal(cleaned.result.deletedCount, 1);
  assert.equal(fs.existsSync(staleCacheFile), false);
  assert.equal(fs.existsSync(path.join(iphoneData, "state.db")), true, "unified family data must stay protected");

  fs.rmSync(legacyDir, { recursive: true, force: true });
  const invClean = await adapter.read("workbench#inventory", { refresh: true });
  assert.equal(invClean.family_hygiene.status, "clean");
  assert.equal(invClean.family_hygiene.legacyRemnants.length, 0);
});
