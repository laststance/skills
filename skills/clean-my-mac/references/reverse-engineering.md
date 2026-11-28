# Reverse-Engineering Evidence and Fidelity Limits

This skill is a clean-room behavioral reproduction informed by static/runtime observation of installed applications and public Mole documentation. It does not copy proprietary binaries, embedded knowledgebases, or code.

## Targets Observed

- `CleanMyMac_5.app` — bundle `com.macpaw.CleanMyMac5`, version 5.7.4.
- `CleanMyMac_5_CLI.app` — bundle `com.macpaw.CleanMyMac5.CLI`, version 1.0.0.
- `Mole.app` — bundle `com.tw93.MoleApp`, version 1.21.0.
- Public Mole documentation and open-source CLI documentation.

The user-facing path `/Applications/CleanMyMac.app` was not present on the investigated machine; the installed app was `CleanMyMac_5.app`.

## CleanMyMac Evidence

### Junk Cleanup

Static framework symbols exposed scan-task families in `SystemJunkScanning.framework` for:

- system and user logs/caches;
- module and documentation caches;
- deleted users;
- iOS device logs;
- mobile backups;
- Xcode archives;
- simulators and simulator runtimes;
- iOS/macOS/tvOS/watchOS DeviceSupport;
- Xcode DerivedData and CoreSimulator caches.

A non-destructive CLI scan invocation displayed overlapping interactive categories: user logs, DerivedData, device-support folders, module/documentation caches, archives, simulators, and simulator runtimes. The CLI is interactive/TUI-oriented; no stable machine-readable scan format was observed. The CLI also documents a dangerous `--force` mode that skips review; this skill deliberately does not reproduce that mode.

`LegacyScanningCore` models results as hierarchical file nodes with URL/path, size, directory/cloud flags, dates, children, scan tasks, predicates, autoselection, and ignore knowledgebases. The reproduction follows that broad model with flat JSON rows plus group/category metadata.

### AI Clutter

CleanMyMac symbols and strings showed an AI clutter flow with kinds including caches, logs, stale versions, and temporary files. Recovered path fragments include:

- `~/.claude/telemetry`, stats/MCP/plugin cache files, debug/cache folders;
- `~/.codex/cache/codex_apps_tools`, `codex_apps_server_info`, and temporary files;
- Gemini temporary/browser-profile cache locations;
- OpenCode cache/log locations;
- Cursor Agent cache/version locations;
- chrome-devtools MCP profile cache locations;
- Claude/Codex desktop Chromium caches such as `Cache`, `Code Cache`, `GPUCache`, Dawn caches, shared-dictionary cache, and Crashpad output.

Mole's strings additionally exposed cache/download-cache locations for GitHub Copilot (`~/.cache/github-copilot`, `~/.cache/copilot`), QwenWork (`~/.qwenworkcn/cache/dws-releases`), DoubaoWork (`Library/Application Support/DoubaoWork/gecko_cache` and `sandbox_runtime/downloads`), and Devin (`~/.cache/devin`). Session stores, memories, settings, hooks, and model data remain excluded or manual-only.

The reproduction implements these cache/temp/version families but intentionally keeps sessions and worktrees manual-only.

### My Clutter

Symbols indicate that Large Files is implemented internally as `LAOF` with file URL/name, size, kind, creation/modification/access dates, scan rules, and ignore rules. The exact age/threshold rules were not recovered, so the reproduction exposes an explicit `--min-large-mb` threshold rather than pretending to match hidden rules.

Duplicate scanning groups files by a file hash and stores per-file creation/modification dates, size, metadata, autoselection state, and a group hash. The reproduction uses size bucketing plus full SHA-256 content hashing. It never autoselects duplicates because keeper choice depends on user intent.

Similar-image scanning uses image characteristics and incremental grouping. The exact commercial algorithm was not recovered. The reproduction uses a conservative 8×8 average perceptual hash rendered through macOS `sips`, grouped by Hamming distance at most 6. This is a similarity heuristic, not proof of duplication.

### Maintenance

`PerformanceService.framework` exposes task runners/models for:

- Flush DNS Cache;
- Free Up Purgeable Space;
- periodic scripts;
- thinning local snapshots;
- Spotlight reindexing;
- disk-permission repair;
- Mail vacuum/compaction.

The exact embedded Flush DNS and purgeable-space implementations were not recovered as plain scripts. The reproduction therefore uses documented macOS primitives:

- `dscacheutil -flushcache` plus `HUP` to `mDNSResponder` for DNS;
- local-snapshot thinning plus bounded pressure writes for purgeable-space behavior.

The purgeable-space operation is explicitly best-effort. macOS, not this skill, decides when purgeable data is actually reclaimed.

## Mole Evidence

Public Mole documentation describes the Mac app's Clean order:

1. app caches, including browser/cloud-client caches and app logs;
2. developer, AI, communication, and design tool groups;
3. uninstalled-app leftovers;
4. installers left in Downloads/Desktop for over two weeks;
5. System Data such as local Time Machine snapshots, system caches/logs, old macOS installers, and stale wallpaper downloads;
6. Trash last.

Static strings in the Mac app also exposed wallpaper-specific locations: `~/Library/Application Support/com.apple.wallpaper/aerials/videos` for aerial videos and the wallpaper agent's `com.apple.wallpaper.caches` container cache for render data. The reproduction treats render cache as regenerable and large aerial videos as manual-review downloads.

It also documents important safety behavior:

- hardlink-aware sizing;
- running app caches are skipped;
- package caches with real rebuild cost are review-only;
- generated project output is review-only;
- downloaded dependency directories such as `Pods` and `venv` are not offered;
- backups, local iCloud files, virtual machines, and models are managed separately.

For AI Cleanup & Care, public documentation describes three bands:

1. caches and old versions, selected;
2. sessions and worktrees, unselected;
3. idle tools and maintenance, unselected.

It explicitly excludes memories, plans, and skills. For local models, only Ollama models unused for a month are listed and removal goes through `ollama rm`, preserving shared blobs. The reproduction scans AI caches/old versions and inventories sessions/worktrees, but does not implement model removal or idle-tool uninstallation.

## Deliberate Fidelity Limits

The reproduction is not byte-exact in these areas:

- opaque `.cmmkb` knowledgebase contents;
- exact CleanMyMac autoselection thresholds;
- exact duplicate autoselection/keeper heuristics;
- exact similar-image computer-vision pipeline;
- exact privileged helper scripts;
- application uninstaller/remnant ownership attribution;
- Ollama usage-aware model removal;
- GUI review interactions.

The reproduction also deliberately omits or reduces these high-risk behaviors rather than guessing them:

- universal-binary thinning and language-file removal, because both mutate application bundles;
- document-version database cleanup, because ownership and recoverability are opaque;
- broken preference/login-item repair beyond inventory maintenance notes, because a malformed or orphaned file is not automatically junk;
- deep Apple Mail mailbox rewriting, limiting mail coverage to the separate Mail Downloads folder;
- uninstalled-app remnant attribution, because Mole's evidence model uses signing, receipts, containers, observed writes, and vendor ownership data that cannot be safely approximated by reverse-domain name matching.

These gaps are resolved in favor of safety: scan/report/manual review rather than hidden automatic deletion.

## Prohibited Reuse

Do not copy or redistribute:

- CleanMyMac or Mole binaries/frameworks;
- embedded proprietary knowledgebases;
- large verbatim string tables;
- decompiled proprietary code.

Use only behavioral facts, high-level category mappings, and publicly documented command semantics when extending this skill.
