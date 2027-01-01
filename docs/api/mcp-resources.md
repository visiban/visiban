# Load a board or card as an MCP resource

Read `board://{board_id}` and `card://{card_id}` with `resources/read`.

## Resources

> **Added in 1.2**

A **resource** is MCP's second kind of server capability, alongside a tool. A tool is invoked with `tools/call` and takes arguments an agent chooses per call; a resource is addressed by a URI and read with `resources/read`, so an agent can load a whole board's or card's context in one round trip instead of chaining `list_*` tool calls. Visiban registers two resource templates: `board://{board_id}` and `card://{card_id}`.

Like every other endpoint under `/mcp`, reading a resource requires the `mcp:read` scope. Neither resource needs `mcp:write` — both are read-only.

`/mcp` also sends `Access-Control-*` headers — including a response to preflight `OPTIONS` requests — for origins listed in `CORS_ALLOWED_ORIGINS`, the same setting already used by the REST API and the WebSocket, so a browser-based MCP client can reach the server directly.

### `board://{board_id}`

A read-only board snapshot: metadata, columns, swimlanes, up to 200 active cards, and labels — like calling `list_columns` + `list_swimlanes` + `list_cards` and merging the results (unlike `GET /api/v1/boards/{id}/full/`, the card list is capped at 200), but resolves and authorizes the board once instead of three times. All board roles may read it. Mime type `application/json`.

**Returns:**

