import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { inc } from "semver";
import { initProfile, loadOptionalPatches } from "@deepseek-ai/dsh-app-boot";
import { runPluginCommand } from "@deepseek-ai/dsh-plugin-manager/operations";
import {
  checkRegistryUpdates,
  discoverPublishablePackages,
  ensureProfileNpmrc,
  inspectProfile,
  main as runDshProfilePluginsCli,
  packSourcePlugins,
  pruneSourcePluginCache,
  resolveBundledPnpm,
  resolveRegistryVersions,
  restartMacDesktopApp,
  updateRegistryPlugins
} from "./dsh-profile-plugins.mjs";
import { readDshBinding } from "./dsh-upstream.mjs";
import { mergePublicFeedIndex } from "./publish-dsh-plugin-feed.mjs";
import {
  DEFAULT_OPL_MIRROR_ORIGIN,
  checkRegistryUpdates as checkUpdatesFromHostKit,
  downloadVerifiedPluginTarball,
  parseChannelCompositionVersions,
  resolveOplMirrorOrigin,
  rewriteDshFeedUrlToMirror,
  updateRegistryPlugins as updatePluginsFromHostKit
} from "../packages/host-kit/src/profile-plugin-updates.mjs";
import { pruneSupersededProfileOverrides } from "../packages/host-kit/profile-boot-recovery.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const dshCohortVersion = readDshBinding({ repositoryRoot: root }).version;
const pnpmAvailable = spawnSync("pnpm", ["--version"], { encoding: "utf8" }).status === 0;

test("native DSH profile update boots Superagent and removal restores the bundled plugin", { skip: !pnpmAvailable }, async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "opl-profile-update-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const home = path.join(temp, "home");
  const anchor = path.join(root, "package.json");
  const baseline = createHash("sha256").update(await fs.readFile(anchor)).digest("hex");
  const run = (operation, packages) => {
    const result = spawnSync(process.execPath, [path.join(root, "scripts/dsh-profile-plugins.mjs"), operation,
      ...packages.flatMap(name => ["--package", name]), "--home", home,
      "--install-anchor", anchor, "--cache-root", path.join(temp, "cache")], { encoding: "utf8", timeout: 60000 });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const dir = path.join(home, "profiles/opl-studio");
  const legacyDir = path.join(temp, "legacy");
  await fs.mkdir(legacyDir);
  await fs.writeFile(path.join(legacyDir, "package.json"), JSON.stringify({ name: "@one-person-lab/opl-superagent", version: "0.1.0" }));
  initProfile(dir, []);
  const legacy = await runPluginCommand({ profile: "opl-studio", dir, installAnchor: anchor, home, cwd: temp }, ["add", legacyDir],
    { execution: "service", activateNewBundles: false, outputBytes: 16384 });
  assert.equal(legacy.exitCode, 0, legacy.output);
  await fs.writeFile(path.join(dir, "cordis.patch.yml"), '- id: opl-superagent\n  name: "@one-person-lab/opl-superagent"\n  disabled: false\n  config:\n    migratedSetting: "retained"\n- id: untouched\n  name: third-party-plugin\n  disabled: true\n');
  const installed = run("update-source", ["opl-superagent"]);
  assert.equal(installed.application, "restart-required");
  assert.deepEqual(installed.removedLegacyOverrides, ["@one-person-lab/opl-superagent"]);
  const migratedPatch = loadOptionalPatches("opl-studio", path.join(dir, "cordis.patch.yml"));
  assert.deepEqual(migratedPatch[0], { id: "opl-superagent", name: "@gaofeng21cn/opl-superagent", disabled: false, config: { migratedSetting: "retained" } });
  assert.deepEqual(migratedPatch[1], { id: "untouched", name: "third-party-plugin", disabled: true });
  assert.deepEqual(installed.overrides.map(entry => entry.name), ["@gaofeng21cn/opl-superagent"]);
  const profileManifest = JSON.parse(await fs.readFile(path.join(home, "profiles/opl-studio/package.json")));
  assert.deepEqual(Object.keys(profileManifest.dependencies), ["@gaofeng21cn/opl-superagent"]);
  const { bootOplStudioHost } = await import("../src/host/dsh/host.mjs");
  const transport = { initialized: false, on() {}, off() {}, createChannelCallbackAdapter: () => null,
    async listModels() { return { data: [{ id: "fixture", displayName: "Fixture" }] }; }, async start() { this.initialized = true; }, async stop() { this.initialized = false; } };
  const host = await bootOplStudioHost({ dshHome: home, workspaceRoot: temp, transport,
    webHost: "127.0.0.1", webPort: 0,
    opl: Object.fromEntries(["readState", "readInitialize", "readFullDrilldown", "readDomainDetailView", "readContribution", "executeAction"].map(name => [name, async () => ({})])) });
  try {
    const selected = host.context.pluginPackages.packageOf("@gaofeng21cn/opl-superagent",
      pathToFileURL(path.join(home, "profiles/opl-studio/package.json")).href);
    assert.ok(selected.dir.startsWith(home), selected.dir);
    const graph = host.core.readClientModuleGraph();
    assert.ok(graph.entries.some(entry => entry.id === "@gaofeng21cn/opl-superagent"),
      "the official client graph must discover a dsh.client package resolved from the native profile");
    assert.ok(!graph.entries.some(entry => entry.id.startsWith("@one-person-lab/")));
    assert.equal(host.context.oplSuperagent.read().executor, "codex");
    await host.context.oplSuperagent.start();
    const superagentUrl = host.context.oplSuperagent.read().url;
    const superagentEntry = await fetch(superagentUrl, { redirect: "manual" });
    const cookie = superagentEntry.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
    const response = await fetch(new URL("/orchestrator/api/state", superagentUrl), { headers: { "x-orchestrator-request": "1", cookie } });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).setup.problem.code, "repositoryUnset");
  } finally { await host.core.close(); }
  run("remove", ["@gaofeng21cn/opl-superagent"]);
  assert.deepEqual((await inspectProfile({ installAnchor: anchor, home })).overrides, []);
  assert.equal(createHash("sha256").update(await fs.readFile(anchor)).digest("hex"), baseline);
});

