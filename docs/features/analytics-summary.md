# Check every swimlane at a glance

<a id="summary-view"></a>

Open **Summary** in the toolbar toggle for a health check across all swimlanes: card counts, finished cards and blocked cards.

**Why it matters:** It shows which pipelines are finishing work without opening each one.

## Summary widgets

<span class="vb-version" title="Added in 1.3">1.3+</span>

Above the swimlane table, the Summary tab shows the board's **Summary widgets**: small tables of a total, average, lowest, highest or count of cards, broken down by column, by swimlane or by the choices of a dropdown field. A board admin sets them up in **Board settings → Summary widgets**; see [Computed values: Summary widgets](computed-values.md#summary-widgets) for what each one counts.

- **Who sees them:** every board member, viewers included. Admins also get **Edit widgets**, and on a board with no widgets yet, a short note with **Add a widget**.

    Members and viewers see nothing in that case. Public share links do not show them.
- **While a board filter is on:** a notice above the widgets says how many cards are shown out of the total, and that the swimlane table below counts every card.
    - Each widget is marked **of shown** (it counts only the shown cards) or **whole board** (it ignores the filter).
    - **Clear filter** in the notice clears the filter panel, the Show chips and search, keeps lane filters, and offers **Undo**.
    - On a board with more than 1,000 shown and 1,000 hidden cards, widgets that follow the filter are not shown until the filter is cleared; whole-board widgets still are.
- **If they fail to load:** one notice with **Retry** replaces the widgets; the swimlane table is unaffected.
- **When a widget is removed** by another admin, or loses the field it used, Summary names it for a few seconds.

## What the table shows

<span class="vb-version" title="Added in 1.3">1.3+</span> Select a swimlane's name (click, or Tab to it and press Enter) to open the board narrowed to that swimlane, with a "Lane is" lane filter you can clear from the Filter panel. It picks that swimlane, not every swimlane with the same name.

One row per swimlane, with:

- the total card count and an inline proportional bar
- **Finished (30d):** the same over 30 days
- **Finished (7d):** cards that first entered a column marked `is_done = true` in the last 7 days, archived since or not. A card counts once, even if it later moves between done columns or is reopened.
- **Blocked** *(1.3+)*: how many active cards in the swimlane (not in a done column) are [blocked](blocked-cards.md) right now, manually or by a relation

Mark columns as done in the column's **Column settings… › Completion** section (**Count as completed**). Multiple done columns are supported: a board with both "Done" and "Released" counts the first entry into either as completion. See [Lay out the board: Columns](board-columns.md#columns).

> **Changed in 1.3** — the **Finished (7d)** and **Finished (30d)** columns count cards by first completion, not moves into done columns. `avg_cycle_days` in the API is the mean [cycle time](flow-metrics.md#flow-metric-definitions), so it starts at a card's first move out of its creation column rather than at its creation.

**API:** `GET /api/v1/boards/{id}/summary/`

## Extension panels

<span class="vb-version" title="Added in 1.1">1.1+</span>

The summary response includes an `extension_panels` field (always an empty list in the OSS edition). Enterprise extensions can register additional panels here.

**Panels on the Summary tab <span class="vb-version" title="Added in 1.2">1.2+</span>.** The Summary tab renders `stats`, `table` and (1.3+) `series` line-chart panels below the swimlane table.

A chart has a text summary and a Chart | Table switch; on narrow screens its series are named in the legend under it rather than beside the lines. See the [extension panel payload](../api/board-analytics.md#extension-panel-payload) for the shape. With no extensions registered, the tab shows no panels.

> **Changed in 1.2** — each panel declares the lowest board role that may see it. A member below that role does not get the panel, and a panel that declares nothing is shown to board admins only. See [panel visibility by role](../api/board-analytics.md#panel-visibility-by-role).

**Go deeper:** [Flow metrics](flow-metrics.md) for how a card counts as finished, and the [Analytics view](analytics.md).
