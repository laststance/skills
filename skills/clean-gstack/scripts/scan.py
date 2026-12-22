#!/usr/bin/env python3
"""Read-only inventory of gstack data: which projects still exist, what is in use, what is left over.

Why: a project folder that is missing from this machine may only be renamed or moved, so every
name is checked against the disk and against GitHub (which follows renames) before anyone deletes.
When: step 1 of the clean-gstack skill, and again after a cleanup to compare.
Called by: SKILL.md. Changes nothing.

Usage: python3 scan.py [--json] [--no-github]
"""
import argparse
import json
import os
import re
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HOME = Path.home()
STATE = Path(os.environ.get("GSTACK_STATE_ROOT") or os.environ.get("GSTACK_HOME") or HOME / ".gstack")
CHECKOUT = Path(os.environ.get("GSTACK_CHECKOUT") or HOME / ".claude/skills/gstack").resolve()


def run(*cmd, timeout=60):
    """Run a command and return (exit code, stdout, stderr); a missing tool or a timeout is code 127."""
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, errors="replace", timeout=timeout)
        return p.returncode, p.stdout, p.stderr
    except (OSError, subprocess.TimeoutExpired) as e:
        return 127, "", str(e)


def measure(path):
    """Return (bytes on disk, file count, newest mtime) of a file or folder, without following symlinks."""
    size = count = 0
    newest = path.lstat().st_mtime
    files = [path] if path.is_symlink() or path.is_file() else (Path(d) / f for d, _, fs in os.walk(path) for f in fs)
    for f in files:
        try:
            st = f.lstat()
        except OSError:  # a running gstack may remove a file while we read
            continue
        size, count, newest = size + st.st_blocks * 512, count + 1, max(newest, st.st_mtime)
    return size, count, newest


def decode_key(key, base=Path("/")):
    """Resolve a slug-cache name (a path with "/" written as "_") to a folder that exists, or None."""
    parts = key.split("_")
    for n in range(1, len(parts) + 1):
        step = base / "_".join(parts[:n])
        if not parts[0] or not step.is_dir():
            continue
        found = step if n == len(parts) else decode_key("_".join(parts[n:]), step)
        if found:
            return found
    return None


def cached_paths():
    """Map each slug to the existing folders that gstack resolved to it (slug-cache v2 and v3)."""
    out = {}
    for folder in (STATE / "slug-cache", STATE / "slug-cache/v3"):
        for f in folder.iterdir() if folder.is_dir() else []:
            m = re.match(r"v\d+:(\S+)", f.read_text(errors="replace")) if f.is_file() else None
            # Worktree and .git keys repeat the main folder
            if m and "worktrees" not in f.name and not f.name.endswith("_.git"):
                found = decode_key(f.name.lstrip("_"))
                if found:
                    out.setdefault(m[1], set()).add(str(found))
    return out


def recorded_sources(folder):
    """Read the folder path and the GitHub remote that gstack wrote into a project's own files."""
    paths, repos = set(), set()
    identity = folder / ".repo-identity"
    texts = [identity.read_text(errors="replace")] if identity.is_file() else []
    texts += [p.read_text(errors="replace")[:4000] for p in sorted((folder / "checkpoints").glob("*.md"))[-3:]]
    for t in texts:
        paths.update(re.findall(r"^(?:dir:|project_root:\s*)(/.+)$", t, re.M))
        repos.update(re.findall(r"github\.com[/:]([\w.-]+/[\w.-]+?)(?:\.git)?\s*$", t, re.M))
    return paths, repos


def github_owners():
    """List the signed-in user and their organizations; an empty list means GitHub cannot be asked."""
    code, user, _ = run("gh", "api", "user", "--jq", ".login")
    if code:
        return []
    _, orgs, _ = run("gh", "api", "user/orgs", "--paginate", "--jq", ".[].login")
    return [user.strip(), *orgs.split()]


def find_repo(slug, repos, owners):
    """Return (state, full name): "found", "missing", or "unknown" when GitHub gave no clear answer."""
    # A slug is "<owner>-<name>" or just "<name>", and a repository may have moved to another owner
    names = [slug[len(o) + 1:] for o in owners if slug.lower().startswith(o.lower() + "-")] + [slug]
    guesses = [*repos, *(f"{o}/{n}" for n in names for o in owners)]
    state = "missing" if guesses else "unknown"
    for g in dict.fromkeys(guesses):
        code, name, err = run("gh", "api", f"repos/{g}", "--jq", ".full_name")
        if code == 0:
            return "found", name.strip()
        # Only a 404 says "no such repository"; a rate limit or a network error says nothing
        if "HTTP 404" not in err:
            state = "unknown"
    return state, None


def open_paths():
    """List paths under the state root that a running process holds open."""
    # -nP skips host and port name lookups, which can take seconds
    _, out, _ = run("lsof", "-nP", "-Fn")
    return sorted({l[1:] for l in out.splitlines() if l.startswith(f"n{STATE}/")})


def published_slugs():
    """List project names in the artifacts repository on GitHub, as of the last fetch."""
    code, out, _ = run("git", "-C", str(STATE), "ls-tree", "--name-only", "origin/main", "projects/")
    return {l.split("/", 1)[1] for l in out.splitlines()} if code == 0 else set()


