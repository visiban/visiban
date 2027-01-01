# Move groups and read their history

Preview and run a group move, report group health, read group history, and undo a move.

**Why it matters:** a move changes who can reach the group and its boards, so preview it first.

## `GET /api/v1/groups/{id}/move-preview/?parent=<id>|top`

*(1.3+)* Preview what moving the group under `parent` would do to access, before the move.

- **`parent`** is required: a target group id, or `top` for top level.
- **Permission:** group admin only. The target is checked in the same order and with the same `400` answers as [`PATCH parent`](group-crud.md#put-apiv1groupsid--patch-apiv1groupsid), so the preview never reveals more than the move would.
- Read-only and side-effect free.

The result is an **estimate**: the move recomputes everything under its lock and ignores whatever the client saw here.

```json
{
  "new_path": [{"id": 11, "name": "Core services"}],
  "moves": {"groups": 2, "boards": 9, "direct_members": 3},
  "access": {"lost": 4, "gained": 1, "role_changed": 0, "unchanged": 12},
  "cards_assigned_to_losers": 31,
  "unassign_max": 500,
  "subgroups_at_max_depth": 0,
  "links_revoked": {"invite": 1, "share": 2},
  "guard_refusal": null
}
```

| Field | Type | Description |
|---|---|---|
| `new_path` | array | Groups from the root down to the new parent, each `{id, name}` |
| `moves` | object | `groups` (the moved group plus its subgroups), `boards`, and `direct_members` carried along. |
| `access` | object | Counts of people whose role on the moved group changes: `lost`, `gained`, `role_changed` and `unchanged` |
| `cards_assigned_to_losers` | integer | Open assigned cards whose assignee can be assigned on the board now but not after the move |
| `unassign_max` | integer | The most cards `card_assignment: "unassign"` accepts; above it the move answers `400 unassign_over_cap`. |
| `subgroups_at_max_depth` | integer | Subgroups that would sit at the deepest allowed level (6). |
| `links_revoked` | object | `invite` and `share` links the move would revoke. |
| `guard_refusal` | object / null | `{"detail": "<reason>", "code": "group_move_refused"}` when an installed extension would refuse the move; otherwise `null`. |

**Yes, but:**

- **`access`:** a site admin's counts leave out people with all-content access, because no move changes what they can reach. Everyone else gets everyone counted by the role the member lists show. `move-preview/people/` lists the same people, and the counts stored in the group's history always go by the member lists.
- **`cards_assigned_to_losers`:**
    - "cannot be assigned after the move" means no access, or view only.
    - On boards where the caller is a board admin or site admin, this is what `card_assignment: "unassign"` would unassign.
    - On other boards each assignee is judged from the board's member list (owner, board role, group role), like other reader-facing reasons, so the number can differ from what the move unassigns.

| Status | When |
|---|---|
| `400 Bad Request` | `parent` missing or empty (`{"parent": ["This field is required. Use top for top level."]}`); the same `parent` errors as `PATCH` (unknown or not-administered target, cycle, depth); or the group is already there (`{"parent": ["This group is already there."]}`). |
| `401 Unauthorized` | Unauthenticated. |
| `403 Forbidden` | Not a group admin. |
| `404 Not Found` | The caller cannot see the group. |
| `429 Too Many Requests` | Throttle scope `group_move_preview`, 60 per minute per user, shared with `move-preview/people/`. |

## `GET /api/v1/groups/{id}/move-preview/people/?parent=<id>|top&change=lost|gained|role_changed|unchanged`

*(1.3+)* The people behind one count of the preview (the "See who" list).

- **Same as `move-preview/`:** authorization, `parent` rules, errors and throttle.
- **`change`** is required: `lost`, `gained`, `role_changed` or `unchanged` (*1.3+*, the people whose role on the group stays the same).
- Anything else is `400` `{"change": ["Use lost, gained, role_changed or unchanged."]}`, answered only after the caller passes the authorization checks: a caller who may not move the group gets `403`, whatever `change` says.
- Only people the caller already sees are listed (rows of the moved group's roster and the target's roster, both of which the caller administers).
- Paginated with `offset` and `page_size` (default 50, max 200), ordered by display name.

```json
{
  "count": 4,
  "offset": 0,
  "page_size": 50,
  "results": [
    {"id": 3, "username": "priya", "display_name": "Priya", "avatar_url": ""}
  ]
}
```

Each row has the public user fields `id`, `username`, `display_name` and `avatar_url` (no email).

## `POST /api/v1/groups/{id}/move/`

*(1.3+)* Move the group under another group or to top level, through the same writer as `PATCH parent`, after the user confirms the preview.

- **Permission:** group admin, plus the same authority, target and structure rules as [`PATCH parent`](group-crud.md#put-apiv1groupsid--patch-apiv1groupsid).
- The access diff is recomputed under the lock.
- Recorded in History with its undo window; broadcasts `group.updated`.

| Field | Type | Required | Description |
|---|---|---|---|
| `parent` | integer / null | Yes | New parent group id, or `null` for top level. Omitting it is `400`. |
| `card_assignment` | string | No | `"keep_flag"` (default) leaves cards with people who lose access, flagged for reassignment; `"unassign"` unassigns them now. |

**Response `200 OK`:**

```json
{
  "group": {"id": 18, "name": "Payments", "parent": 11},
  "history_entry_id": 412,
  "undo_expires_at": "2026-12-12T17:48:13Z",
  "cards_unassigned": 0
}
```

`group` is the full group object, as `GET /groups/{id}/` returns it (other fields omitted above).

- `history_entry_id` is the History row to pass to [undo](#post-apiv1groupsidhistoryentry_idundo).
- `undo_expires_at` is when the undo window closes (10 seconds after the move; the server accepts 5 more seconds of grace).
- `cards_unassigned` is the number of cards unassigned, `0` for `keep_flag`.

| Status | When |
|---|---|
| `400 Bad Request` | `parent` missing; `parent` names an unknown or not-administered group, the group itself or a subgroup, or would exceed 6 levels (same body as `PATCH parent`); `{"parent": ["This group is already there."]}`; invalid `card_assignment`. |
| `400 Bad Request` | `{"detail": "...", "code": "unassign_over_cap", "count": 612, "max": 500}` |
| `401 Unauthorized` | Unauthenticated. |
| `403 Forbidden` | Not a group admin, or no authority over the group's place in the tree. |
| `403 Forbidden` | `{"detail": "<reason>", "code": "group_move_refused"}` — an installed extension refused the move; nothing is saved. |
| `404 Not Found` | The caller cannot see the group. |

**Yes, but:**

- **`unassign_over_cap`:**
    - Returned for `card_assignment: "unassign"` with more cards than the cap. Nothing is saved.
    - The cap applies to the cards the move would unassign, and the web dialog leaves that comparison to the server.
    - `count` (also quoted in `detail`) follows what the caller can see, as in `cards_assigned_to_losers` on the preview.

## `POST /api/v1/groups/{id}/health-status/`

*(1.3+)* Set or confirm the group's own health status. This is the explicit action behind the editor's **Save** and **Confirm status**:

- It always records a history row, even when `status` equals the current value (a *reconfirm*, which refreshes `health_status_changed_at`).
- It is the only write that stores a note. A `PATCH`/`PUT` of `health_status` (and a create, or a Django admin edit) records a row only when the value changes, with no note.
- Group admin only (`403 Forbidden` otherwise; `404 Not Found` for a group you cannot see).

| Field | Type | Description |
|---|---|---|
| `status` | string / null | Required. `"on_track"`, `"at_risk"` or `"off_track"`, or `null` |
| `note` | string / null | Optional. The reason, at most 280 characters |

**Yes, but:**

- **`status`:**
    - `null` clears the group's own value (inherit).
    - Clearing when nothing is set here returns `400` (`{"status": ["Nothing set here to confirm."]}`).
- **`note`:**
    - A longer note returns `400`.
    - Surrounding whitespace is trimmed, line breaks become spaces, and an empty note is stored as `null`.

**Response `200 OK`:** the group, with the same fields as a `PATCH` response. Sends `group.updated`, like any group edit.

## `GET /api/v1/groups/{id}/health-history/`

*(1.3+)* The group's own health status changes, newest first, at most 20 per request.

- **Older changes:** when `has_more` is `true`, repeat the request with `?offset=20`, `?offset=40`, and so on (optional; default 0).
- **Access:** you need access to the group itself (a membership in it or a group above it). A group you see only on the path to one of yours (`navigation_only`), or one you cannot see, answers `404 Not Found`.

```json
{
  "results": [
    {"from_status": "on_track", "to_status": "at_risk", "changed_by": {"id": 3, "username": "priya", "display_name": "Priya", "avatar_url": ""}, "changed_at": "2026-11-14T10:00:00Z", "note": "vendor slipped API delivery", "kind": "manual", "reason": null}
  ],
  "has_more": false
}
```

A row whose `from_status` equals `to_status` is a reconfirm.

- A `null` status means "nothing set here" (inherit).
- `changed_by` is `null` for a removed account or an automatic change.
- Each row also has `kind` and `reason`, the same fields as the [board health history](boards.md#get-apiv1boardsidhealth-history). A group's status is never calculated, so a group row is always `kind: "manual"` with `reason: null`.

`has_more` is `true` when older changes exist; they are kept (they are deleted only with the group) and `offset` pages back to them.

History is never imported or exported. These endpoints and fields follow the 1.0+ API stability rules: fields may be added, never removed or retyped.

## `GET /api/v1/groups/{id}/history/`

*(1.3+)* The group's History, newest first, 50 rows per page.

- **Permission:** group admins only. `403 Forbidden` for any other member, `404 Not Found` for a group you cannot see, `401 Unauthorized` when unauthenticated.
- **Paging:** optional query parameter `offset` (default 0); when `has_more` is `true`, repeat the request with `?offset=50`, `?offset=100`, and so on.
- **Contents:** moves of this group and of groups moved into or out of it, plus member role changes. Rows are immutable.

```json
{
  "results": [
    {
      "id": 412,
      "event": "group.moved",
      "created_at": "2026-12-12T17:48:03Z",
      "source": "api",
      "actor": {"id": 3, "username": "priya", "display_name": "Priya", "avatar_url": ""},
      "group": {"id": 18, "name": "Payments", "visible": true},
      "from_parent": {"id": 7, "name": "Platform", "visible": true},
      "to_parent": {"id": 11, "name": "Core services", "visible": true},
      "subject_user": null,
      "from_role": null,
      "to_role": null,
      "groups_moved": 2,
      "boards_moved": 9,
      "access_lost": 4,
      "access_gained": 1,
      "access_changed": 0,
      "cards_affected": 31,
      "card_assignment": "keep_flag",
      "undoes": null,
      "undone_at": null,
      "undo_deadline": "2026-12-12T17:48:13Z"
    }
  ],
  "has_more": false
}
```

| Field | Type | Description |
|---|---|---|
| `id` | integer | History row id. Use it in the undo path. |
| `event` | string | Closed set: `group.moved` or `group.role_changed`. |
| `created_at` | string | ISO 8601 timestamp. |
| `source` | string | What made the change (for example `api`). |
| `actor` | object / null | User who made the change; `null` for a system change or a removed account. |
| `group` | object | The group the row is about (a group reference, below). |
| `from_parent`, `to_parent` | object / null | Group references for a move: the parent before and after |
| `subject_user` | object / null | The member whose role changed (`group.role_changed`); otherwise `null`. |
| `from_role`, `to_role` | string / null | Role before and after (`group.role_changed`); otherwise `null`. |
| `groups_moved`, `boards_moved` | integer / null | Counts carried along by a move. |
| `access_lost`, `access_gained`, `access_changed` | integer / null | Members whose access to the moved subtree was lost, gained, or changed by a move |
| `cards_affected` | integer / null | Cards affected by a move made through `POST /groups/{id}/move/` |
| `card_assignment` | string / null | How card assignments were handled for a move: `keep_flag` or `unassign` (from `POST move/`); `null` for `PATCH parent` and on a row created by an undo. |
| `undoes` | integer / null | For a row created by an undo, the id of the move it reverted; otherwise `null`. |
| `undone_at` | string / null | When this move was undone, or `null`. |
| `undo_deadline` | string / null | When the requesting user's undo window closes (10 seconds after the move). |

**Yes, but:**

- **`from_parent`, `to_parent`:** `null` means top level (no parent). The field is also `null` on `group.role_changed` rows.
- **`access_lost`, `access_gained`, `access_changed`:** filled for moves made through `POST /groups/{id}/move/`; `null` for a move made through `PATCH parent` and on a row created by an undo.
- **`cards_affected`:**
    - With `unassign`, the cards unassigned.
    - With `keep_flag`, the cards whose assignee can no longer be assigned, judged from board member lists, since every group admin reads the same row.
    - `null` for `PATCH parent`.
    - On a row created by an undo (`undoes` set), the cards restored to their previous assignee when the undone move used `unassign`, otherwise `null`.
- **`undo_deadline`:**
    - `null` unless you made this move, it has not been undone, it is still the group's latest move, and you could also move the group back.
    - The server accepts a further 5 seconds of grace.

A group reference is `{"id": 18, "name": "Payments", "visible": true}`. When the requesting user may not see that group, or it was deleted, it is `{"id": null, "name": null, "visible": false}`; no name is ever returned for a group the viewer cannot see.

## `POST /api/v1/groups/{id}/history/{entry_id}/undo/`

*(1.3+)* Undo a move of this group by moving it back to its previous parent (or to top level). No request body.

**Who and when:**

- Group admins only, and only the person who made the move.
- Within 10 seconds of the move (plus a 5 second server grace).
- Only while it is still the group's latest move.

**The undo is a new move**, authorized and guarded like any other, and records its own History row. Being the group's latest move, it can itself be undone by the same person within its own window.

**Unassigned cards.** When the move unassigned cards (`card_assignment: "unassign"`), each card that is still unassigned and not archived, and whose previous assignee is assignable on its board again, is reassigned to them as an ordinary card update:

- a `card.updated` event, a webhook and an activity row
- no "You were assigned" notification

A move made with `POST /groups/{id}/move/` and `card_assignment: "unassign"` records the unassignments, so its undo restores those cards.

**Response `201 Created`:** the new History row, in the shape above (its `undoes` is `entry_id`). When the undone move unassigned cards, `cards_affected` is the number restored; cards skipped by a re-check are not counted. Undoing an undo moves the group back and does not unassign cards the first undo restored.

| Status | `code` | When |
|---|---|---|
| `403 Forbidden` | `undo_not_actor` | Someone other than the move's actor tried to undo it. |
| `403 Forbidden` | `group_move_refused` | An installed move guard refused the move back; `detail` gives its reason |
| `403 Forbidden` | none | Not a group admin. |
| `404 Not Found` | none | The group is not visible to you, or `entry_id` is not a `group.moved` row of this group. |
| `409 Conflict` | `undo_expired` | The undo window (and grace) has passed. |
| `409 Conflict` | `undo_superseded` | A later move of this group exists. |
| `409 Conflict` | `undo_used` | This move was already undone. Consumed once, including under concurrent requests. |
| `409 Conflict` | `undo_parent_gone` | The group it was moved from no longer exists. |

**Yes, but:**

- **`group_move_refused`:** losing admin rights on the old parent is a `400` on `parent` instead, as for any move.

The `403` and `409` bodies listed with a `code` are `{"detail": "...", "code": "undo_expired"}`. Unauthenticated requests get `401 Unauthorized`.
