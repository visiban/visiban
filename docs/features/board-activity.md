# Follow board activity

See who is connected and what changed.

Part of [Board layout](board.md).

## Real-time indicator

The board header shows a **ConnectionStatus** indicator, just before **Activity** (on a phone, in the header's second line):

- **Healthy** — quiet: a small dot with the word "Live" (below 360px wide, the dot only)
- **Degraded or lost** — prominent: an amber pill for reconnecting/stale, a red pill for failed

Board state updates automatically when other users move cards or make changes. See [Real-time Updates](realtime.md).

## Activity drawer

<span class="vb-version" title="Added in 1.1">1.1+</span>

A right-hand panel that streams the most recent board events — card moves, creations, and membership changes — as they happen. Open and close it with **⌘\\** (Ctrl+\\ on Linux/Windows) or the **Activity** button in the board header.

<span class="vb-version" title="Changed in 1.3">1.3+</span> In windows narrower than 1024 pixels the drawer covers the right side of the board and works as a dialog: the board behind it is dimmed, <kbd>Tab</kbd> stays in the drawer, and selecting the dimmed area, **Close** or <kbd>Esc</kbd> closes it. In wider windows it floats over the board, which stays usable.

<span class="vb-version" title="Added in 1.3">1.3+</span>

The first time you open the drawer on a board, the **Recent** tab loads the board's saved card moves and creations from the last 7 days, newest first, and then adds new board events as they happen.

- Until then it shows "Loading activity…"; if the load fails, "Couldn't load earlier activity" with **Retry** appears above any live events.
- "No activity yet" means no moves or creations in the last 7 days and nothing since you opened it.
- Membership changes appear only as they happen, and archiving and unarchiving are not listed (the **Archived** tab and the **History** view show them).
- The drawer holds the 100 most recent rows; a note under the list says when a busy board has more. The **History** view has the full record.

The drawer has two tabs: **Recent** (the recent board events described here) and **Archived** (the board's archived cards, with **Unarchive**; see [Card archiving](card-archiving.md#viewing-archived-cards)). Press <kbd>Y</kbd> or choose **Show archived cards** in the **View** menu to open the drawer straight on the Archived tab. The drawer and the card detail sheet are never open together: opening one closes the other.

Each Recent row shows the actor's avatar, the card title, what happened beneath it (for a move, "Qualified to Discovery"; "Created" for a new card) and the time on the right. Membership events show the person's name with "joined the board" or "was removed from the board".

The **Filter** button beside the tabs opens a small panel with two choices. Select a choice with the mouse or with <kbd>Tab</kbd> and <kbd>Enter</kbd>; <kbd>Escape</kbd> closes the panel and returns focus to the button (a second <kbd>Escape</kbd> closes the drawer):

- **Kind**: *All*, *Moves* (includes creations), *Members*
- **Window**: *1h*, *24h*, *7d*. It defaults to **24h**.
    - If nothing happened in the last 24 hours but something did in the last 7 days, the drawer opens on **7d** once, when the saved activity loads, and says "Nothing in the last 24 hours. Showing the last 7 days." It never switches after you pick a window yourself.
    - When your window is what empties the list, the drawer says so ("No activity in the last 24 hours") and offers **Show the last 7 days**.

While either choice differs from its default (*All* and *24h*), the button is highlighted and shows how many are active, so a filtered feed is never mistaken for a quiet board.

The drawer is a live summary, not the audit trail. For the full history with no window filter, click **Full history** at the bottom of the drawer, where (1.3+) [**All activity**](board-presets.md#history-all-activity) also lists comments, field changes and blocks (also reachable from a card's **Comments and history** tab; see [Card History](card-history.md)).

## One card's activity <span class="vb-version" title="Added in 1.3">1.3+</span>

On a computer with a mouse, rest the pointer on a card until its summary opens, then press <kbd>Shift</kbd>+<kbd>A</kbd>. The drawer opens on **Recent**, showing only that card, with a **Card:** label naming it. It covers the last 7 days, unless you have already picked a **Window** in the drawer, which then applies. Remove the label to see the whole board again. Closing the drawer also removes it. On a busy board, the drawer may say "Not in the 100 most recent activities. See Full history." **Full history** still lists every move.
