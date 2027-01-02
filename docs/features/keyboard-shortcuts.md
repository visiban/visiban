# Drive the board from the keyboard

<a id="keyboard-shortcuts"></a>

<span class="vb-version" title="Added in 1.1">1.1+</span>

Press `?` on any signed-in page (or use the account menu → **Keyboard shortcuts**) to open the shortcuts overlay. It always leads with the **Everywhere** keys; on a board it also lists the board's own keys, and off a board it says to open a board to see them.

For someone living in the board all day, a shortcut for every common action is the difference between staying in flow and reaching for the mouse.

Shortcuts are platform-aware. macOS renders glyphs (⌘, ⇧, ⌥); Linux and Windows render named chords (`Ctrl`, `Shift`, `Alt`).

**Watch out:** single-letter shortcuts never fire while you type; see the rule below.

The sections below follow the overlay's groups, by surface.

## Find your task

<a id="chords-and-your-browser"></a>
- [Shortcuts your browser or OS may take](keyboard-shortcuts-browser-conflicts.md): which chords a browser or OS also uses, and the other way to each action.

<a id="safety-rule-shortcuts-never-fire-while-typing"></a>

## Shortcuts never fire while typing

Single-letter shortcuts are suppressed when focus is in an input, textarea, select, or rich-text editor. Type `b` in the search box without switching to the Board view, or `y` in a card description without toggling the Archived tab. ⌘K / Ctrl+K and ⌘\\ / Ctrl+\\ also work from a text field, because the modifier makes the intent unambiguous. <kbd>⌘⇧E</kbd>, <kbd>⌘,</kbd> and <kbd>⌘⇧L</kbd> do not. The in-app overlay (<kbd>?</kbd>) is the source of truth if this page drifts.

<a id="turn-off-single-key-shortcuts"></a>

## Turn off single-key shortcuts

<span class="vb-version" title="Added in 1.3">1.3+</span>

If you use speech input, or stray key presses set off commands, open **Settings → Behavior** and turn off **Single-key shortcuts**. It is on by default.

- **Stops:** every shortcut that is one plain letter, digit or punctuation key, on every page, including <kbd>Shift</kbd>+<kbd>A</kbd>, <kbd>G</kbd> then <kbd>U</kbd>, and the keys that act on a focused card, lane or group. Tooltips, menus and the shortcuts overlay stop showing them.
- **Still works:** shortcuts with <kbd>Ctrl</kbd>, <kbd>⌘</kbd> or <kbd>Alt</kbd>, and <kbd>Enter</kbd>, <kbd>Space</kbd>, <kbd>Esc</kbd>, <kbd>Tab</kbd> and the arrow keys. Typing a letter in an open list still jumps to a match.
- **To see the shortcuts list** while <kbd>?</kbd> is off, use the account menu → **Keyboard shortcuts**.

The actions stay available from buttons and menus; for a card's recent activity (<kbd>Shift</kbd>+<kbd>A</kbd>), open the card and read its **History**. The choice is saved in this browser, so set it on each device you use.

## When single keys don't fire