test("source plugin selection discovers publishable client packages and rejects unknown/duplicate packages", async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "opl-plugin-selection-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  assert.ok(discoverPublishablePackages({ sourceRoot: root }).includes("@gaofeng21cn/opl-studio-client"));
  assert.throws(() => packSourcePlugins(["../outside"], temp));
  assert.throws(() => packSourcePlugins(["opl-superagent", "@gaofeng21cn/opl-superagent"], temp));
  assert.throws(() => packSourcePlugins([], temp));
  assert.deepEqual(await fs.readdir(temp), []);
});

test("source plugin cache pruning retains only the active and newest tarballs per package and skips symlinks", async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "opl-plugin-cache-prune-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const pkg = "opl-superagent";
  const other = "opl-team-bots";
  const oldest = path.join(temp, `${pkg}-${"1".repeat(64)}.tgz`);
  const middle = path.join(temp, `${pkg}-${"2".repeat(64)}.tgz`);
  const active = path.join(temp, `${pkg}-${"3".repeat(64)}.tgz`);
  const otherArchive = path.join(temp, `${other}-${"4".repeat(64)}.tgz`);
  const outside = path.join(temp, "outside.tgz");
  const symlinkArchive = path.join(temp, `${pkg}-${"5".repeat(64)}.tgz`);
  for (const file of [oldest, middle, active, otherArchive, outside]) {
    await fs.writeFile(file, "tarball");
  }
  await fs.symlink(outside, symlinkArchive);
  await fs.utimes(oldest, 1000, 1000);
  await fs.utimes(middle, 2000, 2000);
  await fs.utimes(active, 3000, 3000);

  const removed = pruneSourcePluginCache(temp, pkg, active, 2);
  assert.deepEqual(removed, [oldest]);
  assert.deepEqual((await fs.readdir(temp)).sort(), [
    path.basename(middle),
    path.basename(active),
    path.basename(symlinkArchive),
    path.basename(otherArchive),
    "outside.tgz",
  ].sort());
});

test("registry authentication survives a later update without a new token", async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "opl-registry-npmrc-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const npmrcPath = path.join(temp, ".npmrc");
  await fs.writeFile(npmrcPath, "registry=https://registry.npmjs.org/\n@one-person-lab:registry=https://npm.pkg.github.com\n", { mode: 0o644 });
  ensureProfileNpmrc(temp, "test-token-value");
  ensureProfileNpmrc(temp);
  const npmrc = await fs.readFile(npmrcPath, "utf8");
  assert.ok(npmrc.includes("registry=https://registry.npmjs.org/"));
  assert.ok(npmrc.includes("@gaofeng21cn:registry=https://npm.pkg.github.com"));
  assert.ok(!npmrc.includes("@one-person-lab:registry="));
  assert.ok(npmrc.includes("//npm.pkg.github.com/:_authToken=test-token-value"));
  assert.equal((await fs.stat(npmrcPath)).mode & 0o777, 0o600);
});

test("registry resolution uses the selected carrier cohort and skips newer incompatible versions", async () => {
  const name = "@gaofeng21cn/opl-superagent";
  const currentVersion = JSON.parse(await fs.readFile(path.join(root, "plugins/extensions/opl-superagent/package.json"))).version;
  const incompatibleVersion = inc(currentVersion, "patch");
  const queries = [];
  const view = async (_dir, spec) => {
    queries.push(spec);
    const answer = spec === name ? ["0.1.0", incompatibleVersion, currentVersion, "0.2.0"] : {
      name, version: spec.split("@").at(-1),
      engines: { dsh: spec.endsWith(incompatibleVersion) ? ">=9.0.0" : dshCohortVersion }
    };
    return { exitCode: 0, timedOut: false, stdout: JSON.stringify(answer), stderr: "" };
  };
  const result = await resolveRegistryVersions([name], root, path.join(root, "package.json"), view);
  assert.deepEqual(result[name], { available: true, version: currentVersion });
  assert.deepEqual(queries, [name, `${name}@${incompatibleVersion}`, `${name}@${currentVersion}`]);
});

test("registry lookup failures remain failures instead of a successful no-update result", async () => {
  const name = "@gaofeng21cn/opl-superagent";
  const failure = async () => ({ exitCode: 1, timedOut: true, stdout: "", stderr: "" });
  const result = await resolveRegistryVersions([name], root, path.join(root, "package.json"), failure);
  assert.deepEqual(result[name], { available: false, reason: "timeout" });
  const malformed = async () => ({ exitCode: 0, timedOut: false, stdout: "invalid json", stderr: "" });
  assert.equal((await resolveRegistryVersions([name], root, path.join(root, "package.json"), malformed))[name].reason, "invalid_registry_response");
});

