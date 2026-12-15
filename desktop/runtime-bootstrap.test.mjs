import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { bootstrapProgressStage, activateInstalledStudioRuntime, captureStableOfficialProfileIntent, ensureStudioDesktopRuntime, ensureDesktopHostNode, desktopBootstrapFailure } from "./runtime-bootstrap.mjs";

function createPayload(root, overrides = {}) {
  const resourcesPath = path.join(root, "Resources");
  const resourceRoot = path.join(resourcesPath, "opl-studio-full-runtime");
  const runtime = path.join(resourceRoot, "runtime", "current");
  fs.mkdirSync(path.join(resourceRoot, "manifest"), { recursive: true });
  fs.mkdirSync(path.join(runtime, "bin"), { recursive: true });
  fs.mkdirSync(path.join(runtime, "opl"), { recursive: true });
  fs.writeFileSync(path.join(runtime, "bin", "opl"), "#!/bin/sh\nexit 0\n");
  fs.chmodSync(path.join(runtime, "bin", "opl"), 0o755);
  fs.writeFileSync(path.join(runtime, "opl", "package.json"), JSON.stringify({ name: "opl-framework", version: overrides.frameworkVersion ?? "0.3.16" }));
  fs.mkdirSync(path.join(runtime, "node", "bin"), { recursive: true });
  fs.mkdirSync(path.join(runtime, "node", "lib", "node_modules", "npm", "bin"), { recursive: true });
  fs.writeFileSync(path.join(runtime, "node", "lib", "node_modules", "npm", "bin", "npm-cli.js"), "// npm fixture\n");
  fs.symlinkSync("../lib/node_modules/npm/bin/npm-cli.js", path.join(runtime, "node", "bin", "npm"));
  fs.writeFileSync(path.join(resourceRoot, "manifest", "full-package-manifest.json"), JSON.stringify({
    version: overrides.version ?? "0.2.0",
    carrier: {
      schema: "opl_app_full_payload_carrier_profile.v1",
      carrier_id: "opl-studio",
      runtime_resource_dir: "opl-studio-full-runtime",
      runtime_install_root_template: "~/Library/Application Support/opl-studio/runtime/current",
      codex_carrier: "opl_codex_native",
      full_runtime_codex_payload_allowed: false,
      ...overrides
    }
  }));
  return resourcesPath;
}

function createOfflineSeedPayload(root, options = {}) {
  const { frameworkVersion = "0.3.16", extraModules = {}, archiveBytes = null,
    tarPaddingBytes = 0, seedOverrides = {}, mutateArchiveAfterManifest = null, ...carrierOverrides } = options;
  const resourcesPath = path.join(root, "Resources");
  const resourceRoot = path.join(resourcesPath, "opl-studio-full-runtime");
  const staging = path.join(root, "staging-runtime");
  fs.mkdirSync(path.join(resourceRoot, "manifest"), { recursive: true });
  fs.mkdirSync(path.join(staging, "bin"), { recursive: true });
  fs.mkdirSync(path.join(staging, "opl"), { recursive: true });
  fs.writeFileSync(path.join(staging, "bin", "opl"), "#!/bin/sh\nexit 0\n");
  fs.chmodSync(path.join(staging, "bin", "opl"), 0o755);
  fs.writeFileSync(path.join(staging, "opl", "package.json"), JSON.stringify({ name: "opl-framework", version: frameworkVersion }));
  fs.mkdirSync(path.join(staging, "node", "bin"), { recursive: true });
  fs.mkdirSync(path.join(staging, "node", "lib", "node_modules", "npm", "bin"), { recursive: true });
  fs.writeFileSync(path.join(staging, "node", "lib", "node_modules", "npm", "bin", "npm-cli.js"), "// npm fixture\n");
  fs.symlinkSync("../lib/node_modules/npm/bin/npm-cli.js", path.join(staging, "node", "bin", "npm"));
  for (const [relativePath, content] of Object.entries(extraModules)) {
    const filePath = path.join(staging, relativePath);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content);
  }
  const archivePath = path.join(resourceRoot, "opl-offline-seed.tar.zst");
  let payloadBytes = archiveBytes;
  if (!payloadBytes) {
    const tar = spawnSync("tar", ["-cf", "-", "-C", staging, "."], {
      env: { ...process.env, COPYFILE_DISABLE: "1" },
      maxBuffer: 32 * 1024 * 1024
    });
    assert.equal(tar.status, 0, tar.stderr?.toString("utf8"));
    const tarBytes = tarPaddingBytes ? Buffer.concat([tar.stdout, Buffer.alloc(tarPaddingBytes)]) : tar.stdout;
    payloadBytes = zlib.zstdCompressSync(tarBytes, { params: { [zlib.constants.ZSTD_c_checksumFlag]: 1 } });
  }
  fs.rmSync(staging, { recursive: true, force: true });
  fs.writeFileSync(archivePath, payloadBytes);
  const sha256 = crypto.createHash("sha256").update(payloadBytes).digest("hex");
  const sizeBytes = fs.statSync(archivePath).size;
  fs.writeFileSync(path.join(resourceRoot, "manifest", "full-package-manifest.json"), JSON.stringify({
    version: carrierOverrides.version ?? "0.2.0",
    carrier: {
      schema: "opl_app_full_payload_carrier_profile.v1",
      carrier_id: "opl-studio",
      runtime_resource_dir: "opl-studio-full-runtime",
      runtime_install_root_template: "~/Library/Application Support/opl-studio/runtime/current",
      codex_carrier: "opl_codex_native",
      full_runtime_codex_payload_allowed: false,
      ...carrierOverrides
    },
    offline_seed: {
      schema: "opl_full_offline_seed.v1",
      format: "tar.zst",
      relative_path: "opl-offline-seed.tar.zst",
      sha256,
      size_bytes: sizeBytes,
      ...seedOverrides
    }
  }));
  if (typeof mutateArchiveAfterManifest === "function") {
    mutateArchiveAfterManifest(archivePath, resourceRoot);
  }
  return { resourcesPath, archivePath, sha256, sizeBytes };
}

