import json
import logging

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from rest_framework.renderers import JSONRenderer

from visiban.metrics import count_channel_layer_failure

from boards.broadcast import (
    EVT_BOARD_CREATED,
    EVT_BOARD_DELETED,
    EVT_BOARD_STAR_CHANGED,
    EVT_BOARD_UPDATED,
    EVT_INVITE_LINK_CREATED,
    EVT_INVITE_LINK_REVOKED,
    EVT_MEMBER_ADDED,
    EVT_MEMBER_REMOVED,
    EVT_MEMBER_UPDATED,
    EVT_PING,
    without_admin_only_board_fields,
)

logger = logging.getLogger(__name__)

# ─── Group-channel event registry (#1078) ────────────────────────────────────
#
# Same contract and same rules as ``boards.broadcast``'s board-channel registry
# — see the long comment there. This is a *separate* registry because the two
# channels have different subscribers and different permission scopes, so
# "documented on the group channel" is not "documented" for a board-channel
# name and vice versa. The overlapping names (board.*, member.*, ping) are
# imported from the board registry rather than re-spelled, so the two channels
# can never drift to two different strings for what clients see as one name.
EVT_GROUP_CREATED = "group.created"
EVT_GROUP_UPDATED = "group.updated"
EVT_GROUP_DELETED = "group.deleted"
EVT_GROUP_STAR_CHANGED = "group.star_changed"

EVT_GROUP_LABEL_CREATED = "group.label.created"
EVT_GROUP_LABEL_UPDATED = "group.label.updated"
EVT_GROUP_LABEL_DELETED = "group.label.deleted"

# invite_link.created / invite_link.revoked are imported from the board
# registry above: the board channel carries them too since #1444.

GROUP_CHANNEL_EVENTS: frozenset[str] = frozenset({
    EVT_BOARD_CREATED,
    EVT_BOARD_UPDATED,
    EVT_BOARD_DELETED,
    EVT_BOARD_STAR_CHANGED,
    EVT_GROUP_CREATED,
    EVT_GROUP_UPDATED,
    EVT_GROUP_DELETED,
    EVT_GROUP_STAR_CHANGED,
    EVT_GROUP_LABEL_CREATED,
    EVT_GROUP_LABEL_UPDATED,
    EVT_GROUP_LABEL_DELETED,
    EVT_INVITE_LINK_CREATED,
    EVT_INVITE_LINK_REVOKED,
    EVT_MEMBER_ADDED,
    EVT_MEMBER_UPDATED,
    EVT_MEMBER_REMOVED,
    EVT_PING,
})

DEPRECATED_GROUP_EVENTS: dict[str, str] = {}

INTENTIONALLY_UNHANDLED_GROUP_EVENTS: dict[str, str] = {}

# Group payload fields whose value depends on who is asking (#1692). A frame
# goes to every subscriber of the group channel, but the payload was built for
# the acting user (or for no viewer at all), so these are dropped from every
# group event rather than sent with someone else's answer. Clients read them
# over REST. Top-level keys only, like ``ADMIN_ONLY_BOARD_FIELDS``.
VIEWER_SPECIFIC_GROUP_FIELDS = frozenset({"can_place_boards", "current_user_role", "current_user_role_source"})


def without_viewer_specific_group_fields(payload):
    """Return *payload* without the top-level keys in ``VIEWER_SPECIFIC_GROUP_FIELDS``.

    Applied once, in ``broadcast_group_event``, so every group event (created,
    updated, ownership transfer, board defaults, Django admin transfer) is
    covered without each call site having to remember it. Keys are dropped,
    not nulled, so a client merging the frame keeps the value it read over
    REST. A non-dict payload is returned unchanged.
    """
    if not isinstance(payload, dict) or VIEWER_SPECIFIC_GROUP_FIELDS.isdisjoint(payload):
        return payload
    return {k: v for k, v in payload.items() if k not in VIEWER_SPECIFIC_GROUP_FIELDS}


