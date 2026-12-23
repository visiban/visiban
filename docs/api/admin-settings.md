# Change instance settings

Change site settings and email delivery, and put the instance into maintenance mode.

**Why it matters:** each of these settings affects every user of the instance.

---

## Site settings

Read and change the instance-wide settings.

**Why it matters:** these values apply to every user, such as registration mode and whether uploads are allowed.

**Permission:** site admin only; non-admin users receive `403 Forbidden`.

### `GET /api/v1/admin/settings/`
Return the current instance-wide settings.

**Response**
```json
{
  "registration_mode": "open",
  "uploads_enabled": true,
  "maintenance_mode": false,
  "maintenance_message": "",
  "maintenance_scheduled_start_at": null,
  "maintenance_expected_end_at": null,
  "pat_max_lifetime_days": null,
  "pat_default_lifetime_days": null,
  "docs_base_url": null
}
```

| Field | Type | Description |
|---|---|---|
| `registration_mode` | `"open"` / `"invite_only"` / `"closed"` | Controls who can self-register |
| `uploads_enabled` | boolean | When `false`, attachment uploads are blocked for all users |
| `maintenance_mode` | boolean | When `true`, non-admin write requests are rejected with `503`. |
| `maintenance_message` | string | Plain-text notice shown while maintenance mode is active. |
| `maintenance_scheduled_start_at` | string\|null | *(1.3+)* ISO 8601 time at which maintenance begins by itself. |
| `maintenance_expected_end_at` | string\|null | *(1.3+)* ISO 8601 estimate of when the window is over, shown to people. |
| `pat_max_lifetime_days` | integer\|null | *(1.3+)* Maximum lifetime of a new personal access token, in days (1-365). |
| `pat_default_lifetime_days` | integer\|null | *(1.3+)* Expiry the token form pre-fills, in days from today (1-365). |
| `docs_base_url` | string\|null | *(1.3+)* Base address the in-app help links open, at most 500 characters. |

**Yes, but:**

- **`maintenance_mode`:**
    - Defaults to `false`. Since 1.3 it is also `true` while a scheduled window is active. Added in 1.2.
    - Setting it to `false` cancels a scheduled window, active or future.
