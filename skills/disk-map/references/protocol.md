# Runtime protocol

All persisted records use `schemaVersion: 1`. Byte counts are decimal strings. IDs are UUIDs, never paths. The server-side state is authoritative.

## Files

`~/Library/Application Support/disk-map/runs/<runId>/` (directory 0700, files 0600; `--state-dir` overrides for tests):

| File | Content |
|---|---|
| `config.json` | Root, home, Trash, locale, preflight checks |
| `session.json` | Port, origin, **agent credential**, one-use viewer link. Never share it |
| `runtime.log` | Server stderr |
| `scan-r<revision>.jsonl` | Incremental per-folder records written while scanning |
| `mailbox.jsonl` | Every viewer→agent message and its answered marker |
| `journal.jsonl` | Cleanup `intent` (fsync before mutation), `staging`, and `outcome` records |
| `state.json` | Candidates, chat and current-revision worktree decisions at the last report |
| `reports/` | `summary.json`, `operations.jsonl`, `operations.csv`, `skipped-failed.json`, `snapshot-<time>.html` |

## CLI

| Command | Result | Exit codes |
|---|---|---|
| `start [--root ABS] [--state-dir ABS] [--locale en\|ja] [--browser-relay] [--open]` | Preflight, reconcile old journals, spawn the detached runtime, print `{ session, viewerUrl, runId, runDir, root, checks, next }` | 0, 1 usage, 2 preflight |
| `reopen --session ABS [--link-only]` | Open a fresh one-use link to the running session in the default browser. With `--link-only`, return the private link for manual opening. | 0, 1 usage, 4 unreachable, 5 rejected |
| `next --session ABS --timeout 25` | One event, idle, ended, or paused. Add `--wait-resume` to wait across an idle pause | 0, 3 ended, 4 unreachable, 5 rejected, 6 paused |
| `candidates --session ABS --revision N [--kind candidates\|largest] [--cursor N] [--limit 1..20]` | Descending size page: `items`, `total`, `nextCursor`; revision-bound | 0, 1, 4, 5 |
| `probe --session ABS --revision N --candidate-id UUID` | Metadata, sanitized usage labels, readiness and documentation; no selection or mutation | 0, 1, 4, 5 |
| `resume --session ABS` | Explicitly resume a paused session; old plans stay invalid | 0, 4, 5 |
| `heartbeat --session ABS` | Renews the agent lease and active message leases | 0, 4, 5 |
| `watch --session ABS [--interval 45]` | Renews ongoing work only; cannot receive a question. Exits on end or pause | 0 ended, 4 unreachable, 6 paused |
| `host-chat --session ABS --file ABS_JSON` | Mirror an invoking-chat question and snapshot its attachments | 0, 4, 5 |
| `respond --session ABS --file ABS_JSON` | `{ messageId, revision, text, candidateIds?, expectsReply?, replyOptions? }` | 0, 4, 5 |
| `assess --session ABS --file ABS_JSON` | `{ scanId, revision, messageId?, assessments[] }` → `results` and cascading `affected` risk/selection changes | 0, 4, 5 |
| `tool-storage --session ABS` | Current metadata inventory for linked worktrees and the local Docker context | 0, 4, 5 |
| `worktree-review --session ABS --file ABS_JSON` | Atomically record a batch of explicit worktree review decisions | 0, 1, 4, 5 |
| `status --session ABS` | Phase, revision, progress, agent lease, summary | 0, 4, 5 |
| `stop --session ABS` | Waits for a running operation (≤120 s) to record its outcome, writes reports, exits | 0, 4, 5 |

`start` also accepts `--home ABS` and `--trash-dir ABS` for isolated fixtures, and `--file-node-threshold BYTES` (default 1 MiB: smaller files are aggregated into their folder). Bodies are read from files; nothing is shell-interpolated. No command accepts a confirmation nonce, a deletion path or argv.

## Events (`next`)

```json
{ "type": "event", "messageId": "<uuid>", "kind": "chat", "delivery": 1, "redelivered": false, "createdAt": "…", "payload": { … } }
```

