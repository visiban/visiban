# The weekly mutation testing job

Targets, shards, expected score, the 90% floor and maintainer steps for `backend-mutation`.

**Why it matters:** a score under the floor turns the scheduled pipeline red.

## Weekly CI job (`backend-mutation`)

Tracked in #1384, ported from TruePPM's `api:mutation` and `scheduler:mutation`.

- **When it runs:** on the Weekly mutation testing schedule only (`MUTATION_TEST=true`, never on an MR or a `main` push; it started on the Nightly schedule and moved to its own weekly one after a manual run measured the cost, see [Runner load](#runner-load)).
- **What it covers:** **every module with a manual [baseline](mutation-testing-baseline.md)**.
- **The gate:** the report job gates the **merged adjusted** score at **90%** (`MUTATION_MIN=0.90`). `backend-mutation-report` is blocking (`allow_failure: false`, #1384), so a score under the floor, or a run that wasn't measured, is a red job.
- **The shards:** the `backend-mutation` shards stay `allow_failure: true`: a failed or timed-out shard doesn't skip the report (it `needs:` the shards with `artifacts: true`), which then exits 2 for the missing stats file, so the verdict is the report's alone.

The job started as a one-module pilot on `boards/permissions.py` (!1176) and was widened to all baselined modules by #1384.

### Targets

The list lives in one place, `TARGETS` in `backend/mutmut_config.py`. Each target names its source file, the test files every mutant runs against, an optional class to restrict the run to, and its shard count.

Mutant counts are the `total` and excluded figures from the 2026-10-25 CI mutmut stats (pipeline 2986276266, main `fd859446e`); they were first enumerated with mutmut 2.5.1 on `main` at `e8be1a22f` (116 / 246 / 46 / 1780), and pragma-excluded mutants are never generated, so they are listed apart. Kill rates for that run, and what #1930 changed, are in [2026-10-25 run below the floor](mutation-testing-history.md#2026-10-25-run-below-the-floor-1930).

| Target | Code | Mutants scored | Excluded by pragma | Tests | Shards |
|---|---|---:|---:|---|---:|
| `permissions` | `boards/permissions.py` | 172 | 4 | the RBAC files, plus `test_swimlane_field_thresholds_2217` added by #3276 | 1 (3 until #3277) |
| `cards` | `boards/services/cards.py` | 374 | 0 | the 13 files of the 2026-10-09 whole-module re-measure (movement suites, view suites, both gap files) and the suites added since, last by #3276 | 11 (16 until #3277, 14 until #3276) |
| `card_movement` | `CardMovement` in `boards/models.py` only | 67 (70 before the #2517 pragmas) | 44 (41 before #2517) | the six movement-record files of the 2026-10-08 re-measure, plus `test_movement_mutation_gaps_2517` | 1 (2 until #3277) |
| `import_export` | `boards/views/import_export.py`, whole module | 1826 | 5 | 71 files (23 before #3277; the rest added by #3277 and #3283) | 37 (29 until #3277, 34 until #3276) |
| **Total** | | **2439** | **53** | | **50** |

**Yes, but:**

- **`permissions` tests:** #3276 added `test_swimlane_field_thresholds_2217` for the admin-only swimlane threshold redaction (#2217). The first five RBAC files are `test_rbac`, `test_rbac_boundaries`, `test_explicit_permissions`, `test_permissions_unit_mutation_gaps`, and `test_permissions_mutation_gaps_2517` for the #2212 card-detail extension registry, the admin-only event predicate and the #1075 absent-subject denial.
- **`import_export` tests:**
    - See [2026-12-20 run below the floor: import/export](mutation-testing-history.md#2026-12-20-run-below-the-floor-importexport-3277). The list starts with the nine of the head run (#1502), the remainder run's (#1484), and `test_import_csv_custom_fields` for the #1449 code.
    - `test_import_validators_mutation_gaps_2514` covers the JSON-import validators (#2514; exact-message and boundary tests that call the helpers directly, no database).
    - `test_export_mutation_gaps_2515` covers the export, CSV and Trello code (#2515; the #2515 pragmas, 9 lines, are not yet re-measured in the counts).
    - `test_import_json_mutation_gaps_2513` covers `_import_json` (#2513), and `test_import_dimensions_relations_mutation_gaps_2769` the dimension-plan and relation import helpers (#2769).
    - `test_import_entry_requirements_mutation_gaps_2768` covers the field-set and entry-requirement import helpers (#2768).
    - Last, because only a mutant every other file let through reaches them, are `test_import_history_attribution` and `test_import_export_schema_mutation_gaps` (#1930).
    - Also `test_import_export_mutation_gaps_2770` and `test_export_csv_stream_2585` for the #2770 survivors (kept ahead of the two slow schema files in the list).
    - `test_import_export_mutation_gaps_3283` (no database) and `test_import_export_mutation_gaps_3283_db` cover the survivors of the 2026-12-25 run and the 2026-12-27 run (#3277, #3283).

**#2514 (JSON-import validators).** The 214 survivors of the weekly run at `d05373ea` are killed by `test_import_validators_mutation_gaps_2514.py`, which calls the helpers directly. They were in the parent-name and lane-tier checks, `_json_skip_counts`, the `_*_error` checkers, `_validate_json_import_values`, `_block_reason_error` and `_imported_card_blocks`.

Three are proven equivalent and carry `# pragma: no mutate`: the two `0` defaults in the `gates_passed` bound (`max(..., 1)` floors them) and `open_entry = None` (`None` and `""` are both falsy at every use).

The `from_column`, `to_column`, `from_swimlane`, `to_swimlane` and `imported_from_username` entries in the deleted-history string-key tuples are killed only by a row that also has a bad timestamp, because the movement specs repeat the same message.

The `CardMovement` range is computed from the code on every run (`ast`, the class's first to last line), never written down, so it follows the class when `models.py` changes. The mutants outside the range are registered by mutmut, skipped by the hook, and left out of every count by the export (`--line-range`).

### Shard arithmetic

Per-mutant cost is almost all the time the target's tests take to reach their first failure (`-x`); a survivor costs a full pass. Measured 2026-10-09 on an 18-core laptop, SQLite, mutmut 2.5.1, one process per sample, `--reuse-db`:

| Target | One full test pass | Sample | Cost per mutant (local) | CI estimate (x2) |
|---|---:|---|---:|---:|
| `permissions` | 25 s | 2026-10-04 baseline (loaded laptop) | ~25 s | ~30 s (the 2026-10-04 figure was taken under load) |
| `cards` | 78 s | 12 mutants, 376 s with a 78 s baseline | ~25 s | ~50 s (**measured in CI 2026-10-18: ~65-95 s**, see below) |
| `card_movement` | 35 s | shard 1 of 2 through the CI driver: 15 mutants, 332 s with a 35 s baseline | ~20 s | ~40 s |
| `import_export` | 65 s (21 s on local SQLite before #3277, about 50 s with the extended test list; see [2026-12-20 run below the floor](mutation-testing-history.md#2026-12-20-run-below-the-floor-importexport-3277)) | 25 mutants, 480 s with a 65 s baseline (measured before the list was extended) | ~17 s (before the extension) | ~33 s (before the extension) |

CI is assumed twice as slow as the laptop (shared self-hosted runners, PostgreSQL instead of in-memory SQLite).

A target's mutants are dealt round-robin over its shards, so shard sizes differ by at most one mutant (a split by `line_index % N`, used at first, left the fullest `import_export` shard with 75 mutants against an average of 54, because mutants cluster on a few lines). `python mutmut_config.py targets` prints the current sizes. Each shard is sized to about 30 minutes of mutants.

**Original sizing (2026-10-10, estimates; superseded by #1818):**

| Target | Mutants x CI cost | Shards | Mutants per shard | Slowest shard |
|---|---:|---:|---:|---:|
| `permissions` | 116 x 30 s = 58 min | 2 | 58 | ~29 min |
| `cards` | 246 x 50 s = 205 min | 7 | 35-36 | ~30 min |
| `card_movement` | 46 x 40 s = 31 min | 2 | 23 | ~15 min |
| `import_export` | 1780 x 33 s = 979 min | 33 | 53-54 | ~30 min |

**Re-derived from the 2026-10-18 scheduled run (#1818).** That run (pipeline 2960067085, main `6d440fb22`) timed out five shards at 60 minutes: four `cards` jobs (3/44, 4/44, 6/44, 9/44) and one `import_export` job (14/44, one hanging mutant).

`cards.py` had grown to 361 mutants and measured ~65-95 s each in CI (not ~50 s); the job durations were:

| Target | Shards then | Mutants per shard then | Job wall time per shard (incl. ~5 min setup) |
|---|---:|---:|---|
| `permissions` | 2 | 74 | 45 m, 49 m |
| `cards` | 7 | ~52 | 60 m (timeout), 60 m (timeout), 43 m, 60 m (timeout), 40 m, 54 m, 60 m (timeout) |
| `card_movement` | 2 | 23 | 9 m, 28 m |
| `import_export` | 33 | 54-55 | 31 jobs 19-41 m, one 59.9 m (job 15/44, also a hanging mutant), one 60 m (job 14/44, timeout, a hanging mutant) |

Jobs 4/44 and 9/44 (`cards`) each finished only 35 of their ~52 assigned mutants (28 killed, 7 survived) before the 60 minute kill. The timed-out jobs' stats files were written but never uploaded, so the report exited 2 ("expected 7 shard stats files, got 3"), as designed.

The new split, sized from those measurements:

| Target | Mutants x measured CI cost | Shards | Mutants per shard | Expected shard |
|---|---:|---:|---:|---:|
| `permissions` | 148 x ~37 s = 91 min (measured 36-39 s per mutant) | 3 | 49-50 | ~30 min |
| `cards` | 361 x ~80 s = 481 min | 16 | 22-23 | ~30 min |
| `card_movement` | 48 x ~65 s = 52 min (job 11/44: 24 mutants in ~26 min) | 2 | 24 | ~26 min (9 m and 28 m jobs measured) |
| `import_export` | 1786 x ~25 s = 744 min | 29 | 61-62 | ~26 min average at sizing. |

**Re-split after the 2026-12-25 run (#3276).** 13 of the 34 `import_export` shards ran out of the 140 minute run budget (see [2026-12-25 run](mutation-testing-history.md#2026-12-25-run-above-the-floor-not-fully-measured)). Three shards moved from `cards` to `import_export`, and the budget and the job timeout each rose by 15 minutes:

| Target | Mutants (2026-12-25) | Shards | Mutants per shard | Slowest shard |
|---|---:|---:|---:|---|
| `permissions` | 237 | 1 | 237 | not re-estimated |
| `cards` | 990 | 11 (was 14) | 90 | about 125 min (98 min measured for 70-71 mutants) |
| `card_movement` | 78 | 1 | 78 | not re-estimated |
| `import_export` | 4419 | 37 (was 34) | 119-120 | see below |

`RUN_BUDGET_S` is 155 minutes and `timeout:` is `180m`. That is about 1.2x the time per `import_export` mutant. It is enough for the shards that missed by up to about 18 mutants, and not by itself for the three worst. It has not been measured; the next run at a quiet hour is the proof. 3 hours is the limit on GitLab's shared runners, so the timeout cannot rise again.

**Yes, but:**

- **`import_export`, observed since the re-shard:** shards 35/50 and 36/50 are the slowest in every run, at 69.1 min (2026-10-25), 82.1 min (2026-10-28) and 66.9 min (2026-11-01) against the former `timeout: 90m`, i.e. as little as about 8 minutes of headroom.
- **`import_export`, timeout:** both near-60 m jobs of 2026-10-18 (14/44, 15/44) held a hanging mutant, which is the evidence for a long timeout. `timeout` was raised to `150m` (#2111).

Each job spends about 5 minutes on setup on top of the mutants: services, `pip install` of the backend and test requirements, and mutmut's baseline test run (up to ~2.5 min for `cards` at the CI estimate).

- **Original estimate:** the slowest job at about 35 minutes with `timeout: 60m` (1.7x headroom). The 2026-10-10 sizing was an estimate; the 2026-10-18 run is the first measurement that exceeded it, and showed it was too low for `cards`.
- **Now:** the 50 jobs of 2026-12-25 averaged 105 minutes including setup (87.7 runner-hours in all, on runners shared with merge request pipelines), and `timeout` is `180m` (`165m` from #3277 until #3276, `150m` from #2111, `90m` before that).
- **Survivors** cost a full test pass instead of a pass to the first failure. At a 3 to 4% survivor rate that adds about a minute to a shard.
- **A shard that times out** makes the report exit 2 (not measured), never a smaller score.
- **Why the timeout, not more shards:** the default response to long shards is to raise that target's count (and `parallel:`), but the shard cap is now fully used (below). So the timeout was raised from 60m to 90m (#1818), then to 150m (#2111: the slowest shard reached 82.1 min, about 8 minutes under 90m). mutmut lets a single mutant run 10x the baseline, so one hanging mutant costs minutes that no split can remove, and only timeout headroom absorbs it.
- **The 180 minute `timeout:`** (150 minutes when this was checked) deliberately exceeds the project's 60 minute default job timeout. As of 2026-10-21 no runner caps it (all seven project runners have no maximum timeout, and GitLab SaaS shared runners allow up to 3 hours).
- **Why #2111 raised the timeout instead of rebalancing:** the dealing is round-robin, so every `import_export` shard has 61-62 mutants and the same expected cost.

    Shards 35/50 and 36/50 (`import_export` shards 14 and 15) are slow because of which mutants land on them (slow or hanging ones), not their count, and there is no per-mutant timing to deal them apart. Moving one shard from another target would cut `import_export` shards by about 3%, which is noise against a 55 to 82 minute spread.

    The 150m timeout leaves about 68 minutes over the worst observed shard and stays inside the 3 hour SaaS limit; a hung shard now burns up to 150 runner-minutes before it is killed. If a later run still goes near it, record per-mutant durations first and deal by cost.
- **If shards run long again** there's no room to add shards. Move the slowest target's tests or mutants, or revisit the cap, instead.

The shard total is capped at 50: `backend-mutation-report` `needs:` every shard, and GitLab allows a job to need at most 50 jobs. `mutmut_config.py self-test` fails the MR if the total goes over (50 now: at the cap, with no room left to add a shard).

#### Runner load

The run costs about 1270 runner-minutes of mutants plus about 220 of setup (44 x 5, at the then 44 shards) by the estimate, roughly 25 runner-hours.

**Measured** on 2026-10-10 (a manual play of the mutation schedule, pipeline 2933313351, all 44 shards and the report green):

- The 44 shards (the count at that time) took 1181 runner-minutes in total, between 6.5 and 39.5 minutes each (mean 26.8) on five self-hosted runners, and the whole 100-job pipeline took 1 h 17 min wall clock.
- The estimate was therefore about 20 percent high, and the slowest shard (39.5 min) is well under `timeout: 60m`.
- The report job printed a merged adjusted score of 96.1% (raw 94.6%; `import_export` 95.6%, `cards` 96.7%), above the 90% floor.

**Re-measured** on the scheduled run of 2026-10-18 (pipeline 2960067085, main `6d440fb22`): the pipeline succeeded overall with 6 allow-failure warnings, all one cause, five shards hitting `timeout: 60m` (see Shard arithmetic).

The 44 shards at the old 7 / 33 split therefore no longer fit; #1818 moved to 50 shards and `timeout: 90m`. Expected cost is about 26-29 runner-hours: 1368 mutant-minutes from the table above (91 + 481 + 52 + 744) plus 50 x 5 minutes of setup is ~27 hours, and 50 x ~35 min is ~29 hours. Not yet measured, the next scheduled run will say.

That is too much to share a night with the other scheduled jobs, so mutation testing has its own **Weekly mutation testing** schedule (4485984, `MUTATION_TEST=true`, Sundays 01:45 `America/New_York`) and the Nightly schedule no longer carries the variable.

- A scheduled pipeline on `main` runs the whole pipeline, so each weekly run also runs the ordinary `main` jobs. The Nightly jobs (the schedule-gated scans and the deep fuzz) stay on the Nightly schedule.
- The schedules sit in the 00:00 to 07:00 ET window, slotted so that no two scheduled pipelines overlap, the TruePPM project's included, so the runners they share aren't asked for two heavy runs at once. See [Scheduled CI pipelines](ci-gates-schedules.md) for the full schedule table.
- The jobs carry no `tags:`. [CI runners](../maintainers/ci-runners.md) has no pin convention for heavy scheduled jobs (`nuc` is reserved for the latency-sensitive load test, and pinning 50 jobs to two NUCs would only lengthen the queue), so like every untagged job they can be picked up by a GitLab SaaS runner if one is available to the project.
- `schedule-config-check` needs `MUTATION_TEST=true` on whichever schedule runs the job.

`--reuse-db` keeps pytest-django from creating the PostgreSQL test database and replaying every migration for each mutant. The schema comes from the migration files, which no mutant touches, so reusing it can't change a verdict.

### Expected score

From the manual baselines (SQLite; CI runs on PostgreSQL, so the first scheduled run may differ):

| Target | Killed / scored (adjusted) | Raw (pragma'd counted as not detected) | Source |
|---|---:|---:|---|
| `permissions` | 116 / 116 (100%) | 116 / 120 (96.7%) | 2026-10-09 re-measure |
| `cards` | 238 / 246 (96.7%) | 238 / 246 (96.7%) | 2026-10-09 re-measure |
| `card_movement` | 46 / 46 (100%) | 46 / 73 (63.0%) | 2026-10-08 re-measure |
| `import_export`, measured parts | 1576 / 1635 (96.4%) | 1576 / 1637 (96.3%) | head 1111 / 1145 (#1502, at `f898bf683`) plus remainder 465 / 490 (#1484, the 2 pragma'd 403 mutants removed) |
| **Merged, measured parts** | **1976 / 2043 (96.7%)** | **1976 / 2076 (95.2%)** | |

About 145 `import_export` mutants (1780 now against 1635 measured) belong to code added after those runs, mostly #1449's custom-field CSV helpers, and are unmeasured (#1546).

- Even if every one of them survived, the merged adjusted score would be 1976 / 2188 = 90.3% and the raw one 1976 / 2221 = 89.0%.
- So the 90% floor holds on the baseline without marking the 32 documented `import_export` equivalents (#1544), which are counted as survivors in all of the figures above.
- Two conventions can move the CI number down a little: the checker counts `suspicious` mutants as not detected (the head run counted its 6 as killed), and a mutant that only a PostgreSQL test can kill, or that only SQLite hides, can go either way.

### How it works

- `python mutmut_config.py run` (from `backend/`) is the whole job script. It:
    - maps `CI_NODE_INDEX` of `CI_NODE_TOTAL` to one (target, shard)
    - refuses to run (exit 2) if `CI_NODE_TOTAL` isn't the sum of the shard counts
    - runs `mutmut run --paths-to-mutate <file> --runner "<python> -m pytest -x ... <test files>"`
    - prints `mutmut results`
    - exports `mutmut-stats-<index>.json` with `check_mutation_score.py --export-cache --target <name> [--line-range LO:HI]`
- Shard k of N of a target mutates the target's mutants whose ordinal, in (line, index) order, is k modulo N; the hook enumerates them with mutmut once per process.
- `python3 backend/mutmut_config.py self-test --ci-file .gitlab-ci.yml` runs in `mutation-score-selftest` (member of `lint-selftests-python`) on every MR that touches backend Python or the CI file. A renamed test file fails the MR that renames it, not a night later. It checks that:
    - every source file, test file and class in `TARGETS` exists
    - a class target's computed range equals the class's span read independently from the text
    - the hook's decision, run for every shard, runs each in-range mutant exactly once and nothing outside the range
    - shard sizes differ by at most one
    - the shard total does not exceed 50
    - `parallel:` on `backend-mutation` equals the shard total
- mutmut is installed **inside the job** with `pip install "mutmut==2.5.1"`. It stays out of `requirements*.txt`. Bumping the pin changes the mutants generated and so moves the score; bump it on purpose and re-baseline.

    `backend/setup.cfg` `[mutmut]` now holds only `tests_dir`; the driver passes the path and runner explicitly.
- mutmut 2.5.1 has no `export-cicd-stats` command (that's 3.x), so `--export-cache` reads `.mutmut-cache` instead. It counts only the mutants mutmut generates for the file (inside the line range, for `card_movement`):
  - a generated mutant with no cache row is `untested` (so the run isn't measured);
  - a cache row that's no generated mutant is a **phantom**, dropped and reported as `phantom`. A phantom is never run, so it's always `untested`;
  - a non-generated row with a verdict (killed, survived, timeout, suspicious, skipped) means the cache doesn't match the code, and the export exits 2 rather than guess.
  - **Where phantoms come from:** mutmut 2.5.1 makes one whenever two lines have the same text and both carry mutants (two closing `    )` lines, for example). Its status lookup is keyed by line text, so it files the later line's mutant under the earlier line, as a row that's never run.
  - That is the "extra untested mutant" the 2026-10-08 and 2026-10-09 re-measures couldn't explain (`permissions.py` line 316, `import_export.py` line 422). The real mutant is still run and scored correctly. Without the filter every weekly run would be "unfinished".
- `backend-mutation-report` groups the stats files by target.
    - `--expect-shards` gets `permissions=1,cards=11,...` from `python3 backend/mutmut_config.py expect-shards`; a missing shard, a missing target or an unexpected one is exit 2.
    - Within a target, every shard registers the whole target's mutants (other shards' lines as `skipped`), so every shard's `total` must be equal and the shards' non-skipped mutants must add up to exactly that total; otherwise exit 2.
    - The targets are then summed (each target's `total`, `excluded` and `phantom` once) into the merged score, which `MUTATION_MIN` gates. The log prints one line per target first, and names any target under the floor on its own (not gated).
- The artifact `mutmut-cicd-stats.json` (30 days) has the merged counts and `score_adjusted` / `score_raw` at the top level, and `targets.<name>` with each target's counts and scores.
    - On exit 2 it's still written, with a `not_measured` key giving the reason. A floor configuration error (for example `MUTATION_MIN=90`) exits 2 before anything is read, so no merged file is written for that run.
    - Every stats and cache path the script reads or writes goes through the shared `scripts/_paths.py` containment helper (`resolve_within(cli_roots(), path)`, #1377): it must resolve under the repo checkout, the working directory or the system temp directory, or the script prints `CONFIG ERROR` and exits 2.
- Dependency review for mutmut 2.5.1: BSD-3-Clause; dependencies click (BSD-3), glob2 (BSD), parso (MIT), pony (Apache-2.0), junit-xml (MIT), toml (MIT); no OSV advisories for any of them on 2026-10-04. 2.x rather than 3.x because 3.x copies the tree into a sandbox (needs `also_copy` bookkeeping for every file the suite reads), which doesn't suit a Django suite.

### A dead mutant worker no longer hangs the shard (#2925)

On 2026-12-06 (pipeline 3160237021) `backend-mutation 29/50` (`import_export`) hit `timeout: 150m` and the report exited 2 (28 of 29 stats files).

72 minutes in, mutmut 2.5.1's `check_mutants` worker (a spawned `multiprocessing` process) died with `sqlite3.OperationalError: database is locked` while reading `.mutmut-cache` (pony's default 5 s busy timeout; the parent writes verdicts to the same file).

`check_mutants` still sends `end` from a `finally`, so the parent normally returns; the hang was most likely at interpreter exit (the queue's feeder thread blocked on a full pipe whose reader is dead), and it lasted until GitLab killed the job, so the export never ran. With few mutants queued the parent instead exits cleanly with mutants untested. This reading comes from the mutmut 2.5.1 source, not from a reproduction.

`python mutmut_config.py run` now supervises `mutmut run` (`run_supervised`, stdlib only):

- It starts mutmut in its own process group and polls every 10 s. Once it has seen a mutant worker (a descendant whose command line holds `spawn_main`), a worker that stays gone for 3 minutes while mutmut is alive means the run is wedged.

    The whole group is killed (SIGTERM, then SIGKILL) and `mutmut run` is started again with the same arguments, at most twice. The process table comes from `/proc` (the CI image has no `ps`), with `ps` as the fallback elsewhere.

    mutmut mutates the target in place and moves `<file>.bak` back only in a `finally` a kill skips, so after a kill the driver moves the `.bak` back over the source before re-running or exporting. What happens to the `.bak` depends on what it holds:

    - A non-empty `.bak` that is a strict prefix of the source on disk (a kill inside mutmut's `.bak` write, which happens before the mutant is written, so the source still holds the original) is dropped and the source kept; this needs no git, which the CI image lacks (#2948).
    - Otherwise, with git, an empty or truncated `.bak` (a strict prefix of the file at HEAD) is dropped and the source is replaced by the git HEAD blob, and any other `.bak` is moved back over the source.
    - Without git, an empty `.bak` is left in place and the source is left as it is (nothing is unlinked or restored).

    Every target must end with a newline, which `self-test` checks, because mutmut never adds text after the final newline and so no mutant can extend the original.
- mutmut resumes from `.mutmut-cache`: a killed mutant keeps its verdict, any other verdict is kept while the tests hash is unchanged, and the rest are `untested` and run again. Checked mutants are not redone, only the baseline test run and the unfinished mutants.
- All attempts share a 155 minute budget (`MUTATION_RUN_BUDGET_S` overrides it; it was 125 until #3277 and 140 until #3276), so a stuck run is killed well before the job's 180 minutes (150 until #3277, 165 until #3276). After the last attempt, or the budget, the driver still runs `mutmut results` and the export. A mutant that never got a verdict is `untested`, the export exits 2 and the report says not measured; nothing is ever counted as killed.
- The log lines start with `SUPERVISOR:`. The self-test (`mutmut_config.py self-test`) exercises the supervisor with a fake command, no mutmut needed.

A run that exits cleanly is checked too: if the cache still lists mutants of this shard as `untested` (counted the way the export counts them), it is re-run, within the same two retries and 155 minute budget. A run that makes no progress while its worker is alive (a mutant stuck in a test) is not detected; only the 155 minute budget bounds it.

### The floor (decision, #1384)

`MUTATION_MIN=0.90`, set on `backend-mutation-report`, applied to the merged adjusted score over all four targets.

- The maintainer chose 90% up front. That overrides the earlier plan on #1384 of reading the floor off a week of observed nightly scores. The floor is not read off the runs; whether the observation requirement was met is stated in [Observed scores](#observed-scores-1384).
- The baseline arithmetic above puts the expected score several points above it.
- The floor is a fraction (`0.90`, never `90`) and is never set to `0` as a placeholder.

### Observed scores (#1384)

The six pipelines of the Weekly mutation testing schedule (4485984) before the report became blocking, read from the `backend-mutation-report` job logs. All six report `source: schedule` on the GitLab API.

Two of them (2026-10-21 and 2026-10-28) ran on a Wednesday, not on the Sunday 06:00 ET cron of the time, so the schedule appears to have been played by hand on those days; the API does not mark that. The evidence is the weekday and the creation times (19:10 and 17:34 UTC, against about 10:07 to 11:07 UTC for the cron runs).

| Date | Pipeline / report job | Main | Shards | Result | Merged adjusted (raw) | Survived |
|---|---|---|---|---|---|---|
| 2026-10-11 (Sun) | 2935582754 / 17092072195 | `8d6b349e5` | 44, all passed | OK | 95.6% (94.2%) | 98 |
| 2026-10-18 (Sun) | 2960067085 / 17263987454 | `6d440fb22` | 39 of 44 passed, 5 failed `job_execution_timeout` | exit 2, not measured | 93.9% (92.3%), not a score: 3 of 7 `cards` shards arrived | 127 |
| 2026-10-21 (Wed) | 2973506543 / 17360636794 | `1346046b8` | 49 of 50 passed; shard 35/50 canceled externally, its retry `runner_interrupted` | exit 2, not measured | 91.5% (89.7%), not a score: 28 of 29 `import_export` shards arrived | 197 |
| 2026-10-25 (Sun) | 2986276266 / 17447016918 | `fd859446e` | 50 | exit 1, FAIL under the 90.0% floor | 89.8% (88.1%) | 248 |
| 2026-10-28 (Wed) | 3000496377 / 17549849301 | `8edd683df` | 50 | OK | 95.7% (93.8%) | 108 |
| 2026-11-01 (Sun) | 3014353120 / 17643226088 | `f2450ab9f` | 50 | OK | 95.7% (93.8%) | 108 |

The 2026-10-11 run was on the original 44 shards; the re-shard to 50 (!1498) came after the 2026-10-18 timeouts.

- **Tally.** Two of the six were not measured (2026-10-18, five shards hit the 60 minute timeout, which the re-shard to 50 and a longer `timeout: 90m` (!1498) addressed; 2026-10-21, a canceled shard and an interrupted retry), one was a real miss (2026-10-25) and three were clean (2026-10-11, 2026-10-28, 2026-11-01).
- **2026-10-21 was not measured, in two halves.** The first attempt of shard 35 of 50 (job 17360636778) ran 66.8 minutes and was "canceled externally (UI, API)" with 217 mutants untested; who or what canceled it is not recorded in the log, so the reason is unknown.

    Its retry (job 17362908118) failed with `runner_interrupted` after 30.7 minutes. So the report found 28 of the 29 expected `import_export` shard files and exited 2 rather than summing a smaller run. The merged number it printed is not a score.
- **2026-10-25 was a real miss.** The merged adjusted score was under the floor, and `permissions` (72.1%), `cards` (87.2%) and `card_movement` (77.1%) were each under 90% on their own. The cause and the fix are in [2026-10-25 run below the floor (#1930)](mutation-testing-history.md#2026-10-25-run-below-the-floor-1930).
- **Why it moved from 89.8% to 95.7% by 2026-10-28.** #1930 and #1931 merged on 2026-10-25, after that run started (09:59 and 12:37 EDT, against a pipeline created at 10:07 UTC), and they added killing tests. The per-target lines show survivors becoming kills, not mutants leaving the count:
    - `permissions` went from 124 killed of 172 scored (48 survivors) to 172 of 172, the same denominator.
    - `cards` went from 48 survivors to 2, and `import_export` from 136 to 106.
    - `cards` scored 374 then 395 mutants and `import_export` 1826 then 1857, which is code merged in between (not itemized here) and new pragma exclusions (`excluded` 47 to 50, the three `flat=True` pragmas in `cards.py` from #1931), so `skipped` (other shards' lines) also grew, from 57152 to 58335.
    - `card_movement` was unchanged in count and went from 54 to 70 killed, again with no change in its 41 excluded.

    Nothing indicates a dropped shard or target: the report checks every expected shard and target and exits 2 otherwise.
- **The observation requirement was not met.** The plan on #1384 was a week of scheduled runs without infrastructure failures.

    The six runs contain two that were not measured (2026-10-18, 2026-10-21) and one under the floor (2026-10-25); the last two runs (2026-10-28, 2026-11-01) are clean and span four days. The report was made blocking anyway, on the owner's decision to flip now and keep #1384 open; no waiver of the requirement is recorded. The 90% floor is the maintainer's choice rather than a value derived from these runs.
- **What a red means now.** On the Weekly mutation testing schedule, a red `backend-mutation-report` is one of two things:
    - **Exit 1:** the merged adjusted score is under 90%. Read the per-target lines, find the module that moved and triage its survivors.
    - **Exit 2:** not measured: a shard died or timed out, as on 2026-10-21, or a stats file is missing. Exit 2 is not a score.

    Re-run the schedule once; if it repeats, the shard that died is in the failed-jobs list. A runner interruption on one of the 50 shards now makes the weekly pipeline red where it used to be yellow, and the slowest shards are close to their timeout (#2111).
- **The last two clean runs scored 95.7%**, 5.7 points above the floor, with 108 survivors: 106 in `import_export` and 2 in `cards` (shards 18/50 and 19/50 in the 2026-11-01 run; not yet named or triaged). Survivor triage (plan item 5) status:
    - `permissions` and `card_movement` have 0 survivors in both clean runs.
    - `cards` is open: #1931's 369 of 369 was a local SQLite run, and CI still shows 2.
    - `import_export` is open: of its head survivors, 32 are equivalent or redundant and 2 are killable with a PostgreSQL test (#1545); #1544 (marking the 32) and #1546 (the custom-column CSV helpers #1449 added) are open.
    - `import_export` also grew from 1826 to 1857 mutants and its survivors reached 106 where #1930 projected 88, and no open issue covers that growth. That remainder stays on #1384.

### Maintainer steps and what comes next

1. Done: the **Weekly mutation testing** schedule (4485984, Sundays 01:45 ET) carries `MUTATION_TEST=true`, and `MUTATION_TEST` is no longer on the Nightly schedule (4176726) nor in `SCHEDULE_AUDIT_ACCEPTED_GAPS` (the list is empty).

    It was first proven by a manual play of the schedule on 2026-10-10: all 44 shards and the report passed, merged adjusted score 96.1%. The Nightly run at 05:06 UTC that day, before the nightly-targets MR had merged, ran `main`'s old 4-shard `permissions.py` pilot, whose report exits 2 (not measured) on the mutmut phantom row described above; that was expected and ended when the MR merged.
2. Observation (runs recorded in [Observed scores](#observed-scores-1384); the requirement of a week without infrastructure failures was not met): read each scheduled run's `backend-mutation-report` log (per-target lines and the merged score) and the shard durations.

    Resize shards in `TARGETS` (and `parallel:`) if any shard runs near the timeout. That rule has fired: the slowest shards were 66.8 min (canceled, 2026-10-21), 69.1 (2026-10-25), 82.1 (2026-10-28) and 66.9 (2026-11-01) against the then `timeout: 90m`; #2111 raised it to `150m` rather than resizing (see Shard arithmetic). The slowest shard in the manual run was 39.5 min.
3. Done: `backend-mutation-report` is `allow_failure: false` (#1384); the shard jobs keep `allow_failure: true`, since the report already judges them. The observed scores are recorded in [Observed scores](#observed-scores-1384) above.
4. Triage survivors as described in [How to read the results](mutation-testing.md#how-to-read-the-results).
