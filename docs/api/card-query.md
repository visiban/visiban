# List cards across boards

Query cards on every board you can see, list the checks you own, and work the queue of cards that need a new assignee.

## Cross-board card query

### `GET /api/v1/cards/`

> **Added in 1.2**

Paginated, filterable card query across every board the requesting user can access — for
table/list views over large boards and for incremental sync (`?updated_since=`). This is
additive: it does not change `GET /api/v1/boards/{board_id}/cards/` (a bare array of up to 200
cards per request, offset-paged with optional `limit`/`offset`) or `GET
/api/v1/boards/{board_id}/full/` (every active card, unpaginated); see [Cards](card-crud.md#cards).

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
- **`?include_archived=true`:** omit or `false` to exclude archived cards. That is the default, matching the [card endpoints](card-crud.md#cards).
- **`?search=<q>`:**
    - Results are unchanged for ASCII text. Case folding of some non-ASCII letters, such as Turkish dotted/dotless i and Greek final sigma, may differ from earlier releases.
    - A value containing a NUL (0x00) character returns `400` with `{"detail": "search must not contain NUL (0x00) characters.", "code": "invalid_query_param"}` (*Changed in 1.3*).
- **`?ordering=<field>`:**
    - Allowed values are `updated_at`, `-updated_at`, `created_at` and `-created_at`. The default is `-updated_at`, i.e. most recently updated first.
    - Every value is a 2-tuple with an `id` tiebreaker, so cursor pagination stays stable when many cards share the same timestamp.
    - An unrecognized value falls back to the default rather than erroring.
    - `due_date` is deliberately not an ordering option. It is nullable, and a nullable cursor field can silently skip or duplicate rows across a page boundary.
- **`?cursor=<opaque>`:** a cursor that cannot be decoded, or whose position is not a timestamp Postgres can store (not a valid date and time, or a UTC offset of 16 hours or more), returns `400` with `{"detail": "cursor is not a valid page cursor.", "code": "invalid_query_param"}`.

**Rate limit:** 120 requests/minute per user (scope `card_query`), counted separately from the general 5000/hour per-user budget.

Over the limit the endpoint answers `429 Too Many Requests` with `{"detail": "Request was throttled. Expected available in N seconds."}` and a `Retry-After` header. A client doing incremental sync should pace its page walk and honor `Retry-After`. See [Rate limits](index.md#rate-limits).

A filter value that fails its type check (`?updated_since=x`, `?assignee=x`) returns `400` with `{"updated_since": ["Enter a valid date/time."], "detail": "updated_since: Enter a valid date/time.", "code": "invalid_query_param"}`: the [bad query parameter](index.md#error-responses) shape, plus a field-keyed entry for the parameter.

**Card response fields:** the same fields as the card response field table under
[`GET /api/v1/boards/{board_id}/cards/{id}/`](card-crud.md#get-apiv1boardsboard_idcardsid), with these differences:

- `board` (the board's integer ID) is added. Single-board endpoints omit `board` because the URL already scopes to one board; a cross-board list has to say which board each row belongs to.
- `assignee_id` and `label_ids` (the write-only fields used to set an assignee or labels) are not present, because this endpoint is read-only.
- `external_ref` is included (read-only here; `null` when unset).
- `dimension_plans` is included since 1.3, in the same shape (`[]` when nothing is planned).
- `dimension_states` is included since 1.3, in the same shape (`[]` when no dimension has a value).

### `GET /api/v1/cards/mine/`

> **Added in 1.3**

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
| `blocked_until` | string \| null | The manual block's [waiting date](card-moves.md#waiting-until-since-13) as `YYYY-MM-DD`, or `null` |
| `is_waiting` | boolean | `true` while the manual block waits for `blocked_until` |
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

**Rate limit:** the same `card_query` scope as `GET /api/v1/cards/` (120 requests/minute per user), shared with it and with `GET /api/v1/cards/dimension-plans/mine/`. Over the limit the response is
`429` with a `Retry-After` header. See [Rate limits](index.md#rate-limits).

**Schema:** the operation ID in the published OpenAPI schema is `api_v1_cards_mine_list`.

---

### `GET /api/v1/cards/dimension-plans/mine/`

> **Added in 1.3**

The open checks you own, across every board you can access, for a "My checks" list. A check is a
[dimension](../features/dimension-fields.md) on a card, and you own it when you are the `owner` of its
[dimension plan](card-moves.md#dimension-plans-since-13). The card can be assigned to someone else, or to nobody.

Requires board access only (any role, including viewer). Personal access tokens need the `read` scope.

**What is open:** the value and swimlane rules are those of the [dimension matrix](board-dimension-matrix.md). This list also
leaves out archived cards, done columns and boards that hide the section.

| The check | Listed |
|---|---|
| Its value counts as open, or the value has no meaning set | Yes |
| It has no value | Yes, with `value: null` |
| Its value counts as done or not applicable | No |
| Its swimlane marks the dimension not applicable | No |
| The card is archived or in a done column | No |
| The board hides the **Checks** card section (`dimensions`) | No |

**Access scoping:** the same as `GET /api/v1/cards/` above. A check you own on a board you can no longer open is
never listed or counted.

**Query parameters:** none. Any query parameter is ignored, including `owner`, `board` and `page_size`.

**Ordering:** target date ascending (checks with no target date last), then card `id`, then the dimension's position on
its board.

**Response shape:** `{count, results}`. `results` holds at most 50 rows and `count` is the full number of open checks.
There is no way to fetch the rows past the 50th from this endpoint. A card with two open checks you own has two rows.

```json
{
  "count": 2,
  "results": [
    {
      "field": { "id": 31, "name": "Security" },
      "value": "In review",
      "next_action": "Send the pen test report",
      "target_date": "2026-12-18",
      "card": { "id": 412, "uid": "7c1e9a4b2d6f3a80", "title": "Review onboarding copy" },
      "board": { "id": 4, "uid": "b81f0c3a95d2e617", "name": "Website relaunch" },
      "column": { "id": 17, "name": "In review" }
    },
    {
      "field": { "id": 58, "name": "Legal" },
      "value": null,
      "next_action": "",
      "target_date": null,
      "card": { "id": 377, "uid": "02d8b5e7f1c94a36", "title": "Update the pricing FAQ" },
      "board": { "id": 9, "uid": "e4a7c2105b8d9f31", "name": "Support" },
      "column": { "id": 52, "name": "Doing" }
    }
  ]
}
```

| Field | Notes |
|---|---|
| `field` | The dimension: `id` and `name` |
| `value` | The dimension's current value, or `null` when it is not set |
| `next_action` | Up to 200 characters; an empty string when there is none |
| `target_date` | `YYYY-MM-DD`, or `null` |
| `card`, `board`, `column` | Where the check is: `card` is `{id, uid, title}`, `board` is `{id, uid, name}`, `column` is `{id, name}` |

**Errors**

| Status | When |
|---|---|
| `401 Unauthorized` | No valid credentials; carries a `WWW-Authenticate: Token` header |
| `403 Forbidden` | The account has a pending password or username change (see [Error responses](index.md#error-responses)), or a personal access token lacks the read baseline scope |
| `429 Too Many Requests` | Over the `card_query` rate limit |

**Rate limit:** the same `card_query` scope as `GET /api/v1/cards/` (120 requests/minute per user), shared with it and with `GET /api/v1/cards/mine/`. Over the limit the response is
`429` with a `Retry-After` header. See [Rate limits](index.md#rate-limits).

**Schema:** the operation ID in the published OpenAPI schema is `api_v1_cards_dimension_plans_mine_list`.

---

<a id="needs-reassignment-queue-since-13-3033"></a>

## Needs reassignment queue (since 1.3)

Open cards whose assignee can no longer be assigned on the card's board: the assignee lost access (or their account was deactivated), or kept only view-only access. The flag is derived at read time, so it clears as soon as access comes back or the card is reassigned. For the user-facing behavior see [Needs Reassignment](../features/needs-reassignment.md).

The queue endpoints are scoped to the boards where **your current role is board admin or site admin**, across every board you administer. A scoped token follows the usual scopes (`read` for `GET`, `write` for `POST`). Anonymous requests get `401`.

### `GET /api/v1/needs-reassignment/`

Rows are ordered by board id, then card id, so pages are stable.

Lists flagged cards in the [standard paginated envelope](index.md#pagination), plus a `boards` array. If you administer no board, the result is an empty list (`count` `0`), not an error. An `offset` past the end returns an empty `results` with the real `count`.

| Query param | Type | Required | Description |
|---|---|---|---|
| `board` | integer | No | Only this board |
| `group` | integer | No | Only boards in this group's subtree |
| `offset` | integer | No | Zero-based number of rows to skip, default `0` |
| `page_size` | integer | No | Rows per page, default `50`. Values above `200` are clamped to `200` |

**Yes, but:**

- **`board`:** `404` if you cannot access the board (indistinguishable from a missing one); `403` if you can see it but do not administer it.
- **`group`:** it only narrows the set of boards you already administer, never widens it. A group you cannot see matches nothing (empty result, not an error).
- **`offset` and `page_size`:** a value that is not a number, or is negative, falls back to the default, as on every list with the standard envelope. So does a `page_size` of `0`.
- **`count` changes as you work:** reassigning cards shortens the list, so an `offset` you computed earlier can land past the end. Go back to the last page that still has rows.

A `board` or `group` that is not a valid id answers `400` with the parameter name as the key:

```json
{"board": ["A valid integer is required."]}
```

A successful response:

```json
{
  "count": 2,
  "offset": 0,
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
| `offset` | integer | The offset used |
| `page_size` | integer | The page size used, after the cap |
| `results[].card` | object | `id` and `title` |
| `results[].board` | object | `id` and `name` |
| `results[].assignee` | object | The current assignee, in the same slim user shape as a card's `assignee` (no email) |
| `results[].reason` | string | `no_access` or `view_only` |
| `boards` | array | Per-board facet `{id, name, count}`, sorted by name |

Limits and exceptions:

- **`results[].reason`:**
    - `no_access` means the assignee has no access to the board, or their account is deactivated while still holding a board role. `view_only` means the assignee can see the board but not edit.
    - *(1.3+)* For a board admin who is not a site admin, the reason follows the role listed on the board (owner, board membership or group role): an assignee who isn't listed reads as `no_access`, and one listed as a viewer as `view_only`, even if that account has all-content access. A site admin's queue doesn't flag a user with all-content access.
    - The set may grow; treat an unrecognized value as a generic reason.
- **`boards`:** counted over the `group` scope but **not** the `board` filter, so the counts stay stable while a board is selected.

Errors: `400` (bad `board` or `group`), `401`, `403` (pending password or username change, `board` given but not administered, or a token without the `read` scope), `404` (`board` not accessible).

### `GET /api/v1/boards/{id}/needs-reassignment/`

!!! warning "Experimental in 1.3"
    This endpoint may change in a minor release. It is not covered by the 1.x compatibility promise until it is declared stable.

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

The flag is deliberately **not** a field on card payloads. It is absent from REST card responses, `/full/`, WebSocket broadcasts, the change feed, MCP, export and webhooks, because showing it to non-admins would reveal that a teammate lost access to the board or had it reduced. A deactivated account is the exception: every board reader can already tell from `is_active` on the board's member rows. Clients fetch this endpoint separately, and only when the reader is a board admin.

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
| `not_assignable` | You cannot assign that person on that board (see [Who you can assign](card-crud.md#who-you-can-assign)) |
| `not_flagged` | The card's assignee changed since it was flagged (someone else reassigned it, or access came back), so this request did not overwrite it |

`code` is `null` when `status` is `assigned`.

Errors: `400` for an empty or missing `card_ids`, more than 100 ids, a non-integer id, a missing `assignee_id` key, or a non-integer `assignee_id`. Each is keyed by the field, with a list of messages: `{"card_ids": ["At most 100 cards per request."]}`, `{"assignee_id": ["Required; null unassigns."]}`. A body that is not a JSON object is `{"detail": "..."}`. Also `401`; `403` for a pending password or username change, for a token without the `write` scope, or on a `DEMO_MODE` instance (`code: "demo_read_only"`). Per-card refusals are never an HTTP error; they come back as `skipped` rows.
