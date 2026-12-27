# Use the board toolbar

What is on the toolbar, and what happens when the window is narrow.

Part of [Board layout](board.md).

## Board toolbar layout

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

**Filters**, **Lanes** and **View** each open a bottom sheet titled like the button, with a **Close** button. Go to lane, Sort lanes by and Collapse all are in **Lanes** (before, they were a row of their own under the toolbar). Show as, density and the other display options are in **View** (before, they were reached through **Filters**). Lane value filters are in **Filters**.

**The board toolbar** holds what you see: see [The board toolbar](#the-board-toolbar). On Summary, Analytics and Lens it holds the tabs and that tab's own controls.

**View menu**, in order:

1. <span class="vb-version" title="Added in 1.3">1.3+</span> **Show column rules** (everyone but board admins, who always see the rules). It appears only once a column has its own stale threshold, "never stale" or entry requirements (your saved choice is kept while hidden). It shows on and locked while **Always show column rules** is on, and on a phone is also the first item in **Board actions** ⋮ on the Board tab (it is not listed on Summary or Analytics, or in Children, Matrix or Relations view, where no column rules are drawn; your choice is kept).
2. **Show as** (**Cards**, **Children**, **Matrix** or **Relations**, only when the board offers more than one; <kbd>M</kbd> cycles them), with a line saying what Children view shows. When filters are on, it also says which ones a view won't apply ("Won't apply: priority, quick filters."); they are still on when you return to Cards view.
3. **Preset**, card density and card layout (Expanded or Compact), the last two each with a line saying what it changes.
4. **Overlay** (the select reads its current value, "None" by default), then <span class="vb-version" title="Added in 1.3">1.3+</span> **Show what needs attention** (Cards view only, off by default), which adds [a line of cards to act on](analytics-needs-attention.md#on-the-board) under the toolbar.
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

<a id="swimlanes"></a><a id="sort-swimlanes"></a><a id="swimlane-limits"></a><a id="swimlane-default-team"></a><a id="swimlane-rollup"></a><a id="swimlane-focus-mode"></a><a id="dimension-matrix"></a><a id="child-cards-setting"></a><a id="what-a-parent-card-is-called"></a><a id="parent-card-child-side"></a><a id="default-child-board-and-add-child"></a><a id="planned-children"></a><a id="children-tab-parent-side"></a><a id="children-mode"></a><a id="child-cards"></a><a id="planned-child"></a><a id="extension-sections-in-card-details"></a><a id="cards"></a><a id="card-density"></a><a id="show-chips"></a><a id="personal-density-override"></a><a id="card-peek-sheet"></a><a id="card-detail-panel"></a><a id="card-peek"></a><a id="drag-and-drop"></a><a id="touch-screens"></a><a id="phone-layout"></a><a id="board-panning"></a><a id="bulk-card-operations"></a><a id="notifications"></a><a id="right-click-to-add"></a><a id="card-actions-menu"></a><a id="card-layout"></a><a id="overdue"></a><a id="checklist"></a><a id="filter-panel"></a><a id="filtering"></a><a id="lane-filters"></a><a id="text-operators-and-wildcards"></a><a id="url-serialized-filter-state"></a><a id="saved-filters"></a><a id="grid-overlays"></a><a id="how-a-cell-is-shaded"></a><a id="dwell-time"></a><a id="notes"></a><a id="board-presets"></a><a id="choosing-a-preset"></a><a id="modified-and-reset"></a><a id="sharing-a-preset-link"></a><a id="board-default-preset"></a><a id="views"></a><a id="history-view"></a><a id="filters"></a><a id="detail-panel"></a><a id="archive-and-restore-events"></a><a id="board-settings"></a><a id="board-member-management"></a><a id="board-sharing"></a><a id="how-fresh-the-public-view-is"></a><a id="enabling-a-share-link"></a><a id="rotating-a-share-link"></a><a id="when-a-share-link-ends-automatically"></a><a id="what-the-public-view-shows"></a><a id="revoking-a-share-link"></a><a id="rate-limiting"></a><a id="api"></a><a id="export-import"></a><a id="export"></a><a id="export-audit-history"></a><a id="board-settings-in-a-json-export-since-13"></a><a id="import"></a><a id="choosing-what-to-import"></a><a id="dates-on-import"></a><a id="sub-columns-and-tracks-13"></a><a id="filtering-by-sub-column-and-track-state"></a><a id="sub-columns-and-tracks"></a><a id="stage-settings"></a><a id="keyboard-shortcuts"></a>

## The board toolbar

On the Board tab the toolbar is one measured row that gives way step by step (below) instead of wrapping. It fits on one row at 1280px and wider; a narrower window or a wider system font makes it give way, and only past the last step does it wrap. From left to right:

- **Board**, **Summary** and **Analytics** (and **Lens** when connected): the view tabs. While they are tucked away (below), **● Board ▾** sits in the same spot.
- **Overdue**, **Stale** and **Due soon** are quick filters with whole-board counts. Several can be on at once (1.3+); click a chip again to turn it off.
- **Filters**, which opens the [Filter panel](filtering.md#filter-panel), with a count while any filter is on.
- **Lanes** opens the [Lanes menu](swimlanes.md#the-lanes-menu), the one home for **Go to lane**, **Filter by lane…**, **Sort lanes by**, **Collapse all** / **Expand all** and **Hide lanes with no matching cards**. While a personal sort is on, the button reads **Lanes (only you):** and the sort, for example **Lanes (only you): Sorted by Priority ↓**, and the line under the toolbar says only you see it.
- **View**, which opens the View menu. Its first item is **Show column rules** (1.3+, everyone but board admins, and only in Cards view, once a column has a rule of its own: the other views do not show column rules, so the item is not listed there); then **Show as** switches **Cards / Children / Matrix / Relations** when the board offers more than one (<kbd>M</kbd> cycles them). On a board whose cards have children the button reads **View · Children on 4 boards**, or **View · Children on other boards** when more than one lane has children on other boards and no exact count is known.
- The count reads **N cards · L lanes · N in progress**, or **Showing X of N** while a quick filter is on, with **Clear** to turn the quick filter off. Clear does not touch the Filters panel.

<a id="when-the-row-runs-short"></a>

**When the row runs short,** because the window is narrower or your system font is wider, the controls give way one step at a time, in this order, and come back in reverse as room returns:

1. The count shortens to **N cards** (point at it for the full text).
2. The View button's children hint shortens to a badge: the children glyph and the count (only the glyph when there is no exact count).
3. The quick filters show only their glyph and count (point at one for its name).
4. The view tabs take their own line above the row.
5. The count hides.

**Filters**, **Lanes**, **View** and **Clear** never give way. Phones keep their own toolbar. The same order is listed under **Board** in the [Keyboard shortcuts](keyboard-shortcuts.md) dialog (<kbd>?</kbd>).

Nothing that gives way loses its reach, with one exception: until the last step the count's full text stays in its tooltip and its accessible name. At the last step the count is hidden. Only the unfiltered total, including "N in progress", stays in the summary line at the top of the **Lanes** menu; while a quick filter is on, the filtered count is not shown at that step.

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
