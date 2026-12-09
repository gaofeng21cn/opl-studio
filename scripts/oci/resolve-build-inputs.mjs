import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveAppRepoRoot } from "../resolve-app-repo-root.mjs";
import { validateAgyBuildInput } from "./agy-build-inputs.mjs";
import { validateXbergBuildInput } from "./xberg-build-inputs.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const exactCommit = /^[a-f0-9]{40}$/;
const bunLinuxArm64Sha256 = "97631ecfb616c248a4662599c555a59e2a18140a2ec1c0038a89bff08b815169";

function snapshot(repository, localRepo, revision, directory) {
  fs.mkdirSync(directory, { recursive: true });
  // The local clone may predate the Dockerfile pin.
  if (localRepo && fs.existsSync(path.join(localRepo, ".git"))
    && spawnSync("git", ["-C", localRepo, "cat-file", "-e", `${revision}^{commit}`]).status === 0) {
    const tar = `${directory}.tar`;
    execFileSync("git", ["-C", localRepo, "archive", "--format=tar", "--output", tar, revision]);
    execFileSync("tar", ["-xf", tar, "-C", directory]);
    fs.unlinkSync(tar);
    return;
  }
  execFileSync("git", ["init", "--quiet", directory]);
  execFileSync("git", ["-C", directory, "fetch", "--quiet", "--depth", "1", repository, revision]);
  execFileSync("git", ["-C", directory, "checkout", "--quiet", "--detach", "FETCH_HEAD"]);
}

function dockerfileArgument(dockerfile, name) {
  const declaration = dockerfile.split("\n").find(line => line.startsWith(`ARG ${name}=`));
  if (!declaration) throw new Error(`Dockerfile is missing the ${name} default`);
  return declaration.slice(`ARG ${name}=`.length);
}

