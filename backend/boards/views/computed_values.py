"""ComputedValueDefinitionViewSet — per-board computed values (#1851).

Definitions (aggregate + field + card scope) are board configuration and
follow the same role boundary as custom field definitions:

* read (list / retrieve / ``results``) — any role with access to the board,
  viewers included. Every viewer sees the values the band shows.
* create / update / delete / reorder — board admin or site admin (owners
  resolve to admin).

A board the caller cannot read answers 404 on every route
(``get_board_for_user``), and every definition lookup is scoped to the board in
the URL, so a definition id from another board is a 404 (IDOR).

Values are computed on the server by ``GET .../computed-values/results/``
(``boards.services.computed_values``), not added to ``/full/``: the read is
separate so ``/full/``'s query count and p95 do not move (#1212). The design
record is "Computed values" in ``docs/adr/0028-computed-values.md``.

Writes broadcast ``computed_value.*`` through ``record_board_event``, which
defers the publish with ``transaction.on_commit`` and persists the change-feed
row. Card changes send no new event: clients re-read ``results`` on the card
events they already receive.
"""

from django.db import transaction
from django.db.models import Max
from drf_spectacular.utils import OpenApiParameter, extend_schema, inline_serializer
from rest_framework import serializers as drf_serializers, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from accounts.permissions import TokenHasScope
from visiban.permissions import (
    MustNotHavePendingPasswordChange,
    MustNotHavePendingUsernameChange,
)
from visiban.request_shape import id_in_db_range, is_json_id, require_json_object

from .. import broadcast as _broadcast
from ..models import BoardMembership, ComputedValueDefinition, CustomFieldDefinition, Label
from ..permissions import SITE_ADMIN
from ..serializers import ComputedValueDefinitionSerializer, ComputedValueResultSerializer
from ..services import computed_values
from ._helpers import get_board_for_user, lock_board_and_row_or_404, lock_board_row_or_404

#: Most shown-card ids one ``results`` request may name. Bounds the query
#: string (about 7 KB at six-digit ids, inside common proxy limits) and the
#: in-memory set. A client with more shown cards sends ``hidden`` instead.
MAX_CARD_IDS = 1000

CAP_MESSAGE = (
    "This board has {max} of {max} swimlane values, the most allowed. "
    "Remove one to add another."
)
SUMMARY_CAP_MESSAGE = (
    "This board has {max} of {max} Summary widgets, the most allowed. "
    "Remove one to add another."
)

#: Placement -> (cap, message). Each placement is counted on its own (#2664).
_CAPS = {
    ComputedValueDefinition.Placement.SWIMLANE: (ComputedValueDefinition.MAX_PER_BOARD, CAP_MESSAGE),
    ComputedValueDefinition.Placement.SUMMARY: (
        ComputedValueDefinition.MAX_SUMMARY_PER_BOARD, SUMMARY_CAP_MESSAGE,
    ),
}


def _parse_placement(raw):
    """``?placement=`` on list and results: None (every placement) or one placement."""
    if raw is None:
        return None
    if raw not in ComputedValueDefinition.Placement.values:
        choices = ", ".join(ComputedValueDefinition.Placement.values)
        raise ValidationError({"placement": [f"Expected one of: {choices}."]})
    return raw


def _parse_id_list(raw, name):
    if raw is None:
        return None
    parts = [p for p in raw.split(",") if p.strip()]
    if len(parts) > MAX_CARD_IDS:
        raise ValidationError({name: [f"At most {MAX_CARD_IDS} card ids."]})
    try:
        ids = [int(p) for p in parts]
    except ValueError:
        raise ValidationError({name: ["Every entry must be a card id."]}) from None
    if not all(id_in_db_range(i) for i in ids):
        raise ValidationError({name: ["Every entry must be a card id."]})
    return ids


def _recheck_references_under_lock(serializer, board):
    """Answer 400 if the field or label the body names was deleted after validation.

    The serializer resolves ``field`` and ``scope_label`` before the board lock
    is taken. A custom-field or label delete holds that lock and can commit in
    between; the save would then insert a foreign key to a deleted row, which
    PostgreSQL rejects at COMMIT (a 500). Both deletes lock the board row
    first, so checking again here, with the lock held until commit, closes the
    gap. The error is the one the serializer gives for a missing id.
    ``scope_column_ids`` is a JSON list, not a foreign key: a column deleted
    meanwhile matches no card at evaluation, as after any column delete.
    """
    checks = (
        ("field", CustomFieldDefinition),
        ("group_field", CustomFieldDefinition),
        ("scope_label", Label),
    )
    for name, model in checks:
        obj = serializer.validated_data.get(name)
        if obj is None:
            continue
        if not model.objects.filter(pk=obj.pk, board_id=board.pk).exists():
            message = serializer.fields[name].error_messages["does_not_exist"]
            raise ValidationError({name: [message.format(pk_value=obj.pk)]})


