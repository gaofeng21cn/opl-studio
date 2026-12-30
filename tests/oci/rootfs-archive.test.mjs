import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { createAndroidRuntimeManifest } from "../../scripts/oci/build-android-runtime.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const normalizer = path.join(root, "scripts/oci/normalize-android-rootfs.py");
const verifier = path.join(root, "scripts/oci/verify-android-rootfs.py");

function writeFixture(file, hardLinkTarget) {
  execFileSync("python3", ["-c", `
import io, sys, tarfile
with tarfile.open(sys.argv[1], "w") as archive:
    regular = tarfile.TarInfo("usr/bin/tool")
    regular.mode = 0o755
    regular.size = 4
    archive.addfile(regular, io.BytesIO(b"tool"))
    hardlink = tarfile.TarInfo("usr/bin/tool-alias")
    hardlink.type = tarfile.LNKTYPE
    hardlink.linkname = sys.argv[2]
    archive.addfile(hardlink)
    symlink = tarfile.TarInfo("usr/bin/tool-current")
    symlink.type = tarfile.SYMTYPE
    symlink.linkname = "tool"
    archive.addfile(symlink)
`, file, hardLinkTarget]);
}

test("Docker-export hard links to in-root regular files normalize into regular rootfs files", t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "opl-rootfs-normalize-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const source = path.join(directory, "source.tar");
  const normalized = path.join(directory, "normalized.tar");
  writeFixture(source, "usr/bin/tool");
  execFileSync("python3", [normalizer, source, normalized]);
  execFileSync("python3", ["-c", `
import sys, tarfile
with tarfile.open(sys.argv[1], "r:") as archive:
    entries = {entry.name: entry for entry in archive}
    alias = entries["usr/bin/tool-alias"]
    assert alias.isfile() and not alias.islnk()
    assert archive.extractfile(alias).read() == b"tool"
    assert entries["usr/bin/tool-current"].issym()
    assert entries["usr/bin/tool-current"].linkname == "tool"
`, normalized]);
});

test("rootfs normalizer rejects hard links outside rootfs and special files", t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "opl-rootfs-reject-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const source = path.join(directory, "source.tar");
  const normalized = path.join(directory, "normalized.tar");
  writeFixture(source, "../outside");
  assert.throws(() => execFileSync("python3", [normalizer, source, normalized]), /Hard link|outside rootfs/);
  execFileSync("python3", ["-c", `
import sys, tarfile
with tarfile.open(sys.argv[1], "w") as archive:
    device = tarfile.TarInfo("dev/unsafe")
    device.type = tarfile.CHRTYPE
    archive.addfile(device)
`, source]);
  assert.throws(() => execFileSync("python3", [normalizer, source, normalized]), /unsupported filesystem entry/);
});

test("rootfs verifier checks required paths without returning a full entry listing", t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "opl-rootfs-verify-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const valid = path.join(directory, "valid.tar.gz");
  execFileSync("python3", ["-c", `
import io, sys, tarfile
required = [
    "usr/local/bin/opl-android-studio", "usr/local/bin/node",
    "app/scripts/headless/run.mjs", "opt/codex/bin/codex",
    "etc/debian_version"
]
with tarfile.open(sys.argv[1], "w:gz") as archive:
    for name in required:
        entry = tarfile.TarInfo(name)
        entry.size = 1
        archive.addfile(entry, io.BytesIO(b"x"))
    link = tarfile.TarInfo("usr/local/bin/node-current")
    link.type = tarfile.SYMTYPE
    link.linkname = "node"
    archive.addfile(link)
`, valid]);
  const result = execFileSync("python3", [verifier, valid], { encoding: "utf8" });
  assert.equal(result, "");
  const expandedBytes = Number(execFileSync("python3", [verifier, valid, "--print-expanded-bytes"], { encoding: "utf8" }));
  const artifactBytes = fs.readFileSync(valid);
  const manifest = createAndroidRuntimeManifest(valid, expandedBytes, {
    sourceRevision: "1".repeat(40), appRef: "2".repeat(40), frameworkRef: "3".repeat(40), codexVersion: "1.2.3"
  });
  assert.equal(manifest.rootfsBytes, gunzipSync(artifactBytes).byteLength);
  assert.equal(manifest.artifact.bytes, artifactBytes.byteLength);
  assert.equal(manifest.artifact.sha256, createHash("sha256").update(artifactBytes).digest("hex"));
  const missing = path.join(directory, "missing.tar.gz");
  execFileSync("python3", ["-c", `
import io, sys, tarfile
entry = tarfile.TarInfo("usr/bin/node")
entry.size = 1
with tarfile.open(sys.argv[1], "w:gz") as archive:
    archive.addfile(entry, io.BytesIO(b"x"))
`, missing]);
  assert.throws(() => execFileSync("python3", [verifier, missing]), /Rootfs archive is missing/);
});

