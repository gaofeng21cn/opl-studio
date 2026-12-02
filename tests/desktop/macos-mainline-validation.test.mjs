import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import YAML from "yaml";

const workflowUrl = new URL("../../.github/workflows/non-release-validation.yml", import.meta.url);
const macosReleaseWorkflowUrl = new URL("../../.github/workflows/macos-desktop-release-qualification.yml", import.meta.url);
const additionalWorkflowUrl = new URL("../../.github/workflows/additional-carrier-qualification.yml", import.meta.url);
const packageUrl = new URL("../../package.json", import.meta.url);
const appRepository = "${{ vars.OPL_FAMILY_OWNER || github.repository_owner }}/one-person-lab-app";

test("default validation is source-only and does not build a release carrier", async () => {
  const workflow = YAML.parse(await readFile(workflowUrl, "utf8"));
  assert.deepEqual(workflow.on.push.branches, ["main"]);
  assert.ok(Object.hasOwn(workflow.on, "pull_request"));
  assert.ok(Object.hasOwn(workflow.on, "workflow_dispatch"));
  assert.deepEqual(Object.keys(workflow.jobs), ["source-validation"]);
  const job = workflow.jobs["source-validation"];
  assert.equal(job["runs-on"], "ubuntu-24.04");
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

test("macOS arm64 Desktop has an independent manual release qualification", async () => {
  const source = await readFile(macosReleaseWorkflowUrl, "utf8");
  const workflow = YAML.parse(source);
  assert.ok(workflow.on.workflow_dispatch !== undefined);
  assert.equal(workflow.on.push, undefined);
  assert.equal(workflow.on.pull_request, undefined);
  assert.deepEqual(Object.keys(workflow.jobs), ["macos-arm64-desktop"]);
  const job = workflow.jobs["macos-arm64-desktop"];
  assert.equal(job["runs-on"], "macos-15");
  assert.equal(job.env.OPL_APP_REPO_ROOT, "${{ github.workspace }}/app-product");
  assert.match(JSON.stringify(job), /candidateContractEvidence\.json/);
  assert.ok(job.steps.some(step => step.with?.repository === appRepository));
  assert.match(JSON.stringify(job), /electron-builder --mac --arm64/);
  assert.match(JSON.stringify(job), /smoke:desktop-live/);
});

test("additional carriers remain independent manual qualifications outside default CI", async () => {
  const source = await readFile(additionalWorkflowUrl, "utf8");
  const workflow = YAML.parse(source);
  assert.ok(workflow.on.workflow_dispatch !== undefined);
  assert.equal(workflow.on.schedule, undefined);
  assert.equal(workflow.on.push, undefined);
  assert.equal(workflow.on.pull_request, undefined);
  assert.deepEqual(Object.keys(workflow.jobs), [
    "desktop-distribution",
    "headless-installed-macos",
    "headless-installed-linux",
    "oci-inputs",
    "oci-distribution"
  ]);
  const oci = workflow.jobs["oci-distribution"];
  assert.equal(oci.needs, "oci-inputs");
  assert.ok(workflow.jobs[oci.needs].steps.some(step => step.uses === "./.github/actions/resolve-oci-inputs"));
  const build = oci.steps.find(step => step.id === "build");
  assert.equal(build.env.CODEX_SPEC, "${{ needs.oci-inputs.outputs.codex_npm_spec }}");
  assert.match(build.run, /--codex-spec "\$CODEX_SPEC"/);
  assert.equal(oci.steps.find(step => step.run === "npm run smoke:docker:lifecycle").env.OPL_OCI_BUILD_PLAN,
    "${{ steps.build.outputs.plan }}");
  assert.match(source, /ubuntu-24\.04-arm/);
  assert.doesNotMatch(source, /setup-qemu-action|\bQEMU\b/i);
});
