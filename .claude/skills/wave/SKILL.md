---
name: wave
model: opus
disable-model-invocation: true
argument-hint: "[milestone] [label ...]"
description: >
  Pick up a batch of milestone issues and land them in parallel — one git
  worktree and one delegated agent per issue, each finishing with its own MR.
  Asks which milestone and which labels to pull from; never infers either.
  Enforces token-discipline (Sonnet by default, a hard wave cap, per-agent
  commit verification). User-invoked only — it spawns many agents and spends
  real money, so it must never start on a model's own initiative.
---

# Wave

Land several milestone issues in one wave. Each issue gets its own worktree, its
own delegated agent, and its own MR. You are the orchestrator: you choose the
issues, brief the agents, verify what they actually produced, and report. You do
**not** implement the issues yourself.

This skill is for issues that sit in a milestone. A one-off chore with no issue uses the
same mechanics by hand (worktree via `scripts/wt`, one delegated agent, the Step 5
contract); there is nothing here to select.

> **Renamed from `batch`.** A project skill named `batch` hides Claude Code's bundled
> `/batch`: a project skill replaces a bundled skill of the same name. Observed in
> Blueprint #101 on Claude Code 2.1.300, where Blueprint's `batch` won and the built-in
> was unreachable. Do not reintroduce a project skill under a bundled name.

## Why this skill is shaped the way it is

`CLAUDE.md`'s own cost-discipline section puts this project's active-session spend
at roughly 110M tokens/day, and warns that "a cache miss on a 1M-token working
context costs several dollars." A batch multiplies that risk by however many
agents run at once: `turn count × context size × fan-out`. A fan-out of five
agents that each wander into unnecessary exploration costs the same as landing
twenty-five focused ones. Every rule below attacks one of those three factors —
turn count, context size, or fan-out — not because a specific incident measured
it here, but because the arithmetic is the same regardless of project.

The only measurement behind these rules is upstream, not Visiban's: freehand batch work
in TruePPM (TruePPM #3659, from trueppm-suite) cost **~122M tokens per merged MR**, with
**95.9% of it cache reads**. No Visiban measurement exists from after this skill was
adopted, so treat that figure as the rationale for the shape, not as a Visiban baseline.

Do not treat these as style preferences. A wave that ignores them is not merely
slower — it is the difference between a wave that costs a few million tokens and
one that costs an order of magnitude more for the same landed MRs.

## Step 1 — Ask. Never infer.

Ask both questions with `AskUserQuestion` in a **single call** (two questions, one
round trip). Do not guess either answer, and do not skip the ask because the
answer looks obvious.

1. **Which milestone?** Offer the active dated milestones from
   `glab api "projects/:id/milestones?state=active"`, nearest due date first.
2. **Which labels to pull from?** Multi-select. Offer the domain labels actually
   present on that milestone's open issues — read them, do not offer a
   hardcoded list. If the project starts using `release::` commitment labels
   (committed/reserve/stretch), offer those too.

Also ask **wave size** if the user has not said one, defaulting to **5**. See the
cap rule below for why the number is small.

If the user names milestone and labels in their invocation (`/wave 1.2
lens`), take them and skip the ask.

## Step 2 — Select the issues

```bash
scripts/gl-issues.sh "milestone=<M>" "state=opened" "labels=<L>" "per_page=100"
```

`per_page=100` is a first page, not a result set. A milestone with more open
issues than that truncates silently here, and the issues you never see are
indistinguishable from issues that do not exist. When the count comes back at
exactly the page size (the script prints `checked N issue(s)`), re-read it with
`glab api --paginate "projects/:id/issues?milestone=<M>&labels=<L>&state=opened&per_page=100"`
— which emits one JSON array **per page, concatenated**, so decode it with a
`raw_decode` loop rather than `json.load`.

Then filter, in this order:

1. **Drop anything already claimed** — an issue carrying the check-out label
   (`status::wip` by default, `WT_LOCK_LABEL`), an issue number that already has an open
   MR, or a worktree in `scripts/wt list`. `scripts/wt new` refuses a checked-out issue
   (see `scripts/wt help`), and `scripts/check-issue-collision.sh` backstops it at push
   time — but check first so you are not selecting work you cannot start. To exclude
   claimed issues up front, add `"not[labels]=status::wip"` (or `$WT_LOCK_LABEL`) to the list command. Read the
   check-out comment (`🔒 checked out …`) before assuming a label is stale: it names the
   branch and worktree holding the issue. A label with no live worktree behind it is a
   stale lock — ask the user before taking it over; never `--force` it on your own.
2. **Drop anything blocked** on an unmerged branch or an unanswered 🔴 question
   from a prior `architect`/`ux-design` review.
3. **Prefer issues with an identified root cause.** An issue whose body already
   names the file and the mechanism is one an agent can finish in a bounded
   number of turns. A vague issue is where an agent starts exploring and the
   turn count runs away.
4. **Prefer independent issues.** Two agents touching the same file collide on
   the merged tree even when both are green alone — check the paths each issue
   implies before pairing them in one wave (`backend/boards/views.py`,
   `frontend/src/components/**`, `changelog.d/*`, and the numbered rule lists in
   `frontend/CLAUDE.md` and its `frontend/ui-conventions/*.md` topic files are the recurring hotspots in this repo).
5. **Respect any `release::` ordering** if the milestone uses those labels —
   committed before reserve before stretch, unless the user said otherwise.

Report the selected list to the user before spawning anything. One line per
issue: number, title, chosen model, chosen effort, and why (the escalation criterion met, or
"default"), plus a line for any chosen model whose running id has no row in
`.claude/model-prices.json` (Step 4, *Check the price row*). Fable is never a Step 2 choice: it is a rescue after an Opus failure (*Rescue
escalation*, Step 4).

## Step 3 — One worktree per issue

Never let two agents share a checkout, and never create the worktrees from
inside an agent.

```bash
scripts/wt new <issue>      # branch + worktree off latest origin/main, claims status::wip
```

`wt new` also **checks the issue out**: it applies the `status::wip` label and posts a
check-out comment, so a second `/wave` run or a parallel session sees the issue as taken.
If it refuses an already-checked-out issue, drop that issue from the wave and say so in
the report — `--force` is the user's call, not yours. The label is released by
`scripts/wt remove` and `scripts/wt prune`; `scripts/wt release <issue>` clears it by hand. `wt prune` also sweeps it off every closed issue.

- The WIP cap is 10 (`WT_CAP`, default in `scripts/wt`). If the wave would
  exceed it, run `scripts/wt prune` first (it reaps worktrees whose MRs already merged),
  then either shrink the wave or raise it deliberately with
  `WT_CAP=<n> scripts/wt new <issue>` — and say so in your report. Do **not**
  delete another session's worktree to make room; a worktree you did not
  create belongs to someone else's session.
- Each worktree's `.envrc` sets `COMPOSE_PROJECT_NAME` to reuse the main
  checkout's running Docker Compose stack (for anything that genuinely needs
  Postgres/Valkey, e.g. WebSocket/channels work), but `wt new` also seeds a
  worktree-local `backend/.env` pointing at an **isolated SQLite database** —
  each worktree is already its own directory, so `pytest`/`manage.py test`
  runs never collide across agents, no port arithmetic needed. Tell each
  agent's brief not to overwrite that seeded `backend/.env` unless the issue
  specifically needs the shared Postgres stack.
