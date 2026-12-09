import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { compareSemverStrings, reconcileOplBaseSlot } from "../../scripts/headless/reconcile-opl-base-slot.mjs";
import { runHeadlessHealthzSmoke } from "../../scripts/headless/smoke-healthz.mjs";

async function writeFakeFramework(dir, version, marker = version) {
  await fs.mkdir(path.join(dir, "bin"), { recursive: true });
  await fs.writeFile(
    path.join(dir, "package.json"),
    `${JSON.stringify({ name: "opl-framework", version }, null, 2)}\n`,
    "utf8"
  );
  await fs.writeFile(
    path.join(dir, "bin", "opl"),
    `#!/usr/bin/env node\nconsole.log(${JSON.stringify(marker)});\n`,
    { mode: 0o755 }
  );
}

test("compareSemverStrings orders stable and multi-digit prerelease versions numerically", () => {
  assert.equal(compareSemverStrings("0.5.0", "0.4.9"), 1);
  assert.equal(compareSemverStrings("0.5.0-beta.10", "0.5.0-beta.2"), 1);
  assert.equal(compareSemverStrings("0.5.0", "0.5.0-beta.10"), 1);
  assert.equal(compareSemverStrings("0.5.0", "0.5.0"), 0);
});

test("reconcileOplBaseSlot seeds writable /data slot, preserves newer hot-updates, activates opl.pending, and prevents stale shadowing on image upgrade", async (t) => {
  const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "opl-base-slot-test-"));
  t.after(() => fs.rm(sandbox, { recursive: true, force: true }));

  const runtimeRoot = path.join(sandbox, "data", ".local", "state", "opl", "runtime");
  const seedDir = path.join(sandbox, "opt", "opl-framework", "runtime");

  // 1. First boot seeds writable slot from /opt/opl-framework/runtime (v0.5.0)
  await writeFakeFramework(seedDir, "0.5.0", "seed-0.5.0");
  const first = reconcileOplBaseSlot({ runtimeRoot, seedDir });
  assert.equal(first.status, "ready");
  assert.equal(first.action, "seeded_from_image");
  assert.equal(first.activeVersion, "0.5.0");
  assert.equal(first.oplBin, path.join(runtimeRoot, "current", "bin", "opl"));

  // 2. Subsequent boot with identical versions leaves slot unchanged
  const second = reconcileOplBaseSlot({ runtimeRoot, seedDir });
  assert.equal(second.status, "ready");
  assert.equal(second.action, "unchanged");
  assert.equal(second.activeVersion, "0.5.0");

  // 3. Staged opl.pending (v0.5.1) activates atomically on cold boot / self-restart
  const pendingDir = path.join(runtimeRoot, "current", "opl.pending");
  const pendingMeta = path.join(runtimeRoot, "current", "opl.pending.json");
  await writeFakeFramework(pendingDir, "0.5.1", "hot-0.5.1");
  await fs.writeFile(pendingMeta, JSON.stringify({ surface_kind: "opl_framework_pending_generation.v1" }), "utf8");

  const third = reconcileOplBaseSlot({ runtimeRoot, seedDir });
  assert.equal(third.status, "ready");
  assert.equal(third.action, "activated_pending");
  assert.equal(third.activeVersion, "0.5.1");
  await assert.rejects(() => fs.stat(pendingDir), { code: "ENOENT" });
  await assert.rejects(() => fs.stat(pendingMeta), { code: "ENOENT" });

  // 4. Restart against older seed image (0.5.0) preserves hot-updated slot (0.5.1)
  const fourth = reconcileOplBaseSlot({ runtimeRoot, seedDir });
  assert.equal(fourth.status, "ready");
  assert.equal(fourth.action, "unchanged");
  assert.equal(fourth.activeVersion, "0.5.1");

  // 5. Image/rootfs upgrade to newer Base (0.6.0) supersedes older /data slot (0.5.1) — zero stale shadowing
  await writeFakeFramework(seedDir, "0.6.0", "seed-0.6.0");
  const fifth = reconcileOplBaseSlot({ runtimeRoot, seedDir });
  assert.equal(fifth.status, "ready");
  assert.equal(fifth.action, "seeded_from_image");
  assert.equal(fifth.activeVersion, "0.6.0");
  const activePkg = JSON.parse(await fs.readFile(path.join(runtimeRoot, "current", "opl", "package.json"), "utf8"));
  assert.equal(activePkg.version, "0.6.0");
});

test("android and docker entrypoints wire reconcile-opl-base-slot and OPL_FRAMEWORK_UPDATE_TARGET_ROOT", async () => {
  const [androidSh, dockerSh] = await Promise.all([
    fs.readFile(new URL("../../scripts/headless/android-runtime-entrypoint.sh", import.meta.url), "utf8"),
    fs.readFile(new URL("../../scripts/headless/docker-entrypoint.sh", import.meta.url), "utf8")
  ]);
  for (const script of [androidSh, dockerSh]) {
    assert.match(script, /reconcile-opl-base-slot\.mjs/);
    assert.match(script, /OPL_FRAMEWORK_UPDATE_TARGET_ROOT="\$\{OPL_RUNTIME_ROOT\}\/current\/opl"/);
    assert.match(script, /XDG_CONFIG_HOME=/);
    assert.match(script, /DSH_HOME=/);
  }
});

test("runHeadlessHealthzSmoke boots shared WebUI host, verifies HTTP 200 /healthz, and exits cleanly", async () => {
  const outcome = await runHeadlessHealthzSmoke();
  assert.equal(outcome.schema, "opl_headless_healthz_smoke.v1");
  assert.equal(outcome.status, "passed");
  assert.ok(Number.isInteger(outcome.port) && outcome.port > 0);
  assert.equal(outcome.healthz.status, "ok");
});
