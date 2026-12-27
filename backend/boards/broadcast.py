import json
import logging

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.db import connection, transaction
from rest_framework.renderers import JSONRenderer

from visiban.metrics import count_channel_layer_failure

from .services import share_cache

logger = logging.getLogger(__name__)

# ─── Board-channel event registry (#1078) ────────────────────────────────────
#
# The authoritative list of every event name that may appear in the ``event``
# key of a board-channel frame. Every broadcast call site draws its name from
# one of these constants rather than spelling a literal, so the emitted set is
# a Python object that ``scripts/check-ws-event-reachability.py`` can read —
# not a grep over string literals that silently misses a name assembled at
# runtime.
#
# **These values are the wire format.** ``CLAUDE.md`` declares the
# ``{event, data}`` board_* schema a public 1.0+ contract: a name may be added
# freely, but renaming or removing one is a breaking change requiring a major
# bump. Rename the *constant* as much as you like; never touch the string.
#
# Adding a name here is not enough on its own — the CI gate also requires a row
# in ``docs/api/websocket-events-*.md`` (group events:
# ``docs/api/websocket-group-channel.md``) and a frontend handler (or an entry in
# ``INTENTIONALLY_UNHANDLED_BOARD_EVENTS`` below giving the reason there is
# none). That three-way match is the whole point: a name that exists in only
# two of the three places is an alert that can never fire.
# PER-RECIPIENT PAYLOAD FIELD (#1559, #1705): ``is_starred`` in board.created /
# board.updated (and group.created / group.updated) is computed for the ACTING
# user. It stays in the payload (1.x contract, no field removal) but only the
# acting user's sockets and feed reads carry it; every other recipient gets the
# payload without the key (boards.permissions.without_actor_scoped_fields).
# Callers pass ``actor_id`` to the broadcast helpers for that reason, except
# ``services.share_links.record_share_state_board_updated``, which records no
# actor. Clients read per-user star state from board.star_changed.
EVT_BOARD_CREATED = "board.created"
EVT_BOARD_UPDATED = "board.updated"
EVT_BOARD_DELETED = "board.deleted"
EVT_BOARD_STAR_CHANGED = "board.star_changed"

EVT_SAVED_FILTER_CREATED = "saved_filter.created"
EVT_SAVED_FILTER_DELETED = "saved_filter.deleted"

EVT_COLUMN_CREATED = "column.created"
EVT_COLUMN_UPDATED = "column.updated"
EVT_COLUMN_DELETED = "column.deleted"
EVT_COLUMN_REORDERED = "column.reordered"

EVT_SWIMLANE_CREATED = "swimlane.created"
EVT_SWIMLANE_UPDATED = "swimlane.updated"
EVT_SWIMLANE_DELETED = "swimlane.deleted"
EVT_SWIMLANE_REORDERED = "swimlane.reordered"

EVT_LABEL_CREATED = "label.created"
EVT_LABEL_UPDATED = "label.updated"
EVT_LABEL_DELETED = "label.deleted"

EVT_CUSTOM_FIELD_CREATED = "custom_field.created"
EVT_CUSTOM_FIELD_UPDATED = "custom_field.updated"
EVT_CUSTOM_FIELD_DELETED = "custom_field.deleted"
EVT_CUSTOM_FIELD_REORDERED = "custom_field.reordered"
# Field sets (#2570): display grouping of the card fields above.
EVT_FIELD_SET_CREATED = "field_set.created"
EVT_FIELD_SET_UPDATED = "field_set.updated"
EVT_FIELD_SET_DELETED = "field_set.deleted"
EVT_FIELD_SET_REORDERED = "field_set.reordered"

