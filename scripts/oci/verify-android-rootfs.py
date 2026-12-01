import gzip
import pathlib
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


def verify(archive_path):
    seen = set()
    names = set()
    with tarfile.open(archive_path, "r:gz") as source:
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
    missing = REQUIRED_ENTRIES - seen
    if missing:
        raise ValueError(f"Rootfs archive is missing {', '.join(sorted(missing))}")

    expanded_bytes = 0
    with gzip.open(archive_path, "rb") as source:
        while chunk := source.read(1024 * 1024):
            expanded_bytes += len(chunk)
    return expanded_bytes


if __name__ == "__main__":
    if len(sys.argv) not in (2, 3) or (len(sys.argv) == 3 and sys.argv[2] != "--print-expanded-bytes"):
        raise SystemExit("usage: verify-android-rootfs.py <rootfs.tar.gz> [--print-expanded-bytes]")
    try:
        expanded_bytes = verify(sys.argv[1])
        if len(sys.argv) == 3:
            print(expanded_bytes)
    except (OSError, tarfile.TarError, ValueError) as error:
        raise SystemExit(str(error)) from error