test("current and unavailable registry checks never create an unnecessary profile override", async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "opl-update-check-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const name = "@gaofeng21cn/opl-superagent";
  const installAnchor = path.join(root, "package.json");
  const currentVersion = JSON.parse(await fs.readFile(path.join(root, "plugins/extensions/opl-superagent/package.json"))).version;
  const view = async (_dir, spec) => ({ exitCode: 0, timedOut: false, stderr: "", stdout: JSON.stringify(spec === name
    ? [currentVersion] : { name, version: currentVersion, engines: { dsh: dshCohortVersion } }) });
  let installs = 0;
  const run = async () => { installs += 1; throw new Error("No install expected"); };
  const current = await updateRegistryPlugins({ installAnchor, home, names: [name], view, run });
  assert.equal(current.application, "current");
  const failed = await updateRegistryPlugins({ installAnchor, home, names: [name], run,
    view: async () => ({ exitCode: 1, timedOut: true, stdout: "", stderr: "" }) });
  assert.equal(failed.application, "update-check-failed");
  assert.equal(failed.failures[name], "timeout");
  assert.equal(installs, 0);
  assert.deepEqual((await inspectProfile({ installAnchor, home })).overrides, []);
});

test("registry update projection preserves each failed check while reporting compatible siblings", async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "opl-update-partial-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const good = "@gaofeng21cn/opl-superagent", bad = "@gaofeng21cn/opl-team-bots";
  const availableVersion = inc(JSON.parse(await fs.readFile(path.join(root, "plugins/extensions/opl-superagent/package.json"))).version, "patch");
  const projection = await checkRegistryUpdates({ installAnchor: path.join(root, "package.json"), home, names: [good, bad],
    view: async (_dir, spec) => spec === bad ? { exitCode: 1, timedOut: true, stdout: "", stderr: "" }
      : { exitCode: 0, timedOut: false, stderr: "", stdout: JSON.stringify(spec === good ? [availableVersion]
        : { name: good, version: availableVersion, engines: { dsh: dshCohortVersion } }) } });
  assert.equal(projection.plugins[good].state, "update_available");
  assert.equal(projection.plugins[bad].state, "unavailable");
  assert.equal(projection.plugins[bad].reason, "timeout");
});

test("registry updates use the profile scope route without overriding npm's default registry", async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "opl-update-registry-routing-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const name = "@gaofeng21cn/opl-superagent";
  const installAnchor = path.join(root, "package.json");
  const currentVersion = JSON.parse(await fs.readFile(path.join(root, "plugins/extensions/opl-superagent/package.json"))).version;
  const nextVersion = inc(currentVersion, "patch");
  let managerArgs;
  let managerContext;
  await assert.rejects(updateRegistryPlugins({ installAnchor, home, names: [name],
    view: async (_dir, spec) => ({ exitCode: 0, timedOut: false, stderr: "", stdout: JSON.stringify(spec === name
      ? [currentVersion, nextVersion] : { name, version: nextVersion, engines: { dsh: dshCohortVersion } }) }),
    run: async (context, args) => { managerContext = context; managerArgs = args; return { exitCode: 1, timedOut: false, logPath: "fixture" }; }
  }), /Native DSH package operation failed/);
  assert.deepEqual(managerArgs, ["add", "--save-exact", `${name}@${nextVersion}`]);
  assert.equal(managerContext.profile, "opl-studio");
  assert.equal(managerContext.installAnchor, installAnchor);
  assert.equal(managerContext.cwd, process.cwd());
  assert.ok(managerContext.dir.startsWith(home));
});

