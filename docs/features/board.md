# Lay out the board: grid and columns

<a id="board-cards"></a>

Pick a template in the **Create Board** modal, then drag cards between cells. This page covers the grid's layout and columns; [the other board pages](#find-the-rest-of-the-board-docs) cover the rest.

**Why it matters:** This is the core workspace for anyone who works a board day to day, from quick status checks to full admin control.

**The big picture:** the board is a grid. Columns are the steps of a pipeline, swimlanes are the entities moving through them (customers, projects, epics), and each card sits in exactly one cell. Every move is logged to the audit trail.

**Vocabulary:** a column can be split into sub-columns, which makes it a **column with sub-columns**, and it can show **checks** on its cards. Both are set in **Column settings… › Sub-columns & checks**; see [Sub-columns and checks](sub-columns.md#sub-columns-and-tracks).

!!! note "Small screens"
    Visiban works on phones and tablets: navigation opens in a drawer from the header's menu button at every width, and below 600 px the board shows one column at a time (see [Phone layout](cards-moving.md#phone-layout)). On a tablet, press and hold a card to drag it (see [Touch screens](cards-moving.md#touch-screens)).

    Column/swimlane resizing is easiest with a pointer, so a desktop browser is still the best fit for heavy board editing. See [Navigation → Mobile behavior](navigation.md#the-navigation-drawer).

## More on the grid and columns

<a id="board-toolbar-layout"></a><a id="swimlanes"></a><a id="sort-swimlanes"></a><a id="swimlane-limits"></a><a id="swimlane-default-team"></a><a id="swimlane-rollup"></a><a id="swimlane-focus-mode"></a><a id="dimension-matrix"></a><a id="child-cards-setting"></a><a id="what-a-parent-card-is-called"></a><a id="parent-card-child-side"></a><a id="default-child-board-and-add-child"></a><a id="planned-children"></a><a id="children-tab-parent-side"></a><a id="children-mode"></a><a id="child-cards"></a><a id="planned-child"></a><a id="extension-sections-in-card-details"></a><a id="cards"></a><a id="card-density"></a><a id="show-chips"></a><a id="personal-density-override"></a><a id="card-peek-sheet"></a><a id="card-detail-panel"></a><a id="card-peek"></a><a id="drag-and-drop"></a><a id="touch-screens"></a><a id="phone-layout"></a><a id="board-panning"></a><a id="bulk-card-operations"></a><a id="notifications"></a><a id="right-click-to-add"></a><a id="card-actions-menu"></a><a id="card-layout"></a><a id="overdue"></a><a id="checklist"></a><a id="filter-panel"></a><a id="filtering"></a><a id="lane-filters"></a><a id="text-operators-and-wildcards"></a><a id="url-serialized-filter-state"></a><a id="saved-filters"></a><a id="grid-overlays"></a><a id="how-a-cell-is-shaded"></a><a id="dwell-time"></a><a id="notes"></a><a id="board-presets"></a><a id="choosing-a-preset"></a><a id="modified-and-reset"></a><a id="sharing-a-preset-link"></a><a id="board-default-preset"></a><a id="views"></a><a id="history-view"></a><a id="filters"></a><a id="detail-panel"></a><a id="archive-and-restore-events"></a><a id="board-settings"></a><a id="board-member-management"></a><a id="board-sharing"></a><a id="how-fresh-the-public-view-is"></a><a id="enabling-a-share-link"></a><a id="rotating-a-share-link"></a><a id="when-a-share-link-ends-automatically"></a><a id="what-the-public-view-shows"></a><a id="revoking-a-share-link"></a><a id="rate-limiting"></a><a id="api"></a><a id="export-import"></a><a id="export"></a><a id="export-audit-history"></a><a id="board-settings-in-a-json-export-since-13"></a><a id="import"></a><a id="choosing-what-to-import"></a><a id="dates-on-import"></a><a id="sub-columns-and-tracks-13"></a><a id="filtering-by-sub-column-and-track-state"></a><a id="sub-columns-and-tracks"></a><a id="stage-settings"></a><a id="keyboard-shortcuts"></a><a id="the-board-toolbar"></a><a id="when-the-row-runs-short"></a><a id="the-tabs-row-tucks-away-while-you-scroll"></a><a id="the-tabs-row-tucks-away-while-you-scroll-13"></a>
- [Use the board toolbar](board-toolbar.md): the toolbar layout, the short row and the tucking tabs row.

<a id="collapsed-columns"></a><a id="columns"></a><a id="board-columns"></a><a id="wip-limit"></a><a id="adding-columns-and-swimlanes"></a><a id="swimlane-actions"></a><a id="column-trash-zone"></a>
- [Add and arrange columns](board-columns.md): collapsed columns, columns, adding columns and swimlanes, and the trash zone.

<a id="column-stale-threshold"></a><a id="column-settings"></a><a id="hard-wip-enforcement"></a><a id="letting-a-cards-assignee-move-it-anyway-since-13"></a><a id="letting-a-cards-assignee-move-it-anyway"></a><a id="at-limit-wip-indicator"></a>
- [Set column limits and stale thresholds](board-column-limits.md): the stale threshold and WIP limits.

<a id="custom-colors"></a><a id="board-states"></a>
- [Board colors and empty states](board-states.md): custom colors and board states.

<a id="real-time-indicator"></a><a id="activity-drawer"></a>
- [Follow board activity](board-activity.md): the real-time indicator and the activity drawer.

<a id="card-sections"></a><a id="turning-weight-off-on-a-board-with-weight-limits"></a>
- [Turn card sections on or off](board-card-sections.md): card sections and weight limits.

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
- Double-click and right-click on an empty part of a cell also work. A right-click **on a card** opens its [actions menu](cards-actions.md#card-actions-menu) instead.

Card creation requires the column's *Allow card creation* setting and at least the Member role.

## Find the rest of the board docs

- [Swimlanes](swimlanes.md) and the [matrix](dimension-matrix.md)
- [Child cards](child-cards.md)
- [Cards and drag](cards.md)
- [Filtering, overlays, presets, and views](filtering.md)
- [Board settings and sharing](board-settings.md)
- [Export and import](export-import.md)
- [Sub-columns and checks](sub-columns.md)
- [Keyboard shortcuts](keyboard-shortcuts.md)

## Column headers and sticky lane bands

[Column headers](#board-layout) stay visible as you scroll. A warning sign marks a column over its limit, and a marker shows entry requirements.

As you scroll down, the current lane's band stays pinned under the column headers until the next lane's band takes its place.

The band shows the lane name, overdue and stale counts and any exceeded limit; **Details** opens the lane's fields, default team and totals under it. Details starts closed, and a lane you leave open stays open next time on the same device. A band field whose value is cut short (or whose name is hidden by the field-name setting) shows its full text on hover, focus or tap.
