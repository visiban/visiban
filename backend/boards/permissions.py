import inspect
import logging

from django.conf import settings
from django.db.models import Exists, OuterRef, Q

from rest_framework.permissions import BasePermission

from .broadcast import (
    EVT_BOARD_CREATED,
    EVT_BOARD_STAR_CHANGED,
    EVT_BOARD_UPDATED,
    EVT_CARD_EXTENSION_CHANGED,
    EVT_CARD_PARENT_CHANGED,
    EVT_MEMBER_ADDED,
    EVT_MEMBER_UPDATED,
    EVT_SAVED_FILTER_CREATED,
    EVT_SAVED_FILTER_DELETED,
    EVT_SHARE_LINK_UPDATED,
    EVT_SWIMLANE_CUSTOM_FIELD_BULK_UPDATED,
    EVT_SWIMLANE_CUSTOM_FIELD_CREATED,
    EVT_SWIMLANE_CUSTOM_FIELD_REORDERED,
    EVT_SWIMLANE_CUSTOM_FIELD_UPDATED,
    EVT_WEBHOOK_CHANGED,
)
from .models import THRESHOLD_DEFAULTS, Board, BoardMembership

# groups.broadcast imports only this app's broadcast registry (already loaded
# above), so this import cannot cycle.
from groups.broadcast import EVT_GROUP_CREATED, EVT_GROUP_UPDATED

logger = logging.getLogger(__name__)

SITE_ADMIN = "site_admin"

# Roles that may see ``is_moderator`` on every row of a ``member.*`` payload,
# regardless of whose row it is. Below this, a viewer may still see the flag on
# their OWN row — that self-row exception lives in ``moderator_field_visible()``
# below, not here. Nothing should compare a role against this tuple directly to
# decide visibility; call ``moderator_field_visible()`` instead, or the self-row
# case silently regresses to the old #920 behavior (#1191).
ROLES_WITH_MODERATOR_VISIBILITY = (BoardMembership.Role.ADMIN, SITE_ADMIN)

# Event types whose payload carries ``is_moderator`` (and, since #1290,
# ``is_site_admin``). Kept beside the role tuple so adding a new member event
# forces a look at the gates that protect it.
MODERATOR_BEARING_EVENTS = (EVT_MEMBER_ADDED, EVT_MEMBER_UPDATED)


def moderator_field_visible(role, viewer_user_id, subject_user_id):
    """Return True if a ``member.*`` row's ``is_moderator`` may be shown.

    This is the single rule (#920/#1173/#1191): a non-admin viewer sees the
    flag on their OWN row (they need it to know whether their moderator
    entitlement is active) but not on anyone else's (moderator status is
    internal trust signal). Admin/site_admin viewers always see it, on every
    row. Four surfaces call this function rather than restating the rule:

    - ``BoardFullSerializer.get_members()`` — ``/full/`` members array
    - ``BoardMembershipSerializer.to_representation`` — REST members POST response
    - ``BoardConsumer.board_event`` — ``member.added``/``member.updated`` WS frames
      (filters per subscriber because the serializer has no recipient)
    - ``BoardEventSerializer.to_representation`` — board change-feed replay
      (filters per reader for the same reason)

    A fifth reader of ``is_moderator`` must call this helper rather than
    reimplement the self-row check or compare a role against
    ``ROLES_WITH_MODERATOR_VISIBILITY`` directly — that is exactly the gap
    #1191 closed on the WS/feed surfaces after #1173 fixed only ``/full/``.

    ``viewer_user_id`` / ``subject_user_id`` are plain ints (or None) rather
    than User instances so every caller — the WS consumer (scope user),
    the change-feed serializer (context reader id), and any future reader —
    can pass what it already has without an extra lookup. Either side being
    unresolvable (anonymous viewer, malformed payload) fails closed: no match,
    no reveal.
    """
    if role in ROLES_WITH_MODERATOR_VISIBILITY:
        return True
    return (
        viewer_user_id is not None
        and subject_user_id is not None
        and viewer_user_id == subject_user_id
    )


# Roles that may see a ``member.*`` row's ``is_site_admin`` flag (#1290).
ROLES_WITH_SITE_ADMIN_FLAG_VISIBILITY = (BoardMembership.Role.ADMIN, SITE_ADMIN)


def site_admin_field_visible(role):
    """Return True if a ``member.*`` row's ``is_site_admin`` may be shown.

    The flag exists so the member-management UI can lock a row's role and
    remove controls on exactly the rows the members endpoints refuse to touch
    (a site-admin target, unless the caller is a site admin too) — the server
    keys that check on ``User.is_site_admin``, not on the resolved board role,
    so the UI needs the same signal (#1290). Only board admins and site admins
    render those controls, so only they receive the flag; for everyone else
    it stays private, like it is on ``BoardUserSerializer``. There is no
    self-row exception: a user's own site-admin status comes from
    ``/auth/me/``.

    Called by the same surfaces as ``moderator_field_visible()`` (the
    ``/full/`` members array, the WS consumer, and the change feed), which is
    why it lives beside it. The members POST response and the ``member.*``
    event payload additionally omit the flag whenever the caller is not a site
    admin (``BoardViewSet.members``, #1706), whatever the reader's role, and
    ``/full/`` further limits it with ``site_admin_roster_visible()`` (#1714).
    An unknown role (``None``) fails closed.
    """
    return role in ROLES_WITH_SITE_ADMIN_FLAG_VISIBILITY


