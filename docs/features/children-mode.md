# See every parent's children on the board

<span class="vb-version" title="Added in 1.3">1.3+</span>

Children view shows child cards across the whole board.

<a id="children-mode"></a>

## Children view

On a board where cards can have children, you enter Children view in one of these ways:

- From **View › Show as** (the first section of the View menu: **Cards**, **Children**, and **Matrix** and **Relations** when the board offers them).
- With <kbd>M</kbd>, which cycles the views from anywhere on the board.
- From a lane band's **Children** action (below).

<span class="vb-version" title="Changed in 1.3">1.3+</span> The **View** button says the board has children on other boards: **View · Children on 4 boards** when the count is exact, or **View · Children on other boards** when more than one lane has children on other boards (a board can feed several lanes, so no exact total is known). When the toolbar runs short, and on phones, it shortens to a badge. On phones, Show as is in the View options, which open from **Filters**.

**Children** shows all work in progress for the whole board, child tasks included: one row per parent, grouped under its lane, with that parent's children in their real columns on the child's board. While it is shown, the board's total sits in the toolbar ("**25** in progress · none blocked"; on phones it sits above the lanes, with no board-wide blocked count, because each lane band shows its own).

Your choice is remembered per board in your browser. A shared board link has no Show as.


- **Ways in.** In Cards view, every lane band has a **Children** action beside Focus ("Children 12 in progress", for everyone; on hover and focus, always on touch, and a button at the bottom of the band on phones) that opens Children view at that lane. The lane is open and scrolled into view, with focus on its name, and every other lane is collapsed. A parent card's [**Children** tab](children-tab.md) ends with "All children in Acme Corp (12 in progress)", which does the same for the parent's lane.
- **Linking a lane.** `?layout=children&lane=<lane id>` opens Children view with that lane expanded and the others collapsed; a collapsed lane loads its parents when opened.
    - Links in the older form, `?show=children`, keep working. If an address has both, `layout` wins: `?layout=matrix&show=children` opens Matrix view.
    - Each lane band has **Focus** (show only this lane, press again for every lane; separate from the link), **Copy link** ("Couldn't copy the link" shows if the browser refuses), and a `⋮` menu with **Focus lane** (or **Exit focus**) and **Copy link** for every role; admins also get Edit swimlane… and Change field order….
    - A lane you can't see, or that no longer exists, is absent: the link opens Children view for every lane.
- **Lane band.** The lane name, "5 parents · children on 2 boards", the total ("12 in progress of 16"), a bar of done, doing, blocked and to do, "⊘ 3 blocked" (or "none blocked"), and "+4 on a board you can't open".
    - A collapsed band shows the name, "5 parents" and the totals, and "Work idle 9d" in the warning color when nothing in the lane has moved for the board's stale threshold.
    - While the lane is open, **Focus** and **Copy link** appear beside the `⋮` menu when you point at the band or focus into it (always on touch).
    - In progress means not done and not planned: a lane with [planned children](planned-children.md) reads "2 in progress · 2 planned". Totals count only children you can open; children on a board you can't open, and archived children, never enter the done, doing or blocked counts.
- **Rows.** Each of the children's boards gets its own heading ("Parent · column on Pipeline", then "Children on Delivery") and columns, with counts against the whole column ("3 of 4 on Delivery · limit 5"). Where the column has a limit, there is also a meter.
    - A parent row shows the parent (opens its card), column, owner, a bar with one segment per child and "1/6 done" (or "No work started"), plus "3 blocked" when some are.
    - Children sit in their columns, blocked ones with "⊘ 4d". The Done column is a count ("3 done · Show"); Show turns on Show done cards and keeps focus in that cell.
    - Rows with blocked children come first, with a red left edge, then the most recent move.
    - A child's board with fewer columns leaves space before its Done column so Done lines up across boards; its heading reads "Done column".
- **Planned children.** In a row, planned children fold into To do as "2 planned · Show" (press again for "Hide").

    Parents with nothing in progress, and parents whose only children are planned, fold into one button at the end of the lane ("2 parents with nothing in progress · 1 with only planned work"). The lane total counts planned children on their own, never as to do or in progress. With **Only planned** in View, parents with only planned work are shown unfolded.
