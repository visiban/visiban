# Find bottlenecks and measure flow

<a id="analytics-summary-beta"></a>

Switch the toolbar toggle (**Board**, **Summary**, **Analytics**) to see where cards stall and how fast work finishes.

**Why it matters:** The two views turn your board's movement history into bottleneck and flow data, for anyone checking pipeline health rather than moving cards.

!!! warning "Done columns must be marked before analytics data is accurate"
    The dwell-time heatmap excludes columns that are marked as done. If your "Done" or "Released" column is not marked, closed work continues to accumulate dwell cycles and distorts the heatmap.

    To mark a column as done, open the column header's **`⋮`** menu → **Column settings…** → **Completion** → check **Count as completed** → **Save**.

    The [Summary view](analytics-summary.md)'s **Finished (7d)** and **Finished (30d)** counts and the flow charts rely on this flag too: a card counts as finished the first time it enters a marked-done column. See [Board Setup](../getting-started/board-setup.md) for a step-by-step walkthrough.

!!! warning "Deleting a done column changes past analytics"
    Past throughput, cycle time, lead time, finished counts and cumulative flow all change, and unmarking the column does the same. Read [what changes](flow-metrics.md#done-columns) before you delete or unmark one.

<a id="flow-metric-definitions"></a>
<a id="summary-view"></a>
<a id="extension-panels"></a>
<a id="work-and-wait"></a>
<a id="dwell-time-and-archived-cards"></a>
<a id="terminology"></a>

**Go deeper:**

- [Flow metrics](flow-metrics.md): [definitions](flow-metrics.md#flow-metric-definitions) and board settings, [work and wait](flow-metrics.md#work-and-wait), [archived cards](flow-metrics.md#dwell-time-and-archived-cards) and [terminology](flow-metrics.md#terminology).
- [Summary view](analytics-summary.md): the per-swimlane table and [extension panels](analytics-summary.md#extension-panels).

## Find your task

<a id="swimlanes-view"></a><a id="filters"></a><a id="share-a-view-by-its-url"></a>
- [Filter and share the Analytics view](analytics-views.md): the Swimlanes view, filters and sharing a view by its URL.

<a id="break-down-by"></a><a id="bottleneck"></a><a id="how-work-flows"></a><a id="column-drawer"></a>
- [Find where cards are stuck](analytics-bottlenecks.md): Break down by, Bottleneck, How work flows and the column drawer.

<a id="headline-tiles"></a><a id="flow-metrics"></a>
- [Read the flow charts](analytics-flow-charts.md): headline tiles and flow metrics.

<a id="dwell-time-heatmap"></a><a id="done-column-exclusion"></a><a id="velocity-column"></a><a id="days-first-to-last-move-column"></a><a id="color-coding"></a><a id="table-modes-current-vs-in-period"></a><a id="csv-export"></a>
- [Read the dwell time heatmap and export it](analytics-heatmap.md): the dwell time heatmap, table modes and CSV export.

<a id="needs-attention"></a><a id="why-cards-get-blocked"></a><a id="exclude-external-blocks"></a>
- [See what needs attention](analytics-needs-attention.md): Needs attention, why cards get blocked and excluding external blocks.

## Analytics view

Time-in-column and flow data derived from `CardMovement` records, on one scrolling page. From the top:

1. **Title row:** "Analytics", the board name and the period shown, which ends when the numbers on screen were fetched.

    <span class="vb-version" title="Added in 1.3">1.3+</span> Then the time they were fetched ("Updated 1:42 PM", in the board's time zone) and **Refresh**, which fetches the view on screen again with the same filters. While a request is running the button reads **Refreshing…** and does nothing.

    The page never refetches on its own when cards move, because the server computes a limited number of Analytics requests at once (see [Analytics limits](../administration/limits-analytics.md#analytics-limits)), so a page left open says how old its numbers are instead.
2. **Filter bar:** one **Date range**, **Swimlane** and **Label** selection for the whole page (see [Filters](analytics-views.md#filters)), and **Export CSV** for admins.
3. Four sections, one per question:
    - **What is happening?** The **Bottleneck** panel and four [headline tiles](analytics-flow-charts.md#headline-tiles).
    - **How fast does work move?** **Throughput** and **Cycle time**, side by side.
    - **Where is work stuck?** **How work flows**, with **Where the time goes** under it (its Table view is the [dwell time heatmap](analytics-heatmap.md#dwell-time-heatmap); see [How work flows](analytics-bottlenecks.md#how-work-flows)), then **Cumulative flow** and **WIP age**, side by side.
    - **Why is it stuck?** [Why cards get blocked](analytics-needs-attention.md#why-cards-get-blocked) and the [Needs attention](analytics-needs-attention.md#needs-attention) list, side by side.
4. A footnote on days, time zone and filters.

From 1024px wide the paired panels sit side by side; below that every panel takes the full width, and the page never scrolls sideways. When the board has no flow history, or no card matches the filters, one message replaces the four sections (see [Page states](#page-states)).

<span class="vb-version" title="Changed in 1.3">1.3+</span> On boards with years of history some views are refused to protect the server. See [Known limits](#known-limits-on-old-boards).

### Page states

- **Loading.** Each region shows a gray skeleton the size of its final panel (a chart panel gets a title, a summary line, the 260px chart and two note lines). The first chart panel says "Loading flow metrics…", and the filters stay usable. The pulse stops under reduced motion. A refetch keeps the previous numbers on screen, dimmed.
- **Nothing has moved yet.** A board with no card movement shows a short explanation, a dimmed example bar labeled as an example, and **Go to board**.
- **Too little data.** The page still renders. The bottleneck panel says "Too early to say" with the reason, and a tile marks its value **Provisional** and says what is withheld and when it appears.
- **Could not load.** The Overview's charts come from one request, so they load, and fail, together. Each chart and tile then says it could not load, the page shows **Some panels failed to load.** with **Retry**, and the dwell time heatmap, which has its own request, still draws.
    - When a *refresh* fails after the page has loaded, the charts keep the last numbers, with their period, and the page shows **Could not refresh analytics. The numbers below are from the last load.** with **Retry**.
    - If you had changed Date range, Swimlane, Label or **Break down by** (in the Swimlanes view: Date range, Label or **Group lanes by**), it adds **They do not reflect your latest filter change.**
    - When the last result was empty it says **The message below is from the last load.** instead.
    - If only the dwell time heatmap fails to refresh, its rows stay on screen and the page says they are from the last load, with **Retry**.
- **Busy, too slow or too much history.** *Added in 1.3*. The server computes a limited number of Analytics requests at once.
    - **Busy:** the page waits and retries once on its own, then shows **Analytics is busy right now** with **Retry**.
    - **Too much history:** a board with more history than the server is set up to analyze in one request shows **This board has more history than this server is set up to analyze** and suggests asking your administrator; it is not retried.
    - **Too slow:** a request that runs longer than the server allows (45 seconds by default) is stopped, so a long period on an old board ends with a message rather than a page that never loads. The page shows **This took longer than the server allows** with the next step, and it offers no **Retry**, because the same request would run as long again.

    The history and time messages suggest a shorter period where one would help (the charts and the swimlanes table, which read only the cards active in the period). A chart's day drill-down reads every card on the board whatever the period, and the Summary tab has no period, so those only suggest asking your administrator. Administrators: see [Analytics limits](../administration/limits-analytics.md#analytics-limits).
- **No cards match these filters.** The message names the active swimlane, label and period, with one removable chip per filter. **Show last 90 days** appears when the period is shorter than 90 days, and **Clear all filters** resets the date range, swimlane and label, including a choice you made after the result on screen was loaded. It does not predict how many cards a wider filter would match.

### Empty states

Every empty state names the next action, except **Needs attention** with nothing to list, which is good news and says so. When no block overlapped the period, **Why cards get blocked** stays on the page and says no blocked reasons were recorded, and that marking a card blocked with a reason on the board fills it. The other panels say how to get data into them (move cards between columns) or how to widen the view (a longer Date range, or **Clear all filters**).

### Empty period

When the selected window has no movement data at all (a new board, or a period before any activity), the view shows an informational message instead of an empty heatmap. Widen the period or add some card movements.

<a id="known-limits-on-old-boards"></a>

### Known limits

While an analytics view is loading, other requests to the server can respond more slowly. This applies to boards of any age and is more noticeable on large ones.

The limits below show on a board with about three years of history and 12k active cards. They were measured with `ANALYTICS_MAX_CONCURRENT=1` on `daphne`.

- **Drill-down memory.** One cumulative-flow day drill-down (`?date=`) peaked at about 676-720 MB of process memory before 1.3 cut what it holds (#2962), which has not been measured again on that runner. The chart's default backend memory limit is `1Gi` for this reason. See [Backend memory and CPU sizing](../administration/sizing.md#backend-memory-and-cpu-sizing).
- **Overview and cumulative flow are refused.** A board that old holds more movements than `ANALYTICS_MAX_MOVEMENTS` (150000 by default), so the Overview and the cumulative flow chart without a date return `422 analytics_too_large`. This is by design: the limit protects the backend from running out of memory. See [Analytics limits](../administration/limits-analytics.md#analytics-limits).

### API reference

**API:** `GET /api/v1/boards/{id}/analytics/?days=30`, or <span class="vb-version" title="Added in 1.3">1.3+</span> `?from_date=2026-11-01&to_date=2026-11-14` for an explicit window, validated as on `metrics/*` (inclusive, board time zone, at most 366 days, not combined with `days`). The charts use the [flow metrics endpoints](../api/boards.md#flow-metrics): the Overview reads all of them through one [`metrics/overview`](../api/boards.md#get-apiv1boardsidmetricsoverview) request, which loads the board's history once instead of once per chart.

| Parameter | Type | Default | Constraint |
|---|---|---|---|
| `days` | integer | `30` | `1`–`365`. |
| `stalled_days` | integer | Each column's threshold | Optional override, `1`–`90`. |
| `limit` | integer or `all` | `all` | *Added in 1.3*. Caps the swimlane rows. |
| `swimlane_id` | integer | None | Optional, 1.3+. Narrows every section to one swimlane. |
| `label_id` | integer | None | Optional, 1.3+. Narrows every section to cards with this label. |

**Yes, but:**

- **`days`:** returns `400` if non-integer or out of range.
- **`stalled_days`:** returns `400` if non-integer or out of range. When given, it replaces the threshold of every column except never-stale ones for the stalled cards; when omitted, each column uses its effective threshold (1.3+).
- **`limit`:** it caps the swimlane rows, then the stalled cards of the swimlanes shown, at this many; see the [API reference](../api/boards.md#get-apiv1boardsidanalytics). Without it, or with `all`, the response is uncapped.
- **`swimlane_id`:** returns `400` if malformed or not a swimlane on this board.
- **`label_id`:** returns `400` if malformed or not a label on this board. Combined with `swimlane_id`, both must match.

The response includes these threshold fields:

| Field | Meaning |
|---|---|
| `staleness_threshold_days` | The board's configured threshold. |
| `column_stale_threshold_days` | *(1.3+)* Column name to its effective stale threshold in days. |
| `threshold_changes`, `threshold_changes_total` | *(1.3+)* Up to three threshold changes inside the range, and how many there were. |
| `stalled_threshold_days` | An echo of the board setting, or of the `stalled_days` query parameter value when provided. |
| `stale_warning_pct` | The board's warning percentage (0--100). |
| `done_columns` | List of column names excluded from the heatmap because they are marked as done. |

**Yes, but:**

- **`staleness_threshold_days`:** always reflects the board setting regardless of any `stalled_days` override.
- **`column_stale_threshold_days`:** `null` for a done or never-stale column; used for each column's cell coloring.
- **`threshold_changes`, `threshold_changes_total`:** each change has `column_name` (`null` for the board default), `changed_at`, `old_value` and `new_value`, with no actor.
- **`stalled_threshold_days`:** stalled cards use each column's effective threshold, or `stalled_days` when given.
- **`stale_warning_pct`:** controls where the heatmap's Near band begins.
