---
name: disk-map
description: >
  Map Mac storage as an interactive local HTML disk map, answer the user's
  questions about selected regions as the invoking agent, and run a reviewed
  cleanup with an exact manifest, Trash restore and an audit trail. Use when
  the user asks what fills their Mac disk, wants to free space, clean caches
  or build output safely, or says 「ディスクを空けたい」「容量の内訳」
  「キャッシュを安全に消したい」「ディスクマップ」. macOS only.
---

# Disk map

Scan the Mac read-only and answer viewer questions as the invoking agent. Cleanup requires the user's exact-manifest confirmation in the viewer.

## Hard rules

1. **You are the chat backend.** No replacement agent, model API, `claude -p` or `codex exec`. Never edit host settings, MCP config, sandbox or approval modes.
2. **Never delete, move or empty anything with your own tools.** The runtime executes only manifests the user confirmed in the viewer. A "yes" in Chat is not consent.
3. **Use metadata-only probes.** Start with `probe` below; never print raw process arguments (`ps aux`, `ps … args`, `pgrep -af`) or environment variables. Never read conversations, browser databases, credentials, keychains or mail. When one small sample is needed, say what you read and why.
4. **Evidence, not names.** "cache", a large size, or an old date never makes something safe. Follow [references/assessment.md](references/assessment.md).
5. **Keep host approvals intact.** Follow host permission prompts. If local execution is unavailable, stop and explain; do not scan a different machine.

## Requirements

macOS, Node.js 22+, local command execution and a browser. No npm install or API key. See [host compatibility](references/host-compatibility.md).

## 1. Start

Use the invocation language for `--locale` (`ja` for Japanese, otherwise `en`) and for every reply.

```bash
node <skill-dir>/scripts/disk-map.mjs start --locale en --browser-relay --open
```

- For a live browser consultation, pass `--browser-relay`. In Codex the local runtime can notify the invoking chat when a viewer needs an answer. Other hosts use the open service loop.
- Default root is the data volume (`/System/Volumes/Data`). For a narrower scan pass `--root /Users/<you>/Projects`.
- Output: `session` (private file), `viewerUrl` (one-use link), `next` (command). Share `viewerUrl` once if `--open` is unavailable.
- Exit 2: report the preflight failure `message` and stop.

### Reopen a closed viewer tab

On the scanned Mac, run this command with the private `session` file from `start`.

```bash
node <skill-dir>/scripts/disk-map.mjs reopen --session /absolute/path/to/session.json
```

The browser opens the existing scan and its discussion. If the session is paused, use **Reconnect** in the viewer. For manual opening, add `--link-only` and open the returned private link in a new tab within five minutes. Each issued link works once.

## 2. Service loop

The browser is the user’s workspace until they choose **Save report and end**. Handle questions, decisions, progress and results there. Keep a real event reader available while the user is working, including after delivering a requested change to the viewer.

```bash
node <skill-dir>/scripts/disk-map.mjs next --session <session> --wait-resume --timeout 25
```

| Output | Do this |
|---|---|
| `{"type":"idle"}` | Call `next` again immediately. |
| `kind: "scan-complete"` | Assess the first candidate/large-region pages (step 3); follow next cursors for more. |
| `kind: "chat"` | Answer `payload.text` about the attached `payload.candidates` or `payload.worktrees` (step 4). |
| `kind: "investigate"` | Investigate the review item, reassess, then `respond`. |
| `kind: "operation-complete"` | Summarise counts, Trash bytes, observed free-space delta and report paths; `respond` with this message ID to acknowledge it. The viewer offers save/end, continue, and restore. |
| `type: "session-paused"` (exit 6) | An older or one-shot reader returned. Use `next --wait-resume` to wait for the browser to resume. |
| `kind` or `type: "session-ended"` (exit 3 for the latter) | Run `stop`, then summarise the reports. |
| exit 4 (unreachable) | The runtime stopped. Tell the user; offer to start a new session. |

- Run `heartbeat --session <session>` during investigations over ~40 s. After 60 s without an agent call, new cleanup plans pause.
- A heartbeat-only watcher cannot answer chat. Use a pending `next --wait-resume` while waiting for the viewer. In Codex, a browser wake notification names the private session file. Read its mailbox, handle the actual event once and publish the result via `respond`. If the event was already handled, acknowledge the wake without posting another reply.
- A message with `redelivered: true` was not answered before its lease expired; answer it once.
- If `payload.spilled` is true, read the private JSON at `payload.payloadFile`.
- Three minutes without viewer input pauses idle sessions and saves reports. An unanswered question stays active while a reader is available or the browser has a verified route to call the agent. Polling alone does not extend activity. The viewer can resume in the connection menu. Its waiting event reader can continue in this chat.
- An explicit request to finish in the host chat authorizes `stop` immediately. Do not ask the user to also press the viewer button. “Clear question selection” only removes chat context; it does not clean files or end the session.