function createStandardBootstrap(root, { frameworkRef = "a".repeat(40), installerBody } = {}) {
  const resourcesPath = path.join(root, "Resources");
  const resourceRoot = path.join(resourcesPath, "opl-framework-bootstrap");
  const installerPath = path.join(resourceRoot, "opl-install.sh");
  const body = installerBody ?? "#!/bin/bash\nexit 0\n";
  fs.mkdirSync(resourceRoot, { recursive: true });
  fs.writeFileSync(installerPath, body, { mode: 0o755 });
  const digest = crypto.createHash("sha256").update(body).digest("hex");
  fs.writeFileSync(path.join(resourceRoot, "manifest.json"), JSON.stringify({
    schema: "opl_studio_standard_framework_bootstrap.v1",
    framework_ref: frameworkRef,
    installer_url: `https://raw.githubusercontent.com/gaofeng21cn/one-person-lab/${frameworkRef}/install.sh`,
    archive_url: `https://github.com/gaofeng21cn/one-person-lab/archive/${frameworkRef}.tar.gz`,
    installer_path: "resources/opl-framework-bootstrap/opl-install.sh",
    installer_sha256: digest,
    installer_size_bytes: Buffer.byteLength(body),
    source: "one-person-lab-app/scripts/prepare-standard-release-payload.ts",
    active_shell_adopted: false
  }));
  return resourcesPath;
}

function createInstalledFramework(homeDir, frameworkRef) {
  const frameworkRoot = path.join(homeDir, ".opl", "one-person-lab");
  const carrier = path.join(homeDir, ".local", "bin", "opl");
  fs.mkdirSync(frameworkRoot, { recursive: true });
  fs.mkdirSync(path.dirname(carrier), { recursive: true });
  fs.writeFileSync(path.join(frameworkRoot, "package.json"), JSON.stringify({ name: "opl-framework" }));
  fs.writeFileSync(path.join(frameworkRoot, ".opl-framework-installed-source-identity.json"), JSON.stringify({
    schema: "opl_framework_installed_source_identity.v1",
    framework_sha: frameworkRef,
    install_mode: "archive",
    identity_source: "install_ref"
  }));
  fs.writeFileSync(carrier, '#!/bin/sh\nprintf \'{"help":{"command":"update activate"}}\\n\'\n', { mode: 0o755 });
}

test("packaged Standard reuses installed Framework v2 binaries declaring opl --version --json", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-studio-v2-runtime-test-"));
  const homeDir = path.join(root, "home");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const resourcesPath = createStandardBootstrap(root, {
    frameworkRef: "a".repeat(40),
    installerBody: "#!/bin/bash\nexit 91\n"
  });
  createInstalledFramework(homeDir, "b".repeat(40));
  const v2Carrier = path.join(homeDir, ".local", "bin", "opl");
  fs.writeFileSync(
    v2Carrier,
    '#!/bin/sh\nif [ "$1" = "--version" ]; then printf \'{"version":"0.3.27","api_version":"2.0","features":["pack.ensure"]}\\n\'; exit 0; fi\nexit 1\n',
    { mode: 0o755 }
  );
  const result = await ensureStudioDesktopRuntime({
    isPackaged: true,
    resourcesPath,
    homeDir,
    env: {},
    platform: "linux"
  });
  assert.equal(result?.env?.OPL_APP_OPL_BIN, v2Carrier);
});

test("packaged Standard discovers managed ~/.opl/toolchain Node on clean hosts lacking system node", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-studio-managed-toolchain-path-"));
  const homeDir = path.join(root, "home");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const resourcesPath = createStandardBootstrap(root, {
    frameworkRef: "a".repeat(40),
    installerBody: "#!/bin/bash\nexit 91\n"
  });
  createInstalledFramework(homeDir, "b".repeat(40));
  const managedBin = path.join(homeDir, ".opl", "toolchain", "node-v26.13.1-darwin-arm64", "bin");
  fs.mkdirSync(managedBin, { recursive: true });
  fs.symlinkSync(process.execPath, path.join(managedBin, "node"));
  fs.symlinkSync(process.execPath, path.join(managedBin, "opl-test-managed-node"));
  const v2Carrier = path.join(homeDir, ".local", "bin", "opl");
  fs.writeFileSync(
    v2Carrier,
    "#!/usr/bin/env opl-test-managed-node\nif (process.argv[2] === '--version') { process.stdout.write(JSON.stringify({ version: '0.7.4', api_version: '2.0', features: ['pack.ensure'] }) + '\\n'); process.exit(0); }\nprocess.exit(1);\n",
    { mode: 0o755 }
  );
  const result = await ensureStudioDesktopRuntime({
    isPackaged: true,
    resourcesPath,
    homeDir,
    env: { PATH: "/usr/bin:/bin" },
    platform: "darwin"
  });
  assert.equal(result?.version, "b".repeat(40));
  assert.ok(result?.env?.PATH.split(path.delimiter).includes(managedBin));
});

test("packaged Full runtime installs into the Studio carrier root and binds the Host environment", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-studio-runtime-test-"));
  const homeDir = path.join(root, "home");
  const resourcesPath = createPayload(root);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const result = await ensureStudioDesktopRuntime({
    isPackaged: true,
    resourcesPath,
    homeDir,
    env: { PATH: "/usr/bin", PRESERVED: "yes" },
    platform: "linux"
  });
  const installed = path.join(homeDir, "Library", "Application Support", "opl-studio", "runtime", "current");
  assert.equal(result.runtimeHome, installed);
  assert.equal(result.source, "packaged_payload");
  assert.equal(result.env.OPL_APP_OPL_BIN, path.join(installed, "bin", "opl"));
  assert.equal(result.env.OPL_FRAMEWORK_PACKAGE_ROOT, path.join(installed, "opl"));
  assert.equal(result.env.OPL_PACKAGED_SKILLS_ROOT, path.join(installed, "skills"));
  assert.equal(result.env.PRESERVED, "yes");
  assert.equal(result.env.PATH.split(path.delimiter)[0], path.join(installed, "bin"));
  assert.equal(JSON.parse(fs.readFileSync(path.join(installed, ".opl-studio-full-runtime-installed.json"))).version, "0.2.0");
  assert.equal(JSON.parse(fs.readFileSync(path.join(path.dirname(installed), "current.json"))).runtime_home, installed);
  assert.equal(fs.readlinkSync(path.join(installed, "node", "bin", "npm")), "../lib/node_modules/npm/bin/npm-cli.js");

  const restored = activateInstalledStudioRuntime({ homeDir, env: { PATH: "/bin" } });
  assert.equal(restored.source, "installed_runtime");
  assert.equal(restored.env.OPL_APP_OPL_BIN, path.join(installed, "bin", "opl"));
});

