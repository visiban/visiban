"""SwimlaneViewSet — CRUD endpoints for swimlanes on a board."""

from django.db import IntegrityError, transaction
from django.db.models import Max
from rest_framework.generics import get_object_or_404
from rest_framework import serializers, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from drf_spectacular.utils import OpenApiResponse, extend_schema, extend_schema_view, inline_serializer

from accounts.permissions import TokenHasScope
from visiban.permissions import (
    MustNotHavePendingPasswordChange,
    MustNotHavePendingUsernameChange,
)
from visiban.request_shape import OFFSET_QUERY_PARAMETER, parse_offset, require_json_object
from groups.health import valid_health_status
from groups.health_history import history_page, record_health_change, record_if_changed
from groups.serializers import HealthHistorySerializer, HealthStatusChangeSerializer, HealthStatusWriteSerializer

from .. import broadcast as _broadcast
from ..services.health_compute import rollup_board_health
from ..models import (
    Board, BoardMembership, Card, Column, Swimlane, SwimlaneCustomFieldDefinition, SwimlaneHealthChange,
)
from ..permissions import SITE_ADMIN
from ..serializers import (
    SwimlaneSerializer, SwimlaneAdminSerializer, _swimlane_custom_field_prefetch,
    _PARKED_SWIMLANE_CUSTOM_FIELD_VALUES,
)
from ..services.board_order import (
    board_order_payload, last_order_changer, parse_board_order, parse_expected_order,
)
from ..services import lane_view as _lane_view
from ..services.card_links import announce_cards_removal
from ..services.custom_fields import apply_swimlane_custom_field_values
from ..services.lane_field_order import resolve_order_under_lock
from ..services.swimlane_team import eligible_ids, set_team, team_access, team_prefetch
from ._helpers import (
    CONTAINER_CHANGED_409, blocked_peers_of, get_board_for_user, lock_board_and_row_or_404,
    lock_board_row_or_404, lock_container_cascade, missing_limit_columns, publish_blocked_peers,
    require_present_or_404,
    validate_full_reorder_order,
)


def _refetch_swimlane(swimlane):
    """Re-read one swimlane with its custom field values prefetched (#1140).

    A swimlane that has just been written holds no prefetch cache, and the
    values may have been changed by ``apply_swimlane_custom_field_values`` after
    it was loaded. Serializing it directly would therefore either miss the
    change or lazily re-query per value. One targeted re-read keeps the
    broadcast payload correct and its query count fixed.
    """
    return _refetch_swimlanes([swimlane])[0]


def _refetch_swimlanes(swimlanes):
    """``_refetch_swimlane`` for several rows in one prefetch pass, in the order given (#3359)."""
    fresh = (
        Swimlane.objects
        .select_related("board", "health_status_changed_by").prefetch_related(_swimlane_custom_field_prefetch(), "track_exceptions", team_prefetch())
        .in_bulk([lane.pk for lane in swimlanes])
    )
    return [fresh.get(lane.pk, lane) for lane in swimlanes]


def _require_live_swimlane_definitions(field_pairs):
    """Answer 400 when a definition in ``field_pairs`` no longer exists.

    The swimlane create and update paths resolve ``custom_field_values``
    definitions at validation, before their transaction. Called once the
    board row is held: every swimlane definition delete takes the board row
    first (``lock_board_and_row_or_404``), so a definition read here stays
    until this transaction commits. A definition a delete already removed is
    reported exactly as the serializer reports an unknown definition, and
    nothing is written (#1602, #1632).
    """
    if not field_pairs:
        return
    wanted = {definition.pk for definition, _ in field_pairs}
    live = set(
        SwimlaneCustomFieldDefinition.objects.filter(pk__in=wanted).values_list(
            "pk", flat=True
        )
    )
    missing = sorted(wanted - live)
    if missing:
        raise ValidationError({
            "custom_field_values": [
                "Unknown swimlane custom field(s) for this board: "
                + ", ".join(str(pk) for pk in missing)
                + "."
            ]
        })


def _require_live_limit_columns(board, validated_data):
    """Answer 400 when a column named in ``limit_column_ids`` was deleted (#1150).

    The serializer resolved the ids before the transaction. Called once the
    board row is held: a column delete holds that row from the start of its
    cascade (``lock_container_cascade``), so a column read here stays until
    this save commits, and one a delete removed meanwhile is reported as the
    serializer reports an unknown id instead of being stored as a stale id the
    delete's cleanup (``prune_swimlane_limit_columns``) already ran past.
    """
    missing = missing_limit_columns(board.pk, validated_data.get("limit_column_ids"))
    if missing:
        raise ValidationError({
            "limit_column_ids": [
                "Unknown column(s) for this board: " + ", ".join(str(pk) for pk in missing) + "."
            ]
        })


