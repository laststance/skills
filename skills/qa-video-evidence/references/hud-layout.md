# HUD layout and timing

What the mp4 shows and when. Read it to check `contact-sheet.jpg` against what should be on screen, or before changing `scripts/hud.mjs` or `scripts/timeline.mjs`.

Labels below are the `ja` ones. The `en` ones are at the end.

## Order of the video

| Part | Length |
|---|---|
| Title card | 4.0 s |
| Step list card | 4.0 s |
| Retimed recording with the HUD | varies |
| Summary card | 5.0 s |

## Regions (1920×1080)

| Region | Box (x, y, w, h) | Content |
|---|---|---|
| Top band | 0, 0, 1920, 280 | Left: `n/N` badge, step title, `確認事項` list. Right: `今していること`, `操作` list. Top right: clock `mm:ss` of the output video, with the fast-forward badge to its left. |
| App | 0, 280, 1280, 800 | `raw.webm` at 1:1 |
| Side panel | 1280, 280, 640, 800 | `API 通信(このステップ・実際の所要時間)`, then `console のエラー・警告(このステップ)` |

Colors: top band `#111827`, side panel `#0b1220`, text `#e5e7eb`, muted `#9ca3af`, accent `#f59e0b`, ok `#4ade80`, fail `#f87171`, pending `#facc15`.

## Top band

- `確認事項`: the current line is orange with `▶`. A failed line is red with `✕`. A passed check has no mark: its line returns to plain text.
- `操作`: 5 lines, the current one plus up to 2 before and 2 after. Current is orange with `▶`, past is plain, future is muted.
- An 操作 is current from its `act-start` until the next `act-start` in the same step, idle time included. Before a step's first `act`, every line is future and the list starts at the first line.
- Before the first `step` event the top band holds only the clock and any fast-forward badge.

## Side panel

- API block, 500 px: header 32, `前に N 件` line 24, row 30, each param line 24, `ほか N 項目` line 24, gap 8.
- Console block, 280 px.
- When rows do not fit, the oldest drop first and `前に N 件` counts them.
- A row is a `fetch` or `xhr` request that started in the step on screen, oldest first: status (`…` while pending) · method · pathname (cut at 34 chars with `…`) · `<n>ms` or `通信中`.
- With no call yet in the step, one muted line: `(まだ通信なし)`.
- Under a row: up to 3 `key=value` query lines, then `ほか N 項目`.
- A failed request shows `ERR` in the fail color and its time until failure in ms.
- A request belongs to the step in which it started. After the next `step` event the panel lists only the new step's requests.
- Console: the newest 6 `error` / `warning` lines of the step, each cut at 120 chars. `(なし)` when empty. A page error counts as `error`.

## Masking

A query value is shown only when it is plain. It becomes `***` when one of these is true:

- Its key matches:

  ```
  /token|secret|signature|sig|credential|password|passwd|auth|session|cookie|key|code|^x-amz-|^x-goog-/i
  ```

- It is longer than 40 chars.
- It holds anything but words, numbers and simple punctuation: a URL, JSON, another query, an address. Dates, lists and simple paths are plain (`2026-12-01`, `1,2`, `image/png`).

A long id is a UUID, or a run of 16 or more letters and digits with at least one digit. A path segment that holds one becomes its first 4 chars and `***`: `/8f3kd92mfa01lq7x/3` becomes `/8f3k***/3`. A long id as a plain query value stays (`id=<UUID>`). The password in `scheme://user:password@host` becomes `***`. The host is never cut, and the fragment of an absolute URL is dropped.

A user name that is a long id is hidden too, and `;name=value` in a path is masked like a query pair.

The rules apply to request URLs and to every URL inside the plan, a console line, `--text`, `doing`, `--mark` or `--note`. Of a relative URL in a console line (`/api/x?token=…`), only the query and fragment are masked: its path looks like any file path. A URL ends where Japanese punctuation or Japanese text follows it. URLs are masked before they reach disk, so `timeline.jsonl`, `hud-states.json` and `summary.json` never hold the hidden part. The rest of a console line is kept as is. `playwright-cli` writes its own page snapshots and console log to `.playwright-cli/`, unmasked; `stop` and `render` delete that folder. Headers and bodies are never captured.

## Real time and fast-forward

- Real time is each `act`, from its start to its end. `act` holds the mark for 1200 ms before the command and waits 1000 ms after it.
- Everything else is idle. An idle stretch is the whole gap between two `act` calls (or the start or end of the recording). It is never split.
- An idle stretch of L seconds plays as is when L < 1.0. Otherwise it plays in `clamp(L / 8, 0.8, 4.0)` seconds under the badge `早送り: <reason> <L> 秒`.

| L (s) | Plays in (s) | Badge |
|---|---|---|
| 0.9 | 0.9 | none |
| 1.3 | 0.8 | yes |
| 8.9 | 1.1125 | yes |
| 30.9 | 3.8625 | yes |
| 60 | 4.0 | yes |

Reason, first match wins:

| Order | When | Badge reason | `summary.json` |
|---|---|---|---|
| 1 | Any part of the stretch lies inside `prep start` … `prep end` | `準備中` | `preparing` |
| 2 | The stretch contains a `step` event | `次のステップへ` | `next-step` |
| 3 | A `fetch` / `xhr` is pending during it | `応答待ち` | `waiting-response` |
| 4 | Otherwise | `観察を書いている` | `writing-notes` |

API durations are always the real ones, also inside a fast-forwarded stretch.

## Cards

`first.png` (title, step list) or `last.png` (summary) scaled to cover, under `rgba(10,14,22,0.92)`.

