---
name: mr
model: sonnet
disable-model-invocation: true
description: >
  Open a GitLab merge request for the current branch targeting main. Runs
  pre-flight checks (clean branch, changelog fragment present, no duplicate
  MR), writes a structured description with a machine-readable Gates ledger,
  and creates the MR via glab. Use this whenever the user asks to open,
  create, or submit an MR.
---

# MR Skill

Create a GitLab merge request for the current branch.

## Invocation

```
/mr
```

No arguments. Always targets `main`. Always uses `glab mr create`.

### Who invokes this — user vs. agent

`/mr` is **user-invoked only**: its frontmatter sets `disable-model-invocation: true`
because opening an MR is a merge-adjacent side effect the user should trigger
deliberately (the agent must never auto-merge — see the git workflow rules in
`CLAUDE.md`). The agent therefore *cannot* call `/mr` through the Skill tool, and
must not try.

When an agent needs to open an MR as part of automated work (e.g. a `/wave` run),
it **reproduces Steps 2–4 below directly** with `glab mr create` — same description
structure, same heredoc, same `Closes #NNN` rule. Guidance elsewhere that says
"always use `/mr`" means *produce the MR the `/mr` way*, not *call the skill*. This
file is the canonical format for **both** paths, so the two stay identical. The same
split applies to `/fix-mr` and `/release`.

---

## Step 1 — Gather context & pre-flight (Sonnet sub-agents, in parallel)

Spawn these sub-agents concurrently using the Agent tool with `model: "sonnet"`:

1. **Branch & diff analysis**: "Run `git branch --show-current`, `git status --short`,
   `git log main..HEAD --oneline`, `git diff main...HEAD --stat`, and
   `git status --porcelain`. Return all output verbatim. If there are uncommitted
   changes (porcelain output is non-empty), flag it prominently."

2. **Pre-flight checks**: "Run these checks and report results:
   (a) Changelog fragment: run
   `git diff --name-only origin/main...HEAD | grep -E '^changelog\\.d/[^/]+\\.(added|changed|fixed|security)\\.md$'`
   and report whether a fragment file is present. Also run `ls changelog.d/` to show
   existing fragments.
   (b) Branch naming: run `git branch --show-current` and verify it follows the
   `feat/`, `fix/`, `docs/`, `chore/` prefix convention from `CLAUDE.md`.
   (c) Existing MR: run `glab mr list --source-branch $(git branch --show-current)`
   and report any existing MRs with their titles and URLs."

Wait for both agents to return. Then evaluate:

- If there are uncommitted changes, **stop and tell the user**.
- If no changelog fragment is present and the branch is **not** exempt, run the
  `changelog` gate to create one before proceeding (fragment format:
  `changelog.d/<issue-or-slug>.<type>.md`, types `added`/`changed`/`fixed`/`security`;
  contributor-tooling entries use a `tooling-` slug prefix, see `changelog.d/README.md`
  — never edit `CHANGELOG.md` directly).
- If an existing MR exists, verify it belongs to the current work:
  - If the title matches the current commits, report the URL and stop.
  - If the title does **not** match, **stop and tell the user** with a clear
    conflict description.

**Exempt from the changelog fragment**: `chore/*`, `ci/*`, `docs/*` branches;
dependency bumps; test-only changes with no behavior change — matching the
`changelog-check` CI job's own exemption list (`.gitlab-ci.yml`).

---

## Step 2 — Write the MR description

Using the research results from Step 1, analyse the commits and diff to produce:

**Title** (≤70 chars): Use conventional commit style — `feat(scope): short
description`. Derive from the most significant commit or the branch name.

**Body sections**:

```markdown
## Summary
- <bullet: what changed and why, 1–4 bullets>

## Changes
- <bullet per logical change group: component/file → what it does now>

## Requirements
<!-- pasted from the `completeness-check` gate: | # | Requirement | Source | Evidence | Status | -->
<!-- Omit this section only where completeness-check did not apply (a pure chore/CI-config branch). Never ship it empty. -->

## Test plan
- [ ] <specific thing to verify manually>
- [ ] <another verification step>
- [ ] Confirm CI pipeline is green

## Gates
<!-- machine-readable; one line per gate. Format: `gate: <name> — <outcome>` -->
- gate: <name> — <N> findings (<model>; blocking <k>)
- gate: <name> — 0 findings (<model>; blocking 0)
- gate: <name> — n/a (<why this gate does not apply to this diff>)
- gate: <name> — skipped (<user's reason>)

## Notes
<optional: migration steps, feature flags, known limitations, follow-up issues>
```

A follow-up issue for a deferred security finding must carry the `security::deferred` label and a milestone for planning (`docs/maintainers/security-deferred-label.md`); the pre-tag and `/pre-release` check scans all open `security::deferred` issues regardless of milestone.

Rules for the description:
- Be specific about *what* changed, not just *that* it changed.
- Link closing issues with `Closes #N` on its own line after the Notes section —
  see the closing-keyword rule below.
- If it's a UI change, add a Screenshots section placeholder:
  `## Screenshots\n<!-- attach before/after -->`.
- Do not pad with filler text.

### The `Closes #NNN` rule

Every MR that resolves a tracked issue **must** include a standalone line matching:

```
^(Closes|Fixes|Resolves|Closed|Fixed|Resolved|Close|Fix|Resolve|Closing|Fixing|Resolving)(:)?\s+(issues?\s+)?#NNN\b
```

Do **not** embed the reference in prose like "Closes the last scope of #450" or
"Closes part of #450" — GitLab's auto-close regex only allows an optional
`issue`/`issues` between the keyword and the number, so prose variants silently
fail and leave the issue open after merge. Before running `glab mr create`, scan
the drafted description for every `#NNN` this MR resolves and confirm each has a
matching standalone line — this is the single most common MR mistake in this
project's history (see `feedback_closes_keyword_in_mr` in memory). Fix it before
submitting, never after.

### The Gates section

Every MR that ran any agent gate carries this section. It costs nothing to author —
the gates already ran, and their outcomes are already known — and it is the
**only** record of gate *yield*. Without it, a gate that runs on every MR and never
finds anything is indistinguishable from a gate that catches real defects: both
look like compliance.

Rules:

- **One line per gate that ran**, using the gate's exact registered name:
  `architect`, `ux-design`, `ux-review`, `security-review`, `rbac-check`,
  `perf-check`, `broadcast-check`, `migration-check`, `regression-check`,
  `enterprise-check`, `completeness-check`, `dependency`, `test-scaffold`, `changelog`, `docs-writer`,
  `api-docs`, or `voc` (the established shorthand for `voice-of-customer` used
  throughout `CLAUDE.md`). Exact names matter. **Before adding a name here,
  confirm the corresponding file exists under `.claude/agents/` or
  `.claude/skills/`** — a name that resolves to nothing is a phantom gate: the
  ledger tallies it as covered while it can never actually run, which is worse
  than no gate at all.
- **A gate that has a distinct second mode gets a `/<mode>` label, not a new name
  and not parentheses.** `completeness-check/fix-diff` is the narrow re-check of the
  commits made in response to the first `completeness-check` (see
  `.claude/agents/completeness-check.md` § Fix-diff re-check). The ledger parser's
  gate-name pattern allows `/` but not spaces or parentheses, so
  `completeness-check (fix-diff)` is silently dropped from the tally. The label
  resolves to an existing agent, so it is not a phantom gate.
