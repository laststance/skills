---
name: clean-my-mac
description: |
  Reverse-engineered CleanMyMac/Mole-style macOS cleanup: scan junk, AI clutter, large files, duplicates, similar images, Trash, old installers, and maintenance tasks such as Flush DNS Cache and Free Up Purgeable Space. Use when the user asks to clean a Mac, free disk space, reproduce CleanMyMac or Mole scans, remove safe caches, inspect duplicates, scan large files, flush DNS, or reclaim purgeable space. macOS only.
argument-hint: "[scan|clean|flush-dns|purgeable] [path]"
---

# Clean My Mac

Use this skill to reproduce the useful parts of CleanMyMac Junk Cleanup / My Clutter / maintenance and Mole Scan Your Mac / AI Clutter with a scan-first, reviewable, recoverable cleanup process.

<essential_principles>
- **Scan before deletion.** Always create a JSON report first; never infer deletion targets ad hoc.
- **Default cleanup is conservative.** Without extra flags, only preselected regenerable caches, logs, temporary files, AI-tool caches, and superseded AI CLI builds are selected.
- **Manual-review rows are never auto-deleted.** Large files, duplicates, similar images, mail attachments, Trash contents, sessions, worktrees, backups, old installers, device support files, and project output require explicit review/authorization.
- **Protect user meaning.** Never target memories, plans, skills, prompts, documents merely because they are old, browser cookies/keychains/login state, application bundle contents, cloud-synced folders, downloaded dependency directories (`node_modules`, `Pods`, `venv`), or local model blobs/manifests outside the model tool's own removal flow.
- **Prefer recoverability.** Move files to the user's Trash. Permanent deletion is limited to rows already inside Trash and requires explicit `--include-trash` plus `--yes`.
- **Revalidate before moving.** The cleaner skips files/directories changed since the scan report rather than deleting stale review state.
- **Do not improvise privilege escalation.** Admin rows are reported but not cleaned unless the user explicitly handles them. Use passwordless sudo only when already available; never ask for or capture passwords.
- **Do not use CleanMyMac CLI `--force`.** The reproduced workflow is independent and reviewable.
</essential_principles>

## Core Workflow

1. Read `workflows/cleanup.md` and choose the scan scope.
2. Run a read-only scan and save the report:
   ```bash
   node scripts/clean-my-mac.mjs scan --output /tmp/clean-my-mac-report.json --human
   ```
   For a narrower My Clutter scan, pass `--root ~/Downloads` (or another reviewed folder).
3. Summarize the report by category, separating:
   - preselected regenerable junk;
   - manual-review user data;
   - admin/system rows that were only inventoried.
4. If cleanup is already authorized, dry-run the report first:
   ```bash
   node scripts/clean-my-mac.mjs clean --report /tmp/clean-my-mac-report.json
   ```
5. Execute only the appropriate tier:
   ```bash
   # Preselected safe junk only
   node scripts/clean-my-mac.mjs clean --report /tmp/clean-my-mac-report.json --yes

   # Only after explicit review of manual rows
   node scripts/clean-my-mac.mjs clean --report /tmp/clean-my-mac-report.json --yes --include-manual

   # Empty inventoried Trash rows only after explicit Trash-emptying authorization
   node scripts/clean-my-mac.mjs clean --report /tmp/clean-my-mac-report.json --yes --include-trash
   ```
6. Report the manifest path. Files moved to Trash can be restored manually from Trash using the manifest's original paths.

## Maintenance Commands

```bash
# Dry-run / explain without changing the system
node scripts/clean-my-mac.mjs maintenance flush-dns

# Flush DNS cache using macOS tools; uses passwordless sudo only if direct execution fails
node scripts/clean-my-mac.mjs maintenance flush-dns --yes

# Best-effort purgeable-space reclaim: thin local snapshots when possible and apply bounded pressure
node scripts/clean-my-mac.mjs maintenance purgeable --yes --max-write-mib 256
```

Do not present purgeable-space reclamation as exact or guaranteed. macOS decides what is purgeable; the script uses a conservative bounded-pressure approximation rather than filling the disk.

## Scan Categories

- `system-junk` — user/system caches and logs, Xcode DerivedData/device logs/CoreSimulator caches, plus manual Xcode archives/device support/mobile backups.
- `ai-clutter` — AI-tool caches, telemetry/temp files, old CLI versions, plus manual sessions and worktrees.
- `mail-attachments` — downloaded Apple Mail attachments, manual only.
- `trash-bins` — user, volume, and iCloud Trash inventory, permanent/manual only.
- `large-files` — files over the threshold, manual only.
- `duplicates` — SHA-256 duplicate groups, manual only.
- `similar-images` — perceptual 8×8 average-hash image groups using `sips`, manual only.
- `mole-clean` — Mole-style old installers, generated project output, local snapshots, and old macOS installers.

## References

- Detailed procedure: `workflows/cleanup.md`
- Category/action matrix and exclusions: `references/scan-policy.md`
- Reverse-engineering evidence and fidelity limits: `references/reverse-engineering.md`
- Helper script: `scripts/clean-my-mac.mjs`
- Fixture tests: `tests/clean-my-mac.test.mjs`

## Success Criteria

- A scan report exists and was reviewed before deletion.
- Preselected and manual-review items were clearly separated.
- No protected path, memory/plan/skill data, dependency directory, app bundle content, or unchanged user document was removed.
- A clean manifest was written and reported.
- Any permanent deletion was limited to explicitly authorized Trash rows.
- Maintenance results distinguish success, dry-run, unavailable permissions, and best-effort purgeable-space behavior.
