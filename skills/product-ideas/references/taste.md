# Taste store

Call `python3 <skill-directory>/scripts/taste.py` with the arguments below. Resolve the script from the installed SKILL.md directory. Python 3.9+ with its standard SQLite module is sufficient. All output is JSON.

Data stays on the machine that runs the skill, in `~/.local/share/product-ideas/taste.sqlite3`. A disposable cloud environment loses it when the environment is removed. Set `PRODUCT_IDEAS_HOME` to use another folder, including for an isolated trial. This store is separate from the `ux-opportunities` notebook.

## Assumptions

These are provisional choices, not confirmed requirements. Change them here and in the script together.

- **One store for every project.** Each run carries its project name. To limit recall to the current project, pass `--project`.
- **“No” skips reading only.** The session's result is still recorded, so a later “yes” can use it. An idea declined earlier may therefore appear again in a session answered “no”. To leave a session out of the history, skip `record` or run `forget` afterwards.

## Before proposing

Ask the owner in every session whether to use past data, then pass their answer:

```text
recall --past yes [--project <project>]
recall --past no
```

There is no default. `no` returns `{"past_data": false}` without opening the store. After `no`, do not read past tastes any other way.

`yes` returns:

- `totals` and `tags`: liked, partial and disliked counts over every matching idea
- `liked_parts` and `disliked_parts`: up to 60 newest parts each, with the idea title and project
- `recent`: up to 60 newest ideas with verdict, parts, note and project

Read the counts as evidence, not a rule. A tag with one or two verdicts is a weak signal, and a dislike in one project may not apply to another. An empty result is a normal first run.

## After sorting

```text
record <project> <run> <result.json>
record <project> <run> -            # read JSON from standard input
```

Use a stable lowercase slug for the project, and a date plus a short topic for the run, such as `2026-04-15-onboarding`. Slugs accept lowercase ASCII letters, digits and hyphens.

```json
{
  "past_data": false,
  "ideas": [
    {
      "id": 1,
      "title": "Resume where you stopped",
      "tags": ["resume", "mobile"],
      "verdict": "partial",
      "liked_parts": ["The resume card on the home screen"],
      "disliked_parts": ["The daily notification"],
      "note": "Too many notifications already"
    }
  ]
}
```

- `past_data` states whether this session's proposals used past data.
- `verdict` is `like`, `dislike` or `partial`. A `partial` idea needs at least one liked or disliked part.
- `tags` need at least one slug. Reuse tags returned by `recall`, when it was allowed, so counts accumulate.
- `liked_parts`, `disliked_parts` and `note` are optional. Keep the owner's own words.
- Leave out ideas the owner has not sorted. Unknown fields are refused.

An invalid result saves nothing. Repeating an identical `record` is harmless.

## Correct a mistake

- `record ... --replace` overwrites a saved run with a corrected result.
- `forget <project> <run>` permanently deletes one run.
