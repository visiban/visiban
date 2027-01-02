# Pick how your users sign in

Visiban signs users in with a password, Google, GitHub, GitLab, or any OIDC provider out of the box. SAML and SCIM are planned for the enterprise edition.

**Why it matters:** The sign-in method decides who can reach your instance and how they recover access. Accounts with a password share one password policy and one self-service reset flow.

Some methods are available in the OSS edition; others are planned for the enterprise edition.

| Method | OSS | Enterprise |
|---|---|---|
| Username and password | Yes | — |
| Google OAuth | Yes | — |
| GitHub OAuth | Yes | — |
| GitLab OAuth | Yes | — |
| Generic OIDC | Yes | — |
| SAML 2.0 / ADFS | — | Planned |
| SCIM directory sync | — | Planned |

## Password policy

Every password must be at least **12 characters** long and pass Django's standard checks:

- not too similar to the user's username, email, or name
- not a commonly used password
- not entirely numeric

**Where it applies:** every path that sets a password:

- registration and invite-link sign-up
- the password-reset link
- both change-password API endpoints
- admin-created accounts
- the Django admin
- the interactive `createsuperuser` / `changepassword` management commands (`createsuperuser` still offers its own "bypass validation" prompt)

Creating an account with `createsuperuser` and a password, or through the admin users API, is recorded in the [admin action log](../api/admin-action-log.md#action-log).

**Yes, but:** the policy is checked only when a password is set. Accounts created before 1.2, when some of these paths accepted 8 characters, keep working and are asked for a 12-character password the next time they change it.

**What a password change does:** changing a password, through either `POST /api/v1/auth/change-password/` or `POST /api/v1/auth/password/change/`:

- requires the current password (except for OAuth-only accounts setting their first one, which needs an interactive session: a request authenticated with a token alone is refused)
- revokes all of the user's [personal access tokens](../features/personal-access-tokens.md) and the API token issued at login (a caller that authenticated with that token receives a replacement in the response; see [API token on password change](../api/auth-login.md#api-token-on-password-change))
- clears a pending "must change password" flag set by an administrator
- leaves the browser session signed in

## Forgot password (self-service password reset)

Users with a password-based account can reset their own password from the login page, with no administrator needed.

1. The user clicks **Forgot password?** on the login page and enters their email address.
2. Visiban sends a reset link to the address, if it is the account's own email address or another confirmed address on the account. The link expires after 3 days (Django's default `PASSWORD_RESET_TIMEOUT`).
3. The user clicks the link, sets a new password (minimum 12 characters), and is redirected to the login page.

**Addresses waiting for confirmation** (*changed in 1.3*): an address a user has added, or is changing to, gets no reset mail until it is confirmed. Until then the user enters the account's current email address, which works even if it was never confirmed. Letter case doesn't matter.

**OAuth-only accounts** — if the email belongs to an account that has never set a password (signed up via Google, GitHub, GitLab, or OIDC and never used "Change password"):

- If the address is **verified** on that account, Visiban sends a normal reset link, and following it sets the account's first password. This is the recovery path for someone who can no longer sign in with the provider they signed up with.
    - The link is tied to the address it was sent to. If that address is unverified or removed before the link is used, the link is refused, even if another address on the account is still verified (*1.2*).
    - Any change to which of the account's addresses are verified voids its outstanding links, so the user requests a new one.
- If the address was never verified, Visiban sends an alternate email saying no password is set and directing the user to sign in with their provider. No reset token is issued, because mail reaching an unverified address proves nothing about who owns the account.

**Older reset links and allauth's pages** — *Changed in 1.2.* The server-rendered password-reset pages under `/accounts/password/reset/` (request, done, link, and link-done) now redirect to the app's `/forgot-password` page, so password reset has one implementation.