def site_admin_roster_visible(role, viewer_is_site_admin):
    """Return True if the reader gets the instance-wide rows of ``/full/`` members (#1714).

    "Instance-wide" means these things in ``BoardFullSerializer.get_members()``:

    - the synthesized rows for ``can_access_all_content`` users who hold no
      role on the board (``role: "site_admin"``, ``id: null``),
    - ``is_site_admin`` on a row that has no membership row on this board
      (group-inherited, or an owner without a row), and
    - ``has_all_content_access`` (#1301), on any row.

    They describe the instance rather than the board, so only a reader who is
    a site admin in either sense gets them: a board role of ``site_admin``
    (``can_access_all_content``) or ``User.is_site_admin``. Every other reader
    gets the board's own members, and a board admin keeps ``is_site_admin``
    on rows backed by a membership, the only rows the member endpoints refuse
    to change for a caller who is not a site admin (#1706) and so the only
    rows the Members tab locks.

    ``viewer_is_site_admin`` is the reader's own ``User.is_site_admin``; pass
    ``False`` when it is unknown, so the rule fails closed.
    """
    return role == SITE_ADMIN or viewer_is_site_admin is True


def reads_all_content_access(user):
    """Return True if *user* may be told which accounts hold ``can_access_all_content``.

    The same readers as ``site_admin_roster_visible()``, asked of the account
    alone, for answers that are about a group and so have no board role: the
    group member list and the group move preview. Everyone else gets those
    answers by the roles the member list shows. An absent user fails closed.
    """
    return (
        getattr(user, "is_site_admin", False) is True
        or getattr(user, "can_access_all_content", False) is True
    )


# Roles that may see the ``invite`` object on a ``member.added`` payload (#1677).
ROLES_WITH_INVITE_FIELD_VISIBILITY = (BoardMembership.Role.ADMIN, SITE_ADMIN)


def invite_field_visible(role):
    """Return True if a ``member.added`` payload's ``invite`` may be shown (#1677).

    ``invite`` (``{id, created_by_id}``) exists so a board admin's open invite
    list can refetch when one of its invites is redeemed. The invite list is
    admin-only over REST, so only board admins and site admins receive the
    field; every other subscriber and feed reader gets the membership row
    without it. No self-row exception: the person who joined does not need to
    know which invite record admitted them. An unknown role (``None``) fails
    closed.

    Called by the WS consumer (per subscriber) and the change-feed serializer
    (per reader), the same two broadcast surfaces that apply
    ``site_admin_field_visible()``.
    """
    return role in ROLES_WITH_INVITE_FIELD_VISIBILITY


# Event types whose payload is one user's private state, keyed by
# ``data["user_id"]`` (#1677). They are published on shared channels so the
# owner's other tabs stay in sync, but only that user's sockets forward them,
# and the change feed returns them only to that user. Every writer of one of
# these must persist it with ``actor_id`` = the owning user: the feed's
# exclusion keys on that column.
PER_USER_EVENTS = frozenset({
    EVT_BOARD_STAR_CHANGED,
    EVT_SAVED_FILTER_CREATED,
    EVT_SAVED_FILTER_DELETED,
})


def per_user_event_visible(viewer_user_id, data):
    """Return True if a per-user event (``PER_USER_EVENTS``) may reach this viewer.

    True only when the payload's ``user_id`` is the viewer's own id. A missing
    or malformed ``user_id``, a non-dict payload, or an unknown viewer fails
    closed: the frame is not forwarded.
    """
    if viewer_user_id is None or not isinstance(data, dict):
        return False
    owner_id = data.get("user_id")
    return owner_id is not None and owner_id == viewer_user_id


# Event types that only board admins may receive at all (#1967). Unlike the
# per-field gates above, the whole frame is withheld from every other role:
# its payload is admin-only state (the public share link's on/off and expiry,
# which ``/full/`` nulls below admin; webhook settings, which are board-admin
# only on every transport, #2057), so there is nothing left to send once
# that state is removed. The board consumer drops the frame for a subscriber
# below admin, and the change feed excludes the rows for a reader below admin.
ADMIN_ONLY_EVENTS = frozenset({EVT_SHARE_LINK_UPDATED, EVT_WEBHOOK_CHANGED})

ROLES_WITH_ADMIN_ONLY_EVENT_VISIBILITY = (BoardMembership.Role.ADMIN, SITE_ADMIN)


def admin_only_event_visible(role):
    """Return True if an ``ADMIN_ONLY_EVENTS`` frame or feed row may reach this role.

    Admin and site_admin only, the roles that may enable or revoke the share
    link and that read its state on ``/full/``. An unknown role (``None``)
    fails closed. Called by the board consumer (per subscriber, with the
    re-resolved role) and the change-feed view (per reader).
    """
    return role in ROLES_WITH_ADMIN_ONLY_EVENT_VISIBILITY


# Event types whose payload is one or more swimlane field DEFINITIONS (#2217):
# one row for created / updated, ``{"swimlane_custom_fields": [row, ...]}`` for
# reordered / bulk_updated. ``deleted`` carries only a uid.
LANE_FIELD_DEFINITION_EVENTS = frozenset({
    EVT_SWIMLANE_CUSTOM_FIELD_CREATED,
    EVT_SWIMLANE_CUSTOM_FIELD_UPDATED,
    EVT_SWIMLANE_CUSTOM_FIELD_REORDERED,
    EVT_SWIMLANE_CUSTOM_FIELD_BULK_UPDATED,
})

# Roles that may see the threshold config of an admin-only swimlane field.
ROLES_WITH_ADMIN_ONLY_LANE_THRESHOLDS = (BoardMembership.Role.ADMIN, SITE_ADMIN)


