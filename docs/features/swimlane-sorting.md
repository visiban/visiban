# Sort your swimlanes

Sort lanes for yourself from the column headers or the Lanes menu, without changing the board for anyone else.

**Why it matters:** the lanes that need you can sit at the top.

## Sort swimlanes

Swimlanes appear in one shared **board order** for everyone. To see them another way without changing the board for your team, sort your own view with the **Lanes** control in the row above the board.

- The control always says what you are looking at: **Lanes (shared): Board order**, or for example **Lanes (only you): Sorted by Priority ↓** or **Lanes (only you): Sorted by Name A→Z**.
    - While a sort is on, the control is tinted and the [Your view](filter-reference.md#your-view) line under the toolbar names it, for example "Your view: sorted by Priority, Critical to Low", with **Clear sort** to go back to the board order.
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
- **On a phone** (below 600 px) the **Lanes** control is a full-width row, and the Lane order popover is a bottom sheet with the same controls in the same order. It dims the board, keeps **Done** pinned at the bottom, and returns focus to the Lanes control when you close it with **Done**, **Escape**, a tap outside, or by swiping down on the sheet's title. **Clear sort** in the [Your view](filter-reference.md#your-view) line is shortened to **Clear** (its accessible name stays "Clear sort").
- **One status line on a phone.** Several sentences can sit above the first lane: the lane-filter notice, a notice about your sort (a deleted field, for example), a live re-sort message and the [Your view](filter-reference.md#your-view) line.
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

## The Lanes menu

*(1.3+)* The board toolbar's **Lanes** menu, between **Filters** and **View**, is the one home for the lane controls. It opens attached to its button and lists, top to bottom:

- A line with the board's lane, card and in-progress counts, for example "3 lanes · 29 cards · 12 in progress".
- **Go to lane** (`J` / `K`): a **Find a lane** box and the lanes in the order the board draws them, each with its color and card count. See [Go to a lane](swimlanes.md#go-to-a-lane).
- **Filter by lane…** opens the **Filters** panel at the lane filters. The lane filter itself stays in Filters.
- **Sort lanes by**: the [lane sort](#sort-swimlanes) picker. "Everyone on this board sees this order. Choose a field to sort lanes for yourself."
    - Board admins also read "Admins can save a sort as the board order."
    - While a sort of your own is on, the menu's button reads, for example, **Lanes (only you): Sorted by Priority ↓**, and the [Your view](filter-reference.md#your-view) line with **Clear sort** shows under the toolbar.
- **All lanes** (`E`): **Collapse all** and **Expand all**. `C` collapses the lane under the pointer.
- **Hide lanes with no matching cards**, the same setting as in the lane filters.

Children mode has no Lanes menu: its lane picker is **Show lanes** in **View**.
