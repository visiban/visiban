# Get live board updates over a WebSocket

From a browser, open `ws://localhost:8000/ws/boards/42/` with your session cookie. From a script, trade a token for a one-time ticket first:

```bash
curl -s -X POST http://localhost:8000/api/v1/auth/ws-ticket/ -H "Authorization: Token $TOKEN"
# then connect to: ws://localhost:8000/ws/boards/42/?ticket=<ticket>
```

Every frame arrives as `{ "event": "card.moved", "data": { ... }, "event_id": 84213 }`.

**Why it matters:** a handler written against these events also serves the [change feed](events.md), which carries the same payloads.

**Watch out:** a ticket is consumed by the upgrade, so get a new one for every connection attempt, including every reconnect. A refused handshake opens and then closes at once with `4001` (not authenticated) or `4003` (not a board member), so don't treat the `open` event as proof of access. See [How a refused handshake reaches the client](websocket-connecting.md#how-a-refused-handshake-reaches-the-client).

**Go deeper:** [Ticket authentication](websocket-connecting.md#ticket-authentication-since-12), [Event reference](#event-reference), [Delivery guarantees](websocket-delivery.md#delivery-guarantees), [Client example](#client-example-javascript).

**The big picture:** Visiban uses WebSockets to push real-time updates to all connected clients. Two channels are available:

- **Board channel** — scoped to one board; receives all mutation events for that board
- **Group channel** (since 1.1) — scoped to one group; receives board create/update/delete events for boards that live in that group

A single open board tab maintains one board channel connection. A group-list page (`/groups/<id>`) maintains one group channel connection.

---

## Find your task

<a id="board-channel"></a>
<a id="connecting"></a>
<a id="how-a-refused-handshake-reaches-the-client"></a>
<a id="handshake-during-an-outage-since-13"></a>
<a id="ticket-authentication-since-12"></a>
<a id="1-obtain-a-ticket"></a>
<a id="2-spend-it-on-the-handshake"></a>
<a id="rules"></a>
<a id="message-format"></a>
[Connecting](websocket-connecting.md): open the board channel, handle refusals, get a ticket and read the message format.

<a id="event-reference"></a>
<a id="board-events"></a>
<a id="column-events"></a>
<a id="swimlane-events"></a>
<a id="reorder-payloads"></a>
<a id="label-events"></a>
<a id="keepalive"></a>
[Board, column, swimlane and label events](websocket-events-boards.md): also saved filters, reorder payloads and the keepalive.

<a id="card-events"></a>
<a id="override-on-card-placement-events-since-13"></a>
<a id="entry_unmet-on-card-placement-events-since-13"></a>
<a id="sibling-positions-on-cardmoved-since-13"></a>
<a id="deleting-a-container-deletes-its-cards"></a>
[Card events](websocket-events-cards.md): card payloads, placement fields, sibling positions and container deletion.

<a id="custom-field-events-since-12"></a>
<a id="field-set-events-since-13"></a>
<a id="swimlane-field-events-since-12"></a>
<a id="computed-value-events-since-13"></a>
[Field and computed value events](websocket-events-fields.md): custom fields, field sets, swimlane fields and computed values.

<a id="member-events"></a>
<a id="invite-events-since-12"></a>
<a id="share-link-events-since-13"></a>
<a id="git-lens-events-since-12"></a>
<a id="webhook-events-since-13"></a>
[Member, invite, share link and integration events](websocket-events-access.md): members, invites, share links, Git Lens and webhooks.

<a id="group-channel-since-11"></a>
<a id="connecting-1"></a>
<a id="connecting_1"></a>
<a id="event-reference-1"></a>
<a id="event-reference_1"></a>
[Group channel](websocket-group-channel.md): connect to it and read its event reference.

<a id="delivery-guarantees"></a>
<a id="access-re-check-and-eviction"></a>
<a id="credential-revocation-since-12"></a>
<a id="missed-frames"></a>
[Delivery guarantees](websocket-delivery.md): access re-check, eviction, revocation and missed frames.

## Client example (JavaScript)

Same-origin, session-cookie clients:

```js
const boardId = 42;
// Session cookie is sent automatically by the browser on the upgrade request
const ws = new WebSocket(`ws://localhost:8000/ws/boards/${boardId}/`);

ws.onmessage = (event) => {
  const { event: type, data } = JSON.parse(event.data);
  switch (type) {
    case "card.created":
      // add card to local state
      break;
    case "card.updated":
      // update card in local state
      break;
    case "card.deleted":
      // remove card from local state by data.card_uid
      break;
    case "column.deleted":
    case "swimlane.deleted":
      // remove the column or swimlane AND every card in it (no card.deleted
      // is sent for them; see "Deleting a container
      // deletes its cards" in websocket-events-cards.md)
      break;
    case "card.moved":
      // update the card, record the movement, and (since 1.3) set the
      // position of each card in data.sibling_positions
      break;
    default:
      // ignore unknown event types for forward compatibility
  }
};

// Use event_id to de-duplicate frames, not as a resume point. On reconnect,
// replay via GET /api/v1/boards/<id>/events/?after=<feedCursor>, where feedCursor
// is the last row id your last feed read returned (its next_cursor when it
// has one; after an empty page, the `after` you sent), instead of re-fetching /full/.
// See the Change Feed page for the cursor and 410 re-sync rules.

ws.onclose = (event) => {
  // Since 1.3 a refused handshake arrives here as 4001 or 4003 too, right
  // after onopen (#2145). A handshake 1011 (a server outage) still arrives as
  // a failed connection, 1006, and is retried like any other drop.
  if (event.code === 4001) {
    // not authenticated — redirect to login
  } else if (event.code === 4003) {
    // no access to this board — at the handshake, or mid-stream after access
    // was lost or the credential was revoked (see websocket-delivery.md, "Access re-check and
    // eviction"). Do not auto-retry.
  }
  // otherwise (including 4503, a failed server-side access re-check, and 1011,
  // an unexpected server error):
  // reconnect logic and re-fetch full board state
};
```

Token-authenticated clients (since 1.2) — a fresh ticket per connection, including
every reconnect, because each one is single-use:

```js
async function connect(boardId, apiToken) {
  const res = await fetch("http://localhost:8000/api/v1/auth/ws-ticket/", {
    method: "POST",
    headers: { Authorization: `Token ${apiToken}` },
  });
  if (!res.ok) throw new Error(`Could not obtain a ticket: ${res.status}`);
  const { ticket } = await res.json();

  // Connect immediately — the ticket expires 30 seconds after it is issued.
  return new WebSocket(
    `ws://localhost:8000/ws/boards/${boardId}/?ticket=${encodeURIComponent(ticket)}`
  );
}
```