def without_admin_only_lane_thresholds(definition, role, *, shareable_ids=None):
    """Return a serialized swimlane field *definition* as *role* may read it (#2217).

    A swimlane field marked ``is_admin_only`` keeps its values from everyone
    below board admin, but its definition (name, type, choices, the flag) has
    always reached every role, and the 1.x contract keeps it that way. Its
    thresholds say what the admins consider a bad value, so they follow the
    values: for a reader who is not admin / site_admin every threshold key
    (``THRESHOLD_DEFAULTS``, so a shape added later is covered too) is reset to
    its "off" value. The keys stay, so the shape is the same for every role.

    Fails closed (#1075): an unknown *role* (``None``) is a non-admin, and a
    definition that does not say ``is_admin_only: false`` is treated as
    admin-only.

    *shareable_ids* is for readers of STORED payloads (the change feed and the
    webhooks it feeds): the ids of the board's definitions that are not
    admin-only now. A row written while the field was shared must not replay
    its thresholds once the field is admin-only (or deleted), so a definition
    whose id is not in the set is redacted whatever the row's own flag says.
    ``None`` means the payload is live and its own flag is current.
    """
    if role in ROLES_WITH_ADMIN_ONLY_LANE_THRESHOLDS or not isinstance(definition, dict):
        return definition
    shared = definition.get("is_admin_only") is False
    if shared and shareable_ids is not None:
        # Any stored shape may be replayed: a non-int (even unhashable) id is
        # not a match rather than an error.
        pk = definition.get("id")
        shared = isinstance(pk, int) and not isinstance(pk, bool) and pk in shareable_ids
    if shared:
        return definition
    return {
        key: THRESHOLD_DEFAULTS[key] if key in THRESHOLD_DEFAULTS else value
        for key, value in definition.items()
    }


def without_admin_only_lane_threshold_config(event_type, data, role, *, shareable_ids=None):
    """:func:`without_admin_only_lane_thresholds` for a board event's ``data`` (#2217).

    Covers both payload shapes of :data:`LANE_FIELD_DEFINITION_EVENTS`; any
    other event is returned unchanged. Called by the WS consumer (per
    subscriber) and the change-feed serializer (per reader, which is also what
    webhooks deliver).
    """
    if event_type not in LANE_FIELD_DEFINITION_EVENTS or not isinstance(data, dict):
        return data
    rows = data.get("swimlane_custom_fields")
    if isinstance(rows, list):
        return {
            **data,
            "swimlane_custom_fields": [
                without_admin_only_lane_thresholds(row, role, shareable_ids=shareable_ids)
                for row in rows
            ],
        }
    return without_admin_only_lane_thresholds(data, role, shareable_ids=shareable_ids)


def is_sibling_frame(event_type, data):
    """True for the ``card.parent_changed {card_ids, siblings: true}`` frame (#2443)."""
    return event_type == EVT_CARD_PARENT_CHANGED and isinstance(data, dict) and data.get("siblings") is True


def audience_gate(event_type, data, audience_board_id):
    """Whether a board frame is gated to a second board, and which one (#2443).

    Returns ``(gated, board_id)``. ``gated`` is True for a frame published
    with an ``audience_board_id`` (it rides beside the envelope on the
    channel-layer message, never on the wire) and, whatever the message
    carries, for the sibling frame (:func:`is_sibling_frame`). A gated frame
    may reach a subscriber only if that subscriber has a role on
    ``board_id``. ``board_id`` is ``None`` when the frame is gated but the
    audience is absent or not a positive integer id: the caller must then drop
    the frame for everyone (fail closed, #1075), never forward it.
    """
    must_gate = is_sibling_frame(event_type, data)
    if audience_board_id is None and not must_gate:
        return False, None
    valid = (
        isinstance(audience_board_id, int) and not isinstance(audience_board_id, bool) and audience_board_id > 0
    )
    return True, (audience_board_id if valid else None)


# Board frames that reach a subscriber only by role, judged against the
# ``audience_min_role`` published beside the envelope (#2452). Unlike
# ADMIN_ONLY_EVENTS the role is per frame: an extension declares its own
# ``min_role``. Broadcast only: the change feed and webhooks cannot judge it, so
# no row is written and ``webhooks.models`` does not offer these types.
ROLE_GATED_EVENTS = frozenset({EVT_CARD_EXTENSION_CHANGED})


def role_audience_visible(event_type, audience_min_role, role):
    """True if a frame gated by ``audience_min_role`` may reach a subscriber holding *role* (#2452).

    A frame outside ``ROLE_GATED_EVENTS`` that names no audience is not gated.
    Every other case fails closed (#1075): a gated event with the audience
    absent or not a role on the ladder, and an absent or unknown *role*, are
    dropped, never forwarded.
    """
    from .invites import ROLE_RANK  # invites imports this module

    if audience_min_role is None and event_type not in ROLE_GATED_EVENTS:
        return True
    needed = ROLE_RANK.get(audience_min_role) if isinstance(audience_min_role, str) else None
    return needed is not None and ROLE_RANK.get(role, 0) >= needed


# Event types whose payload is built by a serializer running in the ACTING
# user's request context, so ``is_starred`` in it is the actor's own star state
# (#1705, after #1559). The field stays in the payload (1.x WebSocket contract:
# no field is removed) but is sent only to the user it belongs to: the board and
# group consumers omit it for every other subscriber, and the change feed omits
# it for every other reader, the same per-recipient omission ``is_moderator``
# gets on ``member.*`` events. Matched against the actor recorded beside the
# frame (``actor_id`` on the channel-layer message, never on the wire) or on the
# feed row (``BoardEvent.actor_id``).
ACTOR_SCOPED_FIELD_EVENTS = frozenset({
    EVT_BOARD_CREATED, EVT_BOARD_UPDATED, EVT_GROUP_CREATED, EVT_GROUP_UPDATED,
})

# The per-user fields those payloads carry. Add the next one here.
ACTOR_SCOPED_FIELDS = frozenset({"is_starred"})


def actor_scoped_fields_visible(viewer_user_id, actor_id):
    """Return True if the actor's per-user fields may be shown to this viewer.

    True only when the viewer is the acting user. An unknown actor (a frame
    published without one, a feed row whose ``actor_id`` is null) or an
    unknown viewer fails closed: the fields are omitted.
    """
    return viewer_user_id is not None and actor_id is not None and viewer_user_id == actor_id