EVT_SWIMLANE_CUSTOM_FIELD_CREATED = "swimlane_custom_field.created"
EVT_SWIMLANE_CUSTOM_FIELD_UPDATED = "swimlane_custom_field.updated"
EVT_SWIMLANE_CUSTOM_FIELD_DELETED = "swimlane_custom_field.deleted"
EVT_SWIMLANE_CUSTOM_FIELD_REORDERED = "swimlane_custom_field.reordered"
# Additive (#2712): ``{swimlane_custom_fields: [...]}``, every definition one
# write changed, sent once ahead of the same rows' ``swimlane_custom_field.updated``
# events. Today only materializing a board's tiers sends it: a client that applied
# those rows one event at a time would resolve each intermediate mixed board, where
# a still-unset Band field takes a Details slot and can push the last field to
# Hidden for one event. A new name, not a new shape of ``.updated`` (one row,
# frozen) or ``.reordered`` (an order change, which webhook consumers act on).
EVT_SWIMLANE_CUSTOM_FIELD_BULK_UPDATED = "swimlane_custom_field.bulk_updated"
# Computed value definitions (#1851). Definition writes only: a card change
# sends no computed_value frame, clients re-read GET computed-values/results/
# on the card events they already receive.
EVT_COMPUTED_VALUE_CREATED = "computed_value.created"
EVT_COMPUTED_VALUE_UPDATED = "computed_value.updated"
EVT_COMPUTED_VALUE_DELETED = "computed_value.deleted"
EVT_COMPUTED_VALUE_REORDERED = "computed_value.reordered"

EVT_CARD_CREATED = "card.created"
EVT_CARD_UPDATED = "card.updated"
EVT_CARD_DELETED = "card.deleted"
EVT_CARD_MOVED = "card.moved"
EVT_CARD_ARCHIVED = "card.archived"
# Note the asymmetry: the WebSocket name is ``card.unarchived`` while the
# ``CARD_MUTATION_HOOKS`` lifecycle name for the same operation is
# ``card.restored`` (see boards/hooks.py). Both are independently frozen — the
# WS name by this contract, the hook name by the 1.0+ extension guarantee. They
# are not a typo, and neither may be "corrected" to match the other.
EVT_CARD_UNARCHIVED = "card.unarchived"
# Cross-board parent/child links (#1104). Both are ids-only pings: a client
# refetches over REST, where the server resolves what that viewer may see.
# ``card.children_changed {parent_id}`` goes to the PARENT's board;
# ``card.parent_changed {card_ids}`` goes to the CHILD's board (since #2443
# also ``{card_ids, siblings: true}``: the live children of one parent, whose
# sibling counts changed, from ``card_links._announce_siblings``; that form is
# forwarded only to subscribers who can open the PARENT's board, and is never
# in the change feed). Neither ever carries a title, column or count from the
# other board (security-invariants Rule 8, and its named timing residual).
EVT_CARD_CHILDREN_CHANGED = "card.children_changed"
EVT_CARD_PARENT_CHANGED = "card.parent_changed"
# Additive (#2500): ``{parent_ids: [...]}`` (at most CONTAINER_RENAME_ID_CAP
# ids) or ``{parent_ids: [], reload: true}``, to the PARENT's board, when a
# child-board column write re-buckets many children at once (an ``is_done``
# toggle, or a reorder that changes the first column). A new name rather than a
# new shape of ``card.children_changed``, whose ``{parent_id}`` is frozen and
# whose only handler reads that one field. Ids only, like the two above.
# Since #2654 also ``{parent_ids: []}`` with no ``reload``: the child board's
# name, WIP enforcement or columns changed but no rollup did, so the client
# re-reads Children mode only (``card_links.announce_child_board_shown_changed``).
# Since #2849 also ``{parent_ids: [], recheck_after_s: N}``: a card write on the
# child board changed a column's card count. Sent at most once per child board
# per N seconds; the client re-reads now and again after N seconds
# (``card_links.announce_child_board_counts_changed``).
EVT_CARD_CHILDREN_BULK_CHANGED = "card.children_bulk_changed"
# Additive (#2234): ``{card_ids: [], reload: true}`` on the card's own board
# when one write changed more cards than it is worth a ``card.updated`` frame
# each: today, a blocker archived, restored or deleted that blocked more than
# ``services.cards.BLOCKED_PEER_FRAME_CAP`` cards on one board; and, whatever the
# number of cards, Dimension turned back on for a field whose cards kept plans
# (#3488); and a choice rename that updated more cards than that cap (#3489).
# Sent INSTEAD of the per-card frames, so the frame count no longer grows with the peers
# (the parents' ``card.children_changed`` pings and sibling ``card.parent_changed``
# frames are bounded the same way, above 100 per board);
# the client re-reads the board. Up to the cap the per-card ``card.updated``
# frames are unchanged, so a client that predates this event (and ignores it,
# as the contract says) only misses the refresh above the cap. Ids only, and
# ``card_ids`` is always empty while ``reload`` is the only form (decision
# record "Bounded blocked-peer fan-out", docs/adr/0026-bounded-blocked-peer-fan-out.md).
EVT_CARD_BULK_UPDATED = "card.bulk_updated"
# Additive (#2452): ``{card_id}`` on the card's own board when a card-detail
# extension's record was edited from the card. A re-read ping: a client with
# that card open re-reads ``GET .../cards/{id}/extensions/``, which filters per
# viewer. ROLE-GATED (boards.permissions.ROLE_GATED_EVENTS): the extension's
# ``min_role`` rides beside the envelope as ``audience_min_role``, and the board
# consumer drops the frame for a subscriber below it, and for everyone when it
# is absent. Broadcast only, never written to the change feed and never offered
# to webhooks: neither has a per-extension role filter. It never names the
# extension, a field or a value.
EVT_CARD_EXTENSION_CHANGED = "card.extension_changed"