def _save_with_consistent_grouping(serializer):
    """Save an update, holding the grouping pair against the reloaded row.

    The serializer validated ``group_by`` and ``group_field`` against the row
    as it was before the lock; a concurrent update can have changed one of
    them since, and the body may carry only the other.
    """
    attrs, row = serializer.validated_data, serializer.instance
    if attrs.get("group_by", row.group_by) != ComputedValueDefinition.GroupBy.FIELD:
        # A leftover field would CASCADE-delete this widget when it is deleted.
        return serializer.save(group_field=None)
    group_field = attrs["group_field"] if "group_field" in attrs else row.group_field_id
    if group_field is None:
        raise ValidationError({"group_field": ["Choose a dropdown field to group by."]})
    return serializer.save()


class ComputedValueDefinitionViewSet(viewsets.ModelViewSet):
    """CRUD for a board's computed value definitions; writes need admin."""

    lookup_value_regex = r"[0-9]+"
    permission_classes = [
        IsAuthenticated,
        MustNotHavePendingPasswordChange,
        MustNotHavePendingUsernameChange,
        TokenHasScope,
    ]
    serializer_class = ComputedValueDefinitionSerializer
    # At most sixteen rows (eight per placement): a page envelope would only get in the way.
    pagination_class = None
    # Always band order: no ?ordering= (the global OrderingFilter would
    # otherwise publish and honor one on the list).
    filter_backends = []

    _cached_board_role = None

    def _board_and_role(self):
        if self._cached_board_role is None:
            self._cached_board_role = get_board_for_user(
                self.kwargs["board_pk"], self.request.user, slim=True
            )
        return self._cached_board_role

    def _board(self):
        return self._board_and_role()[0]

    def _require_admin(self):
        """Return the board, or 403 for any role below admin (None included)."""
        board, role = self._board_and_role()
        if role not in (BoardMembership.Role.ADMIN, SITE_ADMIN):
            raise PermissionDenied("Only board admins can change computed values.")
        return board

    def get_queryset(self):
        queryset = ComputedValueDefinition.objects.filter(board=self._board())
        if self.action == "list":
            placement = _parse_placement(self.request.query_params.get("placement"))
            if placement is not None:
                queryset = queryset.filter(placement=placement)
        return queryset

    @extend_schema(
        parameters=[
            OpenApiParameter(
                "placement", str, enum=ComputedValueDefinition.Placement.values,
                description="Only definitions of this placement. Omitted: every placement.",
            ),
        ],
    )
    def list(self, request, *args, **kwargs):
        return super().list(request, *args, **kwargs)

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        ctx["board"] = self._board()
        return ctx

    def create(self, request, *args, **kwargs):
        # Admin check before body validation, so a non-admin gets 403, not 400.
        self._require_admin()
        return super().create(request, *args, **kwargs)

    def perform_create(self, serializer):
        board = self._require_admin()
        with transaction.atomic():
            # Lock the board row before counting: two concurrent creates would
            # otherwise both read seven and land a ninth definition. Each
            # placement has its own cap (#2664); placement is fixed after
            # create, so counting here is enough.
            lock_board_row_or_404(board)
            placement = serializer.validated_data.get(
                "placement", ComputedValueDefinition.Placement.SWIMLANE
            )
            cap, message = _CAPS[placement]
            if board.computed_value_definitions.filter(placement=placement).count() >= cap:
                raise ValidationError({"detail": message.format(max=cap)})
            _recheck_references_under_lock(serializer, board)
            top = board.computed_value_definitions.aggregate(m=Max("position"))["m"]
            definition = serializer.save(board=board, position=0 if top is None else top + 1)
            _broadcast.record_board_event(
                board.id,
                _broadcast.EVT_COMPUTED_VALUE_CREATED,
                ComputedValueDefinitionSerializer(definition).data,
                actor_id=self.request.user.id,
            )

    def update(self, request, *args, **kwargs):
        self._require_admin()
        return super().update(request, *args, **kwargs)

    def perform_update(self, serializer):
        board = self._require_admin()
        with transaction.atomic():
            # Board row, then this row: an update queued behind a delete of the
            # same definition answers 404 instead of resurrecting it (#1602).
            lock_board_and_row_or_404(board, ComputedValueDefinition, serializer.instance.pk)
            # Reload under the lock: save() writes every column, and a reorder
            # queued ahead of this update must keep its new position.
            serializer.instance.refresh_from_db()
            _recheck_references_under_lock(serializer, board)
            definition = _save_with_consistent_grouping(serializer)
            _broadcast.record_board_event(
                board.id,
                _broadcast.EVT_COMPUTED_VALUE_UPDATED,
                ComputedValueDefinitionSerializer(definition).data,
                actor_id=self.request.user.id,
            )

    def destroy(self, request, *args, **kwargs):
        self._require_admin()
        return super().destroy(request, *args, **kwargs)

    def perform_destroy(self, instance):
        board = self._require_admin()
        uid, pk = instance.uid, instance.pk
        with transaction.atomic():
            lock_board_and_row_or_404(board, ComputedValueDefinition, pk)
            instance.delete()
            _broadcast.record_board_event(
                board.id,
                _broadcast.EVT_COMPUTED_VALUE_DELETED,
                {"id": pk, "uid": uid},
                actor_id=self.request.user.id,
            )

    @extend_schema(
        summary="Reorder computed value definitions",
        description=(
            "Admin only. Send definition ids in the order wanted. A subset is "
            "accepted: definitions left out follow, in their current order. "
            "Both placements share one position space."
        ),
        request=inline_serializer(
            name="ComputedValueReorder",
            fields={"order": drf_serializers.ListField(child=drf_serializers.IntegerField())},
        ),
        responses=ComputedValueDefinitionSerializer(many=True),
    )
    @action(detail=False, methods=["post"], pagination_class=None)
    def reorder(self, request, board_pk=None):
        board = self._require_admin()
        order = require_json_object(request).get("order", [])
        if not isinstance(order, list):
            raise ValidationError({"order": ["Expected a list of computed value ids."]})
        # JSON integers only; see ``is_json_id``.
        if not all(is_json_id(i) for i in order):
            raise ValidationError({"order": ["Every entry must be a computed value id."]})
        order_ints = order
        with transaction.atomic():
            lock_board_row_or_404(board, no_key=True)
            # Board-scoped lookup: an id from another board is ignored (IDOR).
            rows = list(
                ComputedValueDefinition.objects.select_for_update()
                .filter(board=board).order_by("pk")
            )
            by_id = {row.pk: row for row in rows}
            ordered = [by_id[i] for i in dict.fromkeys(order_ints) if i in by_id]
            # Rows the body left out keep their relative order after the rest.
            ordered += sorted(
                (r for r in rows if r not in ordered), key=lambda r: (r.position, r.pk)
            )
            for i, row in enumerate(ordered):
                row.position = i
            ComputedValueDefinition.objects.bulk_update(ordered, ["position"])
            data = ComputedValueDefinitionSerializer(ordered, many=True).data
            _broadcast.record_board_event(
                board.id,
                _broadcast.EVT_COMPUTED_VALUE_REORDERED,
                {"computed_values": list(data)},
                actor_id=request.user.id,
            )
        return Response(data)

    @extend_schema(
        summary="Computed values per swimlane and per group",
        description=(
            "Every definition's value for every swimlane of the board (`lanes`) "
            "and for each of its groups (`groups`: swimlanes, columns or the "
            "choices of a dropdown field, as `group_by` says), computed "
            "on the server over unarchived cards. While a board filter is on, "
            "send the shown cards as `cards` (or the hidden ones as `hidden`, "
            "whichever is shorter); definitions that follow the filter then "
            "count only those cards. Ids that are not cards of this board match "
            "nothing."
        ),
        parameters=[
            OpenApiParameter("cards", str, description="Comma-separated shown card ids, at most 1000."),
            OpenApiParameter("hidden", str, description="Comma-separated hidden card ids, at most 1000."),
            OpenApiParameter(
                "placement", str, enum=ComputedValueDefinition.Placement.values,
                description="Only definitions of this placement. Omitted: every placement.",
            ),
        ],
        responses=ComputedValueResultSerializer(many=True),
    )
    @action(detail=False, methods=["get"], pagination_class=None)
    def results(self, request, board_pk=None):
        board = self._board()
        shown = _parse_id_list(request.query_params.get("cards"), "cards")
        hidden = _parse_id_list(request.query_params.get("hidden"), "hidden")
        if shown is not None and hidden is not None:
            raise ValidationError({"detail": "Send cards or hidden, not both."})
        placement = _parse_placement(request.query_params.get("placement"))
        definitions = (
            ComputedValueDefinition.objects.filter(board=board)
            .select_related("field", "group_field").order_by("position", "id")
        )
        if placement is not None:
            definitions = definitions.filter(placement=placement)
        return Response(
            computed_values.evaluate(
                board, definitions, shown_card_ids=shown, hidden_card_ids=hidden,
            )
        )