def without_actor_scoped_fields(event_type, data, viewer_user_id, actor_id):
    """Return *data* with ``ACTOR_SCOPED_FIELDS`` omitted unless the viewer is the actor.

    The single rule for ``ACTOR_SCOPED_FIELD_EVENTS`` (#1705). Called by both
    consumers (per subscriber) and ``BoardEventSerializer`` (per feed reader),
    so the socket and the feed cannot disagree. Any other event type, a
    non-dict payload, or a payload without those keys is returned unchanged.
    Only top-level keys are dropped. The keys are omitted rather than nulled:
    a client merging the payload keeps the value it already holds.
    """
    if (
        event_type not in ACTOR_SCOPED_FIELD_EVENTS
        or not isinstance(data, dict)
        or ACTOR_SCOPED_FIELDS.isdisjoint(data)
        or actor_scoped_fields_visible(viewer_user_id, actor_id)
    ):
        return data
    return {k: v for k, v in data.items() if k not in ACTOR_SCOPED_FIELDS}

# Maximum number of ancestor levels walked during group-based permission checks.
# The cap exists to prevent unbounded query chains on deeply nested group trees
# (e.g. a cycle caused by a data bug, or a legitimate but very deep hierarchy).
# Six levels is generous for real-world usage; if a hierarchy legitimately
# exceeds this depth, memberships at levels 7+ will not be honored and a
# warning will be emitted so operators can detect the truncation.
_GROUP_TRAVERSAL_MAX_DEPTH = 6

# select_related path that pre-loads the whole group ancestor chain the role
# ladder walks, so the in-Python traversal below never triggers a lazy FK fetch.
# Callers of get_board_roles() should apply this to their queryset; without it
# the walk is an N+1 across the ancestor levels of every board.
GROUP_ANCESTOR_SELECT_RELATED = "__".join(
    ["group"] + ["parent"] * _GROUP_TRAVERSAL_MAX_DEPTH
)


# ---------------------------------------------------------------------------
# Role precedence ladder
#
# The ladder itself lives in the three helpers below so that the single-board
# and bulk resolvers cannot drift apart (#1107). Before this split,
# mcp_server/tools.py::_resolve_roles carried a second copy of the precedence
# rules with a "must be kept in step with it" comment — an admission that
# nothing enforced it. Both public resolvers now delegate here; only the way
# they *load* memberships differs, which is the part that genuinely has to
# (one board at a time vs. batched), and which is why the helpers take their
# sources as arguments rather than querying.
# ---------------------------------------------------------------------------

def _role_before_groups(user, board, explicit_membership):
    """Apply the first three rungs of the ladder.

    Returns ``(role, decided)``. ``decided`` is False only when the answer
    depends on group-inherited access, which the two callers resolve
    differently.

    Caches a found membership on the board as ``_cached_membership`` so
    ``can_modify_others_content`` can reuse it without a second query — the
    same side effect ``get_board_role`` has always had. Consumers of that cache
    must confirm it belongs to the user they are asking about; see
    ``can_modify_others_content``.
    """
    # can_access_all_content wins outright. Note that is_site_admin alone does
    # NOT grant board access; it only gates the /api/admin/* routes.
    if user.can_access_all_content:
        return SITE_ADMIN, True
    # Board owner is implicitly ADMIN even without a BoardMembership row.
    if board.owner_id == user.id:
        return BoardMembership.Role.ADMIN, True
    # Explicit per-board membership decides before any group-inherited role. The
    # one exception, an admin of the board's groups, is ``explicit_board_role``.
    if explicit_membership is not None:
        # A stored role outside the allowed set resolves to no access rather
        # than being trusted: ``choices`` is not enforced on save, and the
        # ladder's comparisons treat unknown strings as meaningful. Checked
        # before caching so such a row is never reused downstream.
        if explicit_membership.role not in BoardMembership.Role.values:
            return None, True
        board._cached_membership = explicit_membership
        return explicit_membership.role, True
    return None, False


def _group_ancestor_ids(board):
    """Return the board's group ancestor ids, nearest first, capped at
    ``_GROUP_TRAVERSAL_MAX_DEPTH``.

    Relies on the ``group__parent__parent…`` select_related chain applied by
    ``get_board_for_user`` / ``GROUP_ANCESTOR_SELECT_RELATED``, so the
    ``.parent`` traversal hits the ORM cache rather than the database. Emits a
    warning when the chain is deeper than the cap so operators can detect that
    memberships at deeper levels were not evaluated.
    """
    if not board.group_id:
        return []
    ancestor_ids = []
    node = board.group
    depth = 0
    while node and depth < _GROUP_TRAVERSAL_MAX_DEPTH:
        ancestor_ids.append(node.pk)
        node = node.parent
        depth += 1
    if node is not None:
        logger.warning(
            "Group ancestry traversal capped at depth %d for board %s (group %s). "
            "Memberships at deeper levels were not evaluated.",
            _GROUP_TRAVERSAL_MAX_DEPTH,
            board.pk,
            board.group_id,
        )
    return ancestor_ids


def _stamp_resolved_role(board, user, role):
    """Record on the board instance which role was resolved, and for whom.

    Services accept an already-resolved role so an adapter that has just
    resolved it does not pay for it twice. That parameter is only safe if a
    wrong value cannot be believed, so the resolvers leave this memo behind and
    ``boards.services.cards._resolve_role`` refuses any role that does not
    match it — see that function. The memo carries the user id as well as the
    role, so neither another user's role nor another board's role can satisfy
    it.

    Set by the resolvers alone. It is a memo of work already done, never an
    input: a caller cannot widen its own access by supplying one, because a
    mismatch makes the service derive the role from the database instead.
    """
    board._resolved_role = (user.id, role)
    return role


def _highest_ancestor_role(ancestor_ids, group_roles):
    """Return the highest role the user holds in the board's group chain, or None.

    ``groups.roles.highest_group_role`` is the rule, shared with every other
    reader of a group role. It ignores a stored role outside the allowed set,
    the same as an out-of-set board membership role.
    """
    from groups.roles import highest_group_role

    return highest_group_role(ancestor_ids, group_roles)[0]