EVT_MEMBER_ADDED = "member.added"
EVT_MEMBER_UPDATED = "member.updated"
EVT_MEMBER_REMOVED = "member.removed"

# Board invites (#1444). Refetch signals only — every board subscriber receives
# them, including non-admins, so the payload is just ``{id}`` and admins refetch
# the admin-only list. Same names (and strings) as the group channel's invite
# events; groups.broadcast imports them from here.
EVT_INVITE_LINK_CREATED = "invite_link.created"
EVT_INVITE_LINK_REVOKED = "invite_link.revoked"

# Public share link state (#1967). ADMIN-ONLY EVENT: the board consumer forwards
# it to admin / site_admin subscribers only, and the change feed returns its rows
# to admin / site_admin readers only (boards.permissions.ADMIN_ONLY_EVENTS). The
# payload is ``{board_uid, active, expires_at}``, never the token: the token is
# read once, from the share action's own response (#1935). The keys are
# deliberately not the ``/full/`` names (``share_link_active``,
# ``share_token_expires_at``). Those are in ``ADMIN_ONLY_BOARD_FIELDS``, which
# the write path drops from every payload, this one included, so that guard
# stays unconditional rather than growing a per-event exemption.
EVT_SHARE_LINK_UPDATED = "share_link.updated"

# Emitted from the git_lens app, but onto the *board* channel — so they are
# board-channel contract and belong in this registry rather than a third one.
# Both names are FROZEN under the 1.x WebSocket contract (additive-only payloads,
# removal needs a deprecation release), even though the Git Lens REST surface is
# still documented experimental (#1666).
EVT_LENS_CONNECTION_CONFIGURED = "lens_connection.configured"
EVT_LENS_CONNECTION_REMOVED = "lens_connection.removed"

# Webhook settings changed (#2057). ADMIN-ONLY EVENT, like share_link.updated:
# the board consumer forwards it to admin / site_admin sockets only
# (boards.permissions.ADMIN_ONLY_EVENTS). An invalidation for an open Webhooks
# settings tab, which refetches the list over REST. Payload
# ``{id, status, reason_code, consecutive_failures, changed_by, at}``: never the
# URL, host, label, secret or a signature. Broadcast only, never written to the
# change feed (see webhooks/live.py for why).
EVT_WEBHOOK_CHANGED = "webhook.changed"

# Consumer keepalive — sent by BoardConsumer._ping_loop, never through
# broadcast_board_event(), but it is on the wire and clients must ignore it, so
# the contract covers it.
EVT_PING = "ping"