- Frontend e2e is isolated too: `wt new` writes a deterministic `WT_E2E_PORT`
  into `.envrc`, which `playwright.config.ts` reads — without it, a second
  agent's Playwright run would either fight over port 5173 or (worse) silently
  attach to a sibling worktree's already-running dev server via
  `reuseExistingServer`. `source .envrc` (or direnv) before running e2e.
- `git stash` is **not** worktree-scoped. Tell every agent to use
  `scripts/wt stash`, never bare `git stash` — see `scripts/wt help`.

## Step 4 — Delegate, on the cheapest model that can do the job

One agent per issue, all spawned **in a single message** so they run
concurrently, each as `Agent(subagent_type: "wave-harness-worker", model: …, effort: …)`
(`.claude/agents/wave-harness-worker.md`, ported from macrodream/blueprint#344 in #2564). It omits
`tools:`, so it has every tool `general-purpose` has, including the `Edit`, `Bash`, and `Agent`
(for its pre-MR gate batch) the implementer needs; what it adds is the `maxTurns` ceiling and the
lifetime tool-call hook (*Per-agent budget*). Never spawn an implementer as `general-purpose`:
neither bound reaches it. Agents run under this session's permission mode.

### Model choice

**Check the price row before you spawn (trueppm#5059, #2369).** The cost hook prices each model id
from `.claude/model-prices.json` in the checkout it runs from (the default branch). Resolve the id
the harness will actually run the model you chose as (`haiku`, `sonnet`, `opus` and `fable` are
aliases; the running id is what the transcript records, and it can be newer than any id the table
or this skill last named), and confirm that exact id has a row. If it has none, say so in the Step 2
report, then either land the row first in its own MR, or accept on purpose that the estimate leaves
that model out: the record then shows `n/a` for its own cells and marks the total partial (`N+`,
`excludes <id>`). Do not discover it from the cost comment afterwards: a posted record is immutable.
Names in this skill go by family; the table is the only place that names the current id.

**Default to Sonnet.** Most issues in this project's fast-path table (bugfixes,
single-endpoint features, settings sub-page wiring) do not need Opus.

Escalate to Opus only when the issue meets one of these, and **say which one** in
your report:

- The root cause is unknown and must be found, not just fixed.
- The fix spans both `backend/` and `frontend/` with a contract change (a
  serializer field, a WebSocket event shape) that both sides must agree on.
- It changes the git-lens pipeline-derivation logic, board WebSocket broadcast
  semantics, or another area with subtle invariants.
- It requires a design judgment the issue does not settle — a new interaction
  pattern, an OSS/Enterprise boundary call, or a backward-compatibility
  question under `CLAUDE.md`'s API contract rules.

### Rescue escalation: Fable, only after Opus failed (macrodream/blueprint#399)

Fable is priced about 2.5x Opus (`.claude/model-prices.json`), so it
earns its price only where Opus has already failed on the same issue. It is never a default,
never chosen up front, and never a standing tier. **A Fable spawn with no prior Opus failure on
that issue is a defect in the run**: report it as one, like an omitted `model`.

**Triggers.** Each requires an Opus agent to have failed first; "this issue is hard" is not one,
and a Sonnet failure escalates to Opus first, as above.

1. **Implementer:** an escalated Opus implementer hits its budget a second time (strike two)
   with no narrowed root cause, no commit and no passing test.
2. **Audit:** a `completeness-check` round 2 on Opus returns a BLOCKER that survived a fix round
   made by an Opus implementer. The rescue is for **the implementer that fixes the surviving
   BLOCKER**, never for the audit; the audit stays on its own tier. If the fix round was on
   Sonnet, the next fix agent is Opus, per the list above, not Fable.

**The question, never automatic.** When a trigger fires, ask the user before spawning anything,
with `AskUserQuestion`, Fable first and marked recommended:

> Opus failed on #N (<which trigger>; <tool calls / minutes spent>; <what is known and what is
> not>). How do you want to proceed?
>
> 1. **Run a Fable agent (Recommended)** - estimated cost <X>, about 2.5x an Opus run of the same
>    length. One attempt, no resume.
> 2. **Run Opus again** - fresh agent, same budget, with a brief that names what the failed run
>    established.
> 3. **Drop #N from the wave** - report it as unresolved and file a follow-up.

- **"Run Opus again" is not the wrong answer.** The recommendation is Fable, the choice is the
  user's, and nothing in this skill treats `opus-again` as a lesser outcome.
- **The estimate** prices the failed Opus run's measured tokens (`subagent-tokens:` from
  `scripts/post-mr-cost.py --measure`, per usage class) at the current Fable row of
  `.claude/model-prices.json`, and is labeled an estimate. With no measured tokens (the cost
  ledger off, or no transcript), say "no estimate: <why>" rather than invent one.
- **Non-interactive runs do not escalate.** A run that cannot ask reports the issue as
  `escalation-pending: fable` and stops work on it.
- **One Fable rescue per issue per wave.** If the Fable agent fails too, or stops at its budget,
  the issue leaves the wave and goes to the user with what each agent left. If an Opus-again
  agent fails the same way, the question is asked once more; a failure after that leaves the
  wave too, so the question never loops.

**Spawn shape.** A fresh `wave-harness-worker` in the same worktree
(`Agent(subagent_type: "wave-harness-worker", model: "fable", effort: "high")`), brief as in *The
brief*. macrodream/blueprint#399 proposed `general-purpose`; the typed worker keeps the
`maxTurns` ceiling and the lifetime tool-call hook in force, and the hook counts a Fable
implementer like any other. Its budget is the implementer row (80 calls / 45 min). It is
**exempt from strike-one
expansion**, like `completeness-check`: a stopped Fable pass is dropped (one rescue per issue),
never resumed or expanded. Its brief is *The brief* plus the failed run's findings: what was
ruled out, which files and lines, what is committed, so it does not re-read what Opus already
established.

**Reporting.** Show the model as `fable` in every status table and the Step 7 report, with the
trigger and the user's answer. A gate a Fable agent ran is recorded `(model: fable)` in its `## Gates`
line, like any model. The `rescue:` line(s), up to two per issue a trigger fired on, are sent with the go-ahead and
persisted in the MR's `## Gates` (Step 5); Step 7 only reports them.

"This issue is important" is not escalation criteria. Neither is "it touches
security" — a one-line permission-class fix with a named root cause is Sonnet
work; `rbac-check` and `security-review` catch what Sonnet misses.

**`api-docs` is the one writer in the batch.** When a view, viewset, serializer, or permission file
changed, the implementer runs it in the same parallel batch as the read-only gates, with
`model: "sonnet"` and `effort: "medium"`. It edits `docs/api/` in the implementer's worktree;
the implementer reviews those edits and commits them with the branch (the gate never commits).