function resolveRevision(ref, localRepo) {
  if (exactCommit.test(ref)) return ref;
  return execFileSync("git", ["-C", localRepo, "rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], { encoding: "utf8" }).trim();
}

function cachedArchivePath(url) {
  const cacheDir = process.env.OPL_DEPENDENCY_ARCHIVE_CACHE_DIR;
  if (!cacheDir) return undefined;
  const name = createHash("sha256").update(url).digest("hex");
  const file = path.join(cacheDir, `${name}.archive`);
  return fs.existsSync(file) ? file : undefined;
}

export function resolveCodexBuildSpec(resolution, architecture) {
  assert.equal(resolution?.schema_version, "opl.resolved-dependency-releases.v1");
  const runtime = resolution.dependencies?.find(value => value.dependency_id === "codex-cli");
  assert.ok(runtime, "Framework resolver did not return codex-cli");
  assert.equal(runtime.platform, "linux");
  assert.equal(runtime.architecture, architecture);
  assert.match(runtime.version, /^\d+\.\d+\.\d+$/);
  assert.equal(runtime.install_metadata?.npm?.version, runtime.version);
  assert.match(runtime.npm_integrity ?? "", /^sha512-/);
  assert.match(runtime.archive_sha256 ?? "", /^[a-f0-9]{64}$/);
  const platform = runtime.install_metadata?.npm_platform;
  assert.equal(platform?.version, `${runtime.version}-linux-${architecture}`);
  assert.match(platform?.npm_integrity ?? "", /^sha512-/);
  assert.match(platform?.tarball_sha256 ?? "", /^[a-f0-9]{64}$/);
  return `@openai/codex@${runtime.version}`;
}

export function resolveCodexPlatformArtifact(resolution, architecture) {
  const runtime = resolution?.dependencies?.find(value => value.dependency_id === "codex-cli");
  const platform = runtime?.install_metadata?.npm_platform;
  assert.equal(platform?.version, `${runtime?.version}-linux-${architecture}`);
  assert.match(platform?.tarball_url ?? "", /^https:\/\/registry\.npmjs\.org\//);
  assert.match(platform?.tarball_sha256 ?? "", /^[a-f0-9]{64}$/);
  assert.match(platform?.npm_integrity ?? "", /^sha512-[A-Za-z0-9+/]+=*$/);
  return {
    version: platform.version,
    url: platform.tarball_url,
    sha256: platform.tarball_sha256,
    integrity: platform.npm_integrity
  };
}

export function resolveDockerBuildInputs() {
  const dockerfile = fs.readFileSync(path.join(root, "Dockerfile"), "utf8");
  const commonGitDir = execFileSync("git", ["-C", root, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" }).trim();
  const siblingRoot = path.resolve(commonGitDir, "../..");
  let appRepo = process.env.OPL_APP_REPO_ROOT;
  if (!appRepo) {
    try {
      appRepo = resolveAppRepoRoot(root);
    } catch {
      // A standalone Studio checkout obtains the pinned source from the build repository.
      appRepo = path.join(siblingRoot, "one-person-lab-app");
    }
  }
  const frameworkRepo = process.env.OPL_FRAMEWORK_REPO_ROOT ?? path.join(siblingRoot, "one-person-lab");
  const appRef = resolveRevision(process.env.OPL_APP_REF ?? dockerfileArgument(dockerfile, "OPL_APP_REF"), appRepo);
  const frameworkRef = resolveRevision(process.env.OPL_FRAMEWORK_REF ?? dockerfileArgument(dockerfile, "OPL_FRAMEWORK_REF"), frameworkRepo);
  const sourceRevision = resolveRevision("HEAD", root);
  const dockerArch = execFileSync("docker", ["info", "--format", "{{.Architecture}}"], { encoding: "utf8" }).trim();
  const hostArchitecture = { aarch64: "arm64", arm64: "arm64", amd64: "x64", x86_64: "x64" }[dockerArch];
  assert.ok(hostArchitecture, `unsupported Docker architecture: ${dockerArch}`);
  const requestedPlatform = process.env.OPL_BUILD_PLATFORM;
  assert.ok(!requestedPlatform || ["linux/amd64", "linux/arm64"].includes(requestedPlatform), "unsupported OPL_BUILD_PLATFORM");
  const platform = requestedPlatform ?? (hostArchitecture === "x64" ? "linux/amd64" : "linux/arm64");
  const architecture = platform === "linux/amd64" ? "x64" : "arm64";
  let codexSpec = process.env.OPL_CODEX_NPM_SPEC;
  let codexPlatform;
  if (!codexSpec) {
    const staging = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "opl-studio-docker-inputs-")));
    try {
      const frameworkRoot = path.join(staging, "framework");
      snapshot(process.env.OPL_FRAMEWORK_REPOSITORY ?? dockerfileArgument(dockerfile, "OPL_FRAMEWORK_REPOSITORY"), frameworkRepo, frameworkRef, frameworkRoot);
      execFileSync("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], {
        cwd: frameworkRoot, stdio: "inherit", timeout: 5 * 60_000
      });
      execFileSync(process.execPath, [
        path.resolve(frameworkRoot, "scripts/resolve-dependency-releases.mjs"),
        "--dependency", "codex-cli", "--platform", "linux", "--arch", architecture,
        "--output", path.join(staging, "resolved-runtimes.json")
      ], { cwd: frameworkRoot, stdio: "inherit", timeout: 5 * 60_000 });
      const resolution = JSON.parse(fs.readFileSync(path.join(staging, "resolved-runtimes.json"), "utf8"));
      codexSpec = resolveCodexBuildSpec(resolution, architecture);
      codexPlatform = resolveCodexPlatformArtifact(resolution, architecture);
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }
  const match = /^@openai\/codex@(\d+\.\d+\.\d+)$/.exec(codexSpec);
  assert.ok(match, "OPL_CODEX_NPM_SPEC must be an exact @openai/codex version");
  const { OPL_AGY_VERSION, OPL_AGY_ARCHIVE_URL, OPL_AGY_PLATFORM_SHA256 } = process.env;
  const frozenAgy = fs.existsSync(path.join(root, ".opl-frozen-inputs", "agy-cli.tar.gz"));
  const override = { version: OPL_AGY_VERSION, url: OPL_AGY_ARCHIVE_URL, sha256: OPL_AGY_PLATFORM_SHA256 };
  const agyPlatform = frozenAgy || OPL_AGY_ARCHIVE_URL || OPL_AGY_PLATFORM_SHA256
    ? validateAgyBuildInput(override, { frozen: frozenAgy })
    : JSON.parse(execFileSync(process.execPath, [path.join(root, "scripts/oci/agy-build-inputs.mjs"), architecture], {
      encoding: "utf8", timeout: 10_000
    }));
  const { OPL_XBERG_VERSION, OPL_XBERG_ARCHIVE_URL, OPL_XBERG_PLATFORM_SHA256 } = process.env;
  const frozenXberg = fs.existsSync(path.join(root, ".opl-frozen-inputs", "xberg-cli.tar.gz"));
  const xbergOverride = { version: OPL_XBERG_VERSION, url: OPL_XBERG_ARCHIVE_URL, sha256: OPL_XBERG_PLATFORM_SHA256 };
  const xbergPlatform = frozenXberg || OPL_XBERG_ARCHIVE_URL || OPL_XBERG_PLATFORM_SHA256
    ? validateXbergBuildInput(xbergOverride, { frozen: frozenXberg })
    : JSON.parse(execFileSync(process.execPath, [path.join(root, "scripts/oci/xberg-build-inputs.mjs"), architecture], {
      encoding: "utf8", timeout: 15_000
    }));
  return {
    appRef, frameworkRef, sourceRevision, platform, codexVersion: match[1], codexSpec,
    agyPlatform,
    agyPlatformArchive: !frozenAgy && agyPlatform.url ? cachedArchivePath(agyPlatform.url) : undefined,
    xbergPlatform,
    xbergPlatformArchive: !frozenXberg && xbergPlatform.url ? cachedArchivePath(xbergPlatform.url) : undefined,
    codexPlatform,
    codexPlatformArchive: codexPlatform ? cachedArchivePath(codexPlatform.url) : undefined
  };
}

export function buildLocalDockerImage(image, inputs) {
  const repositoryArgs = ["OPL_APP_REPOSITORY", "OPL_FRAMEWORK_REPOSITORY"]
    .filter(name => process.env[name])
    .flatMap(name => ["--build-arg", name]);
  const frozenDirectory = path.join(root, ".opl-frozen-inputs");
  const frozenArchive = path.join(frozenDirectory, "codex-cli.tgz");
  const frozenAgyArchive = path.join(frozenDirectory, "agy-cli.tar.gz");
  const frozenXbergArchive = path.join(frozenDirectory, "xberg-cli.tar.gz");
  const frozenNpmCache = path.join(frozenDirectory, "npm-lock-cache.tar.gz");
  const frozenBunArchive = path.join(frozenDirectory, "bun-linux-aarch64.tgz");
  const frozenFullSeed = path.join(frozenDirectory, "catalog-seed");
  let stagedArchive = false;
  let stagedAgyArchive = false;
  let stagedXbergArchive = false;
  let stagedNpmCache = false;
  let stagedBunArchive = false;
  let stagedFullSeed = false;
  try {
    if (inputs.platform === "linux/arm64" && inputs.codexPlatformArchive && inputs.codexPlatform) {
      fs.mkdirSync(frozenDirectory, { recursive: true });
      if (fs.existsSync(frozenArchive)) throw new Error("Refusing to replace an existing frozen Codex ARM64 input.");
      fs.copyFileSync(inputs.codexPlatformArchive, frozenArchive, fs.constants.COPYFILE_EXCL);
      stagedArchive = true;
    }
    if (inputs.agyPlatformArchive && inputs.agyPlatform) {
      fs.mkdirSync(frozenDirectory, { recursive: true });
      fs.copyFileSync(inputs.agyPlatformArchive, frozenAgyArchive, fs.constants.COPYFILE_EXCL);
      stagedAgyArchive = true;
    }
    if (inputs.xbergPlatformArchive && inputs.xbergPlatform) {
      fs.mkdirSync(frozenDirectory, { recursive: true });
      fs.copyFileSync(inputs.xbergPlatformArchive, frozenXbergArchive, fs.constants.COPYFILE_EXCL);
      stagedXbergArchive = true;
    }
    const seedSourceDir = inputs.catalogSeedDir ?? inputs.fullSeedDir;
    if (seedSourceDir && fs.existsSync(seedSourceDir)) {
      fs.mkdirSync(frozenDirectory, { recursive: true });
      fs.rmSync(frozenFullSeed, { recursive: true, force: true });
      fs.cpSync(seedSourceDir, frozenFullSeed, { recursive: true });
      stagedFullSeed = true;
    }
    const npmCacheSource = process.env.OPL_NPM_LOCK_CACHE_ARCHIVE;
    let npmCacheArgs = [];
    if (npmCacheSource) {
      if (!fs.statSync(npmCacheSource).isFile()) throw new Error("OPL_NPM_LOCK_CACHE_ARCHIVE must name a regular file.");
      fs.mkdirSync(frozenDirectory, { recursive: true });
      if (fs.existsSync(frozenNpmCache)) throw new Error("Refusing to replace an existing frozen npm lock cache archive.");
      fs.copyFileSync(npmCacheSource, frozenNpmCache, fs.constants.COPYFILE_EXCL);
      stagedNpmCache = true;
      const digest = execFileSync("shasum", ["-a", "256", frozenNpmCache], { encoding: "utf8" }).trim().split(/\s+/)[0];
      npmCacheArgs = ["--build-arg", `OPL_NPM_LOCK_CACHE_SHA256=${digest}`];
    }
    const bunArchiveSource = process.env.OPL_BUN_LINUX_ARM64_ARCHIVE;
    let bunArchiveArgs = [];
    if (bunArchiveSource) {
      if (!fs.statSync(bunArchiveSource).isFile()) throw new Error("OPL_BUN_LINUX_ARM64_ARCHIVE must name a regular file.");
      fs.mkdirSync(frozenDirectory, { recursive: true });
      if (fs.existsSync(frozenBunArchive)) throw new Error("Refusing to replace an existing frozen Bun ARM64 input.");
      fs.copyFileSync(bunArchiveSource, frozenBunArchive, fs.constants.COPYFILE_EXCL);
      stagedBunArchive = true;
      const digest = execFileSync("shasum", ["-a", "256", frozenBunArchive], { encoding: "utf8" }).trim().slice(0, 64);
      if (digest !== bunLinuxArm64Sha256) throw new Error("The Bun Linux ARM64 archive does not match the pinned npm package digest.");
      bunArchiveArgs = ["--build-arg", `OPL_BUN_LINUX_ARM64_SHA256=${bunLinuxArm64Sha256}`];
    }
    const platformArgs = stagedArchive ? [
      ["OPL_CODEX_PLATFORM_VERSION", inputs.codexPlatform.version],
      ["OPL_CODEX_PLATFORM_SHA256", inputs.codexPlatform.sha256],
      ["OPL_CODEX_PLATFORM_INTEGRITY", inputs.codexPlatform.integrity]
    ].flatMap(([name, value]) => ["--build-arg", `${name}=${value}`]) : [];
    const agyArgs = inputs.agyPlatform ? [
      ["OPL_AGY_VERSION", inputs.agyPlatform.version],
      ["OPL_AGY_ARCHIVE_URL", inputs.agyPlatform.url],
      ["OPL_AGY_PLATFORM_SHA256", inputs.agyPlatform.sha256]
    ].filter(([, value]) => value).flatMap(([name, value]) => ["--build-arg", `${name}=${value}`]) : [];
    const xbergArgs = inputs.xbergPlatform ? [
      ["OPL_XBERG_VERSION", inputs.xbergPlatform.version],
      ["OPL_XBERG_ARCHIVE_URL", inputs.xbergPlatform.url],
      ["OPL_XBERG_PLATFORM_SHA256", inputs.xbergPlatform.sha256]
    ].filter(([, value]) => value).flatMap(([name, value]) => ["--build-arg", `${name}=${value}`]) : [];
    execFileSync("docker", [
      "build", "--platform", inputs.platform, "--tag", image,
      ...repositoryArgs,
      "--build-arg", `OPL_APP_REF=${inputs.appRef}`,
      "--build-arg", `OPL_FRAMEWORK_REF=${inputs.frameworkRef}`,
      "--build-arg", `OPL_SOURCE_REVISION=${inputs.sourceRevision}`,
      "--build-arg", `OPL_CODEX_PACKAGE_VERSION=${inputs.codexVersion}`,
      "--build-arg", `OPL_CODEX_NPM_SPEC=${inputs.codexSpec}`,
      ...platformArgs, ...agyArgs, ...xbergArgs, ...npmCacheArgs, ...bunArchiveArgs, "."
    ], { cwd: root, stdio: "inherit", timeout: 20 * 60_000 });
  } finally {
    if (stagedArchive) fs.rmSync(frozenArchive, { force: true });
    if (stagedAgyArchive) fs.rmSync(frozenAgyArchive, { force: true });
    if (stagedXbergArchive) fs.rmSync(frozenXbergArchive, { force: true });
    if (stagedNpmCache) fs.rmSync(frozenNpmCache, { force: true });
    if (stagedBunArchive) fs.rmSync(frozenBunArchive, { force: true });
    if (stagedFullSeed) fs.rmSync(frozenFullSeed, { recursive: true, force: true });
    try { fs.rmdirSync(frozenDirectory); } catch { /* Preserve any unrelated file in the ignored staging directory. */ }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildLocalDockerImage(process.env.OPL_APP_IMAGE ?? "one-person-lab-app:headless-candidate", resolveDockerBuildInputs());
}