test("packaged Full runtime replaces an incompatible bootstrap during an in-place upgrade", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-studio-runtime-upgrade-test-"));
  const homeDir = path.join(root, "home");
  const oldResourcesPath = createPayload(path.join(root, "old"), { version: "0.1.0" });
  const newResourcesPath = createPayload(path.join(root, "new"), { version: "0.2.0" });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const oldRuntime = await ensureStudioDesktopRuntime({
    isPackaged: true,
    resourcesPath: oldResourcesPath,
    homeDir,
    env: { PATH: "/usr/bin" },
    platform: "linux"
  });
  const upgraded = await ensureStudioDesktopRuntime({
    isPackaged: true,
    resourcesPath: newResourcesPath,
    homeDir,
    env: { PATH: "/usr/bin" },
    platform: "linux"
  });

  assert.equal(oldRuntime.version, "0.1.0");
  assert.equal(upgraded.version, "0.2.0");
  assert.notEqual(upgraded.manifestSha256, oldRuntime.manifestSha256);
  assert.equal(JSON.parse(fs.readFileSync(path.join(upgraded.runtimeHome, ".opl-studio-full-runtime-installed.json"))).version, "0.2.0");
  assert.equal(JSON.parse(fs.readFileSync(path.join(path.dirname(upgraded.runtimeHome), "current.json"))).runtime_version, "0.2.0");
});

test("Full upgrade replaces old seed modules exactly while preserving the native owner's independent newer Package", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-full-owner-update-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const homeDir = path.join(root, "home");
  const initial = await ensureStudioDesktopRuntime({ isPackaged: true, resourcesPath: createPayload(path.join(root, "old"), { version: "0.1.0" }), homeDir, env: { PATH: "/usr/bin" }, platform: "linux" });
  fs.writeFileSync(path.join(initial.runtimeHome, "bin", "opl"), '#!/bin/sh\nprintf \'{"help":{"command":"update activate"}}\\n\'\n');
  fs.mkdirSync(path.join(initial.runtimeHome, "modules", "custom-package"), { recursive: true });
  fs.writeFileSync(path.join(initial.runtimeHome, "modules", "custom-package", "runtime"), "seed v1");
  fs.writeFileSync(path.join(initial.runtimeHome, "modules", "custom-package", "deleted-in-v2"), "old file");
  fs.mkdirSync(path.join(homeDir, ".codex", "plugins"), { recursive: true });
  fs.writeFileSync(path.join(homeDir, ".codex", "plugins", "user-choice"), "owner-selected v3");
  fs.mkdirSync(path.join(initial.runtimeHome, "opl.pending"), { recursive: true });
  fs.writeFileSync(path.join(initial.runtimeHome, "opl.pending", "package.json"), JSON.stringify({ name: "opl-framework", version: "0.3.22" }));
  fs.writeFileSync(path.join(initial.runtimeHome, "opl.pending", "readonly.txt"), "keep mode");
  fs.chmodSync(path.join(initial.runtimeHome, "opl.pending", "readonly.txt"), 0o444);
  const pendingMeta = JSON.stringify({ surface_kind: "opl_framework_pending_generation.v1", target_root: path.join(initial.runtimeHome, "opl"), pending_root: path.join(initial.runtimeHome, "opl.pending") });
  fs.writeFileSync(path.join(initial.runtimeHome, "opl.pending.json"), pendingMeta);
  const nextResources = createPayload(path.join(root, "new"), { version: "0.2.0", frameworkVersion: "0.3.20" });
  const nextModule = path.join(nextResources, "opl-studio-full-runtime", "runtime", "current", "modules", "custom-package");
  fs.mkdirSync(nextModule, { recursive: true });
  fs.writeFileSync(path.join(nextModule, "runtime"), "seed v2");
  const upgraded = await ensureStudioDesktopRuntime({ isPackaged: true, resourcesPath: nextResources, homeDir, env: { PATH: "/usr/bin" }, platform: "linux" });
  assert.equal(upgraded.source, "packaged_payload");
  assert.notEqual(upgraded.manifestSha256, initial.manifestSha256);
  assert.equal(fs.readFileSync(upgraded.env.OPL_APP_OPL_BIN, "utf8"), "#!/bin/sh\nexit 0\n");
  assert.equal(fs.readFileSync(path.join(upgraded.runtimeHome, "modules", "custom-package", "runtime"), "utf8"), "seed v2");
  assert.equal(fs.existsSync(path.join(upgraded.runtimeHome, "modules", "custom-package", "deleted-in-v2")), false);
  assert.equal(fs.readFileSync(path.join(homeDir, ".codex", "plugins", "user-choice"), "utf8"), "owner-selected v3");
  assert.equal(fs.readFileSync(path.join(upgraded.runtimeHome, "opl.pending.json"), "utf8"), pendingMeta);
  assert.equal(fs.statSync(path.join(upgraded.runtimeHome, "opl.pending", "readonly.txt")).mode & 0o777, 0o444);
  fs.writeFileSync(path.join(upgraded.runtimeHome, "modules", "custom-package", "runtime"), "later owner update");
  await ensureStudioDesktopRuntime({ isPackaged: true, resourcesPath: path.join(root, "new", "Resources"), homeDir, env: { PATH: "/usr/bin" }, platform: "linux" });
  assert.equal(fs.readFileSync(path.join(upgraded.runtimeHome, "modules", "custom-package", "runtime"), "utf8"), "later owner update");
});

test("Full upgrade discards stale or older opl.pending generations instead of carrying them into the newer runtime", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-full-stale-pending-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const homeDir = path.join(root, "home");
  const initial = await ensureStudioDesktopRuntime({
    isPackaged: true,
    resourcesPath: createPayload(path.join(root, "old"), { version: "0.1.0", frameworkVersion: "0.3.16" }),
    homeDir,
    env: { PATH: "/usr/bin" },
    platform: "linux"
  });
  fs.mkdirSync(path.join(initial.runtimeHome, "opl.pending"), { recursive: true });
  fs.writeFileSync(path.join(initial.runtimeHome, "opl.pending", "package.json"), JSON.stringify({ name: "opl-framework", version: "0.3.18" }));
  fs.writeFileSync(path.join(initial.runtimeHome, "opl.pending.json"), JSON.stringify({
    surface_kind: "opl_framework_pending_generation.v1",
    target_root: path.join(initial.runtimeHome, "opl"),
    pending_root: path.join(initial.runtimeHome, "opl.pending")
  }));
  const upgraded = await ensureStudioDesktopRuntime({
    isPackaged: true,
    resourcesPath: createPayload(path.join(root, "new"), { version: "0.2.0", frameworkVersion: "0.3.20" }),
    homeDir,
    env: { PATH: "/usr/bin" },
    platform: "linux"
  });
  assert.equal(JSON.parse(fs.readFileSync(path.join(upgraded.runtimeHome, "opl", "package.json"), "utf8")).version, "0.3.20");
  assert.equal(fs.existsSync(path.join(upgraded.runtimeHome, "opl.pending")), false);
  assert.equal(fs.existsSync(path.join(upgraded.runtimeHome, "opl.pending.json")), false);
});

