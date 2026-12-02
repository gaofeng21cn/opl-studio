import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildSharedPackageConsumerMap, classifyChangedDshPlugins, hasRuntimeManifestChange } from "./dsh-plugin-changes.mjs";
import { bumpDshPlugins } from "./bump-changed-dsh-plugins.mjs";
import { checkDshPluginVersionBumps } from "./check-plugin-version-bumps.mjs";

const realRoot = fileURLToPath(new URL("..", import.meta.url));

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function createFixtureRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opl-plugin-bump-fixture-"));
  const write = (rel, content) => {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, typeof content === "string" ? content : `${JSON.stringify(content, null, 2)}\n`);
  };
  write("packages/host-contracts/package.json", { name: "@gaofeng21cn/opl-host-contracts", version: "0.1.0", private: true });
  write("packages/host-contracts/src/index.ts", "export type Token = string;\n");
  write("packages/opl-plugin-ui-kit/package.json", {
    name: "@gaofeng21cn/opl-plugin-ui-kit",
    version: "0.1.1",
    private: false,
    publishConfig: { registry: "https://npm.pkg.github.com", access: "public" },
  });
  write("packages/opl-plugin-ui-kit/src/index.ts", "export const pill = 1;\n");
  write("packages/dsh-adapters/package.json", { name: "@gaofeng21cn/opl-dsh-adapters", version: "0.1.0", private: true });
  write("packages/dsh-adapters/ui-kit.ts", "export * from '@gaofeng21cn/opl-plugin-ui-kit';\n");

  const publishConfig = { registry: "https://npm.pkg.github.com", access: "public" };
  write("plugins/core/opl-host-core/package.json", {
    name: "@gaofeng21cn/opl-host-core",
    version: "0.1.10",
    engines: { node: ">=22.16.0", dsh: "0.2.3-alpha.3" },
    publishConfig,
  });
  write("plugins/core/opl-host-core/src/index.mjs", "import '@gaofeng21cn/opl-host-contracts';\nexport function apply() {}\n");

  write("plugins/extensions/opl-flow-workbench/package.json", {
    name: "@gaofeng21cn/opl-flow-workbench",
    version: "0.1.0",
    engines: { node: ">=22.19.0", dsh: "0.2.3-alpha.3" },
    publishConfig,
  });
  write("plugins/extensions/opl-flow-workbench/src/client/plugin.tsx", "import '@gaofeng21cn/opl-dsh-adapters/ui-kit';\nexport function apply() {}\n");

  write("plugins/channels/opl-channel-weixin/package.json", {
    name: "@gaofeng21cn/opl-channel-weixin",
    version: "0.3.0",
    engines: { node: ">=22.19.0", dsh: "0.2.3-alpha.3" },
    publishConfig,
  });
  write("plugins/channels/opl-channel-weixin/src/index.mjs", "export function apply() {}\n");

  write("package-lock.json", {
    name: "fixture",
    lockfileVersion: 3,
    packages: {
      "packages/opl-plugin-ui-kit": { version: "0.1.1" },
      "plugins/core/opl-host-core": { version: "0.1.10" },
      "plugins/extensions/opl-flow-workbench": { version: "0.1.0" },
      "plugins/channels/opl-channel-weixin": { version: "0.3.0" },
    },
  });

  git(dir, "init", "-b", "main");
  git(dir, "config", "user.name", "Fixture");
  git(dir, "config", "user.email", "fixture@example.com");
  git(dir, "add", ".");
  git(dir, "commit", "-m", "base");
  return { dir, write };
}

test("buildSharedPackageConsumerMap captures real transitive shared package consumers", () => {
  const map = buildSharedPackageConsumerMap(realRoot);
  const uiKitConsumers = map.get("@gaofeng21cn/opl-plugin-ui-kit")?.pluginIds;
  assert.ok(uiKitConsumers?.has("opl-studio-client"));
  assert.ok(uiKitConsumers?.has("opl-flow-workbench"));
  const kitConsumers = map.get("@gaofeng21cn/opl-host-kit")?.pluginIds;
  assert.ok(kitConsumers?.has("opl-host-core"));
  assert.ok(kitConsumers?.has("opl-codex-native"));
  assert.ok(!kitConsumers?.has("opl-channel-weixin"));
});

