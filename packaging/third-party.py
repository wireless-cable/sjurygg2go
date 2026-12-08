"""Writes the licence notices of the Rust crates in the release host binary.

Usage: python3 -I packaging/third-party.py <out-file>
Set CARGO to a cargo of Rust 1.99 or later when `cargo` is older (see release.zsh).

The crates are the normal dependencies of sjurygg2go-host for x86_64-unknown-linux-gnu, direct and indirect. Dev
dependencies and build dependencies are not in the binary and are not in the file. For each crate, the file gives
the name, the version, the licence expression, the repository and the full text of each LICENSE*, LICENCE*,
UNLICENSE*, COPYING*, NOTICE* and COPYRIGHT* file in the crate folder. A crate of a workspace can have its licence
files only in the workspace root: then the script uses the files of the nearest parent folder up to the root of the
source checkout, and prints a note. A crate with no licence file stops the script with an error.
Identical texts are written once, with the list of the crates that use them.
"""

import hashlib
import json
import os
import subprocess
import sys

TARGET = "x86_64-unknown-linux-gnu"
KEYS = ("LICEN", "COPYING", "NOTICE", "COPYRIGHT")


def licence_files(folder):
    return sorted(f for f in os.listdir(folder)
                  if f.upper().startswith(KEYS) or f.upper().startswith("UNLICEN")
                  if os.path.isfile(os.path.join(folder, f)))


def find_files(manifest_path):
    """Returns (folder, files, fallback). Goes up to the source root (.cargo-ok or .git) when the crate folder has none."""
    folder = os.path.dirname(manifest_path)
    start = folder
    while True:
        files = licence_files(folder)
        if files:
            return folder, files, folder != start
        if any(os.path.exists(os.path.join(folder, m)) for m in (".cargo-ok", ".git")):
            return start, [], False
        parent = os.path.dirname(folder)
        if parent == folder:
            return start, [], False
        folder = parent


def main():
    if len(sys.argv) != 2:
        sys.exit("usage: python3 -I packaging/third-party.py <out-file>")
    repo = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    meta = json.loads(subprocess.run(
        [os.environ.get("CARGO", "cargo"), "metadata", "--locked", "--format-version", "1",
         "--filter-platform", TARGET, "--manifest-path", os.path.join(repo, "host", "Cargo.toml")],
        check=True, stdout=subprocess.PIPE).stdout)
    packages = {p["id"]: p for p in meta["packages"]}
    nodes = {n["id"]: n for n in meta["resolve"]["nodes"]}

    # Normal dependencies only: dep_kinds "kind" is null. --filter-platform removes the deps of other targets.
    seen, todo = set(), [meta["resolve"]["root"]]
    while todo:
        for dep in nodes[todo.pop()]["deps"]:
            if dep["pkg"] not in seen and any(k["kind"] is None for k in dep["dep_kinds"]):
                seen.add(dep["pkg"])
                todo.append(dep["pkg"])

    crates, texts, missing = [], {}, []
    for pid in seen:
        p = packages[pid]
        folder, files, fallback = find_files(p["manifest_path"])
        label = f'{p["name"]} {p["version"]}'
        if not files:
            missing.append(label)
            continue
        if fallback:
            print(f"note: {label}: licence files from the parent folder {os.path.basename(folder)}", file=sys.stderr)
        ids = []
        for f in files:
            with open(os.path.join(folder, f), encoding="utf-8", errors="replace") as fh:
                text = fh.read().strip("\n") + "\n"
            key = hashlib.sha256(text.encode()).hexdigest()
            texts.setdefault(key, {"text": text, "users": []})["users"].append(f"{label} ({f})")
            ids.append((f, key))
        repository = p.get("repository") or (p.get("source") or "").split("?")[0].removeprefix("git+") or "-"
        crates.append((p["name"], p["version"], p.get("license") or "-", repository, ids))
    if missing:
        sys.exit("error: crates with no licence file:\n  " + "\n  ".join(sorted(missing)))

    crates.sort(key=lambda c: (c[0], c[1]))
    # Text numbers in the order of first use in the sorted crate list.
    number = {}
    for c in crates:
        for _, key in c[4]:
            number.setdefault(key, len(number) + 1)

    out = ["Third-party software in sjurygg2go-host",
           "",
           "sjurygg2go-host contains the Rust crates below. Each crate is under the licence expression given here.",
           "The licence and notice texts of each crate follow, in section TEXTS. Each text is written once. The line",
           "\"Used by\" of a text gives each crate and file that has this exact text.",
           "",
           f"Crates: {len(crates)}",
           ""]
    for name, version, lic, repository, ids in crates:
        out += [f"{name} {version}",
                f"  License: {lic}",
                f"  Repository: {repository}",
                "  Texts: " + ", ".join(f"{f} = [T{number[k]}]" for f, k in ids),
                ""]
    out += ["=" * 79, "TEXTS", "=" * 79, ""]
    for key, n in sorted(number.items(), key=lambda kv: kv[1]):
        out += ["-" * 79, f"[T{n}]", "Used by: " + ", ".join(sorted(texts[key]["users"])), "-" * 79,
                texts[key]["text"]]
    with open(sys.argv[1], "w", encoding="utf-8") as fh:
        fh.write("\n".join(out))
    print(f"{len(crates)} crates, {len(number)} texts", file=sys.stderr)


main()
