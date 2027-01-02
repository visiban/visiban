"""CustomFieldDefinitionViewSet — per-board custom field schema CRUD (#371).

Only the *schema* is managed here. A card's **values** are written through the
card endpoints, so they go through ``boards.services.cards`` and inherit its
invariants (role allow-list, ownership gate, version bump, activity trail,
deferred broadcast) rather than getting a second write path with none of them.

Role boundary, which differs per action and is the whole point of the split:

* read (list / retrieve) — any role with access to the board, viewers
  included. A viewer has to be able to see the schema behind the values they
  can already read, and the definition carries no data a board reader does not
  already have.
* create / update / delete / reorder — board admin, site admin, or owner. The
  schema is board configuration, the same boundary as columns and labels.
"""

from django.db import transaction
from django.db.models import Count, F, Max, Q
from django.shortcuts import get_object_or_404
from rest_framework import serializers as drf_serializers, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from drf_spectacular.utils import extend_schema, inline_serializer

from accounts.permissions import TokenHasScope
from visiban.permissions import (
    MustNotHavePendingPasswordChange,
    MustNotHavePendingUsernameChange,
)

from visiban.request_shape import is_json_id, require_json_object

from ..services.card_links import announce_child_board_shown_changed
from ..services.class_limits import is_class_field, sync_limits_to_choices
from ..services.cards import _fire_hooks, record_cards_updated_or_reload
from ..services.custom_fields import lock_field_cards, rename_choice_values
from ..services.stages import record_lane_updates
from ..services.swimlane_team import team_prefetch
from .. import broadcast as _broadcast
from ..services import computed_values
from ..services import entry_requirements as entry_services
from ..models import (
    ComputedValueDefinition,
    Board, BoardMembership, Card, Column, ColumnEntryRequirement, CustomFieldDefinition,
    CustomFieldValue, StageTrack,
    Swimlane, SwimlaneTrackException,
)
from ..permissions import SITE_ADMIN
from ..serializers import entry_requirements_prefetch as _entry_requirements_prefetch
from ..serializers import (
    ChoiceUsageListSerializer,
    CustomFieldDefinitionSavedSerializer,
    CustomFieldDefinitionSerializer,
    annotate_has_values,
    assert_definition_caps,
    assert_dimension_can_turn_off,
    clean_choice_renames,
)
from ._helpers import (
    get_board_for_user,
    is_dry_run,
    lock_board_and_row_or_404,
    lock_board_row_or_404,
    render_card_payloads,
    serialize_boards_for_broadcast,
)


_UPDATE_DESCRIPTION = (
    "Board admins only. The response adds `entry_requirement_warnings`: the saved entry "
    "requirements on this field that no card can meet with its current type and choices. "
    "They never refuse the save. Add `?dry_run=true` to save nothing and get "
    "`affected_requirements` instead: the requirements the edit would touch."
)