BOARD_CHANNEL_EVENTS: frozenset[str] = frozenset({
    EVT_BOARD_CREATED,
    EVT_BOARD_UPDATED,
    EVT_BOARD_DELETED,
    EVT_BOARD_STAR_CHANGED,
    EVT_SAVED_FILTER_CREATED,
    EVT_SAVED_FILTER_DELETED,
    EVT_COLUMN_CREATED,
    EVT_COLUMN_UPDATED,
    EVT_COLUMN_DELETED,
    EVT_COLUMN_REORDERED,
    EVT_SWIMLANE_CREATED,
    EVT_SWIMLANE_UPDATED,
    EVT_SWIMLANE_DELETED,
    EVT_SWIMLANE_REORDERED,
    EVT_LABEL_CREATED,
    EVT_LABEL_UPDATED,
    EVT_LABEL_DELETED,
    EVT_CUSTOM_FIELD_CREATED,
    EVT_CUSTOM_FIELD_UPDATED,
    EVT_CUSTOM_FIELD_DELETED,
    EVT_CUSTOM_FIELD_REORDERED,
    EVT_FIELD_SET_CREATED,
    EVT_FIELD_SET_UPDATED,
    EVT_FIELD_SET_DELETED,
    EVT_FIELD_SET_REORDERED,
    EVT_SWIMLANE_CUSTOM_FIELD_CREATED,
    EVT_SWIMLANE_CUSTOM_FIELD_UPDATED,
    EVT_SWIMLANE_CUSTOM_FIELD_DELETED,
    EVT_SWIMLANE_CUSTOM_FIELD_REORDERED,
    EVT_SWIMLANE_CUSTOM_FIELD_BULK_UPDATED,
    EVT_COMPUTED_VALUE_CREATED,
    EVT_COMPUTED_VALUE_UPDATED,
    EVT_COMPUTED_VALUE_DELETED,
    EVT_COMPUTED_VALUE_REORDERED,
    EVT_CARD_CREATED,
    EVT_CARD_UPDATED,
    EVT_CARD_DELETED,
    EVT_CARD_MOVED,
    EVT_CARD_ARCHIVED,
    EVT_CARD_UNARCHIVED,
    EVT_CARD_CHILDREN_CHANGED,
    EVT_CARD_PARENT_CHANGED,
    EVT_CARD_CHILDREN_BULK_CHANGED,
    EVT_CARD_BULK_UPDATED,
    EVT_CARD_EXTENSION_CHANGED,
    EVT_MEMBER_ADDED,
    EVT_MEMBER_UPDATED,
    EVT_MEMBER_REMOVED,
    EVT_INVITE_LINK_CREATED,
    EVT_INVITE_LINK_REVOKED,
    EVT_SHARE_LINK_UPDATED,
    EVT_LENS_CONNECTION_CONFIGURED,
    EVT_LENS_CONNECTION_REMOVED,
    EVT_WEBHOOK_CHANGED,
    EVT_PING,
})

# Names still documented (and still accepted by clients) but no longer emitted.
# Maps the wire name to the release it was deprecated in. Removing an entry
# here without also removing its docs row fails the reachability gate — which is
# the point: the docs row is the deprecation notice the contract requires to
# stand for at least one minor release before the name goes.
DEPRECATED_BOARD_EVENTS: dict[str, str] = {}

# Emitted names with deliberately no frontend handler. The reason string is not
# decoration: without it the gate cannot tell a considered omission from a
# forgotten one, which is the exact failure this whole job exists to catch.
# Temporary (#1851): the backend and the API contract ship first, and the web
# app's swimlane band and Board settings section, which handle these frames,
# land in #1851's follow-up MR. That MR deletes these four entries; until then
# API and MCP clients get the frames and the web app ignores them.
INTENTIONALLY_UNHANDLED_BOARD_EVENTS: dict[str, str] = {
    EVT_BOARD_CREATED: (
        "Board-channel board.created can only reach a client already subscribed "
        "to that board's channel, and no client can be subscribed to a board "
        "that did not exist a moment ago. It is broadcast for symmetry with the "
        "group channel (where it does drive the boards list) and to put the row "
        "in the change feed; BoardView has nothing to do with it."
    ),
    # Temporary (#2452): the web app's extension editing, later on this same
    # branch, handles this frame in BoardView and deletes this entry.
    EVT_CARD_EXTENSION_CHANGED: (
        "#2452's backend half: the BoardView handler lands with the web editing UI."
    ),
}


