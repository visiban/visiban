---
name: voc
description: Voice of Customer panel — evaluate a feature from Visiban persona perspectives with scored feedback.
argument-hint: "<all|persona names> <feature description>"
---

# Voice of Customer Panel

You are running a structured Voice of Customer (VoC) review. Your job is to evaluate the proposed feature or change from the perspective of each Visiban persona and return a scored panel report.

## Arguments

`$ARGUMENTS` — a description of the feature or change to evaluate. If `all` is the first word, evaluate from the 8 core personas. Otherwise, evaluate only from the personas named by handle (the `Handle:` values in `.claude/personas.md`, e.g. `practitioner approver`); retired names (Maya, Jordan, Sam, Alex) are accepted through the alias table in `.claude/personas.md`. With no names, choose the personas the feature touches (typically 4-6) and say which were chosen and why.

## Personas

Read `.claude/personas.md` before running the panel: it holds the roster, each persona's criteria, hard NOs, grounding tier, the cross-persona tensions and the scope guards. Do not restate or invent personas here. Respect the scope guards (no Gantt, sprints, resource capacity planning or exec/portfolio dashboards) and do not soften findings for the anti-personas.

## What to do

For each requested persona, produce a panel section in this format:

```
### [Name] — [score]/10

**Perspective:** [1–2 sentences describing how this persona encounters this feature in their workflow]

**What they like:** [bullet list, 1–3 items]

**Blockers / concerns:** [bullet list, 1–3 items — label each 🔴 blocking or 🟡 minor]

**Verdict:** [one sentence summary]
```

After all personas, produce a summary section:

```
## Panel Summary

**Average score:** [X.X]/10
**Key blockers:** [list any 🔴 items across all personas, or "None"]
**Recommendation:** [Proceed / Proceed with adjustments / Revisit design — one sentence justification]
```

**Ledger:** report `blocking <k>` to the caller, where `<k>` is the number of 🔴 blockers among the findings counted in `<N>` (those that changed the design), so it lands in the MR's `## Gates` line.

## Rules

- Score 1–10: 1 = actively harmful, 5 = neutral/acceptable, 10 = delightful
- A 🔴 blocker means the feature as described would frustrate or fail this persona in a significant way
- Be honest — do not inflate scores. A feature that benefits one persona but confuses another should show that split
- Every 🔴 blocker carries a falsification line (what observation would show it wrong)
- Scores and the average are modeled estimates, never user research and never a decision
- Keep each section concise — this report feeds directly into the architect review prompt
