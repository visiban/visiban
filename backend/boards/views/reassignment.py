"""Needs reassignment queue (#3033): list and bulk-assign flagged cards.

``GET  /api/v1/needs-reassignment/?board=&group=&page=`` lists open cards whose
assignee is no longer assignable on the card's board, across every board the
caller administers.

``POST /api/v1/needs-reassignment/assign/`` reassigns (or unassigns) up to
``MAX_BULK_CARDS`` of them, with a per-card result.

The flag is derived at read time by ``boards.services.reassignment``. Every
change from the queue page, a single row's Reassign or Unassign included, goes
through the bulk POST (a one-card list for a single row), which re-derives the
flag under a lock on each card and writes through ``update_card``, so activity,
notifications and broadcasts match the card PATCH.

Authorization is per board on the caller's **current** role from
``get_board_roles``: only ``admin`` and ``site_admin`` boards are in scope. The
``group`` filter narrows that set and never widens it, so a group admin sees
only boards where their effective board role is admin (an explicit lower row
on a subtree board removes it).
"""

from django.db import transaction
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import OpenApiParameter, extend_schema, inline_serializer
from rest_framework import serializers, status
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.models import User
from accounts.permissions import TokenHasScope
from accounts.serializers import BoardUserSerializer
from visiban.permissions import (
    MustNotHavePendingPasswordChange,
    MustNotHavePendingUsernameChange,
)
from visiban.request_shape import coerce_int_id, require_json_object

from ..models import Board, BoardMembership, Card
from ..permissions import (
    GROUP_ANCESTOR_SELECT_RELATED,
    SITE_ADMIN,
    get_board_roles,
)
from ..services import cards as card_services
from ..services.errors import CardNotFound
from ..services.reassignment import (
    ALL_READERS_UNREDACTED,
    AccessSnapshot,
    cards_needing_reassignment,
    flagged_assignees,
    flagged_card_window,
)
from ._helpers import _refetched_card_data, board_access_q

PAGE_SIZE = 50
MAX_BULK_CARDS = 100
_ADMIN_ROLES = (BoardMembership.Role.ADMIN, SITE_ADMIN)

_PERMISSIONS = [
    IsAuthenticated,
    MustNotHavePendingPasswordChange,
    MustNotHavePendingUsernameChange,
    TokenHasScope,
]


def _optional_int(request, name):
    raw = request.query_params.get(name)
    if raw in (None, ""):
        return None
    return coerce_int_id(raw, name)


def administered_boards(user, *, board_id=None, group_id=None):
    """Boards on which *user*'s current role is admin or site admin.

    Each returned board carries the caller's role as ``reader_role``, so a
    reason served to the caller can be judged for that role without a second
    role read (see ``reader_roles_for``).

    ``board_id``: a board the caller cannot access is a 404 (Rule 7, no
    existence oracle); one they can see but do not administer is a 403.
    ``group_id`` keeps only boards in that group's subtree, read from the
    ancestor chain already loaded for the role walk (no extra query). A group
    the caller cannot see simply matches nothing.

    Absent-input guard (#1075): an anonymous or missing user administers
    nothing.
    """
    if user is None or not getattr(user, "is_authenticated", False):
        return []
    qs = Board.objects.select_related(GROUP_ANCESTOR_SELECT_RELATED)
    if not user.can_access_all_content:
        qs = qs.filter(board_access_q(user))
    if board_id is not None:
        qs = qs.filter(pk=board_id)
    boards = list(qs.distinct())
    roles = get_board_roles(user, boards)
    if board_id is not None:
        if not boards or roles.get(board_id) is None:
            raise NotFound()
        if roles[board_id] not in _ADMIN_ROLES:
            raise PermissionDenied("Only board admins can see cards that need reassignment.")
    administered = [b for b in boards if roles.get(b.pk) in _ADMIN_ROLES]
    for b in administered:
        b.reader_role = roles[b.pk]
    if group_id is not None:
        from ..permissions import _group_ancestor_ids

        administered = [b for b in administered if group_id in _group_ancestor_ids(b)]
    return administered


def reader_roles_for(boards):
    """``{board_id: role}`` of the caller, from boards ``administered_boards`` returned.

    A board without ``reader_role`` maps to None, which the reason projection
    treats as an unknown reader (#1075: fail closed).
    """
    return {b.pk: getattr(b, "reader_role", None) for b in boards}


