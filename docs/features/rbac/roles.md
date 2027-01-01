# Check what each role can and can't touch

<a id="roles-permissions"></a>
<a id="board-role-permissions"></a>

Five roles control access at the group, board, and site level; the tables below are the single source of truth. Four of them (Admin, Member, Collaborator, Viewer) are set on a board in **Board Settings → Members**.

**Why it matters:** Getting a role wrong either blocks a contributor from doing their job or gives a reviewer write access they shouldn't have. This page supersedes any other permission table in these docs; if another page's description ever disagrees with this one, this page is correct.

How group membership cascades down to boards is in [Group Inheritance](inheritance.md), and assigning roles is in [Managing Roles](managing.md).

## Role hierarchy

| Role | Scope | Description |
|---|---|---|
| `site_admin` | Site-wide | Computed board/group role with full access to everything |
| `admin` | Group or Board | Manages the group/board: members, structure, settings. |
| `member` | Group or Board | Standard contributor — creates and moves cards. |
| `collaborator` | Group or Board | Can comment on cards, upload attachments, and manage checklist items but cannot create, edit, move, or delete cards. |
| `viewer` | Group or Board | Read-only access to cards and movement history. |

**Yes, but:**

- **`site_admin`:** it is granted when the user has `can_access_all_content` enabled. The separate `is_site_admin` flag protects the *user account* from demotion by anyone but another site admin.

<a id="the-four-board-roles"></a>

## The four board roles

| Role | Intended for |
|---|---|
| **Admin** | Board owners and team leads who need full control: structure, members, and all card operations. |
| **Member** | Active contributors who create, edit, move, and delete cards day-to-day. |
| **Collaborator** | External stakeholders or reviewers who participate in discussion (comments, checklists, attachments) but should not create or move cards. |
| **Viewer** | Auditors or read-only observers who need visibility into the board without making any changes. |

<a id="permission-matrix"></a>

## Permission table

| Right | site_admin | admin | member | collaborator | viewer |
|---|:---:|:---:|:---:|:---:|:---:|
| **Site** | | | | | |
| See all boards & groups | ✓ | — | — | — | — |
| Grant / revoke site admin | ✓ | — | — | — | — |
| **Groups** | | | | | |
| Create top-level group | ✓ | ✓ | ✓ | — | — |
| Create subgroup | ✓ | ✓ *(of parent)* | — | — | — |
| Move group under another group | ✓ | admin of a group above it that is also above the new location, or of its top-level group when it goes to another tree (for a top-level group, admin of the group itself), plus admin of the new parent; site admins (`can_access_all_content`) may always move; owner alone no longer suffices | — | — | — |
| Make a subgroup top-level | ✓ | admin of its current top-level group; site admins (`can_access_all_content`) may always move; owner alone no longer suffices | — | — | — |
| Delete group | ✓ | owner only (a subgroup also needs admin on a group above it, or on its top-level group while it holds boards, 1.3+) | — | — | — |
| Manage group members | ✓ | ✓ | — | — | — |
| View group & boards | ✓ | ✓ | ✓ | ✓ | ✓ |
| **Boards** | | | | | |
| Create board in group | ✓ | ✓ | — | — | — |
| Create personal board | ✓ | ✓ | ✓ | ✓ | ✓ |
| Import board from file (personal) | ✓ | ✓ | ✓ | ✓ | ✓ |
| Import board into a group | ✓ | ✓ | — | — | — |
| Move board into a group | ✓ | ✓ | — | — | — |
| Delete board¶ | ✓ | owner only | — | — | — |
| Create / edit / delete columns | ✓ | ✓ | — | — | — |
| Reorder columns | ✓ | ✓ | — | — | — |
| Create / edit / delete swimlanes | ✓ | ✓ | — | — | — |
| Reorder swimlanes | ✓ | ✓ | — | — | — |
| Create / edit / delete labels | ✓ | ✓ | — | — | — |
| Invite members | ✓ | ✓ | — | — | — |
| Change member roles | ✓ | ✓ | — | — | — |
| Grant / revoke moderator | ✓ | ✓ | — | — | — |
| Remove members | ✓ | ✓ | — | — | — |
| **Cards** | | | | | |
| View cards & movement history | ✓ | ✓ | ✓ | ✓ | ✓ |
| View archived cards | ✓ | ✓ | ✓ | ✓ | ✓ |
| Create card | ✓ | ✓ | ✓ | — | — |
| Edit own card (title, description, priority, due date, weight, labels) | ✓ | ✓ | ✓ | — | — |
| Edit any card | ✓ | ✓ | mod† | — | — |
| Move card (drag-and-drop, column / swimlane change) | ✓ | ✓ | move† | — | — |
| Assign card to member | ✓ | ✓ | mod† | — | — |
| Delete own card | ✓ | ✓ | ✓ | — | — |
| Delete any card | ✓ | ✓ | mod† | — | — |
| Archive / restore own card | ✓ | ✓ | ✓ | — | — |
| Archive / restore any card | ✓ | ✓ | mod† | — | — |
| Link / unlink related cards | ✓ | ✓ | ✓ | — | — |
| **Collaboration** | | | | | |
| Comment on cards | ✓ | ✓ | ✓ | ✓ | — |
| Edit own comment (1.3+) | ✓ | ✓ | ✓ | ✓ | — |
| Delete own comment | ✓ | ✓ | ✓ | ✓ | — |
| Delete any comment | ✓ | ✓ | mod† | — | — |
| Upload attachments | ✓ | ✓ | ✓ | ✓ | — |
| Delete own attachment | ✓ | ✓ | ✓ | ✓ | — |
| Delete any attachment | ✓ | ✓ | mod† | — | — |
| Add checklist items‡ | ✓ | ✓ | ✓ | ✓ | — |
| Edit / check / uncheck own checklist item‡ | ✓ | ✓ | ✓ | ✓ | — |
| Edit / check / uncheck any checklist item‡ | ✓ | ✓ | mod† | — | — |
| Delete own checklist item‡ | ✓ | ✓ | ✓ | ✓ | — |
| Delete any checklist item‡ | ✓ | ✓ | mod† | — | — |
| **Export & Import** | | | | | |
| Export board (CSV / JSON)§ | ✓ | ✓ | ✓ | ✓ | ✓ |
| **Analytics** | | | | | |
| View analytics & summary | ✓ | ✓ | ✓ | ✓ | ✓ |
| Export analytics CSV | ✓ | ✓ | — | — | — |

