# Add a WebSocket event without breaking the contract
<a id="websocket-event-contract"></a>

Add a board-channel or group-channel event name freely. Renaming or removing one, or removing a field from a payload, needs a major version bump.

**Why it matters:** Visiban's `{event, data}` WebSocket envelope is a public API contract from 1.0, and the `ws-event-reachability` CI job fails when a name is missing from any of the three places below.

**The big picture:** Every event name lives in three places:

| Place | Where |
|---|---|
| **Emitted** | a constant in `backend/boards/broadcast.py` or `backend/groups/broadcast.py`, drawn on by a `broadcast_*_event()` / `record_board_event()` call site |
| **Documented** | a table row in a `docs/api/websocket-events-*.md` page or [`websocket-group-channel.md`](../api/websocket-group-channel.md) (indexed from [WebSockets](../api/websockets.md)) |
| **Handled** | an `event.event === "<name>"` branch in `BoardView.tsx` / `GroupDetail.tsx` (or the matching socket hook) |

The `ws-event-reachability` CI job reconciles all three and fails when a name is missing from any of them. A name present in only two of the three looks complete from every angle you would normally check, which is why a machine has to check it.

## Naming rule

Name an event `<subject>.<past-tense verb>`: the subject is snake_case
(`invite_link`, `custom_field`), a nested subject adds a dot segment
(`group.label.created`), and the verb says what already happened (`created`,
`updated`, `deleted`, `revoked`, `removed`).

`member.removed` and `invite_link.revoked` follow it. Two kinds of name do not:
`board.star_changed` and `group.star_changed` use a compound verb segment
(`star_changed`) rather than a single past-tense verb, and `ping` is a bare
keepalive.

Don't copy these into new names, and don't rename them (a rename is a breaking
change).

`maintenance_mode.enabled` is not a WebSocket event at all: it is an admin
audit-log action name that happens to share the `<subject>.<verb>` shape.

## Adding an event

1. **Declare it.** Add a constant to the registry for the channel it rides, and add that constant to `BOARD_CHANNEL_EVENTS` or `GROUP_CHANNEL_EVENTS`.

    ```python
    # backend/boards/broadcast.py
    EVT_CARD_PINNED = "card.pinned"

    BOARD_CHANNEL_EVENTS: frozenset[str] = frozenset({
        ...,
        EVT_CARD_PINNED,
    })
    ```

2. **Emit it** through the constant, never a literal:

    ```python
    _broadcast.record_board_event(board_id, _broadcast.EVT_CARD_PINNED, payload,
                                 actor_id=request.user.id)
    ```

    A bare string at an emit site fails the gate. The registry has to be the authoritative list, and a literal is invisible to it, including the ones a grep would miss, like `EVT_MEMBER_ADDED if created else EVT_MEMBER_UPDATED`.

3. **Document it.** Add a row to the right channel's table, in the matching `docs/api/websocket-events-*.md` page or `docs/api/websocket-group-channel.md`, with the real `data` shape.

4. **Handle it** in the frontend, or exempt it with a reason (see below).

5. **Decide who may receive it.** Every board-channel frame goes to every subscriber and its feed row to every reader, unless the event is in one of the recipient sets in `backend/boards/permissions.py`:

    - `PER_USER_EVENTS`: one user's own state (stars, saved filters), sent only to the user in `data.user_id`.
    - `ADMIN_ONLY_EVENTS` (since 1.3): admin-only state, sent only to board `admin` and `site_admin` recipients. `share_link.updated` is the first such event.
    - `ROLE_GATED_EVENTS` (since 1.3, #2452): sent only to subscribers at or above the `audience_min_role` the emitter passes to `broadcast_board_event`, and to nobody when it is absent. Broadcast only: neither the change feed nor webhooks can judge that role, so never pass such an event to `record_board_event`. `card.extension_changed` is the first.

    The consumer and the change-feed view both read these sets, so adding a name to one covers both surfaces. Keep an admin-only payload's keys out of `ADMIN_ONLY_BOARD_FIELDS`, because those keys are stripped from every payload. See [security invariants Rule 8](security-invariants-reads.md#rule-8-per-recipient-event-fields-are-gated-on-every-broadcast-and-replay-surface).

## Exempting an event with no frontend handler

Some events are legitimately not acted on by this frontend. For example, a board-channel `board.created` can only reach a client already subscribed to a board that didn't exist a moment earlier. Record it in `INTENTIONALLY_UNHANDLED_BOARD_EVENTS` (or the group equivalent) **with the reason**:

```python
INTENTIONALLY_UNHANDLED_BOARD_EVENTS: dict[str, str] = {
    EVT_BOARD_CREATED: "no client can be subscribed to a board that did not exist ...",
}
```

- **The reason is required:** without it the gate can't tell a considered omission from a forgotten one, and the exemption becomes a rubber stamp.
- **Stale exemptions fail:** an exemption for an event that now *has* a handler fails too. Remove stale exemptions.

## Retiring an event

Never delete a documented name outright. Move it from the channel frozenset to `DEPRECATED_BOARD_EVENTS` / `DEPRECATED_GROUP_EVENTS`, mapping the wire name to the release it was deprecated in, and **keep the docs row**. The deprecation notice has to stand for at least one minor release before the name can go.

The gate enforces both halves: a deprecated name that's still emitted fails, and so does one whose docs row was removed early.

## Running the gate locally

```bash
python scripts/check-ws-event-reachability.py            # reconcile this checkout
python scripts/check-ws-event-reachability.py --self-test  # prove the detectors still fire
bash scripts/tests/check-ws-event-reachability.test.sh     # CLI surface + exit codes
```

Exit codes: `0` everything reconciles, `1` findings, `2` the checker couldn't run (a missing file, an unparseable registry, or a `docs/api/websocket*.md` page that holds event rows but is in no `ChannelSpec`'s `docs`). It fails closed on purpose: "I could not look" must never read as "I looked and it was fine".

