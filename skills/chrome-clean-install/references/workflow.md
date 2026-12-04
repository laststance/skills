# Workflow

## Clean Refresh

1. Identify browser; default to `Chrome`.
2. Run `backup --dry-run` and verify app/user data/cache paths.
3. Run `backup`. The script:
   - quits the app with AppleScript,
   - kills the browser process if it is still running,
   - moves user data/cache dirs into a timestamped backup,
   - writes `manifest.json`.
4. Reinstall the app if requested, or relaunch it to regenerate a clean profile.
5. Test the original issue before enabling Sync, installing extensions, or changing flags.
6. Restore bookmarks only after the clean profile is created.
7. Restore extensions only after the issue stays fixed in the clean profile; otherwise extensions can reintroduce the failure.

## Restore Bookmarks Only

Run:

```bash
node scripts/chromium-clean-install.mjs restore-bookmarks \
  --browser "Chrome Canary" \
  --from-backup "$HOME/Desktop/google-chrome-canary-clean-backup-YYYYMMDDHHMMSS"
```

The script copies `Bookmarks` and `Bookmarks.bak` from the backup profile into the current profile. It first backs up any current destination bookmark files to Desktop.

## Restore Store Extensions

Run a dry run first, then restore:

```bash
node scripts/chromium-clean-install.mjs restore-extensions \
  --browser "Chrome" \
  --from-backup "$HOME/Desktop/google-chrome-clean-backup-YYYYMMDDHHMMSS" \
  --dry-run

node scripts/chromium-clean-install.mjs restore-extensions \
  --browser "Chrome" \
  --from-backup "$HOME/Desktop/google-chrome-clean-backup-YYYYMMDDHHMMSS"
```

The script scans the backup profile's `Secure Preferences` (falling back to `Preferences`) and writes `<user-data>/External Extensions/<extension-id>.json` for user-installed or external-download extensions that have HTTPS update URLs. On the next launch, Chromium downloads current extension builds from those URLs. macOS normally shows an external-extension confirmation; the user must approve it.

This restore is intentionally not a binary/profile copy:

- Extension settings, permissions, enabled/disabled state, cookies, and storage are not restored.
- Unpacked, component, policy, command-line, stale, and non-HTTPS-update extensions are skipped and listed in `restore-extensions-report.json`.
- Existing destination `External Extensions/*.json` files are copied to the timestamped backup before overwrite.
- `External Extensions` lives at the user-data root rather than inside a profile, so Chromium can offer the install in every local profile, not only the profile passed with `--profile`.

## Profiles

Default profile is `Default`. If the user used a different profile, pass:

```bash
--profile "Profile 1"
```

If unsure, inspect folders under the old user data dir in the backup and look for `Bookmarks`.

## Interpreting Results

- Issue fixed before Sync/extensions: old profile/cache/flags/extension state likely caused it.
- Issue returns after Sync: synced settings/extensions may be reintroducing the problem.
- Issue persists on a clean profile: app binary, OS graphics stack, browser channel bug, or site/browser compatibility remains likely.

## Recovery

Do not delete backups until the user confirms the browser works for several days. To undo the refresh manually, quit the browser, move the regenerated user data/cache dirs aside, and move the backup dirs back to their original locations.
