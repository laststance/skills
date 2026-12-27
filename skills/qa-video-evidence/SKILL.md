---
name: qa-video-evidence
description: |
  Records a QA evidence video of a web app. The real browser session plays beside a HUD that names the step, its checks, the operation in progress, each API call with its real duration, and console errors.
  Use when: the user wants a video that shows a branch or PR doing what was intended, or a browser QA run should leave video evidence.
  Keywords: QA video, evidence video, walkthrough recording, 動作確認の動画, QA 動画, 証跡動画.
argument-hint: "[pr-number | branch | \"what to verify\"] [--url <start-url>] [--out <dir>] [--lang ja|en]"
---

# QA Video Evidence

Drive a web app through a short test plan and leave one 1920×1080 mp4. The viewer is the developer who ran the QA. They watch the app do each step while a HUD names the step, its checks, the operation in progress, the API calls with their real durations, and console errors and warnings.

Two passes:

- **Record.** You drive the app through the CLI. The CLI appends events to `timeline.jsonl` while `raw.webm` records.
- **Render.** The CLI turns the timeline into HUD stills and runs `ffmpeg` once.

<essential_principles>

- Never put a password or token in `--text`, `doing`, `--mark`, `--note` or the plan. All five are drawn on the video.
- Sign in before `record`. Nothing before `record` is in the video.
- One tab only. Popups and new tabs are not shown.
- The video always renders. A failed check or a broken step becomes an `ng` or `skipped` result, never a stopped run.

</essential_principles>

## CLI

`<skill-dir>` is the folder that holds this file. `QVE` holds the path of the script, not a command, so the same line works in bash and zsh.

```bash
QVE="<skill-dir>/scripts/qa-video-evidence.mjs"
```

Shell variables do not last from one tool call to the next. Set `QVE`, and `RUN` once you have it, at the top of every command block you run.

| Command | Does |
|---|---|
| `node "$QVE" doctor` | Checks Node ≥ 20, `playwright-cli`, `ffmpeg` + `ffprobe` with `libx264`, `page.screencast` and `generate-locator`. Prints the version and path of the `playwright-cli` it uses. Exit 1 with one line per missing item. |
| `node "$QVE" is-local <url>` | Exit 0 when the host resolves only to loopback addresses, else 1. |
| `node "$QVE" open --plan <file> --url <url> [--out <dir>]` | Checks the plan (exit 2, one line per violation), opens a 1280×800 browser session and prints the run folder. |
| `node "$QVE" pw --run <dir> -- <playwright-cli args>` | Runs a `playwright-cli` command in the session and writes no timeline event. For sign-in, exploring and verifying. |
| `node "$QVE" record --run <dir>` | Starts recording. |
| `node "$QVE" step --run <dir> <n>` | Starts step n (1-based). |
| `node "$QVE" doing --run <dir> "<text>"` | Sets the `今していること` line. |
| `node "$QVE" check --run <dir> <i> start\|pass\|fail [--note "<text>"]` | Sets the state of check i in the current step. |
| `node "$QVE" act --run <dir> --text "<text>" [--mark "<label>"] -- <playwright-cli args>` | Runs the command as an 操作 of the current step, at real speed. `--mark` draws an orange box and label on the target first. Exit code is the wrapped command's. |
| `node "$QVE" prep --run <dir> start\|end` | Marks setup that is not an 操作. |
| `node "$QVE" result --run <dir> <n> ok\|ng\|skipped [--note "<text>"]` | Sets the result of step n. |
| `node "$QVE" stop --run <dir>` | Stops recording, closes the session and deletes `.playwright-cli/` from the run folder. `playwright-cli` keeps its console log and page snapshots there, and every file you save without `--filename`. |
| `node "$QVE" render --run <dir> [--lang ja\|en]` | Writes the mp4, `summary.json` and `hud-states.json`, and prints the mp4 path. Prints one warning line on stderr per outside host the app sent writes to. |
| `node "$QVE" verify --run <dir>` | Checks the mp4 with `ffprobe` and writes `contact-sheet.jpg`. |

`--mark` works with `click`, `dblclick`, `fill`, `hover`, `select`, `check`, `uncheck` and `drag`. With any other command `act` exits 2. The target is a snapshot ref (`e12`), a CSS selector or a locator expression (`"getByRole('button', { name: 'Save' })"`).

When the mark cannot be drawn, `act` prints the reason and exits 2. It has not run the command and has written no event. Fix the target, or drop `--mark` to run the command unmarked.

## Workflow

### 1. Load `/dnd` and check the tools

**Before any browser interaction**: invoke `/dnd` to load the drag-and-drop verification protocol. Required even when DnD is not yet known to be involved — ref-based `drag` returns false success on `dnd-kit` and similar libraries.

Run `node "$QVE" doctor`. On exit 1, report the lines it printed and stop.