**¶** Deleting a board is permanent and removes every card on it, including archived cards, so it is limited to the board's **owner** and to users with `can_access_all_content` (the computed `site_admin` role).

- A board admin who is not the owner can manage the board's members, structure and settings but gets `403 Forbidden` on `DELETE /api/v1/boards/{id}/`. This is intentional.
- Group admins and the separate `is_site_admin` account flag don't grant it either, unless the user is also the owner or has `can_access_all_content`.
- The web app matches: the dashboard and the **Danger zone** in Board Settings offer **Delete board** only to the owner or a user with `can_access_all_content`.
- A non-owner board admin still sees the Danger zone, with a note naming the owner instead of a delete button.
- If a delete is refused anyway (for example, ownership changed since the page loaded), the app shows why, keeps Board Settings open, and refreshes your role.

**†** `mod` = only members with the moderator entitlement. Regular members can only perform these actions on content they created. See [Moderator entitlement](#moderator-entitlement) below.

Most card, comment, attachment and checklist actions split into an "own" row (any Member or Collaborator who created the content) and an "any" row (moderator or Admin).

**†** `move` = Members can freely move unassigned cards, cards assigned to themselves, and cards they created. Moving a card assigned to another member that the moving user did not create requires the moderator entitlement or Admin role. When blocked, the card snaps back to its original position and an amber toast displays: "Moving a card assigned to another member requires Moderator or Admin access — ask a board admin."

**‡** The ownership gate on adding, editing, checking/unchecking, and deleting checklist items was added in 1.1.

**§** Every role can export by default — a board admin can raise the minimum required role with the `export_min_role` board setting. See the "Board export default and per-board threshold" note below.

!!! note "Personal boards"
    Any authenticated user can create a personal board regardless of their group-level role. The "Create personal board" row above reflects this — personal boards aren't scoped to a group, so group-level permissions don't apply. The permission table above reflects group-level permissions for all other rows.

!!! note "Viewer boundary"
    Every write to board content, including posting comments, uploading attachments and modifying checklist items, returns `403 Forbidden` for Viewers. Viewers can still save their own [lane view](../../api/board-lane-view.md) and [saved filters](../../api/board-saved-filters.md).

!!! note "Board export default and per-board threshold"
    By default, any board member (including Viewers and Collaborators) can export the full CSV or JSON dump. A role that can already read every card via the paginated API can reconstruct the board, so an unrestricted default is consistent.

    Board admins can restrict exports to a higher minimum role using the `export_min_role` board setting (added in 1.1): set it to `member`, `collaborator`, or any other level. Owners and site admins always bypass the threshold.

    **Scope:** `export_min_role` limits only the export action and its file formats (board CSV/JSON and movement-history exports). It does not change what a member can read through the board, card list, `/api/v1/cards/`, `full`, timeline, or MCP read endpoints; those follow board membership.

    Every successful export is recorded in the board's export history (added in 1.1), visible to board admins under **Board Settings → Export → Export history**.

!!! note "Export analytics CSV is a UI convenience, not an API boundary"
    The analytics CSV is generated client-side from data already returned by the `summary`/`analytics` endpoints, which any board member (including Viewers) can read. Hiding the **Export CSV** button for non-Admins keeps the action consistent with the board-structure permissions above; it is not a data-access restriction, since a Member could already read the same numbers through the API.

## All-content users in the assignee picker

Who can assign a user with all-content access follows the member list each person is shown.

- A site admin can assign them on any board.
- A board admin can assign them once they are on the board: with a direct role, a group role, or as the owner. To assign someone who isn't, add them to the board first.
- Anyone else can assign them when the role listed for them on the board is assignable.
- Someone already assigned to a card, a checklist item or a dimension plan stays assigned when other fields are saved.
- For a reader below admin (member or collaborator), an all-content user whose explicit board row is `viewer` (or is not a recognized role) still shows the role stored on that row and stays out of the assignee picker.
- The API and the MCP tools apply the same rule as the picker.

## Group membership implies board access

<a id="group-membership-board-visibility"></a>

Adding a user to a group, at any role including `viewer`, gives them access to every board in that group and in all of its sub-groups. This is by design: group membership implies board access.

It is more than seeing board names. The user gets their group role on each of those boards, so a `viewer` can read all cards, comments, and movement history, and a `member` can create and move cards.

**Watch out:** a per-board `BoardMembership` row doesn't hide a board from someone who is already in the group. It only changes the role they hold on that one board (for example, a group `member` set to `viewer` on a sensitive board; a group `admin` cannot be set below `admin` on a board). Every other board in the group stays visible to them. To keep a user out of some boards in a group:

- Don't add them to the group (or to any parent group). Give them `BoardMembership` rows on only the boards they need.
- Or move the sensitive boards into a separate group the user isn't in.

Users with `can_access_all_content` see every board regardless of group. See [Group Inheritance](inheritance.md) for the full resolution order and how sub-group visibility works.

<a id="how-to-set-roles"></a>

## How to set board roles

Only board Admins (and site admins) can do this.

1. Open the board and choose **Board settings** in the **Board actions ⋮** menu in the board header (or press ⌘, on macOS, Ctrl+, elsewhere).
2. Go to the **Members** tab.
3. To add a member: type their username or email in the invite field, choose a role, and click **Add N member(s) to board**. When you add several people at once, each add is sent independently: people who are added leave the "To be added" list. Any add that is refused stays in the list with the reason shown next to that person so you can fix the role or remove them.
4. To change a member's role: click the role badge next to their name and select a new one.
5. To remove a member: click the trash icon next to their name.

## Moderator entitlement

The **moderator** entitlement lets a board admin delegate content moderation to a member without granting full admin access. A moderator can act on content other users created:

- **Assign** their cards to any board member
- **Edit** their cards
- **Move** their cards that are assigned to another member
- **Delete** their cards
- **Archive and restore** their cards
- **Delete** their comments, attachments, and checklist items
- **Edit, check, and uncheck** their checklist items

Without the flag, a member can do these only with their own content.

To grant it, open **Board Settings → Members** and check the **Moderator** checkbox next to the member's name. Only admins can toggle it. The checkbox is available only for members and admins; collaborators and viewers can't be designated as moderators.

!!! note "Moderator is an entitlement, not a role"
    Moderator is a boolean flag (`is_moderator`) on the board membership, not a separate role. A member with moderator rights still appears as "Member" in the role dropdown.

    - Demoting a moderator to collaborator or viewer automatically clears the flag.
    - Even if a flagged collaborator or viewer row exists (for example one written through the Django admin), the flag is ignored: moderation rights apply only to members and admins.
    - Promoting such a collaborator or viewer to member or admin through the Members tab (the members API) clears the stale flag unless the same change sets the moderator flag.
    - A role changed directly in the Django admin does not clear it, so check the moderator box there deliberately.

!!! note "Assignee dropdown gating"
    The assignee field in the card detail panel is disabled for members without moderator (or admin) access who didn't create the card. A tooltip explains why it's locked. If a non-moderator member reaches the assignment API endpoint directly, the server returns `403 Forbidden` with the message: "Assigning cards requires Moderator or Admin access — ask a board admin."

<a id="site-admin-and-content-access"></a>

## Site admin and content access

Visiban tracks two flags on the User model, independent for accounts that are not superusers (superuser status implies both):

| Flag | What it controls |
|---|---|
| `is_site_admin` | Access to the admin panel (`/admin`) and admin API (`/api/v1/admin/*`), and protection from demotion |
| `can_access_all_content` | Read/write access to every board and group on the instance, regardless of membership |

Limits and exceptions:

- **`is_site_admin`:** it does **not** grant board or group access on its own.
- **`can_access_all_content`:** this is the flag that bypasses board-level role checks.

When a user with `can_access_all_content` accesses a board, the permission system treats them as a site-level admin role: they can view and modify any board without an explicit membership.

A non-superuser who is `is_site_admin=True` but `can_access_all_content=False` can manage the admin panel (users, settings, instance configuration) but **cannot** see boards they aren't a member of. This separation lets operators grant admin panel access without granting board omniscience.

**Watch out:** manage the two flags together (the `set_site_admin` command does this for you). Separate them only when you have a specific reason.

!!! tip
    The `set_site_admin` management command sets **both** flags together for convenience. To manage them independently (for accounts that are not superusers), use the admin panel.

    *(1.3+)* Only a superuser can grant `can_access_all_content` there; any site admin can revoke it. See [Site Admins](../../administration/site-admins.md) for details.

## Site admin protection

Site admins can't be demoted or removed by anyone but another site admin. A role-change or remove-member call on a group or board that **targets a user with `is_site_admin=True`** returns `403 Forbidden` unless the caller is also a site admin. The refusal applies to a user who already has a membership in that group or board; a user with no membership gets the same response as any other user with no membership.

> **Added in 1.2**

The board **Members** settings follow the same rule, for a board admin who is not a site admin:

- A member with `is_site_admin=True` and a membership on the board (a row with a numeric `id`) shows their role as plain text, with no role dropdown and no remove button. When the member also has all-content access, the row instead shows the **Full access** chip (below) with the stored role line and no dropdown. In that case a visible line, "This membership is managed at the instance level and cannot be removed here", says why there is no **Remove board role** action: the server refuses to change that membership.
- Members who belong through the board's group, and a board owner without a membership, are editable even when their row carries `is_site_admin=True`. That is because the server accepts a role change for a user with no membership on the board, and the first role change creates a board membership for them.
- The lock keys on a membership-backed row plus the site-admin flag, so it does not depend on which readers receive the flag.
- Which readers get the instance-wide roster is unchanged: a reader with `can_access_all_content` already resolves to the `site_admin` board role and gets it, as does a reader with `is_site_admin`.
- From then on that row carries the member's site-admin flag, and if they are a site admin it is locked for that board admin like any other site-admin membership.

The board member list shows the board's own members: direct members, members inherited from the board's group, and the owner.

A site admin (or a user with `can_access_all_content`) viewing the board also sees every user with `can_access_all_content` who has no other role on it, listed with the `site_admin` role in the API.

In the board's **Members** settings, a member with all-content access shows a **Full access** chip (a key icon and the words) instead of a role picker, because a board role cannot change what the member can do.

- Hovering the chip, or reading its description, says: "Full access to all boards. This account's board role doesn't apply."
- This also applies to a member who has all-content access and an explicit board membership, or who is listed through the board's group.
- The panel never shows a role that differs from a member's effective access without saying so.
- Board admins and site admins see this; other members do not see the Members controls.

- If the member has an explicit board membership, a line under their name reads "Board role: Viewer — not in effect while this account has all-content access." (using the stored role). The stored role is kept: it takes effect if the member's all-content access is later revoked.
- A row with no explicit membership shows the chip and no extra line.
- **Remove board role** (only when an explicit membership exists) asks "Remove this board role? Full access is not affected." and deletes only the stored membership; Escape dismisses the prompt.
    - Afterward the member keeps full access.
    - The action is not offered for a site admin whose membership you cannot change (see above).
- Site admins also see a **Manage in Site admin → Users** link on the row, since the all-content setting is changed there, not per board.

The panel keeps the row listed until the board is next re-read; a re-read then lists the member only if you see the all-content roster, or they are also in the board's group or its owner. Their effective access stays full for as long as they have `can_access_all_content`. Anyone on the board can still @mention such a user by typing their username.

In the group **Members** settings, a group admin sees a member with all-content access with a **Full access** chip, whether the row is a direct membership, inherited from a parent group, the owner or yourself.

- A direct, owner or self row also has a line under the name showing the stored role. For a Viewer, Collaborator or Member it reads "Group role: Viewer — not in effect while this account has all-content access".
- On a direct row (owner and self rows have no picker), the role picker is limited to the roles that have an effect: the stored role (which applies again if the access is later revoked) and Admin, so you can promote the member to a group admin from this panel.
- An Admin row reads "Group role: Admin — doesn't limit this account's access, and still counts as a group admin": the role still counts toward the group's admin minimum and ownership transfer, so its role picker stays on a direct row, with all four roles.
- The **Remove** control stays on a direct membership; removing it does not change the member's full access.
- *(1.3+)* A group admin who is not a site admin sees a site admin's direct membership locked, as on the board **Members** settings: no role picker and no **Remove**. The line "This membership is managed at the instance level and cannot be removed here" says why, because the server refuses to change that membership.
- A site admin viewing the group keeps both controls.
- Other members do not see which accounts have all-content access.

See [Managing Roles](managing.md) for how to grant site admin status.
