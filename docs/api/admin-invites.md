# Manage invites

Create and revoke site invite links, and audit the invites on every board.

**Why it matters:** an unused invite can still let someone in until it expires or is revoked.

---

## Invite links

List, create, and revoke the site invite links used in `invite_only` registration mode.

**Why it matters:** a link lets someone register when registration is invite-only.

Invite links allow new users to self-register when the instance is in `invite_only` mode. Each link contains a single-use or multi-use token that is validated during registration.

### `GET /api/v1/admin/invite-links/`

List the instance's invite links, newest first: every pending link, plus the 50
most recent revoked, used or expired ones. *(Changed in 1.3)*

- Older past links are not deleted; they are only left out of this list.
- The response is still a bare array, not a paginated object.
- *(1.3+)* The `X-Total-Count` response header gives the number of
links including the ones left out, and `X-Truncated` is `true` when older past
links were left out (`false` otherwise).

**Permission:** `IsSiteAdmin`.

**Response**

```json
[
  {
    "id": 1,
    "prefix": "iL4xQ",
    "expires_at": "2026-04-30T00:00:00Z",
    "single_use": true,
    "used_at": null,
    "revoked_at": null,
    "created_at": "2026-03-20T10:00:00Z",
    "use_count": 0,
    "status": "pending",
    "created_by_username": "admin",
    "delivery": "link"
  },
  {
    "id": 2,
    "prefix": "rZ9mW",
    "expires_at": null,
    "single_use": false,
    "used_at": null,
    "revoked_at": "2026-03-25T14:00:00Z",
    "created_at": "2026-03-15T09:00:00Z",
    "use_count": 4,
    "status": "revoked",
    "created_by_username": "admin",
    "delivery": "link"
  }
]
```

**Response fields**

| Field | Type | Description |
|---|---|---|
| `id` | integer | Unique link ID. |
| `prefix` | string | Short identifier derived from the token — safe to display, cannot be used to reconstruct the full token. |
| `expires_at` | datetime \| null | ISO 8601 UTC expiry, or `null` if the link does not expire. |
| `single_use` | boolean | When `true`, the link becomes invalid after one successful registration. |
| `used_at` | datetime \| null | ISO 8601 UTC timestamp of when a single-use link was consumed, or `null`. |
| `revoked_at` | datetime \| null | ISO 8601 UTC timestamp of when the link was revoked, or `null`. |
| `created_at` | datetime | ISO 8601 UTC timestamp of when the link was created. |
| `use_count` | integer | Number of successful registrations through this link. |
| `status` | `"pending"` \| `"expired"` \| `"used"` \| `"revoked"` | Computed status of the link. |
| `created_by_username` | string | Username of the admin who created the link. |
| `delivery` | `"link"` \| `"email"` | `link` for links created and shared by an admin; `email` for links sent with `POST /api/v1/admin/invite-links/send/`. Added in 1.2. |

**Yes, but:**

- **`use_count`:** incremented on every consumption (including multi-use links) and preserved across revocation for audit visibility.
- **`status`:**
    - Precedence is revoked > used > expired > pending.
    - *(1.2+)* a link that would otherwise be `pending` reports `revoked` when its creator is no longer an active site admin (deactivated, deleted, or no longer a site admin), because registration refuses it; `revoked_at` stays `null` in that case until the link is revoked explicitly.
    - Such a link is not permanently revoked: if the creator's standing is restored, it reports `pending` and works again. To retire it for good, revoke it explicitly with `DELETE /api/v1/admin/invite-links/{id}/`, which accepts a link in this state.

---

### `POST /api/v1/admin/invite-links/`

Create a new invite link.

