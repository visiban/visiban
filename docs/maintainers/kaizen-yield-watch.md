# Find the CI gates that have stopped finding anything
<a id="kaizen-yield-watch"></a>

A scheduled job counts consecutive `0 findings` runs per gate and diff shape, and reports gates that hit 10 in a row (the yield watch, #1144).

`/kaizen` (#1094) reads the MR `## Gates` ledger and computes per-gate yield, but only when someone remembers to run it. This is the same problem the memory-discipline rules describe: a signal that only has value if someone remembers to read it. The watch makes it continuous.

**Watch out:** It changes nothing on its own. It never edits `CLAUDE.md` or the fast-path table; that stays a reviewed change.

[Kaizen fast-path proposal](kaizen-fastpath-proposal.md) (#1145) turns this state into a proposed table diff with cited evidence for that review.

<a id="running-it"></a>

```bash
python3 scripts/kaizen_yield_watch.py                              # report only
python3 scripts/kaizen_yield_watch.py --write-state /tmp/s.json   # also emit new state
python3 scripts/kaizen_yield_watch.py --input mrs.json            # offline
python3 scripts/kaizen_yield_watch.py --self-test                 # gate self-test (#1093)
```

## What it counts

For each **gate** and **diff shape** it tracks the current streak of consecutive runs that reported `0 findings`.

| Ledger outcome | Effect |
|---|---|
| `N findings`, N > 0 | run; resets the streak |
| `0 findings` | run; streak + 1 |
| `n/a (...)` | gate didn't apply; ignored |
| `skipped (...)` | compliance signal; ignored (never conflated with `0 findings`) |
| prose / deliverable outcome | no yield information; ignored |

- **Never tracked:** `changelog`, `docs-writer`, and `test-scaffold` are deliverable gates. The ledger grammar is the one in `scripts/kaizen_gate_ledger.py`, which this script imports.
- **Threshold: 10 consecutive 0-finding runs.** This reuses `/kaizen`'s `MIN_RUNS_FOR_VERDICT`. `/kaizen` states no *consecutive* rule and has no diff-shape dimension (it computes per-gate totals over a window), so "consecutive" and "shape" are defined here.
- **Diff shape** is the MR source-branch prefix: `feat`, `fix`, `docs`, `chore`, or `other`. These mirror the rows of the fast-path table and come from the API without fetching diffs. Zeros are never pooled across shapes.

## Where the count lives

`.claude/kaizen-yield-state.json`, committed, like `backend/schemathesis-baseline.json`. CI cache and artifacts expire; a committed file is reviewable and survives.

- Each run folds in only MRs merged after the file's `(last_merged_at, last_iid)` watermark, so re-running against an unchanged file never double counts.
- The job uses the file as its baseline and uploads the updated state as an artifact. Commit it in a chore MR to advance the baseline.
- If nobody does, each run reads more pages, and the committed copy gives old streaks.

**Role of the committed copy (settled in #2686).**

It is the live *baseline*, not a seed: `kaizen_yield_watch.py` reads it by default (`--state`, `DEFAULT_STATE`), as does `kaizen_fastpath_proposal.py`, and `scripts/tests/kaizen_yield_watch.test.sh` validates its shape, so it must not be deleted. Read the job artifact, not the committed copy, for current streaks.

<a id="refreshing"></a>

**Refresh it** at each dot-release close, or sooner when `kaizen_fastpath_proposal.py` warns that the watermark is over 30 days old:

1. Download the `kaizen-yield-state.json` artifact from the latest scheduled `kaizen-yield-watch` job.
2. Copy it over `.claude/kaizen-yield-state.json` and commit it in a chore MR.

A partial run writes no artifact, so any artifact that exists is safe to commit (#2688). The refresh is manual on purpose: a scheduled job that opens the MR would need a stored token with write access to the repository, for a file that only needs to move a few times per release.

## Partial runs

The script pages through merged MRs updated since the watermark until it reaches the last page. When it cannot (a GitLab API error, the 100-page runaway bound, or an unexpected error), it exits **3**: nothing is folded, filed or written. The job sets `allow_failure: exit_codes: 3`, so a partial run shows as a warning rather than a pass, and any other failure (such as the self-test) turns the job red. Raise `--max-pages` if the bound is ever the cause.

## Argument validation

The kaizen scripts reject malformed arguments up front (#1377):

- `--window` must be an integer from 1 to 100 (GitLab's `per_page` cap).
- `--project` must be a plain `group/project` path (letters, digits, `_`, `.`, `-`; no leading `-`, no `.`/`..` segments); argparse rejects a malformed value (exit 2). `kaizen_gate_ledger.py` is stricter: when it fetches from GitLab (not with `--input`), it accepts only `visiban/visiban` (the default) or `visiban/visiban-enterprise` and exits 1 for anything else.
- File-path arguments (`--input`, `--state`, `--declined`, `--write-state`) must resolve under the repository, the current directory, or the temp directory, through `scripts/_paths.py`. A path that escapes (via `..` or a symlink) exits non-zero. A bad `--declined` path is never treated as "nothing declined".

See [CI gate scripts and path containment](../development/ci-gates.md#path-containment-for-cli-arguments) for the shared helper.

## Scheduled job

`kaizen-yield-watch` runs only in scheduled pipelines that set `KAIZEN_YIELD_WATCH=true`, which the consolidated Nightly schedule does (#1383; see [Scheduled pipelines](../development/ci-gates-schedules.md#scheduled-pipelines)).

- **Why daily:** it's more often than needed, but it's one small job in a pipeline that runs anyway. A separate weekly schedule would spawn a whole extra full pipeline just for this report.
- **No double counting:** each run folds only MRs past the committed watermark.
- **Never blocks an MR:** the job runs only on a schedule. A failed merged-MR lookup is a [partial run](#partial-runs); a failed issue lookup or filing is only a warning.

## Auto-filing issues (opt-in)

Default is a dry run that prints what would be filed. To enable filing, set `KAIZEN_FILE_ISSUES=true` and a `KAIZEN_API_TOKEN` variable (project token, `api` scope) on the schedule.

- Each new candidate becomes one issue titled ``harness: narrow `<gate>` trigger on <shape> diffs (N consecutive 0-finding runs)``, with the evidence (streak, lifetime runs, recent MRs) attached.
- Filing is deduplicated against open issues with the same title.
- It skips gates recorded in `.claude/kaizen-declined.json`.
- A pair isn't re-raised until its streak breaks.
- Proposals narrow a gate's trigger; they never delete a gate.

## Tests

`bash scripts/tests/kaizen_yield_watch.test.sh` (no network). CI runs `--self-test` immediately before the real invocation.
