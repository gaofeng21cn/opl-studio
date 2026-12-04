import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile, rm, cp } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import {
  prepareMacUpdateFeed,
  validateMacPublicUpdateFeed,
  validateMacUpdateFeed,
  validateFinalizedDmgReceipt
} from "../../scripts/desktop/macos-distribution.mjs";
import { buildAppUpdateConfig, writeAppUpdateConfig, verifyPackagedHostStartup, verifyDesktopUpdaterDependencies } from "../../scripts/desktop/write-app-update-config.mjs";
import {
  buildSignedSuccessorFixtureFromBaseApp,
  nextPatchVersion,
  SQUIRREL_REPLACEMENT_TIMEOUT_MS,
  updaterFixtureBuildArgs,
  updaterQualificationLaunchEnv
} from "../../scripts/desktop/qualify-local-updater.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test('finalizer reuse requires exact final bytes and accepted publisher trust', () => {
  const artifact = { name: 'app.dmg', sha256: 'a'.repeat(64), size: 123 };
  const signature = { team_identifier: 'SVVC4TA784', authorities: ['Developer ID Application: OPL'], hardened_runtime: true };
  const receipt = {
    schema: 'opl_apple_notarized_dmg_receipt.v1', status: 'passed', artifact: artifact.name,
    final_stapled_dmg_sha256: artifact.sha256, final_stapled_dmg_size_bytes: artifact.size,
    team_identifier: 'SVVC4TA784', notarization: { status: 'Accepted' }, stapler_validate_status: 'passed',
    dmg_spctl_status: 'passed', app_spctl_status: 'passed',
    app_signature: signature, mounted_app_signature: signature, dmg_signature: signature,
  };
  assert.equal(validateFinalizedDmgReceipt(receipt, artifact), receipt);
  for (const change of [{ sha256: 'b'.repeat(64) }, { size: 124 }, { name: 'other.dmg' }]) {
    assert.throws(() => validateFinalizedDmgReceipt(receipt, { ...artifact, ...change }), /exact bytes/);
  }
  for (const change of [
    { notarization: { status: 'Invalid' } }, { team_identifier: 'other' }, { stapler_validate_status: 'failed' },
    { mounted_app_signature: { ...signature, hardened_runtime: false } },
    { dmg_signature: { ...signature, team_identifier: 'other' } },
  ]) assert.throws(() => validateFinalizedDmgReceipt({ ...receipt, ...change }, artifact));
});

test('loopback updater fixtures keep signing while avoiding distribution compression and notarization', async () => {
  const args = updaterFixtureBuildArgs({ output: '/tmp/fixture', version: '1.0.1', bundleIdentifier: 'test.opl', zip: true, architecture: 'arm64' });
  assert.deepEqual(args.slice(0, 3), ['--mac', 'zip', '--arm64']);
  assert.ok(args.includes('--config.compression=store'));
  assert.ok(args.includes('--config.mac.notarize=false'));
  assert.ok(!args.some((arg) => /identity=|sign=false/.test(arg)));
  const { createYargs, configureBuildCommand, normalizeOptions } = await import('electron-builder/out/builder.js');
  const { validateSchema } = await import('app-builder-lib/out/util/config/schemaValidator.js');
  const parsed = normalizeOptions(configureBuildCommand(createYargs()).parse(args));
  validateSchema(JSON.parse(await readFile(path.join(root, 'node_modules/app-builder-lib/scheme.json'), 'utf8')), parsed.config);
  assert.equal(parsed.config.compression, 'store');
  assert.equal(parsed.config.mac.notarize, false);
});

test("local updater qualification derives exactly one patch-newer target", () => {
  assert.equal(nextPatchVersion("0.1.0"), "0.1.1");
  assert.throws(() => nextPatchVersion("0.1.0-preview.1"), /numeric semver/);
});

test("local updater qualification allows the macOS replacement helper enough time on cold runners", () => {
  assert.equal(SQUIRREL_REPLACEMENT_TIMEOUT_MS, 180_000);
});

