import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "../..");
const normalizer = path.join(root, "scripts/oci/normalize-android-rootfs.py");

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
