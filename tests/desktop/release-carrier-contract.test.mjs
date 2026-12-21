import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { materializeFrameworkBootstrap } from "../../scripts/desktop/materialize-framework-bootstrap.mjs";
import { resolveAppRepoRoot } from "../../scripts/resolve-app-repo-root.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("Full build delegates the Studio version and CLI arguments to the App builder", async () => {
  const appRoot = await mkdtemp(path.join(os.tmpdir(), "opl-studio-full-delegation-"));
  try {
    await mkdir(path.join(appRoot, "scripts"));
    await writeFile(path.join(appRoot, "scripts/build-full-first-install-package.ts"), `
      console.log(JSON.stringify({
        args: process.argv.slice(2),
        version: process.env.OPL_RELEASE_VERSION,
        updaterVersion: process.env.OPL_UPDATER_VERSION,
        carrier: process.env.OPL_FULL_CARRIER_ID,
        guiRoot: process.env.OPL_FULL_GUI_ROOT
      }));
    `);
    const manifestPath = path.join(appRoot, "release-dependency-manifest.json");
    await writeFile(manifestPath, JSON.stringify({
      schema: "opl_app_release_qualification_input_manifest.v1",
      runtime_payloads: {
        codex_cli: {
          version: "0.1.0",
          npm_integrity: "sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
          tarball_sha256: "a".repeat(64)
        }
      }
    }));
    const result = spawnSync(process.execPath, [
      path.join(root, "scripts/desktop/build-full.mjs"), "--out-dir", path.join(appRoot, "full"), "--skip-gui-build",
    ], {
      encoding: "utf8",
      env: { ...process.env, OPL_APP_REPO_ROOT: appRoot, OPL_RELEASE_VERSION: "26.5.1", OPL_UPDATER_VERSION: "26.5.1", OPL_RELEASE_DEPENDENCY_MANIFEST: manifestPath },
    });
    assert.equal(result.status, 0, result.stderr);
    const receipt = JSON.parse(result.stdout.split("\n")[0]);
    const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
    assert.deepEqual(receipt, {
      args: ["--out-dir", path.join(appRoot, "full"), "--skip-gui-build"],
      version: pkg.version,
      updaterVersion: pkg.version,
      carrier: "opl-studio",
      guiRoot: root,
    });
  } finally {
    await rm(appRoot, { recursive: true, force: true });
  }
});

