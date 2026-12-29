# WebSocket delivery guarantees

Access re-checks, eviction, credential revocation and recovering missed frames.

**Why it matters:** a socket can be closed mid-stream and frames can be missed, so a client needs to recover.

## Delivery guarantees

WebSocket events are registered with `transaction.on_commit()` inside a database transaction, so:

- Events are **never broadcast for rolled-back transactions**: a write that fails and rolls back fires no event.
- Events fire **after** the transaction commits, so the data is visible to any later REST read by the time the event reaches clients.
- The publish is **best-effort** (since 1.2). If the channel layer (Valkey) is unreachable when the event fires, the frame is dropped and the backend logs a `WARNING` (`board broadcast dropped` or `group broadcast dropped`, with the board or group id, event name, and exception class).

    The write still returns its normal success status, because the change is already committed.

**Watch out:** Nothing orders socket frames against REST responses: the response to your own `PATCH` can arrive after a frame for a later change to the same card. To keep the newest copy, compare the card's `version` and discard a copy whose `version` is lower than the one you hold.

Keep a copy with an equal `version`. These update a card's counters without incrementing `version`: comment, attachment, link, checklist and relation changes, and an archive or restore through the REST API or MCP.

Every other change to a card made through the REST API or MCP, and every Django admin save of a card (since 1.3, including one that only archives or restores it), increments it, so `version` orders those changes against each other.

Operator maintenance outside those surfaces, such as the `clear_viewer_assignees` management command or the assignee cleared when a user account is deleted, does not increment it (since 1.3 the command still sends `card.updated` for each card it changes).

