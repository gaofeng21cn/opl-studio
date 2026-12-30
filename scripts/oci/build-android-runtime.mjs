import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildLocalDockerImage, resolveDockerBuildInputs } from "./resolve-build-inputs.mjs";
import { requireLinuxArm64Image } from "./docker-image-platform.mjs";
import { stageAndroidFullSeed } from "./stage-android-full-seed.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;

function option(name, fallback) {
  const index = process.argv.indexOf(name);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} requires a value`);
  return value;
}

function hasFlag(name) {
  return process.argv.includes(name);
}

function requireCleanStudioSource() {
  const status = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], {
    cwd: root,
    encoding: "utf8"
  });
  if (status.trim()) throw new Error("Android rootfs builds require committed, clean OPL Studio source.");
}

function verifyRootfsArchive(file) {
  const output = execFileSync("python3", [
    path.join(root, "scripts/oci/verify-android-rootfs.py"), file, "--print-expanded-bytes"
  ], { encoding: "utf8" }).trim();
  const expandedBytes = Number(output);
  if (!Number.isSafeInteger(expandedBytes) || expandedBytes <= 0) {
    throw new Error("Rootfs verifier did not return a valid expanded archive size.");
  }
  return expandedBytes;
}

function sha256FileHex(file) {
  const hash = crypto.createHash("sha256");
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const fd = fs.openSync(file, "r");
  try {
    let bytesRead;
    while ((bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

export function createAndroidRuntimeManifest(archive, rootfsBytes, inputs, studioVersion = version) {
  const archiveBytes = fs.statSync(archive).size;
  const sha256 = sha256FileHex(archive);
  const compression = archive.endsWith(".tar.zst") || archive.endsWith(".zst") ? "zstd" : "gzip";
  return {
    schema: "opl_studio_android_runtime.v1",
    platform: "linux/arm64",
    compression,
    artifact: { name: path.basename(archive), bytes: archiveBytes, sha256 },
    rootfsBytes,
    studioVersion,
    studioCommit: inputs.sourceRevision,
    appCommit: inputs.appRef,
    frameworkCommit: inputs.frameworkRef,
    codexVersion: inputs.codexVersion,
    entrypoint: "/usr/local/bin/opl-android-studio",
    rootfsLayout: "Debian ARM64 root filesystem with OPL Studio, Framework, Codex, AGY, and Full official seed",
    hostBindings: { data: "/data", projects: "/projects" },
    loopback: { host: "127.0.0.1", configuredPort: 0, webuiPasswordRequired: true, sessionSecretRequired: true }
  };
}

function exportRootfs(image, archive, manifest, inputs, studioVersion = version, { format = "zst", zstdLevel = "19", zstdLong = "27" } = {}) {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), "opl-studio-android-rootfs-"));
  let container;
  const rawArchive = path.join(staging, "rootfs.tar");
  const normalizedArchive = path.join(staging, "rootfs-normalized.tar");
  try {
    requireLinuxArm64Image(JSON.parse(execFileSync("docker", ["image", "inspect", image], { encoding: "utf8" })));
    container = execFileSync("docker", ["create", image], { encoding: "utf8" }).trim();
    execFileSync("docker", ["export", "--output", rawArchive, container]);
    execFileSync("python3", [path.join(root, "scripts/oci/normalize-android-rootfs.py"), rawArchive, normalizedArchive]);
    if (format === "zst") {
      const longArg = zstdLong ? ` --long=${Number(zstdLong)}` : "";
      execFileSync("sh", ["-c", `zstd -T0 -${Number(zstdLevel)}${longArg} -q -c -- "$1" > "$2"`, "sh", normalizedArchive, archive]);
    } else {
      execFileSync("sh", ["-c", "gzip -n -c -- \"$1\" > \"$2\"", "sh", normalizedArchive, archive]);
    }
    const rootfsBytes = verifyRootfsArchive(archive);
    const record = createAndroidRuntimeManifest(archive, rootfsBytes, inputs, studioVersion);
    fs.writeFileSync(manifest, `${JSON.stringify(record, null, 2)}\n`, { flag: "wx" });
    console.log(JSON.stringify(record, null, 2));
  } finally {
    if (container) execFileSync("docker", ["rm", container], { stdio: "ignore" });
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  requireCleanStudioSource();
  const studioVersion = option("--version", version);
  const explicitOutput = option("--output", "");
  const formatOption = option("--format", explicitOutput.endsWith(".tar.gz") ? "gz" : "zst");
  if (!["zst", "gz"].includes(formatOption)) {
    throw new Error("--format must be zst or gz");
  }
  const zstdLevel = option("--zstd-level", "19");
  const zstdLong = option("--zstd-long", "27");
  const ext = formatOption === "zst" ? "tar.zst" : "tar.gz";
  const versionedDefault = `opl-studio-android-${studioVersion}-linux-arm64.${ext}`;
  const archive = path.resolve(explicitOutput || path.join(os.tmpdir(), versionedDefault));
  const manifest = path.resolve(option("--manifest", `${archive}.json`));
  const image = option("--image", "opl-studio-android-runtime:local");
  if (fs.existsSync(archive) || fs.existsSync(manifest)) {
    throw new Error("Refusing to replace an existing Android rootfs artifact.");
  }
  const inputs = resolveDockerBuildInputs();
  const skipFullSeed = hasFlag("--skip-full-seed");
  const seedStaging = skipFullSeed ? null : fs.mkdtempSync(path.join(os.tmpdir(), "opl-android-full-seed-"));
  try {
    if (seedStaging) {
      await stageAndroidFullSeed({ destinationDir: seedStaging, repoRoot: root });
      inputs.fullSeedDir = seedStaging;
    }
    buildLocalDockerImage(image, inputs);
    exportRootfs(image, archive, manifest, inputs, studioVersion, { format: formatOption, zstdLevel, zstdLong });
  } finally {
    if (seedStaging) fs.rmSync(seedStaging, { recursive: true, force: true });
  }
}
