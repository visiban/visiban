# Which tests would notice a broken line
<a id="mutation-testing-baseline"></a>

These pages record the manual mutation-testing baseline on the backend modules 1.2 changes the most. The weekly `backend-mutation` CI job runs those modules and reports the merged adjusted score against a 90% floor; its report job is blocking (`allow_failure: false`, #1384), so a score under the floor, or a run that wasn't measured, turns that schedule's pipeline red.

Line coverage says a line ran. Mutation testing says whether a test would notice if the line were wrong.

**How it works:** A tool makes one small change at a time (flip `==` to `!=`, change a string, replace a value with `None`), runs the tests, and counts the change as **killed** if a test fails or **survived** if every test still passes. The kill rate is `killed / (killed + survived)`.

!!! note "Baseline is manual; a weekly CI job also runs"
    The [baseline numbers](mutation-testing-baseline.md) are a **manual** baseline on the backend modules that 1.2 changes the most (movement record, RBAC, import/export).

    Since #1384 a CI job, `backend-mutation`, runs every one of these modules on the Weekly mutation testing schedule (Sundays, 01:45 ET), publishes a score artifact and gates the merged score at 90%. Its report job, `backend-mutation-report`, is blocking (`allow_failure: false`, #1384); the shard jobs stay `allow_failure: true` because the report judges them. See [Weekly CI job](mutation-testing-ci-job.md#weekly-ci-job-backend-mutation).

## What was measured

- **Tool:** [mutmut](https://github.com/boxed/mutmut) 2.5.1. Version 2.x is used on purpose: it runs `pytest` against the source tree in place, so `pytest-django` needs no changes. It's **not** in any `requirements*.txt` and must stay out of them.
- **Date and base:** 2026-10-04, on top of `main` at `25bcfdf1e`.
- **Database:** the isolated SQLite database from `backend/.env` (no PostgreSQL). Anything that's only observable on PostgreSQL, such as row locks, can't be killed by this setup.
- **Scope:** each module was mutated against its own test files only, not the whole suite.

| Area | Mutated code | Tests it ran against |
|---|---|---|
| Movement service | `boards/services/cards.py` | `test_card_services`, `test_card_move`, `test_card_archiving`, `test_card_mutation_hooks`, `test_card_edge_cases`; the #1454 re-measure of `update_card` adds `test_card_service_mutation_gaps` and, to find what view suites already kill, `test_views_cards`, `test_notifications`, `test_card_timeline`, `test_views_extra`, `test_board_events`, `test_security_fixes`, `test_movement_record_mutation_gaps` |
| Movement model | `CardMovement` in `boards/models.py` (lines 358-423 only) | same as above |
| RBAC | `boards/permissions.py` | `test_rbac`, `test_rbac_boundaries`, `test_explicit_permissions` |
| Import/export | `boards/views/import_export.py` | `test_export`, `test_export_controls`, `test_export_edge_cases`, `test_import`, `test_moderator_export`; the "after" runs add `test_import_export_mutation_gaps` (#1453, extended by #1484); the head run (#1502) used nine files: `test_import_export_head_gaps`, `test_import_export_mutation_gaps`, `test_import`, `test_import_naming`, `test_import_options`, `test_import_user_scope`, `test_import_custom_fields`, `test_trello_import`, `test_import_json_value_validation` |

`CardMovement` has no methods, so mutmut only finds field and `Meta` arguments in it. To keep the run to that class, a `pre_mutation` hook skips every line outside its range (see below). Running mutmut on all of `boards/models.py` would have generated tens of thousands of mutants for no signal.

## How to reproduce

!!! warning "Always mutate a throwaway copy"
    mutmut rewrites the source file in place while it runs and restores it afterward. Don't run it in your working tree. If a run is killed, the tree can be left with a mutant applied.

Set up once. Keep the tool outside the repo:

```bash
# any directory outside the repo
pip install --target /tmp/mutmut-tools "mutmut==2.5.1"

# throwaway copy of the backend, with the project venv linked in
mkdir -p /tmp/mm/backend
rsync -a --exclude .venv --exclude __pycache__ --exclude '*.sqlite3' backend/ /tmp/mm/backend/
ln -sfn "$PWD/backend/.venv" /tmp/mm/backend/.venv
```

The copy keeps `backend/.env`, so it uses its own SQLite database.

### One module, one process

```bash
cd /tmp/mm/backend
PYTHONPATH=/tmp/mutmut-tools .venv/bin/python -m mutmut run \
  --paths-to-mutate boards/permissions.py \
  --tests-dir boards/tests/ \
  --runner ".venv/bin/python -m pytest -x -q -p no:cacheprovider \
    boards/tests/test_rbac.py boards/tests/test_rbac_boundaries.py boards/tests/test_explicit_permissions.py \
    boards/tests/test_permissions_unit_mutation_gaps.py"
```

- `-x` stops each mutant's test run at the first failure, which is what makes a kill cheap.
- These are the same four test files the weekly job runs for the `permissions` target (`TARGETS` in `backend/mutmut_config.py`; `python mutmut_config.py targets` prints every target's runner).
- mutmut 2.5.1 starts the runner without a shell, resolving the first word through the inherited `PATH`. The command above calls `.venv/bin/python` without activating the venv, so the runner names the venv interpreter too; a plain `python` would resolve to whatever is first on `PATH` (often none at all on macOS). The CI driver avoids this by naming its own interpreter in the runner.
- `--tests-dir` is required even though the runner lists its own files.
- Results are stored in `.mutmut-cache`. Delete it before changing the test list, or mutmut will reuse stale verdicts.

For the other modules, swap `--paths-to-mutate` and the test files using the table above.

### Restricting to one class

mutmut imports `mutmut_config.py` from the working directory automatically. The committed `backend/mutmut_config.py` is the CI hook.

- With `MUTATION_TARGET=card_movement` exported it already restricts the run to `CardMovement` (range computed from the code) and, unless `MUTATION_SHARD=k` is set, runs every mutant of that range (the CI driver sets `MUTATION_SHARD` per job).
- With no variables set it skips nothing.

The variant below is for an arbitrary range. To restrict a run to a line range, overwrite it **in the throwaway copy only**:

```python
# mutmut_config.py -- in the throwaway copy only; do not commit over the shard hook
import os

LO = int(os.environ.get("MM_LO", "0"))              # first line, 0-based
HI = int(os.environ.get("MM_HI", "1000000000"))     # last line, 0-based

def pre_mutation(context):
    if not (LO <= context.current_line_index <= HI):
        context.skip = True
```

Then export `MM_LO` and `MM_HI` and run with `--paths-to-mutate boards/models.py`. The old `MM_LO=357 MM_HI=423` for `CardMovement` is stale (the class now starts at 1-based line 551); `python mutmut_config.py targets` prints the current range.

### Parallel runs

mutmut 2.x is single-process. To use many cores, make N copies of the tree (each has its own SQLite file) and give each copy a share of the lines.

The committed hook already does this with `MUTATION_SHARDS=N MUTATION_SHARD=k`; to combine sharding with a line range, use this variant in the copies instead:

```python
# mutmut_config.py -- sharded variant
import os
SHARD, N = int(os.environ["MM_SHARD"]), int(os.environ["MM_N"])
LO = int(os.environ.get("MM_LO", "0"))
HI = int(os.environ.get("MM_HI", "1000000000"))

def pre_mutation(context):
    i = context.current_line_index
    if i < LO or i > HI or i % N != SHARD:
        context.skip = True
```

Run shard `k` of `N` in copy `k` with `MM_SHARD=k MM_N=N`, then add up the per-copy counts. Don't copy a result cache over a copy that's still running; aggregate in a separate directory. The baseline used `N=16`.

### Reproducing the `update_card` re-measure (#1454)

Measured against `main` at `ab38c4688`. The line range moves whenever `cards.py` changes, so re-derive it (`grep -n "^def update_card\|^def move_card" backend/boards/services/cards.py`) before reusing it: `update_card` was 0-based lines 492 to 696 (`MM_LO=492 MM_HI=696`) at that commit.

1. Make 8 throwaway copies as in [Parallel runs](#parallel-runs), each with the sharded variant of `mutmut_config.py` (`MM_N=8`, `MM_SHARD=0..7`, `MM_LO=492`, `MM_HI=696` fixed in the file or exported).
2. Baseline run, same runner as above with these test files: `test_card_services.py test_card_move.py test_card_archiving.py test_card_mutation_hooks.py test_card_edge_cases.py`. Result: 44 survivors.
3. Second run (delete `.mutmut-cache` first): the same files plus `test_views_cards.py test_notifications.py test_card_timeline.py test_views_extra.py test_board_events.py test_security_fixes.py test_movement_record_mutation_gaps.py`. Result: 19 survivors, so the view suites kill 25.
4. Third run: the second run's files plus `test_card_service_mutation_gaps.py`. Result: 1 survivor (#1511). With only the baseline files plus the new file, 4 survive, which is 40 of the 44 killed.

Sum the survivors over the 8 copies (`select count(*) from Mutant where status='bad_survived'` in each `.mutmut-cache`). Run `mutmut show` with `MM_SHARD` and `MM_N` exported, or the config import fails.

## Equivalent mutants and the score (#1503)

Some modules can't reach the target by tests alone. A survivor that no test can kill is an **equivalent mutant** (bucket two in [Survivor classification](mutation-testing-baseline.md#survivor-classification)).

Without a rule, a floor either demands brittle tests of Django `_meta` internals or sits permanently below target. The rule:

- **Two numbers per module.** The **adjusted** score leaves out the mutants proven equivalent. The **raw** score keeps them in the denominator, as not detected. Both are printed by `scripts/check_mutation_score.py` and both are in the `mutmut-cicd-stats.json` artifact (`score_adjusted`, `score_raw`, `excluded`), so an exclusion is always visible.
- **The floor gates the adjusted number.** `MUTATION_MIN` ([Weekly CI job](mutation-testing-ci-job.md#weekly-ci-job-backend-mutation)) is compared with the merged adjusted score. A low raw score is reported, never failed.
- **An exclusion is a comment in the source, with a reason.** Put `# pragma: no mutate -- <reason>` on the line. A pragma with no `-- <reason>` (at least 10 characters) is rejected by `python3 scripts/check_mutation_score.py --check-pragmas backend`, which the `mutation-score-selftest` (member of `lint-selftests-python`) CI job runs on every MR that touches backend Python.
- **A claim that SQLite cannot observe the mutant is excluded only with a PostgreSQL note.** That is a gap in the test setup, not a property of the code, so the reason must say that a PostgreSQL test could kill it (the checker rejects a reason that names SQLite but not PostgreSQL).

    The exception is a mutant for which a PostgreSQL test is already **planned or filed**: it isn't excluded and stays a survivor until that test lands. The `select_for_update` guards were that case (#1504, since merged: the guard conditions turned out to be killed on SQLite).

    One rule, three places: here, the triage question in [How to read the results](#how-to-read-the-results), and the checker.
- **"Schema constant guarded by `migration-check`" is its own category, not an equivalence claim.** A change to `max_length`, `blank`, `db_index` or `related_name` can be observable (a `blank` flip changes model validation and the admin change form; `max_length` changes the form field). It's excluded because CI `migration-check` fails on any drift from the migrations, which is a stronger guard than a test of Django `_meta`, not because no caller could see it. The pragma reason says `schema constant (migration-check)` for exactly this.
- **"Unobservable" means for any production input.** A reason claims the mutant can't change behavior for any input the running system can produce (a non-null FK, a setting that's always defined, a user that always has a username). It doesn't claim no test could reach the line: a stub user, an `override_settings` deletion or an in-memory card with `column=None` could execute it. Say which production invariant makes it equivalent, not that it's dead.
- **Hand-flipped guards are recorded, not pragma'd.** A guard that isn't a mutmut mutant (for example the sibling-row lock added by hand in `cards.py`, #1504) can't carry a pragma. If it survives a hand-flip on PostgreSQL and is equivalent by argument, list it by name in the module's survivor table as "proven equivalent by argument, not mutmut-excludable", cite the issue, and leave it out of both the raw and the adjusted numbers: it isn't in either denominator because mutmut never counted it.
- **Triage first.** An equivalence claim is only made after the three questions in [How to read the results](#how-to-read-the-results); the reason states the answer to the first one.

The [import/export survivor tables](mutation-testing-baseline.md#survivor-classification) keep their "Equivalent" rows unmarked. #1502 re-measured the head and left its 34 equivalent survivors unmarked too (most share a line with killed mutants); marking them, which splits those lines, is tracked in #1544. The weekly floor doesn't wait for it: the merged score clears 90% with them counted as survivors ([Expected score](mutation-testing-ci-job.md#expected-score)).

#### Second round (2026-12-21): the code the first round did not reach (#3277)

The export and import with files work (#2897) and the description image unmapping (#3268) add about 400 mutants that the first round did not measure, and their suites were not in the target's list. `test_import_archive.py`, `test_import_description_refs_3268.py`, `test_block_category_3020.py` and `test_swimlane_health_history.py` are now listed, with `test_import_export_mutation_gaps_3277_files.py` (exact messages, boundaries and counts of the with-files helpers and routes).

**Method.** Every mutant mutmut 2.5.1 generates on a line of `import_export.py` changed since `ebdeee035` (887 of 4210) was applied in one of 14 throwaway copies (SQLite) and run against the tests that a per-test coverage run shows reach its statement. Mutants on import-time lines ran against the whole list.

This is not a `mutmut run`: a test that kills only through state outside the mutated statement is not selected, and PostgreSQL could differ.

| Result on the 887 new-code mutants | Count |
|---|---|
| Killed | 825 |
| Survived | 34 |
| Not measured (the run used `-x` and stopped at `test_suppression_script_scans_the_registry`, which fails in the throwaway copy because it lacks `scripts/`; later tests never ran) | 28 |

The survivors are in `_import_json` (8), `_plan_import_files` (4), `_import_members` (3), `export` (3), `_validate_json_import_values` (2), `_imported_card_blocks` (2), `_imported_references` (2), `_import_archive` (2), `import_board` (2), `_import_csv` (2), `_attachment_export_entry` (1), `_default_team_error` (1), `_validate_import_board_settings` (1), `_export_archive` (1). They are not classified: none is claimed as equivalent, and none has a pragma.

**Projection, not a measurement.**

- Take the 12-06 kills (3005) as the only kills on the 3323 older mutants, and the 825 above on the new ones: `import_export` is 3830 of 4210 (91.0%).
- With the other targets as measured on 12-20 (permissions 202 of 213, cards 874 of 945, card_movement 78 of 78), merged is 4984 of 5446 = 91.5%, against a floor of 4902.
- The `cards` and `permissions` figures are from before #3276 (now on `main`).

The 91.5% is not a lower bound. The 12-06 run measured only 3277 mutants, fewer than the 3323 older ones, and at its commit `e686e8672` 77 listed mutants sit on lines changed since, so those kills may be counted twice.

Subtracting all 77 gives the pessimistic figure: `import_export` 3753 of 4210 (89.1%), merged 4907 of 5446 = 90.1%, which clears the floor of 4902 by only 5 mutants.

Older code was not re-run, so the floor counted as met only when the weekly run of 2026-12-27 said so, which it did (see [Third round](#third-round-2026-12-27-survivors-of-the-weekly-run-3283)). A run played by hand on 2026-12-25 scored 96.1%, 92.3% at worst, but 227 mutants had no verdict, so it did not exit cleanly (see [2026-12-25 run](mutation-testing-history.md#2026-12-25-run-above-the-floor-not-fully-measured)). It also had to show that the added suites fit the run budget, which #3276 raised from 140 to 155 minutes, and they did: no shard ran out of it.

#### Third round (2026-12-27): survivors of the weekly run (#3283)

The weekly run left 88 `import_export` survivors ([2026-12-27 run](mutation-testing-history.md#2026-12-27-run-above-the-floor-fully-measured)). 49 are on lines added since the 2026-12-06 run (compared with the module at `e686e8672`; a line that #2972 only moved counts as old).

38 of the 49 are killed, by tests added to `test_import_export_mutation_gaps_3283.py` and `test_import_export_mutation_gaps_3283_db.py`. Each was applied alone to the module and those two files were run with `-x` on SQLite.

The other 11 are proven equivalent. None has a pragma, because #3283 changes no application code. Line numbers are at `0ad5dcc0b`, the commit the run measured.

| Function | Line: mutant | Why no test can tell the difference |
|---|---|---|
| `_deleted_card_history_export` | 611: `when < first[uid]` to `<=` | the extra case assigns a timestamp equal to the one already stored, and reassigning a key keeps its place in the dictionary |
| `_plan_import_files` | 3768: fallback name `file` to `XXfileXX` | neither has an extension, so both map to no allowed type and the entry is counted as unsupported before the name is used |
| `_plan_import_files` | 3769: fallback type `application/octet-stream` | neither string is in `_ALLOWED_MIME_TYPES`, so the entry is skipped and the value is not used again |
| `_write_json_board` | 4636: `added` starts at 1 | `_import_members` has no early return and always assigns `counts["added"]` |
| `_write_json_board` | 4768: `and` to `or` on the attachment id | the id is validated as an integer or null. With `or`, a null id is stored under the key `None`, and `remap_attachment_refs` only looks up integers |
| `_json_export_text` | 5547: `opened = False` to `None` | only its truth value is read |
| `import_board` | 6117, 6118: file name and content type fallbacks | neither fallback matches the ZIP check, and both variables are assigned again or unused after it |
| `_import_archive` | 6164: `committed = False` to `None` | only its truth value is read |
| `export` | 7116: `"row"` tag in a dictionary key | only the number of keys and the values are read, and a tuple never equals a hash string |
| `_export_archive` | 7356: `seek(0)` to `seek(1)` | `iter_board_archive`, the next reader of the file, seeks to the start itself |

The 39 survivors on older lines were not examined; #3283 asks only for new code.

### How mutmut 2.5.1 treats `# pragma: no mutate`

Checked on mutmut 2.5.1 (the CI pin) with a small module, and re-checked by the real-mutmut cases in `check_mutation_score.py --self-test` whenever mutmut is importable:

| Placement | Effect |
|---|---|
| Any line containing `# pragma:` followed, anywhere after it, by `no mutate` (so `# pragma: no cover, no mutate` counts) | No mutant is generated for that line. |
| Comment on `def f():` | **Only** the `def` line. The body is still mutated. |
| Comment on the last line of a multi-line call, `)  # pragma: no mutate` | Only that closing line. |
| Comment on the first line of a multi-line call, list or dict | Only that first line. |

**Yes, but:**

- **Comment on the last line of a multi-line call:** the argument lines above it (`max_length=10,`) are still mutated, and are the survivors you were trying to exclude.

So the scope is **one physical line, and the line the mutant is on**. A multi-line field definition needs the pragma on every line that carries a constant, including the closing `)` or `]` when mutmut mutates it. There's no block form in 2.5.1.

!!! warning "Compare survivor lists, not by eye"
    Check by comparing the survivor list with and without the pragma, not by eye.

**The cache problem.** mutmut's cache is built from the mutants it generates, so a pragma'd line has **no row at all** in `.mutmut-cache`: it isn't killed, not survived, not skipped. A score computed from the cache alone would silently shrink its own denominator, and the raw number couldn't be recovered.

`check_mutation_score.py --export-cache` solves this. It reads the mutated source files named in the cache's `SourceFile` table and asks mutmut to enumerate their mutants twice, once as written and once with its pragma set emptied.

The difference is `excluded`. Consequences:

- `excluded` is per target, like `total`: for a class target such as `card_movement` it counts only the pragmas inside the class's lines (`--line-range`).

    Every shard of a target reports the same value, the shards must agree (exit 2 otherwise), and the merged file carries it once per target, not N times; the merged score sums the targets.
- The export step needs mutmut importable (it's, in the `backend-mutation` job). If it isn't, the export exits 2 (not measured) rather than reporting a raw score equal to the adjusted one.
- The count assumes the run wasn't restricted by a `pre_mutation` hook that changes which lines are *generated*.

    The committed hook only skips mutants after generation (the shard split and the `CardMovement` class range alike), and the export applies the same class range with `--line-range`, so the counts cover exactly the class. A hand run with a different range must pass that range to `--line-range` too.

## How to read the results

```bash
PYTHONPATH=/tmp/mutmut-tools .venv/bin/python -m mutmut results      # lists survivors by id
PYTHONPATH=/tmp/mutmut-tools .venv/bin/python -m mutmut show 42      # prints the diff for mutant 42
```

The score a run reports is the **adjusted** one (excluded mutants left out), with the **raw** one beside it; see [Equivalent mutants and the score](#equivalent-mutants-and-the-score-1503). `mutmut results` and the `Mutant` table don't list pragma'd lines at all, so a survivor count read from them is already adjusted.

Status meanings:

- **killed:** a test failed, good
- **survived:** all tests passed, look at it
- **timeout:** the mutant made the tests hang, counted as killed by most conventions
- **suspicious:** slow but not a timeout

Statuses are in the `mutant` table of `.mutmut-cache` (SQLite) if you want counts: `sqlite3 .mutmut-cache "select status, count(*) from mutant group by status"`.

For each survivor, read the diff and ask in order:

1. **Can this change alter anything a caller or user could observe, for any production input?** If not (dead branch, default that's always overridden), it's an equivalent mutant. Don't write a test for it; mark it with `# pragma: no mutate -- <reason>` following the [policy](#equivalent-mutants-and-the-score-1503).

    A lock call that's only unobservable on SQLite is excluded only with a note that a PostgreSQL test could kill it, and stays a survivor if such a test is planned or filed (#1504). A schema constant guarded by `migration-check` is excluded as its own category (see the policy).
2. **Is the changed code reached by any test in scope?** If not, it's untested code. Either add a test or note which other suite covers it.
3. **Otherwise it is a missing assertion.** Add the smallest assertion that fails on the mutant: the exact message or key, the boundary value (`limit` and `limit + 1`), the empty-collection case, or the ordering.

Two patterns recur in this codebase:

- A string-literal mutant that adds `XX` around a message survives whenever a test uses `assertIn` with a fragment of the message, because the fragment is still a substring; assert the full message, or both its start and its end.
- A `>=` to `>` mutant on a limit survives unless a test sits exactly on the limit.

For the assertion patterns that kill these mutants, with examples, see [Writing tests that catch mutations](testing.md#writing-tests-that-catch-mutations).

## Find your task

<a id="weekly-ci-job-backend-mutation"></a>
<a id="targets"></a>
<a id="shard-arithmetic"></a>
<a id="runner-load"></a>
<a id="expected-score"></a>
<a id="how-it-works"></a>
<a id="a-dead-mutant-worker-no-longer-hangs-the-shard-2925"></a>
<a id="the-floor-decision-1384"></a>
<a id="observed-scores-1384"></a>
<a id="maintainer-steps-and-what-comes-next"></a>
[Weekly CI job](mutation-testing-ci-job.md): targets, shard arithmetic, how it works, the floor and maintainer steps.

<a id="baseline-numbers"></a>
<a id="remainder-re-measure-2026-10-06-1484"></a>
<a id="head-re-measure-2026-10-08-1502"></a>
<a id="survivors-left-34-32-equivalent-or-redundant-2-tracked-in-1545"></a>
<a id="runtime"></a>
<a id="whole-module-re-measure-2026-10-09"></a>
<a id="survivor-classification"></a>
<a id="movement-service-cardspy-9-survivors-left-of-77-measured-before-1511-the-6-guard-survivors-were-re-checked-in-1504"></a>
<a id="postgresql-re-run-of-the-select_for_update-guards-1504"></a>
<a id="what-1522-changed"></a>
<a id="movement-model-cardmovement-27-survivors-left-of-73-all-excluded-1503"></a>
<a id="rbac-permissionspy-4-survivors-left-of-118-all-excluded-1503"></a>
<a id="importexport-survivors-after-1453-first-823-paired-mutants-134-survivors-plus-33-suspicious"></a>
<a id="importexport-_import_csv-export-export_history-after-1484-27-survivors-of-492"></a>
<a id="limits-of-this-baseline"></a>
[Baseline numbers and survivors](mutation-testing-baseline.md): scores, re-measures, survivor classification and limits.

<a id="2026-10-25-run-below-the-floor-1930"></a>
<a id="cardspy-test-list-and-gap-tests-2516"></a>
<a id="remaining-cards-and-card_movement-survivors-1931"></a>
<a id="_import_json-survivors-2513"></a>
<a id="2026-11-29-split-2771"></a>
<a id="2026-11-22-run-below-the-floor-export-csv-and-trello-survivors-2515"></a>
<a id="2026-11-29-split-2769"></a>
<a id="2026-11-29-split-2770"></a>
<a id="2026-11-22-run-below-the-floor-permissions-and-cardmovement-2517"></a>
<a id="2026-11-29-split-2772"></a>
<a id="2026-11-29-split-field-set-and-entry-requirement-import-2768"></a>
<a id="2026-12-20-run-below-the-floor-permissions-and-cards-3276"></a>
<a id="2026-12-20-run-below-the-floor-importexport-3277"></a>
<a id="2026-12-25-run-above-the-floor-not-fully-measured"></a>
[History](mutation-testing-history.md): dated runs, splits and gap tests.
