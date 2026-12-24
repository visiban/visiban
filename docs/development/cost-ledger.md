# Record what each merge request cost
<a id="cost-ledger"></a>

`/wave` writes each MR's measured token usage and a list-price USD estimate in its `## Gates` section, and posts a readable cost table as an MR comment (#2128).

**Why it matters:** `## Gates` already records each gate's *yield*. Without its cost beside it, `/kaizen` can't ask the question that decides whether a gate or a rework round earns its slot: findings per dollar, by gate and by change class.

**The big picture:** One setting, `cost-ledger`, turns all of it on or off. It's **on by default**. Three scripts measure, one renders the comment, one checks the lines, and `/kaizen` reads them.

**Watch out:** `est-cost-usd:` is a **list-price equivalent**: what the same tokens would cost at the public API rates, not what a subscription charged.

This is a port of Blueprint's cost ledger (macrodream/blueprint#235, macrodream/blueprint#340, macrodream/blueprint#348, macrodream/blueprint#364, macrodream/blueprint#365, macrodream/blueprint#381, macrodream/blueprint#383, macrodream/blueprint#384, macrodream/blueprint#386 and macrodream/blueprint#387). Upstream references are always written `macrodream/blueprint#N`, in the scripts too, so they never link a Visiban issue.

## The pieces

