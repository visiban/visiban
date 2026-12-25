# Work with cards

Add, read, move, and act on cards.

**Why it matters:** most of the day on a board is spent on cards.

## Cards

Cards are calm so the urgent ones stand out. The bold title is the text before ` -- ` (a company name, for example); the text after it is a subtitle at Comfortable density.

- **Border:** only an **overdue** card has a colored (red) border; every other card keeps a neutral one.
- **Priority:** on the card at High and Urgent only, as the first chip in the chip row. Every priority is also in the card's accessible name and the peek.
- **Status line:** the one place a card's status shows: **Overdue Nov 12** (red text, flag icon), **Stale: 39 days in Review** (amber text, clock icon) or **Due in 3 days** (secondary text, flag icon). Every status carries words and an icon as well as color.
- **Metadata:** how much appears depends on the board's [Card density](#card-density). The assignee avatar sits at the end of the label row. Every [preset](filtering.md#board-presets), including **Classic**, shows this same card face and changes only the density.

### Card density

<span class="vb-version" title="Added in 1.1">1.1+</span>

A board admin chooses one of three layouts in **Board Settings → Display → Card density**. Density does not change the swimlane band, which shows the first two lane fields at every tier (or, once the board has explicit [Show settings](custom-fields.md#choosing-where-each-field-shows-band-details-hidden), its Band fields):

| Tier | Best for | What appears on the card face |
|---|---|---|
| **Comfortable** *(default for new boards)* | Occasional users; teams who want a clean glanceable board | One status line under the title, a chip row and a footer |
| **Standard** | Mid-density boards | The same footer at a tighter budget: title on up to two lines, up to 2 chips + `+N` and 2 counts, no subtitle; due date, weight (only under an active weight limit) and assignee stay |
| **Dense** *(default for boards upgraded from 1.0)* | Power users who use every field every day | A single row: title, a short status (*Overdue*, *Due soon* or *39d*), the first pinned field with a value (at most 30% of the row) and the assignee avatar |

**Yes, but, at Comfortable:**

- The chip row holds priority (at High and Urgent), pinned fields and labels, at most 3 chips, then `+N`.
- The footer holds one paperclip count for links and files, checklist progress, weight (only under an active weight limit), due date and assignee avatar.

**Yes, but, at Dense:**

- Labels, checklist, attachments, the reference link and the full due date are not drawn, and weight shows only under an active weight limit. A screen reader hears each in the card's name. The hover peek shows the due date, labels, checklist progress, weight, attachments and reference link; the summary and detail panel show the labels and due date.
- Priority, the description icon, the moved-N-days text and the recently-moved dot are not drawn.
- When the row is too narrow, items give way whole, never overlapping or wrapping: the pinned field turns into `+1`, then the secondary marks and idle days (*· 43d*) drop, then the `+1`, then the status word (its symbol stays). The title keeps at least 8 characters and the assignee avatar is always whole and last; only in a sub-column too narrow for both does the title shorten further.

With [Card layout](#card-layout) set to **Compact**, density also sets each one-line card's height and narrowest width, so it decides how many cards sit across a cell: Comfortable 36 px tall and at least 20rem wide, Standard 30 px and 17.5rem, Dense 26 px and 12rem. On a touch screen a Compact card is at least 46 px tall and 4rem wider.

<a id="overdue"></a>**Overdue:** a card is overdue when it has a due date before today and is still open. A card in a done column or an archived card is never overdue or *Due soon*.

- "Today" is the date in the instance time zone (`INSTANCE_TIMEZONE`, UTC unless your administrator sets it; see [Instance time zone](../administration/configuration.md#instance-time-zone)), so a card due today is *Due soon* until midnight in that zone, then *Overdue*.
- The Overdue status line and border, the Show chips, the lane counts, the **Overdue** filter and [auto health status](health-status.md) use this rule.
- Two things still follow your personal time zone: the due date's own label (*Due today*, *Due tomorrow*) and the **Due today** and **Due this week** filters, so around midnight a card can match neither **Overdue** nor **Due today**.
- The card list's `?overdue=` API filter applies only the date part, so combine it with the column and archive filters for the full rule.
- The due-soon notification skips cards in a done column too.

**Pinned fields never show a cut-off value.** In a narrow column the field's name shortens first.

- If the value itself does not fit (a long text, or a value that would read as a wrong number, such as `$4` for $4,250), the field moves into the `+N` after the chips. Hover `+N` to read every hidden field in full (screen readers hear them too).
- At Dense, a field with no room shows as `+1` after the status; hover it to read the full `Name: value`.
- In a narrow column the `+1` drops too, so a narrow Dense card can show no field mark at all. The value is still in the card's name for screen readers, and in the card summary and detail panel.

**Status line:** it picks the most urgent of Overdue, then Due soon (within 72 h), then Stale (server-flagged from the card's time in its column against that column's stale threshold). A card [waiting until a date](blocked-cards.md#waiting-until) is not stale until that date, unless an active blocking relation blocks it, and shows a neutral **Waiting until Nov 3** line instead. A card that is on track has none.

- At Comfortable and Standard it is the one lead line under the title. A stale card reads *Stale: 14 days in Review* (whole days since it entered the column, or since it was released from planned, whichever is later; the short *Stale 14d* only when less than 180 px is left after the due date).
- At Dense it shortens to *Overdue*, *Due soon* or the idle days (*39d*).
- <span class="vb-version" title="Added in 1.3">1.3+</span> A blocked card can carry a **Waiting until** date. Until then it stays blocked, but its status line is the neutral *Waiting until Nov 3 · 41d idle* and it is not stale; see [Waiting until a date](blocked-cards.md#waiting-until).
- When a card 2× or more past the stale threshold leads with Overdue, Due soon or Blocked, the idle days join the same line: *Due in 2 days · Stale 43d* (Dense: *Due soon · 43d*).
- A stale card never gets a red border, however long it has been idle. The card face has no "Just moved" badge.

### Show chips

<span class="vb-version" title="Added in 1.3">1.3+</span>

The board's toolbar has three quick-filter chips, **Overdue**, **Stale** and **Due soon**, each with the number of cards on the whole board (on a phone, under the **Filters**, **Lanes** and **View** buttons; see [Board toolbar layout](board.md#board-toolbar-layout)).

- **Click a chip** to hide every card that does not match, in every swimlane and sub-column. There is no **All cards** chip: click a chip that is on to turn it off.
- **Several chips can be on at once** (1.3+): the board shows cards matching any of them (Overdue and Stale together show cards that are overdue or stale).
- **Clear** turns every chip off and leaves the Filters alone.
- **Count:** while any chip is on it reads **Showing X of N cards**. X is the cards the board actually draws (after the chip and the Filters, not counting lanes hidden by lane rules or the View menu; cards in a collapsed lane or column still count); N is the whole board. With no chip on, it reads the board totals (cards and swimlanes).
- **Shareable, not saved:** a chip is kept in the page address (`?show=overdue`, `?show=stale` or `?show=due_soon`, or a comma list such as `?show=overdue,stale`), is not remembered between visits, and combines with the Filter panel.
- Column counts, WIP meters and lane counts keep counting the whole column or lane.
- The colored squares on a collapsed swimlane use the chip swatch colors. The active chip is shown by bolder text and a blue border, not by color alone.
- **Collapse all** and **Expand all** for swimlanes are in the toolbar's [**Lanes** menu](swimlanes.md#the-lanes-menu) *(1.3+; before, a **Collapse all lanes** button in this row and the **View** menu)*. Screen readers announce "Collapsed all N lanes" or "Expanded all N lanes", as does the **Expand all swimlanes** button on the strip that appears when lanes are collapsed ("Collapsed all lanes" when the count is not known).

Fields the card face omits (weight without an active weight limit, and everything Dense drops) still appear on the [card peek](#card-peek) metrics line, for example `Weight 5 · 2 links · 3 files`. The detail panel always shows everything.

**Upgrading from 1.0:** existing boards are migrated to **Dense** until an admin chooses otherwise. Per-user per-field hide preferences from 1.0 (browser-stored) are silently dropped. The admin's setting is the default density for everyone, unless a member sets a personal override (below).

#### Personal density override

<span class="vb-version" title="Added in 1.2">1.2+</span>

Any board member, not just admins, can flip **Use my own density** in **Board Settings → Display** and choose Comfortable, Standard or Dense for their own view. It changes nothing for anyone else.

- The override is stored in the browser (not synced across devices) and is board-scoped. Turning it off, or clearing it, reverts that device to the board's admin-set default.
- A [board preset](filtering.md#board-presets) you apply can set it too, and the Display tab then says which preset set it. An override you set yourself is never attributed to a preset, even when its value matches one.
- When the board has a default preset that sets a density, turning the override off returns you to that preset's density.

Empty cells show a dashed border to indicate they are valid drop targets even when no cards are present.

### Card summary

<a id="card-peek-sheet"></a>

<span class="vb-version" title="Added in 1.3">1.3+</span>

Hold **Shift** and click a card, or focus it and press **Shift+Enter**, to open its editable **summary** (it replaced the 1.2 peek sheet). A plain click, **Enter** or **Space** opens the [detail panel](#card-detail-panel) as in 1.2. On touch, choose **Summary** in the card's [actions menu](#card-actions-menu).

- **Editing:** the summary is a 400 px sheet that does not trap focus. Every pinned field edits in place (a checkbox toggles; a dropdown lists its choices; text, number, date, URL and multi-select open a small editor with **Save** and **Cancel**, and **Escape** closes just that editor). If the card's value changed while the editor was open, the editor keeps what you typed, says what the value is now, and a second **Save** replaces it.
- **Actions:** **Move to…** moves the card and **Open card** opens the detail panel.
- **Placement:** it floats over the grid next to the card's column (or its sub-column), as the detail panel does, without resizing the grid. Below 1280 px, or when the card is not on screen, it sits at the right edge. At 640 px and narrower it fills the screen.
- **Dock to edge:** above 640 px its header has the same button as the detail panel (left of **Close**). The choice is shared (docking one docks the other) and remembered in this browser.

Top to bottom it shows:

- the swimlane name and a **Close** button, then the title and a short description;
- a banner when the card is overdue (**Was due Nov 12**) or stale (**In Review for 39 days**);
- **Status**: the previous column, the current column (marked, with a border and bold text, not color alone) and the next column;
- **Fields**: every custom field on the board, with **Not set** for an empty one, plus the assignee, due date, labels (**None** when the card has none) and when the card last moved (**Never moved** for a card that has not), and, when the board has custom fields, a note such as **2 of 8 pinned to the card**;
- **Open card** (opens the full [detail panel](#card-detail-panel)) and **Move to…** (a column and swimlane picker; shown to people who can edit the card). A picker you have not touched follows the card if someone else moves it while the picker is open.

The open card is marked on the board with the same ring as the detail panel.

- Click or Shift+click another card to swap the summary to it.
- An empty part of the board, **Escape** or **Close** closes it, and focus returns to the card.
- Only one of the summary, the detail panel and the [Activity drawer](board.md#activity-drawer) is open at a time. While the detail panel is open, a click or Shift+click on another card switches the panel.
- Opening a card from a link, the command palette or a relation opens the detail panel directly.

### Card detail panel

<a id="checklist"></a>

Click a card to open its **detail panel** (from the summary, click **Open card**; focus lands on that button when the summary opens). Where it opens depends on the window width.

- **1280 px and wider:** the panel opens next to the card's column (on a column with sub-columns, next to its sub-column), to its right if there is room, otherwise to its left.
    - A small tail on the panel's outer edge points at the card, which gets a thick blue border and ring while it is open. The board is not dimmed.
    - If neither side has room, the card's column is scrolled off to the side, or the card isn't on the board (filtered out, or its swimlane collapsed), the panel opens at the right edge instead.
    - A card scrolled out of view keeps the panel next to its column; the tail becomes a wedge near the panel's top or bottom corner.
- **641 to 1279 px:** the panel opens at the right edge, over a lightly dimmed board.
- **640 px and narrower:** the panel fills the screen, with a **‹ Board** button to go back.

**Dock to edge <span class="vb-version" title="Added in 1.3">1.3+</span>:** above 640 px, **Dock to edge** (left of **×**) keeps the panel at the right edge at any width; the button then reads **Open next to card**. The choice is remembered in this browser, for every card, and applies to the [summary](#card-peek-sheet) too.

**Key facts and section counts <span class="vb-version" title="Added in 1.3">1.3+</span>:** a row of small buttons sits under the card title and stays in view while the body scrolls (on a phone's **Card** tab it scrolls with the card). In order, it shows:

- the card's column, with the [sub-column](sub-columns.md) on a split column (**Build · Review**; the breadcrumb under the title names it too) and the swimlane when the board has more than one
- the assignee and the due date (marked with ⚑ when overdue)
- the card's **Weight**, when the board enforces a weight limit
- a **Priority** other than Medium
- any [pinned custom fields](custom-fields.md) that have a value, such as a deal value

A fact that does not apply is left out. An unset owner, due date or weight is not: if you can edit the card it shows as a dashed button (**Assign to me**, **Add due date**, **Set weight**), otherwise as plain text (**Owner not set**, **Due date not set**, **Weight not set**). A weight of 1 counts as unset, as on the card face.

- **Assign to me** makes you the assignee; **Add due date** jumps to the date field.
- **Set weight** opens a hint (what weight means, and how much of the column's limit is used, for example "17 of 20 used") with a **Suggested 3** button that uses the weight most cards on the board carry. It is saved only when you press it; **Choose weight** jumps to the Weight field.
- **Clicking a fact** jumps to its field: the panel switches to the **Card** tab if needed, scrolls the field to the top, and focuses it (or the section, when you can't edit it). Viewers can use every fact except the column.
- **The column** is the **Review ▾** button (named "Move card: in Review") for people who can move the card, and plain text for others.
- **Overflow:** past two lines, the rest collapse into a **+N** button that expands the row. In a window shorter than 720 px the row is one line, so the details and comment box keep at least half of the panel; the full-screen phone panel shows the facts as 48 px rows instead (see Card panel on a phone below).

**Card panel on a phone** <span class="vb-version" title="Added in 1.3">1.3+</span>**:** the full-screen card panel is laid out for a thumb.

- A row of tabs under the title is always visible: **Card**, **Children** (when the card has children) and **Comments and history** with its count.
- The section chips (**About**, **Progress**, **Links and files**, **Connected**) appear only when the **Card** tab is taller than the screen, and jump to each section.
- On the **Card** tab the key facts are 48 px rows that are easy to tap, and they scroll with the card. On the **Children** and **Comments and history** tabs the key facts stay compact chips.
- A bar at the bottom holds **Move**, **Add** and **Comment**. **Move** opens the move menu, and **Comment** puts the cursor in the comment box. **Add** offers Checklist, Link, File or image and Related card for the sections that are still empty (on the public demo only Checklist).
- If you can't act on the card there is no bar, and on **Comments and history** there is none either (the comment box is already there).
- On the **Comments and history** tab, **Comments**, **Moves** and **Field changes** toggles choose which kinds of history show. At least one stays on, and they keep their setting when you switch tabs and come back.
- If your role can read but not edit, a line at the top of the **Card** tab says so: **View only: you can read**, or **You can read and comment on this card** if you can comment (you can then still add a checklist, link or file).

**Pinned strip <span class="vb-version" title="Added in 1.3">1.3+</span>:** below Next action, up to two items you pinned in **Links and files** show as compact chips with their title and source (for example "Google Sheets"). Click one to open it in a new tab.

If more are pinned, **+N more in Links and files** scrolls to that section. The strip appears only when something is pinned, and it reads the same list as the section, so pinning or unpinning there updates it at once.

**Collapsible sections <span class="vb-version" title="Added in 1.3">1.3+</span>:** below the top of the **Card** tab (parent, blocker, next action, Pinned strip, assignee and due date), the details are grouped into **About**, **Progress**, **Links and files** and **Connected**. **About** starts expanded and the other three collapsed.

- Click a heading (or press <kbd>Enter</kbd> or <kbd>Space</kbd> on it) to expand or collapse it. Which sections you keep open is remembered in this browser for your account and applies to every card.
- A collapsed heading still shows its count, for example **Links and files (3)**, **Connected (1)** or **Progress (2/5)**, then a short summary. **Progress** shows time in the column ("4 days in Review", or "Stale · 16 days in Review"); **Links and files** and **Connected** show the first two names, then "+N". New activity inside only changes the count and summary.
- Jumping to something inside a collapsed section (a key fact, a section chip, or **Why is this stale?**) opens it for that card without changing what you chose.
- A section with something to act on (a field the column still requires, a failed save or load) opens by itself on that card and says it "Stays open while something here needs attention". Once resolved, it stays open until you collapse it.

**Adding a note:** type in the comment box pinned at the bottom of the **Card** tab and press <kbd>Enter</kbd> or **Post**, or press <kbd>R</kbd> to jump to it. The **Comments and history** tab has the same box and shares one draft; posting from either clears both.

After posting, the line above the box reads "Posted · You, just now" with a link to all comments. On a phone, while the keyboard is up, the section chips step aside, as do key facts that are fixed under the title.

**Rich comments <span class="vb-version" title="Added in 1.3">1.3+</span>:** the comment box and **Edit** on your own comment use a rich editor.

- Type `@` to mention someone, use **Insert link** (`http`, `https` or `mailto` only; a typed address stays text), and use **Insert image**, a paste or a drop onto the box for an image.
- An image uploads at once and also appears under **Links and files**; the toast's **Undo** (one per image) removes the file and takes it out of the comment you are writing or editing. Other pasted or dropped files are added to **Links and files**.
- While an image uploads, the box says "Uploading image…"; the image goes where you dropped it, and **Post** and **Save** wait until it finishes.
- If an image's file is removed some other way while you edit, saving says "Images can only show a file attached to this card."; delete the image and save again.
- Canceling an edit that added images asks "Discard the draft and its 2 images?" (with the count), as does closing the card, opening another card from the board, or emptying the box while an unposted comment holds images you added. **Keep editing** is the default (Escape too); **Discard** deletes those images.
- Inline images keep their space while loading, links open in a new tab, and comments written before 1.3 show as they did.
- On the public demo the **Insert link** and **Insert image** buttons are hidden.
- An image added under **Links and files** is never shown inline; that section labels inline images "In description" or "From a comment".

**Links and images in the description <span class="vb-version" title="Added in 1.3">1.3+</span>:** while you edit a description, the toolbar has **Insert link** and **Insert image** (hidden on the public demo; **Insert image** also when uploads are off). A link is `http`, `https` or `mailto`; a typed address stays text.

- A pasted or dropped image uploads at once, appears under **Links and files** as "In description", and the toast's **Undo** removes the file and takes the image out of the draft. Other pasted or dropped files go to **Links and files**.
- Deleting an image from the description asks "Also remove the file from Links and files?"; **Keep file** is the default (Escape keeps it). **Remove file** takes effect on **Save**: the file leaves the list, "Removed image" shows wherever else it is referenced, and the toast's **Undo** restores the file (not the image in the description).
- **Cancel**, or a save that fails, keeps both the saved description and the file. Deleting a comment never removes its files.
- Under an inline image the caption reads "&lt;name&gt; · also in Links and files · Rename" when you may edit the file; **Rename** changes the file's title.
- On the demo, pasting an image says why it can't be added.

**Moving from the Card tab** <span class="vb-version" title="Added in 1.3">1.3+</span>: the first key fact is a bordered button with the card's column, for example **Review ▾** (larger on touch screens). Click it, or press <kbd>V</kbd> anywhere on the open card, to open a **Move to** popover: choose the destination swimlane and column from the dropdowns, then click **Move**.

- **Rules:** under every column the list shows its rules in one line, for example "Needs Design link · Stale after 14 days", even where a column's rules are otherwise hidden. Entry requirements that are turned off are left out. The board's **Move to…** menu, the selection toolbar's **Move to...** and the command palette's **Move card to…** show the same line. The summary's **Move to…** picker shows the chosen column's rules under it; the **Children** tab's Move dialog, and the one in the board's Children view, show it under each column of the child's board.
- **Limits** are enforced as for drag-and-drop. A blocked move's popover names the column and shows the limit's numbers.

    For a soft WIP or weight limit, board admins also get **Move anyway (admin override)** there; the card's assignee gets **Move anyway (assignee override)**, [when enabled](board.md#letting-a-cards-assignee-move-it-anyway) and unless they assigned the card to themselves. Hard WIP limits have no override.
- **Who can't:** Collaborators and Viewers see the column as plain text.

    A Member sees plain text on a card assigned to someone else that they did not create, with the reason, for example "Assigned to Jordan. Ask Jordan or a board admin to move it." That card's **Move to…** menu on the board shows the same sentence instead of the column list.

**Hidden on this board <span class="vb-version" title="Added in 1.3">1.3+</span>:** when the board has [card sections](board.md#card-sections) switched off and this card still holds values in them, one line lists them, for example "Hidden on this board: Weight 3 · Priority High". The values stay saved. Board admins get **Turn back on**, which opens **Board settings → Cards**; everyone else reads the line only.

**Section chips <span class="vb-version" title="Added in 1.3">1.3+</span>:** on a **Card** tab taller than the panel, a chip row stays at the top of the body (a card that fits has none): **About**, **Progress** (checklist done and total), **Links and files** (item count) and **Connected** (relation count).

- Click a chip to scroll to its section, opening it if collapsed; the section you are reading is highlighted.
- The row is one Tab stop: <kbd>←</kbd> and <kbd>→</kbd> move between chips (wrapping), <kbd>Home</kbd> and <kbd>End</kbd> go to the first or last.
- A loading count shows no number. A section with nothing in it has no chip (see below).

**Time per column <span class="vb-version" title="Added in 1.3">1.3+</span>:** **Progress** lists every stay of the card in a column, oldest first, with how long it lasted and when, under one bar split in proportion.

The current stay is in bold and marked **(current)**. If the card comes back to a column, each return says which visit it is and the total time in that column. The total is left out when any stay in that column was not measured.

- **Lanes:** a move to another swimlane in the same column is its own line, **Lane change: East to West**, marked on the bar by a thin line instead of a gap.
- **Blocked time:** each block is listed under the stay it happened in, and drawn in red under the bar.
- **Archived cards** stop at the date they were archived. A restored card starts a new line, **Restored from archive**; the time in the archive is not counted.
- **Not measured** means the card's history does not say how long that stay was, for example after a change made in the Django admin.
- A card with no recorded moves counts from its creation. A card with more than eight stays shows the latest eight, with a button for the earlier ones.

It updates when the card moves, is archived or is blocked, including by someone else. If it fails to load it says so, with **Retry**. Who made each move is on the **Comments and history** tab.

Section headings show item counts, for example **Attachments 2** and **Relations 0** (a zero is shown; a loading or failed count shows no number). The counts update as you add and remove items.

If the comments, the checklist, **Links and files** or the relations fail to load, that section says so for everyone who can open the card, with **Retry**, and never looks empty. The Checklist heading is unchanged.

While the panel is open, click another card to switch to it, or an empty part of the board to close. Escape and **×** also close it, and focus returns to the card.

Cards can't be dragged while it is open. The tail follows the card as you scroll, and the panel returns to the card's column when you stop scrolling or resize.

The panel contains all editable fields in two tabs (three on a card that can have children, which adds **Children** after **Card**):

- **Card** — the parent link, blocker, Next action, assignee and due date, then the sections: **About** (description, priority, labels, custom fields, checks, weight and any extension sections), **Progress** (the column's definition of done, the checklist and **Time per column**), **Links and files**, and **Connected** (relations). The title, key facts, tabs and footer stay in place while details scroll. While checklist, attachments and comments load, those sections show placeholders and **Archive card** waits.
    - <span class="vb-version" title="Added in 1.3">1.3+</span> An empty checklist, **Links and files** or **Connected** shows no heading; one **Add to this card** row has a button for each (**Checklist**, **Link**, **File or image**, **Related card**) that shows the section ready to add to. You only see buttons for what you can add (a viewer sees no row; the public demo shows only **Checklist**). A section still loading or failed to load keeps its heading, and one you emptied stays until you open another card.
- **Comments and history** — the card's discussion thread, then the movement and activity timeline under it. See [Card History](card-history.md).

**Edits by other people:** the open card follows their changes to the title, description, priority, assignee, due date, Next action and pull or merge request link. If you are editing one of the title, description, due date, Next action, link or a text, number, URL or date custom field when it changes, your text is kept and a note says it changed elsewhere: saving replaces it (for the due date or a custom field, on leaving the field or pressing Enter, never on its own), **Use theirs** (title, due date, Next action, custom fields), **Escape** (title, due date, Next action), or **Cancel** (description, link), takes theirs.

**When a change can't be saved:** if a change to the title, labels, assignee, due date or priority is refused or never reaches the server, the field goes back to its saved value (a typed title stays in its field to retry) and a message under the card's header says why, for example "Couldn't save the due date. Check your connection and try again." The message uses the server's reason when it gives one and stays until your next change saves.

**Who can edit:** members can edit the content of cards they created: title, typed Next action, due date, description, priority, labels, custom fields, checks and their plans, weight, and the pull or merge request link.

On someone else's card these are read-only and a note says "Only the card's creator or an admin can edit this card's details." Board owners, admins and moderators can edit any card. Moving, commenting and the checklist have their own [role rules](rbac/roles.md).

Each card belongs to exactly one column and one swimlane. Cards have:

| Field | Description |
|---|---|
| Title | Required; saved when you leave the field or press Enter, or if the card closes or you leave or hide the page first, unless someone else renamed the card meanwhile |
| Description | Rich text with a toolbar (bold, italic, code, lists, heading, blockquote). |
| Priority | `low` / `medium` / `high` / `urgent`; only High and Urgent draw a chip, at Comfortable and Standard |
| Assignee | Any board member |
| Labels | Board-scoped, multi-select; displayed on the card as a neutral chip with the label's color as a dot and the full name |
| Due date | Optional; saved when you leave the field or press Enter, so a date typed digit by digit is saved once, whole (a date you picked is also saved if the card closes or you leave or hide the page first, but a year still being typed is not); **Escape** puts the saved date back; on a card with no date, days before today (in your time zone) are disabled in the picker; shown in the footer at Comfortable and Standard (words, with a flag icon when overdue) and in the status line when it applies |
| Weight | Numeric effort estimate (default 1); on the card face only while the board has an active weight limit |
| Checklist | Sub-tasks with checked state, an optional assignee and due date per item (an item's date is saved when you leave the field or press Enter, or if the card closes or you leave or hide the page first, unless the year is still being typed; **Escape** discards it; if someone else changes it while you are picking, a note shows theirs with **Use theirs**, and only leaving the field saves over it), and a progress bar with a session-only **Hide completed** toggle |
| Attachments | Files up to 10 MB (configurable via `MAX_UPLOAD_SIZE_BYTES`) |
| Comments | Threaded, visible to all board members |

**Yes, but:**

- **Description:** it is stored as markdown. See [Card Descriptions](card-descriptions.md).

**Yes, but:**

- **Checklist:** a line under the add-item field reads "Steps for this card only." (on a card that can have children it adds "For work with its own workflow on another board, use the Children tab."). For that, or a check every card in a column needs, see [Breaking work down: which tool?](breaking-work-down.md)
- **Comments:** type `@` to mention a member. Timestamps are relative ("5m ago", "3h ago") when recent, full date and time when older. See [Rich comments and inline images](#rich-comments-and-inline-images).
- **Edit a comment** *(1.3+)* with **Edit** beside its delete button (Ctrl or Cmd+Enter saves, Escape cancels). It shows "edited", only newly @mentioned members are notified, and the edit is recorded in the card's [history](card-history.md).
- **Drafts** *(1.3+):* an unsent comment is kept for the card until you post it, empty the box or sign out. It stays in that browser tab and is never sent to the server.

#### Next action

*Added in 1.3.* The card panel shows a **Next action**: what happens next on this card. Anyone who can edit the card can type one (up to 200 characters); it shows as plain text and every change is in the card's history. It saves on leaving the field or pressing Enter, and also if the card closes or you leave or hide the page first, unless someone else changed it meanwhile. Two quick changes to it, or to any other card field, are sent one after the other, so the last one wins. If you close the page while both are still being sent, the older one can still win ([#3522](https://gitlab.com/visiban/visiban/-/issues/3522)).

When nobody has typed one, the panel shows, first match wins:

1. the first open checklist item, items assigned to the card's owner first, then by due date;
2. the first open child card, on this board or on another board, by due date (only on a board whose cards can have children, or a card that already has some; elsewhere the rule text under the value leaves this step out).

A line under the value says where it came from (for example "checklist item 4 of 7 · Jae · due Dec 4"). Child cards on a board you can't open read "Linked card you can't open" and name nothing. Next actions planned per check stay in the card's **To finish** section and are not part of this chain.

### Card peek

<span class="vb-version" title="Added in 1.1">1.1+</span>

Hover over a card for 600 ms to open a read-only **peek popover**. It shows:

- the description (rendered markdown), then a **Needs attention** list with every signal in words (Blocked with its reason, Overdue, Due soon, Needed now, Planned, unmet entry requirements, Stale), because the card face draws only the lead one as a word
- the due date, labels, checklist progress (`done / total`), and **Pinned fields** with every populated one in full as `Name: value`
- <span class="vb-version" title="Added in 1.3">1.3+</span> on a board with [checks](dimension-fields.md), how many are done, and up to two that need attention
- the non-pinned custom fields, a metrics line (weight, links and files, the reference link), the child-card progress bar for a parent, and the last-activity timestamp

**Using it:**

- It closes when the pointer leaves the card or any movement begins. <kbd>Esc</kbd> closes only the popover (a second press does what it normally does). Any other non-modifier key, scrolling, switching windows, pressing elsewhere, or opening the card's ⋯ or right-click menu also closes it.
- It never covers the toolbar or filter row, and is not shown while the detail panel is open (closing the panel does not bring it back; hover again).
- Its one control, **Edit**, switches to the editable [summary](#card-peek-sheet). Click the card for the detail panel, or Shift+click for the summary. The footer reads "Shift+Enter to edit · Enter to open".

<span class="vb-version" title="Added in 1.3">1.3+</span> **On a tablet**, press and hold a card for about half a second, then lift without moving, to open the same read-only summary; tap **Edit** for the editable one. Lifting without moving never moves the card; moving while holding drags it. On a phone (below 600 px) a long press opens the card, like a tap; use **Summary** in the [actions menu](#card-actions-menu).

## Card layout

The **Card layout** control in the toolbar's **View** menu switches between two display modes; the menu explains it. Layout sets how cards are arranged, and [Card density](#card-density) sets how much each shows, plus Compact row height and width (above). On a phone (below 600 px) cards are never Compact, so the layout choice applies on wider screens only and density always applies.

| Mode | Description |
|---|---|
| **Expanded** (default) | Full card face with title, label pills, assignee avatar, checklist progress, and a status line (only an overdue card has a colored border) |
| **Compact** | One-line cards, as many across in each cell as the column fits at the density's card width |

**Yes, but:**

- **Compact:** sub-columns use their own width. See [Card aging tint](card-history.md#card-aging-tint).

**Compact line, left to right:** the most urgent signal as a glyph (filled flag overdue, outlined flag due soon, bars stale, or the blocked glyph; a waiting card never shows the stale bars until its date, unless a blocking relation blocks it), the title, a short word ("Overdue", "Due soon", "41d", "3d"), **⇄ Reassign** when the card needs a new owner (just **⇄** when narrow), up to two values (pinned fields with a value, then labels), **+N** for the rest, and the owner's avatar.

- When narrow, the least important items give way first and **+N** counts what is hidden. Board card weight counts in **+N** ("Weight: 3"); hover **+N** to see each hidden item.
- With a mouse or trackpad, a card 320 px wide or more with at most one mark always keeps both values (the word after the title gives way first). On touch, **⇄ Reassign** keeps its word ahead of the values, so a narrow card needing a new owner may show one value.
- Compact cards have no colored border, aging tint or shadow: the glyph carries the state.

<span class="vb-version" title="Added in 1.3">1.3+</span> The first time you see Compact cards with a mark, a one-time note on the **View** button says: "Marks on compact cards: a filled flag is overdue, an outlined flag is due soon, bars are stale, and ⇄ means the card needs a new owner. Press and hold, or hover, a card for details." It takes no focus; **Got it** or Esc closes it, and it is not shown again on your account.

A dragged Compact card leaves a dashed, title-only outline in the cell, and the card under your pointer keeps its width. Hovering shows the **⋯** menu button left of the avatar.

The preference is stored per user in `localStorage` under the key `user:prefs:card-layout` and persists across boards and sessions.

## Extension sections in card details

<span class="vb-version" title="Added in 1.3">1.3+</span>

Experimental. An installed extension (for example an Enterprise module) can add a read-only section to a card's **Card** tab: last in **About** (after Weight) unless the extension asks for **Progress** or **Connected** instead.

Each section has its own heading and shows plain label and value rows. Without an extension nothing is shown, and the tab looks as it always has.

## Drag and drop

Cards are dragged between cells using @dnd-kit. Updates are **optimistic**: the UI moves the card immediately and rolls back if the API call fails.

Every drag that changes column or swimlane creates a `CardMovement` audit record automatically.

While you drag, the card tilts slightly and lifts, and the cell under it gets a dashed outline and tint. A cell that would go over a limit shows the reason in text before you drop. With reduced motion turned on in your system settings, the tilt and lift are dropped.

**Refused cells are marked as you pick a card up**, with a light amber fill and a short reason on the cell's bottom edge (never covering a card):

| Reason | Meaning |
|---|---|
| **WIP 5/5** | Over a limit |
| **Will refuse: needs Design link** / **Will refuse: 2 unmet** | Entry requirement, one or more fields missing |
| **Will refuse unless overridden: needs Design link** / **2 unmet, can override** | A Block rule you could override |

- Each reason has a warning icon, or a blocked icon for a hard limit no one can override.
- Cells that would only warn are not marked. Hovering a marked cell shows the full reason; the cell's tooltip and screen readers hear every missing field.
- With the keyboard, the pickup announcement says how many will refuse and names every missing field, for example "Card 'Logo lockup' picked up. Review will refuse it: needs Design link." or "Card 'Fix login' picked up. 2 columns will refuse it. Unmet: Design link, Estimate."
- This is a prediction: the board still checks the move when you drop, and a refusal gives the usual message.
- A card's **Move to** menu (the only way to move a card on a phone) shows the same reason beside a refusing column's name, and screen readers hear it. You can still pick it; the board checks the move.

### Touch screens

> **Changed in 1.2** — on a tablet, **press and hold** a card for about a quarter of a second, then drag it. A quick swipe scrolls the board instead, so you can still pan a wide board with one finger. The same press-and-hold picks up a column header or swimlane handle (board admins) and reorders custom fields in Board Settings.

To move a card without dragging, open it and tap the column button at the top of the panel, for example **Review ▾**. Or tap the **⋯ More actions** button on a selected card, or on the card you just closed, and choose **Move to…** from its [actions menu](#card-actions-menu).

On a phone (below 600 px) cards are not draggable; use Move as above. A Bluetooth mouse paired with a tablet drags exactly as on a desktop.

### Phone layout

<span class="vb-version" title="Added in 1.3">1.3+</span>

Below 600px wide the board shows one column at a time instead of the grid. A row of column buttons (color dot, name, card count) selects the column; scroll it sideways if the columns do not fit. Under it, the selected column's limit line and meter appear when the column has a limit.

The limit line shows the card count against the WIP limit (a blocked icon when a hard limit is exceeded) and, over a weight budget, **Weight** total/budget. A column with a policy shows a **Policy** button for everyone; board admins can edit the policy from there.

Swimlanes stack. Each lane's band shows its name and how many cards it has in this column ("2 here"); tap it to collapse or expand.

- A second line shows up to two Band field values, a **Show N more** button for more (the same lane details, one column wide), the overdue and stale counts, the [row limit](swimlanes.md#swimlane-limits) line and the rollup total.
- **Add card** (people who can edit, in columns that allow new cards) and the health control (board admins set it; others see it read-only) stay in view.
- **Edit**, **Focus** and **Move earlier** / **Move later** are behind **Lane actions**.
- Board admins also get **Column actions** beside the column's limit line (**Column settings**, **Delete column…**, **Move earlier** / **Move later**), and **Add swimlane** and **Add column** at the end of the board. They open the same dialogs as on a larger screen.
- The Show chips sit in one row that scrolls sideways.

Cards cannot be dragged at this width. Tap a card to open it, then tap the column button, for example **Review ▾**, or use the **⋯ More actions** button on a selected card (see [Touch screens](#touch-screens)). Reordering, a drag on a larger screen, uses buttons instead:

- **Move earlier** / **Move later** in **Column actions** move the selected column one place (board admins).
- **Delete column…** in **Column actions** opens the same delete confirmation as the column menu on a larger screen (board admins).
- **Move earlier** / **Move later** in **Lane actions** move the lane one place (board admins).
- **Move earlier** / **Move later** in the card's summary, and on a phone in the card detail panel a tap opens, move the card one place within its lane and column (people who can edit). With a filter on, the step counts only the cards the filter shows, so the card always moves past a card you can see.

Each is disabled at the first or last place and saves the same way a drag does, so everyone on the board sees the new order.

At this width the header is two lines and the toolbar has labeled **Filters**, **Lanes** and **View** buttons that open bottom sheets, with the quick filters under them (see [Board toolbar layout](board.md#board-toolbar-layout)) *(1.3+; before, one row of icon buttons)*. Every header and toolbar control, and every control inside the sheets, menus, drawers and panels they open, is at least 44px tall and wide. There is no pencil beside the board name: tapping it opens the board switcher, and board admins rename from **Board actions → Rename board**.

### Board panning

Hold **Space** and drag to pan the board in any direction. This helps on dense boards where the visible area is smaller than the full grid. Release Space to return to normal drag-to-move mode.

Space on a focused card opens the card instead of panning, and Space inside a dialog, card or popover presses the focused control; otherwise Space pans.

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

**When an edit is refused:**

- **Assign to...**, **Priority...**, **Archive** and **Delete:** a member can act only on cards they created (a moderator or admin on any card).
- **Move to...:** any member can move an unassigned card; a card assigned to someone else is refused unless you created it or are its assignee.
- **No selected card can take the action:** its button is dimmed but focusable. Hover it for the reason (screen readers announce it on focus); click, tap, Enter or Space shows it in the toolbar's message area (for example "2 of 2 cards could not be assigned — you can only assign cards you created.") without sending anything.
- **Only some can:** the action runs on the rest (for **Delete**, the confirmation says how many will be skipped), and the message counts the skipped cards as failed with the same reason. The selection stays.
- The card right-click menu and command palette give the same reasons.

Press **Escape** or click the **×** button to clear the selection. Selection is also cleared when starting a drag or opening a card detail panel.

Bulk operations are available only to users with the **member** role or above. On a phone-width screen the toolbar wraps onto more than one row and the **×** button stays in its top-right corner; on touch devices its buttons and menu items are at least 44px tall.

**Yes, but:** each bulk action calls the existing individual card API endpoints, so each card succeeds or fails on its own.

- When some cards fail, a message in the toolbar says how many failed and why, and the selection stays so you can retry. This applies to Move, Assign, Priority, Archive, and Delete.
- Assign, Priority, Archive, and Delete fire their requests concurrently via `Promise.allSettled`. **Move to...** runs sequentially instead, to avoid database deadlocks from concurrent position-reorder transactions.

## Notifications

<span class="vb-version" title="Added in 1.3">1.3+</span>

Short notices appear at the bottom center of the screen for: a refused move, an import result, an archived or unblocked card, a preset you just applied (with **Undo**), a card link that no longer points to a card on the board, a card action result, the confirmation after joining from an invite, or (on the shared demo) a change that cannot be saved. Up to three show at once, the most important nearest the bottom. With the bulk action toolbar showing, notices sit just above it.

**How long they stay:**

| Notice | Stays |
|---|---|
| Success | 4 seconds (5 for "Card archived") |
| Other information | 6 seconds (8 for import and preset notices, 20 for a preset applied from a link) |
| Warning | 8 seconds (4 for a card no longer on the board) |
| Refused move | Until you dismiss it or make another move |
| Failed card action, "You've joined" confirmation | Until you dismiss it |

- **Pausing:** hovering a notice, tabbing into it, or switching browser tabs pauses the countdown, which restarts when you come back.
- **When more than three arrive**, a less important notice makes room (a refused move is never pushed out), and a **+N waiting** line counts the rest.
- **Dismissing:** every notice has a **×**. Press **Tab** from the board to reach notices; **Escape** dismisses the focused one and returns focus.
- **Screen readers** hear each once, politely, except refused moves and failures (right away). A notice raised inside the card detail panel (for example after **Unblock card**) is announced by the panel only.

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
| **Why is this stale?** *(1.3+)* | Opens a dialog for that card (a bottom sheet on a phone) with its exact age in the column | Not shown |
| **Copy link to card** | Copies a link that opens this card | Select one card |
| **Move to… ▸** | Moves to a column (the card keeps its swimlane), or one place earlier or later in its cell | Moves each card to a column |
| **Assign to… ▸** | Sets or clears the assignee | Same, for each card |
| **Set priority ▸** | Sets the priority | Same, for each card |
| **Block card…** / **Unblock card** | Opens the card with the [block form](blocked-cards.md) ready | Select one card |
| **Archive card** | Archives the card | Same, for each card |
| **Delete card…** | Asks first, then deletes | Same, for each card |

**Yes, but:**

- **Why is this stale?:**
    - The dialog reads, for example, *This card has been in Review for 14.2 days. Cards in Review are marked stale after 14 days. Moving it to another swimlane or sub-column doesn't restart the clock.*
    - It names the source as *set on this column* or *board default*, never a person.
    - Board admins see *14.2 days in Review, stale after 14 days (set on this column)* and a **Change** link that opens Board settings > Rules & limits with that column's days field focused.
    - A card released from planned counts from its release date and says so.
    - Listed only on a stale or near-stale card.

- Items you cannot use stay in the menu, dimmed, with the reason underneath (for example *Viewers can't block cards*, *Select one card*, or the maintenance or shared-demo notice). **Why is this stale?** is the exception: it is left out unless you act on one stale or near-stale card. On the shared demo, **Block card…**, **Archive card** and **Delete card…** are dimmed, and the detail panel does not offer them at all.
- Copy link and Delete confirm with a notification. Move, Assign and Priority are only announced to screen readers on the board; from the Summary, History, Analytics or Lens views they notify too. Archive shows "Card archived".
- Use <kbd>↑</kbd> / <kbd>↓</kbd> to move, <kbd>→</kbd> to open a submenu, <kbd>←</kbd> to close it, and a letter to jump to the item starting with it. <kbd>Esc</kbd> closes a submenu, then the menu, and returns to the card; after opening with <kbd>V</kbd>, one <kbd>Esc</kbd> closes it.
- The menu is not offered while a detail panel is open; use the [command palette](keyboard-shortcuts.md#card-actions-in-the-command-palette).
- When some cards in a multi-card action fail, a notification says how many and why until you dismiss it, and the selection stays, as in [bulk card operations](#bulk-card-operations).

## Rich comments and inline images

<span class="vb-version" title="Added in 1.3">1.3+</span> A comment can hold links with link text, @mentions and images. Every comment written before 1.3 looks exactly as it did: its text is shown as typed, with @mentions highlighted, and characters like `*`, `#` or `1.` are not turned into formatting.

- **Images** are files in the card's [Links and files](links-and-files.md).
    - An image in a comment shows at most 360 px wide, with its name and "also in Links and files" under it; select it to open it in the image viewer (Escape closes it; the viewer has Download and Open in new tab; Ctrl/Cmd-click or middle-click opens the file in a new tab).
    - An image only ever shows on its own card: copied to another card it shows **Removed image**.
    - If the file is removed from Links and files, the comment shows **Removed image** in its place, and a comment imported from a board file shows **File not included**, because a JSON import brings no files.
- **Links** open in a new tab. Only `http`, `https` and `mailto` links are links; anything else shows as plain text.
- **Mentions** notify the same way as in a plain comment. A username is read whole, so `@ana.lee` notifies `ana.lee` ([mention rules](notifications.md#mention-notifications)).
- **Writing one:** use the card's comment box (see [Rich comments](#card-detail-panel) above) or the [API](../api/cards.md#rich-comments).

**What other places show.** Email notifications, webhooks and share links carry no comment text, so nothing changes there. [MCP](mcp-server.md) comment tools return the text with `body_format` (`plain` or `markdown`); images there are `attachment:<id>` references, never file links. Extensions listening to the notification signal receive `comment_body_format` with the comment text ([API](../api/cards.md#rich-comments)).

**Public demo.** On the shared demo, comments are read-only, and a card description cannot gain a link or an image: saving one shows "This is a shared demo — links and images can't be added here." Text already on the demo boards keeps showing, and on the demo any link in a description shows as plain text (before 1.3 a description typed as `[text](url)` showed as a clickable link there).