test("rootfs normalizer preserves AGY, pnpm-exe, wrtc, and LibreOffice wrapper while pruning heavy platform blobs and docs", t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "opl-rootfs-prune-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const source = path.join(directory, "source.tar");
  const normalized = path.join(directory, "normalized.tar");
  execFileSync("python3", ["-c", `
import io, sys, tarfile
files = [
    ("usr/local/bin/node", b"node"),
    ("usr/share/doc/pkg/README", b"doc"),
    ("usr/share/man/man1/ls.1", b"man"),
    ("usr/share/locale/fr/LC_MESSAGES/a.mo", b"fr"),
    ("usr/share/locale/zh_CN/LC_MESSAGES/a.mo", b"zh"),
    ("app/node_modules/pkg/index.js", b"js"),
    ("app/node_modules/pkg/README.md", b"readme"),
    ("app/node_modules/pkg/docs/guide.md", b"docs"),
    ("app/node_modules/yaml/dist/doc/anchors.js", b"yaml-doc"),
    ("app/node_modules/pkg/index.js.map", b"map"),
    ("app/node_modules/pkg/index.d.ts", b"dts"),
    ("app/node_modules/pkg/test/spec.js", b"test"),
    ("app/node_modules/pkg/prebuilds/darwin-arm64/addon.node", b"mac"),
    ("app/node_modules/pkg/prebuilds/linux-arm64/addon.node", b"arm64"),
    ("app/node_modules/@deepseek-ai/libreoffice-kit/dist/index.js", b"wrapper"),
    ("app/node_modules/@deepseek-ai/libreoffice-kit-linux-arm64-glibc/bin/dsoffice", b"heavy"),
    ("app/node_modules/sherpa-onnx-linux-arm64/libonnxruntime.so", b"onnx"),
    ("app/node_modules/@napi-rs/canvas-linux-arm64-gnu/skia.node", b"skia"),
    ("app/node_modules/@typescript/typescript-linux-arm64/lib/tsc", b"tsgo"),
    ("app/node_modules/@pnpm/exe.linux-arm64/pnpm", b"pnpm"),
    ("app/node_modules/pnpm/bin/pnpm.mjs", b"pnpm-mjs"),
    ("app/node_modules/pnpm/pnpm", b"pnpm-dup"),
    ("app/node_modules/@deepseek-ai/dsh-experimental-inspector/lib/x.js", b"insp"),
    ("app/node_modules/es-toolkit/dist/index.js", b"es"),
    ("app/node_modules/react-dom/index.js", b"rdom"),
    ("app/node_modules/mermaid/dist/mermaid.js", b"mermaid"),
    ("opt/opl-framework/runtime/tests/a.test.js", b"fwtest"),
    ("app/node_modules/@roamhq/wrtc-linux-arm64/wrtc.node", b"wrtc"),
    ("opt/codex/lib/node_modules/@openai/codex-linux-arm64/vendor/aarch64-unknown-linux-musl/codex-resources/voice/codex-voice-host", b"voice"),
    ("opt/agy/bin/agy", b"binary"),
]
with tarfile.open(sys.argv[1], "w") as archive:
    prebuilds_dir = tarfile.TarInfo("app/node_modules/pkg/prebuilds")
    prebuilds_dir.type = tarfile.DIRTYPE
    prebuilds_dir.mode = 0o755
    archive.addfile(prebuilds_dir)
    for name, body in files:
        entry = tarfile.TarInfo(name)
        entry.size = len(body)
        archive.addfile(entry, io.BytesIO(body))
    hl = tarfile.TarInfo("app/node_modules/pnpm/pn")
    hl.type = tarfile.LNKTYPE
    hl.linkname = "app/node_modules/@pnpm/exe.linux-arm64/pnpm"
    archive.addfile(hl)
`, source]);
  execFileSync("python3", [normalizer, source, normalized]);
  execFileSync("python3", ["-c", `
import sys, tarfile
with tarfile.open(sys.argv[1], "r:") as archive:
    names = set(archive.getnames())
    assert "usr/local/bin/node" in names
    assert "usr/share/locale/zh_CN/LC_MESSAGES/a.mo" in names
    assert "app/node_modules/pkg/index.js" in names
    assert "app/node_modules/yaml/dist/doc/anchors.js" in names
    assert "app/node_modules/pkg/prebuilds" in names
    assert "app/node_modules/pkg/prebuilds/linux-arm64/addon.node" in names
    assert "app/node_modules/pkg/prebuilds/darwin-arm64/addon.node" not in names
    assert "app/node_modules/@deepseek-ai/libreoffice-kit/dist/index.js" in names
    assert "app/node_modules/@pnpm/exe.linux-arm64/pnpm" in names
    assert "app/node_modules/pnpm/bin/pnpm.mjs" in names
    assert "app/node_modules/pnpm/pnpm" not in names
    assert "app/node_modules/pnpm/pn" not in names
    assert "app/node_modules/@deepseek-ai/dsh-experimental-inspector/lib/x.js" not in names
    assert "app/node_modules/es-toolkit/dist/index.js" not in names
    assert "app/node_modules/react-dom/index.js" not in names
    assert "app/node_modules/mermaid/dist/mermaid.js" not in names
    assert "opt/opl-framework/runtime/tests/a.test.js" not in names
    assert "app/node_modules/@roamhq/wrtc-linux-arm64/wrtc.node" in names
    assert "opt/agy/bin/agy" in names
    assert "usr/share/doc/pkg/README" not in names
    assert "usr/share/man/man1/ls.1" not in names
    assert "usr/share/locale/fr/LC_MESSAGES/a.mo" not in names
    assert "app/node_modules/pkg/README.md" not in names
    assert "app/node_modules/pkg/docs/guide.md" not in names
    assert "app/node_modules/pkg/index.js.map" not in names
    assert "app/node_modules/pkg/index.d.ts" not in names
    assert "app/node_modules/pkg/test/spec.js" not in names
    assert "app/node_modules/@deepseek-ai/libreoffice-kit-linux-arm64-glibc/bin/dsoffice" not in names
    assert "app/node_modules/sherpa-onnx-linux-arm64/libonnxruntime.so" not in names
    assert "app/node_modules/@napi-rs/canvas-linux-arm64-gnu/skia.node" not in names
    assert "app/node_modules/@typescript/typescript-linux-arm64/lib/tsc" not in names
    assert "opt/codex/lib/node_modules/@openai/codex-linux-arm64/vendor/aarch64-unknown-linux-musl/codex-resources/voice/codex-voice-host" not in names
`, normalized]);
});

