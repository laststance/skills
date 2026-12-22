---
name: clean-gstack
description: |
  Free disk space in gstack's local data: ~/.gstack, ~/.gstack-dev and leftover worktrees of the gstack checkout. Also removes the documents of deleted projects from the gstack artifacts repository on GitHub and from gbrain. Scans first, moves files to the Trash, and keeps running work and the files gstack reads in its next run.
  Use when: the user wants to clean up gstack, says ~/.gstack is large, asks what in it can be deleted, or wants the data of deleted projects or finished issues gone. Keywords: gstack cleanup, ~/.gstack, gstack worktrees, gstack-brain-worktree, 「gstackを片付けて」「もうないプロジェクトのデータを削除」.
argument-hint: "[all | <project>]"
---

# Clean gstack

<essential_principles>
- **The owner decides, the scan informs.** A request to clean up covers local data of deleted projects and finished work. Ask before you remove anything on GitHub or in gbrain.
- **Files leave through `scripts/stage.py`.** It moves them to the Trash and refuses gstack's memory files, saved logins and files in use. When it prints `KEEP`, leave the file or ask; do not move it by hand.
- **Running work stays.** Keep everything of an open issue, an open pull request, or a branch that still has a worktree.
</essential_principles>

`<skill>` below is this skill's folder.

## 1. Scan

```bash
python3 <skill>/scripts/scan.py
```

It changes nothing. `OPEN FILES` marks a project that something is using now.

## 2. Decide

**Projects.** `LIVE` has a folder or a repository. `UNKNOWN` means GitHub gave no answer: leave it. `NOT FOUND` means nothing exists *under that name*, and the project may live on under another one. Before you call it gone, read its newest design document and compare what it describes with:
- the owner's repositories (`gh repo list <owner> --limit 300 --json name,description`),
- plugins and packages inside those repositories,
- gbrain, if present: `recall` with `entity: projects/<slug>` often names the place where it was built.

Names such as `unknown`, `memory` or a user name are not projects: gstack files records there when it runs outside a repository. Keep their `learnings.jsonl`.

**Finished work inside a live project.** Sort its folder by size (`du -d1 -h`), then match each item to an issue or a branch:

```bash
gh issue list -R <owner>/<repo> --state open
gh pr list -R <owner>/<repo> --state open
git -C <repo folder> worktree list
git -C <repo folder> grep -n '\.gstack/projects/<slug>'     # documents the repository points to: keep them
grep -rn '\.gstack/projects/<slug>' ~/.claude/projects/*/memory   # files the agent's notes point to: keep them
```

**Shared records** of a gone or finished project: `pr-wait/<owner>__<repo>__*`, `docs-broad-cap/<repo>-*`, `review-finishes/*.json` by `repo_root`, `pregate/by-tree/*.json` by `scratch` (keep the trees of current branches), and `slug-cache` entries whose content is `v2:<slug>` or starts with `v3:<slug>`.

**Top-level entries gstack's code does not mention** are scratch from one task. Open a file to see which task, and check that it is finished.

**Worktrees of the gstack checkout** may go when `dirty=0` and `pushed=True`. **`~/.gstack-dev`** holds plans and test runs of work on gstack itself.

## 3. Move to the Trash

Write the paths to a file, one per line, relative to `~/.gstack` (`~/.gstack-dev` as it is). Preview, show the owner the sizes, then apply:

```bash
python3 <skill>/scripts/stage.py list.txt
python3 <skill>/scripts/stage.py --apply list.txt
```

- A whole project folder needs `--gone <slug>`, one flag per project from step 2.
- `HOLDS CODE` marks patches and bundles that may exist nowhere else. Name them to the owner.

## 4. Remove worktrees

```bash
git -C <checkout> worktree remove <path>
```

Without `--force`, so git refuses a changed one. The branch stays.

## 5. Remove published copies

Only for gone projects, and only after the owner agrees:

```bash
bash <skill>/scripts/unpublish.sh <slug>...
bash <skill>/scripts/unpublish.sh --apply <slug>...
```

It commits the removal to the artifacts repository, moves `~/.gstack-brain-worktree` forward and syncs gbrain through the running server. Leave `gbrain serve` running.

gbrain also keeps short facts. List them with `recall`, `entity: projects/<slug>` and `limit: 100`; a `query` returns at most `limit` facts, so its count is not the total. Show the list, then `forget` each `fact_id` the owner agrees to.

## 6. Check and report

Run the scan again and `~/.claude/skills/gstack/bin/gstack-brain-sync --status`. Tell the owner:
- how much moved, the name of the folder in the Trash, and that disk space returns when the Trash is emptied;
- which moved items hold code;
- what stayed and why, and that GitHub's history still has the removed documents.

If a project turns out to be alive, put its folder back from the Trash and revert the commit that `unpublish.sh` printed.
