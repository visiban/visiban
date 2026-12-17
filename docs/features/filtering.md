# Filter and view the board

Filters, saved filters, overlays, presets, and views change what you see, not the cards.

**Why it matters:** a large board is only readable when you can narrow it to the question in front of you.

## Filter panel

The toolbar's **Filters** button opens a panel. Its header, search box and footer stay in place however many fields the board has; only the list between them scrolls. The header shows **Filters**, how many filters are active (for example "2 active"), and a **Filter bar** switch that shows or hides the full filter bar (its tooltip reads "Show the filter bar (F)" or "Hide the filter bar (F)"). The panel stays open when you use the switch. The panel has:

- A **Search fields and values to filter** box (focused on open; **Esc** clears it, then closes the panel) and three scope chips, **All fields**, **Card fields** and **Swimlane fields**. Type a field name to see **Fields matching** it, or the start of a value to see **Values matching** it: each value row reads, for example, "Region is EMEA" with how many cards or lanes hold it (select it to add that filter). A swimlane field that is set to **Hidden** on the band still appears, marked "(hidden on band)", and every field is searchable whatever its band setting. Admin-only swimlane fields appear only for board admins. Results come in a fixed order: **Values** first (up to 3 per field and 8 in all, each with its field name and count), then **Fields**, then **Title contains**, which searches card titles and descriptions. Press **Enter** in the box to add the first value: the filter applies, the box clears and the panel stays open so you can add another. **Shift+Enter** adds it and closes the panel. With no value to add, **Enter** opens the first matching field (**Blocked** is switched instead), or applies **Title contains** when no field matches either; the search box points screen readers at whichever result is first. A line under the results confirms each add, for example "Deal type: Expansion added. 24 of 61 cards." (screen readers announce it too). Assignee, label and priority values are searchable too, for example "Assignee is Laura Bennett" or `assignee:lau`. Type `field:value` (for example `tier:gold`) to list that field's values inline with their counts. A value you add is also kept under **Recent**. When nothing matches, the panel says so, suggests `field:value` and offers **Clear search**; your active filters stay applied. Use the up and down arrow keys to move through the results; with a value to add the footer reads "↑↓ move · ↵ add Deal type: Expansion · ⇧↵ add and close", otherwise "↑↓ move · ↵ add · field:value". Selecting a swimlane field row opens the Lane filters popover on that field's rule, adding one if the field has none. Field types are named as in board settings (Dropdown, Multi-select, and so on), a checkbox lane field shows its rule as Yes or No, and the **Title contains** row shows how many cards have the text in their title or description. With the box empty the panel shows one row per field, as below.
- The rest of the fields, in groups (boards with 10 or more fields; fewer is a flat list with no groups, no Recent and no scope chips): **Card fields** and, under **Advanced** (see below), **Swimlane fields** and **Custom fields**. Each group header shows how many fields it holds, sticks while the list scrolls, and opens or closes on click; the group holding the field you filtered by most recently opens first (else Card fields; Custom fields only counts when **Advanced** is open, otherwise Card fields opens so something is always open up front) and the rest start closed, and a group you open or close stays that way on this board. An open group shows five rows, then **Show N more ...**. A field appears once: active fields leave their group (an active Swimlane or Custom field also opens **Advanced**). Rows re-sort only when the panel opens, never while it is open. At 20 or more fields the search box reads "Find among 41 fields or values". The rows are: **Assignee**, **Label**, **Priority**, **Due date**, **Blocked**, **Parent** (on a child board with linked cards; 1.3+), **Lane filters** (when the board has a swimlane field you can filter on, two or more lanes, or a lane filter set) and each custom field. A row shows its current value, or **Any** when it is not filtering. Click a row to expand its choices in place; only one row is open at a time. The **Lane filters** row has an **Edit rules** button beside it (1.3+) that opens the Lane filters popover over the panel; focus stays inside the popover while it is open, and **Done** or Escape closes the popover and returns focus to **Edit rules**, and the panel stays open (selecting the row itself still closes the panel and opens the popover from the filter bar). A number field's row also has an operator menu (**equals**, **between**, **at least**, **at most**, **is empty**, **has a value**; 1.3+): see [Number filter operators](custom-fields.md#number-filter-operators). Date, text, URL, dropdown and multi-select rows have one too (1.3+): see [Filter operators](custom-fields.md#filter-operators).
- An **Active** section first (1.3+): one row per field that was filtering when you opened the panel, its value a removable chip (capped at 210 pixels with the full value in a tooltip; several values read "Jane, Laura +1"). Click the **x**, or focus the row and press Delete or Backspace, to remove that filter; focus moves to the next Active row, else the previous, else the search box. With six or more, a **Collapse** control folds the section to one line ("7 active: Assignee, Deal type, ..."). A lane filter is one **Lane filters** row.
- A **Recent** section under it (boards with 10 or more fields): the last three field-and-value filters you applied on this board, such as "Assignee: Laura Bennett", one click each. A value that is already active, or that no longer exists on the board, is not shown. Recent is kept in this browser only, per user and board, and is cleared when you sign out. It hides until there is history. Recent records only values you apply in the Filter panel or in the editor that opens from a filter bar chip; filters set by other filter bar controls, a saved filter or a shared link are not added to it.
- A **Saved** row under the search box, always in view, with one button per saved filter (1.3+). Click one to apply it in one click and close the panel; the applied one is shown checked. The row scrolls sideways when there are many. With nothing saved it reads "None yet. Save this view to reuse it in one click." while a filter is active, and is hidden otherwise. It is also hidden while you type a search. Renaming, sharing and deleting stay in the filter bar's **Saved filters** menu.
- **Which saved filter is on** (1.3+). While the current filters match a saved filter exactly, the toolbar names it before the result count ("My open deals · 24 of 61 cards") and its **Saved** button is checked. Order of selection and empty values do not count as differences. Change a filter after that and a dot follows the name, with the tooltip "Changed since saved"; **Save filter** saves the changed view under a new name (a saved filter cannot be updated in place). The name is dropped once no filter is left. At narrow widths the name is shortened before the count; on a phone it is on the count line under the toolbar. A saved filter made only of lane rules filters no cards, so its name shows without a count.
- A footer with the key hints and, while any filter is active, **Clear all** and **Save filter**, which asks for a name and saves like the filter bar does.

