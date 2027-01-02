# Connect and authenticate a WebSocket

Open the board channel, trade a credential for a one-time ticket, and read the message envelope.

**Why it matters:** a refused handshake can open before it closes, so read the close code rather than trusting `open`.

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

**Watch out:** When a handshake carries an `Origin` header (browsers always send one), the whole origin (scheme, host and port) must be one of these. A handshake from any other origin is refused before authentication, whether it uses the session cookie or a ticket. Clients that send no `Origin` header (CLI, native, and agent clients using a ticket) are not affected.

- **A configured origin:** an entry in `CORS_ALLOWED_ORIGINS` or `CSRF_TRUSTED_ORIGINS`.
- **The server's own origin:** the scheme and `Host` header the handshake arrives with, as for HTTP requests. The `Host` must be one `ALLOWED_HOSTS` accepts. An `https` origin with the same host and port also matches when the handshake reaches the server as plain HTTP, as behind a proxy that ends TLS.

*Changed in 1.3:* being listed in `ALLOWED_HOSTS` no longer accepts an origin on another port, or an `http` origin for an `https` server. The server takes its own port from the `Host` header, so this holds when the proxy passes the port there.

**Behind a proxy:** forward `Host` with its port (nginx: `$http_host`) and set `X-Forwarded-Proto` on `/ws/` as on `/api/`. The bundled nginx and Helm chart do this, leaving out ports 80 and 443. A Compose nginx config rendered before 1.3 forwards `Host` without the port until you re-run `./init-prod.sh` and recreate `nginx`. The server reads a missing port as the default port, so if any proxy in the path drops or changes it and you serve on a port other than 80 or 443, list the public origin with its port.

An `Origin` that includes credentials, a path, a query, or a fragment, or more than one `Origin` header, is refused.

`manage.py check` and `check --deploy` emit system-check warning `accounts.W002` when `DEBUG` is off, `ALLOWED_HOSTS` contains `*` or a leading-dot entry, no non-loopback origin is listed in `CORS_ALLOWED_ORIGINS` or `CSRF_TRUSTED_ORIGINS`, and no exact public host is listed in `ALLOWED_HOSTS`. Listing a public origin clears it. To accept the configuration deliberately, add `"accounts.W002"` to `SILENCED_SYSTEM_CHECKS` (set the `SILENCED_SYSTEM_CHECKS=accounts.W002` environment variable; Helm: `backend.settings.silencedSystemChecks`).

The server checks board membership before completing the handshake, regardless of which method authenticated the connection. The connection is closed with one of two application-defined codes if either check fails.

The table also lists two retryable codes for a check that cannot complete:

- Since 1.3, an open connection whose access re-check cannot complete is closed with `4503`.
- Since 1.3, a handshake whose authentication or access check cannot complete is refused with `1011`.