test("macOS builder declares hardened runtime, ULFO, and the dedicated Studio update feed", async () => {
  const builder = await readFile(path.join(root, "electron-builder.yml"), "utf8");
  const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  assert.match(builder, /hardenedRuntime:\s*true/);
  assert.match(builder, /dmg:\s*\n\s+format:\s*ULFO/);
  assert.match(builder, /publish:\s*\n\s+provider:\s*github\s*\n\s+owner:\s*gaofeng21cn\s*\n\s+repo:\s*opl-studio/);
  assert.match(builder, /afterPack:\s*scripts\/desktop\/write-app-update-config\.mjs/);
  assert.match(pkg.scripts["dist:mac"], /qualify:desktop:mac/);
  assert.match(pkg.scripts["qualify:desktop:mac:release"], /--require-release-trust/);
  assert.match(pkg.scripts["qualify:desktop:mac:release"], /--require-public-feed/);
  assert.equal(pkg.scripts["test:desktop-distribution"], "node --test tests/desktop/*.test.mjs");
  assert.equal(pkg.scripts["qualify:desktop:updater:local"], "node scripts/desktop/qualify-local-updater.mjs");
});

test("Studio afterPack writes the dedicated GitHub updater identity", () => {
  assert.deepEqual(buildAppUpdateConfig({
    publish: { provider: "github", owner: "gaofeng21cn", repo: "opl-studio" }
  }), { provider: "github", owner: "gaofeng21cn", repo: "opl-studio", updaterCacheDirName: "One Person Lab Preview" });
  assert.throws(
    () => buildAppUpdateConfig({ publish: { provider: "github", owner: "other", repo: "other" } }),
    /dedicated identity-bound GitHub feed/
  );
});

test("packaged Host startup rejects a missing peer supplied only by the source checkout", async (t) => {
  const checkout = await mkdtemp(path.join(os.tmpdir(), "opl-packaged-peer-test-"));
  t.after(() => rm(checkout, { recursive: true, force: true }));
  const peer = path.join(checkout, "node_modules", "opl-packaged-peer-fixture");
  const resourcesDir = path.join(checkout, "out", "App.app", "Contents", "Resources");
  const payload = path.join(resourcesDir, "app.asar.unpacked");
  const host = path.join(payload, "src", "host");
  await mkdir(peer, { recursive: true });
  await mkdir(host, { recursive: true });
  await mkdir(path.join(payload, "node_modules", "electron-updater"), { recursive: true });
  await writeFile(path.join(payload, "node_modules", "electron-updater", "package.json"), JSON.stringify({ name: "electron-updater", version: "1.0.0" }));
  await writeFile(path.join(peer, "package.json"), JSON.stringify({ name: "opl-packaged-peer-fixture", type: "module", exports: "./index.js" }));
  await writeFile(path.join(peer, "index.js"), "export default true;\n");
  await writeFile(path.join(host, "packaged-host-smoke.mjs"), 'import ready from "opl-packaged-peer-fixture";\nif (ready) console.log("OPL_PACKAGED_HOST_READY");\n');

  assert.throws(() => verifyPackagedHostStartup({ resourcesDir }), error => {
    assert.match(String(error.stderr), /ERR_MODULE_NOT_FOUND/);
    assert.match(String(error.stderr), /opl-packaged-peer-fixture/);
    return true;
  });

  await cp(peer, path.join(payload, "node_modules", "opl-packaged-peer-fixture"), { recursive: true });
  assert.match(verifyPackagedHostStartup({ resourcesDir }), /OPL_PACKAGED_HOST_READY/);

  const saved = {
    ELECTRON_RUN_AS_NODE: process.env.ELECTRON_RUN_AS_NODE,
    NODE_PATH: process.env.NODE_PATH,
    NODE_OPTIONS: process.env.NODE_OPTIONS
  };
  await writeFile(path.join(host, "packaged-host-smoke.mjs"), [
    'import assert from "node:assert/strict";',
    'assert.equal(process.env.ELECTRON_RUN_AS_NODE, "");',
    'assert.equal(process.env.NODE_PATH, "");',
    'assert.equal(process.env.NODE_OPTIONS, "");',
    'console.log("OPL_PACKAGED_HOST_READY");'
  ].join("\n"));
  process.env.ELECTRON_RUN_AS_NODE = "1";
  process.env.NODE_PATH = path.join(checkout, "node_modules");
  process.env.NODE_OPTIONS = "--require=/nonexistent/preload.cjs";
  try {
    assert.match(verifyPackagedHostStartup({ resourcesDir }), /OPL_PACKAGED_HOST_READY/);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  const realSmoke = await readFile(path.join(import.meta.dirname, "../../src/host/packaged-host-smoke.mjs"), "utf8");
  for (const key of ["HOME", "OPL_DATA_DIR", "OPL_STATE_DIR", "OPL_APP_OPL_BIN", "OPL_LINK_HOST_DATA_DIR"]) {
    assert.match(realSmoke, new RegExp(`\\b${key}:`), `packaged-host-smoke.mjs must isolate ${key}`);
  }
});

test("packaged desktop updater requires transitive dependencies inside its payload", async (t) => {
  const checkout = await mkdtemp(path.join(os.tmpdir(), "opl-packaged-updater-test-"));
  t.after(() => rm(checkout, { recursive: true, force: true }));
  const payload = path.join(checkout, "out", "app.asar.unpacked");
  async function dependency(base, name, dependencies = {}) {
    const directory = path.join(base, "node_modules", name);
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "package.json"), JSON.stringify({ name, version: "1.0.0", dependencies }));
  }
  await dependency(payload, "electron-updater", { "fs-extra": "1.0.0" });
  await dependency(checkout, "fs-extra");
  assert.throws(() => verifyDesktopUpdaterDependencies(payload), /outside the payload: fs-extra/);
  const missingTransitive = path.join(checkout, "missing-transitive");
  await dependency(missingTransitive, "electron-updater", { "fs-extra": "1.0.0" });
  await dependency(missingTransitive, "fs-extra", { universalify: "1.0.0" });
  assert.throws(() => verifyDesktopUpdaterDependencies(missingTransitive), /universalify/);
  await dependency(missingTransitive, "universalify");
  assert.doesNotThrow(() => verifyDesktopUpdaterDependencies(missingTransitive));
});

