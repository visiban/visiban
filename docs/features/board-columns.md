# Add and arrange columns

Collapse, add, change and remove columns.

Part of [Board layout](board.md).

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

- **Name** and **color** — a preset or a [custom color](board-states.md#custom-colors)
- <a id="wip-limit"></a>**WIP limit** — maximum number of active cards allowed. Leave it empty for no limit; a limit of `0` also means no limit and is saved as empty (since 1.3).
    - The column header shows `count/limit` with a meter; when the limit is exceeded the figures turn to warning text, the meter turns warning-colored and the header tooltip says "Over WIP limit", so the over-limit state is visible at a distance.
    - If the board has **Enforce WIP limits** enabled (Board settings → Rules & limits), moving a card into a column at or over its limit, creating a card in it, or restoring an archived card into it returns a `409` error. Board admins (or the card's assignee, when enabled) can override with `?force=true`.
    - Enforcement is **on by default** for newly created boards; existing boards are unchanged. See [Hard WIP enforcement](board-column-limits.md#hard-wip-enforcement) for a stricter mode.
    - Optionally, the **Show at-limit WIP indicator** board setting (off by default) surfaces the *at*-limit case too — see [At-limit WIP indicator](board-column-limits.md#at-limit-wip-indicator).
- **Weight limit** — maximum total card weight (story points / effort) allowed. When the limit is exceeded (and the column is not also over WIP — that state wins) the count line adds `Weight weight/limit` in warning text.
    - If the board has **Enforce weight limits** enabled (Board settings → Rules & limits), moving, creating, or restoring a card that would push the column over its budget — or raising a card's weight so that it would — returns a `409` error. Board admins (or the card's assignee, when enabled) can override with `?force=true`.
    - Lowering a card's weight is never blocked.
    - Enforcement is **on by default** for newly created boards; existing boards are unchanged.
- **Allow card creation** — only columns with this enabled show the add-card input; useful for marking "done" columns as write-protected
- **Done column** — mark a column as the completion target for cycle-time and throughput metrics; multiple done columns are supported (e.g. "Done" and "Released")
- **Intake column note <span class="vb-version" title="Added in 1.3">1.3+</span>** — the board's first column that is not done is its intake column, where new work arrives. Its **Column settings › Completion** section shows a short note under the **Count as completed** checkbox:
    - Analytics never names that column as the bottleneck, because a growing queue there is demand, not a hold-up. It still appears in cumulative flow, WIP, WIP age, dwell, and cycle-time.
    - **More** explains why and links to [how the bottleneck is chosen](analytics-bottlenecks.md#bottleneck).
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

### Adding columns and swimlanes

The separators between columns and between swimlane rows are interactive insertion handles:

- **Column separators** (between columns): hover for a centered **+**; click to name a new column there; drag left/right to resize the column to its left (header and swimlane rows move together).
- **Row separators** (between swimlane rows): hover for a **+** at each column's center; click to name a new swimlane there; drag up/down to resize the swimlane above.
- **Far-left separator** (before the first column): click only, adds a column at the first position.

A click on a **+** opens a name field at that spot <span class="vb-version" title="Added in 1.3">1.3+</span>. Earlier versions open the Add dialog.

- <kbd>Enter</kbd> or **Add** creates the column or swimlane at exactly that position.
- <kbd>Esc</kbd>, **Cancel**, or clicking away while the field is empty closes it and returns to the **+**, where <kbd>Enter</kbd> opens the field again. A typed name is kept when you click away.
- **More options…** opens the full dialog with the typed name and the position already filled in, for the color, limits and the swimlane contact email.
- Dragging a separator resizes and never opens the field.

Admins also see the **+** without hovering on both sides of a column that is over its WIP limit <span class="vb-version" title="Added in 1.3">1.3+</span>.

Both highlight in blue across their full length on hover. Separators are mouse-only, so admins also have keyboard-reachable ways to add a column or a swimlane.

To add a column:

- **Add column…** in **Board actions ⋮** (desktop menu and phone sheet) <span class="vb-version" title="Added in 1.3">1.3+</span>.
- **Add column…** in the [command palette](keyboard-shortcuts.md) (<kbd>⌘K</kbd> / <kbd>Ctrl+K</kbd>) <span class="vb-version" title="Added in 1.3">1.3+</span>.
- **Insert column left / Insert column right** in a column's `⋮` kebab menu insert a column on that side of it.

The **Add Column** dialog has two ways to finish <span class="vb-version" title="Added in 1.3">1.3+</span>: **Add Column** (or <kbd>Enter</kbd>) creates the column and closes the dialog; **Add and add another** creates it, clears the fields and leaves the dialog open with the cursor in **Name**, so you can set up a board's columns in one pass. After each add, **Position** moves to right after the column you just added, so columns land in the order you enter them. Once one has been added, **Cancel** reads **Done**, since closing does not remove it.

**Position** in the dialog says where the new column goes, and lets you change it: *At the start*, or after any column, hidden and collapsed ones included <span class="vb-version" title="Added in 1.3">1.3+</span>. **Add column…** in Board actions or the command palette (and **+ Add column** on a phone) starts just before the done columns at the end of the board, or at the end if the last column is not a done column. **Insert column left / right**, and **More options…** from a separator's **+**, start at the spot you chose. If other people change the columns while the dialog is open, your choice stays after the same column; if that column is deleted, it moves to the nearest column before it. A board with no columns shows no field.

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
- If the column is the last column tracking a field that some swimlanes mark "not applicable", and a Block or Hard entry requirement on another column needs that field done, the confirmation names those swimlanes and columns. Deleting the column removes the marks, so the requirements apply there.
