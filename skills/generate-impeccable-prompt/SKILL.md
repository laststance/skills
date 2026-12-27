---
name: generate-impeccable-prompt
description: |
  Turn a vague design wish ("make it prettier", "it looks amateur", "make the site blue") into the right /impeccable command and a ready-to-send prompt, based on the installed impeccable version, the project's rules and the real screen.
  Use when: the user wants a prompt for impeccable, does not know which impeccable command fits, or describes a look in feelings and wants to hand it to impeccable.
  Keywords: impeccable, design prompt, which command, redesign, polish, critique, bolder, プロンプト作成, サブコマンド選び, なんかダサい, 綺麗にしたい, いい感じに, デザイン依頼.
argument-hint: "<the wish in your own words> [page, URL or element]"
---

# Generate Impeccable Prompt

<essential_principles>
- **The result is a prompt.** Leave the project unedited, and do not run the command you choose.
- **The installed version decides.** Take command names and behavior from the installed impeccable files, never from memory or blog posts: they change between versions.
- **Small wish, small prompt.** One problem on one part needs under 15 lines. Only a new look or a new site needs the long form.
- **Keep the user's decisions apart from yours.** What they said is fixed. What you add is marked as your assumption.
</essential_principles>

## 1. Look before choosing

1. **Impeccable.** Read the Commands table and Modes in the `SKILL.md` of the copy your agent loads. Not installed: say so, give `npx impeccable install`, and work from https://impeccable.style/docs/.
2. **Project rules.** The project's and the user's own `CLAUDE.md` / `AGENTS.md`, `PRODUCT.md`, `DESIGN.md`, token files, deploy notes, and tests that fix a look. Check open branches and worktrees for work on the same screens. Write down every rule the wish would break.
3. **The screen.** Capture it at phone and desktop width, with files kept outside the project. Add the other theme when color matters.
   - A part used on many pages: also open the pages with the most, the longest and the emptiest data, and count repeated or empty values. The cause is often there, not on the home page.
   - A whole site: one page of each type.
   - A wish about motion: record what moves on load, scroll, hover and page change. Stills cannot show it.
   - "It looks generic": check whether the project names a template, and compare it with that template's demo.
   - No way to open it: say so in the prompt. Do not guess what it looks like.

## 2. Choose the command

**First: does the current look stay or go?** This choice costs the most when wrong.

| The wish | Send |
|---|---|
| Look stays, the problem is known | One command on one named target |
| The user cannot say what is wrong | `critique`. It edits no code. "Stay or go" waits until the user has read the findings |
| Look goes: a new base color for the whole site, a new mood, "like a different site" | `/impeccable redesign …` in plain words, with no sub-command |
| It does not exist yet | `/impeccable` plus what to build, or `shape` for a plan without code |

`polish`, `colorize`, `typeset`, `layout` and `bolder` keep the look by their own rules. Sent for a redesign, they return the old site with small fixes.

**Then: words that point to more than one command.**

| Words | How to tell |
|---|---|
| Cluttered | Too many or repeated things → `distill`. Right things, all shouting → `quieter`. Right things, wrong places → `layout`. Several at once → `distill` first |
| Bland | One part is flat beside strong neighbors → `bolder`. Gray with no color roles → `colorize` |
| Hard to read | The letters → `typeset`. The words → `clarify` |
| It breaks | At some widths → `adapt`. With long, empty or failed data → `harden` |
| Feels heavy | Measured slow → `optimize`. Changes happen with no feedback → `animate` |
| Inconsistent | Same part built several ways → `extract`. Small slips on one screen → `polish` |
| Wow | A small human moment → `delight`. A technical showpiece → `overdrive` |
| Show me options | A named element → `generate`. The user wants to click around → `live` |
| Check it | Design judgment → `critique`. Measurable defects → `audit` |

Pick one main command and read its reference file: where it stops to ask, and what it removes by default. A redesign has no command file; [references/redesign.md](references/redesign.md) covers it. If it edits the UI, read what `reference/craft-floor.md` bans too. Add a follow-up command only for a problem you saw.

Ask the user one question only when two routes lead to clearly different results and `critique` would not settle it.

## 3. Turn feelings into checks

- **Replace each adjective with what the screen shows.** "Cluttered" becomes "431 of 563 cards say Price unknown, in five text sizes".
- **Give each one a pass condition that can fail**, such as "the tallest card is at most 300px at 1440px wide", not "feels spacious". For a command that edits, try the change in the open browser page first, without saving it, to see that the number can be reached.
- **Do not use impeccable's own numbers as the only proof.** A page people call ugly can have zero detector findings, and the model assigns the critique score itself. For "more beautiful", tell the agent to have a fresh agent pick between unlabeled before and after shots.
- **Compute contrast for every color you name**, on the background it really sits on, tints included, in each theme. A light brand color usually works as a surface under dark text. For links and text, use a darker shade of the same hue.

## 4. Write the prompt

Write in the user's language, and quote UI text as it is. Use only the lines that change the result:

1. The command and one named target.
2. The outcome: who does what more easily.
3. What is wrong now, with numbers.
4. What must stay: features, copy, URLs, what the user likes, and useful things the command removes or bans by default.
5. What is decided, and what impeccable may choose.
6. Pass conditions, and at most 2 rounds of fixes. Repeated critique and polish does not end by itself.
7. Where to stop: commit, PR or deploy, as the project's rules allow.

**Rules that block the wish.** Agents obey project files. Quote each rule the wish breaks and say that this request replaces it, only for what the user asked to change. When it is a principle of the whole product and not just a value, also tell the user first thing in your reply, so they can strike that line before sending.

**Questions impeccable will stop on.** Answer them in the prompt from facts you found. For a choice only the user can make, say what to do when no answer comes.

**`critique` and `audit` return a report.** Their pass conditions describe the report, and there are no fix rounds. Critique judges with fresh eyes, so tell it to keep your findings away from both assessments and compare them at the end. It never offers `redesign` as a next command, so tell it to recommend whether the look stays or goes, and to ask that first at the end. It normally saves its report in `.impeccable/critique/`; tell the user when Git does not ignore that folder.

**A new look or a whole new site:** read [references/redesign.md](references/redesign.md) now.

Example, for "the pricing cards feel cluttered":

```text
/impeccable distill the pricing cards on /pricing.
Visitors compare three plans, but each card lists 14 features in one weight, and "Start trial" sits below the fold at 1440×900.
Keep plan names, prices, the monthly/yearly switch, all links and the three-column layout. Move features out of the first view; do not delete them.
Use only existing tokens. Leave the rest of the page alone.
Done when: all three buttons are visible at 1440×900, the differences between plans show without scrolling, and nothing overflows at 390px.
At most 2 rounds of fixes. Do not commit.
```

## 5. Hand it over

- **Short prompt:** a code block in the reply.
- **Long prompt:** a file outside the project, `~/Documents/<project>-impeccable-prompt.md` unless the user names a place, plus the one line that starts it: `/impeccable redesign <site>: read <path> and carry it out as written`.

Read the prompt once as an agent that has not seen this conversation. Every command, path, selector and number in it must exist or come from a measurement.

Then tell the user, briefly: what you found on the screen, the command and why, the closest one you rejected and why, your assumptions, which folder to start in, and that the prompt has not been run.