test("packaged Full runtime rejects a carrier manifest that can embed a second Codex payload", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-studio-runtime-contract-test-"));
  const resourcesPath = createPayload(root, { full_runtime_codex_payload_allowed: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  await assert.rejects(
    ensureStudioDesktopRuntime({
      isPackaged: true,
      resourcesPath,
      homeDir: path.join(root, "home"),
      env: { PATH: "/usr/bin" },
      platform: "linux"
    }),
    /carrier manifest/
  );
});
test("Stable Full preserves the official runtime root while Preview keeps its own carrier", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-stable-runtime-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const homeDir = path.join(root, "home");
  const resourcesPath = createPayload(root, { runtime_install_root_template: "~/Library/Application Support/OPL/runtime/current" });
  const result = await ensureStudioDesktopRuntime({ isPackaged: true, resourcesPath, homeDir, env: {}, platform: "linux", identity: "stable" });
  assert.equal(result.runtimeHome, path.join(homeDir, "Library", "Application Support", "OPL", "runtime", "current"));
  assert.equal(activateInstalledStudioRuntime({ homeDir, identity: "preview", env: {} }), null);
  assert.equal(activateInstalledStudioRuntime({ homeDir, identity: "stable", env: {} }).version, "0.2.0");
});
test("Stable Standard can reuse Preview Full in place without copying owner data", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-preview-reuse-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const homeDir = path.join(root, "home");
  const resourcesPath = createPayload(root);
  const preview = await ensureStudioDesktopRuntime({ isPackaged: true, resourcesPath, homeDir, env: {}, platform: "linux" });
  fs.writeFileSync(preview.env.OPL_APP_OPL_BIN, '#!/bin/sh\nprintf \'{"help":{"command":"update activate"}}\\n\'\n');
  const standard = createStandardBootstrap(path.join(root, "standard"), { installerBody: "#!/bin/bash\nexit 91\n" });
  const stable = await ensureStudioDesktopRuntime({ isPackaged: true, resourcesPath: standard, homeDir, env: {}, platform: "linux", identity: "stable" });
  assert.equal(stable.runtimeHome, preview.runtimeHome);
  assert.equal(stable.env.OPL_FRAMEWORK_PACKAGE_ROOT, preview.env.OPL_FRAMEWORK_PACKAGE_ROOT);
  assert.equal(fs.existsSync(path.join(homeDir, "Library", "Application Support", "OPL", "runtime")), false);
});

test("packaged Standard reuses the exact installed Framework identity without rerunning its installer", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-studio-standard-runtime-test-"));
  const homeDir = path.join(root, "home");
  const frameworkRef = "b".repeat(40);
  const resourcesPath = createStandardBootstrap(root, {
    frameworkRef,
    installerBody: "#!/bin/bash\necho unexpected-installer-run >&2\nexit 91\n"
  });
  createInstalledFramework(homeDir, frameworkRef);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const result = await ensureStudioDesktopRuntime({
    isPackaged: true,
    resourcesPath,
    homeDir,
    env: { PATH: "/usr/bin", PRESERVED: "yes" },
    platform: "linux"
  });

  assert.equal(result.source, "packaged_standard_bootstrap");
  assert.equal(result.version, frameworkRef);
  assert.equal(result.env.OPL_APP_OPL_BIN, path.join(homeDir, ".local", "bin", "opl"));
  assert.equal(result.env.OPL_FRAMEWORK_PACKAGE_ROOT, path.join(homeDir, ".opl", "one-person-lab"));
  assert.equal(result.env.PRESERVED, "yes");
});

test("an installed Framework with an older Node patch starts and leaves maintenance advisory to the operator", async context => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-installed-node-update-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const homeDir = path.join(root, "home");
  createInstalledFramework(homeDir, "b".repeat(40));
  const identity = path.join(homeDir, ".opl", "one-person-lab", ".opl-framework-installed-source-identity.json");
  const original = fs.readFileSync(identity, "utf8");
  const custom = path.join(homeDir, ".opl", "one-person-lab", "custom.txt");
  fs.writeFileSync(custom, "preserved");
  const systemBin = path.join(root, "system");
  fs.mkdirSync(systemBin);
  const unsafe = path.join(systemBin, "node");
  const unsafeBytes = '#!/bin/sh\necho \'{"node":"26.10.0","electron":null}\'\n';
  fs.writeFileSync(unsafe, unsafeBytes, { mode: 0o755 });
  const resourcesPath = createStandardBootstrap(root, { installerBody: "#!/bin/bash\nexit 99\n" });
  const actual = await ensureDesktopHostNode({ resourcesPath, homeDir, env: { PATH: [systemBin, "/usr/bin", "/bin"].join(path.delimiter) }, platform: "linux" });
  assert.equal(actual.version, "26.10.0");
  assert.equal(actual.command, unsafe);
  assert.equal(fs.readFileSync(identity, "utf8"), original);
  assert.equal(fs.readFileSync(custom, "utf8"), "preserved");
  assert.equal(fs.readFileSync(unsafe, "utf8"), unsafeBytes);
});

test("a Full Node below the patch floor remains usable without a replacement install", async context => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-full-node-selection-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const homeDir = path.join(root, "home");
  const resourcesPath = createPayload(root);
  const payloadNode = path.join(resourcesPath, "opl-studio-full-runtime/runtime/current/node/bin/node");
  fs.mkdirSync(path.dirname(payloadNode), { recursive: true });
  fs.writeFileSync(payloadNode, '#!/bin/sh\necho \'{"node":"26.10.0","electron":null}\'\n', { mode: 0o755 });
  const runtime = await ensureStudioDesktopRuntime({ isPackaged: true, resourcesPath, homeDir, env: {}, platform: "linux" });
  const actual = await ensureDesktopHostNode({ runtime, homeDir, env: {} });
  assert.equal(actual.version, "26.10.0");
  assert.equal(actual.command, path.join(homeDir, "Library/Application Support/opl-studio/runtime/current/node/bin/node"));
});

