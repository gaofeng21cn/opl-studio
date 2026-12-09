import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildLocalDockerImage, resolveCodexBuildSpec, resolveCodexPlatformArtifact } from "../../scripts/oci/resolve-build-inputs.mjs";

const root = path.resolve(import.meta.dirname, "../..");

test("Codex build input follows the Framework resolver's nested npm platform identity", () => {
  const resolution = {
    schema_version: "opl.resolved-dependency-releases.v1",
    dependencies: [{
      dependency_id: "codex-cli",
      platform: "linux",
      architecture: "arm64",
      version: "0.172.0",
      archive_sha256: "a".repeat(64),
      npm_integrity: "sha512-base-package-integrity",
      install_metadata: {
        npm: { version: "0.172.0" },
        npm_platform: {
          version: "0.172.0-linux-arm64",
          tarball_url: "https://registry.npmjs.org/@openai/codex/-/codex-0.172.0-linux-arm64.tgz",
          tarball_sha256: "b".repeat(64),
          npm_integrity: "sha512-YWJjZA=="
        }
      }
    }]
  };
  assert.equal(resolveCodexBuildSpec(resolution, "arm64"), "@openai/codex@0.172.0");
  assert.deepEqual(resolveCodexPlatformArtifact(resolution, "arm64"), {
    version: "0.172.0-linux-arm64",
    url: "https://registry.npmjs.org/@openai/codex/-/codex-0.172.0-linux-arm64.tgz",
    sha256: "b".repeat(64),
    integrity: "sha512-YWJjZA=="
  });
  assert.throws(() => resolveCodexBuildSpec(resolution, "x64"));
});

test("the local Docker command passes the resolved release inputs to the builder", { skip: process.platform === "win32" }, async (t) => {
  const bin = await mkdtemp(path.join(os.tmpdir(), "opl-local-build-test-"));
  t.after(() => rm(bin, { recursive: true, force: true }));
  const capture = path.join(bin, "args.json");
  await writeFile(path.join(bin, "docker"), `#!/usr/bin/env node
if (process.argv[2] === "info") console.log("aarch64");
else require("node:fs").writeFileSync(process.env.ARGUMENT_CAPTURE, JSON.stringify(process.argv.slice(2)));
`, { mode: 0o755 });
  const env = {
    ...process.env,
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    ARGUMENT_CAPTURE: capture,
    OPL_APP_REF: "a".repeat(40),
    OPL_FRAMEWORK_REF: "f".repeat(40),
    OPL_APP_IMAGE: "opl-local-build:test",
    OPL_CODEX_NPM_SPEC: "@openai/codex@1.2.3",
    OPL_AGY_VERSION: "1.0.0",
    OPL_AGY_ARCHIVE_URL: "https://dl.medopl.com/runtime-deps/agy-linux-arm64.tar.gz",
    OPL_AGY_PLATFORM_SHA256: "d".repeat(64),
    OPL_XBERG_VERSION: "0.2.0",
    OPL_XBERG_ARCHIVE_URL: "https://dl.medopl.com/runtime-deps/xberg-linux-arm64.tar.gz",
    OPL_XBERG_PLATFORM_SHA256: "e".repeat(64)
  };
  execFileSync("npm", ["run", "build:docker"], { cwd: root, env, stdio: "pipe" });
  const command = JSON.parse(await readFile(capture, "utf8"));
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  assert.deepEqual(command.slice(0, 5), ["build", "--platform", "linux/arm64", "--tag", env.OPL_APP_IMAGE]);
  const args = command.filter((_, index) => command[index - 1] === "--build-arg");
  for (const [key, value] of Object.entries({
    OPL_APP_REF: env.OPL_APP_REF,
    OPL_FRAMEWORK_REF: env.OPL_FRAMEWORK_REF,
    OPL_SOURCE_REVISION: commit,
    OPL_CODEX_NPM_SPEC: env.OPL_CODEX_NPM_SPEC,
    OPL_AGY_VERSION: env.OPL_AGY_VERSION,
    OPL_AGY_ARCHIVE_URL: env.OPL_AGY_ARCHIVE_URL,
    OPL_AGY_PLATFORM_SHA256: env.OPL_AGY_PLATFORM_SHA256,
    OPL_XBERG_VERSION: env.OPL_XBERG_VERSION,
    OPL_XBERG_ARCHIVE_URL: env.OPL_XBERG_ARCHIVE_URL,
    OPL_XBERG_PLATFORM_SHA256: env.OPL_XBERG_PLATFORM_SHA256
  })) assert.ok(args.includes(`${key}=${value}`), `missing build input ${key}`);
  const invalid = spawnSync("npm", ["run", "build:docker"], {
    cwd: root, env: { ...env, OPL_CODEX_NPM_SPEC: "@openai/codex@latest" }, encoding: "utf8"
  });
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /exact @openai\/codex version/);
});

