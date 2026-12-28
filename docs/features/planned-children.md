# Plan child cards before the work starts

<span class="vb-version" title="Added in 1.3">1.3+</span>

A planned child holds a place for work the parent needs once it reaches a later column.

**Why it matters:** the parent shows the whole scope early.

## Planned children

<a id="planned-child"></a>

A child can be work you already know the parent will need in a **later column**, for example a workshop needed once the parent reaches Proposal. Such a child is a real card in the first column of the child's board (To do), but it is **planned**: it waits quietly until it is needed.

- **Needed.** [Add child](child-cards.md#default-child-board-and-add-child) accepts an optional **Needed** value: **Now** (the default) or a column on the parent's board after the one the parent is in. Through the API this is `needed_at_column` on `POST .../children/`.
    - Add child also takes an optional **Due date**; while Needed is a later column it reads "Inactive while planned", because the date counts only once the work is pulled or the parent reaches that column.
    - With a later column chosen, a hint suggests splitting work with a lead time into its own task needed one column earlier (for example "Book Proposal workshop" at Qualify, "Proposal workshop" at Proposal).
    - On a phone the Needed choices open as a bottom sheet.
- **Inactive date.** A planned child's due date is saved but does not count: the card is left out of Overdue, Due soon and Stale until released, everywhere the server works these out (board and card reads, the stale digest, the due-soon notification, lane health, Analytics' **Needs attention** list, a public share link's Stale flag) and in the board view itself. Export and MCP carry the date but no Stale or Overdue value. Every other card, To do included, keeps its date as before.
- **Public share link.** The share page shows a card's plain due date and never works out Overdue, so a planned child cannot look overdue there. The share link carries no planned field.
- **On the parent's [Children tab](children-tab.md).** A planned child's row reads "Planned for a later column" (with "Dec 4, counts once needed" when it has a date), or "Dec 4 passed while planned" in warning text once the date has passed, never Overdue.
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
    - If you can't open the parent's board, it shows "Planned for a later column" and offers only Now.
    - Through the API (`POST .../cards/<id>/needed/`), this needs member access on the child's board.
    - Choosing a column also needs member access to the parent's board, and the child must still be in its board's first column; anyone may set it back to Now. The stored date is kept either way.
- **On the parent card.** The card shows a child count such as `2/5` with the other footer counts. The card summary draws planned children as dashed segments and counts them on their own ("2 planned · work moved 1d ago"); "No work started" and "Work idle" describe only the work needed now. Warning text reads "Qualify: 1 child not started" when the parent reached a child's column and the child has not started, and "1 planned date has passed: Dec 4" when a planned date went by.
- **History.** The child's history records each change into or out of planned: created planned, released (by the parent or by a pull, with the date that now counts), Needed changed by hand, and Needed reset because its column was deleted. When the parent's move released the child, someone who can open the parent reads which move it was: `Needed now: parent "Hooli: pilot rollout" moved to Proposal by Maya R.` Everyone else reads "Needed now: the parent moved on", with nothing about the parent, its board, its column or the person who moved it. Access is checked each time the history is read, so losing access to the parent's board turns the entry neutral again. Entries recorded before this was added, and releases caused by reordering columns, read the neutral way for everyone.
- **Who sees what.** Every reader of the child sees whether it is planned or needed now. The column name (`needed_at_column_name`) is shown only to someone who can open the parent's board; anyone else sees "planned for a later column".
- **Needed now, on the card.** A child released by its parent reads "Needed now: parent is in Proposal" to someone who can open the parent, and "Needed now: the parent moved on" to anyone else. A child whose plan was cancelled, or whose parent's release was overridden (the Needed column was deleted, or Needed was set to Now), reads a plain "Needed now". Through the API, `needed_now_reason` is `parent` or `cancelled`.
