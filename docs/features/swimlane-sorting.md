# Sort your swimlanes

Sort lanes for yourself, or keep your own lane order, without changing the board for anyone else.

## Sort swimlanes

Swimlanes appear in one shared **board order** for everyone. To see them another way without changing the board for your team, sort your own view with the **Lanes** control in the row above the board.

- The control always says what you are looking at: **Lanes (shared): Board order**, or for example **Lanes (only you): Sorted by Priority ↓** or **Lanes (only you): Sorted by Name A→Z**.
    - While a sort is on, the control is tinted and the [Your view](filter-reference.md#your-view) line under the toolbar names it, for example "Your view: sorted by Priority, Critical to Low", with **Clear sort** to go back to the board order.
    - When extra rules apply (a tie-breaker, pinned lanes, or lanes with no value shown first), the summary ends with **+N**; hover it, or listen to its name with a screen reader, for the full rule.
- **Applying, changing or clearing a sort never changes the board order.** With **Board order** chosen, nothing is saved to the server or to your browser. To keep a sort, use [My view](#my-view). The sort is part of the board's address, so it survives a reload and switching between Board, Summary and History, and a copied link opens the same sorted view for whoever opens it, still personal to them. Opening the board from the board list starts on the board order.
- **Sort lanes by** offers the lane's **Name** and **Health**, the board's swimlane fields (text, number, date, single select, multi-select, checkbox and person), and computed values: **Card count**, **WIP usage** and **Sum of** any number card field. A field no lane has a value for yet is marked "No values yet". With more than eight choices the list becomes a search box: type to narrow it, use the arrow keys to move and **Enter** to choose.
- **Direction** is named for the field: A → Z, Highest first, Newest first, the field's first option → last option, Option order, Checked first, Off track → On track, Most first or Fullest first, each with its reverse. Text sorts ignore case and accents and put "Team 2" before "Team 10". A multi-select sorts by the lane's first selected option.
- **Person fields** (1.3+) sort by the shown name, A → Z or Z → A. A former member sorts as **Former member**.
- **Then by** picks one tie-breaker, in its own default direction; after it, ties keep the board order.
- **Lanes with no value** go **Last** by default in either direction, or **First**. No value means no health status, no WIP limit for WIP usage, or no card value for a Sum. A lane with no cards counts as 0 cards.
- **Pinned to the top** keeps chosen lanes above the sort, in board order among themselves (also from the pin button on each lane band while a sort is on). Pinned lanes carry a **Pinned** tag. Pins belong to your sort, not to the lane.
- While a card filter is on, **Card count** and **Sum** sort by the cards the board shows, so the order matches what you see; WIP usage always counts the whole lane.
    - When the board has a [swimlane value](computed-values.md) that is a Sum of that field or a plain Card count, **Card count** and **Sum** sort by the number the band shows for it. That is the server's number, so a whole-lane value or a card that is not loaded counts.
    - The first such value in band order is used, even when it sits behind the band's **+N**.
    - With a card filter on, the sort uses the "of shown" number for a follow-mode value and the whole-lane number for a whole-lane value.
    - The sort uses the cards loaded in the browser until that number has loaded once for the current filter, or when a filtered read is too large to send.
    - While lanes are sorted by Card count or a Sum, each band shows that value ("11 cards", or "4 cards shown" with a filter on; a whole-lane value's number is not "shown"), unless the expanded band already shows the same count or sum as a swimlane value. A collapsed band folds those away, so it shows the sorted value.
    - A Health sort names the status ("Health: At risk") on a collapsed band, which draws the shape only.
- **On a phone** (below 600 px) the **Lanes** control is a full-width row, and the Lane order popover is a bottom sheet with the same controls in the same order. It dims the board, keeps **Done** pinned at the bottom, and returns focus to the Lanes control when you close it with **Done**, **Escape**, a tap outside, or by swiping down on the sheet's title. **Clear sort** in the [Your view](filter-reference.md#your-view) line is shortened to **Clear** (its accessible name stays "Clear sort").
    - The lanes on the board follow the sort there too. While it is on, **Move earlier** and **Move later** are not in a lane's actions, as lanes cannot be dragged on a wider screen. In [My view](#my-view) they stay, and move the lane in your own order.
- **One status line on a phone.** Several sentences can sit above the first lane: the lane-filter notice, a notice about your sort (a deleted field, for example), a live re-sort message and the [Your view](filter-reference.md#your-view) line.
    - On a phone only the most recent shows; the rest open in place from a button such as **2 more** under it, which becomes **Show less**.
    - Each is still announced once by screen readers, and opening the list announces nothing.
    - If a line stops applying and only one is left, the list closes by itself, and focus moves to the Lanes control if the button had it.
    - Pins are always a list with a **Pin a lane** picker.
- **Reorder lanes** (phone only; board admins while the board order is showing, and everyone in [My view](#my-view)) opens a list of the lanes with **Move *Lane* up** and **Move *Lane* down** buttons, an alternative to dragging a lane.
    - Moving a lane changes the board order for every member. In My view it changes only your order.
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
- While a sort is on and **Board order** is chosen, dragging a lane does not change the board order.
    - Members and admins see the same popover; members see "Only board admins can change the board order for everyone."
    - *(1.3+)* Pressing a lane's reorder handle while a sort is on opens "Lanes are sorted by Priority, so they can't be dragged. To move Partner API:" with **Pin to the top** and **Turn off the sort and reorder** ("Turning off the sort shows the board order. Dragging there changes it for everyone.").
    - Nothing changes for anyone until you choose.
    - <kbd>P</kbd> on a focused handle pins or unpins the lane.

- **Keep sorted as things change** *(1.3+, in the Lane order popover, on by default)*. With a sort on, other people's changes (cards added or moved, field values edited, a new board order) can change where lanes belong.
    - Lanes never move under you: a change from someone else is held while you are dragging, typing, have a card or a menu open, or moved the pointer or pressed a key in the last 2 seconds.
    - The values on the lane band update at once; only the positions wait, and the lane that changed is tagged **Changed** with "Partner API changed. Lanes will re-sort when you pause." and **Re-sort now**.
    - When you pause, lanes glide to their new places in 200 ms (no motion with reduced motion), and the lane under your pointer or focus stays put on screen.
        - "Lanes re-sorted: Partner API moved up 2." (or "3 lanes moved.") is announced once per batch, and each moved lane carries a **Moved up 3** tag and an outline for 6 seconds.
        - The message waits while you hover or focus it, and **Dismiss** clears it.
        - Your own changes apply at once.
        - A sort by a number the server calculates, such as Card count, follows the same rules: a teammate's change is held when the new number arrives, a moment after the change itself. If the numbers can't be read again, lanes keep the order of the last ones that loaded.
    - Turn the toggle off to freeze the order: the control shows the time ("Sorted by Card count ↓ · 10:42 AM"), lanes that would move are tagged **Would move up 2**, and "1 lane has changed since 10:42 AM." offers **Sort again**. A re-sort that was waiting when you turned it off does not happen.
    - When a teammate changes the board order while your sort is on, your sort stays: "Dana Okafor changed the board order. Your sort is still on." with **Reset to board order** and **Dismiss**.
        - With no sort on, the new board order arrives under the same hold and glide, with "Dana Okafor changed the board order: 2 lanes moved."
        - When the change does not name its author (a lane dragged by hand), the message reads "The board order was changed."

The filter strip's lane filter trigger is named **Lane filters**, so it is never confused with this control.

## My view

<span class="vb-version" title="Added in 1.3">1.3+</span>

**My view** is your own lane order on a board. Everyone who can open the board can have one, viewers included, and nobody else sees it. It is saved to your account, so it follows you to every device.

Open the Lane order popover. Under **Who sees this order**, choose **Just for me**. The button then reads, for example, **Lanes: My view · Priority ↓** or **Lanes: My view · My order**, and a line under the toolbar says "Only you see this order."

- **Sort it.** Every choice in the popover is saved as you make it: field, direction, tie-breaker, pins and lanes with no value.
- **Or put lanes in your own order.** Drag a lane by its handle, or use the [handle's keys](swimlane-order.md#reorder-lanes-by-hand). On a phone use **Reorder lanes**, or **Move earlier** / **Move later** in a lane's actions.
    - The first move in a sorted view starts **My order** from the order on screen. Choosing a sort again keeps My order for later.
    - Each move says "Partner API moved to 1st of 6 lanes in your view. The board order did not change." and offers **Undo** for 10 seconds.
- **Switch back and forth.** **Board order** shows the shared order and keeps your view for next time.
- **Compare with board order** lists both orders side by side and says how far each lane moved for you: "2 higher", "1 lower" or "Same place".
- **Reset to board order** deletes your view in one click. **Undo** brings it back.
- **New lanes** join the end of My order with a **New lane** tag until your next visit. A lane you add yourself gets no tag.
- **When someone changes the board order**, My order stays as it is: "Dana Okafor changed the board order. Your view is unchanged." **See the new board order** opens the comparison, and **Dismiss** clears the message.
    - A sorted view keeps its sort, but tied lanes and pinned lanes follow the board order, so they can change places. The message then leaves out "Your view is unchanged." To settle ties another way, choose a tie-breaker.
    - Adding or deleting a lane is not a change of the board order, and shows no message.
    - When the last change does not name its author, for example one made through the API, the message reads "The board order was changed."
- **If a change can't be saved**, it stays on screen with a warning and **Try again**.
- **If My view can't be loaded**, the board says "Couldn't check for a saved view. Showing the board order." and offers **Try again**. When a sort that is just for you is on, the message ends "Showing your sort." instead, because the lanes stay in that sort. **Just for me** is unavailable until it loads, so a saved view is never overwritten.
    - The board waits 2 seconds for it. A slower answer that would not move any lane, because you have no view or yours is off, clears the message by itself. A slower answer with a view that is on does not move the lanes; the message changes to "Your saved view is ready. Showing the board order until you apply it." (or "Showing your sort until you apply it." when a sort that is just for you is on) and **Apply my view** applies it, turning off any sort that is on just for you. If **Try again** gets no answer in 10 seconds, you can press it again.

An admin's moves in My view change only that admin's view. To change the board for everyone, choose **Board order** first.

Good to know:

- A second tab that is already open shows your change after a reload.
- A copied link does not carry My view: each person sees their own.
- The public demo board has no My view.
- Board admins see how many members use their own order, never whose or what it is. See [Lane order in board settings](board-settings.md#lane-order).

## The Lanes menu

*(1.3+)* The board toolbar's **Lanes** menu, between **Filters** and **View**, is the one home for the lane controls. It opens attached to its button and lists, top to bottom:

- A line with the board's lane, card and in-progress counts, for example "3 lanes · 29 cards · 12 in progress".
- What a lane is: "A swimlane, or lane, is a row that groups cards, for example by customer or project."
- **Go to lane** (`J` / `K`): a **Find a lane** box and the lanes in the order the board draws them, each with its color and card count. See [Go to a lane](swimlanes.md#go-to-a-lane).
- **Filter by lane…** opens the **Filters** panel at the lane filters. The lane filter itself stays in Filters.
- **Sort lanes by**: the [lane sort](#sort-swimlanes) picker, with the choice between **Just for me** ([My view](#my-view)) and **Board order**. "Everyone on this board sees this order. Choose a field to sort lanes for yourself."
    - Board admins also read "Admins can [save a sort as the board order](swimlane-order.md#reorder-lanes-by-hand)."
    - While a sort of your own is on, the menu's button reads, for example, **Lanes (only you): Sorted by Priority ↓**, and the [Your view](filter-reference.md#your-view) line with **Clear sort** shows under the toolbar.
- **All lanes** (`E`): **Collapse all** and **Expand all**. `C` collapses the lane under the pointer.
- **Hide lanes with no matching cards**, the same setting as in the lane filters.

Children view has no Lanes menu: its lane picker is **Show lanes** in **View**.