test("Studio declares one branded preview carrier for the App-owned desktop release kernel", async () => {
  const carrier = JSON.parse(await readFile(path.join(root, "contracts/desktop-release-carrier.json"), "utf8"));
  const full = JSON.parse(await readFile(path.join(root, "contracts/full-payload-carrier.json"), "utf8"));
  const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  const builder = parseYaml(await readFile(path.join(root, "electron-builder.yml"), "utf8"));

  assert.deepEqual(
    {
      schema: carrier.schema,
      owner_repo: carrier.owner_repo,
      carrier_id: carrier.carrier_id,
      product_name: carrier.product_name,
      bundle_id: carrier.bundle_id,
      release_role: carrier.release_role,
      release_repository: carrier.release_repository,
      package_manager: carrier.package_manager,
      artifact_name_template: carrier.artifact_name_template,
      entitlements: carrier.entitlements
    },
    {
      schema: "opl_app_desktop_release_carrier.v1",
      owner_repo: "gaofeng21cn/opl-studio",
      carrier_id: "opl-studio",
      product_name: "One Person Lab Preview",
      bundle_id: "cn.onepersonlab.opl.studio.preview",
      release_role: "candidate_preview",
      release_repository: "gaofeng21cn/opl-studio",
      package_manager: "npm",
      artifact_name_template: "one-person-lab-preview-${version}-${os}-${arch}.${ext}",
      entitlements: null
    }
  );
  assert.equal(pkg.dependencies["electron-updater"], "6.8.11");
  assert.equal(pkg.devDependencies.electron, "45.7.0");
  assert.equal(pkg.devDependencies["electron-builder"], "26.18.0");
  assert.equal(builder.appId, carrier.bundle_id);
  assert.equal(builder.productName, carrier.product_name);
  assert.deepEqual(builder.mac.target, ["dmg", "zip"]);
  assert.equal(builder.mac.hardenedRuntime, true);
  assert.equal(builder.artifactName, carrier.artifact_name_template);
  assert.equal(builder.dmg.format, "ULFO");
  assert.deepEqual(builder.extraResources.find((entry) => entry.to === "opl-framework-bootstrap"), {
    from: "resources/opl-framework-bootstrap",
    to: "opl-framework-bootstrap",
    filter: ["opl-install.sh", "manifest.json"]
  });
  assert.equal(`${builder.publish.owner}/${builder.publish.repo}`, carrier.release_repository);
  assert.equal(
    carrier.commands.qualify_public_release,
    "node scripts/desktop/macos-distribution.mjs --require-release-trust --require-public-feed"
  );
  assert.equal(carrier.full_payload_contract, "contracts/full-payload-carrier.json");
  assert.equal(carrier.full_package_kind, full.full_package_kind);
  assert.equal(carrier.full_artifact_name_template, full.full_artifact_template);
  assert.equal(full.runtime_boundary.codex_runtime_owner, "opl-codex-native");
  assert.equal(full.runtime_boundary.framework_managed_codex_payload_in_app_bundle_allowed, false);
  assert.equal(full.full_append_policy.same_tag, true);
  assert.equal(full.full_append_policy.standard_assets_immutable, true);
});

test("Standard Framework bootstrap installer is materialized from App SSOT and not duplicated in Studio Git", async () => {
  const tracked = spawnSync("git", [
    "ls-files",
    "--error-unmatch",
    "resources/opl-framework-bootstrap/opl-install.sh"
  ], { cwd: root, encoding: "utf8" });
  assert.notEqual(
    tracked.status,
    0,
    "resources/opl-framework-bootstrap/opl-install.sh must not be duplicated in opl-studio Git"
  );

  const appRoot = resolveAppRepoRoot(root);
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "opl-studio-bootstrap-materialize-"));
  const openTempRoot = await mkdtemp(path.join(os.tmpdir(), "opl-studio-bootstrap-open-"));
  try {
    const frameworkRef = "a".repeat(40);
    const manifest = materializeFrameworkBootstrap({
      studioRoot: root,
      targetRoot: tempRoot,
      appRoot,
      frameworkRef
    });
    assert.equal(manifest.schema, "opl_studio_standard_framework_bootstrap.v1");
    assert.equal(manifest.framework_ref, frameworkRef);
    assert.equal(manifest.installer_path, "resources/opl-framework-bootstrap/opl-install.sh");
    const materializedInstaller = await readFile(
      path.join(tempRoot, "resources", "opl-framework-bootstrap", "opl-install.sh"),
      "utf8"
    );
    assert.match(materializedInstaller, new RegExp(`OPL_FRAMEWORK_SOURCE_REF=.*${frameworkRef}`));

    const openManifest = materializeFrameworkBootstrap({
      studioRoot: root,
      targetRoot: openTempRoot,
      appRoot,
      frameworkRef: "main"
    });
    assert.equal(openManifest.schema, "opl_studio_standard_framework_bootstrap.v1");
    assert.equal(openManifest.composition_mode, "open");
    assert.equal(openManifest.framework_ref, "main");
    const openInstaller = await readFile(
      path.join(openTempRoot, "resources", "opl-framework-bootstrap", "opl-install.sh"),
      "utf8"
    );
    assert.match(openInstaller, /OPL_INSTALL_BRANCH=\$\{OPL_INSTALL_BRANCH:-main\}/);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
    await rm(openTempRoot, { recursive: true, force: true });
  }
});
