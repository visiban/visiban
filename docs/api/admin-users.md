# Manage users and legacy tokens

Manage accounts, and list or revoke Personal Access Tokens created before 1.2.

---

## Users

List, edit, deactivate, and unlock accounts.

**Watch out:** you cannot deactivate your own account, and only a superuser can deactivate or unlock a superuser account.

### `GET /api/v1/admin/users/`
Paginated list of all accounts on the instance. Site admin only.

**Query params**

| Param | Description |
|---|---|
| `search` | Filter by username, display name, or email (partial, case-insensitive). |
| `status` | *(1.3+)* `all` (default), `active`, `deactivated`, `admins`, or `inactive`. |
| `ordering` | *(1.3+)* `username` (default), `-last_login`, or `last_login`. |
| `offset` | Zero-based row offset (default: `0`) |
| `page_size` | Results per page (default: `50`, max: `200`) |

**Yes, but:**

- **`search`:** a value containing a NUL (0x00) character returns `400` with `{"detail": "search must not contain NUL (0x00) characters.", "code": "invalid_query_param"}` (*Changed in 1.3*).
- **`status`:**
    - `all` is also used when the param is absent or empty.
    - `active` means `is_active` is `true`; `deactivated` means `is_active` is `false`; `admins` means `is_site_admin` is `true`, active or not.
    - *(1.3+)* `inactive` means `is_active` is `true`, `last_login` is null or more than 90 days ago, and none of the account's personal access tokens has a `last_used_at` in the last 90 days.
    - Combines with `search`, and is applied before paging, so `count` is the filtered total.
    - Any other value (matching is exact and case-sensitive) returns `400` with `{"detail": "'<value>' is not a valid status. Valid values are: all, active, deactivated, admins, inactive.", "code": "invalid_query_param"}`.
- **`ordering`:**
    - `username` is also used when the param is absent or empty.
    - `-last_login` is most recent sign-in first, with accounts that never signed in last. `last_login` is oldest sign-in first, with accounts that never signed in first.
    - Ties sort by `username`, so paging is stable. Any other value returns `400` with `{"detail": "'<value>' is not a valid ordering. Valid values are: username, -last_login, last_login.", "code": "invalid_query_param"}`.

**Response** — `{count, offset, page_size, results}` envelope (same shape as all paginated endpoints), plus `counts` and `activity`:
```json
{
  "count": 142,
  "offset": 0,
  "page_size": 50,
  "counts": { "all": 142, "active": 131, "deactivated": 11, "admins": 4, "inactive": 9 },
  "activity": { "active_7d": 88, "active_30d": 117, "active_90d": 124, "never_signed_in": 5 },
  "results": [
    {
      "id": 1,
      "username": "alice",
      "email": "alice@example.com",
      "display_name": "Alice Smith",
      "first_name": "Alice",
      "last_name": "Smith",
      "avatar_url": null,
      "is_active": true,
      "is_site_admin": false,
      "can_access_all_content": false,
      "is_superuser": false,
      "has_completed_tour": true,
      "must_change_password": false,
      "date_joined": "2026-01-15T09:00:00Z",
      "last_login": "2026-12-14T08:31:02Z",
      "owned_boards": [
        { "id": 3, "uid": "a1b2c3d4e5f60718", "name": "Acme Pipeline" }
      ]
    }
  ]
}
```

| Field | Type | Description |
|---|---|---|
| `id`, `username`, `email` | — | Account identifiers |
| `display_name`, `first_name`, `last_name` | string | Name fields |
| `avatar_url` | string\|null | URL to the user's avatar image |
| `is_active` | boolean | `false` means the account is deactivated (login blocked) |
| `is_site_admin` | boolean | Whether this user has access to the admin panel |
| `can_access_all_content` | boolean | Whether this user has super-admin access to all boards and groups, independent of membership |
| `is_superuser` | boolean | *(1.2+)* Read-only. Whether this user is a Django superuser. |
| `has_completed_tour` | boolean | Whether the onboarding tour has been dismissed |
| `must_change_password` | boolean | `true` means the user will be forced to set a new password on next login |
| `date_joined` | ISO 8601 | Account creation timestamp |
| `last_login` | ISO 8601\|null | *(1.3+)* Read-only. The account's last browser sign-in (password or a sign-in provider), or `null` if it never signed in. |
| `owned_boards` | array | Boards owned by this user — each entry has `id`, `uid`, and `name`. |

Limits and exceptions:

- **`is_superuser`:**
    - Superuser status implies `is_site_admin` and `can_access_all_content`, and neither can be cleared through `PATCH` while it is set, so the admin panel does not offer **Demote admin** or **Revoke all-content** on these rows.
    - For a caller who is not a superuser (`is_superuser` on [`GET /api/v1/auth/me/`](auth-profile.md#get-apiv1authme)), the panel also leaves out the other changes the API refuses them on these rows.
    - It can be changed only in the [Django admin](../administration/django-admin.md); a `PATCH` that sends it is ignored.
- **`last_login`:** personal access token and MCP use do not update it. A `PATCH` that sends it is ignored. Returned only by the admin endpoints, never on profile or member payloads.
- **`owned_boards`:** critical for determining what must be transferred before deactivation.

`counts` *(1.3+)* is on every page. It holds the number of accounts each `status` value returns for the same `search`, whichever `status` the request asked for.

- So `counts[status]` equals `count`, and a filter control can show every option's total.
- `admins` overlaps `active` and `deactivated` (a deactivated admin is in both `deactivated` and `admins`), so the four numbers do not add up to `all`.
- Without a `search` they are the site's totals.
- *(1.3+)* `inactive` is included; it checks token use as well as `last_login`, so an account that works only through a token is not counted as inactive.

`activity` *(1.3+)* is on every page too, and follows `search` and ignores `status` in the
same way. It counts **active** accounts only:

| Key | Accounts counted |
|---|---|
| `active_7d`, `active_30d`, `active_90d` | `last_login` within the last 7, 30 or 90 days (each includes the shorter windows) |
| `never_signed_in` | `last_login` is null |

These read `last_login` alone, so they need not add up to `counts.inactive`. A browser session
lasts about two weeks without a new sign-in, so `active_7d` means "signed in this week", not "used
the app this week". `counts` and `activity` come from one aggregate query, judged against the same
instant as the `status` filter.

### `POST /api/v1/admin/users/`
Create a new local account. Site admin only.

**Request**
```json
{
  "username": "bob",
  "email": "bob@example.com",
  "password": "securepassword123",
  "force_password_reset": true
}
```

| Field | Required | Notes |
|---|---|---|
| `username` | Yes | Must be unique on the instance (case-insensitive), and since 1.2 can't be another active user's email address |
| `email` | Yes | Must be unique on the instance, and since 1.2 can't be another active user's email or any user's username, compared ignoring case. Since 1.3 it also can't be an address another account has confirmed |
| `password` | Yes | Minimum 12 characters |
| `force_password_reset` | No | Default `true` — the user must set a new password on first login |

Returns `201 Created` with the new user object (`last_login` is `null` until the first sign-in, *1.3+*). The response does **not** include the password — copy it before closing if needed.

> **Added in 1.2**

The account creation is recorded in the [admin action log](admin-action-log.md#action-log) as `user.password_set` with `source` `admin_api` and the acting admin. The entry is saved in the same transaction as the account, so the account exists only if the entry does. It names the new account (`target_id`, `target_username`); the password and its hash are never stored.

### `PATCH /api/v1/admin/users/{id}/`
Update a user's account flags. Site admin only.

**Patchable fields**

| Field | Type | Notes |
|---|---|---|
| `is_active` | boolean | `false` deactivates the account (blocks login without deleting data). `true` reactivates it; *(1.3+)* see the `409` errors below. |
| `is_site_admin` | boolean | Grant or revoke admin panel access. |
| `can_access_all_content` | boolean | Grant or revoke omniscient read/write access to all boards and groups. |
| `has_completed_tour` | boolean | Reset (`false`) to re-show the onboarding tour to this user on next login |
| `must_change_password` | boolean | `true` forces a password reset on next login. |

**Yes, but:**

- **`is_active`:** you cannot deactivate your own account. Only a superuser can change `is_active` on a superuser account.
- **`is_site_admin`:** you cannot demote yourself or the last active admin. *(1.3+)* An actual change is recorded in the [admin action log](admin-action-log.md#action-log).
- **`can_access_all_content`:**
    - *(1.3+)* only a superuser can grant it, on any account including their own; any site admin can revoke it from an account that is not a superuser. A grant by anyone else returns `400`.
    - Setting `true` on an account that already has it changes nothing and is not refused, except that the superuser-account rule below still applies.
    - An actual change is recorded in the [admin action log](admin-action-log.md#action-log). Only a superuser can change this on a superuser account.
    - Independent of `is_site_admin` for non-superusers — see [Site Admins](../administration/site-admins.md).
    - Setting `false` on a superuser returns `400` with `can_access_all_content` and `detail` set to `Cannot remove all-content access from a superuser; remove superuser status first.` Superuser status implies this flag.
- **`must_change_password`:** only a superuser can change this on a superuser account (`400` otherwise).

`must_change_username` is **not** patchable here and is not in the admin user object: a `PATCH` that sends it is ignored. The flag is read-only over the API for every account. The user sees it on [`GET /api/v1/auth/me/`](auth-profile.md#get-apiv1authme), and a username change by the account owner clears it: [`POST /api/v1/auth/choose-username/`](auth-login.md#post-apiv1authchoose-username), or a changed `username` on `PATCH /api/v1/auth/me/`.

> **Added in 1.2**

Setting `is_active: false` also does the following, exactly like [`POST /api/v1/admin/users/{id}/deactivate/`](#post-apiv1adminusersiddeactivate) for invite links:

- Deletes the user's personal access tokens and API auth token, so they do not come back on reactivation.
- *(1.3+)* Ends the user's sessions. After a reactivation (`is_active: true`) they sign in again; the password is unchanged.
- Revokes the user's pending invite links: unused site invite links, pending board invites and active, unused group invite links. Each affected board and group receives an `invite_link.revoked` event. Consumed single-use links are left as they are.
- Turns off every public [board share link](boards.md#board-sharing) the user enabled. Each affected board receives a `board.updated` event and, *(1.3+)* for board admins only, a [`share_link.updated`](websocket-events-access.md#share-link-events-since-13) event.

Clearing access flags:

- Clearing `can_access_all_content` (the only flag that confers group-admin rights; `is_site_admin` does not) revokes the user's unused group invite links that they can no longer administer. Links where they are still a group admin by membership are kept.
- Clearing `can_access_all_content` or `is_site_admin` also turns off the public board share links the user enabled on boards where they are no longer a board admin by membership, ownership or group role. Each affected board receives a `board.updated` event and, *(1.3+)* for board admins only, a [`share_link.updated`](websocket-events-access.md#share-link-events-since-13) event.

Clearing `is_site_admin` revokes the user's unused site invite links. Site invite links create accounts only while their creator is an active site admin (see [`GET /api/v1/admin/invite-links/`](admin-invites.md#get-apiv1admininvite-links)).

**Request**
```json
{ "is_active": false }
```

**Errors**

| Status | Body | When |
|---|---|---|
| `400 Bad Request` | `{"detail": "..."}` | Invalid field value, or attempting to demote yourself / the last active site admin, or to set `is_site_admin: false` on a superuser (remove superuser status first; the body carries both `detail` and an `is_site_admin` field error). |
| `400 Bad Request` | `{"can_access_all_content": ["Only a superuser can grant all-content access."], "detail": "Only a superuser can grant all-content access."}` | *(1.3+)* A non-superuser tried to grant `can_access_all_content`. |
| `403 Forbidden` | `{"detail": "..."}` | Caller is not a site admin. |
| `409 Conflict` | `{"code": "owned_boards", "detail": "...", "owned_boards": [{"id", "uid", "name"}, ...]}` | Caller tried to deactivate a user who owns one or more boards. |
| `409 Conflict` | `{"detail": "The active account \"<username>\" already signs in with this account's email address or username. Change one of the two accounts or deactivate the other one, then try again.", "code": "email_in_use"}` | *(1.3+)* `is_active: true` on an inactive account while another active account signs in with its email address or username. |
| `409 Conflict` | `{"detail": "This account was changed by another request, so it was not reactivated. Try again.", "code": "account_changed"}` | *(1.3+)* `is_active: true` on an inactive account whose email address or username changed while the request ran. |

Limits and exceptions:

- **`400` grant refused:** this is a caller who is not an active superuser setting `can_access_all_content: true` on an account that does not have it. Nothing in the request is applied.
- **`403`:** *(1.3+)* a demotion (`is_site_admin: false`) or deactivation (`is_active: false`) verifies the caller's access again when the change is applied; if it no longer holds, this response is returned and nothing is changed.
- **`409` `owned_boards`:** raised by setting `is_active: false`. Use [`POST /api/v1/admin/users/{id}/deactivate/`](#post-apiv1adminusersiddeactivate) instead and supply a `transfers` list. The `owned_boards` array identifies which boards block the deactivation.
- **`409` `email_in_use` and `account_changed`:** *(1.3+)* raised by setting `is_active: true` on an inactive account. Nothing in the request is applied.
    - `email_in_use`: the `detail` names the other account by username. Inactive accounts never block, and a `PATCH` on an account that is already active is not checked. To resolve it, see [Reactivating an account whose address is in use](../administration/admin-panel.md#reactivating-an-account-whose-address-is-in-use).
    - `account_changed`: send the request again.

### `POST /api/v1/admin/users/{id}/deactivate/`

Deactivate a user account and transfer ownership of any boards they own to other members.

*(1.3+)* An actual deactivation is recorded in the [action log](admin-action-log.md#action-log) as `user.deactivated` (with `site_invite_links_revoked`), in the same transaction.

**Watch out:** Deactivation also does the following:

- Deletes the user's personal access tokens and API auth token.
- *(1.3+)* Ends the user's sessions. After a reactivation they sign in again; the password is unchanged.
- Revokes the user's unused site invite links.
- *(1.2+)* Revokes their pending [board invites](boards.md#board-invites) (`revoked_by` is the caller; each board gets an `invite_link.revoked` event).
- *(1.2+)* Revokes their active, unused [group invite links](groups.md) (each affected group receives an `invite_link.revoked` event). Consumed single-use links are left as they are.
- *(1.2+)* Turns off every public [board share link](boards.md#board-sharing) the user enabled; each affected board receives a `board.updated` event and, *(1.3+)* for board admins only, a [`share_link.updated`](websocket-events-access.md#share-link-events-since-13) event.

Links enabled before the enabler was recorded (for example under 1.1, or 1.2.0-beta.3 and earlier), record no enabler and no longer resolve from the upgrade on, whoever is deactivated ([upgrade notes](../administration/upgrade/1.2-behavior.md)).

*(1.3+)* Each board whose ownership the `transfers` list moves receives a `board.updated` event on its [board channel](websocket-connecting.md#board-channel) with the new `owner`, recorded in the board's change feed. A board in a group also receives it on that [group's channel](websocket-group-channel.md#group-channel-since-11), so open board pages and group board lists show the new owner without a reload.

**Permission:** `IsSiteAdmin`. Cannot deactivate your own account. Only a superuser can deactivate a superuser account (`400`).

If the target user owns boards, you must supply a `transfers` list mapping each owned board to an eligible recipient, who needs access to the board as a direct member or through group membership (group-inherited access is accepted). If any owned board has no eligible target (the user is its sole member, with no group-inherited members either), the request returns `400 Bad Request` with details.

**Request body**

| Field | Type | Required | Description |
|---|---|---|---|
| `transfers` | array | Conditional | Required when the user owns boards; each entry maps one board to a new owner. |
| `transfers[].board_id` | integer | Yes | ID of the board to transfer. |
| `transfers[].transfer_to` | integer | Yes | ID of the new owner, who must be an existing board member. |

```json
{
  "transfers": [
    { "board_id": 12, "transfer_to": 7 },
    { "board_id": 18, "transfer_to": 7 }
  ]
}
```

**Response** `200 OK` — the updated user object (same shape as `GET /api/v1/admin/users/`).

```json
{
  "id": 4,
  "username": "carol",
  "email": "carol@example.com",
  "display_name": "Carol Jones",
  "first_name": "Carol",
  "last_name": "Jones",
  "avatar_url": null,
  "is_active": false,
  "is_site_admin": false,
  "can_access_all_content": false,
  "is_superuser": false,
  "has_completed_tour": true,
  "must_change_password": false,
  "date_joined": "2025-11-02T08:00:00Z",
  "last_login": "2026-11-20T14:05:41Z",
  "owned_boards": []
}
```

After a successful deactivation with transfers, `owned_boards` will be `[]` — all boards have been transferred to their new owners.

**Errors**

| Status | Reason |
|---|---|
| `400 Bad Request` | A `transfer_to` does not have access to the specified board (neither direct membership nor group-inherited access) |
| `400 Bad Request` | A board in the `transfers` list does not belong to this user |
| `403 Forbidden` | Caller is not a site admin. |
| `409 Conflict` | User owns one or more boards and no `transfers` were provided |

*(1.3+)* the caller's access is verified again when the deactivation is applied; if it no longer holds, the `403` is returned and nothing is changed.

If a `transfers` item is malformed (missing or non-integer `board_id` or `transfer_to`), the `400` body keys the item errors by zero-based item index, for example `{"transfers": {"1": {"board_id": ["A valid integer is required."]}}}`; valid items are omitted.

### `POST /api/v1/admin/users/{id}/clear-lockout/`

Clear the target user's per-account login lockout early. The `login_failed` lockout (5 failed login, password-change or password-confirmation attempts / 5 minutes; see [Rate limiting](../architecture/deployment.md#rate-limiting)) normally expires on its own. This endpoint lets a site admin lift it at once, for a user who can't wait and either can't complete a password reset (the other early-recovery path, which clears it automatically) or has no need to change their password.

**Permission:** `IsSiteAdmin`. Only a superuser can clear the lockout of a superuser account (`400` otherwise).

Idempotent — calling it on an account that isn't currently locked out succeeds and changes nothing. Visiban accepts login by username or email, and since 1.2 both count against one lockout keyed on the account. The call clears that lockout, plus the username- and email-string buckets (used for identifiers that don't resolve to exactly one account, and by lockouts recorded before the upgrade).

**Request body:** none.

**Response** `200 OK` — the user object (same shape as `GET /api/v1/admin/users/`).

**Errors**

| Status | Body | When |
|---|---|---|
| `403 Forbidden` | `{"detail": "..."}` | Caller is not a site admin. |
| `404 Not Found` | `{"detail": "User not found."}` | No user exists with that ID. |

---

## Legacy tokens

List and revoke personal access tokens created before 1.2.

**Why it matters:** you can ask owners to replace them before you turn on `PAT_REFUSE_LEGACY_TOKENS`.

### `GET /api/v1/admin/legacy-tokens/`

> **Added in 1.3**

List every unexpired personal access token created before 1.2 (no scopes recorded), across all
users, so an administrator can ask each owner to replace theirs before
`PAT_REFUSE_LEGACY_TOKENS` is turned on (see [Legacy tokens](auth-tokens.md#legacy-tokens)).
To revoke one, see [`DELETE /api/v1/admin/legacy-tokens/{id}/`](#delete-apiv1adminlegacy-tokensid).

Site-admin only. A personal access token needs the `admin` and `read` scopes. Anonymous requests
get `401`; a user who is not a site admin, or a token without the `admin` scope, gets `403`.

A token with an empty scope list (`[]`) is not a legacy token and is not listed. Expired tokens are
not listed, since they can no longer authenticate. Ordered by `last_used_at`, most recent first,
never-used tokens last.

**Query parameters**

| Param | Description |
|---|---|
| `offset` / `page_size` | Standard pagination (default 50, max 200). |

**Response `200 OK`**

```json
{
  "count": 1,
  "offset": 0,
  "page_size": 50,
  "results": [
    {
      "id": 17,
      "name": "ci-deploy",
      "prefix": "vbn_3f9a",
      "owner": {"id": 42, "username": "jordan"},
      "created_at": "2026-03-02T10:15:00Z",
      "last_used_at": "2026-12-10T08:01:12Z",
      "expires_at": null
    }
  ]
}
```

`prefix` is the same non-secret display prefix the owner sees in their own token list.
`last_used_at` and `expires_at` are `null` for a token never used or that never expires. The owner's
email address is not included.

### `DELETE /api/v1/admin/legacy-tokens/{id}/`

> **Added in 1.3**

Revoke one listed legacy token, whoever owns it. This is the same revocation the owner gets from
[`DELETE /api/v1/auth/tokens/{id}/`](auth-tokens.md#delete-apiv1authtokensid): the token is deleted, so the next request
with it gets `401`, and a WebSocket opened with it closes at its next credential re-check. The
owner's other tokens are not touched, and the owner is not notified.

Site-admin only. A personal access token needs the `admin` and `write` scopes. Anonymous requests
get `401`; a user who is not a site admin, or a token without those scopes, gets `403`. An
administrator may revoke their own legacy token here too.

| Status | When |
|---|---|
| `204 No Content` | The token was revoked. No body. |
| `404 Not Found` | `{"detail": "Legacy token not found."}`: no such id, or the token is not a legacy token (it has scopes, including an empty list), or it has expired. |

**Revoking twice:** the first call answers `204`; the token is gone, so a repeat answers `404` and
writes no second log entry. Clients treat `404` after a successful revoke as "already done".

Recorded in the [action log](admin-action-log.md#action-log) as `legacy_token.revoked` with
`{"token_id": 17, "prefix": "vbn_3f9a", "owner_id": 42, "owner_username": "jordan"}`. The token
value and its hash are never stored or logged.
