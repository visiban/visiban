# Shade the grid with overlays

An overlay shades each cell of the board by a measure you choose.

**Why it matters:** you see where work piles up or sits still without opening a card.

## Grid overlays

<span class="vb-version" title="Added in 1.2">1.2+</span>

Pick an **Overlay** from the dropdown in the board toolbar's **View** menu, to shade each cell of the grid from a single number per cell. An overlay is a reading layer drawn *on top of* the grid, not a different view of it. The grid keeps its exact layout when an overlay is on: nothing moves, nothing is hidden, and drag-and-drop, card creation, and filtering all behave the same.

| Overlay | What it shows |
|---|---|
| **None** (default) | No overlay — the board renders unchanged |
| **Card count** | How many visible cards sit in each cell, relative to the busiest cell on the board |
| **Dwell time** (1.3+) | The median time the visible cards in each cell have been in their column, to show where work is stuck ([Dwell time](#dwell-time)) |

The choice is remembered per board in `localStorage` under `board:{boardId}:grid-overlay`, so it survives a reload but never follows you to another board. A [board preset](board-presets.md#board-presets) also sets it. It is a personal reading preference available to every role, including viewers: turning an overlay on changes nothing for your teammates and writes nothing to the server.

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

The **Dwell time** overlay shows where work has stopped moving. Each cell shows the median of how long its visible cards have been in their current column, for example `4.0d`; the median keeps one forgotten card from repainting a whole cell. The steps are a share of each column's [stale threshold](board-column-limits.md#column-stale-threshold), so a long stay in a slow column does not look like the same stay in a fast one:

| Median in the cell, against the column's threshold | Tint and bottom bar |
|---|---|
| Under a quarter, or a column that never goes stale | None, just the value |
| A quarter to half | Lightest, 1px bar |
| Half to the threshold | 2px bar |
| At the threshold, up to twice it | 3px bar |
| Twice the threshold or more | Darkest, 4px bar |

A step includes its lower bound and follows the number shown, so `7.0d` in a 7-day column is always in the threshold step. The shade is one color that deepens, not a warning: a column of waiting work can be doing its job.

What counts:

- **Time in the column, not in the cell.** Moving a card to another swimlane does not restart its time, and neither does reordering it. Moving it to another column does.
- **Archiving ends the time, and restoring starts it again.** Reopening a card out of a done column also starts it again.
- **Done columns and empty cells show nothing.** Time spent in a done column is not waiting. No shade there means no value, not "all clear".
- **Cards with no usable history are left out.** A card imported without history, or moved by a direct admin edit, has no measured time. The legend counts them ("2 cards with no recorded time in this column left out"), a cell's screen-reader reading says "median dwell 3.0 days, 2 of 3 cards measured", and if no card can be measured the legend says there are no values yet.
- **Planned children show no dwell.** A child planned for a later parent column is left out of the median and counted as not measured; once released it is measured from its release, the same rule the analytics pages use.
- **One card is enough.** A cell with a single card shows that card's time.

The overlay is live and follows the filter bar: it updates when a card moves, refreshes every few minutes and when you return to the tab, and with a filter on each median covers only matching cards. It uses the shared [flow metric definition](../adr/0014-flow-metric-definitions.md) but shows *current* dwell, the cards still in the column, so it has no date range.

### Notes

- Overlays are **stackable with views, not a replacement for them** — Analytics is a tab, an overlay is a layer, and both can be on at once
- The **Card count** and **Dwell time** overlays are computed from the cards the board already loaded. They issue no extra requests and no per-cell queries
- Collapsed columns and collapsed swimlanes render their compact count stubs rather than full cells, so they carry no shading — but they still count toward the scale, so folding a lane never silently re-shades the rest of the board
- The cell being dragged over is never shaded, so the drop-target highlight stays unambiguous
- A cell's value fades while a keyboard user is on a control inside one of its cards, so it never covers the focus ring. Screen readers can still reach it
