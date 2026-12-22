# Get live board updates over a WebSocket

From a browser, open `ws://localhost:8000/ws/boards/42/` with your session cookie. From a script, trade a token for a one-time ticket first:

```bash
curl -s -X POST http://localhost:8000/api/v1/auth/ws-ticket/ -H "Authorization: Token $TOKEN"
# then connect to: ws://localhost:8000/ws/boards/42/?ticket=<ticket>
```

Every frame arrives as `{ "event": "card.moved", "data": { ... }, "event_id": 84213 }`.

**Why it matters:** a handler written against these events also serves the [change feed](events.md), which carries the same payloads.

**Watch out:** a ticket is consumed by the upgrade, so get a new one for every connection attempt, including every reconnect. A refused handshake opens and then closes at once with `4001` (not authenticated) or `4003` (not a board member), so don't treat the `open` event as proof of access. See [How a refused handshake reaches the client](#how-a-refused-handshake-reaches-the-client).

**Go deeper:** [Ticket authentication](#ticket-authentication-since-12), [Event reference](#event-reference), [Delivery guarantees](#delivery-guarantees), [Client example](#client-example-javascript).

**The big picture:** Visiban uses WebSockets to push real-time updates to all connected clients. Two channels are available:

- **Board channel** — scoped to one board; receives all mutation events for that board
- **Group channel** (since 1.1) — scoped to one group; receives board create/update/delete events for boards that live in that group

A single open board tab maintains one board channel connection. A group-list page (`/groups/<id>`) maintains one group channel connection.

---

## Board channel

### Connecting

```
ws://<host>/ws/boards/<board_id>/
```

There are two ways to authenticate the handshake:

- **Session cookie** — used by the browser SPA. The browser automatically sends the session cookie on the upgrade request, so no parameter is needed:

    ```
    ws://localhost:8000/ws/boards/42/
    ```

- **Ticket** (since 1.2) — used by token-authenticated clients. See [Ticket authentication](#ticket-authentication-since-12) below.

**Watch out:** When a handshake carries an `Origin` header (browsers always send one), it must match a configured origin: an entry in `CORS_ALLOWED_ORIGINS` or `CSRF_TRUSTED_ORIGINS`, or an origin whose host equals an exact (non-pattern) `ALLOWED_HOSTS` entry. A handshake whose `Origin` matches none of these is refused before authentication. Clients that send no `Origin` header (CLI, native, and agent clients using a ticket) are not affected.

The exact-host match ignores both the scheme and the port (an `http` origin matches an `https` host). `ALLOWED_HOSTS` entries that are `*` or start with a dot (such as `.example.com`) are not applied to this match: an install that uses them must list its public origin (for example `https://boards.example.com`) in `CORS_ALLOWED_ORIGINS` or `CSRF_TRUSTED_ORIGINS`, otherwise browser WebSocket connections are refused. An `Origin` that includes credentials, a path, a query, or a fragment, or more than one `Origin` header, is refused.

**Watch out:** `manage.py check` and `check --deploy` emit system-check warning `accounts.W002` when `DEBUG` is off, `ALLOWED_HOSTS` contains `*` or a leading-dot entry, no non-loopback origin is listed in `CORS_ALLOWED_ORIGINS` or `CSRF_TRUSTED_ORIGINS`, and no exact public host is listed in `ALLOWED_HOSTS`. Listing a public origin clears it. To accept the configuration deliberately, add `"accounts.W002"` to `SILENCED_SYSTEM_CHECKS` (set the `SILENCED_SYSTEM_CHECKS=accounts.W002` environment variable; Helm: `backend.settings.silencedSystemChecks`).

**How it works:** The server checks board membership before completing the handshake, regardless of which method authenticated the connection. The connection is closed with one of two application-defined codes if either check fails.

The table also lists two retryable codes for a check that cannot complete:

- Since 1.3, an open connection whose access re-check cannot complete is closed with `4503` (before 1.3 the server tried `1011`).
- Since 1.3, a handshake whose authentication or access check cannot complete is refused with `1011`.

Since 1.3 a handshake `4001` or `4003` reaches the client as that close code, while a handshake `1011` still reaches it as a refused upgrade; see [How a refused handshake reaches the client](#how-a-refused-handshake-reaches-the-client).

| Close code | Meaning |
|---|---|
| `4001` | Unauthenticated — no valid session cookie, and no valid ticket. |
| `4003` | Unauthorized — the user is authenticated but is not a member of this board. |
| `4503` | Server error, retry (since 1.3) — the server could not complete the mid-stream access re-check. |
| `1011` | Internal error (standard code) — also retryable: handle it exactly like `4503`. |

**Yes, but:**

- **`4001`:** The client must log in (or obtain a fresh ticket) before reconnecting.
- **`4003`:**
    - Re-login will not help for a non-member.
    - The same account-state checks as REST and MCP apply. An account with a pending password or username change is also closed with `4003`, at connect and on the access re-check, and once the pending change is completed a later reconnect can succeed.
    - An account deactivated while a connection is open is closed with `4003` at the next access re-check. A reconnect attempt by an inactive account is refused at authentication with `4001`.
    - Since 1.2, `4003` can also arrive **mid-stream** on an open connection, when the user loses access or when the credential it connected with is revoked (logout, password change, revoked session or token). See [Access re-check and eviction](#access-re-check-and-eviction).
    - With database-backed sessions (the default) and cache-only sessions (since 1.3), `4003` means the server completed the check and found no access. A server-side failure during the check closes with `4503` instead (`1011` before 1.3).
- **`4503`:**
    - An example cause is a database outage. The frame that triggered the check is not delivered. This is not a loss of access: reconnect.
    - The Visiban web app reconnects after its fixed reconnect delay (3 seconds). Until the server recovers the reconnect handshake can fail too, so keep retrying.
    - The code follows the same pattern as `4001` and `4003` (4000 plus the HTTP status, here `503`, which the REST API answers a backend outage with).
- **`1011`:**
    - The bundled server (Daphne) sends it when the server fails unexpectedly after the handshake, and a proxy may send it too.
    - In 1.2 the server also tried to close a failed mid-stream access re-check with `1011`, but Daphne refuses that code in a server close, so the close reached the client as Daphne's own `1011` and the server logged an error for each one. Since 1.3 that case closes with `4503`.
    - Since 1.3, `1011` is also the code for a handshake whose authentication or access check could not complete; see [Handshake during an outage](#handshake-during-an-outage-since-13).

Standard WebSocket close codes (`1000` normal, `1001` going away, `1006` abnormal) may also be observed for transport-level disconnects.

#### How a refused handshake reaches the client

**How it works:** Since 1.3 the server refuses a handshake with `4001` or `4003` by completing the upgrade and then closing the connection at once with that code, so **the close code reaches the client**. Nothing is sent between the two: no event, no keepalive ping, and the connection never joins the board or group channel.

**Watch out:** A client's `open` handler can still run just before its `close` handler (a browser fires both), so don't treat `open` as proof of access. In the Visiban web app this means a refused board or group page can show **Live** for an instant before **Offline**, and the open can trigger the page's usual resync: one extra REST request, answered under the same access rule as the handshake.

A `1011` refusal at the handshake ([Handshake during an outage](#handshake-during-an-outage-since-13)) and an [`Origin`](#connecting) refusal are still sent before the upgrade completes. The ASGI specification has the server answer a close before accept with HTTP `403`, and the bundled server (Daphne) does so whatever the code.

So those reach a client as a refused upgrade: browsers report a failed connection with close code `1006`, and other WebSocket libraries report an HTTP `403` handshake failure. A `1011` can't be sent after the upgrade instead: Daphne refuses it in a server close, which is also why an open connection's failed access re-check closes with `4503`.

Before 1.3 every handshake refusal, `4001` and `4003` included, reached a client as HTTP `403`.

What a client actually sees:

| When | What the client receives |
|---|---|
| Handshake refused with `4001` or `4003` (since 1.3) | The connection opens, then closes at once with the code. |
| Handshake refused with `1011`, or because its `Origin` isn't allowed | HTTP `403` on the upgrade. |
| Handshake fails with an unexpected server error | HTTP `500` on the upgrade. |
| Open connection closed with `4003`, `4503` (since 1.3) or `1000` | The close code, as sent. |
| Open connection closed by an unexpected server error | `1011`, sent by Daphne's error handler. |

**Yes, but:**

- **Refused with `4001` or `4003`:** No message arrives in between.
- **Refused with `1011` or for `Origin`:** A browser reports close code `1006`. A `1011` is temporary, so retry with a fresh ticket for every attempt; an `Origin` refusal needs a configuration change.
- **Unexpected server error at the handshake:** This does not include a database, cache or channel-layer outage, which is a `1011` refusal (see [Handshake during an outage](#handshake-during-an-outage-since-13)). A browser reports close code `1006`. Retry.
- **Unexpected server error on an open connection:** The error handler also logs the error. In 1.2 a failed access re-check reached the client this way too; since 1.3 it closes with `4503` and logs only a `WARNING`.

The Visiban web app handles a `4001` or `4003` the same way at the handshake and on an open connection: it stops retrying and the indicator shows **Offline**. A `4001` signs you out; a `4003` checks your session first and signs you out only if it has ended.

**How it works:** It treats a `4503` or `1011` close, and a failed upgrade (a `1011` refusal, an HTTP `500`), like any unexpected close: it keeps reconnecting every 3 seconds, the indicator shows **Reconnecting…** (**Offline** in amber on a board), and you stay signed in. The retries also stop when the server closes the connection with `1000` twice in a row with no message delivered in between (see [Connection status](../features/realtime.md#connection-status)).

#### Handshake during an outage (since 1.3)

**How it works:** A handshake whose authentication or access check cannot complete because a server-side store (the database or the cache) failed is refused with `1011`, never with `4001` or `4003`, and the connection is never admitted (#2086, #2144). `4001` still means the credential itself was checked and is not valid, and `4003` that the access check completed and found no access. The cases are:

| Handshake | Failure | Result |
|---|---|---|
| Session cookie, with `SESSION_ENGINE` set to `django.contrib.sessions.backends.cache` | The cache holding the session is unavailable | `1011`. Reconnect; the session is still valid once the cache recovers. |
| Session cookie, any session engine | The session is absent or expired (the cache, if any, is healthy), or it no longer matches the account's password | `4001`, as before. |
| Ticket | The ticket cache, the database, or the cache-only session backend that holds the minting session fails while the ticket is redeemed | `1011`. |
| Ticket | The ticket is expired, already spent, or tampered with, or its minting credential is revoked | `4001`, as before. |
| Session cookie, with `SESSION_ENGINE` set to `django.contrib.sessions.backends.cached_db` | The cache is unavailable (the session lookup falls back to the database, then writing the session back to the cache fails) | `1011` (#2144). |
| Session cookie, with the `db` session engine (the default) | The database is unavailable | `1011` (#2144). |
| Any | The board or group membership lookup fails because the database is unavailable, whichever way the connection was authenticated | `1011` (#2144). This also covers consumers an extension registers on the WebSocket router. |
| Any | Joining the board or group channel fails because the channel layer (Redis or Valkey) is unavailable | `1011` (#2144). |

**Yes, but:**

- **Ticket, `1011`:** If the ticket was already claimed when the failure happened, it stays spent: get a new ticket for the retry, as for every connection attempt.

The `1011` refusals in this table reach a client as a refused upgrade (HTTP `403`) through the bundled server, while the `4001` rows arrive as `4001` (since 1.3); see [How a refused handshake reaches the client](#how-a-refused-handshake-reaches-the-client). The `1011` is still the server's answer, and it keeps an outage from being recorded as a failed authentication.

Each of these refusals logs a `WARNING` that names at most the error class (for example `websocket handshake could not complete: error=OperationalError`), never the error message, which can include a database, cache or channel-layer host. Before 1.3 the `cached_db`, `db`, membership-lookup and channel-layer rows failed the upgrade with HTTP `500` and the server logged the full error. An error that isn't a database, cache or channel-layer connection failure (a bug, for example) still fails the upgrade with HTTP `500`, and the connection is not admitted.

REST requests made with the session cookie during the same cache-only session outage, to any endpoint that authenticates with or reads the session, answer a retryable `503` with `code: "session_unavailable"` and keep the session cookie, so the web app keeps the user signed in and retries (*1.3+*, #2143); see [Session unavailable (503)](index.md#session-unavailable-503). Before 1.3 they answered `401`, which signed the web app user out and deleted the session cookie.

---

## Ticket authentication (since 1.2)

**Why it matters:** Session and CSRF cookies are `SameSite=Lax`, so the cookie is not sent on a WebSocket upgrade initiated from another origin. Native, CLI, and agent clients have no cookie jar at all. Those clients authenticate with a **ticket**: a short-lived, single-use credential obtained over REST and spent on the handshake.

**Watch out:** A ticket **authenticates only**. Board and group membership is still resolved on every connection, so a ticket for a non-member is closed with `4003` exactly as a session connection would be (see [How a refused handshake reaches the client](#how-a-refused-handshake-reaches-the-client)).

### 1. Obtain a ticket

Call [`POST /api/v1/auth/ws-ticket/`](authentication.md#post-apiv1authws-ticket) with any supported REST credential — a PAT, a session token, or a session cookie. A scoped PAT must hold the `write` scope to mint a ticket; see [Authentication → ws-ticket](authentication.md#post-apiv1authws-ticket).

```bash
curl -s -X POST http://localhost:8000/api/v1/auth/ws-ticket/ \
  -H "Authorization: Token vbn_your_personal_access_token"
```

```json
{
  "ticket": "sW9qL2v8dYb1rKp4mNx7cT0zQe3fA6hJ5uV8iO1lP2g",
  "expires_at": "2026-09-14T10:15:30Z"
}
```

### 2. Spend it on the handshake

Pass the ticket as the `ticket` query parameter:

```
ws://<host>/ws/boards/<board_id>/?ticket=<ticket>
```

**Watch out:** The upgrade consumes the ticket. **Get a new ticket for every connection attempt**, including every reconnect.

### Rules

Since 1.3 each handshake refusal below reaches your client as the close code it names, after the connection opens; see [How a refused handshake reaches the client](#how-a-refused-handshake-reaches-the-client).

| Rule | Detail |
|---|---|
| Single use | The first connection to present a ticket consumes it. |
| Short lived | Valid for 30 seconds from issuance. |
| Not board-scoped | One ticket authenticates the bearer for either `ws/boards/<id>/` or `ws/groups/<id>/`. |
| Fails closed | A ticket that is expired, already spent, or tampered with is closed with `4001` — even if the request also carries a valid session cookie. |
| Rate limited | The issuing endpoint is throttled per user. |
| Bound to its credential | A ticket is bound to the credential it was obtained with (since 1.2). |

**Yes, but:**

- **Single use:** A replay is closed with `4001`.
- **Short lived:** Request it immediately before connecting, not at app startup.
- **Not board-scoped:** Authorization is still enforced per connection.
- **Rate limited:** Back off on `429` rather than retrying in a tight loop.
- **Bound to its credential:** If that credential is revoked before the ticket is spent (logout, PAT deleted or expired, session token deleted), the handshake is closed with `4001`. After the handshake, the socket stays bound to it. See [Credential revocation](#credential-revocation-since-12).

!!! warning "Do not put a Personal Access Token in the WebSocket URL"
    Query strings are recorded in reverse-proxy access logs and proxy history. A PAT placed there is a long-lived credential leak with no time limit.

    A ticket is single-use and expires in 30 seconds, which bounds the exposure but does not remove it. Anything able to read the access log and redeem the ticket before your client's own upgrade arrives would win the race and connect as you, once.

    Single use at least makes that visible rather than silent, since your own connection is then refused (a `4001`, which your client receives as a refused upgrade).

    If you terminate TLS at a proxy you control, drop the query string from the access-log format for the `/ws/` location to close this off entirely.

---

## Message format

All server-to-client messages use the same envelope:

```json
{ "event": "<event_type>", "data": { ... }, "event_id": 84213 }
```

`event` is a dotted string identifying the event type. `data` is event-specific — see the table below.

**How it works:** `event_id` (since 1.2) is the id of this event's row in the board [change feed](events.md). It is **additive** — `event` and `data` are unchanged — and is **omitted entirely**, never sent as `null`, on the few frames that are broadcast without a feed row (the group channel's frames, and `ping`).

**Watch out:** Use it to order and de-duplicate frames, not as a resume point. Frames from two concurrent writes can arrive in either `event_id` order, so an event with a lower id than your last frame can still be committing when the socket drops, and `after=<last frame event_id>` could skip it.

After a reconnect, resync with `GET /api/v1/boards/<id>/events/?after=<feed cursor>`, where the cursor is the last row `id` your last feed read returned, equal to `next_cursor` when a page has one (after an empty page, keep the `after` you sent; the feed never hands out a cursor past an event still committing), and skip ids you have already applied.

A client's first cursor comes from paging the feed to the end and discarding the rows before it fetches `/full/`; see [How the two surfaces fit together](events.md#how-the-two-surfaces-fit-together). Frames carry no horizon-safe cursor by design (#2159). See [Event coverage](events.md#event-coverage).

**Watch out:** Clients should ignore unknown event types to remain forward-compatible with new events added in future releases.

---

## Event reference

!!! note "This table is enforced, not maintained by hand"
    Every name below is checked by CI against the event registries in the backend and the
    event handlers in the web client — a name missing from any of the three fails the
    build. If you are adding an event, see
    [WebSocket event contract](../development/websocket-event-contract.md).

### Board events

Board and group `board.*` event payloads never carry the share-link fields (`share_token`, `share_token_expires_at`, and from 1.2 `share_link_active`), and neither does the change feed. Board admins read them over REST from [`GET /api/v1/boards/{id}/full/`](boards.md) and from the share action response (`share_token` on `/full/` is deprecated since 1.2; the share action response is where the token is meant to be read). A change to the share link reaches admin sockets as [`share_link.updated`](#share-link-events-since-13) (since 1.3), which carries the link's state but never the token.

| Event | Trigger | `data` shape |
|---|---|---|
| `board.created` | New board created (only emitted to subscribers already connected to the board channel) | Full `BoardSerializer` object. |
| `board.updated` | Board name, description, or settings changed; *(1.3+)* its owner or group changed (see below) | Full `BoardSerializer` object. |
| `board.deleted` | Board was deleted, with everything on it. | `{ "board_uid": <string> }` |
| `board.star_changed` | Board starred or unstarred. | `{ "uid": <string>, "user_id": <int>, "is_starred": <bool> }` |
| `saved_filter.created` | Saved filter created. | `{ "filter_id": <int>, "user_id": <int> }` |
| `saved_filter.deleted` | Saved filter deleted. | `{ "filter_id": <int>, "user_id": <int> }` |

**Yes, but:**

- **`board.created`, `is_starred`:** It is sent only to the sockets of the user who made the change (creator or importer), with that user's value; every other subscriber gets the payload without the `is_starred` key (since 1.2).
- **`board.created`, Django admin:** On a board created in the Django admin there is no request, so the value that user receives is a constant `false`. Use `board.star_changed` for per-user star state.
- **`board.created`, imports:** On a Visiban JSON/CSV import ([`POST /api/v1/boards/import/`](boards.md#post-apiv1boardsimport)) it also carries `import_options`, with all five resolved booleans (`labels`, `cards`, `comments`, `checklist`, `history`; added in 1.2).
- **`board.created`, imported dates:** `import_options` also has `shift_dates_from` (a `YYYY-MM-DD` string; added in 1.2) when the import sent it or applied the file's `date_anchor` in its place, `shift_dates` when the import sent it, and `shift_dates_to` when it was sent and dates moved.
- **`board.created`, `import_options` scope:** The same payload goes to the group channel when the import sets `group_id`. `import_options` is absent on ordinary board creation, Trello imports, and group-move events.
- **`board.created`, `stage_counts`:** *(1.3+)* It includes [`stage_counts`](boards.md#get-apiv1boardsid) as of when the frame was sent. Card writes send no `board.updated`, so do not keep `stage_counts` current from these frames.
- **`board.updated`, owner and group:** *(1.3+)* The owner changes by a [deactivation transfer](admin.md#post-apiv1adminusersiddeactivate). *(1.3+)* A board whose group was [deleted](groups.md#delete-apiv1groupsid) becomes a personal board.
- **`board.updated`, `is_starred`:** It is sent only to the sockets of the user who made the change, with that user's value; every other subscriber gets the payload without the `is_starred` key (since 1.2). A client merging the payload keeps its own value. Use `board.star_changed` for per-user star state.
- **`board.updated`, no `is_starred`:** A share link's enable, rotate, revoke or server-side clear has no acting user, so `is_starred` is omitted for every subscriber (see [Share link events](#share-link-events-since-13)).
- **`board.updated`, Django admin:** On a board changed in the Django admin there is no request, so the value that user receives is a constant `false`.
- **`board.updated`, health:** *(1.3+)* An auto health computation (the nightly job or `POST .../health-recompute/`) sends it, with no acting user and so without `is_starred`, only when the board's `computed_health_status` changed. A lane pin change or lane delete on an auto board that changes the roll-up sends it too.
- **`board.updated`, health source:** *(1.3+)* `health_status_source.changed_by` and `health_status_source.note` are always `null` in this frame and in its change-feed replay: they depend on the reader's access to the source group, so only a single-board REST read carries them. A client merging the frame keeps the values it loaded while the source's `id` and `changed_at` are unchanged.
- **`board.updated`, `stage_counts`:** *(1.3+)* It includes [`stage_counts`](boards.md#get-apiv1boardsid) as of when the frame was sent. Card writes send no `board.updated`, so do not keep `stage_counts` current from these frames.
- **`board.deleted`:** No `card.deleted` or `column.deleted` frames are sent for the cascade; see [Deleting a container deletes its cards](#deleting-a-container-deletes-its-cards).
- **`board.star_changed`:** Per-user state: delivered only to the sockets of the user in `user_id` (the starring user's other tabs), never to other subscribers. Clients should still filter on `user_id === me`.
- **`saved_filter.created`:** The private `state_json` is intentionally not broadcast; only the creating user receives the full filter via the REST response.
- **`saved_filter.created` and `saved_filter.deleted`:** Per-user state: delivered only to the sockets of the user in `user_id`.

### Column events

| Event | Trigger | `data` shape |
|---|---|---|
| `column.created` | New column created | Full `ColumnSerializer` object |
| `column.updated` | Column renamed, recolored, or settings or [policy](../features/column-policies.md) (since 1.3) changed | Full `ColumnSerializer` object. |
| `column.deleted` | Column deleted, with every card in it (archived cards included). | `{ "column_uid": <string> }` |
| `column.reordered` | Column order changed (since 1.1) | `{ "columns": [<ColumnSerializer>, ...] }` — all columns in new order |

**Yes, but:**

- **`column.updated`, extra fields:** Since 1.3 it also carries `sub_columns` and `tracks`.
- **`column.updated`, `remapped`:** A stage save ([stage PUT](cards.md#put-apiv1boardsboard_idcolumnscolumn_idstage) or [configuration save](cards.md#put-apiv1boardsboard_idcolumnscolumn_idconfiguration)) that changed cards' `gates_passed` adds `remapped`, a list of `{ "id", "gates_passed", "version", "archived", "moved" }` for each such card, additive.
- **`column.updated`, `archived` and `moved`:** `archived` *(since 1.3)* is `true` for an archived card. `moved` *(since 1.3)* is `true` only when the card's own sub-column was removed, `false` for a card that was only re-indexed.
- **`column.deleted`:** No `card.deleted` frames are sent for those cards; see [Deleting a container deletes its cards](#deleting-a-container-deletes-its-cards).

### Swimlane events

| Event | Trigger | `data` shape |
|---|---|---|
| `swimlane.created` | New swimlane created | `SwimlaneSerializer` object (public fields only — `contact_email` and `notes` are omitted regardless of role) |
| `swimlane.updated` | Swimlane updated | `SwimlaneSerializer` object (same field rules as above). |
| `swimlane.deleted` | Swimlane deleted, with every card in it (archived cards included). | `{ "swimlane_uid": <string> }` |
| `swimlane.reordered` | Swimlane order changed (since 1.1) | `{ "swimlanes": [<SwimlaneSerializer>, ...] }` — all swimlanes in new order. |

**Yes, but:**

- **`swimlane.updated`, limits and health:** Since 1.3 the object also carries `wip_limit`, `weight_limit`, `limit_enforcement`, `limit_column_ids`, and `health_status` (the lane's manual health status; a change to it arrives as this event), additive.
- **`swimlane.updated`, computed health:** *(1.3+)* Also `effective_health_status`, `health_status_origin`, `computed_health_status`, `health_computed_at` and `health_computed_counts`.
- **`swimlane.updated`, auto health:** *(1.3+)* An auto health computation sends this event, with no acting user, for each lane whose computed status or counts changed (not when only `health_computed_at` moved).
- **`swimlane.updated`, column delete:** A column delete that removes the column from a swimlane's `limit_column_ids` sends a `swimlane.updated` for that swimlane (before `column.deleted`); a list left empty becomes `null`.
- **`swimlane.updated`, `not_applicable_field_ids`:** *(1.3+)* Also carried: the dimension fields marked not applicable for the lane, additive.
- **`swimlane.updated`, when those change:** One event is sent per affected lane when they are changed by a [stage save](cards.md#put-apiv1boardsboard_idcolumnscolumn_idstage) or *(since 1.3)* a [configuration save](cards.md#put-apiv1boardsboard_idcolumnscolumn_idconfiguration) (after `column.updated`).
- **`swimlane.updated`, leftover exceptions:** *(since 1.3)* It is also sent for a column delete that removes a field's last stage track (before `column.deleted`), and for turning `is_dimension` off for a field with leftover exceptions (after `custom_field.updated`).
- **`swimlane.deleted`:** No `card.deleted` frames are sent for those cards; see [Deleting a container deletes its cards](#deleting-a-container-deletes-its-cards).
- **`swimlane.reordered`, `board_order`:** *(1.3+)* A save from **Save as board order**, its Undo, a restore, or a lane moved by hand in the web app also carries `board_order`: `{ "reason": "sort" \| "undo" \| "restore" \| "manual", "sort_field", "card_filters": [...], "lanes_moved", "previous_order": [<id>, ...], "actor_name", "actor_id" }`.
- **`swimlane.reordered`, actor:** `actor_name` is the name stored when the event was written; `actor_id` is the acting user's ID.
- **`swimlane.reordered`, sort fields:** `sort_field` is `null` and `card_filters` is `[]` unless `reason` is `sort`. *(1.3+)* A `sort` save also records `sort_field` as `null` when its primary or **then by** key is an admin-only lane field.
- **`swimlane.reordered`, no `board_order`:** A reorder that sends no `board_order` omits the key (see [reorder](boards.md#post-apiv1boardsidswimlanesreorder)).

<a id="reorder-payloads"></a>

!!! note "The 1.0 plural reorder events were dropped in 1.1"
    The plural event names `columns.reordered` and `swimlanes.reordered`, emitted in 1.0, were dropped in 1.1 (#944). Only the singular forms are emitted: subscribe to `column.reordered` and `swimlane.reordered`.

!!! note
    `contact_email` and `notes` are intentionally omitted from WebSocket swimlane payloads to prevent viewer-role clients from receiving PII that the REST API would withhold. Admins who need these fields should re-fetch the swimlane via REST after receiving an update event.

### Label events

| Event | Trigger | `data` shape |
|---|---|---|
| `label.created` | New label created | Full `LabelSerializer` object |
| `label.updated` | Label renamed or recolored | Full `LabelSerializer` object |
| `label.deleted` | Label deleted. | `{ "label_uid": <string> }` |

**Yes, but:**

- **`label.deleted`:** A `computed_value.updated` follows for each computed value scoped to the label, with `scope_label: null` (since 1.3).

### Custom field events (since 1.2)

Schema changes only. A change to a card's **values** arrives as `card.updated`, whose
payload carries the card's `custom_field_values`. Since 1.3 (#2651) it also carries `dimension_states` (when each dimension's value last changed), like every card payload.

| Event | Trigger | `data` shape |
|---|---|---|
| `custom_field.created` | New custom field definition created | Full `CustomFieldDefinitionSerializer` object |
| `custom_field.updated` | Any change to the definition: name, type, choices, pinning, help text, number format, choice colors, or thresholds (since 1.3). | Full `CustomFieldDefinitionSerializer` object |
| `custom_field.deleted` | Definition deleted (and every card value with it). | `{ "custom_field_uid": <string> }` |
| `custom_field.reordered` | Definition order changed | `{ "custom_fields": [<CustomFieldDefinitionSerializer>, ...] }` — all definitions in new order |

**Yes, but:**

- **`custom_field.updated`:** The payload is the full definition after the change, with no previous values.
- **`custom_field.updated`, `is_dimension`:** *(since 1.3)* When it changes, cards change too (turning it off deletes their dimension plans; turning it on adds `dimension_states`) and no `card.*` event says so: re-read the board.
- **`custom_field.deleted`, roll-up field:** When it was the board's `swimlane_rollup_field`, a `board.updated` with `swimlane_rollup_field: null` follows it (since 1.3).
- **`custom_field.deleted`, computed values:** A `computed_value.deleted` follows for each computed value that read the field (since 1.3) or grouped by it (since 1.3).

### Field set events (since 1.3)

A [field set](boards.md#field-sets-since-13) groups card custom fields for display (#2570).
Every set write is broadcast after its transaction commits.

| Event | When | Payload |
|---|---|---|
| `field_set.created` | Set created, including by a copy from another board (the copy's new fields arrive first as `custom_field.created`) | Full `CustomFieldSetSerializer` object |
| `field_set.updated` | Set renamed, re-described, resized, re-scoped or its fields changed. | Full `CustomFieldSetSerializer` object |
| `field_set.deleted` | Set deleted; its fields are ungrouped, never deleted | `{ "field_set_uid": <string> }` |
| `field_set.reordered` | Set order changed | `{ "field_sets": [<CustomFieldSetSerializer>, ...] }` — all sets in new order |

**Yes, but:**

- **`field_set.updated`:** When a write moves a field out of another set, that set's `field_set.updated` follows.

### Swimlane field events (since 1.2)

Schema changes only, and a separate set from the card-level events above — swimlane
(row) fields are an independent per-board schema. A change to a swimlane's **values**
arrives as `swimlane.updated`, whose payload carries the swimlane's
`custom_field_values`.

| Event | Trigger | `data` shape |
|---|---|---|
| `swimlane_custom_field.created` | New swimlane field definition created | Full `SwimlaneCustomFieldDefinitionSerializer` object |
| `swimlane_custom_field.updated` | Definition renamed, retyped, or its choices/pinning/visibility/number format/choice colors/thresholds (1.3+) changed | Full `SwimlaneCustomFieldDefinitionSerializer` object |
| `swimlane_custom_field.deleted` | Definition deleted (and every swimlane value with it) | `{ "swimlane_custom_field_uid": <string> }` |
| `swimlane_custom_field.reordered` | Definition order changed | `{ "swimlane_custom_fields": [<SwimlaneCustomFieldDefinitionSerializer>, ...] }` — all definitions in new order |
| `swimlane_custom_field.bulk_updated` | *(1.3+)* One write changed several definitions at once. | `{ "swimlane_custom_fields": [<SwimlaneCustomFieldDefinitionSerializer>, ...] }` |

**Yes, but:**

- **`swimlane_custom_field.bulk_updated`, when:** Today that is the first write that sets lane field tiers on a board whose fields have none (a `band_visibility` change, a new field, or a `lane_details_cap` change), which gives every field its tier.
- **`swimlane_custom_field.bulk_updated`, payload:** Only the definitions that changed, in position order. Replace each by `id`, all in one step.
- **`swimlane_custom_field.bulk_updated`, per-row events:** The same rows then follow as one `swimlane_custom_field.updated` each, for clients that predate this event; a client that applied this event can apply them again with no change.
- **`swimlane_custom_field.bulk_updated`, older clients:** Applying only those per-row events, one at a time, can show a field as hidden on the lane band for one frame.

*(1.3+, #2217)* The four `swimlane_custom_field.*` events that carry definitions include the five [threshold fields](boards.md#threshold-marking). For a definition with `is_admin_only: true` they are reset to `""` and `null` for every subscriber below `admin`; admins and site admins receive the real values.

### Computed value events (since 1.3)

Definition changes only (#1851). A computed value's **numbers** are not sent on the
socket: they change whenever a card's value, column, swimlane or archive state changes,
so re-read [`GET /api/v1/boards/{id}/computed-values/results/`](../features/computed-values.md#api)
on the card and swimlane events you already handle.

| Event | Trigger | `data` shape |
|---|---|---|
| `computed_value.created` | Admin added a computed value | Full `ComputedValueDefinitionSerializer` object |
| `computed_value.updated` | Admin changed a computed value's label, calculation, field, card scope, filter behavior, grouping or share-link visibility (`show_on_share_link`) | Full `ComputedValueDefinitionSerializer` object |
| `computed_value.deleted` | Admin removed a computed value | `{ "id": <int>, "uid": <string> }` |
| `computed_value.reordered` | Position order changed (one position space for swimlane values and Summary widgets) | `{ "computed_values": [<ComputedValueDefinitionSerializer>, ...] }`, all definitions in new order |

Deleting one field or label also affects computed values:

- **Number or dropdown field:** Deleting the number field a computed value reads, or the dropdown field it groups by, deletes the computed value too. It sends one `computed_value.deleted` per computed value after `custom_field.deleted`.
- **Scope label:** Deleting the label a computed value is scoped to clears its `scope_label` and sends one `computed_value.updated` per computed value after `label.deleted`.

Definitions carry `placement` (`swimlane` or `summary`): a client that draws the band keeps only `swimlane` ones. These events follow the 1.0+ compatibility rules from 1.3.0 GA.

The definition objects carry `version` *(since #3228)*, and each `results/` entry carries the
`version` it was computed for. A results read can land before the `computed_value.updated` it
follows from: show a result only under a definition with the same `version`, and hold it until
the event (or a definitions re-read) brings the definition up to it.

!!! warning "Admin-only values never travel over the board channel"
    A board's WebSocket group holds every role at once, so every `swimlane.updated`
    payload is built from the **public** swimlane serializer. A field defined with
    `is_admin_only` (the default) is therefore absent from that payload for everyone,
    admins included — an admin sees the new value on their next REST fetch, not in
    real time. This is the same behavior `contact_email` and `notes` have always had,
    for the same reason.

    A client that keeps swimlane state locally must therefore **merge** this payload
    rather than replace with it, or an admin's own copy of the row loses its
    admin-only values on any unrelated edit.

    The [change feed](events.md#fields-that-depend-on-who-is-reading) applies the
    same rule to stored rows at read time: `swimlane.created`, `swimlane.updated`
    and `swimlane.reordered` rows replay only the values of fields that are
    shareable **now**. A field marked `is_admin_only` (or deleted) after a row was
    written is absent from that row on every later read (#1677).

### Card events

| Event | Trigger | `data` shape |
|---|---|---|
| `card.created` | New card created | Full `CardSerializer` object |
| `card.updated` | A card's content changed (see below) | Full `CardSerializer` object |
| `card.deleted` | Card deleted | `{ "card_uid": <string> }` |
| `card.moved` | Card moved to a different column or swimlane, or reordered within its cell | `{ "card": <CardSerializer>, "movement": <CardMovementSerializer>, "sibling_positions": [{ "id", "position", "version" }, ...] }` |
| `card.archived` | Card archived | `{ "card_uid": <string> }` |
| `card.unarchived` | Card restored from archive | Full `CardSerializer` object |
| `card.children_changed` | Since 1.3: something changed about a child of a parent card on this board | `{ "parent_id": <int> }`, ids only |
| `card.parent_changed` | Since 1.3: these cards' parent link or sibling counts changed | `{ "card_ids": [<int>, ...] }`, ids only |
| `card.children_bulk_changed` | Since 1.3: one change on a child board affected what its parents' boards show | `{ "parent_ids": [<int>, ...] }`, ids only |
| `card.bulk_updated` | Since 1.3: one write changed more cards on this board than it is worth a `card.updated` frame each | `{ "card_ids": [], "reload": true }`, ids only |

**Yes, but:**

**`card.updated`**

- **`card.updated`, triggers:** Card fields edited, comment added/deleted, attachment added/deleted (including through the Django admin, since 1.3), or checklist changed.
- **`card.updated`, links:** A [link](cards.md#links-references-since-13) added/edited/removed or a file's title, description or pin edited (since 1.3).
- **`card.updated`, assignees:** A stale card or checklist item assignee cleared by the `clear_viewer_assignees` command (since 1.3).
- **`card.updated`, relations and blocking:** A [relation](cards.md#relations-since-12) added/removed, or the card [blocked or unblocked](cards.md#block-and-unblock-since-13) (since 1.3).

**`card.moved`**

- **`card.moved`, `movement`:** The object also carries `card_uid` and `card_title` so board-level consumers can identify the card without a second fetch.
- **`card.moved`, `card_deleted`:** Since 1.3 `movement` also carries `card_deleted`, a boolean that is `false` for a live card (always so in a `card.moved` frame, since the card exists).
- **`card.moved`, no `movement`:** A reorder within the same column and swimlane sends no `movement` key. A move inside a gated stage (since 1.3) also sends no `movement` key.
- **`card.moved`, gates:** The `card` object carries `gates_passed`, and a move that passes or reopens gates adds a `gate_transitions` array (one entry per gate crossed, additive).
- **`card.moved`, `sibling_positions`:** *(since 1.3)* It lists the other cards the move renumbered; see [the note below](#sibling-positions-on-cardmoved-since-13).

**`card.children_changed`**

- **`card.children_changed`, linking:** A child was linked to or unlinked from a parent card on this board (including a child moved off its board in the Django admin), or deleted.
- **`card.children_changed`, child state:** A child was moved to another column, archived or restored, blocked or unblocked, or gained or lost an open `blocks` relation (including by its blocker being archived, restored or deleted).
- **`card.children_changed`, Needed:** A child's Needed being changed by hand (`POST .../cards/{id}/needed/`) sends it too.
- **`card.children_changed`, admin edits:** A Django-admin card edit that changes a child's column or archived state sends it too.
- **`card.children_changed`, title or assignee:** A change to a live child's title or assignee (REST, MCP or the Django admin) sends it too, because Children mode and the parent's Children tab show both.
- **`card.children_changed`, lane or position:** A move of a child to another swimlane, or to another position in its column, sends it too (Children mode shows each child's lane and lists children in position order).
- **`card.children_changed`, deleted user:** Deleting a user sends it for each live child that user was the assignee of, with the same 100-parent `reload` bound as `card.children_bulk_changed`.
- **`card.children_changed`, many parents:** The same bound applies when a card that blocks children of more than 100 parents on one board is archived, restored or deleted.
- **`card.children_changed`, scope:** It is not sent for any other card field. It is sent on the **parent's** board only, one per parent.
- **`card.children_changed`, refetch:** Refetch the parent card (`GET .../cards/{parent_id}/`, whose [`children_rollup`](cards.md#children_rollup-since-13) is computed for the reader) or [`GET .../cards/{parent_id}/children/`](cards.md#parent-and-children-since-13). The payload never carries a count, state, title or board from the child board.

**`card.parent_changed`**

- **`card.parent_changed`, link and parent:** These cards' parent link was made or removed, or their parent was renamed, moved to another column or lane, archived or restored (not sent for a reorder within one cell).
- **`card.parent_changed`, released child:** A column reorder released a planned child whose Needed column now sits at or before the parent's.
- **`card.parent_changed`, rename:** The parent's board, column or lane was renamed, through the REST API or the Django admin. A rename sends **one** frame per child board, however many parents it touches.
- **`card.parent_changed`, scope:** Sent on the **child's** board only; refetch the cards to read the new `parent`.
- **`card.parent_changed`, rename `reload`:** A rename that touches more than 100 children on one board sends `{ "card_ids": [], "reload": true }` instead: re-read the board. `reload` is present only then.
- **`card.parent_changed`, sibling `reload`:** The same reload also replaces the `siblings` frames below when one write (a card blocking many others, archived, restored or deleted) would send them for more than 100 parents to one child board. It is sent only to subscribers who can open the parent's board, as the `siblings` frames are.
- **`card.parent_changed`, `siblings`:** `{ "card_ids": [...], "siblings": true }` (at most 100 ids) says the listed cards are the live children of ONE parent and their sibling counts (`parent.siblings_total`, `parent.siblings_done`) changed. `siblings` is present only then.
- **`card.parent_changed`, `siblings` triggers:** It is sent when one of them is moved to another column, archived, restored, blocked, unblocked, gains or loses a `blocks` relation, is deleted, or a child is linked to or unlinked from that parent (the linked or unlinked card gets its own frame).
- **`card.parent_changed`, reading siblings:** A client may read one listed card and apply its `parent` to all of them; reading each is equally right.
- **`card.parent_changed`, privacy:** The `siblings` frame never carries the parent's title, board, column or id. It is sent only to subscribers who can also open the parent's board (a reader who cannot sees the parent hidden, with no sibling counts to refresh).
- **`card.parent_changed`, access changes:** The server checks that per socket and reuses the answer within the socket's [access re-check](#access-re-check-and-eviction) window, so gaining or losing access to the parent's board changes delivery within the same bound, at most about 7 seconds.
- **`card.parent_changed`, not replayed:** The `siblings` frame carries no `event_id`, and is not in the change feed or webhook deliveries: a client that misses one, for example while disconnected, re-reads `parent` on its reconnect resync.
- **`card.parent_changed`, `is_done`:** Toggling a child-board column's `is_done` sends no `siblings` frame: it refreshes through the board's own `column.updated` event, which the web client answers with a board re-read when the board has linked children.
- **`card.parent_changed`, column reorder:** Reordering columns does not change the counts, but a reorder that puts a planned child's Needed column at or before its parent's column releases that child and sends it a plain `{ "card_ids": [...] }` frame (no `siblings`).

**`card.children_bulk_changed`: parent rollups**

A child board here is a board whose cards are linked as children of cards on this board.

- **`card.children_bulk_changed`, rollups:** A column on a child board re-bucketed many children at once in their parents' [`children_rollup`](cards.md#children_rollup-since-13).
- **`card.children_bulk_changed`, causes:** Its `is_done` was toggled, or a column reorder (or a Django-admin column edit or add, or a column moved to another board there) changed which column is first, or the first column was deleted (the next column's children re-bucket).
- **`card.children_bulk_changed`, scope:** Sent on the **parent's** board only, **one** frame per parent board however many parents or children the column holds, and only when a live linked child is in an affected column.
- **`card.children_bulk_changed`, no parent ids:** An unchanged `is_done`, a reorder that keeps the first column, or a column with no linked children sends no frame that lists parent ids (an `is_done` change in such a column still sends the empty-list frame described next).

**`card.children_bulk_changed`: Children mode**

- **`card.children_bulk_changed`, board and columns:** It is also sent, as `{ "parent_ids": [] }`, when a change to the child board alters what this board's Children mode shows about it but no parent's rollup: the child board's name or WIP enforcement (`enforce_wip_limits`, `enforce_wip_hard`) changed, or one of its columns was added, deleted or reordered, or had its name, color, WIP limit or `is_done` changed.
- **`card.children_bulk_changed`, rules line:** The same frame covers everything a column's rules line in the Children Move dialog shows: the child board's `staleness_threshold_days`, a column's `staleness_threshold_days` or `never_stale`, an entry-requirements save that changes them, and the rename or delete of a custom field, or the delete of a field set, a requirement names.
- **`card.children_bulk_changed`, rules line delivery:** That frame goes to every parent board with a live parent linked to a live child on the child board, once per write, and is folded into the `parent_ids` frame above when the same write sends one.
- **`card.children_bulk_changed`, card counts:** Column card counts that change because any card was created, moved to another column, archived, restored or deleted on the child board (including cards deleted with their swimlane or column, and the same writes in the Django admin) send `{ "parent_ids": [], "recheck_after_s": 10 }`.
- **`card.children_bulk_changed`, throttle:** That counts frame is **throttled**: at most one such frame per child board per 10 seconds, on the first write of the window (one ping per write would re-run the Children mode read on every parent board for every card write).
- **`card.children_bulk_changed`, `recheck_after_s`:** Writes later in the window send nothing; `recheck_after_s` tells the client to re-read once more when the window ends.
- **`card.children_bulk_changed`, connecting:** A client that connects or reconnects while a window is open receives nothing for it, so it should also re-read once, 10 seconds later. Counts are then at most one window plus the client's re-read delay late (the web app: about 15 seconds).
- **`card.children_bulk_changed`, compatibility:** Additive: `card.children_changed` keeps its `{parent_id}` shape, and a client that does not handle this event only misses the live refresh until its next read.

**`card.children_bulk_changed`: what to re-read**

- **`card.children_bulk_changed`, ids:** Refetch each listed parent you show, as for `card.children_changed`.
- **`card.children_bulk_changed`, empty list:** An empty list with no `reload` names no parent to refetch: re-read Children mode if it is open, and the Children tab of an open parent card, which shows the child board's column names.
- **`card.children_bulk_changed`, counts frame:** With `recheck_after_s` (additive), re-read Children mode again that many seconds later. The counts frame does not need a Children tab re-read, as the tab shows no column counts. A client that ignores the field re-reads once and can show counts up to one window old.
- **`card.children_bulk_changed`, `reload`:** Above 100 parents on one board it sends `{ "parent_ids": [], "reload": true }` instead: re-read the board. `reload` is present only then. The same bound applies to a bulk title or assignee change (`clear_viewer_assignees`) touching more than 100 parents on one board.
- **`card.children_bulk_changed`, privacy:** It never carries a count, state, title, column or board from the child board.

**`card.bulk_updated`**

- **`card.bulk_updated`, sender:** Today the only sender is a card that is archived, restored or deleted (through the REST API, MCP or the Django admin, singly or with its column, swimlane or board) while it actively blocks **more than 100** cards on one board.
- **`card.bulk_updated`, replaces frames:** That board gets this **one** frame **instead of** a `card.updated` per blocked card. At 100 or fewer the per-card `card.updated` frames are sent exactly as before and this event is not.
- **`card.bulk_updated`, delivery:** One frame per board, and one change-feed row and webhook delivery, whatever the number of cards.
- **`card.bulk_updated`, clients:** Additive: a client that does not handle it (it ignores unknown events, as it should) keeps showing the old `blocker_count` and blocked indicator on those cards until its next resync or board read. Subscribe to `card.bulk_updated` as well as `card.updated` if you track `blocker_count`.
- **`card.bulk_updated`, payload:** Re-read the board (`GET /api/v1/boards/{id}/full/`), as for `card.parent_changed` with `reload`. `card_ids` is always empty and `reload` always `true` in this release; treat any frame of this event as a reload. It never carries card fields.

!!! note "Entry override fields on card objects (since 1.3)"

    Card objects in `card.*` frames use the same card serializer as the REST API, so
    they carry the additive, read-only `entry_override_at` (ISO 8601 or `null`) and
    `entry_override_reason` (`""` when `entry_override_at` is `null`) from #2656; see
    the card response field table in [cards.md](cards.md). Clients that do not know them ignore
    them. Anonymous share-link payloads do not carry them.

!!! note "Manual blocked state rides on `card.updated` (since 1.3)"

    Blocking and unblocking a card publish `card.updated`, not a new event
    type. The card object carries four additive fields: `is_blocked` (manual or
    relation block), `blocked_at`, `blocked_reason` and `blocked_until` (the
    waiting date; changing it publishes `card.updated` too, but reaching it
    publishes nothing).

    No field was removed or renamed, so a client that does not know them keeps
    working and simply ignores them. The change feed records the same
    `card.updated` row.

In the [change feed](events.md), a row for one of these events can later be
redacted by an operator's card-history purge: same keys, with the card's content
values set to `null` (since 1.3; see [Redacted card events](events.md#redacted-card-events)).
Live frames are never redacted.

These shapes are the same whichever writer made the change: the REST API or the
[MCP](mcp.md) write tools. *Fixed in 1.2 (#1926): a card created, moved or updated
through MCP sent the MCP tool's own return shape in `card.created`, `card.moved`
and `card.updated`, which clients could not apply.*

!!! note "One change can publish several card frames (since 1.2)"

    A relation change alters two cards, so adding or removing one publishes
    **two** `card.updated` frames — one per card at each end — rather than a
    single frame describing the relation. Each carries a complete card.

    For the same reason, archiving, restoring or deleting a card also publishes
    a `card.updated` frame for every card it was actively blocking, alongside
    that card's own `card.archived` / `card.unarchived` / `card.deleted` frame.

    - **Why:** an archived blocker stops counting toward its targets'
      `blocker_count`, and without those frames a client would keep rendering a
      blocked indicator for a blocker that is no longer on the board.
    - **Which writers:** this holds whichever way the card is archived or
      restored: through the REST API, the MCP `archive_card` tool, or by editing
      its archived date in the Django admin.
    - **Bound (since 1.3):** when the card was blocking more than 100 cards on
      one board, that board gets one `card.bulk_updated`
      `{ "card_ids": [], "reload": true }` frame instead of the per-card
      `card.updated` frames, and the client re-reads the board.
    - **Containers:** deleting a column, swimlane or board does the same for the
      cards its deleted cards were blocking (see
      [Deleting a container deletes its cards](#deleting-a-container-deletes-its-cards)).

    A client that applies `card.updated` by replacing the card with that id
    needs no special handling for either case.

### `override` on card placement events (since 1.3)

`card.moved`, `card.created` and `card.unarchived` carry an additive top-level `override` object, present only when the placement overrode a Block WIP limit, weight limit or entry requirement (`kinds` may include `entry_requirements`). Every other payload is unchanged.

```json
{ "kinds": ["wip"], "actor_basis": "assignee", "actor": { "id": 1, "username": "ada" }, "reason": "Customer deadline" }
```

`actor_basis` is `admin`, `site_admin` or `assignee`. `reason` is `""` when an admin gave none. It is visible to every subscriber, viewers included, and appears in the [change feed](events.md) and in webhook deliveries.

### `entry_unmet` on card placement events (since 1.3)

`card.moved`, `card.created` and `card.unarchived` carry an additive top-level `entry_unmet` list, present only when the card entered a Warn column with an unmet [entry requirement](cards.md#entry-requirements-since-13-1923). Every other payload is unchanged.

It appears in the [change feed](events.md) and in webhook deliveries. Since 1.3 the `card.moved` payload's `movement` object also carries the same list as `entry_unmet` (`null` when nothing was unmet), because it is the REST movement shape.

```json
[{ "requirement_uid": "…", "operator": "filled", "operand": null, "field_uid": "…", "field_name": "Amount", "field_set_uid": null, "field_set_name": null }]
```

It names the requirement and field, and never contains a card's values.

### Sibling positions on `card.moved` (since 1.3)

A move renumbers other cards. Leaving a cell closes the gap the card left
(the `position` of every active card after it in the source cell drops by
one), and entering a cell, or a reorder within one, makes room (the `position`
of every card at or after the target position rises by one). Before 1.3 the `card.moved` frame carried only the
moved card, so other clients kept the old positions of those siblings until
they reloaded the board (#1890).

Since 1.3 the frame also carries `sibling_positions`: one entry for every
**active** (not archived) card in the move's source and target cells whose
`position` the move changed, sorted by `id`:

```json
{
  "event": "card.moved",
  "data": {
    "card": { "id": 101, "column": 3, "swimlane": 2, "position": 1, "version": 5, "...": "..." },
    "movement": { "...": "..." },
    "sibling_positions": [
      { "id": 98,  "position": 0, "version": 2 },
      { "id": 104, "position": 2, "version": 7 }
    ]
  }
}
```

- `id` and `position` are the sibling's id and its position after the move.
  The moved card is never listed; its position is in `card`.
- `version` is the sibling's own `version`, which a position shift does not
  increment. A client that holds a copy of that card with a **higher**
  `version` has a later change to it (a move or an edit) and should skip the
  entry, by the same rule as [card versions](#delivery-guarantees).
- Only the source and target cells are covered, so the list is bounded by the
  size of those two cells. It is empty when the move shifted nothing (for
  example, a card moved to the end of an empty cell). The key is always present
  on frames from a 1.3 or later server.
- Apply an entry by setting that card's `position`, then sort the cell by
  `position`. Do not renumber the cell yourself: a reorder within one cell
  leaves a gap where the card was, and only the server's numbers match what a
  later `/full/` read returns.
- If the moved `card` in a frame is older than the copy you hold, skip the
  frame's `sibling_positions` too: a later change to that card has already
  reached you, and if it was another move in the same cell, its frame sent
  newer positions for the same siblings at the same sibling `version`.
- `version` cannot order two moves of *different* cards in one cell: both
  send the same siblings at the same `version`. Use the frame's `event_id`
  instead:

    - Two moves that set the same card's position are ordered by `event_id` in
      commit order, because the later move locks that card's row before it
      writes its change-feed row.
    - Remember, per card, the highest `event_id` whose frame set its position
      (as a sibling entry or as the moved card), and skip a sibling entry, or
      the moved card's `position`, from a frame with a lower `event_id`.
    - Keep it per card: moves in unrelated cells are not ordered against each
      other, so a frame for one cell must not block another cell's entries.
    - Keep it when you replace the board from `/full/`: a frame you applied
      while that request was in flight can be newer than a frame for the same
      card delivered after the response, and clearing would let the late frame
      move the card back.
    - `event_id` only grows and card ids are not reused, so a kept entry never
      blocks a newer frame.
    - A frame with no `event_id` (from a server before the change feed) cannot
      be compared, so apply it.

The Visiban web app applies these rules (since 1.3). An HTTP response has no
`event_id`, so a response that lands after a later frame can still put an
older position on screen until the next frame for that card or the next full
refresh; the same holds for a `card.updated` frame at an equal `version`.

The field is additive. A client written for 1.2 ignores it and behaves as
before. A 1.3 client must accept a frame without it (from an older server
during a rolling upgrade, or a [change feed](events.md) row written before the
upgrade) and apply the card alone.

The REST response to `POST /api/v1/boards/{id}/cards/{id}/move/` does not carry
the field; the mover's own client receives it on its socket like every other
subscriber. Archived cards are left out because no client shows them in a cell;
a restored card's `card.unarchived` frame carries its current position.

A `card.moved` frame carries the same `card` and `movement` as the [move response](cards.md#post-apiv1boardsboard_idcardsidmove):

```json
{
  "event": "card.moved",
  "data": {
    "card": { "id": 101, "uid": "3a9f1c2d7e4b8a05", "column": 3, "swimlane": 2, ... },
    "movement": {
      "id": 42,
      "card_uid": "3a9f1c2d7e4b8a05", "card_title": "Fix login bug",
      "from_column": 2, "from_column_name": "To Do", "from_column_uid": "a1b2c3d4e5f60718",
      "to_column": 3,   "to_column_name": "Doing",  "to_column_uid": "9f8e7d6c5b4a3210",
      "moved_by": { "id": 7, "username": "alice" },
      "moved_at": "2026-03-15T09:41:22Z",
      "notes": "",
      "card_deleted": false
    }
  }
}
```

### Deleting a container deletes its cards

A card belongs to exactly one column and one swimlane. Deleting a column,
swimlane, or board deletes every card in it, archived cards included, along with
their comments, checklist items, attachments, movements, and relations.

The server announces the container, not each card:

- A column delete publishes one `column.deleted`, a swimlane delete one
  `swimlane.deleted`, and a board delete one `board.deleted`.
- There is no `card.deleted` frame for a card that went with its container, and
  none for the archived ones either.
- The same holds for a delete made in the Django admin, and for the
  [change feed](events.md), which records the same single delete event.
- Cards *outside* the container whose `blocker_count` the delete lowered also
  get a `card.updated` frame each (or, since 1.3, one `card.bulk_updated` for a
  board with more than 100 of them); see "Cards that survive the delete" below.

Since 1.3, a deleted card's parent/child links go with it, and the surviving end
of each link is told the same way as for a single card delete:

- A parent on another board whose child was deleted records the unlink in its
  history and its board gets one `card.children_changed` per parent.
- Children on another board whose parent was deleted record the unlink and
  their board gets one `card.parent_changed` listing them.
- A deleted child's surviving siblings get one `card.parent_changed` with
  `siblings: true` per parent, so their sibling counts refresh (sent only to
  subscribers who can open that parent's board, and not in the change feed).

Every frame carries ids only. This covers every container delete, REST and
Django admin alike, so deleting a child board leaves each parent a history
entry, and deleting a parent board leaves its children as ordinary cards with a
history entry. A link whose two ends are both deleted gets no frame.

A client that keeps cards locally must therefore treat a container delete as
the delete of its cards:

- On `column.deleted`, drop every card whose `column` is the deleted column's
  `id`. The frame carries only `column_uid`, so look the column up by `uid` in
  the state you already hold (from `/full/` or an earlier `column.created`) to
  find its `id`. Do this before removing the column itself.
- On `swimlane.deleted`, do the same with each card's `swimlane`.
- On `board.deleted`, discard the board's state; nothing on it remains.

This is the contract, not a gap that later releases will fill with per-card
frames: a column of thousands of cards is one delete frame, not thousands.

Deleting a user account in the Django admin does not delete cards: an account
that still owns boards cannot be deleted until its boards are transferred, and
a card's `created_by` and `assignee` are cleared, not cascaded. Since 1.3 that
delete, single or bulk, sends:

- One `card.updated` frame for each card carrying a reference to the deleted
  user, on the card's board and carrying the card after the clear. References
  are the card's `created_by` or `assignee`, and also the author of a comment,
  the creator of a checklist item, the uploader of an attachment, or the creator
  of a relation or block record on it, so an open card detail refetches and
  stops showing the deleted user.
- A `member.removed` frame on every board the user was a member of, directly or
  through a group or one of its ancestors.
- A `member.removed` frame on the [group channel](#group-channel-since-11) of
  each group the user belonged to and of every subgroup below it (a subgroup's
  members panel lists members inherited from its ancestors).

Before 1.3 it sent none of these, so connected clients kept showing the deleted
user until they reloaded.

**Cards that survive the delete (since 1.2).** A card outside the deleted
container can be blocked by a card inside it. Its row survives but its
`blocker_count` drops, so the delete is followed by one `card.updated` frame
for each such card, carrying the count after the delete — the same frame
[deleting a single card](#card-events) sends for the cards it blocked.

- Only surviving cards get one: a blocked card deleted by the same cascade gets
  none.
- Deleting an archived blocker sends none, because an archived card does not
  count toward `blocker_count`.
- A container with no blocking relations to surviving cards still publishes
  exactly its one delete frame.
- The same applies to a delete made in the Django admin, single or bulk,
  including a card delete, and the change feed records a `card.updated` row for
  each of these frames.
- Since 1.3, when more than 100 such cards are on one board, that board gets one
  `card.bulk_updated` `{ "card_ids": [], "reload": true }` frame (and one feed
  row) instead of their `card.updated` frames: re-read the board.
- A card on another board (the Django admin can move a card, with its
  relations, to another board) gets its frame on its own board's channel, never
  on the deleted container's.

### Member events

| Event | Trigger | `data` shape |
|---|---|---|
| `member.added` | User added to board — by an admin, or by redeeming a [board invite](boards.md#board-invites) (since 1.2) | Full `BoardMembershipSerializer` object |
| `member.updated` | Member role or moderator flag changed | Full `BoardMembershipSerializer` object |
| `member.removed` | User removed from board | `{ "user_id": <int> }` |

**Yes, but:**

- **`member.added`, invites:** When the member joined through an invite it also carries `"invite": { "id": <int>, "created_by_id": <int or null> }` (additive, since 1.2), for `admin` / `site_admin` subscribers only (see the note below).

!!! note "`is_moderator` is filtered per-recipient"
    On `member.added` and `member.updated`, the `is_moderator` field is stripped from the broadcast payload for non-`admin` / non-`site_admin` subscribers (consistent with the REST response filtering, #978) — **except on the row that is the subscriber's own membership**, which always carries the field so a member promoted to moderator sees their own entitlement over the socket (#1191, mirroring the `/full/` self-row exception from #1173). Every other row stays stripped for a non-admin subscriber.

    `is_site_admin` (since 1.2) is sent only to `admin` / `site_admin` subscribers, with no self-row exception — see [Members](boards.md#members).

    `invite` on an invite-redemption `member.added` (since 1.2) is sent only to `admin` / `site_admin` subscribers, with no self-row exception (#1677). It exists so an admin's open invite list can refetch; other subscribers receive the membership row without it.

    **Which role the filter uses (since 1.2).** The subscriber's role is resolved when the socket connects and re-resolved from the database whenever a `member.added` or `member.updated` frame is about the subscriber themselves.

    - A board admin demoted to viewer therefore stops receiving `is_moderator` and `is_site_admin` on other members' rows starting with the demotion frame itself, and a promoted subscriber gains them, without reconnecting.
    - If the re-resolved role grants no access to the board, the server closes the socket.
    - Some role changes publish no `member.*` frame on the board channel: joining a group, a group-membership role change or ownership transfer, or a change to the user's all-content access. These take effect at the server's periodic access re-check (see [Access re-check and eviction](#access-re-check-and-eviction)).
    - They apply to the first frame forwarded after the socket's re-check window lapses, at most about 7 seconds after its last successful check. Until the re-check runs, a demoted admin can still receive the admin-only fields for up to that window.
    - Moving a board to another group, moving a group under another parent and deleting a group re-check the affected sockets at once instead (*1.3+*); see [Access re-check and eviction](#access-re-check-and-eviction).

    The [change feed](events.md) applies the identical gate when the same event is read back over REST, so replaying from a cursor cannot surface a field the socket withheld.

**Watch out:** a change to a user's **group** membership sends no `member.*` frame on the board channel except removal. Joining a group (by invite link or at registration), a role change on a group, and a group ownership transfer are sent only on the [group channel](#group-channel-since-11).

Every board in that group and its subgroups lists the user, with a role taken from the nearest group they belong to, but no `member.added` or `member.updated` frame announces it:

- Until a client re-reads `GET /api/v1/boards/{id}/full/`, its roster lacks a user who joined, or shows their old role.
- A user whose own role changed this way keeps the old `current_user_role` until that re-read, although the server enforces the new role at once and the socket applies it within the [access re-check](#access-re-check-and-eviction) window.
- The Visiban web app re-reads on reconnect, on tab focus and on **Refresh board** (see [Missed frames](#missed-frames)).
- A demotion, or a join that lowers a role below admin, can still send board-channel `board.updated` and `share_link.updated` for the public share links that lapse with the admin role; those frames report the link, not the roster.

This is by decision (see [Decision record](../adr/0025-group-membership-board-frames.md#group-membership-board-frames)):

- It is not a security gap, because access is re-checked within about 7 seconds.
- Sending these frames would add a per-board fan-out on every group join.
- No one has reported a stale roster.

The payload shape is a secondary consideration: `member.added` and `member.updated` carry a board membership row with a numeric `id`, and a group-inherited member has no such row.

**Watch out:** three changes to *where a board sits* in the group tree also change its roster without a `member.*` frame on the board channel. Each board lists the members of its group and that group's ancestors, so moving a board, or moving the group above it, changes who is listed and with which role:

| Change | Board-channel frames today | Stale until the client re-reads `GET /api/v1/boards/{id}/full/` |
|---|---|---|
| A board moved to another group | `board.updated` with the new `group` and `group_name` | The roster lacks members of the new group and its ancestors. |
| A group re-parented | None on the boards of the moved subtree | The roster lacks members of the new ancestors. |
| A group deleted | `board.updated` on each board of the deleted subtree | The roster still lists the users whose role came through the deleted group. |

**Yes, but:**

- **A board moved to another group:** The move is `POST /api/v1/boards/{id}/move-group/`, or `PATCH /api/v1/boards/{id}/` with `group`. A user who belongs to both trees shows the role from the old one.
- **A group re-parented:** The call is `PATCH /api/v1/groups/{id}/` with `parent`. The share-link frames described below are still sent. A user whose nearest group is now a new ancestor shows the role from the old one.
- **A group deleted:** The call is `DELETE /api/v1/groups/{id}/`. `group` is `null` in the frame (the board survives as a personal board). Direct board members, the owner and users with all-content access keep their role, because a board membership outranks a group role.

A user whose own role changed this way keeps the old `current_user_role` until that re-read, although the server enforces the new role on their next request. As with a group join, a move can also send `board.updated` and `share_link.updated` for public share links that lapse with an admin role; those frames report the link, not the roster.

The Visiban web app merges `board.updated` without re-reading the roster, so it converges on the same re-reads as above: reconnect, tab focus and **Refresh board**. A client that needs a current roster sooner can re-read `/full/` when a `board.updated` frame changes `group`.

This is by decision, for the same reasons as a group join (see [Decision record](../adr/0025-group-membership-board-frames.md#group-tree-move-board-frames)):

- It shows one user a stale list.
- A frame per affected board and user would be a larger fan-out than a join, since one move can change every member of a subtree.
- No one has reported a stale roster.

### Invite events (since 1.2)

Emitted by the [board invite](boards.md#board-invites) endpoints. Refetch
signals only: every board subscriber receives them, including non-admins, so
they carry just the invite id.

- Admin clients refetch `GET /boards/{id}/invite-links/` (board admin only) for
  the details.
- A site-admin client showing every board's invites may instead refetch
  `GET /api/v1/admin/board-invite-links/`.
- Other clients should ignore them.

Same names as the group channel's invite events.

| Event | Trigger | `data` shape |
|---|---|---|
| `invite_link.created` | A board admin emailed an invite to someone, or created a shareable invite link | `{ "id": <int> }` |
| `invite_link.revoked` | An invite was revoked — by a board admin, by a site admin from the admin board invite list, automatically because its email could not be sent, or because its sender was deactivated | `{ "id": <int> }` |

**How it works:** A redeemed invite publishes no event of its own: the `member.added` frame it
causes carries the invite id when a membership was created. When redeeming
creates no membership — the person already had equal or higher access — the
invite is still consumed but **no frame is sent at all**, so an admin's open
invite list keeps showing it as pending until it is next fetched.
`GET /boards/{id}/invite-links/` is authoritative; refetch it on open.

These rows are also stored in the board's [change feed](events.md), where any
board member can read them — with the same `{ "id": <int> }` payload and
nothing more.

### Share link events (since 1.3)

Emitted when the board's [public share link](boards.md#post-apiv1boardsidshare)
is enabled, rotated or revoked, and when its expiry is edited in the Django
admin. It is also emitted when the server turns the link off on its own:

- when the admin who enabled it loses admin rights on the board, or their
  account is deactivated or deleted;
- when the public page refuses a link that has no recorded enabler.

**Admin-only:** the server sends the frame only to sockets whose user is a board
`admin` or `site_admin`, re-checked with the same access check every frame gets
(see [Access re-check and eviction](#access-re-check-and-eviction)). Other
subscribers receive nothing, and their socket stays open. The
[change feed](events.md) applies the same rule to its rows.

| Event | Trigger | `data` shape |
|---|---|---|
| `share_link.updated` | A board admin enabled, rotated or revoked the share link; a Django admin user changed the link's expiry; or the server turned the link off because its enabler lost admin standing on the board | `{ "board_uid": <string>, "active": <bool>, "expires_at": <string or null>, "issued_at": <string or null> }` |

`active` and `expires_at` hold the values `GET /api/v1/boards/{id}/full/`
returns as `share_link_active` and `share_token_expires_at`. The names differ
because those two keys are removed from every frame, this one included.

`expires_at` is an ISO-8601 timestamp, or `null` for a link that never expires
and whenever `active` is `false`. A link past its expiry stays `active: true`
until it is rotated or revoked, as on `/full/`; no frame is sent when a link
expires.

`issued_at` tells a rotation apart. A rotation replaces the link but leaves
`active` at `true`, and with a never-expiring link `expires_at` does not change
either.

- On the frame for an enable or a rotate, `issued_at` is the ISO-8601 time the
  new link was issued. It is the same value the share action returned to its
  caller as `share_token_issued_at`.
- On every other change (a revoke, a server-side clear, an expiry edit) it is
  `null`, because no new link was issued.
- A client that is still showing a link it received can compare the two values:
  a non-null `issued_at` later than the one its own request returned means that
  link was replaced and no longer works.
- Compare the times, not just equality: the links of one board are issued one at
  a time, so a newer link always has a later `issued_at`, and a delayed frame
  for an older link can arrive after the response for a newer one.
- `issued_at` is a timestamp, not derived from the token.

The payload never carries the token: show it to the admin from the share
action response, once. Nor does it carry the admin who enabled the link.
`share_link.updated` rows in the [change feed](events.md) are stored with no
actor, so their `actor_id` and `actor` are `null`.

Each of these changes also sends `board.updated`, as before 1.3. That frame
cannot carry the share state, so clients should read it from
`share_link.updated`.

- On an enable, rotate, revoke or server-side clear, that `board.updated` has no
  acting user: its row in the change feed has a `null` `actor_id` and `actor`,
  and its payload omits `is_starred` for every subscriber, so a client merging
  it keeps its own value.
- A change to a board's group or owner that also clears a link sends its own
  ordinary `board.updated` as well, which keeps its actor.

The Visiban web app merges this event into the open board, so the **Sharing**
tab follows another admin's change without a reload, even while it is open. If
the tab is still showing a link that was then revoked or rotated elsewhere, it
removes that link and says why.

### Git Lens events (since 1.2)

Emitted by the [Git Lens](git-lens.md) connection endpoints. They ride the
**board** channel, not a channel of their own, so a board member with the Lens tab open
sees it appear or disappear without a reload.

These two events and their payloads are part of the frozen 1.x WebSocket contract, even though the Git Lens REST endpoints remain experimental. Fields may be added but never removed or renamed.

| Event | Trigger | `data` shape |
|---|---|---|
| `lens_connection.configured` | Lens connection created or reconfigured on this board (admin only) | Full `LensConnectionSerializer` object (its `created_by` is `null` if the configuring user has since been deleted) |
| `lens_connection.removed` | Lens connection deleted from this board (admin only) | `{ "board_uid": <string>, "board_id": <int> }` |

**Yes, but:**

- **`lens_connection.removed`, when:** It is sent only when a connection existed: a `DELETE` with nothing to remove still answers `204` but emits nothing.
- **`lens_connection.removed`, ids:** `board_uid` is sent since 1.3 and matches the other terminal events, such as `board.deleted`; key on it. `board_id` is **deprecated** since 1.3 and stays in the payload until a major release.

### Webhook events (since 1.3)

Emitted when one of the board's [outbound webhooks](webhooks.md) changes: a
board admin created, edited, re-pointed, turned off, turned on, rotated,
ended a secret overlap on or deleted it, or the dispatcher turned it off, saw
it start failing, or saw it recover. A failing webhook announces its first
failure only, not every retry. **Admin-only**, like `share_link.updated`: the
server sends the frame only to sockets whose user is a board `admin` or
`site_admin`, with the role re-checked on every frame.

The frame is an **invalidation**, not a copy of the webhook: refetch
[`GET /api/v1/boards/{id}/webhooks/`](webhooks.md) for the row. It never
carries the URL, the host, the label, a secret or a signature.

Unlike every other board event it is **not stored in the
[change feed](events.md)** and has no `event_id`, so a frame missed while
disconnected is not replayed: refetch the list after a reconnect (the Visiban
web app also refetches when its window regains focus). A webhook never receives
this event: it is not in `subscribable_event_types`.

| Event | Trigger | `data` shape |
|---|---|---|
| `webhook.changed` | A webhook on this board was changed by a board admin or by the dispatcher (see above) | `{ "id": <int>, "status": "active" \| "failing" \| "disabled" \| "deleted", "reason_code": <string>, "consecutive_failures": <int>, "changed_by": <int or null>, "at": <string> }` |

**Yes, but:**

- **`webhook.changed`, fields:** `reason_code` is the webhook's `disabled_reason` (`""` while enabled). `changed_by` is the acting user's id, `null` for the dispatcher. `at` is an ISO-8601 timestamp.

### Keepalive

| Event | Trigger | `data` shape |
|---|---|---|
| `ping` | Server keepalive, sent every 30 seconds | `{}` |

**Watch out:** Clients must silently ignore `ping` events. The keepalive prevents NATs and reverse proxies from dropping idle connections.

Since 1.2, the server runs the [access re-check](#access-re-check-and-eviction) before each ping, so a socket can close with `4003` where a ping would otherwise have been sent. Do not treat unknown event types as errors.

---

## Group channel (since 1.1)

Pushes board create/update/delete events for boards that currently live in the group, letting the group page keep its board list live without polling.

### Connecting

```
ws://<host>/ws/groups/<group_id>/
```

Authentication uses the same two mechanisms as the board channel — session cookie, or a [ticket](#ticket-authentication-since-12) for token-authenticated clients.

The server checks that the user is a member of the group or one of its ancestors before completing the handshake and closes with the same `4001` / `4003` codes on failure (since 1.3 the client receives the code; see [How a refused handshake reaches the client](#how-a-refused-handshake-reaches-the-client)). *(1.2+)* Only a membership with one of the four roles (`admin`, `member`, `collaborator`, `viewer`) counts, as for the [group REST routes](groups.md#get-apiv1groups); owning the group is not enough on its own.

**Watch out:** *(1.2+)* `board.created` and `board.updated` are delivered only to subscribers who can open that board, judged as for [`GET /api/v1/boards/{id}/`](boards.md#get-apiv1boardsid) and the board channel.

- A group member whose own membership on one board grants no access (its stored role is not one of the four roles) does not receive that board's frames; the socket stays open and every other frame is delivered.
- A `board.created` or `board.updated` frame whose `data` has no integer `id` is not delivered to anyone.
- Whether a subscriber can open a board is re-evaluated with the [access re-check](#access-re-check-and-eviction), so a change to their role on that board takes effect within the same window (about 7 seconds).
- `board.deleted` is not filtered: it carries only the board's identifiers.

### Event reference

| Event | Trigger | `data` shape |
|---|---|---|
| `board.created` | Board created in this group, imported into it, or moved into it from elsewhere | Full `BoardSerializer` object |
| `board.updated` | Board in this group renamed or otherwise edited; *(1.3+)* its owner changed | Full `BoardSerializer` object |
| `board.deleted` | Board deleted, or moved out of this group | `{ "board_uid": <string> }`, plus `board_id` on move-out |
| `board.star_changed` | A board in this group was starred or unstarred | `{ "uid": <string>, "user_id": <int>, "is_starred": <bool> }` |
| `group.created` | Subgroup created under this group, or this group itself created | Full `GroupSerializer` object |
| `group.updated` | The group or its listing changed (see below) | Full `GroupSerializer` object |
| `group.deleted` | Group deleted | `{ "id": <int> }` |
| `group.star_changed` | This group was starred or unstarred | `{ "id": <int>, "user_id": <int>, "is_starred": <bool> }` |
| `group.label.created` | Group shared label created | Full `GroupLabelSerializer` object |
| `group.label.updated` | Group shared label renamed or recolored | Full `GroupLabelSerializer` object |
| `group.label.deleted` | Group shared label deleted | `{ "id": <int> }` |
| `member.added` | User joined this group via an invite link | Full `GroupMembershipSerializer` object |
| `member.updated` | Group membership role changed | Full `GroupMembershipSerializer` object; *(1.3+)* for an inherited row, `id` is `null` |
| `member.removed` | User removed from this group | `{ "user_id": <int> }` |
| `invite_link.created` | An invite link for this group was emailed to someone (new in 1.2) | `{ "id": <int> }` |
| `invite_link.revoked` | An invite link for this group was revoked | `{ "id": <int> }` |
| `ping` | Server keepalive, sent every 30 seconds | `{}` |

**Yes, but:** for board events.

- **`board.created`, `is_starred`:** It is sent only to the sockets of the user who made the change (creator, importer or mover), with that user's value; every other subscriber gets the payload without the `is_starred` key (since 1.2).
- **`board.created`, Django admin:** On a board created in, or moved into this group from, the Django admin there is no request, so the value that user receives is a constant `false`. Use `board.star_changed` for per-user star state.
- **`board.created`, imports:** A Visiban JSON/CSV import into this group also carries `import_options` (all five resolved booleans, added in 1.2).
- **`board.created`, imported dates:** `import_options` also has `shift_dates_from` as a `YYYY-MM-DD` string when the import sent it or applied the file's `date_anchor`, `shift_dates` when sent, and `shift_dates_to` when sent and applied (added in 1.2).
- **`board.created`, no `import_options`:** It is absent on ordinary creation, Trello imports, and move-in events.
- **`board.created`, `stage_counts`:** *(1.3+)* It includes [`stage_counts`](boards.md#get-apiv1boardsid) as of when the frame was sent. Card writes send no `board.updated`, so do not keep `stage_counts` current from these frames.
- **`board.updated`, owner:** *(1.3+)* The owner changes by a [deactivation transfer](admin.md#post-apiv1adminusersiddeactivate).
- **`board.updated`, `is_starred`:** It is sent only to the sockets of the user who made the change, with that user's value; every other subscriber gets the payload without the `is_starred` key (since 1.2). A client merging the payload keeps its own value. Use `board.star_changed` for per-user star state.
- **`board.updated`, Django admin:** On a board changed in the Django admin there is no request, so the value that user receives is a constant `false`.
- **`board.updated`, `stage_counts`:** *(1.3+)* It includes [`stage_counts`](boards.md#get-apiv1boardsid) as of when the frame was sent. Card writes send no `board.updated`, so do not keep `stage_counts` current from these frames.
- **`board.deleted`, payload:** An outright delete sends `{ "board_uid": <string> }`. A move-out sends `{ "board_uid": <string>, "board_id": <int> }` (the legacy integer is retained on move-out only because clients keyed by `board_id` need to find the row to remove). Treat `board_id` as optional.
- **`board.star_changed`:** It fires alongside the board-channel `board.star_changed`. Star is per-user state: delivered only to the sockets of the user in `user_id`, never to other subscribers. Clients should still filter on `user_id === me`.

**Yes, but:** for group events.

- **`group.created`, channels:** Creating a group fires on both the new group's channel and the parent's channel.
- **`group.created`, `is_starred`:** It is sent only to the sockets of the user who made the change, with that user's value; every other subscriber gets the payload without the `is_starred` key (since 1.2). Use `group.star_changed` for per-user star state.
- **`group.created`, omitted fields:** `can_place_boards` is not included: it is per-viewer and REST-only. Neither `current_user_role` nor `current_user_role_source` is included *(1.3+)*.
- **`group.created`, `managed_by`:** *(1.3+)* `managed_by` (string or `null`) is included. The Visiban web client refetches the group on these events.
- **`group.updated`, edits:** Group renamed, board defaults changed, ownership transferred, or *(1.3+)* health status changed.
- **`group.updated`, move:** *(1.3+)* The group moved (`POST /groups/{id}/move/`, PATCH `parent` or an undo).
- **`group.updated`, ancestor role change:** *(1.3+)* A member role change on an ancestor changed this group's `custom_direct_count` (sent to each descendant where that member holds a direct row, within the same 500-frame bound as the `member.updated` frames).
- **`group.updated`, subgroup moved:** *(1.3+)* A subgroup of this group moved here or away. It is sent to the moved group's old and new parent, each with its own payload, whose `subgroup_count` changed; a top-level side gets none; the moved group itself gets its own frame as above.
- **`group.updated`, group above moved:** *(1.3+)* A group above this one moved, so the `custom_direct_count` this group lists for its own subgroups may have changed. It is sent to each group strictly below the moved group that has at least one subgroup, each with its own payload; a group in the moved subtree with no subgroups gets none.
- **`group.updated`, move order:** Those subtree frames come after the old and new parent's frames, ordered by depth and then id, and are counted with them within the same 500-frame bound, so the parents are never dropped for a deeper group.
- **`group.updated`, member change:** *(1.3+)* A member change (a join, an invite or confirmation grant, an ownership transfer, a removal or a role change, every caller of `broadcast_member_descendant_direct_rows`) changed the `custom_direct_count` of one of this group's direct subgroups.
- **`group.updated`, member change delivery:** That frame is sent to the parent of the group whose membership changed, whose own count may have changed, unless it is top-level, and to the parent of each descendant that gets the ancestor role change frame. It is one frame per parent per affected user, counted within the same 500-frame bound, with the changed group's parent counted first.
- **`group.updated`, `is_starred`:** It is sent only to the sockets of the user who made the change, with that user's value; every other subscriber gets the payload without the `is_starred` key (since 1.2). A client merging the payload keeps its own value. Use `group.star_changed` for per-user star state.
- **`group.updated`, constant `false`:** On a Django-admin ownership transfer there is no request, so the value the admin user receives is a constant `false`. *(1.3+)* The same holds for the `group.updated` a member change sends to a descendant, and for the parent frames of a move (and, *(1.3+)*, its subtree frames) or of those member changes: the acting user receives a constant `is_starred: false` there too.
- **`group.updated`, omitted fields:** `can_place_boards` is not included: it is per-viewer and REST-only. Neither `current_user_role` nor `current_user_role_source` is included *(1.3+)*.
- **`group.updated`, `managed_by`:** *(1.3+)* `managed_by` (string or `null`) is included.
- **`group.updated`, web client:** The Visiban web client refetches the group on these events, and *(1.3+)* its subgroup and board lists, whose inherited health status may have changed. *(1.3+)* The subgroup refetch also carries each subgroup's "Custom (+N direct)" count, and an open History tab refetches its first page.
- **`group.updated`, parent payload:** A frame sent to a parent carries the parent's own payload, never the subgroup's, so a client that merges the payload by `id` stays correct.
- **`group.updated`, health:** A health status change is sent on this group's channel only, not to its subgroups' or boards' channels.
- **`group.deleted`, channels:** Sent on the group's channel and on each ancestor's (parent, grandparent and so on). *(1.3+)* A subgroup deleted with it (`Group.parent` cascades) is announced on that subgroup's own channel with its own `id`.
- **`group.star_changed`:** Per-user state: delivered only to the sockets of the user in `user_id`. Clients should still filter on `user_id === me`.

**Yes, but:** for `member.added` and `member.updated`.

- **`member.added`, naming:** Named to mirror the board channel's `member.added` so one frontend socket layer handles both.
- **`member.added`, board channel:** Unlike a removal, a join sends no board-channel `member.*` frame to the group's boards (see the note under [Member events](#member-events)).
- **`member.added`, subgroups:** *(1.3+)* The subgroups that now list the new member inherited from this group get `member.updated` with that inherited row (see the `member.updated` bullets), not `member.added`.
- **`member.added`, source keys:** *(1.3+)* The payload has the members list's source keys of a direct row: `is_inherited: false`, `inherited_from: null`, `inherited_from_group: null` and `inherited_role` (the role the person holds on the nearest ancestor, `null` when none).
- **`member.updated`, board channel:** Mirrors the board channel's `member.updated`. A role change sends no board-channel `member.*` frame to the group's boards (see the note under [Member events](#member-events)).
- **`member.updated`, after a removal:** *(1.3+)* It is also sent on the channel of each subgroup below a group a user was removed from, when the subgroup keeps listing that user through a membership on an ancestor above the removed group: the subgroup's inherited row now takes its role and source from that farther ancestor.
- **`member.updated`, after a join or role change:** *(1.3+)* It is likewise sent on the channel of each subgroup that lists a user inherited from a group when that user joins the group or their role on it changes (including an ownership transfer, which leaves the new and the previous owner admins of the group).
- **`member.updated`, inherited row changes:** On a join the subgroup may not have listed the user before, on a role change the inherited row takes the new role, and on either the group becomes the row's source in place of any farther ancestor.
- **`member.updated`, subgroups not told:** A subgroup that lists the user through a membership of their own on it, or through one on a group between it and the changed group, gets no frame, since its listing did not change.
- **`member.updated`, bounds:** Subgroups more than six levels below the changed group cannot inherit from it and are not told; one change tells at most 500 subgroups, and any beyond that converge on their next refetch.
- **`member.updated`, inherited payload:** It is that inherited row exactly as [`GET /api/v1/groups/{id}/members/`](groups.md) lists it on the subgroup (`id: null`, `is_inherited: true`, `inherited_from` the ancestor's name, *(1.3+)* `inherited_from_group` the ancestor as `{id, name}` and `inherited_role: null`), without the admin-only `has_all_content_access` key.
- **`member.updated`, clients:** A client that splices rows by `id` should refetch the members list on a frame whose `id` is `null`. The Visiban web app refetches on every `member.updated`, and *(1.3+)* an open History tab refetches too, since a role change records a History row on the group.
- **`member.updated`, direct row keys:** *(1.3+)* A role-change frame for a direct row carries the same source keys as the `member.added` frame (`inherited_role` is the nearest ancestor's role, so a client can tell "raised here" from "lowered here" without a refetch).
- **`member.updated`, descendants:** *(1.3+)* A role change on a group, a join, an invite or confirmation grant, an ownership transfer, or a removal also sends this direct-row frame on the channel of each descendant where that user holds a direct row, since the row's `inherited_role` may have changed (same 500-frame and depth bounds).
- **`member.updated`, counts:** *(1.3+)* Each such descendant also gets one `group.updated`, since whether its direct row still raises the user changes its `custom_direct_count`.

**Yes, but:** for `member.removed` and invite events.

- **`member.removed`, board channel:** It fires alongside the board-channel `member.removed` sent to each board the user lost access to. That one evicts their board socket, this one keeps the group members panel live for the admins watching it.
- **`member.removed`, board cap:** *(1.3+)* One removal sends that board-channel frame to at most 500 boards, lowest board id first.
- **`member.removed`, boards past the cap:** No frame is sent: the removed user's sockets there close at the [access re-check](#access-re-check-and-eviction), other viewers' rosters keep the user until they re-read `GET /api/v1/boards/{id}/full/`, and the server logs a `WARNING` (`group member board eviction fan-out capped`) with the group id and the counts.
- **`member.removed`, own socket:** It also closes the removed user's own group-channel socket, mirroring the board channel's self-eviction. If this frame is lost, the [access re-check](#access-re-check-and-eviction) still closes that socket.
- **`member.removed`, subgroups:** *(1.3+)* It is also sent on the channel of each subgroup below the group where the removed user lost access, because a subgroup's members list includes members inherited from its ancestors.
- **`member.removed`, which subgroups:** The subgroups that get it are the ones whose members list no longer shows the user, so a user with a site role that grants access to all content gets it too.
- **`member.removed`, subgroups that still list the user:** A subgroup that still lists the user (through a membership of their own on it or between it and the group, or a membership on an ancestor of the group) gets no frame, since the frame would close that user's socket. Where that listing's inherited role or source changed, the subgroup gets `member.updated` instead (since 1.3; see the `member.updated` bullets).
- **`member.removed`, before 1.3:** Only the group itself was told, so an open subgroup page kept listing the removed member until a reload.
- **`invite_link.created`:** A refetch signal only: every group member receives it, including non-admins, so it carries just the link id. Admins refetch `GET /invite-links/` (admin-only) for the details, and non-admin clients should ignore it.
- **`invite_link.revoked`, delivery:** Also delivered to non-admin members; a refetch signal, like `invite_link.created`.
- **`invite_link.revoked`, automatic:** This includes an emailed link revoked automatically because its email could not be sent, or because its sender was deactivated (including via `PATCH /admin/users/{id}/`).
- **`invite_link.revoked`, lost admin rights:** *(1.2+)* It also fires when the sender lost group admin rights through a demotion, a removal or the clearing of their `can_access_all_content` flag via `PATCH /admin/users/{id}/`: once for each of their unused links in that group and its subgroups they can no longer administer.
- **`invite_link.revoked`, deleted or moved:** Also fired when the creator's account is deleted, and *(1.2+)* when a `parent` change on `PATCH /groups/{id}/` leaves a link's creator without admin rights over the moved subtree (unused links only; a consumed single-use link is left alone).

**How it works:** A board that moves between groups emits two events atomically (single `transaction.on_commit` callback): `board.deleted` on the old group's channel and `board.created` on the new group's channel.

- A board moved out of a group to personal sends only the `board.deleted`, and a personal board moved into a group sends only the `board.created`.
- Since 1.2 this is the same whether the move is made with [`POST /api/v1/boards/{id}/move-group/`](boards.md#post-apiv1boardsidmove-group) or by changing `group` with `PATCH`/`PUT /api/v1/boards/{id}/` or in the Django admin.
- Before 1.2, a `PATCH`/`PUT` or Django admin group change sent `board.updated` to the new group's channel only, so the old group's page kept listing the board until reloaded.
- The board channel receives `board.updated` for a group move either way.

Personal boards (no group) do not emit events on any group channel.

---

## Delivery guarantees

WebSocket events are registered with `transaction.on_commit()` inside a database transaction, so:

- Events are **never broadcast for rolled-back transactions**: a write that fails and rolls back fires no event.
- Events fire **after** the transaction commits, so the data is visible to any later REST read by the time the event reaches clients.
- The publish is **best-effort** (since 1.2). If the channel layer (Valkey) is unreachable when the event fires, the frame is dropped and the backend logs a `WARNING` (`board broadcast dropped` or `group broadcast dropped`, with the board or group id, event name, and exception class).

    The write still returns its normal success status, because the change is already committed. Before 1.2 such a write returned `500` even though it had been saved, and a retry created a duplicate.

**Watch out:** Nothing orders socket frames against REST responses: the response to your own `PATCH` can arrive after a frame for a later change to the same card. To keep the newest copy, compare the card's `version` and discard a copy whose `version` is lower than the one you hold.

Keep a copy with an equal `version`. These update a card's counters without incrementing `version`: comment, attachment, link, checklist and relation changes, and an archive or restore through the REST API or MCP.

Every other change to a card made through the REST API or MCP, and every Django admin save of a card (since 1.3, including one that only archives or restores it), increments it, so `version` orders those changes against each other.

Operator maintenance outside those surfaces, such as the `clear_viewer_assignees` management command or the assignee cleared when a user account is deleted, does not increment it (since 1.3 the command still sends `card.updated` for each card it changes).

The Visiban web app applies this rule to single-card frames and responses, and to cards that change while a full board refresh is in flight (since 1.3); see [Concurrent edits](../architecture/overview.md#concurrent-edits).

**Watch out:** The socket itself has no at-least-once delivery guarantee. A frame sent while a client is disconnected, or dropped during a channel-layer outage, is never re-sent over the socket.

### Access re-check and eviction

A user who loses access to a board or group stops receiving its frames even if the `member.removed` frame announcing the removal is lost (since 1.2, #1477). That frame is best-effort like every other, so the server does not rely on it alone:

- When the socket's own user is the subject of a `member.removed` frame, the server closes the socket at once. This is the fast path.
- *(1.3+)* Some writes change who inherits access without removing a membership, so there is no `member.removed` to name a user. When one of them commits, the server re-checks every open socket on the affected channels:

    - **Timing:** each socket is checked after a random delay of 0 to 2 seconds (so the checks do not all hit the database together), and before that socket is sent any frame the write publishes there.
    - **Moving a group under another parent:** re-checks the moved group's channel, its subgroups' channels and the channels of every board in that subtree.
    - **Deleting a group:** re-checks the channels of the boards that were in the deleted subtree (its group channels receive `group.deleted`).
    - **Moving a board to another group, or out of one:** re-checks that board's channel.
    - **Result:** a socket whose user kept access stays open and receives the write's frames, such as the moved group's `group.updated`; a socket whose user lost access is closed with `4003` first and does not receive them. No frame is sent to the client for the re-check itself.
    - **Which channels:** every affected channel (one whose access the write can change) that the write sends a frame to is always re-checked first. Channels whose audience the write cannot change, such as the old and new parent groups' channels for a group move's `group.updated` or the old and new groups' channels for a board move's `board.deleted` and `board.created`, are not re-checked.
    - **Cap:** past those, one write re-checks at most 500 board channels and 500 group channels in all, lowest id first. For channels past that, which get no frame from the write, the server logs a `WARNING` (`access re-check fan-out capped`) and the periodic re-check below applies.

- Before it forwards **any** frame, the server re-checks that the socket's user still has access. It uses the same rule as the handshake: `get_board_role` for a board channel, membership in the group or one of its ancestors for a group channel. A deactivated account has no access.

    The result is cached per socket for 5 seconds plus a random 0 to 2 seconds, redrawn after every check; the random part keeps a board's sockets from all re-checking at once. A busy board therefore costs at most one access query per socket per window. A `member.added` or `member.updated` frame about the socket's own user skips the cache.
- The re-check also confirms that the credential the socket connected with has not been revoked and that the password has not changed since the handshake. See [Credential revocation](#credential-revocation-since-12).
- Each keepalive ping (every 30 seconds) runs the same check first, so a socket on a quiet channel is re-checked even when no frames are published.
- The re-check also applies the same account-state checks as the REST API: an account with a pending password or username change has no access to the channel, at the handshake and on every re-check. Completing the pending change allows a later reconnect.
- If the re-check finds no access, the server closes the socket with close code `4003` and does not forward the frame that triggered the check. The client treats `4003` as final and does not reconnect.
- If the re-check itself fails while a frame is being forwarded, for example because the database is unreachable:

    - The server still does not forward the frame.
    - It logs a `WARNING` (`board access re-check failed` or `group access re-check failed`) and closes with `4503` (since 1.3; in 1.2 it tried `1011`, which Daphne cannot send in a server close), not `4003`, because the user has not been shown to lack access (since 1.2).
    - The client reconnects; the Visiban web app does so after its fixed reconnect delay (3 seconds).
    - The reconnect runs the full handshake access check, so it succeeds once the database is back if the user still has access, and is closed with `4003` if they do not.
    - The Visiban web app shows the reconnecting state meanwhile and does not need a reload.
- If the re-check fails during a keepalive ping, the socket stays open. The server logs a `WARNING` (`… re-check failed during keepalive`), sends the ping, and retries at the next ping. Nothing is forwarded on that path, and only a definitive denial closes the socket.

The same window applies to the other changes the re-check picks up. A role change that sends no `member.*` frame on the board channel (joining a group, a group role change or ownership transfer, a change to all-content access) and the deactivation of a user's account both take effect within it.

**Yes, but:** The window bounds exposure; it does not eliminate it.

- If the eviction frame is lost, frames forwarded before the window lapses can still reach the removed user, for up to about 7 seconds (5 seconds plus at most 2 seconds) after the socket's last successful check. The socket closes before the first frame past that window is forwarded.
- An idle socket gets no frames, so nothing reaches the user, and its keepalive ping runs the re-check, closing it within about 30–40 seconds (one keepalive interval plus the re-check window) even if no frame arrives.

#### Credential revocation (since 1.2)

The re-check also verifies that the credential the socket connected with is still valid (#1483). The server closes the socket with `4003` within the access re-check window after logout, password change, or credential revocation:

| Change | Cookie connection | Ticket connection |
|---|---|---|
| Logout | Closes if this session logged out. | Closes if the credential that minted the ticket logged out. |
| Password change, from any endpoint or session | Closes. | Closes, whatever minted the ticket. |
| Session revoked or expired (session row deleted) | Closes. | Closes if a session minted the ticket. |
| PAT deleted or expired | Not affected. | Closes if that PAT minted the ticket. |
| Session token deleted or reissued | Not affected. | Closes if that token minted the ticket. |

**Yes, but:**

- **Logout, cookie connection:** A logout in another browser or session does not affect it.
- **Logout, ticket connection:** The minting credential is the session, or the session token, which logout deletes.
- **Password change, cookie connection:** This includes the session that made the change: it is issued a new session key, and the open connection is tied to the old one.

When the close happens:

- On a channel with traffic, the close happens on the first frame after the re-check window.
- On a quiet channel, the keepalive ping (every 30 seconds, see [Keepalive](#keepalive)) runs the same check, so the close happens at the first ping after the window: within about 30–40 seconds (one keepalive interval plus the re-check window) even when no events are published.
- The check costs one extra indexed lookup per socket per window.

Related behavior and limits:

- **The tab that changed the password.** The Visiban web app treats `4003` as final. A browser tab that changes its own password keeps its new session, but its open board or group socket closes.

    The connection indicator shows the failed state until the page is reloaded. Other API clients should obtain a fresh credential (log in again, or mint a new ticket) and reconnect.
- **`SECRET_KEY` rotation.** Rotating `DJANGO_SECRET_KEY` without listing the old key in `SECRET_KEY_FALLBACKS` invalidates every session hash. Each open socket then closes once with `4003` at its next re-check, the same way Django logs every session out. If the old key is kept as a fallback, open sockets stay open.
- **Signed-cookie sessions.** With `SESSION_ENGINE` set to `django.contrib.sessions.backends.signed_cookies`, there is no server-side session record, so a logout cannot be detected for a connection that is already open.

    Password change, deactivation, and token revocation are still detected. The default database session engine and the cache engines detect logout. Startup emits system-check warning `accounts.W001` when the signed-cookie engine is configured.

- **Cache-only sessions.** With `SESSION_ENGINE` set to `django.contrib.sessions.backends.cache`, the re-check reads the session straight from the cache, so a cache outage is an error, not an empty session.

    - A socket whose frame-path re-check hits it closes with the reconnectable `4503`, as for a database outage, and not with the final `4003` (*1.3+*). An idle socket stays open and retries at its next ping.
    - A cache outage during the handshake itself is also refused with `1011` (*1.3+*); see [Handshake during an outage](#handshake-during-an-outage-since-13).
    - A session that is absent or expired still closes with `4003`.
    - The `cached_db` and `db` engines do not misreport a cache outage as a revoked session.

### Missed frames

**Watch out:** A transient publish failure does **not** close the socket, so a connected client gets no signal that it missed a frame and its view stays stale until its next resync. In the Visiban web app, the next resync is one of the following: the browser tab regaining focus, an event that triggers a refetch, or **Refresh board** in the connection popover. On the group page, it is the next socket reconnect.

**How it works:** *(1.3+)* The group page also re-reads once when its socket first opens more than 1 second after the page loaded (a slow handshake, or a first connection attempt that failed and was retried), or opens before the page's initial load has been applied.

- Since 1.3 it re-reads the group, its subgroups, its members and its boards, and the subgroup boards while shown; before that only the boards list.
- A socket that opens sooner than 1 second after the load does not re-read, so a frame committed inside that shorter gap is missed until the next reconnect.

Only the most recently started boards read is applied, so a slower earlier read cannot overwrite it; a read that fails does not count and does not restore an older, superseded answer either, so the initial load's list is kept, with the frames recorded since the first re-read started applied on top (since 1.3, #2150).

*(1.3+)* A group-channel frame applied while a boards re-read is in flight is applied again on top of its answer, in the order it arrived, so the re-read cannot undo it: a board deleted meanwhile stays gone even when the answer still lists it, a board created meanwhile stays even when the answer lacks it, and an update or star change is kept.

Before 1.3 the re-read replaced the whole list, so a `board.deleted` brought the row back with no later frame to remove it, a `board.created` was dropped, and a `board.updated` was reverted until the next frame for that board. This is the rule the first-connect item below gives API clients: apply the frames that arrived meanwhile on top of the response, in order, idempotently.

How to resync:

- **API clients** can replay board events from the durable [change feed](events.md). Call `GET /api/v1/boards/{id}/events/?after=<feed cursor>` with the last row `id` your last feed read returned (equal to `next_cursor` when a page has one; after an empty page, keep the `after` you sent), never a frame's `event_id`, and skip ids you have already applied: frames can arrive out of `event_id` order, so the last frame's `event_id` can be past an event that was still committing ([#2159](https://gitlab.com/visiban/visiban/-/issues/2159)).
- **On first connect**, the same gap exists between your initial `GET /api/v1/boards/{id}/full/` and the socket's handshake. The server adds a connection to the board's broadcast group only during the handshake, so a change committed after the snapshot was read and before the handshake completes is in neither the snapshot nor the stream.

    - **With a cursor (since 1.3):** close the gap with the snapshot's `event_cursor`. Once the socket is open, read `GET /api/v1/boards/{id}/events/?after=<event_cursor>` and apply the rows and any frames that arrived meanwhile in `event_id` order, each once (see [the change feed](events.md#how-the-two-surfaces-fit-together) for `null` and `0`).
    - **Without a cursor (a server before 1.3):** open the socket first and fetch `/full/` after it opens. Buffer the frames that arrive before the `/full/` response, then apply them on top of the snapshot in order, idempotently, since some of them may already be reflected in it (the same rule the [change feed](events.md#how-the-two-surfaces-fit-together) gives for a re-fetch). A frame applied as it arrives would be reverted by a snapshot read before that frame was committed.
    - **Alternative:** re-fetch `/full/` once after the socket opens, which has the same exposure for frames that arrive during that re-fetch.

    If you apply frames while a re-fetch is in flight, as the Visiban web app does (it replays these frames since 1.3):

    - **Cards:** keep the cards those frames touched when the response lands. The higher `version` wins (an equal one takes the response), and a card a frame created, restored, deleted or archived keeps that state.
    - **Everything else:** apply every other frame that arrived meanwhile (columns, swimlanes, labels, members, custom field definitions, board fields) again on top of the response, in order, as above: they carry no `version` to compare.
    - **Deleted containers:** this matters most for `column.deleted` and `swimlane.deleted`. The server sends no frame for the cards such a delete removes, so a response read before the delete still lists the column and its cards, and no later frame removes them. Remove the cards the response places in that column or swimlane, not the ones your own state had there, since your state may be what the re-fetch is correcting.
    - **Whole lists:** apply a frame that carries a whole list (`column.reordered`, `swimlane.reordered`, `custom_field.reordered`, `swimlane_custom_field.reordered`) as the changes it makes rather than as a replacement, so it cannot drop an item the response holds. `swimlane_custom_field.bulk_updated` lists only the rows it changed, so it is a replace by `id` already.

- **The Visiban web app**, on the first open of a board's socket (since 1.3), reads the change feed once from the snapshot's `event_cursor` and applies the rows through the same handler as live frames. Frames that arrive during that read are held, then applied with the rows in `event_id` order, each once.

    It re-fetches `/full/` instead when:

    - the cursor is `null`;
    - the feed answers `410` or an error;
    - the read takes more than 5 seconds;
    - there are more than 99 events;
    - or the page is still `held_back` after one retry.

    With a server that sends no `event_cursor` it keeps the older rule: re-fetch when the socket opened more than 1 second after the board loaded. See [ADR 0034](../adr/0034-full-event-cursor.md).
- **Frames with no feed row are not replayed.** A frame that carries no `event_id`, such as `webhook.changed` or a `card.parent_changed` with `siblings: true`, is sent once and never stored, so one sent before your socket joined is missed. Re-read the resource it points to when you open the view that shows it.
- **The Visiban web app** does not read the change feed after that first open. The board view re-fetches full board state (`GET /api/v1/boards/{id}/full/`) in these cases:
    - When its socket reconnects. This happens immediately, without the 30-second throttle. If a drag is in progress, the refetch waits until the drag ends.
    - When its socket first opens and the change-feed replay described above cannot be proved complete.
    - When the tab regains focus, at most once every 30 seconds.
    - After an event that triggers a refetch.
    - When you choose **Refresh board** in the connection popover.
- A group re-read that fails leaves the page as it was, except on `403` or `404`: if the group was deleted or access lost, the web app shows "This group isn't available" (since 1.3). A `403` or `404` from the subgroups, members or boards list is first confirmed against the group itself.
- **Group-channel frames** have no feed row, so group clients re-fetch the group's boards list.

    - **When the web app does it:** its group page re-fetches when its socket reconnects, and (since 1.3) when its socket first opens more than 1 second after the page loaded or before the initial load has been applied. A first open within that 1 second does not re-read, so a change committed in that shorter gap is missed until the next reconnect.
    - **What it re-reads (since 1.3):** the group, its subgroups, its members, its boards and, while they are shown, the subgroup boards. The same apply-on-top rule covers each: `group.deleted` for a subgroup removes the row the response still lists, and the most recently started read of each resource wins.
    - **Your client:** a group client that applies frames while its re-fetch is in flight should apply them again on top of the response, in order. `board.created` adds the row only when the response lacks it, `board.updated` patches the row only when the response lists it, `board.deleted` removes the row the response still lists, and `board.star_changed` for your own user sets `is_starred` on the row the response lists. The web app does this since 1.3.

---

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
      // is sent for them; see "Deleting a container deletes its cards")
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
    // was lost or the credential was revoked (see "Access re-check and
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
