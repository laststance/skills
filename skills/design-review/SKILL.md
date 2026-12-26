---
name: design-review
description: |
  Review a rendered web UI for visual hierarchy, broken type, spacing, responsive layout and interaction problems. Verify requested fixes in the same states.
  Use when: someone asks for a design review, a quick visual sanity check, or a final pass on implemented screens.
  Keywords: design-review, visual QA, design polish, layout review, デザインレビュー, 見た目の違和感.
metadata:
  argument-hint: "[URL or screen] [--quick | --deep | --build | --regression | motion] [--fix]"
---

# Design review

Review the experience a person gets on screen. A review request is read-only.
Fix confirmed defects when the user or calling workflow asks for fixes, including
`--fix`. Preserve unrelated changes. Publishing and committing need their own scope.

## See the task first

Start with the supplied URL, screens or changed route. Use the project's browser
or test runner. Read the applicable design notes and shipped tokens. Keep the
product's visual language. A deliberate departure from a guideline needs a
visible cost to count as a defect.

Follow the main action from first glance to its result. Can you tell where you
are, what matters, what to do next and whether it worked? Look at the whole
viewport, then at the text and edges at native scale. Compare repeated components
across states. A polished layout can still hide a critical action.

- **Quick / --quick** covers the named screen and the most revealing next state.
  **--deep** extends to adjacent routes, long content and recovery states.
- **--build** reviews the current work in progress. **--regression** repeats
  the prior route, data, viewport and actions and checks neighbors for new damage.
- **motion** uses a recording or frames from start, transition and rest. Check
  interruptions, lost focus, jumps and reduced motion. A still shows only one instant.

For live UI, test a roomy and a narrow supported width, then resize near the
first failure. Use real long labels and actual content. Exercise focus by keyboard,
open a menu or dialog and scroll it, and check relevant themes. Wait for fonts and
layout to settle. With supplied captures only, state which interactions are unverified.

## Investigate suspicious pixels

When the browser permits DOM measurements, evaluate the expression in
[scripts/probe.js](scripts/probe.js) in each affected state. Locate each lead by
`tag@x,y` in viewport CSS pixels. A negative gap means overlap. The probe samples
visible sibling controls, Latin words and digits in short labels, and boxes that
clip their own content. Check nested controls and other writing systems by eye.

- **Type.** Look for a word broken inside a short label, a stranded letter or
  unit, a clipped last line, or a value missing its distinguishing suffix. Check
  actual text line boxes and the clipping ancestor. Inspect native selects and
  placeholder text by eye. Allow normal prose reflow and language-specific breaks.
- **Spacing.** Trace independent controls across the row *and between rows*.
  Measure border-to-border gaps on both axes against a healthy peer. Inspect
  negative space around icons and at container edges. Zero may be deliberate
  for a joined control. Confirm obscured content by scrolling or hit testing.
- **States.** Check contrast on the rendered surface, including disabled, active
  and focused controls. Verify that sticky layers leave the last action reachable.
  Distinguish an intentional scroll region from content nobody can reach.

Do not turn a probe lead, arbitrary pixel threshold or aesthetic preference into
a finding. If intent is unclear, compare a nearby width or a sibling before
calling it broken. A clean probe does not establish a clean design.

## Deliver or repair

Lead with the highest user impact. For each distinct cause give the location,
viewport and state, what is visibly wrong, the consequence, evidence and the
smallest useful correction. Separate optional polish. If nothing is confirmed,
say what was checked and where coverage stops. Keep captures local and omit
personal data.

For authorized fixes, reproduce first, edit the owning component or shared rule,
then replay the identical steps and compare before/after at the failing and
neighboring widths. Check long content, focus, scroll and both themes as relevant.
Guard the observable failure with a test when practical. Report what changed,
what still fails and what could not be verified. Stop before a speculative redesign.
