# A nightly job fails the pipeline when an endpoint gets slower
<a id="nightly-load-test"></a>

`nightly-load-test` is a nightly, schedule-only CI job (`.gitlab-ci.yml`). It measures real wall-clock p50/p95/p99 latency against a large seeded fixture and fails the pipeline if any covered endpoint exceeds its committed budget (a p95 breach is re-measured once first, see [Re-measure on breach](#re-measure-on-breach-2726)).

**Why it matters:** A query-count guard isn't a latency guard. `perf-check` (static N+1 review) and `perf-bench` (query counts on demand) both measure query *count*.

A missing index, a data-volume change, or a query-plan flip can leave the query count and query text identical while making the same queries slower. Neither of those gates can see that class of regression; this job can.

**The default:** 40 timed requests per endpoint (after 5 warmup), p95 against a budget derived as `ceil(measured_p95_ms * 1.4 / 5) * 5`, on a `nuc`-tagged runner. See [Running it](#running-it) and [Budget derivation](#budget-derivation-the-rule).

**Watch out:** The schedule is GitLab configuration, not a file in this repo, and it was once silently missing (#1213). See [The schedule](#the-schedule).

!!! info "Where this came from"
    Filed as #1082 from a TruePPM audit finding: a real p95 regression (`GET /tasks/` at 3.3x baseline) was "fixed" by a query-count guard that its own description said couldn't detect that class of regression. The fix never touched the actual root cause, and the regression sat inside a budget loose enough to hide it. See the issue for the full postmortem.

## What it covers

| Endpoint | Path | Volume sensitivity |
|---|---|---|
| Board list | `GET /api/v1/boards/` | Run as the board owner (`demo1`) so the access query spans the 20-member board |
| Board fetch | `GET /api/v1/boards/{id}/full/` | Serializes every card on the board, unpaginated — the single most volume-sensitive read in the product |
| Card search | `GET /api/v1/cards/?search=...` | The cross-board card query: access filter, a 51-row cursor page and a row-by-row substring filter |
| Card search, many boards | `GET /api/v1/cards/?search=...` as `demo3` | The same query as above for a user with 200 accessible boards |
| Card timeline | `GET /api/v1/boards/{board_id}/cards/{id}/timeline/` | Exercises the composite indexes added in migration `0045_add_activity_comment_composite_indexes` |
| Card timeline with counts | `GET /api/v1/boards/{board_id}/cards/{id}/timeline/?include_counts=true` (`card_timeline_counts`) | What the card detail sheet requests on every card open and every `card.version` change ([#967](https://gitlab.com/visiban/visiban/-/issues/967)) |
| Board movements history | `GET /api/v1/boards/{id}/movements/` (`board_movements`, `board_movements_deep`, `board_movements_dated`) | Board History: the first page, a deep offset and a date-filtered page |
| Notifications list | `GET /api/v1/notifications/` | The highest-QPS authenticated endpoint in the product — the frontend polls it every 15-30s |
| Notifications unread count | `GET /api/v1/notifications/unread-count/` | Same polling cadence as the list endpoint |
| Summary and Analytics | `GET /api/v1/boards/{id}/summary/`, `GET /api/v1/boards/{id}/analytics/` | Both replay movement history in Python since [#448](https://gitlab.com/visiban/visiban/-/issues/448), for the cards relevant to their window |
| Flow metrics | `GET /api/v1/boards/{id}/metrics/{cycle-time,throughput,cumulative-flow,wip-age,dwell,blocked,attention,swimlanes}/` | Each replays movement history in Python ([#448](https://gitlab.com/visiban/visiban/-/issues/448)) |
| Single-request overview | `GET /api/v1/boards/{id}/metrics/overview/?days=90&limit=300` (`flow_overview`, `aged_flow_overview`) | The one request the Analytics overview makes for its seven flow charts since [#2426](https://gitlab.com/visiban/visiban/-/issues/2426) |
| Aged-board reads | The summary, `analytics/?days=90&limit=300`, `analytics/?days=365` (uncapped), the eight `metrics/*` reads (uncapped) and `metrics/overview/?days=90&limit=300` on the aged board (`aged_board_summary`, `aged_board_analytics`, `aged_board_analytics_365`, `aged_flow_*`) | The same active cards as the load-test board plus years of archived history ([#2430](https://gitlab.com/visiban/visiban/-/issues/2430)) |
| Overview fan-out | Two reads fired together: `metrics/overview/` and `analytics/` (`analytics_overview`, `aged_analytics_overview`) | What opening the analytics overview does to one server process |
| Filtered, grouped and ranged | `metrics/overview/`, `metrics/cumulative-flow/?date=` and `movements/` with parameters (`flow_overview_*`, `flow_cumulative_flow_day`, `board_movements_exclude_type`, `board_movements_swimlane`) | See [Filtered, grouped and ranged reads](#filtered-grouped-and-ranged-reads-2785); budgets pending ([#2785](https://gitlab.com/visiban/visiban/-/issues/2785)) |
| Home's live counts | `GET /api/v1/boards/attention-counts/?ids=` as `demo3` (`home_attention_counts`) | Home's stale and blocked counts ([#3186](https://gitlab.com/visiban/visiban/-/issues/3186)) for every board `demo3` can see |
| Home's My cards | `GET /api/v1/cards/mine/` as `demo3` (`my_cards`) | Home's "My cards" list ([#3138](https://gitlab.com/visiban/visiban/-/issues/3138), scenario added in [#3192](https://gitlab.com/visiban/visiban/-/issues/3192), 2026-12-19) |
| Group move preview | `GET /api/v1/groups/{id}/move-preview/?parent=` (`move_preview`) | 4 boards of 2,500 cards under a group and its subgroup, half assigned to members who lose access under the move ([#3148](https://gitlab.com/visiban/visiban/-/issues/3148)). |
| Children view | `GET /api/v1/boards/{id}/children-view/` on the parent board (`children_view`) | Children mode's first page ([#2370](https://gitlab.com/visiban/visiban/-/issues/2370)) |
| Scale-100 summary probe | `GET /api/v1/boards/{id}/summary/` on the exit-run fixture (`summary_scale100_p95_ms`) | An opt-in probe of the 1,000-swimlane, 12k-card shape |
| Linked child board | `GET /api/v1/boards/{id}/full/` and `GET /api/v1/boards/{id}/cards/` on the linked board (`linked_board_full`, `linked_card_list`) | 500 cards, every one linked to a parent on one of 5 parent boards ([#2424](https://gitlab.com/visiban/visiban/-/issues/2424)) |
| Computed-values results | `GET /api/v1/boards/{id}/computed-values/results/?placement=swimlane` (`computed_values_results`) | The unfiltered computed-values read on its own 5,000-card board |
| Public share link | `GET /api/share/{token}/`, with no credentials (`share_link_board`) | The uncached public read of a 500-card board |
| Summary widgets results | `GET /api/v1/boards/{id}/computed-values/results/?placement=summary` (`computed_values_summary_results`) | The Summary tab's widget read ([#2664](https://gitlab.com/visiban/visiban/-/issues/2664)) on the same board: 3 Summary widgets, one per grouping (column, swimlane, dropdown field), over 5,000 cards |
| Dimension matrix | `GET /api/v1/boards/{id}/dimension-matrix/?group=column&sort={field}:age` (`dimension_matrix`, `dimension_matrix_next_page`, `dimension_matrix_500`) | The matrix read ([#2652](https://gitlab.com/visiban/visiban/-/issues/2652)) on 2,000 and 500 cards x 12 dimension fields |

**Yes, but:**

- **Board list:**
    - Per-board member and card counts are independent correlated subqueries, and the access filter no longer joins memberships (#1723).
    - The budget is 60ms ([#1767](https://gitlab.com/visiban/visiban/-/issues/1767)).

**Card search notes**

- **Card search index:** the substring filter uses the `ci_contains` lookup (`boards/lookups.py`), which renders `col ILIKE ...` on PostgreSQL so the `pg_trgm` GIN indexes from migration `0030_card_trigram_search_indexes` can serve it ([#1809](https://gitlab.com/visiban/visiban/-/issues/1809)). Before that fix `icontains` rendered `UPPER(col) LIKE`, which they could not.
- **Card search plan:** on PostgreSQL 17 with 60k cards over 20 boards, the real query (`board_id IN (...)`, `ORDER BY updated_at DESC, id DESC`, `LIMIT 51`) plans a BitmapOr over both trigram indexes for a selective term (one run, laptop).
- **Card search budget:** re-derived from a NUC run, with the broad and short terms re-measured, in [#2063](https://gitlab.com/visiban/visiban/-/issues/2063); see [Card search plans](#card-search-plans-2063).
- **Card search coverage:** the `card_search` scenario runs as a one-board user, so it measures only the single-board plan. `card_search_multi_board` runs the same request as `demo3`, who can access 200 boards ([#1810](https://gitlab.com/visiban/visiban/-/issues/1810); see [#1805](#the-october-2026-card_search-and-notifications_unread-drift-1805)).
- **Card search, many boards:** it is expected to get PostgreSQL's scan-and-sort plan instead of the index walk (not confirmed on this fixture: no `EXPLAIN` was run). Budget 130ms, derived in [#1808](https://gitlab.com/visiban/visiban/-/issues/1808).

**Card timeline and history notes**

- **Card timeline:** since [#2405](https://gitlab.com/visiban/visiban/-/issues/2405) it also covers the gate transitions the timeline merges in (a third source, [#2365](https://gitlab.com/visiban/visiban/-/issues/2365)).
- **Card timeline fixture:** the load-test board's "Doing" stage has three sub-columns (two gates), and about two thirds of its active cards each have gate rows, some linked to the card's move and some not.
    - The timeline returns only the unlinked ones as gate entries, so the script reads a card that passed at least two gates (every such card has an unlinked second-gate row).
    - It fails when no card did, so the scenario cannot quietly time the no-gate path.
- **Card timeline budget:** `card_timeline` was re-derived from job 18346366386, which includes the gate rows.
- **Card timeline with counts:** it is the same page plus the per-group count queries. Budget derived from NUC job 18346366386 (the 2026-11-25 scheduled run, [#2195](https://gitlab.com/visiban/visiban/-/issues/2195)).
- **Board movements history:** the offset is three quarters into the history (derived from the first page's `count` at run time, so it stays deep when the fixture changes), and the dated page has `moved_after` set 30 days back.
- **Board movements history cost:** #1961 removed the window count and turned the date filter into a half-open datetime range. The query count stays 2 either way, so only latency can see it.
- **Board movements history budgets:** derived from NUC job 18346366386 ([#2237](https://gitlab.com/visiban/visiban/-/issues/2237)). Plans are in [Movements history plans](#movements-history-plans-2237).

**Analytics notes**

- **Summary and Analytics:** a query-count guard cannot see the replay cost. Gated since [#2110](https://gitlab.com/visiban/visiban/-/issues/2110) assigned their budgets from NUC job 18170442650.
- **Flow metrics range:** since [#2425](https://gitlab.com/visiban/visiban/-/issues/2425) only the cards that can change the requested range are replayed (every live card, plus any card archived, created or moved since the range opened). Cost therefore follows the board's live and recent work, not its age.
- **Flow metrics `cumulative-flow`:** it still places every older card, because finished work stays in the done band for ever.
    - Since [#2444](https://gitlab.com/visiban/visiban/-/issues/2444) it reads only the at most three rows per card that decide where the card rests (the first row, the last transition, the last archive-type row), chosen in SQL, not the card's whole history.
    - It still places every older card, so its cost grows with the number of archived cards: it is not bounded by the board's age. See [the #2444 section](#cumulative-flows-whole-history-read-2444).
- **Flow metrics gating:** gated since [#2110](https://gitlab.com/visiban/visiban/-/issues/2110) assigned their budgets from NUC job 18170442650.
- **Single-request overview:** one history load serves all seven charts, where the seven `metrics/*` reads above each loaded their own copy.
- **Single-request overview parameters:** sent with `?days=90&limit=300`, the overview's default range and its cap on each per-card list (`OVERVIEW_LIST_LIMIT`, `frontend/src/api/analyticsLimits.ts`, [#2429](https://gitlab.com/visiban/visiban/-/issues/2429); the self-test fails if the script's copy drifts).
- **Single-request overview gating:** gated on p95 and peak RSS since job 18346366386, which measured p95 637ms and 255MB on the load-test board (`flow_overview`) and 950ms and 270MB for the two-read fan-out. The merged #2426 notes pin its query count (12, flat in history).

**Aged-board and fan-out notes**

- **Aged-board reads, why age:** analytics breaks on board *age*, not on the shape of the active board. In the 2026-11-20 stress run the same 2.4k active cards cost 8-10x more per `metrics/*` request with three years of archived cards behind them.
- **Aged-board reads, `cumulative-flow`:** `aged_flow_cumulative_flow` and `aged_flow_cumulative_flow_day` measure the [#2444](https://gitlab.com/visiban/visiban/-/issues/2444) bound.
    - `aged_flow_cumulative_flow_day` is `metrics/cumulative-flow/?date=`, the day halfway between the board's oldest movement and today, the drill-down the overview does not send (see the drill-down note under [Pending budgets](#pending-budgets)).
    - Both read at most three rows per card (four for a drill-down day), not its whole history.
    - Both still place every card older than the range, so both grow with the archived card count.
- **Aged-board reads, MCP:** the MCP `board_flow_metrics` tool is not timed here. Since [#2445](https://gitlab.com/visiban/visiban/-/issues/2445) it uses the same range-bounded load as `metrics/*`, pinned by `BoardFlowMetricsAgedTests` in `mcp_server/tests/test_mcp_flow.py`.
- **Aged-board reads, sampling:** run as `loadtest_analytics`, 10 timed requests each (an aged request costs seconds), so its p95 is the slowest sample.
- **Overview fan-out versus the page:** this is a stricter shape than the page. Opening the Overview sends only the first read (`useAnalyticsOverviewData`, [#2426](https://gitlab.com/visiban/visiban/-/issues/2426)), and the second is sent when the heatmap's Table view opens or Export is clicked (#2778).
- **Overview fan-out requests:**
    - `GET /api/v1/boards/{id}/metrics/overview/?days=90&limit=300` (`getFlowOverview`, `frontend/src/api/flowMetrics.ts`).
    - `GET /api/v1/boards/{id}/analytics/?days=90&limit=300` (`getBoardAnalytics`, `frontend/src/api/boards.ts`; never `summary`).
    - `days=90` is the overview's default range (`DEFAULT_DAYS`; `analytics/` would otherwise default to 30 server side) and `limit=300` its cap on each per-card list (`OVERVIEW_LIST_LIMIT`, [#2429](https://gitlab.com/visiban/visiban/-/issues/2429)).
    - `analytics_overview` runs on the load-test board and `aged_analytics_overview` on the aged board.
- **Overview fan-out:** before #2426 this was eight reads, each loading the board's history into the same process at once. The two-read set is the most an open with the Table view asks for, and the standalone `metrics/*` scenarios still measure the individual endpoints.
- **Overview fan-out sample:** it is the wall time to the LAST response, never the sum. The peak RSS is of the one process, where the per-request figures add up.

**Home and children view notes**

- **Home's live counts scope:** the boards are the load-test board and the 199 extra boards, with the ids read from the board list at run time, capped at 200 like the server.
- **Home's live counts cost:** it is one columns read and one aggregate over every open card of those boards, each card with its column-entry subquery. Cost follows the open cards across all of them, not the board count, which the query-count test (`test_home_attention_counts_3186.py`) cannot see.
- **Home's live counts budgets:** the p95 budget is pending ([#3187](https://gitlab.com/visiban/visiban/-/issues/3187)); the peak-RSS budget is committed.
- **Home's My cards fixture:** `--assign-extra-board-cards` gives `demo3` every open card on their 199 extra boards (about 1,600, half with a due date). The script refuses to time it when `count` is under 1,000 (a seed without the flag).
- **Home's My cards cost:** the filter is served by `card_board_open_assignee_idx`, but the order (`due_date`, the column-entry subquery, `id`, `LIMIT 50`) cannot use an index. The column-entry subquery therefore runs for every assigned open card before the 50 are taken: cost follows the assigned open cards, not the page size.
- **Home's My cards budget:** pending ([#3267](https://gitlab.com/visiban/visiban/-/issues/3267)); not memory-gated (50 rows). The measured plan is in [the `my_cards` EXPLAIN note](#the-my_cards-explain-3192).
- **Children view fixture:** 500 parents over 5 lanes with 100 children each (the per-parent cap), 50,000 links, on "Visiban Load Test Children View Board" and its child board ([#2538](https://gitlab.com/visiban/visiban/-/issues/2538)).
- **Children view cost:** the endpoint recomputes every live link on the board per page with correlated subqueries. A request is O(parents x children) and scrolling the board is that cost times the page count; the query-count tests cannot see it.
- **Children view gating:** p95 and peak RSS are measured with the aged iteration count. Gated on p95 and peak RSS since job 18346366386 (p95 325ms, 258MB; [#2538](https://gitlab.com/visiban/visiban/-/issues/2538)); whether the per-page recompute should become per-lane or cached is that issue's open decision.

**Other scenario notes**

- **Scale-100 summary probe:** it is not a scheduled scenario and not gated. It is run only by `--exit-run` ([#2430](https://gitlab.com/visiban/visiban/-/issues/2430), from [#2432](https://gitlab.com/visiban/visiban/-/issues/2432)); see [the probe](#the-scale-100-summary-probe-2430).
- **Linked child board:** `Card.parent`'s parent-board role batch runs. `linked_board_full` is also the [child board preview's budget](#the-child-board-previews-reads-2739).
- **Linked child board query counts:** query count and p95 are correlated, not equivalent. The query counts are in `perf-bench` (`FULL_LINKED_BUDGET`, `CARD_LIST_LINKED_BUDGET`), and the latency is here.
- **Computed-values results:** the board carries the maximum 8 definitions ([#2858](https://gitlab.com/visiban/visiban/-/issues/2858)). Budget 175 ms p95 ([#2870](https://gitlab.com/visiban/visiban/-/issues/2870)).
- **Public share link fixture:** every card on the board sits in an open column and has movement history ([#3054](https://gitlab.com/visiban/visiban/-/issues/3054)), so the per-card column-entry clock the share payload computes since [#2917](https://gitlab.com/visiban/visiban/-/issues/2917) is on the path.
- **Public share link cache:** the view caches its body for 15 s, so the job sets `SHARE_BOARD_CACHE_TTL_SECONDS=0` for the whole nightly job (only `share_cache._ttl()` and `ShareBoardView` read it) and every timed request builds it. The nightly measures the uncached per-card cost and no longer the cached-hit path.
- **Public share link request count:** the scenario sends 46 requests (1 fixture read, 5 warmup, 40 timed) from one IP, under `ShareLinkThrottle`'s 120/hour per-IP limit (`ShareLinkTokenThrottle` allows 240/hour per token, and the throttle has no `DEBUG` bypass).
- **Public share link throttle guard:** the script refuses to run when `1 + 2 * (warmup + iterations)` reaches 120, so a `LOAD_TEST_ITERATIONS` override past 54 fails with a message naming the throttle instead of a bare 429. The second term is the #2726 re-measure, which sends the same requests again after a first-pass breach (91 in all by default).
- **Public share link token:** it is revoked after the second pass, because the #2726 re-measure re-runs the same sampler against it.
- **Public share link budget:** 180 ms, set from the 2026-12-19 scheduled run (job 19141221967, p95 127.5 ms).
- **Dimension matrix:** page 1 is linear in cards x dimensions; the cursor page is served from page 1's snapshot. See [Dimension matrix](#dimension-matrix-2745).

This job is additive. `perf-check` and `perf-bench` are unchanged and still run where they already did. `perf-check`'s own description ([`.claude/agents/perf-check.md`](https://gitlab.com/visiban/visiban/-/blob/main/.claude/agents/perf-check.md)) now states the division of labor: a query-count guard doesn't satisfy a latency budget.

### The child board preview's reads — #2739

The Children tab's **Preview board** ([#2736](https://gitlab.com/visiban/visiban/-/issues/2736), `childBoardPreviewState.ts`) reads two endpoints when a person opens it.

**`GET /api/v1/boards/{id}/full/`, with no query parameters.** This is the same request the board page sends for that board, so the preview cannot cost more on the server than opening the child board does. It gets no scenario of its own: `linked_board_full` already times it on a child board (500 cards, every one with a parent), and its budget in `backend/nightly-load-test-baseline.json` (395ms, derived from job 18346366386) is the preview's budget. The self-test fails if that scenario's URL gains a query string.

**Decision: within budget, so no `card_limit` parameter was added.** `linked_board_full` p95 on `main` after the preview merged:

| Job | Date | `main` | p95 | Against 395ms |
|---|---|---|---|---|
| 18460385997 | 2026-11-29 | `4d43891c` | 295.0ms | within |
| 18475218528 | 2026-11-30 | `7eea15151` | 532.5ms | over |
| 18489025268 | 2026-11-30 (retry of the above) | `7eea15151` | 302.3ms | within |

The 532.5ms run is one of the slow runs [#2726](https://gitlab.com/visiban/visiban/-/issues/2726) is investigating: other budgets broke in the same job, and the retry of the same commit passed. No budget changed here.

**The fallback.** If `linked_board_full` is over budget on a run that #2726's slowness does not explain, the board page is slow too, so look for a regression in `/full/` first.

If the cost is the board's size, [#2739](https://gitlab.com/visiban/visiban/-/issues/2739) names the fallback: an optional `card_limit` query parameter on `/full/` (default unchanged) that the preview sends.

A limit alone is not enough. The preview computes its totals, done count, column counts, blocked list and nested-parent count from every card in the response (`summarizePreview`), so a truncated list would show wrong numbers unless the server also returned those figures.

**`GET /api/v1/boards/{id}/movements/?exclude_type=archived,unarchived`.** The preview takes the endpoint's fixed page of 50 and shows the newest three.

- The [#2237](https://gitlab.com/visiban/visiban/-/issues/2237) `board_movements` scenario times the same first page **without** `exclude_type`, on the load-test board. The filter adds a `movement_type` condition to the page query and to the `COUNT`.
- `board_movements_exclude_type` ([#2785](#filtered-grouped-and-ranged-reads-2785)) times that exact query string, on the load-test board; its budget is pending.

## Running it

```bash
python3 scripts/nightly_load_test.py \
    --base-url http://localhost:8000 \
    --token-file /tmp/visiban_load_test_token \
    --owner-token-file /tmp/visiban_load_test_owner_token \
    --multi-board-token-file /tmp/visiban_load_test_multi_board_token \
    --analytics-token-file /tmp/visiban_load_test_analytics_token \
    --server-pid-file /tmp/visiban_load_test_server.pid \
    --board-name "Visiban Load Test Board" \
    --budget-file backend/nightly-load-test-baseline.json \
    --iterations 40 --warmup 5 \
    --output nightly-load-test-results.json
```

The other flags shown are the script's defaults. The CI job provisions four tokens:

| Flag | User | Used for |
|---|---|---|
| `--token-file` | `demo2` (a plain member) | every scenario except `board_list`, `card_search_multi_board`, `home_attention_counts`, `my_cards` and the 21 `--analytics-token-file` scenarios (`linked_*`, `children_view`, `aged_*`, `aged_analytics_overview`, `computed_values_results`, `computed_values_summary_results`, `share_link_board`, `move_preview`) |
| `--owner-token-file` | `demo1` (the board owner) | `board_list` alone |
| `--multi-board-token-file` | `demo3` (can access 200 boards) | `card_search_multi_board`, `home_attention_counts` (#3186) and `my_cards` (#3192) |
| `--analytics-token-file` | `loadtest_analytics` (sole member of the aged, linked, parent, children-view, computed-values and move-preview boards) | the `aged_*`, `linked_*`, `children_view`, `aged_analytics_overview`, `computed_values_results`, `computed_values_summary_results`, `share_link_board` and `move_preview` scenarios ([#2430](https://gitlab.com/visiban/visiban/-/issues/2430), [#2424](https://gitlab.com/visiban/visiban/-/issues/2424), [#2858](https://gitlab.com/visiban/visiban/-/issues/2858)) |

`--analytics-token-file` is optional: without it the aged and linked scenarios are skipped, with a `NOTE` line, so a local run against a plain fixture still works.

- **Skipping can fail the run.** Once any of those 21 scenarios has a committed budget (p95 or peak memory) in the baseline, skipping them fails the run instead: a gate that measured nothing must not pass.
- **Pending budgets only.** A scenario with only a pending budget keeps it a `NOTE`. `move_preview` is pending, but the others have committed budgets, so skipping the set fails the run.
- **Fixture checks.** CI always passes the flag, and the script fails before timing anything if:
    - the aged board has fewer than `--min-aged-archived` archived cards (default 1,000)
    - the linked board has fewer than `--min-linked-cards` cards (default 500) or any without a parent
    - the children-view board's first page has no parent rows

`--owner-token-file` and `--multi-board-token-file` have no default, and the script refuses to run without them. `board_list`'s 60ms budget was derived as the owner, whose access query spans all 20 memberships, so measuring it as `demo2` would compare a cheaper path against that budget and hide a regression. Measured as `demo2`, `card_search_multi_board` would time the one-board plan again and report a number that says nothing about the many-board plan.

**How it measures.**

- Per endpoint: 5 warmup requests (discarded), then 40 timed requests.
- Percentiles use nearest-rank (no interpolation), so every reported number was an actually-observed latency.
- The job fails (`sys.exit(1)`) if an endpoint's measured p95 exceeds its budget on both the first pass and one re-measure, or if any peak-RSS budget is exceeded (see [Re-measure on breach](#re-measure-on-breach-2726) below).
- Every scenario records the host's load during its measurement (`host_load`, below) and prints it on its output line.
- It always writes the full per-endpoint results as a CI artifact (`nightly-load-test-results.json`, kept 90 days), pass or fail.
- The Django `runserver` output isn't written to the job log (a noisy run could hit GitLab's 16 MB log cap). It goes to the `nightly-load-test-server.log` artifact, which shares the results file's 90-day expiry and is restricted to developers. On failure the job log prints the last 200 lines of it.

**Self-test.** Like every bespoke gate script here, it ships `python scripts/nightly_load_test.py --self-test`.

- It proves the percentile calculation and budget-comparison logic still fire on a known-bad and known-good input, and CI runs it immediately before the real invocation (see [CI gate self-tests](ci-gates.md)).
- It fails if any scenario the script measures has no `budget_p95_ms` in the committed baseline, so a new scenario can't silently stay measure-only, unless the entry carries an explicit pending budget (below).
- The `nightly-load-test-selftest` member of `lint-selftests-python` runs it on merge requests that touch the script or the baseline.

### Re-measure on breach — #2726

The job's NUC runners run other jobs at the same time: all three carry the `nuc` tag, accept untagged jobs and run jobs concurrently, and the load-test schedule runs every ordinary `main` job in the same pipeline ([Scheduled pipelines](ci-gates.md#scheduled-pipelines)). A busy stretch on the host can push a run of consecutive scenarios over budget with no code change, so a single breach is not enough to fail the job.

- **Host load per scenario.** Each result carries `host_load`:
    - `loadavg_1m_before` and `loadavg_1m_after`: the 1-minute load average from `/proc/loadavg` either side of the scenario's warmup and timed requests.
    - `cpu_busy_fraction`: the share of all CPUs busy over the window, 0 to 1, from the aggregate `cpu` line of `/proc/stat`; idle and iowait count as not busy.

    `/proc/loadavg` and `/proc/stat` are not namespaced, so inside the CI docker container these are **host-wide** figures that include every other job on the runner, which is what they are for. The fraction includes the load test's own server and client.

    Where there is no `/proc` (a macOS dev run) every field is `null` and nothing fails.
- **One re-measure, p95 only.** After the whole first pass, each scenario whose p95 exceeded its budget is measured once more with the same requests, iteration count and warmup. It fails the job only if it exceeds its budget on both passes; the failure line names both p95s. The re-measure adds at most one more measurement per breached scenario, well inside the job's 3-hour timeout.
- **A recovered breach stays visible.** A scenario that breached and then passed prints, at the end of the run, a `WARNING — breached on first pass, within budget on re-measure (host contention suspected):` block with both p95s and both host-load readings. In the artifact:
    - Its top-level figures (`p95_ms`, `within_budget: false`, `host_load`) stay the first pass.
    - The second pass is under `remeasure` (its own figures and `host_load`), with `remeasured: true` and `remeasure_outcome` (`recovered`, `breached`, or `error` when the re-measure itself failed, which counts as a second breach).
    - The artifact's top-level `remeasure` object lists `remeasured`, `recovered` and `breached_both`, with `complete: true`.
    - When anything breached, the artifact is first written after the first pass with `complete: false`, so a second pass that dies still leaves the first-pass figures.

    A recovered scenario with high first-pass host load is contention; one that recovers on a quiet host, or recovers night after night, is worth a look anyway.
- **Peak RSS is never re-measured.** Memory is what the code allocates, not how fast a contended CPU runs it, so a second pass could only hide a real regression. A peak-RSS violation fails the job as before.
- **Pending budgets are unchanged**: never gated, so never re-measured.
- **Budgets never change to fit.** The re-measure absorbs contention on one pass; it does not loosen any budget, and a scenario that breaches on both passes is a failure to triage, not a budget to raise. A budget changes only by the [derivation rule](#budget-derivation-the-rule), from a run on a healthy NUC.

The self-test covers the rule against injected re-measure results: a breach then a pass is recovered, a breach on both passes fails, nothing breached re-measures nothing, a memory violation is never re-measured and still fails, and the host-load reader against a fake `/proc` and with none. A mutation that fails on the first-pass breach alone, and one that re-measures peak RSS, each turn the self-test red. The `--exit-run` mode does not re-measure.

### Peak memory

> **Added in 1.3** ([#2430](https://gitlab.com/visiban/visiban/-/issues/2430), which [#2110](https://gitlab.com/visiban/visiban/-/issues/2110) had also asked for).

Memory is what breaks first on the analytics endpoints: 186-691 MB for one request against the pre-1.3 default 512Mi pod, and 1.1-2.0 GB for one overview open. Latency alone cannot see it.

With `--server-pid-file`, the script reads the server process's peak resident set size around every scenario:

- Before the scenario, it writes `5` to `/proc/<pid>/clear_refs` (which restarts `VmHWM` at the current RSS).
- After it, it reads `VmHWM` and `VmRSS`.
- Each result carries `peak_rss_mb` (the high-water mark) and `rss_growth_mb` (that mark minus the RSS before the scenario).

**Yes, but:** this is Linux only, on the same host as the server.

- On another platform, or when the script cannot write `/proc/<pid>/clear_refs` (unprivileged or read-only `/proc`), it prints a NOTE and skips memory measurement (`peak_rss_mb` and `rss_growth_mb` are left out of the results entirely, not written as null).
- Once any scenario has a committed `budget_peak_rss_mb`, memory measurement being off fails the run; with only pending memory budgets it stays a NOTE.
- If the file is given on Linux and the PID cannot be read, the run fails at startup rather than silently dropping the measurement.

- **The gated number is the absolute peak** (`budget_peak_rss_mb`), not the growth. It includes the server's baseline and what the scenarios before it left allocated, so the scenario order is part of the fixture: do not reorder `run()` without re-deriving. Python rarely hands heap back to the OS, so a delta would read near zero once an earlier scenario had grown the heap.
- **CI starts `runserver --noreload`** so `$!` is the server and not the reloader parent, and writes it to `VISIBAN_LOAD_TEST_SERVER_PID_FILE`. The job runs with `DEBUG=True`, which keeps every query in memory, so these numbers are higher than a production pod's; the budget is derived on the same setting, so it still moves with the code.
- **The budget rule is the p95 one**: `budget_peak_rss_mb = ceil(measured_peak_rss_mb * 1.4 / 5) * 5`, from a NUC run, never by hand.
- **A memory budget can be pending on its own**: `"budget_peak_rss_mb": null` with `"pending_memory_budget": "#NNNN"`. It behaves like a pending p95 budget (measured, loud, never a failure), and the self-test requires one or the other for every scenario in `_MEMORY_GATED`.

### Pending budgets

A budget may only come from a NUC run, so a new scenario can land before its budget can. For that case a baseline entry may set `"budget_p95_ms": null` together with `"pending_budget": "#NNNN"`, the issue that will assign the budget. The script then:

- measures the scenario and records it in the results artifact, with `budget_pending` in its entry, so the NUC run needed to derive the budget produces its number;
- prints `PENDING BUDGET: <name> is measured but NOT gated until #NNNN assigns its budget.` next to the scenario, a `WARNING: PENDING BUDGET` line on stderr at the end, and says "(N pending, NOT gated: ...)" in its final line, every run;
- never fails the job on it.

It isn't a silent default. The self-test fails a scenario whose budget is null without a valid `#NNNN` reference, or with no baseline entry at all, and asserts that a pending scenario can never produce a violation.

- When the issue assigns the budget, replace `budget_p95_ms` and delete `pending_budget` in the same whole-file re-derivation.
- The nine [#2785 scenarios](#filtered-grouped-and-ranged-reads-2785) are committed ([#2993](https://gitlab.com/visiban/visiban/-/issues/2993)), and `share_link_board` was refreshed ([#3237](https://gitlab.com/visiban/visiban/-/issues/3237)), from job 19141221967: the 2026-12-19 scheduled run (pipeline 3221491476, `main` at `ef255ceb`, Runner-03-NUC).
    - Its `remeasure.recovered` list is empty and load1 was about 1 at these scenarios.
    - The run failed on `card_search` alone ([#3076](https://gitlab.com/visiban/visiban/-/issues/3076)), which is not re-derived.
    - The seven `flow_*` scenarios also got their peak-RSS budgets from it (300 MB from 213.2 MB).
- `home_attention_counts` ([#3186](https://gitlab.com/visiban/visiban/-/issues/3186)) has a 285 MB peak-RSS budget from the same run (200.1 MB). Its p95 is still pending against [#3187](https://gitlab.com/visiban/visiban/-/issues/3187): the run read 252.3 ms, about six times `board_list`, and the plan check that issue asks for found a cost that should not be budgeted. See [the `home_attention_counts` plan](#the-home_attention_counts-plan-3187).
- `computed_values_results` ([#2858](https://gitlab.com/visiban/visiban/-/issues/2858)) is committed at 175 ms p95 ([#2870](https://gitlab.com/visiban/visiban/-/issues/2870)).
    - **What it times:** `GET /api/v1/boards/{id}/computed-values/results/` with no `cards` or `hidden` filter, as the analytics user, on its own board seeded by `seed_demo_data --computed-values-board` (in the CI seed command). The read sends `?placement=swimlane`, as the band does since #2664.
    - **Board:** 5,000 live cards over 10 swimlanes, two number fields with a value on every card, half the cards carrying the scope label, and the maximum 8 definitions, which between them use every aggregate and every card scope.
    - **Guard:** the script refuses a board without exactly 8 swimlane values and 3 Summary widgets.
    - **Budget source:** job 18907904887 (2026-12-12 scheduled run, pipeline 3188913364, `main` at `48aa419e1`, idle host): p95 123.9 ms, the slower of the two quiet-host runs with this fixture (job 18920902375 measured 75.0 ms).
    - **A loaded run:** the 2026-12-14 run (job 18935879949) read 204.6 ms on a host at load 35; a first-pass breach like that is re-measured once, as for every gated scenario.
- `share_link_board` ([#3054](https://gitlab.com/visiban/visiban/-/issues/3054)) is committed at 180 ms p95 ([#3237](https://gitlab.com/visiban/visiban/-/issues/3237)), from job 19141221967 (p95 127.5 ms, p99 128.8 ms; the 2026-12-20 run read 126.2 ms).
    - **What it times:** the public `GET /api/share/<token>/` of the board seeded by `seed_demo_data --share-link-board` (in the CI seed command): 500 cards, each in an open column with a creation movement and a transition into its column.
    - **Token:** the script issues it itself through `POST /api/v1/boards/{id}/share/` as the analytics user (the board's admin), reads it with a session that carries no credentials, and revokes it afterward, so no token is seeded or committed.
    - **Self-test:** it covers the URL, the fixture check (a body under 500 cards or without `cards` fails the run) and that the scenario is in the analytics-user set and the baseline, and removing any of them turns it red.
    - **Computed values:** since [#3224](https://gitlab.com/visiban/visiban/-/issues/3224) the fixture also gives every card a number field and opts eight swimlane computed values into the share link (sum, average over open cards, count over a label, max: every query the evaluator can issue), so every timed build evaluates them.
    - **Previous budget:** 165 ms, from 114.5 ms measured without them (job 19065334703, 2026-12-17). Job 19141221967 is the first scheduled run after #3224 merged.
    - **Per-card cost:** it shows against the `linked_board_full` and `linked_card_list` numbers.
- `computed_values_summary_results` ([#2664](https://gitlab.com/visiban/visiban/-/issues/2664)) is committed at 85 ms p95 ([#2870](https://gitlab.com/visiban/visiban/-/issues/2870)), from the same job 18907904887 (p95 60.5 ms; job 18920902375 measured 60.0 ms).
    - It times `GET /api/v1/boards/{id}/computed-values/results/?placement=summary` on the same board: Points summed by column, a card count by swimlane, and average Hours grouped by a Region dropdown that 1 card in 10 leaves empty, so the "No value" group is evaluated.
    - The Summary tab makes this read once per visit and again, coalesced, on card events while it is open.
- `aged_flow_cumulative_flow_day` is committed at 1005 ms p95 and 415 MB peak RSS ([#2884](https://gitlab.com/visiban/visiban/-/issues/2884)), from a different run than the rest of the file.
    - **Source:** the 2026-12-07 scheduled run (pipeline 3162338176, job 18716420348), where it measured 714.6 ms and 293.9 MB.
    - That is the slower of two measured runs; the 2026-12-08 run (pipeline 3167731546, job 18744600937) measured 490.5 ms and 270.5 MB.
    - The same formula applies (x1.4, rounded up to a multiple of 5). The drill-down note is further down this page.
- `move_preview` ([#3148](https://gitlab.com/visiban/visiban/-/issues/3148)) is pending against #3148.
    - **What it times:** `GET /api/v1/groups/{id}/move-preview/?parent={target}` as the analytics user on a group subtree seeded by `seed_demo_data --move-preview-group` (in the CI seed command).
    - **Fixture:** 4 boards of 2,500 cards, every other card assigned to one of 20 members who lose access when the group moves, and every fifth card archived. It adds 10,000 cards, so other budgets may move.
    - **Guard:** the script refuses a preview that does not move 4 boards or counts no more cards than the unassign cap.
    - **Index:** the preview's card reads use the partial index `card_board_open_assignee_idx`. Scheduled runs since 2026-12-17 have recorded it with the index (73 to 82 ms p95), none without it.
    - **The "before" figure:** the scenario and the index ship together, so the "before" figure for #3148 comes from a deliberate run with migration `0175_card_board_open_assignee_idx` reversed. On a throwaway branch, run `python manage.py migrate boards 0174` in the job after its `migrate` step (this also reverses any later `boards` migration), then compare with a run that keeps the index, on the same runner and fixture.
- `my_cards` ([#3192](https://gitlab.com/visiban/visiban/-/issues/3192)) is pending against [#3267](https://gitlab.com/visiban/visiban/-/issues/3267). NUC runs since 2026-12-20 have recorded it; the local EXPLAIN is in [the `my_cards` EXPLAIN note](#the-my_cards-explain-3192).
- `dimension_matrix`, `dimension_matrix_next_page` and `dimension_matrix_500` ([#2745](https://gitlab.com/visiban/visiban/-/issues/2745), the matrix read of #2652) are pending against #2745.
    - The only NUC run with them so far (job 19169379243, 2026-12-21) ran them on a loaded host (load1 about 18, 90% of CPU busy), so no budget was taken from it. See [Dimension matrix](#dimension-matrix-2745).
    - Apart from the scenarios named as pending above (`move_preview`, the p95 of `home_attention_counts` ([#3187](https://gitlab.com/visiban/visiban/-/issues/3187)), `my_cards` and the three `dimension_matrix` scenarios), every scenario is committed.
- The whole file was re-derived on 2026-11-25 from NUC job 18346366386 (scheduled run, pipeline 3111903584, `main` at `f22f8d19a`, `gitlab-runner-nuc-3-visiban`).
    - All 42 scenarios were in the artifact and the job passed `--server-pid-file`, so every scenario has a committed p95 budget and, for the 27 then in `_MEMORY_GATED`, a committed `budget_peak_rss_mb`.
    - That cleared the `pending_budget` / `pending_memory_budget` keys that cited:
        - [#2430](https://gitlab.com/visiban/visiban/-/issues/2430) (aged, linked, overview and fan-out scenarios, and the memory budgets of the flow, summary and analytics scenarios)
        - [#2538](https://gitlab.com/visiban/visiban/-/issues/2538) (`children_view`)
        - [#2195](https://gitlab.com/visiban/visiban/-/issues/2195) (`card_timeline_counts`)
        - [#2237](https://gitlab.com/visiban/visiban/-/issues/2237) (the three `board_movements` scenarios)
    - Each memory-gated entry also records `measured_peak_rss_mb` next to its `budget_peak_rss_mb`, so the memory figure traces like the p95 one does.
- Run-to-run spread, from the two preceding scheduled runs (jobs 18307746300, 2026-11-24, and 18268136113, 2026-11-23, same fixture):
    - The max/min p95 ratio across the three runs has a median of 1.09 and is at most 1.15 for 31 of 40 scenarios.
    - The widest are `board_movements_deep` (101.5 to 161.4ms), `card_search` (67.0 to 97.9ms) and `flow_wip_age`.
    - No p95 or peak RSS from either earlier run exceeds the committed budgets.
    - This run's peak RSS was 0.5 to 39MB above the lowest of the three, so the memory budgets come from the highest.
- These budgets are for the nightly's `runserver` with `DEBUG=True` and the 4-generation aged fixture (9,640 archived cards, about one year of history). They say nothing about the 3-year fixture; see [The one-overview-open memory check](#the-one-overview-open-memory-check-2430).
- The flow, summary and analytics scenarios ([#2110](https://gitlab.com/visiban/visiban/-/issues/2110)) and `card_list` and `cards_archived` ([#2237](https://gitlab.com/visiban/visiban/-/issues/2237)) got their budgets from NUC job 18170442650 (the 2026-11-19 scheduled run on `main`). That derivation recorded p95 latency only; the memory budgets for those scenarios came from job 18346366386, the first run with `--server-pid-file`.
- The first scenario to use this was `card_search_multi_board` ([#1810](https://gitlab.com/visiban/visiban/-/issues/1810) added the scenario), which got its budget in [#1808](https://gitlab.com/visiban/visiban/-/issues/1808).
- The `suppressions-check` CI job fails, naming the entry and the issue, if the cited issue closes while the entry is still pending ([#1812](https://gitlab.com/visiban/visiban/-/issues/1812); see [Suppression markers](suppressions.md#what-ci-enforces)).

#### The `home_attention_counts` plan (#3187)

Checked on a laptop against the #3076 nightly fixture (PostgreSQL 17 in the dev compose stack, `demo3`'s 200 boards, 3,987 cards), with `EXPLAIN (ANALYZE)` of the aggregate query `attention_counts_for_boards` sends:

- The planner's cost estimate is about 184,000, above PostgreSQL's default `jit_above_cost` of 100,000, so the query is JIT-compiled (107 functions).
- Execution was 1,214 to 1,362 ms with `jit` on, of which JIT was 1,114 to 1,239 ms (mostly code emission), and 76 to 115 ms with `SET LOCAL jit = off` (three runs each).
- The per-card column-entry subqueries run as index scans on `movement_card_moved_idx`, at about 0.01 ms per card.

Since [#3335](https://gitlab.com/visiban/visiban/-/issues/3335) the aggregate runs with `SET LOCAL jit = off` inside its own transaction, so it is not JIT-compiled whatever the install's `jit` settings are. The planner's estimate is unchanged: it comes from the correlated subqueries of each open card, so at about 60 per card a rewrite would only move the card count at which it passes `jit_above_cost`. `SET LOCAL` ends with the transaction, so it is safe under PgBouncer transaction pooling.

Measured again on the same kind of fixture (a private copy of the dev compose database, `demo3`'s 200 boards, `EXPLAIN (ANALYZE)`, medians of five): estimate 173,871 both times, execution 416 ms with `jit` on (373 ms of it JIT) and 22 ms with it off. This plan is the one above on a warmer machine; neither is a NUC figure.

How much of the NUC's 252 ms was JIT is still not known, because that run records no plan. Take the p95 budget from a NUC run made after this change.

#### The `my_cards` EXPLAIN (#3192)

How the `my_cards` plan was measured, so it can be repeated:

- **Seed**: the CI seed command (`seed_demo_data --force --scale 20 --extra-boards 199 --with-notifications --aged-generations 4 --linked-boards --computed-values-board --share-link-board --move-preview-group --assign-extra-board-cards`). That gives `demo3` about 2k assigned cards (199 boards x 8 extra-board cards = 1,592, plus about 400 of `demo3`'s own cards on the main board), not 5k.
- **5k top-up**: the figures below come from an ad-hoc local top-up, not from the seed. It bulk-created open cards assigned to `demo3` across the 200 boards until there were exactly 5,000 open assigned cards, half with a due date, gave each a column-entry `CardMovement`, then ran `VACUUM ANALYZE`.
- **Getting the SQL**: request `GET /api/v1/cards/mine/` as `demo3` inside `CaptureQueriesContext`, take the captured query containing `ORDER BY` and `LIMIT 50`, and run it under `EXPLAIN (ANALYZE, BUFFERS)` in `psql`.
- **Result** (PostgreSQL 17.11, laptop, 2026-12-19, budget tracked in [#3267](https://gitlab.com/visiban/visiban/-/issues/3267)): execution about 32 ms over 3 runs (32.3, 32.8, 31.6 ms), planning about 2.9 ms. About 83% of the time is the correlated column-entry subquery, which runs once per assigned open card (about 5 microseconds each, linear in the card count). The planner chose a Seq Scan on `cards` at this size.
- **Ordering**: the tie-break is deliberately unchanged, pending an owner decision. Options are a cheaper tie-break key, or a two-step sort that computes the subquery only for the top 50; both change or approximate the order for equal due dates.

### Dimension matrix — #2745

The matrix read (`GET /api/v1/boards/{id}/dimension-matrix/`, #2652) orders, filters, counts and groups every live card of the board in Python, so its query count is flat (9) and a query-count guard cannot see its cost: page 1 is linear in cards x dimensions.

Three scenarios measure it as the analytics user, all with `group=column&sort=<first field>:age` (the issue's shape) and the default page size of 50:

- `dimension_matrix`: page 1 on the 2,000-card board. Every request reads every card's values and plans and stores a fresh cursor-page snapshot.
- `dimension_matrix_next_page`: the same read with page 1's `next_cursor` ("Show 50 more").
    - Since #2745 a cursor page is a slice of the snapshot page 1 stored (per user, parameters and board version; `DIMENSION_MATRIX_CACHE_TTL_SECONDS`, default 120), plus cells for its own 50 cards.
    - The script reads page 1 once, untimed, for the cursor; nothing writes to the board during the run, so every timed request is a snapshot hit.
    - A p95 close to `dimension_matrix`'s means the snapshot is being missed.
- `dimension_matrix_500`: page 1 on the 500-card board, the #2652 acceptance size.

The fixture (`seed_demo_data --dimension-matrix-boards`, `_load_test_fixtures.seed_dimension_matrix_boards`) is two boards owned by the analytics user only, each with:

- 12 dropdown dimension fields mapped to every resolution
- values on 11 of every 12 cells, dated 1 to 60 days back
- plans on a third of the cells (a third of those past their target date)
- one lane exception and one entry requirement

The script refuses a board that reads fewer than 12 dimensions, fewer cards than its size, or a single page. The throttle (`dimension_matrix`, 60/min per user) is lifted by the job's `DEBUG=True` (9999/min); a run with `DEBUG=False` would hit it.

None of the three is memory-gated yet. Page 1 holds every card's cells while it runs; if its peak RSS turns out to matter, add a memory budget in a whole-file re-derivation.

## Exit run: absolute bars for the Analytics beta exit — #2588

The Analytics beta exit needs a one-off stress run that checks **absolute bars**, not ratios to a baseline (decision on [#2559](https://gitlab.com/visiban/visiban/-/issues/2559): no stored placements; the 1.5x ratio is replaced by absolute bars).

The scheduled nightly cannot do that: it serves with `runserver` and `DEBUG=True`, which keeps a query log in memory and inflates RSS, and no budget run times `unread-count` while overviews open.

The exit run is a manual mode of the same job; **the scheduled nightly is unchanged** (runserver, `DEBUG=True`, the committed budgets). The exit-run bars are never added to `backend/nightly-load-test-baseline.json` and use no `pending_budget`.

Start it from CI/CD → Run pipeline (or the job's manual button) with these variables:

| Variable | Value for the exit run | Meaning |
|---|---|---|
| `LOAD_TEST_EXIT_RUN` | `true` | Serves with `daphne` and `DEBUG=False`, as production does |
| `LOAD_TEST_SERVER` | leave at `runserver`, or `daphne` | Exit-run only |
| `LOAD_TEST_AGED_GENERATIONS` | `12` | 3 years of history |
| `LOAD_TEST_SCALE` | `100` | About 12k active cards ([#2451](https://gitlab.com/visiban/visiban/-/issues/2451)'s fixture) |
| `LOAD_TEST_EXIT_MAX_CONCURRENT` | `1` (default) | The server's `ANALYTICS_MAX_CONCURRENT` during the exit run |
| `LOAD_TEST_EXIT_CONCURRENT_OPENS` | `8` (default) | N: how many `metrics/overview/` opens are fired together on the aged board, one per distinct user |
| `LOAD_TEST_EXIT_ROUNDS` | `3` (default) | How many times that burst is repeated. |
| `LOAD_TEST_EXIT_ANALYTICS_PROCESS` | `true` (default) | Serve the analytics routes from a second `daphne` process on port 8001, as a default 1.3 install does (see [Two server processes](#exit-run-two-server-processes)) |

**Yes, but:**

- **`LOAD_TEST_EXIT_RUN`:**
    - The command is `daphne -b 0.0.0.0 -p 8000 visiban.asgi:application`, and the job then runs `scripts/nightly_load_test.py --exit-run` instead of the budget run and the email-login plan check.
    - Default `false`.
- **`LOAD_TEST_SERVER`:**
    - `daphne` is accepted only together with `LOAD_TEST_EXIT_RUN=true`, which serves with daphne anyway.
    - `LOAD_TEST_SERVER=daphne` without it fails the job at once, before the seed (see below). Default `runserver`.
- **`LOAD_TEST_AGED_GENERATIONS`:** set by whoever starts the run; the job's default (`4`) is not changed. The run fails its fixture check below 12.
- **`LOAD_TEST_SCALE`:** set by whoever starts the run; the default stays `20`. The run fails its fixture check below 11,000 active cards.
- **`LOAD_TEST_EXIT_MAX_CONCURRENT`:** it is the shipped default, not the nightly's `2`, because the over-cap bar is about the real cap ([#2428](https://gitlab.com/visiban/visiban/-/issues/2428)).
- **`LOAD_TEST_EXIT_CONCURRENT_OPENS`:** N must exceed the cap plus the server's 4 waiters (5 at the default cap), or the over-cap check fails.
- **`LOAD_TEST_EXIT_ANALYTICS_PROCESS`:** `false` measures one process serving everything: an install with the analytics process turned off, or behind a custom proxy without its route.

The server is started as a plain `daphne` command with `DEBUG`, `ANALYTICS_MAX_CONCURRENT` and `MALLOC_ARENA_MAX` as per-command variables (no `sh -c`, no subshell). So the `$!` written to `--server-pid-file` is the daphne process itself, and the VmHWM the script reads is the server's, not a wrapper's.

- **`MALLOC_ARENA_MAX`** comes from the job variable `LOAD_TEST_EXIT_MALLOC_ARENA_MAX`: default `2` as the backend images set it, `0` for glibc's default (#2879).
- **CORS.** With `DEBUG=False`, `settings.py` refuses a localhost `CORS_ALLOWED_ORIGINS` (its default is `http://localhost:5173`), so the job passes `CORS_ALLOWED_ORIGINS=https://loadtest.invalid` to daphne; the load test sends no `Origin`.
- **Settings check.** Settings were loaded under the job's environment with `DEBUG=False` and nothing else raised (only a `DEFAULT_FROM_EMAIL` placeholder warning).
- **Startup.** If daphne does not answer liveness within 30 seconds, the job fails at once and prints the server log tail.
- **Throttles.** `DEBUG=False` also lowers the DRF throttles (`user` 5000/hour, `card_query` 120/min instead of 9999), so the concurrent scenario polls `unread-count` about 4 times a second, and a 429 there is recorded as that check's failure.
- **Linux.** Reading RSS needs Linux `/proc` on the same host, as for the budget run.

**The budget run is never run under daphne**: it would go through those throttles and likely get 429s, and its budgets are derived on runserver with `DEBUG=True`. That is why `LOAD_TEST_SERVER=daphne` without `LOAD_TEST_EXIT_RUN=true` fails the job.

**Burst users.** The server admits analytics requests through two limits (`backend/boards/services/analytics_admission.py`):

- Each user may have 2 requests running or waiting (`PER_USER_MAX_IN_FLIGHT`).
- The process runs `ANALYTICS_MAX_CONCURRENT` at once, with up to 4 more waiting up to 8 seconds (`MAX_WAITERS`, `REST_WAIT_SECONDS`).

The per-user limit is checked first, so N opens from one user are refused by it whatever the cap is. In exit-run mode the job therefore:

- creates `LOAD_TEST_EXIT_CONCURRENT_OPENS` plain members of the aged board (`loadtest_exit_01`, `loadtest_exit_02`, ..., unusable passwords, created after the seed so no budget scenario's data changes)
- mints one token for each into `VISIBAN_LOAD_TEST_EXIT_BURST_TOKEN_DIR`

The script fires each open as a different one of them, after confirming through `auth/user/` that the tokens belong to that many distinct users. It mirrors the two server limits as constants, and `--self-test` fails if `analytics_admission.py` changes either.

<a id="exit-run-two-server-processes"></a>
### Two server processes, as a default install runs them

Since 1.3 the bundled proxies send the board analytics routes to a second server process, the [analytics process](../administration/configuration.md#analytics-process). The exit run measures that topology by default (`LOAD_TEST_EXIT_ANALYTICS_PROCESS=true`):

- **The servers:** the job starts a second plain `daphne` on port 8001 with the same per-command variables (`DEBUG=False`, `ANALYTICS_MAX_CONCURRENT`, `MALLOC_ARENA_MAX`, `CORS_ALLOWED_ORIGINS`).
    - Its PID goes in `VISIBAN_LOAD_TEST_ANALYTICS_SERVER_PID_FILE` and its output in the `nightly-load-test-analytics-server.log` artifact.
    - The job fails at once if it does not answer liveness within 30 seconds.
    - Each process gets `LOAD_TEST_EXIT_MAX_CONCURRENT`, because the limit is counted per process.
- **The routing:** `--analytics-base-url http://localhost:8001` makes the script send every request whose path matches the proxies' analytics route to that process, exactly as nginx does.
    - The script carries a copy of `ANALYTICS_PROCESS_PATH_REGEX` (`backend/boards/services/analytics_admission.py`), and `boards/tests/test_analytics_process_routing_2881.py` fails if the copy drifts.
    - `unread-count`, `full/`, `movements/`, `auth/user/` and liveness stay on port 8000, so `unread_count_p95_ms_under_load` times the main process while the burst runs in the other one.
- **The memory and CPU reads:** the RSS bars and the idle CPU check above cap 1 read both processes (`--server-pid-file` and `--analytics-server-pid-file`), so a regression in either can fail them.
    - Each RSS bar takes the higher of the two peaks (with that process's starting RSS and growth).
    - The server counts as idle only when both are quiet over the window.
    - The `analytics.replay` lines of the burst record come from the analytics process (`--exit-server-log` pointed at its log), because that is the process that runs the replays.
- **The record:** `fixture.analytics_process` in the artifact says which topology ran.

**Measured so far (topology spike, not yet confirmed by the exit run, #2644).** A spike on the NUC runner (pipelines 3163290934 and 3167271002, jobs 18710202216 and 18741517982, a temporary branch that ran each topology in turn in one job):

- used the 1-year board (`LOAD_TEST_SCALE=20`, `LOAD_TEST_AGED_GENERATIONS=4`, `ANALYTICS_MAX_CONCURRENT=1`, 3 rounds)
- fired 1, 2, 4 and 8 concurrent Overview opens, and timed `unread-count` p95 meanwhile

Idle, `unread-count` p95 was 22-25 ms in every topology. The two figures in each cell are the two pipelines:

| Topology | 1 open | 2 opens | 4 opens | 8 opens | Peak RSS over the run |
|---|---|---|---|---|---|
| One process (before) | 280 / 297 ms | 251 / 229 ms | 201 / 280 ms | 198 / 299 ms | 167 / 165 MB |
| One process, switch interval 0.001 s | 137 / 100 ms | 158 / 139 ms | 125 / 137 ms | 131 / 132 ms | 168 / 166 MB |
| Two processes (after) | 26 / 27 ms | 27 / 28 ms | 33 / 28 ms | 28 / 28 ms | main 121 / 119 MB, analytics 165 / 163 MB |
| Two processes, both pinned to CPU core 0 | 34 / 32 ms | 37 / 34 ms | 36 / 35 ms | 40 / 35 ms | main 121 / 120 MB, analytics 166 / 165 MB |

- **The bar:** only the two-process rows are under 100 ms, at every open count. At 1 open each run took only 10-13 `unread-count` samples, under the exit run's 20-sample minimum, so the 1-open column is indicative only.
- **Overview p95:** close to the single process at each open count (5.8-5.9 s against 5.5-5.9 s at 8 opens), so the second process does not slow the Overview itself. Every arm refused 9 of the 24 opens at 8 with `analytics_busy`, as the cap and waiting room should.
- **Memory:** the peak RSS is the highest high-water mark over all four open counts, not one per count. Two processes hold about 120 MB (main) plus 163-166 MB (analytics), against 165-168 MB for one.
- **Repeat runs:** with every arm limited to 2 CPUs (`taskset`), two processes measured 27 ms at 8 opens (35 ms pinned to one core) against 248 ms for one process and 154 ms with the switch interval; a switch interval of 0.0005 s was no better. Two processes passed in 3 of 3 runs. The switch interval was dropped.
- **Not measured yet:** 1 CPU, a real cgroup CPU quota, small memory limits, the 3-year board and the 12k-card scale, and the real exit run. The exit run on the default topology, and once with `LOAD_TEST_EXIT_ANALYTICS_PROCESS=false` for the before figure, confirms these; record its result here when it runs.

### The drill-down day, and what is recorded to explain a miss — #2878

**The day.** The exit run reads the board's oldest movement (the last row of `boards/{id}/movements/`, recorded as `fixture.history_start`) and asks for the day halfway between it and today, so the day is inside the seeded history at any `LOAD_TEST_AGED_GENERATIONS`.

- After the measured requests it reads the same URL once more, outside the RSS window, and counts the cards listed.
- `drill_down_peak_rss_mb` fails (status `error`, the peak still recorded) when that count is zero or unreadable, and when no day could be picked.
- Its record carries `drill_down_day` and `cards_listed`. The bar itself is unchanged.
- The scheduled nightly picks its `aged_flow_cumulative_flow_day` day the same way ([#2884](https://gitlab.com/visiban/visiban/-/issues/2884)).

**Memory.** Each memory check's record (`drill_down_peak_rss_mb`, `overview_peak_rss_mb`, `analytics_365_rss_growth_mb`, `concurrent_peak_rss_mb`) carries `start_rss_mb`, the server's RSS just before the measurement, and `rss_growth_mb`, the peak minus that, so memory left by an earlier step is not read as the measured request's.

**The burst.** The artifact's `burst` object holds:

- `host_load`: the 1-minute load average before and after, and the host-wide `cpu_busy_fraction`.
- `server_requests`: one entry per `analytics.replay` line the server logged during the burst (`endpoint`, `board_id`, `movements`, `streamed`, `duration_ms`, `outcome`), read from `--exit-server-log`.

`server_requests` is `null` when there is no readable log. A request refused before it took a slot, or still running when the burst ended, has no line.

### The bars

`--exit-run` records pass/fail for each check, prints them, writes `nightly-load-test-exit-run.json` (a job artifact), and exits 1 if any fails.

- **A refused or failed request** records its check as failed with its `status` and reason (see "What a 422 or a 503 means" below), with one exception: the overview open's `422 analytics_too_large` on a board shown to be over the movement cap is recorded `refused` with `expected_refusal: true` and passes (see "The one-overview-open memory check" below).
- **The other checks** still run, and the artifact is still written.

**The artifact is written as the run goes**, not only at the end:

- After the fixture check and after each measurement the script rewrites it (via a temporary file and a rename, so it is never half-written) with `"complete": false`, no `checks`, `passed` false, and the figures (`measured_so_far`) and failures (`failures_so_far`) so far.
- The last write has `"complete": true` and the checks.
- So a run that stops partway leaves a file that says how far it got, and an artifact with `"complete": false` is never a result.

**What reaches the artifact upload depends on how the run stops.**

- A crash or a failing check ends the script and the job fails, and the artifacts are uploaded (`artifacts: when: always`).
- A job the runner kills for exceeding its timeout is different: the mutation-testing runs recorded that a timed-out job's files were written but never uploaded (`docs/development/mutation-testing.md`).
- So the exit run's python call is wrapped in `timeout`, with a budget of the job's remaining time (`CI_JOB_TIMEOUT` minus the time since `CI_JOB_STARTED_AT`, so the seed is already subtracted) less 10 minutes, at least 60 s. The script is then terminated before the job is, the shell exits 124 (non-zero, so the job fails), and the upload runs.
- This is checked only for the budget arithmetic and `bash -n`. No run has yet hit it, so that a killed script's partial file is uploaded is expected, not shown.
- An exit run that is killed by the runner anyway (for example by a runner-side maximum timeout lower than the job's) still uploads nothing.

**Tokens, samples and limits.**

- The run needs `--token-file` (demo2) as well as the analytics token.
    - `unread-count` is timed as demo2, the only seeded user with notifications (loadtest_analytics has none, so it would time a near-empty query).
    - The single-request checks run as loadtest_analytics and the burst as the burst users.
- The `unread-count` p95 bar needs at least 20 samples (`EXIT_MIN_UNREAD_SAMPLES`) and fails below that.
- The container memory limit is the named constant `CONTAINER_MEMORY_LIMIT_MB` (512) in the script; change it there.

**The artifact records:**

- the fixture: the declared `LOAD_TEST_SCALE` and `LOAD_TEST_AGED_GENERATIONS`, the declared movement cap `declared_max_movements`, the active and archived card counts read off the board, and the board's `movement_count` read off `movements/` (null when that read fails)
- the burst's user count
- the count of each response kind
- the read timeout
- how long each measurement waited for the analytics slot (`idle_waits_s`)

**Waiting for the server to be idle (#2595).** A request that times out on the client does not stop on the server at that instant. Since #2846 it stops at its next check once the server sees the disconnect, and at the latest when the server's own request bound (`ANALYTICS_MAX_SECONDS`) stops it. It keeps the analytics slot (`ANALYTICS_MAX_CONCURRENT=1`) until then, so every later request is refused busy or shares the CPU with it.

So before each analytics measurement (the cumulative flow, the drill-down, the overview open, `analytics/?days=365` and the burst) the script probes the slot:

- The probe is one cheap analytics request, `metrics/wip-age/` on the 500-card linked board (also loadtest_analytics's).
- The script waits until a probe is admitted (a 200, or a 422, which also took the slot).
- A `503 analytics_busy`, or a probe that gets no answer within 30 s (longer than the server's own 8 s wait for a slot), means a request is still running: it probes again every 2 s, for at most `EXIT_IDLE_WAIT_SECONDS` (300 s).
- Past that, the measurement is not run and its checks fail with status `error` and a detail that starts `not run:`.
- Any other probe answer (a 400, 404 or 500, say) stops the wait at once with the same `not run:` error, naming the probe's status, error code or reason, URL and up to 200 characters of a JSON `detail`.

The wait runs outside the measurement, so neither its time nor its RSS is counted. A timed-out request is recorded as `timeout` (no value). At the shipped cap of 1, the next measurement starts only once a probe is admitted, which proves the timed-out request has left the analytics slot, so it cannot be refused busy because of it.

At a cap above 1 (`LOAD_TEST_EXIT_MAX_CONCURRENT`), an admitted probe proves only that one slot is free; the timed-out request can still hold another. Sending several probes at once proves no more, because a probe that finds the slots full waits on the server and is admitted as soon as a sibling probe releases its slot.

So above cap 1 the wait also requires the server process to be quiet: under 10% of one CPU over 2 s (`EXIT_IDLE_CPU_QUIET_FRACTION`, `EXIT_IDLE_CPU_WINDOW_SECONDS`), read from `/proc/<pid>/stat`. It keeps probing until both hold or the 300 s run out.

**Yes, but:** a request still running but blocked in the database uses no server CPU and is not seen, so above cap 1 the wait proves the server is not computing, not that every slot is free.

**The 300 s is kept** although five waits can add 25 minutes: a request the client gave up on can still be inside one long statement or section, so a shorter wait would turn a request that is slow but still finishing into a `not run` measurement.

**The job timeout.** The job instead has an explicit `timeout: 3h`, sized for the worst case (the seed, about 41 minutes on the first run, plus every measured request near its 90 s read timeout and every idle wait at its limit); the project default of 60 minutes could kill the exit run before it wrote its results.

- `timeout` is a job-level setting, so it applies to the scheduled nightly as well, not only the exit run: a hung scheduled run can now hold its runner for up to 3 hours instead of 60 minutes, on a runner shared with another project (see `docs/maintainers/ci-runners.md`).
- It is not conditional on `LOAD_TEST_EXIT_RUN`, because the job's `rules:` only choose whether it runs and GitLab has no per-rule timeout here.

**Order of measurements, and `analytics/?days=365` last** ([#2606](https://gitlab.com/visiban/visiban/-/issues/2606)). The exit run measures, in order, each analytics measurement after an idle wait for the analytics slot:

1. the fixture reads
2. the cumulative flow
3. the drill-down
4. the overview open
5. the concurrent burst (with `unread-count` and the over-cap check)
6. `analytics/?days=365`

`analytics/?days=365` is last because it is the slowest and least predictable request.

In the second run it did not answer within 90 s and kept the single analytics slot for more than five minutes, so the burst, `unread_count_p95_ms_under_load`, `concurrent_peak_rss_mb` and `over_cap_refused_cleanly` were all recorded `not run`, and its own duration was never recorded. Run last, a slow or stuck answer can block nothing. No idle wait follows it.

**`analytics/?days=365` timeout.** That one request has its own read timeout, `EXIT_ANALYTICS_365_READ_TIMEOUT_SECONDS` (900 s, with the same 10 s connect timeout), so a slow answer is measured and its real duration recorded when it finishes; when it does not, the `timeout` record names the 900 s limit.

It is sent once, with no warm-up and no repeats (`EXIT_ANALYTICS_365_SAMPLES = 1`, so its p95 is that one sample), because it used to be ten requests at 90 s and ten at 900 s would not fit the job.

Worst case against the 3 h job timeout, less the 600 s the `timeout` wrapper in `.gitlab-ci.yml` leaves:

| Step | Worst-case time |
|---|---|
| Seed and server start | about 2460 s |
| Cumulative flow | 12 x 90 s (2 warm-up, 10 timed) = 1080 s |
| Drill-down | 10 x 90 s = 900 s |
| Overview | 90 s |
| The burst | 3 rounds x 60 s = 180 s |
| Five idle waits | 5 x 300 s = 1500 s |
| The four fixture reads (always first) | 4 x 120 s = 480 s |
| The drill-down's card-count read | 90 s |
| This request | 900 s |

That is about 7680 s of the 10200 s the wrapper allows (about 2520 s headroom).

**Yes, but:** the 900 s is a per-socket-read limit, not an overall cap, so a body that trickles could run longer. If it did, the `timeout` wrapper ends the script with exit 124 and the artifact holds the last checkpoint (`complete: false`, no `analytics_365` entry). The scheduled nightly's default path is unchanged.

**Read timeout.** Every request a bar is measured on (the cumulative flow, the drill-down and the overview open; `analytics/?days=365` has its own limit, below) waits up to `EXIT_READ_TIMEOUT_SECONDS` (90 s) instead of the budget run's 30 s, with a 10 s connect timeout. Four kinds of request have their own limits:

- the `unread-count` poller: 30 s
- each open of the over-cap burst: 60 s (`EXIT_STALL_SECONDS`, and a burst open that times out or fails is counted as a stall, not a timeout record)
- the four fixture reads (`cards/archived/`, `full/`, `movements/` and its last page): 120 s each
- the idle probe: 30 s with a 10 s connect timeout

A `timeout` record's detail names the limit that applied and whether it was the connect or the read timeout.

90 s is the longest proxy read timeout Visiban ships: the Compose stack's bundled nginx sets `proxy_read_timeout 90s` for `/api/`, while the Helm chart's frontend nginx sets none for `/api/`, so nginx's own 60 s default applies there (see `GIT_LENS_MAX_PAGES` in [Configuration](../administration/configuration.md)). Measuring up to the longer of the two means a request a 60 s proxy would cut off is still measured, and shows up over its bar, rather than being lost.

The first run's 30 s cut `analytics/?days=365` off while the server was still allowed to finish it. The idle wait has its own budget and does not depend on this timeout.

**What a 422 or a 503 means, per check.** Every record in the artifact has a `status`:

| `status` | Meaning | Passes? |
|---|---|---|
| `measured` | The figure was measured | if inside the bar |
| `refused` | `422 analytics_too_large` or `503 analytics_timeout`, both documented limits | see below |
| `timeout` | No connection within the connect timeout, or no response within the read timeout that call used | never |
| `error` | Anything else | never |

**Yes, but:**

- **`measured`:** it passes if it is inside its bar.
- **`refused`, the two codes:** `422 analytics_too_large` means the board is over the movement cap (`ANALYTICS_MAX_MOVEMENTS`, 150,000 held rows by default). `503 analytics_timeout` means the request ran past the server's bound (`ANALYTICS_MAX_SECONDS`) and was stopped ([#2644](https://gitlab.com/visiban/visiban/-/issues/2644)).
- **`refused`, the value:** `value` is null (on `overview_payload_bytes`, the burst's overview payload when the burst ran; see below) and the detail says so.
- **`refused`, passing:** only a `422 analytics_too_large` on the one-overview-open checks passes, and only when the board is shown to be over the cap (see below); a `503 analytics_timeout` never does.
- **`timeout`:** the read timeout is 90 s for most measured requests and 900 s for `analytics_365`; the detail names the limit and which one. `value` is null.
- **`error`:** an unexpected status, a `503 analytics_busy` on a single-request check (it runs alone, after the idle wait, so a busy there is a defect, not the cap working), a measurement not run because the slot never came free, or too few `unread-count` samples.

A `refused` record still fails its bar, with one exception ([#2622](https://gitlab.com/visiban/visiban/-/issues/2622), below, which since #2961 also covers the whole-history cumulative flow). The bars are about the 3-year, 12k-card board, and a refusal means the server did not answer for that board. The status only makes the reason unambiguous, so a refusal is never read as an error or a timeout, nor any of them as a figure.

- **Single-request checks** (the cumulative flow, the drill-down, the overview open, `analytics/?days=365`): a 422 `analytics_too_large` and a 503 `analytics_timeout` are `refused`, and any other 503 (a `analytics_busy`, or one without a known code) is `error`.
- **The over-cap burst:** both are the measurement. A `503 analytics_busy` is an open refused by admission, and a `422 analytics_too_large` is an open that was **admitted** (the movement cap is checked inside the slot, so it took the slot first), see the over-cap row below.

**The cumulative flow request.** `metrics/cumulative-flow/` (no `date`) is the whole-history chart the Analytics page draws.

- Only its settled cards are read from their few deciding rows (#2444). Its live and recent cards are a range load that holds their whole history and counts it against `ANALYTICS_MAX_MOVEMENTS` (`_movement_rows` in `backend/boards/services/flow_metrics.py`).
- On the 3-year, 12k-card board that is over 150,000 rows, so the server refuses it with 422 by design, and so does `metrics/overview/`, which reads the same load.
- The `?date=` drill-down reads only each card's deciding rows, counted as streamed rows against four times the cap, so it is answered.
- In the first run's server log, the ten `streamed=218843 outcome=ok` lines were the drill-down measurement, not the cumulative flow. The cumulative flow's first request (a warm-up) was the one `outcome=too_large`, and the script prints the URL of each measurement as it starts so the two can be told apart.

<a id="exit-run-cumulative-flow-refusal-2961"></a>**Refused by design on an over-cap board ([#2961](https://gitlab.com/visiban/visiban/-/issues/2961), 2026-12-06).** Exit run 4 ([#2644](https://gitlab.com/visiban/visiban/-/issues/2644)) recorded this 422 as a failed `cumulative_flow_p95_ms` bar. The request uses the default 90-day range, the same over-cap load as the default overview, which was ruled refused by design for 1.3 ([#2622](https://gitlab.com/visiban/visiban/-/issues/2622)).

The exit run therefore applies the overview's rule to it, keyed on the 422 code and decided from the same evidence (`fixture.movement_count` over `fixture.declared_max_movements`):

- **Passes:** a `422 analytics_too_large` on a board over the cap is `status: "refused"`, `expected_refusal: true`, `value` null, with a detail naming the cap and the movement count.
- **Weakness:** the check is as weak as the overview's (it can wrongly pass, see the note under the overview decision).
- **Still fails:** anything else, meaning a 422 with another code, a `503` of any code, any other error, a timeout, or a 422 on a board not shown to be over the cap (`expected_refusal: false`).
- **A served cumulative flow** (the 1-year board) is held to the 3 s bar, and a refusal does not stop the drill-down being measured.

| Check | Bar | Source |
|---|---|---|
| The fixture: active cards (`boards/{id}/full/`) and generations | at least 11,000 active cards and at least 12 generations | [#2588](https://gitlab.com/visiban/visiban/-/issues/2588), [#2451](https://gitlab.com/visiban/visiban/-/issues/2451) |
| `metrics/cumulative-flow/` p95 on the aged board | under 3 s for a served response, or an expected refusal | [#2425](https://gitlab.com/visiban/visiban/-/issues/2425), [#2444](https://gitlab.com/visiban/visiban/-/issues/2444) |
| `metrics/cumulative-flow/?date=` drill-down, peak RSS | under 512 MB (the container limit) | [#2444](https://gitlab.com/visiban/visiban/-/issues/2444) |
| One `metrics/overview/` open, peak RSS | under 512 MB, or an expected refusal | [#2426](https://gitlab.com/visiban/visiban/-/issues/2426), [#2622](https://gitlab.com/visiban/visiban/-/issues/2622) |
| `analytics/?days=365`, RSS growth and time | under 150 MB and under 3 s | [#2451](https://gitlab.com/visiban/visiban/-/issues/2451) |
| Overview payload | under 1 MiB (1,048,576 bytes), or the same expected refusal | [#2622](https://gitlab.com/visiban/visiban/-/issues/2622) |
| Overview payload margin | at least 8 KiB left under 1 MiB | [#2854](https://gitlab.com/visiban/visiban/-/issues/2854), [#2622](https://gitlab.com/visiban/visiban/-/issues/2622) |
| `notifications/unread-count/` p95 while N overview opens run | under 100 ms | [#2428](https://gitlab.com/visiban/visiban/-/issues/2428) |
| Peak RSS during those concurrent opens | under 512 MB | [#2428](https://gitlab.com/visiban/visiban/-/issues/2428) |
| Over-cap requests | every expected response, no stall, at least one open admitted and one refused | [#2595](https://gitlab.com/visiban/visiban/-/issues/2595) |

**Yes, but:**

- **The fixture:** generations are the archived cards from `cards/archived/`, divided by active cards: each generation copies every active card once.
- **`metrics/cumulative-flow/` p95:** the expected refusal is `422 analytics_too_large` on a board over `ANALYTICS_MAX_MOVEMENTS`.
- **Drill-down:** the response must also list at least one card (#2878).
- **One overview open:** the expected refusal is `422 analytics_too_large` on a board over `ANALYTICS_MAX_MOVEMENTS`.
- **Overview payload:** the record also keeps `margin_bytes`, the bar minus the body.
- **Overview payload margin:** the server cuts the Overview's card lists to a byte budget that leaves 16 KiB unused (`_OVERVIEW_BYTE_MARGIN` in `backend/boards/views/analytics.py`, mirrored as `EXIT_SERVER_OVERVIEW_BYTE_MARGIN`; `--self-test` fails on drift).
    - Less than half of that left means the budget did not hold, even if the body is still under 1 MiB.
    - The same expected refusal applies.
- **`unread-count` p95:** it is timed as demo2, with at least 20 samples.
- **Over-cap requests:** all of these must hold:
    - N exceeds the cap plus 4 waiters and every open is a distinct user.
    - Each response is 200, `503 analytics_busy` with `Retry-After`, `422 analytics_too_large`, or `503 analytics_timeout`.
    - None stalls (60 s).
    - **At least one open was admitted (a 200, a 422 or a bound-stopped 503 `analytics_timeout`, each of which took the slot) and at least one was refused (a 503).**
    - No round admitted more than the cap plus 4 (5 at the default cap).
    - The server still answers afterward (no OOM).

The fixture floor is 11,000 active cards, not 12,000. `seed_demo_data` gives each of `LOAD_TEST_SCALE` x 10 swimlanes 11 to 13 cards at random, so `LOAD_TEST_SCALE=100` is 11,000 to 13,000 active cards, about 12,000 on average, and a 12,000 floor could fail the fixture #2451 names.

11,000 is what scale 100 guarantees. The scheduled nightly's fixture (about 2,400 active cards, 4 generations) fails it, so a run started with only `LOAD_TEST_EXIT_RUN=true` can never report every bar met.

**What the over-cap check proves, and what it does not.** With one open per distinct user, the per-user limit cannot refuse anything, so a refusal comes from the process-wide admission: the cap and its waiting room.

With N above the cap plus 4 waiters, a refusal is forced on every round if the cap is applied. The check fails:

- if no open is refused (the cap was never exercised)
- if no open is admitted (nothing reached the cap, so the refusals prove nothing: the first run's 24 busy and 0 admitted came from a slot still held by an earlier timed-out request)
- if a round admitted more than the cap plus 4 (the cap was not applied)

How responses are counted:

- A 422 counts as admitted, never as a refusal: on a board over the movement cap every admitted open is a 422.
- A `503 analytics_timeout` (#2644) counts as admitted too. The server's request bound stopped an open that held the slot, so it is not a refusal by the cap, and on a slow runner every admitted open can end that way.
- Any other 503 is `unexpected`.
- In the concurrent scenario a `503 analytics_busy`, `422 analytics_too_large` or `503 analytics_timeout` is an **expected** response, counted in the artifact's `responses`, never an error; any other status is `unexpected` and fails the over-cap check.

**Yes, but:**

- The bound assumes a round's opens all reach the server while its first admitted open is still running. On the aged board one overview open takes far longer than starting N threads, but if opens were fast enough to finish before the rest arrived, a correct server could admit more and fail the check.
- It does not prove the cap is exactly `ANALYTICS_MAX_CONCURRENT=1` rather than a slightly higher value: when an open takes longer than the 8 s wait, the waiters time out, so a cap of 1 admits 1 open a round and a cap of 2 admits 2, and both are inside the bound of 5.

The `unread-count` p95 and RSS are reported either way. A value that could not be measured fails its bar.

Since #2878 it also covers:

- the drill-down day taken from the history
- a drill-down listing no cards (or an unread or absent count) failing its check
- the starting RSS and growth beside each memory figure
- the burst's host load and logged server times

The script's `--self-test` (run first by the job) covers the pass/fail logic:

- each bar failing at its boundary, and a missing value
- the fixture check (the scheduled nightly's fixture, one card short and one generation short each fail; the floor passes)
- the response classification
- each over-cap failure mode (including a one-user burst, whose per-user refusals are not accepted as proof of the cap, an every-open-admitted burst, a round admitting more than the cap plus 4, and a burst too narrow to force a refusal)
- the sample-count guard
- a refused measurement recorded as a failed check with the others still running
- the mirrored admission limits against `analytics_admission.py`

Since #2595 it also covers:

- the all-refused burst failing
- a 422 counted as admitted and not as a refusal
- a burst of bound-stopped opens plus busy refusals passing as admitted (an unrelated 503 still `unexpected`)
- the status of each failure kind (422 `refused`, a 503 `analytics_timeout` `refused`, any other 503 `error`, read and connect timeouts `timeout`, a busy server `error` "not run")
- an idle wait before every analytics measurement and none skipped
- a timed-out measurement recorded as `timeout` with the next one still waiting for the slot and measured
- `analytics/?days=365` running after the burst with its own 900 s timeout named in its `timeout` record (a mutation that moves it first, and one that sets its timeout back to 90 s, each turn the self-test red)
- the idle wait on a fake clock: returns at once on a free slot, retries busy and probe timeouts, fails after its budget, fails at once on an unexpected answer and names its status, code and URL, keeps waiting above cap 1 while the CPU is busy, and refuses above cap 1 with no CPU check wired (the fake probe is bounded, so a wait that never ends fails the self-test instead of hanging it)
- the `/proc/<pid>/stat` CPU reading
- the artifact written after the fixture check and after each measurement with that measurement's figure in it and `"complete": false`
- the 90 s read timeout on every measured request
- the timeout detail naming the limit that applied (read or connect, and the per-call value)
- the idle probe's response-to-`(kind, detail)` mapping (a 200, a busy 503, a non-JSON 500 and a 422, each with a detail)
- the CPU-quiet comparison at its boundary (just under and exactly at the threshold)

A mutation that makes the probe return no detail, and one that inverts the quiet comparison, each turn the self-test red.

It also runs the real measurement class (`_ExitOps`) against recording stubs. It asserts which endpoint each measurement requests (`metrics/cumulative-flow/`, the `?date=` drill-down, `metrics/overview/`, `analytics/?days=365`, the four fixture reads: `cards/archived/`, `full/`, `movements/` and `movements/?offset=`) and which figure it returns: the peak RSS for the drill-down, the overview open and the burst, the RSS growth for `analytics/?days=365`. It starts no server, so the HTTP, `/proc` and CI wiring around those classes is not covered by it.

Since #2622 it also covers the overview open's expected refusal:

- A `422 analytics_too_large` passes only when the movement count is over the cap (at the cap, or with either number unread, it fails with `expected_refusal: false`).
- A `503 analytics_busy`, a `503 analytics_timeout` (also recorded as `refused`, and never called refused by design), a 422 with another code, a 500, a timeout and a connection error each still fail on an over-cap board.
- A 422 on the drill-down is never excused.
- Since #2961 a 422 `analytics_too_large` on the cumulative flow passes on an over-cap board by the same rule (at the cap or with either number unread it fails; another 422 code, a 503, a 500, a timeout and an error fail; a served figure over 3 s fails; the drill-down is still measured).
- An overview that was measured on an over-cap board is still held to 512 MB and 1 MB.
- A burst payload at the 1 MB bar fails `overview_payload_bytes` with a detail that names the payload and the bar, while one under it or none passes.
- Under an expected refusal `overview_payload_margin_bytes` passes at exactly 8 KiB of margin and fails one byte inside it.
- The cap reaches the artifact through `_exit_declared`.
- A `movements/` read that fails leaves `movement_count` null without failing the fixture read.
- The `--exit-max-movements` default matches `backend/visiban/analytics_limits.py`.

**The first run** (job 18339273830, 2026-11-24, scale 100, 12 generations, daphne, `DEBUG=False`; the fixture was right: 11,990 active and 143,880 archived cards) **was on a busy, shared NUC runner, so its latency figures are not final**.

It predates the idle wait, the 90 s read timeout and the over-cap fix above, so its over-cap pass (24 busy, 0 admitted) and its `analytics/?days=365` timeout do not count. The idle wait and the status handling are covered only by `--self-test`; neither has run against a real server yet. Rerun on the NUC runner after #2595 merges.

Out of scope here: any change to flow-metric semantics (ADR [#1532](https://gitlab.com/visiban/visiban/-/issues/1532)). The budgets were re-derived in [#2430](https://gitlab.com/visiban/visiban/-/issues/2430); see [Pending budgets](#pending-budgets).

### The scale-100 summary probe — #2430

Deferred from [#2432](https://gitlab.com/visiban/visiban/-/issues/2432): `GET /api/v1/boards/{id}/summary/` (`board_summary`) on the `--scale 100` shape, about 1,000 swimlanes and 12k active cards.

This repo has no stress harness besides `scripts/nightly_load_test.py`, and the shape only exists on the exit-run fixture. So the probe is part of the exit run (`--exit-run`) and never part of the scheduled nightly: it adds no budget and no `pending_budget` entry, and the scheduled run's fixture (2,388 cards, 200 swimlanes) never runs it.

- **It is a probe, not a bar.** No limit is committed until a run shows what the shape costs, so the record sits in a `probes` list in `nightly-load-test-exit-run.json`, beside `checks`, and never changes the run's `passed`. The run prints it as `PROBE [status] summary_scale100_p95_ms`.
- **Same record shape and `status` values as the checks**: `measured` (a `value` in ms, the p95 of the exit run's samples on the aged board, which has the same active cards as the load-test board at the run's scale), `refused`, `timeout` or `error` (value null). Only `measured` carries `passed: true`.
- **`not-applicable`** is the probe's own extra status: it is recorded, with the reason in `detail`, when the fixture read has fewer than 11,000 active cards or fewer than 1,000 swimlanes, or when those counts were not read. It does not send a request then, and it never passes, so a small fixture cannot look like a measurement.
- It runs last, after `analytics/?days=365` and the same idle wait the other measurements use, so it cannot delay or hide a bar.
- `--self-test` covers the measured, refused, timeout, error and not-applicable records, the one-short-of-each-floor and unreadable-fixture cases, the order of the calls, and that the probe never moves `passed`.

### The one-overview-open memory check — #2430

[#2426](https://gitlab.com/visiban/visiban/-/issues/2426) asked for one overview open on the 3-year aged fixture to peak below 512 MB RSS in `daphne`; its tests prove a single history load, not that figure. That figure is the exit run's `overview_peak_rss_mb` bar (above), under `DEBUG=False` and `LOAD_TEST_AGED_GENERATIONS=12`.

**No NUC-gated RSS budget for it exists, and none can come from the scheduled nightly:** the nightly runs `runserver` with `DEBUG=True` and 4 generations (9,640 archived cards, about one year).

| Scenario (job 18346366386) | Measured peak RSS | Committed budget |
|---|---|---|
| `aged_flow_overview` | 278.5MB | 390MB |
| `aged_analytics_overview` (two reads) | 278.3MB | 390MB |

Those numbers are for one year of history under `DEBUG=True`; they do not show that a 3-year open is under 512 MB. The 3-year check stays an exit-run bar until an exit-run result on the 12-generation fixture is accepted as the evidence; a one-year nightly figure is not.

**Decision ([#2622](https://gitlab.com/visiban/visiban/-/issues/2622), 2026-11-26): refused by design on an over-cap 3-year board.**

The 2026-11-25 exit run (12 generations, `LOAD_TEST_SCALE=100`, job 18367981631) did not measure the overview open: the server refused it with `422 analytics_too_large`, because the load reached 150,001 rows, one past `ANALYTICS_MAX_MOVEMENTS=150000`. That figure is from before #2880, when the server refused at the first row past the limit, so 150,001 is where the load stopped, not the board's total; now the movement history is counted first and refused up front.

For 1.3 that clean refusal is the expected outcome on a board over the cap, so the exit run now treats it as one rather than a failed bar:

- **Over the cap, refused with `422 analytics_too_large`:** the `overview_peak_rss_mb`, `overview_payload_bytes` and `overview_payload_margin_bytes` records are `status: "refused"` with `expected_refusal: true`, `passed` true, and a detail naming the cap and the board's movement count.
    - `overview_peak_rss_mb` has `value` null.
    - `overview_payload_bytes` has `value` null, or the burst's overview payload when the burst ran: on an over-cap board that is `0`, because the burst's opens are refused the same way and the burst counts only `200` bodies. A burst payload of 1 MiB or more still fails it, and its detail then says so.
    - `overview_payload_margin_bytes` follows the same value: null, or 1 MiB minus the burst's payload, and a burst payload that leaves under 8 KiB fails it ([#2854](https://gitlab.com/visiban/visiban/-/issues/2854)).
    - No RSS figure is claimed, so there is still no evidence that a 3-year open is under 512 MB; the bar is reworded, not met.
- **Not refused:** the open is measured and held to the original bars, under 512 MB peak RSS and under 1 MiB payload with at least 8 KiB of margin.
- **Any other outcome fails:** a `503`, any other status or code, a timeout, an error, or a `422 analytics_too_large` on a board that is not over the cap.
    - A `503 analytics_timeout` is included: it is `status: "refused"` like the 422, but it is the request bound, not the movement cap, so it has no `expected_refusal` field.
    - Those records carry `expected_refusal: false` when the refusal was a 422 that could not be shown to be the cap, and stay `passed: false`.
- **Covered: the overview open and, since [#2961](https://gitlab.com/visiban/visiban/-/issues/2961), the whole-history cumulative flow.** The drill-down, `analytics/?days=365` and the concurrent checks get no such exemption; a 422 on them still fails. See [the cumulative flow request](#exit-run-cumulative-flow-refusal-2961).

"Over the cap" is decided from evidence, not assumed. The 422 body carries only its code and a message, so the script compares two numbers:

- **The board's movement count:** `count` from `boards/{id}/movements/`, recorded as `fixture.movement_count`.
- **The cap:** `--exit-max-movements`, default 150000, the shipped `ANALYTICS_MAX_MOVEMENTS`, recorded as `fixture.declared_max_movements`.

The rows the cap actually counted cannot be had without a backend change: the 422 body and its headers are constant (`backend/boards/services/analytics_admission.py` keeps refusals from saying what the limits are), and the held-row count appears only in the server log. Since #2880 a refused Overview's `analytics.replay` log line reports the rows held before the refusal (often 0), not the budget plus one.

`movement_count` is the board's total movement history, not the rows the overview held, and the cap counts only held rows: the overview holds its range and the live history, while settled history is streamed and not counted against the cap (`test_settled_pass_is_streamed_not_held`). On an aged board the total is far above the overview's held rows.

**Yes, but: the check can wrongly pass, not wrongly fail: on a board whose total history is over the cap, any `422 analytics_too_large` on the overview open is accepted**, including a spurious one on a board whose overview rows are under the cap.

- On the 3-year fixture (over the cap in total) the "refusal on an under-cap board fails" guard therefore never fires.
- A pass does not prove that the server refused at the cap, or that the overview's held rows reached it.

That guarantee belongs to the server-side tests:

- `test_over_budget_is_refused_too_large` and `test_an_old_board_gets_its_overview_while_a_held_overrun_is_refused` in `backend/boards/tests/test_analytics_admission_2428.py` (the overview refused over a small cap with the constant body, and an aged board's overview admitted with the cap set exactly to its held rows).
- `test_gate_history_counts_against_the_held_budget` in `backend/boards/tests/test_flow_gated_wait_2360.py` (refused one row under the held count, admitted exactly at it).

What the script still guards is narrower:

- A `422 analytics_too_large` on a board whose total history is at or under the cap fails, because it cannot be the movement cap.
- A genuine refusal could be wrongly failed only if the overview held more rows than the board has movements, for example through the block spans and gate transitions the cap also counts (`test_block_spans_count_as_held_rows`); that fails loudly rather than passing.
- The refusal is expected only when the count is strictly over the cap.
- If either number could not be read, the refusal is not expected and the check fails.

If the exit-run server sets another `ANALYTICS_MAX_MOVEMENTS`, pass `--exit-max-movements` to match. Keep it equal to the server's `ANALYTICS_MAX_MOVEMENTS`: a value above the real cap fails a real refusal, and one below it excuses a refusal for a board the script thinks is over the cap (`--self-test` guards the default against `backend/visiban/analytics_limits.py`).

The expected refusal does not hide the concurrent burst's payload: if the burst measured an overview payload of 1 MiB or more, `overview_payload_bytes` still fails, and if it left under 8 KiB, `overview_payload_margin_bytes` fails. The fields are additive: no existing field was removed or renamed, and the scheduled nightly's scenarios, checks and JSON are unchanged.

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
    - The fixture here is 15 times smaller, so a per-row cost that shows only at scale, or at 60k's cache behavior, is not ruled out by this run. The 60k-row broad-term question is still open in [#2063](https://gitlab.com/visiban/visiban/-/issues/2063).
- **The `card_search` budget was unchanged at 105ms at that derivation** (the baseline now holds 100ms). It was re-derived from NUC job 18170442650 (measured p95 73.2ms against 73.1ms before), so `ILIKE` and the trigram indexes did not move the one-board number.

!!! note "Since #3076"
    The plans above are those of the one-statement card read. The page is now picked by a lean id read and only the page's cards are read in full, so the per-card joins and subqueries never run for every match. See [the `card_search` plan flip](#the-card_search-plan-flip-3076).

## Pooled connections

> **Added in 1.3** (#1958).

The nightly job runs unpooled: `DATABASE_POOL` is unset and so is `CONN_MAX_AGE`, so every request opens its own PostgreSQL connection. The latency budgets therefore do not exercise the [connection pool](../administration/sizing.md#database-connection-pool).

To measure the pooled path, run the load test against a backend started with `DATABASE_POOL=true` (and, if needed, `DATABASE_POOL_MAX_SIZE`) in its environment. No pooled run has been recorded yet (tracked in #2035, along with a saturation check, pgBouncer and the default decision), so the budgets make no claim about it.

### Filtered, grouped and ranged reads — #2785

Parameter forms that no other scenario sends. All run on the load-test board as `demo2`, after every other scenario, so no earlier scenario's peak RSS changes. Their budgets came from job 19141221967 ([#2993](https://gitlab.com/visiban/visiban/-/issues/2993), see [Pending budgets](#pending-budgets)).

| Scenario | Request | Why |
|---|---|---|
| `flow_overview_group_swimlane`, `flow_overview_group_label` | `metrics/overview/?days=90&limit=300&group_by=swimlane` or `label` | The breakdown does work an ungrouped read skips |
| `flow_overview_swimlane_filter`, `flow_overview_label_filter` | the same with `swimlane_id` or `label_id` | The swimlane is the timeline sample card's; the label is the one most cards carry |
| `flow_overview_date_range` | `metrics/overview/?from_date=&to_date=&limit=300`, 60 to 30 days ago | A range that doesn't end today |
| `flow_overview_365` | `metrics/overview/?days=365&limit=300` | The widest rolling range |
| `flow_cumulative_flow_day` | `metrics/cumulative-flow/?date=`, 30 days ago | The day drill-down on a board with little archived history (`aged_flow_cumulative_flow_day` is the aged one) |
| `board_movements_exclude_type` | `movements/?exclude_type=archived,unarchived` | [The child board preview's form](#the-child-board-previews-reads-2739) |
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
| MCP `board_flow_metrics` and `aging_cards` | The job doesn't set `MCP_SERVER_ENABLED`, and the script has no MCP client |
| Multi-user contention for the analytics slot | Needs one token per user, which only the [exit run](#exit-run-absolute-bars-for-the-analytics-beta-exit-2588) provisions |
| A gated-stage board | No new scenario needed: the load-test board has had a gated stage since [#2405](https://gitlab.com/visiban/visiban/-/issues/2405) (three sub-columns on "Doing", with gate transitions), so every `flow_*`, summary and analytics scenario on it already runs the gated path |

**Yes, but:**

- **`group_by=custom_field`:** adding custom fields changes the board every other budget on it was derived from.
- **`movements` with `parent_id`:** the linked board's cards are bulk-created with no movement history, and the load-test board has no parent links. The page would be empty.
- **MCP `board_flow_metrics` and `aging_cards`:** whoever adds one must stay under `MCP_THROTTLE_COMPUTE_RATE` (30 a minute by default, with no `DEBUG` bypass).
- **Multi-user contention:** the exit run covers the burst, manually. The nightly runs at `ANALYTICS_MAX_CONCURRENT=2`, not the shipped 1.

## The fixture

The job seeds a dedicated, larger board, never the real demo board:

```bash
cd backend
python manage.py seed_demo_data --force --scale 20 --extra-boards 199 --with-notifications \
    --aged-generations 4 --linked-boards --computed-values-board --share-link-board \
    --move-preview-group --assign-extra-board-cards --dimension-matrix-boards
```

The large fixture is regenerated fresh in an ephemeral CI database on every run and is never committed anywhere.

- **`--scale 20`** replicates the demo board's 10-swimlane layout 20 times: **200 swimlanes, ~2,400 cards** (11-13 cards per swimlane, same distribution `seed_demo_data` always uses; see its docstring). The board is named **"Visiban Load Test Board"**, distinct from `"Visiban Demo Board"`, so this job can never collide with or overwrite the manual `seed-demo-data` job's data, in CI or on the shared demo environment.
- **20 members** on that board: the 5 demo users plus 15 `loadtest*` filler accounts with unusable passwords (`--scale > 1` only). Members x cards made the board list's count annotations expensive (two multi-valued joins multiplying, #1723), and a 5-member fixture couldn't expose it.
    - `GET /api/v1/boards/` now computes `member_count` / `card_count` / `archived_card_count` as independent correlated subqueries, and the access filter uses an `EXISTS` membership predicate rather than a join, so the members x cards row blow-up is gone.
    - The job times that endpoint as the `board_list` scenario, as the board owner (`demo1`, via `--owner-token-file`) so the 20 memberships are on the measured path. `card_search_multi_board` runs as `demo3`; every other scenario still runs as `demo2`.
    - It has a committed budget in `backend/nightly-load-test-baseline.json` (added by [#1767](https://gitlab.com/visiban/visiban/-/issues/1767)).
- **`--extra-boards 199`** ([#1810](https://gitlab.com/visiban/visiban/-/issues/1810)) adds 199 small boards ("Visiban Load Test Extra Board 001" and on; one swimlane and 8 cards each, 1,592 cards) owned by `demo3`. With the load-test board, `demo3` can access **200 boards**, the many-board side of the card query's plan switch.
    - The boards belong to `demo3` alone, so the `demo1` `board_list` scenario and every `demo2` scenario can see the same boards as before.
    - The `cards` table does grow by about 67% (about 3,980 cards in total), so those scenarios are expected, not proven, to be unaffected. [#1808](https://gitlab.com/visiban/visiban/-/issues/1808) re-derived the whole file from the first NUC run with this fixture (job 17348200339).
    - The job's `LOAD_TEST_EXTRA_BOARDS` variable sets the count. The script fails before timing anything if `demo3` can access fewer than `--min-multi-boards` boards (default 50). The CI job passes `LOAD_TEST_EXTRA_BOARDS + 1`, so a seed that silently shrinks fails.
    - The baseline's `fixture` block records `extra_board_count` and `multi_board_accessible_boards`.
- **`--aged-generations N`** ([#2430](https://gitlab.com/visiban/visiban/-/issues/2430)) seeds a SEPARATE board, "Visiban Load Test Aged Board": the same shape as the load-test board (about 2,400 active cards) plus `N` archived generations.
    - Generation `g` is every active card copied with its movements shifted `90 * g` days back and archived at that point, so 4 is about a year of history (about 12k cards, 125k movements) and 12 is about three years (the stress run's size, 31k cards, 323k movements).
    - `LOAD_TEST_AGED_GENERATIONS` sets it in CI (4, to keep the job short; raise it in a manual run to see the cliff).
    - It is a separate board because adding history to the load-test board would silently change every committed budget derived without it.
    - Requires `--scale > 1`. Seeding takes about as long as the load-test board itself, since the copies are bulk-inserted.
- **`--linked-boards`** ([#2424](https://gitlab.com/visiban/visiban/-/issues/2424)) seeds 5 parent boards (`cards_can_have_children` on, 5 cards each) and "Visiban Load Test Linked Board", a 500-card child board where every card has a parent: 20 children per parent, spread across the 5 parent boards.
    - The links are bulk-written but only between boards that satisfy `link_allowed` and under `CHILDREN_PER_PARENT_LIMIT`. Requires `--scale > 1`.
- **`--linked-boards` also seeds the children-view fixture** ([#2538](https://gitlab.com/visiban/visiban/-/issues/2538)): "Visiban Load Test Children View Board" (parent tier, 500 parents over 5 lanes) and "Visiban Load Test Children View Child Board" (50,000 children, 100 per parent, spread across the five columns). That adds about 50,000 cards, so the existing gated scenarios' budgets may move for the same reason as the aged fixture, expected and not proven.
- **`--assign-extra-board-cards`** ([#3192](https://gitlab.com/visiban/visiban/-/issues/3192)) assigns every open card on the `--extra-boards` boards to their owner (`demo3`) and gives every second one a due date, for the `my_cards` scenario. It reassigns no card that already has an assignee and adds no card. Requires `--extra-boards`.
    - `card_search_multi_board` runs as `demo3` over the same 200 boards and now returns these cards with a populated `assignee` (the nested `BoardUserSerializer`) and a `due_date`, so its budget may move (expected, not proven): compare the next NUC run against its measured p95 of 90.2 ms (committed budget 130 ms).
    - `home_attention_counts` and the other scenarios do not read assignee or due date.
- **`--move-preview-group`** ([#3148](https://gitlab.com/visiban/visiban/-/issues/3148)) seeds a group and its subgroup with 4 boards of 2,500 cards, every other card assigned to one of 20 members who lose access when the group moves, and every fifth card archived, for the `move_preview` scenario. That adds 10,000 cards, so other budgets may move: expected, not proven. Requires `--scale > 1`.
- **Gate rows** ([#2405](https://gitlab.com/visiban/visiban/-/issues/2405)) are seeded on the load-test board itself when `--scale > 1`. Deterministic and bulk-written, so the seeded random stream is untouched. The aged and linked boards have none.
    - **What is seeded:** sub-columns "Build", "Test" and "Ready" on the "Doing" stage, `gates_passed` 0, 1 or 2 in rotation across its active cards, `pass` rows (the first linked to the card's move into the stage, the rest not) and a `reopen` row on some two-gate cards.
    - **Scenarios affected:** the sub-columns make `flow_metrics._gate_last_index` non-empty on this board, which turns on the gate-history query and the work/wait split (`_attach_wait`) for every scenario that loads the board's flow:
        - `board_summary` (when its 30-day completion load selects a card)
        - `board_analytics` (the heatmap's dwell load)
        - the committed-budget `flow_cycle_time`, `flow_throughput`, `flow_cumulative_flow`, `flow_wip_age`, `flow_dwell`, `flow_blocked`, `flow_attention` and `flow_swimlanes`
        - `flow_overview` and `analytics_overview`

        `card_timeline` also runs its own gate query.
    - **Budgets:** theirs were re-derived from job 18346366386, the first NUC run that includes the gate rows.
    - **`/full/` payload:** the sub-columns also change it (`columns__sub_columns` is prefetched, and about two thirds of the "Doing" cards carry a nonzero `gates_passed`), so the `board_full` and `card_list` budgets were re-derived from the same run (job 18346366386), which is the first to include the gate rows.
- **The aged, linked and parent boards belong to `loadtest_analytics`, and to nobody else.** The user has an unusable password, like the filler accounts.
    - **Why:** `card_search` filters on the viewer's accessible board ids, so giving `demo2` or `demo3` access would change a gated plan. One account with its own token leaves what viewers can see unchanged.
    - **Row counts still grow** when the aged fixture is on (`cards` from about 4k to about 16.5k, movements about 5x; the linked fixture adds about 525 more cards and the children-view fixture about 50,500 (500 parents plus 500 x 100 children), so about 67.5k with `--linked-boards`). That can shift query plans and timings for the existing gated scenarios, so their budgets may move: expected, not proven (as with [#1810](https://gitlab.com/visiban/visiban/-/issues/1810)).
    - **Access, not authorship:** the isolation is about board *access* (memberships and ownership). `demo1`-`demo5` are still the assignees and creators of the aged board's cards, and archived copies inherit the assignee. No scenario filters by assignee or author, and a test pins this so a change is deliberate.
    - **Blocks:** since [#2783](https://gitlab.com/visiban/visiban/-/issues/2783) every fifth archived copy carries one closed two-day block (`CardBlock`) inside its own lifetime, so the block reads face rows that grow with the board's age; budgets derived before that change did not include them.
    - **Known limit:** `blocked_at` / `due_date` on the copied cards are not shifted.
- **Deep movement history.** With `--scale > 1`, every card that has moved off the first column also gets 10 extra back-and-forth moves right after creation, so cards carry ~12-16 lifetime movements. Card-serving reads must not scale with that history ([#1883](https://gitlab.com/visiban/visiban/-/issues/1883)); a regression to loading every movement per card is invisible to query-count guards but shows up here as latency. The extra moves predate the real stage transitions, so each card's current column and `last_moved_at` are unchanged.
- **`--with-notifications`** seeds 60 unread `Notification` rows for the `demo2` user. That is more than the 50-row cap `NotificationListView` applies (`NotificationUnreadCountView` is uncapped and counts all 60), so the job exercises the same "more unread than the cap" path a busy real inbox hits.
- **A fixture size with no stated card/swimlane count is meaningless**: a p95 is only interpretable next to its data volume. `nightly-load-test-results.json` (the job's artifact) records the actual card and swimlane count with the timings, and `backend/nightly-load-test-baseline.json` records what the committed budgets were derived against.

### VACUUM ANALYZE after the seed

After the seed and token provisioning, and before the server starts, the job runs `VACUUM ANALYZE` once ([#2518](https://gitlab.com/visiban/visiban/-/issues/2518)). The step fails the job if it fails.

Since [#2430](https://gitlab.com/visiban/visiban/-/issues/2430) the seed bulk-inserts about 100k more movements (the aged board) immediately before measuring. On a freshly built CI Postgres, nothing guarantees autovacuum has caught up, so the measurement can overlap autovacuum, run on stale planner statistics, and run without a visibility map (no index-only scans). All eight `flow_*` p95 budgets went red on `main` after that change.

Production databases are autovacuumed, so measuring after a vacuum is more representative and deterministic, not more lenient. No budget changed. Whether this fully explains the regression is unproven until the manual `nightly-load-test` job comes back green on it.

## Auth

The job reuses `manage.py provision_fuzz_token` (already used by `backend-schema-fuzz`) to mint a scoped, non-admin Personal Access Token for `demo2`. It writes the token to a CI-only file (`VISIBAN_LOAD_TEST_TOKEN_FILE`, mode `0600`, never logged). No credential is hardcoded anywhere in the job or the script, following the same "no hardcoded credentials" rule as every other backend job in `.gitlab-ci.yml`.

- **`--set-random-password`** is the same flag the schema-fuzz jobs use ([#1607](https://gitlab.com/visiban/visiban/-/issues/1607)). `demo2` is seeded with no usable password, and a password change revokes every token.
    - The flag gives `demo2` a random password that's never recorded, so the password-change routes require a current password and no request can revoke the job's token mid-run.
    - The flag is off by default, and the command is for throwaway CI databases like this job's only.
- **Third token:** the job provisions one for `demo3` (`VISIBAN_LOAD_TEST_MULTI_BOARD_TOKEN_FILE`) the same way, used by `card_search_multi_board` alone.

## The schedule

Configure once in GitLab: **CI/CD → Schedules → New schedule**

- Target branch: `main`
- Cron: `0 0 * * *`, timezone `America/New_York` (daily at midnight Eastern, 04:00 UTC during daylight time and 05:00 UTC in winter; schedule 4463581)
- Variables: `LOAD_TEST_SCHEDULE=true`

The job can be run manually at any time, via "Run pipeline" or the job's manual play button. The manual path is advisory (`allow_failure: true`); the scheduled run is blocking.

!!! warning "This step is easy to skip silently — #1213"
    This is GitLab project configuration, not a file in this repo, so nothing in a diff or a
    review catches it being missed.

    It *was* missed: the schedule above was never created after this job merged, and the gap
    sat undetected until #1213 found it, by which point a real ~40% p95 regression on
    `GET /boards/{id}/full/` had already shipped past it.

    The `schedule-config-check` job (`scripts/check-pipeline-schedules.sh`) now asserts this
    schedule (and every other `$CI_PIPELINE_SOURCE == "schedule" && $VAR == "true"` rule in
    `.gitlab-ci.yml`) has an active GitLab schedule setting its variable, on every
    scheduled pipeline run. See [CI gate self-tests](ci-gates.md).

## Failure notifications

The scheduled run is blocking (not `allow_failure`), so a budget violation (a p95 breach on both passes, or a peak-RSS breach) fails the pipeline. GitLab emails every project maintainer who has "Failed pipeline" notifications enabled (**Profile → Notifications → Global notification level → "Watch"**, or per-project under **Project → Notification settings**). The nightly CVE scan (`backend-dep-scan` / `frontend-dep-scan`, on the separate Nightly schedule) relies on the same mechanism.

The load test keeps its own schedule rather than joining that one because its latency budgets are noisy on a busy runner. See [Scheduled pipelines](ci-gates.md#scheduled-pipelines).

When every scenario is slower at once, the analytics-free ones included, check the host before the code: see [every scenario slower at once on one NUC](../maintainers/known-ci-failures.md#nightly-load-test-every-scenario-slower-at-once-on-one-nuc-2726) (#2726) for the A/B method and what to check on the runner.

## Budget derivation — the rule

**Budgets are committed to the repo, in `backend/nightly-load-test-baseline.json`, and every `budget_p95_ms` must trace to a `measured_p95_ms` via a stated formula — never a round number picked because it looked reasonable.** TruePPM's postmortem is explicit about why: its 2000ms budget was loose enough that a 2x regression (683-851ms baseline &rarr; 1330ms) sat inside it without ever firing.

The formula this repo uses:

```
budget_p95_ms = ceil(measured_p95_ms * 1.4 / 5) * 5
```

- **1.4x** is the midpoint of the 1.3-1.5x range #1082 specifies. It's tight enough that a meaningful regression still trips the budget, and loose enough to absorb ordinary CI-runner noise between runs.
- **Rounding up to the nearest 5ms** gives the comparison a small amount of headroom for measurement jitter. The number is still fully determined by the measured baseline, just not reported to sub-millisecond precision.

!!! warning "Budgets are only valid on NUC runners"
    Budgets are absolute milliseconds, so they only hold on the hardware they were measured
    on. The job is pinned with `tags: [nuc]` (see [CI Runners](../maintainers/ci-runners.md)).

    | Baseline | Runner |
    |---|---|
    | Current: job 18170442650, main @ f863f39ff, 2026-11-19 | `gitlab-runner-nuc-2-visiban` |
    | Earlier: job 17304593759, #1767 | `runner-04-NUC` |
    | Earlier: job 16796708105, #1233 | `gitlab-runner-nuc-2-visiban` |

    Before the pin, the 2026-10-08 scheduled run landed on `gitlab-runner-dell-01-visiban` and
    failed `card_timeline`, `notifications_list` and `notifications_unread` by 1.3-1.8x with no
    relevant code change, while every NUC run before it had passed.

    When re-deriving, take the artifact from a NUC run, and re-derive the whole file if the
    runner class ever changes.

### Re-deriving the baseline (do this at every release, and whenever the fixture size changes)

1. Trigger the `nightly-load-test` job (wait for the schedule, or run it manually).
2. Download its `nightly-load-test-results.json` artifact.
3. For each endpoint, recompute `budget_p95_ms` from that run's `p95_ms` using the formula above.

    - Use a run whose `remeasure.recovered` list is empty: a scenario's top-level `p95_ms` is its first pass, so a recovered breach (#2726) would put a contended figure into the budget. If it is not empty, run again rather than take the figures from it.
    - Triage any scenario in `remeasure.breached_both` first: only a slowdown that is an intended cost belongs in a new budget.
    - Check the per-scenario `host_load` figures before you trust a run: a `--measure-only` run loads no budgets, so both lists are empty whatever the host was doing.
4. Update `backend/nightly-load-test-baseline.json`'s `measured_p95_ms`, `measured_p99_ms`, and `budget_p95_ms` fields (and, for an entry with a `pending_budget` key, delete that key once its budget is set), its top-level `measured_at`, and its `fixture` block if the fixture size changed. Recompute the whole file in one pass. Never hand-adjust a single `budget_p95_ms` without also updating the `measured_p95_ms` it supposedly came from.
5. For every scenario with a `pending_memory_budget` key, set `budget_peak_rss_mb = ceil(peak_rss_mb * 1.4 / 5) * 5` from the same artifact and delete that key.

    - The first NUC run with the aged and linked boards ([#2430](https://gitlab.com/visiban/visiban/-/issues/2430), [#2424](https://gitlab.com/visiban/visiban/-/issues/2424)) is also what assigns the new scenarios' first p95 budgets.
    - A budget that would fail today because of an open fix ([#2444](https://gitlab.com/visiban/visiban/-/issues/2444), [#2426](https://gitlab.com/visiban/visiban/-/issues/2426), [#2427](https://gitlab.com/visiban/visiban/-/issues/2427)) stays pending against that issue rather than being loosened. Only then close #2430.
    - The `suppressions-check` job now scans `pending_memory_budget` too, so a leftover key blocks the day #2430 closes; this step is still the one that clears it.
6. Flip `status` from `"provisional"` to `"ci-derived"` the first time this is done from a real scheduled pipeline run (see the note below).

!!! note "Re-derived from the first real CI run — #1233"
    The baseline committed alongside #1082 was measured locally (a development machine, not a
    GitLab CI runner) and stayed `"provisional"` until a real scheduled run existed to re-derive
    it from — see #1213.

    That run happened 2026-09-29T03:00 UTC; `backend/nightly-load-test-baseline.json` is now
    `"ci-derived"` from its artifact (job 16796708105), following the steps above.

    The very next scheduled run (2026-09-30T03:00 UTC) failed against the *old* provisional
    budgets on `board_full`/`card_timeline`/`notifications_unread` — its measured numbers pass
    comfortably against the re-derived budgets, confirming the stale provisional file was the
    cause, not a new regression.

    `board_full` is the most CPU-bound of the six endpoints (per-card DRF serialization across
    ~2,388 cards, #1212) and shows the widest run-to-run variance on a shared CI runner as a
    result — expect it to move more between runs than the lighter endpoints.

!!! note "Re-derived after the 20-member fixture and `board_list` — #1767"
    The seed fixture grew to 20 board members and the `board_list` scenario was added (#1723), so
    the whole file was re-derived on 2026-10-20 from the first scheduled run after both landed
    (job 17304593759, pipeline 2965970261, started about 04:08 UTC, on `runner-04-NUC`, tag
    `nuc`).

    `board_list` is new and got its first budget (p95 37.2ms, budget 55ms), measured as the board
    owner so the 20 memberships are on the path. The other budgets were recomputed from this
    run, not hand-adjusted, and all moved up:

    | Scenario | Budget before | Budget after |
    |---|---|---|
    | `board_full` | 1430ms | 1695ms |
    | `card_search` | 120ms | 155ms |
    | `card_timeline` | 55ms | 60ms |
    | `notifications_list` | 50ms | 60ms |
    | `notifications_unread` | 40ms | 45ms |

    Those increases are **not** attributable to the fixture change: they predate #1723
    (`board_full` p95 was 981-1042ms on `gitlab-runner-nuc-2-visiban` on Oct 1-4 versus
    1172-1375ms on Oct 9-19). The new `board_full` budget leaves under 3% headroom over the
    worst past run (1650.7ms, the Oct 12 failure against the old 1430ms budget).

    - **`board_full`:** [#1800](https://gitlab.com/visiban/visiban/-/issues/1800) partly
      attributed the rise to the psycopg 3 migration and mitigated it with a backport
      ([drift](#the-october-2026-board_full-drift-1800));
      [#1807](https://gitlab.com/visiban/visiban/-/issues/1807) attributed the rest
      ([remaining step](#the-remaining-driver-step-1807)).
    - **The other rises** were investigated in
      [#1805](https://gitlab.com/visiban/visiban/-/issues/1805)
      ([drift](#the-october-2026-card_search-and-notifications_unread-drift-1805)).

    The previous derivation ran on `gitlab-runner-nuc-2-visiban`; both are NUC-class
    (`nuc`-tagged) runners, so the file was re-derived as a whole rather than patched.

!!! note "Re-derived after the #1800, #1805 and #1810 changes — #1808"
    The whole file was re-derived on 2026-10-21 from job 17348200339 (pipeline 2971900609, a
    manual run of the nightly schedule on `main` at `58a4299b5`, on
    `gitlab-runner-nuc-2-visiban`, tag `nuc`). It's the first NUC run with the #1800 backport,
    the #1805 card filter and the #1810 `card_search_multi_board` scenario with its 199 extra
    boards.

    | Scenario | Measured p95 (ms) | Budget (ms) |
    |---|---|---|
    | `board_list` | 38.3 | 55 |
    | `board_full` | 1227.5 | 1720 |
    | `card_search` | 73.1 | 105 |
    | `card_search_multi_board` | 85.2 | 120 (its first budget) |
    | `card_timeline` | 40.1 | 60 |
    | `notifications_list` | 38.5 | 55 |
    | `notifications_unread` | 27.6 | 40 |

    `card_search` fell from 155 to 105ms and the three light endpoints fell by 0-5ms.
    **`board_full` went up from 1695 to 1720ms:** this sample's p95 (1227.5ms) is above the
    previous derivation's (1210.5ms), so the #1800 backport doesn't show as a lowering on it.

    This is one run, and the two derivations ran on different runners (`runner-04-NUC` before),
    so it isn't a clean before/after of the code. `card_search_multi_board` p95 was 85.2ms
    against 73.1ms for the one-board `card_search`; no `EXPLAIN` was run on this fixture, so the
    plan is still unconfirmed.

!!! note "Whole file re-derived on 2026-11-19 — #2195, #2237, #1298, #2110, #2063"
    The whole file was re-derived on 2026-11-19 from job 18170442650 (the scheduled run on
    `main` at `f863f39ff`, on `gitlab-runner-nuc-2-visiban`, tag `nuc`).

    The flow, summary and analytics scenarios (#2110) and `card_list`/`cards_archived` (#2237)
    got their first budgets. `board_full` measured 824.5ms against 1227.5ms in the previous
    derivation, so its budget fell from 1720 to 1155ms; `card_search_multi_board` measured
    89.1ms and went from 120 to 125ms. The two derivations differ in commit and date, so the
    change is not attributed.

    `card_timeline_counts` (#2195) and the three `board_movements` scenarios (#2237) postdate
    the run and stay ungated (`pending_budget`) until the next re-derivation (since re-derived
    from job 18346366386, #2430). The email login plan check (#1298) is not a latency scenario
    and has no budget.
    check (#1298) is not a latency scenario and has no budget.

## The October 2026 `board_full` drift — #1800

**Verdict: a real regression, partly attributed and mitigated in code.** The evidence is the local experiment below, not the CI history. Two parts:

- In a local 2x2 run, switching from psycopg2 to psycopg 3 ([#1252](https://gitlab.com/visiban/visiban/-/issues/1252), merged 2026-10-04 at 10:47 EDT) added 11-12% to the `board_full` mean. The endpoint ran the same 17 queries and returned byte-identical JSON.
- Django ticket [#36960](https://code.djangoproject.com/ticket/36960) is the mechanism for the largest identified part of that cost.

A backport mitigates the parser part. [#1807](https://gitlab.com/visiban/visiban/-/issues/1807) attributed the rest and fixed nothing further in Visiban code; one in-app option is untried ([#1813](https://gitlab.com/visiban/visiban/-/issues/1813)). See [The remaining driver step](#the-remaining-driver-step-1807).

### What the scheduled runs show

The CI history is consistent with a step after #1252 but doesn't establish one on its own. The data before Oct 5 is too noisy.

There were 25 completed scheduled `nightly-load-test` jobs between 2026-09-29 and 2026-10-20, including 3 retried jobs on Sep 29-30 that a default job listing hides. Card count was 2388 in every one. The jobs ran on:

- `gitlab-runner-nuc-2-visiban` (12),
- `Runner-03-NUC` (11),
- `gitlab-runner-dell-01-visiban` (1, Oct 8, before the `nuc` pin),
- `runner-04-NUC` (1, Oct 20).

The table uses `board_full` p50, which is less noisy than p95. It covers all 23 NUC jobs from Sep 29 to Oct 19, split at the first run that included #1252 (Oct 5). It leaves out the dell-01 job (different hardware class) and the runner-04 job (a single run, after the #1723 fixture change).

| Runner | Before (Sep 29 to Oct 4, without #1252) | After (Oct 5 to Oct 19, with #1252) |
|---|---|---|
| `gitlab-runner-nuc-2-visiban` | 6 jobs: 910-1144ms, median 980ms | 6 jobs: 1074-1200ms, median 1128ms |
| `Runner-03-NUC` | 3 jobs: 944-1231ms, median 1180ms | 8 jobs: 1050-1326ms, median 1154ms |

Per job, before Oct 5 (job id, p50):

- `gitlab-runner-nuc-2-visiban`: 16796278537 1143.7ms (Sep 29, retried, where the lighter endpoints were slow), 16796708105 959.1ms (Sep 29), 16825562214 1124.0ms (Sep 30, retried), 16854145294 995.5ms, 16885874829 910.5ms, 16918108892 965.1ms (Oct 1-4).
- `Runner-03-NUC`: 16796417688 1230.8ms (Sep 29, retried), 16826298383 1179.5ms (Sep 30), 16909453148 943.6ms (Oct 3).

Four of the 9 NUC jobs before Oct 5 fall inside the "after" range, all of them on Sep 29-30. The other 5 (one on Sep 29 and the 4 from Oct 1-4) were 910-996ms.

- On `gitlab-runner-nuc-2-visiban` the medians moved from 980ms to 1128ms (+15%).
- On `Runner-03-NUC` they didn't move: 1180ms before, 1154ms after.
- A reader who sets Sep 29-30 aside sees a clean step, and one who keeps it doesn't. That is why the verdict rests on the local measurement.

Between the last job without #1252 (Oct 4, `7dee839ca`) and the first job with it (Oct 5, `724fbdd4b`), the job used the same `python:3.12-slim` image and the same job definition, and neither the load-test script nor `seed_demo_data` changed. Two direct dependency bumps in `backend/requirements.lock` account for every lock change between them:

- `psycopg2-binary` 2.9.11 became `psycopg` 3.3.6 plus `psycopg-binary` 3.3.6 (#1252).
- `mcp` 1.30.0 became 2.3.0 (#1253). Its transitive set changed with it:
  - `httpx` and `httpcore` were replaced by `httpx2` and `httpcore2`, and `httpx2-jsfetch` was added.
  - `mcp-types`, `opentelemetry-api` and `truststore` were added.
  - `httpx-sse`, `pydantic-settings` and `python-dotenv` were dropped.

The MCP SDK and its dependencies aren't on the request path (`MCP_SERVER_ENABLED` is off in the job, so the SDK is never imported). The `board_full` serializer change in the same window (#1077) only adds schema `help_text`.

The 2026-10-12 failure (job 17100891040, p95 1650.7ms against the then-1430ms budget) was a tail outlier. Its p50 was 1304ms, inside the post-Oct-5 range. The next two runs, on a commit with no change to the board serializer, view or requirements, measured p95 1228ms and 1155ms.

### Root cause, measured

Django 5.2 parses every `timestamptz` value through `django.db.backends.postgresql.psycopg_any.BaseTzLoader`. That class subclasses psycopg's **pure-Python** `TimestamptzLoader`, so each datetime is parsed by a regex in Python, even with `psycopg[binary]` installed. The C loader that package ships is never used.

- This is Django ticket [#36960](https://code.djangoproject.com/ticket/36960), fixed upstream only in Django 6.1 (commit `994fa77`).
- psycopg2 parsed these values in C.
- One `board_full` response on the load-test board loads about 44,000 `timestamptz` values (cards, movements and the other prefetched rows).

    *(Measured before #1883, when every card's full movement history was loaded; `board_full` no longer loads movement rows, so the current figure is lower. The budgets were re-derived on the deeper fixture from job 18346366386, 2026-11-25; this per-response value count was not taken again.)*

The cause was measured locally on a scale-20 fixture against PostgreSQL 17, not inferred from the dates.

- **Same SQL, same payload.** Under both drivers the endpoint runs 17 queries and returns byte-identical JSON. A query-count guard can't see this regression.
- **The driver accounts for the step.** A 2x2 run crossed pre-drift code (`7dee839ca`) and current code with each driver: 4 interleaved rounds of 40 requests each, `DEBUG=True` as in CI.
    - Changing the driver added about 11-12% to the mean on either code base: 622ms to 696ms on the old code, 630ms to 700ms on the current code.
    - Changing the code under psycopg2 added about 1% (622ms to 630ms).
    - p95 rose more than the mean (about 667ms to 839ms on the old code), which matches the ~25% p95 rise CI saw.
- **The Python timestamptz parser is the largest single identified part.** A profile of 5 requests showed about 44,000 calls per request to `psycopg/types/datetime.py` `_load_iso`.
    - In a micro-benchmark that loads 14,014 `timestamptz` values from the fixture, the per-value cost was about 1.5µs under psycopg 3 and 0.47µs under psycopg2. At 44,000 values that comes to about 45ms per request, out of a 74ms mean step on the old code.
    - #1800 didn't attribute the rest of the driver difference. [#1807](https://gitlab.com/visiban/visiban/-/issues/1807) did. See [The remaining driver step](#the-remaining-driver-step-1807).

### The mitigation

`backend/visiban/db_psycopg.py` backports Django 6.1's change onto 5.2's `BaseTzLoader`. It wraps the loader psycopg registers by default (the C one with `psycopg[binary]`) and then re-applies the connection timezone exactly as Django did before.

`boards.apps.BoardsConfig.ready()` applies it. Results are byte-identical to psycopg2's for the whole `board_full` response. With the backport in place:

- In the micro-benchmark, per-value loading drops from about 1.5µs to about 0.69µs (psycopg2: 0.47µs). At 44,000 values per response that saves about 36ms per request. The remaining 0.22µs per value is the Python wrapper and `.replace(tzinfo=...)`, which upstream Django 6.1 keeps too.
- End to end, a 3-arm run on current code (psycopg2, psycopg 3, psycopg 3 with the backport) was too noisy to resolve the effect well.
    - It used 6 interleaved rounds of 30 requests each, `DEBUG=True`, on a development machine.
    - The median of the per-round means was 649ms, 722ms and 701ms. The median per-round saving from the backport was 35ms, against a median driver step of 98ms.
    - Several individual rounds had the opposite sign, so read this only as agreeing with the micro-benchmark.
- `boards/tests/test_db_psycopg.py` pins the backport:
  - Values, tzinfo and errors must match Django's original `load`, captured from the unpatched class, for three session TimeZones and three Django timezones. The inputs include the overflow fallback, `infinity`, `-infinity` and BC values.
  - A real query on PostgreSQL must never call the Python ISO parser. That check fails without the backport.
  - The backport turns itself off on a Django that already has the upstream fix, and on a `BaseTzLoader` whose source no longer matches the reviewed fingerprint (logged as a warning).
- **Delete the module once the `Django` pin reaches 6.1.**

The backport removes roughly a third to a half of the driver step, not all of it. The remainder is attributed in [the next section](#the-remaining-driver-step-1807). Expect `board_full` to settle above its level without psycopg 3, not back at it.

The committed budget (1695ms) was derived from a run before this fix.

- [#1808](https://gitlab.com/visiban/visiban/-/issues/1808) re-derived it from a NUC run that includes the fix (job 17348200339): measured p95 was 1227.5ms and the budget was then 1720ms, higher than before, so the backport doesn't show as a lowering on that single sample.
- The 2026-11-19 re-derivation (job 18170442650) measured 824.5ms and set it to 1155ms.

Never hand-edit it.

### The remaining driver step — #1807

**Verdict: the remaining step comes from psycopg 3, from Django's timestamptz loader and from the garbage collector's response to psycopg 3. Nothing further was fixed in Visiban code. One in-app option is untried and tracked in [#1813](https://gitlab.com/visiban/visiban/-/issues/1813).**

With the backport in place, psycopg 3 still made the local `board_full` mean about 45ms slower (7%): the median of the four per-round differences against psycopg2. The medians of the per-round means in the table at the end of this section give a larger 52ms (668ms against 720ms), because a median of differences isn't the difference of two medians. Every step and part here is a paired per-round median; every absolute time is a median of per-round means.

With the collector on, which is how CI runs, the 45ms splits by phase of the request:

| Part | Effect on the step | Where it comes from |
|---|---|---|
| Garbage-collector pauses | +40ms | The collector's response to psycopg 3's allocations, inferred to come mostly from the binding below |
| Django's per-value timestamptz wrapper (fetch phase) | +26ms | Django: 6.1 keeps the same wrapper |
| Client-side binding of the six prefetch `IN` lists (execute phase) | +5ms | psycopg 3 |
| Row loading in C, which is faster than psycopg2's (fetch phase, without the wrapper) | -22ms | psycopg 3 |
| Everything else in the request | -4ms | Not attributed further |

The parts add up to 45ms. Each one is the median of its own per-round differences, so in general they add up only to within a millisecond or two.

With the collector off, the step was +26ms. The same split gives +27ms for the wrapper, +10ms for the binding, -15ms for row loading and +4ms for everything else.

**Watch out:** Don't combine the collector-off view with the one above. Turning the collector off isn't the same as removing its pauses: no reference cycle is freed, so the heap grows from request to request and the other phases change too.

That is why the binding costs 10ms there and 5ms with the collector on, and why the step with the collector off (+26ms) plus the pauses (+40ms) is more than the step with it on (+45ms). The off view only helps isolate CPU costs.

- **Garbage-collector pauses (+40ms).** `gc.callbacks` measured 204ms of collector pauses per request under psycopg 3 and 161ms under psycopg2. Most of that's in the three full collections each request runs under both drivers: 179ms against 137ms.
  - The C-loader arm below had the same pauses as the shipped arm, 1ms apart, so the wrapper isn't the cause.
  - Python starts a collection after a set number of container allocations. psycopg 3 adds about 29,000 per request: 418 young-generation collections against 377, at the default threshold of 700. More allocations likely move the full collections to later points, when more of the board is in memory.
  - That the extra allocations come from the placeholder parsing below is **inferred**, not isolated: the parsing creates objects per placeholder, both psycopg 3 arms show the same 418 collections, and the import footprint is ruled out below. But no arm removes the parsing on its own.
  - The collector is 161ms of psycopg2's 668ms mean. A step made of collector timing varies more between runs and runners than plain CPU time does.
- **The timestamptz wrapper (+26ms).** The backport delegates to psycopg's C loader and then calls `.replace(tzinfo=self.timezone)` on each value, exactly as Django 6.1 does. That is a Python call per value, about 43,800 per response.
    - A counterfactual arm registered psycopg's C loader directly, with no Python wrapper. Its fetch phase was 26ms shorter than the shipped arm's (24.3ms against 50.7ms), and its whole request was 23ms shorter (per round +24, +27, +22, +14).
    - In the request, the wrapper costs about 0.6µs per value, more than the 0.22µs the #1800 micro-benchmark measured in isolation.
- **Client-side binding (+5ms).** `prefetch_related` renders as `WHERE card_id IN (%s, %s, ...)`, with one placeholder per card. Six of the request's queries carry 2,388 or 2,389 placeholders each, 14,329 in total.
  - Django's psycopg 3 backend binds parameters client-side (`ClientCursor`).
  - psycopg 3 splits the query text on its placeholders in Python (`psycopg/_queries.py`, `_split_query`). That creates a regex match, a tuple and a `QueryPart` for every placeholder.
  - psycopg caches the split only for queries of at most 4,096 bytes and 50 parameters (`MAX_CACHED_STATEMENT_LENGTH`, `MAX_CACHED_STATEMENT_PARAMS`), so these six are split again on every request. psycopg2 did this in C.
  - Composing one of them took about 2.5ms under psycopg 3 and 1.1ms under psycopg2, about 8ms over the six.
- **Row loading (-22ms).** Without the wrapper, psycopg 3's fetch phase was 22ms shorter than psycopg2's (24.3ms against 45.6ms). psycopg 3's C row loading is faster, and it absorbs most of the wrapper's cost.

Ruled out, each by measurement or by reading the path:

- **psycopg 3's import footprint.** psycopg 3 adds about 8,100 GC-tracked objects at startup, so it looked like a cause of the slower collections. A psycopg2 arm with psycopg 3 imported, but not used, measured the same as plain psycopg2: 8ms faster with the collector on and 3ms faster with it off, both within noise.
- **Network and server time.** Replaying the request's `SELECT`s with their SQL already composed took 103.7ms under psycopg2 and 101.7ms under psycopg 3.
- **Other Python-side loaders.** Every other column type in the response (varchar, text, bool, int2, int4, int8, uuid, date, jsonb) loads through psycopg's C loaders. Django registers psycopg's `TextLoader` for jsonb, inet and cidr, and psycopg substitutes its C version for it.
- **Row factory.** Django uses psycopg 3's default tuple rows, built in C. They are faster than psycopg2's (above).
- **Server-side cursors.** Not used on this path. Django opens a named cursor only for chunked `.iterator()` reads, and `board_full` makes none.
- **Server-side binding.** Django's `OPTIONS["server_side_binding"]` wouldn't help. psycopg's server-side `PostgresQuery` splits the query with the same `_split_query`, behind the same 4,096-byte and 50-parameter cache limits as the client-side `PostgresClientQuery` (`psycopg/_queries.py`, the two `convert` methods).
- **Pipeline mode.** Django doesn't use it. Each prefetch query also needs the ids returned by the query before it, so the round trips couldn't be pipelined anyway.
- **The previous response staying in memory.** Each request's first full collection frees about 207,000 objects from the previous `board_full` response.
  - The `@extend_schema` decorator on the `full` action passes its schema class through the view's init kwargs, and DRF's schema descriptor then stores each new view instance on that class. So the last view, its response and the serialized board stay referenced until the next request to the same action.
  - Removing that reference didn't change latency: the objects are reference cycles that only the collector frees in either case.
  - It's the same under both drivers and isn't part of this step.
  - **Superseded (#3007):** the retention cost every *later* request, not this one: each full collection on any endpoint walked the retained response. The holder was the `@extend_schema` schema class, not an instance, and it is fixed; see [the December 2026 `card_search` tail](#the-december-2026-card_search-tail-3007).

Why the parts aren't fixed here:

- **The wrapper.** Registering psycopg's C loader directly returns the same values when the session TimeZone is UTC, which Django sets.
    - It doesn't return the same values for the overflow fallback values that `boards/tests/test_db_psycopg.py` pins: Django relabels a fixed-offset fallback value with its own timezone, and the C loader keeps the offset.
    - Django's `create_cursor` also reads `.timezone` from the registered loader class, which the C class doesn't have, so this would need a second patch to Django.
    - Django 6.1 keeps the wrapper, so the change would depart from upstream instead of backporting it.
- **The binding.** Raising psycopg's cache limits would keep a parsed copy of each large query in memory for each distinct board size. Those would be long-lived objects for the collector to walk, so the change would add to its work instead of removing it. The real fix is to not send thousands of placeholders.
  - Inside Django, that would mean one array parameter with `= ANY(%s)`, a change to how Django builds `prefetch_related` lookups.
  - Visiban could also do it without a Django change: `board_full` loads a single board, so it could fetch each child relation filtered by the board and attach the rows to the cards itself. That would remove the `IN` lists under psycopg2 too.
  - It's untried. The experiment is tracked in [#1813](https://gitlab.com/visiban/visiban/-/issues/1813).
- **The collector.** Tuning it is a process-wide change to every endpoint, not a driver change.
    - As a data point, calling `gc.freeze()` after startup made each arm faster than the same arm with default settings in the same round: by about 53ms under psycopg2 (668ms to 616ms in the table) and about 77ms under psycopg 3 (720ms to 646ms).
    - It shrank the psycopg 3 step from about 45ms to about 24ms (30ms from the table's medians).
    - This is recorded as an observation only. No work on collector tuning is planned.
    - **Superseded (#3007):** the `gc.freeze()` decision is tracked in [#3008](https://gitlab.com/visiban/visiban/-/issues/3008).
    - **Superseded (#3008):** `gc.freeze()` after startup now ships, on by default; see [the December 2026 `card_search` tail after the fix](#the-december-2026-card_search-tail-after-the-fix-3008).

How it was measured, so it can be repeated:

- **Setup.** A throwaway `postgres:17-alpine` container (PostgreSQL 17.11). The fixture was seeded with `manage.py seed_demo_data --force --scale 20 --with-notifications` (2,395 cards). The run used Python 3.12.6, Django 5.2.17, psycopg 3.3.6 with `psycopg-binary`, and psycopg2-binary 2.9.11, on a development machine.
  - The measurement predates [#1810](https://gitlab.com/visiban/visiban/-/issues/1810), which adds 199 small boards to the nightly fixture and makes the cards table about 67% larger.
  - To repeat it on the current nightly fixture, seed with `manage.py seed_demo_data --force --scale 20 --extra-boards 199 --with-notifications --aged-generations 4 --linked-boards`. The extra boards belong to `demo3`, and the aged and linked boards to `loadtest_analytics`; all are separate from the `board_full` board, but this measurement wasn't repeated on that fixture.
- **Requests.** Each request ran in-process through Django's test `Client`, with `demo2`'s PAT from `manage.py provision_fuzz_token` and `DEBUG=True` as in CI. That is 19 queries per request: the 17 the endpoint runs, plus the two token queries.
- **Arms.** Each arm ran in a fresh process.
    - The psycopg2 arm sets `sys.modules["psycopg"] = None` before Django loads, so `psycopg_any` falls back to psycopg2.
    - The C-loader arm replaces `psycopg_any.register_tzloader` to register psycopg's default timestamptz loader for UTC, and skips the `.timezone` check in `create_cursor`. It's a timing counterfactual, not a candidate fix. Its responses were byte-identical to the other arms' on this fixture.
- **Phases.** Phase times come from wrapping `django.db.backends.utils.CursorWrapper._execute` and its `fetchone`, `fetchmany` and `fetchall`.
    - Collector time comes from `gc.callbacks`.
    - "Collector off" means `gc.disable()` in that process. "`gc.freeze()`" means `gc.collect()` then `gc.freeze()` after Django loads, before the warm-up requests.
- **Rounds.** Four interleaved rounds. Each round ran every arm under each collector setting once, with 3 warm-up requests and 15 timed requests.
    - The table gives the median of the four per-round means.
    - The step column gives the median of the four differences against psycopg2 under the same collector setting in the same round. Phase times in the text are medians of per-round means too.

| Arm | Collector on: mean | Collector on: step | Collector off: mean | Collector off: step | `gc.freeze()`: mean | `gc.freeze()`: step |
|---|---|---|---|---|---|---|
| psycopg2 | 668ms | — | 491ms | — | 616ms | — |
| psycopg2, with psycopg 3 imported but not used | 659ms | -8ms | 489ms | -3ms | 618ms | -3ms |
| psycopg 3 with the backport | 720ms | +45ms | 517ms | +26ms | 646ms | +24ms |
| psycopg 3, C timestamptz loader with no wrapper (counterfactual) | 700ms | +22ms | 483ms | -7ms | 614ms | -5ms |

Per round, the psycopg 3 step was +45, +78, +44 and +36ms with the collector on, and +25, +27, +25 and +28ms with it off. This was measured on a development machine, not a NUC runner. The `board_full` budget was re-derived from a NUC run that includes #1800 in [#1808](https://gitlab.com/visiban/visiban/-/issues/1808); see the note under "Re-deriving the baseline".

### What #1800 did not explain

- **`card_search` and `notifications_unread`** show no driver effect locally: psycopg2, psycopg 3 and psycopg 3 with the backport measured within noise of each other. Their smaller rise (`card_search` p50 about 80ms to 84-90ms over the same period, and 100.7ms on `runner-04-NUC`) isn't the timestamptz loader.
  - Locally, `card_search` was about 14% slower on current code than on `7dee839ca`, with the same queries on both.

    (Measured with token auth, as in the load test, that's 10 queries. The token lookup and the token `last_used_at` update account for the extra two.) (Since #1964 the token `last_used_at` update runs at most about once a minute per token, so steady-state token-auth requests run one query fewer than these measurements.)
  - That comparison spans two separately seeded databases and wasn't taken further here.
  - #1805 explains these two, and also the `card_timeline` and `notifications_list` rises that the #1767 re-derivation absorbed. See [the #1805 section](#the-october-2026-card_search-and-notifications_unread-drift-1805) below.
- **Unpinned inputs.** The job installs `backend/requirements.txt`, not the hash-pinned `requirements.lock`, and its `python:3.12-slim` and `postgres:17-alpine` images are floating tags.
    - Transitive dependency and base-image versions can therefore change between two runs on the same commit.
    - Those unpinned versions aren't visible in the lock diff above, and this investigation didn't rule them out from the CI data. The local measurement reproduces a step of the observed size from the driver alone. When attributing a future drift, check them.

## The October 2026 `card_search` and `notifications_unread` drift — #1805

**Verdict: three separate effects. One was a code regression, now fixed. One was a runner change. The third is unattributed, sits inside the budget headroom, and wasn't pursued.**

1. **`card_search` on Oct 20 was a regression in the code.** [#1723](https://gitlab.com/visiban/visiban/-/issues/1723) rewrote the board access filter (merged Oct 19) and made the cross-board card query slower to *plan*. The query count and the payload stayed the same. #1805 fixes it in `CardQueryViewSet.get_queryset()`.
2. **All four light endpoints on Oct 20 ran on a different runner.** That run was the first scheduled run on `runner-04-NUC`. On endpoints whose code didn't change, it measured 6-10% slower than the other two NUC runners. This is one sample.
3. **All four light endpoints stepped up 2-6% at p50 at the Oct 4/5 boundary**, on both NUC runners.
    - That is 0.8-2.1ms on the three lightest and 3.2-4.4ms on `card_search`. It's the same boundary as the `board_full` step above.
    - A local driver A/B didn't reproduce it, so it's **unattributed**. It sits inside the 1.4x budget headroom and wasn't pursued.

`card_timeline` and `notifications_list`, which the #1767 re-derivation also moved up, rose only through effects 2 and 3. The budgets were **not** re-derived here, because no NUC run had measured the fix yet. [#1808](https://gitlab.com/visiban/visiban/-/issues/1808) then re-derived them from job 17348200339: the `card_search` budget fell from 155 to 105ms against a NUC p95 of 73.1ms (about 57ms locally).

### What the scheduled runs show

This uses the same 25 scheduled jobs and the same per-runner p50 method as #1800 above. The dell-01 job is excluded, and so is job 16796278537 (Sep 29, retried), where `notifications_unread`, `notifications_list` and `card_timeline` were 50-60% slower than in every other job. Each cell gives the median p50 across that runner's jobs:

| Endpoint | `gitlab-runner-nuc-2-visiban` before / after Oct 5 (5 / 6 jobs) | `Runner-03-NUC` before / after Oct 5 (3 / 8 jobs) | `runner-04-NUC` Oct 20 (1 job) |
|---|---|---|---|
| `card_search` | 81.0 / 84.2ms (+4%) | 80.3 / 84.7ms (+5%) | 100.7ms |
| `notifications_unread` | 23.8 / 24.9ms (+4%) | 24.5 / 25.8ms (+5%) | 28.1ms |
| `notifications_list` | 32.3 / 33.5ms (+4%) | 32.9 / 35.0ms (+6%) | 36.3ms |
| `card_timeline` | 32.3 / 33.1ms (+2%) | 32.5 / 34.4ms (+6%) | 36.7ms |

On the Oct 20 run, the light endpoints were above both other runners' post-Oct-5 medians (84.2, 25.5, 34.3 and 33.5ms): `card_search` by 20%, `notifications_unread` by 10%, `card_timeline` by 9% and `notifications_list` by 6%. `board_full` wasn't: 1136ms against a 1151ms median.

That run is the first after #1723 and #1721 merged (`37ad2d8e0` to `b1f1cf76b`), so the CI data alone can't separate the runner from the code. The local A/B below does.

### `card_search`: the access-filter rewrite (#1723)

Measured locally on one scale-20 database (PostgreSQL 17, `DEBUG=True` and no `CONN_MAX_AGE`, as in CI). The method was 6 interleaved rounds of 40 timed requests per endpoint, with the servers for both commits running against that same database. This answers #1800's open question: its 14% difference spanned two separately seeded databases.

- **Only `card_search` moved.** From `37ad2d8e0` (Oct 19 run) to `b1f1cf76b` (Oct 20 run), the median per-round p50 went from 69.1ms to 77.6ms, slower in every round, and p95 went from 72.9ms to 106.7ms. `notifications_unread`, `notifications_list` and `card_timeline` were unchanged within 1ms. All four returned byte-identical JSON on both commits.
- **Same queries, slower planning.** Both commits ran 10 queries with token auth (8 without the token lookup and its `last_used_at` update). Only the main card SELECT got slower, 25ms to 33ms. `EXPLAIN ANALYZE` on that statement:
  - Execution: unchanged (15.2ms and 15.1ms).
  - Planning: 11-15ms before, 19-23ms after, in fresh and warm sessions alike.
- **Mechanism.** The view filters cards with `board_id__in=get_accessible_boards_queryset(user)`. Before #1723 that subquery was `SELECT DISTINCT ... LEFT JOIN board_memberships`. #1723 replaced it with `owner = ... OR EXISTS(...)`.
  - PostgreSQL pulls the subquery up into the card SELECT's 7-table join (cards, board, column, swimlane, two users, external ref). With the `OR EXISTS` form, the planner spends longer on that join than the executor spends running it.
  - #1723's `Exists()` alone accounts for the rise (planning 19-20ms). [#1721](https://gitlab.com/visiban/visiban/-/issues/1721)'s role filter added nothing measurable.

**The fix.** `get_queryset()` now evaluates the accessible board ids as a list (one small extra query) and passes the literal list to `board_id__in`. The access rule itself is untouched: the same `get_accessible_boards_queryset()` decides which ids are in the list. On the same statement:

| Access filter in the card SELECT | Planning | Execution |
|---|---|---|
| Subquery, before #1723 | 11-15ms | 15ms |
| Subquery, after #1723 | 19-23ms | 15ms |
| Literal list, 1 board (this fixture) | 4.5ms | 0.65ms |
| Literal list, 200 ids | 5ms | 13.5ms |
| Literal list, 20,000 ids | 15-17ms | 14-15ms |

With this fixture's single board, the planner can walk `card_board_updated_idx` in cursor order and stop at the 51st row instead of sorting every match. With 200 ids it went back to the old scan-and-sort, at the old execution time. Even 20,000 ids plan faster than the subquery did after #1723.

End to end, with all three servers on one database (6 interleaved rounds, median per-round p50 / p95):

| Code | `card_search` p50 | `card_search` p95 |
|---|---|---|
| `37ad2d8e0` (before #1723) | 67.9ms | 85.8ms |
| `b1f1cf76b` (Oct 20 run) | 74.3ms | 106.8ms |
| `b1f1cf76b` with the #1805 fix | 48.0ms | 57.2ms |

The other three endpoints were unchanged within noise in all three arms. The response was byte-identical, and the request now runs 11 queries instead of 10.

- `CardQueryCountTests.test_access_filter_is_a_literal_id_list` in `boards/tests/test_card_query.py` pins the shape. It fails if the card SELECT's `WHERE` contains a `boards` or `board_memberships` subquery, or if the inlined ids aren't exactly the caller's accessible boards.
- `test_access_filter_is_a_literal_id_list_for_site_admin` pins the same shape for a `can_access_all_content` user, whose list holds every board.
- Like the #1800 regression, this one left the query count unchanged, so a query-count guard wouldn't have caught it.

**What the `card_search` scenario now measures, and what it doesn't.**

- **It measures only the single-board plan.** The scenario runs as `demo2`, who can access one board, so after the #1808 fix it timed the single-board index walk on `card_board_updated_idx`.
    - Since [#3076](https://gitlab.com/visiban/visiban/-/issues/3076) the page is picked by a lean id read, which took the sort plan in 12 of 12 measured rounds on this fixture, so the scenario no longer times that index walk (see [the `card_search` plan flip](#the-card_search-plan-flip-3076)).
    - The plan most multi-board users get (scan and sort, 13.5ms execution at 200 ids in the table above) isn't measured by this scenario. A budget derived from it can't see a regression on that path.
- **`card_search_multi_board` measures the many-board plan.** [#1810](https://gitlab.com/visiban/visiban/-/issues/1810) added it: the same request as `card_search`, run as `demo3`, who owns 199 small extra boards (`--extra-boards 199`) and is a member of the load-test board, so the card SELECT filters on a 200-id literal list. Its budget is 130ms in the baseline (125ms when re-derived 2026-11-19 from NUC job 18170442650, measured p95 89.1ms; first set to 120ms in [#1808](https://gitlab.com/visiban/visiban/-/issues/1808)). Don't hand-edit it.
- **It never exercised the trigram indexes.** Django's `icontains` renders as `UPPER(col) LIKE UPPER('%term%')`. The `card_title_trgm_idx` and `card_desc_trgm_idx` indexes from migration 0030 are on the bare columns, so PostgreSQL can't use them for that expression:
  - Before the fix the plan is a sequential scan on `cards`.
  - After the fix it's the index walk above.
  - With a selective term and `enable_seqscan=off`, the planner picks `cards_board_id_*` and filters, still without the trigram indexes. They are used only by `ILIKE`, which no card query issued at the time.

  Neither search site (`boards/views/cards.py` or `boards/views/card_query.py`) could use the indexes, yet they still cost a GIN update on every card write. Fixed in [#1809](https://gitlab.com/visiban/visiban/-/issues/1809): both sites now use the `ci_contains` lookup, which renders `ILIKE`.

  So the scenario measures the access filter, the per-card serialization of one 51-row page, and the substring filter applied row by row.

### `runner-04-NUC`: one slower run

Locally, the `37ad2d8e0` to `b1f1cf76b` change didn't move `notifications_unread`, `notifications_list` or `card_timeline`. So their Oct 20 rise (6-10% over the other NUC runners' medians, above) isn't the code.

`runner-04-NUC` is `nuc`-tagged and was correctly eligible, but this was its first scheduled `nightly-load-test` run, and there's no second sample yet. `card_search`'s 20% on that run fits both causes together: about 10% from #1723 and about 10% from the runner.

**Watch out:** Don't treat `runner-04-NUC` as interchangeable with the other two NUC runners until more runs land on it. When a budget fails on that runner, first compare its p50 with the other runners' recent runs, as above. The current baseline was derived from this run, so its light endpoint budgets carry the runner's extra 6-10%.

### The Oct 4/5 step on the light endpoints

All four light endpoints rose 2-6% (0.8-2.1ms at p50, 3.2-4.4ms on `card_search`) between the Oct 4 run on `7dee839ca` and the runs from Oct 5 on, on both NUC runners. That is the boundary where #1800 found the `board_full` step.

Per #1800, the only lock changes in that window are psycopg 3 (#1252) and the MCP SDK, and the MCP SDK isn't imported in the job. The settings changes in the window add no per-request work.

The driver doesn't reproduce it locally. On `b1f1cf76b`, with one database and 8 interleaved rounds, psycopg 3 wasn't slower than psycopg2 on any of these endpoints. On the three lightest it was 1.4-2.2ms faster at p50, and `card_search` measured 77.5ms against 77.9ms.

- That commit predates #1800's backport, so psycopg 3 was still parsing `timestamptz` in Python and was still not slower.
- psycopg2 was forced by shadowing the `psycopg` import, so Django fell back to psycopg2 2.9.11.
- A new connection per request (`CONN_MAX_AGE` unset, `DATABASE_POOL` off) is part of both arms.
- The development machine is macOS on arm64, while CI is `python:3.12-slim` on x86_64. This test doesn't cover a platform-specific driver cost, nor the unpinned transitive dependencies and floating images #1800 lists.

This step is therefore **unattributed**. It's 0.8-2.1ms per request on the three lightest endpoints and 3.2-4.4ms on `card_search`, which is 2-6% and well inside the 1.4x budget factor, so it wasn't pursued. If it grows, run the same driver A/B on a NUC runner rather than on a development machine.

## The November 2026 flow-metric regression — #2502

The 2026-11-21 scheduled run failed on `flow_wip_age` (p95 577.4 ms against a 510 ms budget). Every range metric moved with it: from 2026-11-16 to 11-20 `flow_wip_age` sat at 360-375 ms, then the first run at `cafd0ad9e` measured 530.7 ms.

The non-flow endpoints stayed within the run-to-run noise. `flow_blocked` did not:

| Scenario (p95) | Before | After | Rise |
|---|---|---|---|
| `flow_blocked` | 282.2 ms (11-20) | 316.8 ms (11-21), 361.6 ms (the retry) | +12% and +28% |
| `throughput` | 302.0 ms | 372.9 ms | about the same size |
| `cycle_time` | 306.8 ms | 377.0 ms | about the same size |

The range-loader predicate change below can't explain that rise on `flow_blocked`, because it reads through `load_live_wip` and never touches the range loader. This section has no local measurement of `flow_blocked`, so the cause of its nightly rise is not attributed. It is the same unattributed residual described at the end of this section.

### Root cause, measured

Commit `c49825214` (#2425) narrowed every range metric to the cards `flow_metrics.can_affect_range` keeps. Its movement term was a correlated `EXISTS (SELECT … FROM card_movements WHERE card_id = cards.id AND moved_at >= boundary)` inside an `OR`.

PostgreSQL can't turn a correlated `EXISTS` under an `OR` into a semi-join, so it stays a per-row filter on `cards`. With that filter in place, the planner stopped driving the history read from the board's cards. It walked the whole `card_movements_card_id` index instead, every board's movements, and probed `cards` once per row.

`EXPLAIN (ANALYZE, BUFFERS)` on the history statement, local PostgreSQL, the current nightly fixture (151,674 movements in the database, 24,919 on the load-test board):

| | Driven from | Rows read | Buffers | Time |
|---|---|---|---|---|
| Correlated `EXISTS` (`c49825214`) | `card_movements_card_id`, all boards | 151,674 | 51,811 | 56.6 ms |
| Uncorrelated `IN` (#2502) | the board's 2,395 cards | 24,919 | 10,085 | 20.1 ms |

On the load-test board the narrowing can't prune anything, because every card is live. So that board paid the instance-wide read and got nothing back for it. Migration 0117 (#2408, dropping `movement_board_moved_idx`) is ruled out: neither plan uses a `board_id` movement index.

### The fix

The movement term is now `pk IN (SELECT card_id FROM card_movements JOIN cards … WHERE cards.board_id = <board> AND cards.archived_at < boundary AND cards.created_at < boundary AND moved_at >= boundary)`.

It's uncorrelated, so it runs as a hashed SubPlan, at most once per statement and only when a row reaches it (a live card never does). It names the same cards: the term only matters for a card that's archived and was created before the boundary. `RangeNarrowingEquivalenceTests` still holds, and `test_flow_range_plan_2502.py` fails on any range-load statement that correlates `card_movements` to the card, or on a movement subquery without the board bound.

DRF client, local, warm, 20 requests per arm, p50 / p95 in ms:

| Endpoint (load-test board) | `2655a9f81` | `c49825214` predicate | #2502 |
|---|---|---|---|
| `wip-age` | 148.1 / 168.2 | 185.9 / 198.1 | 159.7 / 178.9 |
| `attention` | 137.0 / 160.0 | 162.8 / 185.7 | 140.5 / 161.0 |
| `cycle-time` | 129.5 / 137.2 | 154.3 / 173.4 | 129.6 / 148.9 |
| `cumulative-flow` | 135.5 / 150.9 | 161.2 / 182.1 | 138.1 / 161.8 |

The aged board keeps the #2425 win. Its `wip-age` was 324 ms p50 with either predicate, against 756 ms for the whole-history load. No budget changed.

The residual of about 5-8% over `2655a9f81` on the load-test board wasn't attributed. It's inside the 1.4x budget factor.

The closing check is the manual `nightly-load-test` job on the NUC: its p95 for all eight flow scenarios (`cycle-time`, `throughput`, `cumulative-flow`, `wip-age`, `dwell`, `blocked`, `attention`, `swimlanes`) must come back under their budgets. The local DRF-client table above covers only four of the eight (`wip-age`, `attention`, `cycle-time`, `cumulative-flow`); `throughput`, `dwell`, `blocked` and `swimlanes` were not measured locally.

### The dwell loader's movement term — #2506, #2567

`flow_metrics.load_recent_dwell` (the analytics heatmap and the MCP aging tool, not `summary`) had the same correlated `EXISTS` inside an `OR`. #2506 made it an uncorrelated `IN`, but bounded only by `card__board`, so its subquery still read every board's movements in the range from `card_movements_moved_at`.

#2567 narrows it to the cards the other two terms skip: this board's cards archived before the range, or live in a done column (named by id from the `columns` argument). That is the exact complement of the other terms, so the kept set is unchanged; `RecentDwellNarrowedMovementTests` in `test_flow_range_plan_2502.py` pins it against the old correlated rule with another board's cards moving inside the range.

`EXPLAIN (ANALYZE, BUFFERS)`, local PostgreSQL 17.11, the nightly fixture (`seed_demo_data --force --scale 20 --extra-boards 199 --with-notifications --aged-generations 4`, then `VACUUM ANALYZE`; 151,674 movements in the database). Buffers summed over every statement the loader issues that reads `card_movements` (the cards load, the history read, and on the load-test board the gate history read), with the heatmap's `also_matching` term, as `analytics/` sends it:

| Board, range | Kept cards | Before (#2506) | After (#2567) |
|---|---|---|---|
| Load-test (2,395 cards), 30 days | 2,395 / 2,395 | 90,043 | 13,726 |
| Load-test, 90 days | 2,395 / 2,395 | 26,011 | 8,740 |
| Aged (12,050 cards), 30 days | 2,410 / 2,410 | 64,752 | 64,752 |
| Aged, 90 days | 2,410 / 2,410 | 17,542 | 17,546 |

On the load-test board the subquery now drives from the board's 479 narrowed cards with index-only probes of `movement_card_moved_idx` (2,883 buffers) instead of reading 29,428 rows over 2 loops from `card_movements_moved_at` (28,534 buffers); the cards load goes 28,984 -> 3,545 buffers.

On the aged board the plans do not change (the 4-buffer difference at 90 days is the narrowed predicate's extra filter on the same plan): 10,150 of its cards are narrowed-in (9,640 archived, 510 live done), and at 30 days the planner still prefers the instance-wide `moved_at` range scan to that many probes. That residual is the planner's choice of driver, not a wider bound.

One variant was measured and rejected: reading `is_done` through a join to `columns` inside the subquery flipped the aged board's 90-day plan to one probe per narrowed card, 17,542 -> 131,712 buffers. Execution times were too noisy at this size (median of 3, 2-40 ms per statement) to quote as a gain.

### The board-scoped movement read — #2579

The aged board's residual was not the predicate but the driver. Bounded only by `card__board`, the subquery's one board-scoped path was a probe of `movement_card_moved_idx` per candidate card (about 10,150 on the aged board), so the planner read every board's movements in the range from `card_movements_moved_at`, a heap fetch per row.

#2579 adds `movement_board_moved_card_idx` on `(board, moved_at, card)` (migration 145, built concurrently; `card` is a key column rather than `INCLUDE` so the index is covering on SQLite too) and has the subquery name the movement's own `board` column too (`flow_metrics.movements_on_board`), so the read is an index-only range scan of this board's rows.

The term is redundant with `card__board`, so the kept set is unchanged: every writer fills `board` from the card and the admin's card move rewrites it, and the rows a pre-0080 release wrote during a rolling upgrade (board NULL) are kept by a second `UNION` arm. An `OR board IS NULL` form was measured and rejected: it can only be served by a bitmap heap scan, kept the `moved_at` scan on the aged board, and made the load-test board's 30-day read 3,545 -> 28,954 buffers.

The heatmap's `also_matching` term reads movements the same way and is narrowed to live cards in a done column, the only ones the dwell load's first term does not already keep (#2579 comment); with no done column it compiles away.

`EXPLAIN (ANALYZE, BUFFERS)`, local PostgreSQL 17.11, the same fixture (151,674 movements, `VACUUM ANALYZE`), the cards-load statement with the heatmap's `also_matching` term, as `analytics/` sends it. These are that one statement's buffers, so they are lower than the table above, which summed every statement that reads `card_movements`:

| Board, range | Kept cards | Before (#2567) | After (#2579) |
|---|---|---|---|
| Load-test, 30 days | 2,395 / 2,395 | 3,545 | 493 |
| Load-test, 90 days | 2,395 / 2,395 | 1,883 | 579 |
| Aged, 30 days | 2,410 / 2,410 | 30,706 | 2,246 |
| Aged, 90 days | 2,410 / 2,410 | 7,047 | 2,334 |

On the aged board at 30 days the movement read goes from 14,714 rows over 2 loops of `card_movements_moved_at` (28,504 buffers) to 7,449 rows of this board from `movement_board_moved_card_idx` (41 buffers), plus 3 buffers for the empty NULL arm. Without the heatmap term the aged 30-day figures are the same (30,706 -> 2,246): the narrowed term is never reached on this fixture.

**Yes, but:** these are best-case figures. They were taken right after `VACUUM ANALYZE`, and an index-only scan still visits the heap for rows on pages not yet marked all-visible, which recent movements are the likeliest to be. Production should see some heap fetches, at most about one per matched row, still well under the scan it replaces; the nightly p95 is the closing check.

`can_affect_range` (the range loader) was converted separately, after its own measurement (#2630, below). `RecentDwellBoardScopedMovementTests` in `test_flow_range_plan_2502.py` pins the answers on a board with archived history and a NULL-board row against the whole-board load.

### The range loader's movement term — #2630

`can_affect_range` (every range metric's card set, and the settled cards `load_cumulative_flow` excludes) kept the `card__board`-only movement term after #2579. On the aged board its subquery had no board-scoped movement index to drive from, so it read every board's movements since the boundary from `movement_board_moved_card_idx` with only `moved_at` in the index condition (it is not the leading column, so the read walks every board's slice) and hash-joined them to the board's 9,640 archived cards.

It now reads through `movements_on_board` too, the same redundant `board` term and NULL-board `UNION` arm, so the read is an index-only range scan of this board's slice. `RangeLoadBoardScopedMovementTests` in `test_flow_range_plan_2502.py` pins the kept set against the old rule, and cycle time, WIP age, throughput and cumulative flow against the whole-board load, on the #2579 fixture (archived generations and a NULL-board row).

`EXPLAIN (ANALYZE, BUFFERS)`, local PostgreSQL 17.11, the same fixture (151,674 movements, `VACUUM ANALYZE`), summed over every statement the loader issues that reads `card_movements` (for `load_cumulative_flow`, the range load plus the settled-cards read):

| Board, range, loader | Kept cards | Before | After (#2630) |
|---|---|---|---|
| Aged, 30 days, `load_range_flow` | 2,410 / 12,050 | 2,953 | 2,246 |
| Aged, 90 days, `load_range_flow` | 2,410 / 12,050 | 2,953 | 2,334 |
| Aged, 30 days, `load_cumulative_flow` | 2,410 / 12,050 | 5,893 | 4,479 |
| Aged, 90 days, `load_cumulative_flow` | 2,410 / 12,050 | 5,893 | 4,655 |
| Load-test, 30 or 90 days, either loader | 2,395 / 2,395 | 238 / 463 | 238 / 463 |

On the aged board at 30 days the movement read goes from 14,714 rows of every board (751 buffers) to 7,449 rows of this board (41 buffers) plus 3 for the empty NULL arm; at 90 days from 50,248 rows of every board to this board's slice.

The before figure does not grow with the range because the instance-wide read is the whole index either way; it would grow with the instance's history, which is the shape #2579 removed elsewhere. The load-test board does not change: every card is live, so no row reaches the hashed subquery. Best-case figures after `VACUUM ANALYZE`, for the reason given under #2579.

## Cumulative flow's whole-history read — #2444

After [#2425](https://gitlab.com/visiban/visiban/-/issues/2425), `metrics/cumulative-flow` still streamed every skipped card's whole movement history to find the band it rests in. The `?date=` drill-down still loaded the board's whole history through `load_board_flow`.

Both now go through `flow_metrics._deciding_rows`, which reads per card only the rows `_replay_placements` can depend on:

- the first row;
- the last transition;
- the last archive-type row;
- for a drill-down day only, the last archive-type row after that day. That row decides whether an admin-set `archived_at` counts.

The rows are chosen in one uncorrelated statement with two `ROW_NUMBER()` windows, and the replay is unchanged, so every response is byte-identical. `load_cumulative_day` serves the drill-down.

### Measured (local, not the NUC)

Setup:

- The numbers are in-process service calls (load plus payload, the drill-down's card directory included) on local PostgreSQL. No HTTP request was timed.
- The fixture is `seed_demo_data --force --scale 20 --aged-generations 12` followed by `VACUUM ANALYZE`. The aged board has 31,330 cards and 329,563 movements. The load-test board has 2,395 cards and 24,919 movements, and it stands in for the "80 days" row.
- The drill-down day is 540 days back.
- Each figure is the median of 7 runs, in ms.
- "py-peak" is the `tracemalloc` peak, not RSS: `/proc` is not available on macOS.

| Request | Board | main | #2444 | py-peak main → #2444 |
|---|---|---|---|---|
| `cumulative-flow` (90 days) | aged | 1,083 | 772 | 31.6 → 31.4 MiB |
| `cumulative-flow` (90 days) | load-test | 130 | 128 | 11.7 → 11.7 MiB |
| `cumulative-flow?date=` | aged | 1,488 | 653 | 150.0 → 43.3 MiB |
| `cumulative-flow?date=` | load-test | 120 | 45 | 11.7 → 3.3 MiB |
| `wip-age`, for reference | aged / load-test | — | 295 / 137 (2.15x) | — |

`EXPLAIN (ANALYZE, BUFFERS)` on the deciding-rows statement:

| | Rows read by the windows | Rows returned | Time |
|---|---|---|---|
| Range (skipped cards) | 278,861 | 46,750 | 398 ms |
| Drill-down (all cards) | 329,563 | 44,212 | 500 ms |

Both windows are fed by an incremental sort presorted on `card_id` from `card_movements_card_id`. That sort is an in-memory quicksort with a 31 kB peak per group and no spill.

An index on `(card, moved_at, id)` would not remove it, because the second window partitions on the computed `kind`. No index was added.

**The #2425 1.5x acceptance is not met, for latency or for memory.**

| Request | Latency, aged / load-test | `tracemalloc` peak, aged / load-test |
|---|---|---|
| `cumulative-flow` | 6.0x (772 / 128 ms) | 2.7x (31.4 / 11.7 MiB) |
| `cumulative-flow?date=` | 14.5x (653 / 45 ms) | 13.1x (43.3 / 3.3 MiB) |

Caveat: the load-test board has no history 540 days back, so its drill-down day is empty and the drill-down ratio (14.5x here, 11.4x for the probes) is not a like-for-like comparison. The range ratio (about 6x) is the meaningful one. The "not met" verdict stands either way.

The remaining cost is server-side: the windows still read every row of the selected cards (about 400-500 ms), although only three or four per card reach Python. Both requests also place every card older than the range, so the rows that reach Python grow with the archived card count.

Per-card `LIMIT 1` probes through a new `(card, moved_at, id)` index were also tried. In a same-run A/B of the deciding read alone (same rows), the window statement took 575 ms for the range and 708 ms for the drill-down, and the probes 610 ms and 861 ms, so the probes were slightly slower and were not kept.

The 6.4x and 11.4x ratios above come from a different run than the 6.0x and 14.5x, on a machine about 40% slower in the second, so the two sets are not comparable with each other. Only a stored placement per settled card (or per day) could reach 1.5x.

**Date drill-down day.** The scheduled nightly reads the aged board's oldest movement (the last row of `movements/`, two small untimed page reads before the first aged scenario) and asks for the day halfway between it and today. If the oldest movement cannot be read, the run fails there, before any aged scenario is timed.

The `?date=` drill-down is then read once, untimed, right after `aged_flow_cumulative_flow` is measured and just before `aged_flow_cumulative_flow_day` is, so no extra heap lands ahead of the other aged scenarios (their peak-RSS budgets are absolute).

When it lists no cards the run fails at that point: the board, linked, computed-values and children-view scenarios and the aged scenarios up to and including `aged_flow_cumulative_flow` have been measured, but no results artifact is written, so an empty response is never timed as a fast one.

The earlier budget (850 ms, 390 MB, from NUC job 18346366386) was measured on a day 540 days back that very likely listed no cards on the 4-generation fixture, so it was removed. The scenario is gated at 1005 ms p95 and 415 MB peak RSS, set from the 2026-12-07 NUC run on this day.

Follow-up: #2559 (stored per-card resting placements).

## The December 2026 `card_search` tail — #3007

**Verdict: the slow requests are full (generation 2) garbage collections, and about half of each one was spent walking the last `board_full` response, which the process kept alive. That retention is fixed. The rest of the pause is walking the objects Django creates at startup; `gc.freeze()` would remove most of it, and is measured below but not shipped.** **Superseded (#3008):** the fix made full collections more frequent and the gate kept failing, so `gc.freeze()` now ships; see [the next section](#the-december-2026-card_search-tail-after-the-fix-3008).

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

That is the likely driver, but it isn't measured here: the step needs an A/B of the two commits on one database, ideally on a NUC. That bisect is tracked in [#3064](https://gitlab.com/visiban/visiban/-/issues/3064). **Superseded (#3064):** measured; about half of it was the entry-override visit bound (#2656) and is fixed, see [the December 2026 `card_search` p50 drift](#the-december-2026-card_search-p50-drift-3064).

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
- **Turning it off.** `GC_FREEZE_AFTER_STARTUP=false` ([Configuration](../administration/configuration.md#environment-variables)).

### Budgets

Unchanged. The tail was not inherent: it was a collector pause, and it is now about 8ms locally instead of about 31ms. The derivation rule permits a re-derivation only once a tail is shown to be inherent, so none was made.

The `card_search` p50 drift (about 67ms at the 2026-11-25 derivation, 77-92ms since) is still unmeasured and still the smaller part of the headroom problem; see [The p50 drift](#the-p50-drift). **Superseded (#3064):** see [the December 2026 `card_search` p50 drift](#the-december-2026-card_search-p50-drift-3064).

**What the next NUC run should show.** `card_search` p95 within a few ms of its pre-#3007 fast cluster (about 85-95ms on a p50 near 79ms).

**Superseded (#3064):** the p50 was already 94-97ms on 12-13, so that prediction does not describe the current state; see [#3076](https://gitlab.com/visiban/visiban/-/issues/3076). The rest of the prediction:

- `card_search_multi_board` p95 near 110-115ms
- the p99 of `cards_archived`, `board_movements`, `board_movements_dated`, `card_timeline_counts` and `notifications_list` back near their p95
- `board_full` p50, which should fall by roughly 50ms

If `card_search` p95 then sits in the high 90s with no collection tail, the remaining gap is the p50 drift, not the collector.

## The December 2026 `card_search` p50 drift — #3064

**Verdict: the entry-override visit bound from [#2656](https://gitlab.com/visiban/visiban/-/issues/2656) re-inlined a subquery three times per card read, and that is fixed. It recovers about 6ms of a roughly 12ms serializer drift; the other 6ms looks inherent to the fields the query gained. A further step of about 15ms on the NUC on 2026-12-13 is unexplained and is tracked in [#3076](https://gitlab.com/visiban/visiban/-/issues/3076). This change is not shown to turn the nightly gate green. No budget changed.** **Superseded (#3076):** that step is a plan flip, not a code change; see [the `card_search` plan flip](#the-card_search-plan-flip-3076).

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

It is tracked in [#3076](https://gitlab.com/visiban/visiban/-/issues/3076). No prediction is made for the next NUC p50. **Superseded (#3076):** the 12-13 figure is not a code step; the card read has two plans and each run gets one from its ANALYZE sample, see [the `card_search` plan flip](#the-card_search-plan-flip-3076).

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

For terms that match nothing (`zq`, `Q3 roadmap`), both the old read and the lean read scan board 1 through `cards_board_id_e67672f3` on this fixture, 5.4-6.8ms. The trigram plan from [Card search plans](#card-search-plans-2063) is not chosen on this fixture before or after, so nothing is lost there.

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
    - Gate verification is the next scheduled run on a build with this change; record its p50 and p95 for both scenarios here. If it is still red, re-derive per [the rule](#budget-derivation-the-rule) from that run only, citing it.
    - **Update (2026-12-21):** that run is recorded [below](#the-first-nuc-run-with-the-lean-read-2026-12-21). It was red on a loaded host, and the rule's own conditions rule it out as a source for a budget, so none was re-derived.
    - **Update (2026-12-23):** the passing runs are recorded under [the closing runs](#the-closing-runs-2026-12-22-and-2026-12-23).
- **Scripts not committed.** The bench scripts are not in the repo. The A/B ran two Django processes per cycle, one per build, each doing `ANALYZE cards`, an `EXPLAIN` of the one-statement read to classify the sample, and the timed requests.

### The first NUC run with the lean read (2026-12-21)

**Verdict: still red, by 2.6ms on the re-measure, on a slower host than the two runs before it:** the 20 other scenarios measured at load1 below 6 ran a median 1.17x slower (range 1.03-1.44x), and the other 34 ran 1.09-2.84x.

Relative to that host, by a scaling estimate from one run, `card_search` got cheaper and `card_search_multi_board` got about 10ms faster outright. The run can't be used for a budget, and no budget changed.

Locally the remaining time is spread over the two reads, the prefetches and the serializer, with no repeated cost like [#3064](#the-december-2026-card_search-p50-drift-3064)'s found. The cost is not shown inherent and two directions to reduce it were not tried; nothing was changed in the code. [#3076](https://gitlab.com/visiban/visiban/-/issues/3076) stayed open for a later run ([the closing runs](#the-closing-runs-2026-12-22-and-2026-12-23)).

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
- **No budget from this run.** [Re-deriving the baseline](#re-deriving-the-baseline-do-this-at-every-release-and-whenever-the-fixture-size-changes) step 3 takes figures only from a run whose `remeasure.recovered` list is empty, and this one has 16 entries. The derivation rule also needs the remaining cost shown to be inherent, and nothing below shows that.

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

Nothing here is a repeated cost like the [#3064](#the-december-2026-card_search-p50-drift-3064) subquery, and nothing was removed or A/B'd away, so this neither shows the cost inherent nor finds a fix. Two directions were not tried:

- letting the lean read stop early (the planner doesn't choose the index walk on this sample)
- avoiding the per-request rebuild of the full read's statement, which `_card_queryset()` shares with other card reads

**What decides it next:** a scheduled run on a quiet host (load1 near 1 and `card_timeline` near 41ms) on this build.

- If `card_search` p95 passes there, #3076 closes on that run.
- If it is still red on a quiet host with an empty `remeasure.recovered` list, try or rule out the two directions above first. The budget is re-derived from that run per [the rule](#budget-derivation-the-rule) only if the remaining cost is then shown to be inherent.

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
