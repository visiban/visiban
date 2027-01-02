# Move and block cards

Move a card between columns and swimlanes, mark it blocked, and set a plan (owner, next action, target date) for each of its dimensions.

## Move

### `POST /api/v1/boards/{board_id}/cards/{id}/move/`
Move a card to a new column/swimlane/position. Creates a `CardMovement` record if column or swimlane changes. Requires member or above.

- Returns `404 Not Found` if the card was deleted concurrently; the move is not saved.
- Since 1.2 it also returns `404` when the destination column or swimlane, or the board, was deleted while the request was in flight.

Since 1.3, the role is checked before the body's shape: a caller below member (a viewer or collaborator) gets `403` even when the body is not a JSON object.

Members get `400` with `{"detail": "Request body must be a JSON object."}` for such a body, and a caller with no access to the board gets `404`.

> **Ownership gate:** Members can freely move unassigned cards, cards assigned to themselves, and cards they created. Moving a card that is assigned to a different user and that the member did not create requires the `is_moderator` entitlement or Admin role. In that case, non-moderator members receive `403 Forbidden` with body `{"code": "permission_denied", "detail": "Moving a card assigned to another member requires Moderator or Admin access — ask a board admin."}`.

**Request**
```json
{ "column_id": 3, "swimlane_id": 2, "position": 0, "version": 4 }
```

| Field | Required | Description |
|---|---|---|
| `column_id` | ✓ | ID of the destination column (must belong to this board) |
| `swimlane_id` | | ID of the destination swimlane (must belong to this board). *Optional since 1.3* |
| `position` | | Target position within the destination cell (0-based, default: `0`) |
| `version` | | Optimistic concurrency token |

