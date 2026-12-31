"""CardQueryViewSet — read-only, paginated, filterable cross-board card query (#1112).

`GET /api/v1/boards/{board_id}/cards/` returns a bare array of at most 200
rows per request; since #1724 it reports the total in X-Total-Count /
X-Truncated and offset-pages with limit/offset, but it is single-board, has a
fixed filter set, and offset paging can skip or repeat rows under concurrent
writes. `GET /api/v1/boards/{board_id}/full/` returns every active card in one
unpaginated response. Neither answers "what changed since I last synced"
across boards. This module adds the cursor-paginated `GET /api/v1/cards/`
alongside them, leaving both response shapes unchanged, to serve large-board
table/list views and incremental sync.

Deliberately kept out of cards.py: a concurrent MR (#1106) is editing
CardViewSet.update()/CardSerializer in that file, so this endpoint lives in its
own module and only imports from cards.py/serializers.py rather than touching
either.
"""

import datetime

import django_filters
from django.db.models import F, Q
from rest_framework import mixins, serializers, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.permissions import IsAuthenticated
from rest_framework.throttling import UserRateThrottle

from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import (
    OpenApiParameter, OpenApiResponse, extend_schema, extend_schema_view, inline_serializer,
)

from accounts.permissions import TokenHasScope
from accounts.serializers import BoardUserSerializer
from visiban.permissions import (
    MustNotHavePendingPasswordChange,
    MustNotHavePendingUsernameChange,
)
from visiban.exceptions import INVALID_QUERY_PARAM_SCHEMA
from visiban.filters import CodedDjangoFilterBackend
from visiban.pagination import CardQueryCursorPagination
from visiban.request_shape import query_text

from ..models import Card
from ..serializers import (
    CardDimensionPlanSerializer, CustomFieldValueSerializer, MyCardRowSerializer, MyDimensionPlanRowSerializer, _my_cards_queryset, DimensionStateSerializer, ExternalRefSerializer,
    LabelSerializer, ParkedCustomFieldValueListSerializer, ParkedDimensionPlanListSerializer,
    ParkedDimensionStateListSerializer, ParkedLabelListSerializer, _blocker_count,
    _attachment_count, _reference_count, _is_blocked, _card_checklist_items, _card_queryset, _row_is_stale,
    _checklist_open_assignee_ids, _checklist_open_due_dates, _column_entered_at,
    _last_moved_at, _last_move_is_creation, _entry_override,
)
from ..services.owned_dimension_plans import owned_open_checks
from ._helpers import BoundedDateTimeFilter, BoundedIdFilter, get_accessible_boards_queryset


# ---------------------------------------------------------------------------
# Serializer
# ---------------------------------------------------------------------------