- **`maintenance_message`:** max 1000 characters. Blank means "use the built-in default". Added in 1.2.
- **`maintenance_scheduled_start_at`:**
    - A new value must be in the future and within 366 days. A value without an offset is read as UTC.
    - `null` (the default) means no window; sending `null` also clears `maintenance_expected_end_at`. See [Scheduled window](#scheduled-window).
- **`maintenance_expected_end_at`:** it never turns maintenance off. Needs a start and must be after it.
- **`pat_max_lifetime_days`:**
    - When set, [token creation](auth-tokens.md#post-apiv1authtokens) requires an `expires_at` on or before the UTC date this many days from now.
    - `null` (the default) means no site maximum. Existing tokens are not affected.
- **`pat_default_lifetime_days`:** must not be greater than `pat_max_lifetime_days` when both are set. `null` (the default) pre-fills nothing. The API does not apply it to a create that omits `expires_at`.
- **`docs_base_url`:**
    - Must be `http://` or `https://` with a host, and must not contain a user name or password, a query (`?`) or a fragment (`#`); anything else returns `400` keyed by the field.
    - `null` (the default) means unset: the web app then uses its build-time `VITE_DOCS_BASE_URL`, else `docs.visiban.com`.
    - Published to anonymous callers on [`GET /api/v1/auth/site-config/`](auth-registration.md#site-configuration).

### `PATCH /api/v1/admin/settings/`
Update site settings. All fields are optional.

**Request**
```json
{ "registration_mode": "invite_only", "uploads_enabled": false }
```

Changes take effect within approximately 60 seconds (server-side cache TTL) — no restart required.

A `PATCH` that sends `null` for `pat_max_lifetime_days`, `pat_default_lifetime_days` or `docs_base_url` clears it
(for `docs_base_url`, a blank string also clears it to `null`); leaving the key out keeps the stored value. The default-not-above-maximum rule is checked against the state the
`PATCH` would produce, so lowering the maximum below the stored default returns `400` with
`{"pat_default_lifetime_days": ["The default expiry (60 days) cannot be longer than the maximum lifetime (30 days)."]}`.
Out-of-range values (below 1, above 365) return `400` keyed by the field.

Every change to `registration_mode`, `uploads_enabled`, `maintenance_mode`,
`maintenance_message`, `maintenance_scheduled_start_at`, `maintenance_expected_end_at`, `pat_max_lifetime_days`, `pat_default_lifetime_days` and `docs_base_url` is recorded in the [action log](admin-action-log.md#action-log). Submitting a field with
the value it already holds is not a change and records nothing.

---

## Email settings

> **Added in 1.2**

Read and change the outbound SMTP configuration stored in the database.

**Watch out:** any site admin can read, but changing the settings is superuser-only.

DB-backed outbound SMTP configuration. See
[Email](../administration/email.md) for the operator
guide.

### `GET /api/v1/admin/email-settings/`

```json
{
  "config_source": "env",
  "host": "",
  "port": 587,
  "username": "",
  "use_tls": true,
  "use_ssl": false,
  "from_email": "",
  "timeout": 10,
  "password_set": false,
  "password_decryptable": true,
  "effective_source": "env",
  "effective_host": "smtp.example.org",
  "effective_port": 587,
  "effective_from_email": "noreply@example.org",
  "effective_use_tls": true
}
```

| Field | Type | Notes |
|---|---|---|
| `config_source` | string | `env` or `database`. Selects which source configures outbound mail. Settings are **never** merged across the two. |
| `host`, `port`, `username`, `use_tls`, `use_ssl`, `from_email`, `timeout` | — | The stored configuration. Used only when `config_source` is `database`. |
| `password_set` | boolean | Whether a password is stored. The password itself is **never** returned. |
| `password_decryptable` | boolean | `false` means the instance encryption key changed (typically a `DJANGO_SECRET_KEY` rotation) and the stored password is unrecoverable. It must be re-entered before mail can be sent. |
| `effective_*` | — | What is actually in effect right now, after resolving `config_source` and any explicit `EMAIL_BACKEND`. Read-only. |
| `effective_source` | string | `env`, `database`, or `env_backend_override` — the last meaning the operator pinned `EMAIL_BACKEND`, so both the stored configuration and the `EMAIL_*` variables are bypassed. |

### `PATCH /api/v1/admin/email-settings/`

*(1.3+)* **Permission:** superuser only. A site admin who is not a superuser (including one with all-content access) receives `403 Forbidden`; `GET` stays open to every site admin.

Accepts any subset of `config_source`, `host`, `port`, `username`, `password`, `use_tls`,
`use_ssl`, `from_email`, `timeout`.

`password` is write-only. **Omitting it leaves the stored password unchanged; sending an
empty string clears it.** The two are deliberately distinct, so the host can be edited
without re-typing or silently discarding the password.

| Status | Body | Cause |
|---|---|---|
| `400` | `{"use_ssl": ["STARTTLS and implicit SSL cannot both be enabled…"]}` | `use_tls` and `use_ssl` would both be true *after* applying the patch |
| `400` | `{"host": ["This mail host is not allowed…"]}` | The submitted host is, or resolves to, a loopback, link-local or metadata address. The same check runs when mail is sent from the stored configuration, where it reports `config_unusable`. See `SMTP_ALLOW_PRIVATE_HOSTS` |
| `400` | `{"from_email": ["Enter your real sending address…"]}` | Sender is still an `example.com` placeholder |
| `400` | `{"config_source": ["Cannot switch to the stored configuration until it is complete. Missing: …"]}` | Switching to `database` without a host, sender, or (when a username is set) a password |
| `400` | `{"config_source": ["The stored SMTP password could not be decrypted…"]}` | Switching to `database` after the encryption key changed |

Because switching to `database` requires a complete configuration, a partly-filled row is
never authoritative — an interrupted edit leaves the previous configuration working.

Every change is recorded in the [action log](admin-action-log.md#action-log). Submitting a field with its
existing value writes no row.

### `POST /api/v1/admin/email-settings/test/`

Sends a test email using the configuration currently in effect and reports the result.

Available to any site admin. It changes no settings and accepts no server overrides.

**Watch out:** **The recipient is always the requesting admin's own email address.** It cannot be
supplied in the request body — an admin-gated endpoint that delivered to an arbitrary
address would be usable as an open relay and as a network probe.

**By the numbers:** Throttled to **5 requests per hour** per user (raised to 9999/hour in `DEBUG`, a finite budget; `VISIBAN_DISABLE_THROTTLING` is the CI-only full bypass).

```json
{ "success": true, "code": null, "sent_to": "admin@example.org" }
```

The success response carries no `detail` key.

On failure the endpoint returns `400` with the standard `{"code": str, "detail": str}`
machine-error shape, plus `"success": false`:

```json
{
  "success": false,
  "code": "auth_failed",
  "detail": "The mail server rejected the username or password."
}
```

`code` comes from a fixed taxonomy and is what clients should switch on. `detail` is always
present and always a non-empty string: a fixed, neutral message for that code.

| `code` | Meaning | `detail` |
|---|---|---|
| `dns_failure` | The hostname could not be resolved | The mail server's hostname could not be resolved. Check the host name. |
| `connection_refused` | Nothing accepted a connection on that host and port | Nothing accepted a connection on the configured host and port. Check the host, the port, and any firewall in between. |
| `tls_failure` | TLS negotiation failed — often STARTTLS vs implicit SSL, or the wrong port | The secure connection to the mail server could not be established. Check that STARTTLS or SSL matches the port. |
| `auth_failed` | The server rejected the username or password | The mail server rejected the username or password. |
| `timeout` | The server did not respond within the configured timeout | The mail server did not respond within the configured timeout. |
| `config_unusable` | The stored configuration is incomplete, or its password cannot be decrypted | One of a few fixed messages saying which — for example "Email is set to use the configuration stored in the admin UI, but it is incomplete. Set a host and a sender address in Site admin → Email." |
| `no_recipient` | The requesting admin's account has no email address | Your account has no email address, so there is nowhere to send the test. Add one in your profile first. |
| `backend_pinned` | `EMAIL_BACKEND` is set explicitly on the server, so neither configuration source is what sends mail and there is nothing here to test | EMAIL_BACKEND is set on the server, so Visiban cannot test the configuration below — it is not what sends mail. |
| `unknown` | Anything else | The test email could not be sent. The error type is recorded in the server log. |

The `detail` wording may be refined in any release; do not match on it.

!!! note "The underlying SMTP error is never returned"
    Neither `detail` nor any other key ever contains the mail server's error text. Some
    mail servers echo the offending protocol line back in their error text, which on an
    authentication failure can contain the submitted credentials. Only the code and the
    exception type are logged server-side — the error text is not logged either.

**Yes, but:** new codes may be added in any minor release; treat an unrecognized `code` as `unknown`.

---

## Maintenance mode

> **Added in 1.2**

Switch the whole instance to read-only for an upgrade or migration.

**Why it matters:** most writes stop while it is on, so turn it off again when the work is done.

Turning `maintenance_mode` on puts the whole instance into read-only mode, for the duration
of an upgrade or a migration.

```bash
curl -X PATCH https://visiban.example.com/api/v1/admin/settings/ \
  -H "Authorization: Token vbn_…" \
  -H "Content-Type: application/json" \
  -d '{"maintenance_mode": true, "maintenance_message": "Upgrading to 1.2 — back by 14:00 UTC."}'
```

While it is active:

- **Reads keep working.** `GET`, `HEAD`, `OPTIONS` and `TRACE` are never blocked — maintenance
  mode is read-only mode, not an outage.
- **Writes from non-admins are rejected** with `503 Service Unavailable`:

  ```json
  { "code": "maintenance_mode", "detail": "Upgrading to 1.2 — back by 14:00 UTC." }
  ```

  The response carries `Retry-After: 120` so clients back off rather than retry immediately.
  `detail` is the operator's message, or the built-in default when that message is blank.
- **Site admins are exempt** and keep full read/write access, whether they authenticate with a
  session cookie or a personal access token.
- **[`GET /api/v1/auth/site-config/`](auth-registration.md#get-apiv1authsite-config)** reports
  `maintenance_mode` and `maintenance_message` so a client can show the notice, signed in or
  not. When `maintenance_mode` is `true`, `maintenance_message` is always non-empty.
  `GET /api/v1/auth/user/` and `/auth/me/` still report both, with the same values, but those
  copies are deprecated (#1872).
- **The notice is public.** `site-config` needs no authentication, and an anonymous write gets
  the notice in its `503` body, so anyone who can reach the instance can read it. Keep internal
  detail out of `maintenance_message`.

!!! warning "Endpoints that stay writable"
    These paths continue to accept writes:

    - `/api/v1/admin/`, `/api/v1/auth/login/`, `/api/v1/auth/logout/`
    - the password reset and forced-change endpoints, and `/api/v1/auth/ws-ticket/`
    - `/admin/` and `/api/health/`

    The **only** exempt paths under `/accounts/` are the SSO login round trip — `/accounts/<provider>/login/` and `/accounts/<provider>/login/callback/` — so a signed-out SSO-only admin can still sign back in. Every other `/accounts/` write (signup, email management, password change, 3rd-party connect/disconnect) is **not** exempt.

    These are the recovery path: a maintenance mode you cannot switch off is an outage. Self-registration, profile updates and token creation are likewise **not** exempt and are blocked like any other write.
    profile updates and token creation are likewise **not** exempt and are blocked like any other
    write.

### Scheduled window

> **Added in 1.3** (#1128)

`PATCH /api/v1/admin/settings/` with a future start makes maintenance begin by itself:

```json
{
  "maintenance_scheduled_start_at": "2027-11-03T14:00:00Z",
  "maintenance_expected_end_at": "2027-11-03T16:00:00Z"
}
```

- From the start time on, everything above applies, and `maintenance_mode` reads `true` on every
  endpoint that reports it. Nothing has to run at that time.
- The expected end is an estimate. Maintenance stays on until `{"maintenance_mode": false}`,
  which also clears both dates.
- An upcoming or active window is public as `maintenance_window` on
  [`site-config`](auth-registration.md#get-apiv1authsite-config). `maintenance_message` stays `""`
  there until the window starts.
- No `maintenance_mode.enabled` entry is logged when a window starts, since nobody acted. The
  later `maintenance_mode.disabled` entry carries `scheduled_start_at`.

These requests return `400`, keyed by the field:

| Request | Field |
|---|---|
| A new start that is not in the future, or more than 366 days out | `maintenance_scheduled_start_at` |
| An expected end with no start, not after the start, or more than 366 days out | `maintenance_expected_end_at` |
| `maintenance_mode: false` together with a date | `maintenance_mode` |

The state is stored on the `SiteSetting` singleton, so it survives a restart, and the cache is
invalidated on save, so a change reaches every worker immediately rather than after the 60s TTL.

MCP write tools (`create_card`, `move_card`, `update_card`, `archive_card`, `block_card`, `unblock_card`, `set_dimension_plan`) are blocked too, and
return `{"error": {"code": "maintenance_mode", "detail": "…"}}`. MCP read tools keep working.
