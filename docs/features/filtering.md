# Filter and view the board

Filters, saved filters, overlays, presets, and views change what you see, not the cards.

**Why it matters:** a large board is only readable when you can narrow it to the question in front of you.

## Filter panel

The toolbar's **Filters** button opens a panel. Its header, search box and footer stay in place; only the list scrolls.

The header shows **Filters**, the number active (for example "2 active") and a **Filter bar** switch that shows or hides the full filter bar (tooltip "Show the filter bar (F)" or "Hide the filter bar (F)"); using it keeps the panel open.

Top to bottom the panel has:

**Search box:** **Search fields and values to filter** (focused on open; **Esc** clears it, then closes the panel), with three scope chips, **All fields**, **Card fields** and **Swimlane fields**.

- Type a field name to see **Fields matching** it, or the start of a value to see **Values matching** it, such as "Region is EMEA" with how many cards or lanes hold it; select it to add the filter. Assignee, label and priority values are searchable too ("Assignee is Laura Bennett", `assignee:lau`). Type `field:value` (for example `tier:gold`) to list that field's values with counts.
- A swimlane field set to **Hidden** on the band still appears, marked "(hidden on band)"; admin-only swimlane fields appear only for board admins.
- Result order is fixed: **Values** (up to 3 per field, 8 in all), **Fields**, then **Title contains** (searches card titles and descriptions).
- **Enter** adds the first value (the box clears, the panel stays open); **Shift+Enter** adds and closes. With no value to add, **Enter** opens the first matching field (**Blocked** is switched instead), or applies **Title contains** when nothing else matches.
- A line under the results confirms each add ("Deal type: Expansion added. 24 of 61 cards."), announced to screen readers. An added value is kept under **Recent**.
- When nothing matches, the panel suggests `field:value` and offers **Clear search**; active filters stay.
- Arrow keys move through results. The footer reads "↑↓ move · ↵ add Deal type: Expansion · ⇧↵ add and close" with a value to add, otherwise "↑↓ move · ↵ add · field:value".
- Selecting a swimlane field row opens the Lane filters popover on that field's rule, adding one if needed. A checkbox lane field shows its rule as Yes or No.

**Saved row** <span class="vb-version" title="Added in 1.3">1.3+</span>, under the search box and always in view: one button per saved filter.

- A click applies it and closes the panel; the applied one is checked. The row scrolls sideways.
- With nothing saved and a filter active it reads "None yet. Save this view to reuse it in one click."; otherwise, and while you type a search, it is hidden.
- Rename, share and delete stay in the filter bar's **Saved filters** menu.

**Active** section (1.3+): one row per field filtering when you opened the panel, its value a removable chip (capped at 210 pixels, full value in a tooltip; several values read "Jane, Laura +1").

- Click the **x**, or focus the row and press Delete or Backspace; focus moves to the next Active row, else the previous, else the search box.
- With six or more, **Collapse** folds it to one line ("7 active: Assignee, Deal type, ...").
- A lane filter is one **Lane filters** row.

**Recent** section (boards with 10 or more fields): the last three field-and-value filters you applied on this board, one click each.

- Active or deleted values are not shown.
- It is kept in this browser only, per user and board, is cleared on sign-out, and hides until there is history.
- Only values applied in the panel or in a chip's editor are recorded (not other filter bar controls, saved filters or shared links).

