# Cleanup Workflow

This is the operational procedure for `/clean-my-mac`. The helper script is intentionally scan-first and JSON-driven.

## 1. Choose scope

Default scan root is the current home directory. Machine-wide categories (`system-junk`, `ai-clutter`, `trash-bins`, `mail-attachments`) scan their fixed home/system locations regardless of `--root`; the root only narrows `large-files`, `duplicates`, `similar-images`, and root-relative `mole-clean` project output.

Use a narrower root for large-file, duplicate, or similar-image scans when the user names a folder:

```bash
node scripts/clean-my-mac.mjs scan \
  --root ~/Downloads \
  --categories large-files,duplicates,similar-images \
  --output /tmp/cmm-clutter-report.json \
  --human
```

Useful options:

- `--min-large-mb 100` — large-file threshold, default 100 MiB.
- `--min-duplicate-mb 1` — duplicate hash threshold, default 1 MiB.
- `--max-files 50000` — recursion budget.
- `--max-image-files 250` — perceptual-image budget.
- `--categories system-junk,ai-clutter,mole-clean` — scan only selected categories.

## 2. Scan read-only

Full inventory:

```bash
node scripts/clean-my-mac.mjs scan --output /tmp/clean-my-mac-report.json --human
```

The scan does not delete, move, truncate, or modify target files. It may read directories and compute hashes. Permission failures are recorded as scan errors/warnings rather than hidden.

## 3. Review the report

Inspect `summary.byCategory` and distinguish three tiers:

1. **Preselected** — regenerable cache/log/temp rows. These are the only rows selected by default.
2. **Manual review** — user-meaningful or expensive-to-rebuild data. Never treat presence in the report as authorization.
3. **Admin/system inventory** — rows marked `requiresAdmin`; the cleaner skips them.

When summarizing for the user, include counts and bytes, not just a total. Call out especially risky groups:

- Mail attachments can be user data.
- Duplicates may be intentional backups.
- Similar images are heuristic matches, not proof of redundancy.
- Sessions/worktrees may contain unmerged work or important conversation state.
- Trash deletion is irreversible.
- Local snapshots and purgeable space are controlled by macOS.

## 4. Dry-run clean

Always dry-run the exact report first:

```bash
node scripts/clean-my-mac.mjs clean --report /tmp/clean-my-mac-report.json
```

Without `--yes`, the command writes a manifest-shaped dry-run and changes nothing.

## 5. Execute the correct tier

### Tier A: preselected regenerable junk

Use when the user asked for normal junk cleanup or already authorized safe cleanup:

```bash
node scripts/clean-my-mac.mjs clean --report /tmp/clean-my-mac-report.json --yes
```

This moves preselected rows to Trash and writes a manifest under `~/.clean-my-mac/manifests/`.

`--permanent` is an explicit escape hatch that skips Trash and permanently removes selected rows, closer to Mole's default cache-removal behavior. Do not use it for normal agent-run cleanup; prefer recoverable Trash moves unless the user explicitly asks for permanent deletion after understanding there is no restore path.

### Tier B: explicitly reviewed manual rows

Use only when the user has reviewed the groups and explicitly authorized manual cleanup:

```bash
node scripts/clean-my-mac.mjs clean \
  --report /tmp/clean-my-mac-report.json \
  --yes \
  --include-manual \
  --categories large-files,duplicates
```

Prefer narrowing `--categories`; do not use blanket `--include-manual` across every category unless the user explicitly requested that exact behavior after seeing the report.

**Warning: `--include-manual` selects every manual row in a category regardless of its `review` label.** Within one category, rows can mix safe-to-regenerate data with `running-app-cache`, `manual-cache-review` (expensive re-downloads), Apple service caches, sessions, or backups. Never rely on category narrowing alone for mixed categories such as `system-junk` or `ai-clutter`.

**Preferred: curate the report.** The cleaner consumes exactly the rows present in the report JSON, so the precise review mechanism is to copy the report and keep only the rows the user explicitly authorized:

1. Copy the report to a curated file (e.g. `/tmp/clean-my-mac-curated.json`).
2. Remove every row the user did not approve — keep approved preselected rows and the specific manual rows/groups the user named.
3. Clean the curated file with `--include-manual`. No category narrowing is needed because the file itself is the authorization.
4. Rows nested inside another selected directory are skipped automatically (`covered by selected directory`), so a curated set may contain overlapping analytical rows without producing errors.

### Tier C: Trash emptying

Rows already inside Trash cannot be moved to Trash again. They are permanent-deletion rows and require both flags:

```bash
node scripts/clean-my-mac.mjs clean \
  --report /tmp/clean-my-mac-report.json \
  --yes \
  --include-trash \
  --categories trash-bins
```

State clearly that this is irreversible. Do not combine it with ordinary junk cleanup unless the user explicitly asked for both.

**Moving rows to Trash does not free disk space.** Space is only reclaimed when Trash is emptied. Tell the user this after a Tier A/B cleanup so they can choose between keeping Trash as a rollback window and emptying it now.

**Emptying Trash right after a cleanup requires a fresh scan.** The original report only inventories Trash rows that existed at scan time; rows moved there by the cleanup itself are not in it. Rescan first, then clean that report:

```bash
node scripts/clean-my-mac.mjs scan --categories trash-bins --output /tmp/cmm-trash-report.json
node scripts/clean-my-mac.mjs clean --report /tmp/cmm-trash-report.json --yes --include-trash --categories trash-bins
```

## 6. Maintenance

### Flush DNS Cache

```bash
node scripts/clean-my-mac.mjs maintenance flush-dns --yes
```

The implementation uses `dscacheutil -flushcache` and sends `HUP` to `mDNSResponder`. If direct execution lacks permission, it tries passwordless sudo (`sudo -n`). If that is unavailable, report maintenance as unavailable instead of prompting for or storing credentials. Because `mDNSResponder` runs as root, this is the common outcome on most machines; when it happens, offer the user the exact command to run themselves (`sudo dscacheutil -flushcache && sudo killall -HUP mDNSResponder`) rather than treating the task as failed.

### Free Up Purgeable Space

```bash
node scripts/clean-my-mac.mjs maintenance purgeable --yes --max-write-mib 256
```

Behavior:

1. Inventories local APFS Time Machine snapshots.
2. Attempts `tmutil thinlocalsnapshots` directly, then through passwordless sudo.
3. Writes bounded incompressible pressure data inside the user's state directory, syncs it, and immediately deletes it.

This is a conservative approximation, not a byte-exact copy of CleanMyMac internals. It never intentionally fills the disk and preserves a free-space reserve.

## 7. Verify and report

After cleaning:

- Read the printed manifest path.
- Confirm `summary.errors` is zero or explain each error.
- Explain that rows moved to Trash can be restored manually until Trash is emptied.
- Do not claim space was actually reclaimed by purgeable maintenance unless a before/after measurement proves it.

## 8. Restore from a Trash move

The manifest records `item.path` and `destination`. Restoration is manual and should use a freshly reviewed manifest entry. Do not write an automatic mass-restore unless the user asks; files may have been intentionally superseded after cleanup.
