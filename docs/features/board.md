# Lay out the board: grid and columns

<a id="board-cards"></a>

Pick a template in the **Create Board** modal, then drag cards between cells. This page covers the grid's layout and columns; [the other board pages](#find-the-rest-of-the-board-docs) cover the rest.

**Why it matters:** This is the core workspace for anyone who works a board day to day, from quick status checks to full admin control.

**The big picture:** the board is a grid. Columns are pipeline stages, swimlanes are the entities moving through them (customers, projects, epics), and each card sits in exactly one cell. Every move is logged to the audit trail.

**Vocabulary:** a **stage** is a column. A column's **Stage** tab holds its [sub-columns and tracks](sub-columns.md#sub-columns-and-tracks), and a stage split into sub-columns is a **gated stage**.

!!! note "Small screens"
    Visiban works on phones and tablets: navigation opens in a drawer from the header's menu button at every width, and below 640 px the board shows one column at a time (see [Phone layout](cards.md#phone-layout)). On a tablet, press and hold a card to drag it (see [Touch screens](cards.md#touch-screens)). Column/swimlane resizing is easiest with a pointer, so a desktop browser is still the best fit for heavy board editing. See [Navigation → Mobile behavior](navigation.md#the-navigation-drawer).

## Board creation

Pick a template in the **Create Board** modal. Ten are available (Sales Pipeline, Customer Support, Customer Success, Simple Kanban, Product Roadmap, Project Delivery, Content Production, Hiring & Recruiting, Legal & Compliance, and Infrastructure & DevOps), each with a tailored column layout. The modal also asks for the first swimlane, using the template's label (for example "Account" for Sales Pipeline).

Check **Set as my default board** to have the new board open when you log in.

No template fit? Select **Blank Board**. It creates no columns at all, so you build the layout yourself.

