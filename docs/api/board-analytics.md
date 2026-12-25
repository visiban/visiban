# Board summary, analytics and movements

Read a board's summary, analytics and card movement history.

**Why it matters:** these reads are what dashboards and reports are built on, and some panels are limited by role.

## `GET /api/v1/boards/{id}/summary/`
Board health summary: per-swimlane card counts, stage distribution, and velocity. Uses a fixed number of queries regardless of board size. *Changed in 1.3* (#448): velocity and cycle time replay the history of the cards that entered a done column in the last 30 days, so the cost grows with recent completions rather than with the board's whole history (before, this was SQL aggregates only).

**Errors:** besides `404` for a board you cannot access, `503` `analytics_busy` (with `Retry-After: 10`), `503` `analytics_timeout` (no `Retry-After`) and `422` `analytics_too_large`. *Added in 1.3* (#2428). See [Analytics refusals](index.md#analytics-refusals-analytics_busy-analytics_timeout-analytics_too_large).

**Response shape:**

```json
{
  "swimlanes": [
    {
      "id": 1,
      "name": "Acme Corp",
      "color": "#3B82F6",
      "total_cards": 5,
      "active_cards": 3,
      "done_30d": 4,
      "avg_cycle_days": 6.5,
      "stage_distribution": { "Backlog": 2, "In Progress": 3, "Done": 0 },
      "velocity_7d": 1,
      "velocity_30d": 4,
      "blocked_cards": 1
    }
  ],
  "extension_panels": []
}
```

| Field | Type | Description |
|---|---|---|
| `id`, `name`, `color` | — | Swimlane identifier, name, and color |
| `total_cards` | integer | Total active (non-archived) cards in this swimlane |
| `active_cards` | integer | Cards in this swimlane that are not in a done column |
| `done_30d` | integer | Cards whose first entry into a done column fell in the last 30 days, archived since or not |
| `avg_cycle_days` | float\|null | Mean [cycle time](../adr/0014-flow-metric-definitions.md) in days of the cards whose first entry into a done column fell in the last 30 days; `null` if there are none |
| `stage_distribution` | object | Card count per column for this swimlane (all columns, including zero counts) |
| `velocity_7d` | integer | Cards whose first entry into a done column fell in the last 7 days, archived since or not (counts cards, not moves; *changed in 1.3*, #448) |
| `velocity_30d` | integer | The same over the last 30 days |
| `blocked_cards` | integer | Active cards in this swimlane that are blocked now, manually or by an active `blocks` relation (*Added in 1.3*) |
| `extension_panels` | array | `[]` in OSS |

**Yes, but:**

- **`avg_cycle_days`:**
    - The value is rounded to one decimal.
    - *Changed in 1.3*: it measures cycle time, not lead time, and includes cards archived since.
- **`done_30d`:**
    - It is the same value as `velocity_30d`.
    - *Changed in 1.3*: it counts cards rather than moves, and includes cards archived since.
- **`blocked_cards`:**
    - Active cards are those not archived and not in a done column, the cards `active_cards` counts.
    - Blocked means the card's [`is_blocked`](cards.md#block-and-unblock-since-13).
    - It is counted in the same grouped query as the per-column card counts behind `stage_distribution`, so it adds no query.
- **`extension_panels`:**
    - It holds panels registered through the `ANALYTICS_EXTENSIONS` hook, limited to those whose `min_role` the caller meets (see [Panel visibility by role](#panel-visibility-by-role)).
    - The web UI renders them in the Summary tab below the swimlane table.
    - See [Extension panel payload](#extension-panel-payload).

### Extension panel payload

> **Added in 1.2** (#1770)

Each `extension_panels` entry comes from an `ANALYTICS_EXTENSIONS` callable (`boards/hooks.py`), normalized by the API encoder: tuples become lists, date, time and UUID values become strings, and `Decimal` values become numbers. The web UI renders three panel types, `stats`, `table` and (since 1.3) `series`.

The shape is a public contract: existing types only gain optional fields, and an incompatible shape gets a new `type` name. There is no version field.

| Field | Required | Rule |
|---|---|---|
| `id` | yes | String, 1-100 characters, unique per response (the first valid panel with an id wins; a later duplicate is skipped, but renders if the earlier one was malformed) |
| `title` | yes | String, 1-120 characters |
| `type` | yes, to render | `"stats"`, `"table"` or `"series"` |
| `description` | no | String, up to 500 characters |
| `data` | yes | Shape depends on `type`, below |

**Yes, but:**

- **`type`:** a panel with a missing or unknown `type` (including legacy `{id, title, data}` panels) is returned by the API but has no renderer and is skipped.

`stats` data: `{"items": [{"label": ..., "value": ..., "hint": ...}]}`

- 1-24 items; `label` is a string of 1-80 characters; `value` is a string of up to 200 characters, a finite number, or `null` (rendered as `—`); `hint` is an optional string of up to 200 characters.

`table` data: `{"columns": [{"key": ..., "label": ..., "align": ...}], "rows": [{...}]}`

- 1-12 columns; `key` is a string of 1-64 characters, unique within the panel, and not `__proto__`, `constructor` or `prototype` (a panel using one of those keys is skipped); `label` is a string of 1-80 characters; `align` is `"left"` (default) or `"right"`.
- 0-200 rows. Each row is an object keyed by column `key`; every cell is a string of up to 200 characters, a finite number, or `null`.

    A missing key renders as `null`. Zero rows renders `No data.`

`series` data (a line chart; added in 1.3, #1774): `{"labels": [...], "series": [{"label": ..., "values": [...]}]}`

- 1-60 `labels`, each a string of 1-40 characters, naming the points left to right (dates, weeks or any text). They are shared by every series.
- 1-4 `series`; each `label` is a string of 1-80 characters. `values` has exactly one entry per label, in the same order, each a finite number with an absolute value of at most 1e15, or `null` (a gap in the line, shown as `—` in the table). A `values` array of a different length skips the panel.
- The web UI draws every series in the chart hue, told apart by dash pattern and mark shape in payload order, with a legend, and a direct label at each line's last point when the chart is at least 360px wide (on narrower screens the legend alone names the series). It also gives a text summary and a Chart | Table switch, so the same numbers are available as a table. No color, dash, shape or axis setting comes from the payload.

Rendering rules:

- At most 20 panels are rendered; extras are skipped. Unknown fields are ignored at every level.
- A `null` optional field (`description`, `hint`, `align`) is treated as absent, so a Python `None` is fine; omitting the key is still preferred.
- Any other violation (wrong type, a value over a limit, `NaN` or infinity, a boolean or object cell) skips the whole panel. Panels are never truncated.

    Skipped panels log one browser console warning that names the panel id (or its index when the id is missing, empty, not a string, or over 100 characters) and the reason, never the title or data. Panels over the 20-panel cap log a single summary warning.

- The backend also validates each panel before responding: a panel that is not an object, or that contains `NaN`, infinity or a value that cannot be serialized to JSON (including a string with a lone surrogate) is dropped by the API. The server logs a warning that names the callable and the exception type, but never the panel contents or exception text. A bad panel therefore does not fail the summary response. The frontend skips any panel that still breaks the rules above.
- Panels supply text and numbers only. Every string renders as plain text: there is no HTML, Markdown, link, class, color, or style support. A URL in a string is shown as text, not as a link.

Example:

```json
{
  "id": "delivery-risk",
  "title": "Delivery risk",
  "type": "stats",
  "data": { "items": [{ "label": "Blocked cards", "value": 4, "hint": "since Monday" }] }
}
```

A `series` panel:

```json
{
  "id": "risk-trend",
  "title": "Blocked cards per week",
  "type": "series",
  "data": {
    "labels": ["Nov 3", "Nov 10", "Nov 17"],
    "series": [
      { "label": "Blocked", "values": [4, 6, 3] },
      { "label": "Forecast", "values": [null, null, 5] }
    ]
  }
}
```

### Panel visibility by role

> **Changed in 1.2** (#1826)

The summary goes to every member who can read the board, viewers included, so each `ANALYTICS_EXTENSIONS` callable sets a `min_role` attribute naming the lowest board role that may see its panel:

```python
def delivery_risk(board, request):
    return {"id": "delivery-risk", "title": "Delivery risk", "type": "stats", "data": {...}}

delivery_risk.min_role = "viewer"
ANALYTICS_EXTENSIONS.append(delivery_risk)
```

| `min_role` | Panel is shown to |
|---|---|
| `"viewer"` | Every member who can read the board |
| `"collaborator"` | Collaborators, members, admins |
| `"member"` | Members and admins |
| `"admin"` | Board admins, including the owner |
| `"site_admin"` | Users with all-content access only |

- The summary resolves the caller's board role the way it authorizes the request (all-content access, then owner, then explicit membership, then the nearest group membership) and drops every panel above that role **before calling any panel**. A dropped panel's callable is never invoked.
- **Fail closed:** a callable with no `min_role` (or `None`) is admin-only, and so is one with an invalid value (unknown, miscased or not a string), which also logs a server warning naming the callable. Panels registered before 1.2 are therefore admin-only until their author sets `min_role`.
- A callable class can set `min_role` as a class attribute. For a bound method, set it on the function in the class body; a bound method object does not accept new attributes.
- A panel can still narrow its output by checking `request.user`, but needn't gate access itself.
- A dropped panel leaves no trace: it is absent from `extension_panels`, as if none were registered.

---

## `GET /api/v1/boards/{id}/analytics/`
Time-in-column heatmap derived from `CardMovement` records.

**Errors:** besides `400` for a bad query parameter, `404` for a board you cannot access, `503` `analytics_busy` (with `Retry-After: 10`), `503` `analytics_timeout` (no `Retry-After`) and `422` `analytics_too_large`. *Added in 1.3*.

With a window over 90 days (`days`, or a `from_date`/`to_date` range) and no `swimlane_id`, `label_id` or `parent_id`, the movements dated inside the range are counted first, and a request whose in-range movements alone exceed `ANALYTICS_MAX_MOVEMENTS` (for example `days=365` on a board with years of busy history) is refused `422` `analytics_too_large` before its history is read. See [Analytics refusals](index.md#analytics-refusals-analytics_busy-analytics_timeout-analytics_too_large).

**Query parameters:**

| Parameter | Type | Default | Constraint |
|---|---|---|---|
| `days` | integer | `30` | Must be a positive integer (`≥ 1`, `≤ 365`) |
| `from_date` | date (`YYYY-MM-DD`) | 90 days ending at `to_date` | First day of the range, inclusive (*Added in 1.3*) |
| `to_date` | date (`YYYY-MM-DD`) | Today in the board's time zone | Last day, inclusive, in the board's time zone (*Added in 1.3*) |
| `stalled_days` | integer | each column's effective threshold | Overrides the board setting for stalled-card detection in this request only |
| `swimlane_id` | integer | none | Only cards currently in this swimlane, as on the [flow metrics](board-flow-metrics.md#flow-metrics) endpoints |
| `label_id` | integer | none | Only cards currently carrying this label. Combines with `swimlane_id` (both must match). |
| `parent_id` | integer | none | Only the current children of this parent card, as on the [flow metrics](board-flow-metrics.md#flow-metrics) endpoints (*Added in 1.3*) |
| `exclude_external_blocks` | boolean | `false` | `true` leaves blocks categorized `external` out of the blocked figures (*Added in 1.3*) |
| `limit` | integer or `all` | `all` | Caps the `swimlanes` rows, then the stalled cards, at this many (*Added in 1.3*) |

**Yes, but:**

- **`limit`, rows:** *(1.3)* it keeps the swimlanes with the most stalled cards, then the most `high`, then `warning` cells (Current and In period both count), then the most cells with data, in board order. Ties keep board order, and the response gains `swimlanes_total` (the rows before the cut).
- **`limit`, stalled cards:** it then caps the stalled cards of **the swimlanes shown, together** at this many, keeping the longest-unmoved cards. Each swimlane's list keeps its usual order and gains `stalled_cards_total` (its count before the cut).
- **`limit`, medians:** *(1.3)* it then keeps the two `*_sub_column_medians` maps on at most 100 of the rows shown, the rows this cut ranks first, and empties them (`{}`, the keys stay) on the rest, so a response for a board with sub-columns stays under 1 MiB at `limit=300` on 1,000 swimlanes.
- **`limit`, added fields:** with `limit` the response also gains `sampled` (`true` when any cut dropped something), `sub_column_medians_truncated` and `sub_column_medians_row_limit`. Without it, or with `all`, the response is unchanged.
- **`limit`, unchanged values:** a kept row is exactly the row the uncapped response has (besides `stalled_cards`, and besides its two sub-column median maps, which are `{}` past `sub_column_medians_row_limit`). `board_medians` and `blocked` are computed from every swimlane.
- **`from_date`:**
    - The day is read in the board's [`time_zone`](board-crud.md#boards) (UTC when it is `null`), as on the [flow metrics](board-flow-metrics.md#flow-metrics) endpoints.
    - Sending `from_date` or `to_date` replaces the rolling `days` window.
- **`to_date`:** a range holds at most 366 days.
- **`stalled_days`:**
    - It applies when provided, and must be a positive integer (`≥ 1`, `≤ 90`).
    - Returns `400` if non-integer, `≤ 0`, or `> 90`.
    - When given, it replaces the threshold of every column except never-stale ones.
    - Omit to use each column's effective threshold (1.3+).
- **`swimlane_id`:** it narrows the dwell, velocity, stalled-card and `blocked` sections together; `swimlanes` lists only that swimlane.
- **`exclude_external_blocks`:**
    - The blocked figures are blocked time, blocked reasons, `blocked_share`, wip-age `blocked_days` and the `blocked` reason of `attention`.
    - Uncategorized and `internal` blocks still count.
    - Age and cycle time are unchanged.
    - Accepts `true`/`false`; any other value is `400` with `code: invalid_query_param`.
- **`limit`:** see [Capped lists](board-flow-metrics.md#flow-metric-limit).
- **`days`:**
    - Returns `400` if non-integer, `≤ 0`, or `> 365`. An empty `days=` counts as absent (`30`), as on the [flow metrics](board-flow-metrics.md#flow-metrics) endpoints (*changed in 1.3*).
    - The default stays `30` here while `metrics/*` default to `90`, so existing callers' numbers do not move; send `days` explicitly to compare the two. Cannot be combined with `from_date` or `to_date`.
- **`parent_id`:**
    - So the Analytics page's **How work flows** Table view and **Export CSV** follow its Parent filter. It combines with the other two.
    - Any id that is not a parent of this board's cards that you can open (missing, on a board you cannot open, not a parent, or a parent whose children are on another board) returns the one `400` `parent_id: Not a parent on this board.`, which never echoes the id.

A `swimlane_id` or `label_id` that is not on this board, including one that belongs to another board, returns the same `400` as one that does not exist. A `parent_id` that is not a parent you can filter by gets the [parent filter](board-flow-metrics.md#flow-metric-parent-filter)'s one fixed `400`. Without any of the three parameters the filtering is unchanged.

Before 1.3 a `parent_id` sent here was ignored like any unknown parameter. Since 1.3 (#2754) it narrows the response, validated by the same check as on `metrics/*`.

Before 1.3 `from_date` and `to_date` were ignored on this endpoint too, like any unknown parameter. Since 1.3 (#3105) they set the window, and a non-empty `days` sent together with `from_date` or `to_date` returns `400` where it used to return `200`.

**Date range** (`from_date`, `to_date`, *added in 1.3*). Either may be sent alone.

With a range, the window used by the period figures runs from the start of `from_date` to the end of `to_date`, or to now if that is earlier. A visit or block still open at the end of a past window is cut off there, and `deal_velocity_days` counts only cards whose most recent movement falls inside the window. Stalled cards and current dwell (`age_*`) are always as of now.

Each of these is a `400` with `code: "invalid_query_param"` and the given `detail`:

- A range sent with a non-empty `days`: `Send either days or from_date/to_date, not both.`
- `from_date` after `to_date` (after filling in a missing end): `from_date must not be after to_date.`
- More than 366 days: `The date range must not exceed 366 days.`
- A date before 1970-01-01 or after 9000-01-01: `from_date: Date is out of range.` (or `to_date: ...`)

> **Added in 1.2** (`swimlane_id`, `label_id` and `parent_id`: 1.3)

An invalid `days`, `stalled_days`, `from_date` or `to_date` returns `400 Bad Request` with `{"detail": "...", "code": "invalid_query_param"}` (before 1.2 the body had `detail` only), the API-wide shape for a bad query parameter — see [Error responses](index.md#error-responses).

**Response shape:**

```json
{
  "days": 30,
  "columns": ["Backlog", "In Progress", "Done"],
  "done_columns": ["Done"],
  "board_medians": { "Backlog": 2.0, "In Progress": 5.5 },
  "stalled_threshold_days": 7,
  "staleness_threshold_days": 7,
  "stale_warning_pct": 75,
  "column_stale_threshold_days": { "Backlog": 14, "In Progress": 7, "Done": null },
  "threshold_changes": [
    { "column_name": "In Progress", "changed_at": "2026-12-01T09:30:00Z", "old_value": "", "new_value": "7" }
  ],
  "threshold_changes_total": 1,
  "age_excluded_incomplete_history": 2,
  "swimlanes": [
    {
      "id": 1,
      "name": "Acme Corp",
      "avg_days_per_column": { "Backlog": 1.5, "In Progress": 8.0 },
      "is_outlier": { "Backlog": false, "In Progress": true },
      "age_avg_days_per_column": { "Backlog": 2.1, "In Progress": 9.3 },
      "age_is_outlier": { "Backlog": false, "In Progress": true },
      "throughput_avg_days_per_column": { "Backlog": 1.2, "In Progress": 7.5 },
      "throughput_card_count_per_column": { "Backlog": 4, "In Progress": 2 },
      "throughput_is_outlier": { "Backlog": false, "In Progress": true },
      "age_is_warning": { "Backlog": false, "In Progress": false },
      "throughput_is_warning": { "Backlog": false, "In Progress": false },
      "age_heat_level": { "Backlog": "ok", "In Progress": "high" },
      "throughput_heat_level": { "Backlog": "ok", "In Progress": "high" },
      "throughput_wait_avg_days_per_column": { "In Progress": 3.1 },
      "age_wait_avg_days_per_column": { "In Progress": 3.8 },
      "throughput_work_avg_days_per_column": { "In Progress": 4.4 },
      "age_work_avg_days_per_column": { "In Progress": 5.5 },
      "throughput_sub_column_medians": { "In Progress": { "9f2c4a1b7d3e5f60": { "median_days": 4.1, "sample_size": 7 } } },
      "age_sub_column_medians": { "In Progress": { "9f2c4a1b7d3e5f60": { "median_days": null, "sample_size": 3 } } },
      "deal_velocity_days": 12.3,
      "stalled_cards": [
        { "id": 42, "uid": "3a9f1c2d7e4b8a05", "title": "Fix login bug", "days_since_move": 14, "days_since_move_exact": 14.6, "column_age_days": 12.3 }
      ]
    }
  ],
  "sub_columns": { "In Progress": [{ "sub_column_uid": "9f2c4a1b7d3e5f60", "name": "Doing", "is_wait": false }, { "sub_column_uid": "1c7e0b4a9d2f8a35", "name": "Ready", "is_wait": true }] },
  "blocked": {
    "total": { "days": 3.5, "seconds": 302400, "blocks": 2 },
    "days_per_column": { "Backlog": 0.0, "In Progress": 3.5, "Done": 0.0 },
    "seconds_per_column": { "Backlog": 0, "In Progress": 302400, "Done": 0 },
    "blocks_per_column": { "Backlog": 0, "In Progress": 2, "Done": 0 },
    "top_reasons": [
      { "reason": "Waiting on customer", "count": 2, "total_days": 3.5, "total_seconds": 302400 }
    ],
    "reason_count": 1
  }
}
```

**Response fields:**

| Field | Type | Description |
|---|---|---|
| `days` | integer | The window used for the query, mirrored from the `days` query parameter |
| `columns` | list[str] | All column names on the board in position order, including done columns |
| `done_columns` | list[str] | Column names where `is_done=True` |
| `board_medians` | object | Median dwell time in days per active column, keyed by column name |
| `stalled_threshold_days` | integer | Effective threshold used for stalled-card detection in this response |
| `staleness_threshold_days` | integer | The board's configured staleness threshold in days |
| `stale_warning_pct` | integer | The board's warning percentage (0–100). Controls where the heatmap's Near band begins. |
| `column_stale_threshold_days` | object | Column name to its effective stale threshold in days (*Added in 1.3*) |
| `threshold_changes` | array | Staleness threshold changes inside the requested range for the board default and the columns shown (*Added in 1.3*) |
| `threshold_changes_total` | integer | How many changes there were in the range (*Added in 1.3*) |
| `age_excluded_incomplete_history` | integer | How many cards under the same filters have a current stay that Age mode (`age_*`) cannot measure (*Added in 1.3*) |
| `sub_columns` | object | Current sub-columns, keyed by column name, for each column with two or more sub-columns that is not done (*Added in 1.3*) |
| `swimlanes[].avg_days_per_column` | object | **Deprecated:** period-filtered average dwell time per active column (clamped entry) |
| `swimlanes[].is_outlier` | object | Whether `avg_days_per_column` for each active column meets or exceeds `staleness_threshold_days`. Done columns are omitted. |
| `swimlanes[].age_avg_days_per_column` | object | Current dwell of the cards **presently sitting** in each active column, averaged per column |
| `swimlanes[].age_is_outlier` | object | Whether `age_avg_days_per_column` for each active column meets or exceeds `staleness_threshold_days`. |
| `swimlanes[].throughput_avg_days_per_column` | object | Average completed dwell: visits to each active column that **closed** during the period window, at their full length |
| `swimlanes[].throughput_card_count_per_column` | object | Number of visits behind that average. `0` means no visit closed. |
| `swimlanes[].throughput_is_outlier` | object | Whether `throughput_avg_days_per_column` for each active column meets or exceeds `staleness_threshold_days`. |
| `swimlanes[].age_is_warning` | object | Whether the unrounded `age_avg_days_per_column` mean for each active column is in the warning (yellow) band (*Added in 1.3*) |
| `swimlanes[].throughput_is_warning` | object | *Added in 1.3* (#2306). The same warning-band flag for the unrounded `throughput_avg_days_per_column` mean. |
| `swimlanes[].age_heat_level` | object | The heatmap tier of each active column's unrounded `age_avg_days_per_column` mean: `"high"`, `"warning"`, `"ok"` or `null` (*Added in 1.3*) |
| `swimlanes[].throughput_heat_level` | object | *Added in 1.3* (#2331). The same tier for the unrounded `throughput_avg_days_per_column` mean. |
| `swimlanes[].throughput_wait_avg_days_per_column` | object | The mean time the period's visits spent in the stage's last sub-column, the wait time; `0` when the column counts it as work (*Added in 1.3*) |
| `swimlanes[].age_wait_avg_days_per_column` | object | The same wait mean beside `age_avg_days_per_column` (*Added in 1.3*) |
| `swimlanes[].throughput_work_avg_days_per_column` | object | *Added in 1.3*. The mean work time (every sub-column before the last, and the last one too when the column counts it as work with [`last_sub_column_is_work`](board-columns.md#last-sub-column-since-13)) |
| `swimlanes[].age_work_avg_days_per_column` | object | The same work-time mean for current dwell (*Added in 1.3*) |
| `swimlanes[].throughput_sub_column_medians` | object | *Added in 1.3*. Column name, then `sub_column_uid`, to `{median_days, sample_size}` |
| `swimlanes[].age_sub_column_medians` | object | The same shape for current dwell (*Added in 1.3*) |
| `swimlanes[].deal_velocity_days` | number or null | Average days from a card's first movement ever to its most recent movement; `null` when there is no velocity data |
| `blocked` | object | Manual blocked time inside the window, by the column each block started in (*Added in 1.3*) |
| `blocked.total` | object | `{days, seconds, blocks}` for every block in the window, including blocks in columns that no longer exist, which no per-column entry holds. |
| `blocked.days_per_column` | object | Blocked days per column, keyed by column name, to one decimal |
| `blocked.seconds_per_column` | object | The same blocked time in whole seconds, for durations under a day. |
| `blocked.blocks_per_column` | object | Number of blocks overlapping the window per column. |
| `blocked.top_reasons` | array | Up to 10 `{reason, count, total_days, total_seconds}`, most frequent first (ties: more blocked time first) |
| `blocked.reason_count` | integer | How many distinct reasons there were before `top_reasons` was cut to 10 (*Added in 1.3*) |
| `swimlanes[].stalled_cards` | array | Cards that have been in their current column longer than that column's stale threshold |
| `swimlanes_total` | integer | The swimlane rows before `limit` cut `swimlanes` (*New in 1.3*) |
| `sampled` | boolean | `true` when a cut dropped something, `false` when everything fit (*New in 1.3*) |
| `sub_column_medians_truncated` | boolean | `true` when the sub-column medians were emptied on the swimlane rows past `sub_column_medians_row_limit` (*New in 1.3*) |
| `sub_column_medians_row_limit` | integer | How many rows keep their sub-column medians (currently `100`) (*New in 1.3*) |
| `swimlanes[].stalled_cards_total` | integer | *New in 1.3* (#2429). Only with `limit`: that swimlane's stalled cards before the cut. |

**Yes, but:**

- **`age_excluded_incomplete_history`:**
    - What cannot be measured is an open stay with missing or broken history, or a card restored from the archive outside the app with no record of it. These cards add nothing to the `age_*` maps.
    - Only cards that are not archived and not now in a done column count, so the number does not depend on `days`, `from_date` or `to_date`. A card with no recorded movement at all (imported without history) is not counted, and neither is a planned child.
    - The MCP [`aging_cards`](mcp.md#aging_cards) tool's `excluded_incomplete_history` applies the same history rules but not this current-card restriction. The two numbers can differ when a card's history disagrees with where the card is now (the tool takes no `parent_id`).
- **`days`, response field:** with `from_date`/`to_date`, it is the number of days in the range, both ends included (*1.3*).
- **`columns`:** preserved for backward compatibility; consumers that need only active columns should subtract `done_columns`.
- **`done_columns`:**
    - These columns are excluded from the dwell-time heatmap.
    - The `avg_days_per_column`, `is_outlier`, and `board_medians` dicts contain keys only for active (non-done) columns.
- **`board_medians`:**
    - Done columns are omitted.
    - It is preserved for backward compatibility; prefer `age_avg_days_per_column` for current-dwell snapshots.
- **`stalled_threshold_days`:** it equals `staleness_threshold_days` when `stalled_days` is not provided, or the supplied `stalled_days` value otherwise.
- **`staleness_threshold_days`:**
    - It is used for heatmap outlier coloring (`is_outlier`, `age_is_outlier`, `throughput_is_outlier`).
    - It always reflects the board setting regardless of any `stalled_days` override.
- **`column_stale_threshold_days`:**
    - The value is the column's own threshold, else the board's `staleness_threshold_days`; `null` for a done or never-stale column.
    - The heatmap colors each column against its entry.
- **`threshold_changes`:**
    - Listed newest first, at most 3.
    - Each is `{ "column_name", "changed_at", "old_value", "new_value" }`; `column_name` is `null` for the board default.
    - Values are encoded as in [`setting-changes`](board-health-events.md#get-apiv1boardsidsetting-changes).
    - No actor is included: use `setting-changes` (admins) for who.
- **`threshold_changes_total`:** it lets a client show "and N more" past the 3 listed.
- **`swimlanes[].avg_days_per_column`:** kept for backward compatibility; prefer `throughput_avg_days_per_column` instead.
- **`swimlanes[].age_wait_avg_days_per_column`:**
    - It follows the same rule: visits with a gate record only.
    - `{}` on a board with no column that has sub-columns.
- **`swimlanes[].age_work_avg_days_per_column`:** it is taken over the same visits as `age_wait_avg_days_per_column`, with the same keys and `null` rule.
- **`swimlanes[].age_sub_column_medians`:** it is the time the cards in the column now have spent in each sub-column so far in this visit, sub-columns they have already left included.
- **`blocked` window:** the window is `days`, or `from_date`/`to_date`.
- **`blocked.days_per_column`:** every column (done columns included) has a key, with zeros.
- **`blocked.top_reasons`:**
    - Reasons that differ only in case or spacing are one entry, shown with the newest spelling.
    - It includes blocks in a column that no longer exists.
- **`blocked.reason_count`:**
    - It is the same as `metrics/blocked`'s `reason_count`.
    - More than `top_reasons` holds means reasons were left out.
- **`swimlanes_total`:**
    - Present only with `limit`.
    - More than `swimlanes` holds means rows were left out.
- **`sampled`:**
    - Present only with `limit`.
    - A cut may drop a swimlane row from `swimlanes`, a card from a swimlane's `stalled_cards`, or (*1.3*) the sub-column medians of a row.
- **`sub_column_medians_truncated`:**
    - Present only with `limit`.
    - The emptied maps are `throughput_sub_column_medians` and `age_sub_column_medians`, so an empty map on a row of a board with sub-columns may mean cut, not no samples.
    - Without `limit` no row is emptied.
- **`sub_column_medians_row_limit`:**
    - Present only with `limit`.
    - The rows are chosen by the same ranking as the `limit` row cut.
- **`swimlanes[].age_avg_days_per_column`:**
    - Current dwell, not age, whatever the field name says: it is measured over each card's open [visit](../adr/0014-flow-metric-definitions.md). Cards in done columns are excluded. `null` when the column has no currently-dwelling cards.
    - *changed in 1.3*: a swimlane-only move does not reset a card's time, and a card whose column changed without a movement is left out. A restore still starts a new visit.
- **`swimlanes[].throughput_avg_days_per_column`:**
    - Cards still dwelling are excluded. `null` when no visit closed during the window.
    - *changed in 1.3*: a swimlane-only move does not split a visit, an archive closes one and a restore opens a new one (so the archived period is not dwell), and a visit keeps its true start however long ago it began.
- **`swimlanes[].age_is_warning`:** the warning band is at or above `stale_warning_pct` percent of `staleness_threshold_days`, and below the threshold (a threshold of 0 counts as 1 day). Always `false` when `stale_warning_pct` is `0` (the band is off) or `100` (the band is empty). Absent from older servers.
- **`swimlanes[].age_heat_level`:**
    - `"high"` when the mean divided by the threshold is at least 1, `"warning"` in the warning band, `"ok"` below it, `null` when the cell has no mean. Absent from older servers.
    - A threshold of `0` counts as 1 day for every tier, so at threshold `0` a 0.96-day mean (served as `1.0`) is `"ok"` even though `age_is_outlier` is `true`.
- **`swimlanes[].throughput_wait_avg_days_per_column`:**
    - Keyed only by columns that have sub-columns; `{}` on a board with no column that has sub-columns.
    - The mean is over visits with a gate record only, while `throughput_avg_days_per_column` counts every visit. On a board with history from before the column had sub-columns the two cover different visits and are not a subtraction pair: the wait mean can exceed the dwell mean.
- **`swimlanes[].throughput_work_avg_days_per_column`:**
    - Covers the same visits as `throughput_wait_avg_days_per_column`, keyed by column name, only for columns that have sub-columns; `{}` on a board with no column that has sub-columns.
    - The two add up (before rounding) to the mean time of the visits with a gate record, which need not equal `throughput_avg_days_per_column`. `null` when the swimlane has no such visit in that column.
- **`swimlanes[].throughput_sub_column_medians`:**
    - The median of the total time this swimlane's In period visits spent in that sub-column, with the same samples as `sub_columns[]` on [`metrics/dwell`](board-flow-metrics.md#get-apiv1boardsidmetricsdwell). A visit with no sub-column record, and one that spent no time there, is no sample.
    - `median_days` is in days to one decimal, `null` under 5 samples. A sub-column with no sample, and a column with none, has no entry, so `{}` on a board with no split column. The medians need not add up to the column's time.
- **`swimlanes[].deal_velocity_days`:**
    - The average is over this swimlane's cards whose most recent movement falls in the period (for a past date range, on or before its end too). Cards count whether or not they reached a done column.
    - A card whose only movement is its creation has not moved and is left out (*changed in 1.3*).
- **`blocked`:**
    - A block counts for the part of it inside the window. An open block runs to now, or to the card's archive time while the card is archived (after a restore it runs to now again, archived period included).
    - Every end is clipped to now (and to the end of a past date range), so an imported block with future timestamps adds nothing beyond now.
    - *changed in 1.3*: a block never counts while the card is in a done column, whether or not the card was unblocked. A card reopened while still blocked counts again from the reopen, a block set in a done column counts from when the card leaves it, and a move between two done columns does not end the time in done. A block split this way is still one block in `blocks` and in each reason's `count`.
    - This is how every Analytics blocked-time figure is computed (`metrics/blocked`, `blocked_days`, the MCP tools), and the card's block record stays open.
    - An open block whose card was hard-deleted is left out. A closed block of a hard-deleted card still counts up to its unblock, although that card's movements are not in the heatmap. Relation blocks are not timed.
- **`swimlanes[].stalled_cards`:**
    - *(1.3+)* before, the list held cards not moved for longer than `stalled_threshold_days`. Each entry is `{ "id", "uid", "title", "days_since_move", "days_since_move_exact" }`.
    - `days_since_move` is whole days, floored (a card unmoved 7.9 days reads `7`). `days_since_move_exact` (*new in 1.3*) is the same span rounded to 0.1, matching the Needs attention list.
    - `column_age_days` (*new in 1.3*) is the days since the card entered its current column (or since its release, for a card released from planned, if that is later), rounded to 0.1. It is what is compared against the column's threshold.
    - A [planned child](../features/child-cards.md#planned-children) is never listed, and a released one counts from its release if that is later than its last move (*new in 1.3*).
- **`sub_columns`:**
    - They are in board order, each `{sub_column_uid, name, is_wait}` (`is_wait` is `true` on the last, unless the column counts it as work with [`last_sub_column_is_work`](board-columns.md#last-sub-column-since-13); at most one per column).
    - `{}` on a board with no such column, and also when the request (after `swimlane_id`, `label_id` and `parent_id`) selects no card that is live outside a done column, was archived within the window or moved within it; the two `*_sub_column_medians` maps are then `{}` too.

*Changed in 1.3* (#448): columns are matched by identity, never by name. A column deleted and recreated under the same name no longer inherits the old column's visits, done flag or blocked time.

A cell is flagged as an outlier (`is_outlier: true`) when its per-swimlane average meets or exceeds the board's `staleness_threshold_days`.

- **Unrounded averages:** the comparison uses the unrounded average, so a cell served as `7.0` (6.96 days) is not an outlier against a 7-day threshold (*changed in 1.3*). The same holds for `age_is_outlier` and `throughput_is_outlier`.
- **Warning flags:** `age_is_warning` and `throughput_is_warning` compare the unrounded average too, so a cell served as `7.0` (6.96 days) is not yellow against a 7-day warning boundary (*added in 1.3*).
- **Whole tier:** the heatmap takes each cell's whole tier from `age_heat_level` / `throughput_heat_level` (*added in 1.3*), which apply the 1-day floor at a threshold of `0` (accepted by the API) to red as well, where `is_outlier` is `true` for every cell.
- **Color-coding:** the heatmap uses `staleness_threshold_days` and `stale_warning_pct` to determine the Near and Stale tiers (cells under the warning boundary are uncolored); see [Analytics — Color-coding](../features/analytics-heatmap.md#color-coding).
- **Done columns:** excluded from dwell-time calculations entirely. Cards that have moved into a done column are considered complete and do not accumulate further dwell time in the heatmap.
- **Archived and active cards:** archived cards contribute their dwell time up to the archive timestamp; active cards accumulate dwell time until they move again. Cards are excluded from stalled detection once archived.

CSV export: the `Export CSV` button on the Analytics view is shown only to board admins and site admins. The browser builds the file from this response, so there is no export endpoint, the board's `export_min_role` setting does not apply, and no export-history row is written.

---

## `GET /api/v1/boards/{id}/movements/`
Board-level movement history for all cards, sorted newest first.

**Permissions:** any board member (`viewer` and above).

**Pagination:** the standard [envelope](index.md#pagination), but the page size is fixed at 50 results and `page_size` is ignored. Use `offset` to page through results.

**Query parameters:**

| Parameter | Type | Description |
|---|---|---|
| `swimlane_id` | integer | Filter by the card's current swimlane |
| `to_column_id` | integer | Filter by destination column |
| `moved_by_id` | integer | Filter by the user who performed the move |
| `moved_after` | ISO date | Include movements on or after this date (e.g. `2026-01-01`), a day in the board's `time_zone` (UTC when `null`) |
| `moved_before` | ISO date | Include movements on or before this date, a day in the board's `time_zone` (UTC when `null`) |
| `parent_id` | integer | Only movements of cards whose parent is this card (*Added in 1.3*) |
| `exclude_type` | comma-separated string | Exclude movement types (e.g. `archived,unarchived` hides system events) |
| `offset` | integer | Pagination offset (default: `0`) |
| `export` | string | An export format (for example `csv`) |

**Yes, but:**

- **`parent_id`:**
    - A parent you cannot open (or that does not exist) returns an empty page, the same answer as a parent with no children on this board.
    - A non-integer returns `400` with `code: "invalid_query_param"`.
- **`exclude_type`:** *Changed in 1.3*: a value containing a NUL (0x00) character returns `400` with `{"detail": "exclude_type must not contain NUL (0x00) characters.", "code": "invalid_query_param"}`.
- **`offset`:**
    - A negative value is treated as `0`.
    - A value above `2^62` returns `400` with `{"detail": "...", "code": "invalid_query_param"}`.
- **`export`:**
    - It is served only when an enterprise movement export backend is registered (the board's `capabilities.movement_export` is `true`).
    - Without one it is ignored and the JSON page is returned.
    - It is in the OpenAPI schema since 1.3; the parameter is older.

`export_min_role` also applies to movement exports requested with `?export=<format>`: a caller below the threshold receives the same `403` with `code: "export_restricted"` as the board export, and each successful export is recorded in the [export history](board-export.md#get-apiv1boardsidexport-history). Movement exports share the board export rate limit (20 exports/hour per authenticated user, scope `board_export`; `429 Too Many Requests` when exceeded). Ordinary movement reads are not rate limited by it.

*Changed in 1.3 (#2788):* `moved_after` and `moved_before` are days in the board's [`time_zone`](board-crud.md#get-apiv1boardsid), the same days the flow metrics bucket in, so a move the cumulative-flow `date` drill-down lists on a day is in this list filtered to that day. On a board in `Pacific/Auckland`, a move at 09:00 local time on 2 June (21:00 UTC on 1 June) matches `moved_after=2026-06-02&moved_before=2026-06-02`. A board whose `time_zone` is `null` keeps UTC days, as before.

With neither `moved_after` nor `moved_before`, the full history is returned (no default date cutoff). Results are always paginated to `page_size: 50`, so a missing date window can't cause a runaway query.

*(1.2+)* These return `400 Bad Request` with `{"detail": "...", "code": "invalid_query_param"}`:

- a `moved_after` or `moved_before` that is not a valid date (`YYYY-MM-DD`);
- a `swimlane_id`, `to_column_id` or `moved_by_id` that is not an integer, or is outside the signed 64-bit range.

For an id the detail reads `<param> must be an integer.` (*changed in 1.3*). An id of `0` is accepted and matches nothing.

**Response**
```json
{
  "count": 142,
  "offset": 0,
  "page_size": 50,
  "results": [
    {
      "id": 1089,
      "card_title": "Fix login bug",
      "card_uid": "a1b2c3d4e5f60001",
      "from_column": 2,
      "from_column_name": "In Progress",
      "from_column_uid": "c0l0abc123456701",
      "to_column": 3,
      "to_column_name": "Done",
      "to_column_uid": "c0l0abc123456702",
      "from_swimlane": 1,
      "from_swimlane_name": "Acme Corp",
      "from_swimlane_uid": "sw1mabcdef123401",
      "to_swimlane": 1,
      "to_swimlane_name": "Acme Corp",
      "to_swimlane_uid": "sw1mabcdef123401",
      "moved_by": { "id": 3, "username": "alice", "display_name": "Alice Smith", "avatar_url": null },
      "moved_at": "2026-03-25T14:30:00Z",
      "movement_type": "move",
      "notes": "",
      "from_gates_passed": null,
      "from_gates_open": null,
      "to_gates_passed": null,
      "entry_unmet": null,
      "imported_from_username": null,
      "card_deleted": false
    }
  ]
}
```

Each result object fields:

| Field | Type | Description |
|---|---|---|
| `id` | integer | Movement record ID |
| `card_title` | string | The card's current title |
| `card_uid` | string | Card stable 16-char hex UID — still the original card's UID after the card is hard-deleted |
| `from_column`, `to_column` | integer / null | Column FK IDs (may be `null` if column was deleted) |
| `from_column_name`, `to_column_name` | string | Denormalized column names (preserved after deletion) |
| `from_column_uid`, `to_column_uid` | string | Denormalized column UIDs |
| `from_swimlane`, `to_swimlane` | integer / null | Swimlane FK IDs (may be `null` if swimlane was deleted) |
| `from_swimlane_name`, `to_swimlane_name` | string | Denormalized swimlane names |
| `from_swimlane_uid`, `to_swimlane_uid` | string | Denormalized swimlane UIDs |
| `moved_by` | object | User who performed the move — `{ id, username, display_name, avatar_url }` |
| `moved_at` | string | ISO 8601 timestamp |
| `movement_type` | string | One of `move`, `archived`, `unarchived` |
| `notes` | string | Optional notes recorded at move time |
| `from_gates_passed`, `from_gates_open`, `to_gates_passed` | integer / null | The [gate position](cards.md#new-read-fields) at each end of the movement (*Added in 1.3*) |
| `entry_unmet` | array / null | *Added in 1.3* (#2655). The [Warn record](cards.md#entry-requirements-since-13-1923) of unmet entry requirements, or `null` |
| `card_deleted` | boolean | Read-only, never `null`: `true` when the card was hard-deleted (*Added in 1.3*) |
| `imported_from_username` | string / null | `null` unless the record was created by a board import with history (*Since 1.2*) |

**Yes, but:**

- **`card_title`:** for a card that was hard-deleted, it is the title recorded on the movement (since 1.2; as of the upgrade or import for older rows).
- **`from_gates_passed`, `from_gates_open`, `to_gates_passed`:**
    - `null` where that end's column has no sub-columns.
    - A card's creation movement in a column with sub-columns has `to_gates_passed: 0` (*changed in 1.3*; earlier rows keep `null`).
- **`card_deleted`:**
    - When `true`, `card_uid`/`card_title` are the snapshot stored on the movement and the card endpoints answer `404`.
    - `false` on a live card.
- **`imported_from_username`:**
    - For an imported record, `moved_by` is the importing user and this is the username the import file named (`""` when it named nobody).
    - History imported by earlier versions carries `null`, since the original name was not kept.
    - See [Imported history](../features/card-history.md#imported-history).

**Errors:** `404 Not Found` if the board does not exist or the caller has no access to it.

---
