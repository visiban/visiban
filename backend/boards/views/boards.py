"""BoardViewSet — the primary viewset for board CRUD and board-scoped actions."""

import logging
import re

from django.db import IntegrityError, transaction
from django.db.models import Exists, OuterRef, Q
from django.urls import reverse
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ErrorDetail, NotFound, PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import UserRateThrottle
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import (
    extend_schema, extend_schema_view, inline_serializer, OpenApiParameter, OpenApiResponse,
)

from accounts.credentials import SESSION_REQUIRED_CODE, request_is_interactive_session
from accounts.models import User
from accounts.permissions import TokenHasScope
from groups.broadcast import broadcast_group_event as _broadcast_group_event
from groups.health import valid_health_status
from groups.health_history import history_page, record_health_change, record_if_changed
from groups.serializers import (
    HEALTH_SOURCE_DETAIL, HealthHistorySerializer, HealthStatusChangeSerializer, HealthStatusWriteSerializer,
    health_source_detail,
)
from groups.services import lock_group_for_board_placement
from visiban.permissions import (
    MustNotHavePendingPasswordChange,
    MustNotHavePendingUsernameChange,
)
from visiban.exceptions import INVALID_QUERY_PARAM, INVALID_QUERY_PARAM_SCHEMA, CodedValidationError
from visiban.request_shape import (
    OFFSET_QUERY_PARAMETER,
    coerce_int_id,
    id_in_db_range,
    optional_text,
    parse_offset,
    query_text,
    optional_bool,
    require_json_object,
)

from .. import broadcast as _broadcast
from ..models import (
    Board, BoardFavorite, BoardHealthChange, BoardMembership, BoardPreviewLog, BoardSettingChange, Card, Column,
    Notification,
    SavedFilter,
    Swimlane,
)
from ..permissions import (
    SITE_ADMIN,
    explicit_board_role,
    get_board_role,
    group_derived_board_role,
)
from ..serializers import (
    EXPAND_QUERY_PARAMETER,
    BoardSerializer, BoardEventSerializer, BoardFullSerializer, BoardSettingChangeSerializer,
    BoardPreviewDescriptorSerializer, BoardPreviewLogSerializer, BoardPreviewStartSerializer,
    BoardMembershipSerializer, BoardRelationsSerializer, ChildrenViewSerializer, DimensionMatrixSerializer, ParentBoardOptionSerializer, SavedFilterSerializer, SwimlaneSerializer,
    BoardDeleteImpactSerializer, ChildrenSettingBlockersSerializer, DefaultChildBoardOptionsSerializer,
    ClearExampleCardsResultSerializer,
    LaneOrderSummarySerializer, LaneViewSeenSerializer, LaneViewStateSerializer, LaneViewWriteSerializer,
    WeightLimitsActionSerializer, WeightLimitsResultSerializer, WeightLimitsStateSerializer,
    _swimlane_custom_field_prefetch,
)
from ..services import board_relations, card_links, children_view as _children_view, dimension_matrix as _dimension_matrix, example_cards, setting_changes
from ..services import board_preview as _board_preview, lane_view as _lane_view
from ..services.lane_field_order import clear_lane_orders
from ..services.stages import record_lane_updates
from ..services.swimlane_team import team_prefetch
from ..services.card_links import announce_cards_removal, check_flag_flip
from ..services.feed import (
    cursor_row_visible,
    feed_horizon,
    feed_queryset,
    prune_marks,
    reader_position,
    reader_resume_cursor,
    serialize_feed_rows,
)
from ..services.notifications import create_notifications
from ..utils import create_template_columns, resolve_board_template
from ._helpers import (
    CONTAINER_CHANGED_409, WEIGHT_LIMITS_409, annotate_board_counts, blocked_peers_of, get_board_for_user,
    get_accessible_boards_queryset, lock_board_row_or_404, lock_container_cascade,
    publish_blocked_peers, require_board_admin_reread, require_board_owner_reread,
    require_present_or_404,
)
from .analytics import _ADMISSION_RESPONSES, BoardAnalyticsMixin, _analytics_slot, _rendered
from .import_export import BoardImportExportMixin
from .invites import BoardInviteLinksMixin

#: The 400 ``code`` of ``GET .../children-view/`` on a board whose cards cannot
#: have children (#2370).
CHILDREN_NOT_ENABLED = "children_not_enabled"

SHARE_SESSION_REQUIRED_MESSAGE = (
    "This change needs a signed-in browser session; access tokens cannot create or rotate a public share link."
)
CHILDREN_VIEW_400_SCHEMA = {
    **INVALID_QUERY_PARAM_SCHEMA,
    "properties": {
        **INVALID_QUERY_PARAM_SCHEMA["properties"],
        "code": {"type": "string", "enum": [INVALID_QUERY_PARAM, CHILDREN_NOT_ENABLED]},
    },
}

logger = logging.getLogger(__name__)

# The board owner's membership is refused removal and demotion (#1828), as a
# group owner's is (#1722, #1787; ``groups/services.py``
# ``OWNER_MEMBERSHIP_CODE``). Why: ``get_board_role`` and ``board_access_q``
# grant the owner admin through ``Board.owner`` whatever their membership row
# says, so deleting or lowering that row changed nothing the owner can do while
# the roster stopped showing it. ``code`` is part of the public ``{detail,
# code}`` 400 contract; ``detail`` is prose and may be reworded.
BOARD_OWNER_PROTECTED_CODE = "board_owner_protected"
BOARD_OWNER_PROTECTED_MESSAGE = (
    "The board owner's membership cannot be removed or demoted. "
    "The owner keeps admin access to the board while they own it."
)
_BOARD_OWNER_REFUSED_CODE_HELP = (
    "`board_owner_protected`: the target is the board owner, whose membership "
    "cannot be removed or demoted."
)


# A stored board role is never lower than the admin role a user's group
# already gives them on the board (#1942). ``code`` is part of the public
# ``{detail, code}`` 400 contract; ``detail`` is prose and may be reworded.
GROUP_ADMIN_FLOOR_CODE = "group_admin_role_floor"
GROUP_ADMIN_FLOOR_MESSAGE = (
    "This user is an admin of the board through its group, so their board role "
    "cannot be set below admin. Remove their direct membership to use the group role."
)


def _group_admin_floor_refusal():
    return Response(
        {"detail": GROUP_ADMIN_FLOOR_MESSAGE, "code": GROUP_ADMIN_FLOOR_CODE},
        status=status.HTTP_400_BAD_REQUEST,
    )


def _board_owner_refusal():
    return Response(
        {"detail": BOARD_OWNER_PROTECTED_MESSAGE, "code": BOARD_OWNER_PROTECTED_CODE},
        status=status.HTTP_400_BAD_REQUEST,
    )


def _schedule_board_access_recheck(board_id, old_group_id, new_group_id):
    """Schedule a re-check of the board's open sockets when its group changed (#3062).

    Moving a board to another group (or out of one) ends the access of anyone
    who reached it only through the old group's tree, and no
    ``member.removed`` names them. Call it inside the write's transaction,
    once the old and new group are known and before any helper that records
    frames (lane tiers, share-link revocation, ``board.updated``), which for
    ``perform_update`` is before ``save()``: ``on_commit`` callbacks run in
    registration order, so the re-check is published before every frame the
    write sends on the board channel (see
    ``boards.broadcast.request_access_recheck``). ``robust``: the write has
    committed when it runs. An unchanged group schedules nothing. Called by
    ``move_group``, ``perform_update`` (PATCH/PUT) and BoardAdmin, the
    writers that can change ``Board.group``.
    """
    if old_group_id != new_group_id:
        transaction.on_commit(
            lambda bid=board_id: _broadcast.request_access_recheck(board_ids=[bid]),
            robust=True,
        )


def _broadcast_board_group_change(board_id, board_data, old_group_id, new_group_id, *, actor_id=None):
    """Group-channel half of a board write that may have changed its group.

    Shared by ``move_group`` and ``perform_update`` (#1684) so a group change
    looks the same to group subscribers whichever endpoint made it. A group
    page only knows the boards it has listed: the group the board left must
    be told to evict it (``board.deleted``), and the group it joined must be
    told to insert it (``board.created``). ``board.updated`` there would be a
    patch of a row the page has never seen, which the web client ignores
    (GroupDetail.tsx). So the new group gets ``board.created`` only, not
    ``board.updated`` as well, matching what ``move_group`` has always sent;
    an unchanged group gets a plain ``board.updated``. ``None`` on either
    side is a personal board, which has no group channel.

    Call it from inside the caller's single ``on_commit`` callback, so the
    old- and new-group frames go out together after the commit (#753).
    BoardAdmin's change path calls it too, so its group-channel sends go
    through this module's ``_broadcast_group_event`` (tests patch it as
    ``boards.views.boards._broadcast_group_event``).

    ``actor_id`` is the acting user, passed through so the group consumer
    sends ``is_starred`` (the actor's own value) to the actor only (#1705).
    """
    if old_group_id is not None and old_group_id != new_group_id:
        # board_id is kept on move-out for clients keyed by the integer id
        # (documented in websockets.md); an outright delete sends uid only.
        _broadcast_group_event(old_group_id, _broadcast.EVT_BOARD_DELETED, {
            "board_uid": board_data.get("uid"), "board_id": board_id,
        })
    if new_group_id is not None and new_group_id != old_group_id:
        _broadcast_group_event(new_group_id, _broadcast.EVT_BOARD_CREATED, board_data, actor_id=actor_id)
    elif new_group_id is not None:
        # Same group: a metadata update.
        _broadcast_group_event(new_group_id, _broadcast.EVT_BOARD_UPDATED, board_data, actor_id=actor_id)

# Change-feed paging bounds (#1114). The ceiling exists so one request cannot ask
# the server to serialize an unbounded slice of a busy board's history; a
# consumer that wants more pages the cursor instead.
_EVENTS_DEFAULT_LIMIT = 100
_EVENTS_MAX_LIMIT = 500


def _parse_events_cursor(raw):
    """Coerce the ``after`` query param to a non-negative int, or 400.

    Rejected rather than silently clamped: a client that sends a malformed
    cursor has lost its place, and quietly restarting it from the beginning of
    the feed would replay history it already processed without telling it.
    The 400 is ``{detail, code: "invalid_query_param"}``, the API's shape for a
    bad query parameter (#1832); the feed is new in 1.2, so its field-keyed
    body appeared only in 1.2 pre-releases, never in a GA.
    """
    if raw in (None, ""):
        return 0
    try:
        after = int(raw)
    except (TypeError, ValueError):
        raise CodedValidationError(INVALID_QUERY_PARAM, "after must be an integer event id.") from None
    if after < 0:
        raise CodedValidationError(INVALID_QUERY_PARAM, "after must not be negative.")
    return after


# An event type: dotted lowercase words, as ``EVT_*`` names are ("swimlane.reordered").
_EVENT_TYPE_RE = re.compile(r"^[a-z_]+(?:\.[a-z_]+)+$")
_EVENTS_MAX_TYPES = 20


def _parse_events_types(raw):
    """Coerce the optional ``event`` query param to a list of event types, or 400.

    Added in 1.3 (#2699) so a reader that wants one kind of row (the Activity
    drawer's saved board-order changes) need not page through every event the
    board has. Absent means every type, exactly as before. The filter only
    narrows rows the reader may already see: it is applied on top of
    ``feed_queryset``, never instead of it.
    """
    if raw in (None, ""):
        return None
    types = [t.strip() for t in raw.split(",")]
    if len(types) > _EVENTS_MAX_TYPES or not all(_EVENT_TYPE_RE.match(t) for t in types):
        raise CodedValidationError(
            INVALID_QUERY_PARAM,
            f"event must be a comma-separated list of at most {_EVENTS_MAX_TYPES} event types, like swimlane.reordered.",
        )
    return types


def _parse_events_limit(raw):
    """Coerce the ``limit`` query param, or 400.

    Out-of-range is an error rather than a clamp for the same reason: a consumer
    that asked for 10000 and silently got 500 would read ``len(results) < limit``
    as "caught up" and stop paging with events still unread.
    """
    if raw in (None, ""):
        return _EVENTS_DEFAULT_LIMIT
    try:
        limit = int(raw)
    except (TypeError, ValueError):
        raise CodedValidationError(INVALID_QUERY_PARAM, "limit must be an integer.") from None
    if not 1 <= limit <= _EVENTS_MAX_LIMIT:
        raise CodedValidationError(INVALID_QUERY_PARAM, f"limit must be between 1 and {_EVENTS_MAX_LIMIT}.")
    return limit


def _events_cursor_expired(board_id, after, page_has_rows, marks, *, role, reader_id):
    """Whether a nonzero ``after`` cursor skips past events retention pruned (#2058, #2079, #2126).

    *marks* is ``prune_marks`` for this reader, read after the page. Every input
    is read through the feed's visibility rule (``boards.services.feed``):
    the reader's visible mark, and whether the cursor is a row the reader may
    see. So the answer for an id the reader is not shown is the answer for an
    id that is not on the board.

    Per event type, a cursor is expired only if an event of this board *after*
    it, that this reader could have seen, was pruned; a record with no type
    counts as well. For a cursor at or below the reader's visible mark: below
    it, something the reader could have read is gone (410 even on an empty
    page, because the events it missed may have been the newest ones); at it,
    nothing it could have read was lost, whatever else was pruned (an idle
    consumer on a quiet board keeps reading). ``prune_marks`` says how
    visibility is settled.

    Above the visible mark, or on a board with no mark, a cursor whose row the
    reader may not see, with newer rows the reader may see, is 410:

    * A board with no mark may still have been pruned: installs that pruned
      before #2058 recorded nothing. Treating "no record" as "nothing lost"
      would turn a known-unknown into a silent skip, so such a board keeps
      the old behavior until its next prune writes a mark.
    * A cursor the reader really held above its visible mark is a row it was
      shown (an in-page ``next_cursor``) or the newest such row (a ``410``'s
      ``next_cursor``), and that row was not pruned, or the visible mark would
      cover it. So a missing row there is not a position the reader held
      (another board's id, or a made-up number), and it stays a loud 410
      rather than a page that starts somewhere the consumer never was.

    The limit: a cursor that was never this board's and sits exactly at the
    reader's visible mark reads on. It cannot be told from a resume point the
    feed handed out, and nothing the reader could have read is skipped past it.
    A reader whose role narrowed since it was given a cursor at an admin-only
    row can get one 410 here; that errs toward a re-sync, never a skip.
    """
    if marks.visible is not None and after <= marks.visible:
        return after < marks.visible
    return page_has_rows and not cursor_row_visible(board_id, after, role=role, reader_id=reader_id)


def _group_gone_error():
    """The ``400 {"group": [...]}`` the serializer gives an unknown group (#1638).

    Board create and ``PATCH``/``PUT`` re-check the target group under its
    lock; one deleted since validation is answered exactly as an unknown id
    would have been, so a client sees one documented shape either way.
    """
    from ..serializers import _BOARD_GROUP_NOT_ALLOWED_MSG

    return ValidationError({"group": [ErrorDetail(_BOARD_GROUP_NOT_ALLOWED_MSG, code="does_not_exist")]})

# ``get_queryset()`` reads ``starred`` by hand, so no filter backend publishes
# it (#2031). It is compared to the literal ``"true"`` (case-sensitive) and
# never reaches an ORM text lookup, so ``query_text()`` is not needed.
_BOARDS_STARRED_PARAMETER = OpenApiParameter(
    name="starred",
    type=OpenApiTypes.BOOL,
    location=OpenApiParameter.QUERY,
    required=False,
    description=(
        "`true` returns only the boards the requesting user has starred. "
        "Omitted or any other value returns every board the user can access."
    ),
)


class BoardHealthRecomputeThrottle(UserRateThrottle):
    """30 "Recompute now" runs per user per hour (#2245): each reads every open card of one board."""

    scope = "board_health_recompute"


class DimensionMatrixThrottle(UserRateThrottle):
    """Per-user ceiling on the dimension matrix read (#2652): each call reads every live card of a board."""

    scope = "dimension_matrix"


class BoardAttentionCountsThrottle(UserRateThrottle):
    """Per-user ceiling on Home's live stale and blocked counts (#3186): each reads every open card of up to 200 boards.

    Fails closed (a plain ``UserRateThrottle``) like the other cost throttles in this module: the
    bound matters more than the counts, and Home already degrades a counts failure to its own
    "couldn't load" state with a Retry, never to a board-list failure. Home sends one request per
    200 boards on each load or Retry, so 20/min leaves room for reloads without letting one user
    drive the aggregate over many large boards dozens of times a minute.
    """

    scope = "board_attention_counts"