Fields open **inside their row**, so you never leave the list (1.3+). Press <kbd>Enter</kbd> or <kbd>→</kbd> on a row, or click it, to open its editor below it with focus on the first control; <kbd>←</kbd> (or <kbd>Esc</kbd>) closes it and returns focus to the row. Only one editor is open at a time. A checklist field (Assignee, Label, Priority, dropdown and checkbox custom fields) lists its options with how many cards each matches, and each toggle applies at once; with more than eight options a **Search options** box narrows them. Number, date and text fields use their usual inputs in the row. **Blocked** is a switch in its row: it applies at once and does not expand. **Esc** closes the open editor first, then clears the search box, then closes the panel. On a phone every editor row and option is at least 44 pixels tall.

**On a phone** (narrower than 640px) the panel is a bottom sheet (1.3+). It opens to about 82% of the screen over a dimmed backdrop, with a grab handle at the top: drag it up (or tap it) for full height, and drag it down to return to 82% or, from there, to close the sheet. The header, search box and footer stay in place; only the list scrolls. Typing in the search box grows the sheet to full height and hides the Saved row, so the results stay above the keyboard. The footer holds a full-width **Show filter bar** switch (the same setting as the **Filter bar** switch in the desktop header, which the sheet does not repeat) and **Done**. **Done**, a tap on the backdrop, a swipe down and Escape close the sheet and return focus to the **Filters** button. Focus stays inside the sheet while it is open. On a phone the filter bar is a single line: the saved-filters menu, the filter controls and the chips scroll sideways together, every chip stays on that line (there is no **+N more**), and the hide chevron stays at the right edge. While a filter is active, "N of M cards" is its own line under the toolbar, with the bar open or hidden.

