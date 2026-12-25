# Make every browser QA leave a video

Add this as the last bullet of `## Debug / QA` in `~/.claude/CLAUDE.md`, or in the instruction file your agent reads:

```markdown
- **Browser QA leaves a video:** when you QA the app in a browser (owner asks for it, or plan has a QA step; not a quick look while coding), run `/qa-video-evidence` before the last write to the report. Fixed something: after you run the main flows and fixed findings again, on the fixed code. Fixed nothing: right after testing. Pass as what to verify: the test plan, else the main flows, plus each finding you fixed, or reported when you fix nothing. Pass the report's folder as `--out`, or the folder project rules name for QA evidence. Link the mp4 in the report. Skip it for runs with no browser check. If recording fails, say so in the report and still deliver the report.
```

When to record:

| Run | Record |
|---|---|
| Fixed something | After the main flows and the fixed findings run again on the fixed code, before the last write to the report |
| Fixed nothing, or was asked for a report only | Right after testing, before the report |

Pick the report's folder before you record and pass that same path as `--out`. The mp4 and its run folder then land beside the report.

gstack removed `/qa` and `/qa-only` after v1.114.1.0. If your `CLAUDE.md` still has the older bullet that starts with "Overrides gstack: when `/qa` or `/qa-only`", replace it with this one: it waits for skills that are gone, so it never records.

To undo, delete the bullet.