test("the verified Codex ARM64 cache archive is staged only for its Docker build", { skip: process.platform === "win32" }, async (t) => {
  const bin = await mkdtemp(path.join(os.tmpdir(), "opl-local-build-frozen-test-"));
  t.after(() => rm(bin, { recursive: true, force: true }));
  const capture = path.join(bin, "args.json");
  const archive = path.join(bin, "codex-platform.tgz");
  const npmCacheArchive = path.join(bin, "npm-lock-cache.tar.gz");
  const bunArchive = path.join(bin, "bun-linux-aarch64.tgz");
  const npmCacheBytes = "verified lockfile npm cache";
  await writeFile(archive, "verified archive bytes");
  await writeFile(npmCacheArchive, npmCacheBytes);
  await writeFile(bunArchive, "verified bun archive bytes");
  await writeFile(path.join(bin, "shasum"), ["#!/bin/sh", "case \"$3\" in *bun-linux-aarch64.tgz) printf '97631ecfb616c248a4662599c555a59e2a18140a2ec1c0038a89bff08b815169  %s\\n' \"$3\" ;; *) /usr/bin/shasum \"$@\" ;; esac", ""].join("\n"), { mode: 0o755 });
  await writeFile(path.join(bin, "docker"), `#!/usr/bin/env node
const fs=require("node:fs");
const path=require("node:path");
if (process.argv[2] !== "build") process.exit(2);
const staged=path.join(${JSON.stringify(root)}, ".opl-frozen-inputs/codex-cli.tgz");
if (fs.readFileSync(staged, "utf8") !== "verified archive bytes") process.exit(3);
const npmCache=path.join(${JSON.stringify(root)}, ".opl-frozen-inputs/npm-lock-cache.tar.gz");
if (fs.readFileSync(npmCache, "utf8") !== ${JSON.stringify(npmCacheBytes)}) process.exit(4);
const bun=path.join(${JSON.stringify(root)}, ".opl-frozen-inputs/bun-linux-aarch64.tgz");
if (fs.readFileSync(bun, "utf8") !== "verified bun archive bytes") process.exit(5);
fs.writeFileSync(process.env.ARGUMENT_CAPTURE, JSON.stringify(process.argv.slice(2)));
`, { mode: 0o755 });
  const previousPath = process.env.PATH;
  const previousCapture = process.env.ARGUMENT_CAPTURE;
  const previousNpmCache = process.env.OPL_NPM_LOCK_CACHE_ARCHIVE;
  const previousBunArchive = process.env.OPL_BUN_LINUX_ARM64_ARCHIVE;
  process.env.PATH = `${bin}${path.delimiter}${previousPath}`;
  process.env.ARGUMENT_CAPTURE = capture;
  process.env.OPL_NPM_LOCK_CACHE_ARCHIVE = npmCacheArchive;
  process.env.OPL_BUN_LINUX_ARM64_ARCHIVE = bunArchive;
  try {
    buildLocalDockerImage("opl-android-runtime:test", {
      appRef: "a".repeat(40),
      frameworkRef: "f".repeat(40),
      sourceRevision: "c".repeat(40),
      platform: "linux/arm64",
      codexVersion: "0.172.0",
      codexSpec: "@openai/codex@0.172.0",
      codexPlatform: {
        version: "0.172.0-linux-arm64",
        sha256: "b".repeat(64),
        integrity: "sha512-YWJjZA=="
      },
      codexPlatformArchive: archive
    });
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    if (previousCapture === undefined) delete process.env.ARGUMENT_CAPTURE;
    else process.env.ARGUMENT_CAPTURE = previousCapture;
    if (previousNpmCache === undefined) delete process.env.OPL_NPM_LOCK_CACHE_ARCHIVE;
    else process.env.OPL_NPM_LOCK_CACHE_ARCHIVE = previousNpmCache;
    if (previousBunArchive === undefined) delete process.env.OPL_BUN_LINUX_ARM64_ARCHIVE;
    else process.env.OPL_BUN_LINUX_ARM64_ARCHIVE = previousBunArchive;
  }
  const command = JSON.parse(await readFile(capture, "utf8"));
  for (const value of [
    "OPL_CODEX_PLATFORM_VERSION=0.172.0-linux-arm64",
    `OPL_CODEX_PLATFORM_SHA256=${"b".repeat(64)}`,
    "OPL_CODEX_PLATFORM_INTEGRITY=sha512-YWJjZA==",
    `OPL_NPM_LOCK_CACHE_SHA256=${createHash("sha256").update(npmCacheBytes).digest("hex")}`,
    "OPL_BUN_LINUX_ARM64_SHA256=97631ecfb616c248a4662599c555a59e2a18140a2ec1c0038a89bff08b815169"
  ]) assert.ok(command.includes(value), `missing build input ${value}`);
  await assert.rejects(() => access(path.join(root, ".opl-frozen-inputs")));
});