| Field | Type | Description |
|---|---|---|
| `id` | integer | Board primary key. |
| `uid` | string | Stable public short id, as in `list_boards`. Added in 1.3. |
| `name` | string | Board name. |
| `description` | string | Board description; empty string when unset. |
| `created_at` | string | ISO 8601 timestamp. |
| `updated_at` | string | ISO 8601 timestamp. |
| `columns` | array | Same shape as [`list_columns`](mcp-card-tools.md#list_columns)'s return. |
| `swimlanes` | array | Same shape as [`list_swimlanes`](mcp-card-tools.md#list_swimlanes)'s return, including the admin/site_admin-only `contact_email` rule. |
| `cards` | array | Same shape as [`list_cards`](mcp-card-tools.md#list_cards)'s return, unfiltered and excluding archived cards |
| `cards_total` | integer | Number of active cards on the board. |
| `cards_truncated` | boolean | `true` when `cards` holds fewer than `cards_total` rows. |
| `labels` | array | `{id, uid, name, color}` objects, one per label defined on the board |
| `health_status` | string or null | The board's own manual health status. *Added in 1.3.* |
| `effective_health_status` | string or null | The status shown. *Added in 1.3.* |
| `health_status_source` | object or null | `{id, name, changed_at, changed_by, note}` of the group supplying an inherited status, else `null`, *Added in 1.3* |
| `health_status_origin` | string or null | `manual`, `computed`, `inherited` or `null`. *Added in 1.3.* |

**Yes, but:**

- **`cards`:** capped at 200 cards like `list_cards`; `cards_total` and `cards_truncated` say whether it was.
- **`cards_total`:** ignores the 200-card cap.
- **`cards_truncated`:** fetch the rest with `list_cards` (`limit`/`offset`).
- **`labels`:** `uid` is there since 1.3. A card's `labels` stay an array of names, which are unique per board; map them to a `uid` through this list.
- **`health_status`:** read-only. Same as in `list_boards`.
- **`effective_health_status`:** it is the board's pin, else its computed status, else the nearest group's, else `null`.
- **`health_status_source`:** `changed_by` and `note` are always `null` over MCP.

!!! note
    `board://{board_id}` deliberately omits every web-session-only field the REST board detail response carries — `share_token` (deprecated on REST since 1.2), `share_token_expires_at`, `share_link_active`, `capabilities`, `is_starred`, `members`, `current_user_role`. These have no meaning for an AI agent reading board context, and a share token in particular is a bearer credential that must never appear in agent-facing output.

### `card://{card_id}`

Card detail plus audit history (the 200 newest movements, activities and comments, with `*_truncated` flags). Requires board membership — any role, including `collaborator`/`viewer`. Mime type `application/json`.

**Returns:** the same fields as one row of `list_cards`, plus:

| Field | Type | Description |
|---|---|---|
| `archived_at` | string or `null` | ISO 8601 timestamp, or `null` if the card is not archived. |
| `movements` | array | `{id, from_column, to_column, from_swimlane, to_swimlane, from_column_uid, to_column_uid, from_swimlane_uid, to_swimlane_uid, to_sub_column, moved_at, moved_by, imported_from_username, entry_unmet}` objects |
| `movements_truncated` | boolean | Since 1.3: `true` when the card has more than 200 movements and the oldest were left out |
| `checklist_items` | array | `{id, text, is_checked, position, created_by, assignee, due_date}` objects (`assignee` is a nested user or `null`; `due_date` is `YYYY-MM-DD` or `null`; the three fields after `position` since 1.3). |
| `activities` | array | `{id, event_type, from_value, to_value, actor, created_at, imported_from_username, item_text, assigned_by, column_name, value_type}` objects, newest first |
| `activities_truncated` | boolean | Since 1.3: `true` when the card has more than 200 activities and the oldest were left out |
| `comments` | array | `{id, body, body_format, author, created_at, updated_at, imported_from_username, edited_at}` objects, oldest first |
| `comments_truncated` | boolean | Since 1.3: `true` when the card has more than 200 comments and the oldest were left out |

**User fields:** `moved_by`, `actor` and `author` are each `{username, display_name}` or `null`; see [User fields](mcp-card-tools.md#user-fields).

**Yes, but:**

- **`movements`:** same shape as [`move_card`](mcp-card-tools.md#move_card)'s `movement`. Since 1.3 it carries the `*_uid` keys and holds at most the 200 newest, newest first.
- **`movements_truncated`:** page through all of them with REST `GET /api/v1/boards/{board_id}/cards/{id}/movements/?limit=&offset=`.
- **`activities`:** `imported_from_username` works as on `movements`. Since 1.3, at most the 200 newest.
- **`activities`, `item_text`:** (since 1.3) the checklist item's text on `checklist_item_assigned` and `checklist_item_due_changed` entries, and the custom field's name on `custom_field_changed` entries.
- **`activities`, `item_text` on relations:** (since 1.3) the other card's title on `relation_added` and `relation_removed` entries. The relation as that card reads it is in `to_value` on an added entry and `from_value` on a removed one: `blocks`, `blocked_by` or `relates_to`.
- **`activities`, `item_text` elsewhere:** `null` on other entries and on entries recorded before 1.3.
- **`activities`, `assigned_by`:** (since 1.3) `{username, display_name}` of who assigned the card on an assignee `override_used` entry, `null` otherwise.
- **`activities`, `value_type`:** (since 1.3) `"person"` on a `custom_field_changed` entry whose `from_value` and `to_value` are user ids, `null` otherwise.
- **`activities`, `column_name`:** (since 1.3) the name of the column the override applied to (a move's destination, otherwise the card's own column) on an `override_used` entry, `null` otherwise.
- **`activities_truncated`:** page through all of them with REST `GET /api/v1/boards/{board_id}/cards/{id}/activities/?limit=&offset=`.
- **`comments`:**
    - `body_format` (since 1.3) is `"plain"` or `"markdown"`; inline images in a markdown body are `attachment:<id>` references, never file URLs.
    - `edited_at` (since 1.3) is when the author last edited the comment, `null` if never.
    - `imported_from_username` is `null` except on a comment created by a board import, where it holds the author name the source named and `author` is the user who imported it.
    - Since 1.3, at most the 200 newest, still oldest first.
- **`comments_truncated`:** REST `GET .../comments/?limit=&offset=` returns all of them.

### Resource errors

Resources fail differently from tools. A tool that cannot complete returns a structured `{"error": {"code": ...}}` result (see [Tool errors](mcp.md#tool-errors)); a resource read has no such channel. A failed read (a bad id, or an id on a board the caller cannot access) surfaces as a plain JSON-RPC-level error, with a message like `No Board matches the given query.` or `No Card matches the given query.`

**Watch out:** That message is deliberately identical whether the id does not exist or sits on a board the caller cannot see, for the same IDOR-prevention reason as the `board_not_found`/`card_not_found` tool error codes. The two cases cannot be told apart, by design.

The same "raise, don't return" rule applies to a throttled resource read — see [Throttled resource reads](mcp.md#throttled-resource-reads).
