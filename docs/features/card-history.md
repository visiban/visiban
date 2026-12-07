# See who moved a card, and when

<a id="card-history"></a>

Open a card's **Comments and history** tab to see every movement and field change, newest first, under the card's comments.

**Why it matters:** It is the record incident retros and audits need.

**The big picture:** movement records are append-only, and deleting a card keeps them.

**Go deeper:** the board's **Full history** (in the Activity drawer and the toolbar's **⋮** menu, or press <kbd>H</kbd>) shows movements across every card; see [Board-level movement history](#board-level-movement-history).

## Viewing history

Open a card and open its **Comments and history** tab. Each entry shows what changed (from → to), who changed it, and when (for example "3 days ago").

Column and swimlane names are kept even after a rename or delete. A deleted column shows in italic red with a **Deleted —** prefix and a tooltip.

Some entries say more:

- **Limit override** (1.3+): a card placed past a WIP or weight limit shows, for example, "WIP limit overridden (assignee override). Reason: Customer escalation · Assigned by Avery Admin".
- **Entry requirements** (1.3+): a card moved past a column's [entry requirements](entry-requirements.md#when-a-move-is-refused) reads "Moved this to Proposal anyway (admin override). Reason: ...", and names any limit the same reason covered ("Moved this to Proposal anyway, past its entry requirements and the WIP limit"). The column is the name it had at the time; entries recorded before 1.3 and imported files without it read "Moved this in anyway past its entry requirements".
- **Sub-columns** (1.3+): on a board with gated stages, moves within a stage show as "Moved to Review in Build" or "Moved back to Doing in Build", with no "Spent … here" line.

**Yes, but:**

- " · Assigned by" appears only on assignee overrides, and names whoever had assigned the card at that moment. It is left out on admin overrides, older and imported entries, and once that account is deleted.
- When a stage's settings change removes a card's sub-column, the entry reads "Now in Review in Build (stage edited)", because no person moved it.
- A move that enters a stage past its first sub-column says so on the column move entry ("entered at sub-column 3").
- The opened card lists the same sub-column moves.

### Tabs, counts and the last-activity line

<span class="vb-version" title="Added in 1.3">1.3+</span>

- The card panel has two tabs, **Card** and **Comments and history**, plus **Children** on a card that can have child cards. **Comments and history** lists the comments, then the card's history (moves, field changes, checklist, attachments and system events; comments are not listed twice), with the comment box pinned at the bottom. It shows its entry count, such as "Comments and history 23", once loaded, never a placeholder 0.
- The panel reopens on your last tab until you reload the page, so you can step through cards on **Comments and history**.
- A link that names a tab, such as `?card=42&tab=comments`, opens that tab. Tab links are new in 1.3. The values are `card`, `comments` and `children`; the earlier 1.3 spellings `details` and `history` still open **Card** and **Comments and history**.
- **Card** ends with a **Last activity** line, such as "Last activity: Jordan moved to Review · 2h ago". Click it to open **Comments and history** at the newest entry.
- **Previous** and **Next** in the panel's header, or <kbd>Alt</kbd>+<kbd>↑</kbd> and <kbd>Alt</kbd>+<kbd>↓</kbd>, open the card above or below: the visible cards of a column top to bottom, then the next column. See [Keyboard shortcuts](keyboard-shortcuts.md#card-sheet).
- With a tab focused, Left and Right move between tabs, and Home and End go to the first and last.

### Filter by event type

<span class="vb-version" title="Added in 1.3">1.3+</span>

Seven toggle buttons above the timeline choose what it shows: **Column moves**, **Sub-column moves**, **Comments**, **Field changes**, **Checklist**, **Attachments**, and **System events**. Each shows the card's count for that type. All start on, and at least one stays on.

> **Changed in 1.3**

These buttons are the only timeline filter, and a saved **Show full history** choice is ignored.

### Duration between entries

Each movement entry shows how long the card stayed in that column before its next move ("Spent 3h here"), in minutes, hours, or days. The last entry has none, because the card is still there.

### Checklist assignees and due dates

<span class="vb-version" title="Added in 1.3">1.3+</span>

Each checklist row has an assignee button and a due-date button. Changes appear under the **Checklist** filter, for example "Checklist item "Write tests" assignee: old → new" or "Checklist item "Write tests" due: old → new".

- The entry keeps the item's wording from that time, even after a rename or removal. Names over 40 characters are shortened with "…"; hover for the full text.
- Older entries read "Checklist item assignee: old → new", with no item name.
- The card face adds one suffix to its `✓ 3/7` count: `· ⚑ 1` in red when unchecked items are past due in your timezone, otherwise `· mine 2` when unchecked items are yours.
- Overdue items don't change the card's status line or border.
- **Hide completed** hides checked items until you close the sheet.

### Checklist event grouping

Sequential checklist events of the same type collapse into one entry, such as "Added checklist items: "item a", "item b", "item c"".

## Movement history

Every column or swimlane change writes a `CardMovement` record; a reorder within one cell doesn't. It keeps the from and to column and swimlane, their names at that moment, who moved it (`moved_by`), when (`moved_at`), optional notes, and `movement_type`: `move`, `archived`, or `unarchived` (restored from the Activity drawer's Archived tab).