On a column with sub-columns, the move also accepts `gates_passed` and, for a move back, an optional `gate_reason`; see [Move: `gates_passed`](card-stages.md#move-gates_passed).

**Yes, but:**

- **`swimlane_id`:** omitted or `null` keeps the card in its current swimlane, read under the move's lock, so a column-only move cannot put back a lane another user just changed. Optional since 1.3.
- **`position`:**
    - Out-of-range values are clamped: a negative value places the card first, a value past the last card places it last.
    - A value that is not an integer returns `400` with body `{"detail": "position must be an integer."}` (since 1.2).
- **`version`:**
    - When provided, the server rejects the move with `409 Conflict` (`code: "version_conflict"`) if the card has been modified since the client last fetched it. Omitting this field disables the OCC check.
    - In one rare case a move without `version` can still get `409 version_conflict`: when the card is changed by other writers between the server's read and its row lock on several consecutive attempts (the server re-reads and retries before giving up). Re-fetch and retry.

**Version conflict error**

```json
{
  "code": "version_conflict",
  "detail": "This card was modified by another user. Please refresh and try again.",
  "current_version": 5
}
```

**Response**

The example shows only two fields of `card`; the response carries the whole card object.

```json
{
  "card": { "id": 101, "uid": "3a9f1c2d7e4b8a05" },
  "movement": {
    "id": 42,
    "card_uid": "3a9f1c2d7e4b8a05",
    "card_title": "Fix login bug",
    "from_column": 2,
    "from_column_name": "To Do",
    "from_column_uid": "a1b2c3d4e5f60718",
    "to_column": 3,
    "to_column_name": "Doing",
    "to_column_uid": "9f8e7d6c5b4a3210",
    "from_swimlane": 1,
    "from_swimlane_name": "Acme Corp",
    "from_swimlane_uid": "deadbeef01234567",
    "to_swimlane": 1,
    "to_swimlane_name": "Acme Corp",
    "to_swimlane_uid": "deadbeef01234567",
    "moved_by": { "id": 7, "username": "alice", "display_name": "Alice Smith", "avatar_url": null },
    "moved_at": "2026-03-15T09:41:22Z",
    "movement_type": "move",
    "notes": "",
    "to_sub_column_name": null,
    "card_deleted": false
  }
}
```

| Field | Type | Description |
|---|---|---|
| `moved_by` | object | User who performed the move — `{ id, username, display_name, avatar_url }` |
| `movement_type` | string | Always `"move"` for explicit card moves via this endpoint |
| `imported_from_username` | string / null | *Since 1.2.* Always `null` here |
| `notes` | string | Optional notes recorded at move time (empty string by default). *Since 1.3*, `"Moved back"` on a move let in past a limit because it [took back](#taking-back-a-move) the one before it |
| `to_sub_column_name` | string / null | *Added in 1.3*. The [name of the sub-column](card-stages.md#new-read-fields) the card entered, as of the move; `null` when the destination column has none |
| `card_deleted` | boolean | *Added in 1.3*. `true` when the card was hard-deleted |

Limits and exceptions:

- **`imported_from_username`:** it is set only on records created by a board import with history (see the [history endpoints](card-history.md#history)).
- **`card_deleted`:**
    - Read-only, never `null`, and `false` on a live card.
    - When `true`, `card_uid`/`card_title` are the snapshot stored on the movement and the card endpoints answer `404`.

The `movement` key is **absent** from the response when only the position changed within the same cell (no column or swimlane change) — a `CardMovement` record is created, and the `movement` key included, only when the card actually changes column or swimlane.

<a id="entry-requirements-since-13-1923"></a>

#### Entry requirements (since 1.3)

A column can require conditions on a card's custom fields before the card
enters it ([configured per column](boards.md#put-apiv1boardsidcolumnscol_identry-requirements-since-13-1923)).
They are checked on a **forward** move into another column (target position
greater than the source), on create and on restore, never on a backward move,
a swimlane-only move, a sub-column move or a weight update. They also do not
refuse a move that [takes back your own last one](#taking-back-a-move). The column's
`entry_enforcement` decides what happens:

- `warn`: the write succeeds, and the `200`/`201` body gains an additive
  `entry_unmet` list (the same item shape as below). The key is absent from the
  `200`/`201` body when everything was met.

    The movement stores the list (`CardMovement.entry_unmet`), and every
    movement read returns it as `entry_unmet`: card and board movement history,
    the move response's `movement`, a timeline `move` entry's `data`, the JSON
    export and the MCP movement objects. It is `null` on a movement that recorded
    nothing.
- `block`: `409`, unless an eligible actor (as for a soft WIP limit) retries
  with `?force=true` **and** an `override_reason`. A missing reason is
  `400 override_reason_required`, whoever the actor is.
- `hard`: `409` for every role; `force` is ignored.

```json
{
  "code": "entry_requirements_unmet",
  "detail": "This card does not meet 1 entry requirement of \"Proposal\".",
  "column_name": "Proposal",
  "mode": "block",
  "unmet": [{"requirement_uid": "r1", "operator": "gt", "operand": "50000",
             "field_uid": "f1", "field_name": "Amount",
             "field_set_uid": null, "field_set_name": null}],
  "also": []
}
```

`also` lists the bodies of the other limits the same write trips (for
example a soft `wip_limit_exceeded`); one `force` and reason covers them all.
When a hard WIP limit trips alongside an entry requirement, the hard body is
returned and gains `also` naming the entry requirement.

Bodies of writes that
trip no entry requirement are unchanged. Over MCP there is no `force`, so
`block` acts as `hard`. Clients older than 1.3 show their generic conflict
message for this code; it can only occur on a column that opted into `block`
or `hard`.

#### Taking back a move

> **Added in 1.3**

A card you just moved out of a full column can go straight back. Send an ordinary move to the column and swimlane it came from; there is no field to set. When it takes back your own last move of the card, no WIP, weight, swimlane or class limit and no entry requirement refuses it, also in hard mode. It needs no `force` and records no override; an admin or eligible assignee who sends `force=true` anyway gets the usual recorded override.

The server decides from the card's history. All of these must hold:

- you made the card's latest movement, within the last 5 minutes, and it was a move (not an archive or restore);
- the card is still in the column, swimlane and sub-column that movement put it in;
- the move returns it to exactly the column and swimlane it came from (any position, any sub-column);
- the card's weight has not gone up, and its class of service has not changed, since that movement;
- that movement was not itself let in past a limit this way.

**Yes, but:**

- **When one of them fails,** the move is an ordinary one: every limit applies, with the usual `409`.
- **Only a move:** create, restore from archive and `PATCH` are checked as usual.
- **Everything else is unchanged:** the role and ownership gates, `version`, `gates_passed`, the history entry and the `card.moved` event.
- **`notes`** on the movement is `"Moved back"` only when a limit or entry requirement would otherwise have refused the move. With room in the column it is an ordinary move.
- **A `warn` column** never refuses, so a return to one is still flagged with `entry_unmet`.
- **MCP:** `move_card` follows the same rule. Its `movement` object carries no `notes`.

#### WIP / weight limit enforcement

When `enforce_wip_limits` or `enforce_weight_limits` is enabled on the board and the target column is at or above its limit, the move returns `409 Conflict`.

Since 1.2 the same check, bodies, and override rules also apply to card create, restore from archive, and a `PATCH` that raises `weight` (see [those endpoints](card-crud.md#cards)). Board import is exempt by design, because it restores a board as exported. The bodies:

```json
{ "code": "wip_limit_exceeded", "column_name": "Doing", "current_count": 5, "wip_limit": 5 }
```

```json
{ "code": "weight_limit_exceeded", "column_name": "Doing", "current_weight": 10, "weight_limit": 10, "card_weight": 2 }
```

[Taking back your own move](#taking-back-a-move) is the one move that is not checked.

When `enforce_wip_hard` is enabled on the board, the limit cannot be overridden by any role — all users receive `409 Conflict` with code `wip_hard_blocked`:

```json
{ "detail": "WIP limit enforced — move blocked.", "code": "wip_hard_blocked", "column_name": "Doing", "current_count": 5, "wip_limit": 5 }
```

When `enforce_wip_hard` is not enabled, board admins (or the card's assignee, [when enabled](card-stages.md#force-overrides-assignee-basis-reasons-and-audit-since-13)) may override the limit by appending `?force=true` to the move URL:

```bash
POST /api/v1/boards/1/cards/42/move/?force=true
```

`?force=true` only matters when the move would otherwise be blocked by a real WIP or weight breach; on a move that hits no limit it is a no-op that succeeds for any role. A non-admin whose move *does* hit a limit and sends `?force=true` receives `403 Forbidden`.

#### Swimlane limits

> **Added in 1.3**

A swimlane can have its own `wip_limit` and `weight_limit` (see [Swimlane limits](boards.md#swimlane-limits-since-13)). The same paths enforce them: move, create, restore, and a `PATCH` that raises `weight`.

A move is checked against the target swimlane only when it adds to the swimlane's counted total:

- A move between two counted columns of one swimlane, or into a column that does not count, never trips it.
- A move into a counted column from a column of the same swimlane that does not count (for example Done -> Doing under the default, where done columns do not count) *is* checked.

Each swimlane chooses `limit_enforcement`:

- `"block"`: board admins (or the card's assignee, [when enabled](card-stages.md#force-overrides-assignee-basis-reasons-and-audit-since-13)) can override with `?force=true`.
- `"hard"`: no override for the WIP limit.
- `null`: follow the board's flags as a column does.

The bodies add `swimlane_name`; `column_name` names the target cell's column, and the counters are the swimlane's:

```json
{ "code": "swimlane_wip_limit_exceeded", "column_name": "Doing", "swimlane_name": "Acme Corp", "current_count": 3, "wip_limit": 3 }
```

```json
{ "detail": "Swimlane WIP limit enforced — move blocked.", "code": "swimlane_wip_hard_blocked", "column_name": "Doing", "swimlane_name": "Acme Corp", "current_count": 3, "wip_limit": 3 }
```

```json
{ "code": "swimlane_weight_limit_exceeded", "column_name": "Doing", "swimlane_name": "Acme Corp", "current_weight": 8, "weight_limit": 10, "card_weight": 3 }
```

#### Class limits

> **Added in 1.3**

A column can also limit how many cards of a [class of service](board-columns.md#class-limits-since-13) it holds. The limit is checked as well as the column's own WIP limit, and follows the same board settings: with `enforce_wip_limits`, a board admin, or the card's assignee [when enabled](card-stages.md#force-overrides-assignee-basis-reasons-and-audit-since-13), can override it with `?force=true`; with `enforce_wip_hard`, nobody can; with both off it is not enforced. It is checked, except when you [take back your own move](#taking-back-a-move):

- on a move into the column, a create and a restore, when the card has a limited class;
- on a `PATCH` whose `custom_field_values` moves the card into a limited class while it is already in the column. Clearing the class, or moving the card out of a class that is over its limit, is never refused.

A move inside the column, for example to another swimlane, is not checked. The bodies add `class_name`, and `current_count` counts the cards of that class in the column:

```json
{ "code": "class_wip_limit_exceeded", "column_name": "Proposal", "class_name": "Expedite", "current_count": 1, "wip_limit": 1 }
```

```json
{ "detail": "Class WIP limit enforced — move blocked.", "code": "class_wip_hard_blocked", "column_name": "Proposal", "class_name": "Expedite", "current_count": 1, "wip_limit": 1 }
```

#### When several limits trip

The response names the strictest: a hard limit before a soft one, then the column before the swimlane before the class, then WIP before weight. A board with no swimlane or class limits gets exactly the column bodies above. One `?force=true` from a board admin (or the card's assignee, [when enabled](card-stages.md#force-overrides-assignee-basis-reasons-and-audit-since-13)) overrides every soft limit the move trips, and none of the hard ones.

The `*_uid` fields in the movement record are permanent: they stay set after the referenced column or swimlane is deleted (the FK `*_id` becomes `null`, the UID is preserved). See [Stable UIDs](stable-uids.md).

---

## Block and unblock (since 1.3)

A card can be marked **blocked** with a reason ("Waiting on customer", "Vendor outage") and later unblocked. It is a *state*, not a dependency: use a [`blocks` relation](card-relations.md#relations-since-12) when the blocker is another card.

Each block is recorded with who, when and why, so blocked time can be measured per card, summed per column in [Analytics](boards.md#get-apiv1boardsidanalytics), and grouped by reason. See [Blocked cards](../features/blocked-cards.md).

Both actions follow the edit rule: **minimum role Member**, and a member may block or unblock only cards they created unless they have the `is_moderator` entitlement or are a board admin (`403` otherwise).

- Viewers and collaborators get `403` before the body is read.
- An archived card, or a card on another board, is `404`.
- Each action bumps `version`, writes a `CardActivity` row (`blocked` / `unblocked`), and broadcasts `card.updated` with the full card after the transaction commits. There is no new WebSocket event type.

### `POST /api/v1/boards/{board_id}/cards/{id}/block/`

| Field | Type | Required | Notes |
|---|---|---|---|
| `reason` | string | yes | Trimmed; then 1-500 characters |
| `category` | string \| `null` | no | `"internal"`, `"external"` or `null` |
| `until` | string \| `null` | no | A [waiting date](#waiting-until-since-13), `YYYY-MM-DD` |

**Yes, but:**

- **`reason`:** a missing or blank reason is `400` with `{"reason": ["Enter a reason to block this card."]}`.
- **`category`:**
    - `"internal"` means waiting on the team or another team in the organization; `"external"` means waiting on someone outside, such as a customer.
    - Absent or `null` leaves the block uncategorized. Any other value is `400`.
- **`until`:** it runs from tomorrow to 90 days from today in the instance time zone. Absent or `null` sets none.

**Response** — `200 OK`, the full card with `is_blocked: true` and `blocked_at` / `blocked_reason` (and `blocked_until`, when sent) set.

| Status | When |
|---|---|
| `400` | `reason` missing, blank, over 500 characters, or contains a NUL character, `category` is not `internal`, `external` or `null`, or `until` is not a date or is out of range |
| `403` | Viewer or collaborator, or a member blocking a card another user created |
| `404` | No such card on this board, or the card is archived |
| `409` | `{"code": "card_already_blocked", "detail": "This card is already blocked."}`: the card already has an open block |

### `PUT /api/v1/boards/{board_id}/cards/{id}/block/category/`

Sets or clears the category of the card's open block, so a block can be recategorized without unblocking. Same roles as block: minimum Member, and a member only on cards they created unless a moderator or board admin.

| Field | Type | Required | Notes |
|---|---|---|---|
| `category` | string \| `null` | yes | `"internal"`, `"external"` or `null` (uncategorized). The key must be present |

```json
{ "category": "external" }
```

**Response** — `200 OK`, the full card. Writes a `block_category_changed` activity (`from_value` / `to_value` are `internal`, `external` or `""`), bumps `version` and broadcasts `card.updated` after commit.

Sending the category the block already has is a no-op `200`: no activity, no version bump. Closed blocks keep the category they had.

| Status | When |
|---|---|
| `400` | `category` missing, or not `internal`, `external` or `null` |
| `403` | Viewer or collaborator, or a member changing a card another user created |
| `404` | No such card on this board, or the card is archived |
| `409` | `{"code": "card_not_blocked", "detail": "This card is not blocked."}`: the card has no open block |

### `PUT /api/v1/boards/{board_id}/cards/{id}/block/until/`
<a id="waiting-until-since-13"></a>

Sets, changes or clears the "Waiting until" date of the card's open block. Same roles as block.

| Field | Type | Required | Notes |
|---|---|---|---|
| `until` | string \| `null` | yes | `YYYY-MM-DD` or `null` |
| `reason` | string | with a date | Why the date changed; up to 500 characters. Optional when clearing |

**Yes, but:**

- **`until`:**
    - A date runs from tomorrow to 90 days from today in the instance time zone (`INSTANCE_TIMEZONE`).
    - `null` clears the date and keeps the block. The key must be present.

```json
{ "until": "2027-01-22", "reason": "Customer moved the maintenance window" }
```

Before the date the card is **waiting**:

- `is_blocked` stays `true` and `is_stale` is `false`.
- It is left out of the stale digest, automatic health, the board list's attention counts and `metrics/attention/`. An active `blocks` relation still counts there.
- A waiting card is still overdue or due soon.

On the date itself nothing is written and nothing is sent: the card is blocked as before, and `is_stale` is judged on its real age in the column, so it can be `true` at once. Set a later date to renew.

**Response** — `200 OK`, the full card. Writes a `block_until_changed` activity (`from_value` / `to_value` are ISO dates or `""`, `item_text` is the reason), bumps `version` and broadcasts `card.updated` after commit.

Sending the date the block already has is a no-op `200`. Blocking with `until`, and unblocking a card that has a date, write the same activity.

| Status | When |
|---|---|
| `400` | `until` missing, not a date or out of range (`{"until": ["Pick a date from tomorrow to 2027-03-21."]}`), or a date without a `reason` (`{"reason": ["Enter a reason for changing the date."]}`) |
| `403` | As for block |
| `404` | As for block |
| `409` | `{"code": "card_not_blocked", "detail": "This card is not blocked."}`: the card has no open block |

### `POST /api/v1/boards/{board_id}/cards/{id}/unblock/`

The body is optional.

| Field | Type | Required | Notes |
|---|---|---|---|
| `resolution` | string | no | How the block was resolved; up to 500 characters. Default `""` |

**Response** — `200 OK`, the full card with `blocked_at: null`, `blocked_reason: ""` and `blocked_until: null`. `is_blocked` stays `true` if a `blocks` relation still blocks the card: unblock clears the manual block only.

| Status | When |
|---|---|
| `400` | `resolution` over 500 characters |
| `403` | As for block |
| `404` | As for block |
| `409` | `{"code": "card_not_blocked", "detail": "This card is not blocked."}`: the card has no open block |

### `GET /api/v1/boards/{board_id}/cards/{id}/blocks/`

Every manual block of the card, newest first, open or closed. Readable by every board member, viewers included, and for archived cards too, like the card's other history.

| Field | Type | Notes |
|---|---|---|
| `id` | integer | |
| `blocked_at` | string | ISO 8601 |
| `blocked_by` | object \| `null` | User who blocked the card; `null` once that user is deleted |
| `reason` | string | |
| `unblocked_at` | string \| `null` | `null` while the block is open |
| `unblocked_by` | object \| `null` | |
| `resolution` | string | `""` when none was given |
| `column_name` | string | The column the card was in when it was blocked (kept after the column is deleted) |
| `column_uid` | string | That column's [stable UID](stable-uids.md) |
| `duration_seconds` | integer | Measured to `unblocked_at`, or to now while open |
| `imported_from_username` | string \| `null` | As on activities: set only on blocks created by a board import |
| `category` | string \| `null` | `"internal"`, `"external"` or `null` (uncategorized) |

```json
[
  {
    "id": 12,
    "blocked_at": "2026-10-28T09:12:00Z",
    "blocked_by": { "id": 3, "username": "jordan", "display_name": "Jordan Lee", "avatar_url": null },
    "reason": "Waiting on customer sign-off",
    "unblocked_at": null,
    "unblocked_by": null,
    "resolution": "",
    "column_name": "Review",
    "column_uid": "c0l5a1b2c3d4e5f6",
    "duration_seconds": 284400,
    "imported_from_username": null,
    "category": "external"
  }
]
```

Hard-deleting a card keeps its block history for the board's analytics; deleting the board removes it.

---

## Dimension plans (since 1.3)

Each [dimension](../features/dimension-fields.md#dimension-fields-13) on a card can carry a plan: who owns it, the next action, and an optional target date. The plan is separate from the dimension's value, so a dimension with no value yet can still be planned, and clearing the value keeps the plan.

Same edit rule as block: **minimum role Member**, and a member may plan only cards they created unless they have the `is_moderator` entitlement or are a board admin. It bumps `version` and broadcasts `card.updated` with the full card after the transaction commits; there is no new WebSocket event type.

To list the open checks you own across boards, use [`GET /api/v1/cards/dimension-plans/mine/`](card-query.md#get-apiv1cardsdimension-plansmine).

### `PUT /api/v1/boards/{board_id}/cards/{id}/dimension-plans/{field_id}/`

A full replace: an omitted key is cleared. Sending all three empty (`{}`) removes the plan. To change one part and keep the others, use [`PATCH`](#patch-apiv1boardsboard_idcardsiddimension-plansfield_id).

| Field | Type | Required | Notes |
|---|---|---|---|
| `owner_id` | integer / null | no | Someone you may assign (see [Who you can assign](card-crud.md#who-you-can-assign)) or the current owner. Default `null` |
| `next_action` | string | no | Up to 200 characters, trimmed. Default `""` |
| `target_date` | string / null | no | `YYYY-MM-DD`. Default `null` |

**Yes, but:**

- **`target_date`:** an open dimension past its target date (before today in [`INSTANCE_TIMEZONE`](../administration/configuration-features.md#instance-time-zone), UTC by default) counts toward the card's "need attention" count.

**Response** — `200 OK`, the full card, with the plan in `dimension_plans`. Each changed part of the plan is recorded in the card's history: see [dimension plan edits](card-stages.md#card-activity-dimension-plan-edits-since-13).

| Status | When |
|---|---|
| `400` | `owner_id` is not someone you may assign and is not the current owner; `next_action` over 200 characters or containing a NUL character; `target_date` is not a date |
| `403` | Viewer or collaborator, or a member planning another user's card |
| `404` | The card is not on this board or is archived, or `field_id` is not a dimension field on this board. A plan hidden because `is_dimension` was turned off cannot be read or changed until it is on again |

### `PATCH /api/v1/boards/{board_id}/cards/{id}/dimension-plans/{field_id}/`

Changes only the parts named in the body; an omitted key keeps its stored value. The fields, roles, response, history and errors are those of `PUT` above.

- **Clearing a part:** send `null` for `owner_id` or `target_date`, and `""` for `next_action` (`null` there is a `400`). A plan left with all three empty is removed.
- **Changing nothing:** a body that names one or two parts and repeats their stored values, or names none, answers `200` and leaves `version` alone.
- **Overlapping requests:** the kept parts are read under the card's lock, so two requests that change different parts both take effect in either order.
- **A kept owner is not checked again:** a stored owner who can no longer be assigned does not block a change to the other parts. *(1.3+)* Sending that same `owner_id` back is accepted too.

```json
{ "target_date": "2026-12-10" }
```