test("public DSH plugin feed works without GitHub tokens, rejects tampered tarballs, and uses bundled pnpm", async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "opl-public-feed-update-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const home = path.join(temp, "dsh-home");
  const carrierDir = path.join(temp, "carrier");
  const bundledPnpmBin = path.join(carrierDir, "node_modules", "pnpm", "bin", "pnpm.mjs");
  await fs.mkdir(path.dirname(bundledPnpmBin), { recursive: true });
  await fs.writeFile(bundledPnpmBin, "// fixture bundled pnpm\n");
  const superagentManifest = JSON.parse(await fs.readFile(path.join(root, "plugins/extensions/opl-superagent/package.json"), "utf8"));
  const bootManifest = JSON.parse(await fs.readFile(path.join(root, "node_modules/@deepseek-ai/dsh-app-boot/package.json"), "utf8"));
  await fs.mkdir(path.join(carrierDir, "node_modules", "@gaofeng21cn", "opl-superagent"), { recursive: true });
  await fs.writeFile(path.join(carrierDir, "node_modules", "@gaofeng21cn", "opl-superagent", "package.json"), JSON.stringify(superagentManifest));
  await fs.mkdir(path.join(carrierDir, "node_modules", "@deepseek-ai", "dsh-app-boot"), { recursive: true });
  await fs.writeFile(path.join(carrierDir, "node_modules", "@deepseek-ai", "dsh-app-boot", "package.json"), JSON.stringify(bootManifest));
  const installAnchor = path.join(carrierDir, "package.json");
  await fs.writeFile(installAnchor, JSON.stringify({
    name: "opl-studio-carrier-fixture",
    version: "1.0.0",
    dependencies: { "@gaofeng21cn/opl-superagent": superagentManifest.version }
  }));

  const name = "@gaofeng21cn/opl-superagent";
  const bundled = resolveBundledPnpm(installAnchor);
  assert.equal(bundled.command, process.execPath);
  assert.equal(bundled.args?.[0], bundledPnpmBin);

  const nextVersion = inc(superagentManifest.version, "patch");
  const validBytes = Buffer.from("valid-plugin-tarball");
  const integrity = "sha512-" + createHash("sha512").update(validBytes).digest("base64");
  const feedUrl = "http://127.0.0.1:49999/dsh-plugin-index.json";
  const tarballUrl = `http://127.0.0.1:49999/opl-superagent-${nextVersion}.tgz`;
  const mergedFeed = mergePublicFeedIndex(null, [{
    dirName: "opl-superagent",
    name,
    version: nextVersion,
    engines: { dsh: dshCohortVersion },
    peerDependencies: {},
    assetName: `opl-superagent-${nextVersion}.tgz`,
    integrity
  }]);
  assert.equal(mergedFeed.schema, "opl_dsh_plugin_public_feed.v1");
  mergedFeed.plugins[name][0].tarballUrl = tarballUrl;

  let tampered = false;
  const fetchImpl = async (url) => {
    if (String(url) === feedUrl) return new Response(JSON.stringify(mergedFeed), { status: 200 });
    if (String(url) === tarballUrl) return new Response(tampered ? Buffer.from("tampered") : validBytes, { status: 200 });
    return new Response("not found", { status: 404 });
  };

  const checked = await checkRegistryUpdates({ installAnchor, home, names: [name], feedUrl, fetchImpl });
  assert.equal(checked.source, "public_feed");
  assert.equal(checked.plugins[name].state, "update_available");
  assert.equal(checked.plugins[name].available, nextVersion);

  tampered = true;
  const tamperedResult = await updateRegistryPlugins({
    installAnchor,
    home,
    names: [name],
    feedUrl,
    fetchImpl,
    run: async () => assert.fail("tampered tarball must not invoke pnpm")
  });
  assert.equal(tamperedResult.application, "update-check-failed");
  assert.equal(tamperedResult.failures[name], "integrity_mismatch");

  tampered = false;
  let capturedArgs;
  let capturedOptions;
  await assert.rejects(updateRegistryPlugins({
    installAnchor,
    home,
    names: [name],
    feedUrl,
    fetchImpl,
    run: async (_ctx, args, options) => {
      capturedArgs = args;
      capturedOptions = options;
      return { exitCode: 1, timedOut: false, logPath: "fixture" };
    }
  }), /Native DSH package operation failed/);
  assert.equal(capturedArgs[0], "add");
  assert.ok(capturedArgs[1].endsWith(".tgz"));
  assert.equal(capturedOptions.command, bundled.command);
  assert.deepEqual(capturedOptions.args, bundled.args);
});

test("update-source --link, reset preserving third-party overrides, and --changed local workflow", { skip: !pnpmAvailable }, async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "opl-profile-link-reset-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const home = path.join(temp, "home");
  const anchor = path.join(root, "package.json");
  const dir = path.join(home, "profiles/opl-studio");
  initProfile(dir, []);

  // Install a simulated third-party extension in the same profile.
  const thirdPartyDir = path.join(temp, "third-party-ext");
  await fs.mkdir(thirdPartyDir, { recursive: true });
  await fs.writeFile(path.join(thirdPartyDir, "package.json"), JSON.stringify({
    name: "@community/sample-dsh-plugin",
    version: "1.0.0"
  }));
  const addThirdParty = await runPluginCommand({ profile: "opl-studio", dir, installAnchor: anchor, home, cwd: temp }, ["add", thirdPartyDir],
    { execution: "service", activateNewBundles: false, outputBytes: 16384 });
  assert.equal(addThirdParty.exitCode, 0, addThirdParty.output);

  // Install @gaofeng21cn/opl-flow-workbench via link:<dir> --skip-build.
  let restartCalls = 0;
  await runDshProfilePluginsCli(
    ["update-source", "--package", "opl-flow-workbench", "--link", "--skip-build", "--restart", "--home", home, "--install-anchor", anchor],
    {
      sourceRoot: root,
      restartApp: async () => {
        restartCalls += 1;
        return { status: "relaunched", appPath: "/tmp/One Person Lab.app" };
      }
    }
  );
  assert.equal(restartCalls, 1);

  const profilePkg = JSON.parse(await fs.readFile(path.join(home, "profiles/opl-studio/package.json"), "utf8"));
  assert.ok(String(profilePkg.dependencies?.["@gaofeng21cn/opl-flow-workbench"] ?? "").startsWith("link:"), JSON.stringify(profilePkg.dependencies));
  assert.ok(profilePkg.dependencies?.["@community/sample-dsh-plugin"]);
  const afterLink = await inspectProfile({ installAnchor: anchor, home });
  assert.ok(afterLink.overrides.some(entry => entry.name === "@gaofeng21cn/opl-flow-workbench"));
  assert.ok(afterLink.overrides.some(entry => entry.name === "@community/sample-dsh-plugin"));

  // Reset should remove only first-party @gaofeng21cn/opl-* overrides and preserve third-party extensions.
  await runDshProfilePluginsCli(
    ["reset", "--restart", "--home", home, "--install-anchor", anchor],
    {
      sourceRoot: root,
      restartApp: async () => {
        restartCalls += 1;
        return { status: "relaunched", appPath: "/tmp/One Person Lab.app" };
      }
    }
  );
  assert.equal(restartCalls, 2);
  const afterReset = await inspectProfile({ installAnchor: anchor, home });
  assert.deepEqual(afterReset.overrides.map(entry => entry.name), ["@community/sample-dsh-plugin"]);
});