CI runs `--self-test` immediately before the real invocation, on the same image. A bespoke gate whose detectors have silently stopped detecting is worse than no gate, because the green tick still reads as a verdict.

## Eviction must not depend on a frame

Every publish is best-effort (#1462). A lost *data* frame is recoverable, because the client resyncs or replays the change feed. A lost frame that the **consumer** acts on isn't, because no client-side resync runs consumer code.

`member.removed` is that kind of frame: it closes the removed user's own socket. So it's only the fast path for eviction:

- `BoardConsumer` and `GroupConsumer` also re-check access before they forward any frame (`_access_close_code`, cached per socket for `ACCESS_RECHECK_SECONDS` plus up to `ACCESS_RECHECK_JITTER_SECONDS` of jitter, so about 7 s at most).
- They use the same predicate as `connect()`, and they close with `4003` when access is gone (#1477).
- A check that raises fails closed too: the frame is dropped and the socket
  closes with `4503` (`CLOSE_ACCESS_CHECK_FAILED`), which clients reconnect on.

    It was `1011` until #2142: Daphne passes a server close through autobahn,
    which accepts only `1000` and `3000`-`4999`, so `close(code=1011)` raised in
    the consumer, Daphne sent its own `1011` and logged an ERROR, and
    `disconnect()` never ran. Clients keep treating `1011` as retryable, since
    Daphne still sends it on an unexpected error.

    Any code a consumer sends after accept must be `1000` or `3000`-`4999`;
    `boards/tests/test_ws_frame_path_close.py` checks every `close(code=...)`
    call in the `boards` and `groups` consumers, and enterprise consumers must
    keep to the same rule. With database-backed sessions (the default), `4003`
    therefore means a definitive denial (#2003).
- **Cache-only sessions** (since 1.3, #2014): the re-check reads the session
  straight from the cache, so a cache outage on an open socket also closes with
  `4503`, not `4003`.

    Since #2086 the handshake is covered too: a cache-only session outage at a
    cookie handshake, and any cache or database failure while a ticket is
    redeemed, refuse the handshake with `1011` rather than `4001`.

    Since #2144 the other handshake-time outages (the `cached_db` engine during
    a cache outage, a database outage during the session lookup or a consumer's
    connect-time membership lookup) are refused with `1011` too, by
    `HandshakeOutageMiddleware` outside `AuthMiddlewareStack`.

    The bundled server (Daphne) delivers these pre-accept `1011` refusals as
    HTTP `403`, so that code doesn't reach browsers; the consumers'
    `4001`/`4003` refusals accept first so their code does (`refuse_handshake`,
    #2145).

See [Access re-check and eviction](../api/websocket-delivery.md#access-re-check-and-eviction).

**Watch out:** If you add an event that the consumer acts on, and especially one that revokes something, it needs the same backstop. Make sure the consumer reaches a correct state on its own when the frame never arrives.

## What the gate does not cover

- **`CARD_MUTATION_HOOKS`** (`backend/boards/hooks.py`) is a *separate* frozen
  contract for enterprise add-ons, not the WebSocket surface.

    The two agree on five card event names and deliberately diverge on one:
    unarchiving a card broadcasts `card.unarchived` over the socket but fires
    the hook event `card.restored`. Both strings are frozen independently;
    neither may be "corrected" to match the other. The mapping table in
    `hooks.py` is the only place that correspondence is written down.
    - Hook handlers run after commit. A raising handler is logged and swallowed and can't veto or roll back the write.
    - `card.deleted` hooks fire only from `services.cards.delete_card`. Admin card deletes and container cascades fire no hook; consume the [change feed](../api/events.md) to observe them (see [Deleting a container deletes its cards](../api/websocket-events-cards.md#deleting-a-container-deletes-its-cards)).
- **Payload shapes.** The gate checks only names. A docs row whose `data` column lies about the payload still passes, so keep the row honest when you change a serializer.