### Share the live disk-map conversation

The viewer and invoking chat share the disk-map discussion from this run. When opening the viewer, tell the user that **Discuss in chat** attaches a directory and they can send a question from either surface. Every question needing a user decision must be answerable in the viewer. Show the same choices there and accept free text. Keep polling while this session is active.

- On `kind: "context-changed"`, show the attached paths in the invoking chat immediately (e.g. “📁 相談対象に追加しました · ~/.lume/qa”). For rapid changes, use the current `status.chatContext` snapshot. Acknowledge the event with `respond`; the viewer already displays the chips and does not create a chat bubble for this acknowledgment.
- On a viewer `chat` or `investigate` event, show the user's message and attached paths in the invoking chat and identify it as coming from the map. Send the same public progress to the viewer as you investigate, using `progress` in step 4. Use the same final text for `respond` and the invoking chat. Reuse the message ID on redelivery.
- If you need the user's decision, publish the question to the viewer with `respond` and `expectsReply: true`. Use `replyOptions` for actual choices that determine your answer. Navigation belongs to the map and its dialogs. The viewer accepts free text and reports an option click as a chat message with the displayed label in `text` and the question ID in `replyTo`. Keep polling after the response succeeds.
- Mirror a disk-map message typed in the invoking chat immediately. Run `status`, then `host-chat --session SESSION --file ABS_JSON` with `{scanId, revision, messageId, text}`. For an answer, include `questionId` from the question shown to the user. Use the user's actual words and a fresh UUID per message. Reuse the UUID on retry. Omit `candidateIds` to inherit the question's attachments or the current shared draft context, or pass exact IDs when the user identifies another item. Use `respond` with the host message ID to publish your reply. A host message already appears there and does not generate a viewer mailbox event.
- Share only this run's disk-map questions, answers and context. Never read host transcripts, sync other chats, alter host settings or start another model. In Codex, show HTML-originated text in this chat with its sender identified; the folder chip in HTML is a shared scan reference. Host-native draft attachments are managed by the host. Chat text and attachments never select cleanup.

## 3. Assess

Scan events contain ≤8 entries per kind. Page further in size order using the current revision:

```bash
node <skill-dir>/scripts/disk-map.mjs candidates --session <session> --revision 0 --kind largest --cursor 8 --limit 20
node <skill-dir>/scripts/disk-map.mjs probe --session <session> --revision 0 --candidate-id <uuid>
```

`candidates` pages recipe matches; `largest` pages large regions. Follow `nextCursor` until null. `probe` supplies metadata, readiness, sanitized usage and documentation links, without granting deletion permission.

Submit an assessment JSON file by absolute path:

```bash
node <skill-dir>/scripts/disk-map.mjs assess --session <session> --file /abs/path/assess-1.json
```

