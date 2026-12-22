# Break a card into child cards

<span class="vb-version" title="Added in 1.3">1.3+</span>

Give a card child cards on another board when the work needs its own workflow.

**Why it matters:** the parent shows progress without anyone copying status between boards.

## Child cards setting

<a id="child-cards"></a>

Cards can be linked parent to child across boards, and the hierarchy is two-tier by design:

- A board whose cards can have children is a **parent board**, and the child cards live on another board.
- A board with that setting off is an ordinary board that can *hold* children. It is a child board only once it holds children, or when another board names it as its default child board.
- A card is never both a parent and a child, so each card stays within two tiers.

To back up or move boards with the links between their cards, [export their group](export-import.md#export-a-group-of-boards) (1.3+); a single board's export has no links. To decide between a child card and a checklist item, see [Breaking work down: which tool?](breaking-work-down.md).


A board admin chooses which one in **Board settings → Rules & limits → Child cards** with the **Cards on this board can have children** switch.

It is off by default, so every existing board stays an ordinary board and nothing changes until an admin turns it on. Boards that never use hierarchy are never asked to pick a role. Other members see the choice as a read-only line.


The switch can be refused, and then it stays focusable but dimmed. Only turning it **on** can be refused. Activating it moves focus to a **"A child can't also have children"** list that says why:

- Cards on this board are children of cards on another board. **Show the N cards** closes settings and filters the board to them (Parent: Any parent).
- Another board names this one as its default child board, with a **Change on \<board\>** link when you administer that board, or "Ask an admin of that board".

Fix the cause and the line clears. If the server still refuses, the reason shows under the switch; if the check itself fails, "Couldn't check whether this can change" appears with **Retry**.


**Turning it off when cards already have children.** An inline confirm under the switch reads **Turn off children on \<board\>?** and says, for example, "9 cards here have children. They keep them and stay linked, and the tab and rollup stay on those 9 cards. The 9 can still Add child; no other card can get children."

- **Keep it on** cancels; **Turn off** saves.
- Focus starts on **Turn off**. Escape cancels and returns focus to the switch, but does nothing while the change is saving.
- With no such cards, the switch turns off at once.

Afterward, each card that still has children keeps its Children tab, rollup, **Add child** and **Link existing** until its last child is unlinked, moved away or deleted.

The board can still be chosen as another board's child board, and a card on it can be linked as a child while it has no children of its own. A card is never both a parent and a child, so the hierarchy stays two tiers per card.


On a card that has children, the card-detail header shows a **Parent chip** (named by the board's parent name, with the child count) that opens the Children tab.

On the board, a parent card's footer shows a child count such as `1/3`, with a blocked count when a child is blocked. Rest the pointer on the card, or press Shift+Enter, to see the progress bar in the card summary, where "Work moved N ago" and "Work idle" stay current without a reload.

Blocked children that [wait until a date](blocked-cards.md#waiting-until) are named ("3 blocked (1 waiting)") and never make the work idle.


### What a parent card is called

While **Cards on this board can have children** is on, a board admin can name the parent cards under **What do you call a parent card on this board?**: a **Singular** and a **Plural** field, for example "Initiative" and "Initiatives".

Both start empty, so the board says "Parent". The **Opportunity**, **Initiative** and **Release** suggestions fill both fields; choosing the active one again clears them. Any text works, up to 24 characters.


The name appears in two places: on a child card, the parent row is labeled with the parent board's singular name once a parent is linked; and in **Link a parent card**, the line under the Board picker reads, for example, "Pipeline calls these Initiatives". The word "Children", the Children tab, the rollup, the Parent filter and the public share link never change.

## Parent card (child side)

A card on a board whose cards cannot have children can be linked to one **parent** card on another board. The parent's own columns and this card's columns stay independent: moving one never moves the other.

An archived card cannot be linked to a parent and its Needed cannot be changed; restore it first. Unlinking a parent or child still works on an archived card (*since 1.3*, #1957).

- **Link a parent.** The **Parent** row at the top of the card details reads "Not linked" with a **Link a parent** button, for members and admins, when you belong to at least one parent board.
    - The picker lists those boards in a **Board** select; search by title or card number, then choose **Link to** *card* (Up, Down and Enter work).
    - Cards that can't be chosen stay listed with the reason, such as "Its children are on Onboarding" (a parent's children all live on one board) or "Has 100 children (the limit)". A card you can't open is never listed.
- **Siblings.** When the parent has two or more live children on this board, the Parent row reads, for example, "2 of 5 siblings done".

    A child counts as done in a done column unless it is blocked, the rule the parent's Children tab summary uses, so the two never disagree. Archived children and children on other boards are not counted. The line is not shown for a parent you can't open.
- **On the card face.** A linked card shows one line above its title with the parent's title. The compact card layout shows no parent line, and no lock for a hidden parent.
- **A parent you can't open.** When the parent is on a board you don't have access to, the card face and the Parent row show only "Linked card you can't open", with a lock. No title, board or column is shown.
- **Unlink.** The **Unlink** button on the Parent row removes the link at once, without asking. It changes nothing else about the card.
    - A toast offers **Undo**, which links the same parent again; you can also link it again from the picker. Undo is offered on both sides of the link.
    - For a parent you can't open, the toast has no Undo, because you have no access to the parent's board and so can't link to it. The same holds for a visible parent whose board you can't link to: no Undo. Use **Link a parent** where you can.
    - If Undo fails, the toast says "Couldn't link \<card\> again". Both cards record the link and the unlink in their history.
- **Live.** When someone links, unlinks, renames or moves a parent, the parent line updates for everyone on the child board; the sibling line updates when a sibling moves column, is archived, restored, blocked, unblocked, deleted, linked or unlinked.

Public share links show no parent line. On a phone the picker opens as a full-screen sheet with **‹ Card** and **Close** that shrinks above the on-screen keyboard. A parent's children are shown on its [Children tab](#children-tab-parent-side).

### Default child board and Add child

A parent board can name a **default child board**: the board where **Add child** on one of its cards creates the new child card, in that board's first column and first lane.

It is a preference, not a link, so setting, changing or clearing it never moves or unlinks an existing child. A parent's children always stay on one board: once a card has children, Add child uses their board, and a default change only applies to parents with no children yet. Different parents on one board may still use different child boards.


- **Who can set it:** an admin of both boards.
    - In **Board settings → Rules & limits → Child cards**, the **Default child board** select appears while the switch is on and lists the boards you administer; any that fail the rule below appear disabled, with the reason. Choose **None (ask each time)** to clear it.
    - The select and the Add child chooser list at most 100 boards, by name, always including the current default; above that they say, for example, "Showing 100 of 240 boards, by name."
    - Clearing needs admin on the parent board only. The same value is writable through the board PATCH API.
- **Which boards qualify:** a board whose cards cannot have children, that has at least one swimlane, and whose first column allows card creation. A board named as another board's default cannot turn on "cards can have children" until that default is cleared.
- **Boards that can't take children yet:** a board you can add cards to (for the Rules select, one you administer) that fails that rule still appears in the select, after the boards you can pick, grayed out with what to fix under its name.
    - The reasons are "Add a swimlane first", "Its first column doesn't allow new cards" or "Add a column first". The keyboard skips these boards.
    - When they are the only boards, Add child shows no select: it says "No board can take new children from \<board\> yet. Fix one of these first, or ask a board admin to." and lists each under "Can't take children yet:".
    - If the current default no longer qualifies, the Rules select keeps it by name, marked "Current default". Boards whose own cards can have children are never listed.
    - When more boards than shown can't take children, a line reads "Showing N of M boards that can't take children yet, by name."
- **Turning children off** on the parent board clears its default.
- **Deleting the child board** clears the default; Add child then asks which board to use. Each parent that lost children records "N children removed: their board was deleted", and each child of a deleted parent board records "Parent removed: its board was deleted". The deleted board is never named in that history.
- **Add child chooser:** a card on a parent board with member access or above shows an **Add child** button on its Children tab. It opens a dialog (a full-screen sheet on a phone) titled **Add child to \<board\>**.
    - The dialog has the line "Parent: \<card title\> · \<column\>".
    - Under **Title**, a line reads "A child card has its own workflow on another board. For a simple to-do, use the checklist." (see [Breaking work down: which tool?](breaking-work-down.md)).
    - With a default, the board is preselected and the button reads **Add to \<board\>**; without one, members see **Choose a board** and the button stays disabled until a board and a title are given. Admins of both boards also get **Use \<board\> as the default for \<this board\>**.
    - Once a card has children, the select is replaced by the board they are on; if you cannot open that board, Add child is unavailable. If the boards cannot be loaded, the dialog offers **Retry**.
    - An archived card cannot get new children ("This card is archived. Restore it before adding children."; the server refuses with `parent_archived`), with one exception: a card that was once its child and was unlinked may be linked back, so an unlink can be undone.
- **Delete confirm:** the confirm for deleting a board that holds children of cards on other boards says how many parents lose them, naming the parent boards you can open and "another board you can't open" for the rest.

### Planned children

<a id="planned-child"></a>

A child can be work you already know the parent will need at a **later stage**, for example a workshop needed once the parent reaches Proposal. Such a child is a real card in the child board's first column (To do), but it is **planned**: it waits quietly until it is needed.

- **Needed.** Add child accepts an optional **Needed** value: **Now** (the default) or a column on the parent's board after the one the parent is in. Through the API this is `needed_at_column` on `POST .../children/`.
    - Add child also takes an optional **Due date**; while Needed is a later column it reads "Inactive while planned", because the date counts only once the work is pulled or the parent reaches that column.
    - With a later column chosen, a hint suggests splitting work with a lead time into its own task needed one column earlier (for example "Book Proposal workshop" at Qualify, "Proposal workshop" at Proposal).
    - On a phone the Needed choices open as a bottom sheet.
- **Inactive date.** A planned child's due date is saved but does not count: the card is left out of Overdue, Due soon and Stale until released, everywhere the server works these out (board and card reads, the stale digest, the due-soon notification, lane health, Analytics' **Needs attention** list, a public share link's Stale flag) and in the board view itself. Export and MCP carry the date but no Stale or Overdue value. Every other card, To do included, keeps its date as before.
- **Public share link.** The share page shows a card's plain due date and never works out Overdue, so a planned child cannot look overdue there. The share link carries no planned field.
- **On the parent's Children tab.** A planned child's row reads "Planned for a later stage" (with "Dec 4, counts once needed" when it has a date), or "Dec 4 passed while planned" in warning text once the date has passed, never Overdue.
- **Planned filter.** On a board with planned children, the filter panel has a **Planned** row after Due date: Any, **Hide planned** or **Only planned**.

    An active row adds a removable chip ("Planned: hidden" or "Planned: only"), and the value is kept in saved filters like any other filter. Nothing is hidden by default, and column counts and WIP meters still count the whole column. The row stays while its value is not Any, even when no planned card is left.
- **Moving a planned child.** Moving it out of To do (from card detail or the parent's Children tab) pulls it, so its date counts at once.

    When that date has passed, the Move popover notes "Its date, Dec 4, has passed. It will be overdue once moved."; it is a note, not a confirmation. A move within To do, or to a done column, shows no note.
- **Release.** The child stops being planned when the parent reaches that column **or skips past it**, or when someone pulls the child out of To do.

    The release is stored, so a parent moving back never makes the child planned again. After release, Stale is measured from the release, not from the child's last move. A released child (by its parent, a column delete, or setting Needed to Now) reads "needed now" until it leaves To do.
- **Reordering columns.** If an admin reorders the parent's board so a child's column now sits at or before the parent's current column, the child is released at once. Any other reorder leaves it planned.
- **Renaming** the column changes nothing. **Deleting** it makes the child "Needed: Now", with a history note, and releases it: its Stale clock restarts then.

    Setting a planned child to Now by hand does the same; a child already released keeps its release time. **Unlinking** the child, or deleting the parent's board, removes the link and the plan, so any stored date counts at once.
- **Changing Needed by hand.** Card detail shows a **Needed** field on a child that is planned or waits in To do, next to its due date, which reads "Inactive while planned" while the child is planned.
    - If you can't open the parent's board, it shows "Planned for a later stage" and offers only Now.
    - Through the API (`POST .../cards/<id>/needed/`), this needs member access on the child's board.
    - Choosing a column also needs member access to the parent's board, and the child must still be in its board's first column; anyone may set it back to Now. The stored date is kept either way.
- **On the parent card.** The card shows a child count such as `2/5` with the other footer counts. The card summary draws planned children as dashed segments and counts them on their own ("2 planned · work moved 1d ago"); "No work started" and "Work idle" describe only the work needed now. Warning text reads "Qualify: 1 child not started" when the parent reached a child's column and the child has not started, and "1 planned date has passed: Dec 4" when a planned date went by.
- **History.** The child's history records each change into or out of planned: created planned, released (by the parent or by a pull, with the date that now counts), Needed changed by hand, and Needed reset because its column was deleted. These entries never name the parent, its board, its column or the person who moved it, because the reader may be unable to open the parent's board.
- **Who sees what.** Every reader of the child sees whether it is planned or needed now. The column name (`needed_at_column_name`) is shown only to someone who can open the parent's board; anyone else sees "planned for a later stage".
- **Needed now, on the card.** A child released by its parent reads "Needed now: parent is in Proposal" to someone who can open the parent, and "Needed now: the parent moved on" to anyone else. A child whose plan was cancelled, or whose parent's release was overridden (the Needed column was deleted, or Needed was set to Now), reads a plain "Needed now". Through the API, `needed_now_reason` is `parent` or `cancelled`.

## Children tab (parent side)

A card on a parent board has a **Children** tab between **Card** and **Comments and history**, with the number of its children in the tab name. The tab is a filtered view of the child board, scoped to this card: the children stay ordinary cards on their own board, with that board's columns, colors, WIP limits and history.

- **Summary:** "2 of 5 done", the number blocked, "Work moved 1d ago" (the newest move among the children), and a bar split into done, doing, blocked, to do and planned.
    - Planned is a dashed segment, counted "N planned" beside the summary and read "N planned for later columns" by screen readers. A child planned for a later parent column counts as planned, not to do, exactly as in the card footer; blocked and done beat planned, which beats to do.
    - A child in a done column counts as done unless it is blocked; a blocked child is one with a manual block or an open blocking relation.
- **Add child** and **Link existing** (member on both boards). Add child opens the dialog above.
    - Link existing searches the child board's cards; a card already a child of another parent is listed but disabled, naming that parent only when you can open its board.
    - With no children and no default child board, it offers the boards Add child would plus those whose first column doesn't allow new cards, since linking creates nothing. Boards with no columns or no swimlanes are not offered.
    - Both lists stop at 100 boards; when cut, a line reads "This list may be incomplete. Boards you can link from may be missing."
    - On an archived card both buttons are disabled ("This card is archived. Restore it before adding or linking children."), except that a card once its child and unlinked may be linked back.
- **The scoped board:** each column shows this card's children and how many cards the whole column holds ("1 of 9 on Delivery · limit 5"). A column with a WIP limit also shows the child board's meter for the whole column, warning-colored when over.
    - Each child shows the child board's card face: title, up to two labels (then "+N"), priority in words when not Low, due date (danger text when overdue), how long it has been blocked, and owner.
    - Below the board, a line says how many other cards the view hides. **Movement history of these children** opens the child board's History filtered to this card's children.
    - **Flow analytics of these children** (*new in 1.3*) opens the child board's [Analytics](analytics.md) with its Parent filter set to this card (only when you can open the child board). **Open on Delivery** opens the child board with that Parent filter.
    - Side by side needs a Children tab at least 800px wide, which the 540px card sheet never gives, so it (like a phone) shows one column at a time via column buttons, with the limit line under them ("1 of 3 on Delivery are this card's · limit 4").
- **Move:** each child has a **Move** button listing the child board's columns with their counts and, <span class="vb-version" title="Added in 1.3">1.3+</span> under each, the column's rules in one line, as on every Move list ("Needs Design link · WIP limit 5 · Stale after 14 days", or "No rules").
    - A column at its WIP limit follows the child board's WIP mode, as a move there would. With limits not enforced it stays available and says "not enforced".
    - With limits enforced it is disabled with its reason, except for an admin of the child board ("admin override") and the card's assignee, [when enabled](board.md#letting-a-cards-assignee-move-it-anyway) and unless they assigned the card to themselves ("assignee override", with a reason). With hard limits it is disabled for everyone.
    - The list models column WIP limits only; weight limits and swimlane limits are checked by the server, whose refusal shows under the list.
    - The move goes through the child board, so its limits, history and live updates apply. Move needs member access on the child board; the parent board's role never grants it.
- **Unlink:** each child has **Unlink**, which removes the link at once and changes nothing else. A toast offers **Undo**, which links the child again (it works even if this card was archived meanwhile).

    Undo is offered only if you can edit cards on the child's board (Member or higher there); with Viewer access on the child's board, you can unlink but the toast has no Undo, so use the child's board to link it again.
- **Back to the parent:** a child opened from the tab shows "‹ \<parent title\>" in its sheet header in place of "‹ Board". It reopens this card's Children tab with focus on the same child.
- **Keyboard:** the board is one Tab stop. Arrow keys move between cards (Left and Right skip columns with none of this card's children), Home and End go to the first or last card in the column, Enter opens that child's board preview in place (see "Clicking a child row" below; only Open board goes to the child board), and Escape returns to the tab list.
- **Preview board:** above the scoped board, the child board's header line has a violet **This card** label with this card's children on that board ("2 of 6 done · 1 blocked · moved 2h ago") and a **Preview board** button.
    - It opens a read-only preview of the whole child board in a dashed box labeled "Whole board · Preview of Delivery".
    - The preview shows how many cards are done (and the percent), each column's count with "at limit" or "over limit" in words (more than six columns show as wrapping chips), and the three cards blocked longest ("+N more blocked"; when over a third is blocked, the blocked count comes first).
    - It also shows the last three moves with who and when, and "Updated 14:02" with **Refresh**.
    - **Open board** goes to the child board; nothing else in the preview navigates or changes anything. The preview is read only when you open it.
    - A board with nothing but this card's children says so with its column and blocked counts; if its cards have children of their own, it says how many.
    - If the preview can't load, it says "Couldn't load the preview. Check your connection and try again." with **Retry**; if you lost access, "This board isn't available to you".
    - **Hide preview** (or Esc) closes it and returns focus; **O** inside the preview opens the board. A board you can't open has no preview, only the count line.

- **Clicking a child row:** clicking one, or pressing Enter on it, opens that board's preview in place, scrolls it into view and pins a line at its top ("You clicked Card vault migration · Doing · blocked 4d"). The row stays ringed while it is open and Esc closes it.

    **Open board** (or **O**) is the only way to the child board: it opens on the clicked card, and the card's "‹ parent" link returns to this tab with the child focused. A one-time note, "New: clicking a child shows its board here. To go to it, use Open board.", has a **Got it** button remembered in that browser.
- **Expand all previews:** The button in the child board header, or **E** while focus is in the tab, opens or closes every preview, fetching only boards not yet loaded. **E** and **O** work only inside the tab; the board's own single-key shortcuts (F, H, A, S, B, Y, C and the period) do nothing while focus is in the Children tab.
- **Open board is fast and keeps your place:** the child board's first paint uses the preview you loaded and refreshes in the background; a reload or pasted link reads the board normally. Back through "‹ parent", the parent board returns with its saved filters and scroll position.
- **A child board you can't open:** the tab shows only "N children on a board you can't open". No title, board or column is shown.
- **Archived children** leave the tab and its counts, and return when restored.
- **Parent filter on History:** the child board's History view accepts `parent=<card id>` in its URL and shows a removable **Parent** chip. It lists only movements of that card's children; a parent you can't open lists nothing and is never named.
- **Parent filter on the child board:** on a board whose cards have parents, the Filter panel has a **Parent** row (under **Advanced**): Any, Any parent, No parent, or one parent card.
    - It offers only parents on boards you can open; a card whose parent you can't open counts for Any parent and never for a named one.
    - An active Parent filter adds a removable chip, travels in the board URL as `f_parent` (a card id, `any` or `none`), and is kept in saved filters.
    - A **Parent lane** row narrows the board to children of parents in one lane ("Parent lane: Acme Corp"). It offers only lanes of parents you can open, adds its own removable chip, travels as `f_parent_lane` (a lane id), and is kept in saved filters.
- **Live updates:** when someone else moves, blocks, unblocks, archives, restores, links or unlinks a child, or the child board's name or columns change, the open tab re-reads its children.

    A screen reader hears "Pen-test scoping call moved to Doing. 3 of 5 done." for one move, "Children updated. 3 of 5 done." otherwise.

    Losing access to the child board turns the tab into the count-only line with nothing announced.

## Children mode

On a board where cards can have children, you enter Children mode in one of these ways:

- From **View › Show as** (the first section of the View menu: **Cards**, **Children**, and **Matrix** when the board offers it).
- With <kbd>M</kbd>, which cycles the modes from anywhere on the board.
- From a lane band's **Children** action (below).

<span class="vb-version" title="Changed in 1.3">1.3+</span> The **View** button says the board has child boards: **View · 4 child boards** when the count is exact, or **View · Child boards** when more than one lane draws from child boards (a board can feed several lanes, so no exact total is known); when the toolbar runs short, and on phones, it shortens to a badge. On phones, Show as is in the View options, which open from **Filters**.

**Children** shows all work in progress for the whole board, child tasks included: one row per parent, grouped under its lane, with that parent's children in their real columns on the child board. While it is shown, the board's total sits in the toolbar ("**25** in progress · none blocked"; on phones it sits above the lanes, with no board-wide blocked count, because each lane band shows its own).

Your choice is remembered per board in your browser. A shared board link has no Show as.


- **Ways in.** In Cards mode, every lane band has a **Children** action beside Focus ("Children 12 in progress", for everyone; on hover and focus, always on touch, and a button at the bottom of the band on phones) that opens Children mode at that lane: the lane is open and scrolled into view, with focus on its name, and every other lane collapsed. A parent card's **Children** tab ends with "All children in Acme Corp (12 in progress)", which does the same for the parent's lane.
- **Linking a lane.** `?show=children&lane=<lane id>` opens Children mode with that lane expanded and the others collapsed; a collapsed lane loads its parents when opened.
    - Each lane band has **Focus** (show only this lane, press again for every lane; separate from the link), **Copy link** ("Couldn't copy the link" shows if the browser refuses), and a `⋮` menu with **Focus lane** (or **Exit focus**) and **Copy link** for every role; admins also get Edit swimlane… and Change field order….
    - A lane you can't see, or that no longer exists, is simply absent: the link opens Children mode for every lane.
- **Lane band.** The lane name, "5 parents · 2 child boards", the total ("12 in progress of 16"), a bar of done, doing, blocked and to do, "⊘ 3 blocked" (or "none blocked"), and "+4 on a board you can't open".
    - A collapsed band shows the name, "5 parents" and the totals, and "Work idle 9d" in the warning color when nothing in the lane has moved for the board's stale threshold.
    - While the lane is open, **Focus** and **Copy link** appear beside the `⋮` menu when you point at the band or focus into it (always on touch).
    - In progress means not done and not planned: a lane with planned children reads "2 in progress · 2 planned". Totals count only children you can open; children on a board you can't open, and archived children, never enter the done, doing or blocked counts.
- **Rows.** Each child board gets its own heading ("Parent · column on Pipeline", then "Children on Delivery") and columns, with counts against the whole column ("3 of 4 on Delivery · limit 5") and, where the column has a limit, a meter.
    - A parent row shows the parent (opens its card), column, owner, a bar with one segment per child and "1/6 done" (or "No work started"), plus "3 blocked" when some are.
    - Children sit in their columns, blocked ones with "⊘ 4d". The Done column is a count ("3 done · Show"); Show turns on Show done cards and keeps focus in that cell.
    - Rows with blocked children come first, with a red left edge, then the most recent move.
    - A child board with fewer columns leaves space before its Done column so Done lines up across boards; its heading reads "Done column".
- **Planned children.** In a row, planned children fold into To do as "2 planned · Show" (press again for "Hide").

    Parents with nothing in progress, and parents whose only children are planned, fold into one button at the end of the lane ("2 parents with nothing in progress · 1 with only planned work"). The lane total counts planned children on their own, never as to do or in progress. With **Only planned** in View, parents with only planned work are shown unfolded.
- **Empty lanes.** When two or more lanes have no parents, they share one row at the end ("8 empty lanes · Harborview Bank, Orion State Transit Authority, Evergreen Health System, +5").

    **Show** draws them in place and **Hide** collapses them; leaving Focus on an empty lane also shows them. The choice is not saved. A lane you focused, or one opened from a lane link, is always drawn.
- **Locked rows.** A parent whose child board you can't open shows "4 children on a board you can't open. Their columns and titles are not shown." On a desktop it is a row inside the lane's first child-board section, with the parent, its column and its owner.
- **Large lanes.** Past 8 parents, rows shrink to one line (parent, bar, count) and open on Enter or click; rows with blocked work open by default. Each row's **Open** (the parent's card) shows on pointing at the row, is reached with Down from its title, and on touch shows once the row is open. Each lane loads 20 rows at a time with its own "+9 more parents · loads 20 rows at a time" button.
- **Empty board.** When no card on the board has children yet, Children mode says so once: "No cards on this board have children yet."
- **Options.** While Children is shown, the **View** menu has Show lanes (all or one), Show done cards, Blocked only, and Planned (Any, Hide planned, Only planned); the Cards-only items (preset, density, layout, overlay, collapse and column controls) are absent.
    - On phones the View options open from Filters, where Show done cards and Blocked only are switches.
    - Children mode honors none of the Filter panel's rows, so on a desktop the Filters button, filter bar and chips are hidden (on a phone, Filters opens the View options directly), and the grid shortcuts `e`, `c`, `f` and `/` do nothing.
- **Keyboard.** Each lane's grid is one Tab stop: arrow keys move between cards and parents, Home and End go to the first and last cell of the row (Ctrl+Home and Ctrl+End to the first and last of the grid), Enter opens a card on its board or a parent's card, and Escape leaves the grid.
- **Moving a child.** If you are a member (or higher) on the child board, each child card has a **Move** action (an icon inside the card, on hover and focus, always on touch; screen readers hear "Move {title}") that opens the Children tab's column picker with the child board's limits and reasons.

    It changes the child's column only; the child keeps its current lane and never changes parent here. With the keyboard, press Right on a card to reach Move. After the move, focus stays on the card.
- **Dragging a child** (since 1.3). On a desktop or tablet you can also drag a child to another column in its own row.
    - It needs the same role as **Move**, changes the column only, follows the same limits, and gives the same reasons when refused.
    - Columns that would refuse the card are marked while you drag, and the card lands at the bottom of the column.
    - A drop on another parent's row or lane is refused, because that would change the card's parent or lane.
    - Phones and keyboards use **Move**. A manually blocked card's name includes how long it has been blocked and why ("4d, blocked: IdP access").
- **Live updates.** Counts update as people work: a burst of changes is one re-read, and a card without children moving reads nothing.
    - Rows never re-sort while you work inside a lane's grid: a "3 changes in Acme Corp · Show" button appears (on phones, "3 changes · Show"), and the new order applies when you press it or move focus out.
    - A focused card keeps focus when it moves; if it leaves the view, focus goes to its parent and that is announced.
    - A child's title, assignee, lane or place in its column, and the child board's name and columns, update live too.
    - Column counts also change when someone adds, moves, archives, restores or deletes a card with no parent on the child board; those are batched, so counts can be up to about 15 seconds behind.
- **Over a limit.** A child-board column past its WIP limit reads "… · limit 5 over" in the warning color.
- **On a phone.** Each lane band is tinted with the lane color and has two lines: the name and total ("12 in progress of 16"), then "3 blocked" and "+4 you can't open", with the actions row (Focus, Copy link, `⋮`, always shown) last while the lane is open.
    - Children mode shows one child board and one column at a time: tap a column button ("To do 5", "Blocked 2", "Done 4") or use Left and Right on them, and each parent appears as a heading with its children under it ("Nothing blocked" when empty).
    - When a lane's parents use more than one child board, the others are buttons at the end of the lane ("Onboarding · 2 children · Columns ›") that switch the column buttons to that board.
    - Up and Down move in reading order. Nothing scrolls sideways.
