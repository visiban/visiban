# Your own swimlane order over the API

Read, save and delete your own swimlane order on a board, and see how many members use one.

## My view (since 1.3)

**My view** is one user's own swimlane order on one board: a sort rule, or an order made by hand. It never changes the board order that everyone shares. The other way round, a new board order leaves an order made by hand as it is; under a sort rule, tied and pinned swimlanes follow the board order.

**Permissions:** any role with access to the board, viewers included. Every request reads or writes only the caller's own record; a user id in the body is ignored. A board the caller cannot read answers `404`, and an unauthenticated request gets `401`. The [summary](#lane-order-summary) is for board admins.

**Other refusals:**

- **Token scopes:** a scoped [personal access token](auth-tokens.md#scopes) needs `read` for the `GET`s and `write` for `PUT`, `DELETE` and `POST`, or gets `403`.
- **Rate limit:** these endpoints have no scope of their own. They count against the default [rate limit](index.md#rate-limits) and answer `429` with `Retry-After`.
- **Demo mode:** `PUT`, `DELETE` and `seen/` get `403` with `"code": "demo_read_only"`.

**Yes, but:**

- **It is private, so nothing announces it.** No WebSocket event, change-feed row, webhook or Activity entry. Another open tab of the same user shows a change on its next load.
- **It stays on this server.** Board export, import and templates do not carry it, and there is no MCP tool.

### `GET /api/v1/boards/{id}/lane-view/`

The caller's view. With none saved it is `200` with `"view": null`, never a `404`.

```json
{
  "view": {
    "is_active": true,
    "kind": "sort",
    "sort": {
      "key": "f:12",
      "reverse": true,
      "then_by": "name",
      "empty_first": false,
      "pins": [4],
      "label": "Priority",
      "then_by_label": null
    },
    "lane_ids": [7, 4, 9]
  },
  "board_order_change": { "changed_by": "Maya R." }
}
```

| Field | Type | Description |
|---|---|---|
| `view.is_active` | boolean | `false`: the caller looks at the board order, and the view is kept for later |
| `view.kind` | string | `"sort"` or `"manual"`: which of `sort` and `lane_ids` applies. The other one is kept, so picking a sort does not lose an order made by hand |
| `view.sort` | object \| null | The sort rule, below |
| `view.lane_ids` | array of integers | The order made by hand. A swimlane deleted since is left out. One on the board but not listed was added since, and belongs at the end |
| `board_order_change` | object \| null | Set while the view is active and someone else changed the board order since the caller last looked at it |
| `board_order_change.changed_by` | string \| null | Who changed it last, other than the caller. `null` when it is not known, see [below](#who-changed-it-last) |

| `sort` field | Type | Description |
|---|---|---|
| `key` | string | `name`, `health`, `card_count`, `wip`, `f:<swimlane field id>` or `sum:<number card field id>` |
| `reverse` | boolean | Reversed direction |
| `then_by` | string \| null | Tie-breaker, same values as `key`. Ties left after it, or with `null`, follow the board order |
| `empty_first` | boolean | Swimlanes with no value come first |
| `pins` | array of integers | Swimlanes kept on top, in board order |
| `label`, `then_by_label` | string \| null | Read-only. The field's current name ("Sum of" and the name for `sum:`), or the name it had when the view was saved if it was deleted since. `null` for a built-in key, for a field the caller may not read, and for a deleted field that was admin-only when saved |

Adding, deleting or renaming a swimlane is not a change of order, and neither is a reorder that was put back or one the caller made. A change by someone else that the caller has not looked at is still reported after the caller's own reorder.

**Watch out:**

- **A new swimlane counts once the caller has seen it.** Moving one that was added since is a change of order only after a `PUT`, a `seen/` or a reorder by the caller.
- **Putting a new swimlane in place is part of adding it.** This is a [reorder](board-swimlanes.md) without `board_order` that moves only the last swimlane, with no other reorder since it was created. If you move such a swimlane later on purpose, send `board_order` with it, and it is reported.

#### Who changed it last

`changed_by`, and `last_changed_by` in the [summary](#lane-order-summary), are `null` when:

- **The newest reorder does not say why.** Only a reorder sent with `board_order` has a name here, as the web app sends for a lane moved by hand or a saved sort. Adding a swimlane at a chosen place posts a reorder without it, and so does a plain API reorder. To be named, send `"board_order": {"reason": "manual"}`.
- **The event was pruned,** after 30 days by default.
- **The person has left the board,** or is a site admin with no role on it and the caller is not a site admin.

`board_order_change` becomes `null` again when the caller sends `board_order: true` to `seen/`, turns the view off, or turns it back on with `PUT`, or when the shared order is put back. A `PUT` to a view that is already active does not clear it.

### `PUT /api/v1/boards/{id}/lane-view/`

Replace the caller's view. `200` with the same body as `GET`, on create too.

| Field | Required | Description |
|---|---|---|
| `is_active` | ✓ | boolean, as above |
| `kind` | ✓ | `"sort"` or `"manual"` |
| `sort` | when `kind` is `"sort"` | object or `null`, fields below |
| `lane_ids` | when `kind` is `"manual"` | Array of at most 2000 swimlane ids |

| `sort` field | Required | Default | Description |
|---|---|---|---|
| `key` | ✓ | | As in the `GET` table |
| `reverse` | | `false` | boolean |
| `then_by` | | `null` | Same values as `key`, or `null`. A value equal to `key` is stored as `null` |
| `empty_first` | | `false` | boolean |
| `pins` | | `[]` | Array of at most 200 swimlane ids |

Ids must be JSON integers, zero or more: `"12"`, `1.5` and `true` are a `400`. Labels are written by the server and ignored here.

**Yes, but:**

- **It is a full replace.** To keep the part that does not apply, send it too: a `sort` or `lane_ids` you leave out is cleared.
- **Unknown swimlanes are dropped, not refused,** in `lane_ids` and `pins`, so a swimlane deleted a moment ago does not fail the save. Repeats are removed.
- **An empty view is deleted.** With `is_active: false`, no `sort` and no `lane_ids`, the answer has `"view": null`.
- **The last write wins** when two devices save.

**Errors:** `400` for a missing or malformed field, and for a sort field that cannot be used: `{"sort": ["This field can't be used to sort the lanes of this board."]}`. The answer is the same whether the field was deleted, is on another board, is not a number (`sum:`) or is an admin-only field the caller may not read. A sort is checked even when `kind` is `"manual"`.

Other validation errors name the field, for example `{"sort": ["sort is required when kind is sort."]}`. A body that is not a JSON object is `{"detail": "Request body must be a JSON object."}`.

### `DELETE /api/v1/boards/{id}/lane-view/`

Delete the caller's view. `204`, also when there is none.

### `POST /api/v1/boards/{id}/lane-view/seen/`

Record what the caller has now looked at. `204`, also when they have no view (nothing is created).

| Field | Type | Required | Description |
|---|---|---|---|
| `lanes` | array of integers | | Ids of new swimlanes now seen, at most 2000. They join the end of `lane_ids`; ids not on this board, or already listed, are skipped |
| `board_order` | boolean | | `true`: the current board order was seen, which clears `board_order_change`. `false` changes nothing |

Send either or both. A body with neither is a `400`: `{"non_field_errors": ["Send lanes, board_order or both."]}`.

**Watch out:** `lanes` has no effect on a view with `kind: "sort"` and an empty `lane_ids`, because there is no order made by hand to extend.

## Lane order summary

### `GET /api/v1/boards/{id}/lane-order-summary/`

Who last changed the board order, and how many members use their own. Board admins, the owner and site admins; other members get `403`.

```json
{
  "last_changed_by": "Maya R.",
  "last_changed_at": "2026-12-20T10:00:00Z",
  "member_count": 14,
  "own_order_count": 3
}
```

| Field | Type | Description |
|---|---|---|
| `last_changed_by` | string \| null | `null` when it is not known, see [Who changed it last](#who-changed-it-last), or when no reorder is on record |
| `last_changed_at` | string \| null | The newest reorder, one that put a new swimlane in place included. `null` when no reorder is on record: none was made, or its event was pruned (after 30 days by default) |
| `member_count` | integer | The board's own members, group members included |
| `own_order_count` | integer | Members whose view is active |

**Yes, but:**

- **It never says which members,** or what kind of order they use. The count can still give it away: on a board of two people, or to an admin who removes a member and sees it drop.
- **Site admins with no role on the board are in neither number,** and only another site admin is told the name of one who changed the order.
