---
name: kaizen
description: Audit the development harness by reading the `## Gates` ledger across recently merged MRs — computes per-gate yield, run count, and ledger adoption, and names concrete gate-narrowing candidates with evidence. Distinct from /pre-release, which audits the codebase.
argument-hint: "[window]"
---

# Kaizen — Harness Audit

`/kaizen` audits **the development harness itself**: does the gate battery
(`architect`, `security-review`, `rbac-check`, `perf-check`,
`broadcast-check`, `migration-check`, `regression-check`, `ux-design`,
`ux-review`, `changelog`, `test-scaffold`, `api-docs`, `docs-writer`, `voc`,
`dependency`, `enterprise-check`) still earn its slot? It asks "does this
check still mean anything?" — never "is the code correct right now?".

## `/kaizen` vs `/pre-release` — do not merge these

| | `/pre-release` | `/kaizen` |
|---|---|---|
| Audits | the **codebase** | the **development harness** |
| Question | "what becomes a public commitment we can't take back?" | "does this gate still catch anything?" |
| Input | source files, migrations, API surface | `## Gates` lines in merged MR descriptions |
| Output | 🔴/🟡/🟢 findings against a release | per-gate yield table + narrowing candidates |
| Cadence | feature freeze + one sprint before tag | ad hoc, whenever gate drag is suspected |

If a future change tries to fold these into one skill, that is a regression
— they read different inputs and answer different questions. See issue
#1094 for why this skill exists: `CLAUDE.md` has required the `## Gates`
ledger since before this skill did, cited "kaizen finding #682" as settled
precedent, and no `/kaizen` existed to have produced it. This skill is the
reader the rule already assumed.

Related, not duplicated: #1093 (a gate that can go green forever without a
self-test — "can this gate fail?"), #1090 (a gate that flips on run-to-run
variance — "can this gate ever reliably pass?"). This skill covers the third
case: a gate that runs, passes, reports honestly, and simply never finds
anything.

---

## Step 0 — window

Read `$ARGUMENTS` as an integer window (number of most-recently-merged MRs
to audit). Default to **30** if empty or not an integer — this matches the
sample size issue #1094 was scoped against, and GitLab's API returns them in
one page.

---

## Step 1 — run the parser

The parsing is mechanical (regex over MR descriptions) and lives in
`scripts/kaizen_gate_ledger.py`, not in this skill's own reasoning — a
20-line yield table should be reproducible byte-for-byte on a re-run, not
re-derived by eyeballing 30 descriptions each time.

```bash
python3 scripts/kaizen_gate_ledger.py --window "$WINDOW" --json > /tmp/kaizen-report.json
python3 scripts/kaizen_gate_ledger.py --window "$WINDOW"                  # human table, same run
```

(`$WINDOW` defaults to 30 when unset; `--window` must be an integer 1..100 and
`--project` one of `visiban/visiban` (default) or `visiban/visiban-enterprise`, or the script exits with an error.
File paths such as `--input` must resolve under the repo, cwd, or temp dir — see
`scripts/_paths.py`.)

(`--input <file>` reads a local JSON array of MR objects instead of calling
`glab` — this is what the test fixture and any offline re-run should use.)

### Parser grammar — looser than `.claude/skills/mr/SKILL.md` documents

The `mr` skill's canonical line is `gate: <name> — <N> findings (<model>; blocking <k>)`. Real MRs
also use: en/em/plain dashes with variable spacing (including the
fixed-width-aligned form inside a fenced code block), singular "finding",
bare `n/a` with no parenthetical, and non-numeric "deliverable" outcomes
(`ran (...)`, `fragment added (...)`, `deferred to #NNN`, `see pipeline`) for
gates whose mandated output is an artifact rather than a finding count —
`changelog`, `docs-writer`, and (inconsistently — sometimes numeric, sometimes
not) `test-scaffold`. The parser accepts all of this loose-but-real grammar
rather than only the documented strict form, because rejecting real lines
would silently understate both adoption and run counts. **Say this in the
report** — do not present the parsed numbers as if every line matched the
documented format cleanly.

`test-scaffold`'s split reporting style (numeric in some MRs, deliverable
prose in others) is itself worth one line in the report as a harness
consistency note, not a yield finding — it means the harness doesn't agree
with itself about what kind of gate `test-scaffold` is.

---

## Step 2 — read the adoption line first

The script's JSON carries `adopted` / `window` / `adoption_pct` at the top
level. **State this before any per-gate number** — CLAUDE.md is explicit
that a yield number without its coverage is misleading, and adoption biases
which MRs even have data to compute yield from. If adoption is below ~50%,
say plainly that the sample is small relative to the branch population and
that gates could be silently under- or over-represented.

