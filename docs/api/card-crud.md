# Cards: Create, read, and update

List, create, read, update, delete, and archive the cards on a board.

## Cards

### `GET /api/v1/boards/{board_id}/cards/`
List the board's active (non-archived) cards, optionally filtered. Returns at most 200 cards per request.

> **Response shape:** a bare JSON array (`[ {...}, {...} ]`), not the standard `{count, offset, page_size, results}` envelope of other list endpoints, and not the `{results, next_cursor}` shape of the cross-board [`GET /api/v1/cards/`](card-query.md#get-apiv1cards). Generic clients that assume an envelope must special-case it. The board UI bulk-loads cards via `GET /api/v1/boards/{board_id}/full/` (no cap); use this endpoint for targeted lookups such as search.

**200-card cap and truncation headers** (since 1.2)

Without `limit`/`offset` the response is the first 200 matching cards. Every `200` response also carries two headers that tell a client whether it got everything:

| Header | Value |
|---|---|
| `X-Total-Count` | Number of active cards matching the filters, ignoring `limit`/`offset` |
| `X-Truncated` | `true` when more matching cards exist after the returned ones, otherwise `false` |

Both headers are CORS-exposed, so cross-origin browser clients can read them.

To walk past the cap, page with `limit` and `offset` (offset paging, not the cursor paging of `GET /api/v1/cards/`):

```
GET /api/v1/boards/4/cards/?limit=200&offset=0     -> X-Total-Count: 450, X-Truncated: true
GET /api/v1/boards/4/cards/?limit=200&offset=200   -> X-Total-Count: 450, X-Truncated: true
GET /api/v1/boards/4/cards/?limit=200&offset=400   -> X-Total-Count: 450, X-Truncated: false
```

Rows are ordered by `ordering` with the card ID as tiebreaker, so a walk over an unchanged board returns every card exactly once. Cards created, moved or archived mid-walk can still shift rows across a page boundary; for a feed under concurrent writes use the cursor-paginated `GET /api/v1/cards/?board=<id>`.

**Query parameters**

| Parameter | Description |
|---|---|
| `?limit=<n>` | Maximum cards to return |
| `?offset=<n>` | Number of matching cards to skip |
| `?search=<q>` | Filter by title and description (partial, case-insensitive) |
| `?assignee=<id>` | Filter by assignee user ID |
| `?unassigned=true` | Return only cards with no assignee (`false` returns only assigned cards) |
| `?priority=<value>` | Filter by priority (`low`, `medium`, `high`, `urgent`) |
| `?column=<id>` | Filter by column ID |
| `?swimlane=<id>` | Filter by swimlane ID |
| `?due_before=<YYYY-MM-DD>` | Cards with a due date on or before this date (ISO 8601) |
| `?due_after=<YYYY-MM-DD>` | Cards with a due date on or after this date (ISO 8601) |
| `?overdue=true` | Cards past their due date |
| `?blocked=true` | Cards that are blocked (the card's `is_blocked`) |
| `?ordering=<field>` | Sort results |

**Yes, but:**

- **`?limit=<n>`:**
    - Default and maximum `200`; a larger value is clamped to `200`.
    - `0` returns `[]` with the headers set (a count-only request).
    - A blank value means the default. A negative or non-integer value returns `400` with `{"detail": "...", "code": "invalid_query_param"}`.
- **`?offset=<n>`:**
    - Default `0`. An offset past the end returns `[]`, and a blank value means the default.
    - A negative or non-integer value is treated as `0`, as on every other endpoint (*Changed in 1.2*).
    - Only a value above 2^62 returns `400`, with `{"detail": "...", "code": "invalid_query_param"}` like a bad `limit`.
- **`?search=<q>`:**
    - Results are unchanged for ASCII text. Case folding of some non-ASCII letters, such as Turkish dotted/dotless i and Greek final sigma, may differ from earlier releases.
    - A value containing a NUL (0x00) character returns `400` with `{"detail": "search must not contain NUL (0x00) characters.", "code": "invalid_query_param"}` (*Changed in 1.3*).
- **`?overdue=true`:** past due means the due date is set and is before today in `INSTANCE_TIMEZONE`, UTC by default. `false` returns the rest: cards with no due date or a due date of today or later.
- **`?blocked=true`:** a card can be blocked manually or by an active `blocks` relation. `false` returns the rest. *Added in 1.3*.
- **`?ordering=<field>`:** prefix with `-` for descending. Allowed fields are `position` (default), `due_date`, `created_at` and `priority`. Example: `?ordering=-due_date`.

A filter value that fails its type check returns `400` with the field-keyed body this endpoint has returned since 1.1, plus `detail` and `code` (*added in 1.2*): `?assignee=x` gives `{"assignee": ["Enter a number."], "detail": "assignee: Enter a number.", "code": "invalid_query_param"}`. Branch on `code`. See [Error responses](index.md#error-responses).

### `POST /api/v1/boards/{board_id}/cards/`
Create a card. Requires member or above. The target column must have `allow_card_creation` enabled.

The target column's WIP and weight limits are enforced exactly as on a [move](card-moves.md#wip-weight-limit-enforcement) into it: `409` with `wip_limit_exceeded`, `wip_hard_blocked`, or `weight_limit_exceeded`, and a board admin (or the card's assignee, [when enabled](card-stages.md#force-overrides-assignee-basis-reasons-and-audit-since-13)) may pass the optional `?force=true` query parameter to override a soft limit (anyone else gets `403`; hard mode has no override). *Changed in 1.2: creates are checked.* Since 1.3 a create with a limited class of service in `custom_field_values` is also checked against the column's [class limit](card-moves.md#class-limits).

`notify_assignee` (optional boolean, default `false`, since 1.3): `true` sends the card's assignee the `assigned` notification ("You were assigned to ..."), once the create commits. It is the same one an assignee change sends.

- **Skipped** when the assignee is the caller, is inactive, turned off `notif_card_assigned`, or is not a current member of the board.
- **Who sends it:** the web app sends it only for a swimlane [default team](boards.md)'s pre-assignment. The MCP `create_card` tool and board import never send it.
- **Without it,** a create with an `assignee_id` sends no `assigned` notification.
- **Bad value:** a value that is not a JSON boolean returns `400` keyed `notify_assignee`.
- **Updates:** ignored on update.

When the `assigned` notification is sent, the card's creation does not also send the "moved to `<first column>`" one, so the assignee gets exactly one notification (*changed in 1.3*, only for creates with `notify_assignee: true`).

Every other create keeps its "moved" notification: an assignee who has **Card moved** on is still told the new card "moved to" its first column.

Since 1.3, the role is checked before the body is validated: a caller below member (a viewer or collaborator) gets `403` even when the body is invalid. Members still get `400` for an invalid body, and a caller with no access to the board gets `404`.

*Changed in 1.3*: a create in a [column with sub-columns](card-stages.md#gated-stages-and-gate-transitions-13-1102) records `to_gates_passed: 0`, the first sub-column, on the card's creation movement. In a column without sub-columns it is `null`, and movements recorded before 1.3 keep `null`.

Since 1.2, a create returns `404 Not Found` (nothing is written) when its target column or swimlane, or the board, was deleted while the request was in flight.

**Request**
```json
{
  "title": "Fix login bug",
  "column": 1,
  "swimlane": 2,
  "priority": "high",
  "assignee_id": 5,
  "label_ids": [1, 3],
  "due_date": "2026-04-01",
  "weight": 2
}
```

**Request fields**

| Field | Required | Description |
|---|---|---|
| `title` | Yes | At most 500 characters. |
| `column`, `swimlane` | Yes | Ids on this board. |
| `description` | No | At most 50,000 characters. |
| `priority` | No | Default `medium`; see the board's `allowed_priorities`. |
| `assignee_id` | No | User id of someone you may assign (see [Who you can assign](#who-you-can-assign)), or `null`. |
| `label_ids` | No | Label ids of this board. |
| `due_date` | No | `YYYY-MM-DD`. |
| `weight` | No | Integer, `0` or more, default `1`. A negative value returns `400`. |
| `position` | No | Integer position in the cell. |
| `custom_field_values`, `external_ref` | No | See below. |
| `next_action` | No | At most 200 characters. |
| `notify_assignee` | No | See above. |

**Response** `201 Created`

```json
{
  "id": 1, "uid": "6d229b9960e77ae8", "column": 1, "swimlane": 1, "title": "Fix login bug",
  "description": "", "priority": "high", "assignee": null,
  "labels": [{"id": 1, "uid": "f9ffb681e4e064bb", "name": "Bug", "color": "#EF4444"}],
  "due_date": "2027-01-15", "weight": 2, "position": 0,
  "created_by": {"id": 1, "username": "maria", "display_name": "", "avatar_url": ""},
  "created_at": "2026-12-23T21:52:56.514826Z", "updated_at": "2026-12-23T21:52:56.514836Z",
  "last_moved_at": "2026-12-23T21:52:56.516147Z", "last_move_is_creation": true,
  "column_entered_at": "2026-12-23T21:52:56.516147Z", "attachment_count": 0,
  "reference_count": 0, "checklist_total": 0, "checklist_done": 0,
  "checklist_open_due_dates": [], "checklist_open_assignee_ids": [], "is_stale": false,
  "archived_at": null, "version": 1, "custom_field_values": [], "dimension_plans": [],
  "dimension_states": [], "blocker_count": 0, "external_ref": null, "assigned_by": null,
  "is_blocked": false, "blocked_at": null, "blocked_reason": "", "blocked_until": null,
  "entry_override_at": null, "entry_override_reason": "", "gates_passed": 0, "next_action": ""
}
```

**Errors**

| Status | Cause |
|---|---|
| `400 Bad Request` | A required field is missing (`{"title": ["This field is required."]}`), a value is invalid, or the column refuses new cards (`{"column": "Card creation is not allowed in this column."}`). |
| `401 Unauthorized` | No valid credential. |
| `403 Forbidden` | Your role is viewer or collaborator, the token lacks the `write` scope, or you passed `?force=true` without the right to override. |
| `404 Not Found` | No access to the board, or the board, column or swimlane was deleted during the request. |
| `409 Conflict` | A WIP or weight limit, for example `{"code": "wip_limit_exceeded", "column_name": "QA", "current_count": 1, "wip_limit": 1}`. |

### Who you can assign

*Changed in 1.3.* This applies to card and checklist item assignees, dimension plan owners, [bulk reassignment](card-query.md#post-apiv1needs-reassignmentassign) and the [MCP tools](mcp-card-tools.md). "Assignable" means the role is `admin`, `member` or `collaborator`, never `viewer`.

| Caller | May assign |
|---|---|
| Site admin who can access the board | Every assignable account, including users with all-content access who aren't on the board |
| Anyone else with write access, board admins included | People whose listed role on the board (owner, board membership or group role) is assignable |

A deactivated account can't be assigned by anyone.

Sending back the person a card or item already has is accepted, whoever they are. Any other id returns `400`, keyed by the field, for example `{"assignee_id": ["Invalid pk \"42\" - object does not exist."]}`.

### `GET /api/v1/boards/{board_id}/cards/{id}/`
Get a single card. The response includes two read-only values:

- `uid`: a stable 16-character hex identifier that survives rename, move, and reassignment.
- `version`: an integer that increments when the card changes. It never decreases.

See `version` under the field table for what increments it.

**Card response field table**

Every card object has these fields, in this endpoint, `POST /cards/`, `PATCH /cards/{id}/`, `GET /cards/`, and all mutation responses (archive, unarchive, move).

| Field | Type | Read-only | Nullable | Description |
|---|---|---|---|---|
| `id` | integer | yes | no | Database primary key |
| `uid` | string | yes | no | Stable 16-character hex UID; never changes after creation |
| `column` | integer | no | no | Column FK ID; update via the [move endpoint](card-moves.md#move) only |
| `swimlane` | integer | no | no | Swimlane FK ID; update via the [move endpoint](card-moves.md#move) only |
| `title` | string | no | no | Card title |
| `description` | string | no | no | Rich-text description (plain text or Markdown); empty string if unset |
| `next_action` | string | no | no | *Added in 1.3*. The typed Next action |
| `priority` | string | no | no | One of `"low"`, `"medium"`, `"high"`, `"urgent"` |
| `assignee` | object / null | yes | yes | Assignee user — `{ id, username, display_name, avatar_url }` or `null` |
| `assignee_id` | integer / null | write-only | yes | Write-only FK for setting the assignee; omitted from responses |
| `labels` | array | yes | no | Array of label objects — `[{ id, uid, name, color }]` |
| `label_ids` | integer[] | write-only | no | Write-only list of label PKs; omitted from responses |
| `due_date` | string / null | no | yes | ISO 8601 date (e.g. `"2026-04-01"`) or `null` |
| `weight` | integer | no | no | Story-point weight, `0` or more; default `1`. A negative weight saved before 1.3 is kept and counts as `0` in weight totals |
| `position` | integer | no | no | Sort order within the column/swimlane cell (0-based) |
| `created_by` | object / null | yes | yes | User who created the card — same shape as `assignee`; `null` for cards created before the field was added |
| `created_at` | string | yes | no | ISO 8601 creation timestamp |
| `updated_at` | string | yes | no | ISO 8601 timestamp of last field update |
| `last_moved_at` | string / null | yes | yes | ISO 8601 timestamp of the card's most recent `CardMovement`; `null` for cards that have never been moved |
| `last_move_is_creation` | boolean | yes | yes | `true` when the most recent `CardMovement` is the card's creation rather than a move |
| `column_entered_at` | string / null | yes | yes | ISO 8601 start of the card's open visit to its current column, since 1.3 |
| `attachment_count` | integer | yes | no | Number of attachments on this card |
| `reference_count` | integer | yes | no | Number of [links](card-content.md#links-references-since-13) on this card, since 1.3 |
| `checklist_total` | integer | yes | no | Total number of checklist items |
| `checklist_done` | integer | yes | no | Number of checked checklist items |
| `checklist_open_due_dates` | array of strings | yes | no | Sorted `YYYY-MM-DD` due dates of the unchecked checklist items that have one (since 1.3) |
| `checklist_open_assignee_ids` | array of integers | yes | no | One user id per unchecked checklist item that has an assignee (since 1.3) |
| `is_stale` | boolean | yes | no | `true` when the card has been in its current column longer than that column's effective stale threshold |
| `archived_at` | string / null | yes | yes | ISO 8601 timestamp of archiving, or `null` for active cards |
| `version` | integer | yes | no | Optimistic concurrency counter |
| `custom_field_values` | array | no | no | Values for the board's [custom fields](boards.md#custom-fields-since-12), as `[{ field_definition, value }]` |
| `dimension_plans` | array | yes | no | *Added in 1.3*. One entry per planned [dimension](../features/dimension-fields.md#dimension-fields-13) |
| `dimension_states` | array | yes | no | *Added in 1.3*. When each [dimension](../features/dimension-fields.md#dimension-fields-13)'s value last changed |
| `gates_passed` | integer | yes | no | *Added in 1.3*. How many sub-column [gates](card-stages.md#gated-stages-and-gate-transitions-13-1102) the card has passed in its column; `0` is the first sub-column |
| `assigned_by` | integer / null | yes | yes | *Added in 1.3*. User id of who set the current `assignee`; `null` when unassigned, not recorded (imported and seeded cards), or the assigner's account was deleted |
| `external_ref` | object / null | no | no | Link to the GitLab/GitHub merge request, pull request, or issue that implements this card (since 1.2) |
| `is_blocked` | boolean | yes | no | `true` when the card is blocked manually or by at least one active `blocks` relation (*added in 1.3*) |
| `blocked_at` | string / null | yes | yes | *Added in 1.3*. When the card's open [manual block](card-moves.md#block-and-unblock-since-13) started |
| `blocked_reason` | string | yes | no | *Added in 1.3*. The open manual block's reason |
| `blocked_until` | string / null | yes | yes | *Added in 1.3*. The open manual block's "Waiting until" date (`YYYY-MM-DD`), or `null` |
| `entry_override_at` | string (ISO 8601) \| null | yes | yes | When an override last got the card past its **current** column's entry requirements (*added in 1.3*) |
| `entry_override_reason` | string | yes | no | *Added in 1.3*. The reason recorded with that override |
| `blocker_count` | integer | yes | no | Number of active cards blocking this one (see [Relations](card-relations.md#relations-since-12)) |

Some reads add more card fields, documented with their features. Write responses don't carry them:

- [`parent`](card-relations.md#parent-on-a-card) and [`children_rollup`](card-relations.md#children_rollup-since-13)
- `planned`, `needed_now`, `needed_at_column`, `needed_at_column_name`, `planned_released_at` and `needed_now_reason`: see [Planned children](card-relations.md#planned-children-since-13)

**Yes, but:**

- **`next_action`:**
    - At most 200 characters; `""` when none was typed. It is writable with the same permission as `title`.
    - A change records a `next_action_change` history row and broadcasts `card.updated`.
    - When it is empty, clients fall back to the first open checklist item, then the first open child card the viewer can open. The server never computes a fallback.
    - JSON export and import and the MCP card shape carry it.
- **`position`:** update it via the [move endpoint](card-moves.md#move) only. Since 1.2, a `PATCH`/`PUT` that changes it returns `400 Bad Request`.
- **`last_move_is_creation`:** the creation movement has an empty `from_column_name` and type `move`. Clients use this field to avoid labeling a new card "moved"; `last_moved_at` is unchanged.
- **`column_entered_at`:**
    - It is the clock the [dwell time overlay](../features/filtering.md#dwell-time) runs from. Definition: [Flow metric definitions](../development/flow-metric-definitions.md#bottleneck-overlay-459).
    - A swimlane-only move does not change it, unlike `last_moved_at`. A move to another column, a restore or a reopen does.
    - `null` for an archived card, a card in a done column, and a card with no measured open visit (no recorded movement, or a column that does not match its history).
    - Not on the anonymous share-link payload.
- **`reference_count`:** not on the anonymous share-link payload.
- **`checklist_open_due_dates`:** not on the anonymous share-link payload.
- **`checklist_open_assignee_ids`:** a user repeats once per item. Not on the anonymous share-link payload.
- **`is_stale`, threshold** (*1.3+*): the effective threshold is `effective_staleness_threshold_days`, the column's own days or the board's `staleness_threshold_days`. A never-stale column never makes a card stale.
- **`is_stale`, age:** it counts from when the card entered its current column, or from its release for a card released from planned if that is later. A card with no history counts from its creation.
- **`is_stale`, moves:** swimlane moves, sub-column moves and reorders do not reset the age; leaving and re-entering a column does.
- **`is_stale`, upgrade:** *changed in 1.3*, so `is_stale` and stale counts can rise after the upgrade.
- **`is_stale`, Done column:** such a card is judged on its last move against the board's `staleness_threshold_days`, so it can be `true`; clients decide display. The stale-card notification digest, by contrast, skips Done-column cards.
- **`is_stale`, waiting:** a card waiting until a date is not stale until that date.
- **`version`, increments:** when the card's fields are updated (including its labels and custom-field values), the card is moved, or the card is saved in the Django admin. Since 1.3 it also increments when the card is blocked or unblocked, when an admin save only archives or restores it, when a field's **Use as a check** switch (`is_dimension`) is turned on again and returns the card's hidden dimension plan, and when a `choice_renames` choice rename changes the card's value.
- **`version`, admin saves:** after one, a move sent with the `version` read before an admin save gets `409 version_conflict`.
- **`version`, unchanged by:** archiving and restoring through the API or MCP, and comment, attachment, link, checklist or relation changes.
- **`version`, use:** it never decreases, so a client can discard a copy of the card whose `version` is lower than the one it holds. Pass it as `version` in the [move endpoint](card-moves.md#move) to enable OCC; PATCH and PUT do not accept or check `version`.
- **`custom_field_values`:** readable and writable in the same shape; see below. It is an empty array when the card has no values.
- **`dimension_plans`:**
    - The shape is `[{ field_id, owner, next_action, target_date, updated_at }]`. `owner` is a user object or `null`, and `target_date` is `YYYY-MM-DD` or `null`.
    - Read-only here; written through the [dimension plan endpoint](card-moves.md#dimension-plans-since-13). Empty array when nothing is planned. Not part of the public share payload.
    - Only fields that are a dimension now have an entry. Turning `is_dimension` off hides a field's plans and turning it on [brings them back](board-custom-fields.md#custom-fields-since-12).
- **`dimension_states`:** the shape is `[{ field_id, changed_at }]`, one entry per dimension field that has a value, in the board's field order.
- **`dimension_states`, `changed_at`:** an ISO 8601 timestamp, or `null` when the time is unknown (a value set before 1.3 with no matching history entry, or one written on 1.3 by CSV import or the seed and demo commands, which record no time).
- **`dimension_states`, changes:** only a real change moves `changed_at`: saving the value a card already has does not. Clearing a value removes its entry; a dimension with no value is "not set", and its age is the card's `column_entered_at`.
- **`dimension_states`, payload:** carried by the card's existing value read, so it adds no query. Not part of the public share payload.
- **`external_ref`:** the shape is `{ provider, ref, url }` or `null`. Always present; `null` when unset. Readable and writable in the same shape; see [External ref](#external-ref-since-12).
- **`is_blocked`:** manually means `blocked_at` is set; by relation means `blocker_count` > 0. It is derived, and is the one signal the card face and the board's **Blocked only** filter show.
- **`blocked_at`:** `null` when the card is not manually blocked. Changes only through the block and unblock endpoints; PATCH ignores it.
- **`blocked_reason`:** `""` when not manually blocked. Changes only through the block endpoint.
- **`blocked_until`:**
    - Before that date `is_stale` is `false` and `is_blocked` stays `true`. It may be in the past: the wait ended and the card is still blocked.
    - Changes only through the [block endpoints](card-moves.md#waiting-until-since-13); PATCH ignores it.
- **`entry_override_at`, what sets it:** the card was moved (or created, or restored) past the requirements with an override during the current visit to its column. That is `?force=true` on a Block column, by an admin or the card's eligible assignee; a Hard column refuses every role.
- **`entry_override_at`, when `null`:** moving to another column clears it until an override is written there, and an override from an earlier visit to the same column does not count: a card moved out and back in without an override reads `null`.
- **`entry_override_at`, archived:** `null` also for an archived card (archiving ends the visit).
- **`entry_override_at`, display:** the board shows "Overridden · N unmet" from it. Never on share-link payloads.
- **`entry_override_reason`:** `""` when `entry_override_at` is `null`. Never on share-link payloads.
- **`blocker_count`:**
    - Counts only the `blocks` relation type, only where this card is the blocked end, and only where the blocking card is not archived. `relates_to` never contributes.
    - The relation list itself is not on the card payload; fetch it from the relations endpoint.

**Example response**

```json
{
  "id": 101,
  "uid": "3a9f1c2d7e4b8a05",
  "column": 2,
  "swimlane": 1,
  "title": "Fix login bug",
  "description": "Steps to reproduce: ...",
  "next_action": "",
  "priority": "high",
  "assignee": { "id": 7, "username": "alice", "display_name": "Alice Smith", "avatar_url": null },
  "labels": [{ "id": 3, "uid": "lb_abc123", "name": "Bug", "color": "#EF4444" }],
  "due_date": "2026-04-01",
  "weight": 2,
  "position": 0,
  "created_by": { "id": 5, "username": "bob", "display_name": "Bob Jones", "avatar_url": null },
  "created_at": "2026-03-01T10:00:00Z",
  "updated_at": "2026-03-15T09:41:22Z",
  "last_moved_at": "2026-03-15T09:41:22Z",
  "last_move_is_creation": false,
  "column_entered_at": "2026-03-15T09:41:22Z",
  "attachment_count": 2,
  "reference_count": 1,
  "checklist_total": 3,
  "checklist_done": 1,
  "checklist_open_due_dates": ["2026-04-02"],
  "checklist_open_assignee_ids": [7],
  "is_stale": false,
  "archived_at": null,
  "version": 4,
  "custom_field_values": [
    { "field_definition": 12, "value": "raid10" },
    { "field_definition": 13, "value": "4" }
  ],
  "external_ref": {
    "provider": "gitlab",
    "ref": "acme/webapp!45",
    "url": "https://gitlab.com/acme/webapp/-/merge_requests/45"
  },
  "blocker_count": 1,
  "is_blocked": true,
  "blocked_at": null,
  "blocked_reason": "",
  "blocked_until": null,
  "entry_override_at": null,
  "entry_override_reason": ""
}
```

### `PATCH /api/v1/boards/{board_id}/cards/{id}/`
Update card fields. Requires member or above. Returns `404 Not Found` if the card was deleted concurrently; nothing is saved.

A PATCH/PUT racing an archive or move is evaluated against the card's state when written, not when the request began:

- It returns `404 Not Found` if the card was archived concurrently (as for any archived card).
- A concurrent move is kept. Only the submitted fields change, and echoing the pre-move `column`/`swimlane`/`position` is rejected with `use_move_endpoint` (see below).

> **Ownership gate:** Members may only edit cards they created. A member who did not create the card must have the `is_moderator` entitlement or be a board admin. Non-moderator members who did not create the card receive `403 Forbidden`.

**Patchable fields:** `title`, `description`, `priority`, `weight`, `due_date`, `assignee_id`, `label_ids`, `custom_field_values`, `external_ref`

*(1.3+)* Changing the `title` or `assignee_id` of a card that is a live child also sends `card.children_changed` `{parent_id}` to its parent's board (not for other fields), so the parent's Children tab and Children view refresh. The same holds for a title or assignee change made through MCP or the Django admin. See [WebSockets](websockets.md).

> **Links and images in a description (changed in 1.3):** on every instance, a `description` write is held to the same link and image rules as a `"markdown"` comment:
>
> - **Link targets** must be `http:`, `https:` or `mailto:`.
> - **Image sources** must be `attachment:<id>` naming a file uploaded to this same card with `source` `description` or `comment`, or `attachment:missing`. A file added under Links and files with `source` `upload` or `paste` is refused, because only inline uploads have their metadata removed.
> - **Link definitions** (`[r]: https://...`, at any depth of blockquote or list nesting) are accepted only when their target is one a link may have (`http:`, `https:`, `mailto:` or no scheme).
> - **Reference-style images** (`![a][r]`) are refused next to any definition.
> - **Refused raw HTML:** the tags that link to or load something (`<a>`, `<img>`, `<iframe>`, `<svg>`, `<script>` and similar), form controls (`<input>`, `<button>`, `<textarea>`, `<select>`), and `<dialog>`, `<template>`, `<xmp>`, `<math>` and `<noscript>`.
> - **Accepted:** other raw HTML, such as the `<span style="color: ...">` the editor writes for text colors or a `<details>` block. So is plain bracket text an integration may write (`Tags: [draft] [urgent]`, `a[i][j]`, `[Note]: call Bob first`).
>
> A refusal is `400` with the reason on `description`, for example `{"description": ["Images can only show a file attached to this card."]}`. A card being created has no files yet, so a create with any `attachment:<id>` image is refused.
>
> A request that resends the card's current description unchanged is not checked, so a description saved before 1.3 keeps saving alongside edits to other fields.

> **Public demo (since 1.3):** on a [public demo](../administration/demo-data.md#hosted-demo-instance) instance (`DEMO_MODE`), a `description` that contains a link or an image is refused with `400` on `description` and `code: "demo_read_only"` (detail: "This is a shared demo — links and images can't be added here."). Descriptions without links or images, and every other field, save as usual.

**`PUT /api/v1/boards/{board_id}/cards/{id}/`** is also accepted, with the same permissions, ownership gate, side effects and errors. The difference is which fields are required:

- `PATCH` needs none.
- `PUT` requires `title`, `column` and `swimlane`, as on create. `column` and `swimlane` must be the card's *current* values (see the note below on moving cards), so a `PUT` is in practice a round trip of a card you just read.

Any other field a `PUT` leaves out keeps its current value; it is not reset. Prefer `PATCH` for edits.

> **Class limit (since 1.3):** changing the card's class of service in `custom_field_values` to a class its column limits returns `409` with `class_wip_limit_exceeded` (a board admin (or the card's assignee, [when enabled](card-stages.md#force-overrides-assignee-basis-reasons-and-audit-since-13)) may pass `?force=true`) or `class_wip_hard_blocked`, and nothing is saved. One `?force=true` covers this and a weight limit in the same request. See [Class limits](card-moves.md#class-limits).
>
> **Weight limit:** raising `weight` in a column with a `weight_limit`, on a board with `enforce_weight_limits` on, returns `409` with `weight_limit_exceeded` (same body as a [move](card-moves.md#wip-weight-limit-enforcement)) when the column's total would exceed the limit. A board admin (or the card's assignee, [when enabled](card-stages.md#force-overrides-assignee-basis-reasons-and-audit-since-13)) may override with the optional `?force=true` query parameter.
>
> **Minimum *(1.3+)*:** `weight` is `0` or more, and a negative value returns `400` (`{"weight": ["Weight must be 0 or more."]}`). A card already holding a negative weight can still be edited, including by sending that same value back.

> Lowering `weight`, leaving it unchanged, or editing any other field is never blocked, even in a column already over its WIP or weight limit, except a class change, above. The WIP limit is not checked, since the column's card count does not change. *Changed in 1.2.*

#### Custom field values (since 1.2)

`custom_field_values` reads and writes in the same shape, so a returned representation can be sent straight back:

```json
{ "custom_field_values": [{ "field_definition": 12, "value": "raid10" }] }
```

- **Only the fields named in the payload are touched.** A PATCH naming one field leaves every other value alone.
- **Sending `""` or `null` clears a field**, removing its value rather than storing a blank. A cleared field is absent from later responses.
- Values are validated and normalized per the definition's `field_type`:
    - `number`: must parse as a finite decimal.
    - `date`: must be `YYYY-MM-DD`.
    - `dropdown`: must be one of the definition's current `choices`.
    - `checkbox`: accepts `true`/`false`, `"true"`/`"false"`, `"1"`/`"0"` and `"yes"`/`"no"` and stores `"true"` or `"false"`.
    - `url`: must be an absolute `http://` or `https://` URL. See [URL fields](boards.md#url-fields).
    - `multi_select`: read back as a JSON array *string* (`"[\"web\",\"ios\"]"`). It may be written as that string, as an array of strings, or as one plain choice; every entry must be a current choice or one already on the card. See [Multi-select fields](boards.md#multi-select-fields).
    - `person` *(since 1.3)*: the id of an active member of the board, viewers included, or the value already on the card. Read back as a string of digits. See [Person fields](board-custom-fields.md#person-fields-since-13).
- A value may be at most 500 characters; a longer one (a long URL or a long multi-select included) is rejected, not truncated.
- *(Since 1.3)* A `date` value is stored and read back as `YYYY-MM-DD`, whichever other spelling of the same day the server also accepts (`20260105`, `2026-1-5`, or an ISO week date such as `2026-W02-1` or `2026-W02`, which is that week's Monday).
- A `number` value keeps the spelling you sent (`"1.50"`, `"1e3"`), except that digit-group underscores and non-ASCII digits are rewritten (`"1_000"` is stored as `"1000"`). The value is still a string.
- Values stored by earlier versions are rewritten the same way by the upgrade's migration, so a value you read back may differ in spelling from the one you wrote.
- A `field_definition` id that does not belong to this card's board is rejected with `400`,
  as is the same field appearing twice in one payload.
- Setting a value is a card edit: it uses the same role allow-list and ownership gate as any other field, bumps `version`, and appears in the `card.updated` WebSocket payload.
- A field definition's `is_required` is **deprecated and never enforced** in 1.x: a create or update that leaves it empty is accepted. Column [entry requirements](boards.md#put-apiv1boardsidcolumnscol_identry-requirements-since-13-1923) are the way to require a value.

**Errors:**
- `400 Bad Request` with the message on `custom_field_values` for any of the above. The whole update is rolled back, so one failed value never leaves a card half-updated.

#### External ref (since 1.2)

`external_ref` links a card to the merge request, pull request, or issue that implements it. It is also accepted on `POST /api/v1/boards/{board_id}/cards/`. Read and write share one shape:

```json
{
  "external_ref": {
    "provider": "github",
    "ref": "acme/webapp#123",
    "url": "https://github.com/acme/webapp/pull/123"
  }
}
```

| Key | Type | Description |
|---|---|---|
| `provider` | string | One of `"gitlab"`, `"github"`, `"other"` |
| `ref` | string | 1-255 characters |
| `url` | string | At most 2048 characters |

**Yes, but:**

- **`ref`:**
    - Surrounding whitespace is trimmed. Inner whitespace, control, and invisible Unicode formatting characters (e.g. zero-width space, bidi overrides) are not allowed.
    - It is freeform, e.g. `owner/repo#123` or `group/proj!45`.
- **`url`:**
    - Must be an absolute `http` or `https` URL with a host.
    - Surrounding whitespace is trimmed. Embedded whitespace, control, or invisible formatting characters are rejected, as are backslashes and a percent-encoded host.

- **Omitting the key leaves the link untouched.** Sending `null` removes it. Sending an object replaces the whole link; all three keys are required even on PATCH, and a partial object is a `400`.
- The response always includes the key; it is `null` when no link is set.
- `javascript:`, `data:`, `ftp:`, protocol-relative, and relative URLs are rejected, as are
  URLs that embed credentials (`user:pass@host`). The host is not checked against `provider`,
  so self-hosted GitLab and GitHub Enterprise URLs are accepted.
- Setting the link is a card edit: it uses the same role allow-list and ownership gate as any other field (viewers receive `403`), bumps `version`, and appears in the `card.updated` WebSocket payload. This release writes no activity-history entry.
- Not included in the anonymous public share-link payload, because a ref can reveal private repository names.
- The field names and value rules above are a stable public contract. The model's `full_clean()` enforces the same rules, so an integration that writes the table directly must call it (or use the API).

**Errors:** `400 Bad Request` with the error nested under `external_ref`, keyed by sub-field:

```json
{ "external_ref": { "url": ["Only http and https URLs are allowed."] } }
```

A non-object value (other than `null`) returns
`{ "external_ref": { "non_field_errors": ["..."] } }`.

> **`column`, `swimlane`, and `position` cannot be changed via PATCH/PUT.** Echoing the card's *current* value is accepted, so a PUT client that round-trips the full representation still works. Submitting a *different* value, on the same board or another, is rejected with `400` and body `{"code": "use_move_endpoint", "detail": "..."}`. To move a card, always use `POST /api/v1/boards/{board_id}/cards/{id}/move/`, which enforces WIP/weight limits and writes the `CardMovement` audit trail.

> `column` and `swimlane` are also rejected on **create** (`POST`) when they reference a column/swimlane belonging to a different board — `400`, not `404`.

> `uid` is not patchable — any `uid` value sent in the request body is silently ignored.

### `DELETE /api/v1/boards/{board_id}/cards/{id}/`
Delete a card. Requires member or above.

- `404 Not Found` if the card was deleted or archived concurrently; the request has no effect.
- `409 Conflict` with `{"code": "links_changed", "detail": ...}` if the card's parent/child links kept changing while it was being deleted; nothing is deleted, retry the request.

> **Ownership gate:** same rule as [PATCH](#patch-apiv1boardsboard_idcardsid): members may only delete cards they created. A member who did not create the card must have the `is_moderator` entitlement or be a board admin. Non-moderator members who did not create the card receive `403 Forbidden`.

Deleting a card also deletes its [relations](card-relations.md#relations-since-12). Broadcasts
`card.deleted`, plus `card.updated` for every card this one was actively
blocking, whose `blocker_count` drops as a result. *(1.3+)* Above 100 such
cards on one board, that board gets one `card.bulk_updated`
`{ "card_ids": [], "reload": true }` instead; see [WebSockets](websockets.md).

---

## Archive

### `POST /api/v1/boards/{board_id}/cards/{id}/archive/`
Soft-delete a card. Takes no body. Sets `archived_at` to now, removes the card from the active board view, and excludes it from WIP/weight counts.

**Minimum role: Member.**

Returns `404 Not Found` if the card was deleted concurrently. If the delete lands after the archive committed, the archive stays applied but the response is still `404`, since no card is left to return.

> **Ownership gate:** same rule as [PATCH](#patch-apiv1boardsboard_idcardsid): members may only archive cards they created. A member who did not create the card must have the `is_moderator` entitlement or be a board admin. Non-moderator members who did not create the card receive `403 Forbidden`.

If the card is already archived this is a no-op — `200 OK` is returned with the current card state.

**Response** — full card object with `archived_at` set.

Broadcasts `card.archived` to all board WebSocket subscribers. Also broadcasts `card.updated` for every card this one was actively blocking, whose [`blocker_count`](card-relations.md#relations-since-12) changes when it leaves (or rejoins) the board. *(1.3+)* Above 100 such cards on one board, that board gets one `card.bulk_updated` `{ "card_ids": [], "reload": true }` instead; see [WebSockets](websockets.md).

### `POST /api/v1/boards/{board_id}/cards/{id}/unarchive/`
Unarchive a card. Takes no request body (`force` is a query parameter, below). **Minimum role: Member.**

- Clears `archived_at`; the card re-enters its original column and swimlane.
- It keeps its original position when no live card has taken that slot since; otherwise it goes to the end of the cell.
- Returns `404 Not Found` if the card was deleted concurrently (including a no-op restore of a card that vanished before the response was built); nothing is saved.

> **Ownership gate:** same rule as [PATCH](#patch-apiv1boardsboard_idcardsid): members may only unarchive cards they created. A member who did not create the card must have the `is_moderator` entitlement or be a board admin. Non-moderator members who did not create the card receive `403 Forbidden`.

**Response** — full card object with `archived_at: null`.

Archived cards do not count toward a column's limits, so a restore is checked like a [move](card-moves.md#wip-weight-limit-enforcement) into the card's column: `409` with `wip_limit_exceeded`, `wip_hard_blocked`, or `weight_limit_exceeded`, nothing restored. Since 1.3 the column's [class limit](card-moves.md#class-limits) is checked too.

A board admin (or the card's assignee, [when enabled](card-stages.md#force-overrides-assignee-basis-reasons-and-audit-since-13)) may override a soft limit with the optional `?force=true` query parameter; hard mode has no override. Restoring a card that is not archived is still a no-op `200`. *Changed in 1.2.*

Broadcasts `card.unarchived` to all board WebSocket subscribers. Also broadcasts `card.updated` for every card this one was actively blocking, whose [`blocker_count`](card-relations.md#relations-since-12) changes when it leaves (or rejoins) the board. *(1.3+)* Above 100 such cards on one board, that board gets one `card.bulk_updated` `{ "card_ids": [], "reload": true }` instead; see [WebSockets](websockets.md).

### `GET /api/v1/boards/{board_id}/cards/archived/`
List all archived cards for the board, newest archived first; cards with the same `archived_at` are ordered by `id`, highest first. Available to all board members including viewers.

**Query parameters**

| Parameter | Description |
|---|---|
| `offset` | Pagination offset (default: `0`) |

**Yes, but:**

- **`offset`:**
    - A negative value is treated as `0`; a value above `2^62` returns `400` with `{"detail": "...", "code": "invalid_query_param"}`.
    - `count` is always the total number of archived cards, including when `offset` is past the end and `results` is empty.

**Response** — paginated envelope, page size fixed at 50:

```json
{
  "count": 124,
  "offset": 0,
  "page_size": 50,
  "results": [
    { "id": 101, "uid": "3a9f1c2d7e4b8a05", "archived_at": "2026-03-20T12:00:00Z", "..." : "..." }
  ]
}
```

### `GET /api/v1/boards/{board_id}/cards/{id}/status/`
Check whether a card exists and is archived. The deep-link handler (`?card=`) uses it to explain why a target card is not in the active board view.

**Permissions:** any board member (viewer and above).

**Response**
```json
{ "archived": true }
```

| Field | Type | Description |
|---|---|---|
| `archived` | boolean | `true` when the card exists but is archived; `false` when it is active |

**Errors:** `404 Not Found` if the card does not belong to this board or has been hard-deleted.