test("afterPack writes app-update.yml inside the single packaged app", async () => {
  const appOutDir = await mkdtemp(path.join(os.tmpdir(), "opl-app-update-hook-test-"));
  const appDir = path.join(appOutDir, "One Person Lab Preview.app");
  await mkdir(path.join(appDir, "Contents"), { recursive: true });

  const outputPath = writeAppUpdateConfig({
    appOutDir,
    platform: "darwin",
    builderConfig: { publish: { provider: "github", owner: "gaofeng21cn", repo: "opl-studio" } }
  });

  assert.equal(outputPath, path.join(appDir, "Contents", "Resources", "app-update.yml"));
  assert.equal(existsSync(outputPath), true);
  assert.equal(await readFile(outputPath, "utf8"), "provider: github\nowner: gaofeng21cn\nrepo: opl-studio\nupdaterCacheDirName: One Person Lab Preview\n");
  assert.equal(existsSync(path.join(appOutDir, "Contents", "Resources", "app-update.yml")), false);
});

test("afterPack rejects missing or ambiguous packaged apps", async () => {
  const emptyOutDir = await mkdtemp(path.join(os.tmpdir(), "opl-app-update-hook-empty-"));
  assert.throws(
    () => writeAppUpdateConfig({
      appOutDir: emptyOutDir,
      platform: "darwin",
      builderConfig: { publish: { provider: "github", owner: "gaofeng21cn", repo: "opl-studio" } }
    }),
    /exactly one top-level \.app/
  );

  const ambiguousOutDir = await mkdtemp(path.join(os.tmpdir(), "opl-app-update-hook-ambiguous-"));
  await mkdir(path.join(ambiguousOutDir, "First.app"));
  await mkdir(path.join(ambiguousOutDir, "Second.app"));
  assert.throws(
    () => writeAppUpdateConfig({
      appOutDir: ambiguousOutDir,
      platform: "darwin",
      builderConfig: { publish: { provider: "github", owner: "gaofeng21cn", repo: "opl-studio" } }
    }),
    /exactly one top-level \.app/
  );
});

