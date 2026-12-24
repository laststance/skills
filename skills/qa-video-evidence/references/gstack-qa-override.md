# Make gstack `/qa` and `/qa-only` leave a video

gstack generates its `/qa` `SKILL.md`, so an edit there is lost on the next upgrade. Change the behavior from `CLAUDE.md` instead.

Add this as the last bullet of `## Debug / QA` in `~/.claude/CLAUDE.md`:

```markdown
- **Overrides gstack:** when `/qa` or `/qa-only` checked the app in a browser, run `/qa-video-evidence` before the last write to the report. `/qa`: after it runs the main flows and fixed findings again, on the fixed code; right after testing when it fixes nothing. `/qa-only`: right after testing; its ban on other skills does not cover `/qa-video-evidence` or the `/dnd` that it loads. Pass as what to verify: the run's test plan, else its main flows, plus each finding it fixed, or reported when it fixes nothing. Pass the `REPORT_DIR` the run already picked as `--out`. Link the mp4 in the report. Skip it for runs with no browser check. If recording fails, say so in the report and still deliver the report.
```

The bullet names moments, not headings, because gstack renames its headings. In gstack `ef6a47c` (v1.114.0.0) the moments are here:

| Run | Record |
|---|---|
| `/qa` that fixed something | In `When you're done` of `sections/fix-loop-and-report.md`: after the flows and findings run again, before you add to the report |
| `/qa` that fixes nothing: no finding to fix, or asked for a report only | Between `Test` and `Report` |
| `/qa-only` | Between `Test` and `Report` |

`REPORT_DIR` is the folder the run writes its report to: the caller's path, else `.gstack/qa-reports/` when that is empty, else a new `run-…/` folder in it. Do not work it out again after recording: the video makes the folder non-empty, so a second look gives another folder. With it as `--out`, the mp4 and its run folder land beside the report.

To undo, delete the bullet.