Templates apply once, at creation. Afterward you can rename, reorder, add, or remove columns freely. A template creates no cards, so it carries no card content such as [dimension plans](dimension-fields.md#dimension-plans-owner-next-action-target-date).

### Inline board rename

<span class="vb-version" title="Added in 1.1">1.1+</span>

Board admins can rename a board without opening the settings modal: choose **Board actions ⋮ → Rename board** in the board header, and the name turns into an inline edit field (selecting the name itself opens the board switcher). Press **Enter** to confirm, **Escape** to cancel. For everyone, the name itself is the board switcher button; members and viewers have no **Rename board** item.

**API:** `PATCH /api/v1/boards/{id}/` with `{ "name": "New name" }`

## Board layout

The board is a CSS grid with columns on the x-axis and swimlane rows on the y-axis. Each cell is a droppable zone identified as `cell:{column_id}:{swimlane_id}`.

- Column headers are sticky on horizontal scroll.
- Column headers stay visible when the board scrolls vertically, and the grid scrolls sideways inside its own box when the window is narrow.
- Columns share the board's width, and the header row, every swimlane and every collapsed swimlane use the same column grid, so columns line up in every row. Below 1240 px of board width, or once a column would get narrower than 160 px (on a board with many columns, or after one column is widened far past the rest), the grid scrolls sideways inside its own box; the page never scrolls sideways. A board nobody has resized splits its width equally; drag a column separator to resize the column to its left (its edge follows the pointer), and the column keeps that width relative to the others (a column dragged to twice the default width stays twice as wide as a default one at any window width). Column widths persist per board in localStorage.
- On a board wider than the window, each swimlane's header band stays pinned to the left edge while the grid scrolls sideways, so the lane name, its fields and its counts at the right stay in view.
- Each column header is a panel tinted with the column color: color dot, name (one line, truncated with an ellipsis when long; the full name is its tooltip), an add-card button, a thin WIP meter and one stats line. With no limit the line reads `2` and there is no meter; under a limit it reads `2/4` with the meter in the column color; at the limit `4/4` with a full meter; over the limit the figures turn to warning text with a full warning-colored meter. A weight budget adds `W 14/10` to the same line (`13/23 · W 45/81`). The word "over", the weight label and any entry-requirements text are not on the line: hover or focus the column name to read them in full in a tooltip, and screen readers hear the same detail as a sentence. For a board admin the tooltip ends with "Click to rename": clicking the name renames the column. When any column is split into sub-columns the header row is 56px tall, otherwise 36px, the same for every column.
- When enforcement is enabled, moves into a full column are blocked (`409` error); board admins (or the card's assignee, when enabled) can override with `?force=true` (soft) or are denied entirely under hard mode.

### Adding a card to a cell

An empty cell shows one quiet **+**; the whole cell is the add target. A populated cell's blank space below the cards is the add target too (see below). On hover or keyboard focus it gains a dashed edge and the label **Add card**. A lane is as tall as its tallest cell, so one tall cell does not stretch the cards in the others.

- Click anywhere in the cell, or press **Tab** to focus it then **Enter**/**Space**, to open the inline new-card input.
- In a populated cell, the **+ Add card** button fills the blank space below the cards, so clicking anywhere in that space adds a card. On hover or keyboard focus it shows a dashed edge and the label **Add card**, and it is hidden during a card drag (keyboard focus on it is kept). The **+** button in a column header adds to that column: on a board with one visible swimlane it opens the new-card input directly; with several it opens an **Add card to which swimlane?** menu listing every visible swimlane in board order (swimlanes you hid or a lane filter removed are not offered), and picking one opens the input in that swimlane's cell. A collapsed swimlane is listed as "(collapsed)" and is expanded when you pick it. Escape closes the menu and returns focus to the **+**.
- Double-click and right-click on a cell still work for power users. A right-click **on a card** opens that card's [actions menu](cards.md#card-actions-menu) instead; right-click the empty space in the cell to add a card.

Card creation requires the column's *Allow card creation* setting and at least the Member role.

### Board toolbar layout

<span class="vb-version" title="Changed in 1.3">1.3+</span> The board page has two rows of chrome, grouped by scope.

**The board header** (the top bar) holds what acts on this board for everyone. After the **Boards /** crumb (hidden below 900px) and the board name (select it to switch boards), the star and the health status come:

- **Live**, the connection status: a dot and the word "Live", louder when the connection is not healthy
- **Activity**, which opens the Activity drawer (<kbd>⌘\\</kbd> / <kbd>Ctrl+\\</kbd>); below 900px it shows only its icon
- **Board actions ⋮** (press <kbd>.</kbd> from anywhere on the board): **Rename board** (board admins; the name turns into a text field), **Board settings** (board admins, <kbd>⌘,</kbd>), **Export board** (when you are allowed to export, <kbd>⌘⇧E</kbd>), **Full history** (<kbd>H</kbd>) and **Keyboard shortcuts** (<kbd>?</kbd>). For a viewer the menu ends with "Rename and Board settings are for board admins."

The header never tucks away. On a phone, Live, Activity and the menu stay in the toolbar row after the tabs, as before.

**The board toolbar** holds what you see, then what you create: see [The board toolbar](#the-board-toolbar). On Summary, Analytics and Lens it holds the tabs and that tab's own controls.

**View menu:** a panel with the display controls, in order: **Preset**, card density, card layout (Expanded or Compact), each with a line saying what it changes, **Overlay** (the select reads its current value, "None" by default), **Collapse all** / **Expand all** for swimlanes, **Hide all** / **Show all** for columns, a **Show sub-columns** checkbox (only on a board with a gated stage), an **On the card** line naming the fields pinned to the card face with a **Change** link that opens Board settings on Card fields (board admins only), and **Show archived cards**. Press Escape to close an open picker first, then the panel. Screen readers announce the bulk lane and column items: "Collapsed all N lanes" / "Expanded all N lanes" and "Hid all N columns" / "Showed all N columns" ("1 lane", "1 column" in the singular, and no number when the count is not known).

**Board actions menu (⋮):** see the header list above. To replay the onboarding tour, use **Restart tour** in the keyboard shortcuts overlay or **Restart onboarding tour** in Settings. A small first-run dot marks the menu until you open it.

## Collapsed columns

Click the chevron at the left of a column header (it appears on hover and on keyboard focus) to collapse the column to a narrow vertical strip. On a touch screen, open the column's ⋮ menu and choose **Collapse column** instead. When collapsed:

- The column spans the full board height across all swimlanes.
- Each swimlane cell shows the card count for that specific swimlane.
- The column header continues to show the aggregate total across all swimlanes.
- On the [commitment point](flow-metrics.md#commitment-point) column, the start-gate glyph takes the place of the header's status mark (the over-limit or entry requirement mark), and still opens its explanation. The status is still named in the Expand control's tooltip and for screen readers.
- When a filter is active, any cell that contains matching cards pulses with a blue highlight and shows the match count, so hidden results are visible without expanding every column. With your operating system's "reduce motion" setting on, matching cells show a static highlight instead of pulsing.

## Columns

<a id="board-columns"></a>

Columns represent pipeline stages. Each column has:

- **Name** and **color** — a preset or a [custom color](#custom-colors)
- <a id="wip-limit"></a>**WIP limit** — maximum number of active cards allowed. The column header shows `count/limit` with a meter; when the limit is exceeded the figures turn to warning text, the meter turns warning-colored and the header tooltip says "Over WIP limit", so the over-limit state is visible at a distance. If the board has **Enforce WIP limits** enabled (Board settings → Rules & limits), moving a card into a column at or over its limit, creating a card in it, or restoring an archived card into it returns a `409` error — board admins (or the card's assignee, when enabled) can override with `?force=true`. Enforcement is **on by default** for newly created boards; existing boards are unchanged. See [Hard WIP enforcement](#hard-wip-enforcement) for a stricter mode. Optionally, the **Show at-limit WIP indicator** board setting (off by default) surfaces the *at*-limit case too — see [At-limit WIP indicator](#at-limit-wip-indicator) below.
- **Weight limit** — maximum total card weight (story points / effort) allowed. When the limit is exceeded (and the column is not also over WIP — that state wins) the count line adds `Weight weight/limit` in warning text. If the board has **Enforce weight limits** enabled (Board settings → Rules & limits), moving, creating, or restoring a card that would push the column over its budget — or raising a card's weight so that it would — returns a `409` error; board admins (or the card's assignee, when enabled) can override with `?force=true`. Lowering a card's weight is never blocked. Enforcement is **on by default** for newly created boards; existing boards are unchanged.
- **Allow card creation** — only columns with this enabled show the add-card input; useful for marking "done" columns as write-protected
- **Done column** — mark a column as the completion target for cycle-time and throughput metrics; multiple done columns are supported (e.g. "Done" and "Released")
- **Intake column note <span class="vb-version" title="Added in 1.3">1.3+</span>** — the board's first column that is not done is its intake column, where new work arrives. Its **Column settings › Completion** section shows a short note under the **Count as completed** checkbox: Analytics never names that column as the bottleneck, because a growing queue there is demand, not a hold-up. It still appears in cumulative flow, WIP, WIP age, dwell, and cycle-time. **More** explains why and links to [how the bottleneck is chosen](analytics.md#bottleneck). The role follows position: reordering columns, or adding a not-done column to the left of the intake column, moves it to the new first not-done column. **Add Column** tells you when the new column will take over the role.
- **Not named as the bottleneck checkbox <span class="vb-version" title="Added in 1.3">1.3+</span>** — on the intake column, **Column settings › Completion** also shows a checked, grayed-out **Not named as the bottleneck** checkbox in that note. It is informational and cannot be changed; it moves with the intake role.
- **Done column More <span class="vb-version" title="Added in 1.3">1.3+</span>** — a Done column's **Count as completed** checkbox has a **More** disclosure: completion feeds throughput, lead time, and cycle time, while dwell time and the heatmap skip that column.
- **Commitment point mark <span class="vb-version" title="Added in 1.3">1.3+</span>** — when the board has a [commitment point](flow-metrics.md#commitment-point), a thin blue bar runs down the gap just left of that column, beside its header and in every swimlane, so you can see where cycle time and age start. A board with no commitment point, or whose chosen column was deleted or marked done, shows no bar, and neither does a column you have hidden from your view. The column's header also shows a small start-gate glyph (a short line with a triangle pointing into the column) after its name, in the header's one line even when the column is collapsed. Select it, or Tab to it and press Enter or Space, for a short explanation: where cycle time and age start, how many cards are in progress at or past it ("No cards", "1 card" or "N cards"; archived cards and cards in done columns do not count, and your filters do not change it), that this counts where cards are now (a card that was moved back to an earlier column is not counted), and that changing it re-measures past cards. Board admins also see **Change in board settings**, which opens Rules & limits with the setting highlighted; everyone else sees the explanation only. Escape, Close or a click elsewhere closes it. On desktop, the toolbar's count ("N cards · N lanes") also ends with "· N in progress" (the same number) when a commitment point is set; it shows only while no quick filter is on, and text filters do not change it. Phones show no count yet (#2965). On a phone, the commitment column's chip in the column row shows the glyph and the bar, and while that column is the one showing, **Clock starts here** at the end of the line under the chips opens the same explanation as a sheet from the bottom.
- **Policy <span class="vb-version" title="Added in 1.3">1.3+</span>** — the column's entry criteria and definition of done, shown from a **Policy** button in its header (on a touch screen, the column's ⋮ menu, then **Column policy**). See [Column Policies](column-policies.md).

### Column stale threshold

<span class="vb-version" title="Added in 1.3">1.3+</span> A column can have its own number of days before its cards are stale, or never go stale. Its header shows a pill only then: **Stale 14d** (clock) or **Never stale** (crossed clock); a column on the board default shows nothing. On a narrow header the word goes first, then the number, and the icon stays. Select the pill to read what it means. Everyone gets **Show stale cards**, which turns the Stale chip on. Board admins also get **Change for** the column and **Edit all columns**; other members read that only board admins can change it. Hover the pill for a one-line summary, such as "Cards go stale after 14 days without movement (set on this column)". A card's hover note and the opened card's Status row use the same wording for board admins, for example "Stale after 14 days without movement (set on this column)". Everyone else sees the fact first, in whole days, such as "Stale: 14 days in Review", and finds the threshold and where it comes from behind **Why is this stale?** on the Status row. On a phone the pill shows the icon only, in the column's action row, with a 44 by 44 pixel touch target. Age counts from when a card entered its column, so moving it between swimlanes or sub-columns does not restart the clock.

A stale card still carries its **Stale** badge, and the opened card's **Status** line names the number of days it is measured against.

**Managing a column:**

- Drag a column header left or right to reorder it.
- Use the **`⋮` kebab** on its header. It appears when you hover over the header or move keyboard focus to it; on a touch device, which has no hover, it is always shown. The menu is headed by the column's color and name, and offers five items to board admins: **Rename**, **Column settings…**, **Insert column left**, **Insert column right** and **Delete column…**. Double-click the column name to rename directly. On a touch screen the menu also starts with **Column policy** and **Collapse column**. Members and viewers get one item, **Column details**, the same dialog with every value shown as text and nothing to edit.

    <a id="column-settings"></a>**Column settings** <span class="vb-version" title="Changed in 1.3">1.3+</span> is one dialog with a list of sections on the left. Each entry in the list shows the section's current value, and a section you changed says **Edited**:

    - **General:** name, color, and whether cards can be created in the column.
    - **Limits & aging:** WIP limit, weight limit and **Stale after** (the board default, a number of days, or **Never goes stale**).
    - **Entering this column:** **Guidance**, the entry criteria and whether the mover is shown them or asked to confirm them, marked **Not enforced**, and a read-only summary of the column's entry requirements with a link to **Board settings › Rules**.
    - **Completion:** **Count as completed** and the **Definition of done**. Changing Count as completed recalculates past cycle time, lead time, throughput and the flow chart.
    - **Stage:** sub-columns, tracks and swimlane exceptions. Stage saves with the rest of the dialog in one **Save**; see [Stage settings](sub-columns.md#stage-settings).

    **Save** saves General, Limits & aging, Entering and Completion together, as one change. Closing with unsaved changes (Escape, clicking outside, **Close**, **Cancel** or the Board settings link) asks **Discard unsaved changes?**, with **Keep editing** selected. If someone else changes the column while you edit, the dialog says **This column changed elsewhere**: sections you haven't touched show the new values, and your edits are kept. On a phone the dialog fills the screen and shows the list of sections first, then one section at a time. See [Stale card thresholds](board-settings.md#stale-card-thresholds).
- The kebab is the keyboard-accessible path; mouse users can also drag a column onto the trash zone (see *Column trash zone* below) for the same delete confirmation.

For the Overdue, Stale and Due soon Show chips and the Blocked only button, see [Show chips](cards.md#show-chips).

### Adding columns and swimlanes

The separators between columns and between swimlane rows are interactive insertion handles:

- **Column separators** (vertical, between columns): hover to see a centered **+**; click to insert a new column to the right; drag left/right to resize the column to its left. A drag sets the column's share of the board's width, so the header and every swimlane row move together.
- **Row separators** (horizontal, between swimlane rows): hover to see a **+** at each column's center; click to insert a new swimlane below; drag up/down to resize the swimlane above.

Both handle types highlight in blue when hovered and the "+" affordance is visible across the full extent of the separator: the column highlight extends through every row separator, and the row highlight extends across the full board width.

Separators are mouse-only, so admins also have keyboard-reachable ways to add a column or a swimlane.

To add a column:

- **+ Column** button at the end of the board toolbar: it appends a column at the end. When the toolbar runs short it shows only its **+**; hover or focus it to see its name.
- **Insert column left / Insert column right** in a column's `⋮` kebab menu insert a column on that side of it.

To add a swimlane (once the board has one; an empty board shows **+ Add swimlane** in its empty state):

- **+ Add swimlane** below the last swimlane appends one at the end.
- **Add swimlane above… / Add swimlane below…** in a swimlane's `⋮` menu insert one on that side of it.

### Swimlane actions

Every swimlane band has a `⋮` menu, for every role. It always offers **Focus lane** (**Exit focus** while the lane is focused) and **Copy link**, which copies the `?focus=` lane link (it opens the board focused on that lane). Board admins also get **Edit swimlane…**, **Change field order…** and **Add swimlane above… / below…**. The **Focus** and **Copy link** buttons beside the lane name appear when you hover the band or move keyboard focus anywhere inside it, and are always shown on a touch screen.

The far-left separator (before the first board column) follows the same design. There is no swimlane sidebar to resize, so it only inserts a column at the first position on click.

### Column trash zone

Dragging a column reorders it. Deleting by drag needs ⌥ (Alt); the column kebab menu (`⋮`) is the keyboard-accessible alternative.

Dragging a column shows a **Hold ⌥ to delete** hint on the drag overlay.

- Hold ⌥ (Alt) to reveal a red **Delete** drop target at the right edge of the board; the hint flips to **Drop on trash to delete**. Release ⌥ to hide it again.
- Dropping a column there opens the same confirmation as the kebab's `Delete column…` action: type the column name to confirm if it holds cards, or delete an empty column with a single click. If the column is the last stage tracking a field that some swimlanes mark "not applicable", and a Block or Hard entry requirement on another stage needs that field done, the confirmation names those swimlanes and stages: deleting the column removes the marks, so the requirements apply there.

### Hard WIP enforcement

By default, WIP limit enforcement is "soft": board admins can bypass a full column by appending `?force=true` to the request. The **Hard mode (no admin override)** board setting removes this override entirely. When enabled:

- Moving a card into a column at or over its WIP limit, creating a card in it, and restoring an archived card into it are blocked for **all roles**, including board admins and site admins.
- The `?force=true` query parameter is ignored. There is no bypass.
- The API returns a `409` error with `code: "wip_hard_blocked"`.
- The toast indicator uses a blocked icon instead of a warning icon to distinguish hard blocks from soft blocks.

Hard enforcement is **off by default**. Enable it in **Board settings → Rules & limits → Enforce WIP limits → Hard mode (no admin override)**. Toggling it on requires an inline confirmation step because the change takes effect immediately and applies board-wide.

!!! tip
    Hard WIP enforcement is useful for teams that treat WIP limits as a strict policy rather than a guideline. To unblock a column, move a card out of it or ask an admin to raise the WIP limit.

**Where limits are checked:** WIP and weight limits, soft or hard, are checked whenever a card is moved into a column, created in it, or restored into it from the archive, and weight limits also when a card's weight is raised. The same paths also check a swimlane's own limits; see [Swimlane limits](swimlanes.md#swimlane-limits).

- [Board import](export-import.md#import) is the one exception: it restores a board as it was exported, so an imported column can start out over its limit.
- When a new card or a restore is refused, the add-card field or the **Archived** tab of the Activity drawer says which limit was reached, and the card stays where it was.
- When a weight increase is refused, the card detail shows the reason under the weight control and the weight reverts.

See [Field Enforcement](../architecture/field-enforcement.md).

<a id="letting-a-cards-assignee-move-it-anyway-since-13"></a>

### Letting a card's assignee move it anyway

<span class="vb-version" title="Added in 1.3">1.3+</span>

By default only board admins can use **Move anyway** past a WIP or weight limit in Block mode. A board admin can turn on **Let a card's assignee move it anyway** (Board settings › Rules & limits › WIP & weight limits). The card's assignee can then move it past a Block limit too, with a reason, unless they assigned the card to themselves. Hard limits still stop everyone.

Every override is recorded in the card's history with who did it, on what basis (admin or assignee) and the reason. The reason is visible to everyone on the board. Turning the switch on or off, and changing any WIP or weight enforcement setting, is recorded too.

### At-limit WIP indicator

<span class="vb-version" title="Added in 1.2">1.2+</span>

The column header always shows `count/limit` and a full meter at the limit. The **Show at-limit WIP indicator** board setting (off by default, admin-only, in **Board settings → Rules & limits → Limit enforcement**) adds a cue to collapsed columns and does not change the expanded header:

- **Collapsed columns:** with the setting on, a collapsed column exactly at its limit shows its card count in stronger text with a small `=` after it, and its tooltip reads "Expand \"Name\" · At WIP limit (N/N)", and the collapsed button's accessible name also carries the limit state (at WIP limit, over WIP limit, or over weight limit). With the setting off, a collapsed column at its limit looks like any other.

This setting is purely ambient: it does not change limit enforcement, which is controlled independently by **Enforce WIP limits** / **Hard mode (no admin override)** above.

## Custom colors

<span class="vb-version" title="Added in 1.3">1.3+</span>

Columns, swimlanes, new card labels and a [group's shared labels](groups.md#group-shared-labels) keep their preset swatches and add a custom color control at the end of the row, a dashed circle with a plus. It opens a panel with a saturation square, a hue slider and hex and R, G, B fields.

- **Nothing changes until you choose Apply.** The preview in the panel shows your draft; the row and the board do not. Cancel, Escape, clicking elsewhere or tabbing away discards the draft. Whatever you typed in the dialog or card behind it stays as it was: a first click on the area outside closes only the panel, and a second click there closes the dialog or card. The exception is clicking another card on the board, which replaces the open card straight away, so a label name you were typing in it is gone.
- **On this board:** in the column and swimlane dialogs the panel also lists colors already used by this board's columns, swimlanes and labels under **On this board**; choosing one applies it.
- **Hex takes 3 or 6 digits** (`#ABC` is saved as `#AABBCC`). **R, G and B go from 0 to 255.** Apply stays unavailable and a message explains why until the values are valid.
- **When you apply a custom color, it fills the control**, so you can see it and change it later. A value that matches a preset selects that preset instead.
- **In the new-label row on a card**, once the label has a name, the button reads **Create label** and applying creates the label in that color, as clicking a preset swatch does.
- **From the keyboard:** Tab to the control and press Enter or Space to open it; focus starts on the square. Arrow keys move the square and the hue slider. Tab reaches the fields and buttons in order, and Enter in any field or slider applies.

## Board states

- **Loading:** a skeleton of column headers, a lane band and cards, announced to screen readers as "Loading board".
- **No cards yet:** the column headers stay, and below them a panel says "No cards yet" with **Add a card** for people who can add cards and **Import cards** for people who can create boards in the board's group. **Import cards** opens the group's import dialog, which imports a file as a new board in that group. The sentence leaves out what you can't do: "Add the first card to Prospect, or import cards from a file." when you can do both.
- **Filters or a Show chip match nothing:** on a desktop each swimlane shrinks to its band, reading **No matching cards** (on a phone each lane's empty note reads **No matching cards in** the column name while a filter is active, and the line below sits above the lanes), and below the lanes a line names the cause: the chip ("No cards are due soon", "No cards are overdue", "No cards are stale") when the chip alone empties the board, or "No cards match the active filters" otherwise. **Show all cards** clears the card filters, the selected saved filter and the Show chip; it keeps your lane filters, including **Hide lanes with no matching cards**. With **Hide lanes with no matching cards** on, the bands are hidden and only the line shows. This never shows on an empty board, which shows only "No cards yet" (unless lane filters hide every lane; then "No lanes match your lane filters" takes precedence), or when lane filters, together with **Hide lanes with no matching cards**, hide every lane while some card matches, which shows "No lanes match your lane filters" with **Clear lane filters**. When no card matches, the line and **Show all cards** show instead.
- **Offline:** while the live connection is down, the banner reads "Offline. Reconnecting. Moves are paused until the board is live again." and the connection status in the toolbar reads **Offline**. Moves are paused so a move never lands on a board that other people changed meanwhile: you cannot drag cards, columns or lanes, and **Move to…** (card menu, ⌘K and bulk toolbar) and **Move** (card details and the card peek) are disabled with "Moves are paused while the board is offline" written beside them. Everything else still works. If reconnecting gives up, the banner reads "Offline. Live updates are off and moves are paused. Reload the page to reconnect."
- **Dragging:** the card you drag tilts and casts a deep shadow (no tilt or lift with reduced motion), and its place in the cell stays dimmed. The cell under it gets a blue dashed edge, and a dashed placeholder after the last card shows where it will land; a cell that would put a column or lane over its limit turns amber instead and names the limit.
- **Load error:** "The board didn't load." with **Try again**, which fetches the board again without reloading the page.
- **Keyboard:** every way of moving a card by dragging has a keyboard equivalent. Focus a card (<kbd>Tab</kbd>, then the arrow keys to go card to card, [1.3+](keyboard-shortcuts.md#move-between-cards)) and press <kbd>V</kbd> to open **Move to…** directly, or <kbd>Menu</kbd> or <kbd>Shift+F10</kbd> and choose **Move to…**: **Move earlier in this cell** and **Move later in this cell** reorder the card one place among the cards shown in its cell (each appears only when there is a card that way), and the columns below them move it to another column. To change swimlane, open the card and use **Move** in its details. Select several cards with the checkbox on each card and use **Move to…** in the bulk toolbar, which moves them to a column. In a column split into sub-columns, **Move to…** lists each sub-column ("Discovery: Ready") and adds **Move on to** and **Move back to** steps; see [Sub-columns and tracks](sub-columns.md#sub-columns-and-tracks).
- **View only:** people who cannot edit the board (viewers and collaborators) see a line saying they can open cards and filter but not move or edit them.

## Real-time indicator

The board header shows a **ConnectionStatus** indicator, just before **Activity** (on a phone, in the toolbar row):

- **Healthy** — quiet: a small dot with the word "Live" (on a phone, a healthy connection shows nothing)
- **Degraded or lost** — prominent: an amber pill for reconnecting/stale, a red pill for failed

Board state updates automatically when other users move cards or make changes. See [Real-time Updates](realtime.md).

## Activity drawer

<span class="vb-version" title="Added in 1.1">1.1+</span>

A right-hand panel that streams the most recent board events — card moves, creations, and membership changes — as they happen. Open and close it with **⌘\\** (Ctrl+\\ on Linux/Windows) or the **Activity** button in the board header.

<span class="vb-version" title="Added in 1.3">1.3+</span>

The first time you open the drawer on a board, the **Recent** tab loads the board's saved card moves and creations from the last 7 days, newest first, and then adds new board events as they happen. Until then the tab shows "Loading activity…". If the load fails, a "Couldn't load earlier activity" line with a **Retry** button appears above any live events, and **Retry** loads it again. "No activity yet" means the board has no moves or creations in the last 7 days and nothing has happened since you opened it. Membership changes appear only as they happen, and archiving and unarchiving are not listed (the **Archived** tab and the **History** view show them). The drawer holds the 100 most recent rows. When a busy board has more than that and the window you're viewing reaches back past the oldest one, a note under the list says so; the **History** view has the full record.

The drawer has two tabs: **Recent** (the recent board events described here) and **Archived** (the board's archived cards, with **Unarchive**; see [Card archiving](card-archiving.md#viewing-archived-cards)). Press <kbd>Y</kbd> or choose **Show archived cards** in the **View** menu to open the drawer straight on the Archived tab. The drawer and the card detail sheet are never open together: opening one closes the other.

Each Recent row shows the actor's avatar, the card title, what happened beneath it (for a move, "Qualified to Discovery"; "Created" for a new card) and the time on the right. Membership events show the person's name with "joined the board" or "was removed from the board".

The **Filter** button beside the tabs opens a small panel with two choices. Select a choice with the mouse or with <kbd>Tab</kbd> and <kbd>Enter</kbd>; <kbd>Escape</kbd> closes the panel and returns focus to the button (a second <kbd>Escape</kbd> closes the drawer):

- **Kind**: *All*, *Moves* (includes creations), *Members*
- **Window**: *1h*, *24h*, *7d*. It defaults to **24h** so the drawer stays focused on today's activity rather than all history. Widen to **7d** to scan back through the week, or narrow to **1h** for what's happened in the last hour. If nothing happened in the last 24 hours but something did in the last 7 days, the drawer opens on **7d** instead and says "Nothing in the last 24 hours. Showing the last 7 days." It does this once, when the saved activity loads, and never after you pick a window yourself (picking *24h* keeps *24h*). When the window you picked is what empties the list, the drawer says so ("No activity in the last 24 hours") and offers **Show the last 7 days**.

While either choice differs from its default (*All* and *24h*), the button is highlighted and shows how many are active, so a filtered feed is never mistaken for a quiet board.

The drawer is a live summary, not the canonical audit trail. For the full ordered history with no window filter, click **Full history** at the bottom of the drawer (also reachable from any card's **Comments and history** tab — see [Card History](card-history.md)).

## Card sections

!!! info "Since 1.3"

A board admin chooses which card sections the board uses in **Board settings → Cards**.
Turning a section off hides it on the card face, the card summary and the opened card. It
never deletes what is already saved: the API still returns and accepts every value, the
export carries them, and notifications and lane health are unchanged.

| Section | Off means |
|---|---|
| Priority | No priority chip and no priority in the summary or the card's About. |
| Due date | No due date on the face, the summary or the card's first screen. **Overdue** and **Due soon** still show (without the date) and still come from the stored date, and due-soon emails still send. |
| Weight | No weight anywhere. |
| Checklist | No checklist count or section. Entry requirements and confirm-on-entry checklists keep working. |
| Child cards | Not a separate switch: the row links to the board's **Child cards** setting in Rules & limits, which keeps its own turn-off rules. |
| Relations | No Relations section. A card blocked by another card still shows **Blocked**, on the card face and in the opened card's key facts. |
| Pull / merge requests | No reference on the face or in the card. |
| Dimensions | No dimension chips or section. Refused while an entry requirement needs a dimension to be done, or while a stage tracks a dimension; change the requirement or remove the stage tracks first. While it is off, a new entry requirement that a dimension is satisfied and a new stage track are refused too, and an imported board (or a board made from a template) that has either comes in with Dimensions turned back on. |

**Start from a setup** sets several switches at once: *Dates and checklist* (due date and
checklist), *Everything* (all on) or *Minimal* (due date only). A setup is only a shortcut and
is not saved; changing any switch afterward shows *Custom*. When a section is off and cards
still hold values in it, the row says how many. The board's quick search still matches hidden
values, but the filters stop offering a hidden section (Priority, Due date, a dimension); a filter already applied on one, or loaded from a saved filter, still shows so it can be removed. Each change is recorded in the board's setting history. Only board admins can change
the switches; everyone else sees which sections are shown or hidden.

The public share page follows the same switches: a section that is off is not drawn there
either (the priority stripe, the due date, the checklist count and the weight).

### Turning weight off on a board with weight limits

If a column or swimlane on the board limits work by weight, turning **Weight** off would
leave those limits refusing moves by a number nobody can see. So when a board admin turns
Weight off while any weight limit is enforced, a choice opens under the switch,
**This board limits work by weight**, with three answers:

- **Switch these limits to card counts.** Weight enforcement turns off and every weight limit
  is kept, unused. Each column or swimlane whose weight limit was enforced and that has no
  WIP limit gets one:
  the weight limit divided by the average weight of the open cards it counts, rounded up
  (cards with weight 0 are left out; a swimlane counts the columns its limits count). With no
  weighted card there, the board's average is used, and with none on the board, one card per
  weight point. A WIP limit that is already set is kept as it is. This covers swimlanes that
  chose their own **When the row is full** rule too: their weight limit stops applying, and
  their WIP rule stays.

  The switch never changes how WIP limits are enforced, and the choice says what that means
  for each limit before you pick it:

  - **WIP limits off.** On a board with **Enforce WIP limits** and hard WIP limits both off,
    a column's card count (or that of a swimlane following the board settings) is
    informational: nothing refuses a move by it. The choice marks it "not enforced while WIP
    limits are off", and after the switch the status line says the limits now have card
    counts but nothing enforces them. A swimlane with its own **When the row is full** rule
    enforces its card count whatever the board setting is.
  - **Hard WIP limits.** On a board with hard WIP limits on, or for a swimlane whose own
    rule is hard, the card count is a hard limit: even an admin cannot override it, while a
    weight limit can be overridden. The choice marks it "hard: an admin cannot override it",
    and the status line says so too.
- **Remove these limits.** The enforced weight limits are deleted. This cannot be undone.
  Other limits are unchanged.
- **Keep weight on** (or Escape). Nothing changes.

Both answers act only on the weight limits that were enforced. On a board with **Enforce
weight limits** already off, a column's weight limit (or that of a swimlane following the
board settings) is informational: only swimlanes with their own **When the row is full**
rule enforce one, so only they are switched or removed, and the other weight limits stay
as they were.

Card weights are kept either way. After a switch to card counts, turning **Weight** back on
asks **Restore the N weight limits?**: **Restore** puts weight enforcement back the way it
was before the switch and the kept weight limits that were enforced apply again. The
card-count limits the switch set stay: a restore brings back only the weight limits and how
they were enforced, so it never overwrites a card-count limit you have changed since; change
them in column and swimlane settings. If
**Enforce weight limits** was off before the switch, it stays off, and only the swimlanes
with their own rule enforce their weight limit again. **Keep card counts** just shows weight
again. Turning **Enforce weight limits** on in **Rules & limits** also ends the switch: every
weight limit applies, and the Weight section is turned back on in the same change, so no
enforced limit is hidden. A board whose weight enforcement was simply off, rather than
switched, is never offered a restore.

A JSON [export](export-import.md#board-settings-in-a-json-export) carries the switch, so an imported board keeps its weight
limits switched to card counts and can still restore them.

Each outcome is one change, recorded in the board's setting history with every limit it set
or removed. Only board admins can choose; the API is
[`/boards/{id}/weight-limits/`](../api/boards.md).

## Find the rest of the board docs

Each link opens that topic's section on its own page.

**[Swimlanes and the dimension matrix](swimlanes.md):**

- <a id="swimlanes"></a>[Swimlanes](swimlanes.md#swimlanes)
- <a id="sort-swimlanes"></a>[Sort swimlanes](swimlanes.md#sort-swimlanes)
- <a id="swimlane-limits"></a>[Swimlane limits](swimlanes.md#swimlane-limits)
- <a id="swimlane-default-team"></a>[Swimlane default team](swimlanes.md#swimlane-default-team)
- <a id="swimlane-rollup"></a>[Swimlane rollup](swimlanes.md#swimlane-rollup)
- <a id="swimlane-focus-mode"></a>[Swimlane focus mode](swimlanes.md#swimlane-focus-mode)
- <a id="dimension-matrix"></a>[Dimension matrix](swimlanes.md#dimension-matrix)

**[Child cards](child-cards.md):**

- <a id="child-cards-setting"></a>[Child cards setting](child-cards.md#child-cards-setting)
- <a id="what-a-parent-card-is-called"></a>[What a parent card is called](child-cards.md#what-a-parent-card-is-called)
- <a id="parent-card-child-side"></a>[Parent card (child side)](child-cards.md#parent-card-child-side)
- <a id="default-child-board-and-add-child"></a>[Default child board and Add child](child-cards.md#default-child-board-and-add-child)
- <a id="planned-children"></a>[Planned children](child-cards.md#planned-children)
- <a id="children-tab-parent-side"></a>[Children tab (parent side)](child-cards.md#children-tab-parent-side)
- <a id="children-mode"></a>[Children mode](child-cards.md#children-mode)
- <a id="child-cards"></a>[Child cards setting](child-cards.md#child-cards)
- <a id="planned-child"></a>[Planned children](child-cards.md#planned-child)

**[Cards and drag](cards.md):**

- <a id="extension-sections-in-card-details"></a>[Extension sections in card details](cards.md#extension-sections-in-card-details)
- <a id="cards"></a>[Cards](cards.md#cards)
- <a id="card-density"></a>[Card density](cards.md#card-density)
- <a id="show-chips"></a>[Show chips](cards.md#show-chips)
- <a id="personal-density-override"></a>[Personal density override](cards.md#personal-density-override)
- <a id="card-peek-sheet"></a>[Card summary](cards.md#card-peek-sheet)
- <a id="card-detail-panel"></a>[Card detail panel](cards.md#card-detail-panel)
- <a id="card-peek"></a>[Card peek](cards.md#card-peek)
- <a id="drag-and-drop"></a>[Drag and drop](cards.md#drag-and-drop)
- <a id="touch-screens"></a>[Touch screens](cards.md#touch-screens)
- <a id="phone-layout"></a>[Phone layout](cards.md#phone-layout)
- <a id="board-panning"></a>[Board panning](cards.md#board-panning)
- <a id="bulk-card-operations"></a>[Bulk card operations](cards.md#bulk-card-operations)
- <a id="notifications"></a>[Notifications](cards.md#notifications)
- <a id="right-click-to-add"></a>[Right-click to add](cards.md#right-click-to-add)
- <a id="card-actions-menu"></a>[Card actions menu](cards.md#card-actions-menu)
- <a id="card-layout"></a>[Card layout](cards.md#card-layout)
- <a id="overdue"></a>[Overdue](cards.md#overdue)
- <a id="checklist"></a>[Checklist](cards.md#checklist)

**[Filtering, overlays, presets, and views](filtering.md):**

- <a id="filter-panel"></a>[Filter panel](filtering.md#filter-panel)
- <a id="filtering"></a>[Filtering](filtering.md#filtering)
- <a id="lane-filters"></a>[Lane filters](filtering.md#lane-filters)
- <a id="text-operators-and-wildcards"></a>[Text operators and wildcards](filtering.md#text-operators-and-wildcards)
- <a id="url-serialized-filter-state"></a>[URL-serialized filter state](filtering.md#url-serialized-filter-state)
- <a id="saved-filters"></a>[Saved filters](filtering.md#saved-filters)
- <a id="grid-overlays"></a>[Grid overlays](filtering.md#grid-overlays)
- <a id="how-a-cell-is-shaded"></a>[How a cell is shaded](filtering.md#how-a-cell-is-shaded)
- <a id="dwell-time"></a>[Dwell time](filtering.md#dwell-time)
- <a id="notes"></a>[Notes](filtering.md#notes)
- <a id="board-presets"></a>[Board presets](filtering.md#board-presets)
- <a id="choosing-a-preset"></a>[Choosing a preset](filtering.md#choosing-a-preset)
- <a id="modified-and-reset"></a>[Modified and Reset](filtering.md#modified-and-reset)
- <a id="sharing-a-preset-link"></a>[Sharing a preset link](filtering.md#sharing-a-preset-link)
- <a id="board-default-preset"></a>[Board default preset](filtering.md#board-default-preset)
- <a id="views"></a>[Views](filtering.md#views)
- <a id="history-view"></a>[History view](filtering.md#history-view)
- <a id="filters"></a>[Filters](filtering.md#filters)
- <a id="detail-panel"></a>[Detail panel](filtering.md#detail-panel)
- <a id="archive-and-restore-events"></a>[Archive and restore events](filtering.md#archive-and-restore-events)

**[Board settings and sharing](board-settings.md):**

- <a id="board-settings"></a>[Board settings](board-settings.md#board-settings)
- <a id="board-member-management"></a>[Board member management](board-settings.md#board-member-management)
- <a id="board-sharing"></a>[Board sharing](board-settings.md#board-sharing)
- <a id="how-fresh-the-public-view-is"></a>[How fresh the public view is](board-settings.md#how-fresh-the-public-view-is)
- <a id="enabling-a-share-link"></a>[Enabling a share link](board-settings.md#enabling-a-share-link)
- <a id="rotating-a-share-link"></a>[Rotating a share link](board-settings.md#rotating-a-share-link)
- <a id="when-a-share-link-ends-automatically"></a>[When a share link ends automatically](board-settings.md#when-a-share-link-ends-automatically)
- <a id="what-the-public-view-shows"></a>[What the public view shows](board-settings.md#what-the-public-view-shows)
- <a id="revoking-a-share-link"></a>[Revoking a share link](board-settings.md#revoking-a-share-link)
- <a id="rate-limiting"></a>[Rate limiting](board-settings.md#rate-limiting)
- <a id="api"></a>[API](board-settings.md#api)

**[Export and import](export-import.md):**

- <a id="export-import"></a>[Export & import](export-import.md#export-import)
- <a id="export"></a>[Export](export-import.md#export)
- <a id="export-audit-history"></a>[Export audit history](export-import.md#export-audit-history)
- <a id="board-settings-in-a-json-export-since-13"></a>[Board settings in a JSON export](export-import.md#board-settings-in-a-json-export)
- <a id="import"></a>[Import](export-import.md#import)
- <a id="choosing-what-to-import"></a>[Choosing what to import](export-import.md#choosing-what-to-import)
- <a id="dates-on-import"></a>[Dates on import](export-import.md#dates-on-import)

**[Sub-columns and tracks](sub-columns.md):**

- <a id="sub-columns-and-tracks-13"></a>[Sub-columns and tracks](sub-columns.md#sub-columns-and-tracks)
- <a id="filtering-by-sub-column-and-track-state"></a>[Filtering by sub-column and track state](sub-columns.md#filtering-by-sub-column-and-track-state)
- <a id="sub-columns-and-tracks"></a>[Sub-columns and tracks](sub-columns.md#sub-columns-and-tracks)
- <a id="stage-settings"></a>[Stage settings](sub-columns.md#stage-settings)

**[Keyboard shortcuts](keyboard-shortcuts.md):**

- <a id="keyboard-shortcuts"></a>[Drive the board from the keyboard](keyboard-shortcuts.md#keyboard-shortcuts)

## The board toolbar

On the Board tab the toolbar is one measured row: it gives way step by step (below) instead of wrapping. One row at 1280px and wider is the target once the lane controls and the Cards / Children / Matrix switch move into the Lanes and View menus; until then a wide window can still give way, or wrap past the last step. From left to right:

- **Board**, **Summary** and **Analytics** (and **Lens** when connected): the view tabs. While they are tucked away (below), **● Board ▾** sits in the same spot.
- **Overdue**, **Stale** and **Due soon** are quick filters with whole-board counts. Several can be on at once (1.3+); click a chip again to turn it off.
- **Filters**, which opens the [Filter panel](filtering.md#filter-panel), with a count while any filter is on.
- **Lanes (shared): Board order** opens the lane order. The label says who sees the order: *shared* means everyone on the board sees it; a personal sort reads **Lanes (only you)**. The menu opens with the same warning. **Go to lane** and **Collapse all** (or **Expand all**) follow it.
- **View**, which opens the View menu, then **Cards / Children / Matrix** when the board offers more than one.
- The count reads **N cards · L lanes · N in progress**, or **Showing X of N** while a quick filter is on, with **Clear** to turn the quick filter off. Clear does not touch the Filters panel.
- **+ Column** (board admins) appends a column.

**When the row runs short,** because the window is narrower or your system font is wider, the controls give way one step at a time, in this order, and come back in reverse as room returns:

1. The count shortens to **N cards** (point at it for the full text).
2. *(Reserved for the View button's child-board hint.)*
3. The quick filters show only their glyph and count (point at one for its name).
4. The view tabs take their own line above the row.
5. The count hides, and **+ Column** shows only its plus icon (point at it for "Add column").

**Filters**, **Lanes**, **View** and **Clear** never give way. Phones keep their own toolbar.

<a id="the-tabs-row-tucks-away-while-you-scroll"></a>

### The tabs row tucks away while you scroll <span class="vb-version" title="Added in 1.3">1.3+</span>

On a long board you rarely need the view tabs while you work through cards, so once you scroll more than about 120px down the board they fold into **● Board ▾**, in the same spot at the start of the toolbar row (if the tabs had their own line, that line folds away and gives the cards its height). They come back when you scroll to the top. Live, Activity and Board actions are in the header, which never folds.

![The board toolbar with the tabs row shown at the top of the board](images/board-tabs-expanded.png)

![The same board after scrolling down: the tabs are folded into Board ▾ at the start of the row](images/board-tabs-collapsed.png)

While the tabs are folded, the toolbar row starts with **● Board ▾**. The dot is the live connection indicator. Its menu holds:

- **Board** (<kbd>B</kbd>), **Summary** (<kbd>S</kbd>) and **Analytics** (<kbd>A</kbd>), with the current one checked;
- **Show board tabs**, which brings the row back until you next scroll to the top;
- a line with the connection state, for example "Live: connected".

![The open Board menu](images/board-tabs-menu.png)

The first time the row folds away in a browser session, **Board ▾** is outlined and a note under it reads "Board tabs moved here". Nothing is saved to your account, and there is no setting for it.

Only scrolling with a mouse wheel, trackpad, touch or the scrollbar folds or unfolds the row; moving focus with the keyboard never does. It also stays put while you drag a card, while a menu or dialog is open, or while keyboard focus is in the row (clicking a tab with the mouse does not hold it open). While the Activity drawer is open the row shows. Whenever the connection is not live (connecting, reconnecting, offline or stale) the row also shows, so the connection status stays in view; **Board ▾** and its dot only appear while the connection is live. <kbd>⌘\\</kbd> brings the row back before it opens the Activity drawer. <kbd>.</kbd> opens **Board actions ⋮** at once, since the header never folds. Switching boards or tabs, or reloading, shows the row again. Phones never fold it away. Because only those scroll inputs fold the row, keyboard-only navigation never does, and the tabs stay in the row.

## Column headers and sticky lane bands

Each column header is one line: the name, the card count and WIP limit, and the weight (for example `13/23 · W 45/81`). A warning sign marks a column over its limit, and a marker shows entry requirements. Hover the header, or tab to its name, to see the full name and every detail in a tooltip.

As you scroll down, the current lane's band stays pinned under the column headers until the next lane's band takes its place, so you always know which lane you are looking at. The band shows the lane name, the overdue and stale counts and any limit that is exceeded; **Details** opens the lane's fields, default team and totals under the band. Details starts closed, and a lane you leave open stays open the next time you load the board on the same device. A band field whose value is cut short (or whose name is hidden by the board's field-name setting) shows its full text when you hover it, tab to it or tap it.
