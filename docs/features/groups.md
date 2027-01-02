# Onboard a team by adding one group

<a id="groups"></a>

Create a group, add people with a role, and they get that role on every board in it and in its subgroups.

Groups organize boards and users into a hierarchy.

- A board belongs to one group, and a group has one parent group.
- Trees go **up to 6 levels deep**. Creating a subgroup, or moving a group, is refused when the result would be deeper.

See [Invite people with a link](group-invites.md), [Group Inheritance](rbac/inheritance.md), [Groups API](../api/groups.md).

## Structure

```
Acme Corp  (top-level group)
├── Engineering
│   ├── Backend Team
│   └── Frontend Team
└── Sales
```

## Membership

Each member has one of four roles:

| Role | What they can do |
|---|---|
| `admin` | Manage members, create subgroups and boards |
| `member` | View boards and subgroups, create personal boards |
| `collaborator` | View boards and comment on cards |
| `viewer` | Read every board in the group |

**Yes, but:**

- A `collaborator` can't create, edit, move, or delete cards.
- A `viewer` sees cards and card history, but can't change cards or manage members.

Membership is **inherited**: a member of "Acme Corp" is also a member of "Engineering" and everything under it. See [Group Inheritance](rbac/inheritance.md).

Rules for the owner:

- Only the owner or a user with access to all content (`can_access_all_content`) can delete a group, confirming by typing its name. Other admins see a note naming the owner in **Group settings → Danger zone**.
- <span class="vb-version" title="Added in 1.3">1.3+</span> To delete a **subgroup**, the owner must also be an admin of a group above it. While the subgroup or a group inside it holds boards, that must be the top-level group, because its boards become personal; you can move the boards to a group above it first. An owner who can't delete it sees a note instead of the button. A top-level group needs only its owner.
- The owner's row in **Group settings → Members** has no role dropdown or Remove button. [Transfer ownership](#transferring-group-ownership) first.
- A refused removal or role change (for example, of the last admin) shows the server's reason.

## Board roles vs group roles

All four roles are valid on groups and boards. Every board in the group inherits a group role.

A board admin can raise or narrow someone's role on one board in **Board settings → Members**, except below `admin` for someone who is an admin through the group. See [Roles & Permissions](rbac/roles.md).

## Group description

A group has an optional short **description**, shown under its name. Admins click it to edit, then press **Enter** (or click outside) to save, or **Escape** to cancel. It is the `description` field in `GET /api/v1/groups/{id}/`, writable with `PUT /api/v1/groups/{id}/` by a group admin.

## The Groups page

<span class="vb-version" title="Added in 1.3">1.3+</span> **All groups** in the navigation drawer opens `/groups`: every group you can see, as one tree.

- **Tree:** each row shows the group's health, boards, members, your role and a star. Names wrap and are never cut off.
    - On a window between 1024 and 1279 pixels wide, the tree leaves out the board and member counts to make room for names; the detail panel beside it still shows them.
    - Collapse a parent with its chevron; what you collapse is remembered on this browser. A collapsed parent says what is wrong below it, for example "1 off track · 4 at risk below" (counting statuses set on those subgroups, not inherited ones).
- **Health shapes:** a solid shape is a status set on that group; a hollow outline of the same shape is a status inherited from a parent. A group with no status shows nothing in the Health column.
- **Admin chip:** a solid chip means you are an admin of that group directly; a dashed chip means the admin right comes from a parent group (or from site-wide access).
- **Navigation only:** a parent you can see only because you belong to one of its subgroups shows its name, muted, with a lock and "Navigation only". Its boards, members and health stay hidden.
- **Search** (<kbd>/</kbd>) matches group names. Each match keeps its parent groups on screen, dimmed, so you can see where it lives.
- **Filters:** All, Starred, I'm admin (shown only if you administer a group), At risk / Off track, Not reviewed 14d+ (groups that set their own status and have not set or confirmed it in 14 days or more), and Empty (no boards and no subgroups). Counts cover the whole tree and combine with search.
- **Detail panel:** selecting a row shows its path, health and review cue, your role and where it comes from, members, boards and subgroups. Selecting does not leave the page; **Open group** does. Group admins also get **New subgroup**, **New board** (where they may place boards) and **Settings**; the members section has a **View all** link to the group page.
- **Add subgroups in place:** on a row you administer, hover or focus it and press its **Add subgroup** button (or press <kbd>N</kbd> on the selected row).
    - An input opens under the group's subgroups: <kbd>Enter</kbd> creates and stays for the next sibling, <kbd>Tab</kbd> indents under the group you just created, <kbd>Esc</kbd> finishes. New rows are tinted and tagged **Created**.
    - At level 6 <kbd>Tab</kbd> is ignored and the row says "Level 6 of 6 · limit". A group cannot be added under a row at level 6.
    - If the server refuses a name, your text stays and the reason shows under the input.
