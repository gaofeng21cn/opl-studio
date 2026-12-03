import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readStudioRuntimeProfile } from "./client-runtime-policy.mjs";

const studioRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function git(repo, ...args) {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
}

function canonicalCheckout(repo) {
  const line = git(repo, "worktree", "list", "--porcelain")
    .split("\n")
    .find((entry) => entry.startsWith("worktree "));
  assert.ok(line, `cannot resolve canonical checkout for ${repo}`);
  return line.slice("worktree ".length);
}

function parseArguments(argv) {
  const outputIndex = argv.indexOf("--out");
  if (outputIndex === -1) return { output: null };
  assert.ok(argv[outputIndex + 1], "--out requires a path");
  return { output: path.resolve(studioRoot, argv[outputIndex + 1]) };
}

function readBlob(repo, ref, file) {
  return execFileSync("git", ["-C", repo, "show", `${ref}:${file}`], { encoding: "utf8" });
}

function refEvidence(repo, ref = "HEAD") {
  return { commit: git(repo, "rev-parse", ref), tree: git(repo, "rev-parse", `${ref}^{tree}`), source: ref };
}

function writeBlobTree(root, file, contents) {
  const target = path.join(root, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, contents);
}

function hasBlob(repo, ref, file) {
  return spawnSync("git", ["-C", repo, "cat-file", "-e", `${ref}:${file}`], { stdio: "ignore" }).status === 0;
}

function fallbackHostProjection() {
  const rows = [
    { packageId: "a-package", contributionId: "settings", slot: "settings.section", sortOrder: 10, confirmationRequired: true },
    { packageId: "b-package", contributionId: "composer", slot: "composer.palette", sortOrder: 10, confirmationRequired: false },
    { packageId: "z-package", contributionId: "runtime", slot: "runtime.detail", sortOrder: 20, confirmationRequired: false }
  ];
  return {
    surface_kind: "opl_app_ui_contributions_projection.v1",
    contribution_count: rows.length,
    entries: rows.map(({ packageId, contributionId, slot, sortOrder, confirmationRequired }) => ({
      contribution_key: `${packageId}:${contributionId}`,
      contribution_id: contributionId,
      package_id: packageId,
      slot,
      contribution_kind: "view",
      trust_tier: "declarative",
      scope: "root",
      sort_order: sortOrder,
      view: {
        view_id: `${contributionId}.view`,
        view_type: "activity_log",
        title_i18n: { "en-US": contributionId },
        data_ref: `${contributionId}.v1#current`
      },
      commands: [{
        command_id: `${contributionId}.refresh`,
        label_i18n: { "en-US": "Refresh" },
        action_ref: `${contributionId}.v1#refresh`,
        confirmation_required: confirmationRequired
      }],
      badges: []
    }))
  };
}

async function importFresh(file) {
  return import(`${pathToFileURL(file).href}?qualification=${Date.now()}-${Math.random()}`);
}

function packageStatus({ contributionId, slot, sortOrder, installed = true, exposureStatus = "visible" }) {
  const viewId = `${contributionId}.view`;
  const commandId = `${contributionId}.refresh`;
  return {
    presence: { installed },
    capability_exposure: { status: exposureStatus },
    app_contributions: {
      schema_version: "opl-app-contributions.v1",
      navigation: [],
      views: [{
        view_id: viewId,
        view_type: "activity_log",
        title_i18n: { "en-US": ` ${contributionId} ` },
        data_ref: `${contributionId}.v1#current`,
        command_ids: [commandId],
        badge_ids: []
      }],
      commands: [{
        command_id: commandId,
        label_i18n: { "en-US": " Refresh " },
        action_ref: `${contributionId}.v1#refresh`,
        confirmation_required: contributionId === "settings"
      }],
      badges: [],
      ui: [{
        contribution_id: contributionId,
        slot,
        contribution_kind: "view",
        trust_tier: "declarative",
        scope: "root",
        sort_order: sortOrder,
        view_id: viewId
      }]
    }
  };
}

