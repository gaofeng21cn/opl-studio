import copy
import pathlib
import posixpath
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


PRUNED_PREFIXES = (
    "usr/share/doc/",
    "usr/share/man/",
    "usr/share/info/",
    "usr/share/lintian/",
    "var/lib/apt/lists/",
    "var/cache/apt/",
    "usr/include/",
    "opt/codex/lib/node_modules/@openai/codex-linux-arm64/vendor/aarch64-unknown-linux-musl/codex-resources/voice/",
)
NODE_MODULES_PREFIXES = (
    "app/node_modules/",
    "opt/opl-framework/runtime/node_modules/",
)
PRUNED_NODE_MODULE_DIRS = ("test", "tests", "__tests__")
PRUNED_PACKAGE_TOP_DIRS = (
    ".github",
    "example",
    "examples",
    "benchmark",
    "benchmarks",
    "demo",
    "demos",
    "website",
    "docs",
)
PRUNED_PACKAGE_PREFIXES = (
    "app/node_modules/@deepseek-ai/libreoffice-kit-",
    "app/node_modules/sherpa-onnx-",
    "app/node_modules/sherpa-onnx/",
    "app/node_modules/@napi-rs/canvas-",
    "app/node_modules/@napi-rs/canvas/",
    "app/node_modules/@typescript/typescript-",
)
PRUNED_DOC_BASENAMES = ("readme", "changelog", "changes", "history", "contributing", "authors")
KEEP_LOCALES = ("en", "zh", "locale.alias")


def should_prune(name, is_dir):
    normalized = name[2:] if name.startswith("./") else name
    if normalized == ".dockerenv":
        return True
    for prefix in PRUNED_PREFIXES:
        base = prefix.rstrip("/")
        if normalized == base or normalized.startswith(prefix):
            return not (is_dir and normalized == base)
    if normalized.startswith("usr/share/locale/"):
        remainder = normalized[len("usr/share/locale/"):]
        head = remainder.split("/", 1)[0]
        if head and not any(head == k or head.startswith(k + "_") or head.startswith(k + "-") or head.startswith(k + "@") for k in KEEP_LOCALES):
            return True
    if normalized.startswith(NODE_MODULES_PREFIXES):
        for pkg_prefix in PRUNED_PACKAGE_PREFIXES:
            pkg_base = pkg_prefix.rstrip("/")
            if normalized == pkg_base or normalized.startswith(pkg_prefix):
                return True
        parts = pathlib.PurePosixPath(normalized).parts
        if any(part in PRUNED_NODE_MODULE_DIRS for part in parts):
            return True
        try:
            nm_index = parts.index("node_modules")
        except ValueError:
            nm_index = -1
        if nm_index >= 0 and len(parts) > nm_index + 2:
            sub_index = nm_index + 3 if parts[nm_index + 1].startswith("@") else nm_index + 2
            if len(parts) > sub_index and parts[sub_index] in PRUNED_PACKAGE_TOP_DIRS:
                return True
        if "/prebuilds/" in normalized:
            after = normalized.split("/prebuilds/", 1)[1]
            arch_dir = after.split("/", 1)[0]
            if arch_dir and arch_dir not in ("linux-arm64", "linux-arm64v8"):
                return True
        if not is_dir:
            if normalized.endswith(".map") or normalized.endswith(".d.ts"):
                return True
            stem = posixpath.basename(normalized).lower().split(".", 1)[0]
            if stem in PRUNED_DOC_BASENAMES:
                return True
    return False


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
                if should_prune(entry.name, entry.isdir()):
                    continue
                if entry.islnk():
                    link = validate_path(entry.linkname)
                    target = by_name.get(link.as_posix())
                    if target is None or not target.isfile():
                        raise ValueError(f"Hard link must target a regular file: {entry.name}")
                    if should_prune(target.name, target.isdir()):
                        continue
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
                        if not entry.linkname.startswith("/"):
                            parent = pathlib.PurePosixPath(entry.name).parent.as_posix()
                            joined = entry.linkname if parent in ("", ".") else f"{parent}/{entry.linkname}"
                            resolved_str = posixpath.normpath(joined).lstrip("/")
                            if should_prune(resolved_str, False):
                                continue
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