def _below_admin(role):
    """True for a valid stored board role under admin: the rows group admin can raise.

    None (no access, including a row whose role is outside the enum) is not one
    of them: a malformed row keeps granting nothing.
    """
    return role in BoardMembership.Role.values and role != BoardMembership.Role.ADMIN


def explicit_board_role(stored_role, group_role):
    """The role an explicit board row resolves to, given the user's group role.

    An explicit row may give a group member, collaborator or viewer more or
    less than their group role on one board. It never limits a group admin:
    they administer the group that holds the board, so a lower row written
    before they became one is not in effect while they are (the write side is
    the #1942 floor). None when the stored role is outside the enum.
    """
    if stored_role not in BoardMembership.Role.values:
        return None
    if group_role == BoardMembership.Role.ADMIN:
        return BoardMembership.Role.ADMIN
    return stored_role


def group_admin_exists(user, group_path):
    """``Exists``: *user* is an admin of the group at *group_path* or of an ancestor.

    Annotated onto a query that is made anyway, so the one question an explicit
    row leaves open costs no query of its own. *group_path* is the relation from
    the outer model to the board's group (``"group"``, ``"board__group"``). The
    columns cover the same capped chain ``_group_ancestor_ids`` walks.
    """
    from groups.models import GroupMembership

    in_chain, path = Q(), group_path
    for _ in range(_GROUP_TRAVERSAL_MAX_DEPTH):
        in_chain |= Q(group_id=OuterRef(f"{path}_id"))
        path = f"{path}__parent"
    return Exists(GroupMembership.objects.filter(in_chain, user=user, role=GroupMembership.Role.ADMIN))


def _is_group_admin_of_board(user, board, explicit_membership):
    """Whether *user* administers the board's group chain, from what is already loaded.

    Read from the annotation on the membership row, then from the one
    ``get_board_for_user`` leaves on the board (used only for the user it was
    made for), and by a query for a board loaded any other way.
    """
    known = getattr(explicit_membership, "_is_group_admin", None)
    if known is not None:
        return known
    user_id, known = getattr(board, "_group_admin_for", (None, None))
    if known is not None and user_id == user.id:
        return known
    return group_derived_board_role(user, board) == BoardMembership.Role.ADMIN


def group_derived_board_role(user, board):
    """Return the role *user* holds on *board* through group membership alone, or None.

    Ignores the owner, ``can_access_all_content`` and any explicit row, so a
    writer can ask what an explicit row would override (#1942). ``None`` when
    the board has no group or the user is in no ancestor group.
    """
    ancestor_ids = _group_ancestor_ids(board)
    if not ancestor_ids:
        return None
    from groups.models import GroupMembership

    group_roles = {
        gm.group_id: gm.role
        for gm in GroupMembership.objects.filter(group_id__in=ancestor_ids, user=user)
    }
    return _highest_ancestor_role(ancestor_ids, group_roles)


def group_derived_board_roles(users, board):
    """Bulk ``group_derived_board_role``: ``{user_id: role or None}`` in one query.

    The ancestor chain is read once and every user's group memberships come
    from a single query, so a 1000-name import into a group costs the same as
    one name. Each user goes through ``_highest_ancestor_role``, so the ladder
    and the fail-closed handling of an unknown stored role stay in one place.
    """
    result = {user.pk: None for user in users}
    ancestor_ids = _group_ancestor_ids(board)
    # Two guards and not `a or b`: `or` -> `and` is an equivalent mutant (an
    # empty `__in=[]` raises EmptyResultSet inside Django, so the lookup below
    # issues no query and returns no rows), and one guard per input keeps every
    # remaining mutant observable.
    if not ancestor_ids:
        return result
    if not result:
        return result
    from groups.models import GroupMembership

    per_user = {}
    for user_id, group_id, role in GroupMembership.objects.filter(
        group_id__in=ancestor_ids, user_id__in=list(result)
    ).values_list("user_id", "group_id", "role"):
        per_user.setdefault(user_id, {})[group_id] = role
    for user_id, group_roles in per_user.items():
        result[user_id] = _highest_ancestor_role(ancestor_ids, group_roles)
    return result


def get_board_role(user, board):
    """Return the effective role of *user* on *board*, or None if they have no access.

    Precedence (highest to lowest):
      1. can_access_all_content — always return SITE_ADMIN regardless of explicit membership.
         Note: is_site_admin alone does NOT grant board access; it only gates the /api/admin/* routes.
      2. Board owner — implicitly ADMIN even without a BoardMembership row.
      3. Explicit BoardMembership — takes priority over a group-inherited role, higher
         or lower, except that an admin of the board's groups stays admin
         (``explicit_board_role``).
      4. Group-inherited — walk up the group ancestor chain (capped at
         _GROUP_TRAVERSAL_MAX_DEPTH levels to prevent runaway queries on deep
         trees) and return the highest role found (``groups.roles``).

    Returns None if the user has no access at any level.

    The ladder itself is in ``_role_before_groups`` / ``_group_ancestor_ids`` /
    ``_highest_ancestor_role``, shared with ``get_board_roles``. What is local
    to this function is only *how* the two membership sources are loaded: one
    board's explicit membership from the prefetch cache or a single live query,
    and the group memberships scoped to that board's ancestors.
    """
    # Explicit per-board membership: use the prefetch cache populated by
    # get_board_for_user() when available to avoid a redundant live query on
    # every board-scoped request.
    explicit = None
    prefetched = getattr(board, "_prefetched_memberships", None)
    if prefetched is not None:
        for m in prefetched:
            if m.user_id == user.id:
                explicit = m
                break  # pragma: no mutate -- equivalent for any production input: a user has at most one membership per board
        # Not found in the prefetched list — no explicit per-board membership.
    elif not user.can_access_all_content and board.owner_id != user.id:
        # Only worth a query when the first two rungs cannot already decide it.
        rows = board.memberships
        if board.group_id:
            rows = rows.annotate(_is_group_admin=group_admin_exists(user, "board__group"))
        try:
            explicit = rows.get(user=user)
        except BoardMembership.DoesNotExist:
            explicit = None

    role, decided = _role_before_groups(user, board, explicit)
    if decided:
        if board.group_id and _below_admin(role) and _is_group_admin_of_board(user, board, explicit):
            role = BoardMembership.Role.ADMIN
        return _stamp_resolved_role(board, user, role)

    ancestor_ids = _group_ancestor_ids(board)
    if not ancestor_ids:
        return _stamp_resolved_role(board, user, None)

    # Load all matching memberships in one round-trip. Scoped to this board's
    # ancestors rather than to every group the user belongs to, because this
    # resolver runs on the hot single-board path.
    from groups.models import GroupMembership

    group_roles = {
        gm.group_id: gm.role
        for gm in GroupMembership.objects.filter(
            group_id__in=ancestor_ids, user=user
        )
    }
    return _stamp_resolved_role(
        board, user, _highest_ancestor_role(ancestor_ids, group_roles)
    )


