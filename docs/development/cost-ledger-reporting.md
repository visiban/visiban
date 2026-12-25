# Read the cost lines and the /kaizen report

The cost lines in `## Gates`, the `est-cost-usd:` price estimate and what `/kaizen` reports.

**Why it matters:** `/kaizen` reads these lines and records to report what each gate and MR cost.

## The lines in `## Gates`
<a id="the-lines"></a>

```text
subagent-tokens: 12186912
orchestrator-tokens: 1165345
est-cost-usd: 5.85 (prices 2026-11-03)
```

They go last in `## Gates`, after the `gate:` lines, unchanged from the scripts' stdout. They aren't in the `/mr` template: a template slot only invites an estimate. `/wave` is the one writer with real figures (`.claude/skills/wave/SKILL.md` Step 5.4, from `python3 scripts/post-mr-cost.py --measure`); a plain `/mr` with no figures writes none of them, and that isn't a gap.

- **`subagent-tokens:` and `orchestrator-tokens:` are measured,** never estimates: digits only, summed per response (input + cache-write + cache-read + output), once per message id, so the two are in the same unit.
- **`subagent-tokens:`** covers the agents the orchestrator named (`--agent <id>`, the `agentId:` the Agent tool result prints) and their descendants through `parentAgentId` (the implementer's own gate batch), up to the go-ahead to push.
- **`orchestrator-tokens:` is session spend over the window, not attribution.** Never add it to `subagent-tokens:` as the MR's cost.
- **The `## Cost of this MR` records of one session do not overlap, so they add up (macrodream/blueprint#387).** Each record claims only what no earlier record of that session claimed (see [Non-overlap](cost-ledger-internals.md#non-overlap)).

    The `## Gates` ledger lines are different (and the comments are a source, not only a rendering: `/kaizen` reads them). The lines are `post-mr-cost.py --measure` snapshots taken at the go-ahead, which claim nothing, so the lines of two MRs from one session can still cover the same stretch.

    Read the comments, not the lines, when adding up a session; `/kaizen` does (#2154).
- **`turns: <N>` and `cost: usd <N>`** are allowed only for a literally reported, measured figure, never computed from `.claude/model-prices.json`.
- **`budget-exceeded: <N>`** is the count of agents that reached their `/wave` per-agent budget, by role (`implementer`, `gate`, `completeness-check`).

    | Role | Budget (provisional, #2157) |
    |---|---|
    | Implementer | 80 tool calls / 45 min |
    | Read-only gate | 25 / 15 |
    | `completeness-check` | 40 / 30 |

    The harness backs the implementer's at `maxTurns: 121` per run and 120 tool calls across all its runs, see [the /wave budget stop](wave-budget-stop.md).

    `/wave` writes it last in `## Gates` whenever it ran, including with `cost-ledger: off` (it counts agents, not cost); a plain `/mr` writes none. A gate that stopped at its budget carries a `budget-stopped` field on its `gate:` line.

    The readers accept the line, and the cost comment shows it only when it's present.
- **`rescue:`** (#2304) is the `/wave` Fable-rescue record, written in `## Gates` (`/wave` sends it with the go-ahead, beside the cost lines).

    **The forms:** `rescue: none`, or up to two `rescue: #N — trigger <1|2>; choice <fable|opus-again|dropped|escalation-pending>; outcome <resolved|failed|n/a>` lines per issue a rescue trigger fired on (trigger 1, then trigger 2 after a failed Opus-again run). The trigger is the literal `1` or `2` with no descriptive words; the separator is an em dash or one hyphen.

    It is not a cost line and is allowed with `cost-ledger: off`.

    `scripts/cost_ledger_lines.py` rejects:

    - a malformed line (including an oversized issue number)
    - a doubled `rescue: none`
    - `rescue: none` beside a `rescue: #N` line
    - three or more lines naming one issue

    A line inside a code fence or outside `## Gates` is not read.

    `/kaizen` (`scripts/kaizen_gate_ledger.py`) counts them by choice and outcome, zeros included, and warns on malformed lines (they are not counted, and the JSON `rescue.malformed` carries the count). It labels `choice dropped` and `choice escalation-pending` as not recordable from MR ledgers and `outcome failed` as undercounted: a rescue that never reaches an MR is never written to one, so those counts are a storage artifact, not a measurement (macrodream/blueprint#416).
- **The retired `tokens:` line** (upstream, before `macrodream/blueprint#365`) summed the latest notification's `subagent_tokens`, which tracks about one context plus output: measured against transcripts it ran a median ~30x below cumulative usage. It's rejected.
- **A line the measuring can't print is not written,** and the reason goes in `## Notes`. A partial figure would read as a whole one, except a model with no price row, or an orchestrator transcript that could not be read, which prints as `N+` (see the est-cost section below).

**Check a draft** with `python3 scripts/cost_ledger_lines.py --file <body.md>`. It never requires a cost line. It rejects:

- a malformed figure (`~5k`, `1,234`, `$1.00`, `1.2.3`, `.5`, non-ASCII digits)
- a second copy of any line
- the bare `tokens:` line
- a `cost-ledger:` line with any value but `off`
- a second marker
- the marker together with any cost line

It reads only `## Gates`, outside code fences, with HTML comments stripped, and it never echoes the line it rejects: an MR description is written by whoever can edit it.

### The layout dependency

The scripts read `<projects-dir>/<slug>/<session-id>.jsonl` and `<session-id>/subagents/agent-<id>.jsonl` with its sibling `agent-<id>.meta.json` (default projects dir `~/.claude/projects`). That layout isn't documented by Claude Code (observed 2026-11-03), and transcripts are deleted after `cleanupPeriodDays` (30 days by default), so the lines are written at MR time or not at all.

- **The slug doesn't matter.** A session is found by its id under any slug (`<projects-dir>/*/<session-id>.jsonl`), so a session started in the main checkout (`-Users-...-visiban`) and one started inside a `../visiban-wt/<leaf>` worktree resolve the same way.
- **A session directory that symlinks out is refused.** A `<projects-dir>/<slug>/<session-id>` directory that resolves outside the projects dir (a symlink) makes the run post nothing and say "the session's subagent directory resolves outside the projects directory, so nothing was measured", rather than record a `subagent-tokens: 0` that was never measured, or drop a named `--agent` silently (#2152).
- **It fails closed.** An id with no transcript, or a session that doesn't resolve to exactly one directory, exits 1 and prints no line.
- **One gap remains:** descendants are found only through `parentAgentId` in the meta files, so a nested agent whose transcript exists but whose meta file is missing isn't found, and the sum is partial.
- **A branch resumed from another session:** that session's subagents whose home is this branch ARE counted (`--also-session`, and the hook does it for you; see the cross-session bullet under [*Non-overlap: per-session state and attribution*](cost-ledger-internals.md#non-overlap)). Only that session's orchestrator spend is not: `orchestrator-tokens:` covers the current session only.

## The `est-cost-usd:` line
<a id="est-cost-usd"></a>

`scripts/est-cost.py` is reference only (`scripts/post-mr-cost.py --measure` runs it for you, with the right windows); nobody runs it by hand.

It prices the orchestrating session's own usage over `--since`/`--until` plus the named agents and their descendants up to `--until`, each response at its own `message.model` and four usage classes, once per message id. The line goes on stdout; the per-model figures, or the reason for an omission as a `note:` line for `## Notes`, go to stderr. **Exit 0** priced, **1** omitted, **2** usage, **3** ledger off.

- **A model with no price row is left out, never priced at $0 (trueppm#5059, #2369).** The line becomes `est-cost-usd: 11.63+ (prices <date>, excludes <id>)`, stderr says `est-cost: model <id> has no row in the price table; excluded from the estimate`, and the figures for the priced models still print.

    The `+` marks a lower bound. Only when no model in the window has a row is the line omitted. Add the row (its own MR) and the next record prices it; a posted record is never edited.
- **The subagents are priced whenever they were measured, whatever the orchestrator window holds (#2810).**

    | Orchestrator window | Result |
    |---|---|
    | Read, holds no usage | The line is the subagents' figure, whole |
    | Transcript could not be read | The line is the subagents' figure as a lower bound |

    **Yes, but:**

    - **Read, holds no usage:** one session opening a second MR seconds after the first gives that MR's record 1 exactly this window. It adds nothing, stderr says `orchestrator none in the window`, and no orchestrator model line is printed.
    - **Could not be read:**
        - It prices nothing for the orchestrator. The line reads `est-cost-usd: 1.68+ (prices <date>)` (the `+` with no `excludes` tail), with a `note:` saying why.
        - A transcript that opens but cannot be measured counts as unread too: it has no line that parses as a JSON object (zero bytes, or whitespace only), or it has no usage in the window and at least one malformed line (a truncated file, say). `orchestrator-tokens.py` then exits 2 and does not state `none in the window`.

    The line is still omitted when the subagents have no usage, and `--no-agents` with an empty or unreadable orchestrator window still prints nothing, since there is nothing else to price.

    Limits: a file cut cleanly at a line boundary before `--since` cannot be told apart from a real empty window. A partly damaged transcript (good and bad lines, with usage in the window) and a damaged subagent transcript can still price as whole (#2811).
- **It's omitted, never guessed,** when the price table is older than 90 days, missing or malformed, no model in the window has a row, or a response ran in fast mode (`speed` other than `standard`), with a non-global `inference_geo`, or a `service_tier` other than `standard` (the table has no multiplier for any).
- **Cache writes** are split by `message.usage.cache_creation.ephemeral_1h_input_tokens` (1-hour rate) and the rest (5-minute rate). A response without a valid split is priced entirely at the cheaper 5-minute rate, so the estimate can understate on that field and never overstates.

### The price table

`.claude/model-prices.json` holds full model ids as keys, USD per million tokens for `input`, `cache_write_5m`, `cache_write_1h`, `cache_read` and `output`, an optional `long_prompt` tier, a `checked` date and the `source` URL.

**Watch out:** Visiban's table was first copied from Blueprint's table; every row was compared with the `source` page (platform.claude.com pricing) on 2026-12-21. Prices are copied from that page by a person and checked in review, never invented.

**Refresh it** (re-copy the source table and update `checked`) before it lapses on 2027-03-21, or when `/kaizen` excludes MRs as "a record with no USD total" (`no_usd`): a stale table only omits the estimate, it warns nobody (#2131).

## What `/kaizen` reports
<a id="kaizen"></a>

`scripts/kaizen_gate_ledger.py` reads the `## Gates` lines through `scripts/cost_ledger_lines.py`, the same reader `cost-table.py` uses, and the MR's cost comments through `cost-table.py`'s record parser, and adds a `## Cost` section to its report (`cost` in `--json`).

- **Each MR is in one state:** `recorded` (a well-formed figure), `disabled` (`cost-ledger: off`: nothing recorded, by choice) or `none` (no figure yet).
    - A disabled MR is never counted as 0 and never averaged.
    - A window or change class whose MRs are all disabled reads "disabled", not a mean and not "not recorded yet". **A window of disabled MRs isn't evidence that cost fell.**
- **Per-MR cost comes from the cost comments, not from `est-cost-usd:` (#2154).** The `## Gates` `est-cost-usd:` and `orchestrator-tokens:` lines are a go-ahead snapshot: their orchestrator share is session spend that every MR of the same wave also covers, and a record that states only `Window end:` has an orchestrator row cumulative from the session start.

    Averaging them inflates the means and makes later MRs of a long session look the most expensive (the `Window end:`-only records of !1752 to !1756 grew 5.2M, 10.1M, 12.4M, 16.2M, 19.8M orchestrator tokens while the Opus part stayed 470,283).

    So `/kaizen` reads each MR's notes and sums the **Total** `Est. cost` of every `## Cost of this MR` record that states `Window: S to U`, parsed by `cost-table.py`'s `parse_record`.
- **Whose records count.** A record counts if the token user **or the MR's author** (`author.id` of the MR row) posted it. A `## Cost of this MR` comment by anyone else excludes the MR ("records by another user"): summing only the trusted part would undercount. The posting paths (`cost-table.py --post`, `--next-since`) still trust only the token user; `own_records`/`read_records` take the extra ids as `also_trusted`, which only the reader passes.
- **Windows may overlap in time, not in tokens.** Two sessions can work one MR at once, and each claims only the tokens it had not yet claimed (`cost-table.py` `plan_followup`). So partially overlapping or chained windows are **summed**. Only an identical window (same start and end, "duplicate window") or a repeated or non-consecutive record number (K not 1..n, "duplicate or non-consecutive record numbers") excludes the MR.
- **Every MR without `cost-ledger: off` is read.** The hook posts a record whatever `## Gates` says, so the notes of an MR with no cost line (or only a malformed one) are read too. Every MR read lands in exactly one printed bucket (costed, excluded by reason, or `cost-ledger: off`), the printed total is the sum of the buckets, and an offline `--input` cut by `--window` prints how many MRs it did not read.
- **An MR it cannot cost is excluded, never read as 0.** The report prints how many MRs it left out of every mean and why, each with its MR ids:

    | Reason printed | When |
    |---|---|
    | `legacy record with no window start (orchestrator row not windowed)` | Any `Window end:`-only record |
    | `only a sweep pointer record (its tokens are in another MR's record)` | The MR's only record is the sweep's zero-figure pointer |
    | `legacy and windowed records: partial` | The MR has both kinds |
    | `records by another user` | |
    | `no cost record by the token user or the MR author` | |
    | `duplicate or non-consecutive record numbers` | |
    | `duplicate window` | |
    | `a record did not parse` | |
    | `a record with no USD total` | An n/a total |
    | `a record with a partial USD total` | `N+` |
    | `notes unreadable` | The notes call failed |
    | `notes not read` | An offline MR without `notes` |

    **Yes, but:**

    - **`legacy record with no window start (orchestrator row not windowed)`:** the whole MR is unreadable, because leaving the record out would undercount and adding it would double count.
    - **`legacy and windowed records: partial`:** the windowed part alone is never summed.
    - **`a record with a partial USD total`:** a model had no price row, or the orchestrator transcript could not be read, so the sum would read low.
    - **`notes unreadable`:** it also covers an offline MR that has no valid `token_user_id`, as a failed `glab api user` is live.

    Offline MRs behave exactly like live ones: they carry GitLab note objects in `notes`, `author` as in a live MR row and the token user's id in `token_user_id` (a missing or boolean id is unreadable), and go through the same `own_records` filter.
- **`subagent-tokens:` stays a `## Gates` figure.** It is per branch (a subagent is attributed to the MR whose worktree it acts in), so it is still averaged from the description.
- **By change class** (the branch prefix `feat`, `fix`, `docs`, `chore`, else `other`, the same proxy as the [yield watch](kaizen-yield-watch.md)): mean est. cost over the class's costed MRs (the sum of their windowed records) and mean `subagent-tokens` over its recorded MRs. `orchestrator-tokens:` is never averaged.
- **By gate:** the mean cost of the MRs a gate ran on vs was `n/a` on, and findings per USD (the gate's findings on those MRs over their summed cost), over costed MRs only. It's the MR-level cost, not the gate's own cost: the ledger records cost per MR, not per gate.
- **Malformed lines:** MRs whose cost lines fail the checker are listed; their malformed figures are ignored, not read as 0.

### A record without a window start
<a id="no-window-start"></a>

A record that states only `Window end:` (the form posted before macrodream/blueprint#387) has an orchestrator row that starts at the session's start. It still parses, `--next-since` still reads its end, and `/kaizen` excludes it from cost means.

The only code path in this repo that can still render one is a hand-run `cost-table.py --comment --file` without `--since`, or with `--since` but no valid `--until` (`scripts/cost-table.py`, the `elif record == 1:` branch of `_render`); `post-mr-cost.py` passes `--since` on every record it posts (`scripts/post-mr-cost.py` `post_record`).

That branch (also reached by `--since` with no valid `--until`, which leaves no complete window) now adds the fixed line "This record has no complete window (no start or no end): its orchestrator row is not windowed, so it overlaps other MRs of the same session and must not be compared with or added to another MR's cost." and no longer claims the records do not overlap.

## What isn't ported

- **No MR-description CI lint.** Upstream's `mr-gate-ledger` job checks every MR description; Visiban has no gate-ledger lint job, and this port didn't add one (#2131). The cost rules live in `scripts/cost_ledger_lines.py`, run by hand before `glab mr create` (the `/mr` and `/wave` skills say when).
- **Not ported:** upstream's `gate-yield.py` and `mr-verdict.py` (the `/kaizen` adaptation above replaces the cost sections of `gate-yield.py`), its `change-class:` ledger line (Visiban classifies by branch prefix), and its context-nudge Stop hook.
