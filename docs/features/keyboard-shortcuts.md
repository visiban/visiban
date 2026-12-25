# Drive the board from the keyboard

<a id="keyboard-shortcuts"></a>

<span class="vb-version" title="Added in 1.1">1.1+</span>

Press `?` on any signed-in page (or use the account menu → **Keyboard shortcuts**) to open the shortcuts overlay. It always leads with the **Everywhere** keys; on a board it also lists the board's own keys, and off a board it says to open a board to see them.

**Why it matters:** For someone living in the board all day, a shortcut for every common action is the difference between staying in flow and reaching for the mouse.

**How it works:** shortcuts are platform-aware. macOS renders glyphs (⌘, ⇧, ⌥); Linux and Windows render named chords (`Ctrl`, `Shift`, `Alt`).

**Watch out:** single-letter shortcuts never fire while you type; see the rule below.

The sections below follow the overlay's groups, by surface.

<a id="safety-rule-shortcuts-never-fire-while-typing"></a>

## Shortcuts never fire while typing

Single-letter shortcuts are suppressed when focus is in an input, textarea, select, or rich-text editor. Type `b` in the search box without switching to the Board view, or `y` in a card description without toggling the Archived tab. ⌘K / Ctrl+K and ⌘\\ / Ctrl+\\ also work from a text field, because the modifier makes the intent unambiguous. <kbd>⌘⇧E</kbd>, <kbd>⌘,</kbd> and <kbd>⌘⇧L</kbd> do not. The in-app overlay (<kbd>?</kbd>) is the source of truth if this page drifts.

Two more rules:

- **An open card or card summary keeps its keys** <span class="vb-version" title="Added in 1.3">1.3+</span>. While focus is inside it, no single-key board shortcut (<kbd>B</kbd> <kbd>S</kbd> <kbd>H</kbd> <kbd>A</kbd> <kbd>L</kbd> <kbd>E</kbd> <kbd>F</kbd> <kbd>C</kbd> <kbd>Y</kbd> <kbd>V</kbd> <kbd>.</kbd> <kbd>/</kbd>) acts on the board behind it, and the board's arrow keys between cards stay off.
    - The card is a modal dialog, so <kbd>?</kbd>, <kbd>[</kbd> and <kbd>G</kbd> <kbd>U</kbd> do not fire there either. Modifier chords still do.
- **An open dialog or menu keeps its keys** <span class="vb-version" title="Added in 1.3">1.3+</span>. No single-key board shortcut fires while a dialog is open (the shortcuts overlay, Board settings, export, an Analytics drill-down, the Filter panel), or while focus is in the board switcher or the Lane order popover.
    - The card and card summary follow the rule above.
    - <kbd>Space</kbd> inside a dialog, card or popover presses the focused control instead of arming board panning.
    - The onboarding tour is the exception: <kbd>F</kbd> and <kbd>C</kbd> work while it shows.
- **A single-letter shortcut never fires with Ctrl, ⌘ or Alt held** <span class="vb-version" title="Added in 1.3">1.3+</span>. Visiban's own chords, such as <kbd>⌘K</kbd>, <kbd>⌘⇧L</kbd> and <kbd>⌘⇧E</kbd> (<kbd>Ctrl</kbd> on Linux and Windows), still work; copy, find, select all and your browser's other chords behave as usual on the board.

<a id="navigation-works-on-every-authenticated-page"></a>

## Navigation: every authenticated page

These keys work on every signed-in page (the overlay's **Everywhere** section):

| Shortcut | Action |
|---|---|
| <kbd>⌘K</kbd> / <kbd>Ctrl+K</kbd> | Search boards and groups (the command palette) |
| <kbd>[</kbd> | Open or close the [navigation drawer](navigation.md) |
| <kbd>G</kbd> then <kbd>U</kbd> | Open the account menu |
| <kbd>?</kbd> | Show the shortcuts overlay |
| <kbd>Esc</kbd> | Close the topmost menu, panel or dialog; go back when nothing is open ([order](#escape-order)) |

- **Command palette:** the single cross-route entry point. Off a board it searches boards, *(1.3+)* groups and actions ("Search boards and groups"; group results are listed first, and <kbd>Tab</kbd> shows only groups); on a board it also searches the board's cards ("Search cards, boards, actions…"). Its card search matches card titles only, not descriptions or custom-field values (the board search box does match custom-field values, 1.3+).
- **`[`** opens the drawer from anywhere except a text field, an open menu or filter panel, or another dialog, which keep the key. With the drawer open, `[` (or Escape) closes it and returns focus to the menu button.
- **Board presets** <span class="vb-version" title="Added in 1.3">1.3+</span>: on a board, the palette offers **Apply preset: Classic** and **Apply preset: Default** (not the one already in use), and **Reset to preset: …** when the active preset is modified.
    - They do exactly what the toolbar [Preset dropdown](filtering.md#board-presets) does, including the Undo notice, from any view of the board (Board, Summary, History, Analytics, Lens).
    - They are not listed while the palette is acting on a card. No new shortcut key.
- **Column rules and Advanced filters** <span class="vb-version" title="Added in 1.3">1.3+</span>: on a board, the palette offers these:
    - **Show column rules** or **Hide column rules**: your own [View › Show column rules](board.md) switch. It is not listed for board admins, who always see the rules, nor on a board where no column has a rule of its own yet, and it is unavailable while the board's **Always show column rules** lock is on.
    - **Open Advanced filters**, which opens the [Filter panel](filtering.md#filter-panel) on Advanced.

    Like the presets, they are not listed while the palette is acting on a card. No new shortcut key.
- **Add column and Add swimlane** <span class="vb-version" title="Added in 1.3">1.3+</span>: board admins get **Add column…** and **Add swimlane…** on a board's Board tab in Cards view; each opens its dialog. Neither is listed in maintenance mode (except to site admins), and both are hidden while a card is the palette's target.
- **Empty query:** the default list starts with your starred boards (alphabetical), then your most recent visits, so a blank `⌘K` → `Enter` jumps into the workspace you care about most.
- **Card actions:** on a board, the palette also lists commands for a card; see [Card actions in the command palette](#card-actions-in-the-command-palette).
- **`G` then `U`** is a chord, not a combo: press and release `G`, then press `U` within one second, to open the [account menu](navigation.md) from anywhere in the authenticated app.

## Groups page

<span class="vb-version" title="Added in 1.3">1.3+</span> On the [Groups page](groups.md#the-groups-page) (the overlay's **Groups page** section):

| Shortcut | Action |
|---|---|
| <kbd>/</kbd> | Search groups |
| <kbd>↑</kbd> / <kbd>↓</kbd> | Move between groups (the detail panel follows) |
| <kbd>→</kbd> / <kbd>←</kbd> | Expand or collapse a group, or go to its first subgroup or its parent |
| <kbd>Home</kbd> / <kbd>End</kbd> | First or last group |
| <kbd>Enter</kbd> | Open the selected group |
| <kbd>S</kbd> | Star or unstar the selected group |
| <kbd>N</kbd> | Add a subgroup under the selected group, in a row of the tree (group admins) |
| <kbd>M</kbd> | *(1.3+)* **Move to…** the selected group (offered to admins of its parent chain, or of the group itself at top level) |
| <kbd>⌘Z</kbd> / <kbd>Ctrl</kbd>+<kbd>Z</kbd> | *(1.3+)* Undo a move while its undo toast is showing |
| <kbd>Esc</kbd> | In the search box, clear the search; in the add row, finish |

In the add row: <kbd>Enter</kbd> creates and stays for a sibling, <kbd>Tab</kbd> indents under the group you just created and keeps any name you had typed but not yet submitted, <kbd>Esc</kbd> finishes (and cancels an indent still waiting on a create).

## Board view: switch the active sub-tab

| Shortcut | Action |
|---|---|
| <kbd>B</kbd> | Switch to **Board** view |
| <kbd>S</kbd> | Switch to **Summary** view |
| <kbd>H</kbd> | Open **Full history** (the full movement table; also in the Activity drawer footer and the **⋮** menu) |
| <kbd>A</kbd> | Switch to **Analytics** view |
| <kbd>L</kbd> | Switch to the [Issue Board Lens](issue-board-lens.md) view (only when a lens is configured on the board) |
| <kbd>M</kbd> | Cycle **View › Show as**: Cards, Children, Matrix, skipping any view the board doesn't offer (only when it offers more than one, on the Board tab; not on phones) |

View-tab shortcuts fire only on a board route (`/boards/<id>`). They write to the `?view=` URL param with replace-history semantics, so the browser Back button skips tab transitions.

## Board actions

| Shortcut | Action |
|---|---|
| <kbd>/</kbd> | Focus the search box (opens the filter bar if closed) |
| <kbd>⌘,</kbd> / <kbd>Ctrl+,</kbd> | Open board settings (admins only) |
| <kbd>F</kbd> | Toggle the filter bar |
| <kbd>E</kbd> | Collapse or expand every swimlane and column |
| <kbd>C</kbd> | Collapse or expand the hovered swimlane |
| <kbd>J</kbd> | Go to the next lane *(1.3+)* |
| <kbd>K</kbd> | Go to the previous lane *(1.3+)* |
| <kbd>Y</kbd> | Toggle the Archived tab of the Activity drawer *(1.3+; earlier versions toggle a separate panel)* |
| <kbd>⌘⇧L</kbd> / <kbd>Ctrl+Shift+L</kbd> | Switch card layout (compact ↔ expanded) |
| <kbd>⌘\\</kbd> / <kbd>Ctrl+\\</kbd> | Toggle the activity drawer (brings back the [tabs row](board.md#the-tabs-row-tucks-away-while-you-scroll) first if it is folded away) |
| <kbd>⌘⇧E</kbd> / <kbd>Ctrl+Shift+E</kbd> | Export the board (if your role meets the board's [export threshold](rbac/roles.md#permission-table)) |
| <kbd>.</kbd> | Open the **Board actions ⋮** menu in the board header |
| <kbd>Space + drag</kbd> | Pan the board with the mouse (Space on a focused card opens the card, and Space inside a dialog, card or popover presses the focused control; otherwise Space pans) |

**Yes, but:**

- **<kbd>.</kbd>:**
    - The menu holds **Rename board** and **Board settings** (board admins), **Add column…** (board admins, on the Board tab in Cards view), **Export board** (when you can export), **Full history** and **Keyboard shortcuts**.
    - The header never folds away, so the menu opens at once even while the tabs are folded into **Board ▾**.

- **`E`** toggles all columns and all swimlanes together: if everything is expanded, it collapses both; otherwise it expands both.
    - The **Lanes** menu shows the key on its **All lanes** group (**Collapse all** / **Expand all**) and the **View** menu on its **Columns** group (**Hide all** / **Show all**); each acts on its own set.
    - Screen readers announce the result: "Collapsed all N lanes and M columns" or "Expanded all N lanes and M columns" for `E`, "Collapsed all N lanes" / "Expanded all N lanes" for the swimlane items, and "Hid all N columns" / "Showed all N columns" for the column items.
- **`J` and `K`** move to the next or previous lane in the order the board draws them (a [lane sort](swimlanes.md#sort-swimlanes) included).
    - It is the same jump as **Go to lane** in the toolbar's **Lanes** menu ([Go to a lane](swimlanes.md#go-to-a-lane)), which shows `J` `K` beside it.
    - The lane's band moves to the top of the board, focus lands on its collapse button, and screen readers hear, for example, "Lane Backend, 4 of 52, 3 overdue, 1 stale".
    - They stop at the first and last lane ("Already at the last lane, Ops") rather than wrapping, skip lanes hidden through **View** or the lane filters, and leave a collapsed lane collapsed.
    - They do nothing in Children view, in Matrix view or on a board with one lane.
    - Like every single-letter board key, a screen reader in browse mode keeps them for its own navigation; switch to focus mode to use them.
- **`F` and `⌘⇧L` / `Ctrl+Shift+L`** also work on the [Issue Board Lens](issue-board-lens.md) tab, since the lens shares the board's toolbar and its filter-row and card-layout shortcuts.

The board toolbar gives way in a fixed order when its row runs short; the dialog lists it under **Board**, and [The board toolbar](board.md#when-the-row-runs-short) describes each step.

Every control that gives way keeps its button, its accessible name and its tooltip, except the count: it keeps its full text in its tooltip and accessible name until the last step, where it is hidden (only the unfiltered total stays, in the summary line of the **Lanes** menu; the filtered count is not shown at that step). The view tabs keep their keys above.

## Cards

| Shortcut | Action |
|---|---|
| <kbd>↑</kbd> / <kbd>↓</kbd> | *(1.3+)* Go to the card above or below in the same column; at the end of a lane, on into the same column of the next lane |
| <kbd>←</kbd> / <kbd>→</kbd> | *(1.3+)* Go to the card in the next column (or sub-column) of the same lane that has cards, at the same place in the list, or its last card |
| <kbd>Home</kbd> / <kbd>End</kbd> | *(1.3+)* Go to the first or last card in its column and lane |
| <kbd>Menu</kbd> / <kbd>Shift+F10</kbd> | Open the focused card's [actions menu](cards.md#card-actions-menu) |
| <kbd>V</kbd> | *(1.3+)* Open the focused card's [actions menu](cards.md#card-actions-menu) with **Move to…** open |
| <kbd>R</kbd> | *(1.3+)* In an open card, on the **Card** tab: put the cursor in the comment box pinned at its foot |
| <kbd>V</kbd> | *(1.3+)* In an open card: open the **Move** list from the card's column button (for people who can move the card) |
| <kbd>Enter</kbd> / <kbd>Space</kbd> | Open the focused card's detail panel |
| <kbd>Shift</kbd>+click / <kbd>Shift+Enter</kbd> | Open the focused or clicked card's editable summary (pinned fields, Move to…, Open card) |
| <kbd>Esc</kbd> | In an open card, cancel the open edit or prompt, then close the card |
| <kbd>⌘Enter</kbd> / <kbd>Ctrl+Enter</kbd> | In an override reason box, submit the reason and the move or assignment it overrides |
| <kbd>⌘Enter</kbd> / <kbd>Ctrl+Enter</kbd> | In the bulk-add checklist box, add the items |

<a id="move-between-cards"></a>

**R and V inside an open card** <span class="vb-version" title="Added in 1.3">1.3+</span>. <kbd>R</kbd> and <kbd>V</kbd> act while focus is anywhere in the open card except a text box, a menu or a popover, and never with <kbd>Ctrl</kbd>, <kbd>⌘</kbd>, <kbd>Alt</kbd> or <kbd>Shift</kbd> held. Like the other single-letter keys, a screen reader in browse mode keeps them for its own navigation; switch to focus mode to use them.

**Moving between cards** <span class="vb-version" title="Added in 1.3">1.3+</span>. The arrow keys, <kbd>Home</kbd>, <kbd>End</kbd> and <kbd>V</kbd> work while a card on the board has focus (press <kbd>Tab</kbd> to reach one):

- **Arrows go by direction.** They skip the same cards the open card's <kbd>Alt+↑</kbd> / <kbd>Alt+↓</kbd> skip, but where those step through every card column by column, the arrows go up, down, left or right on the board.
- **Only the cards you can see count.** A card hidden by a filter, archived, or in a hidden or collapsed column or a collapsed lane (lane focus collapses the others) is skipped. In a column split into [sub-columns](sub-columns.md#sub-columns-and-tracks), each sub-column counts as a column.
- **Nothing wraps.** At the top or bottom of a column, or the first or last column of a lane, the key does nothing and focus stays.
    - <kbd>←</kbd> and <kbd>→</kbd> never change lane; <kbd>↑</kbd> and <kbd>↓</kbd> never change column.
    - The card you land on scrolls into view, clear of the column headers, the lane band and an open lane **Details** panel.
    - While a card has focus, the arrow keys go from card to card instead of scrolling the board (the board scrolls to follow the focused card; <kbd>J</kbd> and <kbd>K</kbd> jump lane by lane).
    - In the compact layout, where a cell shows as many cards across as fit, the keys follow the screen: <kbd>←</kbd> and <kbd>→</kbd> take the card beside it first, and <kbd>↑</kbd> and <kbd>↓</kbd> the card above or below it.
- **<kbd>V</kbd> opens Move to… directly.** Columns that would refuse the card are marked, as while dragging.
    - <kbd>Esc</kbd> closes the menu and returns focus to the card; <kbd>←</kbd> goes back to the rest of the menu.
    - With cards selected, it moves the selection, like <kbd>Shift+F10</kbd>.
    - If your role can't move the card, the menu opens on **Move to…** with the reason.
    - After you move one card from its menu, focus follows it to its new column (after moving a selection, focus stays where it was).
- **They don't apply** with <kbd>Ctrl</kbd>, <kbd>⌘</kbd>, <kbd>Alt</kbd> or <kbd>Shift</kbd> held, while a card or summary is open, on a checkbox or chip inside a card, on phones, in Children view or in Matrix view (which has its own arrow keys). Like the other single keys, a screen reader in browse mode keeps arrows and letters for its own navigation; switch to focus mode to use them.

## Card sheet

<span class="vb-version" title="Added in 1.3">1.3+</span>

In an open card. None of these fire while a text field, a select or an open menu has focus.

| Shortcut | Action |
|---|---|
| <kbd>Alt</kbd>+<kbd>↑</kbd> (<kbd>⌥↑</kbd> on a Mac) | Open the previous card: the card above in the column, or the last card of the column before |
| <kbd>Alt</kbd>+<kbd>↓</kbd> (<kbd>⌥↓</kbd> on a Mac) | Open the next card: the card below in the column, or the first card of the next column |
| <kbd>Alt</kbd>+<kbd>L</kbd> (<kbd>⌥L</kbd> on a Mac) | Add a link to **Links and files** |
| <kbd>Alt</kbd>+<kbd>U</kbd> (<kbd>⌥U</kbd> on a Mac) | Upload a file to **Links and files** |
| <kbd>Alt</kbd>+<kbd>P</kbd> (<kbd>⌥P</kbd> on a Mac) | On a focused item in Links and files, pin or unpin it |
| <kbd>F2</kbd> | On a focused item in Links and files, rename it (edit its title and description) |
| <kbd>←</kbd> / <kbd>→</kbd> (on the section chips) | Move to the previous or next section chip of the **Card** tab and scroll to that section |

**Yes, but:**

- **<kbd>Alt</kbd>+<kbd>↓</kbd>:** cards the board shows only as a count (in a hidden or collapsed column or a collapsed lane, including the lanes collapsed by lane focus) are skipped; with **Show sub-columns** off, the order ignores sub-columns.
- **<kbd>←</kbd> / <kbd>→</kbd>:**
    - Moving to a section opens it if it was collapsed, and the keys wrap at the ends.
    - The chips are shown only on a card taller than the panel. <kbd>Home</kbd> / <kbd>End</kbd> go to the first or last chip.

Previous and Next follow the cards you can see: archived cards and cards the active filter hides are skipped, and the step stops at the first and last card rather than wrapping. The **Previous card** and **Next card** buttons in the card's header do the same.

## Filter panel

| Shortcut | Action |
|---|---|
| <kbd>↑</kbd> / <kbd>↓</kbd> | Move between the panel's rows (Active, Recent, the rows, the Advanced header and its fields) |
| <kbd>Enter</kbd> / <kbd>Space</kbd> | On the **Advanced** header, open or close it (an active advanced filter keeps it open on the next open) |
| <kbd>Enter</kbd> / <kbd>→</kbd> | On a field row (not the search box), open its editor inside the row and move focus to it |
| <kbd>←</kbd> | On an open row, or on a checkbox inside its editor, close the editor and return to the row |
| <kbd>Esc</kbd> | Close the open editor, then clear the search box, then close the panel, one level per press |
| <kbd>Delete</kbd> / <kbd>Backspace</kbd> | On an Active row, remove that filter |
| <kbd>Enter</kbd> | In the search box, add the first matching value, clear the box and keep the panel open |
| <kbd>Shift+Enter</kbd> | In the search box, add the first matching value and close the panel |
| <kbd>F</kbd> | On the switch or a row, toggle the filter bar (in a text box it types the letter) |
| <kbd>Tab</kbd> | Move between filter chips on the filter bar; <kbd>Delete</kbd> or <kbd>Backspace</kbd> to remove |

The **Blocked** row is a switch: <kbd>Enter</kbd> or <kbd>Space</kbd> toggles it, and <kbd>→</kbd> does nothing.

## Lane order and board switcher

<span class="vb-version" title="Added in 1.3">1.3+</span>

These keys apply to the **Lanes** field picker ([lane sort](swimlanes.md#sort-swimlanes)), the **Go to lane** picker ([Go to a lane](swimlanes.md#go-to-a-lane)) and the [board switcher](navigation.md).

| Shortcut | Action |
|---|---|
| <kbd>↑</kbd> / <kbd>↓</kbd> | Move through the listed fields or boards, section by section |
| <kbd>Enter</kbd> | Choose the highlighted field or board |
| <kbd>Esc</kbd> | Close and return focus to the button that opened it |

The switcher shows a <kbd>⌘K</kbd> / <kbd>Ctrl+K</kbd> hint for the command palette; it adds no key of its own.

### Reorder lanes

<span class="vb-version" title="Added in 1.3">1.3+</span>

With focus on a lane's reorder handle (board admins; see [Reorder lanes by hand](swimlanes.md#reorder-lanes-by-hand)). <kbd>Alt</kbd> is <kbd>⌥</kbd> (Option) on macOS.

| Shortcut | Action |
|---|---|
| <kbd>Alt</kbd>+<kbd>↑</kbd> / <kbd>Alt</kbd>+<kbd>↓</kbd> | Move the lane up or down one place (saved at once, for everyone) |
| <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>↑</kbd> / <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>↓</kbd> | Move the lane to the top or the bottom |
| <kbd>Space</kbd> | Pick the lane up; then <kbd>↑</kbd> / <kbd>↓</kbd> move it and <kbd>Space</kbd> drops it |
| <kbd>Esc</kbd> | Cancel a pick-up and put the lane back |
| <kbd>↑</kbd> / <kbd>↓</kbd> | Go to the next lane's handle |
| <kbd>P</kbd> | Pin or unpin the lane (only while a lane sort is on) |

While a lane sort is on, no key moves a lane: <kbd>Space</kbd>, <kbd>Enter</kbd> or <kbd>Alt</kbd>+arrow on the handle opens the prompt offering **Pin to the top** or **Turn off the sort and reorder**.

## Card Children tab

The in-app overlay lists this section, **Children view** and **Matrix view** only on a board that offers them: Children where its cards can have children, Matrix where the board has a [check](dimension-fields.md). Its note on the arrow keys names only the views the board offers.

<span class="vb-version" title="Added in 1.3">1.3+</span>

| Shortcut | Action |
|---|---|
| <kbd>↑</kbd> <kbd>↓</kbd> <kbd>←</kbd> <kbd>→</kbd> <kbd>Home</kbd> <kbd>End</kbd> | Move between the child cards on the tab's board |
| <kbd>Enter</kbd> | On a child card, open its board preview in place (it does not leave the card) |
| <kbd>E</kbd> | Expand or collapse all previews (this tab only; the board's columns and swimlanes do not move) |
| <kbd>O</kbd> | Inside a preview, open that board |
| <kbd>Esc</kbd> | Inside a preview, close it and return focus to the row that opened it |

<a id="children-mode"></a>

## Children view

<span class="vb-version" title="Added in 1.3">1.3+</span>

| Shortcut | Action |
|---|---|
| <kbd>↑</kbd> <kbd>↓</kbd> <kbd>←</kbd> <kbd>→</kbd> | Move between parents and children |
| <kbd>Home</kbd> / <kbd>End</kbd> | First or last cell in the row; with <kbd>Ctrl</kbd>, in the whole grid |
| <kbd>Shift+Enter</kbd> | On a parent row, open the parent card |
| <kbd>Esc</kbd> | Leave the grid, back to the lane's collapse button |

<kbd>E</kbd>, <kbd>C</kbd>, <kbd>F</kbd>, <kbd>/</kbd>, <kbd>J</kbd> and <kbd>K</kbd> do nothing in Children view, which has no collapse state or filter bar.

The in-app shortcuts overlay lists <kbd>⌘,</kbd> only for board admins and <kbd>⌘⇧E</kbd> only if your role may export the board.

<a id="matrix"></a>

## Matrix view

<span class="vb-version" title="Added in 1.3">1.3+</span>

| Shortcut | Action |
|---|---|
| <kbd>↑</kbd> <kbd>↓</kbd> <kbd>←</kbd> <kbd>→</kbd> | Move between cells |
| <kbd>Home</kbd> / <kbd>End</kbd> | First or last cell in the row; with <kbd>Ctrl</kbd> or <kbd>⌘</kbd>, in the whole grid |
| <kbd>Page Up</kbd> / <kbd>Page Down</kbd> | Move ten rows; <kbd>Page Down</kbd> on the last row loads more |
| <kbd>Enter</kbd> / <kbd>Space</kbd> | Open the cell's [detail panel](swimlanes.md#dimension-matrix) |

## History view

| Shortcut | Action |
|---|---|
| <kbd>↑</kbd> / <kbd>↓</kbd> | Move between rows (only while focus is on the table; they do nothing in the filter controls or the detail panel) |
| <kbd>Enter</kbd> | Open the detail panel for the focused row |
| <kbd>Esc</kbd> | Close an open filter menu or the Filter panel, then the detail panel, then return to the board, one level per press |

The rows are a single <kbd>Tab</kbd> stop. Closing the detail panel returns focus to the row that opened it, so <kbd>Enter</kbd> reopens it.

## Card actions in the command palette

<a id="card-actions-in-the-command-palette"></a>

<span class="vb-version" title="Added in 1.3">1.3+</span>

On a board, the command palette lists commands for a card: **Block card…** (or **Unblock card**), **Move card to…**, **Assign card to…**, **Set priority…**, **Copy link to card** and **Archive card**. It never offers Delete, so a typed command can't delete a card one keystroke from Enter; delete from the card's [actions menu](cards.md#card-actions-menu) or the card detail panel.

The palette acts on the first of these that applies, and names it at the top ("Acting on Fix payout rounding"):

1. the card whose detail panel is open,
2. the card that had keyboard focus,
3. the selected cards.

Hovering a card never makes it the target. With none of these, typing a card command shows how to get one. To act on any other card, search for it and press <kbd>→</kbd> on the result.

| Key | In the palette |
|---|---|
| <kbd>→</kbd> | On a card result: show that card's commands |
| <kbd>⌘Enter</kbd> / <kbd>Ctrl+Enter</kbd> | On a board result: open the board in a new tab |
| <kbd>←</kbd> or <kbd>Backspace</kbd> (empty search) | Go back one level |
| <kbd>Esc</kbd> | Go back one level; close the palette from the top level |

Commands ending in **…** open a second list (columns, people, priorities). **Block card…** closes the palette and opens the card with the block reason ready to type. A command your role can't use is listed, dimmed with the reason, only when you type its name.

The only single-letter card action is <kbd>V</kbd> (Move to…, on a focused card). For the rest, block a card with <kbd>Menu</kbd> → **Block card…**, or <kbd>⌘K</kbd>, type "bl", <kbd>Enter</kbd>.

<a id="help"></a>

## Escape order

<kbd>Esc</kbd> closes one level per press. When more than one thing is open, the first row of this list that applies wins.

1. A tooltip or a card's hover peek that is showing (it is dismissed and nothing else happens).
2. A focused notification.
3. The command palette.
4. A card's actions menu and the custom color popover.
5. A confirmation, search or an edited off-track threshold field inside Board settings.
6. A dialog, including its open menus.
7. Inside an open card: the title, the due date, a check's target date or a custom field being edited (<kbd>Esc</kbd> puts the saved value back and the card stays open), a description being edited (a changed draft asks first), an unsaved check **Next action** (<kbd>Esc</kbd> keeps your text and the card stays open) or the comment mention list being typed, then the block form, field editors, pickers, menus and confirmations.
8. A board preview in the Children tab that has focus, then a maximized field set, then the Children tab's board (focus returns to the tabs).
9. The card, card summary or Analytics drill-down.
10. In the Filter panel: a saved-filter name, then the open editor, then the search text, then the panel.
11. A menu or popover on the board or page (a filter chip's editor, View, Lanes, the "Lanes are sorted" prompt on a lane's reorder handle, the matrix's **Checks**, board switcher, health status, notifications, account menu).
12. A card, column or lane being dragged with the mouse or by touch: the drag is canceled and it goes back to its place.
13. A lane picked up with <kbd>Space</kbd> on its reorder handle: it goes back to its place.
14. Text being edited on the board (add card, rename, search), and the Groups page's add-subgroup row.
15. The Matrix cell panel, while focus is inside it.
16. The navigation drawer, connection status, and the bulk-delete confirmation.
17. The activity drawer, then the History detail panel.
18. A "Moved here" note (shown on two visits, then gone) on Board actions or View (it is dismissed and nothing else happens).
19. A Summary, History or Analytics view (back to the board), then the Children view grid, then swimlane focus, then selected cards.
20. Nothing open: go back.

## Chords and your browser

<span class="vb-version" title="Added in 1.3">1.3+</span>

Visiban claims a chord only while its page has focus. An extension or OS shortcut can take a chord before Visiban sees it.

Each chord below was checked against the shortcut lists the browser and OS vendors publish, on 2026-12-20, or on 2026-12-21 for the card, grid, undo and text editor rows. The Firefox support article was read on 2026-12-25. It was not tried by hand in each browser, so a vendor list that is silent about a chord does not prove nothing else uses it.

**How this was checked.** Sources: [Chrome](https://support.google.com/chrome/answer/157179) (one list for Windows and Linux), [Edge](https://support.microsoft.com/en-us/microsoft-edge/keyboard-shortcuts-in-microsoft-edge-50d3edab-30d9-c7e4-21ce-37fe2713cfad), [Safari](https://support.apple.com/guide/safari/keyboard-and-other-shortcuts-cpsh003/mac), [macOS](https://support.apple.com/en-us/102650), [Windows](https://support.microsoft.com/en-us/windows/keyboard-shortcuts-in-windows-dcc61a57-8ff0-cffe-9796-cb9706c75eec), [Firefox](https://support.mozilla.org/en-US/kb/keyboard-shortcuts-perform-firefox-tasks-quickly) and its [DevTools list](https://source.firefox.dev/docs/devtools-user/keyboard_shortcuts/), [GNOME](https://help.gnome.org/users/gnome-help/stable/keyboard-shortcuts-set.html.en) and the KDE Plasma [shortcut](https://docs.kde.org/stable_kf6/en/plasma-desktop/plasma-desktop/shortcuts.html) and [fundamentals](https://docs.kde.org/trunk_kf6/en/khelpcenter/fundamentals/kbd.html) pages. The Firefox support article refuses automated fetches, so it was read in a browser on 2026-12-25. The Firefox data below comes from its Windows, Linux and macOS lists, and from the DevTools list. Whether a chord still fires while focus is in a text field, and what password managers and other extensions bind, are not covered by vendor lists and were not checked.

The status words:

- **bound** means the vendor lists the chord for that platform.
- **not listed** means the vendor's list does not mention it.
- **not verified** means no readable vendor source settles it (one Windows setting, named in its row).

A **known limit** is a chord that a browser or OS may act on before Visiban sees it, so the right-hand column is the way to reach that action instead. Linux desktops (GNOME, KDE Plasma) list **no** default shortcut for any chord below, except where a row says otherwise.

| Chord | Also used by (per platform) | If it does not reach Visiban |
|---|---|---|
| <kbd>⌘K</kbd> / <kbd>Ctrl+K</kbd> | **Bound** by Chrome (Windows, Linux), Edge (Windows) and Firefox | Click the page first |
| <kbd>⌘,</kbd> / <kbd>Ctrl+,</kbd> | **Bound** by Chrome and Safari on macOS | Use **Board settings** in the **Board actions ⋮** menu |
| <kbd>⌘\\</kbd> / <kbd>Ctrl+\\</kbd> | No page conflict listed | Use the **Activity** button |
| <kbd>⌘⇧L</kbd> / <kbd>Ctrl+Shift+L</kbd> | **Bound** by Edge on Windows | Use the **View** menu |
| <kbd>⌘⇧E</kbd> / <kbd>Ctrl+Shift+E</kbd> | **Bound** by Edge (Windows, macOS) and Firefox | Use **Export board** in the **Board actions ⋮** menu |
| <kbd>⌘Enter</kbd> / <kbd>Ctrl+Enter</kbd> | **Not listed** for page content; Firefox lists it for a focused link | Use the form's button, or click the result |
| <kbd>⌥↑</kbd> / <kbd>⌥↓</kbd>, <kbd>Alt+↑</kbd> / <kbd>Alt+↓</kbd> (lane reorder handle) | **Known limit** (Safari page scroll) | Press <kbd>Space</kbd> to pick the lane up and use the arrow keys, or drag the handle |
| <kbd>⌥↑</kbd> / <kbd>⌥↓</kbd>, <kbd>Alt+↑</kbd> / <kbd>Alt+↓</kbd> (card sheet: Previous / Next card) | Same result as the row above | Use the **Previous card** and **Next card** buttons in the sheet header |
| <kbd>⌥⇧↑</kbd> / <kbd>⌥⇧↓</kbd>, <kbd>Alt+Shift+↑</kbd> / <kbd>Alt+Shift+↓</kbd> (lane reorder handle) | **Not listed** by Chrome, Edge, Safari, Firefox, GNOME or KDE | Press <kbd>Space</kbd> to pick the lane up and use the arrow keys |
| <kbd>⌥L</kbd> / <kbd>Alt+L</kbd> (add link), <kbd>⌥U</kbd> / <kbd>Alt+U</kbd> (upload), <kbd>⌥P</kbd> / <kbd>Alt+P</kbd> (pin), in the card sheet | No page conflict listed | Use **Add link**, **Upload** or **Pin** under **Links and files** |
| <kbd>Ctrl+Home</kbd> / <kbd>Ctrl+End</kbd> (Children view and Matrix view grids); <kbd>⌘Home</kbd> / <kbd>⌘End</kbd> also works in Matrix view only | No page conflict listed | Use the arrow keys, <kbd>Home</kbd> and <kbd>End</kbd> |
| <kbd>⌘Z</kbd> / <kbd>Ctrl+Z</kbd> (undo a move while its toast shows; undo in the text editors) | Undo, the same purpose. On macOS, Firefox **binds** <kbd>Control+Z</kbd> to vertical tabs | Use <kbd>⌘Z</kbd> on a Mac, or **Undo** in the toast. The editors have no undo button |
| <kbd>⌘⇧Z</kbd> / <kbd>Ctrl+Shift+Z</kbd>, <kbd>⌘Y</kbd> / <kbd>Ctrl+Y</kbd> (redo in the text editors) | Redo in Firefox, the same purpose (<kbd>⌘Y</kbd> not listed on macOS). Some **bound** to other actions (Chrome, Edge, Firefox DevTools) | Use the other redo chord |
| <kbd>⌘B</kbd> / <kbd>Ctrl+B</kbd> (bold), <kbd>⌘I</kbd> / <kbd>Ctrl+I</kbd> (italic) | **Bound** by Firefox (Bookmarks sidebar, Page Info) | Use **B** or **I** in the description toolbar; in a comment, type Markdown |
| <kbd>⌘E</kbd> / <kbd>Ctrl+E</kbd> (inline code) | **Bound** by Chrome, Edge and Firefox (Windows) | Use the **Inline code** button in the description toolbar; in a comment, type backticks |
| <kbd>⌘⇧S</kbd> / <kbd>Ctrl+Shift+S</kbd> (strikethrough) | **Bound** by Firefox (screenshot); macOS lists it as Save As or Duplicate | Type <kbd>~~</kbd> around the text |
| <kbd>⌘⇧B</kbd> / <kbd>Ctrl+Shift+B</kbd> (blockquote) | **Bound** by Chrome, Edge and Firefox | Use the **Blockquote** button in the description toolbar; in a comment, start the line with <kbd>&gt;</kbd> |
| <kbd>⌘⌥C</kbd> / <kbd>Ctrl+Alt+C</kbd> (code block) | **Bound** by Firefox on macOS | Type three backticks and press <kbd>Space</kbd> |
| <kbd>⌘⌥0</kbd> / <kbd>Ctrl+Alt+0</kbd> (paragraph), <kbd>⌘⌥1–6</kbd> / <kbd>Ctrl+Alt+1–6</kbd> (heading levels 1–6) | **Not listed** by any list checked | Use the **Heading** button (level 2, press again for a paragraph) in the description toolbar, or type <kbd>#</kbd> characters and a space |
| <kbd>⌘⇧7</kbd> / <kbd>Ctrl+Shift+7</kbd> (numbered list), <kbd>⌘⇧8</kbd> / <kbd>Ctrl+Shift+8</kbd> (bullet list) | No page conflict listed | Use **Numbered list** or **Bullet list** in the description toolbar; in a comment, start the line with <kbd>1.</kbd> or <kbd>-</kbd> |

**Yes, but:**

- **<kbd>⌘K</kbd> / <kbd>Ctrl+K</kbd>:**
    - Windows: **bound** by Chrome (search from anywhere on the page, also <kbd>Ctrl+E</kbd>), Edge (search in the address bar). Linux: **bound** by Chrome.
    - macOS: **not listed** by Chrome, Edge or Safari. GNOME and KDE: **not listed**.
    - Firefox: **bound** on Windows, Linux and macOS (focus the address bar for a web search, or the search bar).
- **<kbd>⌘,</kbd> / <kbd>Ctrl+,</kbd>:**
    - macOS: **bound** by Chrome and Safari (open Settings), the usual app-level convention. Edge on macOS: **not listed**.
    - Windows and Linux: **not listed** by Chrome, Edge or Firefox. GNOME and KDE: **not listed**.
- **<kbd>⌘\\</kbd> / <kbd>Ctrl+\\</kbd>:**
    - **Not listed** by Chrome, Windows, macOS, GNOME or KDE. Edge uses it only inside a PDF, which is not a page conflict. Firefox: **not listed**.
    - Safari: **not listed** for <kbd>⌘\\</kbd>; Safari lists <kbd>⇧⌘\\</kbd> (tab overview), a different chord Visiban does not use.
- **<kbd>⌘⇧L</kbd> / <kbd>Ctrl+Shift+L</kbd>:**
    - Windows: **bound** by Edge (paste and search / paste and go). Chrome, Safari, macOS, Windows, GNOME and KDE: **not listed**.
    - Firefox: the DevTools list shows it only as a console action (clear output), which is not a page binding. The Firefox support article: **not listed**.
- **<kbd>⌘⇧E</kbd> / <kbd>Ctrl+Shift+E</kbd>:**
    - Edge: **bound** on Windows and macOS (search in the sidebar).
    - Firefox: **bound** on Windows and Linux (open the Network Monitor; the DevTools list says these shortcuts work in the main browser window).
    - Firefox on macOS: **bound** since Firefox 159 (open Add-ons; <kbd>⌘⇧A</kbd> before 159). The Network Monitor is <kbd>⌘⌥E</kbd> there.
    - Windows lists it only for File Explorer, which does not apply inside a page. Chrome, Safari, macOS, GNOME and KDE: **not listed**.
- **<kbd>⌘Enter</kbd> / <kbd>Ctrl+Enter</kbd>:**
    - Chrome and Edge use <kbd>Ctrl+Enter</kbd> in the address bar only, and Safari uses <kbd>⌘Enter</kbd> in the Smart Search field only. **Not listed** for page content by Chrome, Edge, Safari, GNOME or KDE.
    - Firefox DevTools uses <kbd>Ctrl+Enter</kbd> (<kbd>⌘Enter</kbd> on macOS) only in its Page Inspector (stop editing HTML), which applies only while DevTools has focus.
    - Firefox: **bound** on all three platforms only on a focused link or bookmark (open in a new tab) and in the New Tab page search field.
    - Behavior in a text box was not tested.
- **<kbd>⌥↑</kbd> / <kbd>⌥↓</kbd> (lane reorder handle):**
    - Safari documents <kbd>⌥</kbd> with an arrow key as scrolling the page in larger steps, so on a Mac the page scrolls unless Visiban cancels it (the handle does).
    - Firefox DevTools uses <kbd>Alt+↑</kbd> / <kbd>Alt+↓</kbd> (<kbd>⌥↑</kbd> / <kbd>⌥↓</kbd> on macOS) only in its source editor (move lines up or down), which applies only while DevTools has focus.
    - Firefox's support article lists it on all three platforms only while the Search bar is focused, which does not apply inside a page.
    - Chrome and Edge: **not listed**. GNOME: **not listed**.
    - Windows lists <kbd>Alt+↑</kbd> only for File Explorer (up one level) and KDE only for its file manager (up one folder); neither applies inside a page.
    - macOS lists <kbd>⌥⇧↑</kbd> / <kbd>⌥⇧↓</kbd> (paragraph selection) but not plain <kbd>⌥↑</kbd> / <kbd>⌥↓</kbd>.
- **<kbd>⌥↑</kbd> / <kbd>⌥↓</kbd> (card sheet):** this includes the Safari page-scroll known limit. Visiban prevents the page scroll that <kbd>⌥</kbd> with an arrow key causes on macOS while the card sheet has focus and steps cards (not in a text field, menu or dialog).
- **<kbd>⌥⇧↑</kbd> / <kbd>⌥⇧↓</kbd> (lane reorder handle):**
    - Firefox: **not listed**.
    - macOS lists <kbd>⌥⇧↑</kbd> / <kbd>⌥⇧↓</kbd> for paragraph selection in text, which does not apply on a focused handle.
    - Windows lists <kbd>Alt+Shift</kbd> with arrow keys only for moving Start tiles and taskbar icons, which does not apply inside a page.
    - Microsoft's list names <kbd>Ctrl+Shift</kbd> for switching keyboard layouts when more than one is installed, not <kbd>Alt+Shift</kbd>. Whether a Windows language setting can move that switch to <kbd>Alt+Shift</kbd>, which would take the chord, is **not verified**.
- **<kbd>⌥L</kbd>, <kbd>⌥U</kbd>, <kbd>⌥P</kbd> (card sheet):**
    - Windows lists <kbd>Alt+P</kbd> only for File Explorer (preview pane), which does not apply inside a page.
    - Chrome, Edge, Safari, macOS, GNOME, KDE and Firefox: **not listed**. Firefox lists only <kbd>Ctrl+Alt+P</kbd> (presentation mode in its PDF viewer), a different chord.
    - Visiban matches the physical key, so the character or accent that <kbd>Option</kbd> types on a Mac does not change the match (not tried in a browser).
- **<kbd>Ctrl+Home</kbd> / <kbd>Ctrl+End</kbd>:**
    - Windows lists them for moving to the start or end of a document while editing text, which does not apply on a grid cell.
    - Chrome, Edge, Safari, macOS, GNOME, KDE and the Firefox DevTools list: **not listed**.
    - Firefox on Windows and Linux: **bound** (start or end of text while editing; moves the focus border while the tab bar has focus). Neither applies on a grid cell.
    - Firefox on macOS: <kbd>Ctrl+Home</kbd> / <kbd>Ctrl+End</kbd> are **not listed**; <kbd>⌘Home</kbd> / <kbd>⌘End</kbd> are listed only while the tab bar has focus.
    - On a Mac keyboard without these keys, macOS lists <kbd>Fn</kbd>+<kbd>←</kbd> as Home and <kbd>Fn</kbd>+<kbd>→</kbd> as End.
- **<kbd>⌘Z</kbd> / <kbd>Ctrl+Z</kbd>:**
    - macOS, Windows and KDE list it as Undo.
    - Firefox DevTools uses it in its source editor and Page Inspector, which applies only while DevTools has focus. Chrome, Edge, Safari and GNOME: **not listed**.
    - Firefox: **bound** as Undo on all three platforms.
    - Firefox on macOS also **binds** <kbd>Control+Z</kbd> (not <kbd>⌘</kbd>) to expand or collapse vertical tabs. The move toast accepts <kbd>Control+Z</kbd> too, so use <kbd>⌘Z</kbd> there.
- **<kbd>⌘⇧Z</kbd> / <kbd>⌘Y</kbd> (redo):**
    - Firefox: <kbd>Ctrl+Shift+Z</kbd> / <kbd>⌘⇧Z</kbd> is **bound** as Redo on all three platforms. <kbd>Ctrl+Y</kbd> is **bound** as Redo on Windows and Linux; <kbd>⌘Y</kbd> on macOS is **not listed**.
    - The Firefox DevTools list also opens the Debugger with <kbd>Ctrl+Shift+Z</kbd> on Windows and Linux, from the main browser window.
    - <kbd>⌘Y</kbd> on macOS is **bound** by Chrome and Edge (History).
    - macOS lists <kbd>⇧⌘Z</kbd> as Redo and <kbd>⌘Y</kbd> only for Quick Look in Finder. Windows lists <kbd>Ctrl+Y</kbd> as Redo, and KDE lists <kbd>Ctrl+Shift+Z</kbd> as Redo.
    - Firefox DevTools also uses both redo chords in its source editor and Page Inspector, which applies only while DevTools has focus.
    - Chrome and Edge (apart from <kbd>⌘Y</kbd>), Safari and GNOME: **not listed**.
- **<kbd>⌘B</kbd> / <kbd>⌘I</kbd>:**
    - macOS and Windows list them as bold and italic in text (in Finder, <kbd>⌘I</kbd> is Get Info).
    - Firefox DevTools uses <kbd>⌘B</kbd> / <kbd>Ctrl+B</kbd> only in its Debugger, which applies only while DevTools has focus. Chrome, Edge, Safari, GNOME and KDE: **not listed**.
    - Firefox: **bound** on all three platforms (<kbd>⌘B</kbd> / <kbd>Ctrl+B</kbd> Bookmarks sidebar, <kbd>⌘I</kbd> / <kbd>Ctrl+I</kbd> Page Info).
- **<kbd>⌘E</kbd> / <kbd>Ctrl+E</kbd>:**
    - Windows and Linux: **bound** by Chrome (search from anywhere on the page) and, on Windows, Edge (search in the address bar).
    - macOS: **bound** by Chrome while its Find Bar is open (search for the selected text); Edge and Safari: **not listed**.
    - macOS and Windows list it only in Finder and File Explorer. GNOME and KDE: **not listed**.
    - Firefox DevTools uses <kbd>Ctrl+E</kbd> only in its console, which applies only while DevTools has focus.
    - Firefox: **bound** on Windows (focus the address or search bar); **not listed** on Linux or macOS.
- **<kbd>⌘⇧S</kbd> / <kbd>Ctrl+Shift+S</kbd>:** macOS lists <kbd>⇧⌘S</kbd> in its text-editing shortcuts and says those vary by app. Chrome, Edge, Safari, Windows, GNOME and KDE: **not listed**. Firefox: **bound** on all three platforms (take a screenshot).
- **<kbd>⌘⇧B</kbd> / <kbd>Ctrl+Shift+B</kbd>:**
    - **Bound** by Chrome (show or hide the bookmarks bar) on Windows, Linux and macOS, and by Edge (favorites bar) on Windows and macOS.
    - Firefox DevTools uses it only in its Debugger, which applies only while DevTools has focus. Safari, macOS, Windows, GNOME and KDE: **not listed**.
    - Firefox: **bound** on all three platforms (show or hide the Bookmarks toolbar).
- **<kbd>⌘⌥C</kbd> / <kbd>Ctrl+Alt+C</kbd>:**
    - Firefox: **bound** on macOS (open the Inspector, from the main browser window); **not listed** on Windows or Linux.
    - macOS lists <kbd>⌥⌘C</kbd> as Copy Style in text. Chrome, Edge, Safari, Windows, GNOME and KDE: **not listed**.
- **<kbd>⌘⌥0</kbd> to <kbd>⌘⌥6</kbd>:** Chrome, Edge, Safari, macOS, Windows, GNOME, KDE and Firefox: **not listed**.
- **<kbd>⌘⇧7</kbd> / <kbd>⌘⇧8</kbd>:** Windows lists <kbd>Ctrl+Shift</kbd> with a number only for File Explorer (view style), which does not apply inside a page. Chrome, Edge, Safari, macOS, GNOME, KDE and Firefox: **not listed**.

Capture was not tested in a real browser. A vendor list says that a chord is bound, not whether the browser or OS acts on it before the page does, so every **bound** cell above is a possible **known limit**, with the right-hand column as the fallback.

The one known limit the vendor text itself describes is the Safari <kbd>⌥</kbd>-arrow page scroll, which the lane handle and the card sheet cancel. Firefox's lists bind several chords above to their own actions. The lists do not say whether Firefox or the page acts first, so those are possible known limits too.

The text editor rows cover the formatting, undo and redo chords of the description and comment editors. The editors' standard text-editing keys, such as select all, cursor movement and deletion, are not listed here. <kbd>⌘Enter</kbd> / <kbd>Ctrl+Enter</kbd> has its own row above.

<kbd>Shift+F10</kbd> is the usual context-menu key, which is what it does here on a focused card; Edge on Windows lists it for the same purpose, and Chrome does not list it.

The 1.3 shortcuts that use <kbd>Alt</kbd> (<kbd>Option</kbd>) are these:

- The lane reorder chords, which act only while focus is on a lane's reorder handle.
- <kbd>Alt+L</kbd> (add link), <kbd>Alt+U</kbd> (upload) and <kbd>Alt+P</kbd> (pin the focused link or file) in the card sheet, which act only while no text field has focus.
- Previous / Next card, which acts only inside the open card sheet and never from a text field, a menu or a dialog opened from the sheet.

<kbd>Alt+Home</kbd> / <kbd>Alt+End</kbd> are not used: <kbd>Alt+Home</kbd> opens the browser's home page in Chrome (Windows and Linux) and Edge (Windows).

## Accessibility

In a drop-down list, and in the **⋮**, account, split-button, picker, card context and bulk action toolbar menus (<span class="vb-version" title="Added in 1.3">1.3+</span> for these menus), type the first letters of an item to move to it.

Press the same letter again to move to the next item that starts with it; a pause starts a new search. A picker with a search box filters as you type instead. If an item in one of these menus shows a key beside it, that key runs the item.

Every toolbar affordance with a single-key or single-modifier shortcut carries an `aria-keyshortcuts` attribute, so screen readers announce the binding when the control gains focus. Two-modifier chords (like <kbd>⌘⇧L</kbd>) stay in this overlay and the tooltip only, because exposing every chord via ARIA would overwhelm assistive technology without adding value.
