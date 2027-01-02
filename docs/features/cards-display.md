# Choose what a card shows

Set how much each card shows on the board.

Part of [Cards](cards.md).

## Card density

<span class="vb-version" title="Added in 1.1">1.1+</span>

A board admin chooses one of three layouts in **Board Settings → Display → Card density**. Density does not change the swimlane band, which shows the first two lane fields at every tier (or, once the board has explicit [Show settings](custom-fields.md#choosing-where-each-field-shows-band-details-hidden), its Band fields):

| Tier | Best for | What appears on the card face |
|---|---|---|
| **Comfortable** *(default for new boards)* | Occasional users; teams who want a clean glanceable board | One status line under the title, a chip row and a footer |
| **Standard** | Mid-density boards | The same footer at a tighter budget: title on up to two lines, up to 2 chips + `+N` and 2 counts, no subtitle; due date, weight (only under an active weight limit) and assignee stay |
| **Dense** *(default for boards upgraded from 1.0)* | Power users who use every field every day | A single row: title, a short status (*Overdue*, *Due soon* or *39d*), the first pinned field with a value (at most 30% of the row) and the assignee avatar |

**Yes, but, at Comfortable:**

- The chip row holds priority (at High and Urgent), pinned fields and labels, at most 3 chips, then `+N`.
- The footer holds one paperclip count for links and files, checklist progress, weight (only under an active weight limit), due date and assignee avatar.

At Dense:

- Labels, checklist, attachments, the reference link and the full due date are not drawn, and weight shows only under an active weight limit. A screen reader hears each in the card's name. The hover peek shows the due date, labels, checklist progress, weight, attachments and reference link; the summary and detail panel show the labels and due date.
- Priority, the description icon, the moved-N-days text and the recently-moved dot are not drawn.
- When the row is too narrow, items give way whole, never overlapping or wrapping: the pinned field turns into `+1`, then the secondary marks and idle days (*· 43d*) drop, then the status word (its symbol stays, and screen readers still hear the word). The assignee avatar is always whole and last. The title keeps at least 8 characters, and shortens further only in a very narrow column, to leave room for the status symbol, the `+1` and the avatar.

With [Card layout](#card-layout) set to **Compact**, density also sets each one-line card's height and narrowest width, so it decides how many cards sit across a cell: Comfortable 36 px tall and at least 20rem wide, Standard 30 px and 17.5rem, Dense 26 px and 12rem. On a touch screen a Compact card is at least 46 px tall and 4rem wider.

<a id="overdue"></a>**Overdue:** a card is overdue when it has a due date before today and is still open. A card in a done column or an archived card is never overdue or *Due soon*.

- "Today" is the date in the instance time zone (`INSTANCE_TIMEZONE`, UTC unless your administrator sets it; see [Instance time zone](../administration/configuration-features.md#instance-time-zone)), so a card due today is *Due soon* until midnight in that zone, then *Overdue*.
- The Overdue status line and border, the Show chips, the lane counts, the **Overdue** filter and [auto health status](health-status.md) use this rule.
- Two things still follow your personal time zone: the due date's own label (*Due today*, *Due tomorrow*) and the **Due today** and **Due this week** filters, so around midnight a card can match neither **Overdue** nor **Due today**.
- The card list's `?overdue=` API filter applies only the date part, so combine it with the column and archive filters for the full rule.
- The due-soon notification skips cards in a done column too.

**Pinned fields never show a cut-off value.** In a narrow column the field's name shortens first.

- If the value itself does not fit (a long text, or a value that would read as a wrong number, such as `$4` for $4,250), the field moves into the `+N` after the chips. Hover `+N` to read every hidden field in full (screen readers hear them too).
- At Dense, a field with no room shows as `+1` after the status; hover it to read the full `Name: value`.
- The `+1` stays in a narrow column, beside the status symbol. Two kinds of card can lose it: one that shows **Reassign**, because the chip and the title come first, and one too narrow for a readable title beside the marks (under about 130 px, or 180 px on a touch screen; 10 to 25 px more when the card shows a weight). The value is then still in the card's name for screen readers, and in the card summary and detail panel.

**Status line:** it picks the most urgent of Overdue, then Due soon (within 72 h), then Stale (server-flagged from the card's time in its column against that column's stale threshold). A card [waiting until a date](blocked-cards.md#waiting-until) is not stale until that date, unless an active blocking relation blocks it, and shows a neutral **Waiting until Nov 3** line instead. A card that is on track has none.

- At Comfortable and Standard it is the one lead line under the title. A stale card reads *Stale: 14 days in Review*: whole days since it entered the column, or since it was released from planned, whichever is later. It reads the short *Stale 14d* only when less than 180 px is left after the due date.
- At Dense it shortens to *Overdue*, *Due soon* or the idle days (*39d*).
- <span class="vb-version" title="Added in 1.3">1.3+</span> A blocked card can carry a **Waiting until** date. Until then it stays blocked, but its status line is the neutral *Waiting until Nov 3 · 41d idle* and it is not stale; see [Waiting until a date](blocked-cards.md#waiting-until).
- When a card 2× or more past the stale threshold leads with Overdue, Due soon or Blocked, the idle days join the same line: *Due in 2 days · Stale 43d* (Dense: *Due soon · 43d*).
- A stale card never gets a red border, however long it has been idle. The card face has no "Just moved" badge.

## Show chips

<span class="vb-version" title="Added in 1.3">1.3+</span>

The board's toolbar has three quick-filter chips, **Overdue**, **Stale** and **Due soon**, each with the number of cards on the whole board (on a phone, under the **Filters**, **Lanes** and **View** buttons; see [Board toolbar layout](board-toolbar.md#board-toolbar-layout)).

- **Click a chip** to hide every card that does not match, in every swimlane and sub-column. There is no **All cards** chip: click a chip that is on to turn it off.
- **A card can be under two chips.** **Stale** is every stale card, including those that are also overdue or due soon, so its count matches the column headers and Home. The card itself still shows one status line.
- **Several chips can be on at once**: the board shows cards matching any of them (Overdue and Stale together show cards that are overdue or stale). A card under both shows once, so the count can be less than the two chip counts added together.
- **Clear** turns every chip off and leaves the Filters alone.
- **Count:** while any chip is on it reads **Showing X of N cards**. X is the cards the board actually draws (after the chip and the Filters, not counting lanes hidden by lane rules or the View menu; cards in a collapsed lane or column still count); N is the whole board. With no chip on, it reads the board totals (cards and swimlanes).
- **Shareable, not saved:** a chip is kept in the page address (`?show=overdue`, `?show=stale` or `?show=due_soon`, or a comma list such as `?show=overdue,stale`), is not remembered between visits, and combines with the Filter panel.
- Column counts, WIP meters and lane counts keep counting the whole column or lane.
- The colored squares on a collapsed swimlane use the chip swatch colors. The active chip is shown by bolder text and a blue border, not by color alone.
- **Collapse all** and **Expand all** for swimlanes are in the toolbar's [**Lanes** menu](swimlanes.md#the-lanes-menu) *(1.3+; before, a **Collapse all lanes** button in this row and the **View** menu)*. Screen readers announce "Collapsed all N lanes" or "Expanded all N lanes", as does the **Expand all swimlanes** button on the strip that appears when lanes are collapsed ("Collapsed all lanes" when the count is not known).

Fields the card face omits (weight without an active weight limit, and everything Dense drops) still appear on the [card peek](cards.md#card-peek) metrics line, for example `Weight 5 · 2 links · 3 files`. The detail panel always shows everything.

**Upgrading from 1.0:** existing boards are migrated to **Dense** until an admin chooses otherwise. Per-user per-field hide preferences from 1.0 (browser-stored) are silently dropped. The admin's setting is the default density for everyone, unless a member sets a personal override (below).

### Personal density override

<span class="vb-version" title="Added in 1.2">1.2+</span>

Any board member, not just admins, can flip **Use my own density** in **Board Settings → Display** and choose Comfortable, Standard or Dense for their own view. It changes nothing for anyone else.

- The override is stored in the browser (not synced across devices) and is board-scoped. Turning it off, or clearing it, reverts that device to the board's admin-set default.
- A [board preset](filtering.md#board-presets) you apply can set it too, and the Display tab then says which preset set it. An override you set yourself is never attributed to a preset, even when its value matches one.
- When the board has a default preset that sets a density, turning the override off returns you to that preset's density.

Empty cells show a dashed border to indicate they are valid drop targets even when no cards are present.

## Card layout

The **Card layout** control in the toolbar's **View** menu switches between two display modes; the menu explains it. Layout sets how cards are arranged, and [Card density](#card-density) sets how much each shows, plus Compact row height and width (above). On a phone (below 600 px) Compact is one card across in one-line rows of at least 46 px (the touch target), and density barely changes them. The choice is stored per browser, so a phone where you picked Compact now shows Compact rows; pick **Expanded** in **View** to go back.

| Mode | Description |
|---|---|
| **Expanded** (default) | Full card face with title, label pills, assignee avatar, checklist progress, and a status line (only an overdue card has a colored border) |
| **Compact** | One-line cards, as many across in each cell as the column fits at the density's card width |

**Yes, but:**

- **Compact:** sub-columns use their own width. See [Card aging tint](card-history.md#card-aging-tint).

**Compact line, left to right:** the most urgent signal as a glyph (filled flag overdue, outlined flag due soon, bars stale, or the blocked glyph; a waiting card never shows the stale bars until its date, unless a blocking relation blocks it), the title, a short word ("Overdue", "Due soon", "41d", "3d"), **⇄ Reassign** when the card needs a new owner (just **⇄** when narrow), up to two values (pinned fields with a value, then labels), **+N** for the rest, and the owner's avatar.

- When narrow, the least important items give way first and **+N** counts what is hidden. Board card weight counts in **+N** ("Weight: 3"); hover **+N** to see each hidden item.
- With a mouse or trackpad, a card 320 px wide or more with at most one mark always keeps both values (the word after the title gives way first). On touch, **⇄ Reassign** keeps its word ahead of the values, so a narrow card needing a new owner may show one value.
- Compact cards have no colored border, aging tint or shadow: the glyph carries the state.

<span class="vb-version" title="Added in 1.3">1.3+</span> The first time you see Compact cards with a mark, a one-time note on the **View** button says: "Marks on compact cards: a filled flag is overdue, an outlined flag is due soon, bars are stale, and ⇄ means the card needs a new owner. Press and hold, or hover, a card for details." It takes no focus; **Got it** or Esc closes it, and it is not shown again on your account.

A dragged Compact card leaves a dashed, title-only outline in the cell, and the card under your pointer keeps its width. Hovering shows the **⋯** menu button left of the avatar.

The preference is stored per user in `localStorage` under the key `user:prefs:card-layout` and persists across boards and sessions.
