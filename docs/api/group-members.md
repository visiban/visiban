# Manage group members and ownership

List and manage who belongs to a group, directly or by inheritance. A member's role on the group decides which of the endpoints below they can call.

## Members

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
| `inherited_role` | string / null | *(1.3+)* On a direct row, the highest role the person inherits from an ancestor group |
| `has_all_content_access` | boolean | Whether the member has all-content access, which resolves to full access and overrides `role` |
| `is_site_admin` | boolean | Whether the member is a site admin |
| `is_active` | boolean | *(1.3+)* Whether the member's account is active |
| `inherited_role_group` | object | *(1.3+)* `{ "id": 3, "name": "Acme Corp" }` of the ancestor group that `inherited_role` comes from |

**Yes, but:**

- **`id`:** an inherited member's access comes from an ancestor group's membership rather than a direct row on this group. Callers must not assume this field is always an integer.
- **`id`, owner:** a group's owner holds a direct `admin` `GroupMembership` row. It is created with the group and kept by [Transfer ownership](#transfer-ownership) (which gives the new owner that row if they were an admin only through a parent group, and keeps the previous owner as an admin), and the owner's membership cannot be removed or demoted.
- **`id`, upgrades:** Upgrading restores that row on any group whose owner lacked it, promoting an existing membership or adding one, so the owner's `id` here is not `null` *(1.2+)*.
- **`id`, site admins:** a site admin with no membership of their own does not appear in this list at all.
- **`inherited_role`:** the value is `admin`, `member`, `collaborator` or `viewer`, or `null` when they inherit nothing. `role` is the stored direct role; the role in effect is the higher of the two. Always `null` on an inherited row.
- **`has_all_content_access`:** Present on every row only when the requesting user is a group admin and a site admin (`is_site_admin` or all-content access) *(1.3+)*; omitted otherwise.
- **`is_site_admin`:**
    - Only a site admin can change or remove a site admin's membership ([`PATCH`](#patch-apiv1groupsidmembersuser_id) and `DELETE` answer `403` for anyone else), so clients use it to withhold those controls.
    - Present on direct rows (`is_inherited: false`) only when the requesting user is a group admin *(1.3+)*; omitted on inherited rows and for other readers.
- **`is_active`:** Present only when the requesting user is the group owner, on direct rows and on inherited rows whose `role` is `admin`; a deactivated account can't receive [ownership](#transfer-ownership). Omitted on the role-change response and `member.*` events.
- **`inherited_role_group`:** Present only when the requesting user is the group owner, on direct rows whose `inherited_role` is not `null`. Omitted on the role-change response and `member.*` events.

### `GET /api/v1/groups/{id}/members/paged/`

> **Added in 1.3**

The same members as `GET /api/v1/groups/{id}/members/`, with the same access rule and the same per-row fields (including `has_all_content_access` and `is_site_admin`, for the same readers), returned in pages. Requires group membership.

**Query parameters**

| Param | Notes |
|---|---|
| `offset` | Zero-based row offset (default `0`). An invalid or negative value is treated as `0`. |
| `page_size` | Rows per page (default `50`, max `200`) |

**Yes, but:**

- **`page_size`:** an invalid, zero or negative value uses the default; a larger value is capped at `200`.

