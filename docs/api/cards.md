# Create, move, and track cards

Create a card with `POST /api/v1/boards/{board_id}/cards/`, sending a `title`, a `column`, and a `swimlane` (member role or above):

```bash
curl -X POST -H "Authorization: Token $TOKEN" -H "Content-Type: application/json" \
  -d '{"title": "Fix login bug", "column": 1, "swimlane": 2}' \
  http://localhost:8000/api/v1/boards/3/cards/
```

List a board's cards with `GET` on the same path.

**Yes, but:** the target column must have `allow_card_creation` enabled, and WIP or weight limits can answer `409`. See [create](#post-apiv1boardsboard_idcards) and [WIP and weight limit enforcement](#wip-weight-limit-enforcement).

**Go deeper:** [Cards](#cards), [Archive](#archive), [Move](#move), [History](#history), [Timeline](#timeline), [Comments](#comments), [Attachments](#attachments), [Links](#links-references-since-13), [Relations](#relations-since-12), [Parent and children](#parent-and-children-since-13), [Checklist](#checklist).

**Why it matters:** card writes appear in activity history and reach connected clients over WebSockets, so a script's moves are visible to the team.

**The big picture:** cards and everything attached to one — moves, comments, attachments, links, checklists, relations, and activity history.

## Cross-board card query

### `GET /api/v1/cards/`

> **Added in 1.2**

Paginated, filterable card query across every board the requesting user can access — for
table/list views over large boards and for incremental sync (`?updated_since=`). This is
additive: it does not change `GET /api/v1/boards/{board_id}/cards/` (a bare array of up to 200
cards per request, offset-paged with optional `limit`/`offset`) or `GET
/api/v1/boards/{board_id}/full/` (every active card, unpaginated) below.

**Access scoping:** identical to `GET /api/v1/boards/` — boards you own, are a direct member
of, or have via group-ancestry inheritance, or every board if you have `can_access_all_content`.
A card never appears here unless its board would appear in your board list; this holds even if
you pass `?board=<id>` for a board you cannot access — the result is an empty page, not a 403.

**Response shape:** `{results, next_cursor}` — **not** the `{count, offset, page_size, results}`
envelope `OffsetCountPagination` uses elsewhere. This endpoint uses cursor pagination instead of
offset pagination because it is designed for a card feed under concurrent writes (incremental
sync): offset pagination needs a stable row order and `COUNT(*)`, and a page walk can otherwise
skip or repeat rows as cards are created/updated/archived between page fetches. There is no
`previous` field — walk forward only, re-fetching page one (no `cursor`) to restart.

```json
{
  "results": [
    { "id": 101, "uid": "3a9f1c2d7e4b8a05", "board": 4, "column": 2, "swimlane": 1, "...": "..." }
  ],
  "next_cursor": "cD0yMDI2LTA0LTAxKzAwJTNBMDAlM0EwMA%3D%3D"
}
```

`next_cursor` is `null` on the last page. Pass it back as `?cursor=<value>` to fetch the next
page; treat it as opaque.

A page is not guaranteed to hold exactly the page size before the last page. A card archived, deleted, or moved off your boards, while the page is being read is left out of it, so
a page can rarely hold fewer rows while `next_cursor` is still set. Keep following `next_cursor`
until it is `null`; do not stop on a short page.

**Query parameters**

| Parameter | Description |
|---|---|
| `?board=<id>` | Restrict to one board |
| `?swimlane=<id>` | Filter by swimlane ID |
| `?column=<id>` | Filter by column ID |
| `?assignee=<id>` | Filter by assignee user ID |
| `?label=<id>` | Filter by label ID |
| `?priority=<value>` | Filter by priority (`low`, `medium`, `high`, `urgent`) |
| `?due_before=<YYYY-MM-DD>` | Cards with a due date on or before this date (ISO 8601) |
| `?due_after=<YYYY-MM-DD>` | Cards with a due date on or after this date (ISO 8601) |
| `?updated_since=<ISO 8601 datetime>` | Cards updated at or after this timestamp (the incremental-sync filter) |
| `?include_archived=true` | Include archived cards |
| `?search=<q>` | Filter by title and description (partial, case-insensitive) |
| `?ordering=<field>` | Sort results |
| `?cursor=<opaque>` | Page cursor from a previous response's `next_cursor` |
| `?page_size=<n>` | Rows per page (default 50, max 200) |

**Yes, but:**

- **`?updated_since=<ISO 8601 datetime>`:** a UTC offset of 16 hours or more returns `400`.
- **`?include_archived=true`:** omit or `false` to exclude archived cards. That is the default, matching the endpoints below.
- **`?search=<q>`:**
    - Results are unchanged for ASCII text. Case folding of some non-ASCII letters, such as Turkish dotted/dotless i and Greek final sigma, may differ from earlier releases.
    - A value containing a NUL (0x00) character returns `400` with `{"detail": "search must not contain NUL (0x00) characters.", "code": "invalid_query_param"}` (*Changed in 1.3*).
- **`?ordering=<field>`:**
    - Allowed values are `updated_at`, `-updated_at`, `created_at` and `-created_at`. The default is `-updated_at`, i.e. most recently updated first.
    - Every value is a 2-tuple with an `id` tiebreaker under the hood, so cursor pagination stays stable when many cards share the same timestamp.
    - An unrecognized value falls back to the default rather than erroring.
    - `due_date` is deliberately not an ordering option. It is nullable, and a nullable cursor field can silently skip or duplicate rows across a page boundary.
- **`?cursor=<opaque>`:** a cursor that cannot be decoded, or whose position is not a timestamp Postgres can store (not a valid date and time, or a UTC offset of 16 hours or more), returns `400` with `{"detail": "cursor is not a valid page cursor.", "code": "invalid_query_param"}`.

**Rate limit:** 120 requests/minute per user (scope `card_query`), counted separately from the general 5000/hour per-user budget.

Over the limit the endpoint answers `429 Too Many Requests` with `{"detail": "Request was throttled. Expected available in N seconds."}` and a `Retry-After` header. A client doing incremental sync should pace its page walk and honor `Retry-After`. See [Rate limits](index.md#rate-limits).

A filter value that fails its type check (`?updated_since=x`, `?assignee=x`) returns `400` with `{"updated_since": ["Enter a valid date/time."], "detail": "updated_since: Enter a valid date/time.", "code": "invalid_query_param"}`: the [bad query parameter](index.md#error-responses) shape, plus a field-keyed entry for the parameter.

**Card response fields:** the same fields as the card response field table under
`GET /api/v1/boards/{board_id}/cards/{id}/` below, with these differences:

- `board` (the board's integer ID) is added. Single-board endpoints omit `board` because the URL already scopes to one board; a cross-board list has to say which board each row belongs to.
- `assignee_id` and `label_ids` (the write-only fields used to set an assignee or labels) are not present, because this endpoint is read-only.
- `external_ref` is included (read-only here; `null` when unset).
- `dimension_plans` is included since 1.3, in the same shape (`[]` when nothing is planned).
- `dimension_states` is included since 1.3, in the same shape (`[]` when no dimension has a value).

### `GET /api/v1/cards/mine/`

> **Added in 1.3** (#3138)

The caller's own open cards across every board they can access, for a "My cards" list that does not
require opening each board. A card is listed when it is assigned to the requesting user, is not archived, and is not in a
done column. Requires board access only (any role, including viewer); there is no role floor beyond it.

**Access scoping:** the same as `GET /api/v1/cards/` above. A card assigned to you on a board you can no longer
open (you were removed from it) is never listed.

**Query parameters:** none. Any query parameter is ignored, including `assignee`, `board` and `page_size`. The
list is always the caller's own cards and is capped, so there is no filter or paging surface.

**Ordering:** due date ascending (cards with no due date last), then the card that has been in its current
column longest first, then `id`.

**Response shape:** `{count, results}`. `results` holds at most 50 rows. `count` is the full number of matching cards, so a
client shows "50 of 63" when `count` exceeds `results.length`.

There is no `next_cursor`, `offset` or
`page_size`, and no way to fetch the rows past the 50th from this endpoint; use `GET /api/v1/cards/?assignee=<your id>` for a full walk.

```json
{
  "count": 2,
  "results": [
    {
      "id": 412,
      "uid": "7c1e9a4b2d6f3a80",
      "title": "Review onboarding copy",
      "priority": "high",
      "due_date": "2026-12-18",
      "is_stale": false,
      "is_blocked": true,
      "blocked_until": "2027-01-15",
      "is_waiting": true,
      "board": { "id": 4, "uid": "b81f0c3a95d2e617", "name": "Website relaunch" },
      "column": { "id": 17, "name": "In review" }
    },
    {
      "id": 377,
      "uid": "02d8b5e7f1c94a36",
      "title": "Update the pricing FAQ",
      "priority": "medium",
      "due_date": null,
      "is_stale": true,
      "is_blocked": false,
      "blocked_until": null,
      "is_waiting": false,
      "board": { "id": 9, "uid": "e4a7c2105b8d9f31", "name": "Support" },
      "column": { "id": 52, "name": "Doing" }
    }
  ]
}
```

**Row fields** (all read-only)

| Field | Type | Description |
|---|---|---|
| `id` | integer | Card ID |
| `uid` | string | Card UID |
| `title` | string | Card title |
| `priority` | string | `low`, `medium`, `high` or `urgent` |
| `due_date` | string \| null | Due date as `YYYY-MM-DD`, or `null` when unset |
| `is_stale` | boolean | The card has sat in its column past the board's staleness threshold, as on every other card surface |
| `is_blocked` | boolean | The card is blocked, as on every other card surface |
| `blocked_until` | string \| null | The manual block's [waiting date](#waiting-until-since-13) as `YYYY-MM-DD`, or `null` |
| `is_waiting` | boolean | *Added in 1.3*. `true` while the manual block waits for `blocked_until` |
| `board` | object | `{id, uid, name}` of the card's board |
| `column` | object | `{id, name}` of the card's current column |

**Yes, but:**

- **`blocked_until`:** before that date `is_stale` is `false`.
- **`is_waiting`:**
    - It is `true` only while no active `blocks` relation also blocks the card. `is_blocked` stays `true`.
    - A client shows "Waiting" instead of "Blocked" for such a row.

This is a deliberately small shape, not the full card object. Open the card on its board
(`GET /api/v1/boards/{board_id}/cards/{id}/`) for everything else.

**Errors**

| Status | When |
|---|---|
| `401 Unauthorized` | No valid credentials; carries a `WWW-Authenticate: Token` header |
| `403 Forbidden` | The account has a pending password or username change (see [Error responses](index.md#error-responses)), or a personal access token lacks the read baseline scope |
| `429 Too Many Requests` | Over the `card_query` rate limit |

**Rate limit:** the same `card_query` scope as `GET /api/v1/cards/` (120 requests/minute per user), shared with it. Over the limit the response is
`429` with a `Retry-After` header. See [Rate limits](index.md#rate-limits).

**Schema:** the operation ID in the published OpenAPI schema is `api_v1_cards_mine_list`.

---

## Cards

### `GET /api/v1/boards/{board_id}/cards/`
List the board's active (non-archived) cards, optionally filtered. Returns at most 200 cards per request.

> **Response shape:** a bare JSON array (`[ {...}, {...} ]`), not the standard `{count, offset, page_size, results}` envelope of other list endpoints, and not the `{results, next_cursor}` shape of the cross-board `GET /api/v1/cards/` above. Generic clients that assume an envelope must special-case it. The board UI bulk-loads cards via `GET /api/v1/boards/{board_id}/full/` (no cap); use this endpoint for targeted lookups such as search.

**200-card cap and truncation headers** (since 1.2)

Without `limit`/`offset` the response is the first 200 matching cards, as before. Every `200` response also carries two headers that tell a client whether it got everything:

| Header | Value |
|---|---|
| `X-Total-Count` | Number of active cards matching the filters, ignoring `limit`/`offset` |
| `X-Truncated` | `true` when more matching cards exist after the returned ones, otherwise `false` |

Both headers are CORS-exposed, so cross-origin browser clients can read them. Before 1.2 a board with more than 200 matching cards was truncated with no signal.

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

A filter value that fails its type check returns `400` with the field-keyed body this endpoint has returned since 1.1, plus `detail` and `code` (*added in 1.2, #1832*): `?assignee=x` gives `{"assignee": ["Enter a number."], "detail": "assignee: Enter a number.", "code": "invalid_query_param"}`. Branch on `code`. See [Error responses](index.md#error-responses).

### `POST /api/v1/boards/{board_id}/cards/`
Create a card. Requires member or above. The target column must have `allow_card_creation` enabled.

The target column's WIP and weight limits are enforced exactly as on a [move](#wip-weight-limit-enforcement) into it: `409` with `wip_limit_exceeded`, `wip_hard_blocked`, or `weight_limit_exceeded`, and a board admin (or the card's assignee, [when enabled](#force-overrides-assignee-basis-reasons-and-audit-since-13-1923)) may pass the optional `?force=true` query parameter to override a soft limit (anyone else gets `403`; hard mode has no override). *Changed in 1.2 (#1428): creates were not checked before.*

`notify_assignee` (optional boolean, default `false`, since 1.3): `true` sends the card's assignee the `assigned` notification ("You were assigned to ..."), once the create commits. It is the same one an assignee change sends.

- **Skipped** when the assignee is the caller, is inactive, turned off `notif_card_assigned`, or is not a current member of the board.
- **Who sends it:** the web app sends it only for a swimlane [default team](boards.md)'s pre-assignment. The MCP `create_card` tool and board import never send it.
- **Without it,** a create with an `assignee_id` sends no `assigned` notification.
- **Bad value:** a value that is not a JSON boolean returns `400` keyed `notify_assignee`.
- **Updates:** ignored on update.

When the `assigned` notification is sent, the card's creation does not also send the "moved to `<first column>`" one, so the assignee gets exactly one notification (*changed in 1.3*, only for creates with `notify_assignee: true`).

Every other create keeps its "moved" notification: an assignee who has **Card moved** on is still told the new card "moved to" its first column.

Since 1.3 (#2191), the role is checked before the body is validated: a caller below member (a viewer or collaborator) gets `403` even when the body is invalid, where they previously got `400` with field errors for an invalid body. Members still get `400` for an invalid body, and a caller with no access to the board gets `404`.

*Changed in 1.3* (#2822): a create in a [gated stage](#gated-stages-and-gate-transitions-13-1102) (a column with sub-columns) records `to_gates_passed: 0`, the first sub-column, on the card's creation movement; it was `null`. In a column without sub-columns it stays `null`. Movements recorded before the change are not rewritten.

Since 1.2, a create returns `404 Not Found` (nothing is written) when its target column or swimlane, or the board, was deleted while the request was in flight (#1602).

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

### `GET /api/v1/boards/{board_id}/cards/{id}/`
Get a single card. The response includes two read-only values:

- `uid`: a stable 16-character hex identifier that survives rename, move, and reassignment.
- `version`: an integer that increments when the card changes, as listed below. It never decreases.

`version` increments when:

- the card's fields are updated (including its labels and custom-field values)
- the card is blocked or unblocked (since 1.3)
- the card is moved
- the card is saved in the Django admin, including a save that only archives or restores it (since 1.3)

Archiving and restoring through the API or MCP, and comment, attachment, link, checklist or relation changes, leave it unchanged.

Clients may pass `version` back on the [move endpoint](#move) as an optimistic concurrency token.

**Card response field table**

Every card object has these fields, in this endpoint, `POST /cards/`, `PATCH /cards/{id}/`, `GET /cards/`, and all mutation responses (archive, unarchive, move).

| Field | Type | Read-only | Nullable | Description |
|---|---|---|---|---|
| `id` | integer | yes | no | Database primary key |
| `uid` | string | yes | no | Stable 16-character hex UID; never changes after creation |
| `column` | integer | no | no | Column FK ID; update via the [move endpoint](#move) only |
| `swimlane` | integer | no | no | Swimlane FK ID; update via the [move endpoint](#move) only |
| `title` | string | no | no | Card title |
| `description` | string | no | no | Rich-text description (plain text or Markdown); empty string if unset |
| `next_action` | string | no | no | *Added in 1.3*. The typed Next action |
| `priority` | string | no | no | One of `"low"`, `"medium"`, `"high"`, `"urgent"` |
| `assignee` | object / null | yes | yes | Assignee user — `{ id, username, display_name, avatar_url }` or `null` |
| `assignee_id` | integer / null | write-only | yes | Write-only FK for setting the assignee; omitted from responses |
| `labels` | array | yes | no | Array of label objects — `[{ id, uid, name, color }]` |
| `label_ids` | integer[] | write-only | no | Write-only list of label PKs; omitted from responses |
| `due_date` | string / null | no | yes | ISO 8601 date (e.g. `"2026-04-01"`) or `null` |
| `weight` | integer | no | no | Story-point weight; default `1` |
| `position` | integer | no | no | Sort order within the column/swimlane cell (0-based) |
| `created_by` | object / null | yes | yes | User who created the card — same shape as `assignee`; `null` for cards created before the field was added |
| `created_at` | string | yes | no | ISO 8601 creation timestamp |
| `updated_at` | string | yes | no | ISO 8601 timestamp of last field update |
| `last_moved_at` | string / null | yes | yes | ISO 8601 timestamp of the card's most recent `CardMovement`; `null` for cards that have never been moved |
| `last_move_is_creation` | boolean | yes | yes | `true` when the most recent `CardMovement` is the card's creation rather than a move |
| `column_entered_at` | string / null | yes | yes | ISO 8601 start of the card's open visit to its current column, since 1.3 |
| `attachment_count` | integer | yes | no | Number of attachments on this card |
| `reference_count` | integer | yes | no | Number of [links](#links-references-since-13) on this card, since 1.3 |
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
| `external_ref` | object / null | no | no | Link to the GitLab/GitHub merge request, pull request, or issue that implements this card (since 1.2) |
| `is_blocked` | boolean | yes | no | `true` when the card is blocked manually or by at least one active `blocks` relation (*added in 1.3*) |
| `blocked_at` | string / null | yes | no | *Added in 1.3*. When the card's open [manual block](#block-and-unblock-since-13) started |
| `blocked_reason` | string | yes | no | *Added in 1.3*. The open manual block's reason |
| `blocked_until` | string / null | yes | no | *Added in 1.3*. The open manual block's "Waiting until" date (`YYYY-MM-DD`), or `null` |
| `entry_override_at` | string (ISO 8601) \| null | yes | no | When an override last got the card past its **current** column's entry requirements (*added in 1.3*) |
| `entry_override_reason` | string | yes | no | *Added in 1.3*. The reason recorded with that override |
| `blocker_count` | integer | yes | no | Number of active cards blocking this one (see [Relations](#relations-since-12)) |

**Yes, but:**

- **`next_action`:**
    - At most 200 characters; `""` when none was typed. It is writable with the same permission as `title`.
    - A change records a `next_action_change` history row and broadcasts `card.updated`.
    - When it is empty, clients fall back to the first open checklist item, then the first open child card the viewer can open. The server never computes a fallback.
    - JSON export and import and the MCP card shape carry it.
- **`position`:** update it via the [move endpoint](#move) only. Since 1.2, a `PATCH`/`PUT` that changes `position` returns `400 Bad Request`; echoing the current value back is accepted.
- **`last_move_is_creation`:** the creation movement has an empty `from_column_name` and type `move`. Clients use this field to avoid labeling a new card "moved"; `last_moved_at` is unchanged.
- **`column_entered_at`:**
    - It is the clock the [dwell time overlay](../features/filtering.md#dwell-time) runs from. Definition: [Flow metric definitions](../adr/0014-flow-metric-definitions.md#bottleneck-overlay-459).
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
- **`version`, increments:** when the card's fields are updated (including its labels and custom-field values), the card is blocked or unblocked (since 1.3), or the card is moved.
- **`version`, admin saves:** every Django admin save of the card increments it, including one that only archives or restores it (since 1.3). A move sent with the `version` read before an admin save gets `409 version_conflict`.
- **`version`, unchanged by:** archiving and restoring through the API or MCP, and comment, attachment, link, checklist or relation changes.
- **`version`, use:** it never decreases, so a client can discard a copy of the card whose `version` is lower than the one it holds. Pass it as `version` in the [move endpoint](#move) to enable OCC; PATCH and PUT do not accept or check `version`.
- **`custom_field_values`:** readable and writable in the same shape; see below. It is an empty array when the card has no values.
- **`dimension_plans`:**
    - The shape is `[{ field_id, owner, next_action, target_date, updated_at }]`. `owner` is a user object or `null`, and `target_date` is `YYYY-MM-DD` or `null`.
    - Read-only here; written through the [dimension plan endpoint](#dimension-plans-since-13). Empty array when nothing is planned. Not part of the public share payload.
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
    - Changes only through the [block endpoints](#waiting-until-since-13); PATCH ignores it.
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

*(1.3+, #2654)* Changing the `title` or `assignee_id` of a card that is a live child also sends `card.children_changed` `{parent_id}` to its parent's board (not for other fields), so the parent's Children tab and Children mode refresh. The same holds for a title or assignee change made through MCP or the Django admin. See [WebSockets](websockets.md).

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

> **Public demo (since 1.3, #2896):** on a [public demo](../administration/demo-data.md#hosted-demo-instance) instance (`DEMO_MODE`), a `description` that contains a link or an image is refused with `400` on `description` and `code: "demo_read_only"` (detail: "This is a shared demo — links and images can't be added here."). Descriptions without links or images, and every other field, save as usual.

**`PUT /api/v1/boards/{board_id}/cards/{id}/`** is also accepted, with the same permissions, ownership gate, side effects and errors. The difference is which fields are required:

- `PATCH` needs none.
- `PUT` requires `title`, `column` and `swimlane`, as on create. `column` and `swimlane` must be the card's *current* values (see the note below on moving cards), so a `PUT` is in practice a round trip of a card you just read.

Any other field a `PUT` leaves out keeps its current value; it is not reset. Prefer `PATCH` for edits.

> **Weight limit:** raising `weight` in a column with a `weight_limit`, on a board with `enforce_weight_limits` on, returns `409` with `weight_limit_exceeded` (same body as a [move](#wip-weight-limit-enforcement)) when the column's total would exceed the limit. A board admin (or the card's assignee, [when enabled](#force-overrides-assignee-basis-reasons-and-audit-since-13-1923)) may override with the optional `?force=true` query parameter.
>
> Lowering `weight`, leaving it unchanged, or editing any other field is never blocked, even in a column already over its WIP or weight limit. The WIP limit is not checked, since the column's card count does not change. *Changed in 1.2.*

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
- A value may be at most 500 characters; a longer one (a long URL or a long multi-select included) is rejected, not truncated.
- *(Since 1.3)* A `date` value is stored and read back as `YYYY-MM-DD`, whichever other spelling of the same day the server also accepts (`20260105`, `2026-1-5`, or an ISO week date such as `2026-W02-1` or `2026-W02`, which is that week's Monday).
- A `number` value keeps the spelling you sent (`"1.50"`, `"1e3"`), except that digit-group underscores and non-ASCII digits are rewritten (`"1_000"` is stored as `"1000"`). The value is still a string.
- Values stored by earlier versions are rewritten the same way by the upgrade's migration, so a value you read back may differ in spelling from the one you wrote.
- A `field_definition` id that does not belong to this card's board is rejected with `400`,
  as is the same field appearing twice in one payload.
- Setting a value is a card edit: it uses the same role allow-list and ownership gate as any other field, bumps `version`, and appears in the `card.updated` WebSocket payload.
- A field definition's `is_required` is **deprecated (#1433) and never enforced** in 1.x: a create or update that leaves it empty is accepted. Column [entry requirements](boards.md#put-apiv1boardsidcolumnscol_identry-requirements-since-13-1923) are the way to require a value.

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

Deleting a card also deletes its [relations](#relations-since-12). Broadcasts
`card.deleted`, plus `card.updated` for every card this one was actively
blocking, whose `blocker_count` drops as a result. *(1.3+, #2234)* Above 100 such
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

Broadcasts `card.archived` to all board WebSocket subscribers. Also broadcasts `card.updated` for every card this one was actively blocking, whose [`blocker_count`](#relations-since-12) changes when it leaves (or rejoins) the board. *(1.3+, #2234)* Above 100 such cards on one board, that board gets one `card.bulk_updated` `{ "card_ids": [], "reload": true }` instead; see [WebSockets](websockets.md).

### `POST /api/v1/boards/{board_id}/cards/{id}/unarchive/`
Unarchive a card. Takes no request body (`force` is a query parameter, below). **Minimum role: Member.**

- Clears `archived_at`; the card re-enters its original column and swimlane.
- It keeps its original position when no live card has taken that slot since; otherwise it goes to the end of the cell.
- Returns `404 Not Found` if the card was deleted concurrently (including a no-op restore of a card that vanished before the response was built); nothing is saved.

> **Ownership gate:** same rule as [PATCH](#patch-apiv1boardsboard_idcardsid): members may only unarchive cards they created. A member who did not create the card must have the `is_moderator` entitlement or be a board admin. Non-moderator members who did not create the card receive `403 Forbidden`.

**Response** — full card object with `archived_at: null`.

Archived cards do not count toward a column's limits, so a restore is checked like a [move](#wip-weight-limit-enforcement) into the card's column: `409` with `wip_limit_exceeded`, `wip_hard_blocked`, or `weight_limit_exceeded`, nothing restored.

A board admin (or the card's assignee, [when enabled](#force-overrides-assignee-basis-reasons-and-audit-since-13-1923)) may override a soft limit with the optional `?force=true` query parameter; hard mode has no override. Restoring a card that is not archived is still a no-op `200`. *Changed in 1.2.*

Broadcasts `card.unarchived` to all board WebSocket subscribers. Also broadcasts `card.updated` for every card this one was actively blocking, whose [`blocker_count`](#relations-since-12) changes when it leaves (or rejoins) the board. *(1.3+, #2234)* Above 100 such cards on one board, that board gets one `card.bulk_updated` `{ "card_ids": [], "reload": true }` instead; see [WebSockets](websockets.md).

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

---

## Block and unblock (since 1.3)

> **Added in 1.3** (#1149)

A card can be marked **blocked** with a reason ("Waiting on customer", "Vendor outage") and later unblocked. It is a *state*, not a dependency: use a [`blocks` relation](#relations-since-12) when the blocker is another card.

Each block is recorded with who, when and why, so blocked time can be measured per card, summed per column in [Analytics](boards.md#get-apiv1boardsidanalytics), and grouped by reason. See [Blocked cards](../features/blocked-cards.md).

Both actions follow the edit rule: **minimum role Member**, and a member may block or unblock only cards they created unless they have the `is_moderator` entitlement or are a board admin (`403` otherwise).

- Viewers and collaborators get `403` before the body is read.
- An archived card, or a card on another board, is `404`.
- Each action bumps `version`, writes a `CardActivity` row (`blocked` / `unblocked`), and broadcasts `card.updated` with the full card after the transaction commits. There is no new WebSocket event type.

### `POST /api/v1/boards/{board_id}/cards/{id}/block/`

| Field | Type | Required | Notes |
|---|---|---|---|
| `reason` | string | yes | Trimmed; then 1-500 characters |
| `category` | string \| `null` | no | *Added in 1.3.* `"internal"`, `"external"` or `null` |
| `until` | string \| `null` | no | *Added in 1.3.* A [waiting date](#waiting-until-since-13), `YYYY-MM-DD` |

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

*Added in 1.3 (#3020).* Sets or clears the category of the card's open block, so a block can be recategorized without unblocking. Same roles as block: minimum Member, and a member only on cards they created unless a moderator or board admin.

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

*Added in 1.3 (#1842).* Sets, changes or clears the "Waiting until" date of the card's open block. Same roles as block.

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

## Dimension plans (since 1.3)

Each [dimension](../features/dimension-fields.md#dimension-fields-13) on a card can carry a plan: who owns it, the next action, and an optional target date. The plan is separate from the dimension's value, so a dimension with no value yet can still be planned, and clearing the value keeps the plan.

Same edit rule as block: **minimum role Member**, and a member may plan only cards they created unless they have the `is_moderator` entitlement or are a board admin. It bumps `version` and broadcasts `card.updated` with the full card after the transaction commits; there is no new WebSocket event type.

### `PUT /api/v1/boards/{board_id}/cards/{id}/dimension-plans/{field_id}/`

A full replace: an omitted key is cleared. Sending all three empty (`{}`) removes the plan.

| Field | Type | Required | Notes |
|---|---|---|---|
| `owner_id` | integer / null | no | An assignable board member (viewers excluded). Default `null` |
| `next_action` | string | no | Up to 200 characters, trimmed. Default `""` |
| `target_date` | string / null | no | `YYYY-MM-DD`. Default `null` |

**Yes, but:**

- **`target_date`:** an open dimension past its target date (before today in [`INSTANCE_TIMEZONE`](../administration/configuration.md#instance-time-zone), UTC by default) counts toward the card's "need attention" count.

**Response** — `200 OK`, the full card, with the plan in `dimension_plans`. Each changed part of the plan is recorded in the card's history (since 1.3, #2703): see [dimension plan edits](#card-activity-dimension-plan-edits-since-13).

| Status | When |
|---|---|
| `400` | `owner_id` is not an assignable member; `next_action` over 200 characters or containing a NUL character; `target_date` is not a date |
| `403` | Viewer or collaborator, or a member planning another user's card |
| `404` | The card is not on this board or is archived, or `field_id` is not a dimension field on this board |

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
| `column_uid` | string | That column's [stable UID](../features/stable-uids.md) |
| `duration_seconds` | integer | Measured to `unblocked_at`, or to now while open |
| `imported_from_username` | string \| `null` | As on activities: set only on blocks created by a board import |
| `category` | string \| `null` | *Added in 1.3 (#3020).* `"internal"`, `"external"` or `null` (uncategorized) |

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
```json
{
  "card": { "id": 101, "uid": "3a9f1c2d7e4b8a05", ... },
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
    "card_deleted": false
  }
}
```

| Field | Type | Description |
|---|---|---|
| `moved_by` | object | User who performed the move — `{ id, username, display_name, avatar_url }` |
| `movement_type` | string | Always `"move"` for explicit card moves via this endpoint |
| `imported_from_username` | string / null | *Since 1.2.* Always `null` here |
| `notes` | string | Optional notes recorded at move time (empty string by default) |
| `card_deleted` | boolean | *Added in 1.3*. `true` when the card was hard-deleted |

**Yes, but:**

- **`imported_from_username`:** it is set only on records created by a board import with history (see the history endpoints below).
- **`card_deleted`:**
    - Read-only, never `null`, and `false` on a live card.
    - When `true`, `card_uid`/`card_title` are the snapshot stored on the movement and the card endpoints answer `404`.

The `movement` key is **absent** from the response when only the position changed within the same cell (no column or swimlane change) — a `CardMovement` record is created, and the `movement` key included, only when the card actually changes column or swimlane.

#### Entry requirements (since 1.3, #1923)

A column can require conditions on a card's custom fields before the card
enters it ([configured per column](boards.md#put-apiv1boardsidcolumnscol_identry-requirements-since-13-1923)).
They are checked on a **forward** move into another column (target position
greater than the source), on create and on restore, never on a backward move,
a swimlane-only move, a sub-column move or a weight update. The column's
`entry_enforcement` decides what happens:

- `warn`: the write succeeds, and the `200`/`201` body gains an additive
  `entry_unmet` list (the same item shape as below). The key is absent from the
  `200`/`201` body when everything was met.

    The movement stores the list (`CardMovement.entry_unmet`), and since 1.3 every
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

#### WIP / weight limit enforcement

When `enforce_wip_limits` or `enforce_weight_limits` is enabled on the board and the target column is at or above its limit, the move returns `409 Conflict`.

Since 1.2 the same check, bodies, and override rules also apply to card create, restore from archive, and a `PATCH` that raises `weight` (see those endpoints above). Board import is exempt by design, because it restores a board as exported. The bodies:

```json
{ "code": "wip_limit_exceeded", "column_name": "Doing", "current_count": 5, "wip_limit": 5 }
```

```json
{ "code": "weight_limit_exceeded", "column_name": "Doing", "current_weight": 10, "weight_limit": 10, "card_weight": 2 }
```

When `enforce_wip_hard` is enabled on the board, the limit cannot be overridden by any role — all users receive `409 Conflict` with code `wip_hard_blocked`:

```json
{ "detail": "WIP limit enforced — move blocked.", "code": "wip_hard_blocked", "column_name": "Doing", "current_count": 5, "wip_limit": 5 }
```

When `enforce_wip_hard` is not enabled, board admins (or the card's assignee, [when enabled](#force-overrides-assignee-basis-reasons-and-audit-since-13-1923)) may override the limit by appending `?force=true` to the move URL:

```bash
POST /api/v1/boards/1/cards/42/move/?force=true
```

`?force=true` only matters when the move would otherwise be blocked by a real WIP or weight breach; on a move that hits no limit it is a no-op that succeeds for any role. A non-admin whose move *does* hit a limit and sends `?force=true` receives `403 Forbidden`.

#### Swimlane limits

> **Added in 1.3** (#1150)

A swimlane can have its own `wip_limit` and `weight_limit` (see [Swimlane limits](boards.md#swimlane-limits-since-13)). The same paths enforce them: move, create, restore, and a `PATCH` that raises `weight`.

A move is checked against the target swimlane only when it adds to the swimlane's counted total:

- A move between two counted columns of one swimlane, or into a column that does not count, never trips it.
- A move into a counted column from a column of the same swimlane that does not count (for example Done -> Doing under the default, where done columns do not count) *is* checked.

Each swimlane chooses `limit_enforcement`:

- `"block"`: board admins (or the card's assignee, [when enabled](#force-overrides-assignee-basis-reasons-and-audit-since-13-1923)) can override with `?force=true`.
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

When more than one limit trips, the response names the strictest: a hard limit before a soft one, then the column before the swimlane, then WIP before weight. A board with no swimlane limits gets exactly the column bodies above. One `?force=true` from a board admin (or the card's assignee, [when enabled](#force-overrides-assignee-basis-reasons-and-audit-since-13-1923)) overrides every soft limit the move trips, and none of the hard ones.

The `*_uid` fields in the movement record are permanent: they stay set after the referenced column or swimlane is deleted (the FK `*_id` becomes `null`, the UID is preserved). See [Stable UIDs](../features/stable-uids.md).

---

## History

### Paging a card's history lists

<span class="vb-version" title="Added in 1.3">1.3+</span>

`GET` on a card's `movements/`, `activities/`, `comments/` and `attachments/` returns a bare JSON array of **every** row on the card, as it always has. A long-lived card's activity log grows on every field edit, so since 1.3 each of the four also accepts optional paging parameters and always sends the card list's count headers. The body is the same bare array either way.

| Query param | Notes |
|---|---|
| `limit` | Maximum rows to return, at most 200 (larger values are clamped) |
| `offset` | Rows to skip (default `0`) |

**Yes, but:**

- **`limit`:** omit it for every row. A negative or non-integer value is a `400` with `{"detail": ..., "code": "invalid_query_param"}`.
- **`offset`:** a negative or non-integer value is treated as `0`; a value above 2^62 is a `400` (`invalid_query_param`).

| Response header | Notes |
|---|---|
| `X-Total-Count` | Number of rows on the card, ignoring `limit`/`offset` |
| `X-Truncated` | `true` when more rows exist after the returned ones, otherwise `false` |

Order is fixed with the row `id` as a tiebreaker (movements, activities and attachments newest first, comments oldest first), so offset paging neither skips nor repeats a row on an unchanged card. Access checks are unchanged: a card you cannot see is a `404` whatever the query string.

```
GET /api/v1/boards/4/cards/17/activities/?limit=200            -> X-Total-Count: 450, X-Truncated: true
GET /api/v1/boards/4/cards/17/activities/?limit=200&offset=400 -> X-Total-Count: 450, X-Truncated: false
```

### `GET /api/v1/boards/{board_id}/cards/{id}/movements/`
Movement history for a card, newest first, as a bare array. It returns every movement by default. Since 1.3, it accepts `limit`/`offset` and sends `X-Total-Count`/`X-Truncated`, like the other history lists (see [Paging a card's history lists](#paging-a-cards-history-lists)).

In addition to the FK and name fields, each record includes:

- `card_uid`, `card_title`, `from_column_uid`, `to_column_uid`, `from_swimlane_uid` and `to_swimlane_uid`.
- `imported_from_username`, since 1.2 (see the activities table below).
- `entry_unmet`, since 1.3: the [Warn record](#entry-requirements-since-13-1923) list, or `null` on a movement that recorded none.
- `from_gates_passed`, `from_gates_open` and `to_gates_passed`, since 1.3 (see [New read fields](#new-read-fields)).
- `card_deleted`, since 1.3: a boolean, never null, `true` when the card was hard-deleted.

When `card_deleted` is `true`, `card_uid` and `card_title` are the snapshot stored on the movement (the title as of that move), and the card endpoints answer `404` for that uid, so do not link to it. On a live card it is `false`. The field is additive and covered by the 1.0 compatibility promise.

UID fields are stable across column/swimlane renames and deletions. See [Stable UIDs](../features/stable-uids.md).

### `GET /api/v1/boards/{board_id}/cards/{id}/stage-history/`
*Added in 1.3*. Every stay of the card in a column, oldest first, split where its swimlane changed, plus the times it was manually blocked.

**Minimum role: any board member (viewer and above).** No query parameters; not paginated. Archived cards are included.

Stays come from the same history replay as the board's [flow metrics](../features/flow-metrics.md). The figures can differ: this endpoint also lists a stay the movement log has no row for (before the first recorded move, or a current column nothing records the card entering), and it does not start a [planned child](../features/child-cards.md#planned-children)'s time at its release.

```json
{
  "segments": [
    {
      "column_uid": "9f2c4a7b1d3e8c05",
      "column_name": "In Progress",
      "swimlane_id": 1,
      "swimlane_name": "Acme Corp",
      "entered_at": "2026-04-02T09:00:00Z",
      "left_at": "2026-04-10T14:22:00Z",
      "measured": true,
      "restored": false
    },
    {
      "column_uid": "4b7e1a9c2f6d0853",
      "column_name": "Review",
      "swimlane_id": 1,
      "swimlane_name": "Acme Corp",
      "entered_at": "2026-04-10T14:22:00Z",
      "left_at": null,
      "measured": true,
      "restored": false
    }
  ],
  "blocked_spans": [
    { "started_at": "2026-04-11T08:00:00Z", "ended_at": null }
  ]
}
```

| Field | Type | Notes |
|---|---|---|
| `segments[].column_uid` | string \| `null` | `null` once the column is deleted or when the record names no column |
| `segments[].column_name` | string | The current name, or the last recorded one of a deleted column |
| `segments[].swimlane_id` | integer \| `null` | `null` when the swimlane was deleted or when the history does not say which lane it was |
| `segments[].swimlane_name` | string | The current name, or the recorded one of a deleted swimlane |
| `segments[].entered_at` | string \| `null` | `null` only on a current stay with no recorded entry |
| `segments[].left_at` | string \| `null` | `null` while the card is still there |
| `segments[].measured` | boolean | `false` when the history does not say how long the stay was |
| `segments[].restored` | boolean | `true` where the history records a restore from the archive starting this stay |
| `blocked_spans[].started_at` | string | Manual blocks only, not [blocks relations](#relations-since-12) |
| `blocked_spans[].ended_at` | string \| `null` | `null` while the card is still blocked |

**Yes, but:**

- **`segments[].column_uid`:** for a deleted column, `column_name` keeps its last name. When the record names no column, `column_name` is `""`.
- **`segments[].column_name`:** `""` when unknown.
- **`segments[].swimlane_id`:** for a deleted swimlane, `swimlane_name` keeps its name. When the history does not say which lane it was, `swimlane_name` is `""`.
- **`segments[].swimlane_name`:** `""` when unknown.
- **`segments[].entered_at`:** such a stay means the card was moved or restored without a movement record (a direct database or Django admin edit). `left_at` is then also `null` and `measured` is `false`.
- **`segments[].left_at`:**
    - After an unrecorded move, the earlier stay is also left `null`, with `measured` `false`: the card is in the column of the **last** segment.
    - An archived card's last stay ends when it was archived; time in the archive belongs to no segment.
- **`segments[].measured`:** do not compute a duration from a stay that is `false`.
- **`segments[].restored`:** a lane split keeps it on the first part only.
- **`blocked_spans[].started_at`:** the reasons are in `blocks/`.
- **`blocked_spans[].ended_at`:** on an archived card an open block ends at the archive.

A card with no recorded moves has one segment, from its `created_at`. Two segments in the same column, where one's `left_at` equals the next one's `entered_at` and the swimlane differs, are a lane change, not a return. In the same swimlane with `restored` `false`, they are a return: the card left the column without a movement record and was moved back.

**Errors:** `401` without authentication. `404` for a board you cannot open, a card that is not on it, or a deleted card. `422` when the card has more movements than the server's `ANALYTICS_MAX_MOVEMENTS`:

```json
{ "code": "analytics_too_large", "detail": "This board has more history than this server is set up to analyze in one request. Ask your administrator to raise the server's analytics limit." }
```

Reading a history that large can also hit `ANALYTICS_MAX_SECONDS` (`503` `analytics_timeout`). This endpoint takes no analytics slot, so it never answers `analytics_busy`. See [Analytics refusals](index.md#analytics-refusals-analytics_busy-analytics_timeout-analytics_too_large).

### `GET /api/v1/boards/{board_id}/cards/{id}/activities/`
Activity log: field changes, comments, attachments, checklist events and more. Newest first. Since 1.3, accepts `limit`/`offset` and sends `X-Total-Count`/`X-Truncated`; see [Paging a card's history lists](#paging-a-cards-history-lists).

Since 1.3 it also includes [link and file changes](#link-and-file-history) and manual blocks:

| `event_type` | What it carries |
|---|---|
| `blocked` | The reason in `to_value` |
| `unblocked` | The cleared reason in `from_value` and the resolution in `to_value` |
| `block_category_changed` | The old and new category in `from_value` / `to_value`: `internal`, `external` or `""` for uncategorized (since 1.3) |
| `block_until_changed` | The old and new waiting date in `from_value` / `to_value` (ISO dates, `""` for none) and the reason in `item_text` (since 1.3) |

| Field | Type | Notes |
|---|---|---|
| `id` | integer | |
| `event_type` | string | |
| `from_value` | string | |
| `to_value` | string | |
| `actor` | object \| `null` | User who triggered the event, or `null` if that user has since been deleted |
| `created_at` | string | ISO 8601 timestamp |
| `imported_from_username` | string \| `null` | The username the import file named, on an entry created by a board import with history (*since 1.2*) |
| `item_text` | string \| `null` | *Since 1.3.* A snapshot of the text or name the entry is about |
| `assigned_by` | object \| `null` | The user who assigned the card when the override was made, on an `override_used` entry (*since 1.3*) |
| `column_name` | string \| `null` | The name of the column the override applied to, on an `override_used` entry (*since 1.3*) |

**Yes, but:**

- **`imported_from_username`:**
    - `null` unless the entry was created by a board import with history; then `actor` is the importing user. It is `""` when the file named nobody.
    - History imported by versions before 1.2 carries `null`, since the original name was not kept. See [Imported history](../features/card-history.md#imported-history).
- **`item_text`, checklist:** on `checklist_item_assigned` and `checklist_item_due_changed` entries it is the checklist item's text when the change was made, kept after the item is renamed or deleted.
- **`item_text`, custom field:** on `custom_field_changed` entries it is the custom field's name when the value changed, kept after the field is renamed or deleted.
- **`item_text`, dimension plan:** on `dimension_owner_changed`, `dimension_next_action_changed` and `dimension_target_date_changed` entries it is the dimension field's name.
- **`item_text`, links and files:** on the [link and file entries](#link-and-file-history) it is the link's or file's title.
- **`item_text`, relations:** on `relation_added` and `relation_removed` entries it is the other card's title when the relation changed.
- **`item_text`, otherwise:** `null` on every other event type and on entries recorded before 1.3. Read-only.
- **`assigned_by`:**
    - Set when the entry's `from_value` is `assignee`, in the same shape as `actor`. It is a snapshot, so a later reassignment does not change it.
    - `null` on every other entry, on admin overrides, on imported entries and once that user is deleted. Read-only.
- **`column_name`:**
    - For a move it is the destination; for a create, a restore or a weight edit, the column the card is in. It is snapshotted when the override was made, so a later rename does not change it.
    - `null` on every other entry and on entries recorded before it existed. Read-only.

```json
[
  {
    "id": 501,
    "event_type": "status_changed",
    "from_value": "To Do",
    "to_value": "In Progress",
    "actor": { "id": 3, "username": "jordan", "display_name": "Jordan Lee", "avatar_url": null },
    "created_at": "2026-09-20T14:03:11Z",
    "imported_from_username": null,
    "item_text": null,
    "assigned_by": null,
    "column_name": null
  }
]
```

---

## Timeline

### `GET /api/v1/boards/{board_id}/cards/{id}/timeline/`
Unified, paginated timeline that merges card movements, field-change activities and (since 1.3) gate transitions into a single chronological feed, sorted newest-first. **Minimum role: any board member (viewer and above).**

Use it for one list combining moves, comments, field edits, checklist events, attachments, and system events, instead of fetching `movements/` and `activities/` separately and merging client-side.

**Query parameters**

| Parameter | Type | Default | Description |
|---|---|---|---|
| `limit` | integer | `50` | Page size, capped at `200` |
| `offset` | integer | `0` | Zero-based page offset |
| `event_types` | string | _(all)_ | Comma-separated filter groups |
| `include_counts` | boolean | `false` | *Added in 1.3*. `true` adds a [`counts`](#timeline-counts) object to the response |

**Yes, but:**

- **`limit`:** a negative value is treated as `0` and a non-integer value as the default. `count` is the real total even when the page is empty (`limit=0`).
- **`offset`:** a negative value is treated as `0`; a value above `2^62` returns `400` with `{"detail": "...", "code": "invalid_query_param"}`.
- **`event_types`:** valid values are `move`, `gate` (*added in 1.3*), `comment`, `field`, `checklist`, `attachment` and `system`. Omit it to include all event types.
- **`include_counts`:** any other value, or omitting it, leaves `counts` out and skips its aggregate queries (up to three; a group the page already counted is reused).

`event_types` group mapping:

| Group | Included `event_type` values |
|---|---|
| `move` | All `CardMovement` records |
| `gate` | *Added in 1.3*. `CardGateTransition` records with no `movement`: `gate_passed` and `gate_reopened`. See [Gate entries](#timeline-gate-entries) |
| `comment` | `comment_added`, and since 1.3 `comment_edited` and `comment_deleted` |
| `field` | `priority_change`, `weight_change`, `assignee_change`, `label_change`, `title_change`, `description_change`, `due_date_change`, and since 1.3 `next_action_change` (#2893; `from_value` and `to_value` are the old and new text), `blocked`, `unblocked` (#1149), `block_category_changed` (#3020), `block_until_changed` (#1842), `custom_field_changed` (#1921) and the dimension plan edits `dimension_owner_changed`, `dimension_next_action_changed`, `dimension_target_date_changed` (#2703) |
| `checklist` | `checklist_item_added`, `checklist_item_checked`, `checklist_item_unchecked`, `checklist_item_deleted` |
| `attachment` | `attachment_added`, `attachment_deleted`, and since 1.3 (#2890) `attachment_changed`, `reference_added`, `reference_removed`, `reference_changed` (see [Link and file history](#link-and-file-history)) |
| `system` | `archived`, `reactivated`, and since 1.3 `parent_linked`, `parent_unlinked`, `child_linked`, `child_unlinked` (#1104), `children_removed_board_deleted`, `parent_removed_board_deleted` (#2208), `planned_released`, `needed_changed` (#2371), `relation_added` and `relation_removed` (#3137) |

**Yes, but:**

- **`comment`:** neither `comment_edited` nor `comment_deleted` stores the comment text: `from_value` and `to_value` are `""`.

A `relation_added` or `relation_removed` entry (*since 1.3*) is written on **both** cards of the [relation](#relations-since-12).

- `to_value` (added) or `from_value` (removed) is this card's side of it: `blocks`, `blocked_by` or `relates_to`.
- `item_text` is the other card's title when the entry was written, kept after that card is renamed or deleted.

A `planned_released` entry has `from_value` `parent_reached` (the parent reached or skipped past the column; no actor) or `pulled` (the child left To do early), and `to_value` the child's due date or `""`.

A `needed_changed` entry has `from_value` `created`, `manual` or `column_deleted` and `to_value` `planned` or `now`. `column_deleted` has no actor; it is also written when a site admin moves the Needed column to another board in the Django admin, which the parent can then never reach.

Neither entry names the parent, its board, its column or the person who moved the parent.

An `unblocked` entry's `data` also carries `block_duration_seconds` (*added in 1.3*): how long the block it closed lasted, or `null` when no closed block matches (an imported entry whose block history was not imported).

<a id="timeline-gate-entries"></a>
**Gate entries** (*added in 1.3*). A card moving between the sub-columns of a gated stage (see [Gated stages and gate transitions](#gated-stages-and-gate-transitions-13-1102)) writes a `CardGateTransition` row per gate crossed, and no movement.

Those rows are `kind: "gate"` entries:

- `event_type` is `gate_passed` or `gate_reopened`.
- `data` has the same shape as the move response's `gate_transitions` items (`id`, `card_uid`, `card_title`, `column`, `column_name`, `column_uid`, `sub_column_name`, `sub_column_uid`, `kind`, `from_index`, `to_index`, `reason`, `cause`, `movement`, `actor` as a username, `created_at`, `imported_from_username`).
- `sub_column_name` is the sub-column the card reached.
- `cause` is `move` for a move between sub-columns, `stage_edited` when a stage-settings change moved the card (its sub-column was removed), or `import`.

A gate crossed as part of a column or lane move is **not** a separate entry: that move's entry carries it in `data.from_gates_passed`, `data.from_gates_open` and `data.to_gates_passed` (also added in 1.3; `null` when neither column is a gated stage).

A card's creation entry in a gated stage carries `to_gates_passed: 0` (*changed in 1.3*; creations recorded before the change keep `null`). So one move never shows as several entries.

Gate entries are included when `event_types` is omitted, because omitting it means every event type.

A client that names its groups (any list without `gate`) gets the same entries and `count` as before 1.3. A client that omits `event_types` and does not know `kind: "gate"` should skip those entries; the entry envelope is unchanged.

**Response**

```json
{
  "count": 84,
  "next": "https://your-instance.example.com/api/v1/boards/1/cards/42/timeline/?limit=50&offset=50",
  "previous": null,
  "results": [
    {
      "id": 317,
      "kind": "move",
      "ts": "2026-04-10T14:22:00Z",
      "actor": {
        "id": 7,
        "username": "alice",
        "display_name": "Alice Smith",
        "avatar_url": null
      },
      "event_type": "move",
      "data": {
        "id": 317,
        "from_column": 2,
        "from_column_name": "In Progress",
        "to_column": 3,
        "to_column_name": "Done",
        "from_swimlane": 1,
        "from_swimlane_name": "Acme Corp",
        "to_swimlane": 1,
        "to_swimlane_name": "Acme Corp",
        "moved_at": "2026-04-10T14:22:00Z",
        "movement_type": "move",
        "notes": "",
        "from_gates_passed": null,
        "from_gates_open": null,
        "to_gates_passed": null,
        "entry_unmet": null
      }
    },
    {
      "id": 58,
      "kind": "gate",
      "ts": "2026-04-09T16:40:00Z",
      "actor": {
        "id": 7,
        "username": "alice",
        "display_name": "Alice Smith",
        "avatar_url": null
      },
      "event_type": "gate_passed",
      "imported_from_username": null,
      "data": {
        "id": 58,
        "card_uid": "k3j9x2m1q8w4",
        "card_title": "Checkout redesign",
        "column": 2,
        "column_name": "In Progress",
        "column_uid": "c7n2p5r8t1v4",
        "sub_column_name": "Review",
        "sub_column_uid": "s4d8f2h6j9l3",
        "kind": "pass",
        "from_index": 0,
        "to_index": 1,
        "reason": "",
        "cause": "move",
        "movement": null,
        "actor": "alice",
        "created_at": "2026-04-09T16:40:00Z",
        "imported_from_username": null
      }
    },
    {
      "id": 204,
      "kind": "activity",
      "ts": "2026-04-09T10:05:00Z",
      "actor": {
        "id": 9,
        "username": "bob",
        "display_name": "Bob Jones",
        "avatar_url": null
      },
      "event_type": "priority_change",
      "data": {
        "event_type": "priority_change",
        "from_value": "medium",
        "to_value": "high"
      }
    }
  ]
}
```

<a id="timeline-counts"></a>
**`counts`** (*added in 1.3*, #967; present only with `include_counts=true`)

```json
{
  "count": 12,
  "next": null,
  "previous": null,
  "results": [],
  "counts": { "move": 4, "gate": 0, "comment": 3, "field": 2, "checklist": 2, "attachment": 1, "system": 0 }
}
```

One integer per `event_types` group, always every key (`gate` was added in 1.3; a client should not assume a fixed key set).

The totals ignore `event_types`, so a filtered request still reports every group (the card sheet's History filter shows a count on each type, including the ones switched off). Their sum equals the unfiltered `count`.

Clients must treat `counts` as optional: a request without `include_counts=true`, or a server older than 1.3, omits it.

**`CardTimelineEntry` fields**

| Field | Type | Description |
|---|---|---|
| `id` | integer | Primary key of the underlying `CardMovement`, `CardActivity` or `CardGateTransition` record (unique within a `kind`, not across kinds) |
| `kind` | string | `"move"`, `"activity"` or (since 1.3) `"gate"` |
| `ts` | string | ISO 8601 timestamp |
| `actor` | object / null | User who triggered the event, as `{ id, username, display_name, avatar_url }` |
| `event_type` | string | Concrete event type (see group mapping table above) |
| `imported_from_username` | string / null | *Since 1.2.* The underlying record's `imported_from_username` |
| `data` | object | Raw fields from the underlying record |

**Yes, but:**

- **`kind`:** `"move"` is for movement records, `"activity"` for field-change or system activity records, and `"gate"` for gate transitions with no movement. Skip a `kind` you do not know.
- **`ts`:** it is `moved_at` for movements, `created_at` for activities and gate transitions.
- **`actor`:** `null` for system-generated events.
- **`event_type`:** for `kind: "move"` entries this is the `movement_type` value (e.g. `"move"`, `"archived"`, `"unarchived"`).
- **`imported_from_username`:** `null` unless the record came from a board import with history.
- **`data`:** its shape differs by `kind`; see examples above.
- **`data`, `move` entries:** include column/swimlane FK IDs, names, timestamp, type, notes and, since 1.3, the gate position (`from_gates_passed`, `from_gates_open`, `to_gates_passed`) and the Warn record `entry_unmet` (`null` when nothing was unmet).
- **`data`, `gate` entries:** carry the gate transition's REST shape (see [Gate entries](#timeline-gate-entries)).
- **`data`, `activity` entries:** include `event_type`, `from_value`, and `to_value`.
- **`data`, `item_text`:** since 1.3, `checklist_item_assigned`, `checklist_item_due_changed` and `custom_field_changed` entries also carry `item_text` (the activity's `item_text`). It is the field's name on `custom_field_changed` and the dimension's name on the dimension plan entries; `null` on entries recorded before 1.3.
- **`data`, `override_used`:** since 1.3 these entries carry `item_text` (the reason), `assigned_by` (the activity's `assigned_by` user object, `null` when there is none), and `column_name`.
- **`data`, `column_name`:** the name of the column the override applied to, `null` on entries recorded before it existed.
- **`data`, links and files:** since 1.3 the [link and file entries](#link-and-file-history) also carry `item_text` (the link's or file's title).

**Errors**

| Status | Description |
|---|---|
| `400 Bad Request` | `event_types` names a group not in the allowed set — `{"detail": "Invalid event_types: ... Valid groups: ...", "code": "invalid_query_param"}` (`code` added in 1.2) |
| `400 Bad Request` | `offset` is above `2^62` — `{"detail": "offset must not exceed ...", "code": "invalid_query_param"}` |
| `404 Not Found` | Requesting user has no access to the board |
| `404 Not Found` | Card does not exist or does not belong to this board |

---

## Comments

### `GET /api/v1/boards/{board_id}/cards/{id}/comments/`
List comments, oldest first. Requires any board role (viewer and above). Since 1.3, accepts `limit`/`offset` and sends `X-Total-Count`/`X-Truncated`; see [Paging a card's history lists](#paging-a-cards-history-lists).

| Field | Type | Description |
|---|---|---|
| `id` | integer | |
| `author` | object \| `null` | User who posted the comment, as `{ id, username, display_name, avatar_url }` |
| `body` | string | At most 10,000 characters, rendered as `body_format` says |
| `body_format` | string | *Since 1.3*. `"plain"` or `"markdown"`; see [Rich comments](#rich-comments) |
| `created_at` | string | ISO 8601 timestamp |
| `updated_at` | string | ISO 8601 timestamp |
| `edited_at` | string \| `null` | *Since 1.3*. Read-only. ISO 8601 timestamp of the last [edit](#patch-apiv1boardsboard_idcardsidcommentscomment_id) |
| `imported_from_username` | string \| `null` | *Since 1.2.* Read-only. The author name the import source named |

**Yes, but:**

- **`author`:** `null` if that user has since been deleted. For an imported comment, it is the user who ran the import.
- **`body_format`:**
    - `"plain"` is text with @mentions: every comment written before 1.3 and any comment posted without a format.
    - `"markdown"` is formatting, links, inline images and @mentions. The web app shows these comments, and its comment box posts `"plain"`.
- **`edited_at`:** `null` if the body was never edited.
- **`imported_from_username`:**
    - `null` unless the comment was created by a JSON or Trello board import; then `author` is the importing user.
    - The name is a JSON file's `author` or a Trello member's display name, and `""` when the source named nobody. Comments imported by versions before 1.2 carry `null`. See [Imported history](../features/card-history.md#imported-history).

### `POST /api/v1/boards/{board_id}/cards/{id}/comments/`
Add a comment. **Minimum role: Collaborator.** Returns `404 Not Found` if the card was deleted concurrently, or if it is archived (*since 1.3*, #1957); nothing is saved.

**Request** `{ "body": "Looking into this now." }` — returns the new comment, with `imported_from_username: null`. The field is read-only and ignored if sent.

`body_format` is optional (*since 1.3*): omit it and the comment is `"plain"`, exactly as before. Any other value than `"plain"` or `"markdown"` is a `400` on `body_format`.

#### Rich comments

A `"markdown"` body is checked on write (*since 1.3*, #2896) and refused with a `400` on `body` when it holds:

- an image whose source is not exactly `attachment:<id>` or `attachment:missing` (`![screenshot](attachment:42)`). The id is a file in the card's [Links and files](#attachments); a write whose id is not a file of this same card uploaded with `source` `description` or `comment` is refused with `400` on `body` (*since 1.3*, #3268: a file added under Links and files keeps its metadata, so it is never shown inline), and the web app resolves it only against the same card's files, so a file removed later shows a "Removed image" placeholder;
- a link whose target names a scheme other than `http:`, `https:` or `mailto:` (`attachment:` is not a link target). This covers inline links, including link text that spans lines or holds escaped brackets, and `<scheme:...>` autolinks: `<https://example.com>` is accepted, `<javascript:alert(1)>` is refused;
- a raw HTML tag, comment or declaration outside code. `<script>` or `<div>` in the text is refused; ``List<String>`` in a code span or a fenced code block is code, and a `<` that starts no tag (`a <b`, `x < y`) is text;
- a form the check cannot read with certainty: a reference definition or reference-style link (`[r]: https://...`, at any depth of blockquote or list nesting and after any line ending, a bare carriage return included), nested brackets before a destination, link text over 1,000 characters, or a `](` that belongs to no link or image it can read.

A `"plain"` body is never checked this way: it is shown as text. Mentions are `@username` in either format.

*(Changed in 1.3)* A `.`, `-` or `+` between word characters is part of the username, in comments of either format and in card descriptions: `@ana.lee` mentions `ana.lee`. Punctuation that ends the sentence (`thanks @ana.`) is not part of the name. In a `"markdown"` body, Markdown's backslash escapes are undone first (`@ana\_lee` mentions `ana_lee`).

Webhooks, email notifications and share links carry no comment body, so nothing in them changes. MCP comment tools return `body_format` next to `body`, and inline images there are `attachment:<id>` references, never file URLs.

**Error response (card comment cap reached)** — `400 Bad Request` *(since 1.3)*. A card holds at most `COMMENT_MAX_PER_CARD` comments (default 1000, operator-configurable; see [Comment and checklist limits](../administration/limits.md#comment-and-checklist-limits)). The comment that would go past it is refused and nothing is stored; comments already on the card are kept.

```json
{ "code": "comment_quota_exceeded", "detail": "This card already has the maximum of 1000 comments." }
```

### `PATCH /api/v1/boards/{board_id}/cards/{id}/comments/{comment_id}/`
*Since 1.3*. Edit your own comment. **Minimum role: Collaborator**, and only the comment's author.

The moderator entitlement and the admin role do not extend to editing someone else's comment. Returns `404 Not Found` if the card is archived (*since 1.3*); nothing is saved.

| Field | Type | Required | Description |
|---|---|---|---|
| `body` | string | yes | The new text, at most 10,000 characters, not blank |
| `body_format` | string | no | *Since 1.3*. `"plain"` or `"markdown"` |

**Yes, but:**

- **`body_format`:**
    - Omit it to keep the comment's stored format, so a client that does not know the field never changes how a comment renders.
    - A `"markdown"` result is checked as in [Rich comments](#rich-comments), against the format the comment is stored with when the edit is applied.

```json
{ "body": "Looking into this now. cc @maya" }
```

**Response** `200 OK`, the comment as in the [list](#get-apiv1boardsboard_idcardsidcomments) with `body` replaced and `edited_at` set (for example `"edited_at": "2026-07-02T14:05:11Z"`). A `body` and `body_format` identical to the stored ones are a no-op: the comment is returned as stored, with no history entry, broadcast or notification.

| Status | When |
|---|---|
| `400` | `body` missing, blank or over 10,000 characters; `body_format` not `"plain"` or `"markdown"`; a `"markdown"` body that breaks the [Rich comments](#rich-comments) rules |
| `401` | Not authenticated |
| `403` | A viewer, or not the author: `{"detail": "You can only edit your own comments."}` |
| `404` | No such comment on this card |

An edit writes a `comment_edited` [history](#history) entry (no text stored), broadcasts `card.updated`, and notifies only members @mentioned in the new body who were not mentioned before. Card watchers are not re-notified.

### `DELETE /api/v1/boards/{board_id}/cards/{id}/comments/{comment_id}/`
Delete a comment. Writes a `comment_deleted` [history](#history) entry (since 1.3; no text stored). **Minimum role: Collaborator.**

- Collaborators may delete only their own comments, regardless of `is_moderator`.
- Members with the `is_moderator` entitlement (or admin role) may delete any comment.
- Returns `404 Not Found` if the card was deleted concurrently; the request has no effect.

---

## Attachments

### `GET /api/v1/boards/{board_id}/cards/{id}/attachments/`
List attachments, newest first. Since 1.3, accepts `limit`/`offset` and sends `X-Total-Count`/`X-Truncated`; see [Paging a card's history lists](#paging-a-cards-history-lists).

Response fields per attachment:

- `id`, `filename`, `size` (bytes) and `uploaded_at`.
- `url`: absolute URL (scheme + host + path, built from the request).
- `uploaded_by`: user object, or `null` if the uploader has since been deleted.
- `title`, `description`, `pinned_at` and `source` (since 1.3, stable in 1.x).

The upload `201` and the [`PATCH`](#patch-apiv1boardsboard_idcardsidattachmentsattachment_id) `200` return the same object.

| Field | Type | Notes |
|---|---|---|
| `id` | integer | |
| `filename` | string | Sanitized name of the uploaded file |
| `size` | integer | Bytes |
| `url` | string | Absolute download URL |
| `uploaded_by` | object \| `null` | |
| `uploaded_at` | string | ISO 8601 timestamp |
| `title` | string \| `null` | *Since 1.3.* At most 200 characters. `null` means show `filename` |
| `description` | string | *Since 1.3.* At most 500 characters; `""` when none |
| `pinned_at` | string \| `null` | *Since 1.3.* ISO 8601 time the file was pinned |
| `source` | string | *Since 1.3.* How the file reached the card: `upload`, `paste`, `description` or `comment` |

**Yes, but:**

- **`pinned_at`:** `null` when not pinned. The server does not reorder the list by it.
- **`source`:** `upload` is also the value on every earlier file.

```json
[
  {
    "id": 31,
    "filename": "checkout-mock.png",
    "size": 48213,
    "url": "https://your-instance.example.com/media/attachments/checkout-mock.png",
    "uploaded_by": { "id": 3, "username": "jordan", "display_name": "Jordan Lee", "avatar_url": null },
    "uploaded_at": "2026-12-01T09:15:00Z",
    "title": "Checkout mock",
    "description": "Second review round",
    "pinned_at": null,
    "source": "upload"
  }
]
```

To download a file, fetch its `url` with the same `Authorization` header as API requests; attachments are served via the authenticated `/media/<path>` route. Unauthenticated requests return `401 Unauthorized`; users without board membership get `404 Not Found`.

```bash
curl -O -J http://localhost:8000/media/attachments/abc123.pdf \
  -H "Authorization: Token 9944b09199c62bcf9418ad846dd0e4bbdfc6ee4b"
```

### `POST /api/v1/boards/{board_id}/cards/{id}/attachments/`
Upload an attachment (`multipart/form-data`). **Minimum role: Collaborator.**

- **Max size:** 10 MB by default, operator-configurable via the `MAX_UPLOAD_SIZE_BYTES` env var.
- **Quotas (since 1.3):** a card also has a count and byte quota, and uploads have their own rate limit (see the errors below and [Attachment limits](../administration/limits.md#attachment-limits)).
- Returns `404 Not Found` if the card was deleted concurrently, or if it is archived (*since 1.3*); the request has no effect.

| Form field | Type | Required | Description |
|---|---|---|---|
| `file` | file | yes | The file |
| `title` | string | no | *Since 1.3.* At most 200 characters |
| `description` | string | no | *Since 1.3.* At most 500 characters; default `""` |
| `source` | string | no | *Since 1.3.* `upload` (default), `paste`, `description` or `comment` |

**Yes, but:**

- **`title`:** blank, or equal to the sanitized file name, stores `null`.

An over-long `title` or `description`, or an unknown `source`, is a `400` with field errors (for example `{"source": ["\"email\" is not a valid choice."]}`), and nothing is stored. An upload broadcasts `card.updated` and, since 1.3, writes an `attachment_added` [history entry](#link-and-file-history).

**Allowed file types**

The server validates both the declared `Content-Type` and the file's magic bytes. Uploads with a disallowed type are rejected with `HTTP 400`.

- Since 1.3 the magic bytes must belong to the declared type: a PDF sent as `image/png` is rejected.
- A WebP file must carry `WEBP` after its `RIFF` header.
- Plain-text and CSV uploads are checked for HTML or script markup over the whole file, not only the first 4 KB.

| Category | Accepted types |
|---|---|
| Images | JPEG, PNG, GIF, WebP |
| Documents | PDF |
| Office (OOXML) | DOCX, XLSX, PPTX |
| Archives | ZIP |
| Text | Plain text, CSV |

**Error response (unsupported type)**

```json
{ "detail": "File type 'application/x-executable' is not allowed. Accepted types: images (JPEG, PNG, GIF, WebP), PDF, Office documents (DOCX, XLSX, PPTX), plain text, CSV, ZIP." }
```

**Error response (magic-byte mismatch)**

```json
{ "detail": "File content does not match its declared type (image/png). The file may be corrupt or its type may have been misrepresented." }
```

**Error response (markup in a text file)** — `400 Bad Request`. A `text/plain` or `text/csv` upload containing `<script`, `<svg`, `<!doctype`, `<html` or `<iframe` (any case, anywhere in the file since 1.3).

```json
{ "detail": "File contains HTML/script content and cannot be uploaded as text/plain. Rename it with an appropriate extension or remove the embedded markup." }
```

**Error response (no file provided)** — `400 Bad Request`

```json
{ "detail": "No file provided." }
```

**Error response (file too large)** — `400 Bad Request`

```json
{ "detail": "File too large. Maximum size is 10 MB." }
```

**Error response (card quota reached)** — `400 Bad Request` *(since 1.3)*. A card holds at most `ATTACHMENT_MAX_PER_CARD` files (default 100) and `ATTACHMENT_MAX_BYTES_PER_CARD` bytes (default 1 GiB), both operator-configurable (see [Attachment limits](../administration/limits.md#attachment-limits)). The upload that would break either is refused and nothing is stored.

Attachments already on the card are kept. Deleting one makes room.

```json
{ "code": "attachment_quota_exceeded", "detail": "This card already has the maximum of 100 attachments. Delete one to upload another." }
```

The byte quota uses the same `code` with a different `detail`:

```json
{ "code": "attachment_quota_exceeded", "detail": "This upload would take the card's attachments over its 1 GB limit. Delete an attachment to make room." }
```

**Inline images** *(since 1.3)*. An image (`image/jpeg`, `image/png`, `image/webp` or `image/gif`) uploaded with `source` `description` or `comment` is shown inline in the card, so the server removes its location and camera metadata before storing it.

- Only `source` `description` and `comment` take these rules. Uploads with any other `source` are stored unchanged.
- A non-image file (PDF, Office document, text, CSV or ZIP) with one of those two sources is refused.
- The image data itself is not re-encoded. The stored file, its `size` and its checksum are those of the cleaned image.
- Kept chunks with a specified length are also held to it, so they cannot be padded with extra bytes. The image data is not decoded, so the check cannot see inside it.

**What each format keeps:**

- **JPEG:** besides the image data, only the frame and scan headers, the Huffman, arithmetic, quantization and restart-interval tables, and JFIF, ICC profile and Adobe segments.
    - Exif, XMP, IPTC, comment and any other segments are dropped, as is a table that no scan uses.
    - APP2 segments are kept only for an ICC color profile and APP0 only as JFIF.
    - Anything after the end-of-image marker is dropped.
- **PNG and WebP:** rewritten from an allow-list, so only the chunks needed to render the image are kept.
    - PNG keeps `IHDR`, `PLTE`, `IDAT`, `IEND`, `tRNS`, `gAMA`, `cHRM`, `sRGB`, `iCCP`, `pHYs`, `sBIT`, `bKGD`, `cICP` and the animation chunks `acTL`, `fcTL` and `fdAT`.
    - WebP keeps `VP8`, `VP8L`, `VP8X`, `ALPH`, `ANIM`, `ANMF` and `ICCP`.
    - Every other chunk, including `eXIf`, text chunks, `tIME`, `XMP ` and unknown or private chunks, is dropped.
    - Anything after a PNG's `IEND` is dropped, and a PNG with more than 10,000 chunks is refused.
- **GIF:** keeps only its image data, its standard 4-byte graphic control extensions and the `NETSCAPE2.0` and `ANIMEXTS1.0` looping extensions (each exactly one small sub-block).
    - Every other extension (comment, application such as XMP, plain text, unknown, or a graphic control extension with a larger payload) is dropped, as are any bytes after its trailer.
    - A GIF the server cannot read through to its trailer is refused.

**PNG length and duplicate rules:**

- A wrong length in `IHDR`, `PLTE`, `IEND`, `acTL` or `fcTL` refuses the file.
- A wrong length in `tRNS`, `gAMA`, `cHRM`, `sRGB`, `pHYs`, `sBIT`, `bKGD` or `cICP` drops that chunk.
- A second `IHDR` or `PLTE` refuses the file.
- A second copy of any other chunk except `IDAT`, `fcTL` and `fdAT` is dropped.
- `fcTL` and `fdAT` without a kept `acTL` are dropped.
- An `iCCP` chunk that does not hold exactly one compressed color profile (at most 8 MB unpacked) is dropped.

**WebP length and structure rules:**

- A wrong length in `VP8X` or `ANIM` refuses the file.
- An `ALPH` chunk whose length does not fit its frame size is dropped (a compressed one may be up to 1,024 bytes larger than the uncompressed size).
- An `ICCP` chunk whose length differs from the size stated in the color profile is dropped.
- A second `VP8X`, `ANIM`, `ALPH` or `ICCP` chunk is dropped.
- A still image keeps one `VP8` or `VP8L` bitstream and no `ANIM` or `ANMF` chunk.
- An animation keeps one bitstream in each frame and none outside them.
- `ALPH` is kept only directly before a `VP8` bitstream.

A JPEG with a frame header, scan header or table whose length does not match its contents, or with a second frame header or more than four color components, is refused.

- Of the parts that are kept, a JPEG's JFIF, ICC profile and Adobe segments must match their specified length, or they are dropped.
- At most one JFIF and one Adobe segment are kept, and the ICC segments must together hold exactly one complete profile.
- A JFIF thumbnail is removed.

A grayscale PNG loses any palette (`PLTE`) chunk.

**Error response (inline image refused)** — `400 Bad Request` *(since 1.3)*. Nothing is stored for:

- an inline image over 40 megapixels (width times height), or one the server cannot read to remove its metadata.
- an upload with `source` `description` or `comment` whose file name has an image extension (`.jpg`, `.jpeg`, `.png`, `.webp`, `.gif`, `.avif`) that does not match its declared type (for example `photo.jpg` declared `text/plain`, or any `.avif`). The web app shows a file inline by its extension, so it must be the type the server cleans.
- any file that is not a JPEG, PNG, WebP or GIF image, with one of those two sources.

The general checks under **Allowed file types** run first, so a type that is not allowed at all (such as `image/avif`) or content that does not match its declared type gets that error, with no `code`. A file refused only by these inline rules is accepted with `source` `upload`.

```json
{ "code": "inline_image_rejected", "detail": "This image is 8000 x 5001 pixels (40 megapixels). Images shown inline can be at most 40 megapixels; resize it, or add it under Links and files instead." }
```

The `detail` depends on the reason. For a file that is not an image:

```json
{ "code": "inline_image_rejected", "detail": "Only PNG, JPEG, WebP and GIF images can be added to a description or comment, so this file was not uploaded. Add it under Links and files instead." }
```

**Error response (storage budget reached)** — `400 Bad Request` *(since 1.3)*. An operator may cap the attachment bytes stored on one board (`ATTACHMENT_MAX_BYTES_PER_BOARD`) and on the whole site (`ATTACHMENT_MAX_BYTES_PER_INSTANCE`); both are off by default (see [Storage budgets](../administration/limits.md#storage-budgets)).

The upload that would go over either is refused and nothing is stored. The per-card quota is checked first, then the board budget, then the site budget. The `detail` names the limit, never the current usage.

```json
{ "code": "board_storage_quota_exceeded", "detail": "This upload would take the files stored on this board over its 5 GB limit. Delete files from this board's cards to make room." }
```

```json
{ "code": "instance_storage_quota_exceeded", "detail": "This upload would take the files stored on this site over its 500 GB limit. Ask a site administrator to free space or raise the limit." }
```

Branch on `code`, not on `detail`: the message names the configured limit and its wording may change.

**Error response (upload rate limit)** — `429 Too Many Requests` *(since 1.3)*. Uploads have their own per-user limit, the `attachment_upload` throttle scope (default 120 per hour, `ATTACHMENT_THROTTLE_UPLOAD_RATE`), on top of the general per-user API limit.

Listing attachments does not count against it. The `Retry-After` header gives the wait in seconds.

```json
{ "detail": "Request was throttled. Expected available in 1800 seconds." }
```

**Error response (viewer role)** — `403 Forbidden`. Viewers cannot upload attachments; collaborators and above can.

```json
{ "detail": "Viewers cannot perform this action." }
```

**Error response (uploads disabled)** — `403 Forbidden`. Returned when the site administrator has disabled uploads instance-wide; applies to all roles including admins.

```json
{ "code": "feature_disabled", "detail": "File uploads are disabled by the site administrator." }
```

### `DELETE /api/v1/boards/{board_id}/cards/{id}/attachments/{attachment_id}/`
Delete an attachment. **Minimum role: Collaborator.** Returns `204 No Content`.

- Collaborators may delete only their own attachments, regardless of `is_moderator`.
- Members with the `is_moderator` entitlement (or admin role) may delete any attachment.
- Since 1.3 it writes an `attachment_deleted` [history entry](#link-and-file-history), and it broadcasts `card.updated`.
- Returns `404 Not Found` if the card was deleted concurrently; the request has no effect.

### `PATCH /api/v1/boards/{board_id}/cards/{id}/attachments/{attachment_id}/`

<span class="vb-version" title="Added in 1.3">1.3+</span>

Edit a file's title, description or pin. Stable in 1.x.

There is no `PUT`. **Minimum role: Collaborator.**

- Returns `404 Not Found` if the card is archived (*since 1.3*); nothing is saved.
- Anyone with that role may pin or unpin any file.
- Changing `title` or `description` of a file someone else uploaded (or whose uploader was deleted) needs the `is_moderator` entitlement or the admin role.

| Field | Type | Required | Description |
|---|---|---|---|
| `title` | string | no | At most 200 characters |
| `description` | string | no | At most 500 characters; `""` clears it |
| `pinned` | boolean | no | `true` sets `pinned_at` to now, `false` clears it |

**Yes, but:**

- **`title`:** a blank string, or a value equal to `filename`, clears the title (`null`). `null` is refused with `400`.
- **`pinned`:** pinning an already pinned file keeps its `pinned_at`.

```json
{ "title": "Checkout mock", "pinned": true }
```

Returns `200` with the [attachment object](#get-apiv1boardsboard_idcardsidattachments). Each part that changes writes one `attachment_changed` [history entry](#link-and-file-history), and the request broadcasts `card.updated`.

A request that changes nothing writes and broadcasts nothing. The instance-wide uploads switch and the upload rate limit do not apply.

| Status | When |
|---|---|
| `400` | A field is invalid, or `url` is sent (`{"url": ["A file has no link to edit. Upload a new file to replace it."]}`) |
| `403` | Viewer; or editing someone else's file without moderator rights (`{"detail": "You can only edit your own links and files."}`); or [public demo](#links-and-files-on-the-public-demo) |
| `404` | No access to the board, or the card or file is not there |

---

## Links (references) (since 1.3)

<span class="vb-version" title="Added in 1.3">1.3+</span>

General links on a card: a URL with a title and an optional description. The API calls them `references`; they are not [relations](#relations-since-12), [parent/child links](#parent-and-children-since-13) or the [external ref](#external-ref-since-12).

Stable in 1.x. The server stores the URL and never fetches it.

**Link object**

| Field | Type | Writable | Description |
|---|---|---|---|
| `id` | integer | no | |
| `url` | string | yes | Absolute `http` or `https` URL with a host, at most 2048 characters |
| `title` | string | yes | 1-200 characters |
| `description` | string | yes | At most 500 characters; `""` when none |
| `pinned_at` | string \| `null` | no | ISO 8601 time the link was pinned |
| `position` | integer | no | Assigned on create, one past the highest on the card |
| `created_by` | object \| `null` | no | `{ id, username, display_name, avatar_url }`; `null` once that user is deleted |
| `created_at` | string | no | ISO 8601 timestamp |
| `updated_at` | string | no | ISO 8601 timestamp |

**Yes, but:**

- **`url`:** no credentials, backslashes, whitespace inside it, or control or formatting characters.
- **`pinned_at`:** set through the write-only `pinned` boolean. The server does not reorder the list by it.

```json
{
  "id": 12,
  "url": "https://docs.google.com/spreadsheets/d/1AbC/edit",
  "title": "Launch tracking sheet",
  "description": "Updated every Friday",
  "pinned_at": null,
  "position": 0,
  "created_by": { "id": 3, "username": "jordan", "display_name": "Jordan Lee", "avatar_url": null },
  "created_at": "2026-12-01T09:15:00Z",
  "updated_at": "2026-12-01T09:15:00Z"
}
```

### `GET /api/v1/boards/{board_id}/cards/{id}/references/`

List a card's links, oldest first. Requires any board role (viewer and above).

The response is a bare array of link objects, unpaginated: it takes no `limit` or `offset` and sends no count headers. `404` if you have no access to the board or the card is not on it.

### `POST /api/v1/boards/{board_id}/cards/{id}/references/`

Add a link. **Minimum role: Collaborator.**

| Field | Type | Required | Description |
|---|---|---|---|
| `url` | string | yes | See the link object |
| `title` | string | yes | 1-200 characters. The server supplies no default |
| `description` | string | no | At most 500 characters; default `""` |
| `pinned` | boolean | no | Default `false` |

```json
{ "url": "https://docs.google.com/spreadsheets/d/1AbC/edit", "title": "Launch tracking sheet" }
```

Returns `201` with the link object, writes a `reference_added` [history entry](#link-and-file-history) and broadcasts `card.updated`.

| Status | When |
|---|---|
| `400` | Missing or invalid field, as field errors: `{"url": ["Only http and https URLs are allowed."]}` |
| `400` | The card holds `REFERENCE_MAX_PER_CARD` links (default 100, `0` = no limit; see [Limits](../administration/limits.md)): `{"code": "reference_quota_exceeded", "detail": "This card already has the maximum of 100 links. Remove one to add another."}` |
| `403` | Viewer, or [public demo](#links-and-files-on-the-public-demo) |
| `404` | No access to the board, the card is not on it, or the card is archived (*since 1.3*, #1957); nothing is saved |

### `PATCH /api/v1/boards/{board_id}/cards/{id}/references/{ref_id}/`

Edit a link. There is no `PUT`.

**Minimum role: Collaborator.** Anyone with that role may pin or unpin any link.

Changing `url`, `title` or `description` of a link someone else added (or whose creator was deleted) needs the `is_moderator` entitlement or the admin role.

All fields are optional: `url`, `title` (not blank), `description` (`""` clears it) and `pinned`, with the same limits as on create.

```json
{ "title": "Launch tracker", "pinned": true }
```

Returns `200` with the link object. Each part that changes writes one `reference_changed` [history entry](#link-and-file-history), and the request broadcasts `card.updated`. A request that changes nothing writes and broadcasts nothing.

| Status | When |
|---|---|
| `400` | Invalid field |
| `403` | Viewer; or editing someone else's link without moderator rights (`{"detail": "You can only edit your own links and files."}`); or public demo |
| `404` | No access to the board, the card or link is not there, or the card is archived (*since 1.3*, #1957); nothing is saved |

### `DELETE /api/v1/boards/{board_id}/cards/{id}/references/{ref_id}/`

Remove a link; there is no restore. **Minimum role: Collaborator.** Removing a link someone else added needs the `is_moderator` entitlement or the admin role.

Returns `204 No Content` with no body, writes a `reference_removed` [history entry](#link-and-file-history) and broadcasts `card.updated`.

| Status | When |
|---|---|
| `403` | Viewer; or someone else's link without moderator rights (`{"detail": "You can only remove your own links."}`); or public demo |
| `404` | No access to the board, or the card or link is not there |

### Link and file history

These writes add [activity](#get-apiv1boardsboard_idcardsidactivities) and [timeline](#timeline) entries in the `attachment` filter group. `item_text` is the title at the time (the file name for an untitled file).

| `event_type` | `from_value` | `to_value` |
|---|---|---|
| `reference_added` | `""` | title |
| `reference_removed` | title | `""` |
| `reference_changed` | `<part>: <old>` | `<part>: <new>` |
| `attachment_added` | `""` | title or file name |
| `attachment_deleted` | title or file name | `""` |
| `attachment_changed` | `<part>: <old>` | `<part>: <new>` |

`<part>` is `title`, `description`, `url` (links only) or `pinned` (values `yes` / `no`).

After a link's URL changes, the previous URL stays in the `reference_changed` entry's `from_value`, readable by anyone who can read the card's history. Editing or removing the link does not erase it. `attachment_added` and `attachment_deleted` are written by this API since 1.3.

### Links and files on the public demo

On a [public demo](../administration/demo-data.md#hosted-demo-instance) instance, every link and file write (add, upload, edit, delete) answers `403` with `code: "demo_read_only"`. The `GET` lists work.

### Real-time for links and files

Every link and file write that changes something broadcasts [`card.updated`](websockets.md) with the full card, including the new `reference_count` and `attachment_count`. There is no new WebSocket event type, and the event does not carry the links or files themselves: refetch the list.

---

## Relations (since 1.2)

Typed links between two cards **on the same board**. The board stores one
canonical direction per relation and derives the inverse at read time, so
"A blocks B" and "B is blocked by A" are the same row read from two ends —
they cannot drift apart.

Relation types:

| `relation_type` | Meaning | Symmetric |
|---|---|---|
| `blocks` | The card this row was created from blocks the other card | no |
| `relates_to` | The two cards are associated, with no ordering implied | yes |

`relates_to` is stored in a canonical order (lower card id first), so adding
the same pair from either end is the same relation and the second attempt is
rejected as a duplicate.

Cross-board relations are not supported. A `to_card` on another board is
rejected with `400` and the response discloses nothing about that card.

### `GET /api/v1/boards/{board_id}/cards/{id}/relations/`

List this card's relations, each resolved to **this card's** point of view.
Any board role may read.

Ordered: `blocked_by` first, then `blocks`, then `relates_to`; oldest first
within each group.

**Response**

```json
[
  {
    "id": 42,
    "relation_type": "blocks",
    "direction": "blocked_by",
    "card": {
      "id": 88,
      "uid": "9f2c1a7b3d4e5f60",
      "title": "Provision the staging cluster",
      "column": 2,
      "archived": false
    },
    "created_at": "2026-09-15T11:02:31Z"
  }
]
```

| Field | Type | Description |
|---|---|---|
| `id` | integer | Relation PK — pass to the delete endpoint |
| `relation_type` | string (enum) | `blocks` or `relates_to` — the **stored** type, identical from both ends of the relation (*Changed in 1.3, #1976*: published as the `RelationTypeEnum` enum in OpenAPI; values unchanged) |
| `direction` | string (enum) | `blocks`, `blocked_by`, or `relates_to` — the type as read from the card in the URL (*Changed in 1.3, #1976*: published as the `DirectionEnum` enum in OpenAPI; values unchanged) |
| `card` | object | The card at the other end — `{ id, uid, title, column, archived }` |
| `created_at` | string | ISO 8601 timestamp of when the relation was created |

!!! warning "Read `direction`, not `relation_type`"
    `relation_type` is the stored type and does not change with the viewer. From
    the blocked card's side a row reads `relation_type: "blocks"` with
    `direction: "blocked_by"`; a client that reads `relation_type` alone gets
    the wrong sentence. Always render from `direction`.

    Since 1.3 both
    fields are published as enums in the OpenAPI schema (`RelationTypeEnum`,
    `DirectionEnum`); the wire values have not changed.

`card.archived` is `true` when the linked card has been archived. Such a
relation is still listed so it can be found and removed, but an archived
blocker does **not** count toward `blocker_count`.

### `POST /api/v1/boards/{board_id}/cards/{id}/relations/`

Link this card to another card on the same board. **Minimum role: Member.**

Returns `404 Not Found` if the card in the URL was deleted concurrently, or is archived (*since 1.3*); nothing is saved. A relation can be removed from an archived card.

One tier stricter than the checklist and comment endpoints, which admit
collaborators: a relation changes how a *different* card reads for everyone on
the board, and collaborators have read-only access to card state.

**Request** `{ "to_card": 88, "direction": "blocked_by" }`

| Field | Type | Description |
|---|---|---|
| `to_card` | integer | PK of the card at the other end, on this board and not archived |
| `direction` | string | `blocks`, `blocked_by`, or `relates_to` — stated from the point of view of the card in the URL. |

The request names a **direction**, not a storage layout. `blocked_by` records
"the other card blocks this one", so both readings are creatable from the same
card without the client needing to know which end is stored as `from_card`.
`relates_to` is normalized by card id, so sending it from either end produces
the same row.

Returns `201` with the same object shape as the list endpoint, resolved to the
card in the URL.

**Rejected with `400`.** The body is `{"code": "<code>", "detail": "<message>"}`
— both plain strings, the same shape as `feature_disabled` and
`export_restricted` — so a client branches on `body.code === "<code>"` rather
than string-matching the message. (1.2.0-beta.1 returned both values as
single-item lists; that was normalized before 1.2.0, #1660.)

| `code` | Condition |
|---|---|
| `self_relation` | `to_card` is the card in the URL (also enforced by a database check constraint) |
| `cross_board` | `to_card` is on another board, or does not exist — deliberately the same answer either way, so the endpoint cannot be used to probe for cards on boards the caller cannot see |
| `archived_card` | `to_card` is archived |
| `relation_exists` | The same relation already exists, including the same fact stated from the other end |
| `relation_cycle` | `to_card` already blocks this card — two cards cannot block each other |

**Yes, but:**

- **`archived_card`:** existing relations to a card archived later are kept and flagged, but a new one is refused.

An unknown `direction` is rejected as an ordinary field error on `direction`.

**Yes, but:** Cycles longer than two hops (A → B → C → A) are **not** detected and are
permitted.

### `DELETE /api/v1/boards/{board_id}/cards/{id}/relations/{relation_id}/`

Remove a relation. **Minimum role: Member.** Returns `204`.

The relation must involve the card in the URL at one end or the other; a
relation between two unrelated cards returns `404`. Either end may delete —
both cards display the relation, so the permission to unlink is the same from
both sides. There is no per-creator restriction: a member can already edit both
endpoint cards, so `created_by` is recorded for attribution, not authorization.

### Real-time

Adding or removing a relation also writes a `relation_added` or `relation_removed` [history](#history) entry on each of the two cards (since 1.3, #3137), and publishes **two** `card.updated` events on the
board channel — one per card at each end — because both cards' relation lists,
and the blocked card's `blocker_count`, change together. Each event carries a
complete card payload. See [WebSockets](websockets.md).

---

## Parent and children (since 1.3)

A card on a board whose cards can have children (`cards_can_have_children`,
see [Boards](boards.md)) can be the **parent** of cards on another board, its
**children** (#1104). Relations stay same-board; this link is the cross-board
one. The rules:

- **Two tiers.** The parent is on a board with `cards_can_have_children: true`,
  the child on a board with `false`. A child is never a parent.
- **One parent per child, one child board per parent.** All of a parent's
  children are on one board, and a parent has at most 100 children.
- **Roles.** Linking needs `member` or higher on **both** boards. Either end
  may unlink with `member` or higher on its own board; the child's side does
  not need to be able to open the parent.
- **No oracle.** A `parent_id` that does not exist and one on a board you
  cannot open both answer the same `404`.
- **Moves.** A card moved to another board in the Django admin loses its links.
  Deleting either card deletes the link.
- Links are not exported or imported with a single board; a [group export](groups.md#group-export)
  is the exception and carries the links between the boards it holds. The
  [public share link](boards.md) shows none of this.
- **Rate limit.** The four link writes below (link, Add child, child-side
  unlink, parent-side unlink) share a per-user limit, the `card_link_write` throttle
  scope (default 300 per hour, `CARD_LINK_THROTTLE_WRITE_RATE`), on top of the
  general per-user API limit. Over it, a write gets `429 Too Many Requests`
  with a `Retry-After` header and changes nothing. Reading children does not
  count against it.

### `POST /api/v1/boards/{board_id}/cards/{id}/parent/`

Link this card (the child) to a parent. Body: `{"parent_id": <int>}`.
`201` returns `{"parent_id", "child_id"}`.

Returns `404 Not Found` if this card is archived (*since 1.3*); nothing is saved.

Refusals are `400` with a `code`:

| `code` | Meaning |
|---|---|
| `link_not_allowed` | That parent may not get children, or this card cannot take that parent |
| `self_link` | `parent_id` is this card |
| `link_exists` | Already linked to that parent |
| `already_has_parent` | This card has another parent; unlink it first |
| `children_on_other_board` | That parent's children are on another board |
| `children_limit` | That parent has 100 children |
| `parent_archived` | That parent is archived: restore it first (since 1.3) |
| `child_is_parent` / `parent_is_child` | Would make a third tier: this card has children of its own (for example a leftover parent, #2446), or the parent is itself a child |

**Yes, but:**

- **`link_not_allowed`, the parent:** returned when its board is not a parent board and the card is not a leftover parent (a card that still has children on a board whose setting was turned off, since 1.3).
- **`link_not_allowed`, this card:** also returned when this card's board is a parent board, or the parent is on this card's own board.
- **`link_not_allowed`, Undo:** a card that was linked to that parent and then unlinked may be linked back (Undo).
- **`parent_archived`, order:** it is checked after `link_exists`, so re-saving a link the card already has still answers `link_exists`. Archiving or restoring a parent never removes its existing links.
- **`parent_archived`:** one exception: a card that was linked to that parent and then unlinked may be linked back while it is archived, so an unlink can be undone. A card never linked to it is refused.
- **`parent_archived`, Add child:** `POST .../children/` refuses an archived parent with the same code, always: its new card was never linked.

### `DELETE /api/v1/boards/{board_id}/cards/{id}/parent/`

Remove this card's parent link. `204`, or `404` when it has none. Allowed on an archived card.

The server
remembers the pair, so the card can be linked back to the same parent even
while that parent is archived (see `parent_archived` above).

The record has no
API, export or event of its own; linking the pair again clears it, and
deleting either card removes it.

The Board tab's Children mode reads every parent's rollup and children on a board at once through [`GET /boards/{id}/children-view/`](boards.md#children-mode-since-13) (#2370).

### `GET /api/v1/boards/{board_id}/cards/{id}/children/`

This parent's children, computed for you. Any role on the parent's board.
Query: `offset` (pages of 50).

```json
{"count": 2, "visible": true, "offset": 0, "limit": 50,
 "results": [{"id": 51, "title": "Pen-test scoping call", "board_id": 7,
              "column_id": 30, "column_name": "Doing", "swimlane_id": 12,
              "swimlane_name": "General", "archived": false,
              "position": 3, "assignee": null, "blocked": true,
              "blocked_at": "2026-11-14T09:00:00+00:00"}],
 "board": {"id": 7, "name": "Delivery", "role": "member",
           "columns": [{"id": 30, "name": "Doing", "color": "#3B82F6",
                        "wip_limit": 5, "is_done": false, "card_count": 4,
                        "effective_staleness_threshold_days": 14,
                        "entry_requirements": [{"uid": "er_8f2c", "field_uid": "fd_41ab",
                                                "field_set_uid": null, "operator": "filled",
                                                "operand": null, "position": 0}]}],
           "entry_requirement_fields": [{"uid": "fd_41ab", "name": "Design link"}]}}
```

When you cannot open the child board, `visible` is `false`, `results` is empty
and only `count` is given: no title, board, column or id, and no `board` key.

*Since 1.3:* each row also carries:

- `position`.
- `assignee` (or `null`).
- `blocked`: a manual block or an active same-board blocking relation, the card face's predicate.
- `blocked_at`: the manual block's start, else `null`.
- `blocked_until`: its waiting date, else `null`.

On a visible read with children, `board` describes the child board for the
Children tab. Its `role` is **your** role there (it alone decides whether you
may move a child), and each column's `card_count` counts the whole column,
not just this parent's children. A parent with no children has no `board`.

*Also since 1.3:* each row carries the child board's card face: `priority`, `due_date` (or `null`) and `labels` (`[{id, name, color}]`).

`board` carries that board's WIP mode, `enforce_wip_limits` and `enforce_wip_hard`, so a client can disable exactly the moves the move endpoint would refuse you. Since 1.3 it also carries `allow_assignee_override`, with each row's `assigned_by`, the user id that assigned it or `null`. None of this is sent when `visible` is `false`.

*Since 1.3 (#2553):* each row also carries `planned` (boolean): `true` while
the child is planned for a later parent column and not yet released, so its
`due_date` is inactive and it is neither Overdue nor Due soon. It is the
child's own state, the same value as the card read's `planned`; the Needed
column is not sent here. Like the other row fields, it is not sent when
`visible` is `false`.

*Since 1.3 (#3218):* `board` and its columns carry what the Children Move
dialog's per-column rules line ("Needs Design link · WIP limit 5 · Stale after
14 days") needs. All three additions are optional and read-only, and, like the
rest of `board`, are sent only on the visible branch (you hold a role on the
child board).

| Field | Type | Description |
|---|---|---|
| `board.columns[].entry_requirements` | array | The column's entry requirements |
| `board.columns[].effective_staleness_threshold_days` | integer / null | Days a card may sit in this column before it is stale |
| `board.entry_requirement_fields` | array | `[{uid, name}]` |

**Yes, but:**

- **`board.columns[].entry_requirements`:** the same shape as the column's `entry_requirements` on the board read: `uid`, `field_uid`, `field_set_uid`, `operator`, `operand`, `position`. Empty when the column has none.
- **`board.columns[].effective_staleness_threshold_days`:** the column's own days, else the board's. It means the same as on the board read; `null` means never stale, or a done column.
- **`board.entry_requirement_fields`:** only the custom fields those requirements name, so a client can print "Needs Design link" without a second read.

### `POST /api/v1/boards/{board_id}/cards/{id}/children/`

**Add child**: create a new card on another board and link it under
this card, in one request and one transaction. Body:
`{"board_id": <int>, "title": "<text>", "apply_default_team": <bool, optional>, "expected_assignee_id": <int or null, optional>, "needed_at_column": <int or null, optional>, "due_date": "<YYYY-MM-DD> or null, optional"}`. The card goes in that board's first
column (which must allow card creation) and first lane, and that cell's WIP
and weight limits apply as for any create.

`201` returns the new card, as
`POST .../cards/` does.

- **Roles:** `member` or higher on both boards. A viewer or collaborator on
  this card's board gets `403` before the body is read.
- **Target:** a `board_id` that does not exist, one you cannot open, one where
  you are below `member`, one whose cards can have children, one with no
  swimlane or no column, one whose first column does not allow card creation, and this card's own board all answer the
  same `404`.
- **Rules:** the same `400` codes as linking (`link_not_allowed`,
  `parent_is_child`, `parent_archived`, `children_on_other_board`, `children_limit`), decided
  under the same locks.

    An archived parent always refuses Add child: the exception for a previously
    unlinked card never applies to a new one. A parent's children always stay on
    one board, so once it has a child, Add child only accepts that board.

    A blank or missing `title` is `400` (keyed `title`). Nothing is created when
    it is refused.
- **Default team** (since 1.3): the child is assigned the first member,
  in team order, of the [default team](boards.md) of the lane this card is in.
    - That member must be active, still a listed non-viewer member of this card's board, and
      assignable on the target board. The target board's own lanes are not consulted.
    - Nobody qualifying leaves the child unassigned.
    - `"apply_default_team": false` skips this; a non-boolean value is `400`
      (keyed `apply_default_team`). The default is `true`.
    - The pre-assigned member gets the usual `assigned` notification once, under
      the same rules as `notify_assignee` on `POST .../cards/`.
- **Expected assignee** (since 1.3): `expected_assignee_id` is the
  person the client showed as pre-assigned (the target board's
  `default_assignee_id` from `child-board-options`), or `null` when it showed
  nobody.

    When it is sent, the default team's pick is applied only if it is still that
    person; otherwise the child is created unassigned, never assigned to someone
    else. Omitted, the current pick is applied. Anything other than an integer or
    `null` is `400` (keyed `expected_assignee_id`).
- **Limits:** a hard WIP or weight limit on the target cell answers `409`
  (`wip_hard_blocked`, `wip_limit_exceeded`, `weight_limit_exceeded`, and the
  `swimlane_*` forms), with the same body as `POST .../cards/`.
- **Events:** `card.created` on the child's board, plus the same ids-only
  `card.children_changed` and `card.parent_changed` pings as a link.

### `GET /api/v1/boards/{board_id}/cards/{id}/extensions/`

Since 1.3, **experimental**: the shape may change before it is declared stable
(planned once the first real extension ships). Read-only.

These are the card-detail extension sections for this card: records an in-process extension
registered in `CARD_DETAIL_EXTENSIONS` attaches to the card, rendered in the
card's Card tab. See [Card-detail extensions](../development/card-detail-extensions.md).

**Minimum role:** any role on this card's board. Each extension declares its own
`min_role` (missing or invalid means `admin`); one above your role is never
called.

`404` without access to the board, or when the card is not on it (one
body for both).

Always `200` otherwise, with `{"sections": []}` when nothing is
registered or visible to you. `GET` only.

```json
{"sections": [
  {"id": "contracts", "title": "Contract", "group": "about",
   "fields": [
     {"key": "value", "label": "Value", "type": "number", "value": 12000, "display": "$12,000"},
     {"key": "stage", "label": "Stage", "type": "choice", "value": "Signed", "choices": ["Draft", "Signed"]},
     {"key": "renews", "label": "Renews", "type": "date", "value": "2027-03-01"},
     {"key": "owner", "label": "Owner", "type": "text", "value": null}
   ]}
]}
```

| Key | Rule |
|---|---|
| `sections` | At most 10; one per extension, in registration order. |
| `id` | The extension's id (`^[a-z][a-z0-9_-]{0,63}$`), stamped by the server. |
| `title` | 1 to 120 characters. |
| `group` | Since 1.3, always sent: the Card-tab section the record renders in, `about`, `progress` or `connected` |
| `fields` | 1 to 30, unique `key` (`^[a-z][a-z0-9_]{0,63}$`). |
| `label` | 1 to 80 characters. |
| `type` | `text` (string, at most 500 characters), `number` (finite), `date` (`YYYY-MM-DD`) or `choice` (one of `choices`, at most 50 of at most 80 characters). |
| `value` | Typed as above, or `null` (not set). |
| `display` | Optional preformatted read string, at most 200 characters, shown instead of `value`. |

**Yes, but:**

- **`group`:** it is the extension's optional `group` attribute, `about` when it declares none. An extension with any other value is left out. A client that meets an unknown value drops that section.

**Watch out:** Values, labels and titles are plain text: clients must not render them as HTML.
The server drops a section that breaks any rule whole (it is never truncated),
and an extension that raises is left out while the others still render. Never
on the card payload, `/full/`, the card list, MCP, export or the public share.

### `GET /api/v1/boards/{board_id}/cards/{id}/child-board-options/`

Where Add child may put a new child of this card, computed for you (#2208).
Any role on this card's board.

```json
{"fixed_board": null,
 "default": {"id": 7, "name": "Delivery"},
 "can_set_default": true,
 "boards": [{"id": 7, "name": "Delivery", "can_set_default": true}],
 "boards_total": 1,
 "disabled_reason": null,
 "unavailable": [{"id": 12, "name": "Backlog", "reason": "no_swimlane"}],
 "unavailable_total": 1}
```

- `fixed_board`: the board this card's children are already on, as
  `{"hidden": false, "id", "name", "can_add"}`, or `{"hidden": true}` when you
  cannot open it (Add child is then unavailable to you). `can_add` is false when
  you are below `member` there, it has no swimlane or no column, or its first
  column no longer allows card creation: Add child would be refused, so the dialog disables it. `null` when it has no children.
- `default`: the board's [`default_child_board`](boards.md), only when you are
  `member` or higher there and it still qualifies; otherwise `null`, and the
  client asks which board to use.
- `boards`: every board where you are `member` or higher whose cards cannot
  have children, that has a swimlane, and whose first column allows card
  creation, by name.

    `can_set_default` is true when you administer both boards. At most **100**
    boards are listed (`CHILD_BOARD_OPTIONS_LIMIT`, since 1.3);
    `boards_total` is how many qualify in all, so a client can say "showing 100
    of N".

    `default` is resolved over every qualifying board and is always one of the
    listed `boards`: when it sorts past the first 100 it takes the last slot, so
    a client can preselect it.
- `can_set_default` (top level): you administer this card's board.
- `unavailable` (since 1.3): the boards where you are `member` or higher
  whose cards cannot have children but that cannot take a child yet, so the
  dialog can show them disabled instead of dropping them.
    - Each is `{"id", "name", "reason"}`, by name, at most **100**.
    - `reason` is the first failing check: `no_column` (the board has no
      columns), `no_swimlane` (it has no swimlanes) or `first_column_closed`
      (its first column does not allow card creation).
    - A board whose cards can have children and this card's own board are never
      listed; boards where you are below `member` are not named. Empty when
      unauthenticated.
    - Every reason is about creating a card: the link write
      (`POST .../cards/{id}/parent/`, Link existing) checks none of them, so a
      client may offer a `first_column_closed` board for linking.
- `unavailable_total` (since 1.3): how many boards fail the rule in all.
  `unavailable` holds at most 100 of them; when `unavailable_total` is greater
  than its length the list was cut, so a client can say "Showing 100 of N".
  `0` when unauthenticated.
- `disabled_reason` (since 1.3, #2447): `"parent_archived"` when this card is
  archived, since Add child refuses an archived parent with that code; else `null`.
- `default_team` (#2211, since 1.3): the default team of this card's lane, as
  `{"swimlane": {"id", "name"}, "member_ids": [...]}` (active members still
  listed as non-viewers on this card's board, team order), or `null` when the
  lane has no such member. Each `boards` entry, and a
  visible `fixed_board`, then also carries `default_assignee_id`: who Add child
  would assign there (`null` when nobody on the team can be assigned there).

Empty lists and `null`s when this card's board cannot have children.

- **Needed** (#2371, since 1.3): `needed_at_column` omitted or `null` is
  "Needed: Now", as before. A column id plans the child for when this card
  reaches that column: it must be a column on this card's board after the
  one this card is in, else `400` keyed `needed_at_column` (also for a
  non-integer). See [Planned children](#planned-children-since-13).
- **Due date** (#2549, since 1.3): `due_date` omitted or `null` stores no
  date, as before. Otherwise a `YYYY-MM-DD` date (the same rule as a card
  edit's `due_date`), else `400` keyed `due_date` and nothing is created. On a
  planned child the date is stored but inactive until the child is released.

### `POST /api/v1/boards/{board_id}/cards/{id}/needed/`

*Since 1.3.* Change a child card's **Needed**.

Body:
`{"needed_at_column": <int or null>}` (required). `null` is Now; a column id
plans the child again.

`200` returns
`{"needed_at_column", "planned", "planned_released_at"}`.

- **Roles:** `member` or higher on this card's board (`403` below that). `404` if this card is archived (*since 1.3*, #1957); nothing is saved.
- **A column** also needs `member` or higher on the parent's board (a viewer there may only set Now), must come after the
  parent's current column, and the card must be in its board's first column.
  Every refusal is `400` keyed `needed_at_column` and names no column.
- A card with no parent, or a missing key, is `400`. The card's due date is
  kept. A change records a `needed_changed` history row; a no-op records none.
- **Events:** a change sends `card.parent_changed` `{card_ids}` on this card's board and, since #2370,
  `card.children_changed` `{parent_id}` on the parent's board. A no-op sends neither.

#### Planned children (since 1.3)

On the reads that carry `parent` (`/full/`, the card list, retrieve and
`archived/`), every card also carries:

| Field | Type | Meaning |
|---|---|---|
| `planned` | bool | Needed is a later parent column and the child is not yet released |
| `needed_now` | bool | Released, and still in its board's first column with no move since |
| `needed_at_column` | int or null | The parent board's column; `null` for Now and whenever you cannot open the parent's board. |
| `needed_at_column_name` | string or null | That column's name, under the same rule. |
| `planned_released_at` | datetime or null | When the child stopped being planned |
| `needed_now_reason` | `"parent"`, `"cancelled"` or null | Why a `needed_now` child was released |

**Yes, but:**

- **`planned`:**
    - Its `due_date` is inactive: not Overdue, Due soon or Stale.
    - `is_stale` applies this rule on every read (board, card, card query, share link) whether or not these fields are present.
- **`needed_now`:** released means the parent reached or skipped past the column, its column was deleted, or Needed was set to Now by hand. `needed_now_reason` says which.
- **`planned_released_at`:** that is when the parent reached its column, it was pulled, its column was deleted, or Needed was set to Now by hand. Stale restarts from it. An already released child keeps its first value.
- **`needed_now_reason`:** `null` whenever `needed_now` is false.
- **`needed_now_reason`, `parent`:** the parent reached or skipped past the Needed column.
- **`needed_now_reason`, `cancelled`:** the plan was called off (its column was deleted, or Needed was set to Now by hand, which also turns an earlier `parent` into `cancelled`; deleting the Needed column of an already released link does the same, and writes no history row).
- **`needed_now_reason`, visibility:** it carries the cause only, never the parent, its column or who moved it, so every reader gets it, including one who cannot open the parent's board.

Like `parent`, they are absent from write responses, `card.*` event payloads,
webhooks, MCP, a single board's export and share links (a
[group export](groups.md#group-export) carries the plan itself). A release by the parent sends no new
event type: the parent's move already sends `card.parent_changed` to the
child board, and clients re-read. History rows: `planned_released`
(`from_value` `parent_reached` or `pulled`, `to_value` the due date now
counting, blank for none; no actor when the parent's move caused it) and
`needed_changed` (`from_value` `created`, `manual` or `column_deleted`;
`to_value` `planned` or `now`).

### `DELETE /api/v1/boards/{board_id}/cards/{id}/children/{child_id}/`

Unlink one child from this parent. `member` or higher on the parent's board,
and a role on the child's board. A child id that is not linked to this parent,
or one on a board you cannot open, answers the same `404`.

### `parent` on a card

Since 1.3; follows the 1.0+ compatibility rules from 1.3 GA (it may change before GA).
A read-only key on the card object, resolved for the caller:

- `null`: the card has no parent.
- `{"hidden": true}` and no other key: the parent is on a board you cannot open.
- Otherwise `{"hidden": false, "id", "title", "board_id", "board_name", "column_id",
  "column_name", "swimlane_id", "swimlane_name", "archived"}`. An archived parent
  is shown with `archived: true`.

    Since 1.3 the visible shape also carries `board_parent_name_singular`: what
    the parent's board calls its cards (for example `"Initiative"`), raw. An empty
    string means the board set no name and the client says "Parent". It is never
    on the hidden shape.

    Since 1.3 the visible shape also carries `siblings_total` and
    `siblings_done`, for "2 of 5 siblings done":

    - They count how many live (unarchived) children the parent has **on this
      card's board**, this card included while it is live (an archived child read
      through `GET .../cards/archived/` is not counted), and how many of them are
      done.
    - Done means what it means in the parent's `children_rollup`: in a done column
      and not blocked (a manual block, or an open `blocks` relation from a live
      card on the same board), so a blocked child in a done column is not counted
      as done.
    - They are computed for the caller, only over this card's own board, and are
      `null` when you hold no role there.
    - Both are at most 100, the children cap.
    - A hidden parent carries no sibling data: which cards share a parent you
      cannot open is that parent's information.
    - Reading them costs one grouped query per request, however many cards or
      parents.

    The live refresh follows the same rule: the `card.parent_changed` frame with
    `siblings: true` that says these counts changed is sent only to subscribers
    who can open the parent's board, and it is not in the change feed or webhooks
    (see [WebSockets](websockets.md)). A socket that missed one re-reads `parent`
    on its reconnect resync.

`parent` is **present** on `GET .../full/`, the per-board card list
`GET /api/v1/boards/{board_id}/cards/`, `GET .../cards/{id}/` and
`GET .../cards/archived/`.

It is **absent** (the key is left out, not `null`)
from the cross-board `GET /api/v1/cards/` query, write responses, and every event payload, change-feed row and webhook,
because those are not computed for one reader.

Keep the last value read: the
board store replaces a card wholesale on `card.updated`, so a client must carry
`parent` over from its previous copy, or every edit of a child blanks its parent
line. Refetch on `card.parent_changed`.

#### `children_rollup` (since 1.3)

On a board with `cards_can_have_children`, each card carries `children_rollup`,
the progress of its children **computed for the caller**:

```json
{"visible": true, "total": 5, "done": 2, "doing": 1, "todo": 1, "blocked": 1,
 "last_moved_at": "2026-11-19T14:02:00Z",
 "planned": 0, "planned_due_dates": [], "needed_not_started": [], "waiting": 0}
```

The states partition `total`:

- `blocked`: a child that is blocked (a manual block or an open `blocks` relation, the same rule as `is_blocked`), whatever its column.
- Otherwise `done` when its column has `is_done`, `todo` when it is in the child board's first column, else `doing`.
- A planned child is its own bucket, below.

Archived children are not counted. `last_moved_at` is the latest movement of any counted child,
or `null`. A card with no children reads `total: 0`.

*Since 1.3.* `waiting` is how many of `blocked` are blocked only by a
manual block whose [waiting date](#waiting-until-since-13) has not come. Their
moves do not feed `last_moved_at`.

*Since 1.3.* A [planned child](#planned-children-since-13) that is not
blocked or done counts in `planned`, not `todo`, and its moves never feed
`last_moved_at`, so a parent whose remaining work is all planned does not read
as "not started" or idle.

- `planned_due_dates` lists the planned children's stored dates (`YYYY-MM-DD`, sorted; compare with today yourself, as the board does for "1 planned date has passed").
- `needed_not_started` is `[{"column_name", "count"}]`, in column order: children the parent released by reaching their Needed column that have not moved since. The column is on the parent's own board.

Older clients that ignore the three keys read `todo` without planned children.

When the caller cannot open the child board, the rollup is
`{"visible": false, "total": N}` and nothing else (none of the planned keys): no state, time, title,
board or id (an accepted count-only disclosure, #1104).

`children_rollup` is **present** on `GET .../full/`, the per-board card list and
`GET .../cards/{id}/`, on cards of a parent-tier board only. It is **absent**
from every other board's cards, `archived/`, the cross-board `GET /api/v1/cards/`,
write responses, every event payload, change-feed row and webhook, and share
links. Refetch the card on `card.children_changed` or `card.children_bulk_changed` (#2500), and carry the last value
over when a frame replaces the card, as for `parent`.

### `GET /api/v1/boards/{board_id}/cards/{id}/parent-candidates/?board=&search=`

Since 1.3 (same stability note). Up to 20 cards on the parent board `board` that
this card could be linked to, for the parent picker.

- `member` or higher on both boards (403 on this board below it); `404` when the card is not on `{board_id}` or you cannot open that board.
- `board` is required and must be an integer (`400` when absent or not an integer). A `board` that does not exist, that you have no role or only a viewer or collaborator role on, that is not a parent board, or that is this card's own board answers one identical `404`.
- `search` (at most 200 characters, else `400`) matches the title. Fewer than 2 characters returns `{"results": []}`, unless it is all digits, which also matches the card id exactly and lists that card first.
- Archived cards are not listed. A card on a parent board gets `{"results": []}`.

Each row: `{id, title, column_id, column_name, swimlane_id, swimlane_name,
assignee, disabled_reason, children_board_name}`. `disabled_reason` is
`children_on_other_board`, `children_limit` or `null`, the same codes as the link
write's `400`. `children_board_name` is that other board's name only when you can
open it.

Rate-limited by the `card_query` scope (`120/min`), shared with the
cross-board card query `GET /api/v1/cards/`: debounce the picker's search.

Three `400`s, each the [bad query parameter](index.md#error-responses) body
with `detail` and `code: "invalid_query_param"`:

- `board` missing, not an integer, negative, or longer than 18 digits: also keyed `board`, as in
  `{"board": ["A valid integer is required."], "detail": "board: A valid integer is required.", "code": "invalid_query_param"}`.
- `search` over 200 characters: also keyed `search`.
- `search` containing a NUL (0x00) character:
  `{"detail": "search must not contain NUL (0x00) characters.", "code": "invalid_query_param"}`.

Branch on `code`.

### `GET /api/v1/boards/{board_id}/cards/{id}/child-candidates/?board=&search=`

*Since 1.3.* **Link existing**: up to 20 cards on child board `board`
that could be linked under this parent card.

It is the parent-side mirror of
`parent-candidates`, with the same parameters, the same `search` rules
(two characters, or an all-digit card id, which sorts first), the same coded
`400` bodies, and the same `card_query` rate limit. Minimum role: member on
this card's board (`403` below it) and member on `board`.

`board` must be a board you can open as a member or above, whose cards cannot
have children, other than this card's board, and, once this card has
children, the board they are on. Every other value is one `404`, identical to
an unknown board.

```json
{"results": [{"id": 51, "title": "Pen-test scoping call", "column_id": 30,
              "column_name": "To do", "swimlane_id": 12, "swimlane_name": "General",
              "assignee": null, "disabled_reason": "already_has_parent",
              "parent_title": null}]}
```

`disabled_reason` is one of these, in this precedence, else `null`:

- `link_exists`: already this card's child.
- `child_is_parent`: the candidate has children of its own, so it would become a third tier (since 1.3, when the candidate board's setting was turned off while its cards had children).
- `already_has_parent`: another card's child.
- `parent_archived`: this card is archived (since 1.3); not for a card that was linked to this card and then unlinked, which may be linked back.
- `children_limit`: this card has 100 children.

The values are an open set: a client shows an unknown value as unavailable.
The picker also answers for a leftover parent, the same as for a card on a parent board. `parent_title` names the other parent only
when you can open its board.

Link a row with `POST
/api/v1/boards/{child_board_id}/cards/{child_id}/parent/ {"parent_id": id}` on
the child's board, so the child board's role authorizes it.

### History and real-time

Both cards record `parent_linked` / `child_linked` (and `parent_unlinked` /
`child_unlinked`) in their [history](#history), with `from_value` and
`to_value` blank: a history row never names the other card, not even by id.

When the other end's whole board is deleted, the surviving card records
`children_removed_board_deleted` instead (on a parent; `to_value` is how many
children it lost, as a number) or `parent_removed_board_deleted` (on a child,
values blank). Neither stores the deleted board's name, so every reader sees
"N children removed: their board was deleted".

Each link change publishes `card.children_changed {parent_id}` on the
parent's board and `card.parent_changed {card_ids}` on the child's board, both
ids only.

- `card.parent_changed` is also sent when a parent is renamed, moved to another column or lane, archived or restored, or when its board, column or lane is renamed (one frame per child board; a Django-admin rename sends it too).
- `card.children_changed` is also sent when a child changes a rollup state.
- `card.children_bulk_changed {parent_ids}` is sent when a child-board column's `is_done` is toggled or the first column changes (REST column update and reorder, and the Django admin alike), one frame per parent board, and only when a live linked child is affected.
- Since 1.3 `card.children_changed` is also sent when a live child's title or assignee changes.
- Since 1.3 `card.children_bulk_changed {parent_ids: []}` is sent when a child board's name, WIP enforcement or columns change (it names no parent; re-read Children mode). That includes a column's stale rule, its entry requirements, or the name of a field they name or the delete of a field set they name.

See [WebSockets](websockets.md).

---

## Checklist

!!! info "New in 1.3 (#445)"
    Checklist items carry an optional `assignee` and `due_date`.

    - Responses add `assignee` (a nested user object, or `null`) and `due_date`
      (`YYYY-MM-DD`, or `null`).
    - Write the assignee with `assignee_id` (a user id, or `null` to unassign) on
      `POST` and `PATCH`. It must be an assignable member of the board (admin,
      member or collaborator; never a viewer), otherwise the request answers `400`.
    - Assigning and dating are edits, so the creator-only rule below applies: a
      collaborator or member may change them only on items they created.
    - An assignee who later leaves the board stays assigned, as on cards.

    Each change records a History event, both in the timeline's `checklist` group:
    `checklist_item_assigned` (from/to are usernames, blank for none) and
    `checklist_item_due_changed` (from/to are ISO dates). Since 1.3 both also
    carry `item_text`, the item's text at the time of the change.

    Cards add two read-only fields for the card-face suffix:
    `checklist_open_due_dates` (sorted due dates of unchecked items) and
    `checklist_open_assignee_ids` (one entry per unchecked assigned item). The
    public share link omits both. A checklist due date never affects the card's
    own due date, urgency or staleness.

### `GET /api/v1/boards/{board_id}/cards/{id}/checklist/`
List checklist items.

### `POST /api/v1/boards/{board_id}/cards/{id}/checklist/`
Add a checklist item. **Minimum role: Collaborator.** Returns `404 Not Found` if the card was deleted concurrently, or if it is archived (*since 1.3*, #1957); nothing is saved.

**Request** `{ "text": "Write tests" }`

**Error response (card checklist cap reached)** — `400 Bad Request` *(since 1.3)*. A card holds at most `CHECKLIST_MAX_ITEMS_PER_CARD` checklist items (default 500, operator-configurable; see [Comment and checklist limits](../administration/limits.md#comment-and-checklist-limits)). The item that would go past it is refused and nothing is stored; deleting an item makes room.

```json
{ "code": "checklist_quota_exceeded", "detail": "This card already has the maximum of 500 checklist items. Delete one to add another." }
```

### `PATCH /api/v1/boards/{board_id}/cards/{id}/checklist/{item_id}/`
Update an item (e.g. check/uncheck). **Minimum role: Collaborator.**

Returns `404 Not Found` if the card is archived (*since 1.3*); nothing is saved. Deleting an item stays allowed.

> **Concurrent card delete:** if the card is deleted while the request is in flight, the response is `404 Not Found` and the change is not saved.

> **Ownership gate:** Collaborators and members may only edit items they created. Admins and moderators may edit any item.
>
> Items with no recorded creator (created before the `created_by` field existed in migration 0044, or whose creator's account was deleted) can be edited only by admins and moderators, the same as attachments.
>
> Comments differ: only a comment's author can edit it (see [`PATCH` on a comment](#patch-apiv1boardsboard_idcardsidcommentscomment_id)), so a comment whose author account was deleted can be edited by nobody, and admins and moderators cannot edit someone else's comment (they can still delete it).
>
> Non-moderator callers who did not create the item receive `403 Forbidden` with `{"detail": "You can only edit checklist items you created."}`.

> **`position` cannot be changed via PATCH.** Echoing the item's *current* `position` is accepted, so a PUT-style client that round-trips the full representation still works. Submitting a *different* value is rejected with `400` and body `{"position": ["Changing a checklist item's position via PATCH is not allowed — ..."]}`. To reorder checklist items, use `POST /api/v1/boards/{board_id}/cards/{id}/checklist/reorder/` (since 1.2, #1292).

**Request** `{ "is_checked": true }`

### `DELETE /api/v1/boards/{board_id}/cards/{id}/checklist/{item_id}/`
Delete a checklist item. **Minimum role: Collaborator.** Same ownership gate as `PATCH` above.

Returns `404 Not Found` if the card was deleted concurrently; the request has no effect.

### `POST /api/v1/boards/{board_id}/cards/{id}/checklist/reorder/`
Reorder checklist items on a card. **Minimum role: Collaborator.**

Not ownership-gated: unlike `PATCH`/`DELETE` on one item, reordering changes the whole list's display order, not one item's content, so any collaborator+ may reorder whoever created each item. *(Since 1.2.)* Returns `404 Not Found` if the card was deleted concurrently, or is archived (*since 1.3*); the request has no effect.

**Request** `{ "order": [17, 21, 19] }`. `order` must be **exactly** this card's current checklist item IDs: every item once, no duplicates, no ID from another card.

A partial list, a duplicate, a foreign ID, or (on a card that has items) an empty list is rejected with `400` and body `{"order": ["..."]}`, never partially applied. Returns the reordered list (same shape as `GET`).

Since 1.3 (#2863), every entry must be a JSON integer: `"12"`, `1.5` and `true` are a `400` (they were read as ids before), and so is `1e999` (it returned `500`).

**Checklist item response shape**

All checklist endpoints (`GET`, `POST`, `PATCH`, `POST .../reorder/`) return checklist item objects with the following fields:

| Field | Type | Description |
|---|---|---|
| `id` | integer | Checklist item database PK |
| `text` | string | Item text |
| `is_checked` | boolean | Whether the item is checked |
| `position` | integer | Sort order within the checklist (0-based) |
| `assignee` | object / null | Since 1.3 (#445). The assigned user, `{ id, username, display_name, avatar_url }`, or `null`. |
| `assignee_id` | integer / null | Write-only user id to assign, or `null` to unassign (since 1.3) |
| `due_date` | string / null | Since 1.3 (#445). `YYYY-MM-DD`, or `null`. |
| `created_by` | object / null | User who added the item, as `{ id, username, display_name, avatar_url }` |

**Yes, but:**

- **`position` of a new item:** the highest position on the card plus one, so numbers can skip after a delete. Items that share a position are listed by `id`.
- **`position` updates:** update it via `reorder/` only. Since 1.2, a `PATCH` that changes `position` returns `400 Bad Request`; echoing the current value back is accepted.
- **`assignee_id`:** the user must be an assignable board member (never a viewer), otherwise `400`.
- **`created_by`:** `null` for items created before this field was added (migration 0044) and for items whose creator's account was deleted. Only admins and moderators can edit or delete `null`-creator items.

**Example response**

```json
{
  "id": 17,
  "text": "Write tests",
  "is_checked": false,
  "position": 0,
  "assignee": { "id": 8, "username": "bob", "display_name": "Bob Jones", "avatar_url": null },
  "due_date": "2026-04-02",
  "created_by": { "id": 7, "username": "alice", "display_name": "Alice Smith", "avatar_url": null }
}
```


## Gated stages and gate transitions (1.3, #1102)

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

A non-integer omits `max_gates_passed`. Every gate change bumps the card's `version`. When a move crosses a gate the response (and the `card_moved` WebSocket event, and the MCP `move_card` result) carries `gate_transitions`, a list of:

| Field | Type | Notes |
|---|---|---|
| `kind` | `"pass"` \| `"reopen"` | |
| `from_index`, `to_index` | integer | One row per gate, so passing two gates is two rows |
| `cause` | `"move"` \| `"stage_edited"` \| `"import"` | |
| `movement` | integer \| null | Set when the gate was passed as part of a column move |
| `column`, `column_name`, `column_uid`, `sub_column_name`, `sub_column_uid` | | Snapshots; readable after the column or sub-column is deleted |
| `card_uid`, `card_title`, `reason`, `actor`, `created_at`, `imported_from_username` | | |

On an in-stage move the body has no `movement` key. Leaving a stage with gates open is allowed (phase 1 warns and records only).

### New read fields

- Card: `gates_passed` (integer, read-only).
- Column: `sub_columns` (`[{id, uid, position, name}]`, `[]` on a plain column) and `tracks` (`[{id, field_id, field_uid, name, position}]`). Both are read-only on the column endpoints and are included on the public share view.
- Swimlane: `not_applicable_field_ids` (integer list; not on the public share view).
- Movement: `from_gates_passed`, `from_gates_open`, `to_gates_passed` (integer or null; null where that end's column is not a gated stage). "Left with gates open" is `from_gates_open > 0`. A card's creation movement in a gated stage has `to_gates_passed: 0` (*changed in 1.3*, #2822); one recorded before the change keeps `null`, as history is not rewritten.
- Movement (#2655): `entry_unmet`, the [Warn record](#entry-requirements-since-13-1923), a list of unmet items (`requirement_uid`, `operator`, `operand`, `field_uid`, `field_name`, `field_set_uid`, `field_set_name`) or `null`. Read-only; never a card's value.

### `PUT /api/v1/boards/{board_id}/columns/{column_id}/configuration/`

*Added in 1.3 (#3116).* Board admins only (`403` for members, collaborators and viewers, checked before the body is read; `404` for callers without board access and for a column on another board). Column settings' one Save: the column's fields, its stage and any new or renamed track fields are saved in one transaction, all or nothing.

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

- `column` (required, may be `{}`): the column PATCH's writable fields, partial. `position` is not one; use the reorder endpoint.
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

Errors (`400`) are keyed by section, every message a list: `{"column": {"name": ["This field may not be blank."]}, "stage": {"sub_columns": ["A stage has no sub-columns or at least two."]}}`.

- The sections are `column`, `stage`, `tracks_fields` and `base`; an unknown top-level key is reported under its own name.
- Column field errors, `sub_columns` errors and undeclared `ref`s are reported together.
- Errors found only while saving (in `tracks_fields`, keyed by entry index, or in `stage.tracks` and `stage.not_applicable`) are reported after those pass, and nothing is saved.
- A card that keeps moving into the column while the save waits is a `409` with nothing changed, as on the stage PUT.

Lock order is board, then the column's cards, then the column, then the track fields' rows, the stage PUT's order (which now always takes the board row first); the column PATCH takes board, then column.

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
    - *(since 1.3)* If no other stage tracks the field, its swimlane not-applicable exceptions are deleted (each affected lane emits `swimlane.updated`), so a `satisfied` entry requirement on the field then applies to those lanes again. Re-adding the track does not restore them.
    - *(since 1.3)* A stage save, a column delete, and a dimension switch-off on the same field are serialized, so two concurrent removals of a field's last two tracks both clear its exceptions, and a save that adds a track after a concurrent switch-off returns `400` ("Each track must be a dimension field on this board.").
    - *(since 1.3)* While the board's `dimensions` [card section](boards.md#card-sections-since-13) is off, a track the stage does not already have returns `400` `{"tracks": ["Dimensions is off on this board, so a stage can't track a dimension. Turn Dimensions on in Board settings, Cards first."]}` and nothing is saved; the tracks it already has can still be reordered or removed.
    - A save that sends `tracks` takes the board row lock first, so it and a concurrent Dimensions switch-off cannot both succeed.
- `not_applicable`: replaces the lane exceptions for this stage's tracks.

Response: `{"column": <Column>, "remapped": [{"id", "gates_passed", "version", "archived", "moved"}]}`.

- *(since 1.3)* `archived` is `true` for an archived card.
- `moved` is `true` only for a card whose own sub-column was removed, so it now sits in another; a card that is only re-indexed (a reorder, or a sub-column inserted or removed ahead of its own) is `false`.
- The same `remapped` list rides the `column.updated` WebSocket event; changed lanes emit `swimlane.updated`.
- *(since 1.3)* A save that changes the sub-columns, the tracks or the lane exceptions of its tracks writes a `column:<uid>:stage` board setting-change row.

Column settings saves through [`PUT .../configuration/`](#put-apiv1boardsboard_idcolumnscolumn_idconfiguration) instead, which saves the stage together with the column's other fields. This endpoint is unchanged.

Archived cards in the column are remapped too, since they keep `gates_passed`. The remap writes its gate transitions in one insert and its cards in one update per target sub-column (at most four), so a save runs a constant number of queries however many cards the stage holds (#2362).

### `GET /api/v1/boards/{board_id}/columns/{column_id}/stage-card-counts/`

Board admins only (`403` for members, `404` for callers without board access or an unknown column). New in 1.3 (#2368). The Stage settings panel reads it for its "N cards will move" summary, because a stage save also remaps archived cards, which the board payload does not carry.

```json
{"sub_columns": [{"id": 12, "cards": 3, "archived_cards": 1}, {"id": 13, "cards": 0, "archived_cards": 0}]}
```

One entry per sub-column, in order: `cards` counts active cards and `archived_cards` archived ones. A card whose `gates_passed` is past the last sub-column counts in the last. A plain column returns `[]`.

### Card activity: `custom_field_changed`

Every custom field value set, changed or cleared, on any transport, writes a card activity row with `event_type` `custom_field_changed`, `from_value` / `to_value` (`""` = no value), the actor, and `item_text` = the field's name at the time.

### Card activity: dimension plan edits (since 1.3)

*Added in 1.3* (#2703). Each [dimension plan](#dimension-plans-since-13) write records one card activity row for each part of the plan that changed, with the actor and `item_text` = the dimension field's name at the time. A write that repeats the stored plan records nothing.

| `event_type` | `from_value` / `to_value` |
|---|---|
| `dimension_owner_changed` | The owner's username; `""` = Unassigned |
| `dimension_next_action_changed` | The next action text in full (at most 200 characters); `""` = none |
| `dimension_target_date_changed` | `YYYY-MM-DD`; `""` = no target date |

They are in the timeline's `field` group and carry `item_text` like `custom_field_changed`. Board export and JSON import carry them with the card's other activities. `purge_card_history` removes them with the card's other activity rows.


## Force overrides: assignee basis, reasons and audit (since 1.3, #1923)

`?force=true` on move, create, restore (`POST .../unarchive/`) and a weight-raising `PATCH` overrides a **Block** WIP or weight limit. Hard WIP still refuses every role.

- **Who:** board admins and site admins, as before. When the board's `allow_assignee_override` is `true` (default `false`, admin-only to change), also the card's assignee with role `member`, provided someone else assigned the card to them (`assigned_by` is set and is not the caller).
- **`override_reason`** (optional body field, string): stripped, at most 500 characters, no NUL bytes; otherwise `400 {"override_reason": ["..."]}`.
    - **Required** for an assignee override: `400 {"code": "override_reason_required", "detail": "..."}`.
    - Optional for an admin force (recorded as `""`), so existing clients keep working. Visible to everyone on the board.
- **403 body** gains `code` (additive): `{"detail": "Only board admins can override a WIP limit.", "code": "force_not_permitted"}`. On a board with the switch on, `detail` reads `"Only board admins, or the card's assignee when someone else assigned it to them, can override a WIP limit."` (or `weight`). A self-assigned assignee on a board with the switch on gets `{"detail": "You assigned this card to yourself, so a board admin needs to move it anyway.", "code": "force_not_permitted", "reason": "self_assigned"}`.
- **Response/broadcast:** when a limit was overridden, the create (`201`), move and restore bodies and the `card.moved` / `card.created` / `card.unarchived` frames carry an additive `override: {kinds: ["wip"|"weight"|"entry_requirements", ...], actor_basis: "admin"|"site_admin"|"assignee", actor: {id, username}, reason}`. Absent otherwise.
- **Card field `assigned_by`** (read-only, user id or `null`): who set the current assignee. `null` when unassigned, imported, or the assigner was deleted; a `null` value is never eligible for the assignee basis.
- **History:** each override writes one `CardOverride` row per kind and an `override_used` activity.
    - The activity carries `from_value` = basis, `to_value` = kinds, `item_text` = reason, and `assigned_by` = who assigned the card on an `assignee` basis.
    - `column_name` = the name of the column the override applied to: a move's destination, otherwise the card's own column.
    - The card's History reads "… (assignee override). Reason: … · Assigned by {name}"; with no assigner on the row it names no one.
    - Since 1.3, an `entry_requirements` kind reads "Moved this to {column} anyway (admin override). Reason: ..." and names any WIP or weight limit the same reason covered ("Moved this to {column} anyway, past its entry requirements and the WIP limit (admin override)"). An entry without `column_name` reads "Moved this in anyway past its entry requirements (admin override)".
    - That wording needed no change to the activity's `event_type`, `from_value`, `to_value` or `item_text` shapes; the one added response field is `column_name`.
- MCP tools take no `force`: a Block limit acts as Hard over MCP.

## Needs reassignment queue (since 1.3, #3033)

Open cards whose assignee can no longer be assigned on the card's board: the assignee lost access (or their account was deactivated), or kept only view-only access. The flag is derived at read time, so it clears as soon as access comes back or the card is reassigned. For the user-facing behavior see [Needs Reassignment](../features/needs-reassignment.md).

The queue endpoints are scoped to the boards where **your current role is board admin or site admin**, across every board you administer. A scoped token follows the usual scopes (`read` for `GET`, `write` for `POST`). Anonymous requests get `401`.

### `GET /api/v1/needs-reassignment/`

Rows are ordered by board id, then card id, so pages are stable.

Lists flagged cards, 50 per page. If you administer no board, the result is an empty list (`count` `0`), not an error. A page past the end returns an empty `results`.

| Query param | Type | Required | Description |
|---|---|---|---|
| `board` | integer | No | Only this board |
| `group` | integer | No | Only boards in this group's subtree |
| `page` | integer | No | 1-based page, default `1`. `0` or a negative value is `400`. |

**Yes, but:**

- **`board`:** `404` if you cannot access the board (indistinguishable from a missing one); `403` if you can see it but do not administer it.
- **`group`:** it only narrows the set of boards you already administer, never widens it. A group you cannot see matches nothing (empty result, not an error).

A non-integer `board`, `group` or `page` answers `400` with the field name as the key.

```json
{
  "count": 2,
  "page": 1,
  "page_size": 50,
  "results": [
    {
      "card": {"id": 4812, "title": "Renew TLS certificates"},
      "board": {"id": 31, "name": "Platform Ops"},
      "assignee": {"id": 77, "username": "jdoe", "display_name": "Jordan Doe", "avatar_url": null},
      "reason": "no_access"
    }
  ],
  "boards": [
    {"id": 31, "name": "Platform Ops", "count": 2}
  ]
}
```

| Field | Type | Description |
|---|---|---|
| `count` | integer | Total flagged cards after the `board` filter (not just this page) |
| `page` | integer | The page returned |
| `page_size` | integer | Always `50` |
| `results[].card` | object | `id` and `title` |
| `results[].board` | object | `id` and `name` |
| `results[].assignee` | object | The current assignee, in the same slim user shape as a card's `assignee` (no email) |
| `results[].reason` | string | `no_access` or `view_only` |
| `boards` | array | Per-board facet `{id, name, count}`, sorted by name |

**Yes, but:**

- **`results[].reason`:**
    - `no_access` means the assignee has no access to the board, or their account is deactivated while still holding a board role. `view_only` means the assignee can see the board but not edit.
    - The set may grow; treat an unrecognized value as a generic reason.
- **`boards`:** counted over the `group` scope but **not** the `board` filter, so the counts stay stable while a board is selected.

Errors: `400` (bad `board`/`group`/`page`), `401`, `403` (`board` given but not administered, or a token without the `read` scope), `404` (`board` not accessible).

### `GET /api/v1/boards/{id}/needs-reassignment/`

!!! warning "Experimental in 1.3 (#3203)"
    This endpoint may change in a minor release. It is listed in `scripts/compat-baseline/experimental.json` and is not covered by the 1.x compatibility promise until it is declared stable.

The flagged cards on one board, for the in-board cue. **Board admins only**: your current role on the board must be admin, or you must be a site admin.

It uses the same predicate and the same access gate as the queue's `?board=` filter, so `count` equals that board's count in the queue.

Rows are ordered by card id. A board with nothing flagged returns `count` `0` and an empty `cards` array. The endpoint is unpaginated.

```json
{
  "board": 31,
  "count": 2,
  "cards": [
    {"card_id": 4812, "reason": "no_access"},
    {"card_id": 4813, "reason": "view_only"}
  ]
}
```

| Field | Type | Description |
|---|---|---|
| `board` | integer | The board id from the URL |
| `count` | integer | Number of flagged cards on this board |
| `cards[].card_id` | integer | A flagged card on this board |
| `cards[].reason` | string | `no_access` or `view_only`, as in the queue |

**Yes, but:**

- **`cards[].reason`:** treat an unrecognized value as a generic reason.

The flag is deliberately **not** a field on card payloads. It is absent from `CardSerializer`, `/full/`, WebSocket broadcasts, the change feed, MCP, export and webhooks, because showing it to non-admins would reveal that a teammate was removed, demoted or deactivated. Clients fetch this endpoint separately, and only when the reader is a board admin.

A scoped token needs the `read` scope, as for the queue.

Errors: `401` (unauthenticated); `403` (pending password or username change, a token without the `read` scope, or you can see the board but are not its admin; the body carries no card ids or reasons); `404` (the board does not exist or you have no access to it, indistinguishable from each other).

### `POST /api/v1/needs-reassignment/assign/`

Reassigns, or unassigns, up to 100 flagged cards in one call. Each change goes through the normal card update, so it records an `assignee_change` activity with you as the actor, notifies the new assignee and broadcasts `card.updated`.

The call is **not all-or-nothing**: it answers `200` with a result per card, in the order of `card_ids`. Cards are written one board at a time, in board id order, with one transaction per board.

| Field | Type | Required | Description |
|---|---|---|---|
| `card_ids` | array of integers | Yes | 1 to 100 card ids (duplicates are collapsed) |
| `assignee_id` | integer / null | Yes | The new assignee's user id, or `null` to unassign. The key must be present. |

```json
{"card_ids": [4812, 4813, 9999], "assignee_id": 52}
```

```json
{
  "results": [
    {"card_id": 4812, "status": "assigned", "code": null},
    {"card_id": 4813, "status": "skipped", "code": "not_flagged"},
    {"card_id": 9999, "status": "skipped", "code": "not_found"}
  ]
}
```

| `code` (when `status` is `skipped`) | Meaning |
|---|---|
| `not_found` | No such open card, or a board you cannot access |
| `forbidden` | A board you can see but do not administer |
| `not_assignable` | The new assignee cannot be assigned on that board (no access, or view-only) |
| `not_flagged` | The card's assignee changed since it was flagged (someone else reassigned it, or access came back), so this request did not overwrite it |

`code` is `null` when `status` is `assigned`.

Errors: `400` for an empty or missing `card_ids`, more than 100 ids, a non-integer id, a missing `assignee_id` key, or a non-integer `assignee_id` (`{"card_ids": "..."}` / `{"assignee_id": "Required; null unassigns."}`); `401`; `403` for a token without the `write` scope, or on a `DEMO_MODE` instance (`code: "demo_read_only"`). Per-card refusals are never an HTTP error; they come back as `skipped` rows.
