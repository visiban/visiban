# Manage sign-in and passwords

List the sign-in providers, reset or change a password, and choose a new username.

**Why it matters:** a client needs these to show the right sign-in buttons, recover an account and clear a forced password or username change. To log in with a password, see [Obtain a token](authentication.md#1-obtain-a-token).

See [send the token](authentication.md#2-make-authenticated-requests), [trailing slashes](authentication.md), [Common errors](authentication.md#common-errors).

---

## OAuth providers

List the configured social login providers.

**Why it matters:** a client can show only the sign-in buttons the instance supports, without authenticating first.

### `GET /api/v1/auth/providers/`
Returns the configured OAuth providers. No authentication required. The login page uses it to choose which social login buttons to show.

**Response**
```json
{
  "google": true,
  "github": false,
  "gitlab": true,
  "oidc": true,
  "oidc_name": "Okta"
}
```

- `google`, `github`, `gitlab` — `true` if the respective OAuth provider is configured on this instance, `false` otherwise.
- `oidc` — `true` if a generic OIDC provider is configured.
- `oidc_name` — display name for the SSO button (e.g. `"Okta"`), or `null` when `oidc` is `false`.

*(1.3+)* The response also sets the CSRF cookie that starting a sign-in needs, and is never cached.

### `POST /api/v1/auth/providers/{provider}/login/`

> **Added in 1.3**

Starts a sign-in with a provider and returns the provider's URL. Navigate the browser there; the provider sends it back to the backend's callback, which signs the person in. No authentication required.

**Why it matters:** the browser goes straight to the provider, without the **Continue** page at `/accounts/<provider>/login/`.

**CSRF:** the `X-CSRFToken` header is required, although the caller is signed out. `GET /api/v1/auth/providers/` sets the `csrftoken` cookie (`csrftoken_shared` when [`CSRF_COOKIE_DOMAIN`](../administration/configuration-env-vars.md#split-origin-hostnames) is set). An API token doesn't replace it.

`{provider}` is `google`, `github`, `gitlab` or `oidc`.

**Request body** (optional)

| Field | Type | Required | Description |
|---|---|---|---|
| `invite_token` | string | No | The raw token from an invite link (up to 255 characters), used if this sign-in creates an account. |

```json
{ "invite_token": "vbnl_kT2vNa8f3b1c9e2d7f4a0b5c6d8e1f2a" }
```

**Response** `200 OK`
```json
{ "authorization_url": "https://github.com/login/oauth/authorize?client_id=...&state=..." }
```

| Status | Meaning |
|---|---|
| `400 Bad Request` | `invite_token` is not a string or is too long (the error is keyed `invite_token`), or the body is not a JSON object (`detail`) |
| `403 Forbidden` | The CSRF token is missing or wrong, the origin isn't trusted, or the site is a read-only demo (`code: "demo_read_only"`) |
| `404 Not Found` | The provider is unknown, or isn't configured on this instance: `{"detail": "That sign-in provider isn't available."}` |
| `429 Too Many Requests` | More than 20 starts in a minute from this address (`provider_sign_in` scope). Starts at `/accounts/<provider>/login/`, Google token sign-ins at `/accounts/google/login/token/` and sign-outs at `/accounts/oidc/<provider_id>/logout/` count too |
| `502 Bad Gateway` | The sign-in couldn't be started, for example because the OIDC discovery document couldn't be fetched or is missing an endpoint: `{"detail": "Couldn't start signing in with that provider. Please try again."}` |

**Yes, but:**

- **The invite isn't checked here.** An unknown, used or expired token still answers `200`. The callback decides, and redirects with an [`auth_error`](#auth-error-redirects).
- **The pending invite follows the sign-in that is starting.** A start without `invite_token` leaves no invite pending. A start that is refused or fails leaves the pending invite as it was.
- **Only the same browser can finish.** The sign-in state is kept in its session, so send the request with credentials (cookies).
- **During maintenance mode** this endpoint keeps working, so an admin who only signs in with a provider can get back in.
- `/accounts/<provider>/login/` stays available, and the callback URLs registered with your providers don't change.

### Auth error redirects

A failed OAuth (or invite-gated registration) flow redirects the browser to the frontend with an `?auth_error=<code>` query parameter instead of rendering anything server-side. The SPA's login page shows a message, then strips the parameter from the URL.

*Changed in 1.3:* a provider round trip (sign-in, connect or re-authentication) has to be finished within 10 minutes of starting it. A later return gets the backend's own error page, not an `auth_error` redirect; start again.

| Code | Meaning |
|---|---|
| `invite_required` | Invite-only mode is enabled and no invite token was present. |
| `invite_invalid` | The invite token is malformed or unknown, or (1.2+) can no longer be used. |
| `invite_expired` | The invite token has expired. |
| `invite_not_for_registration` | **Added in 1.2** — in invite-only mode, the invite token is a group or board invite that cannot create accounts. |
| `signup_closed` | Registration is closed for this instance. |
| `oauth_failed` | **Added in 1.2** — generic fallback for an OAuth signup that could not complete automatically. |
| `account_exists` | **Added in 1.2** — the provider's email already belongs to an active account. *(1.3+)* An address that only waits for confirmation on another account doesn't count. On a first sign-in with a verified address, also sent, without `provider`, when the address is another account's username or is otherwise [in use](auth-registration.md#an-address-that-is-already-in-use). |
| `account_exists_provider` | **Added in 1.2** — as `account_exists`, but the account has no password and signs in with another provider, named by `via=<id>`. |
| `email_unverified` | **Added in 1.3** — the account must confirm its email address before it can sign in. |

**Yes, but:**

- **`invite_required`:** also sent for any visit or form submission at `/accounts/signup/` in invite-only mode, since an invite link is the only way to register.
- **`invite_invalid`:** *(1.2+)* "can no longer be used" means a group or board invite that is used, revoked, or whose sender can no longer admit new accounts, or a site invite whose creator is no longer an active site admin.
- **`invite_not_for_registration`:** that means a shareable group or board link, or an emailed group or board invite whose sender is not a site admin. Only site invites and emailed single-use group or board invites sent by a site admin can create an account.
- **`signup_closed`:** emitted when an OAuth signup attempt, or a visit or form submission at `/accounts/signup/`, is made while registration mode is `CLOSED`. It redirects to the frontend instead of rendering allauth's stock `signup_closed.html` template.
- **`oauth_failed`:**
    - One cause is that the provider's email collided with an account that can't be used.
    - *(1.3+)* It is also sent when another sign-up finished at the same moment with the same provider account or the same generated username. Signing in again works.
    - It is also sent when a connect or re-authentication returns and the session is no longer signed in.
    - allauth's own HTML signup form at `accounts/3rdparty/signup/` is overridden to redirect here, so a second account can't be created under an edited email.
    - Since 1.2, an email collision with an *active* account gets `account_exists` / `account_exists_provider` instead. `oauth_failed` remains for a collision with a deactivated account's email (never revealed as such).
    - *(Changed in 1.3)* a provider that returned no email no longer ends here. The browser goes to the [Welcome step](auth-registration.md#finish-a-provider-sign-up), where the person enters an address.
- **`account_exists`:**
    - Emails are compared ignoring case only. The redirect also carries `provider=<id>`, the provider that was tried.
    - The user signs in normally, then is offered to connect `provider` (see [`pending_connect_provider`](auth-profile.md#get-apiv1authme)).
    - *(1.3+)* When no account's email matches the provider's email, for example when the address is only another account's username, the redirect carries no `provider` and no connect is offered. This applies when the provider verified the email; otherwise the browser goes to the [Welcome step](auth-registration.md#finish-a-provider-sign-up).
    - Takes priority over the `invite_*` codes and over closed registration.
- **`account_exists_provider`:** only sent when the provider verified the email and exactly one account matches; otherwise `account_exists` is sent.
- **`email_unverified`:** only with [email confirmation required](../administration/authentication.md#require-email-confirmation), when someone signs in with a provider, or on a server-rendered `/accounts/` page, before confirming the account's own email address. Another confirmed address on the account doesn't count. Not sent when the provider itself reports the account's own address as verified: that sign-in confirms it. A new confirmation link is sent to the account's email, subject to its rate limit. `POST /api/v1/auth/login/` applies the same rule and [answers `400`](authentication.md#1-obtain-a-token).

#### A first sign-in with a provider

> **Changed in 1.3**

A first sign-in that creates an account ends in one of two places on the frontend:

| Provider verified the email | Redirect | State |
|---|---|---|
| Yes | `/?signed_up=1` | The account exists and is signed in. A `next` on the login URL is used instead. |
| No, or it sent none | `/welcome` | No account yet. See [Finish a provider sign-up](auth-registration.md#finish-a-provider-sign-up). |

A connect round trip (see [Connected accounts](auth-connected-accounts.md#connected-accounts)) reports back to the SPA's `/settings` page instead. It returns `?connected=<provider>` on success and `?connect_error=provider_already_connected&provider=<provider>` when that provider identity is already connected to a different account. It returns `?connect_error=connect_identity_mismatch&provider=<provider>` when a connect for a provider with a pending prompt comes back with a different provider account than the one that tried to sign in (nothing is connected, and the prompt is cleared).

A [provider re-authentication](auth-connected-accounts.md#connected-accounts-reauth) returns to its `return_to` path instead, with `reauth_error=identity_mismatch` when a different provider account comes back, `reauth_error=canceled` when the user cancels at the provider, or `reauth_error=failed` when the provider reports an error. If the session is no longer signed in when the provider sends the browser back, it gets `auth_error=oauth_failed`.

---

## Forgot password

Request a reset email, then confirm the reset with the emailed link's `uid` and `token`.

**Watch out:** a successful reset deletes the account's login token and all of its Personal Access Tokens.

### `POST /api/v1/auth/password/reset/`
Request a password reset email. **No authentication required.**

**Request**
```json
{ "email": "user@example.com" }
```

- The response is always `200 OK` regardless of whether the email matches a registered account — this prevents user enumeration.
- *(1.3+)* It is also `200 OK` when outbound mail isn't set up or the mail server refuses the message. The failure is logged, and no mail arrives.
- *(1.3+)* The address is matched ignoring letter case, including one stored with capitals. Mail is sent only when it is the account's own email address (confirmed or not) or another address that has been confirmed on the account, and it goes to the address as it is stored, not as typed. An address that was added to an account, or that an email change is waiting on, gets no reset mail until it is confirmed.
- If the email belongs to an account with a usable password, a reset link is emailed. The link points to the frontend route `/reset-password/{uid}/{token}`.
- If the email belongs to an **OAuth-only** account (no password set) and the address is verified on that account, the same reset link is emailed; confirming it sets the account's first password. *Changed in 1.2.*
- For an OAuth-only account, the link is valid only while **the address it was sent to** is still verified on the account. *Changed in 1.2.*
    - If that address has since been unverified or removed, `POST /api/v1/auth/password/reset/confirm/` refuses the link with `400 {"token": ["Invalid value"]}` and no password is set — even if another address on the account is verified.
    - Any change to which of the account's addresses are verified voids its outstanding links; request a new one.
    - For accounts that already have a password, a link sent to the account's own `email` is unaffected. *(Changed in 1.3)* A link sent to another confirmed address stops working if that address is no longer confirmed.
    - The server-rendered pages at `/accounts/password/reset/` and `/accounts/password/reset/key/<uid>-<token>/` redirect to the app's `/forgot-password` and `/reset-password/<uid>/<token>` pages (*1.2*); a URL-mounted allauth view applies the same rules.
- If the email belongs to an OAuth-only account whose address was never verified, an alternate email is sent directing the user back to their OAuth provider instead, and no reset token is issued.
- **Rate limited** — 5 requests per hour per IP in production (raised to 9999/hour in debug mode, a finite budget; `VISIBAN_DISABLE_THROTTLING` is the CI-only full bypass). Exceeding the limit returns `429 Too Many Requests`.
- *(1.3+)* Each recipient gets at most 5 reset mails an hour, whatever address the requests come from. Past that the response stays `200 OK` and no mail is sent; links already sent still work.

**Response** `200 OK { "detail": "Password reset e-mail has been sent." }`

---

### `POST /api/v1/auth/password/reset/confirm/`
Set a new password using the token from the reset email. **No authentication required.**

**Request**
```json
{
  "uid": "MQ",
  "token": "abc123-...",
  "new_password1": "newsecurepassword",
  "new_password2": "newsecurepassword"
}
```

| Field | Description |
|---|---|
| `uid` | Base64-encoded user PK from the reset link URL |
| `token` | One-time token from the reset link URL |
| `new_password1` | The new password (minimum 12 characters) |
| `new_password2` | Confirmation — must match `new_password1` |

**Response** `200 OK { "detail": "Password has been reset with the new password." }` on success; `400 Bad Request` on invalid/expired token or mismatched passwords; `429 Too Many Requests` when the per-IP `password_reset_confirm` throttle (10 requests/hour) is exceeded.

When the account has connected sign-in providers, they stay connected (except in the two cases below), and the account's email address and every verified address (at most ten in all) are sent a notice that names them (**added in 1.3**). When the account has more than one address a reset can be sent to, the notice also lists the others in masked form, such as `j***@e***.com`, and it is sent without any connected provider too. The response does not change.

With email confirmation required, a reset on an account that has never signed in and has no verified address disconnects its sign-in providers instead. The owner can connect a provider again after signing in.

*(Changed in 1.3)* When the link was sent to the account's own `email` and that address isn't confirmed, the reset keeps only that address: every other address on the account is removed, confirmed or not, and its sign-in providers are disconnected, whatever the email confirmation setting. An email to the account's `email` names the disconnected providers. One case sends no email: with required confirmation, an account that never signed in and has no confirmed address. The address stays unconfirmed. A link sent to another address confirmed on the account keeps the confirmed addresses and the sign-in providers.

*(1.3+)* While a password change is required (`must_change_password`), the new password must differ from the one in use. The same password answers `400` `{"new_password2": ["Choose a new password that is different from the one you use now."]}` and nothing changes: the flag, the tokens and the reset link stay as they were.

A reset link is accepted once; later use is refused as invalid (this endpoint responds `400` with the invalid-token body, allauth's HTML page shows its invalid-link page, and a submit that overlaps another is refused).

!!! note
    *Changed in 1.2.* A successful reset deletes the API token issued by `POST /api/v1/auth/login/` and all of the account's Personal Access Tokens, and clears a pending forced password change (`must_change_password`).

    - Existing sessions end because the password changed.
    - Since 1.3, a reset also withdraws a pending email change and removes never-confirmed addresses other than the account's email (see [API token on password change](#api-token-on-password-change)).
    - The old `/accounts/password/reset/key/<uid>-<token>/` URL redirects to the app's reset page, which calls this endpoint.

---

## Change password

Change the signed-in user's password.

**Watch out:** a password change also revokes the account's login token and all of its Personal Access Tokens.

### `POST /api/v1/auth/change-password/`

Change the authenticated user's password. Requires authentication.

Since 1.2, a body that is not a JSON object returns `400 Bad Request`, and a non-string password is treated as empty and rejected with the usual `400`.

**Request**
```json
{ "current_password": "current-password", "new_password": "new-password" }
```

- `current_password` is not required for social-only accounts (accounts with no usable password that are setting a password for the first time). Setting that first password is available from an interactive session only: a request authenticated with a token (a Personal Access Token or the login API token) is refused with `403 Forbidden` and nothing is changed
- **Changed in 1.2:** the session must also have signed in to the account through one of its connected sign-in providers within the last 5 minutes (allauth's `ACCOUNT_REAUTHENTICATION_TIMEOUT`, default 300 seconds).
    - Otherwise the request is refused with `403 Forbidden`, nothing is changed, and the body carries a stable `code` clients can act on: `{"detail": "To set a password, sign out, sign in again with your sign-in provider, and then set the password within a few minutes. If you can't sign in with a provider, use \"Forgot password?\" on the sign-in page instead.", "code": "recent_login_required"}`.
    - The `code` is declared on both routes' `403` in the OpenAPI schema, component `PasswordChangeForbidden`, where it is optional because other refusals send `detail` only.
    - A session with no provider sign-in on record within that window (for example one that signed in longer ago, or by another route) is refused the same way, so the user signs out and signs in again.
    - Accounts that already have a password are unaffected; they prove `current_password` instead.
- Minimum 12 characters; standard Django complexity rules apply
- If `must_change_password` was set, it is cleared on success
- *(1.3+)* While `must_change_password` is set, `new_password` must differ from the current one. The current password is checked first; the same password then answers `400` `{"detail": "Choose a new password that is different from the one you use now."}` and nothing changes (the flag and the tokens stay as they were). An ordinary change may keep the same password.
- The API token issued by `POST /api/v1/auth/login/` is revoked on success; a caller that authenticated with that token receives a replacement in the response's optional `key` field — see [API token on password change](#api-token-on-password-change) below

**Response** `200 OK { "detail": "Password changed successfully." }` on success. Errors:

- `400 Bad Request` with field errors on failure.
- `403 Forbidden` when a token credential is used to set a first password on an account with no usable password (`{"detail": "Setting a first password is available from an interactive session only."}`).
- `403 Forbidden` when the session has no recent provider sign-in to the account (`"code": "recent_login_required"`, above).
- `429 Too Many Requests` when the request limits described under [Rate limits for password change](#rate-limits-for-password-change) are exceeded.

When the request was authenticated with the login API token, the body also carries `key`, the replacement token:

```json
{ "detail": "Password changed successfully.", "key": "<new-api-token>" }
```

#### Rate limits for password change

Both password-change endpoints share one per-user DRF throttle scope, `password_change` (10 requests/hour); exceeding it returns `429 Too Many Requests`.

A wrong current password also counts against the per-account `login_failed` budget used by failed logins (5 per 5 minutes), so login, password-change and password-confirmation failures draw on one allowance. While an account is locked out, both endpoints return `429` even for a correct password until the window expires. A correct current password is not counted.

Failed password changes count toward the same per-account and per-IP failed-attempt budgets that sign-in uses, so repeated failures from one IP address can also affect sign-in from that address for a short time.

#### API token on password change

A password change here or via `POST /api/v1/auth/password/change/` below revokes the API token issued by `POST /api/v1/auth/login/` and all Personal Access Tokens; a caller authenticated with that token gets a replacement in the optional `key` field. allauth's change and set pages and the Django admin's own-password form do the same.

Every way of setting a password, including a reset link, an administrator and the `changepassword` command, also withdraws an email change that is still waiting for confirmation and removes any address other than the account's email that was never confirmed (**changed in 1.3**). Request the change again after setting the password.

- **Signed in with a session (the browser SPA):** the session stays signed in. The response has no `key` field. Log in again to get a new API token.
- **Authenticated with the login API token:** the response's optional `key` field holds a new token.
    - Use it for later requests in place of the token you sent, which is revoked.
    - A client that loses the response (for example, to a dropped connection) must log in again to get a token.
    - The response is sent with `Cache-Control: no-store`.
- **Authenticated with a Personal Access Token:** that token is revoked with the rest. The response has no `key` field.

Clients that ignore unknown response fields need no change.

---

### `POST /api/v1/auth/password/change/`

dj-rest-auth's password-change endpoint. Requires authentication (session or
token). It is a **distinct URL and request shape** from
`POST /api/v1/auth/change-password/` above — the two are not aliases and do
not accept the same body — but since 1.2 they enforce the same rules.

**Request**
```json
{
  "old_password": "current-password",
  "new_password1": "new-password",
  "new_password2": "new-password"
}
```

| Field | Required | Description |
|---|---|---|
| `old_password` | Yes (see below) | The account's current password. |
| `new_password1` | Yes | The new password — minimum 12 characters, plus the standard `AUTH_PASSWORD_VALIDATORS` checks (not too similar to the user's other profile fields, not a common password, not entirely numeric). |
| `new_password2` | Yes | Must match `new_password1`. |

!!! warning "Changed in 1.2: `old_password` is now required"
    The endpoint requires `old_password` and returns `400` if it is missing or wrong,
    exactly as `/auth/change-password/` does with `current_password`. This is a
    deliberate, security-driven exception to the rule that new request fields
    are optional: an integration that omits `old_password` must be updated to
    send it.

    Social-only accounts (no usable password yet) may still omit it to
    set their first password from a signed-in session, matching
    `/auth/change-password/`; a request authenticated with a token is refused
    with `403 Forbidden` in that case, and so is a session without a recent
    provider sign-in to the account (`"code": "recent_login_required"`, see
    `/auth/change-password/` above).

- **Minimum 12 characters** (changed in 1.2). The minimum comes from the instance-wide
  password policy, so it matches every other password-set path.

It otherwise behaves as `/auth/change-password/` does:

- The current session stays alive; the caller is not logged out.
- All of the user's [Personal Access Tokens](auth-tokens.md#personal-access-tokens) are revoked.
- The login API token is revoked, and a caller that authenticated with it receives a replacement in the optional `key` field ([API token on password change](#api-token-on-password-change)).
- `must_change_password` is cleared (changed in 1.2), so either endpoint satisfies a forced password change.
- *(1.3+)* While `must_change_password` is set, the new password must differ from the current one. `old_password` is checked first; the same password then answers `400` `{"new_password2": ["Choose a new password that is different from the one you use now."]}` and nothing changes. An ordinary change may keep the same password.

**Response** `200 OK { "detail": "New password has been saved." }` on success,
plus `key` when the request was authenticated with the login API token.

Validation errors use DRF's per-field shape, not `/auth/change-password/`'s
`{"detail": ...}` shape:
```json
{ "old_password": ["Your old password was entered incorrectly. Please enter it again."] }
```
```json
{ "new_password2": ["This password is too short. It must contain at least 12 characters."] }
```

| Status | Reason |
|---|---|
| `400 Bad Request` | `old_password` missing or incorrect; `new_password1` / `new_password2` missing, mismatched, or failing an `AUTH_PASSWORD_VALIDATORS` check; *(1.3+)* the same password while a change is required |
| `401 Unauthorized` | Request is not authenticated |
| `429 Too Many Requests` | Per-user request limit or per-account attempt limit reached — see [Rate limits for password change](#rate-limits-for-password-change) |

!!! note
    Prefer `POST /api/v1/auth/change-password/` for anything user-facing — the
    SPA uses it, and its single-sentence `{"detail": ...}` errors are simpler to
    display. This endpoint is kept for clients that discover it from the OpenAPI
    schema; since 1.2 it is equally safe to use.

---

## Choose username

Set a new username for an account flagged `must_change_username`.

**Why it matters:** it clears the flag, which otherwise blocks the account until a username is chosen.

### `POST /api/v1/auth/choose-username/`

Set a new username for the authenticated user. This endpoint is only relevant
when `must_change_username` is `true` — the user's previous username was
auto-generated by allauth and collided (case-insensitively) with another
account during the uniqueness enforcement migration.

Since 1.2, a body that is not a JSON object returns `400 Bad Request`, and a non-string `username` is treated as missing (`400`).

**Request**
```json
{ "username": "desired-username" }
```

- Username must be 1-150 characters; only letters, digits, and `@/./ +/-/_`
- Uniqueness is checked case-insensitively (`iexact`), and since 1.2 the username also can't be another active account's email address. Both failures return the same `"That username is already taken."`
- On success, `must_change_username` is cleared
- **Changed in 1.2:** changing the username is available from an interactive session only. A request authenticated with a token (a personal access token or the login API token) that sends a different username answers `403 Forbidden` and nothing is written; sending the stored username back unchanged is not a change.
- An unchanged username is not written, and the response shows the stored name.

**Response** `200 OK` with the updated user object on success; `400 Bad Request` with `detail` on failure; `403 Forbidden` with `{"detail": "Changing the username is available from an interactive session only."}` when a token credential requests a different username; `429 Too Many Requests` when the per-user `choose_username` throttle (10 requests/minute, shared with a `username` or `email` change on [`PATCH /api/v1/auth/me/`](auth-profile.md#patch-apiv1authme)) is exceeded.

!!! note
    This endpoint's response is the base user object, not the [`/auth/me/`](auth-profile.md#user-profile) one — it omits `uploads_enabled`, `git_lens_enabled`, `maintenance_mode`, and the other instance-config fields documented under [User profile](auth-profile.md#user-profile). Re-fetch `GET /api/v1/auth/me/` if you need those.

**Error body** — the `403` response when `must_change_username` blocks a
normal endpoint is `{"detail": "You must choose a new username before continuing."}`
(there is no `code` key), so API/PAT clients detect it by status and message,
or by reading `must_change_username` on `GET /api/v1/auth/me/`. Choosing the new username itself needs an interactive
session (see above), so a token client reports the condition to the account owner.