The Visiban web app applies this rule to single-card frames and responses, and to cards that change while a full board refresh is in flight (since 1.3); see [Concurrent edits](../architecture/overview.md#concurrent-edits).

The socket itself has no at-least-once delivery guarantee. A frame sent while a client is disconnected, or dropped during a channel-layer outage, is never re-sent over the socket.

### Access re-check and eviction

A user who loses access to a board or group stops receiving its frames even if the `member.removed` frame announcing the removal is lost (since 1.2). That frame is best-effort like every other, so the server does not rely on it alone:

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
    - It logs a `WARNING` (`board access re-check failed` or `group access re-check failed`) and closes with `4503` (since 1.3), not `4003`, because the user has not been shown to lack access (since 1.2).
    - The client reconnects; the Visiban web app does so after its fixed reconnect delay (3 seconds).
    - The reconnect runs the full handshake access check, so it succeeds once the database is back if the user still has access, and is closed with `4003` if they do not.
    - The Visiban web app shows the reconnecting state meanwhile and does not need a reload.
- If the re-check fails during a keepalive ping, the socket stays open. The server logs a `WARNING` (`… re-check failed during keepalive`), sends the ping, and retries at the next ping. Nothing is forwarded on that path, and only a definitive denial closes the socket.

The same window applies to the other changes the re-check picks up. A role change that sends no `member.*` frame on the board channel (joining a group, a group role change or ownership transfer, a change to all-content access) and the deactivation of a user's account both take effect within it.

**Yes, but:** The window bounds exposure; it does not eliminate it.

- If the eviction frame is lost, frames forwarded before the window lapses can still reach the removed user, for up to about 7 seconds (5 seconds plus at most 2 seconds) after the socket's last successful check. The socket closes before the first frame past that window is forwarded.
- An idle socket gets no frames, so nothing reaches the user, and its keepalive ping runs the re-check, closing it within about 30–40 seconds (one keepalive interval plus the re-check window) even if no frame arrives.

#### Credential revocation (since 1.2)

The re-check also verifies that the credential the socket connected with is still valid. The server closes the socket with `4003` within the access re-check window after logout, password change, or credential revocation:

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
- On a quiet channel, the keepalive ping (every 30 seconds, see [Keepalive](websocket-events-boards.md#keepalive)) runs the same check, so the close happens at the first ping after the window: within about 30–40 seconds (one keepalive interval plus the re-check window) even when no events are published.
- The check costs one extra indexed lookup per socket per window.

Related behavior and limits:

- **The tab that changed the password.** The Visiban web app treats `4003` as final. A browser tab that changes its own password keeps its new session, but its open board or group socket closes.

    The connection indicator shows the failed state until the page is reloaded. Other API clients should obtain a fresh credential (log in again, or mint a new ticket) and reconnect.
- **`SECRET_KEY` rotation.** Rotating `DJANGO_SECRET_KEY` without listing the old key in `SECRET_KEY_FALLBACKS` invalidates every session hash. Each open socket then closes once with `4003` at its next re-check, the same way Django logs every session out. If the old key is kept as a fallback, open sockets stay open.
- **Signed-cookie sessions.** With `SESSION_ENGINE` set to `django.contrib.sessions.backends.signed_cookies`, there is no server-side session record, so a logout cannot be detected for a connection that is already open.

    Password change, deactivation, and token revocation are still detected. The default database session engine and the cache engines detect logout. Startup emits system-check warning `accounts.W001` when the signed-cookie engine is configured.

- **Cache-only sessions.** With `SESSION_ENGINE` set to `django.contrib.sessions.backends.cache`, the re-check reads the session straight from the cache, so a cache outage is an error, not an empty session.

    - A socket whose frame-path re-check hits it closes with the reconnectable `4503`, as for a database outage, and not with the final `4003` (*1.3+*). An idle socket stays open and retries at its next ping.
    - A cache outage during the handshake itself is also refused with `1011` (*1.3+*); see [Handshake during an outage](websocket-connecting.md#handshake-during-an-outage-since-13).
    - A session that is absent or expired still closes with `4003`.
    - The `cached_db` and `db` engines do not misreport a cache outage as a revoked session.

### Missed frames

**Watch out:** A transient publish failure does **not** close the socket, so a connected client gets no signal that it missed a frame and its view stays stale until its next resync. In the Visiban web app, the next resync is one of the following: the browser tab regaining focus, an event that triggers a refetch, or **Refresh board** in the connection popover. On the group page, it is the next socket reconnect.

*(1.3+)* The group page also re-reads once when its socket first opens more than 1 second after the page loaded (a slow handshake, or a first connection attempt that failed and was retried), or opens before the page's initial load has been applied.

- Since 1.3 it re-reads the group, its subgroups, its members and its boards, and the subgroup boards while shown; before that only the boards list.
- A socket that opens sooner than 1 second after the load does not re-read, so a frame committed inside that shorter gap is missed until the next reconnect.

Only the most recently started boards read is applied, so a slower earlier read cannot overwrite it. A read that fails does not count and does not restore an older, superseded answer either, so the initial load's list is kept, with the frames recorded since the first re-read started applied on top (since 1.3).

*(1.3+)* A group-channel frame applied while a boards re-read is in flight is applied again on top of its answer, in the order it arrived, so the re-read cannot undo it: a board deleted meanwhile stays gone even when the answer still lists it, a board created meanwhile stays even when the answer lacks it, and an update or star change is kept.

This is the rule the first-connect item below gives API clients: apply the frames that arrived meanwhile on top of the response, in order, idempotently.

How to resync:

- **API clients** can replay board events from the durable [change feed](events.md). Call `GET /api/v1/boards/{id}/events/?after=<feed cursor>` with the last row `id` your last feed read returned (equal to `next_cursor` when a page has one; after an empty page, keep the `after` you sent), never a frame's `event_id`: frames can arrive out of `event_id` order, so the last frame's `event_id` can be past an event that was still committing. Skip ids you have already applied.
- **On first connect**, the same gap exists between your initial `GET /api/v1/boards/{id}/full/` and the socket's handshake. The server adds a connection to the board's broadcast group only during the handshake, so a change committed after the snapshot was read and before the handshake completes is in neither the snapshot nor the stream.

    - **With a cursor (since 1.3):** close the gap with the snapshot's `event_cursor`. Once the socket is open, read `GET /api/v1/boards/{id}/events/?after=<event_cursor>` and apply the rows and any frames that arrived meanwhile in `event_id` order, each once (see [the change feed](events.md#how-the-two-surfaces-fit-together) for `null` and `0`).
    - **Without a cursor (a server before 1.3):** open the socket first and fetch `/full/` after it opens. Buffer the frames that arrive before the `/full/` response, then apply them on top of the snapshot in order, idempotently, since some of them may already be reflected in it (the same rule the [change feed](events.md#how-the-two-surfaces-fit-together) gives for a re-fetch). A frame applied as it arrives would be reverted by a snapshot read before that frame was committed.
    - **Alternative:** re-fetch `/full/` once after the socket opens, which has the same exposure for frames that arrive during that re-fetch.

    If you apply frames while a re-fetch is in flight, as the Visiban web app does (it replays these frames since 1.3):

    - **Cards:** keep the cards those frames touched when the response lands. The higher `version` wins (an equal one takes the response), and a card a frame created, restored, deleted or archived keeps that state.
    - **Everything else:** apply every other frame that arrived meanwhile (columns, swimlanes, labels, members, custom field definitions, board fields) again on top of the response, in order, as above: they carry no `version` to compare.
    - **Deleted containers:** this matters most for `column.deleted` and `swimlane.deleted`. The server sends no frame for the cards such a delete removes, so a response read before the delete still lists the column and its cards, and no later frame removes them. Remove the cards the response places in that column or swimlane, not the ones your own state had there, since your state may be what the re-fetch is correcting.
    - **Whole lists:** apply a frame that carries a whole list (`column.reordered`, `swimlane.reordered`, `custom_field.reordered`, `swimlane_custom_field.reordered`) as the changes it makes rather than as a replacement, so it cannot drop an item the response holds. `swimlane_custom_field.bulk_updated` lists only the rows it changed, so it is a replace by `id` already.

- **The Visiban web app**, on the first open of a board's socket (since 1.3), reads the change feed once from the snapshot's `event_cursor` and applies the rows through the same handler as live frames. Frames that arrive during that read are held, then applied with the rows in `event_id` order, each once. It then drops any card whose column or swimlane is not on the board: its `column.deleted` or `swimlane.deleted` can be about a column the snapshot no longer had.

    It re-fetches `/full/` instead when:

    - the cursor is `null`;
    - the feed answers `410` or an error;
    - the read takes more than 5 seconds;
    - there are more than 99 events;
    - or the page is still `held_back` after one retry.

    With a server that sends no `event_cursor` it keeps the older rule: re-fetch when the socket opened more than 1 second after the board loaded. See [ADR 0034](../adr/0034-full-event-cursor.md).
- **Frames with no feed row are not replayed.** A frame that carries no `event_id`, such as `webhook.changed`, `card.extension_changed` or a `card.parent_changed` with `siblings: true`, is sent once and never stored, so one sent before your socket joined is missed. Re-read the resource it points to when you open the view that shows it.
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
