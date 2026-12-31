# A nightly job fails the pipeline when an endpoint gets slower
<a id="nightly-load-test"></a>

`nightly-load-test` is a nightly, schedule-only CI job (`.gitlab-ci.yml`). It measures real wall-clock p50/p95/p99 latency against a large seeded fixture and fails the pipeline if any covered endpoint exceeds its committed budget (a p95 breach is re-measured on a quiet host first, see [Re-measure on breach](#re-measure-on-breach-2726)).

A query-count guard isn't a latency guard. `perf-check` (static N+1 review) and `perf-bench` (query counts on demand) both measure query *count*.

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
| Filtered, grouped and ranged | `metrics/overview/`, `metrics/cumulative-flow/?date=` and `movements/` with parameters (`flow_overview_*`, `flow_cumulative_flow_day`, `board_movements_exclude_type`, `board_movements_swimlane`) | See [Filtered, grouped and ranged reads](nightly-load-test-query-plans.md#filtered-grouped-and-ranged-reads--2785); budgets pending ([#2785](https://gitlab.com/visiban/visiban/-/issues/2785)) |
| Home's live counts | `GET /api/v1/boards/attention-counts/?ids=` as `demo3` (`home_attention_counts`) | Home's stale and blocked counts ([#3186](https://gitlab.com/visiban/visiban/-/issues/3186)) for every board `demo3` can see |
| Home's My cards | `GET /api/v1/cards/mine/` as `demo3` (`my_cards`) | Home's "My cards" list ([#3138](https://gitlab.com/visiban/visiban/-/issues/3138), scenario added in [#3192](https://gitlab.com/visiban/visiban/-/issues/3192), 2026-12-19) |
| Home's My checks | `GET /api/v1/cards/dimension-plans/mine/` as `loadtest_checks` (`my_checks`) | Home's "My checks" list ([#3497](https://gitlab.com/visiban/visiban/-/issues/3497), scenario added in [#3503](https://gitlab.com/visiban/visiban/-/issues/3503)) |
| Group move preview | `GET /api/v1/groups/{id}/move-preview/?parent=` (`move_preview`) | 4 boards of 2,500 cards under a group and its subgroup, half assigned to members who lose access under the move ([#3148](https://gitlab.com/visiban/visiban/-/issues/3148)). |
| WebSocket access re-check | `PATCH` a card until the last of 100 sockets on its board has the `card.updated` frame (`ws_access_recheck`) | 100 sockets of one plain member on the load-test board, the owner writing once per 0.5 s ([#2008](https://gitlab.com/visiban/visiban/-/issues/2008)) |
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
    - The budget is in `backend/nightly-load-test-baseline.json` (derived in [#1767](https://gitlab.com/visiban/visiban/-/issues/1767)).

**Card search notes**

- **Card search index:** the substring filter uses the `ci_contains` lookup (`boards/lookups.py`), which renders `col ILIKE ...` on PostgreSQL so the `pg_trgm` GIN indexes from migration `0030_card_trigram_search_indexes` can serve it ([#1809](https://gitlab.com/visiban/visiban/-/issues/1809)). Before that fix `icontains` rendered `UPPER(col) LIKE`, which they could not.
- **Card search plan:** on PostgreSQL 17 with 60k cards over 20 boards, the real query (`board_id IN (...)`, `ORDER BY updated_at DESC, id DESC`, `LIMIT 51`) plans a BitmapOr over both trigram indexes for a selective term (one run, laptop).
- **Card search budget:** re-derived from a NUC run, with the broad and short terms re-measured, in [#2063](https://gitlab.com/visiban/visiban/-/issues/2063); see [Card search plans](nightly-load-test-query-plans.md#card-search-plans--2063). The board search box and `GET /api/v1/cards/?search=` have no minimum term length (owner ruling 2026-12-27).
- **Card search coverage:** the `card_search` scenario runs as a one-board user, so it measures only the single-board plan. `card_search_multi_board` runs the same request as `demo3`, who can access 200 boards ([#1810](https://gitlab.com/visiban/visiban/-/issues/1810); see [#1805](nightly-load-test-history.md#the-october-2026-card_search-and-notifications_unread-drift--1805)).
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
- **Board movements history budgets:** derived from NUC job 18346366386 ([#2237](https://gitlab.com/visiban/visiban/-/issues/2237)). Plans are in [Movements history plans](nightly-load-test-query-plans.md#movements-history-plans--2237).

**Analytics notes**

- **Summary and Analytics:** a query-count guard cannot see the replay cost. Gated since [#2110](https://gitlab.com/visiban/visiban/-/issues/2110) assigned their budgets from NUC job 18170442650.
- **Flow metrics range:** since [#2425](https://gitlab.com/visiban/visiban/-/issues/2425) only the cards that can change the requested range are replayed (every live card, plus any card archived, created or moved since the range opened). Cost therefore follows the board's live and recent work, not its age.
- **Flow metrics `cumulative-flow`:** it still places every older card, because finished work stays in the done band for ever.
    - Since [#2444](https://gitlab.com/visiban/visiban/-/issues/2444) it reads only the at most three rows per card that decide where the card rests (the first row, the last transition, the last archive-type row), chosen in SQL, not the card's whole history.
    - It still places every older card, so its cost grows with the number of archived cards: it is not bounded by the board's age. See [the #2444 section](nightly-load-test-history.md#cumulative-flows-whole-history-read--2444).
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
- **Home's live counts budgets:** 195 ms p95 ([#3187](https://gitlab.com/visiban/visiban/-/issues/3187); 138.4 ms measured) and 285 MB peak RSS.
- **Home's My cards fixture:** `--assign-extra-board-cards` gives `demo3` every open card on their 199 extra boards (about 1,600, half with a due date). The script refuses to time it when `count` is under 1,000 (a seed without the flag).
- **Home's My cards cost:** the filter is served by `card_board_open_assignee_idx`, but the order (`due_date`, the column-entry subquery, `id`, `LIMIT 50`) cannot use an index. The column-entry subquery therefore runs for every assigned open card before the 50 are taken: cost follows the assigned open cards, not the page size.
- **Home's My cards budget:** 85 ms p95 ([#3267](https://gitlab.com/visiban/visiban/-/issues/3267); 58.2 ms measured); not memory-gated (50 rows). The measured plan is in [the `my_cards` EXPLAIN note](#the-my_cards-explain-3192).
- **Home's My checks fixture:** `--owned-checks-boards` seeds 4 boards of 500 cards with 6 checks each, all owned by `loadtest_checks`: **12,000 owned checks**. Of those, 2,400 are on cards in the done column, 1,200 on archived cards in an open column, and **8,400 on live cards outside a done column**, of which **4,840 are open** (the rest are done, not applicable or lane-excepted). The script refuses to time it when `count` is under 3,000.
- **Home's My checks cost:** the 8,400 candidate rows are all read, each with a value subquery and a lane-exception subquery, sorted, and judged open or not in Python before 50 are listed. Cost follows the checks owned, not the page size.
- **Home's My checks throttle:** the endpoint shares the `card_query` scope with `cards/` and `cards/mine/`, which is per user (9999/hour under the job's `DEBUG=True`). `loadtest_checks` sends nothing else, so it cannot use up `demo3`'s allowance for `my_cards`.
- **Home's My checks budget:** 100 ms p95 ([#3503](https://gitlab.com/visiban/visiban/-/issues/3503); 68.5 ms measured); not memory-gated: the read holds all 8,400 candidates in a Python list, but as narrow tuples of four values, not as model rows.
- **Children view fixture:** 500 parents over 5 lanes with 100 children each (the per-parent cap), 50,000 links, on "Visiban Load Test Children View Board" and its child board ([#2538](https://gitlab.com/visiban/visiban/-/issues/2538)).
- **Children view cost:** the endpoint recomputes every live link on the board per page with correlated subqueries. A request is O(parents x children) and scrolling the board is that cost times the page count; the query-count tests cannot see it.
- **Children view gating:** p95 and peak RSS are measured with the aged iteration count. Gated on p95 and peak RSS since job 18346366386 (p95 325ms, 258MB; [#2538](https://gitlab.com/visiban/visiban/-/issues/2538)); the owner ruled on 2026-12-26 to **keep the per-page recompute, with no caching** (264.2 ms p95 in job 19320913525, against 460 ms).

**Other scenario notes**

- **Scale-100 summary probe:** it is not a scheduled scenario and not gated. It is run only by `--exit-run` ([#2430](https://gitlab.com/visiban/visiban/-/issues/2430), from [#2432](https://gitlab.com/visiban/visiban/-/issues/2432)); see [the probe](nightly-load-test-exit-run.md#the-scale-100-summary-probe--2430).
- **Linked child board:** `Card.parent`'s parent-board role batch runs. `linked_board_full` is also the [child board preview's budget](#the-child-board-previews-reads-2739).
- **Linked child board query counts:** query count and p95 are correlated, not equivalent. The query counts are in `perf-bench` (`FULL_LINKED_BUDGET`, `CARD_LIST_LINKED_BUDGET`), and the latency is here.
- **Computed-values results:** the board carries the maximum 8 definitions ([#2858](https://gitlab.com/visiban/visiban/-/issues/2858)). Budget 175 ms p95 ([#2870](https://gitlab.com/visiban/visiban/-/issues/2870)).
- **Public share link fixture:** every card on the board sits in an open column and has movement history ([#3054](https://gitlab.com/visiban/visiban/-/issues/3054)), so the per-card column-entry clock the share payload computes since [#2917](https://gitlab.com/visiban/visiban/-/issues/2917) is on the path.
- **Public share link cache:** the view caches its body for 15 s, so the job sets `SHARE_BOARD_CACHE_TTL_SECONDS=0` for the whole nightly job (only `share_cache._ttl()` and `ShareBoardView` read it) and every timed request builds it. The nightly measures the uncached per-card cost and no longer the cached-hit path.
- **Public share link request count:** the scenario sends 46 requests (1 fixture read, 5 warmup, 40 timed) from one IP, under `ShareLinkThrottle`'s 120/hour per-IP limit (`ShareLinkTokenThrottle` allows 240/hour per token, and the throttle has no `DEBUG` bypass).
- **Public share link throttle guard:** the script refuses to run when `1 + 2 * (warmup + iterations)` reaches 120, so a `LOAD_TEST_ITERATIONS` override past 54 fails with a message naming the throttle instead of a bare 429. The second term is the #2726 re-measure, which sends the same requests again after a first-pass breach (91 in all by default). Further attempts after a breach on a busy host are made only while they also fit, so at the default counts this scenario gets one re-measure.
- **Public share link token:** it is revoked after the second pass, because the #2726 re-measure re-runs the same sampler against it.
- **Public share link budget:** 180 ms, set from the 2026-12-19 scheduled run (job 19141221967, p95 127.5 ms).
- **Dimension matrix:** page 1 is linear in cards x dimensions; the cursor page is served from page 1's snapshot. See [Dimension matrix](#dimension-matrix-2745).
- **WebSocket re-check cost:** each socket re-checks its user's access at most once per window (about 7 s with jitter), on the one thread per process that runs Channels' database work, so frames queue behind the re-checks of every other socket. Query-count tests cannot see this.
- **WebSocket re-check sample:** wall time from sending the `PATCH` until the last socket has the frame. 45 writes 0.5 s apart span several windows.
- **WebSocket client:** the script speaks the protocol with the standard library (no client package is a backend dependency), plain `ws` only, with tickets from `POST /api/v1/auth/ws-ticket/`.
- **WebSocket re-check budget:** 480 ms p95 ([#2008](https://gitlab.com/visiban/visiban/-/issues/2008)), from one scheduled run on 2026-12-27 (job 19334458775, `gitlab-runner-nuc-2-visiban`, p95 342.5 ms); not memory-gated. An earlier laptop run (2026-12-26, in-memory channel layer, load1 about 12, not a NUC figure) read 293 ms p95 with 100 sockets and 120 ms with one.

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
- `board_movements_exclude_type` ([#2785](nightly-load-test-query-plans.md#filtered-grouped-and-ranged-reads--2785)) times that exact query string, on the load-test board; its budget is committed at 100 ms p95.

## Group and flow reads — #3620

These 1.3 reads are timed after the other HTTP reads, on fixtures the job already seeds. The script checks that each analytics-user read returns rows before it times it.

| Scenario | Read | Viewer and fixture |
|---|---|---|
| `board_list_multi_board` | `GET /api/v1/boards/` | `demo3`, who can open 200 boards |
| `flow_forecast` | `GET .../metrics/forecast/?cards=20` | `demo2`, the load-test board. Peak memory too ([#3549](https://gitlab.com/visiban/visiban/-/issues/3549)) |
| `group_list`, `group_detail`, `group_subgroups`, `group_members`, `group_boards` | the `/api/v1/groups/` reads | the `--move-preview-group` groups |
| `board_flows` | `GET /api/v1/boards/flows/` | every board `loadtest_analytics` can open |
| `parent_metrics` | `GET .../metrics/parents/` | the children-view child board (500 parents) |
| `board_events`, `board_relations`, `needs_reassignment_board` | `events/`, `relations/`, `needs-reassignment/` | "Visiban Load Test Reads Board", seeded with `--linked-boards`: 1,000 cards, 600 relations, 5,000 feed rows, 400 cards to reassign |
| `needs_reassignment_list` | `GET /api/v1/needs-reassignment/` | every board `loadtest_analytics` administers |

All but `flow_forecast` have a committed p95 budget, from one run: job 19405722933 (2026-12-30 scheduled run, pipeline 3262913996, `main` at `fbdf3f290`, `gitlab-runner-nuc-2-visiban`, load1 about 1, nothing re-measured). None is memory-gated. `flow_forecast` is still pending on [#3549](https://gitlab.com/visiban/visiban/-/issues/3549), so it is measured and not gated (see [Pending budgets](#pending-budgets)).

| Scenario | Measured p95 (ms) | Budget (ms) |
|---|---|---|
| `board_list_multi_board` | 59.8 | 85 |
| `group_list` | 50.2 | 75 |
| `group_detail` | 47.1 | 70 |
| `group_subgroups` | 73.0 | 105 |
| `group_members` | 49.9 | 70 |
| `group_boards` | 62.3 | 90 |
| `board_flows` | 69.3 | 100 |
| `parent_metrics` | 163.4 | 230 |
| `board_events` | 59.5 | 85 |
| `board_relations` | 33.3 | 50 |
| `needs_reassignment_board` | 45.5 | 65 |
| `needs_reassignment_list` | 61.6 | 90 |

## Running it

```bash
python3 scripts/nightly_load_test.py \
    --base-url http://localhost:8000 \
    --token-file /tmp/visiban_load_test_token \
    --owner-token-file /tmp/visiban_load_test_owner_token \
    --multi-board-token-file /tmp/visiban_load_test_multi_board_token \
    --checks-token-file /tmp/visiban_load_test_checks_token \
    --analytics-token-file /tmp/visiban_load_test_analytics_token \
    --server-pid-file /tmp/visiban_load_test_server.pid \
    --board-name "Visiban Load Test Board" \
    --budget-file backend/nightly-load-test-baseline.json \
    --iterations 40 --warmup 5 \
    --output nightly-load-test-results.json
```

The other flags shown are the script's defaults. The CI job provisions five tokens:

| Flag | User | Used for |
|---|---|---|
| `--token-file` | `demo2` (a plain member) | every scenario except `board_list`, `card_search_multi_board`, `home_attention_counts`, `my_cards`, `my_checks`, `board_list_multi_board` and the 35 `--analytics-token-file` scenarios (`linked_*`, `children_view`, `aged_*`, `aged_analytics_overview`, `computed_values_results`, `computed_values_summary_results`, `share_link_board`, `move_preview`, `dimension_matrix*` and the [group and flow reads](#group-and-flow-reads--3620)) |
| `--owner-token-file` | `demo1` (the board owner) | `board_list`, and the card `PATCH` of `ws_access_recheck` |
| `--multi-board-token-file` | `demo3` (can access 200 boards) | `card_search_multi_board`, `home_attention_counts` (#3186), `my_cards` (#3192) and `board_list_multi_board` (#3620) |
| `--checks-token-file` | `loadtest_checks` (sole member of the owned-checks boards) | `my_checks` (#3503) |
| `--analytics-token-file` | `loadtest_analytics` (sole member of the aged, linked, parent, children-view, computed-values and move-preview boards) | the `aged_*`, `linked_*`, `children_view`, `aged_analytics_overview`, `computed_values_results`, `computed_values_summary_results`, `share_link_board`, `move_preview`, `dimension_matrix*` and group and flow read scenarios ([#2430](https://gitlab.com/visiban/visiban/-/issues/2430), [#2424](https://gitlab.com/visiban/visiban/-/issues/2424), [#2858](https://gitlab.com/visiban/visiban/-/issues/2858)) |

`--analytics-token-file` is optional: without it the aged and linked scenarios are skipped, with a `NOTE` line, so a local run against a plain fixture still works.

- **Skipping can fail the run.** Once any of those 35 scenarios has a committed budget (p95 or peak memory) in the baseline, skipping them fails the run instead: a gate that measured nothing must not pass.
- **Pending budgets only.** A scenario with only a pending budget keeps it a `NOTE`. One committed budget in the set is enough to fail the run.
- **Fixture checks.** CI always passes the flag, and the script fails before timing anything if:
    - the aged board has fewer than `--min-aged-archived` archived cards (default 1,000)
    - the linked board has fewer than `--min-linked-cards` cards (default 500) or any without a parent
    - the children-view board's first page has no parent rows

`--owner-token-file`, `--multi-board-token-file` and `--checks-token-file` have no default, and the script refuses to run without them. `board_list`'s budget was derived as the owner, whose access query spans all 20 memberships, so measuring it as `demo2` would compare a cheaper path against that budget and hide a regression. Measured as `demo2`, `card_search_multi_board` would time the one-board plan again and report a number that says nothing about the many-board plan.

**How it measures.**

- Per endpoint: 5 warmup requests (discarded), then 40 timed requests.
- Percentiles use nearest-rank (no interpolation), so every reported number was an actually-observed latency.
- The job fails (`sys.exit(1)`) if an endpoint's measured p95 exceeds its budget on the first pass and on every re-measure attempt, or if any peak-RSS budget is exceeded (see [Re-measure on breach](#re-measure-on-breach-2726) below).
- Every scenario records the host's load during its measurement (`host_load`, below) and prints it on its output line.
- It always writes the full per-endpoint results as a CI artifact (`nightly-load-test-results.json`, kept 90 days), pass or fail.
- The Django `runserver` output isn't written to the job log (a noisy run could hit GitLab's 16 MB log cap). It goes to the `nightly-load-test-server.log` artifact, which shares the results file's 90-day expiry and is restricted to developers. On failure the job log prints the last 200 lines of it.

**Self-test.** Like every bespoke gate script here, it ships `python scripts/nightly_load_test.py --self-test`.

- It proves the percentile calculation and budget-comparison logic still fire on a known-bad and known-good input, and CI runs it immediately before the real invocation (see [CI gate self-tests](ci-gates.md)).
- It fails if any scenario the script measures has no `budget_p95_ms` in the committed baseline, so a new scenario can't silently stay measure-only, unless the entry carries an explicit pending budget (below).
- The `nightly-load-test-selftest` member of `lint-selftests-python` runs it on merge requests that touch the script or the baseline.

### Re-measure on breach — #2726

The job's NUC runners run other jobs at the same time: all three carry the `nuc` tag, accept untagged jobs and run jobs concurrently, and the load-test schedule runs every ordinary `main` job in the same pipeline ([Scheduled pipelines](ci-gates-schedules.md#scheduled-pipelines)). The job waits for the pipeline's `backend-test-pg-matrix-nightly` legs ([The schedule](#the-schedule)), but its other jobs and other pipelines can still share the host. A busy stretch on the host can push a run of consecutive scenarios over budget with no code change, so a single breach is not enough to fail the job.

- **Host load per scenario.** Each result carries `host_load`:
    - `loadavg_1m_before` and `loadavg_1m_after`: the 1-minute load average from `/proc/loadavg` either side of the scenario's warmup and timed requests.
    - `cpu_busy_fraction`: the share of all CPUs busy over the window, 0 to 1, from the aggregate `cpu` line of `/proc/stat`; idle and iowait count as not busy.

    `/proc/loadavg` and `/proc/stat` are not namespaced, so inside the CI docker container these are **host-wide** figures that include every other job on the runner, which is what they are for. The fraction includes the load test's own server and client.

    Where there is no `/proc` (a macOS dev run) every field is `null`, nothing fails on that account, and a breach gets one re-measure with no wait.
- **Re-measure, p95 only.** After the whole first pass, each scenario whose p95 exceeded its budget is measured again with the same requests, iteration count and warmup. A pass is a pass at any load. It fails the job only if no attempt is within budget; the failure line names the first and the last p95.
- **Wait for a quiet host first.** Before each attempt the script sends nothing and samples the CPU busy fraction over 15-second windows until one is under 15% (`QUIET_CPU_BUSY_FRACTION`). It does not use `load1`, a 1-minute average that lags.
- **A breach on a busy host is tried again.** If an attempt breaches and the host's busy fraction during it was above 20% (`CONTENDED_CPU_BUSY_FRACTION`; the load test's own share is 6-7% on a quiet night), it is not conclusive: the script waits and re-measures, up to 3 attempts (`MAX_REMEASURE_ATTEMPTS`). A breach on a quiet host is final at once. An attempt that errors is final too.
- **It fails closed.** All the waiting in a run comes out of one 45-minute budget (`HOST_QUIET_WAIT_BUDGET_SECONDS`), so the waiting is bounded. Nothing enforces that the whole job fits its 3-hour timeout: a normal run takes about 27 minutes, and if every scenario breaches and takes all 3 attempts (each costing about a first pass) the worst case is about 27 + 3x27 + 45 = ~153 minutes. That is under the 180-minute timeout only if contended attempts take about as long as the first pass, and a job killed by the timeout uploads no artifact. When the attempts or the budget run out, the scenario fails and the line says `host never went quiet`. Once the budget is spent, each remaining breach is still measured once.
- **Each wait has a floor.** Every wait costs at least one 15-second idle window out of the shared budget, even on a quiet host: about 9 minutes of the 45 on a night with 35 breaches. A scenario whose own load exceeds 20% CPU is reported `host never went quiet` after 3 attempts rather than as a plain breach; it is still a failure.
- **Why.** The single immediate re-measure often ran while the host was still busy: job 19349452356 (2026-12-28) failed three scenarios that way, at 32-98% CPU during the attempts and first passes, and all three were well within budget on the two quiet nights before.
- **A recovered breach stays visible.** A scenario that breached and then passed prints, at the end of the run, a `WARNING — breached on first pass, within budget on re-measure (host contention suspected):` block with both p95s and both host-load readings. In the artifact:
    - Its top-level figures (`p95_ms`, `within_budget: false`, `host_load`) stay the first pass.
    - The last attempt is under `remeasure` (its own figures and `host_load`), with `remeasured: true` and `remeasure_outcome` (`recovered`, `breached`, or `error` when the re-measure itself failed, which counts as a second breach).
    - `remeasure_attempts` lists every attempt with its `host_load`, `waited_seconds` and `contended`; `remeasure_wait_seconds` is the scenario's total wait; `remeasure_host_never_quiet: true` marks a failure that ran out of attempts or wait budget.
    - The artifact's top-level `remeasure` object lists `remeasured`, `recovered` and `breached_both`, with `wait_seconds`, `wait_budget_seconds` and `complete: true`.
    - When anything breached, the artifact is first written after the first pass with `complete: false`, so a second pass that dies still leaves the first-pass figures.

    A recovered scenario with high first-pass host load is contention; one that recovers on a quiet host, or recovers night after night, is worth a look anyway.
- **Peak RSS is never re-measured.** Memory is what the code allocates, not how fast a contended CPU runs it, so a second pass could only hide a real regression. A peak-RSS violation fails the job as before.
- **Pending budgets are unchanged**: never gated, so never re-measured.
- **Budgets never change to fit.** The re-measure absorbs contention; it does not loosen any budget, and a scenario that still breaches is a failure to triage, not a budget to raise. If it says the host never went quiet, check what else was running on the runner. A budget changes only by the [derivation rule](#budget-derivation-the-rule), from a run on a healthy NUC.

The self-test covers the rule against injected re-measure results: a breach then a pass is recovered, a breach that no attempt clears fails, nothing breached re-measures nothing, a memory violation is never re-measured and still fails, and the host-load reader against a fake `/proc` and with none. With a fake clock and host it also covers the wait and retries: recovery after a busy breach, failing closed at the attempt limit and at a spent wait budget, a quiet breach with no retry, the share-link attempt cap and the no-`/proc` case. A mutation that fails on the first-pass breach alone, one that re-measures peak RSS, and mutants of the wait and retry rule each turn the self-test red. The `--exit-run` mode does not re-measure.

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
- The nine [#2785 scenarios](nightly-load-test-query-plans.md#filtered-grouped-and-ranged-reads--2785) are committed ([#2993](https://gitlab.com/visiban/visiban/-/issues/2993)), and `share_link_board` was refreshed ([#3237](https://gitlab.com/visiban/visiban/-/issues/3237)), from job 19141221967: the 2026-12-19 scheduled run (pipeline 3221491476, `main` at `ef255ceb`, Runner-03-NUC).
    - Its `remeasure.recovered` list is empty and load1 was about 1 at these scenarios.
    - The run failed on `card_search` alone ([#3076](https://gitlab.com/visiban/visiban/-/issues/3076)), which is not re-derived.
    - The seven `flow_*` scenarios also got their peak-RSS budgets from it (300 MB from 213.2 MB).
- `home_attention_counts` ([#3186](https://gitlab.com/visiban/visiban/-/issues/3186)) has a 285 MB peak-RSS budget from the same run (200.1 MB).
    - Its p95 budget, 195 ms ([#3187](https://gitlab.com/visiban/visiban/-/issues/3187)), is from job 19320913525 (2026-12-26 scheduled run, pipeline 3248920986, `main`, Runner-03-NUC, load1 about 1): 138.4 ms. See [the `home_attention_counts` plan](#the-home_attention_counts-plan-3187).
- `computed_values_results` ([#2858](https://gitlab.com/visiban/visiban/-/issues/2858)) is committed at 175 ms p95 ([#2870](https://gitlab.com/visiban/visiban/-/issues/2870)).
    - **What it times:** `GET /api/v1/boards/{id}/computed-values/results/` with no `cards` or `hidden` filter, as the analytics user, on its own board seeded by `seed_demo_data --computed-values-board` (in the CI seed command). The read sends `?placement=swimlane`, as the band does since #2664.
    - **Board:** 5,000 live cards over 10 swimlanes, two number fields with a value on every card, half the cards carrying the scope label, and the maximum 8 definitions, which between them use every aggregate and every card scope.
    - **Guard:** the script refuses a board without exactly 8 swimlane values and 3 Summary widgets.
    - **Budget source:** job 18907904887 (2026-12-12 scheduled run, pipeline 3188913364, `main` at `48aa419e1`, idle host): p95 123.9 ms, the slower of the two quiet-host runs with this fixture (job 18920902375 measured 75.0 ms).
    - **A loaded run:** the 2026-12-14 run (job 18935879949) read 204.6 ms on a host at load 35; a first-pass breach like that is re-measured, as for every gated scenario.
- `share_link_board` ([#3054](https://gitlab.com/visiban/visiban/-/issues/3054)) is committed at 180 ms p95 ([#3237](https://gitlab.com/visiban/visiban/-/issues/3237)), from job 19141221967 (p95 127.5 ms, p99 128.8 ms; the 2026-12-20 run read 126.2 ms).
    - **What it times:** the public `GET /api/share/<token>/` of the board seeded by `seed_demo_data --share-link-board` (in the CI seed command): 500 cards, each in an open column with a creation movement and a transition into its column.
    - **Token:** the seed issues the link with a fresh random token, because creating one needs a browser session and the script signs in with a token. The script reads it from `GET /api/v1/boards/{id}/full/` as the analytics user (the board's admin), requests the link with a session that carries no credentials, and revokes it afterward. No token is committed.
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
    - The same formula applies (x1.4, rounded up to a multiple of 5). The [drill-down note](nightly-load-test-exit-run.md#the-drill-down-day-and-what-is-recorded-to-explain-a-miss--2878) is on the exit run page.
- `move_preview` ([#3148](https://gitlab.com/visiban/visiban/-/issues/3148)) is committed at 105 ms p95, from job 19320913525 (2026-12-26 scheduled run, pipeline 3248920986, `main`, Runner-03-NUC, load1 about 1): 71.6 ms.
    - **What it times:** `GET /api/v1/groups/{id}/move-preview/?parent={target}` as the analytics user on a group subtree seeded by `seed_demo_data --move-preview-group` (in the CI seed command).
    - **Fixture:** 4 boards of 2,500 cards, every other card assigned to one of 20 members who lose access when the group moves, and every fifth card archived. It adds 10,000 cards, so other budgets may move.
    - **Guard:** the script refuses a preview that does not move 4 boards or counts no more cards than the unassign cap.
    - **Index:** the preview's card reads use the partial index `card_board_open_assignee_idx` (migration `0175_card_board_open_assignee_idx`). Every scheduled run has recorded the scenario with it.
    - **Before and after the index:** No measurable difference at this fixture size.
        - Measured 2026-12-26 on a laptop (not a NUC figure; load1 about 14), PostgreSQL 17.11, a local database of 12,395 cards (10,000 of them under the moved group), seeded with `--move-preview-group` but not with the full CI seed command, which adds many more fixtures.
        - Two copies of one database, one with the index dropped, served by two `runserver` processes; requests alternated between them. 60 timed requests per arm, run twice.
        - p95 with the index: 75.7 and 74.1 ms. Without it: 75.1 and 71.9 ms. p50 62.8 to 64.9 ms in every arm.
        - The planner used the index (an index-only scan for the distinct board and assignee read). Most of the table is under the moved group here, so a board-id scan reads little extra; an install with much archived or unassigned history under the group may differ.
        - Still to be done, and tracked in [#3148](https://gitlab.com/visiban/visiban/-/issues/3148): the comparison on the NUC runner, with migration `0175` reversed on a throwaway branch (the method the issue asks for).
- `my_cards` ([#3192](https://gitlab.com/visiban/visiban/-/issues/3192)) is committed at 85 ms p95 ([#3267](https://gitlab.com/visiban/visiban/-/issues/3267)), from job 19320913525 (2026-12-26 scheduled run, pipeline 3248920986, `main`, Runner-03-NUC, load1 about 1): 58.2 ms. The scheduled runs of 2026-12-27 (56.6 ms) and 2026-12-29 (57.2 ms) agree. The 2026-12-28 run (124.5 ms) is excluded: that whole job failed on host contention (`home_attention_counts` read 368 ms against its 195 ms budget). The order of the list stays as it is at this figure; see [the `my_cards` EXPLAIN note](#the-my_cards-explain-3192).
- `my_checks` ([#3503](https://gitlab.com/visiban/visiban/-/issues/3503), the read of [#3497](https://gitlab.com/visiban/visiban/-/issues/3497)) is committed at 100 ms p95, from job 19320913525 (2026-12-26 scheduled run, pipeline 3248920986, `main`, Runner-03-NUC, load1 about 1): 68.5 ms. Only `ws_access_recheck` is measured after it.
- `ws_access_recheck` ([#2008](https://gitlab.com/visiban/visiban/-/issues/2008)) is committed at 480 ms p95, from job 19334458775 (2026-12-27 scheduled run, pipeline 3251518841, `main`, `gitlab-runner-nuc-2-visiban`, load1 about 1): 342.5 ms. The budget rests on that one run. It is measured last, after the re-measure of the other scenarios: it rewrites one card's title (not the card the timeline scenarios read). With the budget set, a socket failure fails the job and records `error` in the results file, and a p95 breach is re-measured right after it, under the same quiet-host rule. (While a budget is pending, a socket failure only prints a warning.) The figure is the `PATCH` itself, the fan-out and the queueing of the access re-checks together, not the re-check alone: in a local run with re-checks effectively off, p50 went from 273 to 137 ms and p95 from 425 to 208 ms with 100 sockets (laptop figures, under load). A results entry that is `{"error": ...}` has no `p95_ms`, so skip it when deriving a budget.
- `dimension_matrix`, `dimension_matrix_next_page` and `dimension_matrix_500` ([#2745](https://gitlab.com/visiban/visiban/-/issues/2745), the matrix read of #2652) are committed at 260, 85 and 120 ms p95, from the same job: 183.6, 58.4 and 82.2 ms.
    - The earlier run with them (job 19169379243, 2026-12-21) ran on a loaded host (load1 about 18, 90% of CPU busy), so no budget was taken from it. See [Dimension matrix](#dimension-matrix-2745).
    - `my_cards` was committed later ([#3267](https://gitlab.com/visiban/visiban/-/issues/3267), above). The [group and flow reads](#group-and-flow-reads--3620) were committed later too; only `flow_forecast` (#3549) is still pending.
    - In job 19320913525, `card_search` breached on its first pass (103.3 ms against 100 ms) and recovered on the re-measure (84.3 ms). Its budget is unchanged.
    - That leaves `remeasure.recovered` non-empty (`['card_search']`), an exception to the [re-deriving rule](#re-deriving-the-baseline-do-this-at-every-release-and-whenever-the-fixture-size-changes). The run was still used because none of the six scenarios budgeted from it (`home_attention_counts`, the three `dimension_matrix` ones, `move_preview`, `my_checks`) breached, their load1 was at most 1.14 and CPU busy at most 8%.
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
- These budgets are for the nightly's `runserver` with `DEBUG=True` and the 4-generation aged fixture (9,640 archived cards, about one year of history). They say nothing about the 3-year fixture; see [The one-overview-open memory check](nightly-load-test-exit-run.md#the-one-overview-open-memory-check--2430).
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

**NUC confirmation:** `home_attention_counts` p95 was 252.3 ms before this change (job 19141221967) and 138.4 ms with it (job 19320913525, 2026-12-26). Neither run records a plan, so how much of the difference was JIT alone is inferred. The budget, 195 ms, is from the later run.

#### The `my_cards` EXPLAIN (#3192)

How the `my_cards` plan was measured, so it can be repeated:

- **Seed**: the CI seed command (`seed_demo_data --force --scale 20 --extra-boards 199 --with-notifications --aged-generations 4 --linked-boards --computed-values-board --share-link-board --move-preview-group --assign-extra-board-cards`). That gives `demo3` about 2k assigned cards (199 boards x 8 extra-board cards = 1,592, plus about 400 of `demo3`'s own cards on the main board), not 5k.
- **5k top-up**: the figures below come from an ad-hoc local top-up, not from the seed. It bulk-created open cards assigned to `demo3` across the 200 boards until there were exactly 5,000 open assigned cards, half with a due date, gave each a column-entry `CardMovement`, then ran `VACUUM ANALYZE`.
- **Getting the SQL**: request `GET /api/v1/cards/mine/` as `demo3` inside `CaptureQueriesContext`, take the captured query containing `ORDER BY` and `LIMIT 50`, and run it under `EXPLAIN (ANALYZE, BUFFERS)` in `psql`.
- **Result** (PostgreSQL 17.11, laptop, 2026-12-19, budget tracked in [#3267](https://gitlab.com/visiban/visiban/-/issues/3267)): execution about 32 ms over 3 runs (32.3, 32.8, 31.6 ms), planning about 2.9 ms. About 83% of the time is the correlated column-entry subquery, which runs once per assigned open card (about 5 microseconds each, linear in the card count). The planner chose a Seq Scan on `cards` at this size.
- **Ordering**: unchanged ([#3267](https://gitlab.com/visiban/visiban/-/issues/3267)). On the NUC fixture the request reads about 57 ms p95 against an 85 ms budget, so no cheaper tie-break is needed. If the budget is breached, the options are a cheaper tie-break key, or a two-step sort that computes the subquery only for the top 50; both change or approximate the order for equal due dates.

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

## The fixture

The job seeds a dedicated, larger board, never the real demo board:

```bash
cd backend
python manage.py seed_demo_data --force --scale 20 --extra-boards 199 --with-notifications \
    --aged-generations 4 --linked-boards --computed-values-board --share-link-board \
    --move-preview-group --assign-extra-board-cards --dimension-matrix-boards --owned-checks-boards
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
- **`--owned-checks-boards`** ([#3503](https://gitlab.com/visiban/visiban/-/issues/3503)) seeds "Visiban Load Test Owned Checks Board 1" to "4" for the `my_checks` scenario (numbers under **Home's My checks fixture** above). The boards belong to `loadtest_checks` alone, so no other account sees them. It adds 2,000 cards, 12,000 check plans and 9,600 values to those tables, so other budgets may move: expected, not proven. Requires `--scale > 1`.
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
- Cron: `30 0 * * *`, timezone `America/New_York` (daily at 00:30 Eastern, 04:30 UTC during daylight time and 05:30 UTC in winter; schedule 4463581)
- Variables: `LOAD_TEST_SCHEDULE=true`

**The job does not start with the pipeline.** It has an optional `needs` on `backend-test-pg-matrix-nightly`, so it starts after all of that job's legs have finished, passed or failed.

- **Why it matters:** the legs ran beside the load test on its own host, and their load probably failed it with no code change (2026-12-21 and 2026-12-24).
- **Where it is playable at once:** in a pipeline without the matrix job (a merge request, a manual run on a branch, the Sonar nightly), where the job is `when: manual`. On any other non-Sonar schedule that has the matrix job (for example the weekly mutation schedule), the manual job becomes playable only after all 24 legs finish.
- **What it does not cover:** the pipeline's shorter jobs, and other pipelines on the same host ([#2494](https://gitlab.com/visiban/visiban/-/issues/2494) tracks per-host concurrency).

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

The scheduled run is blocking (not `allow_failure`), so a budget violation (a p95 breach that no re-measure attempt clears, or a peak-RSS breach) fails the pipeline. GitLab emails every project maintainer who has "Failed pipeline" notifications enabled (**Profile → Notifications → Global notification level → "Watch"**, or per-project under **Project → Notification settings**). The nightly CVE scan (`backend-dep-scan` / `frontend-dep-scan`, on the separate Nightly schedule) relies on the same mechanism.

The load test keeps its own schedule rather than joining that one because its latency budgets are noisy on a busy runner. See [Scheduled pipelines](ci-gates-schedules.md#scheduled-pipelines).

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

    The `status_note` in `backend/nightly-load-test-baseline.json` names the job, commit and
    runner behind the current budgets.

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
      ([drift](nightly-load-test-history.md#the-october-2026-board_full-drift--1800));
      [#1807](https://gitlab.com/visiban/visiban/-/issues/1807) attributed the rest
      ([remaining step](nightly-load-test-history.md#the-remaining-driver-step--1807)).
    - **The other rises** were investigated in
      [#1805](https://gitlab.com/visiban/visiban/-/issues/1805)
      ([drift](nightly-load-test-history.md#the-october-2026-card_search-and-notifications_unread-drift--1805)).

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

## Find your task

<a id="exit-run-absolute-bars-for-the-analytics-beta-exit--2588"></a>
<a id="exit-run-absolute-bars-for-the-analytics-beta-exit-2588"></a>
<a id="exit-run-two-server-processes"></a>
<a id="two-server-processes-as-a-default-install-runs-them"></a>
<a id="the-drill-down-day-and-what-is-recorded-to-explain-a-miss--2878"></a>
<a id="the-drill-down-day-and-what-is-recorded-to-explain-a-miss-2878"></a>
<a id="the-bars"></a>
<a id="exit-run-cumulative-flow-refusal-2961"></a>
<a id="the-scale-100-summary-probe--2430"></a>
<a id="the-scale-100-summary-probe-2430"></a>
<a id="the-one-overview-open-memory-check--2430"></a>
<a id="the-one-overview-open-memory-check-2430"></a>
[Exit run](nightly-load-test-exit-run.md): absolute bars, the two-server-process run, the scale-100 probe and the memory check.

<a id="email-login-a-plan-check-not-a-latency-scenario"></a>
<a id="movements-history-plans--2237"></a>
<a id="movements-history-plans-2237"></a>
<a id="tie-break-ordering--2400"></a>
<a id="tie-break-ordering-2400"></a>
<a id="card-search-plans--2063"></a>
<a id="card-search-plans-2063"></a>
<a id="pooled-connections"></a>
<a id="filtered-grouped-and-ranged-reads--2785"></a>
<a id="filtered-grouped-and-ranged-reads-2785"></a>
[Query plans and pooled connections](nightly-load-test-query-plans.md): email login, movements history, card search, connection pooling, and the filtered, grouped and ranged read scenarios.

<a id="the-october-2026-board_full-drift--1800"></a>
<a id="the-october-2026-board_full-drift-1800"></a>
<a id="what-the-scheduled-runs-show"></a>
<a id="root-cause-measured"></a>
<a id="the-mitigation"></a>
<a id="the-remaining-driver-step--1807"></a>
<a id="the-remaining-driver-step-1807"></a>
<a id="what-1800-did-not-explain"></a>
<a id="the-october-2026-card_search-and-notifications_unread-drift--1805"></a>
<a id="the-october-2026-card_search-and-notifications_unread-drift-1805"></a>
<a id="what-the-scheduled-runs-show-1"></a>
<a id="what-the-scheduled-runs-show_1"></a>
<a id="card_search-the-access-filter-rewrite-1723"></a>
<a id="runner-04-nuc-one-slower-run"></a>
<a id="the-oct-45-step-on-the-light-endpoints"></a>
<a id="the-november-2026-flow-metric-regression--2502"></a>
<a id="the-november-2026-flow-metric-regression-2502"></a>
<a id="root-cause-measured-1"></a>
<a id="root-cause-measured_1"></a>
<a id="the-fix"></a>
<a id="the-dwell-loaders-movement-term--2506-2567"></a>
<a id="the-dwell-loaders-movement-term-2506-2567"></a>
<a id="the-board-scoped-movement-read--2579"></a>
<a id="the-board-scoped-movement-read-2579"></a>
<a id="the-range-loaders-movement-term--2630"></a>
<a id="the-range-loaders-movement-term-2630"></a>
<a id="cumulative-flows-whole-history-read--2444"></a>
<a id="cumulative-flows-whole-history-read-2444"></a>
<a id="measured-local-not-the-nuc"></a>
[History: drifts and regressions](nightly-load-test-history.md): the `board_full`, `card_search`, `notifications_unread` and flow-metric investigations.

<a id="the-december-2026-card_search-tail--3007"></a>
<a id="the-december-2026-card_search-tail-3007"></a>
<a id="what-the-slow-requests-do"></a>
<a id="root-cause"></a>
<a id="measured-local"></a>
<a id="the-p50-drift"></a>
<a id="the-december-2026-card_search-tail-after-the-fix--3008"></a>
<a id="the-december-2026-card_search-tail-after-the-fix-3008"></a>
<a id="why-more-requests-hit-a-collection"></a>
<a id="the-decision"></a>
<a id="budgets"></a>
<a id="the-december-2026-card_search-p50-drift--3064"></a>
<a id="the-december-2026-card_search-p50-drift-3064"></a>
<a id="cause"></a>
<a id="the-fix-1"></a>
<a id="the-fix_1"></a>
<a id="measured"></a>
<a id="the-remainder"></a>
<a id="the-card_search-plan-flip--3076"></a>
<a id="the-card_search-plan-flip-3076"></a>
<a id="the-step-is-not-in-the-code"></a>
<a id="the-nuc-history-says-the-same"></a>
<a id="the-two-plans"></a>
<a id="which-statistic-decides"></a>
<a id="the-fix-a-lean-id-read-then-the-page"></a>
<a id="what-this-changes-and-what-it-doesnt"></a>
<a id="the-first-nuc-run-with-the-lean-read-2026-12-21"></a>
<a id="where-the-remaining-time-goes-measured-locally"></a>
<a id="the-closing-runs-2026-12-22-and-2026-12-23"></a>
[History: card search in December 2026](nightly-load-test-card-search-history.md): the tail, the p50 drift and the plan flip.