test("restartMacDesktopApp gracefully quits a running app without force kill and handles timeouts", async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "opl-restart-app-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const fakeApp = path.join(temp, "One Person Lab.app");
  await fs.mkdir(fakeApp, { recursive: true });

  // Case 1: App is running, exits cleanly after osascript quit, then open -a relaunches.
  let running = true;
  const commands = [];
  const relaunched = await restartMacDesktopApp({
    appPath: fakeApp,
    platform: "darwin",
    pollIntervalMs: 1,
    waitTimeoutMs: 500,
    sleep: async () => {},
    exec: (cmd, args) => {
      commands.push([cmd, ...args]);
      if (cmd === "pgrep") return { status: running ? 0 : 1, stdout: running ? "123\n" : "", stderr: "" };
      if (cmd === "osascript" && args[1]?.includes("to quit")) {
        running = false;
        return { status: 0, stdout: "", stderr: "" };
      }
      if (cmd === "open") return { status: 0, stdout: "", stderr: "" };
      return { status: 1, stdout: "", stderr: "" };
    }
  });
  assert.equal(relaunched.status, "relaunched");
  assert.ok(commands.some(entry => entry[0] === "osascript" && entry[2]?.includes("to quit")));
  assert.ok(commands.some(entry => entry[0] === "open" && entry[2] === fakeApp));
  assert.ok(!commands.some(entry => entry[0] === "kill"));

  // Case 2: App ignores quit past timeout -> stops cleanly with quit_timeout, never force kills.
  const timedOut = await restartMacDesktopApp({
    appPath: fakeApp,
    platform: "darwin",
    pollIntervalMs: 1,
    waitTimeoutMs: 5,
    sleep: async () => {},
    exec: (cmd) => (cmd === "pgrep" ? { status: 0, stdout: "123\n", stderr: "" } : { status: 0, stdout: "", stderr: "" })
  });
  assert.equal(timedOut.status, "quit_timeout");

  // Case 3: Non-macOS platform skips cleanly.
  const nonMac = await restartMacDesktopApp({ appPath: fakeApp, platform: "linux" });
  assert.equal(nonMac.status, "skipped");
  assert.equal(nonMac.reason, "unsupported_platform");
});

test("update-source --changed auto-selects modified plugin without touching real user home", { skip: !pnpmAvailable }, async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "opl-profile-changed-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const gitRepo = path.join(temp, "repo");
  const home = path.join(temp, "home");
  await fs.mkdir(path.join(gitRepo, "plugins/extensions/opl-flow-workbench/src/client"), { recursive: true });
  await fs.mkdir(path.join(gitRepo, "plugins/extensions/opl-flow-workbench/lib"), { recursive: true });
  await fs.writeFile(path.join(gitRepo, "plugins/extensions/opl-flow-workbench/package.json"), JSON.stringify({
    name: "@gaofeng21cn/opl-flow-workbench",
    version: "0.1.0",
    engines: { node: ">=22.19.0", dsh: dshCohortVersion },
    publishConfig: { registry: "https://npm.pkg.github.com", access: "public" }
  }, null, 2));
  await fs.writeFile(path.join(gitRepo, "plugins/extensions/opl-flow-workbench/src/client/plugin.tsx"), "export function apply() {}\n");
  await fs.writeFile(path.join(gitRepo, "plugins/extensions/opl-flow-workbench/lib/client.js"), "// built client\n");

  const runGit = (...args) => {
    const res = spawnSync("git", ["-C", gitRepo, ...args], { encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr || res.stdout);
  };
  runGit("init", "-b", "main");
  runGit("config", "user.name", "Fixture");
  runGit("config", "user.email", "fixture@example.com");
  runGit("add", ".");
  runGit("commit", "-m", "base");
  await fs.writeFile(path.join(gitRepo, "plugins/extensions/opl-flow-workbench/src/client/plugin.tsx"), "export function apply() { return 1; }\n");

  const anchor = path.join(root, "package.json");
  await runDshProfilePluginsCli(
    ["update-source", "--changed", "--base", "main", "--link", "--skip-build", "--home", home, "--install-anchor", anchor],
    { sourceRoot: gitRepo }
  );
  const after = await inspectProfile({ installAnchor: anchor, home });
  assert.deepEqual(after.overrides.map(entry => entry.name), ["@gaofeng21cn/opl-flow-workbench"]);
});

