import logging

import datetime

from django.db import transaction
from django.db.models import Case, Exists, IntegerField, OuterRef, Q, Subquery, Value, When

from rest_framework.generics import get_object_or_404
from django.utils import timezone
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import (
    OpenApiParameter, OpenApiResponse, PolymorphicProxySerializer, extend_schema, extend_schema_view, inline_serializer,
)
from rest_framework import serializers as drf_serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated, AllowAny

from accounts.permissions import INVITE_CREATE_SCOPES, TokenHasScope
from visiban.authorization import invite_creator_is_valid, principal_is_active
from visiban.pagination import OffsetCountPagination
from visiban.permissions import MustNotHavePendingPasswordChange, MustNotHavePendingUsernameChange
from visiban.request_shape import (
    OFFSET_QUERY_PARAMETER,
    coerce_int_id,
    optional_text,
    parse_offset,
    require_json_object,
)
from visiban.parsers import LimitedMultiPartParser
from visiban.utils import NetworkIdentThrottleMixin, get_client_ip
from rest_framework.response import Response
from rest_framework.throttling import AnonRateThrottle

from visiban.cache_outage import FailOpenUserRateThrottle
from rest_framework.views import APIView

from visiban.invite_email import InviteEmailBadRequestSerializer, InviteEmailErrorSerializer
from visiban.invite_recipient import (
    MISMATCH_CODE as RECIPIENT_MISMATCH_CODE,
    MISMATCH_DETAIL as RECIPIENT_MISMATCH_DETAIL,
    recipient_admits,
)
from . import broadcast as _group_broadcast
from .counts import annotate_group_counts, prefetch_member_preview
from .invite_registration import link_can_register, lock_invite_group
from .health import valid_health_status
from .health_history import history_page, record_health_change, record_if_changed
from .models import (
    GROUP_PARENT_CHAIN, Group, GroupFavorite, GroupHealthChange, GroupLabel, GroupMembership, GroupInviteLink,
    group_access_resolver, group_admin_resolver, group_role_resolver,
)
from .roles import GROUP_ROLE_RANK, highest_group_role
from .serializers import (
    _PARENT_CHAIN_RELATED, GroupSerializer, GroupDetailSerializer, GroupLabelSerializer, GroupMembershipSerializer, direct_member_frame,
    HealthHistorySerializer, HealthStatusChangeSerializer, HealthStatusWriteSerializer,
    GroupBoardDefaultsSerializer, GroupMemberRoleUpdateSerializer, full_group_access,
    GroupInviteLinkSerializer, GroupInviteLinkCreateSerializer, GroupInviteLinkEmailSerializer,
    GroupHistoryEntrySerializer,
    GroupMovePreviewSerializer, GroupMoveResultSerializer, GroupMoveWriteSerializer,
    _ALLOWED_PRIORITY_SLUGS, _MAX_ALLOWED_PRIORITIES_LENGTH,
)

# Module-level only for @extend_schema, which needs the class at class-body
# evaluation time (same reason boards/serializers.py imports GroupBriefSerializer
# module-level). Every runtime use inside the action bodies below still imports
# boards.serializers/.models lazily, so this does not change the app's
# dependency direction (groups still has no *runtime* import of boards) — it
# only makes the response type visible to schema generation.
from boards.permissions import reads_all_content_access
from boards.serializers import EXPAND_QUERY_PARAMETER as _EXPAND_QUERY_PARAMETER
from boards.serializers import BoardSerializer as _BoardSerializer
from accounts.serializers import BoardUserSerializer

logger = logging.getLogger(__name__)

# Request body of PATCH groups/{id}/members/{user_id}/ (#1783). Schema only:
# update_member validates `role` by hand against the same choices.
_GROUP_MEMBER_ROLE_REQUEST = {
    "type": "object",
    "properties": {
        "role": {"type": "string", "enum": list(GroupMembership.Role.values)},
    },
    "required": ["role"],
}

# The 400 bodies of PATCH/DELETE groups/{id}/members/{user_id}/ (#1825). The
# owner and last-active-admin refusals carry a string ``code`` (the 1.2
# ``{detail, code}`` error shape) so clients branch on it rather than on the
# prose. DELETE has no other 400, so ``code`` is required there; PATCH also
# answers 400 for an invalid ``role`` or a non-object body, which carry
# ``detail`` only, so ``code`` is optional on its component.
_MEMBER_REFUSED_CODE_HELP = (
    "`group_owner_protected`: the target is the group owner. "
    "`group_last_admin`: the target is the group's last active admin."
)
_GROUP_MEMBER_REMOVE_400 = OpenApiResponse(
    description="Removing the group owner or the group's last active admin is refused; nothing is written.",
    response=inline_serializer(
        name="GroupMemberRemoveRefused",
        fields={
            "detail": drf_serializers.CharField(),
            "code": drf_serializers.CharField(help_text=_MEMBER_REFUSED_CODE_HELP),
        },
    ),
)
_GROUP_MEMBER_ROLE_UPDATE_400 = OpenApiResponse(
    description=(
        "`role` is missing or invalid, the body is not a JSON object, or the change would "
        "demote the group owner or the group's last active admin (these two carry `code`). "
        "Nothing is written."
    ),
    response=inline_serializer(
        name="GroupMemberRoleUpdateRefused",
        fields={
            "detail": drf_serializers.CharField(),
            "code": drf_serializers.CharField(
                required=False,
                help_text="Present only on a refused demotion. " + _MEMBER_REFUSED_CODE_HELP,
            ),
        },
    ),
)


def _sanitize_group_allowed_priorities(value):
    """Bound and clean a group's allowed_priorities before copying it onto a new board.

    ``GroupSerializer.validate_allowed_priorities`` caps, dedupes, and validates
    every ``allowed_priorities`` value written through the API since #1169 — but
    a ``Group`` row saved *before* that validator existed can still hold raw,
    unbounded, undeduped, or invalid-slug data, and ``GroupViewSet.boards()``
    reads that field straight off the model via ``group.get_allowed_priorities()``,
    bypassing the validator entirely (#1187). Without this, a pre-#1169 group
    would keep propagating its bad data onto every new board created in it until
    the group itself is next saved through ``GroupSerializer``. Not a new attack
    surface introduced by #1169 — this is residual data hygiene on rows that
    predate the fix, so invalid entries are silently dropped instead of raising:
    this path creates a board, it doesn't validate a client-submitted group write.

    Slicing to the cap *before* iterating (rather than after) keeps this O(cap)
    even against a pathologically long stale row, mirroring the L1 hardening
    note in ``GroupSerializer.validate_allowed_priorities``.
    """
    if not isinstance(value, list):
        return []
    valid = set(_ALLOWED_PRIORITY_SLUGS)
    seen = set()
    deduped = []
    for p in value[:_MAX_ALLOWED_PRIORITIES_LENGTH]:
        if isinstance(p, str) and p in valid and p not in seen:
            seen.add(p)
            deduped.append(p)
    return deduped


# Group History (#3032): rows per page, and the undo refusals built in the view.
GROUP_HISTORY_LIMIT = 50
UNDO_NOT_ACTOR_CODE = "undo_not_actor"
MOVE_SAME_PARENT_CODE = "same_parent"
MOVE_SAME_PARENT_MESSAGE = "This group is already there."
UNDO_NOT_ACTOR_MESSAGE = "Only the person who made this move can undo it. Use Move back instead."
UNDO_PARENT_GONE_CODE = "undo_parent_gone"
UNDO_PARENT_GONE_MESSAGE = "The group this was moved from no longer exists."

# Pending emailed invite links per group (#731) — separate from the 5 shareable
# links, because each one is single-use and addressed to one person.
GROUP_MAX_PENDING_EMAILED_INVITES = 50


def _require_group_admin(user, group):
    """Raise PermissionDenied if user is not an admin of this group or any ancestor.

    Collects all ancestor PKs in a single traversal, then issues one batched
    membership query instead of one query per level to avoid N+1 on deep trees.
    Traversal is capped at _GROUP_TRAVERSAL_MAX_DEPTH levels.
    """
    from rest_framework.exceptions import PermissionDenied
    from django.utils.translation import gettext_lazy as _
    from .models import user_is_group_admin
    if user_is_group_admin(user, group):
        return
    raise PermissionDenied(_("You must be a group admin to perform this action."))


def _account_as_stored(user):
    """``user``'s active account row read now, or ``None`` when it is gone or inactive."""
    from django.contrib.auth import get_user_model

    return get_user_model().objects.filter(pk=getattr(user, "pk", None), is_active=True).first()


def require_group_admin_reread(user, group):
    """Judge ``user`` against ``group`` as both are stored now; return the account row.

    ``user_is_group_admin`` walks the ``parent`` chain cached on the instance
    it is given, so an instance loaded before a write transaction can name an
    ancestor the group has since left, and ``request.user`` carries the account
    flags read at authentication. The board placement paths and every write of
    a group's members or invites call this inside the transaction, after the
    group lock and before the write (security invariants, Rules 6 and 35), so a
    role or account change this request waited for is seen. It is a fresh read,
    not a lock: no account or membership row is locked while the group row is
    held, which keeps the order recorded in ``groups.services``.

    Raises 404 when the group is gone, and the group-admin 403 when the account
    is missing, inactive or no longer an admin of the group or an ancestor.
    """
    from rest_framework.exceptions import NotFound

    fresh = Group.objects.filter(pk=group.pk).first()
    if fresh is None:
        raise NotFound
    account = _account_as_stored(user)
    # None is not a group admin, so it gets the same 403.
    _require_group_admin(account, fresh)
    return account


def _is_owner_with_admin_membership(user, group):
    """True if ``user`` owns ``group`` and holds an admin membership on that group itself.

    Delete and ownership transfer are owner-only, and the owner must also hold
    the direct admin row a well-formed group always gives them (security
    invariants Rule 11). Ownership alone, or a membership on a descendant, is
    not enough: a group whose owner row was lost is repaired through the Rule 11
    repair path (a superuser's ownership transfer), not through the owner.
    """
    from .models import GroupMembership

    if group.owner_id != user.id:
        return False
    return GroupMembership.objects.filter(
        group=group, user=user, role=GroupMembership.Role.ADMIN,
    ).exists()


_SUBGROUP_DELETE_NEEDS_ABOVE = "You must also be an admin of a group above this subgroup to delete it."
_SUBGROUP_DELETE_NEEDS_TOP = (
    "This subgroup or one of its subgroups holds boards, so you must also be an admin of its "
    "top-level group to delete it. You can move the boards to a group above it first."
)


def _subgroup_delete_refusal(user, group, *, holds_boards):
    """Why ``user``'s standing above ``group`` does not allow deleting it, or None.

    The boards in a deleted subtree become personal, which ends the access of
    every group above it: the delete then needs what taking those boards out
    would (``user_may_end_group_access`` with no destination). A subtree with
    no boards ends nobody's access to a board, so the group's own place under
    its parent is all that goes, and admin above it is enough. A top-level
    group has no ancestors and nothing more to check than Rule 18's owner gate,
    which the caller runs first. An absent or anonymous user is refused (#1075).
    """
    from .models import user_may_end_group_access

    if user is None or not getattr(user, "is_authenticated", False):
        return _SUBGROUP_DELETE_NEEDS_ABOVE
    if group.parent_id is None:
        return None
    if not user_may_end_group_access(user, group, group.parent_id):
        return _SUBGROUP_DELETE_NEEDS_ABOVE
    if holds_boards and not user_may_end_group_access(user, group, None):
        return _SUBGROUP_DELETE_NEEDS_TOP
    return None


def require_group_admin_to_leave(user, group_id, destination_id=None):
    """Raise PermissionDenied unless ``user`` may take a board out of group ``group_id``.

    Detaching a board (to personal, or to another group) ends the inherited
    access of everyone in the group being left, so it needs the same standing
    as placing a board there: admin of that group or an ancestor, or
    all-content access. Board admin alone is not enough. ``None`` means the
    board is in no group, so nothing is being left.

    ``user_may_end_group_access`` decides where that admin role must be, from
    ``destination_id``, the group the board goes to: on a group that stays
    above the board, or on the top-level group when none does. The default, no
    destination (a personal board), is that last case, the strictest.

    Fails closed: an anonymous caller, or a group that cannot be read, is
    denied rather than skipped. The group is read again here, never taken from
    an instance loaded earlier, so a parent chain or role that changed since
    is judged as stored (security-invariants Rule 6).
    """
    from rest_framework.exceptions import PermissionDenied
    from django.utils.translation import gettext_lazy as _

    if group_id is None:
        return
    denied = PermissionDenied(_("You must be a group admin to remove a board from its group."))
    if user is None or not getattr(user, "is_authenticated", False):
        raise denied
    group = Group.objects.select_related(*_PARENT_CHAIN_RELATED).filter(pk=group_id).first()
    if group is None:
        raise denied
    _require_group_admin(user, group)
    from .models import user_may_end_group_access
    if not user_may_end_group_access(user, group, destination_id):
        raise PermissionDenied(
            _(
                "You must be an admin of a group that stays above this board, or of its "
                "top-level group when none does, to move it there."
            )
        )


def resolve_group_for_board_placement(user, group_id):
    """Return the group a board may be placed in, or raise.

    Placing a board in a group (move-group, board import) needs the same role
    as ``POST /groups/{id}/boards/``, so ``_require_group_admin`` is reused and
    the rules cannot drift. A group that does not exist, a malformed id, and a
    group the caller cannot see all answer the same 404; a visible group the
    caller does not administer answers 403, as the canonical endpoint does.
    """
    from django.http import Http404
    from .models import get_accessible_group_ids

    try:
        group_pk = int(group_id)
    except (TypeError, ValueError, OverflowError):
        raise Http404
    if not 0 < group_pk < 2**63:
        # Outside the primary key range: cannot match a group, and must not
        # reach the database as an out-of-range integer.
        raise Http404
    group = (
        Group.objects.filter(pk=group_pk, pk__in=get_accessible_group_ids(user))
        .select_related(*["__".join(["parent"] * d) for d in range(1, 7)])
        .first()
    )
    if group is None:
        raise Http404
    _require_group_admin(user, group)
    return group


def sender_is_group_admin(link) -> bool:
    """True when the invite link's creator is active and still administers the group.

    Re-checked at preview and join, not only at creation (#1490): a creator who
    was deactivated or demoted since minting the link must not keep adding
    people through it. Mirrors ``boards.invites.sender_is_board_admin``.
    Deactivation also revokes the link outright (``AdminUserDeactivateView``);
    this covers demotion and any path that leaves the link active.

    This is the group rule behind ``visiban.authorization.invite_creator_is_valid``;
    entry points (preview, join) call that, not this (#1517).
    """
    from rest_framework.exceptions import PermissionDenied

    # Memoized on the instance: the public preview also asks this through
    # ``link_can_register`` and the ancestor walk should run once per request.
    cached = getattr(link, "_sender_is_group_admin", None)
    if cached is not None:
        return cached
    creator = link.created_by
    result = False
    if principal_is_active(creator):
        try:
            _require_group_admin(creator, link.group)
            result = True
        except PermissionDenied:
            result = False
    link._sender_is_group_admin = result
    return result


def _require_group_member(user, group):
    """Raise PermissionDenied if user is not a member of this group or any ancestor.

    Collects all ancestor PKs in a single traversal, then issues one batched
    membership query instead of one query per level to avoid N+1 on deep trees.
    Traversal is capped at _GROUP_TRAVERSAL_MAX_DEPTH levels.
    """
    from rest_framework.exceptions import PermissionDenied
    from django.utils.translation import gettext_lazy as _
    from .models import user_has_group_access
    if user_has_group_access(user, group):
        return
    raise PermissionDenied(_("You must be a group member to perform this action."))


# Boards per transaction when a removed member's board sockets are evicted
# (#2624). See _evict_lost_board_access for the trade-off.
_EVICTION_CHUNK_SIZE = 50

# Most boards one group removal sends a board-channel ``member.removed`` to
# (#2624), like ``broadcast.INHERITED_ROW_FANOUT_MAX`` for the subgroup
# fan-out. The eviction runs in the request's post-commit callback, one feed
# row and one channel-layer publish per board, so a subtree with thousands of
# boards would hold the request for thousands of writes. Past the cap the
# remaining boards (by id) are not told: the removed user's sockets on them
# close at the consumer's periodic access re-check (docs/api/websocket-delivery.md,
# "Access re-check and eviction"), and other viewers' rosters converge on
# their next refetch. The skip is logged so an operator can see it.
BOARD_EVICTION_FANOUT_MAX = 500


def _subtree_group_ids(group_pk):
    """Return the ids of ``group_pk`` and every group below it, to the depth cap.

    Access inherited from a group reaches every board in its subtree, so a
    removal must consider boards placed under child groups too.
    """
    from .models import _GROUP_TRAVERSAL_MAX_DEPTH as _MAX_DEPTH

    subtree_ids = {group_pk}
    frontier = {group_pk}
    for _ in range(_MAX_DEPTH):
        if not frontier:
            break
        children = set(
            Group.objects.filter(parent__in=frontier)
            .exclude(id__in=subtree_ids)
            .values_list("id", flat=True)
        )
        subtree_ids |= children
        frontier = children
    return subtree_ids


def _inherited_only_board_ids(subtree_ids, user_id):
    """Boards in ``subtree_ids`` where ``user_id`` has no direct BoardMembership.

    A direct membership gives access whatever the group gives, so those boards
    can never lose access through a group removal. Excluding them is only a
    narrowing: the eviction still re-resolves every remaining board's role.
    """
    from boards.models import Board, BoardMembership

    direct = BoardMembership.objects.filter(
        board__group_id__in=subtree_ids, user_id=user_id
    ).values("board_id")
    return set(
        Board.objects.filter(group_id__in=subtree_ids)
        .exclude(id__in=direct)
        .values_list("id", flat=True)
    )


def _record_eviction_chunk(board_ids, user_id):
    """Persist and publish ``member.removed`` for one chunk of boards (#2624)."""
    from boards.broadcast import record_board_event

    # The eviction runs post-commit, so each chunk opens its own short
    # transaction rather than joining one that is already closed.
    with transaction.atomic():
        for bid in board_ids:
            record_board_event(bid, _group_broadcast.EVT_MEMBER_REMOVED, {"user_id": user_id})


def _evict_lost_board_access(user_id, group_pk, pre_read_board_ids):
    """Send ``member.removed`` to every board where a group removal ended access.

    Runs in the removal's ``on_commit`` callback, after the membership row is
    gone, so the role it resolves is the post-removal one.

    **Two reads, unioned (#2624).** ``pre_read_board_ids`` was read before the
    removal's transaction. A board placed under the subtree concurrently is
    missing from it, and moving that read inside the transaction would not
    help: the removal holds the group row ``FOR NO KEY UPDATE`` while placing a
    board takes only ``FOR KEY SHARE`` on its destination group, so the two do
    not conflict. Reading the subtree's boards again here, after commit, sees
    any placement that committed first. The pre-read is kept in the union so a
    board moved *out* of the subtree in the same window is still re-checked.
    A placement that commits after this read cannot grant access through the
    removed membership, which is already gone; any other access change it makes
    is backstopped by the consumer's periodic access re-check. Such a board
    can still receive a ``member.removed`` frame and feed row naming a user
    who never had access to it through this membership; that is harmless (the
    consumer closes only that user's sockets) and preferred to a missed
    eviction.

    **One role resolution.** The roles come from ``get_board_roles`` in a
    fixed number of queries, never ``get_board_role`` per board.

    **Fan-out cap, then chunks.** At most ``BOARD_EVICTION_FANOUT_MAX`` boards
    that lost access get a ``member.removed`` frame, the lowest ids first, as
    the subgroup fan-out caps itself at ``INHERITED_ROW_FANOUT_MAX``. The frame
    is the fast eviction path, not the only one: on a board past the cap the
    removed user's sockets close at the consumer's periodic access re-check
    (within about 7 seconds on a board with traffic, within about 30 seconds
    on a quiet one),
    which runs whether or not any frame is sent. The skip is logged with the
    group id and the counts only. Within the cap, at most
    ``_EVICTION_CHUNK_SIZE`` feed rows are written per transaction. Each feed
    INSERT takes its board's feed lock in shared mode until the transaction
    ends, so one transaction for the whole fan-out would hold every board's
    feed lock until the last write, and one transaction per board costs a
    commit round trip per board. Fifty bounds both.
    """
    from accounts.models import User
    from boards.models import Board
    from boards.permissions import GROUP_ANCESTOR_SELECT_RELATED, get_board_roles

    try:
        user = User.objects.get(pk=user_id)
    except User.DoesNotExist:
        return

    board_ids = set(pre_read_board_ids) | _inherited_only_board_ids(
        _subtree_group_ids(group_pk), user_id
    )
    if not board_ids:
        return
    roles = get_board_roles(
        user,
        Board.objects.filter(pk__in=board_ids).select_related(GROUP_ANCESTOR_SELECT_RELATED),
    )
    lost = sorted(bid for bid, role in roles.items() if role is None)
    if len(lost) > BOARD_EVICTION_FANOUT_MAX:
        logger.warning(
            "group member board eviction fan-out capped: group_id=%s boards=%s sent=%s",
            group_pk,
            len(lost),
            BOARD_EVICTION_FANOUT_MAX,
        )
        lost = lost[:BOARD_EVICTION_FANOUT_MAX]
    for start in range(0, len(lost), _EVICTION_CHUNK_SIZE):
        _record_eviction_chunk(lost[start:start + _EVICTION_CHUNK_SIZE], user_id)


