# Board colors and empty states

Custom colors, example cards, and what the board shows while loading, empty or failing.

Part of [Board layout](board.md).

## Custom colors

<span class="vb-version" title="Added in 1.3">1.3+</span>

Columns, swimlanes, new card labels and a [group's shared labels](groups.md#group-shared-labels) keep their preset swatches and add a custom color control at the end of the row, a dashed circle with a plus. It opens a panel with a saturation square, a hue slider and hex and R, G, B fields.

- **Nothing changes until you choose Apply.** The preview in the panel shows your draft; the row and the board do not.
    - Cancel, Escape, clicking elsewhere or tabbing away discards the draft.
    - Whatever you typed in the dialog or card behind it stays as it was: a first click on the area outside closes only the panel, and a second click there closes the dialog or card.
    - The exception is clicking another card on the board, which replaces the open card straight away, so a label name you were typing in it is gone.
- **On this board:** in the column and swimlane dialogs the panel also lists colors already used by this board's columns, swimlanes and labels under **On this board**; choosing one applies it.
- **Hex takes 3 or 6 digits** (`#ABC` is saved as `#AABBCC`). **R, G and B go from 0 to 255.** Apply stays unavailable and a message explains why until the values are valid.
- **When you apply a custom color, it fills the control**, so you can see it and change it later. A value that matches a preset selects that preset instead.
- **In the new-label row on a card**, once the label has a name, the button reads **Create label** and applying creates the label in that color, as clicking a preset swatch does.
- **From the keyboard:** Tab to the control and press Enter or Space to open it; focus starts on the square. Arrow keys move the square and the hue slider. Tab reaches the fields and buttons in order, and Enter in any field or slider applies.

## Example cards

<span class="vb-version" title="Added in 1.3">1.3+</span>

A new board can start with three example cards, one each for moving, opening and archiving a card.

- **To add them:** in the **New Board** dialog, tick **Add three example cards**. It is already ticked when Home shows you have no boards yet.
    - They need a template with columns, so the box is unavailable for **Blank Board**.
    - They need a swimlane. Leave the swimlane name blank and Visiban adds one named **General**.
- **To spot them:** they have a dashed border, and screen readers announce "Example card" before the title. Otherwise they are ordinary cards: move, edit or archive them freely.
- **To clear them:** choose **Clear examples** in the line above the board. There is no confirmation, and cleared cards do not come back.
    - Only board admins see the line, in Cards view, while at least one example card is on the board. It stays when a filter hides the cards.
    - A card that someone changed is kept as an ordinary card, and the message says how many were kept.
    - While the board is offline the button is unavailable until the board is live again.
- **After the last one is gone:** an empty board shows "No cards yet" (see [Board states](#board-states)).

While an example card is on the board, the [guided tour](../getting-started/onboarding-tour.md) leaves out its two card steps.

## Board states

- **Loading:** a skeleton of column headers, a lane band and cards, announced to screen readers as "Loading board".
- **No cards yet:** the column headers stay, and below them a panel says "No cards yet" with **Add a card** for people who can add cards and **Import cards** for people who can create boards in the board's group. **Import cards** opens the group's import dialog, which imports a file as a new board in that group. The sentence leaves out what you can't do: "Add the first card to Prospect, or import cards from a file." when you can do both.
- **Filters or a Show chip match nothing:** on a desktop each swimlane shrinks to its band, reading **No matching cards** (on a phone each lane's empty note reads **No matching cards in** the column name while a filter is active, and the line below sits above the lanes), and below the lanes a line names the cause.
    - The line names the chip ("No cards are due soon", "No cards are overdue", "No cards are stale") when the chip alone empties the board, or reads "No cards match the active filters" otherwise.
    - **Show all cards** clears the card filters, the selected saved filter and the Show chip; it keeps your lane filters, including **Hide lanes with no matching cards**.
    - With **Hide lanes with no matching cards** on, the bands are hidden and only the line shows.
    - An empty board shows only "No cards yet".
    - When lane filters (with **Hide lanes with no matching cards**) hide every lane, "No lanes match your lane filters" with **Clear lane filters** takes precedence, unless no card matches either, when the line and **Show all cards** show.
- **Offline:** while the live connection is down, the banner reads "Offline. Reconnecting. Moves are paused until the board is live again." and the connection status in the board header reads **Offline**.
    - Moves are paused so a move never lands on a board others changed meanwhile: dragging, **Move to…** (card menu, ⌘K and bulk toolbar) and **Move** (card details and peek) are disabled, with "Moves are paused while the board is offline" beside them. Everything else still works.
    - If reconnecting gives up, the banner reads "Offline. Live updates are off and moves are paused. Reload the page to reconnect."
- **Dragging:** the card you drag tilts and casts a deep shadow (no tilt or lift with reduced motion), and its place in the cell stays dimmed. The cell under it gets a blue dashed edge, and a dashed placeholder after the last card shows where it will land; a cell that would put a column or lane over its limit turns amber instead and names the limit.
- **Load error:** "The board didn't load." with **Try again**, which fetches the board again without reloading the page.
- **Keyboard:** every drag has a keyboard equivalent.
    - Focus a card (<kbd>Tab</kbd>, then the arrow keys to go card to card, [1.3+](keyboard-shortcuts.md#move-between-cards)) and press <kbd>V</kbd>, or <kbd>Menu</kbd> or <kbd>Shift+F10</kbd> and choose **Move to…**.
    - In that menu, **Move earlier in this cell** and **Move later in this cell** reorder the card one place (each appears only when there is a card that way), and the columns below move it to another column.
    - To change swimlane, open the card and use **Move** in its details.
    - Select several cards with the checkbox on each card and use **Move to…** in the bulk toolbar, which moves them to a column.
    - In a column split into sub-columns, **Move to…** lists each sub-column ("Discovery: Ready") and adds **Move on to** and **Move back to** steps; see [Sub-columns and checks](sub-columns.md#sub-columns-and-tracks).
- **View only:** people who cannot edit the board (viewers and collaborators) see a line saying they can open cards and filter but not move or edit them.
