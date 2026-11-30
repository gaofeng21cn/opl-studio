import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildLocalDockerImage, resolveDockerBuildInputs } from "./resolve-build-inputs.mjs";
import { requireLinuxArm64Image } from "./docker-image-platform.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
const defaultName = `opl-studio-android-${version}-linux-arm64.tar.gz`;

function option(name, fallback) {
  const index = process.argv.indexOf(name);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} requires a value`);
  return value;
}

function requireCleanStudioSource() {
  const status = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], {
    cwd: root,
    encoding: "utf8"
  });
  if (status.trim()) throw new Error("Android rootfs builds require committed, clean OPL Studio source.");
}

function verifyRootfsArchive(file) {
  const entries = JSON.parse(execFileSync("python3", ["-c", `
import json, pathlib, sys, tarfile
names = []
with tarfile.open(sys.argv[1], 'r:gz') as source:
    for entry in source.getmembers():
        name = pathlib.PurePosixPath(entry.name)
        if name.is_absolute() or '..' in name.parts:
            raise SystemExit('Archive contains a path outside rootfs')
        if not (entry.isfile() or entry.isdir() or entry.issym()):
            raise SystemExit('Archive contains an unsupported filesystem entry')
        if entry.islnk():
            raise SystemExit('Archive contains a hard link')
        if entry.issym():
            link = pathlib.PurePosixPath(entry.linkname)
            depth = 0 if link.is_absolute() else len(name.parent.parts)
            for part in link.parts:
                if part in ('', '.', '/'):
                    continue
                if part == '..':
                    depth -= 1
                    if depth < 0: raise SystemExit('Archive contains an escaping symbolic link')
                else:
                    depth += 1
        names.append(entry.name)
print(json.dumps(names))
`, file], { encoding: "utf8" }));
  for (const name of ["usr/local/bin/opl-android-studio", "usr/bin/node", "app/scripts/headless/run.mjs", "opt/codex/bin/codex", "etc/debian_version"]) {
    if (!entries.includes(name)) throw new Error(`Rootfs archive is missing ${name}.`);
  }
}

function exportRootfs(image, archive, manifest, inputs) {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), "opl-studio-android-rootfs-"));
  let container;
  const rawArchive = path.join(staging, "rootfs.tar");
  const normalizedArchive = path.join(staging, "rootfs-normalized.tar");
  try {
    const imageInfo = requireLinuxArm64Image(JSON.parse(execFileSync("docker", ["image", "inspect", image], { encoding: "utf8" })));
    container = execFileSync("docker", ["create", image], { encoding: "utf8" }).trim();
    execFileSync("docker", ["export", "--output", rawArchive, container]);
    execFileSync("python3", [path.join(root, "scripts/oci/normalize-android-rootfs.py"), rawArchive, normalizedArchive]);
    execFileSync("sh", ["-c", "gzip -n -c -- \"$1\" > \"$2\"", "sh", normalizedArchive, archive]);
    verifyRootfsArchive(archive);
    const archiveBytes = fs.statSync(archive).size;
    const sha256 = execFileSync("shasum", ["-a", "256", archive], { encoding: "utf8" }).trim().split(/\s+/)[0];
    const record = {
      schema: "opl_studio_android_runtime.v1",
      platform: "linux/arm64",
      artifact: { name: path.basename(archive), bytes: archiveBytes, sha256 },
      rootfsBytes: fs.statSync(rawArchive).size,
      studioVersion: version,
      studioCommit: inputs.sourceRevision,
      appCommit: inputs.appRef,
      frameworkCommit: inputs.frameworkRef,
      codexVersion: inputs.codexVersion,
      entrypoint: "/usr/local/bin/opl-android-studio",
      rootfsLayout: "Debian ARM64 root filesystem with OPL Studio, Framework, and Codex",
      hostBindings: { data: "/data", projects: "/projects" },
      loopback: { host: "127.0.0.1", configuredPort: 0, webuiPasswordRequired: true, sessionSecretRequired: true }
    };
    fs.writeFileSync(manifest, `${JSON.stringify(record, null, 2)}\n`, { flag: "wx" });
    console.log(JSON.stringify(record, null, 2));
  } finally {
    if (container) execFileSync("docker", ["rm", container], { stdio: "ignore" });
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

requireCleanStudioSource();
const archive = path.resolve(option("--output", path.join(os.tmpdir(), defaultName)));
const manifest = path.resolve(option("--manifest", `${archive}.json`));
const image = option("--image", "opl-studio-android-runtime:local");
if (fs.existsSync(archive) || fs.existsSync(manifest)) {
  throw new Error("Refusing to replace an existing Android rootfs artifact.");
}
const inputs = resolveDockerBuildInputs();
buildLocalDockerImage(image, inputs);
exportRootfs(image, archive, manifest, inputs);
