# Scan Policy

This matrix is the safety contract for `scripts/clean-my-mac.mjs`. It is deliberately more conservative than the commercial tools when exact internal rules are opaque.

## Category Matrix

| Category | Examples | Default selection | Default action | Notes |
|---|---|---:|---|---|
| `system-junk` / User Cache Files | direct children of `~/Library/Caches`, known Chromium profile cache leaves, plus known Adobe/Spotify media-cache locations | usually selected | Trash | skipped when the owning app appears to be running; Apple/system-service, CloudKit, updater, package-manager, Homebrew, Playwright, SwiftPM, JetBrains and other high-download/rebuild-cost caches are manual; browser cookies/history/login state are excluded |
| `system-junk` / User Log Files | direct children of `~/Library/Logs` | selected | Trash | diagnostic/rotatable logs |
| `system-junk` / System caches/logs | `/Library/Caches`, `/Library/Logs` children | never selected | inventory only | marked `requiresAdmin` |
| `system-junk` / Xcode caches | DerivedData, device logs, CoreSimulator caches | selected | Trash | regenerable developer junk |
| `system-junk` / Xcode large data | Archives, DeviceSupport, simulator runtimes | never selected | inventory/manual | potentially useful or re-downloadable but large |
| `system-junk` / Mobile backups | `MobileSync/Backup` children | never selected | inventory/manual | backups are user data |
| `ai-clutter` / caches | Claude/Codex/Gemini/OpenCode/Cursor/chrome-devtools MCP cache and temp paths | selected | Trash | excludes memories, plans, skills, settings, hooks, transcripts except manual old-session rows |
| `ai-clutter` / old versions | superseded Claude Code/Cursor Agent version directories | selected | Trash | current symlink target and newest version are preserved |
| `ai-clutter` / sessions | old Claude/Codex/OpenCode session files | never selected | inventory/manual | retention is a user preference, not a universal junk signal |
| `ai-clutter` / worktrees | `.claude/worktrees`, `.codex/worktrees` children | never selected | inventory/manual | may contain unmerged commits or active agent state |
| `mail-attachments` | Mail Downloads children | never selected | inventory/manual | downloaded attachments can be user data |
| `trash-bins` | user/volume/iCloud Trash children | never selected | permanent only when explicitly requested | irreversible because already in Trash |
| `large-files` | files ≥ threshold | never selected | inventory/manual | size is not proof of junk |
| `duplicates` | same size + SHA-256 | never selected | inventory/manual | keeper is heuristic; duplicates may be intentional |
| `similar-images` | perceptual 8×8 average-hash groups | never selected | inventory/manual | heuristic similarity is not equality |
| `mole-clean` / old installers | `.dmg`, `.pkg`, `.iso` in Downloads/Desktop older than 14 days | never selected | inventory/manual | may still be needed for reinstall/license recovery |
| `mole-clean` / project output | `build`, `dist`, `target`, `.build`, `.next`, `DerivedData`, `__pycache__`, `coverage` | never selected | inventory/manual | can usually rebuild, but review project context first |
| `mole-clean` / wallpaper data | aerial wallpaper videos, wallpaper render cache | render cache selected; videos manual | Trash | videos are large re-downloads, so network cost is reviewed |
| `mole-clean` / local snapshots | APFS Time Machine snapshots | never selected | maintenance command | represented as command rows, not file paths |
| `mole-clean` / macOS installers | `Install macOS*.app` | never selected | inventory/manual | large but sometimes intentionally kept |

## Hard Exclusions

The scanner/walker avoids or the cleaner refuses these classes even if a report row appears malformed:

- filesystem root, home root, `/System`, `/usr`, `/bin`, `/sbin`, `/private/etc`;
- application bundle contents under `*.app/Contents/` except inventoried macOS installers;
- Photos/Music/video library packages (`*.photoslibrary`, `*.musiclibrary`, `*.imovielibrary`, etc.), because deleting individual package members can corrupt the library;
- `Library` as a broad My Clutter scan root component, because it mixes caches with credentials and application state;
- hidden agent-configuration roots (`.claude`, `.codex`, `.cursor`, `.gemini`) during generic clutter walking;
- package/dependency directories such as `node_modules`, `.npm`, `.pnpm-store`, `.yarn`, `.gradle`, `.cargo`, `.rustup`;
- AI memories, plans, skills, settings, hooks, MCP configuration, and prompt/instruction files;
- local model blob/manifest stores. Ollama models should be removed through `ollama rm` after a separate explicit review, not by deleting files directly.

## Running App Cache Rule

Commercial cleaners skip running applications because open cache files can be recreated or corrupted during deletion. The reproduction uses a conservative executable-name token match:

- reads `/bin/ps -eo comm=` executable names only;
- does not match arbitrary command-line arguments;
- leaves ambiguous/running caches unselected.

This is intentionally imperfect in the safe direction. A cache that belongs to a closed app may remain manual if the process-name match is unclear, but a running app's cache should not be preselected.

## Review Model

Report rows contain:

- `category`, `group`, `path`, `size`, `kind`;
- `preselected`, `requiresAdmin`, `review`, `reason`;
- manual-review metadata such as `duplicateOf`, `similarTo`, or `sha256` when applicable.

Before moving a file, the cleaner rechecks existence, kind, file size/mtime, and recursive directory size. Changed rows are skipped unless `--allow-changed` is explicitly supplied. Prefer rescanning over overriding.

Analytical categories (`large-files`, `duplicates`, `similar-images`) may intentionally overlap because each row carries different review metadata. Action inventory rows are deduplicated by path, and the cleaner additionally deduplicates selected rows by path so a file is never processed twice in one clean run. Rows nested inside another selected directory row are skipped as `covered by selected directory`, because the parent move already carries them; analytical rows inside a large generated-output directory therefore do not produce errors when both are selected.

## Trash Semantics

For normal rows the script performs a rename into the user's Trash directory with a collision-resistant `.cmm-<timestamp>` suffix. This is recoverable but does not preserve Finder's original-location metadata. The JSON manifest is therefore the restore record.

Rows already inside Trash are permanent rows. They are not selected by default, even with `--include-manual`; use `--include-trash` explicitly.
