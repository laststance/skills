# Prompt for a new look or a whole new site

Impeccable handles both through its `reference/new-work.md` and `reference/new-work-world.md`.

## Before you write

- **Name the mode of each page.** Persuade, Operate, Read or Experience decides how far the look may go. On Operate and Read pages, layout, navigation and controls stay familiar, and type, palette, density and one signature move carry the new look. On a mixed site, the main page's mode leads the direction round.
- **Separate the pinned from the open.** A color the user named is pinned. Leave open what they did not decide: impeccable draws directions with `concept-seed` so that it does not repeat its favorite. It skips the draw only when the prompt fixes the whole look and the first screen in words.
- **List raw material for the signature move, but do not design it.** The best ones come from data only this product has. A guide to restaurants seen on TV drew each show as a highway sign. Decoration that would fit any other site is not a signature.

## Where impeccable stops

Check these against the installed files, and answer each one in the prompt.

| Stop | Put in the prompt |
|---|---|
| `init` interview, when `PRODUCT.md` is missing | Platform, users, purpose, what is different here, constraints, real evidence, accessibility. Facts from the repository, guesses marked |
| Questions about the page's purpose and what must stay | The goal and keep sections below |
| Direction page | Who picks. The wait can run out and end the turn with the round still open, so give criteria for choosing alone and tell it to go on |
| Paid images, only on Persuade and Experience pages. With an API key, those start from generated images by default | Allowed or not. Without word from the user: not allowed, build code-led |
| Overwriting `DESIGN.md` at the end | Yes or no, and the history that must survive |

## Sections

Leave out a section that has nothing to say.

1. **First line.** Redesign what. The old look goes, and `polish` or `colorize` alone does not count.
2. **Goal.** What a visitor should recognize within seconds. Name products that set the bar only if the user did.
3. **Now.** The measured problems.
4. **Decided.** The user's choices, plus the project rules this request replaces. For a color, include:
   - the pairs that use it, with computed contrast in each theme. Leave the other colors open;
   - pairs that fail and must not be used;
   - where the color owns whole areas (header, sidebar, page top). A few colored links on a white page do not make a color the base;
   - how the dark theme is built. It is composed separately, not inverted. Bright cyan or neon text on near-black reads as generated, and the detector can miss it when it is the only such color, so check by eye.
5. **Open.** What impeccable chooses, and the looks to avoid: the current site, the best-known site in the field, and the subject's cliché.
6. **Keep.** Copy, data, URLs, anchors, features, and generated files that nobody edits by hand. If a banned element carries information (a small label above a heading, for example), say where that information moves.
7. **Answers** to the stops above.
8. **Steps.** Separate branch or worktree, and captures of the old pages. Direction round. Check the direction contract against sections 4 and 5, because a wrong idea is cheaper to fix there than in CSS. One page until it is good, then the rest, including 404 and empty states. `audit` and `polish` once each. Finish review last, because later edits make it stale: at most 2 rounds, 1 when nobody is there, with leftovers reported.
9. **Pass conditions.**
   - A fresh agent picks the new version from unlabeled before and after shots.
   - The measured problems are solved. No old color is left in tokens or hard-coded values.
   - Contrast, overflow and reduced motion are already in impeccable's own checks. Add a line only for a state, width or theme it would not try here.
   - Motion is checked on video, and long loops can be paused.
   - It works in the production build. A Content-Security-Policy can block fonts and scripts that work in development.
   - The project's own checks are green. Only tests that pin the old look may change.
10. **Delivery.** Branch or PR, the evidence to attach, and what waits for the user (merge, deploy).

Keep the file under about 10 KB. Do not repeat rules impeccable already follows by itself.