test('failed Full copy cleans partial staging so retry does not retain another runtime tree', async context => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-full-copy-failure-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const homeDir = path.join(root, 'home');
  const resourcesPath = createPayload(root);
  const copy = fs.promises.cp;
  fs.promises.cp = async (_source, target) => {
    await fs.promises.mkdir(target, { recursive: true });
    await fs.promises.writeFile(path.join(target, 'partial'), 'incomplete');
    throw Object.assign(new Error('copy interrupted'), { code: 'ENOSPC' });
  };
  try {
    await assert.rejects(ensureStudioDesktopRuntime({ isPackaged: true, resourcesPath, homeDir, env: {}, platform: 'linux' }), { code: 'ENOSPC' });
    const runtimeRoot = path.join(homeDir, 'Library/Application Support/opl-studio/runtime');
    assert.deepEqual(fs.readdirSync(runtimeRoot), []);
  } finally { fs.promises.cp = copy; }
  const runtime = await ensureStudioDesktopRuntime({ isPackaged: true, resourcesPath, homeDir, env: {}, platform: 'linux' });
  assert.equal(runtime.source, 'packaged_payload');
});

test("packaged Standard preserves a newer managed Framework identity across App starts", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-studio-standard-update-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const homeDir = path.join(root, "home");
  const resourcesPath = createStandardBootstrap(root, {
    frameworkRef: "b".repeat(40), installerBody: "#!/bin/bash\nexit 91\n"
  });
  createInstalledFramework(homeDir, "d".repeat(40));
  const result = await ensureStudioDesktopRuntime({ isPackaged: true, resourcesPath, homeDir, env: {}, platform: "linux" });
  assert.equal(result.version, "d".repeat(40));
});

test("owner-updated Framework identity survives repeated cold starts without installer overwrite", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-owner-updated-framework-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const homeDir = path.join(root, "home");
  const resourcesPath = createStandardBootstrap(root, { installerBody: "#!/bin/bash\nexit 91\n" });
  const ref = "e".repeat(40);
  createInstalledFramework(homeDir, ref);
  const frameworkRoot = path.join(homeDir, ".opl", "one-person-lab");
  fs.rmSync(path.join(frameworkRoot, ".opl-framework-installed-source-identity.json"));
  const source = JSON.stringify({ surface_kind: "opl_framework_runtime_source", source_head_sha: ref,
    authority_boundary: { owner: "one-person-lab" } });
  fs.writeFileSync(path.join(frameworkRoot, ".opl-framework-source.json"), source);
  // Older owner generations may not expose update activate; that does not
  // authorize the App installer to overwrite the existing managed directory.
  fs.writeFileSync(path.join(homeDir, ".local", "bin", "opl"), "#!/bin/sh\nexit 1\n");
  for (let launch = 0; launch < 2; launch++) {
    const result = await ensureStudioDesktopRuntime({ isPackaged: true, resourcesPath, homeDir, env: {} });
    assert.equal(result.version, ref);
    assert.equal(result.env.OPL_FRAMEWORK_UPDATE_TARGET_ROOT, frameworkRoot);
  }
  assert.equal(fs.readFileSync(path.join(frameworkRoot, ".opl-framework-source.json"), "utf8"), source);
  assert.equal(fs.existsSync(path.join(frameworkRoot, ".opl-framework-installed-source-identity.json")), false);
});

test("packaged Standard runs the App-owned installer and requires exact installed identity readback", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-studio-standard-bootstrap-test-"));
  const homeDir = path.join(root, "home");
  const frameworkRef = "c".repeat(40);
  const installerBody = `#!/bin/bash
set -euo pipefail
mkdir -p "$HOME/.opl/one-person-lab" "$HOME/.local/bin"
printf '{"name":"opl-framework"}\n' > "$HOME/.opl/one-person-lab/package.json"
printf '{"schema":"opl_framework_installed_source_identity.v1","framework_sha":"${frameworkRef}","install_mode":"archive","identity_source":"install_ref"}\n' > "$HOME/.opl/one-person-lab/.opl-framework-installed-source-identity.json"
printf '#!/bin/sh\\nexit 0\\n' > "$HOME/.local/bin/opl"
chmod +x "$HOME/.local/bin/opl"
mkdir -p "$HOME/.opl/toolchain/node-v22/bin"
cat > "$HOME/.opl/toolchain/node-v22/bin/node" <<'NODE'
#!/bin/sh
echo '{"node":"22.23.4","electron":null}'
NODE
chmod +x "$HOME/.opl/toolchain/node-v22/bin/node"
`;
  const resourcesPath = createStandardBootstrap(root, { frameworkRef, installerBody });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const result = await ensureStudioDesktopRuntime({
    isPackaged: true,
    resourcesPath,
    homeDir,
    env: { PATH: "/usr/bin:/bin" },
    platform: "linux"
  });

  assert.equal(result.source, "packaged_standard_bootstrap");
  assert.equal(result.version, frameworkRef);
  assert.equal(result.env.OPL_APP_OPL_BIN, path.join(homeDir, ".local", "bin", "opl"));
  assert.equal(result.nodeExecutable, path.join(homeDir, ".opl", "toolchain", "node-v22", "bin", "node"));
});

test("packaged Standard open bootstrap (framework_ref=main) composes dynamically with any verified 40-hex Framework release", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-studio-open-standard-bootstrap-"));
  const homeDir = path.join(root, "home");
  const resolvedSha = "9".repeat(40);
  const envRecord = path.join(root, "installer-env.json");
  const installerBody = `#!/bin/bash
set -euo pipefail
printf '{"branch":"%s","commit":"%s","mode":"%s"}\\n' "\${OPL_INSTALL_BRANCH:-}" "\${OPL_FRAMEWORK_SOURCE_COMMIT:-}" "\${OPL_INSTALL_SOURCE_MODE:-}" > "${envRecord}"
mkdir -p "$HOME/.opl/one-person-lab" "$HOME/.local/bin"
printf '{"name":"opl-framework"}\\n' > "$HOME/.opl/one-person-lab/package.json"
printf '{"schema":"opl_framework_installed_source_identity.v1","framework_sha":"${resolvedSha}","install_mode":"archive","identity_source":"install_ref"}\\n' > "$HOME/.opl/one-person-lab/.opl-framework-installed-source-identity.json"
printf '#!/bin/sh\\nexit 0\\n' > "$HOME/.local/bin/opl"
chmod +x "$HOME/.local/bin/opl"
`;
  const resourcesPath = createStandardBootstrap(root, { frameworkRef: "main", installerBody });
  const manifestPath = path.join(resourcesPath, "opl-framework-bootstrap", "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  manifest.composition_mode = "open";
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const result = await ensureStudioDesktopRuntime({
    isPackaged: true,
    resourcesPath,
    homeDir,
    env: { PATH: "/usr/bin:/bin" },
    platform: "linux"
  });

  assert.equal(result.source, "packaged_standard_bootstrap");
  assert.equal(result.version, resolvedSha);
  assert.deepEqual(JSON.parse(fs.readFileSync(envRecord, "utf8")), {
    branch: "main",
    commit: "",
    mode: "archive"
  });
});

