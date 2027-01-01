# Groups

> **Added in 1.0**

Groups organize boards and users into a hierarchy. A board can belong to one group; a group can have one parent group. Group trees are walked up to 6 levels deep, and creating a subgroup, or moving a group to a new parent, is refused when the result would be deeper than that.

**Why it matters:** membership and shared settings inherit down the tree, so a manager can onboard a whole team by adding one group instead of every board.

## Group description

Each group has an optional **description** field — a short free-text summary of the group's purpose. It appears on the group detail page and is inline-editable: click it to enter edit mode, then press **Enter** (or click outside) to save, or **Escape** to cancel.

The description is returned as `description` in `GET /api/v1/groups/{id}/` and is writable via `PUT /api/v1/groups/{id}/` (group admin required).

## Ancestor breadcrumb chain

When viewing a group with a parent, the group detail page shows a breadcrumb chain above the group name, listing every ancestor from the root down to the immediate parent as a clickable link — useful for orienting yourself and navigating back up deep hierarchies.

The full ancestor list is also available in the API: `GET /api/v1/groups/{id}/` returns an `ancestors` array (see [Groups API](../api/groups.md)).

## Structure

```
Acme Corp  (top-level group)
├── Engineering
│   ├── Backend Team
│   └── Frontend Team
└── Sales
```

## Membership

Each group has members with one of four roles:

| Role | What they can do |
|---|---|
| `admin` | Manage members, create subgroups and boards. Only the group's owner can delete it; see [Moving or deleting a subgroup](#moving-or-deleting-a-subgroup) |
| `member` | View boards and subgroups, create personal boards |
| `collaborator` | View boards in the group; can comment on cards but cannot create, edit, move, or delete them |
| `viewer` | Read-only access to all boards in the group — can view cards and card history but cannot create, edit, move, delete cards, or manage members |

Membership is **inherited** — a member of "Acme Corp" is automatically a member of "Engineering" and all its descendants, with no need to add users to each subgroup individually. See [Group Inheritance](rbac/inheritance.md) for full details.

## Board roles vs group roles

All four roles — `admin`, `member`, `collaborator`, and `viewer` — are valid at both the group and board level. A group role is inherited by every board in the group. A board admin can override a user's role on a specific board from the **Members** button in the board toolbar, but *(1.2.2+)* cannot set it below `admin` for someone who is an admin of the board through its group. See [Roles & Permissions](rbac/roles.md).

## Boards inside groups

Boards belonging to a group are visible to all group members. Group admins can create new boards from the group detail page, or **import** a board from a previously exported JSON or CSV file directly into the group. Boards can be moved between groups (or back to personal) using the move button that appears on hover.

## Subgroups

Group admins can create subgroups. Access is inherited through up to 6 levels of nesting; creating a subgroup, or moving a group under a new parent, is refused when the resulting tree would be deeper than 6 levels. Trees that were already deeper before this limit applied to creation are left as they are. The group detail page shows subgroups and optionally lists all boards across subgroups via the "Show subgroup boards" toggle.

### Moving or deleting a subgroup

> **Changed in 1.2.2**

Everyone in the groups above a subgroup has access to its boards, so moving or deleting it is up to the admins above it. Being the subgroup's owner or admin is not enough.

- **Move a subgroup:** you need to be an admin of a group that stays above it after the move, or of its top-level group when it leaves that tree or becomes top-level itself. Moving it under another group also needs admin of that group.
- **Delete a subgroup:** you need to be its owner and also an admin of a group above it. If the subgroup, or a subgroup of it, holds boards, you need to be an admin of its top-level group, because those boards become personal boards. You can move the boards to a group above it first.

Only the owner of a top-level group can move or delete it, as before. Users with access to all content can do all of this.

## Invite links

> **Added in 1.0**

Group admins can generate up to **5 active invite links** per group from the group detail page. Each link is configured independently:

| Setting | Options |
|---|---|
| **Name** | Optional label to identify the link's purpose |
| **Role** | `member`, `collaborator`, or `viewer` (the role granted on join) |
| **Expiry** | 1 day, 7 days (the default), or 30 days |
| **Single-use** | When enabled, the link is deactivated after the first person uses it |