def scan_projects(use_github):
    """Build one row per project name found on disk or in the artifacts repository."""
    cache, busy, published = cached_paths(), open_paths(), published_slugs()
    root = STATE / "projects"
    local = {p.name for p in root.iterdir() if p.is_dir()} if root.is_dir() else set()
    owners = github_owners() if use_github else []

    def row(slug):
        folder = root / slug
        size, files, newest = measure(folder) if slug in local else (0, 0, 0)
        paths, repos = recorded_sources(folder) if slug in local else (set(), set())
        here = sorted(cache.get(slug, set()) | {p for p in paths if Path(p).is_dir()})
        state, repo = find_repo(slug, repos, owners) if owners else ("unknown", None)
        exists = here or state == "found"
        return {
            "slug": slug, "mb": round(size / 1e6, 1), "files": files,
            "newest": time.strftime("%Y-%m-%d", time.localtime(newest)) if newest else None,
            "local": slug in local, "published": slug in published, "folders": here, "repo": repo,
            "open_files": sum(p.startswith(f"{folder}/") for p in busy),
            "verdict": "LIVE" if exists else "NOT FOUND" if state == "missing" else "UNKNOWN",
        }

    with ThreadPoolExecutor(8) as pool:
        return sorted(pool.map(row, sorted(local | published)), key=lambda r: (r["verdict"], -r["mb"]))


def scan_leftovers():
    """List top-level entries of the state root whose name gstack's own code never mentions."""
    rows = []
    for p in sorted(STATE.iterdir()):
        if p.name.startswith(".") or p.name == "projects":
            continue
        code, _, _ = run("git", "-C", str(CHECKOUT), "grep", "-qF", p.name, "--", "bin", "lib", "browse/src", "scripts", "setup", "*.tmpl")
        if code == 1:  # 1 = searched and found nothing; any other code means the search failed
            size, files, newest = measure(p)
            rows.append({"name": p.name, "mb": round(size / 1e6, 1), "files": files,
                         "newest": time.strftime("%Y-%m-%d", time.localtime(newest))})
    return rows


def scan_worktrees():
    """List the gstack checkout's extra worktrees and whether removing one would lose work."""
    _, out, _ = run("git", "-C", str(CHECKOUT), "worktree", "list", "--porcelain")
    rows = []
    for block in out.strip().split("\n\n")[1:]:
        info = dict(l.partition(" ")[::2] for l in block.splitlines())
        path, head = info["worktree"], info.get("HEAD", "")
        code, dirty, _ = run("git", "-C", path, "status", "--porcelain")
        _, remote, _ = run("git", "-C", path, "branch", "-r", "--contains", head)
        rows.append({"path": path, "branch": info.get("branch", "(detached)").replace("refs/heads/", ""),
                     "dirty": len(dirty.splitlines()) if code == 0 else None, "pushed": bool(remote.strip()),
                     "mb": round(measure(Path(path))[0] / 1e6, 1) if Path(path).is_dir() else 0})
    return rows


def main():
    """Print the inventory as text, or as JSON with --json."""
    ap = argparse.ArgumentParser(description="Read-only inventory of gstack data.")
    ap.add_argument("--json", action="store_true", help="print JSON instead of tables")
    ap.add_argument("--no-github", action="store_true", help="skip GitHub; projects without a folder become UNKNOWN")
    a = ap.parse_args()
    if not STATE.is_dir():
        raise SystemExit(f"no gstack state at {STATE}; set GSTACK_STATE_ROOT")
    report = {"state": str(STATE), "checkout": str(CHECKOUT), "projects": scan_projects(not a.no_github),
              "leftovers": scan_leftovers(), "worktrees": scan_worktrees(), "dev_folder": (HOME / ".gstack-dev").is_dir()}
    if a.json:
        print(json.dumps(report, ensure_ascii=False, indent=1))
        return
    print(f"state {STATE}\ncheckout {CHECKOUT}\n\nPROJECTS (local = on disk, published = in the artifacts repository)")
    for r in report["projects"]:
        where = r["repo"] or (r["folders"][0] if r["folders"] else "-")
        flags = " ".join(k for k in ("local", "published") if r[k]) + (f" OPEN FILES {r['open_files']}" if r["open_files"] else "")
        print(f"{r['verdict']:9} {r['mb']:8.1f} MB {r['files']:6}  {r['newest'] or '-':10}  {r['slug']}  ->  {where}  [{flags}]")
    print("\nTOP-LEVEL ENTRIES gstack's code does not mention")
    for r in report["leftovers"]:
        print(f"{r['mb']:8.1f} MB {r['files']:6}  {r['newest']}  {r['name']}")
    print("\nEXTRA WORKTREES of the gstack checkout")
    for r in report["worktrees"]:
        print(f"{r['mb']:8.1f} MB  dirty={r['dirty']} pushed={r['pushed']}  {r['branch']}  {r['path']}")
    print(f"\n~/.gstack-dev: {'present' if report['dev_folder'] else 'absent'}")


if __name__ == "__main__":
    main()