class CardQuerySerializer(serializers.ModelSerializer):
    """Read-only card representation for the cross-board query endpoint.

    Deliberately NOT a reuse of boards.serializers.CardSerializer. That
    serializer's __init__ rescopes its write-only label_ids/assignee_id fields
    to a single context["board"], and BoardFullSerializer/CardViewSet
    precompute member_ids/assignable_ids/board_labels_qs once per *board* to
    keep query count flat — neither trick has an equivalent when a single page
    mixes cards from many boards, and reusing CardSerializer unchanged would
    either silently mis-scope those write fields or reintroduce an N+1 (one
    lookup per distinct board on the page). This endpoint has no write path,
    so it needs none of that: a plain serializer with no board context.

    Field set mirrors CardSerializer's authenticated fields (not the reduced
    set PublicCardSerializer exposes to anonymous share-link viewers) plus
    `board`, which single-board endpoints omit because the URL already scopes
    to one board — a cross-board list must say which board each row is on.

    Viewer-role PII: CardSerializer has no role-conditional fields, and
    BoardFullSerializer.get_cards() renders it identically for every role —
    the only role-gated serializers in this codebase are the swimlane ones
    (SwimlaneSerializer vs SwimlaneAdminSerializer), which are not embedded
    here. Matching that: this serializer's output is also role-invariant.
    assignee/created_by go through BoardUserSerializer, same as everywhere
    else, which already excludes notification prefs, email, and
    can_access_all_content for every role.
    """

    # ParkedLabelListSerializer (#1223, same pattern as custom_field_values
    # below, #1212) reads the to_attr list _card_queryset() parks the labels
    # on; a plain LabelSerializer(many=True) would call .all() on the M2M
    # manager, miss that list, and query once per card.
    labels = ParkedLabelListSerializer(child=LabelSerializer(), read_only=True)
    # allow_null=True (#1172): Card.assignee is nullable (unassigned cards are
    # the common case) — without it drf-spectacular documents this field as
    # always an object, which is wrong for every unassigned card in the response.
    # Same gap as CardSerializer.assignee (#1108).
    assignee = BoardUserSerializer(read_only=True, allow_null=True)
    # allow_null=True (#1172): created_by is a SET_NULL FK — the creating user
    # can be deleted, and rows predating the ownership migration carry it null
    # outright. Same declared-nested-field gap CardSerializer.created_by had
    # before #1138.
    created_by = BoardUserSerializer(read_only=True, allow_null=True)
    # Read-only here, unlike on CardSerializer: this endpoint has no write path
    # at all, so there is nothing to validate a submitted value against. Present
    # rather than omitted because CardQuerySerializerFieldParityTests requires
    # this field set to stay in step with CardSerializer's readable fields —
    # values carry no exposure a reader of the card does not already have, and
    # _card_queryset() already prefetches them, so this costs no extra query.
    # The Parked* list serializer reads the to_attr list _card_queryset()
    # parks the rows on (#1212); a plain many=True would call .all() on the
    # manager, miss that list, and query once per card.
    custom_field_values = ParkedCustomFieldValueListSerializer(
        child=CustomFieldValueSerializer(), read_only=True,
    )
    # Per-dimension plans (#1922), same shape as CardSerializer's. Read-only
    # there too (written through the dimension-plans action). A plan carries
    # nothing a reader of the card cannot already see on /full/, and
    # _card_queryset() already parks the prefetch, so no extra query.
    dimension_plans = ParkedDimensionPlanListSerializer(
        child=CardDimensionPlanSerializer(read_only=True), read_only=True,
    )
    # #2651, same shape as CardSerializer's; reads the parked value prefetch.
    dimension_states = ParkedDimensionStateListSerializer(
        child=DimensionStateSerializer(), read_only=True,
    )
    last_moved_at = serializers.SerializerMethodField()
    last_move_is_creation = serializers.SerializerMethodField()
    column_entered_at = serializers.SerializerMethodField()
    attachment_count = serializers.SerializerMethodField()
    reference_count = serializers.SerializerMethodField()
    checklist_total = serializers.SerializerMethodField()
    checklist_done = serializers.SerializerMethodField()
    # Parity with CardSerializer (#445, R3a).
    checklist_open_due_dates = serializers.SerializerMethodField()
    checklist_open_assignee_ids = serializers.SerializerMethodField()
    is_stale = serializers.SerializerMethodField()
    blocker_count = serializers.SerializerMethodField()
    is_blocked = serializers.SerializerMethodField()
    # Entry-requirements override of the current visit (#2656), as on
    # CardSerializer; _card_queryset() annotates it, so no extra query.
    entry_override_at = serializers.SerializerMethodField()
    entry_override_reason = serializers.SerializerMethodField()
    # MR/PR link (#352). Read-only here for the same reason as
    # custom_field_values above; _card_queryset() select_related()s it.
    external_ref = ExternalRefSerializer(read_only=True, allow_null=True)

    class Meta:
        model = Card
        fields = [
            "id", "uid", "board", "column", "swimlane", "title", "description",
            "priority", "assignee", "assigned_by", "labels", "due_date", "weight", "position",
            "created_by", "created_at", "updated_at", "last_moved_at",
            "last_move_is_creation", "column_entered_at", "attachment_count", "reference_count", "checklist_total", "checklist_done",
            "checklist_open_due_dates", "checklist_open_assignee_ids",
            "is_stale", "archived_at", "version", "custom_field_values",
            "dimension_plans", "dimension_states", "blocker_count", "external_ref",
            # Manual blocked state (#1149), as on CardSerializer.
            "is_blocked", "blocked_at", "blocked_reason",
            # The block's "Waiting until" date (#1842), as on CardSerializer.
            "blocked_until",
            # Sub-column index in a gated stage (#1102), as on CardSerializer.
            "gates_passed",
            # Entry-requirements override (#2656), as on CardSerializer.
            "entry_override_at", "entry_override_reason",
            # Next action (#2893), as on CardSerializer.
            "next_action",
        ]
        read_only_fields = fields

    def get_entry_override_at(self, obj) -> datetime.datetime | None:
        return _entry_override(obj)[0]

    def get_entry_override_reason(self, obj) -> str:
        return _entry_override(obj)[1]

    def get_last_moved_at(self, obj) -> datetime.datetime | None:
        # Use .all() not .first() — .first() bypasses the prefetch cache and
        # issues a new query with ORDER BY + LIMIT 1 for every card.
        # Return type is annotated (#1120, same pattern as CardSerializer's
        # #1108 fix): a never-moved card returns None, and without the hint
        # drf-spectacular defaulted this to a non-nullable "string" here too
        # — this serializer duplicates CardSerializer's method fields (see
        # the class docstring) but was added after #1108 and didn't inherit
        # its type hints.
        # The _card_* accessors read the lists _card_queryset() parks with
        # to_attr (#1212) — obj.<relation>.all() would miss them.
        return _last_moved_at(obj)

    def get_last_move_is_creation(self, obj) -> bool:
        # Present because CardQuerySerializerFieldParityTests requires this
        # field set to stay in step with CardSerializer's readable fields.
        # Reads the last-move annotations _card_queryset() adds — no query.
        return _last_move_is_creation(obj)

    def get_column_entered_at(self, obj) -> datetime.datetime | None:
        # Same parity reason; reads the annotation _card_queryset() adds (#459).
        return _column_entered_at(obj)

    def get_attachment_count(self, obj) -> int:
        return _attachment_count(obj)

    def get_reference_count(self, obj) -> int:
        return _reference_count(obj)

    def get_checklist_total(self, obj) -> int:
        return len(_card_checklist_items(obj))

    def get_checklist_done(self, obj) -> int:
        return sum(1 for item in _card_checklist_items(obj) if item.is_checked)

    def get_checklist_open_due_dates(self, obj) -> list[str]:
        return _checklist_open_due_dates(obj)

    def get_checklist_open_assignee_ids(self, obj) -> list[int]:
        return _checklist_open_assignee_ids(obj)

    def get_blocker_count(self, obj) -> int:
        # Present because CardQuerySerializerFieldParityTests requires this
        # field set to stay in step with CardSerializer's readable fields.
        # _card_queryset() prefetches active_blockers, so this costs no query;
        # the scalar discloses nothing a reader of the card does not already
        # have, since relations are same-board only (#449).
        return _blocker_count(obj)

    def get_is_blocked(self, obj) -> bool:
        # Same helper as CardSerializer (#1149), so the two cannot disagree.
        return _is_blocked(obj)

    def get_is_stale(self, obj) -> bool:
        # Per row, no StaleRule (#2913): a cross-board page mixes boards, so
        # each row is judged against its own board and column threshold.
        # obj.board and obj.column are select_related and the clock inputs
        # (#459 column entry, last move, planned clock) are annotated by
        # _card_queryset(), so this costs Python time, not queries. card_query
        # has no stale filter, only this output (AC-4 c).
        return _row_is_stale(obj)


