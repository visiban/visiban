# Reorder swimlanes for everyone

Board admins set the order every member sees, by hand or by saving a sort.

## Reorder lanes by hand

<span class="vb-version" title="Added in 1.3">1.3+</span>

Board admins change the board order, for every member, with the reorder handle at the start of each lane band. Members get a handle only in [My view](swimlane-sorting.md#my-view), where a move changes their own order; an admin's moves there are personal too. The handle is 32 px, 44 px on touch.

- **Drag** the handle. Lanes collapse to their headers while you drag, so a long board fits.
    - A blue line with a label such as "Drop here: 2nd of 5" shows where the lane will land, and a dashed outline marked "Was 3rd" holds its old slot; screen readers hear "Drop here: 2nd of 5 lanes." as the slot changes.
    - Dropping, Escape or letting go outside the board clears both marks.
    - With a sort on there is no drop line (lanes cannot be dragged then, except in My view).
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
- On a phone, **Move *Lane* up** / **down** in the [Lane order popover](swimlane-sorting.md#sort-swimlanes)'s **Reorder lanes** list and **Move earlier** / **Move later** in a lane's actions save the same way: the same toast and **Undo**, the same Activity entry, and if another admin changed the board order first, the same failed-save alert with the board showing their order.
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