test("macOS updater feed binds exact ZIP and DMG bytes and creates the compatibility metadata copy", async () => {
  const outRoot = await mkdtemp(path.join(os.tmpdir(), "opl-mac-feed-test-"));
  const zipName = "one-person-lab-preview-1.1.0-mac-arm64.zip";
  const dmgName = "one-person-lab-preview-1.1.0-mac-arm64.dmg";
  const zipBytes = Buffer.from("signed zip fixture");
  const dmgBytes = Buffer.from("signed dmg fixture");
  await mkdir(outRoot, { recursive: true });
  await writeFile(path.join(outRoot, zipName), zipBytes);
  await writeFile(path.join(outRoot, dmgName), dmgBytes);
  const sha512 = (value) => createHash("sha512").update(value).digest("base64");
  await writeFile(path.join(outRoot, "latest-mac.yml"), [
    "version: 1.1.0",
    "files:",
    `  - url: ${zipName}`,
    `    sha512: ${sha512(zipBytes)}`,
    `    size: ${zipBytes.length}`,
    `  - url: ${dmgName}`,
    `    sha512: ${sha512(dmgBytes)}`,
    `    size: ${dmgBytes.length}`,
    `path: ${zipName}`,
    `sha512: ${sha512(zipBytes)}`,
    "releaseDate: '2026-08-15T00:00:00.000Z'",
    ""
  ].join("\n"));

  const prepared = await prepareMacUpdateFeed({ outRoot });
  assert.equal(prepared.version, "1.1.0");
  assert.equal(prepared.compatibilityMetadataByteIdentical, true);
  const primary = await readFile(path.join(outRoot, "latest-mac.yml"));
  const compatibility = await readFile(path.join(outRoot, "latest-arm64-mac.yml"));
  assert.deepEqual(compatibility, primary);

  const validated = await validateMacUpdateFeed({ outRoot, expectedVersion: "1.1.0" });
  assert.deepEqual(validated.artifacts.map((entry) => entry.name), [zipName, dmgName]);
  assert.equal(parse(primary.toString()).version, validated.version);
});

test("macOS updater feed rejects metadata that does not match artifact bytes", async () => {
  const outRoot = await mkdtemp(path.join(os.tmpdir(), "opl-mac-feed-invalid-test-"));
  const artifact = "one-person-lab-preview-1.1.0-mac-arm64.zip";
  const dmg = "one-person-lab-preview-1.1.0-mac-arm64.dmg";
  const dmgBytes = Buffer.from("dmg bytes");
  await writeFile(path.join(outRoot, artifact), "changed bytes");
  await writeFile(path.join(outRoot, dmg), dmgBytes);
  const dmgSha512 = createHash("sha512").update(dmgBytes).digest("base64");
  await writeFile(path.join(outRoot, "latest-mac.yml"), [
    "version: 1.1.0",
    "files:",
    `  - url: ${artifact}`,
    "    sha512: invalid",
    "    size: 1",
    `  - url: ${dmg}`,
    `    sha512: ${dmgSha512}`,
    `    size: ${dmgBytes.length}`,
    `path: ${artifact}`,
    "sha512: invalid",
    ""
  ].join("\n"));
  await assert.rejects(
    validateMacUpdateFeed({ outRoot, expectedVersion: "1.1.0" }),
    /does not match update metadata/
  );
});

test("public macOS updater admission binds anonymous GitHub release bytes to the local feed", async () => {
  const outRoot = await mkdtemp(path.join(os.tmpdir(), "opl-public-mac-feed-test-"));
  const baseUrl = "https://github.com/gaofeng21cn/opl-studio/releases/download/v1.1.0/";
  const zipName = "one-person-lab-preview-1.1.0-mac-arm64.zip";
  const dmgName = "one-person-lab-preview-1.1.0-mac-arm64.dmg";
  const zipBytes = Buffer.from("public signed zip fixture");
  const dmgBytes = Buffer.from("public signed dmg fixture");
  const sha512 = (value) => createHash("sha512").update(value).digest("base64");
  const metadata = Buffer.from([
    "version: 1.1.0",
    "files:",
    `  - url: ${zipName}`,
    `    sha512: ${sha512(zipBytes)}`,
    `    size: ${zipBytes.length}`,
    `  - url: ${dmgName}`,
    `    sha512: ${sha512(dmgBytes)}`,
    `    size: ${dmgBytes.length}`,
    `path: ${zipName}`,
    `sha512: ${sha512(zipBytes)}`,
    ""
  ].join("\n"));
  const assets = new Map([
    [`${baseUrl}latest-mac.yml`, metadata],
    [`${baseUrl}latest-arm64-mac.yml`, metadata],
    [`${baseUrl}${zipName}`, zipBytes],
    [`${baseUrl}${dmgName}`, dmgBytes]
  ]);
  await writeFile(path.join(outRoot, "latest-mac.yml"), metadata);
  await writeFile(path.join(outRoot, "latest-arm64-mac.yml"), metadata);
  await writeFile(path.join(outRoot, zipName), zipBytes);
  await writeFile(path.join(outRoot, dmgName), dmgBytes);

  const fetchImpl = async (input) => {
    const bytes = assets.get(String(input));
    return bytes ? new Response(bytes) : new Response("not found", { status: 404 });
  };
  const result = await validateMacPublicUpdateFeed({
    outRoot,
    publicFeedUrl: baseUrl,
    expectedVersion: "1.1.0",
    fetchImpl
  });
  assert.equal(result.qualified, true);
  assert.equal(result.anonymousDownload, true);
  assert.deepEqual(result.artifacts.map((entry) => entry.name), [zipName, dmgName]);

  assets.set(`${baseUrl}${dmgName}`, Buffer.from("different public bytes"));
  await assert.rejects(
    validateMacPublicUpdateFeed({ outRoot, publicFeedUrl: baseUrl, expectedVersion: "1.1.0", fetchImpl }),
    /does not match the qualified local bytes/
  );
});

