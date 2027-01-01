# Board columns over the API

Create, change, reorder and delete columns, and set their entry requirements and weight limits.

**Why it matters:** some column rules can refuse a card move, and others only advise.

## Columns

Column objects include a read-only `uid`, a stable 16-character hex identifier that survives rename and reorder. Any `uid` sent in a request body is ignored.

### `GET /api/v1/boards/{id}/columns/`
List all columns on the board in position order. Available to all board members.

**Ordering.** `?ordering=<field>` sorts the list; prefix `-` for descending (see [Ordering](index.md#ordering)).

Accepted fields: `id`, `uid`, `name`, `position`, `color`, `wip_limit`, `weight_limit`, `allow_card_creation`, `is_done`, `policy`, `sub_columns`, `stage_tracks`, `entry_enforcement`, `entry_requirements`, `staleness_threshold_days`, `never_stale`. Sorting by `sub_columns`, `stage_tracks` or `entry_requirements` repeats a column once per related row (a column with two sub-columns appears twice); these fields are kept only for backward compatibility. Any other value is ignored and the default order applies.

Paginated: the standard [envelope](index.md#pagination) `{ "count", "offset", "page_size", "results" }`, with `?offset` and `?page_size` (default `50`, max `200`).

### `GET /api/v1/boards/{id}/columns/{col_id}/`
Get a single column. Available to all board members.

### `POST /api/v1/boards/{id}/columns/`
Create a column. Requires board admin. *(1.3+)* A caller below admin gets `403` before the body is validated, so an invalid body from them gets no `400` field errors; a caller with no access to the board still gets `404`.

**Request** `{ "name": "Review", "color": "#8B5CF6", "wip_limit": 3, "weight_limit": null, "allow_card_creation": false, "is_done": false }`

Column objects returned by all endpoints include the following fields:

| Field | Type | Description |
|---|---|---|
| `id`, `uid` | integer, string | Database ID and stable 16-char hex UID (read-only) |
| `name` | string | Column name |
| `position` | integer | Display order (0-based); update via `reorder/` only |
| `color` | string | Hex color code, `#RRGGBB` |
| `wip_limit` | integer / null | Maximum number of cards; `null` means unlimited (binding on every API card write path except board import; see note) |
| `weight_limit` | integer / null | Maximum total card weight; `null` means unlimited (binding on every API card write path except board import; see note) |
| `allow_card_creation` | boolean | When `false`, new cards cannot be created directly in this column |
| `is_done` | boolean | When `true`, marks this column as a "done" stage used for cycle-time and throughput metrics (default: `false`) |
| `policy` | object / null | The column's written [policy](../features/column-policies.md), or `null` for none (Since 1.3) |
| `staleness_threshold_days` | integer / null | Days in this column before a card in it is stale, from 1 to 36500 (*Added in 1.3*) |
| `never_stale` | boolean | When `true`, cards in this column are never stale, default `false` (*Added in 1.3*) |
| `last_sub_column_is_work` | boolean | When `true`, time in the column's last sub-column counts as work instead of waiting, default `false` (*Added in 1.3*) |
| `class_wip_limits` | object / null | Most cards of each class of service in this column, or `null` for none (*Added in 1.3*); see [Class limits](#class-limits-since-13) |
| `effective_staleness_threshold_days` | integer / null | Read-only threshold that applies to cards in this column, in days (*Added in 1.3*) |
| `staleness_source` | string | Read-only source of the effective threshold (*Added in 1.3*) |

**Yes, but:**

- **`wip_limit`, zero and negative** *(1.3+)*: `0` also means no limit. A REST write (create or `PATCH`) of `0` or a negative value is stored and returned as `null`; JSON import accepts `0` and stores it as `null`, but rejects a negative value with `400`.
- **`wip_limit`, upgrade:** the upgrade migration `boards.0179` rewrites a `0` stored before 1.3 to `null`. A pod still on the previous release during a rolling deploy can briefly write a `0`, which is read as no limit.
- **`color`:**
    - Since 1.3 a written value must be hex: `#RGB` is accepted and stored expanded (`#abc` becomes `#aabbcc`, case kept), and anything else is `400`.
    - A value equal to the stored one is accepted as is, so rows saved before 1.3 with a non-hex color still load and can be renamed. See [Color values](board-settings.md#color-values).
- **`staleness_threshold_days`:**
    - `null` uses the board's `staleness_threshold_days`. The value is kept while `never_stale` is `true`.
    - A string of whole digits is accepted (`"14"`); `""` or whitespace stores `null`. Board admins and site admins only. Left out of the anonymous share-link payload.
- **`position`:**
    - A `PATCH`/`PUT` that changes `position` returns `400 Bad Request` (since 1.2).
    - Echoing the current value back is accepted.
- **`policy`:**
    - The shape is `{"v": 1, "entry": [...], "done": [...], "mode": "advisory"}` (or `"confirm"`).
    - Readable by every board member; only board admins can write it.
    - Left out of the anonymous share-link payload (`GET /api/share/{token}/`), whose columns carry every other field listed here.
    - See [Column policy](#column-policy-since-13).
- **`never_stale`:**
    - Board admins and site admins only.
    - Left out of the anonymous share-link payload.
- **`last_sub_column_is_work`:** see [What the last sub-column counts as](#last-sub-column-since-13).
- **`effective_staleness_threshold_days`:** `null` means cards in the column are never stale; read `staleness_source` for why.
- **`staleness_source`:**
    - The values are `done` (a done column), `never` (`never_stale` is `true`), `column` (the column's own `staleness_threshold_days`) or `board` (the board's), checked in that order.
    - The values are frozen at GA; new ones may be added, so treat an unknown value as "not stale-aware".

> When `allow_card_creation` is `false`, posting a new card to that column returns `400 Bad Request` with `{"column": "Card creation is not allowed in this column."}`.
>
> WIP and weight limits are enforced when `enforce_wip_limits` or `enforce_weight_limits` is enabled on the board. A card move, create, or restore into an over-limit column (or a PATCH raising a card's `weight` past the weight limit) returns `409 Conflict`; see the move endpoint in the [Cards API](cards.md) for the full error schema and the `?force=true` admin override. [Taking back your own move](card-moves.md#taking-back-a-move) is not checked (since 1.3). When enforcement is disabled, limits are displayed but not enforced.
>
> *(1.3+)* A column `wip_limit` of `0` is never a limit: a REST write of `0` or a negative value is stored as `null` (JSON import converts `0` the same way and rejects a negative with `400`), and a `0` stored before 1.3 is not enforced.
>
> Since 1.2 limits are checked on every API card write path except board import (REST, MCP, and the Django admin), not just the move endpoint. Board import and the operator seed commands are exempt by design: import restores a board as exported, so an imported column can hold more than its limit — see [Field Enforcement](../architecture/field-enforcement.md).

**Request fields**

| Field | Required | Description |
|---|---|---|
| `name` | Yes | At most 255 characters, unique on the board. |
| `color` | No | `#RRGGBB` or `#RGB`; default `#6B7280`. |
| `wip_limit`, `weight_limit` | No | Integer or `null` (no limit). |
| `allow_card_creation`, `is_done` | No | Booleans; both default `false`. |
| `policy`, `staleness_threshold_days`, `never_stale`, `class_wip_limits` | No | See the field table above. |

**Response** `201 Created`

```json
{
  "id": 6, "uid": "e23a806615f00a34", "name": "QA", "position": 5, "color": "#8B5CF6",
  "wip_limit": 3, "weight_limit": null, "allow_card_creation": false, "is_done": false,
  "policy": null, "sub_columns": [], "tracks": [], "entry_enforcement": null,
  "entry_requirements": [], "staleness_threshold_days": null, "never_stale": false,
  "class_wip_limits": null, "effective_staleness_threshold_days": 7, "staleness_source": "board"
}
```

**Errors**

| Status | Cause |
|---|---|
| `400 Bad Request` | `name` missing (`{"name": ["This field is required."]}`) or already used (`{"name": ["A column with this name already exists on this board."]}`), or another field is invalid. |
| `401 Unauthorized` | No valid credential. |
| `403 Forbidden` | The token lacks the `write` scope, or your board role is below admin. |
| `404 Not Found` | The board does not exist or you have no access to it. |

### `PUT /api/v1/boards/{id}/columns/{col_id}/` / `PATCH /api/v1/boards/{id}/columns/{col_id}/`
Update a column. Requires board admin. *(1.3+)* A caller below admin gets `403` before the body is validated, so an invalid body from them gets no `400` field errors; a caller with no access to the board still gets `404`.

**Writable fields:** `name`, `color`, `wip_limit` (integer or `null`), `weight_limit` (integer or `null`), `allow_card_creation` (boolean), `is_done` (boolean), and, since 1.3, `policy` (object or `null`), `staleness_threshold_days` (integer or `null`), `never_stale` (boolean), `last_sub_column_is_work` (boolean), `class_wip_limits` (object or `null`)

`PUT` and `PATCH` are both accepted. `PATCH` changes only the fields you send.

`PUT` requires `name`, as on create (`400` with `{"name": ["This field is required."]}` without it); any other writable field you leave out keeps its current value, it is not reset to its default. To change one field without resending the name, use `PATCH`.

*(since 1.3)* To save these fields together with the column's stage and track fields, all or nothing, use [`PUT .../columns/{col_id}/configuration/`](cards.md#put-apiv1boardsboard_idcolumnscolumn_idconfiguration).

#### Column staleness (since 1.3)

`staleness_threshold_days` and `never_stale` set how long a card may sit in this column before it is stale; `effective_staleness_threshold_days` and `staleness_source` report the result.

Only board admins and site admins can write them: a member `PATCH` is `403`, checked before the body. A done column may store both fields; they apply if it stops being done. Both fields are additive; MCP `list_columns` is unchanged.

The effective threshold is applied everywhere: `is_stale` (board, card, card query and share payloads), board health's stale count, the stale digest, Needs attention and the heatmap.

```json
{ "staleness_threshold_days": 14, "never_stale": false, "effective_staleness_threshold_days": 14, "staleness_source": "column" }
```

An invalid `staleness_threshold_days` returns `400` keyed to the field, with one of these messages:

| Input | Message |
|---|---|
| `0` | `Use 1 day or more. To turn staleness off here, choose Never goes stale.` |
| a negative number | `Enter a whole number of days, like 14.` |
| above 36500 | `At most 36500 days (100 years).` |
| words, booleans, other types | `Enter a whole number of days, like 14.` |
| `1.5` | `Whole days only.` |

Every change writes a board setting-change row named `column:<column uid>:staleness`, with the old and new values encoded as `""` (board default), `"14"`, `"never"` or `"never:14"`. The board's own `staleness_threshold_days` is audited the same way. A column change broadcasts the existing `column.updated` event, with the new fields; there is no new event.

<a id="last-sub-column-since-13"></a>

#### What the last sub-column counts as (since 1.3)

`last_sub_column_is_work` says how flow reports count the time cards spend in the last sub-column of a split column: `false` (the default) is waiting, `true` is work.

- It applies to all recorded time, past and future. Reports work the split out when they are read, so changing it also changes past reports, and changing it back restores them.
- With `true`, no sub-column of the column has `is_wait: true`, its wait numbers are `0` (not `null`) and all its recorded time is work. A number that is `null` for another reason (a sample that is too small, no sub-column record) stays `null`. The column's total times do not change.
- It belongs to the last position, whichever sub-column is there after an add, a removal or a reorder.
- A column with no sub-columns accepts and stores it, and ignores it.
- Board admins and site admins only (a member gets `403`). A value that is not a boolean, including `null`, returns `400` keyed to the field. Left out of the anonymous share-link payload, and not a value of `ordering`.
- A change writes a `column:<column uid>:last_sub_column_is_work` [setting-change row](board-settings.md#allow_assignee_override-since-13) and broadcasts the existing `column.updated` event.

#### Class limits (since 1.3)

A board can name one of its dropdown card fields as its class of service ([`class_of_service_field`](board-crud.md)). A column can then limit how many cards of each class it holds:

```json
{ "class_wip_limits": { "field": 12, "limits": { "Expedite": 1, "Fixed date": 3 } } }
```

- **What is counted:** the active cards in the column, in every swimlane, whose value for that field is the class. A card with no class is never counted and never refused.
- **As well as `wip_limit`, never instead of it.** An Expedite card is refused by a full column even when its class has room.
- **How strict it is** follows the board: with `enforce_wip_limits` on the write is refused and a board admin (or the card's assignee, [when enabled](card-stages.md#force-overrides-assignee-basis-reasons-and-audit-since-13)) can override it, with `enforce_wip_hard` on nobody can, and with both off the limit is shown and not enforced. [Taking back your own move](card-moves.md#taking-back-a-move) is not checked. The refusal bodies are in the [Cards API](card-moves.md#class-limits).
- **`field`** must be the board's current `class_of_service_field`, and each key of `limits` one of its choices, spelled exactly. The limits apply only while `field` is the board's class field: after the board names another field they are inactive, and they apply again if it names this one again. An inactive value still reads back, and sending it back unchanged is accepted.
- **Values** are whole numbers. `null`, `0` or a negative number means no limit for that class and is not stored, and a value with no limits left is stored as `null`. Anything else is a `400` keyed `class_wip_limits`.
- **Renaming a class** with [`choice_renames`](board-custom-fields.md#renaming-a-dimensions-choice) moves its limit to the new name. Removing a choice removes its limit, and so does changing the field away from `dropdown`. Each changed column gets a `column.updated` event.
- Board admins and site admins only (a member gets `403`). Left out of the anonymous share-link payload, and not a value of `ordering`.
- A change writes a `column:<column uid>:class_wip_limits` [setting-change row](board-settings.md#allow_assignee_override-since-13).

#### Column policy (since 1.3)

`policy` holds a column's entry criteria and definition of done. It is advisory: no card move, create or restore is ever refused because of it.

| Key | Type | Rules |
|---|---|---|
| `v` | integer | Required. Always `1`. |
| `entry` | array of strings | Entry criteria, in display order |
| `done` | array of strings | Definition of done, same rules. Default `[]`. |
| `mode` | string | `"advisory"` (default) or `"confirm"` |

**Yes, but:**

- **`entry`:** up to 8, each non-blank and at most 200 characters after trimming; default `[]`.
- **`mode`:**
    - `"confirm"` asks the web app to list the entry criteria for the mover to confirm after a drag-and-drop move into the column.
    - The server never checks it.

A criterion containing a control character (including NUL or a line break) is refused too. Any other key, a wrong `v`, or a value breaking these rules returns `400` with a `policy` error.

Criteria are stored trimmed, and a policy whose two lists are both empty is stored as `null`. Send `"policy": null` to remove it. Leaving `policy` out of a `PUT` keeps the current value.

```json
{ "policy": { "v": 1, "entry": ["Has an owner"], "done": ["Reviewed", "Docs updated"], "mode": "confirm" } }
```

The `column.updated` socket event carries the column with its `policy`, like every other field.

Setting `is_done` to `true` on the board's commitment column (or deleting it) also writes a `BoardSettingChange` row for `commitment_column_uid`, old uid to an empty string, because the stored uid then reads as unset; see [Board setting changes](board-settings.md#allow_assignee_override-since-13). Every other `is_done` change writes a `column:<column uid>:is_done` row (the commitment column being marked done writes only the `commitment_column_uid` row), and a `policy` change writes a `column:<column uid>:policy` row.

A change of `is_done` also sends `card.children_bulk_changed` to each parent board whose cards have live children in this column, so their child progress refreshes; nothing is sent when `is_done` is unchanged.

Creating a child board's column, or changing its `name`, `color` or `wip_limit` (or `staleness_threshold_days` or `never_stale`), sends one `card.children_bulk_changed` `{ "parent_ids": [] }` to each parent board with a live parent linked to a live child on that board (folded into the `is_done` frame when one is sent), so Children view shows the change.

An `is_done` change when no linked child sits in that column sends the same frame with the empty `parent_ids` list, because Children view shows `is_done` per column. See [WebSockets](websockets.md).

### `DELETE /api/v1/boards/{id}/columns/{col_id}/`
Delete a column. Requires board admin.

*(1.3+)* Swimlane not-applicable exceptions for a dimension that only this column tracked are deleted with it, and each affected lane emits `swimlane.updated`.

Since 1.2, if cards keep being created in, or moved into, the column during the delete, or the cards' link peers keep changing, it gives up after a bounded number of internal retries and returns `409 Conflict` with `{"code": "container_changed", "detail": "Cards were added while this was being deleted. Please try again."}`. Nothing is deleted; retry. A create or move targeting the column mid-delete waits for the delete, then returns `404`.

*(1.3+)* Deleting the first column also sends `card.children_bulk_changed` to each parent board whose cards have live children in the column that becomes first (the deleted column's own children are deleted with it); deleting any other column sends none. Deleting any column of a child board also sends one `card.children_bulk_changed` `{ "parent_ids": [] }` to each parent board with a live parent linked to a live child on it, so Children view drops the column. See [WebSockets](websockets.md).

### `POST /api/v1/boards/{id}/columns/reorder/`
Reorder columns. Requires board admin.

Since 1.2, a request body that is not a JSON object returns `400 Bad Request`, and an entry beyond the 64-bit integer range is a `400`.

Since 1.3, every entry must be a JSON integer: `"12"`, `1.5` and `true` are a `400`, and so is `1e999`.

**Request** `{ "order": [3, 1, 4, 2] }`. `order` must be **exactly** this board's current column IDs: every column once, no duplicates, no ID from another board.

A partial list, a duplicate, a foreign ID, or (on a board that has columns) an empty list is rejected with `400` and body `{"order": "..."}`, never partially applied. *(Since 1.2, same
rule as checklist-item reorder.)*

*(1.3+)* A reorder also releases each [planned child](../features/child-cards.md#planned-child) whose Needed column now sits at or before its parent's current column, as if the parent had reached it, and sends `card.parent_changed` (card ids only) to each affected child board.

*(1.3+)* A reorder that changes which column is first sends the same `card.children_bulk_changed` to each parent board whose cards have live children in the old or new first column. A reorder that keeps the first column sends no listed ids. Any reorder of a child board's columns sends one `card.children_bulk_changed` `{ "parent_ids": [] }` to each parent board with a live parent linked to a live child on it (none when the frame above already went there). This way Children view shows the new order. See [WebSockets](websockets.md).

---

<a id="put-apiv1boardsidcolumnscol_identry-requirements-since-13-1923"></a>

### `PUT /api/v1/boards/{id}/columns/{col_id}/entry-requirements/` (since 1.3)

Replace a column's entry requirements. **Board admin or site admin only**
(`403` otherwise).

Replace-all: the `requirements` list becomes the column's
whole list, in order (at most 10). Emits `column.updated`. A save that changes the requirements or `entry_enforcement` writes a `column:<column uid>:entry_requirements` [board setting-change row](board-settings.md#allow_assignee_override-since-13).

```json
{
  "entry_enforcement": "block",
  "requirements": [
    {"field_uid": "a1b2c3", "operator": "gt", "operand": "50000"},
    {"field_set_uid": "d4e5f6", "operator": "set_complete"}
  ]
}
```

| Field | Notes |
|---|---|
| `entry_enforcement` | Optional `warn`, `block`, `hard` or `null` |
| `requirements[].field_uid` / `field_set_uid` | Exactly one, on this board. A set takes only `set_complete`. |
| `requirements[].operator` | The comparison to apply, listed below |
| `requirements[].operand` | Required for `gt`, `gte`, `lt`, `lte`, `min_count`; refused otherwise. |

**Yes, but:**

- **`entry_enforcement`:**
    - When omitted, a column's first requirements start in `warn` and a column that already has requirements keeps its current mode (including `null`).
    - `null` keeps the rows but stops evaluating them.
    - An empty list always sets `null`.
- **`requirements[].operator`:**
    - `filled` applies to any type but checkbox.
    - `gt` / `gte` / `lt` / `lte` apply to a number: is more than, is at least, is less than, is at most the operand; `lt` and `lte` are the upper bounds.
    - `min_count` applies to multi-select, a whole number of at least 1.
    - `satisfied` applies to a dimension.
    - `set_complete` applies to a field set.
    - Checkbox fields can't be required.

Returns the column. The column object gains two read-only fields:
`entry_enforcement` and `entry_requirements` (`[{uid, field_uid, field_set_uid,
operator, operand, position}]`; `operand` is a decimal string or `null`).

The response also has `entry_requirement_warnings`: the saved requirements no card can
meet, such as a `min_count` above the field's number of choices (`[]` when there are
none). They are flagged, never refused. Items have the shape in
[Entry requirements a change touches](board-custom-fields.md#entry-requirements-a-change-touches-since-13).

A
column `PATCH` cannot write them. The public share endpoint omits both.

A save that changes a child board column's requirements or mode also sends one
`card.children_bulk_changed` `{ "parent_ids": [] }` to each parent board with a live parent linked
to a live child on that board, so the Children Move dialog's rules line refreshes. A save that
changes nothing sends none.

While any column on the board has a `satisfied` requirement, the `dimensions` [card section](board-settings.md#card-sections-since-13) cannot be turned off (`400`).

In the other direction, while `dimensions` is off a save that adds a `satisfied` requirement, or changes one into `satisfied`, is `400` with `{"requirements": {"<index>": ["Checks is off on this board, so a requirement that a check is done can't be added. Turn Checks on in Board settings, Cards first."]}}` and nothing is saved.

A `satisfied` requirement the column already has on the same field is kept on a re-save. Both checks read the switch under the board row lock, so a concurrent switch-off and requirement save cannot both succeed.

**Field sets, dry run.** `DELETE .../field-sets/{id}/?dry_run=true`
and `PATCH .../field-sets/{id}/?dry_run=true` validate, write nothing, and
return `{"affected_requirements": [{requirement_uid, column_uid, column_name,
operator, field_uid, field_name, field_set_name}]}`: the requirements whose
lane scope would widen to every lane. A `PATCH` reports them for a membership
change and for a `scope` change from `swimlanes` to `all`; a scope change also
lists the set's own `set_complete` requirements (`field_uid` and `field_name`
`null`, `field_set_name` set), because the set survives it. A delete
lists them in a separate `removed_requirements`, since they are deleted with the set.

**Card fields, dry run.** The same parameter on a card field's `DELETE`, `PATCH` or `PUT`
lists the requirements that name the field; see
[Entry requirements a change touches](board-custom-fields.md#entry-requirements-a-change-touches-since-13).

<a id="post-apiv1boardsidcolumnscol_identry-requirements-preview-since-13-2649"></a>

### `POST /api/v1/boards/{id}/columns/{col_id}/entry-requirements-preview/` (since 1.3)

A dry run of the PUT above: it takes the same body (`entry_enforcement` and
`requirements`, as in the PUT's field table), validates it the same way and
saves nothing. Board admins and site admins only. The settings editor uses it for its "N cards in {column} do not meet these
requirements today" line and its "Save and block entry?" confirm.

Entry is checked on a forward move, so the cards counted are the active
(unarchived) cards of the column just before this one in board order, each
evaluated in its own swimlane with the same lane scoping as a move.

```json
{"source_column": {"id": 11, "name": "Discovery"}, "cards": 12, "newly_blocked": 4}
```

| Field | Meaning |
|---|---|
| `source_column` | The column just before this one, or `null` for the first column (then both counts are 0). |
| `cards` | Cards in `source_column` that do not meet the proposed requirements |
| `newly_blocked` | Of those, the cards a proposed `block` or `hard` mode would refuse that the saved requirements let in today |

**Yes, but:**

- **`cards`:** 0 when the proposed mode is off (`null`) or the list is empty.
- **`newly_blocked`:**
    - "Let in today" means the saved mode is off or `warn`, or the card meets the saved rows.
    - Always 0 for a `warn` or off proposal.

The query count does not grow with the number of cards, except one value query per 1,000
cards counted. It takes no row locks and runs in no transaction: nothing is written.

| Status | When |
|---|---|
| `400` | The body is invalid, with the same field errors as the PUT, or is not a JSON object. |
| `401` | Not authenticated. |
| `403` | The caller can see the board but is not a board or site admin, or uses a personal access token without write access (this is a `POST`, although it saves nothing). |
| `404` | The board does not exist or the caller has no access to it, or the column is not on this board. |

## Weight limits (since 1.3)

Turning weight off on a board that has weight limits would otherwise leave limits nobody can see. These endpoints show what each limit would become as a card-count limit and apply the switch in one write.

Board admins only (and site admins); a member or viewer gets `403`, a non-member `404`. The permission check runs before the body is read.

### `GET /api/v1/boards/{id}/weight-limits/`

The weight limits the offered outcome acts on, each with its card-count proposal: the ones enforced now (what `card_counts` and `remove` act on), or, while the limits are switched to card counts, the ones `restore` enforces again. A stored weight limit that is not enforced (a column's, or a swimlane's that inherits the board flags, while `enforce_weight_limits` is off) is informational and not listed.

```json
{
  "limits": [
    {
      "kind": "column",
      "uid": "a1b2c3d4e5f60718",
      "name": "In progress",
      "weight_limit": 20,
      "wip_limit": null,
      "average_weight": 3.5,
      "average_source": "own",
      "proposed_wip_limit": 6,
      "keeps_wip_limit": false,
      "card_count_enforced": true,
      "card_count_hard": false
    }
  ],
  "active": true,
  "restorable": false
}
```

| Field | Type | Description |
|---|---|---|
| `limits[].kind` | string | `"column"` or `"swimlane"` |
| `limits[].uid`, `limits[].name` | string | The column's or swimlane's uid and name |
| `limits[].weight_limit` | integer | The weight limit |
| `limits[].wip_limit` | integer / null | The existing card-count limit |
| `limits[].average_weight` | number / null | Average weight of the open cards with weight above 0 that the limit counts, to one decimal; `null` when the board has none |
| `limits[].average_source` | string | `"own"` (this column's or lane's cards), `"board"` (none here, so the board's average) or `"none"` (no weighted card on the board, so an average of 1) |
| `limits[].proposed_wip_limit` | integer | `ceil(weight_limit / average)`, at least `1` |
| `limits[].keeps_wip_limit` | boolean | `true` when a `wip_limit` is already set; `card_counts` keeps it |
| `limits[].card_count_enforced` | boolean | `true` when the row's card-count limit is enforced |
| `limits[].card_count_hard` | boolean | `true` when that card-count limit is hard (`enforce_wip_hard`, or a swimlane whose own `limit_enforcement` is `hard`): a forced move refuses it even for an admin, where the weight limit could be overridden |
| `active` | boolean | Whether any weight limit is enforced now (a swimlane with its own `limit_enforcement` counts, even with `enforce_weight_limits` off) |
| `restorable` | boolean | Whether the limits were switched to card counts and `restore` enforces at least one of them again |

**Yes, but:**

- **`limits[].card_count_enforced`:**
    - That limit is the `proposed_wip_limit` that `card_counts` sets, or the `wip_limit` it keeps.
    - Enforced means a column on a board with `enforce_wip_limits` or `enforce_wip_hard` on, a swimlane with its own `limit_enforcement`, or a swimlane inheriting such a board.
    - `false` means it is informational: `card_counts` never turns WIP enforcement on, so nothing refuses a move by it.

### `POST /api/v1/boards/{id}/weight-limits/`

One atomic write, recorded in the board's setting changes.

**Request** `{ "action": "card_counts" }`

| Field | Type | Required | Description |
|---|---|---|---|
| `action` | string | yes | `card_counts`, `remove` or `restore` (below) |

**Yes, but:**

- **`action`, scope:** `card_counts` and `remove` act only on the weight limits enforced now.
- **`action`, `card_counts`:** the weight limits are kept but inactive (`enforce_weight_limits` off, `weight_limits_suspended` on, swimlanes with their own `limit_enforcement` included), the Weight [card section](board-settings.md#card-sections-since-13) is turned off, and each enforced column or swimlane limit with no `wip_limit` gets its `proposed_wip_limit`.
- **`action`, `remove`:** the enforced weight limits are cleared (cannot be restored; card weights are kept), any earlier switch to card counts is ended (`weight_limits_suspended` off), and the Weight section is turned off.
- **`action`, `restore`:** only after `card_counts`. The suspension ends, `enforce_weight_limits` goes back to the value it had before the switch (it stays off if it was off, and then only swimlanes with their own `limit_enforcement` enforce their weight limit again). A switched board that was [imported](board-export-json.md) is the exception: restore turns `enforce_weight_limits` on. The Weight section goes back on, and the card-count limits are kept (a restore never overwrites them, including any edited since the switch).
- **`action`, WIP:** `card_counts` never changes WIP enforcement: see `card_count_enforced` and `card_count_hard`.

**Response** `200`

```json
{
  "action": "card_counts",
  "limits": [ { "kind": "column", "uid": "a1b2c3d4e5f60718", "name": "In progress", "weight_limit": 20, "wip_limit": null, "average_weight": 3.5, "average_source": "own", "proposed_wip_limit": 6, "keeps_wip_limit": false, "card_count_enforced": true, "card_count_hard": false } ],
  "board": { "id": 12, "enforce_weight_limits": false, "weight_limits_suspended": true, "card_sections": { "weight": false } }
}
```

`limits` are the limits the action acted on, as they were before it. `board` is the board object (abbreviated here).

| Status | Reason |
|---|---|
| `400` | `action` missing or not one of the three values |
| `401` | Not authenticated |
| `403` | Not a board admin |
| `404` | Board not found or not visible to you |
| `409` | `{"code": "nothing_to_restore", "detail": "..."}`: `restore` without a prior `card_counts`, or with no kept weight limit that the restore would enforce |
| `409` | `{"code": "no_enforced_weight_limit", "detail": "..."}`: `card_counts` or `remove` when no weight limit is enforced; nothing changes |

Broadcasts `board.updated`, plus `column.updated` and `swimlane.updated` for each row whose limits changed ([WebSockets](websockets.md)). The `card_counts` action that changes a column also sends `card.children_bulk_changed` `{ "parent_ids": [] }` to each parent board linked to this board, the [Children view](board-parents.md#get-apiv1boardsidchildren-view) re-read ping; `remove` and `restore` send none.

<a id="always_show_column_rules-since-13-3174"></a>

## `always_show_column_rules` (since 1.3)

Boolean, default `false`. The board lock for column rules: when `true`, everyone on the board sees each column's rules (its entry requirements and stale threshold) all the time. When `false`, each person's own [`show_column_rules`](authentication.md#get-apiv1authme) decides, and a person who has not chosen sees a column's rules when a card is headed into it.

- Only board admins can change it, through `PATCH /api/v1/boards/{id}/` (or `POST /api/v1/boards/` when creating); members, collaborators and viewers get `403`.
- Display only: it changes no rule, and column rules are in every role's payload whatever it says.
- It is on `GET /boards/{id}/` and `/full/`, and on the `board.updated` event, so members pick up a change live.
- Every change is recorded as a [board setting change](board-settings.md#allow_assignee_override-since-13).
- Carried by JSON export and import. Not on the public share payload.