- **Empty lanes.** When two or more lanes have no parents, they share one row at the end ("8 empty lanes · Harborview Bank, Orion State Transit Authority, Evergreen Health System, +5").

    **Show** draws them in place and **Hide** collapses them; leaving Focus on an empty lane also shows them. The choice is not saved. A lane you focused, or one opened from a lane link, is always drawn.
- **Locked rows.** A parent whose children's board you can't open shows "4 children on a board you can't open. Their columns and titles are not shown." On a desktop it is a row inside the section for the lane's first children's board, with the parent, its column and its owner.
- **Large lanes.** Past 8 parents, rows shrink to one line (parent, bar, count) and open on Enter or click; rows with blocked work open by default. Each row's **Open** (the parent's card) shows on pointing at the row, is reached with Down from its title, and on touch shows once the row is open. Each lane loads 20 rows at a time with its own "+9 more parents · loads 20 rows at a time" button.
- **Empty board.** When no card on the board has children yet, Children view says so once: "No cards on this board have children yet."
- **Options.** While Children is shown, the **View** menu has Show lanes (all or one), Show done cards, Blocked only, and Planned (Any, Hide planned, Only planned); the Cards-only items (preset, density, layout, overlay, collapse and column controls) are absent.
    - On phones the View options open from Filters, where Show done cards and Blocked only are switches.
    - Children view honors none of the Filter panel's rows, so on a desktop the Filters button, filter bar and chips are hidden (on a phone, Filters opens the View options directly). The grid shortcuts `e`, `c`, `f` and `/` do nothing. When filters or quick filters are on, a note above the view names them; they apply again in Cards view. Quick filters are kept in the page address, so reloading the page while in Children view or Matrix view drops them.
- **Keyboard.** Each lane's grid is one Tab stop: arrow keys move between cards and parents, Home and End go to the first and last cell of the row (Ctrl+Home and Ctrl+End to the first and last of the grid), Enter opens a card on its board or a parent's card, and Escape leaves the grid.
- **Moving a child.** If you are a member (or higher) on the child's board, each child card has a **Move** action that opens the Children tab's column picker with that board's limits and reasons. The action is an icon inside the card, on hover and focus, always on touch; screen readers hear "Move {title}".

    It changes the child's column only; the child keeps its current lane and never changes parent here. With the keyboard, press Right on a card to reach Move. After the move, focus stays on the card.
- **Dragging a child**. On a desktop or tablet you can also drag a child to another column in its own row.
    - It needs the same role as **Move**, changes the column only, follows the same limits, and gives the same reasons when refused.
    - Columns that would refuse the card are marked while you drag, and the card lands at the bottom of the column.
    - A drop on another parent's row or lane is refused, because that would change the card's parent or lane.
    - Phones and keyboards use **Move**. A manually blocked card's name includes how long it has been blocked and why ("4d, blocked: IdP access").
- **Live updates.** Counts update as people work: a burst of changes is one re-read, and a card without children moving reads nothing.
    - Rows never re-sort while you work inside a lane's grid: a "3 changes in Acme Corp · Show" button appears (on phones, "3 changes · Show"), and the new order applies when you press it or move focus out.
    - A focused card keeps focus when it moves; if it leaves the view, focus goes to its parent and that is announced.
    - A child's title, assignee, lane or place in its column, and the child's board name and columns, update live too.
    - Column counts also change when someone adds, moves, archives, restores or deletes a card with no parent on the child's board; those are batched, so counts can be up to about 15 seconds behind.
- **Over a limit.** A column on a child's board past its WIP limit reads "… · limit 5 over" in the warning color.
- **On a phone.** Each lane band is tinted with the lane color and has two lines: the name and total ("12 in progress of 16"), then "3 blocked" and "+4 you can't open", with the actions row (Focus, Copy link, `⋮`, always shown) last while the lane is open.
    - Children view shows one of the children's boards and one column at a time: tap a column button ("To do 5", "Blocked 2", "Done 4") or use Left and Right on them, and each parent appears as a heading with its children under it ("Nothing blocked" when empty).
    - When a lane's parents use more than one children's board, the others are buttons at the end of the lane ("Onboarding · 2 children · Columns ›") that switch the column buttons to that board.
    - Up and Down move in reading order. Nothing scrolls sideways.
