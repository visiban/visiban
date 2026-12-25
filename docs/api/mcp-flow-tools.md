# Read flow metrics and computed values with MCP tools

Ask how work is flowing on a board, which cards need attention, and what the computed values are.

**Why it matters:** an agent can report on flow without pulling every card and doing the math itself.

**Watch out:** every tool here needs a token with the `mcp:read` scope (see [Authentication](mcp.md#authentication)). Every call counts against the [rate limit](mcp.md#rate-limiting) and also spends from the compute bucket. Failures are [tool errors](mcp.md#tool-errors).

## `board_flow_metrics`

> **Added in 1.3** (#1151)

Flow metrics for one board over a rolling window, from the same service as the REST [`metrics/*` endpoints](../features/analytics.md) (ADR #1532; both default to 90 days): cycle time and throughput equal `GET /boards/{id}/metrics/cycle-time` and `/throughput` for the same `days`, `swimlane_id` and `label_id`; WIP counts and the `blocked` block come from the same service but are not those REST responses; `blocked_summary` is.

**Yes, but:** WIP has no REST endpoint of its own (the closest is `metrics/wip-age/`'s `columns[].wip_count`).

The `blocked` block follows the window, `swimlane_id` (since #2280) and `label_id` (#2789), but it has the shape of the older `/analytics/` blocked-time block, not of `metrics/blocked/`: days rounded to 0.1, columns keyed by name rather than `column_uid`, and reasons ranked by how many blocks they have, then by time.

All board roles may call `board_flow_metrics`; it needs only `mcp:read` and spends from the [compute bucket](mcp.md#rate-limiting).

**Arguments:**

- `board_id` (integer, required).
- `window_days` (integer 1 to 365, default `90`, the REST `days` default).
- `from_date`, `to_date` (`YYYY-MM-DD` strings, optional, *new in 1.3*): an inclusive date range in the board's [`time_zone`](boards.md#boards) instead of a rolling window.
- `swimlane_id` (integer, optional, must belong to the board).
- `label_id` (integer, optional, must belong to the board; *new in 1.3*): only cards now carrying that label, the REST `label_id` filter.

**Date range rules:**

- REST's `from_date`/`to_date` rules apply except the format: MCP accepts only the documented `YYYY-MM-DD`, while REST's parser also takes compact and ISO week dates.
- Not together with `window_days`; `from_date` not after `to_date`; at most 366 days.
- A missing end is filled in like REST's: `to_date` today and `from_date` 89 days before it.

**Watch out:** A value that reaches the tool out of range, or a swimlane or label that is not on the board, is a `validation_error` keyed by the argument. Type coercion and the rejection of non-integers (`30.5`, `"abc"`) are done by the MCP SDK's input schema, as for every tool. A swimlane or label of another board and a nonexistent one get the same message.

**Errors:** besides `board_not_found` and `validation_error`, *since 1.3* (#2428) `analytics_busy`, `analytics_timeout` and `analytics_too_large` (see [Tool errors](mcp.md#tool-errors)). The tool is refused at once when no analytics slot is free; it never waits.

**Returns:**

| Key | Shape |
|---|---|
| `window_days`, `swimlane_id`, `label_id` | The arguments applied (`label_id` *new in 1.3*) |
| `from_date`, `to_date` | *New in 1.3.* The date range applied |
| `window` | `{start, end}`, ISO 8601 UTC timestamps |
| `cycle_time` | `{definition, sample_size, excluded_incomplete_history, percentiles: {p50, p85, p95}}`, in days |
| `lead_time` | *New in 1.3.* `{definition, sample_size, excluded_incomplete_history, percentiles: {p50, p85, p95}}` |
| `split_work_days`, `split_wait_days`, `split_finished` | *New in 1.3.* The board-level work/wait split of In-period visits to columns with sub-columns |
| `throughput` | `{definition, period: "week", total, median, weeks: [{start, count}]}` |
| `wip` | `{definition, columns: [{column_id, column_uid, column_name, count}]}` |
| `blocked` | `{total: {days, seconds, blocks}, days_per_column, seconds_per_column, blocks_per_column, top_reasons: [{reason, count, total_days, total_seconds}], reason_count}` |
| `blocked_summary` | *New in 1.3.* The same payload as the REST `metrics/blocked` endpoint |

**Yes, but:**

- **`window_days`, `swimlane_id`, `label_id`:** `null` when not given. `window_days` is `null` when a date range was used.
- **`from_date`, `to_date`:** a missing end is filled in; both are `null` for a rolling window.
- **`window`:**
    - For a rolling window it is `[now − window_days × 24h, now)`, elapsed time, the same in every board time zone.
    - For a date range it runs from midnight at the start of `from_date` to midnight after `to_date` in the board's time zone.
- **`cycle_time`:** covers cards that completed in the window. Each percentile is `null` below its sample-size floor (5, 7, 20).
- **`lead_time`:** measures from when a card was created to its first entry into a done column, for the cards whose first completion falls in the window, with the same sample-size floors as `cycle_time`. The per-card `samples` are left out.
- **`split_work_days`, `split_wait_days`, `split_finished`:** as on the `board` row of REST `metrics/swimlanes/`. Wait is time in last sub-columns, except in columns that count it as work ([`last_sub_column_is_work`](board-columns.md#last-sub-column-since-13)).
- **`split_work_days`, `split_wait_days`:** `null` on a board with no sub-columns or with fewer than 5 cards; `split_finished` is `null` with no sub-columns.
- **`throughput`, weeks:** whole Monday-to-Sunday weeks inside the window, so the partial week at each end is left out and the default 90-day window holds twelve whole weeks (84 days).
- **`throughput`, `median`:** needs five whole weeks and is `null` below that (always under 35 days, possibly up to 41); raise `window_days` for a median. `total` counts the completions in those weeks.
- **`throughput`, time zone:** the weeks *(1.3+)* run Monday to Sunday in the board's [`time_zone`](boards.md#boards) (UTC when it is `null`), the same dating as `GET /boards/{id}/metrics/throughput/`.
- **`wip`:** counts cards, not archived, currently in each not-done column.
- **`blocked`:**
    - Keyed by column name; the same object as the `/analytics/` blocked-time block, cut by `swimlane_id` when one is given.
    - `days` and `total_days` are rounded to 0.1. `top_reasons` is ordered by block count, then by time, and holds at most 10. `reason_count` *(added in 1.3)* is the number of distinct reasons before that cut.
- **`blocked_summary`:** for the same window, `swimlane_id` and `label_id`, with reasons ranked by blocked time (not block count, as in `blocked`).

**Yes, but:** The per-card `samples` and `card_uids` lists REST returns are left out so the result does not grow with the board, and so is the throughput `completed_in_range` field (use `total`, or the per-week counts); use `list_cards` for the cards behind a count. Archived cards count toward cycle time and throughput once completed, and never toward WIP, as in REST.

## `aging_cards`

> **Added in 1.3** (#1151)

Cards that have been in their current column longer than the given percentile of how long cards stayed in that column.

- **History:** the stays that ended in the last 90 days (`history_days`, REST's default dwell range), over the same cards the list is drawn from.
- **Scope:** board-wide, or only the cards now in `swimlane_id` or carrying `label_id` when either is given (*new in 1.3*), as the REST heatmap cuts both its history and its current stays.
- **Time:** the 90-day history is elapsed time, `[now − 90 × 24h, now)`, the same in every board time zone, like the REST sample window for completed dwell.
- Done columns and archived cards never appear.
- All board roles; `mcp:read`; compute bucket.

**Arguments:** `board_id` (integer, required); `percentile` (integer 1 to 99, default `85`); `swimlane_id` and `label_id` (integers, optional, each must belong to the board; *new in 1.3*).

- A swimlane or label of another board and a nonexistent one get the same `validation_error` message.
- A high percentile needs many samples: above 95 a column almost always has a `null` threshold.
- `aging_cards` takes no `from_date` or `to_date`: it reports the age of current work against a fixed 90-day history, not a date range.

**Errors:** besides `board_not_found` and `validation_error`, *since 1.3* (#2428) `analytics_busy`, `analytics_timeout` and `analytics_too_large` (see [Tool errors](mcp.md#tool-errors)). The tool is refused at once when no analytics slot is free; it never waits.

**Returns:** `{percentile, swimlane_id, label_id, history_days, excluded_incomplete_history, columns, total, truncated, limit, cards}` (`swimlane_id` and `label_id` echo the filters, `null` when not given; *new in 1.3*).

- `columns`: one row per not-done column, `{column_id, column_uid, column_name, sample_size, threshold_days}`. `threshold_days` is `null` when the column has too few finished stays (fewer than 5, or too few for that percentile), and such a column flags nothing. An empty `cards` array therefore does not prove nothing is aging; read `columns`.
- `cards`: worst first (`value_days` divided by threshold, then card id), at most `limit` (100). Each is `{id, uid, title, column: {id, uid, name}, swimlane: {id, name} | null, assignee: {username, display_name} | null, value_days, threshold_days, blocked, sub_column}`.
    - `sub_column` (*new in 1.3*) is `{uid, name, is_wait}` for the card's sub-column in a column with sub-columns, `null` outside one. `is_wait` is `true` when its time there counts as waiting: the last sub-column, unless the column has [`last_sub_column_is_work`](board-columns.md#last-sub-column-since-13).
    - `value_days` is the time in the card's current column, in days (current dwell). `blocked` is the card's current blocked state, manual or by relation.
- `excluded_incomplete_history` (*new in 1.3*): how many cards outside a done column, under the same `swimlane_id` and `label_id`, were left out of current dwell because their history is broken or misdated, so they are never listed however long they have been there. `0` when there are none.
    - This includes a card restored from the archive outside the app (the Django admin or a direct database update), which has no record of being restored.
    - A card with no recorded movement at all (imported without history) has no current dwell either, but is not in this count.
- A planned child is never aging, and a released child is measured from its release (*1.3*, #2755).
- `total` is the number flagged before the cap; `truncated` is `true` when `total` exceeds `limit`.

## `needs_attention`

> **Added in 1.3** (#2789)

The Analytics page's **Needs attention** list: live cards outside done that are blocked, in progress for longer than the cycle-time p85, or stalled (in its current column longer than that column's stale threshold, 1.3+; items add `column_age_days` and `stale_threshold_days`).

- A card waiting until a date is left out until that date, unless an active blocking relation blocks it.
- It is the REST `GET /boards/{id}/metrics/attention/` response for `days=window_days` and the same filters, built by the same function from the same loader, so the two list the same cards in the same order.
- All board roles; `mcp:read`; compute bucket.

**Arguments:** `board_id` (integer, required); `window_days` (integer 1 to 365, default `90`; it moves only the cycle-time p85, as on REST); `from_date`, `to_date` (`YYYY-MM-DD`, optional, same rules as on `board_flow_metrics`, replacing `window_days` for that p85); `swimlane_id`, `label_id` (integers, optional, each must belong to the board, same messages as `board_flow_metrics`); `limit` (integer 1 to 100, default `100`).

**Errors:** `board_not_found`, `validation_error`, and `analytics_busy`, `analytics_timeout`, `analytics_too_large` (see [Tool errors](mcp.md#tool-errors)). It never waits for an analytics slot.

**Returns:** `{window_days, from_date, to_date, swimlane_id, label_id, window, definition, stalled_threshold_days, waiting_excluded, cycle_time_percentiles, items, items_total, sampled, cards}`. `waiting_excluded` counts the cards left out because they are waiting until a date.

`window_days` is `null` and `from_date`/`to_date` hold the range applied (a missing end filled in) when a date range was sent; for a rolling window `from_date` and `to_date` are `null`. `window` is the same span as on `board_flow_metrics`.

- `items`: `{card_uid, column_uid, swimlane_id, age_days, blocked_days, unmoved_days, column_age_days, stale_threshold_days, reasons, block_reason}`, in progress first by age, then the rest by days without movement.
    - `blocked_days` (*added in 1.3*) is the card's manual blocked time since its age started, as on REST [`metrics/attention/`](boards.md#get-apiv1boardsidmetricsattention): reported beside `age_days`, never subtracted, `null` exactly when `age_days` is, `0` for a card in progress never blocked.
    - `column_age_days` is the days since the card entered its current column (or since its release, for a card released from planned, if that is later).
    - `stale_threshold_days` is that column's threshold (`null` for a never-stale column); `stalled` means `column_age_days` exceeds it.
    - `reasons` holds any of `blocked`, `past_p85`, `stalled`.
- `items_total` is the number listed before the cut; `sampled` is `true` when it exceeds `limit`.
- `cards`: one `{uid, id, title, archived, assignee, swimlane: {id, name}}` per listed item. `assignee` is the MCP user shape `{username, display_name}` or `null`, never REST's user id and avatar.

The three flow tools follow the [stability rules](mcp.md#stability-and-versioning): names and existing result keys are never removed. Result keys may be added.

## `list_computed_values`

> **Added in 1.3** (#2857)

The board's [computed values](../features/computed-values.md) with their numbers. All board roles; `mcp:read`; compute bucket.

**Arguments:** `board_id` (integer, required).

**Returns:** an array in position order, at most 8 entries per placement and `[]` when the board has none. Each entry is the [REST definition object](boards.md#computed-values-since-13) (`{id, uid, position, label, aggregate, field, card_scope, scope_label, scope_column_ids, filter_mode, placement, group_by, group_field, show_on_share_link, version, created_at, updated_at}`) plus:

- `lanes`: one `{swimlane_id, value, cards, without_number}` per swimlane.
- `groups`: one `{kind, id, choice, value, cards, without_number}` per group of the definition's `group_by`.

Both are as `GET /boards/{id}/computed-values/results/` returns them. `placement` is `"swimlane"` or `"summary"` (a Summary widget). Added in 1.3; follows the 1.0+ compatibility rules from 1.3.0 GA.

There is no filter argument: every definition counts every unarchived card in its scope, whatever its `filter_mode`. `value` is `null` when no card in scope has a number (a count is never `null`). `field`, `scope_label` and `scope_column_ids` are integer ids; use `label` to name a value, and `list_swimlanes` / `list_columns` to name the lanes and columns.

**Errors:** `board_not_found`, the same for a board that does not exist and one you cannot access.