If this run's adoption differs materially from a previously reported number
(e.g. issue #1094 measured 11/30 at filing time), **do not silently overwrite
that history as if this were the first measurement** — say both numbers and
that the difference reflects continued MRs landing between measurements, the
same "re-measure, don't trust the old number" discipline `CLAUDE.md`'s memory
section asks for elsewhere. A stale number in an issue is not evidence the
new number is wrong.

### Cost — read it after adoption, never as a verdict on its own

The JSON's `cost` object (and the text report's `## Cost` section) reads the cost ledger
lines `/wave` writes in `## Gates` (`subagent-tokens:`, `orchestrator-tokens:`,
`est-cost-usd:`, or `cost-ledger: off`; #2128, `docs/maintainers/cost-ledger-reporting.md`). **Per-MR
cost is not the `## Gates` `est-cost-usd:`** (#2154): that is a go-ahead snapshot whose
orchestrator share every MR of a wave repeats. The script sums the MR's
`## Cost of this MR` records that state `Window: S to U`, posted by the token user or the MR
author, read from the notes of every MR without `cost-ledger: off` (windows from different
sessions may overlap in time but not in tokens, so they are summed; only an identical window
excludes). `subagent-tokens:` still comes from `## Gates` (per branch). Report it in this order:

- **The state counts first:** `recorded`, `disabled` (the MR said `cost-ledger: off`:
  nothing recorded, by choice) and `none` (no figure yet) of `mrs`. A disabled MR is never 0
  and never averaged; a window of disabled MRs is not evidence that cost fell. When `state`
  is `disabled` or `none`, say that and stop: there is no cost finding to make.
- **`excluded`** (by reason code -> MR ids; the text report prints each reason with its
  count and ids): recorded MRs left out of every cost mean because no windowed record could
  be summed: a legacy `Window end:`-only record, no record, an unparsed record, notes
  unreadable, a record by another user, a duplicate record number or window, a record with a partial
  USD total (`N+`: a model had no price row, or an orchestrator transcript that could not be read, so the sum would read low). They are never 0. **Always state how many MRs the means rest on
  (`est_costed` of `recorded`) and how many were excluded and why**; if most are excluded,
  say the means are thin and make no cost finding. Run live, the script reads each costed
  MR's notes; offline (`--input`) an MR carries `notes` and `token_user_id`.
- **`malformed`** lists MRs whose cost lines fail `scripts/cost_ledger_lines.py`. Their
  malformed figures are ignored, not read as 0. Report them as a truthfulness note (Step 4).
- **`by_class`** (branch prefix, as the yield watch buckets it): mean cost (summed windowed
  records) over the class's costed MRs, mean `subagent-tokens` over its recorded MRs, or `disabled` / `none` as its state.
  `orchestrator-tokens:` is never averaged: it is a session's spend shared by every branch of
  one wave.
- **`by_gate`**: the mean estimate of the MRs a gate ran on vs was `n/a` on, and
  `findings_per_usd` (the gate's findings on those MRs over their summed estimate). It is the
  MR-level cost, not the gate's own cost: the ledger records cost per MR. Treat it as context
  for a yield finding (a 0%-yield gate on the most expensive MRs is a stronger narrowing case),
  never as a verdict by itself, and say how many costed MRs it rests on.
- The cost is a list-price estimate from `.claude/model-prices.json`, not a billed
  amount. If many recorded MRs are excluded as "a record with no USD total" (`no_usd`), the
  price table has likely gone stale (over 90 days): say so; it is refreshed by hand.

---

### Rescues — report the count, zero included

The JSON's `rescue` object (and the text report's `## Fable rescues` section) reads the `rescue:`
lines `/wave` writes in `## Gates` (#2304): `reported` MRs carry a line (`rescue: none` counts), and
`by_choice` always lists `fable`, `opus-again`, `dropped` and `escalation-pending` with `total` and a
`resolved` / `failed` / `n/a` split. This is the data the `/wave` "Measuring whether it earns its
slot" section asks for: compare `fable` outcomes against `opus-again` outcomes. **State `reported`
of `mrs` first**: an MR with no line is silent, not zero, and issues dropped with no MR never appear
here. Small counts are not a verdict; say "n too small" rather than ranking the choices.

**Two of the counts are not measurements** (macrodream/blueprint#416). `choice dropped` and
`choice escalation-pending` are not recordable from MR ledgers (a rescue that never reaches an MR is
never written to one), and `outcome failed` is undercounted (only a failed Opus-again attempt that a
later rescue resolved is recorded; a rescue whose last attempt failed never reaches an MR ledger). The
text report prints that note under the counts; a 0 there is a storage artifact, so do not quote it as
a real outcome. Quote the rest of the block, zeros included. A `rescue:` line that parses as neither
form is not counted: the report warns with the count (the JSON `rescue.malformed`), and the fix is in
that MR's description (`scripts/cost_ledger_lines.py --file <body.md>` names the problem).

## Step 3 — apply the thresholds (already computed per gate)

The script's `verdict` field per gate is one of:

- **`inconclusive (n=X < 10)`** — fewer than 10 findings-bearing runs. Report
  the gate's raw counts but do not draw a yield conclusion from it. A 0%
  yield over 2 or 3 runs means nothing; say so explicitly rather than
  omitting the gate.
- **`fast-path candidate (0% yield, narrow the trigger — never delete)`** —
  ≥10 runs, zero of them found anything. This is the actionable signal
  #1094 exists to surface.
- **`load-bearing (resist trimming)`** — >50% yield. Call these out
  explicitly as gates to leave alone; a narrowing proposal that doesn't
  mention which gates are working *against* the trimming pattern reads as
  one-sided.
- **`deliverable gate — ...`** — `changelog` / `docs-writer` /
  `test-scaffold`-when-reported-as-deliverable. No yield applies; report the
  run count only.
- **`normal`** — between the two thresholds, or exactly at 50%. Neither
  actionable nor load-bearing; report the number, no verdict language needed.

### The one hard rule: never propose deletion

A `fast-path candidate` verdict is a proposal to **narrow the gate's trigger
condition** — e.g. "run `ux-design` only when the diff introduces a new
interaction pattern, not on every UI change" — never to remove the gate from
the roster. This is an explicit acceptance criterion in #1094, not a style
preference. If a narrowing proposal has no defensible narrower trigger to
propose, say the finding is "flagged, no narrowing proposed yet" rather than
reaching for deletion as the fallback.

The continuous counterpart of this step is `scripts/kaizen_fastpath_proposal.py`
(#1145): it turns the yield watch's (#1144) consecutive-zero streaks into a
proposed fast-path table diff plus a cited evidence section for a reviewed MR.
This skill stays the manual cross-check of that proposal (it sees adoption,
phantom gates and load-bearing gates, which the streak data does not). See
`docs/maintainers/kaizen-fastpath-proposal.md`.

---

## Step 4 — truthfulness findings rank above speed findings

Before ranking any yield/narrowing finding, check for these — they undermine
every other number in the report if left unmentioned:

1. **Phantom gates.** For every gate name appearing in the ledger, confirm a
   corresponding file exists: `.claude/agents/<name>.md`,
   `.claude/skills/<name>/SKILL.md`, or (for `voc`) `.claude/skills/voc/`
   per the `mr` skill's own documented shorthand. A name with no backing
   file is being tallied as "covered" while it can never actually run —
   report it before any yield number, since it means the adoption/run counts
   for that name are uninterpretable.
   Two ledger labels resolve to the `completeness-check` agent and are not
   phantoms: `completeness-check/fix-diff` and `completeness-check:r2` (the
   parser's key for a `completeness-check` line whose parenthetical opens with
   `round 2`). Read `:r2` yield as the measure of whether the conditional
   round-2 audit earns its agent (its total counts only what round 1 missed;
   consistently high `overlap k/N` means it adds little), and sum the `causes:`
   tallies across both rounds — a real share of `requirement-unclear` supports an
   acceptance-criteria check in `/wave` Step 2; near zero means up-front
   questions would not have prevented the findings.
2. **Self-inconsistent reporting.** A gate reported both numerically and as
   a deliverable across different MRs (see `test-scaffold` above) — the
   harness doesn't have one shared idea of what the gate produces.
3. **Any stale claim this run's data contradicts** — e.g. a previously
   recorded adoption/yield number in an issue or memory file that no longer
   matches. Report the correction, not just the new number silently.

Only after these, list yield/speed findings (fast-path candidates,
load-bearing confirmations).

---

## Step 5 — declined findings

`.claude/kaizen-declined.json` is the ledger of findings a user has already
seen and declined to act on. **Read it before finalizing the report; write
to it only when the user explicitly declines a finding in this session** —
never seed a decline preemptively.

Schema: a JSON array of objects:
```json
[
  { "id": "ux-design:fast-path-candidate", "declined_on": "2026-09-15", "note": "one-line reason the user gave" }
]
```
`id` is `<gate>:<verdict-kind>` (e.g. `migration-check:fast-path-candidate`,
`test-scaffold:self-inconsistent-reporting`) — stable across runs as long as
the same gate keeps landing the same verdict kind. Before including a
finding in the capped list (Step 6), skip any whose `id` already appears
here. If a declined finding's underlying verdict has since changed (e.g. a
gate that was a fast-path candidate is now `normal`), it naturally drops out
on its own — no cleanup needed.

---

## Step 6 — cap and report

Cap the report at **~5 findings total**, truthfulness findings first (Step
4), then yield/narrowing findings ordered by run count descending (the
best-evidenced fast-path candidates first). Always include, regardless of
the cap:

- The adoption line (Step 2).
- The cost state line (recorded / disabled / none, Step 2), even when nothing is recorded.
- The full per-gate table (every gate, every verdict) — the cap applies to
  *narrative findings*, not to the raw table. Hiding a gate's row because it
  didn't make the top 5 findings would recreate the exact invisibility
  problem #1094 exists to fix.

Report format:

```
## Kaizen — Harness Audit — <date> — window: last N merged MRs

### Adoption
`## Gates` present in A/N MRs (P%). <caveat if low/changed from prior measurement>

### Gate ledger
<full table: gate | runs | zero | >0 | n/a | skipped | unscored | yield | verdict>
<blocking table: gate | runs carrying `blocking <k>` | blocking>0 | blocking-hit rate | blocking total,
 preceded by "N of M numeric runs carried it"; runs without the field are excluded, never counted as 0>

### Rescues
(reported of mrs; count by choice with outcomes, zeros included)

### Cost
<state counts (recorded / disabled / none of N); how many recorded MRs were costed from windowed
records and how many were excluded, by reason; by class and by gate when recorded, else the
disabled or not-recorded-yet line, never a 0>

### Findings (max 5, truthfulness first)
1. 🔴/🟡 <finding> — evidence: <numbers> — proposal: <narrow X to Y>  [or: declined <date>, skipped]
...

### Declined (not re-raised)
<any finding suppressed this run because .claude/kaizen-declined.json already covers it>
```

Never present this report's contents as user research or as a substitute for
`/pre-release` — it is a harness read, not a code or product audit.

---

## Step 7 — Write and commit the audit snapshot

The report lives only in this session. Make it survive it (#1355): write a dated snapshot to `docs/audits/` and commit it on a branch.

1. **Name it** `docs/audits/YYYY-MM-DD-kaizen-<scope>.md`, with the day the run happened and the window as `<scope>` (for example `mrs-2026-12`). The convention and the contents are in `docs/audits/index.md`.
2. **Write the report's sections** (adoption, gate ledger, rescues, cost, findings, declined) with the per-gate yield and each narrowing candidate's evidence, plus what the window did not cover. Findings you accept or decline go in as the triage decision, with the issue number when one was filed. Record a finding as `undecided` until the user rules on it; never fill in a decision the user has not made.
3. **Leave out every confidential finding.** A snapshot is public. A finding that belongs to a confidential issue (check the `confidential` flag through the API, not the body) stays there; give only a count of such issues, with no issue numbers and nothing about their content.
4. **Commit it on a branch in its own worktree, never on `main`**: `git fetch origin && git worktree add -b docs/audit-kaizen-<scope> ../visiban-wt/audit-kaizen-<scope> origin/main`, then work in that worktree, add the file, its row in `docs/audits/index.md` and the three redirect rules for it in `docs-site/public/_redirects` (`/next/audits/<name>/`, `/audits/<name>/`, `/v1.2/audits/<name>/`; copy the `audits` rules there, pointing at the new file; the docs-site test fails without them), commit, push, and open an MR. A docs-only MR needs no changelog fragment. Do not merge it.
5. **Report the branch and MR URL** after the report.

## Rules

- **Never recommend deleting a gate.** Only narrowing its trigger condition,
  with a specific proposed condition.
- **`0 findings`, `n/a`, and `skipped` are three distinct states** — never
  average or sum them together. `n/a` never counts toward a gate's run
  denominator; `skipped` is a compliance signal (the gate should have run
  and didn't), reported separately, also excluded from yield.
  A line whose fields include `budget-stopped` (e.g. `0 findings (sonnet;
  budget-stopped)`) is an unfinished pass: it is read as unscored, never as a
  `0 findings` run, and never feeds yield or the zero streak.
- **Report the blocking-hit rate beside yield (#2680).** A line's optional `blocking <k>`
  counts the findings among those in `<N>` that the gate put in its own blocking tier; the report's
  `blocking-hit rate` is the share of field-carrying runs with `k > 0`. Say how many runs
  carried the field, and draw no severity verdict from a sample that is mostly pre-field
  ledgers. A `blocking x` or `blocking` above the findings count is flagged, not scored.
- **Always report adoption alongside yield**, every run, not just when it's
  low.
- **A gate with fewer than 10 findings-bearing runs is inconclusive** —
  report its raw counts, draw no verdict.
- **Truthfulness findings (phantom gates, stale claims, self-inconsistent
  reporting) outrank yield findings** in the capped list.
- **Cap at ~5 findings; never re-raise one recorded in
  `.claude/kaizen-declined.json`.**
- This skill only reads MR descriptions and repo files — its one write is the
  audit snapshot in `docs/audits/` (Step 7). It does not modify
  application code, does not open issues, and does not file its own findings
  as GitLab issues automatically. Report to the user; let them decide what
  to act on.