def _revoke_lapsed_admin_invite_links(user, group=None):
    """Revoke ``user``'s unused invite links they can no longer administer (#1510).

    Called after the user's membership in ``group`` was removed or demoted, or
    (``group=None``) after a site flag that granted admin rights everywhere
    (``can_access_all_content``) was cleared. The join/preview recheck
    (``sender_is_group_admin``) already refuses such a link, but it would
    otherwise stay ``is_active`` — shown as active to other admins and counted
    toward the 5-active-link cap.

    Links are queried first, in one query: most users hold none, and this
    avoids walking the group subtree for them. With ``group`` set, only links
    on that group or a descendant qualify — judged from the loaded ancestor
    chain, since admin rights are inherited down the tree. A link is kept when
    the user still administers its group by another path (a direct admin row
    there or on another ancestor).

    Inherited admin rights are only honored within ``_GROUP_TRAVERSAL_MAX_DEPTH``
    (6) ancestor levels, the same cap as ``_require_group_admin``; an admin
    row further up the tree does not keep a link alive.

    Must run inside the caller's ``transaction.atomic()``; the
    ``invite_link.revoked`` broadcasts are deferred to ``on_commit``.
    Returns the ids of the groups it recorded one on.
    """
    from .models import _GROUP_TRAVERSAL_MAX_DEPTH

    links = list(
        GroupInviteLink.objects.select_for_update(of=("self",)).select_related(
            GROUP_PARENT_CHAIN,
        ).filter(created_by=user, is_active=True, used_at__isnull=True)
    )
    if group is not None:
        def _in_subtree(link_group):
            node, depth = link_group, 0
            while node and depth < _GROUP_TRAVERSAL_MAX_DEPTH:
                if node.pk == group.pk:
                    return True
                node = node.parent
                depth += 1
            return False

        links = [lk for lk in links if _in_subtree(lk.group)]
    if not links:
        return []
    # Revocation housekeeping only (#1517): this walk mirrors
    # sender_is_group_admin in bulk. Preview and join re-check through
    # visiban.authorization.invite_creator_is_valid, so drift here can leave a
    # link listed as active but cannot let it admit anyone.
    if user.is_active and getattr(user, "can_access_all_content", False):
        return []  # still passes _require_group_admin everywhere
    admin_group_ids = set(
        GroupMembership.objects.filter(
            user=user, role=GroupMembership.Role.ADMIN,
        ).values_list("group_id", flat=True)
    )

    def _still_admin(link_group):
        node, depth = link_group, 0
        while node and depth < _GROUP_TRAVERSAL_MAX_DEPTH:
            if node.pk in admin_group_ids:
                return True
            node = node.parent
            depth += 1
        return False

    lapsed = [(lk.pk, lk.group_id) for lk in links if not (user.is_active and _still_admin(lk.group))]
    if not lapsed:
        return []
    # used_at__isnull=True: a consumed single-use link keeps its history (#1445).
    GroupInviteLink.objects.filter(
        pk__in=[pk for pk, _ in lapsed], used_at__isnull=True,
    ).update(is_active=False)

    def _announce():
        from .broadcast import broadcast_group_event
        for link_id, group_id in lapsed:
            broadcast_group_event(group_id, _group_broadcast.EVT_INVITE_LINK_REVOKED, {"id": link_id})

    transaction.on_commit(_announce)
    return [group_id for _, group_id in lapsed]


def _subtree_board_ids(group_id):
    """Pks of the boards in *group_id* and every group under it."""
    from boards.models import Board

    from .services import _subtree_ids

    return list(
        Board.objects.filter(group_id__in=_subtree_ids(group_id)).values_list("pk", flat=True)
    )


def _revoke_lapsed_subtree_share_links(group_id):
    """Clear share links on the subtree's boards whose enabler lost admin standing (#1865).

    Called when the subtree moves under another parent: a group-derived admin
    role comes from the ancestor chain, which the move replaced. Returns the
    ids of the boards whose link it cleared (each recorded frames).
    """
    board_ids = _subtree_board_ids(group_id)
    if not board_ids:
        return []
    from boards.services.share_links import revoke_lapsed_share_links
    return revoke_lapsed_share_links(board_ids=board_ids)


def _revoke_lapsed_subtree_invite_links(group):
    """Revoke unused invite links in ``group``'s subtree whose creators lost admin (#1513).

    Run after a re-parent: admin rights are inherited down the tree, so a
    creator who administered a link's group only through the old ancestor chain
    no longer does. Delegates per creator to ``_revoke_lapsed_admin_invite_links``
    so there is a single definition of "still administers". Must run inside the
    caller's ``transaction.atomic()``. Returns the ids of the groups it recorded
    an ``invite_link.revoked`` on.
    """
    from .models import _GROUP_TRAVERSAL_MAX_DEPTH

    # Bound the scan to the moved subtree (one query per level, at most the
    # traversal depth) rather than loading every active link system-wide.
    # A link's group sits at most depth-1 levels below ``group`` for the
    # inherited-admin walk to reach it.
    subtree_ids = {group.pk}
    frontier = [group.pk]
    for _ in range(_GROUP_TRAVERSAL_MAX_DEPTH - 1):
        frontier = list(
            Group.objects.filter(parent_id__in=frontier).values_list("pk", flat=True)
        )
        if not frontier:
            break
        subtree_ids.update(frontier)
    creators = {
        link.created_by_id: link.created_by
        for link in GroupInviteLink.objects.select_related("created_by").filter(
            group_id__in=subtree_ids, created_by__isnull=False,
            is_active=True, used_at__isnull=True,
        )
    }
    framed_group_ids = []
    for creator in creators.values():
        framed_group_ids.extend(_revoke_lapsed_admin_invite_links(creator, group))
    return framed_group_ids


# ``get_queryset()`` reads ``starred`` by hand, so no filter backend publishes
# it (#2031). It is compared to the literal ``"true"`` (case-sensitive) and
# never reaches an ORM text lookup.
_GROUPS_STARRED_PARAMETER = OpenApiParameter(
    name="starred",
    type=OpenApiTypes.BOOL,
    location=OpenApiParameter.QUERY,
    required=False,
    description=(
        "`true` returns only the groups the requesting user has starred. "
        "Omitted or any other value returns every group the user can access."
    ),
)


# list is the inherited ModelViewSet action, so its schema is set here.

def _group_member_row(m, *, source, include_site_admin, include_all_content, inherited_role=None, include_is_active=False):
    """One row of ``GroupViewSet.members`` / ``members_paged`` (#1780).

    Shared so the bare list and its paged sibling can never disagree on a
    row's shape. ``source`` is ``(group_id, group_name)`` of the granting
    ancestor for an inherited row and None for a direct membership;
    ``inherited_role`` is, on a direct row, the highest role the user inherits
    from an ancestor (#3034). ``role`` stays the stored role, which is what the
    role picker edits; the role in effect is the higher of the two.

    Effective-access signal for the Members panel (#2075): all-content access
    resolves to full access ahead of any membership, so a stored role on such
    a row is not in effect and must not be offered as an editable picker.
    Sent only to group admins who are site admins (``include_all_content``):
    who holds instance-wide access is an instance fact, as on a board's member
    list. ``is_site_admin`` goes to every group admin (``include_site_admin``),
    on direct rows only: they carry the role and Remove controls, which
    update_member refuses on a site admin's row unless the caller is a site
    admin (#2164).

    ``is_active`` is for the group owner only (``include_is_active``), on
    direct rows and on inherited admin rows: transfer-ownership accepts both
    but refuses a deactivated account, and the owner's picker must not offer
    one (#3671, #3712).
    """
    from accounts.serializers import BoardUserSerializer

    from .serializers import member_row_source_fields

    direct = source is None
    row = {
        "id": m.id if direct else None,
        "user": BoardUserSerializer(m.user).data,
        "role": m.role,
        "joined_at": m.joined_at,
        **member_row_source_fields(source=source, inherited_role=inherited_role),
    }
    if include_is_active and (direct or m.role == GroupMembership.Role.ADMIN):
        row["is_active"] = m.user.is_active
    if include_all_content:
        row["has_all_content_access"] = bool(m.user.can_access_all_content)
    if include_site_admin and direct:
        row["is_site_admin"] = bool(m.user.is_site_admin)
    return row


def _NO_GROUP_ROLE(group):
    """``group_role`` resolver for a broadcast-only serialization (#3029).

    ``current_user_role`` and its source are viewer-specific and stripped from
    every group frame, so a payload built only to broadcast passes this to skip
    ``group_role_resolver``'s membership query.
    """
    return None, None


class GroupMovePreviewThrottle(FailOpenUserRateThrottle):
    """Per-user limit shared by both move-preview reads (#3031): each walks a subtree.

    Fail-open like the default ``user`` scope, so a cache outage does not
    turn these reads into errors.
    """

    scope = "group_move_preview"


class GroupBundleImportThrottle(FailOpenUserRateThrottle):
    """A group import (#2972) spends one of the caller's board imports.

    The scope is ``BoardImportThrottle``'s, so both draw on one counter: a
    bundle is held to the row cap of a single board import, and is charged once.
    Fail-open like this module's other throttles, so a cache outage does not
    turn the request into a 500.
    """

    scope = "board_import"


class GroupBundleExportThrottle(FailOpenUserRateThrottle):
    """A group export (#2972) spends one of the caller's board exports.

    Same scope as ``BoardExportThrottle``, so one counter. The estimate reads no
    board content but a link count, so it does not spend that budget, but ``throttle_classes`` on
    the action replaces the default ``user`` throttle, so the estimate is held to
    that default scope here instead of going unthrottled.
    """

    scope = "board_export"

    def allow_request(self, request, view):
        from boards.views.group_bundle import is_estimate

        self.scope = "user" if is_estimate(request) else "board_export"
        self.rate = self.get_rate()
        self.num_requests, self.duration = self.parse_rate(self.rate)
        return super().allow_request(request, view)


_IMPORT_ERROR_SCHEMA = inline_serializer(
    name="GroupImportError",
    fields={
        "detail": drf_serializers.CharField(help_text="Human-readable message. May be reworded; do not match on it."),
        "code": drf_serializers.CharField(help_text=(
            "Stable machine-readable code; the board import's codes, of which group_bundle, not_a_bundle and "
            "unsupported_bundle_version are about group exports. New codes may be added."
        )),
    },
)
_EXPORT_ERROR_SCHEMA = inline_serializer(
    name="GroupExportError",
    fields={
        "detail": drf_serializers.CharField(),
        "code": drf_serializers.CharField(required=False, help_text=(
            "nothing_to_export, export_too_large or export_not_importable (400); export_restricted (403). "
            "Absent on an error raised before the export itself (401, 404, 429, and a 403 for a non-member)."
        )),
    },
)


