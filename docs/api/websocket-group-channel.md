# Follow a group over a WebSocket

Connect to the group channel and read its events.

## Group channel (since 1.1)

Pushes board create/update/delete events for boards that currently live in the group, letting the group page keep its board list live without polling.

### Connecting

```
ws://<host>/ws/groups/<group_id>/
```

Authentication uses the same two mechanisms as the board channel — session cookie, or a [ticket](websocket-connecting.md#ticket-authentication-since-12) for token-authenticated clients.

The server checks that the user is a member of the group or one of its ancestors before completing the handshake and closes with the same `4001` / `4003` codes on failure (since 1.3 the client receives the code; see [How a refused handshake reaches the client](websocket-connecting.md#how-a-refused-handshake-reaches-the-client)). *(1.2+)* Only a membership with one of the four roles (`admin`, `member`, `collaborator`, `viewer`) counts, as for the [group REST routes](groups.md#get-apiv1groups); owning the group is not enough on its own.

**Watch out:** *(1.2+)* `board.created` and `board.updated` are delivered only to subscribers who can open that board, judged as for [`GET /api/v1/boards/{id}/`](boards.md#get-apiv1boardsid) and the board channel.

- A group member whose own membership on one board grants no access (its stored role is not one of the four roles) does not receive that board's frames; the socket stays open and every other frame is delivered.
- A `board.created` or `board.updated` frame whose `data` has no integer `id` is not delivered to anyone.
- Whether a subscriber can open a board is re-evaluated with the [access re-check](websocket-delivery.md#access-re-check-and-eviction), so a change to their role on that board takes effect within the same window (about 7 seconds).
- `board.deleted` is not filtered: it carries only the board's identifiers.

### Event reference

| Event | Trigger | `data` shape |
|---|---|---|
| `board.created` | Board created in this group, imported into it, or moved into it from elsewhere | Full [board object](board-crud.md#get-apiv1boardsid) |
| `board.updated` | Board in this group renamed or otherwise edited; *(1.3+)* its owner changed, or its [example cards](board-crud.md#example-cards) were cleared | Full board object |
| `board.deleted` | Board deleted, or moved out of this group | `{ "board_uid": <string> }`, plus `board_id` on move-out |
| `board.star_changed` | A board in this group was starred or unstarred | `{ "uid": <string>, "user_id": <int>, "is_starred": <bool> }` |
| `group.created` | Subgroup created under this group, or this group itself created | Full [group object](group-crud.md#get-apiv1groupsid) |
| `group.updated` | The group or its listing changed (see below) | Full group object |
| `group.deleted` | Group deleted | `{ "id": <int> }` |
| `group.star_changed` | This group was starred or unstarred | `{ "id": <int>, "user_id": <int>, "is_starred": <bool> }` |
| `group.label.created` | Group shared label created | Full [group label object](group-crud.md#get-apiv1groupsidlabels) |
| `group.label.updated` | Group shared label renamed or recolored | Full group label object |
| `group.label.deleted` | Group shared label deleted | `{ "id": <int> }` |
| `member.added` | User joined this group via an invite link, or *(1.3+)* an admin of a parent group with no direct membership here received its ownership | Full [group membership object](group-members.md#get-apiv1groupsidmembers) |
| `member.updated` | Group membership role changed | Full group membership object; *(1.3+)* for an inherited row, `id` is `null` |
| `member.removed` | User removed from this group | `{ "user_id": <int> }` |
| `invite_link.created` | An invite link for this group was emailed to someone (new in 1.2) | `{ "id": <int> }` |
| `invite_link.revoked` | An invite link for this group was revoked | `{ "id": <int> }` |
| `ping` | Server keepalive, sent every 30 seconds | `{}` |

**Yes, but:** for board events.

- **`board.created`, `is_starred`:** It is sent only to the sockets of the user who made the change (creator, importer or mover), with that user's value; every other subscriber gets the payload without the `is_starred` key (since 1.2).
- **`board.created`, Django admin:** On a board created in, or moved into this group from, the Django admin there is no request, so the value that user receives is a constant `false`. Use `board.star_changed` for per-user star state.
- **`board.created`, imports:** A Visiban JSON/CSV import into this group also carries `import_options` (all five resolved booleans, added in 1.2).
- **`board.created`, imported dates:** `import_options` also has `shift_dates_from` as a `YYYY-MM-DD` string when the import sent it or applied the file's `date_anchor`, `shift_dates` when sent, and `shift_dates_to` when sent and applied (added in 1.2).
- **`board.created`, no `import_options`:** It is absent on ordinary creation, Trello imports, and move-in events.
- **`board.created`, `stage_counts`:** *(1.3+)* It includes [`stage_counts`](boards.md#get-apiv1boardsid) as of when the frame was sent. Card writes send no `board.updated`, so do not keep `stage_counts` current from these frames.
- **`board.updated`, owner:** *(1.3+)* The owner changes by a [deactivation transfer](admin.md#post-apiv1adminusersiddeactivate).
- **`board.updated`, `is_starred`:** It is sent only to the sockets of the user who made the change, with that user's value; every other subscriber gets the payload without the `is_starred` key (since 1.2). A client merging the payload keeps its own value. Use `board.star_changed` for per-user star state.
- **`board.updated`, Django admin:** On a board changed in the Django admin there is no request, so the value that user receives is a constant `false`.
- **`board.updated`, `stage_counts`:** *(1.3+)* It includes [`stage_counts`](boards.md#get-apiv1boardsid) as of when the frame was sent. Card writes send no `board.updated`, so do not keep `stage_counts` current from these frames.
- **`board.deleted`, payload:** An outright delete sends `{ "board_uid": <string> }`. A move-out sends `{ "board_uid": <string>, "board_id": <int> }` (the legacy integer is retained on move-out only because clients keyed by `board_id` need to find the row to remove). Treat `board_id` as optional.
- **`board.star_changed`:** It fires alongside the board-channel `board.star_changed`. Star is per-user state: delivered only to the sockets of the user in `user_id`, never to other subscribers. Clients should still filter on `user_id === me`.

For group events.

- **`group.created`, channels:** Creating a group fires on both the new group's channel and the parent's channel.
- **`group.created`, `is_starred`:** It is sent only to the sockets of the user who made the change, with that user's value; every other subscriber gets the payload without the `is_starred` key (since 1.2). Use `group.star_changed` for per-user star state.
- **`group.created`, omitted fields:** `ancestors` is not included, although `GET /groups/{id}/` returns it. `can_place_boards` is not included: it is per-viewer and REST-only. Neither `current_user_role` nor `current_user_role_source` is included *(1.3+)*.
- **`group.created`, `managed_by`:** *(1.3+)* `managed_by` (string or `null`) is included. The Visiban web client refetches the group on these events.
- **`group.updated`, edits:** Group renamed, board defaults changed, ownership transferred, or *(1.3+)* health status changed.
- **`group.updated`, move:** *(1.3+)* The group moved (`POST /groups/{id}/move/`, PATCH `parent` or an undo).
- **`group.updated`, ancestor role change:** *(1.3+)* A member role change on an ancestor changed this group's `custom_direct_count` (sent to each descendant where that member holds a direct row, within the same 500-frame bound as the `member.updated` frames).
- **`group.updated`, subgroup moved:** *(1.3+)* A subgroup of this group moved here or away. It is sent to the moved group's old and new parent, each with its own payload, whose `subgroup_count` changed; a top-level side gets none; the moved group itself gets its own frame as above.
- **`group.updated`, group above moved:** *(1.3+)* A group above this one moved, so the `custom_direct_count` this group lists for its own subgroups may have changed. It is sent to each group strictly below the moved group that has at least one subgroup, each with its own payload; a group in the moved subtree with no subgroups gets none.
- **`group.updated`, move order:** Those subtree frames come after the old and new parent's frames, ordered by depth and then id, and are counted with them within the same 500-frame bound, so the parents are never dropped for a deeper group.
- **`group.updated`, member change:** *(1.3+)* A member change (a join, an invite or confirmation grant, an ownership transfer, a removal or a role change, every caller of `broadcast_member_descendant_direct_rows`) changed the `custom_direct_count` of one of this group's direct subgroups.
- **`group.updated`, member change delivery:** That frame is sent to the parent of the group whose membership changed, whose own count may have changed, unless it is top-level, and to the parent of each descendant that gets the ancestor role change frame. It is one frame per parent per affected user, counted within the same 500-frame bound, with the changed group's parent counted first.
- **`group.updated`, `is_starred`:** It is sent only to the sockets of the user who made the change, with that user's value; every other subscriber gets the payload without the `is_starred` key (since 1.2). A client merging the payload keeps its own value. Use `group.star_changed` for per-user star state.
- **`group.updated`, constant `false`:** On a Django-admin ownership transfer there is no request, so the value the admin user receives is a constant `false`. *(1.3+)* The same holds for the `group.updated` a member change sends to a descendant, and for the parent frames of a move (and its subtree frames) or of those member changes: the acting user receives a constant `is_starred: false` there too.
- **`group.updated`, omitted fields:** `ancestors` is not included, although `GET /groups/{id}/` returns it. `can_place_boards` is not included: it is per-viewer and REST-only. Neither `current_user_role` nor `current_user_role_source` is included *(1.3+)*.
- **`group.updated`, `managed_by`:** *(1.3+)* `managed_by` (string or `null`) is included.
- **`group.updated`, web client:** The Visiban web client refetches the group on these events, and *(1.3+)* its subgroup and board lists, whose inherited health status may have changed. The subgroup refetch also carries each subgroup's "Custom (+N direct)" count, and an open History tab refetches its first page.
- **`group.updated`, parent payload:** A frame sent to a parent carries the parent's own payload, never the subgroup's, so a client that merges the payload by `id` stays correct.
- **`group.updated`, health:** A health status change is sent on this group's channel only, not to its subgroups' or boards' channels.
- **`group.deleted`, channels:** Sent on the group's channel and on each ancestor's (parent, grandparent and so on). *(1.3+)* A subgroup deleted with it (`Group.parent` cascades) is announced on that subgroup's own channel with its own `id`.
- **`group.star_changed`:** Per-user state: delivered only to the sockets of the user in `user_id`. Clients should still filter on `user_id === me`.

For `member.added` and `member.updated`.

- **`member.added`, naming:** Named to mirror the board channel's `member.added` so one frontend socket layer handles both.
- **`member.added`, board channel:** Unlike a removal, a join sends no board-channel `member.*` frame to the group's boards (see the note under [Member events](websocket-events-access.md#member-events)).
- **`member.added`, subgroups:** *(1.3+)* The subgroups that now list the new member inherited from this group get `member.updated` with that inherited row (see the `member.updated` bullets), not `member.added`.
- **`member.added`, source keys:** *(1.3+)* The payload has the members list's source keys of a direct row: `is_inherited: false`, `inherited_from: null`, `inherited_from_group: null` and `inherited_role` (the highest role the person holds on an ancestor, `null` when none). The owner-only `is_active` and `inherited_role_group` of the members list are not sent.
- **`member.updated`, ownership transfer:** *(1.3+)* Sent when a transfer through the API raises the new owner's lower direct role to `admin`, because they were an admin through a parent group.
- **`member.updated`, board channel:** Mirrors the board channel's `member.updated`. A role change sends no board-channel `member.*` frame to the group's boards (see the note under [Member events](websocket-events-access.md#member-events)).
- **`member.updated`, after a removal:** *(1.3+)* It is also sent on the channel of each subgroup below a group a user was removed from, when the subgroup keeps listing that user through a membership on an ancestor above the removed group: the subgroup's inherited row now takes its role and source from that farther ancestor.
- **`member.updated`, after a join or role change:** *(1.3+)* It is likewise sent on the channel of each subgroup that lists a user inherited from a group when that user joins the group or their role on it changes (including an ownership transfer, which leaves the new and the previous owner admins of the group).
- **`member.updated`, inherited row changes:** On a join the subgroup may not have listed the user before, on a role change the inherited row takes the new role, and on either the group becomes the row's source in place of any farther ancestor.
- **`member.updated`, subgroups not told:** A subgroup that lists the user through a membership of their own on it, or through another group's membership that gives the same or a higher role, gets no frame when its listing did not change. When a role is lowered or removed and another group's membership takes over, the frame carries that one.
- **`member.updated`, bounds:** Subgroups more than six levels below the changed group cannot inherit from it and are not told; one change tells at most 500 subgroups, and any beyond that converge on their next refetch.
- **`member.updated`, inherited payload:** It is that inherited row exactly as [`GET /api/v1/groups/{id}/members/`](groups.md) lists it on the subgroup (`id: null`, `is_inherited: true`, `inherited_from` the ancestor's name, *(1.3+)* `inherited_from_group` the ancestor as `{id, name}` and `inherited_role: null`), without the admin-only `has_all_content_access` key.
- **`member.updated`, clients:** A client that splices rows by `id` should refetch the members list on a frame whose `id` is `null`. The Visiban web app refetches on every `member.updated`, and *(1.3+)* an open History tab refetches too, since a role change records a History row on the group.
- **`member.updated`, direct row keys:** *(1.3+)* A role-change frame for a direct row carries the same source keys as the `member.added` frame (`inherited_role` is the highest inherited role, so a client can work out the role in effect without a refetch).
- **`member.updated`, descendants:** *(1.3+)* A role change on a group, a join, an invite or confirmation grant, an ownership transfer, or a removal also sends this direct-row frame on the channel of each descendant where that user holds a direct row, since the row's `inherited_role` may have changed (same 500-frame and depth bounds).
- **`member.updated`, counts:** *(1.3+)* Each such descendant also gets one `group.updated`, since whether its direct row still raises the user changes its `custom_direct_count`.

For `member.removed` and invite events.

- **`member.removed`, board channel:** It fires alongside the board-channel `member.removed` sent to each board the user lost access to. That one evicts their board socket, this one keeps the group members panel live for the admins watching it.
- **`member.removed`, board cap:** *(1.3+)* One removal sends that board-channel frame to at most 500 boards, lowest board id first.
- **`member.removed`, boards past the cap:** No frame is sent: the removed user's sockets there close at the [access re-check](websocket-delivery.md#access-re-check-and-eviction), other viewers' rosters keep the user until they re-read `GET /api/v1/boards/{id}/full/`, and the server logs a `WARNING` (`group member board eviction fan-out capped`) with the group id and the counts.
- **`member.removed`, own socket:** It also closes the removed user's own group-channel socket, mirroring the board channel's self-eviction. If this frame is lost, the [access re-check](websocket-delivery.md#access-re-check-and-eviction) still closes that socket.
- **`member.removed`, subgroups:** *(1.3+)* It is also sent on the channel of each subgroup below the group where the removed user lost access, because a subgroup's members list includes members inherited from its ancestors.
- **`member.removed`, which subgroups:** The subgroups that get it are the ones whose members list no longer shows the user, so a user with a site role that grants access to all content gets it too.
- **`member.removed`, subgroups that still list the user:** A subgroup that still lists the user (through a membership of their own on it or between it and the group, or a membership on an ancestor of the group) gets no frame, since the frame would close that user's socket. Where that listing's inherited role or source changed, the subgroup gets `member.updated` instead (since 1.3; see the `member.updated` bullets).
- **`invite_link.created`:** A refetch signal only: every group member receives it, including non-admins, so it carries only the link id. Admins refetch `GET /invite-links/` (admin-only) for the details, and non-admin clients should ignore it.
- **`invite_link.revoked`, delivery:** Also delivered to non-admin members; a refetch signal, like `invite_link.created`.
- **`invite_link.revoked`, automatic:** This includes an emailed link revoked automatically because its email could not be sent, or because its sender was deactivated (including via `PATCH /admin/users/{id}/`).
- **`invite_link.revoked`, lost admin rights:** *(1.2+)* It also fires when the sender lost group admin rights through a demotion, a removal or the clearing of their `can_access_all_content` flag via `PATCH /admin/users/{id}/`: once for each of their unused links in that group and its subgroups they can no longer administer.
- **`invite_link.revoked`, deleted or moved:** Also fired when the creator's account is deleted, and *(1.2+)* when a `parent` change on `PATCH /groups/{id}/` leaves a link's creator without admin rights over the moved subtree (unused links only; a consumed single-use link is left alone).

A board that moves between groups emits two events atomically (single `transaction.on_commit` callback): `board.deleted` on the old group's channel and `board.created` on the new group's channel.

- A board moved out of a group to personal sends only the `board.deleted`, and a personal board moved into a group sends only the `board.created`.
- Since 1.2 this is the same whether the move is made with [`POST /api/v1/boards/{id}/move-group/`](boards.md#post-apiv1boardsidmove-group) or by changing `group` with `PATCH`/`PUT /api/v1/boards/{id}/` or in the Django admin.
- The board channel receives `board.updated` for a group move either way.

Personal boards (no group) do not emit events on any group channel.
