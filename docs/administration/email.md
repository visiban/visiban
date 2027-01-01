# Send email from your instance

Configure SMTP with environment variables or in **Site admin → Email**; exactly one of the two is in effect at a time.

Without working email there are no password resets, email verification or [notification email](../features/notifications.md#email-notifications) (since 1.2).

Visiban uses Django's email backend. Settings are never merged across the two sources:

1. **Environment variables** ([below](#environment-variables)): the default.
2. **The admin UI:** **Site admin → Email** stores the same settings in the database, so you can configure and test SMTP without shell access or a restart. See [Configuring SMTP from the admin UI](#configuring-smtp-from-the-admin-ui).

**Yes, but:** an instance uses environment variables until an admin explicitly switches the source to the stored configuration, so **upgrading changes nothing** about how your instance sends mail.

## Environment variables

Configure these in `.env` (Docker Compose) or as environment variables in your Helm values.

| Variable | Description | Default |
|---|---|---|
| `EMAIL_BACKEND` | Django email backend class | *unset* |
| `EMAIL_HOST` | SMTP server hostname | `localhost` |
| `EMAIL_PORT` | SMTP server port | `587` |
| **`SMTP_ALLOW_PRIVATE_HOSTS` <span class="vb-version" title="Added in 1.3">1.3+</span>** | Allows a loopback or link-local mail host entered in the admin UI | `false` |
| `EMAIL_HOST_USER` | SMTP authentication username | *(empty: no auth)* |
| `EMAIL_HOST_PASSWORD` | SMTP authentication password | *(empty)* |
| `EMAIL_USE_TLS` | Use STARTTLS | `true` |
| **`EMAIL_USE_SSL` <span class="vb-version" title="Added in 1.2">1.2+</span>** | Use implicit TLS/SSL | `false` |
| **`EMAIL_TIMEOUT` <span class="vb-version" title="Added in 1.2">1.2+</span>** | SMTP socket timeout, in seconds | *(unset: no timeout; the admin UI's default is 10)* |
| **`NOTIFICATION_EMAIL_ENABLED` <span class="vb-version" title="Added in 1.2">1.2+</span>** | Master switch for outbound **notification** email | `true` |
| **`NOTIFICATION_EMAIL_TIMEOUT` <span class="vb-version" title="Added in 1.2">1.2+</span>** | Socket timeout floor, in seconds, for notification email only | `10` |
| **`NOTIFICATION_EMAIL_ASYNC` <span class="vb-version" title="Added in 1.2">1.2+</span>** | Send notification mail from a background thread | `true` |
| `INVITE_EMAIL_ENABLED` | Lets group and site admins email invite links | `true` |
| `DEFAULT_FROM_EMAIL` | Sender address for outgoing emails | `noreply@example.com` |
| **`VISIBAN_SECRET_ENCRYPTION_KEY` <span class="vb-version" title="Added in 1.2">1.2+</span>** | Optional dedicated key for secrets stored at rest | *(empty: derived from `DJANGO_SECRET_KEY`)* |

**Yes, but:**

- **`EMAIL_BACKEND`:** setting it explicitly pins the backend and **disables** the admin-UI configuration entirely. Unset, Visiban uses the source selected in the admin UI, falling back to these variables.
- **`SMTP_ALLOW_PRIVATE_HOSTS`:** by default a host that is, or resolves to, a loopback (`127.0.0.0/8`, `::1`), link-local (`169.254.0.0/16`, `fe80::/10`) or cloud-metadata address is refused when the setting is saved and again when mail is sent.
    - Private LAN ranges (RFC 1918 and similar) stay allowed, because a LAN relay is a common setup.
    - Set it to `true` if your relay runs on this host.
    - `EMAIL_HOST` and the other variables above are your own configuration and are never checked.
- **`EMAIL_USE_SSL`:** mutually exclusive with `EMAIL_USE_TLS`.
- **Behind a TLS-inspecting proxy:** set `OUTBOUND_TLS_EXTRA_CA_FILE` to add the proxy's root CA to the roots the SMTP connection trusts. It applies to the default backend only, not to an explicit `EMAIL_BACKEND` (tracked in [#3003](https://gitlab.com/visiban/visiban/-/issues/3003)). See [Running behind a TLS-inspecting proxy](tls-inspecting-proxy.md).
- **`NOTIFICATION_EMAIL_ENABLED`:** set it to `false` to stop notification mail instance-wide without touching per-user preferences. Password resets and email verification are unaffected, because silencing notifications must not lock anyone out of account recovery.
- **`NOTIFICATION_EMAIL_TIMEOUT`:** notification mail is sent from the card-mutation path, so an unreachable SMTP host would otherwise hang a worker. It applies only when neither `EMAIL_TIMEOUT` nor the admin-UI timeout is set, so a timeout you configured is never overridden.
- **`NOTIFICATION_EMAIL_ASYNC`:** the background thread keeps a slow or unreachable SMTP host from making card actions appear to hang, but delivery is best-effort: recycling a worker mid-send drops that batch. Set it to `false` to send inline.
- **`INVITE_EMAIL_ENABLED`:** see [Email invites](#email-invites).
- **`VISIBAN_SECRET_ENCRYPTION_KEY`:** see [Secret rotation](secret-rotation.md#visiban_secret_encryption_key).

## Email invites

<span class="vb-version" title="Added in 1.2">1.2+</span>

With `INVITE_EMAIL_ENABLED` on, group admins and site admins can send an invite link straight to an email address instead of copying it.

- **Turn it off:** set `INVITE_EMAIL_ENABLED=false` to remove the option instance-wide. The send endpoints then return `403` with `code: "invite_email_disabled"`. It is always off when `DEMO_MODE` is on.
- **Mail settings:** it uses the same mail configuration as everything else, with `NOTIFICATION_EMAIL_TIMEOUT` as its socket timeout floor.

The rate limits are fixed, not configurable. Refused or failed sends don't count.

| Limit | Applies to |
|---|---|
| 10 sends/hour | Each admin |
| 30/day | Each group |
| 200/day | Group invites, instance-wide |
| 200/day | Site-admin invites, instance-wide (throttle scope `invite_email_global_site`) |

**Yes, but:**

- The site-admin budget is separate, so group admins cannot use up the site admins' allowance.
- The counters live in the Django cache. On a multi-worker or multi-replica deployment the limits hold only when every worker uses the shared Valkey/Redis cache (`REDIS_CACHE_URL`); with a per-process cache each worker counts separately.

## Example: Gmail / Google Workspace

```bash
EMAIL_HOST=smtp.gmail.com
EMAIL_PORT=587
EMAIL_HOST_USER=noreply@yourdomain.com
EMAIL_HOST_PASSWORD=your-app-password
EMAIL_USE_TLS=true
DEFAULT_FROM_EMAIL=noreply@yourdomain.com
```

## Example: Amazon SES

```bash
EMAIL_HOST=email-smtp.us-east-1.amazonaws.com
EMAIL_PORT=587
EMAIL_HOST_USER=AKIAIOSFODNN7EXAMPLE
EMAIL_HOST_PASSWORD=your-ses-smtp-password
EMAIL_USE_TLS=true
DEFAULT_FROM_EMAIL=noreply@yourdomain.com
```

## Console backend (development)

To print emails to stdout instead of sending them (useful for development):

```bash
EMAIL_BACKEND=django.core.mail.backends.console.EmailBackend
```

## Email verification

!!! note
    By default Visiban sends a verification email on signup but allows login without verifying. *(1.3+)* A site admin can [require email confirmation](authentication.md#require-email-confirmation) without a restart, unless `EMAIL_VERIFICATION` is set on the server. SMTP should be configured so that verification emails are delivered.

    Set `EMAIL_VERIFICATION=none` to disable verification emails entirely (no SMTP needed). The old alias `ACCOUNT_EMAIL_VERIFICATION` was removed in 1.1: only `EMAIL_VERIFICATION` is read.

    *(Changed in 1.2)* With confirmation required, a registration for an address that is already in use gets the same response as any other registration, and the address is emailed a notice instead of a confirmation link. Otherwise it is refused with an error, because a new registration is then signed in straight away. See [Registration](../api/auth-registration.md#an-address-that-is-already-in-use).

    *(Changed in 1.3)* With confirmation required, every sign-in route asks for the account's own email address to be confirmed, and a refused sign-in emails the link. See [which address must be confirmed](authentication.md#which-address-must-be-confirmed).

## Configuring SMTP from the admin UI

<span class="vb-version" title="Added in 1.2">1.2+</span>

A superuser can configure outbound email from **Site admin → Email** without shell access or a container restart, which suits managed and cloud deployments.

*(Changed in 1.3)* Changing the settings needs a superuser. Other site admins can view them and send a test email.

1. Fill in the server, port, sender address, and credentials.
2. Switch **Configuration source** to **Stored in this admin UI**.
3. Click **Send test email**. The test is delivered to your own account's email address.

Changes take effect on the next email sent: there is no restart and no cache to wait for.

**How the two sources interact:**

- **All-or-nothing.** With *stored configuration*, every value comes from the database; with *environment variables*, every value comes from the environment. A single setting is never taken from the other source.
- **Incomplete forms are harmless.** You cannot switch to the stored configuration until it has at minimum a host and a sender address (plus a password if you set a username). A partly-filled form stays a draft and your existing configuration keeps working.
- **Setting `EMAIL_BACKEND` explicitly overrides both.** If you pin it (to a third-party relay, or the console backend in development), Visiban honors it and ignores the stored configuration entirely. The admin page says so.

**Password storage.** The SMTP password is encrypted at rest and never returned by the API. By default the key is derived from `DJANGO_SECRET_KEY`, so **rotating that key makes a stored password unrecoverable** and you must re-enter it. To decouple the two, set `VISIBAN_SECRET_ENCRYPTION_KEY` before storing a password; see [Secret rotation](secret-rotation.md#visiban_secret_encryption_key).

!!! warning "The test button connects to whatever host you enter"
    **Send test email** opens an outbound SMTP connection from the Visiban backend to
    the host and port in the form, including private network addresses the backend can
    reach but you cannot.

    Loopback, link-local and cloud-metadata addresses are refused
    unless `SMTP_ALLOW_PRIVATE_HOSTS` is set (see [Environment variables](#environment-variables)).
    It is a site-admin-only capability with real network reach, so grant
    `is_site_admin` accordingly. The action is limited to 5 attempts per hour per admin,
    always delivers to the requesting admin's own address, and every server change is
    recorded in the [admin action log](../api/admin-action-log.md#action-log).

!!! note "Notification email is off per user, not per instance"
    Configuring SMTP does not start notification email. Every per-user email preference
    defaults to **off**, so an instance with working SMTP mails nobody until a user opts in
    under **Settings → Notifications**.

    Set `NOTIFICATION_EMAIL_ENABLED=false` to guarantee
    no notification mail leaves the instance whatever users have chosen. See
    [Email notifications](../features/notifications.md#email-notifications).
!!! note "Sender address placeholder"
    Visiban refuses to send mail from the shipped `noreply@example.com` placeholder. The
    check happens when mail is sent (and on save in the admin UI), so an instance can boot
    and be configured entirely through the UI.

    Startup logs a warning, and outbound mail is
    refused with a clear error until a real sender address is set, by either method.
    *(Changed in 1.2)* A missing `DEFAULT_FROM_EMAIL` no longer stops a production instance from booting.