- **Import:** the **Import** button at the top opens the same dialog as on [Home](navigation.md#home), for a board file or a [group export](export-import.md#export-a-group-of-boards), which becomes a new top-level group. It is also **Import board** in the command palette.
- **Keyboard:** see [Keyboard shortcuts](keyboard-shortcuts.md#groups-page).
- **Live updates:** while a group is selected, a rename, a health change, a new subgroup under it, a deletion or a star you make elsewhere shows up without a reload. Changes to groups you have not selected appear the next time the page loads.
- **Command palette:** <kbd>⌘K</kbd> (<kbd>Ctrl+K</kbd>) finds groups too, listed above boards with their path, health and board count. Press <kbd>Tab</kbd> to show only groups.
- **On a phone** (narrower than 640 px) the tree becomes one level at a time.
    - Tap a row to open its detail full screen; tap the **›** at the right of a row to go into its subgroups.
    - A path row (Groups › Acme Corp › Engineering) and the Back button climb up, and where you are is in the address, so your browser's Back button and a shared link work.
    - Choosing a subgroup inside a group's detail opens it at its own level, and from a group's detail the Back button steps back exactly as your browser's Back does, while from a list it goes up one level.
    - The wide layout reads the same address (`?group=` is the selected group, else `?in=`) and writes `?group=` when you pick a row, so resizing between phone and wide keeps your place.
    - Search looks across every level and shows where each match lives.
    - The bar at the bottom starts a **New group** at the top level, or **New subgroup in** the group you are in if you administer it.
    - **Import** sits beside the page title at the top level only.
    - Rows are 56 px tall and every control is at least 44 px.
- **Read-only view:** if you administer no group, a banner says what is missing (creating subgroups, placing boards and moving groups need a group admin) and links to a group page where you can see its admins. There is no I'm admin filter, no Admin chip and no subgroup, board or settings action. **New group** stays: any signed-in user can start a top-level group.
- **First run, loading and errors:** with no groups, the page explains what groups are and offers **Create your first group** and **Import**.

    While loading, placeholder rows keep the tree's columns so nothing jumps. If the load fails you get **Retry** and **Back to Home**, never the empty state. A search with no match offers **Clear search**, and group admins also get **Create**.

## The group page and Group settings

<span class="vb-version" title="Added in 1.3">1.3+</span>

The group page uses the same Overview layout as [Home](navigation.md#home). The header has the breadcrumb **Home / ancestors / the group**, the group name as page title, and **Import** and **New board** for anyone who can place boards in the group. Below it:

- the name (admins click it or the pencil to rename), health status, star, and description
- "N members · N boards · N subgroups" and the live connection status
- **Invite** and **Group settings** (admins only; in the **Group actions ⋮** menu on a phone)
- **Group actions ⋮** (the only menu a plain member sees on desktop), with **Export group**: every member can [export the group's boards as one file](export-import.md#export-a-group-of-boards)
- **Boards**, with **Show subgroup boards**; each row shows name, description, card count, and health status
- **Subgroups**, as cards with board and member counts and the "Not reviewed in N days" cue, plus **+ New subgroup** for admins
- **Members**, a side column (below the content on a phone) that everyone in the group sees, with role chips; admins get **Manage**

A board row's **⋯** menu holds **Move to another group** (group admins) and **Delete** (the board's owner, or a user with all-content access). An owner who is not a group admin sees only **Delete**.

**Group settings** is in the header and at `/groups/{id}?tab=settings`, with **Find a setting** above six sections: **Members**, **Invite links**, **Health status review**, **Board defaults**, **Shared labels**, and **Danger zone**. Each has its own address, such as `?tab=settings&section=danger-zone`. Non-admins who open one see the group page.

Group admins also get page tabs: **Overview** (the content above), **Access**, **History** and **Settings**, each at its own address (`?tab=access`, `?tab=history`, `?tab=settings`).

- The header (name, health status, star, **Invite**, **Group settings**) and the tab strip are the same on all four tabs, so the strip does not move when you switch. The description and the member and board counts appear on Overview below the strip.
- Switch back from Settings with the **Overview** tab.
- A navigation-only group has neither Access nor History, so its admins see a strip with just **Overview** and **Settings**; switch back from Settings with **Overview** there too.
- Members who are not admins see only the Overview.

### History

**History** (`/groups/{id}?tab=history`, group admins only) lists two kinds of entries, newest first: a **move** of this group (or of a group moved into or out of it) and a **role change** of a member.

A move entry records who moved it and when, the old and new parent, how many groups and boards moved, and, when the move confirmation supplied them, the counts of access lost, gained and changed and the card-assignment choice. **All**, **Moves** and **Access changes** filter the list.

An open History tab picks up a new entry without a reload. After a move or a member change (a join, an invite or confirmation grant, an ownership transfer, a removal or a role change), the **Subgroups below** list on the parent's Access tab shows each subgroup's updated **Custom (+N direct)** count:

- After a member change, that covers the parent of the group whose membership changed and the parent of each subgroup below it whose count changed.
- After a move, it covers the old and the new parent, the moved group itself, and every group further down the moved subtree that has subgroups of its own (up to 500 groups per move).


Entries can't be edited or deleted. They are deleted with the group and are never included in an import or export. A group you can't see, whether a parent or the group that was moved into or out of this one, is shown as "a group you can't see", never by name.

**Undo a move.** For 10 seconds after a move, the person who made it can undo it from the group's newest History entry, which shows **Undo · Ns** with the seconds left. Only that person sees it, only while it is still the group's latest move, and only when they could also move the group back; otherwise, and for other admins, the entry has no Undo.

An undo is a new move: it is checked against your rights and the move rules again and adds its own History entry. It also gives back cards the move unassigned (**Unassign these cards now**) to their previous assignee when that person can be assigned on the board again, the card is not archived, and nobody has assigned it since.

- Each restored card is an ordinary assignment: it shows in the card's activity and updates open boards, but the assignee is not notified, because a large move never sends a notification per card.
- The undo's History entry shows how many cards were restored; cards that were skipped are not counted.
- Share and invite links a move revoked stay revoked.

An undo is itself the group's latest move, so the same person can undo it in turn within its own 10 seconds, with every check run again. The second undo moves the group back, but it does not take back cards the first undo restored; anyone who loses access shows up in Needs reassignment.

After the 10 seconds the entry offers **Move back…** instead, to the person who can move the group: it opens the move confirmation with the old parent already chosen. When the old parent is one you can't see, or no longer exists, the entry offers no **Move back…**; use **Move to…** instead. Putting the group back is an ordinary move, checked like any other, with its own History entry.

**Yes, but:** if you can see a group only because you belong to one of its subgroups, you get its name and nothing else: no counts, health status, or members.

## Ancestor breadcrumb chain

For a subgroup, the breadcrumb links every ancestor from the root to the parent. The same list is the `ancestors` array in `GET /api/v1/groups/{id}/`.

## Boards inside groups

All group members, including viewers, can see its boards; see [Group membership implies board access](rbac/roles.md#group-membership-board-visibility). Group admins create boards from the group page, or **import** a JSON or CSV export into the group.

<a id="move-a-group"></a>
## Move a group

<span class="vb-version" title="Added in 1.3">1.3+</span>

On the Groups page, select a group and press `M`, or choose **Move…** in its detail panel (on a phone, in the group's detail screen). You can move a group if you are an admin of a group above it, or of the group itself when it is at the top level, or a site admin. As an admin of a group above it, you can move it anywhere inside that group; to move it out of its whole tree, or to the top level, you must be an admin of its top-level group.

**Move to…** shows the group tree with a **Top level** option. Groups you can't pick say why: "Not an admin here", "Inside the moving group", "Already its parent", "Can't move into itself", "Parent group admins only: Acme" (the move would take it out of a group whose admins decide, and names that group) or "Would exceed 6 levels". **Top level** says so too when only the admins of the top-level group can choose it. Pick one and choose **Review move**.

The confirmation shows:

- **Now** and **After**: the group's path before and after.
- A line saying the group moves with its subgroups, that nothing is deleted, and that the move can be undone. If you would not be allowed to move the group back from its new place, it says that you can't undo the move and names the group whose admins can move it back. The title names the new parent: Move “Infrastructure” to Backend?
- **Moves with it**: its boards, the number of groups including this one, and its direct members. Direct (custom) access travels with the group; only access inherited from the parent chain changes. Subgroups can't be restricted, so to isolate a group, move it.
- **Inherited access will change**: how many people lose access ("they only had it through" the old parent), gain it ("through" the new parent), change role, or stay the same.
    - **See who** on any of those rows lists the people, up to eight names and "and N more".
    - For a site admin, people with all-content access are not counted: no move changes what they can reach. Everyone else sees everyone counted by the role the member lists show.
    - Someone whose direct role is now below an admin role they inherit counts as a role change: they get the higher role.
    - When the move would revoke invite or share links, it says how many; undo doesn't restore them.
- **Cards assigned to people who lose access**: **Keep assignments and flag them** (the default) leaves them assigned and listed in Needs reassignment; **Unassign these cards now** unassigns them, with an entry in each card's activity and no notification.
    - One move can unassign at most 500 cards. The count shown follows what you can see.
    - The dialog shows the limit as a note when the count it shows is above it, and does not block **Move group** on that comparison: the server decides.
    - A move over the limit is refused with the reason shown in the dialog and nothing changed. You can then choose **Keep assignments and flag them**.
- A warning when subgroups would land on level 6 and so can't have subgroups of their own.

The numbers are a preview. **Move group** checks everything again at the moment of the move, and the History entry records what actually happened. After **Keep assignments and flag them**, its card count is the cards whose assignee could be assigned before the move and can't after it, going by each board's member list, which can include cards that were not newly flagged.

After the move, if you could also move the group back, a toast offers **Undo** for 10 seconds, and ⌘Z (Ctrl+Z on Windows and Linux) does the same while the toast is showing, unless you are typing in a field, where the field's own undo wins. See [History](#history) for what an undo restores. If a move to **Top level** ends your own access to the group, it leaves your group list and a toast says so instead.

**Organize mode.** On a wide screen, people who can move at least one group see **Organize** next to the filters. A banner above the tree says "Organize mode · you can create, move and restructure groups you administer". It adds a grip to each group you can move.

1. Hold the grip for 250 ms to lift the group (a plain click does nothing, and the grip's tooltip says "Hold to move").
2. Drag it onto its new parent.
3. Drop. This opens the same confirmation as **Move…**, so nothing moves until you choose **Move group**.

While you drag:

- Groups you can't drop on say why, and the row under the pointer reads "Drop to move here".
- A collapsed group opens after you hover over it for 600 ms.
- The banner changes to "Moving “Name” (N levels with its subgroups) · Esc cancels", and the dragged name shows "+ N levels of subgroups" when subgroups travel with it.
- A dashed zone reading "Drop here to make it a top-level group" appears above the tree.

Esc cancels. Choose **Organize** again to hide the grips. On a phone, use **Move…** in the group's detail screen, which opens the picker as a bottom sheet.

## Subgroups

Group admins create subgroups, and access is inherited down to 6 levels. Older trees that are already deeper are left as they are.

**Show subgroup boards** lists the boards of all subgroups. *(1.3+)*

- Boards load 50 at a time, oldest first, under "Showing N of M subgroup boards". **Load more** keeps what is shown if a page fails, and offers **Retry**.
- "M" excludes boards already in the group's own list.
- A live change refreshes up to the first four loaded pages.

**Yes, but:** boards beyond those four pages can show stale details, or stay listed after deletion, until you reload or turn the toggle off and on.

<a id="invite-links"></a>
<a id="emailing-an-invite-link"></a>
<a id="new-users-on-invite-only-instances"></a>

## Invite people with a link

Group admins share or email links that add people with a set role. See [Invite people to a group with a link](group-invites.md).

## Moving boards between groups

Use the move icon that appears when you hover over or tab to a board row to open **Move board**:

- on Home, **Move to group** in a row's **...** menu under **All boards** (see [Home](navigation.md#home))
- on a group page, **Move to another group** in the **Boards** list

You can also move a board back to your personal boards.

**Who can:** only board admins and site admins. Moving, importing, or creating a board in a group also needs group admin on that group or a parent group. Moving a board out of its group (to personal, or to another group) needs group admin on the group it is leaving too. When that group is a subgroup, the admin role must be on a group that stays above the board, or on the top-level group when none does.

<span class="vb-version" title="Added in 1.2">1.2+</span>

The dialog lists every group you can see. Groups you can't place boards in are disabled and marked **Group admins only**, while their usable subgroups stay reachable.

A current group you can't use shows **Current group**, so you can switch back. If you can't use any group, the dialog says so.

<span class="vb-version" title="Added in 1.3">1.3+</span> If the board is in a group you are not an admin of, **Personal (no group)** and every other group are disabled and marked **Current group admins only**, because only an admin of that group can move the board out of it.

If the board is in a subgroup, you can move it anywhere inside a group you administer. Unless you are an admin of the top-level group, **Personal (no group)** and the groups outside are marked **Parent group admins only**, and the dialog names the top-level group.

If moving a board to Personal ends your own access to it, the board leaves your lists and a message says so.

**New board** and **Import** appear on a group page only if you can place boards there.

**API:** `POST /api/v1/boards/{id}/move-group/` with `{ "group_id": 5 }`, or `{ "group_id": null }` for personal.

## Group shared labels

Admins keep a shared label library in **Group settings → Shared labels**, and new boards in the group start with these labels. Each color is a preset swatch or a [custom color](board-states.md#custom-colors).

**Watch out:** labels are copied once, when a board is created. Renaming, recoloring, or deleting a group label doesn't change existing boards.

**API:** `GET/POST /api/v1/groups/{id}/labels/`, `PATCH/DELETE /api/v1/groups/{id}/labels/{label_id}/`

## Group board defaults

Defaults for new boards are in **Group settings → Board defaults**. Both remaining API fields are deprecated:

| Setting | Description |
|---|---|
| **Default member role** | **Deprecated.** Has no effect |
| **Allowed priorities** | **Deprecated.** Copied to new boards, not enforced |

**Yes, but:**

- **Default member role** is saved for API compatibility only; members get their group role on every group board. Values: `admin`, `member`, `collaborator`, `viewer`; default `member`.
- **Allowed priorities** doesn't limit cards. It is kept for API compatibility until a future major release, and an empty list `[]` (default) means all priorities. *(1.3+)* The page no longer shows it.

**API:** `PATCH /api/v1/groups/{id}/board-defaults/`

## Transferring group ownership

Only the **current owner** can transfer ownership. Open **Group settings → Danger zone → Transfer ownership** and type the group name exactly. The previous owner stays an admin.

The new owner must have an active account and be an **admin** of this group. The list offers only those people.

*(1.3+)* On a subgroup, the list includes admins of a parent group. Someone with no direct role on the subgroup is shown with the group the role comes from, for example "Ana (admin from Engineering)". Someone with a lower direct role there reads "admin from a parent group". The transfer also adds that person to the subgroup directly as an admin. If they already have a lower direct role there, it becomes Admin.

**Watch out:** the direct admin role stays. Removing the person from the parent group later doesn't remove them from the subgroup.

If the owner has left or been deactivated, a superuser can [transfer it in the Django admin](../administration/django-admin.md#transferring-a-groups-ownership).

**API:** `POST /api/v1/groups/{id}/transfer-ownership/` with `{ "new_owner_id": 42, "confirmation": "Group Name" }`

## Starring groups

The star (☆/★) in the group header marks a favorite. It updates at once and rolls back on failure. The navigation drawer's **Starred** section lists boards only (1.3+), not groups.

## Live board list

<span class="vb-version" title="Added in 1.1">1.1+</span>

The group page's board list updates in real time over `ws/groups/<group_id>/`:

| Event | Description |
|---|---|
| `board.created` | A board was created in or moved into this group |
| `board.updated` | A board was renamed or its settings changed |
| `board.deleted` | A board was deleted or moved out |

The header's connection indicator has the same [five states](realtime.md#connection-status) as a board's, except that it keeps **Reconnecting…** while retrying. It has no **Refresh board** action; lists are re-read on reconnect. The [group channel reference](../api/websocket-group-channel.md#group-channel-since-11) lists every event.

## Dashboard

The navigation drawer (header menu button or `[`) shows your groups as a tree with board counts, alongside starred and personal boards (1.3+; see [Navigation](navigation.md)). Create boards and groups from [Home](navigation.md#home) and the group page.

### New group dialog

| Field | Notes |
|---|---|
| **Name** | Required |
| **Description** | Optional, with a character counter |
| **Parent group** | A searchable tree with a **Top level** option. |

**Yes, but:**

- **Parent group:**
    - It starts on the group you selected yourself, by click or keyboard (or on Top level when you have not chosen one or cannot add under it).
    - A group you cannot pick says why: **Not an admin here** (creating a subgroup needs admin on the parent), or **Would exceed 6 levels** (a parent at level 6 has no room).
    - A path preview and a level pill ("Level 4 of 6") follow your choice. The server checks both rules again when you create.

After you create a group or subgroup, the modal stays open for subgroups: type a name and click **+ Add** (or press Enter) to create each at once, at any depth, then click **Done**.
