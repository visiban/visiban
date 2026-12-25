# Mark a card blocked and see how long it waited

<a id="blocked-cards"></a>

<span class="vb-version" title="Added in 1.3">1.3+</span>

Open a card and click **Block…** in its header. Say what it is waiting on, then click **Block card**. The card shows the blocked glyph with how long it has been blocked, for example **⊘ 3d**.

**Why it matters:** "waiting on the customer" or "vendor outage" is not another card, so a [relation](card-relations.md) cannot say it. A block records who blocked the card, when, and why, so you can see how long work sat blocked, in which column, and for which reasons.

**How it works:** a card is either blocked or not. Each block is kept in the card's history with its reason, its start and end, and the column the card was in, so blocked time can be ranked by reason in [Analytics](analytics-needs-attention.md#why-cards-get-blocked). Moving a card to a done column does not unblock it, but Analytics does not count the block while the card is there (see [Why cards get blocked](analytics-needs-attention.md#why-cards-get-blocked)).

**Yes, but:** blocking does not stop anyone from moving or editing the card, and it is never set or cleared automatically. Unblock it when the wait is over. If you know the date, set [Waiting until](#waiting-until) so the card does not turn stale before it.

---

## Blocking and unblocking

1. Open the card and click **Block…** in the header. A short form opens at the top of the *Card* tab (not a separate dialog).
2. Enter a **Reason**. It is required, up to 500 characters. Pick wording your team will reuse: reasons that differ only in capitals or spacing are counted as one in Analytics.
3. Click **Block card**. **Cancel** or Escape closes the form without blocking, and returns you to **Block…**.

You can also start from the board: right-click the card (or focus it and press <kbd>Menu</kbd> / <kbd>Shift+F10</kbd>) and choose **Block card…** from its [actions menu](cards-actions.md#card-actions-menu), or press <kbd>⌘K</kbd> / <kbd>Ctrl+K</kbd> and run **Block card…** from the [command palette](keyboard-shortcuts.md#card-actions-in-the-command-palette). Either way the card opens with the form ready and the cursor in **Reason**. **Unblock card** works the same way for a blocked card.

While the card is blocked, a red banner at the top of the *Card* tab shows:

- **Blocked for 3d 5h**, and the reason
- who blocked it and when
- **Total blocked time** across every block the card has had, for example *5d 10h across 2 blocks*

To unblock, click **Unblock** in the banner. Optionally note how it was resolved under **Resolution**, then click **Unblock card**.

A notice at the bottom of the screen confirms it for a few seconds, for example *Unblocked "Payment flow" after 3d 5h* (see [Notifications](cards.md#notifications)). A card that was blocked before, and is not now, shows its total blocked time in a single line instead of the banner.

Both events appear in the card's *Activity* tab ("Blocked: Waiting on customer", "Unblocked: Customer signed off"), and that history cannot be edited.

---

### Internal or external blocks

<span class="vb-version" title="Added in 1.3">1.3+</span>

A block can carry a **Category**: **Internal** (waiting on your team or another team in your organization) or **External** (waiting on someone outside, such as a customer).

Pick it in the block form under Reason, or change it later from the **Block category** menu in the blocked banner. Choose **Uncategorized** in either menu to leave it unset or to clear it. Leaving it unset keeps the block **Uncategorized**, which is how every block from before 1.3 reads, and how it behaves.

The category does nothing on the board. It matters only in [Analytics](analytics-needs-attention.md#exclude-external-blocks), where **Exclude external blocks** can leave External blocks out of the blocked figures.

Who may set or change it follows the block rule below. Each change is recorded in the card's history ("Block category: Uncategorized → External"), and a block opened with a category records that category too. Only the open block's category can change; a closed block keeps the category it had.

The API takes an optional `category` on `POST .../cards/{id}/block/` and changes it with `PUT .../cards/{id}/block/category/`; each block in `GET .../cards/{id}/blocks/` and in a JSON export carries `category` (`internal`, `external` or `null`). A file without it, from any earlier version, imports as uncategorized.

### Waiting until a date
<a id="waiting-until"></a>

<span class="vb-version" title="Added in 1.3">1.3+</span>

When you know when the wait ends (a customer's maintenance window, a vendor's delivery date), set **Waiting until** in the block form, under Reason. Until that date the card stays blocked but does not turn stale. Alerts resume on this date: the wait ends at the start of that day, so the last day it shows is "1 day left".

**Why it matters:** a card that is waiting on purpose is not stuck. If it turns red anyway, people stop trusting the color.

| Until the date | From the date on |
|---|---|
| The card shows a neutral **Waiting until Nov 3 · 41d idle** | The normal red blocked mark returns |
| No aging tint, no stale label, and it is not counted as stale | It is judged on its real time in the column, so it can be stale at once |
| Left out of the stale digest, automatic health, the Home counts and **Needs attention** | Counted in all of them again |

What does not change: the card is still blocked, so the **Blocked** filter, the **Summary** view and blocked time still count it. It still shows as overdue or due soon. If another card also blocks it, it still counts as blocked everywhere, and its card face says plain **Blocked** (the waiting date shows in the preview, the Summary view and the card detail).

- **Pick a date** from tomorrow to 90 days ahead. To wait longer, set a new date when it comes.
- **Change it** with **Change date** in the blocked banner, and say why. A block without a date offers **Add date** instead. Clear the date there to end the wait and keep the block.
- **When the date passes**, the banner says **Wait ended Nov 3** and offers **Set new date**. Nothing is unblocked for you, and no notification is sent for the date itself.
- **Moving the card** keeps the block and the date. **Unblock** clears both.
- **History** records each date with who set it and why, for example "Waiting until: 11/03/2026 → 11/10/2026: Customer moved the window".

"Today" follows the instance's time zone (`INSTANCE_TIMEZONE`), like due dates. Automatic health is refreshed nightly, so it can lag a new or passed date by a day. Three figures ignore the date on purpose, because they measure time rather than ask someone to act: the Analytics heatmap colors, time in column, and the MCP `aging_cards` tool.

Over the API, send `until` on `POST .../cards/{id}/block/` or use [`PUT .../cards/{id}/block/until/`](../api/card-moves.md#waiting-until-since-13). A JSON export carries the date.

## On the board

A blocked card shows the blocked glyph (a filled circle with a bar) first in its metadata row at every card density, and at the card's left edge before the title in the compact layout, so blocked work stands out while you scan a column:

| Card is | Card face shows | Border |
|---|---|---|
| Blocked manually | Glyph and elapsed time, for example **⊘ 3d** | Red |
| Blocked manually, [waiting until](#waiting-until) a later date | **Waiting until Nov 3** in a neutral color | Unchanged |
| Blocked by another card ([relation](card-relations.md)) | Glyph only, with a count from 2 blockers up | Priority color, unchanged |
| Both | Glyph and elapsed time | Red |

Hovering the glyph shows the full time and the reason ("Blocked 3d 5h: Waiting on customer"); screen readers read the same text. The glyph and the time carry the meaning, so it does not depend on color.

### Show blocked only

Click **Filter** and choose the **Blocked** row (or click **Blocked only** in the filter bar) to show only the blocked cards. Its number is how many cards on the board are blocked. It counts manual blocks and relation blocks alike.

While it is on, a **Blocked only ✕** chip appears with your other filters; click it to clear the filter. The setting is remembered per board.

### Summary view

The **Summary** view has a **Blocked** column: how many active cards in each swimlane (not archived and not in a done column) are blocked right now, manually or by a relation.

### Analytics

[Analytics](analytics-needs-attention.md#why-cards-get-blocked) adds **Why cards get blocked** for the selected period: the reasons ranked by days blocked, each with its number of blocks and a bar, and a footnote naming the column where most blocks started.

---

## Blocked cards and a "Blocked" custom field

Some boards already track blocked work with a [custom field](custom-fields.md) choice named **Blocked**, or a label. Visiban does not read those: no signal is ever keyed to a choice or label name, and an admin-colored **Blocked** choice stays a chip on the card, never the blocked glyph or the red border. Nothing is migrated automatically.

| | Blocked state | "Blocked" custom field choice |
|---|---|---|
| Card-face glyph and elapsed time | Yes | No |
| Who, when, why recorded | Yes, every block | No |
| Why cards get blocked (ranked reasons) | Yes | No |
| **Blocked only** filter | Yes | Filter on the field instead |
| Free to rename, recolor, combine with other values | No | Yes |

To switch over, filter the board on the old field value, block each of those cards with a reason, then remove the choice from the field (Board Settings → Card fields) once nobody uses it. Keep the field if it means something the blocked state does not, for example a status your process reports on.

---

## Permissions

| Role | See blocked state and history | Block / unblock |
|---|---|---|
| Admin, site admin | Yes | Any card |
| Member | Yes | Cards they created; any card with the moderator entitlement |
| Collaborator, viewer | Yes | No |

The same rules apply over the [API](../api/card-moves.md#block-and-unblock-since-13) and the [MCP server](mcp-server.md) (`block_card`, `unblock_card`). The shared demo does not offer blocking.

---

## Limits

- **One block at a time.** Blocking an already blocked card is refused; unblock it first. Each new block starts a new entry in the history.
- **Relation blocks are separate.** **Unblock** clears only the manual block. A card blocked by another card stays blocked until that card is archived or the relation is removed; moving the blocking card to a done column does not clear it (see [Card Relations](card-relations.md#limits)).
- **Archived and deleted cards.** An archived card cannot be blocked or unblocked, and its block history is kept. A block still open on an archived card stops counting time at the archive while the card stays archived; if the card is restored, the block counts again from when it started, archived period included. Deleting a card keeps its *finished* blocks in the board's Analytics, reasons included; a block still open when the card was deleted is left out of Analytics entirely.
- **Export and import.** A board's [JSON export](export-import.md#export-import) carries each card's block state and history. Importing restores the current block always, and past blocks with the *history* option. CSV does not carry them.
