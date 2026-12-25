# Board events and health over the API

Read a board's change feed and staleness setting changes, and set or recompute its health. For stale and blocked card counts across boards, see [attention counts](board-parents.md#get-apiv1boardsattention-counts).

**Why it matters:** the change feed lets a client catch up after a dropped connection without fetching the whole board again, until its cursor expires.

## `GET /api/v1/boards/{id}/events/`
Board change feed: committed board mutations in ascending `id` order, so a consumer can resume after a dropped WebSocket instead of re-fetching `/full/`. Added in 1.2.

**Query parameters:** `after` (cursor — a feed row `id`, never a WebSocket frame's `event_id`; default `0`) and `limit` (`1`–`500`, default `100`). Both are validated, not clamped; an out-of-range or malformed value returns `400`.

**Response:** `{ "results": [{ id, event, data, actor_id, actor, created_at }, ...], "next_cursor": <int|null>, "next": <int|null>, "held_back": <bool> }`.

- `next_cursor` is the cursor for the following page (pass it as `after`), or `null` when the caller is caught up (or the page is `held_back`, below).
- `next` is a deprecated duplicate with the same value; use `next_cursor`.
- `held_back` (1.3+) is `true` when a write to the board was still committing (or, rarely, when another reader probed at the same instant): the page is empty although newer events may exist, so read again after a short delay with the same `after`.
- `actor` (since 1.2) is the acting user as a nullable nested `BoardUser` object (`id`, `username`, `display_name`, `avatar_url`), alongside the unchanged integer `actor_id`; see [Change Feed](events.md).

**Permissions:** any board role, the same gate as `/full/` and the WebSocket handshake — the feed replays events the caller could already have streamed. `is_moderator` is stripped from `member.*` payloads for roles below `admin`, exactly as the WebSocket consumer strips it — except on the row belonging to the reader themselves, which always carries the field (#1191).

**`410 Gone`:** an event after the cursor that the caller could have read has aged out of the retention window (`BOARD_EVENT_RETENTION_DAYS`, default 30 days) and been pruned. Re-sync via `/full/`, then resume with the body's `next_cursor` as `after` (1.3+).

- A cursor whose own event was pruned, with nothing the caller could have read pruned after it, is not expired (1.3+). See [When a cursor expires](events.md#errors) for the exact rule and for boards not pruned since the upgrade.
- The `detail` text's "newest event id" means a row `id` of this feed, never a WebSocket frame's `event_id`.

```json
{
  "detail": "This cursor can no longer be resumed — events after it may have been pruned by the retention window. Re-sync the board state and resume from the newest event id you see after that.",
  "code": "cursor_expired",
  "resync_url": "https://your-instance.example.com/api/v1/boards/1/full/",
  "next_cursor": 84213
}
```

See [Change Feed](events.md) for the full contract, retention, and the reconnect flow.

## `POST /api/v1/boards/{id}/health-status/`

*(1.3+)* Set or confirm the board's own health status. This is the explicit action behind the editor's **Save** and **Confirm status**: it always records a history row, even when `status` equals the current value (a *reconfirm*, which refreshes `health_status_changed_at`), and it is the only write that stores a note.

A `PATCH`/`PUT` of `health_status` (and a create, or a Django admin edit) records a row only when the value changes, with no note. Board admin only (`403 Forbidden` otherwise; `404 Not Found` for a board you cannot see).

| Field | Type | Description |
|---|---|---|
| `status` | string / null | Required: `"on_track"`, `"at_risk"` or `"off_track"`, or `null` to clear the board's own value (inherit) |
| `note` | string / null | Optional reason, at most 280 characters (`400` if longer) |

**Yes, but:**

- **`status`:** clearing when nothing is set here returns `400` (`{"status": ["Nothing set here to confirm."]}`).
- **`note`:** surrounding whitespace is trimmed, line breaks become spaces, and an empty note is stored as `null`.

**Response `200 OK`:** the board, with the same fields as a `PATCH` response. Sends `board.updated`, like any board edit.

## `POST /api/v1/boards/{id}/health-recompute/`

*(1.3+)* "Recompute now": runs the auto health computation for this board at once, the same code path as the nightly `compute_health_status` job. Takes no body.

- **Who:** board admins and site admins only (`403` for other roles); a non-member gets `404`.
- **Errors:** `409` with `{"detail": "...", "code": "health_auto_disabled"}` when `health_auto_enabled` is `false`, and `429` after 30 calls per user per hour (throttle scope `board_health_recompute`).
- **Effects:** always advances `health_computed_at`. A status change is recorded in the [health history](#get-apiv1boardsidhealth-history) as `kind: "computed"` with no user, and broadcast as `swimlane.updated` (each changed lane) and `board.updated` (board status changed), with no acting user.

`200 OK`:

```json
{"board": {"id": 1, "computed_health_status": "at_risk", "health_computed_at": "2026-11-15T02:00:04Z", "...": "..."}, "swimlanes": [{"id": 4, "computed_health_status": "at_risk", "...": "..."}]}
```

`board` is the board as `GET /boards/{id}/` returns it; `swimlanes` are the board's lanes as `GET .../swimlanes/` returns them. "Today" for overdue is the date in the instance time zone (`INSTANCE_TIMEZONE`, UTC by default; see [Instance time zone](../administration/configuration-features.md#instance-time-zone)), so for a team far from that zone a card can turn overdue a few hours early or late. This endpoint and its fields follow the 1.0+ API stability rules: fields may be added, never removed or retyped.

## `GET /api/v1/boards/{id}/setting-changes/`

*(1.3+; stable)* The board's audited setting changes, newest first, paginated like other lists (query params `offset` and `page_size`, default 50, max 200; response `{count, offset, page_size, results}`). `group` is required and today takes one value, `staleness`: the board default `staleness_threshold_days` and every column's staleness setting.

Any other or a missing `group` is `400` (`invalid_query_param`). Board admins and site admins only: other members get `403`, non-members `404`.

| Field | Type | Description |
|---|---|---|
| `id` | integer | Row id |
| `setting` | string | `staleness_threshold_days`, or `column:<column uid>:staleness` |
| `column_uid` | string or null | The column's uid; `null` for the board default |
| `column_name` | string or null | The column's current name; `null` for the board default or a deleted column |
| `old_value`, `new_value` | string | The value before and after the change |
| `changed_at` | datetime | When the value took effect |
| `changed_by` | object or null | `{id, username, display_name, avatar_url}`; `null` for a removed account or a system change |

**Yes, but:**

- **`old_value`, `new_value`:**
    - A board value is the number of days.
    - A column value is `""` (board default), `"14"` (custom days), `"never"` (never stale) or `"never:14"` (never stale, 14 days kept).

## `GET /api/v1/boards/{id}/health-history/`

*(1.3+, #2242)* The board's own health status changes, newest first, at most 20 per request. When `has_more` is `true`, repeat the request with `?offset=20`, `?offset=40`, and so on to reach older changes (optional; default 0). Any board role (viewer and up) may read; anyone else gets `404 Not Found`.

```json
{
  "results": [
    {"from_status": "on_track", "to_status": "at_risk", "changed_by": {"id": 3, "username": "priya", "display_name": "Priya", "avatar_url": ""}, "changed_at": "2026-11-14T10:00:00Z", "note": "vendor slipped API delivery"}
  ],
  "has_more": false
}
```

A row whose `from_status` equals `to_status` is a reconfirm. A `null` status means "nothing set here" (inherit). `changed_by` is `null` for a removed account or an automatic change.

*(1.3+)* Each row also has `kind` (`manual` for a person's set or confirm, `computed` for an auto health change, which has no user) and `reason` (why a computed change happened, e.g. `"Auto: 1 lane off track (Acme)"`; `null` on manual rows).

`has_more` is `true` when older changes exist. They are kept (they are deleted only with the board) and `offset` pages back to them.

History is never imported or exported. These endpoints and fields follow the 1.0+ API stability rules: fields may be added, never removed or retyped.