# Board fields that only board admins may read. ``BoardFullSerializer`` returns
# them to admins and nulls them for every other role, and the ``share`` action
# returns them to the admin who called it. Every event payload, by contrast, goes
# to every subscriber of the board and group channels and is replayed to any
# reader of the change feed, so no payload may carry them as top-level keys,
# whatever serializer or request context built it. The guard is TOP-LEVEL ONLY:
# a nested object (e.g. a board embedded under another key) is passed through
# unchanged, so a payload that nests a board must be built without these fields.
# ``BoardSerializer`` does not declare them today (a test pins that); this list
# keeps a payload built from a richer serializer from changing that. Admin clients read these fields over
# REST (``/full/`` and the ``share`` response), never from a frame. A change to
# the share state reaches admin sockets as the admin-only ``share_link.updated``
# event (#1967), under other key names (see EVT_SHARE_LINK_UPDATED).
# ``share_token_hash`` (#1880) is declared by no serializer at all; it is listed
# so a payload built from the model's fields could not carry it either.
# ``share_link_active`` (#1935) is the admin-only "a link is set" flag on
# ``/full/``; it is listed with the others so a frame cannot carry it either.
# (Adding a key here only drops more from payloads; it never exposes anything.)
ADMIN_ONLY_BOARD_FIELDS = frozenset({
    "share_token", "share_token_expires_at", "share_token_hash", "share_link_active",
})


def without_admin_only_board_fields(payload):
    """Return *payload* without the top-level keys in ``ADMIN_ONLY_BOARD_FIELDS``.

    Applied on both write paths (``broadcast_board_event``,
    ``persist_board_event``, ``groups.broadcast.broadcast_group_event``) and on
    the feed read path (``BoardEventSerializer``), so it covers every caller,
    including ones added later, without each call site having to remember it.
    Only top-level keys are dropped; nested values are not inspected.
    The keys are dropped rather than nulled: a client merges a ``board.updated``
    payload into local state, and a null would overwrite the value an admin
    client loaded over REST. A non-dict payload is returned unchanged.
    """
    if not isinstance(payload, dict) or ADMIN_ONLY_BOARD_FIELDS.isdisjoint(payload):
        return payload
    return {k: v for k, v in payload.items() if k not in ADMIN_ONLY_BOARD_FIELDS}


def _json_safe(payload: dict) -> dict:
    """Return *payload* with only plain JSON types.

    DRF serializer.data may contain datetime/Decimal objects that msgpack (the
    channel layer codec) and JSONField (the feed column) both refuse. Round-trip
    through JSONRenderer to get plain Python types.
    """
    return json.loads(JSONRenderer().render(payload))


# Channel-layer message type that asks every socket on a channel to drop its
# cached access verdict and check access again at once (#3062). Routed to the
# ``access_recheck`` handler of ``BoardConsumer`` and ``GroupConsumer``. It is
# never forwarded to a client, so it is not an ``{event, data}`` event and adds
# nothing to the WebSocket schema.
ACCESS_RECHECK_MESSAGE_TYPE = "access_recheck"

# Most channels one write asks to re-check, like the member-removal eviction's
# ``groups.views.BOARD_EVICTION_FANOUT_MAX``. Past it the remaining channels
# (highest ids) are not asked; their sockets close at the consumer's periodic
# access re-check instead. The skip is logged. A channel the write sends a
# frame to is never dropped (``first_board_ids`` / ``first_group_ids``).
ACCESS_RECHECK_FANOUT_MAX = 500


