# Look up what each filter matches

The filter bar, the values each filter takes, and the line that says how your view differs.

**Why it matters:** you can tell why a card is or is not on screen.

## Filtering

Click **Filters** to open the [Filter panel](filtering.md#filter-panel), then turn on its **Filter bar** switch for the full bar. Press `f` to toggle the bar directly, or `/` to open it with the search input focused. Filters apply client-side (no round-trip) and stack: all conditions must match by default (see [Match all or any](filter-sharing.md#match-all-or-any)).

| Filter | Options |
|---|---|
| Search | Card title, description, assignee name, label names and (1.3+) the custom-field values shown on the card (see below) |
| **My cards** | Quick filter — shows only cards assigned to the current user |
| Assignee | Any board member, or "Unassigned" |
| Labels | One or more labels. A card must have all of them (default) or, with [**Any**](filter-sharing.md#labels-all-or-any) (1.3+), at least one |
| Priority | One or more of low / medium / high / urgent |
| Due date | None set · Overdue · Due today · Due this week · **Custom range** (1.3+) |

Other filters are documented with their features: [Blocked](blocked-cards.md#show-blocked-only), [Planned](planned-children.md#planned-children), [Parent and Parent lane](children-tab.md#children-tab-parent-side), [custom fields](custom-fields.md#filtering-by-custom-fields), [Entry requirements](entry-requirements.md#on-the-board), and [Sub-column and Column checks](sub-columns.md#filtering-by-sub-column-and-track-state).

**My cards and Assignee** (yes, but):

- **My cards:** click the **My cards** button in the filter bar to toggle. Active state is indicated by a blue highlight on the button.
- **Assignee:** board admins also get **Needs reassignment**, for cards whose assignee can no longer be assigned (Cards view only; see [Needs reassignment](needs-reassignment.md#on-the-board)).

**Search** (yes, but):

- Custom-field values (1.3+) match text and URL as written, a dropdown choice by its text, each multi-select entry on its own, a number as formatted (for example `$33,000`) or as stored, and a date in your date format or as stored (`2026-03-07`). Checkbox fields are not searched, and a value whose field has been deleted never matches. These are matched in your browser from loaded cards, so a card found only by a field value appears alongside the server matches.
- Text search runs on the server and fetches every match in pages of 200 (up to 5,000). Beyond that, a notice says "Showing the first N of M matches", so cards are never hidden silently. The same notice appears if a later page fails to load (for example, rate limiting), showing the matches so far.

**Custom range** (yes, but):

- **From** and **To** are both included; leave one empty for "from" or "until" a date. A card with no due date never matches, and a From after To matches nothing (the editor says so).
- A range and a preset never apply together: picking one clears the other. Range dates are calendar dates, compared with the card's due date as written.
- The range is one removable chip ("Due Mar 1, 2026 – Mar 31, 2026"); the bar's **Due date** control reads "Due date: Mar 1, 2026 – Mar 31, 2026" and shows as active. It travels in the URL as `f_due_from` / `f_due_to` (YYYY-MM-DD) and is kept in saved filters.

**Using the bar:**

- **+ Filter** picks a filter and reveals its dropdown, which collapses when closed; a badge counts filters with a value. Set values show as removable chips (e.g. `backend ×`); **×** clears only that one. **Clear all** resets everything.
- The **Filters** button has an active-count badge, with "24 of 61 cards" beside it whether the bar is shown or hidden.
- **One line, edit in place, undo (1.3+).** Controls and chips each stay on one line; the bar slides open and closed (instantly with reduced motion).
    - On a narrow window the search box shrinks first, then the controls scroll.
    - Saved filter buttons and chips that don't fit collapse into **+N more**, which opens the panel on the saved filters or the Active section.
    - A chip truncates long text; hover or focus for the full text.
- Click a chip (or press Enter) to change its value in a small editor at the chip, applied at once; **x** (or Delete) removes it.
    - Screen readers announce "Label: Bug. Enter to edit, Delete to remove."
    - Escape returns focus to the chip, or to the nearest chip or **Filters** if it is gone.
    - A **Lane filters** chip opens the lane rules; on a phone a chip opens the Filters sheet on that field.
- **Undo:** removing a chip, **Clear all** (bar or panel), removing an Active row and **Show all cards** show a toast ("3 filters cleared", "Deal type: Expansion removed") with **Undo**.
    - Several removals share one toast; **Undo** restores the filters from before the first, then reads "Filters restored" ("View restored" when a sort was cleared).
    - Changing, saving or loading a filter dismisses it.
    - Undo adds no browser history: the Back button does not change filters.
- **Bar hidden and nothing matches:** the board says how many filters are on ("3 filters on") and offers **Show filter bar** (opens the bar, focuses the first chip) next to **Show all cards**.
    - Hiding the bar announces "Filter bar hidden. 3 filters still on."
    - The button tooltip then reads "Filters (F shows the filter bar)".
- With no matching cards, every lane shrinks to a **No matching cards** band and a line names the cause. See [Board states](board-states.md#board-states).
- The filter row is a search landmark named **Board filters**. A status line shows "2 lanes hidden" when lane rules hide lanes; screen readers also hear "5 cards hidden", while the visible count ("5 of 61 cards") sits beside **Filters**.

### When Advanced opens

These are the filters under [**Advanced**](filtering.md#advanced) in the Filter panel.

- **It opens by itself** whenever one of those filters is active, including **Matching any** and a filter from a saved preset or a shared link. Collapsed with a filter active, the heading reads "1 active" and a short summary under it names what is filtering ("Priority: High"). An active filter is also listed under **Active** when you open the panel.
- **It is remembered on your account** (1.3+), so it follows you across browsers and devices. The choice is saved once per time you open the panel, when you close it with Advanced in a different state than it started; filters that open it on their own do not change it. In the public demo the choice is kept for the page only.
- **Advanced can open by itself the first time you use one of its fields.** While you have not chosen (new accounts and accounts that never opened or closed Advanced), a board load re-checks: Advanced opens once a saved filter on the board you are viewing, or any of your Recent filters in this browser (every board), uses a field that moved into Advanced.
    - This is not limited to the day you upgrade; it can happen months later if you have never toggled Advanced.
    - A board without one does not decide it for the rest; opening or closing Advanced yourself ends the check.
    - The check happens once for your account, not once per browser: after Advanced opened by itself, or after you opened or closed it yourself, no other browser or device opens it again.

### Your view

<span class="vb-version" title="Added in 1.3">1.3+</span>

When your board differs from the one everyone shares, a line under the toolbar says so and why: "Your view: sorted by Seats total, high to low · 2 filters · 1 lane rule". It appears on the Board tab, in Cards and Matrix, and only for things you control:

- your own [lane sort](swimlane-sorting.md#sort-swimlanes)
- card filters, or the name of the saved filter you applied, followed by "(changed)" once you edit it. A saved filter with lane rules shows its name and the rule count together ("High only · 1 lane rule")
- lane filter rules
- the [quick filters](filtering.md#quick-filters-in-the-board-toolbar) and a column's stale-cards filter (in Cards; Matrix does not use them)

**Clear sort**, **Clear filters** or **Clear sort and filters** at the end of the line returns to the shared view in one step. **Undo** in the toast brings back the sort, the filters and the quick filters together, until you change one of them; a column's stale-cards filter does not come back. Collapsed lanes, hidden lanes and columns, density, the overlay and **Hide lanes with no matching cards** stay as they are.

**Opened from a link.** When a link brought the sort or filters with it, the line starts with "Opened from a link" and screen readers hear it once. It changes to "Your view" when you first change the view. Custom-field, Planned and Entry requirement filters are not part of a board link, so the person who opens it does not get them.

**On a phone** the line also ends with the number of matching cards ("24 of 61 cards") while a card filter is on, and its button reads **Clear**. If another message is newer, that message shows and this line opens from **1 more**.

Differences that come from permissions, such as a board you cannot open, are not listed: they are not yours to change.