**Response** — `{count, offset, page_size, results}`, the standard [paginated envelope](index.md#pagination).

Rows are ordered direct members first, then inherited members by ancestor distance (nearest first), and by membership `id` within each.

- A user is listed once: as a direct member if they have a direct row, otherwise from the ancestor that gives them the highest role (the nearest one, for equal roles).
- This order differs from the bare list's, which is not guaranteed to be stable.
- A membership added or removed during a walk shifts the rows after it, as with any offset-paginated endpoint.

### `PATCH /api/v1/groups/{id}/members/{user_id}/`
Change a member's role. Requires group admin.

- Cannot modify the membership of a site admin who is a member of the group.
- The target must already have a membership in the group (the role of an inactive member can be changed).
- Otherwise the response is the same `404 Not Found` whether the id is unknown, belongs to an inactive user, or belongs to an active user who is not a member.

**Request** `{ "role": "admin" }` (`role` is required and is the only key read)

Valid roles: `admin`, `member`, `collaborator`, `viewer`

**Response** `200 OK` with the membership `{ "id", "user", "role", "joined_at" }` plus, *(1.3+)*, the same source keys a direct row of `GET .../members/` carries: `is_inherited` (`false`), `inherited_from` and `inherited_from_group` (both `null`) and `inherited_role` (the highest role the person inherits from an ancestor group, or `null`). It is the same payload as the `member.updated` frame.

Since 1.2, a request body that is not a JSON object returns `400 Bad Request`. A non-numeric `{user_id}` in the path is `404`.

> **Added in 1.2**

Changing a member's role away from `admin` revokes their unused [invite links](group-invites.md#invite-links) in this group and its subgroups that they can no longer administer (for example through another admin membership on an ancestor). Each revoked link emits `invite_link.revoked` on its group's channel, and frees its slot under the 5-active-link cap.

It also turns off the public [board share links](boards.md#board-sharing) the member enabled on boards where they are no longer a board admin by another route. Each affected board receives a `board.updated` event and, *(1.3+)* for board admins only, a [`share_link.updated`](websocket-events-access.md#share-link-events-since-13) event.

A role change that would demote the group owner, or demote the group's last active admin, returns `400 Bad Request` with a `detail` message and a machine-readable `code`, and writes nothing:

| `code` | `detail` | Condition |
|---|---|---|
| `group_owner_protected` | `The group owner's membership cannot be removed or demoted. Transfer ownership first.` | The target is the group owner |
| `group_last_admin` | `A group must keep at least one admin.` | The target is the group's last active admin |
| `below_inherited_admin` | *(1.3+)* refusal text (may be reworded) | The new role would be a direct role below an admin role the target inherits from an ancestor group |

Branch on `code`, not on the `detail` text, which may be reworded. Other `400`s from this endpoint (a missing or invalid `role`, a body that is not a JSON object) carry `detail` only.

Setting the owner's role to `admin` is accepted. Only active admins count toward the minimum; a deactivated admin does not. The check runs under row locks, so two requests that would each demote a different one of two admins cannot both succeed.

A role change that arrives while the group is being deleted waits for the delete to finish and then answers `404`, with nothing written. The same `404` answers a role change whose membership was removed while it waited.

### `DELETE /api/v1/groups/{id}/members/{user_id}/`
Remove a member. Requires group admin, and cannot remove a site admin who is a member of the group. Returns `204` when the membership is removed.

**When it is refused or waits:**

- *(1.2+)* A removal that arrives while the group is being deleted, or while another removal of the same member is in flight, waits for it to finish and then answers `404`, with nothing written.
- *(1.2+)* Removing the group owner, or the group's last active admin, returns `400 Bad Request` with the same `{detail, code}` body as `PATCH` above, `code` being `group_owner_protected` or `group_last_admin`. The owner leaves through [Transfer ownership](#transfer-ownership) or by deleting the group.
- The `400` for the last admin also applies when the remaining admins are deactivated, because only active admins count.
- With no membership the response is the same `404 Not Found` as for `PATCH`. An inactive member can be removed.

**Side effects:**

- *(1.2+)* The removed member's unused invite links in this group and its subgroups that they can no longer administer are revoked, with an `invite_link.revoked` event per link.
- *(1.2+)* Removing an admin membership also turns off the public [board share links](boards.md#board-sharing) the member enabled on boards where they are no longer a board admin by another route, with a `board.updated` event per board and, *(1.3+)* for board admins only, a [`share_link.updated`](websocket-events-access.md#share-link-events-since-13) event per board.

*(1.2+)* Deleting a user account removes all of that user's group memberships, so the Django admin's user delete applies the same minimum: it refuses to delete the last active admin of a group, or, in a bulk delete, every active admin of one. See [Django admin](../administration/django-admin.md).

## Transfer ownership

Hand a group to another admin.

Owner-only actions, such as deleting the group, follow the owner.

**Watch out:** only the current owner can transfer, and `confirmation` must match the group name exactly.

### `POST /api/v1/groups/{id}/transfer-ownership/`
Transfer group ownership to another user. Requires the **current owner** (not just admin), who must also hold an admin membership on the group itself. There is no API route for administrators; a superuser can transfer a departed owner's group from the Django admin (see [Transferring a group's ownership](../administration/django-admin.md#transferring-a-groups-ownership)).

**Request**
```json
{ "new_owner_id": 42, "confirmation": "Engineering" }
```

- `new_owner_id` — the user ID of the new owner; must already be an **admin** of this group, and *(1.3+)* be an active account. *(1.3+)* An admin role inherited from a parent group counts
- `confirmation` — must exactly match the group's name (case-sensitive) to prevent accidental transfers

Since 1.2, a `new_owner_id` that is not an integer, or is beyond the 64-bit integer range, returns `400 Bad Request`. A body that is not a JSON object was already a `400` for the group owner. *(1.3+)* The caller's access is checked first: a caller with no access gets `404` and a non-owner gets `403`, whatever the body.

*(1.3+)* The current owner must hold an admin membership on the group itself; a group whose owner lacks one is repaired by a superuser from the Django admin, as above.

The previous owner becomes a regular admin after transfer. Returns the updated group object.

*(1.3+)* A new owner who was an admin only through a parent group also gets a direct `admin` membership on this group, in the same transaction:

- With no direct membership here, one is created, and the [group channel](websocket-group-channel.md#group-channel-since-11) gets `member.added`.
- A lower direct role is raised to `admin`, and the group channel gets `member.updated`.

**Error responses**
- `403 Forbidden` — you are not the current owner, or *(1.3+)* you are the owner but do not hold an admin membership on this group itself
- `400 Bad Request` — request body is not a JSON object
- `400 Bad Request` — confirmation does not match group name
- `400 Bad Request` — `new_owner_id` has no membership on this group and is not an admin of a parent group
- `400 Bad Request` — `new_owner_id` has a direct membership but is not an admin, here or through a parent group
- `400 Bad Request` *(1.3+)* — `new_owner_id` is a deactivated account (`New owner must be an active user.`)
- `400 Bad Request` — the group's owner changed while the request was being processed (`Only the group owner can transfer ownership.`)
- `404 Not Found` *(1.2+)* — the group was deleted while the request waited for it