test("rootfs verifier validates .tar.zst archives and manifest reports zstd compression", t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "opl-rootfs-zst-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const tarFile = path.join(directory, "valid.tar");
  const zstFile = path.join(directory, "valid.tar.zst");
  execFileSync("python3", ["-c", `
import io, sys, tarfile
required = [
    "usr/local/bin/opl-android-studio", "usr/local/bin/node",
    "app/scripts/headless/run.mjs", "opt/codex/bin/codex",
    "etc/debian_version"
]
with tarfile.open(sys.argv[1], "w") as archive:
    for name in required:
        entry = tarfile.TarInfo(name)
        entry.size = 1
        archive.addfile(entry, io.BytesIO(b"x"))
`, tarFile]);
  execFileSync("sh", ["-c", "zstd -19 --long=27 -q -c -- \"$1\" > \"$2\"", "sh", tarFile, zstFile]);
  const expandedBytes = Number(execFileSync("python3", [verifier, zstFile, "--print-expanded-bytes"], { encoding: "utf8" }));
  assert.equal(expandedBytes, fs.statSync(tarFile).size);
  const manifest = createAndroidRuntimeManifest(zstFile, expandedBytes, {
    sourceRevision: "1".repeat(40), appRef: "2".repeat(40), frameworkRef: "3".repeat(40), codexVersion: "1.2.3"
  });
  assert.equal(manifest.compression, "zstd");
  assert.equal(manifest.artifact.name, "valid.tar.zst");
});

