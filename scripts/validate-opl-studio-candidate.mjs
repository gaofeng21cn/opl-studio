#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createClientRuntimePolicy } from "./client-runtime-policy.mjs";
import { listDshSourcePackages } from "../packages/host-kit/src/dsh-source-packages.mjs";
import { listWorkspaceSharedPackages } from "./dsh-plugin-changes.mjs";
import { readDshBinding } from "./dsh-upstream.mjs";
import { resolveAppRepoRoot } from "./resolve-app-repo-root.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function readJson(relativePath) {
  const absolutePath = path.resolve(root, relativePath);
  return JSON.parse(fs.readFileSync(absolutePath, "utf8"));
}

function exists(relativePath) {
  return fs.existsSync(path.join(root, relativePath));
}

function assertFile(relativePath, label = relativePath) {
  assert(exists(relativePath), `missing ${label}: ${relativePath}`);
}

function assertExactSha(value, label) {
  assert(typeof value === "string" && /^[0-9a-f]{40}$/.test(value), `${label} must be an exact lowercase Git SHA`);
}

function run(command, args, label) {
  const result = spawnSync(command, args, { cwd: root, encoding: "utf8" });
  assert(result.status === 0, `${label} failed\n${result.stdout ?? ""}\n${result.stderr ?? ""}`);
  return result.stdout;
}