class BoardAttentionCountSerializer(serializers.Serializer):
    """One board's live counts in ``GET /boards/attention-counts/`` (#3186)."""

    board = serializers.IntegerField(read_only=True)
    stale = serializers.IntegerField(read_only=True, min_value=0)
    blocked = serializers.IntegerField(read_only=True, min_value=0)


class BoardAttentionCountsSerializer(serializers.Serializer):
    """Response of ``GET /boards/attention-counts/`` (#3186)."""

    computed_at = serializers.DateTimeField(read_only=True)
    results = BoardAttentionCountSerializer(many=True, read_only=True)


def _parse_attention_board_ids(raw):
    """The ``ids`` query param of attention-counts as distinct ints, in order, or a field-keyed 400.

    Required and capped (#3186): the cap bounds what one request reads, which
    matters most for a site admin who can open every board.
    """
    from ..services.health_compute import ATTENTION_COUNTS_MAX_BOARDS

    parts = [p.strip() for p in (raw or "").split(",") if p.strip()]
    if not parts:
        # Absent or empty is a 400, never "every board" (#1075).
        raise ValidationError({"ids": ["Pass one or more board ids, separated by commas."]})
    try:
        ids = [int(p) for p in parts]
    except ValueError:
        raise ValidationError({"ids": ["Every entry must be a board id."]}) from None
    if not all(id_in_db_range(i) for i in ids):
        raise ValidationError({"ids": ["Every entry must be a board id."]})
    ids = list(dict.fromkeys(ids))
    if len(ids) > ATTENTION_COUNTS_MAX_BOARDS:
        raise ValidationError({"ids": [f"At most {ATTENTION_COUNTS_MAX_BOARDS} board ids."]})
    return ids


class HealthRecomputeResponseSerializer(serializers.Serializer):
    """Response of ``POST /boards/{id}/health-recompute/`` (#2245)."""

    board = BoardSerializer(read_only=True)
    swimlanes = SwimlaneSerializer(many=True, read_only=True)


# list and retrieve are the inherited ModelViewSet actions, so their schema is
# set here rather than on a method. Both parse ``expand`` (get_queryset and, on
# list, get_serializer_context); only list documents ``starred`` (#2031).
def _staleness_setting_q():
    """The staleness settings (#2913): the board default and every column's."""
    return Q(setting="staleness_threshold_days") | Q(setting__startswith="column:", setting__endswith=":staleness")


# ``?group=`` of GET setting-changes: name -> Q factory. Add groups, never rename one.
_SETTING_CHANGE_GROUPS = {"staleness": _staleness_setting_q}


