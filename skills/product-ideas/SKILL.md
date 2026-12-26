---
name: product-ideas
description: |
  Propose about 20 feature ideas for a product, each with a screen design, a user flow and a clickable three-screen mock. The owner sorts them like cards into liked, disliked and partly liked, and the liked ideas and parts are combined into roadmap items.
  Use when: someone asks what to build next, wants many product or feature ideas to choose from, or needs candidates for a roadmap. The product can be their own project or a known app such as X, Notion or TikTok.
  Use another skill when: an existing app needs a review of its current journeys and at most three ranked fixes (ux-opportunities), or the feature is already decided and its UI options need comparing (product-inspiration).
  Keywords: feature ideas, product ideas, roadmap, brainstorm, 機能案, プロダクト案, アイデア出し, ロードマップ, 次に何を作る.
metadata:
  argument-hint: "[product, project path or URL] [theme]"
---

# Product Ideas

Give the owner many concrete ideas to react to, then turn the reactions into roadmap items. Write everything the owner reads in their language.

The work ends at the roadmap. Detailed visual design, technical design and changes to the product's code belong to later work.

Read [references/handoff.md](references/handoff.md) before step 3. It defines the files that the steps pass to each other.

## 1. Ask about past preferences

Ask one yes/no question before any other work, and wait for the answer:

> Use your past likes and dislikes for these ideas? Yes / No

Skip the question only if the request already answers it. If nobody can answer, use No and say so.

- **Yes:** recall the past preferences as described in the handoff reference. If they are empty or unavailable, say so and continue without them.
- **No:** do not open the preference data or the results of earlier runs, and do not use likes or dislikes remembered from elsewhere. An idea the owner once rejected may come back.

Either way, step 4 records this run's results. The answer controls reading only.

## 2. Understand the product

Use the current project if no product is named. For an own project, read its README, product documents, routes and main screens, and open the running app if that is easy. For a public product, use its official site, help pages and the release notes of the last 90 days. Your memory of a product may be out of date, so check current features on the web.

Write a short brief with these points:

- Who uses it, in which situation, and what they want to get done.
- Why they choose it over the alternatives, and what makes them return.
- What it already does, including features announced but not released.
- What it should stay away from: its character, business model, platform and stated limits.
- Which statements come from a source, and which are guesses. Include the date of the check.

Show the brief in a few lines and continue. Ask a question only if two readings of the product would lead to different ideas.

## 3. Make about 20 ideas

**Choose before drawing.** List about 30 candidates, one line each, as "when [situation], [user] can [do something], so that [result]". Then cut the list to about 20:

- Merge two candidates if the same user would solve the same problem with them, even if the screens differ.
- Drop a candidate if the product already does it. Keep it only if you can name what is new. If users can already build it from existing features, say what becomes easier.
- Drop a candidate that would fit any product unchanged. "Add an AI assistant" or "add dark mode" says nothing about this one.
- Spread the rest over different users, moments of use and sizes. Include small additions and a few bold ideas. If more than five ideas serve one moment, or more than four share one kind of solution (check and fix, remind, automate), replace the weakest.

If fewer than 20 survive, deliver fewer and say why.

**With past preferences,** let them guide about 15 ideas and mark each of those with the preference it follows. Choose the other five or so without them, so that the owner's taste can still change. A preference from another product counts only if its reason applies here.

**Write each idea** so that the owner can judge it in under a minute:

- Title: what the user can now do.
- Pitch: one or two sentences on what the feature does and why the user would want it. This is the first thing the owner reads.
- Problem: who has it, and when. Mark it as sourced, with a link, or as a guess. If more than half of the problems are guesses, look for more user feedback before drawing.
- Screen: what is on it, where it sits in the product, and what draws the eye first.
- Flow: three to six steps, from where the user already is to the result.
- Parts: two to four separable pieces of the idea, each with a short label. The owner can like one part and reject another.
- Closest existing thing: the feature or product nearest to this idea, and the difference. Check the product itself, its higher plans and its add-ons, and link the source. A help page that omits a feature does not prove that it is missing, so write "not found in the pages checked".
- Guess: the assumption that would sink the idea if it is wrong, and any conflict with how the product earns money.
- First version: the smallest release that still solves the problem, in one line.
- Works with: the numbers of ideas that would be stronger together with this one, if any.

**Give each idea a three-screen mock.** Show where the user starts, the main action, and the moment when the idea pays off. The owner presses through them on the sorting page. Describe the screens with the mock parts in the handoff reference instead of writing HTML. Use realistic content in the owner's language and the product's own terms, the phone or desktop layout depending on where the feature lives, and the product's main colour. Do not copy logos or present the mock as a real screen.

Before showing the set, read the 20 titles and problems in a row and replace any near-duplicates. Then name the five weakest ideas with one reason each and improve or replace those you can. Do this once, and do not score the ideas. If a browser is available, open the sorting page from step 4, look at the mocks, and fix overflowing or unreadable text.

## 4. Let the owner sort

Build the sorting page with `scripts/triage.py`, following the handoff reference, and open it for the owner or give them its path. It shows one idea at a time. They swipe or press to like, dislike or partly like it, mark single parts, and add a note. At the end they copy the result and paste it into the chat. If they would rather answer in the chat, or cannot open the page, use the fallback in the handoff reference.

Wait for the result. Do not sort on the owner's behalf or say which ideas you find weak before they have sorted. An idea without a mark is undecided, which is different from disliked.

Read the result back in a few lines: the number of ideas in each group, the liked parts, and what the notes have in common. Then record it. If it was not saved to the preference data, say so.

## 5. Combine what they liked

Build one to three product directions from the liked ideas and liked parts. Start from the ideas that work well together. For each direction, explain:

- what the product becomes for its users, in one sentence
- which ideas and parts it uses, by number
- how the user moves through the combined screens
- where two liked pieces conflict, and which one you would keep

Leave out disliked ideas and parts. If a direction needs something undecided or new, label it.

Now build fuller mocks of the liked ideas as HTML pages. The sorting mocks only step forward. Here the owner should be able to use the controls of the main flow, with sample data. One mock can cover several ideas that share a flow. If more than six separate mocks would be needed, ask which to build first.

Recommend one direction and ask the owner to choose, change or mix them. If little was liked, offer another round instead. In a new round, use the notes from this one, and do not repeat a disliked idea unless you say what changed. This holds even if the answer in step 1 was No, because it is the same run.

## 6. Write the roadmap

Write `roadmap.md` for the chosen direction. Group the items under Now, Next and Later, and explain the order by user value and by which item needs another first. For each item include:

- the user problem and the result the user gets
- what is included, and what is left out for now
- the screen and flow in a few lines, with a link to the mock
- the idea and part numbers it came from
- what it depends on
- a sign that it works, and a sign that it should be dropped
- open questions and guesses

Do not invent dates, effort estimates or user numbers. List liked ideas that did not make the roadmap at the end, with the reason.

Give the owner the path to the roadmap and the mocks, and name the first item to take into design. Create issues or edit an existing roadmap only if they ask.
