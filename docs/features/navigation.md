# Get around with the header and the navigation drawer

<a id="navigation"></a>

> **Changed in 1.3**: the persistent left sidebar (and its collapsed icon rail) is gone. Every signed-in page has one header, and navigation opens on demand in a drawer (#2473).

Every signed-in page shares one header. Its menu button opens the **navigation drawer**, which lists your boards and groups; the drawer closes again when you pick a destination.

**Why it matters:** the board gets the full width of the screen, and the same header works the same way on every page, from a phone to a wide monitor.

**How it works:** click the menu button at the left of the header, or press `[` anywhere, to open the drawer. On a board, click the board name in the header to switch boards without opening the drawer.

**Yes, but:** the drawer does not stay open. There is no pinned or collapsed sidebar option.

## The header

Left to right:

1. **Menu button**: the menu icon and the Visiban logo. Opens the navigation drawer (`[`).
2. **Breadcrumb**: always starts at **Home**, then the group (on a board in a group), then the page. The last item is the page title. On a board, the title is a button that opens the [board switcher](#switch-boards).
3. **Star and status** on board pages, beside the title.
4. **Search**: opens the command palette (`⌘K` on macOS, `Ctrl K` on Windows and Linux). On a board it reads "Search cards, people, labels, fields"; everywhere else it reads "Search boards and groups", because off a board the palette finds boards, groups and actions.

    *(1.3+)* Group results are listed above boards, with each group's path, health and board count; press <kbd>Tab</kbd> to show only groups. Groups you see only for navigation are not listed.
5. The page's **primary action**, where a page has one.
6. **Notifications** and your **account menu**.

On a phone (below 640 px) the header shows the menu button, the page title, a search icon, notifications and your account menu.

On a board (below 600 px) it is two lines: the menu button, the board name, search and **Board actions** on the first; star, status, Live, notifications and **Activity** on the second. There your account (Help & docs, theme and Sign out) is in the [navigation drawer](#the-navigation-drawer); <kbd>G</kbd> then <kbd>U</kbd> opens the drawer there.

Every control is at least 44 px. <span class="vb-version" title="Added in 1.3">1.3+</span>

Public join, share, and account-recovery pages work at any screen size.

## The navigation drawer

The drawer slides in from the left over the page, 300 px wide. It lists:

- **Home**.
- **Starred**: boards you have starred, each with its status dot.
- **Groups**: your groups as a tree, each with how many boards it holds.
- **Personal boards**: boards that are not in a group you can see, with status dots.
- At the bottom: **Site admin** (site admins only) and **Settings**.

A section with nothing in it is hidden. While your boards load, the sections show placeholder rows.

To close the drawer, press `Escape`, press `[` again, click the X, or click outside it. Focus goes back to the menu button.

### Downstream boards

*(New in 1.3, #2643.)* When cards on one board have [child cards](child-cards.md) on another, the parent's board is **upstream** and the child's board is **downstream**. Visiban works this out from the card links each time; there is nothing to set up and no folder to maintain.

- A board that feeds other boards gets a small toggle after its name with an arrow icon and the number of boards it feeds. Select it to list them under the board, with the caption "Feeds N boards, from card links". The list starts closed, and this browser remembers which lists you opened.
- Each downstream board shows its home group (or **Personal**) when that differs from the upstream board's group. Only direct downstream boards are listed: in a chain A, B, C, B is under A and C is under B.
- The first five are listed, then **Show all N**.
- A downstream board still appears in its own group, and group board counts do not change. Starred stays a flat list with no toggles.
- In **Groups** the drawer lists groups, not their boards; a board that feeds other boards is listed under its group so its toggle has a row.
- A link counts while at least one parent card that is not archived has a child card, also not archived, on the other board. Moving cards to a done column does not end it; archiving or unlinking the last such pair does.
- **You only see boards you can open.** A board you cannot open adds nothing: no row, name or count, and a board whose downstream boards are all hidden from you shows no toggle. This is filtered on the server.
- The pairs load with the rest of the navigation data and are read again when the drawer opens, at most every 30 seconds; the board switcher uses what is already loaded and never refetches.
- *(1.3+)* While the drawer is open and the browser tab is visible, the pairs are read again every 30 seconds, so a link added or removed elsewhere shows up within about 30 seconds.
    - A new downstream board slides into place, marked **Added now** for 10 seconds, and the count updates.
    - A removed one leaves the list; if it had keyboard focus, focus moves to the upstream board's toggle.
    - When the last one goes, the toggle goes too and focus moves to the board (under **Groups**, where the board's row also leaves, to its group).
- *(1.3+, #2871.)* When a link names a board that someone else created or shared with you after the page loaded, the board list is read again and the row appears. A new board that no link names still does not appear until you reload.
- *(1.3+, #2871.)* If you close the drawer and reopen it within 30 seconds, nothing is read on open, and what the next read brings is not marked **Added now**, because it may have changed while the drawer was closed.
- *(1.3+, #2871.)* A read of the links that gets no answer for 25 seconds is given up. The drawer keeps the links it has and tries again; on the first load it says the links could not be loaded and offers **Retry**.
- **Limitation:** the drawer lists groups, not every board, so a board gets a row under its group only when it feeds other boards; boards that feed nothing are reached through their group, the [Groups page](groups.md#the-groups-page), or the switcher.
- The drawer opens right away; the toggles appear when the links arrive. If they fail to load, one notice with **Retry** appears and everything else works as usual.

## Home

Home (`/`) is a status page, not just a list of boards *(new in 1.3)*. The header shows **Home**; the page greets you ("Good morning, Jane") and sums up your workspace: how many boards across how many groups, how many boards are at risk, and how many cards are stale or blocked across your boards.

The at-risk clause is left out when no board is at risk. Under it, one line says when the stale and blocked counts were worked out ("Stale and blocked counts as of 10:42 AM."), in your time zone and time format, with the date first if it was not today *(1.3+)*.

**Stale and blocked counts are live on every board** *(1.3+)*. Home counts them when it loads, whether or not the board has [auto health](health-status.md) on:

- A card is **stale** when it has sat in its column past that column's threshold, counted from when it entered the column (or from its release, for a card released from planned, if that is later), the same rule that marks the card stale on the board.
- A card is **blocked** when it is blocked by hand or by a blocking card on the same board.
- Cards in done columns and archived cards never count, and a card [waiting until a date](blocked-cards.md#waiting-until) is left out until that date unless a blocking card blocks it.

Reload the page, or use **Retry**, to count again. The counts are not a weekly total. Home counts the boards on its first page of results (up to 50).

The board status (On track, At risk, Off track) is still the one auto health calculates once a day, or the one set by hand. A board can therefore show "On track" next to a blocked card that turned up today. If the counts cannot be loaded, the boards still list, the rows say "Stale, blocked: couldn't load", and **Retry** beside the line at the top tries again.

- **Jump back in** shows the last three boards you opened *on this device*, with the group (or "Personal"), the status, a column bar, the card count, stale and blocked counts, and when you opened it. Where a status was set by hand or inherited from a group, the tile says so after the counts *(1.3+, #3028)*. It is stored in this browser only, so it is empty on a new device, and the section is hidden when it has nothing to show.
- **My cards** *(1.3+)* lists the open cards assigned to you on every board you can open, so you can find your work without opening each board. Cards that are archived or in a done column are left out.
    - Each row shows the card's title, its due date (in red when it is overdue), **Blocked** when it is blocked, and **Overdue** or **Stale** when they apply, and the board and column it is in. An overdue card shows **Overdue** only, even if it is also stale. Select a row to open the card on its board.
    - The soonest due cards come first, then cards without a due date, longest in their column first.
    - The list shows five rows (three on a phone or tablet); **Show all N** expands it to at most 50, and the heading counts every open card assigned to you. With none, the section says so.
    - It is not shown on first run, while Home itself could not load, and it does not update live: reload Home to refresh it.
    - On a board, the **My cards** [quick filter](filter-reference.md#filtering) does the same for that one board.
- **My checks** *(1.3+, #3497)* lists the open checks you own on every board you can open, even when the card is assigned to someone else or to nobody. A [check](dimension-fields.md) is something every card needs settled, such as a security review, and you own it when you are the owner in its [plan](dimension-fields.md#dimension-plans-owner-next-action-target-date).
    - Each row shows the check and its value (or **Not set**), its target date, the next action, and the card, board and column. A date that has passed is red, with **Target passed**. Select a row to open the card on its board.
    - The soonest target date comes first, and checks without one come last. A card with two open checks you own has two rows, and it is also in **My cards** if it is assigned to you.
    - Checks that are done or not applicable are left out, and so are archived cards, cards in a done column, and boards that hide the **Checks** [card section](dimension-fields.md#dimensions-in-the-card-sheet).
    - The list shows five rows (three on a phone or tablet); **Show all N** expands it to at most 50, and the heading counts every open check you own.
    - The section is not shown when you own no open checks. It does not update live: reload Home to refresh it.
- **All boards** lists every board you can open, personal and in groups. Filter by **All**, **Starred**, **Personal** or **At risk** (each shows its count; on a phone the filter is a select). **At risk** includes boards whose status is Off track.
    - Each row has a star toggle, the name and description *(1.3+)* (kept to one line; hover it, or move keyboard focus to the row, for the rest; on a touch screen it wraps, and it is not shown on a phone).
    - The row also has the "Not reviewed in N days" cue, stale and blocked counts (on a phone they sit under the name *(1.3+)*), a column bar (not on a phone), the status (with "set by hand" or "inherited from" and the group's name under it when it was not calculated *(1.3+)*), and when the board was last updated.
    - The **...** menu has **Move to group** and, if you may delete the board, **Delete**; on a phone it also holds **Star**.
- **Your groups** *(1.3+)* has two sections.
    - **Starred** lists the groups you starred (with nothing starred it says "Star a group to pin it here.").
    - **Recent** lists the last five groups you opened *on this device*, or, before you have opened any, the first five by name. Recent groups are stored in this browser and cleared when you sign out.
    - Each row shows the parent group, the board count and, when it is at risk or off track, the health status. The footer counts the groups you can see and links to **Browse all groups**, the [Groups page](groups.md#the-groups-page).
    - **New group** sits beside the heading *(1.3+)*; on a phone or tablet, where this card is below the board list, **New group** is at the top of the page instead. With no groups yet, the card offers **Create a group**.
- **Needs attention** lists boards and subgroups with stale or blocked cards, or whose health status is overdue for review, worst first (blocked, then stale, then days overdue).
    - Where stale or blocked counts sit beside a status that was not calculated, the row says where it came from: "(set by hand)" or "(inherited from *group*)" *(1.3+)*.
    - It appears once the counts have loaded, and is hidden when nothing needs attention. If the counts could not be loaded, it lists only what is overdue for review and says the counts didn't load.
- **The column bar** *(1.3+)* shows where a board's cards are: one segment per column that holds cards, sized by its share of the board's cards and filled with the column's color, with the first and last column names at its ends.
    - Cards in a column's sub-columns count toward that column, and archived cards are left out, so the segments add up to the card count.
    - Columns with no cards take no space but are still named in the bar's description for screen readers ("Cards by column: To Do 2, In Progress 0, Done 6"). A board with no columns has no bar.
- **Over WIP limit** *(1.3+, #471)*: when a board has columns holding more cards than their WIP limit, its row under **All boards** and its *Jump back in* tile say so under the stale and blocked counts ("2 columns over WIP limit"), in amber, or in red with a barred circle when the board blocks moves over the limit for everyone. A column exactly at its limit is not counted. The line is as of when Home loaded.
- **Updated** on a board row is the last change to the board or to any card on it that is not archived, and **All boards** lists starred boards first, then the most recently changed *(1.3+, #471; before that, card changes did not count)*.
- **Starred** groups and **Needs attention** show five rows each; **Show all N** under a longer list expands it in place, and **Show fewer** collapses it *(1.3+, #2487)*.
- **On a phone or tablet** *(1.3+, #3040)* the order is the greeting, **Jump back in**, **My cards**, **My checks** (when you own any), **Needs attention** (each three rows until **Show all N**), **All boards**, then **Your groups**. On a touch screen of any width, the buttons and filters on the Home page, the header controls and breadcrumb links, the buttons and fields in dialogs, the command palette, the board header controls and the navigation drawer rows are at least 44 px.

**Import** and **New board** sit in the header *(1.3+, #3024)*; on a phone **New board** is a floating button and **Import** stays in the header. `⌘K` (`Ctrl K`) on Home also lists **New board**, **Import board** and **New group** under **Actions**; while a dialog or the navigation drawer is open they are disabled until you close it. In a hosted demo, creating boards, importing them and creating groups is disabled with the reason shown.

**First run.** With no boards and no groups, Home leads with joining a team: **I have an invite link** (paste a link or token). Then come the options for a board of your own: **Create a board** (pick a template or start from the plain Kanban default) and **Import a board** (Visiban or Trello).

Boards you start there are personal. The header has no **Import** here, because this page already offers it. If you are in a group that has no boards yet, you see the normal page with its empty list.

## Switch boards

On a board, the board name in the header opens **Switch board**. Type to filter by name, use the arrow keys to move, `Enter` to open a board, and `Escape` to close. It lists, in order:

1. **Starred** boards.
2. **Recent on this device**: the last 5 boards you opened in this browser.
3. The rest of the current board's group (or **Personal boards**, on a personal board).

When the current board has [downstream boards](#downstream-boards) or boards that feed it, two lists come first: **Downstream of this board** and **Feeds this board**, each showing the board's home group *(1.3+, #2643)*. While you type, the results become one list, **Matching boards**, with the relation and group beside each board ("Downstream · Delivery").

Each board appears once, in the first list that has it. The board you are on is marked **Current**.

If nothing matches, press `⌘K` to search cards and actions too. On a phone the list opens as a sheet from the bottom of the screen.

Board admins rename a board from **Board actions ⋮ → Rename board** in the board header *(1.3+, #3122)*: the name turns into a text field. Press Enter to save or Escape to cancel; focus then returns to the board name.

## Recent boards

Visiban remembers the last 5 boards you opened, most recent first. The list is stored in this browser under a per-account key (`user:prefs:recent-boards:<user id>`), so it is not synced across devices.

Because it holds board and group names, it is cleared when you sign out or your session expires, and one account on a shared browser never sees another account's list. Boards you can no longer open drop off the list.

## Starring boards and groups

The star button (☆/★) sits beside the board or group name in the header. Starred groups are not listed in the drawer. Starred boards appear in the drawer's **Starred** section, at the top of the board switcher, under **Starred** on Home, and first in the command palette when you open it with an empty query.

## Keyboard shortcuts

| Key | Action |
|---|---|
| `⌘K` / `Ctrl K` | Search boards and groups |
| `[` | Open or close the navigation drawer |
| `g` then `u` | Open the account menu |
| `?` | Show the keyboard shortcuts help |

These work on every page, except while you are typing in a field. On a board, the help also lists the board's own shortcuts. You can also open the help from the account menu.

## Account menu

Click your avatar at the right of the header (or press `g` then `u`). The menu shows your name and email (and a **Site admin** chip for site admins), then:

- **Profile & settings**
- **Site admin** (site admins only)
- **Keyboard shortcuts**
- **Help & docs** (opens in a new tab): the docs for the page you are on (a board, a group or the admin panel), or the docs home on any other page. Section headings across the app also carry a small "?" link to the section that explains them.
- **Theme**: Dark, Light or System. It applies at once and is saved to your account, the same setting as **Settings › Appearance**.
- **Sign out**

## Unknown pages

An address that matches no page shows **Page not found**, with the same header, so the drawer and search still work.

## Browser tab titles

<span class="vb-version" title="Changed in 1.3">1.3+</span> Each page names its browser tab, for example "Product roadmap – Visiban" for a board, or "Settings – Visiban". A board or group you cannot open shows "Not available – Visiban", without its name.