test("public DSH plugin feed and tarball download prefer mirror and Fail-Open on network error or integrity mismatch", async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "opl-dsh-mirror-fail-open-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));

  assert.equal(resolveOplMirrorOrigin({}), DEFAULT_OPL_MIRROR_ORIGIN);
  assert.equal(resolveOplMirrorOrigin({ OPL_MIRROR_BASE_URL: "off" }), null);
  assert.equal(
    rewriteDshFeedUrlToMirror(
      "https://github.com/gaofeng21cn/opl-studio/releases/download/dsh-plugins-latest/opl-superagent-0.1.9.tgz",
      "https://dl.medopl.com"
    ),
    "https://dl.medopl.com/dsh-plugins/opl-superagent-0.1.9.tgz"
  );
  assert.equal(rewriteDshFeedUrlToMirror("https://evil.example.com/a/b.tgz", "https://dl.medopl.com"), null);

  const home = path.join(temp, "home");
  const installAnchor = path.join(root, "package.json");
  const name = "@gaofeng21cn/opl-superagent";
  const currentVersion = JSON.parse(await fs.readFile(path.join(root, "plugins/extensions/opl-superagent/package.json"), "utf8")).version;
  const nextVersion = inc(currentVersion, "patch");
  const validBytes = Buffer.from("mirrored-dsh-plugin-tarball-bytes");
  const integrity = "sha512-" + createHash("sha512").update(validBytes).digest("base64");
  const assetName = `opl-superagent-${nextVersion}.tgz`;
  const githubTarballUrl = `https://github.com/gaofeng21cn/opl-studio/releases/download/dsh-plugins-latest/${assetName}`;
  const mirrorOrigin = "https://mirror.example.test";
  const mergedFeed = mergePublicFeedIndex(null, [{
    dirName: "opl-superagent",
    name,
    version: nextVersion,
    engines: { dsh: dshCohortVersion },
    peerDependencies: {},
    assetName,
    integrity
  }]);

  // 1. Mirror hits cleanly for both index and tarball.
  const hitUrls = [];
  const checkedHit = await checkUpdatesFromHostKit({
    installAnchor,
    home,
    names: [name],
    mirrorOrigin,
    fetchImpl: async (url) => {
      hitUrls.push(String(url));
      assert.equal(String(url), `${mirrorOrigin}/dsh-plugins/dsh-plugin-index.json`);
      return new Response(JSON.stringify(mergedFeed), { status: 200 });
    }
  });
  assert.equal(checkedHit.plugins[name].available, nextVersion);
  assert.deepEqual(hitUrls, [`${mirrorOrigin}/dsh-plugins/dsh-plugin-index.json`]);

  const hitTarballCalls = [];
  const dlHit = await downloadVerifiedPluginTarball({
    name,
    version: nextVersion,
    tarballUrl: githubTarballUrl,
    integrity,
    cacheDir: path.join(temp, "cache-hit"),
    mirrorOrigin,
    fetchImpl: async (url) => {
      hitTarballCalls.push(String(url));
      assert.equal(String(url), `${mirrorOrigin}/dsh-plugins/${assetName}`);
      return new Response(validBytes, { status: 200 });
    }
  });
  assert.deepEqual(await fs.readFile(dlHit), validBytes);
  assert.deepEqual(hitTarballCalls, [`${mirrorOrigin}/dsh-plugins/${assetName}`]);

  // 2. Mirror returns 502 on index and corrupted bytes on tarball -> Fail-Open to GitHub with strict sha512 verification.
  const fallbackUrls = [];
  const updateRes = await updatePluginsFromHostKit({
    installAnchor,
    home,
    names: [name],
    mirrorOrigin,
    fetchImpl: async (url) => {
      const s = String(url);
      fallbackUrls.push(s);
      if (s === `${mirrorOrigin}/dsh-plugins/dsh-plugin-index.json`) {
        return new Response("mirror index down", { status: 502 });
      }
      if (s === "https://github.com/gaofeng21cn/opl-studio/releases/download/dsh-plugins-latest/dsh-plugin-index.json") {
        return new Response(JSON.stringify(mergedFeed), { status: 200 });
      }
      if (s === `${mirrorOrigin}/dsh-plugins/${assetName}`) {
        return new Response(Buffer.from("corrupted-mirror-bytes"), { status: 200 });
      }
      if (s === githubTarballUrl) {
        return new Response(validBytes, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    },
    run: async (_ctx, args) => {
      assert.equal(args[0], "add");
      assert.deepEqual(await fs.readFile(args[1]), validBytes);
      return { exitCode: 1, timedOut: false, logPath: "fixture" };
    }
  }).catch((err) => err);
  assert.match(String(updateRes?.message ?? updateRes), /Native DSH package operation failed/);
  assert.deepEqual(fallbackUrls, [
    `${mirrorOrigin}/dsh-plugins/dsh-plugin-index.json`,
    "https://github.com/gaofeng21cn/opl-studio/releases/download/dsh-plugins-latest/dsh-plugin-index.json",
    `${mirrorOrigin}/dsh-plugins/${assetName}`,
    githubTarballUrl
  ]);
});

test("bundled plugin versions ahead of the public feed report current instead of no_compatible_version", async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "opl-feed-ahead-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const home = path.join(temp, "dsh-home");
  const carrierDir = path.join(temp, "carrier");
  const name = "@gaofeng21cn/opl-studio-client";
  const currentVersion = "0.1.28";
  const olderFeedVersion = "0.1.27";
  const bootManifest = JSON.parse(await fs.readFile(path.join(root, "node_modules/@deepseek-ai/dsh-app-boot/package.json"), "utf8"));
  const studioClientManifest = JSON.parse(await fs.readFile(path.join(root, "plugins/core/opl-studio-client/package.json"), "utf8"));
  await fs.mkdir(path.join(carrierDir, "node_modules", "@gaofeng21cn", "opl-studio-client"), { recursive: true });
  await fs.writeFile(path.join(carrierDir, "node_modules", "@gaofeng21cn", "opl-studio-client", "package.json"), JSON.stringify({
    ...studioClientManifest, name, version: currentVersion, engines: { dsh: dshCohortVersion }
  }));
  await fs.mkdir(path.join(carrierDir, "node_modules", "@deepseek-ai", "dsh-app-boot"), { recursive: true });
  await fs.writeFile(path.join(carrierDir, "node_modules", "@deepseek-ai", "dsh-app-boot", "package.json"), JSON.stringify(bootManifest));
  const installAnchor = path.join(carrierDir, "package.json");
  await fs.writeFile(installAnchor, JSON.stringify({
    name: "opl-studio-carrier-fixture", version: "1.0.0", dependencies: { [name]: currentVersion }
  }));
  const feedUrl = "http://127.0.0.1:49998/dsh-plugin-index.json";
  const olderBytes = Buffer.from("older-plugin-tarball");
  const olderIntegrity = "sha512-" + createHash("sha512").update(olderBytes).digest("base64");
  const feed = mergePublicFeedIndex(null, [{
    dirName: "opl-studio-client", name, version: olderFeedVersion,
    engines: { dsh: dshCohortVersion }, peerDependencies: {},
    assetName: `opl-studio-client-${olderFeedVersion}.tgz`, integrity: olderIntegrity
  }]);
  feed.plugins[name][0].tarballUrl = `http://127.0.0.1:49998/opl-studio-client-${olderFeedVersion}.tgz`;
  const checked = await checkUpdatesFromHostKit({
    installAnchor, home, names: [name], feedUrl,
    fetchImpl: async (url) => String(url) === feedUrl ? new Response(JSON.stringify(feed), { status: 200 }) : new Response("not found", { status: 404 })
  });
  assert.equal(checked.plugins[name].state, "current");
  assert.equal(checked.plugins[name].reason, undefined);
  assert.equal(checked.plugins[name].available, currentVersion);
});