def broadcast_group_event(
    group_id: int, event_type: str, payload: dict, *, actor_id: int | None = None
) -> None:
    """Broadcast a group-scoped event (board.created / board.updated / board.deleted) to
    WebSocket clients subscribed to ``group_{group_id}``.

    Mirrors the ``{event, data}`` envelope used by ``broadcast_board_event`` so the
    frontend can reuse the same dispatch shape. Separate helper from the per-board
    broadcaster because the two channels have different subscribers and permission
    scopes: per-board events are scoped to board members; group events are scoped to
    group members and cover the boards-list view.

    Best-effort, like ``broadcast_board_event`` (#1462): it runs post-commit, so
    a channel-layer (Valkey) outage is logged — group id, event type and
    exception class only at WARNING, the traceback at DEBUG (lower the logger's
    level to see it) — and swallowed rather than turning a saved change into a
    500. A dropped *data* frame is recovered when the group page re-fetches
    the group's boards list on reconnect. A lost ``member.removed`` does not
    leave a removed member's socket open either: ``GroupConsumer`` re-checks
    access before it forwards any frame and closes the socket when access is
    gone (#1477), so the frame is a fast path for eviction, not the only path.
    A lost frame delays the close by at most the re-check window
    (``ACCESS_RECHECK_SECONDS`` plus jitter, about 7 s) after the socket's
    last successful check.
    The ``except Exception`` is
    deliberately broad for the same reason as the board helper. It is not a
    "never raises" guarantee: payload serialization runs outside the ``try``, so
    an unserializable payload (a code bug) still raises.

    ``actor_id`` is the acting user (#1705), carried on the channel-layer
    message beside the envelope, never on the wire. ``GroupConsumer`` sends the
    actor's per-user fields (``boards.permissions.ACTOR_SCOPED_FIELDS``) to the
    actor only; without it they are omitted for every subscriber.
    """
    channel_layer = get_channel_layer()
    if channel_layer is None:
        return
    # DRF serializer.data may contain datetime/Decimal objects that msgpack cannot
    # serialize. Round-trip through JSONRenderer to get plain Python types.
    # Drops admin-only board fields at the top level of the payload only; nested
    # values pass through unchanged (see ADMIN_ONLY_BOARD_FIELDS). Per-viewer
    # group fields are dropped the same way (VIEWER_SPECIFIC_GROUP_FIELDS).
    safe_payload = json.loads(JSONRenderer().render(
        without_viewer_specific_group_fields(without_admin_only_board_fields(payload))
    ))
    message = {"type": "group_event", "payload": {"event": event_type, "data": safe_payload}}
    if actor_id is not None:
        message["actor_id"] = actor_id
    try:
        async_to_sync(channel_layer.group_send)(f"group_{group_id}", message)
    except Exception as exc:  # noqa: BLE001 — best-effort publish, see docstring
        logger.warning(
            "group broadcast dropped: group_id=%s event=%s error=%s",
            group_id,
            event_type,
            type(exc).__name__,
        )
        logger.debug(
            "group broadcast failure traceback: group_id=%s event=%s",
            group_id,
            event_type,
            exc_info=True,
        )
        count_channel_layer_failure("group")


