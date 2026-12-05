import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { agyOfflineSeedEnvironment, prepareDesktopAgyRuntime } from "./agy-offline-seed.mjs";

test("agyOfflineSeedEnvironment projects verified Full seed metadata and tolerates legacy Full manifests", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-desktop-agy-seed-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const manifestDir = path.join(root, "manifest");
  fs.mkdirSync(manifestDir, { recursive: true });
  fs.writeFileSync(path.join(manifestDir, "full-package-manifest.json"), JSON.stringify({ version: "1.0.0" }));
  assert.deepEqual(agyOfflineSeedEnvironment(root, { KEEP: "1" }), { KEEP: "1" });

  const relPath = "runtime-payloads/agy-cli/1.5.24/agy-darwin-arm64.tar.zst";
  const archiveFile = path.join(root, relPath);
  fs.mkdirSync(path.dirname(archiveFile), { recursive: true });
  const payload = Buffer.from("verified-agy-seed-payload");
  fs.writeFileSync(archiveFile, payload);
  const sha256 = crypto.createHash("sha256").update(payload).digest("hex");

  fs.writeFileSync(path.join(manifestDir, "full-package-manifest.json"), JSON.stringify({
    agy_offline_seed: {
      schema: "opl_full_agy_offline_seed.v1",
      version: "1.5.24",
      installation_owner: "one-person-lab",
      archive: {
        path: relPath,
        sha256,
        size_bytes: payload.byteLength
      }
    }
  }));

  const projected = agyOfflineSeedEnvironment(root, { KEEP: "1" });
  assert.equal(projected.OPL_FIRST_RUN_AGY_ARCHIVE, archiveFile);
  assert.equal(projected.OPL_FIRST_RUN_AGY_SHA256, sha256);
  assert.equal(projected.OPL_FIRST_RUN_AGY_VERSION, "1.5.24");

  fs.writeFileSync(archiveFile, Buffer.from("tampered-bytes"));
  assert.throws(() => agyOfflineSeedEnvironment(root, {}), /does not match its manifest/);
});

test("prepareDesktopAgyRuntime activates bundled seed immediately and defers Standard prewarm non-blockingly", async () => {
  const calls = [];
  const oplBundled = {
    executeAction: async (req) => {
      calls.push(req);
      if (req.dryRun) {
        return {
          app_action_execution: {
            result: { agy: { runtime_binary_path: null, managed_binary_path: "/managed/bin/agy" } }
          }
        };
      }
      return {
        app_action_execution: {
          result: { status: "installed", runtime_binary_path: "/managed/bin/agy" }
        }
      };
    }
  };

  const bundledRes = await prepareDesktopAgyRuntime({
    env: {
      OPL_FIRST_RUN_AGY_ARCHIVE: "/seed/agy.tar.zst",
      OPL_FIRST_RUN_AGY_SHA256: "a".repeat(64)
    },
    opl: oplBundled,
    executable: (p) => p === "/managed/bin/agy"
  });
  assert.equal(bundledRes.activationStatus, "active");
  assert.equal(bundledRes.activatedAgyPath, "/managed/bin/agy");
  assert.equal(bundledRes.backgroundPrewarmNeeded, false);
  assert.equal(calls.length, 2);

  const standardRes = await prepareDesktopAgyRuntime({
    env: {},
    opl: oplBundled,
    executable: () => false
  });
  assert.equal(standardRes.activationStatus, "deferred_background_or_l2");
  assert.equal(standardRes.backgroundPrewarmNeeded, true);
});
