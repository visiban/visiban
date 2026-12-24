# Read and update your profile, and search users

Read and update the signed-in user's profile and preferences, and search for other users.

**Why it matters:** clients build their account settings and user pickers on these endpoints.

**Go deeper:** [send the token](authentication.md#2-make-authenticated-requests), [trailing slashes](authentication.md), [Common errors](authentication.md#common-errors).

---

## User profile

Read and update the signed-in user's profile and preferences.

**Watch out:** the instance flags on `/auth/user/` are frozen for 1.x, so clients can rely on them.

### Frozen instance flags on `/auth/user/`

`/auth/user/` (and `/auth/me/`) is the identity object, and the instance-wide flags already on it are **frozen**: `uploads_enabled`, `git_lens_enabled`, `maintenance_mode`, `maintenance_message`, `demo_mode`, and `demo_next_reset_at`. They stay for the 1.x contract and are never removed or renamed.

**Why:** each flag on this object can add a settings, cache, or database read to every `/auth/user/` request and becomes a permanent field on a 1.0+ identity object.

**The rule:** new instance-level flags go on [`GET /api/v1/auth/site-config/`](auth-registration.md#get-apiv1authsite-config) (or a capabilities payload), never on this object. Only per-user state belongs here.

All of them except `uploads_enabled` also appear on `site-config`: `git_lens_enabled`, `maintenance_mode`, `maintenance_message`, `demo_mode`, and `demo_next_reset_at`. Both copies come from the same code, so they always report the same values and types. Tests pin both field sets (`backend/accounts/tests/test_current_user_instance_flags_frozen_1664.py` and `test_site_config_instance_flags_1872.py`), and a type assertion keeps the TypeScript `User` and `SiteConfig` in step.

!!! warning "Deprecated in 1.2: read instance flags from `site-config`"
    `maintenance_mode`, `maintenance_message`, `demo_mode`, and `demo_next_reset_at` on `/auth/user/` and `/auth/me/` are **deprecated**. Read them from [`GET /api/v1/auth/site-config/`](auth-registration.md#get-apiv1authsite-config).

    - The OpenAPI schema marks the `/auth/user/` copies `deprecated: true`.
    - They are still returned, with unchanged values, for the whole 1.x line. Removal needs a major version.

    `git_lens_enabled` is **not** deprecated on `/auth/user/`. It is a frozen 1.x field there (#1666), and `site-config` carries the same value.

    The bundled web app reads these four from `site-config` (#1913) and no longer reads the `/auth/user/` copies. Third-party clients should do the same.

### `GET /api/v1/auth/me/`
Returns the authenticated user's profile.

!!! note
    `GET /api/v1/auth/user/` (dj-rest-auth's built-in endpoint, and the one the bundled SPA
    actually bootstraps from) returns the identical shape — both are served by
    `CurrentUserSerializer`. This section documents the fields once, under `/auth/me/`.

**Permission:** Requires authentication.

**Response fields include:** `id`, `username`, `email`, `first_name`, `last_name`, `display_name`, `avatar_url`, `is_site_admin`, `can_access_all_content`, `is_superuser`, `uploads_enabled`, `git_lens_enabled`, `maintenance_mode`, `maintenance_message`, `demo_mode`, `demo_next_reset_at`, `must_change_password`, `must_change_username`, `has_usable_password`, `has_completed_tour`, `timezone`, `date_format`, `time_format`, `number_locale`, `close_editor_on_enter`, `notif_card_assigned`, `notif_mentioned`, `notif_due_soon`, `notif_card_moved`, `notif_comment_added`, `notif_board_invite`, `notif_stale`, `email_notif_card_assigned`, `email_notif_mentioned`, `email_notif_due_soon`, `email_notif_card_moved`, `email_notif_comment_added`, `default_board_id`, `theme`, `show_column_rules`, `advanced_filters_open`, `pending_email`, `pending_connect_provider`, `pending_connect_identity`, `dismissed_notices`.

| Field | Type | Description |
|---|---|---|
| `is_site_admin` | boolean | Whether the user can access the `/admin` admin panel and admin API. |
| `can_access_all_content` | boolean | Whether the user has read/write access to every board and group regardless of membership. |
| `is_superuser` | boolean | Whether this account is a Django superuser. |
| `uploads_enabled` | boolean | Instance-wide setting reflecting whether file attachment uploads are currently permitted. |
| `git_lens_enabled` | boolean | Instance-wide setting reflecting whether the [Issue Board Lens](../features/issue-board-lens.md) is enabled (`GIT_LENS_ENABLED`). |
| `maintenance_mode` | boolean | Instance-wide setting reflecting whether the instance is in read-only maintenance mode. |
| `maintenance_message` | string | The notice to show while `maintenance_mode` is `true`. |
| `demo_mode` | boolean | Whether the instance is a public hosted demo (`DEMO_MODE`). |
| `demo_next_reset_at` | string (ISO 8601 UTC) or null | The next scheduled demo reset, computed server-side from `DEMO_RESET_SCHEDULE`. |
| `pending_email` | string or null | An email change that is waiting for confirmation, or `null`. |
| `pending_connect_provider` | string or null | A provider this session tried to sign in with whose email matched this account, or `null`. |
| `pending_connect_identity` | string or null | How the provider names the account that tried — its username where it has one, else its email. |
| `theme` | string | The user's preferred color scheme. One of `"system"`, `"dark"`, or `"light"`. Defaults to `"system"`. |
| `show_column_rules` | boolean or null | Whether you always see a board's column rules (entry requirements and stale thresholds). |
| `advanced_filters_open` | boolean or null | Whether the board Filters panel opens with its Advanced section expanded. |
| `dismissed_notices` | array of strings | The one-time notices you should not be shown, sorted. |
| `notif_stale` | boolean | Receive an in-app notification when a card you own has been in its column longer than that column's stale threshold. |
| `email_notif_card_assigned` | boolean | Also email the user when a card is assigned to them. |
| `email_notif_mentioned` | boolean | Also email the user when they are @mentioned. |
| `email_notif_due_soon` | boolean | Also email the user when a card they own is due within 24 hours. |
| `email_notif_card_moved` | boolean | Also email the user when a card they own is moved. |
| `email_notif_comment_added` | boolean | Also email the user when someone else comments on a card they created or are assigned to. |

**Yes, but:**

- **`can_access_all_content`:** independent of `is_site_admin` for non-superusers; a superuser always has it — see [Site Admins](../administration/site-admins.md).
- **`is_superuser`:**
    - Sent only for your own account, on `/auth/me/` and `/auth/user/`, never on a user embedded in a board, card, or member payload.
    - Changed only in the [Django admin](../administration/django-admin.md). Read-only. Added in 1.3.
- **`uploads_enabled`:** when `false`, the attachment UI is hidden and upload attempts return `403`.
- **`git_lens_enabled`:**
    - When `false`, the SPA hides the Lens tab, board settings, and related API surface entirely. Read-only. Added in 1.2.
    - Also on [`site-config`](auth-registration.md#get-apiv1authsite-config); not deprecated here.
- **`maintenance_mode`:**
    - When `true`, non-admin writes return `503` — see [Maintenance mode](admin-settings.md#maintenance-mode). Read-only. Added in 1.2.
    - **Deprecated:** read it from [`site-config`](auth-registration.md#get-apiv1authsite-config).
- **`maintenance_message`:**
    - Always non-empty in that case (the server substitutes a built-in default for a blank operator message), and `""` otherwise.
    - Plain text — render it as text, never as HTML. Read-only. Added in 1.2. **Deprecated:** read it from [`site-config`](auth-registration.md#get-apiv1authsite-config).
- **`demo_mode`:**
    - When `true`, unsafe requests outside a small allowlist return `403` with `code: "demo_read_only"` — see [Hosted demo instance](../administration/demo-data.md#hosted-demo-instance).
    - Read-only. Added in 1.2. **Deprecated:** read it from [`site-config`](auth-registration.md#get-apiv1authsite-config).
- **`demo_next_reset_at`:** `null` unless `demo_mode` is `true`. Read-only. Added in 1.2. **Deprecated:** read it from [`site-config`](auth-registration.md#get-apiv1authsite-config).
- **`pending_email`:** only set on instances with `EMAIL_VERIFICATION=mandatory` — see [`PATCH /api/v1/auth/me/`](#patch-apiv1authme). While it is set, `email` still holds the current address. Read-only. Added in 1.2.
- **`pending_connect_provider`:**
    - See `account_exists` under [Auth error redirects](auth-login.md#auth-error-redirects). While set, the SPA offers once to connect it.
    - Expires after 10 minutes. It is also cleared by [`DELETE /api/v1/auth/me/pending-connect/`](#delete-apiv1authmepending-connect), by any connect attempt for that provider, or once the provider is connected.
    - Only reported to the account(s) the attempt matched: a sign-in by any other account in the same browser, or a sign-out, discards it. Read-only. Added in 1.2.
- **`pending_connect_identity`:** it lets the SPA's prompt show which account it would connect. `null` whenever `pending_connect_provider` is. Read-only. Added in 1.2.
- **`show_column_rules`:**
    - `null` (the default) means you have not chosen, and follows the default: a column's rules show when a card is headed into it. `true` always shows them; `false` shows them only when relevant.
    - A board's [`always_show_column_rules`](boards.md#always_show_column_rules-since-13-3174) lock overrides it.
    - Display only: column rules are in every payload whatever this says. Writable, including back to `null`. Added in 1.3.
- **`advanced_filters_open`:**
    - Stored on the account, so it follows you across devices. `null` means the user has not chosen (new accounts, and the initial state).
    - The web client seeds it to `true` once, while it is `null`, when a saved filter or Recent filter uses an Advanced field, so seeding happens once per account rather than once per browser.
    - Writable. Added in 1.3; nullable since 1.3 as an additive change.
- **`dismissed_notices`:**
    - Each is one of `tip_sub_columns`, `tip_tracks`, `tip_entry_requirements`, `upgrade_line`, `upgrade_line_admin`, `moved_board_actions`, `moved_view`, `tip_compact_marks`, `tip_child_cards`, `tip_dimensions`, `tip_child_cards_use`; new values may be added in a minor release, so ignore ones you don't know.
    - Lists the notices you dismissed with [`POST /api/v1/auth/me/notices/{key}/dismiss/`](#post-apiv1authmenoticeskeydismiss), plus `upgrade_line`, `upgrade_line_admin`, `moved_board_actions` and `moved_view` whenever you are not eligible for them.
    - Eligible means your account was created before this server upgraded to 1.3 (the "Moved here" notes describe that release's toolbar). A server installed fresh at 1.3 or later, or one whose upgrade time was not recorded, lists all four for everyone.
    - `tip_compact_marks` (the one-time note that explains the marks on Compact cards) is never implied: it is for new accounts too. Read-only. Added in 1.3.
    - `tip_child_cards` (the one-time line under a card's checklist that points to child cards) is never implied either. Added in 1.3.
- **`notif_stale`:** *Changed in 1.3*: it uses the time in the column. Defaults to `false`. Writable. Added in 1.2.
- **`email_notif_*` rows:**
    - Each has no effect while its in-app toggle is `false`:
        - `email_notif_card_assigned`: `notif_card_assigned`
        - `email_notif_mentioned`: `notif_mentioned`
        - `email_notif_due_soon`: `notif_due_soon`
        - `email_notif_card_moved`: `notif_card_moved`
        - `email_notif_comment_added`: `notif_comment_added`
    - All default to `false`, are writable, and were added in 1.2.

**Example response (excerpt)**

```json
{
  "id": 12,
  "username": "alice",
  "email": "alice@example.com",
  "display_name": "Alice Smith",
  "theme": "dark",
  "timezone": "America/New_York",
  "default_board_id": 5
}
```

### `PATCH /api/v1/auth/me/`
Update the authenticated user's profile. All fields are optional.

**Permission:** Requires authentication.

**Writable fields:** `username`, `email`, `first_name`, `last_name`, `display_name`, `avatar_url`, `has_completed_tour`, `timezone`, `date_format`, `time_format`, `number_locale`, `close_editor_on_enter`, `notif_card_assigned`, `notif_mentioned`, `notif_due_soon`, `notif_card_moved`, `notif_comment_added`, `notif_board_invite`, `notif_stale`, `email_notif_card_assigned`, `email_notif_mentioned`, `email_notif_due_soon`, `email_notif_card_moved`, `email_notif_comment_added`, `default_board_id`, `theme`, `show_column_rules` (1.3+), `advanced_filters_open` (1.3+). The write-only `current_password` field (below) is accepted alongside them and is never returned.

**Request body fields**

| Field | Type | Required | Description |
|---|---|---|---|
| `username` | string | No | 1-150 characters; letters, digits, and `@/./+/-/_` only. |
| `email` | string | No | A valid email address, or `""` to clear it. |
| `current_password` | string | Only when changing `email` on an account that has a password | **Added in 1.2.** The account's current password. |
| `avatar_url` | string | No | URL of the user's avatar image. |
| `theme` | string | No | Color scheme preference. One of `"system"`, `"dark"`, or `"light"`. Defaults to `"system"` for new accounts. |
| `show_column_rules` | boolean \| null | No | `true` to always show column rules, `false` to show them only when relevant, `null` to go back to the default. |
| `advanced_filters_open` | boolean or null | No | Whether the Filters panel opens with Advanced expanded. |
| `default_board_id` | integer \| null | No | Board to redirect to after login. |

**Yes, but:**

- **`username`:**
    - Must not match another account's username **ignoring case** (the same rule as [`POST /api/v1/auth/choose-username/`](auth-login.md#post-apiv1authchoose-username)) or another active account's email address (1.2+).
    - Re-casing your own username is allowed, and so is a username equal to your own email.
    - **Changing the username is available from an interactive session only (1.2+):** a request authenticated with a token (a personal access token or the login API token) that sends a different value, including a case-only change or a blank, answers `403` before anything is written. Omitting `username` or sending the stored value back unchanged is not a change.
    - A request that changes it also counts against that endpoint's rate limit (the two share one per-user budget), and clears `must_change_username`.
- **`email`:**
    - A **new** address must not match another active account's email or any account's username, ignoring case (1.2+).
    - A request that changes `email` counts against the same per-user budget as a username change.
    - On instances with `EMAIL_VERIFICATION=mandatory`, a new address doesn't take effect on this request (see below) and is checked against other accounts only when the link is confirmed (a collision then answers `409`, see below), and clearing an existing address is refused.
    - **Changed in 1.2:** changing `email` (including clearing it, or a case-only change) is available from an interactive session only. A request authenticated with a token (a personal access token or the login API token) that changes it is refused with `403 Forbidden` and nothing in the request is applied, whatever the `EMAIL_VERIFICATION` setting.
    - Omitting `email`, or sending the current value unchanged, is not a change, so token clients can still update the other fields. On an account with a password, a change also needs `current_password` (below).
    - **Changed in 1.2:** on an account without a usable password (`has_usable_password: false`), a change instead needs the session to have signed in to the account through one of its connected sign-in providers within the last 5 minutes (allauth's `ACCOUNT_REAUTHENTICATION_TIMEOUT`, default 300 seconds), the same rule as setting a first password.
    - Without that recent sign-in it answers `403 Forbidden` with `{"detail": "...", "code": "recent_login_required"}`. This is checked before any other `email` rule, and nothing in the request is applied, whatever the `EMAIL_VERIFICATION` setting.
- **`current_password`:**
    - A request that changes `email` (including clearing it, or a case-only change) on an account with a usable password (`has_usable_password: true`) must include it, in every `EMAIL_VERIFICATION` mode.
    - It is checked before any other `email` rule. A missing or wrong value answers `400` with a `current_password` error and nothing in the request is applied.
    - A wrong value counts toward the same per-account failed-attempt lockout as login and the password-change endpoints.
    - The change is refused with the same `400` if the account's password changed while the request was in flight (including a hash re-encode at login with the same password); the client should retry.
    - Accounts that sign in only through an identity provider (`has_usable_password: false`) don't send it; they need a recent provider sign-in instead (see `email`).
    - Requests that don't change `email` don't need it, and a value sent with them is ignored. Write-only: never returned. Also applies to `PATCH` and `PUT /api/v1/auth/user/`.
- **`avatar_url`:**
    - Must be an absolute `http://` or `https://` URL with a host and no embedded credentials (`user:pass@`), or an empty string to clear.
    - Any other value (`javascript:`, `data:`, relative paths, `ftp:`) is rejected with `400` and an `avatar_url` error. Validated on write only; values stored earlier are returned unchanged.
- **`show_column_rules`:** any other value answers `400` with a `show_column_rules` error. Added in 1.3.
- **`advanced_filters_open`:** `true` or `false` stores the choice; `null` resets it to "not chosen" (same as `show_column_rules`). Any other type answers `400` with an `advanced_filters_open` error. Added in 1.3; `null` is accepted too.
- **`default_board_id`:** must be a board the user is a member of, or `null` to clear.

**`default_board_id`** — set the board to redirect to after login. Accepts a board `id` (integer) or `null` to clear.

The value must be a board the requesting user is a member of; supplying a foreign board ID returns `400 Bad Request`, which prevents enumeration of boards the user has no access to. *(1.2+)* A membership whose stored role is not one of the four roles (`admin`, `member`, `collaborator`, `viewer`) does not count.

> **Changed in 1.2** (#1273) — `username` is now checked case-insensitively and rate-limited, and under `EMAIL_VERIFICATION=mandatory` a changed `email` needs confirmation before it takes effect. Both fields remain writable. Earlier releases stored either value directly.

**Notice to the previous address** (**added in 1.2**) — once an account's email actually changes to a different address, the previous address gets a short notice that the email changed.

- "Actually changes" covers a direct change, a confirmed change under `EMAIL_VERIFICATION=mandatory`, or a change on the `/accounts/email/` page or in the Django admin.
- The notice omits the new address.
- A case-only change, or an account that had no address, sends nothing.
- A failed send does not undo or fail the change.

**The previous address leaves the account** (**changed in 1.3**) — the same change removes the previous address from the account's list of addresses, so password reset and sign-in matching no longer recognize it, and withdraws a change still waiting for confirmation. The new address becomes the primary one, unconfirmed unless the account had already confirmed it. The exception is **Make Primary** on the `/accounts/email/` page, which keeps the other address, if it was confirmed, as a secondary one until it is removed there, and leaves a pending change pending.

**Notices for accounts without a password** (**added in 1.2**) — on an account with no usable password (identity-provider sign-in only), these events send short notices:

- **Address added or confirmed** (on the `/accounts/email/` page, through `POST /api/v1/auth/registration/verify-email/`, or as a pending change under `EMAIL_VERIFICATION=mandatory`): a notice goes to the account's current email, never to the added address. At most one such notice is sent per account per hour. A confirmation that changes the account's email sends only the previous-address notice above.
- **First password set** (through `POST /api/v1/auth/password/reset/confirm/`, `POST /api/v1/auth/change-password/` or `POST /api/v1/auth/password/change/`): the account's email address and every verified address on the account (at most ten in all) receive a notice, one message each.

The notices contain fixed text only, and a failed send does not fail the request. Accounts with a password get neither notice.

**Changing `email` when verification is mandatory** — when the instance sets `EMAIL_VERIFICATION=mandatory` and `email` differs from the current address (ignoring case), the request still returns `200 OK`, but:

- `email` in the response (and on the account) is **unchanged**, so it's still the address used for login, password resets, and notification email.
- `pending_email` in the response holds the new address, and a confirmation link is emailed to it.
- The address switches when the link is confirmed through `POST /api/v1/auth/registration/verify-email/` (the link opens the SPA's `/confirm-email/<key>` page, which calls it). `pending_email` then returns to `null`, and the old address is removed from the account.
- Requesting another address before confirming replaces the pending one, and the earlier link stops working.
    - Email-change requests, withdrawals, and resends for one account are serialized, so two `PATCH` requests racing each other apply one after the other and the later one replaces the earlier one.
    - Resending to the same pending address is subject to the confirmation-email rate limit; if a resend is skipped, the link already sent still works.
    - To resend the link without re-submitting the form, use [`POST /api/v1/auth/me/pending-email/resend/`](#post-apiv1authmepending-emailresend).
- Sending `email` equal to the current address (ignoring case) while a change is pending **withdraws** it: `pending_email` returns to `null` and the pending link stops working ([`DELETE /api/v1/auth/me/pending-email/`](#delete-apiv1authmepending-email) does the same thing explicitly).
    - Only the address exactly as stored is not a change; a case-only difference is a change. So a request authenticated with a token is refused with `403 Forbidden`.
    - A session on an account with a password must also send `current_password` or gets `400`, and a session on an account without a password needs a recent provider sign-in or gets `403` with `"code": "recent_login_required"` (see `email` above).
    - A `PATCH` that omits `email` leaves a pending change alone.
    - A round-trip update, where a client GETs the profile, modifies it, and PATCHes or PUTs the full object back (including `PUT /api/v1/auth/user/`), sends the current `email` and therefore **also withdraws** a pending change. Clients should send `email` only when the user edited it.
- Choosing an address that is already a verified address of your own account applies it immediately — unless that address collides with another account's username or active email (1.2+, #1221, #1312), in which case the request answers `400` instead (see the error table below), the same collision rule the initial request-time check above applies.
- An address already verified by another account, or (1.2+, #1221) already held by another active account (even unverified) or used as another account's username, can't be confirmed. Following its link answers `409` with `code: "email_in_use"` (see [Verify email](auth-registration.md#post-apiv1authregistrationverify-email)); `pending_email` stays set until the change is withdrawn or replaced.
- `pending_email` only reflects a change requested through this endpoint. Other unconfirmed addresses on the account (for example, ones imported by a social login) are never reported as pending, and they're not removed by a change request or its confirmation. [Setting a password](auth-login.md#api-token-on-password-change) does remove the never-confirmed ones (since 1.3).

With `optional` (the default) or `none`, `email` is written directly, as before (including `""` to clear it), and `pending_email` stays `null`.

**Example — set theme**

```json
PATCH /api/v1/auth/me/
{ "theme": "dark" }
```

**Example — set default board**

```json
PATCH /api/v1/auth/me/
{ "default_board_id": 5 }
```

**Errors**

| Status | Reason |
|---|---|
| `400 Bad Request` | `theme` is not one of `"system"`, `"dark"`, or `"light"` — response body contains `{"theme": ["..."]}`  |
| `400 Bad Request` | `default_board_id` refers to a board the user is not a member of |
| `400 Bad Request` | `username` is taken by another account, or is another active account's email (compared ignoring case) — `{"username": ["That username is already taken."]}` |
| `400 Bad Request` | `email` changed to another active account's email or any account's username (compared ignoring case; under `EMAIL_VERIFICATION=mandatory` this is checked when the change is confirmed instead) — `{"email": ["That email address is already in use."]}` |
| `400 Bad Request` | `email` is `""` on an account that has an address, when the instance sets `EMAIL_VERIFICATION=mandatory` — `{"email": ["An email address is required."]}` |
| `400 Bad Request` | The request changes `email` on an account with a password and omits `current_password` — `{"current_password": ["Enter your current password to change your email address."]}` |
| `400 Bad Request` | The request changes `email` and `current_password` is wrong — `{"current_password": ["Your current password was entered incorrectly. Please enter it again."]}` |
| `429 Too Many Requests` | The account's failed-attempt lockout is active (too many wrong passwords here, at login, or at a password-change endpoint) — `{"detail": "Too many failed attempts. Try again later."}` |
| `403 Forbidden` | The request changes `email` and was authenticated with a token — `{"detail": "Changing the email address is available from an interactive session only."}`. |
| `403 Forbidden` | **Added in 1.2.** The request changes `email` on a password-less account without a recent provider sign-in — `{"detail": "To change your email address, sign out, sign in again with your sign-in provider, ...", "code": "recent_login_required"}`. |
| `403 Forbidden` | The request changes `username` and was authenticated with a token — `{"detail": "Changing the username is available from an interactive session only."}`. |
| `429 Too Many Requests` | Too many username or email changes — the request changed `username` or `email` and exhausted the per-user budget it shares with `POST /api/v1/auth/choose-username/` |
| `401 Unauthorized` | Request is not authenticated |

**Yes, but:**

- **`current_password` is wrong:** the same `400` answers when the account's password changed while the request was in flight (including a hash re-encode at login with the same password; retry).
- **`email` changed with a token:** the token is a personal access token or the login API token, rather than an interactive session. Also applies to `PATCH` and `PUT /api/v1/auth/user/`.
- **`email` changed on a password-less account:**
    - This means `has_usable_password: false`, and a session that has not signed in to the account through one of its connected sign-in providers within the last 5 minutes (`ACCOUNT_REAUTHENTICATION_TIMEOUT`, default 300 seconds).
    - Checked before any other `email` rule; nothing in the request is applied. Also applies to `PATCH` and `PUT /api/v1/auth/user/`.
- **`username` changed with a token:** the token is a personal access token or the login API token, rather than an interactive session. Nothing in the request is applied. Also applies to `PATCH` and `PUT /api/v1/auth/user/`.

### `GET /api/v1/auth/user/` / `PUT /api/v1/auth/user/` / `PATCH /api/v1/auth/user/`

The same profile as `/auth/me/`, served by dj-rest-auth: it reads and writes through the same `CurrentUserSerializer`, so the response fields, writable fields, validation and errors are those of [`GET`](#get-apiv1authme) and [`PATCH /api/v1/auth/me/`](#patch-apiv1authme). **Permission:** requires authentication. Like `/auth/me/`, it stays reachable while a forced password or username change is pending, so the app can read those flags.

- `PATCH` changes only the fields you send; none is required.
- `PUT` requires `username` (`400` with `{"username": ["This field is required."]}` without it). Any other writable field you leave out keeps its current value; it is not reset.
- Read-only, ignored if sent: `id`, `is_site_admin`, `can_access_all_content`, `is_superuser`, `must_change_password`, `must_change_username`, `has_usable_password`, `uploads_enabled`, `git_lens_enabled`, `maintenance_mode`, `maintenance_message`, `demo_mode`, `demo_next_reset_at`, `pending_email`, `pending_connect_provider` and `pending_connect_identity`.
- A request that changes `username` or `email` draws on the `choose_username` budget (10/minute per user), shared with `POST /api/v1/auth/choose-username/` and `PATCH /api/v1/auth/me/`; over it the answer is `429`. A request that re-sends the stored values is not counted. The interactive-session-only `403`s and the `email` rules in the `PATCH /auth/me/` error table apply here too.

### `DELETE /api/v1/auth/me/pending-email/`

Withdraw the authenticated user's pending email change (see [Changing `email` when verification is mandatory](#patch-apiv1authme)). The unconfirmed address is removed from the account, so the link already sent stops working, and `email` is unchanged. Added in 1.2 (#1293).

Only the address the pending change tracks is removed. Concurrent change requests are serialized (see above), so there is only ever one such address.

**Permission:** Requires authentication, from an interactive session only (changed in 1.2, #1838): a request authenticated with a token (a personal access token or the login API token) answers `403 Forbidden` and nothing is changed, the same rule as changing `email` itself. Acts only on the caller's own pending change; the request takes no address or id. Blocked while the account has a forced password or username change pending, like other profile endpoints except `GET`/`PATCH /api/v1/auth/me/`.

**Request body:** none.

**Response** `204 No Content` — no body. To show the new state, re-fetch the profile with [`GET /api/v1/auth/me/`](#get-apiv1authme) or `GET /api/v1/auth/user/`, or set both `pending_connect_provider` and `pending_connect_identity` to `null`.

Idempotent.

Idempotent: with no change pending it changes nothing and still returns `204`. Other unconfirmed addresses on the account (for example, ones imported by a social login) are not removed by this call.

| Status | Reason |
|---|---|
| `401 Unauthorized` | Request is not authenticated |
| `403 Forbidden` | Authenticated with a token rather than an interactive session — `{"detail": "Changing the email address is available from an interactive session only."}` |
| `403 Forbidden` | A forced password or username change is pending |

### `DELETE /api/v1/auth/me/pending-connect/`

Dismiss the one-time `Connect {Provider}?` prompt: clears `pending_connect_provider` for this session. Added in 1.2 (#1314).

**Permission:** Requires authentication. Acts only on the caller's own session.

**Request body:** none.

**Response** `204 No Content` — no body. Re-fetch the profile with [`GET /api/v1/auth/me/`](#get-apiv1authme) or `GET /api/v1/auth/user/`, or set both `pending_connect_provider` and `pending_connect_identity` to `null`, to show the new state.

Idempotent.

### `POST /api/v1/auth/me/notices/{key}/dismiss/`

Dismiss a one-time notice (a first-meet tip, the upgrade note, a "Moved here" note or the Compact-card marks note) for your account, on every tab and device. Added in 1.3 (#3174). **Stable:** part of the `/auth/me/` contract from 1.3; the path, the `204` and the `404` will not change in 1.x, and existing `key` values are never removed or renamed (new ones may be added).

**Permission:** Requires authentication. Acts only on your own account, and any board role may call it: it is not board-scoped and changes only what you are shown.

It is refused with `403`:

- while a forced password or username change is pending, like other endpoints
- in the [hosted demo](../administration/demo-data.md#hosted-demo-instance) (`code: "demo_read_only"`), where every visitor shares one account

**Path parameter:** `key` — one of `tip_sub_columns`, `tip_tracks`, `tip_entry_requirements`, `upgrade_line`, `upgrade_line_admin`, `moved_board_actions`, `moved_view`, `tip_compact_marks`, `tip_child_cards`, `tip_dimensions`, `tip_child_cards_use`.

**Request body:** none.

**Response** `204 No Content` — no body. The key is then listed in `dismissed_notices` on [`GET /api/v1/auth/me/`](#get-apiv1authme) and `GET /api/v1/auth/user/`. Idempotent: dismissing a notice that is already dismissed also answers `204` and keeps the original dismissal time, so two tabs dismissing at once both succeed.

**Errors**

| Status | When |
|---|---|
| `401 Unauthorized` | Request is not authenticated |
| `403 Forbidden` | A forced password or username change is pending, or the instance is the hosted demo |
| `404 Not Found` | `key` is not a known notice — `{"detail": "No such notice."}`. Nothing is written. |
| `405 Method Not Allowed` | Any method other than `POST` |

### `POST /api/v1/auth/me/pending-email/resend/`

Email the confirmation link for the authenticated user's pending email change again. The address is always the pending one; the request can't choose it. Added in 1.2 (#1293).

**Permission:** Requires authentication, from an interactive session only (changed in 1.2, #1838). Same gating as `DELETE /api/v1/auth/me/pending-email/`: a token caller answers `403 Forbidden` before the pending change is looked up, so the answer is the same whether or not one is pending.

**Request body:** none (any body is ignored).

**Response** `200 OK`

```json
{ "detail": "Confirmation email sent." }
```

The link is sent through the same confirmation email as the original request and shares its rate limit: at most one email per address every 3 minutes, counting the email sent by the `PATCH` that started the change. Links already sent keep working.

| Status | Reason |
|---|---|
| `404 Not Found` | No email change is pending — `{"detail": "No email change is waiting for confirmation."}` |
| `429 Too Many Requests` | A confirmation email went to this address within the cooldown, so none was sent. |
| `401 Unauthorized` | Request is not authenticated |
| `403 Forbidden` | Authenticated with a token rather than an interactive session — `{"detail": "Changing the email address is available from an interactive session only."}` |
| `403 Forbidden` | A forced password or username change is pending |

**Yes, but:** on the `429`, the `detail` says an email was already sent; the earlier link still works.

---

## User search

Find active users by display name or username.

**Why it matters:** it powers @mention autocomplete and the member invite typeahead.

**Watch out:** limited to 30 requests per minute per user, and it never matches on email.

### `GET /api/v1/users/?search=<query>`
Search active users by display name or username. Requires authentication.

- Excludes the requesting user from results.
- Used internally for @mention autocomplete and the member invite typeahead.

> **Note:** Email is deliberately excluded from the search: filtering on it without returning it would let any authenticated caller confirm whether an email address exists on the instance. Only active users are returned, and only the fields the response returns (username and display name) are matched.

Rate-limited to 30 requests/minute per user.

**Query params**

| Param | Description |
|---|---|
| `search` | Search term — minimum 2 characters; partial match on username and display name. |

**Yes, but:**

- **`search`:**
    - Returns `[]` for shorter queries.
    - A value containing a NUL (0x00) character returns `400` with `{"detail": "search must not contain NUL (0x00) characters.", "code": "invalid_query_param"}` (*Changed in 1.3*).

**Response** `[{ "id": 5, "username": "alice", "display_name": "Alice Smith", "avatar_url": "" }, ...]`

> Results include `id`, `username`, `display_name`, and `avatar_url` only — the full user profile (including email) is not returned by this endpoint.
