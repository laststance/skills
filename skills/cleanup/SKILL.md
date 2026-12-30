---
name: cleanup
description: |
  Delete what the current project no longer needs and a reboot would not clear, whether this session or an earlier one made it: scratch folders, screenshots, logs, downloads, build output, Docker images, merged git worktrees and their branches. Keeps deliverables, unsaved work, credentials, and everything that no session of this project made.
  Use when: the work is done and the user wants to end the session clean, or asks to remove what this session or earlier ones left behind in this project. This project only: use another skill to free disk space on the whole computer.
  Keywords: end of session, temporary files, project leftovers, 「後片付けして」「作業中の一時ファイルを消して」「このプロジェクトの不要なものを消して」.
---

# Cleanup

A deleted file does not come back. Delete what passes every check in step 2 without asking. Leave the rest and report it.

The scope is the current project: its repository, and what its sessions left elsewhere on this computer. An earlier session's leftovers count as much as this session's.

## 1. List the candidates

Skip `/tmp` (`/private/tmp` on macOS). A reboot clears it, so do not look there, and drop a candidate whose real path is in it. Only a git worktree there stays a candidate, because the repository keeps its record and its branch.

Go through this session from the start. Write down every file, folder, worktree, branch and Docker object that you or your subagents created, downloaded or generated, including the output of tools you ran.

Then look in the places where leftovers land, to find what you missed and what earlier sessions left:

- **The repository.** `git status --short --ignored`, `git worktree list`, `git branch -vv`.
- **Tool folders** in the repository and in each folder a tool ran from, such as `.playwright-cli/` and `.gstack/tmp/`.
- **The home folder.** Scratch folders directly in it, plus `~/Desktop` and `~/Downloads`: screenshots, recordings, archives and what was extracted from them.
- **`/var/tmp` and `$TMPDIR`**, where `mktemp` writes. A reboot does not reliably clear them.
- **Docker**, if it runs: containers, images and volumes.

What you find there is a candidate only with proof that a session of this project made it:

- this session shows it, or
- an earlier session's log shows the command that made it. Search the logs for its name: `grep -rlF '<name>' ~/.claude/projects ~/.codex/sessions`, or
- it is output inside the repository that a build, a test or another tool makes again.

A recent date, a matching name, or a log that only mentions the item is no proof. Other projects and the user work on the same computer.

## 2. Check each candidate

Look inside it and note its size (`du -sh`). It may go only when all of these are true:

- In a folder that existed before, only the files that the sessions added may go.
- Nobody needs it later. It is not a result the user asked for, no pull request, document or config points to it, and the work it was made for is finished. Installed dependencies in the main checkout are still in use. Session logs, memory and saved checkpoints are an agent's history, not leftovers.
- Git does not track it. For a worktree or a branch, use the checks below instead.
- It holds no credentials and no user data. A database volume holds user data.
- Nothing has it open: `lsof <file>` or `lsof +D <folder>` prints nothing, and no container uses it.

A worktree must also pass both of these, and a branch the second one. `git worktree remove` checks neither ignored files nor unmerged commits.

- `git -C <worktree> status --short --ignored` lists nothing except files that can be built again.
- A merged pull request has its exact commit as head. If this session made it, it is also enough that `git log --oneline <branch> --not <default branch> origin/<default branch>` prints nothing. For another session's branch that is not enough: a branch without commits can be work that just started.

When you are not sure about an item, leave it.

## 3. Delete

- Name each path in full. Use no wildcards, and never delete a shared folder such as `~/Downloads` or `$TMPDIR` itself.
- Remove a worktree with `git worktree remove <path>`, without `--force`. Then delete its branch with `git branch -d <branch>`. After a squash merge `-d` refuses. Use `-D` only if the branch passed the pull request check in step 2.
- Remove Docker objects by name. Never use `docker system prune` or another `prune`, which also deletes what other projects use.
- Check that each item is gone.

## 4. Report

Keep it short:

- **Deleted:** path and size of each item. Mark the ones from earlier sessions.
- **Left:** path and reason of each item that a session made or that looked like a leftover. If the user has to decide, say what you need to know.