- Title: `title`, `確かめること` (the plan's `goal`), `環境`, `撮った日時` (`YYYY/MM/DD HH:mm:ss`), `ステップ` (`N 個`).
- Step list: every step's number and title.
- Summary `まとめ`: columns `#`, `ステップ`, `結果`, `動画の時刻`, `API`. `結果` is `問題なし`, `問題あり` (its note on the next line) or `未実行`. A step with no `step` event shows `-` under `動画の時刻`.

## Mark in the page

`act --mark "<label>"` draws a fixed-position `div#__qa_video_evidence_mark` on the target: `pointer-events: none`, 3 px `#f59e0b` border, label chip above (below when the target is 32 px or less from the top). `act` removes it after the command; a navigation removes it with the page. The chip is in a closed shadow root, so no locator matches the label's text.

`playwright-cli generate-locator` resolves the target, so a mark takes a snapshot ref, a CSS selector or a locator expression. The mark is drawn before `act-start` is written. When it cannot be drawn, `act` exits 2, runs nothing and writes no event.

## `en` labels

| `ja` | `en` |
|---|---|
| `確認事項` | `Checks` |
| `今していること` | `Now doing` |
| `操作` | `Operations` |
| `API 通信(このステップ・実際の所要時間)` | `API calls (this step, real duration)` |
| `前に N 件` | `N earlier` |
| `通信中` | `pending` |
| `ほか N 項目` | `N more` |
| `console のエラー・警告(このステップ)` | `console errors and warnings (this step)` |
| `(なし)` | `(none)` |
| `(まだ通信なし)` | `(no calls yet)` |
| `早送り:` | `Fast-forward:` |
| `秒` (badge unit) | `s` |
| `応答待ち` | `waiting for response` |
| `観察を書いている` | `writing notes` |
| `次のステップへ` | `next step` |
| `準備中` | `preparing` |
| `確かめること` | `What to verify` |
| `環境` | `Environment` |
| `撮った日時` | `Recorded at` |
| `ステップ` | `Steps` |
| `まとめ` | `Summary` |
| `結果` | `Result` |
| `動画の時刻` | `Video time` |
| `問題なし` | `OK` |
| `問題あり` | `Failed` |
| `未実行` | `Not run` |

## Files a run leaves

Run folder `<out>/<name>-<YYYYMMDD-HHMMSS>/`: `plan.json`, `timeline.jsonl`, `raw.webm`, `first.png`, `last.png`, `summary.json`, `hud-states.json`, `contact-sheet.jpg`, `cli.config.json`.

Video `<out>/<name>-<YYYYMMDD-HHMMSS>.mp4`: H.264 `yuv420p`, 1920×1080, 30 fps, CRF 20, `+faststart`, no audio.

### `summary.json`

```json
{
  "mp4": "/abs/demo-20261215-120000.mp4",
  "durationSec": 41.3, "recordedSec": 55.2, "consoleCount": 1,
  "steps": [{ "n": 1, "title": "…", "result": "ok", "note": null, "startSec": 8.0, "apiCount": 1 }],
  "requests": [{ "step": 1, "method": "GET", "path": "/data.json", "status": 200, "durationMs": 512, "startedAtSec": 9.4, "finishedAtSec": 9.9 }],
  "outsideWrites": [{ "host": "example.invalid", "method": "POST", "count": 1 }],
  "fastForward": [{ "reason": "writing-notes", "realSec": 9.0, "playedSec": 1.125, "atSec": 11.2 }]
}
```

- `*Sec` fields are seconds in the output video, to 3 decimals. `durationMs` is real time.
- `result` is `ok`, `ng` or `skipped`.
- A request with no response when the recording stops has `status`, `durationMs` and `finishedAtSec` set to `null`.
- A step with no `step` event has `startSec: null`.
- `outsideWrites` has one entry per outside host and method, in first-seen order, and is `[]` when there is none. It counts every `POST`, `PUT`, `PATCH` and `DELETE` in `timeline.jsonl`, also a form post or a `navigator.sendBeacon`, which the API block does not show, and a request that failed. A host is outside unless it resolves only to loopback addresses when `render` runs.

### `hud-states.json`

One entry per HUD still. A new still is drawn when the HUD state or the clock's second changes, checked at each output frame (30 fps). A still lasts until the next one.

```json
{
  "fromSec": 8.0, "toSec": 9.0, "kind": "step",
  "clock": "00:08", "badge": null,
  "step": { "n": 1, "total": 3, "title": "…" },
  "checks": [{ "text": "…", "status": "current" }],
  "doing": "…",
  "operations": [{ "text": "…", "status": "current" }],
  "api": { "hiddenBefore": 0, "rows": [{ "status": "200", "method": "GET", "path": "/data.json", "duration": "512ms", "params": ["token=***", "id=5"], "moreParams": 0 }] },
  "console": [],
  "summary": null
}
```

- `kind` is `title`, `steps`, `step` or `summary`.
- Check `status` is `idle`, `current`, `pass` or `fail`. Operation `status` is `past`, `current` or `future`.
- A pending row has `status: "…"` and `duration: "通信中"`.
- A `console` entry is `{ "level": "error" | "warning", "text" }`.
- A `title` still has `card: { "title", "goal", "environment", "recordedAt", "stepCount" }`; a `steps` still has `card: { "steps": [{ "n", "title" }] }`.
- On the summary card, `summary` is `[{ "n", "title", "result", "note", "videoTime", "api" }]` with display strings (`問題なし`, `00:08.0`, `1 件`).
- Each entry also has `labels`: the label strings drawn on that still, in the render language (`checks`, `doing`, `operations`, `api`, `console`, `none`, `noCalls`, `earlier`, `more` on a step still). Labels with a count keep a `{n}` slot (`前に {n} 件`, `ほか {n} 項目`) that the still fills.
- The clock floors to the second. `動画の時刻` rounds to 0.1 s.
