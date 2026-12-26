# Handoff between the steps

Three pieces work together: this skill writes the ideas, a sorting page collects the owner's marks, and a preference store remembers them. The pieces share only the files below, so each can change on its own.

## Run folder

Save each run in `~/.local/share/product-ideas/runs/<project>/<run>/`, outside the product's repository. Use another folder if the owner names one.

- `<project>` is a stable slug: lowercase ASCII letters, digits and hyphens. Reuse the slug for the same product.
- `<run>` is the date and a short theme, such as `2026-12-26-onboarding`. Add a suffix for another round on the same day.

| File | Written in | Content |
|---|---|---|
| `ideas.json` | step 3 | the brief and all ideas with their mocks |
| `triage.html` | step 4 | the sorting page with the ideas embedded |
| `verdicts.json` | step 4 | the owner's marks, as pasted |
| `mocks/<name>.html` | step 5 | interactive mocks |
| `roadmap.md` | step 6 | the result |

## ideas.json

```json
{
  "schema": 2,
  "project": "sample-notes",
  "run": "2026-12-26-onboarding",
  "product": "Sample Notes",
  "language": "ja",
  "past_data": false,
  "brief": "2〜4文の要約",
  "ideas": [
    {
      "id": 1,
      "title": "会議の前に前回の宿題が届く",
      "pitch": "会議の10分前に、前回決めたことの残りだけを知らせます。探し回らずに会議を始められます。",
      "tags": ["reminder", "meeting"],
      "problem": "週次会議の直前に、前回決めたことを探し回る",
      "problem_source": null,
      "screen": "ホーム上部のカード。未完了の宿題が最初に目に入る",
      "flow": ["会議の10分前に通知を開く", "未完了の宿題を見る", "その場で完了か延期を選ぶ"],
      "parts": [
        "会議前の自動通知",
        "その場で延期できる操作"
      ],
      "closest": {"text": "一般的なリマインダー。会議との結び付きがない", "url": null},
      "guess": "宿題が議事録に書かれている",
      "first_version": "会議の10分前に、未完了の宿題だけを通知する",
      "works_with": [],
      "follows_preference": null,
      "mock": {
        "layout": "phone",
        "accent": "#1a73e8",
        "screens": [
          {"step": "会議の前に届く", "body": [["notice", "週次会議まで10分", "前回の宿題が2つ残っています"]]},
          {"step": "残りを見る", "body": [["heading", "前回の宿題"], ["item", "見積もりの確認", "担当: 自分"], ["button", "来週に延ばす"]]},
          {"step": "会議に入れる", "body": [["number", "0件", "残りの宿題"], ["option", "議事録を開く"]]}
        ]
      }
    }
  ]
}
```

- `product` is the name the owner reads. `project` is its slug.
- `past_data` is the answer from step 1: `true` for Yes, `false` for No.
- `id` is a number that stays fixed for the whole run. `parts` are two to four short labels, unique within the idea. The page shows them with letters (a, b, c) in their order, so the owner can say "7b".
- `tags` are two to four lowercase English words for the kind of idea, so that preferences can be compared across products and languages.
- `problem_source` is a link, or `null` if the problem is a guess. The sorting page shows which one it is.
- `works_with` lists idea ids.
- `follows_preference` is a short text if a past preference led to the idea, otherwise `null`.
- `labels` is optional. The page's own words exist in Japanese and English. For another `language`, add `"labels": {...}` with translations of the names listed under `EN` in `assets/triage.html`.

## Mock screens

`mock.screens` holds three screens (two to four are accepted). `step` names the moment in a few words, and `body` lists the parts from top to bottom.

- `layout` is `phone` or `desktop`. A desktop mock can add `nav`, a list of sidebar entries whose first one is the current place.
- `accent` is the product's main colour as `#rrggbb`. Leave it out for a neutral look.
- A phone screen has room for about four or five parts.
- End every screen except the last with a `button` or a `notice`. Pressing it shows the next screen. The step names above the mock also switch screens.

