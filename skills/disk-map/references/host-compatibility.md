# Host compatibility

disk-map needs the **same agent that invoked the skill** to keep running local commands on the Mac being inspected. Run `start` once, use `next`, `assess`, `progress`, `respond`, and `heartbeat` in the loop, then run `stop`. Follow the host's existing approval flow.

Common requirements on every host:

- The command runs on the target Mac (not a cloud VM, container or remote sandbox). `start` refuses non-macOS platforms with exit code 2.
- The runtime is a detached `node` process bound to `127.0.0.1`. The host must allow a background process to outlive one command and allow loopback networking. If the host kills child processes when a command ends, the next `next` call exits 4 (`runtime-unreachable`); tell the user the host cannot keep the session alive.
- Writing the reply/assessment JSON files and reading `~/Library/Application Support/disk-map/` must be allowed.
- Cleanup moves into `~/.Trash`. Some macOS privacy settings (Full Disk Access for the terminal/host app) are needed for this; without them the move fails closed and is reported as `failed`. Do not change privacy settings for the user.
- `next` defaults to 25 seconds and accepts up to 300; keep the wait below the host's per-command limit. An optional `watch` process maintains connectivity between turns and exits when the session pauses or ends.
- Use `next --wait-resume` to remain available across a browser pause. A one-shot reader may see exit 6. The viewer can resume this run and invalidate old plans in place. An explicit finish request in the host chat goes directly to `stop`.

## Browser continuity

Use `start --browser-relay` when opening a consultation in the browser. In a local Codex chat the runtime pins the invoking thread UUID and looks for the installed CLI’s `queue --resume` command. A viewer action can call the same chat, including after the previous agent turn has finished. The normal CLI may start its local queue service. When a turn is already running, Codex can queue the notification for its owner. The connection menu distinguishes a reachable local map, a pending notification and an actual event consumer. It also exposes reconnection and session resume.

On hosts without this queue command, keep a `next --wait-resume` reader in the invoking chat. The viewer reports that on-demand calling is unavailable on that host. A stopped runtime or a shut-down host can only respond after it is running again.

### Public progress from the invoking agent

Use `progress` whenever the agent has a public update during an investigation. The same agent finishes the reply with `respond`. This is the service-loop path for all hosts.

For Codex, the runtime also attempts to join the exact invoking thread when its existing shared App Server lists that thread and confirms the active turn after a disk-map claim. It requests turn metadata with item contents omitted. While that turn handles the same message, the runtime accepts assistant items with a public phase and streams their text as it arrives. Moderated items, async delivery, other threads, tool output, and reasoning stay out of the viewer. The subscription closes on final publication, an ownership change, or a connection loss. [Codex App Server](https://learn.chatgpt.com/docs/app-server)

On 2026-11-18, the shared local App Server on this Mac answered the metadata check and reported the invoking Codex Desktop thread as `notLoaded`. The runtime used the explicit `progress` and `respond` path in a local viewer fixture. Node 22.23.5 and 24.22.3 also passed a disposable Unix WebSocket fixture that delivered public deltas before a final response. Automatic native streaming for the Desktop thread remains unverified.

Interactive Claude Code uses the explicit `progress` subcommand. The documented Stop hook provides the completed response. Token deltas from the Agent SDK are scoped to a session the SDK runs. [Claude Code hooks](https://code.claude.com/docs/en/hooks) · [Claude Agent SDK streaming](https://code.claude.com/docs/en/agent-sdk/streaming-output)

## Hosts

| Host | Execution requirement | Notes |
|---|---|---|
| Claude Code | Bash tool on the local Mac with normal permissions | The Bash tool returns after `start`; the detached runtime keeps running. Approve the `node …/disk-map.mjs` commands when asked. |
| Codex CLI | Local command execution; the sandbox must allow loopback networking and a background process | With a restrictive sandbox, the host may ask to run `start` outside the sandbox; use its normal approval prompt, never a config change. |
| Codex Desktop | Same as Codex CLI, in a local (not cloud) task | Cloud tasks run elsewhere; `start` must report the platform and stop. |
| Devin CLI | Local mode (not `--cloud`); skills discovered from `.agents/skills` | Cloud mode runs on another machine; do not use it for this skill. |
| Cursor | Local Agent mode with terminal and file tools | Background/cloud agents run elsewhere and cannot inspect this Mac. |
| OpenClaw | Exec and file tools directed at the target Mac (host execution, not a gateway container) | Check where exec runs before `start`; a container would scan the wrong filesystem. |

## Verification record

A host passes only with a live round trip: the viewer posts a question about a fixture region, the invoking host agent receives it with `next`, writes the answer itself, and the answer appears in the same viewer session. Help output, discovery listings and mocked transports are not a pass.

| ID | Host | Version | Evidence | Result |
|---|---|---|---|---|
| H3 | Claude Code | 2.1.300 | 2026-10-18 on the reference Mac (macOS 26.7.1, Node 24.22.0): disposable fixture; this Claude Code session ran `start`, `next` (received `scan-complete`), `assess` (`.next` → safe/selected, recording → review), then `next` received the viewer chat message with the `.next` candidate context, the session wrote the reply and ran `respond`; the reply appeared in the viewer chat (checked with browser automation) | **Pass** |
| H1 | Codex Desktop | ChatGPT 26.1111.21308, bundled Codex CLI 0.169.0-alpha.11.1 | 2026-11-18 on macOS. The fixture viewer sent a folder question while the original chat was busy and had no event reader. Its queued notification reached that chat after the active turn. The agent received it with `next`, verified the folder with `candidates` and replied with `respond`. Playwright observed the answer once in the original tab, downloaded the HTML report and ended the fixture session. | **Pass** |
| H2 | Codex CLI | — | Not run | **Unverified** — needs an interactive `codex` session that invokes the skill and services `next` |
| H4 | Devin CLI | — | Not run (CLI present; `devin skills paths` lists `.agents/skills`) | **Unverified** — needs a local-mode Devin session |
| H5 | Cursor | — | Not run | **Unverified** — needs Cursor Agent (local) with terminal tools |
| H6 | OpenClaw | — | Not run | **Unverified** — needs an OpenClaw agent whose exec targets the Mac host |

Six-host verification is **not complete**. Each unverified host needs a person (or an authorized session) to run the fixture flow interactively in that host, because driving those hosts from another agent would start a separate, separately billed agent process and new visible chats, which this skill and its verification rules do not allow.

The maintainer waived additional live host verification for this release on 2026-10-18. The unverified entries above remain unverified; automated fixture tests do not establish host compatibility.

### Fixture flow for a host check

1. Create a disposable fixture (any folder with a Git-ignored `.next` and a personal-looking file) and an empty Trash folder, e.g. under `$TMPDIR`.
2. In the host, invoke the skill: `start --root <fixture>/home --home <fixture>/home --state-dir <fixture>/state --trash-dir <fixture>/trash --open`.
3. Let the host agent assess the `scan-complete` event.
4. In the viewer, select `.next`, choose *Ask in chat*, send a question.
5. Pass when the host agent's own answer appears in the viewer chat. Record the host version, the commands it ran, and the result in the table above.
6. End the session in the viewer; the host should receive `session-ended` and run `stop`. Delete the fixture.