def broadcast_member_removed(
    group_id: int, user_id: int, descendant_ids=(), *, actor_id: int | None = None,
    removed_role: str | None = None,
) -> None:
    """Publish ``member.removed`` for a group membership removal (#1051, #2168, #2175).

    Call post-commit (``transaction.on_commit``). The frame always goes to
    ``group_{group_id}``, the group the membership was in. It also goes to the
    channel of each group in ``descendant_ids`` (the removed group's subtree,
    read before the delete and again after commit, #2624) that no longer lists the user: a
    subgroup's members panel lists members inherited from its ancestors, so
    a subgroup page open in another session must refetch too (#2168).

    Which descendants get it follows the members panel's listing rule
    (``GroupViewSet.members``), not the access rule: the user is listed on a
    group through a membership of their own on it, or an inherited one (a
    stored role within ``GroupMembership.Role``) on one of its ancestors,
    capped at ``_GROUP_TRAVERSAL_MAX_DEPTH``. A descendant that still lists
    the user (a membership on it or on the path to it, or on an ancestor of
    the removed group) gets no frame: ``GroupConsumer`` closes the removed
    user's socket on any ``member.removed`` that names them, which would
    evict a user who still belongs. ``can_access_all_content`` is not
    consulted: it grants access but not a row in the panel, so a site-wide
    user's inherited row would otherwise stay on the subgroup page, and the
    removed group's own channel already sends them this frame (#1051).

    A descendant that keeps listing the user only through an inherited row
    from another ancestor (#2175) gets ``member.updated`` instead when the
    removed row was the one it listed (the highest role, ``groups.roles``),
    carrying the row the members endpoint now lists (``id: null``,
    ``is_inherited: true``, ``inherited_from`` the source group's name, its
    role and ``joined_at``). ``member.updated``
    does not close any socket, and the group page already refetches its
    members list on it. Its payload never carries the admin-only
    ``has_all_content_access`` key, since the frame goes to every subscriber.
    ``removed_role`` is the deleted row's stored role: one outside
    ``GroupMembership.Role`` listed nothing (#1829), so it was nobody's source
    and no ``member.updated`` is sent for it. ``None`` (unknown) is treated as
    the highest role, so a row that may have changed is sent.

    Cost is constant in the size of the subtree: one query for the
    descendant groups with their ancestor chain, one for the user's
    memberships, and, only when a ``member.updated`` is due, one for the
    user. Best-effort like ``broadcast_group_event`` (#1462): a failed
    lookup is logged and swallowed, since the transaction has already
    committed; the subgroup page converges on its next refetch.
    """
    payload = {"user_id": user_id}
    broadcast_group_event(group_id, EVT_MEMBER_REMOVED, payload, actor_id=actor_id)
    descendant_ids = set(descendant_ids) - {group_id}
    if not descendant_ids:
        return
    from .models import _GROUP_TRAVERSAL_MAX_DEPTH, Group, GroupMembership

    try:
        groups = list(Group.objects.filter(pk__in=descendant_ids).select_related(
            "__".join(["parent"] * _GROUP_TRAVERSAL_MAX_DEPTH)
        ))
        # A deleted user's memberships are gone with them, so every descendant
        # is announced.
        rows = list(
            GroupMembership.objects.filter(user_id=user_id).values_list("group_id", "role", "joined_at")
        )
    except Exception as exc:  # noqa: BLE001 — best-effort, see docstring
        logger.warning(
            "group member.removed subtree fan-out dropped: group_id=%s error=%s",
            group_id,
            type(exc).__name__,
        )
        return
    direct_ids, inherited = _listing_rows(rows)
    was = GroupMembership.Role.ADMIN if removed_role is None else removed_role

    removed_targets = []
    updated_targets = []
    for g in groups:
        if g.pk in direct_ids:
            continue
        above = {a.pk: a for a in _listing_ancestors(g)}
        source_id = _listing_source(above, inherited)
        if source_id is None:
            removed_targets.append(g.pk)
        elif source_id != group_id and _listing_source(above, inherited, {group_id: was}) == group_id:
            updated_targets.append((g.pk, source_id, above[source_id].name))
    for gid in sorted(removed_targets):
        broadcast_group_event(gid, EVT_MEMBER_REMOVED, payload, actor_id=actor_id)
    if not updated_targets:
        return
    _send_inherited_rows(group_id, user_id, updated_targets, inherited, actor_id=actor_id)


# Most ``member.updated`` frames one membership add or role change fans out to
# subgroups (#2235). The fan-out runs inside the request's post-commit
# callback, one channel-layer publish per subgroup, so a group with thousands
# of subgroups would hold the request for thousands of publishes. Past the cap
# the remaining subgroups (by id) are not told and converge on their next
# refetch (focus, reconnect, reload), as every subgroup did before #2235; the
# skip is logged so an operator can see it.
INHERITED_ROW_FANOUT_MAX = 500