| Part | Use |
|---|---|
| `["heading", text]`, `["text", text]`, `["muted", text]` | a title, body text, a small remark |
| `["quote", text]` | a highlighted sentence |
| `["button", text]` | the main action, which goes to the next screen |
| `["option", text]` | another action, only drawn |
| `["notice", title, text]` | a notification, which goes to the next screen |
| `["item", title, text]` | one row of a list |
| `["chips", [text, ...], selected]` | choices. `selected` counts from 0 and can be left out |
| `["input", text]` | a filled-in field |
| `["message", name, text, mine]` | a chat bubble. Set `mine` to `true` for the user's own |
| `["people", [short name, ...]]` | avatars with one or two characters |
| `["progress", percent, text]` | a labelled bar |
| `["number", figure, text]` | one large figure |
| `["card", text, source]` | a dark card, such as a shared image |
| `["widget", title, text]` | a coloured home screen tile |
| `["image", hue]` | a placeholder picture. `hue` is 0 to 360 |
| `["calendar", "10110"]` | one square per day, with `1` for a filled day |
| `["audio"]`, `["photo"]` | a sound wave, a camera view |
| `["table", [head, ...], [cell, ...], ...]` | a table with equally long rows |
| `["board", [column, card, ...], ...]` | columns with cards |

## Sorting page

Run `python3 <skill-directory>/scripts/triage.py <run folder>/ideas.json`. It checks the file, embeds it in `assets/triage.html`, writes `triage.html` beside it and prints the path. If it reports a problem, fix `ideas.json` and run it again. Never edit `triage.html` itself.

The page is one file that works offline from disk. It keeps unfinished marks in the browser, per project and run, so building it again does not lose them. If you replace an idea after the owner has started, give the new one an unused id.

If the owner cannot open a file from this machine, such as in a cloud session, offer to publish the page privately if you have a tool for that. Otherwise use the fallback.

**Fallback without the page:** list the numbered ideas in the chat with their pitch, flow and lettered parts. Ask the owner to answer in the chat in any wording, for example "1, 4 liked. 7 only b. 9 no, too complicated". Turn the answer into `verdicts.json`, and ask about anything ambiguous.

## verdicts.json

```json
{
  "past_data": false,
  "ideas": [
    {"id": 1, "title": "会議の前に前回の宿題が届く", "tags": ["reminder", "meeting"], "verdict": "like"},
    {"id": 7, "title": "読みかけの場所から再開", "tags": ["resume", "mobile"], "verdict": "partial",
     "liked_parts": ["ホームに出る再開カード"], "disliked_parts": ["毎朝の通知"], "note": "通知は多すぎると感じる"}
  ]
}
```

- `verdict` is `like`, `dislike` or `partial`. A `partial` needs at least one liked or disliked part. Leave undecided ideas out of the list.
- `liked_parts` and `disliked_parts` repeat the labels from `ideas.json`. They and `note` are optional. Notes keep the owner's own words.
- The pasted result has readable text around a `json` code block. Save only the JSON.
- Use only the fields shown here. The preference store rejects any other field.
- Check that every id and title matches `ideas.json` of the current run. If they do not, ask for the right result instead of guessing.

## Preference store

`scripts/taste.py` in this skill's folder keeps the likes and dislikes of all products, with the project name on each entry. `references/taste.md` explains it.

- **Step 1:** run `python3 <skill-directory>/scripts/taste.py recall --past yes` after Yes. After No, `--past no` returns nothing from the past, so the call can be skipped.
- **Step 4, after either answer:** run `python3 <skill-directory>/scripts/taste.py record <project> <run> <verdicts.json>`. If the owner corrects their marks, record the same run again with `--replace`.

The summary gives counts, not conclusions. Treat a tag with one or two entries as a hint. The data stays on the machine that ran the skill. In a temporary cloud environment it is lost with the environment, so tell the owner.

**Fallback without the script:** keep `verdicts.json` in the run folder and tell the owner that it was not added to the preference data. After Yes, read the `verdicts.json` files of earlier runs instead.