Three more rules:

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
    - **Show column rules** or **Hide column rules**: your own [View › Show column rules](board-toolbar.md) switch. It is listed only on the Board tab in Cards view (Children, Matrix and Relations do not show column rules). It is not listed for board admins, who always see the rules, nor on a board where no column has a rule of its own yet, and it is unavailable while the board's **Always show column rules** lock is on.
    - **Open Advanced filters**, which opens the [Filter panel](filtering.md#filter-panel) on Advanced. It is listed only on the Board tab in Cards, Matrix and Relations views, where the Filter panel is (not in Children view).
    - **Filter: assigned to me**, which filters the board to your cards and opens the filter bar. It is listed only on the Board tab in Cards, Matrix and Relations views, not on Summary, Analytics, History or the Lens, and not in Children view.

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
| <kbd>M</kbd> | **Move to…** the selected group (offered to admins of its parent chain, or of the group itself at top level) |
| <kbd>⌘Z</kbd> / <kbd>Ctrl</kbd>+<kbd>Z</kbd> | Undo a move while its undo toast is showing |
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
| <kbd>M</kbd> | Cycle **View › Show as**: Cards, Children, Matrix, Relations, skipping any view the board doesn't offer (only when it offers more than one, on the Board tab; not on phones) |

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
| <kbd>Y</kbd> | Toggle the Archived tab of the Activity drawer *(1.3+)* |
| <kbd>⌘⇧L</kbd> / <kbd>Ctrl+Shift+L</kbd> | Switch card layout (compact ↔ expanded) |
| <kbd>⌘\\</kbd> / <kbd>Ctrl+\\</kbd> | Toggle the activity drawer (brings back the [tabs row](board-toolbar.md#the-tabs-row-tucks-away-while-you-scroll) first if it is folded away) |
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
    - They do nothing in Children view, in Matrix view, in Relations view or on a board with one lane.
    - Like every single-letter board key, a screen reader in browse mode keeps them for its own navigation; switch to focus mode to use them.
- **`/` and `F`** work on the Board tab in Cards, Matrix and Relations views. They do nothing on Summary, History, Analytics or in Children view.
- **`F` and `⌘⇧L` / `Ctrl+Shift+L`** also work on the [Issue Board Lens](issue-board-lens.md) tab, since the lens shares the board's toolbar and its filter-row and card-layout shortcuts.

The board toolbar gives way in a fixed order when its row runs short; the dialog lists it under **Board**, and [The board toolbar](board-toolbar.md#when-the-row-runs-short) describes each step.

Every control that gives way keeps its button, its accessible name and its tooltip, except the count: it keeps its full text in its tooltip and accessible name until the last step, where it is hidden. Only the unfiltered total stays, in the summary line of the **Lanes** menu; the filtered count is not shown at that step. The view tabs keep their keys above.

## Cards

| Shortcut | Action |
|---|---|
| <kbd>↑</kbd> / <kbd>↓</kbd> | *(1.3+)* Go to the card above or below in the same column; at the end of a lane, on into the same column of the next lane |
| <kbd>←</kbd> / <kbd>→</kbd> | *(1.3+)* Go to the card in the next column (or sub-column) of the same lane that has cards, at the same place in the list, or its last card |
| <kbd>Home</kbd> / <kbd>End</kbd> | *(1.3+)* Go to the first or last card in its column and lane |
| <kbd>Menu</kbd> / <kbd>Shift+F10</kbd> | Open the focused card's [actions menu](cards-actions.md#card-actions-menu) |
| <kbd>V</kbd> | *(1.3+)* Open the focused card's [actions menu](cards-actions.md#card-actions-menu) with **Move to…** open |
| <kbd>R</kbd> | *(1.3+)* In an open card, on the **Card** tab: put the cursor in the comment box pinned at its foot (on a phone held sideways, it shows the box first) |
| <kbd>V</kbd> | *(1.3+)* In an open card: open the **Move** list from the card's column button (for people who can move the card) |
| <kbd>Enter</kbd> / <kbd>Space</kbd> | Open the focused card's detail panel |
| <kbd>Shift</kbd>+click / <kbd>Shift+Enter</kbd> | Open the focused or clicked card's editable summary (pinned fields, Move to…, Open card) |
| <kbd>Shift</kbd>+<kbd>A</kbd> | *(1.3+)* While a card's summary is open on hover, show [that card's activity](board-activity.md). Plain <kbd>A</kbd> is the Analytics view |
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
- **They don't apply** with <kbd>Ctrl</kbd>, <kbd>⌘</kbd>, <kbd>Alt</kbd> or <kbd>Shift</kbd> held, while a card or summary is open, on a checkbox or chip inside a card, on phones, in Children view, or in Matrix view or Relations view (which have their own arrow keys). Like the other single keys, a screen reader in browse mode keeps arrows and letters for its own navigation; switch to focus mode to use them.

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

With focus on a lane's reorder handle (board admins, and everyone in [My view](swimlane-sorting.md#my-view), where only your own order changes; see [Reorder lanes by hand](swimlane-order.md#reorder-lanes-by-hand)). <kbd>Alt</kbd> is <kbd>⌥</kbd> (Option) on macOS.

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

The in-app overlay lists this section, **Children view**, **Matrix view** and **Relations view** only on a board that offers them: Children where its cards can have children, Matrix where the board has a [check](dimension-fields.md), Relations where a card is [blocked by another](card-relations.md#relations-view). Its note on the arrow keys names only the views the board offers.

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

<a id="relations"></a>

## Relations view

<span class="vb-version" title="Added in 1.3">1.3+</span>

| Shortcut | Action |
|---|---|
| <kbd>↑</kbd> <kbd>↓</kbd> <kbd>←</kbd> <kbd>→</kbd> | Move between cards on the map |
| <kbd>Home</kbd> / <kbd>End</kbd> | First or last card on the map |
| <kbd>Enter</kbd> / <kbd>Space</kbd> | Open the focused card |

<kbd>F</kbd> and <kbd>/</kbd> open the filter bar, as in Cards view. <kbd>E</kbd>, <kbd>C</kbd>, <kbd>J</kbd> and <kbd>K</kbd> do nothing in Relations view, which has no lanes.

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

On a board, the command palette lists commands for a card: **Block card…** (or **Unblock card**), **Move card to…**, **Assign card to…**, **Set priority…**, **Copy link to card** and **Archive card**. It never offers Delete, so a typed command can't delete a card one keystroke from Enter; delete from the card's [actions menu](cards-actions.md#card-actions-menu) or the card detail panel.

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
19. A Summary, History or Analytics view (back to the board), then the Children view grid, then a column header's stale or unmet-entry filter, then swimlane focus, then selected cards.
20. Nothing open: go back.

## Accessibility

In a drop-down list, and in the **⋮**, account, split-button, picker, card context and bulk action toolbar menus (<span class="vb-version" title="Added in 1.3">1.3+</span> for these menus), type the first letters of an item to move to it.

Press the same letter again to move to the next item that starts with it; a pause starts a new search. A picker with a search box filters as you type instead. If an item in one of these menus shows a key beside it, that key runs the item.

Every toolbar affordance with a single-key or single-modifier shortcut carries an `aria-keyshortcuts` attribute, so screen readers announce the binding when the control gains focus. Two-modifier chords (like <kbd>⌘⇧L</kbd>) stay in this overlay and the tooltip only, because exposing every chord via ARIA would overwhelm assistive technology without adding value.
