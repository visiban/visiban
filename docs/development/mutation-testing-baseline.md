# Mutation testing baseline: numbers and survivors

Measured mutation scores, how the survivors were classified and what the baseline does not cover.

**Why it matters:** check whether a survivor is already classified before you write a test for it.

## Baseline numbers

"Before" is the state of `main`. "After" includes the tests added with this page (`test_movement_record_mutation_gaps.py`, `test_permissions_unit_mutation_gaps.py`).

| Module | Mutants | Killed before | Kill rate before | Killed after | Kill rate after (raw) | Excluded (#1503) | Adjusted after | Timeouts |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `boards/services/cards.py` | 243 | 166 | 68.3% | 228 | 93.8% | 0 | 238 of 246 = 96.7% | 0 |
| `CardMovement` (`boards/models.py`) | 73 | 28 | 38.4% | 46 | 63.0% | 27 | 46 of 46 = 100% | 0 |
| `boards/permissions.py` | 118 | 44 | 37.3% | 114 | 96.6% | 4 | 116 of 116 tested = 100% | 0 |
| `boards/views/import_export.py` | 1364 | 331 of 823 paired | 40.2% | 656 of 823 paired | 79.7% | 2 | n/a | 2 (see below) |
| `boards/views/import_export.py`, head | 1145 | n/a | n/a | 1111 of 1145 | 97.0% | n/a | n/a | 2 (see below) |
| `boards/views/import_export.py`, `_import_csv` + `export` + `export_history` | 492 | 290 of 492 | 58.9% | 465 of 492 | 94.5% (90.9%) | 2 | n/a | 0 |

**Yes, but:**

- **`cards.py`:**
    - The Mutants to Kill rate after (raw) figures are the 2026-10-07 re-measure after #1454 (228 of 243), measured before the #1511 fix and not re-measured since.
    - #1504 found the 6 guard survivors in that count are killed, so the figure is 234 of 243 (96.3%) if they are removed from it.
- **`cards.py`, excluded:** the 8 #1503 exclusions were deleted in #1505.
- **`cards.py`, adjusted:** the 238 of 246 is the 2026-10-09 whole-module re-measure (see [below](#whole-module-re-measure-2026-10-09)), with 8 survivors and none excluded.
- **`CardMovement`:** re-measured 2026-10-08; it was 28 survivors / 45 killed / 61.6%.
- **`permissions.py`:** 116 of 120 expected after #1503's two new killed mutants; 114 of 118 = 96.6% measured.
- **`permissions.py`, adjusted:** it is 116 of 117 = 99.1% counting 1 mutant that never ran (2026-10-09 whole-module re-measure, see [below](#whole-module-re-measure-2026-10-09)).
- **`import_export.py`:** this is the 2026-10-05 re-measure, on the first 823 paired mutants.
- **`import_export.py`, excluded:** the 2 are the export 403 `detail` key and text (#1505). The head part of this module was triaged in #1502 (see the next row).
- **`import_export.py`, head:**
    - The head is the helpers, `import_board`, `_import_json` and `import_trello`, measured 2026-10-08 (#1502) by a whole-region run of 0-based lines 0 to 1802.
    - The run was at `f898bf683`, and #1449's head code is unmeasured (#1546). Before is n/a because it is not measured on the current code.
- **`import_export.py`, head, excluded:** n/a because nothing is marked. 32 of 34 survivors are documented as equivalent or redundant below; the other 2 are `_IMPORT_BACKFILL_BATCH` survivors tracked in #1545.
- **`import_export.py`, head, timeouts:** the 2 were killed by timeout.
- **`_import_csv` + `export` + `export_history`:** measured 2026-10-06 (#1484). After is 447 of 492 (90.9%) with the #1453 tests only.
- **`_import_csv` + `export` + `export_history`, excluded:** the 2 are the export 403 `detail` key and text (#1505).
- **`_import_csv` + `export` + `export_history`, survivors:** #1502 covers only the head. The 27 survivors of this region are triaged below as equivalent or covered elsewhere, and none is marked with a pragma; deciding pragma exclusions has no owner other than #1547.

**The 2 timeouts** in the 2026-10-05 row: both are in `_imported_board_name`, in the first run's range.

Mutating the `if candidate not in taken` check or the `n += 1` step makes its uniqueness loop spin forever, so pytest hangs and mutmut kills the run. Timeouts are counted as killed. The 2026-10-06 run (`_import_csv`, `export`, `export_history`) had none.

Import/export was re-measured on 2026-10-05 against `main` at `a5e4b7d20`, after the module was rewritten (selective import #119, naming #1446). The module now has **1364 mutants** (it had 1078 at `25bcfdf1e`), so the 2026-10-04 figure isn't comparable. "Before" is the five scoped files only; "after" adds `test_import_export_mutation_gaps.py` (#1453).

**The 2026-10-05 measurement is a partial, paired measurement, not a whole-module run.** The 2026-10-06 run below (#1484) measures the remainder.

- Sixteen shards (8 before, 8 after) were started on one laptop that was swapping (about 23 of 24 GB swap, load average above 250), and the after run reached about 60% of the module before being stopped.
- Mutants are processed in file order, so the paired set covers lines up to the middle of `_import_csv` and **doesn't reach `export` or `export_history`**.
- Only mutants that have a verdict in both runs are compared (823 of 1364):

| Region (paired mutants) | Before killed | After killed |
|---|---:|---:|
| helpers and `import_board` (305) | 87 (28.5%) | 236 (77.4%) |
| `_import_json` (436) | 227 (52.1%) | 372 (85.3%) |
| `import_trello` (54) | 1 (1.9%) | 37 (68.5%) |
| `_import_csv` (28, sample only) | 16 | 11 (15 more are suspicious, not counted as killed) |
| **Total (823)** | **331 (40.2%)** | **656 (79.7%)** |

The before run alone tested 1138 of 1364 mutants: 474 killed, 637 survived, 27 suspicious (41.7%).

- **`export`** was reached only by that before run, which stopped early (38 killed, 32 survived of 70 tested). The 2026-10-06 run below measures it in full.
- **Suspicious mutants** count as survivors in the rates above (the 79.7% and the 40.2% use this convention). The head's 97.0% and the 2026-10-06 rows count them as killed, so those figures aren't directly comparable.
- **Timeouts** count as killed. The 2 in the table are both from the after run, in the `_imported_board_name` uniqueness loop (mutating `if candidate not in taken` or `n += 1` makes the loop never return), so "656 killed after" is 654 killed plus those 2. The before run had no timeouts in the paired set.

### Remainder re-measure (2026-10-06, #1484)

Run on `main` at `4a5de6273` (`import_export.py` is unchanged since `a5e4b7d20`), 0-based line range `MM_LO=1317 MM_HI=2118`: the whole of `_import_csv`, `export` and `export_history`.

- Mutants with a verdict are all 492 mutants in range; none were left untested, suspicious or timed out.
- The machine (18 cores, 64 GB) wasn't swapping: four shards for each of "before" and "after" (8 processes), then 8 shards for the final run, load average 9 to 15.
- "Before" and "after" use the same five and six test files as above, so the numbers are comparable; the final column adds the #1484 tests to the gaps file.

| Region (mutants) | Before killed | After #1453 killed | After #1484 killed |
|---|---:|---:|---:|
| `_import_csv` (240) | 142 (59.2%) | 208 (86.7%) | 220 (91.7%) |
| `export` (229) | 137 (59.8%) | 224 (97.8%) | 225 (98.3%) |
| `export_history` (23) | 11 (47.8%) | 15 (65.2%) | 20 (87.0%) |
| **Total (492)** | **290 (58.9%)** | **447 (90.9%)** | **465 (94.5%)** |

Together with the 2026-10-05 table, the regions the first run couldn't reach have now been measured after #1453. The two runs were made on different days and the first covered only the mutants that had a verdict in both its before and after run, so the two tables aren't summed into one whole-module percentage.

### Head re-measure (2026-10-08, #1502)

> **Scope of these figures.** Everything in this section describes the code at `f898bf683`, not current `main`.
>
> Code added after that commit is **not** in the 1145 measured mutants and hasn't been measured. That includes the roughly 140 lines #1449 added to the head: `_csv_custom_columns`, `_swimlane_values_from_rows`, `_csv_cell_value`, `_cap_warnings`, `_is_canonical_number`, and a change to `_csv_custom_field_cell` (`_import_field_values` and `_csv_custom_field_cell` themselves already existed at `f898bf683` and were measured).
>
> Measuring them is tracked in #1546. The head figures are for the `f898bf683` code, and the new head lines are unmeasured.
>
> The `MM_HI=1802` boundary and "`_import_csv` at 0-based line 1803" below are likewise valid only at `f898bf683`. Before reusing `MM_LO`/`MM_HI`, re-derive the range (`grep -n 'def _import_csv' backend/boards/views/import_export.py`, then subtract 1 to get the 0-based line), as the `update_card` section does.

The head of `import_export.py` (everything before `_import_csv`) was measured as **one whole-region run**, not a paired sample:

- 12 shards of the sharded variant in [Parallel runs](mutation-testing.md#parallel-runs), `MM_LO=0 MM_HI=1802` (0-based; `_import_csv` starts at 0-based line 1803), on `main` at `f898bf683` plus this branch's tests, 18-core machine.
- The module had grown to 2609 lines since the 2026-10-05 run (selective import, #1496, #1507), so the head has **1145 mutants**, not the 795 of the paired set.
- The runner used these nine files (all backend import/export tests; the full suite isn't needed): `test_import_export_head_gaps.py test_import_export_mutation_gaps.py test_import.py test_import_naming.py test_import_options.py test_import_user_scope.py test_import_custom_fields.py test_trello_import.py test_import_json_value_validation.py`.

Two details of the harness matter if you repeat this:

- `test_import.py::test_csv_import_accepts_committed_sample_csv` reads `sample-boards/` from the repository root, so each throwaway copy of `backend/` needs `sample-boards/` next to it, or the baseline run fails and mutmut tests nothing.
- mutmut 2.5.1 registers one extra mutant (id one past the printed total, line 422, `mutmut show` prints nothing for it) that every shard reports as `untested`. It has no diff, so it isn't counted in the 1145 and not a gap.

Line numbers in the region column are **1-based and inclusive**; the `MM_LO`/`MM_HI` range above is 0-based. So `1673 to 1803` here is 0-based 1672 to 1802, and `_import_csv` starts at 1-based line 1804 (0-based 1803).

| Region (1-based lines) | Mutants | Killed, first whole-region run | Killed, final run | Survivors left |
|---|---:|---:|---:|---:|
| helpers and `import_board` (to line 949) | 574 | 523 (91.1%) | 559 (97.4%) | 15 |
| `_import_json` (950 to 1672) | 440 | 416 (94.5%) | 427 (97.0%) | 13 |
| `import_trello` and `_broadcast_imported_board` (1673 to 1803) | 131 | 120 (91.6%) | 125 (95.4%) | 6 |
| **Head** | **1145** | **1059 (92.5%)** | **1111 (97.0%)** | **34** |

"First whole-region run" already includes the 538-line `test_import_export_head_gaps.py` of the first #1502 commit; "final run" adds the boundary, default and tail tests of this pass (`EchoBoundTests`, `CardRowsAndUsernamesTests`, `TimestampErrorTests`, `WriteGuardLogTests`, `ValidateValuesBoundaryTests`, `ImportJsonTailTests`, `ImportTrelloTailTests`, `ImportOpenApiResponseTests`). The final figure is the second whole-region run, except that two lines (the write-guard log and the Trello archived count, 0-based 806 and 1786) were re-run on their own after their tests were tightened; both mutants that changed are now killed. Killed counts include the 2 timeouts and 6 slow kills (below).

**The 33 suspicious mutants.** mutmut 2.5.1 marks a mutant `suspicious` when a test *failed* (so it's killed) but the run took more than twice the cached baseline time.

- The 2026-10-05 run did that on a swapping laptop (load average above 250), which is where the 33 came from.
- In this run six were suspicious (`swimlane["name"]` in the custom-field value copy, `description` and `created_at` key names, `to_column` `or` to `and`, `dry_run = None`, `event_id = None`).
- Re-run alone on a quiet machine each is still `suspicious`, so they are killed late in the file order, not flaky. They are counted as killed. None survives.

**The 2 timeouts** are the `_imported_board_name` uniqueness loop (`if candidate not in taken` inverted, `n += 1` replaced with `n = 1`). Both make the loop spin forever, so they are a real kill by timeout, as in the 2026-10-05 run. They aren't made faster: the hang is the observable behavior.

#### Survivors left (34): 32 equivalent or redundant, 2 tracked in #1545

The 2 `_IMPORT_BACKFILL_BATCH` survivors could be killed by a PostgreSQL test (#1545, open), so they stay survivors under the policy below. The other 32 are equivalent or redundant; none is a missing assertion.

- They're listed so the next person doesn't re-triage them.
- None is marked with `# pragma: no mutate` yet. Most share a line with mutants that *are* killed, and the policy asks that a pragma cover the equivalent mutant only. Marking them is tracked in #1544.
- The weekly 90% floor doesn't need it: the floor is met with these 32 counted as survivors (see [Expected score](mutation-testing-ci-job.md#expected-score)). Marking them would only make this module's adjusted score exact.

| Mutants | Where | Why no test can kill it |
|---:|---|---|
| 1 | `_EXPORT_ROLE_RANK` `ADMIN: 3` to `4` | The rank is only compared with another rank from the same dict, so any order-preserving value is equivalent. |
| 1 | `export_min_role or "viewer"` | An unknown threshold falls back to rank 0 through `.get(threshold, 0)`, which is what `viewer` maps to. |
| 1 | `_query_flag` default `""` to `"XXXX"` | Neither is in `("true", "1")`. |
| 1 | `_IMPORTED_NAME_MAX_SUFFIX` 12 to 13 | A shorter `startswith` head only widens the database query; the exact comparison is in Python. |
| 2 | `_IMPORT_BACKFILL_BATCH` 500 to 501 and to `None` | On SQLite the constant isn't observable. |
| 1 | `"unknown line"` text in `_json_import_write_guard` | The generator frame of the guard is always one of the importer frames, so `frames` is never empty. |
| 2 | `403` documented response on `import_board` and on `import_trello` (1 each) | `drf-spectacular` emits an object-typed `403` entry for the action anyway (`ImportOpenApiResponseTests` passes with the line mutated), so the generated document is unchanged. |
| 5 | `MAX_UPLOAD_SIZE` default `10 * 1024 * 1024` | `settings.MAX_UPLOAD_SIZE` is always defined, so the `getattr` default is never used. |
| 2 | `file.name` and `file.content_type` fallbacks to `"XXXX"` | `"XXXX"` ends in neither `.json`/`.csv` nor contains `json`/`csv`, same as `""`. |
| 1 | `data.get("schema_version", 0)` to `1` | Both are within the supported range and only a version above 2 logs a warning. |
| 4 | `_str_keys` names for `movements` | Redundant with the value-level check in `_validate_json_import_values`. |
| 2 | `.get("name", "")` in `_valid_col_names` / `_valid_sw_names` | A column or swimlane without a string `name` is rejected by the shape check before this line. |
| 2 | `not column or not swimlane` to `and`, `continue` to `break` | The lookup can't fail. |
| 1 | `card_data.get("priority", "medium")` sentinel | An unrecognized priority falls back to `medium` on the next line. |
| 1 | `act_data.get("event_type", "")` sentinel | Neither value is a valid event type, so the activity is skipped either way. |
| 2 | `distinct=False` on `_card_count` and `_archived_card_count` | The join can't duplicate card rows. |
| 5 | Trello `file.size is not None`, `file.read(max_size + 1)` and the `'name' must be a string` response | Defense in depth. |

**Yes, but:**

- **`_IMPORT_BACKFILL_BATCH`:** on SQLite `bulk_update` caps its own batch size at 499 (`connection.ops.bulk_batch_size`). `test_timestamp_backfill_runs_in_batches_of_500` pins two UPDATEs for 501 rows. A PostgreSQL test could kill it.
- **`_str_keys` names:** that check returns the same message for the same input. (`moved_by`, the one key it doesn't cover, is killed.)
- **`not column or not swimlane`:** every card's column and swimlane was checked against the definitions above. Defensive code.
- **`distinct=False`:** the imported board has one membership. (`_member_count` `distinct=False` is killed by `test_response_counts_distinguish_active_and_archived_cards`.)
- **Trello checks:** `file.size` is always set for an upload and the `Content-Length` check precedes the bounded read. The endpoint takes `MultiPartParser` only, so `name` is always a string.

*Update 2026-10-24 (#1725):* the `export_min_role or "viewer"` mutant is now killed. An unrecognized threshold is treated as admin-only, so `ExportHelperUnitTests::test_can_export_at_min_role` fails on `or "XXviewerXX"`.

Everything the first commit on this branch and this pass pinned is a value a caller or client can observe (the echo caps are pinned through the length of the response message, not by reading the constants):

- throttle scopes and rates, and option and flag parsing
- the exact echo cut-offs of `_bounded_repr` and `_bounded_text`
- the per-card caps and the username cap on both sides of the limit
- `_card_rows` and `_card_usernames`, and naive-timestamp acceptance
- the write-guard log line, and JSON and Trello response counts
- the group broadcast, label colors and empty movement destinations
- the weight-change activity and the OpenAPI text

### Runtime

Each module was split across 16 parallel copies of the tree (see [Parallel runs](mutation-testing.md#parallel-runs)) on an 18-core machine. "Wall" is the slowest shard; "CPU total" is the sum of every shard's elapsed time, which is roughly what a single serial run would cost under the same load.

| Module | Wall | CPU total |
|---|---:|---:|
| `boards/services/cards.py` | ~12 min | ~1.9 h |
| `CardMovement` | ~6 min | ~0.9 h |
| `boards/permissions.py` | ~6.5 min | ~0.85 h |
| `boards/views/import_export.py` | ~31 min | ~7.2 h |

Plan on the whole-module `import_export.py` run being the expensive one. A serial run of the movement service alone is about two hours.

### Whole-module re-measure (2026-10-09)

Re-measures the two rows that were marked "expected, not re-measured". Both modules are byte-identical on `main` at `e8be1a22f`. Counts are summed over the shards' `.mutmut-cache` files.

- Run with mutmut 2.5.1 on throwaway copies of `backend/` at `b90447652` (`cards.py` in 8 shards, `permissions.py` in 4, `line_index % N` sharding, SQLite, `-x` per mutant).
- `cards.py` ran against the full test list in the table above (scoped files, the view suites and both gap files).
- `permissions.py` ran against its four scoped files.

| Module | Mutants | Killed | Survived | Untested | Kill rate |
|---|---:|---:|---:|---:|---:|
| `boards/services/cards.py` | 246 | 238 | 8 | 0 | 96.7% |
| `boards/permissions.py` | 117 | 116 | 0 | 1 | 99.1% (100% of the 116 that ran) |

- **`cards.py` survivors (8), not yet classified.** They sit on lines 217 and 218 (the `CARD_MUTATION_HOOKS` failure log's format string and its `__qualname__` argument), 329 and 330 (`check_wip=True`, `check_weight=True` and `lock=True` in a signature), 364 (`weight_enforced = check_weight and board.enforce_weight_limits`), 422 and 935 (`force=False` in two service signatures), and 460 (a call passing `lock=False`). The `lock` mutants are the kind the [PostgreSQL re-run](#postgresql-re-run-of-the-select_for_update-guards-1504) shows survive on SQLite; the others haven't been triaged. The #1511 label mutant isn't among them.
- **`permissions.py` untested mutant (1).** Mutant 117, on the `group_roles = dict(...)` statement (line 316, the closing `)`), was registered in the cache of every shard but never run, and `mutmut show 117` prints nothing for it.

    It was later explained as a mutmut 2.5.1 **phantom** row (see [How it works](mutation-testing-ci-job.md#how-it-works) under the weekly job): no such mutant exists, and the export now drops it. Here it was reported as untested rather than as killed, so the raw rate is 116 of 117; without the phantom it's 116 of 116.

    The module has 117 mutants here against 118 in the baseline row; the two counts weren't reconciled, because the cache omits lines carrying `# pragma: no mutate`.

## Survivor classification

Every survivor was put in one of three buckets:

- **Missing assertion:** the code is exercised but no test checks the value. Fix by adding an assertion. These were fixed for the movement-record and RBAC paths.
- **Equivalent mutant:** the change can't alter observable behavior in this setup, for any production input, so no test can kill it. Mark it with `# pragma: no mutate -- <reason>` under the [policy](mutation-testing.md#equivalent-mutants-and-the-score-1503) rather than leaving it as a survivor.
- **Untested code:** no test in the scoped files reaches the line, or reaches it without checking the result. Needs new tests or a decision that it's covered elsewhere.

### Movement service (`cards.py`): 9 survivors left of 77 (measured before #1511; the 6 guard survivors were re-checked in #1504)

Measured 2026-10-07 (#1454) with the line range of `update_card` only, run in 8 shards against the scoped files, then against the scoped files plus the view suites listed in the table above, then with `test_card_service_mutation_gaps.py` added to each.

The 14 survivors outside `update_card` are unchanged from the #1443 baseline: 8 `_archive_movement` equivalents and 6 guard-condition mutants. #1504 (2026-10-08) re-checked the six guard mutants against the current code and found them killed, so the survivor count is now 9 (8 equivalent plus the #1511 label mutant, also now fixed) and the 77-mutant table below adds up to 77 with the new bucket.

| Bucket | Count | Detail |
|---|---:|---|
| Missing assertion, **fixed** (#1454) | 43 | The 44 `update_card` survivors of the #1443 baseline. |
| Latent bug, **fixed** (#1511) | 1 | `parts.append(f"-{', '.join(names)}")` in the label diff (`'XX, XX'.join(names)`). |
| Equivalent, **deleted** (#1505) | 8 | `_archive_movement`'s unreachable `""` fallbacks. |
| Guard condition, **no longer a survivor** (#1504) | 6 | The `and`/`or`/`is not` mutation points of the column-limit condition in `move_card`. |
| Missing assertion, fixed (#1443) | 19 | Creation-movement origin fields, the `position` bypass guard in `update_card`, the `or 0` weight fallback on an empty column, the role-hint rejection warning, the restore ownership message, the delete broadcast payload, and the create-time mention notification. |

**Yes, but:**

- **Missing assertion (#1454):**
    - The survivors were per-field `CardActivity` rows (title, priority, weight, assignee, description, labels, due date), the assignment and mention notification contents, the weight-increase limit check, and the `force` default.
    - The view suites (`test_views_cards`, `test_notifications`, `test_card_timeline` and the others in the table above) already killed 25 of them. `test_card_service_mutation_gaps.py` kills the other 18, and on its own with the scoped files kills 40 of the 44.
- **Latent bug (#1511):**
    - The removed label names were looked up in the labels on the card *after* the write, so the list was always empty and the activity row for a removal read `-` with no name. That was a real bug, not an equivalent mutant.
    - #1511 resolves removed names from the pre-write label snapshot, and `test_removed_labels_are_listed_with_minus`, `test_several_removed_labels_join_with_comma_space` and `test_add_and_remove_in_one_update` now pin the corrected output, so the mutant dies.
- **Equivalent, deleted (#1505):**
    - `_archive_movement` fell back to `""` when `card.column` or `card.swimlane` was `None`. Both foreign keys are non-null on `Card` and every caller passes a persisted card, so the branch was unreachable. #1505 deleted the 8 fallbacks (and the #1503 pragmas with them).
    - Mutant counts, enumerated with mutmut 2.5.1 (mutant counts only; the test suite wasn't re-run against them, so kill rates aren't re-measured; re-measuring is part of the nightly baseline work in #1384): `cards.py` goes from 246 honored / 254 raw on `main` to 246 / 246, exactly the 8 pragma'd mutants gone, i.e. 8 fewer than `main` (254 to 246 raw).
- **Guard condition (#1504):**
    - The original six sat on the `column_changed and ((wip_enforced and ...wip_limit is not None) or (... weight_limit is not None))` condition in `move_card` (lines 614-616 at baseline `25bcfdf1e`), which has exactly six `and`/`or`/`is not` mutation points. #1428 moved that condition into `enforce_column_limits` (`wip_applies`, `weight_applies` and `if not (wip_applies or weight_applies)`).
    - Applying the six analog mutants by hand on SQLite on 2026-10-08, all six are killed (`RoleAllowListTests` in `test_card_services.py` and `WipEnforcementTests` in `test_wip_enforcement.py`, including `test_hard_mode_applies_even_when_soft_enforcement_is_off`). The old "equivalent here, needs PostgreSQL" label was wrong for these, and had been stale since #1428.
    - Separately, #1504 adds PostgreSQL race tests for the real lock calls; see [PostgreSQL re-run (#1504)](#postgresql-re-run-of-the-select_for_update-guards-1504).

#### PostgreSQL re-run of the `select_for_update` guards (#1504)

> **Lock sites changed in #1522 (2026-10-09).** The measurements below are against the pre-#1522 code and stay as the record of that run, but the lock sites they name no longer exist.
>
> - `move_card` no longer locks the card with a `select_related` join, and no longer has separate source- and target-sibling locks.
> - It now reads the card unlocked and locks the card plus both cells in **one** pk-ordered statement (`_lock_move_cells`).
> - It then locks the source and target column rows in one pk-ordered `FOR NO KEY UPDATE` statement (`_lock_move_columns`) on every move (since #1567; a same-cell reorder locks its one column); `enforce_column_limits` is called with `lock=False`.
> - If the card changed between the read and the lock, the attempt is retried. `ColumnViewSet.reorder` locks the board's columns in pk order too.
>
> See [What #1522 changed](#what-1522-changed) below. Re-measuring these mutants is part of the nightly baseline work in #1384.

Measured 2026-10-08. `ConcurrentMoveLockTests` (`test_concurrent_moves.py`, skipped unless `connection.vendor == "postgresql"`) holds one move open inside its transaction, at a point after it took its locks and before it commits, and starts a second move while the first is held. With the locks the second move queues; without them it runs against stale state.

The three tests cover:

- the card-row lock (two moves of one card must produce a continuous movement chain)
- the target-column lock in `enforce_column_limits` (a hard WIP limit must not be exceeded by two racing moves)
- the target-cell sibling lock (two cards entering one occupied cell must not end at the same position)

Second, separate set (a re-derivation, **not** the original six): mutmut 2.5.1 generated six mutants on the lines that carry the real lock calls (0-based lines 330, 372-373, 740-744, 816-819 and 827-830 at `f6d570d55`), ids 35, 168, 169, 170, 188 and 193: `lock=True` to `lock=False`, `select_related("column", ...)` and `select_related(..., "swimlane")` to `XX...XX`, the locked card read replaced by `None`, and `order_by("pk")` to `order_by("XXpkXX")` on the source and target sibling locks. mutmut can't delete the `.select_for_update()` call or negate `if lock:`, so the lock calls themselves were flipped by hand instead.

| Mutant | SQLite, scoped files | PostgreSQL, `ConcurrentMoveLockTests` |
|---|---|---|
| `lock=True` to `lock=False` (`enforce_column_limits`) | **Survives** (since killed on SQLite by a spy on `select_for_update`, #1931: [details](mutation-testing-history.md#remaining-cards-and-card_movement-survivors-1931)) | Killed by `test_column_lock_serializes_moves_into_a_full_column` |
| `select_related` name mutants (2), card read replaced by `None`, `order_by("XXpkXX")` (2) | Killed (`FieldError` or `AttributeError` on any database) | Killed |

| Hand-flipped guard | Killed by |
|---|---|
| Drop `select_for_update()` on the card read in `move_card` | `test_card_row_lock_serializes_two_moves_of_the_same_card` |
| Drop `select_for_update()` on the column in `enforce_column_limits`, or `if lock:` to `if not lock:` | `test_column_lock_serializes_moves_into_a_full_column` |
| Drop `select_for_update()` on the target cell's cards | `test_target_cell_lock_keeps_positions_distinct` |
| Drop `select_for_update()` on the **source** cell's cards | **Survives on PostgreSQL**; proven equivalent by argument, see below |

The source-cell sibling lock survives. It's a hand-flip, not a mutmut mutant, so a `# pragma: no mutate` can't apply to it.

Classification: proven equivalent by argument (the `select_related` join-row locks make it redundant), not mutmut-excludable; recorded here, not pragma'd. No two-transaction schedule found distinguishes it: every other writer that could touch a source sibling either takes the same card, column and swimlane row locks through the join, or takes its own sibling lock that includes the card the first move already holds. A comment on #1503 names it so that policy can say how hand-flipped guards are recorded.

Two findings came out of the test design, neither fixed in #1504 because `services/cards.py` was out of scope:

- **Deadlock:** two moves out of the *same* cell deadlocked on PostgreSQL (`deadlock detected`, a 500): each held its own card row and waited for the other's while taking the source-sibling locks (#1522, now fixed, see below).
- **404 for the loser:** two concurrent moves of the *same* card returned 404 for the loser, because PostgreSQL re-checked the `select_related` join on the locked read against the pre-commit column row after the wait (#1523).

Since #1522 the locked read has no join, and a card that changed before its lock is re-read, so the loser gets 200 (or 409 when it sent a stale `version`). #1523 tightened the test to require 200 and added `test_same_card_move_race.py`, which also guards that the locked statement carries no join (`of=("self",)` alone doesn't prevent the drop-out).

#### What #1522 changed

- **Card rows:** one pk-ordered `SELECT … FOR UPDATE OF cards` covering the moved card and every card in its source and target cells (`_lock_move_cells`). Locking the card first and its siblings afterwards was the deadlock. The source-sibling lock that survived as "equivalent" above is now part of this single statement, so it can no longer be flipped on its own.
- **Re-check and retry:** the card is read unlocked, because its cell is only known after the read.

    Under the lock, the fields the gates and the lock depend on (version, column, swimlane, assignee, creator) are compared with that read. On any difference the attempt's savepoint is rolled back, which releases its locks, and the move is retried. After three attempts it returns `409 version_conflict`.
- **Column rows:** after the card rows, the source and target columns are locked in one pk-ordered `FOR NO KEY UPDATE` statement (`_lock_move_columns`) on every move; since #1567 that includes a reorder within one cell, which locks its single column.

    Why that mode and order:

    - The `CardMovement` insert needs `FOR KEY SHARE` on both columns.
    - A column reorder holds `FOR UPDATE` on every column, because `position` is part of a unique key.
    - A plain `FOR UPDATE` limit lock blocks key-share locks.
    - Any of these taken out of a shared order deadlocks.

    `enforce_column_limits` and `create_card` lock the column `FOR NO KEY UPDATE`, and `ColumnViewSet.reorder` locks its columns in pk order.
- **Tests, and what each one actually guards** (all verified on PostgreSQL):
  - `test_two_moves_out_of_the_same_cell_do_not_deadlock`, `…_in_reverse_pk_order_…` and `test_opposite_moves_between_two_cells_do_not_deadlock` fail with `deadlock detected` on origin/main. They pass once the card rows are locked in one pk-ordered statement (`_lock_move_cells`). They pass with any lock order that every move shares, so they don't pin the pk order.
  - `test_opposite_moves_between_limited_columns_do_not_deadlock` passes on origin/main, where the `select_related` join lock serialized the moves. It failed on the intermediate revision 2b12e2a02, which locked only the target column, with `FOR UPDATE`. On the current code it passes whether the column lock is `FOR UPDATE` or `FOR NO KEY UPDATE`.
  - `test_move_into_a_limited_column_does_not_deadlock_with_a_column_reorder` passes on origin/main and fails on 2b12e2a02. It passes once the move locks its source and target columns (`_lock_move_columns`), even without the reorder-side change.
  - `test_move_locks_cards_then_columns_in_pk_order` and `test_column_reorder_locks_columns_in_pk_order` fail on origin/main. They are the only tests that pin the pk ordering, the `FOR NO KEY UPDATE` column mode and the reorder's pk-ordered column lock, none of which a two-transaction race distinguishes from a consistent alternative.
  - The same-card test now holds on `_lock_move_cells`.
- **Cards committed into a locked cell (#1567):** the card-row statement locks only the rows in its pre-wait snapshot. After taking the column rows (now on every move, including a same-cell reorder), `move_card` re-reads its cells (`_require_cells_locked`) and retries if a card in them is unlocked. `test_move_cell_arrival_race.py` fails with `deadlock detected` without the re-check; the SQLite-runnable `MoveLockRevalidationTests` cases in `test_card_services.py` pin the retry and its 409 bound.
- **Known gaps (tracked):** `create_card` against a column reorder (which predates #1522) was fixed in #1566 and is covered by `test_card_create_reorder_race.py`.

Scope: this covers `move_card` and `enforce_column_limits` only. The other `select_for_update` sites are exercised by PostgreSQL race tests in `test_concurrent_lock_sites.py` (#1524: the column lock in `create_card`, the board-row locks on column/swimlane/custom-field create and swimlane reorder, the invite cap and revoke locks, the card-relation lock and, since #1556, its pk lock order) and `test_card_create_reorder_race.py` (#1566: the column reorder's board lock against a column create, and a card create against a reorder); the same-card move race is covered by `test_same_card_move_race.py` (#1523).

With every `update_card` survivor except the #1511 label mutant killed, `cards.py` went from 185 of 243 (76.1%) to 228 of 243 (93.8%) killed in the 2026-10-07 measurement, taken before #1511.

- The #1511 fix and its corrected tests are expected to kill that last `update_card` mutant (which would make it 229 of 243), but mutmut wasn't re-run, so the figures above still count it as a survivor.
- The 6 guard-condition survivors counted in the 15 are killed (#1504, above), which would make it 234 of 243 (96.3%); neither adjustment was re-measured with mutmut.

Either way the score is above the 90% mutation-score target for every scored category (tracked in #1503 and #1502).

With the 8 `_archive_movement` exclusions from #1503 the two numbers are, **expected and not re-measured**: raw 229 of 243 (94.2%) and adjusted 229 of 235 (97.4%), the remaining six survivors being the `select_for_update` guards. The pragmas only remove mutants, and the 8 excluded were survivors, so the killed count doesn't change.

**Update (#1505):** the 8 excluded lines were deleted instead, so there's no `# pragma: no mutate` in `_archive_movement` and the module has 246 mutants (8 fewer than the 254 raw on `main`), enumerated with mutmut 2.5.1 (mutant counts only; the test suite wasn't re-run against them, so kill rates aren't re-measured; re-measuring is part of the nightly baseline work in #1384). The expected figure is 229 of 246 raw and adjusted alike, not re-measured.

The activity and notification paths in `boards/views/cards.py` (comment added with comment and mention notifications, checklist item added, deleted and toggled) have the same missing-assertion shape. They aren't part of the `cards.py` score above and are unmeasured; a mutation run on `boards/views/cards.py` would be needed to know their kill rate.

### Movement model (`CardMovement`): 27 survivors left of 73 (all excluded, #1503)

Re-measured 2026-10-08 on `main` at `f6d570d55` (4 shards, lines of the class only, the six scoped test files from the table above including `test_movement_record_mutation_gaps`): 46 killed, 27 survived, none untested. The earlier baseline in this page counted 28 survivors; the difference of one is a field the tests now cover, not a different set of mutants.

All 27 survivors change a field argument that's a **schema constant**:

- `max_length` (+1) and `blank` (`True` to `False`) on the eight `*_name` / `*_uid` fields and on `notes`
- `max_length` on `movement_type`
- `db_index` on `moved_at`
- `related_name="+"` on the four FKs
- the two strings and the field list of the `movement_card_moved_idx` index

They aren't claimed to be unobservable (a `blank` flip changes validation and the admin change form, `max_length` the form field). They are excluded as the **schema constant guarded by `migration-check`** category in the [policy](mutation-testing.md#equivalent-mutants-and-the-score-1503): a drift against the migrations fails the CI `migration-check` job, and testing Django `_meta` directly would be brittle. The behavioral arguments (`default`, `on_delete`, `null`, `choices`, `ordering`, `db_table`) are killed and stay mutated.

#1503 marks the 27 with `# pragma: no mutate -- schema constant (migration-check)`.

mutmut's pragma is per physical line, so the fields in this class are written one argument per line: that keeps the constants on their own lines and the behavioral arguments (which were killed) outside any pragma. This was checked by generating the class's mutants with pragmas ignored and with them honored: the same 73 mutants exist in both, and the 27 that disappear are exactly the 27 survivors above (nothing that was killed is excluded). Expected result: raw 46 of 73 (63.0%), adjusted 46 of 46 (100%).

### RBAC (`permissions.py`): 4 survivors left of 118 (all excluded, #1503)

Re-measured 2026-10-08 on the lines of `get_board_role` and `_is_demo_visitor` that hold them: the same four survivors, all equivalent. (The page used to say "of 74"; the module has 118 mutants, 114 of them killed.)

| Mutant | Bucket | Why |
|---|---|---|
| `break` to `continue` in the prefetched-membership scan | Equivalent, excluded | A user has at most one membership per board, so scanning on finds nothing new. |
| `getattr(settings, "DEMO_MODE", False)` default flipped to `True` | Equivalent, excluded | `DEMO_MODE` is always defined in settings. |
| `""` default flipped to `"XXXX"` in `getattr(user, "username", "")` | Equivalent, excluded | A real user always has a username. |
| `or ""` fallback flipped to `or "XXXX"` on `user.username` | Equivalent, excluded | A real user always has a non-empty username. |

The last three shared a line with mutants that tests *do* kill (the setting name, `is not`, the `or` operator, `==`), so a line-level pragma would have hidden killed mutants too. `_is_demo_visitor` is therefore written with the defaults on their own lines, and the `or` on the closing line outside any pragma.

- **The split adds two mutants** (`demo_mode = None` and `username = None`, so the module now has 120). Both are killed: a re-run over the changed lines (116 mutants honoring the pragmas, 26 killed, 0 survived; the rest belong to other lines) leaves no survivor.
- **As with `CardMovement`,** the 4 mutants that disappear under the pragmas were checked to be exactly the 4 survivors.
- **Expected for the module** (114 killed before, plus the 2 new): raw 116 of 120 (96.7%), adjusted 116 of 116 (100%). Not a whole-module re-run.

### Import/export: survivors after #1453 (first 823 paired mutants: 134 survivors plus 33 suspicious)

Triaged and re-measured on 2026-10-08 (#1502): see [Head re-measure](#head-re-measure-2026-10-08-1502) above. The 2026-10-05 paired figures above predate #1496, #1507 and the other import fixes that grew the head, so they are kept as history, not as a baseline for the current code.

The tests mostly pin exact error bodies, the card/column/swimlane import cap boundaries (500/50/100 then; the card cap is 5,000 since #3164), JSON key sets and order, and the movement-history cell format. The survivors of the current head code were triaged in full in the Head re-measure section above: all 34 are equivalent or redundant.

### Import/export: `_import_csv`, `export`, `export_history` after #1484 (27 survivors of 492)

Triaged with the three questions in [How to read the results](mutation-testing.md#how-to-read-the-results). The 18 additional kills from #1484 (45 survivors after #1453, 27 now) come from `test_import_export_mutation_gaps.py` (`ImportCsvTailGapTests`, `ExportGapTests`, `ExportHistoryGapTests`: the lowercase `labels` header, absent optional columns, a repeated label in one cell, the response `member_count`/`card_count`/`archived_card_count`, the group id, `?expand=group` and group broadcast on a grouped import, the `Movement History` cell for a movement with no destination column, the unpaginated `export-history` fallback, and the OpenAPI summary and description). All 27 remaining survivors are equivalent or covered elsewhere:

| Survivors | Count | Bucket | Why |
|---|---:|---|---|
| `file.name or ""` default (line 1433) | 1 | Equivalent | An uploaded file always has a name. |
| `column_map` / `swimlane_map` / `label_map` placeholder `None` to `""`, and `col_name and ...` to `or` (lines 1465-1477) | 5 | Equivalent | Every placeholder is overwritten before it's read. |
| `not column or not swimlane` to `and`, `continue` to `break` (lines 1522-1523) | 2 | Equivalent, **deleted** | The lookup can't fail. |
| `row.get("Priority", "medium")` and `row.get("Weight", "1")` sentinel defaults (lines 1525, 1533) | 2 | Equivalent | The existing fallback produces the same card. |
| `row.get("Labels", "")` in the second pass (line 1574) | 1 | Equivalent | Nothing is attached. |
| `(row.get("Assignee") or "")` sentinels (lines 1516, 1530) | 2 | Equivalent in practice | Only observable if a user is literally named `XXXX`. |
| `row.get(field, "")` and `row.get("Column"/"Swimlane", "")` defaults (lines 1399, 1415, 1416) | 3 | Equivalent | The default is never used. |
| `CSV file has no headers.` key and text (line 1383) | 2 | Equivalent, **deleted** | The branch is unreachable. |
| `distinct=False` on `_card_count` and `_archived_card_count` (lines 1608-1609) | 2 | Equivalent | The join can't duplicate card rows. |
| 403 body `detail` key and text for a role outside the four member roles (line 1658) | 2 | Equivalent, **kept as a guard and excluded** | No request reaches it via the API. |
| `board.export_min_role or "viewer"` (line 1672) | 1 | Equivalent | The restriction branch is entered only when `export_min_role` is set. |
| `request.query_params.get("format", "csv")` default (line 1676) | 1 | Equivalent | Any value other than `json` takes the CSV branch. |
| `BoardExportLogSerializer(..., context={"request": request})` (lines 2116, 2118) | 2 | Equivalent | The actor serializer only reads the request when a `board` is in its context, which this view doesn't pass. |
| `responses=BoardExportLogSerializer(many=False)` on `export_history` (line 2093) | 1 | Covered elsewhere | `test_board_schema_contract.py::test_export_history_matches_schema` fails on it; that file is outside the scoped list. |

**Yes, but:**

- **`column_map` placeholders:** the required-field check above rejects an empty column or swimlane, and every placeholder is overwritten with the created object. Re-assigning an existing key keeps dict order.
- **`not column or not swimlane`:**
    - Deleted by #1505 (mutant counts in the note below, kill rates not re-measured). Every column and swimlane name was just created. The guard was removed and the lookups index the maps directly.
    - The JSON-import twin of this guard (card loop in `_import_json`) was deleted too: card references are validated against the payload's definitions, and the maps are keyed by exactly those names.
- **`Priority` / `Weight` defaults:** a sentinel such as `XXmediumXX` isn't a valid priority or integer, so the card still gets `medium` and `1`.
- **`Labels` default:** a sentinel label name is never in `label_map`. (The first-pass default, line 1469, was a real gap and is killed.)
- **`row.get(field, "")`:**
    - `Title`, `Column` and `Swimlane` are required headers, so the key is always present.
    - The value is another matter: `csv.DictReader` fills missing trailing cells with `None`. A short row makes `.get(field, "")` return `None`, so `.strip()` raises; tracked in #1496.
- **`CSV file has no headers.`:** deleted by #1505 (mutant counts in the note below, kill rates not re-measured). `DictReader` has no fieldnames only when it yields no rows, which the earlier `CSV file is empty.` check rejects (a BOM-only, whitespace-only or header-only file all give no rows or a list). The branch and the dead `fieldnames is not None` guard before it were removed.
- **`distinct=False`:** the imported board has one membership. (`_member_count` `distinct=False` and the `isnull` filters were real gaps and are killed.)
- **403 body `detail`:**
    - Kept and excluded by #1505 and #1503 (the pragma removes these 2 mutants, see the counts below). `get_board_for_user` returns only the four roles or `SITE_ADMIN`.
    - It stays as a fail-closed permission guard against a stored role outside the enum (the column has no DB constraint), and the `detail` line carries `# pragma: no mutate` because killing it needs a patched-role or DB-level test.
- **`export_min_role or "viewer"`:** *(Update 2026-10-24, #1725: that expression no longer exists; the 403 body reports `_effective_export_min_role(board)`, pinned by the export controls and movement export tests.)*

**Mutant counts for #1505** (enumerated with mutmut 2.5.1; mutant counts only, because the test suite wasn't re-run against them, so kill rates aren't re-measured; re-measuring is part of the nightly baseline work in #1384):

- `cards.py`: 246 honored / 254 raw on `main` to 246 / 246 at HEAD (the 8 pragma'd mutants gone).
- `import_export.py`: 1721 / 1721 on `main` to 1707 / 1709 at HEAD: 12 mutants deleted with the dead branches, and the 2 excluded are the `detail` key and text of the export 403.

Kill rates for the touched modules weren't re-measured.

## Limits of this baseline

- **Shallow operators.** Mutation operators in mutmut 2.x are shallow (operators, constants, `None` replacements). A high kill rate here doesn't prove the tests are strong, and a low one on string literals is partly noise.
- **Test selection matters.** Kill rate depends on which tests were allowed to run. The 44 `update_card` survivors would likely drop with the view-level suites included. They are tracked in #1454.
- SQLite hides locking and concurrency behavior. The `select_for_update` guards need a PostgreSQL run (`ConcurrentMoveLockTests`, #1504).
- The `CardMovement` figure (61.6% in the baseline table) is capped by schema-constant mutants (`max_length`, `db_index`, and similar).

    The behavioral tests added for it cover the default type, choice labels, ordering, and `SET_NULL` retention; the rest is guarded by CI `migration-check`, not by tests.

    Since #1503 those mutants are excluded with a reason in the source, so the module's *adjusted* score is 100% and its *raw* score stays at about 63%; the raw number is what shows how much of the module rests on `migration-check` rather than on tests.
- A line-level pragma also removes any *killed* mutants that share its line. Keep a pragma'd line to the equivalent argument only (split a call across lines); the `excluded` count in the artifact includes everything on those lines.
- It's a point-in-time number on one commit. Re-run it before the 1.2 movement-record and permission changes merge to see how the rate moved.
