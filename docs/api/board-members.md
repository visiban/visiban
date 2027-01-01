# Board members, invites and sharing

Add and remove members, send invite links, and share a board by public link.

**Why it matters:** these calls decide who can see the board, including people without an account.

## Members

To check how the board renders for one member, see [Preview as a member](board-export.md#post-apiv1boardsidpreview).

### `POST /api/v1/boards/{id}/members/`
Add or update a board member. Requires board admin: a caller with no access gets `404`, a member below admin gets `403`. Cannot modify a site admin's existing board membership (the same restriction as `DELETE` below); a site admin with no membership on the board is added like any other active user.

For a caller who is not a site admin, the response (and the `member.added` / `member.updated` event) omits `is_site_admin` for every target. `is_site_admin` is therefore optional here (not in the OpenAPI `required` list): a site-admin caller gets it, others do not.

When the target is a site admin with no direct membership, the stored role is the higher of the requested role and the role the user already holds through a group, so the new membership never lowers it. Any other user's new direct membership keeps its ordinary precedence over a group-inherited role.

*(1.3+)* A request that would store a role below `admin` for a user who is already an admin of the board through its group (or a parent group) returns `400 Bad Request` with `"code": "group_admin_role_floor"` and writes nothing. Branch on `code`. Raising the stored role to `admin`, or a request that leaves the stored role as it is, is accepted, and removing a direct membership returns the user to their group role.

*(1.3+)* A request that would give the board owner a stored role below `admin` returns `400 Bad Request` and writes nothing, for every caller including site admins:

```json
{"detail": "The board owner's membership cannot be removed or demoted. The owner keeps admin access to the board while they own it.", "code": "board_owner_protected"}
```

Branch on `code`, not on `detail`, which may be reworded. That covers naming a lower `role` for the owner, and adding an owner who has no membership row without `role` (a new row defaults to `member`).

Setting the owner to `admin` is accepted, and so is a request that names no `role` for an owner who already has a row (it keeps the stored role, so it is not a demotion). The owner holds `admin` through board ownership whatever the row says. The other `400`s from this endpoint carry `detail` only.

Since 1.2, a request body that is not a JSON object returns `400 Bad Request`. A `user_id` that is present but not an integer, or is beyond the 64-bit integer range, is a `400` too. An omitted `user_id` still answers `404`.

**Request** `{ "user_id": 42, "role": "member", "is_moderator": true }`

| Field | Required | Description |
|---|---|---|
| `user_id` | ✓ | ID of the user to add or update |
| `role` | | Role to assign |
| `is_moderator` | | Boolean. Grants content-moderation rights (delete/archive others' content) |

**Yes, but:**

- **`role`:**
    - When omitted, a new membership gets `"member"` and an existing membership keeps its current role (*changed in 1.2*).
    - A request that only sets `is_moderator: true` on a collaborator or viewer, with no `role`, returns `400 Bad Request`, the same as sending that role explicitly.
    - Valid: `admin`, `member`, `collaborator`, `viewer`. Any other value, or a non-string, returns `400 Bad Request` with `{"detail": "Role must be one of: ..."}`.
- **`is_moderator`:**
    - Only valid for `member` and `admin` roles; setting `true` on a collaborator or viewer returns `400 Bad Request`.
    - Automatically cleared when demoting to collaborator or viewer. Also cleared when a collaborator or viewer is promoted to member or admin without an explicit `is_moderator` in the request (an explicit value wins; role edits made in the Django admin do not clear it).
    - Omit it or send `null` to leave it to the rules above; an empty string means `false`.
    - *(1.3+)* Any other value that is not a boolean (or `"true"`, `"false"`, `1`, `0` and the other spellings DRF accepts) returns `400 Bad Request` with `{"is_moderator": ["Must be a valid boolean."]}`.
- **`user_id`:**
    - A new membership needs an active user: an id that matches no user and an id that matches an inactive user both return the same `404 Not Found`.
    - A user who already has a membership can have the role updated whatever their status.

**Visibility of `is_moderator` in board responses (since 1.1; self-row exception since 1.2):** the `is_moderator` field is included in the `members` array of `GET /api/v1/boards/{id}/full/` for `admin` and `site_admin` requesters, on every row.

- A lower-role requester (`member`, `collaborator`, `viewer`) receives the field only on the row belonging to themselves, so a member promoted to moderator can see their own entitlement. Every other row omits it.
- This endpoint's own response always carries the field, since it requires board admin.
- The `member.added` / `member.updated` WebSocket broadcast and the [change feed](events.md) apply the identical self-row rule per recipient: the subscriber's/reader's own row always carries the field, every other non-admin-visible row omits it.

**Member row `role` and assignability (since 1.3):** in the `members` array of `GET /api/v1/boards/{id}/full/`, the board owner's row has `role: "admin"`, the role the board grants them, even when they hold an explicit membership with a lower stored role; that row keeps its membership `id`.

- *(1.3+)* The members endpoints refuse to remove or demote the owner's membership (see below), so such a row can only be raised back to `admin`.
- A row whose stored role is not one of `admin`, `member`, `collaborator` or `viewer` is listed as stored, so an admin can find and remove it; it grants no access, and the server refuses that user as a card assignee.
- A client building an assignee picker should offer only rows with `role` `admin`, `member`, `collaborator` or `site_admin`, plus, for a site admin, any row with `has_all_content_access: true`, and leave out rows with `is_active: false`. The Visiban web app does this in every assignee picker since 1.3. For what the server accepts from each caller, see [Who you can assign](card-crud.md#who-you-can-assign).
- *(1.3+)* `role` reflects the highest role the person holds in the board's group and its parent groups. A board membership normally decides over it, but an admin of any of those groups is listed (and acts) as `admin` even with a lower stored role; that row keeps its membership `id`.

**`has_all_content_access` on member rows (since 1.3):** for a site admin requester (board role `site_admin`, or an instance site admin on any board role), each row in the `members` array of `GET /api/v1/boards/{id}/full/` carries a boolean `has_all_content_access`.

- It is `true` when the member has `can_access_all_content`, which always resolves to full access ahead of any explicit membership. A row can therefore carry a stored `role` such as `viewer` while the member still has full access; use this field, not `role`, to tell.
- It is present on every row the requester receives (direct, group-inherited and owner rows), and rows with `role: "site_admin"` are always `true`. Every other requester, a board `admin` included, gets no key: treat an absent key as "not told", and go by `role`.
- It does not widen who is listed: the all-content users with no role on the board still appear only for a site-admin requester. It is never added to the nested `user` object.

**`is_active` on member rows (since 1.3):** `false` when the member's account is deactivated, so they can't be assigned. Every row carries it for board `admin` and site admin requesters; others don't get the key. `member.*` events never carry it.

**`is_site_admin` on member rows (since 1.2):** each row in the `members` array of `GET /api/v1/boards/{id}/full/` carries a boolean `is_site_admin`, the member's instance-level site-admin flag, the same flag this endpoint and `DELETE` below check.

- **Who receives it:** the field is present only for `admin` and `site_admin` requesters, subscribers and readers, and there is no self-row exception (read your own flag from `/api/v1/auth/me/`).
- **Events:** the response of this endpoint and the `member.added` / `member.updated` events this endpoint produces (WebSocket broadcast and [change feed](events.md)) carry it only when the caller who made the change is a site admin. The payload is built once, so subscribers of any role do not receive it otherwise; a client re-reads the board to get the flag. A `member.added` event from invite redemption keeps its documented payload, which subscribers receive according to their role.
- **How to use it:** use it, not `role`, to decide whether a row can be edited: `role: "site_admin"` means the member has `can_access_all_content`, which is a separate flag.
- **On `/full/`:** a board admin who is not a site admin receives it only on rows backed by a membership on this board (`id` not `null`), which are the only rows this endpoint refuses to change for them; group-inherited and owner rows omit it for that requester (since 1.2). A site-admin requester (board role `site_admin`, or an instance site admin) receives it on every row.
- It is never added to the nested `user` object.

### `DELETE /api/v1/boards/{id}/members/{user_id}/`
Remove a member. Requires board admin.

Cannot remove a site admin who is a member of the board. Returns `204` when the membership is removed.

*(1.3+)* Removing the board owner's membership returns `400 Bad Request` with the same `{detail, code}` body as `POST` above (`code` `board_owner_protected`) and writes nothing, for every caller including the owner and site admins. The owner leaves a board by deleting it.

If the user has no membership on the board, the response is the same `404 Not Found` (status and body) whether the id is unknown, belongs to an inactive user, or belongs to an active user who is not a member. An inactive user who has a membership can be removed.

---

## Board invites

> **Added in 1.2**

A board admin can email a **single-use invite** to someone who may not have an account yet, or create a **shareable invite link** to paste anywhere.

- The invite token (`vbnb_` prefix) travels only in the email, or, for a shareable link, in the create response, once; it is never returned again. Only its first 8 characters (`prefix`) are shown.
- The address it was sent to is not stored. An emailed invite stores a keyed fingerprint of that address instead, and redeeming it requires an account with that address (see `POST /api/v1/boards/join/{token}/` below).

    The fingerprint is never returned by any endpoint or event. Shareable links have no fingerprint.

- Invites grant `member`, `collaborator` or `viewer`: never `admin`, and never the moderator flag. A board invite never adds anyone to the board's group.

### `GET /api/v1/boards/{id}/invite-links/`
List the board's invites, newest first, as a bare array (not paginated). Requires board admin (an admin of the board, the owner, an admin of the board's group, or a site admin with all-content access). Returns **every pending invite plus at most the 50 most recent past ones** (used, expired or revoked); older history is not returned.

*(1.3+)* The `X-Total-Count` response header gives the board's invite count including the ones left out, and `X-Truncated` is `true` when older past invites were left out (`false` otherwise). A caller with no access to the board, or for a board that does not exist, gets `404`, an unauthenticated request `401`, the same as the members endpoints.

| Field | Description |
|---|---|
| `id`, `prefix`, `name` | Identity. `name` is empty for emailed invites, and optional for shareable links. |
| `role` | `member`, `collaborator` or `viewer`. |
| `delivery` | `email` for emailed invites, `link` for shareable links. |
| `created_at`, `created_by_username` | When and by whom it was sent |
| `expires_at`, `is_expired`, `single_use`, `used_at` | Lifetime. |
| `status` | `pending`, `used`, `expired` or `revoked` (precedence revoked > used > expired) |
| `can_register` | Advisory: whether a new person could create an account from this invite under the site's **current** registration mode |
| `use_count` | How many **distinct people** have redeemed the invite |

**Yes, but:**

- **`status`, inactive sender:** a pending invite whose sender's account was deleted, or who is no longer an admin of the board, is reported as `revoked` (the join endpoints refuse it the same way) although nobody revoked it explicitly. It frees its slot in the cap for its kind: the 50 pending emailed invites, or the 5 active shareable links.
- **`status`, reversal:** this is **not written** to the invite: if the sender regains board admin, the invite reads as `pending` and can be redeemed again (until it expires). To make it permanent, revoke it with `DELETE` below, which accepts it because it was never revoked.
- **`can_register`:**
    - It is computed when you read it, so it changes if the mode or the sender's site-admin status changes.
    - Always `false` when `status` is not `pending`, and always `false` for a shareable link unless the site is `open`.
- **`created_by_username`:** `null` when the sender's account was deleted.
- **`use_count`:**
    - The first redemption by each account counts once, and following the link again later does not add to it.
    - A multi-use shareable link never sets `used_at`, so this is its only usage signal.

**Example response**

```json
[
  {
    "id": 42,
    "prefix": "vbnb_3f9",
    "name": "",
    "role": "collaborator",
    "delivery": "email",
    "created_at": "2026-10-06T14:02:11.512Z",
    "created_by_username": "alice",
    "expires_at": "2026-10-13T14:02:11.498Z",
    "is_expired": false,
    "single_use": true,
    "used_at": null,
    "status": "pending",
    "can_register": true,
    "use_count": 0
  },
  {
    "id": 37,
    "prefix": "vbnb_c07",
    "name": "",
    "role": "viewer",
    "delivery": "email",
    "created_at": "2026-10-02T09:15:40.003Z",
    "created_by_username": null,
    "expires_at": "2026-11-01T09:15:39.990Z",
    "is_expired": false,
    "single_use": true,
    "used_at": null,
    "status": "revoked",
    "can_register": false,
    "use_count": 0
  }
]
```

The second invite was sent by an account that has since been deleted, so it lists as `revoked` even though `DELETE` was never called.

### `POST /api/v1/boards/{id}/invite-links/`
Create a **shareable invite link** (`delivery: "link"`). Requires board admin, with the list's permission matrix: `403` for a caller who can see the board but is not a board admin, `404` for a missing board or no access, `401` unauthenticated.

*Changed in 1.3.* A *scoped* access token needs `read` as well as `write`; without it the answer is `403`. Revoking still needs only `write`. See [Scopes](auth-tokens.md#scopes).

**Request** `{ "role": "viewer", "expiry_days": 7, "single_use": false, "name": "Contractors" }`

| Field | Required | Description |
|---|---|---|
| `expiry_days` | ✓ | `1`, `7` or `30` |
| `role` | | `member` (default), `collaborator` or `viewer`. `admin` is refused with `400`. |
| `single_use` | | `false` (default) or `true` |
| `name` | | Up to 100 characters, to tell links apart |

**Yes, but:**

- **`expiry_days`:**
    - **Required:** a shareable board link always expires, so there is no "never" option.
    - Group links always expire too, with `expiry_days` defaulting to `7`; see [Groups](groups.md#post-apiv1groupsidinvite-links).
    - Missing, `null` or any other value is refused with `400`.
- **`single_use`:**
    - With `false`, anyone holding the link can join until it expires or is revoked.
    - With `true`, the first redemption consumes it.
- **`name`:** leading and trailing whitespace is trimmed; the default is empty.

**Response** `201 Created`: the list row above plus `token`, the raw `vbnb_` token. **This is the only time the token is returned**; only its SHA-256 hash is stored. The join URL is `<site>/join/<token>`.

The field is named `token` here and on the [group invite-link create response](groups.md#post-apiv1groupsidinvite-links), but `raw_token` on the [site invite-link create response](admin.md#post-apiv1admininvite-links). The names differ for historical reasons and are frozen by the 1.0 contract: no rename before a major version. A consistent alias is planned for the next major version; until then each endpoint keeps its name.

(`can_register: true` in the example below is for an `open` site; on an `invite_only` or `closed` site it is `false` for every shareable link.)

```json
{
  "id": 51,
  "prefix": "vbnb_8a2",
  "name": "Contractors",
  "role": "viewer",
  "delivery": "link",
  "created_at": "2026-10-07T09:30:00.120Z",
  "created_by_username": "alice",
  "expires_at": "2026-10-14T09:30:00.101Z",
  "is_expired": false,
  "single_use": false,
  "used_at": null,
  "status": "pending",
  "can_register": true,
  "use_count": 0,
  "token": "vbnb_8a2c0f…"
}
```

| Status | Body | When |
|---|---|---|
| `400 Bad Request` | field errors (example below) | Missing or invalid `expiry_days`, invalid `role`, a non-boolean `single_use`, or a `name` over 100 characters. |
| `400 Bad Request` | `{"detail": "Maximum of 5 active invite links reached. Revoke a link to create a new one."}` | The board already has **5 active shareable links** |
| `401 Unauthorized` | `{"detail": "Authentication credentials were not provided."}` | No credentials. |
| `403 Forbidden` | `{"detail": "You must be a board admin to manage invites."}` | The caller can see the board but is not a board admin |
| `404 Not Found` | `{"detail": "..."}` | No such board. |
| `429 Too Many Requests` | `{"detail": "Request was throttled. ..."}`, `Retry-After` header | The caller's standard per-user API budget (DRF `user` scope, 5000 requests/hour, shared with every other authenticated endpoint) is spent. |

Limits and exceptions:

- **Active links:**
    - Active means pending: not revoked, not consumed, not expired, and its creator is still a board admin.
    - Emailed invites have their own cap and never count.
- **`403 Forbidden`:** a caller with no access to the board gets `404`.

Example field-error body, for `{"role": "admin", "single_use": "maybe"}`:

```json
{
  "role": ["\"admin\" is not a valid choice."],
  "expiry_days": ["This field is required."],
  "single_use": ["Must be a valid boolean."]
}
```

The cap is checked under a lock on the board row, so concurrent requests cannot exceed it. Creation is throttled only by the standard per-user API rate (the DRF `user` scope, 5000 requests/hour per account), like group link creation; the cap bounds what a burst can mint. It publishes `invite_link.created` on the board channel, like a send.

**Who can join with a shareable link** depends on the site's registration mode:

| Mode | New account from the link | Existing account |
|---|---|---|
| `open` | Yes — the person signs up, then the SPA's follow-up join redeems the link. | Joins. |
| `invite_only` | **Never**, whoever created the link | Joins. |
| `closed` | Never. | Joins. |

Limits and exceptions:

- **`invite_only`:** only an emailed single-use invite sent by a site admin admits a new account (see [Authentication](authentication.md#invite-only-mode)).

A multi-use link increments `use_count` once per person who redeems it and never sets `used_at`; a single-use link is consumed by its first redemption. Redemption follows the access rules under `POST /api/v1/boards/join/{token}/` below: it never changes an existing membership and never grants the board's group.

### `POST /api/v1/boards/{id}/invite-links/send/`
Email one invite. Requires board admin. Same contract as the [group send endpoint](groups.md): the response is identical whether the address belongs to a member, another user, or nobody, and the email is always sent.

*Changed in 1.3.* A *scoped* access token needs `read` as well as `write`; without it the answer is `403`. Revoking still needs only `write`. See [Scopes](auth-tokens.md#scopes).

**Request** `{ "email": "sam@example.com", "role": "collaborator", "expiry_days": 30 }`

| Field | Required | Description |
|---|---|---|
| `email` | ✓ | One address. Whitespace, display names and lists are refused. |
| `role` | | `member` (default), `collaborator` or `viewer`. `admin` is refused with `400`. |
| `expiry_days` | | `1`, `7` (default) or `30`. Any other value is refused with `400`. |

**Responses**

| Status | Body | When |
|---|---|---|
| `202 Accepted` | `{"detail": "Invite sent", "sent_to": "...", "delivery": "console"?}` | Sent. `delivery: "console"` only in development, when mail is printed to the server console. |
| `400 Bad Request` | field errors, or `{"code": "invite_email_cap_reached", "detail": "..."}` | Invalid input, or the board already has 50 pending emailed invites (invites from a deleted sender or one who is no longer a board admin do not count). |
| `403 Forbidden` | `{"code": "invite_email_disabled", ...}` or `{"detail": "..."}` | Email invites are switched off, or the caller can see the board but is not a board admin |
| `429 Too Many Requests` | `Retry-After` header | A send budget is spent |
| `502 Bad Gateway` | `{"code": "<smtp code>", "detail": "..."}` | The mail server refused the message |

**Yes, but:**

- **`403 Forbidden`:**
    - Email invites are switched off with `INVITE_EMAIL_ENABLED=false`, or on a demo instance.
    - A caller with no access to the board gets `404`.
- **`429 Too Many Requests`:**
    - The budgets are per sender (`invite_email_user`, 10/hour), per board (`invite_email_board`, 30/day, shared by every admin of the board) and instance-wide (`invite_email_global`, 200/day, shared with group invites).
    - Refused requests spend no budget.
- **`502 Bad Gateway`:** the invite is revoked automatically and the budget refunded, so you can retry once mail works.

### `DELETE /api/v1/boards/{id}/invite-links/{link_id}/`
Revoke a pending invite, emailed or shareable. Requires board admin; any board admin may revoke any admin's invite. Sets `revoked_at` and `revoked_by`.

| Status | Body | When |
|---|---|---|
| `204 No Content` | — | Revoked. Revoking an expired invite is allowed. |
| `400 Bad Request` | `{"detail": "This invite has already been used and cannot be revoked."}` | The invite was consumed; its "used" record is kept. |
| `401 Unauthorized` | `{"detail": "Authentication credentials were not provided."}` | No credentials. |
| `403 Forbidden` | `{"detail": "You must be a board admin to manage invites."}` | The caller can see the board but is not a board admin |
| `404 Not Found` | `{"detail": "No BoardInviteLink matches the given query."}` | No such invite, an invite that belongs to another board, or one already revoked. |

**Yes, but:**

- **`403 Forbidden`:** a caller with no access to the board gets `404`.

The [site-admin board-invite revoke](admin.md#delete-apiv1adminboard-invite-linksid) behaves identically: `204` on success, `400` for a used invite, `404` for an unknown or already-revoked one.

The exception in the invite family is the site invite-link revoke, [`DELETE /api/v1/admin/invite-links/{id}/`](admin.md#delete-apiv1admininvite-linksid), which keeps its 1.1 contract (`200` with the revoked link, `400` on a repeat revoke) for all of 1.x.

Creating, sending and revoking publish `invite_link.created` / `invite_link.revoked` on the board's [WebSocket channel](websocket-events-access.md#invite-events-since-12) with just `{ "id": <int> }`.

### `GET /api/v1/boards/join/{token}/`
Public preview of an invite — no authentication. Returns `{ "board_id", "board_name", "role", "can_register" }`.

The **board name is disclosed to anyone holding the token**, deliberately and as in the group join preview: the token is a 160-bit capability, so its holder may see what it grants before signing in. `can_register` is the same advisory bit as on the list.

| Status | Body | When |
|---|---|---|
| `404 Not Found` | `{"detail": "Not found."}` | No such token. |
| `410 Gone` | `{"code": "used" \| "expired" \| "revoked", "detail": "..."}` | A known invite that can no longer be used |
| `429 Too Many Requests` | `{"detail": "Request was throttled. ..."}`, `Retry-After` header | The per-IP `join_group` budget (10/hour) is spent — shared with the group join endpoints and with `POST` below. |

**Yes, but:**

- **`410 Gone`:**
    - `revoked` also covers an invite whose sender has since been deactivated or is no longer an admin of the board.
    - A used invite still answers `200` to someone who already has access to the board.

### `POST /api/v1/boards/join/{token}/`
Redeem an invite as the signed-in user. Returns `{ "board_id", "board_name", "role", "created" }` — `201` when a membership was created, `200` otherwise. Same `404` / `410` / `429` responses as the preview, plus:

| Status | When |
|---|---|
| `401 Unauthorized` | No credentials. |
| `403 Forbidden` | `{"detail": "..."}` with no `code`: the account must change its password or username first (`must_change_password` / `must_change_username`), a personal access token lacks the `write` scope, or a session request fails the CSRF check. |
| `403 Forbidden` | `{"code": "invite_recipient_mismatch", "detail": "This invite was sent to a different email address. ..."}`: an emailed invite, and none of the caller's addresses is the one it was sent to |

**Yes, but:**

- **`403 Forbidden`, which addresses count:** with [email confirmation required](../administration/authentication.md#require-email-confirmation) only verified addresses count; under `optional` or `none` the account's `email` counts too. Matching ignores case and surrounding spaces.
- **`403 Forbidden`, effect:** nothing is written and the invite is not consumed. The response never names the invited address.
- **`403 Forbidden`, not checked:** shareable links and emailed invites sent before upgrading to 1.2 are not checked. A consumed invite followed again by the person who redeemed it is not checked either.

Redeeming depends on the access you already have, because an explicit board membership **replaces** any role inherited from the board's group rather than adding to it (*1.3+:* except for a group admin, who stays a board admin):

- **No access** → you become a board member with the invite's role (`created: true`).
- **Only a group-inherited role ranked below the invite's** (for example a group viewer redeeming a member invite) → an explicit membership with the invite's role is created (`created: true`).
- **An equal or higher inherited role, an explicit board membership of any role, board ownership or all-content access** → nothing changes (`created: false`). A group admin who redeems a viewer invite is **not** downgraded to viewer.

A redeemed single-use invite is consumed either way. Redeeming it again as the person who already has access returns `200` with nothing changed (`created` reports whether this invite created your membership, `true` after signing up from it); anyone else gets `410 {"code": "used"}`. When a membership is created, the board's `member.added` event carries an extra `invite: { "id", "created_by_id" }` key for `admin` and `site_admin` recipients, on the WebSocket and in the [change feed](events.md); other recipients get the event without it.

A join that arrives while the board is being deleted waits for the delete to finish and then answers `404`, with nothing written.

Both join endpoints share the per-IP `join_group` throttle (10/hour) with the [group join endpoints](groups.md): board and group join attempts from one address draw from one budget.

Signing up with a board invite on an invite-only site is covered in [Authentication](authentication.md#invite-only-mode).

Site admins can list and revoke every board's invites with the [admin board invite endpoints](admin.md#board-invites).

---

## Board sharing

### `POST /api/v1/boards/{id}/share/`
Generate (or regenerate) a public share token for the board. Requires board admin.

If a token exists, this call invalidates it immediately and returns a new UUID, so existing share links stop working. This is how a link is **rotated**.

*(1.2+)* This response is where clients should read the token: show it (or `share_url`) to the admin now. The `share_token` field on [`GET /api/v1/boards/{id}/full/`](board-crud.md#get-apiv1boardsidfull) is deprecated and will be removed in 2.0; to tell later whether a link is set, read `share_link_active` there.

**Permissions:** board `admin` or `site_admin` only, and *(1.3+)* only from a signed-in browser session. A request signed in with a personal access token or an API token gets `403` with `{"detail": "...", "code": "session_required"}`, and the current link stays as it is. A token without the `write` scope is refused for its scope first, with no `code`. Revoking a link with `DELETE` works with a `write` token.

**Request (optional)**
```json
{
  "expires_in_days": 7
}
```

`expires_in_days` is optional. Allowed values: `7`, `30`, `90`, or `null`.

Omitting it or sending `null` creates a link that never expires; this API default is part of the 1.x contract and does not change. Any other integer returns `400 Bad Request`. New in 1.1.

*(1.2+)* The **Sharing** tab in board settings pre-selects **30 days** and sends it explicitly; choosing **Never** sends `null`. Clients calling the API directly keep the "never expires" default unless they send a value.

*(1.2+)* The link records the admin who enabled it, and lasts only while that account keeps the standing that let it enable sharing on this board: active, and a board `admin` or `site_admin` there (by membership, ownership, group role, or all-content access).

The token and its expiry are cleared when any of these happens:

- the account is deactivated or deleted;
- it is demoted below board admin (including by being added to the board directly with a lower role, which takes precedence over a group role);
- it is removed from the board or from the group that made it an admin;
- it loses that group role because it joined a nearer group with a lower role;
- the board's group is changed (`PATCH`/`PUT` with `group`, or move-group);
- a group is moved or deleted;
- the account loses all-content access.

A `board.updated` event is then sent, plus *(1.3+)* the admin-only [`share_link.updated`](websocket-events-access.md#share-link-events-since-13) event with `active: false`. An account that is still an admin of the board another way keeps the link.

Links enabled before the enabler was recorded (for example under 1.1, or 1.2.0-beta.3 and earlier) record no enabler and do not resolve from the upgrade on; a `POST` here issues a new link that records the caller. No response body or event payload includes the enabler.

**Response**
```json
{
  "share_token": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
  "share_url": "https://your-instance.example.com/api/share/3fa85f64-5717-4562-b3fc-2c963f66afa6",
  "share_token_expires_at": "2026-04-28T17:30:00+00:00",
  "share_token_issued_at": "2026-04-21T17:30:00+00:00"
}
```

`share_token_expires_at` is `null` when no TTL was requested.

*(1.3+)* `share_token_issued_at` is when this link was issued. It is additive.

Besides `board.updated`, a successful call sends the admin-only [`share_link.updated`](websocket-events-access.md#share-link-events-since-13) WebSocket event with `active: true`, the new expiry, and `issued_at` set to this same `share_token_issued_at`, so other admin sessions see the change and the caller can tell its own change from a later rotation by someone else. The event never carries the token. `DELETE` below sends it with `active: false`.

The `board.updated` recorded with a share link's enable, rotate, revoke or server-side clear is a system event: `actor_id` and `actor` are `null` on its [change feed](events.md) row, and its payload has no `is_starred`.

**Errors:** `403 Forbidden` if the caller can see the board but is not a board admin, including a caller whose admin role was removed while the request was waiting on a concurrent change to the board; *(1.3+)* `403 Forbidden` with `code: "session_required"` if a board admin's request is signed in with a token; `404 Not Found` if the caller has no access to it. `400 Bad Request` if `expires_in_days` is not one of the allowed values.

### `DELETE /api/v1/boards/{id}/share/`
Revoke the board's public share token. Requires board admin.

Existing share links immediately return `404 Not Found`. The token and any TTL are cleared.

**Permissions:** board `admin` or `site_admin` only. A personal access token with the `write` scope may do this.

**Response**
```json
{
  "share_token": null,
  "share_url": null,
  "share_token_expires_at": null,
  "share_token_issued_at": null
}
```

**Errors:** `403 Forbidden` if the caller can see the board but is not a board admin; `404 Not Found` if the caller has no access to it.

---

## Public share endpoint

### `GET /api/share/{token}/`
Returns a read-only board payload identified by its UUID share token. No authentication is required.

**Authentication:** none required (public endpoint).

**Rate limiting:** 120 requests/hour per IP, plus a 240 requests/hour per-token limit as defense in depth against CGNAT/proxy-pool abuse of a single link. Exceeding either returns `429 Too Many Requests`.

**Caching** *(1.3+)*: the response body is cached for up to 15 seconds (`SHARE_BOARD_CACHE_TTL_SECONDS`; `0` disables it), so a write that does not broadcast a board event, and time-based fields such as `is_stale`, can lag by up to that window. Revocation, rotation, expiry and enabler deactivation are checked on every request, before the cache, and are never delayed. Suited to read-heavy boards that are shared widely.

**Response headers** *(since 1.3)*: every response from this endpoint (`200`, `404`, `410`) carries `Cache-Control: no-store`, so a browser or shared proxy does not keep a copy of the board.

**Planned children:** the payload carries no planned field. The share page shows a card's plain `due_date` and never works out Overdue, so a planned child cannot look overdue there.

**Errors:**

- `404 Not Found` if the token is invalid, has been revoked, or does not exist.
    - *(1.2+)* Also when the admin who enabled the link is no longer active or no longer an admin of the board; the link is cleared on that read and does not come back if the account regains admin. This is checked before the expiry, so such a link answers `404` even after its expiry has passed.
    - *(1.2+)* Also when the link has no recorded enabler (enabled before the enabler was recorded, for example under 1.1, or 1.2.0-beta.3 and earlier), with the same response; the link is cleared on that read.
- `410 Gone` if the token's TTL has elapsed (an admin set an expiry at enable time and it has passed). The token is *not* auto-rotated: an admin must disable and re-enable sharing for a fresh link.

    Body: `{"detail": "This share link has expired."}`. Added in 1.1.

**Response**
```json
{
  "uid": "a1b2c3d4e5f60001",
  "name": "Sales Pipeline",
  "columns": [
    {
      "id": 1,
      "uid": "c0l0abc123456701",
      "name": "Backlog",
      "position": 0,
      "color": "#64748B",
      "wip_limit": null,
      "weight_limit": null,
      "allow_card_creation": true,
      "is_done": false
    }
  ],
  "swimlanes": [
    { "id": 1, "uid": "sw1mabcdef123401", "name": "Acme Corp", "position": 0, "color": "#3B82F6", "is_collapsed": false, "created_at": "2026-03-01T10:00:00Z" }
  ],
  "cards": [
    {
      "uid": "crd0abc123456701",
      "column": 1,
      "swimlane": 1,
      "title": "Fix login bug",
      "priority": "high",
      "assignee": { "display_name": "Alice" },
      "labels": [{ "id": 3, "name": "Bug", "color": "#EF4444" }],
      "due_date": "2026-04-01",
      "weight": 2,
      "position": 0,
      "last_moved_at": "2026-03-25T14:30:00Z",
      "checklist_total": 3,
      "checklist_done": 1,
      "is_stale": false,
      "blocker_count": 1
    }
  ],
  "labels": [
    { "id": 3, "name": "Bug", "color": "#EF4444" }
  ],
  "card_sections": { "priority": true, "due_date": true, "weight": false, "checklist": true, "child_cards": false, "relations": true, "pull_requests": true, "dimensions": true },
  "computed_values": [
    {
      "uid": "3a9f1c2d7e4b8a05",
      "label": "Seats total",
      "aggregate": "sum",
      "number_format": { "number_prefix": "$", "number_suffix": "", "number_decimals": 0 },
      "lanes": [
        { "swimlane_id": 12, "value": 450, "cards": 3, "without_number": 0 }
      ]
    }
  ]
}
```

Response fields:

| Field | Type | Description |
|---|---|---|
| `uid` | string | Board stable 16-char hex UID |
| `name` | string | Board name |
| `columns` | array | Column objects; includes `is_done` flag (see [Columns](board-columns.md#columns)) |
| `swimlanes` | array | Swimlane objects; `contact_email`, `notes`, and `custom_field_values` (since 1.2) are never included — a structural omission, not an `is_admin_only` filter, since the visitor is unauthenticated |
| `cards` | array | Active (non-archived) card objects |
| `labels` | array | Label objects |
| `card_sections` | object | The board's [card section switches](board-settings.md#card-sections-since-13), all eight keys, read-only *(1.3+)* |
| `computed_values` | array | The [computed values](board-computed-values.md#computed-values-since-13) an admin opted in with `show_on_share_link`, in definition position order; `[]` when none are |

**Yes, but:**

- **`computed_values`, entries:** each has `uid` (string), `label` (string), `aggregate` (`"sum"`, `"average"`, `"min"`, `"max"` or `"count"`), `number_format` and `lanes`.
- **`computed_values`, `number_format`:** `{number_prefix, number_suffix, number_decimals}`, with `number_decimals` an integer or `null`; `null` for a count of cards.
- **`computed_values`, `lanes`:** one `{swimlane_id, value, cards, without_number}` per swimlane (`value` is a number or `null`). Every value counts the whole lane: the endpoint takes no filter or query parameter.
- **`computed_values`, excluded:** Summary widgets never appear, and the entries carry no `groups`, field names or ids. The field is additive and stable under the 1.0+ rules.
- **`columns`:** `policy` (since 1.3) is never included, a structural omission, as for swimlane contact details.
- **`card_sections`:**
    - The share page hides a section that is off (the priority stripe, the due date, the checklist count, the weight).
    - Display only: the cards still carry every stored value.

Public card objects use `uid` as the identifier and carry no database `id`. `assignee` holds `display_name` only (email, username, and avatar are omitted), or `null` for an unassigned card. Comments and checklist item text are excluded; only the `checklist_total` and `checklist_done` counts appear.

**`is_stale`** follows the same rule as on the authenticated card (see [Cards](cards.md)): `true` when the card has been in its current column longer than that column's effective stale threshold.

- *(1.3+)* The threshold is `effective_staleness_threshold_days`: the column's own days or the board's `staleness_threshold_days`; never for a never-stale column.
- Age counts from when the card entered its current column, or from its release for a card released from planned if that is later. Swimlane moves, sub-column moves and reorders do not reset it; leaving and re-entering a column does. A card with no history counts from its creation.
- *Changed in 1.3*, so `is_stale` and stale counts can rise after the upgrade.
- A Done-column card is judged on its last move against the board's `staleness_threshold_days`, so it can be `true`; clients decide display. The stale-card notification digest, by contrast, skips Done-column cards.

`gates_passed` (since 1.3) is the card's sub-column index in its column, read-only, matching the `sub_columns` the public column objects carry.

`blocker_count` (since 1.2) is the number of active cards blocking this one — see [Card relations](cards.md#relations-since-12). The count is included, but the relation list is not: relations are same-board only, so every blocker is a card this payload already carries, whereas the relation rows themselves carry the creating user and a timestamp that this payload deliberately excludes.