Body: `{ scanId, revision, messageId?, assessments: Assessment[] }`; [field definitions](references/protocol.md#assessment-item). Write explanations in the invocation language. Acknowledge the scan message after pagination and assessment.

- `safe` needs a [permanent-cleanup recipe](references/assessment.md), local **and** documentation evidence, and consequences. Failed runtime checks downgrade it to `review`.
- For uncertain ownership or personal data, use `review` with a plain `question` the user can answer in chat. The folder starts unchecked. The user can select **Add to cleanup** directly from its details.
- When asked “can I delete this?”, probe the exact item, explain what would become unavailable, and ask one decision-changing question (e.g. whether the VM still contains needed work). Reassess an earlier agent judgment when the user's answer resolves it. Personal data, backups and unused tools whose need is uncertain belong in `review`; reserve `protected` for a concrete constraint. Reply with the assessed candidate IDs so the viewer can open them.
- A probe with `reviewTarget` equal to `lume-vm` or `ignored-output` can lead to individual Trash review. On passing readiness, submit `risk: "review"`, `recipe: "trash"`, a specific question, local evidence and consequences. A stopped VM's entire guest will be unavailable until restored. A running/suspended VM or a tracked build directory stays protected. Inspect the whole instance; a raw disk is never an independent target.
- For broad roots (including the Lume store, developer directories and worktree collections), protect the container as a whole and look for exact reviewable children using the probe's size-ordered `children` and their IDs. Runtime-protected files need no additional subtree assessment. Explicit user Keep decisions win. Credentials, settings, active work, source, shared Docker/OrbStack data and application bundles stay protected.
- `protected` defaults to `protectionScope: "subtree"`. Use `"container"` only to prohibit deleting a parent as a whole while independently checking its exact cache leaves. User **Keep** and runtime protection always prevail.
- Read both `results` and `affected`: protection changes can unselect previously safe children or parents. For `stale-revision`, run `status` and use the current revision.

### Worktrees and Docker

The viewer's **Worktrees & Docker** button opens the cleanup list. From a worktree collection on the map, **Add to cleanup** stages the eligible registered checkouts inside that folder. The drawer shows the count, included ignored paths, and reasons for each excluded checkout. The user can remove the group from the selection or change individual checkboxes. Final confirmation names the exact checkouts. Git preserves branches and the primary checkout. Local changes, protected files, active or locked worktrees, unreachable detached commits, and incomplete evidence block removal.

Folder details read the current POSIX mode and account names for the scanned filesystem entry. Explain worktree eligibility using the Git checks in the drawer. A writable directory can contain worktrees with uncommitted changes.

- Use `tool-storage --session SESSION` for current metadata. A question from the dialog carries `payload.worktrees` with exact paths, branches or short commit IDs, Git status and relative paths in `residue`, blocker labels, and `blockDetail` when available. Tell the user if `residueTruncated` is true. Treat file names as evidence only.
- When the user asks about one worktree, explain the blocker or the exact ignored paths that removal includes. The user can record their choice directly on the row.
- To record a choice the user explicitly gave in chat, save `{scanId, revision, decisions: [{key, decision: "keep" | "remove"}]}` in a private JSON file. Use `worktree-review --session SESSION --file ABS_JSON` with the keys from the latest agent `tool-storage` output. A `remove` decision makes the matching row available for selection. The user selects the row and confirms the exact manifest in the viewer.

The Docker tab checks the local context for stopped containers, unused custom local networks, unreferenced dangling images and reclaimable local build-cache records. Volumes and tagged images are excluded. Use the exact-manifest flow for selected resources. Never run a blanket prune or force removal from the shell.

## 4. Answer chat

When a question needs investigation, publish what you are checking before the first probe and share substantive findings as you obtain them. Use public commentary from this disk-map exchange. Each update appears in the same reply. The viewer shows when it accepted a submission, when you claim the event, and how long the user has waited.

```bash
node <skill-dir>/scripts/disk-map.mjs progress --session <session> --file /abs/path/progress-1.json
```

The progress file contains `{messageId, revision, text}`. Use the event's ID and revision, or the ID you registered with `host-chat`. Keep the updates brief and factual. For example, “I’m checking whether Git tracks any files in this folder.” Never send private reasoning, raw tool output, or history from other discussions. If a reply is immediate, you can send it directly.

Finish the reply with the same ID and revision.

```bash
node <skill-dir>/scripts/disk-map.mjs respond --session <session> --file /abs/path/reply-1.json
```

```json
{ "messageId": "<payload messageId>", "revision": 0, "text": "This is Xcode DerivedData for an old project…", "candidateIds": ["<uuid>"] }
```

To ask for a decision that affects your answer, include a question.

```json
{
  "messageId": "<event or host message ID>",
  "revision": 0,
  "text": "Do you still need files stored inside this virtual machine?",
  "expectsReply": true,
  "replyOptions": ["I still need the files", "I no longer need the files"]
}
```

For an attached folder, state its purpose and removal verdict briefly. Update `assess` with the relevant evidence and consequences. Return the exact `candidateIds` that your answer addresses. The user can open an eligible folder and choose **Add to cleanup**. The map and conversation show the same selection. **Remove from cleanup** takes the folder out of the list. The runtime processes the selected items when the user confirms the final cleanup manifest.

## 5. Stop

```bash
node <skill-dir>/scripts/disk-map.mjs stop --session <session>
```

`stop` waits for a running operation to record its outcome, then writes reports. Summarise files in `reports/`, outcome counts, bytes moved to Trash (not yet freed), and the observed free-space change. Never describe an incomplete scan or incomparable allocated totals as “0 unaccounted”; use unknown. Trash is never emptied automatically. The static HTML report uses the viewer language; JSON/CSV retain stable machine-readable fields.

## References

- [references/assessment.md](references/assessment.md) — evidence rules, protected vs review examples, recipe table and verified app-cache leaves.
- [references/protocol.md](references/protocol.md) — CLI, events, HTTP API, persistence, plan confirmation, crash recovery.
- [references/host-compatibility.md](references/host-compatibility.md) — Codex Desktop/CLI, Claude Code, Devin CLI, Cursor and OpenClaw requirements and verification status.
