#!/usr/bin/env python3
"""Move reviewed gstack data to the Trash as one folder that keeps the original layout.

Why: one dated folder with a manifest is easy to put back, and the refusals below stop the mistakes
that cost data: gstack's memory files, saved logins, files in use, and folders changed today.
When: step 3 of the clean-gstack skill, first without --apply to preview, then with it.
Called by: SKILL.md, with a list of paths the owner agreed to delete.

Usage: python3 stage.py [--apply] [--gone SLUG]... [--min-age-hours N] LIST
LIST is a file (or - for stdin) with one path per line, absolute or relative to the state root.
"""
import argparse
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

HOME = Path.home()
STATE = Path(os.environ.get("GSTACK_STATE_ROOT") or os.environ.get("GSTACK_HOME") or HOME / ".gstack")
DEV = HOME / ".gstack-dev"

# gstack settings and state that no cleanup removes
KEEP_TOP = {"projects", "config.yaml", "developer-profile.json", "builder-journey.md", "owner.md", "installs.tsv",
            "installation-id", "slug-cache", "pregate"}
# Folders whose content stays too: the browser's logins and the log of what gstack sent out
KEEP_TREE = {"chromium-profile", "security"}
# Per-project files that the next gstack run reads; they leave only with the whole project (--gone)
KEEP_PROJECT = {".repo-identity", ".former-slugs", "learnings.jsonl", "decisions.jsonl", "decisions.active.json", "timeline.jsonl",
                "question-log.jsonl", "question-preferences.json", "repo-mode.json", "pregate.json", "taste-profile.json"}
LOGIN = re.compile(r"(cookie|credential|token|secret|(^|\.)auth)[^/]*\.(json|ya?ml|txt|db|sqlite)$|^hosts\.yml$|^\.env(\.|$)|\.(pem|key)$", re.I)
CODE = re.compile(r"\.(patch|bundle)$|-untracked\.tgz$")


def open_paths():
    """List every path a running process holds open, so nothing in use moves."""
    try:
        # -nP skips host and port name lookups, which can take seconds
        out = subprocess.run(["lsof", "-nP", "-Fn"], capture_output=True, text=True, errors="replace", timeout=60).stdout
    except (OSError, subprocess.TimeoutExpired):
        raise SystemExit("lsof failed: cannot tell which files are in use")
    return {l[1:] for l in out.splitlines() if l.startswith("n/")}


def contents(path):
    """Yield the path itself and everything below it, without following symlinks."""
    yield path
    if path.is_dir() and not path.is_symlink():
        for d, dirs, files in os.walk(path):
            yield from (Path(d) / n for n in dirs + files)


def refusal(path, gone, busy, newest_allowed):
    """Return why this path must stay, or None when it may move."""
    if path.is_symlink() or not path.exists():
        return "missing or a symlink"
    if path != DEV and STATE not in path.parents:
        return f"outside {STATE}"
    rel = path.relative_to(STATE).parts if path != DEV else ()
    whole_project = len(rel) == 2 and rel[0] == "projects"
    if rel and (rel[0].startswith(".") or rel[0] in KEEP_TREE or rel in {(k,) for k in KEEP_TOP}):
        return "gstack settings or state"
    if whole_project and rel[1] not in gone:
        return f"a whole project: pass --gone {rel[1]} once you know it no longer exists"
    if len(rel) == 3 and rel[0] == "projects" and rel[2] in KEEP_PROJECT and rel[1] not in gone:
        return "gstack reads this file in the next run"
    items = list(contents(path))
    if any(str(i) in busy for i in items):
        return "open in a running process"
    login = next((i for i in items if LOGIN.search(i.name) and i.is_file() and "node_modules" not in i.parts), None)
    if login:
        return f"may hold a login ({login.name}): show the owner, then delete it by hand"
    if not (whole_project or path == DEV) and max(i.lstat().st_mtime for i in items) > newest_allowed:
        return "changed too recently (see --min-age-hours)"
    return None


def to_trash(folder):
    """Move one folder to the macOS Trash and return whether it left its place."""
    if shutil.which("trash"):
        subprocess.run(["trash", str(folder)], check=False)
    else:
        shutil.move(str(folder), str(HOME / ".Trash" / folder.name))
    return not folder.exists()


def main():
    """Check each listed path, print the plan, and move the accepted ones when --apply is given."""
    ap = argparse.ArgumentParser(description="Move reviewed gstack data to the Trash.")
    ap.add_argument("list", help="file with one path per line, or - for stdin")
    ap.add_argument("--apply", action="store_true", help="move the files; without it, only print the plan")
    ap.add_argument("--gone", action="append", default=[], metavar="SLUG", help="this project no longer exists; its whole folder may move")
    ap.add_argument("--min-age-hours", type=float, default=24, help="keep anything changed more recently (default 24)")
    a = ap.parse_args()
    lines = (sys.stdin if a.list == "-" else open(a.list)).read().splitlines()
    busy, limit = open_paths(), time.time() - a.min_age_hours * 3600
    accepted, refused, total = [], 0, 0
    for line in dict.fromkeys(l.strip() for l in lines if l.strip() and not l.startswith("#")):
        # normpath removes ".." so a listed path cannot climb out of the state root
        path = Path(os.path.normpath(STATE / os.path.expanduser(line)))
        why = refusal(path, a.gone, busy, limit)
        if why:
            print(f"KEEP  {line}: {why}")
            refused += 1
            continue
        items = list(contents(path))
        size = sum(i.lstat().st_blocks * 512 for i in items if not i.is_dir())
        code = [i.name for i in items if CODE.search(i.name) or i.name == ".git"]
        print(f"MOVE  {size / 1e6:8.1f} MB  {line}" + (f"  HOLDS CODE: {', '.join(code[:3])}" if code else ""))
        accepted.append(path)
        total += size
    print(f"{len(accepted)} to move, {total / 1e6:.0f} MB; {refused} kept")
    if not a.apply or not accepted:
        return 0
    stage = HOME / f"gstack-cleanup-{time.strftime('%Y%m%d-%H%M%S')}"
    stage.mkdir()
    with open(stage / "MANIFEST.txt", "w") as manifest:
        for path in accepted:
            target = stage / path.relative_to(HOME if path == DEV else STATE)
            target.parent.mkdir(parents=True, exist_ok=True)
            path.rename(target)
            manifest.write(f"{path}\n")
    moved = to_trash(stage)
    print(f"in the Trash as {stage.name}" if moved else f"could not reach the Trash; the files are in {stage}")
    return 0 if moved else 1


if __name__ == "__main__":
    sys.exit(main())