test("classifyChangedDshPlugins ignores tests/docs and propagates transitive package changes", () => {
  const { dir } = createFixtureRepo();
  try {
    const ignoreOnly = classifyChangedDshPlugins({
      root: dir,
      changedFiles: [
        "plugins/channels/opl-channel-weixin/README.md",
        "plugins/channels/opl-channel-weixin/tests/weixin.test.mjs",
        "plugins/core/opl-host-core/lib/index.mjs",
        "packages/host-contracts/src/foo.test.ts",
      ],
    });
    assert.deepEqual(ignoreOnly.affectedPlugins, []);
    assert.deepEqual(ignoreOnly.affectedSdks, []);

    const transitive = classifyChangedDshPlugins({
      root: dir,
      changedFiles: ["packages/opl-plugin-ui-kit/src/index.ts"],
    });
    assert.deepEqual(transitive.affectedPlugins.map((entry) => entry.id), ["opl-flow-workbench"]);
    assert.deepEqual(transitive.affectedPlugins[0].reasons, ["shared:opl-plugin-ui-kit"]);
    assert.deepEqual(transitive.affectedSdks.map((entry) => entry.id), ["opl-plugin-ui-kit"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("classifyChangedDshPlugins ignores source files whose diff only adds comments", () => {
  const { dir, write } = createFixtureRepo();
  try {
    git(dir, "checkout", "-b", "feat/comment-only");
    write("plugins/channels/opl-channel-weixin/src/index.mjs", "// explanatory comment\nexport function apply() {}\n");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "comment-only change");
    const result = classifyChangedDshPlugins({ root: dir, changedFiles: ["plugins/channels/opl-channel-weixin/src/index.mjs"], baseRef: "main" });
    assert.deepEqual(result.affectedPlugins, []);
    assert.deepEqual(result.affectedSdks, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("classifyChangedDshPlugins ignores trailing comments without ignoring nearby runtime changes", () => {
  const { dir, write } = createFixtureRepo();
  try {
    git(dir, "checkout", "-b", "feat/trailing-comment");
    write("plugins/channels/opl-channel-weixin/src/index.mjs", "export function apply() {} /* explanation */\n");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "trailing comment only");
    const result = classifyChangedDshPlugins({ root: dir, changedFiles: ["plugins/channels/opl-channel-weixin/src/index.mjs"], baseRef: "main" });
    assert.deepEqual(result.affectedPlugins, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("classifyChangedDshPlugins detects runtime edits beside trailing comments", () => {
  const { dir, write } = createFixtureRepo();
  try {
    git(dir, "checkout", "-b", "feat/comment-and-runtime");
    write("plugins/channels/opl-channel-weixin/src/index.mjs", "export function apply() { return 2; } /* explanation */\n");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "runtime and comment change");
    const result = classifyChangedDshPlugins({ root: dir, changedFiles: ["plugins/channels/opl-channel-weixin/src/index.mjs"], baseRef: "main" });
    assert.deepEqual(result.affectedPlugins.map(({ id }) => id), ["opl-channel-weixin"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("hasRuntimeManifestChange ignores non-runtime metadata and detects engines.dsh drift", () => {
  assert.equal(
    hasRuntimeManifestChange(
      { name: "a", version: "0.1.0", description: "old", engines: { dsh: "0.2.3-alpha.2" } },
      { name: "a", version: "0.1.0", description: "new", engines: { dsh: "0.2.3-alpha.2" } },
    ),
    false,
  );
  assert.equal(
    hasRuntimeManifestChange(
      { name: "a", version: "0.1.0", engines: { dsh: "0.2.3-alpha.2" } },
      { name: "a", version: "0.1.0", engines: { dsh: "0.2.3-alpha.3" } },
    ),
    true,
  );
});

test("documentation, tests, and comments require neither a version bump nor a lockfile edit", () => {
  const { dir, write } = createFixtureRepo();
  try {
    git(dir, "checkout", "-b", "docs/plugin-readme");
    write("plugins/channels/opl-channel-weixin/README.md", "Documentation update.\n");
    write("plugins/channels/opl-channel-weixin/src/docs/usage.txt", "Usage instructions.\n");
    write("plugins/channels/opl-channel-weixin/src/index.test.mjs", "export {};\n");
    write("plugins/channels/opl-channel-weixin/src/index.mjs", "export function apply() {} /* explanation */\n");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "docs, tests, and comments");

    const pullRequestCheck = checkDshPluginVersionBumps({ root: dir, baseRef: "main" });
    assert.equal(pullRequestCheck.ok, true);
    assert.equal(pullRequestCheck.checkedTargets, 0);
    assert.deepEqual(bumpDshPlugins({ root: dir, baseRef: "main", dryRun: true }).targets, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("checkDshPluginVersionBumps catches unbumped plugins and bumpDshPlugins repairs package.json and package-lock.json", () => {
  const { dir, write } = createFixtureRepo();
  try {
    git(dir, "checkout", "-b", "feat/change");
    write("packages/opl-plugin-ui-kit/src/index.ts", "export const pill = 2;\n");
    const manifestPath = path.join(dir, "plugins/channels/opl-channel-weixin/package.json");
    const wx = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    wx.engines.dsh = "0.2.3-alpha.4";
    write("plugins/channels/opl-channel-weixin/package.json", wx);
    git(dir, "add", ".");
    git(dir, "commit", "-m", "modify without bump");

    const failed = checkDshPluginVersionBumps({ root: dir, baseRef: "main" });
    assert.equal(failed.ok, false);
    assert.deepEqual(
      failed.unbumped.map((entry) => entry.id).sort(),
      ["opl-channel-weixin", "opl-flow-workbench", "opl-plugin-ui-kit"],
    );

    const bumped = bumpDshPlugins({ root: dir, baseRef: "main" });
    assert.equal(bumped.lockfileUpdated, true);
    assert.deepEqual(
      bumped.targets.map((entry) => `${entry.id}@${entry.nextVersion}`).sort(),
      ["opl-channel-weixin@0.3.1", "opl-flow-workbench@0.1.1", "opl-plugin-ui-kit@0.1.2"],
    );

    // Running bump again without --force is idempotent (already_bumped).
    const second = bumpDshPlugins({ root: dir, baseRef: "main" });
    assert.ok(second.targets.every((entry) => entry.status === "already_bumped"));

    git(dir, "add", ".");
    git(dir, "commit", "-m", "bump versions");

    const passed = checkDshPluginVersionBumps({ root: dir, baseRef: "main" });
    assert.equal(passed.ok, true);
    assert.deepEqual(passed.lockfileMismatches, []);
    assert.deepEqual(passed.unbumped, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