def broadcast_member_inherited_rows(
    group_id: int, user_id: int, *, previous_role: str | None = None, actor_id: int | None = None,
) -> None:
    """Fan a group membership add or role change out to the subgroups that inherit it (#2235).

    Call post-commit (``transaction.on_commit``), after the group's own
    ``member.added`` / ``member.updated`` / ``group.updated`` frame. A
    subgroup's members panel lists members inherited from its ancestors, so a
    membership created or re-roled on ``group_id`` also changes the row each
    descendant lists for the user when that membership is the row's source.
    Those descendants get ``member.updated`` carrying the row as the members
    endpoint now lists it (``id: null``, ``is_inherited: true``,
    ``inherited_from`` this group's name, its role and ``joined_at``) — the
    payload #2175 defined. On an add the descendant may not have listed the
    user before; the frame is still ``member.updated`` (not ``member.added``,
    which carries a stored row), and the group page refetches its members
    list on either.

    The listing rule is ``broadcast_member_removed``'s: a descendant that
    lists the user directly, or through another ancestor's membership whose
    role is higher (or equal and nearer), does not change and gets no frame.
    *previous_role* is the role before the change, for a write that may have
    lowered it: a descendant that listed this group's row then and lists
    another ancestor's now gets that row. Left out, nothing was lowered (an
    add, an ownership transfer). The membership is re-read here, after commit, so a row
    removed or re-roled to an out-of-enum value meanwhile sends nothing (the
    removal sends its own frames).

    Bounded twice. In depth: a descendant more than
    ``_GROUP_TRAVERSAL_MAX_DEPTH`` levels below ``group_id`` cannot inherit
    from it (``Group.ancestors()`` stops at the cap), so the subtree is read
    one level at a time (``parent_id`` index, ids only) for at most that many
    levels. In breadth: at most ``INHERITED_ROW_FANOUT_MAX`` frames. Queries:
    one per subtree level plus one (just one when the group has no
    subgroups), then the group with its ancestors' names, the user's
    memberships on all of them and, only when a frame is due, the user. Best-effort like ``broadcast_group_event``: a failed lookup is
    logged and swallowed; the subgroup page converges on its next refetch.
    """
    from .models import _GROUP_TRAVERSAL_MAX_DEPTH, Group, GroupMembership

    try:
        parent_of, names = {}, {}
        frontier = [group_id]
        for _ in range(_GROUP_TRAVERSAL_MAX_DEPTH):
            level = [
                (gid, pid, name)
                for gid, pid, name in Group.objects.filter(parent_id__in=frontier)
                .values_list("id", "parent_id", "name")
                if gid != group_id and gid not in parent_of
            ]
            if not level:
                break
            parent_of.update({gid: pid for gid, pid, _ in level})
            names.update({gid: name for gid, _, name in level})
            frontier = [gid for gid, _, _ in level]
        if not parent_of:
            return
        # The group, then its ancestors: a membership above it can outrank its own.
        group = Group.objects.filter(pk=group_id).select_related(
            "__".join(["parent"] * _GROUP_TRAVERSAL_MAX_DEPTH)
        ).first()
        if group is None:
            return
        top = [group, *_listing_ancestors(group)]
        names.update({g.pk: g.name for g in top})
        rows = list(
            GroupMembership.objects.filter(user_id=user_id, group_id__in=list(names))
            .values_list("group_id", "role", "joined_at")
        )
        direct_ids, inherited = _listing_rows(rows)
        if group_id not in inherited:
            # Gone, or a stored role outside the enum: it is nobody's listed source.
            return
    except Exception as exc:  # noqa: BLE001 — best-effort, see docstring
        logger.warning(
            "group member inherited-row fan-out dropped: group_id=%s error=%s",
            group_id,
            type(exc).__name__,
        )
        return

    def changed_source(gid):
        # The id of the group whose row ``gid`` lists now, or None when this
        # write did not change that row.
        if gid in direct_ids:
            return None
        chain, node = [], parent_of[gid]
        while node != group_id:
            chain.append(node)
            node = parent_of[node]
        chain = (chain + [g.pk for g in top])[:_GROUP_TRAVERSAL_MAX_DEPTH]
        source_id = _listing_source(chain, inherited)
        if source_id == group_id:
            return source_id
        was = _listing_source(chain, inherited, {group_id: previous_role})
        return source_id if was == group_id else None

    source_of = {gid: changed_source(gid) for gid in parent_of}
    targets = sorted(gid for gid, source_id in source_of.items() if source_id is not None)
    if len(targets) > INHERITED_ROW_FANOUT_MAX:
        logger.warning(
            "group member inherited-row fan-out capped: group_id=%s subgroups=%s sent=%s",
            group_id,
            len(targets),
            INHERITED_ROW_FANOUT_MAX,
        )
        targets = targets[:INHERITED_ROW_FANOUT_MAX]
    if targets:
        _send_inherited_rows(
            group_id, user_id, [(gid, source_of[gid], names[source_of[gid]]) for gid in targets],
            inherited, actor_id=actor_id,
        )