**Field list** (1.3+): one list up front, one row per field: **Search**, **Assignee**, **Label** (with All / Any), **Due date**, **Planned** (when the board has planned cards) and **Blocked**; rarer filters sit under [**Advanced**](#advanced).

- There are no group headings. An active field is listed under **Active** and leaves its place; rows re-sort only when the panel opens. At 20 or more fields the box reads "Find among 41 fields or values".
- A row shows its current value, or **Any**. Click it to expand its choices; only one row is open at a time.
- A number field's row also has an operator menu (**equals**, **between**, **at least**, **at most**, **is empty**, **has a value**; 1.3+): see [Number filter operators](custom-fields.md#number-filter-operators). Date, text, URL, dropdown and multi-select rows have one too (1.3+): see [Filter operators](custom-fields.md#filter-operators).
- **Edit rules** (1.3+) beside **Lane filters** (in Advanced) opens the Lane filters popover over the panel; focus stays in it, and **Done** or Escape returns focus to **Edit rules** with the panel still open. Selecting the row itself closes the panel and opens the popover from the filter bar.

**Footer:** key hints and, while a filter is active, **Clear all** and **Save filter** (asks for a name).

**Which saved filter is on** (1.3+): while the current filters match a saved filter exactly (selection order and empty values don't count), the toolbar names it before the result count ("My open deals · 24 of 61 cards"; on a phone, the [Your view](filter-reference.md#your-view) line names it) and its **Saved** button is checked.

- After a change a dot follows the name (tooltip "Changed since saved"); **Save filter** saves under a new name (a saved filter cannot be updated in place).
- The name drops once no filter is left. Narrow widths shorten it before the count.
- A saved filter of only lane rules filters no cards, so it shows without a count.

Fields open **inside their row** (1.3+). Press <kbd>Enter</kbd> or <kbd>→</kbd> on a row, or click it, to open its editor below it with focus on the first control; <kbd>←</kbd> or <kbd>Esc</kbd> closes it and returns focus to the row. Only one editor is open at a time.

- A checklist field (Assignee, Label, Priority, dropdown and checkbox custom fields) lists its options with how many cards each matches, and each toggle applies at once; with more than eight options a **Search options** box narrows them.
- Number, date and text fields use their usual inputs.
- **Blocked** is a switch that applies at once.
- **Esc** closes the open editor first, then clears the search box, then closes the panel.

**On a phone** (narrower than 600px) the panel is a full-screen sheet (1.3+). It fills the visible screen over a dimmed backdrop with a grab handle: tap it or drag it down to close.

- The header, search box and footer stay in place; only the list scrolls. Typing in the search box hides the Saved row so results stay above the keyboard.
- The footer holds a full-width **Show filter bar** switch (the same setting as the desktop header's **Filter bar** switch) and **Done**.
- **Done**, a tap on the backdrop, a swipe down and Escape close the sheet and return focus to **Filters**; focus stays inside while it is open.
- Every editor row and option is at least 44 pixels tall.

**The phone filter bar** is a single line: the saved-filters menu, controls and chips scroll sideways together (no **+N more**), with the hide chevron at the right edge. While a card filter is on, the count ("N of M cards") ends the [Your view](filter-reference.md#your-view) line.

The **Lane filters** row closes the panel and opens the lane filter rules.

- **Keyboard:** Escape closes the panel and returns focus to **Filters**. Tab goes through the switch (on a phone, the sheet's header and search first, **Show filter bar** and **Done** last), search box, scope chips, saved filter pills, field list (one stop; arrow keys inside it, Enter or Space on the **Advanced** header toggles it), **Edit rules**, **Clear all** and **Save filter**, then wraps. `f` toggles the filter bar when focus is on the switch or a row; in the search box it types.
- The panel and the filter bar edit the same filters, so a change in one shows in the other and in saved filters. Most also show in the page address, including (1.3+) **Sub-column** and **Track state** (see [Sub-columns and tracks](sub-columns.md#filtering-by-sub-column-and-track-state)).
- While the filter bar is shown, a chevron at its right end (**Hide filter bar**) closes it and returns focus to **Filters**. Hidden filters keep applying, and the button keeps its count.

<a id="advanced"></a>**Advanced.** Everything not up front sits under an **Advanced** heading at the end of the list (Enter or Space toggles it), in this order: **Match filters with: And / Or** (once two filters are active), **Priority**, **Parent** and **Parent lane**, your custom fields, **Entry requirements**, **Sub-column**, **Track state**, then **Lane filters**.

- **It opens by itself** whenever one of those filters is active, including **Matching any** and a filter from a saved preset or a shared link. Collapsed with a filter active, the heading reads "1 active" and a short summary under it names what is filtering ("Priority: High"). An active filter is also listed under **Active** when you open the panel.
- **It is remembered on your account** (1.3+), so it follows you across browsers and devices. The choice is saved once per time you open the panel, when you close it with Advanced in a different state than it started; filters that open it on their own do not change it. In the public demo the choice is kept for the page only.
- **Advanced can open by itself the first time you use one of its fields.** While you have not chosen (new accounts and accounts that never opened or closed Advanced), a board load re-checks: Advanced opens once a saved filter on the board you are viewing, or any of your Recent filters in this browser (every board), uses a field that moved into Advanced.
    - This is not limited to the day you upgrade; it can happen months later if you have never toggled Advanced.
    - A board without one does not decide it for the rest; opening or closing Advanced yourself ends the check.
    - The check happens once for your account, not once per browser: after Advanced opened by itself, or after you opened or closed it yourself, no other browser or device opens it again.
- **Typing a field's name** in the panel search opens Advanced; press **Enter** on the matching field and the search clears, Advanced is open and that field's choices are open with focus on them.
- The toolbar **Filters** badge and the filter bar count and chip Advanced filters like any other. Page-address parameters and saved filters are unchanged.

## Quick filters in the board toolbar

The toolbar's **Overdue**, **Stale** and **Due soon** quick filters are described under [Show chips](cards.md#show-chips): turning on more than one (1.3+), the **Showing X of N** count, **Clear** and the `?show=` address. **Stale** means past the stale threshold of the card's own column. They work with the Filters panel (both apply).

- A collapsed lane, and a column that is collapsed or hidden through **View**, still show their cards as squares or a count, so those cards count in X; cards in a lane hidden through **View** or the lane filter do not.
- The browser may show the comma in `?show=overdue,stale` as `%2C`, and links with a single value keep working.
- Screen readers hear which are on when you change them, for example "Showing 9 of 114 cards, overdue or stale".

## Go further

<a id="filtering"></a>
<a id="your-view"></a>
<a id="text-operators-and-wildcards"></a>
[Look up what each filter matches](filter-reference.md): see what each filter matches, work the filter bar, and reset your view.

<a id="lane-filters"></a>
[Hide swimlanes with lane filters](lane-filters.md): show only the swimlanes that match your rules.

<a id="url-serialized-filter-state"></a>
<a id="saved-filters"></a>
<a id="match-all-or-any"></a>
<a id="labels-all-or-any"></a>
[Combine, save and share filters](filter-sharing.md): match all or any filters, save a set, and share a filtered view by link.

<a id="grid-overlays"></a>
<a id="how-a-cell-is-shaded"></a>
<a id="dwell-time"></a>
<a id="notes"></a>
[Shade the grid with overlays](grid-overlays.md): shade cells by count or dwell time.

<a id="board-presets"></a>
<a id="choosing-a-preset"></a>
<a id="modified-and-reset"></a>
<a id="sharing-a-preset-link"></a>
<a id="board-default-preset"></a>
<a id="views"></a>
<a id="history-view"></a>
<a id="filters"></a>
<a id="detail-panel"></a>
<a id="archive-and-restore-events"></a>
[Switch between board presets and views](board-presets.md): pick a preset, set a board default, and open the History view.
