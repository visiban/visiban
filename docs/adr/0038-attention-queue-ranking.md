# ADR 0038: The attention queue uses the server's order and asks rarely

| | |
|---|---|
| **Status** | Proposed 2026-12-27 |
| **Date** | 2026-12-27 |
| **Issues** | #1358 (related: #2257, #2260, #2913, #2047) |

**The question:** The board can show a short line of the cards that need attention. Which cards are on it, in what order, and when may it ask the server?

## Decision

1. **One rule, on the server.** Which cards are listed, and the reasons for each, come from `needs_attention` in `flow_metrics`, through `GET /api/v1/boards/{id}/metrics/attention/`. The definitions are in [Flow metric definitions](../development/flow-metric-definitions.md#column-flow-starts-blocked-range-and-needs-attention-2260), from [ADR 0014](0014-flow-metric-definitions.md). The board asks for the last 90 days and 25 cards.
2. **The order is the same everywhere.** Cards with an age (cards in progress) come first, oldest first. Then the rest, longest unmoved first. Then by card id.
   The issue asked for a configurable percentile; that is superseded by the shared rule's fixed 85th percentile.
3. **Clients never re-rank.** The board shows the items as they came. It does not sort, drop or add any. The Analytics list has its own Sort and Group controls, which only rearrange the cards the server returned.
4. **The board asks rarely.** It sends a request only when:
    - the line appears, or its hidden browser tab becomes visible, and nothing was asked in the last 15 minutes, or
    - the viewer presses **Update** or **Retry**.

    Card changes and reconnects send nothing. They show "Cards changed" with **Update**. A failed request counts as asked, and an automatic one is not retried. An automatic answer that arrives while the viewer is on the list is shown when they leave it.
5. **Off by default.** Each viewer turns the line on in the View menu, per board. The choice is stored in the browser (`board:{id}:attention-strip`).
6. **Not in board presets yet.** Whether a preset can turn the line on is left to #2047.

## Why

- Two rules for "needs attention" would list different cards on the board and in Analytics, and nobody could say which is right.
- The request loads the board's history and holds one of the few analytics slots the server has. If every card change sent one, a busy board with ten viewers would use up the slots that Analytics needs.
- The line takes 40px from the board, so a viewer chooses it.

## Consequences

- **A blocked card that was never started can miss the top three.** It has no age, so it comes after every listed card in progress. It is still in the full list, unless more than 25 cards come before it.
- The line can be up to 15 minutes old, or older while its tab stays open and nobody presses **Update**. It says when the board's cards have changed since. It does not notice time passing, so a card that becomes stale while the board is open is added at the next request.

- **Leaving a board does not cancel its automatic request.** It finishes and is kept for the return. Opening several boards within a few seconds can therefore use the viewer's two analytics slots, and a later board then says Analytics is busy and offers **Retry**.

## Rejected

- **Blocked cards first.** It would fix the first consequence, but it is a second order: the same cards would run differently on the board and in Analytics.
- **Ranking in the browser from the cards already loaded.** The browser does not have the finished cards that the 85th percentile needs.
- **Refreshing on every card change, or on a timer.** See the reason about analytics slots above.
