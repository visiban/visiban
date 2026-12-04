# Check every swimlane at a glance

<a id="summary-view"></a>

Open **Summary** in the toolbar toggle for a health check across all swimlanes: card counts, finished cards and blocked cards. **Beta.**

**Why it matters:** It shows which pipelines are finishing work without opening each one.

## What the table shows

One row per swimlane, with:

- the total card count and an inline proportional bar
- **Finished (30d):** the same over 30 days
- **Finished (7d):** cards that first entered a column marked `is_done = true` in the last 7 days, archived since or not. A card counts once, even if it later moves between done columns or is reopened.
- **Blocked** *(1.3+)*: how many active cards in the swimlane (not in a done column) are [blocked](blocked-cards.md) right now, manually or by a relation

Mark columns as done in the **Edit Column** modal ("Mark as done column"). Multiple done columns are supported: a board with both "Done" and "Released" counts the first entry into either as completion. See [Lay out the board: Columns](board.md#columns).

> **Changed in 1.3** — the **Finished (7d)** and **Finished (30d)** columns count cards by first completion, not moves into done columns. `avg_cycle_days` in the API is the mean [cycle time](flow-metrics.md#flow-metric-definitions), so it starts at a card's first move out of its creation column rather than at its creation.

**API:** `GET /api/v1/boards/{id}/summary/`

## Extension panels

<span class="vb-version" title="Added in 1.1">1.1+</span>

The summary response includes an `extension_panels` field (always an empty list in the OSS edition). Enterprise extensions can register additional panels here.

**Panels on the Summary tab <span class="vb-version" title="Added in 1.2">1.2+</span>.** The Summary tab renders `stats` and `table` panels below the swimlane table. See the [extension panel payload](../api/boards.md#extension-panel-payload) for the shape. With no extensions registered, the tab shows no panels.

> **Changed in 1.2** — each panel declares the lowest board role that may see it. A member below that role does not get the panel, and a panel that declares nothing is shown to board admins only. See [panel visibility by role](../api/boards.md#panel-visibility-by-role).

**Go deeper:** [Flow metrics](flow-metrics.md) for how a card counts as finished, and the [Analytics view](analytics.md).
