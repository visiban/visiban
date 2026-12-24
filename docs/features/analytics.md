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

## Analytics view

Time-in-column and flow data derived from `CardMovement` records, on one scrolling page. From the top:

1. **Title row:** "Analytics", the board name and the period shown, which ends when the numbers on screen were fetched.

    <span class="vb-version" title="Added in 1.3">1.3+</span> Then the time they were fetched ("Updated 1:42 PM", in the board's time zone) and **Refresh**, which fetches the view on screen again with the same filters. While a request is running the button reads **Refreshing…** and does nothing.

    The page never refetches on its own when cards move, because the server computes a limited number of Analytics requests at once (see [Analytics limits](../administration/limits.md#analytics-limits)), so a page left open says how old its numbers are instead.
2. **Filter bar:** one **Date range**, **Swimlane** and **Label** selection for the whole page (see [Filters](#filters)), and **Export CSV** for admins.
3. Four sections, one per question:
    - **What is happening?** The **Bottleneck** panel and four [headline tiles](#headline-tiles).
    - **How fast does work move?** **Throughput** and **Cycle time**, side by side.
    - **Where is work stuck?** **How work flows**, with **Where the time goes** under it (its Table view is the [dwell time heatmap](#dwell-time-heatmap); see [How work flows](#how-work-flows)), then **Cumulative flow** and **WIP age**, side by side.
    - **Why is it stuck?** [Why cards get blocked](#why-cards-get-blocked) and the [Needs attention](#needs-attention) list, side by side.
4. A footnote on days, time zone and filters.

From 1024px wide the paired panels sit side by side; below that every panel takes the full width, and the page never scrolls sideways. When the board has no flow history, or no card matches the filters, one message replaces the four sections (see [Page states](#page-states)).

<span class="vb-version" title="Changed in 1.3">1.3+</span> On boards with years of history some views are refused to protect the server. See [Known limits](#known-limits-on-old-boards).

### Swimlanes view

<span class="vb-version" title="Added in 1.3">1.3+</span>

Under the page title, two links switch between **Overview** and **Swimlanes**. The Date range and Label you picked carry over.

The selected view is kept in the URL (`a_tab=swimlanes`), so a reload or a copied link opens the same view. The Swimlanes view ranks swimlanes by how long work takes:

- **Controls:** Date range, Label, **Group lanes by** (None, or a dropdown or checkbox swimlane custom field; admin-only fields are offered to admins only) and **Sort** (slowest first by default). There is no Swimlane filter, because every swimlane is shown.
- **Finding panel:** names up to two swimlanes that are slower than the board, or says none is.
- **One row per swimlane:** the name (select it to open the Overview filtered to that swimlane) with a status line; a cycle-time bar for the median, a thin line to the 85th percentile and a tick at the board median, all on one scale; eight small bars and a word for the trend inside the period; the share of elapsed time blocked (**Blocked time**); and cards in progress and finished.
- **Status:** "Slower than the board" or "Faster than the board" when the median is more than 20% away from the board median, otherwise "In line with the board". A swimlane needs 10 finished cards for a status; with 5 to 9 it shows its median and no status line. Color repeats the words and never replaces them.
- **Small samples:** under 5 finished cards a swimlane shows no median, bar or trend; with 5 or 6 it shows no 85th percentile line.
- **Cards that changed swimlane** (*changed in 1.3*): finished cards and their cycle times count under the swimlane each card entered the done column in, cards in progress under the swimlane they are in now, and blocked share splits a card's time between the swimlanes it was in. A card dragged straight into done in another swimlane is finished in the new swimlane and blocked in the one it left. The board median includes every finished card, also one that finished in a swimlane since deleted.
- **Work and wait in sub-columns:** on a board with a column that has sub-columns, the Swimlanes view draws a thin second bar under each swimlane's cycle-time bar, labeled "Sub-columns: 61% work, 39% wait".
    - A swimlane with fewer than 5 cards behind it shows "Sub-columns: not enough cards yet (4 of 5)" instead of a bar, and a board with no sub-columns shows no bar at all.
    - `metrics/swimlanes` returns each swimlane's and the board's time in sub-columns as `split_work_days` and `split_wait_days` (the last sub-column is wait, unless [the column counts it as work](sub-columns.md#last-sub-column-work)), from the visits that closed in the period, each under the swimlane the card left the column from.
    - `split_finished` counts the cards behind it; with fewer than 5 the two sums are null. All three are null on a board with no column that has sub-columns.
    - The MCP `board_flow_metrics` tool returns the board's three fields.
- The server computes every number. See `GET /api/v1/boards/{id}/metrics/swimlanes/` in the [API reference](../api/boards.md).

Below 1024px each row's cells wrap under the name.

A board with more than 100 swimlanes shows 100 rows at a time: a line above the list says how many of how many are shown and in what order, and **Show N more** below it adds the next 100. The finding panel still describes every swimlane.

### Filters

<span class="vb-version" title="Added in 1.3">1.3+</span>

One filter bar drives every panel on the page, the heatmap, stalled and blocked sections included; no panel has a period control of its own.

- **Date range:** the last 30, 90, 180 or 365 days. **90 by default**, because a weekly median needs five whole weeks and percentiles need enough finished cards.

    <span class="vb-version" title="Added in 1.3">1.3+</span> **Custom range…** opens **From** and **To** date fields for a specific window, such as the two weeks around an outage:

    - **Apply** (or Enter in either field) sets both at once.
    - A new window starts as the last two weeks, ending today in the board's time zone.
    - Both days are included, in the board's time zone, and a window can be up to 366 days long.
    - The menu then names the window ("Nov 1 – Nov 14"), and picking a preset goes back to it.
    - Every panel follows the window, the heatmap and **Export CSV** included: the cycle-time axis spans the window's days, sentences name the window ("ended between Nov 1 and Nov 14") rather than a number of days, and the CSV's period columns and file name carry its dates (`analytics-throughput-2026-11-01-to-2026-11-14.csv`).
    - When nothing matches, the window is listed as a filter you can remove. **Clear all filters** also closes **From** and **To** if they were opened and never applied.
    - What is "now" stays now: **Needs attention**, WIP age, cards in a column and the heatmap's Current mode describe the board today, and the heatmap's stalled cards are stalled today.
    - Comparing one period with another is not offered.
- **Parent:** on a board whose cards have a parent you can open, a filter named after the parent boards' term (for example **Initiative**) narrows the Overview and the Swimlanes view to one parent's children.
    - Archived parents come last, under **Archived**, and with more than five parents the menu has a search box.
    - While it is set, a line under the filter bar reads, for example, "Showing Billing v2 · 15 cards" (the parent's cards on this board), with **Clear**.
    - A shared link to a parent that is not one of this board's parents you can open shows one state, "This initiative isn't on this board", whatever the reason, with **Show all initiatives** and **Clear all filters**; it never names the parent.
    - In the API, `parent_id` on any `metrics/*` endpoint does the same; any id that is not such a parent gets the one error `parent_id: Not a parent on this board.`
    - The **How work flows** Table view and **Export CSV** are narrowed by it too: the older `analytics/` endpoint that feeds them takes the same `parent_id`, with the same check and the same error.
- **Swimlane** and **Label:** use each card's current swimlane and labels. The Swimlane filter selects the cards in that swimlane now, even when a breakdown or the Swimlanes view counts some of their work under another swimlane (see [Break down by](#break-down-by)).

### Share a view by its URL

<span class="vb-version" title="Added in 1.3">1.3+</span>

Period, Swimlane, Label, Parent, **Break down by**, **Group lanes by**, **Sort** and the Overview/Swimlanes choice are kept in the page's URL, beside `?view=analytics`. Reload the page, or send the address to a teammate, and they see the same view. Changing a filter replaces the current history entry, so Back still leaves the Analytics tab rather than stepping through every filter you tried.

| Parameter | Values | Left out when |
|---|---|---|
| `a_days` | `30`, `90`, `180`, `365` | 90 (the default), or a custom range is set |
| `a_from`, `a_to` | A custom range's first and last day, `YYYY-MM-DD` (1.3+); both or neither | no custom range |
| `a_swimlane` | a swimlane id on this board | no swimlane filter |
| `a_label` | a label id on this board | no label filter |
| `a_parent` | a parent card id | no parent filter |
| `a_by` | `swimlane`, `label`, `parent` or `field_<id>` (a dropdown or checkbox card field) | **None** |
| `a_tab` | `swimlanes` | **Overview** |
| `a_group` | A swimlane custom field id (Swimlanes view, Group lanes by) | **None** |
| `a_sort` | `fastest`, `blocked`, `name` or `board` (Swimlanes view, Sort) | **Slowest first** |

For example, `?view=analytics&a_days=30&a_swimlane=12&a_by=label`. A link with only `?view=analytics` still opens the default view.

A value the board does not offer (a deleted swimlane, a period that is not in the list, a field that cannot be a breakdown) is ignored and the default applies. Leaving the Analytics tab clears these parameters, and **Clear all filters** removes the filter ones.

A filter change refreshes every panel once. The panels keep showing the previous numbers, dimmed, until the new ones arrive, and an open drawer closes.

!!! note "Changed in 1.3"
    The heatmap has no period buttons of its own and no 7-day window: it uses the filter bar's date range, so it defaults to 90 days. Pick **Last 30 days** for a 30-day heatmap.

### Break down by

<span class="vb-version" title="Added in 1.3">1.3+</span>

**Break down by** in the filter bar colors the flow charts by group. Pick **None** (the default), **Swimlane**, **Label**, or any dropdown or checkbox card custom field. With **None** the page is unchanged.

- A **legend** under the filter bar names each group with its color. Select a group to isolate it: its marks stay at full strength and the rest fade to 20%.

    Select it again to show every group. Changing the breakdown clears the isolation.
- **Where the time goes** shows one bar per group, on one scale, so the longest bar is the slowest group.
- **Throughput** bars stack by group. **WIP age** marks and **Cycle time** dots take the group color; aging marks keep the ring (past the 85th percentile) and the square (blocked).
- Each chart's summary says what the color means, and its table view has a group column, so color is never the only cue. **Cumulative flow** does not change.
- Up to five groups get a color. With more, the five largest are shown and the rest collapse into a neutral **Other**.
- **Labels:** a card with several labels is counted once in each, so the group numbers can add up to more than the board's.
- **Custom fields:** cards with no value for the field are left out.
- When no card in the view has a value to break down by, a status line replaces the legend ("No cards in this view have a swimlane to break down by.", or the same for label or the field) and the charts stay uncolored.
- **Swimlanes count at the time of the work** (*changed in 1.3*): counts follow the swimlane the card was in at the moment they are dated by, blocked share is split by time across the swimlanes the card sat in, and a column stay counts whole under one swimlane.
    - A finished card counts under the swimlane it entered the done column in, and a card that moved to another swimlane after it finished stays with the first.
    - A card in progress counts under the swimlane it is in now.
    - A stay in a column, counted whole, counts under the swimlane the card was in when it left the column (a swimlane change made by the exit move itself does not count, and a change during the stay moves the whole stay to the later swimlane).
    - A card dragged straight into done in another swimlane counts as finished in the new swimlane, while its blocked time and its last stay count in the one it left.
    - Work recorded in a swimlane that has since been deleted is left out of the swimlane groups and still counts in the board's numbers.
- Labels and custom fields use each card's current values: their history is not recorded.
- **Parent:** on a board where a card has a parent you can open, **Break down by** offers the parent boards' name for a parent (for example **Initiative**, or **Parent** when they differ) and groups each card by its current parent card, named by the parent's title (`group_by=parent` in the API).
    - An archived parent keeps its own group, labeled "(archived)".
    - Cards with no parent are left out of the parent groups (the breakdown's `excluded`), and so are cards whose parent is on a board you cannot open: initiatives on parent boards you can't open count as **No initiative**, and that parent is never named, counted or listed on its own.
    - `metrics/parents/` lists the parents you can open, which is what the menu offers.

    Under this breakdown the page adds **Cycle time by initiative** (the term follows the parent boards) below the cycle-time chart:

    - One bar per parent, its median cycle time, **slowest first**, with "· 18 finished" after each name. Selecting a name sets the Parent filter to it.
    - A parent with fewer than 5 finished cards shows "Not enough cards (3 of 5)" and no bar.
    - After the five named parents comes **Other · N** (N parents folded into it), and **No initiative** comes last with a hollow dot (the cycle-time `grouping.excluded_percentiles`).

    The **Bottleneck** panel adds one line when most of the cards waiting in the bottleneck column belong to one parent you can open, for example "3 of the 5 waiting cards belong to Mobile offline mode."; it is left out when the largest share is No initiative, Other, or a tie.
- The [Summary view](analytics-summary.md#summary-view) finished counts and average cycle time, and the [dwell time heatmap](#dwell-time-heatmap) rows, still use each card's current swimlane, so for a card that changed swimlane they can differ from the breakdown and the Swimlanes view.

### Bottleneck

The panel names the column the server reports as the bottleneck (the column that is not done and whose queue grew the most across the period, the hatched band of the cumulative flow chart; the first column that is not done (where new work arrives) is never named) and states its numbers in one sentence:

- **Median time:** the 50th percentile of completed time in that column ([dwell](flow-metrics.md#flow-metric-definitions)), as in "Cards spend 6.2 days here". *Changed in 1.3*: "wait" means only the time in a split column's last sub-column, and nothing in a column that [counts it as work](sub-columns.md#last-sub-column-work) ([Work and wait](flow-metrics.md#work-and-wait)).
- **Share of the cycle:** the column's median time divided by the median cycle time, in words ("about half of the whole cycle"). It is a ratio of two medians, worked out in the browser from the numbers the server returns, so it is approximate; it is left out when either median is withheld or the median cycle time is 0.
- **Queue:** cards in the column at the start and end of the period, the column's WIP limit when one is set, and how many cards arrive and leave per week.
- <span class="vb-version" title="Added in 1.3">1.3+</span> **Handoff**, for a column split into sub-columns with cards waiting in its last one (never in a column that counts its last sub-column as work): "5 of the 11 are waiting in Ready for QA, which takes 7.8 cards a week, so the queue is at the handoff." The rate is how many cards leave the column each week (a card leaves a split column from its last sub-column). "So the queue is at the handoff" is added only when the last sub-column holds at least as many cards as each of the others.

**See the N cards** opens the [column drawer](#column-drawer) for that column; **Open on board** goes back to the board.

<span class="vb-version" title="Changed in 1.3">1.3+</span> **Open on board** carries the Analytics **Swimlane**, **Label** and **Parent** filters with it, and each one you have set **replaces** its board counterpart:

- Swimlane replaces the board's lane filter rules with a single "Lane is" rule that names that one swimlane. The rule picks the swimlane itself, not its name, so another swimlane with the same name stays hidden.
- Label replaces the selected labels.
- Parent replaces the board's Parent filter.

All other board filters stay, as does the counterpart of any of the three you have not set. If this replaced a filter you had, the board shows **Board filters replaced** with **Undo**.

With none of the three set, it opens the board as it was. A Summary swimlane name works the same way for its swimlane.

Without a bottleneck the panel says **Too early to say** (no 85th percentile of cycle time yet) or **No bottleneck** (no column's queue grew in the period). Both also cover a board where only the first column's queue grew, since that column is never named.

Column settings show the first column that is not done as a checked, disabled **Not named as the bottleneck** checkbox, so the rule is visible where you edit the column.

### How work flows

One row, left to right, inside a box that scrolls sideways when the panel is narrower than 980px:

- **Connector** before each column: the average cards per week entering it over the range ("avg / wk"; the Throughput tile's "/ week" is a weekly median instead), a bar whose thickness follows that rate, and a one- or two-word note ("started", "move on", "fewer leave"). Connectors are neutral, and warning-colored after the bottleneck.
- **Column box** for each in-progress column, a button that opens the [column drawer](#column-drawer). It shows:
    - the name
    - one square per card in the column now (every card not archived in it, as the column header counts them, including cards that have not started; at most 30 are drawn, then "+N more", and the count beside them stays exact)
    - "N of limit" (plus "M over limit")
    - the median time
    - the queue change over the period ("Queue +7 since Aug 16" or "Queue steady")

    **Squares beyond the WIP limit are hollow**, outlined in the danger color. The bottleneck's box has the warning border.

    <span class="vb-version" title="Added in 1.3">1.3+</span> A column with [sub-columns](sub-columns.md) keeps one box of the same size:

    - Its squares are grouped by sub-column in board order, and a line names each sub-column's count ("Doing 3 · Review 3 · Ready 5").
    - The queue line adds the waiting sub-column's change ("Queue +3 since Nov 1, Ready +4"), so cards queued at the end of a column are visible there.
    - Under its median time a split column adds its work and wait parts, "of which work 3.6d · wait 2.6d" (see [Work and wait](flow-metrics.md#work-and-wait)).
- A final connector, the average number of cards finished per week, each card counted once at its first entry into a done column (a card moved from one done column to another is not counted again).
- A **Done** box with the number of cards finished in the period: every card whose first entry into a done column falls in the selected range, partial weeks included.
    - It uses the same date window as the cycle time, so it can be higher than the Throughput chart, which counts whole weeks only.
    - It can also be higher than the number of cards in the cycle-time chart, because it counts every finished card, including one that went straight to done or has incomplete history; cycle time needs a start, so those cards have no cycle time.

**Where the time goes** sits under the row: one bar, "All cards" (or one bar per group under [Break down by](#break-down-by)), segmented by in-progress column.

- A segment's width is the column's median days, labeled with that number.
- A segment too narrow to hold it drops the number: in both bars it shows on hover and in the segment's accessible name, and the single bar's legend also names it. Under a breakdown the legend names the columns only, because the all-cards medians would contradict the group bars.
- The number printed at the end is the sum of those medians, not the cycle time.
- The panel says how many columns were left out of it for lack of enough finished cards, for example "3 columns without enough data left out"; under a breakdown each group's bar says it for that group.
- The bottleneck's segment is hatched in the warning color. When no median is available yet, the panel says so instead.

A **Chart | Table** switch on the panel changes it to the [dwell time heatmap](#dwell-time-heatmap) table.

### Column drawer

Opens from a column box or from the bottleneck panel's **See the N cards** button, and traps focus until you close it (Escape, the close button, or the backdrop); focus returns to the button that opened it. It shows:

- the column name and "N cards in this column now, limit L" (the same count as the column box)
- three figures: in column against the limit, median time, cards past the 85th percentile of cycle time
- the oldest card expanded with its owner, swimlane and blocked state, its time by column and an **Open card** button
- then the other cards oldest first; five show at first, and **Show N more** reveals the rest

<span class="vb-version" title="Added in 1.3">1.3+</span> Each card's age shows its blocked days beside it when it has any, for example "62.0d, 41.0d blocked"; a card never blocked shows its age alone.

Only cards with an age are listed: cards that have not started, or have missing history, count toward N, and a note says how many are not listed.

<span class="vb-version" title="Added in 1.3">1.3+</span> For a column with sub-columns the drawer adds, under the figures:

- **A line with the median work and median wait time** ("Median work 3.6d, median wait 2.6d, over visits with a sub-column record."). Both are taken over the visits with a record of their sub-column, so on a board with history from before the column had sub-columns they are not parts of the column's median time.
- **An Inside table:** each sub-column, its cards now, its own median time and its queue change over the period, the last row tagged **Wait**. Each sub-column's median is its own, over the visits that spent time there, so the medians need not add up to the column's; a visit that passed a sub-column without stopping is no sample for it.
- **A blocked split,** when the column had blocked time in the range, on a line under the table: "Blocked: 0.8d in work and 0.5d in wait, each counted in the sub-column where it happened."

<span class="vb-version" title="Added in 1.3">1.3+</span> **Per-card split, expand in place and a shareable link**. Under the median work and wait line, a split column's drawer names the visits those figures come from: "Work and wait come from 74 visits to Build that ended in the last 90 days and have a sub-column record. 12 visits without one are left out."

Clicking one of the other cards now expands it in place, rather than opening it on its own. The expanded card shows:

- its time in the column
- its own work and wait there ("Work 7.5d · wait 15.0d", then each sub-column's time and any blocked time in it, never subtracted)
- its transitions (read when you expand it)
- **Open card**

One card is open at a time; Escape collapses it and returns focus to its row, and a second Escape closes the drawer. The oldest card shows the same split.

A card with no sub-column record for its time in the column (history from before the column was split) says so instead of showing zeros, and time with no record is named as such. In a card's own drawer (from an aging dot), **Time per column** shows the same split under each split column.

**Copy link** in the column drawer's header copies a link to this page with the drawer open and the expanded card, if any, plus the period and filters. "Link copied" or "Could not copy the link" shows beside the button. The link has the form `?view=analytics&a_drill=<column>&a_card=<card>`, alongside the other `a_` parameters; nothing else on the URL is copied.

Opening the link waits for the numbers, then opens the drawer:

- The card is looked up only among the cards the drawer lists, so a link never shows a card the viewer cannot open.
- A card that has moved or finished, is outside the filters, is on another board, or is not in the sample of a column with more than 300 aged cards gets one notice, "The linked card is not listed here", with no reason given.
- A column the board no longer has is ignored.

The open drawer and the URL stay in step: closing the drawer, or changing a filter (which closes it), removes the drill from the URL, so switching to Swimlanes and back never reopens a drawer you closed, and going Back to a URL without the drill closes it.

A card's **transitions** list its moves between columns and between sub-columns together, oldest first, from the same history as the card's Comments and history tab.

- A move between columns reads as an arrow, naming the sub-column it landed in ("Up next → Build · Doing"); when it landed past sub-columns it names them ("via Doing, Review, no time spent there").
- A move between sub-columns is indented ("Doing › Review, within Build"), and a reopen reads "Sent back".
- Each row names who moved the card. The newest 100 moves are listed, and a note says how many older ones are not.

### Headline tiles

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

**Medians.** Every median on this page is the nearest-rank 50th percentile: with an even number of values it is the lower of the two middle values (of 6 values, the 3rd), never their average. The `board_medians` field of the older `GET /api/v1/boards/{id}/analytics/` response uses the conventional median, which averages the two middle values, so it can differ from the medians here even over the same visits.

### Flow metrics

<span class="vb-version" title="Added in 1.3">1.3+</span>

Four charts built from the movement log, so you can see how long work takes and where it piles up. Each chart has a one-sentence finding, its definition, and a **Chart | Table** toggle.

They follow the page's [filters](#filters). All dates are in the board's time zone (UTC unless a board admin sets a [board time zone](flow-metrics.md#flow-metric-definitions)), and weekends count.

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
    - <span class="vb-version" title="Added in 1.3">1.3+</span> A dot's label, read on hover and by a screen reader, names the card's blocked days beside its age when it has any, for example "62.0 days in progress, 41.0 days blocked", and "blocked now" when the card is still blocked.
    - A key under the chart shows each gray, orange and red tier that has a dot on screen (under a breakdown the dots take group colors, so no tier key appears) and a "Blocked card" entry for the square.

**Measured from.** <span class="vb-version" title="Added in 1.3">1.3+</span> The **Cycle time** and **WIP age** panels end with a line saying where the clock starts, on every board. With a [commitment point](flow-metrics.md#commitment-point) set it reads "Measured from Doing, the commitment point." and carries the start-gate mark; without one, or when the chosen column was deleted or marked done, it reads "Measured from a card's first move out of the column it was created in." The Lead time view has no such line, because lead time runs from creation.

**Lead time.** The Cycle time chart has a **Cycle time | Lead time** switch beside its **Chart | Table** toggle. Lead time runs from when a card is created to Done. Cycle time starts when work starts.

- Lead time uses the same filters, date range, percentile lines, sample-size rule, breakdown and per-card limit as cycle time, so the switch moves only where the clock starts.
- It also counts a card moved straight from its first column to done, which has no cycle time.
- It is not a headline tile.
- The API returns it as `lead_time` on `metrics/cycle-time` (and the overview's `cycle_time`), and the MCP `board_flow_metrics` tool returns its percentiles.

**Too few cards.** A percentile line appears only with enough cards behind it: the 50th needs 5, the 85th needs 7 and the 95th needs 20. Until then the chart leaves that line out and says so, rather than presenting one card's time as a trend. The throughput median needs five whole weeks.

**What is left out.** A card with missing or broken history (for example, imported without its history) has no cycle time or age, and the chart says how many were left out. It still counts toward throughput once it reaches a done column.

- A card restored from the archive outside the app, by the Django admin or a direct database update, has no record of being restored, so its current stay in a column is not measured and it has no Current dwell, like a card with broken history.
- The MCP [`aging_cards`](../api/mcp.md#aging_cards) tool counts such cards in `excluded_incomplete_history`.
- The dwell heatmap's Age mode says how many it left out under the table, for example "2 cards left out for missing or broken history." (`age_excluded_incomplete_history` in the API).
- The board's Current dwell overlay already counts them in its note ("3 cards with no recorded time in this column left out."), because such a card has no `column_entered_at`, so it needs no new field.

Blocked time is part of cycle time and age, never subtracted, because the wait is real. <span class="vb-version" title="Added in 1.3">1.3+</span> WIP age, the column drawer and Needs attention show a card's blocked days beside its age, so a long age that is mostly blocked reads as such; the age stays the number every percentile, color and ring uses.

**Sub-columns:** [Work and wait](flow-metrics.md#work-and-wait) says how a column split into sub-columns is measured.

**See the cards behind a number.** Click a point or a day, or use the table, to open a drawer with the card's owner and transitions, or the list of cards behind that week or day. From an aging dot the drawer also shows days in progress, the 85th percentile, blocked time, and time per column, counted from when the card's age started so the columns add up to the days in progress. **Open card** opens the card; an archived card has no **Open card**.

**Very large boards.** Every number stays exact: the headline tiles, percentiles, sample sizes, WIP counts and per-week counts are computed from every card. Only what is drawn shrinks.

The page asks for at most 300 cards per list, so a board with thousands of cards in flight transfers far less: on a test board with 1,000 swimlanes and about 12,000 cards, opening the Overview transfers about 0.99 MB of uncompressed JSON in all (the uncapped heatmap alone was about 2.39 MB).

What is drawn:

- **Cumulative flow days.** On a board with many columns over a long range, the chart may draw fewer days than the range holds, always including the first and last, and says so under the chart ("Showing 30 of 366 days"); every figure beside it is computed from all days.
- **Heatmap swimlanes.** The [dwell time heatmap](#dwell-time-heatmap) shows at most 300 swimlanes, so its size does not grow with the number of swimlanes. It keeps the swimlanes with the most stalled cards, then the most red and yellow cells, in board order, and says so above the table ("Showing 300 of 1,000 swimlanes, by most stalled cards and hot cells"). Pick a swimlane in the filter bar to see any other one; **Export CSV** still writes every swimlane.
- **Sub-column medians.** When the board has split columns, they are kept for only the 100 swimlanes with the most stalled cards and hot cells, and a note above the table says so; Export CSV refetches the full set, so it includes every median.
- **Dots.** Cycle time plots a sample of 300 dots and WIP aging a sample of 170 (the per-card work and wait split would otherwise push the Overview past 1 MiB on a board with long card titles), always including the longest cycle times and the oldest work, and say so under the chart ("Showing 300 of 2,430 cards, the longest always included"); their table view lists the same sample.
- **Drawers.** A week's drawer lists its first 300 cards (fewer on a board with very long text, see below) and names how many more there are; a cumulative-flow day's drawer does the same for each column. Both show 20 cards at a time with **Show N more**; and a column drawer names the aged cards the sample left out.

On a board with very long card titles, swimlane names or user names, the charts and lists may show fewer cards than these numbers, so the Overview stays under 1 MiB. The counts stay exact:

- the cycle-time and WIP-aging notes still say how many cards there are in all
- a week's drawer still says how many more cards there are
- the expanded attention list says "Showing N of M cards, picked with cards in progress first"

The full lists are still available from the API without `limit` ([Capped lists](../api/boards.md#flow-metric-limit)).

One case is not held under 1 MiB: on a board with many hundreds of columns the Overview can be larger, because it always keeps every column and its counts rather than leave any out (an accepted limit, see the [size budget](../api/boards.md#flow-metric-overview-budget)).

**Keyboard.** Tab reaches the filters, each chart's toggle, then the aging dots, which are one tab stop: the arrow keys move between cards, column by column and oldest first, Home and End jump to the first and last, and Enter opens the drawer. The table view is the complete keyboard path: every point of every chart is a row there, with a button to open it.

### Page states

- **Loading.** Each region shows a gray skeleton the size of its final panel (a chart panel gets a title, a summary line, the 260px chart and two note lines), the first chart panel says "Loading flow metrics…", and the filters stay usable. The pulse stops under reduced motion. A refetch keeps the previous numbers on screen, dimmed.
- **Nothing has moved yet.** A board with no card movement shows a short explanation, a dimmed example bar labeled as an example, and **Go to board**.
- **Too little data.** The page still renders. The bottleneck panel says "Too early to say" with the reason, and a tile marks its value **Provisional** and says what is withheld and when it appears.
- **Could not load.** The Overview's charts come from one request, so they load, and fail, together: each chart and tile then says it could not load, the page shows **Some panels failed to load.** with **Retry**, and the dwell time heatmap, which has its own request, still draws.
    - When a *refresh* fails after the page has loaded, the charts keep the last numbers, with their period, and the page shows **Could not refresh analytics. The numbers below are from the last load.** with **Retry**.
    - If you had changed Date range, Swimlane, Label or **Break down by** (in the Swimlanes view: Date range, Label or **Group lanes by**), it adds **They do not reflect your latest filter change.**
    - When the last result was empty it says **The message below is from the last load.** instead.
    - If only the dwell time heatmap fails to refresh, its rows stay on screen and the page says they are from the last load, with **Retry**.
- **Busy, too slow or too much history.** *Added in 1.3*. The server computes a limited number of Analytics requests at once.
    - **Busy:** the page waits and retries once on its own, then shows **Analytics is busy right now** with **Retry**.
    - **Too much history:** a board with more history than the server is set up to analyze in one request shows **This board has more history than this server is set up to analyze** and suggests asking your administrator; it is not retried.
    - **Too slow:** a request that runs longer than the server allows (45 seconds by default) is stopped, so a long period on an old board ends with a message rather than a page that never loads. The page shows **This took longer than the server allows** with the next step, and it offers no **Retry**, because the same request would run as long again.

    The history and time messages suggest a shorter period where one would help (the charts and the swimlanes table, which read only the cards active in the period). A chart's day drill-down reads every card on the board whatever the period, and the Summary tab has no period, so those only suggest asking your administrator. Administrators: see [Analytics limits](../administration/limits.md#analytics-limits).
- **No cards match these filters.** The message names the active swimlane, label and period, with one removable chip per filter. **Show last 90 days** appears when the period is shorter than 90 days, and **Clear all filters** resets the date range, swimlane and label, including a choice you made after the result on screen was loaded. It does not predict how many cards a wider filter would match.

### Dwell time heatmap

Swimlanes are rows and active columns are columns. Each cell shows the average days cards spent in that column during the selected period.

<span class="vb-version" title="Added in 1.3">1.3+</span> In **Current** mode, select a value (click, or Tab to it and press Enter) to open the [column drawer](#column-drawer) for its column, narrowed to that row's swimlane:

- It lists the cards the value averages, those in that swimlane and column now, oldest first.
- Its title names both ("Review · Customer A") over "N cards in this swimlane and column now".
- Because the WIP limit, median time and column split are the whole column's, a swimlane's drawer leaves them out; open the column from the flow row for those.
- On a column large enough to be sampled, the drawer says the swimlane may have more cards than listed.
- A swimlane's drawer has no shareable link.

A cell with no value (a dash or **No cards**), a done column, and every cell in **In period** mode are plain text, because the drawer would list cards the figure did not count.

#### Done column exclusion

Columns marked `is_done = true` are excluded from dwell-time calculations and hidden from the heatmap, because time in a done column is post-completion idle time. The API response lists the excluded column names in `done_columns`, and a footer note reads "N done column(s) not shown".

<a id="velocity-column"></a>

#### Days first to last move column

The rightmost column, **Days first to last move** (labeled **Velocity** before 1.3), shows per swimlane the average `deal_velocity_days`, the number of days from a card's first movement ever to its most recent movement, for cards whose most recent movement falls in the selected period.

It counts cards whether or not they reached a done column, so it is not cycle time. A card that has only been created, and never moved, is left out rather than counted as 0 days (*changed in 1.3*). A dash (`—`) means no velocity data for that swimlane.

#### Color-coding

Cells are colored from each column's effective stale threshold *(1.3+, #2913: the column's own days, else the board's `staleness_threshold_days`; a never-stale column is not colored)* and the board's `stale_warning_pct`. The warning boundary is `threshold * stale_warning_pct / 100`, the share of the threshold a card has used.

*Changed in 1.3:* the heatmap has two colored tiers, each with a glyph and a word beside the days so color is never the only signal:

- **Near** (`◆`, at the warning boundary, in the warning color)
- **Stale** (`▲`, at the column's threshold, in the red color), for example `16.0d Stale`

A cell under the warning boundary is not colored and carries no word. The legend reads "Near: at 50% of the column's threshold", "Stale: at the column's threshold" and "Never stale: a column with no threshold is not colored"; Near is left out when the warning band is off.

Each column heading shows a clock and its threshold (*Stale 14d*, or *Never stale* with no clock), and both modes use today's thresholds. **Edit column thresholds** (board admins) sits at the right of the panel header, beside the Chart | Table switch (Table view only).

When a threshold for a shown column changed inside the date range, a card with an info icon and a dashed border lists one sentence per change, such as "Commit's threshold changed from the board default to 14 days on Mar 3, inside this date range."

- The newest change comes first, at most three show, then "and N more".
- It ends with "Every cell is colored with today's thresholds, including weeks before the change. The days themselves are unchanged."

A column with no card in any swimlane reads **No cards** in Current mode. CSV export keeps raw days.

- With the defaults (7 days, 50%), the boundary is 3.5 days. With 75%, it is 5.25 days.
- A value of `0` turns the Near band off, so cells are uncolored until the threshold.
- The card [aging tint](card-history.md#card-aging-tint) uses the same boundary.
- A cell turns red only when its unrounded average reaches the threshold: an average of 6.96 days shows as `7.0d` but stays uncolored against a 7-day threshold when the Near band is off, or when it begins at the threshold, and yellow otherwise (*changed in 1.3*). At a threshold of `0` (accepted by the API, blocked in the settings UI) the red tier also counts the threshold as 1 day, so an average of 0.96 days shows as `1.0d` and stays uncolored (*fixed in 1.3*).
- The yellow boundary compares the unrounded average the same way: with a 14-day threshold at 50%, an average of 6.96 days shows as `7.0d` but stays uncolored (*changed in 1.3*). A threshold of `0` counts as 1 day for the colors.

!!! note "Changed in 1.2"
    The boundary is the share of the threshold used, as the setting says. A board on any value other than the default 50% has its yellow band in a different place than before 1.2.

| Color | Marker | Condition |
|---|---|---|
| None | none | Average dwell time is below the warning boundary (uncolored since 1.3) |
| Yellow | ◆ Near | Average is at or above the warning boundary but below the full threshold |
| Red | ▲ Stale | Average is at or above the column's stale threshold (outlier / bottleneck) |
| Grey / dash | none | No data for that swimlane-column combination |

Color is never the only signal: each colored cell shows its marker next to the value, the word ("Near" or "Stale") is printed after the value, and a legend below the heatmap maps each marker and color to its level.

!!! tip
    Both `staleness_threshold_days` and `stale_warning_pct` are configurable per board in the board settings modal, and each column can set its own days or never go stale ([Stale card thresholds](board-settings.md#stale-card-thresholds)). Changes recolor the heatmap on the next analytics load.

The heatmap follows the page's [filters](#filters): its period is the filter bar's date range, and the swimlane and label filters are sent with the request.

### Table modes: Current vs In period

The heatmap is the **Table** view of [How work flows](#how-work-flows). A button pair above it toggles its mode. The choice persists per board in localStorage (`board:{boardId}:analytics-view-mode`) and defaults to **Current**.

| Mode | What the table shows | Use it to |
|---|---|---|
| **Current** | Average time (days) cards have currently been sitting in each column | Find current bottlenecks |
| **In period** | Average time cards that **left** a column during the selected period spent there | View historical time in each column over the filter bar's date range |

**Yes, but:**

- **Current:** it is a snapshot of in-flight work. High values mean cards blocked or idle right now.
- **In period:** each stay counts at its full length. It reflects historical flow efficiency, not current queue depth.

Neither mode measures [throughput](flow-metrics.md#flow-metric-definitions) (cards finished per period); both measure dwell time.

- In **In period** each cell shows under its average how many stays are behind it (for example "5 stays"; a card that visits a column twice is two stays), and columns with no stay in the period show a dash (`—`).
- The Near and Stale thresholds apply to both modes, using the same per-column thresholds as they are today.
- *(1.3+)* The response's `threshold_changes` lists up to three changes to the board default or a not-done column's threshold inside the range, newest first, with `threshold_changes_total` counting them all.

### Needs attention

Under **Why is it stuck?**, next to the block reasons, one list shows each card that:

- is blocked now,
- has been in its current column longer than that column's stale threshold *(1.3+; swimlane moves and reorders do not reset this, leaving and re-entering the column does)*, or
- is older than the 85th percentile of cycle time.

Which cards are held back or counted differently:

- A card [waiting until a date](blocked-cards.md#waiting-until) is left out until that date, unless an active blocking relation blocks it. <span class="vb-version" title="Added in 1.3">1.3+</span> When any are left out, a neutral line under the list says how many, for example "3 waiting cards not shown" (the API's `waiting_excluded`); nothing shows when none are. The heatmap colors and time in column still include a waiting card.
- A card with no movement history, such as an imported one, counts days without movement from when it was created.
- A [planned child](child-cards.md#planned-children) is never listed as stalled while it is planned, and once released it counts days without movement from its release if that is later than its last move, the same rule as the Stale flag on the board. It can still be listed as blocked.

A card appears once; cards in progress come first, by age, then the rest by days without movement. Select a row, with the mouse or the keyboard, to open the card.

**Each row** shows the title, then <span class="vb-version" title="Added in 1.3">1.3+</span> the card's owner ("Unassigned" when nobody owns it), its column, swimlane and reason, with its age in days on the right: red past the 85th percentile, orange otherwise.

- <span class="vb-version" title="Added in 1.3">1.3+</span> A stalled card's reason reads, for example, "14.2 days in Review, stale after 14 days"; the figures are to one decimal, as elsewhere on this page; a card with no column age shows "no movement for N days" instead.
- <span class="vb-version" title="Added in 1.3">1.3+</span> A card in progress that has spent time blocked shows its blocked days under its age in neutral text, for example "62.0d" over "41.0d blocked", so the red or orange stays the age's; a card that was never blocked, or has no age, shows the number alone.
- A [manually blocked](blocked-cards.md) card names its block's reason, as in "blocked: waiting on security review", after any other reasons so a long one does not hide them; the line is cut to fit the row, and hovering it or opening the card shows it in full.
- A card blocked only by another card shows just "blocked".

**Long lists:** five rows show at first; **All N cards** expands the list in place, 25 per page (on a very large board it reads **Show first 300 cards**). On a very large board the page loads only the first 300 cards in this order, so a long-unmoved card that is not in progress can be left out before a younger one that is; the expanded list then says, above the rows, "Showing 300 of N cards, picked with cards in progress first" *(new in 1.3)*.

- **Default threshold:** each column's effective stale threshold (1.3+), else the board's `staleness_threshold_days`.
- **Override:** none. Each item uses its column's effective threshold. The `stalled_days` query parameter applies only to the analytics endpoint's own stalled list, not to this list or to the heatmap coloring.
- **Filters:** the list follows the page's [filters](#filters); it is built from `GET /api/v1/boards/{id}/metrics/attention/`.
- **Excluded:** archived cards and cards in done columns, since they are no longer in flight and flagging them would mislead.
- **Sort and group:** <span class="vb-version" title="Added in 1.3">1.3+</span> with two or more cards, two controls appear:
    - **Sort:** offers **Default order** (cards in progress first, oldest first), **Oldest first** and **Newest first**, by the age the row shows.
    - **Group by:** offers **None**, **Column**, **Swimlane** and **Owner**, each group headed by its name and card count (cards nobody owns are grouped as **Unassigned**). Groups come in the order of their first card under the chosen sort.
    - Two swimlanes or owners with the same name stay separate groups, numbered as in "Backend (1)" and "Backend (2)" in an order the sort does not change (swimlanes in board order, matching the Lane filter).
    - Both re-arrange the cards already listed, on this list only: they do not change which cards are listed or the order other views use, and on a capped list they arrange the cards shown, not the full set, and the "Showing 300 of N cards" line appears even before the list is expanded.
    - Each change goes back to the first page. The choice resets when you leave the page.

### Why cards get blocked

<span class="vb-version" title="Added in 1.3">1.3+</span>

Under **Why is it stuck?**, **Why cards get blocked** ranks the reasons cards were [manually blocked](blocked-cards.md) during the selected period, longest first:

- **Each reason:** the days it cost, the number of blocks, and a red bar sized against the longest reason. A footnote says which column most blocks started in. At most ten reasons show.
    - The subtitle reads "Every blocked day had the same reason" when there is one reason, "One reason accounts for more than half of all blocked time" when the top reason is 50% or more of blocked days, and "One reason accounts for nearly half of all blocked time" from 40% up to 50%. Otherwise it names the period.
    - Reasons that differ only in capitals or spacing count as one.

A block counts for the part of it inside the period. When nothing was blocked in the period the panel stays in place and says so, so the layout does not shift. Times under a day show in hours.

**Open, archived and relation blocks:**

- A block that is still open counts up to now; on a card that is archived it stops at the archive, and if the card is restored it counts up to now again, archived period included.
- Blocks by another card (relations) are not timed.

**Done columns:**

- **A block never counts while the card is in a done column** (*changed in 1.3*), even if nobody unblocked the card. If the card is reopened while still blocked, the block counts again from the reopen, and a block set on a card in a done column counts from when the card leaves it.
- Moving between two done columns does not end the time in done.
- The card stays marked blocked on the board until you unblock it.
- The **Total blocked time** in the [card detail](blocked-cards.md) leaves nothing out, so for a card that spent part of a block in a done column it can be more than Analytics counts.
- Done columns are read as they are marked now, so marking a column done takes the time cards spent blocked in it out of past periods too.
- When a card is in a done column now and no recorded move says when it got there, the time that cannot be placed outside done counts nothing, except a closed block set outside a done column, which keeps its own start and end.
- The same rule applies to the Blocked time tile, blocked share, WIP age's blocked days, the Analytics API and the MCP analytics tools.

**Deleted cards:**

- A deleted card's finished blocks still count up to their unblock, and their reasons still appear, although its movements are not in the heatmap; a block that was still open when the card was deleted is left out, reason included.
- **Deleting a card can raise a past figure:** leaving out the time in done needs the card's moves, so a deleted card's finished block counts from its start to its unblock again, even if the card spent part of it in a done column.

<a id="exclude-external-blocks"></a>

### Exclude external blocks

<span class="vb-version" title="Added in 1.3">1.3+</span>

A block someone marked **External** in the [card detail](blocked-cards.md#internal-or-external-blocks), such as a customer being acquired, can sit for months and fill the blocked numbers with time your team cannot act on. Turn on **Exclude external blocks** on the filter bar to leave those blocks out:

- The Blocked time tile, **Why cards get blocked**, blocked share on the Swimlanes view and the blocked days beside WIP age count only Internal and uncategorized blocks.
- **Needs attention** no longer lists a card as blocked because of an External block alone. A card that is also stalled or past the 85th percentile is still listed for that, and a card another card blocks (relations) is still listed as blocked.
- Elapsed age and cycle time do not change: blocked time is reported beside them, never subtracted.
- The card stays blocked on the board, and the count of cards blocked now still includes it.

The option is off by default, so every board reads as before. It is kept in the URL (`a_ext=1`), so a copied link keeps it, and **Clear all filters** turns it off.

In the API it is `exclude_external_blocks=true` on `metrics/*` and on the heatmap's `analytics` endpoint. Uncategorized and Internal blocks always count. With the option on and nothing left to list, **Why cards get blocked** says that no Internal or uncategorized block reasons were recorded in the period and that External blocks are excluded.

### Empty states

Every empty state names the next action, except **Needs attention** with nothing to list, which is good news and says so. When no block overlapped the period, **Why cards get blocked** stays on the page and says no blocked reasons were recorded, and that marking a card blocked with a reason on the board fills it. The other panels say how to get data into them (move cards between columns) or how to widen the view (a longer Date range, or **Clear all filters**).

### Empty period

When the selected window has no movement data at all (a new board, or a period before any activity), the view shows an informational message instead of an empty heatmap. Widen the period or add some card movements.

<a id="known-limits-on-old-boards"></a>

### Known limits

While an analytics view is loading, other requests to the server can respond more slowly. This applies to boards of any age and is more noticeable on large ones.

The limits below show on a board with about three years of history and 12k active cards. They were measured with `ANALYTICS_MAX_CONCURRENT=1` on `daphne`.

- **Drill-down memory.** One cumulative-flow day drill-down (`?date=`) peaked at about 676-720 MB of process memory before 1.3 cut what it holds (#2962), which has not been measured again on that runner. The chart's default backend memory limit is `1Gi` for this reason. See [Backend memory and CPU sizing](../administration/sizing.md#backend-memory-and-cpu-sizing).
- **Overview and cumulative flow are refused.** A board that old holds more movements than `ANALYTICS_MAX_MOVEMENTS` (150000 by default), so the Overview and the cumulative flow chart without a date return `422 analytics_too_large`. This is by design: the limit protects the backend from running out of memory. See [Analytics limits](../administration/limits.md#analytics-limits).

### CSV export

Click **Export CSV**, at the right of the filter bar, to download the heatmap data for spreadsheets: the rows of the mode last chosen, in a file named `analytics-{mode}-{days}d.csv`. The button is visible only to **admin** and **site_admin** users. While the export downloads, it reads **Exporting…**.

The file includes:

- all active columns, the velocity column, and a stalled card count per swimlane (the stalled count follows the same planned-child rule as Needs attention)
- <span class="vb-version" title="Added in 1.3">1.3+</span> for each column split into sub-columns, two more columns, "(Build, work days)" and "(Build, wait days)", the mean work and wait time from the Table view; they come after every other column, so a script that reads the file by position keeps working
- after those, one column per sub-column, "(Build, Doing, median days)", the Table view's [per-sub-column medians](flow-metrics.md#work-and-wait), empty where the median is withheld; a board with no sub-columns gets the same file as before

The heatmap data loads on demand (*changed in 1.3*): only when you open the **How work flows** Table view or click **Export CSV**, so the Overview does not wait for it. Names in the export are quoted where needed, and a name that starts with `=`, `+`, `-` or `@` gets an apostrophe in front so a spreadsheet does not run it as a formula, the same as the board CSV export (before 1.3 those characters were removed).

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