| Kind | Payload |
|---|---|
| `scan-complete` | `scanId`, `revision`, `root`, `volume`, compact `coverage`; first ≤8 `candidates` and `largest`, `candidateCount`, `largestCount`, `candidatesNextCursor`, `largestNextCursor`, `changedCandidateCount` |
| `operation-complete` | After cleanup or restore and report writing: `scanId`, `revision`, `planId`, `operation`, per-plan `counts`, `metrics`, `reports` (null if writing failed). Acknowledge with `respond`. |
| `chat` | `scanId`, `revision`, `text`, `candidates[]` (selected scan regions), optional `worktrees[]` (selected worktree inventory rows), `replyTo` when answering a question |
| `context-changed` | `scanId`, `revision`, current `context[]` containing IDs and paths |
| `investigate` | Same shape as `chat` for a review item the user wants investigated |
| `session-ended` | The user ended the session in the viewer |

Leases: a delivered message is leased for 60 s. Without an answer it is delivered again with the same `messageId` and `delivery + 1`. Answers are idempotent; a duplicate returns `{ duplicate: true }` and is not shown twice. A reply whose `revision` differs from the current scan is shown with a stale note.

Both full and unchanged state responses include `agent.connection`. Its `consumer` is `listening` during a live long poll, `working` while a claimed event has an active lease, and `idle` otherwise. `lastConsumerAt` records contact from a real consumer. The separate `relay` field reports `unsupported`, `checking`, `available`, `waking`, `unconfirmed` or `failed`, with `lastCheckedAt` for its latest check. The viewer measures its own link to the loopback runtime with authenticated state requests. Observer status calls and a passive watcher provide no evidence of a listener. A confirmed operation already running finishes and records its outcomes.

With `--browser-relay` the runtime can send a fixed mailbox notification to the UUID of the invoking Codex chat through the installed CLI's `codex queue --thread … --message … --resume`. Codex may enqueue the notice while an earlier turn is busy. The relay reports readiness or dispatch separately from a reader claiming an event. Viewer requests cannot select a host, destination thread, prompt, shell command or credential.

After 180 seconds without viewer input, a completed scan with no running operation or pending/leased event pauses. An explicit unanswered question delays the pause while the host is reading or the browser has a verified wake route. An available wake route lets the user answer after the host lease expires. The first current-revision reply to a user message gives the viewer another 180 seconds to read it and follow up. GET polling and agent heartbeats are not activity. Reports are saved and pending plans invalidated. `next` returns `{type:"session-paused", reports, message}` (exit 6); a reader using `--wait-resume` stays available for the viewer to resume. The viewer stays readable. Explicit viewer/agent `resume` permits investigation again, without restoring consent. User-requested `stop` is valid from the host chat or paused state.

Agent pages contain ≤20 items and a 20 KB item-detail budget (a single unusually large item remains intact). Sort: allocated bytes descending, path as tie-breaker. Continue with the returned cursor; discard old cursors after revision changes. The viewer still groups tiny unassessed items; agent pages expose their individual IDs. Oversized events spill to private JSON files, referenced by `payload.spilled` and `payload.payloadFile`.

An agent candidate/probe may include `reviewTarget: "lume-vm" | "ignored-output" | null`. For these targets the probe reports live Trash readiness even while the tile is protected. The assessment must specify individual Trash review, a question, local evidence and consequences. Viewer chat replies with candidate IDs link back to their details. A rescan requires a fresh assessment of these targets.

Process argv is classified privately inside the runtime to distinguish active npm installs from resident exec daemons. Only allowlisted app/recipe labels leave that boundary; raw arguments, environment and process lines never enter probe results or reports. Open-file checks also cover CLI cache roots and report PIDs with known process labels. `next --timeout` supports 1–300 seconds; choose a shorter wait when required by the host.

## Shared chat and directory attachments

The viewer calls `POST /api/chat-context` with `{scanId, revision, action, candidateId?}`. The actions are `add`, `remove`, and `clear`; add/remove need an exact scan ID. The session stores at most 16 references. Both `status` and viewer state expose the same `chatContext`. Adding a directory wakes the agent with a `context-changed` event. Its `respond` acknowledges delivery without creating a transcript entry. Browsing another tile does not change attachments. Rescanning clears the draft context; sent messages retain their original paths.

`host-chat --session SESSION --file ABS_JSON` is an authenticated agent operation for a disk-map message typed in the invoking chat. Its body is `{scanId, revision, messageId, text, candidateIds?, questionId?}`. The host supplies a UUID to make retries idempotent. Omitting candidate IDs inherits the prompt's attachments when answering or snapshots the active draft context. Host and viewer messages appear in the same ordered transcript with their attached paths. A host message never generates a second mailbox event. The invoking agent reflects viewer messages and its replies in the host chat during the service loop.

