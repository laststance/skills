---
name: cleanup
description: |
  Delete the temporary files and folders this session created or used that nobody needs any more and that a reboot would not clear: scratch folders, screenshots, logs, downloads, merged git worktrees and their branches. Keeps the session's deliverables, unsaved work, and everything the session did not make.
  Use when: the work is done and the user wants to end the session clean, or asks to remove what this session left behind. This session only: use another skill to free disk space or to clear leftovers of older sessions.
  Keywords: end of session, temporary files, 「後片付けして」「作業中の一時ファイルを消して」.
---

# Cleanup

A deleted file does not come back. Delete what passes every check in step 2 without asking. Leave the rest and report it.

## 1. List the candidates

Go through this session from the start. Write down every file, folder, worktree and branch that you or your subagents created, downloaded or generated, including the output of tools you ran.

Then look in the places where leftovers land, to find what you missed:

- **The repository.** `git status --short --ignored`, `git worktree list`, `git branch -vv`.
- **Tool folders** in the repository and in each folder you ran a tool from, such as `.playwright-cli/` and `.gstack/tmp/`.
- **The home folder.** Scratch folders directly in it, plus `~/Desktop` and `~/Downloads`: screenshots, recordings, archives and what you extracted from them.
- **Temporary folders that a reboot does not clear.** See the table.

An item you find there is a candidate only if this session shows where it came from. A recent date is no proof, because other sessions and the user work at the same time.

Take the real path of each candidate, then drop what a reboot clears:

| Folder | macOS | Linux |
|---|---|---|
| `/tmp` | Cleared. | Cleared if `findmnt /tmp` shows `tmpfs`. If not, it depends on the distribution, so keep the candidate. |
| `/var/tmp` | Not cleared. | Not cleared. |
| `$TMPDIR` and `mktemp` | Not cleared under `/var/folders`. macOS may remove files there after 3 days without access. | `/tmp`, unless `$TMPDIR` is set. |

A git worktree in `/tmp` stays a candidate: the reboot clears its files, but the repository keeps its record.

## 2. Check each candidate

Look inside it and note its size (`du -sh`). It may go only when all of these are true:

- This session made it. In a folder that existed before, that means only the files this session added.
- Nobody needs it later. It is not a result the user asked for, and no pull request, document or config points to it.
- Git does not track it. For a worktree, use the two checks below instead.
- It holds no credentials and no user data.
- Nothing has it open: `lsof <file>` or `lsof +D <folder>` prints nothing.

A worktree must also pass both of these. `git worktree remove` checks neither ignored files nor unmerged commits.

- `git -C <worktree> status --short --ignored` lists nothing except files that can be built again.
- `git -C <worktree> log --oneline HEAD --not <default branch> origin/<default branch>` prints nothing, or a merged pull request has this exact commit as its head.

When you are not sure about an item, leave it.

## 3. Delete

- Name each path in full. Use no wildcards, and never delete a shared folder such as `~/Downloads` or `$TMPDIR` itself.
- Remove a worktree with `git worktree remove <path>`, without `--force`. Then delete its branch with `git branch -d <branch>`. After a squash merge `-d` refuses. Use `-D` only if the branch passed the pull request check in step 2.
- Check that each path is gone.

## 4. Report

Keep it short:

- **Deleted:** path and size of each item.
- **Left:** path and reason of each item that you made or that looked like a leftover. If the user has to decide, say what you need to know.
