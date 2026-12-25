# Load test history: card search in December 2026

Investigations of the December 2026 `card_search` tail, p50 drift and plan flip.

**Why it matters:** the fixes and the database statistics behind them are recorded here.

## The December 2026 `card_search` tail — #3007

**Verdict: the slow requests are full (generation 2) garbage collections, and about half of each one was spent walking the last `board_full` response, which the process kept alive. That retention is fixed. The rest of the pause is walking the objects Django creates at startup; `gc.freeze()` would remove most of it, and is measured below but not shipped.** **Superseded (#3008):** the fix made full collections more frequent and the gate kept failing, so `gc.freeze()` now ships; see [the next section](#the-december-2026-card_search-tail-after-the-fix--3008).

The 2026-12-09 run failed `card_search` on both passes (p95 114.1ms, then 169.1ms, budget 100ms) on a quiet host. Across the eight scheduled runs from 12-01 to 12-09, p99 sat at 185-244ms against a p50 of 77-92ms: a few of the 40 timed requests were always about 100-130ms slower, and whether the 38th sample (nearest-rank p95) caught one decided the gate. The same shape shows on `card_search_multi_board`, `card_timeline_counts`, `board_movements_deep` and `cards_archived`, all measured after `board_full`.

### What the slow requests do

Measured locally on a scale-20 fixture (PostgreSQL, `runserver --noreload`, `DEBUG=True`, as in CI), running `board_list`, `board_full` and `card_search` in the nightly's order, 45 requests each, twice, with a middleware recording per-request time, queries and collector pauses (`gc.callbacks`):

- Slow and fast `card_search` requests ran the same 9 queries in the same time (21-24ms). The only difference was a full collection.
    - 4 of 80 timed requests ran one, and each paused 56-64ms. Every fast request paused about 1.4ms.
    - One full collection about every 20 requests is enough to put two or three in 40 samples.
- After `board_full`, about 107,000 objects stayed alive: the last `BoardViewSet`, its request and response, and every `Card`, `Board`, `User` and `ModelState` it loaded. Each full collection walked them.

### Root cause

drf-spectacular's `@extend_schema` on a viewset action passes a schema *class* in the action's init kwargs. On every request Django's `View.__init__` sets it as `view.schema`, and DRF's `ViewInspector.__set__` then runs `other.view = instance` with `other` being that class.

Assigning `view` on the class replaces the inherited property with a class attribute, so each decorated action pinned its last view, and through it the last response, for the life of the process. Every later full collection paid for it on every endpoint, and the memory stayed allocated.

#1807 had noticed the retained response ("The previous response staying in memory") but measured only `board_full` itself, whose own garbage is a reference cycle either way.

**The fix** (`visiban/schema_view_ref.py`, installed from `BoardsConfig.ready()`): `__set__` no longer binds `view` when the schema is a class. drf-spectacular's generator never reads `view` from the class; it instantiates the class and binds the instance (`SchemaGenerator.create_view`). The generated OpenAPI schema is byte-identical. `boards/tests/test_schema_view_ref_3007.py` proves no `BoardViewSet` outlives a `/full/` request, with a counterfactual that fails without the patch.

### Measured, local

Full-collection pause on a `card_search` request, same fixture and order, 80 timed requests per arm:

| Arm | Pause per full collection | `card_search` p50 / p95 | `board_full` p50 |
|---|---|---|---|
| Before | 56-64ms | 53.2 / 109.5ms | 707ms |
| With the fix | 35-37ms (64-66ms for the first one after `board_full`, which frees its garbage) | 54.6 / 89.1ms | 710ms |
| `gc.freeze()` after startup, without the fix | 21-28ms | 58.8 / 83.8ms | 655ms |
| The fix and `gc.freeze()` | 8-9ms (31-33ms for the first one after `board_full`) | 58.1 / 65.2ms | 658ms |

The fix removes the retained part. It doesn't remove the startup part: about 190,000 objects that Django and the app create at import and that every full collection walks. `gc.freeze()` after startup moves them out of the collector's reach.

It isn't shipped here, because it is a process-wide policy change (both `wsgi.py` and `asgi.py`, and many tests import `visiban.asgi`), and #1807 recorded "no work on collector tuning is planned".

On the NUC, the pause was about 130ms before the fix. If it scales as it did locally, the fix alone leaves about 75ms, so a run whose 40 samples catch three full collections can still breach `card_search` until `gc.freeze()` or a budget re-derivation from a NUC run decides it.

That NUC re-measure and decision are tracked in [#3008](https://gitlab.com/visiban/visiban/-/issues/3008). The budget is unchanged.

### The p50 drift

`card_search` p50 rose from about 67ms (baseline job 18346366386, 2026-11-25) to 77-92ms. Between `f22f8d19a` and `04155e10` the cross-board card query's serializer gained `dimension_plans`, `dimension_states`, `reference_count`, `entry_override_at`, `entry_override_reason` and `next_action`, with their prefetches (#2656, #2890, #2893).

That is the likely driver, but it isn't measured here: the step needs an A/B of the two commits on one database, ideally on a NUC. That bisect is tracked in [#3064](https://gitlab.com/visiban/visiban/-/issues/3064). **Superseded (#3064):** measured; about half of it was the entry-override visit bound (#2656) and is fixed, see [the December 2026 `card_search` p50 drift](#the-december-2026-card_search-p50-drift--3064).

## The December 2026 `card_search` tail after the fix — #3008

**Verdict: the #3007 fix made each full garbage collection shorter but more frequent, so more of the 40 timed `card_search` requests ran one, and the 38th sample (nearest-rank p95) became a collection on every run. `gc.freeze()` after startup now ships, on by default, and removes most of each pause. No budget changed.**

After #3007 merged on 2026-12-09, the scheduled run failed three nights running (12-10, 12-11, 12-12) on `card_search` and `card_search_multi_board` only, on a quiet host (load1 about 0.9, cpu 7% on 12-12):

| Run (main) | `card_search` p50 / p95 / p99 (budget 100ms) | `card_search_multi_board` p50 / p95 / p99 (budget 130ms) |
|---|---|---|
| 12-10 (`152589d41`) | 100.7 / 173.5 / 254.8 | 105.0 / 175.7 / 197.7 |
| 12-11 (`0ce0999c4`) | 79.2 / 139.7 / 191.2 | 104.2 / 160.7 / 165.4 |
| 12-12 (`48aa419e1`) | 79.4 / 138.8 / 194.8 | 102.8 / 158.8 / 166.4 |

Before the fix, `card_search` ran p50 77-92 / p95 80-116 / p99 185-244ms. So p50 didn't move, which rules out a new per-request cost on the search path (the #3017 serializer change in the same window included), but p95 moved into the slow cluster on every run. The other light scenarios measured after `board_full` show the new pause size on the NUC in their p99: `cards_archived` 79 → 138ms, `board_movements` 54 → 118ms, `notifications_list` 35 → 95ms, about 60ms each where it had been about 130ms.

### Why more requests hit a collection

CPython 3.12 runs a full collection only when the objects promoted into the oldest generation since the last full collection exceed a quarter of the objects that survived it (`long_lived_pending > long_lived_total / 4`, in `Modules/gcmodule.c`). The `board_full` response that #3007 stopped retaining was about 107,000 of those survivors. Removing it lowered the bar, while each `card_search` request still promotes about as many objects as before, so full collections came around sooner.

Measured locally on a scale-20 fixture (PostgreSQL 17, the Django test client in one process with `visiban.asgi` loaded, `DEBUG=True`, `board_list`, `board_full`, then three windows of `card_search`, each 45 requests with the first 5 discarded, per-request collector pauses from `gc.callbacks`). Each arm is a fresh process, and the three arms ran interleaved, twice, so each row covers six `card_search` windows. "Before" is the #3007 patch uninstalled (`schema_view_ref.uninstall()`) in the same tree, so only the retention differs:

| Arm | Survivors of a full collection | Full collections per 40 `card_search` | Pause each | `card_search` p50 / p95 | `board_full` p50 |
|---|---|---|---|---|---|
| Before #3007 | 294,442-294,458 | 2 in every window | 50-65ms | 31.5-32.8 / 33.9-37.0ms | 535-544ms |
| #3007 fix | 188,609-188,624 | 3 in every window | 30-36ms (54-56ms for the first after `board_full`) | 30.8-32.7 / 60.2-64.5ms | 539-541ms |
| Fix and `gc.freeze()` | 9,819-9,834 (179,166 frozen) | 3 in every window | 6-9ms (30-32ms for the first after `board_full`) | 31.6-32.5 / 37.2-40.5ms | 484-495ms |

Two collections in 40 sit at samples 39 and 40, above the nearest-rank p95. Three put one at sample 38, which is the p95. That is the whole regression: the pause halved (on the NUC from about 130ms to about 60ms), but it now always lands in the p95, and 60ms on top of a 79ms p50 is over the 100ms budget.

Freezing shrinks the survivor count to about 10,000, which could have made full collections more frequent under the quarter rule. In this measurement it didn't (3 per 40 in both arms), so the generation-1 count threshold is what paces them once the heap is frozen.

### The decision

`gc.freeze()` after startup ships, on by default (`visiban/gc_policy.py`, called at the end of `visiban/asgi.py` and `visiban/wsgi.py`). It reverses #1807's "no work on collector tuning is planned" for this one setting, because the pause it removes lands on every endpoint, not just one scenario, and the change has no feature effect. Nothing else about the collector changes (thresholds stay at Python's defaults).

- **Where it runs.** Production (`daphne visiban.asgi:application`) and the nightly load test (daphne's `runserver`, which loads `ASGI_APPLICATION`) both load `asgi.py`. `freeze_startup_heap()` imports the URLconf, and through it every view and serializer, then runs `gc.collect()` so startup garbage is freed rather than frozen, then `gc.freeze()`.
- **Where it doesn't.** About 15 test modules import `visiban.asgi`.
    - `GC_FREEZE_AFTER_STARTUP` defaults to off under pytest or `manage.py test` (the same `_TESTING` detection settings already use) and on everywhere else; the environment variable overrides either way. A missing setting means off.
    - `boards/tests/test_gc_freeze_3008.py` loads each entrypoint in a subprocess and asserts it froze, that the switch turns it off, that importing settings alone doesn't freeze, and that the test process never froze.
- **The cost.** Objects alive at startup are never freed by the collector afterwards. They were never going to be: they are modules, classes, URL patterns and settings. Peak RSS was not measured here; the nightly's peak-RSS budgets will show any change on the NUC.
- **Turning it off.** `GC_FREEZE_AFTER_STARTUP=false` ([Configuration](../administration/configuration-env-vars.md#environment-variables)).

### Budgets

Unchanged. The tail was not inherent: it was a collector pause, and it is now about 8ms locally instead of about 31ms. The derivation rule permits a re-derivation only once a tail is shown to be inherent, so none was made.

The `card_search` p50 drift (about 67ms at the 2026-11-25 derivation, 77-92ms since) is still unmeasured and still the smaller part of the headroom problem; see [The p50 drift](#the-p50-drift). **Superseded (#3064):** see [the December 2026 `card_search` p50 drift](#the-december-2026-card_search-p50-drift--3064).

**What the next NUC run should show.** `card_search` p95 within a few ms of its pre-#3007 fast cluster (about 85-95ms on a p50 near 79ms).

**Superseded (#3064):** the p50 was already 94-97ms on 12-13, so that prediction does not describe the current state; see [#3076](https://gitlab.com/visiban/visiban/-/issues/3076). The rest of the prediction:

- `card_search_multi_board` p95 near 110-115ms
- the p99 of `cards_archived`, `board_movements`, `board_movements_dated`, `card_timeline_counts` and `notifications_list` back near their p95
- `board_full` p50, which should fall by roughly 50ms

If `card_search` p95 then sits in the high 90s with no collection tail, the remaining gap is the p50 drift, not the collector.

## The December 2026 `card_search` p50 drift — #3064

**Verdict: the entry-override visit bound from [#2656](https://gitlab.com/visiban/visiban/-/issues/2656) re-inlined a subquery three times per card read, and that is fixed. It recovers about 6ms of a roughly 12ms serializer drift; the other 6ms looks inherent to the fields the query gained. A further step of about 15ms on the NUC on 2026-12-13 is unexplained and is tracked in [#3076](https://gitlab.com/visiban/visiban/-/issues/3076). This change is not shown to turn the nightly gate green. No budget changed.** **Superseded (#3076):** that step is a plan flip, not a code change; see [the `card_search` plan flip](#the-card_search-plan-flip--3076).

`card_search` p50 on the NUC rose from about 67ms at the 2026-11-25 derivation (`f22f8d19a`) to 94-97ms on 12-13, after #3008 removed the collector tail. The query count didn't move (8 queries on both builds), so the cost had to be Python per request.

### Cause

`_card_queryset()` reads a card's open visit to its column with one correlated subquery, `_open_visit_start()`: the movements that open or close a visit, their column-key joins, and a nested `EXISTS` for the creation row. `_column_entered_at` uses it.

#2656 bounded `entry_override_at` and `entry_override_reason` to the current visit with `created_at >= _open_visit_start()`, applied to both subqueries. Django inlines every reference to a subquery, so the card read's `SELECT` carried that movement subquery three times (9 reads of `card_movements` instead of 5, 14.0k characters of SQL instead of 8.8k), and resolved and compiled each copy on every request. The SQL time didn't change, because with no overrides the bound is never evaluated, but the Python time did.

### The fix

The override's bound is now "no visit event for the card after the override": no archive, no restore and no column-changing move dated after the override's `created_at` and not after now.

This is the same rule, because every override is written right after the movement that opened its visit (create, move and restore save the movement first). A card's override then belongs to its current visit exactly when nothing has opened or closed a visit since.

Only `entry_override_at` carries the bound. The reason subquery takes the newest override in the column, and the serializer returns `""` whenever `entry_override_at` is NULL, so an earlier visit's reason never shows. The response is unchanged.

`boards/tests/test_entry_override_on_card_2656.py` holds both versions to the same answer on each case where they could differ: a swimlane-only move, archive then a plain or forced restore, a future-dated (imported) move, out and back in by hand, and an override stamped at its move's exact instant. Those cases pass on both builds. A test pins the SQL shape (one `_visit_start` subquery, 6 reads of `card_movements`), and it fails on the old code.

### Measured

Measured on a laptop: the CI job's fixture (`seed_demo_data`, `LOAD_TEST_SCALE=20`, `LOAD_TEST_EXTRA_BOARDS=199`, about 6.2k cards and 48k movements) on PostgreSQL in the dev compose stack, with the Django test client in one process.

Each request was `GET /api/v1/cards/?search=the`, 5 warmups and then 60 timed, and the three builds ran interleaved, three rounds. The host was busy (load average about 20), so wall times varied 2x between rounds and aren't used.

The table gives per-request process CPU time, which the load barely moved: the spread across rounds is under 4ms. It also gives the time to compile the card read for 200 boards (`as_sql()`, median of 200).

| Build | `demo2` CPU p50 | `demo3` CPU p50 | Card read compile p50 | `card_movements` reads in the card `SELECT` |
|---|---|---|---|---|
| `f22f8d19a` (2026-11-25 derivation) | 38.5-42.1ms | 38.2-39.9ms | 3.9-4.2ms | 5 |
| `6a6018227` (main before the fix) | 51.9-53.9ms | 50.0-52.3ms | 7.2-7.9ms | 9 |
| The fix | 45.6-48.2ms | 43.7-46.0ms | 4.8-5.2ms | 6 |

Here the drift is about 12ms of CPU, and the fix takes back about 6ms of it.

The NUC agrees on the size of the first step: the #3008 table above shows a NUC p50 of 79.2ms and 79.4ms on 2026-12-11 and 12-12, at builds that already contained #2656, so the drift from `f22f8d19a` to just before 12-13 was about 12ms (67 to 79), the same as the laptop's.

The 94-97ms on 2026-12-13 (job 18920902375 at `49330cf96`; the re-measure gave a p50 of 94.1ms at a host load near 1.2) is a further step of about 15ms. This A/B neither reproduces nor explains it.

It is tracked in [#3076](https://gitlab.com/visiban/visiban/-/issues/3076). No prediction is made for the next NUC p50. **Superseded (#3076):** the 12-13 figure is not a code step; the card read has two plans and each run gets one from its ANALYZE sample, see [the `card_search` plan flip](#the-card_search-plan-flip--3076).

### The remainder

The remaining 6-7ms comes from the fields themselves. In a cProfile of 20 `demo2` requests on both builds (the profiler roughly doubles each figure):

- the prefetch step went from 31.8 to 39.5ms per request, including the `dimension_plans` prefetch;
- serializer `to_representation` went from 16.8 to 21.1ms, with twice the nested-serializer calls, for the `dimension_plans` and `dimension_states` lists on every card;
- `_annotate_item_counts`, the `attachment_count` and `reference_count` subqueries (#2890), took 3.2ms;
- the cheaper override bound still takes 4.8ms;
- the per-row stale check (`_row_is_stale`) went from 0.45 to 1.5ms. `is_stale` was already in the payload, so this is its evaluation getting costlier, and the cause wasn't isolated.

`next_action` (#2893) is ruled out: it is a plain model column listed in the serializer's `fields` (`backend/boards/views/card_query.py:161`), with no subquery or prefetch.

The other items are the price of a field the payload now carries. None is a repeated cost like the one fixed here, and the response contract keeps them all. That "inherent" reading rests on the cProfile comparison above, not on an A/B with the fields removed.

No NUC run was done for this fix, so the gate is not shown to go green. [#3076](https://gitlab.com/visiban/visiban/-/issues/3076), since closed, was left open to:

- bisect the 12-13 step (`48aa419e1..49330cf96`)
- run the nightly on the NUC with this fix
- re-derive from that run per the derivation rule only if the remaining cost proves inherent

Budgets never change to fit. **Superseded (#3076):** the bisect is done; see the plan flip section. The NUC runs are recorded in [the closing runs](#the-closing-runs-2026-12-22-and-2026-12-23).

## The `card_search` plan flip — #3076

**Verdict: no commit in `48aa419e1..49330cf96` moved `card_search`. The card read had two plans, about 13ms apart locally, and which one a nightly run got depended on the random sample its one `VACUUM ANALYZE` took after the seed.**

**No statistic can fix the estimate that decides it (see [Which statistic decides](#which-statistic-decides)), so the fix is in the query shape:** the page is now picked by a lean id read that computes nothing per card, and only the page's cards are read in full ([The fix](#the-fix-a-lean-id-read-then-the-page)). Locally the one-board read no longer flips, and the many-board read got faster. No budget changed.

**The gate is not yet shown green on the NUC:** that needs a scheduled run on this build. **Update (2026-12-21):** the first scheduled run on this build was still red, on a slower host (a median 1.17x over the 20 other scenarios measured at load1 below 6); see [the first NUC run with the lean read](#the-first-nuc-run-with-the-lean-read-2026-12-21). **Update (2026-12-23):** the 12-22 and 12-23 runs passed; see [the closing runs](#the-closing-runs-2026-12-22-and-2026-12-23).

### The step is not in the code

Measured on a laptop with the #3064 method (the #3064 fixture, PostgreSQL in the dev compose stack, the Django test client in one process, `GET /api/v1/cards/?search=the`, 5 warmups and 60 timed requests, per-request process CPU time), with two changes:

- each request authenticates with a scoped token, as the nightly does
- the process imports `visiban.asgi` first, so a build that has #3008 freezes its startup heap as the nightly server does

Four arms, three interleaved rounds. Django 5.2.17 to 5.2.20 (#3065) is the one dependency change in the range, so each build ran on both:

| Build | Django | `demo2` CPU p50 (3 rounds) | `demo3` CPU p50 (3 rounds) |
|---|---|---|---|
| `48aa419e1` (12-12 run) | 5.2.17 | 15.9-16.6ms | 22.5-22.9ms |
| `48aa419e1` | 5.2.20 | 16.1-16.8ms | 21.8-23.2ms |
| `49330cf96` (12-13 run) | 5.2.17 | 16.5-17.5ms | 27.3-27.6ms |
| `49330cf96` | 5.2.20 | 16.7-18.0ms | 26.5-27.9ms |

`demo2`, the gated one-board scenario, moved by about 1ms, against the NUC's 17ms (79.4 to 96.5ms). Django moved nothing. Both builds ran the same 9 queries.

A second pass recorded each collection's pause through `gc.callbacks`, with 10 `board_full` requests first (the nightly's order), and added `49330cf96` with `GC_FREEZE_AFTER_STARTUP=false`.

- Every arm ran 4 full collections per 60 `card_search` requests, so #3008 did not make them more frequent. The full-collection pause per request fell from 1.9-2.0ms to 0.6-0.7ms with the freeze.
- `demo2` CPU p50 was 16.5-16.8 / 16.7-17.2 / 16.3-16.7ms (before, after, after with the freeze off).
- The `demo3` rise in the table (about 4.5ms at p50, none at the minimum) was 22.7-23.8ms with the freeze off in that pass, so it may come from #3008.

That is not evidence of a regression on the NUC: `card_search_multi_board` p50 went from 102.8 to 105.0ms across the same two runs, within noise. [#3076](https://gitlab.com/visiban/visiban/-/issues/3076)'s NUC runs re-checked it; see [the closing runs](#the-closing-runs-2026-12-22-and-2026-12-23).

### The NUC history says the same

First-pass p50 / p95 of every scheduled run from 12-03 to 12-20, with `card_timeline`'s p50 as a check on the host (it runs in the same server process and its query did not change):

| Run (main, runner) | `card_search` p50 / p95 | re-measure p50 / p95 | `card_timeline` p50 |
|---|---|---|---|
| 12-03 (`5a88b1f2`, Runner-03-NUC) | 76.5 / 80.7 | | 41.2 |
| 12-04 (`a41a62b9`, nuc-2) | 92.1 / 96.3 | | 41.2 |
| 12-05 (`55ca004f`, Runner-03-NUC) | 87.5 / 94.6 | | 40.7 |
| 12-06 (`e686e867`, nuc-2) | 77.5 / 84.4 | | 40.8 |
| 12-07 (`817d3998`, Runner-03-NUC) | 77.7 / 81.6 | | 41.0 |
| 12-08 (`8b6175bd`, Runner-03-NUC) | 86.6 / 93.0 | | 40.9 |
| 12-09 (`04155e10`, Runner-03-NUC) | 78.8 / 81.9 | | 41.0 |
| 12-10 (`152589d4`, Runner-03-NUC) | 100.7 / 173.5 | 95.1 / 100.4 | 41.1 |
| 12-11 (`0ce0999c`, nuc-2) | 79.2 / 139.7 | 80.4 / 138.8 | 41.0 |
| 12-12 (`48aa419e`, nuc-2) | 79.4 / 138.8 | 78.9 / 141.5 | 41.0 |
| 12-13 (`49330cf9`, nuc-2) | 96.5 / 105.5 | 94.1 / 101.4 | 40.9 |
| 12-14 (`d2f8d20c`, Runner-03-NUC) | 104.9 / 147.7 | 74.3 / 78.0 | 54.5 |
| 12-15 (`ae9e1ab5`, Runner-03-NUC) | 108.1 / 133.8 | 101.2 / 109.3 | 47.8 |
| 12-16 (`e90f7920`, nuc-2) | 99.1 / 109.7 | 93.4 / 99.4 | 40.9 |
| 12-17 (`024abe2b`, nuc-2) | 91.6 / 113.9 | 78.1 / 84.8 | 45.6 |
| 12-18 (`3f7ba380`, nuc-2) | 77.4 / 87.3 | | 41.8 |
| 12-19 (`ef255ceb`, Runner-03-NUC) | 93.4 / 104.7 | 93.5 / 101.1 | 42.1 |
| 12-20 (`e45e57c7`, nuc-2) | 96.3 / 106.4 | 94.6 / 104.2 | 41.9 |

The 12-16 to 12-20 rows were added later and are all before the fix below; the first run with it is [recorded separately](#the-first-nuc-run-with-the-lean-read-2026-12-21). 12-17 is the third unsteady-host run, after 12-14 and 12-15: its first pass came at host load1 about 7, with `card_timeline` at 45.6ms.

With the host steady (`card_timeline` at 40.7-42.1ms), the `card_search` p50 sits either near 77-79ms or near 87-101ms (the 104.9 and 108.1ms figures come from unsteady-host runs), and it goes back and forth: 12-04, 12-05, 12-08 and 12-10 were already in the upper group, all before `48aa419e1`. Within one run the re-measure agrees with the first pass, so the state is fixed for the run.

The exceptions, 12-14 and 12-17, are the host:

- **12-14:** every scenario in the first pass was slow (`card_timeline` 54.5ms, `cards_archived` 105.5ms against about 80ms), and the re-measure came back at 74.3ms.
- **12-17:** the first pass was at 91.6ms and the re-measure at 78.1ms.

Across 12-12 and 12-13 every other scenario was within 3% or faster, except `board_movements_deep` (+6%).

### The two plans

Measured on the full nightly fixture (`seed_demo_data --force --scale 20 --extra-boards 199 --with-notifications --aged-generations 4 --linked-boards --computed-values-board --share-link-board`, then `VACUUM ANALYZE`, as the job does), current main, PostgreSQL in the dev compose stack. Each round runs `ANALYZE` and then 25 timed `demo2` requests, and `EXPLAIN ANALYZE`s every statement the request issues. Ten rounds, same build, same data:

| Plan of the card `SELECT` | Rounds | Execution + planning | Request wall p50 |
|---|---|---|---|
| Walk `card_board_updated_idx` in cursor order, incremental sort, stop after 52 rows | 4 of 10 | 1.1-1.4ms + 4.1-5.1ms | 25.5-32.4ms |
| Read all 2,388 of board 1's matches through `cards_board_id_e67672f3`, hash-join the related tables, run the per-card subqueries for every row, sort, keep 51 | 6 of 10 | 13.3-15.4ms + 3.9-4.4ms | 35.9-51.2ms |

The other eight statements kept the same plan and time in every round.

The planner estimates 436-492 rows for `board_id IN (1) AND archived_at IS NULL AND (title ILIKE '%the%' OR description ILIKE '%the%')`; there are 2,388.

The estimate for a `%...%` pattern comes from testing it against the sampled most-common values and histogram, and `ANALYZE` samples 30,000 of the fixture's 72,562 cards (default `default_statistics_target` of 100), so each sample gives a slightly different estimate. Near this fixture's crossover, that is enough to change the plan. The slow plan runs the per-card subqueries (column entry, entry override, item counts) for every matching card before the sort, which is the 13ms; the fast plan runs them for 52.

The nightly runs `VACUUM ANALYZE` once, after the seed ([#2518](https://gitlab.com/visiban/visiban/-/issues/2518)), so one sample decides the plan for the whole run. `card_search_multi_board` filters on 200 board ids and isn't near the crossover, which is why it didn't move. Production runs its own `ANALYZE`s, so a one-board user there can get either plan too.

### Which statistic decides

Ten more rounds of `ANALYZE cards` and `EXPLAIN (ANALYZE, BUFFERS)` of the one-statement card read on the same fixture (PostgreSQL 17.11, migrated to `boards.0180`), `demo2`, `search=the`:

| Planner's estimate of the matches | Plan of the card `SELECT` | Rounds | Execution |
|---|---|---|---|
| 436-459 rows | `cards_board_id_e67672f3`, hash joins, sort, keep 51 | 6 of 10 | 15.4-22.3ms |
| 468-480 rows | `card_board_updated_idx` in cursor order, stop after 52 rows | 4 of 10 | 1.9-3.4ms |

There are 2,388 matches. The two plans' total costs were within about 1% of each other (`Limit` cost 3,667-3,679 against 3,711-3,714), and the breakeven sits between estimates of 459 and 468 rows.

- **The table statistics are right.** `description ILIKE '%the%'` matches 16,037 of the 72,562 cards (22%), and the planner estimates 16,164.
    - The fixture's descriptions come from 13 templates, and every card on board 1 uses one that contains "the", so all of board 1's cards match.
    - The planner multiplies board 1's open cards (estimated 2,125) by the table's 22%, which gives about 470, right at the breakeven. Each `ANALYZE` samples 30,000 of the 72,562 rows, which moves the estimate by about ±20 rows across it.
- **A larger sample does not help.** A higher per-column statistics target makes the 22% more precise, which moves the estimate toward 470 and keeps it on the knife edge. On a production board the same thing happens to any term whose match rate on one board differs from the table's.
- **Extended statistics are not used for `ILIKE`.** With `CREATE STATISTICS (mcv, dependencies) ON board_id, description FROM cards` and a fresh `ANALYZE`, the estimate for `board_id = 1 AND description = <one of board 1's descriptions>` went to 1,874 rows, but `board_id = 1 AND description ILIKE '%the%'` stayed at 516. PostgreSQL applies extended statistics only to equality and range operators, not to pattern matching. No index or statistics migration can supply the estimate.
- **The cost model makes the gap small.** Both plans read the same heap pages, but the walk of `card_board_updated_idx` is costed at 2,934 against 190 for `cards_board_id_e67672f3`: PostgreSQL discounts a multi-column index's heap-order correlation (0.998 for `board_id` here) by 0.75. So the ordered walk only wins on cost when the planner already expects many matches.

### The fix: a lean id read, then the page

`CardQueryViewSet.paginate_queryset()` now runs the cursor pagination on `only("id", "updated_at", "created_at")` of the filtered cards, then reads those ids in full with `_card_queryset()` and returns them in page order.

- **Why it holds:** the plan choice is made on a statement with no joins and no per-card subqueries, so whichever plan it gets does no per-card work beyond the filter.
- **The full read** selects by primary key, and the access scope and archived filter are re-checked on each loaded card in Python. With `board_id IN (...)` in the full read's `WHERE`, the planner read all of board 1 through `cards_board_id_e67672f3` to find the 51 ids (2.3-3.0ms against 1.6-1.7ms).
- **Page behavior:** a card moved off the caller's boards or archived between the two statements drops off the page, so a page can be shorter than the page size with `next_cursor` still set (see `docs/api/card-query.md`). Otherwise the rows and their order are unchanged.
- **Query count:** the endpoint issues one more query (11, from 10).

`EXPLAIN ANALYZE` of each statement after six fresh `ANALYZE`s, same fixture (in all six, the one-statement read drew the slow plan):

| Statement | `demo2` (1 board) | `demo3` (200 boards) |
|---|---|---|
| Before: one-statement card read | 15.4-21.9ms | 24.8-35.3ms |
| After: lean id read | 4.9-6.5ms (sort plan in 6 of 6) | 8.1-10.7ms |
| After: full read of the page by primary key | 1.6-1.7ms | 1.4-1.7ms |

The lean read took the sort plan in all 12 measured rounds (the 6 above and 6 more, 5.2-6.2ms), so its walk plan was never observed. A walk would stop after the page, but that is reasoning, not a measurement.

**Yes, but:** the sort plan reads every match on the caller's boards, so its cost grows with a board's matches where the lucky one-statement plan stopped after about 51 rows.

For terms that match nothing (`zq`, `Q3 roadmap`), both the old read and the lean read scan board 1 through `cards_board_id_e67672f3` on this fixture, 5.4-6.8ms. The trigram plan from [Card search plans](nightly-load-test-query-plans.md#card-search-plans--2063) is not chosen on this fixture before or after, so nothing is lost there.

Whole requests, `GET /api/v1/cards/?search=the`, Django test client in one process against the same database, `DEBUG=false`. Three interleaved cycles of 4 rounds per arm, each round a fresh `ANALYZE`, 5 warmups and 30 timed requests per user.

The laptop's load average was 27-38, so wall times are noisy. Rounds are grouped by the plan the one-statement read would have taken on that round's sample:

| Arm | Sample | `demo2` wall p50 | `demo3` wall p50 | CPU p50 (both users) |
|---|---|---|---|---|
| Before (`origin/main`) | fast plan (3 rounds) | 47.9-63.3ms | 75.2-97.8ms | 27.3-29.0ms |
| Before | slow plan (9 rounds) | 65.5-81.8ms | 77.0-100.3ms | 26.7-29.0ms |
| After | fast plan (3 rounds) | 52.4-65.3ms | 55.9-75.5ms | 27.2-29.0ms |
| After | slow plan (9 rounds) | 53.3-70.8ms | 49.6-63.7ms | 25.8-30.1ms |

The wall times overlap: on one board the slow plan's 65.5-81.8ms and the lean read's 53.3-70.8ms share a range, at a load average of 27-38, so this table alone does not show a win for `demo2`.

An earlier attempt at the same idea, a deferred-join page read, was recorded as tried and not shipped: its request p50 settled at 36.1-44.0ms, no better than the slow plan's range at the time. This result differs because the two figures measure different things. The `EXPLAIN ANALYZE` table above is the planner-level execution of the page read (15-22ms to 5-6ms on one board); the earlier figure and this table are whole-request wall times, where Python CPU (about 27ms) and noise dominate.

The lean read's sort over every match on the board costs about 5ms of SQL, which is why the one-board wall time moves little. Only a NUC run, which is quiet, confirms whether the one-board p50 improves. The walk plan of the lean read was never observed, so that it is cheap is expected, not measured. The NUC runs since are in [the closing runs](#the-closing-runs-2026-12-22-and-2026-12-23).

Python CPU per request did not move. The one-board request now sits near the old fast-plan state whatever the sample.

It pays about 5ms more SQL than a lucky sample did (the lean read reads all of the board's matches) and about 12ms less than an unlucky one. The many-board request no longer joins and sorts every match, and dropped by about 25ms.

### What this changes, and what it doesn't

- **The plan flip is fixed in the product, not in the fixture.** Production databases run their own `ANALYZE`s and could land either plan for a one-board user. The lean id read makes that choice harmless there too. A fixture-only fix, such as a higher statistics target in the load-test job, would have hidden that, and per [Which statistic decides](#which-statistic-decides) it would not even have held in the fixture.
- **[#3076](https://gitlab.com/visiban/visiban/-/issues/3076) owned the NUC verification and is closed** (see [the closing runs](#the-closing-runs-2026-12-22-and-2026-12-23)). The condition was that it closes when a scheduled NUC run on this build records `card_search` and `card_search_multi_board` p50 and p95. The budget is re-derived per the derivation rule only if that run is still red.

    **Update (2026-12-21):** the 12-21 run was on a loaded host and red. It neither closed #3076 nor re-derived the budget; the closing condition became the one under [What decides it next](#the-first-nuc-run-with-the-lean-read-2026-12-21).
- **No budget changed.** The slow plan's cost was not inherent, so the derivation rule doesn't apply. The `card_search_multi_board` budget was not tightened either.
- **Expected, not measured on the NUC:** a `card_search` p50 a few ms above the old fast state (77-79ms) on every run, rather than switching between that and 87-101ms, and a lower `card_search_multi_board`.
    - Gate verification is the next scheduled run on a build with this change; record its p50 and p95 for both scenarios here. If it is still red, re-derive per [the rule](nightly-load-test.md#budget-derivation-the-rule) from that run only, citing it.
    - **Update (2026-12-21):** that run is recorded [below](#the-first-nuc-run-with-the-lean-read-2026-12-21). It was red on a loaded host, and the rule's own conditions rule it out as a source for a budget, so none was re-derived.
    - **Update (2026-12-23):** the passing runs are recorded under [the closing runs](#the-closing-runs-2026-12-22-and-2026-12-23).
- **Scripts not committed.** The bench scripts are not in the repo. The A/B ran two Django processes per cycle, one per build, each doing `ANALYZE cards`, an `EXPLAIN` of the one-statement read to classify the sample, and the timed requests.

### The first NUC run with the lean read (2026-12-21)

**Verdict: still red, by 2.6ms on the re-measure, on a slower host than the two runs before it:** the 20 other scenarios measured at load1 below 6 ran a median 1.17x slower (range 1.03-1.44x), and the other 34 ran 1.09-2.84x.

Relative to that host, by a scaling estimate from one run, `card_search` got cheaper and `card_search_multi_board` got about 10ms faster outright. The run can't be used for a budget, and no budget changed.

Locally the remaining time is spread over the two reads, the prefetches and the serializer, with no repeated cost like [#3064](#the-december-2026-card_search-p50-drift--3064)'s found. The cost is not shown inherent and two directions to reduce it were not tried; nothing was changed in the code. [#3076](https://gitlab.com/visiban/visiban/-/issues/3076) stayed open for a later run ([the closing runs](#the-closing-runs-2026-12-22-and-2026-12-23)).

The scheduled run of 2026-12-21 (job 19169379243, pipeline 3226555719, main at `2547d7393`, Runner-03-NUC) is the first on a build with the lean id read. The two scheduled runs before it, both without the fix and both on a steady host, are the comparison:

| Run (main, runner) | `card_search` p50 / p95 (budget 100) | re-measure p50 / p95 | `card_search_multi_board` p50 / p95 (budget 130) | `card_timeline` p50 | host load1 at the search scenarios |
|---|---|---|---|---|---|
| 12-19 (`ef255ceb`, Runner-03-NUC), before | 93.4 / 104.7 | 93.5 / 101.1 | 104.0 / 106.7 | 42.1 | about 1.1 |
| 12-20 (`e45e57c7`, nuc-2), before | 96.3 / 106.4 | 94.6 / 104.2 | 106.2 / 117.0 | 41.9 | about 2.4 |
| 12-21 (`2547d739`, Runner-03-NUC), lean read | 93.7 / 108.5 | 92.2 / 102.6 | 95.3 / 104.7 | 47.8 | 4.8 |

- **The host was slower.** In the 12-21 first pass, the 20 other scenarios measured while load1 stayed under 6 ran a median 1.17x their mean p50 over 12-19 and 12-20 (range 1.03-1.44x).
    - Those 20 are from `board_list` to `flow_dwell`, plus `board_movements_swimlane` and `move_preview` (load1 at their start).
    - `card_timeline` and `card_timeline_counts`, measured right after the two search scenarios, ran 1.14x and 1.15x.
    - From `flow_blocked` on, load1 climbed as high as 19 and the later scenarios ran 1.1-2.8x slower; 15 of those, plus `flow_dwell` from the under-6 set, breached on the first pass and recovered on the re-measure.
- **Against that host, the search got cheaper.** `card_search` ran 0.99x its earlier p50 and `card_search_multi_board` 0.91x.
    - Divided by the adjacent 1.14x, that is about 82ms and 84ms on a host like 12-19's, near the old fast state (77-79ms) and about 20ms off the many-board read.
    - That is a scaling estimate from one run, not a measurement. The p95 got no such check: the re-measure's 102.6ms came at load1 5.5-5.7.
- **No budget from this run.** [Re-deriving the baseline](nightly-load-test.md#re-deriving-the-baseline-do-this-at-every-release-and-whenever-the-fixture-size-changes) step 3 takes figures only from a run whose `remeasure.recovered` list is empty, and this one has 16 entries. The derivation rule also needs the remaining cost shown to be inherent, and nothing below shows that.

#### Where the remaining time goes, measured locally

Measured on a laptop: the #3076 nightly fixture from [The two plans](#the-two-plans), migrated to `boards.0181`, PostgreSQL 17 in the dev compose stack, current main.

- One Django process with `visiban.asgi` imported first (so the startup heap is frozen, as on the server), `DEBUG=True` as in the job, the Django test client, token auth, `GET /api/v1/cards/?search=the`.
- Five warmups, then 60 timed requests per round.
- Each phase is timed by wrapping the method, with SQL time from `connection.execute_wrapper`.
- The laptop's load average was 9-15, so the figures are ranges across rounds, not single values.
- Four rounds for `demo2` and two for `demo3`, interleaved.

| Per request, p50 | `demo2` (1 board, 4 rounds) | `demo3` (200 boards, 2 rounds) |
|---|---|---|
| Whole request: wall / process CPU / SQL | 36.5-43.7 / 20.7-24.2 / 16.7-20.1ms | 36.0-37.3 / 18.3-19.0 / 18.4-19.2ms |
| Token lookup, group and board ids (3 queries) | 1.8-2.4ms SQL | 1.5-1.7ms SQL |
| Lean id read (1 query) | 5.4-6.1ms SQL, 0.7-0.8ms CPU | 8.8-8.9ms SQL, 0.8-0.9ms CPU |
| Building `_card_queryset()` for the page (no query) | 3.0-3.5ms CPU | 2.7-2.8ms CPU |
| Full read of the page by primary key (1 query) | 5.4-6.3ms SQL | 4.7-5.0ms SQL |
| Five prefetches (labels, checklist items, custom field values, blockers, dimension plans) | 4.2-5.4ms SQL | 3.2-3.8ms SQL |
| Rest of the page step: compiling, loading rows, prefetch bookkeeping | about 10-12ms CPU | about 8-9ms CPU |
| Serializing the 50 rows / rendering | 3.4-3.9 / 0.4ms CPU | 2.7 / 0.3ms CPU |

`EXPLAIN (ANALYZE, SUMMARY)` of the two card statements, nine runs each, `demo2`:

- **Lean id read:** planning 0.2-0.3ms, execution 4.7-5.8ms. It reads all 2,395 of board 1's cards through `cards_board_id_e67672f3`, tests the archived filter and both `ILIKE`s on each, keeps the 2,388 open ones (every one matches), and top-N sorts them to 51. The time is the pattern test on every match.
- **Full read by primary key:** a 10.0k-character statement, planning 2.1-2.7ms and execution 1.5-1.9ms for 50 rows. The rest of its wall time in the table is transfer and row loading.

So no single cost dominates. Compared with the old fast state:

- the lean read adds its 5-6ms pattern scan of every match (the cost [The fix](#the-fix-a-lean-id-read-then-the-page) predicted)
- the full read still builds, compiles and plans the whole annotated statement on every request (about 3ms to build, 2-3ms to plan, and part of the 10-12ms page-step CPU: in a cProfile of 40 requests, compiling the request's statements was about a quarter of the page step), which the old one-statement read did too

Nothing here is a repeated cost like the [#3064](#the-december-2026-card_search-p50-drift--3064) subquery, and nothing was removed or A/B'd away, so this neither shows the cost inherent nor finds a fix. Two directions were not tried:

- letting the lean read stop early (the planner doesn't choose the index walk on this sample)
- avoiding the per-request rebuild of the full read's statement, which `_card_queryset()` shares with other card reads

**What decides it next:** a scheduled run on a quiet host (load1 near 1 and `card_timeline` near 41ms) on this build.

- If `card_search` p95 passes there, #3076 closes on that run.
- If it is still red on a quiet host with an empty `remeasure.recovered` list, try or rule out the two directions above first. The budget is re-derived from that run per [the rule](nightly-load-test.md#budget-derivation-the-rule) only if the remaining cost is then shown to be inherent.

The phase bench and the `EXPLAIN` capture are not committed. The first wraps `perform_authentication`, `get_queryset`, `filter_queryset`, `CursorPagination.paginate_queryset` (the lean read), `_card_queryset`, `CardQueryViewSet.paginate_queryset`, `ListSerializer.to_representation` and `JSONRenderer.render` with wall and CPU timers. The second records each statement of one request and re-runs the two card statements under `EXPLAIN (ANALYZE, BUFFERS, SUMMARY)`.

### The closing runs (2026-12-22 and 2026-12-23)

Both scheduled runs passed, and [#3076](https://gitlab.com/visiban/visiban/-/issues/3076) closed on them. Both ran on `gitlab-runner-nuc-2-visiban`, and `card_search` passed on the first pass each time, so it has no re-measure.

| Run (main, job) | `card_search` p50 / p95 (budget 100) | `card_search_multi_board` p50 / p95 (budget 130) | `card_timeline` p50 | host load1 at the search scenarios |
|---|---|---|---|---|
| 12-22 (`e2db8d14`, job 19205561318) | 80.8 / 95.1 | 86.1 / 95.7 | 41.8 | about 5 |
| 12-23 (`68004311`, job 19244573690) | 85.8 / 99.3 | 95.8 / 111.9 | 49.4 | about 6.8 |

- **Neither host was quiet.** The condition set after the 12-21 run asked for load1 near 1. Both runs passed under more load than that.
- **The margin is small.** The 12-23 `card_search` p95 was 0.7ms under its budget. If a later run breaches it on a quiet host, open a new issue and start with the two directions listed above, which are still untried.
- **No budget changed.**
