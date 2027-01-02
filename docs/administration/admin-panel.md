# Admin Panel

The admin panel at `/admin` is the primary interface for managing your Visiban instance. It is only accessible to site admins.

## Settings tab

Controls instance-wide registration behavior and feature availability.

### Registration mode

| Mode | Who can create an account |
|---|---|
| **Open** | Anyone — no restriction |
| **Invite-only** | Only users with a valid invite link can register — a site invite link, or *(1.2+)* a group invite a site admin emailed (see [Groups](../features/groups.md#new-users-on-invite-only-instances)) |
| **Closed** | Nobody — all self-registration disabled |

Changes take effect immediately with no restart required. Existing user sessions and OAuth-linked accounts are never affected — only new sign-ups are gated.

### Features

| Toggle | Default | Effect |
|---|---|---|
| **File uploads** | On | When turned off, all users (including board admins) receive `403 Forbidden` when attempting to upload an attachment. Existing attachments are preserved and can still be viewed and downloaded. |

Feature changes take effect within approximately 60 seconds due to server-side caching. Toggling a feature does not delete or alter any existing data.

### Email

> **Added in 1.2**

Configure the SMTP server used for password-reset and email-verification messages, without editing environment variables or restarting the backend. Available only when the deployment has not pinned `EMAIL_BACKEND`/`backend.email.backend` to an explicit value. See [Configuring SMTP from the admin UI](../administration/configuration.md#configuring-smtp-from-the-admin-ui).

*(1.2.1+)* **Who can change it:** only a superuser. Other site admins can view the settings and send a test email, but saving a change is refused. If none of your admins is a superuser, create one with `python manage.py createsuperuser` (see [Site admins](site-admins.md)).

### Maintenance mode

> **Added in 1.2**

Puts the whole instance into **read-only mode** while you run an upgrade or a migration. It is
off by default.

| Control | Effect |
|---|---|
| **Maintenance mode** toggle | When on, every write from a non-admin is rejected with `503 Service Unavailable`. Reads keep working. |
| **Message** | Plain-text notice (max 1000 characters) shown to everyone while maintenance mode is on. Leave it blank to use the built-in default. |

Site admins are exempt and keep full read/write access — signed in through the browser or
using a personal access token — but still see the notice. The setting lives in the database,
so it survives a restart, and it takes effect immediately for every worker.

See [Maintenance Mode](maintenance-mode.md) for the full runbook: what everyone else sees, the
exempt endpoints that keep you from locking yourself out, the shell break-glass command, and a
known limitation on tabs left open in the background.

### Change history

> **Added in 1.2**

Changes to the toggles on this tab — registration mode, file uploads, and maintenance mode —
are recorded with the admin who made them and when. There is no UI for this yet; read the
trail from [`GET /api/v1/admin/action-log/`](../api/admin.md#action-log). See
[Who turned it on?](maintenance-mode.md#who-turned-it-on-the-action-log) for the incident-retro
walkthrough.

## Users tab

Lists all accounts on the instance, paginated 50 per page. Use the search bar to filter by username, display name, or email address.

### User status badges

| Badge | Meaning |
|---|---|
| **Admin** | User has site admin privileges (`is_site_admin`) |
| **All content** | User can read and write every board and group on the instance (`can_access_all_content`) |
| **Reset req.** | User will be prompted to set a new password on next login |
| **Inactive** | Account is deactivated — user cannot log in |

### Actions per user

> **Changed in 1.2** — the less-frequent actions moved into a per-row overflow menu.

Each row shows **Deactivate**/**Reactivate** and **Make admin**/**Demote admin** as inline
text buttons — these are the actions admins reach for most often. The remaining, lower-frequency
actions (**Grant all-content**/**Revoke all-content**, **Force password reset**, **Clear
lockout**, and **Restart onboarding tour**, when each applies to that user) live behind the
**More actions** (`⋮`) button at the end of the row. Open it with a click, or reach it with
the keyboard (Tab to the button, Enter/Space/↓ to open, ↑/↓ to move between items, Esc to
close) — every item in the menu is a fully keyboard-navigable, screen-reader-labeled control,
not just a mouse target.

#### Add user

Creates a local account directly. Fields:

| Field | Notes |
|---|---|
| Username | Must be unique on the instance (case-insensitive) |
| Email | Used for future email notification features |
| Password | Minimum 12 characters |
| Force password reset | On by default — the user must choose a new password on first login |

!!! warning
    Copy the temporary password before closing the dialog — it is not shown again. The user needs it to log in and trigger the password-reset prompt. If you lose it, deactivate the account and create a new one.

#### Deactivate / Reactivate

Deactivated accounts cannot log in. No data is deleted. Can be reversed at any time by clicking **Reactivate**. *(1.2.1+)* The person then signs in again: browsers that were signed in before the deactivation stay signed out. On a superuser account, **Deactivate** and **Reactivate** are available to superusers only.

You cannot deactivate your own account from this panel.

<a id="reactivating-an-account-whose-address-is-in-use"></a>

**Reactivating an account whose address is in use** *(1.2.2+)*. Reactivation applies the same address rule as sign-up: an account can't be reactivated while another active account signs in with its email address or username. The refusal names the other account. **Reactivate**, the API and Django admin all apply it. To resolve it, do one of these and then reactivate again:

- change the email address of one of the two accounts (in Django admin, or the account's owner does it in their profile)
- deactivate the other account

To list active accounts that already share an email address, run the read-only finder. It prints ids and usernames, not the accounts' email field:

```bash
docker compose -f docker-compose.prod.yml exec backend python manage.py find_shared_email_accounts [--format json]
```

On Helm, run it with `kubectl exec deploy/<fullname>-backend -c backend -- python manage.py find_shared_email_accounts`. People on a shared address sign in with their username until you change one address or deactivate one account.

**If the user owns any boards**, deactivation opens a **Transfer boards & deactivate**
dialog first — you cannot deactivate a board owner without reassigning ownership.
Search for a new owner per board (any existing member — a direct board member or one who
has access through group membership both count) and confirm; deactivation and the ownership
transfers happen together, atomically. Deactivating the account also revokes any invite links
the departing user created — site invite links and, *(1.2+)*, the pending board invites they
emailed (each board's admins see those invites move to **Revoked**) and their active, unused group invite links (each affected group's admins see them move to **Revoked**). Consumed single-use links are left as they are. *(1.2+)* It also turns off any public board share link the user turned on (links turned on before the enabler was recorded (for example under 1.1, or 1.2.0-beta.3 and earlier) record no admin and stop working at the upgrade instead; see the [upgrade notes](upgrade.md#upgrading-to-12x)); see [Board sharing](../features/board.md#when-a-share-link-ends-automatically).

#### Make admin / Demote admin

Grants or revokes site admin status. You cannot change your own admin status — ask another site admin. **Demote admin** is not shown for an account that is still a superuser (the API refuses it); remove superuser status in the Django admin first. *(1.2+)* **Demote admin** also revokes the unused site invite links that user created; only an active site admin's site invite links create accounts.

The last active site admin on the instance cannot be demoted.

#### Grant all-content / Revoke all-content

> **Added in 1.0**

Controls the `can_access_all_content` flag independently of admin status (for accounts that are not superusers). When enabled, the user can read and write every board and group on the instance regardless of membership.

- **Grant all-content** gives a user omniscient access without making them a site admin. This is useful for support engineers who need visibility into all boards but should not manage instance settings.
- *(1.2.1+)* **Grant all-content** is available to, and shown to, superusers only, on every account. A site admin who is not a superuser can still **Revoke all-content** from an account that is not a superuser. See [Site Admins](site-admins.md#granting-and-revoking-content-access-separately).
- *(1.2.2+)* Each grant and revoke, and each **Make admin** and **Demote admin**, is recorded with who did it in the [admin action log](../api/admin.md#action-log).
- **Revoke all-content** removes that access. The user will only see boards and groups they are explicitly a member of. It is not shown for a superuser account, because superuser status implies all-content access (the API refuses it); remove superuser status in the Django admin first.

These two flags — `is_site_admin` (admin panel access) and `can_access_all_content` (board/group omniscience) — are independent for accounts that are not superusers (a superuser always has both). See [Site Admins](site-admins.md) for a detailed explanation of the two-flag model and examples of common configurations.

!!! tip
    The `set_site_admin` management command sets **both** flags together for convenience. To manage them independently for accounts that are not superusers, use the admin panel actions described here. The user form in the [Django admin](django-admin.md) does not carry either flag; it only sets **Superuser status**, which implies both.

#### Force password reset

Sets `must_change_password = true` on the user. The next time they log in, they are presented with a password-change dialog before accessing the application. Useful after a suspected credential compromise. On a superuser account it is available to superusers only.

#### Restart onboarding tour

> **Added in 1.2**

Clears `has_completed_tour` for a user, so they see the [onboarding tour](../getting-started/onboarding-tour.md) again the next time they open a board — the admin-initiated equivalent of the self-service **Restart onboarding tour** button in Settings → Behavior. Only shown when the user has already completed the tour — there is nothing to reset otherwise. No data is changed beyond the flag.

#### Clear lockout

> **Added in 1.2**

Clears the per-account login lockout (on a superuser account this is available to superusers only; 5 failed login, password-change or password-confirmation attempts within 5 minutes — see [Rate limiting](../architecture/deployment.md#rate-limiting)) immediately, letting the user log in again without waiting out the rest of the 5-minute window.

A successful password reset already clears this automatically, so **Clear lockout** is for the case where that isn't an option — for example the user contacts support directly instead of using the reset-password flow, or reset emails aren't reaching them. It is safe to click at any time: if the account isn't currently locked out, nothing happens.

## Invite Links tab

> **Added in 1.0**

The **Invite Links** tab lets site admins create and manage invite links for instance-wide registration. Invite links are only relevant when the instance registration mode is set to **Invite-only** (see [Settings tab](#settings-tab)), but links can be created regardless of the current mode and activated later.

Invite links work for both password-based and OAuth registration (Google, GitHub, GitLab, OIDC). When a new user follows a join link and chooses OAuth, the token is carried through the IdP redirect automatically and consumed on successful signup.

### Link list

Each row in the list shows:

| Column | Description |
|---|---|
| **Token prefix** | The first 8 characters of the token — enough to identify a link without exposing the full value |
| **Status** | `Active`, `Expired`, or `Revoked` |
| **Expires** | Expiry date and time in the instance timezone |
| **Single-use** | Whether the link can only be used once |
| **Uses** | How many times the link has been successfully redeemed |

Links that Visiban emailed (see [Inviting by email](#inviting-by-email)) carry an **Emailed** badge and never show a copyable link, because the token exists only in the email.

### Creating a new invite link

Click **New invite link** to open the creation dialog. Fields:

| Field | Notes |
|---|---|
| **TTL** | Time-to-live for the link — choose from preset durations (1 hour, 24 hours, 7 days, 30 days) or enter a custom value |
| **Single-use** | When enabled, the link is automatically revoked after the first successful registration |

After clicking **Create**, the full join URL (`/join/<token>`) is displayed **once** in the dialog. Copy it immediately — it is not shown again. The token prefix remains visible in the list for reference.

!!! warning
    The full join URL is only revealed at creation time. If you close the dialog without copying it, you must revoke the link and create a new one.

### Inviting by email

> **Added in 1.2** (#731)

Above the link list, the **Invite by email** section lets you have Visiban email an invite straight to an address: enter it and select **Send invite**. Visiban creates a single-use link that expires in 7 days (the API also accepts 1 or 30) and sends it from the instance's sender address. The address is not stored. Emailed links count toward their own limit of 200 pending, not the 50 shareable links, and can be revoked like any other link. See [Site Admins](site-admins.md) for the API and rate-limit details.

When emailing isn't possible, the section is replaced by a note that points to **Settings → Email** (select it to open the Settings tab) and reminds you that email invites must be enabled (`INVITE_EMAIL_ENABLED`, see [Configuration](configuration.md)). On a demo site the note just says email invites are disabled. You can still create shareable links as usual.

### Revoking a link

Click **Revoke** on any active link to invalidate it immediately. Revoked links cannot be re-activated. Users who attempt to use a revoked link receive a clear error message.

## Board Invites tab

> **Added in 1.2**

The **Board Invites** tab lists the invites of **every board** on the instance — invites board admins emailed and shareable invite links they created — so you can audit them or revoke a leaked link without being a member of the board. Board admins manage their own board's invites from **Board Settings → Members**.

Pick a **Status** (Pending, the default; Used; Expired; Revoked; or All). Each row shows the board, the role the invite grants, how it was delivered (**Email** or **Link**), its status, when it expires, and who created it (**—** when that account was removed). An **Existing accounts only** tag means a new person couldn't create an account from the invite on this site right now — always the case for a shareable link on an invite-only site. The list shows 50 invites per page.

The tab shows each invite's **stored** status. Unlike the board's own list, it does not check whether the invite's creator is still an admin of the board: an invite whose creator was demoted can show **Pending** here while the board's list shows it as revoked and nobody can join with it. Revoke it here to make that permanent. The **Existing accounts only** tag is likewise a best-effort hint; registration re-checks everything.

Select **Revoke** on a pending invite and then **Confirm** to stop it working immediately. Anyone with the board open sees it leave their invite list. Used invites can't be revoked. The API is documented in [Admin API — Board invites](../api/admin.md#board-invites).

## CLI alternatives

All admin-panel operations are also available via management commands for scripting and automation:

```bash
# Grant site admin
python manage.py set_site_admin <username>

# Revoke site admin
python manage.py set_site_admin <username> --revoke   # refused for a superuser; remove superuser status first

# Create the initial site admin (run once on first boot)
python manage.py ensure_site_admin
```

For Docker:

```bash
docker compose run --rm backend python manage.py set_site_admin <username>
```

See [Site Admins](site-admins.md) for first-boot setup and registration mode details.