- **`completeness-check` may carry two lines — the one sanctioned exception to "one
  line per gate".** When its round-2 full audit ran (see
  `.claude/agents/completeness-check.md` § Round 2), round 2 gets its own line under the
  same gate name with `round 2` first in the parenthetical:
  `- gate: completeness-check — 2 findings (round 2; opus; blocking 1; causes: class-missed 2; overlap 1/3)`.
  Round 1's line carries `blocking <k>` and `causes: <tally>` too. Do not invent a `completeness-check-r2`
  name — it resolves to no agent and would be a phantom gate; the ledger parser
  (`scripts/kaizen_gate_ledger.py`) splits the two rounds by the marker and reports round 2
  as `completeness-check:r2`. Round 2 replaces fix-diff, so the fix-diff line is `n/a`.
- **Record severity: `blocking <k>` (#2680).** A numeric outcome carries `blocking <k>` as
  a `;`-separated item in its parenthetical, e.g.
  `- gate: security-review — 3 findings (model: sonnet; blocking 1)`. `<k>` counts the
  findings **among those counted in `<N>`** that the gate itself put in its blocking tier,
  so `<k>` never exceeds `<N>` (for a design-stage gate, a 🔴 question that did not change
  the design is in neither). Each registered gate's file names its tier and tells you to
  report the count: 🔴 for `perf-check`, `rbac-check`, `security-review`, `broadcast-check`,
  `migration-check`, `architect`, `ux-design` and `voc` (its 🔴 blockers); 🔴 audit findings
  plus 🔴 Blocking questions for `ux-review`; BLOCKER for `completeness-check` (each round
  and `/fix-diff`); ❌ for `regression-check`; a required doc change still missing for
  `api-docs`; a classification that conflicts with the plan for `enterprise-check`; 🔴 Do
  not add for `dependency`; and `test-scaffold` has none (`blocking 0`). `dependency` and
  `test-scaffold` are helpers that get no line by default. `changelog` and `docs-writer` are
  deliverable helpers with no tier: when a line is written for one, it carries no
  `blocking` field. It is required on other new lines with a numeric outcome.
  `blocking 0` is a real value: record it, never omit it because nothing
  was blocking. `<k>` is an integer no greater than `<N>`; `scripts/kaizen_gate_ledger.py`
  flags `blocking x` and `blocking` above the findings count and keeps them out of the
  rate. `n/a`, `skipped` and `budget-stopped` lines carry no field. Ledgers written before
  this rule carry none and still parse; the kaizen report states how many runs carried it.
- **Design-stage gates belong on the ledger too.** `architect`, `ux-design`, and
  `voc` already run before any code exists. Their `<N>` is the count of findings
  that **changed the design** — a gap closed before coding, a risk mitigated or
  consciously accepted — never the number of rows in the skill's output template.
- **Some mandated steps are deliberately absent from the gate list.** `changelog`
  produces a **deliverable** (a fragment file); `0 findings` is meaningless for a
  step whose only outcome is that the artifact exists — but it still gets a line
  once run, since a reviewer needs to know it happened. Absence of a name from
  this list means "not a findings gate", not "forgotten".
- **`0 findings` is a real and expected outcome — record it.** The temptation is
  to omit a gate that found nothing because the line looks like noise. That
  omission is precisely what destroys the metric: zeros are the signal that a
  gate has stopped earning its slot. Never drop a zero.
- **A finding is something that changed the branch or was consciously accepted**
  — a bug fixed, a permission tightened, a query batched, a risk documented.
  Restating what the diff already does is not a finding; count it as 0.
- **`n/a` and `skipped` are different.** `n/a` means the fast-path table or the
  gate's own scope excludes this diff (no `models.py` changed →
  `migration-check — n/a`). `skipped` means the gate applied and was
  deliberately not run — only ever at the user's request, with their reason
  quoted. Do not use `skipped` to mean `n/a`.
- **Never inflate a count.** This section exists to let gates be *removed* when
  they stop paying for themselves. Padding it defeats its only purpose and
  quietly re-imposes the ceremony the fast-path table in `CLAUDE.md` was written
  to strip out.