test("rootfs normalizer prunes non-headless Python stdlib test/GUI packages and usr/local docs while preserving unittest and runtime stdlib", t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "opl-rootfs-py-prune-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const source = path.join(directory, "source.tar");
  const normalized = path.join(directory, "normalized.tar");
  execFileSync("python3", ["-c", `
import io, sys, tarfile
files = [
    ("usr/lib/python3.11/json/__init__.py", b"json"),
    ("usr/lib/python3.11/unittest/mock.py", b"mock"),
    ("usr/lib/python3.11/test/test_bigmem.py", b"dead-test"),
    ("usr/lib/python3.11/tkinter/__init__.py", b"dead-tk"),
    ("usr/lib/python3.11/idlelib/idle.py", b"dead-idle"),
    ("usr/lib/python3.11/turtledemo/__main__.py", b"dead-turtle"),
    ("usr/lib/python3.11/pydoc_data/topics.py", b"dead-pydoc"),
    ("usr/lib/python3.11/json/__pycache__/__init__.cpython-311.pyc", b"dead-pyc"),
    ("usr/local/include/node/v8.h", b"dead-header"),
    ("usr/local/share/man/man1/node.1", b"dead-man"),
    ("usr/local/lib/node_modules/npm/docs/content/commands/npm.md", b"dead-npm-doc"),
    ("usr/local/lib/node_modules/npm/bin/npm-cli.js", b"keep-npm-cli"),
]
with tarfile.open(sys.argv[1], "w") as archive:
    for name, body in files:
        entry = tarfile.TarInfo(name)
        entry.size = len(body)
        archive.addfile(entry, io.BytesIO(body))
`, source]);
  execFileSync("python3", [normalizer, source, normalized]);
  execFileSync("python3", ["-c", `
import sys, tarfile
with tarfile.open(sys.argv[1], "r:") as archive:
    names = set(archive.getnames())
    assert "usr/lib/python3.11/json/__init__.py" in names
    assert "usr/lib/python3.11/unittest/mock.py" in names
    assert "usr/local/lib/node_modules/npm/bin/npm-cli.js" in names
    assert "usr/lib/python3.11/test/test_bigmem.py" not in names
    assert "usr/lib/python3.11/tkinter/__init__.py" not in names
    assert "usr/lib/python3.11/idlelib/idle.py" not in names
    assert "usr/lib/python3.11/turtledemo/__main__.py" not in names
    assert "usr/lib/python3.11/pydoc_data/topics.py" not in names
    assert "usr/lib/python3.11/json/__pycache__/__init__.cpython-311.pyc" not in names
    assert "usr/local/include/node/v8.h" not in names
    assert "usr/local/share/man/man1/node.1" not in names
    assert "usr/local/lib/node_modules/npm/docs/content/commands/npm.md" not in names
`, normalized]);
});
