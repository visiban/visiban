# Work with cards

Add, read, move, and act on cards.

**Why it matters:** most of the day on a board is spent on cards.

## Cards

Cards are calm so the urgent ones stand out. The bold title is the text before ` -- ` (a company name, for example) and the text after it is a subtitle at Comfortable density. Only an **overdue** card has a colored (red) border; every other card keeps a neutral border, and priority shows on the card at High and Urgent only (the first chip in the chip row; every priority is also in the card's accessible name and the peek). The status line is the one place a card's status shows: **Overdue Nov 12** (red text, flag icon), **Stale: 39 days in Review** (amber text, clock icon) or **Due in 3 days** (secondary text, flag icon). Every status carries words and an icon as well as color. **How much metadata appears on each card depends on the board's *Card density* setting** (Comfortable / Standard / Dense; see [Card density](#card-density) below). The assignee avatar sits at the end of the label row. Every [preset](filtering.md#board-presets), including **Classic**, shows this same card face; a preset changes only the density.

### Card density

<span class="vb-version" title="Added in 1.1">1.1+</span>

A board admin chooses one of three layouts in **Board Settings → Display → Card density**. Density does not change the swimlane band, which shows the first two lane fields at every tier (once a board has explicit [Show settings](custom-fields.md#choosing-where-each-field-shows-band-details-hidden), it shows its Band fields instead):

| Tier | Best for | What appears on the card face |
|---|---|---|
| **Comfortable** *(default for new boards)* | Sam-style occasional users; teams who want a clean glanceable board | One status line (Overdue, Due soon, Stale and the like) under the title, a chip row (priority at High and Urgent, pinned fields and labels, at most 3 chips in total, then `+N`), and a footer: one paperclip count for links and files, checklist progress, weight (only while the board has an active weight limit), the due date and the assignee avatar |
| **Standard** | Mid-density boards — extra signal without the full wall | The same footer at a tighter budget: the title on up to two lines, up to 2 chips + `+N` and 2 counts, no subtitle; the due date, weight (only under an active weight limit) and the assignee stay |
| **Dense** *(default for boards upgraded from 1.0)* | Power users who use every field every day | A single row: the title, a short status (*Overdue*, *Due soon* or *39d*) and the first pinned field with a value (it takes at most 30% of the row), with the assignee avatar at the end. Labels, checklist, attachments, the reference link and the full due date are not drawn, and weight shows only under an active weight limit. A screen reader hears each of them in the card's name; the hover peek shows the due date, the labels, checklist progress, weight, attachments and the reference link, and the summary and the detail panel show the labels and the due date. Priority, the description icon, the moved-N-days text and the recently-moved dot are not drawn at Dense either. When the row is too narrow for all of it, items give way whole instead of overlapping or wrapping: the pinned field turns into `+1`, then the secondary marks and the idle days (*· 43d*) drop, then the `+1`, then the status word (its symbol stays). The title keeps at least 8 characters and the assignee avatar is always whole and last; only in a sub-column too narrow for both does the title shorten further |

With the [Card layout](#card-layout) set to **Compact**, density also sets each one-line card's height and the narrowest a card may be, so it decides how many cards sit across a cell: Comfortable 36 px tall and at least 20rem wide, Standard 30 px and 17.5rem, Dense 26 px and 12rem. On a touch screen a Compact card is at least 46 px tall and 4rem wider, so it is easy to tap.

<a id="overdue"></a>**Overdue:** a card is overdue when it has a due date, that date is before today, and the card is still open: a card in a done column or an archived card is never overdue, and has no *Due soon* status either. "Today" is the date in the instance time zone (`INSTANCE_TIMEZONE`, UTC unless your administrator sets it; see [Instance time zone](../administration/configuration.md#instance-time-zone)), so a card due today is *Due soon* until midnight in that zone, then *Overdue*. The card's Overdue status line and border, the Show chips, the lane counts, the **Overdue** filter and [auto health status](health-status.md) use this rule. Two things still follow your personal time zone: the due date's own label (*Due today*, *Due tomorrow*) and the **Due today** and **Due this week** filters, so around midnight a card can match neither **Overdue** nor **Due today**. The card list's `?overdue=` API filter applies only the date part, as it always has, so combine it with the column and archive filters for the full rule. The due-soon notification skips cards in a done column too.

**Pinned fields never show a cut-off value.** In a narrow column a pinned field's name shortens first; if the value itself does not fit (a long text, or a value that would read as a wrong number such as `$4` for $4,250), the field moves into the `+N` after the chips. Hover `+N` to read every hidden field in full; a screen reader hears them too. At Dense, a field too wide for its slot, or with no room left on the row, shows as `+1` after the status. Hover it to read the full `Name: value`. In a narrow column the `+1` drops too (after the idle days, before the status word), so a narrow Dense card can show no field mark at all; the value is still in the card's name for a screen reader, and the card summary and the detail panel show it.

**Status line:** it picks the most urgent of Overdue, then Due soon (within 72 h), then Stale (server-flagged from the card's time in its column against that column's stale threshold). At Comfortable and Standard it is the card's one lead line under the title and a stale card reads *Stale: 14 days in Review* (whole days since it entered the column, or since it was released from planned, whichever is later; the short *Stale 14d* only when less than 180 px is left after the due date); at Dense it shortens to *Overdue*, *Due soon* or the idle days (*39d*). A card that is on track has no status line. When a card is also 2× or more past the stale threshold but Overdue, Due soon or Blocked leads, the idle days join the same line: *Due in 2 days · Stale 43d* (Dense: *Due soon · 43d*). A stale card never gets a red border, however long it has been idle. The card face no longer shows a "Just moved" badge.

### Show chips

<span class="vb-version" title="Added in 1.3">1.3+</span>

The board's toolbar has three quick-filter chips (on a phone, under the **Filters**, **Lanes** and **View** buttons; see [Board toolbar layout](board.md#board-toolbar-layout)): **Overdue**, **Stale** and **Due soon**, each with the number of cards on the whole board. There is no **All cards** chip: click a chip that is on to turn it off, or **Clear** to turn them all off. Click a chip to hide every card that does not match, in every swimlane and sub-column. Several chips can be on at once (1.3+): each click turns that chip on or off and leaves the others as they are, and the board shows every card that matches any chip that is on (Overdue and Stale together show cards that are overdue or stale). While any chip is on, the count beside the chips reads **Showing X of N cards**, where X is the cards the board actually draws (after the chip and the Filters, not counting cards in lanes that the lane rules or the View menu hide; cards in a collapsed lane or column still count) and N is the whole board. **Clear** turns every chip off and leaves the Filters alone. With no chip on, the count reads the board totals (cards and swimlanes). The colored squares on a collapsed swimlane use the same colors as the chip swatches. The active chip is shown by bolder text and a blue border, not by color alone. A chip is a quick view rather than a saved filter: it is kept in the page address (`?show=overdue`, `?show=stale` or `?show=due_soon`, and a comma list such as `?show=overdue,stale` for several) so you can share it, it is not remembered between visits, and it combines with the Filter panel. Column counts, WIP meters and lane counts keep counting the whole column or lane. **Collapse all** and **Expand all** for swimlanes are in the toolbar's [**Lanes** menu](swimlanes.md#the-lanes-menu) *(1.3+; before, a **Collapse all lanes** button in this row and the **View** menu)*. Screen readers announce "Collapsed all N lanes" or "Expanded all N lanes" when you use them, and the **Expand all swimlanes** button on the strip that appears when lanes are collapsed announces the same "Collapsed all N lanes" or "Expanded all N lanes" message ("Collapsed all lanes" when the count is not known).

Fields the card face omits (for example weight when the board has no active weight limit, and everything Dense drops) still appear on the **card peek** (hover for 600 ms) in its metrics line, for example `Weight 5 · 2 links · 3 files` (see [Card peek](#card-peek)). The full detail panel always shows everything.

**Upgrading from 1.0:** existing boards are migrated to **Dense** so they keep their compact density until an admin chooses otherwise. Per-user per-field hide preferences from 1.0 (browser-stored) are silently dropped. The board admin's setting is now the default density for everyone, unless a member sets their own personal override (see below).

#### Personal density override

<span class="vb-version" title="Added in 1.2">1.2+</span>

Any board member, not just admins, can flip **Use my own density** in **Board Settings → Display** and choose Comfortable, Standard, or Dense for their own view. This overrides the board's admin-set default without changing it for anyone else, including other admins. The override is stored in the browser (not synced across devices) and is board-scoped: turning it off, or clearing it, reverts that device to the board's admin-set default. A [board preset](filtering.md#board-presets) you apply can set this override too, and the Display tab then says which preset set it. An override you set yourself is never attributed to a preset, even when its value matches one. When the board has a default preset that sets a density, turning the override off returns you to that preset's density.

Empty cells show a dashed border to indicate they are valid drop targets even when no cards are present.

### Card summary

<a id="card-peek-sheet"></a>

<span class="vb-version" title="Added in 1.3">1.3+</span>

Hold **Shift** and click a card, or focus it and press **Shift+Enter**, to open its editable **summary** (it replaced the 1.2 peek sheet). A plain click, **Enter** or **Space** opens the [detail panel](#card-detail-panel) as in 1.2. You can also choose **Summary** in the card's [actions menu](#card-actions-menu), the touch path. The summary is a 400 px sheet that does not trap focus: every pinned field edits in place (a checkbox toggles; a dropdown lists its choices; text, number, date, URL and multi-select open a small editor with **Save** and **Cancel**, and **Escape** closes just that editor and keeps the summary open; if the card's value for that field changed while the editor was open, the editor keeps what you typed, says what the value is now, and a second **Save** replaces it), **Move to…** moves the card, and **Open card** opens the detail panel. It opens next to the card's column (on a stage with sub-columns, next to the card's sub-column), the same way the detail panel does, so the card you are reading stays in view, and it floats over the grid without resizing it. Below 1280 px, or when the card is not on screen, it sits at the right edge. At 640 px and narrower it fills the screen. Above 640 px its header has the same **Dock to edge** button as the detail panel (just left of **Close**), and the choice is shared: docking one docks the other, and it is remembered in this browser. Top to bottom it shows:

- the swimlane name and a **Close** button, then the title and a short description;
- a banner when the card is overdue (**Was due Nov 12**) or stale (**In Review for 39 days**);
- **Status**: the previous stage, the current stage (marked, with a border and bold text, not color alone) and the next stage;
- **Fields**: every custom field on the board, with **Not set** for an empty one, plus the assignee, due date, labels (**None** when the card has none) and when the card last moved (**Never moved** for a card that has not), and, when the board has custom fields, a note such as **2 of 8 pinned to the card**;
- **Open card** (opens the full [detail panel](#card-detail-panel)) and **Move to…** (a column and swimlane picker; shown to people who can edit the card).

The open card is marked on the board with the same ring as the detail panel. Click another card (or Shift+click it) to swap the summary to it; click an empty part of the board, press **Escape** or select **Close** to close it, and focus returns to the card. Only one of the summary, the detail panel and the [Activity drawer](board.md#activity-drawer) is open at a time: opening one closes the others. While the detail panel is open, clicking another card switches the panel, and Shift+click does too (it does not open the peek). Opening a card from a link, the command palette or a relation opens the detail panel directly.

### Card detail panel

<a id="checklist"></a>

Click a card to open its **detail panel** (from the summary, click **Open card**; focus lands on that button when the summary opens). Where it opens depends on the window width.

- **1280 px and wider:** the panel opens next to the card's column (on a stage with sub-columns, next to its sub-column), to its right if there is room, otherwise to its left. A small tail on the panel's outer edge points at the card, which gets a thick blue border and ring while it is open. The board is not dimmed. If neither side has room, the card's column is scrolled off to the side, or the card isn't on the board (filtered out, or its swimlane collapsed), the panel opens at the right edge instead. A card scrolled out of view keeps the panel next to its column; the tail becomes a wedge near the panel's top or bottom corner.
- **641 to 1279 px:** the panel opens at the right edge, over a lightly dimmed board.
- **640 px and narrower:** the panel fills the screen, with a **‹ Board** button to go back.

**Dock to edge <span class="vb-version" title="Added in 1.3">1.3+</span>:** above 640 px, **Dock to edge** (left of **×**) keeps the panel at the right edge at any width. The button then reads **Open next to card**. The choice is remembered in this browser, for every card, and applies to the [summary](#card-peek-sheet) too.

**Key facts and section counts <span class="vb-version" title="Added in 1.3">1.3+</span>:** a row of small buttons sits under the card title and stays in view while the body scrolls. It shows the card's column (with the [sub-column](sub-columns.md) on a split stage, for example **Build · Review**, and with the swimlane when the board has more than one; the breadcrumb under the title names the sub-column too), the assignee, and the due date (marked with ⚑ when overdue), then, when the board enforces a weight limit, the card's **Weight**, then a **Priority** other than Medium, followed by any [pinned custom fields](custom-fields.md) that have a value, such as a deal value. A fact that does not apply to the card is left out. An unset owner, due date or weight is not left out: if you can edit the card it shows as a dashed button (**Assign to me**, **Add due date**, **Set weight**), and if you can only read it, as plain text (**Owner not set**, **Due date not set**, **Weight not set**). **Assign to me** makes you the assignee; **Add due date** jumps to the date field. **Set weight** opens a short hint (what weight means, and how much of the column's weight limit is used, for example "17 of 20 used") with a **Suggested 3** button that uses the weight most cards on the board carry. The suggestion is saved only when you press it; **Choose weight** jumps to the Weight field instead. A weight of 1 counts as unset, as it does on the card face. Click a fact to jump to its field: the panel switches to the **Card** tab if needed, scrolls the field to the top of the body, and moves keyboard focus to the field (or to the section itself when you can't edit it, for example as a viewer). For people who can move the card the column is the bordered **Review ▾** button (named "Move card: in Review"), which opens the **Move** popover; people who cannot move the card see the column as plain text. Viewers can use every other fact, because jumping is reading. If the facts need more than two lines, the rest collapse into a **+N** button that expands the row in place. In a window shorter than 720 px the row is limited to one line, so the details and the comment box under them keep at least half of the panel together; the full-screen panel on a phone keeps two lines.

**Pinned strip <span class="vb-version" title="Added in 1.3">1.3+</span>:** below Next action, up to two items you pinned in **Links and files** show as compact chips with their title and source (for example "Google Sheets"). Click one to open it in a new tab. If more are pinned, **+N more in Links and files** scrolls to that section. The strip appears only when something is pinned, and it reads the same list as the section, so pinning or unpinning there updates it at once.

**Collapsible sections <span class="vb-version" title="Added in 1.3">1.3+</span>:** below the top of the **Card** tab (parent, blocker, next action, the Pinned strip, assignee and due date), the details are grouped into **About**, **Progress**, **Links and files** and **Connected**. The panel opens with **About** expanded and the other three collapsed, so a card opens to its description. Click a section's heading (or press <kbd>Enter</kbd> or <kbd>Space</kbd> on it) to expand or collapse it; a collapsed heading still shows its count, for example **Links and files (3)**, **Connected (1)** or **Progress (2/5)**, followed by a short summary: for **Progress**, how long the card has been in its column (for example "4 days in Review", or "Stale · 16 days in Review"); for **Links and files** and **Connected**, the names of the first two items, then "+N" for the rest. New activity inside a collapsed section only changes its count and summary. Which sections you keep open is remembered in this browser for your account and applies to every card you open afterward. Jumping to something inside a collapsed section (a key fact, a section chip, or **Why is this stale?**) opens that section for the card you are on without changing what you chose. A section that shows something to act on (a field the column still requires, a save that failed, or a part that failed to load) opens by itself on that card and stays open until the problem is resolved; its heading says it "Stays open while something here needs attention". Once resolved, the section stays open until you collapse it. To add a note, type in the comment box pinned at the bottom of the **Card** tab and press <kbd>Enter</kbd> or **Post**, or press <kbd>R</kbd> to jump to it. The **Comments and history** tab has the same box, and both share one draft: text typed in one shows in the other, and posting from either clears both. After you post, the line above the box reads "Posted · You, just now" with a link to all comments. On a phone, while the on-screen keyboard is up, the section chips and key facts step aside so only the title, the box and **Post** remain.

**Rich comments <span class="vb-version" title="Added in 1.3">1.3+</span>:** the comment box and **Edit** on your own comment use a rich editor. Type `@` to mention someone, use the **Insert link** button to add a link (`http`, `https` or `mailto` only; a typed address stays text), and the **Insert image** button, a paste or a drop onto the box to put an image in the comment. An image is uploaded at once and also appears under **Links and files**; the toast's **Undo** removes the file right away and takes the image out of the comment you are writing or editing. If an image's file is removed some other way while you edit, saving the edit says "Images can only show a file attached to this card."; delete the image and save again. Other files pasted or dropped onto the box are added to **Links and files**. Cancelling an edit that added images asks "Discard the draft and its 2 images?" (with the count), and so does closing the card, opening another card from the board, or emptying the comment box, while a new comment you have not posted holds images you added; **Keep editing** is the default and Escape there keeps editing, while **Discard** deletes those images. Each image's toast has its own **Undo**. While an image is uploading, the box says "Uploading image…", and the image goes where you dropped it; **Post** and **Save** wait until it has finished. Inline images keep their space while they load, links open in a new tab, and comments written before 1.3 show exactly as they did. On the public demo the **Insert link** and **Insert image** buttons are hidden. An image added under **Links and files** is never shown inline; Links and files labels inline images "In description" or "From a comment".

**Links and images in the description <span class="vb-version" title="Added in 1.3">1.3+</span>:** while you edit a card description, the toolbar has **Insert link** and **Insert image** buttons (hidden on the public demo, and **Insert image** also when uploads are off). A link is `http`, `https` or `mailto`; a typed address stays text. Paste or drop an image onto the description to put it there: it uploads at once, also appears under **Links and files** as "In description", and the toast's **Undo** removes the file and takes the image out of the draft. Other files you paste or drop are added to **Links and files**. Deleting an image from the description asks "Also remove the file from Links and files?"; **Keep file** is the default and Escape keeps it. **Remove file** takes effect when you **Save** the description: the file then leaves the list, "Removed image" shows wherever else it is referenced, and the toast's **Undo** restores the file (not the image in the description). **Cancel** keeps both the saved description and the file, and so does a save that fails. Deleting a comment never removes its files. Under an inline image the caption reads "&lt;name&gt; · also in Links and files · Rename" when you may edit that file, and **Rename** changes the file's title. On the demo, pasting an image says why it can't be added.

**Moving from the Card tab** <span class="vb-version" title="Added in 1.3">1.3+</span>: the first key fact is a bordered button with the card's column, for example **Review ▾**. It opens the Move list; press <kbd>V</kbd> anywhere on the open card for the same. Under every column the list shows its rules in one line, for example "Needs Design link · Stale after 14 days", even where a column's rules are otherwise hidden; the board's **Move to…** menu, the selection toolbar's **Move to...** and the command palette's **Move card to…** show the same line. The summary's **Move to…** column picker shows the rules of the column you choose under the picker. The **Children** tab's Move dialog, and the one in the board's Children mode, show the same line under each column of the child board. Collaborators and Viewers see the column as plain text. If you are a Member and the card is assigned to someone else and was not created by you, you see plain text and the reason, for example "Assigned to Jordan. Ask Jordan or a board admin to move it." On the board, that card's **Move to…** menu shows the same sentence in place of the column list.

**Section chips <span class="vb-version" title="Added in 1.3">1.3+</span>:** on a **Card** tab taller than the panel, a chip row stays at the top of the body (a card that fits has none): **About**, **Progress** (checklist done and total), **Links and files** (item count) and **Connected** (relation count). Click a chip to scroll to its section, opening it if collapsed; the section you are reading is highlighted. The row is one Tab stop: <kbd>←</kbd> and <kbd>→</kbd> move between chips (wrapping), <kbd>Home</kbd> and <kbd>End</kbd> go to the first or last. A loading count shows no number. A section with nothing in it has no chip (see below).

**Time per stage <span class="vb-version" title="Added in 1.3">1.3+</span>:** **Progress** shows how long the card has spent in each column, as one bar split by column and a list of days, the current column in bold. A card with no recorded moves counts from its creation. It updates when the card moves, including a move by someone else. If it fails to load it says so, with **Retry**. The move-by-move history is on the **Comments and history** tab.

Section headings show their item counts, for example **Attachments 2** and **Relations 0** (a zero is shown; a loading or failed count shows no number). The counts update as you add and remove items. The Checklist heading is unchanged.

While the panel is open, click another card to switch the panel to it, or click an empty part of the board to close it. Escape and the **×** button also close it, and focus returns to the card you opened. Cards can't be dragged while the panel is open. The tail follows the card as you scroll the board, and the panel returns to the card's column when you stop scrolling or resize.

The panel contains all editable fields in two tabs (three on a card that can have children, which adds **Children** after **Card**):

- **Card** — the parent link, the blocker, Next action, assignee and due date at the top, then the card's sections in order: **About** (description, priority, labels, custom fields, dimensions, weight and any extension sections), **Progress** (the column's definition of done, the checklist, and **Time per stage**), **Links and files**, and **Connected** (relations). <span class="vb-version" title="Added in 1.3">1.3+</span> A checklist, **Links and files** or **Connected** with nothing in it shows no heading and no "nothing here yet" line: instead, one **Add to this card** row after the sections has a button for each (**Checklist**, **Link**, **File or image**, **Related card**), and pressing one shows that section ready to add to. You only see the buttons for what you can add; a viewer sees no row, and the public demo shows only **Checklist**. A section that is still loading or failed to load keeps its heading, and one you emptied while the card is open stays until you open another card. While the checklist, attachments and comments load, those sections show placeholders and **Archive card** waits. The title, key facts, tabs and footer stay in place while the details scroll.
- **Comments and history** — the card's discussion thread, then the movement and activity timeline under it. See [Card History](card-history.md).

**Who can edit:** members can edit the content of cards they created: title, typed Next action, due date, description, priority, labels, custom fields, dimensions and their plans, weight, and the pull or merge request link. On someone else's card these are read-only and a note says "Only the card's creator or an admin can edit this card's details." Board owners, admins and moderators can edit any card. Moving, commenting and the checklist have their own [role rules](rbac/roles.md).

**Move button:** the first key fact under the title is a bordered button with the card's column, for example **Review ▾** (visible to people who can move the card; press <kbd>V</kbd> for the same). It opens a **Move to** popover to move the card to a different column and/or swimlane without closing the panel: select the destination swimlane and column from the dropdowns, then click **Move**.

- WIP and weight limits are enforced the same way as drag-and-drop moves.
- When a limit blocks the move, the popover names the column and shows the limit's numbers.
- For a soft WIP or weight limit, board admins also get a **Move anyway (admin override)** link right there, which forces the move to the selected destination (the card's assignee gets **Move anyway (assignee override)**, [when enabled](board.md#letting-a-cards-assignee-move-it-anyway) and unless they assigned the card to themselves). Hard WIP limits have no override.

Each card belongs to exactly one column and one swimlane. Cards have:

| Field | Description |
|---|---|
| Title | Required |
| Description | Rich text with a toolbar (bold, italic, code, lists, heading, blockquote); stored as markdown. See [Card Descriptions](card-descriptions.md). |
| Priority | `low` / `medium` / `high` / `urgent`; High and Urgent draw the first chip in the card's chip row at Comfortable and Standard; every priority is also read from the card's accessible name and the peek (only overdue cards have a colored border) |
| Assignee | Any board member |
| Labels | Board-scoped, multi-select; displayed on the card as a neutral chip with the label's color as a dot and the full name |
| Due date | Optional date; past dates are disabled in the picker; shown in the card's footer at Comfortable and Standard (words, with a flag icon when overdue), and as *Overdue Nov 12* or *Due in 3 days* in the status line when it applies; only an overdue card has a colored (red) border |
| Weight | Numeric effort estimate (default 1). At Standard [density](#card-density) the card face shows it only when it is above 1 |
| Checklist | Sub-tasks with checked/unchecked state, an optional assignee and due date per item, and a progress bar with a session-only **Hide completed** toggle. A line under the add-item field reads "Steps for this card only."; on a card that can have children it adds "For work with its own workflow on another board, use the Children tab." For work that needs its own workflow, or a check every card in the column needs, see [Breaking work down: which tool?](breaking-work-down.md) |
| Attachments | Files up to 10 MB (configurable via `MAX_UPLOAD_SIZE_BYTES`) |
| Comments | Threaded, visible to all board members; type `@` to mention a member; timestamps show relative time ("5m ago", "3h ago") for recent comments and full date + time for older ones. *1.3+:* edit your own comment with **Edit** beside its delete button (Ctrl or Cmd+Enter saves, Escape cancels); an edited comment shows "edited". Only members newly @mentioned by the edit are notified, and the edit is recorded in the card's [history](card-history.md). *1.3+:* a comment you have not sent is kept for the card until you post it, empty the box or sign out, so closing the card or opening another loses nothing. It is kept in that browser tab only and never sent to the server. *1.3+:* see [Rich comments and inline images](#rich-comments-and-inline-images) |

#### Next action

*Added in 1.3.* The card panel shows a **Next action**: what happens next on this card. Anyone who can edit the card can type one (up to 200 characters); it shows as plain text and every change is in the card's history. When nobody has typed one, the panel shows, first match wins:

1. the first open checklist item, items assigned to the card's owner first, then by due date;
2. the first open child card, on this board or a child board, by due date (only on a board whose cards can have children, or a card that already has some; elsewhere the rule text under the value leaves this step out).

A line under the value says where it came from (for example "checklist item 4 of 7 · Jae · due Dec 4"). If the child cards are on a board you can't open, the panel reads "Linked card you can't open" and names nothing. Next actions planned per dimension stay in the dimension panel and are not part of this chain.

### Card peek

<span class="vb-version" title="Added in 1.1">1.1+</span>

Hover over a card for 600 ms to open a read-only **peek popover**. It shows the card's description (rendered as markdown) and, under a **Needs attention** list, every attention signal in words (Blocked with its reason, Overdue, Due soon, Needed now, Planned, unmet entry requirements, Stale), because the card face draws only the lead signal as a word and the rest as glyphs. Below that come the due date, the labels, checklist progress (`done / total`), a **Pinned fields** list with every populated pinned field in full as `Name: value` (so a value the face dropped into +N is still readable), the non-pinned custom fields, a metrics line (weight, links and files, the reference link), the child-card progress bar for a parent card, and the last-activity timestamp. The popover closes when the pointer leaves the card or any movement begins. <kbd>Esc</kbd> closes only the popover (a second press does what it normally does). Any other non-modifier key, scrolling, switching windows, pressing elsewhere, or opening the card's ⋯ or right-click menu also closes it. It never covers the toolbar or filter row. Its one control is **Edit**, which switches it to the editable [summary](#card-peek-sheet); you can also click the card to open its detail panel, or Shift+click it for the editable summary. The popover footer carries the hint "Shift+Enter to edit · Enter to open".

<span class="vb-version" title="Added in 1.3">1.3+</span> **On a tablet**, press and hold a card for about half a second, then lift your finger without moving it, to open the same read-only summary; tap **Edit** in it for the editable summary. A hold you lift without moving never moves the card. Moving your finger while holding drags the card instead. On a phone (below 600 px) a long press opens the card, the same as a tap; use **Summary** in the card's [actions menu](#card-actions-menu) for the summary instead.

- The peek is not shown on any card while the card detail panel is open, so it never covers the fields you are editing. Closing the panel does not bring a peek back; hover a card again to see it.

## Card layout

The **Card layout** control in the toolbar's **View** menu switches between two card display modes. It is not the same as [Card density](#card-density): layout sets how cards are arranged, and density sets how much each card shows. The menu says this under each control. While the layout is Compact, density sets the row height (Comfortable 36 px, Standard 30 px, Dense 26 px) and the narrowest a card may be (20rem, 17.5rem, 12rem; 4rem more on a touch screen), so it decides how many cards sit across: Dense is the "see the whole pipeline" setting on a large monitor. On a phone (below 600 px) cards are never Compact, so the layout choice applies on wider screens only and density always applies.

| Mode | Description |
|---|---|
| **Expanded** (default) | Full card face with title, label pills, assignee avatar, checklist progress, and a status line (only an overdue card has a colored border) |
| **Compact** | One-line cards, as many across in each cell as the column fits at the density's card width (sub-columns use their own width). Each line: the card's most urgent signal as a glyph at the left edge (a filled flag is overdue, an outlined flag due soon, bars are stale, or the blocked glyph), the title, a short word ("Overdue", "Due soon", "41d", "3d"), **⇄ Reassign** when the card needs a new owner (just **⇄** when the card is narrow), up to two values (pinned fields with a value, then labels), **+N** for the rest, and the owner's avatar last. When a card is narrow, the least important items give way first and **+N** counts what is hidden; with a mouse or trackpad, a card 320 px wide or more with at most one mark always keeps both values (the word after the title gives way first); on a touch screen **⇄ Reassign** keeps its word ahead of the values, so a narrow touch card that needs a new owner may show one value. A board that shows card weight counts it in **+N** ("Weight: 3"); hover **+N** to see each hidden item in full. Compact cards have no colored border, no aging tint and no shadow: the glyph carries the state. Useful on boards with many cards per cell (see [Card aging tint](card-history.md#card-aging-tint)) |

<span class="vb-version" title="Added in 1.3">1.3+</span> The first time you see Compact cards with a mark, a one-time note on the **View** button explains them: "Marks on compact cards: a filled flag is overdue, an outlined flag is due soon, bars are stale, and ⇄ means the card needs a new owner. Press and hold, or hover, a card for details." It does not take focus; **Got it** or Esc closes it, and it is not shown again on your account. While you drag a Compact card, its place in the cell shows as a dashed outline with only the title, and the card under your pointer keeps its width. Hovering a Compact card shows its **⋯** menu button left of the owner's avatar, so the avatar stays in view.

The preference is stored per user in `localStorage` under the key `user:prefs:card-layout` and persists across boards and sessions.

## Extension sections in card details

<span class="vb-version" title="Added in 1.3">1.3+</span>

Experimental. An installed extension (for example an Enterprise module) can add a read-only section to a card's **Card** tab, after Weight. Each section has its own heading and shows plain label and value rows. Without an extension nothing is shown, and the tab looks as it always has.

## Drag and drop

Cards are dragged between cells using @dnd-kit. Updates are **optimistic**: the UI moves the card immediately and rolls back if the API call fails.

Every drag that changes column or swimlane creates a `CardMovement` audit record automatically.

While you drag, the card tilts slightly and lifts, and the cell under it gets a dashed outline and tint. A cell that would go over a limit shows the reason in text before you drop. With reduced motion turned on in your system settings, the tilt and lift are dropped.

As soon as you pick a card up, every cell that would refuse it is marked with a light amber fill and a short reason, such as a warning icon followed by **WIP 5/5**, or for an entry requirement **Will refuse: needs Design link** when one field is missing and **Will refuse: 2 unmet** when more are (a blocked icon for a hard limit that no one can override). A Block rule you could override reads **Will refuse unless overridden: needs Design link**, or **2 unmet, can override**. The cell's tooltip and screen readers always hear every missing field. The reason sits on the cell's bottom edge, so it never covers a card. Cells that would only warn are not marked; hovering a marked cell shows the full reason. With the keyboard, the pickup announcement says how many will refuse it and names every missing field, for example "Card 'Logo lockup' picked up. Review will refuse it: needs Design link." or "Card 'Fix login' picked up. 2 columns will refuse it. Unmet: Design link, Estimate." This is a prediction: the board still checks the move when you drop, and if it is refused you get the same message as before.

The same reasons appear in the card's **Move to** menu (on a phone, where cards are not dragged, the only way to move a card): a column that would refuse the card shows its reason beside its name (and screen readers hear it). You can still pick it; the board checks the move and tells you if it is refused.

### Touch screens

> **Changed in 1.2** — on a tablet, **press and hold** a card for about a quarter of a second, then drag it. A quick swipe scrolls the board instead, so you can still pan a wide board with one finger. The same press-and-hold picks up a column header or swimlane handle (board admins) and reorders custom fields in Board Settings.

To move a card without dragging, open it and tap **Move** next to the column name at the top of the panel. On touch screens this button is larger and shows its label. Or tap the **⋯ More actions** button on a selected card, or on the card you just closed, and choose **Move to…** from its [actions menu](#card-actions-menu).

On a phone (below 600 px) cards are not draggable; use Move as above. A Bluetooth mouse paired with a tablet drags exactly as on a desktop.

### Phone layout

<span class="vb-version" title="Added in 1.3">1.3+</span>

Below 600px wide the board shows one column at a time instead of the grid. A row of column buttons (color dot, name, card count) selects the column; scroll it sideways if the columns do not fit. Under it, the selected column's limit line and meter appear when the column has a limit.

The limit line shows the card count against the WIP limit (a blocked icon when a hard limit is exceeded) and, over a weight budget, **Weight** total/budget. A column with a policy shows a **Policy** button for everyone; board admins can edit the policy from there.

Swimlanes stack. Each lane's band shows its name and how many cards it has in this column ("2 here"); tap it to collapse or expand the lane. A second line shows up to two Band field values, a **Show N more** button when the lane has more fields (the same lane details, one column wide), the overdue and stale counts, the [row limit](swimlanes.md#swimlane-limits) line and the rollup total. **Add card** (people who can edit, in columns that allow new cards) and the health control (board admins set it; everyone else sees it read-only) stay in view. **Edit**, **Focus** and the lane's **Move earlier** / **Move later** are behind a **Lane actions** button. Board admins also get a **Column actions** button beside the column's limit line, holding **Column settings**, **Delete column…** and the column's **Move earlier** / **Move later**, plus **Add swimlane** and **Add column** at the end of the board. They open the same dialogs as on a larger screen. The Show chips sit in one row that scrolls sideways.

Cards cannot be dragged at this width. Tap a card to open it, then tap **Move**, or use the **⋯ More actions** button on a selected card (see [Touch screens](#touch-screens)). Reordering, a drag on a larger screen, uses buttons instead:

- **Move earlier** / **Move later** in **Column actions** move the selected column one place (board admins).
- **Delete column…** in **Column actions** opens the same delete confirmation as the column menu on a larger screen (board admins).
- **Move earlier** / **Move later** in **Lane actions** move the lane one place (board admins).
- **Move earlier** / **Move later** in the card's summary, and on a phone in the card detail panel a tap opens, move the card one place within its lane and column (people who can edit). With a filter on, the step counts only the cards the filter shows, so the card always moves past a card you can see.

Each is disabled at the first or last place and saves the same way a drag does, so everyone on the board sees the new order.

At this width the header is two lines and the toolbar has labeled **Filters**, **Lanes** and **View** buttons that open sheets from the bottom of the screen, with the quick filters under them; see [Board toolbar layout](board.md#board-toolbar-layout) for the full layout *(1.3+; before, one row of icon buttons)*. Every header and toolbar control, and every control inside the sheets, menus, drawers and panels they open, is at least 44px tall and wide. There is no pencil beside the board name: tapping the name opens the board switcher, and board admins rename the board from **Board actions → Rename board**.

### Board panning

Hold **Space** and drag to pan the board in any direction. This helps on dense boards where the visible area is smaller than the full grid. Release Space to return to normal drag-to-move mode. Space on a focused card opens the card instead of panning, and Space inside a dialog, card or popover presses the focused control; otherwise Space pans.

## Bulk card operations

Select multiple cards by clicking the checkbox that appears in the top-right corner of each card on hover or keyboard focus. On a touch device with no hover the checkbox is always shown. Selected cards get a blue ring, and a **bulk action toolbar** appears fixed at the bottom of the board.

| Action | Description |
|---|---|
| **Move to...** | Move all selected cards to a target column (each card stays in its current swimlane) |
| **Assign to...** | Set or clear the assignee on all selected cards |
| **Priority...** | Set priority on all selected cards |
| **Archive** | Archive all selected cards — they are removed from the board view and can be restored from the **Archived** tab of the Activity drawer (<kbd>Y</kbd>, or toolbar **View** menu, **Show archived cards**) |
| **Delete** | Delete all selected cards (with confirmation) |

On the shared demo, the toolbar's **Archive** and **Delete** are dimmed with the demo notice and do nothing.

**When an edit is refused.** For **Assign to...**, **Priority...**, **Archive** and **Delete**, a member can act only on cards they created (a moderator or admin can act on any card). **Move to...** is different: any member can move an unassigned card, and a card assigned to someone else is refused unless you created it or are its assignee. When none of the selected cards can take an action, its button is dimmed and stays focusable: hover it to read why (screen readers announce it on focus), and activating it with a click, tap, Enter or Space shows the reason in the toolbar's message area (for example "2 of 2 cards could not be assigned — you can only assign cards you created.") without sending anything. When only some can, the action runs on the rest (for **Delete**, the confirmation says how many will be skipped), and the message counts the skipped cards as failed with the same reason. The selection stays so you can adjust it. The card right-click menu and command palette give the same reasons.

Press **Escape** or click the **×** button to clear the selection. Selection is also cleared when starting a drag or opening a card detail panel. Bulk operations are available only to users with the **member** role or above. On a phone-width screen the toolbar wraps onto more than one row and the **×** button stays in its top-right corner; on touch devices its buttons and menu items are at least 44px tall.

**Yes, but:** each bulk action calls the existing individual card API endpoints, so each card succeeds or fails on its own.

- When some cards fail, a message in the toolbar says how many failed and why, and the selection stays so you can retry. This applies to Move, Assign, Priority, Archive, and Delete.
- Assign, Priority, Archive, and Delete fire their requests concurrently via `Promise.allSettled`. **Move to...** runs sequentially instead, to avoid database deadlocks from concurrent position-reorder transactions.

## Notifications

<span class="vb-version" title="Added in 1.3">1.3+</span>

Short notices appear at the bottom center of the screen for: a refused move, an import result, an archived or unblocked card, a preset you just applied (with **Undo**), a card link that no longer points to a card on the board, a card action result, the confirmation after joining from an invite, or (on the shared demo) a change that cannot be saved. Up to three show at once, the most important nearest the bottom. With the bulk action toolbar showing, notices sit just above it.

- **How long they stay.** A success notice stays 4 seconds (5 for "Card archived"), other information 6 seconds (8 for the import and preset notices, 20 for a preset applied from a link), and a warning 8 seconds (4 for a card that is no longer on the board). A refused move stays until you dismiss it or make another move, a failed card action stays until you dismiss it, and so does the "You've joined" confirmation. Hovering a notice, tabbing into it, or switching browser tabs pauses the countdown, which restarts when you come back.
- **When more than three arrive**, a less important notice makes room, and a refused move is never pushed out. Notices that cannot fit yet wait, and a **+N waiting** line shows how many.
- **Dismissing.** Every notice has a **×**. With the keyboard, press **Tab** from the board to reach the notices, and **Escape** dismisses the one that has focus; focus then returns to where you were.
- **Screen readers** hear each notice once, politely, except refused moves and failures, which are announced right away. A notice raised from inside the card detail panel (for example after **Unblock card**) is announced by the panel itself, so it is not read twice.

## Right-click to add

Right-click the empty space in any board cell to open an inline card creation input directly in that column + swimlane. A right-click on a card opens the card's actions menu instead (see below).

## Card actions menu

<a id="card-actions-menu"></a>

<span class="vb-version" title="Added in 1.3">1.3+</span>

Right-click a card to act on it without opening it: open its editable summary (**Summary**), move it, assign it, set its priority, block it, archive it, and more.

**How to open it:**

- **Mouse:** right-click a card.
- **Keyboard:** focus a card and press the <kbd>Menu</kbd> key or <kbd>Shift+F10</kbd>, or press <kbd>V</kbd> to open it with **Move to…** already open *(1.3+)*. The arrow keys go from card to card ([Moving between cards](keyboard-shortcuts.md#move-between-cards)).
- **Touch screen:** tap the **⋯ More actions** button. It shows on a selected card, and on the card that has focus, for example the one whose detail panel you just closed. Pressing and holding a card picks it up to drag it; lift your finger without moving it and the card's read-only summary opens instead (see [Card peek](#card-peek)).

**Which cards it acts on:** right-click a card that is part of your current selection and the menu acts on every selected card. Right-click any other card and it acts on that one card only, without changing your selection; that card is outlined while the menu is open.

| Item | One card | Several cards |
|---|---|---|
| **Open card** | Opens the card detail panel | Select one card |
| **Why is this stale?** *(1.3+)* | Opens a dialog for that card (a bottom sheet on a phone) with its exact age in the column, for example *This card has been in Review for 14.2 days. Cards in Review are marked stale after 14 days. Moving it to another swimlane or sub-column doesn't restart the clock.* It names the source as *set on this column* or *board default*, never a person. Board admins see *14.2 days in Review, stale after 14 days (set on this column)* and a **Change** link that opens Board settings > Rules & limits with that column's days field focused. A card released from planned counts from its release date and says so. Listed only on a stale or near-stale card | Not shown |
| **Copy link to card** | Copies a link that opens this card | Select one card |
| **Move to… ▸** | Moves to a column (the card keeps its swimlane), or one place earlier or later in its cell | Moves each card to a column |
| **Assign to… ▸** | Sets or clears the assignee | Same, for each card |
| **Set priority ▸** | Sets the priority | Same, for each card |
| **Block card…** / **Unblock card** | Opens the card with the [block form](blocked-cards.md) ready | Select one card |
| **Archive card** | Archives the card | Same, for each card |
| **Delete card…** | Asks first, then deletes | Same, for each card |

- Items you cannot use stay in the menu, dimmed, with the reason underneath (for example *Viewers can't block cards*, *Select one card*, or the maintenance or shared-demo notice), so you know why. **Why is this stale?** is the exception: it is left out unless you act on one stale or near-stale card. On the shared demo, **Block card…**, **Archive card** and **Delete card…** are dimmed with the demo notice; the card detail panel does not offer them there at all.
- Copy link and Delete confirm what they did in a notification, because nothing else on the board shows it. Move, Assign and Priority change the board in view, so on the board they are only announced to screen readers; from the Summary, History, Analytics or Lens views they show a notification too. Archive shows the "Card archived" notification.
- Use <kbd>↑</kbd> / <kbd>↓</kbd> to move, <kbd>→</kbd> to open a submenu, <kbd>←</kbd> to close it, and a letter to jump to the item that starts with it. <kbd>Esc</kbd> closes a submenu, then the menu, and returns you to the card; when you opened the menu with <kbd>V</kbd>, one <kbd>Esc</kbd> closes it.
- The menu is not offered while a card detail panel is open; use the [command palette](keyboard-shortcuts.md#card-actions-in-the-command-palette) to act on the open card.
- When some cards in a multi-card action fail, a notification says how many failed and why and stays until you dismiss it, and the selection stays so you can retry, as in [bulk card operations](#bulk-card-operations).

## Rich comments and inline images

<span class="vb-version" title="Added in 1.3">1.3+</span> A comment can hold links with link text, @mentions and images. Every comment written before 1.3 looks exactly as it did: its text is shown as typed, with @mentions highlighted, and characters like `*`, `#` or `1.` are not turned into formatting.

- **Images** are files in the card's [Links and files](links-and-files.md). An image in a comment shows at most 360 px wide, with its name and "also in Links and files" under it; select it to open it in the image viewer (Escape closes it; the viewer has Download and Open in new tab; Ctrl/Cmd-click or middle-click opens the file in a new tab). An image only ever shows on its own card: copied to another card it shows **Removed image**. If the file is removed from Links and files, the comment shows **Removed image** in its place, and a comment imported from a board file shows **File not included**, because a JSON import brings no files.
- **Links** open in a new tab. Only `http`, `https` and `mailto` links are links; anything else shows as plain text.
- **Mentions** notify the same way as in a plain comment. A username is read whole, so `@ana.lee` notifies `ana.lee` ([mention rules](notifications.md#mention-notifications)).
- **Writing one.** In 1.3 a comment with links and images is posted through the [API](../api/cards.md#rich-comments); the comment box in the web app posts plain text.

**What other places show.** Email notifications, webhooks and share links carry no comment text, so nothing changes there. [MCP](mcp-server.md) comment tools return the text with `body_format` (`plain` or `markdown`); images there are `attachment:<id>` references, never file links. Extensions listening to the notification signal receive `comment_body_format` with the comment text ([API](../api/cards.md#rich-comments)).

**Public demo.** On the shared demo, comments are read-only, and a card description cannot gain a link or an image: saving one shows "This is a shared demo — links and images can't be added here." Text already on the demo boards keeps showing, and on the demo any link in a description shows as plain text (before 1.3 a description typed as `[text](url)` showed as a clickable link there).