test("packaged Standard honors explicit OPL_FRAMEWORK_SOURCE_COMMIT override over legacy pinned manifest.framework_ref", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-studio-override-standard-bootstrap-"));
  const homeDir = path.join(root, "home");
  const legacySeedSha = "1".repeat(40);
  const candidateSha = "2".repeat(40);
  const installerBody = `#!/bin/bash
set -euo pipefail
mkdir -p "$HOME/.opl/one-person-lab" "$HOME/.local/bin"
printf '{"name":"opl-framework"}\\n' > "$HOME/.opl/one-person-lab/package.json"
printf '{"schema":"opl_framework_installed_source_identity.v1","framework_sha":"%s","install_mode":"archive","identity_source":"install_ref"}\\n' "$OPL_FRAMEWORK_SOURCE_COMMIT" > "$HOME/.opl/one-person-lab/.opl-framework-installed-source-identity.json"
printf '#!/bin/sh\\nexit 0\\n' > "$HOME/.local/bin/opl"
chmod +x "$HOME/.local/bin/opl"
`;
  const resourcesPath = createStandardBootstrap(root, { frameworkRef: legacySeedSha, installerBody });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const result = await ensureStudioDesktopRuntime({
    isPackaged: true,
    resourcesPath,
    homeDir,
    env: { PATH: "/usr/bin:/bin", OPL_FRAMEWORK_SOURCE_COMMIT: candidateSha },
    platform: "linux"
  });

  assert.equal(result.source, "packaged_standard_bootstrap");
  assert.equal(result.version, candidateSha);
});

test("Stable macOS captures Official Profile intent before the Standard installer creates Framework state", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-stable-first-install-intent-test-"));
  const homeDir = path.join(root, "home");
  const frameworkRef = "f".repeat(40);
  const installerBody = `#!/bin/bash
set -euo pipefail
mkdir -p "$HOME/.opl/one-person-lab" "$HOME/.local/bin"
printf '{"name":"opl-framework"}\n' > "$HOME/.opl/one-person-lab/package.json"
printf '{"schema":"opl_framework_installed_source_identity.v1","framework_sha":"${frameworkRef}","install_mode":"archive","identity_source":"install_ref"}\n' > "$HOME/.opl/one-person-lab/.opl-framework-installed-source-identity.json"
printf '#!/bin/sh\nexit 0\n' > "$HOME/.local/bin/opl"
chmod +x "$HOME/.local/bin/opl"
`;
  const resourcesPath = createStandardBootstrap(root, { frameworkRef, installerBody });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const result = await ensureStudioDesktopRuntime({
    isPackaged: true,
    resourcesPath,
    homeDir,
    env: { PATH: "/usr/bin:/bin" },
    platform: "darwin",
    identity: "stable"
  });

  assert.equal(result.version, frameworkRef);
  const intentPath = path.join(homeDir, "Library", "Application Support", "OPL", "state", ".official-profile-first-install-intent.json");
  assert.deepEqual(JSON.parse(fs.readFileSync(intentPath, "utf8")), {
    schema: "opl_studio_official_profile_first_install_intent.v1",
    intent: "first_install",
    captured_before_runtime_bootstrap: true,
    recorded_at: JSON.parse(fs.readFileSync(intentPath, "utf8")).recorded_at
  });
  assert.equal(captureStableOfficialProfileIntent({ homeDir, env: {}, platform: "darwin" }).status, "skipped");
});

test("packaged Standard rejects installer byte drift before execution", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-studio-standard-contract-test-"));
  const resourcesPath = createStandardBootstrap(root);
  fs.appendFileSync(path.join(resourcesPath, "opl-framework-bootstrap", "opl-install.sh"), "# drift\n");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  await assert.rejects(
    ensureStudioDesktopRuntime({
      isPackaged: true,
      resourcesPath,
      homeDir: path.join(root, "home"),
      env: { PATH: "/usr/bin" },
      platform: "linux"
    }),
    /does not match its App-owned manifest/
  );
});


test("failed Standard installer preserves a bounded redacted reason for the existing VM App log", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-studio-bootstrap-failure-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, OPL_TEST_API_KEY: "private-key-value" };
  const resourcesPath = createStandardBootstrap(root, { installerBody: `#!/bin/bash
printf 'dependency digest mismatch: %s\nregistry: https://user:password@registry.invalid/archive\n' "$OPL_TEST_API_KEY" >&2
exit 17
` });
  await assert.rejects(ensureStudioDesktopRuntime({ isPackaged: true, resourcesPath,
    homeDir: path.join(root, "home"), identity: "stable", env }), (error) => {
    const diagnostic = desktopBootstrapFailure(error, env);
    assert.equal(diagnostic.status, "framework_bootstrap_failed");
    assert.equal(diagnostic.error.exitCode, 17);
    assert.match(diagnostic.error.message, /dependency digest mismatch/);
    assert.match(diagnostic.error.stderr, /registry: \[REDACTED_URL\]/);
    const guestLog = `[OPL:bootstrap] ${JSON.stringify(diagnostic)}`;
    assert.doesNotMatch(guestLog, /private-key-value|user:password|registry\.invalid/);
    assert.match(guestLog, /dependency digest mismatch/);
    return true;
  });
});

