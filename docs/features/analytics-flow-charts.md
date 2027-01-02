# Read the flow charts

Headline numbers and charts that show how fast work moves.

Part of [Analytics](analytics.md).

Read the two warnings on [Analytics](analytics.md) first: finished counts and flow charts are wrong unless done columns are marked, and deleting a done column changes past analytics.

## Headline tiles

| Tile | Number | Sentence |
|---|---|---|
| **Cycle time** | Median days | The 85th percentile and how many finished cards it is based on |
| **Throughput** | Median cards per week | How many whole weeks, and how many cards finished in the selected range, partial weeks included (the number in the Done box; it counts every finished card, even one with no start, so it can exceed the cycle-time sample) |
| **Work in progress** | Cards in the in-progress columns now, including cards that have not started (the total of the flow row's counts) | Columns over their WIP limit, and cards past the 85th percentile |
| **Blocked time** | Days blocked in the period | Number of blocks, and cards blocked now |

**Yes, but:**

- **Cycle time:** on a board with split columns, the sentence also reads "Of a typical card's time, 3.1d is waiting." (see [Work and wait](flow-metrics.md#work-and-wait))

A tile shows only what the server returns:

- Without a median it shows a dash and says when the median appears ("Median appears at 5. 3 so far."); with a median but no 85th percentile it is marked **Provisional**.
- With too few whole weeks, Throughput shows the cards finished so far instead of a weekly median.
- With a swimlane or label filter on, Work in progress leaves out the over-limit count, because a WIP limit counts every card in the column.
- The over-limit count counts every card in the column too, including cards that have not started, as the column header does.

**Medians.** Every median in the Analytics view is the nearest-rank 50th percentile: with an even number of values it is the lower of the two middle values (of 6 values, the 3rd), never their average. The `board_medians` field of the older `GET /api/v1/boards/{id}/analytics/` response uses the conventional median, which averages the two middle values, so it can differ from the medians here even over the same visits.

## Flow metrics

<span class="vb-version" title="Added in 1.3">1.3+</span>

Four charts built from the movement log, so you can see how long work takes and where it piles up. Each chart has a one-sentence finding, its definition, and a **Chart | Table** toggle.

They follow the page's [filters](analytics-views.md#filters). All dates are in the board's time zone (UTC unless a board admin sets a [board time zone](flow-metrics.md#flow-metric-definitions)), and weekends count.

- **Cycle time.** How long finished work took. "85th · 8.1d" means 85% of these cards took 8.1 days or less.
    - *Marks:* One point per finished card. 50th percentile dashed, 85th solid and heavier, 95th dotted.
    - A hollow point was reopened after finishing, and keeps its first finish.
- **Throughput.** How many cards finish per week.
    - *Marks:* One point per whole week, its count printed on it, the median dashed.
    - A hollow diamond beside each point is the number of cards started that week (a legend names both), and the table has a **Started** column. Started under-reports on imported boards.
    - Only whole Monday-to-Sunday weeks inside the range are shown: the partial week at the start of the range and today's unfinished week at its end are both left out, so a partial week never reads as a slow one. A 30-day range covers 21 or 28 days and 90 days always 84.
- **Cumulative flow.** Whether work arrives faster than it finishes. A widening band is a queue.
    - *Marks:* One band per column, labeled at its right edge, finished work at the bottom, then the deleted-columns band when it holds cards, so the top of the Done band is the number of finished cards. The Done band is gray.
    - The hatched orange band is the bottleneck: the column that is not done and grew the most across the range, leaving out the first column that is not done (where new work arrives), named in a small key under the chart.
- **WIP age.** Which unfinished cards are in trouble now.
    - *Marks:* One dot per in-progress card, over its column. The shaded zones are the cycle-time percentiles.
    - Dots are gray up to the 50th percentile, orange past it, and red past the 85th percentile.
    - A ringed card is past the 85th percentile, a square is blocked, so color is never the only cue.
    - A dot's label, read on hover and by a screen reader, names the card's blocked days beside its age when it has any, for example "62.0 days in progress, 41.0 days blocked", and "blocked now" when the card is still blocked.
    - A key under the chart shows each gray, orange and red tier that has a dot on screen (under a breakdown the dots take group colors, so no tier key appears) and a "Blocked card" entry for the square.

**Measured from.** The **Cycle time** and **WIP age** panels end with a line saying where the clock starts, on every board. With a [commitment point](flow-metrics.md#commitment-point) set it reads "Measured from Doing, the commitment point." and carries the start-gate mark. Without a commitment point, or when the chosen column was deleted or marked done, it reads "Measured from a card's first move out of the column it was created in." The Lead time view has no such line, because lead time runs from creation.

**Lead time.** The Cycle time chart has a **Cycle time | Lead time** switch beside its **Chart | Table** toggle. Lead time runs from when a card is created to Done. Cycle time starts when work starts.

- Lead time uses the same filters, date range, percentile lines, sample-size rule, breakdown and per-card limit as cycle time, so the switch moves only where the clock starts.
- It also counts a card moved straight from its first column to done, which has no cycle time.
- It is not a headline tile.
- The API returns it as `lead_time` on `metrics/cycle-time` (and the overview's `cycle_time`), and the MCP `board_flow_metrics` tool returns its percentiles.

**Too few cards.** A percentile line appears only with enough cards behind it: the 50th needs 5, the 85th needs 7 and the 95th needs 20. Until then the chart leaves that line out and says so, rather than presenting one card's time as a trend. The throughput median needs five whole weeks.

**What is left out.** A card with missing or broken history (for example, imported without its history) has no cycle time or age, and the chart says how many were left out. It still counts toward throughput once it reaches a done column.

- A card restored from the archive outside the app, by the Django admin or a direct database update, has no record of being restored. Its current stay in a column is therefore not measured and it has no Current dwell, like a card with broken history.
- The MCP [`aging_cards`](../api/mcp.md#aging_cards) tool counts such cards in `excluded_incomplete_history`.
- The dwell heatmap's Age mode says how many it left out under the table, for example "2 cards left out for missing or broken history." (`age_excluded_incomplete_history` in the API).
- The board's Current dwell overlay already counts them in its note ("3 cards with no recorded time in this column left out."), because such a card has no `column_entered_at`, so it needs no new field.

Blocked time is part of cycle time and age, never subtracted, because the wait is real. WIP age, the column drawer and Needs attention show a card's blocked days beside its age, so a long age that is mostly blocked reads as such. The age stays the number every percentile, color and ring uses.

**Sub-columns:** [Work and wait](flow-metrics.md#work-and-wait) says how a column split into sub-columns is measured.

**See the cards behind a number.** Click a point or a day, or use the table, to open a drawer with the card's owner and transitions, or the list of cards behind that week or day. From an aging dot the drawer also shows days in progress, the 85th percentile, blocked time, and time per column, counted from when the card's age started so the columns add up to the days in progress. **Open card** opens the card; an archived card has no **Open card**.

**Very large boards.** Every number stays exact: the headline tiles, percentiles, sample sizes, WIP counts and per-week counts are computed from every card. Only what is drawn shrinks.

The page asks for at most 300 cards per list, so a board with thousands of cards in flight transfers far less. On a test board with 1,000 swimlanes and about 12,000 cards, opening the Overview transfers about 0.99 MB of uncompressed JSON in all (the uncapped heatmap alone was about 2.39 MB).

What is drawn:

- **Cumulative flow days.** On a board with many columns over a long range, the chart may draw fewer days than the range holds, always including the first and last, and says so under the chart ("Showing 30 of 366 days"). Every figure beside it is computed from all days.
- **Heatmap swimlanes.** The [dwell time heatmap](analytics-heatmap.md#dwell-time-heatmap) shows at most 300 swimlanes, so its size does not grow with the number of swimlanes. It keeps the swimlanes with the most stalled cards, then the most red and yellow cells, in board order, and says so above the table ("Showing 300 of 1,000 swimlanes, by most stalled cards and hot cells"). Pick a swimlane in the filter bar to see any other one; **Export CSV** still writes every swimlane.
- **Sub-column medians.** When the board has split columns, they are kept for only the 100 swimlanes with the most stalled cards and hot cells, and a note above the table says so. Export CSV refetches the full set, so it includes every median.
- **Dots.** Cycle time plots a sample of 300 dots and WIP aging a sample of 170 (the per-card work and wait split would otherwise push the Overview past 1 MiB on a board with long card titles), always including the longest cycle times and the oldest work. Both say so under the chart ("Showing 300 of 2,430 cards, the longest always included"), and their table view lists the same sample.
- **Drawers.** A week's drawer lists its first 300 cards (fewer on a board with very long text, see below) and names how many more there are; a cumulative-flow day's drawer does the same for each column. Both show 20 cards at a time with **Show N more**; and a column drawer names the aged cards the sample left out.

On a board with very long card titles, swimlane names or user names, the charts and lists may show fewer cards than these numbers, so the Overview stays under 1 MiB. The counts stay exact:

- the cycle-time and WIP-aging notes still say how many cards there are in all
- a week's drawer still says how many more cards there are
- the expanded attention list says "Showing N of M cards, picked with cards in progress first"

The full lists are still available from the API without `limit` ([Capped lists](../api/boards.md#flow-metric-limit)).

One case is not held under 1 MiB: on a board with many hundreds of columns the Overview can be larger, because it always keeps every column and its counts rather than leave any out (an accepted limit, see the [size budget](../api/boards.md#flow-metric-overview-budget)).

**Keyboard.** Tab reaches the filters, each chart's toggle, then the aging dots. The dots are one tab stop: the arrow keys move between cards, column by column and oldest first, Home and End jump to the first and last, and Enter opens the drawer. The table view is the complete keyboard path: every point of every chart is a row there, with a button to open it.

## Throughput forecast

<span class="vb-version" title="Added in 1.3">1.3+</span>

Select **When will cards finish?** or **How many by a date?** to see what your recent pace suggests. Visiban replays past days picked at random, 5,000 times, and shows what happened in 50, 85 and 95% of those runs.

- **For dates,** a higher share means a later date. **For card counts,** it means fewer cards.
- **Which cards:** whichever finish next in the selected scope, including work added later. It does not predict a particular card, and it is not a measure of any person.
- **What it uses:** the page's date range, swimlane, label and parent filters. Today is left out because it is not over. Quiet days and weekends count.
- **A new board or swimlane:** the history starts the day after its first card, so the days before it existed do not slow the result.
- **When it shows nothing:** with under 14 whole days of history, or cards finished on fewer than 5 different days.
- **Provisional:** cards finished on fewer than 20 different days, so the result can still change a lot.
- **Limits:** it treats days as independent, so it understates slumps and bursts that last for weeks. It has not been tested against past results.

**Yes, but:** a parent filter counts that parent's cards on this board only. A forecast for a parent card across boards is not built. The MCP [`throughput_forecast`](../api/mcp-flow-tools.md#throughput_forecast) tool answers both questions for one board (1.3), without the parent filter.

The result clears when you change the question, a filter or the date range, or select **Refresh**. The same history always gives the same answer.

**API:** [`GET /api/v1/boards/{id}/metrics/forecast/`](../api/board-flow-metrics.md#get-apiv1boardsidmetricsforecast).