class NeedsReassignmentRowSerializer(serializers.Serializer):
    """One flagged card. Same assignee fields the card itself exposes; no email."""

    card = inline_serializer(
        "NeedsReassignmentCard", {"id": serializers.IntegerField(), "title": serializers.CharField()}
    )
    board = inline_serializer(
        "NeedsReassignmentBoard", {"id": serializers.IntegerField(), "name": serializers.CharField()}
    )
    assignee = BoardUserSerializer()
    reason = serializers.ChoiceField(choices=["no_access", "view_only"])


class NeedsReassignmentListView(APIView):
    """GET /api/v1/needs-reassignment/"""

    permission_classes = _PERMISSIONS

    @extend_schema(
        summary="List cards whose assignee is no longer assignable",
        # A collection, so not the generated *_retrieve name (#1874).
        operation_id="api_v1_needs_reassignment_list",
        parameters=[
            OpenApiParameter("board", OpenApiTypes.INT, OpenApiParameter.QUERY, required=False,
                             description="Only cards on this board (must be one the caller administers)."),
            OpenApiParameter("group", OpenApiTypes.INT, OpenApiParameter.QUERY, required=False,
                             description="Only boards in this group or its descendants."),
            OpenApiParameter("page", {"type": "integer", "minimum": 1}, OpenApiParameter.QUERY, required=False,
                             description="1-based page number; the response carries `count` and `page_size`."),
        ],
        responses=inline_serializer(
            "NeedsReassignmentPage",
            {
                "count": serializers.IntegerField(),
                "page": serializers.IntegerField(),
                "page_size": serializers.IntegerField(),
                "results": NeedsReassignmentRowSerializer(many=True),
                "boards": inline_serializer(
                    "NeedsReassignmentBoardCount",
                    {
                        "id": serializers.IntegerField(),
                        "name": serializers.CharField(),
                        "count": serializers.IntegerField(),
                    },
                    many=True,
                ),
            },
        ),
    )
    def get(self, request):
        board_id = _optional_int(request, "board")
        group_id = _optional_int(request, "group")
        page = _optional_int(request, "page") or 1
        if page < 1:
            raise ValidationError({"page": "Must be 1 or more."})

        # Facet counts are over the group scope, not the board filter, so the
        # chips keep their counts when one is selected.
        scope = administered_boards(request.user, group_id=group_id)
        if board_id is not None and board_id not in {b.pk for b in scope}:
            # Not an administered board in scope: raises 404 (no access) or
            # 403 (visible, not admin); a board it administers outside the
            # group filter simply matches nothing.
            administered_boards(request.user, board_id=board_id)
        by_id = {b.pk: b for b in scope}
        # Counted per (board, assignee) in SQL, then only this page's cards are
        # read (#3358): the queue can span every assigned card on the instance.
        flagged = flagged_assignees(scope, reader_roles=reader_roles_for(scope))

        counts = {}
        for row in flagged:
            counts[row.board_id] = counts.get(row.board_id, 0) + row.cards
        facet = [
            {"id": pk, "name": by_id[pk].name, "count": n}
            for pk, n in sorted(counts.items(), key=lambda kv: by_id[kv[0]].name.lower())
        ]
        if board_id is not None:
            flagged = [r for r in flagged if r.board_id == board_id]

        start = (page - 1) * PAGE_SIZE
        window = flagged_card_window(flagged, start, PAGE_SIZE)
        users = User.objects.in_bulk({r.assignee_id for r, _ in window})
        results = [
            {
                "card": {"id": r.card_id, "title": title},
                "board": {"id": r.board_id, "name": by_id[r.board_id].name},
                "assignee": BoardUserSerializer(users[r.assignee_id]).data,
                "reason": r.reason,
            }
            for r, title in window
            if r.assignee_id in users
        ]
        return Response(
            {
                "count": sum(r.cards for r in flagged),
                "page": page,
                "page_size": PAGE_SIZE,
                "results": results,
                "boards": facet,
            }
        )