test("public macOS updater admission rejects non-canonical feed locations", async () => {
  await assert.rejects(
    validateMacPublicUpdateFeed({
      outRoot: "/tmp/unused",
      publicFeedUrl: "https://example.com/releases/v1/",
      fetchImpl: async () => new Response()
    }),
    /must use GitHub Releases/
  );
});

test("public feed qualification rejects credential-bearing URLs before fetching", async () => {
  const outRoot = await mkdtemp(path.join(os.tmpdir(), "opl-public-mac-feed-secret-test-"));
  let fetched = false;
  await assert.rejects(
    validateMacPublicUpdateFeed({
      outRoot,
      publicFeedUrl: "https://user:secret@github.com/gaofeng21cn/opl-studio/releases/download/v1/",
      fetchImpl: async () => {
        fetched = true;
        return new Response();
      }
    }),
    /must not contain credentials/
  );
  assert.equal(fetched, false);
});

test('prepublication update baseline excludes drafts, prereleases and newer or identical releases', async () => {
  const { selectPreviousUpdaterAsset } = await import('../../scripts/desktop/macos-distribution.mjs');
  const release = (version, overrides = {}) => ({ tag_name: `v${version}`, assets: [{ name: `one-person-lab-preview-${version}-mac-arm64.zip` }], ...overrides });
  const chosen = selectPreviousUpdaterAsset([
    release('0.1.16'), release('0.1.15'), release('0.1.14', { draft: true }),
    release('0.1.13'), release('0.1.12'), release('0.1.14', { prerelease: true })
  ], '0.1.15');
  assert.equal(chosen.version, '0.1.13');
  assert.equal(selectPreviousUpdaterAsset([release('0.1.15')], '0.1.15'), undefined);
});

