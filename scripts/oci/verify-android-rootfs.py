import gzip
import pathlib
import shutil
import subprocess
import sys
import tarfile


REQUIRED_ENTRIES = {
    "usr/local/bin/opl-android-studio",
    "usr/local/bin/node",
    "app/scripts/headless/run.mjs",
    "opt/codex/bin/codex",
    "etc/debian_version",
}


def validate_path(name):
    path = pathlib.PurePosixPath(name)
    if path.is_absolute() or ".." in path.parts:
        raise ValueError("Archive contains a path outside rootfs")
    return path


def validate_symlink(name, target):
    link = pathlib.PurePosixPath(target)
    depth = 0 if link.is_absolute() else len(pathlib.PurePosixPath(name).parent.parts)
    for part in link.parts:
        if part in ("", ".", "/"):
            continue
        if part == "..":
            depth -= 1
            if depth < 0:
                raise ValueError("Archive contains an escaping symbolic link")
        else:
            depth += 1


class _CountingStream:
    def __init__(self, wrapped):
        self._wrapped = wrapped
        self.total = 0

    def read(self, size=-1):
        chunk = self._wrapped.read(size)
        self.total += len(chunk)
        return chunk


def verify(archive_path):
    is_zstd = str(archive_path).endswith(".tar.zst") or str(archive_path).endswith(".zst")
    if is_zstd and not shutil.which("zstd"):
        raise ValueError("zstd binary is required to verify .tar.zst archives")

    seen = set()
    names = set()

    def scan_tar(stream_obj):
        with tarfile.open(fileobj=stream_obj, mode="r|") as source:
            for entry in source:
                validate_path(entry.name)
                if entry.name in names:
                    raise ValueError("Archive contains a duplicate path")
                names.add(entry.name)
                if not (entry.isfile() or entry.isdir() or entry.issym()):
                    raise ValueError("Archive contains an unsupported filesystem entry")
                if entry.islnk():
                    raise ValueError("Archive contains a hard link")
                if entry.issym():
                    validate_symlink(entry.name, entry.linkname)
                if entry.name in REQUIRED_ENTRIES:
                    seen.add(entry.name)

    if is_zstd:
        proc = subprocess.Popen(["zstd", "-dc", "--", str(archive_path)], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        counter = _CountingStream(proc.stdout)
        try:
            scan_tar(counter)
            while counter.read(1024 * 1024):
                pass
        finally:
            if proc.stdout:
                proc.stdout.close()
            stderr_msg = proc.stderr.read().decode("utf-8", "replace") if proc.stderr else ""
            if proc.stderr:
                proc.stderr.close()
            rc = proc.wait()
        if rc != 0:
            raise ValueError(f"zstd decompression failed ({rc}): {stderr_msg.strip()}")
        expanded_bytes = counter.total
    else:
        with gzip.open(archive_path, "rb") as gz_stream:
            counter = _CountingStream(gz_stream)
            scan_tar(counter)
            while counter.read(1024 * 1024):
                pass
        expanded_bytes = counter.total

    missing = REQUIRED_ENTRIES - seen
    if missing:
        raise ValueError(f"Rootfs archive is missing {', '.join(sorted(missing))}")
    return expanded_bytes


if __name__ == "__main__":
    if len(sys.argv) not in (2, 3) or (len(sys.argv) == 3 and sys.argv[2] != "--print-expanded-bytes"):
        raise SystemExit("usage: verify-android-rootfs.py <rootfs.tar.zst|rootfs.tar.gz> [--print-expanded-bytes]")
    try:
        expanded_bytes = verify(sys.argv[1])
        if len(sys.argv) == 3:
            print(expanded_bytes)
    except (OSError, tarfile.TarError, ValueError) as error:
        raise SystemExit(str(error)) from error
