# Group work in swimlanes

Swimlanes are the board's rows: sort, limit, staff, and focus them.

## Swimlanes

Swimlanes represent entities moving through your pipeline (customers, projects, epics). Each swimlane has a full-width **header band** tinted with the swimlane's color. Left to right it holds:

- a collapse chevron (it points down when expanded and turns to point right when collapsed);
- a small square in the swimlane color, then the name in larger semibold type (a set [health status](health-status.md#lane-status) follows the name);
- the lane's **Band** fields as `Label value` pairs (2 to 6 by board width, see [how many fit](swimlane-fields.md#band-fit)), shortened to fit;
- a **Details** toggle that opens the rest of the lane's fields under the band (Band fields that did not fit first), with its default team and a lane limit that is not exceeded. Admins also see the contact email there
- at the right: **N overdue** and **N stale** (each omitted when zero; a card that is both is counted in both), the [row limit](swimlane-limits.md#swimlane-limits) line when it is exceeded, and the swimlane rollup total (`$413k open`) when the board has chosen one.

The band is one line at a fixed height (except [swimlane values](computed-values.md), which wrap onto extra lines and grow it): a long name or field value is shortened, and the full text shows on hover, focus or tap.

On the band, by role:

- For board admins, and for everyone in [My view](swimlane-sorting.md#my-view), the first control is the reorder handle (**Reorder *Lane***), always shown *(1.3+)*.
- **Focus**, **Copy link** and the **⋮** menu (**Actions for swimlane**) sit next to the name for every role, appearing on hover or keyboard focus (always on touch). **Focus** shows only that swimlane.
- The menu holds **Focus lane** and **Copy link** for every role, then, for admins, **Edit swimlane…** and **Change field order…**, which opens the board's swimlane fields, on this lane when the board allows [an order per swimlane](swimlane-fields.md#field-order-per-swimlane) *(1.3+)*.
- When you can edit the board, in Cards view (not Matrix view, Children view, Relations view or a phone), the menu also holds **Add swimlane above…** and **Add swimlane below…** *(1.3+)*.
- On a phone, admins get **Edit** and **Field order** buttons in the swimlane's action row.

> **Changed in 1.3** — the band does not show the swimlane's card count.
>
> - A lane over its WIP limit still shows the count in its limit line (`WIP 5 / 4 over`), and the collapsed strip shows the count per column.
> - The edit button is hidden until you hover the band or focus it, like the focus button.
> - *(1.3+)* The reorder handle is always shown.
> - The cards start at the left edge of the board.

**Resizing:**

- **Column width:** drag the separator to the right of a column header (or the same separator in any swimlane row). Width persists per column per board in localStorage. Hidden and collapsed columns keep their narrow stub and are not resized.
- **Row height:** drag the bottom edge of any swimlane row to set a minimum height. Height persists per swimlane per board in localStorage.

Each swimlane has the following fields:

| Field | Description |
|---|---|
| Name | Required; unique per board |
| Color | Tint and color square on the header band |
| Contact email | Optional email, set when you create the swimlane |
| Notes | Optional free-text field on the data model; not currently exposed in the UI |
| Health status | Optional; set by board admins on each lane |
| Position | Controls row order on the board |

**Yes, but:**

- **Color:** pick a preset or a [custom color](board-states.md#custom-colors).
- **Contact email:** displayed in the header band for admins only (hidden from members and viewers).
- **Health status:** separate from the board's own status. See [Lane status](health-status.md#lane-status).

!!! note
    The `contact_email` and `notes` fields are restricted to board admin and site admin roles. Members and viewers do not receive this data via the REST API or WebSocket events.

!!! note "Contact email isn't editable after creation yet"
    Contact email can only be set in the **Add Swimlane** dialog. The **Edit Swimlane** modal covers name, color, swimlane field values and [limits](swimlane-limits.md#swimlane-limits), not contact email — to change it, delete and recreate the swimlane, or wait for that gap to close.

Click the chevron on the band to collapse a swimlane and save vertical space. When collapsed:

- The band stays, with its fields, counts and health status, and the cells are replaced by one strip aligned to the columns. The stored row min-height is ignored.
- Under each column the strip shows the swimlane's card count (an en dash when there are none) and one small square per card: red for overdue, orange for stale, blue otherwise. The number is always there, so the squares never carry meaning alone; screen readers read `Qualified: 4 cards, 1 overdue, 2 stale`. A card in a done column never counts as stale. An overdue card that is also stale gets one red square and is included in both spoken counts.
- While a filter is active, the strip counts only the matching cards, and a column with matches pulses (unless you prefer reduced motion).
- A calm row-limit line is hidden, and an over-limit one stays.
- The **⋮** menu, drag handle and focus-mode crosshair remain.
- Click the chevron again to expand and restore full card visibility.
    - Collapse state is saved per user per board, as before.
    - **Collapse all** and **Expand all** for swimlanes live in the toolbar's [**Lanes** menu](swimlane-sorting.md#the-lanes-menu) under **All lanes** *(1.3+)*. The one that would do nothing is disabled, and the line under them says why ("All lanes are open.").

Admins can double-click the swimlane band, or choose **Edit swimlane…** from its **⋮** menu (the other roles see Focus lane and Copy link there), to open the Edit Swimlane modal.

Admins add a swimlane with **+ Add swimlane** below the last lane (once the board has one), or insert one next to an existing lane with **Add swimlane above…** or **Add swimlane below…** in its **⋮** menu.

The **Add Swimlane** dialog says where the new swimlane will go *(1.3+)*: at the end, at the start, or between two named swimlanes. It names neighbors in the saved board order, not in your sorted or filtered view, and follows other people's swimlane changes while the dialog is open. A board with no swimlanes shows no line.

### Go to a lane

<span class="vb-version" title="Added in 1.3">1.3+</span>

On a board with many lanes, **Go to lane** at the top of the toolbar's [**Lanes** menu](swimlane-sorting.md#the-lanes-menu) (on a phone, below 600px wide, the top of the **Lanes** sheet) has a **Find a lane** box and a list of the lanes in the order the board draws them, a [lane sort](swimlane-sorting.md#sort-swimlanes) included.

- Each lane shows its color, its overdue and stale counts (the same counts its band shows), its card count, **Collapsed** when it is collapsed, and **Current** for the lane you are on.
- While a filter or quick filter is on, a lane none of whose cards match is still listed, marked **No matching cards**.
- Lanes hidden through **View**, by the lane filters, or by **Hide lanes with no matching cards** are not listed (they are not on the board to go to); a line at the bottom counts them and names the reason.

Type to narrow the list by lane name, use **↑** and **↓** to move, and press **Enter** or click a lane. Its band moves to the top of the board (a collapsed lane stays collapsed), focus lands on the lane's collapse button. Screen readers hear the lane, its position and its counts, for example "Lane Backend, 4 of 52, collapsed, 3 overdue". **Esc** closes the list and returns focus to the button.

So that the last lanes can reach the top too, a board that is taller than the screen scrolls on past its end until the last lane sits under the column headers, with empty space below it. A board that fits on screen does not scroll, a last lane taller than the screen adds no space, and the phone layout adds none.

Press **J** and **K** to go to the next and previous lane without the list; see [Keyboard shortcuts](keyboard-shortcuts.md#board-actions). The button is not shown on a board with one lane, in Children view, in Matrix view or in Relations view.

### Swimlane focus mode

Focus mode collapses all other swimlane rows so you can work with a single swimlane without distraction, which helps on dense boards with many swimlanes.

**Entering focus mode:** hover over any swimlane band to reveal the crosshair icon (⊙) beside the lane name, and click it. The icon is always visible (highlighted in blue) when that swimlane is currently focused.

**What changes when focus is active:**

- All other swimlane rows are collapsed and their cards are hidden.
- A blue banner appears between the board toolbar and the scroll area: "Focused on: *[swimlane name]*".
- The URL updates to include `?focus=<swimlane_id>`, so focus mode can be bookmarked and shared.
- [Lane filters](lane-filters.md#lane-filters) keep applying while a lane is focused: the rules decide which lanes show, and focus decides which one is expanded.
    - Other lanes that match stay as collapsed rows with their counts, and lanes that don't match stay hidden.
    - The focused lane always shows; if it doesn't match the rules, the banner adds "· doesn't match lane filters".
    - With no lane filters, other lanes are simply collapsed.
    - Editing or clearing the rules takes effect immediately, and on exit the collapse state is restored while the rules keep applying.

**Exiting focus mode:**

- Click **Exit focus** in the blue banner.
- Press **Escape**.
- Reload the page without the `?focus=` param.

On exit, the swimlane collapse state is restored to exactly what it was before focus was entered.

**Edge cases:**

- If the focused swimlane is deleted while focus mode is active (e.g. by another session), focus mode exits automatically and the collapse state is restored.
- If the `?focus=` URL param contains an ID that no longer exists on the board, it is silently ignored.

## Lane bands and Details

Each lane starts with a one-line band: the lane name, health, its Band fields, **Details**, the overdue and stale counts (plus a lane limit when exceeded) and the lane total (`$413k open`) when the board has chosen one. The stale count is every stale card in the lane, including overdue ones, so a card can be in both counts.

- The band stays pinned under the column headers while you scroll the lane, and the next lane's band pushes it away.
- **Details** opens a panel under the band with the Band fields that did not fit, the Details fields, the default team, and a lane limit that is not exceeded. The panel stays pinned under the band and leaves with the lane (on a short window it scrolls inside itself).
- **Details** appears only when there is something to show, and not on a collapsed lane.
- **Collapse all** in the toolbar's **Lanes** menu collapses or expands every lane.

## Go further

<a id="sort-swimlanes"></a>
<a id="the-lanes-menu"></a>
[Sort your swimlanes](swimlane-sorting.md): sort lanes your own way and use the Lanes menu.

<a id="reorder-lanes-by-hand"></a>
[Reorder swimlanes for everyone](swimlane-order.md): change the board order, or save a sort as the board order.

<a id="swimlane-limits"></a>
<a id="swimlane-default-team"></a>
<a id="swimlane-rollup"></a>
[Limit and staff a swimlane](swimlane-limits.md): set row limits, a default team and a rollup total.

<a id="dimension-matrix"></a>
[Compare checks across cards in the matrix](dimension-matrix.md): one row per card, one column per check.