class CustomFieldDefinitionViewSet(viewsets.ModelViewSet):
    """CRUD for a board's custom field definitions; writes require admin role."""
    # ``?ordering=`` allow-list (#2619). Pinned to the serializer fields DRF's
    # fallback honored before this was explicit, so behavior is unchanged; a
    # serializer field added later is NOT sortable until it is listed here.
    # Never narrow it in a 1.x release (the parameter is public API); see
    # docs/api/index.md (Ordering) and each list endpoint.
    ordering_fields = [
        "id", "uid", "name", "field_type", "choices_json", "position", "show_on_card", "is_required",
        "help_text", "number_prefix", "number_suffix", "number_decimals", "choice_colors", "number_style",
        "threshold_direction", "threshold_warn", "threshold_alert", "threshold_warn_days",
        "threshold_alert_days", "created_at", "is_dimension", "choice_resolutions", "field_set",
    ]


    # See BoardViewSet.lookup_value_regex — same fix, own `pk` segment.
    lookup_value_regex = r"[0-9]+"

    # Explicitly enumerate the global default permission chain (#989/#1050) so an
    # accidental change to DEFAULT_PERMISSION_CLASSES cannot silently drop the auth
    # gate from this viewset without a visible diff here.
    permission_classes = [
        IsAuthenticated,
        MustNotHavePendingPasswordChange,
        MustNotHavePendingUsernameChange,
        TokenHasScope,
    ]
    serializer_class = CustomFieldDefinitionSerializer

    _cached_board_role = None

    def _board_and_role(self):
        # Cache per-request — DRF builds a fresh viewset instance per request,
        # so this cannot leak across requests. Same pattern as ColumnViewSet.
        if self._cached_board_role is None:
            self._cached_board_role = get_board_for_user(
                self.kwargs["board_pk"], self.request.user
            )
        return self._cached_board_role

    def _board(self):
        return self._board_and_role()[0]

    def _require_admin(self):
        """Gate every write action on board admin.

        Returns the board so callers do not resolve it twice. Raising
        ``PermissionDenied`` here rather than in a permission class keeps the
        rule next to the actions it governs, matching ColumnViewSet and
        LabelViewSet.
        """
        board, role = self._board_and_role()
        if role not in (BoardMembership.Role.ADMIN, SITE_ADMIN):
            raise PermissionDenied
        return board

    def get_queryset(self):
        # Board-scoped, so a definition id from another board is a 404 on this
        # URL rather than a cross-board read or write (IDOR). ``has_values``
        # is annotated here so a list read costs one query, not one per
        # definition (#2202).
        return annotate_has_values(
            CustomFieldDefinition.objects.filter(board=self._board())
        )

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        # The cap check in CustomFieldDefinitionSerializer.validate() needs the
        # board; without it the serializer skips the check and the viewset's
        # locked re-check below is the only one that runs.
        ctx["board"] = self._board()
        return ctx

    def create(self, request, *args, **kwargs):
        """POST: the admin check runs before the body is validated (#2009).

        DRF validates the serializer before ``perform_create``, so a caller below
        admin sending an invalid body got a ``400`` instead of the ``403`` a valid
        one gets. The role is cached per request, so ``perform_create``'s own
        check costs nothing; an access-less caller still gets the ``404`` from
        ``_board_and_role``.
        """
        self._require_admin()
        return super().create(request, *args, **kwargs)

    def perform_create(self, serializer):
        board = self._require_admin()
        with transaction.atomic():
            # Lock the board row before counting. Two concurrent creates would
            # otherwise both read a count of 29 and land a 31st field, and both
            # would read the same Max(position) and collide on
            # unique_together(board, position). Same lock ColumnViewSet takes
            # for the same two reasons.
            lock_board_row_or_404(board)
            assert_definition_caps(
                board,
                show_on_card=serializer.validated_data.get("show_on_card", False),
                is_dimension=serializer.validated_data.get("is_dimension", False),
            )
            _max = board.custom_field_definitions.aggregate(m=Max("position"))["m"]
            next_position = 0 if _max is None else _max + 1
            definition = serializer.save(board=board, position=next_position)
            payload = CustomFieldDefinitionSerializer(definition).data
            board_id = board.id
            # record_board_event, not a bare on_commit broadcast: it persists a
            # BoardEvent row so a client replaying /events/?after= learns about
            # schema changes it missed while disconnected (#1134).
            _broadcast.record_board_event(
                board_id, _broadcast.EVT_CUSTOM_FIELD_CREATED, payload,
                actor_id=self.request.user.id,
            )

    @extend_schema(
        request=CustomFieldDefinitionSerializer, responses=CustomFieldDefinitionSavedSerializer,
        description=_UPDATE_DESCRIPTION,
    )
    def partial_update(self, request, *args, **kwargs):
        return super().partial_update(request, *args, **kwargs)

    @extend_schema(
        request=CustomFieldDefinitionSerializer, responses=CustomFieldDefinitionSavedSerializer,
        description=_UPDATE_DESCRIPTION,
    )
    def update(self, request, *args, **kwargs):
        """PUT/PATCH: the admin check runs before the body is validated (#2009).

        DRF validates the serializer before ``perform_update``, so a caller below
        admin sending an invalid body got a ``400`` instead of the ``403`` a valid
        one gets. The role is cached per request, so ``perform_update``'s own
        check costs nothing; an access-less caller still gets the ``404`` from
        ``_board_and_role``.

        ``?dry_run=true`` validates as a save would, writes nothing and returns
        the entry requirements the edit would touch (#3675). The save itself is
        never refused for them: callers that save today must keep succeeding,
        so its response lists the ones no card can meet any more instead.
        """
        self._require_admin()
        if is_dry_run(request):
            instance = self.get_object()
            serializer = self.get_serializer(
                instance, data=request.data, partial=kwargs.get("partial", False),
            )
            serializer.is_valid(raise_exception=True)
            return Response({"affected_requirements": entry_services.requirements_affected_by_change(
                instance, serializer.validated_data, renames=serializer.choice_renames,
            )})
        response = super().update(request, *args, **kwargs)
        response.data = {
            **response.data, "entry_requirement_warnings": self._entry_requirement_warnings,
        }
        return response

    def perform_update(self, serializer):
        board = self._require_admin()
        with transaction.atomic():
            cards, turning_on = [], False
            renames = serializer.choice_renames
            if serializer.validated_data.get("is_dimension") or renames:
                # Turning Dimension on brings back the plans kept from before
                # (#3488), and a choice rename rewrites the values of the cards
                # holding the old name (#3489), so those cards are locked for
                # the writes below: board -> cards -> definition. The flag is
                # read under the board lock, which every writer of it takes; a
                # field that is not a dimension takes no new plan, and a card
                # value write takes the board row first. So neither the answer
                # nor the set of cards can change before the save.
                lock_board_row_or_404(board, no_key=True)
                turning_on = bool(serializer.validated_data.get("is_dimension")) and (
                    CustomFieldDefinition.objects.filter(
                        pk=serializer.instance.pk, is_dimension=False,
                    ).exists()
                )
                cards = lock_field_cards(
                    board_id=board.pk, field_id=serializer.instance.pk,
                    planned=turning_on, holding=renames,
                )
            # Board row, then the definition row (#1602): a PATCH queued behind
            # a DELETE of the same definition UPDATEd 0 rows and fell back to
            # an INSERT under the same pk, resurrecting it. Now it answers 404.
            lock_board_and_row_or_404(board, CustomFieldDefinition, serializer.instance.pk)
            # Reload under the lock: save() writes every column and the
            # instance predates the lock (a rename queued behind a reorder
            # must keep the new position).
            serializer.instance.refresh_from_db()
            self._keep_stored_choices(serializer)
            if renames:
                # Again under the locks: the map was checked against choices
                # another admin may have changed since.
                renames = clean_choice_renames(
                    renames,
                    stored_choices=serializer.instance.choices_json,
                    new_choices=serializer.validated_data["choices_json"],
                    is_dimension=serializer.validated_data.get(
                        "is_dimension", serializer.instance.is_dimension
                    ),
                    is_class_field=is_class_field(serializer.instance),
                )
            assert_definition_caps(
                board,
                instance=serializer.instance,
                show_on_card=serializer.validated_data.get(
                    "show_on_card", serializer.instance.show_on_card
                ),
                is_dimension=serializer.validated_data.get(
                    "is_dimension", serializer.instance.is_dimension
                ),
            )
            was_dimension = serializer.instance.is_dimension
            old_name = serializer.instance.name
            old_choices = (serializer.instance.field_type, serializer.instance.choices_json)
            if was_dimension and not serializer.validated_data.get("is_dimension", True):
                # Again under the board and definition locks (#2831). The entry
                # requirement save takes the board lock, and the stage save and
                # column deletes lock this definition row before they read or
                # write tracks (``services.stages.lock_track_fields``, #2835),
                # so a track or requirement saved after validation is seen here.
                assert_dimension_can_turn_off(serializer.instance)
            definition = serializer.save()
            renamed = rename_choice_values(
                definition=definition, renames=renames, cards=cards, actor=self.request.user,
            ) if renames else []
            renamed_ids = {card.pk for card in renamed}
            planned_only = [card.pk for card in cards if card.pk not in renamed_ids]
            if planned_only:
                # A card loaded while the plan was hidden shows an empty one,
                # and a plan PUT is a full replace, so an open card sheet could
                # overwrite the plan that just came back. Clients keep their
                # copy of a card whose version is unchanged. ``updated_at`` is
                # left alone: nobody edited these cards. A card the rename
                # changed already has its new version.
                Card.objects.filter(pk__in=planned_only).update(
                    version=F("version") + 1,
                )
            # Turning Dimension off leaves the field's card plans in place
            # (#3488): CardDimensionPlan's default manager hides them until the
            # field is a dimension again. Deleting the field removes them.
            orphan_lane_ids = []
            if was_dimension and not definition.is_dimension:
                # No track is left (asserted above), so any lane exception
                # still naming the field is a leftover from before #2832 or
                # from an import: it has no meaning on a plain dropdown.
                exceptions = SwimlaneTrackException.objects.filter(field_definition=definition)
                orphan_lane_ids = list(exceptions.values_list("swimlane_id", flat=True))
                exceptions.delete()
            # Read under the locks, for the response only (#3675): the event
            # keeps its shape, and a client works it out from its own board.
            self._entry_requirement_warnings = entry_services.impossible_requirements(field=definition)
            payload = CustomFieldDefinitionSerializer(definition).data
            board_id = definition.board_id
            # record_board_event, not a bare on_commit broadcast: it persists a
            # BoardEvent row so a client replaying /events/?after= learns about
            # schema changes it missed while disconnected (#1134).
            _broadcast.record_board_event(
                board_id, _broadcast.EVT_CUSTOM_FIELD_UPDATED, payload,
                actor_id=self.request.user.id,
            )
            # No frame and no hook for archived cards, which no open board shows.
            live_renamed = [card.pk for card in renamed if card.archived_at is None]
            if turning_on:
                if any(card.archived_at is None for card in cards):
                    # One reload frame whatever the number of cards. It covers
                    # the cards a rename in the same save changed.
                    _broadcast.record_board_event(
                        board_id, _broadcast.EVT_CARD_BULK_UPDATED,
                        {"card_ids": [], "reload": True}, actor_id=self.request.user.id,
                    )
            else:
                record_cards_updated_or_reload(
                    board, live_renamed, self.request.user.id, render_card_payloads,
                )
            if (definition.field_type, definition.choices_json) != old_choices:
                # Class limits are keyed by choice name (#1103): a renamed
                # class keeps its limit and a removed one loses it, with a
                # column.updated for each column whose limits changed.
                self._broadcast_tracks_removed(
                    board_id,
                    sync_limits_to_choices(definition=definition, renames=renames, actor=self.request.user),
                    [],
                )
            for card_id in live_renamed:
                _fire_hooks("card.updated", card_id, board_id, self.request.user.id)
            record_lane_updates(board_id, orphan_lane_ids, self.request.user.id)
            # #3244: a field an entry requirement names shows by name in each
            # parent board's Children Move dialog ("Needs Design link"), so a
            # rename re-reads Children mode there. One ids-free frame per
            # parent board, on commit; the lookup runs only on a rename.
            if definition.name != old_name and ColumnEntryRequirement.objects.filter(
                field_definition=definition,
            ).exists():
                announce_child_board_shown_changed(board, actor_id=self.request.user.id)

    @staticmethod
    def _keep_stored_choices(serializer):
        """Do not write back a choice list the request never sent (#3489).

        ``validate()`` fills ``choices_json`` and the two maps keyed by it from
        the row as it was before the locks. A pin toggle queued behind a choice
        rename would put the old names back, and the cards just moved to the new
        name would read as open. A body may repeat the type or ``is_dimension``
        the row already has (the field editor always sends the type). Skipped
        when ``choices`` was sent or the type really changes: those decide the
        lists. When only ``is_dimension`` changes, the stored choices and colors
        still stand, but the computed resolutions are written, because the flag's
        rules decide that map (turning it off clears it). Call with ``serializer.instance`` reloaded under the locks.
        """
        sent, stored = serializer.initial_data, serializer.instance
        data = serializer.validated_data
        if "choices" in sent or data.get("field_type", stored.field_type) != stored.field_type:
            return
        flag_changes = data.get("is_dimension", stored.is_dimension) != stored.is_dimension
        for name, source in (
            ("choices", "choices_json"),
            ("choice_colors", "choice_colors"),
            ("choice_resolutions", "choice_resolutions"),
        ):
            if name not in sent and not (flag_changes and source == "choice_resolutions"):
                data.pop(source, None)

    @extend_schema(description=(
        "Board admins only. Deletes the field, every card's value for it and every "
        "entry requirement that names it. Add `?dry_run=true` to delete nothing and "
        "get a `200` with `affected_requirements`, the requirements the delete would remove."
    ))
    def destroy(self, request, *args, **kwargs):
        """DELETE, or with ``?dry_run=true`` only the requirements it would remove (#3675)."""
        self._require_admin()
        if is_dry_run(request):
            return Response({
                "affected_requirements": entry_services.requirements_removed_with_field(self.get_object()),
            })
        return super().destroy(request, *args, **kwargs)

    def perform_destroy(self, instance):
        board = self._require_admin()
        board_id = instance.board_id
        field_uid = instance.uid
        with transaction.atomic():
            # Board row, then the definition row, the order update takes, so a
            # delete queued behind an update (or another delete) serializes
            # and answers 404 instead of broadcasting a second deletion.
            lock_board_and_row_or_404(board, CustomFieldDefinition, instance.pk)
            # Read under the board lock: is this the board's swimlane rollup
            # field (#2275)? The delete clears it (SET_NULL), a board field
            # change that custom_field.deleted does not describe.
            was_rollup_field = Board.objects.filter(
                pk=board_id, swimlane_rollup_field_id=instance.pk,
            ).exists()
            # The same for the class of service field (#1103).
            was_class_field = is_class_field(instance)
            # Read under the same lock, before the CASCADE removes them (#2361):
            # the stages showing this dimension as a track and the lanes that
            # mark it not applicable. custom_field.deleted names only the field,
            # so without their own frames other clients keep the track chip and
            # the lane exception until they reload.
            # #1923: the CASCADE also removes the entry requirements that
            # name this field; those columns get the same frame.
            requirement_column_ids = set(
                ColumnEntryRequirement.objects.filter(field_definition=instance)
                .values_list("column_id", flat=True)
            )
            track_column_ids = sorted(set(
                StageTrack.objects.filter(field_definition=instance).values_list("column_id", flat=True)
            ) | requirement_column_ids)
            exception_lane_ids = sorted(set(
                SwimlaneTrackException.objects.filter(field_definition=instance)
                .values_list("swimlane_id", flat=True)
            ))
            # CASCADE removes every CustomFieldValue for this definition — the
            # values are meaningless without the schema that types them, and
            # keeping orphans would resurrect them if a field of the same name
            # were recreated.
            # The delete also CASCADEs the computed values that read this
            # field (#1851) or group by it (#2664); read them first so each
            # gets its own frame.
            computed_rows = list(
                ComputedValueDefinition.objects.filter(
                    Q(field_id=instance.pk) | Q(group_field_id=instance.pk)
                ).values_list("id", "uid")
            )
            # #3117: the cascade changes those columns' stage (tracks and lane
            # exceptions) and entry requirements; audit them like a save would.
            from ..services.setting_changes import (
                record_class_field_deleted, record_column_cascade_changes, snapshot_column_cascade,
            )

            column_audit = snapshot_column_cascade(track_column_ids)
            instance.delete()
            record_column_cascade_changes(snapshot=column_audit, actor=self.request.user)
            # record_board_event, not a bare on_commit broadcast: it persists a
            # BoardEvent row so a client replaying /events/?after= learns about
            # schema changes it missed while disconnected (#1134).
            _broadcast.record_board_event(
                board_id, _broadcast.EVT_CUSTOM_FIELD_DELETED,
                {"custom_field_uid": field_uid}, actor_id=self.request.user.id,
            )
            computed_values.record_cascade_deleted(
                board_id, computed_rows, self.request.user.id,
            )
            if was_class_field:
                record_class_field_deleted(board_id=board_id, name=instance.name, actor=self.request.user)
            if was_rollup_field or was_class_field:
                self._broadcast_board_updated(board_id)
            self._broadcast_tracks_removed(board_id, track_column_ids, exception_lane_ids)
            # #3244: the removed requirements leave each parent board's
            # Children Move dialog (the rules line), so it re-reads.
            if requirement_column_ids:
                announce_child_board_shown_changed(board, actor_id=self.request.user.id)

    def _broadcast_tracks_removed(self, board_id, column_ids, lane_ids):
        """Existing ``column.updated`` / ``swimlane.updated`` frames for the cascade (#2361).

        Also sends the columns whose class limits a choice save changed (#1103).

        The server sends what changed rather than leaving every client to know
        that a dimension's delete cascades to its tracks and lane exceptions: a
        client replaying ``/events/?after=`` and the MCP surface get it too. The
        payloads are the ones a stage save sends (``services.stages``), so the
        socket handler needs no new branch. Called inside the write's
        transaction, after the delete; ``record_board_event`` persists each row
        and defers the send to ``on_commit``.
        """
        if not column_ids and not lane_ids:
            return
        from ..serializers import ColumnSerializer, SwimlaneSerializer, _swimlane_custom_field_prefetch

        actor_id = self.request.user.id
        columns = (
            Column.objects.filter(pk__in=column_ids, board_id=board_id).select_related("board")
            .prefetch_related("sub_columns", "stage_tracks__field_definition", _entry_requirements_prefetch())
            .order_by("position", "pk")
        )
        for column in columns:
            _broadcast.record_board_event(
                board_id, _broadcast.EVT_COLUMN_UPDATED,
                # Same shape as the stage-save frame (services/stages.py): consumers read ``remapped``.
                {**ColumnSerializer(column).data, "remapped": []}, actor_id=actor_id,
            )
        lanes = (
            Swimlane.objects.filter(pk__in=lane_ids, board_id=board_id)
            .select_related("board", "health_status_changed_by").prefetch_related(_swimlane_custom_field_prefetch(), "track_exceptions", team_prefetch())
            .order_by("position", "pk")
        )
        for lane in lanes:
            _broadcast.record_board_event(
                board_id, _broadcast.EVT_SWIMLANE_UPDATED, SwimlaneSerializer(lane).data, actor_id=actor_id,
            )

    def _broadcast_board_updated(self, board_id):
        """Persist ``board.updated`` and send it on commit (#2275).

        Deleting the board's rollup field nulls ``Board.swimlane_rollup_field``
        (and deleting its class field, ``class_of_service_field``, #1103);
        without this frame every open client, the deleting admin's included,
        keeps the stale id and the settings dialog reads it as a field retyped
        away from number. Same shape and channels as a board edit's
        ``board.updated``: the board channel, plus the board's group channel
        for GroupDetail's row (``serialize_boards_for_broadcast``, as a
        deactivation's owner transfer sends it). Call inside the write's
        transaction, after the write.
        """
        actor_id = self.request.user.id
        sends = []
        for bid, gid, payload in serialize_boards_for_broadcast([board_id], self.request):
            event_id = _broadcast.persist_board_event(
                bid, _broadcast.EVT_BOARD_UPDATED, payload, actor_id=actor_id,
            )
            sends.append((bid, gid, payload, event_id))

        def _send(sends=sends, aid=actor_id):
            from groups.broadcast import broadcast_group_event

            for bid, gid, pl, eid in sends:
                _broadcast.broadcast_board_event(
                    bid, _broadcast.EVT_BOARD_UPDATED, pl, event_id=eid, actor_id=aid,
                )
                if gid is not None:
                    broadcast_group_event(gid, _broadcast.EVT_BOARD_UPDATED, pl, actor_id=aid)

        transaction.on_commit(_send)

    @extend_schema(
        summary="Count the cards holding each choice",
        description=(
            "Admin only, dropdown fields only. One entry per current choice, in "
            "choice order, zeros included. The field editor shows it before a "
            "rename that would update those cards."
        ),
        responses=ChoiceUsageListSerializer,
    )
    @action(detail=True, methods=["get"], url_path="choice-usage", pagination_class=None)
    def choice_usage(self, request, board_pk=None, pk=None):
        """Live and archived card counts per choice of a dropdown field (admin only, #3489)."""
        board = self._require_admin()
        definition = get_object_or_404(
            CustomFieldDefinition, pk=pk, board=board,
            field_type=CustomFieldDefinition.FieldType.DROPDOWN,
        )
        counts = {
            row["value"]: row
            for row in CustomFieldValue.objects.filter(
                field_definition=definition, value__in=definition.choices_json,
            ).values("value").annotate(
                cards=Count("pk", filter=Q(card__archived_at__isnull=True)),
                archived_cards=Count("pk", filter=Q(card__archived_at__isnull=False)),
            ).order_by()
        }
        empty = {"cards": 0, "archived_cards": 0}
        return Response(ChoiceUsageListSerializer({
            "choices": [
                {**counts.get(choice, empty), "choice": choice} for choice in definition.choices_json
            ],
        }).data)

    @extend_schema(
        summary="Reorder custom field definitions",
        description=(
            "Admin only. Accepts the full set of custom field IDs for this board "
            "in the desired order and returns the reordered list. POST only, "
            "matching the column and swimlane reorder actions."
        ),
        request=inline_serializer(
            name="CustomFieldReorder",
            fields={
                "order": drf_serializers.ListField(
                    child=drf_serializers.IntegerField(),
                    help_text="Custom field IDs for this board, in the desired display order.",
                ),
            },
        ),
        responses=CustomFieldDefinitionSerializer(many=True),
    )
    @action(detail=False, methods=["post"], pagination_class=None)
    def reorder(self, request, board_pk=None):
        """Reorder custom fields by a list of IDs in the desired order (admin only)."""
        board = self._require_admin()
        order = require_json_object(request).get("order", [])
        if not isinstance(order, list):
            raise drf_serializers.ValidationError(
                {"order": "Expected a list of custom field IDs."}
            )
        # JSON integers only (#2863); see ``is_json_id``.
        if not all(is_json_id(i) for i in order):
            raise drf_serializers.ValidationError(
                {"order": "Every entry must be a custom field ID."}
            )
        order_ints = order

        with transaction.atomic():
            # Two-pass bulk_update to stay inside unique_together(board,
            # position): the first pass parks every row above the current
            # maximum so no two rows share a position mid-update, the second
            # assigns the final values. Two queries regardless of field count.
            # IDs are looked up board-scoped, so an id from another board is
            # silently ignored rather than reordered (IDOR).
            # Board row first, then the rows in pk order (#1632). Every
            # other writer of these rows (create, update, delete, and the
            # card or swimlane writes whose value rows take FOR KEY SHARE on
            # them at COMMIT) holds a conflicting lock on the board row
            # first, so they queue whole with this reorder instead of meeting
            # it row by row: bulk_update's UPDATE locks rows in scan order,
            # and a writer holding one definition while waiting on another
            # could otherwise close a cycle with it. FOR UPDATE because
            # position is part of a unique key, the lock the UPDATE takes.
            lock_board_row_or_404(board, no_key=True)
            count = board.custom_field_definitions.count()
            rows = list(
                CustomFieldDefinition.objects.select_for_update()
                .filter(board=board, pk__in=order_ints)
                .order_by("pk")
                .only("id", "position")
            )
            by_id = {row.pk: row for row in rows}
            ordered = [by_id[fid] for fid in order_ints if fid in by_id]
            for i, row in enumerate(ordered):
                row.position = count + i
            CustomFieldDefinition.objects.bulk_update(ordered, ["position"])
            for i, row in enumerate(ordered):
                row.position = i
            CustomFieldDefinition.objects.bulk_update(ordered, ["position"])

            data = CustomFieldDefinitionSerializer(
                annotate_has_values(
                    board.custom_field_definitions.order_by("position", "id")
                ),
                many=True,
            ).data
            board_id = board.id

            # record_board_event, not a bare on_commit broadcast: it persists a
            # BoardEvent row so a client replaying /events/?after= learns about
            # schema changes it missed while disconnected (#1134).
            _broadcast.record_board_event(
                board_id, _broadcast.EVT_CUSTOM_FIELD_REORDERED,
                {"custom_fields": list(data)}, actor_id=request.user.id,
            )
        return Response(data)