*Changed in 1.3.* A *scoped* access token needs `read` as well as `write` and `admin`; without it the answer is `403`. Revoking still needs only `write` and `admin`. See [Scopes](auth-tokens.md#scopes).

*(1.3+)* Recorded in the [action log](admin-action-log.md#action-log) as `invite_link.created` (`delivery` `link`).

**Permission:** `IsSiteAdmin`.

**Request body** — all fields are optional.

| Field | Type | Required | Description |
|---|---|---|---|
| `expires_in_days` | `1` \| `7` \| `30` \| `null` | No | How many days until the link expires. `null` creates a non-expiring link. Default: `null`. |
| `single_use` | boolean | No | When `true`, the link is invalidated after one successful registration. Default: `false`. |

```json
{ "expires_in_days": 7, "single_use": true }
```

**Response** `201 Created`

The response includes a one-time `raw_token` field. **Store or share it immediately — it cannot be retrieved again.** All other fields are identical to the list response.

The [group](groups.md#post-apiv1groupsidinvite-links) and [board](boards.md#post-apiv1boardsidinvite-links) invite-link create responses return the same kind of secret as `token`, not `raw_token`. The names differ across the three endpoints for historical reasons and are frozen by the 1.0 contract; none is renamed before a major version. A consistent alias is planned for the next major version.

```json
{
  "id": 3,
  "prefix": "kT2vN",
  "expires_at": "2026-04-03T10:00:00Z",
  "single_use": true,
  "used_at": null,
  "revoked_at": null,
  "created_at": "2026-03-27T10:00:00Z",
  "use_count": 0,
  "status": "pending",
  "created_by_username": "admin",
  "delivery": "link",
  "raw_token": "kT2vNa8f3b1c9e2d7f4a0b5c6d8e1f2a3b4c5d6e7"
}
```

**Errors**

| Status | Reason |
|---|---|
| `400 Bad Request` | `expires_in_days` is not one of `1`, `7`, `30`, or `null` |
| `400 Bad Request` | The active-link cap for the instance (50) has been reached. |

**Yes, but:** emailed links do not count toward the cap, and *(1.2+)* neither do links reported as `revoked` because their creator is no longer an active site admin.

---

### `POST /api/v1/admin/invite-links/send/`

> **Added in 1.2**

Email a single-use registration invite to one address.

*Changed in 1.3.* A *scoped* access token needs `read` as well as `write` and `admin`; without it the answer is `403`. Revoking still needs only `write` and `admin`. See [Scopes](auth-tokens.md#scopes).

*(1.3+)* Recorded in the [action log](admin-action-log.md#action-log) as `invite_link.created` (`delivery` `email`); the recipient address is not stored. If the email cannot be sent the link is revoked and an `invite_link.revoked` entry with `reason` `email_failed` follows.

**Permission:** `IsSiteAdmin`.

**Request body**

| Field | Type | Required | Description |
|---|---|---|---|
| `email` | string | Yes | Recipient address. |
| `expires_in_days` | `1` \| `7` \| `30` | No | Days until the link expires. Default `7`. |

**Yes, but:**

- **`email`:**
    - Surrounding spaces are stripped; an address with a line break is rejected.
    - The address itself is **never stored** or logged; the invite keeps only a keyed hash of it, and registration with it requires this address (`invite_recipient_mismatch` otherwise).
- **`expires_in_days`:** `null` (never expires) is **not** accepted for emailed links.

```json
{ "email": "new.hire@example.org", "expires_in_days": 7 }
```

The server mints a link with `single_use: true` and `delivery: "email"` and sends a plain-text email with the join link (`<FRONTEND_URL>/join/<token>`) and the expiry date. There is no free-text message field.

**Response** `202 Accepted`

```json
{ "detail": "Invite sent", "sent_to": "new.hire@example.org", "already_registered": false }
```

`already_registered` is `true` when an account with that address (case-insensitive) already exists; the email is sent either way. The raw token is **never** returned. Under `DEBUG` with console mail delivery the response also carries `"delivery": "console"`.

**Errors**

| Status | Reason |
|---|---|
| `400 Bad Request` | Invalid or missing `email`, address with a line break, or `expires_in_days` not one of `1`, `7`, `30` |
| `400 Bad Request` | `{"code": "invite_email_cap_reached"}` — 200 pending emailed links already exist on the instance (links whose creator is no longer an active site admin do not count) |
| `403 Forbidden` | Not a site admin, or `{"code": "invite_email_disabled"}` when `INVITE_EMAIL_ENABLED=false` or in demo mode |
| `429 Too Many Requests` | 10 sends/hour per admin, or 200/day instance-wide |
| `502 Bad Gateway` | `{"code": "<error code>"}` — the mail server refused or could not be reached |

Limits and exceptions:

- **`429`:** the hourly limit is shared with that admin's group invite emails. The daily limit is for site-admin invites, a budget separate from group invite emails, so group admins cannot exhaust it. Refused or failed sends don't count.
- **`502`:** the just-created link is revoked automatically. `code` is a sanitized SMTP code (`auth_failed`, `connection_refused`, `dns_failure`, `tls_failure`, `timeout`, `config_unusable`, `unknown`).

---

### `DELETE /api/v1/admin/invite-links/{id}/`

Revoke an invite link immediately. The link can no longer be used for registration.

*(1.3+)* Recorded in the [action log](admin-action-log.md#action-log) as `invite_link.revoked` (`reason` `admin`).

!!! note "Differs from the other revoke endpoints"
    This route deliberately keeps its 1.1 contract: `200 OK` with the revoked link and `400` on a repeat revoke. The board-scoped, group-scoped and [`admin/board-invite-links`](#delete-apiv1adminboard-invite-linksid) revokes answer `204` with no body, `404` on a repeat revoke and `400` for a used invite. The two conventions stay different for all of 1.x because changing a shipped status code would break 1.1 clients.

**Permission:** `IsSiteAdmin`.

**Response** `200 OK` — the updated link object with `status: "revoked"`.

```json
{
  "id": 1,
  "prefix": "iL4xQ",
  "expires_at": "2026-04-30T00:00:00Z",
  "single_use": true,
  "used_at": null,
  "revoked_at": "2026-03-27T11:05:00Z",
  "created_at": "2026-03-20T10:00:00Z",
  "use_count": 0,
  "status": "revoked",
  "created_by_username": "admin",
  "delivery": "link"
}
```

**Errors**

| Status | Reason |
|---|---|
| `400 Bad Request` | Link is already revoked |
| `400 Bad Request` | Link has already been used (single-use links cannot be revoked after use) |
| `404 Not Found` | Link does not exist |

---

## Board invites

> **Added in 1.2**

Audit and revoke every board's invites across the instance.

**Why it matters:** an admin can revoke a leaked link without being a member of its board.

Every board's [invites](boards.md#board-invites) — emailed invites and shareable invite links — across the whole instance, so a site admin can audit them and revoke a leaked link without being a member of its board. Board admins manage their own board's invites through the board endpoints; these endpoints are site-admin only, and a board admin who is not a site admin gets `403`.

### `GET /api/v1/admin/board-invite-links/`

**Permission:** `IsSiteAdmin`.

**Query parameters**

| Param | Description |
|---|---|
| `status` | `pending` (default), `used`, `expired`, `revoked` or `all`. |
| `offset` | Zero-based row offset (default `0`). |
| `page_size` | Rows per page (default `50`, max `200`). |

Limits and exceptions:

- **`status`:**
    - Any other value is `400 {"detail": "'<value>' is not a valid status.", "code": "invalid_query_param"}`.
    - Filtering follows the same precedence as the `status` field — revoked > used > expired > pending — so each invite is listed under exactly the status it reports.

**Response** `200 OK` — the standard `{count, offset, page_size, results}` envelope, newest first.

```json
{
  "count": 1,
  "offset": 0,
  "page_size": 50,
  "results": [
    {
      "id": 51,
      "board_id": 12,
      "board_name": "Launch Plan",
      "role": "viewer",
      "delivery": "link",
      "status": "pending",
      "prefix": "vbnb_8a2",
      "expires_at": "2026-10-14T09:30:00.101Z",
      "created_at": "2026-10-07T09:30:00.120Z",
      "created_by_username": "alice",
      "single_use": false,
      "use_count": 3,
      "can_register": true
    }
  ]
}
```

| Field | Description |
|---|---|
| `id` | The invite id — the `{id}` for `DELETE` below. |
| `prefix` | The token's first 8 characters (`vbnb_…`), safe to display. |
| `board_id`, `board_name` | The invite's board. |
| `role` | `member`, `collaborator` or `viewer`. |
| `delivery` | `email` or `link`. |
| `status` | The **stored** status: `pending`, `used`, `expired` or `revoked`. |
| `expires_at` | When it expires. Always set for invites created through the API. |
| `created_at` | When it was sent or created. |
| `created_by_username` | `null` when the creator's account was deleted. |
| `single_use`, `use_count` | `use_count` is the number of distinct people who redeemed the invite (each account counts once). |
| `can_register` | Advisory, computed when read: whether a new person could create an account from this invite under the current registration mode. |

Limits and exceptions:

- **`prefix`:** the full token is never returned.
- **`status`:** it always matches the `?status=` filter (see the note below).
- **`can_register`:**
    - `false` unless the invite is pending and its creator active.
    - On an `invite_only` site, `true` only for an emailed single-use invite from a site admin (with email invites enabled). Always `false` on a `closed` site.
    - Registration re-checks everything, including the creator's board role.

**Watch out:** The token and the address an invite was emailed to are never returned.

!!! note "Stored status, not the creator check"
    This list reports each invite's **stored** status and does **not** apply the check that the board's own list and the join endpoints apply: that the creator is still active and still an admin of the board.

    An invite whose creator was demoted can therefore show **pending** here while the board's own list shows `revoked` and joins are refused (`410 revoked`).

    (Deactivating an account revokes that user's pending invites outright, so those do show `revoked`.) Revoke such an invite here to make it permanent. `can_register` is advisory for the same reason.

**Errors**

| Status | Body | When |
|---|---|---|
| `400 Bad Request` | `{"detail": "'bogus' is not a valid status.", "code": "invalid_query_param"}` | Unknown `status` value. |
| `401 Unauthorized` | `{"detail": "Authentication credentials were not provided."}` | No credentials. |
| `403 Forbidden` | `{"detail": "You must be a site administrator to perform this action."}` | Not a site admin. |

Limits and exceptions:

- **`403 Forbidden`:**
    - "not a site admin" includes a board admin, or an account with all-content access but no site admin.
    - A site admin with a pending forced password change gets `403` `"You must change your password before continuing."`, and one with a pending forced username change gets `403` `"You must choose a new username before continuing."`, until they complete it.

### `DELETE /api/v1/admin/board-invite-links/{id}/`

Revoke any board's invite, emailed or shareable. Sets `revoked_at` and `revoked_by` (the caller) and publishes `invite_link.revoked` `{ "id" }` on that board's [WebSocket channel](websocket-events-access.md#invite-events-since-12), exactly like the board-scoped revoke. Revoking an expired invite is allowed.

**Permission:** `IsSiteAdmin`.

**Response** `204 No Content` — no body, like the [board-scoped revoke](boards.md#delete-apiv1boardsidinvite-linkslink_id). Re-fetch the list (or set the row's `status` to `revoked`) to show the new state.

**Errors**

| Status | Body | When |
|---|---|---|
| `400 Bad Request` | `{"detail": "This invite has already been used and cannot be revoked."}` | The invite was consumed; its "used" record is kept. |
| `401 Unauthorized` | `{"detail": "Authentication credentials were not provided."}` | No credentials. |
| `403 Forbidden` | `{"detail": "You must be a site administrator to perform this action."}` | Not a site admin. |
| `404 Not Found` | `{"detail": "Invite not found."}` | No invite with that id, or it is already revoked (a revoked row is hidden, so a repeat revoke is `404`). |

**Yes, but:** the site-admin check runs before the lookup, so a non-admin gets `403` even for an id that does not exist.

This endpoint behaves exactly like the [board-scoped revoke](boards.md#delete-apiv1boardsidinvite-linkslink_id): `204` on success, `400` for a used invite, `404` for an unknown or already-revoked one. The separate site invite-link revoke (`DELETE /api/v1/admin/invite-links/{id}/`) keeps its 1.1 behavior (`200` with a body, `400` on a repeat revoke), which differs from this family on purpose and stays that way for all of 1.x.