#: Rows ``GET /cards/mine/`` returns at most (#3138). Fixed, with no query
#: parameter to raise it: the Home list shows five and expands to this, and
#: ``count`` says how many there are in all.
MY_CARDS_LIMIT = 50


# ---------------------------------------------------------------------------
# Throttle
# ---------------------------------------------------------------------------

class CardQueryRateThrottle(UserRateThrottle):
    """Tighter per-user rate limit for the cross-board card query endpoint.

    Every other card read is scoped to one board; this is the first endpoint
    that can return a member's entire accessible-card corpus (every board
    they belong to) via ?search=/paging, so it gets its own scope rather than
    the generic 5000/hour default — same rationale as UserSearchRateThrottle
    (accounts/views.py) and ShareLinkThrottle (boards/views/share.py).
    """

    scope = "card_query"


# ---------------------------------------------------------------------------
# Filter
# ---------------------------------------------------------------------------

class CardQueryFilter(django_filters.FilterSet):
    """django-filters FilterSet for the cross-board card query endpoint.

    Mirrors boards.views.cards.CardFilter's field shapes (assignee/priority/
    due_before/due_after) for consistency between the two filterable card
    surfaces, plus board/swimlane/column/label/updated_since/include_archived
    which CardFilter does not need (it is already scoped to one board by the
    URL and has no incremental-sync use case).
    """

    # BoundedIdFilter, not a bare NumberFilter (#1120) — see its docstring in
    # ._helpers: an out-of-64-bit-range id value (e.g. ?column=1.03e34)
    # crashes with an uncaught OverflowError otherwise.
    # help_text is the parameter description drf-spectacular publishes (#1887);
    # keep it in step with the query parameter table in docs/api/card-query.md.
    board = BoundedIdFilter(field_name="board_id", help_text="Restrict to one board (board ID).")
    swimlane = BoundedIdFilter(field_name="swimlane_id", help_text="Filter by swimlane ID.")
    column = BoundedIdFilter(field_name="column_id", help_text="Filter by column ID.")
    assignee = BoundedIdFilter(field_name="assignee_id", help_text="Filter by assignee user ID.")
    label = BoundedIdFilter(field_name="labels__id", help_text="Filter by label ID.")
    priority = django_filters.CharFilter(
        field_name="priority", lookup_expr="exact",
        help_text="Filter by priority (`low`, `medium`, `high`, `urgent`).",
    )
    due_before = django_filters.DateFilter(
        field_name="due_date", lookup_expr="lte",
        help_text="Cards with a due date on or before this date (`YYYY-MM-DD`).",
    )
    due_after = django_filters.DateFilter(
        field_name="due_date", lookup_expr="gte",
        help_text="Cards with a due date on or after this date (`YYYY-MM-DD`).",
    )
    # BoundedDateTimeFilter (#1120): an out-of-range UTC offset otherwise 500s on Postgres.
    updated_since = BoundedDateTimeFilter(
        field_name="updated_at", lookup_expr="gte",
        help_text=(
            "Cards updated at or after this ISO 8601 timestamp (the incremental-sync "
            "filter). A UTC offset of 16 hours or more is a 400."
        ),
    )

    # include_archived is intentionally NOT a FilterSet field: django-filter's
    # method= filters only run when the query param is present, so they can't
    # express "excluded by default, included on request" — the exclusion has
    # to apply even when the param is absent. See CardQueryViewSet.get_queryset().

    class Meta:
        model = Card
        fields = ["board", "swimlane", "column", "assignee", "label", "priority"]