# _set_collapsed_impl reads only is_collapsed (#1788); without this the schema
# documented the full swimlane body. Admin-only, so the response is always the
# admin serializer. Schema-only: no runtime effect.
#
# A factory, not one shared decorator, so the snake_case ``set_collapsed`` alias
# alone is marked ``deprecated`` in the schema (#1825): it is due for removal in
# 2.0 (#986 already sends the Deprecation header at runtime), while the
# canonical ``set-collapsed`` route is not deprecated.
def _set_collapsed_schema(**extra):
    return extend_schema(
        # A raw schema, not a serializer: spectacular turns every PATCH serializer
        # into an all-optional "Patched*" body, but the view answers 400 without
        # is_collapsed, so the body and field must be documented as required (the
        # body's own `required` flag is set by schema_hooks.require_declared_request_bodies).
        request={
            "application/json": {
                "type": "object",
                "properties": {
                    "is_collapsed": {
                        "type": "boolean",
                        "description": "The default collapsed state for every board member. Must be a boolean.",
                    },
                },
                "required": ["is_collapsed"],
            }
        },
        responses=SwimlaneAdminSerializer,
        **extra,
    )


_SET_COLLAPSED_SCHEMA = _set_collapsed_schema()
_SET_COLLAPSED_DEPRECATED_SCHEMA = _set_collapsed_schema(
    deprecated=True,
    description=(
        "Deprecated alias of `PATCH .../set-collapsed/`, removed in 2.0. Same body and "
        "responses. A successful (2xx) response also carries `Deprecation: true` and a "
        "`Link` header naming the canonical route; error responses do not."
    ),
)