def _listing_rows(rows):
    """Split ``(group_id, role, joined_at)`` membership rows by how the members panel lists them.

    Direct rows are listed as stored (so an admin can remove a malformed
    one); inherited ones only with a stored role within
    ``GroupMembership.Role`` (#1829). Returns ``(direct_ids, inherited)``,
    ``inherited`` mapping group id to ``(role, joined_at)``.
    """
    from .models import GroupMembership

    direct_ids = {gid for gid, _, _ in rows}
    inherited = {
        gid: (role, joined_at) for gid, role, joined_at in rows if role in GroupMembership.Role.values
    }
    return direct_ids, inherited


def _listing_ancestors(group):
    """``group``'s ancestors, nearest first, from the loaded (``select_related``) chain.

    Same cap as ``Group.ancestors()``, which the members panel lists from.
    """
    from .models import _GROUP_TRAVERSAL_MAX_DEPTH

    ancestors, node = [], group
    while node.parent_id is not None and len(ancestors) < _GROUP_TRAVERSAL_MAX_DEPTH:
        node = node.parent
        ancestors.append(node)
    return ancestors


def _listing_source(ancestor_ids, inherited, changed=None):
    """The ancestor whose membership a group's members panel lists (``GroupViewSet.members``).

    The one with the highest role, the nearest for equal roles
    (``groups.roles``); ``None`` when no ancestor row lists the user. For a
    group with no direct row of the user's. *changed* (``{group_id: role}``)
    replaces roles in *inherited*, to ask what was listed before a write.
    """
    from .roles import highest_group_role

    roles = {g: (changed or {}).get(g, inherited.get(g, (None,))[0]) for g in ancestor_ids}
    return highest_group_role(ancestor_ids, roles)[1]


def _send_inherited_rows(group_id, user_id, targets, inherited, *, actor_id=None):
    """Send ``member.updated`` with each target's inherited row (#2175, #2235).

    ``targets`` is ``[(descendant_id, source_group_id, source_group_name)]``. The row matches what
    ``GroupViewSet.members`` lists on the descendant, minus the admin-only
    ``has_all_content_access`` key, since the frame goes to every
    subscriber. One query, for the user.
    """
    try:
        from accounts.models import User
        from accounts.serializers import BoardUserSerializer

        from .serializers import member_row_source_fields

        user_data = BoardUserSerializer(User.objects.get(pk=user_id)).data
    except Exception as exc:  # noqa: BLE001 — best-effort, see the callers' docstrings
        logger.warning(
            "group member.updated subtree fan-out dropped: group_id=%s error=%s",
            group_id,
            type(exc).__name__,
        )
        return
    for gid, source_id, source_name in sorted(targets, key=lambda t: t[0]):
        role, joined_at = inherited[source_id]
        row = {
            "id": None,
            "user": user_data,
            "role": role,
            "joined_at": joined_at,
            # Same builder as GroupViewSet.members (#3034), so the frame and
            # the REST row carry the same source keys.
            **member_row_source_fields(source=(source_id, source_name), inherited_role=None),
        }
        broadcast_group_event(gid, EVT_MEMBER_UPDATED, row, actor_id=actor_id)


