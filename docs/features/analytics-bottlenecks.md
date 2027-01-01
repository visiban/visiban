# Find where cards are stuck

Break results down, find the bottleneck and open a column for detail.

Part of [Analytics](analytics.md).

Read the two warnings on [Analytics](analytics.md) first: finished counts and flow charts are wrong unless done columns are marked, and deleting a done column changes past analytics.

Medians here are the nearest-rank 50th percentile: see [how medians are counted](analytics-flow-charts.md#headline-tiles).

## Break down by

<span class="vb-version" title="Added in 1.3">1.3+</span>

**Break down by** in the filter bar colors the flow charts by group. Pick **None** (the default), **Swimlane**, **Label**, or any dropdown or checkbox card custom field. With **None** the page is unchanged.

- A **legend** under the filter bar names each group with its color. Select a group to isolate it: its marks stay at full strength and the rest fade to 20%.

    Select it again to show every group. Changing the breakdown clears the isolation.
- **Where the time goes** shows one bar per group, on one scale, so the longest bar is the slowest group.
- **Throughput** bars stack by group. **WIP age** marks and **Cycle time** dots take the group color; aging marks keep the ring (past the 85th percentile) and the square (blocked).
- Each chart's summary says what the color means, and its table view has a group column, so color is never the only cue. **Cumulative flow** does not change.
- Up to five groups get a color. With more, the five largest are shown and the rest collapse into a neutral **Other**.
- **Labels:** a card with several labels is counted once in each, so the group numbers can add up to more than the board's.
- **Custom fields:** cards with no value for the field are in no group.
- **Cycle time by a card field:** under a dropdown or checkbox field the page adds **Cycle time by** followed by the field's name (for example **Cycle time by Class**) below the cycle-time chart:
    - One bar per choice, its median cycle time, **slowest first**, with "· 18 finished" after each name. A checkbox reads **Yes** and **No**. The names are plain text, not filters.
    - A choice with fewer than 5 finished cards shows "Not enough cards (3 of 5)" and no bar.
    - **Other · N** (the choices past the five largest) comes next, and **No value** comes last with a hollow dot, for finished cards with no value. It is left out when there are none.
- When no card in the view has a value to break down by, a status line replaces the legend ("No cards in this view have a swimlane to break down by.", or the same for label or the field) and the charts stay uncolored.
- **Swimlanes count at the time of the work**: counts follow the swimlane the card was in at the moment they are dated by. Blocked share is split by time across the swimlanes the card sat in, and a column stay counts whole under one swimlane.
    - A finished card counts under the swimlane it entered the done column in, and a card that moved to another swimlane after it finished stays with the first.
    - A card in progress counts under the swimlane it is in now.
    - A stay in a column, counted whole, counts under the swimlane the card was in when it left the column. A swimlane change made by the exit move itself does not count, and a change during the stay moves the whole stay to the later swimlane.
    - A card dragged straight into done in another swimlane counts as finished in the new swimlane, while its blocked time and its last stay count in the one it left.
    - Work recorded in a swimlane that has since been deleted is left out of the swimlane groups and still counts in the board's numbers.
- Labels and custom fields use each card's current values: their history is not recorded.
- **Parent:** on a board where a card has a parent you can open, **Break down by** offers the parent boards' name for a parent (for example **Initiative**, or **Parent** when they differ) and groups each card by its current parent card, named by the parent's title (`group_by=parent` in the API).
    - An archived parent keeps its own group, labeled "(archived)".
    - Cards with no parent are left out of the parent groups (the breakdown's `excluded`). So are cards whose parent is on a board you cannot open: initiatives on parent boards you can't open count as **No initiative**, and that parent is never named, counted or listed on its own.
    - `metrics/parents/` lists the parents you can open, which is what the menu offers.

    Under this breakdown the page adds **Cycle time by initiative** (the term follows the parent boards) below the cycle-time chart:

    - One bar per parent, its median cycle time, **slowest first**, with "· 18 finished" after each name. Selecting a name sets the Parent filter to it.
    - A parent with fewer than 5 finished cards shows "Not enough cards (3 of 5)" and no bar.
    - After the five named parents comes **Other · N** (N parents folded into it), and **No initiative** comes last with a hollow dot (the cycle-time `grouping.excluded_percentiles`).

    The **Bottleneck** panel adds one line when most of the cards waiting in the bottleneck column belong to one parent you can open, for example "3 of the 5 waiting cards belong to Mobile offline mode." The line is left out when the largest share is No initiative, Other, or a tie.
- The [Summary view](analytics-summary.md#summary-view) finished counts and average cycle time, and the [dwell time heatmap](analytics-heatmap.md#dwell-time-heatmap) rows, still use each card's current swimlane, so for a card that changed swimlane they can differ from the breakdown and the Swimlanes view.

## Bottleneck

The panel names the column the server reports as the bottleneck and states its numbers in one sentence. The bottleneck is the column that is not done and whose queue grew the most across the period (the hatched band of the cumulative flow chart); the first column that is not done (where new work arrives) is never named. The sentence is one of:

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

## How work flows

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
    - It can also be higher than the number of cards in the cycle-time chart, because it counts every finished card, including one that went straight to done or has incomplete history. Cycle time needs a start, so those cards have no cycle time.

**Where the time goes** sits under the row: one bar, "All cards" (or one bar per group under [Break down by](#break-down-by)), segmented by in-progress column.

- A segment's width is the column's median days, labeled with that number.
- A segment too narrow to hold it drops the number: in both bars it shows on hover and in the segment's accessible name, and the single bar's legend also names it. Under a breakdown the legend names the columns only, because the all-cards medians would contradict the group bars.
- The number printed at the end is the sum of those medians, not the cycle time.
- The panel says how many columns were left out of it for lack of enough finished cards, for example "3 columns without enough data left out"; under a breakdown each group's bar says it for that group.
- The bottleneck's segment is hatched in the warning color. When no median is available yet, the panel says so instead.

A **Chart | Table** switch on the panel changes it to the [dwell time heatmap](analytics-heatmap.md#dwell-time-heatmap) table.

## Column drawer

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

Before a card's first move between sub-columns, the card's split names the sub-column the move into the column recorded, even if sub-columns have been reordered since. Time reads "sub-column not known" when that sub-column was removed or renamed, or when no name was recorded. Work and wait totals do not change: they follow the sub-column's position.

**Copy link** in the column drawer's header copies a link to this page with the drawer open and the expanded card, if any, plus the period and filters. "Link copied" or "Could not copy the link" shows beside the button. The link has the form `?view=analytics&a_drill=<column>&a_card=<card>`, alongside the other `a_` parameters; nothing else on the URL is copied.

Opening the link waits for the numbers, then opens the drawer:

- The card is looked up only among the cards the drawer lists, so a link never shows a card the viewer cannot open.
- A card that has moved or finished, is outside the filters, is on another board, or is not in the sample of a column with more than 300 aged cards gets one notice: "The linked card is not listed here". No reason is given.
- A column the board no longer has is ignored.

The open drawer and the URL stay in step: closing the drawer, or changing a filter (which closes it), removes the drill from the URL. So switching to Swimlanes and back never reopens a drawer you closed, and going Back to a URL without the drill closes it.

A card's **transitions** list its moves between columns and between sub-columns together, oldest first, from the same history as the card's Comments and history tab.

- A move between columns reads as an arrow, naming the sub-column it landed in ("Up next → Build · Doing"); when it landed past sub-columns it gives their positions ("via sub-column 1, sub-column 2, no time spent there"). A move recorded without the sub-column's name gives its position too ("Up next → Build · sub-column 2").
- A move between sub-columns is indented ("sub-column 1 › Review, within Build"), and a reopen reads "Sent back". A change made by editing the column's sub-columns is not a person's move, so it reads as card history words it: "Now in Review in Build (column edited)".
- A position is the one the sub-column had at the time of the move. Only the sub-column a card entered has a recorded name, so the drawer never names the others from the column as it is today, which may have been reordered or renamed since.
- Each row names who moved the card. On a column-edit row, the name is whoever edited the column. The newest 100 moves are listed, and a note says how many older ones are not.
