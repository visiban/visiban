# Mutation testing history: runs below the floor and splits

Dated records of runs below the floor, target splits and the gap tests added for survivors.

**Why it matters:** it records why the current targets and test lists look the way they do.

### 2026-10-25 run below the floor (#1930)

The scheduled run of 2026-10-25 (pipeline 2986276266, main `fd859446e`) scored a merged adjusted **89.8%**, under the 90% floor.

The two scheduled runs before it were not measured (exit 2: on 2026-10-21 the first attempt of shard 35/50 was canceled and its retry was interrupted, and on 2026-10-18 five shards timed out), so it is the first run to fail on the score itself. See [Observed scores](mutation-testing-ci-job.md#observed-scores-1384).

Nearly all the loss was code merged since the 2026-10-09 re-measures whose own tests aren't in its target's test list:

- `permissions.py`: the broadcast visibility predicates (#1677, #1705, #1714) and the analytics panel `min_role` filter (#1826).
- `cards.py`: the container-delete peer helpers (#1634).
- `import_export.py`: the `created_at` restore helpers (#1906), the export's OpenAPI declaration (#1783) and the imported-movement attribution in the CSV export (#1675).

#1930 kills them with direct assertions (`test_permissions_unit_mutation_gaps.py`, `test_card_service_mutation_gaps.py`, `test_import_export_mutation_gaps.py`, and the new `test_import_export_schema_mutation_gaps.py`) and adds `test_import_history_attribution.py` to the `import_export` list.

Survivor ids were read from each shard's `mutmut results` in the job logs; mutmut 2.5.1 numbers mutants the same way on the same code, so the ids map to diffs with `mutmut show` in a fresh copy.

The changed lines were then re-run locally (mutmut 2.5.1, SQLite, throwaway copies, the target's full test list): all 172 `permissions` mutants (172 killed), the 32 `cards` mutants on the lines the new tests cover, and the 55 `import_export` mutants on lines 0-based 1049-1092, 2585-2625 and 3040-3050.

| Target | 2026-10-25 CI: killed / survived / scored (adjusted) | Re-run locally (#1930) | Expected next run (a #1930-only projection, superseded by the #1931 section below) |
|---|---|---|---|
| `permissions` | 124 / 48 / 172 (72.1%) | 48 of the 48 survivors killed | 172 / 0 (100%) |
| `cards` | 326 / 48 / 374 (87.2%) | 12 of 13 killed; `lock=True` in the `enforce_column_limits` signature survives (needs PostgreSQL, see [#1504](mutation-testing-baseline.md#postgresql-re-run-of-the-select_for_update-guards-1504)); killed since by a spy on SQLite in [#1931](#remaining-cards-and-card_movement-survivors-1931) | 338 / 36 (90.4%) |
| `card_movement` | 54 / 16 / 70 (77.1%) | not re-run | 54 / 16 (77.1%) |
| `import_export` | 1690 (2 by timeout) / 136 / 1826 (92.6%) | 48 of 49 killed | 1738 / 88 (95.2%) |
| **Merged** | **2194 / 248 / 2442 (89.8%)** | **108 killed** | **2302 / 140 (94.3%)** |

"Expected next run" adds the local kills to the CI counts; it isn't a whole-module run, and the CI job (PostgreSQL) is the measurement.

The one `import_export` mutant left in range is the `JSON export (?format=json).` description of the export's JSON media type: drf-spectacular emits one description per status code, taken from the first media type, so the generated document is unchanged (the same reason as the `403` survivors in the head table). It was left unmarked then, like those; #2515 later marked it `# pragma: no mutate` (the 2026-11-22 section below), because the proof of equivalence is the same and the line holds no killable mutant.

Triaged in #1931 (see the next section; kept here as the record of what #1930 left):

- the other 35 `cards` survivors, not triaged by #1930: mostly in the lock helpers (`select_for_update(no_key=...)`, `lock=` and `flat=` arguments, the `lock_cards_for_cascade` guards and the two retry-attempt constants), also the two `CARD_MUTATION_HOOKS` failure-log arguments and the `-1` to `-2` clamp in the move position
- the 16 `card_movement` survivors
- the equivalent `import_export` description mutant above

### `cards.py` test list and gap tests (#2516)

The 2026-11-22 weekly run (`d05373ea`) left 163 `cards.py` survivors (adjusted 73.8% for the target). Most were code that landed after the test list was written: per-row swimlane limits (#1150, #2439), gated stages (#1921) and block/unblock (#1149) have their own suites, which the `cards` list didn't name.

#2516 appends these suites (about 12 s together, about 6 s of it DB setup; deterministic, no threads):

- `test_stages.py`
- `test_swimlane_limits.py`
- `test_wip_enforcement.py`
- `test_limit_enforcement_paths.py`
- `test_card_blocked_state.py`
- `test_card_error_bodies.py`

It adds `test_card_service_mutation_gaps_2516.py` for the rest: exact limit boundaries, constraint contents and error fields, gate-transition rows, persisted block state and version bumps, hook names.

The six suites are listed for defense in depth (they guard the same code if the gap file erodes), not because each kills a #2516 mutant: the gap file alone kills 162 of the 163 issue mutants, and the 163rd (id 509) is pragma'd as equivalent. The thread and Postgres-only suites (`test_stages_concurrency_1921.py`, `test_swimlane_limit_lock.py`, `test_concurrent_moves.py`) are not listed.

Re-measured locally (mutmut 2.5.1, SQLite, throwaway copies, line-range runs with the new list): no survivor is left in the #2516 scope except one proven-equivalent mutant, `to_index >= from_index` in `build_gate_transitions` (the equal case returns on the line above), now excluded with a pragma.

Mutants in the gate builder after line 2250 and the move `to_gates` branches were killed by the new tests when run individually, not in the range runs; a full on-disk pass of all 163 issue mutants against the gap file was done afterward (162 killed, id 509 pragma'd), but the next weekly run is the proof.

### Remaining `cards` and `card_movement` survivors (#1931)

#1930 left 35 `cards` survivors and 16 `card_movement` survivors untriaged. #1931 re-ran both targets locally exactly as CI does (`python mutmut_config.py run` for the 16 `cards` and 2 `card_movement` shards, mutmut 2.5.1, SQLite, throwaway copies of `backend/`) and triaged every survivor.

The first local run, at a machine load of 100+, also reported 40 `suspicious` `cards` mutants in `update_card`; they were timeouts, and every one was killed when the run was repeated at normal load, so a `suspicious` count on a loaded machine is not a survivor list.

| Group | Resolution |
|---|---|
| `select_for_update(no_key=...)` and `of=("self",)` arguments (`enforce_column_limits`, `create_card`, `_lock_move_columns`, `_lock_move_cells`, `lock_card_row`, `lock_card_for_write`, the three cascade lock statements) | Killed on SQLite by `test_card_lock_mutation_gaps.py`. |
| `lock=` arguments (`lock=True` in the `enforce_column_limits` signature, `lock=False` in `create_card` and `move_card`) | Killed by the same spy. |
| `lock_cards_for_cascade` guards and `delete_boards_locked` | Killed: all four combinations of `entry_columns` / `boards` outside a transaction (`TransactionTestCase`) with the exact `RuntimeError` text, the three branches' lock order, `delete_boards_locked` deleting only the given boards, and the retry (`continue`) and its bound. |
| `_CASCADE_LOCK_ATTEMPTS`, `_MOVE_LOCK_ATTEMPTS` constants | Killed by asserting the attempt count: the loop gives up after exactly three attempts and a retry that succeeds returns its result. |
| `values_list(..., flat=True)` on the pk sets the cascade compares | Killed by asserting the helpers return plain pks (`_lock_cascade_cards`, `_cascade_card_pks`, `delete_boards_locked`'s board pks). |
| `lock_card_cell_entry` branches | Killed: the card row is locked first only when a card id is given, and `None` column ids are dropped. |
| `lock_board_for_card_write` SQL dictionary (`"postgresql"` key and statement) | Killed with a mocked connection whose vendor is `postgresql`; the statement is asserted verbatim. |
| `CARD_MUTATION_HOOKS` failure log (format string, `__qualname__`) | Killed by asserting the logged message for a named handler and, for a handler with no `__qualname__`, its `repr`. |
| `-1` to `-2` move-position clamp | Not equivalent as a whole line, so no pragma. |
| `flat=True` in `create_card`'s column lock read, and in `_lock_cascade_boards` / `_lock_entry_columns` | Equivalent. |
| `CardMovement`: `default` / `db_default` of `card_uid` and `card_title`, the `save()` guards (`or`, `is not None`, the board and snapshot fills) and the two exception messages | Killed in `test_movement_record_mutation_gaps.py`. |
| `CardMovement`: `null=True` on `card`, `board` and `imported_from_username` | Killed by asserting the field declarations (the column constraint comes from the migrations, so the model argument is otherwise unobservable) and a row stored with NULLs. |
| `import_export`: the JSON media type description | Accepted. |

**Yes, but:**

- **`select_for_update` arguments:** a spy wraps `QuerySet.select_for_update` and asserts the model and keyword arguments of each call, in order. SQLite ignores the clause, so the call itself is what is observed; the queueing it buys stays pinned on PostgreSQL by `test_concurrent_moves.py` and `test_concurrent_lock_sites.py`.
- **`lock=` arguments:** the default takes exactly one column lock, and the two callers that already hold it take none. No PostgreSQL test is needed.
- **Move-position clamp:** the bound is now `0 if highest is None else highest + 1` (identical result under `max(0, ...)`, since any negative bound clamps to 0): the old `-1` to `-2` mutant no longer exists, and the new `0` to `1` mutant is killed by `MovePositionTests.test_a_huge_position_in_an_empty_cell_is_zero`. All 6 mutants on the line were killed locally.
- **`flat=True`:** the first is only tested for `None`, the others' `list(...)` result is discarded. `# pragma: no mutate`, each on a line of its own (3 in total, the only pragmas in `cards.py`).
- **JSON media type description:** left unmarked by #1930; #2515 marked it `# pragma: no mutate` (the line holds only this mutant). drf-spectacular emits one description per status code from the first media type, so the generated document is unchanged (same reason as the `403` survivors in the head table).

Deviation from the issue text: #1931 expected the `lock=True` to `lock=False` mutant in the `enforce_column_limits` signature to need a PostgreSQL test. A spy on `select_for_update` kills it on SQLite instead. It pins the call arguments, not lock semantics; the queueing itself stays covered on PostgreSQL by `test_concurrent_moves.py` and `test_concurrent_lock_sites.py`.

Re-run result on the final code (local, SQLite): `cards` 369 of 369 mutants killed with 3 excluded by the pragmas above, i.e. 100%; `card_movement` 70 of 70 in range killed (41 excluded). That is a local measurement; the weekly CI job on PostgreSQL is the measurement that counts, and no merged score is projected here. `MUTATION_MIN` is unchanged.

### `_import_json` survivors (#2513)

The 2026-11-22 run left 184 survivors in `_import_json`. `test_import_json_mutation_gaps_2513.py` (now in the `import_export` list) pins the date-anchor and shift options, the per-child validation and timestamp messages, row limits, sub-columns and tracks, checklist assignee resolution, gate-transition rows and deleted-card history.

Measured by applying each of the 184 issue mutants to `import_export.py` on disk and running that file alone (SQLite): 178 of 184 are killed. The six that survive (1174, 1339, 1343, 1495, 1694, 1716) are equivalent:

- **1174** (`schema_version` default) is only type-checked and compared `> 2`.
- **1339 and 1343** (`.get("name", "")` on columns and swimlanes) cannot be reached because a column or swimlane without a string `name` already returns 400 at validation.
- **1495** (priority default) cannot matter because a non-valid priority is reset to `"medium"` afterwards.
- **1694 and 1716** (the `event_type` defaults) are outside `valid_event_types`, so the row is skipped either way.

Candidate feature files beyond the new gap file were not measured or added to the `import_export` target.

### 2026-11-29 split: #2771

The weekly run of 2026-11-29 (`4d43891c4`) scored 84.2% against the 90.0% floor. This issue owned 109 survivors in `services/cards.py` for the 1.3 entry-requirement and force-override code plus the `null=True` of `CardMovement.entry_unmet`. The code is `_evaluate_with_entry`, `_evaluate_constraints`, `_require_force`, `record_overrides`, `_move_card_attempt`, `_entry_mode`, `enforce_column_limits`, `_with_also`, `PlacementOutcome`, `PlacementConstraint`, `_with_entry_unmet`, `_swimlane_constraints`, `EntryRequirementsConstraint` and `evaluate`.

The cause was the test list: the feature suites for that code (#1923, #2571, #2594, #2655, #2656, #2718) were never named, so mutmut did not run them. #2771 appends these to the `cards` list:

- `test_entry_requirements_1923.py`
- `test_entry_requirements_lock_1923.py`
- `test_entry_requirements_lt_lte_2718.py`
- `test_entry_override_matrix_2571.py`
- `test_entry_override_on_card_2656.py`
- `test_entry_unmet_history_2655.py`
- `test_assignee_override_1923.py`
- `test_override_assigned_by_2594.py`

It also adds `test_card_entry_requirements_mutation_gaps_2771.py` (to both the `cards` and `card_movement` lists) for the one survivor they leave, the `null=True` of `entry_unmet` (with `null=False` the `IS NOT NULL` clause drops out of `exclude(entry_unmet=...)`, so a movement without a Warn record vanishes).

Measured by applying each of the 109 issue mutants to a private copy of the backend on SQLite and running the nine files with `pytest -x`: 109 killed, 0 survived, 0 timed out, so no pragma and no equivalent-mutant entry was needed.

The 108 `cards` mutants were killed by the eight feature suites alone; the `card_movement` mutant (id 783) survives them and is killed by the gap file.

No production code changed. The new files add well under a minute to each `cards` survivor's test run. The CI run on PostgreSQL is the measurement of record. #2772 owns the rest of `cards.py` and `permissions.py`.

### 2026-11-22 run below the floor: export, CSV and Trello survivors (#2515)

The weekly run of 2026-11-22 (`d05373ea`) scored a merged adjusted 77.9%, with `import_export` at 77.2% (578 survivors of 2540). #2515 owns the 180 survivors outside `_import_json` and the JSON validators: `export`, `_deleted_card_history_export`, `_import_csv`, `import_trello`, `_csv_*`, the `_board_rows`/`_card_rows` caps, `_export_timestamp` and the module constants.

Two causes, as in #1930: feature suites missing from the `import_export` test list, and new code without a killing assertion.

- **Test list:** `test_export_mutation_gaps_2515.py` joins the list, listed just above the two schema and attribution files, which stay last. It covers:
    - exact JSON export keys and values for blocks, gate transitions and row limits
    - deleted-card history ordering and titles, and the export filename timestamp
    - the pure CSV and cap helpers, and the CSV and Trello import error bodies
    - the declared OpenAPI responses

    The feature suites (`test_card_activity_retention_1799`, `test_export_filename_timestamp_2440` and the like) were measured against the survivors and killed none the new file did not, so they are not added.
- **Marked equivalent** (`# pragma: no mutate`, one reason each at the line):
    - defaults that a later check or the transport makes unreachable (the `format` default and the unused `request` serializer context, each pragma'd on its own argument line so the killed mutants on the same call stay counted)
    - values overwritten before use (the CSV column, swimlane and label map placeholders)
    - CSV parameters that cannot pin a field (`show_on_card`, `show_on_row`)
- **Left unmarked, not pragma'd (the true list):** a pragma on a line hides every mutant mutmut attributes to it, so an equivalent mutant sharing a line with killable ones stays a survivor. After this fix exactly 21 survivors remain, all equivalent (ids at `d05373ea`), grouped by reason:
  - 7, 8: `_export_timestamp` fallbacks that still resolve to UTC.
  - 36, 1093, 1095, 2062: the `"XXXX"` defaults never match a real value.
  - 418, 420, 421: `_sanitize_csv_field` returns `"true"`/`"false"` unchanged (`_csv_custom_field_cell`; #1546, open, owns the CSV custom-column helpers, and this is settled-equivalent here).
  - 1064, 1794: the documented `403` duplicate (see the table above).
  - 1830: the Trello oversize read; the `len > max` check still fires.
  - 1943, 1950: the default `field_type` is text (CSV custom-column definitions; #1546, settled-equivalent here).
  - 2011, 2014, 2030: `int()` falls back to 1 and only the truth value of `_due_ok` is read.
  - 2138: priority is normalized to medium.
  - 2158: the weight falls back to 1.
  - 2090, 2095: a blank Title, Column or Swimlane row gets a 400 before the map loop, so a blank cell never reaches it.

  Ids 140, 155 and 2393 are killed.
- **Result:** of the 180 survivors, 150 are killed by `test_export_mutation_gaps_2515.py` (measured against the new file alone, SQLite, throwaway copy), 9 are pragma'd as equivalent (ids 1945, 1952, 2091, 2096, 2105, 2233, 2248, 2536, 2539) and 21 are left, all equivalent (above).

    The same 21 survive the full 17-file `import_export` list, inside the owner's allowance of 40. The pragmas above (9 lines) remove their mutants from the count. The score itself is not measured here; the next weekly CI run is the measurement.
- Kills were measured with mutmut 2.5.1 on SQLite in throwaway copies, one test file list per run, as in [One module, one process](mutation-testing.md#one-module-one-process). The CI run (PostgreSQL) is the measurement.

### 2026-11-29 split: #2769

The weekly run of 2026-11-29 (`4d43891c4`) scored a merged adjusted 84.2% against the 90% floor. #2769 owns 96 `import_export` survivors in the 1.3 import and export code:

- `_imported_dimension_plans` (31), `_relation_pairs` (26), `_imported_deleted_card_blocks` (9)
- `_restorable_block` (8), `_relations_export` (6), `_relation_index` (5)
- `_imported_plan_owner_names` (5), `_dimension_plans_by_name` (3), `_imported_value_changed_at` (2) and `_imported_relations` (1)

- **Test list:** `test_import_dimensions_relations_mutation_gaps_2769.py` joins the `import_export` list, right after the #2513 file.

    The helpers are pure, so most tests call them directly with a bad entry placed before a good one (which tells `continue` from `break`) and assert exact values and boundaries. The feature suites (`test_dimension_plans_1922`, `test_date_shift_dimensions_2704`, `test_dimension_plan_history_2703`, `test_export_relations_history_2413`, `test_import_shift_deleted_history_2580`) were measured on a partial sample only (29 of the first 67 mutants survived them), so they are not added; the new file alone reaches 95 of 96.
- **Result:** 95 of the 96 survivors are killed by the new file alone (mutmut 2.5.1, SQLite, throwaway copy; TALLY `KILLED 95, SURVIVED 1`). No pragmas, no change to `import_export.py`.
- **Left, equivalent:** id 723, `_relation_pairs` line 1263, `src > dst` to `src >= dst`. An entry with `src == dst` is dropped two lines earlier, so the two operators never differ. The line also holds killable mutants, so it is not pragma'd.

### 2026-11-29 split: #2770

The weekly run of 2026-11-29 (`4d43891c4`) scored a merged adjusted 84.2% against the 90% floor. #2770 owns 171 survivors in `import_export.py` outside the entry-requirement and dimension-plan code (#2768, #2769): `_import_json`, `_validate_json_import_values`, `_json_skip_counts`, `export`, `_iter_export_rows`, `_import_csv`, `_deleted_card_history_export`, `_stream_under_asgi`, `_csv_export_chunks` and the small helpers.

- **Test list:** `test_import_export_mutation_gaps_2770.py` and `test_export_csv_stream_2585.py` join `_IMPORT_EXPORT_TESTS`, after the #2513 file and ahead of the slow schema files. It pins:
    - the skip counts for blocks, gates and relations
    - the deleted-card history validation messages and row limits
    - the chunked CSV output and the ASGI wrapper (exact bytes, log message, cancellation)
    - `_iter_export_rows` windows and query counts
    - the field set, entry requirement and relation export and import round trip
    - cell positions, and the CSV audit row count

    Of the other feature files, `test_export_csv_stream_2585` is added because it alone kills 3034 (`test_asgi_response_is_pulled_a_chunk_at_a_time`). Against the gap file plus the five candidate feature files (`test_import_bounded_work_2629`, `test_export_csv_stream_2585`, `test_export_deleted_history_2581`, `test_import_card_positions_2577`, `test_import_shift_deleted_history_2580`), 33 of the 34 survivors still survive and only 3034 is killed; the other four are not added.
- **Measured result:** applying each of the 171 issue mutants to `import_export.py` in a throwaway copy and running the new file alone (SQLite, mutmut 2.5.1): 137 killed, 34 survive, inside the allowance of 53.

    Two further assertions (1188, 1192: the `imported_from_username` string check runs before the timestamp check) and the 2585 file (3034) then kill three of them, leaving 31. No pragmas were added and `import_export.py` is unchanged.
- **The 31 left, all equivalent:**
  - Equivalent, as already settled for #2515 above:
    - 7, 8, 36 (`_export_timestamp` and `_query_flag` defaults)
    - 740, 742, 743 (`_sanitize_csv_field` returns `"true"`/`"false"` unchanged)
    - 1535, 2301 (the documented `403` duplicate)
    - 1645 (`schema_version` default is only compared `> 2`)
    - 1810, 1814 (a column or swimlane without a name is a 400 before this)
    - 1988, 2519, 2640, 2660 (invalid priority and weight fall back to the same default)
    - 2192, 2219 (an empty or `"XXXX"` event type is skipped alike)
    - 2337 (the Trello oversize read)
    - 2535 (only the truth value of `_due_ok` is read)
    - 2567, 1564, 1566 (an empty file name or content type matches neither branch either way)
    - 2516 (a non-numeric weight falls back to 1 and is in range)
    - 2450, 2456 (the default `field_type` is text)
    - 2595, 2599 (a blank Column or Swimlane cell is rejected before the map loop)
    - 2668 (the positions are renumbered, and all rows tie)
  - Equivalent for a different reason: 119 (`assigned_by_id` and `assigned_by` are truthy together), 186 (`<` to `<=` on equal timestamps writes the same value), 236 (`next(chunks, None)` is compared by `is` and no chunk is `None`).
  - Killed after the first measurement: 1188 and 1192 (`imported_from_username` key handling in the deleted-card block and gate-transition validation; the string-key loop runs before the timestamp check, so the message differs) by `test_username_key_is_checked_before_the_timestamp`, and 3034 (`body = None` on the ASGI path) by `test_export_csv_stream_2585.py`.
- **Ids and the later rebase.** The mutmut ids in this section number the mutants of `import_export.py` as it stood at `4d43891c4` (the 2026-11-29 weekly run). #2761 later landed on `main` and inserted code in `_import_json`, `export`, `_validate_json_import_values` and before `_import_entry_requirements`, which shifts every id and line number after it.

    After rebasing onto `main` past #2761, each of the 171 mutants was re-keyed by function, source line and in-line index (168 matched automatically; 3 whose source line is a repeated `return Response(...)` or `)` were placed by the diff's line offsets, and none of the 171 lines was edited by #2761) and re-measured against the same two test files: 140 killed, 31 survive, and the 31 are the same mutants as listed above, so no classification changed. The ids above stay those of `4d43891c4`.
- The score itself is not measured here; the next weekly CI run (PostgreSQL) is the measurement.

### 2026-11-22 run below the floor, permissions and CardMovement (#2517)

The weekly run left 8 `permissions` and 6 `card_movement` survivors.

The 8 `permissions` ones (admin-only event predicate, the zero-rank boundary in `_registered_for_role`, the `CARD_DETAIL_EXTENSIONS` default role and registry label, and the `IsBoardMember`/`IsBoardAdminOrOwner` absent-subject denial) are killed by `test_permissions_mutation_gaps_2517.py`, added to the `permissions` list (re-run locally with mutmut 2.5.1: 8 of 8 killed, plus a ninth `<= 1` boundary mutant the new test also kills).

The 6 `card_movement` survivors are the `null=`/`blank=` arguments of the three gate-position columns (#1921); the three `blank=` arguments are schema constants guarded by CI `migration-check`, so they carry `# pragma: no mutate` like the other `CardMovement` columns (one argument per line, so the pragma hides only `blank=`).

The three `null=` arguments are behavioral and stay mutated: `test_movement_mutation_gaps_2517.py`, added to the `card_movement` list, kills them (with `null=False` Django drops the `IS NOT NULL` clause and a NULL row vanishes from `exclude(<field>__gt=0)`).

### 2026-11-29 split: #2772

The 2026-11-29 weekly run (`4d43891c4`, merged adjusted 84.2%) left 118 survivors in this slice: 99 in `services/cards.py` and 19 in `permissions.py`.

Scored mutants had grown from 3423 (the 2026-11-22 report, per #2513) to 4230 (pipeline 3128545877) as 1.3 features landed, and the feature suites were not in the target lists.

- **`cards` list.** `test_dimension_plans_1922.py`, `test_dimension_plan_history_2703.py` and `test_position_collisions_2562_2563.py` are appended (about 9 s together).

    The gap files use no threads, but the added feature file `test_position_collisions_2562_2563.py` includes a PostgreSQL-only threaded test (`ConcurrentUnarchiveCreateTests`, skipped on SQLite and run in the CI mutation job), so the SQLite measurement below is a lower bound for that file.

    Measured against the 99 `cards.py` survivors, these three plus the gap file kill the dimension-plan history and gate lines and the creation slot. `test_dimension_states_2651.py` is not listed: with the three above and the gap file every in-scope mutant is already killed. `test_override_assigned_by_2594.py` is already on the list (added by #2771).
- **`test_card_service_mutation_gaps_2772.py`** (in the `cards` list) pins the exact values:

    - the `_FORCE_ROLES`, `_WARN` and `KEEP_COLUMN` constants and the frozen dataclasses, `_stamp_assigned_by` (no-op cases asserted with zero queries),
    - every branch of `_assigned_notification_recipient`,
    - the verb and context `_notify_assigned_on_create` passes to `create_notifications`, the `_skip_moved_notification` flag on the creation movement,
    - `InvalidOverrideReason` on `create_card`, `update_card` and `unarchive_card`,
    - the assigner written and cleared on an assignee change, the restore slot (kept when only an archived card shares it, appended after the highest otherwise),
    - the `no_key=True` column lock, and the `NotPermitted` text and `card.updated` hook of `set_dimension_plan`.
- **`test_permissions_mutation_gaps_2772.py`** (in the `permissions` list) pins `is_sibling_frame` and `audience_gate` to their exact tuples, including the fail-closed cases (a sibling frame with no audience is gated with no board; an audience that is `0`, negative, a bool, a string or a float is gated with no board), and `group_derived_board_role` for no group, no membership, another user's membership, the nearest ancestor and an inherited role.

    All 19 `permissions` survivors are killed; none is called equivalent.
- **Two equivalents, both pragma'd on a line that holds only the equivalent token.** In `unarchive_card`, `0` in `0 if highest is None else highest + 1` is unobservable in tests: `highest` is `None` only if every peer is hard-deleted between the `exists()` check and the aggregate (`delete_card` does not take the column lock), and the 0-versus-1 slot in an emptied cell is behaviorally irrelevant (the line is split so the pragma hides that `0` and not the `is None` / `+ 1` mutants).

    In `_record_dimension_plan_changes`, `field.name[:500]` never clips because `CustomFieldDefinition.name` is capped at 100 characters.

Measured locally (mutmut 2.5.1, SQLite, throwaway copies): 97 of the 99 `cards.py` survivors killed, 2 pragma'd, 0 left; 19 of 19 `permissions.py` survivors killed, 0 pragma'd. The next weekly run is the proof.

### 2026-11-29 split: field-set and entry-requirement import (#2768)

The weekly run of 2026-11-29 (`4d43891c4`) scored a merged adjusted 84.2% against the 90% floor, and #2768 owns 176 survivors in the 1.3 import helpers of `boards/views/import_export.py`: `_validate_import_field_sets` (72), `_entry_requirements_error` (50), `_import_entry_requirements` (45), `_validate_import_field_definitions` (6) and `_entry_enforcement_error` (3).

The cause is the second one from #1930: the feature suites assert outcomes (a 400, a row created), not the exact message, boundary operator, default or branch.

- **Test list:** `test_import_entry_requirements_mutation_gaps_2768.py` joins `_IMPORT_EXPORT_TESTS`. It calls the helpers directly (the two pure validators with no database, `_import_entry_requirements` against real rows) with boundary inputs and exact messages.

    The feature suites (`test_entry_requirements_export_import_1923`, `test_custom_field_sets_2570`, and the like) were not added: the gap file alone kills the survivors.
- **Result:** measured by applying each of the 176 survivor ids to a private copy of `import_export.py` and running the gap file alone (SQLite): 174 killed, 2 survive, both equivalent and marked `# pragma: no mutate`.

    Mutant 475 (`reason = None` to `reason = ""`) is equivalent because both are falsy at the only test, `if reason:`.

    Mutant 482 (the `0` index passed to `_clean_operand`) is equivalent because the index only keys an error dict that the importer catches and discards. The `0` was split onto its own line so the pragma hides nothing else on that call.

    The score itself is not measured here; the next weekly CI run is the measurement.

### 2026-12-20 run below the floor: permissions and cards (#3276)

The 2026-12-20 weekly run (pipeline 3224438932, merged adjusted 86.4%) left 11 `permissions.py` survivors (0 on 2026-12-13) and 71 `cards.py` survivors (33 on 2026-12-06).

The shard logs print mutant ids only, so each id was mapped back with `mutmut show` on a local cache registered the way the job does (permissions ids 1 to 213; `cards` ids are the shard id plus 213 when both files share one cache).

- **`permissions.py`: all 11** sit in `group_derived_board_roles` (the bulk lookup the member import uses, #1441), which no test in the target's list called. `test_mutation_gaps_3276.py` (added to the `permissions` list) pins its no-group short circuit (zero queries), the empty-user case, one query for many users, nearest-ancestor resolution per user and that users outside the list are not returned.
- **`cards.py`: unlisted suites.** `test_block_category_3020.py` (20 of the 21 `set_block_category` survivors; shard id 886 survives the ten suites below without the new test `test_a_category_change_fires_the_card_updated_hook`) and `test_blocked_peer_fanout_2234.py` (the `BLOCKED_PEER_FRAME_CAP` frame, #2234) existed but were never in the `cards` list, the same trap as #2771. Both are appended.
- **`cards.py`: gap tests** in `test_mutation_gaps_3276.py` (also in the list):

    - `PlacementOutcome` and `PlacementConstraint` defaults, `active_wip_limit`, `_weight_limits_suspended`, `_evaluate_with_entry` (hard-refusal `also` order and the entry body without `also`, the override snapshot keys),
    - `record_overrides` joining the forced kinds, `record_card_updated_frames`,
    - the entry-requirement gate in `enforce_column_limits`, swimlane constraint scope,
    - the `next_action` activity, `deferred_card_updates`, and the child-shown and release pings of `update_card` and `move_card`.
- **Three equivalents, each pragma'd so the pragma covers only the equivalent token:** `child_ids = None` and `outcome = None` in `move_card` (the value is overwritten or only read through `isinstance`, so `""` is indistinguishable) and the `>` in `check_entry=column_changed and target_column.position > card.column.position` (column positions are unique per board, so `>` and `>=` differ only at equal positions).

    The `>` sits on its own line inside `moves_forward = column_changed and (...)`, so the `and` mutant (a backward move must not be entry-checked) is still counted; `MoveCardEntryCheckDirectionTests` kills it.

Re-measured locally on SQLite: mutants were generated with mutmut 2.5.1's engine, applied to private copies of `backend/` and run with `pytest -x -p mutation_order`, one mutant at a time (not with `mutmut run`). Survivor ids were mapped from the run's commit (`e45e57c75`) to the current source by mutant diff; `cards` ids in this list are the shard log ids (cards-only cache).

- **`permissions.py`: all 11 accounted for, 10 killed and 1 equivalent**, against `test_mutation_gaps_3276.py` alone.

    The equivalent one is `or` to `and` in `if not ancestor_ids or not result`: with no ancestors or no users the `__in=[]` lookup raises `EmptyResultSet` inside Django, so it issues no query and returns no rows, and `result` comes back unchanged either way.

    The guard is now two single-condition `if`s so no `or` is left to mutate, and the gap file fails on `not` removed from either.
- **`cards.py`: all 71 accounted for, 68 killed and 3 equivalent** (the three pragmas above: shard ids 669, 672 and 726). The 68 were run against ten of the target's listed suites (`test_mutation_gaps_3276`, `test_block_category_3020`, `test_blocked_peer_fanout_2234`, the three `test_card_service_mutation_gaps*` files, `test_card_mutation_hooks`, `test_card_blocked_state`, `test_dimension_plan_history_2703` and `test_card_lock_mutation_gaps`).

    67 were already killed. One survived, shard id 886 (the `card.updated` hook event name in `set_block_category`), and `test_a_category_change_fires_the_card_updated_hook` now kills it.
- **Not measured.** The merged score, `import_export`, and mutants that did not survive the 2026-12-20 run. These runs were on SQLite (PostgreSQL could differ), and the score itself is the next weekly run's (PostgreSQL) to report. #3276 stays open until the 2026-12-27 weekly run shows the merged score.

### 2026-12-20 run below the floor: import/export (#3277)

The weekly run of 2026-12-20 (pipeline 3224438932) scored a merged adjusted 86.4% against the 90.0% floor.

`import_export` went from 91.7% (272 survivors, 12-06) to 89.0% (392) to 84.1% (609): about 557 new mutants since 12-06 and only about 220 new kills.

- **Cause.** The 1.3 import/export work shipped with its own test files, but `_IMPORT_EXPORT_TESTS` (the runner of every `import_export` mutant) was not extended, so each mutant those suites kill was counted as a survivor.

    27 files were missing, among them the member export and import suite (#1441), the card cap (#3164), the size limit (#3166), computed values (#2856), the export parity registry (#2973), board settings (#2761), CSV type inference (#1527), stages (#1921), the setting audit (#2967) and the entry-requirement export and import suite (#1923).
- **Test list.** Those files join `_IMPORT_EXPORT_TESTS`, ahead of the two schema files, plus `test_import_export_mutation_gaps_3277.py` for the survivors that remained (the import-limit size text and the allowed-priorities clause of `_validate_import_board_behavior`; both are pure helpers with no database).

    The first pick went by file name and missed suites that run the module under other names, so the list was then chosen by coverage: every test file that names the module, the import or export endpoints, `_import_json` or `export_board` (`grep -lE` over `boards/tests/`, 103 files) ran once under `coverage run` with per-test contexts (`dynamic_context = test_function`, `include = */boards/views/import_export.py`), and each file's executed lines were compared with the union of the listed files.

    A file that runs no line of the module (outside import time) cannot kill a mutant of it; a file that runs only lines the list already runs can add a kill only through a stronger assertion, which this did not measure.

  | File | Decision | Why (lines of `import_export.py` it runs / of those, lines no listed file runs; SQLite time under coverage) |
  |---|---|---|
  | `test_import_input_limits.py` | listed | 1216 / 14; 1.6 s |
  | `test_comment_edit_history_3136.py` | listed | 1266 / 4; 1.2 s |
  | `test_computed_value_widgets_2664.py` | listed | 1008 / 4; 1.3 s |
  | `test_card_sections.py` | listed | 1227 / 3; 2.8 s |
  | `test_column_staleness_2916.py` | listed | 909 / 3; 1.7 s |
  | `test_weight_off_conversion.py` | listed | 1145 / 3; 3.4 s |
  | `test_comment_body_format.py` | listed | 1175 / 1; 3.7 s |
  | `test_enterprise_import_guards_1753.py` | removed (first pick) | 0 lines: it tests `visiban.enterprise_imports` and parses `settings.py`, `urls.py` and `asgi.py`, and it reloaded `visiban.urls` in every mutant run |
  | `test_import_bounded_work_2629.py` | removed (first pick) | 0 lines: it tests `boards.services.date_shift`, another module |
  | `test_block_category_3020.py`, `test_card_next_action.py`, `test_custom_field_sets_2570.py`, `test_dimension_states_2651.py`, `test_card_activity_retention_1799.py`, `test_card_blocked_state.py`, `test_card_external_ref.py` and the other files with 0 new lines | left out | they round-trip through import or export, but every line they run is already run by a listed file; each adds 0.3 to 3.7 s to every survivor's pass for a kill nobody measured |
  | `test_seed_analytics_history_2759.py`, `test_sample_boards.py`, `test_sample_endpoints.py`, `test_rbac_matrix_1573.py` | left out | 0 new lines and slow (111, 50, 11 and 27 s) |
  | `test_analytics_process_routing_2881.py`, `test_card_timeline_gates_2365.py`, `test_missing_coverage.py`, `test_flow_event_time_swimlane_2334.py`, `test_form_body_limits_2072.py`, `test_analytics_history.py`, `test_request_charset.py` | left out | 0 to 79 lines, none new: they name the endpoints for routing, size or charset checks |

- **Measurement.** Sixteen throwaway copies of the backend, one mutmut process each, mutated only the lines changed since `ebdeee035` (0-based ranges taken from `git diff -U0`) against the extended list, on SQLite (PostgreSQL could differ).

    `ebdeee035` is a seed-data commit of 2026-12-06 whose `import_export.py` is the one `15757d82b` (`Card.next_action`) left; the 12-06 weekly run measured `e686e8672`, which lacks those 5 lines, and `5617044cf` (the last change to the module on 12-06) added 24 more after it. So the 5 `next_action` lines counted as old code here and were not re-measured.

    This is a re-measure of the new code, not a mutant-by-mutant diff against the 12-20 run, although that diff is possible: every shard log of pipeline 3224438932 prints its survivor ids (job 19157155859, shard 34/50, lists 22: 506, 535, 593, ...), and they are ids of `import_export.py` at `e45e57c75`, the pipeline's commit, which is in the local history.

    Result (a 2026-12-20 morning run, before this MR's fixes): 443 mutants of the new code had a verdict, 437 killed and 6 survived, against about 557 new mutants, so about 80% were reached.

    The time box ended before the rest: shards 3 and 14 stopped at lines 4844 and 4994 of the 6182-line module and the others at about 6039, so the unreached part is more than the last 5 to 15% of lines in those two shards.

    The rest of the new mutants (about 114) were not measured, nor was the code merged into the module after the pipeline's commit (3834 mutants at `e45e57c75`, 3877 on `origin/main` at `6966cf691`). Both are tracked by #3283.
- **The 6 survivors.** 5 are killed by `test_import_export_mutation_gaps_3277.py`. The sixth, `(max_bytes * 10 + 512) // 1024` to `+ 513` in `_format_import_limit`, is equivalent: `10n + 513` is odd and never a multiple of 1024, so the floor never changes.

    The `512` sits on its own line with `# pragma: no mutate`, which hides only that constant (the `*`, `10`, `//` and `1024` mutants stay counted).
- **What this MR claims about the floor.** Nothing is proven, and this MR does not claim the floor is met.

    The lower bound: of the 6 survivors, 5 are now killed and 1 is excluded (it leaves the denominator, it is not a kill), so counting the 220 new kills of the 12-20 run as the only ones already in the old numbers, this re-measure adds at least 437 + 5 - 220 = 222 kills, about 4601 merged.

    The denominator is the 12-20 one (5070) with the 43 mutants of the code merged since (3834 to 3877 in `import_export.py`) and without the excluded one: 5112. Every unmeasured mutant (the about 114 above and the 43) counts as a survivor in this bound, so 4601 of 5112 = 90.0%, and the floor needs 0.9 x 5112 = 4600.8, that is 4601: a margin of 0 kills.

    A figure of about 92.9% extrapolates the 98.6% kill rate of the 443 measured mutants to all the new ones and is a projection, not a measurement. The weekly run of 2026-12-27 is the proof; until it reports, treat the floor as not met. The unmeasured remainder is #3283.
- **Cost, against the budget that applies.** The limit is not the job's `timeout` but `RUN_BUDGET_S` in `mutmut_config.py` (125 minutes when the 2026-12-20 numbers below were measured; raised to 140 minutes, with the job `timeout` from 150m to 165m, in #3277), shared by every mutmut attempt of a shard (see [the wedged-worker section](mutation-testing-ci-job.md#a-dead-mutant-worker-no-longer-hangs-the-shard-2925)).

    When it runs out the supervisor kills mutmut, the untested mutants stay untested and the report exits 2 ("not measured"), which is worse than exit 1 (below the floor); raising the job `timeout` alone does not move it, so both were raised together.

    In pipeline 3224438932 the 29 `import_export` jobs (22/50 to 50/50) took 64.1 to 114.1 minutes, 8 of them more than 108. The slowest, 34/50 (job 19157155859), ran `python mutmut_config.py run` from 10:32:48 to 12:26:18, 113.5 of the 125 minutes (11.5 left), for 132 mutants: 110 killed, 22 survived.

    Its baseline pass of the old list took about 108 s, so a survivor costs about 100 s there and a kill about (6810 - 108 - 22 x 100) / 110 = 41 s on average.
- **What the extended list costs.** One pass of the old list (23 files) on local SQLite: 21.0 s (968 tests); the extended list (56 files): 49.7 s (1577 tests), 2.4x.

    Postgres adds `DeletedHistoryIndexPlanTests` (`test_export_deleted_history_2581.py`, about 94,100 rows and `ANALYZE`; it skips on SQLite): that file took 11.6 s on the local Postgres (3.4 s the index-plan test, 7.9 s the chunk test).

    At the old split the slowest shard would need about 148 minutes on a realistic count (its 110 old kills at 41 s, about 13 newly killed mutants at about 150 s, about 9.5 survivors at 2.4 x 100 s, 4 minutes of baseline), so the extended list alone does not fit.
- **The headroom this MR adds.**

    (1) **Shards:** `import_export` goes from 29 to 34 shards, taken from targets that ended far inside the budget in the same pipeline: `permissions` 3 to 1 (jobs of 12 to 17 minutes), `card_movement` 2 to 1 (9 minutes each), `cards` 16 to 14 (jobs of 42 to 74 minutes, about 84 at 14). That deals about 114 mutants to each `import_export` shard instead of 132 (-14%), and brings the realistic estimate for the slowest shard to about 126 minutes: still about at the budget.

    (2) **Order:** pytest-django runs the tests that need no database after every database test, whatever order the list gives, so a mutant only a pure-helper gap test kills (most of the `*_mutation_gaps_*` files are `SimpleTestCase`) paid for the whole database part first: 19.8 s of the old list on SQLite, and it would have been 47.2 s with the extended list.

    The runner now loads `backend/mutation_order.py` (`-p mutation_order`), which moves those 187 tests (0.3 s together) to the front without changing the set of tests, so such a kill costs about 0.3 s plus startup.

    The extended list passes in that order (1574 passed, 3 skipped).

    How many kills only a no-database test makes was not measured, so this saving is not counted in the estimate above; at about 89 s saved per such kill in CI (19.8 s x the 4.5 CI/SQLite ratio of the old list), about 4 of them per shard bring the slowest shard under 120 minutes.
- **What is not proven.** The per-mutant CI costs are one shard's averages scaled by local SQLite ratios, and the slowest-shard figure assumes the old kills cost what they did on 12-20. The 2026-12-27 weekly run is the measurement.

    Step (1) below was applied ahead of that run (`RUN_BUDGET_S` was then `140 * 60` and the `backend-mutation` job's `timeout:` `165m`; #3276 raised them to `155 * 60` and `180m` after the 2026-12-25 run, with 25 minutes for setup, `mutmut results` and the export, which take under 3 minutes of a job; no project runner caps the job timeout and the SaaS limit is 3 hours), so the budget is now 155 minutes.

    If an `import_export` shard on the 2026-12-27 run uses more than about 145 of the 155 minutes, in this order:

    - (1) done; the next raise would need the 3 hour limit rechecked;
    - (2) move one or two more shards from `cards` to `import_export` in `TARGETS` (the `parallel:` total stays 50);
    - (3) re-balance by cost, since the dealing is round-robin and the cost is not even.

    More than 50 shards is not available. Do not drop whole test files that kill mutants.

## 2026-12-25 run: above the floor, not fully measured

A manual play of the weekly job on `main` at `e013dd97b` (pipeline 3247094165, report job 19310636804).

| Target | Adjusted score | Survived | Unmeasured |
|---|---|---:|---:|
| `permissions` | 89.9% (213/237) | 24 | 0 |
| `cards` | 98.7% (977/990) | 13 | 0 |
| `card_movement` | 100% (78/78) | 0 | 0 |
| `import_export` | 95.8% (4017/4192) | 175 | 227 of 4419 |
| **Merged** | **96.1% (5285/5497)** | **212** | **227** |

**Worst case:** count every unmeasured mutant as a survivor: 5285 / (5497 + 227) = 5285 / 5724 = 92.3%, above the 90% floor. The report still exited 2 (not measured), because `import_export` shards ran out of the 140 minute `RUN_BUDGET_S`.

### The shards that hit the run budget

13 of the 34 `import_export` shards logged `SUPERVISOR: wall-clock budget spent`. The mutant counts are each shard's own (`killed` plus `survived` against its share of 4419), not its `untested` figure, which includes other shards' mutants. The share not measured adds up to the 227.

| Job (`backend-mutation`) | `import_export` shard | Runner | Job minutes | Mutants measured |
|---|---:|---|---:|---:|
| 17/50 | 1 | `gitlab-runner-dell-02` | 141 | 129 of 130 |
| 24/50 | 8 | `gitlab-runner-dell-01` | 141 | 124 of 130 |
| 25/50 | 9 | `gitlab-runner-dell-01` | 141 | 127 of 130 |
| 28/50 | 12 | `gitlab-runner-dell-01` | 141 | 122 of 130 |
| 31/50 | 15 | `gitlab-runner-dell-02` | 141 | 123 of 130 |
| 32/50 | 16 | `gitlab-runner-dell-01` | 141 | 59 of 130 |
| 33/50 | 17 | `gitlab-runner-dell-02` | 141 | 81 of 130 |
| 34/50 | 18 | `gitlab-runner-dell-01` | 141 | 112 of 130 |
| 35/50 | 19 | `gitlab-runner-dell-01` | 141 | 113 of 130 |
| 38/50 | 22 | `gitlab-runner-dell-03` | 141 | 128 of 130 |
| 40/50 | 24 | `Runner-03-NUC` | 140 | 129 of 130 |
| 46/50 | 30 | `gitlab-runner-dell-02` | 141 | 120 of 130 |
| 50/50 | 34 | `gitlab-runner-dell-01` | 141 | 95 of 129 |

- **Runners:** 11 of the 13 ran on `gitlab-runner-dell-01` or `-02`, while several merge request pipelines shared the runners. The seven `import_export` shards on `gitlab-runner-nuc-2` all finished, in 74 to 111 minutes. One run cannot separate the runner from the load on it.
- **The change (#3276):** `cards` 14 to 11 shards, `import_export` 34 to 37, `RUN_BUDGET_S` 140 to 155 minutes, job `timeout:` 165 to 180 minutes (see [Shard arithmetic](mutation-testing-ci-job.md#shard-arithmetic)).
- **What it buys:** (155 / 140) x (37 / 34) = about 1.2x the time per mutant. That is enough for the shards that missed by up to about 18 mutants. It is **not** enough by itself for the three that measured 59, 81 and 95. The re-split also deals different mutants to each shard.
- **Not proven:** this run does not show that the next one fits. The next run at a quiet hour is the proof.

### `permissions` and `cards` survivors (#3276)

All 24 `permissions` and 13 `cards` survivors are killed. None was excluded by pragma.

| Survivors | Count | Killed by |
|---|---:|---|
| `permissions`: admin-only swimlane threshold redaction (#2217) | 24 | `test_swimlane_field_thresholds_2217.py`, which existed but was not listed |
| `cards`: partial dimension plan write (#3479) | 9 | `test_dimension_plan_patch_3479.py`, which existed but was not listed |
| `cards`: `set_block_until` reason default, denial text and hook name; an empty plan `PATCH` with no plan | 4 | new `test_mutation_gaps_3276_r2.py` |

The deny path of `without_admin_only_lane_thresholds` with an input missing (no role, no flag, a malformed id) is already asserted by `test_swimlane_field_thresholds_2217.py`.

Measured locally on SQLite: each survivor was applied alone with mutmut 2.5.1 to a throwaway copy of the repository, and the files above were run with `-x`, after passing unmutated. The whole target was not re-run.

### `import_export` survivors and unmeasured mutants (#3277, #3283)

**Method.** Each of the 175 survivors and 227 unmeasured mutants was applied alone (mutmut 2.5.1, the same ids as CI) to a throwaway copy of the repository at `e013dd97b`, on SQLite. The tests run were those in `_IMPORT_EXPORT_TESTS` whose coverage reaches the line, after the two new files. A failure that was an `ERROR` or came from `test_concurrent_imports` did not count: that test was removed and the mutant run again. "New code" is a line added since the 2026-12-06 run.

| Group | Total | Killed | Excluded (pragma) | Left |
|---|---:|---:|---:|---:|
| Survivors, new code | 107 | 89 | 5 | 13 |
| Survivors, old code | 68 | 40 | 0 | 28 |
| Unmeasured, new code | 118 | 115 | 0 | 3 |
| Unmeasured, old code | 109 | 97 | 0 | 12 |

The kills come from test files already listed, from files that existed and are now listed, and from the new `test_import_export_mutation_gaps_3283.py` and `test_import_export_mutation_gaps_3283_db.py`.

**Excluded by pragma (5):** four `getattr` setting defaults (attachment count and bytes, reference cap, `DEMO_MODE`), which `settings.py` always defines, and `ROLE_RANK.get(current, 0)`, where `current` is always a key.

**Left in new code (16).** None has a pragma, because the line also holds mutants that a test does kill.

| Function | Mutants (line at `e013dd97b`) | Why no test can tell the difference |
|---|---|---|
| `_plan_import_files` | 3616, 3617 (fallback name and type) | neither fallback is an allowed type, so the entry is skipped either way |
| `_plan_json_import` | 3862 (`schema_version` default) | 0 and 1 are both only compared with the supported version, 2 |
| `_plan_json_import` | 4085, 4086 (`name` default of a column and a swimlane) | an earlier check in the same function refuses a column or swimlane whose name is not text, so the default is never read |
| `_write_json_board` | 4352 (`+= 1` to `= 1` on `skipped["board_settings"]`) | the count is always 0 at that point |
| `_write_json_board` | 4481 (`added` starts at 1) | `_import_members` always overwrites it |
| `_write_json_board` | 4532 (priority default) | an invalid priority becomes `medium` |
| `_write_json_board` | 4613 (`and` to `or` on the attachment id) | the id is validated as an integer or null. With `or`, a null id is stored under the key `None`, which `remap_attachment_refs` never looks up because it only looks up integers |
| `_write_json_board` | 4956, 4993 (`event_type` default) | both defaults are unknown types and are skipped |
| `_write_json_board` | 4402 (in-memory rollup field) | the next statement writes the column, and the board is fetched again before it is returned (read from the code, not proven) |
| `import_board` | 5880, 5881 (file name and content type fallbacks) | neither fallback matches a format check, and both variables are assigned again |
| `_import_archive` | 5927 (`committed = None`) | only its truth value is read |
| `export` | 6876 (`"row"` tag in a dictionary key) | the tag only keeps the tuple apart from a hash string |

**Left in old code (40), not examined:** 28 earlier survivors and 12 earlier unmeasured mutants. The survivors are in `_import_csv` (8), `export` (7), `_csv_custom_field_cell` (3), `import_trello` (2) and eight other functions with one each. The unmeasured ones are in the OpenAPI declarations of `import_board` (5), `import_trello` (4) and `export_history` (2), and one in `_import_csv`. #3277 and #3283 ask only for new code.

**Projected merged score, not a measured one.** It adds this work and #3276 to the 2026-12-25 counts and assumes that no other mutant changes:

- `import_export`: (4419 - 5 excluded - 56 left) / (4419 - 5) = 4358 / 4414 = 98.7%.
- Merged: (5724 - 5 - 56) / (5724 - 5) = 5663 / 5719 = 99.0%.

**Not proven.**

- The weekly job was not run. It has to show the scores above, and that no shard runs out of the run budget with the added files.
- The export estimate's link count and throttle (#3512) reached `import_export.py` after this run. Their mutants were not measured; their suite, `test_export_links_left_out_3512.py`, is listed.
- Counts come from several local passes. A kill from a test that fails at random under load would be counted as a kill.
- A mutant left in old code was run against the tests that reach its line, not against every listed file.

## 2026-12-27 run: above the floor, fully measured

The scheduled weekly job on `main` at `0ad5dcc0b` (pipeline 3251643098, report job 19335080321), the first with #3276's 155 minute `RUN_BUDGET_S` and 37 `import_export` shards.

| Target | Adjusted score | Survived | Unmeasured |
|---|---|---:|---:|
| `permissions` | 100% (237/237) | 0 | 0 |
| `cards` | 100% (990/990) | 0 | 0 |
| `card_movement` | 100% (78/78) | 0 | 0 |
| `import_export` | 98.0% (4423/4511) | 88 | 0 |
| **Merged** | **98.5% (5728/5816)** | **88** | **0** |

The merged figure is 5725 killed plus 3 timeouts, over 5816 scored mutants (90 more excluded by pragma). The floor is 90%. All 50 shards and the report succeeded, so the report did not exit 2 and no shard ran out of the run budget. The longest shard job took 145 minutes, setup included.

The survivors are classified in [Third round](mutation-testing.md#third-round-2026-12-27-survivors-of-the-weekly-run-3283).

**Not measured.** #3447 changed `import_export.py` after `0ad5dcc0b` (the checks that stop an export once the client has gone). Its mutants have no verdict, and its suite, `test_client_disconnect_3447.py`, was not in the target's list for that run; it has since been added.