class BoardNeedsReassignmentView(APIView):
    """GET /api/v1/boards/<board_pk>/needs-reassignment/ -- the in-board cue (#3203).

    **Experimental in 1.3** (``scripts/compat-baseline/experimental.json``).

    Which cards on one board need a new assignee, and why, for the board's
    admins only. The threat model found that a per-card flag shown to anyone
    else leaks account state (that a teammate was removed, demoted or
    deactivated), so the flag is served from this separate, per-reader endpoint
    and never from ``CardSerializer``, ``/full/``, broadcasts, the change feed,
    MCP, export or webhooks. The board page fetches it lazily, only when the
    reader's role is admin.

    Same gate and same predicate as the site queue's ``?board=`` filter, so the
    two counts agree: a board outside the caller's access is a 404 (Rule 7, no
    existence oracle) and a board they can see but do not administer is a 403.
    Neither response carries a card id or a reason.
    """

    permission_classes = _PERMISSIONS

    @extend_schema(
        summary="Cards on one board whose assignee is no longer assignable (board admins, experimental)",
        operation_id="api_v1_boards_needs_reassignment_list",
        responses=inline_serializer(
            "BoardNeedsReassignment",
            {
                "board": serializers.IntegerField(),
                "count": serializers.IntegerField(),
                "cards": inline_serializer(
                    "BoardNeedsReassignmentCard",
                    {
                        "card_id": serializers.IntegerField(),
                        "reason": serializers.ChoiceField(choices=["no_access", "view_only"]),
                    },
                    many=True,
                ),
            },
        ),
    )
    def get(self, request, board_pk=None):
        # Absent-input guard (#1075): no board to resolve is a 404, and a
        # caller who resolves to no administered board (anonymous, or a user
        # object without a session) is refused, never served an empty pass.
        if board_pk is None:
            raise NotFound()
        boards = administered_boards(request.user, board_id=board_pk)
        if len(boards) != 1 or boards[0].pk != board_pk:
            raise PermissionDenied("Only board admins can see cards that need reassignment.")
        flagged = cards_needing_reassignment(boards, reader_roles=reader_roles_for(boards))
        return Response(
            {
                "board": board_pk,
                "count": len(flagged),
                "cards": [{"card_id": f.card_id, "reason": f.reason} for f in flagged],
            }
        )


class NeedsReassignmentAssignView(APIView):
    """POST /api/v1/needs-reassignment/assign/ -- per-card partial result."""

    permission_classes = _PERMISSIONS

    @extend_schema(
        summary="Reassign or unassign flagged cards in bulk",
        request=inline_serializer(
            "NeedsReassignmentAssign",
            {
                "card_ids": serializers.ListField(child=serializers.IntegerField(), max_length=MAX_BULK_CARDS),
                "assignee_id": serializers.IntegerField(allow_null=True),
            },
        ),
        responses=inline_serializer(
            "NeedsReassignmentAssignResult",
            {
                "results": inline_serializer(
                    "NeedsReassignmentAssignRow",
                    {
                        "card_id": serializers.IntegerField(),
                        "status": serializers.ChoiceField(choices=["assigned", "skipped"]),
                        "code": serializers.CharField(allow_null=True),
                    },
                    many=True,
                )
            },
        ),
    )
    def post(self, request):
        body = require_json_object(request)
        raw_ids = body.get("card_ids")
        if not isinstance(raw_ids, list) or not raw_ids:
            raise ValidationError({"card_ids": "A non-empty list of card ids is required."})
        if len(raw_ids) > MAX_BULK_CARDS:
            raise ValidationError({"card_ids": f"At most {MAX_BULK_CARDS} cards per request."})
        card_ids = list(dict.fromkeys(coerce_int_id(v, "card_ids") for v in raw_ids))
        if "assignee_id" not in body:
            raise ValidationError({"assignee_id": "Required; null unassigns."})
        assignee_id = body["assignee_id"]
        if assignee_id is not None:
            assignee_id = coerce_int_id(assignee_id, "assignee_id")
        return Response({"results": bulk_assign(request, card_ids, assignee_id)}, status=status.HTTP_200_OK)


