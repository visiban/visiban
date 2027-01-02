# Board swimlanes over the API

Create, change, reorder and delete swimlanes, and define the custom fields they carry.

## Swimlanes

Swimlane objects include a `uid` field — stable across renames, read-only.

**Role-gated fields:** `contact_email` and `notes` are only included in responses for `admin` and `site_admin` role members. `member`, `collaborator`, and `viewer` roles receive swimlane objects without those fields. This applies to the swimlane list endpoint, `GET /api/v1/boards/{id}/full/`, and WebSocket broadcast events.

**`custom_field_values` visibility (since 1.2):** unlike `contact_email`/`notes`, a row's custom field values are gated **per definition**, not per role. Every board role receives `custom_field_values`, but an entry appears only if its [definition](#swimlane-custom-fields-since-12) has `is_admin_only: false` (the default is `true`).

Board admins and site admins see every value. A share-link visitor (`GET /api/share/{token}/`) never receives `custom_field_values`; see [Public share endpoint](board-members.md#public-share-endpoint).

### `GET /api/v1/boards/{id}/swimlanes/`
List all swimlanes on the board in position order. Available to all board members. `admin` and `site_admin` roles see `contact_email` and `notes`; all other roles receive swimlane objects without those fields.

**Ordering.** `?ordering=<field>` sorts the list; prefix `-` for descending (see [Ordering](index.md#ordering)). Accepted fields: `id`, `uid`, `name`, `contact_email`, `notes`, `position`, `color`, `is_collapsed`, `created_at`, `custom_field_values`, `wip_limit`, `weight_limit`, `limit_enforcement`, `limit_column_ids`, `health_status`, `computed_health_status`, `health_computed_at`, `health_computed_counts`, `default_team`, `health_status_changed_at`, `health_status_changed_by`, `health_status_note`.

`contact_email` and `notes` are accepted for `admin` and `site_admin` only; for any other role they are ignored, like the fields themselves are omitted from the payload. Sorting by `custom_field_values` repeats a swimlane once per stored value; it is kept only for backward compatibility. Any other value is ignored and the default order applies.

Paginated: the standard [envelope](index.md#pagination) `{ "count", "offset", "page_size", "results" }`, with `?offset` and `?page_size` (default `50`, max `200`).

### `GET /api/v1/boards/{id}/swimlanes/{swimlane_id}/`
Get a single swimlane. Same role-gated field rules as the list endpoint.

### `POST /api/v1/boards/{id}/swimlanes/`
Create a swimlane. Requires board admin. *(1.3+)* A caller below admin gets `403` before the body is validated, so an invalid body from them gets no `400` field errors; a caller with no access to the board still gets `404`.

**Request** `{ "name": "Acme Corp", "contact_email": "", "color": "#3B82F6" }`

> Swimlane names are unique per board. Creating a swimlane with a name that already exists on the same board returns `400 Bad Request`.

Swimlane response objects include the following fields:

| Field | Type | Description |
|---|---|---|
| `id`, `uid` | integer, string | Database ID and stable 16-char hex UID (read-only) |
| `name` | string | Swimlane name |
| `position` | integer | Display order (0-based); update via `reorder/` only |
| `color` | string | Hex color code, `#RRGGBB` |
| `is_collapsed` | boolean | Whether the swimlane row is collapsed in the board view |
| `created_at` | string | ISO 8601 timestamp of swimlane creation |
| `contact_email` | string | Admin-only — contact email for this swimlane (empty string if unset) |
| `notes` | string | Admin-only — internal notes (empty string if unset) |
| `custom_field_values` | array | `[{ "field_definition": <id>, "value": "<string>" }, ...]` (Since 1.2) |
| `wip_limit` | integer or null | Maximum number of active cards in the swimlane's counted columns (Since 1.3) |
| `weight_limit` | integer or null | Maximum total weight of active cards in the counted columns (Since 1.3) |
| `limit_enforcement` | string or null | Since 1.3. `"block"`, `"hard"` or `null` (the default) to inherit the board's enforcement settings |
| `health_status` | string or null | Since 1.3. The lane's manual [health status](../features/health-status.md#lane-status): `on_track`, `at_risk`, `off_track`, or `null` (the default) |
| `effective_health_status` | string or null | Read-only lane status shown (since 1.3) |
| `health_status_origin` | string or null | Read-only, since 1.3. `manual` (the pin), `computed`, or `null`. |
| `computed_health_status` | string or null | Read-only result of the auto health rule for this lane, from its own open cards (since 1.3) |
| `health_computed_at` | string or null | Read-only, since 1.3. When the lane was last computed; `null` = never. |
| `health_computed_counts` | object or null | Read-only `{ "open", "overdue", "stale", "blocked", "flagged" }` behind `computed_health_status` (since 1.3) |
| `health_status_changed_at` | string or null | Read-only time the lane's pin was last set or confirmed (ISO 8601, since 1.3) |
| `health_status_changed_by` | object or null | Read-only board member who last set or confirmed the pin (since 1.3) |
| `health_status_note` | string or null | Read-only note given with the last set or confirm (at most 280 characters), or `null` (since 1.3) |
| `health_review_due_at` | string or null | Read-only time the lane's pin is due for review (ISO 8601, since 1.3) |
| `limit_column_ids` | array of integers or null | Ids of the board's columns whose cards count toward the swimlane's limits, sorted (Since 1.3) |
| `custom_field_order` | array of integers or null | Since 1.3. The swimlane's own field order as [swimlane custom field](#swimlane-custom-fields-since-12) ids, or `null` (the default) to follow the board order |
| `default_team` | array of integers | Since 1.3. User ids of the swimlane's default team, in team order |
| `default_team_members` | array of objects | Read-only copy of the same team as `[{"id": <int>, "is_active": <bool>}]`, in team order (Since 1.3) |

**Yes, but:**

- **`limit_enforcement`, `"block"`:** refused with `409`; board admins (or the card's assignee, when enabled) can override with `?force=true`.
- **`limit_enforcement`, `"hard"`:** the WIP limit admits no override for any role; the weight limit stays a block. Neither is checked when you [take back your own move](card-moves.md#taking-back-a-move).
- **`limit_enforcement`, `null`:** inherits the board's `enforce_wip_limits`, `enforce_wip_hard` and `enforce_weight_limits`, exactly as a column does. A write of `""` is accepted and stored as `null`, so it is never returned.
- **`limit_enforcement`, own value:** a swimlane with its own `limit_enforcement` enforces its `weight_limit` even when `enforce_weight_limits` is off, unless the board's `weight_limits_suspended` is `true` and `enforce_weight_limits` is `false` (*since 1.3*): then its weight limit is not enforced (its WIP limit still is).
- **`health_status`, inheritance:** `null` means no status; it never inherits the board's value.
- **`health_status`, roll-up:** on a board with `health_auto_enabled` *(1.3+)* the board's `computed_health_status` is the worst of its lanes' effective statuses, so a lane's pin does roll up there (a pin change or a lane delete re-derives the board's value at once). With auto health off it does not.
- **`health_status`, permissions:** every member reads it; only board admins and site admins write it (`403` for other roles, before the body is validated). Any other value returns `400` with `{"health_status": [...]}`. Not on the public share-link payload.
- **`default_team`, order:** people kept on a save keep their place; new people are appended.
- **`default_team`, pre-assignment:** the web app pre-assigns the first eligible member to cards created in the lane (it sends `assignee_id`; `POST .../cards/` never defaults it), and Add child pre-assigns from the parent's lane (see [Add child](cards.md)).
- **`default_team`, permissions and limits:** every member reads it; board admins write it. At most 50 ids, each an active, non-viewer person listed in the board's member list (owner, explicit members, group-inherited members). Any other id (unknown, not listed on this board, a viewer, inactive) returns `400` with one message.
- **`default_team`, removal:** removing a member from the board removes them from its lane teams. That sends `member.removed`, not `swimlane.updated`, so a client holding a lane's `default_team` drops ids missing from the board's member list rather than waiting for a lane event (the web app does).
- **`default_team`, share link:** not on the public share-link payload.
- **`position`:**
    - A `PATCH`/`PUT` that changes `position` returns `400 Bad Request` (since 1.2).
    - Echoing the current value back is accepted.
- **`custom_field_values`:**
    - One entry per [swimlane custom field](#swimlane-custom-fields-since-12) definition that has a value **and** is visible to the requesting role (see the `custom_field_values` visibility note above).
    - Values are always strings; numbers as written, dates as `YYYY-MM-DD`, checkboxes as `"true"`/`"false"`.
- **`wip_limit`:**
    - `null` (the default) means no limit; the minimum is `1`.
    - Every board role receives it.
    - See [Swimlane limits](#swimlane-limits-since-13).
- **`weight_limit`:** `null` means no limit; minimum `1`.
- **`effective_health_status`:**
    - It is the pin (`health_status`) if set, else `computed_health_status`, else `null`.
    - A lane never inherits from its board.
- **`computed_health_status`:**
    - See `health_off_track_cards` on the board for the rule; it is readable while pinned.
    - `null` when the board's auto health is off, never computed, or the lane had no open cards.
- **`health_computed_counts`:** not on the public share-link payload, like the other health fields.
- **`health_status_changed_at`:** `null` if never recorded.
- **`health_status_changed_by`:** `null` for a removed account or no recorded change.
- **`health_review_due_at`:**
    - It is `health_status_changed_at` + the board's `health_review_days`.
    - Manual pins only (including on auto boards).
    - `null` for a computed value, when `health_review_days` is off, or when no change time was recorded.
    - A confirm moves it forward.
- **`limit_column_ids`:**
    - `null` (the default) means every column whose `is_done` is `false`.
    - An empty list is refused with `400`.
    - Deleting a column removes its id; a list left empty becomes `null`.
- **`custom_field_order`:**
    - It orders the fields in the lane details and Edit swimlane. The band always uses the board order.
    - It applies only while the board's [`per_swimlane_field_order`](board-crud.md#get-apiv1boardsid) is `true`. While that is `false`, writing an order returns `400` with `{"custom_field_order": ["This board uses one field order for all swimlanes."]}`; `null` and `[]` are accepted.
    - To resolve it, take the listed ids that are still fields of the board, then every other field in board order. Adding or deleting a field does not change the list, so it can hold ids of deleted fields and lack new ones.
    - At most 30 integers, no duplicates; otherwise `400`. Ids that are not fields of this board are dropped without an error, and a list left empty is stored as `null`.
    - Every member reads it; only board admins write it. Not on the public share-link payload.
- **`default_team_members`:**
    - `is_active: false` marks a deactivated person: never pre-assigned, and a `default_team` write that still lists them returns `400` until they are removed.
    - Not on the public share-link payload.
- **`color`:**
    - Since 1.3 a written value must be hex: `#RGB` is accepted and stored expanded (`#abc` becomes `#aabbcc`, case kept), and anything else is `400`.
    - A value equal to the stored one is accepted as is, so rows saved before 1.3 with a non-hex color still load and can be renamed. See [Color values](board-settings.md#color-values).

`contact_email` and `notes` are only returned to `admin` and `site_admin` role members (see role-gated fields note above).

**Request fields**

| Field | Required | Description |
|---|---|---|
| `name` | Yes | At most 255 characters, unique on the board. |
| `color` | No | `#RRGGBB` or `#RGB`. |
| `contact_email`, `notes` | No | Admin-only text. |
| `wip_limit`, `weight_limit`, `limit_enforcement`, `limit_column_ids`, `custom_field_order`, `default_team` | No | See the field table above. |

**Response** `201 Created`

```json
{
  "id": 2, "uid": "abdfb39fe4f2eeef", "name": "Globex", "contact_email": "", "notes": "",
  "position": 1, "color": "#3B82F6", "is_collapsed": false,
  "created_at": "2026-12-23T21:52:56.445867Z", "custom_field_values": [], "wip_limit": null,
  "weight_limit": null, "limit_enforcement": null, "limit_column_ids": null,
  "custom_field_order": null, "health_status": null, "effective_health_status": null, "health_status_origin": null,
  "computed_health_status": null, "health_computed_at": null, "health_computed_counts": null,
  "not_applicable_field_ids": [], "default_team": [], "default_team_members": [],
  "health_status_changed_at": null, "health_status_changed_by": null, "health_status_note": null,
  "health_review_due_at": null
}
```

**Errors**

| Status | Cause |
|---|---|
| `400 Bad Request` | `name` missing or already used (`{"name": ["A swimlane with this name already exists on this board."]}`), or another field is invalid. |
| `401 Unauthorized` | No valid credential. |
| `403 Forbidden` | The token lacks the `write` scope, or your board role is below admin. |
| `404 Not Found` | The board does not exist or you have no access to it. |

### `POST /api/v1/boards/{board_id}/swimlanes/{id}/health-status/`

*(1.3+)* Set or confirm a lane's health status, the lane counterpart of [`POST /boards/{id}/health-status/`](board-health-events.md#post-apiv1boardsidhealth-status).

- It always records a history row, even when `status` equals the current value (a *reconfirm*, which refreshes `health_status_changed_at` and `health_review_due_at`), and it is the only write that stores a note.
- A `PATCH`/`PUT` of the lane's `health_status` (and a create with a pin) records a row only when the value changes, with no note.
- Board admin or site admin only: other roles get `403 Forbidden`, checked before the body is validated; `404 Not Found` for a board or lane you cannot see.
- Sends `swimlane.updated`.

| Field | Type | Description |
|---|---|---|
| `status` | string / null | Required: `"on_track"`, `"at_risk"` or `"off_track"`, or `null` to clear the pin |
| `note` | string / null | Optional note, at most 280 characters (`400` if longer) |

**Yes, but:**

- **`status`:** clearing when no pin is set returns `400` (`{"status": ["Nothing set here to confirm."]}`).
- **`note`:** whitespace is trimmed and an empty note is stored as `null`.

**Response `200 OK`:** the lane, as `GET /boards/{board_id}/swimlanes/{id}/` returns it (the admin shape, with `contact_email` and `notes`).

### `GET /api/v1/boards/{board_id}/swimlanes/{id}/health-history/`

*(1.3+)* The lane's health status changes, newest first, at most 20 per request. When `has_more` is `true`, repeat with `?offset=20`, `?offset=40`, and so on (optional; default 0). Any board role (viewer and up) may read; anyone else gets `404 Not Found`.

Same shape as the [board history](board-health-events.md#get-apiv1boardsidhealth-history): `{"results": [{"from_status", "to_status", "changed_by", "changed_at", "note", "kind", "reason"}], "has_more": false}`. A row whose `from_status` equals `to_status` is a reconfirm; `kind: "computed"` rows (auto health) have no user.

History is never imported or exported. These endpoints and fields follow the 1.0+ API stability rules.

### `PUT /api/v1/boards/{id}/swimlanes/{swimlane_id}/` / `PATCH /api/v1/boards/{id}/swimlanes/{swimlane_id}/`
Update a swimlane. Requires board admin. *(1.3+)* A caller below admin gets `403` before the body is validated, so an invalid body from them gets no `400` field errors; a caller with no access to the board still gets `404`.

**Writable fields:** `name`, `color`, `is_collapsed`, `contact_email`, `notes`, `custom_field_values` (since 1.2), `wip_limit`, `weight_limit`, `limit_enforcement`, `limit_column_ids` and, since 1.3, `custom_field_order`, `health_status` and `default_team`

A `limit_column_ids` entry that is not a column of this board, whether it exists on another board or not at all, returns `400 Bad Request` with the same message either way. So does one deleted while the request was in flight.

`PUT` and `PATCH` are both accepted. `PATCH` changes only the fields you send. `PUT` requires `name`; any other writable field you leave out keeps its current value, it is not reset to its default.

> Swimlane names are unique per board. Renaming a swimlane to a name that already exists on the same board returns `400 Bad Request`.

`custom_field_values` writes work with `PUT` and `PATCH` alike. Send only the entries you want to change; a swimlane custom field not named keeps its value. Send `{"field_definition": <id>, "value": ""}` to clear (and delete) a value.

At most one entry per `field_definition` per request; a `field_definition` id from another board is rejected with `400 Bad Request`. Writes here are admin-only, so an admin may write an `is_admin_only` field's value; that is expected, not an escalation. There is no separate values endpoint.

!!! note
    The `PUT`/`PATCH` HTTP response always includes `contact_email`, `notes`, and every
    `custom_field_values` entry regardless of `is_admin_only` — the caller is the admin who
    just wrote it. The `swimlane.updated` WebSocket broadcast, however, is always built from
    the **public** swimlane shape, for every connected client — including the admin who made
    the change.

    `contact_email`, `notes`, and any `is_admin_only` value are absent from that
    frame for everyone; an admin sees the change on their next REST fetch, not in real time.
    See [WebSockets](websocket-events-fields.md#swimlane-field-events-since-12) for the full contract.

### Swimlane limits (since 1.3)

A swimlane can carry its own `wip_limit` and `weight_limit`, enforced on the same card write paths as a column's: a move, a card create, a restore from archive, and (weight only) a `PATCH` that raises a card's `weight`. Only cards in the swimlane's counted columns (`limit_column_ids`) count, and archived cards never do.

- **When a move is checked.** Only when it adds to the swimlane's counted total: the card enters a counted column of the swimlane from another swimlane, from an uncounted column of the same swimlane, or from nowhere (create, restore). A move between two counted columns of one swimlane, or a reorder, never trips the swimlane's limit, exactly as a swimlane-only move never trips a column's.
- **Errors.** `409` with `swimlane_wip_limit_exceeded`, `swimlane_wip_hard_blocked` or `swimlane_weight_limit_exceeded`. The bodies are the column codes' bodies plus `swimlane_name`; `column_name` names the target cell's column, and `current_count` / `current_weight` / `wip_limit` / `weight_limit` are the swimlane's. See [Cards — Move](cards.md#post-apiv1boardsboard_idcardsidmove).
- **Several limits at once.** When the column and the swimlane (or WIP and weight) both trip, the response names the strictest one: a hard limit before a soft one, and the column before the swimlane when they are equally strict. A board that never sets a swimlane limit gets exactly the bodies it got before 1.3. One `?force=true` from a board admin overrides every soft limit the move trips; it never overrides a hard one.
- **Import and export.** The JSON export carries `wip_limit`, `weight_limit`, `limit_enforcement` and `limit_columns` (column **names**, or `null`) per swimlane, and the JSON import restores them. Import never enforces a limit, so an imported swimlane can be over its limit.

### `DELETE /api/v1/boards/{id}/swimlanes/{swimlane_id}/`
Delete a swimlane. Requires board admin.

Since 1.2, if cards keep being created in, or moved into, the swimlane during the delete, or the cards' link peers keep changing, it gives up after a bounded number of internal retries and returns `409 Conflict` with `{"code": "container_changed", "detail": "Cards were added while this was being deleted. Please try again."}`. Nothing is deleted; retry. A create or move targeting the swimlane mid-delete waits for the delete, then returns `404`.

### `PATCH /api/v1/boards/{id}/swimlanes/{swimlane_id}/set-collapsed/`
Toggle a swimlane's default collapsed state. Requires admin or site admin; members, collaborators, and viewers are rejected.

This sets the board-wide default for all users: a board structure preference, not a per-user setting.

**Minimum role:** admin or site admin

**Request**
```json
{ "is_collapsed": true }
```

**Response** — updated swimlane object (same shape as `GET /api/v1/boards/{id}/swimlanes/{swimlane_id}/`)

**Errors**

| Status | Body | Condition |
|---|---|---|
| `400 Bad Request` | `{"is_collapsed": "This field must be a boolean."}` | `is_collapsed` was not a boolean |
| `403 Forbidden` | `{"detail": "..."}` | Caller is a member, collaborator, or viewer |

A `swimlane.updated` WebSocket event is broadcast to all connected board clients on success.

!!! note
    The deprecated snake_case alias `set_collapsed` (with underscore) is retained for 1.x backward compatibility and emits the same response. A successful (`2xx`) response from it additionally includes the following headers; an error response (`400`, `403`, `404`) does not:

    - `Deprecation: true` — signals that this URL path is deprecated (RFC 8594).
    - `Link: <canonical-url>; rel="successor-version"` — points to the canonical kebab-case path (RFC 8288).

    Prefer the kebab-case form `set-collapsed`. The underscore alias will be removed in 2.0. *(1.2+)* The OpenAPI schema marks the alias operation `deprecated: true`; the canonical `set-collapsed` operation is not deprecated.

### `POST /api/v1/boards/{id}/swimlanes/reorder/`
Reorder swimlanes. Requires board admin.

Since 1.2, a request body that is not a JSON object returns `400 Bad Request`, and so does an entry beyond the 64-bit integer range.

Since 1.3, every entry must be a JSON integer: `"12"`, `1.5` and `true` are a `400`, and so is `1e999`.

**Request** `{ "order": [2, 1, 3] }`. `order` must be **exactly** this board's current swimlane IDs: every swimlane once, no duplicates, no ID from another board.

A partial list, a duplicate, a foreign ID, or (on a board that has swimlanes) an empty list is rejected with `400` and body `{"order": "..."}`, never partially applied. *(Since 1.2, same rule
as checklist-item reorder.)*

*(1.3+)* Two optional body fields back **Save as board order**. A request that sends neither is a plain reorder, and the response is the reordered list either way.

| Field | Type | Meaning |
|---|---|---|
| `expected_order` | list of integers, optional | The board order (every swimlane ID, in position order) the client built its preview from |
| `board_order` | object, optional | Why the order changed. An invalid value is a `400` and nothing is written |

**Yes, but:**

- **`board_order`, shapes:** `{"reason": "sort", "sort_field": "Card count", "card_filters": ["Label: Renewal"]}`, `{"reason": "undo"}`, `{"reason": "restore"}`, or *(1.3+)* `{"reason": "manual"}` for a lane moved by hand (drag or keyboard) so Activity lists the move.
- **`board_order`, `sort_field`:** required for `sort` and may be `null` *(1.3+)*: the web app sends `null` when the sort's primary or **then by** key is an admin-only lane field, and Activity then reads "sorted by a field".
- **`board_order`, `card_filters`:** lists the card filters that shaped a card-based sort key (at most 20, each at most 200 characters). Every board member and webhook receives these strings in the event, so the web app sends generic text for a filter that names a card or lane on another board.
- **`expected_order`:** when it no longer matches the stored order, nothing is written and the response is `409`.

Sending `null` for `card_filters` is the same as leaving it out. For `reason: "sort"`, the `sort_field` key must be present *(1.3+)*: leaving it out is a `400`, while `null` is accepted and recorded as `null`.

A non-null `sort_field` and each `card_filters` entry must be non-blank strings with no NUL character, and surrounding whitespace is trimmed. `sort_field` and `card_filters` are read only when `reason` is `sort`; for every other reason they are ignored and recorded as `null` and `[]`.

When `board_order` is sent, the `swimlane.reordered` event (WebSocket frame and [change feed](events.md) row) gains a `board_order` object: the three fields above, plus `lanes_moved` (lanes whose place changed), `previous_order` (the IDs in the order they had before), `actor_name` and `actor_id`.

- `actor_name` is the acting user's display name (or username) **stored in the payload when the event is written**: it is what the name was then, and a later rename does not change it on older rows.
- `actor_id` is that user's ID (the same value as the change feed row's `actor_id`), so a client can tell its own change from a teammate's without comparing names.

**Conflict** `409 Conflict`:

```json
{
  "code": "board_order_changed",
  "detail": "The board order changed since this preview was built.",
  "changed_by": "Dana Okafor",
  "swimlanes": [{ "id": 2, "name": "Acme Corp", "position": 0 }]
}
```

The example shows one lane and only three of its fields.

`changed_by` is the display name (or username) of whoever last created, deleted or reordered a lane, or `null` when none is recorded. `swimlanes` is the current order, for rebuilding the preview. The `expected_order` comparison runs before `order` is checked, so a stale preview gets this `409` even if `order` no longer lists the current lanes (for example, one was added or deleted).

**Errors**

| Status | Body | Condition |
|---|---|---|
| `400 Bad Request` | `{"order": "..."}` | `order` is not exactly this board's swimlane IDs |
| `400 Bad Request` | `{"expected_order": ["..."]}` | `expected_order` is not a list of JSON integers |
| `400 Bad Request` | `{"board_order": ["..."]}` | `board_order` is not an object, `reason` is unknown, or (for `sort`) `sort_field` is missing or invalid, or `card_filters` is invalid |
| `401 Unauthorized` | `{"detail": "..."}` | Not authenticated |
| `403 Forbidden` | `{"detail": "..."}` | Caller is below board admin |
| `404 Not Found` | `{"detail": "..."}` | No such board, or the caller cannot access it |
| `409 Conflict` | see above | `expected_order` is stale; nothing is written |

This endpoint returns both field error shapes. `order` is a string, the shape it shipped with in 1.2.
`expected_order` and `board_order`, new in 1.3, are lists of messages. A client that shows these errors
should accept either.

---

## Swimlane custom fields (since 1.2)

Typed, per-board metadata fields that **swimlane rows** can carry — the row-level
counterpart to [Custom fields](board-custom-fields.md#custom-fields-since-12). A swimlane represents an
entity (an account, a customer, a project), and this is the typed alternative to stuffing
everything into `notes` as unstructured prose.

A board's definitions are also returned on
`GET /api/v1/boards/{id}/full/` as `swimlane_custom_field_definitions`, so a client has the
schema on board load. Row **values** are read and written through the
[swimlane endpoints](#swimlanes) as `custom_field_values`, not here — this section covers
the schema only.

Card custom fields and swimlane custom fields are independent per-board sets with
independent name uniqueness: a card field and a row field may share the same `name` on the
same board.

Definition objects include a `uid` field — stable across renames, read-only.

**Limits:** at most **30** definitions per board *(changed in 1.3)*, and at most **8** with `show_on_row:
true` (the flag has no effect on the board). The caps are set separately from the card-level field's 30/2; do not assume they track each other.

| Field | Type | Read-only | Description |
|---|---|---|---|
| `id` | integer | yes | Database primary key |
| `uid` | string | yes | Stable 16-character hex UID |
| `name` | string | no | Field name; unique within the board's swimlane fields (a card field may reuse the same name) |
| `field_type` | string | no | One of `"text"`, `"number"`, `"date"`, `"dropdown"`, `"checkbox"`, `"url"`, `"multi_select"`, `"person"` (since 1.3) |
| `choices` | string[] | no | Permitted values; required, non-empty (at most 100, unique) for `"dropdown"` and `"multi_select"`, rejected for every other type |
| `position` | integer | yes | Display order; set on create and changed only via `reorder/` |
| `show_on_row` | boolean | no | Legacy pin flag |
| `is_admin_only` | boolean | no | When `true` (the default), this field's **values** are served only to `admin` and `site_admin` role members |
| `is_required` | boolean | no | **Deprecated:** has no effect and is kept only for API compatibility |
| `help_text` | string | no | Hint shown next to the input |
| `number_prefix` | string | no | Display-only text before a number value; `""` (default) for none |
| `number_suffix` | string | no | Display-only text after a number value; `""` (default) for none |
| `number_decimals` | integer \| null | no | Fixed decimal places (0–10) for display; `null` (default) shows the number as typed |
| `number_style` | string | no | Format preset: `"plain"` (default), `"percent"` or `"currency"` (*Since 1.3*) |
| `choice_colors` | object | no | Display-only `{choice: color}` map; `{}` (default) for none |
| `band_visibility` | string \| null | no | Where the field shows on a lane band: `"band"`, `"details"`, `"hidden"`, or `null` (derived from position) (*Since 1.3*) |
| `threshold_direction` | string | no | `""` (default, off), `"above"`, `"below"` or `"band"` (*Since 1.3*) |
| `threshold_warn` | number \| null | no | *Since 1.3.* Warning threshold; `null` (default) for none. `"number"` fields only |
| `threshold_alert` | number \| null | no | *Since 1.3.* Alert threshold; `null` (default) for none. `"number"` fields only |
| `threshold_warn_days` | integer \| null | no | Warning threshold as a signed day offset from today; `null` (default) for none (*Since 1.3*) |
| `threshold_alert_days` | integer \| null | no | Alert threshold as a signed day offset from today; `null` (default) for none (*Since 1.3*) |
| `threshold_low_alert`, `threshold_low_warn` | number \| null | no | *Since 1.3.* The low side of a `"band"`; `null` (default) for none. `"number"` fields only |
| `threshold_high_warn`, `threshold_high_alert` | number \| null | no | *Since 1.3.* The high side of a `"band"`; `null` (default) for none. `"number"` fields only |
| `threshold_warn_date`, `threshold_alert_date` | string \| null | no | *Since 1.3.* Warning and alert threshold as a fixed `YYYY-MM-DD` date; `null` (default) for none. `"date"` fields only |
| `created_at` | string | yes | ISO 8601 creation timestamp |

**Yes, but:**

- **`field_type`:**
    - See [URL fields](board-custom-fields.md#url-fields), [Multi-select fields](board-custom-fields.md#multi-select-fields) and [Person fields](board-custom-fields.md#person-fields-since-13).
    - Immutable once any swimlane holds a value for this definition; see **Errors** below.
- **`show_on_row`:**
    - It has no effect on the board since 1.3 (the swimlane band shows fields by order).
    - Max 8 per board.
- **`is_admin_only`:**
    - The values are omitted entirely from share-link payloads.
    - It does not affect who can read the *definition*, except its [thresholds](#thresholds-on-admin-only-fields-since-13); see [Swimlanes](#swimlanes) for the values visibility rule.
- **`is_required`:**
    - Marked `deprecated: true` in the OpenAPI schema.
    - Still accepted on write and returned unchanged, but never enforced in 1.x: a swimlane write that leaves the field empty is accepted.
    - Removed only in a future major release.
- **`number_prefix`:** `"number"` fields only; see [Number formatting](board-custom-fields.md#number-formatting).
- **`number_suffix`, `number_decimals`:** `"number"` fields only.
- **`number_style`:**
    - Display-only; non-plain on `"number"` fields only, and it must agree with the prefix, suffix and decimals; see [Number format presets](board-custom-fields.md#number-format-presets-since-13).
    - Returned on every response; a create without it is `"plain"`.
- **`choice_colors`:**
    - Each color is a palette key or a `#RRGGBB` hex (*hex since 1.3*).
    - `"dropdown"` and `"multi_select"` fields only; see [Choice colors](board-custom-fields.md#choice-colors).
- **`band_visibility`:** see [Band visibility](#band-visibility-since-13).
- **`threshold_direction`:**
    - `"number"` and `"date"` fields only, and `"band"` on `"number"` fields only.
    - Every threshold field follows [Threshold marking](board-custom-fields.md#threshold-marking).
    - On an `is_admin_only` field a caller below `admin` reads them all as off: see [Thresholds on admin-only fields](#thresholds-on-admin-only-fields-since-13).
- **`threshold_warn_days`, `threshold_alert_days`:** `"date"` fields only.

### Band visibility (since 1.3)

`band_visibility` says where a swimlane field shows on each lane band:

- `"band"`: on the band. **At most 6** per board.

    A client may show fewer when the screen is narrow; that never changes the stored value. The web app shows 2 to 6 by board width, and 2 on a phone.

- `"details"`: behind the band's **Details** toggle (**Show N more** on a phone). At most the board's [`lane_details_cap`](board-crud.md#get-apiv1boardsid) (4, 6, 9, 12 or 16; default 6).
- `"hidden"`: off the band and out of the details count; listed last in the lane details under **Hidden on band**. Still filterable and exported.
- `null`: derived from position. Every field created before 1.3 is `null` until the board's first tier write.
    - A board whose fields are all `null` resolves at read time: the first two by position are `"band"`, the rest `"details"`, and its effective `lane_details_cap` is the smallest of 4, 6, 9, 12 and 16 that holds every field past the first two, never below the stored value; only fields past 2 + 16 are `"hidden"`.
    - The stored `lane_details_cap` keeps its value until that first write, so a client resolves the effective cap itself (`effectiveLaneDetailsCap` in the web app).
    - PATCHing `band_visibility: null` is allowed, including on a board that already has tiers: it means "derive from position", and on such a board the resolver treats a `null` field as `"details"` while there is room, else `"hidden"`, never `"band"`. Send an explicit tier to put a field on the band.

**Materialization.** The first write that affects tiers (a `band_visibility` PATCH or create, or a `lane_details_cap` change on the board) writes an explicit tier to every `null` field on the board, in one transaction under the board row lock.

- **Tiers written:** those it resolved to at read time (above): the first two by position become `"band"`, the next ones up to the grown cap `"details"`, and the rest `"hidden"`.
- **Cap:** when the grown cap is above the stored one it is saved too and sent as `board.updated` after commit; a cap only grows this way, never shrinks.
- **Events:** the changed fields are announced, after that `board.updated`, as one `swimlane_custom_field.bulk_updated` event carrying all of them, then each with its own `swimlane_custom_field.updated` event. See [WebSocket events](websocket-events-fields.md#swimlane-field-events-since-12).
- **Applying them:** apply the bulk event in one step. A client that applies the per-row events one at a time resolves a board with tiers on some fields and `null` on others after each, and where the grown cap only just holds the Details fields that can show the last field as `"hidden"` until its own event arrives.
- **Too low a cap:** a `lane_details_cap` PATCH below the number of fields that resolve to Details is a `400`, on a board without tiers too.

After that, `reorder/` changes positions only and never moves a field between tiers; deleting a field does not refill its slot. A `null` field on a board that already has tiers (one created by an older server during an upgrade) is never `"band"`: it counts as `"details"` while there is room, else `"hidden"`.

A create is a tier write: it materializes a board without tiers first, and the new field always gets an explicit tier. One that sends no `band_visibility` gets `"band"` while the board has fewer than two fields and all of them are `"band"` (an empty board's first two fields), else `"details"`, or `"hidden"` when the details are full, so an older client never gets a `400` for leaving it out. A board import keeps `null` fields `null`; they resolve as above.

**Errors** (`400`, keyed `band_visibility`): `"The band holds 6 fields. Move one to Details first."` for a seventh band field, and `"Lane details hold N fields. Move one to Hidden first, or raise the limit."` past the cap.

**Mixed versions:** a server that predates this rule rejects a JSON import with 3 or more `"band"` fields, and during a rolling deploy its pods answer `400` to a tier PATCH on a board that already has 3 or more. A browser tab loaded before the upgrade shows two Band fields until it is reloaded.

**Stability:** `band_visibility` and `lane_details_cap` follow the 1.0 API rules: the values are only ever added to, `null` stays a valid value, and the field is never required on write.

### Thresholds on admin-only fields (since 1.3)

Every board role can read a swimlane field's definition, but the thresholds of a field with `is_admin_only: true` follow its **values**: only callers with the `admin` or `site_admin` role see them. Everyone else gets the same five keys with their "off" values (`""` and `null`), so the shape never depends on the role, and a client can't tell "off" from "withheld".

- **Where it applies:** the list and single reads below, `GET /boards/{id}/full/`, the [WebSocket events](websocket-events-fields.md#custom-field-events-since-12), the [change feed](events.md) and webhooks (which read as a viewer). A JSON export by a non-admin leaves the whole admin-only definition out.
- **Change feed:** the field's **current** `is_admin_only` decides, so an event recorded while the field was shared no longer shows its thresholds once the field is admin-only or deleted.
- **Sorting:** `?ordering=` ignores the threshold fields on this endpoint.

### `GET /api/v1/boards/{id}/swimlane-custom-fields/`
List the board's swimlane custom field definitions, in `position` order. Available to **all
board members, including viewers** — a reader needs the schema to make sense of the values
they can already see.

This lists the schema regardless of `is_admin_only`; it is the
*values* and [thresholds](#thresholds-on-admin-only-fields-since-13) that are withheld from
non-admins, not the field's existence. Paginated with the
project-wide offset pagination.

**Ordering.** `?ordering=<field>` sorts the list; prefix `-` for descending (see [Ordering](index.md#ordering)). Accepted fields: `id`, `uid`, `name`, `field_type`, `choices_json`, `position`, `show_on_row`, `is_admin_only`, `is_required`, `help_text`, `number_prefix`, `number_suffix`, `number_decimals`, `choice_colors`, `number_style`, `band_visibility`, `created_at`. Any other value, the threshold fields included, is ignored and the default order applies.

### `GET /api/v1/boards/{id}/swimlane-custom-fields/{field_id}/`
Get a single definition. Available to all board members. A definition `id` belonging to
another board returns `404 Not Found`.

### `POST /api/v1/boards/{id}/swimlane-custom-fields/`
Create a definition. Requires board admin. *(1.3+)* A caller below admin gets `403` before the body is validated, so an invalid body from them gets no `400` field errors; a caller with no access to the board still gets `404`.

**Request** `{ "name": "Account Tier", "field_type": "dropdown", "choices": ["Startup", "Growth", "Enterprise"], "show_on_row": true, "is_admin_only": true }`

A number field may also carry display-only formatting — see [Number formatting](board-custom-fields.md#number-formatting):
`{ "name": "ARR", "field_type": "number", "number_prefix": "$", "number_suffix": "", "number_decimals": 0 }`

A dropdown or multi-select field may also color its choices — see [Choice colors](board-custom-fields.md#choice-colors):
`{ "name": "Account Tier", "field_type": "dropdown", "choices": ["Startup", "Enterprise"], "choice_colors": { "Enterprise": "violet" } }`

`position` is server-assigned (appended to the end) and ignored if supplied.

**Errors:**
- `400 Bad Request` if the name is blank or already used on this board's swimlane fields, a
  dropdown or multi-select has no choices, a type that cannot carry choices supplies them,
  a non-number type supplies a [number format](board-custom-fields.md#number-formatting) option, a number format
  option or `number_style` is out of range or inconsistent (see [Number format presets](board-custom-fields.md#number-format-presets-since-13)), `choice_colors` is malformed or set on a type without choices
  (see [Choice colors](board-custom-fields.md#choice-colors)), the board already has 30
  swimlane field definitions, or a ninth field is pinned with `show_on_row`.

### `PATCH /api/v1/boards/{id}/swimlane-custom-fields/{field_id}/` / `PUT /api/v1/boards/{id}/swimlane-custom-fields/{field_id}/`
Update a definition. Requires board admin. *(1.3+)* A caller below admin gets `403` before the body is validated, so an invalid body from them gets no `400` field errors; a caller with no access to the board still gets `404`.

**Writable fields:** `name`, `field_type`, `choices`, `show_on_row`, `is_admin_only`, `is_required`, `help_text`, `number_prefix`, `number_suffix`, `number_decimals`, `number_style`, `choice_colors`, `band_visibility` (1.3+; see [Band visibility](#band-visibility-since-13)), `threshold_direction`, `threshold_warn`, `threshold_alert`, `threshold_warn_days`, `threshold_alert_days`, `threshold_low_alert`, `threshold_low_warn`, `threshold_high_warn`, `threshold_high_alert`, `threshold_warn_date`, `threshold_alert_date` (1.3+; see [Threshold marking](board-custom-fields.md#threshold-marking))

`PATCH` and `PUT` are both accepted. `PATCH` changes only the fields you send.

`PUT` requires `name`; any other writable field you leave out keeps its current value, it is not reset to its default. Every rule and error below applies to both.

**Errors:**
- `400 Bad Request` with a `field_type` key if the request changes `field_type` and at
  least one swimlane already holds a value for this definition. A definition with zero
  values stays freely editable. There is no `text` → `dropdown` (or other) conversion path —
  clear the field's values first, or create a new definition.
- `400 Bad Request` with a `name` key if the new name collides with another swimlane field
  on this board.
- `400 Bad Request` keyed by the offending field for a [number format](board-custom-fields.md#number-formatting)
  option on a non-number field, or out of range. Retyping a definition away from
  `"number"` clears its format options.
- `400 Bad Request` with a `choice_colors` key for a malformed map, a value that is neither a palette key nor `#RRGGBB` hex,
  or a non-empty map on a type without choices — see [Choice colors](board-custom-fields.md#choice-colors).
  Renaming or removing a choice prunes its color; retyping away from a choice type clears
  the map.
- `400 Bad Request` keyed by the offending threshold field for a pair that breaks a
  [threshold rule](board-custom-fields.md#threshold-marking) (wrong type, direction without a value, alert not
  beyond the warning).

> Removing (or renaming) a choice on a dropdown or multi-select does **not** rewrite rows
> that already hold it: the stored value keeps reading back. A dropdown value that is no
> longer a choice can no longer be written again; a multi-select entry that is no longer a
> choice may be re-written on the same swimlane but not added anywhere else — see
> [Multi-select fields](board-custom-fields.md#multi-select-fields).

### `DELETE /api/v1/boards/{id}/swimlane-custom-fields/{field_id}/`
Delete a definition. Requires board admin. **Every swimlane's value for that field is
deleted with it.**

### `POST /api/v1/boards/{id}/swimlane-custom-fields/reorder/`
Reorder definitions. Requires board admin.

`POST` only, like the column, swimlane, and card-custom-field reorder actions; `PUT` returns `405 Method Not Allowed`.

A request body that is not a JSON object returns `400 Bad Request`, and so does an entry beyond the 64-bit integer range.

Since 1.3, every entry must be a JSON integer: `"12"`, `1.5` and `true` are a `400`, and so is `1e999`.

**Request** `{ "order": [5, 3, 4] }`: swimlane custom field IDs in the new order. IDs from another board are silently ignored, neither reordered nor exposed.

**Response** the full list in the new order.

---