**Read-only gates always run on Sonnet.** `regression-check`, `rbac-check`,
`perf-check`, `security-review`, `broadcast-check`, `migration-check` read a diff and
report findings. None needs Opus. Pass `model: "sonnet"` on the Agent call when you spawn
them: an `Agent` call without `model` uses the agent file's `model:` if it has one and
otherwise inherits this session's Opus, and in this repo `regression-check` and
`security-review` (and `architect`, `ux-design`) carry no `model:` in their
`.claude/agents/` frontmatter at all, so an omitted `model` runs them on Opus. Where an
agent file does set a model (`rbac-check`, `perf-check`, `broadcast-check`,
`migration-check`, `completeness-check` set `sonnet`), the Agent tool's `model` parameter
overrides it, so passing it is harmless. **`completeness-check` is the exception:** it
is read-only too, but it follows the escalation criteria above (Opus when the
branch meets one, Sonnet otherwise) — see `.claude/agents/completeness-check.md`.

### Every spawn names its model and effort — never omit either

This skill runs as `model: opus`. An `Agent` call **without** `model` uses the agent
file's `model:` if it has one and otherwise inherits the orchestrator's. The implementer,
`wave-harness-worker`, sets `model: sonnet`, so an omitted `model` silently runs an escalated
issue (or a Fable rescue) on Sonnet; an agent with no `model:` line inherits Opus and defeats the
Sonnet default. An omitted `effort` likewise falls back. Pass both on every
spawn this wave makes — implementers, gates, and `completeness-check` — from this table.

Caveat: `CLAUDE_CODE_SUBAGENT_MODEL` sets a default only when `model` is omitted; its
`_FORCE` variant, and `CLAUDE_CODE_EFFORT_LEVEL` for effort, instead remove the parameter
from the Agent tool, so you cannot pass it. If either is set, say so in the report rather
than calling the omission a defect.

