# Computed values over the API

Define computed values on a board and read their results.

**Why it matters:** the server works out each computed value, so clients read the numbers instead of calculating them.

## Computed values (since 1.3)

Per-board definitions of a number the swimlane band shows for each row: an aggregate (sum, average, minimum, maximum, count) of a card number custom field over the cards in that swimlane.

*(1.3+)* A definition can instead be a **Summary widget** (`placement: "summary"`), grouped by swimlane, by column, or by the choices of a dropdown field (`group_by`). The Summary tab shows them above its table to members and viewers, never on share links (a swimlane value can opt in with `show_on_share_link`, below); see [Summary widgets](../features/computed-values.md#summary-widgets).

These routes follow the 1.0+ compatibility rules from 1.3.0 GA (they may change before GA). The server computes every value; clients read definitions from the CRUD routes and numbers from `results/`.

Results are not part of `GET /api/v1/boards/{id}/full/`. For the user-facing behavior see [Computed values](../features/computed-values.md).

**Permissions:** any role with access to the board (viewers included) reads. Writes (create, update, delete, reorder) need board admin, owner or site admin; any lower role gets `403` before the body is validated, so an invalid body does not answer `400` for them.

A board the caller cannot read answers `404` on every route, and a definition id from another board is a `404`. An unauthenticated request gets `401`.

**Limits:** at most **8** swimlane values and, separately, at most **8** Summary widgets per board. `placement` is fixed when a definition is created, so a definition cannot move between the two caps.

The list is unpaginated (at most 16 rows) and always in position order; `?ordering=` is ignored, here and in the published schema. Both placements share one position space: `reorder/` may list the definitions of one placement only, and the others keep their relative order after them.

| Field | Type | Read-only | Description |
|---|---|---|---|
| `id` | integer | yes | Database primary key |
| `uid` | string | yes | Stable 16-character UID |
| `position` | integer | yes | Band order; set on create (appended) and changed only via `reorder/` |
| `label` | string | no | Label on the band, at most 24 characters |
| `aggregate` | string | no | `"sum"` (default), `"average"`, `"min"`, `"max"` or `"count"` |
| `field` | integer \| null | no | Id of a **number** custom field on this board |
| `card_scope` | string | no | `"all"` (default), `"open"` (cards not in a done column), `"label"` or `"columns"` |
| `scope_label` | integer \| null | no | Label id on this board |
| `scope_column_ids` | integer[] | no | Column ids on this board, at most 50 |
| `filter_mode` | string | no | `"follow"` (default; counts only the shown cards while a board filter is on) or `"whole_lane"` (always counts every card in the lane) |
| `placement` | string | no | `"swimlane"` (default; the band) or `"summary"` (a Summary widget) |
| `group_by` | string | no | What `groups` in `results/` is broken down by: `"swimlane"` (default), `"column"` or `"field"` |
| `group_field` | integer \| null | no | Id of a **dropdown** custom field on this board |
| `show_on_share_link` | boolean | no | Optional, default `false` |
| `version` | string | yes | A 16-character hex hash of what the value's number depends on |
| `created_at` | string | yes | ISO 8601 creation timestamp |
| `updated_at` | string | yes | ISO 8601 last-update timestamp |

**Yes, but:**

- **`version`:**
    - *since 1.3*: it covers `aggregate`, `field`, `card_scope`, `scope_label`, `scope_column_ids` (as a set), `filter_mode`, `group_by` and `group_field`. Not the label, position, placement, `show_on_share_link` or timestamps, so a rename keeps it.
    - Each entry of [`results/`](#get-apiv1boardsidcomputed-valuesresults) carries the `version` it was computed for; show a result only under a definition with the same `version`. Compare it as an opaque string: how it is computed may change.
- **`label`:** empty or blank derives one on the server, e.g. `"Seats total"`, `"Average Seats"`, `"Lowest Seats"`, `"Highest Seats"`, `"Seats count"` (`"Card count"` with no field).
- **`field`:**
    - Required unless `aggregate` is `"count"`.
    - With `"count"` and no field, counts cards.
- **`scope_label`:**
    - Required when `card_scope` is `"label"`.
    - Reset to `null` when the scope changes to another value.
- **`scope_column_ids`:**
    - At least one is required when `card_scope` is `"columns"`.
    - Reset to `[]` when the scope changes to another value.
- **`placement`:**
    - Set on create only: a `PATCH` or `PUT` with a different value is a `400` (`{"placement": ["The placement cannot change. Remove this value and add a new one."]}`).
    - Sending the current value is accepted.
- **`group_by`:**
    - `"column"` is the column, not its sub-columns; `"field"` is the choices of `group_field`.
    - A `"swimlane"` placement only accepts `"swimlane"` (`400` otherwise).
- **`group_field`:**
    - Required when `group_by` is `"field"`; reset to `null` for any other `group_by`.
    - The field type is checked only when the request sends `group_field`: a field retyped later keeps the widget, whose `groups` is then empty.
    - Deleting the field deletes the widget and sends `computed_value.deleted`.
- **`show_on_share_link`:**
    - `true` shows the value's per-lane numbers to share-link visitors in the `computed_values` key of [`GET /api/share/{token}/`](board-members.md#get-apisharetoken).
    - Only a swimlane value can opt in: `true` on a `placement: "summary"` widget is a `400` (`{"show_on_share_link": ["Summary widgets are not shown on share links."]}`).

```json
{
  "id": 12,
  "uid": "3a9f1c2d7e4b8a05",
  "position": 0,
  "label": "Seats total",
  "aggregate": "sum",
  "field": 31,
  "card_scope": "open",
  "scope_label": null,
  "scope_column_ids": [],
  "filter_mode": "follow",
  "placement": "swimlane",
  "group_by": "swimlane",
  "group_field": null,
  "show_on_share_link": false,
  "version": "5f0c2e9a41d7b386",
  "created_at": "2026-11-20T14:02:11.482913Z",
  "updated_at": "2026-11-20T14:02:11.482913Z"
}
```

### `GET /api/v1/boards/{id}/computed-values/`
List the board's definitions in position order. Any board role.

Returns a plain JSON array of the objects above (no pagination envelope). Optional `?placement=swimlane` or `?placement=summary` lists one placement; omitted lists both. Any other value is a `400` (`{"placement": "Expected one of: swimlane, summary."}`).

### `GET /api/v1/boards/{id}/computed-values/{value_id}/`
Get one definition. Any board role. `404` for an id on another board.

### `POST /api/v1/boards/{id}/computed-values/`
Create a definition. Board admin or above. Returns `201` with the object above.

**Request** `{ "aggregate": "sum", "field": 31, "card_scope": "label", "scope_label": 7, "filter_mode": "whole_lane" }`

A Summary widget grouped by a dropdown field *(#2664)*: `{ "placement": "summary", "aggregate": "count", "group_by": "field", "group_field": 33 }`

All fields are optional except as noted in the table (`field` for any aggregate but `"count"`, `scope_label` / `scope_column_ids` for their scopes). `position` is server-assigned and ignored if supplied.

**Errors:**

- `400 Bad Request` if any of these holds:
    - `field` is missing for a non-count aggregate, is not on this board (the same `Invalid pk` error as an id that does not exist, so no other board's ids can be probed), or is not a number field (`"Only number fields can be aggregated."`);
    - `group_by` is not `"swimlane"` on a swimlane placement (`{"group_by": ["Swimlane values are always grouped by swimlane."]}`);
    - `group_field` is missing for a `"field"` grouping (`{"group_field": ["Choose a dropdown field to group by."]}`), not on this board (the same `Invalid pk` error) or not a dropdown field (`"Only dropdown fields can group values."`);
    - `scope_label` is missing for a `"label"` scope or not on this board;
    - `scope_column_ids` is empty for a `"columns"` scope or names a column not on this board;
    - `label` is over 24 characters;
    - the board is at the cap of the definition's placement: `{"detail": "This board has 8 of 8 swimlane values, the most allowed. Remove one to add another."}` or `{"detail": "This board has 8 of 8 Summary widgets, the most allowed. Remove one to add another."}`.
- A field or label deleted while the request was in flight answers the same `400` as an id that does not exist.
- `400 Bad Request` *(since #3224)* if `show_on_share_link` is `true` on a Summary widget (`{"show_on_share_link": ["Summary widgets are not shown on share links."]}`).
- `403 Forbidden` below board admin; `404 Not Found` without access to the board.

### `PATCH /api/v1/boards/{id}/computed-values/{value_id}/` / `PUT /api/v1/boards/{id}/computed-values/{value_id}/`
Update a definition. Board admin or above. Writable fields are the ones marked not read-only above.

`PATCH` changes only the fields you send; `PUT` is also accepted and leaves any field it omits unchanged. The same rules and `400` errors as create apply, checked against the merged result. `403` below admin, `404` for an unknown id or a board without access.

### `DELETE /api/v1/boards/{id}/computed-values/{value_id}/`
Delete a definition. Board admin or above.

Returns `204`. Deleting the number custom field a definition reads, or the dropdown field it groups by, deletes the definition too, and sends `computed_value.deleted` for it.

### `POST /api/v1/boards/{id}/computed-values/reorder/`
Reorder definitions. Board admin or above. `POST` only.

**Request** `{ "order": [14, 12, 13] }`: definition ids in the new order. Ids from another board are ignored; ids the body leaves out keep their relative order after the listed ones. A body that is not a JSON object, an `order` that is not a list, or an entry that is not an integer in range is a `400`.

**Response** the full list in the new order (plain array).

### `GET /api/v1/boards/{id}/computed-values/results/`
Every definition's value for every swimlane of the board, computed on the server over unarchived cards, in position order. Any board role.

| Query parameter | Description |
|---|---|
| `cards` | Optional. Comma-separated ids of the cards a board filter shows, at most 1000 |
| `hidden` | Optional comma-separated ids of the cards a board filter hides, at most 1000 |
| `placement` | Optional `swimlane` or `summary`: only that placement's definitions |

**Yes, but:**

- **`hidden`:** use whichever list is shorter.
- **`placement`:**
    - Omitted: both placements.
    - Any other value is a `400` (`{"placement": "Expected one of: swimlane, summary."}`).

Send at most one of the two. Definitions with `filter_mode: "follow"` then count only the shown cards and return `"shown_only": true`; `"whole_lane"` definitions ignore the list.

Ids that are not unarchived cards of this board match nothing. With neither parameter every definition counts every card in scope.

*(since #3228)* Each entry carries `version`: the definition [`version`](#computed-values-since-13) its numbers were computed for. A client whose definition list is behind an edit (its `computed_value.updated` not yet received) gets a `version` that differs from the one it holds. Hold that entry back until the definitions catch up, rather than showing the new number under the old label.

```json
[
  {
    "id": 12,
    "uid": "3a9f1c2d7e4b8a05",
    "version": "5f0c2e9a41d7b386",
    "shown_only": false,
    "lanes": [
      {"swimlane_id": 4, "value": 870, "cards": 9, "without_number": 1},
      {"swimlane_id": 5, "value": null, "cards": 0, "without_number": 0}
    ],
    "group_by": "swimlane",
    "groups": [
      {"kind": "swimlane", "id": 4, "choice": null, "value": 870, "cards": 9, "without_number": 1},
      {"kind": "swimlane", "id": 5, "choice": null, "value": null, "cards": 0, "without_number": 0}
    ]
  }
]
```

Every result carries `lanes` (one entry per swimlane, whatever the definition's `group_by`) and `group_by` and `groups`.

`groups` follows `group_by`:

- every swimlane, or every column, in board order and always present, even at zero cards;
- or every choice of the dropdown field in the field's order, even at zero cards, then `"other"` (stored values that are no longer one of the field's choices) and `"none"` (no value or a blank one), each only when it has cards.

`groups` is `[]` when a `"field"` grouping's field is no longer a dropdown. Grouping by swimlane gives the same numbers as `lanes`, filter included.

| Group field | Type | Description |
|---|---|---|
| `kind` | string | `"swimlane"`, `"column"`, `"choice"`, `"other"` or `"none"` |
| `id` | integer \| null | The swimlane or column id; `null` for the other kinds |
| `choice` | string \| null | The dropdown choice; `null` for the other kinds |
| `value` | number \| null | As for a lane |
| `cards` | integer | Cards in scope in this group |
| `without_number` | integer | As for a lane |

| Lane field | Type | Description |
|---|---|---|
| `swimlane_id` | integer | The swimlane |
| `value` | number \| null | The aggregate, or `null` when no card in scope has a number (shown as an em dash) |
| `cards` | integer | Cards in scope in this swimlane |
| `without_number` | integer | Cards in scope with no numeric value for the field; left out of the aggregate |

**Yes, but:**

- **`value`:** a count is never `null`.

**Errors:** `400 Bad Request` if both `cards` and `hidden` are sent (`{"detail": "Send cards or hidden, not both."}`), more than 1000 ids are sent, an entry is not a card id, or `placement` is not a placement; `404` without access to the board.

**WebSocket:** definition changes arrive as `computed_value.*` events ([reference](websocket-events-fields.md#computed-value-events-since-13)); the numbers do not, so re-read `results/` on card and swimlane events.

---
