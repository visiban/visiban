# Create and configure groups

List, create, update, and delete groups and their hierarchy.

## Groups

### `GET /api/v1/groups/`
**Response** — the standard [paginated envelope](index.md#pagination) `{ "count", "offset", "page_size", "results": [ ...groups ] }`. It accepts `?offset` (default `0`) and `?page_size` (default `50`, max `200`); read the groups from `results`, not from the top level.

**Ordering.** `?ordering=<field>` sorts the list; prefix `-` for descending (see [Ordering](index.md#ordering)).

- **Accepted fields:** `id`, `name`, `description`, `owner`, `parent`, `created_at`, `default_board_member_role`, `allowed_priorities`, `labels`, `health_status`, `health_status_changed_at`, `health_status_changed_by`, `health_status_note`, `health_review_days`.
- Sorting by `labels` repeats a group once per group label; it is kept only for backward compatibility.
- Any other value is ignored and the default order applies.

List all groups accessible to the current user: groups they belong to, their subgroups, and the ancestors of those groups (so a client can render the path to a subgroup).

**Which memberships count.** *(1.2+)* Only a membership with one of the four roles (`admin`, `member`, `collaborator`, `viewer`) counts.

- A stored membership with any other role value (one no API accepts, written by a direct database edit or an older import) grants no group access, lists no group, and does not admit the user to the [group channel](websocket-group-channel.md#group-channel-since-11), the same as it grants no board role.
- Owning a group without such a membership does not list it either; every owner holds an `admin` membership, see [Members](group-members.md#members).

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
      "member_preview": [],
      "health_status": null,
      "effective_health_status": null,
      "health_status_source": null,
      "health_status_changed_at": null,
      "health_status_changed_by": null,
      "health_status_note": null,
      "health_review_days": null,
      "health_review_due_at": null,
      "managed_by": null,
      "current_user_role": null,
      "current_user_role_source": null
    }
  ]
}
```

!!! note "Response shape differs from `GET /api/v1/groups/{id}/`"
    The list endpoint returns a leaner group object that **omits** `ancestors`; only the single-object retrieve (`GET /api/v1/groups/{id}/`) returns it, so reading `entry.ancestors` from the list gives `undefined`. Fetch the single group for the ancestor chain.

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
- **`can_place_boards`:** placing covers three things: create one through [`POST /groups/{id}/boards/`](group-boards.md#post-apiv1groupsidboards), move one in with `POST /boards/{id}/move-group/`, or import one into it. See [Board placement](#board-placement-can_place_boards).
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

### `PUT /api/v1/groups/{id}/` / `PATCH /api/v1/groups/{id}/`
Update group fields. Both `PUT` and `PATCH` are accepted. Requires group admin.

**Writable fields:** `name`, `description`, `parent`, `health_status` *(1.3+)*, `default_board_member_role`, `allowed_priorities` (both deprecated). The latter two duplicate what [`PATCH /groups/{id}/board-defaults/`](#board-defaults) does — either endpoint can set them.

**Changing `parent`** *(1.2+)*. Sending the group's current `parent` value is not a change and needs nothing beyond group admin.

A change is accepted only when, in this order:

1. **Authority over the group's place in the tree** — required for every change, to another group or to top level (`"parent": null`): the caller is an admin of a current ancestor that is also the new parent or above it, or has access to all content. When no ancestor is, because the group goes to top level or to another tree, the caller must be an admin of its current top-level group.

    - With `Company > Engineering > Platform`, an admin of Engineering can move Platform to another place inside Engineering. Moving it elsewhere in Company, to another tree or to top level needs an admin of Company.
    - *(1.3+)* A `parent` that does not exist, or that the caller cannot see, is judged as another tree: `403` without that standing, `400` with it.

    - An admin of the group itself cannot change its parent, and *(1.3+)* neither can its owner without one of those.
    - A top-level group has no ancestors, so *(1.3+)* an admin of the group itself (or a user with access to all content) can move it under another group.
2. **Admin of the new parent** — when moving under another group: the caller is also an admin of the new parent group (directly or through one of its ancestors), the same check `POST /api/v1/groups/` applies to a new subgroup.
3. **Structure** — the new parent is not the group itself or one of its subgroups, and the resulting tree is at most 6 levels deep, counting the moved group's own subgroups.

Changing `parent` revokes unused invite links in the moved subtree whose creator no longer administers the link's group through the new ancestor chain (see [Invite links](group-invites.md#invite-links)).

*(1.3+)* After those rules pass, an installed extension can still refuse the move (a directory-managed group, for example): `403 Forbidden` with `{"detail": "<reason>", "code": "group_move_refused"}`, and nothing in the request is saved. Without an extension this never happens.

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

An update that arrives while the group is being deleted waits for the delete to finish and then answers `404`, with nothing written. A `parent` that is deleted meanwhile answers the unknown-parent `400`.

### `DELETE /api/v1/groups/{id}/`
Delete a group. Requires the group owner, who must also hold an admin membership on the group itself, or a user with access to all content (`can_access_all_content`). The `is_site_admin` flag alone does not grant it.

*(1.3+)* The owner must hold an admin membership on the group itself; ownership alone, or a membership on a subgroup or an ancestor, is not enough, and the caller gets the same `403`.

*(1.3+)* Deleting a subgroup also needs admin on one of its ancestors. While the subgroup or a group inside it holds boards, that must be its top-level group (or the caller has all-content access), because those boards become personal. A top-level group needs neither.

- A group member who is not the owner gets `403 Forbidden` with `{"detail": "Only the group owner can delete this group."}`.
- *(1.3+)* An owner with no admin role on an ancestor of the subgroup gets `403 Forbidden` with `{"detail": "You must also be an admin of a group above this subgroup to delete it."}`.
- *(1.3+)* An owner who is an admin above the subgroup, but not of its top-level group, gets `403 Forbidden` while the subtree holds boards, with a `detail` that says so. Move the boards to a group above it first.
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
- Each of those boards receives `board.updated` on its [board channel](websocket-connecting.md#board-channel) with `group`, `group_name` and `group_detail` cleared, recorded in its change feed.

## Subgroups

List and create the groups nested under a group.

**Why it matters:** members of a parent group see every descendant subgroup, not only those they were added to directly.

### `GET /api/v1/groups/{id}/subgroups/`
List direct subgroups of this group that are visible to the requesting user. Requires membership in this group or any ancestor group. Visibility follows the RBAC inheritance model: members of a parent group see all descendant subgroups (not only subgroups they have been added to directly) — see [Role Inheritance](../features/rbac/inheritance.md#visibility-of-descendant-groups) for the full rule.

**Response** — array of `Group` summary objects (same shape as the list endpoint; `ancestors` is omitted for parity with `GET /api/v1/groups/`).

### `GET /api/v1/groups/{id}/subgroups/paged/`

> **Added in 1.3**

The same subgroups as `GET /api/v1/groups/{id}/subgroups/`, with the same access rule and row shape, returned in pages. Ordered by subgroup `id`, oldest first, so a rename does not move a row and a new subgroup is added at the end.

**Query parameters**

| Param | Notes |
|---|---|
| `offset` | Zero-based row offset (default `0`). An invalid or negative value is treated as `0`. |
| `page_size` | Rows per page (default `50`, max `200`) |

**Yes, but:**

- **`page_size`:** an invalid, zero or negative value uses the default; a larger value is capped at `200`.

**Response** — `{count, offset, page_size, results}`, the standard [paginated envelope](index.md#pagination).

## Favorites

Star and unstar groups for the current user.

**Watch out:** starring needs membership in the group, not just authentication.

### `POST /api/v1/groups/{id}/star/`
Star (favorite) a group. Requires group membership (any role) — not just authentication. Takes no request body.

**Response** `201 Created` with `{ "starred": true }` when the group was not starred yet, `200 OK` with the same body when it already was.

> **Added in 1.2**

A star that arrives while the group is being deleted waits for the delete to finish and then answers `404`, with nothing written.

### `DELETE /api/v1/groups/{id}/star/`
Unstar a group. Requires group membership (any role) — not just authentication. Returns `204 No Content`.

### `GET /api/v1/groups/?starred=true`
List only starred groups for the current user.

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

A `PATCH` that arrives while the group is being deleted waits for the delete to finish and then answers `404`, with nothing written.

## Group shared labels

List, create, and manage the group's shared label library.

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

A create that arrives while the group is being deleted waits for the delete to finish and then answers `404`, with nothing written.

### `PATCH /api/v1/groups/{id}/labels/{label_id}/`
Update a group shared label name or color. Requires group admin. `color` must be hex (`#RRGGBB` or `#RGB`) since 1.3; see [Color values](boards.md#color-values).

> **Added in 1.2**

An update that arrives while the group is being deleted waits for the delete to finish and then answers `404`, with nothing written. The same `404` answers an update of a label deleted while it waited.

### `DELETE /api/v1/groups/{id}/labels/{label_id}/`
Delete a group shared label. Requires group admin. Does **not** remove the label from boards that already inherited it.
