---
name: setup-claude-md-with-agents-md-symlink
description: Convert AGENTS.md files under given directories into symlinks of CLAUDE.md as the single source of truth, merging differing pairs after verifying facts against project state. Use when asked to convert/migrate/symlink AGENTS.md to CLAUDE.md in one repo or across many, when Claude Code fails to load AGENTS.md reliably, or when unifying duplicated agent instruction files.
argument-hint: "[directory ...]"
---

# Setup CLAUDE.md with AGENTS.md symlink

End state per directory: `CLAUDE.md` is the real file holding every rule, `AGENTS.md` is a symlink to it, so Claude Code, Codex and every other agent read one identical source.

<essential_principles>

- **Read every AGENTS.md before touching it.** Its content can forbid the conversion outright (a tracked-public/local-private split, a plugin root where `claude plugin validate` warns about CLAUDE.md). A written project rule beats the conversion; skip and report.
- **Never copy a fact across files without checking it against project state.** Version pins, commands, dependency names and breakage lists go stale; a merged rule file that restates them wrong is worse than no merge.
- Reads through a symlink are transparent; **write-via-rename breaks the symlink** (the writer replaces it with a fresh regular file). Before converting, grep the repo's scripts and hooks for writers of AGENTS.md.
- Third-party code is never converted: vendored dependencies (`vendor/`, `node_modules/`), cloned upstream fixtures, and repositories whose `origin` is the upstream project rather than the owner.

</essential_principles>

## 1. Scan

```bash
fd -H --no-ignore -t f -t l '^AGENTS\.md$' <dir>... \
  | grep -v -E '/(node_modules|\.git|\.codex|\.cursor|\.agents|\.devin)/'
```

Extend the exclusion list with the agent-tool folders the user names. For each hit, record: symlink or file, sibling `CLAUDE.md` (file/symlink/absent), byte sizes.

## 2. Triage exclusions

Assign every file a disposition before converting anything:

- **Upstream/third-party** — skip. Test: `git remote -v` shows the upstream org, or the path sits under a vendored/fixture tree (`.corpora/`, `.oracle/`, `vendor/`). Converting creates diff noise and rebase conflicts against upstream.
- **Ephemeral worktrees** (`.claude/worktrees/`, `.codex/worktrees/`) — skip; they inherit the conversion from their main checkout.
- **Forbidden by content** — skip when the file itself or the repo's tooling prohibits CLAUDE.md. Known case: a Claude Code plugin root, where `claude plugin validate .` warns `CLAUDE.md at the plugin root is not loaded as project context`.
- **Genuinely uncertain** — ask the user, listing the cost of each choice. Never silently skip a requested conversion: report every exclusion with its reason.

Completion: every scanned file is marked convert or excluded-with-reason.

## 3. Classify

```bash
for f in <files>; do
  d=$(dirname "$f")
  [ -L "$f" ] && echo "symlink->$(readlink "$f")" || echo file
  [ -L "$d/CLAUDE.md" ] && echo "claude-symlink->$(readlink "$d/CLAUDE.md")" \
    || { [ -f "$d/CLAUDE.md" ] && echo claude-file || echo no-claude; }
done
```

Four cases:

| Case | Action |
|------|--------|
| AGENTS.md already a symlink to CLAUDE.md | Nothing — verify it resolves |
| Inverted (CLAUDE.md is a symlink to AGENTS.md) | Flip: `rm CLAUDE.md && git mv AGENTS.md CLAUDE.md && ln -s CLAUDE.md AGENTS.md`, then fix the direction statement in the text |
| Both exist as files, identical but for trivial lines (title, tool name) | Keep CLAUDE.md, symlink |
| Both exist as files, differing | Full merge — section 5 |
| Only AGENTS.md | Mechanical conversion — section 4 |

## 4. Mechanical conversion

Tracked in git (`git ls-files --error-unmatch AGENTS.md` succeeds):

```bash
git mv AGENTS.md CLAUDE.md
ln -s CLAUDE.md AGENTS.md
git add -f AGENTS.md          # -f: a global gitignore often lists AGENTS.md
```

Untracked: plain `mv AGENTS.md CLAUDE.md && ln -s CLAUDE.md AGENTS.md`.

**Commit discipline.** Check whether instruction files are already tracked in the repo:

- Already tracked → commit the conversion (`docs: convert AGENTS.md into a symlink to CLAUDE.md`), symlink included as mode 120000. A tracked file stays tracked regardless of gitignore.
- Never tracked (ignored or simply uncommitted) → convert locally, no commit. The owner's ignore policy is a deliberate file-is-local signal; do not force-add against it.

## 5. Merge a differing pair

The order is verify → port → update, never paste-then-go:

1. **Diff** both files and list every rule unique to AGENTS.md and every fact they state differently.
2. **Verify against project state**, not the text: read `package.json` scripts/engines/packageManager, config files, and — cheap and decisive — run the commands the files describe (`pnpm typecheck`, `pnpm lint` truthfully confirming a "CI is red" claim). Version pins in either file are suspect until checked.
3. **Port** the valid AGENTS.md-only sections into CLAUDE.md, edited into the file's existing structure rather than appended as a foreign block.
4. **Update** CLAUDE.md with what verification showed: correct stale pins, mark verified breakage lists with the verification date (`verified YYYY-MM-DD`), drop rules contradicted by the current state.
5. Then convert as in section 4.

When one file is just `@AGENTS.md` (the import directive), treat it as AGENTS-only: the content moves into CLAUDE.md wholesale.

## 6. Fix self-references

After conversion the text must still tell the truth:

- Invert direction claims: "`CLAUDE.md` is a symlink to this file" becomes "`AGENTS.md` is a symlink to this file".
- Rewrite "do not create CLAUDE.md here" lines that existed because the conversion had not happened — unless they encode a still-valid constraint (section 2), in which case the conversion itself is wrong.
- Leave filename mentions that stay accurate: references to `AGENTS.md` as a readable path still resolve through the symlink; scripts that only *read* it need no change.

## 7. Verify

For every converted directory:

```bash
[ -L AGENTS.md ] && diff <(cat AGENTS.md) CLAUDE.md && echo OK
```

- Symlink resolves and contents are byte-identical.
- Repo hooks/scripts that consume the file still pass (run the nearest fast test — e.g. the hook's own `node --test`).
- Auto-generators are safe: `next dev` upserts its `nextjs-agent-rules` block with `fs.writeFileSync`, which writes *through* the symlink into CLAUDE.md — no action needed. A generator that writes via temp-file-plus-rename would replace the symlink with a regular file; if one exists, convert but note the regeneration hazard in the report.

## 8. Commit and report

One commit per repository, conversion files only — never sweep unrelated dirty-tree changes in. Do not push unless asked.

Report by category: converted+committed / converted-local-only / excluded-with-reason, and list every content edit made during merges (stale facts corrected, sections ported) so the user can audit the judgment calls.

## Success criteria

- Every in-scope AGENTS.md is a symlink whose content equals its CLAUDE.md, or a reported exclusion.
- No third-party, upstream-tracked, or rule-forbidden file was converted.
- Every merged fact was verified against the project, and the report says what was stale.