def broadcast_member_descendant_direct_rows(group_id: int, user_id: int, *, actor_id: int | None = None) -> None:
    """Refresh the user's DIRECT rows in the subtree below ``group_id`` after a role change (#3034).

    A direct row carries ``inherited_role``, the highest role the user holds on
    an ancestor, so re-roling ``group_id`` makes the user's direct rows
    in its descendants stale ("raised here from X" would show the old X) on
    any open Access tab. Each such row is re-sent as ``member.updated``
    built by ``direct_member_frame``, the same builder as the REST row. Call
    post-commit. Bounded like ``broadcast_member_inherited_rows`` (depth cap,
    ``INHERITED_ROW_FANOUT_MAX`` frames) and best-effort.

    Each descendant holding such a row also gets one ``group.updated`` (#3070):
    the same role change can change whether that row still raises the user
    above what they inherit, so the group's ``custom_direct_count`` ("Custom
    (+N direct)") changes too. The payload is built like the admin ownership
    transfer's (``annotate_group_counts``, full detail for the group's own
    channel, no viewer fields), one per group, within the same frame cap.
    Each such group's parent gets its own ``group.updated`` too (#3081): it
    lists that group among its subgroups with the same count, and its page
    refetches them, and its History tab, on that frame. So does the parent
    of ``group_id`` itself, even when ``group_id`` has no subgroups: the
    change is on ``group_id``'s own membership, so its own count, which that
    parent lists, can change as well. A top-level ``group_id`` has no parent
    and sends no such frame. That parent is listed first, so the cap never
    drops it in favor of a deeper group.
    """
    from .models import _GROUP_TRAVERSAL_MAX_DEPTH, Group, GroupMembership
    from .serializers import direct_member_frame

    try:
        own_parent_id = Group.objects.filter(pk=group_id).values_list("parent_id", flat=True).first()
        seen = {group_id}
        parent_of = {}
        frontier = [group_id]
        for _ in range(_GROUP_TRAVERSAL_MAX_DEPTH):
            level = []
            for gid, pid in Group.objects.filter(parent_id__in=frontier).values_list("id", "parent_id"):
                if gid not in seen:
                    level.append(gid)
                    parent_of[gid] = pid
            if not level:
                break
            seen.update(level)
            frontier = level
        seen.discard(group_id)
        memberships = list(
            GroupMembership.objects.filter(user_id=user_id, group_id__in=seen)
            .select_related("user", "group").order_by("group_id")[:INHERITED_ROW_FANOUT_MAX]
        ) if seen else []
        frames = [(m.group_id, direct_member_frame(m)) for m in memberships]
        changed = sorted({gid for gid, _ in frames})
        # Each changed group's parent lists it among its subgroups with the
        # same count (#3081): its page refetches them on its own
        # group.updated. A parent already in ``changed`` gets that frame
        # anyway; the cap bounds the rest like the frames above.
        parents = sorted({parent_of[gid] for gid in changed} - set(changed))
        # ``group_id``'s own parent lists ``group_id`` with its own count,
        # which this membership change can alter (#3081). It is an ancestor,
        # so never in ``changed`` or ``parents`` (both lie at or below
        # ``group_id``): no channel gets two frames. First, so the cap keeps it.
        head = [own_parent_id] if own_parent_id is not None else []
        group_frames = _descendant_group_frames(
            (head + changed + parents)[:INHERITED_ROW_FANOUT_MAX]
        )
    except Exception as exc:  # noqa: BLE001 — best-effort, see docstring
        logger.warning(
            "group member direct-row fan-out dropped: group_id=%s error=%s", group_id, type(exc).__name__,
        )
        return
    for gid, frame in frames:
        broadcast_group_event(gid, EVT_MEMBER_UPDATED, frame, actor_id=actor_id)
    for gid, payload in group_frames:
        broadcast_group_event(gid, EVT_GROUP_UPDATED, payload, actor_id=actor_id)


def broadcast_move_parents_updated(
    old_parent_id: int | None,
    new_parent_id: int | None,
    *,
    actor_id: int | None = None,
    moved_group_id: int | None = None,
) -> None:
    """Publish ``group.updated`` to the old and the new parent of a moved group (#3081).

    Each parent's page lists the moved group among its subgroups, with its
    "Custom (+N direct)" count, and shows the move in its History tab (the
    History reads rows whose ``from_parent`` or ``to_parent`` is the group).
    The frame is each parent's own payload (its ``subgroup_count`` changed),
    built like the descendants' frames of #3070: full detail for the group's
    own channel, no viewer fields. A top-level side (``None``) sends nothing.
    The moved group's own frame is sent by ``reparent_group``'s caller
    (#3031).

    With ``moved_group_id``, each group strictly below the moved group that
    has subgroups of its own gets one too (#3149): a move changes the
    inheritance chain of every group in the moved subtree, so each one's
    ``custom_direct_count`` can change, and a group with subgroups lists
    those counts in its "Subgroups below" list. A subtree group with no
    subgroups lists no such count and gets no frame. The two parents come
    first, then the subtree groups by depth and id, and the whole list is cut
    at ``INHERITED_ROW_FANOUT_MAX`` frames, like the member-change fan-outs,
    so the cap never drops a parent in favor of a deeper group. The walk
    stops at the same depth cap as ``Group.ancestors()``.
    Call post-commit (``reparent_group`` registers it with ``on_commit``);
    best-effort, like the other post-commit fan-outs here.
    """
    parents = sorted({gid for gid in (old_parent_id, new_parent_id) if gid is not None})
    ids = parents
    subtree = []
    if moved_group_id is not None:
        # Its own try: a failed walk must not cost the two parent frames,
        # which do not depend on it (#3081).
        try:
            subtree = _moved_subtree_listing_groups(moved_group_id, exclude=set(parents))
        except Exception as exc:  # noqa: BLE001 — best-effort, see docstring
            logger.warning(
                "group move subtree frames dropped: group_id=%s error=%s", moved_group_id, type(exc).__name__,
            )
    try:
        if subtree:
            ids = parents + subtree
            if len(ids) > INHERITED_ROW_FANOUT_MAX:
                # The walk stops early once past the cap, so the full total is
                # unknown; say only that the bound was reached.
                logger.warning(
                    "group move subtree frames capped: group_id=%s sent=%s",
                    moved_group_id,
                    INHERITED_ROW_FANOUT_MAX,
                )
                ids = ids[:INHERITED_ROW_FANOUT_MAX]
        if not ids:
            return
        # _descendant_group_frames reads in pk order; send in ``ids`` order
        # (parents, then the subtree by depth), as documented.
        by_id = dict(_descendant_group_frames(ids))
        frames = [(gid, by_id[gid]) for gid in ids if gid in by_id]
    except Exception as exc:  # noqa: BLE001 — best-effort, see docstring
        # Up to 500 ids since #3149: log the first few and the count.
        logger.warning(
            "group move parent frames dropped: group_ids=%s count=%s error=%s",
            ids[:10], len(ids), type(exc).__name__,
        )
        return
    for gid, payload in frames:
        broadcast_group_event(gid, EVT_GROUP_UPDATED, payload, actor_id=actor_id)


