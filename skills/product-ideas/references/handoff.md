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
  "schema": 1,
  "project": "sample-notes",
  "run": "2026-12-26-onboarding",
  "language": "ja",
  "past_data": false,
  "brief": "2〜4文の要約",
  "ideas": [
    {
      "id": 1,
      "title": "会議の前に前回の宿題が届く",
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
      "mock": {"width": 390, "html": "<!doctype html>..."}
    }
  ]
}
```

- `past_data` is the answer from step 1: `true` for Yes, `false` for No.
- `id` is a number that stays fixed for the whole run. `parts` are short labels, unique within the idea. Show them with letters (a, b, c) in their order, so the owner can say "7b".
- `tags` are two to four lowercase English words for the kind of idea, so that preferences can be compared across products and languages.
- `problem_source` is a link, or `null` if the problem is a guess. The sorting page shows which one it is.
- `works_with` lists idea ids.
- `follows_preference` is a short text if a past preference led to the idea, otherwise `null`.
- `mock.html` is a complete document with inline CSS. In this file it has no script and loads nothing from the network.

## Sorting page

If `assets/triage.html` exists in this skill's folder, follow the instructions at its top to embed `ideas.json`, and save the result as `triage.html` in the run folder. Escape `</` as `<\/` when JSON goes inside a script element. The page must:

- open from disk without a server or network
- show each mock in a sandboxed iframe
- let the owner like, dislike or partly like an idea, mark single parts, add a note and go back
- copy the result in the format below

**Fallback without the asset:** write `triage.html` as a plain page that lists the numbered ideas with their mocks and lettered parts. Ask the owner to answer in the chat in any wording, for example "1, 4 liked. 7 only b. 9 no, too complicated". Turn the answer into `verdicts.json`, and ask about anything ambiguous.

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
- The pasted result may have readable text around a `json` code block. Save only the JSON.
- Use only the fields shown here. The preference store rejects any other field.
- Check that every id and title matches `ideas.json` of the current run. If they do not, ask for the right result instead of guessing.

## Preference store

`scripts/taste.py` in this skill's folder keeps the likes and dislikes of all products, with the project name on each entry. `references/taste.md` explains it.

- **Step 1:** run `python3 <skill-directory>/scripts/taste.py recall --past yes` after Yes. After No, `--past no` returns nothing from the past, so the call can be skipped.
- **Step 4, after either answer:** run `python3 <skill-directory>/scripts/taste.py record <project> <run> <verdicts.json>`. If the owner corrects their marks, record the same run again with `--replace`.

The summary gives counts, not conclusions. Treat a tag with one or two entries as a hint. The data stays on the machine that ran the skill. In a temporary cloud environment it is lost with the environment, so tell the owner.

**Fallback without the script:** keep `verdicts.json` in the run folder and tell the owner that it was not added to the preference data. After Yes, read the `verdicts.json` files of earlier runs instead.
