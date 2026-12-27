# Your own swimlane order over the API

Read, save and delete your own swimlane order on a board, and see how many members use one.

## My view (since 1.3)

**My view** is one user's own swimlane order on one board: a sort rule, or an order made by hand. It never changes the board order that everyone shares.

**Permissions:** any role with access to the board, viewers included. Every request reads or writes only the caller's own record; a user id in the body is ignored. A board the caller cannot read answers `404`, and an unauthenticated request gets `401`. The [summary](#lane-order-summary) is for board admins.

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
| `board_order_change.changed_by` | string \| null | Who changed it last. `null` when that is no longer known: the event was pruned, or the person has left the board |

| `sort` field | Type | Description |
|---|---|---|
| `key` | string | `name`, `health`, `card_count`, `wip`, `f:<swimlane field id>` or `sum:<number card field id>` |
| `reverse` | boolean | Reversed direction |
| `then_by` | string \| null | Tie-breaker, same values as `key` |
| `empty_first` | boolean | Swimlanes with no value come first |
| `pins` | array of integers | Swimlanes kept on top |
| `label`, `then_by_label` | string \| null | Read-only. The field's current name ("Sum of" and the name for `sum:`), or the name it had when the view was saved if it was deleted since. `null` for a built-in key, and for a field the caller may not read |

Adding, deleting or renaming a swimlane is not a change of order, and neither is a reorder that was put back or one the caller made last.

### `PUT /api/v1/boards/{id}/lane-view/`

Replace the caller's view. `200` with the same body as `GET`, on create too.

| Field | Required | Description |
|---|---|---|
| `is_active` | ✓ | As above |
| `kind` | ✓ | `"sort"` or `"manual"` |
| `sort` | when `kind` is `"sort"` | The sort rule. Only `key` is required in it; labels are written by the server and ignored here |
| `lane_ids` | when `kind` is `"manual"` | At most 2000 swimlane ids |

**Yes, but:**

- **It is a full replace.** To keep the part that does not apply, send it too: a `sort` or `lane_ids` you leave out is cleared.
- **Unknown swimlanes are dropped, not refused,** in `lane_ids` and `pins` (at most 200), so a swimlane deleted a moment ago does not fail the save. Repeats are removed.
- **An empty view is deleted.** With `is_active: false`, no `sort` and no `lane_ids`, the answer has `"view": null`.
- **The last write wins** when two devices save.

**Errors:** `400` for a missing or malformed field, and for a sort field that cannot be used: `{"sort": "This field can't be used to sort the lanes of this board."}`. The answer is the same whether the field was deleted, is on another board, is not a number (`sum:`) or is an admin-only field the caller may not read.

### `DELETE /api/v1/boards/{id}/lane-view/`

Delete the caller's view. `204`, also when there is none.

### `POST /api/v1/boards/{id}/lane-view/seen/`

Record what the caller has now looked at. `204`, also when they have no view (nothing is created).

| Field | Description |
|---|---|
| `lanes` | Ids of new swimlanes now seen. They join the end of `lane_ids`; ids not on this board, or already listed, are skipped |
| `board_order` | `true`: the current board order was seen, which clears `board_order_change` |

Send either or both; a body with neither is a `400`.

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
| `last_changed_by` | string \| null | `null` when it is not known, as for `changed_by` |
| `last_changed_at` | string \| null | `null` once the event was pruned (after 30 days by default) |
| `member_count` | integer | The board's own members, group members included |
| `own_order_count` | integer | Members whose view is active |

**Yes, but:**

- **It never says which members,** or what kind of order they use. On a board of two people the count still gives it away.
- **Site admins with no role on the board are in neither number,** and only another site admin is told the name of one who changed the order.