An agent can set `expectsReply: true` in `respond` to publish a question. `replyOptions` adds one to eight unique, non-empty, single-line labels (up to 240 characters each) and implies `expectsReply: true`. The viewer state and agent `status` include `outstandingQuestionId` for the latest unanswered question in the current revision. A new prompt supersedes older prompts. The runtime rejects user answers when the session is paused or ended, or the question has become stale. Repeated `respond` calls for the same message return the original agent message ID.

The viewer submits a choice with `POST /api/chat-choice`, passing the current `scanId`, `revision`, `questionId` and zero-based `optionIndex`. The server stores the displayed label as an ordinary user chat message and delivers it to the agent with the original discussion context. Host and viewer text submissions may include `questionId` to bind the answer to the question the user saw. A recorded answer closes its choices on both surfaces. Both viewer submission endpoints accept an optional UUID `requestId`. The runtime uses it as the message ID. An exact retry returns that ID even if the original submission closed the question. Reusing the ID with a different payload returns `message-conflict`.

### Public reply progress

After a state response advertises `stateWait: true`, the viewer can keep one authenticated state read open for up to 900 ms. Publishing progress or a reply releases that read. Opening the viewer and refreshing after a click both read immediately. A state read leaves the agent lease, viewer activity time and cleanup selections untouched.

`progress --session SESSION --file ABS_JSON` calls `POST /agent/progress` with `{messageId, revision, text?, updateId?, streamId?, sequence?, delivery?}`. It applies to a claimed viewer chat or investigation event, or a message mirrored through `host-chat`, in the current scan revision. When present, `delivery` must match the viewer event's current delivery count. A progress call without text marks the reply as active. Text contains a public update of up to 16,000 characters. The viewer places progress inside a single assistant reply. Publishing the final answer through `respond` keeps the same reply ID and ends progress.

The caller may use a UUID `updateId` for an idempotent standalone update. A live text source uses `streamId` (up to 200 characters) and a positive integer `sequence` instead. Each higher sequence replaces that stream's accumulated text. Lower or repeated sequences return the existing ID without changing the reply. A reply holds up to 32 updates and 32,000 characters of progress. Progress after a final answer returns its existing ID. This channel carries only public text from the current disk-map conversation.

The viewer shows accepted messages as queued until the agent claims the exact event. A claim or publication of progress gives the viewer a recent-work signal. After a prolonged gap, the conversation shows waiting status and continues to show elapsed time. For final replies, `candidateIds` default to the attached folders. The viewer resolves their purpose and current verdict against the same server-owned candidates used for map selection.

## Worktree review

Worktree rows from either inventory endpoint expose `residue` (Git status and relative paths), `residueTruncated`, `blocked`, `blockDetail`, and `review` where an otherwise eligible worktree has ignored paths that require a decision. `review` contains a 64-character lowercase hexadecimal evidence key and the exact ignored `paths`. Each row has `decision: null | "keep" | "remove"`. The latest viewer inventory ID and worktree row indexes can be attached to `POST /api/chat`. The server adds the selected rows to the chat event and transcript as `worktrees[]`, including rows with blockers. These attachments record the evidence shown at the time of the question.

```json
{
  "scanId": "<scan UUID>",
  "revision": 0,
  "decisions": [{ "key": "<key from the latest agent inventory>", "decision": "remove" }]
}
```

The agent sends 1–500 unique keys from its latest inventory through `worktree-review`. The viewer can send the same decisions with its current inventory ID and review version. The runtime rechecks the evidence for every key before applying any decision. Changed evidence, unknown keys, stale decisions, or a stale revision reject the complete batch. A successful change bumps `worktreeReviewVersion`, invalidates unconfirmed plans, and updates `worktreeDecisions` by evidence key. A new scan revision clears the decisions. A matching `remove` decision makes the worktree selectable in the viewer. The user confirms a separate exact manifest, and the runtime rechecks the evidence before removal.