@extend_schema_view(
    list=extend_schema(parameters=[EXPAND_QUERY_PARAMETER, _BOARDS_STARRED_PARAMETER]),
    retrieve=extend_schema(parameters=[EXPAND_QUERY_PARAMETER]),
)
class BoardViewSet(
    BoardAnalyticsMixin,
    BoardImportExportMixin,
    BoardInviteLinksMixin,
    viewsets.ModelViewSet,
):
    """CRUD endpoints for boards, scoped to boards the requesting user has access to."""
    # ``?ordering=`` allow-list (#2619). Pinned to the serializer fields DRF's
    # fallback honored before this was explicit, so behavior is unchanged; a
    # serializer field added later is NOT sortable until it is listed here.
    # Never narrow it in a 1.x release (the parameter is public API); see
    # docs/api/index.md (Ordering) and each list endpoint.
    ordering_fields = [
        "id", "uid", "name", "description", "owner", "group", "staleness_threshold_days", "stale_warning_pct",
        "allowed_priorities", "enforce_wip_limits", "enforce_wip_hard", "enforce_weight_limits",
        "allow_assignee_override", "export_min_role", "card_density", "show_wip_at_limit",
        "always_show_column_rules", "show_row_chip_field_names", "lane_details_cap", "created_at",
        "updated_at", "health_status", "health_status_changed_at", "health_status_changed_by",
        "health_status_note", "default_preset", "health_review_days", "health_auto_enabled",
        "health_off_track_cards", "computed_health_status", "health_computed_at", "health_computed_counts",
        "swimlane_rollup_field", "commitment_column_uid", "time_zone", "cards_can_have_children",
        "default_child_board", "parent_name_singular", "parent_name_plural", "weight_limits_suspended",
    ]


    # Constrains the router-generated `pk` regex to digits, so a non-numeric
    # board id 404s at URL resolution instead of reaching the view and raising
    # an uncaught ValueError from the ORM's int coercion. NestedDefaultRouter
    # derives every `board_pk` segment under boards_router (columns,
    # swimlanes, labels, cards, custom-fields) from *this* viewset's
    # lookup_value_regex, so setting it here also fixes those nested routes.
    lookup_value_regex = r"[0-9]+"

    # Explicitly enumerate the global default permission chain (#989) so that
    # any future @action(permission_classes=[...]) override is visibly diffed
    # against the documented baseline rather than silently dropping the
    # MustNotHavePendingPasswordChange / MustNotHavePendingUsernameChange
    # gates that the global default supplies.
    permission_classes = [
        IsAuthenticated,
        MustNotHavePendingPasswordChange,
        MustNotHavePendingUsernameChange,
        TokenHasScope,
    ]
    serializer_class = BoardSerializer

    def get_serializer_context(self):
        context = super().get_serializer_context()
        # #2250: the source group's setter and note on a single-board read
        # (GET) and the caller's own PATCH/PUT response, for a caller with
        # full access to that group. Never on list: that stays one query.
        if self.action in ("retrieve", "update", "partial_update"):
            context[HEALTH_SOURCE_DETAIL] = True
        # When ?expand=group is requested on a list response, build a one-query
        # ancestor map so GroupBriefSerializer.get_ancestors() can resolve every
        # ancestor without walking parent pointers per board (#919).
        if self.action == "list":
            expand = self.request.query_params.get("expand", "")
            if "group" in {p.strip() for p in expand.split(",") if p.strip()}:
                from groups.models import Group as _Group
                group_ids = set(
                    self.get_queryset()
                    .exclude(group_id=None)
                    .values_list("group_id", flat=True)
                )
                if group_ids:
                    # Include the direct groups AND all their ancestors so the
                    # walker in GroupBriefSerializer.get_ancestors() can traverse
                    # the full chain without issuing per-level FK queries.
                    groups = _Group.objects.filter(pk__in=group_ids).select_related(
                        *["__".join(["parent"] * d) for d in range(1, 7)]
                    )
                    ancestor_map: dict = {}
                    for g in groups:
                        node = g
                        while node is not None:
                            ancestor_map[node.pk] = {
                                "name": node.name,
                                "parent_id": node.parent_id,
                            }
                            node = node.parent  # pre-loaded via select_related
                    context["group_ancestor_map"] = ancestor_map
        return context

    def get_queryset(self):
        user = self.request.user
        # Access-scoping (owner / direct membership / group ancestry / site-admin)
        # is factored out to get_accessible_boards_queryset() so the cross-board
        # card query endpoint (#1112) shares the same rule instead of a second
        # copy that can drift.
        qs = get_accessible_boards_queryset(user)
        if self.request.query_params.get("starred") == "true":
            qs = qs.filter(favorites__user=user)
        return self._with_serializer_data(qs)

    def _with_serializer_data(self, qs):
        """Add the joins and annotations ``BoardSerializer`` reads; no access filter."""
        user = self.request.user
        # select_related("owner", "group") prevents one JOIN-per-board for the
        # owner and group_name serializer fields. Annotate to avoid 3 further
        # subqueries per board (member_count, card_count, archived_card_count,
        # is_starred). The /full/ endpoint loads card data via its own queryset in
        # get_board_for_user(); BoardSerializer (used by list/retrieve) never
        # reads card fields so prefetching cards__labels / cards__assignee
        # here only loaded data that was immediately discarded.
        # When ?expand=group is requested, pre-load the full 6-level ancestor
        # chain so GroupBriefSerializer.get_ancestors() can walk parent pointers
        # without issuing one FK query per ancestor level per board (#819).
        expand = self.request.query_params.get("expand", "")
        expand_group = "group" in {p.strip() for p in expand.split(",") if p.strip()}
        if expand_group:
            group_related = "__".join(["group"] + ["parent"] * 6)
        else:
            group_related = "group"
        # health_status_changed_by (#2242): a join, so the list stays one query.
        return annotate_board_counts(
            qs.select_related("owner", group_related, "health_status_changed_by")
        ).annotate(
            _is_starred=Exists(
                BoardFavorite.objects.filter(board=OuterRef("pk"), user=user)
            ),
        )

    def _reread_written_board(self, board_id):
        """Re-read a board the caller has just written, for the response and events.

        Not ``get_queryset()``: a group change can end the caller's own role on
        the board, and the write that was permitted must still be answered. The
        caller's access was checked before the write, so only call this after
        that check, with the id of the board that was written.
        """
        return self._with_serializer_data(Board.objects.all()).get(pk=board_id)

    def perform_create(self, serializer):
        # Wrap the entire creation sequence in a transaction so a failure
        # in any step (e.g. swimlane creation) rolls back the board,
        # membership, and columns — preventing orphaned records.
        # Read before any write so a malformed swimlane_name is a clean 400 (#1669).
        swimlane_name = optional_text(self.request.data, "swimlane_name")
        with transaction.atomic():
            # The target group row before the board insert (#1638): see
            # lock_group_for_board_placement. A create into a group being
            # deleted answers the serializer's unknown-group 400 instead of a
            # 500 at COMMIT.
            target_group = serializer.validated_data.get("group")
            if target_group is not None and not lock_group_for_board_placement(target_group.pk):
                raise _group_gone_error()
            # The serializer checked the caller's standing in the group before
            # this transaction; check it again against the group re-read here,
            # as the PATCH path does (recheck_group_under_lock). A fresh read,
            # not a wait: see security-invariants Rule 6.
            serializer.recheck_group_under_lock(None)
            board = serializer.save(owner=self.request.user)
            # A status sent on create is a change from nothing (#2242).
            record_if_changed(board, change_model=BoardHealthChange, from_status=None, user=self.request.user)
            BoardMembership.objects.create(board=board, user=self.request.user, role=BoardMembership.Role.ADMIN)

            # `template` was already validated by BoardSerializer (unknown
            # explicit slugs are rejected with a 400 before perform_create
            # ever runs) — resolve_board_template() just looks up the row to
            # apply, defaulting the omitted/blank case to simple_kanban (#1115).
            template = resolve_board_template(serializer.validated_data.get("template", ""))
            create_template_columns(board, template, actor=self.request.user)
            # #2584: a create body can set the audited toggles too. After the
            # template (#2891): a template with stage tracks turns Dimensions
            # back on, so the history records the board's real initial state.
            setting_changes.record_board_initial_settings(board=board, actor=self.request.user)

            # Prefer the user-supplied swimlane name from the modal prompt;
            # no template currently defines a non-empty default, so an
            # omitted swimlane_name simply creates no swimlane.
            wants_examples = serializer.validated_data.get("example_cards", False)
            if wants_examples and not swimlane_name:
                # A card needs a lane, so an example board gets the group
                # endpoint's default one (#970).
                swimlane_name = example_cards.DEFAULT_LANE_NAME
            if swimlane_name:
                Swimlane.objects.create(board=board, name=swimlane_name, position=0, color="#6B7280")
            if wants_examples:
                example_cards.add_example_cards(board, actor=self.request.user)

            # A board created with auto health on is calculated at once, as a
            # PATCH turning it on is (#2245): created = turned on from off.
            # After its lanes exist, before board.created is rendered below,
            # so that event carries the computed values; the uncommitted row
            # is invisible to every other writer, so no lock is needed.
            if board.health_auto_enabled:
                from ..services.health_compute import apply_auto_health_change

                apply_auto_health_change(
                    board, old_auto=False, old_off_track_cards=board.health_off_track_cards,
                    old_staleness_days=board.staleness_threshold_days, user=self.request.user,
                )

            # Broadcast board.created so group members and dashboard subscribers
            # can refresh their board list without a manual reload.
            # NOTE: this event goes to channel board_{id}, which currently has no
            # subscribers at creation time.  A future user-level notification channel
            # will relay it to the dashboard.  The backend broadcast is added now so
            # the event shape is established as a 1.0 contract.
            board_id = board.id
            # Re-fetch through get_queryset() so the broadcast payload uses the
            # annotated row (_member_count, _card_count, _is_starred) rather
            # than the bare post-save instance. Without the annotations,
            # BoardSerializer.get_is_starred() falls through to a live EXISTS
            # query on every board.created broadcast.
            annotated = self.get_queryset().get(pk=board_id)
            board_data = BoardSerializer(annotated, context={"request": self.request}).data
            # Group-scoped broadcast powers the boards-list live view (#753). Keyed
            # off the annotated row so the frontend can insert without a refetch.
            group_id = annotated.group_id
            # Persisted here rather than via record_board_event so the board and
            # group channels keep firing from one on_commit callback (#753); the
            # row still lands inside this transaction, which is what #1114 needs.
            event_id = _broadcast.persist_board_event(
                board_id, _broadcast.EVT_BOARD_CREATED, board_data, actor_id=self.request.user.id,
            )
            def _broadcast_created(
                bid=board_id, bd=board_data, gid=group_id, eid=event_id, aid=self.request.user.id,
            ):
                _broadcast.broadcast_board_event(
                    bid, _broadcast.EVT_BOARD_CREATED, bd, event_id=eid, actor_id=aid,
                )
                if gid is not None:
                    _broadcast_group_event(gid, _broadcast.EVT_BOARD_CREATED, bd, actor_id=aid)
            transaction.on_commit(_broadcast_created)

    _update_role = None

    def _require_board_settings_admin(self, board):
        role = get_board_role(self.request.user, board)
        if role not in (BoardMembership.Role.ADMIN, SITE_ADMIN):
            raise PermissionDenied("Only board admins can edit board settings.")
        return role

    def update(self, request, *args, **kwargs):
        """PUT/PATCH: the admin check runs before the body is validated (#2009).

        DRF's ``UpdateModelMixin.update`` validates the serializer before it calls
        ``perform_update``, so a member below admin sending an invalid body got a
        ``400`` naming the fields instead of the ``403`` they get for a valid one.
        This is that method with the role check moved ahead of validation, the
        order ``CardViewSet.update`` already uses. ``perform_update`` keeps the
        check for any other caller and reuses the role resolved here.
        """
        partial = kwargs.pop("partial", False)
        board = self.get_object()
        self._update_role = self._require_board_settings_admin(board)
        serializer = self.get_serializer(board, data=request.data, partial=partial)
        serializer.is_valid(raise_exception=True)
        self.perform_update(serializer)
        if getattr(board, "_prefetched_objects_cache", None):
            board._prefetched_objects_cache = {}
        return Response(serializer.data)

    def perform_update(self, serializer):
        """Guard board-level updates: only admins can edit any board field.

        Viewers and collaborators have read-only access. Members and above can
        read but only admins can change the board name, description, settings, or
        enforcement flags. Previously only enforcement flags were guarded, which
        allowed viewers and members to rename boards via PATCH.
        """
        board = serializer.instance
        if self._update_role is None:
            self._require_board_settings_admin(board)
        with transaction.atomic():
            # A PATCH/PUT that names a group takes that group row before the
            # board row (#1638, lock_group_for_board_placement): group ->
            # board, the order a group delete takes, so a group change inside
            # a subtree being deleted cannot deadlock with the delete. A group
            # deleted meanwhile is the serializer's unknown-group 400, not a
            # 404 (which here means the board itself is gone).
            target_group = serializer.validated_data.get("group")
            if target_group is not None and not lock_group_for_board_placement(target_group.pk):
                raise _group_gone_error()
            # Board row first (#1602): a board delete holds it from the start
            # of its cascade, and a PATCH queued behind one must answer 404,
            # not let save() fall back to an INSERT that resurrects the board.
            # A default child board write (#2208 part 2) locks the target too,
            # both boards in pk order: the target's own flag flip takes its
            # row (check_flag_flip counts the boards defaulting to it), and
            # card_links.create_link / create_child lock both boards in pk
            # order, so any other order could deadlock against them.
            target_default = serializer.validated_data.get("default_child_board")
            if target_default is not None and target_default.pk < board.pk:
                card_links.lock_board_rows([target_default.pk])
            lock_board_row_or_404(board, no_key=True)
            if target_default is not None and target_default.pk > board.pk:
                card_links.lock_board_rows([target_default.pk])
            # save() writes every column, and ``board`` is the snapshot read
            # before the lock. Reload the row under the lock so the PATCH
            # applies only the fields the request sent; fields another
            # request changed while this one waited keep their values.
            board.refresh_from_db()
            if "group" in serializer.validated_data:
                # A group change decides who can reach the board, so the
                # caller's board role is read again under the lock (Rule 35).
                require_board_admin_reread(self.request.user, board)
            # The group rule was checked against the pre-lock snapshot; check
            # it again against the row as it is now (#1655).
            serializer.recheck_group_under_lock(board)
            # Register the access re-check now (#3062), before any helper
            # below records a frame on this board's channel: the lane tier
            # materialization, the flag flip and the default child board all
            # record theirs before save(). The old group is the locked row's;
            # the new one is the group the write will store.
            old_group_id = board.group_id
            if "group" in serializer.validated_data:
                new_group = serializer.validated_data["group"]
                new_group_id = new_group.pk if new_group is not None else None
            else:
                new_group_id = old_group_id
            _schedule_board_access_recheck(board.id, old_group_id, new_group_id)
            # Same for the rollup field (#2275): a field deleted or retyped
            # after validation is a 400 here, not an IntegrityError at commit.
            serializer.recheck_rollup_field_under_lock(board)
            serializer.recheck_class_field_under_lock(board)
            # Lane details cap (#2439): materializes a legacy board's tiers and
            # refuses a cap below the Details count, against the locked rows.
            serializer.recheck_lane_details_cap_under_lock(board)
            # One field order for every lane again (#1456): the lanes' own
            # orders go in the same write, so none comes back if the setting is
            # turned on later. A lane order write takes this board row first.
            reset_lane_ids = (
                clear_lane_orders(board.pk)
                if serializer.validated_data.get("per_swimlane_field_order") is False else []
            )
            # Two-tier card links (#2208): refuse a flip that would invalidate
            # existing card links (#1104), decided against the locked row.
            # card_links.create_link takes this same board lock, so a flip and
            # a link create serialize.
            if "cards_can_have_children" in serializer.validated_data:
                check_flag_flip(board, serializer.validated_data["cards_can_have_children"])
            # The default child board (#2208 part 2), judged on the locked
            # rows; turning the flag off clears it in this same write.
            serializer.recheck_default_child_board_under_lock(board)
            # ``old_group_id`` (read above from the locked, refreshed row, as
            # move_group does): a PATCH/PUT that changes ``group`` is a group
            # move to group subscribers (#1684).
            # Read from the locked, refreshed row (#2242): a PATCH/PUT records
            # a history row only when the value changes, with no note. A
            # reconfirm or a note goes through POST health-status/.
            old_health_status = board.health_status
            # Auto health (#2245): read from the locked row, like the status.
            old_auto = board.health_auto_enabled
            old_off_track_cards = board.health_off_track_cards
            old_staleness_days = board.staleness_threshold_days
            old_name = board.name
            old_review_days = board.health_review_days
            # #1923 / #2584: the enforcement toggles, read from the locked row.
            old_settings = setting_changes.snapshot_board_settings(board)
            # What a parent board's Children mode shows about this board (#2654).
            old_shown = {f: getattr(board, f) for f in card_links.CHILD_BOARD_SHOWN_FIELDS}
            serializer.save()
            board = serializer.instance
            setting_changes.record_board_setting_changes(
                board=board, actor=self.request.user, before=old_settings,
            )
            # A parent board's name shows on each child (#2416): one coalesced,
            # ids-only ping per child board, published on commit.
            if board.name != old_name:
                card_links.announce_parent_container_renamed(board, actor_id=self.request.user.id)
            # A child board's name and WIP enforcement show in each parent
            # board's Children mode (#2654): one ids-free ping per parent
            # board, on commit, and only when one of them changed.
            if any(getattr(board, f) != v for f, v in old_shown.items()):
                card_links.announce_child_board_shown_changed(board, actor_id=self.request.user.id)
            record_if_changed(
                board, change_model=BoardHealthChange, from_status=old_health_status, user=self.request.user,
            )
            # Auto health on/off or a rule-input change (#2245); the admin
            # takes the same service path.
            from ..services.health_compute import apply_auto_health_change

            apply_auto_health_change(
                board, old_auto=old_auto, old_off_track_cards=old_off_track_cards,
                old_staleness_days=old_staleness_days, user=self.request.user,
            )
            board_id = board.id
            if board.health_review_days != old_review_days:
                # Each pinned lane's cue is computed from this setting on
                # read (#2248); see record_pinned_lane_updates.
                from ..services.stages import record_pinned_lane_updates

                record_pinned_lane_updates(board_id, self.request.user.id)
            # The reset lanes before board.updated (#1456): the other order would
            # leave a client holding orders the board no longer allows. After
            # save(), since a lane's payload reads the stored board.
            record_lane_updates(board_id, reset_lane_ids, self.request.user.id)
            if board.group_id != old_group_id:
                # A group-derived admin role can end with the group change; a
                # share link enabled through it ends with it (#1865), as on
                # move-group.
                from ..services.share_links import revoke_lapsed_share_links
                revoke_lapsed_share_links(board_ids=[board_id])
            self._persist_and_broadcast_board_updated(board_id, old_group_id)

    @extend_schema(
        responses={200: OpenApiResponse(response=BoardDeleteImpactSerializer, description=(
            "`{child_cards, parent_boards, hidden_parent_boards, parent_cards}` for the "
            "delete confirm: `parent_boards` names only boards the caller can open."
        ))},
        description=(
            "What deleting this board does to parent/child card links on other boards "
            "(#2208, since 1.3). Minimum role: the board delete's own gate (owner or a user with access to all content)."
        ),
    )
    @action(detail=True, methods=["get"], url_path="delete-impact")
    def delete_impact(self, request, pk=None):
        """The delete confirm's link warning (#2208). Same gate as ``destroy``."""
        board = self.get_object()
        if board.owner != request.user and get_board_role(request.user, board) != SITE_ADMIN:
            raise PermissionDenied
        return Response(card_links.board_delete_impact_for_viewer(board, request.user))

    @extend_schema(
        responses={200: OpenApiResponse(response=ChildrenSettingBlockersSerializer, description=(
            "`{child_cards, parent_cards, default_of}`: cards here that are children "
            "of other cards, cards here that have children, and the boards whose "
            "default child board this is (`{hidden: true}` for a board the caller "
            "cannot open, else `{hidden: false, id, name, can_change}`)."
        ))},
        description=(
            "What stands in the way of turning `cards_can_have_children` on or off "
            "(#2208, since 1.3). Turning it on is refused while `child_cards` > 0 or "
            "`default_of` is not empty. Turning it off is never refused (#2446): "
            "`parent_cards` counts the cards that keep their children and stay "
            "parents, which the client confirms first. Minimum role: board admin."
        ),
    )
    @action(detail=True, methods=["get"], url_path="children-setting-blockers")
    def children_setting_blockers(self, request, pk=None):
        """The reasons the Rules switch is blocked, for a board admin (#2208)."""
        board = self.get_object()
        self._require_board_settings_admin(board)
        return Response(card_links.default_child_blockers_for_viewer(board, request.user))

    @extend_schema(
        responses={200: OpenApiResponse(response=DefaultChildBoardOptionsSerializer, description=(
            "`{boards: [{id, name}], boards_total}`: qualifying boards where the caller is "
            "admin, by name, at most 100 (`boards_total` counts them all, since 1.3, #2449). "
            "`unavailable` (since 1.3, #2719): boards the caller administers that cannot be a "
            "child board yet, as `{id, name, reason}` (`no_column`, `no_swimlane` or "
            "`first_column_closed`), at most 100, by name; `unavailable_total` (since 1.3, #2720) "
            "counts them all."
        ))},
        description=(
            "Boards the caller may choose as this board's default child board "
            "(#2208, since 1.3). Minimum role: board admin."
        ),
    )
    @action(detail=True, methods=["get"], url_path="default-child-board-options")
    def default_child_board_options(self, request, pk=None):
        """Boards this admin may choose as the default child board (#2208)."""
        board = self.get_object()
        self._require_board_settings_admin(board)
        return Response(card_links.default_child_board_options_for_admin(board, request.user))

    def _persist_and_broadcast_board_updated(self, board_id, old_group_id):
        """Persist ``board.updated`` and schedule its fanout on commit; return the payload.

        Shared by ``perform_update`` and the ``health-status`` action (#2242) so
        the event sequence is written once. Call inside the write's
        transaction, after the write.
        """
        # Re-read so the serializer response includes annotations
        # (_member_count, _card_count, _is_starred) rather than triggering
        # per-field subqueries from the bare post-save instance (#647).
        annotated = self._reread_written_board(board_id)
        # Built without HEALTH_SOURCE_DETAIL on purpose (#2250): this payload
        # is persisted and fanned out to every board member, so it must not
        # carry the actor's view of the source group's setter and note.
        board_data = BoardSerializer(annotated, context={"request": self.request}).data
        # The persist + on-commit fanout lives in services.board_events
        # (#2245) so the request-less auto health job sends the same sequence.
        from ..services.board_events import record_board_updated

        shared = record_board_updated(
            board_id, board_data, old_group_id=old_group_id, new_group_id=annotated.group_id,
            actor_id=self.request.user.id,
        )
        return self._with_source_detail(shared)

    def _with_source_detail(self, board_data):
        """A copy of ``board_data`` with the source group's detail for this caller (#2250).

        For the actor's own response only. Copies rather than mutates: the
        dict passed in may be the one the on-commit fanout will send.
        """
        source = board_data.get("health_status_source")
        if not source:
            return board_data
        return {
            **board_data,
            "health_status_source": {**source, **health_source_detail(self.request.user, source)},
        }

    @extend_schema(
        summary="Recompute the board's auto health status now",
        description=(
            "Runs the auto health computation (#2245) for this board at once: "
            "the same code path as the nightly compute_health_status job. Each "
            "lane's status is computed from its own open cards (overdue, stale "
            "or blocked, except a card waiting until a date that no active "
            "blocking relation also blocks; a card counts once; at least 1 flagged card is "
            "at_risk, at least health_off_track_cards is off_track; no open "
            "cards is null) and the board's is the worst of its lanes' "
            "effective statuses. Always advances health_computed_at. Board "
            "admins only; non-members get 404. 409 (code "
            "\"health_auto_disabled\") when the board has health_auto_enabled "
            "false. Rate-limited to 30 per hour per user. Broadcasts "
            "swimlane.updated for each changed lane and board.updated when the "
            "board's computed status changed, with no actor. Response: the "
            "board, as GET /boards/{id}/, and its lanes."
        ),
        request=None,
        responses={
            200: HealthRecomputeResponseSerializer,
            401: OpenApiResponse(description="Not authenticated."),
            403: OpenApiResponse(description="Not a board admin."),
            404: OpenApiResponse(description="No such board, or not a member."),
            409: OpenApiResponse(description="Auto health status is off for this board."),
            429: OpenApiResponse(description="Rate limit exceeded (30 per hour)."),
        },
    )
    @action(
        detail=True, methods=["post"], url_path="health-recompute",
        throttle_classes=[BoardHealthRecomputeThrottle],
    )
    def health_recompute(self, request, pk=None):
        from ..services.health_compute import compute_board_health

        # 404 for a non-member first (security-invariants Rule 7), then 403.
        board = self.get_object()
        self._require_board_settings_admin(board)
        result = compute_board_health(board.pk)
        if result is None:
            return Response(
                {
                    "detail": "Auto health status is off for this board.",
                    "code": "health_auto_disabled",
                },
                status=status.HTTP_409_CONFLICT,
            )
        annotated = self.get_queryset().get(pk=board.pk)
        # The same prefetch as the swimlane list, so the lanes serialize in a
        # fixed number of queries however many the board has.
        lanes = (
            Swimlane.objects.filter(board_id=board.pk)
            .select_related("board", "health_status_changed_by").prefetch_related(_swimlane_custom_field_prefetch(), "track_exceptions", team_prefetch())
            .order_by("position", "pk")
        )
        return Response({
            "board": BoardSerializer(annotated, context={"request": request}).data,
            "swimlanes": SwimlaneSerializer(lanes, many=True).data,
        })

    @extend_schema(
        summary="Set or confirm the board's health status",
        description=(
            "The explicit set-or-confirm action (#2242). Records a history row "
            "even when the status is unchanged (a reconfirm, which refreshes "
            "health_status_changed_at), and is the only writer that stores a "
            "note. status null clears the board's own value (inherit); clearing "
            "when nothing is set here is a 400. Board admins only. Broadcasts "
            "board.updated. Response: the board, as GET /boards/{id}/."
        ),
        request=HealthStatusWriteSerializer,
        responses={200: BoardSerializer},
    )
    @action(detail=True, methods=["post"], url_path="health-status")
    def health_status(self, request, pk=None):
        board = self.get_object()
        # Admin check before the body is validated, as update() does (#2009).
        self._require_board_settings_admin(board)
        body = HealthStatusWriteSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        status_value = body.validated_data["status"]
        note = body.validated_data.get("note")
        with transaction.atomic():
            # Board row first (#1602), then read ``from`` from the locked,
            # refreshed row so concurrent writers record a consistent chain.
            lock_board_row_or_404(board, no_key=True)
            board.refresh_from_db()
            current = valid_health_status(board.health_status)
            if status_value is None and current is None:
                raise ValidationError({"status": ["Nothing set here to confirm."]})
            record_health_change(
                board, change_model=BoardHealthChange, from_status=current,
                to_status=status_value, user=request.user, note=note,
            )
            board_data = self._persist_and_broadcast_board_updated(board.pk, board.group_id)
        return Response(board_data)

    @extend_schema(
        methods=["GET"],
        summary="Weight limits and their card-count proposals",
        description=(
            "What turning weight off would do to this board's weight limits (#2894). "
            "limits lists the weight limits the offered outcome acts on: the ones enforced "
            "now (what card_counts and remove act on), or, while the limits are switched to "
            "card counts, the ones a restore enforces again. Each has the average weight of "
            "the open cards it counts (weight above 0) and ceil(weight_limit / average) as "
            "a card-count limit. A stored weight limit that is not enforced (a column's, or "
            "an inheriting swimlane's, with enforce_weight_limits off) is informational and "
            "not listed. active is whether any weight limit is enforced now (a swimlane "
            "with its own limit_enforcement enforces its weight limit even with "
            "enforce_weight_limits off); restorable is whether the limits were switched to "
            "card counts and a restore enforces at least one again. Board admins only."
        ),
        responses={200: WeightLimitsStateSerializer},
    )
    @extend_schema(
        methods=["POST"],
        summary="Switch, remove or restore the board's weight limits",
        description=(
            "One atomic write, board admins only, recorded in the board's setting "
            "changes (#2894). card_counts and remove act only on the weight limits "
            "enforced now (409 no_enforced_weight_limit when there is none). card_counts: "
            "weight limits are kept but inactive (enforce_weight_limits off, "
            "weight_limits_suspended on, swimlanes with their own limit_enforcement "
            "included), the Weight card section is turned off, and each enforced column or "
            "swimlane limit with no wip_limit gets proposed_wip_limit. remove: the enforced "
            "weight limits are cleared (cannot be restored; card weights are kept) and the "
            "Weight section is turned off. restore: after card_counts only (else 409 "
            "nothing_to_restore); the suspension ends, enforce_weight_limits goes back to "
            "the value it had before the switch (never on when it was off), the Weight "
            "section goes back on, and the card-count limits are kept. Broadcasts "
            "board.updated and column.updated / swimlane.updated for each row it changed; "
            "card_counts also sends each parent board's card.children_bulk_changed with "
            "parent_ids [] (the Children-mode re-read ping)."
        ),
        request=WeightLimitsActionSerializer,
        responses={200: WeightLimitsResultSerializer, 409: WEIGHT_LIMITS_409},
    )
    @action(detail=True, methods=["get", "post"], url_path="weight-limits")
    def weight_limits(self, request, pk=None):
        from ..services import weight_limits as _weight_limits

        board = self.get_object()
        # Admin check before the body is validated, as update() does (#2009).
        self._require_board_settings_admin(board)
        if request.method == "GET":
            return Response(_weight_limits.state(board))
        body = WeightLimitsActionSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        action_name = body.validated_data["action"]
        with transaction.atomic():
            # Board row first (#1602), refreshed, then the columns and lanes
            # the service rewrites: two conversions, or a conversion and a
            # restore, serialize here and the second acts on the first's result.
            board = lock_board_row_or_404(board, no_key=True)
            try:
                items, changed_columns, changed_lanes = _weight_limits.apply(
                    board, action=action_name, actor=request.user,
                )
            except _weight_limits.NothingToRestore:
                return Response(
                    {"code": "nothing_to_restore", "detail": "These weight limits were not switched to card counts."},
                    status=status.HTTP_409_CONFLICT,
                )
            except _weight_limits.NothingEnforced:
                return Response(
                    {"code": "no_enforced_weight_limit", "detail": "No weight limit on this board is enforced."},
                    status=status.HTTP_409_CONFLICT,
                )
            self._broadcast_limit_rows(board.pk, changed_columns, changed_lanes)
            # A column's WIP limit is on a child board's Children-mode rules
            # line (#3244, #3245): the card_counts switch writes WIP limits
            # (also where a 0 was stored), so re-read Children mode, once, on
            # commit. remove only clears weight_limit, which Children mode
            # does not show, and restore writes no column limit shown there.
            if action_name == _weight_limits.CARD_COUNTS and changed_columns:
                card_links.announce_child_board_shown_changed(board, actor_id=request.user.id)
            board_data = self._persist_and_broadcast_board_updated(board.pk, board.group_id)
        return Response({"action": action_name, "limits": [p.as_dict() for p in items], "board": board_data})

    @extend_schema(
        summary="Clear the board's example cards",
        description=(
            "Deletes the example cards the board was created with (#970), archived ones "
            "included, and sets example_card_uids to null, so they never come back. An example "
            "someone put their own work in (an edited title or description, a comment, an "
            "attachment, an assignee, a date, a label, a priority, a weight, a field value, a "
            "checklist item, a link) is kept as an ordinary card and listed in kept_card_uids. "
            "Moving, opening, archiving or restoring it does not keep it. Idempotent: with nothing to clear, both lists are empty "
            "and nothing is broadcast. Board admins only; non-members get 404. Broadcasts "
            "card.deleted per deleted card, then board.updated."
        ),
        request=None,
        responses={
            200: ClearExampleCardsResultSerializer,
            401: OpenApiResponse(description="Not authenticated."),
            403: OpenApiResponse(description="Not a board admin."),
            404: OpenApiResponse(description="No such board, or not a member."),
        },
    )
    @action(detail=True, methods=["post"], url_path="clear-example-cards")
    def clear_example_cards(self, request, pk=None):
        board = self.get_object()
        role = self._require_board_settings_admin(board)
        with transaction.atomic():
            # Board row first (#1602), re-read under the lock: of two requests
            # at once, the second finds the marker already null.
            board = lock_board_row_or_404(board, no_key=True)
            marked = board.example_card_uids is not None
            deleted, kept = example_cards.clear_example_cards(board, actor=request.user, role=role)
            if marked:
                self._persist_and_broadcast_board_updated(board.pk, board.group_id)
        return Response({"deleted_card_uids": deleted, "kept_card_uids": kept})

    def _broadcast_limit_rows(self, board_id, columns, lanes):
        """``column.updated`` / ``swimlane.updated`` for rows whose limits
        changed, deferred to commit by ``record_board_event``, in the same
        payload shape the column and swimlane PATCH views send."""
        from django.db.models import prefetch_related_objects

        from .. import broadcast as _broadcast
        from ..serializers import ColumnSerializer, entry_requirements_prefetch
        from .swimlanes import _refetch_swimlanes

        if columns:
            prefetch_related_objects(columns, "board", "sub_columns", "stage_tracks__field_definition", entry_requirements_prefetch())
        for column in columns:
            _broadcast.record_board_event(
                board_id, _broadcast.EVT_COLUMN_UPDATED, ColumnSerializer(column).data, actor_id=self.request.user.id,
            )
        # One pass for every lane (#3359): this runs under the board row lock.
        for lane in _refetch_swimlanes(lanes):
            _broadcast.record_board_event(
                board_id, _broadcast.EVT_SWIMLANE_UPDATED, SwimlaneSerializer(lane).data,
                actor_id=self.request.user.id,
            )

    @extend_schema(
        summary="List the board's health status changes",
        # A collection, so not the generated *_retrieve name (#1874).
        operation_id="api_v1_boards_health_history_list",
        description=(
            "The board's own health status changes (#2242), newest first, at "
            "most 20; has_more is true when older ones exist. A row whose "
            "from_status equals to_status is a reconfirm. changed_by is null "
            "for a removed account or a system change. Any board role may read."
        ),
        parameters=[OFFSET_QUERY_PARAMETER],
        responses={200: HealthHistorySerializer},
    )
    @action(detail=True, methods=["get"], url_path="health-history", pagination_class=None)
    def health_history(self, request, pk=None):
        # get_object() is scoped to boards the caller can read (any role);
        # anyone else gets 404, not 403 (IDOR).
        board = self.get_object()
        rows, has_more = history_page(BoardHealthChange.objects.filter(board=board), parse_offset(request))
        return Response({
            "results": HealthStatusChangeSerializer(rows, many=True).data,
            "has_more": has_more,
        })

    @extend_schema(
        summary="List the board's setting changes",
        operation_id="api_v1_boards_setting_changes_list",
        description=(
            "Stable since 1.3 (#2913). Changes to the board's audited settings, newest first, paginated "
            "(offset/page_size). group=staleness (required) returns the board default staleness_threshold_days "
            "and every column's staleness setting (setting column:<column uid>:staleness). changed_at is when "
            "the value took effect. Board admins and site admins only: other members get 403, non-members 404."
        ),
        parameters=[
            OpenApiParameter(
                name="group", type=str, enum=list(_SETTING_CHANGE_GROUPS), required=True,
                location=OpenApiParameter.QUERY, description="Which settings to list.",
            ),
        ],
        responses={200: BoardSettingChangeSerializer(many=True)},
    )
    @action(detail=True, methods=["get"], url_path="setting-changes")
    def setting_change_list(self, request, pk=None):
        # get_object() is scoped to boards the caller can read: anyone else
        # gets 404, not 403 (IDOR). Then admins only: the audit names who
        # changed what, which board members below admin are not shown.
        board = self.get_object()
        if get_board_role(request.user, board) not in (BoardMembership.Role.ADMIN, SITE_ADMIN):
            raise PermissionDenied
        group = request.query_params.get("group")
        if group not in _SETTING_CHANGE_GROUPS:
            raise CodedValidationError(
                INVALID_QUERY_PARAM, f"group: must be one of {', '.join(_SETTING_CHANGE_GROUPS)}.",
            )
        rows = (
            BoardSettingChange.objects.filter(board=board)
            .filter(_SETTING_CHANGE_GROUPS[group]())
            .select_related("actor")
            .order_by("-created_at", "-id")
        )
        page = self.paginate_queryset(rows)
        names = dict(Column.objects.filter(board=board).values_list("uid", "name"))
        data = BoardSettingChangeSerializer(page, many=True, context={"column_names_by_uid": names}).data
        return self.get_paginated_response(data)

    @extend_schema(
        summary="Start a Preview as… a member",
        operation_id="api_v1_boards_preview_create",
        description=(
            "Experimental in 1.3 (#3202). Returns how the board renders for one member, without reading as them: "
            "the effective role (the lower of the caller's and the subject's), whether they can move others' "
            "cards and assign, whether column rules show and which layer decided it (board_lock, own_switch, "
            "site_default), and whether their advanced filters are open. The board's content stays the caller's "
            "own read. subject is a user id or \"default\"; absent means \"default\". Board admins and site "
            "admins with all-content access only: other roles get 403, non-members 404. A subject that is an "
            "admin, the owner, a site admin, deactivated, not on the board, or the caller "
            "answers one 404. An all-content user answers that 404 to a caller who is a site admin or has "
            "all-content access; for every other caller their role on the member list decides. Each start is recorded in preview-history (deduped per 15 minutes); the subject "
            "is not notified."
        ),
        request=BoardPreviewStartSerializer,
        responses={201: BoardPreviewDescriptorSerializer},
    )
    @action(detail=True, methods=["post"], url_path="preview")
    def preview(self, request, pk=None):
        # get_object() is scoped to boards the caller can read: anyone else
        # gets 404, not 403 (Rule 7). Then board admins and all-content users.
        board = self.get_object()
        caller_role = get_board_role(request.user, board)
        if caller_role not in _board_preview.PREVIEWER_ROLES:
            raise PermissionDenied
        body = BoardPreviewStartSerializer(data=require_json_object(request))
        body.is_valid(raise_exception=True)
        try:
            subject = _board_preview.resolve_subject(board, body.validated_data.get("subject"), request.user)
        except _board_preview.SubjectNotPreviewable:
            raise NotFound
        descriptor = _board_preview.build_descriptor(board, caller_role, subject)
        _board_preview.record_preview(board, request.user, subject)
        return Response(BoardPreviewDescriptorSerializer(descriptor).data, status=status.HTTP_201_CREATED)

    @extend_schema(
        summary="List the board's preview history",
        operation_id="api_v1_boards_preview_history_list",
        description=(
            "Experimental in 1.3 (#3202). Who started a Preview as… on this board, of whom, and when, newest "
            "first, paginated (offset/page_size). subject is null for a member with default settings "
            "(subject_kind default) or a deleted account. Board admins and site admins only: other members get "
            "403, non-members 404."
        ),
        responses={200: BoardPreviewLogSerializer(many=True)},
    )
    @action(detail=True, methods=["get"], url_path="preview-history")
    def preview_history(self, request, pk=None):
        board = self.get_object()
        if get_board_role(request.user, board) not in _board_preview.PREVIEWER_ROLES:
            raise PermissionDenied
        rows = (
            BoardPreviewLog.objects.filter(board=board)
            .select_related("actor", "subject")
            .order_by("-created_at", "-id")
        )
        page = self.paginate_queryset(rows)
        return self.get_paginated_response(BoardPreviewLogSerializer(page, many=True).data)

    @extend_schema(responses={204: None, 409: CONTAINER_CHANGED_409})
    def destroy(self, request, *args, **kwargs):
        board = self.get_object()
        role = get_board_role(request.user, board)
        # Board deletion is intentionally restricted to the owner or a user with access to all content.
        # Board admins (non-owners) can manage board structure but cannot delete
        # the board — deletion is irreversible and only the owner should hold that
        # authority. See docs/features/rbac/roles.md for the full role matrix.
        if board.owner != request.user and role != SITE_ADMIN:
            raise PermissionDenied
        board_id = board.id
        board_uid = board.uid
        board_name = board.name
        with transaction.atomic():
            # Lock the board's cards, then its columns, before Django
            # collects the cascade (#1599, #1602): a card child write, or a
            # card created or moved into the board, that commits mid-cascade
            # otherwise fails this delete's deferred FK check at COMMIT (500).
            # See lock_cards_for_cascade for the lock order.
            # The boards whose default child board this is are locked with
            # it, in pk order (#2208): their default is cleared by SET_NULL
            # below, and a default PATCH naming this board locks both boards
            # in pk order too.
            lock_container_cascade(
                board.cards.all(),
                entry_columns=Column.objects.filter(board_id=board.pk),
                boards=Board.objects.filter(Q(pk=board.pk) | Q(default_child_board_id=board.pk)),
            )
            # Queued behind another delete of this board: nothing is left to
            # delete, so answer 404 rather than a second board.deleted.
            require_present_or_404(Board.objects.filter(pk=board.pk))
            # The account and the board's owner are read again under the lock
            # (security invariants Rule 35).
            require_board_owner_reread(request.user, board)
            # The group the board is in when it is deleted, read from the row
            # the lock above holds: ``board`` came from get_object() before the
            # lock, so a move-group that committed meanwhile would make
            # board.deleted go to the group the board already left (#1712;
            # same ordering as move_group).
            group_id = (
                Board.objects.filter(pk=board.pk).values_list("group_id", flat=True).first()
            )
            # A board's cards can only block cards on the same board through
            # the API, and those are deleted with it — but the Django admin can
            # move a card, relations and all, to another board, so a card on
            # a *surviving* board can be blocked by one of these (#1634). Its
            # card.updated goes to its own board, never to this one.
            peers = blocked_peers_of(Card.objects.filter(board_id=board.pk))
            # Parent/child links CASCADE too (#1104): record the unlink on each
            # surviving peer and ping its board, while the link rows still exist.
            announce_cards_removal(
                Card.objects.filter(board_id=board.pk), actor=request.user,
                reason=card_links.REASON_BOARD_DELETED,
            )
            losing_default = card_links.boards_losing_default([board.pk])
            board.delete()
            card_links.announce_default_cleared(losing_default)
            # board_uid is the stable identifier for terminal events (#979).
            # Deletion events for cards, columns, swimlanes and labels carry only
            # the *_uid; board.deleted matches that contract. (saved_filter events
            # are the exception: they carry integer filter_id/user_id.)
            payload = {"board_uid": board_uid}
            # The feed row survives the board it describes: BoardEvent.board_id is
            # a plain integer, not a cascading FK, precisely so a consumer holding
            # a cursor can still read the terminal board.deleted event (#1114).
            event_id = _broadcast.persist_board_event(
                board_id, _broadcast.EVT_BOARD_DELETED, payload, actor_id=request.user.id,
            )
            def _broadcast_deleted(bid=board_id, gid=group_id, pl=payload, eid=event_id):
                _broadcast.broadcast_board_event(bid, _broadcast.EVT_BOARD_DELETED, pl, event_id=eid)
                if gid is not None:
                    _broadcast_group_event(gid, _broadcast.EVT_BOARD_DELETED, pl)
            transaction.on_commit(_broadcast_deleted)
            publish_blocked_peers(peers, request)
        # Logged only once the delete has committed: a ContainerChanged 409
        # (#1602) raises out of the block above with nothing deleted.
        logger.info(
            "board.deleted board_id=%d board_name=%s deleted_by=%d deleted_by_username=%s",
            board_id, board_name, request.user.pk, request.user.username,
        )
        return Response(status=status.HTTP_204_NO_CONTENT)

    # Schema only (#1783). Without this both methods inherited the viewset's
    # serializer: POST documented a required BoardRequest body the view never
    # reads, and DELETE documented a bodiless 204 although both branches have
    # always answered 200 with the re-serialized board (so the client can
    # resync is_starred). The response is unchanged.
    @extend_schema(request=None, responses={200: BoardSerializer})
    @action(detail=True, methods=["post", "delete"], url_path="star")
    def star(self, request, pk=None):
        """Star or unstar a board for the requesting user."""
        board = self.get_object()
        with transaction.atomic():
            # Board row first (#1602): a favorite committed between a board
            # delete's cascade read and its DELETE fails the delete's deferred
            # FK check at COMMIT. Queued behind the delete this answers 404.
            lock_board_row_or_404(board, no_key=True)
            if request.method == "POST":
                BoardFavorite.objects.get_or_create(user=request.user, board=board)
                is_starred = True
            else:
                BoardFavorite.objects.filter(user=request.user, board=board).delete()
                is_starred = False
            # Re-fetch via get_queryset() so the _is_starred annotation reflects the
            # change just made — the object fetched by get_object() above is stale.
            board = self.get_queryset().get(pk=board.pk)
            # Star is per-user state, but a user may have multiple tabs open on
            # the same board; broadcast so other sessions of the same user sync
            # without a full refetch (#814). The board and group consumers
            # forward the frame only to this user's own sockets, and the change
            # feed returns the row only to this user (#1677) — actor_id below
            # is what the feed matches on.
            board_uid = board.uid
            board_id = board.pk
            group_id = board.group_id
            user_id = request.user.id
            star_payload = {"uid": board_uid, "user_id": user_id, "is_starred": is_starred}

            event_id = _broadcast.persist_board_event(
                board_id, _broadcast.EVT_BOARD_STAR_CHANGED, star_payload, actor_id=user_id,
            )

            def _broadcast_star() -> None:
                _broadcast.broadcast_board_event(
                    board_id, _broadcast.EVT_BOARD_STAR_CHANGED, star_payload, event_id=event_id
                )
                if group_id is not None:
                    # Also fan out to the group channel so the GroupDetail page
                    # updates the star indicator in real time without a refetch
                    # (#952).  Same per-user filter applies — clients ignore
                    # events whose user_id does not match their own.
                    _broadcast_group_event(group_id, _broadcast.EVT_BOARD_STAR_CHANGED, star_payload)

            transaction.on_commit(_broadcast_star)
        return Response(self.get_serializer(board).data)

    @extend_schema(
        summary="Enable the board's public share link",
        description=(
            "Generates a fresh token, replacing any existing one (this is also how a "
            "link is rotated). Admin only, and only from a signed-in browser session: "
            "an access token gets 403 with code `session_required` (since 1.3). "
            "This response is where clients read the "
            "token: show it to the admin now. The board detail field `share_token` is "
            "deprecated since 1.2 and removed in 2.0."
        ),
        methods=["POST"],
        request=inline_serializer(
            name="ShareBoard",
            fields={
                "expires_in_days": serializers.ChoiceField(
                    choices=[7, 30, 90], required=False, allow_null=True,
                    help_text="Omit or pass null for a link that never expires.",
                ),
            },
        ),
        responses={
            200: inline_serializer(
                name="ShareBoardResponse",
                fields={
                    "share_token": serializers.CharField(
                        allow_null=True,
                        help_text="The new share link token. Show it to the admin now.",
                    ),
                    "share_url": serializers.CharField(allow_null=True),
                    "share_token_expires_at": serializers.DateTimeField(allow_null=True),
                    "share_token_issued_at": serializers.DateTimeField(
                        allow_null=True,
                        help_text=(
                            "When this link was issued (1.3+, #1967). The same value is the "
                            "issued_at of the share_link.updated event for this change, so a "
                            "client can tell its own enable or rotate from another admin's."
                        ),
                    ),
                },
            ),
            400: OpenApiResponse(
                description="`expires_in_days` was not an integer, or not one of 7/30/90.",
                response=inline_serializer(name="ShareBoardBadRequest", fields={"detail": serializers.CharField()}),
            ),
            403: OpenApiResponse(
                description=(
                    "Not a board admin, or the request was signed in with an access token "
                    "(`code` is `session_required`)."
                ),
                response=inline_serializer(
                    name="ShareBoardForbidden",
                    fields={
                        "detail": serializers.CharField(),
                        "code": serializers.CharField(
                            required=False, help_text="`session_required`, only on that refusal.",
                        ),
                    },
                ),
            ),
        },
    )
    @extend_schema(
        summary="Revoke the board's public share link",
        description=(
            "Clears the token, immediately invalidating any live share link. Admin only. "
            "A write-scoped access token may do this."
        ),
        methods=["DELETE"],
        responses={
            200: inline_serializer(
                name="UnshareBoardResponse",
                fields={
                    "share_token": serializers.CharField(allow_null=True),
                    "share_url": serializers.CharField(allow_null=True),
                    "share_token_expires_at": serializers.DateTimeField(allow_null=True),
                    "share_token_issued_at": serializers.DateTimeField(allow_null=True),
                },
            ),
        },
    )
    @action(detail=True, methods=["post", "delete"], url_path="share")
    def share(self, request, pk=None):
        """Enable or revoke the public share link for a board.

        POST  — generates a fresh UUID token (replaces any existing token).
        DELETE — clears the token, immediately invalidating any live share link.
        Both operations are admin-only; the token is a public credential.

        POST needs an interactive session (#3606), like creating a webhook: the
        link gives access to anyone who holds it, so a person issues it. DELETE
        only narrows access and stays open to a write token.

        The POST response is the one place clients are meant to read the token
        (#1935): the SPA shows the link once, right after create or rotate, and
        ``BoardFullSerializer.share_token`` is deprecated until its 2.0 removal.
        """
        from datetime import timedelta
        from django.utils import timezone
        board, role = get_board_for_user(pk, request.user)
        if role not in (BoardMembership.Role.ADMIN, SITE_ADMIN):
            raise PermissionDenied
        if request.method == "POST" and not request_is_interactive_session(request):
            raise PermissionDenied({"detail": SHARE_SESSION_REQUIRED_MESSAGE, "code": SESSION_REQUIRED_CODE})
        # Optional TTL (#804). Null or missing means "never expires"; any
        # integer in ALLOWED_TTL_DAYS sets share_token_expires_at to now+N days.
        # Kept as a fixed allowlist rather than an arbitrary int so that UI
        # copy and docs ("Expire in 7/30/90 days / never") stay authoritative.
        ALLOWED_TTL_DAYS = {7, 30, 90}
        with transaction.atomic():
            # Board row first (#1602): a share toggle queued behind a board
            # delete answers 404 instead of a 500 from save(update_fields=...)
            # matching no row.
            lock_board_row_or_404(board, no_key=True)
            # Re-derive the caller's standing under the board lock (#1865): the
            # role above was read before it, and a role change or removal that
            # held the lock first has committed by now. The account is re-read
            # too: request.user carries the active and all-content flags read at
            # sign-in.
            require_board_admin_reread(request.user, board)
            if request.method == "POST":
                body = request.data
                # A JSON body that parses to a non-object (e.g. `true` or a bare
                # number/string/array) previously reached `.get()` unguarded —
                # `hasattr(request, "data")` is always true, it never actually
                # tested the parsed body's type — and surfaced as a 500 instead
                # of a 400. `body` must be dict-like to have an `expires_in_days`
                # key at all, so anything else is rejected up front.
                if not isinstance(body, dict):
                    return Response(
                        {"detail": "Request body must be a JSON object."},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                expires_in_days = body.get("expires_in_days")
                expires_at = None
                if expires_in_days is not None:
                    try:
                        days = int(expires_in_days)
                    except (TypeError, ValueError, OverflowError):
                        return Response(
                            {"detail": "expires_in_days must be an integer or null."},
                            status=status.HTTP_400_BAD_REQUEST,
                        )
                    if days not in ALLOWED_TTL_DAYS:
                        return Response(
                            {"detail": f"expires_in_days must be one of {sorted(ALLOWED_TTL_DAYS)} or null."},
                            status=status.HTTP_400_BAD_REQUEST,
                        )
                    expires_at = timezone.now() + timedelta(days=days)
                # The token and its hash are written together (#1880): the
                # public view resolves the link by the hash.
                board.issue_share_token()
                board.share_token_expires_at = expires_at
                # The link lasts while this admin keeps admin standing on the
                # board (#1865, boards/services/share_links.py).
                board.share_enabled_by = request.user
                board.save(update_fields=Board.SHARE_LINK_FIELDS)
                share_url = request.build_absolute_uri(f"/api/share/{board.share_token}")
                # Rotation signal (#1967): the same value goes out as
                # share_link.updated's ``issued_at``, so the tab that made this
                # request can tell its own echo from another admin's rotation.
                # Not stored, and not derived from the token.
                issued_at = timezone.now()
                response_data = {
                    "share_token": str(board.share_token),
                    "share_url": share_url,
                    "share_token_expires_at": expires_at.isoformat() if expires_at else None,
                    "share_token_issued_at": issued_at.isoformat(),
                }
            else:
                # DELETE — clear both the token and the TTL so re-enabling
                # starts from a clean "never expires" default.
                board.clear_share_link()
                board.save(update_fields=Board.SHARE_LINK_FIELDS)
                # share_url is included as null on DELETE so the response
                # shape matches POST and the TS ShareActionResponse interface
                # does not need a discriminated union (#1005).
                issued_at = None
                response_data = {
                    "share_token": None, "share_url": None, "share_token_expires_at": None,
                    "share_token_issued_at": None,
                }

            # board.updated is kept for clients that treat it as a "board
            # changed" signal, but it cannot carry the share state: the share
            # fields are in ADMIN_ONLY_BOARD_FIELDS and dropped from every
            # payload. Re-fetch through get_queryset() so the payload includes
            # annotations (_member_count, _card_count, _is_starred) rather than
            # triggering per-field subqueries from the bare post-save instance (#647).
            # Recorded with no actor (#2043).
            from ..services.share_links import record_share_link_updated, record_share_state_board_updated
            board_id = board.pk
            annotated = self.get_queryset().get(pk=board_id)
            board_summary = BoardSerializer(annotated, context={"request": request}).data
            record_share_state_board_updated(board_id, board_summary)
            # The share state itself goes out as the admin-only
            # share_link.updated (#1967), so other admin sessions and an open
            # Sharing tab update without a reload. Never carries the token, and
            # is recorded with no actor.
            record_share_link_updated(board, issued_at=issued_at)
        return Response(response_data)

    # Schema only (#1783): the view reads `group_id` alone, not a BoardRequest.
    # Optional because a missing key means the same as null (move to personal).
    @extend_schema(
        request=inline_serializer(
            name="BoardMoveGroup",
            fields={
                "group_id": serializers.IntegerField(
                    required=False, allow_null=True,
                    help_text="Target group id, or null (or omitted) to make the board personal.",
                ),
            },
        ),
        responses={200: BoardSerializer},
    )
    @action(detail=True, methods=["post"], url_path="move-group")
    def move_group(self, request, pk=None):
        """Move a board into a group the requesting user administers (or back to personal).

        Leaving the board's current group needs admin standing on that group
        too (``require_group_admin_to_leave``), not just board admin. Out of a
        subgroup, that is admin on a group that stays above the board, or on
        the top-level group when none does.
        """
        board, role = get_board_for_user(pk, request.user)
        if board.owner != request.user and role not in (BoardMembership.Role.ADMIN, SITE_ADMIN):
            raise PermissionDenied

        group_id = require_json_object(request).get("group_id")  # None = move to personal
        if group_id is not None:
            from groups.views import resolve_group_for_board_placement
            board.group = resolve_group_for_board_placement(request.user, group_id)
        else:
            board.group = None

        with transaction.atomic():
            # The target group row before the board row (#1638): a group
            # delete holds the group rows of its subtree from the start and
            # reaches this board at its collector's SET_NULL, so a move that
            # held the board row and asked for the group only at COMMIT (the
            # deferred foreign key) deadlocked against it. A move into a group
            # being deleted answers 404. See lock_group_for_board_placement.
            if board.group_id is not None and not lock_group_for_board_placement(board.group_id):
                raise NotFound
            if board.group_id is not None:
                # Resolved above, before this transaction; judge the caller
                # again against the group re-read here (a fresh read, not a
                # wait: see security-invariants Rule 6).
                from groups.views import require_group_admin_reread
                require_group_admin_reread(request.user, board.group)
            # Board row first (#1602): a move queued behind a board delete
            # answers 404 rather than re-inserting the board. update_fields so
            # the write is an UPDATE only and cannot overwrite settings with
            # the snapshot read before the lock.
            locked = lock_board_row_or_404(board, no_key=True)
            # The group the board is leaving, read from the locked row: the
            # snapshot above may predate a move that committed while this one
            # queued, which would send board.deleted to a group the board had
            # already left and leave the real old group unnotified.
            old_group_id = locked.group_id
            # Board admin is judged again too, now that the row is held: a
            # move changes who can reach the board (Rule 35).
            actor, _role = require_board_admin_reread(request.user, board)
            if old_group_id is not None and old_group_id != board.group_id:
                # Leaving a group (to personal or to another group) needs
                # admin standing on the group being left, judged against the
                # locked row: board admin alone is not enough. Rule 6.
                from groups.views import require_group_admin_to_leave
                require_group_admin_to_leave(actor, old_group_id, board.group_id)
            board.save(update_fields=["group", "updated_at"])
            board_id = board.id
            # Before the revocation below records any frame (#3062).
            _schedule_board_access_recheck(board_id, old_group_id, board.group_id)
            # A group-derived admin role can end with the move; a share link
            # enabled through it ends with it (#1865).
            from ..services.share_links import revoke_lapsed_share_links
            revoke_lapsed_share_links(board_ids=[board_id])
            # Re-read so the response and broadcast include annotations
            # (_member_count, _card_count, _is_starred) rather than triggering
            # per-field subqueries from the bare post-save instance (#647).
            annotated = self._reread_written_board(board_id)
            board_data = BoardSerializer(annotated, context={"request": request}).data
            new_group_id = annotated.group_id
            # Single on_commit callback so subscribers on the old and new group
            # channels observe the move atomically (#753).
            event_id = _broadcast.persist_board_event(
                board_id, _broadcast.EVT_BOARD_UPDATED, board_data, actor_id=request.user.id,
            )
            def _broadcast_move(
                bid=board_id, bd=board_data,
                og=old_group_id, ng=new_group_id, eid=event_id, aid=request.user.id,
            ):
                _broadcast.broadcast_board_event(
                    bid, _broadcast.EVT_BOARD_UPDATED, bd, event_id=eid, actor_id=aid,
                )
                _broadcast_board_group_change(bid, bd, og, ng, actor_id=aid)
            transaction.on_commit(_broadcast_move)
        return Response(board_data)

    # Without this the action inherits the viewset's serializer_class, and the
    # schema described /full/ as a plain `Board` — a shape it does not return
    # (no card_count/member_count; columns, cards, members, ... undocumented).
    # Publishing the real serializer is what lets `members` carry its own
    # effective-roster component (#1137). Schema only; the body is unchanged.
    @extend_schema(responses=BoardFullSerializer, parameters=[EXPAND_QUERY_PARAMETER])
    @action(detail=True, methods=["get"])
    def full(self, request, pk=None):
        """Return the full board state: columns, swimlanes, cards, labels, and members.

        The resolved role is threaded into serializer context so that
        get_current_user_role() and get_swimlanes() can reuse it without
        issuing a second get_board_role() query.

        ``event_cursor`` (#2089) is where the change feed picks up from this
        snapshot. The order of the three reads is the guarantee: access first
        (nothing about a board is read for a caller who may not open it), then
        the feed's commit-safe horizon, then the board. Every event at or below
        the horizon was committed before the board read, so the snapshot has
        it; an event that commits during or after the read has a higher id and
        is replayed. Read the other way round, an event committed between the
        two would be in neither.
        """
        access, reader_role = get_board_for_user(pk, request.user, slim=True)
        horizon = feed_horizon(access.pk)
        # The reader's own position, never the board-wide id: that id can be a
        # row this reader is not shown, which the feed answers with a 410 and
        # which would reveal that a hidden event happened. None (a write was in
        # flight, so no point is safe) tells the client to re-read instead.
        event_cursor = None if horizon is None else reader_position(
            access.pk, horizon, role=reader_role, reader_id=request.user.id,
        )
        board, role = get_board_for_user(pk, request.user, with_archived_card_count=True)
        if role != reader_role:
            # The role changed between the two reads, so the position was
            # computed for a reader this caller no longer is.
            event_cursor = None
        # ``card_parent_viewer`` opts the cards into ``parent`` (#1104), resolved
        # for this caller; see CARD_PARENTS_CONTEXT_KEY.
        return Response(BoardFullSerializer(
            board, context={
                "request": request, "role": role, "card_parent_viewer": request.user,
                # #2250: a single-board read; see HEALTH_SOURCE_DETAIL.
                HEALTH_SOURCE_DETAIL: True,
                "event_cursor": event_cursor,
            },
        ).data)

    @extend_schema(
        description=(
            "Upstream -> downstream board pairs derived from cross-board card links "
            "(#2643, since 1.3). A pair is listed while a parent card that is not "
            "archived has a child card, also not archived, on the other board. Only "
            "pairs whose two boards the caller can open: a board the caller cannot "
            "open contributes nothing. Ids only; names come from the board list."
        ),
        responses={
            200: inline_serializer(
                name="BoardFlows",
                fields={
                    "links": serializers.ListField(
                        child=inline_serializer(
                            name="BoardFlowLink",
                            fields={
                                "upstream": serializers.IntegerField(),
                                "downstream": serializers.IntegerField(),
                            },
                        ),
                    ),
                },
            ),
        },
    )
    @action(detail=False, methods=["get"], url_path="flows", pagination_class=None)
    def flows(self, request):
        """Upstream -> downstream board pairs for the nav drawer and switcher (#2643).

        Derived from card links on every call, never stored (#2207). Both ends
        of every pair are boards the caller can open; a pair with a hidden end
        is filtered out in the service, never here, so a second transport that
        reuses ``board_flows_for_viewer`` cannot show more than this does.
        """
        return Response({"links": card_links.board_flows_for_viewer(request.user)})

    @extend_schema(
        operation_id="api_v1_boards_attention_counts_list",
        parameters=[
            OpenApiParameter(
                "ids", OpenApiTypes.STR, OpenApiParameter.QUERY, required=True,
                description=(
                    "Comma-separated board ids, at most 200 distinct. Ids of boards the caller cannot "
                    "open, or that do not exist, are left out of the response, never an error."
                ),
            ),
        ],
        responses={
            200: BoardAttentionCountsSerializer,
            400: OpenApiResponse(description="`ids` is missing, not a list of board ids, or names more than 200 boards."),
        },
        description=(
            "Live stale and blocked card counts for the given boards, for Home (#3186, since 1.3; "
            "follows the 1.0+ compatibility rules from 1.3 GA). Computed on every request, whether or "
            "not the board has auto health on; `computed_at` is when. A card counts when it is open "
            "(not archived, not in a done column). Stale: the card's own staleness rule (its column's "
            "threshold, counted from when it entered the column, or from its release from planned if "
            "that is later). Blocked: blocked by hand or by an "
            "active blocking card on the same board. A card waiting until a date (#1842) counts as "
            "neither until that date, unless an active blocking card blocks it. One entry per accessible board asked for, with "
            "zeros when it has no open card. Throttled per user (`board_attention_counts`)."
        ),
    )
    @action(
        detail=False, methods=["get"], url_path="attention-counts", pagination_class=None,
        throttle_classes=[BoardAttentionCountsThrottle],
    )
    def attention_counts(self, request):
        """Live counts for Home's board rows (#3186); only boards the caller may open are counted."""
        from django.utils import timezone

        from ..services.health_compute import attention_counts_for_boards

        requested = _parse_attention_board_ids(request.query_params.get("ids"))
        allowed = set(
            get_accessible_boards_queryset(request.user).filter(pk__in=requested).values_list("pk", flat=True)
        )
        board_ids = [pk for pk in requested if pk in allowed]
        now = timezone.now()
        counts = attention_counts_for_boards(board_ids, now=now)
        return Response(BoardAttentionCountsSerializer({
            "computed_at": now,
            "results": [{"board": pk, **counts[pk]} for pk in board_ids],
        }).data)

    @extend_schema(
        operation_id="api_v1_boards_parent_boards_list",
        responses={
            200: inline_serializer(
                name="ParentBoardOptionList",
                fields={"results": ParentBoardOptionSerializer(many=True)},
            ),
        },
        description=(
            "Boards whose cards this board's cards can be linked to as parents "
            "(#1104, since 1.3; follows the 1.0+ compatibility rules from 1.3 GA). "
            "Only parent-tier boards on which the caller is a member or admin, "
            "ordered by name. Empty when this board is itself a parent tier. "
            "Minimum role: member on this board (403 below it; 404 without access)."
        ),
    )
    @action(detail=True, methods=["get"], url_path="parent-boards")
    def parent_boards(self, request, pk=None):
        """List the boards this board's cards may take a parent from."""
        board, role = get_board_for_user(pk, request.user)
        if role not in card_links.LINK_WRITE_ROLES:
            raise PermissionDenied(card_links._PERM_DENIED)
        return Response({"results": card_links.parent_boards_for_viewer(request.user, board)})

    @extend_schema(
        operation_id="api_v1_boards_children_view_retrieve",
        parameters=[
            OpenApiParameter(
                "lane", OpenApiTypes.INT, OpenApiParameter.QUERY, required=False,
                description="Only this lane's parent rows. Lane rollups always cover every lane. A lane of another board is 404.",
            ),
            OpenApiParameter(
                "cursor", OpenApiTypes.STR, OpenApiParameter.QUERY, required=False,
                description="`next_cursor` from the previous page.",
            ),
            OpenApiParameter(
                "done", OpenApiTypes.BOOL, OpenApiParameter.QUERY, required=False,
                description="Also list done children in `rows[].children` (default false). Counts always include them.",
            ),
            OpenApiParameter(
                "counts_only", OpenApiTypes.BOOL, OpenApiParameter.QUERY, required=False,
                description=(
                    "Since 1.3 (#2370): only `board_total` and `lanes`; `rows` and `child_boards` are empty and "
                    "`next_cursor` is null (default false). `cursor` is ignored."
                ),
            ),
        ],
        responses={
            200: ChildrenViewSerializer,
            400: OpenApiResponse(
                description=(
                    "`lane`, `cursor`, `done` or `counts_only` is malformed (`invalid_query_param`), or this "
                    "board's cards cannot have children (`children_not_enabled`)."
                ),
                response=CHILDREN_VIEW_400_SCHEMA,
            ),
            404: OpenApiResponse(description="No such board, no access, or `lane` is not a lane of this board."),
        },
        description=(
            "Children view (#2370, since 1.3): all work in progress on this parent-tier board, "
            "by lane and parent, computed for the caller. Lane rollups count only children the "
            "caller can open; children on boards the caller can't open are only counted "
            "(`hidden`), and their parents are locked rows with a count. 20 parent rows per "
            "page: rows with blocked children first, then the most recent move. Minimum role: "
            "any role on this board. Not available on share links."
        ),
    )
    @action(detail=True, methods=["get"], url_path="children-view")
    def children_view(self, request, pk=None):
        """Children mode on the Board tab: lane rollups and parent rows (#2370)."""
        board, _role = get_board_for_user(pk, request.user, slim=True)
        if not board.cards_can_have_children:
            raise CodedValidationError(CHILDREN_NOT_ENABLED, "Cards on this board cannot have children.")
        params = request.query_params
        lane_id = None
        if "lane" in params:
            raw = params["lane"]
            # An id, never a slug (#2370 link format); 18 digits bounds the int.
            if not raw.isascii() or not raw.isdigit() or len(raw) > 18:
                raise CodedValidationError(INVALID_QUERY_PARAM, "lane must be a lane id.")
            lane_id = int(raw)
        done = params.get("done", "false").lower()
        if done not in ("true", "false", "1", "0"):
            raise CodedValidationError(INVALID_QUERY_PARAM, "done must be true or false.")
        counts_only = params.get("counts_only", "false").lower()
        if counts_only not in ("true", "false", "1", "0"):
            raise CodedValidationError(INVALID_QUERY_PARAM, "counts_only must be true or false.")
        return Response(_children_view.children_view_for_viewer(
            board, request.user, lane_id=lane_id, cursor=params.get("cursor"),
            include_done=done in ("true", "1"), counts_only=counts_only in ("true", "1"),
        ))

    @extend_schema(
        operation_id="api_v1_boards_relations_list",
        responses={
            200: BoardRelationsSerializer,
            404: OpenApiResponse(description="No such board, or no access."),
        },
        description=(
            "Every relation between two live cards of this board (#1387, since 1.3; follows the 1.0+ "
            "compatibility rules from 1.3 GA). `blocks` rows first, then `relates_to`, newest first within "
            "each. At most 500 rows are returned (the number may rise); past it, `truncated` is true and "
            "`total` counts them all. Relations of archived cards are left out. Minimum role: any role on "
            "this board. Not available on share links."
        ),
    )
    @action(detail=True, methods=["get"], url_path="relations", pagination_class=None)
    def relations(self, request, pk=None):
        """The board's relations, as edges between its live cards (#1387)."""
        board, _role = get_board_for_user(pk, request.user, slim=True)
        return Response(board_relations.relations_for_board(board))

    @extend_schema(
        operation_id="api_v1_boards_dimension_matrix_retrieve",
        parameters=[
            OpenApiParameter(
                "dims", OpenApiTypes.STR, OpenApiParameter.QUERY, required=False,
                description='Comma list of dimension field ids for `rows[].dimensions` and `counts`, in this order. Default: every dimension field in field order.',
            ),
            OpenApiParameter(
                "sort", OpenApiTypes.STR, OpenApiParameter.QUERY, required=False,
                description='`<field_id>:age` (oldest in state first), `<field_id>:state` (not set, open, done, not applicable), `attention` (most needing attention first) or `sitting` (longest since the last dimension change first). Default: board order. Ties always fall back to board order.',
            ),
            OpenApiParameter(
                "group", OpenApiTypes.STR, OpenApiParameter.QUERY, required=False,
                description='`none` (default), `column` or `lane`. Rows are ordered by group first and `groups` is filled.',
            ),
            OpenApiParameter(
                "seg", OpenApiTypes.STR, OpenApiParameter.QUERY, required=False,
                description='Repeatable: `<field_id>:<resolution>[,<resolution>]` keeps cards whose cell has one of the resolutions (`open`, `not_set`, `done`, `not_applicable`), the #2653 Resolution filter.',
            ),
            OpenApiParameter(
                "unassigned", OpenApiTypes.STR, OpenApiParameter.QUERY, required=False,
                description='Comma list of dimension field ids: keep cards whose dimension is open or not set and has no plan owner.',
            ),
            OpenApiParameter(
                "stale", OpenApiTypes.STR, OpenApiParameter.QUERY, required=False,
                description="Comma list of dimension field ids: keep cards whose dimension is open or not set and unchanged for the board's staleness threshold.",
            ),
            OpenApiParameter(
                "outstanding", OpenApiTypes.BOOL, OpenApiParameter.QUERY, required=False,
                description='`true` keeps cards with at least one SHOWN dimension (`dims`) open or not set: the cards with an outstanding check (#2746). Default `false`. `counts` and `total` cover the narrowed set.',
            ),
            OpenApiParameter(
                "column", OpenApiTypes.STR, OpenApiParameter.QUERY, required=False,
                description='Comma list of column ids.',
            ),
            OpenApiParameter(
                "lane", OpenApiTypes.STR, OpenApiParameter.QUERY, required=False,
                description='Comma list of lane ids.',
            ),
            OpenApiParameter(
                "assignee", OpenApiTypes.STR, OpenApiParameter.QUERY, required=False,
                description='Comma list of user ids; `none` matches unassigned cards.',
            ),
            OpenApiParameter(
                "label", OpenApiTypes.STR, OpenApiParameter.QUERY, required=False,
                description='Comma list of label ids (a card with any of them, or all of them with `label_match=all`).',
            ),
            OpenApiParameter(
                "label_match", OpenApiTypes.STR, OpenApiParameter.QUERY, required=False, enum=["any", "all"],
                description='How `label` matches (#3048, #3075): `any` (default) or `all` (a card with every listed label).',
            ),
            OpenApiParameter(
                "priority", OpenApiTypes.STR, OpenApiParameter.QUERY, required=False,
                description='Comma list of priorities.',
            ),
            OpenApiParameter(
                "due", OpenApiTypes.STR, OpenApiParameter.QUERY, required=False, enum=["overdue", "today", "this_week", "none"],
                description='Due date preset (#3075). `overdue` is past due on an open card, planned children excluded; `today` and `this_week` (today and the next 6 days) use the instance date; `none` has no due date.',
            ),
            OpenApiParameter(
                "due_from", OpenApiTypes.DATE, OpenApiParameter.QUERY, required=False,
                description='Due date on or after this `YYYY-MM-DD` date (#3075, the Custom range).',
            ),
            OpenApiParameter(
                "due_to", OpenApiTypes.DATE, OpenApiParameter.QUERY, required=False,
                description='Due date on or before this `YYYY-MM-DD` date (#3075, the Custom range).',
            ),
            OpenApiParameter(
                "blocked", OpenApiTypes.BOOL, OpenApiParameter.QUERY, required=False,
                description='`true`: only blocked cards, manually or by an active blocker (#3075).',
            ),
            OpenApiParameter(
                "planned", OpenApiTypes.STR, OpenApiParameter.QUERY, required=False, enum=["hide", "only"],
                description='Planned children (#3075): `hide` them or show `only` them.',
            ),
            OpenApiParameter(
                "join", OpenApiTypes.STR, OpenApiParameter.QUERY, required=False, enum=["and", "or"],
                description='How the card filters combine (#3075): `and` (default) or `or`, a card matching any of `assignee`, `label`, `priority`, `due`/`due_from`/`due_to`, `blocked`, `planned` and each field\'s `seg`/`unassigned`/`stale`. `search`, `column`, `lane` and `outstanding` always narrow.',
            ),
            OpenApiParameter(
                "search", OpenApiTypes.STR, OpenApiParameter.QUERY, required=False,
                description='Title and description contain this text (case-insensitive).',
            ),
            OpenApiParameter(
                "cursor", OpenApiTypes.STR, OpenApiParameter.QUERY, required=False,
                description='`next_cursor` from the previous page, with the same other parameters.',
            ),
            OpenApiParameter(
                "page_size", OpenApiTypes.INT, OpenApiParameter.QUERY, required=False,
                description='Rows per page, 1 to 200 (default 50).',
            ),
        ],
        responses={
            200: DimensionMatrixSerializer,
            400: OpenApiResponse(
                description=(
                    "A malformed parameter, or a field id in `dims`, `sort`, `seg`, `unassigned` or `stale` "
                    "that is not a dimension field of this board (`invalid_query_param`)."
                ),
                response=INVALID_QUERY_PARAM_SCHEMA,
            ),
            404: OpenApiResponse(description="No such board, or no access."),
            503: _ADMISSION_RESPONSES[503],
        },
        description=(
            "Dimension matrix (#2652, since 1.3): one row per live card, one cell per dimension field, "
            "sorted, filtered, counted and grouped on the server so page 1 and page 11 agree and the "
            "header counts cover every matching card. `counts[field_id]` ignores that field's own `seg` "
            "filter. Minimum role: any role on this board. Not available on share links. Adds no event "
            "type: `card.updated` carries what a loaded row needs."
        ),
    )
    @action(detail=True, methods=["get"], url_path="dimension-matrix", throttle_classes=[DimensionMatrixThrottle])
    def dimension_matrix(self, request, pk=None):
        """The dimension matrix read (#2652)."""
        board, role = get_board_for_user(pk, request.user, slim=True)
        dims = _dimension_matrix.board_dimensions(board)
        parsed = _dimension_matrix.parse_params(
            request.query_params, dims=dims, search=query_text(request, "search").strip(),
        )
        # The same slot and deadline as the other whole-board analytics reads (#3607), after the
        # board check and parameter validation so a refusal never answers for either.
        with _analytics_slot(request, board, "dimension_matrix"):
            # The viewer scopes the cursor-page snapshot cache (#2745): never shared across users or roles.
            return _rendered(
                self, request, _dimension_matrix.matrix_for_viewer(board, parsed, viewer=(request.user.pk, role)),
            )

    @extend_schema(
        operation_id="api_v1_boards_events_list",
        summary="Read the board's change feed",
        description=(
            "Returns committed board mutation events in ascending `id` order, so an "
            "out-of-process consumer can resume after a dropped WebSocket instead of "
            "re-fetching `/full/`. Each event is the payload that was broadcast, "
            "verbatim.\n\n"
            "Pass the last feed row `id` you processed as `after`. Paging this way never skips "
            "an event: a page stops below any event still committing, so it can come "
            "back empty for a moment while a write commits. WebSocket frames carry the "
            "same value as `event_id`, but they can arrive out of `event_id` order, so "
            "resume only from a feed row `id` (the last row this feed returned, equal to "
            "`next_cursor` when a page has one; after an empty page keep the `after` you sent), "
            "never from a frame's `event_id`, and skip ids already applied (#2159). "
            "`next_cursor` is the cursor for the "
            "following page, or `null` when the caller is caught up. `next` carries "
            "the identical value and is deprecated; use `next_cursor`.\n\n"
            "Events outside the retention window are pruned. A cursor with pruned "
            "events after it returns `410 Gone` — re-sync via `/full/`, then resume "
            "with the 410 body's `next_cursor` as `after`."
        ),
        parameters=[
            OpenApiParameter(
                name="after", type=int, location=OpenApiParameter.QUERY, required=False,
                description="Return events with an id strictly greater than this. Omit or 0 to start at the oldest retained event.",
            ),
            OpenApiParameter(
                name="limit", type=int, location=OpenApiParameter.QUERY, required=False,
                description=f"Maximum events to return (1–{_EVENTS_MAX_LIMIT}). Default {_EVENTS_DEFAULT_LIMIT}.",
            ),
            OpenApiParameter(
                name="event", type=str, location=OpenApiParameter.QUERY, required=False,
                description=(
                    "Added in 1.3 (#2699). Only events of these types, comma-separated "
                    f"(at most {_EVENTS_MAX_TYPES}), e.g. `swimlane.reordered`. Omit for every type. "
                    "Paging, the cursor and `410` work as without it."
                ),
            ),
        ],
        responses={
            200: inline_serializer(
                name="BoardEventFeedPage",
                fields={
                    "results": BoardEventSerializer(many=True),
                    "next_cursor": serializers.IntegerField(
                        allow_null=True,
                        help_text=(
                            "Cursor for the next page (pass it as `after`), or null "
                            "when caught up."
                        ),
                    ),
                    # Deprecated duplicate of next_cursor, kept through 1.x (#1869).
                    # The `deprecated` flag is set by schema_hooks.mark_deprecated_fields.
                    "next": serializers.IntegerField(
                        allow_null=True,
                        help_text="Deprecated: use `next_cursor`. Identical value.",
                    ),
                    "held_back": serializers.BooleanField(
                        help_text=(
                            "Added in 1.3 (#2089). True when a write to this board was still "
                            "committing, so the page is empty and newer events may exist; read "
                            "again after a short delay. False when the page holds everything "
                            "committed after `after`, up to `limit`."
                        ),
                    ),
                },
            ),
            400: OpenApiResponse(
                description=(
                    "`after` or `limit` is not a valid integer, or is out of range, or `event` "
                    "is not a list of event types "
                    '(`{"detail": ..., "code": "invalid_query_param"}`).'
                ),
                response=INVALID_QUERY_PARAM_SCHEMA,
            ),
            410: OpenApiResponse(
                description=(
                    "Events after the cursor have been pruned; the caller must re-sync "
                    "via /full/, then resume the feed from `next_cursor`."
                ),
                response=inline_serializer(
                    name="BoardEventCursorExpired",
                    fields={
                        "detail": serializers.CharField(),
                        "code": serializers.CharField(),
                        "resync_url": serializers.CharField(),
                        "next_cursor": serializers.IntegerField(
                            help_text=(
                                "Added in 1.3. After re-syncing via `resync_url`, "
                                "resume the feed with this value as `after`. An event "
                                "written between this response and the re-sync may be "
                                "delivered twice, never skipped."
                            ),
                        ),
                    },
                ),
            ),
        },
    )
    @action(detail=True, methods=["get"])
    def events(self, request, pk=None):
        """Return a page of this board's change feed (#1114).

        Access is the board role, resolved by ``get_board_for_user`` — the same
        gate as ``/full/`` and as the WebSocket handshake. The page holds every
        retained row for the board, whenever the caller joined it, bounded by
        retention. Each row is filtered for the caller by the rules the socket
        applies per subscriber, so the feed is not a way to read something the
        socket would not send: per-user rows, and admin-only rows for a reader
        below admin (#1967), are excluded in the query below, and
        ``BoardEventSerializer`` applies the per-reader field rules
        (``is_moderator``, ``is_site_admin``, ``invite``, admin-only board
        fields, swimlane custom field values). See security-invariants Rule 8.

        Cross-board reads are impossible by construction rather than by check:
        every query is filtered on ``board_id`` first, so an ``after`` cursor
        lifted from another board selects nothing of that board's — it is only
        ever a number compared against this board's rows.
        """
        board, role = get_board_for_user(pk, request.user, slim=True)
        after = _parse_events_cursor(request.query_params.get("after"))
        limit = _parse_events_limit(request.query_params.get("limit"))
        event_types = _parse_events_types(request.query_params.get("event"))

        # Both redaction layers live in boards.services.feed (#863) so the
        # webhook dispatcher and enterprise readers apply exactly the same
        # rules: whole-row exclusions here, per-field stripping on serialize.
        # Bound the page by the commit-safe horizon (#2053). Ids are drawn at
        # INSERT, so a row with a higher id can be visible while a lower one is
        # still uncommitted. A page ending past that lower id would move the
        # caller's cursor beyond it for good. The horizon is a point no
        # uncommitted row lies below. When a write is still in flight it is
        # None, and the page holds nothing past `after` this time: a short delay,
        # never a skip.
        ceiling = feed_horizon(board.id)
        held_back = ceiling is None
        if held_back:
            ceiling = after
        qs = feed_queryset(board.id, role=role, reader_id=request.user.id).filter(pk__lte=ceiling)
        if after:
            qs = qs.filter(pk__gt=after)
        page_qs = qs
        if event_types is not None:
            # Narrows the reader's own rows only (#2699): feed_queryset has
            # already excluded everything this reader may not see.
            page_qs = qs.filter(event__in=event_types)
        rows = list(page_qs.order_by("id")[:limit])

        # Retention check: a cursor is expired iff an event after it that this
        # reader could have seen was pruned. See _events_cursor_expired for the
        # prune record it reads (#2058, #2079) and the boards that fall back to
        # the older inference.
        #
        # Deliberately ordered AFTER the page fetch. Read the mark first and a
        # prune committing in between could delete events this page then
        # skips, with the stale mark saying nothing was lost: a silent gap.
        # Read it after, and a prune landing in between can only make the mark
        # newer than the page, which errs toward a 410, never toward a skip.
        marks = prune_marks(board.id, role=role, reader_id=request.user.id) if after else None
        # Whether newer rows exist is asked without the `event` filter (#2699):
        # an empty filtered page must not turn a 410 into a 200.
        if after and _events_cursor_expired(
            board.id,
            after,
            bool(rows) or (event_types is not None and qs.exists()),
            marks,
            role=role,
            reader_id=request.user.id,
        ):
            return Response(
                {
                    "detail": (
                        # Worded for every 410 branch: the cursor's own row may
                        # still exist when a later event was pruned (#2058).
                        "This cursor can no longer be resumed — events after it "
                        "may have been pruned by the retention window. Re-sync the "
                        "board state and resume from the newest event id you see "
                        "after that."
                    ),
                    "code": "cursor_expired",
                    "resync_url": request.build_absolute_uri(
                        reverse("board-full", kwargs={"pk": board.pk})
                    ),
                    # Added in 1.3 (#2058): resume `after=` this once re-synced.
                    # Kept although `/full/` has carried `event_cursor` since
                    # #2089: that one is null while a write is in flight. Computed
                    # from this reader's rows and marks (#2126); see
                    # reader_resume_cursor for why it is not board-wide.
                    "next_cursor": reader_resume_cursor(
                        board.id, marks, role=role, reader_id=request.user.id, ceiling=ceiling
                    ),
                },
                status=status.HTTP_410_GONE,
            )

        # `next_cursor` (and its deprecated alias `next`) means "there is probably more", not "the newest id you hold".
        # A full page may or may not be the last one; a short page definitely is.
        next_cursor = rows[-1].pk if len(rows) == limit else None
        # One bulk user fetch for the whole page (#1663), never one per row.
        return Response({
            "results": serialize_feed_rows(
                board.id, rows, role=role, reader_id=request.user.id,
            ),
            "next_cursor": next_cursor,
            # Deprecated alias: 1.2.0-beta.1 shipped `next` as a documented public
            # key, so it stays, with an identical value, until a major bump (#1869).
            "next": next_cursor,
            # Added in 1.3 (#2089): an empty page is otherwise the same whether
            # the reader is caught up or a write is still committing.
            "held_back": held_back,
        })

    @extend_schema(
        summary="List saved filter presets on a board",
        methods=["GET"],
        responses=SavedFilterSerializer(many=True),
    )
    @extend_schema(
        summary="Create a saved filter preset on a board",
        methods=["POST"],
        # The request is the preset itself ({name, state_json, state_version?}),
        # not the viewset's BoardRequest it used to inherit (#1783). Schema only:
        # the view still validates the body by hand, below.
        request=SavedFilterSerializer,
        responses={201: SavedFilterSerializer},
    )
    # pagination_class=None (#1359): GET returns the user's full preset list as
    # a bare array, never paginated. Without it drf-spectacular wraps the
    # many=True response in BoardViewSet's default paginated envelope
    # (PaginatedSavedFilterList) and publishes offset/page_size params the action
    # never honors — same bug #1142 fixed for the reorder actions. Schema-only:
    # the action never calls paginate_queryset(), so runtime output is unchanged.
    @action(detail=True, methods=["get", "post"], url_path="saved-filters", pagination_class=None)
    def saved_filters(self, request, pk=None):
        """List or create saved filter presets for the requesting user on this board.

        GET  — returns all saved filters belonging to the requesting user on this board.
        POST — creates a new saved filter; name must be unique per user per board.

        Saved filters are private to the requesting user. Any board member (including
        viewer-role) can save and restore their own filter presets; no shared presets.
        """
        board, _ = get_board_for_user(pk, request.user)

        if request.method == "GET":
            qs = SavedFilter.objects.filter(user=request.user, board=board)
            return Response(SavedFilterSerializer(qs, many=True).data)

        # POST — create a new saved filter for this user on this board.
        # A JSON body that parses to a non-mapping (a bare number/string/array/
        # null/bool — valid JSON, just not a JSON *object*) makes every
        # `request.data.get(...)` below raise AttributeError, uncaught, as an
        # unhandled 500 instead of the documented 400 (#1120 baseline finding —
        # same class as CardViewSet.move and GroupViewSet.transfer_ownership,
        # found separately by schemathesis's negative-data fuzzing on this
        # endpoint). DRF has no built-in "request body must be an object" check
        # for a bare `request.data.get()` call the way a serializer's
        # `is_valid()` would.
        if not isinstance(request.data, dict):
            return Response(
                {"detail": "Request body must be a JSON object."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        name = request.data.get("name")
        if not isinstance(name, str):
            return Response({"detail": "name must be a string."}, status=status.HTTP_400_BAD_REQUEST)
        name = name.strip()
        if not name:
            return Response({"detail": "name is required."}, status=status.HTTP_400_BAD_REQUEST)
        if len(name) > 100:
            return Response(
                {"detail": "name must be 100 characters or fewer."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        # This view never runs the serializer's field validation, so DRF's own
        # NUL check on CharField does not apply to ``name``. Postgres refuses
        # U+0000 in a text column with a DataError, which surfaced as a 500
        # found by backend-schema-fuzz (#2213 covered only state_json strings).
        if "\x00" in name:
            return Response(
                {"detail": "name must not contain NUL (0x00) characters."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        state_json = request.data.get("state_json")
        if state_json is None:
            return Response({"detail": "state_json is required."}, status=status.HTTP_400_BAD_REQUEST)
        if not isinstance(state_json, dict):
            return Response(
                {"detail": "state_json must be an object."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        import json as _json
        if len(_json.dumps(state_json)) > 65_536:
            return Response(
                {"detail": "state_json exceeds the maximum allowed size (64 KB)."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Shape-check state_json via the serializer so malformed payloads
        # (unknown keys, wrong types) are rejected in one place — the same
        # validator will protect a future board-import flow (#698).
        try:
            SavedFilterSerializer().validate_state_json(state_json)
        except serializers.ValidationError as exc:
            detail = exc.detail
            if isinstance(detail, list) and detail:
                detail = detail[0]
            return Response({"detail": str(detail)}, status=status.HTTP_400_BAD_REQUEST)

        # state_version is optional on write (defaults to 1 for clients that
        # predate the versioning scheme). We accept unknown higher versions
        # so a mixed-version deploy where a newer client posts v2 to an older
        # server does not silently drop the user's save (#698).
        raw_version = request.data.get("state_version", 1)
        # Upper bound matches SavedFilter.state_version (PositiveSmallIntegerField);
        # without it an oversized value raises DataError at INSERT and returns 500 (#1919).
        if (
            not isinstance(raw_version, int)
            or isinstance(raw_version, bool)
            or not 1 <= raw_version <= 32767
        ):
            return Response(
                {"detail": "state_version must be an integer between 1 and 32767."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        board_id = board.id
        user_id = request.user.id
        try:
            with transaction.atomic():
                # Board row first (#1602), for the same reason as star().
                lock_board_row_or_404(board, no_key=True)
                saved = SavedFilter.objects.create(
                    user=request.user,
                    board=board,
                    name=name,
                    state_json=state_json,
                    state_version=raw_version,
                )
                filter_id = saved.id
                # Broadcast only the filter ID so other members know a new filter exists
                # without receiving the state_json contents (which are that user's personal
                # configuration and should not be pushed to all co-members on the board).
                # The creating user receives the full payload via the HTTP response below.
                _broadcast.record_board_event(
                    board_id, _broadcast.EVT_SAVED_FILTER_CREATED,
                    {"filter_id": filter_id, "user_id": user_id},
                    actor_id=user_id,
                )
        except IntegrityError:
            # unique_together violation — a filter with this name already exists.
            return Response(
                {"detail": "A saved filter with this name already exists on this board."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        serialized = SavedFilterSerializer(saved).data
        return Response(serialized, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["delete"], url_path=r"saved-filters/(?P<filter_pk>[0-9]+)")
    def saved_filter_delete(self, request, pk=None, filter_pk=None):
        """Delete a single saved filter preset owned by the requesting user.

        The queryset is scoped to request.user — attempting to delete another
        user's saved filter returns 404, not 403, to avoid confirming existence.
        """
        board, _ = get_board_for_user(pk, request.user)
        try:
            saved = SavedFilter.objects.get(pk=filter_pk, user=request.user, board=board)
        except SavedFilter.DoesNotExist:
            return Response(status=status.HTTP_404_NOT_FOUND)
        board_id = board.id
        filter_id = saved.id
        user_id = request.user.id
        with transaction.atomic():
            saved.delete()
            _broadcast.record_board_event(
                board_id, _broadcast.EVT_SAVED_FILTER_DELETED,
                {"filter_id": filter_id, "user_id": user_id},
                actor_id=user_id,
            )
        return Response(status=status.HTTP_204_NO_CONTENT)

    @extend_schema(
        methods=["GET"],
        summary="Get your own swimlane order on this board",
        description=(
            "My view (#2705): the caller's own lane order, any board role. `view` is null when the caller has "
            "none; that is a 200, not a 404."
        ),
        responses={200: LaneViewStateSerializer},
    )
    @extend_schema(
        methods=["PUT"],
        summary="Save your own swimlane order on this board",
        description=(
            "Replaces the caller's own My view, any board role; 200 on create too. Nobody else's order changes, "
            "nothing is broadcast and no event is recorded. Lane ids that are not on this board are dropped. "
            "A sort field that does not exist here, or that the caller may not read, is one 400. A view that is "
            "inactive and holds neither a sort nor lanes is deleted."
        ),
        request=LaneViewWriteSerializer,
        responses={200: LaneViewStateSerializer},
    )
    @extend_schema(
        methods=["DELETE"],
        summary="Delete your own swimlane order on this board",
        description="Deletes the caller's own My view. 204 also when there is none.",
        request=None,
        responses={204: None},
    )
    @action(detail=True, methods=["get", "put", "delete"], url_path="lane-view")
    def lane_view(self, request, pk=None):
        """The requesting user's own lane order. Every query is keyed on request.user."""
        board, role = get_board_for_user(pk, request.user, slim=True)
        # HEAD answers like GET.
        if request.method in ("GET", "HEAD"):
            return Response(LaneViewStateSerializer(_lane_view.state(board, request.user, role)).data)
        if request.method == "PUT":
            body = LaneViewWriteSerializer(data=require_json_object(request))
            body.is_valid(raise_exception=True)
            data = body.validated_data
        with transaction.atomic():
            # Board row first (#1602), for the same reason as star(). It also
            # queues two saves by one user, so the second updates the first's row.
            lock_board_row_or_404(board, no_key=True)
            if request.method == "DELETE":
                _lane_view.clear_own_view(board, request.user)
                return Response(status=status.HTTP_204_NO_CONTENT)
            _lane_view.save_own_view(board, request.user, role, data)
        return Response(LaneViewStateSerializer(_lane_view.state(board, request.user, role)).data)

    @extend_schema(
        summary="Mark new swimlanes or the board order as seen in your own view",
        description=(
            "Updates the caller's own My view, any board role. 204, also when the caller has none. "
            "Send `lanes`, `board_order` or both."
        ),
        request=LaneViewSeenSerializer,
        responses={204: None},
    )
    @action(detail=True, methods=["post"], url_path="lane-view/seen")
    def lane_view_seen(self, request, pk=None):
        board, _ = get_board_for_user(pk, request.user, slim=True)
        body = LaneViewSeenSerializer(data=require_json_object(request))
        body.is_valid(raise_exception=True)
        with transaction.atomic():
            lock_board_row_or_404(board, no_key=True)
            _lane_view.mark_seen(board, request.user, **body.validated_data)
        return Response(status=status.HTTP_204_NO_CONTENT)

    @extend_schema(
        summary="Summarize how the board's swimlanes are ordered",
        description=(
            "Who last changed the board order and when, and how many members use their own lane order. Counts "
            "only: it never says which members. Board admins and site admins; other members get 403."
        ),
        responses={200: LaneOrderSummarySerializer},
    )
    @action(detail=True, methods=["get"], url_path="lane-order-summary")
    def lane_order_summary(self, request, pk=None):
        board, role = get_board_for_user(pk, request.user, slim=True)
        if role not in (BoardMembership.Role.ADMIN, SITE_ADMIN):
            raise PermissionDenied
        return Response(LaneOrderSummarySerializer(_lane_view.summary(board, request.user, role)).data)

    @extend_schema(
        summary="Add a member to the board, or update an existing member's role",
        description=(
            "Creates a new BoardMembership (201) if `user_id` is not yet a board member, "
            "or updates their role/moderator flag on an existing membership (200). "
            "When `role` is omitted, a new membership gets `member` and an existing one keeps its current role. Admin only."
        ),
        request=inline_serializer(
            name="AddOrUpdateMember",
            fields={
                "user_id": serializers.IntegerField(),
                "role": serializers.ChoiceField(choices=BoardMembership.Role.choices, required=False),
                "is_moderator": serializers.BooleanField(
                    required=False, allow_null=True,
                    help_text="Grant/revoke the moderator entitlement. Only valid for member/admin roles.",
                ),
            },
        ),
        responses={
            200: BoardMembershipSerializer,
            201: BoardMembershipSerializer,
            400: OpenApiResponse(
                description=(
                    "`role` is not a string within the allowed role set, moderator entitlement was requested "
                    "for a collaborator or viewer role, the change would give the board owner a role "
                    "below `admin`, or would store a role below `admin` for a user who is an admin "
                    "through the board's group (these two carry `code`). Nothing is written."
                ),
                response=inline_serializer(
                    name="AddMemberBadRequest",
                    fields={
                        "detail": serializers.CharField(),
                        "code": serializers.CharField(
                            required=False,
                            help_text=(
                                "Present only on a refused owner demotion or group-admin demotion. "
                                + _BOARD_OWNER_REFUSED_CODE_HELP
                                + " `group_admin_role_floor`: the user is a board admin through the board's group."
                            ),
                        ),
                    },
                ),
            ),
            403: OpenApiResponse(
                description="Requester is not a board admin, or attempted to modify a site admin's membership.",
                response=inline_serializer(name="AddMemberPermissionDenied", fields={"detail": serializers.CharField()}),
            ),
        },
    )
    @action(detail=True, methods=["post"])
    def members(self, request, pk=None):
        """Add or update a member's role on the board (admin only)."""
        board, role = get_board_for_user(pk, request.user)
        if role not in (BoardMembership.Role.ADMIN, SITE_ADMIN):
            raise PermissionDenied
        body = require_json_object(request)
        user_id = body.get("user_id")
        if user_id is not None:
            # Missing user_id keeps its existing 404; a present but non-integer
            # one must be a 400, not a ValueError out of the pk lookup (#1669).
            user_id = coerce_int_id(user_id, "user_id")
        # An omitted role means "leave the role alone" on an existing
        # membership and "member" on a new one; resolved after the lookup below.
        role_supplied = "role" in body
        member_role = body.get("role", BoardMembership.Role.MEMBER)
        # Validate at the boundary: only stored membership roles are accepted,
        # and only as strings (an unhashable value must not reach the lookup).
        if not isinstance(member_role, str) or member_role not in BoardMembership.Role.values:
            return Response(
                {"detail": f"Role must be one of: {', '.join(BoardMembership.Role.values)}."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        # An existing membership is updated whatever the user's status (member
        # lists include inactive users). A new membership needs an active user,
        # and an unknown id and an inactive id get the same 404.
        existing = (
            BoardMembership.objects.filter(board=board, user_id=user_id)
            .select_related("user")
            .first()
        )
        if existing is not None:
            target_user = existing.user
        else:
            target_user = User.objects.filter(pk=user_id, is_active=True).first()
            if target_user is None:
                raise NotFound
        # Site-admin protection keys on the caller's own site-admin status,
        # matching groups/views.py's update_member. It applies only to a
        # membership that already exists: a target with no membership here is
        # answered as any other active user would be, whatever their site
        # role (#1706).
        if (
            existing is not None
            and target_user.is_site_admin
            and not request.user.is_site_admin
        ):
            raise PermissionDenied("Cannot modify a site admin's board membership.")
        if not role_supplied and existing is not None:
            # Keep the stored role so a request that only touches the
            # moderator flag cannot change what the member can do.
            member_role = existing.role
        # The owner's row may not be written below admin (#1828). A request
        # that names no role on an existing row keeps the stored role, so it
        # is not a demotion and passes. The board endpoints never write
        # ``Board.owner``, but ``AdminUserDeactivateView._apply_transfers`` (#1741)
        # rewrites ``owner_id`` on a REST deactivation (and a superuser can in the
        # Django admin), so this pre-lock read, like the unlocked one in
        # ``remove_member``, can go stale. That race is accepted: ownership itself
        # grants admin, so the harm is limited to the roster (worst case: the
        # former owner's demotion or removal is not refused).
        if (
            target_user.pk == board.owner_id
            and member_role != BoardMembership.Role.ADMIN
            and (role_supplied or existing is None)
        ):
            return _board_owner_refusal()
        # Same shape as the owner guard above: a stored role below ``admin`` is
        # refused for a user whose group membership already makes them admin.
        # A request that leaves the stored role as it is (no role, or the same
        # one) is not a change, so a row stored before this rule can still have
        # its other fields edited, be raised, or be removed.
        # A site-admin target seen by a caller who is not one keeps the #1706
        # floor below instead (silent, so the answer matches any other user's).
        if (
            member_role != BoardMembership.Role.ADMIN
            and (existing is None or member_role != existing.role)
            and not (target_user.is_site_admin and not request.user.is_site_admin)
            and group_derived_board_role(target_user, board) == BoardMembership.Role.ADMIN
        ):
            return _group_admin_floor_refusal()
        # None means "not provided". Multipart forms send "false"/"true" as
        # strings. Anything unparseable is a 400, never a grant (#3421).
        is_moderator = optional_bool(body, "is_moderator")
        if is_moderator and member_role in (
            BoardMembership.Role.COLLABORATOR,
            BoardMembership.Role.VIEWER,
        ):
            return Response(
                {"detail": "Moderator entitlement can only be granted to members or admins."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        # A direct row outranks a group-inherited role, so adding a site admin
        # who has none must not lower what they can already do on this board.
        # The stored role is the higher of the requested and the current
        # effective one; the response is otherwise the ordinary add (#1706).
        if (
            existing is None
            and target_user.is_site_admin
            and not request.user.is_site_admin
        ):
            current = get_board_role(target_user, board)
            if current == SITE_ADMIN:
                # All-content access is not a board role and can be revoked
                # later, so the stored role keeps the one the group gives.
                current = group_derived_board_role(target_user, board)
            order = [
                BoardMembership.Role.VIEWER,
                BoardMembership.Role.COLLABORATOR,
                BoardMembership.Role.MEMBER,
                BoardMembership.Role.ADMIN,
            ]
            if current in order and order.index(current) > order.index(member_role):
                member_role = current
        defaults = {"role": member_role}
        if is_moderator is not None:
            defaults["is_moderator"] = is_moderator
        with transaction.atomic():
            # Board row first (#1602): serializes with remove_member and a
            # board delete. Without it, a role update queued behind a board
            # delete fell back to an INSERT whose board FK failed at COMMIT.
            lock_board_row_or_404(board, no_key=True)
            # The caller, judged again on fresh rows now that the lock is held
            # (Rule 35): the change this request waited for may have removed or
            # demoted them. ``actor`` and ``actor_role`` replace what was read
            # before the lock from here on.
            actor, actor_role = require_board_admin_reread(request.user, board)
            if target_user.is_site_admin and request.user.is_site_admin and not actor.is_site_admin:
                # The checks above let a site admin through; this caller is no
                # longer one.
                raise PermissionDenied("Cannot modify a site admin's board membership.")
            membership, created = BoardMembership.objects.get_or_create(
                board=board, user=target_user, defaults=defaults
            )
            if created and (
                member_role != BoardMembership.Role.ADMIN
                and existing is not None
                and not (target_user.is_site_admin and not actor.is_site_admin)
                and group_derived_board_role(target_user, board) == BoardMembership.Role.ADMIN
            ):
                # The row seen before the lock was removed while this request
                # waited, so the pre-lock floor was skipped as "no change".
                # Undo the insert and refuse.
                transaction.set_rollback(True)
                return _group_admin_floor_refusal()
            if not created:
                # `existing` was read before the board lock, so a row created
                # while this request waited is judged here, on the locked row:
                # the refusal for a site admin's membership, and the role
                # floor, must hold on this path too (#1706).
                if target_user.is_site_admin and not actor.is_site_admin:
                    raise PermissionDenied("Cannot modify a site admin's board membership.")
                # A row created while this request waited keeps its stored role
                # when the request did not name one.
                previous_role = membership.role
                # The floor above, applied to a row that appeared while this
                # request waited. Nothing has been written yet.
                if (
                    role_supplied
                    and member_role != BoardMembership.Role.ADMIN
                    and member_role != previous_role
                    and group_derived_board_role(target_user, board) == BoardMembership.Role.ADMIN
                ):
                    return _group_admin_floor_refusal()
                if role_supplied:
                    membership.role = member_role
                elif is_moderator and membership.role in (
                    BoardMembership.Role.COLLABORATOR,
                    BoardMembership.Role.VIEWER,
                ):
                    # Same refusal as the pre-lock check, applied to the row
                    # that appeared meanwhile. Nothing has been written yet,
                    # so returning here leaves no partial change.
                    return Response(
                        {"detail": "Moderator entitlement can only be granted to members or admins."},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                if is_moderator is not None:
                    membership.is_moderator = is_moderator
                elif previous_role in (
                    BoardMembership.Role.COLLABORATOR,
                    BoardMembership.Role.VIEWER,
                ) and membership.role in (
                    BoardMembership.Role.MEMBER,
                    BoardMembership.Role.ADMIN,
                ):
                    # Promotion out of a role that cannot moderate: a flag stored
                    # on that row (Django admin or shell; ignored while the role
                    # could not use it, #1944) must not come back to life here,
                    # where the Members checkbox never showed it to an admin.
                    # An explicit is_moderator in the request still wins above.
                    membership.is_moderator = False
                # Clear moderator flag when demoting to collaborator/viewer
                if membership.role in (BoardMembership.Role.COLLABORATOR, BoardMembership.Role.VIEWER):
                    membership.is_moderator = False
                membership.save()
            # A board admin moved to a lower role stops holding a share link
            # they enabled, unless still an admin another way (#1865). A
            # create is checked the same way.
            from ..services.share_links import revoke_lapsed_share_links
            revoke_lapsed_share_links(enabler=target_user, board_ids=[board.pk])
            # Assign user directly so BoardMembershipSerializer does not issue a
            # separate query to load the FK — target_user is already in scope.
            membership.user = target_user
            # Thread the resolved role and board into the serializer context
            # so to_representation does not re-issue ``get_board_role`` to
            # decide whether to strip ``is_moderator`` (#992) — the action
            # resolved the role under the lock above.
            membership_data = BoardMembershipSerializer(
                membership,
                context={"role": actor_role, "board": board, "request": request},
            ).data
            # The role in effect, as the member list shows it: a row below admin
            # stays as stored, and does not limit an admin of the board's groups.
            if board.group_id and membership.role != BoardMembership.Role.ADMIN:
                membership_data["role"] = explicit_board_role(
                    membership.role, group_derived_board_role(target_user, board)
                ) or membership.role
            # A caller who is not a site admin gets no site-admin flag in the
            # response or the stored event payload, so a site-admin target and
            # an ordinary one produce the same shape (#1706). The flag is read
            # from the user, so it is dropped here rather than by role alone.
            if not actor.is_site_admin:
                membership_data = {
                    k: v for k, v in membership_data.items() if k != "is_site_admin"
                }
            board_id = board.id
            ws_event = _broadcast.EVT_MEMBER_ADDED if created else _broadcast.EVT_MEMBER_UPDATED
            # The stored payload still carries is_moderator; the feed strips it per
            # reader role on read, exactly as the consumer does per subscriber (#978).
            _broadcast.record_board_event(board_id, ws_event, membership_data, actor_id=request.user.id)
            # Notify the invited user when they are newly added (not on role updates).
            # Skipped if they added themselves or have opted out of board invite notifications.
            if created and target_user != request.user and target_user.notif_board_invite:
                # Routed through create_notifications like every other event, so
                # the post_notification_created extension point has no
                # board-invite hole. OSS ships no email for this action_type;
                # an enterprise delivery backend may still want it.
                create_notifications([
                    Notification(
                        recipient=target_user,
                        actor=request.user,
                        action_type=Notification.ActionType.BOARD_INVITE,
                        verb=f"{request.user.username} added you to \"{board.name}\"",
                        board=board,
                    )
                ], context={"role": membership.role})
        # 201 for a new membership, 200 for a role update on an existing one.
        return Response(membership_data, status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)

    @extend_schema(
        responses={
            204: None,
            400: OpenApiResponse(
                description="The target is the board owner, whose membership cannot be removed. Nothing is written.",
                response=inline_serializer(
                    name="BoardMemberRemoveRefused",
                    fields={
                        "detail": serializers.CharField(),
                        "code": serializers.CharField(help_text=_BOARD_OWNER_REFUSED_CODE_HELP),
                    },
                ),
            ),
        },
    )
    @action(detail=True, methods=["delete"], url_path=r"members/(?P<user_id>[0-9]+)")
    def remove_member(self, request, pk=None, user_id=None):
        """Remove a member from the board (admin only)."""
        board, role = get_board_for_user(pk, request.user)
        if role not in (BoardMembership.Role.ADMIN, SITE_ADMIN):
            raise PermissionDenied
        # Beyond the 64-bit range no row can exist: same 404, not a DB overflow.
        if int(user_id) > 2**63 - 1:
            raise NotFound
        # Resolve through the membership row: an unknown id, an inactive user
        # and an active user with no membership all get the same 404. An
        # inactive user who has a membership can still be removed.
        membership = (
            BoardMembership.objects.filter(board=board, user_id=user_id)
            .select_related("user")
            .first()
        )
        if membership is None:
            raise NotFound
        # See the same check in `members()` above for why this uses
        # request.user.is_site_admin rather than the resolved `role`, and why
        # it follows the membership lookup (#1706).
        if membership.user.is_site_admin and not request.user.is_site_admin:
            raise PermissionDenied("Cannot remove a site admin from a board.")
        # The owner keeps admin through ``Board.owner`` whatever happens to this
        # row, so removing it only hid them from the roster (#1828). Refused for
        # every caller, site admins included, as groups refuse it; the owner
        # leaves by deleting the board.
        if membership.user_id == board.owner_id:
            return _board_owner_refusal()
        target_user = membership.user
        board_id = board.id
        removed_user_id = target_user.id
        with transaction.atomic():
            # Board row first (#1602): queues with a concurrent role update
            # (members) and a board delete, and answers 404 once the board is
            # gone instead of persisting an event row for it.
            lock_board_row_or_404(board, no_key=True)
            # The caller, judged again under the lock, as in ``members`` (Rule 35).
            actor, _role = require_board_admin_reread(request.user, board)
            if target_user.is_site_admin and not actor.is_site_admin:
                raise PermissionDenied("Cannot remove a site admin from a board.")
            BoardMembership.objects.filter(board=board, user=target_user).delete()
            # Off every lane team on this board too (#2211). The swimlane
            # payloads are not re-broadcast: the Edit Swimlane modal filters
            # a removed member out on read, and the next read agrees.
            from ..services.swimlane_team import remove_from_board_teams
            remove_from_board_teams(board_id, removed_user_id)
            _broadcast.record_board_event(board_id, _broadcast.EVT_MEMBER_REMOVED, {"user_id": removed_user_id}, actor_id=request.user.id)
            # A removed admin stops holding a share link they enabled, unless
            # still an admin another way (#1865).
            from ..services.share_links import revoke_lapsed_share_links
            revoke_lapsed_share_links(enabler=target_user, board_ids=[board_id])
        return Response(status=status.HTTP_204_NO_CONTENT)
