# See who moved a card, and when

<a id="card-history"></a>

Open a card's **Comments and history** tab to see every movement and field change, newest first. Movement records are append-only, the record incident retros and audits need.

## Viewing history

Each entry shows what changed (from → to), who, and when. A card's creation reads "Created in" with the column, archiving and restoring read "Archived" and "Restored", and a swimlane change within one column reads "Moved to" with the swimlane. Entries keep the column and swimlane names from the time, including after a column or swimlane is deleted.

Some entries say more:

- **Limit override** (1.3+): a card placed past a WIP, weight or [class](board-column-limits.md#class-of-service-limits) limit shows, for example, "WIP limit overridden (assignee override). Reason: Customer escalation · Assigned by Avery Admin". Only assignee overrides name who had assigned the card (not older or imported entries, or a deleted account).
- **Entry requirements** (1.3+): a card moved past a column's [entry requirements](entry-requirements.md#when-a-move-is-refused) reads "Moved this to Proposal anyway (admin override). Reason: ...", and names any limit the same reason covered. Entries recorded before 1.3, and imported files without the column, read "Moved this in anyway past its entry requirements".
- **Sub-columns** (1.3+): moves within a column show as "Moved to Review in Build" or "Moved back to Doing in Build", with no "Spent … here" line, and the opened card lists them too. A move entering a column past its first sub-column names it ("entered at Review"). The name is the one from the time of the move, kept after the sub-column is renamed, moved or deleted. Entries recorded before Visiban stored the name, and imported files without it, show its position instead ("entered at sub-column 3"). When a column edit removes a card's sub-column, the entry reads "Now in Review in Build (column edited)".

### Tabs, counts and the last-activity line

<span class="vb-version" title="Added in 1.3">1.3+</span>

- The card panel has two tabs, **Card** and **Comments and history**, plus **Children** on a card that can have child cards. **Comments and history** lists comments, then history, with the comment box pinned at the bottom (at the end of the thread on a phone held sideways). Its entry count ("Comments and history 23") shows once loaded.
- The panel reopens on your last tab until you reload. A link such as `?card=42&tab=comments` opens a tab: `card`, `comments` or `children` (the earlier 1.3 spellings `details` and `history` still work).
- **Card** ends with a **Last activity** line; click it for the newest entry.
- **Previous** and **Next** in the header, or <kbd>Alt</kbd>+<kbd>↑</kbd> and <kbd>Alt</kbd>+<kbd>↓</kbd>, [step through the visible cards](keyboard-shortcuts.md#card-sheet).
- With a tab focused, Left, Right, Home and End move between tabs.

### Filter by event type

<span class="vb-version" title="Added in 1.3">1.3+</span>

Three toggles above the timeline choose what the tab shows, each with the card's count:

- **Comments** (the thread above History); its number is the same one the tab counts
- **Moves** (column and sub-column moves)
- **Field changes** (field edits plus checklist, attachment and system events)

All start on, at least one stays on, and they keep their setting while the card is open, including when you switch to the **Card** tab and back.

Going to something a toggle hides turns that toggle back on: the **Last activity** line, **All N comments**, a comment you post, and the **History** links under **To finish**. They are the only timeline filter; a saved **Show full history** choice is ignored.

**Open the board's full history** closes the card and opens the board's [Full history](#board-level-movement-history) view (the same as <kbd>H</kbd>). If only **Comments** is on, the History area says it is hidden: turn on **Moves** or **Field changes**, or choose **Show all types**.

Comment edits and deletions count as **Comments**; relations as **Field changes**.

### Duration between entries

Each movement shows how long the card stayed in that column ("Spent 3h here"), except the last.

### Checklist assignees and due dates

<span class="vb-version" title="Added in 1.3">1.3+</span>

Each checklist row has an assignee button and a due-date button. Changes appear under **Field changes**, for example "Checklist item "Write tests" assignee: old → new" or "... due: old → new". Quick changes to one item's assignee or due date are saved in order, and the last one stays. If you close the page while both are still being sent, the older one can still win (tracked in [#3522](https://gitlab.com/visiban/visiban/-/issues/3522)).

- The entry keeps the item's wording from that time (over 40 characters: cut with "…", hover for all). Older entries read "Checklist item assignee: old → new".
- The card face adds one suffix to its checklist count (a check mark and "3/7"): `· ⚑ 1` in red when unchecked items are past due in your timezone, otherwise `· mine 2` when unchecked items are yours. Overdue items don't change the status line or border.
- **Hide completed** hides checked items until you close the sheet.

### Checklist event grouping

Sequential checklist events of one type collapse into one entry: "Added checklist items: "item a", "item b", "item c"".

## Movement history

Every column or swimlane change (not a reorder within one cell) writes a `CardMovement` with `movement_type` `move`, `archived`, or `unarchived` (restored from the Activity drawer's Archived tab), plus optional notes.

The `from_column_uid`, `to_column_uid`, `from_swimlane_uid`, and `to_swimlane_uid` fields are permanent. Correlate history in another system with these [stable UIDs](../api/stable-uids.md), not names or IDs.

## Activity log

The activity log tracks field changes:

| Change | Recorded |
|---|---|
| Title, priority, weight, assignee | Old and new value |
| Due date | Old and new date (or "none" if cleared) |
| Labels | Added (+) and removed (-) |
| Description, attachments | Flagged (content not stored) |
| Comment added, edited (1.3+) or deleted (1.3+) | Flagged (no comment text) |
| Extension details edited (1.3+) | Flagged (no section, field or value named) |
| Relation added or removed (1.3+) | Blocks, blocked by or relates to, and the other card's title then; on both cards |
| Checklist item added, checked, unchecked, deleted | Item text |

## Deleted cards keep their history

> **Changed in 1.2**

Deleting a card, or its column or swimlane, keeps its movements until the board is deleted or a superuser runs [`purge_card_history`](../administration/card-history-retention.md). Comments, description and checklist go with the card.

- **Board History view:** the movements stay listed, under the title at each move, but not under the **Swimlane** filter (it uses a card's current swimlane).
- **Metrics:** Summary, Analytics, and the stale check count only existing cards.
- **Privacy:** board members keep seeing a deleted card's titles and movement notes until a purge.

<span class="vb-version" title="Added in 1.3">1.3+</span>

The **activity trail** (old and new field values, checklist and block events) is kept too, outside the History view. The JSON export and import carry deleted cards' history; CSV export does not ([why](../adr/0017-csv-deleted-card-history.md#csv-deleted-card-history)).

[Card History Retention](../administration/card-history-retention.md) covers who can read this history, the Django admin (`/admin/`), and purging.

## Imported history

> **Changed in 1.2**

A [JSON import](export-import.md#import) with **Card history** included brings the file's movements and activity entries, with their original timestamps. Each is recorded under the person who ran the import (`moved_by` / `actor`). The file's username is kept as plain text in `imported_from_username`, never matched to an account.

- The **Comments and history** tab shows "by Kelly · imported, originally alice"; the board's History view shows "imported, originally alice". With no name in the file, it says "imported".
- Entries recorded after an import, and history imported before 1.2, have `imported_from_username: null`.
- Comments from a JSON or [Trello import](trello-import.md#comment-authors) work the same way.
- A re-import keeps the first source name. CSV export notes it in **Movement History**: `…|Kelly (imported, originally alice)`.

## How dwell time is calculated

**Dwell time** is how long a card stayed in one column, from entering to leaving, or until now. A swimlane change doesn't end a stay. Archiving ends it, and restoring starts a new one.

Analytics averages it per column to flag outliers; see the [flow metric definition](../development/flow-metric-definitions.md) and [Analytics](analytics.md#flow-metric-definitions).

## Stale card detection

A card is stale when it has been in its column longer than that column's stale threshold (default: the board's `staleness_threshold_days`, 7).

Time counts from when it entered *(1.3+)* (or its release date, for a card released from planned, if later), else its last move, else creation (such as a Trello or CSV import). Swimlane and sub-column moves don't reset it. [Notifications](notifications.md) covers the daily stale-card digest.

### Card aging tint

> **Changed in 1.2**

The tint deepens with the card's age in its column, in fixed multiples of that column's stale threshold:

| Time in the column (multiples of the threshold) | Tint |
|---|---|
| Below the warning point | None |
| Warning point up to 1× | Faint yellow |
| 1× up to 2× | Orange |
| 2× up to 3× | Red |
| 3× and beyond | Deep red (no outline: only an overdue card has a red border) |

- **Edges:** each step starts exactly at its edge. With a 14-day threshold, a card idle exactly 28 days is red.
- **Age only:** the tint marks cards that need a look, not that they are stuck; a card waiting on an outside party ages the same way. There is no green step.
- **Done and never-stale columns:** no tint, no "Stale" badge, no digest entry.
- **Why:** the tooltip names the column and the number's source; the opened card has a **Status** line, and the card menu offers **Why is this stale?** on stale and near-stale cards.
- **Urgent too:** from 2× the threshold, an Overdue, Due soon or Blocked status line adds the idle days: *Due in 2 days · Stale 43d* (at Dense, *Due soon · 43d*).

Color is never the only signal:

- Card text fades with age, and the darkest step adds an inner outline.
- A stale card's status line reads `Stale: 41 days in Review` (`41d` at Dense; `Stale 41d` when less than 180 px is left after the due date).
- Hovering a tinted card shows board admins the idle days, threshold, multiple and blockers; other members see `Stale: 41 days in Review · Age counts from when the card entered the column` (no `Stale:` on a yellow card), plus any blockers on a stale one.
- Where no stale status shows (Compact layout, or an overdue or due-soon status line), a meter before the title shows one to three solid bars (1×, 2×, 3× and beyond), or a short outlined bar for the yellow step. In Compact there is no tint, and the meter sits at the card's left edge, before the title. The meter never makes a card taller; a long title is shortened a little sooner.
- Screen readers hear the status-line wording, or "9 days in Review, approaching stale" on the yellow step.

The **warning point**, `stale_warning_pct`, is the percentage of the threshold used before the yellow tint appears: 75% of 14 days is 10.5 days. `0` turns the yellow step off; `100` puts it at the threshold.

Set it in **Board Settings → Rules & limits → Card aging settings**, and thresholds in [Stale card threshold](board-settings.md#stale-card-thresholds). The [analytics heatmap](analytics-heatmap.md#color-coding) uses the same warning point.

## API access

```
GET /api/v1/boards/{board_id}/cards/{card_id}/movements/
GET /api/v1/boards/{board_id}/cards/{card_id}/activities/
```

The [timeline endpoint](../api/card-history.md#timeline) merges both, plus (1.3+) sub-column moves.

## Board-level movement history

The board's **Full history** (in the Activity drawer, the **Board actions ⋮** menu, or <kbd>H</kbd>) shows movements of every type, including archive and restore; see [History view](board-presets.md#history-view).

<a id="api"></a>

The [board movements endpoint](../api/board-analytics.md#get-apiv1boardsidmovements) (`GET /api/v1/boards/{id}/movements/`) filters by swimlane, column, user, parent card (1.3+), date range, and movement type, 50 per page.

*Changed in 1.3:* its dates are days in the board's time zone.

<span class="vb-version" title="Added in 1.3">1.3+</span> **All activity**, beside **Moves** at the top of the same view, lists comments, field changes, blocks and everything else recorded on the board's cards; see [All activity](board-presets.md#history-all-activity). Its API is the [board timeline endpoint](../api/card-history.md#board-timeline).