test("pruneSupersededProfileOverrides removes older OPL overrides while keeping equal/newer and third-party packages", async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "opl-prune-overrides-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const carrierDir = path.join(temp, "carrier");
  const profileDir = path.join(temp, "profile");
  const pkgs = {
    "@gaofeng21cn/opl-codex-native": { bundled: "0.1.12", override: "0.1.11", keep: false },
    "@gaofeng21cn/opl-studio-client": { bundled: "0.1.30", override: "0.1.29", keep: false },
    "@gaofeng21cn/opl-runtime-status": { bundled: "0.1.8", override: "0.1.8", keep: true },
    "@gaofeng21cn/opl-superagent": { bundled: "0.1.10", override: "0.1.12", keep: true },
  };
  await fs.mkdir(carrierDir, { recursive: true });
  await fs.writeFile(path.join(carrierDir, "package.json"), JSON.stringify({ name: "carrier", version: "1.0.0" }));
  const profileDeps = { "community-dsh-notes": "file:/tmp/community-dsh-notes.tgz" };
  for (const [name, spec] of Object.entries(pkgs)) {
    const bundledPkgDir = path.join(carrierDir, "node_modules", ...name.split("/"));
    await fs.mkdir(bundledPkgDir, { recursive: true });
    await fs.writeFile(path.join(bundledPkgDir, "package.json"), JSON.stringify({ name, version: spec.bundled }));

    const profilePkgDir = path.join(profileDir, "node_modules", ...name.split("/"));
    await fs.mkdir(profilePkgDir, { recursive: true });
    await fs.writeFile(path.join(profilePkgDir, "package.json"), JSON.stringify({ name, version: spec.override }));
    profileDeps[name] = `file:/tmp/${name.replace("/", "-")}-${spec.override}.tgz`;
  }
  await fs.mkdir(path.join(profileDir, "node_modules", "community-dsh-notes"), { recursive: true });
  await fs.writeFile(path.join(profileDir, "node_modules", "community-dsh-notes", "package.json"), JSON.stringify({ name: "community-dsh-notes", version: "0.2.0" }));
  await fs.writeFile(path.join(profileDir, "package.json"), JSON.stringify({ name: "dsh-profile-opl-studio", private: true, dependencies: profileDeps }, null, 2));

  const pruned = pruneSupersededProfileOverrides(profileDir, path.join(carrierDir, "package.json"));
  assert.deepEqual(Object.keys(pruned).sort(), [
    "@gaofeng21cn/opl-codex-native",
    "@gaofeng21cn/opl-studio-client"
  ]);

  const updated = JSON.parse(await fs.readFile(path.join(profileDir, "package.json"), "utf8"));
  assert.equal(updated.dependencies["@gaofeng21cn/opl-codex-native"], undefined);
  assert.equal(updated.dependencies["@gaofeng21cn/opl-studio-client"], undefined);
  assert.ok(updated.dependencies["@gaofeng21cn/opl-runtime-status"]);
  assert.ok(updated.dependencies["@gaofeng21cn/opl-superagent"]);
  assert.ok(updated.dependencies["community-dsh-notes"]);

  await assert.rejects(() => fs.stat(path.join(profileDir, "node_modules", "@gaofeng21cn", "opl-codex-native")));
  await assert.rejects(() => fs.stat(path.join(profileDir, "node_modules", "@gaofeng21cn", "opl-studio-client")));
  assert.ok((await fs.stat(path.join(profileDir, "node_modules", "@gaofeng21cn", "opl-runtime-status"))).isDirectory());
  assert.ok((await fs.stat(path.join(profileDir, "node_modules", "@gaofeng21cn", "opl-superagent"))).isDirectory());
  assert.ok((await fs.stat(path.join(profileDir, "node_modules", "community-dsh-notes"))).isDirectory());
});

