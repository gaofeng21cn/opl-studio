import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { resolveStableBuildPlan, finalizeStableMetadata } from '../../scripts/desktop/build-release.mjs';
import { fullBuildEnvironment } from '../../scripts/desktop/full-payload.mjs';
import { writeAppUpdateConfig } from '../../scripts/desktop/write-app-update-config.mjs';
import { parse } from 'yaml';
import crypto from 'node:crypto';
import { validateDesktopPackage } from '../../scripts/validate-desktop-package.mjs';
import { validateWslHostPayload, copyMaterializedTree, isPackagerExcludedNodeModulesEntry } from '../../scripts/desktop/prepare-wsl-host-payload.mjs';
import { pruneHeadlessNodeModules } from '../../scripts/oci/prune-headless-node-modules.mjs';
const env = { OPL_RELEASE_VERSION: '26.9.24', OPL_UPDATER_VERSION: '26.9.2491' };

const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

// Mirrors the real Windows guest Host payload shape closely enough to exercise the
// post-pack byte-inventory gate: manifest declared files must equal packaged bytes.
function writePackagedWslHostPayload(payloadRoot) {
  const contents = {
    'package-lock.json': '{"lockfileVersion":3}',
    'guest-host.tar.gz': 'guest-host-tarball',
    'runtime/node.tar.gz': 'node-tarball',
    'runtime/codex.tar.gz': 'codex-tarball',
    'runtime/opl-install.sh': 'installer',
    'desktop/windows-bootstrap.sh': 'bootstrap',
    'desktop/windows-guest-stage.mjs': 'stage',
    'desktop/windows-guest-inspect.mjs': 'inspect',
    'desktop/windows-framework-install.mjs': 'framework owner adapter',
    'packages/host-kit/official-profile.mjs': 'profile',
    'resources/opl-official-profile/manifest.json': '{}',
    'resources/opl-official-profile/app-product-profile.json': '{}',
    'resources/opl-official-profile/official-profile-package-apply.ts': 'apply'
  };
  for (const [relative, body] of Object.entries(contents)) {
    const file = path.join(payloadRoot, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  }
  const inventory = (directory, relative = '') => fs.readdirSync(path.join(directory, relative), { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => {
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) return inventory(directory, name);
      return name === 'manifest.json' ? [] : [{ path: name, sha256: sha256(fs.readFileSync(path.join(directory, name))) }];
    });
  const archivedNames = [
    'package.json',
    'package-lock.json',
    'desktop/windows-guest-host.mjs',
    'desktop/windows-guest-rpc.mjs',
    'desktop/guest-host-core.mjs',
    'desktop/node-host-runtime.mjs',
    'desktop/node-host-policy.json',
    'desktop/windows-runtime.mjs',
    'packages/host-kit/official-profile.mjs',
    'node_modules/@gaofeng21cn/opl-mcp-apps/lib/index.mjs',
    'node_modules/@gaofeng21cn/opl-host-core/lib/index.mjs',
    'node_modules/@deepseek-ai/cordis/package.json'
  ];
  const manifest = {
    schema: 'opl_studio_windows_guest_host.v2', platform: 'linux', arch: 'x64',
    entry: 'desktop/windows-guest-host.mjs', shell_ref: 'a'.repeat(40), node_version: 'v24.21.0',
    package_lock_sha256: sha256(fs.readFileSync(path.join(payloadRoot, 'package-lock.json'))),
    production_dependencies: true, linux_host_smoke: 'passed',
    bootstrap: {
      node: { root: 'runtime/node', archive: 'runtime/node.tar.gz', version: '24.21.0' },
      codex: { path: 'runtime/codex/vendor/x86_64-unknown-linux-musl/bin/codex', archive: 'runtime/codex.tar.gz', version: '0.157.0' },
      framework_ref: 'a'.repeat(40), framework_installer: 'runtime/opl-install.sh'
    },
    files: inventory(payloadRoot),
    archive_files: archivedNames.sort((a, b) => a.localeCompare(b)).map(name => ({ path: name, sha256: sha256(name) }))
  };
  fs.writeFileSync(path.join(payloadRoot, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

test('Stable build routes each platform with calendar assets and monotonic machine metadata', () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    const plan = resolveStableBuildPlan(['--platform', platform, '--arch', 'x64'], env);
    assert.equal(plan.args.includes(platform === 'darwin' ? '--mac' : platform === 'win32' ? '--win' : '--linux'), true);
    assert.ok(plan.args.includes('--config.extraMetadata.version=26.9.2491'));
    assert.ok(plan.args.includes('--config.extraMetadata.oplReleaseVersion=26.9.24'));
    assert.equal(plan.env.OPL_DESKTOP_RELEASE_IDENTITY, 'stable');
    if (platform === 'linux') {
      assert.ok(plan.args.includes('--config.linux.artifactName=One-Person-Lab-26.9.24-linux-x64.${ext}'));
      assert.ok(plan.args.includes('--config.appImage.artifactName=One-Person-Lab-26.9.24-linux-x64.${ext}'));
    }
  }
});

test('Stable build rejects unknown arguments and missing required macOS notarization', () => {
  assert.throws(() => resolveStableBuildPlan(['--unknown'], env), /Unsupported/);
  assert.equal(resolveStableBuildPlan(['--skip-vite'], env).reuseRenderer, true);
  assert.throws(() => resolveStableBuildPlan(['--platform', 'darwin'], { ...env, OPL_REQUIRE_MACOS_GATEKEEPER: 'true' }), /credentials/);
  const plan = resolveStableBuildPlan(['arm64', '--dir-only'], env, { platform: 'darwin', arch: 'arm64' });
  assert.equal(plan.directoryOnly, true);
  assert.ok(plan.args.includes('--dir'));
});

test('Stable ARM64 feed alias is byte identical and cannot accept a display version', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-stable-feed-'));
  try {
    const plan = resolveStableBuildPlan(['arm64'], env, { platform: 'darwin', arch: 'arm64' });
    fs.writeFileSync(path.join(root, 'latest-arm64-mac.yml'), 'version: 26.9.2491\nfiles: []\n');
    finalizeStableMetadata({ outputRoot: root, plan });
    assert.deepEqual(fs.readFileSync(path.join(root, 'latest-mac.yml')), fs.readFileSync(path.join(root, 'latest-arm64-mac.yml')));
    fs.writeFileSync(path.join(root, 'latest-mac.yml'), 'version: 26.9.24\n');
    assert.throws(() => finalizeStableMetadata({ outputRoot: root, plan }), /machine version/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Stable Windows and Linux package validators preserve published names', () => {
  for (const platform of ['win32', 'linux']) {
    const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-stable-package-'));
    try {
      const unpacked = platform === 'win32' ? 'win-unpacked' : 'linux-unpacked';
      fs.mkdirSync(path.join(outRoot, unpacked, 'resources'), { recursive: true });
      fs.writeFileSync(path.join(outRoot, unpacked, 'resources/app.asar'), 'asar');
      if (platform !== 'win32') {
        fs.mkdirSync(path.join(outRoot, unpacked, 'resources/app.asar.unpacked'));
        fs.writeFileSync(path.join(outRoot, unpacked, 'resources/app.asar.unpacked/package.json'), JSON.stringify({ dependencies: {} }));
      }
      fs.writeFileSync(path.join(outRoot, unpacked, platform === 'win32' ? 'One Person Lab.exe' : 'one-person-lab'), 'exe');
      if (platform === 'win32') writePackagedWslHostPayload(path.join(outRoot, unpacked, 'resources', 'opl-wsl-host'));
      const assets = platform === 'win32' ? ['win-x64.exe'] : ['linux-x64.AppImage', 'linux-x64.deb'];
      for (const asset of assets) fs.writeFileSync(path.join(outRoot, `One-Person-Lab-26.9.24-${asset}`), Buffer.alloc(2048));
      const result = validateDesktopPackage({ outRoot, platform, arch: 'x64', version: '26.9.24', identity: 'stable', requireDistribution: true });
      assert.equal(result.status, 'desktop_package_validated');
      assert.equal(result.identity, 'stable');
      if (platform === 'win32') {
        assert.equal(result.packagedWslHostPayload.declared_file_count > 0, true);
        assert.deepEqual(result.distributionArtifacts.map((entry) => entry.name), ['One-Person-Lab-26.9.24-win-x64.exe']);
      } else {
        assert.equal(result.packagedWslHostPayload, null);
      }
    } finally { fs.rmSync(outRoot, { recursive: true, force: true }); }
  }
});

test('Stable Windows package validation rejects a packaged guest Host payload that lost guest-host.tar.gz', () => {
  const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-stable-payload-'));
  try {
    const unpacked = path.join(outRoot, 'win-unpacked');
    fs.mkdirSync(path.join(unpacked, 'resources'), { recursive: true });
    fs.writeFileSync(path.join(unpacked, 'resources/app.asar'), 'asar');
    fs.writeFileSync(path.join(unpacked, 'One Person Lab.exe'), 'exe');
    const payload = path.join(unpacked, 'resources', 'opl-wsl-host');
    writePackagedWslHostPayload(payload);
    fs.rmSync(path.join(payload, 'guest-host.tar.gz'));
    assert.throws(
      () => validateDesktopPackage({ outRoot, platform: 'win32', arch: 'x64', version: '26.9.24', identity: 'stable' }),
      /payload bytes differ from the packaged manifest: missing \d+/
    );
  } finally { fs.rmSync(outRoot, { recursive: true, force: true }); }
});

test('Post-pack qualification emits a structured receipt for the packaged guest Host payload', () => {
  const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-stable-payload-receipt-'));
  try {
    const unpacked = path.join(outRoot, 'win-unpacked');
    fs.mkdirSync(path.join(unpacked, 'resources'), { recursive: true });
    fs.writeFileSync(path.join(unpacked, 'resources/app.asar'), 'asar');
    fs.writeFileSync(path.join(unpacked, 'One Person Lab.exe'), 'exe');
    const payload = path.join(unpacked, 'resources', 'opl-wsl-host');
    const manifest = writePackagedWslHostPayload(payload);
    const result = validateDesktopPackage({ outRoot, platform: 'win32', arch: 'x64', version: '26.9.24', identity: 'stable', writeReceipt: true });
    const receipt = result.packagedWslHostPayload;
    assert.equal(receipt.schema, 'opl_studio_windows_guest_host_payload_qualification.v1');
    assert.equal(receipt.status, 'passed');
    assert.equal(receipt.stage, 'post_pack');
    assert.equal(receipt.subject, 'packaged_windows_guest_host_payload');
    assert.equal(receipt.payload_root_relative, 'resources/opl-wsl-host');
    assert.equal(receipt.shell_ref, manifest.shell_ref);
    assert.equal(receipt.declared_file_count, manifest.files.length);
    assert.equal(receipt.actual_file_count, manifest.files.length);
    assert.equal(receipt.missing_file_count, 0);
    assert.equal(receipt.extra_file_count, 0);
    assert.equal(receipt.changed_file_count, 0);
    assert.equal(receipt.symlink_count, 0);
    assert.match(receipt.manifest_sha256, /^[0-9a-f]{64}$/);
    assert.equal(receipt.package_lock_sha256, manifest.package_lock_sha256);
    const written = JSON.parse(fs.readFileSync(path.join(outRoot, receipt.receipt), 'utf8'));
    assert.equal(written.shell_ref, manifest.shell_ref);
  } finally { fs.rmSync(outRoot, { recursive: true, force: true }); }
});


test('Windows and Linux updater metadata is written inside the native resources directory', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-native-feed-'));
  try {
    for (const platform of ['win32', 'linux']) {
      const output = writeAppUpdateConfig({ appOutDir: path.join(root, platform), platform, builderConfig: {
        appId: 'cn.onepersonlab.opl', productName: 'One Person Lab', publish: { provider: 'github', owner: 'gaofeng21cn', repo: 'one-person-lab-app' }
      } });
      assert.equal(output, path.join(root, platform, 'resources', 'app-update.yml'));
      const text = fs.readFileSync(output, 'utf8');
      assert.match(text, /repo: one-person-lab-app/);
      assert.match(text, /updaterCacheDirName: One Person Lab/);
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Stable Linux metadata binds the existing DEB namespace and exact bytes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-linux-feed-'));
  try {
    const plan = resolveStableBuildPlan(['--platform', 'linux', '--arch', 'x64'], env);
    const name = 'One-Person-Lab-26.9.24-linux-x64.deb';
    const bytes = Buffer.from('candidate deb bytes');
    fs.writeFileSync(path.join(root, name), bytes);
    finalizeStableMetadata({ outputRoot: root, plan });
    const metadata = parse(fs.readFileSync(path.join(root, 'latest-linux.yml'), 'utf8'));
    assert.equal(metadata.version, env.OPL_UPDATER_VERSION);
    assert.match(metadata.oplShellFingerprint, /^sha256:[0-9a-f]{64}$/);
    assert.equal(metadata.path, name);
    assert.equal(metadata.sha512, crypto.createHash('sha512').update(bytes).digest('base64'));
    assert.deepEqual(metadata.files, [{ url: name, sha512: metadata.sha512, size: bytes.length }]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Windows guest Host validates v2 NTFS + archive closure and rejects retired v1 manifests', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-wsl-host-'));
  try {
    const shellRef = 'a'.repeat(40);
    const manifest = writePackagedWslHostPayload(root);
    assert.equal(validateWslHostPayload(root, shellRef).shell_ref, shellRef);
    const retired = { ...manifest, schema: 'opl_studio_windows_guest_host.v1' };
    fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify(retired));
    assert.throws(() => validateWslHostPayload(root, shellRef), /identity mismatch/);
    fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify(manifest));
    fs.rmSync(path.join(root, 'desktop/windows-bootstrap.sh'));
    assert.throws(() => validateWslHostPayload(root, shellRef), /windows-bootstrap\.sh/);
    writePackagedWslHostPayload(root);
    assert.throws(() => validateWslHostPayload(root, 'b'.repeat(40)), /identity/);
    fs.writeFileSync(path.join(root, 'package-lock.json'), '{"changed":true}');
    assert.throws(() => validateWslHostPayload(root, shellRef), /lock digest/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Windows guest Host v2 ships archive-only payloads without unpacked node_modules on NTFS', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-wsl-host-v2-'));
  try {
    const shellRef = 'a'.repeat(40);
    const ntfsNames = [
      'package-lock.json',
      'guest-host.tar.gz',
      'runtime/node.tar.gz',
      'runtime/codex.tar.gz',
      'runtime/opl-install.sh',
      'desktop/windows-bootstrap.sh',
      'desktop/windows-guest-stage.mjs',
      'desktop/windows-guest-inspect.mjs',
      'desktop/windows-framework-install.mjs',
      'packages/host-kit/official-profile.mjs',
      'resources/opl-official-profile/manifest.json',
      'resources/opl-official-profile/app-product-profile.json',
      'resources/opl-official-profile/official-profile-package-apply.ts',
    ];
    for (const name of ntfsNames) {
      fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
      fs.writeFileSync(path.join(root, name), '{}');
    }
    const archivedNames = [
      'package.json',
      'package-lock.json',
      'desktop/windows-guest-host.mjs',
      'desktop/windows-guest-rpc.mjs',
      'desktop/guest-host-core.mjs',
      'desktop/node-host-runtime.mjs',
      'desktop/node-host-policy.json',
      'desktop/windows-runtime.mjs',
      'packages/host-kit/official-profile.mjs',
      'node_modules/@gaofeng21cn/opl-mcp-apps/lib/index.mjs',
      'node_modules/@gaofeng21cn/opl-host-core/lib/index.mjs',
      'node_modules/@deepseek-ai/cordis/package.json',
    ];
    const hash = crypto.createHash('sha256').update('{}').digest('hex');
    const manifest = {
      schema: 'opl_studio_windows_guest_host.v2',
      platform: 'linux',
      arch: 'x64',
      entry: 'desktop/windows-guest-host.mjs',
      shell_ref: shellRef,
      node_version: 'v24.21.0',
      package_lock_sha256: hash,
      bootstrap: {
        node: { root: 'runtime/node', archive: 'runtime/node.tar.gz', version: '24.21.0' },
        codex: { path: 'runtime/codex/vendor/x86_64-unknown-linux-musl/bin/codex', archive: 'runtime/codex.tar.gz', version: '0.157.0' },
        framework_ref: 'b'.repeat(40),
        framework_installer: 'runtime/opl-install.sh',
      },
      files: [...ntfsNames].sort((a, b) => a.localeCompare(b)).map(name => ({ path: name, sha256: hash })),
      archive_files: [...archivedNames].sort((a, b) => a.localeCompare(b)).map(name => ({ path: name, sha256: hash })),
    };
    fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify(manifest));
    assert.equal(validateWslHostPayload(root, shellRef).schema, 'opl_studio_windows_guest_host.v2');

    // Reject v2 if unpacked node_modules accidentally leaks onto NTFS.
    fs.mkdirSync(path.join(root, 'node_modules/leak'), { recursive: true });
    fs.writeFileSync(path.join(root, 'node_modules/leak/index.js'), '');
    assert.throws(() => validateWslHostPayload(root, shellRef), /must not ship unpacked node_modules/);
    fs.rmSync(path.join(root, 'node_modules'), { recursive: true, force: true });

    // Reject v2 if required archive closure entry is omitted.
    const broken = structuredClone(manifest);
    broken.archive_files = broken.archive_files.filter(entry => entry.path !== 'desktop/windows-guest-host.mjs');
    fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify(broken));
    assert.throws(() => validateWslHostPayload(root, shellRef), /Missing archived Windows guest Host payload entry/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});


test('payload environment preserves the Stable display and machine identities used by the builder', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-stable-payload-env-'));
  try {
    fs.writeFileSync(path.join(temp, 'package.json'), JSON.stringify({ version: env.OPL_UPDATER_VERSION }));
    const manifest = path.join(temp, 'qualification.json');
    fs.writeFileSync(manifest, JSON.stringify({ schema: 'opl_app_release_qualification_input_manifest.v1', runtime_payloads: { codex_cli: { version: '1.2.3', npm_integrity: 'sha512-YWJj', tarball_sha256: 'a'.repeat(64) } } }));
    const plan = resolveStableBuildPlan(['arm64'], { ...env, OPL_RELEASE_DEPENDENCY_MANIFEST: manifest }, { platform: 'darwin', arch: 'arm64' });
    const result = fullBuildEnvironment({ appRoot: temp, studioRoot: temp, env: plan.env, releaseIdentity: plan });
    assert.equal(result.OPL_RELEASE_VERSION, plan.display);
    assert.equal(result.OPL_UPDATER_VERSION, plan.machine);
    assert.equal(result.OPL_DESKTOP_RELEASE_IDENTITY, 'stable');
    assert.equal(result.OPL_CODEX_NPM_SPEC, '@openai/codex@1.2.3');
    const local = fullBuildEnvironment({ appRoot: temp, studioRoot: temp, env: { OPL_RELEASE_DEPENDENCY_MANIFEST: manifest } });
    assert.equal(local.OPL_RELEASE_VERSION, env.OPL_UPDATER_VERSION);
    assert.equal(local.OPL_UPDATER_VERSION, env.OPL_UPDATER_VERSION);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test('macOS Stable build plan strips Developer ID Application prefix from CSC_NAME while keeping identity', () => {
  const prefixed = resolveStableBuildPlan(
    ['--platform', 'darwin', '--arch', 'arm64'],
    { ...env, CSC_NAME: 'Developer ID Application: Example Team (TEAM123)', identity: 'Developer ID Application: Example Team (TEAM123)' }
  );
  assert.equal(prefixed.env.CSC_NAME, 'Example Team (TEAM123)');
  assert.equal(prefixed.env.identity, 'Developer ID Application: Example Team (TEAM123)');
  const unprefixed = resolveStableBuildPlan(
    ['--platform', 'darwin', '--arch', 'arm64'],
    { ...env, CSC_NAME: 'Example Team (TEAM123)' }
  );
  assert.equal(unprefixed.env.CSC_NAME, 'Example Team (TEAM123)');
});

test('Windows guest Host materialization omits electron-builder VCS markers inside node_modules while keeping lockfiles and code', () => {
  assert.equal(isPackagerExcludedNodeModulesEntry('node_modules/pnpm/dist/node_modules/undici/lib/llhttp/.gitkeep'), true);
  assert.equal(isPackagerExcludedNodeModulesEntry('node_modules/pkg/.DS_Store'), true);
  assert.equal(isPackagerExcludedNodeModulesEntry('package-lock.json'), false);
  assert.equal(isPackagerExcludedNodeModulesEntry('node_modules/pkg/index.js'), false);
  for (const packagePath of [
    'node_modules/@deepseek-ai/libreoffice-kit/frame-forwarding/sdk.json',
    'node_modules/@deepseek-ai/libreoffice-kit-darwin-arm64/bin/lo',
    'node_modules/sherpa-onnx-node/index.js',
    'node_modules/sherpa-onnx-darwin-arm64/lib/sherpa.dylib',
    'node_modules/@napi-rs/canvas/index.js',
    'node_modules/@napi-rs/canvas-darwin-arm64/skia.node',
  ]) {
    assert.equal(isPackagerExcludedNodeModulesEntry(packagePath), true);
  }
  assert.equal(isPackagerExcludedNodeModulesEntry('node_modules/@deepseek-ai/libreoffice-kit/lib/index.js'), false);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-wsl-host-filter-'));
  try {
    const src = path.join(root, 'src');
    const dst = path.join(root, 'dst');
    for (const [rel, body] of Object.entries({
      'package-lock.json': '{"lockfileVersion":3}',
      'node_modules/pnpm/dist/node_modules/undici/lib/llhttp/.gitkeep': '',
      'node_modules/pkg/.npmignore': 'test',
      'node_modules/pkg/index.js': 'export default 1;\n',
    })) {
      const target = path.join(src, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, body);
    }
    copyMaterializedTree(src, dst, fs.realpathSync(src));
    assert.equal(fs.existsSync(path.join(dst, 'package-lock.json')), true);
    assert.equal(fs.existsSync(path.join(dst, 'node_modules/pkg/index.js')), true);
    assert.equal(fs.existsSync(path.join(dst, 'node_modules/pnpm/dist/node_modules/undici/lib/llhttp/.gitkeep')), false);
    assert.equal(fs.existsSync(path.join(dst, 'node_modules/pkg/.npmignore')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Stable Windows builder config drops the unused zip target while keeping NSIS and differentialPackage', () => {
  const stableBuilder = parse(fs.readFileSync(path.join(import.meta.dirname, '../../electron-builder.stable.yml'), 'utf8'));
  assert.deepEqual(stableBuilder.win.target, ['nsis']);
  assert.equal(stableBuilder.nsis.differentialPackage, true);
});

test('macOS Stable build plan defers inline app notarization when OPL_MACOS_DEFER_NOTARIZATION is enabled', () => {
  const creds = { appleId: 'bot@example.com', appleIdPassword: 'app-password', teamId: 'TEAM123456' };
  assert.throws(
    () => resolveStableBuildPlan(['--platform', 'darwin', '--arch', 'arm64'], { ...env, OPL_REQUIRE_MACOS_GATEKEEPER: 'true', OPL_MACOS_DEFER_NOTARIZATION: 'true' }),
    /credentials/
  );
  const deferred = resolveStableBuildPlan(
    ['--platform', 'darwin', '--arch', 'arm64'],
    { ...env, ...creds, APPLE_ID: 'bot@example.com', APPLE_APP_SPECIFIC_PASSWORD: 'app-password', APPLE_TEAM_ID: 'TEAM123456', OPL_REQUIRE_MACOS_GATEKEEPER: 'true', OPL_MACOS_DEFER_NOTARIZATION: 'true' }
  );
  assert.deepEqual(deferred.args.slice(0, 2), ['--mac', 'dmg']);
  assert.equal(deferred.deferMacosNotarization, true);
  assert.ok(deferred.args.includes('--config.mac.notarize=false'));
  for (const key of ['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID', 'appleId', 'appleIdPassword', 'teamId']) {
    assert.equal(Object.prototype.hasOwnProperty.call(deferred.env, key), false, `unexpected ${key} leaked to deferred electron-builder env`);
  }

  const deferredDirOnly = resolveStableBuildPlan(
    ['--platform', 'darwin', '--arch', 'arm64', '--dir-only'],
    { ...env, ...creds, OPL_REQUIRE_MACOS_GATEKEEPER: 'true', OPL_MACOS_DEFER_NOTARIZATION: 'true' }
  );
  assert.equal(deferredDirOnly.args.includes('dmg'), false);

  const inline = resolveStableBuildPlan(
    ['--platform', 'darwin', '--arch', 'arm64'],
    { ...env, ...creds, OPL_REQUIRE_MACOS_GATEKEEPER: 'true' }
  );
  assert.equal(inline.args.includes('dmg'), false);
  assert.equal(inline.deferMacosNotarization, false);
  assert.equal(inline.args.includes('--config.mac.notarize=false'), false);
  assert.equal(inline.env.APPLE_ID, 'bot@example.com');
  assert.equal(inline.env.APPLE_APP_SPECIFIC_PASSWORD, 'app-password');
  assert.equal(inline.env.APPLE_TEAM_ID, 'TEAM123456');

  for (const nonMac of ['win32', 'linux']) {
    const plan = resolveStableBuildPlan(
      ['--platform', nonMac, '--arch', 'x64'],
      { ...env, ...creds, OPL_MACOS_DEFER_NOTARIZATION: 'true' }
    );
    assert.equal(plan.args.includes('--config.mac.notarize=false'), false);
  }
});

test('Linux Stable finalizeStableMetadata binds AppImage, blockmap size, and shellFingerprint into latest-linux.yml', () => {
  const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-linux-meta-'));
  try {
    const plan = resolveStableBuildPlan(['--platform', 'linux', '--arch', 'x64'], env);
    const appImageName = `One-Person-Lab-${env.OPL_RELEASE_VERSION}-linux-x64.AppImage`;
    fs.writeFileSync(path.join(outRoot, appImageName), Buffer.from('fake-appimage-bytes'));
    fs.writeFileSync(path.join(outRoot, `${appImageName}.blockmap`), Buffer.alloc(123));
    finalizeStableMetadata({ outputRoot: outRoot, plan });
    const feed = parse(fs.readFileSync(path.join(outRoot, 'latest-linux.yml'), 'utf8'));
    assert.equal(feed.version, env.OPL_UPDATER_VERSION);
    assert.equal(feed.path, appImageName);
    assert.equal(feed.oplShellFingerprint, plan.shellFingerprint);
    assert.equal(feed.files[0].url, appImageName);
    assert.equal(feed.files[0].blockMapSize, 123);
  } finally {
    fs.rmSync(outRoot, { recursive: true, force: true });
  }
});

test('deferred macOS build skips metadata finalization until post-notarization zip emits latest-mac.yml', () => {
  const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-deferred-meta-'));
  try {
    const plan = resolveStableBuildPlan(
      ['--platform', 'darwin', '--arch', 'arm64'],
      { ...env, appleId: 'bot@example.com', appleIdPassword: 'app-password', teamId: 'TEAM123456', OPL_REQUIRE_MACOS_GATEKEEPER: 'true', OPL_MACOS_DEFER_NOTARIZATION: 'true' }
    );
    assert.doesNotThrow(() => finalizeStableMetadata({ outputRoot: outRoot, plan }));
  } finally {
    fs.rmSync(outRoot, { recursive: true, force: true });
  }
});

test('Stable build allows disabling NSIS differentialPackage for Full installers', () => {
  const plan = resolveStableBuildPlan(
    ['--platform', 'win32', '--arch', 'x64', '--config.nsis.differentialPackage=false'],
    env,
  );
  assert.ok(plan.args.includes('--config.nsis.differentialPackage=false'));
});

test('validateWslHostPayload allows omitting runtime/codex.tar.gz only when codex is sourced from full_seed', () => {
  const payloadRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-wsl-codex-dedup-'));
  try {
    const manifest = writePackagedWslHostPayload(payloadRoot);
    fs.rmSync(path.join(payloadRoot, 'runtime/codex.tar.gz'));
    manifest.bootstrap.full_seed = {
      schema: 'opl_full_offline_seed.v1',
      version: '1.0.9',
      archive: 'full-runtime/opl-offline-seed.tar.zst',
      manifest: 'full-runtime/manifest/full-package-manifest.json',
    };
    manifest.bootstrap.codex = {
      path: 'runtime/codex/vendor/x86_64-unknown-linux-musl/bin/codex',
      source: 'full_seed',
      version: '0.177.3',
    };
    manifest.files = manifest.files.filter((entry) => entry.path !== 'runtime/codex.tar.gz');
    fs.writeFileSync(path.join(payloadRoot, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    assert.equal(validateWslHostPayload(payloadRoot, 'a'.repeat(40)).bootstrap.codex.source, 'full_seed');

    // Without full_seed, omitting runtime/codex.tar.gz must still fail closed.
    delete manifest.bootstrap.full_seed;
    fs.writeFileSync(path.join(payloadRoot, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    assert.throws(() => validateWslHostPayload(payloadRoot, 'a'.repeat(40)), /bootstrap identity|runtime\/codex\.tar\.gz/i);
  } finally {
    fs.rmSync(payloadRoot, { recursive: true, force: true });
  }
});

test('pruneHeadlessNodeModules removes dangling .bin symlinks so copyMaterializedTree succeeds', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-wsl-dangling-symlink-'));
  try {
    const src = path.join(root, 'src');
    const dst = path.join(root, 'dst');
    fs.mkdirSync(path.join(src, 'node_modules/pnpm'), { recursive: true });
    fs.mkdirSync(path.join(src, 'node_modules/.bin'), { recursive: true });
    fs.mkdirSync(path.join(src, 'node_modules/keep'), { recursive: true });
    fs.writeFileSync(path.join(src, 'node_modules/pnpm/pn'), '#!/bin/sh\n');
    fs.symlinkSync('../pnpm/pn', path.join(src, 'node_modules/.bin/pn'));
    fs.writeFileSync(path.join(src, 'node_modules/keep/index.js'), 'export const ok = true;\n');
    pruneHeadlessNodeModules(path.join(src, 'node_modules'), { platform: 'linux' });
    assert.equal(fs.lstatSync(path.join(src, 'node_modules/.bin/pn'), { throwIfNoEntry: false }), undefined);
    copyMaterializedTree(src, dst, fs.realpathSync(src));
    assert.equal(fs.existsSync(path.join(dst, 'node_modules/keep/index.js')), true);
    assert.equal(fs.lstatSync(path.join(dst, 'node_modules/.bin/pn'), { throwIfNoEntry: false }), undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('validateWslHostPayload accepts guest-host.tar.zst, codex.tar.zst, and full_seed node deduplication', () => {
  const payloadRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-wsl-zst-full-dedup-'));
  try {
    const manifest = writePackagedWslHostPayload(payloadRoot);
    fs.renameSync(path.join(payloadRoot, 'guest-host.tar.gz'), path.join(payloadRoot, 'guest-host.tar.zst'));
    fs.renameSync(path.join(payloadRoot, 'runtime/codex.tar.gz'), path.join(payloadRoot, 'runtime/codex.tar.zst'));
    manifest.bootstrap.codex.archive = 'runtime/codex.tar.zst';
    manifest.files = manifest.files.map((entry) => {
      if (entry.path === 'guest-host.tar.gz') return { ...entry, path: 'guest-host.tar.zst' };
      if (entry.path === 'runtime/codex.tar.gz') return { ...entry, path: 'runtime/codex.tar.zst' };
      return entry;
    }).sort((a, b) => a.path.localeCompare(b.path));
    fs.writeFileSync(path.join(payloadRoot, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    assert.equal(validateWslHostPayload(payloadRoot, 'a'.repeat(40)).bootstrap.codex.archive, 'runtime/codex.tar.zst');

    // Full installer deduplicating both node and codex against full-runtime/opl-offline-seed.tar.zst
    fs.rmSync(path.join(payloadRoot, 'runtime/node.tar.gz'));
    fs.rmSync(path.join(payloadRoot, 'runtime/codex.tar.zst'));
    fs.mkdirSync(path.join(payloadRoot, 'full-runtime/manifest'), { recursive: true });
    fs.writeFileSync(path.join(payloadRoot, 'full-runtime/opl-offline-seed.tar.zst'), 'seed-zst');
    fs.writeFileSync(path.join(payloadRoot, 'full-runtime/manifest/full-package-manifest.json'), '{"version":"1.0.12"}');
    manifest.bootstrap.full_seed = {
      schema: 'opl_full_offline_seed.v1',
      version: '1.0.12',
      archive: 'full-runtime/opl-offline-seed.tar.zst',
      manifest: 'full-runtime/manifest/full-package-manifest.json',
    };
    manifest.bootstrap.node = { root: 'runtime/node', source: 'full_seed', version: '24.21.0' };
    manifest.bootstrap.codex = {
      path: 'runtime/codex/vendor/x86_64-unknown-linux-musl/bin/codex',
      source: 'full_seed',
      version: '0.180.0',
    };
    manifest.files = manifest.files
      .filter((entry) => entry.path !== 'runtime/node.tar.gz' && entry.path !== 'runtime/codex.tar.zst')
      .concat([
        { path: 'full-runtime/opl-offline-seed.tar.zst', sha256: sha256('seed-zst') },
        { path: 'full-runtime/manifest/full-package-manifest.json', sha256: sha256('{"version":"1.0.12"}') },
      ])
      .sort((a, b) => a.path.localeCompare(b.path));
    fs.writeFileSync(path.join(payloadRoot, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    const validated = validateWslHostPayload(payloadRoot, 'a'.repeat(40));
    assert.equal(validated.bootstrap.node.source, 'full_seed');
    assert.equal(validated.bootstrap.codex.source, 'full_seed');

    // Missing full-runtime seed archive on disk must fail closed when node.source === 'full_seed'
    fs.rmSync(path.join(payloadRoot, 'full-runtime/opl-offline-seed.tar.zst'));
    assert.throws(() => validateWslHostPayload(payloadRoot, 'a'.repeat(40)), /ENOENT|Full seed payload/i);

    const wslPayloadScript = fs.readFileSync(
      path.resolve(import.meta.dirname, '../../scripts/desktop/prepare-wsl-host-payload.mjs'),
      'utf8',
    );
    assert.match(
      wslPayloadScript,
      /fs\.mkdirSync\(path\.join\(staging,\s*'runtime'\),\s*\{\s*recursive:\s*true\s*\}\);\s*fs\.copyFileSync\(path\.join\(temporary,\s*'resources\/opl-framework-bootstrap\/opl-install\.sh'\)/,
    );
  } finally {
    fs.rmSync(payloadRoot, { recursive: true, force: true });
  }
});

