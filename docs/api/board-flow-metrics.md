# Board flow metrics over the API

Read cycle time, throughput, cumulative flow, work in progress age and the other flow metrics.

**Why it matters:** the metrics share most filters, with exceptions, so check them before charting.

## Flow metrics

<span class="vb-version" title="Added in 1.3">1.3+</span>

`GET /api/v1/boards/{id}/metrics/cycle-time/`, `.../throughput/`, `.../cumulative-flow/`, `.../wip-age/`, `.../dwell/`, `.../blocked/`, `.../attention/` and [`.../swimlanes/`](#get-apiv1boardsidmetricsswimlanes) and `.../overview/` and [`.../forecast/`](#get-apiv1boardsidmetricsforecast) (ten endpoints, plus the [parent list](#get-apiv1boardsidmetricsparents) behind the `parent_id` filter) return flow numbers for the [Analytics](../features/analytics-flow-charts.md#flow-metrics) tab, for any board member, viewers included. Every number follows the [flow metric definitions](../development/flow-metric-definitions.md), and each response quotes its definition in `definition`. The swimlane comparison's own numbers (blocked share, the rolling median, status and trend) are defined in [Swimlane comparison](../development/flow-metric-definitions.md#swimlane-comparison-2266).

**Query parameters** (`days`, `from_date`, `to_date`, `label_id` and `parent_id` on all ten; `swimlane_id` on all but `swimlanes`):

| Parameter | Type | Default | Constraint |
|---|---|---|---|
| `days` | integer | `90` | Rolling range, `1`-`365`. Cannot be combined with `from_date` or `to_date`. |
| `from_date` | date | 90 days ending at `to_date` | First day of the range, inclusive, in the board's [`time_zone`](board-crud.md#boards) (UTC when it is `null`). |
| `to_date` | date | Today in the board's time zone | Last day, inclusive, in the board's time zone |
| `swimlane_id` | integer | none | Cards now in this swimlane of this board. |
| `label_id` | integer | none | Cards now carrying this label of this board. |
| `parent_id` | integer | none | Only cards whose current parent is this card |
| `group_by` | `swimlane`, `label`, `custom_field` or `parent` | none | Break the numbers down (see [Breakdowns](#flow-metric-breakdowns)) |
| `group_by_field_id` | integer | none | A dropdown or checkbox custom field of this board |
| `exclude_external_blocks` | boolean | `false` | `true` leaves blocks categorized `external` out of the blocked figures |
| `limit` | integer or `all` | `all` | Cap each per-card list at this many entries, `1` or more |

**Yes, but:**

- **`to_date`:** a range holds at most 366 days.
- **`parent_id`:**
    - It must be a parent of this board's cards, on a board you can open (see the [parent list](#get-apiv1boardsidmetricsparents)); see [the parent filter](#flow-metric-parent-filter).
    - It combines with the other filters (all must match).
- **`group_by`:** it applies on cycle-time, throughput, wip-age, dwell and overview, and is ignored elsewhere.
- **`group_by_field_id`:**
    - On cycle-time, throughput, wip-age, dwell and overview it names a card field, is required with `group_by=custom_field` and is refused with any other `group_by`.
    - On `metrics/swimlanes` it names a swimlane field and is honored on its own, with no `group_by`.
    - It is ignored on the other endpoints.
- **`exclude_external_blocks`:**
    - The blocked figures are blocked time, blocked reasons, `blocked_share`, wip-age `blocked_days` and the `blocked` reason of `attention`.
    - Uncategorized and `internal` blocks still count.
    - Age and cycle time are unchanged.
    - It has no effect on `forecast`, which counts finished cards only.
    - Accepts `true`/`false`; any other value is `400` with `code: invalid_query_param`.
- **`limit`:**
    - It applies on cycle-time, throughput, wip-age, attention, overview and, the [cumulative-flow `date` drill-down](#flow-metric-day-cards).
    - It is ignored elsewhere, whatever its value.
    - See [Capped lists](#flow-metric-limit).

A bad value, or a swimlane or label that is not on this board, returns `400` with `{"detail": "...", "code": "invalid_query_param"}`. A `group_by_field_id` that does not exist, is on another board, or is not a dropdown or checkbox field of the right kind (card field, or swimlane field on `metrics/swimlanes`) gets one and the same `400` (`group_by_field_id: Not a dropdown or checkbox card field on this board.`, or `... swimlane field ...` on `metrics/swimlanes`). The answer therefore says nothing about the field. A board you cannot access returns `404`.

<a id="flow-metric-parent-filter"></a>
**Parent filter** (`parent_id`). A `parent_id` that is a positive integer but not a parent you can filter by always returns one fixed `400`, whether the card does not exist, is on a board you cannot open, is not a parent, or is a parent only of another board's cards. The id is never echoed:

```json
{ "detail": "parent_id: Not a parent on this board.", "code": "invalid_query_param" }
```

A non-integer, or a value below `1`, is also a `400` with `code: "invalid_query_param"`. A parent you can open, archived ones included, with no matching cards in the range returns `200` with empty results. This differs from [`movements/`](board-analytics.md#get-apiv1boardsidmovements), whose `parent_id` returns an empty page instead.

**Analytics limits**. These ten endpoints, [`summary`](board-analytics.md#get-apiv1boardsidsummary) and [`analytics`](board-analytics.md#get-apiv1boardsidanalytics) can also return:

- `503` `analytics_busy` (with `Retry-After: 10`) when no analytics slot comes free in time;
- `503` `analytics_timeout` (no `Retry-After`) when an admitted request runs past `ANALYTICS_MAX_SECONDS`;
- `422` `analytics_too_large` when the request needs more of the board's movement history than one request may hold (`ANALYTICS_MAX_MOVEMENTS`).

On `cumulative-flow` and `overview` the cards that rest outside the range are read one at a time and count against a fixed ceiling of four times that setting instead, so an old board's standard range is not refused for its age. The `date` drill-down reads every card of the board whatever the range, and counts each card's few deciding rows against that same ceiling, so a shorter range does not help there.

All three bodies are constant; see [Analytics refusals](index.md#analytics-refusals-analytics_busy-analytics_timeout-analytics_too_large). These codes and settings follow the 1.0+ compatibility rules.

<a id="flow-metric-limit"></a>
**Capped lists** (`limit`). A per-card list grows with the board: on a board with 12,000 cards in flight, `wip-age` alone is several megabytes. `limit` is an optional cap on each per-card list.

- **Taken by:** `cycle-time`, `throughput`, `wip-age`, `attention`, `overview`, [`analytics`](board-analytics.md#get-apiv1boardsidanalytics) and, with `date` only, [`cumulative-flow`](#flow-metric-day-cards).
- **Value:** a positive integer, or `all` for no cap. **Without `limit`, or with `limit=all`, nothing is capped**, so an API or MCP client that omits it gets every row.
- **Empty:** an empty `limit=` counts as absent and returns the uncapped response too, except on the cumulative-flow `date` drill-down, which refuses it.
- **Anything else:** `400` (`code: invalid_query_param`, `limit: Must be a positive integer or "all".`).

Every number a response states (`sample_size`, `percentiles`, `cycle_time_percentiles`, `wip_count`, `count`, `total`, `median`, the grouping aggregates) is still computed from the whole set. Only the lists shrink, and on `analytics` the two sub-column median maps of the rows past `sub_column_medians_row_limit`, which are emptied (`{}`):

| Endpoint | What `limit` cuts | Added with `limit` |
|---|---|---|
| `cycle-time` | `samples`, downsampled | `samples_total`, `sampled` |
| `wip-age` | `samples`, downsampled the same way: the oldest are always kept | `samples_total`, `past_p85_count` (samples older than the cycle-time p85, strict `>`), each column's `sample_count` and `past_p85_count`, `sampled` |
| `throughput` | each period's `card_uids` (and `by_group[].card_uids`) to the first `limit`; `count` is never cut | `sampled` |
| `attention` | `items` to the first `limit`, in their usual order: cards in progress first, oldest first, then the rest by days without movement, so a card not in progress is cut before any card in progress | `items_total`, `sampled` |
| `overview` | each section as its own endpoint does, with extra cuts under an integer `limit` | as above, per section |
| [`cumulative-flow` with `date`](#flow-metric-day-cards) | each `columns[]` entry's `card_uids` to the first `limit` | each entry's `card_uids_total`, `sampled` |
| [`analytics`](board-analytics.md#get-apiv1boardsidanalytics) | the `swimlanes` rows to `limit`, then the shown rows' `stalled_cards`, then the two `*_sub_column_medians` maps | `swimlanes_total`, each row's `stalled_cards_total`, `sampled`, `sub_column_medians_truncated`, `sub_column_medians_row_limit` |

Limits and exceptions:

- **`overview`, WIP samples:** when an integer `limit` is sent, `wip_age.samples` is cut to at most 170 (with the per-card split a full list of 300 would pass 1 MiB on the test fixture), so with more samples than that `limit=300` returns at most 170 and `sampled: true`.
- **`overview`, card lists:** with an integer `limit`, the four card lists (`wip_age.samples`, `cycle_time.samples` with `cycle_time.lead_time.samples`, each `throughput` period's `card_uids` and `by_group[].card_uids`, and `attention.items`) are cut further, each to a byte budget, so the whole response stays under 1 MiB, except a board whose columns alone fill it. See the size budget.
- **`overview`, flow days:** `cumulative_flow.days` is thinned too, see the size budget below.
- **`overview`, no cap:** without `limit`, or with `limit=all`, nothing is cut. Use each section's own endpoint for more.
- **`cycle-time`:**
    - The `limit / 4` longest cycle times are always kept, the rest an even spread over the others in their usual order (by completion).
    - The same cut applies to `lead_time.samples`, with `lead_time.samples_total` and `lead_time.sampled`.
    - Top-level `sampled` and `samples_total` describe `samples` only; `lead_time.sampled` describes the lead list (*1.3*).
- **`analytics`:**
    - The most stalled and hottest `swimlanes` rows are kept, in board order.
    - The `stalled_cards` cap is across the shown rows together, and the longest-unmoved are kept.
    - The medians maps are emptied (`{}`) on the shown rows past the first 100 the cut ranks.

`sampled` is `true` when a list was cut (by `limit`, or on `overview` also by its [size budget](#flow-metric-overview-budget), *1.3*), `false` when it fit. `cards` names exactly the cards the cut lists still name, `throughput`'s `by_group[].card_uids` included.

Downsampling is deterministic: the same board and query give the same samples. The Analytics page sends `limit=300`, its day drawer included. `dwell`, `swimlanes`, `blocked` and `cumulative-flow` without `date` have no per-card list to cap and ignore `limit` like any unknown parameter, whatever its value.

Response sizes quoted for `limit` are raw JSON bytes. The shipped nginx and Helm frontend configurations gzip `application/json`, so a browser behind them receives much less; daphne itself and the development Vite proxy do not compress, so a development or direct-to-backend client receives the raw size.

<a id="flow-metric-breakdowns"></a>
**Breakdowns** (`group_by`). The new parameters follow the 1.0+ compatibility rules.

Without `group_by` the response has none of the fields below. With it, the response adds:

- a top-level `grouping`: `{by, field_id, excluded, overlapping, groups}`.
    - `overlapping` is `true` when at least one of the board's cards in the range counts in two or more groups, which only label grouping can do, so the group sizes can add up to more than an endpoint's ungrouped total; `false` otherwise.
    - The `overlapping` flag reflects label overlap across the cards active in the range, not only the ones that endpoint counts; a card finished before the range does not set it.
    - Each group is `{key, name, member_keys, ...}` with the endpoint's own aggregates: cycle-time `{sample_size, percentiles, lead_time: {sample_size, percentiles}}` (with `lead_time`), throughput `{total, median}`, wip-age `{sample_size}`, dwell `{sample_size, columns}` (the same per-column shape and order as the top-level `columns`);
- on each cycle-time and wip-age sample, `group_keys`: the card's keys, `[]` when it has none; on each throughput sample, `by_group`: one `{key, count, card_uids}` per entry of `grouping.groups`, in the same order, zeros included. Throughput's `started` and wip-age's `cycle_time_percentiles` stay board-level. Dwell has no samples.

Keys are strings: the swimlane or label id, the dropdown choice text, or `"true"`/`"false"` for a checkbox. `name` is the swimlane, label or choice text, and `null` for a checkbox value. Label and custom-field groups use each card's **current** labels and field value, as the filters do.

**Parent groups** use each card's current parent: the key is the parent card id as a string, `name` is its title, `field_id` is `null`, `group_by_field_id` is refused, and ties in the ranking go by title, then id.

**Swimlane groups** are dated by the sample:

- cycle-time samples and throughput completions count under the swimlane the card was in at its first completion;
- a dwell visit counts under the swimlane the card was in when it left the column (the one in effect just before the move that ended the visit, even when that move also changed swimlane);
- a wip-age sample counts under the card's current swimlane.

Each sample is in exactly one swimlane group, so `overlapping` stays `false`. A sample whose swimlane was deleted, or an imported movement whose swimlane name matched none on the board, counts in `excluded`. The `swimlane_id` filter still selects the cards now in that swimlane, and `cards[].swimlane` stays current.

**Ranking:** groups are ranked by how many of their cards are active in the range (started and not yet done, first completed in the range or on one of its bucketed days, or with a visit that closed in the range), so all four endpoints list the same groups in the same order.

- Ties go by swimlane position, label name, choice order, or `true` before `false`.
- A group with no active card is left out; a listed group may still have size `0` on one endpoint.
- With more than five groups, the five first are named and the rest collapse into one last group with `key` and `name` `null` and every collapsed key in `member_keys`.
- A group's index in `groups` is its chart color, and Other is always last.
- With `group_by=parent` only, every group also carries `archived` (boolean): `true` when that parent card is archived, and `false` on the Other group.

**Percentiles:** group percentiles follow the same sample-size rule as the board's. The cycle-time `grouping` (also in the `cycle_time` block of `metrics/overview/`) also carries `excluded_percentiles`, `{p50, p85, p95}` in days, each a number or `null`: the percentiles of the samples counted in `excluded`, under the same rule. A client can use it to draw the cards in no group ("No initiative" on the Analytics page) as a bar of its own.

`excluded` counts, in the endpoint's own unit (completed cards, completions, cards in progress, visits), what belongs to no group: a card with no value for the field, a dropdown value that is no longer one of the choices, or a checkbox value other than `"true"`/`"false"`. A checkbox that was never set has no stored value, so on a new checkbox field most cards count as excluded.

For parent groups, `excluded` holds the cards with no parent together with the cards whose parent is on a board you cannot open. The two are not told apart, so `excluded` and the groups can differ between callers.

For swimlane, parent and custom-field groups, the group sizes plus `excluded` equal the ungrouped number. For labels a card counts once in each named label group it carries, and at most once in Other, so the group sizes sum to the ungrouped number, minus `excluded`, plus, for each sample that has a group, the number of distinct groups its card lands in minus one.

**How a range applies.** A duration sample belongs to the range its completion falls in. Bucketed outputs (throughput, cumulative flow) report only whole days and whole ISO weeks, dated in the board's `time_zone` (UTC when it is `null`), and today, which is still running, is never a bucket. WIP age is a snapshot: the range moves only its `cycle_time_percentiles`.

**Percentiles** are nearest-rank, in days at full precision (round for display). A percentile is `null` when its sample is too small: `p50` needs 5 values, `p85` needs 7 and `p95` needs 20. Clients draw nothing for a `null`, and never recompute it.

**`cards`.** The responses name cards by `uid`.

`cards` lists each one they name, as `{uid, id, title, archived, assignee, swimlane}`, so a client can show a card's title and owner, including an archived card's, without another request. `swimlane` is the card's current swimlane, as `{id, name}`; every card has one. For its transitions, use [`GET /api/v1/boards/{board_id}/cards/{id}/movements/`](cards.md) with that `id`.

### `GET /api/v1/boards/{id}/metrics/cycle-time/`

```json
{
  "definition": "the time from a card's first move out of ...",
  "sample_size": 34,
  "excluded_incomplete_history": 2,
  "percentiles": { "p50": 4.21, "p85": 8.14, "p95": 12.6 },
  "wait_share": 0.31,
  "wait_part_days": 1.31,
  "samples": [
    {
      "card_uid": "3a9f1c2d7e4b8a05",
      "value_days": 8.14,
      "wait_days": 2.5,
      "work_days": 5.64,
      "start": "2026-06-01T09:00:00Z",
      "end": "2026-06-09T12:21:36Z",
      "reopened": false
    }
  ],
  "cards": [
    {
      "uid": "3a9f1c2d7e4b8a05", "id": 42, "title": "Fix login", "archived": false, "assignee": null,
      "swimlane": { "id": 7, "name": "Platform" }
    }
  ]
}
```

`excluded_incomplete_history` counts the cards left out only because their history is missing, broken or misdated. `reopened` is `true` when the card was reopened after this completion; its number does not change.

The response, and the `cycle_time` block of `metrics/overview/`, says how much of a typical cycle is waiting. Each sample's `wait_days` is its time in the last sub-column of stages that have sub-columns, except in columns that count that time as work ([`last_sub_column_is_work`](board-columns.md#last-sub-column-since-13)), and `work_days` is `value_days` minus `wait_days`. `lead_time` and the `grouping` groups do not carry `wait_share` or `wait_part_days`.

| Field | Type | Description |
|---|---|---|
| `wait_share` | number or null | Sum of `wait_days` divided by the sum of `value_days` over the samples (before any `limit` cut) with no visit to a column with sub-columns that lacks a sub-column record, `0` to `1`, rounded to 3 decimals |
| `wait_part_days` | number or null | `percentiles.p50` times the share, rounded to 2 decimals |

**Yes, but:**

- **`wait_part_days`:** it is not the median of `wait_days`.

Both are `null` on a board with no sub-columns, when the request selected no cards, while `percentiles.p50` is withheld, with fewer than 5 samples in the share (the percentile floor), and when their total time is zero. A cycle that spent time in a column with sub-columns with no sub-column record is left out of the share; its `wait_days` still counts that time as 0.

The response, and the `cycle_time` block of `metrics/overview/`, also carries a `lead_time` object for the same cards' lead time, with the same range, filters, sample-size rule, `limit` and `group_by` as cycle time:

```json
{
  "lead_time": {
    "definition": "the time from when a card was created to its first entry into a done column. A card created in a done column has no lead time.",
    "sample_size": 41,
    "excluded_incomplete_history": 1,
    "percentiles": { "p50": 6.3, "p85": 11.9, "p95": 17.2 },
    "samples": [
      { "card_uid": "3a9f1c2d7e4b8a05", "value_days": 9.4, "start": "2026-05-31T08:00:00Z", "end": "2026-06-09T12:21:36Z", "reopened": false, "group_keys": ["7"] }
    ]
  }
}
```

`group_keys` is present only with `group_by`. `samples_total` and `sampled` appear only with `limit`.

`cards` also names cards that appear only in `lead_time.samples`. With `group_by`, each `grouping.groups[]` entry gains `lead_time: {sample_size, percentiles}`. Top-level `sampled` and `samples_total` describe `samples` only; `lead_time.sampled` and `lead_time.samples_total` describe `lead_time.samples`.

A [planned child](../features/child-cards.md#planned-children) does not count its planned time: dwell (Current and In period), WIP age samples and `past_p85` leave it out, and a released child is measured from its release.

WIP counts are unchanged. The deprecated heatmap fields on `analytics/` (`avg_days_per_column`, `is_outlier`, `board_medians`) are frozen and still count a planned child's time; only their stalled cards follow the rule. A blocked planned child is still listed under Needs attention as `blocked`, never as stalled or past p85.

### `GET /api/v1/boards/{id}/metrics/throughput/`

Adds an optional `period`, `week` (the default) or `day`.

```json
{
  "definition": "the number of cards whose first entry into a done column falls in a period.",
  "period": "week",
  "total": 9,
  "completed_in_range": 11,
  "median": 2,
  "samples": [
    { "start": "2026-06-01", "count": 3, "card_uids": ["3a9f1c2d7e4b8a05"], "started": 4 }
  ],
  "cards": []
}
```

`median` is the nearest-rank p50 of the period counts, zero periods included, and `null` under five whole periods. `start` is the period's first day, in the board's time zone (UTC by default).

`total` sums the whole periods only. With `period=week` a range holds only the Monday-to-Sunday weeks that fit inside it: the partial week at the start of the range and the one at its end (today's, for a rolling range) are both left out, so a 30-day range covers 21 or 28 days of completions.

`completed_in_range` counts every first completion in the range itself, the same `[start, end)` window a cycle-time sample belongs to (for `days`, from exactly `days` × 24 hours ago to now), so it equals `total` only when the range is whole weeks. It is always the ungrouped number.

It counts *every* card whose first entry into a done column falls in the range, including one that went straight to done and one with incomplete history. Cycle time needs a start, so those cards have no cycle-time sample, and `completed_in_range` can therefore exceed `cycle_time.sample_size`.

`started` counts the cards whose cycle started in the period: their first move out of the column they were created in, to a column that is not done (or, on a board with a [commitment point](../features/flow-metrics.md#flow-metric-definitions), its first arrival at or past it). Archived cards count, as in `count`.

A reopen is not a start. A card with no creation movement, such as one imported without its history, can finish but never starts, so on an imported board `started` under-reports next to `count`.

### `GET /api/v1/boards/{id}/metrics/swimlanes/`

One row per swimlane for the Swimlanes tab of Analytics, plus the board median for the same filters. Any board member, viewers included, as for `metrics/cycle-time/`.

It takes `days`, `from_date`, `to_date`, `label_id` and `parent_id` as above and no `swimlane_id` (a stray one is ignored). One optional parameter:

| Parameter | Type | Default | Constraint |
|---|---|---|---|
| `group_by_field_id` | integer | none | A dropdown or checkbox **swimlane** custom field of this board ("Group lanes by") |

**Yes, but:**

- **`group_by_field_id`:**
    - An admin-only field is accepted only for board admins.
    - Any other id is a 400 (`invalid_query_param`).

Response (cycle time is the same measure as `metrics/cycle-time/`; every number is computed on the server). A card counts under the swimlane it was in at the time:

- `finished`, `median_days`, `p85_days` and `rolling_median` use the swimlane at the card's first completion;
- `in_progress` uses its current swimlane;
- `blocked_share` splits each in-progress second across the swimlanes the card was in.

Counts follow the swimlane at their moment and `blocked_share` the swimlane the time was spent in, so a card moved into done and into another swimlane in one move is `finished` in the new swimlane and blocked in the one it left. A completion in a swimlane since deleted is in `board` and in no row. The `summary` endpoint's per-swimlane velocity and `avg_cycle_days` stay on each card's current swimlane.

- `definition`, `board` `{finished, median_days, p85_days, split_work_days, split_wait_days, split_finished}`, and the two thresholds `status_threshold_pct` (20) and `status_min_finished` (10).
- `swimlanes`: every swimlane in position order, empty ones included, each `{id, name, position, group, finished, in_progress, median_days, p85_days, blocked_share, rolling_median, status, trend, split_work_days, split_wait_days, split_finished}`.
    - `median_days` is `null` below 5 finished cards; `p85_days` is `null` below 7.
    - `blocked_share` is the fraction (0 to 1) of the swimlane's in-progress time inside the period that its cards were blocked, with overlapping blocks counted once; a reopened card's time after the reopen counts too, from the reopen to its next completion (or archive, or now). Blocked share therefore covers the same in-progress time as age and `in_progress`, and time a block spent in a done column never counts. `blocked_share` is `null` when no card was in progress.
    - `rolling_median` has eight `{at, median_days, sample_size}` points. Each is the median of the cards finished in a window half as long as the period, ending at `at`; the first window ends at the middle of the period and the last at its end, or at now when the period ends later (a `to_date` of today ends at tomorrow's midnight). A window with fewer than 5 cards has `median_days: null`.
    - `split_work_days`, `split_wait_days`, `split_finished` (also on `board`): the work/wait split of In-period visits to columns with sub-columns, each attributed to the swimlane the card left the column from. Wait is time in last sub-columns, except in columns that count it as work ([`last_sub_column_is_work`](board-columns.md#last-sub-column-since-13)). `split_work_days` and `split_wait_days` are floats, `null` on a board with no column that has sub-columns, with no card in the range, or with fewer than 5 cards. `split_finished` is the number of cards behind them (distinct cards with such a visit), `null` with no sub-columns or no card in the range.
    - `status` is `slower`, `in_line` or `faster` against the board median: more than 20% above or below, and only with at least 10 finished cards. Otherwise `null`.
    - `trend` is `{direction, first_days, last_days}` comparing the first and last rolling medians with the same 20% rule (`slower`, `steady`, `faster`). `null` with fewer than 5 finished cards or when either end point is withheld.
- `grouping`: `null`, or with `group_by_field_id`, `{field_id, field_name, field_type, groups: [{key, name}]}` in the field's order; each swimlane's `group` is its value, `null` when it has none.

Nothing here compares with an earlier period. The response shape is additive and stable from 1.3.

### `GET /api/v1/boards/{id}/metrics/cumulative-flow/`

```json
{
  "definition": "for each day, the number of cards in each column at the end of that day.",
  "columns": [
    {
      "column_uid": "col0000001", "column_name": "Doing", "is_done": false,
      "start_count": 4, "end_count": 6, "entered": 14, "left": 12,
      "entered_per_week": 1.1, "left_per_week": 0.94
    },
    { "column_uid": "col0000002", "column_name": "Done", "is_done": true, "...": "..." },
    { "column_uid": null, "column_name": null, "is_done": false, "...": "..." }
  ],
  "days": [
    { "date": "2026-06-01", "counts": { "col0000001": 4, "col0000002": 7, "null": 0 } }
  ],
  "bottleneck_column_uid": "col0000001",
  "completed": 9,
  "completed_per_week": 0.71
}
```

The last column, `column_uid: null`, is one band for every deleted column; in `counts` it is the key `"null"`. `bottleneck_column_uid` is the current column that is not done whose count grew the most from the first day to the last (the earlier column wins a tie).

The first not-done (intake) column is excluded. It is `null` when no column grew or only one column is not done.

Each column also carries its flow across the range, the done columns and the `null` band included:

| Field | Meaning |
|---|---|
| `start_count`, `end_count` | Its count at the end of the first and the last day |
| `entered`, `left` | How many times a card entered or left it after the first day and up to the end of the last |
| `entered_per_week`, `left_per_week` | `entered × 7 ÷ (days − 1)` and the same for `left`, unrounded |

**Yes, but:**

- **`entered`, `left`:**
    - So `end_count - start_count == entered - left` always. A card that moves out and back the same day counts both ways.
    - Archiving a card outside a done column leaves the column; restoring it enters it again.
- **`start_count`, `end_count`:** `null` when the range has no whole day.
- **`entered_per_week`, `left_per_week`:** `null` with fewer than two whole days.

The response also carries the done band's rate:

| Field | Meaning |
|---|---|
| `completed` | Cards whose first completion falls in the same window as `entered` |
| `completed_per_week` | `completed × 7 ÷ (days − 1)`, unrounded |

Limits and exceptions:

- **`completed`:**
    - First completion means first entry into a done column, the [throughput](../development/flow-metric-definitions.md) definition.
    - A card that moves from one done column to another, or finishes again after a reopen, counts once, so this is not the sum of the done columns' `entered`.
- **`completed_per_week`:**
    - It is a mean over the range, not throughput's weekly median.
    - `null` with fewer than two whole days.

Only inside the [Overview](#flow-metric-overview-budget) with an integer `limit`, when `days` had to be thinned to keep the response under 1 MiB, the section also carries:

| Field | Type | Meaning |
|---|---|---|
| `sampled` | boolean | `true`: `days` holds fewer, evenly spaced days, always including the first and last |
| `days_total` | integer | The number of days before the thinning |

Limits and exceptions:

- **`sampled`:** it is absent when nothing was thinned (and always absent from this endpoint's own response).
- **`days_total`:**
    - Present only with `sampled`.
    - Every other figure in the section counts all of the days.

<a id="flow-metric-day-cards"></a>
Add `date=YYYY-MM-DD`, a day before today in the board's time zone (UTC by default), for the cards behind that day's counts instead. A later day returns `400` with `date must be a whole <zone> day before today.`, where `<zone>` is the board's `time_zone` or `UTC`:

```json
{
  "definition": "for each day, the number of cards in each column at the end of that day.",
  "date": "2026-06-01",
  "columns": [
    { "column_uid": "col0000001", "card_uids": ["3a9f1c2d7e4b8a05"] },
    { "column_uid": null, "card_uids": [] }
  ],
  "cards": [
    {
      "uid": "3a9f1c2d7e4b8a05", "id": 42, "title": "Fix login redirect", "archived": false,
      "assignee": null, "swimlane": { "id": 3, "name": "Platform" }
    }
  ]
}
```

The drill-down also takes `limit`: a positive integer, or `all` (the default) for every card. It is honored only together with `date`; without `date` it is ignored, whatever its value.

Without `limit`, or with `limit=all`, the response is the one above, unchanged. With an integer, the response also has:

| Field | Type | Meaning |
|---|---|---|
| `columns[].card_uids` | array of strings | At most `limit` uids: the first ones in ascending card `id` order, so the same board and query keep the same cards. |
| `columns[].card_uids_total` | integer | The band's card count before the cut. On every entry, the `null` band included. |
| `sampled` | boolean | `true` when any band was cut. |

`cards` then describes only the listed uids. With `date`, a `limit` that is `0`, negative, not an integer, blank or too large for the database returns `400` with `code: "invalid_query_param"` and a `detail` starting `limit: `.

For example, `?date=2026-06-01&limit=1`:

```json
{
  "definition": "for each day, the number of cards in each column at the end of that day.",
  "date": "2026-06-01",
  "columns": [
    { "column_uid": "col0000001", "card_uids": ["3a9f1c2d7e4b8a05"], "card_uids_total": 4 },
    { "column_uid": null, "card_uids": [], "card_uids_total": 0 }
  ],
  "cards": [
    {
      "uid": "3a9f1c2d7e4b8a05", "id": 42, "title": "Fix login redirect", "archived": false,
      "assignee": null, "swimlane": { "id": 3, "name": "Platform" }
    }
  ],
  "sampled": true
}
```

### `GET /api/v1/boards/{id}/metrics/wip-age/`

```json
{
  "definition": "how long an in-progress card has been in progress: ...",
  "sample_size": 12,
  "excluded_incomplete_history": 1,
  "cycle_time_percentiles": { "p50": 4.21, "p85": 8.14, "p95": null },
  "columns": [{ "column_uid": "col0000001", "column_name": "Doing", "wip_count": 14 }],
  "samples": [
    {
      "card_uid": "3a9f1c2d7e4b8a05",
      "column_uid": "col0000001",
      "value_days": 15.4,
      "start": "2026-06-01T09:00:00Z",
      "dwell_by_column": [
        {
          "column_uid": "col0000001", "value_days": 12.2,
          "work_days": 8.0, "wait_days": 3.5, "unrecorded_days": 0.7,
          "sub_columns": [
            { "sub_column_uid": "sub0000001", "is_wait": false, "value_days": 8.0, "blocked_days": 1.0 },
            { "sub_column_uid": "sub0000002", "is_wait": true, "value_days": 3.5, "blocked_days": 0.0 }
          ]
        },
        { "column_uid": null, "value_days": 3.2 }
      ],
      "is_blocked": true,
      "blocked_days": 1.5
    }
  ],
  "cards": []
}
```

`columns` lists the columns that are not done, in position order.

- `wip_count` is every card not archived in the column now, under the same swimlane, label and parent filters: the count the column header holds against its WIP limit. It includes cards that have not started yet and cards without complete history, which have no sample, so it can be larger than the column's samples.
- `samples` run in that order, oldest first within a column.
- `dwell_by_column` sums the card's measured visits per column, clipped to the age clock so the values sum to `value_days`, in order of first entry, with deleted columns as `column_uid: null`.
- `is_blocked` is the card's state now, manual or by a relation.
- `blocked_days` is its manual blocked time since its age started. It is reported beside age and never subtracted from it.

**Age** starts no earlier than the card's latest reopen, so no time in a done column falls in it: a block left on from before a reopen counts from the reopen. A card without complete history has no age and counts in `excluded_incomplete_history`. An age as a whole carries no work/wait split: it spans every column the card has been in.

**Columns with sub-columns**: for a column with sub-columns the `dwell_by_column` entry also carries the split of that column's share, in the same endpoint and in the `wip_age` section of `metrics/overview/`.

- `work_days` is the card's time in the sub-columns before the last, and `wait_days` its time in the last sub-column. In a column with [`last_sub_column_is_work`](board-columns.md#last-sub-column-since-13) the last one is work too, and `wait_days` is `0`. Both are over the visits that have a sub-column record and clipped to the age window, each a number or `null`.
- `unrecorded_days` is `value_days` minus work minus wait, the time in visits without a record.
- `sub_columns` lists the stage's current sub-columns in board order as `{sub_column_uid, is_wait, value_days, blocked_days}`. `blocked_days` is the block overlap with each stay inside the age window and is never subtracted from `value_days`.
- A sub-column with no time and no blocked time for this card is omitted, so the list can be shorter than the stage's sub-columns and a card that never held a sub-column has no row for it. The omission never changes `work_days`, `wait_days` or `unrecorded_days`, which count every sub-column.
- A card with a record but no time or blocked time in any sub-column has `sub_columns: []` with `work_days` and `wait_days` of `0`.
- When no visit has a record, `work_days` and `wait_days` are `null` (never zero) and `sub_columns` is `[]`.
- `sub_columns` places time without a sub-column identity (before the first move between sub-columns, or in a removed sub-column) by position, so after an edit it can name another sub-column. When that name differs from the recorded one, the entry also carries `time_by_sub_column`, a list of `{sub_column_uid, value_days, blocked_days}` (*1.3*):
    - It is the same time as `sub_columns`. Time without an identity is matched by name: the sub-column name the card's movement into the column recorded, against the current names.
    - `sub_column_uid` is `null` when no current sub-column has that name (it was removed or renamed), when no name was recorded, or when the time was in a sub-column since removed after a move between sub-columns.
    - Entries are in board order, with the `null` entry last. There is no `is_wait`: read the work and wait totals from `work_days` and `wait_days`, which follow position.
    - It is absent when `sub_columns` already names every part.
- `work_days`, `wait_days`, `unrecorded_days`, `sub_columns` and `time_by_sub_column` are absent on columns without sub-columns and on the `column_uid: null` entry. No new parameter or permission.

The mean wait time in a column's last sub-column (`0` when the column counts it as work), over visits with a gate record, is the analytics heatmap's `swimlanes[].age_wait_avg_days_per_column`. The split for finished work is on the cycle-time samples and the dwell columns.

### `GET /api/v1/boards/{id}/metrics/dwell/`

Completed dwell time per column: the visits that closed in the range, each at its full length.

```json
{
  "definition": "how long a card stayed in one column, ...",
  "sample_size": 41,
  "excluded_incomplete_history": 0,
  "columns": [
    {
      "column_uid": "col0000001", "column_name": "Doing", "sample_size": 18,
      "percentiles": { "p50": 2.3, "p85": 6.1, "p95": null },
      "work_percentiles": { "p50": 1.4, "p85": 3.2, "p95": null },
      "wait_percentiles": { "p50": 0.8, "p85": 2.1, "p95": null },
      "wait_share": 0.4,
      "work_part_days": 1.38,
      "wait_part_days": 0.92,
      "split_sample_size": 15
    }
  ]
}
```

`columns` lists the columns that are not done, in position order, each with its own sample size and percentiles under the same sample-size rule. The individual visits are not returned.

Each column also carries `work_percentiles` and `wait_percentiles`, the same percentiles for the time before and in the stage's last sub-column. In a column with [`last_sub_column_is_work`](board-columns.md#last-sub-column-since-13), `work_percentiles` covers all the recorded time and `wait_percentiles` is zeros. Both are `null` for a stage with no sub-columns. They are also `null` for every stage when the request selected no cards (for example a swimlane filter that matches nothing), because the stage's gates are not read in that case.

Each column also splits its median into a work part and a wait part. Unlike the medians in `work_percentiles` and `wait_percentiles`, the two parts add up to `percentiles.p50` (within rounding).

| Field | Type | Description |
|---|---|---|
| `wait_share` | number or null | Sum of wait time divided by the sum of time over the visits with a sub-column record, `0` to `1`, rounded to 3 decimals |
| `work_part_days` | number or null | `percentiles.p50` minus `wait_part_days`, rounded to 2 decimals |
| `wait_part_days` | number or null | `percentiles.p50` times the share, rounded to 2 decimals |
| `split_sample_size` | integer or null | How many of the column's visits have a sub-column record, which is the sample of the split |

**Yes, but:**

- **`split_sample_size`:** it can be smaller than `sample_size`, and `0`.

All four are `null` for a stage with no sub-columns, and for every stage when the request selected no cards. The first three are also `null` while `percentiles.p50` is withheld, when fewer than 5 visits have a sub-column record (`split_sample_size` < 5, the same floor as the percentiles), and when the recorded visits have no time to split.

Each column that has sub-columns also carries `sub_columns`, one entry per current sub-column in board order. The key is absent (not `null`) for a column with no sub-columns. The same `columns` shape is returned in the dwell section of `metrics/overview/` and in each `grouping` group's `columns`.

```json
{
  "sub_columns": [
    {
      "sub_column_uid": "s4d8f2h6j9l3", "name": "Doing", "is_wait": false,
      "current_count": 3, "start_count": 2, "end_count": 4,
      "sample_size": 12, "percentiles": { "p50": 1.4, "p85": 3.2, "p95": null },
      "blocked_days": 0.8
    },
    {
      "sub_column_uid": "s7k1m5p9q2w6", "name": "Ready to pull", "is_wait": true,
      "current_count": 5, "start_count": 1, "end_count": 5,
      "sample_size": 9, "percentiles": { "p50": 0.8, "p85": 2.1, "p95": null },
      "blocked_days": 0.5
    }
  ]
}
```

| Field | Type | Description |
|---|---|---|
| `sub_column_uid` | string | Stable identifier of the sub-column |
| `name` | string | Sub-column name |
| `is_wait` | boolean | `true` when time in this sub-column counts as wait: the last one, unless the column counts it as work ([`last_sub_column_is_work`](board-columns.md#last-sub-column-since-13)). At most one per column, so a split column can have none |
| `current_count` | integer | Cards not archived in this sub-column now |
| `start_count` | integer or null | Cards here at the end of the range's first day, as cumulative flow's `start_count`; `null` when the range has no whole day yet (as cumulative flow), and then `null` in every entry |
| `end_count` | integer or null | Cards here at the end of the range's last day, never past now; `null` as for `start_count` |
| `sample_size` | integer | Closed visits in the range that spent time in this sub-column |
| `percentiles` | object | `{p50, p85, p95}` of the time those visits spent in this sub-column, in days, under the same sample-size rule; each is `null` when the sample is too small |
| `blocked_days` | number | Blocked time in this sub-column inside the range, in days, unrounded |

Limits and exceptions:

- **`blocked_days`:**
    - It is never subtracted from any time.
    - A block counts in the sub-column the card was in while blocked, so it is wait where `is_wait` is `true` and work in every other sub-column.

Counts read every card, as WIP and cumulative flow do. Percentiles are per sub-column medians of that sub-column's own time, so they need not add up to the stage's percentiles.

**Visits with no gate record** (the entering move predates gate recording, 1.3, or came before the stage had sub-columns, and no gate changed during it) have no recorded sub-column:

- They are left out of every field but `current_count`, of the stage's `work_percentiles` and `wait_percentiles`, and of the heatmap's `throughput_wait_avg_days_per_column` and `age_wait_avg_days_per_column` means.
- They still count in the stage's `percentiles`.
- They are also left out of `wait_share` and `split_sample_size` and of the heatmap's work means.
- A cycle-time sample counts such a visit's time as work, and the cycle-time `wait_share` leaves that cycle out.
- A card created directly in a column with sub-columns has a gate record (its creation movement's `to_gates_passed` is `0`), so that visit is not left out (creations recorded before 1.3 are not rewritten).

**Released planned children:** for a released [planned child](../features/child-cards.md#planned-children), `percentiles` and `sample_size` of a sub-column leave out its planned time, as the column's do: a sub-column it left before its release has no sample from that visit.

`current_count` and `blocked_days` are not clipped. `blocked_days` reads the range's block rows (as `metrics/blocked/`): `metrics/overview/` reads them once for both sections, and `metrics/dwell/` on a board with sub-columns makes one more query for them.

### `GET /api/v1/boards/{id}/metrics/blocked/`

Blocked time inside the range, under the same filters as every other metric.

```json
{
  "definition": "the time cards spent blocked, reported as its own metric: ...",
  "total": { "days": 12.75, "blocks": 9 },
  "blocked_now": 3,
  "columns": [
    { "column_uid": "col0000001", "column_name": "Doing", "days": 8.5, "blocks": 6 }
  ],
  "reasons": [
    { "reason": "Waiting on vendor", "days": 7.25, "blocks": 4 }
  ],
  "reason_count": 5
}
```

- `total` holds every block in the range, including blocks in a column that was since deleted, which no `columns` entry holds.
- `columns` lists every current column in position order, by the column the card was in when it was blocked.
- `reasons` lists the top ten reasons by days, then blocks, then name. Reasons that differ only in capitals or spacing are one reason, shown with its newest spelling. `reason_count` is how many distinct reasons there were before the cap.
- `blocked_now` is the cards, not archived and not in a done column, that are blocked now, manually or by a relation.
- Days are unrounded. A block counts for its part inside the range: an open block runs to now, or to the card's archive while it is archived, and every end stops at the end of the range. A block never counts while the card is in a done column, and counts again from a reopen (as in the [`analytics/` `blocked` object](board-analytics.md#get-apiv1boardsidanalytics)).

The `blocked` object on [`GET /api/v1/boards/{id}/analytics/`](board-analytics.md#get-apiv1boardsidanalytics) keeps its own shape, rounded and keyed by column name.

### `GET /api/v1/boards/{id}/metrics/attention/`

The cards that need attention now. The range moves only `cycle_time_percentiles`, as on `wip-age`.

```json
{
  "definition": "the cards, not archived and not in a done column, that are blocked, ...",
  "stalled_threshold_days": 7,
  "waiting_excluded": 1,
  "cycle_time_percentiles": { "p50": 4.21, "p85": 8.14, "p95": null },
  "items": [
    {
      "card_uid": "3a9f1c2d7e4b8a05", "column_uid": "col0000001", "swimlane_id": 3,
      "age_days": 15.4, "blocked_days": 6.1, "unmoved_days": 9.2, "column_age_days": 9.2, "stale_threshold_days": 7, "reasons": ["blocked", "past_p85", "stalled"],
      "block_reason": "waiting on security review"
    }
  ],
  "cards": []
}
```

- Each card not archived and not in a done column appears once, with every reason that applies, in this order:
    - `blocked`: manually or by a relation.
    - `past_p85`: in progress, and its age is greater than `cycle_time_percentiles.p85`; never when that is `null`.
    - `stalled`: it entered its current column more than that column's stale threshold ago, so swimlane moves and reorders do not reset it.
    - A [planned child](../features/child-cards.md#planned-children) is never `stalled`, and a released one counts from the later of its column entry and its release.
- `waiting_excluded` is how many cards were left out because they are [waiting until a date](cards.md#waiting-until-since-13) that has not come. A waiting card that an active relation also blocks is listed, as `blocked`, with a `null` `block_reason`.
- `block_reason` is the text of the card's manual block, trimmed of surrounding whitespace, when `reasons` includes `blocked`. It is `null` when the card is not blocked, when it is blocked only by a relation (which has no text), and when its block has no reason or only whitespace; it is never an empty string. It is free text a board member wrote, so render it as text, never as HTML.
- `age_days` is `null` for a card that is not in progress, such as one that has not left its first column or has incomplete history. `unmoved_days` counts from the card's last movement, or from its `created_at` when it has none, so it is never `null` and an old card with no history can be `stalled`. For a released planned child it counts from its release when that is later than its last movement.
- `column_age_days` is the days since the card entered its current column, else since its last move, else its creation (a released planned child from its release), rounded to 0.1. `stale_threshold_days` is that column's effective stale threshold in days, `null` for a never-stale column; a card is `stalled` when `column_age_days` exceeds it. Both are additive.
- `blocked_days` is the card's manual blocked time since its age started, the same figure as its `metrics/wip-age/` sample's `blocked_days`.
    - Every block is summed (a card blocked, unblocked and blocked again counts each block), an open block runs to now, and no time in a done column falls in the age window.
    - It is reported beside `age_days` and never subtracted from it; no reason, percentile or sort order reads it.
    - It is `null` exactly when `age_days` is `null`, and `0` for a card in progress that was never blocked.
    - `metrics/overview/` reads the block rows once for its `wip_age` and `attention` sections, so the field adds no query there; `metrics/attention/` on its own makes one query for it.
- Items run oldest first by `age_days`, then by `unmoved_days`, `null` `age_days` last, then by card.

It differs from the `stalled_cards` list on the analytics endpoint in two ways: a movement dated in the future is ignored, and a card is judged by the column it is in now, so a card whose last movement went into a done column but that is no longer in one is still listed. A card with no movement is judged the same way in both, from its creation date.

### `GET /api/v1/boards/{id}/metrics/overview/`

Every chart of the Analytics overview in one response, computed from **one** load of the board's history.

Calling `cycle-time`, `throughput`, `cumulative-flow`, `wip-age`, `dwell`, `blocked` and `attention` separately loads and replays that history seven times, which on a board with years of archived work holds several copies of it in the server process at once. The Analytics page uses this endpoint instead. The single-metric endpoints are unchanged and still answer on their own.

**Query parameters:**

- the [shared filters](#flow-metrics) (`days`, or `from_date`/`to_date`, plus `swimlane_id`, `label_id`, `parent_id`);
- `group_by` and `group_by_field_id` as on the four breakdown endpoints;
- `period` (`day` or `week`, default `week`) as on `throughput`;
- `limit` (see [Capped lists](#flow-metric-limit)), which caps each section's lists as its own endpoint does.

With an integer `limit`, `wip_age.samples` is also cut to at most 170 and each section's card list is cut to a byte budget (below). Without `limit`, or with `limit=all`, nothing is cut.

A bad value gets the same `400` (`code: invalid_query_param`) as on those endpoints. The cumulative-flow `date` drill-down is not taken here; use `metrics/cumulative-flow/?date=` for it.

```json
{
  "cycle_time": { "definition": "...", "sample_size": 12, "percentiles": { "p50": 4.2, "p85": 8.1, "p95": null }, "samples": [], "cards": [] },
  "throughput": { "definition": "...", "period": "week", "total": 12, "samples": [], "cards": [] },
  "cumulative_flow": { "definition": "...", "columns": [], "days": [], "bottleneck_column_uid": null },
  "wip_age": { "definition": "...", "sample_size": 3, "samples": [], "cards": [] },
  "dwell": { "definition": "...", "sample_size": 20, "columns": [] },
  "blocked": { "definition": "...", "total": { "days": 3.5, "blocks": 2 }, "blocked_now": 1, "columns": [], "reasons": [], "reason_count": 2 },
  "attention": { "definition": "...", "stalled_threshold_days": 7, "items": [], "cards": [] }
}
```

- Each section is exactly the response its own endpoint returns for the same query string (shortened above), except that with an integer `limit` its card list can be shorter, with `sampled: true` (the 170 cap on `wip_age.samples` and the [size budget](#flow-metric-overview-budget)). `cumulative_flow.days` can likewise be thinned, with `sampled: true` and `days_total` on `cumulative_flow`. `group_by` breaks down `cycle_time`, `throughput`, `wip_age` and `dwell`, and `period` buckets `throughput`; the other sections ignore both, as their endpoints do.
- The request succeeds or fails as a whole: there is no partial response.
- `metrics/swimlanes` is not included; the Swimlanes view calls it on its own.

<a id="flow-metric-overview-budget"></a>
**Size budget**. With an integer `limit`, the Overview cuts its card lists so that long card titles, swimlane names and user names cannot take it past 1 MiB (see the known limit below).

**Why a row count is not enough:** with 500-character emoji card titles, a 255-character emoji swimlane name and the longest user fields, one card's row in a `cards` list is about 4.2 KB. Each of the four sections that list cards passed 1 MiB on its own at `limit=300` (with 170 WIP-age samples and the other card lists nearly empty, the whole response was 1,455,667 B).

**What is measured:** the server measures the JSON response as it will send it, including an indented one (`Accept: application/json; indent=4`). The browsable API's HTML page is not held to the budget.

**Cumulative-flow days are thinned first**. The three sections with no per-card list (`cumulative_flow`, `dwell`, `blocked`) hold no card content, but `cumulative_flow.days` grows with columns times days (one count per column per day, up to 366 days). When the response does not fit:

- The Overview first keeps fewer, evenly spaced `cumulative_flow.days`. The first and last day always stay, and at least two, so the chart's start and end are unchanged.
- The section gains `sampled: true` and `days_total` (the days before the thinning), present only when it thinned.
- `columns` (`start_count`, `end_count`, `entered`, `left`, the per-week rates), `bottleneck_column_uid`, `completed` and `completed_per_week` are computed from every day and do not change. The web app says "Showing N of M days" under the chart.
- The card lists keep at least 256 KiB for themselves; the cumulative flow takes the rest of the room. If the card lists' own uncuttable parts (`columns`, `grouping`, per-period counts) are larger than that, the days are thinned further, down to two.
- `dwell` and `blocked` are never cut.

**How the card lists are cut:**

- Each list section also carries bytes no row cut removes (`wip_age.columns`, one entry per column, and each section's counts and shell), so each keeps at least its emptied size.
- The room left after those and the three aggregate sections, less a 16 KiB margin, is shared by the four sections that list cards: `wip_age` 40%, `cycle_time` 25%, `throughput` 20%, `attention` 15%. Room a small section does not use goes to the others.
- A section over its budget keeps the most rows per list that fit, chosen the same way as the `limit` cut: `wip_age.samples`, `cycle_time.samples` and `cycle_time.lead_time.samples` are downsampled (the largest quarter by value, at least one, then an even spread over the rest). Each `throughput` period's `card_uids` (and `by_group[].card_uids`) and `attention.items` keep their first entries.
- The two cycle-time lists share one row count, as do all the `throughput` lists; if not even one row fits, the lists are empty.
- The section's `cards` is rebuilt to match, and it says so with `sampled: true` (`cycle_time.sampled` and `cycle_time.lead_time.sampled` each describe their own list).
- Every count, percentile and total (`samples_total`, `items_total`, each period's `count`) is still computed from the whole set.

**By the numbers:** on the worst-case test fixture the response is 1,017,885 B and keeps 47 WIP-age samples, 56 cycle-time and lead-time samples, 46 throughput cards and 27 attention items. With ordinary titles nothing is cut.

**Known limit**: the budget is held by cutting card lists and cumulative-flow days, never by dropping a column, a column's counts or a field.

- A board still passes 1 MiB when its columns, with `cumulative_flow.days` thinned to two, reach the budget (1 MiB less the 16 KiB margin).
- That is about 0.6 KB per column across the per-column sections `cumulative_flow.columns`, `dwell.columns`, `blocked.columns` and `wip_age.columns` and two days of counts with short column names, more with long ones, so roughly a thousand to two thousand columns. The four card-list sections count at their emptied size.
- The response is then a `200` over 1 MiB, with every column and its counts, `cumulative_flow.days` thinned to the first and last day (`sampled: true`, `days_total`), the card lists left as `limit` cut them (not emptied, since no cut could bring it under the budget), and `dwell` and `blocked` whole.
- Below that point the lists are cut to fit as described above and the response stays under 1 MiB.
- This is accepted rather than fixed: a board's column count is not capped, and no per-column entry is cut or summarized, because either would remove response data. Use each section's own endpoint for such a board if one response is too large for the client.

**Permissions:** any board member (`viewer` and above), as on every `metrics/*` endpoint.

### `GET /api/v1/boards/{id}/metrics/forecast/`

Shows when the next cards may be finished, or how many may be finished by a date, from the board's own recent pace. The answer is a range of 50, 85 and 95% of simulated runs, never a single date.

It replays the finished-card counts of past whole days, picked at random, 5,000 times. The [throughput forecast](../features/analytics-flow-charts.md#throughput-forecast) page says how to read the result.

**Query parameters:** the [shared filters](#flow-metrics) (`days`, or `from_date`/`to_date`, plus `swimlane_id`, `label_id`, `parent_id`), and **exactly one** of:

| Parameter | Type | Question | Constraint |
|---|---|---|---|
| `cards` | integer | When will this many cards be finished? | `1`-`10000` |
| `by_date` | date | How many cards will be finished by the end of this day? | Tomorrow to 365 days from today, in the board's [`time_zone`](board-crud.md#boards) (UTC when it is `null`) |

Both, neither, or a value out of range is a `400` with `code: "invalid_query_param"`.

`?cards=12`:

```json
{
  "definition": "the finished cards of past whole days, replayed at random many times, to show when a number of cards was finished, or how many were finished by a date, in 50, 85 and 95% of the runs.",
  "question": "when",
  "as_of": "2026-12-26",
  "cards": 12,
  "by_date": null,
  "history": "ok",
  "sample": { "first_day": "2026-09-27", "last_day": "2026-12-25", "days": 90, "finished": 41, "finish_days": 27 },
  "minimum": { "days": 14, "finish_days": 5 },
  "finish_dates": { "p50": "2027-01-20", "p85": "2027-01-29", "p95": "2027-02-04" },
  "card_counts": null,
  "histogram": [{ "start": 18, "end": 19, "runs": 240 }],
  "runs": 5000,
  "runs_beyond_horizon": 0,
  "horizon_days": 365
}
```

With `by_date`, `question` is `how_many`, `finish_dates` and `cards` are `null`, and `card_counts` holds the numbers: `{ "p50": 14, "p85": 9, "p95": 7 }`. Every key is always present.

| Field | Meaning |
|---|---|
| `definition` | The metric definition, as text |
| `question` | `when` for `cards`, `how_many` for `by_date` |
| `as_of` | Today in the board's time zone. The runs start the day after. |
| `cards` | The requested count, `null` for `how_many` |
| `by_date` | The requested date, `null` for `when` |
| `history` | `ok`, `limited` (cards finished on fewer than 20 different days) or `insufficient` (below `minimum`) |
| `sample` | The past days the runs draw from: how many, the cards finished on them, and the days with at least one. `first_day` and `last_day` are `null`, and the counts `0`, when there is no whole day of history. |
| `minimum` | The history a result needs: at least `days` sampled days and `finish_days` days with a finished card |
| `finish_dates` | The date by which that share of runs had finished `cards` cards. A `null` date is more than `horizon_days` away. The whole field is `null` for `how_many`, and with `insufficient`. |
| `card_counts` | That share of runs finished **at least** this many cards by `by_date`. `null` for `when`, and with `insufficient`. |
| `histogram` | At most 20 bins of one width, `start` and `end` inclusive: days after `as_of` for `when`, cards for `how_many`. Each bin has `start`, `end` and `runs`. |
| `runs` | Simulated runs, `0` with `insufficient` |
| `runs_beyond_horizon` | Runs that had not finished `cards` cards after `horizon_days`. They are in no bin. |
| `horizon_days` | The furthest day a run is followed to |

**Yes, but:**

- **Direction:** a higher percentage is the more cautious answer. It is a later date, but a smaller card count.
- **Too little history:** with `insufficient` the response is still `200`, both result fields are `null`, `histogram` is empty and `runs` is `0`.
- **Which cards:** whichever finish next in the scope, including work added later, not a particular set.
- **The sample:** one entry per whole day, as in [`throughput`](#get-apiv1boardsidmetricsthroughput) with `period=day`. Today is left out. Quiet days and weekends count. When the board, swimlane, label or parent is younger than the range, the sample starts the day after its first card.
- **`parent_id`:** it reads the parent's children on this board only.
- **Same history, same answer:** the runs are seeded from the sample, so asking again changes nothing until the sample changes, usually the next day. There is no seed parameter.
- **What may change:** the number of runs, the `minimum`, and the exact values for a given history may change in a minor release, with a changelog entry. Read `runs` and `minimum` from the response.

**Permissions:** any board member (`viewer` and above), as on every `metrics/*` endpoint.

### `GET /api/v1/boards/{id}/metrics/parents/`

The parents of this board's cards that you can open: the choices for the [`parent_id` filter](#flow-metric-parent-filter), and whether `group_by=parent` has anything to show.

**Permissions:** any board member (`viewer` and above). A board you cannot access returns `404`. A parent on a board you cannot open is left out, never named or counted, so two members can get different lists.

**Query parameters:** none. The response is not paginated. The endpoint replays no history, so the [analytics limits](index.md#analytics-refusals-analytics_busy-analytics_timeout-analytics_too_large) (`analytics_busy`, `analytics_timeout`, `analytics_too_large`) do not apply to it.

```json
{
  "term": "Initiative",
  "term_plural": "Initiatives",
  "parents": [
    { "id": 118, "title": "Self-serve onboarding", "archived": false, "card_count": 6 },
    { "id": 97, "title": "Billing migration", "archived": true, "card_count": 2 }
  ]
}
```

| Field | Type | Description |
|---|---|---|
| `term` | string or null | The parent boards' singular name for a parent, when every listed parent's board sets the same one; otherwise `null`, including when the list is empty (say "Parent"). |
| `term_plural` | string or null | The same for the plural name, decided separately; `null` means say "Parents". |
| `parents` | array | Unarchived parents first, then archived ones, each group ordered by title |
| `parents[].id` | integer | The parent card's id: the value for `parent_id`. |
| `parents[].title` | string | The parent card's title. |
| `parents[].archived` | boolean | Whether the parent card is archived. |
| `parents[].card_count` | integer | That parent's live (unarchived) children on this board, whatever the range or other filters. |

**Yes, but:**

- **`parents`:** `[]` when there is none you can open.
