# Load test: query plans and pooled connections

Plan checks for email login, movements history, tie-break ordering and card search, plus pooled connections and the filtered, grouped and ranged read scenarios.

**Why it matters:** these cover what a latency scenario alone does not explain.

## Email login: a plan check, not a latency scenario

> **Added in 1.3** (#1298).

`user_email_upper_idx` (#1222) serves the `email__iexact` lookup that `resolve_login_user` runs on every email login. #1222's own test uses a 1-row table with `enable_seqscan = off`, which proves the index is usable, not that the planner picks it at a real size. A latency scenario can't cover it: a successful login is two password hashes (hundreds of ms), which hide the 2-3 ms a sequential scan costs at 20k users.

So the `nightly-load-test` job ends with `scripts/check_email_login_plan.py --users 20000`. It:

- tops the users table up to 20,000 rows and runs `ANALYZE` (after every latency scenario, so the extra users cannot move a budget)
- runs the real `resolve_login_user` with an email whose case differs from the stored one
- captures the SQL it issues, and `EXPLAIN`s that statement with default planner settings

It fails unless the plan names `user_email_upper_idx` and has no sequential scan on `users`. A lookup rewritten to `LOWER` or `icontains` is what gets planned, because the SQL is captured, not copied. `--self-test` (run in the `nightly-load-test-selftest` member of `lint-selftests-python` and before the real run) proves the verdict fires on a seq-scan plan and passes an index plan.

Verified locally on PostgreSQL 17.11 with 20,000 users: with the index the plan is `Index Scan using user_email_upper_idx` (`resolve_login_user` p50 0.74ms, p95 1.41ms over 100 calls); with the index dropped it is `Seq Scan on users` (p50 4.27ms, p95 5.32ms) and the script exits 1.

## Movements history plans — #2237

Local run, PostgreSQL 17.11, the nightly fixture (`seed_demo_data --force --scale 20 --extra-boards 199 --with-notifications`): 24,919 movements on the load-test board, dated 2026-08-25 to 2026-11-16, 7,265 of them in the last 30 days. `EXPLAIN (ANALYZE, BUFFERS)` on the statements the endpoint issues.

The index these plans name, `movement_board_moved_idx`, was `(board_id, moved_at DESC)`, the `(board, -moved_at)` index #1961 refers to. Migration 0117 dropped it (#2408); see the tie-break section below.

| Request | Page query | Bare `COUNT` |
|---|---|---|
| First page | `Index Scan using movement_board_moved_idx`, `Index Cond: (board_id = 1)`, stops at 50 rows: 0.55ms execution, 380 buffer hits | `Seq Scan` on `card_movements`, `Filter: board_id = 1`, 24,919 rows: 2.5ms |
| Deep offset (18,650) | Same index scan, but it walks 18,700 index entries and joins each to the card and the other tables, then discards 18,650: 30.7ms execution, 26,088 buffer hits | Same seq scan: 2.7ms |
| `moved_after` 30 days back | Same index scan with `Index Cond: ((board_id = 1) AND (moved_at >= '2026-10-20 00:00:00+00'))`, stops at 50 rows: 0.42ms | `Bitmap Heap Scan` through `card_movements_moved_at_ad79ac03` (`moved_at >= ...`), 7,885 rows: 1.5ms |

- **The index serves the datetime-range filter.** The range sits in the `Index Cond` together with `board_id`, which is what the old `moved_at__date__gte` cast could not do (#1961).
- **Offset cost is linear in the offset.** Deep pages cost 55 times the first page (30.7ms against 0.55ms) because the joins run before the offset is discarded. A page 18,650 rows in is unusual for a person, but a client that pages through everything pays it for every page.
- **The bare `COUNT` is a full scan of the board's movements.** With one board in the table the planner is right to seq scan (every row matches); on a table of many boards it would use the index. It grows with the board's history, not with the filter, except when a date range is set.
- **The probe for rows with no `board`** (`board IS NULL AND card IS NOT NULL`, kept for rolling upgrades) is an index scan on the same index and takes 0.02ms.
- The ordering in this table is `moved_at` alone, as it was when it was measured. [#2400](https://gitlab.com/visiban/visiban/-/issues/2400) changed it; see the next section.

### Tie-break ordering — #2400

The seed writes many movements at the same instant, and so do bulk moves and imports. With `moved_at` as the only sort key, rows that tie have no defined order, so two page reads can return one row twice and skip another. The endpoint now orders by `moved_at DESC, id DESC`, and the card `/timeline/` breaks its ties on `id` the same way.

`movement_board_moved_idx` ends at `moved_at`, so it cannot hand rows back in the new order by itself. Local run, PostgreSQL 17.11, the dev stack's largest board copied 50 times inside a transaction that was rolled back (24,225 movements, copies landing in groups that share one instant), the endpoint's page query with its six `LEFT JOIN`s:

| Request | `(board_id, moved_at DESC)` only | With `movement_board_moved_id_idx` `(board_id, moved_at DESC, id DESC)` |
|---|---|---|
| First page | `Index Scan using movement_board_moved_idx`, then `Incremental Sort` (`Presorted Key: m.moved_at`) above the joins, stops after 70 rows: 0.51ms | `Index Scan using movement_board_moved_id_idx`, no sort, stops at 50 rows: 0.56ms |
| Deep offset (18,650) | Same, but the `Incremental Sort` sorts 276 groups of joined rows: 60.7ms, against 20.9ms for the old `moved_at`-only order on the same data | Plain index scan over 18,700 entries: 22.3ms |
| `moved_after` 30 days back | `Incremental Sort` above the index scan: 0.39ms | Plain index scan with the range in the `Index Cond`: 0.29ms |

- **The tie-break needs its own index.** Without it the first page stays cheap, because the sort stops at the first full group, but a deep page costs about three times the old order. Migration 0116 builds `movement_board_moved_id_idx` concurrently, and the plan is a plain index scan again with no sort node.
- **`movement_board_moved_idx` was a prefix of the new index, and migration 0117 drops it** (#2408). The plans above that name it were measured before the drop.
    - The new index has `board_id` first and `moved_at DESC` second, so it covers every access path the old one served.
    - A spot check on the dev database (PostgreSQL, 475 movements on the largest board, so plan shape only, not timings) created the new index and dropped the old one in a transaction that was rolled back.
    - The first-page query, the `moved_after` range query and `DELETE ... WHERE board_id IN (...)` (with sequential and bitmap scans disabled for the delete, since the table is tiny) all chose `Index Scan using movement_board_moved_id_idx` with `board_id` in the `Index Cond`.
- The table above is a one-off probe on synthetic ties, not the nightly fixture, so its absolute numbers are not comparable with the #2237 table. The `board_movements*` budgets were re-derived from job 18346366386, which ran with the new order.

These are laptop numbers. They show the plans, not budgets: the budgets come from a NUC run.

## Card search plans — #2063

Local run, PostgreSQL 17.11, the nightly fixture (3,987 cards on 200 boards, not the 60k rows #2063 quotes). The statement is the endpoint's own (`board_id IN (...)`, `ORDER BY updated_at DESC, id DESC`, `LIMIT 51`), captured from the view.

| Viewer and term | Plan | Execution |
|---|---|---|
| `demo2` (one board), `the` or `a` | `Index Scan using card_board_updated_idx`, `Index Cond: (board_id = 1)`, `Filter: ... ~~* '%the%'`; stops after 52 rows, then an `Incremental Sort` | 0.9ms |
| `demo2`, `zq` (no match) | `Index Scan using cards_board_id_e67672f3`, filter on both `ILIKE`s, `Rows Removed by Filter: 2395` | 5.0ms |
| `demo2`, `Q3 roadmap` (selective, no match) | `BitmapOr` of `card_title_trgm_idx` and `card_desc_trgm_idx`, then `Bitmap Heap Scan` | 0.18ms |
| `demo3` (200 boards), `the` or `a` | `Seq Scan on cards` (3,980 rows, `board_id = ANY (...)`), top-N heapsort | scans every row |
| `demo3`, `zq` | `Seq Scan on cards`, 3,987 rows removed | scans every row |
| `demo3`, `Q3 roadmap` | `BitmapOr` of both trigram indexes | index lookup only |

- **A broad term is not slower for the one-board viewer.** The index walk in `updated_at` order finds 51 matches in 52 rows. The only slow case there is a term that matches nothing and isn't selective enough for the trigram indexes (`zq`, two characters, 5ms).
- **The many-board viewer scans the table for any broad term.** This is the scan-and-sort plan #1805 expected for that viewer, and the `card_search_multi_board` scenario times it. This run did not compare it with a pre-#1809 build.
- **`ILIKE` against `UPPER(col) LIKE UPPER('%term%')`, per row.** Forcing a sequential scan (`enable_indexscan` and `enable_bitmapscan` off) over all 3,987 cards for `the`: median execution 7.3ms for `ILIKE`, 6.7ms for the old form, 7 runs each, about 8% more per row.
    - That does not reproduce the 184ms against 112ms #2063 saw on 60k rows (64% more).
    - The fixture here is 15 times smaller, so a per-row cost that shows only at scale, or at 60k's cache behavior, is not ruled out by this run. The 60k-row run below measures it.
- **The `card_search` budget was unchanged at 105ms at that derivation** (the baseline now holds 100ms). It was re-derived from NUC job 18170442650 (measured p95 73.2ms against 73.1ms before), so `ILIKE` and the trigram indexes did not move the one-board number.

### At 60k rows (2026-12-26)

**The slowdown is real, and at this size it is milliseconds.** Laptop, not a NUC figure: PostgreSQL 17.11 in a throwaway container, load1 about 12 from other work, 61,975 cards (the CI seed with `--move-preview-group`, every card then copied four times), descriptions averaging 71 characters. 11,975 cards match `the`.

Each statement ran under `EXPLAIN (ANALYZE)` with the two forms interleaved; medians of 7 (endpoint) and 9 (full scan) runs.

| Read | Term | `ILIKE` | `UPPER ... LIKE` |
|---|---|---|---|
| Full scan (`count(*)`, no bitmap or parallel plans) | `the` | 35.4ms | 28.9ms |
| Full scan | `a` | 17.6ms | 12.1ms |
| Full scan | `th` | 32.4ms | 26.6ms |
| Full scan | `qz` (no match) | 36.9ms | 30.8ms |
| Endpoint id read, viewer of 4 boards (about 50,000 cards) | `the` | 20.7ms (trigram `BitmapOr`) | 8.1ms (`Seq Scan`) |
| Same | `a` | 11.9ms | 7.0ms |
| Same | `th` | 12.3ms | 8.3ms |
| Same | `qz` | 12.3ms | 8.5ms |
| Same | `roadmap` (selective) | 0.1ms | 8.3ms |

- **Per row,** `ILIKE` costs 20 to 45% more on a full scan.
- **On the endpoint,** a broad term can also get a worse plan: `the` chose the trigram indexes under `ILIKE` and was 2.6 times slower than the old form's scan.
- **Selective terms** are far faster with `ILIKE`, which is what #1809 was for.
- **One-board viewers** were unaffected for `the`, `a` and `th`: about 0.1ms under both forms, walking `card_board_updated_idx`.
- **Limit of the figure:** real descriptions are longer than this fixture's, which raises the per-row cost of both forms. The issue's 184ms against 112ms was not reproduced in absolute terms.
- **No minimum term length (owner ruling 2026-12-27, #2063).** The board search box and `GET /api/v1/cards/?search=` enforce none; the [card relation pickers](../features/card-relations.md) keep their own 2-character minimum. Every broad or 1-2 character read measured here was under 40ms at about 62,000 cards.

!!! note "Since #3076"
    The plans above are those of the one-statement card read. The page is now picked by a lean id read and only the page's cards are read in full, so the per-card joins and subqueries never run for every match. See [the `card_search` plan flip](nightly-load-test-card-search-history.md#the-card_search-plan-flip--3076).

## Pooled connections

> **Added in 1.3** (#1958).

The nightly job runs unpooled: `DATABASE_POOL` is unset and so is `CONN_MAX_AGE`, so every request opens its own PostgreSQL connection. The latency budgets therefore do not exercise the [connection pool](../administration/sizing.md#database-connection-pool).

To measure the pooled path, run the load test against a backend started with `DATABASE_POOL=true` (and, if needed, `DATABASE_POOL_MAX_SIZE`) in its environment. No pooled run has been recorded yet (tracked in #2035, along with a saturation check, pgBouncer and the default decision), so the budgets make no claim about it.

### Filtered, grouped and ranged reads — #2785

Parameter forms that no other scenario sends. All run on the load-test board as `demo2`, after every other scenario, so no earlier scenario's peak RSS changes. Their budgets came from job 19141221967 ([#2993](https://gitlab.com/visiban/visiban/-/issues/2993), see [Pending budgets](nightly-load-test.md#pending-budgets)).

| Scenario | Request | Why |
|---|---|---|
| `flow_overview_group_swimlane`, `flow_overview_group_label` | `metrics/overview/?days=90&limit=300&group_by=swimlane` or `label` | The breakdown does work an ungrouped read skips |
| `flow_overview_swimlane_filter`, `flow_overview_label_filter` | the same with `swimlane_id` or `label_id` | The swimlane is the timeline sample card's; the label is the one most cards carry |
| `flow_overview_date_range` | `metrics/overview/?from_date=&to_date=&limit=300`, 60 to 30 days ago | A range that doesn't end today |
| `flow_overview_365` | `metrics/overview/?days=365&limit=300` | The widest rolling range |
| `flow_cumulative_flow_day` | `metrics/cumulative-flow/?date=`, 30 days ago | The day drill-down on a board with little archived history (`aged_flow_cumulative_flow_day` is the aged one) |
| `board_movements_exclude_type` | `movements/?exclude_type=archived,unarchived` | [The child board preview's form](nightly-load-test.md#the-child-board-previews-reads-2739) |
| `board_movements_swimlane` | `movements/?swimlane_id=` | One swimlane out of 200, so most of the newest-first rows don't match |

The grouped, filtered and ranged variants are measured through `metrics/overview/`, the one request the Analytics overview makes, not once per chart endpoint.

- **Iterations:** the `flow_*` ones take the aged iteration count (10 timed, 2 warmup, so p95 is the slowest sample) and are memory-gated; the two movements pages take the same 40 and 5 as the other movements scenarios.
- **Cost:** this adds 174 requests. The runtime it adds is estimated at one to two minutes on the NUC and has not been measured.
- **Failures:** the whole run fails before timing anything if the board has no label, and fails before these scenarios if the chosen swimlane has no movements.

Not covered, and why:

| Path | Reason |
|---|---|
| `group_by=custom_field` | The load-test board has no custom fields |
| `movements` with `parent_id` | No fixture has linked cards with movement history |
| `group_by=parent` and `metrics/*?parent_id=` ([#2754](https://gitlab.com/visiban/visiban/-/issues/2754)) | The load-test board has no parent links, and the linked board's cards have no movement history, so no fixture has parent-linked flow data to group or filter |
| MCP `board_flow_metrics`, `aging_cards`, `needs_attention` and `throughput_forecast` | The job doesn't set `MCP_SERVER_ENABLED`, and the script has no MCP client |
| Multi-user contention for the analytics slot | Needs one token per user, which only the [exit run](nightly-load-test-exit-run.md#exit-run-absolute-bars-for-the-analytics-beta-exit--2588) provisions |
| A gated-stage board | No new scenario needed: the load-test board has had a gated stage since [#2405](https://gitlab.com/visiban/visiban/-/issues/2405) (three sub-columns on "Doing", with gate transitions), so every `flow_*`, summary and analytics scenario on it already runs the gated path |

**Yes, but:**

- **`group_by=custom_field`:** adding custom fields changes the board every other budget on it was derived from.
- **`movements` with `parent_id`:** the linked board's cards are bulk-created with no movement history, and the load-test board has no parent links. The page would be empty.
- **MCP `board_flow_metrics`, `aging_cards`, `needs_attention` and `throughput_forecast`:** whoever adds one must stay under `MCP_THROTTLE_COMPUTE_RATE` (30 a minute by default, with no `DEBUG` bypass).
- **Multi-user contention:** the exit run covers the burst, manually. The nightly runs at `ANALYTICS_MAX_CONCURRENT=2`, not the shipped 1.
