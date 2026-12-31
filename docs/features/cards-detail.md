# Open and read a card

Where the card panel opens and what it shows at the top.

Part of [Cards](cards.md).

## Card detail panel


Click a card to open its **detail panel** (from the summary, click **Open card**; focus lands on that button when the summary opens). Where it opens depends on the window width.

- **1280 px and wider:** the panel opens next to the card's column (on a column with sub-columns, next to its sub-column), to its right if there is room, otherwise to its left.
    - A small tail on the panel's outer edge points at the card, which gets a thick blue border and ring while it is open. The board is not dimmed.
    - If neither side has room, the card's column is scrolled off to the side, or the card isn't on the board (filtered out, or its swimlane collapsed), the panel opens at the right edge instead.
    - A card scrolled out of view keeps the panel next to its column; the tail becomes a wedge near the panel's top or bottom corner.
- **641 to 1279 px:** the panel opens at the right edge, over a lightly dimmed board. A phone held in landscape (touch, up to 1023 px wide and 480 px tall) is the exception: the panel fills the screen (see below).
- **640 px and narrower:** the panel fills the screen, with a **‹ Board** button to go back.
- **A phone in landscape** (touch, up to 1023 px wide and 480 px tall): the panel fills the screen with no **‹ Board** button (use **×**), no **Dock to edge**, and two fixed lines: the title and card actions, then the tabs with **Move** and **Comment**. Everything else scrolls in one body.

While the panel is open, click another card to switch to it, or an empty part of the board to close. Escape and **×** also close it, and focus returns to the card.

Cards can't be dragged while it is open. The tail follows the card as you scroll, and the panel returns to the card's column when you stop scrolling or resize.

**Dock to edge <span class="vb-version" title="Added in 1.3">1.3+</span>:** above 640 px (not on a phone in landscape), **Dock to edge** (left of **×**) keeps the panel at the right edge at any width; the button then reads **Open next to card**. The choice is remembered in this browser, for every card, and applies to the [summary](cards.md#card-peek-sheet) too.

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
- **Overflow:** past two lines, the rest collapse into a **+N** button that expands the row. In a window shorter than 720 px the row is one line, so the details and comment box keep at least half of the panel; the full-screen phone panel, held upright, shows the facts as 48 px rows instead (see Card panel on a phone below). A phone in landscape is full screen too, but its facts take up to two lines, not one.

**Card panel on a phone** <span class="vb-version" title="Added in 1.3">1.3+</span>**:** the full-screen card panel is laid out for a thumb.

- A row of tabs under the title is always visible: **Card**, **Children** (when the card has children) and **Comments and history** with its count.
- The section chips (**About**, **Progress**, **Links and files**, **Connected**) appear only when the **Card** tab is taller than the screen, and jump to each section.
- On the **Card** tab the key facts are 48 px rows that are easy to tap, and they scroll with the card. On the **Children** and **Comments and history** tabs the key facts stay compact chips.
- A bar at the bottom holds **Move**, **Add** and **Comment**. **Move** opens the move menu, and **Comment** puts the cursor in the comment box. **Add** offers Checklist, Link, File or image and Related card for the sections that are still empty (on the public demo only Checklist).
- If you can't act on the card there is no bar, and on **Comments and history** there is none either (the comment box is already there).
- On the **Comments and history** tab, **Comments**, **Moves** and **Field changes** toggles choose which kinds of history show. At least one stays on, and they keep their setting when you switch tabs and come back.
- If your role can read but not edit, a line at the top of the **Card** tab says so: **View only: you can read**, or **You can read and comment on this card** if you can comment (you can then still add a checklist, link or file).
- Turn the phone sideways and the card still fills the screen. The title and card actions are on one line, and the tabs, the column button (**Move**) and **Comment** are on the next. Everything else scrolls, and fields sit side by side. The comment box shows when you tap **Comment**. **Archive card** and **Delete card** are at the end of each tab. Turning the phone keeps the tab you were on and anything you were typing.

**Pinned strip <span class="vb-version" title="Added in 1.3">1.3+</span>:** below Next action, up to two items you pinned in **Links and files** show as compact chips with their title and source (for example "Google Sheets"). Click one to open it in a new tab.

If more are pinned, **+N more in Links and files** scrolls to that section. The strip appears only when something is pinned, and it reads the same list as the section, so pinning or unpinning there updates it at once.

**Collapsible sections <span class="vb-version" title="Added in 1.3">1.3+</span>:** below the top of the **Card** tab (parent, blocker, next action, Pinned strip, assignee and due date), the details are grouped into **About**, **Progress**, **Links and files** and **Connected**. **About** starts expanded and the other three collapsed.

- Click a heading (or press <kbd>Enter</kbd> or <kbd>Space</kbd> on it) to expand or collapse it. Which sections you keep open is remembered in this browser for your account and applies to every card. On a card long enough to show the section chips above the sections, the **About** heading is not repeated under them, so there is nothing to click to collapse an open **About**; the heading is there on a shorter card and while **About** is collapsed.
- A collapsed heading still shows its count, for example **Links and files (3)**, **Connected (1)** or **Progress (2/5)**, then a short summary. **Progress** shows time in the column ("4 days in Review", or "Stale · 16 days in Review"); **Links and files** and **Connected** show the first two names, then "+N". New activity inside only changes the count and summary.
- Jumping to something inside a collapsed section (a key fact, a section chip, or **Why is this stale?**) opens it for that card without changing what you chose.
- A section with something to act on (a field the column still requires, a failed save or load) opens by itself on that card and says it "Stays open while something here needs attention". Once resolved, it stays open until you collapse it.

## Extension sections in card details

<span class="vb-version" title="Added in 1.3">1.3+</span>

Experimental. An installed extension (for example an Enterprise module) can add a section to a card's **Card** tab: last in **About** (after Weight) unless the extension asks for **Progress** or **Connected** instead.

Each section has its own heading and shows plain label and value rows. Without an extension nothing is shown, and the tab looks as it always has.

If the extension allows it, some of those values can be edited in place. A field you may edit shows a control, and it saves by itself as a [custom field](custom-fields.md) does: a choice when you pick it, text and numbers as you type, a date when you leave the field. **Saved** or **Couldn't save** appears under it, with the reason if there is one. A field you may not edit stays plain text.

- **Who can edit:** members and above, or only a higher role if the extension says so. A member can edit only on cards they created, as for the rest of the card. An archived card can't be edited.
- **Two people at once:** the last change to a field wins. If someone changes a field while you are typing in it, your text is kept and **Use theirs** takes theirs.
- **History:** an edit adds **Extension details edited**, with who and when, to the card's [history](card-history.md). It doesn't say which section or value changed.