test("bootstrap diagnostics handle nested, circular, Buffer and non-Error failures without leaking secrets", () => {
  const env = { AUTH_TOKEN: "private-token-value", ACCOUNT_PASSWORD: "private-password-value" };
  const cause = Object.assign(new Error("download failed: private-password-value"), {
    code: "EACCES", stderr: Buffer.from("network denied\nBearer private-token-value")
  });
  const error = new Error("bootstrap failed\n" + "x".repeat(20_000), { cause });
  cause.cause = error;
  const diagnostic = desktopBootstrapFailure(error, env);
  assert.equal(diagnostic.error.cause.code, "EACCES");
  assert.match(diagnostic.error.cause.stderr, /network denied/);
  assert.equal(diagnostic.error.cause.cause.message, "[Circular cause]");
  assert.ok(JSON.stringify(diagnostic).length < 8_000);
  assert.doesNotMatch(JSON.stringify(diagnostic), /private-token-value|private-password-value/);
  for (const value of [null, undefined, "plain failure", Buffer.from("buffer failure"),
    { message: "object failure", stderr: Buffer.from("private-token-value") },
    { get message() { throw new Error("unreadable"); }, toString() { throw new Error("unreadable"); } }]) {
    const result = desktopBootstrapFailure(value, env);
    assert.equal(result.status, "framework_bootstrap_failed");
    assert.doesNotMatch(JSON.stringify(result), /private-token-value/);
  }
});

test('bootstrap stage adapter only projects known installer milestones', () => {
  assert.equal(bootstrapProgressStage('==> Preparing One Person Lab managed Node.js v26.12.1'), 'preparing_node');
  assert.equal(bootstrapProgressStage('==> Installing OPL CLI'), 'installing_framework');
  assert.equal(bootstrapProgressStage('==> Preparing the local background-service runtime'), 'preparing_services');
  assert.equal(bootstrapProgressStage('untrusted output password=secret'), null);
});

test("packaged Full bootstraps from opl-offline-seed.tar.zst without external zstd and preserves symlinks", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-studio-offline-seed-test-"));
  const homeDir = path.join(root, "home");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { resourcesPath, manifestSha256 } = (() => {
    const built = createOfflineSeedPayload(root, {
      version: "0.4.0",
      tarPaddingBytes: 8 * 1024 * 1024,
      runtime_install_root_template: "~/Library/Application Support/OPL/runtime/current"
    });
    const manifestPath = path.join(built.resourcesPath, "opl-studio-full-runtime", "manifest", "full-package-manifest.json");
    return {
      resourcesPath: built.resourcesPath,
      manifestSha256: crypto.createHash("sha256").update(fs.readFileSync(manifestPath)).digest("hex")
    };
  })();

  assert.equal(fs.existsSync(path.join(resourcesPath, "opl-studio-full-runtime", "runtime")), false);
  const stages = [];
  const result = await ensureStudioDesktopRuntime({
    isPackaged: true,
    resourcesPath,
    homeDir,
    env: { PATH: "/usr/bin:/bin", PRESERVED: "yes" },
    platform: "linux",
    identity: "stable",
    onProgress: (event) => stages.push(event)
  });

  const installed = path.join(homeDir, "Library", "Application Support", "OPL", "runtime", "current");
  assert.equal(result.source, "packaged_payload");
  assert.equal(result.runtimeHome, installed);
  assert.equal(result.manifestSha256, manifestSha256);
  assert.equal(result.env.OPL_APP_OPL_BIN, path.join(installed, "bin", "opl"));
  assert.equal(result.env.PRESERVED, "yes");
  assert.equal(fs.readlinkSync(path.join(installed, "node", "bin", "npm")), "../lib/node_modules/npm/bin/npm-cli.js");
  const marker = JSON.parse(fs.readFileSync(path.join(installed, ".opl-full-runtime-installed.json"), "utf8"));
  assert.equal(marker.version, "0.4.0");
  assert.equal(marker.source_kind, "offline_seed_archive");
  assert.equal(stages[0]?.stage, "installing_offline_runtime");

  const second = await ensureStudioDesktopRuntime({
    isPackaged: true,
    resourcesPath,
    homeDir,
    env: { PATH: "/usr/bin:/bin" },
    platform: "linux",
    identity: "stable"
  });
  assert.equal(second.source, "installed_runtime");
  assert.equal(second.runtimeHome, installed);
});

test("packaged Full offline seed fails closed on tamper, size drift, traversal, and corrupt archive bytes", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-studio-offline-seed-fail-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const badSha = createOfflineSeedPayload(path.join(root, "sha"), {
    seedOverrides: { sha256: "f".repeat(64) }
  });
  await assert.rejects(
    ensureStudioDesktopRuntime({ isPackaged: true, resourcesPath: badSha.resourcesPath, homeDir: path.join(root, "h1"), env: { PATH: "/usr/bin:/bin" }, platform: "linux" }),
    /sha256 mismatch/
  );

  const badSize = createOfflineSeedPayload(path.join(root, "size"), {
    mutateArchiveAfterManifest: (archivePath) => {
      fs.writeFileSync(archivePath, Buffer.concat([fs.readFileSync(archivePath), Buffer.from("x")]));
    }
  });
  await assert.rejects(
    ensureStudioDesktopRuntime({ isPackaged: true, resourcesPath: badSize.resourcesPath, homeDir: path.join(root, "h2"), env: { PATH: "/usr/bin:/bin" }, platform: "linux" }),
    /size mismatch/
  );

  const traversal = createOfflineSeedPayload(path.join(root, "traversal"), {
    seedOverrides: { relative_path: "../escape.tar.zst" }
  });
  await assert.rejects(
    ensureStudioDesktopRuntime({ isPackaged: true, resourcesPath: traversal.resourcesPath, homeDir: path.join(root, "h3"), env: { PATH: "/usr/bin:/bin" }, platform: "linux" }),
    /offline seed manifest metadata is invalid/
  );

  const badSchema = createOfflineSeedPayload(path.join(root, "schema"), {
    seedOverrides: { schema: "wrong.v1" }
  });
  await assert.rejects(
    ensureStudioDesktopRuntime({ isPackaged: true, resourcesPath: badSchema.resourcesPath, homeDir: path.join(root, "h4"), env: { PATH: "/usr/bin:/bin" }, platform: "linux" }),
    /offline seed manifest metadata is invalid/
  );

  const corruptHome = path.join(root, "h5");
  const corrupt = createOfflineSeedPayload(path.join(root, "corrupt"), {
    archiveBytes: Buffer.from("not-a-valid-zstd-stream")
  });
  await assert.rejects(
    ensureStudioDesktopRuntime({ isPackaged: true, resourcesPath: corrupt.resourcesPath, homeDir: corruptHome, env: { PATH: "/usr/bin:/bin" }, platform: "linux" })
  );
  assert.deepEqual(fs.readdirSync(path.join(corruptHome, "Library", "Application Support", "opl-studio", "runtime")), []);

  const padded = createOfflineSeedPayload(path.join(root, "padded"), { tarPaddingBytes: 8 * 1024 * 1024 });
  const tailHome = path.join(root, "h6");
  const invalidChecksum = fs.readFileSync(padded.archivePath);
  invalidChecksum[invalidChecksum.length - 1] ^= 0xff;
  const badTail = createOfflineSeedPayload(path.join(root, "bad-tail"), { archiveBytes: invalidChecksum });
  await assert.rejects(
    ensureStudioDesktopRuntime({ isPackaged: true, resourcesPath: badTail.resourcesPath, homeDir: tailHome, env: { PATH: "/usr/bin:/bin" }, platform: "linux" }),
    { code: "ZSTD_error_checksum_wrong" }
  );
  assert.deepEqual(fs.readdirSync(path.join(tailHome, "Library", "Application Support", "opl-studio", "runtime")), []);
});