def get_board_roles(user, boards):
    """Return ``{board_id: effective_role_or_None}`` for *boards* in bulk.

    Same precedence as :func:`get_board_role` — it shares the ladder helpers —
    but resolves an arbitrary number of boards in a **fixed two queries** (zero
    for a ``can_access_all_content`` user) instead of one to several per board.

    Use this wherever a role is needed for a *list* of boards. Calling
    ``get_board_role`` in a loop is an N+1 on any board that derives its role
    from a group, and re-implementing the ladder to avoid that is how
    ``mcp_server/tools.py::_resolve_roles`` came to carry a second copy of
    these rules (#1107).

    *boards* must be loaded with :data:`GROUP_ANCESTOR_SELECT_RELATED` applied
    (``get_board_for_user`` already does the equivalent). Without it the
    ancestor walk lazily fetches each ``.parent`` and the N+1 this function
    exists to remove reappears one level down.

    A ``None`` value means the user has no access to that board at all — which
    is not the same as "not in the dict". Every board passed in gets a key.
    """
    boards = list(boards)
    if not boards:
        return {}

    # Short-circuit: a can_access_all_content user is SITE_ADMIN everywhere, so
    # neither membership lookup can change the answer.
    if user.can_access_all_content:
        return {
            board.pk: _stamp_resolved_role(board, user, SITE_ADMIN)
            for board in boards
        }

    from groups.models import GroupMembership

    # Two batched lookups replace what would otherwise be several queries per
    # board. Both are filtered to `user` before use, so a role can never be
    # read from another user's row.
    memberships_by_board = {
        m.board_id: m
        for m in BoardMembership.objects.filter(
            board__in=boards, user=user
        ).only("board_id", "user_id", "role", "is_moderator")
    }
    # Scoped to the user rather than to these boards' ancestors: one query for
    # the whole batch, where per-board ancestor scoping would need either one
    # query per board or an ancestor set assembled up front.
    group_roles = dict(
        GroupMembership.objects.filter(user=user).values_list("group_id", "role")
    )

    administers_a_group = GroupMembership.Role.ADMIN in group_roles.values()

    roles = {}
    for board in boards:
        role, decided = _role_before_groups(
            user, board, memberships_by_board.get(board.pk)
        )
        # The chain is walked only where it can matter: no explicit row, or a
        # row below admin while the user is an admin of some group.
        if not decided:
            role = _highest_ancestor_role(
                _group_ancestor_ids(board), group_roles
            )
        elif administers_a_group and _below_admin(role):
            role = explicit_board_role(
                role, _highest_ancestor_role(_group_ancestor_ids(board), group_roles)
            )
        roles[board.pk] = _stamp_resolved_role(board, user, role)
    return roles


def _is_demo_visitor(role, user):
    """True for the published hosted-demo account while DEMO_MODE is on (#1179).

    Every seeded demo card is created by the demo admin, so without this the
    ownership gate would let the visitor edit only cards they created. The
    carve-out lives HERE, keyed on the live setting, rather than as a seeded
    ``BoardMembership.is_moderator=True`` row: a persistent row would keep
    moderator rights if an operator ever turned DEMO_MODE off on the same
    database without reseeding, whereas this vanishes with the setting — the
    same "the deployment, not the account" principle as DemoModeMiddleware,
    which still refuses every write this could otherwise widen (deleting
    cards, comments, attachments). Scoped to a plain MEMBER so it can never
    lift a collaborator or viewer.
    """
    demo_mode = getattr(
        settings,
        "DEMO_MODE",
        False,  # pragma: no mutate -- equivalent for any production input: DEMO_MODE is always defined in settings, so the default is never read
    )
    if demo_mode is not True:
        return False
    published = (getattr(settings, "DEMO_LOGIN_USERNAME", "") or "").lower()
    if not published or role != BoardMembership.Role.MEMBER:
        return False
    # The `or` sits on the closing line, outside any pragma, so its mutants stay
    # tested; only the two never-read defaults are excluded.
    username = getattr(
        user,
        "username",
        "",  # pragma: no mutate -- equivalent for any production input: a real user always has a username, so the default is never read
    ) or (
        ""  # pragma: no mutate -- equivalent for any production input: a real user always has a non-empty username
    )
    return username.lower() == published


# Roles whose ``is_moderator`` flag is honored (#1944). The members endpoint
# refuses the flag on a collaborator or viewer, but the Django admin, a shell or
# a future writer can still store one; honoring it there would let a role that
# is deliberately read-only for cards delete other users' comments, attachments
# and checklist items. Gate on the stored role, not just "in the enum".
MODERATOR_ELIGIBLE_ROLES = (BoardMembership.Role.MEMBER, BoardMembership.Role.ADMIN)


