# Run your instance from one panel

The admin panel at `/admin` is where site admins manage users, registration, invites, and instance settings.
You can reload or bookmark it. `/admin/`, with the trailing slash, is a different page: the Django admin, which the bundled nginx configs [limit to listed addresses](secret-rotation.md#admin-interface-access).

**Why it matters:** Most day-to-day admin work (adding a user, closing sign-ups, revoking a leaked invite, turning on maintenance mode) happens here without a shell.

The panel has two groups of sections, and it is accessible to site admins only.

- **Instance** holds **General** and **Email**.
- **People** holds **Users**, **Invite links**, **Board invites**, and **Legacy tokens**.

Use **Find a setting** above the section list to jump to a setting by name (on a phone the list is a menu). The section is part of the address, so `/admin?tab=users` opens Users; the old `?tab=settings` opens General.

Every operation also has a [CLI alternative](#cli-alternatives). For the two-flag admin model, see [Site Admins](site-admins.md).

## General and Email sections

The **Instance** group controls registration, features, maintenance mode, and outbound email. Switches save as soon as you change them.

### Registration mode

Set who can create an account. Changes take effect within about 60 seconds, with no restart.

| Mode | Who can create an account |
|---|---|
| **Open** | Anyone — no restriction |
| **Invite-only** | Only users with a valid invite link can register — a site invite link, or *(1.2+)* a group or board invite a site admin emailed (see [Restricting registration](site-admins.md#restricting-registration)) |
| **Closed** | Nobody — all self-registration disabled |

**Yes, but:** only new sign-ups are gated. Existing user sessions and OAuth-linked accounts are never affected.

### Email confirmation

> **Added in 1.3**

**Require email confirmation** makes people confirm their email address before they can sign in. It is off on a new install.

- **Turning it on** asks first, and shows how many active people haven't confirmed yet, how many of them are site admins, and how many have no email address.
- **If the switch can't be used,** the note under it says why and what to do next.
- **On a new install,** select **Send me a confirmation link**. Opening the link confirms your address and turns the setting on. **Keep it off** ends that.
- **If `EMAIL_VERIFICATION` is set on the server,** the page shows **On** or **Off** and no switch.
- **Turning it off** is always possible and asks nothing.

See [Require email confirmation](authentication.md#require-email-confirmation) for who is affected and what they have to do.

### Features

| Toggle | Default | Effect |
|---|---|---|
| **File uploads** | On | When turned off, attachment uploads get `403 Forbidden`. |

**Yes, but:**

- **File uploads:**
    - Turning it off applies to all users, including board admins.
    - Existing attachments are preserved and can still be viewed and downloaded.

Feature changes take effect within about 60 seconds because of server-side caching. Toggling a feature never deletes or alters existing data.

### Email section

Open **Instance → Email**. Fields are saved together: change any of them and a Save bar appears with **Discard** and **Save email settings**. A **Currently sending with these settings** pill shows what is live right now.

<span class="vb-version" title="Added in 1.2">1.2+</span>

Configure the SMTP server for password-reset and email-verification messages, without editing environment variables or restarting the backend.

*(1.3+)* **Who can change it:** only a superuser. Other site admins can view the settings and send a test email, but the fields are read-only for them. If none of your admins is a superuser, create one with `python manage.py createsuperuser` (see [Site admins](site-admins.md)).

**Yes, but:** this is available only when the deployment has not pinned `EMAIL_BACKEND`/`backend.email.backend` to an explicit value. See [Configuring SMTP from the admin UI](../administration/email.md#configuring-smtp-from-the-admin-ui).

### Maintenance mode

<span class="vb-version" title="Added in 1.2">1.2+</span>

Put the whole instance into **read-only mode** during an upgrade or migration. It is off by default.

| Control | Effect |
|---|---|
| **Maintenance mode** toggle | When on, every write from a non-admin is rejected with `503 Service Unavailable`. |
| **Message** | Plain-text notice (max 1000 characters) shown to everyone while maintenance mode is on. |
| **Schedule** *(1.3+)* | A start time at which maintenance begins by itself, and an optional expected end shown to people. |

**Yes, but:**

- **Maintenance mode** toggle: reads keep working.
- **Message:** leave it blank to use the built-in default.
- **Schedule:** only an admin ends it. See [Scheduling a window in advance](maintenance-mode.md#scheduling-a-window-in-advance).

Site admins are exempt and keep full read/write access (signed in through the browser or using a personal access token), but still see the notice. The setting lives in the database, so it survives a restart, and it takes effect immediately for every worker.

### Personal access tokens

<span class="vb-version" title="Added in 1.3">1.3+</span>

Set how long the [personal access tokens](../features/personal-access-tokens.md) people create may live. Both fields are blank by default, which keeps the behavior of earlier releases. Each field saves when you leave it.

| Field | Effect |
|---|---|
| **Maximum lifetime** (days, 1-365) | When set, every new token must have an expiry date no more than this many days from today. |
| **Default expiry** (days, 1-365) | The expiry date the token form pre-fills, this many days from today. |

**Yes, but:**

- The policy applies to token **creation** only. Tokens that already exist keep the expiry they were created with, including tokens that never expire, and stay valid until they expire or are revoked. To end older long-lived tokens, ask their owners to revoke them; a password change also revokes all of an account's tokens.
- **Maximum lifetime:** a token with no expiry, or a later one, is refused. Leave the field blank for no site maximum: people may then create tokens that never expire, and any expiry they set is still capped at one year.
- **Default expiry:** people can still change it. It cannot be longer than the maximum lifetime. Leave it blank to pre-fill nothing.
- It covers tokens created in the app and through `POST /api/v1/auth/tokens/`. The `provision_fuzz_token` management command, which an operator runs from a shell for CI, is not subject to it.
- The default is a form pre-fill only: an API request that leaves out `expires_at` is not given the default. With a maximum set, such a request is refused.
- Turning on a maximum changes what API clients must send: a script that creates tokens without `expires_at` starts getting `400 Bad Request`.

Changes to either field are recorded in [Change history](#change-history) (`pat_max_lifetime.changed`, `pat_default_lifetime.changed`).

[Maintenance Mode](maintenance-mode.md) is the full runbook: what everyone else sees, the exempt endpoints that keep you from locking yourself out, the shell break-glass command, and a known limitation on tabs left open in the background.

### Help links

<span class="vb-version" title="Added in 1.3">1.3+</span>

Choose where the app's "?" and "Learn more" links open. By default they open `docs.visiban.com` at the docs for your version.

Set **Docs address** to send them to your own copy of the docs instead, for example an internal mirror on an air-gapped network. The field saves when you leave it, and leaving it blank clears it.

| Field | Effect |
|---|---|
| **Docs address** | An `http://` or `https://` address, such as `https://docs.example.internal/visiban`. |

**Yes, but:**

- Anyone who can reach the instance can read this address, signed in or not: it is in every help link and in the public [site configuration](../api/auth-registration.md#site-configuration). So it can't contain a user name or password, and it can't have a `?` or `#` part.
- **Docs address:**
    - Links use it as given (a trailing slash is ignored) and add the page path, with no version added, so the address should serve one doc set.
    - Blank uses the `VITE_DOCS_BASE_URL` address the image was built with, else `docs.visiban.com`.
- Open tabs pick up a change the next time they reload site settings: on a page reload, after signing in, or when someone returns to the tab.
- Changes to this field are recorded in [Change history](#change-history) (`docs_base_url.changed`).

See [In-app help links](configuration-features.md#in-app-help-links) for the build-time alternative.

### Backups note

<span class="vb-version" title="Added in 1.3">1.3+</span>

The **Backups** card at the end of the General section is a reminder, and nothing in it needs a response: Visiban keeps no backups of its own, so taking them and keeping copies off the host is the operator's job.

The **How to back up this instance** link opens [Back up and restore](backup-and-restore.md#cadence-and-off-host-copies) (the `scripts/backup.sh` script, the Compose `backup` service and the Helm CronJob).

Only site admins see the card. It does not show when the last backup ran, because the backup jobs do not report back to the app.

### Change history

<span class="vb-version" title="Added in 1.2">1.2+</span>

Changes to the toggles in General (registration mode, file uploads, and maintenance mode) and, *(1.3+)*, to the docs address and to [whether email confirmation is required](authentication.md#require-email-confirmation) are recorded with the admin who made them and when.

**Yes, but:** there is no UI for this yet. Read the trail from [`GET /api/v1/admin/action-log/`](../api/admin-action-log.md#action-log). See [Who turned it on?](maintenance-mode.md#who-turned-it-on-the-action-log) for the incident-retro walkthrough.

## Users section

Lists all accounts on the instance, 50 per page, with "Showing x–y of N" and **Previous**/**Next** below.

- **Search.** Use the search box to filter by username, display name, or email address.
- **Filters** *(1.3+)*. **All**, **Active**, **Inactive**, **Deactivated** and **Admins** below the search box narrow the list further, each with the number of matching accounts; on a phone they are a dropdown instead of pills. A deactivated admin counts under both **Deactivated** and **Admins**.
- **Counts.** They follow the search, so with a search typed they count only the matching accounts.
- **Rows leaving the list.** A row that stops matching the selected filter (for example one you just deactivated under **Active**) leaves the list. The page reloads, so it fills up again from the next page, or moves back a page if it was the last row there.
- **Added users.** A user you add takes its place in the list, which is sorted by username unless you choose another **Sort**, so it may land on another page. With a search typed or a filter selected it shows up only if it matches them.

**Add user** opens the new-account form; **Invite people** opens the email-invite form (see [Inviting by email](#inviting-by-email)). Your own row carries a **You** chip.

### Last sign-in and activity
<span class="vb-version" title="Added in 1.3">1.3+</span>

Each row shows when the account was created (**Joined**) and when it last signed in (**Last sign-in 3 days ago**, or **Last sign-in: never**). Hover the time, or listen to it with a screen reader, for the exact date and time. Past 30 days the row shows the date instead of a count of days.

A line under the heading counts the **active** accounts that signed in within the last 7, 30 and 90 days, and those that have **never signed in**. Like the filter counts, it follows the search.

Use **Sort** to order the list by **Name (A–Z)** (the default), **Last sign-in (newest)**, or **Last sign-in (oldest)**. Oldest first lists accounts that never signed in at the top, which is the quickest way to find dormant ones.

The **Inactive** filter lists active accounts with **no sign-in and no personal access token use in the last 90 days**.

**Yes, but:**

- A "sign-in" means signing in through the browser (password or a sign-in provider). Using a [personal access token](../features/personal-access-tokens.md) or the MCP server does not update **Last sign-in**. So a person who works only through the API can show **never**.
- **Inactive** also checks personal access token use, so that person is left out of **Inactive** while their token is in use. That is why the activity line and the **Inactive** count need not add up.
- Use of the older API token that `POST /api/v1/auth/login/` returns is not recorded, so a script that signed in that way more than 90 days ago and has used the token since shows as **Inactive**. Deactivating it revokes that token. Check with its owner before deactivating an account that might be a script.
- A browser session lasts about two weeks without signing in again. Someone who uses Visiban every day can therefore show a last sign-in up to two weeks old. Read the 7-day count as "signed in this week", not "used it this week".
- Site admins (and tokens with the `admin` scope) are the only ones who can see last sign-in times. They are not shown on board member lists or profiles.

### Act on several accounts at once
<span class="vb-version" title="Added in 1.3">1.3+</span>

Tick the box at the start of each row, or **Select all on this page**, to act on several accounts together. A bar appears at the bottom of the screen with **N selected** and four actions: **Deactivate**, **Reactivate**, **Make admin** and **Demote admin**.

A number after an action, such as **Deactivate (3)**, is how many of the selected accounts it would change. An action that would change none of them is dimmed, and clicking it says why.

You can't tick your own row. You also can't tick a superuser's row unless you are a superuser, because no action could change those accounts.

Choosing an action opens a confirmation:

- **Deactivate** and **Make admin** list every account that will change.
- Accounts the action will skip are listed separately with the reason. For example, a user who owns boards is never deactivated in bulk: use **Deactivate** on their row to transfer their boards first.
- **Cancel** changes nothing and keeps your selection.

After you confirm, the accounts are changed one at a time, exactly as if you had used each row's own action. Every rule above still applies to each one, such as the last active site admin, and each change gets its own entry in [Change history](#change-history).

A progress bar shows how far it has got. **Stop after this one** stops once the account in progress is done. Closing or reloading the tab while it runs asks you to confirm first.

When it finishes, a summary such as **10 deactivated, 2 skipped** lists every account that was not changed and why. If your own access changes partway through (for example, another admin demotes you), it stops and says so. After you close the summary:

- the changed accounts leave the selection
- the skipped ones stay selected, so you can deal with them next

Changing the page, filter, search or sort clears the selection. Selection covers the current page only, up to 50 accounts.

On a phone the bar sits across the bottom of the screen with the actions two to a row, and the confirmation opens as a sheet from the bottom.

### User status badges

| Badge | Meaning |
|---|---|
| **Admin** | User has site admin privileges (`is_site_admin`) |
| **Superuser** | User is a Django superuser (`is_superuser`) |
| **All content** | User can read and write every board and group on the instance (`can_access_all_content`) |
| **Reset req.** | User will be prompted to set a new password on next login |
| **Deactivated** (status pill) | Account is deactivated — user cannot log in. Active accounts show an **Active** pill |

**Yes, but:**

- **Superuser:** only another superuser can change a superuser's access or sign-in, so a site admin who is not a superuser sees a note instead of those actions.

### Actions per user

> **Changed in 1.2** — the less-frequent actions moved into a per-row overflow menu.

Each row shows **Deactivate**/**Reactivate** and **Make admin**/**Demote admin** as inline text buttons, the actions admins reach for most often.

The lower-frequency actions live behind the **More actions** (`⋮`) button at the end of the row, when each applies to that user:

- **Grant all-content**/**Revoke all-content**
- **Force password reset**
- **Clear lockout**
- **Restart onboarding tour**

Deactivating, making or removing an admin, revoking all-content access, and clearing a lockout each open a confirmation under the row. A user who owns boards gets "`<name>` owns N boards. Choose a new owner for each before deactivating." and a **Transfer boards…** button instead.

On a phone the row has only the **More actions** button, which opens a sheet from the bottom of the screen with the user's name and every row action, including **Deactivate** and **Make admin**, then **Cancel**. A confirmation replaces the list inside the sheet; its **Cancel** (or Esc) goes back to the list.

For a user who owns boards the item reads **Transfer boards and deactivate…**, with "Choose a new owner for each of their N boards first" under it, and opens the transfer dialog full screen. <span class="vb-version" title="Added in 1.3">1.3+</span>

In the transfer dialog, Esc, clicking outside it and its close button ask **Discard unsaved changes?** once you have typed a search or picked a new owner; **Discard** closes the dialog and **Cancel** keeps your picks. The dialog's own **Cancel** button closes without asking. While the deactivation request is running the dialog cannot be closed. <span class="vb-version" title="Added in 1.3">1.3+</span>

Open the menu with a click, or with the keyboard: Tab to the button, Enter/Space/↓ to open, ↑/↓ to move between items, Esc to close. Every item is keyboard-navigable and screen-reader-labeled.

*(1.3+)* **On a superuser account**, a site admin who is not a superuser does not see **Deactivate**, **Reactivate**, **Grant all-content**, **Revoke all-content**, **Force password reset**, or **Clear lockout**, because the API refuses them. The row says "Only a superuser can change this account's access or sign-in." instead. **Make admin** and **Restart onboarding tour** stay where they apply.

#### Add user

Creates a local account directly.

| Field | Notes |
|---|---|
| Username | Must be unique on the instance (case-insensitive) |
| Email | Used for future email notification features |
| Password | Minimum 12 characters |
| Force password reset | On by default — the user must choose a new password on first login |

!!! warning
    Copy the temporary password before closing the dialog — it is not shown again. The user needs it to log in and trigger the password-reset prompt.

<a id="lost-temporary-password"></a>

**If you lose the temporary password**, don't create the account again: its username and email stay in use, even while it is deactivated. Recover the account one of these ways:

- **Forgot password** (needs [email](email.md) set up): the user selects **Forgot password?** on the login page, enters the account's email address, and chooses their own password from the link they receive. The account must be active.
- **Django admin**: a superuser opens the account's **Password** form at `/admin/accounts/user/<id>/password/` and saves a new temporary password, which the user must change the next time they sign in. By default, `/admin/` only accepts connections from the server itself. See [Django admin](django-admin.md#passwords).

**Force password reset** in the user list doesn't help here, because it doesn't set a new password.

#### Deactivate / Reactivate

Deactivated accounts cannot log in. No data is deleted. Click **Reactivate** to reverse it at any time.

*(1.3+)* Deactivating ends the user's sessions on every device. After you reactivate the account, the user signs in again with the same password or provider.

- You cannot deactivate your own account from this panel.
- On a superuser account, **Deactivate** and **Reactivate** are available to, and shown to, superusers only.

<a id="reactivating-an-account-whose-address-is-in-use"></a>

**Reactivating an account whose address is in use** *(1.3+)*. Reactivation applies the same address rule as sign-up: an account can't be reactivated while another active account signs in with its email address or username. The refusal names the other account. **Reactivate** on a row, the bulk action, the API and Django admin all apply it, and the bulk summary shows the reason next to each account it skipped. To resolve it, do one of these and then reactivate again:

- change the email address of one of the two accounts (in Django admin, or the account's owner does it in **Settings**)
- deactivate the other account

To list active accounts that already share an email address, run the read-only finder. It prints ids and usernames, not the email field:

```bash
docker compose -f docker-compose.prod.yml exec backend python manage.py find_shared_email_accounts [--format json]
```

On Helm, run it with `kubectl exec deploy/<fullname>-backend -c backend -- python manage.py find_shared_email_accounts`. People on a shared address sign in with their username until you change one address or deactivate one account.

**If the user owns any boards**, deactivation first opens a **Transfer boards & deactivate** dialog, because you cannot deactivate a board owner without reassigning ownership. Search for a new owner per board (any existing member counts, direct or through group membership) and confirm. Deactivation and the transfers happen together, atomically.

**What else deactivation does:** it revokes any invite links the departing user created:

- site invite links
- *(1.2+)* the pending board invites they emailed (each board's admins see those invites move to **Revoked**)
- their active, unused group invite links (each affected group's admins see them move to **Revoked**)

Consumed single-use links are left as they are.

*(1.2+)* It also turns off any public board share link the user turned on (links turned on before the enabler was recorded (for example under 1.1, or 1.2.0-beta.3 and earlier) record no admin and stop working at the upgrade instead; see the [upgrade notes](upgrade/1.2-behavior.md)); see [Board sharing](../features/board-settings.md#when-a-share-link-ends-automatically).

#### Make admin / Demote admin

Grants or revokes site admin status.

- You cannot change your own admin status. Ask another site admin.
- **Demote admin** is not shown for an account that is still a superuser (the API refuses it). Remove superuser status in the Django admin first.
- *(1.2+)* **Demote admin** also revokes the unused site invite links that user created; only an active site admin's site invite links create accounts.
- The last active site admin on the instance cannot be demoted.

#### Grant all-content / Revoke all-content

Controls the `can_access_all_content` flag independently of admin status (for accounts that are not superusers). When enabled, the user can read and write every board and group on the instance regardless of membership.

- **Grant all-content** gives a user omniscient access without making them a site admin. This is useful for support engineers who need visibility into all boards but should not manage instance settings.
- *(1.3+)* **Grant all-content** is available to, and shown to, superusers only, on every account. A site admin who is not a superuser can still **Revoke all-content** from an account that is not a superuser. See [Site Admins](site-admins.md#granting-and-revoking-content-access-separately).
- *(1.3+)* Each grant and revoke, and each **Make admin** and **Demote admin**, is recorded with who did it in the [admin action log](../api/admin-action-log.md#action-log).
- **Revoke all-content** removes that access. The user will only see boards and groups they are explicitly a member of. It is not shown for a superuser account, because superuser status implies all-content access (the API refuses it); remove superuser status in the Django admin first.

**The big picture:** `is_site_admin` (admin panel access) and `can_access_all_content` (board/group omniscience) are independent for accounts that are not superusers. A superuser always has both. See [Site Admins](site-admins.md) for a detailed explanation of the two-flag model and examples of common configurations.

!!! tip
    The `set_site_admin` management command sets **both** flags together for convenience. To manage them independently for accounts that are not superusers, use the admin panel actions described here. The user form in the [Django admin](django-admin.md) doesn't carry either flag; it only sets **Superuser status**, which implies both.

#### Force password reset

Sets `must_change_password = true` on the user. At their next login, they get a password-change dialog before accessing the application.

Use it after a suspected credential compromise. On a superuser account it is available to, and shown to, superusers only.

#### Restart onboarding tour

<span class="vb-version" title="Added in 1.2">1.2+</span>

Clears `has_completed_tour` for a user, so they see the [onboarding tour](../getting-started/onboarding-tour.md) again the next time they open a board. It is the admin-initiated equivalent of the self-service **Restart onboarding tour** button in Settings → Behavior.

It is shown only when the user has already completed the tour, since there is nothing to reset otherwise. No data is changed beyond the flag.

#### Clear lockout

<span class="vb-version" title="Added in 1.2">1.2+</span>

Clears the per-account login lockout immediately, so the user can log in again without waiting out the rest of the 5-minute window. The lockout is 5 failed login (including the Django admin sign-in page, since 1.3), password-change or password-confirmation attempts within 5 minutes; see [Rate limiting](../architecture/deployment.md#rate-limiting). On a superuser account this is available to, and shown to, superusers only.

**Yes, but:** a successful password reset already clears the lockout. Use **Clear lockout** when that isn't an option, for example the user contacts support instead of using the reset flow, or reset emails aren't arriving. It is safe at any time: if the account isn't locked out, nothing happens.

## Invite links section

Create and manage invite links for instance-wide registration. Links matter only when registration mode is **Invite-only** (see [General and Email sections](#general-and-email-sections)), but you can create them in any mode and activate them later.

Invite links work for password and OAuth registration (Google, GitHub, GitLab, OIDC). When a new user follows a join link and chooses OAuth, the token is carried through the IdP redirect and consumed on successful signup.

### Link list

Each row shows:

| Column | Description |
|---|---|
| **Token prefix** | The first 8 characters of the token — enough to identify a link without exposing the full value |
| **Status** | `Active`, `Expired`, or `Revoked` |
| **Expires** | Expiry date and time in the instance timezone |
| **Single-use** | Whether the link can only be used once |
| **Uses** | How many times the link has been successfully redeemed |

Links that Visiban emailed (see [Inviting by email](#inviting-by-email)) carry an **Emailed** badge and never show a copyable link, because the token exists only in the email.

*(1.3+)* The list shows every active link and only the most recent used, expired, or revoked ones. When older ones are left out, a note above the list says so: "Older used, expired, or revoked links are not shown. N links in total."

### Creating a new invite link

Select **New link** to open the creation form.

| Field | Notes |
|---|---|
| **TTL** | Time-to-live for the link — choose from preset durations (1 hour, 24 hours, 7 days, 30 days) or enter a custom value |
| **Single-use** | When enabled, the link is automatically revoked after the first successful registration |

After you click **Create**, the dialog shows the full join URL (`/join/<token>`) **once**. Copy it immediately. The token prefix stays visible in the list for reference.

!!! warning
    The full join URL is only revealed at creation time. If you close the dialog without copying it, you must revoke the link and create a new one.

### Inviting by email

> **Added in 1.2**

Under **Users**, select **Invite people**, enter an address and select **Send invite**. Visiban creates a single-use link that expires in 7 days (the API also accepts 1 or 30) and sends it from the instance's sender address. The address is not stored.

Emailed links count toward their own limit of 200 pending, not the 50 shareable links, and can be revoked like any other link. See [Site Admins](site-admins.md) for the API and rate-limit details.

**Yes, but:** when emailing isn't possible, the form is replaced by a note. It points to **Site admin → Email** (select it to open the Email section) and reminds you that email invites must be enabled (`INVITE_EMAIL_ENABLED`, see [Email invites](email.md#email-invites)).

On a demo site the note says only that email invites are disabled. You can still create shareable links as usual.

### Revoking a link

Click **Revoke** on any active link to invalidate it immediately. Revoked links cannot be re-activated. Users who attempt to use a revoked link receive a clear error message.

## Board invites section

<span class="vb-version" title="Added in 1.2">1.2+</span>

Audit the invites of **every board** on the instance, or revoke a leaked link, without being a member of the board. The tab lists invites board admins emailed and shareable invite links they created. Board admins manage their own board's invites from **Board Settings → Members**.

Pick a **Status** (Pending, the default; Used; Expired; Revoked; or All). Each row shows:

- the board
- the role the invite grants
- how it was delivered (**Email** or **Link**)
- its status
- when it expires
- who created it (**Account removed** when that account was removed)

*(1.3+)* On a phone each invite is shown stacked, with **Revoke** and its confirmation under it, so nothing needs sideways scrolling.

An **Existing accounts only** tag means a new person couldn't create an account from the invite on this site right now (always so for a shareable link on an invite-only site). The list shows 50 invites per page.

To stop an invite immediately, select **Revoke** on a pending invite and then **Revoke invite** in the confirmation that opens under it. Anyone with the board open sees it leave their invite list.

Used invites can't be revoked. The API is documented in [Admin API — Board invites](../api/admin-invites.md#board-invites).

**Yes, but:** the tab shows each invite's **stored** status and, unlike the board's own list, does not check whether the creator is still a board admin. An invite whose creator was demoted can show **Pending** here while the board's list shows it revoked and nobody can join with it.

Revoke it here to make that permanent. The **Existing accounts only** tag is a best-effort hint; registration re-checks everything.

## Legacy tokens section

<span class="vb-version" title="Added in 1.3">1.3+</span>

Find the [personal access tokens created before 1.2](../features/personal-access-tokens.md#tokens-created-before-12): tokens with no scopes recorded, which keep full REST access. The tab lists every unexpired one across all users, so you can ask each owner to replace theirs before you turn on `PAT_REFUSE_LEGACY_TOKENS`.

The **Legacy tokens** entry in the section list shows how many remain, and shows no number once there are none. Each row shows:

- the owner's username (never their email address)
- the token's name and its short prefix, the same one the owner sees in **Settings > Access tokens**
- when it was created
- when it was last used (**Never** if it hasn't been)
- when it expires (**Never** if it doesn't)

The list shows 50 tokens per page, most recently used first. An empty list means every token on the instance has scopes.

To revoke a token the owner can't be reached to replace, select **Revoke** on its row and then **Revoke token** in the confirmation that opens under it.

- The token stops working immediately, so any integration using it breaks, and this can't be undone.
- The owner is not notified, and their other tokens are unaffected.
- The revoke is recorded in the [action log](../api/admin-action-log.md#action-log) as `legacy_token.revoked`.

The API is documented in [Admin API — Legacy tokens](../api/admin-users.md#legacy-tokens).

## CLI alternatives

All admin-panel operations are also available via management commands, for scripting and automation.

```bash
# Grant site admin
python manage.py set_site_admin <username>

# Revoke site admin
python manage.py set_site_admin <username> --revoke   # refused for a superuser; remove superuser status first

# Create the initial site admin (run once on first boot)
python manage.py ensure_site_admin

# List active accounts that share an email address (read-only, 1.3+)
python manage.py find_shared_email_accounts

# Confirm an account's email address without a link (1.3+)
python manage.py confirm_account_email <username>
```

For Docker:

```bash
docker compose -f docker-compose.prod.yml run --rm backend python manage.py set_site_admin <username>
```

See [Site Admins](site-admins.md) for first-boot setup and registration mode details.