### 2. Work out what to verify

| Argument | Source |
|---|---|
| PR number | `gh pr view <n>` and `gh pr diff <n>` |
| Branch, or nothing | The diff against the base branch |
| Free text | As given |

What the caller asks to verify wins over all three: a test plan, or the main flows and findings of a QA run. A plan holds at most 8 steps. When there is more, take the findings first, most severe first, then the main flows.

### 3. Find the start URL

Use `--url`. Without it, look in the project docs. If they do not say, ask in chat.

Run `node "$QVE" is-local <url>`. If it exits 1 and the run changes data, ask once in chat before `record`.

A local app can still write to outside hosts. Before `record`, look in the project's env files and layout for session recorders, analytics and remote APIs, so you know where the run will send data.

### 4. Write `plan.json`

Follow [references/plan-format.md](references/plan-format.md). Checks are outcomes the viewer can see. `lang` is `--lang` when given, else `ja` in a Japanese chat and `en` otherwise. Write the plan's text, `--text`, `doing` and `--note` in that language.

### 5. Open the session

```bash
RUN=$(node "$QVE" open --plan plan.json --url http://localhost:3000)
```

Add `--out <dir>` when the caller named a folder. Sign in and reach the first screen with `node "$QVE" pw`. None of it is recorded.

### 6. Record

```bash
node "$QVE" record --run "$RUN"
```

Then, for each step of the plan:

```bash
node "$QVE" step   --run "$RUN" 1
node "$QVE" doing  --run "$RUN" "Applying the coupon"
node "$QVE" check  --run "$RUN" 1 start
node "$QVE" pw     --run "$RUN" -- snapshot                                   # get fresh refs
node "$QVE" act    --run "$RUN" --text "Click Apply" --mark "Apply" -- click e12
node "$QVE" pw     --run "$RUN" -- snapshot                                   # verify with snapshot or eval
node "$QVE" check  --run "$RUN" 1 pass                                        # or: fail --note "<what you saw>"
node "$QVE" result --run "$RUN" 1 ok
```

- Only `act` plays at real speed. The time between two `act` calls is fast-forwarded under a badge, so take the time you need to verify.
- Put every action the viewer should see in an `act`. Use `pw` for reading the page.
- Wrap setup that is not part of the step, such as seeding data or a long navigation, in `prep start` and `prep end`.
- Start a check before the `act` that proves it, and settle it right after you have verified.

### 7. When something fails

- A check fails, or an `act` exits non-zero twice: `result <n> ng --note "<what went wrong>"`, then go to the next step.
- A step cannot start: `step <n>`, then `result <n> skipped --note "<why>"`.
- You give up the run before `stop`: its browser stays open. Look for it with `node "$QVE" pw --run "$RUN" -- list` and close it with `node "$QVE" pw --run "$RUN" -- close`. Then delete `$RUN/.playwright-cli/`: it holds unmasked URLs, and only `stop` and `render` delete it for you. Never look with a bare `playwright-cli list`: a machine can hold two installs, and neither lists the other's sessions.

### 8. Stop, render, verify

```bash
node "$QVE" stop   --run "$RUN"
node "$QVE" render --run "$RUN"
node "$QVE" verify --run "$RUN"
```

Read `$RUN/contact-sheet.jpg`: one frame per step and the summary card. [references/hud-layout.md](references/hud-layout.md) says what each region should show.

Report the mp4 path, each step's result, and which outside hosts the app sent writes to: `outsideWrites` in `summary.json`. It counts failed requests too.

## Output

- Folder: `--out`, else `$QA_VIDEO_EVIDENCE_DIR`, else `~/qa-video-evidence/<basename of the git top level>/`.
- Video: `<out>/<name>-<YYYYMMDD-HHMMSS>.mp4`.
- Run folder `<out>/<name>-<YYYYMMDD-HHMMSS>/`: `plan.json`, `timeline.jsonl`, `raw.webm`, `first.png`, `last.png`, `summary.json`, `hud-states.json`, `contact-sheet.jpg`, `cli.config.json`.

In the video, `timeline.jsonl`, `hud-states.json` and `summary.json`, every URL is masked, also one inside console text, a note or the plan: a query value shows only when it is plain, such as a word, number or date, and a long id in the path keeps only its first 4 characters. A secret outside a URL is not masked: watch the video before you share it. Request headers and bodies are never captured. Personal data on the page itself is not blurred.

## Make every browser QA leave a video

[references/browser-qa-rule.md](references/browser-qa-rule.md) holds a `CLAUDE.md` bullet that makes the agent record a video whenever it QAs an app in a browser, and says when in the run to record.

## Out of scope

Audio and subtitles, uploading the video, native and Electron apps, Firefox and WebKit, more than one tab, before/after comparison videos.
