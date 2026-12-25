# WebSocket events: members, invites, sharing and integrations

Events for board members, invite links, the public share link, Git Lens connections and webhooks.

**Why it matters:** who receives a frame, and what it carries, differs between these events.

### Member events

| Event | Trigger | `data` shape |
|---|---|---|
| `member.added` | User added to board — by an admin, or by redeeming a [board invite](boards.md#board-invites) (since 1.2) | Full `BoardMembershipSerializer` object |
| `member.updated` | Member role or moderator flag changed | Full `BoardMembershipSerializer` object |
| `member.removed` | User removed from board | `{ "user_id": <int> }` |

**Yes, but:**

- **`member.added`, invites:** When the member joined through an invite it also carries `"invite": { "id": <int>, "created_by_id": <int or null> }` (additive, since 1.2), for `admin` / `site_admin` subscribers only (see the note below).

!!! note "`is_moderator` is filtered per-recipient"
    On `member.added` and `member.updated`, the `is_moderator` field is stripped from the broadcast payload for non-`admin` / non-`site_admin` subscribers (consistent with the REST response filtering, #978) — **except on the row that is the subscriber's own membership**, which always carries the field so a member promoted to moderator sees their own entitlement over the socket (#1191, mirroring the `/full/` self-row exception from #1173). Every other row stays stripped for a non-admin subscriber.

    `is_site_admin` (since 1.2) is sent only to `admin` / `site_admin` subscribers, with no self-row exception — see [Members](boards.md#members).

    `invite` on an invite-redemption `member.added` (since 1.2) is sent only to `admin` / `site_admin` subscribers, with no self-row exception (#1677). It exists so an admin's open invite list can refetch; other subscribers receive the membership row without it.

    **Which role the filter uses (since 1.2).** The subscriber's role is resolved when the socket connects and re-resolved from the database whenever a `member.added` or `member.updated` frame is about the subscriber themselves.

    - A board admin demoted to viewer therefore stops receiving `is_moderator` and `is_site_admin` on other members' rows starting with the demotion frame itself, and a promoted subscriber gains them, without reconnecting.
    - If the re-resolved role grants no access to the board, the server closes the socket.
    - Some role changes publish no `member.*` frame on the board channel: joining a group, a group-membership role change or ownership transfer, or a change to the user's all-content access. These take effect at the server's periodic access re-check (see [Access re-check and eviction](websocket-delivery.md#access-re-check-and-eviction)).
    - They apply to the first frame forwarded after the socket's re-check window lapses, at most about 7 seconds after its last successful check. Until the re-check runs, a demoted admin can still receive the admin-only fields for up to that window.
    - Moving a board to another group, moving a group under another parent and deleting a group re-check the affected sockets at once instead (*1.3+*); see [Access re-check and eviction](websocket-delivery.md#access-re-check-and-eviction).

    The [change feed](events.md) applies the identical gate when the same event is read back over REST, so replaying from a cursor cannot surface a field the socket withheld.

**Watch out:** a change to a user's **group** membership sends no `member.*` frame on the board channel except removal. Joining a group (by invite link or at registration), a role change on a group, and a group ownership transfer are sent only on the [group channel](websocket-group-channel.md#group-channel-since-11).

Every board in that group and its subgroups lists the user, with a role taken from the nearest group they belong to, but no `member.added` or `member.updated` frame announces it:

- Until a client re-reads `GET /api/v1/boards/{id}/full/`, its roster lacks a user who joined, or shows their old role.
- A user whose own role changed this way keeps the old `current_user_role` until that re-read, although the server enforces the new role at once and the socket applies it within the [access re-check](websocket-delivery.md#access-re-check-and-eviction) window.
- The Visiban web app re-reads on reconnect, on tab focus and on **Refresh board** (see [Missed frames](websocket-delivery.md#missed-frames)).
- A demotion, or a join that lowers a role below admin, can still send board-channel `board.updated` and `share_link.updated` for the public share links that lapse with the admin role; those frames report the link, not the roster.

This is by decision (see [Decision record](../adr/0025-group-membership-board-frames.md#group-membership-board-frames)):

- It is not a security gap, because access is re-checked within about 7 seconds.
- Sending these frames would add a per-board fan-out on every group join.
- No one has reported a stale roster.

The payload shape is a secondary consideration: `member.added` and `member.updated` carry a board membership row with a numeric `id`, and a group-inherited member has no such row.

**Watch out:** three changes to *where a board sits* in the group tree also change its roster without a `member.*` frame on the board channel. Each board lists the members of its group and that group's ancestors, so moving a board, or moving the group above it, changes who is listed and with which role:

| Change | Board-channel frames today | Stale until the client re-reads `GET /api/v1/boards/{id}/full/` |
|---|---|---|
| A board moved to another group | `board.updated` with the new `group` and `group_name` | The roster lacks members of the new group and its ancestors. |
| A group re-parented | None on the boards of the moved subtree | The roster lacks members of the new ancestors. |
| A group deleted | `board.updated` on each board of the deleted subtree | The roster still lists the users whose role came through the deleted group. |

**Yes, but:**

- **A board moved to another group:** The move is `POST /api/v1/boards/{id}/move-group/`, or `PATCH /api/v1/boards/{id}/` with `group`. A user who belongs to both trees shows the role from the old one.
- **A group re-parented:** The call is `PATCH /api/v1/groups/{id}/` with `parent`. The share-link frames described below are still sent. A user whose nearest group is now a new ancestor shows the role from the old one.
- **A group deleted:** The call is `DELETE /api/v1/groups/{id}/`. `group` is `null` in the frame (the board survives as a personal board). Direct board members, the owner and users with all-content access keep their role, because a board membership outranks a group role.

A user whose own role changed this way keeps the old `current_user_role` until that re-read, although the server enforces the new role on their next request. As with a group join, a move can also send `board.updated` and `share_link.updated` for public share links that lapse with an admin role; those frames report the link, not the roster.

The Visiban web app merges `board.updated` without re-reading the roster, so it converges on the same re-reads as above: reconnect, tab focus and **Refresh board**. A client that needs a current roster sooner can re-read `/full/` when a `board.updated` frame changes `group`.

This is by decision, for the same reasons as a group join (see [Decision record](../adr/0025-group-membership-board-frames.md#group-tree-move-board-frames)):

- It shows one user a stale list.
- A frame per affected board and user would be a larger fan-out than a join, since one move can change every member of a subtree.
- No one has reported a stale roster.

### Invite events (since 1.2)

Emitted by the [board invite](boards.md#board-invites) endpoints. Refetch
signals only: every board subscriber receives them, including non-admins, so
they carry only the invite id.

- Admin clients refetch `GET /boards/{id}/invite-links/` (board admin only) for
  the details.
- A site-admin client showing every board's invites may instead refetch
  `GET /api/v1/admin/board-invite-links/`.
- Other clients should ignore them.

Same names as the group channel's invite events.

| Event | Trigger | `data` shape |
|---|---|---|
| `invite_link.created` | A board admin emailed an invite to someone, or created a shareable invite link | `{ "id": <int> }` |
| `invite_link.revoked` | An invite was revoked — by a board admin, by a site admin from the admin board invite list, automatically because its email could not be sent, or because its sender was deactivated | `{ "id": <int> }` |

**How it works:** A redeemed invite publishes no event of its own: the `member.added` frame it
causes carries the invite id when a membership was created. When redeeming
creates no membership — the person already had equal or higher access — the
invite is still consumed but **no frame is sent at all**, so an admin's open
invite list keeps showing it as pending until it is next fetched.
`GET /boards/{id}/invite-links/` is authoritative; refetch it on open.

These rows are also stored in the board's [change feed](events.md), where any
board member can read them — with the same `{ "id": <int> }` payload and
nothing more.

### Share link events (since 1.3)

Emitted when the board's [public share link](boards.md#post-apiv1boardsidshare)
is enabled, rotated or revoked, and when its expiry is edited in the Django
admin. It is also emitted when the server turns the link off on its own:

- when the admin who enabled it loses admin rights on the board, or their
  account is deactivated or deleted;
- when the public page refuses a link that has no recorded enabler.

**Admin-only:** the server sends the frame only to sockets whose user is a board
`admin` or `site_admin`, re-checked with the same access check every frame gets
(see [Access re-check and eviction](websocket-delivery.md#access-re-check-and-eviction)). Other
subscribers receive nothing, and their socket stays open. The
[change feed](events.md) applies the same rule to its rows.

| Event | Trigger | `data` shape |
|---|---|---|
| `share_link.updated` | A board admin enabled, rotated or revoked the share link; a Django admin user changed the link's expiry; or the server turned the link off because its enabler lost admin standing on the board | `{ "board_uid": <string>, "active": <bool>, "expires_at": <string or null>, "issued_at": <string or null> }` |

`active` and `expires_at` hold the values `GET /api/v1/boards/{id}/full/`
returns as `share_link_active` and `share_token_expires_at`. The names differ
because those two keys are removed from every frame, this one included.

`expires_at` is an ISO-8601 timestamp, or `null` for a link that never expires
and whenever `active` is `false`. A link past its expiry stays `active: true`
until it is rotated or revoked, as on `/full/`; no frame is sent when a link
expires.

`issued_at` tells a rotation apart. A rotation replaces the link but leaves
`active` at `true`, and with a never-expiring link `expires_at` does not change
either.

- On the frame for an enable or a rotate, `issued_at` is the ISO-8601 time the
  new link was issued. It is the same value the share action returned to its
  caller as `share_token_issued_at`.
- On every other change (a revoke, a server-side clear, an expiry edit) it is
  `null`, because no new link was issued.
- A client that is still showing a link it received can compare the two values:
  a non-null `issued_at` later than the one its own request returned means that
  link was replaced and no longer works.
- Compare the times, not just equality: the links of one board are issued one at
  a time, so a newer link always has a later `issued_at`, and a delayed frame
  for an older link can arrive after the response for a newer one.
- `issued_at` is a timestamp, not derived from the token.

The payload never carries the token: show it to the admin from the share
action response, once. Nor does it carry the admin who enabled the link.
`share_link.updated` rows in the [change feed](events.md) are stored with no
actor, so their `actor_id` and `actor` are `null`.

Each of these changes also sends `board.updated`, as before 1.3. That frame
cannot carry the share state, so clients should read it from
`share_link.updated`.

- On an enable, rotate, revoke or server-side clear, that `board.updated` has no
  acting user: its row in the change feed has a `null` `actor_id` and `actor`,
  and its payload omits `is_starred` for every subscriber, so a client merging
  it keeps its own value.
- A change to a board's group or owner that also clears a link sends its own
  ordinary `board.updated` as well, which keeps its actor.

The Visiban web app merges this event into the open board, so the **Sharing**
tab follows another admin's change without a reload, even while it is open. If
the tab is still showing a link that was then revoked or rotated elsewhere, it
removes that link and says why.

### Git Lens events (since 1.2)

Emitted by the [Git Lens](git-lens.md) connection endpoints. They ride the
**board** channel, not a channel of their own, so a board member with the Lens tab open
sees it appear or disappear without a reload.

These two events and their payloads are part of the frozen 1.x WebSocket contract, even though the Git Lens REST endpoints remain experimental. Fields may be added but never removed or renamed.

| Event | Trigger | `data` shape |
|---|---|---|
| `lens_connection.configured` | Lens connection created or reconfigured on this board (admin only) | Full `LensConnectionSerializer` object (its `created_by` is `null` if the configuring user has since been deleted) |
| `lens_connection.removed` | Lens connection deleted from this board (admin only) | `{ "board_uid": <string>, "board_id": <int> }` |

**Yes, but:**

- **`lens_connection.removed`, when:** It is sent only when a connection existed: a `DELETE` with nothing to remove still answers `204` but emits nothing.
- **`lens_connection.removed`, ids:** `board_uid` is sent since 1.3 and matches the other terminal events, such as `board.deleted`; key on it. `board_id` is **deprecated** since 1.3 and stays in the payload until a major release.

### Webhook events (since 1.3)

Emitted when one of the board's [outbound webhooks](webhooks.md) changes: a
board admin created, edited, re-pointed, turned off, turned on, rotated,
ended a secret overlap on or deleted it, or the dispatcher turned it off, saw
it start failing, or saw it recover. A failing webhook announces its first
failure only, not every retry. **Admin-only**, like `share_link.updated`: the
server sends the frame only to sockets whose user is a board `admin` or
`site_admin`, with the role re-checked on every frame.

The frame is an **invalidation**, not a copy of the webhook: refetch
[`GET /api/v1/boards/{id}/webhooks/`](webhooks.md) for the row. It never
carries the URL, the host, the label, a secret or a signature.

Unlike every other board event it is **not stored in the
[change feed](events.md)** and has no `event_id`, so a frame missed while
disconnected is not replayed: refetch the list after a reconnect (the Visiban
web app also refetches when its window regains focus). A webhook never receives
this event: it is not in `subscribable_event_types`.

| Event | Trigger | `data` shape |
|---|---|---|
| `webhook.changed` | A webhook on this board was changed by a board admin or by the dispatcher (see above) | `{ "id": <int>, "status": "active" \| "failing" \| "disabled" \| "deleted", "reason_code": <string>, "consecutive_failures": <int>, "changed_by": <int or null>, "at": <string> }` |

**Yes, but:**

- **`webhook.changed`, fields:** `reason_code` is the webhook's `disabled_reason` (`""` while enabled). `changed_by` is the acting user's id, `null` for the dispatcher. `at` is an ISO-8601 timestamp.