The `from_column_uid`, `to_column_uid`, `from_swimlane_uid`, and `to_swimlane_uid` fields are permanent. Use these [stable UIDs](stable-uids.md), not names or IDs, to correlate history in another system.

## Activity log

The activity log tracks field changes:

| Event | Recorded |
|---|---|
| Title change | Old and new title |
| Priority change | Old and new priority |
| Weight change | Old and new weight |
| Assignee change | Old and new assignee name |
| Description change | Flagged (content not stored) |
| Label change | Labels added (+) and removed (-) |
| Comment added | Flagged |
| Attachment added / deleted | Flagged |
| Checklist item added / checked / unchecked / deleted | Item text |
| Due date change | Old and new date (or "none" if cleared) |

## Deleted cards keep their history

> **Changed in 1.2**

Deleting a card, or the column or swimlane it is in, keeps its movements. Records are never edited. They are removed only with their board or by a superuser's [`purge_card_history`](../administration/card-history-retention.md) run.

- **Board History view:** a deleted card's movements stay listed, but not under the **Swimlane** filter, which uses a card's current swimlane.
- **Titles:** a live card's history shows its current title. After deletion, each movement shows the title the card had at that move, so a renamed card appears under its earlier titles too.
- **Imported and pre-1.2 movements** carry the title as of the import or upgrade.
- **Metrics:** Summary, Analytics, and the stale check count only existing cards.
- **Comments:** deleted with the card, like its description and checklist.
- **Privacy:** a deleted card's title and movement notes stay visible to board members until the board is deleted or the history is purged.

<span class="vb-version" title="Added in 1.3">1.3+</span>

The **activity trail** (field changes with old and new values, checklist and block events) is kept too, and the JSON export and import carry deleted cards' history. A purge erases it along with the movements.

**Yes, but:**