def _moderator_flag_honored(membership):
    """True only for a moderator-flagged membership whose role may moderate."""
    return bool(membership.is_moderator) and membership.role in MODERATOR_ELIGIBLE_ROLES


def can_modify_others_content(board, role, user):
    """Return True if the user may edit/delete/archive content created by others.

    Admins, site admins, and board owners always can. Members with the
    ``is_moderator`` flag can (the flag counts only on a member or admin row;
    a stored collaborator/viewer flag is ignored, #1944). Regular members and
    collaborators cannot.

    Uses the membership cached by ``get_board_role`` when available to avoid a
    redundant database query.

    Note: board admins unconditionally return True here — they can edit or
    delete any card on the board regardless of who created it. This is
    intentional; the role table says "Member (own) / Admin (any)" for edit.

    Lives here rather than in ``boards.views._helpers`` (where it was defined
    until #1107) because it is an authorization predicate, and
    ``boards.services`` needs it — a service importing from the views package
    would invert the layering and risk an import cycle. ``boards.views._helpers``
    re-exports it under its old private name for existing callers.
    """
    if role in (BoardMembership.Role.ADMIN, SITE_ADMIN):
        return True
    if board.owner_id == user.id:
        return True
    if _is_demo_visitor(role, user):
        return True
    membership = getattr(board, "_cached_membership", None)
    # Verify whose membership the cache holds before trusting its moderator
    # flag. The prefetch branch below has always checked `user_id`; this branch
    # did not, which was safe only because exactly one board instance carried a
    # stamp at a time. `get_board_roles` now stamps a whole batch of boards in a
    # loop, so an unchecked fast path here would be a moderator-flag escalation
    # waiting for its first caller. On the hot path the ids match and this costs
    # nothing; on a mismatch we fall through to the scan and the live query,
    # which are correct rather than fast (security-review, #1107).
    if membership is not None and membership.user_id == user.id:
        return _moderator_flag_honored(membership)
    # _prefetched_memberships is loaded by get_board_for_user() — scan it first
    # before issuing a live query on every mutation request.
    prefetched = getattr(board, "_prefetched_memberships", None)
    if prefetched is not None:
        for m in prefetched:
            if m.user_id == user.id:
                return _moderator_flag_honored(m)
        return False
    try:
        membership = BoardMembership.objects.get(board=board, user=user)
        return _moderator_flag_honored(membership)
    except BoardMembership.DoesNotExist:
        return False


# Minimum board role for an ANALYTICS_EXTENSIONS panel that declares none
# (#1826). Admin, not viewer: the summary is readable by every member, and a
# panel written before min_role existed was trusted to gate on the caller's role
# itself. A panel that forgot to is exactly the leak this closes, so an
# undeclared panel is shown to the fewest roles until its author opts it in.
ANALYTICS_PANEL_DEFAULT_MIN_ROLE = BoardMembership.Role.ADMIN


def _declared_min_role(obj, label, default, attr="min_role"):
    """The role *obj* declared as *attr*, or *default* when absent/invalid (#1826, #2212, #2452).

    Shared by ANALYTICS_EXTENSIONS and CARD_DETAIL_EXTENSIONS so both registries
    fail closed the same way (Security Invariants Rule 12). *label* names the
    registry in the log line; the value itself is never logged, only its type.
    """
    from .invites import ROLE_RANK  # invites imports this module

    declared = getattr(obj, attr, None)
    if declared is None:
        return default
    if isinstance(declared, str) and declared in ROLE_RANK:
        return declared
    logger.warning(
        "%s callable %s.%s has an invalid %s (%s); treated as %s",
        label,
        getattr(obj, "__module__", "?"),
        getattr(obj, "__qualname__", type(obj).__name__),
        attr,
        type(declared).__name__,
        default,
    )
    return default


def _registered_for_role(registry, label, min_role_fn, role):
    """The entries of *registry* a caller with board *role* may run (Rule 12).

    A ``None`` or unknown *role* ranks below every entry and gets none (#1075).
    An entry whose ``min_role`` cannot be read (a raising property) is left
    out for everyone. The list is copied first, so an append during a request
    cannot change what this request iterates.
    """
    from .invites import ROLE_RANK  # invites imports this module

    caller_rank = ROLE_RANK.get(role, 0)
    if caller_rank <= 0:
        return []
    allowed = []
    for entry in list(registry):
        try:
            min_role = min_role_fn(entry)
        except Exception as exc:
            logger.warning(
                "%s callable %s.%s skipped: min_role unreadable (%s)",
                label,
                getattr(entry, "__module__", "?"),
                getattr(entry, "__qualname__", type(entry).__name__),
                type(exc).__name__,
            )
            continue
        if caller_rank >= ROLE_RANK[min_role]:
            allowed.append(entry)
    return allowed


def analytics_panel_min_role(panel_fn):
    """Return the minimum board role an ANALYTICS_EXTENSIONS callable declared (#1826).

    The declaration is a ``min_role`` attribute on the callable (see
    ``boards/hooks.py``). An absent or ``None`` value means
    ``ANALYTICS_PANEL_DEFAULT_MIN_ROLE``. A value outside the role ladder
    (``boards.invites.ROLE_RANK``: the four board roles plus ``site_admin``),
    including a non-string or a miscased role, is also treated as the default
    and logged, rather than rejected: registration is a bare ``list.append``
    that OSS cannot intercept, and a startup system check would not run under
    the ASGI/WSGI server, so the request is the only place that always sees the
    value. Treated as admin, the panel reaches board admins and site admins
    only, the same as a panel that declares nothing, and the summary stays up.
    """
    return _declared_min_role(panel_fn, "ANALYTICS_EXTENSIONS", ANALYTICS_PANEL_DEFAULT_MIN_ROLE)


