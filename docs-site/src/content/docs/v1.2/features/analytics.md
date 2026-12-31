---
title: "Analytics & Summary <span style=\"background:#dbeafe;color:#1d4ed8;font-size:11px;font-weight:700;padding:2px 8px;border-radius:10px;vertical-align:middle;letter-spacing:0.3px;\">BETA</span>"
lastUpdated: false
---

Two extra views turn your board's movement history into bottleneck and velocity data, for anyone checking pipeline health rather than moving individual cards. Switch to them with the toolbar toggle: **Board**, **Summary**, **Analytics**.

:::caution[Done columns must be marked before analytics data is accurate]
The dwell-time heatmap excludes columns that are marked as done. If your "Done" or "Released" column is not marked, closed work continues to accumulate dwell cycles and distorts the heatmap.

To mark a column as done: **Board → Column header overflow menu → Edit → "Mark as done column" checkbox**.

The Summary view's velocity counts also rely on this flag — only movements into marked-done columns are counted as completed work. See [Board Setup](/v1.2/getting-started/board-setup/) for a step-by-step walkthrough.
:::

## Summary view

Shows a table of all swimlanes with:

- Total card count with an inline proportional bar
- **7-day velocity** — cards that moved into any column marked `is_done = true` in the last 7 days
- **30-day velocity** — same over 30 days