const { output } = parseArguments(process.argv.slice(2));
const workspaceRoot = path.dirname(canonicalCheckout(studioRoot));
const frameworkRepo = process.env.OPL_FRAMEWORK_REPO ?? path.join(workspaceRoot, "one-person-lab");
const pinnedCohort = process.argv.includes("--pinned-cohort");
const candidateEvidence = pinnedCohort && JSON.parse(
  fs.readFileSync(path.join(studioRoot, "src/candidateContractEvidence.json"), "utf8")
);
const frameworkRef = pinnedCohort
  ? candidateEvidence.candidate_runtime_qualification?.external_cohort?.framework_commit
  : "HEAD";
if (pinnedCohort) assert.ok(frameworkRef, "The release cohort requires a Framework ref");
const framework = fs.existsSync(frameworkRepo) ? refEvidence(frameworkRepo, frameworkRef) : null;
if (pinnedCohort) assert.ok(framework, "The release cohort requires a Framework checkout");
const cohort = {
  framework,
  studio_candidate: {
    ...refEvidence(studioRoot),
    dirty: git(studioRoot, "status", "--porcelain", "--untracked-files=no").length > 0
  }
};

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "opl-client-conformance-"));
try {
  const frameworkFiles = [
    "src/read-models/operator/app-state-ui-contributions.ts",
    "src/kernel/contract-validation.ts",
    "src/kernel/json-record.ts"
  ];
  const daemonProducer = "packages/daemon/src/state/ui-projection.ts";
  const packages = [
    { packageId: "z-package", contributionId: "runtime", slot: "runtime.detail", sortOrder: 20 },
    { packageId: "a-package", contributionId: "settings", slot: "settings.section", sortOrder: 10 },
    { packageId: "b-package", contributionId: "composer", slot: "composer.palette", sortOrder: 10 },
    { packageId: "disabled-package", contributionId: "disabled", slot: "runtime.detail", sortOrder: 0, exposureStatus: "disabled" }
  ];
  let hostProjection;
  let producer;
  if (framework && hasBlob(frameworkRepo, framework.commit, daemonProducer)) {
    writeBlobTree(temporary, daemonProducer, readBlob(frameworkRepo, framework.commit, daemonProducer));
    const { projectUiContributions } = await importFresh(path.join(temporary, daemonProducer));
    hostProjection = projectUiContributions(packages.map(({ packageId, contributionId, slot, sortOrder, exposureStatus }) => ({
      package_id: packageId,
      enabled: exposureStatus !== "disabled",
      manifest: { ui: { declarative: { views: [{
        id: contributionId, slot, sort_order: sortOrder, view_type: "activity_log",
        title: { "en-US": contributionId }, data_ref: `${contributionId}.v1#current`,
        actions: [{ id: `${contributionId}.refresh`, action_ref: `${contributionId}.v1#refresh`, confirm: contributionId === "settings" }]
      }] } } }
    })));
    producer = `${daemonProducer}#projectUiContributions`;
  } else if (framework && frameworkFiles.every(file => hasBlob(frameworkRepo, framework.commit, file))) {
    for (const file of frameworkFiles) writeBlobTree(temporary, file, readBlob(frameworkRepo, framework.commit, file));
    const { buildAppUiContributionsProjection } = await importFresh(path.join(temporary, frameworkFiles[0]));
    hostProjection = buildAppUiContributionsProjection(Object.fromEntries(
      packages.map(({ packageId, ...status }) => [packageId, packageStatus(status)])
    ));
    producer = `${frameworkFiles[0]}#buildAppUiContributionsProjection`;
  } else {
    assert.ok(!pinnedCohort, "The release cohort has no Framework contribution producer");
    console.warn("Framework contribution producer unavailable. Checking Studio against the local wire fixture.");
    hostProjection = fallbackHostProjection();
  }
  assert.equal(hostProjection.contribution_count, 3);

  const studioProjectionModule = await importFresh(path.join(studioRoot, "plugins/core/opl-studio-client/src/client/composition/contributionProjection.ts"));
  const clientCordisModule = await importFresh(path.join(studioRoot, "plugins/core/opl-studio-client/src/client/composition/clientCordis.ts"));
  const hostState = {
    app_state: {
      ui_contributions: hostProjection,
      actions: [{ action_id: "package_contribution_execute" }]
    }
  };
  const studioProjection = studioProjectionModule.readUiContributionsProjection(hostState);

  const appProfile = readStudioRuntimeProfile();
  const appComposition = appProfile.delivery_topology.minimum_complete_product.composition_model;
  const appCompatibility = appProfile.client_renderer_compatibility;

  const composition = await clientCordisModule.createOplStudioClientCordisComposition(appProfile);
  assert.deepEqual(composition.contributions.policy, {
    abi: appCompatibility.contribution_abi,
    projectionSchema: appCompatibility.host_projection_schema,
    slots: appCompatibility.typed_slots,
    stateRpc: appCompatibility.typed_state_rpc,
    actionRpc: appCompatibility.typed_action_rpc,
    event: appCompatibility.typed_client_event,
    stateSemanticsContract: appCompatibility.state_semantics_contract,
    brandCapabilityProjectionPolicy: appCompatibility.brand_capability_projection_policy
  }, "Studio Client renderer compatibility differs from the shared ABI");
  if (pinnedCohort && process.env.OPL_APP_REPO) {
    const appRepo = process.env.OPL_APP_REPO;
    cohort.app = refEvidence(appRepo);
    const releaseProfile = JSON.parse(readBlob(appRepo, cohort.app.commit, "contracts/app-product-profile.json"));
    assert.deepEqual(composition.contributions.policy, clientCordisModule.readOplClientCompositionPolicy(releaseProfile));
  }
  const updates = [];
  const unsubscribe = composition.contributions.subscribe((projection) => updates.push(projection));
  composition.contributions.updateHostState(hostState);
  composition.contributions.updateHostState(hostState);
  assert.equal(updates.length, 1, "Client Cordis must emit one typed event for one projection change");
  for (const slot of appComposition.package_contribution_slots) {
    assert.deepEqual(
      composition.contributions.readSlot(slot),
      studioProjection.entries.filter((entry) => entry.slot === slot)
    );
  }

  const actionContract = {
    action_id: "package_contribution_execute",
    required_payload_fields: ["package_id", "ref", "input", "confirmed"]
  };
  const settingsEntry = studioProjection.entries.find((entry) => entry.contributionId === "settings");
  assert.ok(settingsEntry?.commands[0], "Framework fixture did not project the settings command");
  const actionInput = { enabled: false };
  const actionRequest = studioProjectionModule.createOplContributionActionRequest(
    settingsEntry,
    settingsEntry.commands[0],
    true,
    actionInput
  );
  assert.equal(actionRequest.actionId, actionContract.action_id);
  assert.deepEqual(Object.keys(actionRequest.payload), actionContract.required_payload_fields);
  assert.equal(actionRequest.dryRun, false);
  assert.equal(actionRequest.payload.confirmed, true);
  assert.deepEqual(actionRequest.payload.input, actionInput);

  unsubscribe();
  await composition.dispose();

  const receipt = {
    schema: "opl_studio_client_conformance_qualification.v1",
    status: producer ? "candidate_runtime_qualified" : "studio_fixture_conformance_passed",
    generated_at: new Date().toISOString(),
    cohort,
    host_to_client: {
      framework_producer: producer ?? null,
      projection_schema: hostProjection.surface_kind,
      contribution_count: hostProjection.contribution_count,
      ...(cohort.app ? { studio_app_compatibility_equal: true } : {}),
      client_cordis_event_count: updates.length,
      slots: appComposition.package_contribution_slots
    },
    action_semantics: {
      action_id: actionRequest.actionId,
      payload_fields: Object.keys(actionRequest.payload),
      confirmation_boolean_preserved: true,
      dry_run: actionRequest.dryRun
    },
    authority_boundary: {
      framework_host_only: true,
      app_product_profile_owner: true,
      client_discovery_or_install: false,
      second_registry_or_currentness: false,
      client_release_operation: false
    },
    candidate_release_admission: false
  };
  if (output) {
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, `${JSON.stringify(receipt, null, 2)}\n`);
  }
  console.log(JSON.stringify(receipt, null, 2));
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