def request_access_recheck(*, board_ids=(), group_ids=(), first_board_ids=(), first_group_ids=()) -> None:
    """Ask every socket on these board and group channels to re-check access now (#3062).

    For writes that change who inherits access through the group tree without
    removing one named membership: moving a group under another parent,
    deleting a group, and moving a board to another group. A membership
    removal can name its user in ``member.removed``; these writes can end
    access for many users at once, so instead of working out every one of
    them, each open socket re-runs its own access check, the same check its
    handshake ran. A socket that kept access stays open and has its role
    refreshed; one that lost it closes with 4003, as at the periodic re-check.

    **Register it with ``on_commit`` right after the write, before any helper
    that records frames on those channels**, so it is published first.
    The channel layer delivers one channel's messages in the order they were
    published, and a consumer handles its messages one at a time, so the
    re-check has finished before the write's next frame (a ``group.updated``
    or ``board.updated``) reaches the consumer, and that frame is never
    forwarded on a verdict cached before the write.

    Best-effort like ``broadcast_board_event``: a failed publish is logged
    (channel and exception class only) and the rest are still sent. The
    periodic access re-check still closes a socket whose message was lost,
    including one the channel layer drops silently when a receiving
    process's queue is at capacity.
    ``first_board_ids`` and ``first_group_ids`` name the channels the
    caller's own write sends frames to. Each is asked, in the order given,
    ahead of the other ids of its kind, and the cap never drops one: a write
    already publishes at least one frame on each, so asking it first adds one
    message per frame-carrying channel. The other ids fill what is left of
    ``ACCESS_RECHECK_FANOUT_MAX`` per kind, lowest ids first; past it they
    are not asked (logged), and their sockets close at the periodic re-check.
    No frame of the write reaches a channel that was not asked first.
    """
    channel_layer = get_channel_layer()
    if channel_layer is None:
        return
    targets = []
    for prefix, ids, first in (
        ("board", board_ids, first_board_ids),
        ("group", group_ids, first_group_ids),
    ):
        ahead = list(dict.fromkeys(first))
        rest = sorted(set(ids) - set(ahead))
        room = max(ACCESS_RECHECK_FANOUT_MAX - len(ahead), 0)
        if len(rest) > room:
            logger.warning(
                "access re-check fan-out capped: kind=%s channels=%s sent=%s",
                prefix,
                len(ahead) + len(rest),
                len(ahead) + room,
            )
            rest = rest[:room]
        targets.extend(f"{prefix}_{pk}" for pk in ahead + rest)
    send = async_to_sync(channel_layer.group_send)
    for room in targets:
        try:
            send(room, {"type": ACCESS_RECHECK_MESSAGE_TYPE})
        except Exception as exc:  # noqa: BLE001 — best-effort publish, see docstring
            logger.warning("access re-check dropped: channel=%s error=%s", room, type(exc).__name__)
            count_channel_layer_failure("recheck")


