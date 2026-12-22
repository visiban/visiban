# Organize boards into groups and subgroups

Create a group with `POST /api/v1/groups/` and a `name`; list the groups you can reach with `GET /api/v1/groups/`.

```bash
curl -X POST -H "Authorization: Token $TOKEN" -H "Content-Type: application/json" \
  -d '{"name": "Engineering"}' http://localhost:8000/api/v1/groups/
```

**Why it matters:** group access decides which boards a user sees, and the default member role no longer has any effect.

**By the numbers:** `GET /api/v1/groups/` is paginated: `?offset` defaults to `0`, `?page_size` defaults to `50` (max `200`). Subgroups nest at most 6 levels deep.

**Yes, but:** the list can include groups you have no access to, returned navigation-only with their fields withheld. See [Ancestor groups](#ancestor-groups-navigation-only).

**Go deeper:** [Members](#members), [Boards](#boards), [Invite links](#invite-links), [Shared labels](#group-shared-labels), [Board defaults](#board-defaults), [Join](#join-public).

**The big picture:** groups organize boards into a hierarchy — subgroups, shared members, shared labels, and board defaults. Shared labels are copied onto boards created in the group. `allowed_priorities` is also copied but is deprecated and not enforced ([#1429](https://gitlab.com/visiban/visiban/-/issues/1429)), and the default member role is deprecated and has no effect ([#1430](https://gitlab.com/visiban/visiban/-/issues/1430)).

## Groups

List, create, update, and delete groups and their hierarchy.

**Why it matters:** a group is the unit of shared access, so every other section here hangs off a group `id`.

### `GET /api/v1/groups/`
**Response** — the standard [paginated envelope](index.md#pagination) `{ "count", "offset", "page_size", "results": [ ...groups ] }`. It accepts `?offset` (default `0`) and `?page_size` (default `50`, max `200`); read the groups from `results`, not from the top level.

**Ordering.** `?ordering=<field>` sorts the list; prefix `-` for descending (see [Ordering](index.md#ordering)).

- **Accepted fields:** `id`, `name`, `description`, `owner`, `parent`, `created_at`, `default_board_member_role`, `allowed_priorities`, `labels`, `health_status`, `health_status_changed_at`, `health_status_changed_by`, `health_status_note`, `health_review_days`.
- Sorting by `labels` repeats a group once per group label; it is kept only for backward compatibility.
- Any other value is ignored and the default order applies.

List all groups accessible to the current user: groups they belong to, their subgroups, and the ancestors of those groups (so a client can render the path to a subgroup).

**Which memberships count.** *(1.2+)* Only a membership with one of the four roles (`admin`, `member`, `collaborator`, `viewer`) counts.

- A stored membership with any other role value (one no API accepts, written by a direct database edit or an older import) grants no group access, lists no group, and does not admit the user to the [group channel](websockets.md#group-channel-since-11), the same as it grants no board role.
- Owning a group without such a membership does not list it either; every owner holds an `admin` membership, see [Members](#members).

**Navigation-only groups.** A group the user has no access to itself (no membership in it or in one of its ancestors) can be returned only so navigation (tree, breadcrumbs) keeps working, typically an ancestor of one of their groups. It is returned navigation-only, with its fields withheld (see [Ancestor groups](#ancestor-groups-navigation-only)). Each such row has:

- `navigation_only: true` and `description: ""`
- `member_count`, `board_count` and `subgroup_count` of `0`
- empty `shared_labels` and `allowed_priorities`

For example, a user whose only membership is the subgroup `Platform` receives its parent like this (shown as a full response):

```json
{
  "count": 1,
  "offset": 0,
  "page_size": 50,
  "results": [
    {
      "id": 1,
      "name": "Engineering",
      "description": "",
      "owner": { "id": 3, "username": "maya", "display_name": "Maya", "avatar_url": "" },
      "parent": null,
      "parent_name": null,
      "member_count": 0,
      "board_count": 0,
      "subgroup_count": 0,
      "custom_direct_count": 0,
      "created_at": "2026-01-05T09:00:00Z",
      "default_board_member_role": "member",
      "allowed_priorities": [],
      "shared_labels": [],
      "is_starred": false,
      "navigation_only": true,
      "can_place_boards": false,
      "current_user_role": null,
      "current_user_role_source": null
    }
  ]
}
```

!!! note "Response shape differs from `GET /api/v1/groups/{id}/`"
    The list endpoint uses a leaner `GroupSerializer` that **omits** `ancestors`; only the single-object retrieve (`GET /api/v1/groups/{id}/`) returns it, so reading `entry.ancestors` from the list gives `undefined`. Fetch the single group for the ancestor chain.

### `POST /api/v1/groups/`
Create a group.

- Any authenticated user may create a top-level group.
- Creating a subgroup requires admin of the parent (directly or through an ancestor group).
- An unknown `parent` id and a parent the caller does not administer return the same `400 Bad Request`: `{"parent": ["Select a parent group you administer."]}`, the same body `PATCH` uses.

**Depth limit.** *(1.2+)* A subgroup that would sit more than 6 levels deep is refused with `400 Bad Request`: `{"parent": ["Groups can be nested at most 6 levels deep."]}`, the same limit and message a `PATCH` parent change uses.

A parent exactly 5 levels deep accepts a new subgroup (level 6); a parent 6 levels deep does not. Existing deeper trees are not changed.

> **Added in 1.2**

**Watch out:** A subgroup create and a delete of its parent (or an ancestor of it) do not overlap:

- A create that arrives while the delete is in progress waits for it to finish, then answers the same `400` as for an unknown `parent`, with nothing created.
- A delete that arrives while the create is in flight waits for it, then deletes the new subgroup with the rest of the tree.

**Request**
```json
{ "name": "Engineering", "description": "Backend and frontend teams.", "parent": 1 }
```

| Field | Required | Notes |
|---|---|---|
| `name` | Yes | Display name |
| `description` | No | Optional free-text summary |
| `parent` | No | Parent group ID; omit for a top-level group |

### `GET /api/v1/groups/{id}/`
Get group details.

**Response fields:**

| Field | Type | Description |
|---|---|---|
| `id` | integer | Group ID |
| `name` | string | Display name |
| `description` | string | Optional free-text summary. Empty string if not set. |
| `parent` | integer\|null | Parent group ID, or `null` for top-level groups |
| `parent_name` | string\|null | Parent group display name (convenience field), or `null` |
| `owner` | object | `{ "id", "username", "display_name", "avatar_url" }` |
| `member_count` | integer | Total number of direct members (does not include inherited) |
| `member_preview` | array | *(1.3+)* Up to the first five direct members by join date, each `{ "id", "username", "display_name", "avatar_url" }` |
| `custom_direct_count` | integer | *(1.3+)* How many direct memberships on this group raise a person above the role they inherit from their nearest ancestor membership |
| `board_count` | integer | Number of boards directly in this group |
| `subgroup_count` | integer | Number of direct subgroups |
| `is_starred` | boolean | Whether the requesting user has starred this group |
| `shared_labels` | array | Labels shared across all boards in this group |
| `default_board_member_role` | string | **Deprecated.** Has no effect |
| `allowed_priorities` | array | **Deprecated.** Advisory only |
| `ancestors` | array | Ordered list of ancestor groups from root to immediate parent |
| `created_at` | string | ISO 8601 timestamp |
| `navigation_only` | boolean | *(1.2+)* `true` when the requesting user has no access to this group itself |
| `can_place_boards` | boolean | *(1.2+)* `true` when the requesting user may place a board in this group |
| `managed_by` | string\|null | *(1.3+)* Plain-text label of the directory that manages this group |
| `current_user_role` | string\|null | *(1.3+)* The requesting user's role from the nearest membership in this group or one of its ancestors |
| `current_user_role_source` | object\|null | *(1.3+)* `{ "id", "name" }` of the ancestor group holding the membership behind `current_user_role` |
| `health_status` | string\|null | *(1.3+)* The group's own health status: `"on_track"`, `"at_risk"` or `"off_track"`, or `null` to inherit |
| `effective_health_status` | string\|null | *(1.3+)* `health_status` when set, otherwise the nearest ancestor's |
| `health_status_source` | object\|null | *(1.3+)* `{ "id", "name", "changed_at", "changed_by", "note" }` of the ancestor group that supplies `effective_health_status` |
| `health_status_changed_at` | string / null | When the group's own `health_status` was last set or confirmed (ISO 8601) |
| `health_status_changed_by` | object / null | Who last set or confirmed it, as `{ "id", "username", "display_name", "avatar_url" }` |
| `health_status_note` | string / null | The note given with the last set or confirm |
| `health_review_days` | integer / null | *(1.3+)* "Review status every N days": `1` to `365`, or `null` for off |
| `health_review_due_at` | string / null | *(1.3+)* When the status shown is due for review (ISO 8601) |

**Yes, but:**

- **`member_preview`:**
    - Read-only, and carries no email. Use `member_count` for the total.
    - Fetched in two bounded queries for the whole list, however many groups it holds.
- **`custom_direct_count`:**
    - Read-only. `0` means the group inherits its access; a direct row that repeats or lowers an inherited role does not count.
    - `0` on a navigation-only group.
- **`default_board_member_role`:**
    - Returned for navigation-only groups as well (see [Ancestor groups](#ancestor-groups-navigation-only)).
    - Kept only for API compatibility and marked `deprecated: true` in the OpenAPI schema.
    - Stored but not read by any code path; group members' board access comes from their group role (scaffold, see [Field Enforcement](../architecture/field-enforcement.md)).
- **`allowed_priorities`:**
    - Kept only for API compatibility and marked `deprecated: true` in the OpenAPI schema.
    - Still accepted and returned unchanged, and removed only in a future major release.
    - Copied onto a board's `allowed_priorities` when the board is created through `POST /groups/{id}/boards/`. It does not restrict card priorities, because the board-level field is deprecated and not enforced either.
    - Duplicate entries are silently de-duplicated (order of first occurrence is kept). A submitted list longer than 100 entries is rejected with `400 Bad Request`.
- **`ancestors`:**
    - Each entry is `{ "id": 1, "name": "Acme Corp" }`. Empty for top-level groups.
    - **Only present on this single-object retrieve endpoint.** The list endpoint (`GET /api/v1/groups/`) omits `ancestors`.
- **`navigation_only`:** such a group is returned only so navigation (tree, breadcrumbs) keeps working, and its fields are withheld. See [Ancestor groups](#ancestor-groups-navigation-only).
- **`can_place_boards`:** placing covers three things: create one through [`POST /groups/{id}/boards/`](#post-apiv1groupsidboards), move one in with `POST /boards/{id}/move-group/`, or import one into it. See [Board placement](#board-placement-can_place_boards).
- **`managed_by`:**
    - Read-only, display only. At most 64 characters, for example `"Okta"`. Render it as plain text.
    - Supplied by an installed extension that keeps groups in sync with a directory. `null` when nothing manages the group, which is always the case without such an extension.
    - `null` for [navigation-only](#ancestor-groups-navigation-only) groups.
    - Returned on every group payload (list, retrieve, `/subgroups/`, create, update, `board-defaults`, `transfer-ownership`, the invite join response and the `group.created` / `group.updated` events).
- **`current_user_role`:**
    - Read-only, display only. Boards in the group inherit this role; ancestors are searched within the capped walk.
    - The value is `"admin"`, `"member"`, `"collaborator"`, `"viewer"`, or `"site_admin"` for a user with access to all content.
    - `null` with no membership, and always `null` on a navigation-only group.
    - It is the nearest role, not admin eligibility. Use `can_place_boards` to decide whether the user may administer the group. See [Current user role](#current-user-role-current_user_role).
- **`current_user_role_source`:** read-only. `null` when the membership is on this group, for `site_admin`, when there is no membership, and on a navigation-only group.
- **`health_status`:**
    - `null` (the default) inherits from the nearest ancestor group that sets one.
    - Writable by a group admin; any other value returns `400 Bad Request`. See [Health Status](../features/health-status.md).
- **`effective_health_status`:**
    - Read-only. It takes the `health_status` of the nearest ancestor that sets one (at most six groups up), otherwise `null`.
    - Computed on every read, so a change to a group applies at once to every subgroup and board below it that does not set its own value.
- **`health_status_source`:**
    - Read-only. `null` when `health_status` is set on this group or nothing applies.
    - `changed_at` is when that group's own status was last set, or `null`.
    - `changed_by` and `note` are always `null` on group payloads. The setter and note of an inherited status are sent only on a single-board read, see [`health_status_source` on boards](boards.md#get-apiv1boardsid).
- **`health_status_changed_at`:** read-only. `null` if never recorded (including a status set before 1.3's history existed). Added in 1.3.
- **`health_status_changed_by`:** read-only, in the `owner` shape. `null` for a removed account, an automatic change or no recorded change. Added in 1.3.
- **`health_status_note`:** read-only. At most 280 characters, or `null`. Added in 1.3.
- **`health_review_days`:**
    - The default is `null`. Writable by a group admin; `0`, `366` or a non-integer returns `400 Bad Request`.
    - Applies to the group's own status and to the status its subgroups and boards inherit from it. Added in 1.3.
- **`health_review_due_at`:**
    - Read-only. It is `health_status_changed_at` + `health_review_days` when the group sets its own status, or the source group's `changed_at` + that group's `health_review_days` when inherited.
    - `null` when that setting is off, nothing applies, or the change time was never recorded. A confirm (`POST .../health-status/` with the same value) moves it forward. Added in 1.3.

The health fields are returned on every group payload (list, retrieve, `/subgroups/`, create, update, `board-defaults`, `transfer-ownership`, the invite join response and the `group.created` / `group.updated` events).

Changing a group's `health_status` or `health_review_days` sends `group.updated` on that group's channel only.

*(1.3, v1 limit)* It sends nothing to the channels of its subgroups or of the boards below it, even though their `effective_health_status` or `health_review_due_at` changes:

- A client showing one of them sees the new value on its next read.
- In the web client an open subgroup page shows it after a reload.
- An open board page shows it after a reload or a reconnect, which refetches the whole board.

#### Board placement (`can_place_boards`)

> **Added in 1.2**

Placing a board in a group requires the group admin role on that group or on one of its ancestors (within the 6-level walk), or access to all content.

`can_place_boards` reports that rule for the requesting user, computed with the same check the server applies to those writes, so a client can disable groups it would refuse instead of waiting for a `403`.

- It is returned on every REST response that carries a group object (list, retrieve, `/subgroups/`, create, update, `board-defaults`, `transfer-ownership`, and the invite join response).
- The list computes it for every row with one query.
- A navigation-only group is always `false`.

For example, a member of `Engineering` who administers only its subgroup `Platform` receives:

```json
[
  { "id": 1, "name": "Engineering", "parent": null, "navigation_only": false, "can_place_boards": false },
  { "id": 2, "name": "Platform", "parent": 1, "navigation_only": false, "can_place_boards": true }
]
```

(Other fields omitted.) The value describes the requesting user, so it is REST-only: `group.*` WebSocket event payloads do not carry `can_place_boards`, because one frame goes to every subscriber of the group.

Re-read it over REST when a group event arrives.

#### Current user role (`current_user_role`)

> **Added in 1.3**

`current_user_role` tells a client which role the requesting user holds in a group, so a groups browser can show an access badge without a request per row.

- It is the role of the nearest membership in the group or its ancestors (within the capped walk); boards in the group inherit it.
- `current_user_role_source` names the ancestor group when the membership is inherited.
- Both are returned on every REST response that carries a group object (list, retrieve, `/subgroups/`, `/subgroups/paged/`, create, update, `board-defaults`, `transfer-ownership`, and the invite join response).
- Both are `null` on a navigation-only group.

For example, a member of `Engineering` reading its subgroup `Platform`:

```json
{ "id": 2, "name": "Platform", "parent": 1, "navigation_only": false,
  "current_user_role": "member",
  "current_user_role_source": { "id": 1, "name": "Engineering" } }
```

(Other fields omitted.) The value describes the requesting user, so it is REST-only: `group.*` WebSocket event payloads do not carry either field.

Re-read them over REST when a group event arrives. They are for display only; the server enforces access itself.

`current_user_role` is the *nearest* role, which is not the same as admin rights. A user who is an admin of `Engineering` and a viewer directly on `Platform` reads `"viewer"` on `Platform`, while `can_place_boards` there is still `true`, because group admin rights are checked against every group up the chain. Decide what to offer from `can_place_boards`, and use `current_user_role` only to label where access comes from.

#### Ancestor groups (navigation-only)

> **Added in 1.2**

Group access is inherited downward only: membership in a subgroup grants nothing on its parent.

The list and retrieve endpoints still return the ancestors of a user's groups, so clients can render the navigation drawer's group tree and breadcrumbs. But a group the user has no access to itself (not a member of it or of one of its ancestors within the 6-level walk) is returned with `navigation_only: true` and these fields withheld (set to empty values):

| Field | Value for a navigation-only group |
|---|---|
| `description` | `""` |
| `member_count`, `board_count`, `subgroup_count`, `custom_direct_count` | `0` |
| `member_preview` | `[]` *(1.3+)* |
| `shared_labels` | `[]` |
| `allowed_priorities` | `[]` |
| `health_status`, `effective_health_status`, `health_status_source`, `health_status_changed_at`, `health_status_changed_by`, `health_status_note`, `health_review_days`, `health_review_due_at` | `null` *(1.3+)* |
| `managed_by` | `null` *(1.3+)* |

`id`, `name`, `parent`, `parent_name`, `owner`, `created_at`, `default_board_member_role`, `is_starred` and (on retrieve) `ancestors` are returned as for a member.

- **Why `default_board_member_role` is returned:** this is intentional. It is a required enum with no empty value, it is deprecated with no effect, and it is not sensitive.
- **Why `owner` is returned:** clients require it, and it carries public profile fields only, no email. An ancestor's owner is normally also a member there, but an owner whose membership was removed is still named.

**Ownership is not membership.** Ownership alone does not count here, the same as for the nested routes and *(1.2+)* the list itself, which does not return a group only because the caller owns it.

**Shape and access:**

- Every key stays in the response with a value of its documented type, so existing clients keep parsing it; read `navigation_only` to tell withheld values from real zeros.
- This matches the nested routes, which already answer `403` to such a user (`/members/`, `/boards/`, `/subgroups/`, `/labels/`, `/descendant-boards/`, `/descendant-boards/paged/`, `/star/`), and the group WebSocket channel, which does not admit them.
- Users with access to all content always receive every field.

**Backward compatibility:** before 1.2 these fields carried the ancestor's real values for this role; no key was removed or retyped.

### `PUT /api/v1/groups/{id}/` / `PATCH /api/v1/groups/{id}/`
Update group fields. Both `PUT` and `PATCH` are accepted. Requires group admin.

**Writable fields:** `name`, `description`, `parent`, `health_status` *(1.3+)*, `default_board_member_role`, `allowed_priorities` (both deprecated). The latter two duplicate what [`PATCH /groups/{id}/board-defaults/`](#board-defaults) does — either endpoint can set them.

**Changing `parent`** *(1.2+)*. Sending the group's current `parent` value is not a change and needs nothing beyond group admin.

A change is accepted only when, in this order:

1. **Authority over the group's place in the tree** — required for every change, to another group or to top level (`"parent": null`): the caller is an admin of one of its current ancestor groups, or has access to all content.

    - An admin of the group itself cannot change its parent, and *(1.3+)* neither can its owner without one of those.
    - A top-level group has no ancestors, so *(1.3+)* an admin of the group itself (or a user with access to all content) can move it under another group; before 1.3 only its owner could.
2. **Admin of the new parent** — when moving under another group: the caller is also an admin of the new parent group (directly or through one of its ancestors), the same check `POST /api/v1/groups/` applies to a new subgroup.
3. **Structure** — the new parent is not the group itself or one of its subgroups, and the resulting tree is at most 6 levels deep, counting the moved group's own subgroups.

Changing `parent` revokes unused invite links in the moved subtree whose creator no longer administers the link's group through the new ancestor chain (see [Invite links](#invite-links)).

*(1.3+, #3036)* After those rules pass, an installed extension can still refuse the move (a directory-managed group, for example): `403 Forbidden` with `{"detail": "<reason>", "code": "group_move_refused"}`, and nothing in the request is saved. Without an extension this never happens.

**Errors:**

| Status | When |
|---|---|
| `400 Bad Request` | A rejected `parent`, or the usual per-field validation errors |
| `403 Forbidden` | The caller is not a group admin, or fails rule 1 |
| `403 Forbidden` | *(1.3+)* `{"detail": "<reason>", "code": "group_move_refused"}`: an installed extension refused the move |
| `404 Not Found` | The caller cannot see the group being updated |

**Yes, but:**

- **`400`, unadministered or unknown parent:** `{"parent": ["Select a parent group you administer."]}` means the caller passes rule 1, and `parent` names a group they do not administer or an ID that does not resolve to a group (the same response in both cases).
- **`400`, structure:** `{"parent": [...]}` means the new parent is the group itself or one of its subgroups, or the move would nest groups more than 6 levels deep.
- **`400`, on `POST`:** a new subgroup more than 6 levels deep answers `{"parent": ["Groups can be nested at most 6 levels deep."]}`.
- **`403`, rule 1:** covers a request that changes `parent` to any value, including an ID that does not resolve.
- **`403`, `group_move_refused`:** the request changes `parent` and the extension refuses the move after rules 1-3 pass; nothing is saved.

> **Added in 1.2**

An update that arrives while the group is being deleted waits for the delete to finish and then answers `404`, with nothing written (#1719). A `parent` that is deleted meanwhile answers the unknown-parent `400`.

### `GET /api/v1/groups/{id}/move-preview/?parent=<id>|top`

*(1.3+)* Preview what moving the group under `parent` would do to access, before the move.

- **`parent`** is required: a target group id, or `top` for top level.
- **Permission:** group admin only. The target is checked in the same order and with the same `400` answers as [`PATCH parent`](#put-apiv1groupsid--patch-apiv1groupsid), so the preview never reveals more than the move would.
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

- **`access`:** people with access to all content are not counted.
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

### `GET /api/v1/groups/{id}/move-preview/people/?parent=<id>|top&change=lost|gained|role_changed|unchanged`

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

### `POST /api/v1/groups/{id}/move/`

*(1.3+)* Move the group under another group or to top level, through the same writer as `PATCH parent`, after the user confirms the preview.

- **Permission:** group admin, plus the same authority, target and structure rules as [`PATCH parent`](#put-apiv1groupsid--patch-apiv1groupsid).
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

### `POST /api/v1/groups/{id}/health-status/`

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

### `GET /api/v1/groups/{id}/health-history/`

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
- *(1.3+)* Each row also has `kind` and `reason`, the same fields as the [board health history](boards.md#get-apiv1boardsidhealth-history). A group's status is never calculated, so a group row is always `kind: "manual"` with `reason: null`.

`has_more` is `true` when older changes exist; they are kept (they are deleted only with the group) but this endpoint does not page past the 20 most recent.

History is never imported or exported. These endpoints and fields follow the 1.0+ API stability rules: fields may be added, never removed or retyped.

### `GET /api/v1/groups/{id}/history/`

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
| `cards_affected` | integer / null | *(1.3+)* Cards affected by a move made through `POST /groups/{id}/move/` |
| `card_assignment` | string / null | How card assignments were handled for a move: `keep_flag` or `unassign` (from `POST move/`); `null` for `PATCH parent` and on a row created by an undo. |
| `undoes` | integer / null | For a row created by an undo, the id of the move it reverted; otherwise `null`. |
| `undone_at` | string / null | When this move was undone, or `null`. |
| `undo_deadline` | string / null | When the requesting user's undo window closes (10 seconds after the move). |

**Yes, but:**

- **`from_parent`, `to_parent`:** `null` means top level (no parent). The field is also `null` on `group.role_changed` rows.
- **`access_lost`, `access_gained`, `access_changed`:** *(1.3+)* filled for moves made through `POST /groups/{id}/move/`; `null` for a move made through `PATCH parent` and on a row created by an undo.
- **`cards_affected`:**
    - With `unassign`, the cards unassigned.
    - With `keep_flag`, the cards whose assignee can no longer be assigned, judged from board member lists, since every group admin reads the same row.
    - `null` for `PATCH parent`.
    - On a row created by an undo (`undoes` set), the cards restored to their previous assignee when the undone move used `unassign`, otherwise `null`.
- **`undo_deadline`:**
    - `null` unless you made this move, it has not been undone, and it is still the group's latest move.
    - The server accepts a further 5 seconds of grace.

A group reference is `{"id": 18, "name": "Payments", "visible": true}`. When the requesting user may not see that group, or it was deleted, it is `{"id": null, "name": null, "visible": false}`; no name is ever returned for a group the viewer cannot see.

### `POST /api/v1/groups/{id}/history/{entry_id}/undo/`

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

<a id="group-export"></a>
### `GET /api/v1/groups/{id}/export/`

*(1.3+, #2972)* Export every board directly in the group, with the [parent/child links](cards.md#parent-and-children-since-13) between them, as one JSON file. Boards in subgroups are not included.

**Permission:** group member (any role, inherited included).

- A group you can't see answers `404`; a group you see only as an ancestor of yours (navigation-only) answers `403`.
- Each board must also pass its own export restriction (`export_min_role`). A board that does not is left out, with every link to it.

**Rate limit:** throttle scope `board_export`, the same counter as a [board export](boards.md#export-import) (20/hour per user), so a group export counts once however many boards it holds.

- `?estimate=true` is not counted against it; it is held to the default per-user rate limit instead.
- Exceeding either returns `429` (no `code`).
- If the cache is unreachable the limit is lifted rather than answered with an error.

| Parameter | Type | Description |
|---|---|---|
| `estimate` | boolean | `true` returns which boards the export would include, instead of the file |

**Yes, but:**

- **`estimate`:** not counted against the export limit (the default per-user limit still applies), and not logged.

The file is `<group-name>-<YYYYMMDD-HHMM>.json`:

```json
{
  "bundle": "visiban-group",
  "bundle_version": 1,
  "group": { "name": "Delivery group", "description": "" },
  "boards": [ { "schema_version": 2, "name": "Initiatives" }, { "schema_version": 2, "name": "Delivery" } ],
  "default_child_boards": [ { "board": 0, "child_board": 1 } ],
  "links": [
    { "parent": [0, 4], "child": [1, 0], "needed_at_column": "Build", "planned_released_at": null }
  ]
}
```

| Field | Description |
|---|---|
| `boards` | Each entry is that board's own [JSON export](boards.md#export-import), unchanged (shortened above) |
| `default_child_boards` | Indexes into `boards`. |
| `links[].parent`, `links[].child` | `[board index, card index]`: a position in `boards`, then in that board's `cards`. |
| `links[].needed_at_column` | Name of a column on the parent's board for a [planned child](../features/child-cards.md), or `null`. |
| `links[].planned_released_at` | When a planned child was released, or `null`. |

**Yes, but:**

- **`boards`:** admin-only swimlane data is included only where you are a board admin.

With `?estimate=true`:

```json
{ "max_boards": 20, "boards": [ { "id": 7, "name": "Delivery", "included": true } ] }
```

It lists the boards you hold a role on. `included` is `false` for one its export restriction leaves out: the entry still shows that board's `id` and `name`, because you need a role on a board to see its name, and the file itself carries nothing of it.

The export writes one entry with `export_format` `group` to each exported board's [export history](boards.md#export-import).

**Error responses** (`{"detail", "code"}`):

| Status | `code` | When |
|---|---|---|
| `400` | `nothing_to_export` | The group has no board you can see. |
| `400` | `export_too_large` | More than 20 boards, or over a limit the import has (see below). |
| `400` | `export_not_importable` | A board could not be imported again; `detail` names it |
| `403` | `export_restricted` | You can see boards, but may export none of them. |
| `403` | none | You see the group only as an ancestor of one of yours. |
| `404` | none | The group does not exist or you can't see it. |
| `429` | none | Rate limited. |

**Yes, but:**

- **`export_not_importable`:** one example is a board with no column.

<a id="group-import"></a>
### `POST /api/v1/groups/import/`

*(1.3+, #2972)* Create a new top-level group, owned by you, from a group export. All boards are created or none is. No existing group, board or card is read or changed.

**Permission:** any signed-in user, as for `POST /groups/`. Not available in the demo.

**Rate limit:** throttle scope `board_import`, the same counter as a [board import](boards.md#export-import) (10/hour per user), counted once per request. Exceeding it returns `429` with `code: "throttled"`.

`multipart/form-data`:

| Field | Required | Description |
|---|---|---|
| `file` | Yes | A `.json` group export. |
| `name` | No | Name of the new group. Default: `Imported: <name in the file>`. |

`group_id` and `options` are not supported, and a value for either is refused.

Boards keep their names from the file; a repeated name gets ` - 1`, ` - 2` and so on. Assignees, dimension plan owners and default teams are matched as in a board import. Members are not imported.

A link is dropped and counted, never repaired, if it is malformed, names a column its parent's board does not have, or breaks a link rule: the parent's board must allow children and the child's must not, a child has one parent, a parent's children are on one board, and a parent has at most 100. When two entries conflict, the first one listed is kept. A default child board that the API would refuse is dropped the same way.

**Response:** `201 Created`

```json
{
  "group": { "id": 31, "name": "Imported: Delivery group" },
  "boards": [ { "id": 88, "name": "Initiatives" }, { "id": 89, "name": "Delivery" } ],
  "import_summary": {
    "skipped": { "assignees": 1, "parent_links": 0, "default_child_boards": 0 },
    "links_imported": 5,
    "notices": [ "Members were not imported. Add people to the group to give them access to its boards." ],
    "warnings": [],
    "files": { "imported": 0, "skipped": 2, "unsupported": 0, "bytes": 0, "references_skipped": 0 }
  }
}
```

`group` is the full group, as in the group list, and `skipped` has every key of a [board import](boards.md#import-summary) added up over the boards, plus the two shown last (both shortened above). `warnings` start with the board's name. `files.skipped` counts files the boards list, which a group export does not carry.

**Limits:** 20 boards; 50,000 rows and 1,000 different usernames across the file, where each link and each default child board is a row; 5,000 cards on each board; the board import's file size limit.

**Error responses:** `{"detail", "code"}` with the [board import's codes](boards.md#import-error-codes), and:

| Status | `code` | When |
|---|---|---|
| `400` | `not_a_bundle` | The file is not a group export, for example a single board's. |
| `400` | `unsupported_bundle_version` | The file's `bundle_version` is one this server does not read. |
| `400` | `invalid_options` | `group_id` or `options` was sent. |
| `429` | `throttled` | The `board_import` rate limit is spent. |

A problem in one board is reported as `Board at index 1: ...` with that board's code.

**Broadcasts:** `group.created` for the group and one `board.created` for each board.

**Stability:** both endpoints and the file format are new in 1.3. From 1.3.0 on they follow the same compatibility rules as the rest of the API; they may still change in a 1.3 pre-release.

### `DELETE /api/v1/groups/{id}/`
Delete a group. Requires the group owner, who must also hold an admin membership on the group itself, or a user with access to all content (`can_access_all_content`). The `is_site_admin` flag alone does not grant it.

*(1.3+)* The owner must hold an admin membership on the group itself; ownership alone, or a membership on a subgroup or an ancestor, is not enough, and the caller gets the same `403`.

- A group member who is not the owner gets `403 Forbidden` with `{"detail": "Only the group owner can delete this group."}`.
- A caller who cannot see the group at all gets `404`.

> **Added in 1.2**

A delete waits for an in-flight request on the same group to finish. That covers a delete of the same group, an invite to it (or to one of its subgroups) being redeemed, and a board being placed in it or one of its subgroups.

- A second delete of the same group then answers `404`.
- A delete that waited behind an ownership transfer away from the caller answers `403`.

It also waits for an in-flight write to the group or its subgroups: a subgroup create, an update, a board-defaults or member role change, an invite link create, send or revoke, a label create or update, a star, an ownership transfer, or a board import into the group. It then proceeds against what that write left:

- It deletes the new or changed rows with the group.
- It detaches an imported board from it (the board itself is kept).
- It answers `403` if the write was an ownership transfer away from the caller.

*(1.3+)* Deleting a group deletes its subgroups with it, and the boards in the group and its subgroups become personal boards (`group` becomes `null`).

After the delete commits:

- `group.deleted` is sent on the group's channel and on each ancestor's channel (parent and higher).
- `group.deleted` is also sent on each deleted subgroup's own channel with that subgroup's `id`.
- Each of those boards receives `board.updated` on its [board channel](websockets.md#board-channel) with `group`, `group_name` and `group_detail` cleared, recorded in its change feed.

Before 1.3 only the group's own and its direct parent's `group.deleted` were sent, so open subgroup pages and board pages kept their old group until reloaded.

---

## Members

List and manage who belongs to a group, directly or by inheritance.

**Why it matters:** a member's role on the group decides which of the endpoints below they can call.

**Watch out:** listing members needs group membership, and the unpaged list returns the whole root membership in one array; prefer `members/paged/`.

### `GET /api/v1/groups/{id}/members/`
List group members. Requires group membership. Returns every direct and inherited member as one array; under a large root group that is the root's whole membership, so use [`members/paged/`](#get-apiv1groupsidmemberspaged) for bounded pages.

**Response** — array of member objects:

| Field | Type | Description |
|---|---|---|
| `id` | integer / null | Membership record ID. `null` for inherited members |
| `user` | object | `{ "id", "username", "display_name", "avatar_url" }` |
| `role` | string | Effective role on this group: `admin`, `member`, `collaborator`, or `viewer` |
| `joined_at` | string / null | ISO 8601 timestamp of when the membership was created; `null` for inherited members |
| `is_inherited` | boolean | `true` when the member's access comes from a parent (ancestor) group rather than a direct membership on this group |
| `inherited_from` | string / null | Display name of the ancestor group that grants access, when `is_inherited` is `true`; `null` otherwise |
| `inherited_from_group` | object / null | *(1.3+)* `{ "id": 3, "name": "Acme Corp" }` of the ancestor group that grants access on an inherited row (the same group as `inherited_from`, with its id); `null` on a direct row |
| `inherited_role` | string / null | *(1.3+)* On a direct row, the role the person would hold from their nearest ancestor membership without this row |
| `has_all_content_access` | boolean | Whether the member has all-content access, which resolves to full access and overrides `role` |
| `is_site_admin` | boolean | Whether the member is a site admin |

**Yes, but:**

- **`id`:** an inherited member's access comes from an ancestor group's membership rather than a direct row on this group. Callers must not assume this field is always an integer.
- **`id`, owner:** a group's owner holds a direct `admin` `GroupMembership` row. It is created with the group and kept by [Transfer ownership](#transfer-ownership) (which requires the new owner to already be a direct admin and keeps the previous owner as one), and the owner's membership cannot be removed or demoted.
- **`id`, upgrades:** Upgrading restores that row on any group whose owner lacked it, promoting an existing membership or adding one, so the owner's `id` here is not `null` *(1.2+)*.
- **`id`, site admins:** a site admin with no membership of their own does not appear in this list at all.
- **`inherited_role`:** the value is `admin`, `member`, `collaborator` or `viewer`, or `null` when they inherit nothing. Compare it with `role` to tell a raised row from a lowered one. Always `null` on an inherited row.
- **`has_all_content_access`:** Present on every row only when the requesting user is a group admin *(1.3+)*; omitted otherwise.
- **`is_site_admin`:**
    - Only a site admin can change or remove a site admin's membership ([`PATCH`](#patch-apiv1groupsidmembersuser_id) and `DELETE` answer `403` for anyone else), so clients use it to withhold those controls.
    - Present on direct rows (`is_inherited: false`) only when the requesting user is a group admin *(1.3+)*; omitted on inherited rows and for other readers.

### `GET /api/v1/groups/{id}/members/paged/`

> **Added in 1.3**

The same members as `GET /api/v1/groups/{id}/members/`, with the same access rule and the same per-row fields (including the admin-only `has_all_content_access` and `is_site_admin`), returned in pages (#1780). Requires group membership.

**Query parameters**

| Param | Notes |
|---|---|
| `offset` | Zero-based row offset (default `0`). An invalid or negative value is treated as `0`. |
| `page_size` | Rows per page (default `50`, max `200`) |

**Yes, but:**

- **`page_size`:** an invalid, zero or negative value uses the default; a larger value is capped at `200`.

**Response** — `{count, offset, page_size, results}`, the standard [paginated envelope](index.md#pagination).

Rows are ordered direct members first, then inherited members by ancestor distance (nearest first), and by membership `id` within each.

- A user is listed once: as a direct member if they have a direct row, otherwise from the nearest ancestor whose role grants access.
- This order differs from the bare list's, which is not guaranteed to be stable.
- A membership added or removed during a walk shifts the rows after it, as with any offset-paginated endpoint.

### `PATCH /api/v1/groups/{id}/members/{user_id}/`
Change a member's role. Requires group admin.

- Cannot modify the membership of a site admin who is a member of the group.
- The target must already have a membership in the group (the role of an inactive member can be changed).
- Otherwise the response is the same `404 Not Found` whether the id is unknown, belongs to an inactive user, or belongs to an active user who is not a member.

**Request** `{ "role": "admin" }` (`role` is required and is the only key read)

Valid roles: `admin`, `member`, `collaborator`, `viewer`

**Response** `200 OK` with the membership `{ "id", "user", "role", "joined_at" }` plus, *(1.3+)*, the same source keys a direct row of `GET .../members/` carries: `is_inherited` (`false`), `inherited_from` and `inherited_from_group` (both `null`) and `inherited_role` (the role the person would hold from their nearest ancestor membership, or `null`). It is the same payload as the `member.updated` frame.

Since 1.2, a request body that is not a JSON object returns `400 Bad Request` (it returned `500` before). A non-numeric `{user_id}` in the path is `404`, as before.

> **Added in 1.2**

Changing a member's role away from `admin` revokes their unused [invite links](#invite-links) in this group and its subgroups that they can no longer administer (for example through another admin membership on an ancestor). Each revoked link emits `invite_link.revoked` on its group's channel, and frees its slot under the 5-active-link cap.

*(1.2+)* It also turns off the public [board share links](boards.md#board-sharing) the member enabled on boards where they are no longer a board admin by another route. Each affected board receives a `board.updated` event and, *(1.3+)* for board admins only, a [`share_link.updated`](websockets.md#share-link-events-since-13) event.

> **Added in 1.2**

A role change that would demote the group owner, or demote the group's last active admin, returns `400 Bad Request` with a `detail` message and a machine-readable `code`, and writes nothing:

| `code` | `detail` | Condition |
|---|---|---|
| `group_owner_protected` | `The group owner's membership cannot be removed or demoted. Transfer ownership first.` | The target is the group owner |
| `group_last_admin` | `A group must keep at least one admin.` | The target is the group's last active admin |
| `below_inherited_admin` | *(1.3+)* refusal text (may be reworded) | The new role would be a direct role below an admin role the target inherits from an ancestor group |

Branch on `code`, not on the `detail` text, which may be reworded. Other `400`s from this endpoint (a missing or invalid `role`, a body that is not a JSON object) carry `detail` only.

Setting the owner's role to `admin` is accepted. Only active admins count toward the minimum; a deactivated admin does not. The check runs under row locks, so two requests that would each demote a different one of two admins cannot both succeed.

> **Added in 1.2**

A role change that arrives while the group is being deleted waits for the delete to finish and then answers `404`, with nothing written (#1719). The same `404` answers a role change whose membership was removed while it waited.

### `DELETE /api/v1/groups/{id}/members/{user_id}/`
Remove a member. Requires group admin, and cannot remove a site admin who is a member of the group. Returns `204` when the membership is removed.

**When it is refused or waits:**

- *(1.2+)* A removal that arrives while the group is being deleted, or while another removal of the same member is in flight, waits for it to finish and then answers `404`, with nothing written.
- *(1.2+)* Removing the group owner, or the group's last active admin, returns `400 Bad Request` with the same `{detail, code}` body as `PATCH` above, `code` being `group_owner_protected` or `group_last_admin`. The owner leaves through [Transfer ownership](#transfer-ownership) or by deleting the group.
- The `400` for the last admin also applies when the remaining admins are deactivated, because only active admins count.
- With no membership the response is the same `404 Not Found` as for `PATCH`. An inactive member can be removed.

**Side effects:**

- *(1.2+)* The removed member's unused invite links in this group and its subgroups that they can no longer administer are revoked, with an `invite_link.revoked` event per link.
- *(1.2+)* Removing an admin membership also turns off the public [board share links](boards.md#board-sharing) the member enabled on boards where they are no longer a board admin by another route, with a `board.updated` event per board and, *(1.3+)* for board admins only, a [`share_link.updated`](websockets.md#share-link-events-since-13) event per board.

*(1.2+)* Deleting a user account removes all of that user's group memberships, so the Django admin's user delete applies the same minimum: it refuses to delete the last active admin of a group, or, in a bulk delete, every active admin of one. See [Django admin](../administration/django-admin.md).

---

## Subgroups

List and create the groups nested under a group.

**Why it matters:** members of a parent group see every descendant subgroup, not only those they were added to directly.

### `GET /api/v1/groups/{id}/subgroups/`
List direct subgroups of this group that are visible to the requesting user. Requires membership in this group or any ancestor group. Visibility follows the RBAC inheritance model: members of a parent group see all descendant subgroups (not only subgroups they have been added to directly) — see [Role Inheritance](../features/rbac/inheritance.md#visibility-of-descendant-groups) for the full rule.

**Response** — array of `Group` summary objects (same shape as the list endpoint; `ancestors` is omitted for parity with `GET /api/v1/groups/`).

### `GET /api/v1/groups/{id}/subgroups/paged/`

> **Added in 1.3**

The same subgroups as `GET /api/v1/groups/{id}/subgroups/`, with the same access rule and row shape, returned in pages (#1885). Ordered by subgroup `id`, oldest first, so a rename does not move a row and a new subgroup is added at the end.

**Query parameters**

| Param | Notes |
|---|---|
| `offset` | Zero-based row offset (default `0`). An invalid or negative value is treated as `0`. |
| `page_size` | Rows per page (default `50`, max `200`) |

**Yes, but:**

- **`page_size`:** an invalid, zero or negative value uses the default; a larger value is capped at `200`.

**Response** — `{count, offset, page_size, results}`, the standard [paginated envelope](index.md#pagination).

---

## Boards

List the boards that live in a group.

**Why it matters:** this is how a client shows a group's boards without opening each one.

**Watch out:** a board the caller cannot open is not listed, and the unpaged list returns every listed board in one array; prefer `boards/paged/`.

### `GET /api/v1/groups/{id}/boards/`
List boards in this group. Requires group membership.

A board is listed only when the caller's role on it resolves the same way as for board detail; a board the caller cannot open is not listed.

Pass `?expand=group` to populate `group_detail` on each board (see [Expanding foreign-key fields](index.md#expanding-foreign-key-fields)). *(1.2+)* The ancestor chain is resolved with one bulk fetch, so the query count does not grow with the number of boards (#1316).

Returns every listed board as one array. In a flat organization with every board in one group that is every board, so use [`boards/paged/`](#get-apiv1groupsidboardspaged) for bounded pages.

### `GET /api/v1/groups/{id}/boards/paged/`

> **Added in 1.3**

The same boards as `GET /api/v1/groups/{id}/boards/`, with the same access rule, per-board payload and `?expand=group` support, returned in pages (#1784). Ordered by board `id`, oldest first: editing a board does not move it, and a board created in the group is added at the end. A board moved into the group or newly made visible can insert an earlier row; a deletion, a move out, or lost access can skip one.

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

A create that arrives while the group is being deleted waits for the delete to finish and then answers `404`, with nothing written (#1638).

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

Since 1.2, a body that is not a JSON object, or a non-string `swimlane_name`, returns `400 Bad Request` (a non-string `swimlane_name`, and a numeric or boolean body, returned `500` before).

The body is validated by the same serializer as [`POST /api/v1/boards/`](boards.md#post-apiv1boards), so every writable board field is accepted here, not just the four above. All are optional and take the same defaults and validation as on the board page: `staleness_threshold_days`, `stale_warning_pct`, `allowed_priorities`, `enforce_wip_limits`, `enforce_wip_hard`, `enforce_weight_limits`, `export_min_role`, `card_density`, `show_wip_at_limit`, `always_show_column_rules` (1.3+), `allow_assignee_override` (1.3+), `show_row_chip_field_names`, `health_status` (1.3+) and `default_preset` (1.3+) (field table under [`GET /api/v1/boards/{id}/`](boards.md#get-apiv1boardsid)). A supplied `allowed_priorities` is overwritten by the group's own list when that list differs from the default four priorities.

The board always lands in the group in the URL. A `group` key in the body is ignored, not validated and not an error (#1655), so a client that echoes a board object back does not get a `400`. To put the board somewhere else, create it with `POST /api/v1/boards/` and a `group`, or use [`POST /api/v1/boards/{id}/move-group/`](boards.md#post-apiv1boardsidmove-group).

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

**Yes, but:**

- **`400`, validation:** an `export_min_role` or `card_density` outside its allowed values is one example. A body that is not a JSON object, or a non-string `swimlane_name`, also answers `400` (1.2+).
- **`403`, not a group member:** such a caller sees the group as [navigation-only](#ancestor-groups-navigation-only): they are not a member of it or of an ancestor. This is checked before the admin rule.

### `GET /api/v1/groups/{id}/descendant-boards/`
List all boards in this group and all of its descendant subgroups that the requesting user can access. This answers "what boards live anywhere inside this group subtree?" — including boards in deeply nested subgroups. Requires group membership.

A board is listed only when the caller's role on it resolves the same way as for board detail; a board the caller cannot open is not listed. The same rule applies to `GET /api/v1/groups/{id}/boards/` and the paged variant.

**Response** — array of board summary objects (same shape as `GET /api/v1/groups/{id}/boards/`). Each board's `group_detail` is always populated with a `GroupBrief` payload including the `ancestors` chain, so callers can render a full relative breadcrumb without an extra request (#845). `ancestors` is root-first and does **not** include the board's direct parent group — that name is in `group_name`.

**Errors:** `404 Not Found` if the group does not exist or the caller cannot see it; `403 Forbidden` if the caller sees the group only as [navigation-only](#ancestor-groups-navigation-only) (a member of a descendant subgroup, not of this group or an ancestor).

This endpoint is never paginated: it returns the whole subtree in one array, and `offset` / `page_size` in the query string are ignored. For a root group in a large organization that can be every board the caller can see; use the paged variant below to fetch it in bounded pages.

### `GET /api/v1/groups/{id}/descendant-boards/paged/`

> **Added in 1.2**

The same boards as `GET /api/v1/groups/{id}/descendant-boards/`, with the same access rules and the same per-board payload (including `group_detail.ancestors`), returned in pages (#1317). Requires group membership. A board is listed only when the caller's role on it resolves the same way as for board detail.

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

---

## Invite links

Create, list, and revoke the links that let people join a group.

**Why it matters:** a link grants its role to whoever redeems it.

**Watch out:** a group has at most 5 active shareable links, plus up to 50 pending emailed ones. Managing links requires group admin.

A group can have up to 5 active shareable invite links. Each link has an independent name, role, and expiry.

Links sent by email (`delivery: "email"`, below) are capped separately, up to 50 pending per group, and never count against the 5. A link whose role can never redeem (see `status`) counts against neither cap.

A link is revoked automatically (set inactive, freeing its slot, and announced as `invite_link.revoked`) when its creator is deactivated or deleted, loses group admin rights, or when a `parent` change moves the group so the creator no longer administers the link's group. Unused links only; a consumed single-use link is left alone. Join and preview independently refuse any link whose creator no longer qualifies, so nobody is admitted through a stale one.

Upgrade cleanup: on upgrade, unused links whose creator was already deleted or deactivated are deactivated once. **Not backfilled:** links whose creator still exists and is active but was demoted, removed, or moved out of administering the group before this fix (tracked in #1565). They stay listed as active and hold a slot until revoked manually, but still admit nobody.

Inherited group-admin rights (which decide whether a link's creator still counts as an admin, and which links are revoked on demotion) are considered only up to 6 ancestor levels; nesting deeper than that is not honored for these checks.

### `GET /api/v1/groups/{id}/invite-links/`
List all invite links for this group, as one array. Requires group admin. Consumed single-use links stay listed for audit, and expired links are not removed, so the list grows with use; use [`invite-links/paged/`](#get-apiv1groupsidinvite-linkspaged) for bounded pages.

### `GET /api/v1/groups/{id}/invite-links/paged/`
*Since 1.3.* The same links and per-row shape as `invite-links/`, in `{count, offset, page_size, results}` pages (`offset` default 0; `page_size` default 50, max 200), ordered by creation time, oldest first, with the link `id` as a tiebreaker.

Requires group admin, exactly as the bare list does. The bare `invite-links/` response is unchanged.

### `POST /api/v1/groups/{id}/invite-links/`
Create a new invite link. Requires group admin.

**Request**
```json
{ "name": "Team link", "role": "member", "expiry_days": 7, "single_use": false }
```

All fields are optional. `single_use` (boolean, default `false`) creates a link that expires automatically after one person joins.

| Field | Values |
|---|---|
| `role` | `member` (default), `collaborator` or `viewer` |
| `expiry_days` | *(1.2+)* An integer from `1` to `30`; defaults to `7` when omitted |

**Yes, but:**

- **`role`:** `admin` is refused with `400`, because a shareable link is a bearer credential *(1.2+)*. An [emailed invite](#post-apiv1groupsidinvite-linkssend) is capped the same way.
- **`expiry_days`:** `null` and values over `30` are refused with `400`: a shareable link always expires.

Upgrading to 1.2 revokes unused shareable links that had the `admin` role and gives unused links with no expiry an expiry 7 days after the upgrade (#1940). Revoked links no longer appear in this list. A legacy non-admin link (member, collaborator or viewer) that already expires more than 30 days out keeps that expiry.

> **Added in 1.2**

A create that arrives while the group is being deleted waits for the delete to finish and then answers `404`, with nothing written (#1719). Two creates on the same group run one after the other, so they cannot together exceed the 5-active-link cap.

**Response (create only)** — the raw secret is returned once and never again, in a field named `token`:

!!! note "Field name differs from site invite links"
    Group and [board](boards.md#board-invites) invite-link create responses name the secret `token`. The site-wide [`POST /api/v1/admin/invite-links/`](admin.md#post-apiv1admininvite-links) response names the same kind of value `raw_token`.

    The names differ for historical reasons and are frozen by the 1.0 API contract: both are stable and will not be renamed before a major version. Read the field that matches the endpoint you called.

    A consistent alias is planned for the next major version. The field is present only on this create response, never on list responses.

```json
{
  "id": 1,
  "token": "abc123raw",
  "prefix": "abc123ra",
  "name": "Team link",
  "role": "member",
  "is_active": true,
  "is_expired": false,
  "expires_at": "2026-04-07T00:00:00Z",
  "created_at": "2026-03-31T00:00:00Z",
  "created_by_username": "alice",
  "single_use": false,
  "used_at": null,
  "status": "pending",
  "delivery": "link"
}
```

**List response** — `token` is absent; `prefix` (first 8 chars) is shown for identification:
```json
{
  "id": 1,
  "prefix": "abc123ra",
  "name": "Team link",
  "role": "member",
  "is_active": true,
  "is_expired": false,
  "expires_at": "2026-04-07T00:00:00Z",
  "created_at": "2026-03-31T00:00:00Z",
  "created_by_username": "alice",
  "single_use": false,
  "used_at": null,
  "status": "pending",
  "delivery": "link"
}
```

| Field | Type | Description |
|---|---|---|
| `id` | integer | Invite link ID |
| `token` | string | Raw token, present **only** in the create response |
| `prefix` | string | First 8 characters of the token, shown in the admin UI for audit. |
| `name` | string | Admin-assigned label for the link (e.g. "Engineering Slack"). |
| `role` | string | Role granted on redemption: `admin` / `member` / `collaborator` / `viewer` |
| `is_active` | boolean | `true` until revoked |
| `is_expired` | boolean | `true` once `expires_at` has passed. |
| `expires_at` | string / null | ISO 8601 expiry; `null` means never expires |
| `created_at` | string | ISO 8601 timestamp. |
| `created_by_username` | string / null | Username of the admin who created the link |
| `single_use` | boolean | `true` if the link is consumed by the first redemption (cannot be reused). |
| `used_at` | string / null | ISO 8601 timestamp of consumption (single-use links only); `null` for multi-use or unredeemed. |
| `status` | string | Computed status: `pending`, `used`, `expired` or `revoked` |
| `delivery` | string | `link` or `email`. Added in 1.2 |

**Yes, but:**

- **`token`:** the full token can never be retrieved later; admins identify links by `prefix`.
- **`role`:** No new invite grants `admin`, shareable or emailed *(1.2+)*. An `admin` value can appear only on a link created before the cap, and such a link grants nothing.
- **`role`, old `admin` links:** shareable ones are revoked on upgrade; emailed ones are refused at preview and join with `404`, and cannot register an account.
- **`is_active`:** a consumed single-use link still shows `is_active: true` but cannot be redeemed again (see `status`).
- **`expires_at`:** every link created in 1.2+ has an expiry, and upgrade gives unused legacy links one.
- **`created_by_username`:** `null` if the creator's account has since been anonymized.
- **`status`:** `pending` means active and unredeemed; `used` means single-use and consumed; `expired` means past `expires_at`; `revoked` means an admin disabled it.
- **`status`, unredeemable links:** an unused link whose role can never redeem also reports `revoked`: an `admin` link minted before invites were capped below admin, or a link whose stored role is outside the group roles. Neither counts toward a cap.
- **`delivery`:** `link` is created here and shared by an admin; `email` is sent to one address by `POST …/invite-links/send/`.

!!! note
    `revoked` is a real status value, but `GET /invite-links/` cannot return a link revoked by an admin — a revoked link's `is_active` is cleared and it is filtered out of the list. Once a link is revoked, it is gone from this endpoint entirely rather than kept around showing `status: "revoked"`.

### `POST /api/v1/groups/{id}/invite-links/send/`
> **Added in 1.2**

Email a single-use invite link to one address. Requires group admin.

**Request**
```json
{ "email": "new.person@example.org", "role": "member", "expiry_days": 7 }
```

| Field | Type | Required | Description |
|---|---|---|---|
| `email` | string | Yes | Recipient address |
| `role` | string | No | Role granted on join: `member` (default), `collaborator` or `viewer` |
| `expiry_days` | integer | No | Days until the link expires, `1`–`30`. Default `7` |

**Yes, but:**

- **`email`:**
    - Surrounding spaces are stripped; an address containing a line break is rejected.
    - The address itself is **never stored** or logged. *(1.2+)* The link keeps only a keyed hash of it, which binds the invite to that address (see `POST /api/v1/groups/join/{token}/`) and is never returned.
- **`role`:**
    - `admin` is refused with `400` and `{"role": ["\"admin\" is not a valid choice."]}` *(1.2+)*; nothing is minted and no email is sent. A forwarded or misdirected email must not mint a group admin.
    - Make someone an admin by changing their role after they join.
- **`expiry_days`:** there is no "never expires" option for emailed links.

The server mints a link with `single_use: true` and `delivery: "email"`, then sends a plain-text email naming the group, the join link (`<FRONTEND_URL>/join/<token>`) and the expiry date. There is no free-text message field.

**Response** `202 Accepted`
```json
{ "detail": "Invite sent", "sent_to": "new.person@example.org" }
```

The response is identical whether the address belongs to a member, a non-member user, or nobody, and the email is always sent, so the endpoint cannot reveal which addresses have accounts. The raw token is **never** returned; it exists only in the email. Under `DEBUG` with console mail delivery the response also carries `"delivery": "console"`.

**Errors**

| Status | Body | Reason |
|---|---|---|
| `400 Bad Request` | field errors | Invalid or missing `email`, address with a line break, `expiry_days` outside `1`–`30` or `null` |
| `400 Bad Request` | `{"code": "invite_email_cap_reached", ...}` | The group already has 50 pending emailed links (active, unexpired, unused; *(#2006)* an unusable `admin` invite, or *(#2015)* one whose stored role is outside the group roles, does not count) |
| `403 Forbidden` | — | Caller is not a group admin |
| `403 Forbidden` | `{"code": "invite_email_disabled", ...}` | `INVITE_EMAIL_ENABLED=false`, or the instance runs in demo mode |
| `429 Too Many Requests` | — | Rate limit (see below) |
| `502 Bad Gateway` | `{"code": "<error code>", ...}` | The mail server refused or could not be reached |

**Yes, but:**

- **`429`:** 10 sends/hour per user, 30/day per group (shared by all its admins), 200/day instance-wide for group invites. Requests refused for another reason, and sends the mail server rejected, don't count.
- **`502`:**
    - The just-created link is revoked automatically.
    - `code` is one of the sanitized SMTP codes (`auth_failed`, `connection_refused`, `dns_failure`, `tls_failure`, `timeout`, `config_unusable`, `unknown`), never the raw server reply.

A successful send emits `invite_link.created` (payload `{ "id" }` only) on the group's WebSocket channel; a failed send emits `invite_link.revoked` for the auto-revoked link. See [WebSockets](websockets.md).

> **Added in 1.2**

A send that arrives while the group is being deleted waits for the delete to finish and then answers `404`, with nothing written (#1719). No email is sent.

### `DELETE /api/v1/groups/{id}/invite-links/{link_id}/`
Revoke a single invite link. Requires group admin. Works the same for shareable and emailed links.

**Errors**

| Status | Condition |
|---|---|
| `404 Not Found` | Link does not exist, or is already revoked |
| `400 Bad Request` | The link is a single-use link that has already been consumed — `{"detail": "This link has already been consumed and cannot be revoked."}` |

> **Added in 1.2**

A revoke that arrives while the group is being deleted waits for the delete to finish and then answers `404`, with nothing written (#1719). A revoke waits for a join through the same link that is in flight, and then answers the consumed-link `400` if that join used it.

---

## Favorites

Star and unstar groups for the current user.

**Why it matters:** starred groups give a client a personal shortcut list.

**Watch out:** starring needs membership in the group, not just authentication.

### `POST /api/v1/groups/{id}/star/`
Star (favorite) a group. Requires group membership (any role) — not just authentication. Takes no request body.

**Response** `201 Created` with `{ "starred": true }` when the group was not starred yet, `200 OK` with the same body when it already was.

> **Added in 1.2**

A star that arrives while the group is being deleted waits for the delete to finish and then answers `404`, with nothing written (#1719).

### `DELETE /api/v1/groups/{id}/star/`
Unstar a group. Requires group membership (any role) — not just authentication. Returns `204 No Content`.

### `GET /api/v1/groups/?starred=true`
List only starred groups for the current user.

---

## Transfer ownership

Hand a group to another admin.

**Why it matters:** owner-only actions, such as deleting the group, follow the owner.

**Watch out:** only the current owner can transfer, and `confirmation` must match the group name exactly.

### `POST /api/v1/groups/{id}/transfer-ownership/`
Transfer group ownership to another user. Requires the **current owner** (not just admin), who must also hold an admin membership on the group itself. There is no API route for administrators; a superuser can transfer a departed owner's group from the Django admin (see [Transferring a group's ownership](../administration/django-admin.md#transferring-a-groups-ownership)).

**Request**
```json
{ "new_owner_id": 42, "confirmation": "Engineering" }
```

- `new_owner_id` — the user ID of the new owner; must already be a group **admin**, and *(1.3+)* an active account
- `confirmation` — must exactly match the group's name (case-sensitive) to prevent accidental transfers

Since 1.2, a `new_owner_id` that is not an integer, or is beyond the 64-bit integer range, returns `400 Bad Request` (it returned `500` before). A body that is not a JSON object was already a `400` for the group owner. *(1.3+)* The caller's access is checked first: a caller with no access gets `404` and a non-owner gets `403`, whatever the body.

*(1.3+)* The current owner must hold an admin membership on the group itself; a group whose owner lacks one is repaired by a superuser from the Django admin, as above.

The previous owner becomes a regular admin after transfer. Returns the updated group object.

**Error responses**
- `403 Forbidden` — you are not the current owner, or *(1.3+)* you are the owner but do not hold an admin membership on this group itself
- `400 Bad Request` — request body is not a JSON object
- `400 Bad Request` — confirmation does not match group name
- `400 Bad Request` — `new_owner_id` is not a member of this group
- `400 Bad Request` — `new_owner_id` is a member but not an admin
- `400 Bad Request` *(1.3+)* — `new_owner_id` is a deactivated account (`New owner must be an active user.`); before 1.3 the transfer succeeded and left the group owned by an account that cannot sign in (#1828)
- `400 Bad Request` — the group's owner changed while the request was being processed (`Only the group owner can transfer ownership.`)
- `404 Not Found` *(1.2+)* — the group was deleted while the request waited for it (#1719)

---

## Group shared labels

List, create, and manage the group's shared label library.

**Why it matters:** one label set can be reused across the group instead of re-created per board.

**Watch out:** reading needs group membership; creating a label needs group admin.

Group labels are a shared label library. When a new board is created inside the group, it inherits the group's labels automatically.

### `GET /api/v1/groups/{id}/labels/`
List group shared labels, as one array. Requires group membership. For bounded pages use [`labels/paged/`](#get-apiv1groupsidlabelspaged).

**Response** `[{ "id": 1, "name": "Bug", "color": "#EF4444" }, ...]`

### `GET /api/v1/groups/{id}/labels/paged/`
*Since 1.3.* The same labels and per-row shape as `labels/`, in `{count, offset, page_size, results}` pages (`offset` default 0; `page_size` default 50, max 200), ordered by label `id` ascending.

Requires group membership, exactly as the bare list does. The bare `labels/` response is unchanged.

### `POST /api/v1/groups/{id}/labels/`
Create a group shared label. Requires group admin.

**Request** `{ "name": "Feature", "color": "#3B82F6" }`

> **Added in 1.2**

A create that arrives while the group is being deleted waits for the delete to finish and then answers `404`, with nothing written (#1719).

### `PATCH /api/v1/groups/{id}/labels/{label_id}/`
Update a group shared label name or color. Requires group admin. `color` must be hex (`#RRGGBB` or `#RGB`) since 1.3; see [Color values](boards.md#color-values).

> **Added in 1.2**

An update that arrives while the group is being deleted waits for the delete to finish and then answers `404`, with nothing written (#1719). The same `404` answers an update of a label deleted while it waited; before, the update re-created the deleted label.

### `DELETE /api/v1/groups/{id}/labels/{label_id}/`
Delete a group shared label. Requires group admin. Does **not** remove the label from boards that already inherited it.

---

## Board defaults

Set the defaults for boards created in a group.

**Watch out:** `default_board_member_role` is accepted and stored but has no effect, and `allowed_priorities` is not enforced on cards. Requires group admin.

### `PATCH /api/v1/groups/{id}/board-defaults/`
Update the board defaults for this group. Requires group admin.

- `allowed_priorities` is **deprecated**: still accepted, stored and copied onto boards created in the group, but not enforced.
- `default_board_member_role` is **deprecated**: still accepted and stored, but it has no effect.
- Only the two fields below are read; any other key in the body is ignored.

**Patchable fields**

| Field | Type | Description |
|---|---|---|
| `default_board_member_role` | string | **Deprecated.** `admin`, `member`, `collaborator`, or `viewer` |
| `allowed_priorities` | array / null | **Deprecated.** Advisory seed for new boards created in this group |

**Yes, but:**

- **`default_board_member_role`:** accepted and stored, but has no effect (see the field table above).
- **`allowed_priorities`:**
    - Still accepted and returned, but not enforced on cards; kept only for API compatibility.
    - It seeds `allowed_priorities` on new boards (e.g. `["low", "medium", "high"]`); `null` means all (see the field table above).

**Request**
```json
{ "default_board_member_role": "member", "allowed_priorities": ["low", "medium", "high"] }
```

Returns the updated group object.

> **Added in 1.2**

A `PATCH` that arrives while the group is being deleted waits for the delete to finish and then answers `404`, with nothing written (#1719).

---

## Join (public)

Preview an invite, then join the group.

**Why it matters:** a client can show the group name and role before asking the person to register or sign in.

**Watch out:** the GET preview needs no authentication; the POST that joins does. Both share 10 requests per hour per IP.

### `GET /api/v1/groups/join/{token}/`
Resolve an invite token to a group name. No authentication required. Rate-limited to 10 requests/hour per IP — *(1.2+)* one budget shared with the [board join endpoints](boards.md#board-invites).

**Response** `{ "group_id": 5, "group_name": "Engineering", "role": "member", "can_register": true }`

| Field | Type | Description |
|---|---|---|
| `group_id` | integer | The link's group |
| `group_name` | string | The group's name |
| `role` | string | Role granted on join: `admin` / `member` / `collaborator` / `viewer` |
| `can_register` | boolean | **Added in 1.2.** Whether registration would accept this link as `invite_token` |

**Yes, but:**

- **`can_register`, the check:** it reports whether [`POST /api/v1/auth/registration/`](authentication.md) would accept the link under the current registration mode.
- **`can_register`, by mode:** always `true` in `"open"` mode and always `false` in `"closed"` mode.
- **`can_register`, `"invite_only"` mode:** `true` only for an unused, unexpired emailed single-use invite whose sender is still an active site admin and group admin while email invites are enabled.
- **`can_register`, disclosure:** the value is the same for anonymous and authenticated callers. It is a bare boolean; the reason a link does not qualify is never disclosed.
- **`can_register`.** **Advisory only:** it can go stale before the registration request (the sender can lose site admin, the invite can be consumed, the mode can change), and registration re-checks and stays the enforcer.
- **`can_register`, older servers:** clients should treat a missing field as unknown, not `false`.

**Disclosure:** `can_register` is visible to anyone holding the token. Its value can hint whether the site is closed, whether the link is an emailed single-use invite, and whether its sender still has admin rights.

This is accepted under the endpoint's token-as-capability model: a token holder could learn the same by attempting registration. No reason, registration mode, delivery type or sender is ever returned.

`can_register` is present only on `200` responses, never on `404` / `410` bodies. A member previewing their own consumed single-use invite (below) gets `can_register: false` in `"invite_only"` mode. Site invite links (`vbnl_`) are out of scope: they are not group tokens, and the SPA routes them to the registration form without calling this endpoint.

**Errors:**

- **`404 Not Found`:** invalid or revoked token.
- **`404 Not Found`, *(1.2+)*:** the link's creator is no longer an active admin of the group (deactivated, removed, demoted or deleted). It is the same response, with no reason given.
- **`410 Gone`:** `{"detail": "This invite link has expired."}` (past its expiry) or `{"detail": "This invite link has already been used."}` (single-use link already consumed).
- **`429 Too Many Requests`:** `{"detail": "Request was throttled. ..."}` with a `Retry-After` header (the per-IP `join_group` budget, 10/hour, is spent).

A link with a gone creator is `404` whatever its other state, even if it is also expired or consumed. A link with a live creator still answers `410` for expired or consumed, so the two cases remain distinguishable to a token holder.

*(1.2+)* A shareable (`delivery: "link"`) link with the `admin` role answers `404`, the same as a revoked link, and never previews or grants admin. Upgrade revokes the ones created before 1.2; this also covers one reactivated afterward.

An emailed `admin` invite sent before the cap answers `404` too; no invite grants admin. A link whose stored role is not one of the group roles (only possible through a write outside the API) answers `404` as well.

> **Added in 1.2**

An authenticated caller who is already a member of the link's group gets `200` with the preview for a consumed single-use link instead of `410`. This is the path a newcomer takes after an emailed invite created their account (see [`POST /api/v1/auth/registration/`](authentication.md)); everyone else still gets `410`.

### `POST /api/v1/groups/join/{token}/`
Join the group with the role configured on the invite link. Requires authentication. Rate-limited to 10 requests/hour per IP, shared with the board join endpoints.

> **Added in 1.2** (#1678)

An emailed link (`delivery: "email"`) works only for an account with the address it was sent to. Otherwise the response is `403 {"code": "invite_recipient_mismatch", "detail": "This invite was sent to a different email address. ..."}`, nothing is written, and the link is not consumed.

- The same address rules apply as for [board invites](boards.md#post-apiv1boardsjointoken): verified addresses, plus the account's `email` unless `EMAIL_VERIFICATION=mandatory`, ignoring case.
- Shareable links and emailed links sent before upgrading to this version are not checked.
- Only a keyed fingerprint of the address is stored, and it is never returned.

The framework's own `403`s carry `{"detail": "..."}` with no `code`: a personal access token that lacks the `write` scope, an account with a pending password or username change, or a session request that fails the CSRF check. Clients should branch on `code` only when it is present.

**Response body** — returns the full group object (same shape as `GET /api/v1/groups/{id}/` but using the list serializer, without `ancestors`):

```json
{
  "id": 5,
  "name": "Engineering",
  "description": "Backend and frontend teams.",
  "owner": { "id": 1, "username": "alice", "display_name": "Alice Smith", "avatar_url": null },
  "parent": null,
  "parent_name": null,
  "member_count": 4,
  "board_count": 2,
  "subgroup_count": 1,
  "custom_direct_count": 0,
  "is_starred": false,
  "shared_labels": [],
  "default_board_member_role": "member",
  "allowed_priorities": [],
  "created_at": "2026-03-01T10:00:00Z"
}
```

**Status:** `201 Created` on first join; `200 OK` if the caller was already a member (existing role preserved, no downgrade).

*(1.3+)* A first join whose link role would be a direct role below an admin role the caller inherits from an ancestor group answers `400 Bad Request` with `{"detail": "...", "code": "below_inherited_admin"}`.

Nothing is written and the invite is left unconsumed, so a single-use link stays usable. An existing membership is never changed by a join, so it is not re-checked. Branch on `code`, not `detail`.

**Note:** Existing memberships are not downgraded — if you already hold a higher role than the link's role, your current role is preserved.

**Errors:**

- **`401 Unauthorized`:** not authenticated.
- **`404 Not Found`:** invalid or revoked token.
- **`404 Not Found`, *(1.2+)*:** the link's creator is no longer an active admin of the group (deactivated, removed, demoted or deleted). It is the same response, with no reason given.
- **`410 Gone`:** `{"detail": "This invite link has expired."}` (past its expiry) or `{"detail": "This invite link has already been used."}` (single-use link already consumed by someone who is not a member).
- **`429 Too Many Requests`:** `{"detail": "Request was throttled. ..."}` with a `Retry-After` header (the per-IP `join_group` budget, 10/hour, shared with the preview above and the board join endpoints, is spent).

A link with a gone creator is `404` whatever its other state, even if it is also expired or consumed. A link with a live creator still answers `410` for expired or consumed, so the two cases remain distinguishable to a token holder.

*(1.2+, #1940)* A shareable (`delivery: "link"`) link with the `admin` role answers `404` and nothing is written, the same as a revoked link. *(#2006)* An emailed `admin` invite sent before the cap is refused the same way. *(#2015)* So is a link whose stored role is outside the group roles; nothing is written and a single-use link stays unconsumed.

> **Added in 1.2**

If the caller is already a member of the link's group, a consumed single-use link returns `200` with the group, the same as any repeat join; the link is not re-stamped and the caller's role is unchanged.

> **Added in 1.2**

A join that arrives while the group is being deleted waits for the delete to finish and then answers `404`, with nothing written (#1638). *(1.3+, #3134)* A delete that is queued behind a join that is committing waits for it, and the join's response is built inside the same transaction. A group deleted right after the join commits therefore no longer turns that join into a `500`: the `201` or `200` answers with the group as the join left it.
