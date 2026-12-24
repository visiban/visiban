# Accessibility scans (axe-core)

`frontend/e2e/a11y.spec.ts` runs [axe-core](https://github.com/dequelabs/axe-core) through
`@axe-core/playwright` at WCAG 2.1 A and AA on the states listed in that file's `StateName` type. They include:

- board view, card detail dialog, command palette, filter bar (expanded) and settings page
- four of them on the Analytics tab (Overview, a breakdown, the drill drawer and Swimlanes, #2787)
- member management modal (Board Settings, Members tab)
- Board Settings with the "Find a setting" box empty, with a query that has results and with a
  query that has none (#2942)
- mobile navigation (375 px)
- the group tree (the nav drawer's nested Groups list)
- a group detail page with its subgroup boards and Load more footer

It runs inside the existing `playwright-e2e` CI job, so there is no separate job to find.

## What fails the job

- A violation whose rule id is not in the `BASELINE` map for that state.
- A baselined rule that now affects more nodes than its recorded `maxNodes`.
- A baselined rule that now affects fewer nodes than its `maxNodes`. The message says
  `lower maxNodes for <rule> in "<state>" to N`: set the count to N. `maxNodes` is an exact
  count, so the baseline shrinks one node at a time, not only when a whole rule is fixed.
- A baselined rule that no longer reproduces. Delete its entry: the list only shrinks.

## Reading a failure

The assertion message lists, per rule: the rule id, impact, help text, a `helpUrl` to the Deque
rule page, and the CSS selector of each offending node. Open the `helpUrl` first; it explains the
rule and the fix. Then find the element from its selector.

To reproduce locally:

```bash
cd frontend && source ../.envrc
npx playwright test e2e/a11y.spec.ts
```

Common fixes: give icon-only buttons an `aria-label`; make an `aria-label` contain the visible
text as whole words, in order (WCAG 2.5.3; axe splits on punctuation, ignores parentheses, and a count
in an adjacent span needs a real space before it); use the contrast-checked color tokens in `frontend/CLAUDE.md` rather than
`text-info` on tinted backgrounds; never nest a button or link inside another interactive element.

## The baseline

`BASELINE` in the spec records violations that a scanned state already has, each tied to an open
issue. It is currently empty.

When an entry exists, fix its issue, then remove the matching entries. Never add an entry for a regression you just introduced;
fix the regression. A new entry needs an open tracking issue.

Each entry names its issue only as a `// SUPPRESSED-UNTIL(#N)` comment on the same line:

```ts
'<axe-rule-id>': { maxNodes: 1 }, // SUPPRESSED-UNTIL(#<issue>)
```

`suppressions-check` scans `frontend/e2e`, so once that issue closes with the entry still in
place the job fails and names the line (see [Suppressions](suppressions.md)). Closing an issue
therefore means deleting its entries, or re-pointing them at a new open issue if the fix was
partial.

## Adding a state

Add the name to `StateName`, write a test that drives the UI into the state and calls
`scan(page, '<state>')`, run it, and fix or baseline (with an issue) what it reports.
