# `plan.json`

`open --plan <file>` checks this file and copies it into the run folder. It holds what the video says about the run: the title card, the step list and each step's `確認事項`.

The 操作 list is not in the plan. It comes from the `act --text` calls you make while recording, so the video shows what was done, not what was planned.

## Example

```json
{
  "name": "checkout-coupon-fix",
  "lang": "ja",
  "title": "Coupon fix on checkout",
  "goal": "The coupon total is right after reload",
  "environment": ["http://localhost:3000", "fix/coupon @ 1a2b3c4"],
  "steps": [{ "title": "Apply a coupon", "checks": ["Total drops by 10%"] }]
}
```

## Fields

| Field | Limit | Where it shows |
|---|---|---|
| `name` | matches `^[a-z0-9][a-z0-9-]{0,63}$` | Run folder and mp4 name: `<name>-<YYYYMMDD-HHMMSS>` |
| `lang` | `ja` or `en` | HUD label language. `render --lang` overrides it. |
| `title` | ≤ 80 chars | Title card |
| `goal` | ≤ 120 chars | Title card, under `確かめること` |
| `environment` | 1–3 lines | Title card, under `環境` |
| `steps` | 1–8 steps | Step list card, top band, summary card |
| `steps[].title` | ≤ 60 chars | Top band, beside the `n/N` badge |
| `steps[].checks` | 1–4 per step, each ≤ 70 chars | `確認事項` list |

A plan that breaks a limit makes `open` exit 2 and print one line per violation. No browser session starts.

## Writing it

- Write `title`, `goal`, step titles and checks in the `lang` language.
- A check is an outcome the viewer can see on screen or in the API panel.
  - Good: `Total drops by 10%`, `The saved row is still there after reload`, `POST /api/orders returns 201`.
  - Bad: `The handler works`, `No bugs`.
- One step is one thing the user does and what should follow. Split a step that needs more than 4 checks.
- `environment` says where and what: the start URL, then the branch and commit.
- No password, token or personal data. Every field is drawn on the video.