Since 1.3 a handshake `4001` or `4003` reaches the client as that close code, while a handshake `1011` still reaches it as a refused upgrade; see [How a refused handshake reaches the client](#how-a-refused-handshake-reaches-the-client).

| Close code | Meaning |
|---|---|
| `4001` | Unauthenticated — no valid session cookie, and no valid ticket. |
| `4003` | Unauthorized — the user is authenticated but is not a member of this board. |
| `4503` | Server error, retry (since 1.3) — the server could not complete the mid-stream access re-check. |
| `1011` | Internal error (standard code) — also retryable: handle it exactly like `4503`. |

Limits and exceptions:

- **`4001`:** The client must log in (or obtain a fresh ticket) before reconnecting.
- **`4003`:**
    - Re-login will not help for a non-member.
    - The same account-state checks as REST and MCP apply. An account with a pending password or username change is also closed with `4003`, at connect and on the access re-check, and once the pending change is completed a later reconnect can succeed.
    - An account deactivated while a connection is open is closed with `4003` at the next access re-check. A reconnect attempt by an inactive account is refused at authentication with `4001`.
    - Since 1.2, `4003` can also arrive **mid-stream** on an open connection, when the user loses access or when the credential it connected with is revoked (logout, password change, revoked session or token). See [Access re-check and eviction](websocket-delivery.md#access-re-check-and-eviction).
    - With database-backed sessions (the default) and cache-only sessions (since 1.3), `4003` means the server completed the check and found no access. A server-side failure during the check closes with `4503` instead.
- **`4503`:**
    - An example cause is a database outage. The frame that triggered the check is not delivered. This is not a loss of access: reconnect.
    - The Visiban web app reconnects after its fixed reconnect delay (3 seconds). Until the server recovers the reconnect handshake can fail too, so keep retrying.
    - The code follows the same pattern as `4001` and `4003` (4000 plus the HTTP status, here `503`, which the REST API answers a backend outage with).
- **`1011`:**
    - The bundled server (Daphne) sends it when the server fails unexpectedly after the handshake, and a proxy may send it too.
    - Since 1.3 a failed mid-stream access re-check closes with `4503` instead.
    - Since 1.3, `1011` is also the code for a handshake whose authentication or access check could not complete; see [Handshake during an outage](#handshake-during-an-outage-since-13).

Standard WebSocket close codes (`1000` normal, `1001` going away, `1006` abnormal) may also be observed for transport-level disconnects.

#### How a refused handshake reaches the client

Since 1.3 the server refuses a handshake with `4001` or `4003` by completing the upgrade and then closing the connection at once with that code, so **the close code reaches the client**. Nothing is sent between the two: no event, no keepalive ping, and the connection never joins the board or group channel.

**Watch out:** A client's `open` handler can still run just before its `close` handler (a browser fires both), so don't treat `open` as proof of access. In the Visiban web app this means a refused board or group page can show **Live** for an instant before **Offline**, and the open can trigger the page's usual resync: one extra REST request, answered under the same access rule as the handshake.

A `1011` refusal at the handshake ([Handshake during an outage](#handshake-during-an-outage-since-13)) and an [`Origin`](#connecting) refusal are still sent before the upgrade completes. The ASGI specification has the server answer a close before accept with HTTP `403`, and the bundled server (Daphne) does so whatever the code.

So those reach a client as a refused upgrade: browsers report a failed connection with close code `1006`, and other WebSocket libraries report an HTTP `403` handshake failure. A `1011` can't be sent after the upgrade instead: Daphne refuses it in a server close, which is also why an open connection's failed access re-check closes with `4503`.

What a client sees:

| When | What the client receives |
|---|---|
| Handshake refused with `4001` or `4003` (since 1.3) | The connection opens, then closes at once with the code. |
| Handshake refused with `1011`, or because its `Origin` isn't allowed | HTTP `403` on the upgrade. |
| Handshake fails with an unexpected server error | HTTP `500` on the upgrade. |
| Open connection closed with `4003`, `4503` (since 1.3) or `1000` | The close code, as sent. |
| Open connection closed by an unexpected server error | `1011`, sent by Daphne's error handler. |

Limits and exceptions:

- **Refused with `4001` or `4003`:** No message arrives in between.
- **Refused with `1011` or for `Origin`:** A browser reports close code `1006`. A `1011` is temporary, so retry with a fresh ticket for every attempt; an `Origin` refusal needs a configuration change.
- **Unexpected server error at the handshake:** This does not include a database, cache or channel-layer outage, which is a `1011` refusal (see [Handshake during an outage](#handshake-during-an-outage-since-13)). A browser reports close code `1006`. Retry.
- **Unexpected server error on an open connection:** The error handler also logs the error. Since 1.3 a failed access re-check closes with `4503` instead and logs only a `WARNING`.

The Visiban web app handles a `4001` or `4003` the same way at the handshake and on an open connection: it stops retrying and the indicator shows **Offline**. A `4001` signs you out; a `4003` checks your session first and signs you out only if it has ended.

It treats a `4503` or `1011` close, and a failed upgrade (a `1011` refusal, an HTTP `500`), like any unexpected close. It keeps reconnecting every 3 seconds, the indicator shows **Reconnecting…** (**Offline** in amber on a board), and you stay signed in. The retries also stop when the server closes the connection with `1000` twice in a row with no message delivered in between (see [Connection status](../features/realtime.md#connection-status)).

#### Handshake during an outage (since 1.3)

A handshake whose authentication or access check cannot complete because a server-side store (the database or the cache) failed is refused with `1011`, never with `4001` or `4003`, and the connection is never admitted. `4001` still means the credential itself was checked and is not valid, and `4003` that the access check completed and found no access. The cases are:

| Handshake | Failure | Result |
|---|---|---|
| Session cookie, with `SESSION_ENGINE` set to `django.contrib.sessions.backends.cache` | The cache holding the session is unavailable | `1011`. Reconnect; the session is still valid once the cache recovers. |
| Session cookie, any session engine | The session is absent or expired (the cache, if any, is healthy), or it no longer matches the account's password | `4001`. |
| Ticket | The ticket cache, the database, or the cache-only session backend that holds the minting session fails while the ticket is redeemed | `1011`. |
| Ticket | The ticket is expired, already spent, or tampered with, or its minting credential is revoked | `4001`. |
| Session cookie, with `SESSION_ENGINE` set to `django.contrib.sessions.backends.cached_db` | The cache is unavailable (the session lookup falls back to the database, then writing the session back to the cache fails) | `1011`. |
| Session cookie, with the `db` session engine (the default) | The database is unavailable | `1011`. |
| Any | The board or group membership lookup fails because the database is unavailable, whichever way the connection was authenticated | `1011`. This also covers consumers an extension registers on the WebSocket router. |
| Any | Joining the board or group channel fails because the channel layer (Redis or Valkey) is unavailable | `1011`. |

**Yes, but:**

- **Ticket, `1011`:** If the ticket was already claimed when the failure happened, it stays spent: get a new ticket for the retry, as for every connection attempt.

The `1011` refusals in this table reach a client as a refused upgrade (HTTP `403`) through the bundled server, while the `4001` rows arrive as `4001`; see [How a refused handshake reaches the client](#how-a-refused-handshake-reaches-the-client). The `1011` is still the server's answer, and it keeps an outage from being recorded as a failed authentication.

Each of these refusals logs a `WARNING` that names at most the error class (for example `websocket handshake could not complete: error=OperationalError`), never the error message, which can include a database, cache or channel-layer host. An error that isn't a database, cache or channel-layer connection failure (a bug, for example) still fails the upgrade with HTTP `500`, and the connection is not admitted.

REST requests made with the session cookie during the same cache-only session outage, to any endpoint that authenticates with or reads the session, answer a retryable `503` with `code: "session_unavailable"` and keep the session cookie, so the web app keeps the user signed in and retries (*1.3+*); see [Session unavailable (503)](index.md#session-unavailable-503).

---

## Ticket authentication (since 1.2)

Session and CSRF cookies are `SameSite=Lax`, so the cookie is not sent on a WebSocket upgrade initiated from another origin. Native, CLI, and agent clients have no cookie jar at all. Those clients authenticate with a **ticket**: a short-lived, single-use credential obtained over REST and spent on the handshake.

**Watch out:** A ticket **authenticates only**. Board and group membership is still resolved on every connection, so a ticket for a non-member is closed with `4003` exactly as a session connection would be (see [How a refused handshake reaches the client](#how-a-refused-handshake-reaches-the-client)).

### 1. Obtain a ticket

Call [`POST /api/v1/auth/ws-ticket/`](authentication.md#post-apiv1authws-ticket) with any supported REST credential — a PAT, a session token, or a session cookie. A scoped PAT must hold both the `read` and `write` scopes to mint a ticket (**changed in 1.3**); see [Authentication → ws-ticket](authentication.md#post-apiv1authws-ticket).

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
| Bound to its credential | A ticket is bound to the credential it was obtained with. |

**Yes, but:**

- **Single use:** A replay is closed with `4001`.
- **Short lived:** Request it immediately before connecting, not at app startup.
- **Not board-scoped:** Authorization is still enforced per connection.
- **Rate limited:** Back off on `429` rather than retrying in a tight loop.
- **Bound to its credential:** If that credential is revoked before the ticket is spent (logout, PAT deleted or expired, session token deleted), the handshake is closed with `4001`. After the handshake, the socket stays bound to it. See [Credential revocation](websocket-delivery.md#credential-revocation-since-12).

!!! warning "Do not put a Personal Access Token in the WebSocket URL"
    Query strings are recorded in reverse-proxy access logs and proxy history. A PAT placed there is a long-lived credential leak with no time limit.

    A ticket is single-use and expires in 30 seconds, which bounds the exposure but does not remove it. Anything able to read the access log and redeem the ticket before your client's own upgrade arrives would win the race and connect as you, once.

    Single use at least makes that visible rather than silent, since your own connection is then refused (a `4001`, which your client receives as a refused upgrade).

    If you terminate TLS at a proxy you control, drop the query string from the access-log format for the `/ws/` location to close this off entirely.

---

## Message format

All server-to-client messages use the same envelope:

```json
{ "event": "<event_type>", "data": {}, "event_id": 84213 }
```

`event` is a dotted string identifying the event type. `data` is event-specific — see the table below.

`event_id` (since 1.2) is the id of this event's row in the board [change feed](events.md). It is **additive** — `event` and `data` are unchanged — and is **omitted entirely**, never sent as `null`, on the few frames that are broadcast without a feed row (the group channel's frames, and `ping`).

**Watch out:** Use it to order and de-duplicate frames, not as a resume point. Frames from two concurrent writes can arrive in either `event_id` order, so an event with a lower id than your last frame can still be committing when the socket drops, and `after=<last frame event_id>` could skip it.

After a reconnect, resync with `GET /api/v1/boards/<id>/events/?after=<feed cursor>`, where the cursor is the last row `id` your last feed read returned, equal to `next_cursor` when a page has one (after an empty page, keep the `after` you sent; the feed never hands out a cursor past an event still committing). Skip ids you have already applied.

A client's first cursor comes from paging the feed to the end and discarding the rows before it fetches `/full/`; see [How the two surfaces fit together](events.md#how-the-two-surfaces-fit-together). Frames carry no horizon-safe cursor by design. See [Event coverage](events.md#event-coverage).

Clients should ignore unknown event types to remain forward-compatible with new events added in future releases.
