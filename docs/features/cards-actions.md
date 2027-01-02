# Act on one card or many

Use the card menu, or select several cards at once.

Part of [Cards](cards.md).

## Bulk card operations

Select multiple cards by clicking the checkbox that appears in the top-right corner of each card on hover or keyboard focus. On a touch device with no hover the checkbox is always shown. Selected cards get a blue ring, and a **bulk action toolbar** appears fixed at the bottom of the board.

| Action | Description |
|---|---|
| **Move to...** | Move all selected cards to a target column (each card stays in its current swimlane) |
| **Assign to...** | Set or clear the assignee on all selected cards |
| **Priority...** | Set priority on all selected cards |
| **Archive** | Archive all selected cards — they are removed from the board view and can be restored from the **Archived** tab of the Activity drawer (<kbd>Y</kbd>, or toolbar **View** menu, **Show archived cards**) |
| **Delete** | Delete all selected cards (with confirmation) |

On the shared demo, the toolbar's **Archive** and **Delete** are dimmed with the demo notice and do nothing. Elsewhere on the demo, a tap on a disabled control shows the reason in a toast for the three controls fixed in #3660 (Import, New board, New group); the remaining disabled controls are tracked in #3756.

**When an edit is refused:**

- **Assign to...**, **Priority...**, **Archive** and **Delete:** a member can act only on cards they created (a moderator or admin on any card).
- **Move to...:** any member can move an unassigned card; a card assigned to someone else is refused unless you created it or are its assignee.
- **No selected card can take the action:** its button is dimmed but focusable. Hover it for the reason (screen readers announce it on focus); click, tap, Enter or Space shows it in the toolbar's message area (for example "2 of 2 cards could not be assigned — you can only assign cards you created.") without sending anything.
- **Only some can:** the action runs on the rest (for **Delete**, the confirmation says how many will be skipped), and the message counts the skipped cards as failed with the same reason. The selection stays.
- The card right-click menu and command palette give the same reasons.

Press **Escape** or click the **×** button to clear the selection. Selection is also cleared when starting a drag or opening a card detail panel.

Bulk operations are available only to users with the **member** role or above. On a phone-width screen the toolbar wraps onto more than one row and the **×** button stays in its top-right corner; on touch devices its buttons and menu items are at least 44px tall.

**Yes, but:** each bulk action calls the existing individual card API endpoints, so each card succeeds or fails on its own.

- When some cards fail, a message in the toolbar says how many failed and why, and the selection stays so you can retry. This applies to Move, Assign, Priority, Archive, and Delete.
- Assign, Priority, Archive, and Delete fire their requests concurrently via `Promise.allSettled`. **Move to...** runs sequentially instead, to avoid database deadlocks from concurrent position-reorder transactions.

## Right-click to add

Right-click the empty space in any board cell to open an inline card creation input directly in that column + swimlane. A right-click on a card opens the card's actions menu instead (see below).

## Card actions menu

<a id="card-actions-menu"></a>

<span class="vb-version" title="Added in 1.3">1.3+</span>

Right-click a card to act on it without opening it: open its editable summary (**Summary**), move it, assign it, set its priority, block it, archive it, and more.

**How to open it:**

- **Mouse:** right-click a card.
- **Keyboard:** focus a card and press the <kbd>Menu</kbd> key or <kbd>Shift+F10</kbd>, or press <kbd>V</kbd> to open it with **Move to…** already open. The arrow keys go from card to card ([Moving between cards](keyboard-shortcuts.md#move-between-cards)).
- **Touch screen:** tap the **⋯ More actions** button. It shows on every card, except a Compact card narrower than about 167 px on a touch screen, where a tap opens the card and press-and-hold opens its summary. Copy link to card is not available there (#3755). **On a tablet**, pressing and holding a card picks it up to drag it; lift your finger without moving it and the card's read-only summary opens instead (see [Card peek](cards.md#card-peek)). **On a phone** (below 600 px), press and hold a card, then lift without moving, to open the card, the same as a tap.

**Which cards it acts on:** right-click a card that is part of your current selection and the menu acts on every selected card. Right-click any other card and it acts on that one card only, without changing your selection; that card is outlined while the menu is open.

| Item | One card | Several cards |
|---|---|---|
| **Open card** | Opens the card detail panel | Select one card |
| **Why is this stale?** | Opens a dialog for that card (a bottom sheet on a phone) with its exact age in the column | Not shown |
| **Copy link to card** | Copies a link that opens this card | Select one card |
| **Move to… ▸** | Moves to a column (the card keeps its swimlane), or one place earlier or later in its cell | Moves each card to a column |
| **Assign to… ▸** | Sets or clears the assignee | Same, for each card |
| **Set priority ▸** | Sets the priority | Same, for each card |
| **Block card…** / **Unblock card** | Opens the card with the [block form](blocked-cards.md) ready | Select one card |
| **Archive card** | Archives the card | Same, for each card |
| **Delete card…** | Asks first, then deletes | Same, for each card |

**Yes, but:**

- **Why is this stale?:**
    - The dialog reads, for example, *This card has been in Review for 14.2 days. Cards in Review are marked stale after 14 days. Moving it to another swimlane or sub-column doesn't restart the clock.*
    - It names the source as *set on this column* or *board default*, never a person.
    - Board admins see *14.2 days in Review, stale after 14 days (set on this column)* and a **Change** link that opens Board settings > Rules & limits with that column's days field focused.
    - A card released from planned counts from its release date and says so.
    - Listed only on a stale or near-stale card.

- Items you cannot use stay in the menu, dimmed, with the reason underneath (for example *Viewers can't block cards*, *Select one card*, or the maintenance or shared-demo notice). **Why is this stale?** is the exception: it is left out unless you act on one stale or near-stale card. On the shared demo, **Block card…**, **Archive card** and **Delete card…** are dimmed, and the detail panel does not offer them at all.
- Copy link and Delete confirm with a notification. Move, Assign and Priority are only announced to screen readers on the board; from the Summary, History, Analytics or Lens views they notify too. Archive shows "Card archived".
- Use <kbd>↑</kbd> / <kbd>↓</kbd> to move, <kbd>→</kbd> to open a submenu, <kbd>←</kbd> to close it, and a letter to jump to the item starting with it. <kbd>Esc</kbd> closes a submenu, then the menu, and returns to the card; after opening with <kbd>V</kbd>, one <kbd>Esc</kbd> closes it.
- The menu is not offered while a detail panel is open; use the [command palette](keyboard-shortcuts.md#card-actions-in-the-command-palette).
- **Move to…** on one card is checked like a drag. If the column refuses it, you see why, with **Fill in and move** and **Move anyway** where they apply; a [**Warn** column](entry-requirements.md#enforcement-modes) moves the card and says what is not met. Moving several cards, or using the bulk toolbar even with one card selected, gives one summary instead and never overrides.
- When some cards in a multi-card action fail, a notification says how many and why until you dismiss it, and the selection stays, as in [bulk card operations](#bulk-card-operations).
