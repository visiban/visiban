# Set column limits and stale thresholds

Flag old cards and cap work in progress.

Part of [Board layout](board.md).

## Column stale threshold

<span class="vb-version" title="Added in 1.3">1.3+</span> A column can have its own number of days before its cards are stale, or never go stale. Only then does its header show a pill, to board admins and to anyone with **View › Show column rules** on (or with the **Always show column rules** lock). A column on the board default shows nothing.

| Viewer | Pill | Never stale |
|---|---|---|
| Board admins | **Stale after 14 days** with the stale-card count, such as **Stale after 14 days · 2 stale cards** (clock) | **Never goes stale** (crossed clock) |
| Everyone else | **Stale 14d** (clock) | **Never stale** (crossed clock) |

- **Narrow headers:** below 322px the admin text shortens to **Stale 14d** (**Never stale** for a never-stale column), and below 215px only the icon is left. For others the word goes first (below 260px), then the number (below 200px); the icon stays. A phone shows only the icon, in the column's action row.
- **Select the pill** to read what it means. Everyone gets **Show stale cards** (turns the Stale chip on); board admins also get **Change for** the column and **Edit all columns**.
- **Hover** for a summary such as "Cards go stale after 14 days without movement (set on this column)". For board admins, a card's hover note and Status row use the same wording. Everyone else sees the fact first, in whole days ("Stale: 14 days in Review"), with the threshold and its source behind **Why is this stale?** on the Status row.
- **Age** counts from when a card entered its column (moving between swimlanes or sub-columns does not restart it), or from the release date for a card released from planned, as its tooltip and Status row say.
- A stale card still carries its **Stale** badge, and the opened card's **Status** line names the days it is measured against.

**Managing a column:**