- A reset link already in an inbox (`/accounts/password/reset/key/<uid>-<key>/`) redirects to the app's reset page with the same uid and key and works until it expires.
- A malformed link under `/accounts/password/reset/key/` redirects to `/forgot-password`.
- The other pages under `/accounts/` stay mounted on purpose: `login/`, `login/code/confirm/`, `logout/`, `inactive/` and `reauthenticate/` (sign-in, sign-out and the inactive-account flow), `signup/`, `email/` and `confirm-email/` (project overrides or redirects to the app), and the social pages (`3rdparty/*`, its `social/*` aliases, and each configured provider's login and callback routes), which SSO needs.
- *Changed in 1.3.* Also mounted: `reauthenticate/code/` and its confirm page, `reauthenticate/code/confirm/` (both answer `403 Forbidden` to a signed-in user and redirect a signed-out visitor to `/accounts/login/`), and, when generic OIDC is configured, `oidc/<provider_id>/logout/`, `oidc/<provider_id>/logout/callback/` and `oidc/<provider_id>/logout/backchannel/`.
- *Changed in 1.3.* Provider sign-in and callback URLs, and the pages allauth's own views render under `/accounts/`, accept `GET`, `HEAD` and `POST`. Other methods get `405 Method Not Allowed` with `Allow: GET, HEAD, POST`. Pages that only redirect are unchanged. A CORS preflight is answered as before. The generic OIDC logout routes differ: `GET` on `oidc/<provider_id>/logout/` gets `405` with `Allow: POST`, `POST` on `oidc/<provider_id>/logout/callback/` gets `405` with `Allow: GET, HEAD, OPTIONS`, and `oidc/<provider_id>/logout/backchannel/` answers `400 Bad Request` to `GET`, `HEAD` and `POST`.

- *Changed in 1.3.* The login page and invite links no longer use `/accounts/<provider>/login/`: they start the sign-in through the API and go straight to the provider. A link to that address still works and shows a **Continue** page first. Pressing **Continue** counts toward the same limit as the app's provider buttons: 20 starts a minute for each client address. Above it the page says "Too many attempts" (`429`, with `Retry-After`).

Nothing changes for SSO sign-in or the reset email sent from the app.

### Pages the server renders under /accounts/

*Changed in 1.3.* The pages under `/accounts/` that are not redirected to the app now look like its sign-in screen: one centered card with no menu and a link back to the app (built from `FRONTEND_URL`). They follow the device's light or dark setting, not the theme chosen inside Visiban, use no JavaScript and need no collected static files.

| URL under `/accounts/` | What it does | Way back |
|---|---|---|
| `reauthenticate/` | Page: confirm your password | Settings (Security) |
| `<provider>/login/`, `oidc/<provider_id>/login/` | Page: **Continue** to the provider | Settings if signed in, else the app |
| `3rdparty/login/cancelled/` | Page: sign-in canceled | Settings if signed in, else sign-in |
| `3rdparty/login/error/`, and in place at `<provider>/login/callback/` and `google/login/token/` | Page: sign-in failed (`401`) | Settings if signed in, else sign-in |
| `email/` | Page: manage email addresses (signed in) | Settings (Profile) |
| `login/` | Page: sign in | The app |
| `signup/` | Page while registration is open; otherwise redirects to the app | The app |
| `logout/` | Page: confirm sign-out (signed in) | The app |
| `inactive/` | Page: account deactivated | Sign-in |
| `confirm-email/` | Page: check your email | Sign-in |
| Too many attempts on any of these | Page (`429`) | Settings if signed in, else sign-in |
| `3rdparty/` | Redirects to **Settings → Security** for every method | |
| `social/*` | Redirects to the `3rdparty/` address | |
| `3rdparty/signup/`, `confirm-email/<key>/`, `password/change/`, `password/set/`, `password/reset/...` | Redirects to the app | |
| `reauthenticate/code/`, `reauthenticate/code/confirm/` | `403` when signed in (the method is off) | |
| `login/code/confirm/` | Redirects to `login/` | |

The templates are in `backend/templates/`. They are **not a stable extension point**: their names, blocks and markup can change in any release. That directory is searched before any app's templates, so an enterprise or custom override must add its own directory to `TEMPLATES[0]["DIRS"]` ahead of it (prepend the entry); a template in an app's `templates/` folder is no longer picked up for a page listed here.

**Connected sign-in providers** (**added in 1.3**) — a reset keeps the account's connected providers (Google, GitHub, GitLab or OIDC). If there are any, the account's email address and its verified addresses get a message that names them and says to disconnect any the owner doesn't recognize in **Settings → Security**. When the account has more than one address, the message also lists the others with most letters hidden, and says where to remove one. An account with no connected provider and no other address gets no such message. The same message is sent when an administrator sets a new password for another account, or when a password is reset from the command line; `changepassword` also prints the names of the connected providers.

There are two exceptions. In both, the owner can connect a provider again after signing in:

- With [email confirmation required](#require-email-confirmation), setting a password in any of these ways disconnects the providers of an account that has never signed in and has no verified address.
- *(Changed in 1.3)* A reset link sent to the account's own email address, while that address isn't confirmed, disconnects the providers and removes every other address on the account, confirmed or not. An email to that address names the disconnected providers. One case sends no email: with required confirmation, an account that never signed in and has no confirmed address. This applies whether or not email confirmation is required. People who confirm their email address keep both.

**Rate limiting:** the reset-request endpoint (`POST /api/v1/auth/password/reset/`) is rate-limited per IP, so it can't be used as a bulk email-sending vector.

**Watch out: SMTP requirement.** Password reset emails require outbound email to be configured. See `EMAIL_HOST` and related settings in [Email](email.md).

If email is not configured, reset emails are silently dropped (no error is shown to the user). In that case, administrators can reset passwords manually:

```bash
docker compose -f docker-compose.prod.yml exec backend python manage.py changepassword <username>
```

This revokes the account's personal access tokens and API auth token, so credentials issued under the old password stop working. It also withdraws an email change that was never confirmed (changed in 1.3). It does not change whether the account must choose a new password.

For API details, see [Authentication API — Forgot password](../api/auth-login.md#forgot-password).

## Require email confirmation

> **Added in 1.3**

A site admin decides whether people must confirm their email address before they sign in. The setting is `require_email_confirmation` on [`PATCH /api/v1/admin/settings/`](../api/admin-settings.md#patch-apiv1adminsettings), and **Require email confirmation** under **Site admin → General**. The [Django admin](django-admin.md) has it too. It starts off, and a change applies to the next request without a restart.

| `EMAIL_VERIFICATION` | Who decides |
|---|---|
| Not set or blank | The site admin setting. On works like `mandatory`, off works like `optional` |
| `mandatory`, `optional` or `none` | The environment variable. The setting is read-only |

**Before you turn it on:**

- Your own address must be confirmed, or you could not sign in again.
- [Email](email.md) must be set up, or nobody could get a link. A console, dummy or file backend doesn't count, and neither does the `example.com` sender address. Visiban checks the settings only, so [send a test email](email.md) too.
- Check who is affected. [`GET /api/v1/admin/settings/email-confirmation/`](../api/admin-settings.md#email-confirmation) counts the active accounts whose address isn't confirmed, and those with no address.

Visiban refuses to turn it on while either of the first two is missing, and in demo mode. Turning it off is always allowed.

**What changes when it is on:**

- Existing sessions, API tokens and personal access tokens keep working. Visiban asks at the next sign-in. See [which address must be confirmed](#which-address-must-be-confirmed).
- Someone whose address isn't confirmed gets a link when they try to sign in.
- Setting a password for an account that has never signed in and has no confirmed address also disconnects its sign-in providers. See [Forgot password](#forgot-password-self-service-password-reset).
- Staff can still sign in at `/admin/login/` without a confirmed address. That page accepts only the addresses in `DJANGO_ADMIN_ALLOWED_IPS`, and only the server itself by default. On Kubernetes, use `kubectl port-forward` (see [Django admin access](helm-operations.md#django-admin-access)).

### New installs: turn it on with a confirmation link

The first site admin is created on the server and is never mailed a link. They can ask for one with **Send me a confirmation link** under **Site admin → General → Email confirmation**, or with [`POST /api/v1/admin/settings/email-confirmation/send-link/`](../api/admin-settings.md#email-confirmation).

On a new install where nobody has decided yet, opening that link confirms the address **and turns the setting on**, because it proves that email arrives. This happens only when all of these are true:

- The site admin asked for the link that way. A link from a sign-up or an email change of someone who never asked does nothing here. If they change their account's address after asking, they have to ask again.
- Nobody has turned the setting on or off. Turning it off, even before it was ever on, ends the automatic turn-on for good.
- The person is still an active site admin, and the confirmed address is still their account's address.
- `EMAIL_VERIFICATION` is not set, email is set up, and the install isn't in demo mode.

A site admin whose address was confirmed by Google, GitHub, GitLab or OIDC uses the setting itself. That sign-in says nothing about whether Visiban can send email.

An install that was already in use when it was upgraded to 1.3 counts as decided: off.

Each change is recorded in the [action log](../api/admin-action-log.md#action-log) as `require_email_confirmation.enabled` or `require_email_confirmation.disabled`. For an automatic turn-on, the `source` is `email_link`.

## Which address must be confirmed

> **Changed in 1.3**

With email confirmation required (the [site admin setting](#require-email-confirmation), or `EMAIL_VERIFICATION=mandatory`), every sign-in route asks the same question: is the account's own email address confirmed? That is the address in **Settings → Profile**, and **Email address** on the user in the Django admin. Another confirmed address on the account doesn't count. Capital letters make no difference.

| Sign-in route | Asks for a confirmed account email |
|---|---|
| Sign-in page and `POST /api/v1/auth/login/` | Yes |
| `/accounts/login/` | Yes |
| Google, GitHub, GitLab and generic OIDC | Yes, unless the provider reports that address as verified |
| Django admin (`/admin/login/`) | No. Staff can still sign in there |

When the password or the provider is right but the address isn't confirmed, Visiban emails a confirmation link to the account's email address. For sign-ins it sends at most one link every 3 minutes and 5 an hour per address. Links for an email change, and mail that anyone can ask for (a resent link, or a registration with an address in use), each have a limit of the same size. The person opens the link and signs in again. Links sent earlier keep working.

The page then has **Send a new link**, which can be used again after 3 minutes. The page of an expired link has it too, as does **Check your email** after finishing a provider sign-up (after a reload of that page, it asks for the address). The answer is the same for every address, so it never tells whether an account exists.

When someone signs in with a provider already linked to the account, and the provider reports the account's own email address as verified, that confirms the address. No link is needed.

**Yes, but:**

- **Existing sessions and tokens** keep working. The check runs when someone signs in.
- **An account with no email address** can't sign in, because there is no address to confirm. Set one in the Django admin.
- **Without working email** no link arrives. [Confirm the address without a link](#confirm-an-address-without-a-link).
- If another account has already confirmed the same address, it can't be confirmed here. Set a different **Email address** on this account, or remove the address from the other account under **Email addresses**. If it is the other account's own **Email address**, change it there too, or that account can't confirm it again.
- **When confirmation isn't required**, no route asks.

### Confirm an address without a link

> **Added in 1.3**

When a link can't reach someone, an operator can confirm the account's email address. Do this only when you know the address belongs to that person.

```bash
python manage.py confirm_account_email <username>
```

- It confirms the address in **Settings → Profile** and no other address of the account.
- Group and board invites waiting for that address are granted, as they are when a link is opened.
- Each use is recorded in the [action log](../api/admin-action-log.md#action-log) as `user.email_confirmed`.
- It is refused when the account has no email address, or when another account has confirmed the same one.

A superuser can do the same in the Django admin, under **Email addresses**, with the action **Mark selected email addresses as verified**. An address without a row there needs the command.

## OAuth (Google, GitHub, GitLab)

[OAuth Setup](../getting-started/oauth.md) is the one place for provider setup: client registration, environment variables, and callback URLs. This section covers how accounts behave once a provider is on.

### First sign-in with a provider

> **Changed in 1.3**

What happens the first time someone signs in with a provider depends on whether the provider says it verified their email address:

- **Verified:** the account is created and signed in straight away. If the provider's username is taken, Visiban picks a free one. A welcome message names the username and says where to change it.
- **Not verified, or no address sent:** a **Welcome** page asks the person to check their name, username and email address before the account is created.

| Provider | Welcome page |
|---|---|
| Google | Only when Google reports the address as unverified |
| GitHub | Only when the primary address is unverified, or GitHub shares none |
| GitLab | Only when GitLab doesn't confirm the address, or Visiban can't ask it |
| Generic OIDC | Unless the provider sends `email_verified` as `true` (the boolean or the text) |

For GitLab, Visiban reads `email_verified` from the instance's `/oauth/userinfo` with the sign-in's access token, using the `openid` and `email` scopes. The claim counts only when it names the same account and address as the sign-in. If the request fails or the answer doesn't match, the person gets the Welcome page and the sign-in carries on.

To let your OIDC users skip the page, have the provider send `email_verified: true`. The text `"true"` counts too; a missing claim or any other value does not.

An address entered on the Welcome page is saved as unverified. What follows depends on the [email confirmation mode](#require-email-confirmation):

- **`none`:** the person is signed in, and no email is sent.
- **`optional`** (default): the person is signed in and receives a confirmation link.
- **`mandatory`:** the person can sign in only after opening the link.
    - Without working email the account stays locked until an admin marks its address verified, as with password sign-up.
    - A sign-in before that returns to the login page, which asks them to confirm the address.

**Yes, but:**

- People who already have an account are not asked anything.
- An invited person sees the Welcome page too, when their address is not verified. The invite stays valid until the account is created.
- If the address typed there already has an account (`none` or `optional`), the page offers to sign in to that account. Signing in there offers to connect the provider.
- **Sign in instead** drops the sign-up without creating an account.
- The page holds the sign-up for 10 minutes. After that, or after anyone signs in or out on that browser, the person starts again.

### Connected accounts and email collisions

> **Added in 1.2**

Visiban never attaches a provider to an existing account only because the emails match, because a provider can report an address it never verified. Instead:

- **Someone signs in with a provider whose email already belongs to an account.** The login page says "You already have a Visiban account" and asks them to sign in the usual way: with their password, or, when the provider verified the email and the account has no password, with the provider the account already uses ("Continue with GitHub"). Once signed in, a one-time **Connect {Provider}?** prompt offers to connect the provider they first tried.
    - The prompt names the provider account that tried (for example its GitHub username), so someone on a shared computer who doesn't recognize it can decline.
    - The offer lasts 10 minutes and is shown once; **Not now** dismisses it for good. It is discarded if anyone else signs in on that browser, or on sign-out.
    - **Connect** only connects the same provider account that tried to sign in. If a different account of that provider is signed in on the browser, nothing is connected.
- **No account has that email, but the address can't be used for a new account** (for example, it is another account's username). When the provider verified the address, the login page says "This email address can't be used for a new account. If you already have an account, sign in to it. If not, ask your administrator." No connect is offered.
- **The matching account is deactivated.** The user sees the generic sign-in error; the account is never revealed or offered.
- **Email matching** ignores case only. `alice+work@example.com` and `a.lice@gmail.com` are treated as different addresses from `alice@example.com` and `alice@gmail.com`.

Users manage providers in **Settings → Security → Connected accounts**: connect any provider configured on the instance, or disconnect one. Nobody can remove their last way to sign in (a user without a password must keep at least one connected provider), and a provider already connected to a different Visiban account can't be connected again.

A user who has a password must enter it again before a new provider is connected, unless they confirmed it, or signed in with a provider, in the last five minutes. Signing in with a username and password does not count as a recent confirmation, so a user who just did so is still asked once.

In the app this takes three steps on pages served by the backend:

1. Confirm the password.
2. Click **Continue** on the next page.
3. Go through the provider a second time. No second **Connect** click in Settings is needed.

A user without a password isn't asked; their primary email address receives a notice that a sign-in provider was connected. Signing in with a provider is not affected.

> **Changed in 1.2**

A user without a password can set one in **Settings → Security**, but only within five minutes of signing in with one of their connected providers (allauth's `ACCOUNT_REAUTHENTICATION_TIMEOUT`, default 300 seconds). After that, Settings asks them to sign out, sign in again with their provider, and set the password straight away; a user with no provider to sign in with is pointed to **Forgot password?**. This keeps a copied browser session from becoming a lasting password.

After the upgrade to 1.3, someone who signed in just before it signs in again. Users with a password change it with their current password as before, and a reset link still sets a first password without this step.

> **Changed in 1.2**

The same five-minute provider sign-in applies when a user without a password adds or changes an email address, in **Settings → Profile** and on the backend's `/accounts/email/` page. Outside it, Settings asks them to sign out, sign in again with their provider, and change the address straight away. Users with a password confirm it as before.

On `/accounts/email/`, the account's own email address can be removed only when it is the account's only address.

*(Changed in 1.3)* Another address can be added there once the account's own email address is confirmed. When the account's email is changed directly to an address the account hasn't confirmed, in **Settings → Profile** or in the Django admin, its other addresses are removed.

<a id="generic-oidc"></a>

## Generic OIDC <span style="background:#dbeafe;color:#1d4ed8;font-size:11px;font-weight:700;padding:2px 8px;border-radius:10px;vertical-align:middle;letter-spacing:0.3px;">BETA</span>

Any standards-compliant OpenID Connect provider (Keycloak, Authentik, Dex, Okta, and others) works in the OSS edition. Setup is in [OAuth Setup: Generic OIDC](../getting-started/oauth.md#generic-oidc):

<a id="configuration-via-environment-variables-recommended"></a>

- **Variables, issuer URL, and callback URL:** [Configure with environment variables](../getting-started/oauth.md#configuration-via-environment-variables-recommended).

<a id="multi-provider-support"></a>

- **Several providers at once:** [Multi-provider support](../getting-started/oauth.md#multi-provider-support).
- **A local Keycloak to test against:** [Test OIDC locally](../getting-started/oauth.md#testing-oidc-locally).

With generic OIDC, the session also keeps the provider's ID token, used to sign out at the provider.

### OAuth/OIDC with invite-only registration

In **invite-only** registration mode (Settings > Registration), users with an invite link can register with any configured OAuth or OIDC provider, not just email and password. The invite token passes through the OAuth flow automatically.

Existing users can log in via OAuth in any registration mode. Registration mode controls who may **join**; the authentication method controls how they **prove identity**. The two are independent.

### Disabling password login when OIDC is active

Setting OIDC env vars adds the OIDC login button alongside the existing username/password and OAuth options. It does not disable them.

**Yes, but:** a future release will add an admin toggle to disable password authentication entirely when SSO is configured. Until then, enforce OIDC-only access at the IdP level by issuing credentials only to users who should have access.

## SAML 2.0 / ADFS

> **Visiban Enterprise** — SAML sign-in is planned for [Visiban Enterprise](https://visiban.com/enterprise).

SAML 2.0 and ADFS authentication are planned for the enterprise edition and are not available yet. They need a separate library.

<a id="scim-directory-sync-jit-provisioning"></a>

## SCIM directory sync

> **Visiban Enterprise** — SCIM directory sync is planned for [Visiban Enterprise](https://visiban.com/enterprise).

SCIM 2.0 directory sync (automatic user provisioning and deprovisioning from your IdP) is planned for the enterprise edition, aimed at organizations with centralized identity management at scale, and is not available yet. Smaller teams get onboarding in the OSS edition through invite links.

A first OIDC sign-in already creates an account in the OSS edition when the registration mode allows it, after the Welcome page if the provider doesn't confirm the email (see [First sign-in with a provider](#first-sign-in-with-a-provider)). Configurable provisioning and claim mapping is planned for the OSS edition and not built yet.

## Classification rationale

For the reasoning behind the OSS vs enterprise boundary for these authentication methods, see the [Open-Core Boundary](../architecture/open-core-boundary.md#oidc-authentication-oss-vs-saml-scim-enterprise) reference page.
