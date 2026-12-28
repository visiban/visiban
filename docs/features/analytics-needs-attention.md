# See what needs attention

Cards to act on now, and why cards get blocked.

Part of [Analytics](analytics.md).

## Needs attention

Under **Why is it stuck?**, next to the block reasons, one list shows each card that:

- is blocked now,
- has been in its current column longer than that column's stale threshold *(1.3+; swimlane moves and reorders do not reset this, leaving and re-entering the column does)*, or
- is older than the 85th percentile of cycle time.

Which cards are held back or counted differently:

- A card [waiting until a date](blocked-cards.md#waiting-until) is left out until that date, unless an active blocking relation blocks it. <span class="vb-version" title="Added in 1.3">1.3+</span> When any are left out, a neutral line under the list says how many, for example "3 waiting cards not shown" (the API's `waiting_excluded`); nothing shows when none are. The heatmap colors and time in column still include a waiting card.
- A card with no movement history, such as an imported one, counts days without movement from when it was created.
- A [planned child](child-cards.md#planned-children) is never listed as stalled while it is planned, and once released it counts days without movement from its release if that is later than its last move, the same rule as the Stale flag on the board. It can still be listed as blocked.

A card appears once; cards in progress come first, by age, then the rest by days without movement. Select a row, with the mouse or the keyboard, to open the card.

**Each row** shows the title, then <span class="vb-version" title="Added in 1.3">1.3+</span> the card's owner ("Unassigned" when nobody owns it), its column, swimlane and reason, with its age in days on the right: red past the 85th percentile, orange otherwise.

- <span class="vb-version" title="Added in 1.3">1.3+</span> A stalled card's reason reads, for example, "14.2 days in Review, stale after 14 days"; the figures are to one decimal, as elsewhere in Analytics; a card with no column age shows "no movement for N days" instead.
- <span class="vb-version" title="Added in 1.3">1.3+</span> A card in progress that has spent time blocked shows its blocked days under its age in neutral text, for example "62.0d" over "41.0d blocked", so the red or orange stays the age's. A card that was never blocked, or has no age, shows the number alone.
- A [manually blocked](blocked-cards.md) card names its block's reason, as in "blocked: waiting on security review", after any other reasons so a long one does not hide them. The line is cut to fit the row, and hovering it or opening the card shows it in full.
- A card blocked only by another card shows only "blocked".

**Long lists:** five rows show at first; **All N cards** expands the list in place, 25 per page (on a very large board it reads **Show first 300 cards**). On a very large board the page loads only the first 300 cards in this order, so a long-unmoved card that is not in progress can be left out before a younger one that is. The expanded list then says, above the rows, "Showing 300 of N cards, picked with cards in progress first" *(new in 1.3)*.

- **Default threshold:** each column's effective stale threshold (1.3+), else the board's `staleness_threshold_days`.
- **Override:** none. Each item uses its column's effective threshold. The `stalled_days` query parameter applies only to the analytics endpoint's own stalled list, not to this list or to the heatmap coloring.
- **Filters:** the list follows the page's [filters](analytics-views.md#filters); it is built from `GET /api/v1/boards/{id}/metrics/attention/`.
- **Excluded:** archived cards and cards in done columns, since they are no longer in flight and flagging them would mislead.
- **Sort and group:** <span class="vb-version" title="Added in 1.3">1.3+</span> with two or more cards, two controls appear:
    - **Sort:** offers **Default order** (cards in progress first, oldest first), **Oldest first** and **Newest first**, by the age the row shows.
    - **Group by:** offers **None**, **Column**, **Swimlane** and **Owner**, each group headed by its name and card count (cards nobody owns are grouped as **Unassigned**). Groups come in the order of their first card under the chosen sort.
    - Two swimlanes or owners with the same name stay separate groups, numbered as in "Backend (1)" and "Backend (2)" in an order the sort does not change (swimlanes in board order, matching the Lane filter).
    - Both re-arrange the cards already listed, on this list only: they do not change which cards are listed or the order other views use. On a capped list they arrange the cards shown, not the full set, and the "Showing 300 of N cards" line appears even before the list is expanded.
    - Each change goes back to the first page. The choice resets when you leave the page.

<a id="on-the-board"></a>

## Needs attention on the board

<span class="vb-version" title="Added in 1.3">1.3+</span>

The board can show the top of this list in one line under its toolbar. It is off by default. To turn it on, open **View** and check **Show what needs attention**. The choice is yours alone, for this board in this browser. The line shows on the **Board** tab in Cards view.

- **The line** shows the first cards with the main reason for each, for example "Blocked 3d: waiting on legal". It shows three cards on a wide window and fewer on a narrow one.
- **All N** opens the full list over the board: each card's column, swimlane, owner and every reason. It lists up to 25 cards and says how many there are in all. **Open in Analytics** goes to the Analytics tab.
- **On a phone** the line is one button, for example "Needs attention · 7", that opens the same list.
- **Select a card** to open it. If the board is showing the card, it scrolls into view first. Your filters and collapsed lanes do not change.

**Which cards:** the same rule and order as the list above, for the last 90 days. It ignores the board's filters and any filters you set in Analytics.

**How fresh it is:**

- The list does not change by itself while you work. When a card is added, removed, moved to another column, blocked or unblocked, or starts or stops waiting until a date, the line says "Cards changed". Press **Update** to get the new list.
- A card that is finished or removed keeps its place, dimmed, until the next update.
- The list also refreshes when you open the board or come back to its browser tab, if it is more than 15 minutes old.

**Not the same as Home:** **Needs attention** on [Home](navigation.md) lists boards and groups to look at, with counts. This one lists the cards of one board.

## Why cards get blocked

<span class="vb-version" title="Added in 1.3">1.3+</span>

Under **Why is it stuck?**, **Why cards get blocked** ranks the reasons cards were [manually blocked](blocked-cards.md) during the selected period, longest first:

- **Each reason:** the days it cost, the number of blocks, and a red bar sized against the longest reason. A footnote says which column most blocks started in. At most ten reasons show.
    - The subtitle reads "Every blocked day had the same reason" when there is one reason, "One reason accounts for more than half of all blocked time" when the top reason is 50% or more of blocked days, and "One reason accounts for nearly half of all blocked time" from 40% up to 50%. Otherwise it names the period.
    - Reasons that differ only in capitals or spacing count as one.

A block counts for the part of it inside the period. When nothing was blocked in the period the panel stays in place and says so, so the layout does not shift. Times under a day show in hours.

**Open, archived and relation blocks:**

- A block that is still open counts up to now; on a card that is archived it stops at the archive, and if the card is restored it counts up to now again, archived period included.
- Blocks by another card (relations) are not timed.

**Done columns:**

- **A block never counts while the card is in a done column** (*changed in 1.3*), even if nobody unblocked the card. If the card is reopened while still blocked, the block counts again from the reopen, and a block set on a card in a done column counts from when the card leaves it.
- Moving between two done columns does not end the time in done.
- The card stays marked blocked on the board until you unblock it.
- The **Total blocked time** in the [card detail](blocked-cards.md) leaves nothing out, so for a card that spent part of a block in a done column it can be more than Analytics counts.
- Done columns are read as they are marked now, so marking a column done takes the time cards spent blocked in it out of past periods too.
- When a card is in a done column now and no recorded move says when it got there, the time that cannot be placed outside done counts nothing, except a closed block set outside a done column, which keeps its own start and end.
- The same rule applies to the Blocked time tile, blocked share, WIP age's blocked days, the Analytics API and the MCP analytics tools.

**Deleted cards:**

- A deleted card's finished blocks still count up to their unblock, and their reasons still appear, although its movements are not in the heatmap. A block that was still open when the card was deleted is left out, reason included.
- **Deleting a card can raise a past figure:** leaving out the time in done needs the card's moves, so a deleted card's finished block counts from its start to its unblock again, even if the card spent part of it in a done column.

<a id="exclude-external-blocks"></a>

## Exclude external blocks

<span class="vb-version" title="Added in 1.3">1.3+</span>

A block someone marked **External** in the [card detail](blocked-cards.md#internal-or-external-blocks), such as a customer being acquired, can sit for months and fill the blocked numbers with time your team cannot act on. Turn on **Exclude external blocks** on the filter bar to leave those blocks out:

- The Blocked time tile, **Why cards get blocked**, blocked share on the Swimlanes view and the blocked days beside WIP age count only Internal and uncategorized blocks.
- **Needs attention** no longer lists a card as blocked because of an External block alone. A card that is also stalled or past the 85th percentile is still listed for that, and a card another card blocks (relations) is still listed as blocked.
- Elapsed age and cycle time do not change: blocked time is reported beside them, never subtracted.
- The card stays blocked on the board, and the count of cards blocked now still includes it.

The option is off by default, so every board reads as before. It is kept in the URL (`a_ext=1`), so a copied link keeps it, and **Clear all filters** turns it off.

In the API it is `exclude_external_blocks=true` on `metrics/*` and on the heatmap's `analytics` endpoint. Uncategorized and Internal blocks always count. With the option on and nothing left to list, **Why cards get blocked** says that no Internal or uncategorized block reasons were recorded in the period and that External blocks are excluded.
