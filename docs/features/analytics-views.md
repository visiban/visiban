# Filter and share the Analytics view

Compare swimlanes, filter what you see and share the view as a link.

Part of [Analytics](analytics.md).

Read the two warnings on [Analytics](analytics.md) first: finished counts and flow charts are wrong unless done columns are marked, and deleting a done column changes past analytics.

Medians here are the nearest-rank 50th percentile: see [how medians are counted](analytics-flow-charts.md#headline-tiles).

## Swimlanes view

<span class="vb-version" title="Added in 1.3">1.3+</span>

Under the page title, two links switch between **Overview** and **Swimlanes**. The Date range and Label you picked carry over.

The selected view is kept in the URL (`a_tab=swimlanes`), so a reload or a copied link opens the same view. The Swimlanes view ranks swimlanes by how long work takes:

- **Controls:** Date range, Label, **Group lanes by** (None, or a dropdown or checkbox swimlane custom field; admin-only fields are offered to admins only) and **Sort** (slowest first by default). There is no Swimlane filter, because every swimlane is shown.
- **Finding panel:** names up to two swimlanes that are slower than the board, or says none is.
- **One row per swimlane:** the name (select it to open the Overview filtered to that swimlane) with a status line; a cycle-time bar for the median, a thin line to the 85th percentile and a tick at the board median, all on one scale; eight small bars and a word for the trend inside the period; the share of elapsed time blocked (**Blocked time**); and cards in progress and finished.
- **Status:** "Slower than the board" or "Faster than the board" when the median is more than 20% away from the board median, otherwise "In line with the board". A swimlane needs 10 finished cards for a status; with 5 to 9 it shows its median and no status line. Color repeats the words and never replaces them.
- **Small samples:** under 5 finished cards a swimlane shows no median, bar or trend; with 5 or 6 it shows no 85th percentile line.
- **Cards that changed swimlane** (*changed in 1.3*): finished cards and their cycle times count under the swimlane each card entered the done column in, cards in progress under the swimlane they are in now, and blocked share splits a card's time between the swimlanes it was in. A card dragged straight into done in another swimlane is finished in the new swimlane and blocked in the one it left. The board median includes every finished card, also one that finished in a swimlane since deleted.
- **Work and wait in sub-columns:** on a board with a column that has sub-columns, the Swimlanes view draws a thin second bar under each swimlane's cycle-time bar, labeled "Sub-columns: 61% work, 39% wait".
    - A swimlane with fewer than 5 cards behind it shows "Sub-columns: not enough cards yet (4 of 5)" instead of a bar, and a board with no sub-columns shows no bar at all.
    - `metrics/swimlanes` returns each swimlane's and the board's time in sub-columns as `split_work_days` and `split_wait_days` (the last sub-column is wait, unless [the column counts it as work](sub-columns.md#last-sub-column-work)), from the visits that closed in the period, each under the swimlane the card left the column from.
    - `split_finished` counts the cards behind it; with fewer than 5 the two sums are null. All three are null on a board with no column that has sub-columns.
    - The MCP `board_flow_metrics` tool returns the board's three fields.
- The server computes every number. See `GET /api/v1/boards/{id}/metrics/swimlanes/` in the [API reference](../api/boards.md).

Below 1024px each row's cells wrap under the name.

A board with more than 100 swimlanes shows 100 rows at a time: a line above the list says how many of how many are shown and in what order, and **Show N more** below it adds the next 100. The finding panel still describes every swimlane.

## Filters

<span class="vb-version" title="Added in 1.3">1.3+</span>

One filter bar drives every panel on the page, the heatmap, stalled and blocked sections included; no panel has a period control of its own.

- **Date range:** the last 30, 90, 180 or 365 days. **90 by default**, because a weekly median needs five whole weeks and percentiles need enough finished cards.

    <span class="vb-version" title="Added in 1.3">1.3+</span> **Custom range…** opens **From** and **To** date fields for a specific window, such as the two weeks around an outage:

    - **Apply** (or Enter in either field) sets both at once.
    - A new window starts as the last two weeks, ending today in the board's time zone.
    - Both days are included, in the board's time zone, and a window can be up to 366 days long.
    - The menu then names the window ("Nov 1 – Nov 14"), and picking a preset goes back to it.
    - Every panel follows the window, the heatmap and **Export CSV** included: the cycle-time axis spans the window's days, sentences name the window ("ended between Nov 1 and Nov 14") rather than a number of days, and the CSV's period columns and file name carry its dates (`analytics-throughput-2026-11-01-to-2026-11-14.csv`).
    - When nothing matches, the window is listed as a filter you can remove. **Clear all filters** also closes **From** and **To** if they were opened and never applied.
    - What is "now" stays now: **Needs attention**, WIP age, cards in a column and the heatmap's Current mode describe the board today, and the heatmap's stalled cards are stalled today.
    - Comparing one period with another is not offered.
- **Parent:** on a board whose cards have a parent you can open, a filter named after the parent boards' term (for example **Initiative**) narrows the Overview and the Swimlanes view to one parent's children.
    - Archived parents come last, under **Archived**, and with more than five parents the menu has a search box.
    - While it is set, a line under the filter bar reads, for example, "Showing Billing v2 · 15 cards" (the parent's cards on this board), with **Clear**.
    - A shared link to a parent that is not one of this board's parents you can open shows one state, "This initiative isn't on this board", whatever the reason, with **Show all initiatives** and **Clear all filters**; it never names the parent.
    - In the API, `parent_id` on any `metrics/*` endpoint does the same; any id that is not such a parent gets the one error `parent_id: Not a parent on this board.`
    - The **How work flows** Table view and **Export CSV** are narrowed by it too: the older `analytics/` endpoint that feeds them takes the same `parent_id`, with the same check and the same error.
- **Swimlane** and **Label:** use each card's current swimlane and labels. The Swimlane filter selects the cards in that swimlane now, even when a breakdown or the Swimlanes view counts some of their work under another swimlane (see [Break down by](analytics-bottlenecks.md#break-down-by)).

## Share a view by its URL

<span class="vb-version" title="Added in 1.3">1.3+</span>

Period, Swimlane, Label, Parent, **Break down by**, **Group lanes by**, **Sort** and the Overview/Swimlanes choice are kept in the page's URL, beside `?view=analytics`. Reload the page, or send the address to a teammate, and they see the same view. Changing a filter replaces the current history entry, so Back still leaves the Analytics tab rather than stepping through every filter you tried.

| Parameter | Values | Left out when |
|---|---|---|
| `a_days` | `30`, `90`, `180`, `365` | 90 (the default), or a custom range is set |
| `a_from`, `a_to` | A custom range's first and last day, `YYYY-MM-DD` (1.3+); both or neither | no custom range |
| `a_swimlane` | a swimlane id on this board | no swimlane filter |
| `a_label` | a label id on this board | no label filter |
| `a_parent` | a parent card id | no parent filter |
| `a_by` | `swimlane`, `label`, `parent` or `field_<id>` (a dropdown or checkbox card field) | **None** |
| `a_tab` | `swimlanes` | **Overview** |
| `a_group` | A swimlane custom field id (Swimlanes view, Group lanes by) | **None** |
| `a_sort` | `fastest`, `blocked`, `name` or `board` (Swimlanes view, Sort) | **Slowest first** |

For example, `?view=analytics&a_days=30&a_swimlane=12&a_by=label`. A link with only `?view=analytics` still opens the default view.

A value the board does not offer (a deleted swimlane, a period that is not in the list, a field that cannot be a breakdown) is ignored and the default applies. Leaving the Analytics tab clears these parameters, and **Clear all filters** removes the filter ones.

A filter change refreshes every panel once. The panels keep showing the previous numbers, dimmed, until the new ones arrive, and an open drawer closes.

!!! note "Changed in 1.3"
    The heatmap has no period buttons of its own and no 7-day window: it uses the filter bar's date range, so it defaults to 90 days. Pick **Last 30 days** for a 30-day heatmap.