Columns are marked as done in the **Edit Column** modal ("Mark as done column" checkbox). Multiple done columns are supported — for example, boards with both a "Done" and a "Released" column will count movements into either as completed. See [Board & Cards — Columns](/v1.2/features/board/#columns).

Useful for a quick health check across all active pipelines.

> **Added in 1.1**

The summary response includes an `extension_panels` field (always an empty list in the OSS edition). Enterprise extensions can register additional panels here.

> **Added in 1.2** (#1770)

The Summary tab renders `stats` and `table` panels below the swimlane table. See the [extension panel payload](/v1.2/api/boards/#extension-panel-payload) for the shape. With no extensions registered, the Summary tab looks the same as before.

> **Changed in 1.2** (#1826)

Each panel declares the lowest board role that may see it. A member below that role does not get the panel, and a panel that declares nothing is shown to board admins only. See [panel visibility by role](/v1.2/api/boards/#panel-visibility-by-role).

**API:** `GET /api/v1/boards/{id}/summary/`

## Analytics view

Shows time-in-stage data derived from `CardMovement` records.

### Dwell time heatmap

The heatmap is pinned at the top of the analytics panel and remains visible at all times. The stalled cards list scrolls independently below it, separated by an engraved divider.

The heatmap table has swimlanes as rows and active columns as columns. Each cell shows the average number of days cards spent in that stage during the selected period.

#### Done column exclusion

Columns marked `is_done = true` are excluded from dwell-time calculations and hidden from the heatmap. Time spent in a done column is post-completion idle time and would distort the data if included. The API response includes a `done_columns` field listing the excluded column names, and a footer note below the heatmap reads "N done column(s) not shown".

#### Velocity column

The rightmost column of the heatmap shows **Velocity** per swimlane. This is the average `deal_velocity_days` value — the number of days between a card's first and last movement within the selected period. A dash (`—`) appears when there is no velocity data for a swimlane.

#### Color-coding

Cells are color-coded based on the board's `staleness_threshold_days` setting and its `stale_warning_pct` percentage. The warning boundary is `threshold * stale_warning_pct / 100`, the share of the threshold a card has used. With the defaults of 7 days and 50%, the warning boundary is 3.5 days. With 75%, it is 5.25 days. A value of `0` turns the yellow band off, so cells are green until the threshold. The card [aging tint](/v1.2/features/card-history/#card-aging-tint) uses the same boundary.

:::note[Changed in 1.2 (#1841)]
Before 1.2 the boundary was computed as `threshold * (1 - stale_warning_pct / 100)`, the inverse of what the setting says. Boards on the default 50% are unaffected. Boards with any other value see the yellow band move.
:::

| Color | Marker | Condition |
|---|---|---|
| Green | ● OK | Average dwell time is below the warning boundary |
| Yellow | ◆ Warning | Average is at or above the warning boundary but below the full threshold |
| Red | ▲ High | Average is at or above `staleness_threshold_days` (outlier / bottleneck) |
| Grey / dash | none | No data for that swimlane-column combination |

The level is never conveyed by color alone: each colored cell shows its marker next to the value, screen readers announce the level text ("OK", "Warning", "High") after the value, and a legend below the heatmap maps each marker and color to its level.

:::tip
Both `staleness_threshold_days` and `stale_warning_pct` are configurable per board in the board settings modal. Adjusting them changes the heatmap coloring immediately on the next analytics load.
:::

### Period toggle

Switch between **7 days**, **30 days**, and **90 days** to control which card movements are included in the calculation. The period toggle only appears in **Throughput** mode (see [View mode: Age vs Throughput](#view-mode-age-vs-throughput) below) — **Age** mode always reflects the current moment, so there's no period to pick.

### Dwell time and archived cards

Analytics includes archived cards as part of the historical record. When a card is archived, its dwell time in the most recent stage is calculated using the **archive timestamp** as the exit time — not the current date. This means archived cards accurately reflect how long they were actively worked on, and dwell times stop accumulating at the moment of archiving.

Active cards continue to accumulate dwell time in their current stage until they move again.

Dwell-time calculations use only `movement_type = move` events. Archive and restore events are excluded so that archiving a card does not distort the time-in-stage figures for surrounding cards.

### Stalled cards

Below the heatmap, a paginated table (25 rows per page) lists cards that haven't moved in more than the effective stalled-days threshold — **Swimlane**, **Card** (title), and **Days Stalled**. A count badge on the section header (e.g. "3 cards stalled") shows the total.

Click any row to open the card detail panel directly — no need to go back to the board view first.

The default threshold is the board's `staleness_threshold_days` setting. You can override it for a single request by passing the `stalled_days` query parameter — this affects only the stalled cards list and does not change the heatmap coloring.

Archived cards and cards in done columns are excluded from stalled card detection — they are no longer in-flight and flagging them as stalled would be misleading.

### Empty period

When the selected time window contains no movement data at all (for example, a newly created board or a period before the board had any activity), the analytics view shows an informational message rather than an empty heatmap. Widen the period or add some card movements to populate the view.

### View mode: Age vs Throughput

The heatmap has two display modes, toggled by a button pair in the analytics toolbar:

| Mode | What the heatmap shows |
|---|---|
| **Age** | Average time (days) cards have currently been sitting in each stage — a snapshot of in-flight work. High values indicate cards that are blocked or accumulating idle time right now. |
| **Throughput** | Average time cards that **exited** a stage during the selected period spent in that stage before moving on. Reflects historical flow efficiency rather than current queue depth. |

The active mode is persisted per-board in localStorage (`board:{boardId}:analytics-view-mode`) and defaults to **Age**.

When **Throughput** mode is active, the column footer row shows the number of cards that contributed to each average (e.g. "5 cards"). Stages that had zero throughput in the period show a dash (`—`). The color thresholds (green/yellow/red) apply to both modes using the same `staleness_threshold_days` setting.

Use **Age** when you want to find current bottlenecks. Use **Throughput** when you want to compare historical flow efficiency across periods.

### CSV export

Click **Export CSV** to download the heatmap data as a comma-separated file for use in spreadsheets. The export includes all active columns, the velocity column, and a stalled card count per swimlane. A swimlane or column name that contains a comma, a quote or a line break is quoted, and a name that starts with `=`, `+`, `-`, `@`, a tab or a carriage return gets a `'` in front so a spreadsheet reads it as text. The export button is only visible to **admin** and **site_admin** users.

### API reference

**API:** `GET /api/v1/boards/{id}/analytics/?days=30`

| Parameter | Type | Default | Constraint |
|---|---|---|---|
| `days` | integer | `30` | `1`–`365`. Returns `400` if non-integer or out of range. |
| `stalled_days` | integer | Board's `staleness_threshold_days` | Optional override, `1`–`90`. Returns `400` if non-integer or out of range. When omitted, the board setting is used. |

The response includes two threshold fields:

| Field | Meaning |
|---|---|
| `staleness_threshold_days` | The board's configured threshold, used for heatmap cell coloring. Always reflects the board setting regardless of any `stalled_days` override. |
| `stalled_threshold_days` | The effective threshold used for the stalled cards list. Equals the board setting by default, or the `stalled_days` query parameter value when provided. |
| `stale_warning_pct` | The board's warning percentage (0--100). Controls the yellow/green boundary in the heatmap. |
| `done_columns` | List of column names excluded from the heatmap because they are marked as done. |
