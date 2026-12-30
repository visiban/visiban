# ADR 0034: An event cursor on `/full/` closes the load-to-connect gap

| | |
|---|---|
| **Status** | Accepted, implemented in 1.3 (#2089). 2026-12-21. |
| **Date** | 2026-12-21 |
| **Issues** | #2089, #1968, #2038, #2053 |

**The question:** A client reads `GET /api/v1/boards/{id}/full/` and then opens the board's WebSocket. The server adds the socket to the broadcast group only during the handshake, so an event committed after the board was read and before the socket joined is in neither. #1968 re-read the board when the gap was over 1 second. How should the rest of the gap be closed without reading the heaviest endpoint twice on every open?

**Options considered:**

- **1. An event cursor on `/full/`.** The snapshot says where the change feed picks up, and the client replays from there on the first open.
- **2. Open the socket first, then fetch `/full/`.** Frames are buffered and applied over the response. Every board open waits for a handshake, and a network that blocks WebSockets needs a second load path with a timeout.
- **3. Accept the gap.** It is short, but it is present on every open, and a missed frame stays missed until the tab regains focus.

**Decision:** Option 1.

- `/full/` checks access, then reads the feed's commit-safe horizon (`feed_horizon`, #2053), then reads the board. In that order every event at or below the horizon is in the snapshot, and an event that commits during the read has a higher id and is replayed.
- `event_cursor` is the reader's own position (`reader_position`), never the board-wide id. That id can be a row the reader is not shown, which would answer `410` and reveal that a hidden event happened.
- `event_cursor` is `null` when the horizon could not be proved, usually because a write is in flight. Concurrent readers can also fail each other's probe, so `null` (and `held_back`) does not always mean a write was committing. `0` is a valid cursor.
- `/events/` gains `held_back`, because an empty page otherwise looks the same whether the reader is caught up or a write is still committing.
- The web app replays one page on the first open only, holding live frames until it is applied. If the page cannot be proved complete, it re-reads `/full/` once. A slow first open (over 1 second) of a board with a card that has a parent also re-reads instead. A reconnect still re-reads `/full/`.

**Why:** the common open costs one small feed read and a fixed number of indexed queries on `/full/`, instead of a second full read or a slower first paint. Both fields are additive. While a write is in flight, the horizon probe runs up to 3 times with 20 ms sleeps between, so every `/full/`, including a reconnect's, can pay up to 2 extra queries and about 40 ms.

**Yes, but:** a frame that is broadcast without a feed row has nothing to replay from: `webhook.changed`, and both sibling-count forms of `card.parent_changed` (`{card_ids, siblings: true}` and, above the frame cap, `{card_ids: [], reload: true}`). On a slow first open the web app re-reads `/full/` when a card on the board has a parent, as #1968 did. A frame sent in a gap of 1 second or less can still be missed, as can `webhook.changed`; the view it feeds catches up at the next re-read. A board with a long write in flight, such as a large import, gets `null` and re-reads. Replayed rows can repeat what the snapshot already holds, so applying them must be idempotent, as it already had to be for a re-read. The archived-card count is not: `/full/` counts archived cards before it reads the cards, so replayed card rows can leave it too high or too low (a card archived between the two reads is gone already and adds nothing; one restored and then deleted is subtracted and never added back). A replay that holds an archive, restore or delete row therefore re-reads the count. If that request fails, the count can stay wrong in either direction until the next re-read.

**Cards with no place:** a card created in a column or swimlane that was deleted while the board was being read is added by its replayed row, and the replayed delete finds no column to take it with. After the last event, the web app drops every card whose column or swimlane is not on the board (#3339).