The worktree checker verifies two known artifacts under Git-ignored `node_modules` directories. It compares the installed Electron 45.3.3 macOS bundle's files and links to fingerprints computed from both upstream release archives and checks the app-builder-lib root certificates against the exact file from its 26.18.0 npm tarball. These checks use local files. The baseline archive checksums are in the release's `SHASUMS256.txt`. [Electron 45.3.3 release](https://github.com/electron/electron/releases/tag/v45.3.3) · [app-builder-lib tarball](https://registry.npmjs.org/app-builder-lib/-/app-builder-lib-26.18.0.tgz)

## Assessment item

```ts
type Assessment = {
  candidateId: string;                       // UUID from an event
  risk: 'safe' | 'review' | 'protected' | 'blocked';
  purpose: string; reason: string;           // ≤ 500 / 2000 chars
  consequences: string[];                    // ≤ 10
  evidence: { kind: 'local' | 'documentation'; reference: string; checkedAt: string }[]; // documentation = https URL
  recipe: 'build-output' | 'derived-data' | 'app-cache' | 'npm-cache' | 'pnpm-store' | 'uv-cache' | 'trash' | null;
  question: string | null;
  reclaimableBytes?: string | null;
  protectionScope?: 'container' | 'subtree'; // only with risk=protected; default subtree
};
```

Unknown fields (for example `argv`, `command`, `path`) are rejected with `400 unknown-field`. Body limit 1 MiB.

## HTTP API

Loopback only (`127.0.0.1`, OS-assigned port). Exact `Host` required. The viewer, assets and API share one origin; there is no CORS.

| Endpoint | Role | Notes |
|---|---|---|
| `GET /`, `/viewer.css`, `/viewer.mjs`, `/treemap.mjs`, `/i18n.mjs` | public | CSP `default-src 'none'; script-src 'self'; …`, `no-store` |
| `POST /api/session` | bootstrap | Consumes the one-use fragment token, returns a viewer bearer credential |
| `POST /agent/viewer-link` | agent | `{}` issues a new one-use viewer link valid for five minutes without replacing active viewers or other unused links. |
| `GET /api/state?after=N&waitMs=900` | viewer | Returns the current snapshot or `{ unchanged: true }` when the sequence still matches. Optional `waitMs` (0–1000, default 0) waits for the next change. Both responses include `stateWait: true`. |
| `GET /api/tree?parentId=ID&cursor=C` / `?q=TEXT` | viewer | ≤ 300 entries, previews for the first 40, remainder aggregate, next cursor; or a name search |
| `GET /api/permissions?scanId=ID&revision=N&candidateId=ID` | viewer | Reads the current POSIX mode, owner and group for the exact scanned entry. Returns `permissions: null` if the entry cannot be read or its device/inode changed. |
| `POST /api/tool-storage` | viewer | Inspect linked worktrees and Docker objects. Returns a revision-bound inventory with row eligibility and selection indexes. |
| `POST /api/worktree-review` | viewer | `{ scanId, revision, inventoryId, worktreeReviewVersion, decisions: [{ key, decision }] }`. Recheck ignored paths before recording a viewer decision. |
| `POST /api/tool-plans` | viewer | `{ scanId, revision, inventoryId, indexes, candidateIds? }`. Seal the selected tool rows and optional selected map candidates in one manifest. |
| `GET /agent/tool-storage` | agent | Read-only inventory for storage questions. Leaves the viewer selection and plans intact. |
| `POST /agent/worktree-review` | agent | `{ scanId, revision, decisions: [{ key, decision }] }`; current evidence required for the whole batch |
| `POST /api/chat-context` | viewer | Add, remove, or clear composer attachments |
| `POST /api/chat` | viewer | `{ scanId, revision?, candidateIds, text, inventoryId?, worktreeIndexes?, questionId?, requestId? }`; worktree attachments require a revision, the current viewer inventory ID, and 1–500 unique indexes |
| `POST /api/chat-choice` | viewer | `{ scanId, revision, questionId, optionIndex, requestId? }`; appends the chosen label and its original context as a user chat message |
| `POST /api/selection` | viewer | `{ scanId, revision, candidateIds, selected }`; eligible, non-overlapping items only |
| `POST /api/stage-trash` | viewer | `{ scanId, revision, candidateId }`; checks one scanned personal file or folder for Trash and records the explicit selection |
| `POST /api/decisions` | viewer | `{ candidateId, revision, choice: keep\|trash\|investigate }`. The folder action sends optional `?ifDecision=none\|keep\|trash\|investigate` to bind the change to the displayed choice. A superseded choice returns `409 stale-decision`. A retry of an already selected addition succeeds. |
| `POST /api/plans` | viewer | `{ scanId, revision, candidateIds }` → manifest, `manifestHash`, `nonce`, `expiresAt` |
| `POST /api/plans/:id/confirm` | viewer | `{ manifestHash, nonce }`; single use, 120 s, same viewer session, same revision and selection epoch |
| `POST /api/restores` | viewer | `{ operationId, destinationMode: original\|sibling }` → restore manifest (confirm with the same endpoint) |
| `POST /api/rescan` | viewer | New revision; unchanged candidates keep their ID and assessment, decisions reset |
| `POST /api/export`, `POST /api/end` | viewer | Write reports / end the session. Optional `{download:true}` also returns the saved inert snapshot as `download:{filename,html}` for a browser download |
| `POST /api/activity`, `POST /api/resume` | viewer | Actual input / resume; exact Origin and viewer credential required |
| `POST /api/reconnect` | viewer | `{}` reopens a paused session and requests a reader. It preserves queued messages and choices. |
| `GET /agent/next`, `POST /agent/heartbeat`, `POST /agent/responses`, `POST /agent/assessments` | agent | Agent credential; rejected when `Origin` or `Sec-Fetch-Site` is present |
| `POST /agent/host-chat` | agent | Append a host question with its captured context |
| `POST /agent/progress` | agent | Update the public reply for a delivered chat message in place |
| `GET /agent/status`, `POST /agent/stop` | agent | Additions used by the `status` and `stop` commands |
| `GET /agent/candidates`, `POST /agent/probe`, `POST /agent/resume` | agent | Revision-bound pages, sanitized investigation, explicit resume |

Mutations from the viewer require the exact `Origin`. Errors are `{ error: { code, message } }`: 400 validation, 401 missing/expired session, 403 role/origin/host, 404 unknown, 409 stale/overlap/expired/ended, 413 body too large (64 KiB, assessments 1 MiB), 415 not JSON, 500 without stack traces.

## Plans and execution

1. The manifest lists each target's path, identity (device, inode, uid, kind, mtime/ctime ns), operation, metadata digest, bytes, consequences, whether it is irreversible, and the fixed command for CLI recipes. Parent/child overlaps are rejected. Items that changed since the scan or Trash selection are excluded and unchecked.
2. Any selection, assessment, identity or revision change increments an epoch that invalidates unconfirmed plans.
   Planning captures that epoch before asynchronous checks and rejects changes before sealing. A changed review question or consequence clears the earlier Trash decision; Keep survives reassessment. Protected and kept descendants block their containing target. Container-only assessments block the exact parent and its ancestors, allowing independent child assessment. Runtime protections and user Keep cannot be relaxed by this scope.
3. Entries run sequentially. Before each: canonical parent (no links), identity, ownership, protection rules, metadata digest (no new/removed/changed descendants, no protected names, no other volume), recipe checks and process/open-file checks. Any mismatch → `skipped`.
   CLI recipes receive the same subtree checks. Verification refuses subtrees over 500,000 entries instead of executing an unverifiable cleanup. Enclosing Git context is checked again immediately before execution.
   Consent and preservation are rechecked after asynchronous readiness work, immediately before each mutation starts. If they change after staging, the staged data is preserved and its recovery path is reported. Already-started filesystem operations or external commands cannot be rolled back by a later assessment.
4. Permanent removal renames the target into an exclusive sibling `.disk-map-staging-*` directory, re-validates the moved tree, then removes it. A mismatch keeps it there and reports the recovery path.
5. Trash moves use an exclusive `~/.Trash/disk-map-<operationId>/` wrapper and `rename` only. Another volume, permission errors or an unsafe Trash path fail closed; nothing is copied or deleted.
6. Restore uses `link`+`unlink` (files) or an exclusive placeholder + `rename` (folders), so an occupied destination is never overwritten. `sibling` restores to `<path>.restored-<uuid>`.
   A restore plan must still identify the device/inode/kind recorded by the original Trash move; replacement items are rejected.
7. After a crash, `start` closes every `intent` without an `outcome` as `interrupted` (source still present) or `unknown`, reports any staging/Trash location, and never replays it.

## Space accounting

`unaccountedBytes` is null when coverage is incomplete, volume data is unavailable, or allocated totals exceed volume usage. `accountingStatus` explains the case; it is never clamped to a misleading zero. Free space is labeled as the last measurement. The static HTML shares viewer translations; JSON/CSV keep stable machine fields.

Reported separately: `representedBytes` (allocated bytes of planned items), `estimatedReclaimableBytes` (null when any item is unknown; Trash moves count 0), `permanentCleanupBytes`, `trashMovedBytes` (not freed until the Trash is emptied), `cliReportedBytes` (only tools that print bytes), and `observedFreeDeltaBytes` (fresh `statfs` after minus before, whole volume, includes unrelated writes). A CLI target that disappears is `observed-missing`, not a direct deletion event. Hard links are counted once per (device, inode); APFS clones, compression, snapshots and purgeable space mean allocated bytes are not a promise of freed space.