| File | What it does |
|---|---|
| `scripts/cost-ledger` | The only reader of the setting: `status`, `enabled`, `on`, `off`, `--local`; also `host-id` (this machine's opaque id) and `sweep` (see [The reconciler](cost-ledger-internals.md#reconciler)) |
| `.claude/cost-ledger.json` | The project layer of the setting, committed |
| `scripts/subagent-tokens.py` | Prints `subagent-tokens: <N>`, measured from subagent transcripts |
| `scripts/orchestrator-tokens.py` | Prints `orchestrator-tokens: <N>`, measured from the orchestrating session's transcript |
| `scripts/est-cost.py` | Prints `est-cost-usd: <N.NN> (prices YYYY-MM-DD)` (or `<N.NN>+ (prices YYYY-MM-DD, excludes <model>)` when a model had no price row, `<N.NN>+ (prices YYYY-MM-DD)` when the orchestrator transcript could not be read), the one estimate |
| `.claude/model-prices.json` | The price table `est-cost.py` reads |
| `scripts/lib/transcript_usage.py` | The transcript usage parser the three measuring scripts share |
| `scripts/cost-table.py` | Renders and posts the `## Cost of this MR` comment; its record parser is also what `/kaizen` reads per-MR cost with |
| `scripts/post-mr-cost.py` + `.claude/hooks/post-mr-cost.sh` | The only code that measures and posts a record: the PostToolUse hook after `glab mr create` (record 1), `--round` (record K), `--measure` (the go-ahead lines), `--sweep` (record 1 the hook missed) |
| `.claude/hooks/cost-sweep.sh` | `SessionStart` / `SessionEnd`: starts `post-mr-cost.py --sweep` detached and rate-limited (#3152) |
| `scripts/prepare-commit-msg.sh` + `scripts/lib/cost_host.py` | The `Claude-Session` / `Claude-Host` commit trailers (installed as a git hook by `scripts/setup-hooks.sh`) and the opaque host id (#3152) |
| `scripts/cost-record-gaps.py` + `scripts/lib/forge_http.py` | The scheduled, report-only `cost-record-gaps` CI job that lists MRs with no record, and the shared HTTP helper it reads the API through (#3152) |
| `scripts/tests/cost-ledger-golden/` | The golden fixture `post-mr-cost.py --self-test` replays |
| `scripts/cost_ledger_lines.py` | Reads and checks the cost lines in a description; shared by `cost-table.py` and `/kaizen` |
| `scripts/kaizen_gate_ledger.py` | `/kaizen`'s reader; reports cost by change class and by gate |

**Yes, but:**

- **`scripts/tests/cost-ledger-golden/`:** it is byte-identical to the one in the other repos that carry this harness, except its `sweep` key, which pins a record 1 posted by `--sweep` (with its `Posted by: sweep` line) and a pointer record as this repo's renderer writes them (#3152).

Every script has a `--self-test`; `post-mr-cost.py`'s also replays the golden fixture. The `cost-ledger-selftest` (member of `lint-selftests-alpine`) CI job runs them all, plus `scripts/tests/kaizen_gate_ledger.test.sh`, on MRs that touch any of them.

## It posts on its own
<a id="auto-post"></a>

After any `glab mr create` run by Claude Code, the `.claude/hooks/post-mr-cost.sh` hook posts the `## Cost of this MR` comment, so the comment no longer depends on `/wave` being the path that opened the MR. Before this, only MRs opened through `/wave` got one (of !1736-!1744 only !1737 did).

- **Opt out** with the existing setting: `scripts/cost-ledger off --local` (you only) or `scripts/cost-ledger off` through a chore MR (everyone). Either makes the hook do nothing. A `cost-ledger: off` line in the MR description also opts that one MR out.
- **No double comment:** if the MR already has a `## Cost of this MR` comment (for example `/wave` posted one), the hook leaves it alone.
- **Window:** what this session has not yet claimed in an earlier record, up to now; see [Non-overlap](cost-ledger-internals.md#non-overlap).
    - It comes from per-session state (`${CLAUDE_CONFIG_DIR:-~/.claude}/mr-cost-state/<session-id>.json`, one file per session across repos). A symlinked `mr-cost-state` that escapes the config directory is refused with "path escapes the config directory".
    - The legacy shared `mr-cost-last-until` marker and the old per-repo state files are never read.
    - A subagent is attributed to the MR whose worktree it acts in (where its `Edit`/`Write` calls land, else its `cd` / `git -C` targets), and only when that is unknown, by its brief. Start time is never used.
- **Fail-soft:** if the transcript layout changed or `glab` fails, the hook never blocks the MR. It prints the `python3 scripts/post-mr-cost.py --retry --mr <iid> --session <sid>` command to run in the right checkout.
- **Backgrounded create:** when `glab mr create` outlives its Bash call (the 120s timeout, or `run_in_background`), the call returns before the MR URL is printed and no hook fires when the task finishes.

    The hook posts nothing, leaves the session state alone, and prints the `--retry` command with a literal `<iid>`: if the command opens an MR, run it once the task finishes, with the MR number from its output, in a checkout of that MR's own project (its worktree).

    If that `--retry` ran but failed, or the task's output was read with the task-output tool, the next [sweep](cost-ledger-internals.md#reconciler) posts it; otherwise run `--retry` by hand. The sweep matches the backgrounded create followed by either of these:

    - That `--retry` command. It is counted only when it names no other `--session` and ran with its cwd in this repo's main checkout or one of its worktrees, since it prints no URL to check the project against.
    - The task-output tool's result (`TaskOutput`, or the older `BashOutput`) for that create's `backgroundTaskId` that prints the MR's URL.

    No other tool's result counts, whatever MR it names (an Agent report, say).

    The command match is textual, so a backgrounded command that only mentions `glab mr create` in quoted text also gets the message, which is why it is worded conditionally.

    A create that was not backgrounded and printed no URL stays quiet on purpose (a quiet outcome in `mr-cost-hook.log`), including one whose output went to a `> file` redirect or that a shell `&` detached:

    - The hook cannot tell these from a failed create, so if the MR did open, run `--retry` by hand.
    - The [sweep](cost-ledger-internals.md#reconciler) cannot see that create either, and when a `Claude-Session` trailer names that session it prints the exact `--retry` command to run.

    Run `git push` and `glab mr create` as separate Bash calls, and don't pipe `glab mr create` through `tail`.
- **A missed record is retried:** the hook fires at one moment only, in the creating session, on the machine holding its transcript. Whatever it missed (a session started before the hook existed, a client that did not run project hooks, a backgrounded create, an MR opened on another machine), the next session's detached [sweep](cost-ledger-internals.md#reconciler) posts, on any machine that holds the creating session's transcript. `scripts/cost-ledger sweep` runs it by hand.
- **One repo per hook.** It posts only when the project in the printed MR URL equals the `origin` project of the repo it runs in, and every `glab api` call names its project explicitly (`cost-table.py --project`), so a session in one repo can't post a record on another repo's MR.
- **It logs every `glab mr create` it sees,** one line each, to `mr-cost-hook.log` in the clone's git common dir.
    - Each line has the time, session id, MR number and a fixed outcome (`posted`, `cost-ledger off`, `a cost comment already exists`, `could not read its notes`, `no usable session id`, and so on).
    - It never logs command text or tokens, and it rotates at 256 KB.
    - **No line for an MR you opened through Claude Code means the hook never ran in that session**, usually because the session started before the hook was in the checkout (hooks load at session start) or the MR was opened another way.
    - A line with an outcome means it ran and says why it stayed quiet. A notes read that fails now says so in the session instead of silently skipping.
- **Fix rounds:** the hook can't see them. `/fix-mr` runs `python3 scripts/post-mr-cost.py --round --mr <N>` after its push, which posts `## Cost of this MR (#N) — record K` for the window since the latest record, with the running total.

    It posts nothing, and prints one line saying which, when any of these is true:

    - the ledger is off
    - the MR carries `cost-ledger: off`
    - record 1 is missing
    - nothing was measured
    - the window has no orchestrator usage
    - the orchestrator window could not be measured (`cost record: none (...)`, see [*Record K*](cost-ledger-internals.md))

    It advances the per-session state, so the next record doesn't re-count the round. Run it by hand the same way for any other work on an open MR.
- **Limit:** it only sees `glab mr create` run through Claude Code's Bash tool. An MR opened in the GitLab UI or a plain terminal gets no comment.

## Check it, and turn it on or off
<a id="the-setting"></a>

```bash
python3 scripts/cost-ledger status          # e.g. "cost-ledger: on (set by: project)"
python3 scripts/cost-ledger off             # project layer: edits .claude/cost-ledger.json
python3 scripts/cost-ledger on              #   commit the file on a chore/ branch and open an MR
python3 scripts/cost-ledger off --local     # you only, at once: git config --local visiban.costLedger false
python3 scripts/cost-ledger on --local      # you only: unsets that key (warns if the project says off)
```

- **For the whole project,** run `scripts/cost-ledger off` (or `on`) on a `chore/` branch, commit `.claude/cost-ledger.json` and open a chore MR. It takes effect for every branch made after the MR merges.
- **For yourself only,** run `scripts/cost-ledger off --local`. It takes effect on your next `/mr` or `/wave` run, in every worktree of the clone, and is never committed. `on --local` only removes your opt-out; it can't turn the ledger on over a project that chose off.
- `scripts/cost-ledger status` always says which layer decided.

### Where it lives, and which layer wins

| Layer | Where | Who changes it |
|---|---|---|
| Project | `.claude/cost-ledger.json`, committed: `{"_doc": ..., "schema": 1, "cost-ledger": "on"}` | the project, through a chore MR |
| Local opt-out | `git config visiban.costLedger false` (local, or `--global`) | one person, at once, untracked |

Effective value: **off** if `.claude/cost-ledger.json` says off; otherwise **off** if `git config visiban.costLedger` is false (local or global); otherwise **on**. A local setting can turn recording off, never on over a project that chose off. **An unreadable layer counts as off** (an unknown `schema`, any other value, or invalid JSON makes the file unreadable).

Local git config lives in the clone's git common dir, so one `off --local` covers every `scripts/wt` worktree of that clone. A local `true` has no effect: it can never override a project `off`, and on a project that's on it's already the default.

| Command | What it does |
|---|---|
| `scripts/cost-ledger status` | Prints the effective value and the layer that set it |
| `scripts/cost-ledger enabled` | Quiet; answers with its exit code |
| `scripts/cost-ledger off` / `on` | Edits `.claude/cost-ledger.json` in place (only the value changes, the file mode is kept) |
| `scripts/cost-ledger off --local` / `on --local` | `off` writes `visiban.costLedger false` to the local git config; `on` only unsets it, and warns when the project still says off |

**Yes, but:**

- **`scripts/cost-ledger status`:** the output looks like `cost-ledger: off (set by: git config, local; project: on)`. `--json` prints `effective`, `layer`, `project`, `local`, `global`.
- **`scripts/cost-ledger enabled`:** exit 0 means on, 1 off, 2 a layer is unreadable. Skills and scripts consult this.

### Why a setting, and why these two layers
<a id="why-a-setting"></a>

Blueprint recorded this decision as its ADR 0011; Visiban has no ADR directory, so the rationale lives here.

- **Recording is a choice.** `orchestrator-tokens:` reads the session transcript, which holds the conversation, to sum its usage fields. Some people won't want a tool reading transcripts at all, even for counts, and some won't want per-MR usage in a public MR description. Visiban's MRs mirror to a public GitHub repository.
- **One committed file, one reader, one precedence line.** The project layer is reviewable and versioned. Only `scripts/cost-ledger` reads either layer, so the precedence can't drift between callers.
- **The local layer is git config, not a file in the checkout,** because recording happens inside `scripts/wt` worktrees and git config is the one per-person store every worktree of a clone shares.
- **Toggling is switchable at any time, both ways.** The project layer changes through a chore MR (a branch made before it merges still has the old file). The local layer takes effect at once.
- **The transcript layout the scripts read is undocumented** and can change without notice. That's a property of Claude Code, not work this repo can schedule; see [The layout dependency](cost-ledger-reporting.md#the-layout-dependency).

### Known debt

Each item below is tracked in #2131, except the last (Sonar suppressions), which #2153 tracks.

- **The off marker isn't checked against the project file.** Nothing in CI checks that an MR's `cost-ledger: off` line matches `.claude/cost-ledger.json` at the MR's base.
- **A stale price table warns nobody.** It only omits the estimate. The shipped table (`checked` 2026-12-21) lapses on 2027-03-21, 90 days later; see [The price table](cost-ledger-reporting.md#the-price-table).
- **No CI lint reads MR descriptions.** The cost-line rules run by hand; see [What isn't ported](cost-ledger-reporting.md#what-isnt-ported).
- **Sonar suppressions on `scripts/post-mr-cost.py` await re-verification.** The scan ran and #2152 handled its findings: state and session paths are confined in code, and the rest carry narrow per-file ignore entries (`pythonsecurity:S8707`, `S2083`, `S8705`, `S6350`) because Sonar doesn't treat `scripts/_paths.py` `resolve_within` as a sanitizer. #2153 tracks re-checking them after the first nightly scan.

## What off records
<a id="what-off-records"></a>

With the ledger off, `/mr` and `/wave` write one line at the end of `## Gates`:

```text
cost-ledger: off
```

There's no `subagent-tokens:`, `turns:`, `orchestrator-tokens:`, `est-cost-usd:` or `cost:` line, and no cost comment (`scripts/cost-table.py` exits 3 and posts nothing). `/wave` doesn't run `scripts/post-mr-cost.py`, the only code that measures, which stops before it reads a transcript, and each of the three measuring scripts also asks the setting first: when it's off or unreadable they exit 3, print nothing on stdout and open no transcript. When the setting is unreadable, the MR also carries the `## Notes` line "cost ledger setting unreadable; nothing recorded".

- **The marker never names the layer,** so a public MR doesn't say whether the project or one person turned recording off. It does show that recording was off for that MR.
- **It takes no other value.** With the ledger on there's no `cost-ledger:` line at all.
- **Off doesn't remove the `rescue:` line.** `rescue:` (like `budget-exceeded:`) isn't a cost line, so `cost-ledger: off` neither omits nor rejects it; `/wave` sends it either way. There's no ADR for the setting in this repo, so this section is the record of that rule.
- **Off doesn't change `/wave`'s control flow.** A completion notification's `subagent_tokens` field is a context size that `/wave` may read to decide things; it's never recorded, so it applies either way.

## Find your task

<a id="the-lines-in--gates"></a>
<a id="the-lines-in-gates"></a>
<a id="the-lines"></a>
<a id="the-layout-dependency"></a>
<a id="the-est-cost-usd-line"></a>
<a id="est-cost-usd"></a>
<a id="the-price-table"></a>
<a id="what-kaizen-reports"></a>
<a id="kaizen"></a>
<a id="a-record-without-a-window-start"></a>
<a id="no-window-start"></a>
<a id="what-isnt-ported"></a>
[Reporting](cost-ledger-reporting.md): the `## Gates` lines, `est-cost-usd:` and the `/kaizen` report.

<a id="the-cost-comments"></a>
<a id="the-cost-records"></a>
<a id="non-overlap-per-session-state-and-attribution"></a>
<a id="non-overlap"></a>
<a id="concurrency-and-known-limits"></a>
<a id="one-repo-per-hook-and-explicit-projects"></a>
<a id="the-reconciler---sweep"></a>
<a id="the-reconciler-sweep"></a>
<a id="reconciler"></a>
<a id="running-it"></a>
<a id="what-a-record-shows"></a>
<a id="checks-that-the-comment-exists"></a>
<a id="reading-earlier-records-back"></a>
<a id="an-example"></a>
[Internals](cost-ledger-internals.md): cost comments, non-overlap, concurrency, the reconciler and checks.