test("Full offline seed upgrade preserves newer pending Framework and discards older pending Framework", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-offline-seed-pending-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const homeDir = path.join(root, "home");
  const v1 = createOfflineSeedPayload(path.join(root, "v1"), {
    version: "0.1.0",
    frameworkVersion: "0.3.16",
    extraModules: {
      "modules/pkg/state": "seed v1",
      "modules/pkg/obsolete": "drop me"
    }
  });
  const first = await ensureStudioDesktopRuntime({
    isPackaged: true,
    resourcesPath: v1.resourcesPath,
    homeDir,
    env: { PATH: "/usr/bin:/bin" },
    platform: "linux"
  });
  fs.mkdirSync(path.join(first.runtimeHome, "opl.pending"), { recursive: true });
  fs.writeFileSync(path.join(first.runtimeHome, "opl.pending", "package.json"), JSON.stringify({ name: "opl-framework", version: "0.3.25" }));
  fs.writeFileSync(path.join(first.runtimeHome, "opl.pending", "keep.txt"), "newer-pending");
  const pendingMeta = JSON.stringify({
    surface_kind: "opl_framework_pending_generation.v1",
    target_root: path.join(first.runtimeHome, "opl"),
    pending_root: path.join(first.runtimeHome, "opl.pending")
  });
  fs.writeFileSync(path.join(first.runtimeHome, "opl.pending.json"), pendingMeta);

  const v2 = createOfflineSeedPayload(path.join(root, "v2"), {
    version: "0.2.0",
    frameworkVersion: "0.3.20",
    extraModules: { "modules/pkg/state": "seed v2" }
  });
  const second = await ensureStudioDesktopRuntime({
    isPackaged: true,
    resourcesPath: v2.resourcesPath,
    homeDir,
    env: { PATH: "/usr/bin:/bin" },
    platform: "linux"
  });
  assert.equal(fs.readFileSync(path.join(second.runtimeHome, "modules/pkg/state"), "utf8"), "seed v2");
  assert.equal(fs.existsSync(path.join(second.runtimeHome, "modules/pkg/obsolete")), false);
  assert.equal(fs.readFileSync(path.join(second.runtimeHome, "opl.pending/keep.txt"), "utf8"), "newer-pending");

  fs.writeFileSync(path.join(second.runtimeHome, "opl.pending/package.json"), JSON.stringify({ name: "opl-framework", version: "0.3.21" }));
  const v3 = createOfflineSeedPayload(path.join(root, "v3"), {
    version: "0.3.0",
    frameworkVersion: "0.3.22"
  });
  const third = await ensureStudioDesktopRuntime({
    isPackaged: true,
    resourcesPath: v3.resourcesPath,
    homeDir,
    env: { PATH: "/usr/bin:/bin" },
    platform: "linux"
  });
  assert.equal(fs.existsSync(path.join(third.runtimeHome, "opl.pending")), false);
  assert.equal(fs.existsSync(path.join(third.runtimeHome, "opl.pending.json")), false);
});

test("packaged Linux Stable Full activates into XDG runtime root and captures Linux Official Profile intent", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-studio-linux-xdg-"));
  const homeDir = path.join(root, "home");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const full = createOfflineSeedPayload(path.join(root, "linux-full"), {
    version: "1.0.5",
    frameworkVersion: "2.0.0",
    runtime_install_root_template: "~/.local/share/opl/runtime/current",
    extraModules: { "modules/mas/opl-package.json": "{\"name\":\"mas\"}" }
  });
  const intent = captureStableOfficialProfileIntent({ homeDir, env: {}, platform: "linux" });
  assert.equal(intent.status, "captured");
  assert.equal(intent.stateDir, path.join(homeDir, ".local", "state", "opl"));

  const result = await ensureStudioDesktopRuntime({
    isPackaged: true,
    resourcesPath: full.resourcesPath,
    homeDir,
    env: { PATH: "/usr/bin:/bin" },
    platform: "linux",
    identity: "stable"
  });
  assert.equal(result.runtimeHome, path.join(homeDir, ".local", "share", "opl", "runtime", "current"));
  assert.equal(fs.existsSync(path.join(result.runtimeHome, "modules/mas/opl-package.json")), true);
  assert.equal(captureStableOfficialProfileIntent({ homeDir, env: {}, platform: "linux" }).status, "skipped");

  // Flat full-package-manifest.json fallback (without manifest/ subdirectory) also resolves cleanly.
  const flatHomeDir = path.join(root, "flat-home");
  const flatFull = createOfflineSeedPayload(path.join(root, "linux-full-flat"), {
    version: "1.0.6",
    frameworkVersion: "2.0.0",
    runtime_install_root_template: "~/.local/share/opl/runtime/current"
  });
  const flatResourceRoot = path.join(flatFull.resourcesPath, "opl-studio-full-runtime");
  fs.renameSync(
    path.join(flatResourceRoot, "manifest", "full-package-manifest.json"),
    path.join(flatResourceRoot, "full-package-manifest.json")
  );
  fs.rmdirSync(path.join(flatResourceRoot, "manifest"));
  const flatResult = await ensureStudioDesktopRuntime({
    isPackaged: true,
    resourcesPath: flatFull.resourcesPath,
    homeDir: flatHomeDir,
    env: { PATH: "/usr/bin:/bin" },
    platform: "linux",
    identity: "stable"
  });
  assert.equal(flatResult.source, "packaged_payload");
  assert.equal(flatResult.runtimeHome, path.join(flatHomeDir, ".local", "share", "opl", "runtime", "current"));
});