def bulk_assign(request, card_ids, assignee_id):
    """Apply one assignee to each card that is still flagged; report per card.

    Per card, never all-or-nothing on a mixed set:

    * ``not_found`` -- no such open card, or a board the caller cannot see.
    * ``forbidden`` -- a board the caller can see but does not administer.
    * ``not_assignable`` -- the new assignee is not assignable on that board.
    * ``not_flagged`` -- compare-and-set: under the card lock, the card's
      assignee is no longer the one that was flagged (someone reassigned it,
      or access came back), so this request does not overwrite that.

    Each change goes through ``update_card``: one ``assignee_change`` activity
    per card with the actor, the new assignee's notification, and
    ``card.updated`` recorded on commit.
    """
    user = request.user
    cards = {
        c.pk: c
        for c in Card.objects.filter(pk__in=card_ids, archived_at__isnull=True).only("pk", "board_id")
    }
    board_ids = {c.board_id for c in cards.values()}
    boards = list(
        Board.objects.filter(pk__in=board_ids).select_related(GROUP_ANCESTOR_SELECT_RELATED)
    )
    roles = get_board_roles(user, boards)
    administered = [b for b in boards if roles.get(b.pk) in _ADMIN_ROLES]
    by_id = {b.pk: b for b in boards}
    flagged = {
        f.card_id: f
        for f in cards_needing_reassignment(
            administered, card_ids=[pk for pk, c in cards.items() if c.board_id in {b.pk for b in administered}],
            reader_roles=ALL_READERS_UNREDACTED,
        )
    }
    snapshot = (
        AccessSnapshot(administered, user_ids={assignee_id})
        if assignee_id is not None and administered
        else None
    )
    # The card PATCH only accepts an active assignee (CardSerializer); the bulk
    # path must not be a way around that.
    assignee_active = assignee_id is None or User.objects.filter(pk=assignee_id, is_active=True).exists()

    results = []
    for card_id in card_ids:
        card = cards.get(card_id)
        role = roles.get(card.board_id) if card else None
        if card is None or role is None:
            results.append({"card_id": card_id, "status": "skipped", "code": "not_found"})
            continue
        if role not in _ADMIN_ROLES:
            results.append({"card_id": card_id, "status": "skipped", "code": "forbidden"})
            continue
        if not assignee_active or (
            snapshot is not None and snapshot.reason(card.board_id, assignee_id) is not None
        ):
            results.append({"card_id": card_id, "status": "skipped", "code": "not_assignable"})
            continue
        hint = flagged.get(card_id)
        if hint is None:
            results.append({"card_id": card_id, "status": "skipped", "code": "not_flagged"})
            continue
        code = _assign_one(request, by_id[card.board_id], card_id, hint.assignee_id, assignee_id)
        results.append(
            {"card_id": card_id, "status": "assigned" if code is None else "skipped", "code": code}
        )
    return results


def _assign_one(request, board, card_id, flagged_assignee_id, assignee_id):
    """Compare-and-set one card under its lock; ``None`` on success, else a code."""
    with transaction.atomic():
        # Board FOR SHARE, then the card: the order update_card and the
        # container deletes take, so this outer lock cannot invert it.
        if not card_services.lock_board_for_card_write(board.pk):
            return "not_found"
        card_services.lock_card_for_write(card_id)
        card = (
            Card.objects.select_related("assignee", "board")
            .filter(pk=card_id, board_id=board.pk, archived_at__isnull=True)
            .first()
        )
        if card is None:
            return "not_found"
        if card.assignee_id != flagged_assignee_id:
            return "not_flagged"
        # Compare-and-set on the derived flag, not just the assignee id: access
        # may have come back (or the caller been demoted, or the new assignee
        # lost access) between the pre-check and this lock. Re-derive all three
        # for this one card now; a fixed handful of queries, capped by
        # MAX_BULK_CARDS.
        locked_board = Board.objects.select_related(GROUP_ANCESTOR_SELECT_RELATED).get(pk=board.pk)
        role = get_board_roles(request.user, [locked_board]).get(board.pk)
        if role not in _ADMIN_ROLES:
            return "forbidden"
        if not cards_needing_reassignment(
            [locked_board], card_ids=[card_id], reader_roles=ALL_READERS_UNREDACTED
        ):
            return "not_flagged"
        if assignee_id is not None and AccessSnapshot(
            [locked_board], user_ids={assignee_id}
        ).reason(board.pk, assignee_id) is not None:
            return "not_assignable"

        def apply():
            card.assignee_id = assignee_id
            # Setting the attname drops the cached old assignee instance, so
            # update_card's activity row resolves the new one.
            card.save(update_fields=["assignee", "updated_at"])

        try:
            card_services.update_card(
                actor=request.user,
                board=locked_board,
                role=role,  # re-resolved under the board lock above
                card=card,
                submitted={"assignee_id": assignee_id},
                apply=apply,
                render=lambda c: _refetched_card_data(c, request, locked_board),
            )
        except CardNotFound:
            return "not_found"
    return None