- Omit the whole section only for MRs where no gate applied at all (a pure
  chore or CI config branch).

### The cost lines (#2128)

The cost ledger records what the branch cost, so `/kaizen` can ask "findings per dollar"
by gate and change class. [`docs/maintainers/cost-ledger-reporting.md`](../../../docs/maintainers/cost-ledger-reporting.md)
is the contract; this is what the description carries.

- **Ask the setting first:** `python3 scripts/cost-ledger enabled`. Exit 0: write the cost
  lines below when you hold them. Exit 1 (off): write the one line `cost-ledger: off` at the
  end of `## Gates`, no cost line, and do not run `scripts/post-mr-cost.py`. Exit 2 (unreadable):
  the same, plus the `## Notes` line "cost ledger setting unreadable; nothing recorded". The
  marker never names the layer that turned it off.
- **The lines are not in the template** (a template slot only invites an estimate). `/wave` is
  the one writer with real figures: its go-ahead message carries them
  (`.claude/skills/wave/SKILL.md` Step 5.4), which gets them from `python3 scripts/post-mr-cost.py
  --measure` (it posts nothing and advances nothing), and they go last in `## Gates`, unchanged:
  ```
  subagent-tokens: <N>
  orchestrator-tokens: <N>
  est-cost-usd: <N.NN> (prices YYYY-MM-DD)
  ```
  (A model with no price row is left out and the line reads `<N.NN>+ (prices YYYY-MM-DD, excludes <model>)`; an orchestrator transcript that could not be read gives `<N.NN>+ (prices YYYY-MM-DD)`, the subagents alone (#2810); paste either partial form unchanged too.)
  A plain `/mr` with no such figures writes none of them; that is not a gap.
- `subagent-tokens:` and `orchestrator-tokens:` are **measured**, digits only (never `~5k` or
  `1,234`), the lines `post-mr-cost.py --measure` prints. They are the same unit but different
  scopes: never add them up as the MR's cost. Never run the three measuring scripts by hand for
  this. The window is what the session has not yet claimed in an earlier cost record, so on a
  multi-issue wave a snapshot line can still cover a stretch another MR's snapshot covers; the
  `## Cost of this MR` comments are the non-overlapping record.
  `est-cost-usd:` is the **one estimate**, a list-price equivalent from
  `.claude/model-prices.json`, not what a subscription charged. `turns: <N>` and
  `cost: usd <N>` are allowed only for a literally reported, measured figure.
- **`budget-exceeded: <N> (<role> <k>, ...)`** counts the agents on the branch that reached their
  `/wave` per-agent budget (`.claude/skills/wave/SKILL.md` § Per-agent budget), by role:
  `implementer`, `gate`, `completeness-check`. The per-role counts must sum to `<N>`, and the
  parenthetical is omitted at `0` (`budget-exceeded: 0`). `/wave` writes it, last in `## Gates`,
  whenever it ran, **even with `cost-ledger: off`**: it counts agents, not cost. A plain `/mr`
  with no `/wave` behind it writes none. A gate or pass that stopped at its budget has a partial
  count, so its `gate:` line carries a `budget-stopped` field instead of a plain count, for
  example `- gate: regression-check — 1 findings (sonnet; budget-stopped)`; never record
  a stopped gate's `0 findings` as clean.
- **`rescue:`** is written by `/wave` only, in `## Gates`: `rescue: none` when no Fable-rescue
  trigger fired for the MR's issue(s), else up to two lines per issue (trigger 1, then trigger 2 after a failed
  Opus-again run): `rescue: #N — trigger <1|2>; choice <fable|opus-again|dropped|escalation-pending>;
  outcome <resolved|failed|n/a>` (`.claude/skills/wave/SKILL.md` § Rescue escalation), never both forms.
  `/kaizen` counts them by choice, zeros included. `/wave` sends it with the go-ahead, with the cost lines;
  it is not a cost line, so `cost-ledger: off` does not omit it. A plain `/mr` with no `/wave` behind it writes none;
  a missing line is silent, not zero.
- **Omit a line when its script exited non-zero** and say why in `## Notes`. A partial figure
  would read as a whole one (except the documented `N+` form above).
- **Check the draft** before `glab mr create`: `python3 scripts/cost_ledger_lines.py --file
  <body.md>` exits 1 on a malformed, doubled or contradictory cost line (it never requires one).
  The body file must be under the checkout, the temp dir or the git dir.
- **The comment posts automatically.** A PostToolUse hook (`.claude/hooks/post-mr-cost.sh`) posts it after `glab mr create` unless `scripts/cost-ledger enabled` is not 0, the description carries `cost-ledger: off`, or a cost comment already exists, so do not post a second one by hand or write the window marker. Run `git push` and `glab mr create` as **separate** Bash calls and never pipe `glab mr create` through `tail`; if the create was backgrounded, the hook prints a `--retry` command to run once it finishes. A record the hook missed is posted by the next session's detached sweep (`scripts/cost-ledger sweep` by hand; `docs/maintainers/cost-ledger.md#reconciler`). Details: `docs/maintainers/cost-ledger.md#auto-post`.
- The human-readable cost table is an MR comment, `## Cost of this MR (#<N>)`, that
  `scripts/post-mr-cost.py` posts (through `scripts/cost-table.py`): the `PostToolUse` hook for
  record 1 when the MR opens, `--round` for later records. The description carries no `## Cost`
  section.

---

## Step 3 — Create the MR

```bash
glab mr create \
  --title "<title>" \
  --target-branch main \
  --description "$(cat <<'EOF'
<body>

🤖 Generated with [Claude Code](https://claude.com/claude-code)
EOF
)"
```

**Always use a heredoc for the body** — never inline `\n` literals. This is
required for correct multiline rendering.

Do not pass `--web` (opens browser unnecessarily). Do not pass `--squash` or
`--remove-source-branch` unless the user explicitly asked.

---

## Step 4 — Confirm and report

After creation, parse the MR number (the `!NNN`) from the `glab mr create` output
URL and output:
```
MR created: <URL>

CI runs automatically on push. To watch the pipeline and auto-fix failures to green:
  /fix-mr !<NNN>
```

**The cost comment.** Do not post or check it by hand: the `PostToolUse` hook posts record 1 when `glab mr create` runs. If it did not (`mr-cost-hook.log` in the git common dir says why), run `python3 scripts/post-mr-cost.py --retry --mr <NNN>` and report its output.

Always emit the `/fix-mr !<NNN>` follow-up line — it is a one-keystroke handoff to
the pipeline-watch loop. Do **not** invoke `/fix-mr` yourself; both skills are
user-invoked by design (`disable-model-invocation`).

If the branch lives in a worktree under `../visiban-wt/`, also note:
```
After this merges, reap the worktree:
  scripts/wt prune
```
Nothing reaps a worktree automatically after a GitLab merge — `wt prune` must be
run by hand (or as part of the next `/mr`/`/wave` run) once the merge lands.

---

## Rules

- **Never force-push** to prepare for an MR — if the branch is behind main, tell
  the user and let them decide whether to rebase.
- **Before any force-push to a remote branch**, check whether an open MR exists
  against that branch (`glab mr list --source-branch <branch>`). If one exists
  and belongs to different work, stop and tell the user — force-pushing will
  silently replace the MR's diff with unrelated commits.
- **Never open an MR to a branch other than main** without explicit user
  instruction.
- **Never create duplicate MRs** — check first.
- **Heredoc syntax is mandatory** for multi-line MR bodies — never use inline
  `\n`.
- **Create a changelog fragment** if none is present and the branch is not
  exempt — do not open the MR without it.
- If `glab` is not authenticated, tell the user to run `glab auth login` and
  stop.
