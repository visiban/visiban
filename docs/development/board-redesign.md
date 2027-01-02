# Board view redesign: what to build

> **Shipped spec (1.3).** The redesign is built. This page records what was specified and stays the reference for the board design; it is not a plan of pending work.
<a id="board-redesign"></a>

This page is the build spec for the redesigned Board view. It records the design so that an implementer who cannot open the design canvas can still build it exactly.

**Why it matters:** The current board puts about 16 controls in one toolbar row, spends roughly 325px of every row on a mostly empty swimlane label, and draws a red border on most cards, so nothing stands out. The redesign makes lanes scannable, keeps red for overdue only, and gives every control one home.

**Status:** Shipped in 1.3, except where a section says "decided, not built" or names an open issue. The work was tracked in #2259 and its child issues #2269 to #2279, then #2763, #2926, #2927 and the board header and toolbar reorganization (#3121: #3122 to #3126 shipped; #3127 open), all labeled `board-redesign`. Where this page and `frontend/ui-conventions/shell-and-navigation.md` disagree on the board chrome, the conventions file and the code win; report the drift.

!!! warning "The screenshots show sample data"
    Every card, name and number in the screenshots is sample data (`board-redesign/sample-board.json`). Probability, weighted value, the lane fields "Team size" and "Forecast", and the track states are invented for the sample. One EMEA deal in Demo was later renamed to "Dunmore Air Cargo" in the sample data and artboards; the reference PNGs still show its earlier name.

## What wins when sources disagree

The owner ruled on 2026-11-14 that this design is the standard for the Board view. For work labeled `board-redesign`:

1. This page.
2. The screenshots in `docs/development/board-redesign/`.
3. The artboard sources in `docs/development/board-redesign/artboards/`, for exact copy, order and spacing.
   Note: the swimlane band's `+N`/`Less` expansion in these artboards is superseded by #2354 (the aligned grid, behind "Show N more" since #2439 / #2658).