test("Stable vs Canary channel manifest pins Stable plugin upgrades to composition_id and enforces min_shell_abi", async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "opl-channel-manifest-pin-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  assert.deepEqual(
    parseChannelCompositionVersions("opl-studio-client-0.1.32+opl-agy-native-0.1.6"),
    {
      "@gaofeng21cn/opl-studio-client": "0.1.32",
      "@gaofeng21cn/opl-agy-native": "0.1.6"
    }
  );

  const home = path.join(temp, "dsh-home");
  const carrierDir = path.join(temp, "carrier");
  const name = "@gaofeng21cn/opl-studio-client";
  const bundledVersion = "0.1.31";
  const stableVersion = "0.1.32";
  const canaryVersion = "0.1.33";
  const bootManifest = JSON.parse(await fs.readFile(path.join(root, "node_modules/@deepseek-ai/dsh-app-boot/package.json"), "utf8"));
  const studioClientManifest = JSON.parse(await fs.readFile(path.join(root, "plugins/core/opl-studio-client/package.json"), "utf8"));
  await fs.mkdir(path.join(carrierDir, "node_modules", "@gaofeng21cn", "opl-studio-client"), { recursive: true });
  await fs.writeFile(path.join(carrierDir, "node_modules", "@gaofeng21cn", "opl-studio-client", "package.json"), JSON.stringify({
    ...studioClientManifest, name, version: bundledVersion, engines: { dsh: dshCohortVersion }
  }));
  await fs.mkdir(path.join(carrierDir, "node_modules", "@deepseek-ai", "dsh-app-boot"), { recursive: true });
  await fs.writeFile(path.join(carrierDir, "node_modules", "@deepseek-ai", "dsh-app-boot", "package.json"), JSON.stringify(bootManifest));
  const installAnchor = path.join(carrierDir, "package.json");
  await fs.writeFile(installAnchor, JSON.stringify({
    name: "opl-studio-carrier-fixture", version: "1.0.0", dependencies: { [name]: bundledVersion }
  }));

  const integrity = "sha512-" + createHash("sha512").update(Buffer.from("plugin")).digest("base64");
  const testOrigin = ["http:", "", "127.0.0.1:49997"].join("/");
  const feedUrl = `${testOrigin}/dsh-plugin-index.json`;
  const feed = mergePublicFeedIndex(null, [
    { dirName: "opl-studio-client", name, version: canaryVersion, engines: { dsh: dshCohortVersion }, peerDependencies: {}, assetName: `opl-studio-client-${canaryVersion}.tgz`, integrity },
    { dirName: "opl-studio-client", name, version: stableVersion, engines: { dsh: dshCohortVersion }, peerDependencies: {}, assetName: `opl-studio-client-${stableVersion}.tgz`, integrity }
  ]);
  feed.plugins[name][0].tarballUrl = `${testOrigin}/opl-studio-client-${canaryVersion}.tgz`;
  feed.plugins[name][1].tarballUrl = `${testOrigin}/opl-studio-client-${stableVersion}.tgz`;

  const makeChannelDoc = (channel, compositionId, minShellAbi = 1) => ({
    schema: "opl_channel_manifest.v1",
    channel,
    snapshot_id: `2026-12-06-${channel}`,
    published_at: "2026-12-06T09:00:00Z",
    min_shell_abi: minShellAbi,
    desktop_carrier: { display_version: "1.0.0" },
    opl_base: { version: "0.3.38", min_shell_abi: minShellAbi },
    dsh_plugins: { composition_id: compositionId },
    runtime_engines: { codex_cli: { version: "0.174.0" }, agy_cli: { version: "1.5.24" } },
    catalog_snapshot: { index_path: "/catalog/catalog-index.json" }
  });

  const stableManifestUrl = `${testOrigin}/channels/stable/manifest.json`;
  const canaryManifestUrl = `${testOrigin}/channels/canary/manifest.json`;

  const stableCheck = await checkUpdatesFromHostKit({
    installAnchor, home, names: [name], feedUrl, channel: "stable",
    channelManifestUrl: stableManifestUrl,
    fetchImpl: async (url) => {
      if (String(url).endsWith("/channels/stable/manifest.json")) {
        return new Response(JSON.stringify(makeChannelDoc("stable", `opl-studio-client-${stableVersion}`)), { status: 200 });
      }
      return new Response(JSON.stringify(feed), { status: 200 });
    }
  });
  assert.equal(stableCheck.channel, "stable");
  assert.equal(stableCheck.plugins[name].available, stableVersion);

  const canaryCheck = await checkUpdatesFromHostKit({
    installAnchor, home, names: [name], feedUrl, channel: "canary",
    channelManifestUrl: canaryManifestUrl,
    fetchImpl: async (url) => {
      if (String(url).endsWith("/channels/canary/manifest.json")) {
        return new Response(JSON.stringify(makeChannelDoc("canary", `opl-studio-client-${canaryVersion}`)), { status: 200 });
      }
      return new Response(JSON.stringify(feed), { status: 200 });
    }
  });
  assert.equal(canaryCheck.channel, "canary");
  assert.equal(canaryCheck.plugins[name].available, canaryVersion);

  const abiBlocked = await checkUpdatesFromHostKit({
    installAnchor, home, names: [name], feedUrl, channel: "stable",
    channelManifestUrl: stableManifestUrl,
    fetchImpl: async (url) => {
      if (String(url).endsWith("/channels/stable/manifest.json")) {
        return new Response(JSON.stringify(makeChannelDoc("stable", `opl-studio-client-${stableVersion}`, 2)), { status: 200 });
      }
      return new Response(JSON.stringify(feed), { status: 200 });
    }
  });
  assert.equal(abiBlocked.plugins[name].state, "unavailable");
  assert.equal(abiBlocked.plugins[name].reason, "shell_upgrade_required");
});