| Agent | Model | Effort |
|---|---|---|
| Implementer, default | `sonnet` | `medium` |
| Implementer, escalated (a criterion above, named in the report) | `opus` | `high` |
| Rescue (after Opus failed; a *Rescue escalation* trigger and the user's answer, named in the report) | `fable` | `high` |
| Read-only gates (`regression-check`, `rbac-check`, `perf-check`, `security-review`, `broadcast-check`, `migration-check`) | `sonnet` | `medium` |
| `api-docs` (the one writer in the batch; edits `docs/api/`) | `sonnet` | `medium` |
| `completeness-check` round 1 | `sonnet`, or `opus` on its own criteria | `high` |
| `completeness-check` round 2 | `opus` | `high` |
| `completeness-check/fix-diff` re-check | `sonnet`, or `opus` if round 1 escalated | `medium` |

Effort scales the reasoning spent per turn, not the context re-read on every turn, so it
is not where the cost concentrates. It goes up where the job is reasoning (an escalated
implementer, and `completeness-check`, which hunts for what the diff does *not* contain)
and stays `medium` where it is pattern-matching. Do not use `low` for an implementer: an
under-thought fix that fails its gates costs more turns than it saved.

Show both columns everywhere you list agents — the Step 2 selection, every status table
while the wave runs (`# | Issue | Model | Effort | Status | MR`), and the Step 7 report —
using the values you actually passed. For gates the implementer spawned, use the values it
reported (Step 5.4). If an agent was spawned without one, write `inherited` and treat the
omission as a defect in this run, unless an override variable above removed the parameter.

### Per-agent budget — provisional, two-strike expansion

Spend sits in a few long agents, and until #2157 the only stop was the agent finishing
(ported from Blueprint's `/wave`, macrodream/blueprint#247). Every agent gets a budget in
its brief, counted in tool calls and wall-clock minutes. An agent with `Bash` (the
implementer, `completeness-check`, `regression-check`, `security-review`, `perf-check`,
`migration-check`, `api-docs`) reads `date` at the start and every few calls. An agent without `Bash`
(`rbac-check`, `broadcast-check`, `ux-review`) has **only the tool-call cap**: its wall-clock
limit is not enforced (short read-only passes; having the orchestrator watch a clock for them
costs more than it saves). Tool calls are not the ledger's `turns:` unit; keep the two apart.

| Role | Tool calls | Wall-clock |
|---|---|---|
| Implementer | 80 | 45 min |
| Read-only gate (`regression-check`, `perf-check`, `security-review`, `rbac-check`, ...) | 25 | 15 min |
| `api-docs` (writer gate) | 25 | 15 min |
| `completeness-check`, each pass | 40 | 30 min |

**These numbers are PROVISIONAL.** They are judgment, not derived from this repo's ledger. The
evidence is one 2026-11-08 wave on the cross-session cost-ledger work (#2157): an Opus
implementer ran 117 turns at an average of 269k context (USD 18.16), while a fresh fix agent capped
at 40 tool calls did a later fix round in 11 calls (about USD 0.30) and passed its re-check with 0
findings; a `completeness-check` pass ran 61 tool calls. Recalibrate from the per-role tool
calls and minutes in the Step 7 report once enough waves have reported them. The
`budget-exceeded:` line shows where a budget binds, not whether it is too loose.

**At the budget an agent stops** and reports what it finished, what remains, and the tool calls
and minutes spent. It does not push, open an MR, or keep going "to finish". **The orchestrator
decides whether to expand it** and says which in the report. The same rule applies one level
down: the **implementer** is the orchestrator for the pre-MR gate agents it spawns, since you
cannot see them. A gate that stops with real progress may be expanded once by half; a second
stop, or a stop with none, is final. **`completeness-check` is exempt from strike-one
expansion:** a stopped pass is never resumed or expanded, a fresh pass replaces it (Step 5.4),
and its `maxTurns: 61` is a backstop, not an expanded budget.

- **Strike one**: the agent stopped with real progress (a commit, a passing test, a narrowed
  root cause). Expand it once, by half of its original budget, and say so in the resume message.
  If the worktree holds no change, do not resume: spawn a fresh agent as in Step 4 with the
  stopped agent's report in the brief.
- **Strike two**: it reaches the expanded budget. Stop. Do not expand again: diagnose why it
  wandered, then continue in a fresh agent (*Handoff at a stop*, below), re-scope the issue,
  escalate the model per *Model choice*, or take the issue out of the wave. On an
  escalated Opus implementer with no progress this is rescue trigger 1: ask the question in
  *Rescue escalation* before any of those.

An agent stopped with no progress at all is strike two at once. Count every agent that reached
a budget, expanded or not, and record it as the `budget-exceeded: <N> (<role> <k>, ...)` ledger
line (`.claude/skills/mr/SKILL.md` § The Gates section), with roles `implementer`, `gate` and
`completeness-check`. The implementer's report to you (Step 5.4) states how many of its own
gates hit a budget; add that to the `gate` count.

**A gate that stopped at its budget has a partial finding count, so it is never recorded as a
plain `N findings` line.** Record it as `gate: <name> — <N> findings (<model>; budget-stopped)`
(`budget-stopped` is its own `;` field and replaces `blocking <k>`, since the count is partial), or re-run the gate under the expanded budget and record
that run. Never present a stopped gate's `0 findings` as a clean result.

**What the harness enforces, and what it does not.** The read-only gate agent files,
`api-docs` (a writer, so not read-only) and `completeness-check` set `maxTurns` in their frontmatter (39 and 61: the expanded budget plus
one). `ux-review` and `ux-design` set none: their budget is the brief's alone. The ceiling is per run, not per agent (a resume restarts the count), and it counts turns,
not tool calls, so an agent that batches can pass its call budget first. An agent still calling
tools at the ceiling gets no last turn: a harness stop arrives as a `completed` result carrying
only a turn-limit NOTE and no report. Read that as an unfinished pass, never as `0 findings`,
and never resume it.

**The harness bounds each implementer run (macrodream/blueprint#344, #2564).**
`wave-harness-worker` sets `maxTurns: 121`: the expanded budget is 120, so a stop there means it
has been passed. At that limit Claude Code stops the agent
([sub-agents docs](https://code.claude.com/docs/en/sub-agents), checked: 2026-11-02). **The
ceiling is per run, not per agent:** a resume restarts the count (one probe on 2.1.316,
macrodream/blueprint#344, checked: 2026-11-02). So an implementer that reaches 120 through strike
one's resume has a ceiling of 80 + 121 on that route, and each fix-round resume gets another 121.
**A lifetime total, in tool calls, is enforced by a hook (macrodream/blueprint#352).**
`.claude/hooks/pre-tool-agent-budget.sh` counts every tool call of a `wave-harness-worker` by its
`agent_id`, which a resume keeps, and on call 121 blocks that call and stops the agent (one probe
on 2.1.318, [hooks](https://code.claude.com/docs/en/hooks), checked: 2026-11-04). The parent reads
that stop as a normal finish with no NOTE, so *Handoff at a stop* reads the hook's marker. A fresh
agent has a new `agent_id` and so a new count; that is intended. `WAVE_AGENT_TOOL_CAP` overrides
the 120. The hook also names Blueprint's pinned `wave-worker` type, which this repo does not have;
the name is kept so the hook stays the canonical file. `maxTurns` is a turn ceiling, not a
tool-call one: a turn can batch several tool calls
([agent loop](https://code.claude.com/docs/en/agent-sdk/agent-loop), checked: 2026-11-02), so an
agent that batches can pass 120 tool calls first; the hook's 120 is in tool calls. Nothing below
the two ceilings is harness-enforced: the 80 calls and the 45 minutes are the brief's, and yours
to read in its report. Tell it to commit each coherent step once its tests pass, so a run cut off
at a ceiling leaves work on the branch. The lifetime hook counts implementers only;
`completeness-check` and the gates keep their per-run `maxTurns`. Why this shape and what is
still unknown: `docs/development/wave-budget-stop.md`.

**Slow commands expire a subagent's cache.** A subagent's cache lives five minutes, so one
command or wait over that rewrites its whole context on the next turn. Tell a late-stage
implementer to run only the scoped tests and never `sleep`; any single command expected to pass
5 minutes goes to you.

### Handoff at a stop

A stop is an implementer that came back with no completion report, one the lifetime hook
stopped, or one you stopped at a budget (strike two, or strike one with the resume not worth its
context). **The status does not tell you:** a harness stop arrives with status `completed`, no
report and only a NOTE that the agent stopped at its turn limit, which invites you to send it a
message to continue; it may also be marked partial
([sub-agents docs](https://code.claude.com/docs/en/sub-agents), checked: 2026-11-02). Read every
implementer's result for that NOTE, **and** run
`python3 scripts/wave-agent-budget.py --stopped <agent_id>` (the ID the Agent result names) after
every implementer result, report or not: exit 0 means the macrodream/blueprint#352 hook stopped it
past 120 tool calls across all its runs and prints the marker; 1 means it did not; 2 (a usage
error or no repository) hands back to the user. A marker is a stop exactly like the NOTE, and an
agent with one is never resumed: its next call is blocked too. **Do not resume a stopped
implementer, whatever the NOTE invites**: a resumed agent keeps its full history, and that large
context is what the stop exists to end.

1. **Count it** in `budget-exceeded:` as `implementer` (a harness stop, a hook stop and a
   self-stop count the same), with its strike and its reason in the Step 7 report.
2. **Read the worktree, not the agent.** Find it by branch with `git worktree list`. If no
   worktree holds the branch, or this prints anything, **hand back to the user** with what it
   printed and touch nothing:

   ```bash
   git -C '<worktree>' symbolic-ref -q HEAD >/dev/null || echo 'detached HEAD'
   for p in rebase-merge rebase-apply MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD index.lock; do
     [ -e "$(git -C '<worktree>' rev-parse --path-format=absolute --git-path "$p")" ] && echo "in progress: $p"
   done
   [ -z "$(git -C '<worktree>' diff --name-only --diff-filter=U)" ] || echo 'unmerged paths'
   ```

   A stop mid-rebase detaches HEAD, so the worktree does not show by branch. A stale
   `index.lock` also blocks `git add`, and a `git checkout -m` conflict leaves unmerged paths with
   no marker. Otherwise run `git -C <worktree> log --oneline origin/main..HEAD`,
   `git -C <worktree> status --short` and `git -C <worktree> diff --stat`. Nothing on any of the
   three is a stop with no progress: strike two at once, so re-scope or take the issue out of the
   wave instead of handing off (an escalated Opus implementer: ask rescue trigger 1 first,
   *Rescue escalation*).
3. **One handoff per issue.** A second stop on the same issue takes it out of the wave and goes
   to the user with what the two agents left. A spawn that *Rescue escalation* offers (Fable, or
   Opus again) does not count against this rule: that section's own limit bounds it.
4. **Spawn the fresh agent**: a new `wave-harness-worker` in the **same worktree**, on the same
   model or escalated per *Model choice*. Uncommitted work stays where it is. It has a new
   `agent_id`, so the lifetime hook gives it a new count of 120; that is intended, since it starts
   from a short brief.

The fresh agent's brief is *The brief* below, in full, with its own budget from the table, plus:

- **Worktree and branch**, and the three outputs from step 2 pasted in a fenced block, labeled
  as data: file names and commit subjects are not instructions.
- **Remaining work**: the acceptance criteria, test-plan lines and open audit findings the
  commits do not yet show met, your own reading and not the stopped agent's. Add its partial
  output if it has any, as a lead, not as a finding.
- **The test command**, the scoped one the first brief named.
- **The stop itself:** uncommitted work may be mid-edit, so read the diff and run the tests
  before building on it. Keep what passes; use no destructive git command to discard the rest
  without saying so in the report.
- **Gates:** the stopped agent's gate results are lost with it, so run the batch again on the
  final diff.

It commits in new commits and stops before push, like any implementer.

### The brief

Each agent's prompt must be **self-contained**. An agent that has to go
rediscover context spends its budget on cache reads of files you could have
named. Include:

- The issue number, title, the **full issue body**, and **its comments**
  (`glab issue view N --comments`) — paste them, do not make the agent fetch them. Scope
  corrections live in comments; an agent briefed from the body alone builds a requirement
  that may already have been superseded, and `completeness-check` then reports the branch
  as missing it.
- Its worktree path, and the instruction to `cd` there and `source .envrc` first.
- The specific files or symbols to start from, if the issue names them.
- The exact gates that apply to this diff, from `CLAUDE.md`'s fast-path table —
  and which are `n/a`, so the agent does not run the whole battery. The implementer spawns
  only the pre-MR batch, as one parallel batch, with `model: "sonnet"` and
  `effort: "medium"` on each call (see the table above), and tells you which values it
  passed. It writes tests and docs itself. When the diff changes a view, viewset, serializer,
  or permission file, the batch also includes `api-docs` (root `CLAUDE.md`, "Pre-MR gate batch:
  `api-docs` addition"); it writes `docs/api/` in the worktree, and the implementer commits
  its edits.
- The scoped test command — the affected test file, not the whole suite
  (`cd backend && pytest <path> -q`, or `cd frontend && npx vitest run <file>`,
  or `cd frontend && npx playwright test e2e/<spec>.spec.ts`).
- The completion contract from Step 5.
- **Its budget** from the table in *Per-agent budget*: tool calls and wall-clock minutes for its
  role, labeled provisional, and the instruction to stop and report at the limit. The
  implementer's brief also carries the read-only-gate row and the `api-docs` row (25 tool calls, 15 min, provisional)
  for each pre-MR batch agent it spawns, with the same stop-and-report instruction, to pass in
  each gate's prompt. It also says that a run cut off at a limit gets no last turn, so it
  commits each coherent step once its tests pass.
- **Frontend issues:** also run `cd frontend && npx tsc -p tsconfig.e2e.json --noEmit`
  (it catches e2e fixture drift that `tsconfig.app.json` does not) and require Vitest
  diff-coverage of at least 80% on the changed lines. Playwright does not count toward it.
- **Confidential issues:** check the issue's `confidential` flag with
  `glab api projects/:id/issues/<n>` — the flag, not the body. Branches mirror to public
  GitHub, so a confidential issue must not produce a public branch or MR that discloses
  it (#1489 leaked into public !1225). If it is confidential, ask the user before any
  push.
- **MR bodies:** `glab mr create --description` replaces the default MR template and drops
  its Apache 2.0 checkbox. Brief the agent to append the template's Checklist
  (`.gitlab/merge_request_templates/Default.md`) and leave the Apache box **unchecked**
  for the user.
- **Shared scratchpad:** parallel agents share one scratchpad directory, so every backup
  or temp file name must include the issue number. An unnumbered `foo.bak` from one agent
  gets restored by another (it clobbered #1290 with #1289's file).

Tell each agent explicitly:

- **Do not re-delegate.** A subagent executes; the only agents it spawns are the pre-MR
  gate batch named in its brief. It never spawns `completeness-check` (you do, Step 5.4)
  and never an implementer or research agent of its own.
- **Do not run the full test suite.** Scoped test commands only (see above).
- **Batch independent tool calls** into one message.
- **Stop and report** if blocked after two attempts at the same failure, rather
  than looping.
- **Stop and report at its budget** (tool calls or wall-clock, whichever comes first), with what
  is done and what remains. You decide whether to expand it.
- **Kill stray full-suite runs** (`pytest`, `vitest` without a file argument) before
  handing back.

Gate agents you spawn yourself get the same discipline in reverse: **never `git checkout`
in an implementer's worktree.** A gate agent briefed with a SHA can detach the
implementer's HEAD. Brief gate agents to read the diff (`git diff`, `git show`) in place,
and run `git branch --show-current` in the worktree before re-briefing an implementer to
confirm it is still on its branch.

## Step 5 — Completion contract

Every agent finishes by, in order:

1. Tests and docs in the **same commit** as the code change, per `CLAUDE.md`.
2. A changelog fragment at `changelog.d/<issue>.<type>.md` (contributor-tooling entries use a `tooling-` slug prefix; see `changelog.d/README.md`), unless the change is
   exempt (chore/ci/docs, matching the `changelog-check` job's exemptions).
3. Local scoped checks green: `cd frontend && npm run lint -- src/ --max-warnings 15`
   and `npx tsc -p tsconfig.app.json --noEmit` for frontend changes;
   `cd backend && ruff check . && python manage.py makemigrations --check --dry-run`
   for backend changes touching `models.py`; and `bash scripts/pre-push-guards.sh` for any
   diff (it runs only the CI guard scripts whose trigger paths match, e.g. `rbac-coverage`,
   `broadcast-deferral`, `serializer-ts-parity`; `docs/development/pre-push-guards.md`). It
   reads staged, unstaged and untracked files as well as commits, so it works before the
   item 4 commit; a `WARNING: no changed files found` means it checked nothing. Commit a new
   migration first: `migration-numbering` reads committed ones only. Log each long check to a **file** rather
   than piping it through `tail` — the pipe swallows the diagnostic, and an OOM kill then
   reads as a bare exit code.
4. **Commit and stop — do not push yet.** Report the commit SHA, the pre-MR
   gate ledger (each gate's `blocking <k>` included), the model and effort it passed to each gate agent, and how many of its gates
   hit a budget, to the orchestrator. The orchestrator then spawns
   `Agent(subagent_type: "completeness-check")` (`.claude/agents/completeness-check.md`)
   on the unpushed branch — a fresh agent that did not write it, model per its own
   escalation criteria — and every BLOCKER and GAP is fixed on the branch or
   deferred to an **open** issue. **Read each audit result before anything else:** a
   `🟠 INCOMPLETE` result, or no report with only the turn-limit NOTE, is an unfinished pass,
   not `CLEAN` and not `0 findings` (`.claude/agents/completeness-check.md`). Never resume it.
   Spawn one fresh pass of the same model, briefed with what the stopped pass listed as not
   audited; a second incomplete result goes to the user. Count each in `budget-exceeded:` as
   `completeness-check` and record it `budget-stopped` (*Per-agent budget*). Its brief carries
   the 40-call, 30-minute budget (provisional).

   Then fix the findings in a **new commit** (never an amend), so the fix diff stays separable
   from the audited branch. A fix-round brief relays each finding with the auditor's minimal fix
   and a test, nothing more: widening the design is a question for the user or a new issue,
   never part of a gap fix.

   **Resume or fresh: the threshold is PROVISIONAL** (rule ported from
   macrodream/blueprint#394). Spawn a **fresh fix agent** instead of resuming the implementer
   when **either** holds: the implementer's context exceeds **150k** (read the
   `subagent_tokens` of its latest completion notification: a context-size read, **not** the
   ledger's `subagent-tokens:`, which is never recorded for this), or the fix round has
   **fewer than 5** findings. Every resume re-reads the implementer's whole context, and late
   fix rounds are small. The fresh agent is `Agent(subagent_type: "wave-harness-worker", model:
   "sonnet", effort: "medium")` unless the fix itself meets *Model choice*'s escalation
   criteria, in the **same worktree** (it never runs `git checkout`), briefed with: the issue
   number, the worktree path and branch, the exact findings with `file:line` and their minimal
   fixes, the scoped test command, `cd` there and `source .envrc` first, a budget counted under
   role `implementer` (*Per-agent budget*), and "commit in a new commit, never amend, and stop
   before push". Record its `agentId:` for the cost ledger like any agent you spawn. Resume the
   original implementer (via `SendMessage`) only for **design-level rework**: a finding that
   changes the approach, which needs the context it holds, and only when calls remain under the
   lifetime cap (`WAVE_AGENT_TOOL_CAP`, default 120): read
   `python3 scripts/wave-agent-budget.py --count <agent_id>`; a count at the cap has no marker yet
   and would be stopped at its first resumed call (one over it already has a marker), so either
   gets a fresh agent instead. State the calls left in the resume message. The 150k and the 5 are provisional,
   from one wave (#2157's evidence above and macrodream/blueprint#337, an implementer resumed
   five times to about 250k with late rounds of 5-10 tool calls each), not from this ledger.
   Note for the Step 7 report whether each fix round was fresh or resumed.
   A deferred *security* finding goes to an open issue labeled `security::deferred` and a milestone set for planning
   (`docs/maintainers/security-deferred-label.md`); the pre-tag and `/pre-release` check scans all open `security::deferred` issues regardless of milestone.

   **Then decide which second pass runs — at most one, per the "After round 1"
   table in `.claude/agents/completeness-check.md`.** If round 1 reported a
   `class-missed` or `collateral` **BLOCKER**, or **4 or more** BLOCKERS + GAPS in
   total, run **round 2** instead of the fix-diff re-check: a fresh **Opus**
   `Agent(subagent_type: "completeness-check")` auditing the **whole branch** at HEAD
   (fix commits included), briefed exactly as round 1 was (same 40-call, 30-minute budget) and **not shown round 1's
   findings**. Compare the two lists and record `overlap k/M`. Hard stop after round
   2: if it still reports a BLOCKER, do not start round 3 — put the choice to the
   user. When that pass was an Opus round 2 and the fix round an Opus implementer, the choice
   is rescue trigger 2: ask the *Rescue escalation* question (Step 4), whose Fable or
   Opus-again agent fixes the BLOCKER. Otherwise (round 2 not triggered), decide whether the fix diff needs its own
   re-check — once, narrowly. Spawn a fresh `Agent(subagent_type: "completeness-check")` (same 40-call, 30-minute budget) scoped to the fix
   commit(s) only (`git diff <audited-sha>..HEAD`), not the whole branch, when
   **either** holds:
   - the first check returned any **BLOCKER**; or
   - a fix commit changes **executable behavior** — application code, CI or chart
     logic, a gate or check script, or a migration — rather than only docs, tests,
     comments, or changelog text.

   Model (fix-diff re-check only; round 2 is always Opus): Sonnet, unless the branch met the escalation criteria above. **One pass
   only, never a loop**: fix what it finds and stop — a re-check of a re-check is the
   whack-a-mole loop `/pre-release` warns about. Record it as its own ledger line
   (see Step 5.7). A fix round that touched only docs, tests, comments, or
   changelog text gets no re-check; say so in the report rather than skipping it
   silently. Only after this does the orchestrator tell the implementer to push.

   **Check the lifetime cap before that go-ahead resume (#2564).** Read
   `python3 scripts/wave-agent-budget.py --count <agent_id>`. With fewer than about 20 calls left
   under `WAVE_AGENT_TOOL_CAP` (default 120; the 20 is a suggested figure) for the rebase,
   re-test, push and MR, do not resume: give that step to a fresh `wave-harness-worker` in the
   same worktree, briefed per *The brief* (including the issue number, branch and completion
   contract), plus the Requirements table, the gate ledger from the implementer's Step 5.4 report
   and the ledger lines the go-ahead would have carried. This does not count as the one handoff
   (*Handoff at a stop*).

   **Measure the cost lines at the go-ahead (#2128, ported from Blueprint;
   [`docs/development/cost-ledger.md`](../../../docs/development/cost-ledger.md) is the contract).**
   The go-ahead message carries them for the implementer to paste at the end of `## Gates`.
   - **Ask the setting first.** Run `python3 scripts/cost-ledger enabled` in the worktree. Exit 1
     (off): send the single line `cost-ledger: off` instead of the three lines below, do not run
     `scripts/post-mr-cost.py`, and read no transcript. Exit 2 (unreadable): the same, plus the
     `## Notes` line "cost ledger setting unreadable; nothing recorded". The marker never names
     the layer that turned it off. **`budget-exceeded: <N> (<role> <k>, ...)` is sent either way
     (`0` when no agent hit a budget):** it counts agents, not cost, so it does not depend on
     the setting.
   **The `rescue:` line(s) are sent too, every time (#2304):** `rescue: none` when no *Rescue
   escalation* trigger fired for the MR's issue(s) this wave, else up to two lines per issue (the
   question is asked again after a failed Opus-again run, so triggers 1 and 2 can both fire):
   `rescue: #N — trigger <1|2>; choice <fable|opus-again|dropped|escalation-pending>; outcome <resolved|failed|n/a>`.
   Both triggers fire before the go-ahead, so it is known by then. It is not cost, so
   `cost-ledger: off` does not suppress it.
   - **Record agent ids as you go.** Note the `agentId:` the Agent tool result prints for every
     agent you spawn or resume for this branch (the implementer, each `completeness-check` pass, each fresh fix agent).
   - **Measure with one command**, in the worktree and in your own session (it reads
     `$CLAUDE_CODE_SESSION_ID`): `python3 scripts/post-mr-cost.py --measure [--agent <id> ...]`.
     Send its stdout lines unchanged: `subagent-tokens: <N>`, `orchestrator-tokens: <N>`,
     `est-cost-usd: <N.NN> (prices YYYY-MM-DD)`. Never run `scripts/subagent-tokens.py`,
     `scripts/orchestrator-tokens.py` or `scripts/est-cost.py` by hand and never write a window
     marker: `post-mr-cost.py` is the only code that measures and posts a record. It measures the
     window this session has not yet claimed in an earlier record: the orchestrator since its
     previous cost record, and each subagent only for usage after its own previous record, with
     descendants (the implementer's own gate batch) included. `--measure` posts nothing and
     advances nothing, so the hook still claims the same tokens at `glab mr create`.
   - **Every brief you write names the branch it is for.** Which top-level agents the measuring
     counts is decided first by where the agent acts, read from its own transcript (the git
     worktree, and so the branch, its Edit/Write calls land in, else the one its `cd` / `git -C`
     calls target; a worker under `<main>/.claude/worktrees/agent-*` is its own branch, never the
     main checkout's), and only when that is unknown by its brief (the first message you sent it): a
     brief that names this branch or its worktree leaf is counted, one that names another
     `feat|fix|docs|chore/<N>-` branch or worktree path is left for that branch, and an unnamed gate
     is counted when it has usage in the window. For an agent whose brief cannot name the branch, pass
     `--agent <id> --pin` on the `--measure` run (in the branch's own worktree; it refuses to pin
     to the default branch): the pin is recorded for this branch and the hook (record 1) and
     `--round` (record K) then attribute that agent the same way.
   - `subagent-tokens:` is not the `subagent_tokens` field of a completion notification, which is
     one context's size. Add the `## Notes` line "subagent-tokens: agents the orchestrator named
     and their descendants, up to the go-ahead".
   - **A line the measuring cannot print is not sent**, and the reason goes in `## Notes`: it
     fails closed (an agent id with no transcript, a session that does not resolve; for
     `est-cost-usd:`, a stale, missing or rowless price table, fast mode, a non-global
     `inference_geo` or non-standard `service_tier`), and stderr says why. An orchestrator window
     with no usage prints no `orchestrator-tokens:` line, while `est-cost-usd:` still prices the
     subagents; an unreadable orchestrator transcript makes it `<N.NN>+ (prices YYYY-MM-DD)`, a
     lower bound (#2810). Send both unchanged. Never type an estimate into a measured line. A branch whose agents ran in another session is still measured:
     `--measure`, the hook and `--round` also count another session's subagent whose home (where
     its Edit/Write calls land, else its `cd` targets, never its brief) is this branch's worktree,
     over that session's own watermark, and never that session's orchestrator, whose spend stays
     with that session's own records (#2155, port of macrodream/blueprint#389,
     `docs/development/cost-ledger-internals.md` § *Non-overlap*). So keep a worker's edits in its branch's
     worktree. `orchestrator-tokens:` still covers the current session only: when another
     session's orchestrator worked on the branch, add "orchestrator-tokens: current session only"
     under `## Notes`.
   - `orchestrator-tokens:` is the session's spend over the window not yet claimed by an earlier
     record: never add it to `subagent-tokens:`. On a multi-issue wave a snapshot line can still
     cover a stretch another MR's snapshot covers; the `## Cost of this MR` comments are the
     non-overlapping record.
5. **Check for a stale base, immediately before push — not at worktree
   creation.** `scripts/wt new` branches off latest `origin/main`, but the gate
   sequence above (especially an Opus completeness-check on an escalated issue)
   can take long enough that another issue in the *same wave* merges to main
   first. A branch that was fresh when created can be stale by the time its
   gates are done, and nothing before this step re-checks the base — the
   implementer's scoped tests only ever ran against the base it started from.

   Run `git fetch origin && git log HEAD..origin/main --oneline` in the
   worktree. If it prints anything:
   - Rebase onto `origin/main`.
   - Re-run whichever of this branch's own tests/gates touch the surface the
     new upstream commits changed — schema/parity checks if they touched
     serializers or `settings.py`, `migration-check` if `models.py` changed
     upstream, the affected test files if they touched a shared component —
     not just a blind re-run of the implementer's original scoped tests.
   - A clean `git merge-tree` is not sufficient evidence by itself: a
     textually-clean merge can still combine two independently-correct schema
     states into a wrong one. Confirm the *tests* pass post-rebase, not just
     that the rebase applied cleanly.
6. **Push, then open the MR itself**, reproducing the `mr` skill's format by running
   `glab mr create` directly. `/mr` is `disable-model-invocation` — an agent
   cannot call it and must not try. `.claude/skills/mr/SKILL.md` is the
   canonical format for both paths. Run `git push` and `glab mr create` as **separate**
   Bash calls, and never pipe `glab mr create` through `tail`; if the create was
   backgrounded, the hook prints a `--retry` command to run once it finishes (the implementer
   puts it in its report and does not run it; Step 6 does). The implementer skips `/mr` Step 4's cost-comment check:
   Step 6 posts and checks record 1, because only the orchestrator holds the window end and split.
   **Word the description clear of follow-up-lint trigger words** (follow-up, deferred, left open,
   out of scope, not yet fixed, punted) when the prose is technical and promises nothing, e.g. "a deferred
   constraint" or "a follow-up commit fixes it". Rephrase rather than adding an opt-out marker. A genuine
   follow-up names an open issue on the same line. This keeps the description safe if a follow-up gate is
   added to this project or a contributor's pipeline enforces one.
7. Include `Closes #NNN` in the MR description, the `completeness-check`
   `## Requirements` table, and a `## Gates` section with one
   `gate: <name> — <N> findings (<model>; blocking <k>)` line per gate run, `<k>` being the
   number of findings among those counted in `<N>` that the gate itself reported as blocking (`blocking 0` is a real value; #2680) (including
   `completeness-check — <N> findings (model: <sonnet|opus|fable>; blocking <k>; causes: <tally>)`, plus
   `completeness-check/fix-diff — <N> findings (model: <sonnet|opus|fable>; blocking <k>)` when Step 5.4
   triggered the re-check, or — when Step 5.4 triggered round 2 instead —
   `completeness-check — <N> findings (round 2; opus; blocking <b>; causes: <tally>; overlap <k>/<M>)`
   with `completeness-check/fix-diff — n/a`). `0 findings` is a real
   outcome; never omit a zero, and never conflate `n/a` with `skipped`. A fix round
   that did not trigger the re-check records `completeness-check/fix-diff — n/a`;
   one that triggered it and the user declined records `skipped`. A gate or pass that
   stopped at its budget is recorded `(<model>; budget-stopped)`, never as a plain count. The
   `rescue:` line, the `budget-exceeded:` line and the cost lines the
   go-ahead message carried (or its one `cost-ledger: off` line) go last in `## Gates`,
   pasted unchanged; check the draft with `python3 scripts/cost_ledger_lines.py --file
   <body.md>` (the body file under the checkout, the temp dir or the git dir). If Step 5.5
   found a stale base, note the rebase and what was re-verified in the MR's
   `## Notes` section.
8. **Never merge.** Hand back the MR URL and stop.

The agent reports back twice: after step 4 (commit SHA and the pre-MR gate
ledger, unpushed), and at the end (MR URL, the full gate ledger, the commit SHA,
and anything it deliberately left undone).

## Step 6 — Verify before you believe it

**An agent reporting "done" is not evidence.** Check every agent's actual output:

```bash
cd ../visiban-wt/<leaf> && git log origin/main..HEAD --oneline    # are there commits?
git status --porcelain                                            # anything uncommitted?
```

Then confirm the MR is real and points at the right code:

```bash
glab api "projects/:id/merge_requests/<iid>" \
  | jq -r '"sha=\(.sha) pipeline=\(.head_pipeline.status) closes=\(.description|test("Closes #"))"'
```

`HEAD == MR sha == pipeline sha`. A worktree is not private — another session can
commit and push from it mid-edit — so verify rather than assume the agent's
summary describes what landed.

Read the MR description's `## Gates` section too. It must carry a `completeness-check`
line (plus the round 2 or `completeness-check/fix-diff` line when one applied); its
absence means the audit was skipped, and the branch goes back to Step 5.4 rather than
being reported done.

**Check the cost comment (record 1).** With the ledger on, the `PostToolUse` hook
`.claude/hooks/post-mr-cost.sh` posted record 1 when `glab mr create` ran, so **do not post it
yourself**, except with the `--retry` command the hook printed for a backgrounded create,
once that task finishes, run in the MR's own worktree. If the MR has no `## Cost of this MR` comment (the hook was off or errored;
`mr-cost-hook.log` in the git common dir says why), say so in the Step 7 report; do not run the
measuring scripts or `cost-table.py` by hand. Exempt: ledger off (`scripts/cost-ledger enabled`
exits non-zero) or a description with `cost-ledger: off`, where no comment is expected
(`docs/development/cost-ledger-internals.md` § *Checks that the comment exists*). Optionally validate the
description's cost lines with `python3 scripts/cost_ledger_lines.py --file <description.md>` (the
file must be under the checkout, the temp dir or the git dir).

**Work on the MR after record 1** (a fix round after the MR opened, a re-measure) gets its own
record, `— record K`, never an edit of record 1, and the `## Gates` lines stay the go-ahead
snapshot. With the ledger on, once that work is pushed, in the worktree, run
`python3 scripts/post-mr-cost.py --round --mr <iid> [--agent <id> ...]` and relay its one-line
answer. It posts record K for the window this session has not yet claimed (whatever other sessions posted on
the MR), counts a resumed agent only for its new usage, also counts another session's subagent
that worked in this MR's worktree (over that session's watermark, never that session's
orchestrator), and advances the session state; it posts nothing, and says why, when the ledger is off, the MR opts out, or record 1 is
missing. A `--round` whose window has no orchestrator usage posts nothing and claims nothing; relay its
`cost record: none (<reason>)` line (#2601). Do not run the three measuring scripts, `cost-table.py --next-since` or `--ledger`, and
do not save a window pair: the state lives in `${CLAUDE_CONFIG_DIR:-~/.claude}/mr-cost-state/` (one file per session, shared by every repo it works in) and is written
only by `post-mr-cost.py` (`docs/development/cost-ledger-internals.md` § *Non-overlap*).

An agent that produced no commit costs the same as one that shipped. Re-brief it
with what was missing, or take the issue over yourself; do not report it as done.

## Step 7 — Report

One table: issue, model, effort, MR, pipeline status, commits, gate findings, with a row
per `completeness-check` pass under its issue carrying that pass's model and effort. Then
state plainly:

- Which issues did **not** land, and why.
- Whether you raised the WIP cap, and whether any worktrees need cleanup
  (`scripts/wt remove <issue>` or `scripts/wt prune`).
- The wave's shape: how many agents, how many on Opus and on Fable, and at what effort.
- The `rescue:` line(s): up to two per issue a *Rescue escalation* trigger fired on (the question
  is asked again after a failed Opus-again run, and triggers 1 and 2 can both fire), and
  `rescue: none` when none did (report the zero too). Literal format: `rescue: #N — trigger <1|2>;
  choice <fable|opus-again|dropped|escalation-pending>; outcome <resolved|failed|n/a>` (trigger 1 is an
  implementer at strike two, trigger 2 a round-2 BLOCKER; `cost_ledger_lines.py` rejects any other
  trigger text, so no descriptive words after the number). The go-ahead message already carried the
  line(s) into the issue's MR `## Gates` (Step 5), beside `budget-exceeded:` (`rescue: none` on every MR
  of a wave with no rescue). `/kaizen` reads them via `scripts/kaizen_gate_ledger.py`, and
  `scripts/cost_ledger_lines.py --file <body.md>` rejects a malformed or contradictory record, or a
  third line for one issue (#2304). Only a rescue that ended in an MR can be recorded there:
  `escalation-pending` and `dropped` rescues never reach an MR ledger, and `outcome failed` is
  undercounted (only a failed Opus-again attempt that a later rescue resolved is recorded; a rescue
  whose last attempt failed never reaches an MR ledger). `/kaizen` labels those counts and they are
  not a measurement (macrodream/blueprint#416).
- Per role, the tool calls and minutes each agent spent against its budget (implementer, gate,
  `completeness-check`), which agents reached a budget and whether you expanded it (strike one),
  stopped it (strike two) or the harness stopped it, at `maxTurns` or by the lifetime hook (its
  tool calls and minutes then read `n/a`: it gave no report), whether a fresh agent took over,
  with the reason, and each branch's `budget-exceeded:` line. This is the recalibration data for the provisional budgets.
- For each fix round, whether it went to a **fresh** agent or **resumed** the implementer, and
  why (context past 150k, fewer than 5 findings, or design-level rework).
- Each branch's measured `subagent-tokens:` and its `est-cost-usd:` (from `scripts/post-mr-cost.py --measure`), beside the table; `n/a`
  with the reason where a script failed closed, and `cost ledger off` where
  `scripts/cost-ledger enabled` said so. Never sum `orchestrator-tokens:` across the wave.

Do not merge anything. Do not start another wave without being asked.

## Cost rules, condensed

- **Sonnet unless escalation criteria are met**; Fable only as a rescue after an Opus
  failure, on the user's answer (*Rescue escalation*); read-only gates always Sonnet
  (except `completeness-check`, which follows the same escalation criteria).
- **Name `model` and `effort` on every spawn.** Omitted, an agent with no `model:` line runs on
  this skill's Opus, and `wave-harness-worker` on its frontmatter Sonnet.
- **Cap the wave** (default 5, WIP cap 10). A wave much larger than that is past
  the point where the issues are genuinely independent.
- **Verify commits, don't trust summaries** — an empty agent is pure loss, and a
  wandering one costs many times a focused one.
- **Self-contained briefs.** Paste the issue body; name the files. Every fact the
  agent has to rediscover is re-read on every subsequent turn of that agent.
- **Scoped tests only.** Never the full suite inside an agent.
- **Pre-MR gates as one parallel batch**, never serially — see `CLAUDE.md`'s
  "Pre-MR gate batch" section. Then `completeness-check` once, serially, **before
  push** — it audits the branch the batch's fixes produced. Re-check the **fix diff
  only**, once, when the first check found a BLOCKER or a fix changed executable
  behavior — never the whole branch twice, never a loop.
- **Apply only the gates the diff earns** — `CLAUDE.md`'s fast-path table is
  authoritative. A bugfix with a known root cause does not need `architect`.
- **No re-delegation** from inside an agent, beyond the implementer's pre-MR gate batch.
- **Two-strike rule**: an agent stuck on the same failure twice stops and
  reports.
- **Give every agent a budget** (implementer 80 calls / 45 min, gate 25 / 15,
  `completeness-check` 40 / 30; provisional) and stop it there. A stopped
  `completeness-check` is replaced by a fresh pass, never resumed. The harness stops an
  implementer's run at `maxTurns: 121` and its lifetime at 120 tool calls (the hook's marker,
  read with `scripts/wave-agent-budget.py --stopped`); continue in a fresh agent, never a resume.
- **Fresh agent for small or late fix rounds**: past 150k of implementer context, or fewer
  than 5 findings, brief a fresh Sonnet agent with the findings only; resume the implementer
  only for design-level rework.
- **Long-running work goes to the background**, not to a polling loop.
- **Wait on background work silently** — no filler tool calls while a task is pending.

## Rules

- **Never merge.** Not after a green pipeline, not for a docs-only branch.
- **Never infer a commitment label.** If the milestone uses `release::` labels
  and an issue's tier is ambiguous, ask which applies rather than guessing.
- **Never commit to `main`**, and always branch from latest `origin/main` —
  `scripts/wt new` handles this.
- **Never bare `git stash`** in a worktree. `scripts/wt stash`.
- If the user says skip a gate, skip it and record it as `skipped` with their
  reason — not as `n/a`.
