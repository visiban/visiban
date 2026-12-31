# Follow children from the parent card

<span class="vb-version" title="Added in 1.3">1.3+</span>

The Children tab on a parent card lists its children and lets you act on them.

## Children tab (parent side)

A card on a parent board has a **Children** tab between **Card** and **Comments and history**, with the number of its children in the tab name. The tab is a filtered view of the children's board, scoped to this card: the children stay ordinary cards on their own board, with that board's columns, colors, WIP limits and history.

- **Summary:** "2 of 5 done", the number blocked, "Work moved 1d ago" (the newest move among the children), and a bar split into done, doing, blocked, to do and planned.
    - Planned is a dashed segment, counted "N planned" beside the summary and read "N planned for later columns" by screen readers. A child planned for a later parent column counts as planned, not to do, exactly as in the card footer; blocked and done beat planned, which beats to do.
    - A child in a done column counts as done unless it is blocked; a blocked child is one with a manual block or an open blocking relation.
- **Add child** and **Link existing** (member on both boards). Add child opens the [Add child dialog](child-cards.md#default-child-board-and-add-child).
    - Link existing searches the cards on the children's board; a card already a child of another parent is listed but disabled, naming that parent only when you can open its board.
    - With no children and nothing set in **Where new child cards go**, it offers the boards Add child would plus those whose first column doesn't allow new cards, since linking creates nothing. Boards with no columns or no swimlanes are not offered.
    - Both lists stop at 100 boards; when cut, a line reads "This list may be incomplete. Boards you can link from may be missing."
    - On an archived card both buttons are disabled ("This card is archived. Restore it before adding or linking children."), except that a card once its child and unlinked may be linked back.
- **The scoped board:** each column shows this card's children and how many cards the whole column holds ("1 of 9 on Delivery · limit 5"). A column with a WIP limit also shows that board's meter for the whole column, warning-colored when over.
    - Each child shows its board's card face: title, up to two labels (then "+N"), priority in words when not Low, due date (danger text when overdue), how long it has been blocked, and owner.
    - Below the board, a line says how many other cards the view hides. **Movement history of these children** opens the child's board's History filtered to this card's children.
    - **Flow analytics of these children** opens the child's board's [Analytics](analytics.md) with its Parent filter set to this card (only when you can open the child's board). **Open on Delivery** opens that board with that Parent filter.
    - Side by side needs a Children tab at least 800px wide, which the 540px card sheet never gives. So the sheet (like a phone) shows one column at a time via column buttons, with the limit line under them ("1 of 3 on Delivery are this card's · limit 4").
- **Move:** each child has a **Move** button listing the columns of the child's board with their counts and, under each, the column's rules in one line, as on every Move list ("Needs Design link · WIP limit 5 · Stale after 14 days", or "No rules").
    - A column at its WIP limit follows the WIP mode of the child's board, as a move there would. With limits not enforced it stays available and says "not enforced".
    - With limits enforced it is disabled with its reason, except for an admin of the child's board ("admin override") and the card's assignee, [when enabled](board-column-limits.md#letting-a-cards-assignee-move-it-anyway) and unless they assigned the card to themselves ("assignee override", with a reason). With hard limits it is disabled for everyone.
    - A column at its [class of service limit](board-column-limits.md#limit-a-class-of-service-in-a-column) for the child's class behaves the same way, and the reason names the class ("Expedite at its limit of 1"). The same applies to dragging a child in Children mode. For a child on the board you are viewing, the cards already loaded are used. Another board is read when the list opens or the drag starts, so the class reason can appear a moment after the list does. Until then the list says "Checking class limits…", and **Move** turns off if the limits refuse a column you already chose. If the board cannot be read, the list says "Class limits couldn't be checked." The server still enforces them, and reopening the list tries again.
    - The list models column WIP limits and class limits only; weight limits and swimlane limits are checked by the server, whose refusal shows under the list.
    - The move goes through the child's board, so its limits, history and live updates apply. Move needs member access on the child's board; the parent board's role never grants it.
- **Unlink:** each child has **Unlink**, which removes the link at once and changes nothing else. A toast offers **Undo**, which links the child again (it works even if this card was archived meanwhile).

    Undo is offered only if you can edit cards on the child's board (Member or higher there). With Viewer access on the child's board, you can unlink but the toast has no Undo, so use the child's board to link it again.
- **Back to the parent:** a child opened from the tab shows "‹ \<parent title\>" in its sheet header in place of "‹ Board". It reopens this card's Children tab with focus on the same child.
- **Keyboard:** the board is one Tab stop. Arrow keys move between cards (Left and Right skip columns with none of this card's children), Home and End go to the first or last card in the column, Enter opens that child's board preview in place (see "Clicking a child row" below; only Open board goes to the child's board), and Escape returns to the tab list.
- **Preview board:** above the scoped board, the header line of the children's board has a violet **This card** label with this card's children on that board ("2 of 6 done · 1 blocked · moved 2h ago") and a **Preview board** button.
    - It opens a read-only preview of that whole board in a dashed box labeled "Whole board · Preview of Delivery".
    - The preview shows how many cards are done (and the percent), each column's count with "at limit" or "over limit" in words (more than six columns show as wrapping chips). It also shows the three cards blocked longest ("+N more blocked"; when over a third is blocked, the blocked count comes first).
    - It also shows the last three moves with who and when, and "Updated 14:02" with **Refresh**.
    - **Open board** goes to the child's board; nothing else in the preview navigates or changes anything. The preview is read only when you open it.
    - A board with nothing but this card's children says so with its column and blocked counts; if its cards have children of their own, it says how many.
    - If the preview can't load, it says "Couldn't load the preview. Check your connection and try again." with **Retry**; if you lost access, "This board isn't available to you".
    - **Hide preview** (or Esc) closes it and returns focus; **O** inside the preview opens the board. A board you can't open has no preview, only the count line.

- **Clicking a child row:** clicking one, or pressing Enter on it, opens that board's preview in place, scrolls it into view and pins a line at its top ("You clicked Card vault migration · Doing · blocked 4d"). The row stays ringed while it is open and Esc closes it.

    **Open board** (or **O**) is the only way to the child's board: it opens on the clicked card, and the card's "‹ parent" link returns to this tab with the child focused. A one-time note, "New: clicking a child shows its board here. To go to it, use Open board.", has a **Got it** button remembered in that browser.
- **Expand all previews:** The button in the header of each children's board, or **E** while focus is in the tab, opens or closes every preview, fetching only boards not yet loaded. **E** and **O** work only inside the tab; the board's own single-key shortcuts (F, H, A, S, B, Y, C and the period) do nothing while focus is in the Children tab.
- **Open board is fast and keeps your place:** that board's first paint uses the preview you loaded and refreshes in the background; a reload or pasted link reads the board normally. Back through "‹ parent", the parent board returns with its saved filters and scroll position.
- **A child's board you can't open:** the tab shows only "N children on a board you can't open". No title, board or column is shown.
- **Archived children** leave the tab and its counts, and return when restored.
- **Parent filter on History:** the child's board's History view accepts `parent=<card id>` in its URL and shows a removable **Parent** chip. It lists only movements of that card's children; a parent you can't open lists nothing and is never named.
- **Parent filter on the child's board:** on a board whose cards have parents, the Filter panel has a **Parent** row (under **Advanced**): Any, Any parent, No parent, or one parent card.
    - It offers only parents on boards you can open; a card whose parent you can't open counts for Any parent and never for a named one.
    - An active Parent filter adds a removable chip, travels in the board URL as `f_parent` (a card id, `any` or `none`), and is kept in saved filters.
    - A **Parent lane** row narrows the board to children of parents in one lane ("Parent lane: Acme Corp"). It offers only lanes of parents you can open, adds its own removable chip, travels as `f_parent_lane` (a lane id), and is kept in saved filters.
- **Live updates:** when someone else moves, blocks, unblocks, archives, restores, links or unlinks a child, or the name or columns of the child's board change, the open tab re-reads its children.

    A screen reader hears "Pen-test scoping call moved to Doing. 3 of 5 done." for one move, "Children updated. 3 of 5 done." otherwise.

    Losing access to the child's board turns the tab into the count-only line with nothing announced.
