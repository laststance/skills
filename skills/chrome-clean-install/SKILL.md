---
name: chrome-clean-install
description: Refresh Chromium-based browsers by backing up profile/cache data, performing complete clean installs (full-reset deletes the app and all macOS traces, then reinstalls the official dmg), restoring bookmarks, and optionally reinstalling store extensions through Chromium External Extensions. Use when Chrome, Chrome Canary, Edge, Brave, Arc, Dia, or another Chromium browser has browser-specific corruption, black screens, Meet/video issues, bad flags, GPU/WebGL cache problems, or profile-state bugs.
---

# Chrome Clean Install

## Purpose

Use this skill to perform a clean-install-style refresh for Chromium-based browsers without losing the old profile. The default workflow moves profile/cache data to a timestamped backup, lets the browser regenerate clean state, and restores bookmarks or store extension install entries only when requested. For a complete clean install, `full-reset` additionally deletes every macOS trace (preferences incl. cfprefsd cache, saved state, crash reporter data, nsurlsessiond downloads, updater tickets, keychain items) and reinstalls the app from the official dmg.

Default browser: `Chrome`. If the prompt includes a browser name, use that name.

## When To Use

- Browser-specific video, WebGL, GPU, black-screen, Google Meet, tab, extension, or flag issues.
- Same account/site works in another browser, so network/account is unlikely.
- User wants a clean install, profile refresh, or “only bookmarks back” recovery.

## Core Workflow

1. Normalize the browser name. If omitted, use `Chrome`.
2. Load `references/browser-paths.md` for known macOS paths.
3. Run a dry run before changing files:
   ```bash
   node scripts/chromium-clean-install.mjs backup --browser "Chrome" --dry-run
   ```
4. Run backup when paths look correct:
   ```bash
   node scripts/chromium-clean-install.mjs backup --browser "Chrome"
   ```
   For a complete clean install of Chrome/Beta/Dev/Canary instead (deletes app + all traces, reinstalls official dmg, still backs up first):
   ```bash
   node scripts/chromium-clean-install.mjs full-reset --browser "Chrome" --dry-run
   node scripts/chromium-clean-install.mjs full-reset --browser "Chrome"
   ```
5. Tell the user to reinstall or relaunch the browser, then test the issue before Sync/extensions/flags return.
6. If bookmarks should return:
   ```bash
   node scripts/chromium-clean-install.mjs restore-bookmarks --browser "Chrome" --from-backup "/path/to/backup"
   ```
7. If installed store extensions should return after the clean profile is validated:
   ```bash
   node scripts/chromium-clean-install.mjs restore-extensions --browser "Chrome" --from-backup "/path/to/backup"
   ```

## Safety Rules

- Move profile/cache data into a backup folder; never delete it. `full-reset` deletes only regenerable macOS traces (preferences, caches, crash logs) after the backup exists.
- Quit the browser before moving or restoring files.
- Restore only `Bookmarks` and `Bookmarks.bak` unless the user explicitly asks for more; never copy `Extensions/` or `Secure Preferences` into the clean profile. `restore-extensions` writes only `External Extensions/<id>.json` install entries.
- If the browser is unknown, require explicit `--support-dir` and optional `--cache-dir`.
- If the user has not launched the reinstalled browser yet, ask them to launch once so the destination profile exists.

## References

- Known browser paths: `references/browser-paths.md`
- Detailed procedure and recovery notes: `references/workflow.md`
- Helper script: `scripts/chromium-clean-install.mjs`
