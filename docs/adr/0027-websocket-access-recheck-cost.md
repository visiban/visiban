# ADR 0027: WebSocket access re-check cost

<a id="websocket-access-recheck-cost"></a>

| | |
|---|---|
| **Status** | Accepted 2026-12-26 (owner sign-off, #2008); implemented as recommended on 2026-12-12. The owner's ruling is recorded as a dated note under this record. |
| **Date** | 2026-12-26 |
| **Issues** | #2008 |

Migrated from the former single log, [Technology Decisions](../architecture/decisions.md), by #1354; the text is unchanged except for the links.

**The question:** every open board or group socket re-verifies its user's access from the database (#1477), so the database load from open sockets grows with the number of sockets. Should that cost be cut, and how, without loosening the bound on how long a removed user's socket can keep receiving frames?

**Where the question came from:** the 1.2 `/pre-release` audit (full, 2026-10-29), not a user report or a measurement under load. No persona panel was run for this record.

**What the code does:** `BoardConsumer._check_access` (`backend/boards/consumers.py`; `GroupConsumer` mirrors it) re-resolves access only when a frame arrives or a keepalive ping fires *and* the socket's window has lapsed: `ACCESS_RECHECK_SECONDS` (5 s) plus a per-socket jitter of up to `ACCESS_RECHECK_JITTER_SECONDS` (2 s), so about 7 s. A re-check runs `load_live_ws_user` (the user row and its handshake credential) and `_lookup_role` (the board with its group-ancestor chain, then `get_board_role`'s membership and possibly group reads): about 3-4 queries. N sockets on a board with steady writes therefore cost about N x 3-4 queries every ~7 s in the process that holds them, and N idle sockets the same every 30 s (`PING_INTERVAL`). Channels runs that work on one thread-sensitive executor per process, so under load the cost shows as frame latency, not as errors or query-count regressions.

The window is the documented revocation bound: `docs/api/websocket-delivery.md` § Access re-check and eviction (and the "Watch out" notes under § Member events in `docs/api/websocket-events-access.md`, which rely on it for group joins and role changes), and the WebSocket rows of Rule 2 in `docs/development/security-invariants.md`.

## Options

**A. Lengthen the window for non-privileged roles.** For example 30 s for viewers and members, 7 s for admins.
- *Against:* the window bounds exposure for every role, not just admins. A removed viewer still receives card titles and descriptions until the window lapses, which is exactly the data #1477 stopped leaking. It changes a documented security bound, so it is an owner decision, not a performance default.

**B. Cache the role per (user, board) per process, shared by that user's sockets.**
- *Against:* it only saves queries when one user has several sockets on the same board in the same process (several tabs). The N in the cost is mostly distinct users. No membership or group write invalidates a role cache across processes today, so the cache could live no longer than the window without stretching the bound, which leaves it a deduplication of tabs and nothing more.

**C. Resolve access per board, not per socket.** One batched query per board per window resolving every subscriber's role, with a per-process registry of the sockets on each board.
- *For:* the only option that turns the membership and group reads from N queries into a constant number.
- *Against:* a new subsystem (a registry and a coordinator task per board per process, with its own failure and fail-closed paths). The user row and credential checks stay per socket, because they are per credential, so it saves about half the queries, not all of them. Not justified without a measurement showing the latency.

**D. Skip the re-check while no frame is forwarded.** Already how it works: the check is lazy, run only for a frame or a ping after the window lapses, so an idle socket costs one check per ping.

**E. Keep the window and the per-socket check, and document the cost (recommended, implemented).**
- *For:* the revocation bound and every document that relies on it stay true. Operators get the cost model in [Sizing](../administration/sizing.md#websocket-access-re-check-load) and can spread sockets over more replicas, since each process carries only its own sockets.
- *Against:* the cost keeps growing linearly with open sockets.

## Recommendation

> **RECOMMENDATION (implementer proposal, implemented): option E.** No code change: the window stays at 5 s plus up to 2 s. If a measurement shows re-check latency under load, option C is the next step and wants its own issue; option A needs an explicit owner ruling because it loosens a security bound.

**Load-test coverage:** the nightly load test (`scripts/nightly_load_test.py`) has no WebSocket scenario today. A scenario that holds N sockets on a busy board and measures frame latency needs a WebSocket client in that script, and its p95 budget can only come from a run on the load-test host, so it would land with `"budget_p95_ms": null`. It stays open under #2008 for that reason, and would need a `pending_budget` entry citing that issue.

**Note (2026-12-26):** the `ws_access_recheck` scenario now covers this; its p95 budget is pending in #2008.

**Note (2026-12-27):** the budget is set: 480 ms p95, from one scheduled run on the load-test host (job 19334458775, p95 342.5 ms).

**Implemented on branch `feat/1743-broadcast-decide-whether-group-join-and-`:** this record and the [WebSocket access re-check load](../administration/sizing.md#websocket-access-re-check-load) section of the sizing page.

**2026-12-26:** the owner accepted the recommended option (E): the WebSocket access re-check window stays as it is.