@extend_schema_view(list=extend_schema(parameters=[_GROUPS_STARRED_PARAMETER]))
class GroupViewSet(viewsets.ModelViewSet):
    """CRUD endpoints for groups, scoped to groups the requesting user is a member of."""
    # ``?ordering=`` allow-list (#2619). Pinned to the serializer fields DRF's
    # fallback honored before this was explicit, so behavior is unchanged; a
    # serializer field added later is NOT sortable until it is listed here.
    # Never narrow it in a 1.x release (the parameter is public API); see
    # docs/api/index.md (Ordering) and each list endpoint.
    ordering_fields = [
        "id", "name", "description", "owner", "parent", "created_at", "default_board_member_role",
        "allowed_priorities", "labels", "health_status", "health_status_changed_at",
        "health_status_changed_by", "health_status_note", "health_review_days",
    ]


    # Groups are only ever addressed by integer pk (no slug/uid lookup field
    # exists or is exposed to clients). Constraining the router's pk segment
    # to digits prevents a literal sibling path under the same "groups/"
    # prefix — e.g. groups/join/<token>/ — from being swallowed by a detail
    # route (groups/<pk>/star/, /boards/, /members/, ...) whenever the token
    # or path segment happens to match an action name (#1202).
    lookup_value_regex = r"[0-9]+"

    # Explicitly enumerate the global default permission chain (#989) so that
    # any future @action(permission_classes=[...]) override is visibly diffed
    # against the baseline rather than silently dropping the pending-change
    # gates that the global default supplies.
    permission_classes = [
        IsAuthenticated,
        MustNotHavePendingPasswordChange,
        MustNotHavePendingUsernameChange,
        TokenHasScope,
    ]
    # Lets an action below ask a scoped token for more (``TokenHasScope``).
    required_scopes = ()
    serializer_class = GroupSerializer

    def get_serializer_class(self):
        # Use the richer GroupDetailSerializer only for single-object retrieval.
        # The list endpoint omits `ancestors` to avoid per-group N+1 queries.
        if self.action == "retrieve":
            return GroupDetailSerializer
        return GroupSerializer

    def get_queryset(self):
        from .models import get_accessible_group_ids
        qs = self._annotated_groups().filter(id__in=get_accessible_group_ids(self.request.user))
        if self.action in ("list", "retrieve"):
            # member_preview (#2487): two bounded queries for the whole list. Only
            # the read actions render it; a write that only resolves the group
            # (get_object) would pay for a query it never reads.
            qs = prefetch_member_preview(qs)
        if self.request.query_params.get("starred") == "true":
            qs = qs.filter(favorites__user=self.request.user)
        return qs

    def _annotated_groups(self):
        """Every group, with the select_related chain and count annotations
        ``GroupSerializer`` reads. Not visibility-scoped: callers either filter
        it (``get_queryset``) or re-fetch a group the request already authorized.
        """
        user = self.request.user
        # Pre-fetch the full ancestor chain for all actions (not just "retrieve")
        # so _require_group_admin() and _require_group_member() read from already-
        # loaded parent objects instead of issuing up to 5 lazy FK queries per
        # write action on nested groups. Six levels matches _GROUP_TRAVERSAL_MAX_DEPTH.
        # health_status_changed_by (#2242): a join for the last-change setter.
        related = ["owner", "health_status_changed_by"] + ["__".join(["parent"] * d) for d in range(1, 7)]
        # Annotate counts so GroupSerializer can read _member_count etc. directly
        # from the object instead of issuing 3-4 extra queries per group.
        return annotate_group_counts(
            Group.objects.select_related(*related).prefetch_related(
                # Prefetch shared labels to avoid one query per group in list responses.
                "labels",
            )
        ).annotate(
            _is_starred=Exists(
                GroupFavorite.objects.filter(user=user, group=OuterRef("pk"))
            ),
        )

    def get_serializer_context(self):
        context = super().get_serializer_context()
        context["request"] = self.request
        if self.action in ("list", "retrieve"):
            # get_queryset() also returns ancestors of the caller's groups (for
            # sidebar navigation); GroupSerializer renders those navigation-only.
            # The resolver reads the caller's memberships once for the whole
            # list instead of once per group (#1681).
            context["group_access"] = group_access_resolver(self.request.user)
            # can_place_boards: one admin-membership query for the whole list,
            # same predicate as _require_group_admin (#1692).
            context["group_admin"] = group_admin_resolver(self.request.user)
            # current_user_role(_source): one membership query for the whole list (#3029).
            context["group_role"] = group_role_resolver(self.request.user)
        elif self.action in ("create", "update", "partial_update"):
            # The response describes a group the caller administers: create
            # gives them an admin membership on the new group, and
            # update/partial_update run _require_group_admin first.
            context["group_access"] = full_group_access
        return context

    def finalize_response(self, request, response, *args, **kwargs):
        # The board import's error contract (#1903) holds for a group import
        # too: every error body carries a string ``code``. Runs after
        # handle_exception, so it covers what DRF builds for a raised one.
        if getattr(self, "action", None) == "import_group":
            from boards.views.import_export import _with_import_error_code

            _with_import_error_code(response)
        return super().finalize_response(request, response, *args, **kwargs)

    @extend_schema(
        summary="Export the group's boards as one file",
        description=(
            "Since 1.3. Every board directly in the group that the caller may export (each board's own export "
            "restriction applies), with the parent/child card links and 'where new child cards go' settings between them. "
            "Boards in subgroups are not included. Any group member may call it. With estimate=true, returns "
            "which boards an export would include instead of the file; that is not counted against the export limit and not logged."
        ),
        parameters=[OpenApiParameter(
            "estimate", bool, description="Return the boards an export would include, not the file.",
        )],
        responses={
            200: PolymorphicProxySerializer(
                component_name="GroupExportResponse",
                resource_type_field_name=None,
                serializers=[
                    inline_serializer(name="GroupExportBundle", fields={
                        "bundle": drf_serializers.CharField(help_text="Always `visiban-group`."),
                        "bundle_version": drf_serializers.IntegerField(),
                        "group": inline_serializer(name="GroupExportBundleGroup", fields={
                            "name": drf_serializers.CharField(),
                            "description": drf_serializers.CharField(allow_blank=True),
                        }),
                        "boards": drf_serializers.ListField(
                            child=drf_serializers.DictField(), help_text="Board exports, as GET /boards/{id}/export/?format=json.",
                        ),
                        "default_child_boards": inline_serializer(
                            name="GroupExportBundleDefaultChildBoard", many=True, fields={
                                "board": drf_serializers.IntegerField(help_text="Index into `boards`."),
                                "child_board": drf_serializers.IntegerField(help_text="Index into `boards`."),
                            },
                        ),
                        "links": inline_serializer(name="GroupExportBundleLink", many=True, fields={
                            "parent": drf_serializers.ListField(
                                child=drf_serializers.IntegerField(), help_text="[board index, card index].",
                            ),
                            "child": drf_serializers.ListField(
                                child=drf_serializers.IntegerField(), help_text="[board index, card index].",
                            ),
                            "needed_at_column": drf_serializers.CharField(
                                allow_null=True, help_text="Name of a column on the parent's board.",
                            ),
                            "planned_released_at": drf_serializers.DateTimeField(allow_null=True),
                        }),
                    }),
                    inline_serializer(name="GroupExportEstimate", fields={
                        "max_boards": drf_serializers.IntegerField(),
                        "boards": inline_serializer(name="GroupExportEstimateBoard", many=True, fields={
                            "id": drf_serializers.IntegerField(),
                            "name": drf_serializers.CharField(),
                            "included": drf_serializers.BooleanField(
                                help_text="False when the board's export restriction leaves it out.",
                            ),
                        }),
                        "links_left_out": drf_serializers.IntegerField(help_text=(
                            "Parent/child links with one end on an included board and the other on a board that "
                            "will not be in the file. A link to a board the caller can't open is not counted."
                        )),
                    }),
                ],
            ),
            **{code: _EXPORT_ERROR_SCHEMA for code in (400, 401, 403, 404, 429)},
        },
    )
    @action(detail=True, methods=["get"], url_path="export", throttle_classes=[GroupBundleExportThrottle])
    def export(self, request, pk=None):
        """Export the group's boards as one file (#2972); see ``boards/views/group_bundle.py``."""
        group = self.get_object()
        # get_queryset() also returns navigation-only ancestors: 403 for those.
        _require_group_member(request.user, group)
        from boards.views.group_bundle import export_group_bundle

        return export_group_bundle(request, group)

    @extend_schema(
        summary="Import a group export as a new group",
        description=(
            "Since 1.3. Creates a new top-level group, owned by the caller, holding every board of a file from "
            "GET /groups/{id}/export/ and the card links between them, all or nothing. Any signed-in user may "
            "call it, as for creating a group."
        ),
        request={"multipart/form-data": {"type": "object", "properties": {
            "file": {"type": "string", "format": "binary", "description": "A .json group export."},
            "name": {"type": "string", "description": (
                "Group name, used as given. When omitted, the group is named 'Imported: <name in the file>'."
            )},
        }, "required": ["file"]}},
        responses={
            201: inline_serializer(name="GroupImportResponse", fields={
                "group": GroupSerializer(),
                "boards": inline_serializer(name="GroupImportBoard", many=True, fields={
                    "id": drf_serializers.IntegerField(),
                    "name": drf_serializers.CharField(),
                }),
                "import_summary": inline_serializer(name="GroupImportSummary", fields={
                    "skipped": drf_serializers.DictField(child=drf_serializers.IntegerField(), help_text=(
                        "The board import's `skipped` counts added up over the boards, plus `parent_links` and "
                        "`default_child_boards`: entries of the file that were dropped."
                    )),
                    "links_imported": drf_serializers.IntegerField(),
                    "notices": drf_serializers.ListField(child=drf_serializers.CharField()),
                    "warnings": drf_serializers.ListField(
                        child=drf_serializers.CharField(), help_text="Each starts with its board's name.",
                    ),
                    "files": drf_serializers.DictField(child=drf_serializers.IntegerField(), help_text=(
                        "Card files, as in a board import: imported, skipped, unsupported, bytes, references_skipped."
                    )),
                }),
            }),
            **{code: _IMPORT_ERROR_SCHEMA for code in (400, 401, 403, 404, 429)},
        },
    )
    @action(detail=False, methods=["post"], url_path="import", parser_classes=[LimitedMultiPartParser],
            throttle_classes=[GroupBundleImportThrottle])
    def import_group(self, request):
        """Create a new group from a group export (#2972); see ``boards/views/group_bundle.py``."""
        from boards.views.group_bundle import import_group_bundle

        return import_group_bundle(
            request, create_group=self._create_imported_group, group_data=self._imported_group_data,
        )

    def _create_imported_group(self, name, description):
        """A new top-level group through the ordinary create path, broadcast included."""
        from rest_framework.exceptions import ParseError

        serializer = self.get_serializer(data={"name": name, "description": description})
        if not serializer.is_valid():
            # ``{"detail", "code"}`` like every import error, not a field map.
            field, messages = next(iter(serializer.errors.items()))
            raise ParseError(f"Group '{field}': {messages[0]}", code="invalid_import")
        self.perform_create(serializer)
        return serializer.instance

    def _imported_group_data(self, group):
        # Full detail: the importer owns the group.
        context = {"request": self.request, "group_access": full_group_access}
        return GroupSerializer(self._annotated_groups().get(pk=group.pk), context=context).data

    def perform_create(self, serializer):
        parent = serializer.validated_data.get("parent")
        if parent is not None:
            # validated_data gives a bare instance from PrimaryKeyRelatedField —
            # no ancestor chain is loaded. Re-fetch with the same select_related
            # depth used in get_queryset() so _require_group_admin() traverses
            # already-loaded objects instead of issuing one lazy query per level.
            _ancestor_related = ["__".join(["parent"] * d) for d in range(1, 7)]
            parent = Group.objects.select_related(*_ancestor_related).filter(pk=parent.pk).first()
            if parent is None:
                # Deleted since validation (#1719): the unknown-parent 400,
                # not a DoesNotExist 500. A delete that commits later is
                # caught under the chain lock below, with the same 400.
                from .serializers import _parent_not_allowed

                raise drf_serializers.ValidationError({"parent": _parent_not_allowed().detail})
            _require_group_admin(self.request.user, parent)
        with transaction.atomic():
            if parent is not None:
                # Lock the parent's chain and re-judge the depth cap on the
                # reloaded state: a concurrent move could deepen it between
                # validation and save (#1690).
                parent = serializer.recheck_create_parent_under_lock(parent)
                # The creator becomes the subgroup's owner and admin, so their
                # standing above it is judged again on the reloaded chain
                # (security invariants, Rule 35).
                _require_group_admin(_account_as_stored(self.request.user), parent)
            group = serializer.save(owner=self.request.user)
            # A status sent on create is a change from nothing (#2242).
            record_if_changed(group, change_model=GroupHealthChange, from_status=None, user=self.request.user)
            if parent is not None:
                # The chain-loaded parent, so the response's can_place_boards
                # check walks loaded rows at any depth (#1692).
                group.parent = parent
            GroupMembership.objects.create(
                group=group, user=self.request.user, role=GroupMembership.Role.ADMIN
            )
            # Broadcast group.created so sidebar trees refresh in real time
            # for other admins watching the parent group (#998).
            # Re-fetch with annotations so the payload exposes the same
            # _member_count / _board_count / _subgroup_count / _is_starred
            # fields as every other group payload.
            annotated = self.get_queryset().get(pk=group.pk)
            # Full detail: the creator now holds an admin membership on this
            # group, and the payload goes to this group's channel and its
            # parent's, whose subscribers have access to it (ancestor-or-self
            # membership of the new group).
            # group_role: current_user_role(_source) are dropped from every
            # group frame (VIEWER_SPECIFIC_GROUP_FIELDS), so skip the
            # membership query that would compute them (#3029).
            group_data = GroupSerializer(
                annotated, context={
                    "request": self.request, "group_access": full_group_access,
                    "group_role": _NO_GROUP_ROLE,
                },
            ).data
            parent_id = group.parent_id

            def _broadcast_created(gid=group.pk, pid=parent_id, data=group_data, aid=self.request.user.id):
                from .broadcast import broadcast_group_event
                # Fanout: the new group's own channel (so anyone subscribed
                # by id refreshes), and the parent's channel (so the parent's
                # subgroup list updates). actor_id: is_starred is the
                # creator's own value, sent to the creator only (#1705).
                broadcast_group_event(gid, _group_broadcast.EVT_GROUP_CREATED, data, actor_id=aid)
                if pid is not None:
                    broadcast_group_event(pid, _group_broadcast.EVT_GROUP_CREATED, data, actor_id=aid)

            transaction.on_commit(_broadcast_created)

    def update(self, request, *args, **kwargs):
        # Only group admins may rename or re-parent a group.
        # The default ModelViewSet inherits no admin guard here — add it explicitly.
        # No partial_update override: DRF's partial_update sets kwargs["partial"]
        # and re-enters this method, so overriding both ran the work (and the
        # group.updated broadcast) twice for a PATCH (#1713).
        group = self.get_object()
        _require_group_admin(request.user, group)
        return self._update_with_broadcast(request, group, args=args, kwargs=kwargs)

    def perform_update(self, serializer):
        # Runs inside _update_with_broadcast's transaction. A parent change
        # goes through the single writer of Group.parent (#3036), which locks
        # the group and the new parent's chain, re-checks the move rules and
        # runs the extension guards on the locked rows, then writes. Otherwise
        # lock the group row, as before. Either way reload the instance, so
        # save() (which never writes parent) cannot write stale values back.
        from rest_framework.exceptions import NotFound

        from .moves import reparent_group

        instance = serializer.instance
        if "parent" in serializer.validated_data:
            reparent_group(
                instance, serializer.validated_data["parent"], actor=self.request.user, source="api",
            )
        elif not Group.objects.select_for_update().filter(pk=instance.pk).exists():
            # Deleted while this request queued on the lock (#1719).
            raise NotFound
        instance.refresh_from_db()
        # Read from the locked, reloaded row (#2242): PATCH/PUT record a
        # history row only when the value changes, with no note.
        old_health_status = serializer.instance.health_status
        group = serializer.save()
        record_if_changed(
            group, change_model=GroupHealthChange, from_status=old_health_status, user=self.request.user,
        )
        if group.parent_id is not None:
            # The reload above drops the select_related ancestor chain; load
            # it again (one query) so the response's can_place_boards check
            # costs the same at any depth (#1692).
            group.parent = Group.objects.select_related(
                *["__".join(["parent"] * d) for d in range(1, 6)],
            ).get(pk=group.parent_id)

    def _update_with_broadcast(self, request, group, *, args, kwargs):
        """Run the default DRF update path then broadcast group.updated (#998).

        Re-fetches with the count annotations so the broadcast payload resolves
        any rename / parent change. The re-fetch is not visibility-scoped: the
        request was authorized before the write, and a parent change can leave
        the caller without visibility of the group afterward.
        """
        from .moves import GroupMoveRefused

        try:
            with transaction.atomic():
                # A parent change is written by groups.moves.reparent_group
                # (from perform_update), which also revokes the invite and
                # share links that lapsed with the move (#1513, #1865).
                response = super().update(request, *args, **kwargs)
                self._broadcast_group_updated(request, group.pk)
        except GroupMoveRefused as exc:
            # An extension guard refused the move (#3036). Built here, not
            # raised through the serializer, so ``code`` stays a string.
            return Response({"detail": exc.reason, "code": exc.code}, status=status.HTTP_403_FORBIDDEN)
        return response

    def _broadcast_group_updated(self, request, group_pk, *, for_response=False):
        """Schedule ``group.updated`` on commit; return the payload.

        Shared by ``_update_with_broadcast`` and the ``health-status`` action
        (#2242). Call inside the write's transaction, after the write.
        """
        annotated = self._annotated_groups().get(pk=group_pk)
        # Full detail: the caller passed _require_group_admin, and the
        # payload goes to this group's own channel, whose subscribers are
        # its members (ancestor-or-self).
        context = {"request": request, "group_access": full_group_access}
        if not for_response:
            # Broadcast only: current_user_role(_source) are dropped from the
            # frame (VIEWER_SPECIFIC_GROUP_FIELDS), so skip their membership
            # query (#3029). The health-status action returns this payload as
            # its response, so it passes for_response=True and keeps them.
            context["group_role"] = _NO_GROUP_ROLE
        group_data = GroupSerializer(annotated, context=context).data

        def _broadcast_updated(gid=group_pk, data=group_data, aid=request.user.id):
            from .broadcast import broadcast_group_event
            broadcast_group_event(gid, _group_broadcast.EVT_GROUP_UPDATED, data, actor_id=aid)

        transaction.on_commit(_broadcast_updated)
        return group_data

    @extend_schema(
        summary="Set or confirm the group's health status",
        description=(
            "The explicit set-or-confirm action (#2242). Records a history row "
            "even when the status is unchanged (a reconfirm, which refreshes "
            "health_status_changed_at), and is the only writer that stores a "
            "note. status null clears the group's own value (inherit); clearing "
            "when nothing is set here is a 400. Group admins only. Broadcasts "
            "group.updated. Response: the group, as in the group list."
        ),
        request=HealthStatusWriteSerializer,
        responses={200: GroupSerializer},
    )
    @action(detail=True, methods=["post"], url_path="health-status")
    def health_status(self, request, pk=None):
        group = self.get_object()
        # Admin check before the body is validated, as PATCH does.
        _require_group_admin(request.user, group)
        body = HealthStatusWriteSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        status_value = body.validated_data["status"]
        note = body.validated_data.get("note")
        with transaction.atomic():
            # The same group-row lock a PATCH takes (perform_update),
            # then ``from`` read from the reloaded row.
            if not Group.objects.select_for_update().filter(pk=group.pk).exists():
                from rest_framework.exceptions import NotFound

                raise NotFound
            group.refresh_from_db(fields=[
                "health_status", "health_status_changed_at", "health_status_changed_by", "health_status_note",
            ])
            current = valid_health_status(group.health_status)
            if status_value is None and current is None:
                raise drf_serializers.ValidationError({"status": ["Nothing set here to confirm."]})
            record_health_change(
                group, change_model=GroupHealthChange, from_status=current,
                to_status=status_value, user=request.user, note=note,
            )
            group_data = self._broadcast_group_updated(request, group.pk, for_response=True)
        return Response(group_data)

    @extend_schema(
        summary="List the group's health status changes",
        # A collection, so not the generated *_retrieve name (#1874).
        operation_id="api_v1_groups_health_history_list",
        description=(
            "The group's own health status changes (#2242), newest first, at "
            "most 20; has_more is true when older ones exist. A row whose "
            "from_status equals to_status is a reconfirm. changed_by is null "
            "for a removed account or a system change. Needs access to the "
            "group itself: a navigation-only ancestor or a group the caller "
            "cannot see answers 404."
        ),
        parameters=[OFFSET_QUERY_PARAMETER],
        responses={200: HealthHistorySerializer},
    )
    @action(detail=True, methods=["get"], url_path="health-history", pagination_class=None)
    def health_history(self, request, pk=None):
        from rest_framework.exceptions import NotFound

        from .models import user_has_group_access

        group = self.get_object()
        # get_queryset() also returns navigation-only ancestors; their health
        # is withheld like their description, so 404 rather than 403 (IDOR).
        if not user_has_group_access(request.user, group):
            raise NotFound
        rows, has_more = history_page(GroupHealthChange.objects.filter(group=group), parse_offset(request))
        return Response({
            "results": HealthStatusChangeSerializer(rows, many=True).data,
            "has_more": has_more,
        })

    def _history_context(self, request, rows):
        """Serializer context for History rows: names only for groups the viewer may see (#3032)."""
        from .models import GroupHistoryEntry, GroupHistoryEvent, get_accessible_group_ids

        accessible = set(get_accessible_group_ids(request.user))
        named = {g for r in rows for g in (r.group_id, r.from_parent_id, r.to_parent_id) if g is not None}
        visible = named & accessible
        names = dict(Group.objects.filter(pk__in=visible).values_list("pk", "name"))
        from django.db.models import Max

        # Only the viewer's own un-undone moves can be undone, so only their
        # groups need the "latest move" lookup: one grouped query, or none.
        candidates = {
            r.group_id for r in rows
            if r.event == GroupHistoryEvent.MOVED and r.actor_id == request.user.pk and r.undone_at is None
        }
        latest = set(
            GroupHistoryEntry.objects.filter(group_id__in=candidates, event=GroupHistoryEvent.MOVED)
            .values("group_id").annotate(last=Max("id")).values_list("last", flat=True)
        ) if candidates else set()
        return {
            "visible_group_ids": set(names),
            "group_names": names,
            "viewer_id": request.user.pk,
            "viewer": request.user,
            "latest_move_ids": latest,
        }

    @extend_schema(
        summary="List a group's History",
        # A collection, so not the generated *_retrieve name (#1874).
        operation_id="api_v1_groups_history_list",
        description=(
            "Group admins only. Newest first, 50 per page (`offset`, `has_more`). "
            "The closed event set: `group.moved` (this group, or a group moved into "
            "or out of it) and `group.role_changed`. Rows are immutable."
        ),
        parameters=[OFFSET_QUERY_PARAMETER],
        responses={200: inline_serializer("GroupHistoryPage", {
            "results": GroupHistoryEntrySerializer(many=True),
            "has_more": drf_serializers.BooleanField(),
        })},
    )
    @action(detail=True, methods=["get"], url_path="history", pagination_class=None)
    def history(self, request, pk=None):
        from .models import GroupHistoryEntry

        group = self.get_object()
        _require_group_admin(request.user, group)
        offset = parse_offset(request)
        qs = (
            GroupHistoryEntry.objects.filter(
                Q(group_id=group.pk) | Q(from_parent_id=group.pk) | Q(to_parent_id=group.pk)
            )
            .select_related("actor", "subject_user")
            .order_by("-created_at", "-id")
        )
        rows = list(qs[offset : offset + GROUP_HISTORY_LIMIT + 1])
        has_more = len(rows) > GROUP_HISTORY_LIMIT
        rows = rows[:GROUP_HISTORY_LIMIT]
        return Response({
            "results": GroupHistoryEntrySerializer(rows, many=True, context=self._history_context(request, rows)).data,
            "has_more": has_more,
        })

    @extend_schema(
        summary="Undo a group move",
        description=(
            "Only the person who made the move, within 10 seconds (plus a short "
            "server grace), and only while it is the group's latest move. The undo "
            "is a new move, authorized and guarded in full, with its own History "
            "row. Consumed once: a second undo answers 409 `undo_used`."
        ),
        request=None,
        responses={201: GroupHistoryEntrySerializer},
    )
    @action(detail=True, methods=["post"], url_path=r"history/(?P<entry_id>[0-9]+)/undo")
    def history_undo(self, request, pk=None, entry_id=None):
        from rest_framework.exceptions import NotFound

        from .models import GroupHistoryEntry, GroupHistoryEvent
        from .moves import GroupMoveRefused, UndoRefused, reparent_group

        group = self.get_object()
        _require_group_admin(request.user, group)
        entry = GroupHistoryEntry.objects.filter(
            pk=entry_id, group_id=group.pk, event=GroupHistoryEvent.MOVED,
        ).first()
        if entry is None:
            raise NotFound
        if entry.actor_id is None or entry.actor_id != request.user.pk:
            return Response(
                {"detail": UNDO_NOT_ACTOR_MESSAGE, "code": UNDO_NOT_ACTOR_CODE},
                status=status.HTTP_403_FORBIDDEN,
            )
        target = None
        if entry.from_parent_id is not None:
            target = Group.objects.filter(pk=entry.from_parent_id).first()
            if target is None:
                return Response(
                    {"detail": UNDO_PARENT_GONE_MESSAGE, "code": UNDO_PARENT_GONE_CODE},
                    status=status.HTTP_409_CONFLICT,
                )
        try:
            with transaction.atomic():
                result = reparent_group(group, target, actor=request.user, source="api", undo_of=entry)
                self._broadcast_group_updated(request, group.pk)
        except UndoRefused as exc:
            return Response({"detail": exc.reason, "code": exc.code}, status=status.HTTP_409_CONFLICT)
        except GroupMoveRefused as exc:
            return Response({"detail": exc.reason, "code": exc.code}, status=status.HTTP_403_FORBIDDEN)
        created = GroupHistoryEntry.objects.select_related("actor", "subject_user").get(pk=result.history_entry_id)
        return Response(
            GroupHistoryEntrySerializer(created, context=self._history_context(request, [created])).data,
            status=status.HTTP_201_CREATED,
        )

    def _move_target(self, request, group, raw):
        """Resolve a move target the way PATCH ``parent`` does, or raise its answer.

        Runs ``GroupSerializer.validate_parent`` (so ``check_parent_change``)
        on ``raw``: an unknown id and a group the caller may not use get the
        byte-identical 400 a PATCH gives, and the cycle and depth rules are
        only revealed once admin on the target has passed (#3031 threat
        model). Returns the target ``Group`` loaded with its chain, or None
        for top level.
        """
        from .serializers import _PARENT_CHAIN_RELATED

        serializer = GroupSerializer(group, data={"parent": raw}, partial=True, context={"request": request})
        serializer.is_valid(raise_exception=True)
        target = serializer.validated_data.get("parent")
        if target is None:
            return None
        return Group.objects.select_related(*_PARENT_CHAIN_RELATED).get(pk=target.pk)

    def _move_preview_input(self, request, *, people_only=False):
        """Authorize, then return ``(group, target, diff)`` for the preview reads.

        ``people_only`` (See who, #3080) computes only the people sets, not
        the card, depth and link reads the summary needs.

        Order: the visibility-scoped lookup, group admin, the move rules on
        the target, then the computation. ``parent`` is required (#1075):
        missing answers 400, never a default to top level.
        """
        from rest_framework.exceptions import ValidationError

        from .access_diff import compute_access_diff
        from .serializers import _PARENT_CHAIN_RELATED

        group = self.get_object()
        _require_group_admin(request.user, group)
        raw = request.query_params.get("parent")
        if raw is None or raw == "":
            raise ValidationError({"parent": ["This field is required. Use top for top level."]})
        if raw == "top":
            raw = None
        target = self._move_target(request, group, raw)
        fresh = Group.objects.select_related(*_PARENT_CHAIN_RELATED).get(pk=group.pk)
        if (target.pk if target else None) == fresh.parent_id:
            raise ValidationError({"parent": [MOVE_SAME_PARENT_MESSAGE]}, code=MOVE_SAME_PARENT_CODE)
        return fresh, target, compute_access_diff(fresh, target, reader=request.user, people_only=people_only)

    @extend_schema(
        summary="Preview the access impact of moving a group",
        description=(
            "Advisory and side-effect free (#3031): what moving the group under "
            "`parent` (a group id, or `top`) would change. Same authorization, in "
            "the same order and with the same 400 answers, as the move. The move "
            "recomputes everything under its lock. Throttled per user."
        ),
        parameters=[
            OpenApiParameter("parent", OpenApiTypes.STR, OpenApiParameter.QUERY, required=True,
                             description="Target group id, or `top` for top level."),
        ],
        responses={200: GroupMovePreviewSerializer},
    )
    @action(detail=True, methods=["get"], url_path="move-preview", throttle_classes=[GroupMovePreviewThrottle])
    def move_preview(self, request, pk=None):
        from .access_diff import UNASSIGN_MAX_CARDS
        from .moves import GroupMoveRefused, run_move_guards
        from .serializers import _ancestor_chain

        group, target, diff = self._move_preview_input(request)
        refusal = None
        try:
            # Guards are read-only by contract, so asking them here is safe.
            run_move_guards(group, target, request.user)
        except GroupMoveRefused as exc:
            refusal = {"detail": exc.reason, "code": exc.code}
        path = list(reversed(_ancestor_chain(target)[0])) if target is not None else []
        data = {
            "new_path": [{"id": g.pk, "name": g.name} for g in path],
            "moves": {
                "groups": diff.groups_moved, "boards": diff.boards_moved,
                "direct_members": diff.direct_members_moved,
            },
            "access": {
                "lost": len(diff.lost_user_ids), "gained": len(diff.gained_user_ids),
                "role_changed": len(diff.role_changed_user_ids), "unchanged": diff.unchanged_count,
            },
            # The caller's own view of each assignee (#3271).
            "cards_assigned_to_losers": diff.reader_card_count,
            "unassign_max": UNASSIGN_MAX_CARDS,
            "subgroups_at_max_depth": diff.subgroups_at_max_depth,
            "links_revoked": {"invite": diff.invite_links_revoked, "share": diff.share_links_revoked},
            "guard_refusal": refusal,
        }
        return Response(GroupMovePreviewSerializer(data).data)

    @extend_schema(
        summary="List the people a group move would affect (See who)",
        description=(
            "Paginated (#3031). `change` is `lost`, `gained`, `role_changed` or "
            "`unchanged` (people whose role on the group stays the same). "
            "Lists only people the caller already sees: rows of the moved group's "
            "roster (direct or inherited) and of the target's roster, both of "
            "which the caller administers. Same authorization as the preview."
        ),
        parameters=[
            OpenApiParameter("parent", OpenApiTypes.STR, OpenApiParameter.QUERY, required=True),
            OpenApiParameter("change", OpenApiTypes.STR, OpenApiParameter.QUERY, required=True,
                             enum=["lost", "gained", "role_changed", "unchanged"]),
        ],
        responses={200: BoardUserSerializer(many=True)},
    )
    @action(
        detail=True, methods=["get"], url_path="move-preview/people",
        throttle_classes=[GroupMovePreviewThrottle], pagination_class=OffsetCountPagination,
    )
    def move_preview_people(self, request, pk=None):
        from rest_framework.exceptions import ValidationError

        # Authorize first (#3031 threat model): a bad ``change`` is only
        # answered once the caller has passed the group and target checks.
        _group, _target, diff = self._move_preview_input(request, people_only=True)
        change = request.query_params.get("change")
        ids_by_change = {
            "lost": diff.lost_user_ids, "gained": diff.gained_user_ids,
            "role_changed": diff.role_changed_user_ids, "unchanged": diff.unchanged_user_ids,
        }
        if change not in ids_by_change:
            raise ValidationError({"change": ["Use lost, gained, role_changed or unchanged."]})
        ids = ids_by_change[change]
        from django.contrib.auth import get_user_model

        qs = get_user_model().objects.filter(pk__in=list(ids)).order_by("display_name", "pk")
        page = self.paginate_queryset(qs)
        return self.get_paginated_response(BoardUserSerializer(page, many=True, context={"request": request}).data)

    @extend_schema(
        summary="Move a group",
        description=(
            "Moves the group under `parent` (a group id, or null for top level) "
            "through the single writer of `Group.parent` (#3036). The access diff "
            "is recomputed under the lock; nothing the client sends about it is "
            "trusted. `card_assignment`: `keep_flag` (default) leaves cards with "
            "people who lose access, flagged for reassignment; `unassign` "
            "unassigns them now (400 `unassign_over_cap` above the cap). Recorded "
            "in the group's History; undo within 10 seconds. Broadcasts "
            "group.updated."
        ),
        request=GroupMoveWriteSerializer,
        responses={200: GroupMoveResultSerializer},
    )
    @action(detail=True, methods=["post"], url_path="move")
    def move(self, request, pk=None):
        from datetime import timedelta

        from rest_framework.exceptions import ValidationError

        from .models import GroupHistoryEntry
        from .moves import UNDO_WINDOW_SECONDS, GroupMoveRefused, TooManyToUnassign, reparent_group

        group = self.get_object()
        _require_group_admin(request.user, group)
        body = GroupMoveWriteSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        target = self._move_target(request, group, body.validated_data["parent"])
        try:
            with transaction.atomic():
                result = reparent_group(
                    group, target, actor=request.user, source="api",
                    card_assignment=body.validated_data["card_assignment"],
                )
                if not result.moved:
                    raise ValidationError({"parent": [MOVE_SAME_PARENT_MESSAGE]}, code=MOVE_SAME_PARENT_CODE)
                group_data = self._broadcast_group_updated(request, group.pk, for_response=True)
        except GroupMoveRefused as exc:
            return Response({"detail": exc.reason, "code": exc.code}, status=status.HTTP_403_FORBIDDEN)
        except TooManyToUnassign as exc:
            return Response(
                {"detail": exc.reason, "code": exc.code, "count": exc.count, "max": exc.cap},
                status=status.HTTP_400_BAD_REQUEST,
            )
        created_at = GroupHistoryEntry.objects.values_list("created_at", flat=True).get(pk=result.history_entry_id)
        # group_data is already serialized (GroupSerializer, full detail);
        # GroupMoveResultSerializer documents the shape.
        return Response({
            "group": group_data,
            "history_entry_id": result.history_entry_id,
            "undo_expires_at": drf_serializers.DateTimeField().to_representation(
                created_at + timedelta(seconds=UNDO_WINDOW_SECONDS),
            ),
            "cards_unassigned": result.cards_unassigned,
        })

    def destroy(self, request, *args, **kwargs):
        group = self.get_object()
        if not _is_owner_with_admin_membership(request.user, group) and not getattr(
            request.user, "can_access_all_content", False
        ):
            # JSON body, like every other 403 here: a bodyless 403 with no
            # Content-Type contradicts the documented JSON error shape (#1570).
            return Response(
                {"detail": "Only the group owner can delete this group."},
                status=status.HTTP_403_FORBIDDEN,
            )
        # What any delete of a subgroup needs, before a lock is taken. Whether
        # it holds boards is judged under the locks below.
        refusal = _subgroup_delete_refusal(request.user, group, holds_boards=False)
        if refusal:
            return Response({"detail": refusal}, status=status.HTTP_403_FORBIDDEN)
        from .services import lock_group_subtree_for_delete

        gid = group.pk
        with transaction.atomic():
            # The group row (and its subgroups) first, before the collector
            # touches a membership or invite row (#1638): an invite redemption
            # locks the group row before the invite row, so the two queue
            # whole instead of the delete failing its deferred foreign key at
            # COMMIT (a 500). See lock_group_subtree_for_delete.
            locked = lock_group_subtree_for_delete(gid)
            if locked is None:
                # Deleted by a request this one queued behind.
                return Response({"detail": "Not found."}, status=status.HTTP_404_NOT_FOUND)
            owner_id, parent_id = locked
            # The account is read again: the one on the request carries the
            # flags it had when the request started (security invariants
            # Rule 35).
            account = _account_as_stored(request.user)
            if account is None or (owner_id != account.pk and not account.can_access_all_content):
                # Also covers ownership that moved while this delete queued.
                return Response(
                    {"detail": "Only the group owner can delete this group."},
                    status=status.HTTP_403_FORBIDDEN,
                )
            # The subtree's boards survive the delete (Board.group is
            # SET_NULL) but lose every group-derived role; share links enabled
            # through one end with it (#1865). Read before the delete, cleared
            # after it, in the same transaction.
            from .services import _subtree_ids

            # Read under the subtree locks taken above, so the set is the one
            # the delete's CASCADE removes.
            # Walked once for both the subgroup and the board ids.
            from boards.models import Board as _Board

            subtree_ids = _subtree_ids(gid)
            subgroup_ids = sorted(subtree_ids - {gid})
            subtree_board_ids = list(
                _Board.objects.filter(group_id__in=subtree_ids).values_list("pk", flat=True)
            )
            # The parent chain is read again under the lock on the group row,
            # which a move of this group also takes, and the boards above are
            # the ones the subtree locks hold in place (placing a board locks
            # its group): the caller is judged against what is deleted.
            fresh = Group.objects.select_related(*_PARENT_CHAIN_RELATED).filter(pk=gid).first()
            refusal = (
                _SUBGROUP_DELETE_NEEDS_ABOVE if fresh is None
                else _subgroup_delete_refusal(account, fresh, holds_boards=bool(subtree_board_ids))
            )
            if refusal:
                return Response({"detail": refusal}, status=status.HTTP_403_FORBIDDEN)
            # Every ancestor, not just the direct parent: a grandparent page
            # with "Show subgroup boards" lists this subtree's boards too
            # (#1742). Read before the delete, while the chain still exists.
            ancestor_ids = []
            if parent_id is not None:
                from .models import _ancestor_ids_from, _GROUP_TRAVERSAL_MAX_DEPTH
                ancestor_ids = _ancestor_ids_from(parent_id, _GROUP_TRAVERSAL_MAX_DEPTH)
            group.delete()
            if subtree_board_ids:
                # Whoever reached a board only through the deleted subtree
                # has lost access, and no member.removed names them (#3062).
                # Each socket on those board channels re-checks first: this
                # callback is registered before the revocation below and the
                # board.updated frames, and on_commit callbacks run in
                # registration order. The group channels are not asked:
                # group.deleted is all they get, and their pages need it to
                # show the group is gone. robust: the delete has committed.
                # Every one of these boards gets a board.updated below, so all
                # are named first and the fan-out cap drops none of them.
                from boards.broadcast import request_access_recheck

                transaction.on_commit(
                    lambda bids=tuple(subtree_board_ids): request_access_recheck(
                        board_ids=bids, first_board_ids=bids,
                    ),
                    robust=True,
                )
                from boards.services.share_links import revoke_lapsed_share_links
                revoke_lapsed_share_links(board_ids=subtree_board_ids)
            payload = {"id": gid}
            # The boards survive as personal boards, so their group,
            # group_name and group_detail just changed (#1742): each records
            # board.updated, rendered after the SET_NULL and persisted here so
            # a rolled-back delete leaves no feed row. Only the board channel:
            # the group channel the board was listed on is the one being
            # deleted. Bounded by the boards in the subtree.
            board_sends = []
            if subtree_board_ids:
                from boards import broadcast as _board_broadcast
                from boards.views._helpers import serialize_boards_for_broadcast

                for bid, _gid, board_data in serialize_boards_for_broadcast(subtree_board_ids, request):
                    eid = _board_broadcast.persist_board_event(
                        bid, _board_broadcast.EVT_BOARD_UPDATED, board_data, actor_id=request.user.pk,
                    )
                    board_sends.append((bid, board_data, eid))

            def _broadcast_deleted(
                g=gid, ancestors=ancestor_ids, pl=payload, subs=subgroup_ids, boards=board_sends,
                aid=request.user.pk,
            ):
                from boards import broadcast as _board_broadcast

                from .broadcast import broadcast_group_event
                broadcast_group_event(g, _group_broadcast.EVT_GROUP_DELETED, pl)
                # The sidebar tree under the parent needs to refresh, and every
                # higher ancestor page drops the subtree's boards (#1742).
                for anc in ancestors:
                    broadcast_group_event(anc, _group_broadcast.EVT_GROUP_DELETED, pl)
                # Subgroups go with it (Group.parent is CASCADE). Each one's own
                # channel hears its deletion, so an open subgroup page swaps
                # to "isn't available" instead of staying stale (#1742). Their
                # parents are deleted too, so no parent channel outlives them.
                for sub in subs:
                    broadcast_group_event(sub, _group_broadcast.EVT_GROUP_DELETED, {"id": sub})
                for bid, bd, eid in boards:
                    _board_broadcast.broadcast_board_event(
                        bid, _board_broadcast.EVT_BOARD_UPDATED, bd, event_id=eid, actor_id=aid,
                    )

            transaction.on_commit(_broadcast_deleted)
        return Response(status=status.HTTP_204_NO_CONTENT)

    # ------------------------------------------------------------------
    # Members
    # ------------------------------------------------------------------

    # pagination_class=None: the response is the plain member list (direct +
    # inherited), never paginated. Without it drf-spectacular wraps the schema
    # in the viewset's default paginated-list envelope (same bug #1142 fixed
    # for reorder actions), which never matches what this action returns.
    @extend_schema(responses=GroupMembershipSerializer(many=True))
    @action(detail=True, methods=["get"], pagination_class=None)
    def members(self, request, pk=None):
        group = self.get_object()
        _require_group_member(request.user, group)

        from .models import user_is_group_admin

        # Effective-access signal for the Members panel (#2075). All-content
        # access resolves to full access ahead of any membership, so a stored
        # role on such a row is not in effect and must not be offered as an
        # editable picker. Sent only to group admins who are site admins; one
        # boolean per row, no extra queries (the user is already loaded).
        include_site_admin = user_is_group_admin(request.user, group)
        include_all_content = include_site_admin and reads_all_content_access(request.user)
        include_is_active = group.owner_id == request.user.pk

        # Direct memberships
        direct = list(group.memberships.select_related("user"))
        seen_user_ids = {m.user_id for m in direct}

        result = []

        # Inherited memberships from ancestor groups (ancestors() returns
        # nearest-first; the highest role wins, see groups.roles).
        # Collect ancestor PKs in a single traversal (uses the prefetched chain,
        # no extra queries), then issue ONE batched membership query instead of
        # one SELECT per ancestor level to avoid N+1 on deep hierarchies.
        ancestors = group.ancestors()
        ancestor_ids = [a.pk for a in ancestors]
        sorted_memberships = []
        if ancestor_ids:
            # An ancestor row whose stored role is outside GroupMembership.Role
            # grants nothing (user_has_group_access, get_board_role), so it is
            # not listed as an inherited member and does not hide a row from
            # a farther ancestor that does grant access (#1829). Direct rows
            # above are listed as stored, so an admin can see and remove one.
            inherited_memberships = (
                GroupMembership.objects
                .filter(group_id__in=ancestor_ids, role__in=GroupMembership.Role.values)
                .select_related("user", "group")
            )
            # Re-apply nearest-first ordering by sorting against the ancestors list.
            ancestor_rank = {pk: i for i, pk in enumerate(ancestor_ids)}
            sorted_memberships = sorted(inherited_memberships, key=lambda m: ancestor_rank.get(m.group_id, 999))
        # The highest ancestor role per user (#3034): a direct row's
        # inherited_role, and the row listed for a user with no direct one.
        by_user = {}
        for m in sorted_memberships:
            by_user.setdefault(m.user_id, {})[m.group_id] = m.role
        in_effect = {
            uid: highest_group_role(ancestor_ids, by_group) for uid, by_group in by_user.items()
        }
        result = [
            _group_member_row(
                m, source=None, include_site_admin=include_site_admin, include_all_content=include_all_content,
                inherited_role=in_effect[m.user_id][0] if m.user_id in in_effect else None,
                include_is_active=include_is_active,
            )
            for m in direct
        ]
        for m in sorted_memberships:
            if m.user_id not in seen_user_ids and in_effect[m.user_id][1] == m.group_id:
                result.append(_group_member_row(
                    m, source=(m.group_id, m.group.name),
                    include_site_admin=include_site_admin, include_all_content=include_all_content,
                    include_is_active=include_is_active,
                ))

        return Response(result)

    # Paged sibling of ``members`` (#1780), the same shape of fix #1317 made
    # for descendant-boards: a subgroup under a company-level root otherwise
    # returns the root's whole membership in one array. A separate operation,
    # not a ``?page_size`` switch, so the bare route's published type stays an
    # array (see descendant_boards_paged).
    @extend_schema(
        summary="Page through a group's direct and inherited members",
        description=(
            "Same member set and per-row shape as `GET /api/v1/groups/{id}/members/`, "
            "returned in pages. Direct members come first, then inherited members by "
            "ancestor distance (nearest first); within each, by membership `id` ascending. "
            "A user who is both a direct and an inherited member is listed once, as "
            "direct; one inherited from several ancestors is listed once, from the one "
            "with the highest role (the nearest, for equal roles). A membership added or removed during a walk can shift later rows."
        ),
        responses=GroupMembershipSerializer(many=True),
    )
    @action(
        detail=True,
        methods=["get"],
        url_path="members/paged",
        url_name="members-paged",
        pagination_class=OffsetCountPagination,
        filter_backends=[],
    )
    def members_paged(self, request, pk=None):
        """Paginated view of ``members`` (#1780), deduplicated in SQL.

        The bare list builds its deduplicated set in Python after reading
        every ancestor membership, which is the unbounded read. Here each
        membership gets a rank (0 for the group itself, 1 + distance for an
        ancestor) that orders the list, and a preference (the direct row, then
        the highest role, then the nearest ancestor) that picks each user's one
        surviving row in a correlated subquery, so the database returns one page of winners and
        a COUNT of them. The eligibility rule is the bare list's exactly: any
        direct row (listed as stored, so an admin can remove one with a bad
        role), and ancestor rows only with a valid role (#1829).
        """
        group = self.get_object()
        _require_group_member(request.user, group)

        from .models import user_is_group_admin
        include_site_admin = user_is_group_admin(request.user, group)
        include_all_content = include_site_admin and reads_all_content_access(request.user)

        ancestors = group.ancestors()
        ancestor_ids = [a.pk for a in ancestors]
        ancestor_names = {a.pk: a.name for a in ancestors}
        rank = Case(
            When(group_id=group.pk, then=Value(0)),
            *[When(group_id=aid, then=Value(i + 1)) for i, aid in enumerate(ancestor_ids)],
            output_field=IntegerField(),
        )
        eligible = GroupMembership.objects.filter(
            Q(group_id=group.pk)
            | Q(group_id__in=ancestor_ids, role__in=GroupMembership.Role.values)
        )
        # groups.roles.highest_group_role in SQL: lower is preferred. A step
        # per role is larger than any distance, so distance only breaks ties.
        step = len(ancestor_ids) + 1
        preference = Case(
            When(group_id=group.pk, then=Value(0)),
            *[
                When(
                    group_id=aid, role=role,
                    then=Value((max(GROUP_ROLE_RANK.values()) - role_rank) * step + i + 1),
                )
                for role, role_rank in GROUP_ROLE_RANK.items()
                for i, aid in enumerate(ancestor_ids)
            ],
            output_field=IntegerField(),
        )
        best = (
            eligible.filter(user_id=OuterRef("user_id"))
            .annotate(_p=preference).order_by("_p").values("_p")[:1]
        )
        winners = (
            eligible.annotate(_rank=rank, _preference=preference)
            .filter(_preference=Subquery(best))
            .select_related("user")
            .order_by("_rank", "id")
        )
        page = self.paginate_queryset(winners)
        # inherited_role of the page's direct rows (#3034): one query, for
        # those users only, the highest role; only roles that grant.
        direct_user_ids = [m.user_id for m in page if m.group_id == group.pk]
        above = {}
        if direct_user_ids and ancestor_ids:
            for uid, gid, role in GroupMembership.objects.filter(
                group_id__in=ancestor_ids, user_id__in=direct_user_ids,
                role__in=GroupMembership.Role.values,
            ).values_list("user_id", "group_id", "role"):
                above.setdefault(uid, {})[gid] = role
        rows = [
            _group_member_row(
                m,
                source=None if m.group_id == group.pk else (m.group_id, ancestor_names[m.group_id]),
                include_site_admin=include_site_admin, include_all_content=include_all_content,
                inherited_role=highest_group_role(ancestor_ids, above.get(m.user_id, {}))[0],
                include_is_active=group.owner_id == request.user.pk,
            )
            for m in page
        ]
        return self.get_paginated_response(rows)

    @extend_schema(
        summary="Update a member's role", methods=["PATCH"],
        # Schema only (#1783): the view reads `role` alone, not the inherited
        # GroupRequest. A raw schema rather than a serializer because
        # drf-spectacular renders every PATCH serializer as partial, and `role`
        # is required here (a body without it is a 400). A dict schema never
        # marks the body itself required, so the path is also listed in
        # visiban.schema_hooks._REQUIRED_BODIES.
        request={
            media_type: _GROUP_MEMBER_ROLE_REQUEST
            for media_type in ("application/json", "application/x-www-form-urlencoded", "multipart/form-data")
        },
        # The membership row without the list-only is_inherited/inherited_from.
        responses={200: GroupMemberRoleUpdateSerializer, 400: _GROUP_MEMBER_ROLE_UPDATE_400},
    )
    @extend_schema(
        summary="Remove a member",
        methods=["DELETE"],
        responses={
            204: None,
            400: _GROUP_MEMBER_REMOVE_400,
        },
    )
    @action(detail=True, methods=["patch", "delete"], url_path=r"members/(?P<user_id>[0-9]+)")
    def update_member(self, request, pk=None, user_id=None):
        from rest_framework.exceptions import NotFound
        group = self.get_object()
        _require_group_admin(request.user, group)
        # Beyond the 64-bit range no row can exist: same 404, not a DB overflow.
        if int(user_id) > 2**63 - 1:
            raise NotFound
        # Resolve through the membership row, so an unknown id, an inactive
        # user and an active user with no membership here all get the same
        # 404 (status and body). An inactive user who has a membership can
        # still be edited or removed.
        membership = (
            GroupMembership.objects.filter(group=group, user_id=user_id)
            .select_related("user")
            .first()
        )
        if membership is None:
            raise NotFound
        # The site-admin refusal applies only to an existing membership, so a
        # target with no membership here is answered the same whatever their
        # site role (#1706).
        if membership.user.is_site_admin and not request.user.is_site_admin:
            return Response(
                {"detail": "Cannot modify a site admin's group membership."},
                status=status.HTTP_403_FORBIDDEN,
            )
        target_user = membership.user
        if request.method == "DELETE":
            # Before deleting, snapshot board IDs in this group's subtree where
            # the user has no *direct* BoardMembership. Boards with a direct
            # membership are unaffected by group membership changes; boards
            # without one relied entirely on group-inherited access.
            #
            # This read runs BEFORE the removal's transaction (ATOMIC_REQUESTS
            # is not set), so a board placed under the subtree concurrently is
            # missing from it. The on_commit callback therefore reads the
            # subtree's boards again after commit and evicts from the union of
            # both reads (#2624); see _evict_lost_board_access.
            #
            # Other group paths (e.g. a sibling group that also covers the same
            # board) are not considered here. To avoid false positives the
            # callback re-resolves the user's role on every candidate board
            # after the deletion has committed; only boards where access is
            # truly gone receive the eviction broadcast.
            subtree_ids = _subtree_group_ids(group.pk)
            candidate_board_ids = _inherited_only_board_ids(subtree_ids, target_user.id)

            removed_user_id = target_user.id

            from .services import (
                MembershipChangeRefused,
                lock_membership_for_removal_or_demotion,
            )

            with transaction.atomic():
                try:
                    locked = lock_membership_for_removal_or_demotion(group.pk, target_user.pk)
                except MembershipChangeRefused as exc:
                    return Response({"detail": str(exc), "code": exc.code}, status=status.HTTP_400_BAD_REQUEST)
                if locked is None:
                    raise NotFound
                self._recheck_member_change(request, group, locked)
                GroupMembership.objects.filter(pk=locked.pk).delete()
                # A removed admin's links must not linger as active (#1510).
                _revoke_lapsed_admin_invite_links(target_user, group)
                # Nor the public share links they enabled through this group's
                # admin role (#1865); boards they still administer keep theirs.
                # Only an admin membership can carry that role: removing a lower
                # one never lowers a board role below admin (the next ancestor's
                # role, if any, applies instead).
                if locked.role == GroupMembership.Role.ADMIN:
                    from boards.services.share_links import revoke_lapsed_share_links
                    revoke_lapsed_share_links(enabler=target_user)

                def _evict_stale_ws(
                    uid=removed_user_id,
                    gid=group.pk,
                    board_ids=frozenset(candidate_board_ids),
                ):
                    """Broadcast member.removed to boards where the user lost all access.

                    Users who retain access via a direct board membership or
                    another group path are not evicted.
                    """
                    _evict_lost_board_access(uid, gid, board_ids)

                # robust: the membership row is already gone when this runs,
                # so a failure here must not answer 500 for a removal that
                # committed, nor skip the group-channel callback registered
                # below. Django logs the exception; the consumer's periodic
                # access re-check still closes the removed user's sockets.
                transaction.on_commit(_evict_stale_ws, robust=True)

                # Additive: notify the group channel so other admins viewing the
                # group page see the members list converge in real time. This is
                # distinct from the board-channel eviction above (which closes
                # stale board connections) — the group channel drives the members
                # panel. New event type; no existing payload shape changed (#1051).
                # Also sent to each subgroup whose members panel listed the user
                # as inherited and where they lost access (#2168). The subtree
                # read above ran before the transaction, so a subgroup created
                # under the group concurrently is missing from it; the callback
                # unions it with a fresh read after commit, as the board-channel
                # eviction does (#2624).
                group_id = group.pk

                def _broadcast_group_member_removed(
                    gid=group_id, uid=removed_user_id, sub_ids=frozenset(subtree_ids),
                    role=locked.role,
                ):
                    from .broadcast import broadcast_member_removed
                    # member.* mirrors the board channel's member.added/updated/
                    # removed naming so one frontend socket layer handles both.
                    # A subgroup that keeps the user through a farther ancestor
                    # gets member.updated with its new inherited row (#2175).
                    # The group's own frame must go out even if the fresh read
                    # fails (broadcast_member_removed's contract), so fall back
                    # to the pre-transaction subtree.
                    try:
                        descendants = sub_ids | _subtree_group_ids(gid)
                    except Exception as exc:  # noqa: BLE001 — best-effort re-read
                        descendants = sub_ids
                        logger.warning(
                            "group member.removed subtree re-read failed: group_id=%s error=%s",
                            gid,
                            type(exc).__name__,
                        )
                    broadcast_member_removed(gid, uid, descendants, removed_role=role)
                    # Their direct rows below lose this group as inherited_role (#3034).
                    from .broadcast import broadcast_member_descendant_direct_rows
                    broadcast_member_descendant_direct_rows(gid, uid)

                # robust for the same reason as the eviction above: the
                # publish runs after the removal committed.
                transaction.on_commit(_broadcast_group_member_removed, robust=True)

            return Response(status=status.HTTP_204_NO_CONTENT)
        # PATCH — update role
        role = require_json_object(request).get("role")
        if role not in GroupMembership.Role.values:
            return Response({"detail": f"Must be one of: {', '.join(GroupMembership.Role.values)}"}, status=status.HTTP_400_BAD_REQUEST)
        from .services import (
            MembershipChangeRefused,
            lock_membership_for_removal_or_demotion,
            set_member_role,
        )

        with transaction.atomic():
            # Group row, then the membership row (#1719). A role change that
            # queued behind a group delete's cascade updated no row and save()
            # inserted the membership again under the deleted group: a 500
            # from the deferred foreign key at COMMIT. It now answers 404, as
            # does a change whose membership was removed meanwhile. The row
            # is re-read under its lock and only ``role`` is written, so the
            # instance read before the lock cannot overwrite a concurrent
            # change. The caller's own standing is judged again below, under
            # the same lock: a demotion this request waited for refuses it.
            # The helper takes the admins' and the target's account rows, then
            # the group row (``FOR NO KEY UPDATE``, which also queues behind a
            # group delete and then finds the group gone, so a missing group
            # answers 404), then the membership rows (#1814), and refuses to demote the owner
            # or the last active admin, judged under the same locks as the write.
            # Taking a weaker group lock first would risk a lock-upgrade
            # deadlock against an ownership transfer.
            try:
                membership = lock_membership_for_removal_or_demotion(
                    group.pk, target_user.pk, new_role=role,
                )
            except MembershipChangeRefused as exc:
                return Response({"detail": str(exc), "code": exc.code}, status=status.HTTP_400_BAD_REQUEST)
            if membership is None:
                raise NotFound
            self._recheck_member_change(request, group, membership)
            # The one writer of a membership's role (#3036): sends
            # group_member_role_changed on commit when the role changed.
            previous_role = membership.role
            try:
                set_member_role(membership, role, actor=request.user, source="api")
            except MembershipChangeRefused as exc:
                # Rule 25: below an inherited admin. Nothing was written.
                return Response({"detail": str(exc), "code": exc.code}, status=status.HTTP_400_BAD_REQUEST)
            # A demoted admin's links must not linger as active (#1510).
            if role != GroupMembership.Role.ADMIN:
                _revoke_lapsed_admin_invite_links(target_user, group)
                # Nor the public share links they enabled through this
                # group's admin role (#1865).
                from boards.services.share_links import revoke_lapsed_share_links
                revoke_lapsed_share_links(enabler=target_user)
            # Pre-build the payload before registering the on_commit callback
            # so the closure carries plain data, not an ORM instance (#998).
            membership_data = direct_member_frame(membership)
            group_id = group.pk

            def _broadcast_membership_updated(
                gid=group_id, data=membership_data, uid=target_user.pk, was=previous_role,
            ):
                from .broadcast import (
                    broadcast_group_event,
                    broadcast_member_descendant_direct_rows,
                    broadcast_member_inherited_rows,
                )
                # member.* mirrors the board channel's member.added/updated/removed
                # naming so a single frontend socket layer handles both channels.
                broadcast_group_event(gid, _group_broadcast.EVT_MEMBER_UPDATED, data)
                # Subgroups that list the user inherited from this group now
                # show the new role (#2235).
                broadcast_member_inherited_rows(gid, uid, previous_role=was)
                # The user's direct rows below carry inherited_role (#3034).
                broadcast_member_descendant_direct_rows(gid, uid)

            transaction.on_commit(_broadcast_membership_updated)
        return Response(membership_data)

    # ------------------------------------------------------------------
    # Subgroups
    # ------------------------------------------------------------------

    @staticmethod
    def _recheck_member_change(request, group, membership):
        """Judge the caller again once ``membership`` is locked (security invariants, Rule 35).

        The same two rules ``update_member`` applies before the locks: group
        admin, and a site admin's membership is changed only by a site admin.
        Both the caller and the target are read from rows loaded after the
        locks were granted. Raises a 403; nothing has been written yet.
        """
        from rest_framework.exceptions import PermissionDenied

        account = require_group_admin_reread(request.user, group)
        if membership.user.is_site_admin and not account.is_site_admin:
            raise PermissionDenied("Cannot modify a site admin's group membership.")

    def _subgroups_queryset(self, request, group):
        """Return ``(subgroups, serializer_context)`` for ``subgroups`` and ``subgroups_paged``.

        Shared (#1885) so the paged sibling is a window over exactly the bare
        list's set and row shape, the same split as ``_descendant_boards_queryset``.
        """
        # Subgroup visibility follows the documented RBAC inheritance model:
        # parent-group membership implies visibility into descendant groups.
        # This aligns `subgroups` with `descendant_boards`, the sidebar tree,
        # and get_accessible_group_ids — previously the odd one out (see
        # commit 7ca7b6c9 "Finding 4", reversed for #846). Without this, a
        # member added to a parent group sees "0 boards" and no
        # "Show subgroup boards" toggle because the toggle renders only when
        # this endpoint returns subgroups, yet descendant-boards would
        # already expose those same boards if the UI knew to ask.
        from .models import get_accessible_group_ids
        accessible_ids = get_accessible_group_ids(request.user)
        subgroups = group.subgroups.filter(id__in=accessible_ids)
        # Annotate and prefetch so GroupSerializer avoids per-subgroup queries —
        # mirrors the approach in get_queryset().
        # The full parent chain (not just "parent") is loaded because
        # GroupSerializer walks it to decide whether each row is
        # navigation-only (group_access_resolver); with only "parent" loaded
        # that walk would issue lazy queries per subgroup.
        related = ["owner"] + ["__".join(["parent"] * d) for d in range(1, 7)]
        subgroups = prefetch_member_preview(annotate_group_counts(
            subgroups.select_related(*related, "health_status_changed_by").prefetch_related("labels")
        )).annotate(
            _is_starred=Exists(
                GroupFavorite.objects.filter(user=request.user, group=OuterRef("pk"))
            ),
        )
        # The resolver, not full_group_access, even though the caller passed
        # _require_group_member on ``group``: both walks are capped (the
        # access chain at _GROUP_TRAVERSAL_MAX_DEPTH groups, the descendant list
        # one level shallower), and trees created deeper before #1690
        # enforced that depth on create still exist, so a subgroup at the edge
        # of a deep tree can be listed here while the membership predicate, which
        # the subgroup's own nested routes use, does not cover it. The
        # resolver keeps this list consistent with those routes at one query.
        context = {
            "request": request,
            "group_access": group_access_resolver(request.user),
            "group_admin": group_admin_resolver(request.user),
            "group_role": group_role_resolver(request.user),
        }
        return subgroups, context

    # pagination_class=None: returns the full subgroup list in one payload,
    # never paginated; the bare array is the 1.0 contract. Bounded pages are
    # the additive ``subgroups/paged/`` sibling below (#1885).
    @extend_schema(
        summary="List direct subgroups of a group",
        description=(
            "Returns every accessible direct subgroup as one array. To read them in "
            "pages, use `GET /api/v1/groups/{id}/subgroups/paged/`."
        ),
        responses=GroupSerializer(many=True),
    )
    @action(detail=True, methods=["get"], pagination_class=None)
    def subgroups(self, request, pk=None):
        group = self.get_object()
        _require_group_member(request.user, group)
        subgroups, context = self._subgroups_queryset(request, group)
        return Response(GroupSerializer(subgroups, many=True, context=context).data)

    @extend_schema(
        summary="Page through the direct subgroups of a group",
        description=(
            "Same subgroup set and per-row shape as `GET /api/v1/groups/{id}/subgroups/`, "
            "returned in pages ordered by subgroup `id` ascending, so a rename or other "
            "edit does not move a row and a new subgroup is appended at the end."
        ),
        responses=GroupSerializer(many=True),
    )
    @action(
        detail=True,
        methods=["get"],
        url_path="subgroups/paged",
        url_name="subgroups-paged",
        pagination_class=OffsetCountPagination,
        filter_backends=[],
    )
    def subgroups_paged(self, request, pk=None):
        """Paginated view of ``subgroups`` (#1885); same gate, same set."""
        group = self.get_object()
        _require_group_member(request.user, group)
        subgroups, context = self._subgroups_queryset(request, group)
        # Order by a plain column so the paginator's COUNT drops the
        # annotations (see descendant_boards_paged).
        page = self.paginate_queryset(subgroups.order_by("id"))
        return self.get_paginated_response(GroupSerializer(page, many=True, context=context).data)

    # ------------------------------------------------------------------
    # Boards
    # ------------------------------------------------------------------

    def _group_boards_queryset(self, request, group):
        """Return ``(boards, serializer_context)`` for ``boards`` GET and ``boards_paged``.

        Shared (#1784) so the paged sibling is a window over exactly the bare
        list's set and row shape.
        """
        # Group membership implies access to the boards in the group —
        # no separate BoardMembership required. This means a viewer-role
        # group member can see all board names and metadata in the group
        # even without an explicit BoardMembership row. This is intentional:
        # adding someone to a group grants visibility into that group's
        # boards. Operators should document this in their onboarding guides
        # (see docs/features/rbac/roles.md).
        # Annotations mirror BoardViewSet.get_queryset() so BoardSerializer
        # can use the cached values instead of issuing 3 extra queries per board.
        from boards.models import Board, BoardFavorite
        from boards.views._helpers import annotate_board_counts, board_access_q
        boards = Board.objects.filter(group=group)
        if not request.user.can_access_all_content:
            # Same role validation as board detail: a stored role outside
            # the allowed set resolves to no access there, so it does not
            # list the board here either (#1769).
            boards = boards.filter(board_access_q(request.user))
        boards = annotate_board_counts(
            boards.select_related("owner", "group", "group__parent", "health_status_changed_by")
        ).annotate(
            _is_starred=Exists(
                BoardFavorite.objects.filter(board=OuterRef("pk"), user=request.user)
            ),
        )
        # ``?expand=group`` makes BoardSerializer.get_group_detail render a
        # GroupBriefSerializer per board; every board shares this one group,
        # so a single bulk ancestor map (same pattern as descendant_boards)
        # keeps get_ancestors from walking parent pointers per board (#1316).
        map_ids = {g.pk for g in group.ancestors()} | {group.pk}
        group_ancestor_map = {
            g["id"]: {"name": g["name"], "parent_id": g["parent_id"]}
            for g in Group.objects.filter(pk__in=map_ids).values("id", "name", "parent_id")
        }
        return boards, {"request": request, "group_ancestor_map": group_ancestor_map}

    # pagination_class=None: GET returns the full board list in one payload,
    # never paginated; the bare array is the 1.0 contract. Bounded pages are
    # the additive ``boards/paged/`` sibling below (#1784).
    @extend_schema(
        summary="List boards directly in a group",
        description=(
            "Returns every accessible board directly in the group as one array. To read "
            "them in pages, use `GET /api/v1/groups/{id}/boards/paged/`."
        ),
        methods=["GET"],
        responses=_BoardSerializer(many=True),
        parameters=[_EXPAND_QUERY_PARAMETER],
    )
    @extend_schema(
        summary="Create a board inside a group",
        methods=["POST"],
        request=_BoardSerializer,
        responses={201: _BoardSerializer},
    )
    @action(detail=True, methods=["get", "post"], pagination_class=None)
    def boards(self, request, pk=None):
        from boards.models import Board, Swimlane
        from boards.serializers import BoardSerializer

        group = self.get_object()
        _require_group_member(request.user, group)

        if request.method == "GET":
            boards, context = self._group_boards_queryset(request, group)
            return Response(BoardSerializer(boards, many=True, context=context).data)

        # POST — create a new board inside this group
        _require_group_admin(request.user, group)
        # The path group decides where the board goes (save() below overrides
        # it), so a `group` in the body is dropped before validation: it has
        # always been ignored here, and BoardSerializer.validate_group must not
        # turn an ignored key into a 400 (#1655).
        data = require_json_object(request)
        if "group" in data:
            data = data.copy()
            data.pop("group")
        serializer = BoardSerializer(data=data)
        serializer.is_valid(raise_exception=True)
        # Validated before any write so a non-string value is a 400 (#1669).
        swimlane_name = (optional_text(data, "swimlane_name") or "General")[:255]
        # Wrap the entire creation sequence in a transaction so a failure in any
        # step (column bulk_create, swimlane create, label copy, allowed_priorities
        # save) rolls back the board and membership — preventing orphaned rows.
        # Mirrors BoardViewSet.perform_create() in boards/views/boards.py.
        with transaction.atomic():
            # The group row before the board insert (#1638): a create into a
            # group being deleted answers 404 instead of failing the board's
            # deferred group foreign key at COMMIT (a 500).
            from .services import lock_group_for_board_placement
            if not lock_group_for_board_placement(group.pk):
                return Response({"detail": "Not found."}, status=status.HTTP_404_NOT_FOUND)
            # The admin check above ran before this transaction. Judge the
            # caller again against the group re-read inside it, so a change
            # committed since is seen (a fresh read; the lock above does not
            # make a demotion wait, see security-invariants Rule 6).
            require_group_admin_reread(request.user, group)
            board = serializer.save(owner=request.user, group=group)
            # A status sent on create is a change from nothing (#2242); same call
            # as BoardViewSet.perform_create, inside this transaction.
            from boards.models import BoardHealthChange
            record_if_changed(board, change_model=BoardHealthChange, from_status=None, user=request.user)
            # Create an explicit BoardMembership for the owner so they appear in the
            # board's member list. BoardViewSet.perform_create() does this too; without
            # it the owner relies on the implicit owner check in get_board_role(), but
            # no membership row would exist, causing the member list to appear empty.
            from boards.models import BoardMembership as _BM
            _BM.objects.create(board=board, user=request.user, role=_BM.Role.ADMIN)

            # `template` was already validated by BoardSerializer.is_valid()
            # above (unknown explicit slugs get a 400 before this point) —
            # resolve the same BoardTemplate row BoardViewSet.perform_create
            # uses, and apply it with the same shared helper, so group-scoped
            # board creation can no longer drift from the top-level endpoint
            # (previously this read its own separate BOARD_TEMPLATES dict
            # copy and never set is_done on any column — #1115).
            from boards.utils import create_template_columns, resolve_board_template
            template = resolve_board_template(serializer.validated_data.get("template", ""))
            create_template_columns(board, template, actor=request.user)

            Swimlane.objects.create(board=board, name=swimlane_name, position=0, color="#6B7280")

            # Apply group defaults: copy shared labels and allowed priorities
            from boards.models import Label as BoardLabel
            # list() evaluates the queryset once; .exists() + iteration would fire two queries.
            group_labels = list(group.labels.all())
            if group_labels:
                BoardLabel.objects.bulk_create([
                    BoardLabel(board=board, name=gl.name, color=gl.color)
                    for gl in group_labels
                ], ignore_conflicts=True)

            # Sanitized rather than copied raw (#1187) — see
            # _sanitize_group_allowed_priorities for why a raw model-level
            # save here would bypass BoardSerializer.validate_allowed_priorities
            # and could propagate a pre-#1169 group's unbounded/undeduped data.
            allowed = _sanitize_group_allowed_priorities(group.get_allowed_priorities())
            if allowed != ["low", "medium", "high", "urgent"]:
                board.allowed_priorities = allowed
                board.save(update_fields=["allowed_priorities"])

            if serializer.validated_data.get("example_cards", False):
                from boards.services.example_cards import add_example_cards
                add_example_cards(board, actor=request.user)

            # Re-fetch with annotations so BoardSerializer.get_member_count / card_count /
            # is_starred reads from annotation fast-paths instead of issuing 3 fallback queries
            # — both for the broadcast payload below and for the response.
            from boards.models import BoardFavorite as _BoardFavorite
            from boards.views._helpers import annotate_board_counts
            board = annotate_board_counts(Board.objects.select_related("owner", "group")).annotate(
                _is_starred=Exists(_BoardFavorite.objects.filter(board=OuterRef("pk"), user=request.user)),
            ).get(pk=board.pk)

            # Broadcast board.created so live sessions (group dashboards, sidebars)
            # can refresh their board list without a manual reload. Mirrors the
            # broadcast in BoardViewSet.perform_create so the event contract is
            # identical regardless of which endpoint created the board. Deferred
            # with on_commit so subscribers never see a board that later rolls back.
            from boards.broadcast import broadcast_board_event as _broadcast_board_event
            from boards.broadcast import persist_board_event as _persist_board_event
            from .broadcast import broadcast_group_event as _broadcast_group_event
            _board_id = board.id
            _board_event_payload = BoardSerializer(board, context={"request": request}).data
            _group_id = group.id
            # Persisted inside this transaction (#1114); the board and group
            # channels keep firing from one on_commit callback.
            _event_id = _persist_board_event(
                _board_id, _group_broadcast.EVT_BOARD_CREATED, _board_event_payload,
                actor_id=request.user.id,
            )
            def _broadcast_created(
                bid=_board_id, bd=_board_event_payload, gid=_group_id, eid=_event_id,
                aid=request.user.id,
            ):
                _broadcast_board_event(
                    bid, _group_broadcast.EVT_BOARD_CREATED, bd, event_id=eid, actor_id=aid,
                )
                # Powers live refresh of GroupDetail's boards list (#753).
                _broadcast_group_event(gid, _group_broadcast.EVT_BOARD_CREATED, bd, actor_id=aid)
            transaction.on_commit(_broadcast_created)

        return Response(BoardSerializer(board, context={"request": request}).data, status=status.HTTP_201_CREATED)

    @extend_schema(
        summary="Page through the boards directly in a group",
        description=(
            "Same board set and per-board shape as `GET /api/v1/groups/{id}/boards/`, "
            "returned in pages ordered by board `id` ascending: an in-place edit does not "
            "move a board, and a board created in the group is appended at the end. A "
            "board moved into the group or newly granted access can insert an earlier "
            "row; a deletion, a move out, or removed access can skip one."
        ),
        responses=_BoardSerializer(many=True),
        parameters=[_EXPAND_QUERY_PARAMETER],
    )
    @action(
        detail=True,
        methods=["get"],
        url_path="boards/paged",
        url_name="boards-paged",
        pagination_class=OffsetCountPagination,
        filter_backends=[],
    )
    def boards_paged(self, request, pk=None):
        """Paginated view of ``boards`` GET (#1784); same gate, same set.

        Ordered by ``id`` rather than ``Board.Meta.ordering`` (``-updated_at``)
        for the reason descendant_boards_paged gives: offset paging over a key
        that changes on every edit moves boards between pages mid-walk.
        """
        from boards.serializers import BoardSerializer

        group = self.get_object()
        _require_group_member(request.user, group)
        boards, context = self._group_boards_queryset(request, group)
        page = self.paginate_queryset(boards.order_by("id"))
        return self.get_paginated_response(BoardSerializer(page, many=True, context=context).data)

    # ------------------------------------------------------------------
    # Descendant boards
    # ------------------------------------------------------------------

    def _descendant_boards_queryset(self, request, group):
        """Return ``(boards, serializer_context)`` for the descendant-boards actions.

        Shared by ``descendant_boards`` (the full bare list) and
        ``descendant_boards_paged`` (#1317, the opt-in paginated sibling) so the
        two can never disagree on which boards a caller sees or on the shape of
        each board: the paged endpoint is a windowed view of exactly this set,
        not a re-implementation of it.

        The visible set is intersected with get_group_ids_for_board_access(),
        the group set the board list uses, and filtered with the same
        predicate as get_accessible_boards_queryset() (``board_access_q``), so
        a board listed here is exactly one on which get_board_role() resolves
        a role, including for a stored role outside the allowed set (that
        grants nothing and blocks group inheritance). The descendant reach
        matches the role ladder's ancestor reach. The returned queryset carries no explicit ordering —
        each caller decides (the bare list keeps ``Board.Meta.ordering``).
        """
        from boards.models import Board, BoardFavorite
        from boards.views._helpers import annotate_board_counts, board_access_q
        from .models import get_group_ids_for_board_access, _GROUP_TRAVERSAL_MAX_DEPTH

        # Collect the groups whose boards this user may access, then filter to
        # only those that are descendants of the target group (including the
        # group itself).
        accessible_ids = get_group_ids_for_board_access(request.user)

        # Walk down from the target group to find all descendant group IDs.
        # Bounded BFS: at most _GROUP_TRAVERSAL_MAX_DEPTH (=6) round-trips,
        # one query per level. A recursive CTE would collapse this to a
        # single query but adds PG-specific raw SQL; the fixed cap keeps
        # the cost predictable and well below problematic levels (#793).
        descendant_ids = {group.pk}
        frontier = {group.pk}
        for _ in range(_GROUP_TRAVERSAL_MAX_DEPTH):
            if not frontier:
                break
            children = set(
                Group.objects.filter(parent__in=frontier)
                .exclude(id__in=descendant_ids)
                .values_list("id", flat=True)
            )
            descendant_ids |= children
            frontier = children

        # Intersect with what the user is allowed to see.
        visible_descendant_ids = descendant_ids & accessible_ids

        boards = (
            Board.objects.filter(group_id__in=visible_descendant_ids)
            # ``group__parent`` joins the immediate parent so
            # GroupBriefSerializer.parent_name (a method field reading
            # ``group.parent.name``)
            # doesn't issue a per-board lookup when the response is serialized.
            # #845 adds ancestors via a dedicated bulk map, but parent_name
            # is a separate field path that has its own N+1 if not joined here.
            .select_related("owner", "group", "group__parent", "health_status_changed_by")
        )
        if not request.user.can_access_all_content:
            boards = boards.filter(board_access_q(request.user))
        boards = annotate_board_counts(boards).annotate(
            _is_starred=Exists(
                BoardFavorite.objects.filter(board=OuterRef("pk"), user=request.user)
            ),
        )

        # Build a one-query ancestor map for every group we may need to resolve
        # while serializing — the descendants plus any ancestor of the target
        # group. Without this, GroupBriefSerializer.get_ancestors would walk
        # parent pointers per board (#845 N+1 mitigation). Sized by the
        # subtree's group count, not its board count, so the paged endpoint
        # builds the same map rather than a per-page one: a board's
        # ``ancestors`` chain then reads identically from both endpoints.
        ancestor_ids = {g.pk for g in group.ancestors()}
        map_ids = visible_descendant_ids | ancestor_ids | {group.pk}
        group_ancestor_map = {
            g["id"]: {"name": g["name"], "parent_id": g["parent_id"]}
            for g in Group.objects.filter(pk__in=map_ids).values("id", "name", "parent_id")
        }

        # Force ``?expand=group`` internally so BoardSerializer returns the
        # GroupBriefSerializer payload (including ancestors) for every board —
        # the GroupDetail boards list needs the full relative path to render
        # its metadata column (#845). Uses the ``_force_expand`` context flag
        # rather than mutating the request so the public expand API is unchanged.
        context = {
            "request": request,
            "_force_expand": {"group"},
            "group_ancestor_map": group_ancestor_map,
        }
        return boards, context

    # pagination_class=None: returns the full descendant board list in one
    # payload, never paginated. It stays that way: the bare array is the 1.0
    # contract existing callers parse, so a client that needs bounded pages
    # uses the additive ``descendant-boards/paged/`` sibling below (#1317)
    # rather than a query param that would switch this operation's response
    # type between an array and an envelope.
    @extend_schema(
        summary="List boards in a group and all its descendant subgroups",
        description=(
            "Returns every accessible board in the subtree as one array. For a large "
            "group tree, page through the same set with "
            "`GET /api/v1/groups/{id}/descendant-boards/paged/` instead."
        ),
        responses=_BoardSerializer(many=True),
    )
    @action(detail=True, methods=["get"], url_path="descendant-boards", pagination_class=None)
    def descendant_boards(self, request, pk=None):
        """Return all boards in this group and all its descendants that the user can access.

        This endpoint answers the question "what boards live anywhere inside this group
        subtree?" — including boards in deeply nested subgroups.  It stays as the documented
        public contract (the bare array).  The GroupDetail subgroup-boards list no longer reads it:
        it pages through ``descendant-boards/paged/`` via ``getGroupDescendantBoardsPaged``.
        See ``_descendant_boards_queryset`` for how the visible set is computed.
        """
        from boards.serializers import BoardSerializer

        group = self.get_object()
        _require_group_member(request.user, group)

        boards, context = self._descendant_boards_queryset(request, group)
        return Response(BoardSerializer(boards, many=True, context=context).data)

    # Paginated with the project-standard {count, offset, page_size, results}
    # envelope (OffsetCountPagination, pinned here rather than inherited so a
    # change to the viewset default cannot silently reshape this response).
    # A separate operation, not a ``?page_size`` switch on descendant-boards/,
    # because OpenAPI cannot type a response by query param: the switch would
    # have to publish descendant-boards/ as ``oneOf[array, envelope]``, which
    # changes the generated client type every existing caller compiles against
    # (#1317).
    @extend_schema(
        summary="Page through boards in a group and all its descendant subgroups",
        description=(
            "Same board set and per-board shape as "
            "`GET /api/v1/groups/{id}/descendant-boards/`, returned in pages. "
            "Ordered by board `id` ascending: an in-place edit does not move a board, "
            "and a board created in the subtree during a walk is appended at the end. "
            "A board moved into the subtree, a subgroup re-parented into it, or a newly "
            "granted membership can insert earlier rows (a later row may repeat on the "
            "next page); a deletion, a move out, or removed access can skip a row."
        ),
        responses=_BoardSerializer(many=True),
    )
    @action(
        detail=True,
        methods=["get"],
        url_path="descendant-boards/paged",
        url_name="descendant-boards-paged",
        pagination_class=OffsetCountPagination,
        # No filter backends: the action never calls filter_queryset() and
        # always orders by ``id`` (see docstring), so the viewset's ``ordering``
        # param must not be published for an operation that would ignore it.
        filter_backends=[],
    )
    def descendant_boards_paged(self, request, pk=None):
        """Paginated view of ``descendant_boards`` for large group trees (#1317).

        The access gate and visible set are exactly ``descendant_boards``'s
        (shared helper); pagination only windows the already-filtered queryset,
        so no page can reach a board the full list would not return. Ordering
        is by ``id`` rather than ``Board.Meta.ordering`` (``-updated_at``):
        offset pagination over a key that changes on every edit would move a
        board between pages mid-walk, duplicating or skipping it, while boards
        created in the subtree append at the end of an ascending ``id`` order.
        Moves into or out of the subtree and access changes still shift the
        window, as with any offset pagination (docs/api/group-boards.md).
        """
        from boards.serializers import BoardSerializer

        group = self.get_object()
        _require_group_member(request.user, group)

        boards, context = self._descendant_boards_queryset(request, group)
        # The paginator's COUNT(*) stays a bare count only while no filter or
        # ordering references the helper's annotations (Django strips unused
        # ones from count()); order by a plain column, never an annotation.
        page = self.paginate_queryset(boards.order_by("id"))
        return self.get_paginated_response(BoardSerializer(page, many=True, context=context).data)

    # ------------------------------------------------------------------
    # Ownership transfer
    # ------------------------------------------------------------------

    # Schema only (#1783): the view reads these two keys, not a GroupRequest.
    # Both are required in practice: a missing new_owner_id answers 400 ("must
    # already be a member") and a missing confirmation never matches the name.
    @extend_schema(
        request=inline_serializer(
            name="GroupTransferOwnership",
            fields={
                "new_owner_id": drf_serializers.IntegerField(
                    help_text="User id of the new owner; must be an active admin of the group, directly or through a parent group.",
                ),
                "confirmation": drf_serializers.CharField(
                    help_text="Must exactly match the group's name (case-sensitive).",
                ),
            },
        ),
        responses={200: GroupSerializer},
    )
    @action(detail=True, methods=["post"], url_path="transfer-ownership")
    def transfer_ownership(self, request, pk=None):
        from rest_framework.exceptions import PermissionDenied
        # A JSON body that parses to a non-mapping (a bare number/string/array/
        # null/bool — valid JSON, just not a JSON *object*) makes
        # `request.data.get(...)` below raise AttributeError, uncaught, as an
        # unhandled 500 instead of the documented 400 (#1120 baseline finding
        # — same class as CardViewSet.move's fix, found separately by
        # schemathesis's negative-data fuzzing on this endpoint).
        #
        # Checked after the object lookup (404) and the owner check (403), not
        # before them (#2225, security-invariants Rule 18): a caller who may not
        # touch this group learns that before learning about their body.
        group = self.get_object()

        # Only current owner can transfer
        if not _is_owner_with_admin_membership(request.user, group):
            raise PermissionDenied("Only the group owner can transfer ownership.")

        if not isinstance(request.data, dict):
            return Response(
                {"detail": "Request body must be a JSON object."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        new_owner_id = request.data.get("new_owner_id")
        if new_owner_id is not None:
            # Missing keeps the existing 400 "must already be a member"; a
            # present but non-integer/out-of-range id is a 400, not a 500 (#1669).
            new_owner_id = coerce_int_id(new_owner_id, "new_owner_id")
        confirmation = request.data.get("confirmation", "")

        # Require typing the group name as confirmation
        if confirmation != group.name:
            return Response(
                {"detail": "Confirmation does not match the group name."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Transfer: new owner gets owner role, previous owner becomes admin.
        # The rules live in ``transfer_group_ownership`` so the Django admin
        # action applies the same ones.
        from django.db import transaction
        from .services import (
            GroupGone,
            GroupTransferError,
            GroupTransferForbidden,
            transfer_group_ownership,
        )
        with transaction.atomic():
            try:
                # ``require_active``: a deactivated admin cannot act for the
                # group, so handing it to one would leave it owned by an
                # unusable account, repairable only by a superuser (#1828).
                # Judged under the new owner's account row lock, the same
                # check the Django admin transfer applies.
                group = transfer_group_ownership(
                    group.pk, new_owner_id, expected_owner_id=request.user.id,
                    require_active=True, actor=request.user,
                )
            except GroupGone:
                # Queued on the row lock behind a delete of the group (#1719).
                return Response({"detail": "Not found."}, status=status.HTTP_404_NOT_FOUND)
            except GroupTransferForbidden as exc:
                # The account was deactivated while this request waited: the
                # 403 the check above gives. A changed owner keeps its
                # documented 400 below.
                raise PermissionDenied(str(exc))
            except GroupTransferError as exc:
                return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
            # Re-fetch through ``get_queryset`` so the ``_member_count``,
            # ``_board_count``, ``_subgroup_count`` and ``_is_starred``
            # annotations are populated.  Without the annotations the
            # GroupSerializer method fields fall through to four live count
            # subqueries each, doubled across the broadcast and response
            # serializations — eight avoidable queries per request (#993).
            annotated = self.get_queryset().get(pk=group.pk)
            # Full detail: only the owner reaches this point, and the payload
            # goes to this group's own channel (members only).
            group_data = GroupSerializer(
                annotated, context={"request": request, "group_access": full_group_access},
            ).data

            def _broadcast_transfer(
                gid=group.pk, data=group_data, aid=request.user.id, uids=(new_owner_id, request.user.id),
            ):
                from .broadcast import (
                    broadcast_group_event,
                    broadcast_member_descendant_direct_rows,
                    broadcast_member_inherited_rows,
                )
                broadcast_group_event(gid, _group_broadcast.EVT_GROUP_UPDATED, data, actor_id=aid)
                # The transfer makes the new owner, and keeps the previous
                # one, an admin of this group: a role change (or none) for
                # each, which subgroups inheriting their rows must see (#2235).
                for uid in uids:
                    broadcast_member_inherited_rows(gid, uid, actor_id=aid)
                    # Their direct rows below carry inherited_role (#3034).
                    broadcast_member_descendant_direct_rows(gid, uid, actor_id=aid)

            transaction.on_commit(_broadcast_transfer)

        # Note (#952): the board channel intentionally does not receive an
        # ownership-transferred event.  Board UI surfaces (header, settings,
        # toolbar) do not show group ownership; only GroupDetail does, and it
        # already refetches on the existing group-channel ``group.updated``
        # event.  Adding a board-channel fanout would create permanent
        # contract surface (events cannot be removed without a major bump)
        # for no client benefit.

        return Response(group_data)

    # ------------------------------------------------------------------
    # Invite links
    # ------------------------------------------------------------------

    @staticmethod
    def _group_invite_links_queryset(group):
        """The links ``invite-links/`` GET lists, unordered.

        Shared (#2253) so ``invite-links/paged/`` is a window over exactly the
        bare list's set.
        """
        return GroupInviteLink.objects.filter(
            Q(group=group) & (Q(is_active=True) | Q(used_at__isnull=False))
        ).select_related("created_by")

    @extend_schema(
        summary="List invite links for a group",
        description=(
            "Returns every listed invite link as one array, including consumed and expired "
            "ones, so the list grows with use. To read them in pages, use "
            "`GET /api/v1/groups/{id}/invite-links/paged/`."
        ),
        methods=["GET"],
        responses=GroupInviteLinkSerializer(many=True),
    )
    @extend_schema(
        summary="Create an invite link for a group",
        methods=["POST"],
        request=GroupInviteLinkCreateSerializer,
        # The raw token is appended to GroupInviteLinkSerializer's own fields
        # by hand below (never persisted) — GroupInviteLink.token in
        # frontend/src/types/index.ts is optional for exactly this reason.
        responses={201: GroupInviteLinkSerializer},
    )
    # pagination_class=None (#1359 sweep): GET returns the full link list as a
    # bare array, never paginated — same envelope drift as saved-filters.
    @action(
        detail=True, methods=["get", "post"], url_path="invite-links", pagination_class=None,
        required_scopes=INVITE_CREATE_SCOPES,
    )
    def invite_links(self, request, pk=None):
        group = self.get_object()
        _require_group_admin(request.user, group)

        if request.method == "GET":
            # Include consumed single-use links so admins can audit past usage.
            links = self._group_invite_links_queryset(group).order_by("created_at")
            return Response(GroupInviteLinkSerializer(links, many=True).data)

        from .services import lock_group_row

        # Validated before the lock: a malformed body needs no row lock.
        create_serializer = GroupInviteLinkCreateSerializer(data=request.data)
        if not create_serializer.is_valid():
            return Response(create_serializer.errors, status=status.HTTP_400_BAD_REQUEST)
        validated = create_serializer.validated_data
        # Always set (#1727): the serializer refuses null and defaults an
        # omitted value, so a new shareable link can never be open-ended.
        expires_at = timezone.now() + datetime.timedelta(days=validated["expiry_days"])

        with transaction.atomic():
            # The group row first (#1719), FOR NO KEY UPDATE: a create behind
            # a group delete answers 404 instead of failing the invite's
            # deferred group foreign key at COMMIT (a 500), and two creates
            # serialize on it, so they cannot both read a count of 4 below.
            # It does not block the FOR KEY SHARE writers (labels, star,
            # board placement). A role change takes this same lock, so one
            # this request waited for is seen by the re-check below.
            if not lock_group_row(group.pk):
                return Response({"detail": "Not found."}, status=status.HTTP_404_NOT_FOUND)
            require_group_admin_reread(request.user, group)
            # POST — create a new invite link (max 5 active per group)
            # Active count excludes consumed single-use links — they are dead weight —
            # and emailed links (#731), which have their own cap in
            # invite_link_send so a round of emailed invites never blocks the admin
            # from minting a shareable link.
            active_count = GroupInviteLink.objects.filter(
                group=group, is_active=True, used_at__isnull=True,
                delivery=GroupInviteLink.Delivery.LINK,
                # A link whose role can never redeem reports revoked and holds
                # no slot (#2015).
                role__in=GroupInviteLink.redeemable_roles(),
            ).count()
            if active_count >= 5:
                return Response(
                    {"detail": "Maximum of 5 active invite links per group."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            link, raw_token = GroupInviteLink.generate(
                group=group,
                created_by=request.user,
                name=validated["name"],
                role=validated["role"],
                expires_at=expires_at,
                single_use=validated["single_use"],
            )
            data = GroupInviteLinkSerializer(link).data
        data["token"] = raw_token
        return Response(data, status=status.HTTP_201_CREATED)

    @extend_schema(
        summary="Page through a group's invite links",
        description=(
            "Same link set and per-row shape as `GET /api/v1/groups/{id}/invite-links/`, "
            "returned in pages ordered by creation time, oldest first, with the link `id` as "
            "a tiebreaker. Requires group admin. A link created during a walk is appended at "
            "the end."
        ),
        responses=GroupInviteLinkSerializer(many=True),
    )
    @action(
        detail=True,
        methods=["get"],
        url_path="invite-links/paged",
        url_name="invite-links-paged",
        pagination_class=OffsetCountPagination,
        filter_backends=[],
    )
    def invite_links_paged(self, request, pk=None):
        """Paginated view of ``invite_links`` GET (#2253); same gate, same set."""
        group = self.get_object()
        _require_group_admin(request.user, group)
        links = self._group_invite_links_queryset(group).order_by("created_at", "id")
        page = self.paginate_queryset(links)
        return self.get_paginated_response(GroupInviteLinkSerializer(page, many=True).data)

    @extend_schema(
        summary="Email a single-use invite link to one address",
        request=GroupInviteLinkEmailSerializer,
        responses={
            202: inline_serializer(
                name="GroupInviteEmailSent",
                fields={
                    "detail": drf_serializers.CharField(),
                    "sent_to": drf_serializers.CharField(),
                    "delivery": drf_serializers.CharField(required=False),
                },
            ),
            400: InviteEmailBadRequestSerializer,
            403: InviteEmailErrorSerializer,
            502: InviteEmailErrorSerializer,
        },
    )
    @action(
        detail=True, methods=["post"], url_path="invite-links/send",
        required_scopes=INVITE_CREATE_SCOPES,
    )
    def invite_link_send(self, request, pk=None):
        """Mint a single-use link and email it to one address (#731).

        Enumeration: the response is identical whether the address belongs to a
        member, an existing non-member user, or nobody, and the mail is always
        sent — otherwise a group admin could probe which addresses have accounts
        on the instance. The raw token only ever travels in the email; it is
        never returned here.
        """
        from visiban import invite_email

        if not invite_email.invite_email_enabled():
            return Response(
                {
                    "code": invite_email.CODE_INVITE_EMAIL_DISABLED,
                    "detail": "Sending invites by email is disabled on this instance.",
                },
                status=status.HTTP_403_FORBIDDEN,
            )

        group = self.get_object()
        _require_group_admin(request.user, group)

        serializer = GroupInviteLinkEmailSerializer(data=request.data)
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
        validated = serializer.validated_data

        with transaction.atomic():
            # Lock the group row so two concurrent sends cannot both read a
            # count of 49 and overshoot the emailed-link cap. A send that
            # queued behind a delete of the group finds it gone and answers
            # 404, not a 500 from the invite's deferred foreign key (#1719).
            if Group.objects.select_for_update().filter(pk=group.pk).first() is None:
                return Response({"detail": "Not found."}, status=status.HTTP_404_NOT_FOUND)
            require_group_admin_reread(request.user, group)
            # An invite whose role can never redeem (a pre-#2006 admin invite,
            # or a role outside the enum, #2015) holds no slot.
            pending_emailed = GroupInviteLink.objects.filter(
                group=group,
                delivery=GroupInviteLink.Delivery.EMAIL,
                is_active=True,
                used_at__isnull=True,
                expires_at__gt=timezone.now(),
                role__in=GroupInviteLink.redeemable_roles(),
            ).count()
            if pending_emailed >= GROUP_MAX_PENDING_EMAILED_INVITES:
                return Response(
                    {
                        "code": "invite_email_cap_reached",
                        "detail": (
                            f"Maximum of {GROUP_MAX_PENDING_EMAILED_INVITES} pending emailed "
                            "invites per group. Revoke some or wait for them to expire."
                        ),
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )
            # Throttles last, so a request refused for any other reason
            # (permission, validation, cap) spends no budget. Raising here
            # rolls the transaction back before anything is minted.
            recorded_throttles = invite_email.check_send_throttles(request, self, group_id=group.pk)
            link, raw_token = GroupInviteLink.generate(
                group=group,
                created_by=request.user,
                role=validated["role"],
                expires_at=timezone.now() + datetime.timedelta(days=validated["expiry_days"]),
                single_use=True,
                delivery=GroupInviteLink.Delivery.EMAIL,
                # Bind the invite to this address (#1678); only a keyed hash is stored.
                recipient_email=validated["email"],
            )

            def _broadcast_invite_created(gid=group.pk, lid=link.pk):
                # Minimal payload, like invite_link.revoked: group-channel
                # subscribers include non-admin members, so clients refetch the
                # admin-only list rather than receiving link details here.
                from .broadcast import broadcast_group_event
                broadcast_group_event(gid, _group_broadcast.EVT_INVITE_LINK_CREATED, {"id": lid})

            transaction.on_commit(_broadcast_invite_created)

        # Sent after the commit, never inside the transaction: an SMTP session
        # must not run while the group row lock is held.
        message = invite_email.build_group_invite_message(
            group_name=group.name,
            inviter_name=request.user.username,
            raw_token=raw_token,
            expires_at=link.expires_at,
            to=validated["email"],
        )
        error_code = invite_email.send_invite_message(
            message, link_pk=link.pk, prefix=link.prefix, actor_id=request.user.pk, kind="group",
        )
        if error_code is not None:
            invite_email.refund_send_throttles(recorded_throttles)
            # A link whose email never left would sit in the pending list as a
            # live credential nobody holds — revoke it so the admin can retry.
            with transaction.atomic():
                GroupInviteLink.objects.filter(pk=link.pk).update(is_active=False)

                def _broadcast_invite_revoked(gid=group.pk, lid=link.pk):
                    from .broadcast import broadcast_group_event
                    broadcast_group_event(gid, _group_broadcast.EVT_INVITE_LINK_REVOKED, {"id": lid})

                transaction.on_commit(_broadcast_invite_revoked)
            return Response(
                {
                    "code": error_code,
                    "detail": "The invite email could not be sent. The link was revoked.",
                },
                status=status.HTTP_502_BAD_GATEWAY,
            )

        body = {"detail": "Invite sent", "sent_to": validated["email"]}
        if invite_email.delivers_to_console():
            body["delivery"] = "console"
        return Response(body, status=status.HTTP_202_ACCEPTED)

    # link_id is digits-only (#731): without the constraint this pattern also
    # matched "invite-links/send/" and, depending on route order, answered the
    # send endpoint's POST with 405.
    # The 400 is runtime behavior the schema omitted (#1912): drf-spectacular
    # only knew the DELETE default of 204.
    @extend_schema(
        responses={
            204: None,
            400: inline_serializer(
                name="GroupInviteRevokeRefused", fields={"detail": drf_serializers.CharField()},
            ),
            404: inline_serializer(
                name="GroupInviteRevokeNotFound", fields={"detail": drf_serializers.CharField()},
            ),
        },
    )
    @action(detail=True, methods=["delete"], url_path=r"invite-links/(?P<link_id>[0-9]+)")
    def revoke_invite_link(self, request, pk=None, link_id=None):
        from .services import lock_group_row

        group = self.get_object()
        _require_group_admin(request.user, group)
        with transaction.atomic():
            # Group row, then the invite row (#1719): the order redemptions
            # and the group delete take. A revoke that queued behind a delete
            # used to find its row gone at save(update_fields=...) and raise
            # (a 500); it now answers 404. Reading the link under its lock
            # also sees a redemption that consumed it meanwhile.
            if not lock_group_row(group.pk):
                return Response({"detail": "Not found."}, status=status.HTTP_404_NOT_FOUND)
            require_group_admin_reread(request.user, group)
            link = get_object_or_404(
                GroupInviteLink.objects.select_for_update(), pk=link_id, group=group, is_active=True,
            )
            # A consumed single-use link must not be revoked: doing so would flip
            # is_active=False on a link that already has used_at set, producing an
            # ambiguous state where status() returns "revoked" instead of "used",
            # silently discarding the consumption history from the audit list.
            if link.used_at is not None:
                return Response(
                    {"detail": "This link has already been consumed and cannot be revoked."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            link.is_active = False
            link.save(update_fields=["is_active"])
            # Additive: notify the group channel so other admins with the invite
            # panel open see the link drop to revoked in real time rather than
            # showing it as active until reload. New event type; deferred to
            # on_commit so it never fires on a rolled-back revoke (#1051).
            revoked_group_id = link.group_id
            revoked_link_id = link.pk

            def _broadcast_invite_revoked(gid=revoked_group_id, lid=revoked_link_id):
                from .broadcast import broadcast_group_event
                broadcast_group_event(gid, _group_broadcast.EVT_INVITE_LINK_REVOKED, {"id": lid})

            transaction.on_commit(_broadcast_invite_revoked)
        return Response(status=status.HTTP_204_NO_CONTENT)

    # ------------------------------------------------------------------
    # Board defaults (shared labels, allowed priorities, default role)
    # ------------------------------------------------------------------

    @extend_schema(
        summary="List a group's shared label library", methods=["GET"],
        description=(
            "Returns every label as one array. To read them in pages, use "
            "`GET /api/v1/groups/{id}/labels/paged/`."
        ),
        responses=GroupLabelSerializer(many=True),
    )
    @extend_schema(
        summary="Create a group shared label", methods=["POST"],
        request=GroupLabelSerializer, responses={201: GroupLabelSerializer},
    )
    # pagination_class=None: GET returns the full label library in one payload, never paginated.
    @action(detail=True, methods=["get", "post"], url_path="labels", pagination_class=None)
    def group_labels(self, request, pk=None):
        """GET/POST group-level shared label library."""
        group = self.get_object()
        _require_group_member(request.user, group)

        if request.method == "GET":
            return Response(GroupLabelSerializer(group.labels.all(), many=True).data)

        # POST — create a label (admin only)
        _require_group_admin(request.user, group)
        from .services import lock_group_for_child_write

        serializer = GroupLabelSerializer(data=request.data, context={"group": group})
        serializer.is_valid(raise_exception=True)
        with transaction.atomic():
            # The group row before the label insert (#1719): a create behind
            # a group delete answers 404, not a 500 from the label's deferred
            # group foreign key at COMMIT.
            if not lock_group_for_child_write(group.pk):
                return Response({"detail": "Not found."}, status=status.HTTP_404_NOT_FOUND)
            label = serializer.save(group=group)
            label_data = GroupLabelSerializer(label).data
            gid = group.pk

            def _broadcast_label_created(g=gid, data=label_data):
                from .broadcast import broadcast_group_event
                broadcast_group_event(g, _group_broadcast.EVT_GROUP_LABEL_CREATED, data)

            transaction.on_commit(_broadcast_label_created)
        return Response(label_data, status=status.HTTP_201_CREATED)

    @extend_schema(
        summary="Page through a group's shared label library",
        description=(
            "Same labels and per-row shape as `GET /api/v1/groups/{id}/labels/`, returned in "
            "pages ordered by label `id` ascending. Requires group membership."
        ),
        responses=GroupLabelSerializer(many=True),
    )
    @action(
        detail=True,
        methods=["get"],
        url_path="labels/paged",
        url_name="labels-paged",
        pagination_class=OffsetCountPagination,
        filter_backends=[],
    )
    def group_labels_paged(self, request, pk=None):
        """Paginated view of ``group_labels`` GET (#2256); same gate, same set."""
        group = self.get_object()
        _require_group_member(request.user, group)
        page = self.paginate_queryset(group.labels.order_by("id"))
        return self.get_paginated_response(GroupLabelSerializer(page, many=True).data)

    @extend_schema(
        summary="Update a group shared label", methods=["PATCH"],
        request=GroupLabelSerializer, responses=GroupLabelSerializer,
    )
    @extend_schema(summary="Delete a group shared label", methods=["DELETE"], responses={204: None})
    @action(detail=True, methods=["patch", "delete"], url_path=r"labels/(?P<label_id>[0-9]+)")
    def update_group_label(self, request, pk=None, label_id=None):
        """PATCH or DELETE a group shared label."""
        group = self.get_object()
        _require_group_admin(request.user, group)
        label = get_object_or_404(GroupLabel, pk=label_id, group=group)

        if request.method == "DELETE":
            lid = label.pk
            gid = group.pk
            with transaction.atomic():
                label.delete()
                payload = {"id": lid}

                def _broadcast_label_deleted(g=gid, pl=payload):
                    from .broadcast import broadcast_group_event
                    broadcast_group_event(g, _group_broadcast.EVT_GROUP_LABEL_DELETED, pl)

                transaction.on_commit(_broadcast_label_deleted)
            return Response(status=status.HTTP_204_NO_CONTENT)

        # PATCH — update name/color
        from .services import lock_group_for_child_write

        serializer = GroupLabelSerializer(label, data=request.data, partial=True, context={"group": group})
        serializer.is_valid(raise_exception=True)
        with transaction.atomic():
            # Group row, then the label row, then save (#1719). A PATCH that
            # queued behind a group delete (or a DELETE of this label)
            # updated no row and save() inserted the label again: under a
            # deleted group that failed its foreign key at COMMIT (a 500), and
            # otherwise it re-created the deleted label. It now answers 404.
            if not lock_group_for_child_write(group.pk):
                return Response({"detail": "Not found."}, status=status.HTTP_404_NOT_FOUND)
            locked = (
                GroupLabel.objects.select_for_update(no_key=True)
                .filter(pk=label.pk, group=group).values_list("pk", flat=True).first()
            )
            if locked is None:
                return Response({"detail": "Not found."}, status=status.HTTP_404_NOT_FOUND)
            serializer.save()
            label_data = GroupLabelSerializer(label).data
            gid = group.pk

            def _broadcast_label_updated(g=gid, data=label_data):
                from .broadcast import broadcast_group_event
                broadcast_group_event(g, _group_broadcast.EVT_GROUP_LABEL_UPDATED, data)

            transaction.on_commit(_broadcast_label_updated)
        return Response(label_data)

    # Schema only (#1783): the view keeps just these two keys of the body and
    # drops the rest, so the inherited GroupRequest overstated it.
    @extend_schema(request=GroupBoardDefaultsSerializer, responses={200: GroupSerializer})
    @action(detail=True, methods=["patch"], url_path="board-defaults")
    def board_defaults(self, request, pk=None):
        """PATCH group board defaults: default_board_member_role, allowed_priorities."""
        group = self.get_object()
        _require_group_admin(request.user, group)

        # A JSON body that parses to a non-mapping (a bare number/string/array/
        # null/bool — valid JSON, just not a JSON *object*) makes the
        # ``request.data.items()`` below raise AttributeError, uncaught, as an
        # unhandled 500 instead of a 400 (#1136, found by backend-schema-fuzz;
        # same class as CardViewSet.move, GroupViewSet.transfer_ownership and
        # BoardViewSet.saved_filters). DRF has no built-in "request body must be
        # an object" check for a bare ``request.data`` mapping access the way a
        # serializer's ``is_valid()`` would.
        #
        # Deliberately placed *after* the admin check, as in
        # ``transfer_ownership`` (#2225): a caller who may not touch this group
        # should learn that before learning anything about their body.
        if not isinstance(request.data, dict):
            return Response(
                {"detail": "Request body must be a JSON object."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        allowed_fields = {"default_board_member_role", "allowed_priorities"}
        data = {k: v for k, v in request.data.items() if k in allowed_fields}

        # Full detail: _require_group_admin passed above; this serializer
        # validates and saves, and the response below is built separately.
        serializer = GroupSerializer(
            group, data=data, partial=True,
            context={"request": request, "group_access": full_group_access},
        )
        serializer.is_valid(raise_exception=True)
        from .services import lock_group_row

        with transaction.atomic():
            # Lock and reload the row first (#1719): save() writes every
            # column, so a PATCH that queued behind a group delete updated no
            # row and re-inserted the deleted group, and one behind a rename
            # wrote the old name back. Gone answers 404.
            if not lock_group_row(group.pk):
                return Response({"detail": "Not found."}, status=status.HTTP_404_NOT_FOUND)
            group.refresh_from_db()
            serializer.save()
            # Re-fetch through ``get_queryset`` so the count annotations are
            # populated — same pattern as ``transfer_ownership`` (#993).
            annotated = self.get_queryset().get(pk=group.pk)
            # Full detail: same admin check as above; the broadcast goes to
            # this group's own channel (members only).
            group_data = GroupSerializer(
                annotated, context={"request": request, "group_access": full_group_access},
            ).data

            def _broadcast_defaults(gid=group.pk, gd=group_data, aid=request.user.id):
                from .broadcast import broadcast_group_event
                broadcast_group_event(gid, _group_broadcast.EVT_GROUP_UPDATED, gd, actor_id=aid)

            transaction.on_commit(_broadcast_defaults)
        return Response(group_data)

    # ------------------------------------------------------------------
    # Favorites (star / unstar)
    # ------------------------------------------------------------------

    @extend_schema(
        # Deliberately lean — {"starred": bool} rather than the full Group shape,
        # unlike BoardViewSet.star which re-serializes the whole board. Without
        # this override drf-spectacular infers the viewset's GroupSerializer for
        # every action, which schemathesis correctly flags as a schema violation
        # (#1120: "board_count" is a required property, ...).
        # Per method and with no request body (#1783): POST answers 201 when it
        # creates the favorite and 200 when it already existed; DELETE always
        # answers 204. One shared declaration documented all three statuses on
        # both methods and inherited a required GroupRequest body on POST.
        methods=["POST"],
        request=None,
        responses={
            200: inline_serializer("GroupStarred", {"starred": drf_serializers.BooleanField()}),
            201: inline_serializer("GroupStarredCreated", {"starred": drf_serializers.BooleanField()}),
        },
    )
    @extend_schema(methods=["DELETE"], responses={204: None})
    @action(detail=True, methods=["post", "delete"], url_path="star")
    def star(self, request, pk=None):
        group = self.get_object()
        # Confirm the requesting user is actually a member of this group before
        # allowing a star/unstar — get_object() only checks visibility (accessible
        # group ids), but starring is a member-level action.
        _require_group_member(request.user, group)
        # Mirror the board.star_changed contract (#945) so multiple browser
        # tabs of the same user stay in sync on the GroupDetail star state (#998).
        gid = group.pk
        uid = request.user.id

        def _broadcast_star(g=gid, u=uid, starred=False):
            from .broadcast import broadcast_group_event
            broadcast_group_event(g, _group_broadcast.EVT_GROUP_STAR_CHANGED, {"id": g, "user_id": u, "is_starred": starred})

        if request.method == "DELETE":
            with transaction.atomic():
                GroupFavorite.objects.filter(user=request.user, group=group).delete()
                transaction.on_commit(lambda: _broadcast_star(starred=False))
            return Response(status=status.HTTP_204_NO_CONTENT)
        from .services import lock_group_for_child_write

        with transaction.atomic():
            # The group row before the favorite insert (#1719): a star behind
            # a group delete answers 404, not a 500 from the favorite's
            # deferred group foreign key at COMMIT.
            if not lock_group_for_child_write(gid):
                return Response({"detail": "Not found."}, status=status.HTTP_404_NOT_FOUND)
            _, created = GroupFavorite.objects.get_or_create(user=request.user, group=group)
            transaction.on_commit(lambda: _broadcast_star(starred=True))
        return Response({"starred": True}, status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)


class JoinGroupRateThrottle(NetworkIdentThrottleMixin, AnonRateThrottle):
    """Shared rate limit for invite-link redemption attempts.

    Applied to both the anonymous GET (token preview) and authenticated POST
    (join) endpoints. 10 requests per hour prevents brute-force token scanning
    while still allowing a user to retry after a network error or browser
    back-navigation within the same hour.
    """

    scope = "join_group"

    def get_cache_key(self, request, view):
        # Use IP address for both anon and authenticated requests so that an
        # attacker cannot escape the limit by logging in.
        ident = self.get_ident(request)
        return self.cache_format % {"scope": self.scope, "ident": ident}


def _is_member(user, group_id) -> bool:
    """True when ``user`` is an authenticated member of the group ``group_id``.

    A row whose stored role is outside ``GroupMembership.Role`` does not count,
    as in ``user_has_group_access`` (#1829): such a holder of a consumed link
    is answered like a non-member instead of skipping the creator check.
    """
    return bool(
        user is not None
        and user.is_authenticated
        and GroupMembership.objects.filter(
            group_id=group_id, user=user, role__in=GroupMembership.Role.values,
        ).exists()
    )


class JoinGroupView(APIView):
    """
    Invite-link join flow.

    GET  /api/groups/join/<token>/ — public; resolve token to group name and role.
    POST /api/groups/join/<token>/ — authenticated; add the requesting user to the group.
    """

    throttle_classes = [JoinGroupRateThrottle]

    def get_permissions(self):
        if self.request.method == "GET":
            return [AllowAny()]
        return [
            IsAuthenticated(),
            MustNotHavePendingPasswordChange(),
            MustNotHavePendingUsernameChange(),
            TokenHasScope(),
        ]

    # Declared (#1793) to match JoinBoardView.get: the preview body is built by
    # hand (a bodiless 200 before), and the 410 for a used or expired link was
    # undocumented. The 404 covers an unknown token, a gone creator and a
    # non-redeemable role alike (see the comments below).
    @extend_schema(
        summary="Preview a group invite",
        responses={
            200: inline_serializer(
                name="GroupJoinPreview",
                fields={
                    "group_id": drf_serializers.IntegerField(),
                    "group_name": drf_serializers.CharField(),
                    "role": drf_serializers.CharField(),
                    "can_register": drf_serializers.BooleanField(),
                },
            ),
            404: inline_serializer(name="GroupJoinNotFound", fields={"detail": drf_serializers.CharField()}),
            410: inline_serializer(name="GroupJoinGone", fields={"detail": drf_serializers.CharField()}),
        },
    )
    def get(self, request, token):
        # Intentionally public preview — the token itself is a capability: 160
        # bits of entropy from `secrets.token_hex(20)` in
        # `GroupInviteLink.generate`, rate-limited to 10 req/hour/IP, and
        # invalidated by revocation or expiry. Returning group_name/role to a
        # holder of the raw token is by design so invitees can confirm what
        # they are joining before authenticating. Treat the group name as
        # public-via-this-path (#801).
        # Logs name the link by its stored ``prefix`` (the token's first 8
        # characters, also shown in the invite list), never by text sliced from
        # the request path, as the board invite views do (#2009). Every log
        # line below runs after the link is found.
        ip = get_client_ip(request)
        link = GroupInviteLink.lookup_by_token(str(token))
        if link is None:
            return Response(
                {"detail": "Not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        # Creator check first (#1510): a link whose creator is gone or no
        # longer a group admin answers 404 whatever its used/expired state, so
        # the status code does not leak the creator's state to a token holder.
        # A used single-use link stays visible to its own members (#1445).
        is_member_of_used = link.used_at is not None and _is_member(request.user, link.group_id)
        if not is_member_of_used and not invite_creator_is_valid(link):
            logger.info("Invite token lookup failed: creator not admin. token=%s ip=%s", link.prefix, ip)
            return Response({"detail": "Not found."}, status=status.HTTP_404_NOT_FOUND)
        # A shareable admin link no longer redeems (#1727, #1940), so the
        # preview answers like a revoked link rather than offering a join that
        # the POST would refuse.
        # An emailed admin invite minted before #2006 is refused the same way.
        # A stored role outside the enum is refused the same way (#2015).
        if not link.role_redeemable:
            logger.info(
                "Invite token lookup failed: %s. token=%s ip=%s",
                "admin invite" if link.role_refusal == "admin" else "invalid role",
                link.prefix,
                ip,
            )
            return Response({"detail": "Not found."}, status=status.HTTP_404_NOT_FOUND)
        # Residual distinction accepted: with a live creator an expired or
        # consumed link still answers 410, so "creator gone" (404) is
        # distinguishable from "creator live, link expired/used". The SPA
        # needs the 410 to show its own message, and the raw token is already a
        # capability (#801), so only the gone-creator side is made uniform.
        if link.single_use and link.used_at is not None and not is_member_of_used:
            logger.info(
                "Invite token lookup failed: already used. token=%s ip=%s",
                link.prefix,
                ip,
            )
            return Response(
                {"detail": "This invite link has already been used."},
                status=status.HTTP_410_GONE,
            )
        # Expiry limits who may still join. A member whose registration or
        # confirmation used the link up has joined, so it still opens the group
        # for them, as a board invite does (#3647).
        if link.is_expired and not (link.single_use and is_member_of_used):
            logger.info(
                "Invite token lookup failed: expired. token=%s ip=%s",
                link.prefix,
                ip,
            )
            return Response(
                {"detail": "This invite link has expired."},
                status=status.HTTP_410_GONE,
            )
        logger.info(
            "Invite token preview. token=%s group_id=%s ip=%s",
            link.prefix,
            link.group_id,
            ip,
        )
        # ``can_register`` (#1481) is a bare advisory boolean: whether sign-up
        # would accept this link right now. Same value for anonymous and
        # signed-in callers, and never the reason, the mode, the delivery or
        # the sender — the preview must not disclose more than #801 allows.
        # Disclosure decision: the bit itself is visible to any token holder
        # and can narrow down whether the site is closed, whether the link is
        # an emailed single-use one, and whether its sender still has admin
        # rights. That is accepted under #801's capability model — the holder
        # could learn the same by attempting registration with the token — and
        # no reason or mode is ever exposed.
        # A member previewing their own consumed single-use invite gets
        # false, which is correct: it cannot create another account.
        return Response({
            "group_id": link.group_id,
            "group_name": link.group.name,
            "role": link.role,
            "can_register": link_can_register(link),
        })

    @extend_schema(
        summary="Join a group with an invite link",
        request=None,
        responses={
            200: GroupSerializer,
            201: GroupSerializer,
            403: inline_serializer(
                name="GroupJoinRecipientMismatch",
                fields={"code": drf_serializers.CharField(), "detail": drf_serializers.CharField()},
            ),
            404: inline_serializer(name="GroupJoinPostNotFound", fields={"detail": drf_serializers.CharField()}),
            410: inline_serializer(name="GroupJoinPostGone", fields={"detail": drf_serializers.CharField()}),
        },
    )
    def post(self, request, token):
        # Logs name the link by its stored ``prefix``, as in ``get`` (#2009).
        ip = get_client_ip(request)

        # Always lock the row regardless of single_use so the join path is
        # consistently atomic. Overhead is negligible for low-frequency joins,
        # and this future-proofs the view against max_uses or other counters.
        hashed = GroupInviteLink._hash_token(str(token))
        with transaction.atomic():
            # Group row first, then the invite row (#1638, the group side of
            # #1631). A group delete reaches this invite only at its collector
            # DELETE; a join that locked the invite first and inserted the
            # membership under it made the delete fail its deferred foreign
            # key at COMMIT (a 500), and locking the group after the invite
            # would deadlock against it. The delete now locks the group row
            # first too, so the two queue whole. The group id is read
            # unlocked (an invite never changes group) and re-checked by the
            # invite lock below; a join queued behind a group delete finds the
            # group gone and answers 404 with nothing written.
            group_id = (
                GroupInviteLink.objects.filter(token_hash=hashed, is_active=True)
                .values_list("group_id", flat=True).first()
            )
            if group_id is None or not lock_invite_group(group_id):
                return Response({"detail": "Not found."}, status=status.HTTP_404_NOT_FOUND)
            try:
                # of=("self",): created_by is a nullable FK, and Postgres cannot
                # lock the nullable side of the outer join select_related adds.
                link = GroupInviteLink.objects.select_related(
                    "created_by", GROUP_PARENT_CHAIN,
                ).select_for_update(of=("self",)).get(
                    token_hash=hashed, is_active=True, group_id=group_id,
                )
            except GroupInviteLink.DoesNotExist:
                return Response(
                    {"detail": "Not found."},
                    status=status.HTTP_404_NOT_FOUND,
                )

            # Creator no longer active / group admin: same 404 as a revoked
            # link (#1490), checked before the used/expired answers so the
            # status code does not leak the creator's state (#1510).
            # An already-used single-use invite still answers its own group's
            # members (#1445): an emailed invite that authorized registration
            # was redeemed by that registration, and the SPA's follow-up join
            # must land the new member in the group rather than on a "this
            # link has already been used" dead end. Non-members still get 410,
            # and consumed links for existing members skip the creator check —
            # joining is then a no-op that changes nothing.
            already_member = _is_member(request.user, link.group_id)
            if not (link.used_at is not None and already_member) and not invite_creator_is_valid(link):
                logger.info(
                    "Invite token redemption failed: creator not admin. token=%s user_id=%s ip=%s outcome=failure",
                    link.prefix,
                    request.user.pk,
                    ip,
                )
                return Response({"detail": "Not found."}, status=status.HTTP_404_NOT_FOUND)

            if link.single_use and link.used_at is not None and not already_member:
                logger.info(
                    "Invite token redemption failed: already used. token=%s user_id=%s ip=%s outcome=failure",
                    link.prefix,
                    request.user.pk,
                    ip,
                )
                return Response(
                    {"detail": "This invite link has already been used."},
                    status=status.HTTP_410_GONE,
                )

            # A shareable link never grants admin (#1727); migration 0023
            # revokes the ones minted before that (#1940). Refusing here as
            # well keeps one that is reactivated or written by a script from
            # redeeming. Same 404 as a revoked link, so it leaks nothing.
            # An emailed admin invite minted before #2006 is refused too: no
            # invite grants admin.
            # A stored role outside GroupMembership.Role.values is refused the
            # same way, matching group_link_registration_refusal (Rule 9, #2015):
            # ``choices`` is not enforced on save, so a row written outside the
            # API must not copy an unknown role into a membership.
            if not link.role_redeemable:
                logger.info(
                    "Invite token redemption failed: %s. token=%s user_id=%s ip=%s outcome=failure",
                    "admin invite" if link.role_refusal == "admin" else "invalid role",
                    link.prefix,
                    request.user.pk,
                    ip,
                )
                return Response({"detail": "Not found."}, status=status.HTTP_404_NOT_FOUND)

            # As in the preview: nothing is granted to a member who used it up.
            if link.is_expired and not (link.single_use and link.used_at is not None and already_member):
                logger.info(
                    "Invite token redemption failed: expired. token=%s user_id=%s ip=%s outcome=failure",
                    link.prefix,
                    request.user.pk,
                    ip,
                )
                return Response(
                    {"detail": "This invite link has expired."},
                    status=status.HTTP_410_GONE,
                )

            # An emailed invite is bound to the address it was sent to
            # (#1678). Checked on the locked row before anything is written,
            # so a refusal leaves the invite unconsumed for the person it was
            # sent to. A consumed invite followed again by its own member is a
            # no-op and is not re-checked; unbound links (shareable links,
            # emailed invites from before #1678) pass.
            if link.used_at is None and not recipient_admits(link, request.user):
                logger.info(
                    "Invite token redemption failed: recipient mismatch. token=%s user_id=%s ip=%s outcome=failure",
                    link.prefix,
                    request.user.pk,
                    ip,
                )
                return Response(
                    {"code": RECIPIENT_MISMATCH_CODE, "detail": RECIPIENT_MISMATCH_DETAIL},
                    status=status.HTTP_403_FORBIDDEN,
                )

            # Security invariants Rule 25: a new direct membership may not sit
            # below an admin role the user inherits from an ancestor. Checked
            # before anything is written, so a refusal leaves the invite
            # unconsumed. An existing membership is never changed here, so it
            # is not re-checked.
            from .services import MembershipChangeRefused, refuse_role_below_inherited_admin
            if not GroupMembership.objects.filter(group=link.group, user=request.user).exists():
                try:
                    refuse_role_below_inherited_admin(link.group_id, request.user.pk, link.role)
                except MembershipChangeRefused as exc:
                    logger.info(
                        "Invite token redemption refused: below inherited admin. token=%s user_id=%s ip=%s outcome=failure",
                        link.prefix,
                        request.user.pk,
                        ip,
                    )
                    return Response({"detail": str(exc), "code": exc.code}, status=status.HTTP_400_BAD_REQUEST)

            # get_or_create: if the user is already a member, their existing role is preserved.
            # Invite links never downgrade or upgrade an existing membership — this is intentional.
            # An admin must explicitly change the role via the members API.
            membership, created = GroupMembership.objects.get_or_create(
                group=link.group,
                user=request.user,
                defaults={"role": link.role},
            )

            if link.single_use and link.used_at is None:
                link.used_at = timezone.now()
                link.save(update_fields=["used_at"])

            if created:
                # A new membership only adds access, so nothing should lapse
                # here; the sweep stays as a check on that, like every other
                # write of a group role (#1865).
                from boards.services.share_links import revoke_lapsed_share_links
                revoke_lapsed_share_links(enabler=request.user)

            # Broadcast member.added on the group channel so other admin
            # sessions on GroupDetail see the new member appear in real time
            # (#998).  Only emit on a fresh join — re-redemption of an
            # already-active membership does not change observable state.
            # member.* mirrors the board channel's member.added/updated/removed
            # naming so a single frontend socket layer handles both channels.
            if created:
                membership_data = direct_member_frame(membership)
                joined_gid = link.group_id

                def _broadcast_member_added(gid=joined_gid, data=membership_data, uid=request.user.pk):
                    from .broadcast import (
                        broadcast_group_event,
                        broadcast_member_descendant_direct_rows,
                        broadcast_member_inherited_rows,
                    )
                    broadcast_group_event(gid, _group_broadcast.EVT_MEMBER_ADDED, data)
                    # Subgroups now list the new member inherited from this
                    # group, unless a nearer membership already lists them (#2235).
                    broadcast_member_inherited_rows(gid, uid)
                    # Their direct rows below carry inherited_role (#3034).
                    broadcast_member_descendant_direct_rows(gid, uid)

                transaction.on_commit(_broadcast_member_added)

            # Still inside the transaction, holding the group lock taken
            # above (#3134): a group delete queued behind this join waits on
            # that lock, and once the join commits it may remove the group
            # before a re-fetch outside the transaction runs, which raised
            # Group.DoesNotExist (a 500). Reading and serializing the group
            # here answers the join from the state it committed.
            # Re-fetch the group with the same annotations that GroupViewSet.get_queryset()
            # applies so GroupSerializer.get_member_count / board_count / subgroup_count
            # and get_is_starred() read from annotated attributes instead of issuing up to
            # 4 extra subqueries against the bare instance (#722).
            # The full parent chain (six levels, as in _annotated_groups) so the
            # can_place_boards admin check walks loaded rows at any depth (#1692).
            annotated_group = annotate_group_counts(
                Group.objects.select_related(
                    "owner", *["__".join(["parent"] * d) for d in range(1, 7)],
                ).prefetch_related("labels")
            ).annotate(
                _is_starred=Exists(
                    GroupFavorite.objects.filter(user=request.user, group=OuterRef("pk"))
                ),
            ).get(pk=link.group_id)
            # The caller holds a direct membership on this group (get_or_create
            # above), so nothing is withheld; saying so skips the ancestor walk
            # GroupSerializer would otherwise run.
            group_data = GroupSerializer(
                annotated_group, context={"request": request, "group_access": full_group_access},
            ).data

        logger.info(
            "Invite token redeemed. token=%s group_id=%s user_id=%s new_member=%s ip=%s outcome=success",
            link.prefix,
            link.group_id,
            request.user.pk,
            created,
            ip,
        )
        return Response(group_data, status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)