@extend_schema_view(
    destroy=extend_schema(responses={204: None, 409: CONTAINER_CHANGED_409}),
)
class SwimlaneViewSet(viewsets.ModelViewSet):
    """CRUD endpoints for swimlanes on a board; write operations require admin role."""
    # ``?ordering=`` allow-list (#2619). Pinned to the serializer fields DRF's
    # fallback honored before this was explicit, so behavior is unchanged; a
    # serializer field added later is NOT sortable until it is listed here.
    # Never narrow it in a 1.x release (the parameter is public API); see
    # docs/api/index.md (Ordering) and each list endpoint.
    # ``contact_email`` and ``notes`` are sortable by board admins only, mirroring
    # the serializer split below (a sort order would otherwise leak the PII a
    # non-admin's payload omits). An unresolved role gets the restricted list.
    ORDERING_FIELDS_PUBLIC = [
        "id",
        "uid",
        "name",
        "position",
        "color",
        "is_collapsed",
        "created_at",
        "custom_field_values",
        "wip_limit",
        "weight_limit",
        "limit_enforcement",
        "limit_column_ids",
        "health_status",
        "computed_health_status",
        "health_computed_at",
        "health_computed_counts",
        "default_team",
        "health_status_changed_at",
        "health_status_changed_by",
        "health_status_note",
    ]
    ORDERING_FIELDS_ADMIN = [*ORDERING_FIELDS_PUBLIC, "contact_email", "notes"]

    @property
    def ordering_fields(self):
        if getattr(self, "swagger_fake_view", False):
            return self.ORDERING_FIELDS_ADMIN
        _, role = self._board_and_role()
        if role in (BoardMembership.Role.ADMIN, SITE_ADMIN):
            return self.ORDERING_FIELDS_ADMIN
        return self.ORDERING_FIELDS_PUBLIC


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

    def get_serializer_class(self):
        if getattr(self, "swagger_fake_view", False):
            # drf-spectacular has no request or board_pk (#1788). Without this
            # the lookup below raised KeyError and the schema lost every
            # swimlane request body. Writes are admin-only, so the admin
            # serializer is the one whose fields the write bodies document.
            return SwimlaneAdminSerializer
        # Admin and site_admin members see contact_email and notes; all others get the
        # public serializer which omits those fields to prevent viewer-role PII exposure.
        _, role = self._board_and_role()
        if role in (BoardMembership.Role.ADMIN, SITE_ADMIN):
            return SwimlaneAdminSerializer
        return SwimlaneSerializer

    _cached_board_role = None

    def _board_and_role(self):
        # Cache per-request to avoid redundant board fetches — DRF creates a
        # fresh viewset instance for each request, so the cache is safe.
        if self._cached_board_role is None:
            self._cached_board_role = get_board_for_user(
                self.kwargs["board_pk"], self.request.user
            )
        return self._cached_board_role

    def _board(self):
        return self._board_and_role()[0]

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        if getattr(self, "swagger_fake_view", False):
            return ctx  # schema generation: no board_pk to resolve (#1788)
        # SwimlaneCustomFieldValuesField resolves submitted definition ids
        # scoped to this board and fails closed without it (#1140).
        ctx["board"] = self._board()
        return ctx

    def get_queryset(self):
        # Prefetch the custom field values and their definitions (#1140).
        # Without this, serializing N swimlanes costs 1 + 2N queries: the
        # serializer reads `is_admin_only` off each value's definition to decide
        # whether a non-admin may see it. Ordering lives in the Prefetch
        # queryset rather than Meta.ordering so only the read path pays the
        # join — same reasoning as _card_queryset().
        if getattr(self, "swagger_fake_view", False):
            return Swimlane.objects.none()  # schema generation (#1788)
        return Swimlane.objects.filter(board=self._board()).select_related("board", "health_status_changed_by").prefetch_related(
            _swimlane_custom_field_prefetch(), "track_exceptions", team_prefetch()
        )

    def create(self, request, *args, **kwargs):
        """POST: the admin check runs before the body is validated (#2009).

        DRF validates the serializer before ``perform_create``, so a caller below
        admin sending an invalid body got a ``400`` instead of the ``403`` a valid
        one gets. The role is cached per request, so ``perform_create``'s own
        check costs nothing; an access-less caller still gets the ``404`` from
        ``_board_and_role``.
        """
        _, role = self._board_and_role()
        if role not in (BoardMembership.Role.ADMIN, SITE_ADMIN):
            raise PermissionDenied
        return super().create(request, *args, **kwargs)

    def perform_create(self, serializer):
        board, role = self._board_and_role()
        if role not in (BoardMembership.Role.ADMIN, SITE_ADMIN):
            raise PermissionDenied
        # Not a model field — pop before save() so ModelSerializer.create() does
        # not try to pass it to Swimlane.objects.create().
        field_pairs = serializer.validated_data.pop("custom_field_values", None)
        # Applied below by the team service (#2211), not by ModelSerializer.
        team_ids = serializer.validated_data.pop("default_team", None)
        try:
            # Lock the board row for the same reason as ColumnViewSet.perform_create —
            # concurrent swimlane creation could race on Max(position).
            with transaction.atomic():
                lock_board_row_or_404(board)
                # Re-read the definitions under the board row (#1632): they
                # were resolved before the lock, and a definition DELETE that
                # committed meanwhile otherwise failed the value rows' deferred
                # foreign key at COMMIT, which the IntegrityError handler
                # below misreported as a name collision. Every definition
                # delete takes the board row first, so none can commit after
                # this read.
                _require_live_swimlane_definitions(field_pairs)
                _require_live_limit_columns(board, serializer.validated_data)
                resolve_order_under_lock(board, serializer.validated_data)
                _max = board.swimlanes.aggregate(m=Max("position"))["m"]
                max_pos = 0 if _max is None else _max + 1
                swimlane = serializer.save(board=board, position=max_pos)
                # #2584: a lane created with its own enforcement is audited.
                from ..services.setting_changes import record_swimlane_enforcement_change
                record_swimlane_enforcement_change(
                    swimlane=swimlane, actor=self.request.user, old_value=None,
                )
                if team_ids:
                    set_team(swimlane, team_ids, eligible_ids(board))
                if field_pairs:
                    apply_swimlane_custom_field_values(
                        swimlane=swimlane, pairs=field_pairs, actor=self.request.user
                    )
                # A lane created with a pin records it (#2248): from none,
                # no note (only the confirm action carries one).
                record_if_changed(
                    swimlane, change_model=SwimlaneHealthChange, from_status=None, user=self.request.user,
                )
                if serializer.validated_data.get("health_status"):
                    # A lane created with a pin feeds an auto board's roll-up
                    # at once, as a PATCH of the pin does (#2245); the board
                    # row is locked above. No-op when auto is off.
                    rollup_board_health(board)
                # Broadcast uses the public serializer — contact_email, notes, and
                # is_admin_only custom field values must not be sent to viewer-role
                # members who are connected via WebSocket.
                swimlane_data = SwimlaneSerializer(_refetch_swimlane(swimlane)).data
                board_id = board.id
                _broadcast.record_board_event(board_id, _broadcast.EVT_SWIMLANE_CREATED, swimlane_data, actor_id=self.request.user.id)
        except IntegrityError:
            # Belt and braces for the race the serializer's validate() cannot fully
            # close (two concurrent creates can both pass validation before either
            # commits): the unique_together(board, name) constraint caught it, so
            # report it the way the serializer would have rather than as a 500.
            raise ValidationError(
                {"name": "A swimlane with this name already exists on this board."}
            ) from None

    def update(self, request, *args, **kwargs):
        """PUT/PATCH: the admin check runs before the body is validated (#2009).

        DRF validates the serializer before ``perform_update``, so a caller below
        admin sending an invalid body got a ``400`` instead of the ``403`` a valid
        one gets. The role is cached per request, so ``perform_update``'s own
        check costs nothing; an access-less caller still gets the ``404`` from
        ``_board_and_role``.
        """
        _, role = self._board_and_role()
        if role not in (BoardMembership.Role.ADMIN, SITE_ADMIN):
            raise PermissionDenied
        return super().update(request, *args, **kwargs)

    def perform_update(self, serializer):
        board, role = self._board_and_role()
        if role not in (BoardMembership.Role.ADMIN, SITE_ADMIN):
            raise PermissionDenied
        field_pairs = serializer.validated_data.pop("custom_field_values", None)
        team_ids = serializer.validated_data.pop("default_team", None)
        try:
            with transaction.atomic():
                # Board row, then the swimlane (#1602; see
                # lock_board_and_row_or_404).
                lock_board_and_row_or_404(board, Swimlane, serializer.instance.pk)
                # Reload under the lock (see ColumnViewSet.perform_update):
                # a rename queued behind a reorder must keep the new position.
                serializer.instance.refresh_from_db()
                # The definitions were resolved before the lock; one a
                # concurrent delete removed while this request queued answers
                # 400 and nothing is written.
                _require_live_swimlane_definitions(field_pairs)
                _require_live_limit_columns(board, serializer.validated_data)
                resolve_order_under_lock(board, serializer.validated_data)
                old_name = serializer.instance.name
                old_enforcement = serializer.instance.limit_enforcement
                # Read after the refresh under the lock, so concurrent writers
                # record a consistent from -> to chain (#2248).
                old_health = serializer.instance.health_status
                swimlane = serializer.save()
                # PATCH/PUT record only a change, never a note or a
                # same-value reconfirm: that is the confirm action's (#2242).
                record_if_changed(
                    swimlane, change_model=SwimlaneHealthChange, from_status=old_health, user=self.request.user,
                )
                # #2584: audited like the board's enforce_* toggles.
                from ..services.setting_changes import record_swimlane_enforcement_change
                record_swimlane_enforcement_change(
                    swimlane=swimlane, actor=self.request.user, old_value=old_enforcement,
                )
                if team_ids is not None:
                    # Re-checked under the board lock: a member removed while
                    # this request queued is not written back (#2211).
                    set_team(swimlane, team_ids, eligible_ids(board))
                    # The response body reads team_members; drop the stale
                    # prefetch from get_queryset() (DRF resets it only after
                    # perform_update returns, and the body is built after that).
                    getattr(swimlane, "_prefetched_objects_cache", {}).pop("team_members", None)
                # A parent's lane name shows on each child (#2416): one
                # coalesced, ids-only ping per child board, on commit.
                if swimlane.name != old_name:
                    from ..services.card_links import announce_parent_container_renamed
                    announce_parent_container_renamed(
                        board, swimlane_id=swimlane.pk, actor_id=self.request.user.id,
                    )
                if field_pairs:
                    apply_swimlane_custom_field_values(
                        swimlane=swimlane, pairs=field_pairs, actor=self.request.user
                    )
                    # get_queryset() prefetches custom_field_values with
                    # to_attr (#1223), and DRF's UpdateModelMixin.update()
                    # only resets the *standard* `_prefetched_objects_cache`
                    # after perform_update() returns — it knows nothing about
                    # a to_attr list, which would otherwise go on serving the
                    # pre-write values in this same request's response body
                    # (the deferred broadcast below is unaffected: it already
                    # re-fetches via _refetch_swimlane()).
                    swimlane.__dict__.pop(_PARKED_SWIMLANE_CUSTOM_FIELD_VALUES, None)
                # Same broadcast-safety constraint as perform_create.
                swimlane_data = SwimlaneSerializer(_refetch_swimlane(swimlane)).data
                board_id = swimlane.board_id
                _broadcast.record_board_event(board_id, _broadcast.EVT_SWIMLANE_UPDATED, swimlane_data, actor_id=self.request.user.id)
                if "health_status" in serializer.validated_data:
                    # A lane pin feeds an auto board's roll-up (#2245); the
                    # board row is already locked above. No-op when auto is off.
                    rollup_board_health(board)
        except IntegrityError:
            # Same race as perform_create.
            raise ValidationError(
                {"name": "A swimlane with this name already exists on this board."}
            ) from None

    def _require_lane_admin(self):
        """Board admins and site admins only; anyone without board access got 404 already."""
        _, role = self._board_and_role()
        if role not in (BoardMembership.Role.ADMIN, SITE_ADMIN):
            raise PermissionDenied

    @extend_schema(
        summary="Set or confirm a swimlane's health status",
        description=(
            "The explicit set-or-confirm action for a lane pin (#2248), as POST "
            "/boards/{id}/health-status/ is for the board. Records a history row even "
            "when the status is unchanged (a reconfirm, which refreshes "
            "health_status_changed_at and so the review cue), and is the only writer "
            "that stores a note. status null clears the pin; clearing when no pin is "
            "set is a 400. Board admins only. Broadcasts swimlane.updated. Response: "
            "the lane, as GET /boards/{board_pk}/swimlanes/{id}/."
        ),
        request=HealthStatusWriteSerializer,
        responses={200: SwimlaneAdminSerializer},
    )
    @action(detail=True, methods=["post"], url_path="health-status")
    def health_status(self, request, board_pk=None, pk=None):
        # Admin check before the body is validated (#2009); get_object() then
        # scopes the lane to this board (a lane of another board is a 404).
        self._require_lane_admin()
        lane = self.get_object()
        body = HealthStatusWriteSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        status_value = body.validated_data["status"]
        note = body.validated_data.get("note")
        board = self._board()
        with transaction.atomic():
            # Board row, then the lane (#1602), as every lane write; ``from``
            # is read from the locked, refreshed row.
            lock_board_and_row_or_404(board, Swimlane, lane.pk)
            lane.refresh_from_db()
            current = valid_health_status(lane.health_status)
            if status_value is None and current is None:
                raise ValidationError({"status": ["Nothing set here to confirm."]})
            record_health_change(
                lane, change_model=SwimlaneHealthChange, from_status=current,
                to_status=status_value, user=request.user, note=note,
            )
            if current != status_value:
                # A pin feeds an auto board's roll-up (#2245); no-op when auto is off.
                rollup_board_health(board)
            fresh = _refetch_swimlane(lane)
            # Public serializer for the broadcast (viewer-role recipients).
            _broadcast.record_board_event(
                board.id, _broadcast.EVT_SWIMLANE_UPDATED, SwimlaneSerializer(fresh).data,
                actor_id=request.user.id,
            )
        return Response(SwimlaneAdminSerializer(fresh, context=self.get_serializer_context()).data)

    @extend_schema(
        summary="List a swimlane's health status changes",
        # A collection, so not the generated *_retrieve name (#1874).
        operation_id="api_v1_swimlanes_health_history_list",
        description=(
            "The lane's health status changes (#2248), newest first, at most 20; "
            "has_more is true when older ones exist. kind manual is a pin set or "
            "reconfirm (from_status equals to_status), kind computed a change of the "
            "auto status (changed_by null, reason set). Any board role may read."
        ),
        parameters=[OFFSET_QUERY_PARAMETER],
        responses={200: HealthHistorySerializer},
    )
    @action(detail=True, methods=["get"], url_path="health-history", pagination_class=None)
    def health_history(self, request, board_pk=None, pk=None):
        # get_object() is scoped to this board, which _board_and_role() only
        # resolves for a caller with access: anyone else gets 404 (IDOR).
        lane = self.get_object()
        rows, has_more = history_page(SwimlaneHealthChange.objects.filter(swimlane=lane), parse_offset(request))
        return Response({
            "results": HealthStatusChangeSerializer(rows, many=True).data,
            "has_more": has_more,
        })

    def perform_destroy(self, instance):
        board, role = self._board_and_role()
        if role not in (BoardMembership.Role.ADMIN, SITE_ADMIN):
            raise PermissionDenied
        board_id = instance.board_id
        swimlane_uid = instance.uid
        with transaction.atomic():
            # Lock the swimlane's cards, then every column of the board,
            # before Django collects the cascade (#1599, #1602): a card child
            # write, or a card created or moved into the swimlane (through any
            # column), that commits mid-cascade otherwise fails this delete's
            # deferred FK check at COMMIT (500). See lock_cards_for_cascade.
            lock_container_cascade(
                instance.cards.all(),
                entry_columns=Column.objects.filter(board_id=instance.board_id),
                boards=Board.objects.filter(pk=instance.board_id),
            )
            # Queued behind a board delete or another delete of this
            # swimlane: answer 404 and emit nothing (see columns.py).
            require_present_or_404(
                Board.objects.filter(pk=instance.board_id),
                Swimlane.objects.filter(pk=instance.pk),
            )
            # Surviving cards the swimlane's cards blocked (#1634; see
            # columns.py): collected before the delete removes the relations.
            peers = blocked_peers_of(Card.objects.filter(swimlane_id=instance.pk))
            # Parent/child links CASCADE too (#1104): record the unlink on each
            # surviving peer and ping its board, while the link rows still exist.
            announce_cards_removal(Card.objects.filter(swimlane_id=instance.pk), actor=self.request.user)
            # #3117: the lane's "not applicable" exceptions CASCADE with it, a
            # change to each stage that tracks one of those fields.
            from ..services.setting_changes import (
                lane_exception_column_ids, record_column_cascade_changes, snapshot_column_cascade,
            )

            column_audit = snapshot_column_cascade(lane_exception_column_ids(board_id, [instance.pk]))
            instance.delete()
            record_column_cascade_changes(snapshot=column_audit, actor=self.request.user)
            _broadcast.record_board_event(board_id, _broadcast.EVT_SWIMLANE_DELETED, {"swimlane_uid": swimlane_uid}, actor_id=self.request.user.id)
            # The lane's cards cascaded away, so child-board column counts on
            # parents' Children mode dropped (#2849), throttled.
            from ..services.card_links import announce_child_board_counts_changed
            announce_child_board_counts_changed(board, actor_id=self.request.user.id)
            # The deleted lane no longer counts toward an auto board's roll-up (#2245).
            rollup_board_health(board)
            publish_blocked_peers(peers, self.request, boards=[board])

    @extend_schema(
        responses={200: inline_serializer(
            "SwimlaneDefaultTeamAccess",
            fields={"members": serializers.ListField(child=serializers.DictField())},
        )},
        description=(
            "Default team members who can't be assigned on a child board this lane "
            "feeds (#2211, since 1.3): `{members: [{id, boards: [{id, name}], "
            "hidden_count}]}`, one entry per such member. The child boards are those "
            "the lane's parent cards have children on, plus the board's default child "
            "board. Names are given only for boards the caller can open; the rest are "
            "counted in `hidden_count`. Read-only. Minimum role: admin."
        ),
    )
    @action(detail=True, methods=["get"], url_path="default-team-access", pagination_class=None)
    def default_team_access(self, request, board_pk=None, pk=None):
        """The Edit swimlane warning for team members skipped on new children (#2211)."""
        board, role = self._board_and_role()
        if role not in (BoardMembership.Role.ADMIN, SITE_ADMIN):
            raise PermissionDenied
        swimlane = get_object_or_404(Swimlane.objects.prefetch_related(team_prefetch()), pk=pk, board=board)
        return Response(team_access(swimlane, request.user))

    @_SET_COLLAPSED_SCHEMA
    @action(detail=True, methods=["patch"], url_path="set-collapsed")
    def set_collapsed_kebab(self, request, board_pk=None, pk=None):
        """Canonical kebab-case alias for the swimlane is_collapsed toggle (#816).

        All new callers should use ``PATCH /swimlanes/<pk>/set-collapsed/``.
        The snake_case route ``set_collapsed`` below is kept as a deprecated
        alias and scheduled for removal in 2.0; both routes share the exact
        same implementation.
        """
        return self._set_collapsed_impl(request, pk)

    @_SET_COLLAPSED_DEPRECATED_SCHEMA
    @action(detail=True, methods=["patch"], url_path="set_collapsed")
    def set_collapsed(self, request, board_pk=None, pk=None):
        """Deprecated snake_case alias for ``set-collapsed`` (#816).

        Retained to preserve the 1.0 URL contract. The canonical kebab-case
        path is ``set-collapsed``; the snake_case form will be removed in 2.0
        after one full minor-release deprecation window.

        Emits ``Deprecation: true`` plus a ``Link`` header pointing at the
        canonical kebab-case route (RFC 8594 / RFC 8288, #986) so operators
        and proxies can audit deprecated traffic before the 2.0 removal.
        """
        response = self._set_collapsed_impl(request, pk)
        response["Deprecation"] = "true"
        # Replace exactly the route segment so we don't accidentally rewrite
        # any future path component that happens to contain "set_collapsed".
        canonical_path = request.path.replace("/set_collapsed/", "/set-collapsed/", 1)
        response["Link"] = f'<{request.build_absolute_uri(canonical_path)}>; rel="successor-version"'
        return response

    def _set_collapsed_impl(self, request, pk):
        """Set the default is_collapsed state on a swimlane (admin-only).

        ``is_collapsed`` is persisted on the model and changes the default
        board view for every member, so it is classified as board-structure
        management — an admin privilege per the RBAC role matrix.

        Broadcasts a ``swimlane.updated`` event via ``transaction.on_commit``
        so connected clients can reflect the new collapsed state in real time.
        """
        board, role = self._board_and_role()
        if role not in (BoardMembership.Role.ADMIN, SITE_ADMIN):
            raise PermissionDenied("Only board admins can modify swimlane display state.")
        swimlane = get_object_or_404(Swimlane, pk=pk, board=board)
        is_collapsed = require_json_object(request).get("is_collapsed")
        if not isinstance(is_collapsed, bool):
            raise ValidationError({"is_collapsed": "This field must be a boolean."})
        swimlane.is_collapsed = is_collapsed
        with transaction.atomic():
            # Board row, then the swimlane (#1602): queued behind a delete,
            # this answers 404 rather than a 500 from save(update_fields=...).
            lock_board_and_row_or_404(board, Swimlane, swimlane.pk)
            swimlane.save(update_fields=["is_collapsed"])
            # Fetched once and reused for both the broadcast payload and the
            # response: get_serializer() picks the admin/public class by role,
            # which needs no second query.
            fresh = _refetch_swimlane(swimlane)
            swimlane_data = SwimlaneSerializer(fresh).data
            board_id = swimlane.board_id
            _broadcast.record_board_event(board_id, _broadcast.EVT_SWIMLANE_UPDATED, swimlane_data, actor_id=self.request.user.id)
        return Response(self.get_serializer(fresh).data)

    @extend_schema(
        summary="Reorder swimlanes",
        description=(
            "Admin only. Accepts this board's full set of swimlane IDs, with no "
            "duplicates, in the desired order, and returns the reordered list. "
            "`order` must be exactly this board's current swimlane IDs — a "
            "partial list, a duplicate, an ID from another board, or an empty "
            "list on a non-empty board is rejected with `400` (#1302, same rule "
            "as checklist-item reorder, #1292)."
        ),
        request=inline_serializer(
            name="SwimlaneReorder",
            fields={
                "order": serializers.ListField(
                    child=serializers.IntegerField(),
                    help_text="This board's swimlane IDs, all of them, no duplicates, in the desired display order.",
                ),
                "expected_order": serializers.ListField(
                    child=serializers.IntegerField(), required=False, allow_null=True,
                    help_text=(
                        "Optional (#2699). The board order, every swimlane ID in position order, that the "
                        "client built its preview from. When it no longer matches, nothing is written and "
                        "the response is `409` with code `board_order_changed`."
                    ),
                ),
                "board_order": inline_serializer(
                    name="SwimlaneReorderBoardOrder",
                    required=False,
                    allow_null=True,
                    help_text=(
                        "Optional (#2699). Why the order changed, recorded on the `swimlane.reordered` "
                        "event as `board_order` with `lanes_moved`, `previous_order`, `actor_name` and `actor_id`."
                    ),
                    fields={
                        "reason": serializers.ChoiceField(choices=["sort", "undo", "restore", "manual"]),
                        "sort_field": serializers.CharField(
                            required=False, allow_null=True, max_length=200,
                            help_text=(
                                "Required when reason is `sort`. Null when the sort used an admin-only "
                                "lane field (#2886): Activity then reads \"sorted by a field\"."
                            ),
                        ),
                        "card_filters": serializers.ListField(
                            child=serializers.CharField(max_length=200), required=False, max_length=20,
                            help_text="Card filters that shaped a card-based sort key, as labels.",
                        ),
                    },
                ),
            },
        ),
        # Always the public serializer regardless of caller role — contact_email/notes
        # (admin-only fields) are never included in the reorder response or broadcast.
        responses={
            200: SwimlaneSerializer(many=True),
            409: OpenApiResponse(
                description=(
                    "`board_order_changed` — `expected_order` no longer matches the board order. "
                    "Nothing was written. The body names who changed it (`changed_by`, may be null) "
                    "and carries the current `swimlanes`."
                ),
                response=inline_serializer(
                    name="SwimlaneReorderConflict",
                    fields={
                        "code": serializers.CharField(),
                        "detail": serializers.CharField(),
                        "changed_by": serializers.CharField(allow_null=True),
                        "swimlanes": SwimlaneSerializer(many=True),
                    },
                ),
            ),
        },
    )
    @action(detail=False, methods=["post"], pagination_class=None)
    def reorder(self, request, board_pk=None):
        """Reorder swimlanes by accepting the full list of swimlane IDs in the desired order (admin only)."""
        board, role = self._board_and_role()
        if role not in (BoardMembership.Role.ADMIN, SITE_ADMIN):
            raise PermissionDenied
        body = require_json_object(request)
        order = body.get("order", [])
        # Optional "Save as board order" inputs (#2699); absent = today's drag reorder.
        expected_order = parse_expected_order(body)
        board_order_meta = parse_board_order(body)
        with transaction.atomic():
            # Lock the board row before reading the current swimlane set and
            # updating positions, so a concurrent create/delete/reorder can't
            # slip in between the full-set check below and the position writes
            # it authorizes, and so two concurrent reorder requests can't
            # interleave their UPDATE statements into an inconsistent position
            # sequence (#1302).
            #
            # FOR NO KEY UPDATE, not FOR UPDATE (#1150), the column reorder's
            # mode (#1566): a move checked against a swimlane limit holds that
            # swimlane row (FOR NO KEY UPDATE) and then needs FOR KEY SHARE on
            # this board row for its CardMovement insert. FOR UPDATE here
            # would block that while this reorder waits on the swimlane row:
            # a deadlock. FOR NO KEY UPDATE still conflicts with every other
            # board-row writer and a second reorder.
            lock_board_row_or_404(board, no_key=True)
            # Read under the board-row lock, so the conflict check below and
            # the write it allows see the same order (#2699).
            previous_order = list(
                Swimlane.objects.filter(board=board).order_by("position", "id").values_list("id", flat=True)
            )
            existing_ids = set(previous_order)
            if expected_order is not None and expected_order != previous_order:
                # The board order changed since the client built its preview:
                # refuse once and hand back the current order, so the admin
                # decides again on what is really there (#2699).
                current = SwimlaneSerializer(
                    board.swimlanes.order_by("position").select_related("board", "health_status_changed_by").prefetch_related(
                        _swimlane_custom_field_prefetch(), "track_exceptions", team_prefetch()
                    ),
                    many=True,
                ).data
                return Response(
                    {
                        "code": "board_order_changed",
                        "detail": "The board order changed since this preview was built.",
                        "changed_by": last_order_changer(board.id),
                        "swimlanes": list(current),
                    },
                    status=409,
                )
            order_ints = validate_full_reorder_order(
                order, existing_ids, item_label="swimlane", scope_label="this board",
            )
            # Before the swimlane rows: see its docstring for the lock order (#2705).
            _lane_view.note_reorder(
                board, request.user, previous_order, order_ints, has_reason=board_order_meta is not None,
            )
            # bulk_update replaces N single-row UPDATEs with one query regardless of
            # swimlane count.  Swimlane has no unique_together on position so a single
            # pass is safe (contrast with ColumnViewSet.reorder which needs two passes).
            lanes = list(Swimlane.objects.filter(board=board, pk__in=order_ints).only("id", "position"))
            id_to_lane = {sl.pk: sl for sl in lanes}
            # The `if swimlane_id in id_to_lane` guard is belt-and-braces, not
            # load-bearing — see the matching comment in ColumnViewSet.reorder.
            for pos, swimlane_id in enumerate(order_ints):
                if swimlane_id in id_to_lane:
                    id_to_lane[swimlane_id].position = pos
            Swimlane.objects.bulk_update(list(id_to_lane.values()), ["position"])
            lanes_data = SwimlaneSerializer(
                board.swimlanes.order_by("position").select_related("board", "health_status_changed_by").prefetch_related(
                    _swimlane_custom_field_prefetch(), "track_exceptions", team_prefetch()
                ),
                many=True,
            ).data
            board_id = board.id
            payload = {"swimlanes": list(lanes_data)}
            if board_order_meta is not None:
                # Additive payload field (#2699): why the order changed and the
                # order it replaced, for Activity and a later restore.
                payload["board_order"] = board_order_payload(
                    board_order_meta, previous_order, order_ints, request.user,
                )
            # One event row and one deferred broadcast (record_board_event
            # registers the publish with transaction.on_commit).
            _broadcast.record_board_event(
                board_id, _broadcast.EVT_SWIMLANE_REORDERED, payload,
                actor_id=request.user.id,
            )
        return Response(lanes_data)
