# List and create boards in a group

List the boards that live in a group.

## Boards

**Watch out:** a board the caller cannot open is not listed, and the unpaged list returns every listed board in one array; prefer `boards/paged/`.

### `GET /api/v1/groups/{id}/boards/`
List boards in this group. Requires group membership.

A board is listed only when the caller's role on it resolves the same way as for board detail; a board the caller cannot open is not listed.

Pass `?expand=group` to populate `group_detail` on each board (see [Expanding foreign-key fields](index.md#expanding-foreign-key-fields)). *(1.2+)* The ancestor chain is resolved with one bulk fetch, so the query count does not grow with the number of boards.

Returns every listed board as one array. In a flat organization with every board in one group that is every board, so use [`boards/paged/`](#get-apiv1groupsidboardspaged) for bounded pages.

### `GET /api/v1/groups/{id}/boards/paged/`

> **Added in 1.3**

The same boards as `GET /api/v1/groups/{id}/boards/`, with the same access rule, per-board payload and `?expand=group` support, returned in pages. Ordered by board `id`, oldest first: editing a board does not move it, and a board created in the group is added at the end. A board moved into the group or newly made visible can insert an earlier row; a deletion, a move out, or lost access can skip one.

**Query parameters**

| Param | Notes |
|---|---|
| `offset` | Zero-based row offset (default `0`). An invalid or negative value is treated as `0`. |
| `page_size` | Rows per page (default `50`, max `200`) |

**Yes, but:**

- **`page_size`:** an invalid, zero or negative value uses the default; a larger value is capped at `200`.

**Response** — `{count, offset, page_size, results}`, the standard [paginated envelope](index.md#pagination).

### `POST /api/v1/groups/{id}/boards/`

Create a board in this group. Requires group admin.

Boards created here inherit the group's `shared_labels` and `allowed_priorities` automatically. The seeded `allowed_priorities` value is deprecated and not enforced on cards (see [Field Enforcement](../architecture/field-enforcement.md)).

> **Added in 1.2**

A create that arrives while the group is being deleted waits for the delete to finish and then answers `404`, with nothing written.

**Request**

| Field | Required | Notes |
|---|---|---|
| `name` | Yes | Board display name |
| `description` | No | Optional free-text description |
| `template` | No | Template slug to pre-populate columns. Default: `simple_kanban` |
| `swimlane_name` | No | Label for the swimlane axis (e.g. `"Customer"`, `"Team"`) |

**Yes, but:**

- **`template`:**
    - Valid values match those from `GET /api/v1/boards/templates/` (e.g. `simple_kanban`, `sales_pipeline`, `customer_support`).
    - Omitting the field (or sending `""`/`null`) uses the default. A non-blank slug that doesn't match an active template returns `400 {"code": "unknown_template", "detail": "..."}`, the same validation and error shape as `POST /api/v1/boards/`.
- **`swimlane_name`:** defaults to `"General"`; truncated to 255 characters.
- **`example_cards`:** *(1.3+)* `true` adds [example cards](board-crud.md#example-cards) to the new board; default `false`.

Since 1.2, a body that is not a JSON object, or a non-string `swimlane_name`, returns `400 Bad Request` (a non-string `swimlane_name`, and a numeric or boolean body, returned `500` before).

The body is validated by the same serializer as [`POST /api/v1/boards/`](boards.md#post-apiv1boards), so every writable board field is accepted here, not just the four above. All are optional and take the same defaults and validation as on the board page: `staleness_threshold_days`, `stale_warning_pct`, `allowed_priorities`, `enforce_wip_limits`, `enforce_wip_hard`, `enforce_weight_limits`, `export_min_role`, `card_density`, `show_wip_at_limit`, `always_show_column_rules` (1.3+), `allow_assignee_override` (1.3+), `show_row_chip_field_names`, `health_status` (1.3+) and `default_preset` (1.3+) (field table under [`GET /api/v1/boards/{id}/`](boards.md#get-apiv1boardsid)). A supplied `allowed_priorities` is overwritten by the group's own list when that list differs from the default four priorities.

The board always lands in the group in the URL. A `group` key in the body is ignored, not validated and not an error, so a client that echoes a board object back does not get a `400`. To put the board somewhere else, create it with `POST /api/v1/boards/` and a `group`, or use [`POST /api/v1/boards/{id}/move-group/`](boards.md#post-apiv1boardsidmove-group).

**Response** `201 Created` with the board object, in the same shape as `GET /api/v1/boards/{id}/`.

- The caller becomes the board's owner and an `admin` member.
- The board starts with the template's columns and one swimlane.
- `group_detail` is `null` (it is only populated with `?expand=group`).
- `allowed_priorities` is `[]` unless the request supplied a list or the group defines its own.

Example:

```json
{
  "id": 42,
  "uid": "3a9f1c2d7e4b8a05",
  "name": "Q3 Roadmap",
  "description": "",
  "owner": { "id": 7, "username": "maya", "display_name": "Maya", "avatar_url": "" },
  "group": 5,
  "group_name": "Platform",
  "group_detail": null,
  "member_count": 1,
  "card_count": 0,
  "archived_card_count": 0,
  "stage_counts": [
    { "uid": "8c41e0a9d2f35b76", "name": "Backlog", "color": "#6B7280", "card_count": 0, "wip_limit": null },
    { "uid": "e17b3f02c9a4d658", "name": "To Do", "color": "#3B82F6", "card_count": 0, "wip_limit": null },
    { "uid": "4d9a6c1e0b7f2385", "name": "Doing", "color": "#F59E0B", "card_count": 0, "wip_limit": null },
    { "uid": "b25f8e7a01c3d964", "name": "Review", "color": "#8B5CF6", "card_count": 0, "wip_limit": null },
    { "uid": "0f6d3b9c4a8e1275", "name": "Done", "color": "#10B981", "card_count": 0, "wip_limit": null }
  ],
  "staleness_threshold_days": 7,
  "stale_warning_pct": 50,
  "allowed_priorities": [],
  "enforce_wip_limits": true,
  "enforce_wip_hard": false,
  "enforce_weight_limits": true,
  "export_min_role": "viewer",
  "card_density": "comfortable",
  "show_wip_at_limit": false,
  "show_row_chip_field_names": true,
  "per_swimlane_field_order": false,
  "is_starred": false,
  "created_at": "2026-10-31T14:02:11Z",
  "updated_at": "2026-10-31T14:02:11Z",
  "last_activity_at": "2026-10-31T14:02:11Z"
}
```

**Errors**

| Status | Body | Condition |
|---|---|---|
| `400 Bad Request` | Field-keyed, for example `{"name": ["This field is required."]}` | Missing `name`, or any field fails validation |
| `400 Bad Request` | `{"code": "unknown_template", "detail": "..."}` | `template` is a non-blank value that matches no active template |
| `401 Unauthorized` | `{"detail": "..."}` | No valid credentials |
| `403 Forbidden` | `{"detail": "You must be a group member to perform this action."}` | The caller reaches the group only through a descendant subgroup |
| `403 Forbidden` | `{"detail": "You must be a group admin to perform this action."}` | The caller can see the group but is not an admin of it or of an ancestor group |
| `403 Forbidden` | `{"detail": "You must change your password before continuing."}` or `{"detail": "You must choose a new username before continuing."}` (no `code`) | The account has a forced password or username change pending (see [Common errors](authentication.md#common-errors)) |
| `403 Forbidden` | `{"detail": "This token is missing the required scope: <scope>."}` | The request used a scoped personal access token that lacks the scope needed for a write (see [Scopes](authentication.md#scopes)) |
| `404 Not Found` | `{"detail": "Not found."}` | The group does not exist, the caller cannot see it, or it is being deleted |
| `429 Too Many Requests` | `{"detail": "Request was throttled. ..."}`, `Retry-After` header | The caller's per-user API budget is spent (`user` scope, see [Rate limits](index.md#rate-limits)) |

Limits and exceptions:

- **`400`, validation:** an `export_min_role` or `card_density` outside its allowed values is one example. A body that is not a JSON object, or a non-string `swimlane_name`, also answers `400` (1.2+).
- **`403`, not a group member:** such a caller sees the group as [navigation-only](group-crud.md#ancestor-groups-navigation-only): they are not a member of it or of an ancestor. This is checked before the admin rule.

### `GET /api/v1/groups/{id}/descendant-boards/`
List all boards in this group and all of its descendant subgroups that the requesting user can access. This answers "what boards live anywhere inside this group subtree?" — including boards in deeply nested subgroups. Requires group membership.

A board is listed only when the caller's role on it resolves the same way as for board detail; a board the caller cannot open is not listed. The same rule applies to `GET /api/v1/groups/{id}/boards/` and the paged variant.

**Response** — array of board summary objects (same shape as `GET /api/v1/groups/{id}/boards/`). Each board's `group_detail` is always populated with a `GroupBrief` payload including the `ancestors` chain, so callers can render a full relative breadcrumb without an extra request. `ancestors` is root-first and does **not** include the board's direct parent group — that name is in `group_name`.

**Errors:** `404 Not Found` if the group does not exist or the caller cannot see it; `403 Forbidden` if the caller sees the group only as [navigation-only](group-crud.md#ancestor-groups-navigation-only) (a member of a descendant subgroup, not of this group or an ancestor).

This endpoint is never paginated: it returns the whole subtree in one array, and `offset` / `page_size` in the query string are ignored. For a root group in a large organization that can be every board the caller can see; use the paged variant below to fetch it in bounded pages.

### `GET /api/v1/groups/{id}/descendant-boards/paged/`

> **Added in 1.2**

The same boards as `GET /api/v1/groups/{id}/descendant-boards/`, with the same access rules and the same per-board payload (including `group_detail.ancestors`), returned in pages. Requires group membership. A board is listed only when the caller's role on it resolves the same way as for board detail.

**Query parameters**

| Param | Notes |
|---|---|
| `offset` | Zero-based row offset (default `0`). An invalid or negative value is treated as `0`. |
| `page_size` | Rows per page (default `50`, max `200`) |

**Yes, but:**

- **`page_size`:** an invalid, zero or negative value uses the default; a larger value is capped at `200`.

Boards are ordered by `id`, oldest first. Editing a board in place (its name, description or settings) does not change its position, and a board created in the subtree during a walk is added at the end. Neither moves the boards already returned.

Other changes during a walk do shift the window, as with every offset-paginated endpoint:

- **Rows added before the current offset:** a board moved into the subtree (a `PATCH` of its `group`, or `POST /api/v1/boards/{id}/move-group/`), a subgroup re-parented into the subtree, or a newly granted membership that makes more of the subtree visible. These can insert earlier rows, so a board already returned can appear again on the next page.
- **Rows removed before the current offset:** a board deleted or moved out of the subtree, or access removed. These shift later rows back, so the next page can skip a board.

A client that needs an exact snapshot should de-duplicate by `id`, and re-read from `offset=0` if `count` changes between pages.

**Response** — the standard `{count, offset, page_size, results}` envelope (the same shape as every other paginated endpoint), where `results` is an array of board objects:

```json
{
  "count": 137,
  "offset": 50,
  "page_size": 50,
  "results": [
    {"id": 412, "name": "Q3 Roadmap", "group": 7, "group_name": "Platform", "group_detail": {"id": 7, "name": "Platform", "ancestors": [{"id": 1, "name": "Engineering"}]}, "...": "..."}
  ]
}
```

Fetch the next page with `offset + page_size` until it reaches `count`.

**Errors:** the same as `GET /api/v1/groups/{id}/descendant-boards/`: `404 Not Found` if the group does not exist or the caller cannot see it; `403 Forbidden` for a navigation-only caller.