- The activity trail is not in the board's History view.
- CSV export carries no deleted-card history, because a CSV row is a card. Whether it should is [still open](../architecture/decisions.md#csv-deleted-card-history).
- In the Django admin (`/admin/`), movement and activity records are read-only. Its list shows and searches the card UID and the title as recorded at each move. Moving a card to another board there keeps its history with the card.

[Card History Retention](../administration/card-history-retention.md) covers who can read this history, the admin and export views, the purge command, and other places a deleted card's title can remain.

## Imported history

> **Changed in 1.2**

A [JSON import](export-import.md#import) with **Card history** included brings the file's movements and activity entries, with their original timestamps. Each is recorded under the person who ran the import (`moved_by` / `actor`). The file's username is kept as plain text in `imported_from_username`, never matched to an account.

- The card's **Comments and history** tab shows "by Kelly · imported, originally alice"; the board's History view shows "imported, originally alice". With no name in the file, it says "imported".
- Later entries, and history imported before 1.2, have `imported_from_username: null`.
- Comments from a JSON or [Trello import](trello-import.md#comment-authors) work the same way.
- A JSON re-import keeps the first source name. CSV export notes it in **Movement History**: `…|Kelly (imported, originally alice)`.

## How dwell time is calculated

**Dwell time** is how long a card stayed in one column, from entering to leaving, or until now. A swimlane change doesn't end a stay. Archiving ends it, and restoring starts a new one.

That is the [flow metric definition](../architecture/decisions.md#flow-metric-definitions). The Analytics view still measures the gap between consecutive movement records and averages the gaps per stage to flag outliers; see [Analytics](analytics.md#flow-metric-definitions).

## Stale card detection

A card is stale when its last movement (or, if it never moved, its creation) is older than the board's `staleness_threshold_days` (default 7). [Notifications](notifications.md) covers the daily stale-card digest.

### Card aging tint

> **Changed in 1.2**

The tint deepens with idle time, in multiples of the board's threshold:

| Idle time (multiples of the threshold) | Tint |
|---|---|
| Below the warning point | None |
| Warning point up to 1× | Faint yellow |
| 1× up to 2× | Orange |
| 2× up to 3× | Red |
| 3× and beyond | Deep red (no outline: only an overdue card has a red border) |

- **Idle time** counts from the last move, or from creation for a card that never moved (such as a Trello or CSV import).
- **Edges:** each step starts exactly at its edge. With a 14-day threshold, a card idle exactly 28 days is red.
- **Fixed multiples:** 1×, 2×, and 3× are not settings.
- **Stale and something more urgent:** from 2× the threshold, a card whose status line is Overdue, Due soon or Blocked adds the idle days to that same line, for example *Due in 2 days · Stale 43d* (at Dense, *Due soon · 43d*).
- **No green step:** the tint only marks cards that need a look.
- **Age only:** it doesn't mean a card is stuck. A card waiting on an outside party ages the same way.
- **Done columns:** cards there get no tint, no "Stale" badge, and no digest entry.

Color is never the only signal:

- Card text fades slightly as the card ages.
- The darkest step adds an outline inside the border, so the border color stays visible (red on an overdue card, neutral otherwise).
- A stale card's status line reads `Stale 41d` (`41d` at Dense density; screen readers hear "Stale 41d").
- Hovering a tinted card shows the idle days and threshold. A stale card adds the multiple and blockers: `Stale · 41d · 2.9× the 14d threshold · blocked by 2 cards`.

Where no stale status shows (Compact layout, or a status line showing an overdue or due-soon date), a small bar meter starts the card title:

- One, two, or three solid bars mean 1×, 2×, or 3× and beyond. The meter is hidden whenever the status line says Stale.
- The yellow step shows a short outlined bar, in every layout and density.
- Screen readers hear, for example, "Idle 41 days, at least 2 times the stale threshold" or "Idle 9 days, approaching the stale threshold".
- The meter never makes a card taller; a long title is shortened a little sooner.

The **warning point** is `stale_warning_pct`, the percentage of the threshold used before the yellow tint appears: at 75% of 14 days, 10.5 days. `0` turns the yellow step off, and `100` puts it at the threshold. Set both in **Board Settings → Rules & limits → Card aging settings**. The [analytics heatmap](analytics.md#color-coding) uses the same warning point.

## API access

```
GET /api/v1/boards/{board_id}/cards/{card_id}/movements/
GET /api/v1/boards/{board_id}/cards/{card_id}/activities/
```

The [timeline endpoint](../api/cards.md#timeline) merges both, plus (1.3+) sub-column moves. Column and swimlane names and UIDs on a movement are captured at write time; `card_uid` and `card_title` follow the live card and keep the recorded values after deletion. [Stable UIDs](stable-uids.md) has the field reference.

## Board-level movement history

> **Added in 1.0**

The board's **Full history** (in the Activity drawer, the **⋮** menu, or <kbd>H</kbd>) shows movements across every card; see [History view](filtering.md#history-view).

<a id="api"></a>

The [board movements endpoint](../api/boards.md#get-apiv1boardsidmovements) (`GET /api/v1/boards/{id}/movements/`) filters by swimlane, column, user, parent card (1.3+), date range, and movement type, 50 per page.

*Changed in 1.3:* its dates are days in the board's time zone.

The History view doesn't exclude any type, so archive and restore entries show.