- Drag a column header's color dot left or right to reorder it, or use **Move column left** / **Move column right** in its `⋮` menu (the keyboard path; admins).
- Use the **`⋮` kebab** on its header (shown on hover or keyboard focus; always shown on touch). The menu is headed by the column's color and name.
    - Board admins get **Rename**, **Column settings…**, **Move column left** / **right** (not offered past an end of the board), **Insert column left**, **Insert column right** and **Delete column…**; double-clicking the name also renames.
    - On touch the menu starts with **Column policy** and **Collapse column**.
    - Members and viewers get one item, **Column details**: the same dialog with every value as read-only text.

    <a id="column-settings"></a>**Column settings** <span class="vb-version" title="Changed in 1.3">1.3+</span> is one dialog with a list of sections on the left. Each entry in the list shows the section's current value, and a section you changed says **Edited**:

    - **General:** name, color, and whether cards can be created in the column.
    - **Limits & aging:** WIP limit, weight limit, [class limits](#class-of-service-limits) when the board has a class of service, and **Stale after** (the board default, a number of days, or **Never goes stale**).
    - **Entering this column:** **Guidance**, the entry criteria and whether the mover is shown them or asked to confirm them, marked **Not enforced**, and a read-only summary of the column's entry requirements with a link to **Board settings › Rules**.
    - **Completion:** **Count as completed** and the **Definition of done**. Changing Count as completed recalculates past cycle time, lead time, throughput and the flow chart.
    - **Sub-columns & checks:** sub-columns, checks and swimlane exceptions, and what time in the last sub-column counts as (changing it also changes past reports). It saves with the rest of the dialog in one **Save**; see [Sub-columns & checks settings](sub-columns.md#stage-settings).

    **Save** saves General, Limits & aging, Entering and Completion as one change.

    - Closing with unsaved changes (Escape, clicking outside, **Close**, **Cancel** or the Board settings link) asks **Discard unsaved changes?**, with **Keep editing** selected.
    - If someone else changes the column while you edit, the dialog says **This column changed elsewhere**: untouched sections show the new values, and your edits are kept.
    - On a phone the dialog fills the screen: the section list first, then one section at a time. See [Stale card thresholds](board-settings.md#stale-card-thresholds).
- The kebab is the keyboard-accessible path; mouse users can also drag a column onto the [trash zone](board-columns.md#column-trash-zone) for the same delete confirmation.

For the Overdue, Stale and Due soon Show chips and the Blocked only button, see [Show chips](cards-display.md#show-chips).

## Hard WIP enforcement

By default, WIP limit enforcement is "soft": board admins can bypass a full column by appending `?force=true` to the request. The **Hard mode (no admin override)** board setting removes this override entirely. When enabled:

- Moving a card into a column at or over its WIP limit, creating a card in it, and restoring an archived card into it are blocked for **all roles**, including board admins and site admins.
- `?force=true` is ignored for every role.
- The one exception is [putting back a card you just moved](#putting-a-card-back).
- The API returns a `409` error with `code: "wip_hard_blocked"`.
- The toast indicator uses a blocked icon instead of a warning icon to distinguish hard blocks from soft blocks.

Hard enforcement is **off by default**. Enable it in **Board settings → Rules & limits → Enforce WIP limits → Hard mode (no admin override)**; turning it on asks for inline confirmation because it applies board-wide immediately.

!!! tip
    Hard WIP enforcement is useful for teams that treat WIP limits as a strict policy rather than a guideline. To unblock a column, move a card out of it or ask an admin to raise the WIP limit. A board admin is told to raise the limit in **Column settings** (**Edit swimlane** for a swimlane limit) instead.

**Where limits are checked:** WIP and weight limits, soft or hard, are checked whenever a card is moved into a column, created in it, or restored into it from the archive, and weight limits also when a card's weight is raised. The same paths also check a swimlane's own limits; see [Swimlane limits](swimlanes.md#swimlane-limits).

- [Board import](export-import.md#import) is an exception: it restores a board as it was exported, so an imported column can start out over its limit.
- <a id="putting-a-card-back"></a>**Putting a card back** is the other (1.3+): for 5 minutes you can return a card to the column and swimlane you just moved it from, even when that place is full, in Hard mode too.
    - It works however you move it: a drag, the card menu, **Move**, or **Move back** on the [leave warning](sub-columns.md#sub-columns-and-tracks). The column is not marked as refusing the card.
    - After you reload the page, the board can mark the column again; the card still goes back. A [child card](child-cards.md) moved from its parent is the exception: its full column is then unavailable there, so move it on its own board.
    - It holds for your own last move of that card. Once someone else moves the card, or it changes sub-column, becomes heavier or changes class, the usual limits apply. So they do if you reverse a return that went past a limit.
- When a bulk action is refused by a limit, the message names the column or swimlane that is full and gives the next step, but only when every refusal is the same kind of limit. With several full swimlanes it names the first in board order and says how many others.
- When a new card or a restore is refused, the add-card field or the card's row in the **Archived** tab of the Activity drawer says which limit was reached, and the card stays where it was.
- A refused move, add or restore ends with a next step, wherever it shows (toast, card **Move** popover, card preview **Move** form, add-card field, **Archived** tab, **Add child**, a bulk move's message or **Fill in and move**):

    | Refusal | Next step shown |
    |---|---|
    | Soft limit, no override | Move a card out of the column (or swimlane) first, and ask a board admin to move the card anyway, or to raise the limit when adding, restoring (or to unarchive it anyway), using **Add child**, moving in bulk or using **Fill in and move** |
    | Hard limit | Move a card out, or ask an admin to raise the WIP limit. A board admin is told to move a card out, or raise the limit in **Column settings** (**Edit swimlane** for a swimlane limit) |
    | Move, with an override (board admins, assignees) | The **Move anyway** button |
    | Restore from the archive, with an override (board admins, assignees; *1.3*) | The **Unarchive anyway** button. A board admin is also told where to raise the limit |
    | Board admin adding, using **Add child**, moving in bulk or using **Fill in and move** (no override there) | Move a card out first, or raise the limit in **Column settings** (**Edit swimlane** for a swimlane limit) |
    | [Class limit](#class-of-service-limits) (*1.3*) | The same steps, for a card of that class: only one of those makes room |
    | Weight increase on a card (*1.3*) | **Raise to N anyway**, with an override; otherwise a line saying that a board admin can raise it |

- On a board with no columns, a board admin sees "No columns yet. Add one to get started." with an **Add column** button; everyone else sees "No columns yet. A board admin can add them."
- When a weight increase is refused, the card detail shows the reason under the weight control and the weight reverts. This includes putting back a weight you just lowered in a column over its weight limit. **Raise to N anyway** saves it past the limit.

See [Field Enforcement](../architecture/field-enforcement.md).

<a id="class-of-service-limits"></a>

## Limit a class of service in a column

<span class="vb-version" title="Added in 1.3">1.3+</span>

A **class of service** says how a card should be treated, for example Expedite, Fixed date or Standard. A board uses one of its dropdown card fields as its class of service, and each column can then limit how many cards of a class it holds: at most one Expedite card in Proposal, say.

**Set it up** (board admins):

1. Open **Board settings → Rules & limits** and find **Class of service**. Pick a dropdown card field, or choose **Create a Class field** to add one with **Expedite**, **Fixed date** and **Standard**. It is an ordinary card field: rename it, or change its choices and colors, in the **Card fields** tab. The new field is pinned to the card face if a pin is free.
2. Open **Column settings… → Limits & aging** on a column and type a number under **Class limits** for each class to limit. Empty means no limit.
3. Give cards a class in the card's custom fields.

**See it:** a column with class limits shows the **Policy** button to everyone. It lists each limited class with its count, such as **Expedite 1/1 · At limit** or **Over WIP · 2/1**, and the button has a warning icon while a class is over its limit.

- **A class limit applies as well as the column's WIP limit.** An Expedite card can still be stopped by a full column.
- **It follows the board's WIP enforcement.** With **Enforce WIP limits** off, class limits are shown and never enforced. With it on, a board admin can still use **Move anyway**. In **Hard mode** no one can.
- **All swimlanes count together.** Archived cards and cards with no class are never counted, and a card with no class is never stopped.
- **Changing a card's class is checked too.** Making a card Expedite in a column that already holds its one Expedite card is refused: the field goes back to the saved class and says why. There is no **Move anyway** there; make room or raise the limit first. Leaving a class is never refused.
- **A move inside the column**, between swimlanes or sub-columns, is never refused by a class limit.
- **While you drag**, a column with no room for the card's class shows, for example, **Expedite 1/1**.

- **Changing the setup:** when you rename a class, the field editor offers **Update these cards to the new name**; leave it checked and its cards and limits follow. Removing a choice removes its limits. If you pick another field as the class of service, the old limits stop applying and come back if you switch back. Choose **None** to turn class limits off.

A public [share link](board-settings.md#board-sharing) does not show class limits. [JSON export and import](export-import.md#what-a-json-backup-carries) carries the ones that apply.

**Compare classes:** on **Analytics**, set **Break down by** to your class field. The page then shows [**Cycle time by** that field](analytics-bottlenecks.md#break-down-by), one median per class, so you can see whether Expedite work really finishes sooner. Analytics uses each card's **current** class, not the class it had when the work happened: changing a card's class moves its past cycle time to the new class.

**Urgent work and a full column:** a class limit caps that class and reserves no room for it. To let one more card in for urgent work, raise the column's WIP limit by one and set an Expedite limit of 1. With **Enforce WIP limits** on, a second Expedite card is then refused, although a board admin, or a [card's assignee who is allowed to](#letting-a-cards-assignee-move-it-anyway-since-13), can still use **Move anyway**. Only **Hard mode** stops everyone, and with enforcement off the limits are only shown. A card of any other class can also take the extra place.

**Yes, but:** class and priority are separate. Priority says what to work on first and has no limit; a card can be Expedite and Low at once, and nothing points that out. A **Fixed date** class is only a name: it does not need or read a due date.

<a id="letting-a-cards-assignee-move-it-anyway-since-13"></a>

## Letting a card's assignee move it anyway

<span class="vb-version" title="Added in 1.3">1.3+</span>

By default only board admins can use **Move anyway** past a WIP or weight limit in Block mode. A board admin can turn on **Let a card's assignee move it anyway** (Board settings › Rules & limits › WIP & weight limits).

The card's assignee can then move it past a Block limit too, with a reason, unless they assigned the card to themselves. Hard limits still stop everyone.

The same people get **Unarchive anyway** and **Raise to N anyway**, on a card they may restore or edit. A member can do that only to cards they created, unless they are a moderator.

Every override is recorded in the card's history with who did it, on what basis (admin or assignee) and the reason. The reason is visible to everyone on the board. Turning the switch on or off, and changing any WIP or weight enforcement setting, is recorded too.

## At-limit WIP indicator

<span class="vb-version" title="Added in 1.2">1.2+</span>

The column header always shows `count/limit` and a full meter at the limit. The **Show at-limit WIP indicator** board setting (off by default, admin-only, in **Board settings → Rules & limits → Limit enforcement**) adds a cue to collapsed columns and does not change the expanded header:

- **Collapsed columns:** with the setting on, a collapsed column exactly at its limit shows its card count in stronger text with a small `=` after it. Its tooltip reads "Expand \"Name\" · At WIP limit (N/N)", and the collapsed button's accessible name also carries the limit state (at WIP limit, over WIP limit, or over weight limit). With the setting off, a collapsed column at its limit looks like any other.

This setting is purely ambient: it does not change limit enforcement, which is controlled independently by **Enforce WIP limits** / **Hard mode (no admin override)** above.
