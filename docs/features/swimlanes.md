# Group work in swimlanes

Swimlanes are the board's rows: sort, limit, staff, and focus them.

**Why it matters:** they decide what each row of the board stands for and how full it may get.

## Swimlanes

Swimlanes represent entities moving through your pipeline (customers, projects, epics). Each swimlane has a full-width **header band** tinted with the swimlane's color. Left to right it holds:

- a collapse chevron (it points down when expanded and turns to point right when collapsed);
- a small square in the swimlane color, then the name in larger semibold type (a set [health status](health-status.md#lane-status) follows the name);
- the lane's **Band** fields as `Label value` pairs (2 to 6 by board width, see [how many fit](swimlane-fields.md#band-fit)), shortened to fit;
- a **Details** toggle that opens the rest of the lane's fields under the band (Band fields that did not fit first), with its default team and a lane limit that is not exceeded; admins also see the contact email there
- at the right: **N overdue** and **N stale** (each omitted when zero), the [row limit](#swimlane-limits) line when it is exceeded, and the swimlane rollup total (`$413k open`) when the board has chosen one.

The band is one line at a fixed height (except [swimlane values](computed-values.md), which wrap onto extra lines and grow it): a long name or field value is shortened, and the full text shows on hover, focus or tap.

On the band, by role:

- For board admins the first control is the reorder handle (**Reorder *Lane***), always shown *(1.3+)*.
- **Focus**, **Copy link** and the **⋮** menu (**Actions for swimlane**) sit next to the name for every role, appearing on hover or keyboard focus (always on touch). **Focus** shows only that swimlane.
- The menu holds **Focus lane** and **Copy link** for every role, then, for admins, **Edit swimlane…** and **Change field order…**.
- When you can edit the board, on the Cards view (not Matrix, Children mode or a phone), the menu also holds **Add swimlane above…** and **Add swimlane below…** *(1.3+)*.
- On a phone, admins get **Edit** and **Field order** buttons in the swimlane's action row.

> **Changed in 1.3** — the band does not show the swimlane's card count.
>
> - A lane over its WIP limit still shows the count in its limit line (`WIP 5 / 4 over`), and the collapsed strip shows the count per column.
> - The edit button is hidden until you hover the band or focus it, like the focus button.
> - *(1.3+)* The reorder handle is always shown.
> - The cards start at the left edge of the board.

**Resizing:**

- **Column width:** drag the separator to the right of a column header (or the same separator in any swimlane row). Width persists per column per board in localStorage. Hidden and collapsed columns keep their narrow stub and are not resized.
- **Row height:** drag the bottom edge of any swimlane row to set a minimum height. Height persists per swimlane per board in localStorage.

Each swimlane has the following fields:

| Field | Description |
|---|---|
| Name | Required; unique per board |
| Color | Tint and color square on the header band |
| Contact email | Optional email, set when you create the swimlane |
| Notes | Optional free-text field on the data model; not currently exposed in the UI |
| Health status | Optional; set by board admins on each lane |
| Position | Controls row order on the board |

**Yes, but:**

- **Color:** pick a preset or a [custom color](board.md#custom-colors).
- **Contact email:** displayed in the header band for admins only (hidden from members and viewers).
- **Health status:** separate from the board's own status. See [Lane status](health-status.md#lane-status).

!!! note
    The `contact_email` and `notes` fields are restricted to board admin and site admin roles. Members and viewers do not receive this data via the REST API or WebSocket events.

!!! note "Contact email isn't editable after creation yet"
    Contact email can only be set in the **Add Swimlane** dialog. The **Edit Swimlane** modal covers name, color, swimlane field values and [limits](#swimlane-limits), not contact email — to change it, delete and recreate the swimlane, or wait for that gap to close.

Click the chevron on the band to collapse a swimlane and save vertical space. When collapsed:

- The band stays, with its fields, counts and health status, and the cells are replaced by one strip aligned to the columns. The stored row min-height is ignored.
- Under each column the strip shows the swimlane's card count (an en dash when there are none) and one small square per card: red for overdue, orange for stale, blue otherwise. The number is always there, so the squares never carry meaning alone; screen readers read `Qualified: 4 cards, 1 overdue, 2 stale`. A card in a done column never counts as stale.
- While a filter is active, the strip counts only the matching cards, and a column with matches pulses (unless you prefer reduced motion).
- A calm row-limit line is hidden, and an over-limit one stays.
- The **⋮** menu, drag handle and focus-mode crosshair remain.
- Click the chevron again to expand and restore full card visibility.
    - Collapse state is saved per user per board, as before.
    - **Collapse all** and **Expand all** for swimlanes live in the toolbar's [**Lanes** menu](#the-lanes-menu) under **All lanes** *(1.3+)*. The one that would do nothing is disabled, and the line under them says why ("All lanes are open.").

Admins can double-click the swimlane band, or choose **Edit swimlane…** from its **⋮** menu (the other roles see Focus lane and Copy link there), to open the Edit Swimlane modal.

Admins add a swimlane with **+ Add swimlane** below the last lane (once the board has one), or insert one next to an existing lane with **Add swimlane above…** or **Add swimlane below…** in its **⋮** menu.

### Sort swimlanes

Swimlanes appear in one shared **board order** for everyone. To see them another way without changing the board for your team, sort your own view with the **Lanes** control in the row above the board.

- The control always says what you are looking at: **Lanes (shared): Board order**, or for example **Lanes (only you): Sorted by Priority ↓** or **Lanes (only you): Sorted by Name A→Z**.
    - While a sort is on, the control is tinted and the [Your view](filtering.md#your-view) line under the toolbar names it, for example "Your view: sorted by Priority, Critical to Low", with **Clear sort** to go back to the board order.
    - When extra rules apply (a tie-breaker, pinned lanes, or lanes with no value shown first), the summary ends with **+N**; hover it, or listen to its name with a screen reader, for the full rule.
- **Applying, changing or clearing a sort never changes the board order.** Nothing is saved to the server or to your browser. The sort is part of the board's address, so it survives a reload and switching between Board, Summary and History, and a copied link opens the same sorted view for whoever opens it, still personal to them. Opening the board from the board list starts on the board order.
- **Sort lanes by** offers the lane's **Name** and **Health**, the board's swimlane fields (text, number, date, single select, multi-select and checkbox), and computed values: **Card count**, **WIP usage** and **Sum of** any number card field. A field no lane has a value for yet is marked "No values yet". With more than eight choices the list becomes a search box: type to narrow it, use the arrow keys to move and **Enter** to choose.
- **Direction** is named for the field: A → Z, Highest first, Newest first, the field's first option → last option, Option order, Checked first, Off track → On track, Most first or Fullest first, each with its reverse. Text sorts ignore case and accents and put "Team 2" before "Team 10". A multi-select sorts by the lane's first selected option.
- **Then by** picks one tie-breaker, in its own default direction; after it, ties keep the board order.
- **Lanes with no value** go **Last** by default in either direction, or **First**. No value means no health status, no WIP limit for WIP usage, or no card value for a Sum. A lane with no cards counts as 0 cards.
- **Pinned to the top** keeps chosen lanes above the sort, in board order among themselves (also from the pin button on each lane band while a sort is on). Pinned lanes carry a **Pinned** tag. Pins belong to your sort, not to the lane.
- While a card filter is on, **Card count** and **Sum** sort by the cards the board shows, so the order matches what you see; WIP usage always counts the whole lane.
    - When the board has a [swimlane value](computed-values.md) that is a Sum of that field or a plain Card count, **Card count** and **Sum** sort by the number the band shows for it. That is the server's number, so a whole-lane value or a card that is not loaded counts.
    - The first such value in band order is used, even when it sits behind the band's **+N**.
    - With a card filter on, the sort uses the "of shown" number for a follow-mode value and the whole-lane number for a whole-lane value.
    - The sort uses the cards loaded in the browser while that number loads, when the read fails, or when a filtered read is too large to send.
    - While lanes are sorted by Card count or a Sum, each band shows that value ("11 cards", or "4 cards shown" with a filter on; a whole-lane value's number is not "shown"), unless the expanded band already shows the same count or sum as a swimlane value. A collapsed band folds those away, so it shows the sorted value.
    - A Health sort names the status ("Health: At risk") on a collapsed band, which draws the shape only.
- **On a phone** (below 600 px) the **Lanes** control is a full-width row, and the Lane order popover is a bottom sheet with the same controls in the same order. It dims the board, keeps **Done** pinned at the bottom, and returns focus to the Lanes control when you close it with **Done**, **Escape**, a tap outside, or by swiping down on the sheet's title. **Clear sort** in the [Your view](filtering.md#your-view) line is shortened to **Clear** (its accessible name stays "Clear sort").
- **One status line on a phone.** Several sentences can sit above the first lane: the lane-filter notice, a notice about your sort (a deleted field, for example), a live re-sort message and the [Your view](filtering.md#your-view) line.
    - On a phone only the most recent shows; the rest open in place from a button such as **2 more** under it, which becomes **Show less**.
    - Each is still announced once by screen readers, and opening the list announces nothing.
    - If a line stops applying and only one is left, the list closes by itself, and focus moves to the Lanes control if the button had it.
    - Pins are always a list with a **Pin a lane** picker.
- **Reorder lanes** (board admins, while the board order is showing, phone only) opens a list of the lanes with **Move *Lane* up** and **Move *Lane* down** buttons, an alternative to dragging a lane.
    - Moving a lane changes the board order for every member.
    - The moved row keeps an outline, focus stays on the button you pressed, and the result is announced ("Partner API moved up. Now 2nd of 6 lanes.").
    - The first lane's up button and the last lane's down button are disabled and say so.
    - **Undo** reverts the last move; **Back to lane order** returns to the sort controls.
- **Lanes with no value are labeled.** The lanes with no value for the field sit together, and a label above them says how many and where they are: "No priority (2) · shown last" (or "shown first").
    - For WIP usage it reads "No WIP limit (2)", for a Sum "No Budget values (2)" and for Health "No health status (2)".
    - Pinned lanes are not in the group; they stay on top.
    - If a frozen or held order leaves the group split, or somewhere other than where the label says (not last, or not first), no label is drawn rather than a wrong one.
- **The sorted value on the band.** A field you sort by that the band does not show (it is behind **Details**, or hidden on the band) appears once on the band as "Priority: High".
    - A WIP usage sort shows "WIP 3 / 4" when the band has no WIP line of its own.
    - With a lane collapsed, its band also shows its place in this view (1, 2, 3...), never a stored position, and a WIP usage sort adds a small meter.
    - **Go to lane** finds a lane by name without changing the order.
- Collapsing a lane never changes where it sorts. Lanes hidden by lane filters keep their sorted place.
- If the field you sort by is deleted, lanes go back to the board order and the control says so; a deleted tie-breaker just stops breaking ties. A link that sorts by a field you can't use opens in board order and says so.
- While a sort is on, dragging a lane does not change the board order.
    - Members and admins see the same popover; members see "Only board admins can change the board order for everyone."
    - *(1.3+)* Pressing a lane's reorder handle while a sort is on opens "Lanes are sorted by Priority, so they can't be dragged. To move Partner API:" with **Pin to the top** and **Turn off the sort and reorder** ("Turning off the sort shows the board order. Dragging there changes it for everyone.").
    - Nothing changes for anyone until you choose.
    - <kbd>P</kbd> on a focused handle pins or unpins the lane.


### The Lanes menu

*(1.3+)* The board toolbar's **Lanes** menu, between **Filters** and **View**, is the one home for the lane controls. It opens attached to its button and lists, top to bottom:

- A line with the board's lane, card and in-progress counts, for example "3 lanes · 29 cards · 12 in progress".
- **Go to lane** (`J` / `K`): a **Find a lane** box and the lanes in the order the board draws them, each with its color and card count. See [Go to a lane](#go-to-a-lane).
- **Filter by lane…** opens the **Filters** panel at the lane filters. The lane filter itself stays in Filters.
- **Sort lanes by**: the [lane sort](#sort-swimlanes) picker. "Everyone on this board sees this order. Choose a field to sort lanes for yourself."
    - Board admins also read "Admins can save a sort as the board order."
    - While a sort of your own is on, the menu's button reads, for example, **Lanes (only you): Sorted by Priority ↓**, and the [Your view](filtering.md#your-view) line with **Clear sort** shows under the toolbar.
- **All lanes** (`E`): **Collapse all** and **Expand all**. `C` collapses the lane under the pointer.
- **Hide lanes with no matching cards**, the same setting as in the lane filters.

Children mode has no Lanes menu: its lane picker is **Show lanes** in **View**.

### Go to a lane

<span class="vb-version" title="Added in 1.3">1.3+</span>

On a board with many lanes, **Go to lane** at the top of the toolbar's [**Lanes** menu](#the-lanes-menu) (on a phone, below 600px wide, the top of the **Lanes** sheet) has a **Find a lane** box and a list of the lanes in the order the board draws them, a [lane sort](#sort-swimlanes) included.

- Each lane shows its color, its overdue and stale counts (the same counts its band shows), its card count, **Collapsed** when it is collapsed, and **Current** for the lane you are on.
- While a filter or quick filter is on, a lane none of whose cards match is still listed, marked **No matching cards**.
- Lanes hidden through **View**, by the lane filters, or by **Hide lanes with no matching cards** are not listed (they are not on the board to go to); a line at the bottom counts them and names the reason.

Type to narrow the list by lane name, use **↑** and **↓** to move, and press **Enter** or click a lane. Its band moves to the top of the board (a collapsed lane stays collapsed), focus lands on the lane's collapse button, and screen readers hear the lane, its position and its counts, for example "Lane Backend, 4 of 52, collapsed, 3 overdue". **Esc** closes the list and returns focus to the button.

Press **J** and **K** to go to the next and previous lane without the list; see [Keyboard shortcuts](keyboard-shortcuts.md#board-actions). The button is not shown on a board with one lane, in Children mode or in Matrix.

### Reorder lanes by hand

<span class="vb-version" title="Added in 1.3">1.3+</span>

Board admins change the board order, for every member, with the reorder handle at the start of each lane band. Members get no handle. The handle is 32 px, 44 px on touch.

- **Drag** the handle. Lanes collapse to their headers while you drag, so a long board fits.
    - A blue line with a label such as "Drop here: 2nd of 5" shows where the lane will land, and a dashed outline marked "Was 3rd" holds its old slot; screen readers hear "Drop here: 2nd of 5 lanes." as the slot changes.
    - Dropping, Escape or letting go outside the board clears both marks.
    - With a sort on there is no drop line (lanes cannot be dragged then).
- **Keyboard**, with focus on a handle:
    - <kbd>Alt</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd> (<kbd>⌥</kbd> on macOS) moves the lane one place, and <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd> to the top or bottom.
    - Or press <kbd>Space</kbd> to pick the lane up, <kbd>↑</kbd> / <kbd>↓</kbd> to move it and <kbd>Space</kbd> to drop it; <kbd>Esc</kbd> puts it back.
    - Without <kbd>Alt</kbd>, <kbd>↑</kbd> / <kbd>↓</kbd> go to the next lane's handle.
    - Focus stays on the handle, and moves skip lanes your lane filters hide.
- Every result is announced: "Partner API moved up. Now 2nd of 5 lanes.", or at an edge "Partner API is already first."
- After a move, "Lane order changed for all 14 members." (or "for 1 member") offers **Undo** for 10 seconds (failure: "Failed to undo. Please try again.").
    - Moves within 10 seconds of each other are one change, so one **Undo** restores the order from before the first.
    - If another admin changed the board order after your move, Undo does not overwrite it: the board shows their order and the toast says "Undo did not apply: *Name* changed the board order since."
- If the save fails, the lane goes back and an alert says "Failed to save lane order. Please try again. Partner API is back in 3rd place."
- Each move is listed in Activity as "*Name* changed the board order: 2 lanes moved.", and teammates watching the board see the same notice.
- On a phone, **Move *Lane* up** / **down** in the Lane order popover's **Reorder lanes** list and **Move earlier** / **Move later** in a lane's actions save the same way: the same toast and **Undo**, the same Activity entry, and if another admin changed the board order first, the same failed-save alert with the board showing their order.
- **Save as board order…** *(1.3+, board admins, while a sort is on)* makes the order you are looking at the board order for everyone. A confirmation, "Save this as the board order?", says how many members it affects and previews the new order: each lane says how it moves ("Stays 2nd", "Up 1", "Down 1") and notes **Pinned**, **Hidden by filter** or **No *field***. Every lane is saved, including lanes your lane filters are hiding (the dialog says how many), and pinned lanes are saved at the top.
    - **What is saved is the order on screen.** When **Card count** or **Sum of** counts only the cards your card filters show, the dialog names those filters above the preview ("Card count is counting only cards that match your filters: Label: Renewal."), and the saved order is that filtered snapshot. Activity records the filters too, except that a **Parent** filter on one card reads "Parent: a specific card" and a **Parent lane** filter reads "Parent lane: a specific lane", because everyone on the board can read that entry.
    - After **Save board order**, your sort turns off and the lanes stay where they are.
        - A toast, "Board order saved for all 14 members.", offers **Undo** for 10 seconds (the timer pauses on hover or focus).
        - Undo puts every lane back and turns your sort and pins back on.
        - If another admin changed the board order meanwhile, Undo does not apply: the board shows their order, your sort stays off, and the toast names who changed it.
    - If the save fails, the dialog stays open, your sort stays on, and it says "Failed to save board order. Please try again." If another admin changed the board order while the dialog was open, the save is refused once, the preview is rebuilt from their order, and the dialog names who changed it, so one admin never silently overwrites another.
    - Activity lists each save ("Jordan Diaz changed the board order: sorted by Card count, counting cards matching Label: Renewal, 4 lanes moved.") and each Undo, for as long as the Activity window and the board's [change feed retention](../api/events.md#retention) allow. A personal sort is never recorded. When the sort, or its **then by**, uses an admin-only lane field, the entry reads "sorted by a field" instead of naming it.
    - **Restore previous board order.** After the 10-second Undo, board admins get this button on the Activity entry for any board order change (members see the entry only).
        - It opens the same confirmation previewing the order before that change; lanes created since keep their current order at the end, and deleted lanes are skipped.
        - **Save board order** writes it ("Board order restored.") and Activity records it ("Jordan Diaz restored the previous board order: 3 lanes moved."). Your own sort stays on.

- **Keep sorted as things change** *(1.3+, in the Lane order popover, on by default)*. With a sort on, other people's changes (cards added or moved, field values edited, a new board order) can change where lanes belong.
    - Lanes never move under you: a change from someone else is held while you are dragging, typing, have a card or a menu open, or moved the pointer or pressed a key in the last 2 seconds.
    - The values on the lane band update at once; only the positions wait, and the lane that changed is tagged **Changed** with "Partner API changed. Lanes will re-sort when you pause." and **Re-sort now**.
    - When you pause, lanes glide to their new places in 200 ms (no motion with reduced motion), and the lane under your pointer or focus stays put on screen.
        - "Lanes re-sorted: Partner API moved up 2." (or "3 lanes moved.") is announced once per batch, and each moved lane carries a **Moved up 3** tag and an outline for 6 seconds.
        - The message waits while you hover or focus it, and **Dismiss** clears it.
        - Your own changes apply at once.
    - Turn the toggle off to freeze the order: the control shows the time ("Sorted by Card count ↓ · 10:42 AM"), lanes that would move are tagged **Would move up 2**, and "1 lane has changed since 10:42 AM." offers **Sort again**.
    - When a teammate changes the board order while your sort is on, your sort stays: "Dana Okafor changed the board order. Your sort is still on." with **Reset to board order** and **Dismiss**.
        - With no sort on, the new board order arrives under the same hold and glide, with "Dana Okafor changed the board order: 2 lanes moved."
        - When the change does not name its author (a lane dragged by hand), the message reads "The board order was changed."

The filter strip's lane filter trigger is named **Lane filters**, so it is never confused with this control.

### Swimlane limits

<span class="vb-version" title="Added in 1.3">1.3+</span>

A swimlane can carry its own WIP limit and weight limit, the same way a column does. On a board whose rows are customers, projects or candidates, this is the limit you usually want: "no more than three in flight for this client."

Set them in the **Edit Swimlane** modal (board admins), under **Limits**:

- **WIP limit** and **Weight limit.** Leave a field empty, or enter `0`, for no limit.
    - The helper under each field shows the row's current count ("Now 4").
    - When the new limit is already below that count, a note says so and says what happens next for the enforcement you selected: nothing already in the row moves.
    - With **Block, admins can override**, new cards are refused unless a board admin overrides.
    - With **Block for everyone**, they are refused for everyone.
    - When the limit is not enforced (**Follow board settings** on a board that enforces nothing), it only shows on the row.
- **Columns that count.** Only cards in the checked columns count toward the row's limits. By default every column not marked as done counts, so a finished card stops counting the moment it reaches a done column. Deleting a column removes it from every row's selection; a row left with none goes back to the default.
- **When the row is full.** **Follow board settings** (the default) applies the board's **Enforce WIP limits** (including **Hard mode (no admin override)**) and **Enforce weight limits** rules, exactly as for columns.
    - **Block, admins can override** refuses the move and lets a board admin move anyway (and the card's assignee, [when enabled](board.md#letting-a-cards-assignee-move-it-anyway) and unless they assigned the card to themselves).
    - **Block for everyone** is the hard mode: nobody, board admins included, can add a card past the row's WIP limit.
    - A weight limit can always be overridden by a board admin, as on columns, and by the assignee on the same terms.
    - After the board's weight limits are [switched to card counts](board.md#turning-weight-off-on-a-board-with-weight-limits), a row's weight limit does not apply under any of these rules until they are restored.

**What the row shows.** Once a row has a limit, its band shows one state line in the right-hand stats, worst state first:

| State | Line |
|---|---|
| Under the limit | `WIP 4 / 6` |
| At the limit | `WIP 5 / 5 · at limit`, only when the board's **Show at-limit WIP indicator** setting is on; otherwise the line reads `WIP 5 / 5` |
| Over the WIP limit | `WIP 5 / 4 over` in warning (orange) text, like an over-limit column header (a blocked icon before `WIP 5 / 4 over` when the row is in hard mode) |
| Over the weight limit | `Weight 18 / 12 over` in warning text |

The words carry the state. A collapsed row hides the calm states but keeps the two over-limit ones.

### Swimlane default team

<span class="vb-version" title="Added in 1.3">1.3+</span>

A swimlane can carry a **default team**: the board members who work that row, for example the people on one customer account. New cards created in the lane, and children created with **Add child** from its cards, are pre-assigned to the team.

A card has one assignee, so only the **first** person on the team (in team order) who can be assigned is pre-assigned; the others are named in the caption ("Also on the team, not assigned: ..."). Existing cards never change when the team does.

Set it in the **Edit Swimlane** modal (board admins), under **Default team**. Each person is a row with a **Remove** button; **Add a member** lists the board's active, listed members who are not viewers. On a phone, Edit Swimlane is a full-screen sheet.

- **Pre-assignment is never silent.** The Add card input in a cell (and the phone composer) and the Add child dialog show the pre-assigned person as a chip under **Assignees**, with a caption saying where it came from:
    - For Add card: "From the Acme Corp default team. Remove anyone this card shouldn't have."
    - For Add child: "From the Acme Corp default team on Pipeline, the lane the parent is in. Delivery's own lanes are not consulted."
    - **Unassign NAME** removes them for that card only, and **+ Add** puts them back; assign someone else in card detail afterward.
    - The Add child dialog's header names the parent card and its column ("Parent: Acme: platform renewal · Qualify"), and on a phone both sheets have **‹ Board** to go back.
- **The pre-assigned person is notified.** Being pre-assigned is an assignment like any other: the person gets the usual "You were assigned to ..." notification under their **Card assigned to me** preference (in-app, and email when they turned it on), once per card, from Add card and Add child alike.
    - Nobody is notified when you assign yourself, when you removed the chip (Unassign), or when nobody on the team can be assigned there.
    - Only this pre-assignment notifies: a card created with an assignee any other way (the API without `notify_assignee`, MCP, import) does not.
- **Add child uses the parent's lane.** A child gets the team of the lane its parent is in; the child board's own lanes are not consulted. A team member who can't be assigned on the child board is skipped (the next person is used) and never shown as a chip. If the person on the chip can no longer be assigned there by the time you select **Add to \<board\>**, the child is created unassigned, never given to someone the dialog did not show.
- **Add card checks only this board.** Add card (the cell input and the phone composer) pre-assigns the first team member who can be assigned on the lane's own board. It does not skip someone who can't open a child board this lane's parents use: the card being added lives on this board, and a child board only matters later, for Add child. Add child does skip them (above), and Edit Swimlane flags them (below), so the gap is visible before it matters.
- **Warning in Edit Swimlane.** A team member who can't be assigned on a child board this lane's parents use (the boards its parent cards already have children on, and the board's default child board) is flagged with a dashed warning border and "No access to Delivery: skipped on new children". A board you can't open yourself is counted, not named. Remove them, or give them access to that board, to clear it.
- **Deactivated people.** A deactivated person who is still on a lane team is marked "Deactivated: remove to save the team". They are never pre-assigned, and a change to the team can't be saved until they are removed (one click on **Remove**).
- **On the lane band.** The team is not on the band itself. It is the first row in the band's **Details** panel: "Default team: Mia Reyes, Dan Kovacs".

- **Leaving the board.** Removing someone from the board, in the app or in the Django admin, removes them from every lane team on it. Someone who loses access another way (a group change, or becoming a viewer) keeps their id in the lane's team in the API until someone edits that team; the Edit Swimlane modal hides them in the meantime, and neither Add card nor Add child pre-assigns or notifies them.

### Swimlane rollup

<span class="vb-version" title="Added in 1.3">1.3+</span>

A board can show, in every swimlane band, the total of one card [number field](custom-fields.md) over the lane's open cards, for example `$413k open` on a sales board whose cards carry a deal amount.

- "Open" means every card in the lane that is not in a column marked done; archived cards never count.
- Cards without a value add nothing.
- The total uses the field's prefix, suffix and decimal places, so a field with prefix `$` and suffix `k` reads `$413k open`.
- It sits after the WIP line in the band and updates live as cards are created, moved, edited and archived.

To choose the field, a board admin opens **Board settings → Rules & limits → Limit enforcement → Swimlane rollup** and picks one of the board's number fields, or **None** (the default, which shows no total). Other members see the choice as a read-only line.

Deleting the field turns the rollup off. Changing the field to another type hides the totals until it is a number field again; the settings then say why.

The lane's own WIP limit is set in **Edit Swimlane** (see [Swimlane limits](#swimlane-limits) above); the rollup does not affect limits or moves.

**What a move does.** A move is checked against a row only when it adds to the row's count: the card enters one of the row's counted columns from another row, from a non-counted column of this row, or by being created or restored there. Moving between two counted columns of the same row never trips the limit.

- While you drag over a full cell it turns amber with a dashed edge and names the limit (for example "WIP limit 5/5 · Payouts"); keyboard announcements carry the same verdict.
- A refused drop shows the column-limit toast naming the row, or both when a column and a row limit trip.
- Board admins get **Move anyway (admin override)** for a soft limit, never for a hard one.
- The card's assignee gets **Move anyway (assignee override)** for a soft limit, [when enabled](board.md#letting-a-cards-assignee-move-it-anyway) and unless they assigned the card to themselves, never for a hard one.

Board import restores row limits as exported and does not check them, as with column limits.

### Swimlane focus mode

Focus mode collapses all other swimlane rows so you can work with a single swimlane without distraction, which helps on dense boards with many swimlanes.

**Entering focus mode:** hover over any swimlane band to reveal the crosshair icon (⊙) beside the lane name, and click it. The icon is always visible (highlighted in blue) when that swimlane is currently focused.

**What changes when focus is active:**

- All other swimlane rows are collapsed and their cards are hidden.
- A blue banner appears between the board toolbar and the scroll area: "Focused on: *[swimlane name]*".
- The URL updates to include `?focus=<swimlane_id>`, so focus mode can be bookmarked and shared.
- [Lane filters](filtering.md#lane-filters) keep applying while a lane is focused: the rules decide which lanes show, and focus decides which one is expanded.
    - Other lanes that match stay as collapsed rows with their counts, and lanes that don't match stay hidden.
    - The focused lane always shows; if it doesn't match the rules, the banner adds "· doesn't match lane filters".
    - With no lane filters, other lanes are simply collapsed.
    - Editing or clearing the rules takes effect immediately, and on exit the collapse state is restored while the rules keep applying.

**Exiting focus mode:**

- Click **Exit focus** in the blue banner.
- Press **Escape**.
- Reload the page without the `?focus=` param.

On exit, the swimlane collapse state is restored to exactly what it was before focus was entered.

**Edge cases:**

- If the focused swimlane is deleted while focus mode is active (e.g. by another session), focus mode exits automatically and the collapse state is restored.
- If the `?focus=` URL param contains an ID that no longer exists on the board, it is silently ignored.

## Dimension matrix

<span class="vb-version" title="Added in 1.3">1.3+</span>

The matrix is a third layout of the **Board** tab, beside **Cards** and **Children**: one row per card and one column per [dimension field](custom-fields.md#dimension-fields-13), so you can see patterns across cards, such as which cards have no plan owner on a dimension, where one dimension is stuck, or how many cards are blocked on the same thing. It is read-only.

- **Opening it.** Pick **Matrix** in **View › Show as**, or press <kbd>M</kbd> until it shows.
    - Matrix appears once the board has at least one [dimension field](dimension-fields.md), for every role and on a phone too. A board admin sets one up in Board settings › Card fields.
    - Until then **Show as** offers no Matrix, <kbd>M</kbd> does not switch to it, and a remembered or linked Matrix view opens on Cards (the remembered choice is kept).
    - `?layout=matrix` links to it, and the choice is remembered per board in your browser.
- **Rows.** The pinned first column shows the card title, then its column, the assignee's initials, "N children" on a parent board, and its health: "N need attention" (warning icon) when a dimension is open and its plan's target date has passed, else "Sitting N d" when no dimension has changed for the card's column's [staleness threshold](notifications.md#staleness-threshold) (never in a done column or a column set to never go stale), else "Moving".
- **Cells.** Each cell shows the dimension's state name, its age ("Today", "3 d") and, while open or not set, the plan owner's initials or **Unassigned**.
    - The four resolutions differ by shape, not only color: **Open** (ring), **Done** (check, green tint, owner hidden), **Not applicable** (dash, stripes) and **Not set** (dotted ring, dashed border, aged from when the card entered its column).
    - A cell the lane marks not applicable reads "Not applicable" with "Lane rule" in place of the age.
    - An open or not-set cell unchanged for the board's staleness threshold or more is **stale** (clock, amber); this uses the board's number, not the column's, so it can differ from the row health.
    - A lock shows when a later column's [entry requirements](entry-requirements.md) include the dimension and the cell does not meet them.
    - **Hide key** hides the legend.
- **Headers.** Each dimension header names the columns whose entry requirements use it ("Entry to Demo", or "No entry requirement"), a sort button that cycles **Oldest in state**, **State** and off, and four counts ("12 open · 20 done · 5 n/a · 3 not set").
    - Counts cover every card matching the filters, not just the loaded page, and ignore the dimension's own count filter.
    - Selecting a count filters the matrix to that resolution with a toolbar chip (select again to remove); a zero count is disabled.
    - When that dimension's Filter panel row also picks exact choices or another operator, the matrix can't apply it, so counts are disabled and the header says "Set in Filters with other options".
- **Toolbar.**
    - **Sort**: Board order (default), Needs attention first, Sitting longest first (ranked by raw days since the last dimension change, so a "Moving" row can still lead), or one dimension by Oldest in state or State; ties keep board order.
    - **Group**: Column (default; each group says how many cards are not ready for the next column, for example "Entry to Demo: 4 of 10 not ready"), Swimlane (each group names the dimensions the lane marks not applicable) or None.
    - **Dimensions**: show, hide and reorder columns ("Dimensions 4 of 5"); hiding one drops its sort, but its filter stays applied with its chip.
    - "Showing 12 of 40 cards" is announced politely.
- **Default scope and remembered view.** The matrix opens on **Only outstanding checks** (1.3+): cards with at least one shown dimension open or not set.
    - **Show everything** (or the toggle) lists every card; when nothing is outstanding the matrix says "Every card is ready".
    - Sort, group, the shown dimensions and their order, and the scope are remembered per board in your browser; **Reset view** restores sort, group and the dimensions.
    - When grouped by column, a group that is not ready for the next column names the dimensions behind it ("needs Technical fit, Security").
- **Filters.** The matrix honors the Filter panel's search, assignee, label and priority rows and each dimension's **Resolution**, **Unassigned** and **Stale** filters (1.3+).
    - The header counts toggle those same filters: a selected count shows as a filter chip in the matrix toolbar and in the Filter panel, clears from either, and is saved with a [saved filter](saved-filters.md).
    - The toolbar builds the same chips as the Filter bar: one for the dimension's states, one for Unassigned and one for Stale, and each chip removes only its own part.
    - Sorting, grouping and filtering all run on the server.
- **Large boards.** The matrix loads 50 cards at a time; **Show 50 more** continues in the same order and moves focus to the first new row. If a page fails to load, the loaded rows stay and **Retry** takes its place. Many dimensions scroll sideways inside the matrix with the card column pinned.
- **Drill-down.** Selecting a cell opens a peek panel over the matrix, without moving the grid.
    - The panel shows the card's lane and column, title, first description line and attention line, then **Dimensions** with "2 of 4 done · 1 needs attention · 1 not applicable" (not applicable is left out of the total).
    - The dimension you opened shows In this state, Owner (or Unassigned), Next action and Target date ("Nov 20, passed"); the others are one line each.
    - **Previous** and **Next** step through the rows, **Open card** opens the card sheet for edits, and **Back to matrix** or Escape closes the peek and returns focus to the cell.
- **States.** "No cards match these filters" keeps the headers and offers **Clear filters**. While loading, the headers draw from the field list and the rows are placeholders. "Couldn't load the matrix" offers **Try again** and **Back to Cards**.
- **On a phone.** Below 600 px the matrix is a list: dimension buttons pick the one in focus, with its counts and "Showing 40 cards · grouped by column · Security review in focus" under them. Each card shows the focused dimension's state, age and owner in full and the others as marks (a check mark for done, ○ open, – not applicable, ◌ not set); tapping a card opens its card detail.
- **Keyboard and screen readers.** The matrix is a read-only grid with one Tab stop: arrow keys move by cell, Home and End go to the row's ends, Ctrl+Home and Ctrl+End to the first and last cells, Page Up and Page Down move about ten rows (Page Down on the last loaded row loads the next page), and Enter or Space opens the peek. Group header rows are skipped. Each cell is announced as dimension, state, resolution, age, stale, owner, what it blocks, then the card.
- **Filters in the matrix.** The matrix applies the Filter panel's search, assignee, label (with **All / Any**), priority, due date (presets and Custom range), blocked only, planned, the lane filter (as the lanes it keeps), **Match filters with: Or**, and each dimension's Resolution, Unassigned and Stale (1.3+).
    - "Due today" and "Due this week" use your time zone, as in Cards; "Overdue" uses the instance's date in both.
    - When it can't apply an active filter it says "Not applied in Matrix", names it with the reason, and adds "Results may include cards these would hide."
    - With **Match filters with: Or**, when another card filter is left out, it says "Results may leave out cards that match only these." instead. A lane filter always narrows, even under Or, and the note says both.
    - It can't apply: card fields set to an operator or exact choices, sub-columns, track states and entry requirements (each "works only in Cards"), parent and parent lane ("depends on which boards you can open"), and a lane filter that keeps more than 100 lanes.
    - When filters it applies leave no cards, it says "No cards match these filters" and offers **Clear filters**.

!!! note "Not in this release"
    Nested child rows are not yet available.

## Lane bands and Details

Each lane starts with a one-line band: the lane name, health, its Band fields, **Details**, the overdue and stale counts (plus a lane limit when exceeded) and the lane total (`$413k open`) when the board has chosen one.

- The band stays pinned under the column headers while you scroll the lane, and the next lane's band pushes it away.
- **Details** opens a panel under the band with the Band fields that did not fit, the Details fields, the default team, and a lane limit that is not exceeded; it stays pinned under the band and leaves with the lane (on a short window it scrolls inside itself).
- **Details** appears only when there is something to show, and not on a collapsed lane.
- **Collapse all** in the toolbar's **Lanes** menu collapses or expands every lane.