test("updater qualification launch env strips NODE_OPTIONS and isolates Framework/Link daemons", () => {
  const env = updaterQualificationLaunchEnv({
    baseEnv: {
      PATH: "/usr/bin:/Users/builder/.local/bin",
      NODE_OPTIONS: '--max-old-space-size=8192 --require="/tmp/opl-macos-signing-fs.cjs"',
      NODE_PATH: "/tmp/custom-node-path",
      ELECTRON_RUN_AS_NODE: "1",
      OPL_DAEMON_BIN: "/Users/builder/.local/bin/opld"
    },
    homeRoot: "/tmp/updater-home",
    feedUrl: "http://127.0.0.1:41234/",
    stateRoot: "/tmp/updater-state",
    nodeExecutable: "/usr/local/bin/node"
  });
  assert.equal(env.HOME, "/tmp/updater-home");
  assert.equal(env.CODEX_HOME, path.join("/tmp/updater-home", ".codex"));
  assert.equal(env.OPL_DATA_DIR, path.join("/tmp/updater-home", "opl-data"));
  assert.equal(env.OPL_STATE_DIR, path.join("/tmp/updater-home", "opl-state"));
  assert.equal(env.OPL_LINK_HOST_DATA_DIR, path.join("/tmp/updater-home", ".opl-link-host"));
  assert.equal(env.OPL_DAEMON_AUTO_START, "0");
  assert.equal(env.OPL_APP_OPL_BIN, "/usr/bin/true");
  assert.equal(env.NODE_OPTIONS, undefined);
  assert.equal(env.NODE_PATH, undefined);
  assert.equal(env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(env.OPL_DAEMON_BIN, undefined);
});

test("buildSignedSuccessorFixtureFromBaseApp clones and re-signs a signed macOS App without electron-builder", async (t) => {
  if (process.platform !== "darwin") return;
  const workDir = await mkdtemp(path.join(os.tmpdir(), "opl-fast-successor-fixture-"));
  t.after(() => rm(workDir, { recursive: true, force: true }));

  const baseApp = path.join(workDir, "base", "One Person Lab.app");
  const contents = path.join(baseApp, "Contents");
  const macosDir = path.join(contents, "MacOS");
  const resourcesDir = path.join(contents, "Resources");
  await mkdir(macosDir, { recursive: true });
  await mkdir(resourcesDir, { recursive: true });
  await writeFile(path.join(contents, "Info.plist"), [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    '  <key>CFBundleExecutable</key><string>One Person Lab</string>',
    '  <key>CFBundleIdentifier</key><string>cn.onepersonlab.opl.test</string>',
    '  <key>CFBundleName</key><string>One Person Lab</string>',
    '  <key>CFBundleShortVersionString</key><string>26.12.291</string>',
    '  <key>CFBundleVersion</key><string>26.12.291</string>',
    '</dict></plist>',
    '',
  ].join("\n"));
  await cp("/bin/echo", path.join(macosDir, "One Person Lab"));
  await writeFile(path.join(resourcesDir, "sample.txt"), "hello-opl\n");
  await writeFile(path.join(resourcesDir, "app-update.yml"), "provider: github\nowner: gaofeng21cn\nrepo: one-person-lab-app\n");
  // Sign baseApp with ad-hoc identity for deterministic offline testability.
  const baseSign = spawnSync("/usr/bin/codesign", ["--force", "--sign", "-", "--timestamp=none", baseApp], { encoding: "utf8" });
  assert.equal(baseSign.status, 0, baseSign.stderr);

  const output = path.join(workDir, "target-feed");
  const built = await buildSignedSuccessorFixtureFromBaseApp({
    baseAppPath: baseApp,
    output,
    version: "26.12.292",
    productName: "One Person Lab",
    architecture: "arm64",
    signingIdentity: "-",
  });
  assert.equal(built.built, true);
  assert.equal(built.method, "cloned_base_app_outer_resign");
  assert.equal(path.basename(built.zipPath), "One-Person-Lab-26.12.292-mac-arm64.zip");

  // Original base bundle Info.plist remains unmodified.
  const basePlist = await readFile(path.join(contents, "Info.plist"), "utf8");
  assert.match(basePlist, /26\.12\.291/);

  // Unpack ZIP with ditto (just like qualifyLocalUpdater and Squirrel.Mac) and verify bumped plist + valid signature.
  const unpacked = path.join(workDir, "unpacked");
  await mkdir(unpacked, { recursive: true });
  const dittoRes = spawnSync("/usr/bin/ditto", ["-x", "-k", built.zipPath, unpacked], { encoding: "utf8" });
  assert.equal(dittoRes.status, 0, dittoRes.stderr);
  const unpackedApp = path.join(unpacked, "One Person Lab.app");
  const bumpedShort = spawnSync("/usr/bin/plutil", ["-extract", "CFBundleShortVersionString", "raw", path.join(unpackedApp, "Contents", "Info.plist")], { encoding: "utf8" });
  assert.equal(bumpedShort.stdout.trim(), "26.12.292");
  const bumpedVer = spawnSync("/usr/bin/plutil", ["-extract", "CFBundleVersion", "raw", path.join(unpackedApp, "Contents", "Info.plist")], { encoding: "utf8" });
  assert.equal(bumpedVer.stdout.trim(), "26.12.292");
  const verifyRes = spawnSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", unpackedApp], { encoding: "utf8" });
  assert.equal(verifyRes.status, 0, verifyRes.stderr);

  // Verify latest-mac.yml binds exact ZIP sha512 and size.
  const feed = parse(await readFile(built.metadataPath, "utf8"));
  const zipBytes = await readFile(built.zipPath);
  const expectedSha512 = createHash("sha512").update(zipBytes).digest("base64");
  assert.equal(feed.version, "26.12.292");
  assert.equal(feed.path, path.basename(built.zipPath));
  assert.equal(feed.sha512, expectedSha512);
  assert.equal(feed.files[0].url, path.basename(built.zipPath));
  assert.equal(feed.files[0].sha512, expectedSha512);
  assert.equal(feed.files[0].size, zipBytes.length);
});

test("buildSignedSuccessorFixtureFromBaseApp updates app.asar package version and ElectronAsarIntegrity", async (t) => {
  if (process.platform !== "darwin") return;
  const asar = (await import("@electron/asar")).default;
  const workDir = await mkdtemp(path.join(os.tmpdir(), "opl-fast-successor-asar-"));
  t.after(() => rm(workDir, { recursive: true, force: true }));

  const baseApp = path.join(workDir, "base", "One Person Lab.app");
  const contents = path.join(baseApp, "Contents");
  const macosDir = path.join(contents, "MacOS");
  const resourcesDir = path.join(contents, "Resources");
  await mkdir(macosDir, { recursive: true });
  await mkdir(resourcesDir, { recursive: true });

  const asarSource = path.join(workDir, "asar-src");
  await mkdir(asarSource, { recursive: true });
  await writeFile(path.join(asarSource, "package.json"), `${JSON.stringify({ name: "opl-studio", version: "26.12.591", main: "desktop/main.mjs" }, null, 2)}\n`);
  await writeFile(path.join(asarSource, "hello.txt"), "hello-asar\n");
  const baseAsarPath = path.join(resourcesDir, "app.asar");
  await asar.createPackageWithOptions(asarSource, baseAsarPath, { unpack: "package.json" });
  const baseHeaderSha = createHash("sha256").update(asar.getRawHeader(baseAsarPath).headerString, "utf8").digest("hex");

  await writeFile(path.join(contents, "Info.plist"), [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    '  <key>CFBundleExecutable</key><string>One Person Lab</string>',
    '  <key>CFBundleIdentifier</key><string>cn.onepersonlab.opl.test</string>',
    '  <key>CFBundleName</key><string>One Person Lab</string>',
    '  <key>CFBundleShortVersionString</key><string>26.12.591</string>',
    '  <key>CFBundleVersion</key><string>26.12.591</string>',
    '  <key>ElectronAsarIntegrity</key><dict>',
    '    <key>Resources/app.asar</key><dict>',
    '      <key>algorithm</key><string>SHA256</string>',
    `      <key>hash</key><string>${baseHeaderSha}</string>`,
    '    </dict>',
    '  </dict>',
    '</dict></plist>',
    ''
  ].join("\n"));
  await cp("/bin/echo", path.join(macosDir, "One Person Lab"));
  await writeFile(path.join(resourcesDir, "app-update.yml"), "provider: github\nowner: gaofeng21cn\nrepo: one-person-lab-app\n");
  const baseSign = spawnSync("/usr/bin/codesign", ["--force", "--sign", "-", "--timestamp=none", baseApp], { encoding: "utf8" });
  assert.equal(baseSign.status, 0, baseSign.stderr);

  const output = path.join(workDir, "target-feed");
  const built = await buildSignedSuccessorFixtureFromBaseApp({
    baseAppPath: baseApp,
    output,
    version: "26.12.592",
    productName: "One Person Lab",
    architecture: "arm64",
    signingIdentity: "-"
  });
  assert.equal(built.built, true);

  const unpacked = path.join(workDir, "unpacked");
  await mkdir(unpacked, { recursive: true });
  const dittoRes = spawnSync("/usr/bin/ditto", ["-x", "-k", built.zipPath, unpacked], { encoding: "utf8" });
  assert.equal(dittoRes.status, 0, dittoRes.stderr);
  const unpackedApp = path.join(unpacked, "One Person Lab.app");
  const targetAsarPath = path.join(unpackedApp, "Contents", "Resources", "app.asar");
  const targetUnpackedPkg = JSON.parse(await readFile(path.join(unpackedApp, "Contents", "Resources", "app.asar.unpacked", "package.json"), "utf8"));
  assert.equal(targetUnpackedPkg.version, "26.12.592");
  const parsedAsarHeader = asar.getRawHeader(targetAsarPath);
  const expectedTargetHeaderSha = createHash("sha256").update(parsedAsarHeader.headerString, "utf8").digest("hex");
  const plistHash = spawnSync("/usr/libexec/PlistBuddy", ["-c", "Print :ElectronAsarIntegrity:Resources/app.asar:hash", path.join(unpackedApp, "Contents", "Info.plist")], { encoding: "utf8" });
  assert.equal(plistHash.status, 0, plistHash.stderr);
  assert.equal(plistHash.stdout.trim(), expectedTargetHeaderSha);
  assert.equal(asar.extractFile(targetAsarPath, "hello.txt").toString("utf8"), "hello-asar\n");
});
