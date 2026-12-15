# Make gstack `/qa` and `/qa-only` leave a video

gstack generates its `/qa` `SKILL.md`, so an edit there is lost on the next upgrade. Change the behavior from `CLAUDE.md` instead.

Add this as the last bullet of `## Debug / QA` in `~/.claude/CLAUDE.md`:

```markdown
- **Overrides gstack:** when `/qa` or `/qa-only` checked the app in a browser, run `/qa-video-evidence` before writing the report: `/qa` after `Phase 9: Final QA`, on the fixed code; `/qa-only` after `Run the Selected Checks`. Pass the run's test plan as what to verify and `--out "$REPORT_DIR"`. Link the mp4 in the report. Skip it for runs with no browser check. If recording fails, say so in the report and still deliver the report.
```

`$REPORT_DIR` is the folder gstack writes the QA report to (`.gstack/qa-reports/run-…/`). With `--out "$REPORT_DIR"` the mp4 and its run folder land beside the report.

To undo, delete the bullet.