# ---------------------------------------------------------------------------
# ViewSet
# ---------------------------------------------------------------------------

@extend_schema_view(
    list=extend_schema(
        # The two parameters get_queryset() parses by hand (#1887). The
        # CardQueryFilter ones come from the filter backend, and cursor,
        # page_size and ordering from CardQueryCursorPagination.
        parameters=[
            OpenApiParameter(
                name="include_archived",
                type=OpenApiTypes.BOOL,
                location=OpenApiParameter.QUERY,
                required=False,
                description=(
                    "`true` (case-insensitive) includes archived cards. Omitted, "
                    "`false` or any other value excludes them (the default)."
                ),
            ),
            OpenApiParameter(
                name="search",
                type=OpenApiTypes.STR,
                location=OpenApiParameter.QUERY,
                required=False,
                description="Filter by title and description (partial, case-insensitive).",
            ),
        ],
        responses={
            200: CardQuerySerializer(many=True),
            400: OpenApiResponse(
                description=(
                    "A malformed `cursor`, a `search` containing a NUL (0x00) character, "
                    "or a filter value that fails its type check "
                    '(`{"detail": ..., "code": "invalid_query_param"}`; a filter error also '
                    "keeps its field-keyed entry, e.g. `updated_since`)."
                ),
                response=INVALID_QUERY_PARAM_SCHEMA,
            ),
        },
    ),
)
class CardQueryViewSet(mixins.ListModelMixin, viewsets.GenericViewSet):
    """GET /api/v1/cards/ — paginated, filterable, cross-board card query.

    Read-only by design (list only — no retrieve/create/update/delete): this
    endpoint exists for table/list views and incremental sync, not for card
    mutation, which stays on /boards/{board_id}/cards/{id}/.

    Access scoping reuses get_accessible_boards_queryset() — the same
    owner/membership/group-ancestry/site-admin rule BoardViewSet.get_queryset()
    uses for the board list. It evaluates that queryset's ids once per request
    and filters cards with `board_id__in=<that list>` (a list, not a subquery,
    for planning cost; see get_queryset(), #1805). This performs the
    equivalent of a per-card permission check with one board-id query rather
    than a per-card lookup: a non-member's boards
    never enter the `IN`, so their cards cannot appear regardless of what
    filters are supplied (IDOR prevention). The invariant this endpoint relies
    on is `board_id in get_accessible_boards_queryset(user)` <=>
    `get_board_role(user, board) is not None` for every board — see
    get_accessible_boards_queryset()'s own docstring for why it uses
    get_group_ids_for_board_access() (descendants only) rather than
    get_accessible_group_ids() (which also walks up to ancestors and would
    break that equivalence). There is no additional per-endpoint role floor
    beyond board access — this matches the implicit floor on
    GET /boards/{id}/cards/, which is likewise available to any role
    (including viewer) that has board access at all.
    """

    permission_classes = [
        IsAuthenticated,
        MustNotHavePendingPasswordChange,
        MustNotHavePendingUsernameChange,
        TokenHasScope,
    ]
    throttle_classes = [CardQueryRateThrottle]
    serializer_class = CardQuerySerializer
    filterset_class = CardQueryFilter
    # The filter backend only (CodedDjangoFilterBackend: DjangoFilterBackend
    # plus the #1832 ``detail``/``code`` on its 400) — the global default also includes
    # rest_framework.filters.OrderingFilter, which CardQueryCursorPagination
    # deliberately does not rely on (see its docstring): letting OrderingFilter
    # supply cursor ordering would allow any single serializer field with no
    # forced tiebreaker, breaking cursor stability on ties.
    filter_backends = [CodedDjangoFilterBackend]
    pagination_class = CardQueryCursorPagination

    def get_queryset(self):
        if getattr(self, "swagger_fake_view", False):
            # Schema generation runs with an AnonymousUser and no real request
            # (#1887). Without this guard get_accessible_boards_queryset()
            # raised, drf-spectacular could not resolve the view's model, and
            # its django-filter extension silently dropped every CardQueryFilter
            # parameter from the published schema. Never true on a request.
            return Card.objects.none()
        user = self.request.user
        # Evaluate the accessible board ids up front (one small query) and pass
        # them as a literal list. Do not hand the queryset itself to
        # ``board_id__in``. As a subquery, PostgreSQL pulls it up into the
        # card SELECT's 7-table join, and planning that join cost more than
        # running it: on the nightly-load-test fixture the planner spent about
        # 20ms per request on the Exists() form #1723 introduced (11-15ms on
        # the older DISTINCT-join form), against about 5ms for literal ids. With
        # the ids known, the planner can also walk card_board_updated_idx in
        # cursor order and stop at the page size instead of sorting every match
        # (#1805); since #3076 that choice is made on the lean id read in
        # paginate_queryset(), not on the full card read. The rule is unchanged: the same
        # get_accessible_boards_queryset() still decides which boards are in
        # the list, so the IDOR invariant in the class docstring holds. The list
        # grows with the user's accessible boards (every board for a
        # can_access_all_content user). That is one id per board, not per card.
        # The ids and the cards are now two statements instead of one, so a
        # membership revoked between them takes effect on the next request:
        # the same check-then-read window as get_board_for_user() endpoints.
        # An empty list makes Django skip the card query and return no rows.
        accessible_board_ids = list(
            get_accessible_boards_queryset(user).values_list("id", flat=True),
        )
        qs = Card.objects.filter(board_id__in=accessible_board_ids)
        # Archived cards are excluded unless ?include_archived=true — matching
        # /boards/{id}/cards/ and /full/. Applied here (not as a FilterSet
        # field) because django-filter's method= filters only run when the
        # param is present, and this exclusion must apply even when it's not.
        include_archived = self.request.query_params.get("include_archived", "").lower() == "true"
        if not include_archived:
            qs = qs.filter(archived_at__isnull=True)
        # The page's full read (paginate_queryset) re-checks this scope.
        self._page_scope = (frozenset(accessible_board_ids), include_archived)
        search = query_text(self.request, "search").strip()
        if search:
            qs = qs.filter(Q(title__ci_contains=search) | Q(description__ci_contains=search))
        # Lean on purpose: the cursor read picks the page's ids from this, and
        # only the page's cards go through _card_queryset(). See
        # paginate_queryset() for why (#3076).
        return qs

    def paginate_queryset(self, queryset):
        """Pick the page with a lean id read, then load only those cards in full (#3076).

        The full card read carries six joins and a dozen per-card subqueries.
        Run as one statement with the cursor's ``ORDER BY updated_at DESC, id
        DESC LIMIT 51``, PostgreSQL has two plans for a one-board search with a
        broad term: walk ``card_board_updated_idx`` in cursor order and stop
        after the page, or read every match through ``cards_board_id_e67672f3``,
        join and compute the subqueries for all of them, and sort. The two
        cost within 1% of each other in the planner and 2ms against 20ms on
        the nightly fixture, and which one a database gets depends on the
        sample its last ``ANALYZE`` took: the planner estimates the matches
        from the whole table's text statistics, and no statistic can tell it
        that one board matches far more often than the table does. Extended
        statistics are not used for ``ILIKE``.

        Here the plan choice is made on a read that only returns ``id`` and
        the cursor fields. Whichever plan it gets, it joins nothing and
        computes nothing per match (5-6.5ms locally), and the full read below touches only
        the page's cards by primary key. See "The card_search plan flip" in
        docs/development/nightly-load-test-card-search-history.md for the measurements.

        DRF builds the cursor links from the lean rows (``self.paginator.page``),
        so ``only()`` must keep every field ``get_ordering()`` can return.
        The full read re-checks the access scope and archived filter from
        get_queryset() on each loaded card, so a card archived or moved off
        the caller's boards between the two statements drops off the page
        rather than leaking: the same check-then-read window the board id
        list already has. The check is in Python, not in the full read's
        ``WHERE``: with ``board_id IN (...)`` there, the planner read every
        card of the board through ``cards_board_id_e67672f3`` and filtered
        for the page's ids (2-3ms) instead of 51 primary-key lookups.
        """
        # The scope comes from get_queryset(). Without it the full read below
        # could not re-check access, so refuse rather than skip the check (#1075).
        scope = getattr(self, "_page_scope", None)
        if scope is None:
            raise RuntimeError("CardQueryViewSet.paginate_queryset needs get_queryset()'s scope")
        page = super().paginate_queryset(queryset.only("id", "updated_at", "created_at"))
        if page is None:
            # pagination_class is fixed, so this never happens; never serialize
            # the lean rows if it does.
            raise RuntimeError("CardQueryViewSet requires its paginator")
        ids = [card.pk for card in page]
        if not ids:
            return []
        board_ids, include_archived = scope
        full = {
            card.pk: card
            for card in _card_queryset(Card.objects.filter(pk__in=ids))
            if card.board_id in board_ids and (include_archived or card.archived_at is None)
        }
        return [full[pk] for pk in ids if pk in full]

    @extend_schema(
        summary="List the open cards assigned to you, across every board you can open",
        operation_id="api_v1_cards_mine_list",
        # No parameters on purpose (#3138): a fixed scope (you, open cards) and
        # a fixed cap, so there is no filter surface to keep stable.
        parameters=[],
        responses=inline_serializer(
            "MyCardsPage",
            {
                "count": serializers.IntegerField(),
                "results": MyCardRowSerializer(many=True),
            },
        ),
    )
    @action(detail=False, methods=["get"], url_path="mine", pagination_class=None, filter_backends=[])
    def mine(self, request):
        """GET /api/v1/cards/mine/ — the caller's open cards across boards (#3138).

        Backs the Home "My cards" list, so an occasional member finds their
        work without opening each board. Always the caller's own cards: there
        is no assignee parameter, and any query parameter is ignored.

        Scoped by the same accessible-board id list as ``list`` (see the class
        docstring): a card assigned to the caller on a board they can no
        longer open (removed from it, or never a member) is never listed,
        whatever ``assignee_id`` says. Archived cards and cards in a done
        column are left out: a finished card is not work to find.

        Ordered by due date (soonest first, none last), then the longest in
        its column, then id, so the first rows are the ones to look at. At
        most :data:`MY_CARDS_LIMIT` rows; ``count`` is the full total.
        Builds its own lean queryset (``_my_cards_queryset``) rather than
        ``get_queryset()``, which carries the full card prefetch chain.
        """
        if getattr(self, "swagger_fake_view", False):
            return Response({"count": 0, "results": []})
        accessible_board_ids = list(
            get_accessible_boards_queryset(request.user).values_list("id", flat=True),
        )
        qs = Card.objects.filter(
            board_id__in=accessible_board_ids,
            assignee_id=request.user.pk,
            archived_at__isnull=True,
            column__is_done=False,
        )
        count = qs.count()
        rows = _my_cards_queryset(qs).order_by(
            F("due_date").asc(nulls_last=True),
            F("_column_entered_at").asc(nulls_last=True),
            "id",
        )[:MY_CARDS_LIMIT]
        return Response({
            "count": count,
            "results": MyCardRowSerializer(rows, many=True, context={"request": request}).data,
        })

    @extend_schema(
        summary="List the open checks (dimensions) you own, across every board you can open",
        operation_id="api_v1_cards_dimension_plans_mine_list",
        # No parameters on purpose, as on ``mine`` (#3138): a fixed scope and cap.
        parameters=[],
        responses=inline_serializer(
            "MyDimensionPlansPage",
            {
                "count": serializers.IntegerField(),
                "results": MyDimensionPlanRowSerializer(many=True),
            },
        ),
    )
    @action(
        detail=False, methods=["get"], url_path="dimension-plans/mine", pagination_class=None, filter_backends=[],
    )
    def dimension_plans_mine(self, request):
        """GET /api/v1/cards/dimension-plans/mine/ — the caller's open checks across boards (#3497).

        Backs Home's "My checks". Separate from ``mine``, whose rows and
        ``count`` are cards assigned to the caller: a check is often owned by
        someone other than the assignee, and one card can carry several.

        Always the caller's own checks; any query parameter is ignored. The
        access scope, the open rule, the order and the cap are in
        ``services/owned_dimension_plans.py``.
        """
        if getattr(self, "swagger_fake_view", False):
            return Response({"count": 0, "results": []})
        count, plans = owned_open_checks(request.user)
        return Response({
            "count": count,
            "results": MyDimensionPlanRowSerializer(plans, many=True, context={"request": request}).data,
        })
