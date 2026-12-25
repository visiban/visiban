# Lay out the board: grid and columns

<a id="board-cards"></a>

Pick a template in the **Create Board** modal, then drag cards between cells. This page covers the grid's layout and columns; [the other board pages](#find-the-rest-of-the-board-docs) cover the rest.

**Why it matters:** This is the core workspace for anyone who works a board day to day, from quick status checks to full admin control.

**The big picture:** the board is a grid. Columns are the steps of a pipeline, swimlanes are the entities moving through them (customers, projects, epics), and each card sits in exactly one cell. Every move is logged to the audit trail.

**Vocabulary:** a column can be split into sub-columns, which makes it a **column with sub-columns**, and it can show **checks** on its cards. Both are set in **Column settings… › Sub-columns & checks**; see [Sub-columns and checks](sub-columns.md#sub-columns-and-tracks).

!!! note "Small screens"
    Visiban works on phones and tablets: navigation opens in a drawer from the header's menu button at every width, and below 600 px the board shows one column at a time (see [Phone layout](cards.md#phone-layout)). On a tablet, press and hold a card to drag it (see [Touch screens](cards.md#touch-screens)).

    Column/swimlane resizing is easiest with a pointer, so a desktop browser is still the best fit for heavy board editing. See [Navigation → Mobile behavior](navigation.md#the-navigation-drawer).

## Board creation

Pick a template in the **Create Board** modal. Ten are available (Sales Pipeline, Customer Support, Customer Success, Simple Kanban, Product Roadmap, Project Delivery, Content Production, Hiring & Recruiting, Legal & Compliance, and Infrastructure & DevOps), each with a tailored column layout. The modal also asks for the first swimlane, using the template's label (for example "Account" for Sales Pipeline).

Check **Set as my default board** to have the new board open when you log in, unless you signed in from a board link, which opens instead.

No template fit? Select **Blank Board**. It creates no columns at all, so you build the layout yourself.

Templates apply once, at creation. Afterward you can rename, reorder, add, or remove columns freely. A template creates no cards, so it carries no card content such as [check plans](dimension-fields.md#dimension-plans-owner-next-action-target-date).

### Inline board rename

<span class="vb-version" title="Added in 1.1">1.1+</span>

Board admins rename a board with **Board actions ⋮ → Rename board** in the board header; the name turns into an inline edit field (**Enter** confirms, **Escape** cancels). For everyone, selecting the name itself opens the board switcher; members and viewers have no **Rename board** item.

**API:** `PATCH /api/v1/boards/{id}/` with `{ "name": "New name" }`

## Board layout

The board is a CSS grid with columns on the x-axis and swimlane rows on the y-axis. Each cell is a droppable zone identified as `cell:{column_id}:{swimlane_id}`.

**Columns and scrolling:**

- Column headers are sticky on horizontal scroll and stay visible on vertical scroll. The header row and every swimlane (collapsed ones too) use the same column grid, so columns always line up.
- Columns share the board's width. Below 1240 px of board width, or once a column would get narrower than 160 px (many columns, or one widened far past the rest), the grid scrolls sideways inside its own box; the page never does.
- A board nobody has resized splits its width equally. Drag a column separator to resize the column to its left (its edge follows the pointer); it keeps that width relative to the others (twice the default stays twice as wide at any window width). Widths persist per board in localStorage.
- On a board wider than the window, each swimlane's header band stays pinned to the left edge, so the lane name, fields and counts stay in view.

**Column header:** a panel tinted with the column color: color dot, name (one line, truncated with an ellipsis; the full name is its tooltip), add-card button, thin WIP meter and one stats line.

| State | Stats line |
|---|---|
| No limit | `2`, no meter |
| Under the limit | `2/4`, meter in the column color |
| At the limit | `4/4`, full meter |
| Over the limit | Warning text and a full warning-colored meter |
| With a weight budget | `W 14/10` on the same line (`13/23 · W 45/81`) |

- The word "over", the weight label and entry-requirements text are not on the line: hover or focus the column name to read them in a tooltip (screen readers hear them as a sentence). For a board admin the tooltip ends with "Click to rename"; clicking the name renames the column.
- The header row is 56px tall when any column is split into sub-columns or shows a stale count ("3 stale cards", on its own line under the name), otherwise 36px, the same for every column.
- When enforcement is enabled, moves into a full column are blocked (`409` error); board admins (or the card's assignee, when enabled) can override with `?force=true` (soft), or are denied under hard mode.

### Adding a card to a cell

An empty cell shows one quiet **+**, and the whole cell is the add target; so is the blank space below the cards in a populated cell. On hover or keyboard focus it gains a dashed edge and the label **Add card**. A lane is as tall as its tallest cell, so one tall cell does not stretch the cards in the others.

- Click anywhere in the cell, or press **Tab** to focus it then **Enter**/**Space**, to open the inline new-card input.
- In a populated cell, the **+ Add card** button fills the blank space. It is hidden during a card drag (keyboard focus on it is kept).
- The **+** in a column header adds to that column. On a board with one visible swimlane it opens the input directly.
    - With several it opens an **Add card to which swimlane?** menu listing every visible swimlane in board order (hidden or filtered-out lanes are not offered).
    - Picking one opens the input in that swimlane's cell; a collapsed swimlane is listed as "(collapsed)" and expands.
    - Escape closes the menu and returns focus to the **+**.
- Double-click and right-click on an empty part of a cell also work. A right-click **on a card** opens its [actions menu](cards.md#card-actions-menu) instead.

Card creation requires the column's *Allow card creation* setting and at least the Member role.

### Board toolbar layout

<span class="vb-version" title="Changed in 1.3">1.3+</span> The board page has two rows of chrome, grouped by scope.

**The board header** (the top bar) holds what acts on this board for everyone, and never tucks away. After the **Boards /** crumb (hidden below 900px), the board name (select it to switch boards), the star and the health status come:

- **Live**, the connection status: a dot and the word "Live", louder when the connection is not healthy
- **Activity**, which opens the Activity drawer (<kbd>⌘\\</kbd> / <kbd>Ctrl+\\</kbd>); below 900px it shows only its icon
- **Board actions ⋮** (press <kbd>.</kbd> from anywhere on the board):

| Item | Who | Shortcut |
|---|---|---|
| **Rename board** (the name turns into a text field) | board admins | |
| **Add column…** <span class="vb-version" title="Added in 1.3">1.3+</span> (on the Board tab in Cards view) | board admins | |
| **Board settings** | board admins | <kbd>⌘,</kbd> |
| **Export board** | those allowed to export | <kbd>⌘⇧E</kbd> |
| **Full history** | | <kbd>H</kbd> |
| **Keyboard shortcuts** (not on a phone) | | <kbd>?</kbd> |

For a viewer the menu ends with "Rename and Board settings are for board admins."

**On a phone** (below 600px wide) a board page's header is two lines; from 600px up it is one row. Other pages keep their one-row header until 640px.

- **First line:** menu button, board name (select it to switch; a long name wraps to a second line and ends with "…", and the full name is read out and shown in the switcher), **Search** and **Board actions ⋮**.
- **Second line:** star, health status, **Live** (only its dot below 360 px), then **Notifications** and **Activity**.
- Your account (who you are signed in as, and **Sign out**) is in the navigation drawer, opened from the menu button, next to Settings.

Under the header, the phone toolbar is:

- The **Board | Summary | Analytics** tabs, equal width, so none is cut off.
- A row of labeled buttons, wrapping rather than scrolling sideways: **Filters** (with the number of active filters), **Lanes**, **View** (with the children badge when the board has children on other boards). Board admins add a column from **Board actions ⋮**.
- The quick filters (**Overdue**, **Stale**, **Due soon**), wrapping as needed, and under them the counts, for example "29 cards · 3 lanes · 12 in progress".

**Filters**, **Lanes** and **View** each open a bottom sheet titled like the button, with a **Close** button. Go to lane, Sort lanes by and Collapse all are in **Lanes** (before, they were a row of their own under the toolbar); Show as, density and the other display options are in **View** (before, they were reached through **Filters**); lane value filters are in **Filters**.

**The board toolbar** holds what you see: see [The board toolbar](#the-board-toolbar). On Summary, Analytics and Lens it holds the tabs and that tab's own controls.

**View menu**, in order:

1. <span class="vb-version" title="Added in 1.3">1.3+</span> **Show column rules** (everyone but board admins, who always see the rules). It appears only once a column has its own stale threshold, "never stale" or entry requirements (your saved choice is kept while hidden), shows on and locked while **Always show column rules** is on, and on a phone is also the first item in **Board actions** ⋮.
2. **Show as** (**Cards**, **Children** or **Matrix**, only when the board offers more than one; <kbd>M</kbd> cycles them), with a line saying what Children view shows. When filters are on, it also says which ones a view won't apply ("Won't apply: priority, quick filters."); they are still on when you return to Cards view.
3. **Preset**, card density and card layout (Expanded or Compact), the last two each with a line saying what it changes.
4. **Overlay** (the select reads its current value, "None" by default).
5. **Hide all** / **Show all** for columns, a **Show sub-columns** checkbox (only with a column that has sub-columns) and **Show archived cards**.
6. An **On the card** line naming the fields pinned to the card face, with a **Change** link to Board settings on Card fields (board admins only).

**Collapse all** / **Expand all** for swimlanes are in the Lanes menu. Escape closes an open picker first, then the panel. Screen readers announce the bulk items: "Collapsed all N lanes" / "Expanded all N lanes" and "Hid all N columns" / "Showed all N columns" ("1 lane", "1 column" in the singular; no number when the count is not known).

**Onboarding:**

- The tour's card step says how to move a card on your device: drag (mouse), press and hold then drag (touch), or **Move to…** from the card's ⋯ menu (phone).
- To replay the tour, use **Restart tour** in the keyboard shortcuts overlay or **Restart onboarding tour** in Settings. A small first-run dot marks **Board actions ⋮** until you open it.

**"Moved here" notes:** accounts created before 1.3 see two short-lived notes pointing to what moved off the old toolbar.

- One sits on **Board actions ⋮** and names Rename board, Board settings, Export board and Full history (board admins), or Export board and Full history (everyone else). On a later visit, once it is dismissed, one sits on **View** (Cards, Children and Matrix are under **Show as**, switched with <kbd>M</kbd>).
- At most one such message shows per visit (together with the first-meet tips), and none while the onboarding tour is running. A note never takes focus; <kbd>Esc</kbd>, **Got it** or opening its menu dismisses it.
- Each shows on at most two visits (the first, then one reminder), then is retired on your account for good. **Got it** or <kbd>Esc</kbd> retires it at once, across browsers and devices (the public demo writes nothing to the account, so the note returns on every page load).
- The visit count is per browser, so a second browser can show a note once more before the retire lands; reloading during the reminder visit hides it. New accounts never see them.

## Collapsed columns

Click the chevron at the left of a column header (it appears on hover and on keyboard focus) to collapse the column to a narrow vertical strip. On a touch screen, open the column's ⋮ menu and choose **Collapse column** instead. When collapsed:

- The column spans the full board height across all swimlanes.
- Each swimlane cell shows the card count for that specific swimlane.
- The column header continues to show the aggregate total across all swimlanes.
- On the [commitment point](flow-metrics.md#commitment-point) column, the start-gate glyph takes the place of the header's status mark (the over-limit or entry requirement mark), and still opens its explanation. The status is still named in the Expand control's tooltip and for screen readers.
- When a filter is active, any cell that contains matching cards pulses with a blue highlight and shows the match count, so hidden results are visible without expanding every column. With your operating system's "reduce motion" setting on, matching cells show a static highlight instead of pulsing.

## Columns

<a id="board-columns"></a>

Columns represent the steps of a pipeline. Each column has:

- **Name** and **color** — a preset or a [custom color](#custom-colors)
- <a id="wip-limit"></a>**WIP limit** — maximum number of active cards allowed. Leave it empty for no limit; a limit of `0` also means no limit and is saved as empty (since 1.3).
    - The column header shows `count/limit` with a meter; when the limit is exceeded the figures turn to warning text, the meter turns warning-colored and the header tooltip says "Over WIP limit", so the over-limit state is visible at a distance.
    - If the board has **Enforce WIP limits** enabled (Board settings → Rules & limits), moving a card into a column at or over its limit, creating a card in it, or restoring an archived card into it returns a `409` error. Board admins (or the card's assignee, when enabled) can override with `?force=true`.
    - Enforcement is **on by default** for newly created boards; existing boards are unchanged. See [Hard WIP enforcement](#hard-wip-enforcement) for a stricter mode.
    - Optionally, the **Show at-limit WIP indicator** board setting (off by default) surfaces the *at*-limit case too — see [At-limit WIP indicator](#at-limit-wip-indicator) below.
- **Weight limit** — maximum total card weight (story points / effort) allowed. When the limit is exceeded (and the column is not also over WIP — that state wins) the count line adds `Weight weight/limit` in warning text.
    - If the board has **Enforce weight limits** enabled (Board settings → Rules & limits), moving, creating, or restoring a card that would push the column over its budget — or raising a card's weight so that it would — returns a `409` error; board admins (or the card's assignee, when enabled) can override with `?force=true`.
    - Lowering a card's weight is never blocked.
    - Enforcement is **on by default** for newly created boards; existing boards are unchanged.
- **Allow card creation** — only columns with this enabled show the add-card input; useful for marking "done" columns as write-protected
- **Done column** — mark a column as the completion target for cycle-time and throughput metrics; multiple done columns are supported (e.g. "Done" and "Released")
- **Intake column note <span class="vb-version" title="Added in 1.3">1.3+</span>** — the board's first column that is not done is its intake column, where new work arrives. Its **Column settings › Completion** section shows a short note under the **Count as completed** checkbox:
    - Analytics never names that column as the bottleneck, because a growing queue there is demand, not a hold-up. It still appears in cumulative flow, WIP, WIP age, dwell, and cycle-time.
    - **More** explains why and links to [how the bottleneck is chosen](analytics.md#bottleneck).
    - The role follows position: reordering columns, or adding a not-done column to the left of the intake column, moves it to the new first not-done column. **Add Column** tells you when the new column will take over the role.
- **Not named as the bottleneck checkbox <span class="vb-version" title="Added in 1.3">1.3+</span>** — on the intake column, **Column settings › Completion** also shows a checked, grayed-out **Not named as the bottleneck** checkbox in that note. It is informational and cannot be changed; it moves with the intake role.
- **Done column More <span class="vb-version" title="Added in 1.3">1.3+</span>** — a Done column's **Count as completed** checkbox has a **More** disclosure: completion feeds throughput, lead time, and cycle time, while dwell time and the heatmap skip that column.
- **Commitment point mark <span class="vb-version" title="Added in 1.3">1.3+</span>** — when the board has a [commitment point](flow-metrics.md#commitment-point) (where cycle time and age start), a thin blue bar runs down the gap just left of that column, beside its header and in every swimlane.
    - No bar shows when there is no commitment point, when the chosen column was deleted or marked done, or for a column you have hidden from your view.
    - The header also shows a small start-gate glyph (a short line with a triangle pointing into the column) after the name, even when collapsed. Select it (or Tab to it and press Enter or Space) for an explanation: where cycle time and age start, how many cards are in progress at or past it ("No cards", "1 card" or "N cards"), and that changing it re-measures past cards. Escape, Close or a click elsewhere closes it.
    - The count excludes archived cards and cards in done columns, ignores your filters, and counts where cards are now (a card moved back to an earlier column is not counted).
    - Board admins also see **Change in board settings**, which opens Rules & limits with the setting highlighted.
    - The toolbar's "· N in progress" count and the phone view are described under [Commitment point](flow-metrics.md#commitment-point).
- **Policy <span class="vb-version" title="Added in 1.3">1.3+</span>** — the column's entry criteria and definition of done, shown from a **Policy** button in its header (on a touch screen, the column's ⋮ menu, then **Column policy**). See [Column Policies](column-policies.md).

### Column stale threshold

<span class="vb-version" title="Added in 1.3">1.3+</span> A column can have its own number of days before its cards are stale, or never go stale. Only then does its header show a pill, to board admins and to anyone with **View › Show column rules** on (or with the **Always show column rules** lock). A column on the board default shows nothing.

| Viewer | Pill | Never stale |
|---|---|---|
| Board admins | **Stale after 14 days** with the stale-card count, such as **Stale after 14 days · 2 stale cards** (clock) | **Never goes stale** (crossed clock) |
| Everyone else | **Stale 14d** (clock) | **Never stale** (crossed clock) |

- **Narrow headers:** below 322px the admin text shortens to **Stale 14d** (**Never stale** for a never-stale column), and below 215px only the icon is left. For others the word goes first (below 260px), then the number (below 200px); the icon stays. A phone shows only the icon, in the column's action row.
- **Select the pill** to read what it means. Everyone gets **Show stale cards** (turns the Stale chip on); board admins also get **Change for** the column and **Edit all columns**.
- **Hover** for a summary such as "Cards go stale after 14 days without movement (set on this column)". For board admins, a card's hover note and Status row use the same wording. Everyone else sees the fact first, in whole days ("Stale: 14 days in Review"), with the threshold and its source behind **Why is this stale?** on the Status row.
- **Age** counts from when a card entered its column (moving between swimlanes or sub-columns does not restart it), or from the release date for a card released from planned, as its tooltip and Status row say.
- A stale card still carries its **Stale** badge, and the opened card's **Status** line names the days it is measured against.

**Managing a column:**

- Drag a column header's color dot left or right to reorder it, or use **Move column left** / **Move column right** in its `⋮` menu (the keyboard path; admins).
- Use the **`⋮` kebab** on its header (shown on hover or keyboard focus; always shown on touch). The menu is headed by the column's color and name.
    - Board admins get **Rename**, **Column settings…**, **Move column left** / **right** (not offered past an end of the board), **Insert column left**, **Insert column right** and **Delete column…**; double-clicking the name also renames.
    - On touch the menu starts with **Column policy** and **Collapse column**.
    - Members and viewers get one item, **Column details**: the same dialog with every value as read-only text.

    <a id="column-settings"></a>**Column settings** <span class="vb-version" title="Changed in 1.3">1.3+</span> is one dialog with a list of sections on the left. Each entry in the list shows the section's current value, and a section you changed says **Edited**:

    - **General:** name, color, and whether cards can be created in the column.
    - **Limits & aging:** WIP limit, weight limit and **Stale after** (the board default, a number of days, or **Never goes stale**).
    - **Entering this column:** **Guidance**, the entry criteria and whether the mover is shown them or asked to confirm them, marked **Not enforced**, and a read-only summary of the column's entry requirements with a link to **Board settings › Rules**.
    - **Completion:** **Count as completed** and the **Definition of done**. Changing Count as completed recalculates past cycle time, lead time, throughput and the flow chart.
    - **Sub-columns & checks:** sub-columns, checks and swimlane exceptions, and what time in the last sub-column counts as (changing it also changes past reports). It saves with the rest of the dialog in one **Save**; see [Sub-columns & checks settings](sub-columns.md#stage-settings).

    **Save** saves General, Limits & aging, Entering and Completion as one change.

    - Closing with unsaved changes (Escape, clicking outside, **Close**, **Cancel** or the Board settings link) asks **Discard unsaved changes?**, with **Keep editing** selected.
    - If someone else changes the column while you edit, the dialog says **This column changed elsewhere**: untouched sections show the new values, and your edits are kept.
    - On a phone the dialog fills the screen: the section list first, then one section at a time. See [Stale card thresholds](board-settings.md#stale-card-thresholds).
- The kebab is the keyboard-accessible path; mouse users can also drag a column onto the [trash zone](#column-trash-zone) for the same delete confirmation.

For the Overdue, Stale and Due soon Show chips and the Blocked only button, see [Show chips](cards.md#show-chips).

### Adding columns and swimlanes

The separators between columns and between swimlane rows are interactive insertion handles:

- **Column separators** (between columns): hover for a centered **+**; click to insert a column to the right; drag left/right to resize the column to its left (header and swimlane rows move together).
- **Row separators** (between swimlane rows): hover for a **+** at each column's center; click to insert a swimlane below; drag up/down to resize the swimlane above.
- **Far-left separator** (before the first column): click only, inserts a column at the first position.

Both highlight in blue across their full length on hover. Separators are mouse-only, so admins also have keyboard-reachable ways to add a column or a swimlane.

To add a column:

- **Add column…** in **Board actions ⋮** (desktop menu and phone sheet) <span class="vb-version" title="Added in 1.3">1.3+</span>: it appends a column at the end.
- **Add column…** in the [command palette](keyboard-shortcuts.md) (<kbd>⌘K</kbd> / <kbd>Ctrl+K</kbd>) <span class="vb-version" title="Added in 1.3">1.3+</span>, which also appends.
- **Insert column left / Insert column right** in a column's `⋮` kebab menu insert a column on that side of it.

The **Add Column** dialog has two ways to finish <span class="vb-version" title="Added in 1.3">1.3+</span>: **Add Column** (or <kbd>Enter</kbd>) creates the column and closes the dialog; **Add and add another** creates it, clears the fields and leaves the dialog open with the cursor in **Name**, so you can set up a board's columns in one pass. Columns added that way after **Insert column left / right** land side by side in the order you enter them. Once one has been added, **Cancel** reads **Done**, since closing does not remove it.

A line above **Name** says where the column will go, for example *Goes at the end, after “Done”.* or *Goes between “Backlog” and “In Progress”.* <span class="vb-version" title="Added in 1.3">1.3+</span> It follows changes other people make to the columns while the dialog is open. A board with no columns shows no line.

**Add column…** in Board actions and the command palette's **Add column…** / **Add swimlane…** are for board admins on the Board tab in Cards view, and are not offered while the site is in maintenance mode (except to site admins).

To add a swimlane (once the board has one; an empty board shows **+ Add swimlane** in its empty state):

- **+ Add swimlane** below the last swimlane appends one at the end.
- **Add swimlane above… / Add swimlane below…** in a swimlane's `⋮` menu insert one on that side of it.
- **Add swimlane…** in the command palette <span class="vb-version" title="Added in 1.3">1.3+</span> appends one at the end.

### Swimlane actions

Every swimlane band has a `⋮` menu, for every role. It always offers **Focus lane** (**Exit focus** while the lane is focused) and **Copy link**, which copies the `?focus=` lane link (it opens the board focused on that lane). Board admins also get **Edit swimlane…**, **Change field order…** and **Add swimlane above… / below…**.

The **Focus** and **Copy link** buttons beside the lane name appear when you hover the band or move keyboard focus anywhere inside it, and are always shown on a touch screen.

### Column trash zone

Dragging a column reorders it. Deleting by drag needs ⌥ (Alt); the column `⋮` menu is the keyboard-accessible alternative.

- The drag overlay shows **Hold ⌥ to delete**. Holding ⌥ reveals a red **Delete** drop target at the right edge of the board and the hint reads **Drop on trash to delete**; release to hide it.
- Dropping there opens the same confirmation as `Delete column…`: type the column name if it holds cards, or delete an empty column with one click.
- If the column is the last column tracking a field that some swimlanes mark "not applicable", and a Block or Hard entry requirement on another column needs that field done, the confirmation names those swimlanes and columns: deleting the column removes the marks, so the requirements apply there.

### Hard WIP enforcement

By default, WIP limit enforcement is "soft": board admins can bypass a full column by appending `?force=true` to the request. The **Hard mode (no admin override)** board setting removes this override entirely. When enabled:

- Moving a card into a column at or over its WIP limit, creating a card in it, and restoring an archived card into it are blocked for **all roles**, including board admins and site admins.
- `?force=true` is ignored. There is no bypass.
- The API returns a `409` error with `code: "wip_hard_blocked"`.
- The toast indicator uses a blocked icon instead of a warning icon to distinguish hard blocks from soft blocks.

Hard enforcement is **off by default**. Enable it in **Board settings → Rules & limits → Enforce WIP limits → Hard mode (no admin override)**; turning it on asks for inline confirmation because it applies board-wide immediately.

!!! tip
    Hard WIP enforcement is useful for teams that treat WIP limits as a strict policy rather than a guideline. To unblock a column, move a card out of it or ask an admin to raise the WIP limit.

**Where limits are checked:** WIP and weight limits, soft or hard, are checked whenever a card is moved into a column, created in it, or restored into it from the archive, and weight limits also when a card's weight is raised. The same paths also check a swimlane's own limits; see [Swimlane limits](swimlanes.md#swimlane-limits).

- [Board import](export-import.md#import) is the one exception: it restores a board as it was exported, so an imported column can start out over its limit.
- When a new card or a restore is refused, the add-card field or the **Archived** tab of the Activity drawer says which limit was reached, and the card stays where it was.
- A refused move, add or restore ends with a next step, wherever it shows (toast, card **Move** popover, card preview **Move** form, add-card field or **Archived** tab):

    | Refusal | Next step shown |
    |---|---|
    | Soft limit, no override | Move a card out of the column (or swimlane) first, and ask a board admin to move the card anyway, or to raise the limit when adding or restoring |
    | Hard limit | Move a card out, or ask an admin to raise the WIP limit |
    | Move, with an override (board admins, assignees) | The **Move anyway** button |
    | Board admin adding or restoring (no override there) | Move a card out first, or raise the limit in **Column settings** (**Edit swimlane** for a swimlane limit) |
    | Weight increase on a card | A short reason only, no next step |

- On a board with no columns, a board admin sees "No columns yet. Add one to get started." with an **Add column** button; everyone else sees "No columns yet. A board admin can add them."
- When a weight increase is refused, the card detail shows the reason under the weight control and the weight reverts.

See [Field Enforcement](../architecture/field-enforcement.md).

<a id="letting-a-cards-assignee-move-it-anyway-since-13"></a>

### Letting a card's assignee move it anyway

<span class="vb-version" title="Added in 1.3">1.3+</span>

By default only board admins can use **Move anyway** past a WIP or weight limit in Block mode. A board admin can turn on **Let a card's assignee move it anyway** (Board settings › Rules & limits › WIP & weight limits).

The card's assignee can then move it past a Block limit too, with a reason, unless they assigned the card to themselves. Hard limits still stop everyone.

Every override is recorded in the card's history with who did it, on what basis (admin or assignee) and the reason. The reason is visible to everyone on the board. Turning the switch on or off, and changing any WIP or weight enforcement setting, is recorded too.

### At-limit WIP indicator

<span class="vb-version" title="Added in 1.2">1.2+</span>

The column header always shows `count/limit` and a full meter at the limit. The **Show at-limit WIP indicator** board setting (off by default, admin-only, in **Board settings → Rules & limits → Limit enforcement**) adds a cue to collapsed columns and does not change the expanded header:

- **Collapsed columns:** with the setting on, a collapsed column exactly at its limit shows its card count in stronger text with a small `=` after it, and its tooltip reads "Expand \"Name\" · At WIP limit (N/N)", and the collapsed button's accessible name also carries the limit state (at WIP limit, over WIP limit, or over weight limit). With the setting off, a collapsed column at its limit looks like any other.

This setting is purely ambient: it does not change limit enforcement, which is controlled independently by **Enforce WIP limits** / **Hard mode (no admin override)** above.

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

## Real-time indicator

The board header shows a **ConnectionStatus** indicator, just before **Activity** (on a phone, in the header's second line):

- **Healthy** — quiet: a small dot with the word "Live" (below 360px wide, the dot only)
- **Degraded or lost** — prominent: an amber pill for reconnecting/stale, a red pill for failed

Board state updates automatically when other users move cards or make changes. See [Real-time Updates](realtime.md).

## Activity drawer

<span class="vb-version" title="Added in 1.1">1.1+</span>

A right-hand panel that streams the most recent board events — card moves, creations, and membership changes — as they happen. Open and close it with **⌘\\** (Ctrl+\\ on Linux/Windows) or the **Activity** button in the board header.

<span class="vb-version" title="Changed in 1.3">1.3+</span> In windows narrower than 1024 pixels the drawer covers the right side of the board and works as a dialog: the board behind it is dimmed, <kbd>Tab</kbd> stays in the drawer, and selecting the dimmed area, **Close** or <kbd>Esc</kbd> closes it. In wider windows it floats over the board, which stays usable.

<span class="vb-version" title="Added in 1.3">1.3+</span>

The first time you open the drawer on a board, the **Recent** tab loads the board's saved card moves and creations from the last 7 days, newest first, and then adds new board events as they happen.

- Until then it shows "Loading activity…"; if the load fails, "Couldn't load earlier activity" with **Retry** appears above any live events.
- "No activity yet" means no moves or creations in the last 7 days and nothing since you opened it.
- Membership changes appear only as they happen, and archiving and unarchiving are not listed (the **Archived** tab and the **History** view show them).
- The drawer holds the 100 most recent rows; a note under the list says when a busy board has more. The **History** view has the full record.

The drawer has two tabs: **Recent** (the recent board events described here) and **Archived** (the board's archived cards, with **Unarchive**; see [Card archiving](card-archiving.md#viewing-archived-cards)). Press <kbd>Y</kbd> or choose **Show archived cards** in the **View** menu to open the drawer straight on the Archived tab. The drawer and the card detail sheet are never open together: opening one closes the other.

Each Recent row shows the actor's avatar, the card title, what happened beneath it (for a move, "Qualified to Discovery"; "Created" for a new card) and the time on the right. Membership events show the person's name with "joined the board" or "was removed from the board".

The **Filter** button beside the tabs opens a small panel with two choices. Select a choice with the mouse or with <kbd>Tab</kbd> and <kbd>Enter</kbd>; <kbd>Escape</kbd> closes the panel and returns focus to the button (a second <kbd>Escape</kbd> closes the drawer):

- **Kind**: *All*, *Moves* (includes creations), *Members*
- **Window**: *1h*, *24h*, *7d*. It defaults to **24h**.
    - If nothing happened in the last 24 hours but something did in the last 7 days, the drawer opens on **7d** once, when the saved activity loads, and says "Nothing in the last 24 hours. Showing the last 7 days." It never switches after you pick a window yourself.
    - When your window is what empties the list, the drawer says so ("No activity in the last 24 hours") and offers **Show the last 7 days**.

While either choice differs from its default (*All* and *24h*), the button is highlighted and shows how many are active, so a filtered feed is never mistaken for a quiet board.

The drawer is a live summary, not the audit trail. For the full history with no window filter, click **Full history** at the bottom of the drawer (also reachable from a card's **Comments and history** tab; see [Card History](card-history.md)).

## Card sections

!!! info "Since 1.3"

A board admin chooses the card sections in **Board settings → Cards**. Turning one off hides it on the card face, summary and opened card, and never deletes saved values: the API still returns and accepts them, the export carries them, and notifications and lane health are unchanged.

| Section | Off means |
|---|---|
| Priority | No priority chip and no priority in the summary or the card's About. |
| Due date | No due date on the face, the summary or the card's first screen |
| Weight | No weight anywhere. |
| Checklist | No checklist count or section. Entry requirements and confirm-on-entry checklists keep working. |
| Child cards | Not a separate switch: the row links to the board's **Child cards** setting in Rules & limits, which keeps its own turn-off rules. |
| Relations | No Relations section |
| Pull / merge requests | No reference on the face or in the card. |
| Checks | No check chips or section |

**Yes, but:**

- **Due date:** **Overdue** and **Due soon** still show (without the date) and still come from the stored date, and due-soon emails still send.
- **Relations:** a card blocked by another card still shows **Blocked**, on the card face and in the opened card's key facts.
- **Checks:**
    - Turning it off is refused while an entry requirement needs a check to be done, or while a column shows a check; change the requirement or remove the check from the column first.
    - While it is off, a new entry requirement that a check is done and a new check in a column are refused too, and an imported board (or a board made from a template) that has either comes in with Checks turned back on.

- **Start from a setup** sets several switches at once: *Dates and checklist* (due date and checklist), *Everything* (all on) or *Minimal* (due date only). A setup is not saved; changing any switch afterward shows *Custom*.
- When a section is off and cards still hold values in it, the row says how many. Quick search still matches hidden values, but filters stop offering a hidden section; an applied or saved filter on one still shows so it can be removed.
- Each change is recorded in the setting history. Only board admins can change the switches; everyone else sees which sections are shown.
- The public share page follows the same switches (priority stripe, due date, checklist count and weight).

### Turning weight off on a board with weight limits

If a column or swimlane limits work by weight, hiding **Weight** would leave limits refusing moves by a number nobody can see. So when a board admin turns Weight off while any weight limit is enforced, a choice opens under the switch, **This board limits work by weight**:

- **Switch these limits to card counts.** Weight enforcement turns off and every weight limit is kept, unused.
    - Each column or swimlane whose weight limit was enforced and that has no WIP limit gets one: the weight limit divided by the average weight of the open cards it counts, rounded up (weight-0 cards are left out; a swimlane counts the columns its limits count).
    - With no weighted card there, the board's average is used, and with none on the board, one card per weight point.
    - An existing WIP limit is kept.
    - This covers swimlanes with their own **When the row is full** rule too: their weight limit stops applying and their WIP rule stays.

    The switch never changes how WIP limits are enforced, and the choice says what that means for each limit:

    - **WIP limits off:** with **Enforce WIP limits** and hard WIP limits both off, a card count (or that of a swimlane following the board settings) is informational. The choice marks it "not enforced while WIP limits are off", and after the switch the status line says the limits now have card counts but nothing enforces them. A swimlane with its own **When the row is full** rule enforces its card count regardless.
    - **Hard WIP limits:** with hard WIP limits on, or a swimlane whose own rule is hard, the card count is a hard limit that even an admin cannot override, while a weight limit can be. The choice marks it "hard: an admin cannot override it", and the status line says so too.
- **Remove these limits.** The enforced weight limits are deleted. This cannot be undone. Other limits are unchanged.
- **Keep weight on** (or Escape). Nothing changes.

Both answers act only on the weight limits that were enforced. With **Enforce weight limits** already off, only swimlanes with their own **When the row is full** rule enforce one, so only they are switched or removed.

Card weights are kept either way. After a switch to card counts, turning **Weight** back on asks **Restore the N weight limits?**:

- **Restore** puts weight enforcement back as it was, and the kept weight limits that were enforced apply again. The card-count limits the switch set stay and are never overwritten; change them in column and swimlane settings. If **Enforce weight limits** was off before the switch, it stays off.
- **Keep card counts** just shows weight again.

Turning **Enforce weight limits** on in **Rules & limits** also ends the switch: every weight limit applies and the Weight section turns back on in the same change. A board whose weight enforcement was simply off is never offered a restore.

A JSON [export](export-import.md#board-settings-in-a-json-export) carries the switch, so an imported board can still restore its limits. Each outcome is one change, recorded in the board's setting history with every limit it set or removed. Only board admins can choose; the API is [`/boards/{id}/weight-limits/`](../api/boards.md).

## Find the rest of the board docs

- [Swimlanes](swimlanes.md) and the [matrix](dimension-matrix.md)
- [Child cards](child-cards.md)
- [Cards and drag](cards.md)
- [Filtering, overlays, presets, and views](filtering.md)
- [Board settings and sharing](board-settings.md)
- [Export and import](export-import.md)
- [Sub-columns and checks](sub-columns.md)
- [Keyboard shortcuts](keyboard-shortcuts.md)

<a id="swimlanes"></a><a id="sort-swimlanes"></a><a id="swimlane-limits"></a><a id="swimlane-default-team"></a><a id="swimlane-rollup"></a><a id="swimlane-focus-mode"></a><a id="dimension-matrix"></a><a id="child-cards-setting"></a><a id="what-a-parent-card-is-called"></a><a id="parent-card-child-side"></a><a id="default-child-board-and-add-child"></a><a id="planned-children"></a><a id="children-tab-parent-side"></a><a id="children-mode"></a><a id="child-cards"></a><a id="planned-child"></a><a id="extension-sections-in-card-details"></a><a id="cards"></a><a id="card-density"></a><a id="show-chips"></a><a id="personal-density-override"></a><a id="card-peek-sheet"></a><a id="card-detail-panel"></a><a id="card-peek"></a><a id="drag-and-drop"></a><a id="touch-screens"></a><a id="phone-layout"></a><a id="board-panning"></a><a id="bulk-card-operations"></a><a id="notifications"></a><a id="right-click-to-add"></a><a id="card-actions-menu"></a><a id="card-layout"></a><a id="overdue"></a><a id="checklist"></a><a id="filter-panel"></a><a id="filtering"></a><a id="lane-filters"></a><a id="text-operators-and-wildcards"></a><a id="url-serialized-filter-state"></a><a id="saved-filters"></a><a id="grid-overlays"></a><a id="how-a-cell-is-shaded"></a><a id="dwell-time"></a><a id="notes"></a><a id="board-presets"></a><a id="choosing-a-preset"></a><a id="modified-and-reset"></a><a id="sharing-a-preset-link"></a><a id="board-default-preset"></a><a id="views"></a><a id="history-view"></a><a id="filters"></a><a id="detail-panel"></a><a id="archive-and-restore-events"></a><a id="board-settings"></a><a id="board-member-management"></a><a id="board-sharing"></a><a id="how-fresh-the-public-view-is"></a><a id="enabling-a-share-link"></a><a id="rotating-a-share-link"></a><a id="when-a-share-link-ends-automatically"></a><a id="what-the-public-view-shows"></a><a id="revoking-a-share-link"></a><a id="rate-limiting"></a><a id="api"></a><a id="export-import"></a><a id="export"></a><a id="export-audit-history"></a><a id="board-settings-in-a-json-export-since-13"></a><a id="import"></a><a id="choosing-what-to-import"></a><a id="dates-on-import"></a><a id="sub-columns-and-tracks-13"></a><a id="filtering-by-sub-column-and-track-state"></a><a id="sub-columns-and-tracks"></a><a id="stage-settings"></a><a id="keyboard-shortcuts"></a>

## The board toolbar

On the Board tab the toolbar is one measured row that gives way step by step (below) instead of wrapping. It fits on one row at 1280px and wider; a narrower window or a wider system font makes it give way, and only past the last step does it wrap. From left to right:

- **Board**, **Summary** and **Analytics** (and **Lens** when connected): the view tabs. While they are tucked away (below), **● Board ▾** sits in the same spot.
- **Overdue**, **Stale** and **Due soon** are quick filters with whole-board counts. Several can be on at once (1.3+); click a chip again to turn it off.
- **Filters**, which opens the [Filter panel](filtering.md#filter-panel), with a count while any filter is on.
- **Lanes** opens the [Lanes menu](swimlanes.md#the-lanes-menu), the one home for **Go to lane**, **Filter by lane…**, **Sort lanes by**, **Collapse all** / **Expand all** and **Hide lanes with no matching cards**. While a personal sort is on, the button reads **Lanes (only you):** and the sort, for example **Lanes (only you): Sorted by Priority ↓**, and the line under the toolbar says only you see it.
- **View**, which opens the View menu. Its first item is **Show column rules** (1.3+, everyone but board admins, and only once a column has a rule of its own); then **Show as** switches **Cards / Children / Matrix** when the board offers more than one (<kbd>M</kbd> cycles them). On a board whose cards have children the button reads **View · Children on 4 boards**, or **View · Children on other boards** when more than one lane has children on other boards and no exact count is known.
- The count reads **N cards · L lanes · N in progress**, or **Showing X of N** while a quick filter is on, with **Clear** to turn the quick filter off. Clear does not touch the Filters panel.

<a id="when-the-row-runs-short"></a>

**When the row runs short,** because the window is narrower or your system font is wider, the controls give way one step at a time, in this order, and come back in reverse as room returns:

1. The count shortens to **N cards** (point at it for the full text).
2. The View button's children hint shortens to a badge: the children glyph and the count (just the glyph when there is no exact count).
3. The quick filters show only their glyph and count (point at one for its name).
4. The view tabs take their own line above the row.
5. The count hides.

**Filters**, **Lanes**, **View** and **Clear** never give way. Phones keep their own toolbar. The same order is listed under **Board** in the [Keyboard shortcuts](keyboard-shortcuts.md) dialog (<kbd>?</kbd>).

Nothing that gives way loses its reach, with one exception: until the last step the count's full text stays in its tooltip and its accessible name, and at the last step the count is hidden (only the unfiltered total, including "N in progress", stays in the summary line at the top of the **Lanes** menu; while a quick filter is on, the filtered count is not shown at that step).

A quick filter keeps its button and its name, and the view tabs keep <kbd>B</kbd>, <kbd>S</kbd>, <kbd>H</kbd> and <kbd>A</kbd>. There is no setting to pin a control: the order depends only on the row's measured width, so it is the same for everyone at the same window and font size.

<a id="the-tabs-row-tucks-away-while-you-scroll"></a>

### The tabs row tucks away while you scroll <span class="vb-version" title="Added in 1.3">1.3+</span>

Once you scroll more than about 120px down the board, the view tabs fold into **● Board ▾** at the start of the toolbar row (a tabs line of its own folds away and gives the cards its height). They come back at the top. The header, with Live, Activity and Board actions, never folds.

![The board toolbar with the tabs row shown at the top of the board](images/board-tabs-expanded.png)

![The same board after scrolling down: the tabs are folded into Board ▾ at the start of the row](images/board-tabs-collapsed.png)

The dot in **● Board ▾** is the live connection indicator. Its menu holds:

- **Board** (<kbd>B</kbd>), **Summary** (<kbd>S</kbd>) and **Analytics** (<kbd>A</kbd>), with the current one checked;
- **Show board tabs**, which brings the row back until you next scroll to the top;
- a line with the connection state, for example "Live: connected".

![The open Board menu](images/board-tabs-menu.png)

The first time the row folds away in a browser session, **Board ▾** is outlined and a note under it reads "Board tabs moved here". Nothing is saved to your account, and there is no setting for it.

Only scrolling (mouse wheel, trackpad, touch or scrollbar) folds or unfolds the row; keyboard navigation never does. The row stays shown:

- while you drag a card
- while a menu or dialog is open
- while keyboard focus is in the row (clicking a tab does not hold it open)
- while the Activity drawer is open
- whenever the connection is not live, so the status stays in view

<kbd>⌘\\</kbd> brings the row back before it opens the Activity drawer. <kbd>.</kbd> opens **Board actions ⋮** at once. Switching boards or tabs, or reloading, shows the row again. Phones never fold it away.

## Column headers and sticky lane bands

[Column headers](#board-layout) stay visible as you scroll. A warning sign marks a column over its limit, and a marker shows entry requirements.

As you scroll down, the current lane's band stays pinned under the column headers until the next lane's band takes its place.

The band shows the lane name, overdue and stale counts and any exceeded limit; **Details** opens the lane's fields, default team and totals under it. Details starts closed, and a lane you leave open stays open next time on the same device. A band field whose value is cut short (or whose name is hidden by the field-name setting) shows its full text on hover, focus or tap.
