# ADR 0026: Bounded blocked-peer fan-out

<a id="bounded-blocked-peer-fan-out"></a>

| | |
|---|---|
| **Status** | Accepted 2026-12-16 (owner sign-off, #2234); implemented as recommended (option C, cap 100) on 2026-12-12. The owner's ruling is recorded as a dated note under this record, never as a silent rewrite. |
| **Date** | 2026-12-16 |
| **Issues** | #2234 |

Migrated from the former single log, [Technology Decisions](../architecture/decisions.md), by #1354; the text is unchanged except for the links.

**The question:** archiving, restoring or deleting a card sends one `card.updated` per card it actively blocks (#449, #1634), so a card that blocks N others sends N frames, N change-feed rows and N webhook deliveries, with no upper bound. How should that fan-out be bounded without breaking the `{event, data}` contract?

**Where the question came from:** the 1.2 `/pre-release` audit (`broadcast-check`, wave 2, #1744), not a user report. No persona panel was run for this record.

**What the code did:** every path (REST archive, unarchive and delete, MCP `archive_card`, the Django admin card form and bulk delete, and column, swimlane and board deletes through `publish_blocked_peers`) reaches one function, `services.cards._broadcast_blocked_peers`. The render was already batched (one prefetch pass, constant queries), so the cost left was frames, feed rows and webhook deliveries, one per peer.

## Options

**A. Always one new bulk event in place of the per-card frames.** For example `card.bulk_updated` carrying every peer's serialized card.
- *Against:* a client that predates the event ignores it, as the contract tells it to (`websockets.md` "Clients should ignore unknown event types"), and so never sees any peer's new `blocker_count`, even for a card that blocks one other. That regresses every older client, the web app tab left open across an upgrade included. A list of full cards is also unbounded in frame size.

**B. Batch inside the existing event.** One `card.updated` whose payload gains, say, a `cards` list.
- *Against:* `card.updated` is documented as one complete card. An older client applies the top-level card and drops the rest, so it is wrong for all but one peer, silently. Changing what the payload means is not additive.

**C. Per-card frames up to a cap, one reload frame above it (recommended, implemented).** Up to 100 peers on one board, unchanged: a `card.updated` each. Above 100, that board gets ONE new `card.bulk_updated` `{ "card_ids": [], "reload": true }` instead, and nothing is rendered. The web app reloads the board silently on it.
- *For:* old clients are unaffected in every case that occurs in practice (a card blocking more than 100 cards on one board). The fan-out is bounded at 100 frames per board per write, and the frame above the cap is a few bytes, whatever N is. The parents' `card.children_changed` pings are bounded the same way (#2500): above 100 distinct parents on one parent board that board gets ONE `card.children_bulk_changed {"parent_ids": [], "reload": true}` instead. So are the siblings' `card.parent_changed {card_ids, siblings}` frames, one per parent: above 100 parents for one (child board, parent board) pair that pair gets ONE `card.parent_changed {"card_ids": [], "reload": true}` instead, with the same parent-board audience. The shape and the number are the 1.3 precedent: `card.parent_changed` (#2416) and `card.children_bulk_changed` (#2500) already send `{..., "reload": true}` above 100 ids.
- *Against:* above the cap, a client that does not handle `card.bulk_updated` (an older web app tab, a third-party socket client, a webhook subscribed only to `card.updated`) keeps the old `blocker_count` on those cards until its next resync or board read. The web app's open tabs resync on tab focus and reconnect, so they heal at the latest when the user comes back to the tab. A new event name rather than a reused one: neither existing `reload` frame means "cards changed", and reusing one would mislead a client that acts on its name.

**D. Keep today's behavior.** No regression at all, and no bound.

## Recommendation

> **RECOMMENDATION (implementer proposal, implemented): option C, cap 100.** It is the only option that bounds the fan-out and leaves every client correct in every case below the cap. The one trade-off for the owner: above 100 blocked cards on one board, a client that predates `card.bulk_updated` misses those `blocker_count` changes until it resyncs, instead of receiving 100+ frames. If that is not acceptable, the alternative is D (no bound) for 1.3 and C at 2.0.

**Implemented on branch `feat/1743-broadcast-decide-whether-group-join-and-`:** `BLOCKED_PEER_FRAME_CAP` and the reload branch in `backend/boards/services/cards.py`, `EVT_CARD_BULK_UPDATED` in `backend/boards/broadcast.py` (in `BOARD_CHANNEL_EVENTS`, so it is in the change feed and webhook-subscribable under `card.*`), the `BoardView.tsx` handler, `docs/api/websocket-events-cards.md` and `docs/api/card-moves.md`. Tests: `backend/boards/tests/test_blocked_peer_fanout_2234.py`, `frontend/src/test/boardCardBulkUpdated2234.test.tsx`. `card_ids` is always empty in this release, so a later sender may list ids below a cap without a new event; any such use would be recorded here. On sign-off, change this status to Accepted.

**2026-12-16:** owner accepted the recommended option (C, cap 100); #2234 closed.
