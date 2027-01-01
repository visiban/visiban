# Switch between board presets and views

Presets set card density and overlay in one step, and views show the same board data in other ways.

## Board presets

<span class="vb-version" title="Added in 1.3">1.3+</span>

A **preset** is a named way of reading a board: it sets the card density and the grid overlay together, so you can switch between them in one step. Applying a preset changes only how the board looks to you. It never changes cards, columns, or board settings, so it is always safe to try, and every apply can be undone.

Two presets ship with Visiban:

| Preset | What it sets |
|---|---|
| **Classic** | The board's own [card density](cards-display.md#card-density) and no overlay |
| **Default** | Standard density and no overlay. |

**Yes, but:**

- **Classic:** there is no separate Classic look: the redesigned board is the board in 1.3, so the only visible difference between the two presets is density (Classic keeps the board's own, Default uses Standard). A board with no preset looks the same as Classic.

Presets are built in; you cannot create or edit your own yet.

### Choosing a preset

Pick a preset from the **Preset** dropdown (bookmark icon) at the top of the board toolbar's **View** menu. Each option shows a one-line summary, and the board's default preset is labeled **Board default**. The trigger reads **Preset** when no preset is active and the preset's name when one is.

Choosing a preset saves its density as your [personal density override](cards-display.md#personal-density-override) and its overlay as your [overlay](grid-overlays.md#grid-overlays) choice for that board, and records which preset you chose, all in this browser.

A notice confirms the change, for example **Applied “Default”**, with an **Undo** button that puts back your previous settings. The notice closes by itself after a few seconds (longer when a link applied the preset), and waits while your pointer or keyboard focus is on it. While it is showing, the **Preset** dropdown also offers **Undo**, so you can reach it from the keyboard.

You can also apply a preset from the [command palette](keyboard-shortcuts.md) (⌘K / Ctrl+K): type **Apply preset: Classic** or **Apply preset: Default**, or **Reset to preset: …** when the active preset is modified. These work exactly like the dropdown, including the Undo notice, in every view of the board (Board, Summary, History, Analytics and the Lens).

Choosing the preset that is already active, and unmodified, changes nothing and shows a short notice, **“Default” is already applied**, so you know the choice registered. A long preset name is shortened on the trigger; hover it to see the full name.

The trigger names a preset only when one is in use: one you chose, or the board's default preset. A density or overlay you set yourself is not shown as a preset even when its values match one.

### Modified and Reset

If you change the density or the overlay after choosing a preset, the trigger adds a **Modified** tag. Open the dropdown to see what differs from the preset, for example `Overlay: Card count (preset: No overlay)`, and choose **Reset to “Default”** to go back to it.

Choosing the modified preset again does the same. Reset also shows a notice with **Undo**.

**Board Settings → Display** says when a preset set your density: the **Use my own density** toggle reads `Set by preset “Default” for your view only`.

- Turning it off returns you to the board default preset's density if the board has one that sets a density, otherwise to the board's own density. The toggle says which, and says the preset will show as Modified when that density differs.
- Turning the toggle on starts from the density you see now, so it never changes your view by itself.
- When the density comes from the board's default preset instead, the tab reads `Set by preset “Default”: your view shows standard density.`

### Sharing a preset link

While a preset is applied, the board's URL carries it, for example `?preset=default`, so you can share the link.

- Opening such a link applies that preset for you, replacing your own density and overlay choices on that board, and shows a notice, **Applied “Default” from the link**, whose **Undo** puts your previous choices back and removes `?preset=` from the URL.
- Once you modify the preset, `?preset=` is removed from the URL, because the link would no longer show what you see; reloading the page then keeps your changes.
- Reloading a page whose link names the preset you are already using changes nothing and shows no notice.
- An unknown preset name in a link is ignored.

### Board default preset

Board admins can choose a default preset in **Board Settings → Display → Board default preset**: **None**, **Classic**, or **Default**. Members who have not picked a preset on that board see the board default. Everyone else sees the read-only setting.

Which preset applies, highest first:

1. A `?preset=` link
2. Your own choices on this board: a preset you picked, your personal density override, or your overlay choice, each of which wins over the board default for that setting (the trigger then shows the board default as **Modified** where they differ)
3. The board's default preset
4. The board's own density setting, with no overlay

With no board default (the default for existing and new boards) and no link, the board uses its own card density with no overlay, the same as choosing **Classic**.

- Choosing the board default yourself clears your personal density and overlay choices for that board, so you follow the board default again if an admin changes it later, in an open tab as after a reload.
- A preset you chose that is not the board default stays yours when the board default changes.
- Each board keeps its own preset: moving to another board never carries one over.

## Views

The tab row provides these views of the same board data:

| View | Description |
|---|---|
| **Board** | Default kanban grid with drag-and-drop |
| **Summary** | Table of swimlanes with card counts, column distribution, and cards finished in the last 7 and 30 days |
| **Analytics** | Heatmap of average dwell time per column, outlier detection, stalled card list, CSV export |
| **Lens** | Issues from the connected repository; shown only on a board with an [issue lens](issue-board-lens.md) |

See [Analytics](analytics.md) for details on the Summary and Analytics views.

The active view is kept in the page address (`?view=`), so you can bookmark and share it. The browser's Back button skips view switches.

### History view

**Full history** shows a chronological log of all card movements across the entire board, newest first, paginated at 50 records per page.

Open it with the **Full history** button at the bottom of the **Activity** drawer, the **Full history** item in the board header's **Board actions ⋮** menu, or <kbd>H</kbd>. Its address is still `/boards/<id>?view=history`, so older bookmarks and links keep working.

While it is open, the tab row shows **History** after the tabs to mark where you are; **Board** or <kbd>Esc</kbd> takes you back. <span class="vb-version" title="Changed in 1.3">1.3+</span> History is not a tab of its own.

<span class="vb-version" title="Added in 1.3">1.3+</span> Two buttons at the top choose what it lists: **Moves** (the list described here, and the one it opens on) or [**All activity**](#history-all-activity). Each starts with no filters. The choice is kept in the address (`&history=all`).

When a move left a column with sub-columns open, or entered a column past its first sub-column, the row adds a note after the destination, for example "· left 2 sub-columns early, entered at Review". The entered sub-column shows by its current name, or by number ("entered at sub-column 2") when the column or sub-column is gone. The card's **Comments and history** tab shows the same note.

When a movement export backend is installed (enterprise), the filter row has **Export CSV**. It downloads every movement matching the current filters, not only the page on screen, and follows the board's export role and rate limit. By default the file leaves out the rows of permanently deleted cards, although the table still shows them; an export backend has to opt in to include them. If the export is refused, the reason shows under the button. Without a backend there is no button.

#### Filters

All filters are URL-synced and persist across page reloads.

| Filter | Description |
|---|---|
| **Swimlane** | Limit results to cards currently in a specific swimlane |
| **Column** | Limit results to movements whose destination was a specific column |
| **User** | Limit results to movements performed by a specific member ("moved by") |
| **Parent** | Limit results to movements of the children of one parent card |
| **Moved after** | Lower bound date (inclusive) |
| **Moved before** | Upper bound date (inclusive) |

**Yes, but:**

- **Parent:** set from a parent card's Children tab (**Work moved**); it is carried in the History URL as `?parent=<card id>`.

When no date range is specified, the full movement history is shown. There's no separate assignee filter; filter by swimlane or column to narrow the list instead.

#### Detail panel

Click any row to open a slide-in detail panel showing the full movement record: card title, from/to column, from/to swimlane, moved by, and any notes recorded at the time of the move.

The table is keyboard-friendly:

- The rows form a single <kbd>Tab</kbd> stop. Once focus is on the table (or nothing is focused), <kbd>↑</kbd> / <kbd>↓</kbd> move between rows, and <kbd>Enter</kbd> opens the detail panel for the focused row.
- Arrow keys leave the filter controls and the panel's buttons alone, and <kbd>Enter</kbd> only opens a row while that row has focus.
- <kbd>Esc</kbd> closes an open filter menu first, then the detail panel (focus returns to its row), and only then leaves the History view for the board.
- <span class="vb-version" title="Changed in 1.3">1.3+</span> On a screen narrower than 640 pixels the movement detail covers the whole screen instead of sitting beside the table. **Close panel** or <kbd>Esc</kbd> takes you back to the list.

<a id="history-all-activity"></a>
#### All activity

<span class="vb-version" title="Added in 1.3">1.3+</span>

**All activity** lists everything recorded on the board's cards, newest first: moves and creations, comments, field changes, checklist items, files and links, blocks, archiving, and moves between sub-columns. It covers the board's whole recorded history, from before you upgraded too.

Each entry shows the card's title, what happened, who did it and when. Select an underlined title to open that card; closing it brings you back to the list. A card marked **Archived** or **Deleted** can't be opened from here.

| Filter | Description |
|---|---|
| **Action** | Comments, Moves, Field changes, Blocks or Archived (archived and reactivated cards) |
| **User** | What one person did |
| **Current swimlane** | Cards that are in this swimlane now, wherever they were at the time |
| **From**, **To** | First and last day, both included, in the board's time zone |

Choose a filter's selected option again to clear it, or use **Clear filters**.

**Yes, but:**

- **It is not live.** Select **Refresh** to read the newest entries, and **Load more** at the end of the list for older ones.
- **A comment's entry** says that it was added, edited or deleted, not what it said.
- **A deleted card** keeps its moves in the list. Its other entries are gone, and the swimlane filter leaves it out.
- **People joining or leaving the board** are not listed.
- **There is no export** of this list. The [board export](export-import.md) carries the same history.

Integrations can read it from the [board timeline endpoint](../api/card-history.md#board-timeline).

#### Archive and restore events

Archive and restore events **are included** in the board History view by default, alongside column-to-column moves. The API supports narrowing this with `exclude_type=archived,unarchived`, but the board toolbar's History view doesn't expose a control for it. Use the API directly, or check the individual card's **Comments and history** tab, if you want moves only.