The **Lane filters** row closes the panel and opens the lane filter rules. Escape closes the panel and returns focus to the Filters button. Tab moves through the switch (on a phone, the sheet's header and search first, with the full-width **Show filter bar** switch and **Done** at the end), the search box, the scope chips, the saved filter pills, the field list (one stop: Active, Recent, group headers, the **Advanced** header and rows are one list; use the arrow keys inside it, and Enter or Space on the **Advanced** header opens or closes it), **Edit rules** beside the Lanes row (its own Tab stop, outside that list), **Clear all** and **Save filter**, and wraps around while the panel is open. Inside the panel, `f` toggles the filter bar when focus is on the switch or a row; in the search box it types the letter. The panel edits the same filters as the filter bar, so a change in one shows in the other and in saved filters. Most filters also show in the page address, including (1.3+) **Sub-column** and **Track state** (see [Sub-columns and tracks](sub-columns.md#filtering-by-sub-column-and-track-state)). Pressing `f` still toggles the filter bar, not the panel. While the filter bar is shown, a chevron at its right end (**Hide filter bar**) closes it in one click and returns focus to the Filters button. Hiding the bar does not clear filters: they keep applying, and the Filters button keeps its count.

**Advanced.** The panel keeps Search, Assignee, Label, Priority, Due date and the other card rows up front. The rarer, more technical filters sit under an **Advanced** heading at the end of the list: custom fields, Lane filters, Track state, Sub-column and the **Match filters with: And / Or** switch. Select **Advanced** (Enter or Space on the keyboard) to open or close it. It opens by itself whenever one of those filters is active, including **Matching any** and a filter from a saved preset or a shared link, and the heading shows how many are active. An active filter is also always listed under **Active**, even when you close Advanced. The panel remembers an open Advanced for the rest of your browser session. Typing in the search box still finds an advanced field by name or value without opening it. Page-address parameters and saved filters are unchanged.

## Filtering

Click **Filters** in the toolbar to open the [Filter panel](#filter-panel), then turn on the **Filter bar** switch in its header to open the full filter bar. Press `f` to toggle the filter bar directly. Press `/` to open it and focus the search input at once. Filters apply client-side (no round-trip) and stack: all conditions must match.

| Filter | Options |
|---|---|
| Search | Matches card title, description, assignee name, and label names, and (1.3+) the custom-field values shown on the card: text and URL as written, a dropdown choice by its text, each multi-select entry on its own, a number as formatted (for example `$33,000`) or as stored, and a date in your date format or as stored (`2026-03-07`). Checkbox fields are not searched, and a value whose field has been deleted never matches. Custom-field values are matched in your browser from the cards already loaded, so a card found only by a field value appears alongside the server matches. Search runs on the server and fetches every match in pages of 200 (up to 5,000); if a very broad search exceeds that, a notice above the board says "Showing the first N of M matches" so cards are never hidden silently. The same notice appears if a later page fails to load (for example, when rate limited), showing the matches loaded so far |
| **My cards** | Quick filter — shows only cards assigned to the current user. Click the **My cards** button in the filter bar to toggle. Active state is indicated by a blue highlight on the button. |
| Assignee | Any board member, or "Unassigned" |
| Labels | One or more labels (card must have all selected) |
| Priority | One or more of low / medium / high / urgent |
| Due date | None set · Overdue · Due today · Due this week · **Custom range** (1.3+): a **From** and a **To** date, both included; leave one empty for "from" or "until" a date. A card with no due date never matches a range, and a From after To matches nothing (the editor says so). A range and a preset never apply together: picking one clears the other. The range adds one removable chip ("Due Mar 1, 2026 – Mar 31, 2026"), the filter bar's **Due date** control reads it ("Due date: Mar 1, 2026 – Mar 31, 2026") and shows as active, travels in the board URL as `f_due_from` / `f_due_to` (YYYY-MM-DD), and is kept in saved filters. Range dates are calendar dates, compared with the card's due date as written |

Click **+ Filter** to pick which one(s) you want to set; picking a filter reveals its own dropdown in the bar, which collapses again once you close it. Once a filter has a value, it shows as a removable chip (e.g. `backend ×`) below the filter bar — click the **×** on a chip to clear just that value. The **+ Filter** button shows a count badge for how many filters currently have a value.

An active filter count badge appears on the Filters button when filters are in use, with "24 of 61 cards" beside it whether the filter bar is shown or hidden. Click **Clear all** to reset all filters at once.

**One line, edit in place, undo (1.3+).** The bar's controls and the active filter chips each stay on one line, and the bar slides open and closed (instantly if your system asks for reduced motion). On a narrow window the search box shrinks first, then the controls scroll sideways. Saved filter buttons above the bar that do not fit collapse into **+N more**, which opens the Filter panel on them. Active filter chips stay on one line. A chip truncates long text; hover or focus it to read the full text. Chips that do not fit collapse into **+N more**, which opens the Filter panel on the Active section and focuses the first filter the bar does not show. Click a chip, or focus it and press Enter, to change its value in a small editor that opens at the chip (the same editor the Filter panel shows for that field); changes apply at once. The **x** (or Delete on a focused chip) removes it without opening anything. A screen reader announces a chip as "Label: Bug. Enter to edit, Delete to remove." Escape closes the editor and focus returns to the chip; if your change removed the chip, focus moves to the nearest remaining chip or the Filters button. A **Lanes** chip opens the lane filter rules, and on a phone a chip opens the Filters sheet on that field.

Removing a chip, **Clear all** (in the bar or the panel), removing an Active row in the panel, and **Show all cards** each show a toast such as "3 filters cleared" or "Deal type: Expansion removed" with **Undo**. Several removals in a row share one toast, and **Undo** restores the filters from before the first of them, then reads "Filters restored". Changing, saving or loading a filter dismisses the toast. Undo never adds browser history entries: the Back button does not change filters.

With the filter bar hidden, a board where nothing matches says how many filters are on ("3 filters on") and offers **Show filter bar** next to **Show all cards**; **Show filter bar** opens the bar and focuses its first chip, so you can drop one filter instead of all of them. Hiding the bar announces "Filter bar hidden. 3 filters still on." The Filters button tooltip reads "Filters (F shows the filter bar)" while the bar is hidden.

When filters are active and no cards match, every lane shrinks to a **No matching cards** band and a line below the lanes names the cause, so it is clear the board has cards but none satisfy the current criteria. See [Board states](board.md#board-states).

The filter row is a search landmark named **Board filters**. Next to the chips, a status line shows "2 lanes hidden" when lane rules hide lanes; screen readers also hear "5 cards hidden" as it changes, while the visible card count ("5 of 61 cards") sits beside the Filters button.

#### Lane filters

<span class="vb-version" title="Added in 1.3">1.3+</span>

On a board with many swimlanes (one per account, say), **Lane filters** in the filter bar hides the lanes whose name, contact email, health status, or own [swimlane field](custom-fields.md#swimlane-row-custom-fields) values don't match your rules. Card filters still apply inside the lanes that remain; the two are combined with And.

1. Click **Lane filters** to open the rule builder, then **+ Add filter**.
2. Pick a field, then a value or range. The field list starts with four **built-in** fields, **Lane name**, **Contact email**, **Health** and **Lane**, then the board's swimlane fields in board order; when both kinds are listed they sit under **Built-in** and **Custom fields** headings. If a swimlane field has the same name as a built-in, the built-in reads, for example, **Lane name (built-in)**.
    - **Lane name** and **Contact email**: the same five text operators as a text field, for example *Lane name is Acme Corp* or *Contact email contains @acme.com*. **Contact email** is offered to board admins only (see below). A lane with no contact email never matches **is**, **contains** or **matches wildcard**, and always matches **is not** and **does not contain**.
    - **Health**: **is** or **is not** one of **On track**, **At risk** and **Off track**, or **is set** / **is empty** (no value to pick). The filter reads the [health status](health-status.md#lane-status) its header shows: the lane's own status if set, else the status computed by [auto health](health-status.md) on a board that uses it. A lane with no status matches **is empty** and **is not**, and fails **is** and **is set**. Every board role can use it.
    - <span class="vb-version" title="Added in 1.3">1.3+</span> **Lane**: **is** or **is not** one swimlane, picked from the board's swimlanes. Unlike **Lane name is**, it matches that one swimlane even when another has the same name; such swimlanes are listed with a number, for example *Backend (2)*, in board order. A rule on a swimlane that has since been deleted is ignored. Every board role can use it.
    - **Dropdown** fields: **is** or **is not** a choice.
    - **Checkbox** fields: **is Yes** or **is No**. A lane with no value counts as **No**, as it does for card filters.
    - **Multi-select** fields: **is** or **is not** one or more choices, picked from a checklist like the card multi-select filter. **is** matches a lane holding any of the chosen values, and **is not** a lane holding none of them. Values are matched against whole entries (*Pricing regions is EMEA* does not match a lane whose only entry is "EMEAx"). A lane with no value fails **is** and passes **is not**. A choice that was removed from the field but is still in a saved rule stays in the checklist, so you can untick it.
    - **Number** and **Date** fields: **between** two values. Leave either end as **Any** for "or more" / "up to" (numbers) or "on or after" / "on or before" (dates). Both ends are inclusive.
    - **Text** and **URL** fields: **is** or **is not** one of the values your lanes already carry for that field (listed alphabetically), or one of three operators that take text you type (up to 500 characters): **contains**, **does not contain**, and **matches wildcard**, for example *AE is Ethan Ross*, *AE contains ross*, or *AE matches wildcard Ethan\**. Matching ignores case and leading or trailing spaces. See [Text operators and wildcards](#text-operators-and-wildcards). A value no lane carries any more (from a saved filter or a shared link) stays in the list, marked "(no lane has this)", until you change it. An empty text box is an incomplete filter.
3. Add more filters, or **+ Add group** to bracket several together. Between every two filters or groups, an **And / Or** toggle sets how they combine. **And** binds tighter than **Or**, the way it does in arithmetic, and groups go one level deep.
4. The **Reads as** line spells out the result in words, for example: *Reads as: (AE is Priya and Deal value 50,000 or more) or Client Director is Jo*.

Rules apply as soon as they are complete; **Done** just closes the builder. A filter with no value yet is ignored (the Reads as line counts it as an incomplete filter), so a half-built rule never hides anything.

- **Lanes with no value:** a lane with no value for the field, or a value that isn't a valid number or date, fails **is**, **contains**, **matches wildcard**, and **between**, and passes **is not** and **does not contain**.
- **Admin-only fields**, and the built-in **Contact email**, are offered only to board admins. Their values are never sent to other roles, so members and viewers can't filter on them. For them, a rule on one (from a saved filter or a shared link) is dropped as if it were not there: the remaining rules still apply, so the result can show more lanes or, when the dropped rule was one side of an **Or**, fewer.
- **Every swimlane field type** can be filtered on, whatever its [Show setting](custom-fields.md#choosing-where-each-field-shows-band-details-hidden): Band, Details or Hidden. **Lane filters** is shown when you can see a swimlane field it can filter on, when the board has two or more lanes, or when a lane filter is already set (so you can clear it).
- **Chips:** each complete filter or group shows as a chip tagged **Lanes**, joined by "and" / "or". A checkbox rule reads *PCI in scope: Yes*, and a multi-select rule *Pricing regions: EMEA, APAC* (with **is not**, *Pricing regions: not EMEA* for one value and *Pricing regions: none of EMEA, APAC* for several, because the rule keeps lanes holding none of them), listing its values like the card chips. Dismissing a chip removes that filter or group. The **Lane filters** button shows how many rules are active; the Filters badge and **Clear all** count all lane rules together as one filter.
- **Lanes with no matching cards** stay visible by default. To hide them, turn on **Hide lanes with no matching cards** at the bottom of the lane filter rules (1.3+). It takes effect only while a card filter or a Show chip is active (otherwise it is grayed out but keeps its setting), hides every lane with no card that matches, and is not a rule: it does not count toward the **Lane filters** badge, and **Clear lane filters** leaves it on. The focused lane always shows. It travels in the URL as `f_hide_unmatched=1` and in saved filters.
- **Rules you can't use:** a shared link or saved filter can carry rules on fields only board admins can use (an admin-only swimlane field or **Contact email**). For members and viewers those rules are ignored, and the lane filter rules say so, for example "2 filters ignored: you cannot use these fields", both above and in the **Reads as** line. The rules stay in the link, so an admin opening it still gets them.
- **In focus mode** the rules still apply: see [Swimlane focus mode](swimlanes.md#swimlane-focus-mode). The focused lane always shows, even if it doesn't match.
- **When every lane is hidden,** the board says "No lanes match your lane filters." with a **Clear lane filters** button.
- **When a lane stops matching** because its values changed while you were working in it (you edited it, your keyboard focus was in it, or its card is open in the detail panel), it hides at once and a notice says so, with **Edit lane filters** and a dismiss button. A lane a teammate changes elsewhere hides without a notice; the status count still updates.

Lane filters are saved with the rest of the filter state in your browser, in the URL (`f_lanes`), and in [saved filters](saved-filters.md).

#### Text operators and wildcards

<span class="vb-version" title="Added in 1.3">1.3+</span>

Text and URL swimlane fields, and the built-in **Lane name** and **Contact email**, offer five operators in a lane filter:

| Operator | Matches a lane when its value... |
|---|---|
| **is** / **is not** | equals the value you pick, exactly |
| **contains** | has your text anywhere inside it. `*` and `?` are ordinary characters here |
| **does not contain** | does not have your text inside it (the opposite of **contains**) |
| **matches wildcard** | has a part that matches your pattern, where `*` stands for any run of characters (including none) and `?` for exactly one character |

All of them ignore case and leading or trailing spaces. A **contains**, **does not contain**, or **matches wildcard** filter with a blank box is incomplete and is ignored.

With **matches wildcard** the pattern may match any part of the value, just as **contains** does, so a `*` at either end is unnecessary: `ethan` and `*ethan*` behave the same. A lone `*` matches any lane that has a value. There is no "starts with" or "ends with" yet.

| You type | Matches | Doesn't match |
|---|---|---|
| `e*ross` | Ethan Ross, Eve Gross | Ross Ethan |
| `j?n` | Jan, Jon, Jan Smith | Jean, Jn |
| `ethan` | Ethan Ross, Seth Ethan | Eth |
| `a*c` | abc, xxabbcxx | cba |

- **Email domains:** **Contact email** is matched on the whole stored address. Because a wildcard can match any part of it, `*@acme.com` also matches `pat@acme.com.example`; to narrow by domain, **contains** `@acme.com` is the simpler rule, with the same caveat.
- **A literal `*` or `?`:** use **contains**, where they are plain characters.
- **Lanes with no value** fail **matches wildcard** and **contains**, and pass **does not contain** (as they pass **is not**).
- Wildcard patterns are never treated as regular expressions, so no other character has a special meaning.

#### URL-serialized filter state

<span class="vb-version" title="Added in 1.1">1.1+</span>

Active filters are serialized into the page URL as query parameters, so filter combinations can be bookmarked and shared:

| Parameter | Filter |
|---|---|
| `?f_search=` | Search term |
| `?f_assignees=` | Comma-separated user IDs |
| `?f_labels=` | Comma-separated label IDs |
| `?f_priorities=` | Comma-separated priority values (e.g. `high,urgent`) |
| `?f_due=` | Due-date filter value (`overdue`, `today`, `this_week`, `none`) |
| `?f_due_from=` / `?f_due_to=` | Due date **Custom range** (1.3+): inclusive `YYYY-MM-DD` bounds, either may be omitted. Picking a `f_due` preset clears them |
| `?f_lanes=` | [Lane filters](#lane-filters) (1.3+): `1.` followed by compact JSON. A malformed value is ignored |
| `?f_sub=` | [Sub-column](sub-columns.md#filtering-by-sub-column-and-track-state) (1.3+): comma-separated sub-column IDs. Anything that is not a whole number is ignored |
| `?f_tracks=` | [Track state](sub-columns.md#filtering-by-sub-column-and-track-state) (1.3+): comma-separated `done`, `open`, `not_applicable`. Other values are ignored |
| `?f_parent=` | [Parent card](child-cards.md#children-tab-parent-side) (1.3+): a parent card id, `any` or `none`. A malformed value is ignored |
| `?f_parent_lane=` | Parent lane (1.3+): a lane id on a parent board. A malformed value is ignored |
| `?f_join=or` | Match any (1.3+): the card filters join with **Or**. Alongside other `f_*` parameters it applies to the filters in the URL, and without `f_join` those join with **And**. On its own it applies **Or** to the filters kept in your browser and never replaces them |
| `?f_label_join=or` | [Labels: any](#labels-all-or-any) (1.3+): the checked labels match **Any** instead of **All**. Written only while labels are checked |
| `?f_hide_unmatched=1` | [Hide lanes with no matching cards](#lane-filters) (1.3+); any other value reads as off |

Custom field, Planned and Entry requirement filters do not travel in the URL. A link that carries only `f_sub` or `f_tracks` (and possibly `f_join`) matching what your browser already holds, including the And or Or choice, is treated as a reload: your own custom field, Planned and Entry requirement filters can stay applied on it.

The filter state is restored from the URL on page load and persists across reloads. Share the URL with any board member to hand off a pre-filtered view.

### Saved filters

Save the current filter combination under a name and restore it later in one click. Saved filters are stored server-side, so they persist across devices and browsers.

**Saving a filter:**

1. Set your desired filters in the filter bar.
2. Click the **Saved** dropdown (to the right of the filter controls).
3. Click **Save current filters**, enter a name, and confirm.

**Loading a saved filter:** saved filters appear as one-click **tab pills** above the filter bar. Click any pill to apply that preset immediately, with no dropdown. The active pill is highlighted. Open the **Saved** dropdown to manage presets (save, rename, delete).

**Deleting a saved filter:** hover over a saved filter in the dropdown to reveal the delete icon. Click it to remove the filter permanently.

Saved filters are private to each user; other board members cannot see or modify yours. Any board member, including viewers, can create, load, and delete their own saved filters.

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/v1/boards/{id}/saved-filters/` | List saved filters for the current user |
| `POST` | `/api/v1/boards/{id}/saved-filters/` | Save a new filter preset |
| `DELETE` | `/api/v1/boards/{id}/saved-filters/{filter_id}/` | Delete a saved filter |


### Match all or any

<span class="vb-version" title="Added in 1.3">1.3+</span>

By default a card must match **every** active filter. Once two or more are active, the Filter panel's **Advanced** section shows **Match filters with: And / Or**. Pick **Or** to show cards that match **any** of them: "AE: Bob" or "SA: Glenda", not only cards with both.

- Each filter counts once: one custom field, Assignee, Label, Priority, Due date (a preset and a Custom range are one filter), Blocked, Planned, Entry requirements, Sub-column, Track state, Parent and Parent lane. Within one filter **Match** changes nothing: two checked labels need both unless the Label filter is set to **Any** (see [Labels: all or any](#labels-all-or-any)), and two checked assignees need either (a card has one assignee, so "all of" two people could never match).
- **Search and lane filters always narrow.** Search text keeps only cards that match it, and lane filter rules keep hiding lanes, whatever **Match** says.
- A custom-field filter set to an operator or a dimension's Resolution, Unassigned or Stale shows in the toolbar as a summary button. Click it to open that filter's editor (the Filters sheet on a phone).
- While **Or** applies, the filter bar shows a **Matching any** chip first, so the board never looks like an ordinary all-filters view. Remove the chip (its **×**) to go back to **And**, or click the chip itself to open the Filter panel on the **And / Or** switch (it opens **Advanced** for you). With fewer than two filters the setting has no effect, and neither the switch nor the chip shows.
- **Clear all** resets it to **And**. It is kept with the board's filters in your browser and in saved filters, and travels in the page address as `?f_join=or` (**And**, the default, adds nothing). A saved filter from before 1.3 is **And**.

#### Labels: all or any

<span class="vb-version" title="Added in 1.3">1.3+</span>

On a board with two or more labels, the Label filter's editor in the Filter panel shows **Match labels: All / Any**, the same switch as **Match filters with**, within one filter; it applies once two or more labels are checked (until then it says "applies with 2+ labels"). **All** (the default) shows cards carrying every checked label; **Any** shows cards carrying at least one. While **Any** applies, the Label row reads **Any of** before the label names, and the filter bar shows an **Any of these labels** chip ahead of the label chips: select it to open the Label editor, or remove it to go back to **All**.

- It combines with **Match filters with**: Label (any of Bug, UI) **And** Priority urgent shows urgent cards with Bug or UI.
- **Clear all**, or removing the Label filter, resets it to **All**. It is kept in your browser and in saved filters, and travels in the page address as `?f_label_join=or` (**All**, the default, adds nothing). A saved filter from before it existed is **All**, so it returns the same cards as before.

## Grid overlays

<span class="vb-version" title="Added in 1.2">1.2+</span>

Pick an **Overlay** from the dropdown in the board toolbar's **View** menu, to shade each cell of the grid from a single number per cell. An overlay is a reading layer drawn *on top of* the grid, not a different view of it. The grid keeps its exact layout when an overlay is on: nothing moves, nothing is hidden, and drag-and-drop, card creation, and filtering all behave the same.

| Overlay | What it shows |
|---|---|
| **None** (default) | No overlay — the board renders unchanged |
| **Card count** | How many visible cards sit in each cell, relative to the busiest cell on the board |
| **Dwell time** (1.3+) | The median time the visible cards in each cell have been in their column, to show where work is stuck. See [Dwell time](#dwell-time) |

The choice is remembered per board in `localStorage` under `board:{boardId}:grid-overlay`, so it survives a reload but never follows you to another board. A [board preset](#board-presets) also sets it. It is a personal reading preference available to every role, including viewers: turning an overlay on changes nothing for your teammates and writes nothing to the server.

### How a cell is shaded

Every overlay shades on the same four levels. By default they are measured against the largest value currently visible on the board; [Dwell time](#dwell-time) measures them against each column's stale threshold instead.

On the default scale:

- A cell whose value is zero is left completely untouched.
- When every cell with a value has the *same* value, the whole board is drawn at the quietest step, because a board where nothing stands out should not look alarming.

Neither applies to [Dwell time](#dwell-time), whose steps are measured against each column's stale threshold, so a value keeps its meaning whatever the other cells hold: a card that has just arrived reads `0.0d`, and equal values stay on the step they belong to.

Each step is encoded **three** ways, so the ordering never depends on telling colors apart:

1. **Tint** — a single-hue blue wash that deepens with the value. It is deliberately not a green→amber→red gradient: a busy cell is not a problem, and the board already uses amber and red for card aging and over-limit columns.
2. **A bar along the cell's bottom edge** — 1px, 2px, 3px, or 4px tall. Height, not hue.
3. **The value itself**, in a small tab at the cell's top-right corner, clear of the cards' words. While an overlay is on it replaces the usual card-count badge, so the corner never shows two different numbers.

Screen readers get the reading in words — for example "Card count: 4 cards, level 3 of 4" — and selecting an overlay is announced ("Overlay: Card count" / "Overlay off").

A legend floats in the bottom-right corner of the grid whenever an overlay is active. It names the overlay, describes it briefly, and lists each step with the range of values actually observed in it; a step no cell landed in shows `—`.

- When the active overlay has nothing to show, the legend says so instead of showing an empty ramp. If a filter is what left it with nothing to scale, it says that rather than claiming the board is empty.
- The legend is passive: it never intercepts a click, and it fades out while you drag.

Because the overlay reads the cards that are currently *visible*, narrowing the filter bar re-scales it and the labels switch to "matching cards", so the shading always agrees with what is on screen. Hidden columns and swimlanes are excluded from the scale, so a card parked out of sight cannot wash out every tint on the board.

### Dwell time

<span class="vb-version" title="Added in 1.3">1.3+</span>

The **Dwell time** overlay shows where work has stopped moving while you are looking at the board. Each cell shows the median of how long its visible cards have been in their current column, for example `4.0d`. It answers "where is the queue?" without opening a report, and it uses the median so that one forgotten card does not repaint a whole cell.

*(1.3+)* The steps are a share of each column's [stale threshold](board.md#column-stale-threshold), so a long stay in a slow stage does not look like the same stay in a fast one:

| Median in the cell, against the column's threshold | Tint and bottom bar |
|---|---|
| Under a quarter, or a column that never goes stale | None, just the value |
| A quarter to half | Lightest, 1px bar |
| Half to the threshold | 2px bar |
| At the threshold, up to twice it | 3px bar |
| Twice the threshold or more | Darkest, 4px bar |

A step includes its lower bound, and the step follows the number shown, so a cell reading `7.0d` in a 7-day column is always in the threshold step. The shade is one color that deepens, not a warning color: a long dwell is something to look at, not a verdict, and a column of waiting work can be doing its job.

What counts:

- **Time in the column, not in the cell.** Moving a card to another swimlane does not restart its time, and neither does reordering it. Moving it to another column does.
- **Archiving ends the time, and restoring starts it again.** Reopening a card out of a done column also starts it again.
- **Done columns and empty cells show nothing.** Time spent in a done column is not waiting. No shade there means no value, not "all clear".
- **Cards with no usable history are left out.** A card imported without history, or moved by a direct admin edit, has no measured time in its column. The legend counts them, for example "2 cards with no recorded time in this column left out", and a cell's screen-reader reading says so too: "median dwell 3.0 days, 2 of 3 cards measured". If no card on the board can be measured, the legend says there are no values yet.
- **Planned children show no dwell.** A child planned for a later parent column is left out of the median and counted as not measured; once released it is measured from its release, the same rule the analytics pages use.
- **One card is enough.** A cell with a single card shows that card's time. The overlay describes what is on screen, so it does not need the minimum sample a chart's percentile does.

The overlay is live and follows the filter bar. It updates when a card moves, on your screen or anyone else's, and it keeps counting while the board stays open: values refresh every few minutes, and at once when you return to the tab. With a filter on, each median covers only the cards that match.

Dwell time here is the same definition the rest of Visiban uses: see [Flow metric definitions](../architecture/decisions.md#flow-metric-definitions). This overlay shows *current* dwell, the cards still in the column. It has no date range, because it describes the board as it is now.

### Notes

- Overlays are **stackable with views, not a replacement for them** — Analytics is a tab, an overlay is a layer, and both can be on at once
- The **Card count** and **Dwell time** overlays are computed from the cards the board already loaded. They issue no extra requests and no per-cell queries
- Collapsed columns and collapsed swimlanes render their compact count stubs rather than full cells, so they carry no shading — but they still count toward the scale, so folding a lane never silently re-shades the rest of the board
- The cell being dragged over is never shaded, so the drop-target highlight stays unambiguous
- A cell's value fades while a keyboard user is on a control inside one of its cards, so it never covers the focus ring. Screen readers can still reach it

## Board presets

<span class="vb-version" title="Added in 1.3">1.3+</span>

A **preset** is a named way of reading a board: it sets the card density and the grid overlay together, so you can switch between them in one step. Applying a preset changes only how the board looks to you. It never changes cards, columns, or board settings, so it is always safe to try, and every apply can be undone.

Two presets ship with Visiban:

| Preset | What it sets |
|---|---|
| **Classic** | The board's own [card density](cards.md#card-density) and no overlay. There is no separate Classic look: the redesigned board is the board in 1.3, so the only visible difference between the two presets is density (Classic keeps the board's own, Default uses Standard). A board with no preset looks the same as Classic. |
| **Default** | Standard density and no overlay. |

Presets are built in; you cannot create or edit your own yet.

### Choosing a preset

Pick a preset from the **Preset** dropdown (bookmark icon) at the top of the board toolbar's **View** menu. Each option shows a one-line summary, and the board's default preset is labeled **Board default**. The trigger reads **Preset** when no preset is active and the preset's name when one is.

Choosing a preset saves its density as your [personal density override](cards.md#personal-density-override) and its overlay as your [overlay](#grid-overlays) choice for that board, and records which preset you chose, all in this browser. A notice confirms the change, for example **Applied “Default”**, with an **Undo** button that puts back your previous settings. The notice closes by itself after a few seconds (longer when a link applied the preset), and waits while your pointer or keyboard focus is on it. While it is showing, the **Preset** dropdown also offers **Undo**, so you can reach it from the keyboard.

You can also apply a preset from the [command palette](keyboard-shortcuts.md) (⌘K / Ctrl+K): type **Apply preset: Classic** or **Apply preset: Default**, or **Reset to preset: …** when the active preset is modified. These work exactly like the dropdown, including the Undo notice, in every view of the board (Board, Summary, History, Analytics and the Lens).

Choosing the preset that is already active, and unmodified, changes nothing and shows a short notice, **“Default” is already applied**, so you know the choice registered. A long preset name is shortened on the trigger; hover it to see the full name.

The trigger names a preset only when one is actually in use: one you chose, or the board's default preset. A density or overlay you set yourself is not shown as a preset even when its values match one.

### Modified and Reset

If you change the density or the overlay after choosing a preset, the trigger adds a **Modified** tag. Open the dropdown to see what differs from the preset, for example `Overlay: Card count (preset: No overlay)`, and choose **Reset to “Default”** to go back to it. Choosing the modified preset again does the same. Reset also shows a notice with **Undo**.

**Board Settings → Display** says when a preset set your density: the **Use my own density** toggle reads `Set by preset “Default” for your view only`, and turning it off returns you to the board default preset's density if the board has one that sets a density, otherwise to the board's own density; the toggle says which, and says the preset will show as Modified when that density differs. Turning the toggle on starts from the density you see now, so it never changes your view by itself. When the density comes from the board's default preset instead, the tab reads `Set by preset “Default”: your view shows standard density.`

### Sharing a preset link

While a preset is applied, the board's URL carries it, for example `?preset=default`, so you can share the link. Opening such a link applies that preset for you, replacing your own density and overlay choices on that board, and shows a notice, **Applied “Default” from the link**, whose **Undo** puts your previous choices back and removes `?preset=` from the URL. Once you modify the preset, `?preset=` is removed from the URL, because the link would no longer show what you see; reloading the page then keeps your changes. Reloading a page whose link names the preset you are already using changes nothing and shows no notice. An unknown preset name in a link is ignored.

### Board default preset

Board admins can choose a default preset in **Board Settings → Display → Board default preset**: **None**, **Classic**, or **Default**. Members who have not picked a preset on that board see the board default. Everyone else sees the read-only setting.

Which preset applies, highest first:

1. A `?preset=` link
2. Your own choices on this board: a preset you picked, your personal density override, or your overlay choice, each of which wins over the board default for that setting (the trigger then shows the board default as **Modified** where they differ)
3. The board's default preset
4. The board's own density setting, with no overlay

With no board default (the default for existing and new boards) and no link, the board uses its own card density with no overlay, the same as choosing **Classic**. Choosing the board default yourself clears your personal density and overlay choices for that board, so you follow the board default again if an admin changes it later, in an open tab as after a reload. A preset you chose that is not the board default stays yours when the board default changes. Each board keeps its own preset: moving to another board never carries one over.

## Views

The toolbar provides four views for the same board data:

| View | Description |
|---|---|
| **Board** | Default kanban grid with drag-and-drop |
| **Summary** | Table of swimlanes with card counts, stage distribution, and cards finished in the last 7 and 30 days |
| **Analytics** | Heatmap of average dwell time per stage, outlier detection, stalled card list, CSV export |
| **History** | Chronological log of all card movements across the board, filterable by swimlane, column, assignee, and date range |

See [Analytics](analytics.md) for details on the Summary and Analytics views.

The active view is kept in the page address (`?view=`), so you can bookmark and share it. The browser's Back button skips view switches.

### History view

**Full history** shows a chronological log of all card movements across the entire board, newest first, paginated at 50 records per page. Open it with the **Full history** button at the bottom of the **Activity** drawer, the **Full history** item in the board header's **Board actions ⋮** menu, or <kbd>H</kbd>. Its address is still `/boards/<id>?view=history`, so older bookmarks and links keep working. While it is open, the tab row shows **History** after the tabs to mark where you are; **Board** or <kbd>Esc</kbd> takes you back. <span class="vb-version" title="Changed in 1.3">1.3+</span> Before 1.3, History was a tab of its own.

When a move left a stage with sub-columns open, or entered a stage past its first sub-column, the row adds a note after the destination, for example "· left 2 sub-columns early, entered at sub-column 2". The card's **Comments and history** tab shows the same note.

#### Filters

All filters are URL-synced and persist across page reloads.

| Filter | Description |
|---|---|
| **Swimlane** | Limit results to cards currently in a specific swimlane |
| **Column** | Limit results to movements whose destination was a specific column |
| **User** | Limit results to movements performed by a specific member ("moved by") |
| **Parent** | Limit results to movements of the children of one parent card. Set from a parent card's Children tab (**Work moved**); it is carried in the History URL as `?parent=<card id>` |
| **Moved after** | Lower bound date (inclusive) |
| **Moved before** | Upper bound date (inclusive) |

When no date range is specified, the full movement history is shown. There's no separate assignee filter; filter by swimlane or column to narrow the list instead.

#### Detail panel

Click any row to open a slide-in detail panel showing the full movement record: card title, from/to column, from/to swimlane, moved by, and any notes recorded at the time of the move.

The table is keyboard-friendly:

- The rows form a single <kbd>Tab</kbd> stop. Once focus is on the table (or nothing is focused), <kbd>↑</kbd> / <kbd>↓</kbd> move between rows, and <kbd>Enter</kbd> opens the detail panel for the focused row.
- Arrow keys leave the filter controls and the panel's buttons alone, and <kbd>Enter</kbd> only opens a row while that row has focus.
- <kbd>Esc</kbd> closes an open filter menu first, then the detail panel (focus returns to its row), and only then leaves the History view for the board.

#### Archive and restore events

Archive and restore events **are included** in the board History view by default, alongside column-to-column moves. The API supports narrowing this with `exclude_type=archived,unarchived`, but the board toolbar's History view doesn't expose a control for it. Use the API directly, or check the individual card's **Comments and history** tab, if you want moves only.

## Quick filters in the board toolbar

The board toolbar has three quick filters: **Overdue**, **Stale** and **Due soon**. **Stale** means past the stale threshold of the card's own column. They work with the Filters panel (both apply). You can turn on more than one (1.3+): **Overdue** and **Stale** together show every card that is overdue or stale. While any is on, the toolbar reads **Showing X of N** (X cards drawn, N cards on the board; a collapsed lane, and a column that is collapsed or hidden through **View**, still show their cards as squares or a count, so those cards are counted in X, while cards in a lane hidden through **View** or the lane filter are not) with **Clear**, which turns every quick filter off without changing the Filters panel. Quick filters travel in the page address (`?show=overdue`, or `?show=overdue,stale` for several; the browser may show the comma as `%2C`, and links with a single value keep working) but are not saved. Screen readers hear which quick filters are on when you change them, for example "Showing 9 of 114 cards, overdue or stale". As you scroll, each lane's band stays pinned under the column headers, so you can tell which lane the matching cards are in.
