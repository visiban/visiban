# Invite people to a group with a link

<a id="invite-links"></a>

Group admins create a link, or email one, and whoever uses it joins the group with the role set on it.

**Why it matters:** You can onboard people, including external collaborators, without knowing their username.

A group holds up to **5 active shareable links**. Emailed invites are counted separately.

[Groups](groups.md) covers roles and inheritance; the [Groups API](../api/group-invites.md#invite-links) covers the endpoints.

## Create a link

Create links on the group page. Each is configured independently:

| Setting | Options |
|---|---|
| **Name** | Optional label for the link's purpose |
| **Role** | `member`, `collaborator`, or `viewer` |
| **Expiry** | 1 day, 7 days (the default), or 30 days |
| **Single-use** | Deactivates after the first person uses it |

<span class="vb-version" title="Added in 1.1">1.1+</span> Single-use links.

!!! tip
    Create separate links for different roles, for example one `member` link for the team and one `viewer` link for stakeholders.

> **Changed in 1.2**

No new invite grants `admin`, and every link expires. To make someone an admin, change their role after they join ([why](../adr/0029-invite-links-limited-authority.md)).

**Yes, but:** the upgrade to 1.2 changes older links; see [Upgrading](../administration/upgrade.md).

## Manage links

- Expired links are marked and can't be used.
- Used single-use links show a status badge and when they were consumed.
- Revoke any link individually. Existing members are not affected.

### A link stops working if its creator loses admin rights

<span class="vb-version" title="Added in 1.2">1.2+</span>

A link works only while its creator is an active user and still an admin of the group or a parent group.

- **Creator deactivated:** all of their active, unused group links are revoked at once and leave the invite panel in real time. Used single-use links keep showing as used.
- **Creator demoted or removed:** the link stops working at the next preview or join, and is revoked, which frees its slot.
- In both cases the link answers `404 Not found`, like any revoked link, without saying why.

## What the recipient sees

- **Signed out:** **Create account and join**, **I already have an account**, and the instance's sign-in providers (your SSO provider first, then Google, GitHub, GitLab). After signing in they join automatically, land on the group page, and see "You've joined".
- **Signed in:** the page shows "Joining…" and redirects to the group. An existing member is redirected without joining again.
- **Invalid or expired link:** a countdown, then a redirect after 5 seconds, to Home if signed in or to sign-in if not.

**Yes, but:**

- *(1.3+)* The page shows only the group or board name and the role, never who sent the invite or when it expires.
- *(1.2+)* If the link can't create an account here, signed-out visitors get a [sign-in-only view](#new-users-on-invite-only-instances).

## Emailing an invite link

<span class="vb-version" title="Added in 1.2">1.2+</span>

In the group's **Invite links** panel, enter an address under **Invite by email**, pick Member, Collaborator, or Viewer (never Admin), and select **Send invite**.

Visiban creates a **single-use** link for that person and emails it from the instance's sender address. The email is plain text, with the group name, join link, and expiry date. There is no custom message.

- **When it appears:** only when sending is possible: outbound email is [configured](../administration/email.md), `INVITE_EMAIL_ENABLED` is not `false`, and the instance is not a demo. `invite_email_available` on `GET /api/v1/auth/site-config/` reports this.
- **Expiry:** 7 days. The API accepts 1–30, never "never".
- **In the panel:** the link shows an **Emailed** badge, can be revoked, and never shows a copyable link, because the token exists only in the email.
- **Limits:** emailed links don't count against the 5 shareable links. A group can have 50 pending emailed links.
- **Rate limits:** 10 sends per hour per admin, 30 per day per group, 200 per day per instance. Refused and mail-server-rejected sends don't count.

**Privacy and safety:**

- The address is **not stored**. Only a keyed fingerprint is kept, so the link works only for an account with that address.
    - Another account sees *"This invite was sent to a different email address…"* and the link stays unused. [Site admins](../administration/site-admins.md) covers which addresses count.
- Shareable links are not tied to anyone.
- The response never reveals whether an address belongs to a member, an account, or nobody.
- If the mail server rejects the message, the link is revoked automatically.

!!! note
    Following an emailed link does **not** verify the address. A new account follows the instance's normal email-verification setting. With [email confirmation required](../administration/authentication.md#require-email-confirmation), it joins the group when the invited address is verified, not at sign-up; see [Site Admins](../administration/site-admins.md).

**API:** `POST /api/v1/groups/{id}/invite-links/send/` answers `202` (`{"detail": "Invite sent", "sent_to": ...}`), `502` with a sanitized error `code` if the mail server rejects the message, and `403` with `code: "invite_email_disabled"` when the feature is off. `GET /api/v1/groups/{id}/invite-links/` lists them with `delivery: "email"`. See [Send an emailed invite](../api/group-invites.md#post-apiv1groupsidinvite-linkssend).

## New users on invite-only instances

<span class="vb-version" title="Added in 1.2">1.2+</span>

When registration is **Invite-only**, only an invite **emailed by a site admin** lets a newcomer create an account. They select **Create account and join** (or an OAuth provider) and are added with the invite's role.

- Registering uses up the invite, so it creates one account.
- The sign-up address, or the one the OAuth provider reports, must be the invited one. Another address is refused and the invite stays unused.
- With email confirmation required and an unconfirmed address, the invite is held, and the account joins when the address is confirmed.

**Watch out:** for OAuth sign-up the one-account rule is best-effort, as for site invites: two simultaneous sign-ups with one link could both create an account, but only one joins the group.

The invite stops creating accounts when:

- its sender is deactivated, or is no longer a site admin or an admin of the group
- email invites are turned off (`INVITE_EMAIL_ENABLED=false`)
- you revoke it in the panel

Any other emailed invite, and any **shareable** link (single-use or not), works only for people who already have an account. A newcomer who tries one is told: *"This invite link can't be used to create an account on this site. Ask a site admin for an invite."*

### The sign-in-only view

When a link can't create an account (including any link on a **Closed** instance), a signed-out visitor sees *"This invite link can't be used to create a new account. Sign in with an existing account to join."* There is a **Sign in** button and any OAuth buttons, which sign in existing accounts only, and no **Create account and join**.

**Yes, but:**

- The page deliberately doesn't say why.
- The server still decides at sign-up, so a link can stop qualifying after the page loads.
- Signed-in visitors are unaffected.

The **Invite by email** section tells senders which case applies:

- A site admin on an invite-only instance: *"New people can join this site only from invites you email, not from a shareable link."*
- Everyone else there, and everyone on a **Closed** instance: *"New users can't sign up on this site. Only people who already have an account can join from this invite."*