> **Added in 1.1** — single-use invite links (#689)

> **Changed in 1.2** — a shareable link can no longer grant `admin` and always expires (#1727)

A shareable link works for anyone who holds it, wherever it ends up being pasted, so it cannot make someone a group admin (which would make them an admin of every board in the group and its subgroups) and it cannot live forever. An [emailed invite](#emailing-an-invite-link) cannot grant admin either, since a forwarded or misdirected email would do the same. To make someone an admin, change their role after they join. Upgrading to 1.2 revokes unused shareable links that had the `admin` role and gives unused links with no expiry an expiry 7 days after the upgrade. An emailed invite with the `admin` role sent before the upgrade stops working (it answers like a revoked link); send a new one as a member.

Anyone with the link joins with the role assigned to that link. *(1.2.2+)* Someone who is already an admin of a group above this one cannot join with a link, because its role would be lower than the one they have here; they don't need to, since they are already an admin of this group. Expired links show a visual indicator and can't be used to join. Used single-use links display a status badge and consumed-at timestamp in the invite links list. Each link can be revoked independently — existing members are not affected.

> **Added in 1.2**

A link only works while the person who created it is an active user and still an admin of the group (or of a parent group). If the creator is deactivated, a site admin deactivating their account revokes all of their active, unused group invite links at once (consumed single-use links are left alone, so they keep showing as used), and they disappear from the group's invite panel in real time. If the creator is instead demoted or removed from the group, the link stops working at the next preview or join, and it is revoked so it drops off the active list and frees its slot toward the 5-link cap (links that lapsed before this fix are cleaned up by an upgrade migration). In both cases the link answers like any revoked link (`404 Not found`); the response does not say why.

**How it works:**

- **Unauthenticated visitors** see a full authentication interface: a **Create an account** button (primary), a **Sign in** option, and social login buttons (Google / GitHub / GitLab) where configured. *(1.2+)* When the link can't create an account on this instance, they see a sign-in-only view instead, with no **Create an account** option — see [New users on invite-only instances](#new-users-on-invite-only-instances). After authenticating, the invite is accepted automatically and they land on the group page with a confirmation banner.
- **Authenticated users** see a single **Join &lt;group name&gt;** button and are redirected to the group page right after joining. If already a member, they're silently redirected without re-joining.
- **Invalid or expired links** show a countdown timer and auto-redirect to the dashboard after 5 seconds — no manual action needed.

!!! tip
    Use invite links to onboard external collaborators without needing to know their username in advance. Create separate links for different roles (e.g. one `member` link for the team and one `viewer` link for stakeholders).

### Emailing an invite link

> **Added in 1.2** (#731)

Group admins can have Visiban email an invite straight to someone's address. In the group's **Invite links** panel, type the address under **Invite by email**, pick a role (Member, Collaborator or Viewer; never Admin), and select **Send invite** (the same action is available through `POST /api/v1/groups/{id}/invite-links/send/`; see the [Groups API](../api/groups.md)). The section only appears when sending is possible. Visiban creates a **single-use** link for that one person (role of your choice, expiring in 7 days; the API accepts 1–30, never "never") and emails it from the instance's own sender address. The email is plain text and names the group, the join link, and the expiry date; there is no custom message.

- Emailed links carry an **Emailed** badge in the panel, never show a copyable link (the token exists only in the email), and are returned by `GET /api/v1/groups/{id}/invite-links/` with `delivery: "email"`, can be revoked like any other link, and **don't count against the 5 shareable links**. A group can have up to 50 pending emailed links.
- The address itself is **not stored**. *(1.2+)* Visiban keeps only a keyed fingerprint of it, so the link works only for an account with that address. Someone signed in with a different account is told *"This invite was sent to a different email address…"* and the link stays unused. Shareable links are not tied to anyone. See [Site admins](../administration/site-admins.md) for which addresses count.
- The endpoint returns the same `202` response (`{"detail": "Invite sent", "sent_to": ...}`) whether the address belongs to an existing member, someone with an account, or nobody yet — it never reveals which addresses have accounts. The raw token is never returned; it exists only in the email.
- If the mail server rejects the message, the endpoint returns `502` with a sanitized error `code` and revokes the link automatically, so nothing is left dangling.
- Sending is rate-limited: 10 per hour per admin, 30 per day per group, 200 per day across the instance. Sends that are refused or that the mail server rejects don't count.
- Whether sending is possible is published as `invite_email_available` on the public `GET /api/v1/auth/site-config/` endpoint: it is `true` only when outbound email is configured (see [Configuration](../administration/configuration.md)), `INVITE_EMAIL_ENABLED` is not `false`, and the instance is not a demo. When the feature is switched off the endpoint returns `403` with `code: "invite_email_disabled"`.

!!! note
    Following the emailed link does **not** verify the recipient's email address. If they create a new account from it, registration still follows the instance's normal email-verification setting. *(1.2+)* With `EMAIL_VERIFICATION=mandatory`, the new account joins the group when the invited address is verified, not at sign-up; see [Site Admins](../administration/site-admins.md).

### New users on invite-only instances

> **Added in 1.2**

On an instance whose registration mode is **Invite-only**, an invite **emailed by a site admin** also lets a newcomer create an account: they select **Create an account** (or an OAuth provider) on the join page, and the new account is added to the group with the invite's role. With `EMAIL_VERIFICATION=mandatory` and the invited address not yet verified, the account is added, and the invite used up, when that address is confirmed instead (see [Site Admins](../administration/site-admins.md)). Registering uses up (or, until confirmation, holds) the invite, so it creates one account (for OAuth sign-up this is best-effort, as it is for site invites: two simultaneous OAuth sign-ups with one link could both create an account, but only one joins the group). *(1.2+)* The sign-up address (or the address the OAuth provider reports) must be the one the invite was sent to; a different address is refused and the invite stays unused. The invite stops creating accounts if the person who sent it is deactivated, is no longer a site admin, or is no longer an admin of the group, or if email invites are turned off (`INVITE_EMAIL_ENABLED=false`); revoke it in the panel to stop it sooner.

Only site admins' emailed invites do this — admitting new people to an invite-only instance stays a site-admin decision, since any user can create a group and become its admin. An emailed invite from a group admin who is not a site admin, and any **shareable** link from the panel (single-use or not), still only work for people who already have an account. A newcomer who tries one is told: *"This invite link can't be used to create an account on this site. Ask a site admin for an invite."*

> **Added in 1.2**

The join page now says so up front. When the link can't create an account — a shareable link or a non-site-admin's invite on an invite-only instance, an invite whose sender no longer qualifies, email invites turned off, or any link on a **Closed** instance — a signed-out visitor sees *"This invite link can't be used to create a new account. Sign in with an existing account to join."* with only a **Sign in** button (plus any OAuth buttons, which sign in an existing account; a new OAuth sign-up from such a link is still refused), and no **Create an account** option. The page deliberately doesn't say which of these reasons applies. Visitors who are already signed in are unaffected and join automatically. The check is a hint, not a guarantee: the server still decides at sign-up time, so a link can stop qualifying between the page loading and the form being submitted.

The **Invite by email** section shows which case applies. A site admin on an invite-only instance sees: *"New people can join this site only from invites you email, not from a shareable link."* Everyone else on an invite-only instance, and everyone on a **Closed** instance (where no invite creates an account), sees the warning: *"New users can't sign up on this site. Only people who already have an account can join from this invite."*

## Moving boards between groups

Any board can move to a different group or back to personal boards from the **Move board** dialog. Open it with the move icon that appears when you hover over or tab to a board row:

- on the dashboard, **Move to group** on a board in the **Favorite Boards** list or in **My Boards** (your personal boards);
- on a group page, **Move to another group** on a board in the group's **Boards** list.

Only board admins and site admins can move a board, and moving a board into a group also requires being an admin of that group (or of one of its parent groups). Importing or creating a board in a group needs the same group role. *(1.2.2+)* Moving a board out of its group also requires being an admin of a group that stays above the board, or of its top-level group when none does. For example, with **Company > Sales > EMEA**, an admin of Sales can move a board from EMEA to Sales or to another subgroup of Sales, and only an admin of Company can move it to personal or to another top-level group.

> **Added in 1.2**

The dialog lists every group you can see, but groups you can't place boards in are shown disabled, with **Group admins only** next to the name. Their subgroups stay listed, and a parent group opens automatically when a subgroup you can use sits under it. If the board's current group is one you can't place boards in, it is not disabled; it shows **Current group** so you can switch back to it. If you can't place boards in any group, the dialog says so. *(1.2.1+)* If the board is in a group you are not an admin of, **Personal (no group)** and every other group you could otherwise choose are disabled and marked **Current group admins only**, because only an admin of that group can move the board out of it. *(1.2.2+)* An admin of a subgroup can still choose a destination that needs an admin above it; the move is then refused and the dialog shows the reason. On a group page, **+ New board** and **Import** appear only when you can place boards in that group.

**API:** `POST /api/v1/boards/{id}/move-group/` with `{ "group_id": 5 }` or `{ "group_id": null }` for personal.

## Group shared labels

> **Added in 1.0**

Group admins can define a shared label library for the group. New boards created inside it automatically inherit these labels, so your team starts with a consistent tagging vocabulary without manual setup.

Manage labels from the **Settings** tab on the group detail page.

**Watch out:** inheritance is a one-time copy at board-creation time, not a live link. Renaming, recoloring, or deleting a group label only changes the group's shared library and future boards — boards that already inherited the label keep their own independent copy, unaffected by later edits or deletion.

**API:** `GET/POST /api/v1/groups/{id}/labels/`, `PATCH/DELETE /api/v1/groups/{id}/labels/{label_id}/`

## Group board defaults

Group admins can configure defaults for new boards created in the group. The default member role is deprecated and has no effect. Allowed priorities is copied onto new boards but not enforced.

| Setting | Description |
|---|---|
| **Default member role** | **Deprecated (#1430).** Saved for API compatibility but has no effect: group members get their group role on every group board. Values: `admin`, `member`, `collaborator`, `viewer`; defaults to `member`. |
| **Allowed priorities** | Copied onto new boards created in the group. **Not yet enforced** — cards can still use any priority. An empty list `[]` (default) means all priorities. |

Board defaults are configured from the **Settings** tab on the group detail page.

**API:** `PATCH /api/v1/groups/{id}/board-defaults/`

## Transferring group ownership

Only the **current owner** of a group can transfer ownership, and only to an existing group **admin** whose account is active *(1.2.2+)*. Confirm the transfer by typing the group name exactly as shown.

After transfer, the previous owner becomes a regular admin — not removed from the group.

If the owner has left or been deactivated, a superuser can transfer the group from the Django admin; see [Transferring a group's ownership](../administration/django-admin.md#transferring-a-groups-ownership).

**API:** `POST /api/v1/groups/{id}/transfer-ownership/` with `{ "new_owner_id": 42, "confirmation": "Group Name" }`

## Starring groups

The star button (☆/★) in the group detail page header lets you mark frequently-visited groups as favorites. Starred groups appear in a **Favorite Groups** section at the top of the sidebar for quick access. The star updates optimistically and rolls back on failure.

## Live board list

> **Added in 1.1**

The group detail page auto-refreshes its board list over WebSocket. Boards created, renamed, deleted, or moved into or out of the group appear and disappear in real time — no page refresh needed.

The group page subscribes to a per-group WebSocket channel (`ws/groups/<group_id>/`) that emits the following events:

| Event | Description |
|---|---|
| `board.created` | A new board was created in this group, or a board was moved into it (with move-group, by changing the board's `group` with `PATCH`/`PUT`, or by changing its group in the Django admin) |
| `board.updated` | A board was renamed or its settings changed |
| `board.deleted` | A board was deleted or moved out of this group |

A **Live / Reconnecting… / Failed** connection status indicator in the group page header mirrors the board-view indicator — it reflects the same five states and uses the same `ConnectionStatus` component. The "Refresh board" button in the popover re-fetches the board list from the API.

## Dashboard

The persistent, collapsible left sidebar is the primary way to navigate between groups and boards — it shows the full group/board hierarchy and remembers each item's collapsed or expanded state across sessions.

The **+ New board** and **+ New group** buttons in the sidebar footer open their respective creation dialogs immediately — no navigation required.

### Create Group modal

The **Create Group** modal has two fields:

| Field | Notes |
|---|---|
| **Name** | Required. The group's display name. |
| **Description** | Optional. A short summary of the group's purpose. A character counter is shown below the field as you type. |

After creating a group or subgroup, the modal switches to a **post-creation state** where you can add subgroups immediately, without navigating away: type a name, click **+ Add** (or press Enter), and repeat. Each subgroup is created instantly. Click **Done** when finished.

This flow works at every level of the hierarchy — create "Engineering", add "Frontend" and "Backend" as subgroups, and even add sub-subgroups to those, all without leaving the modal.