function validatePackageEntry({ directory, relativeDirectory, manifest }) {
  const entrypoints = new Set();
  for (const value of [manifest.main, manifest.module, manifest.types]) {
    if (typeof value === "string") entrypoints.add(value);
  }
  for (const value of Object.values(manifest.exports ?? {})) {
    if (typeof value === "string") entrypoints.add(value);
    else if (value && typeof value === "object") {
      for (const nested of Object.values(value)) if (typeof nested === "string") entrypoints.add(nested);
    }
  }
  for (const entry of entrypoints) {
    const relativeEntry = entry.replace(/^\.\//, "");
    if (relativeEntry.startsWith("lib/") || relativeEntry.startsWith("dist/")) continue;
    if (!entry.includes("*")) {
      assert(fs.existsSync(path.join(directory, entry)), `package entrypoint is missing: ${relativeDirectory}/${entry}`);
    }
  }
}

function validateStudioPackages({ packageJson, profile }, plugins) {
  for (const command of profile.verification_commands) {
    const script = command.match(/^package\.json:scripts\.(.+)$/)?.[1];
    if (script) assert(packageJson.scripts?.[script], `missing package script: ${script}`);
  }
  for (const [name, target] of Object.entries({
    ...packageJson.dependencies,
    ...packageJson.devDependencies,
    ...packageJson.optionalDependencies
  })) {
    if (/^file:(plugins|packages)\//.test(target)) {
      const manifest = readJson(path.join(target.slice("file:".length), "package.json"));
      assert(manifest.name === name, `workspace manifest name does not match ${name}`);
    }
  }

  for (const plugin of plugins) {
    assertFile(path.join(plugin.relativeDirectory, "src/index.mjs"), "DSH Host build entrypoint");
    if (plugin.manifest.dsh?.client) {
      const clientSource = ["src/client/plugin.tsx", "src/client.js"]
        .some((file) => exists(path.join(plugin.relativeDirectory, file)));
      const vendorClientSource = plugin.id === "opl-superagent-engine"
        && exists("vendor/dsh-superagent/src/client/index.tsx");
      const clientExport = plugin.manifest.exports?.["./client"];
      const clientBuild = typeof clientExport === "string"
        && fs.existsSync(path.join(plugin.directory, clientExport));
      assert(clientSource || vendorClientSource || clientBuild,
        `DSH client build entrypoint is missing: ${plugin.relativeDirectory}`);
    }
  }
  for (const entry of [...plugins, ...listWorkspaceSharedPackages(root)]) {
    validatePackageEntry(entry);
  }

  const dependencyNames = Object.keys({
    ...packageJson.dependencies,
    ...packageJson.optionalDependencies
  });
  assert(!dependencyNames.some((name) => /aioncore|aionui|tauri/i.test(name)), "Studio must not add AionUI, AionCore, or Tauri runtime dependencies");
}

function validateCandidateEvidence(appRoot) {
  const evidence = readJson("src/candidateContractEvidence.json");
  assert(evidence.owner === "one-person-lab-app" && evidence.shell === "opl-studio", "candidate evidence owner or shell is invalid");

  const appAdapter = JSON.parse(fs.readFileSync(path.join(appRoot, "contracts", "app-shell-adapter.json"), "utf8"));
  const carrierContract = appAdapter.carrier_evidence_contract;
  assert(carrierContract?.schema === "opl_studio_carrier_evidence.v1", "App carrier evidence contract is missing");
  assert(JSON.stringify(carrierContract.required_entries) === JSON.stringify(["electron_desktop", "standalone_headless_webui", "docker_webui"]), "App carrier evidence entries changed");
  assertFile(carrierContract.shared_host_core, "carrier Host core");
  for (const carrier of Object.values(carrierContract.entries)) {
    for (const ref of carrier.source_refs ?? []) {
      assertFile(ref, "carrier source");
    }
    for (const command of carrier.qualification_commands ?? []) {
      assert(typeof command === "string" && command.length > 0, "carrier qualification command is empty");
    }
  }

  const cohort = evidence.candidate_runtime_qualification?.external_cohort;
  for (const name of ["app_commit", "app_tree", "framework_commit", "framework_tree"]) {
    assertExactSha(cohort?.[name], `external cohort ${name}`);
  }

  const requiredSurfaces = ["project_progress", "files_results", "agents_capabilities", "runtime_contributions", "artifact_preview_tabs", "export_action"];
  for (const key of requiredSurfaces) {
    const surface = evidence.non_live_delivery_surface?.[key];
    assert(surface && typeof surface.capability === "string" && typeof surface.status_field === "string", `non-live delivery surface is incomplete: ${key}`);
    assert(Array.isArray(surface.renderer_testids) && surface.renderer_testids.length > 0, `non-live renderer test IDs are missing: ${key}`);
    assert(Array.isArray(surface.layout_markers) && surface.layout_markers.length > 0, `non-live layout markers are missing: ${key}`);
  }

  const appSchema = path.join(appRoot, "contracts", "opl-app-contributions.schema.json");
  assert(fs.existsSync(appSchema), "App contribution schema is missing");
  const appContributionSchema = JSON.parse(fs.readFileSync(appSchema, "utf8"));
  assert(appContributionSchema.$schema?.includes("json-schema.org/draft/2020-12"), "App contribution schema must declare JSON Schema 2020-12");
  assert(typeof appContributionSchema.properties?.schema_version?.const === "string", "App contribution schema version is invalid");
  return carrierContract;
}

function validateDshBoundary(dshBinding) {
  assertFile("packages/dsh-adapters/deepseekHarnessSourceManifest.json");
  assert(dshBinding.fileCount === dshBinding.manifest.files.length, "DSH manifest file inventory is inconsistent");
  assert(dshBinding.packageRoots.length > 0, "DSH manifest package roots are empty");
  assert(dshBinding.manifest.snapshot?.local_root === "vendor/deepseek-harness", "DSH vendor root is not canonical");
  assert(dshBinding.manifest.application_host?.excluded_upstream_profiles?.includes("dsh-base"), "DSH manifest must exclude dsh-base");
  assertFile("vendor/deepseek-harness/LICENSE");
  run(process.execPath, ["scripts/deepseek-harness-gui-vendor.mjs", "check"], "DSH vendor integrity check");
}

function validateOciBoundary(contract) {
  const docker = contract.entries.docker_webui;
  assert(docker.package_artifact_kind === "local_oci_smoke_receipt", "Docker carrier must remain a local OCI smoke receipt");
  for (const command of docker.qualification_commands) assert(command.includes("oci") || command.includes("docker"), `Docker carrier command is not an OCI boundary check: ${command}`);
  for (const file of ["Dockerfile", "docker-compose.distribution.yaml", "scripts/oci/manage.mjs", "scripts/oci/build-plan.mjs", "tests/headless/docker-smoke.mjs"]) {
    assertFile(file, `OCI boundary file ${file}`);
  }
}

function main() {
  const appRoot = resolveAppRepoRoot(root);
  const dshBinding = readDshBinding({ repositoryRoot: root });
  const plugins = listDshSourcePackages(root);
  validateStudioPackages(dshBinding, plugins);
  const carrierContract = validateCandidateEvidence(appRoot);
  createClientRuntimePolicy(appRoot);
  run("bun", ["run", "scripts/model-policy-regression.ts"], "dynamic model policy regression");
  validateDshBoundary(dshBinding);
  validateOciBoundary(carrierContract);
  console.log(JSON.stringify({
    status: "opl_studio_candidate_valid",
    shell: "opl-studio",
    plugin_packages: plugins.length,
    vendor_files: dshBinding.fileCount,
    candidate_only: true,
    release_authority: false
  }, null, 2));
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