def analytics_extensions_for_role(role):
    """Return the ANALYTICS_EXTENSIONS callables a caller with board *role* may run (#1826).

    *role* is the caller's resolved board role (``get_board_role``), the same
    value the summary view authorized the request with. A callable whose
    ``min_role`` ranks above it is left out, so the caller filters before any
    panel code runs and a panel above the caller's role is never invoked, not
    merely hidden. A ``None`` or unknown *role* ranks below every panel and
    gets none. A callable whose ``min_role`` cannot even be read (a raising
    property) is left out for everyone.

    Every surface that renders analytics panels must call this rather than
    iterate ``hooks.ANALYTICS_EXTENSIONS`` itself (Security Invariants Rule 12);
    ``boards/tests/test_analytics_panel_min_role_1826.py`` fails on a second
    reader of the list.
    """
    from . import hooks

    return _registered_for_role(
        hooks.ANALYTICS_EXTENSIONS, "ANALYTICS_EXTENSIONS", analytics_panel_min_role, role,
    )


# Same fail-closed default as analytics panels (#2212): an extension that
# declares no min_role reaches board admins and site admins only.
CARD_DETAIL_EXTENSION_DEFAULT_MIN_ROLE = BoardMembership.Role.ADMIN


def card_detail_extension_min_role(ext):
    """The minimum board role a CARD_DETAIL_EXTENSIONS entry declared (#2212).

    Absent, ``None`` or invalid means admin (fail closed), as for analytics.
    """
    return _declared_min_role(ext, "CARD_DETAIL_EXTENSIONS", CARD_DETAIL_EXTENSION_DEFAULT_MIN_ROLE)


def card_detail_extensions_for_role(role):
    """The CARD_DETAIL_EXTENSIONS entries a caller with board *role* may run (#2212).

    The only reader of ``hooks.CARD_DETAIL_EXTENSIONS`` (Security Invariants
    Rule 12); ``boards/tests/test_card_detail_extensions_2212.py`` fails on a
    second one. An entry above *role* is never called, not merely hidden.
    """
    from . import hooks

    return _registered_for_role(
        hooks.CARD_DETAIL_EXTENSIONS, "CARD_DETAIL_EXTENSIONS", card_detail_extension_min_role, role,
    )


def card_detail_extension_edit_min_role(ext):
    """The minimum board role that may edit *ext*'s section (#2452).

    ``edit_min_role`` absent, ``None`` or invalid means admin (fail closed). A
    role below member is raised to member and logged: viewers and
    collaborators edit no card content anywhere else. The answer is never below
    the extension's own ``min_role``, so nobody can edit a section they may not
    read. Raises whatever a broken attribute raises;
    :func:`card_detail_extension_editable_for_role` turns that into "nobody".
    """
    from .invites import ROLE_RANK  # invites imports this module

    # getattr with a default reads a property that raises AttributeError as
    # "not declared". Declared but unreadable must raise, not become admin.
    if inspect.getattr_static(ext, "edit_min_role", None) is not None:
        ext.edit_min_role  # noqa: B018
    declared = _declared_min_role(
        ext, "CARD_DETAIL_EXTENSIONS", CARD_DETAIL_EXTENSION_DEFAULT_MIN_ROLE, "edit_min_role",
    )
    if ROLE_RANK[declared] < ROLE_RANK[BoardMembership.Role.MEMBER]:
        logger.warning(
            "CARD_DETAIL_EXTENSIONS callable %s.%s declares an edit_min_role below member; treated as member",
            type(ext).__module__, type(ext).__qualname__,
        )
        declared = BoardMembership.Role.MEMBER
    return max(declared, card_detail_extension_min_role(ext), key=ROLE_RANK.__getitem__)


def card_detail_extension_editable_for_role(ext, role):
    """Whether a caller with board *role* may edit *ext*'s section (#2452, Rule 12).

    The role half only: ``services.card_extensions`` adds the own-content rule
    every card edit has. An absent or unknown *role*, or an ``edit_min_role``
    that cannot be read, is ``False`` (#1075).
    """
    from .invites import ROLE_RANK  # invites imports this module

    try:
        needed = card_detail_extension_edit_min_role(ext)
    except Exception as exc:
        logger.warning(
            "CARD_DETAIL_EXTENSIONS callable %s.%s is not editable: edit_min_role unreadable (%s)",
            type(ext).__module__, type(ext).__qualname__, type(exc).__name__,
        )
        return False
    return ROLE_RANK.get(role, 0) >= ROLE_RANK[needed]


def _subject_board(obj):
    """The Board a permission-class subject is, or points at; None if neither.

    Strict on type (#1075). The old ``getattr(obj, "board", obj)`` handed any
    object without a ``board`` attribute to ``get_board_role`` as if it were a
    board, so a ``Group`` (which also has ``owner_id`` and ``memberships``)
    would have been judged by its own owner and member rows. An unresolvable
    subject now resolves to None and the permission classes deny.
    """
    if isinstance(obj, Board):
        return obj
    board = getattr(obj, "board", None)
    return board if isinstance(board, Board) else None


class IsBoardMember(BasePermission):
    """Allow any board member (including owner and site admins).

    Denies when the subject is neither a Board nor an object with a ``board``
    (#1075): an unresolvable subject is never a pass.
    """
    def has_object_permission(self, request, view, obj):
        board = _subject_board(obj)
        if board is None:
            return False
        return get_board_role(request.user, board) is not None


class IsBoardAdminOrOwner(BasePermission):
    """Allow only board admins, site admins, or the owner.

    Denies on an unresolvable subject, as ``IsBoardMember`` does (#1075).
    """
    def has_object_permission(self, request, view, obj):
        board = _subject_board(obj)
        if board is None:
            return False
        role = get_board_role(request.user, board)
        return role in (BoardMembership.Role.ADMIN, SITE_ADMIN)
