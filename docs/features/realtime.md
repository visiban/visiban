# Board changes appear instantly for everyone

<a id="real-time-updates"></a>

WebSockets (Django Channels + Valkey) push every board change to all connected clients, with no polling.

**Why it matters:** Open tabs and teammates stay in sync without a page refresh.

**Yes, but:** background tabs can miss events. Visiban re-fetches the board when a tab returns to the foreground and after every reconnect; see [Tab-focus reconciliation](#tab-focus-reconciliation).

**Watch out:** production needs a Valkey instance and a proxy that forwards the session cookie on `/ws/`; see [Real-time updates and Valkey](../administration/configuration-network.md#real-time-updates-and-valkey).

**Go deeper:** the [WebSocket API](../api/websockets.md) covers authentication, close codes, payloads, and delivery guarantees.

## How it works

1. Opening a board connects the browser to `ws://{host}/ws/boards/{board_id}/`.
2. The browser authenticates with your session cookie. Native, CLI, and agent clients use a [ticket](../api/websocket-connecting.md#ticket-authentication-since-12) (1.2+) instead.
3. Any change to a card, column, swimlane, label, member, or board setting is broadcast to everyone viewing the board.
4. Each open tab applies the change without a page refresh.

A signed-out visitor, a non-member, and an account with a pending password or username change are [refused](../api/websocket-connecting.md#how-a-refused-handshake-reaches-the-client).

## Connection status

The board header shows **Live** (just before **Activity**; on a phone, in the header's second line), the connection state. A healthy connection stays quiet:

- 🟢 **Live**: connected. A dot and the word "Live", on a phone too (on a board, below 360px wide only the dot shows; group pages show only the dot below 1024px)
- 🟡 **Reconnecting…**: the connection dropped and the client is retrying. A board shows **Offline** in amber to match its offline banner, and pauses moves until it is live again; group pages keep **Reconnecting…**
- 🟡 **Stale**: connected, but no event has arrived in over 60 seconds, so the feed may be lagging
- 🟡 **Connecting…**: the first connection attempt is in progress
- 🔴 **Offline**: the connection failed for good (authentication error or repeated failures). Reload the page, or sign in again if your session ended

**Reconnect rules:**

- A dropped connection is retried every 3 seconds. That includes server trouble (close codes `4503` and `1011`, and a failed upgrade), which never signs you out.
- `4001` (not signed in) and `4003` (no access) are final: no retry, and the indicator shows **Offline**.
- Retries also stop when the server closes the connection normally (`1000`) twice in a row with no message in between.
- If your session has ended (expired, revoked, or logged out elsewhere), you are signed out of the web app, and per-user preferences such as recent boards are cleared. Losing access to one board or group keeps you signed in. (1.3+)
- After you log out or change your password, that session's open board and group tabs show **Offline** within about 30–40 seconds, including the tab that changed the password. Other sessions' tabs are unaffected. See [Credential revocation](../api/websocket-delivery.md#credential-revocation-since-12).
- A removed member's connection is closed, even if the `member.removed` event is lost. See [Access re-check and eviction](../api/websocket-delivery.md#access-re-check-and-eviction).

## Event types

Board events cover:

- **Board:** settings, deletion, and your own star toggles
- **Members:** added, role changed, removed
- **Cards:** created, edited, moved, deleted, archived, restored
- **Columns, swimlanes, and labels:** created, updated, deleted, and (columns and swimlanes) reordered
- **Features:** [saved filters](saved-filters.md), [custom fields](custom-fields.md#api-and-real-time-events), [swimlane fields](swimlane-fields.md), and, with [Issue Board Lens](issue-board-lens.md) enabled, Git Lens connections

<a id="event-payload-structure"></a>
<a id="reorder-payloads"></a>
<a id="cardmoved-payload"></a>

Every event name, trigger, and payload is in the [event reference](../api/websockets.md#event-reference), including the [message envelope](../api/websocket-connecting.md#message-format), [`card.moved`](../api/websocket-events-cards.md#card-events), the [reorder events and their 1.0 names](../api/websocket-events-boards.md#reorder-payloads), and what a [container delete](../api/websocket-events-cards.md#deleting-a-container-deletes-its-cards) sends.

## Group real-time events

<span class="vb-version" title="Added in 1.1">1.1+</span>

The group page has its own channel, `ws://{host}/ws/groups/{group_id}/`, with the same sign-in and reconnect rules as a board. Non-members and accounts with a pending password or username change get `4003`.

It streams changes to the group's boards, subgroups, labels, members, stars, and invite links, but no card events. See the [group channel reference](../api/websocket-group-channel.md#group-channel-since-11).

<a id="requirements"></a>
<a id="docker-compose"></a>
<a id="production-helm"></a>
<a id="asgi-server"></a>

## Run it in production

Docker Compose and the Helm chart already run the WebSocket-capable server (daphne), and both ship a Valkey. Settings, external Valkey, and proxy requirements are in [Real-time updates and Valkey](../administration/configuration-network.md#real-time-updates-and-valkey).

## Tab-focus reconciliation

A backgrounded tab can lose events when the operating system throttles or suspends it. The board re-fetches itself silently, with no loading skeleton:

- when the tab returns to the foreground, at most once every 30 seconds
- each time the connection comes back after a drop, regardless of that limit
- when the connection first opens and the changes made since the board loaded cannot be replayed (1.3+)
- when you choose **Refresh board** in the connection popover

The group page re-reads the group, its boards, subgroups, and members on the same reconnect and slow first connection (1.3+). If the group was deleted or you lost access meanwhile, it shows "This group isn't available".

**Yes, but:**

- On the group page, a change made in a first-connect gap shorter than 1 second shows up only at the next refresh. The board replays that gap (1.3+).
- A reconnect while you drag a card, column, or swimlane waits until the drag ends.
- When several refreshes overlap, only the most recently started one updates the page.

[Missed frames](../api/websocket-delivery.md#missed-frames) has the exact rules.

## Resuming after a dropped connection

<span class="vb-version" title="Added in 1.2">1.2+</span>

The web app re-fetches the board. Other consumers (a second front end, a sync job, a script) can replay what they missed from the [change feed](../api/events.md):

- Every board event is saved in the same transaction as the change, and its frame carries the matching `event_id`.
- `GET /api/v1/boards/{id}/events/?after=<cursor>` returns the missed events in order.
- Resume from the last row `id` the feed returned, never from a frame's `event_id`; see [How the two surfaces fit together](../api/events.md#how-the-two-surfaces-fit-together).
- Events are kept for `BOARD_EVENT_RETENTION_DAYS` days (default 30). A cursor that has missed pruned events gets `410 Gone` with a re-sync hint.

## Optimistic concurrency control

Two people moving or editing the same card can't silently overwrite each other. Every card has a `version` number, and the web app sends it with a move.

If someone else changed the card first, the server answers `409 Conflict` (`version_conflict`) and your board refreshes. API clients that omit `version` skip the check.

The app also ignores a late, older copy of a card, and a failed move puts back only that card's location. [Concurrent edits](../architecture/overview.md#concurrent-edits) describes what increments `version`, how refreshes merge with live changes, and the cases that can still briefly revert.
