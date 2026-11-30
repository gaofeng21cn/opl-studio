import copy
import pathlib
import sys
import tarfile


def validate_path(name):
    path = pathlib.PurePosixPath(name)
    if path.is_absolute() or ".." in path.parts:
        raise ValueError(f"Archive contains a path outside rootfs: {name}")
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
                raise ValueError(f"Archive contains an escaping symbolic link: {name}")
        else:
            depth += 1


def normalize(source_path, output_path):
    with tarfile.open(source_path, "r:") as source:
        entries = source.getmembers()
        by_name = {}
        for entry in entries:
            validate_path(entry.name)
            if entry.name in by_name:
                raise ValueError(f"Archive contains a duplicate path: {entry.name}")
            by_name[entry.name] = entry

        with tarfile.open(output_path, "w", format=tarfile.PAX_FORMAT) as output:
            for entry in entries:
                if entry.islnk():
                    link = validate_path(entry.linkname)
                    target = by_name.get(link.as_posix())
                    if target is None or not target.isfile():
                        raise ValueError(f"Hard link must target a regular file: {entry.name}")
                    regular_file = copy.copy(target)
                    regular_file.name = entry.name
                    regular_file.type = tarfile.REGTYPE
                    regular_file.linkname = ""
                    regular_file.size = target.size
                    with source.extractfile(target) as contents:
                        output.addfile(regular_file, contents)
                elif entry.isfile():
                    with source.extractfile(entry) as contents:
                        output.addfile(entry, contents)
                elif entry.isdir() or entry.issym():
                    if entry.issym():
                        validate_symlink(entry.name, entry.linkname)
                    output.addfile(entry)
                else:
                    raise ValueError(f"Archive contains an unsupported filesystem entry: {entry.name}")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("usage: normalize-android-rootfs.py <docker-export.tar> <normalized.tar>")
    try:
        normalize(sys.argv[1], sys.argv[2])
    except (OSError, tarfile.TarError, ValueError) as error:
        raise SystemExit(str(error)) from error
