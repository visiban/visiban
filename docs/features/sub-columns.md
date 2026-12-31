# Split a column into steps and checks

<a id="gate-a-stage-with-sub-columns-and-tracks"></a>

Split a column into ordered sub-columns, or show checks that can finish in any order.

**Why it matters:** Visiban warns when a card leaves early and records it in the card's history. It does not block the move. [When you need a real block](#when-you-need-a-real-block) covers what can.

## Sub-columns and checks

<span class="vb-version" title="Added in 1.3">1.3+</span>

<a id="sub-columns-and-tracks"></a>

A column can be split into ordered **sub-columns**, and it can show **checks**: things every card in it needs settled, such as a legal sign-off, in any order. If the order matters, use sub-columns. If it doesn't, use checks.

Both apply to every card in the column; for one card's own to-dos, use its checklist. [Breaking work down: which tool?](breaking-work-down.md) compares all the options.

**Sub-columns.** A column has no sub-columns or 2 to 4 of them. On the board it takes one column's width per sub-column, with one drop area per sub-column and a dashed line between them.

- An empty sub-column in a populated column shows its own name, and the sub-column under a dragged card shows its name too.
- The column header adds one row with a cell per sub-column, lined up with those dashed lines: the name in bold on one line (a long name is cut short; hover it to read it in full) above its count (screen readers hear "Doing: 5 working"). Working sub-columns show the bare count, and the last shows "N waiting". In a column that [counts its last sub-column as work](#last-sub-column-work), every count is bare.
- One WIP limit covers the whole column.
- To move a card between sub-columns, drag it, or open the card menu (Menu key or Shift+F10), choose **Move to…** and pick "Move on to \<next\>" or "Move back to \<previous\>".

- When you move a card back to an earlier sub-column of the same column and swimlane with **Move to…** in the card summary, or **Move** in the card's details, you can add a **Reason (optional)**. It shows in the card's history ("Moved back to Doing in Build. Reason: Legal asked for changes") and everyone on the board can read it. Leave it empty to move without one. Dragging, the card menu and the bulk toolbar move at once and never ask.
- A card that enters a column starts in its first sub-column, unless you drop it on a later one.
- A card can leave a column before its last sub-column. The move is never refused: whichever way you move it (drag, the card menu, the bulk toolbar, the card peek or **Move** in the card's details). You get a warning that screen readers announce ("Left Discovery in Doing, before Ready"), and the card's history notes it ("left 1 sub-column early").

    When you moved one card and it left early, the warning has a **Move back** button that returns it to the column, swimlane, position and sub-column it came from. If the card has since changed column, swimlane or sub-column, it stays where it is. **Move back** works even when that column, swimlane or class is at its limit, in Hard mode too, and it does not check the column's entry requirements: the card was there a moment ago. That holds for your own latest move of the card, for 5 minutes, unless the card has since become heavier or changed class; otherwise the usual limits and entry requirements apply. The history keeps both moves.
- **Move to…** in the card menu and the bulk toolbar, and **Move** in the card's details, list every sub-column of a column with sub-columns. Picking a plain column, or moving a card some other way without picking a sub-column, places it in the column's first sub-column.
- **View → Show sub-columns** turns the split view off on your browser. Each column with sub-columns then shows at normal width, and each card shows a progress bar for its sub-column. The checkbox only appears on a board that has a column with sub-columns.
- At phone width, a column with sub-columns adds a row of sub-column buttons under the column picker, each with its card count.

    A column opens on its first sub-column that has a card to show (with a filter on, one that matches), or on the first sub-column when none has one.

    An empty sub-column says "Empty in" and its name, for example "Empty in Doing". Adding a card there shows the first sub-column, where the new card starts. With **Show sub-columns** off, the buttons are gone and the column lists all its cards.
- The card peek's **Move** lists every sub-column of a column with sub-columns ("Discovery: Ready"), so you can move a card to another sub-column from there too. On a phone, **Move earlier** and **Move later** step within the card's own sub-column.

**Checks.** Each check the column shows is a chip on the card: a check mark for done, an empty circle for open, a dashed circle for not set, or a dash for not applicable. A check that is not set has no value yet, and counts as open.

- The chip's icon and fill both change, so the state does not rely on color. At phone width, the chip also says the state in words ("Technical: done").
- If you can edit the card, select a chip (click, tap, or **Enter** on the keyboard) and pick a value. You can also pick it under **To finish** in the card's details, or in **Custom fields**. If you can't edit the card, or the swimlane marks it not applicable, the chip only shows the state. Dragging from a chip still moves the card.
- Two visible lines say where: "Change these from their chips on the card, or under "To finish" in the card's details." in the card summary, for people who can edit the card (unless the swimlane marks them all not applicable), and "The "To finish" items for Discovery also show as chips on the card." (with the column's own name) at the top of **Custom fields** in the card detail.
- Checks don't appear in the peek's field list.
- A board admin can also pin up to 3 checks as chips under the title, whichever column the card is in. A pinned check that the card's column shows appears once, with the column's checks. See [Dimension fields](dimension-fields.md#dimension-fields-13), the page about checks as fields.

<a id="stage-settings"></a>**Sub-columns & checks settings.** Board admins open them from the column menu: **Column settings… › Sub-columns & checks**. On a phone, the **Column actions** menu has a **Sub-columns and checks** button.

The helper lines under **Sub-columns, in order** and **Checks, any order** say they apply to every card in the column; the checks line adds "For one card's to-dos, use its checklist."

- **Sub-columns, in order:** rename, add (up to 4), remove or reorder them.

    Use the ↑ and ↓ buttons beside a sub-column to move it. Its cards move with it and stay in that sub-column, and the move is not recorded as a card passing or reopening a step.

    Removing a sub-column moves its cards back to the sub-column before it. Reorder and remove in separate saves: a save that does both is refused, and the arrow buttons are unavailable while a removal is waiting to be saved.
- <a id="last-sub-column-work"></a>**What the last sub-column counts as:** for a column with sub-columns, choose what time in the last one counts as.

    **Waiting** is the default: the card is done here and waits for the next column to take it. Choose **Work** when the last step is real work, for example Publish in Draft, Review, Publish.

    With **Work**, the column header shows no "waiting", and [work and wait](flow-metrics.md#work-and-wait) count all of the column's recorded time as work: on the Analytics page, in its CSV export, in the API and in the MCP tools. The column's median time does not change.

    Changing it also changes past reports: all recorded time in the last sub-column counts the way you choose, not only time from then on. Changing it back restores the earlier numbers. Reload Analytics if it is open; it does not refresh by itself.

    The choice belongs to the last position, not to one sub-column. If you reorder, add a sub-column at the end or remove the last one, whichever is last then takes it; the setting names it before you save. If you remove every sub-column, the choice is kept and has no effect until you split the column again.

    Members see the choice in **Column details**, and each change is recorded in the board's audit data with who made it.
- **Checks, any order:** pick one the board already has from **Choose an existing check…** and select **Add check**, or type a name and select **Create and add**.
    - The list holds the board's checks that this column does not show yet, such as one you [set up in Card fields](dimension-fields.md#make-a-field-a-dimension). It is hidden when there are none left to add.
    - **Create and add** makes a dropdown field with the choices "Done" and "Not applicable". It is unavailable when the board already has 30 card fields.
    - Edit a check's name in place to rename it: this renames its field everywhere it is used, and every card's value and swimlane exception for it stay. A check's name can't be empty or match another check or field on the board.
    - Removing a check only takes it off this column; the field and its values stay.
    - If no other column shows the check, its swimlane exceptions are removed too, so an [entry requirement](entry-requirements.md) that needs it done applies to those swimlanes again. When that would make a Block or Hard requirement start to apply, the tab warns before you save, naming the swimlanes and the columns whose requirements apply.
- **Swimlane exceptions:** mark a check not applicable for every card in a swimlane, for example "APAC: Business is not applicable". The card's own value is kept. On the card, such a check reads "not applicable for this swimlane".
- Before you save, the tab lists what happens to cards in a sub-column you removed, for example "3 cards will move from Review back to Doing." The count comes from the server and includes archived cards, which move too ("3 cards (1 archived) will move…").
- The dialog's one **Save** saves the column together with every other section, all or nothing: new checks, renamed checks, sub-columns, swimlane exceptions and the column's other settings either all save or none do.
    - Before you save, the summary counts active and archived cards apart ("2 cards and 1 archived card will move from Ready back to Doing"), and the button says how many cards it moves (**Save and move 3 cards**).
    - After saving, the dialog stays open and the footer reads, for example, "Saved · 2 cards and 1 archived card moved to Doing".
    - Only cards that changed sub-column are counted: reordering sub-columns keeps every card in its own sub-column, so a reorder alone reads "Saved".
    - Anything you change in another section while the save is in progress is kept, and still counts as unsaved.
- If the save fails, the footer says "Nothing was saved", each section you edited is marked **Not saved**, and your edits are kept so you can try again. If someone else changed the same setting while you were editing, the footer says "Nothing was saved: someone else changed the same setting", names their value and yours, and the button becomes **Save again**, which replaces their value with yours. This covers swimlane exceptions too: a save never silently undoes an exception another admin added or removed.
- If the board's swimlanes can't be loaded, the section says so and can't be edited.

Not in this release: a rule that every check must be done before a card reaches the last sub-column, and blocking a card from leaving a column before its last sub-column.

### When you need a real block

<a id="when-you-need-a-real-block"></a>

Sub-columns and checks never refuse a move. [Entry requirements](entry-requirements.md) in **Block** or **Hard** mode can: set one on the column the card moves into. Its condition *is done* can require any of the board's checks.

What they can do:

- Refuse a card that moves forward into the column, is created in it or is restored into it, until its fields meet the conditions.
- In **Hard** mode, refuse for every role. In **Block** mode, a board admin, and the assignee when the board allows it, can still move the card with a reason.

What they can't do:

- Require a sub-column. No condition checks which sub-column a card has reached.
- Stop a card leaving a column. Only entry is checked, so a card that moves backward, or past this column to a later one, is not checked against it. Set the requirement on each later column too.
- Check a move between sub-columns, or a swimlane change inside the same column.

A column in **Warn** mode, the default for new requirements, lets the card in.

### Filtering by sub-column and column checks

<a id="filtering-by-sub-column-and-track-state"></a>

When the board has a column with sub-columns, the **Filter** panel gains, under its **Advanced** section, a **Sub-column** row listing every sub-column as "Column: Sub-column". When any column shows a check, it also gains a **Column checks** row there with **Done**, **Open** and **Not applicable**. Pick one or more in either row; each pick adds a chip you can dismiss, like any other filter.

- **Sub-column** shows only cards currently in a picked sub-column. Cards on a plain column are hidden while it is active.
- **Column checks** shows a card when at least one check shown in its own column is in a picked state. A check that is not set counts as **Open**. A lane's not-applicable exception counts as **Not applicable**.
- Both combine with every other filter, are remembered per board, and are saved with [saved filters](saved-filters.md). Both travel in the page address, as `f_sub` (sub-column ids) and `f_tracks` (`done`, `open`, `not_applicable`), so a shared filter link carries them.

## First-meet tips

The first time you open a board that has sub-columns, checks, entry requirements or child cards, the first column header where one appears shows a short tip that names the real things on that board, for example:

- *Review has steps inside it: Ready and Doing. Move a card between them the same way you move it between columns.*
- *Build has checks: Design and Legal. Each one shows on the card as open or done.*
- <span class="vb-version" title="Changed in 1.3">1.3+</span> *Review asks for Design link before a card can enter. If one is missing, you'll see it when you pick the card up.*
- <span class="vb-version" title="Added in 1.3">1.3+</span> *Cards here show Security review: a check that is open, done or not applicable. Open a card to see who does it and by when.*
- <span class="vb-version" title="Added in 1.3">1.3+</span> *Some cards in Build have child cards on another board. The count on the card shows how many are done; open the card's Children tab to see them.*

Tab reaches it right after the column's name. Members and collaborators see these tips; board admins do not.

The entry-requirements tip only points at a column whose entry marker you can see: with **View › Show column rules** on (or the board set to always show them), or while cards in that column fail its requirements. Checks have two tips: the "Build has checks" one points at a column that shows checks, and the "Cards here show" one at a column whose cards draw chips for a pinned check. The child cards tip points at a column with a card that shows its child count. Compact and Dense cards draw neither pinned chips nor child counts, so those layouts show neither of the last two tips.

At most one tip shows per visit, after the onboarding tour. On a phone it sits under the column's header.

Select **Dismiss**, or press Escape while the tip has focus, to retire it. Dismissing is stored on your account, so the tip stays gone on every board and every device.

Using the concept retires its tip too: moving a card between a column's steps (sub-columns), setting one of the column's checks on a card (checks in a column), or moving a card into a column that has entry requirements (entry requirements). Changing any check's value or plan on a card retires the pinned checks tip. The child cards tip retires only when you dismiss it. In the public demo a dismissal lasts until the page reloads.

In **Column details** (the read-only view members and collaborators get), the **Sub-columns & checks** section is listed only for a column that has either; board admins always see it. Under the sub-column and check names it says what each one is, with a link to this page. The column header's tooltip says the same, for a column that shows sub-columns or has checks *(1.3+)*.
