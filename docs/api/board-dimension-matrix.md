# Dimension matrix over the API

Read one row for each live card and one cell for each dimension field.

## `GET /api/v1/boards/{id}/dimension-matrix/`

!!! info "Since 1.3"

The dimension matrix read: one row per live card on the board, one cell per
[dimension field](../features/dimension-fields.md#dimension-fields-13). Sorting, filtering, the
header counts and the group totals are all computed on the server, over every
card that matches the filters, so the order on page 1 and page 11 agrees and a
count never covers only the loaded page.

**Minimum role:** any role on the board, viewer included. Not available on
share links. Read-only: it adds no event type, since `card.updated` carries
everything a loaded row needs to be patched.

**Query parameters** (all optional). A parameter that is present must be valid:
an empty or malformed value is a `400`, never "no filter".

| Name | Meaning |
|---|---|
| `dims` | Comma list of dimension field ids |
| `sort` | `<field_id>:age`, `<field_id>:state`, `attention` or `sitting`. Default: board order |
| `group` | `none` (default), `column` or `lane` |
| `seg` | Repeatable, one per field: `<field_id>:<resolution>[,<resolution>]` |
| `unassigned` | Comma list of dimension field ids: keep cards whose dimension is open or not set and whose plan has no owner. |
| `stale` | Comma list of dimension field ids: keep cards whose dimension is open or not set and unchanged for the board's `staleness_threshold_days` (a set value ages from its `changed_at`; an unknown `changed_at` or an unset value ages from `column_entered_at`). |
| `outstanding` | `true` or `false` (default) (*Added in 1.3*) |
| `column`, `lane`, `label` | Comma lists of ids, at most 100 per parameter |
| `label_match` | `any` (default) or `all` (*Added in 1.3*) |
| `assignee` | Comma list of user ids; `none` matches unassigned cards. |
| `priority` | Comma list of `low`, `medium`, `high`, `urgent`. |
| `due` | *Added in 1.3*. `overdue`, `today`, `this_week` or `none` (no due date) |
| `due_from`, `due_to` | Inclusive `YYYY-MM-DD` bounds on the due date (*Added in 1.3*) |
| `blocked` | `true` or `false` (default); `1` and `0` are accepted too (*Added in 1.3*) |
| `planned` | `hide` or `only`. *Added in 1.3*. Hides planned children, or keeps only them. |
| `join` | `and` (default) or `or` (*Added in 1.3*) |
| `search` | Title or description contains this text (case-insensitive). |
| `cursor` | The previous page's `next_cursor`, sent with the same other parameters. |
| `page_size` | Rows per page, `1` to `200` (default `50`). |

**Yes, but:**

- **`sort`:**
    - `<field_id>:age` is oldest in its state first (a card with no evidence of age last); `<field_id>:state` is not set, open, done, not applicable.
    - `attention` is most dimensions needing attention first; `sitting` is longest since the card's most recent dimension change first (no evidence of age last).
    - Every sort breaks ties on board order (column, lane, card position, id), so the cursor never skips or repeats a card.
- **`due`:**
    - `overdue` is due before today in the instance time zone, on an open card in a column that is not Done, planned children excluded (the shared overdue rule). `this_week` is today and the next 6 days, instance time zone.
    - A client that wants "today" in the viewer's time zone sends `due_from` / `due_to` instead, as the web app does.
- **`dims`:**
    - The ids set the cells in `rows[].dimensions` and the keys of `counts`, in this order.
    - Default: every dimension field of the board, in field order.
- **`group`:** with a group, rows are ordered by group first and `groups` is filled.
- **`seg`:**
    - Resolutions are from `open`, `not_set`, `done`, `not_applicable`.
    - It keeps cards whose cell has one of them.
    - This is the [Resolution filter](../features/dimension-fields.md#dimension-filters), so a link means the same in Cards and Matrix.
    - The same field twice is a `400`.
- **`outstanding`:**
    - `true` keeps cards with at least one shown dimension (those in `dims`) open or not set, the cards with an outstanding check.
    - `counts`, `groups` and `total` cover the narrowed set.
    - Any other value is a `400`.
- **`column`, `lane`, `label`:**
    - `label` keeps a card with any of the labels (all of them with `label_match=all`).
    - `lane` keeps cards in the listed lanes; an id that matches no lane (such as `0`) matches no card.
- **`label_match`:** `all` keeps a card that carries every label in `label`, the Filter panel's default.
- **`due_from`, `due_to`:**
    - Either bound is optional (the Filter panel's Custom range).
    - With `due`, both apply.
- **`blocked`:** `true` keeps blocked cards: a manual block, or a `blocks` relation from a card still on the board.
- **`join`:**
    - With `or` a card matches when any one of `assignee`, `label`, `priority`, the due filters (one together), `blocked`, `planned`, or one field's `seg`/`unassigned`/`stale` filters (one per field; all of that field's filters must pass) matches.
    - `search`, `column`, `lane` and `outstanding` always narrow.

Every field id in `dims`, `sort`, `seg`, `unassigned` and `stale` must be a
dimension field of this board: an unknown id, a non-dimension field or another
board's field is a `400`, not ignored. `seg`, `unassigned` and `stale` may name
a field that is not in `dims`: it still filters the cards, but gets no cell and
no `counts` entry. A `cursor` longer than 512 characters is a `400`.

A `due`, `blocked`, `planned`, `join` or `label_match` value outside its list, or
a `due_from` or `due_to` that is not a real `YYYY-MM-DD` date (an empty value
included for all of these), is a `400` `invalid_query_param`. The `detail` names
the parameter, for example `planned must be one of ['hide', 'only'].` or
`due_from must be a date (YYYY-MM-DD).`.

An empty `column`, `lane` or `label`
list, a non-numeric id, or more than 100 ids is also a `400`, with
`lane must be a list of ids.` (naming the parameter). These filters add no
queries, so the query count stays flat.

**Cursor pages (*since 1.3*).** A request with a `cursor` reads the order,
`counts`, `groups` and `total` that your own first page computed, plus fresh cells for
its own rows. Page 1 (no `cursor`) always recomputes from current data.

- **Scope:** the snapshot is per user and role, and keyed on every parameter except
  `page_size` and `cursor`. Nobody else's request reads it.
- **Freshness:** a write that broadcasts a board event discards it, so the next page
  recomputes. A change that does not (a write outside the board's event stream) and
  time-based filters such as `Stale` and the `due` presets can lag by up to
  `DIMENSION_MATRIX_CACHE_TTL_SECONDS` (default `120`; `0` turns the cache off).
- **Consistency:** pages can reflect the matched set as of page 1. A card archived or
  deleted since then drops out of the page; `total` can then exceed the rows you
  receive.
- **Unchanged:** response shape and cursor semantics. A failure reading or writing
  the snapshot falls back to a full recompute. A full Valkey outage still fails the
  endpoint's own rate limit closed with a `500`; see
  [If Valkey goes down](../administration/sizing.md#if-valkey-goes-down).

**Response `200 OK`**

```json
{
  "dims": [12, 13],
  "rows": [
    {
      "id": 501,
      "title": "Acme rollout",
      "column": 3,
      "swimlane": 7,
      "assignee": 42,
      "priority": "high",
      "due_date": "2026-12-15",
      "is_blocked": false,
      "column_entered_at": "2026-11-20T09:00:00Z",
      "needs_attention": 1,
      "sitting_days": 8,
      "child_count": null,
      "dimensions": {
        "12": {
          "value": "Pending",
          "resolution": "open",
          "changed_at": "2026-11-20T09:00:00Z",
          "owner_id": 42,
          "target_date": "2026-11-25",
          "needs_attention": true,
          "lane_rule": false,
          "blocks_column_id": 4
        },
        "13": {
          "value": "Approved",
          "resolution": "not_applicable",
          "changed_at": null,
          "owner_id": null,
          "target_date": null,
          "needs_attention": false,
          "lane_rule": true,
          "blocks_column_id": null
        }
      }
    }
  ],
  "counts": {
    "12": {"open": 12, "done": 20, "na": 5, "unset": 3},
    "13": {"open": 4, "done": 30, "na": 6, "unset": 0}
  },
  "groups": [],
  "total": 40,
  "next_cursor": "WzMsMyw..."
}
```

| Field | Meaning |
|---|---|
| `dims` | The field ids the cells and counts cover, in order. |
| `rows[]` | The page of cards |
| `rows[].dimensions[id]` | The card's state on one dimension field |
| `counts[id]` | `open`, `done`, `na`, `unset` over every card that matches the filters, not just the page |
| `groups[]` | Empty with `group=none`. Otherwise every column (or lane) in board order |
| `total` | Cards matching the filters. |
| `next_cursor` | Opaque cursor: send it back as `cursor` for the next page |

Limits and exceptions:

- **`rows[]`:**
    - Fields: `id`, `title`, `column`, `swimlane`, `assignee` (a user id or `null`), `priority`, `due_date`, `is_blocked` (a manual block) and `dimensions` (keyed by field id).
    - `column_entered_at` is `null` in a done column or with no recorded visit. `needs_attention` is how many of the board's dimension fields need attention.
    - `sitting_days` is whole days since the most recent dimension change, else since `column_entered_at`; `null` with neither. `child_count` is live children, `null` unless the board's cards can have children.
- **`rows[].dimensions[id]`:**
    - `value` is the card's own choice (`null` when unset; kept under a lane exception). `resolution` is `open`, `not_set`, `done` or `not_applicable`.
    - `changed_at` is when the value last changed (`null` when unknown or unset). `owner_id` and `target_date` come from the [dimension plan](cards.md#dimension-plans-since-13).
    - `needs_attention` is open or not set, and the plan's target date is before today in [`INSTANCE_TIMEZONE`](../administration/configuration-features.md#instance-time-zone), UTC by default (*since 1.3*).
    - `lane_rule` means the card's lane marks this dimension not applicable, so `resolution` is `not_applicable`.
    - `blocks_column_id`, when open or not set, is the nearest later column whose [entry requirements](cards.md#entry-requirements-since-13-1923) this cell does not meet in the card's lane, else `null`. Only a column whose `entry_enforcement` is `block` or `hard` counts: a `warn` column lets the card in.
- **`counts[id]`:**
    - It ignores that field's own `seg` filter (so the header can show every segment), but applies every other filter.
    - With `join=or` (*1.3*) the same holds: a card counts in its own segment of that field when it would match with that field's `seg` letting its state through.
- **`groups[]`:**
    - Each has `key` (its id), `total` (matching cards in it) and `not_ready` (matching cards that do not meet a dimension entry requirement of the next column, whether it warns or blocks). A column whose `entry_enforcement` is `null` keeps its requirements but does not check them, so it counts none.
    - Column groups add `next_column_id` (`null` for the last column) and, *added in 1.3*, `not_ready_field_ids` (the shown dimensions, in `dims` order, whose entry requirement for the next column a matching card in the group does not meet).
    - Lane groups add `not_applicable_field_ids` (the dimensions the lane marks not applicable).
- **`next_cursor`:**
    - `null` on the last page.
    - A cursor from a request with a different `sort` or `group` is a `400` or reads from a different position.

A swimlane's not-applicable exception wins over the card's value: the cell
reads `not_applicable` with `lane_rule: true` and counts as `na`. A value whose
choice has no mapped resolution, or a choice since removed, is `open`.

**Errors**

| Status | Body | Condition |
|---|---|---|
| `400 Bad Request` | `{"detail": "...", "code": "invalid_query_param"}` | A request the endpoint cannot accept, listed below |
| `401 Unauthorized` | `{"detail": "..."}` | Not authenticated |
| `404 Not Found` | `{"detail": "..."}` | No such board, or no access |
| `429 Too Many Requests` | `{"detail": "Request was throttled. ...", "code": "throttled"}`, `Retry-After` header | Throttle scope `dimension_matrix` |
| `503 Service Unavailable` | `{"code": "analytics_busy", "detail": "..."}`, `Retry-After` header | No analytics slot came free in time |
| `503 Service Unavailable` | `{"code": "analytics_timeout", "detail": "..."}` | The request ran past `ANALYTICS_MAX_SECONDS` |

Limits and exceptions:

- **`400 Bad Request`:**
    - A malformed or empty parameter.
    - An unknown `sort`, `group` or resolution.
    - The same field twice in `seg`.
    - A field id that is not a dimension field of this board.
    - `page_size` outside 1 to 200.
    - A `search` with a NUL character.
    - A `cursor` this endpoint did not issue.
- **`429 Too Many Requests`:**
    - The limit is 60 requests per minute per user in production.
    - Cursor pages count too.
- **`503 Service Unavailable`:**
    - The Matrix view uses the same request limits as the other analytics reads. See [Analytics refusals](index.md#analytics-refusals-analytics_busy-analytics_timeout-analytics_too_large).
    - Cursor pages take a slot too.
    - A bad parameter is still a `400`, and a board you can't open a `404`, whatever the limits.

**Cost.** A fixed number of queries whatever the page size or card count: the
board and your role, the dimension fields, columns, lanes, lane exceptions,
entry requirements, cards, dimension values and plans (plus one child count
query on a board whose cards can have children). The whole filtered set is
ordered and counted in memory, so the work grows with the board's live cards
times its dimension fields. A cursor page served from a snapshot reads only its own
rows' values and plans.
