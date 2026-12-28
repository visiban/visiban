# Read the dwell time heatmap and export it

See how long cards sit in each column, and take the data out as CSV.

Part of [Analytics](analytics.md).

Medians here are the nearest-rank 50th percentile: see [how medians are counted](analytics-flow-charts.md#headline-tiles).

## Dwell time heatmap

Swimlanes are rows and active columns are columns. Each cell shows the average days cards spent in that column during the selected period.

<span class="vb-version" title="Added in 1.3">1.3+</span> In **Current** mode, select a value (click, or Tab to it and press Enter) to open the [column drawer](analytics-bottlenecks.md#column-drawer) for its column, narrowed to that row's swimlane:

- It lists the cards the value averages, those in that swimlane and column now, oldest first.
- Its title names both ("Review · Customer A") over "N cards in this swimlane and column now".
- Because the WIP limit, median time and column split are the whole column's, a swimlane's drawer leaves them out; open the column from the flow row for those.
- On a column large enough to be sampled, the drawer says the swimlane may have more cards than listed.
- A swimlane's drawer has no shareable link.

A cell with no value (a dash or **No cards**), a done column, and every cell in **In period** mode are plain text, because the drawer would list cards the figure did not count.

### Done column exclusion

Columns marked `is_done = true` are excluded from dwell-time calculations and hidden from the heatmap, because time in a done column is post-completion idle time. The API response lists the excluded column names in `done_columns`, and a footer note reads "N done column(s) not shown".

<a id="velocity-column"></a>

### Days first to last move column

The rightmost column, **Days first to last move**, shows per swimlane the average `deal_velocity_days`, the number of days from a card's first movement ever to its most recent movement, for cards whose most recent movement falls in the selected period.

It counts cards whether or not they reached a done column, so it is not cycle time. A card that has only been created, and never moved, is left out rather than counted as 0 days (*changed in 1.3*). A dash (`—`) means no velocity data for that swimlane.

### Color-coding

**Changed in 1.3:** this section describes the 1.3 coloring: per-column thresholds, the two tiers, and how averages round against them.

Cells are colored from each column's effective stale threshold (the column's own days, else the board's `staleness_threshold_days`; a never-stale column is not colored) and the board's `stale_warning_pct`. The warning boundary is `threshold * stale_warning_pct / 100`, the share of the threshold a card has used.

The heatmap has two colored tiers, each with a glyph and a word beside the days so color is never the only signal:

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
- A cell turns red only when its unrounded average reaches the threshold: an average of 6.96 days shows as `7.0d`. Against a 7-day threshold it stays uncolored when the Near band is off, or when that band begins at the threshold, and turns yellow otherwise. At a threshold of `0` (accepted by the API, blocked in the settings UI) the red tier also counts the threshold as 1 day, so an average of 0.96 days shows as `1.0d` and stays uncolored.
- The yellow boundary compares the unrounded average the same way: with a 14-day threshold at 50%, an average of 6.96 days shows as `7.0d` but stays uncolored. A threshold of `0` counts as 1 day for the colors.

!!! note "Changed in 1.2"
    The boundary is the share of the threshold used, as the setting says. It was inverted before, so a board on a value other than the default 50% sees its yellow band move; see [1.2 behavior changes](../administration/upgrade/1.2-behavior.md).

| Color | Marker | Condition |
|---|---|---|
| None | none | Average dwell time is below the warning boundary |
| Yellow | ◆ Near | Average is at or above the warning boundary but below the full threshold |
| Red | ▲ Stale | Average is at or above the column's stale threshold (outlier / bottleneck) |
| Grey / dash | none | No data for that swimlane-column combination |

Color is never the only signal: each colored cell shows its marker next to the value, the word ("Near" or "Stale") is printed after the value, and a legend below the heatmap maps each marker and color to its level.

!!! tip
    Both `staleness_threshold_days` and `stale_warning_pct` are configurable per board in the board settings modal, and each column can set its own days or never go stale ([Stale card thresholds](board-settings.md#stale-card-thresholds)). Changes recolor the heatmap on the next analytics load.

The heatmap follows the page's [filters](analytics-views.md#filters): its period is the filter bar's date range, and the swimlane and label filters are sent with the request.

## Table modes: Current vs In period

The heatmap is the **Table** view of [How work flows](analytics-bottlenecks.md#how-work-flows). A button pair above it toggles its mode. The choice persists per board in localStorage (`board:{boardId}:analytics-view-mode`) and defaults to **Current**.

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

## CSV export

Click **Export CSV**, at the right of the filter bar, to download the heatmap data for spreadsheets: the rows of the mode last chosen, in a file named `analytics-{mode}-{days}d.csv`. The button is visible only to **admin** and **site_admin** users. While the export downloads, it reads **Exporting…**.

The file includes:

- all active columns, the velocity column, and a stalled card count per swimlane (the stalled count follows the same planned-child rule as Needs attention)
- <span class="vb-version" title="Added in 1.3">1.3+</span> for each column split into sub-columns, two more columns, "(Build, work days)" and "(Build, wait days)", the mean work and wait time from the Table view. They come after every other column, so a script that reads the file by position keeps working
- after those, one column per sub-column, "(Build, Doing, median days)", the Table view's [per-sub-column medians](flow-metrics.md#work-and-wait), empty where the median is withheld; a board with no sub-columns gets the same file as before

The heatmap data loads on demand (*changed in 1.3*): only when you open the **How work flows** Table view or click **Export CSV**, so the Overview does not wait for it. Names in the export are quoted where needed, and a name that starts with `=`, `+`, `-` or `@` gets an apostrophe in front so a spreadsheet does not run it as a formula, the same as the board CSV export.
