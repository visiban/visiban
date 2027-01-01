# Move cards and pan the board

Drag cards with a mouse or a finger.

Part of [Cards](cards.md).

## Drag and drop

Cards are dragged between cells using @dnd-kit. Updates are **optimistic**: the UI moves the card immediately and rolls back if the API call fails.

Every drag that changes column or swimlane creates a `CardMovement` audit record automatically.

While you drag, the card tilts slightly and lifts, and the cell under it gets a dashed outline and tint. A cell that would go over a limit shows the reason in text before you drop. With reduced motion turned on in your system settings, the tilt and lift are dropped.

**Refused cells are marked as you pick a card up**, with a light amber fill and a short reason on the cell's bottom edge (never covering a card):

| Reason | Meaning |
|---|---|
| **WIP 5/5** | Over a limit |
| **Will refuse: needs Design link** / **Will refuse: 2 unmet** | Entry requirement, one or more fields missing |
| **Will refuse unless overridden: needs Design link** / **2 unmet, can override** | A Block rule you could override |

- Each reason has a warning icon, or a blocked icon for a hard limit no one can override.
- The place you just moved the card from is not marked, even when it is full: [you can put the card back](board-column-limits.md#putting-a-card-back) for a few minutes.
- Cells that would only warn are not marked. Hovering a marked cell shows the full reason; the cell's tooltip and screen readers hear every missing field.
- With the keyboard, the pickup announcement says how many will refuse and names every missing field, for example "Card 'Logo lockup' picked up. Review will refuse it: needs Design link." or "Card 'Fix login' picked up. 2 columns will refuse it. Unmet: Design link, Estimate."
- This is a prediction: the board still checks the move when you drop, and a refusal gives the usual message.
- A card's **Move to** menu (the only way to move a card on a phone) shows the same reason under a refusing column's name, and screen readers hear it. You can still pick it; the board checks the move, and a refusal gives the same message and choices as a drag.

### Touch screens

> **Changed in 1.2** — on a tablet, **press and hold** a card for about a quarter of a second, then drag it. A quick swipe scrolls the board instead, so you can still pan a wide board with one finger. The same press-and-hold picks up a column header or swimlane handle (board admins) and reorders custom fields in Board Settings.

To move a card without dragging, open it and tap the column button at the top of the panel, for example **Review ▾**. Or tap the **⋯ More actions** button on the card, and choose **Move to…** from its [actions menu](cards-actions.md#card-actions-menu).

On a phone (below 600 px) cards are not draggable; use Move as above. A Bluetooth mouse paired with a tablet drags exactly as on a desktop.

### Phone layout

<span class="vb-version" title="Added in 1.3">1.3+</span>

Below 600px wide the board shows one column at a time instead of the grid. A row of column buttons (color dot, name, card count) selects the column; scroll it sideways if the columns do not fit. Under it, the selected column's limit line and meter appear when the column has a limit.

The limit line shows the card count against the WIP limit (a blocked icon when a hard limit is exceeded) and, over a weight budget, **Weight** total/budget. A column with a policy shows a **Policy** button for everyone; board admins can edit the policy from there.

Swimlanes stack. Each lane's band shows its name and how many cards it has in this column ("2 here"); tap it to collapse or expand.

- A second line shows up to two Band field values, a **Show N more** button for more (the same lane details, one column wide), the overdue and stale counts, the [row limit](swimlanes.md#swimlane-limits) line and the rollup total.
- **Add card** (people who can edit, in columns that allow new cards) and the health control (board admins set it; others see it read-only) stay in view.
- **Edit**, **Focus** and **Move earlier** / **Move later** are behind **Lane actions**.
- Board admins also get **Column actions** beside the column's limit line (**Column settings**, **Delete column…**, **Move earlier** / **Move later**), and **Add swimlane** and **Add column** at the end of the board. They open the same dialogs as on a larger screen.
- The Show chips sit in one row that scrolls sideways.

Cards cannot be dragged at this width. Tap a card to open it, then tap the column button, for example **Review ▾**, or use the **⋯ More actions** button on the card (see [Touch screens](#touch-screens)). Reordering, a drag on a larger screen, uses buttons instead:

- **Move earlier** / **Move later** in **Column actions** move the selected column one place (board admins).
- **Delete column…** in **Column actions** opens the same delete confirmation as the column menu on a larger screen (board admins).
- **Move earlier** / **Move later** in **Lane actions** move the lane one place (board admins, while no lane sort is on). In [My view](swimlane-sorting.md#my-view) everyone gets them, and only your own order changes.
- **Move earlier** / **Move later** in the card's summary, and on a phone in the card detail panel a tap opens, move the card one place within its lane and column (people who can edit). With a filter on, the step counts only the cards the filter shows, so the card always moves past a card you can see.

Each is disabled at the first or last place and saves the same way a drag does, so everyone on the board sees the new order (except a lane moved in My view).

At this width the header is two lines and the toolbar has labeled **Filters**, **Lanes** and **View** buttons that open bottom sheets, with the quick filters under them (see [Board toolbar layout](board-toolbar.md#board-toolbar-layout)). Every header and toolbar control, and every control inside the sheets, menus, drawers and panels they open, is at least 44px tall and wide. There is no pencil beside the board name: tapping it opens the board switcher, and board admins rename from **Board actions → Rename board**.

### Board panning

Hold **Space** and drag to pan the board in any direction. This helps on dense boards where the visible area is smaller than the full grid. Release Space to return to normal drag-to-move mode.

Space on a focused card opens the card instead of panning, and Space inside a dialog, card or popover presses the focused control; otherwise Space pans.
