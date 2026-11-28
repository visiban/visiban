---
title: "Board Role Permissions"
lastUpdated: false
---

Visiban uses four board-level roles to control what each member can do on a board. Site admins are a separate designation covered at the end of this page.

## The four board roles

| Role | Intended for |
|---|---|
| **Admin** | Board owners and team leads who need full control: structure, members, and all card operations. |
| **Member** | Active contributors who create, edit, move, and delete cards day-to-day. |
| **Collaborator** | External stakeholders or reviewers who participate in discussion (comments, checklists, attachments) but should not create or move cards. |
| **Viewer** | Auditors or read-only observers who need visibility into the board without making any changes. |

## Permission matrix

| Action | Admin | Member | Collaborator | Viewer |
|---|:---:|:---:|:---:|:---:|
| **Board** | | | | |
| View board and cards | ✓ | ✓ | ✓ | ✓ |
| View card movement history | ✓ | ✓ | ✓ | ✓ |
| View archived cards | ✓ | ✓ | ✓ | ✓ |
| Export board (CSV / JSON) | ✓ | ✓ | ✓ | ✓ |
| **Cards** | | | | |
| Create cards | ✓ | ✓ | — | — |
| Edit cards (title, description, priority, due date, weight, labels) | ✓ | ✓ | — | — |
| Assign a card to a board member | ✓ | Mod† | — | — |
| Move cards (drag-and-drop, column / swimlane change) | ✓ | Move† | — | — |
| Archive / restore cards | ✓ | Own† | — | — |
| Delete cards | ✓ | Own† | — | — |
| **Collaboration** | | | | |
| Add comments | ✓ | ✓ | ✓ | — |
| Delete comments | ✓ | Own† | Own | — |
| Add attachments | ✓ | ✓ | ✓ | — |
| Delete attachments | ✓ | Own† | Own | — |
| Add checklist items | ✓ | ✓ | ✓ | — |
| Check / uncheck checklist items | ✓ | ✓ | ✓ | — |
| Delete checklist items | ✓ | ✓ | Own‡ | — |
| **Board structure** | | | | |
| Create / edit / delete columns | ✓ | — | — | — |
| Reorder columns | ✓ | — | — | — |
| Create / edit / delete swimlanes | ✓ | — | — | — |
| Reorder swimlanes | ✓ | — | — | — |
| Create / edit / delete labels | ✓ | — | — | — |
| **Membership** | | | | |
| Invite members | ✓ | — | — | — |
| Change member roles | ✓ | — | — | — |
| Grant / revoke moderator | ✓ | — | — | — |
| Remove members | ✓ | — | — | — |
| Delete board | ✓ (owner only) | — | — | — |

**Own†** Members can only perform this action on content they created (cards they own, comments/attachments they uploaded). Members with the **moderator** entitlement — and admins — can perform it on any content.

**Own‡** Collaborators can only delete checklist items they created. Admins and members (with moderator entitlement) may delete any item. Added in 1.1.

**Mod†** This action requires the **moderator** entitlement or Admin role. Plain members who did not create the card cannot perform it, even on cards assigned to them. See [Moderator entitlement](#moderator-entitlement) below.

**Move†** Members can freely move unassigned cards, cards assigned to themselves, and cards they created. Moving a card that is assigned to another member and that the moving user did not create requires the **moderator** entitlement or Admin role. When blocked, the card snaps back to its original position and an amber toast displays: "Moving a card assigned to another member requires Moderator or Admin access — ask a board admin."

:::note[Card move permission rule]
A Member can always move a card if it is unassigned, assigned to themselves, or if they created the card. The restriction applies only when moving a card that is assigned to a different user and that the member did not create. In that case, Moderator or Admin access is required.
:::

:::note[Viewer boundary enforced since 1.0]
Prior to the 1.0 release, the Viewer role was not fully enforced at the API level — Viewers could post comments, upload attachments, and modify checklist items. This was corrected in [#248](https://gitlab.com/visiban/visiban/-/issues/248): all write operations now return `403 Forbidden` for Viewers.
:::

:::note[Board export default and per-board threshold]
By default, any board member (including Viewers and Collaborators) can export the full CSV or JSON dump. A role that can read every card via the paginated API can already reconstruct the board, so an unrestricted default is consistent. This policy was re-affirmed in [#800](https://gitlab.com/visiban/visiban/-/issues/800). Board admins can restrict exports to a higher minimum role using the `export_min_role` board setting (added in 1.1, [#807](https://gitlab.com/visiban/visiban/-/issues/807)) — set it to `member`, `collaborator`, or any other level; Owners and site admins always bypass the threshold. Every successful export is recorded in the board's export history (added in 1.1, [#806](https://gitlab.com/visiban/visiban/-/issues/806)) and is visible to board admins under **Board Settings → Export History**.
:::

## How to set roles

1. Open the board and click the **Settings** button (gear icon) in the toolbar.
2. Go to the **Members** tab.
3. To add a new member: type their username or email in the invite field, choose a role from the dropdown, and click **Invite**.
4. To change an existing member's role: click the role badge next to their name and select a new role.
5. To remove a member: click the trash icon next to their name.

Only board Admins (and site admins) can perform these actions.

## Moderator entitlement

The **moderator** entitlement lets an admin delegate content-moderation rights to a specific member without granting them full admin access. A moderator can:

- **Assign** cards created by other users to any board member
- **Edit** cards created by other users
- **Delete** cards created by other users
- **Archive and restore** cards created by other users
- **Delete** comments authored by other users

Without the moderator flag, members can only assign and edit cards they created, delete/archive cards they created, and delete comments they authored.

:::note[Assignee dropdown gating]
The assignee field in the card detail panel is disabled for members who do not have moderator (or admin) access and did not create the card. A tooltip explains why the field is locked. If a non-moderator member reaches the assignment API endpoint directly, the server returns `403 Forbidden` with the message: "Assigning cards requires Moderator or Admin access — ask a board admin."
:::

To grant moderator rights, open Board Settings → Members and check the **Moderator** checkbox next to the member's name. Only admins can toggle this setting. The moderator checkbox is only available for members and admins — collaborators and viewers cannot be designated as moderators.

:::note[Moderator is an entitlement, not a role]
Moderator is a boolean flag on the membership, not a fifth role. A member with moderator rights still appears as "Member" in the role dropdown. Demoting a moderator to collaborator or viewer automatically revokes the moderator flag.
:::

## Site admin and content access

Visiban tracks two independent flags on the User model:

| Flag | What it controls |
|---|---|
| `is_site_admin` | Access to the admin panel (`/admin`) and admin API (`/api/v1/admin/*`). Does **not** grant board or group access on its own. |
| `can_access_all_content` | Read/write access to every board and group on the instance, regardless of membership. This is the flag that bypasses board-level role checks. |

When a user with `can_access_all_content` accesses a board, the permission system treats them as a site-level admin role — they can view and modify any board without an explicit membership.

A user who is `is_site_admin=True` but `can_access_all_content=False` can manage the admin panel (users, settings, instance configuration) but **cannot** see boards they are not a member of. This separation lets operators grant admin panel access without granting board omniscience.

:::tip
The `set_site_admin` management command sets **both** flags together for convenience. To manage them independently, use the admin panel. See [Site Admins](/v1.1/administration/site-admins/) for details.
:::