4. `frontend/CLAUDE.md` and the `frontend/ui-conventions/` topic files it indexes. Their token, contrast, focus, motion and accessibility rules still apply in full. Their board layout sections listed under [Rules to rewrite](#rules-to-rewrite) describe the board being replaced; each child issue rewrites its section in the same MR.

An older board issue that describes a different look, including #871, follows this page.

## Screenshots

All are 1440px wide unless noted, dark theme unless noted.

| File | Shows |
|---|---|
| `board-dark.png` | The board: toolbar, Show chips, column headers, three lanes, a split Discovery stage |
| `board-light.png` | The same board in the light theme |
| `board-peek.png` | Card peek open on a Discovery card |
| `board-collapsed.png` | Every lane collapsed to its count strip |
| `board-activity.png` | Activity drawer open |
| `board-phone.png` | 390px wide, Discovery selected, sub-column switcher |
| `components.png` | Every card, column header, lane band, cell, drag and chip state |
| `menus.png` | Filter panel, View menu, overflow menu, and the filter chip row |
| `board-states.png` | Loading, empty board, filter matches nothing, offline, load error, view-only |
| `stages-settings.png` | Stage settings panel (bottom of the image) |

**Yes, but:**

- **`stages-settings.png`:** the board above the panel is an earlier draft; use `board-dark.png` for the board.

## Page structure

Top to bottom:

1. App header (Row 1): the menu button (opens the navigation drawer, `[`), on a board the "Boards /" crumb (hidden below 900px) and the board name inside the page's only `h1` (a button that opens the board switcher), star, health pill, **Live**, **Activity** and **Board actions ⋮** (#3122), then board search, notifications, account. There is no sidebar (#2473): navigation is the on-demand drawer described in `frontend/ui-conventions/shell-and-navigation.md` § App shell.
2. Board toolbar (Row 2): one measured row on a desktop: the tabs (or `● Board ▾` in their spot while folded), quick filters, Filters, the lane controls, View, then the counts after a spacer (#3123; see § Toolbar and header).
3. Filter chip row: only when a filter is active.
4. Quick filters and the counts: in the toolbar row since #2926, and on a phone under the action row since #3126 (see § Toolbar and header). Collapse all / Expand all live only in the Lanes menu (#3124).
5. Column headers, one grid row.
6. One section per swimlane: a header band, then one cell per column.

The landmarks in `frontend/ui-conventions/shell-and-navigation.md` § Top chrome do not change: `banner`, `navigation: Breadcrumb`, `navigation: Board toolbar`, `search: Board filters`, `main`.

The column grid is one CSS grid template shared by the header row, every lane's cells and every collapsed strip: one `minmax(0, 1fr)` track per column and one column's width per sub-column for a split stage (`minmax(0, 2fr)` for two, `3fr` for three, `4fr` for four; #2531). Gap 8px. Below 1240px of board width the grid scrolls sideways inside its own box; the page does not.

## Toolbar and header

Screenshots: `board-dark.png`, `menus.png`.

- **Tabs:** Board, Summary, Analytics (#2763 removed History). Full history keeps its URL (`?view=history`) and `h`; it opens from the Activity drawer footer's **Full history** button and the `⋯` menu, and while open the tab row ends with a non-interactive "History" location marker. The active tab is bold with a 2px `primary` underline.
- **Header row and one toolbar row (#3122, #3123; replaces #2763's two tiers, design version `1797184853-a613`, canvas "Board Header & Toolbar"):** two rows.
    - The board header (the app bar, which never collapses) holds, after the board name, star and health: **Live** (the connection status), **Activity** and **Board actions ⋮**.
    - Board actions holds Add column… for board admins on the Board tab in Cards view, Board settings ⌘, for admins, Export board ⌘⇧E when allowed, a separator, Full history H, Keyboard shortcuts ?; `.` opens it.
    - The board toolbar is one row on the Board tab on a desktop: the tabs (or `● Board ▾` in the same spot while folded by the #2927 scroll rule), quick filters, Filters, the lane controls, View, the Cards / Children / Matrix switch, a spacer, then the counts.
    - There is no Add column control (#3336 overrides the canvas, which still draws **+ Column**).
    - On measured overflow the controls give way in a fixed order (counts shorten, child-board hint badge, quick filters drop their word, tabs take their own line, counts hide), never by breakpoint.
    - Phones keep their own one-row toolbar (§ Phone toolbar and Lens on a phone).
    - Details: `frontend/ui-conventions/shell-and-navigation.md` § Board navigation bar and § Board toolbar row.
- **Decided, not built (#871, #2763, owner 2026-12-13):** no Cards-mode "empty lanes" row (Children mode keeps its own); no per-lane blocked count; no Σ weight symbol (the header's `W n/limit` stays, with its tooltip naming the unit); the phone toolbar stays one row.
- **Board actions ⋮ (the overflow menu):** in the header row since #3122, the same at every width. It holds:
    - Rename board and Board settings (admins)
    - Add column… (#3336; board admins, on the Board tab in Cards view)
    - Export board (when the viewer can export)
    - a separator, then Full history and Keyboard shortcuts

    There are no Export or Settings toolbar buttons any more (they were labeled toolbar buttons from #2435 until #3122, when the menu was Full history and Keyboard shortcuts alone on a desktop). The Activity button is named "Activity" (#3122; it was "Activity and history" from #2763).
- **Connection status:** the existing `ConnectionStatus` component, drawn as **Live** in the header row after the health pill (#3122; from #2763 it was first in tier 1's right-hand group). On a phone it sits after the tabs and shows only when not healthy.
- **Board name:** the last breadcrumb crumb, inside the `h1`: a button labeled "\<board\>, switch board" that opens the 360px "Switch board" popover (Starred, Recent on this device, then the rest of the group; a bottom sheet on phones). Admins rename through **Rename board** in Board actions, which turns the name into an inline field (#3122; the Rename pencil beside the name, from #2473, is gone).
- **Board status pill:** beside the star in Row 1. Same data and menu as today.
- **Board search:** in Row 1, centered, a 38px field with placeholder "Search cards, people, labels, fields" and the ⌘K keycap. Off a board the same field reads "Search boards and groups" (#2473).
- **Keyboard shortcuts:** the overflow menu's item and `?` open the same help, which leads with the global keys (⌘K, `[`, `g` `u`, `?`) and then lists the board's own (#2473).

Preset, card density, overlay, collapse all and expand all move into the View menu. Archived cards move into the Activity drawer.

## Menus

Screenshot: `menus.png`.

- **Filter panel:** a "Search fields and values to filter" input, then one row per filterable field showing its current value or "Any" (Assignee, Label, Swimlane, Due date, Last moved, Track state, then each custom field). An active row is tinted and bold. Saved filters are listed at the bottom.
- **Filter chip row:** "Filtered by", one removable chip per active filter, "Clear all", and "Save filter" at the right.
- **View menu** (in Children mode, #2370, only the Children options render): Preset (select), Card density (segmented: Comfortable, Standard, Dense, active member marked with `ActiveMark`), Overlay (select), "Show sub-columns" (checkbox, as the reference draws it; #2388), and an "On the card: \<fields\> Change" line naming the fields pinned to the card, where Change opens Board settings on Card fields. The Overlay select shows its value ("None"), not its name.

All three use the existing dropdown primitives and focus containment rules.

## Show chips

Screenshots: `board-dark.png`, `components.png`.

All cards, Overdue, Stale, Due soon. Each shows a color swatch, a label and a count for the whole board.

Exactly one is active; All cards is the default. *(Superseded by #2926 on desktop: see § Toolbar and header.)*

- Choosing a chip hides non-matching cards. Column counts, WIP meters and lane counts keep showing the whole column and lane.
- The swatches are the legend for collapsed-lane squares.
- The active chip is marked by weight and border as well as fill.
- A chip is a quick view, not a saved filter. It combines with the Filter panel (both apply).

## Column headers

Screenshot: `components.png`.

Each header is a panel tinted with the column color: color dot, name (one line, truncated with an ellipsis and the full name as its title, #2389), an add-card button, the collapse chevron (hidden until hover or focus; always shown on a device with no hover), (on a touch screen the chevron and the Policy button move into a 44px column menu, #2843), a 3px meter, then the count line.

| State | Count line | Meter |
|---|---|---|
| No limit | "2 cards" | none |
| Under limit | "2 / 4" | column color, proportional |
| At limit | "4 / 4" | column color, full |
| Over limit | "8 / 6 over" in warning text (since #2926: `8/6` with a a warning icon marker; "over" is in the tooltip) | warning color, full |
| Split stage | "8 / 8", then one row of sub-columns aligned to the lane's sub-column dividers | as above |

**Yes, but:**

- **Split stage:**
    - The dividers are dashed (`border-line-boundary`). Each sub-column shows its name (bold, wraps to two lines) above its count.
    - Working sub-columns show the bare count, and the last shows "N waiting" (a bare count when the column counts it as work, #3493).

Headers stay visible when the board scrolls vertically.

## Swimlane bands

Screenshots: `board-dark.png`, `board-collapsed.png`, `components.png`.

A full-width band replaces the left label panel. Left to right:

- collapse toggle (chevron, turns 90° when collapsed, `aria-expanded`);
- lane color square and lane name (17px, semibold);
- the lane's health status (the pill when set, the unset icon when not: one slot), then the lane actions beside the name (#2353): **Focus** and **Copy link** buttons and a `⋮` menu, all for every role. There is no action cluster at the far right.
    - The menu holds Focus lane and Copy link first, then the admin items: "Edit swimlane…" and "Change field order…", plus "Add swimlane above…" and "Add swimlane below…" (#3026) when the board shows the add-swimlane control (`addSwimlaneShown`: admin who can edit, Cards mode, not a phone, at least one lane).
    - Two additions (#2370): **Children** (everyone, on every band of a board where cards can have children, with the lane's in-progress count, "Children 12 in progress"; it opens Children mode at that lane) and, in Cards mode too, **Copy link** (copies the `?focus=<lane id>` link; Children mode copies `?layout=children&lane=<lane id>`). Both bands use the order Focus, Copy link, `⋮`;
- lane fields as "Label value": the Band fields (below; a board with no tiers set derives them by position, #2658);
- a "Show N more" toggle that opens the lane details on their own line in the band (#2354, #2439; the pre-1.3 "N fields" toggle is gone since #2658);

    *(Superseded by #2926 on desktop: see § Toolbar and header.)*

    on a board whose fields have a Show tier (#2439), the band shows its **Band** fields (up to 6, as many as the screen fits, #2663) and the toggle reads "Show N more" / "Hide details" (N = Band fields that did not fit + Details + Hidden the viewer may see).

    Open, it shows the Details grid (`LaneFieldGrid`, capped by `Board.lane_details_cap`), a muted "Hidden on band" group labeled with `aria-labelledby`, and the footer "N in details · N hidden on band" then "Manage swimlane fields" with no separator, a zero count left out (#2662; the link is admin-only). A lane with its own field order (#1456) lists Details and Hidden in it and adds "· Own field order" to the footer; the band keeps the board order.

    A board whose tiers are all null keeps the #2354 band unchanged. Tiers resolve through `resolveLaneTiers` (`utils/laneBand.ts`), pinned to the backend by `backend/boards/tests/fixtures/lane_field_tiers.json`;

    - Until #2356 ships, the toggle sits after the name and health pill and renders only when eligible fields exceed the two inline ones. The truncated-slot rule and the fixed-x-on-every-lane rule arrive with #2356 (fixed left zone, K slots, toggle track).
- at the right: overdue count (danger text), stale count (warning text), lane WIP "WIP 9 / 10" (warning text and the word "over" when over), and the number rollup "$413k open".

The band is tinted with the lane color and wraps to a second line when it runs out of room, except on a lane showing more than two Band fields (#2663), which keeps to one line. Overdue and stale counts are omitted when zero. Each counts every match, so a card that is both is in both counts (#3708).

Lane WIP and the rollup shipped with #2275: the lane WIP line uses the existing swimlane `wip_limit` (#1150), and the rollup sums the card number field chosen in `Board.swimlane_rollup_field` (Board settings → Rules & limits → Swimlane rollup); each is omitted when unset. The band ends at the rollup, as in `board-dark.png`: the card count was removed in #2328 (owner ruling 2026-11-16).

*(Desktop: superseded by #2926. The band is one fixed-height line that never wraps (since #1851 one exception: a band showing swimlane values grows when they wrap): the name is 15px and truncates, the toggle reads Details.)*

*(The Band fields stay on the band as `Label value` pairs up to the `bandSlots` fit and truncate (#2940), and the contact email, a calm limit line and any Band fields that did not fit are in the Details panel, and the rollup is back on the band after the stats (#2940); phones keep the layout above.)*

**Information hierarchy (#2335).** What wins when the band runs out of room, for every band at every width. The phone band follows the same tiers (§ Phone width).

| Tier | Content | Behavior |
|---|---|---|
| Primary | Lane name, health pill | Always visible, including collapsed |
| Secondary | Overdue, stale (and blocked, if a blocked count ever joins the band) | Shown only when nonzero; danger and warning text; survive collapse. |
| Tertiary | Band fields, lane WIP or weight line, number rollup; the card count only as part of a violated limit | Quiet: neutral text, no hue or glyph |
| On demand | The full lane field grid, drag handle, Focus, the `⋮` lane menu (Edit swimlane…, Change field order…, and Add swimlane above… / below… when `addSwimlaneShown`), unset-health icon | Behind the Details toggle, or revealed on hover and focus |

**Yes, but:**

- **Primary:**
    - The name truncates only behind a closed toggle; with the toggle open, or no toggle, it wraps in full (#2747).
    - On a lane showing more than two Band fields the band is one line instead: fields truncate and the name stops at 24rem (#2663).
    - Since #2926 the desktop band is always one line and the name always truncates (full name in its title and tooltip).
- **Tertiary:**
    - A calm limit line folds away when the lane collapses.
    - A violated limit turns to warning text with the word "over" and survives collapse; `WIP 5 / 4 over` already carries the count, so the count never returns on its own.
    - Since #2926 the calm limit line sits in the lane's Details panel; the Band fields stay on the one-line desktop band as `Label value` pairs, up to the `bandSlots` fit (#2940).
- **On demand:**
    - The details are behind the Details toggle ("Show N more" before #2926, and still on a phone), with the admin-only "Manage swimlane fields" link in their footer, on every board (#2658).
    - The controls are revealed on hover and focus, and are always shown on a device with no hover (touch), since there is no hover to reveal them. They keep their space while hidden, so nothing shifts.

"Quiet" matches `board-dark.png` as drawn: the calm `WIP 9 / 10` and `$413k open` are neutral text, and only `WIP 10 / 8 over` is colored.

Band content states its tier in its issue:

- #2275 (WIP, rollup) and #2328 (card count) are tertiary.
- #1851 (computed aggregates) sits with the rollup in the tertiary tier.
- #2217/#2219 (threshold marks) ride on the lane field they mark and take its tier, so a mark on a field only in the "N fields" grid stays there. A crossed threshold never promotes its field out of the grid (decided on #2217).

**30 to 50 lanes, long names, several fields (#2335).** A band stays one line when its name, fields and stats fit, and wraps when they do not, unless the lane shows more than two Band fields.

- Every board shows its Band fields plus "Show N more"; a board with no tiers set (pre-1.3, every field `band_visibility` null) derives them by position, the first two Band (#2658).
- An admin may mark up to six Band fields (#2663, replacing the maximum of two drawn on the #2439 canvas; the default stays two), and each screen shows K of them: `clamp(2 + floor((viewW - 1320) / 160), 2, 6)` of the board view width.

| Board view width | Band fields shown (K) |
|---|---|
| Below 1480px | 2 |
| From 1480 | 3 |
| From 1640 | 4 |
| From 1800 | 5 |
| From 1960 | 6 |

A phone always shows 2. The rest come first in the lane details.

A lane showing more than two Band fields switches to a one-line layout: the fields truncate to stay on one line with the stats, and the name stops at 24rem. With two or fewer shown the band wraps as before: a long name wraps the fields and stats onto the next line before it is truncated.

For a board this tall, Collapse all lanes (#2308) is the overview: a collapsed band keeps the primary and secondary tiers and any violated limit, so 50 collapsed lanes scan by health and overdue. No usability evidence backs this yet (#1590 has not been run); revisit it when it is.

*(Desktop: superseded by #2926. The band is one fixed-height line that never wraps (since #1851 one exception: a band showing swimlane values grows when they wrap), the toggle reads Details, and the Band fields stay inline on the band up to the `bandSlots` fit, and the ones that did not fit are first in Details, #2940.)*

**Collapsed:** the cells are replaced by one strip aligned to the column grid. Each strip cell shows the card count (an en dash when zero) and one 10px square per card: danger for overdue, warning for stale, primary tint otherwise (one square per card, overdue first; the spoken counts take every match, #3708). A split column shows two counts with the dashed divider.

## Cells

Screenshot: `components.png`.

- A cell is a well (the deepest surface) with 6px padding and 6px between cards.
- Lane height follows the tallest cell. An empty cell is 56px tall.
- An empty cell shows a quiet plus sign and the whole cell is the add target. On hover or focus it gains a dashed border and the label "Add card". A populated cell's blank space below the cards is a full-height "+ Add card" button with the same hover look.
- A split cell is one well with a dashed vertical divider between its sub-columns. In a populated split cell an empty sub-column shows its own name in muted text; a fully empty cell shows no names. While a card is dragged, the hovered sub-column shows a name pill at its bottom (#2531).

## Cards

Screenshots: `board-dark.png`, `components.png`.

Rows, top to bottom, at Comfortable density:

1. Title: the text before ` -- ` in bold, the rest as a subtitle. A title without ` -- ` is all bold.
2. Track chips, only in a column that has tracks.
3. Label chip (through `colorChipStyle`), assignee avatar at the right.
4. Up to two pinned custom fields from the board preset; the first is emphasized.
5. Status line, omitted when the card is on track.

| Status | Border | Status line |
|---|---|---|
| Overdue | danger | flag icon, "Overdue Nov 12", danger text |
| Stale | neutral | clock icon, "Stale 39d", warning text |
| Due soon | neutral | flag icon, "Due in 3 days", secondary text |
| On track | neutral | none |

Overdue is the only state with a colored border. Stale and due-soon thresholds are the existing ones.

The aging tint draws no ring at any stage (#2911, owner ruling 2026-12-06, reversing the 3x inset ring #2892 had kept): a stale card at 3x read as overdue.

When a card 2x or more past its stale threshold leads with Overdue, Due soon or Blocked, its status line ends `· Stale 43d` (`Due in 2 days · Stale 43d`; Dense `· 43d` with sr-only "Stale "), with no extra row and no new glyph.

**Density:** Standard shows the title on up to two lines (#2906), then the status line and pinned fields on one row. Dense is a single row: title, short status ("39d"), first pinned field.

**Interaction states:** hover (stronger border, lifts 1px), keyboard focus (the standard focus ring outside the card), selected while its peek or detail panel is open (selection border), dragging, and the dimmed source. All are drawn in `components.png`. Motion follows § Motion and reduced motion.

## Card peek

Screenshot: `board-peek.png`.

Shift+click, Shift+Enter or the card menu's Summary item opens the **editable summary** (#2892), a 400px non-modal sheet over the right side of the board. It does not push the grid. Top to bottom:

- lane name, close button;
- title and subtitle;
- status banner when overdue or stale ("In Review for 39 days", "Was due Nov 12");
- **Status:** the previous stage, the current stage or sub-columns with the current one marked, and the next stage; then one row per track with its state;
- **Fields:** every custom field, "Not set" in tertiary text for empty ones, and a note "2 of 8 pinned to the card";
- pinned fields of every type edit in place (a checkbox as a switch, the others in a popover with **Save**, #2921); the per-column time and history moved to the opened card;
- actions: Open card (primary), **Move to…** (with the admin override).

The read-only mode (the pointer resting 600 ms, or a touch long-press on a tablet, #2920) is a non-modal dialog that shows the same signals in words, the hint "Shift+Enter to edit · Enter to open" and one control, **Edit**, which switches it to the editable mode. It was `role="tooltip"` until #2920; a tooltip may not contain a button.

Placement, focus return and Escape follow § Card detail sheet placement. Clicking another card swaps the peek (§ Swapping the open card).

**Deviation (#2358):** the canvas opens the peek on a plain click; shipped, a plain click or Enter opens the detail panel and the peek is opt-in, because editing is the more frequent reason to click a card. Focus lands on Open card; a never-moved card reads "Never moved".

**Deviation (#2391, owner decision 2026-11-19):** the sheet's field list carries a Labels row after Due date ("None" when the card has none), and the hover peek gains Due date and Labels rows too, because the Dense face draws no labels and the Comfortable face draws no on-track due date (#2399).

## Activity drawer

Screenshot: `board-activity.png`.

Same sheet position as the peek; only one of the two is open at a time. Two tabs: Recent (board moves, newest first: avatar, card title, "Qualified to Discovery", relative time) and Archived (archived cards with Restore). A **Full history** button at the bottom opens the full History view (#2763; the artboards still draw a text link).

## Sub-columns and tracks

Screenshots: `board-dark.png`, `components.png`.

The rule from #1102 and #1920 holds: if the order of the checks matters they are sub-columns; if not, they are tracks.

- **Sub-columns** (#1102): a stage's ordered steps. The stage takes one column's width of grid track per sub-column (two get `2fr`, four get `4fr`; floor 160px each plus the 8px gaps).

    One WIP limit covers the whole stage. The last sub-column is counted as waiting, unless the column counts it as work (#3493).
- **Tracks** (#1920): facts that finish in any order. Each track on a card is done, open or not applicable, shown as a chip: check icon on a success tint, hollow circle with a border, or dash on a neutral fill. Icon and fill both change, so the state never depends on color alone.
- The column structure is identical in every swimlane. A swimlane can only mark a track not applicable.
- With "Show sub-columns" off, a split stage renders at normal width and each card shows a segmented progress bar, as #1102 specifies.

## Commitment point

Artboard: the canvas's **Commitment point** artboard (#2931 slice 1, #2952 slice 2). The board marks the column where cycle time and age start (`Board.commitment_column_uid`, #2050).

- **Edge bar:** 2px solid `--primary` with 1px rounded ends, centered in the 8px gap left of the commitment column (4px out from its edge).
    - It is drawn on every block the column occupies: the header card (border edge to border edge), each expanded lane cell, each collapsed lane strip and the collapsed column stub. It stops at swimlane bands.
    - In code it lives in the separator track left of the column (`separatorTrackLine(i)`); the first column uses the 16px outer gutter track with the same offset, so it needs no special case.
- **Gated stage:** the bar marks the stage's outer left edge, never a point between sub-columns; the dashed sub-column divider stays.
- **Not interactive and not a divider:** `aria-hidden`, no pointer events, never `--line-boundary` / `--line-strong`, never dashed. It differs from the sub-column divider in four ways: solid vs dashed, 2px vs 1px, accent vs neutral, outside vs inside the column.
- **Nothing drawn** when no column is chosen, when the stored column was deleted or marked done, or when the viewer hid the column. Children mode, the dimension matrix and the Lens views draw no bar.
- **Glyph button:** a 24px start-gate glyph button after the column name (after the admin kebab's anchor, before the stats), with negative margins so the name row keeps its height; the name truncates first.
    - Accessible name "About the commitment point"; the shared tooltip "Commitment point: cycle time and age start here" on hover and keyboard focus, hidden while the popover is open.
    - Click, Enter or Space opens the popover; it is the board's one extra tab stop, for every viewer.
    - The glyph is `text-primary` in light and `text-primary-emphasis` in dark: blue-600 on a dark header card tinted green, amber or cyan is under 3:1, so the build departs from the canvas's `--primary` there on purpose.
- **Popover** (`CommitmentPopover`): non-modal, 300px, anchored under the glyph. Top to bottom:
    - Title row: glyph, "Commitment point", Close.
    - Body: "Cycle time and age start when a card reaches {column} or a later column.", then the in-progress line ("No cards are in progress past it." / "1 card is in progress past it." / "{N} cards are in progress past it.").
    - Then the note "This counts where cards are now. A card that was moved back to an earlier column is not counted." (`IN_PROGRESS_POSITIONAL_NOTE`), then "Changing it re-measures past cards."
    - Admins (not in demo mode) get the secondary "Change in board settings", which opens Rules & limits with "Cycle time starts at" highlighted.
    - Last line: the "What is a commitment point?" help link.

    Escape, Close, a click outside or focus leaving it closes it; Escape, Close and a click outside return focus to the glyph (a click on another focusable control keeps its own focus).

    The count is BoardView's `commitmentInProgress` (`inProgressCount` over the full columns and unfiltered cards, so a filter never changes it); the toolbar's count status (#2952) reads the same number.
- **Heading:** the column's name control gains sr-only ", commitment point. Cycle time and age start here.", so it reads "Discovery, commitment point. Cycle time and age start here."
- **Collapsed column:** the code's collapsed header is one 36px line with no visible abbreviation (the canvas draws the glyph under the abbreviation), so the glyph button takes the status-glyph slot (owner decision); the state it displaces stays in the Expand button's name and title. Clicking the strip anywhere off the glyph still expands.

- **Count status (#2952):** the toolbar's board count (`BoardCountStatus`, desktop only) ends with "· {N} in progress", the glyph before it (`aria-hidden`; a screen reader hears "N in progress"), plain text. Absent when no point is set. N is `commitmentInProgress`, the popover's number.
    - The canvas draws the old "3 swimlanes · 7 columns · 29 cards" line; since the toolbar rework (#2926) the live line is the toolbar's "29 cards · 3 lanes", so the segment follows that one.
    - `ShowChips`' own totals line carries no segment: it is `hidden` on phones and `ShowChips` renders only on phones, so a count there would never be visible.
    - On phones (#2965, owner ruling 2026-12-20) the count is `phone-in-progress` on the commitment column's line, "N in progress" before "Clock starts here", from the same `commitmentInProgress`.
- **Phone (#2952):** the commitment column's chip carries the glyph after its name and a 2px `--primary` bar in the gap before it; the chip reads "Discovery, 10 cards, commitment point". When that column is current, the limit line ends with a "Clock starts here" text button (44px target from negative margins, 12px text because the typography floor has no 13px step) that opens the popover's body as a bottom sheet.

Conventions: `frontend/ui-conventions/board-grid.md` § Commitment point.

## Stage settings

Screenshot: `stages-settings.png` (the panel at the bottom).

Opens from the column menu. Three groups:

- **Sub-columns, in order:** numbered name inputs, ↑ / ↓ reorder buttons (#2368; not in the image, a card follows its sub-column), remove buttons, "Add sub-column". Note: one WIP limit covers the whole column. Below the list, with two or more sub-columns, a Waiting / Work choice says what time in the last one counts as (#3493).
- **Tracks, any order:** name inputs (a rename is saved with the stage: Column settings sends it in the configuration save's `tracks_fields`, in the same transaction, #3116), remove buttons, "Add track". Note: each track is open, done or not applicable and shows as a chip on the card.
- **Rules and exceptions:** "Every track must be done to reach \<last sub-column\>" (checkbox; not built yet, #1920), a list of swimlane exceptions ("APAC: Business is not applicable") with remove buttons, "Add swimlane exception".

Save stage (primary) and Cancel. Composite editor rules in § Composite inline editors apply.

## States

Screenshot: `board-states.png`.

| State | What shows |
|---|---|
| Loading | Skeleton column headers, one lane band and card blocks at their final sizes; announced as "Loading board" |
| Empty board | Column headers with zero counts, then "No cards yet", a sentence, "Add a card" (primary) and "Import cards" |
| Filter or chip matches nothing | Lanes shrink to their band with "No matching cards"; below, "No cards are due soon" and "Show all cards" |
| Offline | Warning banner while reconnecting, danger banner once failed |
| Load error | "The board didn't load. Check your connection and try again." with "Try again" |
| View-only | An informational line; add controls, drag handles and stage settings are not rendered; the peek still opens |

**Yes, but:**

- **Empty board:** it is built with the board's lanes kept below the panel, so their add and edit controls stay (#2324). Import cards links to the group's import flow.
- **Offline:** reconnecting copy is "Offline. Reconnecting. Moves are paused until the board is live again." and the connection status reads Offline.

## Drag and drop

Screenshot: `components.png`, "Cells and drag and drop".

- The dragged card tilts 2°, takes a deep shadow and follows the pointer. Its source stays in place at reduced opacity.
- The cell under the pointer takes a selection-colored dashed border and tint, and a placeholder shows where the card will land.
- A drop that would put a column or lane over its limit shows the warning treatment and the reason in the cell before the drop. What happens on drop follows the existing limit rules (§ Placement limits on the board, § Move-blocked toast).
- Dragging across a gate inside a stage passes or reopens gates as #1102 specifies.
- A drop always appends to the cell, so the placeholder sits after the last card, not at the top as `components.png` draws it.
- The WIP-blocked reason is a corner pill on the cell, not the centered amber line `components.png` draws (named deviation, #2326).
- With reduced motion, the tilt and lift are dropped.

## Keyboard

- No new shortcut keys. Existing board shortcuts and the command palette keep working.
- Tab order: toolbar (desktop: mode switch, Lanes, Show chips and Clear, Collapse all, Filters, View; below 1280px the chips follow View), filter chip row, column header add buttons, then per lane: collapse toggle, Details, cards in column order and, inside a split stage, sub-column order. *(Superseded by #2926 on desktop: see § Toolbar and header.)*
- Enter or Space on a card opens the detail panel, Shift+Enter opens the editable summary; Escape closes it and returns focus to the card.
- The existing keyboard move path gains sub-columns as stops between columns.
- Every click target here has keyboard parity (§ Click handlers need keyboard parity).

## Phone width

Screenshot: `board-phone.png`.

- One column at a time. A horizontally scrolling row of column buttons (color dot, name, count) selects it; under it, the column's limit line and meter.
- A split stage adds a segmented control with one segment per sub-column; each name truncates, the count never does, and the full name is the button's accessible name. With "Show sub-columns" off there is no switcher: the stage shows all its cards in one list, as the grid's unsplit cell does (#2531). Each card then shows the same segmented gate progress bar as on the grid (#2535).
- Lanes stack. Each lane band shows the name, "2 here", then lane fields and counts on a second line: the Band fields, the "Show N more" toggle, overdue, stale, the lane WIP line and the rollup, in the desktop band's order and tiers (#2329).
    - The first line is the one collapse target (44px); the second line sits outside it, because a URL field is a link and the "Show N more" toggle is a button. Tapping an item on the second line, such as "4 overdue", does nothing; only line one collapses the lane.
    - Admins get the same "Manage swimlane fields" link under the open details as on the grid.
    - "2 here" is the selected column's cell count, not the lane card count #2328 removed from the desktop band.
    - Lane health, Add card and Lane actions are the band's last line, inside the tinted box behind a divider (#2277, #2498), and lanes sit further apart than a lane's own contents so each action row reads as its lane's.
    - The second line uses the desktop band's tones (`board-dark.png`), not the dimmer `board-phone.png` draft, so a lane reads the same at every width.
- Cards show title, subtitle, track chips with their state in words ("Technical: done"), label, status and pinned fields.
- The same tabs as desktop: Board, Summary, Analytics (plus Lens where connected); History is not a tab (#2763) and is reached from the Activity drawer's Full history button, the More menu, `h` or the command palette. Since #3126 (epic #3121) the header is two lines:
    - Line 1 is the menu, the board name as the switcher trigger (wrapping to two lines and clamped, about 28 characters at 390 and never fewer than 12), Search and Board actions ⋮.
    - Line 2 is Star, Health, Live (dot and word; dot only below 360px), Notifications (360px and wider) and Activity. The account menu is in the navigation drawer.
    - Under the header the tabs share the width equally (none is clipped, which fixed #3079), then a wrapping row of labeled Filters, Lanes and View buttons and, for admins, "+" (Add column), each opening a bottom sheet; the quick filters and the counts caption follow.
    - Board actions holds "Export board" when the viewer can export and "Board settings" for admins, as it does at every width since #3122.

    Nothing scrolls sideways. The earlier one-row design (#2348, owner decisions 2026-11-20 and 2026-12-13, #2909) is superseded; see § Phone toolbar and Lens on a phone.
- Every target is at least 44px. No sideways page scroll at 390px.

## Design tokens

The screenshots use literal colors. Build with the tokens.

| In the design | Token |
|---|---|
| Page background behind the grid | `bg-sunken` |
| Cell well, collapsed strip cell | `bg-canvas` |
| Card, column header, lane band, sheet, menu | `bg-surface` (`bg-surface` with `shadow-xl` for sheets and menus) |
| Chip fill, kbd hint, bar track | `bg-surface-hover` with `text-fg-secondary` |
| Panel and card border | `border-line` |
| Control border, hover border | `border-line-strong` |
| Sole-separator boundary (sub-column divider, open chip, phone switcher) | `border-line-boundary` |
| Primary text, card title | `text-fg` |
| Subtitle, values, secondary text | `text-fg-secondary` |
| Field labels, captions, "Not set", sub-column notes | `text-fg-tertiary` (never `fg-muted` on the card face) |
| Primary button | `bg-button-primary hover:bg-button-primary-hover text-on-primary` |
| Active tab underline, active segment | `border-primary`; `bg-primary text-on-primary` with `ActiveMark` |
| Selected card, open-panel button, active Show chip, drop target | `border-info` with `bg-primary/20` fill |
| Overdue border and text | `border-danger`, `text-danger-on-tint` |
| Stale text, over-limit count, lane WIP over | `text-warning-on-tint` |
| Over-limit meter, drop-blocked border | `bg-warning`, `border-warning` with `bg-warning/20` |
| Track done | `text-success-on-tint` on `bg-success/20` |
| On-track square in a collapsed strip | `bg-primary-emphasis/60` |
| Link | `text-info` |

Column and lane tints come from the user-assigned column or lane color: 10% of the color as the fill and 30% (column) or 35% (lane) as the border, over the page background. Add one helper for this next to `colorChipStyle`, and pin text contrast on the tint for a sample of the RGB cube in both themes, as `colorContrast.test.ts` does for label chips. Text on a tinted band or header is `text-fg` and `text-fg-secondary` only.

Sizes:

- **Radius:** 8px on panels, cards and wells, pill on chips, 4px on track chips.
- **Spacing:** grid gap 8px; lane sections 10px apart in the canvas (shipped at 4px between wrappers with a `py-2` band after the #2434 density pass, a deliberate departure); card padding 10px; card rows 7px apart.
- **Type:** lane name 17px semibold; column name, card title 13px semibold; card subtitle, fields, status 12px; chips 11px semibold; body 14px.
- Smallest text is 11px and only on chips. Where the type scale in § Typography has no exact step, use the nearest step.

## What the API must return

All additive.

- A per-board choice of the number field to roll up per lane (#2275): `Board.swimlane_rollup_field`, summed client-side from the card values. The per-lane WIP limit reuses the existing `Swimlane.wip_limit` (#1150), so it needs no new data.
- Sub-column structure and each card's gate position (#1102).
- Track definitions, per-card track states and per-lane "not applicable" exceptions (#1920).
- Per-card time in each column for the peek. Check whether the analytics drill-down endpoint already covers it before adding one.

## What changes for existing features

- **No Classic fallback.** The owner ruled on 2026-11-14 that, with no installed users to protect, the redesigned board is the only board in 1.3. The preset ids stay valid because they are stored in `Board.default_preset` and in `?preset=` links; Classic stops having its own rendering (#2279).
- **Presets** keep bundling pinned fields, density, overlay and default filter. The picker moves into the View menu.
- **History** is not a tab: #2763 removed it (see § Toolbar and header). Archived cards move from the toolbar to the Activity drawer.
- **Swimlane label panel** and its popover are replaced by the lane band.
- **#871** is implemented as drawn here.

## Rules to rewrite

Each child issue rewrites the frontend UI conventions section it replaces (in `frontend/CLAUDE.md` or the `frontend/ui-conventions/` topic file its index line names), in the same MR as the code:

| Section | Issue |
|---|---|
| § Board navigation bar; picker placement in § Board presets | #2269 |
| § Column headers; § Board grid cells | #2270 |
| § Swimlane label panel | #2271 |
| § Cards; § Card density; § Card border urgency tint | #2272 |
| § Card detail sheet placement, if the peek changes it | #2273 |
| § Empty states; § Placement limits on the board | #2276 |
| Classic rules in § Board presets | #2279 |

## Fidelity check

The goal is that the built board matches these screenshots in structure, tokens and layout. A mock and a real build never match pixel for pixel (fonts, real components), so the check has three layers:

1. **Fixture.** Seed one board from `board-redesign/sample-board.json` (3 lanes, 7 columns, 29 cards, Discovery split in two with two tracks). Every screenshot on this page uses that data.
2. **Assertions.** Each child issue adds tests for the rules it implements: for example only overdue cards carry `border-danger`, the count line reads "8 / 6 over" when over the limit, a collapsed lane renders one square per card, the grid template gives a split stage two tracks.
3. **Side-by-side review.** The implementing MR captures the same state at the same viewport from the fixture with Playwright (1440px dark and light; 390px for phone) and shows each next to its reference PNG. `ux-review` signs off row by row against the [review checklist](#review-checklist). After sign-off the captured image becomes the pinned baseline (`toHaveScreenshot`) in `e2e/board-redesign.spec.ts`, so later changes that drift fail CI (#2279).

## Not part of this design

- A different column structure per swimlane.
- Lead time, forecasting or any analytics panel on the board.
- Pricing, sales concepts or any domain meaning in the product: the sales pipeline is sample data only.

## Decisions

Owner decisions, 2026-11-14:

- This design is the standard for the Board view; other board designs conform to it.
- Sub-columns for ordered steps and track chips for parallel facts.
- Lanes cannot change column structure; a lane may mark a track not applicable.
- History stays a full tab; the Activity drawer is the quick look. *Superseded by #2763: History is a full view with no tab.*
- No Classic fallback in 1.3.

Evidence and its limits: a simulated persona panel (not user research) and desk research informed the History and per-lane decisions. The real usability baseline (#1590) has not been run.

Decided in #2275: the lane WIP limit reuses #1150's `Swimlane.wip_limit`, and the rollup is a number field stored on the board (stale ids kept when the field is retyped, nulled when deleted), computed client-side. Open for `architect`: how tracks are stored (#1920).

Decided in #2433: Comfortable stays the default card density for new boards; measured heights are in [ADR 0016](../adr/0016-default-card-density.md#default-card-density).

## Review checklist

For `ux-review` and `completeness-check` on the implementing MRs:

- [ ] The header row holds Live, Activity and Board actions ⋮ (#3122); the toolbar row holds the tabs (Board, Summary, Analytics, Lens where connected; or `● Board ▾` in their spot while folded), quick filters, Filters, the lane controls, View, the counts (no Add column control, #3336). History is reached from Activity, Board actions, `h` or the palette
- [ ] One grid template drives headers, cells and collapsed strips; a split stage takes one column's width per sub-column
- [ ] Column names stay on one line and truncate with an ellipsis (#2389); the count line matches [Column headers](#column-headers)
- [ ] The lane band replaces the label panel and wraps without sideways scroll
- [ ] Only overdue cards have a colored border; stale is warning text with a clock icon
- [ ] Card rows appear in the order in [Cards](#cards); on-track cards have no status line
- [ ] Show chips filter cards while column and lane counts stay whole
- [ ] A collapsed lane shows one square per card in the right column and sub-column
- [ ] The peek lists every custom field and marks empty ones "Not set"
- [ ] Track state is carried by icon and fill, not color alone
- [ ] All six states render as in `board-states.png`
- [ ] Every drag state renders as in `components.png`
- [ ] No sideways page scroll at 390px; targets are at least 44px there
- [ ] Light and dark themes pass the contrast rules in `frontend/CLAUDE.md`
- [ ] The replaced frontend UI conventions section (`frontend/CLAUDE.md` or its topic file) is rewritten in the same MR

## Artboard sources

`docs/development/board-redesign/artboards/` holds the design canvas files as published. `Main.dc.html` is the board; `Peek`, `Light`, `Overview` and `Activity` load it with different settings. `Mobile`, `Components`, `Menus`, `BoardStates` and `Stages` stand alone.

They are reference material for copy, order and spacing, not code to port: they are excluded from the docs site and need the canvas runtime to render.

Note: the swimlane band's `+N`/`Less` expansion in these artboards is superseded by #2354 (the aligned grid, behind "Show N more" since #2439 / #2658).

## Toolbar and header (#2926)

Phase 1 of the board chrome rework.

- Tier 2 of the board toolbar is one row (mode switch, Lanes, Show chips, count and Clear, Collapse all, Filters, View, then the end slot: admin-only **+ Column** (#3025), else an empty spacer), which replaces the old view, lane-order and quick-filter rows; it is one line at 1280px and wider and puts the chips on a second line below that.
- Column headers are always compact (36px, or 56px with sub-columns) and lane bands are one 38px line that sticks under the headers until the next lane's band pushes it off.
- Lane fields and the other details moved behind a `Details` toggle.

The rules are in `frontend/ui-conventions/shell-and-navigation.md` § Board toolbar row and `frontend/ui-conventions/board-grid.md` § Compact column headers and sticky lane bands.

Phase 2 (#2927) collapses the tabs row on scroll; phones are #2909. Since #3122/#3123 the end slot is gone: the header holds Live, Activity and Board actions, and the toolbar row is the one measured row in § Toolbar and header.

## Tabs row collapse (#2927)

Phase 2 of the board chrome rework, from the "Board Toolbar Options" canvas, Stack 5d:

- Flow-1 at the top: app bar, tabs row, the toolbar row with its empty reserved end slot, then 56px headers and the sticky lane band, 196px above the board.
- Flow-2 scrolled 60px: no change.
- Flow-3 past 120px: the tabs row is gone and the end slot shows `● Board ▾`.
- Flow-4: the Board menu open.

The owner signed off on changing the top-chrome skeleton on 2026-12-06. While you work deep in a long board the tabs row (about 40px) collapses into the toolbar's end slot and comes back near the top.

The rules (thresholds, what counts as scrolling, freeze and forced-expanded conditions, the menu's groups, the first-collapse hint) are in `frontend/ui-conventions/shell-and-navigation.md` § Tabs row collapse; extend them there first. Phones never collapse (#2909). The occasional-user test runs after implementation and before 1.3 GA.

Since #3123 there is no end slot and tier 1 is no longer a row: the scroll collapse folds only the tabs, and `● Board ▾` takes their spot at the start of the toolbar row.

## Phone toolbar and Lens on a phone (decided, #2909; superseded by #3126)

**Superseded 2026-12 by #3126** (epic #3121): the phone header is two lines and the toolbar is equal-width tabs, then a wrapping row of labeled **Filters**, **Lanes** and **View** buttons that open bottom sheets; there is no separate Show, Lanes or Show-chips row. The current rules are in `frontend/ui-conventions/shell-and-navigation.md` § Phone board header and toolbar. The #2909 record below is kept for history.

Owner decision 2026-12-13: the current phone design stays, and it is the decided design, not an open question. It confirms the one-row decision of 2026-11-20 (§ Phone width).

- **Tier 2 does not render below the phone breakpoint** (`BoardView.tsx`, the `!isPhone` guard on `board-controls`). Tier 2 is not wrapped onto a phone toolbar row, and there is no plan to wrap it onto one. The phone draws its own Lanes row and Show row instead (below); only the board totals are hidden there.
- The phone board toolbar is one row: the tab strip, then Filter, Live (only when not healthy), Activity and Board actions. View options are reached through the Filter sheet; Export board and Board settings are Board actions items (#2907, #3122).

    The Cards / Children / Matrix switch keeps its own row above the tabs, and the phone board draws its own Lanes order row and Show row above the column picker. The Show row holds the chips (All cards, Overdue, Stale, Due soon) and **Collapse all lanes** / **Expand all lanes** (`ShowChips`, `phone`); the board totals (swimlane, column and card counts) are hidden.
- **Lens on a phone** keeps the `lens-toolbar` controls on their own full-width row under the board toolbar. The row wraps instead of scrolling sideways; `e2e/lens-toolbar.spec.ts` asserts no sideways scroll at 390px.
- Do not add new phone toolbar controls for tier 2. A change to this layout needs a new owner decision.

## Artboard comparison (2026-12, #2278, #2909)

Rendered comparison, not a code reading: the build was captured with the `board-redesign.spec.ts` fixture (`e2e/fixtures/redesign-board.ts`) through Playwright on macOS arm64 at 1440px dark and light and at 390px, and each capture was set next to its reference PNG (`board-dark.png`, `board-light.png`, `stages-settings.png`, `board-phone.png`) and the pinned CI baseline.

The toolbar was compared against the #2926 and #2927 designs (one toolbar row; `● Board ▾` in the end slot on collapse), not the older two-tier artboard. The "Board Toolbar Options" canvas is a private artifact and was not readable from the implementing session, so the toolbar rows rely on the #2926 and #2927 issue text and the reference PNGs.

Owner decision 2026-12-13: these evidence substitutes are accepted.

1. Stage settings at 1440 light was checked against light tokens; no light reference image exists, because `Stages.dc.html` has no light variant.
2. The #2909 toolbar was compared against the #2926/#2927 issue text and the reference PNGs, not the private toolbar canvas.
3. The 1440 light collapsed toolbar state was not captured; its layout does not depend on the theme.

Stage settings is pinned at 1440 dark and light, as dialog-only shots of the Column settings dialog's Stage section scrolled to the top (`stage-settings-dark.png`, `stage-settings-light.png`) and to the bottom, tracks and swimlane exceptions (`stage-settings-dark-tracks.png`, `stage-settings-light-tracks.png`), in `e2e/board-redesign.spec.ts` (#2278).

Classification: **fix** (fixed in this MR), **record** (needs a design call or is larger than a small fix; left as is), **intentional** (a later decision supersedes the artboard), **match** (no difference).

| Region | Viewport | Difference from the artboard | Class | Resolution |
|---|---|---|---|---|
| Stage settings | 1440 dark; light checked against light tokens (no light reference, owner-accepted 2026-12-13) | The "Which tool?" text links under the Sub-columns and Tracks hints rendered at the panel's base size, larger than the `text-xs` hint they end | fix | `className="text-xs"` on both links (`StageSettingsPanel.tsx`) |
| Stage settings | 1440 dark; light checked against light tokens (no light reference, owner-accepted 2026-12-13) | A Column settings dialog section ("Stage", from the column menu's "Column settings…") in one column, instead of an inline three-column panel titled "Discovery stage settings" | intentional | Shipped as the dialog's Stage tab (#2278, !1954), now a section (#3115); the artboard's own note says it opens from the column menu |
| Stage settings | 1440 dark; light checked against light tokens (no light reference, owner-accepted 2026-12-13) | ↑ / ↓ reorder buttons beside each sub-column; "Remove" text buttons instead of × icons | intentional | Reorder is #2368 (§ Stage settings notes it is not in the image); a text Remove is a named target |
| Stage settings | 1440 dark; light checked against light tokens (no light reference, owner-accepted 2026-12-13) | "Add sub-column" and "Add track" are text buttons; the artboard draws bordered buttons | intentional | Owner decision 2026-12-13: they stay text buttons |
| Stage settings | 1440 dark; light checked against light tokens (no light reference, owner-accepted 2026-12-13) | No "Every track must be done to reach Ready for demo" checkbox; the third group is "Swimlane exceptions" with lane and track selects | intentional | The rule is "not built yet, #1920" (§ Stage settings); enforcement moved to Entry requirements (the column menu's "Entry requirements…") |
| Stage settings | 1440 dark; light checked against light tokens (no light reference, owner-accepted 2026-12-13) | Hint copy longer than the artboard (#2542 point-of-choice hints, the sub-column minimum, what removal does) | intentional | #2542, #2832 |
| Stage settings | 1440 dark; light checked against light tokens (no light reference, owner-accepted 2026-12-13) | Footer is Cancel then Save (the dialog's one save since #3116), right-aligned; the artboard draws Save stage first, left | intentional | The app's modal footer: right-aligned, the Quiet Cancel then the primary (`ModalWrapper` dialogs; `frontend/ui-conventions/overlays-and-menus.md`) |
| Split column header | 1440 dark, light | Sub-header reads "In discovery 5 · Ready for demo 3 waiting" on one line; the artboard reads "5 working" and draws the count on a second line | intentional | #2926: stats share the name line; "working" stays in the accessible sentence (`ColumnHeader.tsx`) |
| Split column header | 1440 dark, light | Over-limit count is "⚠ 8/6", not "8 / 6 over" | intentional | #2926 |
| Split cells | 1440 dark, light | Dashed divider in every lane, both sub-column cells aligned with the header | match | — |
| Track chips | 1440 dark, light | Not-applicable chip text is `fg-secondary` (artboard: tertiary); open chip text is `fg-secondary` with a `line-boundary` edge (artboard: `fg` with `line-strong`) | intentional | Contrast: tertiary on `bg-surface-hover` is 4.04:1 in dark (`frontend/CLAUDE.md` § `fg-muted`); tones are fixed in `ui-conventions/board-grid.md` (track chips) and shared with dimension chips |
| Card face | 1440 dark, light | Aging tint fills stale cards, "Deal value: $27k" bordered pinned field, avatar on its own row, a cell count in the first card's corner | record | Card layout is #871's scope, not this pass |
| Toolbar row | 1440 dark (macOS system-ui) | The row is wider than 1440px in the macOS font, so controls wrap to a second line | record (defect, #3077) | Fixed by the measured give-way order (#3123) |
| Toolbar row | 1440 dark, light | No "Show" label or All cards chip, no swimlane and column counts, Filter and View in the toolbar row rather than the tabs row | intentional | #2763, #2926 |
| Tabs row collapse | 1440 dark | `● Board ▾` takes the end slot after scrolling, with the first-collapse hint | match (layout) | See the toolbar overflow row above for the macOS wrap |
| Lane band | 1440 dark, light | Band fields start well after the name, leaving a gap; the artboard puts them right after the name, health, Focus and the lane menu | intentional (#3078) | Cause: hidden lane actions keep their space (#2353) |
| Lane band | 1440 dark, light | Name is 15px semibold; the artboard draws it larger and bold | intentional | #2926 (`board-grid.md` § Lane bands: "15px, was 17px") |
| Lane band | 1440 dark, light | Drag handle and "Details ▾" on the band; no "+N" chip | intentional | `board-grid.md` § Lane bands (handle, `Details`); "+N" is superseded by "Show N more" (§ Artboard sources note, #2354) |
| Lane band | 1440 dark, light | The lane WIP line shows only when the limit is violated; the capture has no "$413k open" rollup on the band | intentional | The WIP line is violated-only by design (`board-grid.md` § Lane bands) |
| Phone header and tabs | 390 dark | The board name truncates to two letters beside the header controls; the tab strip's last tab is cut by the Filter button | record (defect, #3079); fixed by #3126 | #3126 gives the board name its own header line (two lines, clamped) and makes the tabs equal-width, so neither is cut; `e2e/board-phone.spec.ts` asserts both at 390 and 320 |
| Phone toolbar | 390 dark | No tier 2 row; Show switch above the tabs; Lanes and Show rows above the column picker | intentional; superseded by #3126 | Owner decision 2026-12-13 (§ Phone toolbar and Lens on a phone) |
| Phone header | 320 | Notifications stays on header line 2 below 360px, where the issue moves it into the drawer; Live's word goes `sr-only` there instead (its dot stays) | intentional (#3126) | Notifications stay one tap away at every phone width and line 2 still fits at 320px; `e2e/board-phone.spec.ts` asserts the bell on line 2 at 390 and 320 |
| Phone lane band | 390 dark | Band carries a second line of fields, "Show N more", WIP, the contrast toggle, + Add card and Lane actions; taller than the artboard's band | intentional | #2329 (§ Phone width) |

**Yes, but:**

- **Stage settings ("Which tool?" links):** the same pattern in `AddChildDialog.tsx` (Which tool?, About planned children) was fixed with it. Pinned in `stageSettingsPanel.test.tsx` and `addChildDialog.test.tsx`; rule in `frontend/ui-conventions/shell-and-navigation.md` § In-app help links.
- **Toolbar row (macOS wrap):**
    - With the fixture's labels ("Lanes (shared): Board order", "Go to lane", "+ Column"), **+ Column** and, collapsed, **● Board ▾** wrap. The CI baseline (Linux font) fits on one line.
    - Its class is record (defect, #3077); the give-way was added by #3123, and one row is asserted at 1280 and 1440 once #3124 and #3125 moved the lane controls and the mode switch out.
    - #3123 added the measured give-way order; the one-row assertion at 1280 and 1440 in `e2e/board-toolbar-give-way-3123.spec.ts` is live now that the lane controls (#3124) and the mode switch (#3125) have left the row.
    - Originally it contradicted #3025 ("stays one line") and #2927 ("last element of the first line at every width"). Tracked as #3077, a regression of #3025 and #2927; resolved by the measured give-way order (#3123) rather than a label breakpoint, with Go to lane and the mode switch moved into the Lanes and View menus (#3124, #3125).
- **Tabs row collapse:** since #3123 Board ▾ takes the tabs' spot at the start of the row; there is no end slot.
- **Lane band (gap after the name):** Focus, Copy link and the lane menu are hidden until hover or focus but keep their space (#2353: actions beside the name, no layout shift), so the fields still follow them in the documented order. Not the #2354 aligned grid. See `frontend/ui-conventions/board-grid.md` § Lane bands; pinned by `e2e/swimlane-field-tiers.spec.ts`.
- **Lane band (WIP line and rollup):** the rollup renders when a rollup field is set (`SwimlaneRow.tsx`, #2275); its absence in the capture comes from the fixture, which never sets `swimlane_rollup_field` (`e2e/fixtures/redesign-board.ts`).
- **Phone toolbar:** #3126 replaced it with labeled Filters, Lanes and View sheets and the quick filters in the toolbar, with no separate Show, Lanes or Show-chips row (#3124 keeps Collapse all in the Lanes sheet only).
