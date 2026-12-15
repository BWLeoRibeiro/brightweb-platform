"""Check packed file contents, ignoring gzip timestamps and tar ordering."""
import hashlib
import json
from pathlib import PurePosixPath
import sys
import tarfile


def unique_keys(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("Duplicate manifest key")
    return result


def file_digest(path, stream):
    if path != PurePosixPath("package/package.json"):
        return hashlib.file_digest(stream, "sha256").digest()
    # pnpm resolves workspace dependencies concurrently. Preserve key order
    # elsewhere, especially in conditional exports where order is significant.
    manifest = json.loads(stream.read(), object_pairs_hook=unique_keys)
    for field in ("dependencies", "devDependencies", "peerDependencies", "optionalDependencies"):
        if field in manifest:
            manifest[field] = dict(sorted(manifest[field].items()))
    return hashlib.sha256(json.dumps(manifest).encode()).digest()


def inventory(filename):
    files = {}
    with tarfile.open(filename, "r:gz") as archive:
        for entry in archive:
            path = PurePosixPath(entry.name)
            if (not entry.isfile() or path.parts[:1] != ("package",)
                    or ".." in path.parts or path in files or "node_modules" in path.parts):
                raise ValueError("Unexpected archive entry")
            files[path] = (bool(entry.mode & 0o111), file_digest(path, archive.extractfile(entry)))
    if PurePosixPath("package/package.json") not in files:
        raise ValueError("Missing package manifest")
    return files


if inventory(sys.argv[1]) != inventory(sys.argv[2]):
    sys.exit("Published files differ from the tested package")