def broadcast_board_event(
    board_id: int,
    event_type: str,
    payload: dict,
    *,
    event_id: int | None = None,
    actor_id: int | None = None,
    audience_board_id: int | None = None,
    audience_min_role: str | None = None,
) -> None:
    """Broadcast a board mutation event to all connected WebSocket clients.

    ``audience_min_role`` narrows who receives the frame by role on THIS board
    (#2452): it rides beside the envelope like ``audience_board_id``, and
    ``BoardConsumer`` forwards the frame only to a subscriber whose re-checked
    role ranks at or above it. ``card.extension_changed`` must carry it: the
    consumer drops that frame for everyone when it is absent (fail closed).

    ``audience_board_id`` narrows who receives the frame (#2443): when set, it
    rides on the channel-layer message beside the envelope, like ``actor_id``,
    and ``BoardConsumer`` forwards the frame only to a subscriber who also has
    a role on that board. Nothing on the wire changes. Only the sibling frame
    (``card.parent_changed`` with ``siblings: true``, see
    ``card_links._announce_siblings``) uses it today, and the consumer drops
    that frame when the field is absent (fail closed).

    ``actor_id`` is the acting user (#1705). It rides on the channel-layer
    message beside the envelope, never inside it, so nothing on the wire
    changes; ``BoardConsumer`` uses it to send the actor's per-user fields
    (``ACTOR_SCOPED_FIELDS``) to the actor only. Omitted, those fields are
    omitted for every subscriber (fail closed).

    ``event_id`` is the id of the ``BoardEvent`` row this frame publishes (#1114).
    It is **additive**: the frozen ``{event, data}`` envelope is unchanged, and
    the key is omitted entirely — rather than sent as null — when the caller
    broadcast without persisting, so no client has to distinguish "no feed row"
    from "feed row zero". Use ``event_id`` to order and de-duplicate frames,
    never as a resume point (#2159). Frames go out after each transaction's own
    commit, so they can arrive out of id order, and the latest one can be past
    a lower id that is still committing. Resume only from a feed
    cursor: the last row ``id`` that ``GET /boards/<id>/events/?after=``
    returned (its ``next_cursor`` when a page has one; after an empty page,
    keep the ``after`` you sent). The feed never reaches past an event still
    committing.

    **Best-effort: a channel-layer failure is logged, not raised (#1462).** This runs
    from ``transaction.on_commit``, after the mutation and its ``BoardEvent`` row
    have committed. If the channel layer (Valkey) is unreachable, letting
    ``group_send``'s exception escape would turn a saved change into a 500 — and
    since no write endpoint takes an idempotency key, the client's retry would
    create a duplicate. It would also abandon every on_commit callback queued
    behind this one.

    What a dropped frame costs depends on the frame. A *data* frame is
    recoverable: its feed row is durable, so the client gets the change on its
    next resync or from the change feed (see docs/api/websockets.md). The
    change feed does not cover a frame the consumer acts on itself rather than
    only forwarding, and the one such frame, ``member.removed``, closes a
    removed user's socket. Eviction therefore does not depend on it: the
    consumer re-checks access before it forwards any frame and closes the
    socket when access is gone (``BoardConsumer._access_close_code``, #1477). A
    lost ``member.removed`` therefore delays the close by at most the re-check
    window (``ACCESS_RECHECK_SECONDS`` plus jitter, about 7 s) after the
    socket's last successful check; the socket is closed before the first
    frame past that window is forwarded.

    The ``except Exception`` around ``group_send`` is deliberately broad: a
    transport outage surfaces as many exception classes (connection, timeout,
    redis protocol, msgpack), and enumerating them would let the next unlisted
    one 500 a committed write again. The WARNING line carries the board id,
    event type and exception class only — never the payload or the exception
    message (which can carry the layer URL). A DEBUG line carries the
    traceback; lower the logger's level to DEBUG to see it. This is **not** a
    "never raises" guarantee: ``_json_safe`` runs outside the ``try``, so an
    unserializable payload — a code bug, not an outage — still raises.
    """
    # Any board mutation makes the cached public share-link body stale (#1965).
    # Before the channel-layer check: the cache must be invalidated even when
    # no layer is configured.
    share_cache.bump_board_version(board_id)
    channel_layer = get_channel_layer()
    if channel_layer is None:
        return
    safe_payload = _json_safe(without_admin_only_board_fields(payload))
    # Use "event"/"data" keys to avoid collision with any serializer field
    # named "type". The outer "type" key is the Django Channels routing key
    # and is distinct from the event schema sent to WebSocket clients.
    envelope = {"event": event_type, "data": safe_payload}
    if event_id is not None:
        envelope["event_id"] = event_id
    message = {"type": "board_event", "payload": envelope}
    if actor_id is not None:
        message["actor_id"] = actor_id
    if audience_board_id is not None:
        message["audience_board_id"] = audience_board_id
    if audience_min_role is not None:
        message["audience_min_role"] = audience_min_role
    try:
        async_to_sync(channel_layer.group_send)(f"board_{board_id}", message)
    except Exception as exc:  # noqa: BLE001 — best-effort publish, see docstring
        logger.warning(
            "board broadcast dropped: board_id=%s event=%s error=%s",
            board_id,
            event_type,
            type(exc).__name__,
        )
        logger.debug(
            "board broadcast failure traceback: board_id=%s event=%s",
            board_id,
            event_type,
            exc_info=True,
        )
        count_channel_layer_failure("board")


