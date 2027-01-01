# Invite people to a group

Create, list, and revoke the links that let people join a group. A link grants its role to whoever redeems it.

## Invite links

**Watch out:** a group has at most 5 active shareable links, plus up to 50 pending emailed ones. Managing links requires group admin.

A group can have up to 5 active shareable invite links. Each link has an independent name, role, and expiry.

Links sent by email (`delivery: "email"`, below) are capped separately, up to 50 pending per group, and never count against the 5. A link whose role can never redeem (see `status`) counts against neither cap.

A link is revoked automatically (set inactive, freeing its slot, and announced as `invite_link.revoked`) when its creator is deactivated or deleted, loses group admin rights, or when a `parent` change moves the group so the creator no longer administers the link's group. Unused links only; a consumed single-use link is left alone. Join and preview independently refuse any link whose creator no longer qualifies, so nobody is admitted through a stale one.

Upgrade cleanup: on upgrade, unused links whose creator was already deleted or deactivated are deactivated once. **Not backfilled:** links whose creator still exists and is active but was demoted, removed, or moved out of administering the group before this rule existed. They stay listed as active and hold a slot until revoked manually, but still admit nobody.

Inherited group-admin rights (which decide whether a link's creator still counts as an admin, and which links are revoked on demotion) are considered only up to 6 ancestor levels; nesting deeper than that is not honored for these checks.

### `GET /api/v1/groups/{id}/invite-links/`
List all invite links for this group, as one array. Requires group admin. Consumed single-use links stay listed for audit, and expired links are not removed, so the list grows with use; use [`invite-links/paged/`](#get-apiv1groupsidinvite-linkspaged) for bounded pages.

### `GET /api/v1/groups/{id}/invite-links/paged/`
*Since 1.3.* The same links and per-row shape as `invite-links/`, in `{count, offset, page_size, results}` pages (`offset` default 0; `page_size` default 50, max 200), ordered by creation time, oldest first, with the link `id` as a tiebreaker.

Requires group admin, exactly as the bare list does. The bare `invite-links/` response is unchanged.

### `POST /api/v1/groups/{id}/invite-links/`
Create a new invite link. Requires group admin.

*Changed in 1.3.* A *scoped* access token needs `read` as well as `write`; without it the answer is `403`. Revoking still needs only `write`. See [Scopes](auth-tokens.md#scopes).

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

Upgrading to 1.2 revokes unused shareable links that had the `admin` role and gives unused links with no expiry an expiry 7 days after the upgrade. Revoked links no longer appear in this list. A legacy non-admin link (member, collaborator or viewer) that already expires more than 30 days out keeps that expiry.

> **Added in 1.2**

A create that arrives while the group is being deleted waits for the delete to finish and then answers `404`, with nothing written. Two creates on the same group run one after the other, so they cannot together exceed the 5-active-link cap.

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
| `delivery` | string | `link` or `email`. |

Limits and exceptions:

- **`token`:** the full token can never be retrieved later; admins identify links by `prefix`.
- **`role`:** No new invite grants `admin`, shareable or emailed. An `admin` value can appear only on a link created before the cap, and such a link grants nothing.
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

*Changed in 1.3.* A *scoped* access token needs `read` as well as `write`; without it the answer is `403`. Revoking still needs only `write`. See [Scopes](auth-tokens.md#scopes).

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
    - The address itself is **never stored** or logged. The link keeps only a keyed hash of it, which binds the invite to that address (see `POST /api/v1/groups/join/{token}/`) and is never returned.
- **`role`:**
    - `admin` is refused with `400` and `{"role": ["\"admin\" is not a valid choice."]}`; nothing is minted and no email is sent. A forwarded or misdirected email must not mint a group admin.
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
| `400 Bad Request` | `{"code": "invite_email_cap_reached", ...}` | The group already has 50 pending emailed links (active, unexpired, unused; an unusable `admin` invite, or one whose stored role is outside the group roles, does not count) |
| `403 Forbidden` | — | Caller is not a group admin |
| `403 Forbidden` | `{"code": "invite_email_disabled", ...}` | `INVITE_EMAIL_ENABLED=false`, or the instance runs in demo mode |
| `429 Too Many Requests` | — | Rate limit (see below) |
| `502 Bad Gateway` | `{"code": "<error code>", ...}` | The mail server refused or could not be reached |

Limits and exceptions:

- **`429`:** 10 sends/hour per user, 30/day per group (shared by all its admins), 200/day instance-wide for group invites. Requests refused for another reason, and sends the mail server rejected, don't count.
- **`502`:**
    - The just-created link is revoked automatically.
    - `code` is one of the sanitized SMTP codes (`auth_failed`, `connection_refused`, `dns_failure`, `tls_failure`, `timeout`, `config_unusable`, `unknown`), never the raw server reply.

A successful send emits `invite_link.created` (payload `{ "id" }` only) on the group's WebSocket channel; a failed send emits `invite_link.revoked` for the auto-revoked link. See [WebSockets](websockets.md).

A send that arrives while the group is being deleted waits for the delete to finish and then answers `404`, with nothing written. No email is sent.

### `DELETE /api/v1/groups/{id}/invite-links/{link_id}/`
Revoke a single invite link. Requires group admin. Works the same for shareable and emailed links.

**Errors**

| Status | Condition |
|---|---|
| `404 Not Found` | Link does not exist, or is already revoked |
| `400 Bad Request` | The link is a single-use link that has already been consumed — `{"detail": "This link has already been consumed and cannot be revoked."}` |

> **Added in 1.2**

A revoke that arrives while the group is being deleted waits for the delete to finish and then answers `404`, with nothing written. A revoke waits for a join through the same link that is in flight, and then answers the consumed-link `400` if that join used it.

## Join (public)

Preview an invite, then join the group.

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
- **`410 Gone`:** `{"detail": "This invite link has expired."}` (past its expiry) or `{"detail": "This invite link has already been used."}` (single-use link already consumed). A member of the group gets neither for a single-use link that is already used: it still opens the group for them, past its expiry too.
- **`429 Too Many Requests`:** `{"detail": "Request was throttled. ..."}` with a `Retry-After` header (the per-IP `join_group` budget, 10/hour, is spent).

A link with a gone creator is `404` whatever its other state, even if it is also expired or consumed. A link with a live creator still answers `410` for expired or consumed, so the two cases remain distinguishable to a token holder.

*(1.2+)* A shareable (`delivery: "link"`) link with the `admin` role answers `404`, the same as a revoked link, and never previews or grants admin. Upgrade revokes the ones created before 1.2; this also covers one reactivated afterward.

An emailed `admin` invite sent before the cap answers `404` too; no invite grants admin. A link whose stored role is not one of the group roles (only possible through a write outside the API) answers `404` as well.

> **Added in 1.2**

An authenticated caller who is already a member of the link's group gets `200` with the preview for a consumed single-use link instead of `410`. This is the path a newcomer takes after an emailed invite created their account (see [`POST /api/v1/auth/registration/`](authentication.md)); everyone else still gets `410`.

### `POST /api/v1/groups/join/{token}/`
Join the group with the role configured on the invite link. Requires authentication. Rate-limited to 10 requests/hour per IP, shared with the board join endpoints.

> **Added in 1.2**

An emailed link (`delivery: "email"`) works only for an account with the address it was sent to. Otherwise the response is `403 {"code": "invite_recipient_mismatch", "detail": "This invite was sent to a different email address. ..."}`, nothing is written, and the link is not consumed.

- The same address rules apply as for [board invites](boards.md#post-apiv1boardsjointoken): verified addresses, plus the account's `email` unless [email confirmation is required](../administration/authentication.md#require-email-confirmation), ignoring case.
- Shareable links and emailed links sent before upgrading to 1.2 are not checked.
- Only a keyed fingerprint of the address is stored, and it is never returned.

The framework's own `403`s carry `{"detail": "..."}` with no `code`: a personal access token that lacks the `write` scope, an account with a pending password or username change, or a session request that fails the CSRF check. Clients should branch on `code` only when it is present.

**Response body** — returns the full group object (same shape as `GET /api/v1/groups/{id}/` but without `ancestors`):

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
- **`404 Not Found`:** the link's creator is no longer an active admin of the group (deactivated, removed, demoted or deleted). It is the same response, with no reason given.
- **`410 Gone`:** `{"detail": "This invite link has expired."}` (past its expiry) or `{"detail": "This invite link has already been used."}` (single-use link already consumed by someone who is not a member). A member of the group gets neither for a single-use link that is already used, even past its expiry.
- **`429 Too Many Requests`:** `{"detail": "Request was throttled. ..."}` with a `Retry-After` header (the per-IP `join_group` budget, 10/hour, shared with the preview above and the board join endpoints, is spent).

A link with a gone creator is `404` whatever its other state, even if it is also expired or consumed. A link with a live creator still answers `410` for expired or consumed, so the two cases remain distinguishable to a token holder.

A shareable (`delivery: "link"`) link with the `admin` role answers `404` and nothing is written, the same as a revoked link. An emailed `admin` invite sent before the cap is refused the same way. So is a link whose stored role is outside the group roles; nothing is written and a single-use link stays unconsumed.

If the caller is already a member of the link's group, a consumed single-use link returns `200` with the group, the same as any repeat join; the link is not re-stamped and the caller's role is unchanged.

A join that arrives while the group is being deleted waits for the delete to finish and then answers `404`, with nothing written. *(1.3+)* A delete that is queued behind a join that is committing waits for it, and the join's response is built inside the same transaction. If the group is deleted right after the join commits, the `201` or `200` answers with the group as the join left it.
