import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { resolveAppRepoRoot } from "../../scripts/resolve-app-repo-root.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const candidateValidator = "scripts/validate-opl-studio-candidate.mjs";
const superagentClient = "vendor/dsh-superagent/src/client/index.tsx";

test("candidate validation accepts clean archives with the Superagent vendor client source", (t) => {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "opl-studio-candidate-archive-"));
  t.after(() => fs.rmSync(temporaryRoot, { recursive: true, force: true }));

  const archivePath = path.join(temporaryRoot, "studio.tar");
  execFileSync("git", ["archive", "--format=tar", "--output", archivePath, "HEAD"], { cwd: root });
  execFileSync("tar", ["-xf", archivePath, "-C", temporaryRoot]);

  // Exercise validator edits before commit while keeping plugin inputs source-only.
  fs.copyFileSync(path.join(root, candidateValidator), path.join(temporaryRoot, candidateValidator));
  fs.symlinkSync(path.join(root, "node_modules"), path.join(temporaryRoot, "node_modules"), "junction");
  assert.deepEqual(fs.globSync("plugins/*/*/lib", { cwd: temporaryRoot }), []);

  const validate = () => spawnSync(process.execPath, [candidateValidator], {
    cwd: temporaryRoot,
    env: { ...process.env, OPL_APP_REPO_ROOT: resolveAppRepoRoot(root) },
    encoding: "utf8"
  });
  const accepted = validate();
  assert.equal(accepted.status, 0, `${accepted.stdout}\n${accepted.stderr}`);
  assert.equal(JSON.parse(accepted.stdout).status, "opl_studio_candidate_valid");

  fs.rmSync(path.join(temporaryRoot, superagentClient));
  const rejected = validate();
  assert.equal(rejected.status, 1, `${rejected.stdout}\n${rejected.stderr}`);
  assert.match(rejected.stderr, /DSH client build entrypoint is missing: plugins\/extensions\/opl-superagent-engine/);
});
