# Register accounts and read site configuration

Create an account, confirm its email address, and read the public settings a client needs before sign-in.

**Why it matters:** what registration accepts depends on how the instance is configured.

See [send the token](authentication.md#2-make-authenticated-requests), [trailing slashes](authentication.md), [Common errors](authentication.md#common-errors).

---

## Site configuration

Read the public, instance-level settings a client needs before sign-in.

**Why it matters:** it needs no authentication, so a login page can read it.

### `GET /api/v1/auth/site-config/`
Returns site-level configuration. This endpoint is public — no authentication required.

**Response**
```json
{
  "registration_open": true,
  "registration_mode": "open",
  "demo_mode": false,
  "demo_login": null,
  "demo_reset_schedule": null,
  "demo_next_reset_at": null,
  "invite_email_available": true,
  "git_lens_enabled": false,
  "maintenance_mode": false,
  "maintenance_message": "",
  "maintenance_window": null,
  "instance_timezone": "UTC",
  "docs_base_url": null,
  "board_import_max_bytes": 26214400
}
```

| Field | Type | Values | Description |
|---|---|---|---|
| `registration_open` | boolean | `true` / `false` | Whether new user registration is currently allowed |
| `registration_mode` | string | `"open"` / `"invite_only"` / `"closed"` | The configured registration policy |
| `demo_mode` | boolean | `true` / `false` | Whether the instance runs as a public demo (`DEMO_MODE` env var; default `false`). |
| `demo_login` | object or null | `{"username", "password"}` / `null` | Demo credentials shown on the login page. |
| `demo_reset_schedule` | string or null | e.g. `"0 * * * *"` / `null` | Cron expression of the demo reset (`DEMO_RESET_SCHEDULE`). |
| `demo_next_reset_at` | string or null | ISO 8601 UTC / `null` | The next reset instant, computed server-side from the schedule so clients need no cron parser. |
| `invite_email_available` | boolean | `true` / `false` | Whether admins can email invite links. |
| `git_lens_enabled` | boolean | `true` / `false` | Whether the [Issue Board Lens](../features/issue-board-lens.md) is enabled (`GIT_LENS_ENABLED`). |
| `maintenance_mode` | boolean | `true` / `false` | Whether the instance is in read-only [maintenance mode](admin-settings.md#maintenance-mode). Added in 1.2. |
| `maintenance_message` | string | text / `""` | The maintenance notice. |
| `maintenance_window` | object or null | `{"starts_at", "expected_end_at"}` / `null` | The [scheduled maintenance window](admin-settings.md#scheduled-window), upcoming or active. |
| `instance_timezone` | string | IANA zone, e.g. `"UTC"` | The [`INSTANCE_TIMEZONE`](../administration/configuration-features.md#instance-time-zone) setting: the zone whose date decides when a card turns overdue. |
| `docs_base_url` | string or null | `http(s)` URL / `null` | Where the in-app help links point. |
| `board_import_max_bytes` | integer | bytes, e.g. `26214400` | The largest file [`POST /api/v1/boards/import/`](boards.md#post-apiv1boardsimport) accepts. |

**Yes, but:**

- **`demo_login`:** non-null only when `demo_mode` is `true` **and** `DEMO_LOGIN_PASSWORD` is set. See [Demo data](../administration/demo-data.md#hosted-demo-instance).
- **`demo_reset_schedule`:** non-null only when `demo_mode` is `true`. Added in 1.2.
- **`demo_next_reset_at`:** non-null only when `demo_mode` is `true`. Added in 1.2.
- **`invite_email_available`:**
    - `true` only when `INVITE_EMAIL_ENABLED` is on, demo mode is off, and outbound mail looks configured (`EMAIL_BACKEND` is set explicitly, or the effective sender address is not the `example.com` placeholder).
    - A UI hint, not a delivery guarantee. Added in 1.2.
- **`git_lens_enabled`:** same value as on `/auth/user/`. Added in 1.2.
- **`maintenance_message`:** always non-empty while `maintenance_mode` is `true` (a blank operator message is replaced by the built-in default), and `""` otherwise. Plain text: render it as text, never as HTML. Added in 1.2.
- **`maintenance_window`:**
    - `null` when none is set. Both values are ISO 8601 UTC.
    - `expected_end_at` is `null` when no estimate was given; it is never a promise, so keep reading `maintenance_mode` for the state. Not on `/auth/user/`. Added in 1.3.
- **`instance_timezone`:** the web app reads it so the card face applies the same overdue rule as the server. Added in 1.3. Served without authentication.
- **`docs_base_url`:**
    - It is the **Docs address** a site admin set in [Site admin → General → Help links](../administration/admin-panel.md#help-links), or `null` when unset (the web app then uses its build-time `VITE_DOCS_BASE_URL`, else `docs.visiban.com`).
    - Always `http://` or `https://`, with no user name, password, query or fragment; a client should still check the scheme before using it in a link. Added in 1.3.
- **`board_import_max_bytes`:**
    - The larger of `IMPORT_MAX_SIZE_BYTES` and `MAX_UPLOAD_SIZE_BYTES` (see [Import limits](../administration/limits-import.md#import-limits)). The import dialog checks a file against it before uploading; the endpoint enforces the same value.
    - A deployment size, not caller dependent. Added in 1.3.

Every field describes the instance, not the caller, so anonymous and signed-in requests get the same body. Read `git_lens_enabled`, `maintenance_mode`, `maintenance_message`, `demo_mode`, and `demo_next_reset_at` here rather than from `/auth/user/` (see [Frozen instance flags](auth-profile.md#frozen-instance-flags-on-authuser)).

!!! note "The maintenance notice is public"
    Anyone can read this endpoint, so `maintenance_message` is visible without signing in. An anonymous write during maintenance also gets the same notice in its `503` body.

    Do not put internal detail in the notice. The dates in `maintenance_window` are public as soon as a window is scheduled; the notice is not, until it starts.

Site admins can change the registration mode in **Site admin → General**. See [Site Admins](../administration/site-admins.md).

---

## Registration

Create an account, as allowed by the instance's `registration_mode`.

### `POST /api/v1/auth/registration/`

Register a new user account. Behavior depends on the instance's current `registration_mode` (see `GET /api/v1/auth/site-config/` above).

**Permission:** None — public endpoint. *(1.3+)* A request sent by a web page must come from an origin the instance trusts, or it answers `403` with `code: "untrusted_origin"`, as for [login](authentication.md#1-obtain-a-token).

#### Open mode

When `registration_mode` is `"open"`, no invite token is required.

**Request body**

| Field | Type | Required | Description |
|---|---|---|---|
| `email` | string | Yes | Must be unique on the instance: not another active account's email or any account's username, compared ignoring case (1.2+). |
| `password1` | string | Yes | The desired password (minimum 12 characters). |
| `password2` | string | Yes | Password confirmation — must match `password1`. |

**Yes, but:**

- **`email`:**
    - A username is auto-derived from the email address. An optional `username` field is also accepted; it can't be another active account's email.

```json
{
  "email": "newuser@example.com",
  "password1": "securepassword123",
  "password2": "securepassword123"
}
```

**Response** `201 Created`

```json
{ "key": "9944b09199c62bcf9418ad846dd0e4bbdfc6ee4b" }
```

The returned `key` is an API token that can be used immediately in the `Authorization: Token <key>` header.

With [email confirmation required](../administration/authentication.md#require-email-confirmation) the new account is not signed in, and the response is instead `201 Created` with `{"detail": "Verification e-mail sent.", "code": "email_unverified"}`; the account can log in once its address is confirmed. The `code` is *1.3+*.

The confirmation email is sent after the account is saved. If it can't be sent, the account still exists and the response is the same `201 Created`; ask for the email again with [`POST /api/v1/auth/registration/resend-email/`](#post-apiv1authregistrationresend-email).

#### An address that is already in use

> **Changed in 1.2**

What a registration for an address that another account already uses gets depends on the [email confirmation mode](../administration/authentication.md#require-email-confirmation):

- **`mandatory`** — *(Changed in 1.2)* the same response as any other registration: `201 Created` with `{"detail": "Verification e-mail sent.", "code": "email_unverified"}`, after the same form checks (password rules, matching passwords, a `403` when registration is closed).
    - No account is created and the existing account is left unchanged.
    - Instead of a confirmation link, the address receives an email saying an account already exists, with a link to reset its password. *(Changed in 1.3)* These emails and [resent confirmation links](#post-apiv1authregistrationresend-email) share one limit of 5 an hour per address.
    - The same applies in invite-only mode, where the invite stays unused, and to the server-rendered `/accounts/signup/` form.
- **`optional`** or **`none`** (the default is `optional`) — `400 Bad Request` with `{"email": ["User is already registered with this e-mail address."]}`. In these modes a new registration is signed in immediately and receives a token, which a registration that creates no account cannot match, so the existing response is kept.

"In use" means another active account's email, an address another account has verified, or another account's username, compared ignoring case. Registration is rate-limited per IP address (`register` scope, 10 requests per minute) in every mode. To make registration answer every address the same way, [require email confirmation](../administration/authentication.md#require-email-confirmation).

#### Invite-only mode

When `registration_mode` is `"invite_only"`, an additional `invite_token` field is required. Invite tokens are created by site admins via `POST /api/v1/admin/invite-links/` and distributed out-of-band, or emailed by a site admin from a group's invite panel (see below).

> **Added in 1.2**

`invite_token` may also be an **emailed group invite** (a `vbng_` token minted by `POST /api/v1/groups/{id}/invite-links/send/`, i.e. `single_use: true` and `delivery: "email"`) **sent by a site admin**.

It is accepted only while all of these hold:

- its sender is still a site admin, still active, and an admin of the group (or an ancestor)
- email invites are enabled (`INVITE_EMAIL_ENABLED`, and not a demo instance)

Refusals:

| Case | Code |
|---|---|
| The sender is active but not (or no longer) a site admin | `invite_not_for_registration` |
| The sender is deactivated or has lost group-admin rights, email invites are off, or the invite carries the `admin` role (minted before the cap) | `invite_invalid` |

On success:

- The new account is added to that group with the invite's role, and the invite is consumed, in the same transaction as the account creation.
- With email confirmation required and the invited address not yet verified, the invite is held for the account in that transaction instead. The membership is granted and the invite consumed when the address is confirmed.
- A failed registration leaves the invite unused, and two registrations racing on one invite create one account.

Any other group link (`delivery: "link"`, single-use or not), and an emailed invite from a sender who is not a site admin, is refused. In `"open"` mode the field is ignored; in `"closed"` mode no token creates an account.

An **emailed board invite** (a `vbnb_` token from `POST /api/v1/boards/{id}/invite-links/send/`) follows exactly the same rule. It is accepted only when:

- it is single-use, emailed, unused and unexpired
- email invites are enabled
- its sender is still an active site admin and still an admin of the board

What happens:

- The new account becomes a board member with the invite's role, in the same transaction. With email confirmation required and the invited address not yet verified, that happens when the address is confirmed instead.
- A board admin who is not a site admin can invite only people who already have an account (`invite_not_for_registration`).
- A **shareable board invite link** (`delivery: "link"`, from `POST /api/v1/boards/{id}/invite-links/`) never creates an account in `"invite_only"` mode, whoever created it (`invite_not_for_registration`).

**OAuth sign-up** accepts `vbnb_` the same way: `invite_token` in the body of [`POST /api/v1/auth/providers/{provider}/login/`](auth-login.md#post-apiv1authprovidersproviderlogin) (1.3+), or `?invite_token=` on the provider login URL.

- The account is created and the invite redeemed in one transaction, so when several sign-ups race on one single-use invite (site, group or board) exactly one account is created; the others are redirected with an `auth_error` such as `invite_invalid` and leave no account behind.
- A sign-up refused at invite redemption clears the pending invite from the session, so the person needs a fresh invite link to try again.

**Watch out:** An emailed site, group or board invite is bound to the address it was sent to. Registration with a different `email` is refused with `400 {"email": ["This invite was sent to a different email address. Sign up with the address the invite was sent to, or ask for a new invite."], "code": "invite_recipient_mismatch"}`.

- The invite is still valid, so this is an `email` field error, not an `invite_token` one; keep the token and retry with the invited address.
- The check runs only after the rest of the form is valid, so a form error such as mismatched passwords reads the same whatever address was typed.
- No account is created and the invite stays unused.
- Matching ignores case and surrounding spaces.
- For OAuth sign-up, the provider's address must match; otherwise the account is rolled back and the browser is redirected with `auth_error=invite_recipient_mismatch`.
    - *(1.3+)* when the provider did not verify the address, the person can correct it first (see [Finish a provider sign-up](#finish-a-provider-sign-up)).
- The new account still follows the normal email-verification setting. With email confirmation required, a group or board invite whose address is not yet verified on the new account grants its membership when that address is confirmed, not at registration; the `201` response is the usual verify-email answer.
- Shareable invite links and emailed invites sent before upgrading to 1.2 are not bound to an address.

**Request body**

| Field | Type | Required | Description |
|---|---|---|---|
| `email` | string | Yes | Must be unique on the instance. |
| `password1` | string | Yes | Minimum 12 characters. |
| `password2` | string | Yes | Must match `password1`. |
| `invite_token` | string | Yes | The raw token value from the invite link. |

```json
{
  "email": "newuser@example.com",
  "password1": "securepassword123",
  "password2": "securepassword123",
  "invite_token": "kT2vNa8f3b1c9e2d7f4a0b5c6d8e1f2a3b4c5d6e7"
}
```

**Response** `201 Created` — same shape as open mode: `{ "key": "<token>" }`, or `{"detail": "Verification e-mail sent.", "code": "email_unverified"}` with email confirmation required, including for an address that is already in use (see [above](#an-address-that-is-already-in-use)).

**Errors**

| Status | Reason |
|---|---|
| `400 Bad Request` | `invite_token` is missing when the instance is in `invite_only` mode (`code: "invite_missing"`) |
| `400 Bad Request` | `invite_token` is unknown, revoked or already used (`code: "invite_invalid"`, `"Invalid or expired invite link."`) |
| `400 Bad Request` | The invite link has expired (`code: "invite_expired"`, `"This invite link has expired."`) — the only invite-token failure with its own distinct code |
| `400 Bad Request` | `invite_token` is a group or board invite that cannot create accounts |
| `400 Bad Request` | Email already registered (only with email confirmation not required, see [above](#an-address-that-is-already-in-use)), passwords do not match, or password too short |
| `403 Forbidden` | Registration is `"closed"` — no new accounts can be created. *(1.3+)* Answered before any field is checked, so the body doesn't say whether a username or email is in use |
| `403 Forbidden` *(1.3+)* | A web page on an origin the instance does not trust sent the request (`code: "untrusted_origin"`) |
| `409 Conflict` (`invite_already_redeemed`, 1.1+) | The same email previously redeemed this multi-use invite link |
| `429 Too Many Requests` | Per-IP `register` throttle exceeded (10 requests/minute) |

Limits and exceptions:

- **`invite_invalid`:**
    - Covers a token that does not match any known site, group (`vbng_`) or board (`vbnb_`) invite, has been revoked, or has already been used (single-use links).
    - *(1.2+)* it also covers a site invite whose creator is no longer an active site admin (deactivated, deleted, or no longer a site admin).
    - All of these return the identical code and message by design, so a caller cannot use the error to distinguish a wrong token from a spent one.
- **Cannot create accounts:**
    - That means a shareable group or board link, or an emailed group or board invite whose sender is not a site admin. Only site invites and emailed single-use group or board invites sent by a site admin can create an account.
    - The body is `{"invite_token": ["This invite link can't be used to create an account on this site. Ask a site admin for an invite."]}`. The OAuth equivalent redirects with `auth_error=invite_not_for_registration`.
- **`invite_already_redeemed`:**
    - Use a different invite link or contact the link's creator.
    - The same status with `invite_invalid` is possible if a group or board invite is lost to a concurrent redemption (unreachable while the invite row lock is held); the account is rolled back either way.
- **`429`:** the throttle exists to slow invite-token guessing and mass account creation. It counts anonymous requests, successful or not; a request made while authenticated is not counted.

### Finish a provider sign-up

> **Added in 1.3**

When someone signs in with a provider for the first time and the provider did not verify their email address, or sent none, no account is created yet. The browser is sent to the web app's `/welcome` page, which uses these three calls. They act on the sign-up held in the caller's session cookie for 10 minutes.

Like every `/api/v1/` endpoint, they follow the 1.0+ compatibility rules: fields are only added, never removed or renamed.

**Permission:** None — public endpoint. Without a pending sign-up in the session, `GET` and `POST` answer `410`.

**CSRF:** `POST` and `DELETE` require the `X-CSRFToken` header. `GET` sets the `csrftoken` cookie (`csrftoken_shared` when [`CSRF_COOKIE_DOMAIN`](../administration/configuration-env-vars.md#split-origin-hostnames) is set).

No response may be cached (`Cache-Control: no-store`).

#### `GET /api/v1/auth/social-signup/`

Returns what the provider reported, to prefill the form.

**Response** `200 OK`

```json
{
  "signup_id": "Zk3v0yq1wq2m...",
  "provider": "gitlab",
  "name": "Maya Reyes",
  "username": "maya",
  "email": "maya@example.com",
  "email_verification": "optional"
}
```

| Field | Description |
|---|---|
| `signup_id` | Identifies this attempt. Send it back in the `POST`. |
| `provider` | The provider's id, as in `GET /api/v1/auth/providers/`. |
| `name` | The name the provider sent, or `""`. |
| `username` | A suggestion that is free at the time of the request. |
| `email` | The address the provider sent without verifying it, or `""`. |
| `email_verification` | The instance's setting: `none`, `optional` or `mandatory`. |

#### `POST /api/v1/auth/social-signup/`

Creates the account.

**Request body**

| Field | Type | Required | Description |
|---|---|---|---|
| `signup_id` | string | Yes | From the `GET`. |
| `name` | string | Yes | Up to 150 characters, with no control characters or line breaks. Saved as `display_name`. |
| `username` | string | Yes | Up to 150 characters: letters, numbers, and `@` `.` `+` `-` `_`. Not another account's username or an active account's email. |
| `email` | string | Yes | A valid email address, up to 254 characters. Always saved as unverified, even if unchanged. |

Other fields are ignored. The provider and its account id come from the session.

**Response** `201 Created`

| Body | Meaning |
|---|---|
| `{"status": "signed_in"}` | The account exists and this session is signed in. With `optional`, a confirmation email is sent. |
| `{"status": "verify_email"}` | Only with `mandatory`: nobody is signed in until the address is confirmed. |

**Errors**, in the order they are checked

| Status | Body | Reason |
|---|---|---|
| `429 Too Many Requests` | `{"detail": "..."}` | The `register` throttle (10 requests per minute per IP address), shared with `POST /api/v1/auth/registration/`. |
| `403 Forbidden` | `{"detail": "CSRF Failed: ..."}` | The CSRF token is missing or wrong. |
| `410 Gone` | `{"code": "signup_expired", "detail": "..."}` | No pending sign-up, or it expired, was replaced by a newer one, or was already used. Also when `signup_id` is missing or does not match. |
| `400 Bad Request` | Errors keyed by field | A field is missing or malformed. |
| `403 Forbidden` | `{"code": "signup_closed", "detail": "..."}` | Registration is closed. |
| `403 Forbidden` | `{"code": "invite_...", "detail": "..."}` | Invite-only mode, and the invite is missing or no longer valid. The codes are those of [auth error redirects](auth-login.md#auth-error-redirects). |
| `400 Bad Request` | `{"email": ["..."], "code": "invite_recipient_mismatch"}` | The invite was sent to another address. |
| `400 Bad Request` | `{"username": ["..."]}` | The username is taken. |
| `400 Bad Request` | `{"email": ["User is already registered with this e-mail address."]}` | The address is in use, with `optional` or `none`. |

**Yes, but:**

- **After a `400`:** the pending sign-up and the invite are kept, so the same `signup_id` can be sent again.
- **After a `403` with a `code`:** the pending sign-up is dropped.
- **An address in use with `mandatory`:** the answer is `201` with `verify_email`, as for a new account. No account is created, the address receives the "account already exists" email, and the invite stays unused. This matches [registration](#an-address-that-is-already-in-use).
- **An address in use with `optional` or `none`:** signing in to that account within 10 minutes offers to connect the provider (see [`pending_connect_provider`](auth-profile.md#get-apiv1authme)).
- **Two submits at once:** one creates the account and the other gets `410`.
- **Email delivery:** if the email can't be sent, the failure is logged and the answer is still `201`.

#### `DELETE /api/v1/auth/social-signup/`

Drops the pending sign-up.

**Response** `204 No Content`, whether or not one was pending.

### `POST /api/v1/auth/registration/verify-email/`

Two other routes under `/api/v1/auth/registration/` are browser redirects, not part of the API contract: `account-confirm-email/<key>/` (redirects a stale emailed link to the SPA's `/confirm-email/<key>` page) and `account-email-verification-sent/` (redirects to the app; before 1.3 it answered `500`). Don't call them from a client; use `verify-email` instead.

Confirm an email address from the key in a confirmation link. The link in the email opens the SPA's `/confirm-email/<key>` page, which calls this endpoint. Used both for signup confirmation and for confirming an [email change](auth-profile.md#patch-apiv1authme).

**Permission:** None — public endpoint, possession of the key is the credential. IP-throttled (`verify_email` scope).

**Request body:** `{ "key": "<key from the link>" }`

**Response** `200 OK` — `{ "detail": "ok" }`

**Effect on the account `email`:**

- Confirming an additional address adds it to the account and keeps the account `email`.
- An account with a blank `email` takes the first address it confirms, unless that address is in use (see `409` below).
- Confirming a pending [email change](auth-profile.md#patch-apiv1authme) switches `email` to the new address.

| Status | Reason |
|---|---|
| `400 Bad Request` | `key` is missing |
| `404 Not Found` | The key is invalid or expired, or the address it names no longer exists (for example, a withdrawn or replaced email change) |
| `409 Conflict` | `{"detail": "...", "code": "email_in_use"}` — the key is valid, but another account already uses this address. |
| `429 Too Many Requests` | Too many requests from this IP (`verify_email` throttle scope) |

**Yes, but:**

- **`409 Conflict`:**
    - The address can't be confirmed for this account, and nothing is changed.
    - When another account has verified the address, it is returned for every confirmation.
    - When the confirmation sets the account `email` (a pending email change (1.2+), or the first address of an account with a blank `email`), it is also returned when another active account holds the address unverified or uses it as its username.
    - The link keeps working until it expires, so it can be followed again once the address is free.
    - Applies to signup confirmations too (for example, two accounts that signed up with the same address before either confirmed it).

> **Changed in 1.2** — this case answers `409`. The response is only returned to someone holding a valid key, which is only ever emailed to that address, so it reveals nothing the inbox's owner can't already find out. The account that requested the change sees no difference: its `pending_email` stays set either way.

> **Changed in 1.3** — confirming the first address of an account with a blank `email` also answers `409` when another account uses the address.

### `GET /accounts/confirm-email/{key}/`

Legacy confirmation URL, kept so a stale email link or a browser pointed straight at the backend still lands somewhere useful. It is **not** under `/api/v1/` and is not part of the JSON API: it validates nothing and changes nothing. It answers `302 Found` with a `Location` of the app's `/confirm-email/<key>` page, which calls [`POST /api/v1/auth/registration/verify-email/`](#post-apiv1authregistrationverify-email).

**Permission:** None. No credential is read, so anonymous and authenticated callers are treated alike.

| Status | Reason |
|---|---|
| `302 Found` | Redirect to the app, as above |
| `429 Too Many Requests` | Per-IP `email_confirm_redirect` throttle (60 requests/hour) |

A `key` is matched against letters, digits, `_`, `-` and `:`, at most 200 characters. A `key` with any other character (for example `a.b`) answers `404 Not Found`. A `key` longer than 200 characters is not matched by this route and falls through to the server-rendered confirmation page (`200` with HTML); that is not a stable API response and clients should not rely on it.

### `POST /api/v1/auth/registration/resend-email/`

Send the confirmation email again for an address awaiting verification.

**Permission:** None — public endpoint. Throttled per IP for both authenticated and anonymous callers (`resend_email` scope, 10 requests per hour by default).

**Request body:** `{ "email": "<address>" }`. Capital letters make no difference.

**Response** `200 OK` — `{ "detail": "ok" }`. The response is the same whether or not the address belongs to an account, and whether or not an email was sent.

| Status | Reason |
|---|---|
| `400 Bad Request` | The `email` value is not a valid address |
| `429 Too Many Requests` | Too many requests from this IP (`resend_email` throttle scope). `Retry-After` gives the seconds to wait |

**Yes, but:** *(Changed in 1.3)*

- **When an email is sent:** when an active account uses the address and has not confirmed it. That includes an account an administrator created. An address that is confirmed, unknown, or on a deactivated account is sent nothing.
- **How often:** at most one email every 3 minutes and 5 an hour per address. A request above that still answers `200`, and links sent earlier keep working. A client should wait 180 seconds before offering another one.
- **Signing in has its own allowance:** the link sent after a correct password doesn't count toward this limit, or the other way round.
- **The email is sent after the response.** If it can't be sent, the reason is in the server log, not in the response.

> **Added in 1.2** — scoped rate limit for this endpoint.
