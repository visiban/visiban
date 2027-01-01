# Know what each flow number measures

Mark your done columns first, then read every flow number against the definitions here.

**Why it matters:** The same card gives the same number on every chart, in every API response and in every agent answer, and each number leaves something out.

**Done columns:** a card finishes the first time it enters a column marked done. To set it, open the column header's **`⋮`** menu → **Column settings…** → **Completion** → check **Count as completed** → **Save**.

<a id="done-columns"></a>

!!! warning "Deleting a done column changes past analytics"
    Done columns are read as they are now, not as they were. Deleting a done column takes the cards finished in it out of throughput, cycle time, lead time, the Summary view's finished counts and cumulative flow for every past period, including periods you have already reported on. Unmarking a column as done has the same effect as deleting it.

    The column delete confirmation says so for a done column *(new in 1.3)*; the delete is not refused.

    To keep past figures, keep the column. Moving its cards to another done column first does not keep their dates: each would count as finished on the day of that move.

## Flow metric definitions

Every chart, API response and MCP tool uses these. The [flow metric definitions](../development/flow-metric-definitions.md) specification has the full rules, including reopened cards, missing history, percentiles and time zones.

| Metric | Definition |
|---|---|
| **Lead time** | the time from when a card was created to its first entry into a done column. A card created in a done column has no lead time. |
| **Cycle time** | the time from a card's first move out of the column it was created in, to a column that is not done, until its first entry into a done column. A card created in a done column, or moved straight from its first column to done, has no cycle time. |
| **Dwell time** | how long a card stayed in one column, from entering it to leaving it, or until now if it is still there. Moving to another swimlane does not end a stay. Archiving ends it, and restoring starts a new one. |
| **Age** | how long an in-progress card has been in progress: the time since it first moved out of the column it was created in, or since it last left a done column, whichever is later. |
| **Throughput** | the number of cards whose first entry into a done column falls in a period. |
| **WIP** | the number of cards, not archived, currently in each column that is not done. |
| **Forecast** | the finished cards of past whole days, replayed at random many times, to show when a number of cards was finished, or how many were finished by a date, in 50, 85 and 95% of the runs. |
| **Cumulative flow** | for each day, the number of cards in each column at the end of that day. On a very wide, long board the Overview may send and draw fewer, evenly spaced days (the first and last always stay) so the response stays under 1 MiB (except on a board whose columns alone fill it; see the [size budget](../api/board-flow-metrics.md#flow-metric-overview-budget)); the chart says "Showing N of M days". |
| **Blocked time** | the time cards spent blocked, reported as its own metric: total, per column and per reason. It is never subtracted from lead time, cycle time, dwell time or age. A block does not count while the card is in a done column: it counts again from a reopen, and a block set on a card in done counts from when the card leaves. |
| **Needs attention** | the cards, not archived and not in a done column, that are blocked, have been in progress longer than the 85th percentile of cycle time, or have been in their current column longer than that column's stale threshold. A card waiting until a date (#1842) is left out until that date, unless an active blocking relation blocks it. |

**Yes, but:** under **Needs attention**, a planned child is never stalled, and a released one is measured from the later of its release and its column entry (else its last move, else its creation).

### Commitment point

<span class="vb-version" title="Added in 1.3">1.3+</span> A board admin can choose the column where cycle time starts, in **Board Settings** → **Rules & limits** → **Flow metrics** (or search **Find a setting** for "commitment point").

- With one set, a card starts its cycle when it first reaches that column or any later column that is not done, and age follows.
- A card created in that column starts at once; a card that reaches done without passing it has no cycle time.
- Boards without one keep the definitions above.

On a board with one, the charts and the API quote these instead:

- **Cycle time (commitment point):** the time from a card's first entry into the board's commitment column, or a column after it that is not done, until its first entry into a done column. A card that reaches a done column first has no cycle time.
- **Age (commitment point):** how long an in-progress card has been in progress: the time since it first entered the board's commitment column or a column after it, or since it last left a done column, whichever is later.

The board's **in progress** count (the toolbar's "· N in progress" and the commitment point explanation) is positional: it counts the cards that are in a not-done column at or after the commitment point right now.

A card that reached the point and was later moved back to an earlier column is not in that count, although its age in analytics keeps running from its first entry (age counts from the first entry, or the last exit from a done column). So the board's count can be lower than the number of cards analytics is still aging.

This is by design: the board answers "what is in progress now", analytics answers "how long since it started".

Changing the commitment point re-measures the board's past, the same way marking a column done does. Every change is recorded (who, when, and the old and new column), but no screen shows that history yet.

- **Import or duplication:** a board created this way starts with a change record for its starting commitment point (and for every other audited setting the file set), attributed to whoever imported it (not labeled as an import or a duplicate), including each lane's limit enforcement.
- **Losing the column:** deleting the commitment column, marking it done, or moving it to another board in the Django admin re-measures history the same way, and writes a change record from the old column to none on the board it leaves. That happens once: deleting or moving a column that was already marked done writes nothing more.
- **Un-marking done:** the commitment point counts again without writing a new record, so the history shows the loss but not the restoration.

On the board, a thin blue bar in the gap left of the commitment column marks it on every row, and a start-gate glyph after the column's name opens a short explanation with the number of cards in progress past it (see [Columns](board-columns.md#board-columns)). That count is positional: it counts the cards that are now in the commitment column or a later column that is not done. Age also counts a card that reached the point and then moved back to an earlier column, so the two can differ.

On desktop, the board toolbar's count ("29 cards · 3 lanes") is followed by **"· N in progress"** (with the same glyph before it) while a commitment point is set; N is the same number the explanation gives. It shows only while no quick filter is on, text filters do not change it, and it is not shown when no point is set.

On a phone:

- The count appears under the toolbar's quick filters and again on the commitment column's line.
- The commitment column's chip in the column row carries the glyph and a thin blue bar, and its name is read as "Discovery, 10 cards, commitment point".
- While that column is showing, the line under the chips ends with **Clock starts here**; tap it for the same explanation in a sheet from the bottom of the screen.

Analytics says which rule a board uses: the cycle time and age panels show "Measured from {column}, the commitment point." when one is set, and "Measured from a card's first move out of the column it was created in." when none is (or when the chosen column was deleted or marked done).

**Planned children.** A [planned child](planned-children.md#planned-children) waits for its parent on purpose, so the time it spends planned is not measured as flow. It still counts in WIP, because WIP counts cards, not time.

- **While planned:** it has no dwell time, in **Current** or **In period**, and no age, so it is never stalled, never older than the 85th percentile of cycle time, and never listed by the MCP `aging_cards` tool.
- **Once released:** it is measured from its release. A stay in a column that began earlier counts from the release, and a stay that ended before it does not count.
- **Blocks, the one exception:** a blocked planned child is still listed under Needs attention as blocked, because a block is a fact about the card, not a clock.
- **Lead time and cycle time** are unchanged: they run from creation and from the cycle start whatever the card's planned state.
- **Sub-columns:** the same clip applies to each sub-column's time, so a sub-column the child left before its release has no sample from that visit; the sub-column card counts and blocked time still include it, as WIP and the column's blocked time do.

**Board time zone.** By default every day and ISO week on the Analytics tab is a UTC date, so for a team far from UTC a card finished late in the afternoon can land on the next day. A board admin can set the board's time zone in **Board Settings** → **Rules & limits** → **Flow metrics** (or search **Find a setting** for "time zone").

- Throughput days and weeks, cumulative-flow days, the date range, a day's drill-down and "today" then follow that zone, for everyone who opens the board and for the MCP flow tools; the footnote under the charts names it.
- Durations (cycle time, age, dwell) are elapsed time and do not change, and neither does the rolling window a "Last N days" range samples.
- Changing the zone re-buckets the board's past; no card data changes.
- It is separate from the instance time zone, which decides when a card is overdue.

"Created" in lead time means the card's creation movement, the first history row that places it in a column. A card with no creation movement, for example one imported without its history, starts at its `created_at` instead. The two can differ for an imported card.

## Work and wait

<span class="vb-version" title="Added in 1.3">1.3+</span>

In a column split into [sub-columns](breaking-work-down.md), **wait** is the time cards spend in its last sub-column: done with this step and not yet taken by the next. The other sub-columns are **work**. A board admin can [count the last one as work too](sub-columns.md#last-sub-column-work); that column then has no wait. Time in a whole column is its **median time**, never "wait", so the two words do not overlap.

**How the split is worked out.** The median time of a column and the medians of its work and wait cannot be added: each is the middle of a different ordering. So Analytics splits the median time by a share instead:

- The server adds up the wait and the total time of the visits that ended in the period and have a sub-column record, and the wait's share of that total times the median is the wait part; the rest is the work part. The two parts always add up to the median time.
- They are left out while the median is (fewer than 5 visits), while fewer than 5 visits have a sub-column record (so a column split last week does not show a split from one card). They are also left out on a column with no sub-columns.
- Visits that have no sub-column record, from before the column was split or before 1.3, are left out of the share but still count in the median time; `split_sample_size` says how many visits the share is over.
- Work time includes blocked time, as everywhere else.

Where Analytics shows it:

- **How work flows, Diagram view:** a split column's box adds "of which work 3.6d · wait 2.6d" under its median time, and its squares are grouped by sub-column.
- **Where the time goes:** the wait part of a split column's segment is **dotted** in the column's own color. Dotted always means wait, hatched always means the bottleneck, and hollow squares always mean over the WIP limit.

    Each segment's hover text and the bar's screen-reader label carry the numbers, and the legend adds a dotted entry. **What is wait?** under the bar opens a short definition with a link here. Under **Break down by** the per-group bars are not split, because the groups' medians carry no share.
- **Cycle time tile:** "Of a typical card's time, 3.1d is waiting": the median cycle time times the wait's share of the finished cards' cycle time. A card that spent time in a split column with no sub-column record is left out of that share, and the sentence needs 5 cards left.
- **Bottleneck:** a split bottleneck names its handoff (see [Bottleneck](analytics-bottlenecks.md#bottleneck)).
- **Table view (heatmap):** a split column's cell shows "work 3.5d · wait 2d" under its mean, the mean work and wait time of the stays with a sub-column record. On a board with history from before the split these need not add up to the cell's mean, which counts every stay.
    - Click the column's name to open it into one column per sub-column: each swimlane's median time there, with its number of stays (In period) or cards (Current), in place of the work and wait line.
    - In Current mode the count is the cards now in the column that have spent time in that sub-column, not the cards in it now.
    - As in the column drawer, a median needs at least 5 and reads "—" below that, the medians need not add up to the column's average, and they carry no heatmap color.
- **CSV export:** see [CSV export](analytics-heatmap.md#csv-export).

A column with no sub-columns reads exactly as before, and a board with none shows no dots, no legend entry and no **What is wait?**.

**Work and wait in columns with sub-columns.** In a column with [sub-columns](sub-columns.md), the sub-columns before the last count as work time and the last one counts as wait time, unless the column [counts its last sub-column as work](sub-columns.md#last-sub-column-work). Changing that setting also changes past reports, because the split is worked out from the recorded history each time.

The split comes from the recorded gate history: the sub-column a card entered in, then every gate passed or reopened while it stayed. A card reopened from the last sub-column goes back to work time, and a card that leaves with gates still open stops waiting when it leaves.

The API reports the split as additive fields, and no existing number changes:

- each cycle-time sample carries `wait_days` (its time in the last sub-column of columns with sub-columns, 0 when it crossed none or when those columns count it as work) and `work_days` (`value_days` minus `wait_days`);
- each dwell column carries `work_percentiles` and `wait_percentiles`, null for a column with no sub-columns, and for every column when the filters select no cards.
- Each work-in-progress age sample's `dwell_by_column` entry for a split column carries the card's own `work_days`, `wait_days`, `unrecorded_days` and `sub_columns`, over its age window:
    - `work_days` and `wait_days` are null when none of its time there has a sub-column record
    - a sub-column in which the card had no time and no blocked time has no row in `sub_columns` (the totals still count every sub-column)
    - `time_by_sub_column` is added when `sub_columns` names a part by position alone and that name differs from the recorded one: the same time by the sub-column the card's movement recorded, or null when it cannot be named
- each heatmap swimlane carries `throughput_wait_avg_days_per_column` (In period) and `age_wait_avg_days_per_column` (Age), keyed only by columns with sub-columns.
    - Beside them, `throughput_work_avg_days_per_column` and `age_work_avg_days_per_column` hold the work means of the same visits, so a work mean plus its wait mean is the mean of the visits with a sub-column record.
    - It also carries `sub_columns`, `throughput_sub_column_medians` and `age_sub_column_medians`, each swimlane's [per-sub-column medians](../api/board-analytics.md#get-apiv1boardsidanalytics).
    - A request with `limit` (the Table view's) keeps those medians on at most 100 swimlane rows, the ones its row cut ranks first, so the web table can show no medians on a lane of a very large board that Export CSV, which sends no `limit`, still lists.
- Each dwell column carries `wait_share`, `work_part_days`, `wait_part_days` and `split_sample_size`, and the cycle-time response carries `wait_share` and `wait_part_days`; see [Work and wait](#work-and-wait). All are null on a column (or board) with no sub-columns;
- Each dwell column with sub-columns carries `sub_columns`, one entry per current sub-column in board order:
    - `current_count`: cards in it now, as the board's sub-column counts read them
    - `start_count` and `end_count`: cards in it at cumulative flow's first and last count, null when the range has no whole day yet
    - `sample_size` and `percentiles` of the time closed visits spent there
    - `blocked_days`: its blocked time in the range

    A column with no sub-columns has no `sub_columns` key, so a board with no sub-columns gets the same response as before. The spans and counts come from the gate history the dwell load already reads, with no extra query, however long that history is; `blocked_days` uses the block rows the Overview's blocked section already reads.

**Cumulative flow does not split by sub-column**. A board with three columns of three sub-columns each would need nine more bands on one color ramp, too close to tell apart, and the question a split would answer (is work queuing at the end of a column?) is already answered by the sub-column counts on the flow row and in the column drawer. A column with sub-columns stays one band.

Cycle-time samples carry the same two fields: `wait_days` is 0 and `work_days` equals `value_days` when the card crossed no column with sub-columns. The gate history is read for the board's cards and is not limited to the selected date range, so its load grows with the board's gate-transition history.

Time a card spends archived inside a cycle counts as work time: only visits are split into work and wait, and archiving closes the visit, so an archived span is never wait. This is a known simplification.

Work time here includes blocked time, so `work_days` plus `wait_days` is always the sample's `value_days`. Blocked time is never subtracted: it counts in the sub-column where it happened, so a block while the card sat in the column's last sub-column is wait (work, when the column counts it as work). A block in an earlier sub-column is work, as every other measure keeps it.

It stays its own metric too (**Blocked time** above): each sub-column's `blocked_days` reports it, and the column drawer says, for example, "Blocked: 0.8d in work and 0.5d in wait, each counted in the sub-column where it happened."

**Visits from before gate recording are left out** of the per-sub-column numbers. A visit whose entering move predates 1.3 or came before the column had sub-columns, with no gate change during it, has no record of which sub-column the card was in.

- It adds nothing to `sub_columns` but `current_count`.
- It is left out of the column's `work_percentiles` and `wait_percentiles` and of the heatmap's wait means (`throughput_wait_avg_days_per_column`, `age_wait_avg_days_per_column`).
- It still counts in the column's own dwell time and in the heatmap's dwell means, so on a board with such history a wait mean and its dwell mean cover different visits and are not a subtraction pair.
- A cycle-time sample counts its time as work, and the cycle-time wait share leaves that card out.

Counting it in the first sub-column would make that sub-column's median the whole column's time on every upgraded board.

A card created directly in a column with sub-columns records the sub-column it starts in (the first), so that visit counts as recorded like a move into the column. Cards created that way before 1.3 are not rewritten: history is append-only, so such a visit with no gate change stays left out.

Which sub-column is "last" is read from the column as it is now. Each recorded gate change names the sub-column the card landed in, so time follows that sub-column through a later edit of the column. If the column gains a sub-column after it, or its sub-columns are reordered, time a card spent there counts as work once it is no longer last.

Two positions have no sub-column on record and are judged by their place in today's column instead:

- a card that entered a column at its first sub-column, until its first gate change
- history recorded before 1.3, until the visit's first gate change

For those, an edit that adds, removes or reorders sub-columns after the history was written can move time between work and wait. A gate changed while a card moves to another swimlane inside the column counts from that move, and a restored card picks up in the sub-column it was archived in.

For a card that entered at the first sub-column, the card's own time split takes the sub-column name its movement recorded, until its first gate change. Totals and column figures still go by position. The split reads "sub-column not known" when no current sub-column has the recorded name.

## Dwell time and archived cards

Analytics includes archived cards as part of the historical record.

- **Archived card:** dwell time in its most recent column uses the **archive timestamp** as the exit time, not the current date. Dwell stops accumulating when the card is archived.
- **Active card:** keeps accumulating dwell time in its current column until it moves again.
- **Archive and restore events:** archiving ends a stay and restoring starts a new one, so the archived period is not counted as time in the column, in either mode.
- **Swimlane moves:** moving a card to another swimlane does not end its stay, in either mode.

> **Changed in 1.3** — **Current** and **In period** (the [table modes](analytics-heatmap.md#table-modes-current-vs-in-period)) follow the [flow metric definitions](../development/flow-metric-definitions.md): a stay that began long before the selected period counts, and a column deleted and recreated under the same name does not inherit the old column's history, done flag or blocked time.

## Terminology

A few labels look alike but measure different things:

- **Finished (7d) and Finished (30d)** on the Summary view are cards finished in the last 7 and 30 days, a throughput count. The API fields `velocity_7d` and `velocity_30d` keep their names. The API also returns `done_30d`, the same value as `velocity_30d`.
- **Days first to last move** in the dwell heatmap is `deal_velocity_days`: days from a card's first movement to its latest movement. It is not a flow metric. The API field keeps its name, and the **Export CSV** header stays `Velocity (days)` so scripts that read the file by column name keep working.
- **`aging_cards`** in the MCP server compares a card's current dwell with the column's completed-dwell percentile. It is not the **WIP age** chart, which ages whole in-progress cards against cycle time.

**Go deeper:** [Analytics view](analytics.md) and [Summary view](analytics-summary.md).
