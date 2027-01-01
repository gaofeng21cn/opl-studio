import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import YAML from "yaml";

const workflowUrl = new URL("../../.github/workflows/non-release-validation.yml", import.meta.url);
const packageUrl = new URL("../../package.json", import.meta.url);
const appRepository = "${{ vars.OPL_FAMILY_OWNER || github.repository_owner }}/one-person-lab-app";

test("default validation is source-only and does not build a release carrier", async () => {
  const workflow = YAML.parse(await readFile(workflowUrl, "utf8"));
  assert.deepEqual(workflow.on.push.branches, ["main"]);
  assert.ok(Object.hasOwn(workflow.on, "pull_request"));
  assert.ok(Object.hasOwn(workflow.on, "workflow_dispatch"));
  assert.deepEqual(Object.keys(workflow.jobs), ["source-validation"]);
  const job = workflow.jobs["source-validation"];
  assert.equal(job["runs-on"], "ubuntu-24.04-arm");
  const pnpmSetupIndex = job.steps.findIndex((step) => step.uses?.startsWith("pnpm/action-setup@"));
  const validationIndex = job.steps.findIndex((step) => step.run === "npm run test:source");
  assert.ok(pnpmSetupIndex >= 0 && pnpmSetupIndex < validationIndex);
  assert.match(job.steps[pnpmSetupIndex].with.version, /^\d+\.\d+\.\d+$/);
  assert.match(JSON.stringify(job), /npm run test:source/);
  const appCheckouts = job.steps.filter(step => step.with?.repository === appRepository);
  assert.equal(appCheckouts.length, 1);
  assert.equal(appCheckouts[0].with.path, "app-product");
  assert.equal(job.env.OPL_APP_REPO_ROOT, "${{ github.workspace }}/" + appCheckouts[0].with.path);
  assert.doesNotMatch(JSON.stringify(job), /electron-builder|smoke:desktop-live|smoke:docker|headless:install|dist:mac/i);

  const packageJson = JSON.parse(await readFile(packageUrl, "utf8"));
  assert.doesNotMatch(packageJson.scripts["test:source"], /validate:state-model|\bopl\s+app\s+state\b/);
});
