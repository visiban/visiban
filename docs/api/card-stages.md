# Sub-columns and force overrides

<a id="gated-stages-and-force-overrides"></a>

Configure sub-columns and tracks, record sub-column passes (`gates_passed`) on a move, and understand forced limit overrides.

**Why it matters:** sub-column progress is recorded but never refuses a move. Limits can, and each override of a limit is recorded.

<a id="sub-columns-and-gate-transitions-13-1102"></a>

## Sub-columns and gate transitions (1.3)

<a id="gated-stages-and-gate-transitions-13-1102"></a>

**Stability:** new in 1.3. The fields below are additive; the `stage` action is a first-release surface and may gain optional keys in a minor release, but no existing key will change meaning.

### Move: `gates_passed`

`POST /api/v1/boards/{board_id}/cards/{card_id}/move/` accepts an optional `gates_passed` integer: the index of the sub-column the card should end in on the target column (`0` = first sub-column).

| Case | `gates_passed` omitted | `gates_passed` sent |
|---|---|---|
| Same column (reorder or lane change) | Unchanged | Each gate crossed is passed or reopened; no movement is written and no WIP limit is checked |
| New column | Card starts at `0` | Applied as passing that many gates, one record each, linked to the movement |

An invalid value (a boolean, a non-integer, a negative number, past the column's last sub-column, or above `0` on a column with no sub-columns) is a `400`:

```json
{"code": "invalid_gates_passed", "detail": "gates_passed must be between 0 and 2 for this column.", "max_gates_passed": 2}
```

A non-integer `gates_passed` omits `max_gates_passed`.

<a id="move-gate_reason"></a>**`gate_reason`** (optional string): why the card goes back. It is stored as `reason` on every `reopen` transition the move writes.

- Leading and trailing spaces are removed; a string of at most 500 characters, no NUL bytes. Otherwise `400 {"code": "invalid_gate_reason", "detail": "gate_reason: ..."}` and the card does not move.
- Omitted, `null` or blank stores `""`. It is never required.
- Ignored when the move reopens no gate: a move forward, into another column, or a reorder.
- Visible to everyone on the board, in the change feed, webhooks, the JSON export and the [timeline gate entries](card-history.md#timeline-gate-entries). A move that also changes swimlane has no gate entry, so the timelines do not show its reason. Never on the public share view.

Every gate change bumps the card's `version`. When a move crosses a gate the response (and the `card_moved` WebSocket event, and the MCP `move_card` result) carries `gate_transitions`, a list of:

| Field | Type | Notes |
|---|---|---|
| `kind` | `"pass"` \| `"reopen"` | |
| `from_index`, `to_index` | integer | One row per gate, so passing two gates is two rows |
| `cause` | `"move"` \| `"stage_edited"` \| `"import"` | |
| `movement` | integer \| null | Set when the gate was passed as part of a column move |
| `column`, `column_name`, `column_uid`, `sub_column_name`, `sub_column_uid` | | Snapshots; readable after the column or sub-column is deleted |
| `reason` | string | The move's `gate_reason` on a `reopen`; `""` otherwise |
| `card_uid`, `card_title`, `actor`, `created_at`, `imported_from_username` | | |

On a move within one column the body has no `movement` key. Leaving a column with gates open is allowed (phase 1 warns and records only).

### New read fields

- Card: `gates_passed` (integer, read-only).
- Column: `sub_columns` (`[{id, uid, position, name}]`, `[]` on a plain column) and `tracks` (`[{id, field_id, field_uid, name, position}]`). Both are read-only on the column endpoints and are included on the public share view.
- Swimlane: `not_applicable_field_ids` (integer list; not on the public share view).
- Movement: `from_gates_passed`, `from_gates_open`, `to_gates_passed` (integer or null; null where that end's column has no sub-columns). "Left with gates open" is `from_gates_open > 0`. A card's creation movement in a column with sub-columns has `to_gates_passed: 0` (*changed in 1.3*); one recorded before the change keeps `null`, as history is not rewritten.
- Movement: `to_sub_column_name` (string or null, read-only), the name of the sub-column at `to_gates_passed` when the move was written. It does not change when the sub-column is renamed, moved or deleted. `null` where the destination has no sub-columns, and on a movement recorded or imported without it. For those rows show the position (`to_gates_passed` + 1) and do not look it up in the column's `sub_columns`, which may have changed.
- Movement: `entry_unmet`, the [Warn record](card-moves.md#entry-requirements-since-13), a list of unmet items (`requirement_uid`, `operator`, `operand`, `field_uid`, `field_name`, `field_set_uid`, `field_set_name`) or `null`. Read-only; never a card's value.

### `PUT /api/v1/boards/{board_id}/columns/{column_id}/configuration/`

Board admins only (`403` for members, collaborators and viewers, checked before the body is read; `404` for callers without board access and for a column on another board). Column settings' one Save: the column's fields, its stage and any new or renamed track fields are saved in one transaction, all or nothing.

```json
{
  "column": {"name": "Build", "wip_limit": 4, "is_done": false, "policy": {"v": 1, "done": ["Reviewed"]}},
  "stage": {
    "sub_columns": [{"id": 12, "name": "Doing"}, {"id": 14, "name": "Ready"}],
    "tracks": [41, "qa"],
    "not_applicable": [{"swimlane_id": 3, "field_id": "qa"}]
  },
  "tracks_fields": [{"ref": "qa", "name": "QA"}, {"id": 41, "name": "Peer review"}],
  "base": {"column": {"name": "Build", "wip_limit": 3}, "stage": {"sub_columns": [{"id": 12, "name": "Doing"}, {"id": 13, "name": "Review"}, {"id": 14, "name": "Ready"}]}}
}
```

- `column` (required, may be `{}`): the column PATCH's writable fields, partial. `position` is not one; use the reorder endpoint. It includes [`last_sub_column_is_work`](board-columns.md#last-sub-column-since-13), which is a column field, not a `stage` key.
- `stage` (optional): the stage PUT's keys, with the same rules (a reorder and a removal in one save is a `400`). A `tracks` entry or a `not_applicable` `field_id` may be a string naming a `tracks_fields` `ref`.
- `tracks_fields` (optional, at most 10): `{"ref", "name"}` creates a dimension dropdown with the choices `Done` (satisfies) and `Not applicable`; `{"id", "name"}` renames one of the board's dimension fields.
- `base` (optional): the values the client last read. When any no longer matches, the response is `409` and nothing is written (body below).
    - `column` maps a field to its serialized value.
    - `stage` holds `sub_columns` as `[{"id", "name"}]`, `tracks` as field ids and `not_applicable` as the lane exceptions of the stage's tracks, `[{"swimlane_id", "field_id"}]` in any order (every `stage` key optional).
    - A save that sends `stage.not_applicable` replaces every exception of those tracks, so a client that sends them should send their `base` too, or it can undo another admin's exception edit without a `409`.

```json
{"code": "configuration_conflict", "detail": "Nothing was saved: someone else changed the same setting.",
 "conflicts": {"column": {"wip_limit": {"current": 5, "base": 3}}}}
```

Response `200`: `{"column": <Column>, "remapped": [{"id", "gates_passed", "version", "archived", "moved"}]}`, as on the stage PUT.

Errors (`400`) are keyed by section, every message a list: `{"column": {"name": ["This field may not be blank."]}, "stage": {"sub_columns": ["A column has no sub-columns or at least two."]}}`.

- The sections are `column`, `stage`, `tracks_fields` and `base`; an unknown top-level key is reported under its own name.
- Column field errors, `sub_columns` errors and undeclared `ref`s are reported together.
- Errors found only while saving (in `tracks_fields`, keyed by entry index, or in `stage.tracks` and `stage.not_applicable`) are reported after those pass, and nothing is saved.
- A card that keeps moving into the column while the save waits is a `409` with nothing changed, as on the stage PUT.

Lock order is board, then the column's cards, then the column, then the track fields' rows, the stage PUT's order (which always takes the board row first); the column PATCH takes board, then column.

Broadcasts, on commit: one `column.updated` carrying `remapped`, `swimlane.updated` for each changed lane, and `custom_field.created` / `custom_field.updated` for each track field created or renamed. No new event type. Changes to `is_done`, `policy`, the stage and column staleness write board setting-change rows (see [Board setting changes](boards.md#allow_assignee_override-since-13-1923)).

### `PUT /api/v1/boards/{board_id}/columns/{column_id}/stage/`

Board admins only (`403` for members, `404` for callers without board access). Saves sub-columns, tracks and lane exceptions in one transaction. Every key is optional; an omitted key is unchanged.

```json
{
  "sub_columns": [{"id": 12, "name": "Doing"}, {"name": "Ready to pull"}],
  "tracks": [41, 42],
  "not_applicable": [{"swimlane_id": 3, "field_id": 42}]
}
```

- `sub_columns`: `[]` (a plain column) or 2 to 4 entries. An entry with an `id` keeps and may rename that sub-column; one without is new.
    - The list order is the new order: kept sub-columns may be reordered, but not in the same request that removes one: that returns `400` with `Reorder and remove sub-columns in separate saves`.
    - A reordered sub-column keeps its cards: each card follows its own sub-column to its new index, passes no gate and writes no history, and appears in `remapped`.
    - Removing a sub-column moves each card in it back to the nearest kept sub-column before it (or the first) and records a `stage_edited` gate transition for that card.
    - A card that is only re-indexed, because a sub-column was inserted or removed ahead of the one it is in, keeps its sub-column, passes no gate and writes no history; it still appears in `remapped` with its new `gates_passed` and bumped `version`.
- `tracks`: ordered ids of the board's dimension fields. Removing a track keeps the field and every card's value.
    - If no other stage tracks the field, its swimlane not-applicable exceptions are deleted (each affected lane emits `swimlane.updated`), so a `satisfied` entry requirement on the field then applies to those lanes again. Re-adding the track does not restore them.
    - A stage save, a column delete, and a dimension switch-off on the same field are serialized, so two concurrent removals of a field's last two tracks both clear its exceptions, and a save that adds a track after a concurrent switch-off returns `400` ("Each entry must be a check on this board.").
    - While the board's `dimensions` [card section](boards.md#card-sections-since-13) is off, a track the stage does not already have returns `400` `{"tracks": ["Checks is off on this board, so a column can't show one. Turn Checks on in Board settings, Cards first."]}` and nothing is saved; the tracks it already has can still be reordered or removed.
    - A save that sends `tracks` takes the board row lock first, so it and a concurrent Dimensions switch-off cannot both succeed.
- `not_applicable`: replaces the lane exceptions for this stage's tracks.

Response: `{"column": <Column>, "remapped": [{"id", "gates_passed", "version", "archived", "moved"}]}`.

- `archived` is `true` for an archived card.
- `moved` is `true` only for a card whose own sub-column was removed, so it now sits in another; a card that is only re-indexed (a reorder, or a sub-column inserted or removed ahead of its own) is `false`.
- The same `remapped` list rides the `column.updated` WebSocket event; changed lanes emit `swimlane.updated`.
- A save that changes the sub-columns, the tracks or the lane exceptions of its tracks writes a `column:<uid>:stage` board setting-change row.

Column settings saves through [`PUT .../configuration/`](#put-apiv1boardsboard_idcolumnscolumn_idconfiguration) instead, which saves the stage together with the column's other fields. This endpoint is unchanged. It does not take `last_sub_column_is_work`; send that with the column `PATCH` or the configuration save.

Archived cards in the column are remapped too, since they keep `gates_passed`. The remap writes its gate transitions in one insert and its cards in one update per target sub-column (at most four), so a save runs a constant number of queries however many cards the stage holds.

### `GET /api/v1/boards/{board_id}/columns/{column_id}/stage-card-counts/`

Board admins only (`403` for members, `404` for callers without board access or an unknown column). Column settings reads it for its "N cards will move" summary, because a stage save also remaps archived cards, which the board payload does not carry.

```json
{"sub_columns": [{"id": 12, "cards": 3, "archived_cards": 1}, {"id": 13, "cards": 0, "archived_cards": 0}]}
```

One entry per sub-column, in order: `cards` counts active cards and `archived_cards` archived ones. A card whose `gates_passed` is past the last sub-column counts in the last. A plain column returns `[]`.

### Card activity: `custom_field_changed`

Every custom field value set, changed or cleared, on any transport, writes a card activity row with `event_type` `custom_field_changed`, `from_value` / `to_value` (`""` = no value), the actor, and `item_text` = the field's name at the time.

### Card activity: dimension plan edits (since 1.3)

Each [dimension plan](card-moves.md#dimension-plans-since-13) write records one card activity row for each part of the plan that changed, with the actor and `item_text` = the dimension field's name at the time. A write that repeats the stored plan records nothing.

| `event_type` | `from_value` / `to_value` |
|---|---|
| `dimension_owner_changed` | The owner's username; `""` = Unassigned |
| `dimension_next_action_changed` | The next action text in full (at most 200 characters); `""` = none |
| `dimension_target_date_changed` | `YYYY-MM-DD`; `""` = no target date |

They are in the timeline's `field` group and carry `item_text` like `custom_field_changed`. Board export and JSON import carry them with the card's other activities. `purge_card_history` removes them with the card's other activity rows.

---

<a id="force-overrides-assignee-basis-reasons-and-audit-since-13-1923"></a>

## Force overrides: assignee basis, reasons and audit (since 1.3)

`?force=true` on move, create, restore (`POST .../unarchive/`) and a weight-raising `PATCH` overrides a **Block** WIP or weight limit, and a [class limit](card-moves.md#class-limits), also on a `PATCH` that changes the card's class of service. Hard WIP still refuses every role. The one exception is [taking back your own move](card-moves.md#taking-back-a-move), which needs no `force`.

- **Who:** board admins and site admins. When the board's `allow_assignee_override` is `true` (default `false`, admin-only to change), also the card's assignee with role `member`, provided someone else assigned the card to them (`assigned_by` is set and is not the caller).
- **`override_reason`** (optional body field, string): stripped, at most 500 characters, no NUL bytes; otherwise `400 {"override_reason": ["..."]}`.
    - **Required** for an assignee override: `400 {"code": "override_reason_required", "detail": "..."}`.
    - Optional for an admin force (recorded as `""`), so existing clients keep working. Visible to everyone on the board.
- **403 body** gains `code` (additive): `{"detail": "Only board admins can override a WIP limit.", "code": "force_not_permitted"}`. On a board with the switch on, `detail` reads `"Only board admins, or the card's assignee when someone else assigned it to them, can override a WIP limit."` (or `weight`, or `class`, as in `override a class limit`). A self-assigned assignee on a board with the switch on gets `{"detail": "You assigned this card to yourself, so a board admin needs to move it anyway.", "code": "force_not_permitted", "reason": "self_assigned"}`.
- **Response/broadcast:** when a limit was overridden, the create (`201`), move and restore bodies and the `card.moved` / `card.created` / `card.unarchived` frames carry an additive `override: {kinds: ["wip"|"weight"|"class_wip"|"entry_requirements", ...], actor_basis: "admin"|"site_admin"|"assignee", actor: {id, username}, reason}`. Absent otherwise.
- **Card field `assigned_by`** (read-only, user id or `null`): who set the current assignee. `null` when unassigned, imported, or the assigner was deleted; a `null` value is never eligible for the assignee basis.
- **History:** each override writes one `CardOverride` row per kind and an `override_used` activity.
    - The activity carries `from_value` = basis, `to_value` = kinds, `item_text` = reason, and `assigned_by` = who assigned the card on an `assignee` basis.
    - `column_name` = the name of the column the override applied to: a move's destination, otherwise the card's own column.
    - The card's History reads "… (assignee override). Reason: … · Assigned by {name}"; with no assigner on the row it names no one.
    - An `entry_requirements` kind reads "Moved this to {column} anyway (admin override). Reason: ..." and names any WIP or weight limit the same reason covered ("Moved this to {column} anyway, past its entry requirements and the WIP limit (admin override)"). An entry without `column_name` reads "Moved this in anyway past its entry requirements (admin override)".
    - That wording needed no change to the activity's `event_type`, `from_value`, `to_value` or `item_text` shapes; the one added response field is `column_name`.
- MCP tools take no `force`: a Block limit acts as Hard over MCP.
