# Compare checks across cards in the matrix

<a id="read-dimension-fields-as-a-matrix"></a>

The matrix shows one row per card and one column per [check](dimension-fields.md#dimension-fields-13), such as a security review. The API calls a check a dimension.

## Matrix view

<a id="dimension-matrix"></a>

<span class="vb-version" title="Added in 1.3">1.3+</span>

Matrix view is a view of the **Board** tab, beside **Cards** view, **Children** view and [**Relations** view](card-relations.md#relations-view). It has one row per card and one column per check, so you can see patterns across cards, such as which cards have no plan owner on a check, where one check is stuck, or how many cards are blocked on the same thing. It is read-only.

- **Opening it.** Pick **Matrix** in **View › Show as**, or press <kbd>M</kbd> until it shows.
    - Matrix appears once the board has at least one [check](dimension-fields.md), for every role and on a phone too. A board admin sets one up in Board settings › Card fields.
    - Until then **Show as** offers no Matrix, <kbd>M</kbd> does not switch to it, and a remembered or linked Matrix view opens on Cards (the remembered choice is kept).
    - `?layout=matrix` links to it, and the choice is remembered per board in your browser.
- **Rows.** The pinned first column shows the card title, then its column, the assignee's initials, "N children" on a parent board, and its health. Health is "N need attention" (warning icon) when a check is open and its plan's target date has passed, else "Sitting N d" when no check has changed for the card's column's [staleness threshold](notifications.md#staleness-threshold) (never in a done column or a column set to never go stale), else "Moving".
- **Cells.** Each cell shows the check's state name, its age ("Today", "3 d") and, while open or not set, the plan owner's initials or **Unassigned**.
    - The four resolutions differ by shape, not only color: **Open** (ring), **Done** (check, green tint, owner hidden), **Not applicable** (dash, stripes) and **Not set** (dotted ring, dashed border, aged from when the card entered its column).
    - A cell the lane marks not applicable reads "Not applicable" with "Lane rule" in place of the age.
    - An open or not-set cell unchanged for the board's staleness threshold or more is **stale** (clock, amber); this uses the board's number, not the column's, so it can differ from the row health.
    - A lock shows when a later column's [entry requirements](entry-requirements.md) include the check, the cell does not meet them, and that column is set to **Block** or **Hard**. A **Warn** column lets the card in, so it shows no lock.
    - **Hide key** hides the legend.
- **Headers.** Each check's header names the columns whose entry requirements use it ("Entry to Demo", or "No entry requirement"; requirements that are turned off are not named), a sort button that cycles **Oldest in state**, **State** and off. Each header also has four counts ("12 open · 20 done · 5 n/a · 3 not set").
    - Counts cover every card matching the filters, not just the loaded page, and ignore the check's own count filter.
    - Selecting a count filters the matrix to that resolution with a toolbar chip (select again to remove); a zero count is disabled.
    - When that check's Filter panel row also picks exact choices or another operator, the matrix can't apply it, so counts are disabled and the header says "Set in Filters with other options".
- **Toolbar.**
    - **Sort**: Board order (default), Needs attention first, Sitting longest first (ranked by raw days since the last check change, so a "Moving" row can still lead), or one check by Oldest in state or State; ties keep board order.
    - **Group**: Column (default; each group says how many cards are not ready for the next column, for example "Entry to Demo: 4 of 10 not ready"; a **Warn** column counts, requirements that are turned off do not), Swimlane (each group names the checks the lane marks not applicable) or None.
    - **Checks**: show, hide and reorder columns ("Checks 4 of 5"); hiding one drops its sort, but its filter stays applied with its chip.
    - "Showing 12 of 40 cards" is announced politely.
- **Default scope and remembered view.** The matrix opens on **Only outstanding checks**: cards with at least one shown check open or not set.
    - **Show everything** (or the toggle) lists every card; when nothing is outstanding the matrix says "Every card is ready".
    - Sort, group, the shown checks and their order, and the scope are remembered per board in your browser; **Reset view** restores sort, group and the checks.
    - When grouped by column, a group that is not ready for the next column names the checks behind it ("needs Technical fit, Security").
- **Filters.** The matrix honors the Filter panel's search, assignee, label and priority rows and each check's **Resolution**, **Unassigned** and **Stale** filters.
    - The header counts toggle those same filters: a selected count shows as a filter chip in the matrix toolbar and in the Filter panel, clears from either, and is saved with a [saved filter](saved-filters.md).
    - The toolbar builds the same chips as the Filter bar: one for the check's states, one for Unassigned and one for Stale, and each chip removes only its own part.
    - Sorting, grouping and filtering all run on the server.
- **Large boards.** The matrix loads 50 cards at a time; **Show 50 more** continues in the same order and moves focus to the first new row. If a page fails to load, the loaded rows stay and **Retry** takes its place. When the server is busy the matrix tries again by itself after a few seconds, and the rows on screen stay; while you wait for a first load or a further page it says "Analytics is busy. Trying again shortly." If a live update still can't be read, a line above the rows says "Couldn't refresh. These cards may be out of date." with a **Refresh** button, until a later read succeeds. Many checks scroll sideways inside the matrix with the card column pinned.
- **Live updates.** The matrix re-reads its rows in place as cards change, and once after the connection comes back from a drop. Your loaded rows, scroll position and focus stay.
- **Drill-down.** Selecting a cell opens a peek panel over the matrix, without moving the grid.
    - The panel shows the card's lane and column, title, first description line and attention line, then **Checks** with "2 of 4 done · 1 needs attention · 1 not applicable" (not applicable is left out of the total).
    - The check you opened shows In this state, Owner (or Unassigned), Next action and Target date ("Nov 20, passed"); the others are one line each.
    - **Previous** and **Next** step through the rows, **Open card** opens the card sheet for edits, and **Back to matrix** or Escape closes the peek and returns focus to the cell.
- **States.** "No cards match these filters" keeps the headers and offers **Clear filters**. While loading, the headers draw from the field list and the rows are placeholders. "Couldn't load the matrix" offers **Try again** and **Back to Cards view**.
    - **Too slow:** a read that runs past the server's time limit says "This took longer than the server allows. Ask your administrator." with no **Try again** or **Retry**, since the same read would likely run as long again.
- **On a phone.** Below 600 px the matrix is a list: a button per check picks the one in focus, with its counts and "Showing 40 cards · grouped by column · Security review in focus" under them. Each card shows the focused check's state, age and owner in full and the others as marks (a check mark for done, ○ open, – not applicable, ◌ not set); tapping a card opens its card detail.
- **Keyboard and screen readers.** The matrix is a read-only grid with one Tab stop: arrow keys move by cell. Home and End go to the row's ends, Ctrl+Home and Ctrl+End to the first and last cells, Page Up and Page Down move about ten rows (Page Down on the last loaded row loads the next page), and Enter or Space opens the peek. Group header rows are skipped. Each cell is announced as the check, then the text the cell shows (state, then age or "Lane rule", then the owner's initials), then resolution, age in words, stale, owner, what it blocks, and the card. The shown text stays together in the name, so speech-input users can select a cell by reading it.
- **Filters in the matrix.** The matrix applies the Filter panel's search, assignee, label (with **All / Any**), priority, due date (presets and Custom range), blocked only, planned, the lane filter (as the lanes it keeps), **Match filters with: Or**, and each check's Resolution, Unassigned and Stale.
    - "Due today" and "Due this week" use your time zone, as in Cards; "Overdue" uses the instance's date in both.
    - When it can't apply an active filter it says "Not applied in Matrix view", names it with the reason, and adds "Results may include cards these would hide." That includes quick filters (Overdue, Stale, Due soon) and a column's stale filter. **View > Show as** says the same before you switch, and the filters are still on when you return to Cards view.
    - With **Match filters with: Or**, when another card filter is left out, it says "Results may leave out cards that match only these." instead. A lane filter always narrows, even under Or, and the note says both.
    - It can't apply:
        - card fields set to an operator or exact choices, sub-columns, column checks and entry requirements (each "works only in Cards")
        - parent and parent lane ("depends on which boards you can open")
        - a lane filter that keeps more than 100 lanes
    - When filters it applies leave no cards, it says "No cards match these filters" and offers **Clear filters**.

!!! note "Not in this release"
    Nested child rows are not yet available.
