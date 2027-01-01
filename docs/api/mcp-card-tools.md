# Read and change boards and cards with MCP tools

Find boards, read their columns, swimlanes and cards, and create, move, update, block and archive cards.

**Watch out:** every tool needs a token with the `mcp:read` scope; write tools also need `mcp:write` (see [Authentication](mcp.md#authentication)). Every call counts against the [rate limit](mcp.md#rate-limiting), and `list_cards` also spends from the compute bucket. Failures are [tool errors](mcp.md#tool-errors).

## User fields

Users are identified by username and display name, matching the REST API. Every user-bearing field in tool and resource output — a card's `assignee`, a movement's `moved_by`, an activity's `actor`, and a comment's `author` — is either `null` or a `{username, display_name}` object, the same `username`/`display_name` pair the REST API embeds for board members. `display_name` is an empty string when the user has not set one.

The `assignee` argument of `list_cards`, `create_card`, and `update_card` takes a username, matched case-insensitively.

*Changed in 1.2 (before GA):* the `list_cards` `assignee` filter matches a username, so an email value returns no cards rather than an error.

*Changed in 1.2 (before GA): `assignee_email` is not listed in the `create_card`/`update_card` input schema.*

- A call that passes it with any non-null value, including an empty string, is rejected with an `isError: true` [tool error](mcp.md#tool-errors), code `validation_error`, `errors` `` {"assignee_email": ["This argument was replaced by `assignee` (a username)."]} ``, and nothing is created or changed. Send `assignee` instead.
- An explicit `"assignee_email": null` is ignored, and the call runs as if the argument were absent.
- Other arguments a tool does not declare are ignored by the MCP SDK (`mcp` 2.3.0), not rejected.

## Stable identifiers (`uid`)

> **Added in 1.3**

Every board, column, swimlane, label, and card in tool and resource output carries a `uid` next to its integer `id` (`archive_card`, which returns no card object, carries it as `card_uid` next to `card_id`): the 16-character [stable UID](stable-uids.md) the REST API, the [WebSocket frames](websockets.md) (`card_uid`, `column_uid`, ...) and the [change feed](events.md) use. Use `uid` to match an MCP card to a `card.*` event or a REST card, and as the key in any external system. Tool arguments still take the integer `id`s, unchanged.

A movement has no `uid` of its own (its integer `id` identifies it), but it carries the `from_column_uid`, `to_column_uid`, `from_swimlane_uid`, and `to_swimlane_uid` snapshots REST's movement history serves, which survive a rename or delete of the column or swimlane.

The new keys are additive; no existing key changed.

## Optimistic concurrency

> **Added in 1.3**

Every card object in tool and resource output (from `list_cards`, `create_card`, `move_card`, `update_card`, `board://` and `card://`) carries `version`. It is a counter that goes up on every field update, every block or unblock, and every move of the card, over MCP or REST.

Pass it back as the optional `version` argument of `move_card` or `update_card` to make the write conditional:

- If the card changed since you read it, the call returns a `version_conflict` [tool error](mcp.md#tool-errors) carrying `current_version`, and nothing is written or broadcast.
- Omit `version` and the call makes no version check.

**Watch out:** `move_card`'s `version` is the REST move endpoint's `version` body field, with the same semantics and the same error. The REST `PATCH`/`PUT` card endpoints still neither accept nor check `version`; the conditional update exists on the MCP `update_card` tool only.

A successful `create_card`, `move_card`, or `update_card` returns the card with its new `version`, which is the one to send on the next write.

## `list_boards`

Returns every board the authenticated user can access.

**Arguments:** none.

**Returns:** an array of objects.

| Field | Type | Description |
|---|---|---|
| `id` | integer | Board primary key, the same identifier the REST API uses. |
| `uid` | string | Stable public short id. |
| `name` | string | Board name. |
| `description` | string | Board description; empty string when unset. |
| `role` | string | The user's **effective** role on the board — see below. |
| `column_count` | integer | Number of columns. |
| `swimlane_count` | integer | Number of swimlanes. |
| `card_count` | integer | Number of **non-archived** cards. |
| `created_at` | string | ISO 8601 timestamp. |
| `updated_at` | string | ISO 8601 timestamp. |
| `health_status` | string or null | The board's own manual health status: `on_track`, `at_risk`, `off_track`, or `null`. *Added in 1.3.* |
| `effective_health_status` | string or null | The status shown. *Added in 1.3.* |
| `health_status_source` | object or null | `{id, name, changed_at, changed_by, note}` of the group supplying an inherited status, *Added in 1.3* |
| `health_status_origin` | string or null | `manual`, `computed`, `inherited` or `null`. *Added in 1.3.* |

**Yes, but:**

- **`health_status`:** read-only.
- **`effective_health_status`:** it is the board's own pin, else its computed status (auto health on), else the nearest group's, else `null`.
- **`health_status_source`:**
    - `null` when the board's own pin or computed status applies.
    - `changed_by` and `note` are always `null` over MCP (the REST detail is withheld here).

The health fields are read-only and sent to every role, exactly as the REST board endpoints serve them; there is no MCP tool that writes a health status.

**Example**

```json
[
  {
    "id": 12,
    "uid": "5930ca070e34672b",
    "name": "Platform Roadmap",
    "description": "Q3 delivery",
    "role": "admin",
    "column_count": 5,
    "swimlane_count": 3,
    "card_count": 42,
    "created_at": "2026-09-14T05:13:39.725480+00:00",
    "updated_at": "2026-09-14T05:13:39.725490+00:00",
    "health_status": "at_risk",
    "effective_health_status": "at_risk",
    "health_status_source": null,
    "health_status_origin": "manual"
  }
]
```

### Which boards are returned

The tool applies exactly the same access rule as `GET /api/v1/boards/`, so an agent sees the same boards the user sees in the web UI. A board is included when the user owns it, holds a membership on it, inherits access through a group, or is a site admin with access to all content.

### The `role` field

`role` is the user's *effective* role, not a raw membership row. It is one of:

| Value | Meaning |
|---|---|
| `admin` | Board admin, or the board's owner. |
| `member` | Can create, edit, move, and delete cards. |
| `collaborator` | Read-only on cards; may comment and attach. |
| `viewer` | Read-only. |
| `site_admin` | A site administrator with access to all content |

**Yes, but:**

- **`site_admin`:** it is not a board membership, so it is not revocable per board.

Group-inherited access reports the role inherited from the group.

## `list_columns`

Lists a board's columns, ordered by position. All board roles may call it.

**Arguments:** `board_id` (integer, required).

**Returns:** an array of `{id, uid, name, position, color, wip_limit, policy, card_count, sub_columns, last_sub_column_is_work, class_wip_limits, entry_enforcement, entry_requirements}` — `card_count` excludes archived cards. New in 1.3 are `uid` (see [Stable identifiers](#stable-identifiers-uid)), `sub_columns`, `last_sub_column_is_work` and `class_wip_limits`. `sub_columns` is the stage's ordered `[{id, uid, position, name}]`, `[]` on a plain column, and bounds a card's `gates_passed` (0 to the last sub-column's index). [`last_sub_column_is_work`](board-columns.md#last-sub-column-since-13) is `true` when time in the last of them counts as work, not waiting. `class_wip_limits` is `{class name: limit}`, only the [class limits](board-columns.md#class-limits-since-13) that apply now, `{}` for none; REST's `field` id is left out.

**Watch out:** `wip_limit` is checked by both `move_card` and `create_card` (since 1.2); only a board import can leave `card_count` above it (see [Field Enforcement](../architecture/field-enforcement.md)). *(1.3+)* `wip_limit` `null` or `0` means no limit; a `0` is never enforced, and a column write of `0` or less is stored as `null`.

`policy` (since 1.3) is the column's written entry criteria and definition of done, `{"v": 1, "entry": [...], "done": [...], "mode": "advisory" | "confirm"}`, or `null`. It is [advisory](../features/column-policies.md), so `move_card` never refuses a move because of it. Read it before moving a card if you want to follow the team's policy.

`entry_enforcement` (`warn`, `block` or `hard`) and `entry_requirements` (since 1.3) are the column's [entry requirements](../features/entry-requirements.md), in the same shape as REST's column. Unlike `policy` they are enforced: `move_card` and `create_card` into a column whose requirements the card does not meet return `entry_requirements_unmet` in `block` and `hard` mode, so read them first.

## `list_swimlanes`

Lists a board's swimlanes, ordered by position. All board roles may call it.

**Arguments:** `board_id` (integer, required).

**Returns:** an array of `{id, uid, name, position, color, card_count, is_collapsed, wip_limit, weight_limit, health_status, effective_health_status, health_status_origin, computed_health_status, health_computed_at}`, plus `contact_email` for `admin`/`site_admin` callers only.

- A `collaborator`/`viewer` response omits `contact_email`, matching the same admin-only visibility the web UI already applies to swimlane contact info.
- `uid` is there since 1.3.
- `wip_limit` and `weight_limit` are the swimlane's own limits or `null`, since 1.3.
- `health_status` is the lane's manual health status, `on_track`/`at_risk`/`off_track` or `null` for no status, read-only, since 1.3.
- Since 1.3, the auto health fields REST serves are also included: `effective_health_status` (the pin, else the computed status, else `null`), `health_status_origin` (`manual`, `computed` or `null`), `computed_health_status` and `health_computed_at`.

## `list_cards`

Lists a board's cards, ordered by column position, then swimlane position, then card position, with ties broken by id so paging is stable. (The REST card list orders by `position` then id by default; the MCP ordering is the board's visual reading order.) All board roles may call it.

A call returns at most 200 cards.

When more cards match than were returned, the result says so in-band: the array is unchanged, but the result's content gains one extra text block, `Showing N of M cards; call again with offset=K`, and its `_meta` carries `{"visiban/total": M, "visiban/truncated": true}`. A complete result has neither.

Page past the cap with `limit`/`offset`. Pass `include_meta: true` to get the total and flag in the returned data itself.

**Trade-off for clients:** because the card array has no room for a flag, the notice is a plain text block after the per-card JSON blocks, and only on truncated calls. A client that JSON-parses every content block will hit one non-card block then; `structuredContent` (`{"result": [...]}`) is unchanged and is the machine-readable path. A `limit` of `0` is a total-only request and gets no notice; use `include_meta` for the total.

`limit`/`offset` and the totals mirror the REST `GET /api/v1/boards/{board_id}/cards/` endpoint's `X-Total-Count` / `X-Truncated` headers and `limit`/`offset` query params, with the same bounds. The names are deliberate: `limit` and `total`/`truncated` match the card list's own `?limit=` and headers (a second pagination style by design, see the [API overview](index.md)), and MCP `total` corresponds to the paginated REST envelope's `count` and to the `X-Total-Count` header.

**Arguments:**

- `board_id` (integer, required).
- Optional filters, ANDed together: `column_id`, `swimlane_id` (integers), `assignee` (username, case-insensitive), `priority`, `label` (name).
- `include_archived` (boolean, default `false`).
- `limit` (integer, default and maximum `200`; a larger value is clamped to `200`, as in REST).
- `offset` (integer, default `0`).
- `include_meta` (boolean, default `false`).

**Watch out:** A negative `limit`, or an `offset` above 2^62, returns a `validation_error`.

- A negative `offset` is treated as `0`, as on every REST endpoint (*1.2*), while a non-numeric `offset` is rejected by the input schema like any mistyped argument.
- The tool's input schema coerces numeric strings, whole numbers and JSON booleans (`"5"`, `5.0`, `true` becomes `1`) to integers, and rejects non-numeric or fractional values (`"abc"`, `5.5`) with an `isError` result.

**Deliberate differences from REST:** the MCP tool filters by names an agent can read, where REST filters by integer ids.

- `assignee` is a username (REST `?assignee=` takes a user id).
- `label` is a label name (REST `?label=` on the cross-board `GET /api/v1/cards/` takes a label id; the board-scoped list has no label filter).
- The `unassigned` and `overdue` filters exist only on the board-scoped REST list (`GET /api/v1/boards/{board_id}/cards/`); the cross-board `GET /api/v1/cards/` and this tool do not have them.
- To find unassigned cards over MCP, list the cards and check for `assignee: null`.

*Changed in 1.2: `limit`, `offset` and `include_meta` are new and optional, and the card fields are unchanged. A call that omits them returns the same array as before; the only difference is the in-band notice and `_meta` on a call that was truncated.*

**Returns:** by default, an array of `{id, uid, version, title, description, next_action, priority, assignee, labels, column, swimlane, due_date, position, created_at, updated_at, blocked_at, blocked_reason, blocked_until, gates_passed, dimension_plans}`.

- `blocked_until` (*added in 1.3*) is the block's [waiting date](cards.md#waiting-until-since-13) or `null`.
- `gates_passed` (*added in 1.3*) is how many sub-columns of its column the card has passed, `0` in a column without sub-columns.
- `dimension_plans` (*added in 1.3*) has one `{field, owner, next_action, target_date, updated_at}` entry per planned [dimension](../features/dimension-fields.md#dimension-plans-owner-next-action-target-date), `[]` when none is planned. `field` is a `{id, uid, name}` object (its `name` is what `set_dimension_plan` takes), `owner` a `{username, display_name}` object or `null`, `target_date` a `YYYY-MM-DD` string or `null`.
- Every card in tool and resource output (`board://`, `card://`) carries `dimension_plans`; the compact `aging_cards` rows do not.
- `assignee` is a `{username, display_name}` object or `null` (see [User fields](#user-fields)).
- `labels` is an array of names.
- `column`/`swimlane` are `{id, uid, name}` objects so a result can be fed straight into `move_card`.
- `uid`, `version`, and the `uid` inside `column`/`swimlane` are new in 1.3 (see [Stable identifiers](#stable-identifiers-uid) and [Optimistic concurrency](#optimistic-concurrency)).

`next_action` (*added in 1.3*) is the card's typed Next action, at most 200 characters, `""` when none. It is read-only through MCP: `create_card` and `update_card` do not take it.

A call that passes it with any non-null value is rejected with a `validation_error` tool error (`errors` `` {"next_action": ["This field is read-only over MCP; `create_card` and `update_card` do not take it."]} ``) and nothing is created or changed.

`blocked_at` (ISO 8601, or `null`) and `blocked_reason` (`""` when not blocked) are the card's manual blocked state, *added in 1.3* (see [`block_card`](#block_card)).

With `include_meta: true`, an object instead (and no in-band notice, since the data carries the signal): `{cards, total, truncated, limit, offset}`. `cards` is the same array described above; `total` is the number of cards matching the filters, ignoring `limit`/`offset`; `truncated` is `true` when more matching cards exist after the returned ones (fetch them with a larger `offset`); `limit` and `offset` echo the values applied.

## `create_card`

Creates a card, appended to the end of its column/swimlane cell (or inserted at `position` if given). Requires `admin` or `member` board role and the `mcp:write` scope.

**Arguments:** `board_id`, `column_id`, `swimlane_id`, `title` (required); `description`, `priority` (default `"medium"`), `assignee` (username of someone you may assign, see [Who you can assign](card-crud.md#who-you-can-assign)), `labels` (array of names), `due_date` (`YYYY-MM-DD`), `position` — all optional.

**Returns:** the created card, same shape as one row of `list_cards`. Writes a `CardMovement` record with no "from" column (matching how the REST API records card creation) and broadcasts `card.created` on the board's WebSocket channel.

The broadcast frame (and its [change-feed](events.md) row) carries the full card exactly as a REST create sends it, not the tool's return shape above. When `position` is given and differs from the position the card was appended at, the follow-up reorder also sends a `card.moved` frame (`{card}`, with no `movement`, plus since 1.3 the [`sibling_positions`](websocket-events-cards.md#sibling-positions-on-cardmoved-since-13) of the cards it shifted). *Fixed in 1.2: the frame carried the tool's return shape, which web clients could not apply.*

With `position`, the create and the reorder are one transaction: if the call returns an error, no card was created and no frame was sent, so it is safe to retry. *Fixed in 1.2: a reorder that failed left the card created behind the error, and a retry created a duplicate.*

**Watch out:** Enforces the column's and the swimlane's WIP and weight limits exactly as `move_card` does, with no override. Nothing is written:

- A create into a full column returns `wip_limit_exceeded`/`wip_hard_blocked`/`weight_limit_exceeded`.
- A create into a full swimlane (when the target column counts toward its limits) returns `swimlane_wip_limit_exceeded`/`swimlane_wip_hard_blocked`/`swimlane_weight_limit_exceeded`.
- A new card has no custom field values, so it has no class of service and never trips a [class limit](board-columns.md#class-limits-since-13).
- When both trip, the stricter one is returned (hard before soft, the column first when equal).

*Changed in 1.2: creates are checked. Changed in 1.3: swimlane limits.*

## `move_card`

Moves a card to a new column and/or swimlane and/or position. Requires `admin` or `member` board role and the `mcp:write` scope.

**Arguments:**

- `card_id` (required)
- `to_column_id`, `to_swimlane_id`: at least one required. The other keeps the card's value at the time of the move (*changed in 1.3*: a column or swimlane another user changed in the meantime is not written back).
- `position` (default `0`)
- `version` (integer, optional, *added in 1.3*): the card's `version` from a prior read, which makes the move fail with `version_conflict` if the card changed since (see [Optimistic concurrency](#optimistic-concurrency)).
- `gates_passed` (integer, optional, *added in 1.3*): the sub-column of the target column to put the card in, `0` for the first. Omitted, the card keeps its sub-column within the same column and starts at `0` in a new one.
- `gate_reason` (string, optional, *added in 1.3*): why the card goes back a sub-column, at most 500 characters. Stored as `reason` on each `reopen` in `gate_transitions`, and visible to everyone on the board. Ignored when the move does not go back.

**Returns:** `{"card": <card>, "movement": <movement-or-null>}`, plus `gate_transitions` (*added in 1.3*) when the move crosses a sub-column gate.

`movement` is `null` for a pure position reorder within the same cell (no column/swimlane change). Otherwise it carries `{id, from_column, to_column, from_swimlane, to_swimlane, from_column_uid, to_column_uid, from_swimlane_uid, to_swimlane_uid, to_sub_column, moved_at, moved_by, imported_from_username, entry_unmet}`. It carries no `notes`.

- The four `*_uid` keys (*added in 1.3*) are the column and swimlane UIDs captured when the movement was written, `null` where the matching name is `null` (no "from" cell on a creation row) or where an old row predates UID capture.
- `to_sub_column` (*added in 1.3*) is the name, as of the move, of the sub-column the card entered, `null` when the column has none or the movement was recorded without it.
- `entry_unmet` (*added in 1.3*) lists the [entry requirements](card-moves.md#entry-requirements-since-13-1923) a Warn column let the card in without, `null` otherwise.
- `imported_from_username` is `null` except on a row created by a board import with history (since 1.2), where it holds the username the import file named and `moved_by` is the user who imported it.

**Watch out:** Enforces the board's WIP/weight limits exactly as the REST move endpoint does ([taking back your own last move](card-moves.md#taking-back-a-move) included), with no override — a blocked move returns `wip_limit_exceeded`/`wip_hard_blocked`/`weight_limit_exceeded` rather than moving the card, or `class_wip_limit_exceeded`/`class_wip_hard_blocked` when the column is at its [class limit](board-columns.md#class-limits-since-13) for the card (since 1.3). A forward move that leaves a Block or Hard column's entry requirements unmet returns `entry_requirements_unmet` the same way (Block acts as Hard over MCP).

Broadcasts `card.moved` with the same payload as the REST move endpoint (`{card, movement}`, full card and movement objects, `movement` omitted for a same-cell reorder), plus since 1.3 the [`sibling_positions`](websocket-events-cards.md#sibling-positions-on-cardmoved-since-13) of the cards the move renumbered, not the tool's return shape. *Fixed in 1.2.*

## `update_card`

Updates one or more fields on a card. Requires `admin` or `member` board role and the `mcp:write` scope.

**Arguments:** `card_id` (required); any of `title`, `description`, `priority`, `assignee` (username), `labels`, `due_date`.

- Omitted fields are left unchanged. `labels: []` clears every label; `assignee: ""` unassigns the card.
- Cannot change a card's column or swimlane; use `move_card`.
- `version` (integer, optional, *added in 1.3*): the card's `version` from a prior read. The update then fails with `version_conflict`, changing nothing, if the card changed since (see [Optimistic concurrency](#optimistic-concurrency)).

**Returns:** the updated card, same shape as `create_card`.

Records a `CardActivity` audit entry per field that changed, and broadcasts `card.updated` with the full card, as a REST update does, not the tool's return shape. *Fixed in 1.2.*

## `block_card`

> **Added in 1.3**

Marks a card manually blocked, with a reason, so its blocked time is measured and can be grouped by reason. Same rules as the REST [block endpoint](cards.md#block-and-unblock-since-13): requires `admin` or `member` board role (a `member` may block only cards they created, unless a moderator) and the `mcp:write` scope.

**Arguments:** `card_id` and `reason` (required).

- `reason` is trimmed and must then be 1-500 characters; a blank or longer one returns `validation_error` with `errors.reason`.
- `until` (`YYYY-MM-DD`, optional) sets a [waiting date](cards.md#waiting-until-since-13), tomorrow to 90 days from today; out of range returns `validation_error` with `errors.until`. Changing the date later is REST only.

**Returns:** the updated card, same shape as `create_card`, with `blocked_at` and `blocked_reason` set and `version` bumped. Writes a block record and a `blocked` activity, and broadcasts `card.updated` with the full card. Returns `card_already_blocked` if the card already has an open block.

## `unblock_card`

> **Added in 1.3**

Clears a card's manual block. Same roles and scope as `block_card`.

**Arguments:** `card_id` (required); `resolution` (optional, up to 500 characters): how the block was resolved.

**Returns:** the updated card with `blocked_at: null` and `blocked_reason: ""`. Closes the block record (keeping its reason and duration), writes an `unblocked` activity, and broadcasts `card.updated`.

Returns `card_not_blocked` if the card has no open block. A `blocks` relation to another card is a separate signal (`blocker_count`) and is not cleared.

## `set_dimension_plan`

> **Added in 1.3**

Changes a card's plan for one [dimension field](../features/dimension-fields.md#dimension-plans-owner-next-action-target-date), the same write as `PATCH /api/v1/boards/{board_id}/cards/{id}/dimension-plans/{field_id}/`. Requires `admin` or `member` board role (a member may plan only cards they created) and the `mcp:write` scope.

**Arguments:**

- `card_id` (required).
- `field` (required): the dimension field's name on the card's board, matched exactly (field names are unique per board; a card's planned dimensions are listed by name in its `dimension_plans`).
- `owner` (optional): the username of someone you [may assign](card-crud.md#who-you-can-assign), or of the current owner, matched case-insensitively like `assignee` (see [User fields](#user-fields)).
- `next_action` (optional, up to 200 characters).
- `target_date` (optional, `YYYY-MM-DD`).

Only the arguments you send are changed, as with [`update_card`](#update_card). For `owner`, `next_action` and `target_date`:

- Omitted or `null`: left as it is. A kept owner is not checked again, so one who is no longer assignable stays.
- `""`: cleared. A plan with all three cleared is removed.
- Any other value: replaces that part.

The text `null` counts as null (the part is left as it is), and a next action that is itself a JSON array or object is refused.

A call that changes nothing and leaves out at least one of the three (including a call with none of them) makes no history entry, no `version` bump and no `card.updated`, and returns the card as it is. A call that sends all three bumps `version` and broadcasts `card.updated` even when they repeat the stored plan. This differs from the REST `PUT`, where an omitted key is cleared. Like every MCP tool, it never takes an internal user or field id.

**Returns:** the updated card, with the plan in `dimension_plans`. Each changed part of the plan is recorded in the card's history ([dimension plan edits](cards.md#card-activity-dimension-plan-edits-since-13)), `version` is bumped and `card.updated` is broadcast (except for the no-change call described above). Returns `object_not_found` when `field` names no dimension field on the card's board, and `validation_error` (naming `field`, `owner`, `next_action` or `target_date`) for an owner who is not an assignable member (`No assignable board member has this username.`, the same message for every reason), a NUL character in `field` or `owner`, an over-long next action or a malformed date.

## `archive_card`

Soft-deletes a card. Idempotent — archiving an already-archived card succeeds and returns its existing `archived_at`. Requires `admin` or `member` board role and the `mcp:write` scope.

**Arguments:** `card_id` (required).

**Returns:** `{"card_id": <id>, "card_uid": <uid>, "archived_at": <ISO 8601 timestamp>}`. `card_uid` (*added in 1.3*) is the card's [stable UID](#stable-identifiers-uid), the same value the `card.archived` WebSocket frame carries. The result has no card object and so no `version`.