def persist_board_event(
    board_id: int, event_type: str, payload: dict, *, actor_id: int | None = None
) -> int:
    """Append one row to the board change feed and return its id (#1114).

    Call this **inside** the ``transaction.atomic()`` block that performs the
    mutation, so the feed row and the mutation commit or roll back together. A
    call made outside a transaction is still correct, just not atomic with
    anything.

    Most callers want :func:`record_board_event` instead. This lower-level form
    exists for the handful of sites that fan one mutation out to both the board
    channel and a group channel from a *single* ``on_commit`` callback (#753) —
    they need the id to put in the frame, but must keep registering their own
    callback so both channels still observe the change atomically.

    ``models`` is imported lazily because ``boards.models`` is imported by almost
    everything; a module-level import here would make this module — which
    ``consumers.py`` and the admin both reach for early — drag the model graph in
    with it.

    On PostgreSQL the row's id is drawn under the board's feed lock, taken in
    shared mode by the same INSERT and held until this transaction ends (#2053).
    Writers never wait for each other on it. It is what lets a feed reader
    (``services.feed.feed_horizon``) tell that no lower id is still
    uncommitted before it moves a cursor. Every ``BoardEvent`` insert must go
    through here for that to hold.

    The lock is one lock-table entry per distinct board per transaction, so a
    transaction that writes events on thousands of boards needs a larger
    ``max_locks_per_transaction`` (see docs/administration/sizing.md).
    ``board.deleted`` takes no lock. It is only ever written by the transaction
    that deletes its board. Once that commits, no reader can open the board's
    feed: the REST feed answers ``404`` and the board's webhooks are deleted
    with it (and never take ``board.deleted`` anyway). So a bulk board delete
    (Django admin, ``_seed_history``) costs no lock entry for the deleted
    boards themselves. It still costs one per *other* board that gets a
    ``card.updated`` because a deleted card was blocking a card there
    (``publish_blocked_peers``). The horizon does not cover ``board.deleted``,
    so a cursor-keeping reader can step past it; see ``boards/hooks.py``.
    """
    from . import hooks
    from .models import BoardEvent
    from .services.feed import event_id_after_writer_lock

    fields = {
        "board_id": board_id,
        "event": event_type,
        "data": _json_safe(without_admin_only_board_fields(payload)),
        "actor_id": actor_id,
    }
    if connection.vendor == "postgresql" and event_type != EVT_BOARD_DELETED:
        fields["id"] = event_id_after_writer_lock(board_id)
    event_id = BoardEvent.objects.create(**fields).pk
    # Enterprise nudge (#863): ids only, after commit, never on rollback. The
    # guard keeps OSS (which registers nothing) from queueing a callback per row.
    if hooks.BOARD_EVENT_HOOKS:
        transaction.on_commit(
            lambda: run_board_event_hooks(board_id, event_type, event_id), robust=True
        )
    return event_id


def run_board_event_hooks(board_id: int, event_type: str, event_id: int) -> None:
    """Call every ``boards.hooks.BOARD_EVENT_HOOKS`` handler, swallowing failures.

    The row is already committed when this runs, so a handler that raises must
    not turn the request into a 500 or stop the handlers after it. The log line
    carries the handler's name, the ids and the exception class, never the
    payload or the exception text.
    """
    from . import hooks

    for handler in list(hooks.BOARD_EVENT_HOOKS):
        try:
            handler(board_id, event_type, event_id)
        except Exception as exc:  # noqa: BLE001 — see docstring
            logger.warning(
                "board event hook failed: hook=%s board_id=%s event=%s event_id=%s error=%s",
                getattr(handler, "__qualname__", repr(handler)),
                board_id,
                event_type,
                event_id,
                type(exc).__name__,
            )


def record_board_event(
    board_id: int, event_type: str, payload: dict, *, actor_id: int | None = None
) -> int:
    """Persist a board event, then publish it once the transaction commits.

    The single replacement for the
    ``transaction.on_commit(lambda: broadcast_board_event(...))`` idiom. Both
    guarantees the feed needs come from the transaction rather than from extra
    bookkeeping: a rolled-back mutation writes no row *and* never broadcasts,
    because the INSERT rolls back with it and ``on_commit`` does not fire.

    The deferred publish goes through the module-global ``broadcast_board_event``
    name on purpose. The test suite patches
    ``boards.broadcast.broadcast_board_event`` at this module to suppress the
    channel layer, and a global lookup resolves through the module dict at call
    time, so the patch is still honored. Calling a private send helper directly
    would slip past every one of those patches. The cost is that the payload is
    JSON-rendered twice (once for the column, once for the frame); that is small
    beside the INSERT and buys a single publish path.
    """
    event_id = persist_board_event(board_id, event_type, payload, actor_id=actor_id)
    transaction.on_commit(
        lambda: broadcast_board_event(
            board_id, event_type, payload, event_id=event_id, actor_id=actor_id
        )
    )
    return event_id