def _moved_subtree_listing_groups(moved_group_id, *, exclude=frozenset()):
    """Ids of the groups strictly below ``moved_group_id`` that have subgroups (#3149).

    Breadth-first, one query per level, so the result is ordered by depth and
    then by id. A group has subgroups exactly when it is the parent of a row
    on the next level, so each level's query also names the listing groups of
    the level above. The walk stops at ``_GROUP_TRAVERSAL_MAX_DEPTH`` levels
    and once it has more than ``INHERITED_ROW_FANOUT_MAX`` ids, since the
    caller cuts the list there anyway. The moved group itself is left out: it
    gets its own ``group.updated`` from the move's caller (#3031).
    """
    from .models import _GROUP_TRAVERSAL_MAX_DEPTH, Group

    seen = {moved_group_id}
    listing = []
    frontier = [moved_group_id]
    for _ in range(_GROUP_TRAVERSAL_MAX_DEPTH):
        rows = [
            (gid, pid)
            for gid, pid in Group.objects.filter(parent_id__in=frontier).values_list("id", "parent_id")
            if gid not in seen
        ]
        if not rows:
            break
        listing.extend(sorted({pid for _, pid in rows} - {moved_group_id} - set(exclude)))
        if len(listing) > INHERITED_ROW_FANOUT_MAX:
            break
        frontier = sorted(gid for gid, _ in rows)
        seen.update(frontier)
    return listing


def _descendant_group_frames(group_ids):
    """``[(group_id, group.updated payload)]`` for ``group_ids``, in one annotated read (#3070).

    Serialized as one list, loaded like the subgroups listing: the full parent
    chain (the health walk and the access resolver read it), labels, the
    member preview, and the list serializer's shared health map and single
    ``managed_by`` provider call. Up to ``INHERITED_ROW_FANOUT_MAX`` groups,
    so a per-group query here would cost hundreds on the request thread.
    """
    if not group_ids:
        return []
    from django.db.models import BooleanField, Value

    from .counts import annotate_group_counts, prefetch_member_preview
    from .models import Group
    from .serializers import _PARENT_CHAIN_RELATED, GroupSerializer, full_group_access

    groups = list(
        prefetch_member_preview(
            annotate_group_counts(
                Group.objects.select_related("owner", "health_status_changed_by", *_PARENT_CHAIN_RELATED)
                .prefetch_related("labels")
            )
            .annotate(_is_starred=Value(False, output_field=BooleanField()))
            .filter(pk__in=group_ids)
            .order_by("pk")
        )
    )
    # Full detail: each payload goes to that group's own channel, whose
    # subscribers are its members; there is no request viewer here.
    data = GroupSerializer(groups, many=True, context={"group_access": full_group_access}).data
    return [(g.pk, payload) for g, payload in zip(groups, data)]
