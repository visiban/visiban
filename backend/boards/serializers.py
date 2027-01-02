import datetime
import decimal
import functools
import json
import math
import re
import zoneinfo

from django.conf import settings
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import models as _db_models
from django.db.models import Count, F, IntegerField, Manager, OuterRef, Prefetch, Q, Subquery
from django.db.models.functions import Coalesce, Concat, NullIf
from django.utils.dateparse import parse_date
from django.utils import timezone
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import OpenApiParameter, extend_schema_field, extend_schema_serializer
from rest_framework import serializers

from accounts.models import User
from accounts.serializers import BoardUserSerializer
from visiban import field_enforcement
from visiban.colors import ColorValidationMixin
from visiban.invite_email import InviteEmailField
from visiban.parsers import first_lone_surrogate
from visiban.request_shape import MAX_DB_INT, id_in_db_range, is_json_id
from visiban.query_fallbacks import note_fallback
from visiban.exceptions import CodedValidationError
from visiban.utils import MAX_ALLOWED_PRIORITIES_LENGTH, check_allowed_priorities_length
# Module-level (not lazy) so ``@extend_schema_field`` can reference it at class-body
# evaluation time — see BoardSerializer.get_group_detail. No import cycle: neither
# groups.serializers nor groups.models imports anything from boards (groups.views
# does, but lazily, inside its methods).
from groups.health import HealthStatus, review_due_at, valid_health_status
from groups.serializers import (
    HEALTH_HISTORY_FIELDS, HEALTH_REVIEW_DAYS_HELP, HEALTH_REVIEW_FIELDS, HEALTH_STATUS_HELP, GroupBriefSerializer, HealthStatusFieldsMixin, HealthStatusListSerializer,
)

from .services import lane_field_tiers
from .services.class_limits import is_class_field
from .services.computed_values import definition_version
from .services.staleness import MSG_ZERO_BOARD as _STALENESS_MSG_ZERO_BOARD
from .broadcast import (
    EVT_SWIMLANE_CREATED,
    EVT_SWIMLANE_REORDERED,
    EVT_SWIMLANE_UPDATED,
    without_admin_only_board_fields,
)
from .permissions import (
    GROUP_ANCESTOR_SELECT_RELATED,
    LANE_FIELD_DEFINITION_EVENTS,
    MODERATOR_BEARING_EVENTS,
    SITE_ADMIN,
    get_board_roles,
    invite_field_visible,
    moderator_field_visible,
    site_admin_field_visible,
    site_admin_roster_visible,
    without_actor_scoped_fields,
    without_admin_only_lane_threshold_config,
    without_admin_only_lane_thresholds,
)

from .card_signals import is_waiting, signal_today, waiting_until_range
from .card_sections import CHILD_CARDS_MIRROR_MSG, board_card_sections, card_sections_error, stored_card_sections
from .models import (
    THRESHOLD_DEFAULTS,
    Board, BlockCategory, BoardEvent, BoardExportLog, BoardInviteLink, BoardPreviewLog, BoardMembership, BoardPresetId, BoardTemplate, Column,
    ColumnEntryRequirement, Swimlane, Label, Card,
    CardMovement, CardParentLink, CardComment, CardActivity, CardAttachment, CardReference, CardBlock, CardChecklist, CardExternalRef,
    CardRelation, CardDimensionPlan, CustomFieldDefinition, CustomFieldSet, CustomFieldValue, SavedFilter,
    SwimlaneCustomFieldDefinition, SwimlaneCustomFieldValue, ComputedValueDefinition,
    CardGateTransition, StageTrack, SubColumn,
    validate_external_ref_ref, validate_external_ref_url,
)
from .custom_field_types import (
    CHOICE_COLOR_KEYS, CHOICE_TYPES, DIMENSION_RESOLUTIONS, KEEPS_STORED_TYPES, canonical_multi_select,
    encode_multi_select,
    parse_multi_select,
)
from .services.person_fields import PersonPool
from .column_policy import (
    POLICY_CRITERION_MAX_LENGTH, POLICY_MAX_CRITERIA, POLICY_MODES, PolicyError,
    normalize_policy,
)


class BoardTemplateSerializer(serializers.ModelSerializer):
    # Declared explicitly, rather than left to the auto-generated JSONField,
    # so drf-spectacular publishes an array-of-objects schema instead of an
    # untyped one (#1294). This view is read-only in practice
    # (BoardTemplateListView.get is the only caller), so the override changes
    # documentation only, never behavior.
    columns_json = serializers.ListField(
        child=serializers.DictField(),
        help_text=(
            "Ordered list of column dicts: [{name, color, position}]. A column "
            "may also carry optional sub_columns (a list of names), tracks "
            "(a list of dimension field names), staleness_threshold_days "
            "(1-36500, or null for the board default), never_stale (boolean) and "
            "last_sub_column_is_work (boolean)."
        ),
    )

    class Meta:
        model = BoardTemplate
        fields = [
            "id", "name", "slug", "description", "icon",
            "lane_label", "lane_placeholder", "columns_json",
            "sort_order",
        ]


# Context key a ``member.*`` broadcast writer sets to get the unfiltered
# ``BoardMembershipSerializer`` row (#1075). See that serializer's
# ``to_representation`` for why the absent-context case strips instead.
BROADCAST_PAYLOAD_CONTEXT_KEY = "broadcast_payload"


class BoardMembershipSerializer(serializers.ModelSerializer):
    user = BoardUserSerializer(read_only=True)
    # The member's instance-level site-admin flag (#1290). A sibling of
    # ``role`` rather than a field on the nested ``user``, because
    # BoardUserSerializer is embedded in every board payload (assignees,
    # comment authors, ...) and must stay limited to its public fields.
    # Stripped below for viewers below admin — see site_admin_field_visible().
    # Reading it costs no query: ``user`` is already loaded for BoardUserSerializer.
    # Not read_only, for the same reason as the roster serializer below:
    # drf-spectacular marks every read-only field required, and this one is
    # omitted for callers who are not site admins (#1706) and for viewers
    # below admin. The serializer is only used to render output.
    is_site_admin = serializers.BooleanField(
        source="user.is_site_admin", required=False,
        help_text="Whether the member is a site administrator. Present only "
                  "when the requesting user is a site admin; omitted from the "
                  "add and update response for every other caller.",
    )

    class Meta:
        model = BoardMembership
        fields = ["id", "user", "role", "is_moderator", "is_site_admin", "joined_at"]

    def to_representation(self, instance):
        """Strip ``is_moderator`` from the response when the requesting user is
        not an admin/site_admin and not the row's own subject (#920/#1173).

        Moderator status is an internal trust tier — admins promote a member to
        moderator so they can edit/delete other members' content.  Exposing the
        flag to viewers and members reveals organisational signal that should
        not be visible at those roles, on rows that belong to someone else.
        Admin reads (members panel, member POST response) keep the field on
        every row; a non-admin sees it only on their own row — the same rule
        ``moderator_field_visible()`` applies for ``BoardFullSerializer``,
        ``BoardConsumer``, and ``BoardEventSerializer`` (#1191). The REST
        caller (the admin-only members POST endpoint, ``views/boards.py``)
        always resolves ``role`` to admin/site_admin before instantiating this
        serializer, so the self-row branch is inert there today — but a future
        non-admin-readable caller gets the correct behavior for free rather
        than restating the tuple check.

        The serializer reads the role from ``context["role"]`` (set by the
        view) or falls back to ``get_board_role`` when a request and board are
        available in context. A role that cannot be resolved **fails closed**
        (#1075): both flags are stripped (bar the self-row case, which also
        needs a known viewer), so a serializer built without context shows
        less, never more. Until #1075 an unresolved role kept both flags, which
        made every context-less caller a reveal the reviewer had to know about.

        Broadcast payloads are the one place the unfiltered row is wanted: a
        ``member.added`` / ``member.updated`` payload has no recipient, so the
        board consumer and the change feed strip it per reader (#978, Rule 8).
        Those writers say so explicitly with ``BROADCAST_PAYLOAD_CONTEXT_KEY``
        rather than by leaving the context empty, so the absent-input case and
        the deliberate unfiltered case can no longer be confused.
        """
        data = super().to_representation(instance)
        if self.context.get(BROADCAST_PAYLOAD_CONTEXT_KEY) is True:
            return data
        from .permissions import get_board_role
        role = self.context.get("role")
        request = self.context.get("request")
        board = self.context.get("board")
        if role is None and request and board and request.user.is_authenticated:
            role = get_board_role(request.user, board)
        viewer_id = request.user.id if request and request.user.is_authenticated else None
        if not moderator_field_visible(role, viewer_id, instance.user_id):
            data.pop("is_moderator", None)
        if not site_admin_field_visible(role):
            data.pop("is_site_admin", None)
        return data



# Change-feed event types whose stored payload embeds ``SwimlaneSerializer``
# output, and so a ``custom_field_values`` list (#1677): one lane for created /
# updated, ``{"swimlanes": [lane, ...]}`` for reordered.
SWIMLANE_VALUE_BEARING_EVENTS = frozenset({
    EVT_SWIMLANE_CREATED, EVT_SWIMLANE_UPDATED, EVT_SWIMLANE_REORDERED,
})


@functools.cache
def _available_time_zones():
    """The tz database's zone keys, read once per process (#2051): the call scans the filesystem.

    ``localtime`` and ``posixrules`` are subtracted because the scan returns
    whatever files sit under the system zoneinfo directory: Debian-based images
    ship ``/usr/share/zoneinfo/localtime`` (a link to the host zone), which a
    macOS dev box lacks, so the bare set accepted ``localtime`` only in CI. They
    are not IANA zone names and would silently mean "the server's zone".
    """
    return zoneinfo.available_timezones() - {"localtime", "posixrules"}


def _is_allowed_definition_id(value, allowed):
    """True if *value* is an int definition id in *allowed*.

    Stored rows are replayed in whatever shape they were written, so a
    non-int (including an unhashable list or dict, or a bool) is dropped
    rather than looked up.
    """
    return isinstance(value, int) and not isinstance(value, bool) and value in allowed


def _redact_swimlane_values(lane, allowed):
    """Return *lane* keeping only ``custom_field_values`` entries in *allowed*.

    Any other shape (non-dict lane, non-list values, malformed entry) is
    returned unchanged or, for an entry, dropped — never raised on, since the
    feed replays rows of whatever shape was stored at write time.
    """
    if not isinstance(lane, dict):
        return lane
    values = lane.get("custom_field_values")
    if not isinstance(values, list):
        return lane
    kept = [
        entry for entry in values
        if isinstance(entry, dict) and _is_allowed_definition_id(entry.get("field_definition"), allowed)
    ]
    if len(kept) == len(values):
        return lane
    return {**lane, "custom_field_values": kept}


def _redact_swimlane_event_values(payload, allowed):
    """Apply :func:`_redact_swimlane_values` to a swimlane event payload."""
    if isinstance(payload, dict) and isinstance(payload.get("swimlanes"), list):
        return {
            **payload,
            "swimlanes": [_redact_swimlane_values(lane, allowed) for lane in payload["swimlanes"]],
        }
    return _redact_swimlane_values(payload, allowed)


class BoardEventSerializer(serializers.ModelSerializer):
    """One row of a board's change feed (#1114).

    ``data`` is returned verbatim — it is the same object the WebSocket frame
    carried, which is the whole point of the feed: a consumer that reconnects
    replays rows through the identical handler it uses for live frames, with no
    second representation to reconcile.

    ``actor_id`` is a plain integer rather than a nested user object, and
    deliberately so on two counts. It keeps ``BoardEvent`` free of a ForeignKey
    (see that model's docstring on why an append-only table must not cascade),
    and it makes an N+1 on the actor structurally impossible: there is no
    relation to walk, so serializing a 500-row page costs exactly the one query
    that fetched it.

    ``actor`` (#1663) is the additive nested form of the same user, in the
    ``BoardUser`` shape the other 1.2 "who did it" fields use
    (``CardTimelineEntry.actor``, ``CardMovement.moved_by``). It covers the case
    the members list cannot answer: an actor who has since left the board. It is
    still not a relation walk. The caller resolves every actor on the page with
    ONE bulk query (``actor_map``) and passes the result as ``context["actors"]``;
    serialization reads only that dict, so a page costs two queries whatever its
    size. ``actor`` is ``null`` when ``actor_id`` is null, when the account has
    since been deleted (``actor_id`` keeps the stale integer — the column is not
    a FK), or when no ``actors`` map was supplied: a missing map must mean "show
    less", never a per-row fetch.

    ``redacted_at`` (#1816) is additive: null on every row except one whose
    card content ``purge_card_history`` replaced with nulls. It is a row field
    rather than a key inside ``data`` so that a redacted payload keeps exactly
    the key set it was broadcast with.
    """

    actor = serializers.SerializerMethodField(
        help_text=(
            "The acting user, nested (#1663). Null when actor_id is null or the "
            "account no longer exists; actor_id is unchanged and always present."
        ),
    )

    class Meta:
        model = BoardEvent
        fields = ["id", "event", "data", "actor_id", "actor", "created_at", "redacted_at"]
        read_only_fields = fields
        # Set here, not on the model, so the wording needs no migration.
        extra_kwargs = {
            "actor_id": {
                "help_text": (
                    "User the row attributes the event to; null when the row records "
                    "no actor: there was no authenticated actor, or the event is not "
                    "attributed to a user."
                ),
            },
        }

    @staticmethod
    def actor_map(rows) -> dict:
        """Resolve every distinct actor on a page in one query: ``{id: User}``.

        A page with no actors (or no rows) issues no query at all.
        """
        ids = {row.actor_id for row in rows if row.actor_id is not None}
        if not ids:
            return {}
        users = User.objects.filter(pk__in=ids).only(
            "id", "username", "display_name", "avatar_url",
        )
        return {u.pk: u for u in users}

    @staticmethod
    def shareable_swimlane_field_ids(board_id, rows) -> frozenset:
        """Ids of the board's swimlane field definitions that are NOT admin-only.

        Passed to the serializer as ``context["shareable_swimlane_field_ids"]``
        so swimlane rows can be re-filtered at read time (#1677), and so can the
        thresholds on swimlane field definition rows (#2217). One query per
        page, and none at all for a page with neither kind of row.
        """
        if not any(
            row.event in SWIMLANE_VALUE_BEARING_EVENTS or row.event in LANE_FIELD_DEFINITION_EVENTS
            for row in rows
        ):
            return frozenset()
        return frozenset(
            SwimlaneCustomFieldDefinition.objects.filter(
                board_id=board_id, is_admin_only=False,
            ).values_list("pk", flat=True)
        )

    @extend_schema_field(BoardUserSerializer(allow_null=True))
    def get_actor(self, obj):
        actors = self.context.get("actors")
        if obj.actor_id is None or not actors:
            return None
        user = actors.get(obj.actor_id)
        return BoardUserSerializer(user).data if user is not None else None

    def to_representation(self, instance):
        """Apply the same per-recipient stripping the WebSocket consumer applies.

        ``member.added`` / ``member.updated`` rows are stored with
        ``is_moderator`` present, because what is stored is the broadcast payload
        verbatim and the writer has no reader to filter for. The gate therefore
        has to run on read, per reader — exactly as ``BoardConsumer.board_event``
        runs it per subscriber (#978). Without this, the feed would be a way to
        read back a field the socket refuses to send you.

        The reader's role arrives as ``context["role"]``, resolved by the view's
        access check. It **fails closed**: an absent role strips the field rather
        than keeping it, as ``BoardMembershipSerializer.to_representation`` also
        does since #1075. The feed has no second line of defense, so an
        unknown role here must mean "show less", never "show more".

        Two more read-time rules follow the socket (#1677): ``invite`` on
        ``member.added`` is kept for admin / site_admin readers only, and
        swimlane rows are re-filtered against the board's current shareable
        swimlane field definitions (``context["shareable_swimlane_field_ids"]``).
        Per-user rows (``PER_USER_EVENTS``) never reach this serializer for
        another reader: the view excludes them from the page query. The acting
        user's ``is_starred`` on ``board.created`` / ``board.updated`` rows is
        kept for that user only (#1705), matched on the row's ``actor_id``.

        A non-admin reader still sees the flag on the row that is their OWN
        membership (#1191, mirroring the /full/ self-row exception from
        #1173) — every other row stays stripped. The reader's id arrives as
        ``context["reader_id"]``; a missing or anonymous reader fails closed,
        same as an unknown role.
        """
        data = super().to_representation(instance)
        # Admin-only board fields are dropped for every reader, whatever their
        # role, matching the socket, which never carries them (#1529). The write
        # path already omits them; this read-side pass also covers any row that
        # was stored before that guard existed.
        data["data"] = without_admin_only_board_fields(data.get("data"))
        # The acting user's per-user fields (``is_starred`` on board.created /
        # board.updated) are returned only to that user (#1705), as the socket
        # forwards them only to the actor's own sockets. Matched on the row's
        # ``actor_id``; a null actor or an unknown reader omits them.
        data["data"] = without_actor_scoped_fields(
            instance.event, data.get("data"), self.context.get("reader_id"), instance.actor_id,
        )
        if instance.event in MODERATOR_BEARING_EVENTS:
            role = self.context.get("role")
            reader_id = self.context.get("reader_id")
            payload = data.get("data")
            if isinstance(payload, dict) and "is_moderator" in payload:
                # The feed replays arbitrarily old rows, so `user` is whatever
                # shape was stored at write time — never assume it is a dict
                # (a malformed/legacy row must fail closed, not 500).
                subject = payload.get("user")
                subject_user_id = subject.get("id") if isinstance(subject, dict) else None
                if not moderator_field_visible(role, reader_id, subject_user_id):
                    payload = {k: v for k, v in payload.items() if k != "is_moderator"}
                    data["data"] = payload
            # ``is_site_admin`` (#1290) follows the socket's rule too: admin /
            # site_admin readers only, failing closed on an unknown role.
            if isinstance(payload, dict) and "is_site_admin" in payload:
                if not site_admin_field_visible(role):
                    payload = {k: v for k, v in payload.items() if k != "is_site_admin"}
                    data["data"] = payload
            # ``invite`` on an invite-redemption ``member.added`` (#1677): the
            # socket forwards it to admin / site_admin subscribers only, so the
            # feed does the same, failing closed on an unknown role.
            if isinstance(payload, dict) and "invite" in payload:
                if not invite_field_visible(role):
                    data["data"] = {k: v for k, v in payload.items() if k != "invite"}
        if instance.event in SWIMLANE_VALUE_BEARING_EVENTS:
            # Stored swimlane rows hold the custom field values that were
            # shareable when the row was written. A field an admin has since
            # marked ``is_admin_only`` (or deleted) must not be replayable from
            # older rows, so values are re-filtered against the board's CURRENT
            # shareable definitions on every read (#1677). This applies to every
            # reader, admins included, because the live socket never carries an
            # admin-only value to anyone (see SwimlaneSerializer): the feed
            # replays what the socket would send today. A missing context set
            # fails closed — every value is dropped, the key is kept.
            allowed = self.context.get("shareable_swimlane_field_ids") or frozenset()
            data["data"] = _redact_swimlane_event_values(data.get("data"), allowed)
        # Threshold config of an admin-only swimlane field (#2217), by the
        # field's CURRENT flag as above. Unlike the values, admins keep it: the
        # socket sends it to them. An absent role or context set redacts.
        data["data"] = without_admin_only_lane_threshold_config(
            instance.event, data.get("data"), self.context.get("role"),
            shareable_ids=self.context.get("shareable_swimlane_field_ids") or frozenset(),
        )
        return data


class BoardExportLogSerializer(serializers.ModelSerializer):
    """Read-only payload for the export-history endpoint (#842).

    Exposes the audit row's frozen role string as ``actor_role_label`` rather
    than the model column name ``role_at_export`` (#980).  The audit field
    accepts a 6-value union (viewer | collaborator | member | admin | owner |
    site_admin); ``Board.export_min_role`` accepts only 4.  Surfacing the audit
    string under a distinct API name prevents callers from conflating the two
    enums.
    """

    # allow_null=True (#1192): actor is a SET_NULL FK with null=True — an
    # export-log row whose actor has since been deleted serializes with
    # `actor: null`. Same declared-nested-field gap as CardCommentSerializer.author.
    # Schema-only: read_only, so nothing about request validation changes.
    actor = BoardUserSerializer(read_only=True, allow_null=True)
    actor_role_label = serializers.CharField(source="role_at_export", read_only=True)

    class Meta:
        model = BoardExportLog
        # files_included / file_count / file_bytes (#2897): additive; whether
        # the export carried the card files, how many and how many bytes.
        fields = [
            "id", "actor", "actor_role_label", "export_format", "row_count", "created_at",
            "files_included", "file_count", "file_bytes",
        ]
        read_only_fields = fields


class BoardPreviewStartSerializer(serializers.Serializer):
    """Request body for ``POST /boards/{id}/preview/`` (#3202).

    ``subject`` is a user id, or the string ``"default"`` for a member with
    default settings. Absent or null also means ``"default"``, never the
    caller (#1075). Validation is shape-only: whether the id can be previewed
    is decided in ``boards.services.board_preview.resolve_subject``, which
    answers every refusal with the same 404.
    """

    subject = serializers.JSONField(
        required=False,
        allow_null=True,
        help_text='A user id, or "default" for a member with default settings. Absent means "default".',
    )

    def validate_subject(self, value):
        if value is None or value == "default":
            return value
        if isinstance(value, bool) or not isinstance(value, int):
            raise serializers.ValidationError('Must be a user id or "default".')
        return value


class BoardPreviewDescriptorSerializer(serializers.Serializer):
    """The ``Preview as…`` descriptor (#3202). Experimental in 1.3.

    Describes how the board renders for the subject without reading as them:
    the client keeps its own board read and renders it at ``effective_role``.
    ``subject`` is null for the default sentinel.
    """

    subject = BoardUserSerializer(read_only=True, allow_null=True)
    subject_kind = serializers.ChoiceField(choices=["member", "default"], read_only=True)
    effective_role = serializers.ChoiceField(
        choices=["viewer", "collaborator", "member", "admin", "site_admin"], read_only=True,
    )
    can_move_others = serializers.BooleanField(read_only=True)
    can_assign = serializers.BooleanField(read_only=True)
    show_column_rules = serializers.BooleanField(read_only=True)
    deciding_layer = serializers.ChoiceField(
        choices=["board_lock", "own_switch", "site_default"], read_only=True,
        help_text="Which layer decided show_column_rules: the board lock, the subject's own switch, or the site default.",
    )
    advanced_open = serializers.BooleanField(
        read_only=True, allow_null=True,
        help_text="Whether the subject keeps the advanced filters open; null when not set.",
    )


class BoardPreviewLogSerializer(serializers.ModelSerializer):
    """Read-only row of ``GET /boards/{id}/preview-history/`` (#3202)."""

    actor = BoardUserSerializer(read_only=True, allow_null=True)
    subject = BoardUserSerializer(read_only=True, allow_null=True)

    class Meta:
        model = BoardPreviewLog
        fields = ["id", "actor", "subject", "subject_kind", "created_at"]
        read_only_fields = fields


# Schema-only (#1077): the model help_text on these three says "card moves ...
# are blocked", which is accurate but silent about the write paths that are not
# moves. Shared by BoardSerializer and BoardFullSerializer so the two published
# components cannot drift apart.
_BOARD_ENFORCEMENT_EXTRA_KWARGS = {
    "enforce_wip_limits": {"help_text": field_enforcement.BOARD_ENFORCE_WIP_LIMITS},
    "enforce_wip_hard": {"help_text": field_enforcement.BOARD_ENFORCE_WIP_HARD},
    "enforce_weight_limits": {"help_text": field_enforcement.BOARD_ENFORCE_WEIGHT_LIMITS},
    "allow_assignee_override": {
        "help_text": (
            "Let a card's assignee (role member or higher) move it past a Block WIP or "
            "weight limit with ?force=true and a required override_reason, unless they "
            "assigned the card to themselves. Off by default. Board admins only; every "
            "change is recorded (#1923)."
        ),
    },
}


class ColumnPolicySerializer(serializers.Serializer):
    """OpenAPI shape of ``Column.policy`` (#1101). Schema only, never bound.

    The live validation is ``boards.column_policy.normalize_policy``, shared
    with board import, templates and the Django admin.
    """

    # Only ``v`` is required on a write; the server fills ``entry``/``done``
    # with ``[]`` and ``mode`` with ``"advisory"`` and always returns all four.
    v = serializers.IntegerField(help_text="Policy shape version. Always 1.")
    entry = serializers.ListField(
        child=serializers.CharField(max_length=POLICY_CRITERION_MAX_LENGTH),
        max_length=POLICY_MAX_CRITERIA,
        required=False,
        help_text="Entry criteria, in display order. Default [].",
    )
    done = serializers.ListField(
        child=serializers.CharField(max_length=POLICY_CRITERION_MAX_LENGTH),
        max_length=POLICY_MAX_CRITERIA,
        required=False,
        help_text="Definition of done, in display order. Default [].",
    )
    mode = serializers.ChoiceField(choices=POLICY_MODES, required=False, help_text="Default \"advisory\".")


@extend_schema_field(ColumnPolicySerializer)
class ColumnPolicyField(serializers.JSONField):
    """``Column.policy`` (#1101): validated and normalized on the way in.

    A ``JSONField`` subclass rather than a nested serializer, because DRF's
    ModelSerializer refuses writable nested serializers and the value is
    stored as one JSON object anyway.
    """

    def to_internal_value(self, data):
        value = super().to_internal_value(data)
        try:
            return normalize_policy(value)
        except PolicyError as exc:
            raise serializers.ValidationError(str(exc)) from None


class SubColumnSerializer(serializers.ModelSerializer):
    """One sub-column of a gated stage (#1102). Read-only on every column read;
    written only through ``PUT .../columns/{id}/stage/``."""

    class Meta:
        model = SubColumn
        fields = ["id", "uid", "position", "name"]
        read_only_fields = fields


class StageTrackSerializer(serializers.ModelSerializer):
    """A dimension field shown as a track on a stage (#1920 / #1921)."""

    field_id = serializers.IntegerField(source="field_definition_id", read_only=True)
    field_uid = serializers.CharField(source="field_definition.uid", read_only=True)
    name = serializers.CharField(source="field_definition.name", read_only=True)

    class Meta:
        model = StageTrack
        fields = ["id", "field_id", "field_uid", "name", "position"]
        read_only_fields = fields


def entry_requirements_prefetch(prefix=""):
    """One query for every column's entry requirements and their targets
    (#1923); a fresh ``Prefetch`` per call, since ``add_prefix`` mutates."""
    from django.db.models import Prefetch

    return Prefetch(
        f"{prefix}entry_requirements",
        queryset=ColumnEntryRequirement.objects.select_related("field_definition", "field_set"),
    )


class ColumnEntryRequirementSerializer(serializers.ModelSerializer):
    """Read shape of one entry requirement (#1923). Written only through the
    replace-all ``PUT .../columns/{id}/entry-requirements/``."""

    field_uid = serializers.SerializerMethodField()
    field_set_uid = serializers.SerializerMethodField()
    operand = serializers.SerializerMethodField()

    class Meta:
        model = ColumnEntryRequirement
        fields = ["uid", "field_uid", "field_set_uid", "operator", "operand", "position"]
        read_only_fields = fields

    def get_field_uid(self, obj) -> str | None:
        return obj.field_definition.uid if obj.field_definition_id else None

    def get_field_set_uid(self, obj) -> str | None:
        return obj.field_set.uid if obj.field_set_id else None

    def get_operand(self, obj) -> str | None:
        from .services.entry_requirements import format_operand

        return format_operand(obj.operand)


@extend_schema_field({"type": "integer", "minimum": 1, "maximum": 36500, "nullable": True})
class StalenessDaysField(serializers.Field):
    """Whole days, 1..36500, with the #2913 AC-13 messages (#2916).

    A plain ``IntegerField`` would answer "A valid integer is required." for
    "1.5" and would turn "" into a 400 or a 500 depending on the path; the
    settings UI shows these exact strings, so the server returns them too.
    ``""`` and all-spaces are null, as an empty input means "use the board
    default".
    """

    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        # DRF short-circuits "" to a "may not be blank"/"null" error before
        # to_internal_value; an empty input here means the board default.
        self.allow_null = True

    def validate_empty_values(self, data):
        if isinstance(data, str) and not data.strip():
            return (True, None)
        return super().validate_empty_values(data)

    def to_internal_value(self, data):
        from .services.staleness import StalenessDaysError, parse_staleness_days

        try:
            return parse_staleness_days(data, allow_empty=True)
        except StalenessDaysError as exc:
            raise serializers.ValidationError(str(exc)) from None

    def to_representation(self, value):
        return value


@extend_schema_field({
    "type": "object", "nullable": True, "required": ["field", "limits"],
    "properties": {
        "field": {"type": "integer"},
        "limits": {"type": "object", "additionalProperties": {"type": "integer", "nullable": True}},
    },
})
class ClassWipLimitsField(serializers.JSONField):
    """``Column.class_wip_limits`` (#1103); ``ColumnSerializer`` validates it against the board."""


class ColumnSerializer(ColorValidationMixin, serializers.ModelSerializer):
    # Additive (#1103). Writable by board admins only, like every column field.
    class_wip_limits = ClassWipLimitsField(
        required=False, allow_null=True, help_text=field_enforcement.COLUMN_CLASS_WIP_LIMITS,
    )
    policy = ColumnPolicyField(
        required=False, allow_null=True, help_text=field_enforcement.COLUMN_POLICY,
    )
    # Additive (#1102, #1921). Read-only: the stage settings action
    # (PUT .../columns/{id}/stage/) is the only writer, so a column PATCH keeps
    # its 1.x shape. Empty on a column that is not a gated stage.
    sub_columns = SubColumnSerializer(many=True, read_only=True)
    tracks = StageTrackSerializer(source="stage_tracks", many=True, read_only=True)
    # Additive (#1923). Read-only here: the replace-all
    # PUT .../columns/{id}/entry-requirements/ is the only writer, so a column
    # PATCH keeps its 1.x shape.
    entry_requirements = ColumnEntryRequirementSerializer(many=True, read_only=True)
    # Per-column staleness (#2913). Writable by board admins only (the
    # viewset's role check runs before validation). The two read-only fields
    # come from the one resolver, boards.services.staleness, so the API never
    # states a threshold the rest of the app does not apply.
    staleness_threshold_days = StalenessDaysField(
        required=False, allow_null=True,
        help_text=(
            "Days a card may sit in this column before it is stale, 1 to 36500. "
            "null uses the board's staleness_threshold_days. Kept while never_stale is true."
        ),
    )
    effective_staleness_threshold_days = serializers.SerializerMethodField(
        help_text=(
            "The threshold that applies: the column's days, else the board's. "
            "null means cards here are never stale (never_stale, or a done column; see staleness_source)."
        ),
    )
    staleness_source = serializers.SerializerMethodField(
        help_text="Which rule sets effective_staleness_threshold_days: board, column, never or done.",
    )

    class Meta:
        model = Column
        fields = [
            "id", "uid", "name", "position", "color", "wip_limit", "weight_limit",
            "allow_card_creation", "is_done", "policy", "sub_columns", "tracks",
            "entry_enforcement", "entry_requirements",
            "staleness_threshold_days", "never_stale", "last_sub_column_is_work", "class_wip_limits",
            "effective_staleness_threshold_days", "staleness_source",
        ]
        read_only_fields = ["uid", "entry_enforcement"]
        # Schema-only (#1077): say which write paths the limits actually bind on.
        extra_kwargs = {
            "wip_limit": {"help_text": field_enforcement.COLUMN_WIP_LIMIT},
            "weight_limit": {"help_text": field_enforcement.COLUMN_WEIGHT_LIMIT},
            "entry_enforcement": {"help_text": field_enforcement.COLUMN_ENTRY_ENFORCEMENT},
            "last_sub_column_is_work": {
                "help_text": (
                    "What time in the column's last sub-column counts as (#3493): false (the default) is waiting, "
                    "true is work. Applies to all recorded time, so changing it also changes past reports. Stored "
                    "and ignored on a column with no sub-columns."
                ),
            },
        }

    @extend_schema_field({"type": "integer", "nullable": True})
    def get_effective_staleness_threshold_days(self, obj):
        from .services.staleness import effective_stale_threshold

        return effective_stale_threshold(obj)

    def validate_wip_limit(self, value):
        """A WIP limit of 0 (or below) means no limit, stored as null (#3245).

        The owner's ruling: 0 is "no limit", which is what the board header and
        the card Children tab always showed, while the server enforced it as a
        column that accepts nothing. Storing null keeps every reader (REST, the
        MCP server, export, the Children read) on one value; enforcement also
        treats a stored 0 as no limit (``services.cards.active_wip_limit``) for
        rows written before this. Normalized rather than refused so a client
        that sends 0 for "none" keeps working.
        """
        from .services.cards import active_wip_limit

        return active_wip_limit(value)

    def validate_class_wip_limits(self, value):
        """The board's class field and its choices only (#1103); see ``clean_class_limits``.

        With no board in the context there is no class field to match, so any
        new limit is refused.
        """
        from .services.class_limits import (
            ClassLimitsInvalid, clean_class_limits, current_class_field, same_limits,
        )

        stored = self.instance.class_wip_limits if isinstance(self.instance, Column) else None
        if value is None or same_limits(value, stored):
            return value  # no query for a body that echoes what it read
        board = self.context.get("board") or (self.instance.board if isinstance(self.instance, Column) else None)
        try:
            return clean_class_limits(
                value, field=current_class_field(board.pk) if board is not None else None, stored=stored,
            )
        except ClassLimitsInvalid as exc:
            raise serializers.ValidationError(str(exc)) from None

    def recheck_class_limits_under_lock(self):
        """Validate the submitted class limits again under the board row lock (#1103).

        A column PATCH is validated before the view takes that lock, so a class
        renamed, removed or replaced in between would leave a limit nobody can
        see. Every writer of the class field or its choices takes the board row
        first. Call after the lock and before ``save()``.
        """
        if self.validated_data.get("class_wip_limits") is None:
            return
        try:
            self.validated_data["class_wip_limits"] = self.validate_class_wip_limits(
                self.validated_data["class_wip_limits"]
            )
        except serializers.ValidationError as exc:
            raise serializers.ValidationError({"class_wip_limits": exc.detail})

    @extend_schema_field({"type": "string", "enum": ["board", "column", "never", "done"]})
    def get_staleness_source(self, obj):
        from .services.staleness import staleness_source

        return staleness_source(obj)

    def validate(self, attrs):
        board = self.context.get("board") or (self.instance.board if self.instance else None)
        if board is not None:
            instance = self.instance
            # unique_together(board, name) is not reachable by DRF's automatic
            # UniqueTogetherValidator — `board` is not a serializer field (it is
            # supplied by the viewset from the URL), so without this check a
            # duplicate name reaches the database and surfaces as a 500 rather
            # than a 400 naming the field.
            name = attrs.get("name", instance.name if instance else None)
            if name is not None:
                clash = Column.objects.filter(board=board, name=name)
                if instance is not None:
                    clash = clash.exclude(pk=instance.pk)
                if clash.exists():
                    raise serializers.ValidationError({
                        "name": "A column with this name already exists on this board."
                    })
            # Position is writable only through the dedicated reorder endpoint
            # (#1275) — a plain PATCH/PUT changing it bypasses the two-pass
            # position-shift ColumnViewSet.reorder() relies on to keep
            # unique_together(board, position) satisfied mid-reorder, and
            # produces no reorder broadcast. Echoing the current value back is
            # still accepted so a full-object round-trip keeps working (1.0
            # backward-compat contract) — same rule CardSerializer applies to
            # column/swimlane changes (#1106). Only checked on update: on
            # create the viewset always overrides position with the next free
            # slot (see ColumnViewSet.perform_create), so a client-supplied
            # value there is discarded before it can collide or matter.
            if instance is not None and "position" in attrs and attrs["position"] != instance.position:
                raise serializers.ValidationError({
                    "position": (
                        "Changing a column's position via PATCH/PUT is not allowed — it "
                        "bypasses the reorder broadcast and position bookkeeping. Use "
                        f"POST /api/v1/boards/{board.pk}/columns/reorder/ instead."
                    )
                })
        return attrs


class PublicColumnSerializer(ColumnSerializer):
    """Column representation for anonymous share-link visitors (#1101).

    Drops ``policy``: the share page never renders it, and it is team-written
    free text (as card ``description`` is, which ``PublicCardSerializer`` also
    omits). Structural omission, like ``PublicSwimlaneSerializer``. A
    reversible default: adding the field back later is additive.
    """

    # ``sub_columns`` and ``tracks`` stay on purpose (#1102, #1921): the share
    # view renders a gated stage's sub-columns, and a track's name is the
    # board's structure, not team-written card content. Pinned in
    # ``test_stages.py``.
    class Meta(ColumnSerializer.Meta):
        # Entry requirements (#1923) are the team's rules, not structure a
        # share-link visitor needs; excluded by name like ``policy`` (pinned
        # in test_entry_requirements_1923.py).
        fields = [
            f for f in ColumnSerializer.Meta.fields
            if f not in (
                "policy", "entry_enforcement", "entry_requirements",
                # Per-column staleness (#2913 AC-5, security-invariants Rule
                # 10): the team's working rules, not board structure.
                "staleness_threshold_days", "never_stale",
                "effective_staleness_threshold_days", "staleness_source",
                # How the team's reports count time (#3493); the share view
                # shows bare sub-column counts, so a visitor has no use for it.
                "last_sub_column_is_work",
                # A working limit (#1103), named by the choices of a custom
                # field, which the share view does not define.
                "class_wip_limits",
            )
        ]


def _parent_instance(field, model):
    """The *model* instance a values field's parent serializer is updating.

    ``None`` on create, or when the parent is not bound to one *model* row.
    """
    instance = getattr(field.parent, "instance", None)
    return instance if isinstance(instance, model) and instance.pk else None


def _stored_kept_values(value_model, owner_field, owner, definitions):
    """``{definition_id: stored value}`` for the submitted fields that may keep one.

    Needed so a multi-select write may keep an orphaned entry (see
    :func:`_normalize_multi_select_value`) and a person write may repeat
    someone who has left the board (#1392). One query, and only when the
    payload names a field of those types on an existing owner — every other
    write pays nothing.
    """
    ids = [
        pk for pk, definition in definitions.items()
        if definition.field_type in KEEPS_STORED_TYPES
    ]
    if owner is None or not ids:
        return {}
    return dict(
        value_model.objects.filter(
            **{owner_field: owner}, field_definition_id__in=ids
        ).values_list("field_definition_id", "value")
    )


@extend_schema_field({
    "type": "array",
    "items": {
        "type": "object",
        "properties": {
            "field_definition": {
                "type": "integer",
                "description": (
                    "SwimlaneCustomFieldDefinition id, scoped to the swimlane's board."
                ),
            },
            "value": {
                "type": "string",
                "description": (
                    "Value as a string; empty string clears the field. Numbers as "
                    "written, dates as YYYY-MM-DD, checkboxes as 'true'/'false', "
                    "multi-selects as a JSON array string such as '[\"a\",\"b\"]' "
                    "(a write may also send an array of strings), people as the "
                    "user's id in decimal digits."
                ),
            },
        },
        "required": ["field_definition", "value"],
    },
})
class SwimlaneCustomFieldValuesField(serializers.Field):
    """The ``custom_field_values`` field on the swimlane serializers (#1140).

    The row-level twin of :class:`CustomFieldValuesField`; see that class for
    why one round-trippable field is used rather than a read/write pair, and
    why ``extend_schema_field`` is load-bearing rather than decorative.

    Two things differ, both consequences of the admin-only visibility rule:

    * **Reads are filtered in Python, never by a queryset call.** The read path
      is fed by a ``Prefetch``; a ``.filter()`` here would escape that cache and
      reintroduce an N+1 across every swimlane on the board. ``admin_only``
      comes from the serializer that owns this field, so the public serializer
      shows only ``is_admin_only=False`` values and the admin one shows all.
    * **Writes are never filtered.** Only board admins reach a swimlane write
      at all (``SwimlaneViewSet.perform_update`` raises ``PermissionDenied``
      first), so an admin writing an admin-only field is the expected case, not
      an escalation.
    """

    default_error_messages = {
        "not_a_list": (
            "Expected a list of objects, each with a field_definition and a value."
        ),
        "not_an_object": (
            "Each entry must be an object with a field_definition and a value."
        ),
        "no_board": (
            "Swimlane custom field values cannot be resolved without board context."
        ),
    }

    def __init__(self, *, admin_only=False, **kwargs):
        kwargs.setdefault("required", False)
        #: When False, ``is_admin_only`` definitions are omitted from reads.
        self.admin_only = admin_only
        super().__init__(**kwargs)

    def get_attribute(self, instance):
        # Return the instance itself, not the related manager: to_representation
        # needs the swimlane to reach the prefetched related manager by name.
        return instance

    def to_representation(self, swimlane):
        # Reads the list _swimlane_custom_field_prefetch() parks with to_attr
        # (#1223, same pattern as _card_custom_field_values, #1212): a plain
        # .all() on the related manager re-clones a QuerySet on every call,
        # even on a prefetch-cache hit — see the "Parked prefetches" comment
        # further down this module. The accessor falls back to the manager
        # for a swimlane that did not come through a prefetched read path
        # (still correct, just one query for that row); .filter()/.order_by()
        # here would bypass both and issue one query per swimlane.
        rows = _swimlane_custom_field_values(swimlane)
        return [
            {"field_definition": row.field_definition_id, "value": row.value}
            for row in rows
            if self.admin_only or not row.field_definition.is_admin_only
        ]

    def to_internal_value(self, data):
        if not isinstance(data, list):
            self.fail("not_a_list")
        if len(data) > SwimlaneCustomFieldDefinition.MAX_PER_BOARD:
            # A board can never have more than MAX_PER_BOARD definitions, so a
            # longer list cannot be legitimate. Rejected on length before the
            # per-entry loop, same as the card field.
            raise serializers.ValidationError(
                f"At most {SwimlaneCustomFieldDefinition.MAX_PER_BOARD} swimlane "
                "custom field values can be set in one request."
            )
        board = self.context.get("board")
        if board is None:
            self.fail("no_board")

        wanted = {}
        for entry in data:
            if not isinstance(entry, dict) or "field_definition" not in entry:
                self.fail("not_an_object")
            try:
                definition_id = int(entry["field_definition"])
            except (TypeError, ValueError, OverflowError):
                raise serializers.ValidationError(
                    f"Invalid field_definition: {entry['field_definition']!r}."
                ) from None
            if definition_id in wanted:
                raise serializers.ValidationError(
                    f"Field {definition_id} appears more than once."
                )
            wanted[definition_id] = entry.get("value")

        if not wanted:
            return []

        # One board-scoped query for the whole submitted set. An id belonging to
        # another board is simply absent from the result, so it reports as
        # unknown rather than confirming it exists somewhere the caller cannot
        # see (IDOR).
        definitions = {
            definition.pk: definition
            for definition in SwimlaneCustomFieldDefinition.objects.filter(
                board=board, pk__in=wanted
            )
        }
        missing = sorted(set(wanted) - set(definitions))
        if missing:
            raise serializers.ValidationError(
                "Unknown swimlane custom field(s) for this board: "
                + ", ".join(str(pk) for pk in missing)
                + "."
            )

        stored = _stored_kept_values(
            SwimlaneCustomFieldValue, "swimlane", _parent_instance(self, Swimlane),
            definitions,
        )
        people = PersonPool(board)
        pairs = []
        for definition_id, raw in wanted.items():
            definition = definitions[definition_id]
            # Resolved at call time: both helpers are defined further down this
            # module, alongside the card-level field they were written for.
            # _normalize_custom_field_value is shared outright — it reads only
            # name, field_type and choices_json, so it is duck-type safe. The
            # validator hooks are not: they run third-party code written
            # against the card definition, so row values get their own list.
            value = _normalize_custom_field_value(
                definition, raw, stored.get(definition_id, ""), people=people
            )
            value = _run_custom_field_validator_hooks(
                definition, value, hook_name="SWIMLANE_CUSTOM_FIELD_VALIDATORS", people=people
            )
            pairs.append((definition, value))
        return pairs


def _swimlane_custom_field_prefetch():
    """The one Prefetch every swimlane read path must apply (#1140).

    Defined once and imported rather than rewritten per call site, because
    getting it wrong is silent: the swimlane serializers read ``is_admin_only``
    off each value's *definition* to decide visibility, so a read path without
    ``select_related("field_definition")`` costs two extra queries per swimlane
    and still returns correct data. Nothing fails; the board just gets slower
    as rows are added.

    Ordering belongs here and not in ``SwimlaneCustomFieldValue.Meta.ordering``
    so only the read path pays for the join — the same trade ``_card_queryset``
    makes for card values.

    Parked on a plain list attribute with ``to_attr`` (#1223, same pattern as
    ``_card_queryset``'s custom_field_values prefetch, #1212) — read the result
    through ``_swimlane_custom_field_values()``, never
    ``swimlane.custom_field_values.all()``, which would miss the parked list
    once this Prefetch is applied and query once per swimlane.
    """
    return Prefetch(
        "custom_field_values",
        queryset=SwimlaneCustomFieldValue.objects.select_related(
            "field_definition"
        ).order_by("field_definition__position", "field_definition_id"),
        to_attr=_PARKED_SWIMLANE_CUSTOM_FIELD_VALUES,
    )


SWIMLANE_HEALTH_STATUS_HELP = (
    "This lane's manual health status (#2243), the pin: on_track, at_risk or "
    "off_track, or null for no pin. Null does not inherit the board's value. "
    "On a board with health_auto_enabled (#2245) the board's computed status "
    "is the worst of its lanes' effective_health_status, so a lane's value "
    "rolls up to the board there; with auto health off it does not. Writable "
    "by board admins."
)

#: Read-only computed-health fields (#2245), shared by board and lane serializers.
AUTO_HEALTH_COMPUTED_FIELDS = ["computed_health_status", "health_computed_at", "health_computed_counts"]
#: The lane pin's last-change and review-cue fields (#2248), read-only.
SWIMLANE_HEALTH_HISTORY_FIELDS = [
    "health_status_changed_at", "health_status_changed_by", "health_status_note", "health_review_due_at",
]

_COMPUTED_HEALTH_STATUS_HELP = (
    "The auto health status (#2245): what the rule computed at "
    "health_computed_at, readable even while a pin (health_status) overrides "
    "it. Null when auto health is off, never computed, or (for a lane) the "
    "lane had no open cards. Read-only."
)
_HEALTH_COMPUTED_AT_HELP = (
    "When the auto health status was last computed (#2245), whether or not it "
    "changed; null = never computed (auto off, or the scheduled job has not "
    "run). Read-only."
)
_HEALTH_COMPUTED_COUNTS_HELP = (
    "The open-card counts behind computed_health_status (#2245): open, "
    "overdue, stale, blocked, and flagged (open cards with at least one of "
    "the three; a card counts once). Summed over the lanes for a board. Null "
    "when never computed. Read-only."
)


class HealthComputedCountsSerializer(serializers.Serializer):
    """Schema of ``health_computed_counts`` (#2245)."""

    open = serializers.IntegerField(read_only=True)
    overdue = serializers.IntegerField(read_only=True)
    stale = serializers.IntegerField(read_only=True)
    blocked = serializers.IntegerField(read_only=True)
    flagged = serializers.IntegerField(read_only=True)


# Auto health status fields (#2245) of Board and BoardFull. No docstring on
# purpose (see HealthStatusFieldsMixin): drf-spectacular would publish it.
class AutoHealthBoardFieldsMixin(serializers.Serializer):

    health_auto_enabled = serializers.BooleanField(
        required=False,
        help_text=(
            "Compute this board's health from its lanes' cards (#2245); default "
            "false. Turning it on computes at once; turning it off clears every "
            "computed value. Written by board admins."
        ),
    )
    health_off_track_cards = serializers.IntegerField(
        required=False, min_value=1, max_value=1000,
        help_text=(
            "Auto health threshold (#2245): an ABSOLUTE count of flagged cards "
            "in one lane, not a share of its open cards. A lane with at least 1 "
            "flagged card is at_risk; with at least this many, off_track. "
            "A manually blocked card waiting until a date is not flagged for "
            "that block until the date, unless an active blocking relation "
            "also blocks it. "
            "Default 3, minimum 1. Written by board admins."
        ),
    )
    computed_health_status = serializers.ChoiceField(
        choices=HealthStatus.choices, allow_null=True, read_only=True,
        help_text=_COMPUTED_HEALTH_STATUS_HELP + " For a board: the worst of its lanes' effective statuses.",
    )
    health_computed_at = serializers.DateTimeField(
        read_only=True, allow_null=True, help_text=_HEALTH_COMPUTED_AT_HELP,
    )
    health_computed_counts = HealthComputedCountsSerializer(
        read_only=True, allow_null=True, help_text=_HEALTH_COMPUTED_COUNTS_HELP,
    )
    health_status_origin = serializers.SerializerMethodField(
        help_text=(
            "Where effective_health_status comes from (#2245): manual (this "
            "board's own pin), computed (auto health), inherited (a group; "
            "health_status_source names it), or null for no status."
        ),
    )

    @extend_schema_field(serializers.ChoiceField(
        choices=["manual", "computed", "inherited"], allow_null=True,
    ))
    def get_health_status_origin(self, obj):
        return HealthStatusFieldsMixin.get_health_status_origin(self, obj)


#: Meta.fields entries of AutoHealthBoardFieldsMixin.
AUTO_HEALTH_BOARD_FIELDS = [
    "health_auto_enabled", "health_off_track_cards", *AUTO_HEALTH_COMPUTED_FIELDS, "health_status_origin",
]


class JsonIntegerField(serializers.IntegerField):
    """An integer that must arrive as a JSON number.

    DRF's ``IntegerField`` turns ``true`` into 1 and ``"7"`` into 7. In a list of ids that
    would quietly name a different row than the client meant.
    """

    def to_internal_value(self, data):
        if not isinstance(data, int) or isinstance(data, bool):
            self.fail("invalid")
        return data


class SwimlaneDefaultTeamField(serializers.ListField):
    """``default_team`` (#2211): the lane's team as user ids, in team order.

    Read through ``team_members`` so the board read's prefetch serves it; the
    write is applied by the swimlane viewset (``services.swimlane_team``).
    """

    def get_attribute(self, instance):
        from .services.swimlane_team import team_member_ids

        return team_member_ids(instance)


class SwimlaneSerializer(ColorValidationMixin, serializers.ModelSerializer):
    """Public swimlane representation — omits contact_email and notes.

    Viewer-role members have read access to the board but must not see PII or
    internal notes stored on swimlanes (customer records). Admin-role members and
    write operations use SwimlaneAdminSerializer which includes those fields.

    ``custom_field_values`` (#1140) reuses exactly this split rather than adding
    a second visibility rule: this serializer emits only values whose definition
    has ``is_admin_only=False``. Because every swimlane broadcast is built from
    this class — never the admin one — that filtering is also what keeps
    admin-only row values out of the WebSocket payload that reaches viewers.
    """

    custom_field_values = SwimlaneCustomFieldValuesField(read_only=True)
    not_applicable_field_ids = serializers.SerializerMethodField(
        help_text=(
            "Ids of the board's dimension fields marked not applicable for every "
            "card in this swimlane (#1921). Written through the stage settings "
            "action; a card's own value is kept underneath."
        ),
    )
    # Per-row limits (#1150). On the public serializer, not only the admin one:
    # every member sees the row's limit state in its label panel, as every
    # member sees a column's wip_limit. Writes are admin-gated in the viewset.
    limit_column_ids = serializers.ListField(
        child=serializers.IntegerField(min_value=1),
        # The bound is enforced in validate_limit_column_ids, not as max_length:
        # a max_length is published as maxItems, and the schema fuzzer's
        # negative test then sends maxItems + 1 items as one multipart part each,
        # which with the other parts crosses Django's
        # DATA_UPLOAD_MAX_NUMBER_FILES (100). That was an undocumented HTML 400
        # (TooManyFilesSent) until #2072; it is now a JSON ParseError
        # (visiban.parsers), but still not this field's validation error.
        allow_null=True, allow_empty=False, required=False,
        help_text=field_enforcement.SWIMLANE_LIMIT_COLUMN_IDS,
    )
    # This lane's own field order (#1456). Every member reads it: the lane details
    # list the fields in it, and the ids are those of definitions every board
    # reader already gets. Resolved against the board's fields under the board lock
    # (services.lane_field_order), so an unknown id is dropped there, not refused here.
    custom_field_order = serializers.ListField(
        child=JsonIntegerField(), allow_null=True, required=False,
        help_text=(
            "This swimlane's own field order (#1456): swimlane custom field ids, or null "
            "to follow the board order. Applies to the lane details and Edit swimlane, "
            "only while the board's per_swimlane_field_order is true; the band always "
            "uses the board order. Ids of deleted fields are ignored and fields not "
            "listed follow in board order. At most 30 ids, no duplicates; ids that are "
            "not fields of this board are dropped, and an empty list is stored as null. "
            "Writable by board admins; a non-null order is refused while "
            "per_swimlane_field_order is false."
        ),
    )

    # Lane health status (#2243). A plain ChoiceField, not
    # HealthStatusFieldsMixin: a lane never inherits, so it has no
    # effective_/source fields. On this serializer (not only the admin one)
    # because every member reads it; writes are admin-gated in the viewset.
    # PublicSwimlaneSerializer lists its fields explicitly and omits it.
    health_status = serializers.ChoiceField(
        choices=HealthStatus.choices, allow_null=True, required=False,
        help_text=SWIMLANE_HEALTH_STATUS_HELP,
    )
    # Auto health status (#2245). Read-only; written by
    # boards.services.health_compute. A lane never inherits from its board.
    effective_health_status = serializers.SerializerMethodField(
        help_text=(
            "The lane status shown (#2245): the pin (health_status) if set, else "
            "computed_health_status (non-null only on a board with auto health "
            "on), else null."
        ),
    )
    health_status_origin = serializers.SerializerMethodField(
        help_text="manual (the pin), computed (auto health), or null for no status (#2245).",
    )
    computed_health_status = serializers.ChoiceField(
        choices=HealthStatus.choices, allow_null=True, read_only=True,
        help_text=_COMPUTED_HEALTH_STATUS_HELP,
    )
    health_computed_at = serializers.DateTimeField(
        read_only=True, allow_null=True, help_text=_HEALTH_COMPUTED_AT_HELP,
    )
    health_computed_counts = HealthComputedCountsSerializer(
        read_only=True, allow_null=True, help_text=_HEALTH_COMPUTED_COUNTS_HELP,
    )
    # Last change of the lane pin (#2248), the board's #2242 fields. Every
    # board role reads them, as the board's own setter and note. Written only
    # by groups.health_history (POST .../health-status/ is the one writer of
    # a note); computed changes never move them.
    health_status_changed_at = serializers.DateTimeField(
        read_only=True, allow_null=True,
        help_text="When the lane's pin was last set or confirmed (#2248), or null if never recorded.",
    )
    health_status_changed_by = BoardUserSerializer(
        read_only=True, allow_null=True,
        help_text=(
            "Who last set or confirmed the lane's pin (#2248), or null for a removed "
            "account or no recorded change."
        ),
    )
    health_status_note = serializers.CharField(
        read_only=True, allow_null=True,
        help_text="The optional note given with the last set or confirm of the pin (#2248), or null.",
    )
    health_review_due_at = serializers.SerializerMethodField(
        help_text=(
            "When the lane's pin is due for review (#2248): health_status_changed_at "
            "plus the board's health_review_days. Null when the board's setting is "
            "off, the lane has no pin (a computed status never gets the cue), or "
            "the pin's change time was never recorded."
        ),
    )

    # Default team (#2211). Every member reads it; writes are
    # admin-gated in the viewset. PublicSwimlaneSerializer lists its fields
    # explicitly and omits it.
    default_team = SwimlaneDefaultTeamField(
        child=serializers.IntegerField(min_value=1),
        # Bounded in validate_default_team, not max_length, for the same
        # multipart reason as limit_column_ids above.
        required=False, allow_empty=True,
        help_text=(
            "User ids of the lane's default team, in team order (#2211, since 1.3). "
            "Each must be an active, non-viewer member of the board. The first "
            "eligible member is pre-assigned to new cards created in the lane by the "
            "web app and to children added from its cards (Add child). Writable by "
            "board admins."
        ),
    )
    default_team_members = serializers.SerializerMethodField(
        help_text=(
            "The lane's default team as `[{id, is_active}]`, in team order (#2211, "
            "since 1.3). Read-only. A member with `is_active: false` is deactivated: "
            "never pre-assigned, and a `default_team` write that still lists them is "
            "refused until they are removed."
        ),
    )

    MAX_LIMIT_COLUMN_IDS = 90
    MAX_DEFAULT_TEAM = 50

    @extend_schema_field({
        "type": "array",
        "items": {
            "type": "object",
            "properties": {"id": {"type": "integer"}, "is_active": {"type": "boolean"}},
            "required": ["id", "is_active"],
        },
    })
    def get_default_team_members(self, obj):
        from .services.swimlane_team import team_members_payload

        # ``.all()`` through the lane prefetch (services.swimlane_team.team_prefetch).
        return team_members_payload(obj)

    @extend_schema_field({"type": "array", "items": {"type": "integer"}})
    def get_not_applicable_field_ids(self, obj):
        # ``.all()`` so the board read's prefetch (views._helpers) serves it.
        return sorted(e.field_definition_id for e in obj.track_exceptions.all())

    class Meta:
        model = Swimlane
        fields = [
            "id", "uid", "name", "position", "color", "is_collapsed",
            "created_at", "custom_field_values",
            "wip_limit", "weight_limit", "limit_enforcement", "limit_column_ids",
            # Additive (#1456).
            "custom_field_order",
            "health_status",
            # Additive (#2245).
            "effective_health_status", "health_status_origin", *AUTO_HEALTH_COMPUTED_FIELDS,
            # Additive (#1921): dimensions marked not applicable for this lane.
            "not_applicable_field_ids",
            # Additive (#2211).
            "default_team", "default_team_members",
            # Additive (#2248).
            *SWIMLANE_HEALTH_HISTORY_FIELDS,
        ]
        read_only_fields = ["uid"]
        extra_kwargs = {
            "wip_limit": {"help_text": field_enforcement.SWIMLANE_WIP_LIMIT},
            "weight_limit": {"help_text": field_enforcement.SWIMLANE_WEIGHT_LIMIT},
            "limit_enforcement": {"help_text": field_enforcement.SWIMLANE_LIMIT_ENFORCEMENT},
        }

    @staticmethod
    def _computed(obj):
        """The lane's stored computed status, or ``None`` on a board with auto off (#2245).

        Defensive, like the board's (``HealthStatusFieldsMixin._computed``):
        every write path clears a lane's computed columns when its board stops
        computing. The board is consulted only when it is already loaded on
        the lane, never fetched. Every lane read site loads it
        (``select_related("board")``, or the ``/full/`` prefetch from the
        board, #2248), so the REST lane list hides a computed value on a
        board with auto off too; a lane built without its board is the
        exception and trusts the write paths.
        """
        computed = valid_health_status(obj.computed_health_status)
        if computed and Swimlane.board.is_cached(obj) and not obj.board.health_auto_enabled:
            return None
        return computed

    @extend_schema_field(serializers.ChoiceField(choices=HealthStatus.choices, allow_null=True))
    def get_effective_health_status(self, obj):
        return valid_health_status(obj.health_status) or self._computed(obj)

    def _lane_board(self, obj):
        """The lane's board for the review threshold, never fetched (#2248).

        The board when it is already loaded on the lane (every read site
        ``select_related("board")``s it), else the viewset's
        ``context["board"]`` when it is this lane's board, else ``None``: no
        board, no cue (the safe direction), rather than one query per lane.
        """
        if Swimlane.board.is_cached(obj):
            return obj.board
        board = self.context.get("board")
        if board is not None and board.pk == obj.board_id:
            return board
        return None

    @extend_schema_field(serializers.DateTimeField(allow_null=True))
    def get_health_review_due_at(self, obj):
        # Manual pins only, including a pin on an auto board (#2248 note
        # 4239439309); a computed status is as old as health_computed_at.
        if not valid_health_status(obj.health_status):
            return None
        board = self._lane_board(obj)
        if board is None:
            return None
        due_at = review_due_at(obj.health_status_changed_at, board.health_review_days)
        return None if due_at is None else serializers.DateTimeField().to_representation(due_at)

    @extend_schema_field(serializers.ChoiceField(choices=["manual", "computed"], allow_null=True))
    def get_health_status_origin(self, obj):
        if valid_health_status(obj.health_status):
            return "manual"
        if self._computed(obj):
            return "computed"
        return None

    def validate_limit_enforcement(self, value):
        """Store only ``block``, ``hard`` or null (#1150).

        The model field is ``blank=True`` (for the admin form), so DRF's
        ChoiceField also accepts ``""``. The client reads ``""`` as "Follow
        board settings" while the service would read it as an unknown mode
        and fail closed to hard, so the two disagreed. ``""`` is normalized to
        null here, the meaning the client already gives it, so the stored and
        returned value is never blank.
        """
        return value or None

    def validate_limit_column_ids(self, value):
        """Every id must name a column of this board; stored sorted, deduplicated.

        A foreign or unknown id gets one message whether or not it exists on
        another board, so the API never confirms a guessed id (IDOR). An empty
        list is refused rather than stored: a limit that counts no column is a
        setting no client can show, and ``null`` already says "the default".
        """
        if value is None:
            return None
        # More ids than any board has columns is never valid; the bound keeps
        # the IN list below small and stays under the multipart file limit.
        if len(value) > self.MAX_LIMIT_COLUMN_IDS:
            raise serializers.ValidationError(
                f"Ensure this field has no more than {self.MAX_LIMIT_COLUMN_IDS} elements."
            )
        board = self.context.get("board") or (self.instance.board if self.instance else None)
        wanted = sorted(set(value))
        if board is None:
            # Fail closed (#1075): with no board to check against, no id can be
            # shown to be this board's column, so none is accepted. Until #1075
            # this returned the ids unchecked.
            raise serializers.ValidationError(
                "Column ids cannot be checked without a board."
            )
        known = set(Column.objects.filter(board=board, pk__in=wanted).values_list("pk", flat=True))
        unknown = [pk for pk in wanted if pk not in known]
        if unknown:
            raise serializers.ValidationError(
                "Unknown column(s) for this board: " + ", ".join(str(pk) for pk in unknown) + "."
            )
        return wanted

    def validate_custom_field_order(self, value):
        """The shape only (#1456); which ids are fields of this board is settled under the lock.

        The length is checked here rather than as ``max_length`` for the reason
        given on ``limit_column_ids``.
        """
        from .services.lane_field_order import MAX_ORDER_LENGTH

        if value is None:
            return None
        if len(value) > MAX_ORDER_LENGTH:
            raise serializers.ValidationError(
                f"Ensure this field has no more than {MAX_ORDER_LENGTH} elements."
            )
        if len(set(value)) != len(value):
            raise serializers.ValidationError("A field can be listed only once.")
        return value

    def validate_default_team(self, value):
        """Every id must be an active, non-viewer person listed as a board member (#2211).

        Deduplicated, order kept. Any id that does not qualify gets the same
        message, so the response is identical for every ineligible id. Fails
        closed with no board (#1075).
        """
        if len(value) > self.MAX_DEFAULT_TEAM:
            raise serializers.ValidationError(
                f"Ensure this field has no more than {self.MAX_DEFAULT_TEAM} elements."
            )
        board = self.context.get("board") or (self.instance.board if self.instance else None)
        if board is None:
            raise serializers.ValidationError("The team cannot be checked without a board.")
        from .services.swimlane_team import eligible_ids

        wanted = list(dict.fromkeys(value))
        if not wanted:
            return wanted
        eligible = eligible_ids(board)
        unknown = [pk for pk in wanted if pk not in eligible]
        if unknown:
            raise serializers.ValidationError(
                "Not an assignable member of this board: "
                + ", ".join(str(pk) for pk in unknown) + "."
            )
        return wanted

    def validate(self, attrs):
        board = self.context.get("board") or (self.instance.board if self.instance else None)
        if board is not None:
            instance = self.instance
            # unique_together(board, name) is not reachable by DRF's automatic
            # UniqueTogetherValidator — `board` is not a serializer field (it is
            # supplied by the viewset from the URL), so without this check a
            # duplicate name reaches the database and surfaces as a 500 rather
            # than a 400 naming the field. Mirrors ColumnSerializer/LabelSerializer
            # (#1166) — #1276 was the same gap, left open for swimlanes.
            name = attrs.get("name", instance.name if instance else None)
            if name is not None:
                clash = Swimlane.objects.filter(board=board, name=name)
                if instance is not None:
                    clash = clash.exclude(pk=instance.pk)
                if clash.exists():
                    raise serializers.ValidationError({
                        "name": "A swimlane with this name already exists on this board."
                    })
            # Position is writable only through the dedicated reorder endpoint
            # (#1275) — a plain PATCH/PUT changing it bypasses the position
            # bookkeeping SwimlaneViewSet.reorder() applies and produces no
            # reorder broadcast. Echoing the current value back is still
            # accepted so a full-object round-trip keeps working (1.0
            # backward-compat contract) — same rule CardSerializer applies to
            # column/swimlane changes (#1106) and ColumnSerializer now applies
            # to its own position.
            if instance is not None and "position" in attrs and attrs["position"] != instance.position:
                raise serializers.ValidationError({
                    "position": (
                        "Changing a swimlane's position via PATCH/PUT is not allowed — it "
                        "bypasses the reorder broadcast and position bookkeeping. Use "
                        f"POST /api/v1/boards/{board.pk}/swimlanes/reorder/ instead."
                    )
                })
        return attrs


class SwimlaneAdminSerializer(SwimlaneSerializer):
    """Full swimlane representation including contact_email and notes.

    Used for admin/site_admin members only. Never served to viewer-role members,
    and never used to build a broadcast payload — see SwimlaneSerializer.

    ``custom_field_values`` is writable here and read-only on the public
    serializer: swimlane writes are admin-gated in the viewset, so this is the
    only class through which a value can be set.
    """

    custom_field_values = SwimlaneCustomFieldValuesField(admin_only=True, required=False)

    class Meta(SwimlaneSerializer.Meta):
        fields = [
            "id", "uid", "name", "contact_email", "notes", "position", "color",
            "is_collapsed", "created_at", "custom_field_values",
            "wip_limit", "weight_limit", "limit_enforcement", "limit_column_ids",
            # Additive (#1456).
            "custom_field_order",
            "health_status",
            # Additive (#2245).
            "effective_health_status", "health_status_origin", *AUTO_HEALTH_COMPUTED_FIELDS,
            # Additive (#1921).
            "not_applicable_field_ids",
            # Additive (#2211).
            "default_team", "default_team_members",
            # Additive (#2248).
            *SWIMLANE_HEALTH_HISTORY_FIELDS,
        ]


class PublicSwimlaneSerializer(SwimlaneSerializer):
    """Swimlane representation for anonymous share-link visitors (#1140).

    Drops ``custom_field_values`` entirely rather than relying on the
    ``is_admin_only`` filter that protects authenticated non-admins. The two
    audiences are not the same: a board member who is not an admin has been
    granted access to the board and may legitimately see a field its admin
    marked shareable, whereas a share-link visitor is unauthenticated and the
    board owner may not know who they are. The structural omission is the same
    mechanism ``PublicCardSerializer`` uses for card values — the field simply
    is not there, so no flag can be set wrong and expose it.
    """

    class Meta(SwimlaneSerializer.Meta):
        fields = ["id", "uid", "name", "position", "color", "is_collapsed", "created_at"]


class LabelSerializer(ColorValidationMixin, serializers.ModelSerializer):
    class Meta:
        model = Label
        fields = ["id", "uid", "name", "color"]
        read_only_fields = ["uid"]

    def validate(self, attrs):
        board = self.context.get("board") or (self.instance.board if self.instance else None)
        if board is not None:
            instance = self.instance
            # unique_together(board, name) is not reachable by DRF's automatic
            # UniqueTogetherValidator — `board` is not a serializer field (it is
            # supplied by the viewset from the URL), so without this check a
            # duplicate name reaches the database and surfaces as a 500 rather
            # than a 400 naming the field.
            name = attrs.get("name", instance.name if instance else None)
            if name is not None:
                clash = Label.objects.filter(board=board, name=name)
                if instance is not None:
                    clash = clash.exclude(pk=instance.pk)
                if clash.exists():
                    raise serializers.ValidationError({
                        "name": "A label with this name already exists on this board."
                    })
        return attrs


# ---------------------------------------------------------------------------
# Custom fields (#371)
#
# Validation of every custom field value happens here, at the serializer
# boundary, and nowhere else: the model stores one untyped text column, and the
# service layer that writes it is handed values that are already legal. That
# split is the project rule ("validate at the boundary, not in views or
# models"), and it is what lets a value be typed at all.
# ---------------------------------------------------------------------------


def reject_nul_byte(value, *, field_label):
    """Raise a field-shaped ``ValidationError`` if ``value`` contains NUL (#1184).

    ``name``, ``help_text``, and each ``choices`` entry all end up in a
    Postgres text or JSON column (``choices_json``), and Postgres refuses to
    store a string containing ``\\x00`` outright — psycopg raises
    ``django.db.utils.DataError`` rather than anything DRF's field validation
    catches first. Left unchecked, that surfaces as an unhandled 500 instead
    of the 400 every other invalid-input path on these serializers returns
    (found by ``backend-schema-fuzz`` fuzzing an embedded NUL into a dropdown
    choice). Called from both :class:`CustomFieldDefinitionSerializer` and
    :class:`SwimlaneCustomFieldDefinitionSerializer` — same gap, same shape,
    same fix, per the "validator hooks... shared outright" pattern already
    documented on :class:`SwimlaneCustomFieldDefinition`.
    """
    if isinstance(value, str) and "\x00" in value:
        raise serializers.ValidationError(
            f"{field_label} must not contain NUL (0x00) characters."
        )
    return value


def assert_definition_caps(
    board,
    *,
    instance=None,
    show_on_card=False,
    definition_model=CustomFieldDefinition,
    pin_attr="show_on_card",
    pin_surface="the card face",
    field_noun="custom fields",
    is_dimension=False,
):
    """Enforce the two per-board custom field caps, or raise ``ValidationError``.

    Neither cap is expressible as a database constraint — both are counts over
    a board's rows — so this is the single place that knows them. It is called
    from :class:`CustomFieldDefinitionSerializer.validate` (so a violation is a
    400 with a field-shaped body) **and** from the viewset inside its
    board-row-locked transaction (so two concurrent creates cannot both observe
    a count of 29 and land a 31st field). One rule, two call sites, no second
    copy to drift.

    ``instance`` excludes the row being updated from both counts, so re-saving
    an already-pinned field does not count itself as the third pin.

    The keyword-only ``definition_model`` / ``pin_attr`` / ``pin_surface`` /
    ``field_noun`` parameters default to the card-level model (#371) so the two
    original call sites are unchanged, and let the swimlane-level model (#1140)
    reuse the same counting and locking logic with its own caps and its own
    ``show_on_row`` pin column. The caps themselves are read off whichever model
    is passed, never hardcoded here.
    """
    siblings = definition_model.objects.filter(board=board)
    if instance is not None and instance.pk is not None:
        siblings = siblings.exclude(pk=instance.pk)
    if instance is None or instance.pk is None:
        if siblings.count() >= definition_model.MAX_PER_BOARD:
            raise serializers.ValidationError({
                "detail": (
                    f"A board may define at most "
                    f"{definition_model.MAX_PER_BOARD} {field_noun}."
                )
            })
    if show_on_card:
        pinned_qs = siblings.filter(**{pin_attr: True})
        if getattr(definition_model, "MAX_PINNED_DIMENSIONS_PER_BOARD", None) is not None:
            # Dimensions pin from their own pool (#1922): a pinned dimension is
            # a state chip, not one of the generic value chips, so each pool
            # counts only its own kind.
            pinned_qs = pinned_qs.filter(is_dimension=is_dimension)
        cap, message = pin_pool_cap(
            definition_model,
            is_dimension=is_dimension,
            field_noun=field_noun,
            pin_surface=pin_surface,
        )
        if pinned_qs.count() >= cap:
            raise serializers.ValidationError({pin_attr: message})


def pin_pool_cap(definition_model, *, is_dimension=False, field_noun="custom fields",
                 pin_surface="the card face"):
    """Return ``(cap, message)`` for the pin pool a definition draws from (#1922).

    A model with ``MAX_PINNED_DIMENSIONS_PER_BOARD`` has two pools: dimensions
    pin from their own (they render as state chips, not value chips) and every
    other field from ``MAX_PINNED_PER_BOARD``. A model without it (swimlane
    fields) has one pool. This is the one place that maps a definition to its
    pool, shared by :func:`assert_definition_caps` (API writes) and the JSON
    import's whole-list check, so the two cannot drift apart.
    """
    dimension_cap = getattr(definition_model, "MAX_PINNED_DIMENSIONS_PER_BOARD", None)
    if dimension_cap is not None and is_dimension:
        return dimension_cap, (
            f"Up to {dimension_cap} checks can be pinned to the card. "
            "Unpin one to pin another."
        )
    cap = definition_model.MAX_PINNED_PER_BOARD
    return cap, f"At most {cap} {field_noun} can be shown on {pin_surface}."


#: How each choice-bearing type is named in a validation message. Dropdown's
#: wording is unchanged from before #1391 — the frontend and its tests match on
#: it ("A dropdown field needs at least one choice.").
_CHOICE_TYPE_LABELS = {
    CustomFieldDefinition.FieldType.DROPDOWN: "dropdown",
    CustomFieldDefinition.FieldType.MULTI_SELECT: "multi-select",
}


def validate_definition_choices(attrs, instance, field_type):
    """The ``choices`` rules shared by both definition serializers (#1391).

    Before #1391 these rules were pasted into
    :class:`CustomFieldDefinitionSerializer` and
    :class:`SwimlaneCustomFieldDefinitionSerializer` separately; a second
    choice-bearing type (``multi_select``) would have made it four places to
    edit. One helper means the card and row field editors cannot disagree on
    what a legal choice list is.

    A choice-bearing type (:data:`boards.custom_field_types.CHOICE_TYPES`)
    needs 1-100 unique, non-empty, NUL-free strings, stored stripped. Any other
    type may not carry choices: a 400 rather than a silent discard, because a
    client sending choices for a checkbox has misunderstood something, and an
    empty list written behind its back would not say so.

    Reads through to *instance* for an unsubmitted ``choices_json``, so a PATCH
    that only renames a dropdown is still checked against its stored choices.
    Mutates ``attrs["choices_json"]`` to the cleaned list.
    """
    choices_submitted = "choices_json" in attrs
    choices = attrs.get("choices_json", instance.choices_json if instance else [])

    if field_type in CHOICE_TYPES:
        label = _CHOICE_TYPE_LABELS[field_type]
        if not isinstance(choices, list) or not choices:
            raise serializers.ValidationError({
                "choices": f"A {label} field needs at least one choice."
            })
        cleaned = []
        for choice in choices:
            if not isinstance(choice, str) or not choice.strip():
                raise serializers.ValidationError({
                    "choices": "Every choice must be a non-empty string."
                })
            choice = choice.strip()
            if "\x00" in choice:
                raise serializers.ValidationError({
                    "choices": "Choices must not contain NUL (0x00) characters."
                })
            cleaned.append(choice)
        if len(set(cleaned)) != len(cleaned):
            raise serializers.ValidationError({
                "choices": "Choices must be unique."
            })
        if len(cleaned) > 100:
            raise serializers.ValidationError({
                "choices": f"A {label} field may have at most 100 choices."
            })
        attrs["choices_json"] = cleaned
    elif choices_submitted and choices:
        raise serializers.ValidationError({
            "choices": "Only a dropdown or multi-select field can have choices."
        })
    else:
        attrs["choices_json"] = []


#: The display-only number-format options (#1391; ``number_style`` #3017), with
#: the value each takes when unset. The defaults are the pre-#1391 rendering
#: exactly, so an existing definition — and any client that never sends them —
#: is unchanged.
NUMBER_FORMAT_DEFAULTS = {
    "number_prefix": "",
    "number_suffix": "",
    "number_decimals": None,
    "number_style": CustomFieldDefinition.NumberStyle.PLAIN,
}

#: Currency amounts are whole units or units and cents (#3017).
CURRENCY_DECIMALS = (0, 2)

#: Upper bound on ``number_decimals``. Ten is past any real display need and
#: inside what ``Intl.NumberFormat``'s fraction-digit options accept.
NUMBER_DECIMALS_MAX = 10


def number_affix_field():
    """``number_prefix`` / ``number_suffix`` on both definition serializers (#1391).

    Declared explicitly rather than left to ``ModelSerializer`` for
    ``trim_whitespace=False``: a leading or trailing space (``"$ "``,
    ``" h"``) is the user's spacing choice, and DRF's default would silently
    eat it. NUL is already a 400 — DRF's ``CharField`` carries
    ``ProhibitNullCharactersValidator`` — so no ``reject_nul_byte`` call is
    needed.
    """
    return serializers.CharField(
        max_length=10, allow_blank=True, required=False, trim_whitespace=False,
    )


def number_decimals_field():
    """``number_decimals`` on both definition serializers (#1391).

    The model column is a ``PositiveSmallIntegerField`` (0-32767), but the
    useful and renderable range is 0-10; declaring ``max_value`` here puts that
    range in the API schema too. ``null`` means "as typed".
    """
    return serializers.IntegerField(
        min_value=0, max_value=NUMBER_DECIMALS_MAX, allow_null=True, required=False,
    )


def number_style_field():
    """``number_style`` on both definition serializers (#3017).

    Optional, so a client that never sends it keeps working and a create
    without it gets ``plain``. Display-only: it records which preset filled
    the prefix, suffix and decimals; it never changes the stored value.
    """
    return serializers.ChoiceField(
        choices=CustomFieldDefinition.NumberStyle.choices,
        required=False,
        help_text=(
            "The format preset: 'plain' (free prefix, suffix and decimals), "
            "'percent' (suffix '%', no prefix; values are stored as typed, so 25 "
            "means 25%) or 'currency' (prefix '$', no suffix, 0 or 2 decimals). "
            "Display-only; renderers read number_prefix, number_suffix and "
            "number_decimals. Only a number field can be non-plain."
        ),
    )


def _effective(attrs, instance, key):
    """The value *key* will have after this write: submitted, else stored."""
    if key in attrs:
        return attrs[key]
    if instance is not None:
        return getattr(instance, key)
    return NUMBER_FORMAT_DEFAULTS[key]


def _validate_number_style_consistency(attrs, instance):
    """A non-plain ``number_style`` must match the options it implies (#3017).

    The preset is intent metadata for the editor and the derived-field engine
    (#2665), while renderers read only prefix, suffix and decimals. If the two
    could disagree, a "percent" field could render as ``$25`` and #2665 would
    divide a currency amount by 100. So each rule is checked against the
    values the row will hold after this write (submitted, else stored) and
    is a 400 naming the offending option — never a 500 from a later layer.
    ``plain`` carries no rule: it is every pre-#3017 field, including legacy
    ``%``-suffix ones, which must keep working exactly as before.
    """
    S = CustomFieldDefinition.NumberStyle
    style = _effective(attrs, instance, "number_style")
    if style == S.PLAIN:
        return
    prefix = _effective(attrs, instance, "number_prefix")
    suffix = _effective(attrs, instance, "number_suffix")
    decimals = _effective(attrs, instance, "number_decimals")
    errors = {}
    if style == S.PERCENT:
        if prefix != "":
            errors["number_prefix"] = "A percent field has no prefix."
        if suffix != "%":
            errors["number_suffix"] = "A percent field's suffix must be '%'."
    elif style == S.CURRENCY:
        if prefix != "$":
            errors["number_prefix"] = "A currency field's prefix must be '$'."
        if suffix != "":
            errors["number_suffix"] = "A currency field has no suffix."
        if decimals not in CURRENCY_DECIMALS:
            errors["number_decimals"] = "A currency field shows 0 or 2 decimal places."
    if errors:
        raise serializers.ValidationError(errors)


def validate_number_format(attrs, instance, field_type):
    """The number-format rules shared by both definition serializers (#1391).

    The options only mean something on a ``number`` field. On any other type:

    * a *submitted* non-default value is a 400 — the same "say so rather than
      silently discard" reasoning as ``choices`` on a non-choice type;
    * every option is then reset to its default, which is what clears stored
      options when a field with no values is retyped away from ``number``
      (``validate_field_type`` already blocks a retype once values exist). A
      PATCH that only sends ``field_type`` must not leave a ``$`` prefix behind
      on a text field, where it would reappear if the field were ever retyped
      back.

    Submitting the defaults on a non-number type is accepted, so a client can
    always send every key. Mutates *attrs*.

    On a number field, a non-plain ``number_style`` (#3017) must agree with
    the prefix, suffix and decimals; see
    :func:`_validate_number_style_consistency`.
    """
    if field_type == CustomFieldDefinition.FieldType.NUMBER:
        _validate_number_style_consistency(attrs, instance)
        return
    for key, default in NUMBER_FORMAT_DEFAULTS.items():
        if key in attrs and attrs[key] != default:
            raise serializers.ValidationError({
                key: "Number format options can only be set on a number field."
            })
    attrs.update(NUMBER_FORMAT_DEFAULTS)


#: Threshold marking (#1122). The number pair applies to ``number`` fields,
#: the signed day-offset pair to ``date`` fields; the direction is shared.
THRESHOLD_NUMBER_KEYS = ("threshold_warn", "threshold_alert")
THRESHOLD_DATE_KEYS = ("threshold_warn_days", "threshold_alert_days")
#: #2219. The bounds of a ``band`` (``number`` fields), in the order their
#: values must increase, and the fixed-date pair (``date`` fields).
THRESHOLD_BAND_KEYS = (
    "threshold_low_alert", "threshold_low_warn", "threshold_high_warn", "threshold_high_alert",
)
THRESHOLD_FIXED_DATE_KEYS = ("threshold_warn_date", "threshold_alert_date")
_THRESHOLD_BAND_LABELS = {
    "threshold_low_alert": "low alert", "threshold_low_warn": "low warning",
    "threshold_high_warn": "high warning", "threshold_high_alert": "high alert",
}
#: Bounds: far past any real display need, and inside what a JS number and
#: the client's ``Date`` arithmetic handle exactly. Days span about ten years.
THRESHOLD_VALUE_MAX = 1e15
THRESHOLD_DAYS_MAX = 3650


def threshold_value_field():
    """A number threshold (#1122) or band bound (#2219): a finite float or null.

    ``min_value``/``max_value`` put the bound in the API schema. DRF's
    ``FloatField`` already rejects NaN and infinity ("A valid number is
    required."), which is the message a client sees; NaN would pass both
    bound comparisons, so :func:`validate_thresholds` keeps its own finite
    check as defense in depth in case that DRF behavior ever changes.
    """
    return serializers.FloatField(
        min_value=-THRESHOLD_VALUE_MAX, max_value=THRESHOLD_VALUE_MAX,
        allow_null=True, required=False,
    )


def threshold_days_field():
    """``threshold_warn_days`` / ``threshold_alert_days`` (#1122): a signed
    day offset from today (negative = before today), or null."""
    return serializers.IntegerField(
        min_value=-THRESHOLD_DAYS_MAX, max_value=THRESHOLD_DAYS_MAX,
        allow_null=True, required=False,
    )


def threshold_date_field():
    """``threshold_warn_date`` / ``threshold_alert_date`` (#2219): a calendar
    date the field's value is compared with, or null. A plain date on purpose:
    neither side has a time, so the mark is the same in every timezone."""
    return serializers.DateField(allow_null=True, required=False)


def _assert_strict_threshold_pair(direction, warn, alert, alert_key):
    """Refuse a pair whose alert is not strictly beyond its warning.

    Equal values would make the warning level unreachable.
    """
    if warn is None or alert is None:
        return
    beyond = alert > warn if direction == "above" else alert < warn
    if not beyond:
        raise serializers.ValidationError({
            alert_key: f"The alert threshold must be {direction} the warning threshold."
        })


def _assert_threshold_band(bounds):
    """The rules for a ``band``'s four *bounds* (#2219), keyed like the columns.

    Both sides are required: with one side only, the field is an ``above`` or
    ``below`` threshold, and two ways to store one meaning would have to be
    kept equal everywhere. Strictly increasing bounds mean a value can cross at
    most one side, so a mark never has to choose between "low" and "high".
    """
    empty = [
        warn_key
        for warn_key, alert_key in (
            ("threshold_low_warn", "threshold_low_alert"),
            ("threshold_high_warn", "threshold_high_alert"),
        )
        if bounds[warn_key] is None and bounds[alert_key] is None
    ]
    if empty:
        raise serializers.ValidationError({
            key: "Set a low and a high threshold, or use above or below." for key in empty
        })
    present = [key for key in THRESHOLD_BAND_KEYS if bounds[key] is not None]
    for lower, upper in zip(present, present[1:]):
        if not bounds[lower] < bounds[upper]:
            raise serializers.ValidationError({
                upper: (
                    f"The {_THRESHOLD_BAND_LABELS[upper]} threshold must be above "
                    f"the {_THRESHOLD_BAND_LABELS[lower]} threshold."
                )
            })


def validate_thresholds(attrs, instance, field_type):
    """The threshold-marking rules for both definition serializers (#1122, #2217, #2219).

    Display-only config: a card field marks the value on the card face, a
    swimlane field marks it on the lane band and in lane details. A field has
    one *shape*: off, a one-sided number pair, a number ``band``, a pair of day
    offsets, or a pair of fixed dates.
    The rules mirror :func:`validate_number_format`:

    * **Partial PATCH reads through.** Keys the caller did not submit come
      from *instance*, so a PATCH that changes only ``threshold_alert`` is
      checked against the stored direction and warning value. A retype
      (only possible while the field has no values, #1121) does not read
      through: thresholds never carry across a type change.
    * **Stored #2219 values give way.** A band bound or fixed date that was not
      submitted and does not fit the resulting shape is cleared, not refused,
      and day offsets, submitted or stored, displace unsubmitted stored dates
      (an older instance can leave both on one row). A client that knows only
      the five #1122 keys cannot send a null for a key it has never heard of,
      so without this it could neither turn such a field off nor change it, and
      a row an older instance turned off mid-deploy could not be saved again.
      *Submitted* values that do not fit are still refused.
    * **Wrong type is a 400**, keyed on the field: a non-null number value on
      a date field, a day value on a number field, or any non-default value
      on a type without thresholds. The other type's keys (or, on a type
      without thresholds, every key) are then reset to their defaults, which is
      what clears stored values when an empty field is retyped.
    * **Direction and values are coupled.** Direction ``""`` (off) requires
      every value to be null, so an "off" field never carries a hidden
      threshold that would reappear when switched on. A set direction needs
      at least one value of the type's pair; see
      :func:`_assert_threshold_band` for ``band``.
    * **Day offsets or fixed dates, never both.** Which of a mixed pair comes
      first would change from day to day, so its order could not be checked.
    * **Strict ordering.** With both set, the alert threshold must lie
      strictly beyond the warning in the direction (above: alert > warn;
      below: alert < warn). A direction change re-checks the stored pair.
    * **Finite bounds.** NaN and infinity are refused, not stored.

    Boundaries are inclusive (above means value >= threshold) and date
    offsets are evaluated in the viewer's timezone; both are client-side
    rendering rules, documented in docs/api/board-custom-fields.md. Mutates *attrs*: on
    return it holds every key of ``THRESHOLD_DEFAULTS`` with its effective value.
    """
    for key in THRESHOLD_NUMBER_KEYS + THRESHOLD_BAND_KEYS:
        value = attrs.get(key)
        # Defense in depth: FloatField rejects NaN/infinity first, so this is
        # unreachable through the serializer today (see threshold_value_field).
        if value is not None and not math.isfinite(value):
            raise serializers.ValidationError({key: "Thresholds must be finite numbers."})

    field_types = CustomFieldDefinition.FieldType
    if field_type == field_types.NUMBER:
        own, own_label = THRESHOLD_NUMBER_KEYS, "number"
        own_new = THRESHOLD_BAND_KEYS
        other = THRESHOLD_DATE_KEYS + THRESHOLD_FIXED_DATE_KEYS
    elif field_type == field_types.DATE:
        own, own_label = THRESHOLD_DATE_KEYS, "date"
        own_new = THRESHOLD_FIXED_DATE_KEYS
        other = THRESHOLD_NUMBER_KEYS + THRESHOLD_BAND_KEYS
    else:
        for key, default in THRESHOLD_DEFAULTS.items():
            if key in attrs and attrs[key] != default:
                raise serializers.ValidationError({
                    key: "Thresholds can only be set on a number or date field."
                })
        attrs.update(THRESHOLD_DEFAULTS)
        return

    read_through = instance is not None and instance.field_type == field_type

    def effective(key):
        if key in attrs:
            return attrs[key]
        if read_through:
            return getattr(instance, key)
        return THRESHOLD_DEFAULTS[key]

    direction = effective("threshold_direction")
    is_band = direction == CustomFieldDefinition.ThresholdDirection.BAND
    if is_band and own_label == "date":
        raise serializers.ValidationError({
            "threshold_direction": "A band can only be set on a number field."
        })
    for key in other:
        if attrs.get(key) is not None:
            raise serializers.ValidationError({
                key: f"This threshold does not apply to a {own_label} field."
            })

    warn, alert = effective(own[0]), effective(own[1])
    submitted_new = [key for key in own_new if attrs.get(key) is not None]
    off_error = {
        "threshold_direction": (
            "Choose a direction (above, below or band), or clear the threshold values."
            if own_label == "number"
            else "Choose a direction (above or below), or clear the threshold values."
        )
    }
    if own_label == "number":
        new_fits = is_band
        if submitted_new and direction != "" and not is_band:
            raise serializers.ValidationError({
                submitted_new[0]: "This threshold needs the band direction."
            })
    else:
        new_fits = direction != "" and warn is None and alert is None
    new = {
        key: attrs[key] if key in attrs else effective(key) if new_fits else None
        for key in own_new
    }

    if direction == "":
        if warn is not None or alert is not None or submitted_new:
            raise serializers.ValidationError(off_error)
    elif is_band:
        for key, value in zip(own, (warn, alert)):
            if value is not None:
                raise serializers.ValidationError({
                    key: "Clear this threshold: a band uses the low and high thresholds."
                })
        _assert_threshold_band(new)
    else:
        set_dates = [key for key in own_new if new[key] is not None]
        if set_dates and (warn is not None or alert is not None):
            raise serializers.ValidationError({
                set_dates[0]: "Use days from today or fixed dates, not both."
            })
        if set_dates:
            _assert_strict_threshold_pair(direction, *new.values(), own_new[1])
        elif warn is None and alert is None:
            raise serializers.ValidationError({
                own[0]: "Set a warning or an alert threshold, or turn thresholds off."
            })
        else:
            _assert_strict_threshold_pair(direction, warn, alert, own[1])

    attrs["threshold_direction"] = direction
    attrs[own[0]], attrs[own[1]] = warn, alert
    attrs.update(new)
    attrs.update({key: None for key in other})


#: Upper bound on ``choice_colors`` entries: one per choice, and a choice-bearing
#: field may have at most 100 choices (``validate_definition_choices``). Checked
#: before anything else so an oversized map is refused without walking it.
CHOICE_COLORS_MAX = 100


def validate_choice_colors(attrs, instance, field_type):
    """The ``choice_colors`` rules shared by both definition serializers (#1391).

    ``choice_colors`` maps a choice's text to a palette key from
    :data:`boards.custom_field_types.CHOICE_COLOR_KEYS` or a ``#RRGGBB`` hex
    (#2096; see :func:`normalize_choice_color`). Must run *after*
    :func:`validate_definition_choices`, which leaves ``attrs["choices_json"]``
    holding the effective, cleaned choice list (submitted or stored).

    * The shape is always checked when submitted — a non-object, a non-string
      or NUL-bearing key, a value that is neither a palette key nor a
      ``#RRGGBB`` hex, or more than :data:`CHOICE_COLORS_MAX` entries is a 400
      keyed to ``choice_colors``. Hex is accepted since #2096 ("custom colors
      everywhere", superseding #1391's palette-keys-only rule): the frontend
      derives a legible fg/bg pair for any hex (``colorChipStyle``), so contrast
      no longer depends on the server storing only colors the frontend defined.
      Hex is stored as canonical upper-case ``#RRGGBB``; ``#RGB``, CSS names and
      a wrong-case key (``RED``) stay a 400.
    * On a choice-bearing type, entries whose key is not one of the effective
      choices are **pruned**, not refused. The choice text is the key, so a
      request that renames or removes a choice and still carries the old
      color (or a stale editor that never saw the rename) just loses that
      entry — "renaming a choice resets its color". The same pruning runs on
      a PATCH that changes only ``choices``: the stored map is re-filtered
      against the new list, so a stale key never survives in the column.
    * On any other type, a submitted *non-empty* map is a 400 (say so rather
      than silently discard, the ``choices`` rule); ``{}`` is always
      accepted so a client can send the key unconditionally. The column is
      then reset to ``{}``, which is what clears colors when a field is
      retyped away from dropdown / multi-select.

    Mutates *attrs*.
    """
    submitted = "choice_colors" in attrs
    colors = attrs["choice_colors"] if submitted else (
        instance.choice_colors if instance is not None else {}
    )
    if submitted:
        _check_choice_colors_shape(colors)

    if field_type not in CHOICE_TYPES:
        if submitted and colors:
            raise serializers.ValidationError({
                "choice_colors": (
                    "Choice colors can only be set on a dropdown or "
                    "multi-select field."
                )
            })
        attrs["choice_colors"] = {}
        return

    # Read side of a stored map: tolerate anything malformed by dropping it,
    # rather than failing a PATCH that never touched colors.
    if not isinstance(colors, dict):
        colors = {}
    choices = set(attrs.get("choices_json") or [])
    # The value is normalized here too, not just checked: a submitted map has
    # passed the shape check, but a stored one is re-filtered on every PATCH, and
    # this comprehension is what keeps a hex from being silently erased (#2096).
    pruned = {}
    for key, value in colors.items():
        color = normalize_choice_color(value)
        if isinstance(key, str) and key.strip() in choices and color is not None:
            pruned[key.strip()] = color
    attrs["choice_colors"] = pruned


#: A custom choice color (#2096). fullmatch, not ^...$: "$" also matches before
#: a trailing newline. Six digits only — the stored form is the canonical one.
_CHOICE_HEX_RE = re.compile(r"#[0-9A-Fa-f]{6}")

#: The 400 message for a value that is neither a palette key nor hex.
CHOICE_COLOR_ERROR = (
    f"Choice colors must be one of: {', '.join(CHOICE_COLOR_KEYS)}, "
    "or a hex color as #RRGGBB."
)


def normalize_choice_color(value):
    """Return *value* as a stored choice color, or ``None`` if it is not one.

    A palette key is returned as is (keys are case-sensitive: ``RED`` is not
    ``red``, so a client cannot store two spellings of one key). A ``#RRGGBB``
    hex is returned upper-cased, so the stored map always matches the schema's
    ``^#[0-9A-F]{6}$`` and the frontend compares hex by string equality.
    """
    if not isinstance(value, str):
        return None
    if value in CHOICE_COLOR_KEYS:
        return value
    if _CHOICE_HEX_RE.fullmatch(value):
        return value.upper()
    return None


def _check_choice_colors_shape(colors):
    """Raise a 400 keyed to ``choice_colors`` unless *colors* is well-formed."""
    if not isinstance(colors, dict):
        raise serializers.ValidationError({
            "choice_colors": "Choice colors must be an object mapping a choice to a color."
        })
    if len(colors) > CHOICE_COLORS_MAX:
        raise serializers.ValidationError({
            "choice_colors": f"At most {CHOICE_COLORS_MAX} choice colors are allowed."
        })
    for key, value in colors.items():
        # JSON object keys are always strings; the NUL check is the reachable
        # one (Postgres refuses \x00 inside a jsonb string — a 500 otherwise).
        if not isinstance(key, str) or "\x00" in key:
            raise serializers.ValidationError({
                "choice_colors": "Choice color keys must be choice names without NUL (0x00) characters."
            })
        if normalize_choice_color(value) is None:
            raise serializers.ValidationError({"choice_colors": CHOICE_COLOR_ERROR})


#: The OpenAPI shape of one ``choice_colors`` value: a palette key or, since
#: #2096, an upper-case hex. ``anyOf`` keeps both branches exact for generated
#: clients and the schema fuzzer; responses always match because the server
#: stores hex upper-cased (:func:`normalize_choice_color`).
CHOICE_COLOR_VALUE_SCHEMA = {
    "type": "string",
    "anyOf": [
        {"enum": list(CHOICE_COLOR_KEYS)},
        {"pattern": "^#[0-9A-F]{6}$"},
    ],
}


@extend_schema_field({
    "type": "object",
    "additionalProperties": CHOICE_COLOR_VALUE_SCHEMA,
})
class ChoiceColorsField(serializers.JSONField):
    """``choice_colors`` on the two custom-field-definition serializers (#1391, #2096).

    Schema-only subclass, the :class:`ChoicesField` pattern: the model column
    is a ``JSONField``, which drf-spectacular would describe with no ``type``,
    and generated clients would get ``any``. Validation is cross-field (keys
    are checked against the effective ``choices`` and the effective type), so
    it lives in :func:`validate_choice_colors`, called from ``validate()``.
    """


@extend_schema_field({
    "type": "object",
    "additionalProperties": {"type": "string", "enum": list(DIMENSION_RESOLUTIONS)},
})
class ChoiceResolutionsField(serializers.JSONField):
    """``choice_resolutions`` on a dimension field (#1921), schema-only like
    :class:`ChoiceColorsField`; the rules live in :func:`validate_dimension`."""


@extend_schema_field({"type": "object", "additionalProperties": {"type": "string"}})
class ChoiceRenamesField(serializers.JSONField):
    """``choice_renames`` on a definition write (#3489), schema-only like
    :class:`ChoiceColorsField`; the rules live in :func:`clean_choice_renames`."""


def clean_choice_renames(renames, *, stored_choices, new_choices, is_dimension, is_class_field=False):
    """Validate a ``{old choice: new choice}`` map and return it trimmed (#3489).

    The server receives a whole new choice list, so it cannot tell a rename from
    a remove plus an add: the client says which it was, and the cards holding
    the old text follow. Entries that rename nothing are dropped, and a map with
    nothing left is ``{}``, which behaves like no map at all.

    ``stored_choices`` is the field's list before the save (``None`` on create)
    and ``new_choices`` the submitted one (``None`` when the body has none).
    Called in ``validate()`` and again by the update view under the board and
    definition locks, where a choice another admin changed meanwhile is a 400.

    A new name that is a stored choice not itself renamed is refused: cards
    already hold it, so two choices would merge and a card could change from
    done to open. Swaps and chains rename every name they touch, so they pass.

    ``is_class_field`` allows it on the board's class of service field too
    (#1103): without a rename its cards would leave their class, and its limit.
    """
    def refuse(message):
        # A list, so the body has one shape whether validate() or the view's
        # locked re-check raises it (see ``assert_dimension_can_turn_off``).
        raise serializers.ValidationError({"choice_renames": [message]})

    if not isinstance(renames, dict):
        refuse("Choice renames must be an object mapping an old choice name to its new name.")
    if len(renames) > CHOICE_COLORS_MAX:
        refuse(f"At most {CHOICE_COLORS_MAX} choice renames are allowed.")
    cleaned = {}
    for raw_old, raw_new in renames.items():
        for name in (raw_old, raw_new):
            if not isinstance(name, str) or not name.strip() or "\x00" in name:
                refuse("Choice renames must use non-empty choice names without NUL (0x00) characters.")
        old = raw_old.strip()
        if old in cleaned:
            refuse(f'"{old}" is renamed more than once.')
        cleaned[old] = raw_new.strip()
    cleaned = {old: new for old, new in cleaned.items() if old != new}
    if not cleaned:
        return {}
    if stored_choices is None or new_choices is None:
        refuse("Choice renames need the new choice list in the same request, on an existing field.")
    if not (is_dimension or is_class_field):
        refuse("Choice renames can only be used on a check or the board's class of service field.")
    if any(old not in stored_choices for old in cleaned):
        refuse("This field's choices have changed. Reload and try again.")
    for new in cleaned.values():
        if new not in new_choices:
            refuse(f'"{new}" is not in the new choice list.')
    if len(set(cleaned.values())) != len(cleaned):
        refuse("Two choices can't be renamed to the same name.")
    for new in cleaned.values():
        if new in stored_choices and new not in cleaned:
            refuse(f'"{new}" is already a choice on this field. Rename it too, or pick another name.')
    return cleaned


def assert_dimension_can_turn_off(definition):
    """Refuse turning ``is_dimension`` off while a stage depends on it.

    Raises a ``ValidationError`` keyed ``is_dimension`` with a one-message
    list, so the 400 body has the same shape whether it is raised during
    validation or under the lock in the view (the web app shows the message
    as is). Called from :func:`validate_dimension` and again
    by the update view under the board lock, since an entry requirement saved
    between validation and the write would otherwise slip past. The second
    call also sees a stage track saved in that window: the stage save locks
    the definition row before it reads ``is_dimension`` (#2835).

    A swimlane's not-applicable exception does not lock the switch on its own
    (#2832): one with no track is a leftover nothing can edit, and the update
    view deletes it with the flag.

    * A track binding on a non-dimension field would fail every later stage
      save of that column (``services.stages._clean_tracks``).
    * An entry requirement with ``satisfied`` on the field could never be met
      once the field stops being a dimension, so under Block or Hard no card
      could enter the column (#2831). The requirement is refused rather than
      rewritten or removed: it is the admin's rule, and changing it silently
      would be a hidden data change. The message names the stages so the
      admin knows which requirements to change first.
    """
    if StageTrack.objects.filter(field_definition=definition).exists():
        raise serializers.ValidationError({
            "is_dimension": [
                "This check is shown in a column. Remove it there first, in Column "
                "settings, then turn this off."
            ]
        })
    stages = list(dict.fromkeys(
        ColumnEntryRequirement.objects.filter(
            field_definition=definition, operator=ColumnEntryRequirement.Operator.SATISFIED,
        ).order_by("column__position", "column_id").values_list("column__name", flat=True)
    ))
    if stages:
        raise serializers.ValidationError({
            "is_dimension": [
                f"Entry requirements on {', '.join(stages)} need this check to be "
                "done. Change them in Rules & limits first, then turn this off."
            ]
        })


def validate_dimension(attrs, instance, field_type, renames=None):
    """``is_dimension`` and ``choice_resolutions`` rules (#1921).

    * ``is_dimension`` is valid only on a dropdown: a dimension has exactly one
      state at a time. Retyping a dimension away from dropdown is refused
      rather than silently clearing the flag, since stages may show it.
    * ``choice_resolutions`` maps a choice to ``open``, ``satisfied`` or
      ``not_applicable``. Like ``choice_colors``, entries for choices that no
      longer exist are pruned, and a choice missing from the map resolves to
      ``open``. A non-empty map is refused on a field that is not a dimension;
      ``{}`` is always accepted, and a field that stops being a dimension has
      its map cleared.
    * ``renames`` is the cleaned ``choice_renames`` map (#3489). A stored map the
      body does not replace follows it, or a client that sends only ``choices``
      and the renames would turn the renamed choice's done cards open. A
      submitted map wins: its keys are already the new names.

    Must run after :func:`validate_definition_choices`. Mutates *attrs*.
    """
    is_dim = attrs.get("is_dimension", instance.is_dimension if instance else False)
    if is_dim and field_type != CustomFieldDefinition.FieldType.DROPDOWN:
        key = "is_dimension" if "is_dimension" in attrs else "field_type"
        raise serializers.ValidationError({
            key: "Only a dropdown field can be a check."
        })
    if instance is not None and instance.is_dimension and not is_dim:
        assert_dimension_can_turn_off(instance)
    submitted = "choice_resolutions" in attrs
    resolutions = attrs["choice_resolutions"] if submitted else (
        instance.choice_resolutions if instance is not None else {}
    )
    if submitted:
        if not isinstance(resolutions, dict):
            raise serializers.ValidationError({
                "choice_resolutions": (
                    "Choice resolutions must be an object mapping a choice to a resolution."
                )
            })
        if len(resolutions) > CHOICE_COLORS_MAX:
            raise serializers.ValidationError({
                "choice_resolutions": f"At most {CHOICE_COLORS_MAX} choice resolutions are allowed."
            })
        for key, value in resolutions.items():
            if not isinstance(key, str) or "\x00" in key:
                raise serializers.ValidationError({
                    "choice_resolutions": (
                        "Choice resolution keys must be choice names without NUL (0x00) characters."
                    )
                })
            if value not in DIMENSION_RESOLUTIONS:
                raise serializers.ValidationError({
                    "choice_resolutions": (
                        "Choice resolutions must be one of: " + ", ".join(DIMENSION_RESOLUTIONS) + "."
                    )
                })
    if not is_dim:
        if submitted and resolutions:
            raise serializers.ValidationError({
                "choice_resolutions": "Choice resolutions can only be set on a check (`is_dimension`)."
            })
        attrs["choice_resolutions"] = {}
        return
    if not isinstance(resolutions, dict):
        resolutions = {}
    if renames and not submitted:
        # One pass over the old map, so a swap does not rename a key twice.
        resolutions = {renames.get(key, key): value for key, value in resolutions.items()}
    choices = set(attrs.get("choices_json") or [])
    attrs["choice_resolutions"] = {
        key.strip(): value
        for key, value in resolutions.items()
        if isinstance(key, str) and key.strip() in choices and value in DIMENSION_RESOLUTIONS
    }


@extend_schema_field({"type": "array", "items": {"type": "string"}})
class ChoicesField(serializers.JSONField):
    """``choices`` on the two custom-field-definition serializers (#1139).

    Schema-only subclass, exactly the pattern of :class:`AllowedPrioritiesField`
    and :class:`CustomFieldValuesField`: ``choices_json`` is a model
    ``JSONField``, which drf-spectacular describes with no ``type`` at all, so a
    client generated from the schema gets ``unknown``/``any`` for a field that
    has only ever carried a list of strings — the frontend has declared it
    ``string[]`` since #371.

    Deliberately *not* a ``ListField(child=CharField())``. Both serializers
    validate this field in ``validate()``, where the rules are cross-field: a
    dropdown needs at least one choice, a non-dropdown may not have any, choices
    must be unique, and at most 100 are allowed. A ``ListField`` would move the
    "not a list of strings" rejection into DRF's field machinery ahead of that
    method, changing the 400 body's error shape for existing API callers — which
    the backward-compatibility rules in `CLAUDE.md` do not allow. Declaring the
    shape here corrects the document without touching validation.
    """


#: Attribute :func:`annotate_has_values` sets and
#: ``CustomFieldDefinitionSerializer.get_has_values`` reads (#2202).
HAS_VALUES_ANNOTATION = "_has_values"


def annotate_has_values(queryset):
    """Annotate card-field definitions with whether any card holds a value.

    One correlated ``EXISTS`` per row inside the list query, so serializing a
    board's definitions costs no query per definition (#2202).
    """
    return queryset.annotate(**{
        HAS_VALUES_ANNOTATION: _db_models.Exists(
            CustomFieldValue.objects.filter(field_definition=_db_models.OuterRef("pk"))
        )
    })


# is_required is deprecated (#1433): kept for API compatibility (1.x contract
# forbids removing a serializer field), flagged in the schema, never enforced.
@extend_schema_serializer(deprecate_fields=["is_required"])
class CustomFieldDefinitionSerializer(serializers.ModelSerializer):
    """The board-scoped schema half of a custom field.

    ``position`` is read-only: it is assigned on create (append to the end) and
    changed only through the ``reorder`` action, which does the two-pass update
    that ``unique_together(board, position)`` requires. Letting a plain PATCH
    set it would make a unique violation the client's problem to untangle.

    ``choices_json`` is exposed as ``choices`` — the column name records the
    storage decision (a JSON list on the definition, not a separate table); the
    API does not need to repeat it.
    """

    choices = ChoicesField(source="choices_json", required=False)
    number_prefix = number_affix_field()
    number_suffix = number_affix_field()
    number_decimals = number_decimals_field()
    number_style = number_style_field()
    choice_colors = ChoiceColorsField(required=False)
    choice_resolutions = ChoiceResolutionsField(required=False)
    choice_renames = ChoiceRenamesField(
        required=False, write_only=True,
        help_text=(
            "Update only, dimension fields only. Maps an old choice name to its new "
            "name in the submitted `choices`; cards holding the old name are updated "
            "in the same save."
        ),
    )
    threshold_direction = serializers.ChoiceField(
        choices=CustomFieldDefinition.ThresholdDirection.choices,
        allow_blank=True, required=False,
    )
    threshold_warn = threshold_value_field()
    threshold_alert = threshold_value_field()
    threshold_warn_days = threshold_days_field()
    threshold_alert_days = threshold_days_field()
    threshold_low_alert = threshold_value_field()
    threshold_low_warn = threshold_value_field()
    threshold_high_warn = threshold_value_field()
    threshold_high_alert = threshold_value_field()
    threshold_warn_date = threshold_date_field()
    threshold_alert_date = threshold_date_field()
    has_values = serializers.SerializerMethodField(
        help_text=(
            "True when at least one card, archived cards included, holds a value "
            "for this field. While it is true the field's type cannot be changed."
        ),
    )

    class Meta:
        model = CustomFieldDefinition
        fields = [
            "id", "uid", "name", "field_type", "choices", "position",
            "show_on_card", "is_required", "help_text",
            "number_prefix", "number_suffix", "number_decimals", "choice_colors",
            # Additive (#3017): the number-format preset.
            "number_style",
            "threshold_direction", "threshold_warn", "threshold_alert",
            "threshold_warn_days", "threshold_alert_days",
            # Additive (#2219): band and fixed-date thresholds.
            "threshold_low_alert", "threshold_low_warn", "threshold_high_warn",
            "threshold_high_alert", "threshold_warn_date", "threshold_alert_date",
            "created_at", "has_values",
            # Additive (#1921): dimension fields.
            "is_dimension", "choice_resolutions",
            # Additive (#3489), write-only: never in a response, event or export.
            "choice_renames",
            # Additive (#2570): the set this field displays under, or null.
            # Read-only: membership is written through the field-set endpoint.
            "field_set",
        ]
        read_only_fields = ["id", "uid", "position", "created_at", "field_set"]
        # Schema-only (#1077, deprecated #1433): no model help_text migration.
        extra_kwargs = {
            "is_required": {"help_text": field_enforcement.CUSTOM_FIELD_IS_REQUIRED},
        }

    def validate_name(self, value):
        name = (value or "").strip()
        if not name:
            raise serializers.ValidationError("Name cannot be blank.")
        return reject_nul_byte(name, field_label="Name")

    def validate_help_text(self, value):
        return reject_nul_byte(value, field_label="Help text")

    @extend_schema_field(OpenApiTypes.BOOL)
    def get_has_values(self, obj):
        """Whether ``validate_field_type`` below would refuse a type change (#2202).

        Same rule as that check (``values.exists()``, so archived cards count),
        exposed so the field editor can lock the type picker up front instead
        of offering a click the server refuses. List reads annotate it with
        :func:`annotate_has_values` (one query for the whole list). Updates
        reuse the annotation from ``get_queryset`` (``refresh_from_db()``
        keeps it), so only a single instance without it, such as a create
        response, pays one ``EXISTS`` query.
        """
        annotated = getattr(obj, HAS_VALUES_ANNOTATION, None)
        if annotated is not None:
            return bool(annotated)
        if obj.pk is None:
            return False
        return obj.values.exists()

    def validate_field_type(self, value):
        """Freeze ``field_type`` once a card already holds a value for it (#1121).

        ``field_type`` decides how ``CustomFieldValue.value`` gets validated,
        cast, and rendered (see ``validate_custom_field_value`` below, board
        export, and the future Phase 2 per-type card rendering). None of those
        call sites revalidate or migrate existing rows when the type changes,
        so letting a PATCH flip e.g. ``text`` -> ``number`` after cards have
        free-text values would leave stale rows silently mismatched against
        their own definition — corrupt data that only surfaces later, in a
        crash or a misrender, far from the change that caused it.

        A field with zero values has never had a chance to accumulate that
        mismatch, so it stays freely editable. This intentionally does not
        implement a ``text`` -> ``dropdown`` conversion path: that needs an
        explicit decision on how existing free-text values map onto the new
        choice set, which #1121 defers rather than builds silently.
        """
        if (
            self.instance is not None
            and value != self.instance.field_type
            and self.instance.values.exists()
        ):
            raise serializers.ValidationError(
                "This field already has values; its type cannot be changed."
            )
        return value

    def validate(self, attrs):
        """Cross-field rules: choices (dropdown, multi-select), and the two caps.

        Reads through to the instance for fields the caller did not submit, so
        a PATCH that only flips ``show_on_card`` is still checked against the
        field's actual type rather than against a default.
        """
        instance = self.instance
        field_type = attrs.get(
            "field_type",
            instance.field_type if instance else CustomFieldDefinition.FieldType.TEXT,
        )
        # Popped here and kept on the serializer for the update view, so it can
        # never reach create() or update() as a model attribute (#3489).
        renames = attrs.pop("choice_renames", {})
        choices_submitted = "choices_json" in attrs
        validate_definition_choices(attrs, instance, field_type)
        self.choice_renames = clean_choice_renames(
            renames,
            stored_choices=instance.choices_json if instance is not None else None,
            new_choices=attrs["choices_json"] if choices_submitted else None,
            is_dimension=attrs.get("is_dimension", instance.is_dimension if instance else False),
            # A query, so only for a body that renames something.
            is_class_field=bool(renames) and is_class_field(instance),
        )
        validate_number_format(attrs, instance, field_type)
        validate_choice_colors(attrs, instance, field_type)
        validate_thresholds(attrs, instance, field_type)
        validate_dimension(attrs, instance, field_type, renames=self.choice_renames)

        board = self.context.get("board") or (instance.board if instance else None)
        if board is not None:
            # unique_together(board, name) is not reachable by DRF's automatic
            # UniqueTogetherValidator — `board` is not a serializer field (it is
            # supplied by the viewset from the URL), so without this check a
            # duplicate name reaches the database and surfaces as a 500 rather
            # than a 400 naming the field.
            name = attrs.get("name", instance.name if instance else None)
            if name is not None:
                clash = CustomFieldDefinition.objects.filter(board=board, name=name)
                if instance is not None and instance.pk is not None:
                    clash = clash.exclude(pk=instance.pk)
                if clash.exists():
                    raise serializers.ValidationError({
                        "name": "A custom field with this name already exists on this board."
                    })
            assert_definition_caps(
                board,
                instance=instance,
                show_on_card=attrs.get(
                    "show_on_card",
                    instance.show_on_card if instance else False,
                ),
                is_dimension=attrs.get(
                    "is_dimension",
                    instance.is_dimension if instance else False,
                ),
            )
        return attrs


class EntryRequirementWarningSerializer(serializers.Serializer):
    """One entry requirement a field change touches, or that no card can meet (#3675).

    Schema only: the rows are built by ``boards.services.entry_requirements``.
    """

    requirement_uid = serializers.CharField(read_only=True)
    column_uid = serializers.CharField(read_only=True)
    column_name = serializers.CharField(read_only=True)
    operator = serializers.ChoiceField(choices=ColumnEntryRequirement.Operator.choices, read_only=True)
    field_uid = serializers.CharField(read_only=True, allow_null=True)
    field_name = serializers.CharField(read_only=True, allow_null=True)
    field_set_name = serializers.CharField(read_only=True, allow_null=True)
    operand = serializers.CharField(read_only=True, allow_null=True)
    entry_enforcement = serializers.ChoiceField(
        choices=Column.EntryEnforcement.choices, read_only=True, allow_null=True,
        help_text="The column's mode. Null means its requirements are off.",
    )
    problem = serializers.ChoiceField(
        choices=["field_type", "too_few_choices", "no_done_choice"], read_only=True, allow_null=True,
        help_text="Why no card can meet the requirement, or null when one still can.",
    )


class CustomFieldDefinitionSavedSerializer(CustomFieldDefinitionSerializer):
    """The update response: the definition plus its impossible requirements (#3675).

    Schema only. The key stays off ``CustomFieldDefinitionSerializer``, which
    also renders the board read and the socket events.
    """

    entry_requirement_warnings = EntryRequirementWarningSerializer(many=True, read_only=True)

    class Meta(CustomFieldDefinitionSerializer.Meta):
        fields = [*CustomFieldDefinitionSerializer.Meta.fields, "entry_requirement_warnings"]


class ChoiceUsageSerializer(serializers.Serializer):
    """How many cards hold one choice of a dropdown field (#3489)."""

    choice = serializers.CharField(read_only=True)
    cards = serializers.IntegerField(read_only=True, help_text="Cards on the board, archived ones not included.")
    archived_cards = serializers.IntegerField(read_only=True)


class ChoiceUsageListSerializer(serializers.Serializer):
    """The ``choice-usage`` response: one entry per current choice, in choice order."""

    choices = ChoiceUsageSerializer(many=True, read_only=True)


def assert_field_set_cap(board, *, instance=None):
    """Enforce ``CustomFieldSet.SET_CAP`` for ``board``, or raise (#2570).

    Called from :class:`CustomFieldSetSerializer.validate` (a 400 with a
    field-shaped body) and again by the viewset inside its board-row-locked
    transaction, so two concurrent creates cannot both read a count of 9 and
    land an 11th set. Same two-call-site shape as ``assert_definition_caps``.
    """
    if instance is not None and instance.pk is not None:
        return
    if CustomFieldSet.objects.filter(board=board).count() >= CustomFieldSet.SET_CAP:
        raise serializers.ValidationError({
            "detail": (
                f"This board has reached its {CustomFieldSet.SET_CAP}-set limit. "
                "Delete a set to add a new one."
            )
        })


class _IdListField(serializers.ListField):
    """A list of ids read through ``reader(instance)`` and written as given.

    One key for both directions, so the API and the TS interface name the
    relation once. ``reader`` iterates ``.all()`` so a prefetch serves it.
    """

    def __init__(self, *, reader, **kwargs):
        self._reader = reader
        super().__init__(**kwargs)

    def get_attribute(self, instance):
        return self._reader(instance)

    def to_representation(self, data):
        return list(data)


class CustomFieldSetSerializer(serializers.ModelSerializer):
    """A board's named group of card custom fields (#2570). Display only.

    ``field_ids`` is the set's membership, in board field order on read. On
    write it replaces the membership: a listed field from another set moves
    here, and a field left out returns to "Other fields". It is the only write
    path for ``CustomFieldDefinition.field_set``.

    ``swimlanes`` holds lane ids and is meaningful only when ``scope`` is
    ``swimlanes``; ``all`` clears it, so a stale lane list cannot linger behind
    a scope that ignores it.

    The board comes from ``context["board"]`` and is required: without it the
    ids in ``field_ids`` / ``swimlanes`` could not be checked against a board,
    so validation refuses rather than skipping the check (#1075).
    """

    field_ids = _IdListField(
        reader=lambda obj: [f.id for f in sorted(obj.fields.all(), key=lambda f: (f.position, f.id))],
        child=serializers.IntegerField(min_value=1, max_value=MAX_DB_INT), required=False,
        max_length=CustomFieldDefinition.MAX_PER_BOARD,
        help_text=(
            "Custom field ids on this board that belong to the set, in board field "
            "order. On write, replaces the membership: a listed field moves here "
            "from any other set; a field left out returns to Other fields."
        ),
    )
    swimlanes = _IdListField(
        reader=lambda obj: sorted(s.id for s in obj.swimlanes.all()),
        child=serializers.IntegerField(min_value=1, max_value=MAX_DB_INT), required=False, max_length=200,
        help_text="Swimlane ids the set applies to when scope is 'swimlanes'; empty when scope is 'all'.",
    )
    description = serializers.CharField(
        max_length=CustomFieldSet.MAX_DESCRIPTION_LENGTH, required=False,
        allow_blank=True, allow_null=True,
    )

    class Meta:
        model = CustomFieldSet
        fields = [
            "id", "uid", "name", "description", "position", "default_size", "scope",
            "swimlanes", "field_ids", "created_at",
        ]
        read_only_fields = ["id", "uid", "position", "created_at"]

    def validate_name(self, value):
        name = (value or "").strip()
        if not name:
            raise serializers.ValidationError("Name cannot be blank.")
        return reject_nul_byte(name, field_label="Name")

    def validate_description(self, value):
        if value is None:
            return None
        value = reject_nul_byte(value.strip(), field_label="Description")
        return value or None

    def validate(self, attrs):
        board = self.context.get("board")
        if board is None:
            # Absent-input guard (#1075): never validate ids without a board.
            raise serializers.ValidationError({"detail": "A board is required to validate a field set."})
        instance = self.instance
        if "field_ids" in attrs:
            attrs["field_ids"] = list(dict.fromkeys(attrs["field_ids"]))
        if "swimlanes" in attrs:
            attrs["swimlanes"] = sorted(set(attrs["swimlanes"]))
        self.check_references(board, attrs)
        # Lanes are only touched when the request submits scope or swimlanes.
        # Forcing them otherwise would let a queued rename, validated before
        # another admin's scope change, clear that admin's lanes; and a set
        # whose last lane was deleted could never be renamed.
        if instance is None or "scope" in attrs or "swimlanes" in attrs:
            scope = attrs.get("scope", instance.scope if instance else CustomFieldSet.Scope.ALL)
            if scope == CustomFieldSet.Scope.ALL:
                attrs["swimlanes"] = []
            else:
                lanes = attrs.get("swimlanes")
                if lanes is None:
                    lanes = list(instance.swimlanes.values_list("pk", flat=True)) if instance else []
                if not lanes:
                    raise serializers.ValidationError(
                        {"swimlanes": "Choose at least one swimlane, or show the set on every card."}
                    )
        assert_field_set_cap(board, instance=instance)
        return attrs

    def check_references(self, board, attrs):
        """Check the name is free and every submitted id belongs to ``board``.

        Runs at validation and again by the viewset under the board lock: a
        concurrent create, rename or lane delete between the two would
        otherwise surface as an IntegrityError (a 500).
        """
        instance = self.instance
        name = attrs.get("name")
        if name is not None:
            clash = CustomFieldSet.objects.filter(board=board, name=name)
            if instance is not None:
                clash = clash.exclude(pk=instance.pk)
            if clash.exists():
                raise serializers.ValidationError({"name": ["A field set with this name already exists on this board."]})
        ids = attrs.get("field_ids")
        if ids and CustomFieldDefinition.objects.filter(board=board, pk__in=ids).count() != len(ids):
            raise serializers.ValidationError({"field_ids": ["Every entry must be a custom field on this board."]})
        lane_ids = attrs.get("swimlanes")
        if lane_ids and Swimlane.objects.filter(board=board, pk__in=lane_ids).count() != len(lane_ids):
            raise serializers.ValidationError({"swimlanes": ["Every entry must be a swimlane on this board."]})

    def _apply_membership(self, field_set, field_ids):
        """Replace the set's membership; return the ids of other sets that lost fields."""
        if field_ids is None:
            return set()
        moved_from = set(
            CustomFieldDefinition.objects.filter(pk__in=field_ids, field_set__isnull=False)
            .exclude(field_set=field_set).values_list("field_set_id", flat=True)
        )
        CustomFieldDefinition.objects.filter(field_set=field_set).exclude(pk__in=field_ids).update(field_set=None)
        CustomFieldDefinition.objects.filter(board_id=field_set.board_id, pk__in=field_ids).update(field_set=field_set)
        return moved_from

    def create(self, validated_data):
        field_ids = validated_data.pop("field_ids", None)
        lanes = validated_data.pop("swimlanes", [])
        field_set = CustomFieldSet.objects.create(**validated_data)
        field_set.swimlanes.set(lanes)
        self.affected_set_ids = self._apply_membership(field_set, field_ids)
        return field_set

    def update(self, instance, validated_data):
        field_ids = validated_data.pop("field_ids", None)
        lanes = validated_data.pop("swimlanes", None)
        for attr, value in validated_data.items():
            setattr(instance, attr, value)
        instance.save()
        if lanes is not None:
            instance.swimlanes.set(lanes)
        self.affected_set_ids = self._apply_membership(instance, field_ids)
        return instance


class CustomFieldValueSerializer(serializers.ModelSerializer):
    """Read representation of one card's value for one definition.

    Deliberately thin: it carries the definition's **id** and not its name or
    type, because the board's full definition list already reaches the client
    on board load (``BoardFullSerializer.custom_field_definitions``). Inlining
    the schema on every value would repeat it once per card per field.
    """

    class Meta:
        model = CustomFieldValue
        fields = ["field_definition", "value"]
        read_only_fields = fields


def _normalize_multi_select_value(definition, raw, stored=""):
    """Validate a ``multi_select`` value and return its canonical string (#1391).

    Accepted inputs, so that a client can round-trip what it read as well as
    send the natural shape:

    * a list of strings — the natural write shape;
    * a JSON array string — exactly what a read returns, so echoing a card's
      ``custom_field_values`` back is a no-op rather than a 400;
    * a plain non-JSON string — one entry, the way a dropdown value is written;
    * ``""``, ``null`` or ``[]`` — clear the field.

    Every entry must be one of the definition's ``choices`` **or** an entry
    already in *stored* (the owner's current value). The second half is the
    "orphan and keep" rule: renaming or removing a choice never rewrites stored
    values, so a card can carry an entry that is no longer a choice, and
    editing that card's other entries must not 400 on it. An orphan can be
    kept or dropped, never added.

    The 500-character cap applies to the *encoded* string, since that is what
    reaches the indexed column; overflow is a 400. NUL is rejected like any
    other text value (#1184).
    """
    if isinstance(raw, list):
        entries = raw
    else:
        text = str(raw).strip()
        if text == "":
            return ""
        entries = None
        if text.startswith("["):
            # Bounded before parsing: no legal value is longer than the cap
            # once canonical, and whitespace padding cannot plausibly make an
            # honest echo four times longer. json.loads on a deeply nested
            # "[[[[..." raises RecursionError, which must stay a 400 (the
            # text is then read as one entry and refused as not a choice),
            # never a 500.
            if len(text) > CustomFieldDefinition.MAX_VALUE_LENGTH * 4:
                raise serializers.ValidationError(
                    f"'{definition.name}' value is longer than "
                    f"{CustomFieldDefinition.MAX_VALUE_LENGTH} characters."
                )
            try:
                decoded = json.loads(text)
            except (ValueError, RecursionError):
                decoded = None
            if isinstance(decoded, list):
                # The value is a JSON string inside JSON, so a "\\ud800" escape
                # is decoded only here, after the request parser has run (#2085).
                # Refused before the "not a choice" message could echo it.
                code_point = first_lone_surrogate(decoded)
                if code_point is not None:
                    raise serializers.ValidationError(
                        f"Surrogate characters are not allowed: U+{code_point:X}."
                    )
                entries = decoded
        if entries is None:
            entries = [text]

    # A list longer than the cap cannot encode under it (each entry costs at
    # least three characters), so refuse it before walking it.
    if len(entries) > CustomFieldDefinition.MAX_VALUE_LENGTH:
        raise serializers.ValidationError(
            f"'{definition.name}' value is longer than "
            f"{CustomFieldDefinition.MAX_VALUE_LENGTH} characters."
        )

    allowed = set(definition.choices_json or []) | set(parse_multi_select(stored))
    cleaned = []
    for entry in entries:
        if not isinstance(entry, str):
            raise serializers.ValidationError(
                f"Each value of '{definition.name}' must be a string."
            )
        entry = reject_nul_byte(entry.strip(), field_label=definition.name)
        if entry == "":
            continue
        if entry not in allowed:
            raise serializers.ValidationError(
                f"'{entry}' is not a choice for '{definition.name}'."
            )
        cleaned.append(entry)

    encoded = encode_multi_select(
        canonical_multi_select(cleaned, definition.choices_json)
    )
    if len(encoded) > CustomFieldDefinition.MAX_VALUE_LENGTH:
        raise serializers.ValidationError(
            f"'{definition.name}' value is longer than "
            f"{CustomFieldDefinition.MAX_VALUE_LENGTH} characters."
        )
    return encoded


def canonical_number_text(text, parsed):
    """The stored form of a number custom-field value (#2218).

    Kept as typed (``"1.50"`` keeps its trailing zero, ``"1e3"`` its
    exponent) when it is plain ASCII without ``_``: every client parses that
    the way ``Decimal`` does. ``Decimal`` also accepts digit-group
    underscores (``1_000``) and non-ASCII digits (``"١٢"``), which
    JavaScript's ``Number()`` reads as ``NaN``, so those are stored as the
    ``Decimal``'s own string instead (``"1000"``, ``"12"``). Migration
    ``0102_canonicalize_custom_field_values`` applies the same rule to rows
    stored before it (inlined there: a migration must not import app code).
    """
    if text.isascii() and "_" not in text:
        return text
    return str(parsed)


def _normalize_custom_field_value(definition, raw, stored="", *, people=None):
    """Cast and validate one submitted value for *definition*.

    Returns the string to store; ``""`` means "clear this field". Raises
    ``serializers.ValidationError`` for anything the type does not accept.

    *stored* is the owner's current value for this definition (``""`` when
    unset or on create). Only ``multi_select`` and ``person`` read it — see
    :func:`_normalize_multi_select_value` for why.

    *people* is the board's :class:`~boards.services.person_fields.PersonPool`.
    Only ``person`` reads it, and without one nobody new can be named (#1075).

    Every type funnels through one text column, so this is the only thing
    standing between "number" meaning a number and it meaning whatever the
    client typed. Values are normalized to a canonical string form (ISO dates,
    ``"true"``/``"false"``) so that equality comparisons — the change diff in
    the service, and any future value filter — do not have to know the type.
    """
    T = CustomFieldDefinition.FieldType
    if raw is None:
        return ""
    if definition.field_type == T.MULTI_SELECT and not isinstance(raw, (bool, dict)):
        # Before the generic list rejection and length cap below: a list is
        # this type's natural shape, and the cap applies to the canonical
        # encoding, not to whatever spacing the client sent.
        return _normalize_multi_select_value(definition, raw, stored)
    if isinstance(raw, bool):
        # Checked before the str() below: str(True) is "True", which would then
        # have to be special-cased in every branch.
        if definition.field_type != T.CHECKBOX:
            raise serializers.ValidationError(
                f"'{definition.name}' does not accept a boolean."
            )
        return "true" if raw else "false"
    if isinstance(raw, (list, dict)):
        raise serializers.ValidationError(
            f"'{definition.name}' expects a single value."
        )

    text = str(raw).strip()
    if text == "":
        return ""

    if len(text) > CustomFieldDefinition.MAX_VALUE_LENGTH:
        raise serializers.ValidationError(
            f"'{definition.name}' value is longer than "
            f"{CustomFieldDefinition.MAX_VALUE_LENGTH} characters."
        )

    if definition.field_type == T.NUMBER:
        try:
            parsed = decimal.Decimal(text)
        except (decimal.InvalidOperation, ValueError):
            raise serializers.ValidationError(
                f"'{definition.name}' must be a number."
            ) from None
        if not parsed.is_finite():
            # Decimal accepts "NaN" and "Infinity"; neither is a number a user
            # can have meant, and both compare in surprising ways.
            raise serializers.ValidationError(
                f"'{definition.name}' must be a finite number."
            )
        return canonical_number_text(text, parsed)

    if definition.field_type == T.DATE:
        try:
            parsed_date = parse_date(text)
        except ValueError:
            # parse_date returns None for a string that is not date-shaped, but
            # raises for one that is well-formed and impossible ("2026-13-01").
            parsed_date = None
        if parsed_date is None:
            raise serializers.ValidationError(
                f"'{definition.name}' must be a date in YYYY-MM-DD format."
            )
        # Stored as YYYY-MM-DD whatever form parse_date accepted (#2218):
        # on Python 3.11+ that includes ``20260101``, ISO week dates with or
        # without a weekday (``2026-W01-1``, ``2026-W01``) and, through its
        # regex fallback, ``2026-1-5``. Clients read the value back as a
        # calendar date, so one spelling means no client has to parse them all.
        return parsed_date.isoformat()

    if definition.field_type == T.CHECKBOX:
        lowered = text.lower()
        if lowered in ("true", "1", "yes"):
            return "true"
        if lowered in ("false", "0", "no"):
            return "false"
        raise serializers.ValidationError(
            f"'{definition.name}' must be true or false."
        )

    if definition.field_type == T.DROPDOWN:
        if text not in (definition.choices_json or []):
            # Note this is also what makes a value referencing a since-removed
            # choice unwritable while leaving the already-stored value readable
            # — the history stays honest, the next write has to be valid.
            raise serializers.ValidationError(
                f"'{text}' is not a choice for '{definition.name}'."
            )
        return text

    if definition.field_type == T.PERSON:
        # An unchanged value passes whoever it names: a client that sends back
        # what it read must not get a 400 because someone left (#1392). One
        # message for every refusal, so it does not say whether an id exists,
        # is deactivated or has instance-wide access.
        if text != stored and (people is None or not people.accepts(text)):
            raise serializers.ValidationError(
                f"'{definition.name}' must be the id of an active member of this board."
            )
        return text

    if definition.field_type == T.URL:
        # Reuses the CardExternalRef.url rule (#352) rather than a second URL
        # validator: the value is rendered as an ``href`` on the card face and
        # the swimlane row header, so anything but an absolute http(s) URL with
        # a host is an XSS vector, and two validators for the same sink would be
        # free to drift. The validator raises *Django's* ValidationError, which
        # DRF does not translate inside a nested value — re-raise it as a DRF
        # error or a ``javascript:`` value becomes a 500 instead of a 400.
        # The value is stored as typed (scheme case included); the 500-char cap
        # above already applies, so longer URLs are rejected, not truncated.
        try:
            validate_external_ref_url(text)
        except DjangoValidationError as exc:
            raise serializers.ValidationError(
                [f"'{definition.name}': {message}" for message in exc.messages]
            ) from None
        return text

    # TEXT falls through to here, as does any field type this function does not
    # special-case above. Unlike NUMBER/DATE/CHECKBOX/DROPDOWN, none of which can
    # carry a NUL past their own parsing, free text can — and Postgres refuses to
    # store a string containing "\x00" outright (DataError, not a ValidationError),
    # the same gap #1184 closed on the definition serializers (see
    # reject_nul_byte's docstring). CardSerializer's and SwimlaneSerializer's
    # writable custom_field_values both funnel through this one function, so this
    # single check covers both write paths (#1188).
    return reject_nul_byte(text, field_label=definition.name)


def _recanonicalize_multi_select_hook_value(definition, value):
    """Re-canonicalize a multi-select value after the validator hooks ran.

    A hook may legitimately rewrite the value (``boards/hooks.py``), but the
    service diffs by string equality and every reader assumes the canonical
    encoding, so whatever a hook returns is put back into canonical form here.
    A hook that returns something that is not a JSON array of strings is a bug
    in that hook; the write is refused with a 400 rather than storing a value
    no reader can parse or silently discarding the hook's decision. The
    500-character cap is re-checked, since a hook can lengthen the value.
    """
    if value == "":
        return ""
    try:
        decoded = json.loads(value) if isinstance(value, str) else None
    except (ValueError, RecursionError):
        decoded = None
    if not isinstance(decoded, list) or not all(isinstance(e, str) for e in decoded):
        raise serializers.ValidationError(
            f"'{definition.name}' was rewritten by a validator into an invalid "
            "multi-select value."
        )
    encoded = encode_multi_select(
        canonical_multi_select(
            [entry for entry in decoded if entry.strip()], definition.choices_json
        )
    )
    if len(encoded) > CustomFieldDefinition.MAX_VALUE_LENGTH:
        raise serializers.ValidationError(
            f"'{definition.name}' value is longer than "
            f"{CustomFieldDefinition.MAX_VALUE_LENGTH} characters."
        )
    return encoded


def _run_custom_field_validator_hooks(definition, value, *, hook_name="CUSTOM_FIELD_VALIDATORS", people=None):
    """Apply a ``boards.hooks`` validator list to a normalized value.

    Read off the module object on every call, never bound at import time, so an
    enterprise ``AppConfig.ready()`` that appends to the list is honored — the
    stability guarantee in ``boards/hooks.py``.

    ``hook_name`` selects the list: card values use the default
    ``CUSTOM_FIELD_VALIDATORS``; swimlane values pass
    ``SWIMLANE_CUSTOM_FIELD_VALIDATORS``. They are deliberately separate lists
    rather than one list fed both definition types — see the reasoning on the
    hook itself.

    *people* is the pool a person value was checked against (#1392). A hook
    may refuse or clear a person, or name someone else in that pool; without a
    pool (an import) it cannot name anyone else.
    """
    from . import hooks as _hooks

    submitted = value
    for validator in getattr(_hooks, hook_name):
        try:
            replacement = validator(definition, value)
        except DjangoValidationError as exc:
            raise serializers.ValidationError(list(exc.messages)) from None
        if replacement is not None:
            value = replacement
    if definition.field_type == CustomFieldDefinition.FieldType.MULTI_SELECT:
        value = _recanonicalize_multi_select_hook_value(definition, value)
    if (
        definition.field_type == CustomFieldDefinition.FieldType.PERSON
        and value not in ("", submitted)
        and (people is None or not people.accepts(value))
    ):
        raise serializers.ValidationError(
            f"'{definition.name}' was rewritten by a validator into someone who "
            "is not an active member of this board."
        )
    return value


@extend_schema_field({
    "type": "array",
    "items": {
        "type": "object",
        "properties": {
            "field_definition": {
                "type": "integer",
                "description": "CustomFieldDefinition id, scoped to the card's board.",
            },
            "value": {
                "type": "string",
                "description": (
                    "Value as a string; empty string clears the field. Numbers as "
                    "written, dates as YYYY-MM-DD, checkboxes as 'true'/'false', "
                    "multi-selects as a JSON array string such as '[\"a\",\"b\"]' "
                    "(a write may also send an array of strings), people as the "
                    "user's id in decimal digits."
                ),
            },
        },
        "required": ["field_definition", "value"],
    },
})
class CustomFieldValuesField(serializers.Field):
    """The ``custom_field_values`` field on :class:`CardSerializer`.

    The ``extend_schema_field`` above is not decoration: a bare
    ``serializers.Field`` has no type drf-spectacular can infer, so without it
    the generated OpenAPI schema describes this as a plain ``string`` and a
    client generated from that schema rejects every card (#1108 was the same
    class of bug).

    One field rather than the read/write pair used for labels (``labels`` +
    ``label_ids``) because the payload shape is the same in both directions:
    a list of ``{"field_definition": <id>, "value": "<string>"}``. A client can
    therefore round-trip the representation it was given, which the 1.0
    backward-compatibility contract effectively requires of anything embedded
    in the card body.

    A write names only the fields it wants to change; unnamed fields are left
    alone. Sending ``""`` or ``null`` for a field clears it.

    Definitions are resolved **scoped to the card's board**, so a definition id
    belonging to another board is a 400 and never a silent cross-board write
    (IDOR). The board comes from serializer context, and a serializer built
    without it rejects every id rather than falling back to an unscoped lookup
    — the same fail-closed posture as ``label_ids`` and ``assignee_id``.
    """

    # No braces in these strings: DRF runs every message through str.format(),
    # so a literal "{field_definition, value}" is read as a format field and
    # raises KeyError instead of reporting the validation error.
    default_error_messages = {
        "not_a_list": (
            "Expected a list of objects, each with a field_definition and a value."
        ),
        "not_an_object": (
            "Each entry must be an object with a field_definition and a value."
        ),
        "no_board": (
            "Custom field values cannot be resolved without board context."
        ),
    }

    def __init__(self, **kwargs):
        kwargs.setdefault("required", False)
        super().__init__(**kwargs)

    def get_attribute(self, instance):
        # Read the list _card_queryset() parks with to_attr (#1212) instead of
        # the related manager: .all() on the manager re-clones a QuerySet per
        # card even on a prefetch-cache hit. The accessor falls back to the
        # manager for cards that did not come through _card_queryset().
        return _card_custom_field_values(instance)

    def to_representation(self, value):
        # `value` is the parked list (or, on the cold path, a QuerySet that
        # reads any plain prefetch cache). .filter()/.order_by() here would
        # bypass both and issue one query per card.
        return [
            {"field_definition": row.field_definition_id, "value": row.value}
            for row in value
        ]

    def to_internal_value(self, data):
        if not isinstance(data, list):
            self.fail("not_a_list")
        if len(data) > CustomFieldDefinition.MAX_PER_BOARD:
            # A board can never have more than MAX_PER_BOARD definitions, so a
            # longer list cannot be legitimate. Rejected on length before the
            # per-entry loop so an oversized payload costs one comparison rather
            # than a walk over tens of thousands of entries and an `IN` clause
            # of the same size.
            raise serializers.ValidationError(
                f"At most {CustomFieldDefinition.MAX_PER_BOARD} custom field "
                "values can be set in one request."
            )
        board = self.context.get("board")
        if board is None:
            self.fail("no_board")

        wanted = {}
        for entry in data:
            if not isinstance(entry, dict) or "field_definition" not in entry:
                self.fail("not_an_object")
            try:
                definition_id = int(entry["field_definition"])
            except (TypeError, ValueError, OverflowError):
                raise serializers.ValidationError(
                    f"Invalid field_definition: {entry['field_definition']!r}."
                ) from None
            if definition_id in wanted:
                raise serializers.ValidationError(
                    f"Field {definition_id} appears more than once."
                )
            wanted[definition_id] = entry.get("value")

        if not wanted:
            return []

        # One query for the whole submitted set, scoped to the board. An id on
        # another board simply is not in the result, so it reports as unknown
        # rather than confirming that it exists somewhere the caller cannot see.
        definitions = {
            definition.pk: definition
            for definition in CustomFieldDefinition.objects.filter(
                board=board, pk__in=wanted
            )
        }
        missing = sorted(set(wanted) - set(definitions))
        if missing:
            raise serializers.ValidationError(
                "Unknown custom field(s) for this board: "
                + ", ".join(str(pk) for pk in missing)
                + "."
            )

        stored = _stored_kept_values(
            CustomFieldValue, "card", _parent_instance(self, Card), definitions
        )
        people = PersonPool(board)
        pairs = []
        for definition_id, raw in wanted.items():
            definition = definitions[definition_id]
            value = _normalize_custom_field_value(
                definition, raw, stored.get(definition_id, ""), people=people
            )
            value = _run_custom_field_validator_hooks(definition, value, people=people)
            pairs.append((definition, value))
        return pairs


# is_required is deprecated (#1433): kept for API compatibility (1.x contract
# forbids removing a serializer field), flagged in the schema, never enforced.
@extend_schema_serializer(deprecate_fields=["is_required"])
class SwimlaneCustomFieldDefinitionSerializer(serializers.ModelSerializer):
    """The board-scoped schema half of a swimlane custom field (#1140).

    Mirrors :class:`CustomFieldDefinitionSerializer` — ``position`` read-only
    and changed only through ``reorder``, ``choices_json`` exposed as
    ``choices`` — so that the two field editors behave identically and a reader
    of one understands the other. The differences are the pin column
    (``show_on_row``, capped at 8 rather than 2; a legacy flag with no effect
    on the board since 1.3, kept for the API contract) and ``is_admin_only``.
    """

    choices = ChoicesField(source="choices_json", required=False)
    number_prefix = number_affix_field()
    number_suffix = number_affix_field()
    number_decimals = number_decimals_field()
    number_style = number_style_field()
    choice_colors = ChoiceColorsField(required=False)
    # #2439. Optional and nullable: an older client that never sends it keeps
    # working, and NULL ("derived from position") is a value every pre-#2439
    # row already holds. Not on the card-level serializer: cards have no band.
    band_visibility = serializers.ChoiceField(
        choices=SwimlaneCustomFieldDefinition.BandVisibility.choices,
        allow_null=True,
        required=False,
        help_text=(
            "Where the field shows on a lane band: 'band' (always visible, at "
            "most 6), 'details' (behind Show N more, at most the board's "
            "lane_details_cap) or 'hidden' (listed last in lane details). "
            "null = derived from position; the first write that sets a tier "
            "materializes every null row on the board."
        ),
    )
    # #2217: the card-level fields and rules, plus a read rule of the lane's
    # own (see to_representation).
    threshold_direction = serializers.ChoiceField(
        choices=CustomFieldDefinition.ThresholdDirection.choices,
        allow_blank=True, required=False,
        help_text=(
            "On an admin-only field, a caller below board admin reads every "
            "threshold field as off (an empty direction and nulls)."
        ),
    )
    threshold_warn = threshold_value_field()
    threshold_alert = threshold_value_field()
    threshold_warn_days = threshold_days_field()
    threshold_alert_days = threshold_days_field()
    threshold_low_alert = threshold_value_field()
    threshold_low_warn = threshold_value_field()
    threshold_high_warn = threshold_value_field()
    threshold_high_alert = threshold_value_field()
    threshold_warn_date = threshold_date_field()
    threshold_alert_date = threshold_date_field()

    class Meta:
        model = SwimlaneCustomFieldDefinition
        fields = [
            "id", "uid", "name", "field_type", "choices", "position",
            "show_on_row", "is_admin_only", "is_required", "help_text",
            "number_prefix", "number_suffix", "number_decimals", "choice_colors",
            # Additive (#3017): the number-format preset.
            "number_style",
            "band_visibility",
            # Additive (#2217): threshold marking.
            "threshold_direction", "threshold_warn", "threshold_alert",
            "threshold_warn_days", "threshold_alert_days",
            # Additive (#2219): band and fixed-date thresholds.
            "threshold_low_alert", "threshold_low_warn", "threshold_high_warn",
            "threshold_high_alert", "threshold_warn_date", "threshold_alert_date",
            "created_at",
        ]
        read_only_fields = ["id", "uid", "position", "created_at"]
        # Schema-only (#1077, deprecated #1433): no model help_text migration.
        extra_kwargs = {
            "is_required": {"help_text": field_enforcement.SWIMLANE_CUSTOM_FIELD_IS_REQUIRED},
        }

    def to_representation(self, instance):
        """Reset an admin-only field's thresholds for a reader below admin (#2217).

        The reader's role arrives as ``context["role"]``; an absent role
        redacts (#1075). A broadcast writer has no reader to filter for: it
        opts in to the unfiltered row with ``BROADCAST_PAYLOAD_CONTEXT_KEY``,
        and the board consumer and the change feed redact it per reader.
        """
        data = super().to_representation(instance)
        if self.context.get(BROADCAST_PAYLOAD_CONTEXT_KEY) is True:
            return data
        return without_admin_only_lane_thresholds(data, self.context.get("role"))

    def validate_name(self, value):
        name = (value or "").strip()
        if not name:
            raise serializers.ValidationError("Name cannot be blank.")
        return reject_nul_byte(name, field_label="Name")

    def validate_help_text(self, value):
        return reject_nul_byte(value, field_label="Help text")

    def validate_field_type(self, value):
        """Freeze ``field_type`` once a swimlane already holds a value for it.

        Deliberately the same rule, and the same shape, as the card-level guard
        added for #1121: ``field_type`` decides how the single untyped ``value``
        column is validated, cast and rendered, and nothing revalidates or
        migrates stored rows when it changes. Flipping ``text`` -> ``number``
        after rows carry free text leaves those rows silently mismatched
        against their own definition — corruption that surfaces later, far from
        the change that caused it.

        A definition with zero values has nothing to protect and stays freely
        editable. No ``text`` -> ``dropdown`` conversion path is implied: that
        needs an explicit decision about how existing values map onto the new
        choice set, which this issue defers rather than builds silently.

        Known and accepted: a value written concurrently between this check and
        the save slips through. The card-level guard has the identical gap;
        closing it here alone would make the two diverge for no benefit.
        """
        if (
            self.instance is not None
            and value != self.instance.field_type
            and self.instance.values.exists()
        ):
            raise serializers.ValidationError(
                "This field already has values; its type cannot be changed."
            )
        return value

    def validate(self, attrs):
        """Cross-field rules: choices (dropdown, multi-select), name uniqueness, caps."""
        instance = self.instance
        T = CustomFieldDefinition.FieldType
        field_type = attrs.get(
            "field_type", instance.field_type if instance else T.TEXT
        )
        validate_definition_choices(attrs, instance, field_type)
        validate_number_format(attrs, instance, field_type)
        validate_choice_colors(attrs, instance, field_type)
        validate_thresholds(attrs, instance, field_type)

        board = self.context.get("board") or (instance.board if instance else None)
        if "band_visibility" in attrs and not self.context.get("tiers_checked_by_caller"):
            # #1075: the tier rule needs the board to count against, so a
            # submitted tier with no board raises instead of passing. The JSON
            # import validates a not-yet-created batch and opts out with the
            # explicit marker, checking the whole list itself.
            lane_field_tiers.assert_band_tiers(
                board, instance=instance, band_visibility=attrs["band_visibility"]
            )
        if board is not None:
            # Same reason as the card-level serializer: `board` is not a
            # serializer field, so DRF's UniqueTogetherValidator cannot reach
            # unique_together(board, name) and a duplicate would surface as a
            # 500 instead of a 400 naming the field.
            name = attrs.get("name", instance.name if instance else None)
            if name is not None:
                clash = SwimlaneCustomFieldDefinition.objects.filter(
                    board=board, name=name
                )
                if instance is not None and instance.pk is not None:
                    clash = clash.exclude(pk=instance.pk)
                if clash.exists():
                    raise serializers.ValidationError({
                        "name": (
                            "A swimlane custom field with this name already "
                            "exists on this board."
                        )
                    })
            assert_definition_caps(
                board,
                instance=instance,
                show_on_card=attrs.get(
                    "show_on_row",
                    instance.show_on_row if instance else False,
                ),
                definition_model=SwimlaneCustomFieldDefinition,
                pin_attr="show_on_row",
                pin_surface="the swimlane row",
                field_noun="swimlane custom fields",
            )
        return attrs


class _MovementCardField(serializers.CharField):
    """A movement's card ``uid`` or ``title``: live card first, then the snapshot (#1469).

    Reads ``movement.card.<attr>`` when the card still exists and
    ``movement.card_<attr>`` (the value captured on the row) when the card was
    hard-deleted. Always a string, never null.
    """

    def __init__(self, attr, **kwargs):
        self._card_attr = attr
        super().__init__(source="*", read_only=True, **kwargs)

    def to_representation(self, movement):
        if movement.card_id is not None:
            return getattr(movement.card, self._card_attr)
        return getattr(movement, f"card_{self._card_attr}")


class _MovementCardDeletedField(serializers.BooleanField):
    """``card_deleted`` on a movement (#1831): true once the card was hard-deleted.

    Reads the ``card_id`` column only, never the ``card`` relation, so it adds
    no query. When true, ``card_uid`` and ``card_title`` come from the row's
    snapshot and the card endpoints answer 404 for that uid, so a client knows
    not to link to it. Always a boolean, never null.
    """

    def __init__(self, **kwargs):
        super().__init__(source="*", read_only=True, **kwargs)

    def to_representation(self, movement):
        return movement.card_id is None


class EntryUnmetItemSerializer(serializers.Serializer):
    """One unmet entry requirement (#1923): ids, operator, operand and names,
    never a card's value. The shape of a 409's ``unmet``, a Warn write's
    ``entry_unmet`` and a movement's stored Warn record (#2655). Read-only."""

    requirement_uid = serializers.CharField(read_only=True)
    operator = serializers.CharField(read_only=True)
    operand = serializers.CharField(read_only=True, allow_null=True)
    field_uid = serializers.CharField(read_only=True, allow_null=True)
    field_name = serializers.CharField(read_only=True, allow_null=True)
    field_set_uid = serializers.CharField(read_only=True, allow_null=True)
    field_set_name = serializers.CharField(read_only=True, allow_null=True)


@extend_schema_field(EntryUnmetItemSerializer(many=True, allow_null=True))
class _MovementEntryUnmetField(serializers.Field):
    """``CardMovement.entry_unmet`` through ``warn_record_items`` (#2655), so
    the REST read serves exactly the documented keys. DRF skips
    ``to_representation`` for a NULL column, which reads as null."""

    def __init__(self, **kwargs):
        super().__init__(read_only=True, allow_null=True, **kwargs)

    def to_representation(self, value):
        from .services.entry_requirements import warn_record_items

        return warn_record_items(value)


class CardMovementSerializer(serializers.ModelSerializer):
    # allow_null=True (#1108): moved_by is a SET_NULL FK — a movement made by
    # a since-deleted user must still serialize, and the schema must document
    # that `moved_by` can be null rather than defaulting to always-object.
    moved_by = BoardUserSerializer(read_only=True, allow_null=True)
    # card_uid / card_title allow board-level history consumers to identify
    # which card a movement belongs to without a secondary fetch.
    # The board-level movements queryset always select_related("card"), and
    # the card-level queryset trivially has the card available.
    #
    # A live card serves its current uid and title, exactly as before #1469.
    # A hard-deleted card (``card`` is NULL since #1469) serves the snapshot
    # captured on the movement row instead, so both keys stay present and
    # non-null strings: a plain source="card.uid" would make DRF silently drop
    # the key for such a row. Still CharFields, so the published schema is
    # unchanged.
    card_uid = _MovementCardField("uid")
    card_title = _MovementCardField("title")
    card_deleted = _MovementCardDeletedField()
    entry_unmet = _MovementEntryUnmetField()

    class Meta:
        model = CardMovement
        fields = [
            "id",
            "card_uid", "card_title",
            "from_column", "from_column_name", "from_column_uid",
            "to_column", "to_column_name", "to_column_uid",
            "from_swimlane", "from_swimlane_name", "from_swimlane_uid",
            "to_swimlane", "to_swimlane_name", "to_swimlane_uid",
            "moved_by", "moved_at", "notes", "movement_type",
            # Additive (#1675): the source file's username on a row created by
            # a board import with history, null on every other row.
            "imported_from_username",
            # Additive (#1102): gate position at each end, null where that
            # column is not a gated stage. Left with gates open = from_gates_open > 0.
            "from_gates_passed", "from_gates_open", "to_gates_passed",
            # Additive (#3709): the entered sub-column's name as of the move,
            # null outside a gated stage and on rows written before it.
            "to_sub_column_name",
            # Additive (#2655): the Warn record of a move, create or restore
            # into a ``warn`` column with unmet entry requirements (#1923);
            # null on every other row. Ids, operators and names, never values.
            "entry_unmet",
            # Additive (#1831): true when the card was hard-deleted, so
            # card_uid / card_title are the row's snapshot and no card
            # endpoint serves that uid any more.
            "card_deleted",
        ]
        read_only_fields = [
            "imported_from_username", "from_gates_passed", "from_gates_open", "to_gates_passed",
            "to_sub_column_name", "entry_unmet", "card_deleted",
        ]


class CardCommentSerializer(serializers.ModelSerializer):
    # allow_null=True (#1139): same reason as CardMovementSerializer.moved_by
    # above — author is a SET_NULL FK with null=True, so a comment whose author
    # has since been deleted serializes with `author: null`. A declared nested
    # serializer does not inherit the model's nullability the way an
    # auto-generated ModelSerializer field does, so without this the published
    # schema promised an object the API has always been able to omit.
    # Schema-only: read_only, so nothing about request validation changes.
    author = BoardUserSerializer(read_only=True, allow_null=True)
    body = serializers.CharField(max_length=10_000)
    # Additive (#2896): optional on write. Omitted on create means ``plain``
    # (every API client written before 1.3); omitted on edit keeps the stored
    # format, so an older client fixing a typo never reformats a rich comment.
    body_format = serializers.ChoiceField(
        choices=CardComment.BodyFormat.choices, required=False,
    )

    class Meta:
        model = CardComment
        fields = [
            "id", "author", "body", "body_format", "created_at", "updated_at",
            # Additive (#1702): the source's author name on a comment created
            # by an import (``author`` is then the importer), null otherwise.
            "imported_from_username",
            # Additive (#3136): when the author last edited the body; null
            # if never edited. Set by the server only.
            "edited_at",
        ]
        read_only_fields = ["imported_from_username", "edited_at"]

    def validate(self, attrs):
        # The format the body will be stored with: the request's, else the
        # stored one on an edit, else plain.
        body_format = attrs.get("body_format") or (
            self.instance.body_format if self.instance is not None else CardComment.BodyFormat.PLAIN
        )
        body = attrs.get("body")
        if body is not None and body_format == CardComment.BodyFormat.MARKDOWN:
            from .rich_text import comment_body_errors

            # The form rules, then: an image may only name a file attached to
            # THIS card. The view passes the card; a serializer built without
            # one refuses any id.
            errors = comment_body_errors(body, self.context.get("card"))
            if errors:
                raise serializers.ValidationError({"body": errors})
        return attrs


class CardActivitySerializer(serializers.ModelSerializer):
    # allow_null=True (#1192): actor is a SET_NULL FK with null=True — an
    # activity row whose actor has since been deleted serializes with
    # `actor: null`. Same declared-nested-field gap as CardCommentSerializer.author.
    # Schema-only: read_only, so nothing about request validation changes.
    actor = BoardUserSerializer(read_only=True, allow_null=True)
    # Additive (#2594): who assigned the card, on an ``override_used`` row with
    # the ``assignee`` basis; null on every other row and once that account is
    # deleted. The same slim shape as ``actor``, so it exposes nothing a board
    # reader cannot already see of the person who acted on the card.
    assigned_by = BoardUserSerializer(read_only=True, allow_null=True)

    class Meta:
        model = CardActivity
        fields = [
            "id", "event_type", "from_value", "to_value", "actor", "created_at",
            # Additive (#1675): see CardMovementSerializer.
            "imported_from_username",
            # Additive (#2199): the checklist item's text on checklist assignee
            # and due-date rows; null on other rows and on rows before 1.3.
            "item_text",
            "assigned_by",
            # Additive (#2571): the column the override applied to, on an
            # ``override_used`` row; null on every other row.
            "column_name",
            # Additive (#1392): "person" when from/to are user ids.
            "value_type",
        ]
        read_only_fields = ["imported_from_username", "item_text", "assigned_by", "column_name", "value_type"]


# Reason and resolution share CardBlock's column length (#1149). Read from the
# model so a migration that widens the column widens the API with it.
CARD_BLOCK_TEXT_MAX = CardBlock._meta.get_field("reason").max_length


def validate_waiting_until(value):
    """A "Waiting until" date is tomorrow to 90 days from today, instance zone (#1842).

    A wait has to end: no open date, and no date so far out that it is one.
    Setting it again renews it.
    """
    first, last = waiting_until_range(signal_today())
    if not first <= value <= last:
        raise serializers.ValidationError(f"Pick a date from tomorrow to {last.isoformat()}.", code="out_of_range")


class BlockCardSerializer(serializers.Serializer):
    """Body of ``POST .../cards/{id}/block/`` (#1149).

    The reason is required and must contain something other than whitespace:
    a block with no reason cannot be clustered or acted on, which is the point
    of recording it. DRF's CharField already trims surrounding whitespace and
    refuses NUL characters (PostgreSQL text cannot hold them).
    """

    reason = serializers.CharField(
        max_length=CARD_BLOCK_TEXT_MAX,
        allow_blank=False,
        help_text="Why the card is blocked. Required; 1-500 characters after trimming.",
        error_messages={
            "blank": "Enter a reason to block this card.",
            "required": "Enter a reason to block this card.",
        },
    )
    # #3020: optional, so every existing caller is unchanged; absent or null
    # is uncategorized, which reads as blocks always did.
    category = serializers.ChoiceField(
        choices=BlockCategory.choices,
        required=False,
        allow_null=True,
        default=None,
        help_text="Optional: `internal` or `external`. Omitted or null leaves the block uncategorized.",
    )
    # #1842: optional, so every existing caller is unchanged.
    until = serializers.DateField(
        required=False,
        allow_null=True,
        default=None,
        validators=[validate_waiting_until],
        help_text=(
            "Optional \"Waiting until\" date, tomorrow to 90 days from today in the instance time zone. "
            "The card stays blocked, but does not read as stale before that date."
        ),
    )


class BlockCategorySerializer(serializers.Serializer):
    """Body of ``PUT .../cards/{id}/block/category/`` (#3020).

    ``category`` is required, so an empty body is a 400 rather than a silent
    clear; ``null`` clears it on purpose.
    """

    category = serializers.ChoiceField(
        choices=BlockCategory.choices,
        allow_null=True,
        help_text="`internal`, `external`, or null for uncategorized. Required.",
    )


class BlockUntilSerializer(serializers.Serializer):
    """Body of ``PUT .../cards/{id}/block/until/`` (#1842).

    ``until`` is required, so an empty body is a 400 rather than a silent
    clear; ``null`` clears it on purpose. A date needs a ``reason``: pausing or
    extending the pause of a stale alert is a judgment, and history has to say
    why. Clearing only turns the normal signal back on, so it needs none.
    """

    until = serializers.DateField(
        allow_null=True,
        validators=[validate_waiting_until],
        help_text=(
            "Tomorrow to 90 days from today in the instance time zone, or null to clear the date "
            "(the card stays blocked). Required."
        ),
    )
    reason = serializers.CharField(
        max_length=CARD_BLOCK_TEXT_MAX,
        allow_blank=True,
        required=False,
        default="",
        help_text="Why the date changed; up to 500 characters. Required with a date, optional when clearing.",
    )

    def validate(self, attrs):
        if attrs["until"] is not None and not attrs["reason"]:
            raise serializers.ValidationError(
                {"reason": ["Enter a reason for changing the date."]}, code="required",
            )
        return attrs


class UnblockCardSerializer(serializers.Serializer):
    """Body of ``POST .../cards/{id}/unblock/`` (#1149). The body is optional."""

    resolution = serializers.CharField(
        max_length=CARD_BLOCK_TEXT_MAX,
        allow_blank=True,
        required=False,
        default="",
        help_text="Optional note on how the block was resolved; up to 500 characters.",
    )


class CardBlockSerializer(serializers.ModelSerializer):
    """One manual block of a card, open or closed (#1149).

    ``duration_seconds`` is measured to ``unblocked_at``, or to now while the
    block is open, so a client can total blocked time without its own clock.
    """

    # allow_null=True: both are SET_NULL FKs, so a deleted account reads null.
    blocked_by = BoardUserSerializer(read_only=True, allow_null=True)
    unblocked_by = BoardUserSerializer(read_only=True, allow_null=True)
    duration_seconds = serializers.SerializerMethodField()

    class Meta:
        model = CardBlock
        fields = [
            "id", "blocked_at", "blocked_by", "reason", "unblocked_at",
            "unblocked_by", "resolution", "column_name", "column_uid",
            "duration_seconds", "imported_from_username",
            # Additive (#3020): "internal", "external", or null (uncategorized).
            "category",
        ]
        read_only_fields = fields

    def get_duration_seconds(self, obj) -> int:
        end = obj.unblocked_at or timezone.now()
        return max(0, int((end - obj.blocked_at).total_seconds()))


def _context_assignable_ids(context, board):
    """The ids a write may assign, from the caller's ``_assignable_member_ids``.

    A caller that passes none gets the narrowest pool (#1075): the people
    whose listed role on the board is assignable.
    """
    from .utils import _get_assignable_member_ids

    ids = context.get("_assignable_member_ids")
    return set(_get_assignable_member_ids(board, site_admin_ids=()) if ids is None else ids)


def _current_ids(instance, attr):
    """``{id}`` of the person *instance* already names in *attr*, else an empty set.

    Sending back the person a card or item already has is not an assignment, so
    a form that saves every field keeps working whoever that person is.
    """
    current = getattr(instance, attr, None)
    return set() if current is None else {current}


class CardChecklistSerializer(serializers.ModelSerializer):
    # allow_null=True (#1139): created_by is a SET_NULL FK with null=True, and
    # rows predating its migration carry null outright — the view layer reads
    # that as moderator-only (#1943). Same declared-nested-field gap as
    # CardCommentSerializer.author; schema-only, the field is read_only.
    created_by = BoardUserSerializer(read_only=True, allow_null=True)
    # #445: nested read, id write — the same shape as CardSerializer.assignee /
    # assignee_id. Fail closed: the write queryset is none() until __init__
    # re-scopes it from context["board"], so a call site that forgets the
    # board rejects every id instead of accepting any user (IDOR, #1050).
    assignee = BoardUserSerializer(read_only=True, allow_null=True)
    assignee_id = serializers.PrimaryKeyRelatedField(
        write_only=True, queryset=User.objects.none(), source="assignee",
        required=False, allow_null=True,
    )
    due_date = serializers.DateField(required=False, allow_null=True)

    class Meta:
        model = CardChecklist
        fields = ["id", "text", "is_checked", "position", "created_by", "assignee", "assignee_id", "due_date"]

    def __init__(self, *args, **kwargs):
        """Scope assignee_id to the board's assignable members (viewers excluded)."""
        super().__init__(*args, **kwargs)
        board = self.context.get("board")
        if board is not None and "assignee_id" in self.fields:
            self.fields["assignee_id"].queryset = User.objects.filter(
                Q(pk__in=_context_assignable_ids(self.context, board), is_active=True)
                | Q(pk__in=_current_ids(self.instance, "assignee_id"))
            )

    def validate(self, attrs):
        # Position is writable only through the dedicated reorder endpoint
        # (#1292) — a plain PATCH changing it bypasses the reorder broadcast,
        # same rule ColumnSerializer/SwimlaneSerializer apply to their own
        # position field (#1275). Lower severity here: CardChecklist has no
        # (card, position) uniqueness constraint, no audit row, and no WIP/
        # weight invariant to protect — position is display order only — but
        # the "use the endpoint that broadcasts a reorder" contract still
        # applies so drag-reorder produces one board event instead of N.
        # Echoing the current value back is still accepted so a full-object
        # round-trip keeps working (1.0 backward-compat contract). Only
        # checked on update: on create the view always assigns position to
        # the next free slot (see CardViewSet.checklist), so a client-
        # supplied value there is discarded before it can matter.
        if self.instance is not None and "position" in attrs and attrs["position"] != self.instance.position:
            card = self.instance.card
            raise serializers.ValidationError({
                "position": (
                    "Changing a checklist item's position via PATCH is not allowed — it "
                    "bypasses the reorder broadcast. Use POST "
                    f"/api/v1/boards/{card.board_id}/cards/{card.pk}/checklist/reorder/ instead."
                )
            })
        return attrs


class LinkedCardSerializer(serializers.ModelSerializer):
    """The other end of a card relation, rendered as a compact reference (#449).

    Deliberately not ``CardSerializer``: a relation row needs just enough to
    render a clickable line in the Relations list, and nesting the full card
    would pull labels, assignee, checklist counts and custom field values for
    every neighbor — and would recurse, since a full card carries its own
    ``blocker_count``.

    ``archived`` is surfaced rather than the relation being hidden, because a
    relation outlives its target's archiving. Suppressing it would leave a
    dangling row the user can neither see nor delete; showing it flagged is
    what makes it actionable. Note this is the one place an archived card's
    title reaches a client that did not ask for archived cards — acceptable
    because the requester is already a member of the board the card is on, and
    the relation is the reference that makes it discoverable.
    """

    archived = serializers.SerializerMethodField()

    class Meta:
        model = Card
        fields = ["id", "uid", "title", "column", "archived"]

    def get_archived(self, obj) -> bool:
        return obj.archived_at is not None


class CardRelationSerializer(serializers.Serializer):
    """One relation, resolved relative to the card being viewed (#449).

    The model stores a single canonical direction (see ``CardRelation``); this
    serializer turns that row into the sentence the viewer needs. Given the
    card in hand, ``direction`` is:

    * ``blocks``     — this card blocks ``card`` (row reached via ``outgoing_relations``)
    * ``blocked_by`` — ``card`` blocks this card  (row reached via ``incoming_relations``)
    * ``relates_to`` — symmetric; reads the same from either end

    Read-only and hand-rolled rather than a ``ModelSerializer``: the output
    shape is a *view* of the row (the neighbor card, not the FK pair), so
    there are no model fields to map, and writes go through
    ``CardRelationCreateSerializer`` instead.
    """

    id = serializers.IntegerField(read_only=True)
    # ChoiceField (read-only) rather than CharField so OpenAPI publishes the
    # enums (#1976); same wire values. ``direction`` reuses the request side's
    # ``DirectionEnum`` because the choice set is identical. Clients must read
    # ``direction``: ``relation_type`` is the STORED type, so a "blocks" row
    # viewed from the blocked card still says ``relation_type: "blocks"``.
    relation_type = serializers.ChoiceField(choices=CardRelation.Type.choices, read_only=True)
    direction = serializers.ChoiceField(
        choices=["blocks", "blocked_by", "relates_to"], read_only=True
    )
    card = LinkedCardSerializer(read_only=True)
    created_at = serializers.DateTimeField(read_only=True)


class BoardRelationSerializer(serializers.Serializer):
    """Schema only (#1387): one row of ``GET /boards/{id}/relations/``.

    The stored row, not a card's point of view: ``from_card`` blocks
    ``to_card``. For ``relates_to`` the order is storage order and means nothing.
    """

    id = serializers.IntegerField(read_only=True, help_text="Relation id.")
    relation_type = serializers.ChoiceField(choices=CardRelation.Type.choices, read_only=True)
    from_card = serializers.IntegerField(
        read_only=True, help_text="Card id. For `blocks`, the card that blocks. No meaning for `relates_to`.",
    )
    to_card = serializers.IntegerField(
        read_only=True, help_text="Card id. For `blocks`, the blocked card. No meaning for `relates_to`.",
    )


class BoardRelationsSerializer(serializers.Serializer):
    """Schema only (#1387): ``GET /boards/{id}/relations/``, built by ``boards.services.board_relations``."""

    results = BoardRelationSerializer(many=True, read_only=True)
    total = serializers.IntegerField(read_only=True, help_text="Every matching relation, also past the limit.")
    truncated = serializers.BooleanField(read_only=True, help_text="True when `results` holds fewer than `total`.")


class CardRelationCreateSerializer(serializers.Serializer):
    """Validate a new relation between the card in context and another card (#449).

    The request names a **direction**, not a storage layout: ``blocks``,
    ``blocked_by`` or ``relates_to``, always read from the point of view of the
    card in the URL. The serializer maps that onto the single canonical row the
    model stores, deciding which card becomes ``from_card``. Without
    ``blocked_by`` the panel could only ever say "this card blocks X" — "X
    blocks this card" would need the client to post to X's endpoint instead,
    which it has no reason to know about.

    Every invariant that is not a database constraint lives here rather than in
    the view or the model, per the project's "validate at the boundary" rule, so
    each fails as a readable 400 instead of an IntegrityError 500.

    ``to_card`` is resolved by hand against a board-scoped queryset rather than
    declared as a ``PrimaryKeyRelatedField`` — the field's own "invalid pk"
    error cannot carry a top-level ``code``, and these four failures are
    distinct, machine-checkable outcomes a client needs to branch on rather
    than string-match (the ``code``/``detail`` shape follows #1115). The lookup
    **fails closed**: without ``board`` in context nothing matches and every id
    is rejected, rather than falling back to ``Card.objects.all()``. That is the
    IDOR gate — checking only the card in the URL would let a member of board A
    attach a relation to an arbitrary card on board B and learn its id, title
    and column from the response.
    """

    to_card = serializers.IntegerField()
    direction = serializers.ChoiceField(
        choices=["blocks", "blocked_by", "relates_to"]
    )

    @staticmethod
    def _fail(code, detail):
        # Top-level string `code` + `detail` — the 1.1 shape for
        # machine-checkable errors (#1115, #1660). A plain ValidationError
        # here would be re-wrapped by DRF into single-item lists; see
        # visiban/exceptions.py for why CodedValidationError is not one.
        raise CodedValidationError(code, detail)

    def validate(self, attrs):
        board = self.context.get("board")
        from_card = self.context.get("from_card")
        if board is None or from_card is None:
            raise serializers.ValidationError(
                "Relations cannot be resolved without board and card context."
            )

        target_id = attrs["to_card"]
        direction = attrs["direction"]

        if target_id == from_card.pk:
            # Also enforced by the cardrel_no_self_relation check constraint;
            # caught here so the client gets a 400 it can render rather than a
            # 500 from the database.
            self._fail("self_relation", "A card cannot be related to itself.")

        target = Card.objects.filter(board=board, pk=target_id).first()
        if target is None:
            # A card on another board and a card that does not exist at all are
            # deliberately the same answer. Distinguishing them would confirm
            # the existence of a card the caller cannot see — the same
            # IDOR-safe posture ObjectNotFound documents in services/errors.py.
            self._fail(
                "cross_board",
                "That card is not on this board. Relations can only link "
                "cards on the same board.",
            )
        if target.archived_at is not None:
            # Existing relations survive their target being archived (they are
            # listed and flagged so they can be removed); a *new* link to a
            # card that is not on the board would be dead on arrival.
            self._fail(
                "archived_card",
                "That card is archived and cannot be linked.",
            )

        # Map the requested direction onto the one row the model stores.
        if direction == "blocked_by":
            relation_type, low, high = CardRelation.Type.BLOCKS, target, from_card
        elif direction == "blocks":
            relation_type, low, high = CardRelation.Type.BLOCKS, from_card, target
        else:
            relation_type, low, high = CardRelation.Type.RELATES_TO, from_card, target
            # Symmetric types are stored in a canonical order (lower card id
            # first) so unique_together dedupes them. Without this, two people
            # adding "relates to" from opposite ends create two rows that both
            # satisfy the constraint, and each card lists the other twice.
            if low.pk > high.pk:
                low, high = high, low

        if CardRelation.objects.filter(
            from_card=low, to_card=high, relation_type=relation_type
        ).exists():
            self._fail("relation_exists", "That relation already exists.")

        # Reject a direct two-cycle for the asymmetric types: "A blocks B" while
        # "B blocks A" is a logical contradiction and the UI has no coherent way
        # to render it. Longer cycles (A -> B -> C -> A) are deliberately not
        # detected — see the CardRelation docstring for why.
        #
        # The message does not echo the card title back: it is user-controlled
        # text, and the client already knows which card the request named.
        if relation_type not in CardRelation.SYMMETRIC_TYPES and CardRelation.objects.filter(
            from_card=high, to_card=low, relation_type=relation_type
        ).exists():
            self._fail(
                "relation_cycle",
                "Those two cards would block each other. Remove the existing "
                "relation first.",
            )

        attrs["from_card"] = low
        attrs["to_card"] = high
        attrs["relation_type"] = relation_type
        return attrs


def _annotate_last_move(qs):
    """Annotate the newest movement's three read fields onto each card (#1883).

    Every card-serving read needs only the newest ``CardMovement`` (for
    ``last_moved_at``, ``last_move_is_creation`` and the ``is_stale``
    fallback), but prefetching ``movements`` instantiated every lifetime row
    with joined FKs per request. Correlated subqueries compiled into the main
    SELECT carry just those three values instead; ``CardMovement`` is
    append-only so cost no longer grows with history. Ties on ``moved_at`` are
    broken by ``-id`` so the choice is deterministic.

    Applied unconditionally by ``_card_queryset`` and the public share-link
    queryset: ``_last_move()`` falls back to the (slow) movements relation for
    an unannotated card so a missed queryset is slow, never wrong.
    """
    if "_last_moved_at" in qs.query.annotations:
        # Idempotent: _annotate_is_stale() also applies this, so either call
        # order (and calling both) yields one set of subqueries.
        return qs
    from .models import CardMovement as _CM
    latest = _CM.objects.filter(card=_db_models.OuterRef("pk")).order_by("-moved_at", "-id")
    return qs.annotate(
        _last_moved_at=_db_models.Subquery(latest.values("moved_at")[:1]),
        _last_move_type=_db_models.Subquery(latest.values("movement_type")[:1]),
        _last_move_from_column_name=_db_models.Subquery(
            latest.values("from_column_name")[:1]
        ),
    )


def _movement_column_key(prefix):
    """The ADR's "column key" of one end of a movement, as a SQL expression.

    The uid snapshot when present, else the uid of the column the FK still
    points to, else the name snapshot marked as a name, else NULL (unknown).
    The ``name:`` mark keeps a name from ever comparing equal to a uid: a
    column deleted and recreated under one name is a different column (see
    *Flow metric definitions* in docs/development/flow-metric-definitions.md).
    """
    return Coalesce(
        NullIf(F(f"{prefix}_column_uid"), _db_models.Value("")),
        F(f"{prefix}_column__uid"),
        _db_models.Case(
            _db_models.When(**{f"{prefix}_column_name": ""}, then=_db_models.Value(None)),
            default=Concat(_db_models.Value("name:"), F(f"{prefix}_column_name")),
            output_field=_db_models.CharField(),
        ),
        output_field=_db_models.CharField(),
    )


def _annotate_column_entered_at(qs):
    """Annotate ``_column_entered_at``: the start of the card's open visit (#459).

    This is the value the bottleneck overlay's current dwell runs from, and the
    server's half of the *Flow metric definitions* ADR: the browser only
    computes ``now - column_entered_at`` and a median, so what counts as a visit
    is decided once, here.

    ``last_moved_at`` cannot stand in for it. ``move_card`` writes a movement
    for a swimlane-only move, and archive and restore write rows too, so the
    newest movement of any kind is not when the card entered its column. A
    swimlane-only move must not reset dwell.

    The subquery takes the newest row that opens or closes a visit, ignoring
    rows dated after this request (an import can write those, and they must not
    produce a negative dwell):

    * a transition (both column keys known and different), the creation
      movement, or an ``unarchived`` event opens one; its ``moved_at`` is the
      answer, but only if it opened it in the card's current column, because a
      mismatch means the card changed column without a movement (a Django admin
      edit) and the visit is not measured;
    * an ``archived`` event closes one, so the card has no open visit;
    * a swimlane-only move or an unattributable row does neither and is skipped.

    Archived cards and cards in done columns short-circuit to NULL in the CASE,
    so a board's Done column pays for no subquery. ``_card_queryset`` applies
    this next to ``_annotate_last_move``, for the same reason (#1883): a
    correlated subquery in the main SELECT costs no per-card query and does not
    grow the Python side with history. Compiled per queryset, because "after
    this request" needs the current time; idempotent like its neighbors.
    """
    if "_column_entered_at" in qs.query.annotations:
        return qs
    return qs.annotate(
        _column_entered_at=_db_models.Case(
            _db_models.When(archived_at__isnull=False, then=_db_models.Value(None)),
            _db_models.When(column__is_done=True, then=_db_models.Value(None)),
            default=_open_visit_start(),
            output_field=_db_models.DateTimeField(),
        )
    )


def _open_visit_start():
    """The correlated subquery behind ``_column_entered_at``, without its
    archived / done-column short-circuit: the ``moved_at`` of the movement
    that opened the card's visit to its current column, or NULL when no visit
    is open there. ``_annotate_entry_override`` bounds the override to the same
    visit (#2656) with an equivalent, cheaper test rather than this subquery
    (#3064); see the comment there before changing what opens or closes a
    visit here.
    """
    from .models import CardMovement as _CM
    types = _CM.MovementType
    earlier = _CM.objects.filter(card=_db_models.OuterRef("card_id")).filter(
        Q(moved_at__lt=_db_models.OuterRef("moved_at"))
        | Q(moved_at=_db_models.OuterRef("moved_at"), id__lt=_db_models.OuterRef("id"))
    )
    visit_events = (
        _CM.objects.filter(card=_db_models.OuterRef("pk"), moved_at__lte=timezone.now())
        .annotate(_from_key=_movement_column_key("from"), _to_key=_movement_column_key("to"))
        .filter(
            Q(movement_type__in=[types.ARCHIVED, types.UNARCHIVED])
            | (
                Q(movement_type=types.MOVE, _from_key__isnull=False, _to_key__isnull=False)
                & ~Q(_from_key=F("_to_key"))
            )
            | (
                # The creation movement: the card's earliest row, source empty.
                # A later row with an empty source is unattributable, not a start.
                Q(movement_type=types.MOVE, _from_key__isnull=True, _to_key__isnull=False)
                & ~_db_models.Exists(earlier)
            )
        )
        .order_by("-moved_at", "-id")
        .annotate(
            _visit_start=_db_models.Case(
                _db_models.When(movement_type=types.ARCHIVED, then=_db_models.Value(None)),
                _db_models.When(_to_key=_db_models.OuterRef("column__uid"), then=F("moved_at")),
                default=_db_models.Value(None),
                output_field=_db_models.DateTimeField(),
            )
        )
    )
    return _db_models.Subquery(
        visit_events.values("_visit_start")[:1], output_field=_db_models.DateTimeField(),
    )


def _annotate_planned_clock(qs):
    """Annotate ``_planned_active`` and ``_planned_released_at`` (#2371). Idempotent.

    The planned half of the Stale rule, shared by every ``is_stale`` reader so
    a card reports the same value on every surface (Rule 10): a planned child
    is never stale, and a released child's clock restarts at the release.
    Boolean and the child's own link timestamp only, no parent data, so the
    share link, export, MCP and the digests may carry it (Rule 19).
    """
    if "_planned_active" in qs.query.annotations:
        return qs
    from .card_signals import planned_link_exists, planned_released_at

    return qs.annotate(_planned_active=planned_link_exists(), _planned_released_at=planned_released_at())


def _planned_clock(obj):
    """``(planned_active, planned_released_at)`` of ``obj`` (#2371).

    Reads :func:`_annotate_planned_clock`'s annotations; a card that did not
    come through an annotated queryset (a single card serialized after a
    write) reads its link row instead, one query, so it still agrees with the
    list it will be merged into rather than silently skipping the rule.
    """
    if hasattr(obj, "_planned_active"):
        return bool(obj._planned_active), obj._planned_released_at
    # Any link row, not only one with Needed set: a release survives its
    # column's delete and a later "Needed: Now" (see planned_released_at).
    rows = list(
        CardParentLink.objects.filter(child_id=obj.pk)
        .values_list("needed_at_column_id", "planned_released_at")[:1]
    )
    needed, released = rows[0] if rows else (None, None)
    return needed is not None and released is None, released


def _stale_age_start(obj, today):
    """When ``obj``'s stale age starts (#2913 AC-3), from its row's annotations.

    ``None`` while it is waiting on ``today`` (#1842) or planned.

    ``_card_queryset`` and the share queryset annotate every input, so this
    costs no query there; a hand-built queryset falls back per card (slow,
    never wrong, as ``_last_move`` and ``_column_entered_at`` do).
    """
    from .services.staleness import stale_age_start

    waiting = is_waiting(obj.blocked_at, obj.blocked_until, today)
    if waiting:
        return None
    planned_active, released = _planned_clock(obj)
    if planned_active:
        return None
    return stale_age_start(
        column_entered_at=_column_entered_at(obj), last_moved_at=_last_moved_at(obj),
        created_at=obj.created_at, planned_active=False, planned_released_at=released, waiting=waiting,
    )


def _row_is_stale(obj, rule=None):
    """``is_stale`` for one card, in Python (#2913 AC-3, AC-4 a and c).

    With ``rule`` (a :class:`~boards.services.staleness.StaleRule` built once
    for the card's board) the cutoff is the rule's; without one, it is the
    card's own column's threshold (``obj.board`` and ``obj.column`` must be
    select_related, as ``_card_queryset`` does), so a cross-board page judges
    every row against its own board and column. Shared by the card, the
    share-link and the cross-board query serializers so they cannot disagree,
    and the SQL form (:func:`_annotate_is_stale`) gives the same answer (a
    parity test pins them together).
    """
    from .services.staleness import column_stale_days

    if rule is not None and rule.board_id == obj.board_id:
        cutoff = rule.cutoff_for(obj.column_id)
        today = rule.today
    else:
        today = signal_today()
        column = obj.column
        if not type(column).board.is_cached(column):
            # The card's board is select_related; a column is always on its
            # card's board, so reuse it rather than reading it per row.
            column.board = obj.board
        days = column_stale_days(column)
        cutoff = None if days is None else timezone.now() - datetime.timedelta(days=days)
    if cutoff is None:
        return False
    clock = _stale_age_start(obj, today)
    return clock is not None and clock < cutoff


def _annotate_is_stale(qs, rule):
    """Annotate ``_is_stale_annotated`` in SQL, for a filter or a count (#2913).

    ``rule`` is a :class:`~boards.services.staleness.StaleRule`: each card's
    column gives its cutoff, and the age starts at the card's entry into its
    current column (AC-3, :func:`~boards.services.staleness.stale_age_start`).
    Only where the database must filter or count (board health, the stale
    digest): the board and share payloads compute ``is_stale`` in Python
    instead (:func:`_row_is_stale`). The expression references the
    ``_column_entered_at`` subquery once (#2917).

    The API's ``is_stale`` deliberately ignores ``column.is_done`` (#1845):
    build the rule with ``skip_done=False`` for it. The digest, health and
    Needs attention use ``skip_done=True`` (a finished card is not stuck).
    """
    from .services.staleness import StaleRule, stale_age_start_expression

    if not isinstance(rule, StaleRule):
        # A bare cutoff would silently apply one threshold to every column.
        raise TypeError("_annotate_is_stale needs a StaleRule (#2913).")
    qs = _annotate_planned_clock(_annotate_column_entered_at(_annotate_last_move(qs)))
    return qs.annotate(_is_stale_annotated=rule.is_stale_expression(stale_age_start_expression(rule.today)))


def _active_blockers_prefetch():
    """Return the Prefetch that feeds ``blocker_count`` (#449).

    Loads, into ``card.active_blockers``, the relations in which this card is
    the *blocked* end (``to_card``) and the blocking card is still on the
    board.

    Three deliberate choices, each of which the obvious alternative gets wrong:

    * **Filtered in SQL, not in Python.** ``relation_type`` is pinned here so
      ``get_blocker_count`` is a bare ``len()``. Filtering the relation type in
      the serializer instead would need every relation row loaded just to throw
      the ``relates_to`` ones away.
    * **``from_card__archived_at__isnull=True``.** A relation survives its
      blocker being archived — ``Card`` has no default manager that hides
      archived rows, so the row is still there and still counts unless it is
      excluded. Without this, a card renders as blocked by a card that is not
      on the board, which the user has no way to act on. Archived blockers are
      still returned by the relations endpoint, flagged, so the relation can be
      found and deleted.
    * **Only ``id`` and ``to_card_id`` are loaded.** Everything the caller needs
      is the row count. Note the consequence: reading any other field on a
      parked row — ``relation_type``, ``created_by``, and ``from_card``
      especially, whose id is not even loaded — costs one query per row. If you
      ever need more than ``len()`` here, widen this ``only()`` deliberately
      rather than letting a deferred field do it silently.
    * **``to_attr``.** Parks the result on a plain list attribute, so
      ``len()`` cannot silently fall through to a fresh COUNT(*) the way
      ``obj.incoming_relations.all()`` would on a queryset that was never
      prefetched. Missing the prefetch becomes an AttributeError, not an N+1.

    Shared by ``_card_queryset`` and ``PublicBoardSerializer.get_cards`` so the
    authenticated and anonymous share-link read paths cannot drift on which
    blockers count — the same reason ``_annotate_is_stale`` is shared (#926).
    """
    return Prefetch(
        "incoming_relations",
        queryset=CardRelation.objects.filter(
            relation_type=CardRelation.Type.BLOCKS,
            from_card__archived_at__isnull=True,
            # Only same-board relation rows count (#2229).
            from_card__board_id=F("to_card__board_id"),
        ).only("id", "to_card_id"),
        to_attr="active_blockers",
    )


def _blocker_count(card) -> int:
    """Number of active cards blocking ``card`` (#449).

    Reads the ``active_blockers`` list parked by
    :func:`_active_blockers_prefetch`. ``len()`` on that list is one Python
    operation; ``card.incoming_relations.filter(...).count()`` would issue a
    fresh COUNT(*) **per card**, which on ``/full/`` is exactly the N+1 the
    prefetch exists to prevent.

    The cold path — a card serialized from a queryset built without the
    prefetch — falls back to a real query rather than raising, because a
    single-card response can afford one query and a 500 here would be worse
    than a slow row. It is kept narrow on purpose: every list path goes through
    ``_card_queryset``, so if this fallback ever starts firing in bulk, the
    ``*_budget_scales_with_cards`` guards in ``test_query_counts.py`` fail.
    """
    blockers = getattr(card, "active_blockers", None)
    if blockers is not None:
        return len(blockers)
    return card.incoming_relations.filter(
        relation_type=CardRelation.Type.BLOCKS,
        from_card__archived_at__isnull=True,
        from_card__board_id=F("to_card__board_id"),  # same-board only (#2229)
    ).count()


def _is_blocked(card) -> bool:
    """True when the card is blocked manually or by an active relation (#1149).

    The union is the one blocked signal the card face and the "Blocked only"
    filter show (frontend/CLAUDE.md § System signals): ``blocked_at`` marks a
    manual block, ``blocker_count`` a relation block (#449). Exposed as one
    derived field so an API consumer does not have to know both sources.
    Costs no query on a prefetched card: ``blocked_at`` is a column and
    ``_blocker_count`` reads the parked ``active_blockers`` list.
    """
    return card.blocked_at is not None or _blocker_count(card) > 0


# ── Parked prefetches (#1212) ─────────────────────────────────────────────────
#
# ``_card_queryset`` parks the per-card relations the serializers read on plain
# list attributes via ``Prefetch(..., to_attr=...)``, the same pattern
# ``_active_blockers_prefetch`` established. The reason is CPU, not SQL: calling
# ``.all()`` on a related manager runs ``RelatedManager.get_queryset()`` ->
# ``_apply_rel_filters()``, which clones and filters a brand-new QuerySet on
# *every* call, before it ever consults the prefetch cache. No query is issued,
# but on ``/full/`` that is ~2,400 cards x several ``.all()`` calls each, and
# cProfile put it at roughly 300ms of the endpoint's p95 (#1212). Reading a
# plain list attribute skips that machinery entirely.
#
# Every reader goes through the accessors below rather than touching the
# attribute directly, so a card that did *not* come from ``_card_queryset``
# (a cold single-card path, or a caller with its own plain prefetch such as
# the checklist endpoint) still works: the accessor falls back to the manager,
# which reads a plain prefetch cache if there is one and queries otherwise —
# exactly the behavior the serializers had before the conversion.

_PARKED_CHECKLIST_ITEMS = "_prefetched_checklist_items"
_PARKED_MOVEMENTS = "_prefetched_movements"
_PARKED_CUSTOM_FIELD_VALUES = "_prefetched_custom_field_values"
_PARKED_LABELS = "_prefetched_labels"
_PARKED_DIMENSION_PLANS = "_prefetched_dimension_plans"
#: Swimlane's own parked attr (#1223) — distinct name from the card one above
#: even though both are "custom field values", because SwimlaneSerializer and
#: CardSerializer are read through completely different call paths and a
#: shared attr name would risk one accessor reading the other model's rows if
#: a future caller ever mixed them (e.g. passed a swimlane through a
#: card-shaped helper by mistake) instead of raising an AttributeError.
_PARKED_SWIMLANE_CUSTOM_FIELD_VALUES = "_prefetched_swimlane_custom_field_values"


def _parked_or_manager(card, to_attr, relation):
    parked = getattr(card, to_attr, None)
    if parked is not None:
        return parked
    return getattr(card, relation).all()


def _card_dimension_plans(card):
    return _parked_or_manager(card, _PARKED_DIMENSION_PLANS, "dimension_plans")


def _annotate_item_counts(qs):
    """Annotate ``attachment_count`` and ``reference_count`` as subquery counts (#2890).

    Correlated subqueries in the main SELECT, like ``_annotate_last_move``
    (#1883): the board load costs no query per card and, unlike the full-row
    attachment prefetch this replaced, no rows it only counted. Idempotent.
    """
    if "_attachment_count" in qs.query.annotations:
        return qs

    def _count(model):
        return Coalesce(
            Subquery(
                model.objects.filter(card_id=OuterRef("pk")).order_by()
                .values("card_id").annotate(n=Count("pk")).values("n")[:1],
                output_field=IntegerField(),
            ),
            0,
        )

    return qs.annotate(
        _attachment_count=_count(CardAttachment),
        _reference_count=_count(CardReference),
    )


def _attachment_count(card) -> int:
    """The annotated count, or one query for a card read outside ``_card_queryset``."""
    annotated = getattr(card, "_attachment_count", None)
    if annotated is not None:
        return annotated
    return CardAttachment.objects.filter(card_id=card.pk).count()


def _reference_count(card) -> int:
    annotated = getattr(card, "_reference_count", None)
    if annotated is not None:
        return annotated
    return CardReference.objects.filter(card_id=card.pk).count()


def _card_checklist_items(card):
    return _parked_or_manager(card, _PARKED_CHECKLIST_ITEMS, "checklist_items")


def _checklist_open_due_dates(card) -> list[str]:
    """Sorted ISO due dates of the card's unchecked checklist items (#445)."""
    return sorted(
        item.due_date.isoformat()
        for item in _card_checklist_items(card)
        if not item.is_checked and item.due_date is not None
    )


def _checklist_open_assignee_ids(card) -> list[int]:
    """Assignee ids of the card's unchecked checklist items, one per item (#445)."""
    return [
        item.assignee_id
        for item in _card_checklist_items(card)
        if not item.is_checked and item.assignee_id is not None
    ]


def _card_movements(card):
    """The card's full movement list, newest-first when parked.

    No longer parked by ``_card_queryset`` or the public board path (#1883):
    the card-serving reads only need the newest row, which ``_last_move()``
    serves from annotations. Callers that genuinely need the history (the MCP
    ``card_detail`` resource) fetch it explicitly. A parked list, if present,
    is newest-first.
    """
    return _parked_or_manager(card, _PARKED_MOVEMENTS, "movements")


def _last_move(card):
    """Return ``(moved_at, movement_type, from_column_name)`` of the newest
    movement, or ``None`` when the card has never moved (#1883).

    Reads the ``_annotate_last_move`` annotations when present. A card that
    did not come through an annotating queryset (a cold single-card path or a
    hand-built queryset) falls back to the movements relation so the answer is
    identical, merely costing a query.
    """
    if hasattr(card, "_last_moved_at"):
        if card._last_moved_at is None:
            return None
        return (card._last_moved_at, card._last_move_type, card._last_move_from_column_name)
    movements = _card_movements(card)
    if not movements:
        return None
    latest = (
        movements[0]
        if getattr(card, _PARKED_MOVEMENTS, None) is not None
        else max(movements, key=lambda m: (m.moved_at, m.pk))
    )
    return (latest.moved_at, latest.movement_type, latest.from_column_name)


def _last_moved_at(card):
    last = _last_move(card)
    return last[0] if last else None


def _annotate_entry_override(qs):
    """Annotate the card's latest entry-requirements override (#2656).

    ``_entry_override_at`` / ``_entry_override_reason`` come from the newest
    ``CardOverride`` of kind ``entry_requirements`` written during the card's
    *current visit* to its column, so the card face can say "Overridden · N
    unmet" without a request. A correlated subquery in the main SELECT, like
    ``_annotate_last_move`` (#1883): no per-card query, and the
    ``override_card_created_idx`` (card, -created_at) index serves it. A card
    moved on to another column has no override there until one is written.
    Idempotent like its neighbors.

    Why the visit bound: matching on the column alone let a card that was
    forced into a column, moved out, and moved back in without force show the
    old visit's "Overridden". The visit is ``_open_visit_start``'s (the start
    of ``column_entered_at``'s visit, without its done-column short-circuit):
    every override is written after the movement that opened its visit (create,
    move and restore save the movement first), so an override belongs to the
    current visit exactly when no visit event follows it. Archived means no
    override (the archive row follows it). The bound is computed that way, not
    as ``created_at >= _open_visit_start()``, for cost (#3064, below).
    """
    if "_entry_override_at" in qs.query.annotations:
        return qs
    from .models import CardMovement as _CM, CardOverride as _CO
    in_column = _CO.objects.filter(
        card=_db_models.OuterRef("pk"),
        column=_db_models.OuterRef("column_id"),
        kind=_CO.Kind.ENTRY_REQUIREMENTS,
    ).order_by("-created_at", "-id")
    # The visit bound (#3064). An override is written right after the
    # movement that opened its visit (create, move and restore save the
    # movement first), so "created at or after this visit's start" is the
    # same as "no visit event for the card since": no archive, restore or
    # column-changing move dated after the override (and not after now, the
    # ``_open_visit_start`` rule for imported rows). That reads movements by
    # (card, moved_at) with no column-key joins. Bounding with
    # ``_open_visit_start()`` itself, as an alias read by both subqueries,
    # inlined that whole movement subquery twice more into the card read
    # (``_column_entered_at``'s copy is the first), and Django resolved and
    # compiled each copy on every request: about 6ms of CPU per card search
    # on the nightly fixture, half of its median drift (#3064). Column ids,
    # not the visit definition's uid keys, are enough here: the override's
    # column is the card's current column, so it exists, and the move that
    # left it after the override has it as ``from_column`` and a different
    # (or deleted, so NULL) ``to_column``. Same-column moves (a swimlane
    # change) close no visit, as in ``_open_visit_start``.
    # The one case the two forms differ: no movement opened the visit the
    # override sits in (the card reached the column by a Django admin edit,
    # or the opening row was purged while the override was kept, which
    # ``purge_card_history``'s windows can do only if a window edge falls
    # between a move and its override). ``_open_visit_start`` is NULL there,
    # so the old bound hid the override; this one shows it. Both writers of
    # overrides save the movement first, so the API never produces it.
    types = _CM.MovementType
    visit_event_since = _CM.objects.filter(
        card=_db_models.OuterRef("card_id"),
        moved_at__gt=_db_models.OuterRef("created_at"),
        moved_at__lte=timezone.now(),
    ).filter(
        Q(movement_type__in=[types.ARCHIVED, types.UNARCHIVED])
        | (
            Q(movement_type=types.MOVE)
            & (
                Q(from_column__isnull=True, to_column__isnull=False)
                | Q(from_column__isnull=False, to_column__isnull=True)
                | (
                    Q(from_column__isnull=False, to_column__isnull=False)
                    & ~Q(from_column=F("to_column"))
                )
            )
        )
    )
    # Only ``_entry_override_at`` carries the bound. The reason needs none:
    # when this visit has an override, the newest override in the column is
    # that one (it is newer still, so no visit event follows it either), and
    # when it has none, ``_entry_override_at`` is NULL and ``_entry_override``
    # returns ``""`` whatever the reason subquery found.
    this_visit = in_column.filter(~_db_models.Exists(visit_event_since))
    return qs.annotate(
        _entry_override_at=_db_models.Subquery(this_visit.values("created_at")[:1]),
        _entry_override_reason=_db_models.Subquery(in_column.values("reason")[:1]),
    )


def _entry_override(card):
    """``(created_at, reason)`` of the card's current-visit entry override, or
    ``(None, "")`` (#2656). Reads the ``_annotate_entry_override`` annotation;
    a card from a hand-built queryset runs the same expression for itself, so
    a missed queryset is slow, never wrong (the ``_column_entered_at`` contract).
    """
    if not hasattr(card, "_entry_override_at"):
        row = (
            _annotate_entry_override(Card.objects.filter(pk=card.pk))
            .values_list("_entry_override_at", "_entry_override_reason")
            .first()
        ) or (None, None)
        card._entry_override_at, card._entry_override_reason = row
    at = card._entry_override_at
    return at, (card._entry_override_reason or "") if at is not None else ""


def _column_entered_at(card):
    """Start of the card's open visit to its column, or ``None`` (#459).

    Reads the ``_annotate_column_entered_at`` annotation when present. A card
    from a hand-built queryset runs the same expression for just itself, so the
    definition never forks and a missed queryset is slow, never wrong (the same
    contract as ``_last_move``).
    """
    if hasattr(card, "_column_entered_at"):
        return card._column_entered_at
    return (
        _annotate_column_entered_at(Card.objects.filter(pk=card.pk))
        .values_list("_column_entered_at", flat=True)
        .first()
    )


def _last_move_is_creation(card) -> bool:
    """True when the newest movement is the card's creation row (#1576).

    Card creation writes a MOVE row with an empty ``from_column_name``. This
    lets the UI avoid labeling a brand-new card "Just moved" without touching
    ``last_moved_at`` or the audit trail. ``from_column_name`` is the
    denormalized write-time copy, so it survives the FK being nulled when a
    column is deleted. Shared by CardSerializer, PublicCardSerializer and
    CardQuerySerializer so the three read paths cannot drift.
    """
    last = _last_move(card)
    if last is None:
        return False
    return last[1] == CardMovement.MovementType.MOVE and last[2] == ""


def _card_custom_field_values(card):
    return _parked_or_manager(card, _PARKED_CUSTOM_FIELD_VALUES, "custom_field_values")


def _card_labels(card):
    """Labels list _card_queryset() parks with to_attr (#1223).

    Same rationale as the other ``_card_*`` accessors above: ``card.labels``
    is an M2M manager, and ``.all()`` on it re-clones a QuerySet on every call
    even when the relation was prefetched — see the "Parked prefetches"
    comment at the top of this section. Falls back to the manager for a card
    that did not come through ``_card_queryset()`` (single-card create/update
    responses that build a ``CardSerializer`` from a bare instance, and any
    other caller with its own plain ``labels`` prefetch or none at all).
    """
    return _parked_or_manager(card, _PARKED_LABELS, "labels")


def _swimlane_custom_field_values(swimlane):
    """Rows ``_swimlane_custom_field_prefetch()`` parks with to_attr (#1223).

    The swimlane twin of ``_card_custom_field_values`` above — same reasoning,
    a different model. Falls back to the manager for a swimlane read through a
    path that does not apply ``_swimlane_custom_field_prefetch()``.
    """
    return _parked_or_manager(
        swimlane, _PARKED_SWIMLANE_CUSTOM_FIELD_VALUES, "custom_field_values"
    )


class ParkedCustomFieldValueListSerializer(serializers.ListSerializer):
    """``many=True`` list of :class:`CustomFieldValueSerializer` rows that reads
    the parked ``custom_field_values`` prefetch (#1212).

    A plain ``CustomFieldValueSerializer(many=True)`` resolves its source to
    the related manager and calls ``.all()`` on it — which, once
    ``_card_queryset`` parks the rows with ``to_attr``, would miss the cache
    and issue one query per card. Only ``get_attribute`` is overridden, so the
    rendered shape and the generated OpenAPI schema are unchanged.
    """

    def get_attribute(self, instance):
        return _card_custom_field_values(instance)


class CardDimensionPlanSerializer(serializers.ModelSerializer):
    """One dimension's plan on a card (#1922): owner, next action, target date.

    Read-only here; written through ``PUT``/``PATCH .../cards/{id}/dimension-plans/{field_id}/``
    (:class:`DimensionPlanWriteSerializer`), which broadcasts ``card.updated``.
    """

    field_id = serializers.IntegerField(source="field_definition_id", read_only=True)
    owner = BoardUserSerializer(read_only=True, allow_null=True)

    class Meta:
        model = CardDimensionPlan
        fields = ["field_id", "owner", "next_action", "target_date", "updated_at"]
        read_only_fields = fields


class DimensionStateSerializer(serializers.Serializer):
    """When one dimension's value last really changed on a card (#2651).

    Read from the card's ``CustomFieldValue`` row, so it rides the
    ``custom_field_values`` prefetch the card read already runs.
    ``changed_at`` is null when the time is unknown (a value older than the
    column with no matching history).
    """

    field_id = serializers.IntegerField(source="field_definition_id", read_only=True)
    changed_at = serializers.DateTimeField(source="value_changed_at", read_only=True, allow_null=True)


class ParkedDimensionStateListSerializer(serializers.ListSerializer):
    """The card's dimension value rows (#2651), from the parked value prefetch.

    Only dimension fields (``is_dimension``), in the board's field order. A
    cleared dimension has no value row and so no entry; its "not set" age is
    the card's ``column_entered_at``. ``_card_queryset`` joins the definition
    into the parked rows; a card read without that prefetch joins it here so
    reading ``is_dimension`` never costs a query per row.
    """

    def get_attribute(self, instance):
        rows = getattr(instance, _PARKED_CUSTOM_FIELD_VALUES, None)
        if rows is None:
            rows = instance.custom_field_values.select_related("field_definition").order_by(
                "field_definition__position", "field_definition_id",
            )
        return [row for row in rows if row.field_definition.is_dimension]


class ParkedDimensionPlanListSerializer(serializers.ListSerializer):
    """Reads the parked ``dimension_plans`` prefetch (#1922, pattern of #1212)."""

    def get_attribute(self, instance):
        return _card_dimension_plans(instance)


class DimensionPlanWriteSerializer(serializers.Serializer):
    """Body of ``PUT``/``PATCH .../cards/{id}/dimension-plans/{field_id}/`` (#1922).

    ``PUT`` is a full replace of the plan: an omitted key is cleared. ``PATCH``
    (``partial=True``, #3479) leaves an omitted key out of ``validated_data``,
    and the view keeps its stored value. All three empty deletes the row. ``owner_id`` is scoped to the board's assignable members
    (viewers excluded) and is ``none()`` until ``__init__`` sees a board, so a
    caller that forgets the context accepts no user at all (#1075, IDOR).
    """

    owner_id = serializers.PrimaryKeyRelatedField(
        queryset=User.objects.none(), required=False, allow_null=True, source="owner",
    )
    next_action = serializers.CharField(
        required=False, allow_blank=True, default="", trim_whitespace=True,
        max_length=CardDimensionPlan.NEXT_ACTION_MAX_LENGTH,
    )
    target_date = serializers.DateField(required=False, allow_null=True, default=None)

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        board = self.context.get("board")
        if board is not None:
            current = self.context.get("_current_owner_id")
            self.fields["owner_id"].queryset = User.objects.filter(
                Q(pk__in=_context_assignable_ids(self.context, board), is_active=True)
                | Q(pk__in=set() if current is None else {current})
            )

    def validate_next_action(self, value):
        return reject_nul_byte(value, field_label="Next action")


class ParkedLabelListSerializer(serializers.ListSerializer):
    """``many=True`` list of :class:`LabelSerializer` rows that reads the
    parked ``labels`` prefetch (#1223, same pattern as
    :class:`ParkedCustomFieldValueListSerializer` above, #1212).

    A plain ``LabelSerializer(many=True)`` resolves its source to the M2M
    manager and calls ``.all()`` on it — which, once ``_card_queryset`` parks
    the rows with ``to_attr``, would miss the cache and issue one query per
    card. Only ``get_attribute`` is overridden, so the rendered shape and the
    generated OpenAPI schema are unchanged.
    """

    def get_attribute(self, instance):
        return _card_labels(instance)


#: Sentinel for "key not supplied" — distinct from an explicit ``null``.
_OMITTED = object()


def dimension_plans_prefetch():
    """The card's dimension plans, parked for :func:`_card_dimension_plans` (#1922).

    One query for the page; rows exist only for planned dimensions, so it is
    usually tiny. Owner and definition are joined: REST renders the owner and
    MCP's card shape (#2704) names the field, so neither costs a query per
    plan. Shared by ``_card_queryset`` and MCP's ``list_cards`` page.
    """
    return Prefetch(
        "dimension_plans",
        queryset=CardDimensionPlan.objects.select_related(
            "owner", "field_definition",
        ).order_by("field_definition_id"),
        to_attr=_PARKED_DIMENSION_PLANS,
    )


def _card_queryset(qs):
    """Apply the standard prefetch chain required by CardSerializer.

    Centralised here so CardViewSet, BoardFullSerializer, and the archived
    action all use identical prefetches — avoids drift that reintroduces N+1s.

    Movements are deliberately NOT prefetched (#1883): every reader needs only
    the newest one, so ``_annotate_last_move`` carries its three fields as
    subquery annotations and ``_last_move(card)`` reads them. Loading the full
    history made cost grow with total movements, not card count.

    labels, attachments, checklist_items and custom_field_values
    are parked on plain list attributes with ``to_attr`` (#1212, labels added
    #1223) — read them through the ``_card_*`` accessors above, never
    ``card.<relation>.all()``, which would miss the parked list and query once
    per card. See the "Parked prefetches" comment above for why.

    ``is_stale`` is computed in Python from the annotations below (#2913
    AC-3): a caller serving one board puts a ``StaleRule`` in the serializer
    context under ``STALE_RULE_CONTEXT_KEY``, built once, and every other
    caller gets the per-row rule. No SQL ``CASE`` for it here: one that read
    ``_column_entered_at`` would re-inline that correlated subquery.
    """
    qs = (
        qs
        # external_ref (#352) is a reverse OneToOne, so it rides the same
        # query as a LEFT JOIN rather than costing a prefetch round-trip.
        .select_related("board", "column", "swimlane", "assignee", "created_by", "external_ref")
        .prefetch_related(
            # labels (#1223, same pattern as the four below, #1212): parked on
            # a plain list attribute with to_attr, read through _card_labels()
            # via ParkedLabelListSerializer. This is a *separate* prefetch from
            # the plain-string "labels" that boards.services.cards re-applies
            # with prefetch_related_objects([card], "labels") after a write —
            # to_attr does not touch the standard `_prefetched_objects_cache`
            # that populates, so that write-path refresh and this read-path
            # parking do not collide. See the "Parked prefetches" comment
            # below _active_blockers_prefetch() for the general pattern.
            Prefetch("labels", to_attr=_PARKED_LABELS),
            # attachments: counted by _annotate_item_counts below since #2890,
            # no longer prefetched as full rows only to be len()'d.
            Prefetch(
                "checklist_items",
                # assignee joined for the MCP card_detail checklist rows, which
                # render CardChecklistSerializer (#445); the board face reads
                # only assignee_id.
                queryset=CardChecklist.objects.select_related("created_by", "assignee"),
                to_attr=_PARKED_CHECKLIST_ITEMS,
            ),
            # Custom field values (#371). One query for the whole page, with the
            # definition joined so CardSerializer never resolves a per-row FK,
            # and ordered by the definition's display position so the client
            # renders them in board order without sorting. Ordering lives here
            # rather than on CustomFieldValue.Meta so only this read path pays
            # for the join. EAV makes the row count cards x fields, which is
            # why the field count is capped at 30 per board.
            Prefetch(
                "custom_field_values",
                queryset=CustomFieldValue.objects.select_related(
                    "field_definition"
                ).order_by("field_definition__position", "field_definition_id"),
                to_attr=_PARKED_CUSTOM_FIELD_VALUES,
            ),
            # Card relations (#449). One query for the whole page, feeding the
            # scalar `blocker_count` on the card face. Only the *blocked*
            # direction is loaded: the full relation list is served by
            # GET /cards/<pk>/relations/ rather than riding on every card in
            # the board payload, so there is deliberately no
            # `outgoing_relations` prefetch here.
            _active_blockers_prefetch(),
            dimension_plans_prefetch(),
        )
    )
    # The planned clock (#2371) and the column entry (#459) are annotated on
    # every card read, so is_stale (#2913) needs no query of its own.
    qs = _annotate_planned_clock(_annotate_column_entered_at(_annotate_last_move(qs)))
    # The entry override (#2656) rides the main SELECT too: 0 extra queries.
    qs = _annotate_entry_override(qs)
    # attachment_count / reference_count (#2890): subquery counts, 0 queries.
    qs = _annotate_item_counts(qs)
    return qs


def _my_cards_queryset(qs):
    """The lean read chain behind ``GET /cards/mine/`` (#3138).

    Only what :class:`MyCardRowSerializer` reads: the board and column for the
    names and the per-row stale threshold, the three clock annotations
    :func:`_row_is_stale` needs, and the parked blockers :func:`_is_blocked`
    needs. The same helpers :func:`_card_queryset` uses, so ``is_stale`` and
    ``is_blocked`` here cannot disagree with the card face, without its
    labels, checklists, custom fields and plan prefetches, which a Home list
    row never shows.
    """
    qs = qs.select_related("board", "column").prefetch_related(_active_blockers_prefetch())
    return _annotate_planned_clock(_annotate_column_entered_at(_annotate_last_move(qs)))


class MyCardBoardSerializer(serializers.Serializer):
    """The board of a ``GET /cards/mine/`` row (#3138). Stable since 1.3."""

    id = serializers.IntegerField(read_only=True)
    uid = serializers.CharField(read_only=True)
    name = serializers.CharField(read_only=True)


class MyCardColumnSerializer(serializers.Serializer):
    """The column of a ``GET /cards/mine/`` row (#3138). Stable since 1.3."""

    id = serializers.IntegerField(read_only=True)
    name = serializers.CharField(read_only=True)


class MyCardRowSerializer(serializers.Serializer):
    """One row of ``GET /cards/mine/`` (#3138): an open card assigned to the caller.

    Stable since 1.3. A deliberately small, read-only shape for the Home
    "My cards" list, not a ``CardSerializer``: a row says what the card is,
    where it is and whether it needs a look, and the client opens the card on
    its board for everything else. Board and column are nested objects with
    their names because a cross-board list cannot resolve them from one
    board's payload. ``is_stale`` and ``is_blocked`` use the same helpers as
    every other card surface (Rule 10). Must be built over
    :func:`_my_cards_queryset`, or each row pays its own queries.
    """

    id = serializers.IntegerField(read_only=True)
    uid = serializers.CharField(read_only=True)
    title = serializers.CharField(read_only=True)
    priority = serializers.ChoiceField(choices=Card.Priority.choices, read_only=True)
    due_date = serializers.DateField(read_only=True, allow_null=True)
    is_stale = serializers.SerializerMethodField()
    is_blocked = serializers.SerializerMethodField()
    blocked_until = serializers.DateField(
        read_only=True, allow_null=True,
        help_text="The manual block's \"Waiting until\" date, or null (#1842). A waiting card is not stale.",
    )
    is_waiting = serializers.SerializerMethodField(
        help_text="True while the card's manual block waits for its date and no active blocking relation also blocks it (#1842). Such a card is not stale.",
    )
    board = MyCardBoardSerializer(read_only=True)
    column = MyCardColumnSerializer(read_only=True)

    def get_is_waiting(self, obj) -> bool:
        # The one waiting rule, less relation blocks: the date says nothing about
        # a blocking card, so that card is not waiting (card_signals.actionable_blocked_q).
        return is_waiting(obj.blocked_at, obj.blocked_until, signal_today()) and _blocker_count(obj) == 0

    def get_is_stale(self, obj) -> bool:
        return _row_is_stale(obj)

    def get_is_blocked(self, obj) -> bool:
        return _is_blocked(obj)


class MyDimensionPlanFieldSerializer(serializers.Serializer):
    """The dimension of a ``GET /cards/dimension-plans/mine/`` row (#3497). Stable since 1.3."""

    id = serializers.IntegerField(read_only=True)
    name = serializers.CharField(read_only=True)


class MyDimensionPlanCardSerializer(serializers.Serializer):
    """The card of a ``GET /cards/dimension-plans/mine/`` row (#3497). Stable since 1.3."""

    id = serializers.IntegerField(read_only=True)
    uid = serializers.CharField(read_only=True)
    title = serializers.CharField(read_only=True)


class MyDimensionPlanRowSerializer(serializers.Serializer):
    """One row of ``GET /cards/dimension-plans/mine/`` (#3497): an open check the caller owns.

    Stable since 1.3. Keyed by card and dimension, so there is no plan id. The
    owner is always the caller and is not repeated; the card's assignee is left
    out because the row is about the check, not the card. Built over the rows
    of ``services.owned_dimension_plans.owned_open_checks``, which loads every
    relation read here and sets ``check_value``.
    """

    field = MyDimensionPlanFieldSerializer(source="field_definition", read_only=True)
    value = serializers.CharField(
        source="check_value", read_only=True, allow_null=True,
        help_text="The dimension's current value, or null when it is not set.",
    )
    next_action = serializers.CharField(read_only=True, help_text="An empty string when there is none.")
    target_date = serializers.DateField(read_only=True, allow_null=True)
    card = MyDimensionPlanCardSerializer(read_only=True)
    board = MyCardBoardSerializer(source="card.board", read_only=True)
    column = MyCardColumnSerializer(source="card.column", read_only=True)


class BoardSettingChangeSerializer(serializers.Serializer):
    """One row of ``GET /boards/{id}/setting-changes/`` (#2913 AC-6). Stable since 1.3.

    ``column_uid`` and ``column_name`` are null for a board setting;
    ``column_name`` is also null once the column is deleted. ``changed_at`` is
    the moment the value took effect. ``changed_by`` is null for a removed
    account or a system change. Values use the stored encoding: for
    staleness, ``""`` board default, ``"14"`` days, ``"never"`` or
    ``"never:14"`` never stale (days kept).
    """

    id = serializers.IntegerField(read_only=True)
    setting = serializers.CharField(read_only=True)
    column_uid = serializers.SerializerMethodField()
    column_name = serializers.SerializerMethodField()
    old_value = serializers.CharField(read_only=True)
    new_value = serializers.CharField(read_only=True)
    changed_at = serializers.DateTimeField(source="created_at", read_only=True)
    changed_by = BoardUserSerializer(source="actor", read_only=True, allow_null=True)

    @staticmethod
    def _uid(obj):
        parts = obj.setting.split(":")
        return parts[1] if len(parts) == 3 and parts[0] == "column" else None

    @extend_schema_field(serializers.CharField(allow_null=True))
    def get_column_uid(self, obj):
        return self._uid(obj)

    @extend_schema_field(serializers.CharField(allow_null=True))
    def get_column_name(self, obj):
        uid = self._uid(obj)
        # The view passes the board's columns by uid; absent input means no
        # name, never a lookup per row (#1075).
        return None if uid is None else self.context.get("column_names_by_uid", {}).get(uid)


# Serializer context key for a StaleRule built once for the board being served
# (#2913): BoardFullSerializer and PublicBoardSerializer set it.
STALE_RULE_CONTEXT_KEY = "_stale_rule"


class ExternalRefSerializer(serializers.Serializer):
    """``external_ref`` on :class:`CardSerializer` — the card's MR/PR link (#352).

    Same shape on read and write: ``{provider, ref, url}``, or ``null`` for a
    card with no link. This is a stable public contract from 1.2; the
    enterprise auto-link integration reads and writes it.

    Validation is deliberately strict because it is easy to loosen later and a
    breaking change to tighten:

    * all three keys are required whenever the object is sent — a write is a
      full replace, never a merge (see :meth:`validate`);
    * ``url`` must be an absolute ``http``/``https`` URL. It is rendered as a
      link on the card face, so any other scheme (``javascript:``, ``data:``,
      ``vbscript:``) is an XSS vector. Userinfo (``user:pass@host``) is
      rejected so credentials are never stored or displayed. The host is
      *not* checked against ``provider`` — self-hosted GitLab/GitHub
      Enterprise live on arbitrary hosts;
    * ``ref`` is freeform (``owner/repo#123``, ``group/proj!45``, ...) but may
      not contain whitespace or control characters.

    The ``ref``/``url`` rules are the model's field validators
    (``validate_external_ref_ref`` / ``validate_external_ref_url``), attached
    here too so the API and ``CardExternalRef.full_clean()`` cannot drift.
    """

    provider = serializers.ChoiceField(choices=CardExternalRef.Provider.choices)
    # Same validators as the model fields, so full_clean() and this serializer
    # cannot drift; DRF maps the Django ValidationError to a 400.
    ref = serializers.CharField(max_length=255, validators=[validate_external_ref_ref])
    url = serializers.CharField(max_length=2048, validators=[validate_external_ref_url])

    def validate(self, attrs):
        # A PATCH makes every nested field optional (DRF propagates the root's
        # `partial` flag), which would let `{"provider": "github"}` through as
        # a half-populated link. Require the full object regardless.
        missing = [name for name in ("provider", "ref", "url") if name not in attrs]
        if missing:
            raise serializers.ValidationError(
                {name: ["This field is required."] for name in missing}
            )
        return attrs


#: Serializer-context key holding ``card_links.parents_for_viewer``'s result
#: (#1104). Set ONLY by the read paths that name a viewer (``/full/``, the card
#: list, retrieve and ``archived``). Without it ``parent`` is omitted, never
#: computed from ``request``: broadcast payloads are built with the ACTOR's
#: request, so a request-derived parent would show the actor's view of the
#: parent to every child-board reader of the frame (#1075 class).
CARD_PARENTS_CONTEXT_KEY = "card_parents"

_PARENT_VISIBLE_KEYS = (
    "id", "title", "board_id", "board_name", "column_id", "column_name",
    "swimlane_id", "swimlane_name", "archived", "board_parent_name_singular",
)


@extend_schema_field({
    "nullable": True,
    "readOnly": True,
    "description": (
        "This card's parent (#1104, since 1.3), resolved for the caller. `null` when "
        "the card has no parent; `{\"hidden\": true}` when the caller cannot open the "
        "parent's board. Present on `/full/`, the card list, retrieve and `archived/`; "
        "absent from write responses and from every event payload, feed row and webhook."
    ),
    "oneOf": [
        {
            "type": "object",
            "properties": {
                "hidden": {"type": "boolean", "enum": [False]},
                "id": {"type": "integer"},
                "title": {"type": "string"},
                "board_id": {"type": "integer"},
                "board_name": {"type": "string"},
                "column_id": {"type": "integer"},
                "column_name": {"type": "string"},
                "swimlane_id": {"type": "integer"},
                "swimlane_name": {"type": "string"},
                "archived": {"type": "boolean"},
                "board_parent_name_singular": {
                    "type": "string",
                    "description": (
                        "What the parent's board calls its cards (#2212), raw: empty "
                        "means the client says \"Parent\"."
                    ),
                },
                "siblings_total": {
                    "type": "integer", "nullable": True,
                    "description": (
                        "Since 1.3 (#2443): the parent's live children on this card's board, "
                        "this card included while it is live (at most 100). `null` when the caller holds no "
                        "role on this card's board."
                    ),
                },
                "siblings_done": {
                    "type": "integer", "nullable": True,
                    "description": (
                        "Since 1.3 (#2443): how many of `siblings_total` are done: in a done column "
                        "and not blocked, the parent rollup's own rule."
                    ),
                },
            },
            "required": ["hidden", *_PARENT_VISIBLE_KEYS],
        },
        {
            "type": "object",
            "properties": {"hidden": {"type": "boolean", "enum": [True]}},
            "required": ["hidden"],
            "additionalProperties": False,
        },
    ],
})
class CardParentField(serializers.Field):
    """``Card.parent``: read-only, opt-in per call (#1104).

    ``get_attribute`` raises ``SkipField`` when the context has no
    ``CARD_PARENTS_CONTEXT_KEY``, so DRF drops the key: absent input fails
    closed (#1075). The MCP tools, export, signals and every broadcast builder
    get no ``parent`` without any change of their own.
    """

    def __init__(self, **kwargs):
        kwargs.setdefault("source", "*")
        kwargs["read_only"] = True
        kwargs.setdefault("allow_null", True)
        super().__init__(**kwargs)

    def get_attribute(self, instance):
        parents = self.context.get(CARD_PARENTS_CONTEXT_KEY)
        if parents is None:
            raise serializers.SkipField()
        return parents.get(instance.pk)

    def to_representation(self, value):
        return value


#: The planned-child fields (#2371, since 1.3), each opt-in like ``parent``.
_PLANNED_FIELD_SCHEMAS = {
    "planned": {"type": "boolean", "description": (
        "Since 1.3 (#2371): this child is planned for a later parent column and not yet "
        "released. Its `due_date` is stored but inactive: not Overdue, Due soon or Stale "
        "until released."
    )},
    "needed_now": {"type": "boolean", "description": (
        "Since 1.3 (#2371): this child was planned and has been released (its parent "
        "reached or skipped past the column, its Needed column was deleted, or Needed was "
        "set to Now by hand), and it has not left its board's first column since."
    )},
    "needed_at_column": {"type": "integer", "nullable": True, "description": (
        "Since 1.3 (#2371): the parent board's column this child is needed at. `null` for "
        "Needed: Now, and whenever the caller cannot open the parent's board."
    )},
    "needed_at_column_name": {"type": "string", "nullable": True, "description": (
        "Since 1.3 (#2371): that column's name; `null` under the same rule."
    )},
    "planned_released_at": {"type": "string", "format": "date-time", "nullable": True, "description": (
        "Since 1.3 (#2371): when the child stopped being planned (the parent reached the "
        "column, the child was pulled, its column was deleted, or Needed was set to Now by "
        "hand). Stale is measured from it after release."
    )},
    "needed_now_reason": {"type": "string", "enum": ["parent", "cancelled", None], "nullable": True, "description": (
        "Since 1.3 (#2371): why a `needed_now` child was released, and `null` when it is not "
        "needed now. `parent`: the parent reached or skipped past the Needed column. "
        "`cancelled`: the plan was called off (its Needed column was deleted, or Needed was "
        "set to Now by hand; deleting the Needed column of an already released link does the same, and writes no history row). The cause only; it names no parent, column or person."
    )},
}


_PLANNED_NULLABLE_KEYS = frozenset({
    "needed_at_column", "needed_at_column_name", "planned_released_at", "needed_now_reason",
})


class CardPlannedField(serializers.Field):
    """One planned-child field (#2371). Read-only, opt-in per call.

    ``get_attribute`` raises ``SkipField`` without the planned context key, so
    every write response, broadcast payload, export, MCP tool and webhook
    omits it (#1075), exactly like :class:`CardParentField`; the map is filled
    by ``parents_for_viewer`` in the same links query, so it costs no query.
    A card absent from the map has no planned link (``NOT_PLANNED``).
    """

    def __init__(self, key, **kwargs):
        self._key = key
        kwargs.setdefault("source", "*")
        kwargs["read_only"] = True
        # Only the parent-board facts can be null (hidden from a viewer who cannot
        # open the parent, or unset); ``planned`` and ``needed_now`` never are, and
        # the schema must say so (tightening it after release is a type change).
        kwargs.setdefault("allow_null", key in _PLANNED_NULLABLE_KEYS)
        super().__init__(**kwargs)

    def get_attribute(self, instance):
        from .services.planned_children import CARD_PLANNED_CONTEXT_KEY, NOT_PLANNED

        planned = self.context.get(CARD_PLANNED_CONTEXT_KEY)
        if planned is None:
            raise serializers.SkipField()
        return planned.get(instance.pk, NOT_PLANNED)[self._key]

    def to_representation(self, value):
        return value


def _planned_field(key):
    # One subclass per key: ``extend_schema_field`` stores its schema on the
    # class it decorates, so decorating ``CardPlannedField`` itself once per key
    # left every field documented as the last one (a date-time string).
    # They are optional in responses through
    # ``schema_hooks._OMITTABLE_RESPONSE_PROPERTIES``, like ``parent``.
    cls = type(f"CardPlannedField_{key}", (CardPlannedField,), {})
    return extend_schema_field({"readOnly": True, **_PLANNED_FIELD_SCHEMAS[key]})(cls)(key)


#: Serializer-context key holding ``card_links.rollups_for_viewer``'s result
#: (#2210). Set ONLY by the reads that name a viewer on a parent-tier board
#: (``/full/``, the card list and retrieve). Absent, ``children_rollup`` is
#: omitted (#1075): every event payload, feed row, webhook, MCP tool, export and
#: ``PublicBoardSerializer`` carries none, because the rollup describes boards
#: the reader of a shared frame may not be able to open (threat model risk 1).
CARD_CHILDREN_ROLLUP_CONTEXT_KEY = "card_children_rollups"


@extend_schema_field({
    "readOnly": True,
    "description": (
        "Progress of this card's children (#2210, since 1.3), resolved for the caller. "
        "Present on cards of a board with `cards_can_have_children`, and (since #2446) on a "
        "card of any other board that still has children, on `/full/`, "
        "the card list and retrieve; absent from write responses, every event payload, "
        "feed row and webhook, and share links. `visible: false` when the caller cannot "
        "open the child board: then only `total` is sent. States partition `total`: "
        "blocked overrides the column, then done (`is_done` column), then planned "
        "(Needed set and not released; optional `planned`, `planned_due_dates`, "
        "`needed_not_started`), then to do (first column), else doing. A planned child "
        "is not to do and its moves do not feed `last_moved_at`. Archived children are not counted. Refetch on "
        "`card.children_changed` or `card.children_bulk_changed` (#2500)."
    ),
    "oneOf": [
        {
            "type": "object",
            "properties": {
                "visible": {"type": "boolean", "enum": [True]},
                "total": {"type": "integer"},
                "done": {"type": "integer"},
                "doing": {"type": "integer"},
                "todo": {"type": "integer"},
                "blocked": {"type": "integer"},
                "last_moved_at": {"type": "string", "format": "date-time", "nullable": True},
                # Optional: ChildrenViewRowSerializer reuses this schema and its rows do not carry them.
                "waiting": {
                    "type": "integer",
                    "description": "Since 1.3 (#1842): how many of `blocked` are waiting until a date; their moves do not feed `last_moved_at`.",
                },
                "planned": {"type": "integer"},
                "planned_due_dates": {"type": "array", "items": {"type": "string", "format": "date"}},
                "needed_not_started": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {"column_name": {"type": "string"}, "count": {"type": "integer"}},
                    },
                },
            },
            "required": ["visible", "total", "done", "doing", "todo", "blocked", "last_moved_at"],
        },
        {
            "type": "object",
            "properties": {
                "visible": {"type": "boolean", "enum": [False]},
                "total": {"type": "integer"},
            },
            "required": ["visible", "total"],
            "additionalProperties": False,
        },
    ],
})
class CardChildrenRollupField(serializers.Field):
    """``Card.children_rollup``: read-only, opt-in per call (#2210).

    Same shape of guard as :class:`CardParentField`: ``get_attribute`` raises
    ``SkipField`` without ``CARD_CHILDREN_ROLLUP_CONTEXT_KEY``, so a caller
    that names no viewer gets no rollup rather than the actor's (#1075).
    """

    _datetime = serializers.DateTimeField()

    def __init__(self, **kwargs):
        kwargs.setdefault("source", "*")
        kwargs["read_only"] = True
        super().__init__(**kwargs)

    def get_attribute(self, instance):
        rollups = self.context.get(CARD_CHILDREN_ROLLUP_CONTEXT_KEY)
        if rollups is None or instance.pk not in rollups:
            raise serializers.SkipField()
        return rollups[instance.pk]

    def to_representation(self, value):
        if "last_moved_at" not in value:
            return dict(value)
        moved = value["last_moved_at"]
        return {**value, "last_moved_at": self._datetime.to_representation(moved) if moved else None}


class _ChildrenViewTotalsSerializer(serializers.Serializer):
    """Schema only (#2370): ``board_total`` of ``GET /boards/{id}/children-view/``."""

    in_progress = serializers.IntegerField(help_text="Children you can open that are in progress: to do, doing and blocked. Children planned for a later parent column are not counted (#2551).")
    total = serializers.IntegerField(help_text="Live children you can open.")
    blocked = serializers.IntegerField(help_text="Of `total`, blocked (the #449 predicate), in any column.")
    hidden = serializers.IntegerField(help_text="Live children on boards you can't open: a count only.")
    planned = serializers.IntegerField(
        help_text="Of `total`, children planned for a later column of the parent's board (#2371): a bucket of their own, never in "
                  "`in_progress`, `todo`, `doing` or `blocked` (#2551). Children you can open only.",
    )


class ChildrenViewLaneSerializer(_ChildrenViewTotalsSerializer):
    """Schema only (#2370): one lane's rollup in ``GET /boards/{id}/children-view/``."""

    id = serializers.IntegerField()
    name = serializers.CharField()
    position = serializers.IntegerField()
    parents = serializers.IntegerField(help_text="Parent rows in this lane, locked rows included.")
    child_boards = serializers.IntegerField(help_text="Distinct child boards you can open under this lane.")
    done = serializers.IntegerField()
    doing = serializers.IntegerField()
    todo = serializers.IntegerField()
    waiting = serializers.IntegerField(help_text="Since 1.3 (#1842): how many of `blocked` wait until a date.")
    folded = serializers.IntegerField(help_text="Parents you can open with nothing in progress.")
    planned_only = serializers.IntegerField(
        help_text="Of `folded`, parents you can open with nothing in progress and at least one planned child (#2550).",
    )
    last_moved_at = serializers.DateTimeField(
        allow_null=True,
        help_text="Most recent move of any child you can open under this lane; null when none. Never reflects hidden children.",
    )


class ChildrenViewChildSerializer(serializers.Serializer):
    """Schema only (#2370): a compact child card in a Children mode row."""

    id = serializers.IntegerField()
    title = serializers.CharField()
    column_id = serializers.IntegerField()
    swimlane_id = serializers.IntegerField()
    position = serializers.IntegerField()
    state = serializers.ChoiceField(choices=["todo", "doing", "blocked", "done"])
    assignee = BoardUserSerializer(allow_null=True)
    blocked = serializers.BooleanField()
    blocked_at = serializers.DateTimeField(allow_null=True)
    blocked_reason = serializers.CharField(
        allow_null=True,
        help_text="Since 1.3 (#2370): the manual block's reason; null without a manual block or reason.",
    )
    blocked_until = serializers.DateField(
        allow_null=True,
        help_text="Since 1.3 (#1842): the manual block's \"Waiting until\" date; null without one.",
    )
    planned = serializers.BooleanField(
        help_text="Planned for a later column of the parent's board (#2371); never true for a done or blocked child, which beat planned.",
    )


class ChildrenViewRowSerializer(serializers.Serializer):
    """Schema only (#2370): one parent row in ``GET /boards/{id}/children-view/``."""

    id = serializers.IntegerField()
    title = serializers.CharField()
    swimlane_id = serializers.IntegerField()
    column_id = serializers.IntegerField()
    column_name = serializers.CharField()
    assignee = BoardUserSerializer(allow_null=True)
    rollup = CardChildrenRollupField()
    in_progress = serializers.IntegerField(allow_null=True, help_text="`todo + doing + blocked`: not done and not planned for a later parent column (#2551). Null when the child board is one you can't open.")
    folded = serializers.BooleanField(help_text="Nothing in progress; always false for a locked row.")
    planned = serializers.IntegerField(
        allow_null=True, help_text="Planned children (#2371), never counted in `in_progress`. Null for a locked row.",
    )
    planned_only = serializers.BooleanField(
        help_text="Nothing in progress and at least one planned child; such a row is also `folded`. Always false for a locked row.",
    )
    child_board_id = serializers.IntegerField(allow_null=True, help_text="Null when the child board is one you can't open.")
    children = ChildrenViewChildSerializer(many=True, help_text="Not-done children, plus done ones with `done=true`; empty for a locked row.")


class ChildrenViewColumnSerializer(serializers.Serializer):
    """Schema only (#2370): a child-board column, counted against the whole column."""

    id = serializers.IntegerField()
    name = serializers.CharField()
    color = serializers.CharField()
    wip_limit = serializers.IntegerField(allow_null=True)
    is_done = serializers.BooleanField()
    card_count = serializers.IntegerField(help_text="Live cards in the whole column, not only these children.")
    # Since 1.3 (#3218): what the Move dialog's rules line reads, in the board read's own shapes.
    entry_enforcement = serializers.ChoiceField(
        choices=Column.EntryEnforcement.choices, allow_null=True, required=False,
        help_text=(
            "How the entry requirements apply, as on the board read. null means they are off: saved, "
            "never checked. Since 1.3."
        ),
    )
    entry_requirements = ColumnEntryRequirementSerializer(
        many=True, required=False,
        help_text="The column's entry requirements, as on the board read. Since 1.3.",
    )
    effective_staleness_threshold_days = serializers.IntegerField(
        allow_null=True, required=False,
        help_text=(
            "The stale threshold that applies here, as on the board read: the column's days, else the "
            "board's. null means cards here are never stale. Since 1.3."
        ),
    )


class ChildRequirementFieldSerializer(serializers.Serializer):
    """Schema only (#3218): a field a child-board column's entry requirement names."""

    uid = serializers.CharField()
    name = serializers.CharField()


class ChildrenViewBoardSerializer(serializers.Serializer):
    """Schema only (#2370): a child board you can open that this page's rows draw."""

    id = serializers.IntegerField()
    name = serializers.CharField()
    # The same choice set as EFFECTIVE_BOARD_ROLE_CHOICES (defined further down),
    # pinned to EffectiveBoardRoleEnum in visiban/schema_hooks.py so RoleEnum keeps its name.
    role = serializers.ChoiceField(choices=[*BoardMembership.Role.choices, ("site_admin", "Site admin")])
    enforce_wip_limits = serializers.BooleanField()
    enforce_wip_hard = serializers.BooleanField()
    entry_requirement_fields = ChildRequirementFieldSerializer(
        many=True, required=False,
        help_text="The custom fields the columns' entry requirements name (uid and name only). Since 1.3.",
    )
    columns = ChildrenViewColumnSerializer(many=True)


class ChildrenViewSerializer(serializers.Serializer):
    """Schema only (#2370): ``GET /boards/{id}/children-view/``.

    ``boards.services.children_view`` returns dicts; a test validates a live
    response against the generated schema.
    """

    board_total = _ChildrenViewTotalsSerializer()
    lanes = ChildrenViewLaneSerializer(many=True)
    rows = ChildrenViewRowSerializer(many=True)
    child_boards = ChildrenViewBoardSerializer(many=True)
    next_cursor = serializers.CharField(allow_null=True)



class _DimensionMatrixCellSerializer(serializers.Serializer):
    """Schema only (#2652): one card's cell for one dimension field."""

    value = serializers.CharField(allow_null=True, help_text="The card's own choice; kept under a lane exception.")
    resolution = serializers.ChoiceField(choices=["open", "not_set", "done", "not_applicable"])
    changed_at = serializers.DateTimeField(allow_null=True)
    owner_id = serializers.IntegerField(allow_null=True)
    target_date = serializers.DateField(allow_null=True)
    needs_attention = serializers.BooleanField()
    lane_rule = serializers.BooleanField(help_text="The card's lane marks this dimension not applicable.")
    blocks_column_id = serializers.IntegerField(
        allow_null=True,
        help_text="The nearest later column that refuses the card for this cell (`block` or `hard`, never `warn`).",
    )


class _DimensionMatrixRowSerializer(serializers.Serializer):
    """Schema only (#2652): one card row of the dimension matrix."""

    id = serializers.IntegerField()
    title = serializers.CharField()
    column = serializers.IntegerField()
    swimlane = serializers.IntegerField()
    assignee = serializers.IntegerField(allow_null=True)
    priority = serializers.CharField()
    due_date = serializers.DateField(allow_null=True)
    is_blocked = serializers.BooleanField()
    column_entered_at = serializers.DateTimeField(allow_null=True)
    needs_attention = serializers.IntegerField()
    sitting_days = serializers.IntegerField(allow_null=True)
    child_count = serializers.IntegerField(allow_null=True)
    dimensions = serializers.DictField(child=_DimensionMatrixCellSerializer(), help_text="Keyed by field id.")


class _DimensionMatrixCountsSerializer(serializers.Serializer):
    open = serializers.IntegerField()
    done = serializers.IntegerField()
    na = serializers.IntegerField()
    unset = serializers.IntegerField()


class _DimensionMatrixGroupSerializer(serializers.Serializer):
    key = serializers.IntegerField(help_text="A column id (`group=column`) or a lane id (`group=lane`).")
    total = serializers.IntegerField()
    not_ready = serializers.IntegerField()
    not_ready_field_ids = serializers.ListField(child=serializers.IntegerField(), required=False)
    next_column_id = serializers.IntegerField(allow_null=True, required=False)
    not_applicable_field_ids = serializers.ListField(child=serializers.IntegerField(), required=False)


class DimensionMatrixSerializer(serializers.Serializer):
    """Schema only (#2652): ``GET /boards/{id}/dimension-matrix/``.

    ``boards.services.dimension_matrix`` returns dicts; a test validates a live
    response against this shape.
    """

    dims = serializers.ListField(child=serializers.IntegerField())
    rows = _DimensionMatrixRowSerializer(many=True)
    counts = serializers.DictField(child=_DimensionMatrixCountsSerializer(), help_text="Keyed by field id.")
    groups = _DimensionMatrixGroupSerializer(many=True)
    total = serializers.IntegerField()
    next_cursor = serializers.CharField(allow_null=True)

class ParentBoardOptionSerializer(serializers.Serializer):
    """Schema only (#1104): a row of ``GET /boards/{id}/parent-boards/``.

    ``card_links.parent_boards_for_viewer`` returns dicts; a test pins their
    keys to these fields.
    """

    id = serializers.IntegerField()
    name = serializers.CharField()
    parent_name_singular = serializers.CharField(
        allow_blank=True,
        help_text="What this board calls one of its cards (#2212), raw: empty means the client says Parent.",
    )
    parent_name_plural = serializers.CharField(
        allow_blank=True,
        help_text="What this board calls its cards, plural (#2212), raw: empty means the client says Parents.",
    )


class CardExtensionFieldSerializer(serializers.Serializer):
    """Schema only (#2212): one field of a card-detail extension section.

    Built and validated by ``boards.services.card_extensions``; closed type set.
    """

    key = serializers.RegexField(r"^[a-z][a-z0-9_]{0,63}$")
    label = serializers.CharField(max_length=80)
    type = serializers.ChoiceField(choices=["text", "number", "date", "choice"])
    value = serializers.JSONField(
        allow_null=True,
        help_text="text: string <=500; number: finite number; date: YYYY-MM-DD; choice: one of `choices`. null = not set.",
    )
    display = serializers.CharField(
        required=False, max_length=200,
        help_text="Optional preformatted read string (e.g. a currency amount), shown instead of `value`.",
    )
    choices = serializers.ListField(
        child=serializers.CharField(max_length=80), required=False, max_length=50,
        help_text="Present only for type `choice`.",
    )
    editable = serializers.BooleanField(
        required=False,
        help_text="Since 1.3 (#2452): `true` when the caller may edit this field with "
        "`PATCH .../extensions/{ext_id}/`; otherwise the key is omitted, never `false`.",
    )


class CardExtensionSectionSerializer(serializers.Serializer):
    """Schema only (#2212): one extension's section. ``id`` is stamped by OSS."""

    id = serializers.RegexField(r"^[a-z][a-z0-9_-]{0,63}$")
    title = serializers.CharField(max_length=120)
    group = serializers.ChoiceField(
        choices=["about", "progress", "connected"],
        help_text="Since 1.3 (#2905): the Card-tab section this record renders in. "
        "The extension's optional `group` attribute; `about` when it declares none.",
    )
    fields = CardExtensionFieldSerializer(many=True, max_length=30)


class CardExtensionSectionListSerializer(serializers.Serializer):
    """Schema only (#2212): ``GET /boards/{b}/cards/{c}/extensions/`` (at most 10 sections)."""

    sections = CardExtensionSectionSerializer(many=True, max_length=10)


class CardExtensionUpdateSerializer(serializers.Serializer):
    """Schema only (#2452): the body of ``PATCH .../cards/{c}/extensions/{ext_id}/``.

    ``boards.services.card_extensions.update_section`` validates it, after the
    404 and 403 checks, against the section the caller sees.
    """

    values = serializers.DictField(
        child=serializers.JSONField(allow_null=True),
        help_text="1 to 30 field keys with their new values; `null` or `\"\"` clears a field.",
    )


class CardExtensionUpdateResultSerializer(serializers.Serializer):
    """Schema only (#2452): the 200 body of the extension ``PATCH``."""

    section = CardExtensionSectionSerializer(
        allow_null=True,
        help_text="The section as the caller now sees it; `null` when the edit made it disappear for them.",
    )


class ParentCandidateSerializer(serializers.Serializer):
    """Schema only (#1104): a row of ``.../cards/{id}/parent-candidates/``.

    ``card_links.parent_candidates_for_viewer`` returns dicts; a test pins
    their keys to these fields.
    """

    id = serializers.IntegerField()
    title = serializers.CharField()
    column_id = serializers.IntegerField()
    column_name = serializers.CharField()
    swimlane_id = serializers.IntegerField()
    swimlane_name = serializers.CharField()
    assignee = BoardUserSerializer(allow_null=True)
    disabled_reason = serializers.ChoiceField(
        choices=["children_on_other_board", "children_limit"], allow_null=True,
        help_text="Why this card cannot be picked; `null` when it can. Same codes as the link write's 400.",
    )
    children_board_name = serializers.CharField(
        allow_null=True,
        help_text="For `children_on_other_board`, that board's name when the caller can open it; else `null`.",
    )


class ChildCandidateSerializer(serializers.Serializer):
    """Schema only (#2209): a row of ``.../cards/{id}/child-candidates/``.

    ``card_links.child_candidates_for_viewer`` returns dicts; a test pins
    their keys to these fields.
    """

    id = serializers.IntegerField()
    title = serializers.CharField()
    column_id = serializers.IntegerField()
    column_name = serializers.CharField()
    swimlane_id = serializers.IntegerField()
    swimlane_name = serializers.CharField()
    assignee = BoardUserSerializer(allow_null=True)
    disabled_reason = serializers.ChoiceField(
        choices=["link_exists", "child_is_parent", "already_has_parent", "parent_archived", "children_limit"], allow_null=True,
        help_text="Why this card cannot be linked under this parent; `null` when it can. Same codes as the link write's 400.",
    )
    parent_title = serializers.CharField(
        allow_null=True,
        help_text="For `already_has_parent`, that parent's title when the caller can open its board; else `null`.",
    )


# --- Schema only (#1793): parent/child reads built as dicts by ``card_links`` ---
# Never run by the views; ``test_handwritten_get_schema_1793`` validates live
# responses against the generated schema. ``required=False`` marks the keys a
# response omits. Hidden entries carry only ``hidden``.


class ChildBoardRefSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    name = serializers.CharField()


class DefaultOfEntrySerializer(serializers.Serializer):
    hidden = serializers.BooleanField(help_text="True for a board the caller cannot open: no other key is sent.")
    id = serializers.IntegerField(required=False)
    name = serializers.CharField(required=False)
    can_change = serializers.BooleanField(required=False)


class ChildrenSettingBlockersSerializer(serializers.Serializer):
    """``GET /boards/{id}/children-setting-blockers/``."""

    child_cards = serializers.IntegerField()
    parent_cards = serializers.IntegerField()
    default_of = DefaultOfEntrySerializer(many=True)


class UnavailableChildBoardSerializer(serializers.Serializer):
    """A board the caller may add cards to that cannot take a child yet (#2719)."""

    id = serializers.IntegerField()
    name = serializers.CharField()
    # A plain string, like ``disabled_reason``: a choice set would add an enum
    # component to the generated schema.
    reason = serializers.CharField(help_text='"no_column", "no_swimlane" or "first_column_closed".')


_UNAVAILABLE_HELP = (
    "Since 1.3 (#2719): boards the caller holds the needed role on that cannot take a child, "
    "by name, at most 100, each with why: `no_column` (no columns), `no_swimlane` (no swimlanes) "
    "or `first_column_closed` (its first column does not allow card creation). Never a board "
    "whose cards can have children."
)

_UNAVAILABLE_TOTAL_HELP = (
    "Since 1.3 (#2720): how many boards fail the rule in all; `unavailable` holds at most 100 "
    "of them. Greater than the length of `unavailable` when the list was cut."
)


class DefaultChildBoardOptionsSerializer(serializers.Serializer):
    """``GET /boards/{id}/default-child-board-options/``."""

    boards = ChildBoardRefSerializer(many=True)
    boards_total = serializers.IntegerField()
    unavailable = UnavailableChildBoardSerializer(many=True, help_text=_UNAVAILABLE_HELP)
    unavailable_total = serializers.IntegerField(help_text=_UNAVAILABLE_TOTAL_HELP)


class BoardDeleteImpactSerializer(serializers.Serializer):
    """``GET /boards/{id}/delete-impact/``."""

    child_cards = serializers.IntegerField()
    parent_boards = ChildBoardRefSerializer(many=True)
    hidden_parent_boards = serializers.BooleanField()
    parent_cards = serializers.IntegerField()


class FixedChildBoardSerializer(serializers.Serializer):
    hidden = serializers.BooleanField(help_text="True for a board the caller cannot open: no other key is sent.")
    id = serializers.IntegerField(required=False)
    name = serializers.CharField(required=False)
    can_add = serializers.BooleanField(required=False)
    default_assignee_id = serializers.IntegerField(
        required=False, allow_null=True, help_text="Sent only when `default_team` is not null.",
    )


class ChildBoardOptionSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    name = serializers.CharField()
    can_set_default = serializers.BooleanField()
    default_assignee_id = serializers.IntegerField(
        required=False, allow_null=True, help_text="Sent only when `default_team` is not null.",
    )


class ChildDefaultTeamSerializer(serializers.Serializer):
    swimlane = ChildBoardRefSerializer(help_text="The parent card's lane (`{id, name}`).")
    member_ids = serializers.ListField(child=serializers.IntegerField())


class ChildBoardOptionsSerializer(serializers.Serializer):
    """``GET /boards/{board_pk}/cards/{id}/child-board-options/``."""

    fixed_board = FixedChildBoardSerializer(allow_null=True)
    default = ChildBoardRefSerializer(allow_null=True)
    boards = ChildBoardOptionSerializer(many=True)
    can_set_default = serializers.BooleanField()
    boards_total = serializers.IntegerField()
    # A plain string: a second ``disabled_reason`` choice set would rename
    # ``ChildCandidateDisabledReasonEnum``.
    disabled_reason = serializers.CharField(allow_null=True, help_text='"parent_archived" or null.')
    default_team = ChildDefaultTeamSerializer(allow_null=True)
    unavailable = UnavailableChildBoardSerializer(many=True, help_text=_UNAVAILABLE_HELP)
    unavailable_total = serializers.IntegerField(help_text=_UNAVAILABLE_TOTAL_HELP)


class CardChildLabelSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    name = serializers.CharField()
    color = serializers.CharField()


class CardChildRowSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    title = serializers.CharField()
    board_id = serializers.IntegerField()
    column_id = serializers.IntegerField()
    column_name = serializers.CharField()
    swimlane_id = serializers.IntegerField()
    swimlane_name = serializers.CharField()
    archived = serializers.BooleanField()
    position = serializers.IntegerField()
    assignee = BoardUserSerializer(allow_null=True)
    assigned_by = serializers.IntegerField(allow_null=True)
    blocked = serializers.BooleanField()
    blocked_at = serializers.DateTimeField(allow_null=True)
    blocked_until = serializers.DateField(allow_null=True)
    priority = serializers.ChoiceField(choices=Card.Priority.choices)
    due_date = serializers.DateField(allow_null=True)
    labels = CardChildLabelSerializer(many=True)
    planned = serializers.BooleanField()


class CardChildrenBoardSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    name = serializers.CharField()
    # Pinned to EffectiveBoardRoleEnum in visiban/schema_hooks.py.
    role = serializers.ChoiceField(choices=[*BoardMembership.Role.choices, ("site_admin", "Site admin")])
    enforce_wip_limits = serializers.BooleanField()
    enforce_wip_hard = serializers.BooleanField()
    allow_assignee_override = serializers.BooleanField()
    entry_requirement_fields = ChildRequirementFieldSerializer(
        many=True, required=False,
        help_text="The custom fields the columns' entry requirements name (uid and name only). Since 1.3.",
    )
    columns = ChildrenViewColumnSerializer(many=True)


class CardChildrenReadSerializer(serializers.Serializer):
    """``GET /boards/{board_pk}/cards/{id}/children/``."""

    count = serializers.IntegerField()
    visible = serializers.BooleanField()
    offset = serializers.IntegerField()
    limit = serializers.IntegerField()
    results = CardChildRowSerializer(many=True)
    board = CardChildrenBoardSerializer(
        required=False, help_text="Sent only on a visible read of a card that has children.",
    )


class CardSerializer(serializers.ModelSerializer):
    # ParkedLabelListSerializer (#1223, same pattern as custom_field_values
    # below, #1212) reads the to_attr list _card_queryset() parks the labels
    # on, instead of a plain LabelSerializer(many=True) resolving to the M2M
    # manager and calling .all() on it. read_only=True is passed to the child
    # too so it matches what many=True used to propagate — rendered shape and
    # generated OpenAPI schema are unchanged either way.
    labels = ParkedLabelListSerializer(child=LabelSerializer(read_only=True), read_only=True)
    # ``none()`` until __init__ scopes it to the context board, like
    # ``assignee_id``, ``column`` and ``swimlane`` below: a serializer built
    # without a board accepts no label rather than any board's label (#1075).
    label_ids = serializers.PrimaryKeyRelatedField(
        many=True, write_only=True, queryset=Label.objects.none(), source="labels", required=False
    )
    # allow_null=True (#1108): Card.assignee is nullable (unassigned cards are
    # the common case) — without it drf-spectacular documents this field as
    # always an object, which is wrong for every unassigned card in the response.
    assignee = BoardUserSerializer(read_only=True, allow_null=True)
    assignee_id = serializers.PrimaryKeyRelatedField(
        # Fail closed: the queryset is re-scoped to the board's assignable members
        # in __init__ when `board` is in context. Defaulting to none() (not all())
        # means a caller that forgets to pass `board` rejects every assignee with a
        # validation error rather than exposing all users as candidates (#1050).
        write_only=True, read_only=False, queryset=User.objects.none(), source="assignee", required=False, allow_null=True
    )
    # #2211 (since 1.3): create only. True sends the assignee the "assigned"
    # notification; the web app sets it only for a lane default team's
    # pre-assignment, so a plain create with an assignee stays silent as before.
    notify_assignee = serializers.BooleanField(
        write_only=True, required=False,
        help_text=(
            "Create only (since 1.3, #2211): `true` notifies the assignee that they were "
            "assigned, as an assignee change does. Default `false`. Must be a JSON boolean. "
            "Ignored on update."
        ),
    )
    # Explicitly declared (rather than left to auto-generation from the model
    # FK) so the queryset can be scoped to the current board in __init__, and
    # a cross-board id fails validation with 400 instead of silently
    # attaching the card to another board's column/swimlane (#1106). Fail
    # closed to none() like assignee_id above — a caller that forgets to pass
    # `board` rejects every column/swimlane rather than exposing all rows.
    column = serializers.PrimaryKeyRelatedField(queryset=Column.objects.none())
    swimlane = serializers.PrimaryKeyRelatedField(queryset=Swimlane.objects.none())
    # allow_null=True (#1138): created_by is a SET_NULL FK — the creating user
    # can be deleted, and rows predating the ownership migration carry it null
    # outright (same declared-nested-field gap as CardComment.author and
    # CardChecklist.created_by). Schema-only: the field is read_only.
    created_by = BoardUserSerializer(read_only=True, allow_null=True)
    description = serializers.CharField(max_length=50_000, allow_blank=True, required=False)
    last_moved_at = serializers.SerializerMethodField()
    last_move_is_creation = serializers.SerializerMethodField()
    column_entered_at = serializers.SerializerMethodField()
    # Read-and-write, same shape both ways — see CustomFieldValuesField (#371).
    custom_field_values = CustomFieldValuesField()
    # #1922: per-dimension owner / next action / target date. Read-only;
    # written through the dimension-plans action, which records who changed it.
    dimension_plans = ParkedDimensionPlanListSerializer(
        child=CardDimensionPlanSerializer(read_only=True), read_only=True,
    )
    # #2651: when each dimension's value last changed. Read-only, no query of
    # its own (reads the custom_field_values prefetch).
    dimension_states = ParkedDimensionStateListSerializer(
        child=DimensionStateSerializer(), read_only=True,
    )
    # MR/PR link (#352). Omitted = untouched, null = cleared, object = full
    # replace. Stored in its own table (CardExternalRef) and applied after the
    # row exists — see _apply_external_ref.
    external_ref = ExternalRefSerializer(allow_null=True, required=False)
    # Parent card (#1104). Omitted unless the caller set CARD_PARENTS_CONTEXT_KEY.
    parent = CardParentField()
    # Child rollup (#2210). Omitted unless the caller set CARD_CHILDREN_ROLLUP_CONTEXT_KEY.
    children_rollup = CardChildrenRollupField()
    # Planned children (#2371). Omitted unless the caller set CARD_PLANNED_CONTEXT_KEY.
    planned = _planned_field("planned")
    needed_now = _planned_field("needed_now")
    needed_at_column = _planned_field("needed_at_column")
    needed_at_column_name = _planned_field("needed_at_column_name")
    planned_released_at = _planned_field("planned_released_at")
    needed_now_reason = _planned_field("needed_now_reason")

    def __init__(self, *args, **kwargs):
        """Scope label_ids, assignee_id, column and swimlane querysets to the current board.

        Without this, a client could assign labels, a column, or a swimlane from
        another board, or assign a user who is not a member of the board — all
        are cross-board IDOR vulnerabilities.  The board must be passed via
        serializer context.

        When called from BoardFullSerializer.get_cards() or CardViewSet, the
        context may contain pre-computed _member_ids and _board_labels_qs to
        avoid re-querying per card instance (N+1 fix — see #490).
        """
        super().__init__(*args, **kwargs)
        board = self.context.get("board")
        if board:
            labels_qs = self.context.get("_board_labels_qs") or Label.objects.filter(board=board)
            self.fields["label_ids"].child_relation.queryset = labels_qs
            # _assignable_member_ids is what the caller may assign
            # (``assignable_ids_for``).  _member_ids is NOT used here because it
            # includes viewer-role users who must not appear as assignee options.
            self.fields["assignee_id"].queryset = User.objects.filter(
                Q(pk__in=_context_assignable_ids(self.context, board), is_active=True)
                | Q(pk__in=_current_ids(self.instance, "assignee_id"))
            )
            self.fields["column"].queryset = Column.objects.filter(board=board)
            self.fields["swimlane"].queryset = Swimlane.objects.filter(board=board)

    attachment_count = serializers.SerializerMethodField()
    # #2890: links on the card (CardReference), a subquery count like the above.
    reference_count = serializers.SerializerMethodField()
    checklist_total = serializers.SerializerMethodField()
    checklist_done = serializers.SerializerMethodField()
    # #445 (architect R3a): raw per-item data for the card-face checklist
    # suffix. "Overdue" is relative to the viewer's local date and "mine" to
    # the viewer, and one card payload is fanned out to every subscriber, so
    # the client derives both; the server sends only what it can know. Read
    # from the parked checklist list — no extra query.
    checklist_open_due_dates = serializers.SerializerMethodField(
        help_text="Sorted `YYYY-MM-DD` due dates of this card's unchecked checklist items that have one.",
    )
    checklist_open_assignee_ids = serializers.SerializerMethodField(
        help_text="User ids of the assignees of this card's unchecked checklist items, one entry per assigned item.",
    )
    is_stale = serializers.SerializerMethodField()
    blocker_count = serializers.SerializerMethodField()
    entry_override_at = serializers.SerializerMethodField(
        help_text=(
            "When the card was last moved past the entry requirements of its current "
            "column with an override (Block column, `force=true`: an admin, or the card's eligible assignee), or null. Read-only (#2656)."
        ),
    )
    entry_override_reason = serializers.SerializerMethodField(
        help_text=(
            "The reason recorded with that override; `\"\"` when `entry_override_at` is null. "
            "Read-only (#2656)."
        ),
    )
    is_blocked = serializers.SerializerMethodField(
        help_text=(
            "True when the card is blocked manually (`blocked_at` is set) or by at "
            "least one active `blocks` relation (`blocker_count` > 0)."
        ),
    )

    class Meta:
        model = Card
        fields = [
            "id", "uid", "column", "swimlane", "title", "description", "priority",
            "assignee", "assignee_id", "labels", "label_ids", "due_date",
            "weight", "position", "created_by", "created_at", "updated_at",
            "last_moved_at", "last_move_is_creation", "column_entered_at",
            "attachment_count", "reference_count", "checklist_total", "checklist_done",
            "checklist_open_due_dates", "checklist_open_assignee_ids",
            "is_stale", "archived_at", "version", "custom_field_values",
            # #1922: additive, read-only.
            "dimension_plans",
            # #2651: additive, read-only.
            "dimension_states",
            "blocker_count", "external_ref", "notify_assignee",
            # Who set the current assignee (#1923). Read-only; null when
            # unassigned, imported, or the assigner was deleted.
            "assigned_by",
            # Manual blocked state (#1149). Additive; read-only here — they
            # change only through POST .../block/ and .../unblock/, which
            # record the CardBlock row and activity a PATCH would skip.
            "is_blocked", "blocked_at", "blocked_reason",
            # The block's "Waiting until" date (#1842, since 1.3). Additive and
            # read-only: set through .../block/ and .../block/until/.
            "blocked_until",
            # Entry override (#2656). Additive, read-only: the latest
            # entry-requirements CardOverride for the card's current column.
            # Never on PublicCardSerializer (an allow-list).
            "entry_override_at", "entry_override_reason",
            # Gated stages (#1102). Additive; read-only here — it changes only
            # through the move endpoint, which records each gate crossed.
            "gates_passed",
            # Parent card (#1104, since 1.3). Read-only and opt-in per call;
            # see CardParentField.
            "parent", "children_rollup",
            # Planned children (#2371, since 1.3). Read-only and opt-in per
            # call, like parent; Needed changes through POST .../needed/.
            "planned", "needed_now", "needed_at_column", "needed_at_column_name",
            "planned_released_at", "needed_now_reason",
            # Next action (#2893, since 1.3). Additive, optional, writable like
            # the title; a change records a next_action_change activity.
            "next_action",
        ]
        read_only_fields = [
            "uid", "created_by", "created_at", "updated_at", "archived_at", "version",
            "blocked_at", "blocked_reason", "blocked_until", "gates_passed", "assigned_by",
        ]
        # Schema-only (#1077): `version` reads as an OCC guard on every write;
        # only the move endpoint checks it.
        extra_kwargs = {"version": {"help_text": field_enforcement.CARD_VERSION}}

    # -- custom field values -------------------------------------------------
    #
    # Popped out of validated_data and applied after the row exists, because
    # they live in their own table and a create has no PK to hang them off
    # until super() has run. Both paths run inside the card service's
    # transaction (the service calls save() from within it), so a failure here
    # rolls the card write back with them, and the service's deferred
    # `card.updated` / `card.created` broadcast already reflects them — the
    # payload is re-rendered through _card_queryset() after this returns.

    @staticmethod
    def _require_live_referents(validated_data, pairs):
        """Re-read the labels and custom-field definitions this write names (#1632).

        Both were resolved at validation, before the request's transaction. A
        label or definition DELETE that committed in between left the M2M or
        value row this write inserts pointing at a missing row: a 500 from the
        deferred foreign key at COMMIT. The card service holds the board row
        ``FOR SHARE`` by the time this runs (``lock_board_for_card_write``,
        the first lock of ``create_card`` and ``update_card``), and every
        label or definition delete takes that row ``FOR NO KEY UPDATE``
        first, so no delete can commit between this read and this write's
        COMMIT. A row a delete already removed answers 400, exactly as a
        request naming an unknown id always did (see ``label_ids`` and
        ``CustomFieldValuesField``). Plain reads, no row locks: locking the
        label and definition rows here took them after the card row on update
        but after the column row on create, and the two deadlocked.

        A choice rename (#3489) takes the same board lock, so the choices are
        re-read too: a create validated before the rename would otherwise store
        the old name, and its card would read as open.
        """
        labels = validated_data.get("labels")
        if labels:
            wanted = {label.pk for label in labels}
            live = set(
                Label.objects.filter(pk__in=wanted).values_list("pk", flat=True)
            )
            if wanted - live:
                missing = sorted(wanted - live)
                raise serializers.ValidationError({
                    "label_ids": [
                        f'Invalid pk "{pk}" - object does not exist.' for pk in missing
                    ]
                })
        if pairs:
            wanted = {definition.pk for definition, _ in pairs}
            live = {
                pk: (field_type, choices)
                for pk, field_type, choices in CustomFieldDefinition.objects.filter(
                    pk__in=wanted
                ).values_list("pk", "field_type", "choices_json")
            }
            missing = sorted(wanted - set(live))
            if missing:
                raise serializers.ValidationError({
                    "custom_field_values": [
                        "Unknown custom field(s) for this board: "
                        + ", ".join(str(pk) for pk in missing)
                        + "."
                    ]
                })
            dropdown = CustomFieldDefinition.FieldType.DROPDOWN
            for definition, value in pairs:
                field_type, choices = live[definition.pk]
                # Only a value that was a choice when it was validated: a
                # validator hook may store one that never was.
                if (
                    definition.field_type == field_type == dropdown
                    and value in (definition.choices_json or [])
                    and value not in (choices or [])
                ):
                    raise serializers.ValidationError({
                        "custom_field_values": [
                            f"'{value}' is not a choice for '{definition.name}'."
                        ]
                    })

    def validate_description(self, value):
        # Demo (#2896, decided 2026-12-05): anyone on the internet can edit a
        # description on the public demo, so a write may not add a link or an
        # image there. Checked on writes only: seeded descriptions keep
        # rendering. Same code as every other demo refusal, so the SPA shows it
        # as a demo reason, not a field error.
        if value and settings.DEMO_MODE:
            from visiban.demo import DEMO_DESCRIPTION_LINKS_DETAIL, DEMO_READ_ONLY_CODE
            from .rich_text import has_link_or_image

            if has_link_or_image(value):
                raise CodedValidationError(DEMO_READ_ONLY_CODE, DEMO_DESCRIPTION_LINKS_DETAIL)
        # Every install (#3268): links and images in a description follow the
        # comment rules, and an image may only name a file of this card. An
        # unchanged description is not re-checked, so a description stored
        # before these rules still saves alongside an edit to another field.
        if value and (self.instance is None or value != getattr(self.instance, "description", None)):
            from .rich_text import description_body_errors

            card = self.instance if isinstance(self.instance, Card) else None
            errors = description_body_errors(value, card)
            if errors:
                raise serializers.ValidationError(errors)
        return value

    def validate_weight(self, value):
        """Refuse a negative weight, unless it is the card's stored one (#3673).

        A card saved before negatives were refused can still be sent back whole
        (PUT, or a PATCH that echoes it) while another field is edited.
        """
        if value < 0 and (self.instance is None or value != self.instance.weight):
            raise serializers.ValidationError("Weight must be 0 or more.")
        return value

    def validate_notify_assignee(self, value):
        # For form-encoded input DRF fills an absent BooleanField with False
        # (``default_empty_html``) and still calls this validator, so absence
        # must mean "not requested", never a 400 on every multipart create.
        if "notify_assignee" not in self.initial_data:
            return False
        # Strict: DRF would coerce "yes" or 1, and a typo must never notify someone.
        if not isinstance(self.initial_data.get("notify_assignee"), bool):
            raise serializers.ValidationError("Must be a boolean.")
        return value

    def create(self, validated_data):
        # The view reads notify_assignee before save (it is not a column).
        validated_data.pop("notify_assignee", None)
        pairs = validated_data.pop("custom_field_values", None)
        external_ref = validated_data.pop("external_ref", _OMITTED)
        self._require_live_referents(validated_data, pairs)
        card = super().create(validated_data)
        # A brand-new instance never carries a parked labels list, but this
        # keeps create() and update() symmetric with the pop below (#1223).
        card.__dict__.pop(_PARKED_LABELS, None)
        self._apply_custom_field_values(card, pairs)
        self._apply_external_ref(card, external_ref)
        return card

    def update(self, instance, validated_data):
        validated_data.pop("notify_assignee", None)  # create only
        pairs = validated_data.pop("custom_field_values", None)
        external_ref = validated_data.pop("external_ref", _OMITTED)
        self._require_live_referents(validated_data, pairs)
        card = super().update(instance, validated_data)
        # super().update() sets the labels M2M directly (label_ids has
        # source="labels"), which knows nothing about the to_attr list
        # _card_queryset() may have parked on this instance (#1223) — drop it
        # so a caller that reads _card_labels(card) again on this same
        # instance falls back to a fresh manager query instead of the
        # pre-write list. Same failure class _apply_custom_field_values guards
        # against for custom field rows (#1212); labels aren't in `pairs`
        # (label_ids validates through the model field, not the custom field
        # pipeline), so this can't be folded into that method.
        card.__dict__.pop(_PARKED_LABELS, None)
        self._apply_custom_field_values(card, pairs)
        self._apply_external_ref(card, external_ref)
        return card

    # -- external ref (#352) --------------------------------------------------
    #
    # Same placement as custom field values above, for the same reason: the
    # child row needs the card's PK, and running inside the card service's
    # transaction means a failure rolls the card write back and the deferred
    # `card.updated` broadcast carries the new link.

    @staticmethod
    def _apply_external_ref(card, value):
        if value is _OMITTED:
            return
        if value is None:
            CardExternalRef.objects.filter(card=card).delete()
            # Drop the cached reverse accessor so a re-render sees no link.
            card._state.fields_cache.pop("external_ref", None)
            return
        # Full replace, never a merge — the serializer already required all
        # three keys.
        ref, _ = CardExternalRef.objects.update_or_create(card=card, defaults=dict(value))
        card.external_ref = ref

    def _apply_custom_field_values(self, card, pairs):
        if not pairs:
            return
        from .services.custom_fields import apply_custom_field_values

        request = self.context.get("request")
        actor = getattr(request, "user", None) if request else None
        apply_custom_field_values(
            card=card,
            pairs=pairs,
            actor=actor if getattr(actor, "is_authenticated", False) else None,
        )
        # Drop the prefetch cache this serializer instance was built with: it
        # was loaded before the write and would render the pre-edit values back
        # to the client.
        if hasattr(card, "_prefetched_objects_cache"):
            card._prefetched_objects_cache.pop("custom_field_values", None)
        # Same for the to_attr list _card_queryset() parks the rows on (#1212);
        # without this the accessor would keep serving the pre-edit list.
        card.__dict__.pop(_PARKED_CUSTOM_FIELD_VALUES, None)

    # The method fields below read the lists _card_queryset() parks with
    # to_attr (#1212), via the _card_* accessors — never obj.<relation>.all(),
    # which re-clones a QuerySet per call even on a prefetch hit and, once the
    # rows are parked, would miss the cache entirely. checklist_total and
    # checklist_done read the same parked list.

    def get_last_moved_at(self, obj) -> datetime.datetime | None:
        # Index the prefetched list, not .first() — .first() bypasses the
        # prefetch and issues ORDER BY + LIMIT 1 for every card.
        # Return type is annotated (#1108): a never-moved card returns None,
        # and without the hint drf-spectacular defaulted this to a
        # non-nullable "string", producing a schema that a strict client
        # (e.g. a generated TS type) would reject on every unmoved card.
        return _last_moved_at(obj)

    def get_last_move_is_creation(self, obj) -> bool:
        return _last_move_is_creation(obj)

    def get_column_entered_at(self, obj) -> datetime.datetime | None:
        # Nullable on purpose (#459), see _annotate_column_entered_at. The hint
        # keeps the schema nullable, as on get_last_moved_at (#1108).
        return _column_entered_at(obj)

    def get_attachment_count(self, obj) -> int:
        # Annotated by _card_queryset() (#2890), so no query.
        return _attachment_count(obj)

    def get_reference_count(self, obj) -> int:
        return _reference_count(obj)

    def get_blocker_count(self, obj) -> int:
        return _blocker_count(obj)

    def get_is_blocked(self, obj) -> bool:
        return _is_blocked(obj)

    def get_entry_override_at(self, obj) -> datetime.datetime | None:
        return _entry_override(obj)[0]

    def get_entry_override_reason(self, obj) -> str:
        return _entry_override(obj)[1]

    def get_checklist_total(self, obj) -> int:
        return len(_card_checklist_items(obj))

    def get_checklist_done(self, obj) -> int:
        return sum(1 for item in _card_checklist_items(obj) if item.is_checked)

    def to_representation(self, instance):
        # Four method fields read the checklist rows (total, done, and the two
        # #445 face fields). A card from _card_queryset has them parked; one
        # serialized straight after a create or update does not, and each
        # accessor call would issue its own query. Park one fetch for this
        # render only, then drop it so a later write on the same instance is
        # never served a stale list.
        park = getattr(instance, _PARKED_CHECKLIST_ITEMS, None) is None and instance.pk is not None
        if park:
            setattr(instance, _PARKED_CHECKLIST_ITEMS, list(instance.checklist_items.all()))
        try:
            return super().to_representation(instance)
        finally:
            if park:
                instance.__dict__.pop(_PARKED_CHECKLIST_ITEMS, None)

    def get_checklist_open_due_dates(self, obj) -> list[str]:
        return _checklist_open_due_dates(obj)

    def get_checklist_open_assignee_ids(self, obj) -> list[int]:
        return _checklist_open_assignee_ids(obj)

    def get_is_stale(self, obj) -> bool:
        # Planned children (#2371) are handled inside _row_is_stale, never from
        # the viewer-named planned context, so every endpoint reports the same
        # value (Rule 10). The board payload passes a StaleRule built once
        # (#2913); a single-card re-fetch after a move or archive uses the
        # card's own column (obj.board and obj.column are select_related).
        return _row_is_stale(obj, self.context.get(STALE_RULE_CONTEXT_KEY))


class CardAttachmentSerializer(serializers.ModelSerializer):
    # allow_null=True (#1192): uploaded_by is a SET_NULL FK with null=True — an
    # attachment whose uploader has since been deleted serializes with
    # `uploaded_by: null`. Same declared-nested-field gap as CardCommentSerializer.author.
    # Schema-only: read_only, so nothing about request validation changes.
    uploaded_by = BoardUserSerializer(read_only=True, allow_null=True)
    url = serializers.SerializerMethodField()

    class Meta:
        model = CardAttachment
        # title, description, pinned_at and source: additive since 1.3 (#2890).
        fields = [
            "id", "filename", "size", "url", "uploaded_by", "uploaded_at",
            "title", "description", "pinned_at", "source",
        ]
        read_only_fields = fields

    def get_url(self, obj) -> str:
        request = self.context.get("request")
        if request:
            return request.build_absolute_uri(obj.file.url)
        return obj.file.url


class CardItemPatchSerializer(serializers.Serializer):
    """Body of ``PATCH`` on a card's link or file (#2890). Every key optional.

    ``pinned`` is a boolean the server turns into ``pinned_at`` (now, or
    null), so a client cannot backdate a pin to jump the order. ``url`` is
    accepted for links only; the view refuses it on a file.
    """

    # Blank is how a file's title is cleared; ``reference_detail`` refuses it for a link.
    title = serializers.CharField(max_length=200, required=False, allow_blank=True)
    description = serializers.CharField(max_length=500, required=False, allow_blank=True)
    pinned = serializers.BooleanField(required=False)
    url = serializers.CharField(max_length=2048, required=False, validators=[validate_external_ref_url])


class CardAttachmentUploadMetaSerializer(serializers.Serializer):
    """Optional multipart fields of an attachment upload (#2890)."""

    title = serializers.CharField(max_length=200, required=False, allow_blank=True)
    description = serializers.CharField(max_length=500, required=False, allow_blank=True)
    source = serializers.ChoiceField(choices=CardAttachment.Source.choices, required=False)


class CardReferenceSerializer(serializers.ModelSerializer):
    """A link on a card (#2890). Stable in 1.x; the API key is ``references``.

    ``title`` is required (the client sends the domain when the user leaves it
    empty). ``pinned`` is write-only, as on ``CardItemPatchSerializer``;
    ``pinned_at`` is what reads carry. ``position`` is server-assigned.
    """

    created_by = BoardUserSerializer(read_only=True, allow_null=True)
    url = serializers.CharField(max_length=2048, validators=[validate_external_ref_url])
    title = serializers.CharField(max_length=200)
    description = serializers.CharField(max_length=500, required=False, allow_blank=True, default="")
    pinned = serializers.BooleanField(write_only=True, required=False, default=False)

    class Meta:
        model = CardReference
        fields = [
            "id", "url", "title", "description", "pinned", "pinned_at", "position",
            "created_by", "created_at", "updated_at",
        ]
        read_only_fields = ["id", "pinned_at", "position", "created_by", "created_at", "updated_at"]


# The ``expand`` query parameter that ``_expand_requested`` reads by hand, for
# the ``@extend_schema`` of every operation whose response carries a
# ``BoardSerializer`` (#2031). No filter backend or paginator publishes a
# hand-parsed parameter, so without this the schema omits it and generated
# clients cannot request ``group_detail``. It stays a plain string, not an enum:
# the value is a comma-separated list and unknown entries are ignored.
EXPAND_QUERY_PARAMETER = OpenApiParameter(
    name="expand",
    type=OpenApiTypes.STR,
    location=OpenApiParameter.QUERY,
    required=False,
    description=(
        "Comma-separated list of related objects to expand. `group` populates "
        "`group_detail` with the board's group and its ancestors; without it "
        "`group_detail` is `null`. Unknown values are ignored."
    ),
)


def _expand_requested(context, name):
    """Return True when the caller passed ``?expand=<name>`` (or a CSV containing it).

    Gates nested object expansion on serializers that would otherwise return only
    a foreign-key id. Keeping existing flat fields unchanged preserves the 1.0
    contract; the nested payload is additive. See #817.

    Internal callers (viewsets rendering a pre-bulked payload for their own UI)
    can inject ``_force_expand`` as a set in context to opt-in without polluting
    the public ``expand`` query-param API (#845).
    """
    if context:
        force = context.get("_force_expand")
        if force and name in force:
            return True
    request = context.get("request") if context else None
    if request is None:
        return False
    raw = request.query_params.get("expand", "")
    if not raw:
        return False
    return name in {p.strip() for p in raw.split(",") if p.strip()}


# Cap on the raw length of a submitted `allowed_priorities` list, checked
# before any iteration (#1169 — the same hardening applied to the twin
# GroupSerializer.validate_allowed_priorities in groups/serializers.py, since
# this field is independently reachable and writable via PATCH/PUT
# /api/v1/boards/{id}/, not just via a group's board-defaults copy). No
# legitimate client sends anywhere near this many entries; 100 is a fixed
# ceiling rather than a multiple of the valid-slug count, so it doesn't shift
# if a priority is ever added.
#
# The value itself lives in ``visiban.utils`` (#1186) — shared with
# GroupSerializer's identical cap, which independently duplicated this same
# constant after #1169 with nothing keeping the two in sync. Kept as a
# module-level name here (rather than referencing visiban.utils inline below)
# so it stays grep-able and matches the existing local-name convention.
_MAX_ALLOWED_PRIORITIES_LENGTH = MAX_ALLOWED_PRIORITIES_LENGTH


@extend_schema_field({
    "type": "array",
    "items": {"type": "string", "enum": [p[0] for p in Card.Priority.choices]},
})
class AllowedPrioritiesField(serializers.JSONField):
    """``allowed_priorities`` on :class:`BoardSerializer`.

    Schema-only subclass, deliberately *not* a ``ListField(child=ChoiceField)``.
    ``Board.allowed_priorities`` is a ``JSONField``, which drf-spectacular
    describes with no ``type`` at all — so a client generated from the schema
    gets ``unknown``/``any`` for a field the 1.0 contract says is a list of
    priority slugs (#1079). Declaring the real shape here fixes the schema
    without touching validation: swapping in a ``ListField`` would move the
    "invalid priority" rejection from :meth:`BoardSerializer.validate_allowed_priorities`
    into DRF's own field machinery, changing the 400 body's error shape for
    existing API callers — which the backward-compatibility rules don't allow.
    Same schema-only pattern as :class:`CustomFieldValuesField` above.
    """


# One message for an unknown group id and for a group the caller may not place
# a board in (BoardSerializer.validate_group), so the two are indistinguishable.
_BOARD_GROUP_NOT_ALLOWED_MSG = "Unknown group, or you are not an admin of it."
# #2208: one body for an unknown board, one the caller cannot open, one they
# are not ADMIN of, and one that does not qualify, so the write is not an
# oracle for boards outside the caller's reach.
DEFAULT_CHILD_BOARD_NOT_ALLOWED_MSG = (
    "Unknown board, or not a board you administer that can take child cards."
)
DEFAULT_CHILD_BOARD_FLAG_OFF_MSG = (
    "Turn on \"Cards on this board can have children\" before choosing where new child cards go."
)


def _group_name_for_board(board) -> str | None:
    """Shared by BoardSerializer.get_group_name and BoardFullSerializer.get_group_name.

    Both expose the board's group name via a SerializerMethodField rather than
    a dotted-source ``CharField(source="group.name", default=None)`` — see the
    comment on BoardSerializer.group_name for why the dotted-source form
    silently drops the field from PATCH responses (#1166). BoardFullSerializer
    still used the dotted-source form until #1189, even though it is currently
    only ever bound read-only (see BoardFullSerializer.group_name) — this
    keeps both call sites correct without duplicating the traversal logic.

    ``board.group_id`` reads the already-loaded FK column (no query); when it
    is set, ``board.group`` resolves from the ``select_related("group", ...)``
    every caller of these serializers already loads (BoardViewSet.get_queryset
    and get_board_for_user), so this never issues an extra query.
    """
    return board.group.name if board.group_id else None


# allowed_priorities is deprecated (#1429): kept for API compatibility (1.0
# contract forbids removing a serializer field), flagged in the schema. Nothing
# reads it; card writes accept any priority.
def _board_health_start(board):
    """Where a board's health walk starts (#1133): its group, loaded or not.

    Shared by BoardSerializer and BoardFullSerializer. Every board queryset
    that feeds them select_related's ``group``, so the group row is normally
    already loaded; see ``groups.health.build_health_map``.
    """
    group_field = Board._meta.get_field("group")
    return (board.group if board.group_id and group_field.is_cached(board) else None, board.group_id)


# Shared by BoardSerializer (writable) and BoardFullSerializer (read-only).
DEFAULT_PRESET_HELP = (
    "Id of the board preset members see by default (#1146): `classic` (the board's "
    "own density and no overlay; it names no separate look, the redesigned board "
    "is the only board) or `default`, or null for no board "
    "default. A member's own preset choice and a `?preset=` link take precedence. "
    "Presets are defined by the client in 1.3; this field stores only the id."
)


SWIMLANE_ROLLUP_FIELD_HELP = (
    "Id of the board's card number field whose values each swimlane band sums "
    "over the lane's cards not in a done column (#2275), or null for no rollup. "
    "Must be a number field on this board. A field later retyped away from "
    "number keeps its id here; clients hide the rollup until it is a number "
    "field again. Deleting the field sets this to null."
)


CLASS_OF_SERVICE_FIELD_HELP = (
    "Id of the board's dropdown card field whose choices are its classes of "
    "service (#1103), or null for none. Each column can then limit its cards of "
    "a class (class_wip_limits). A card's class is its value for this field in "
    "custom_field_values; priority is separate. Changing this setting makes the "
    "limits written for the previous field inactive, and changing it back "
    "restores them. Deleting the field sets this to null."
)


class _BoardRollupFieldRelatedField(serializers.PrimaryKeyRelatedField):
    """Board-scoped lookup for ``Board.swimlane_rollup_field`` (#2275).

    The queryset is this board's own definitions, so an id from another board
    fails exactly like an id that does not exist (same message, same 400): the
    field is no way to learn whether some other board's definition id exists.
    On create there is no board yet, hence no definitions, so any id fails.
    """

    default_error_messages = {
        **serializers.PrimaryKeyRelatedField.default_error_messages,
        "not_an_id": "swimlane_rollup_field must be a field id or null.",
    }

    def run_validation(self, data=serializers.empty):
        # DRF turns "" into None for relational fields, and the pk lookup
        # coerces True and 1.5 to pk 1; none of those is a spelling of an id
        # or of "none" here (null is). Only an integer or a digit string is.
        if data is not serializers.empty and data is not None and not (
            (isinstance(data, int) and not isinstance(data, bool))
            or (isinstance(data, str) and data.isdigit())
        ):
            self.fail("not_an_id")
        return super().run_validation(data)

    def get_queryset(self):
        board = getattr(self.root, "instance", None)
        if not isinstance(board, Board):
            return CustomFieldDefinition.objects.none()
        return CustomFieldDefinition.objects.filter(board=board)


class _BoardClassFieldRelatedField(_BoardRollupFieldRelatedField):
    """The same board-scoped lookup for ``Board.class_of_service_field`` (#1103)."""

    default_error_messages = {
        **_BoardRollupFieldRelatedField.default_error_messages,
        "not_an_id": "class_of_service_field must be a field id or null.",
    }


_PARENT_NAME_MAX = 24


def _clean_parent_name(value):
    """Strip; refuse control, format/bidi and surrogate characters; cap at 24 (#2212).

    The name is shown in other users' UIs (the child-side row, the picker), so
    a bidi override or zero-width character that could disguise it is refused
    rather than stripped silently. Empty stores "" (the UI says "Parent").
    """
    import unicodedata

    value = (value or "").strip()
    if any(unicodedata.category(ch) in ("Cc", "Cf", "Cs") for ch in value):
        raise serializers.ValidationError("Use letters, numbers, spaces and punctuation only.")
    if len(value) > _PARENT_NAME_MAX:
        raise serializers.ValidationError(f"Use {_PARENT_NAME_MAX} characters or fewer.")
    return value


STAGE_COUNTS_HELP = (
    "Live cards per stage (column) of this board, in board order, for the home stage bar "
    "(#2483, since 1.3). One entry per column, including columns with no cards, so the first "
    "and last entries name the board's ends. A stage is a column: cards in a column's "
    "sub-columns count toward that column. Archived cards are left out, so the counts sum "
    "to card_count. Columns have no archived state, so every column is listed. `wip_limit` "
    "(#471) is the column's own limit; null and 0 both mean no limit."
)

LAST_ACTIVITY_HELP = (
    "When this board last changed (#471, since 1.3): the later of `updated_at`, which covers the "
    "board's own settings only, and the newest edit of a card that is not archived. A snapshot "
    "taken when the response or frame is built. Treat null like a missing field: use `updated_at`."
)


class BoardStageCountSerializer(serializers.Serializer):
    """One stage of ``BoardSerializer.stage_counts`` (#2483)."""

    uid = serializers.CharField(read_only=True)
    name = serializers.CharField(read_only=True)
    color = serializers.CharField(read_only=True)
    card_count = serializers.IntegerField(read_only=True, min_value=0)
    wip_limit = serializers.IntegerField(read_only=True, allow_null=True)


def stage_counts_for_boards(board_ids):
    """``{board_id: [stage, ...]}`` for every board in ``board_ids``, in ONE query (#2483).

    A stage is a ``Column``: sub-columns (#1102) are not Column rows and a
    card's ``column`` still points at its stage, so they need no handling. One
    aggregate over ``columns LEFT JOIN cards`` (a single multi-valued join, so
    nothing multiplies, unlike #1723): live cards only, so each board's sum
    equals its ``card_count`` annotation. Every card on a board is visible to
    every viewer who can list the board (there is no per-viewer card filter),
    so the counts are the same for all of them and safe in a broadcast payload
    that goes to the board's members. A board with no columns maps to [].
    """
    ids = list(dict.fromkeys(board_ids))
    out = {pk: [] for pk in ids}
    if not ids:
        return out
    rows = (
        Column.objects.filter(board_id__in=ids)
        .order_by("board_id", "position", "id")
        .values("board_id", "uid", "name", "color", "wip_limit")
        .annotate(card_count=Count("cards", filter=Q(cards__archived_at__isnull=True)))
    )
    for row in rows:
        board_id = row.pop("board_id")
        out[board_id].append(row)
    return out


class BoardListSerializer(HealthStatusListSerializer):
    """Board lists: one health map (#1133) and one stage-count query (#2483) per list."""

    def to_representation(self, data):
        items = list(data.all() if isinstance(data, Manager) else data)
        self.child.prime_stage_counts(items)
        return super().to_representation(items)


CARD_SECTIONS_DIMENSIONS_LOCKED_MSG = (
    "Checks cannot be turned off while an entry requirement on this board needs a "
    "check to be done. Change the entry requirements in Rules & limits first."
)

CARD_SECTIONS_DIMENSIONS_TRACKS_LOCKED_MSG = (
    "Checks cannot be turned off while a column on this board shows a check. "
    "Remove it in Column settings first."
)


class CardSectionsSchemaSerializer(serializers.Serializer):
    """OpenAPI shape of ``Board.card_sections`` (#2891): eight fixed boolean keys.

    Schema only; reads and writes go through ``CardSectionsField``, which
    rejects unknown keys and non-boolean values and lets a PATCH send any
    subset (the board update merges it over the stored map, under the lock).
    """

    priority = serializers.BooleanField(required=False)
    due_date = serializers.BooleanField(required=False)
    weight = serializers.BooleanField(required=False)
    checklist = serializers.BooleanField(required=False)
    child_cards = serializers.BooleanField(required=False)
    relations = serializers.BooleanField(required=False)
    pull_requests = serializers.BooleanField(required=False)
    dimensions = serializers.BooleanField(required=False)


@extend_schema_field(CardSectionsSchemaSerializer)
class CardSectionsField(serializers.Field):
    """``Board.card_sections`` (#2891). Display-only card section switches.

    Bound with ``source="*"``: it reads the whole board, because ``child_cards``
    is not stored but mirrors ``cards_can_have_children`` (owner ruling
    2026-12-05). Reads always render all eight keys; a key missing from the
    stored object reads as on (``board_card_sections``). Writes accept a
    partial object of known keys with JSON boolean values only
    (``card_sections_error``); ``BoardSerializer`` checks and drops
    ``child_cards``, which needs the effective setting.
    """

    default_error_messages = {"invalid": "card_sections {reason}"}

    def __init__(self, **kwargs):
        kwargs["source"] = "*"
        super().__init__(**kwargs)

    def to_representation(self, value):
        return board_card_sections(value)

    def to_internal_value(self, data):
        reason = card_sections_error(data)
        if reason:
            self.fail("invalid", reason=reason)
        # source="*" merges this dict into validated_data.
        return {"card_sections": dict(data)}


def _example_card_uids_field():
    """``example_card_uids`` as every board payload carries it (#970), read-only."""
    return serializers.ListField(
        child=serializers.CharField(), read_only=True, allow_null=True, help_text=(
            "Uids of the example cards the board was created with (since 1.3, #970), or null when "
            "it has none or they were cleared. A listed card may since have been archived or deleted."
        ),
    )


@extend_schema_serializer(deprecate_fields=["allowed_priorities"])
class BoardSerializer(AutoHealthBoardFieldsMixin, HealthStatusFieldsMixin, serializers.ModelSerializer):
    owner = BoardUserSerializer(read_only=True)
    member_count = serializers.SerializerMethodField()
    card_count = serializers.SerializerMethodField()
    # Additive companion to card_count (#1289). card_count stays active-only
    # (#693), but Card.board is on_delete=CASCADE, so deleting a board also
    # destroys its archived cards. The delete confirmations need this count to
    # require typed-name confirmation for a board that holds only archived
    # cards, and to tell the user those cards go too.
    archived_card_count = serializers.SerializerMethodField()
    # A SerializerMethodField, not `CharField(source="group.name", default=None)`:
    # DRF's Field.get_default() unconditionally raises SkipField() whenever the
    # root serializer is bound with partial=True (see fields.py), regardless of
    # whether a `default` was set. A dotted source through a nullable `group` FK
    # falls back to get_default() to resolve the None traversal, so on every
    # PATCH (partial update) the field silently vanished from the response
    # instead of serializing as null (#1166). SerializerMethodField calls the
    # method directly and never consults get_default(), so it is immune to it.
    group_name = serializers.SerializerMethodField(allow_null=True)
    group_detail = serializers.SerializerMethodField()
    is_starred = serializers.SerializerMethodField()
    # #2891: additive, optional. Display-only card section switches; a PATCH
    # may send any subset, merged over the stored map in ``update``.
    card_sections = CardSectionsField(required=False, help_text=(
        "Which card sections this board shows (since 1.3, #2891). Display only: "
        "off hides the section and never deletes, refuses or rewrites a card value. "
        "A PATCH may send any subset of the keys; the rest keep their stored values."
    ))
    # #2483: additive, read-only. Lists prime one query for the whole page
    # (BoardListSerializer); see get_stage_counts.
    stage_counts = serializers.SerializerMethodField(help_text=STAGE_COUNTS_HELP)
    # #471: additive, read-only. `updated_at` keeps its meaning (the board row).
    last_activity_at = serializers.SerializerMethodField(help_text=LAST_ACTIVITY_HELP)
    # Not the model help_text (#1077): that one describes the intent, and the
    # schema has to describe what the server does — which is nothing yet.
    allowed_priorities = AllowedPrioritiesField(
        required=False,
        help_text=field_enforcement.BOARD_ALLOWED_PRIORITIES,
    )
    # Write-only and not a Board model field — it exists only to be validated
    # here and read back off `serializer.validated_data["template"]` by the
    # view (BoardViewSet.perform_create / GroupViewSet.boards()) to pick the
    # BoardTemplate row to apply at creation. Never appears in a response, so
    # this does not change the read shape of any Board endpoint (#1115).
    template = serializers.CharField(write_only=True, required=False, allow_blank=True, allow_null=True, max_length=100)
    # #970: like ``template``, write-only, creation-only and not a model field.
    # Off unless asked for, so an API client never finds cards it did not make.
    example_cards = serializers.BooleanField(write_only=True, required=False, default=False, help_text=(
        "Create only (since 1.3, #970): add up to three example cards to the new board, and a "
        "\"General\" swimlane for them when none is named. Ignored on an update."
    ))
    example_card_uids = _example_card_uids_field()
    # #843, #1725: whitelist only the board-relative role hierarchy, from the
    # model's own choices. ``site_admin`` is rejected because it is a
    # cross-cutting identity, not a board-level threshold; ``owner`` always
    # bypasses the threshold, so as a setting value it would be meaningless.
    # Declared explicitly (rather than left to the model-derived field) so a
    # value outside the set keeps its "must be one of" message. Status code and
    # error key are unchanged for every rejected value; the message text
    # differs for a blank value and for a string over 20 characters, which now
    # also get the "must be one of" text.
    export_min_role = serializers.ChoiceField(
        choices=Board.ExportMinRole.choices,
        required=False,
        help_text=Board._meta.get_field("export_min_role").help_text,
        error_messages={
            "invalid_choice": (
                "export_min_role must be one of: " + str(sorted(Board.ExportMinRole.values)) + "."
            ),
        },
    )
    # #1146: declared explicitly so the "must be one of" message names the
    # accepted ids, and so `""` is a 400 rather than a second spelling of
    # "no default" (null is the only one). Writable by board admins only, like
    # every board field (BoardViewSet.perform_update).
    default_preset = serializers.ChoiceField(
        choices=BoardPresetId.choices,
        allow_null=True,
        required=False,
        help_text=DEFAULT_PRESET_HELP,
        error_messages={
            "invalid_choice": (
                "default_preset must be one of: " + str(sorted(BoardPresetId.values)) + ", or null."
            ),
        },
    )
    # #2275: writable by board admins only, like every board field
    # (BoardViewSet.perform_update). Board-scoped lookup, then the type rule
    # in validate_swimlane_rollup_field.
    swimlane_rollup_field = _BoardRollupFieldRelatedField(
        allow_null=True, required=False, help_text=SWIMLANE_ROLLUP_FIELD_HELP,
    )
    # #1103: the same gate and lookup; the type rule is validate_class_of_service_field.
    class_of_service_field = _BoardClassFieldRelatedField(
        allow_null=True, required=False, help_text=CLASS_OF_SERVICE_FIELD_HELP,
    )

    # #2208 part 2: where Add child creates a new child card. ID only, never a
    # nested name: board.updated carries this payload to every member of
    # this board, who may be unable to open the target. Writable by board
    # admins (perform_update) who are also ADMIN on the target; see
    # validate_default_child_board.
    default_child_board = serializers.PrimaryKeyRelatedField(
        queryset=Board.objects.all(), allow_null=True, required=False,
        help_text=(
            "Id of the board where Add child on this board's cards creates the new "
            "child, or null to ask each time (#2208, since 1.3). Setting it needs "
            "admin on both boards; the target must be a board whose cards cannot "
            "have children, that has a swimlane, and whose first column allows card creation. Clearing "
            "it needs admin on this board only."
        ),
        error_messages={
            "does_not_exist": DEFAULT_CHILD_BOARD_NOT_ALLOWED_MSG,
            "incorrect_type": DEFAULT_CHILD_BOARD_NOT_ALLOWED_MSG,
        },
    )

    class Meta:
        model = Board
        fields = ["id", "uid", "name", "description", "owner", "group", "group_name", "group_detail", "member_count", "card_count", "archived_card_count", "stage_counts", "staleness_threshold_days", "stale_warning_pct", "allowed_priorities", "enforce_wip_limits", "enforce_wip_hard", "enforce_weight_limits", "allow_assignee_override", "export_min_role", "card_density", "show_wip_at_limit", "always_show_column_rules", "show_row_chip_field_names", "lane_details_cap", "per_swimlane_field_order", "created_at", "updated_at", "last_activity_at", "is_starred", "template", "health_status", "effective_health_status", "health_status_source", *HEALTH_HISTORY_FIELDS, "default_preset", *HEALTH_REVIEW_FIELDS, *AUTO_HEALTH_BOARD_FIELDS, "swimlane_rollup_field", "commitment_column_uid", "time_zone", "cards_can_have_children", "default_child_board", "parent_name_singular", "parent_name_plural", "card_sections", "weight_limits_suspended", "class_of_service_field", "example_cards", "example_card_uids"]
        read_only_fields = ["uid", "created_at", "updated_at", "weight_limits_suspended"]
        # Resolves every row's effective health from one ancestor map (#1133)
        # and every row's stage counts from one query (#2483).
        list_serializer_class = BoardListSerializer
        # `group` keeps its auto-generated field (same schema type, nullable,
        # optional); only the unknown-id message is replaced, so that an
        # unknown id and a group the caller may not use answer with the same
        # body — see validate_group.
        extra_kwargs = {
            # #3022/#3061: the board default's own message for 0 (no "Never goes stale" advice: only a column has that control), not DRF's.
            "staleness_threshold_days": {"error_messages": {"min_value": _STALENESS_MSG_ZERO_BOARD}},
            **_BOARD_ENFORCEMENT_EXTRA_KWARGS,
            "group": {"error_messages": {"does_not_exist": _BOARD_GROUP_NOT_ALLOWED_MSG}},
        }

    def validate_commitment_column_uid(self, value):
        """A column of this board that is not done, or null (#2050).

        Cycle time and WIP age start there (flow-metric ADR, dated #2050 note).
        A done column is refused: entering one is a completion, never a start.
        The stored value is accepted unchanged even if that column has since
        been marked done or deleted (it then reads as unset), so a PUT of the
        GET body does not 400 on a field it does not change. A board being
        created has no columns yet, so only null is accepted there.
        """
        if not value:
            return None
        if self.instance is not None and value == self.instance.commitment_column_uid:
            return value
        if self.instance is None or not Column.objects.filter(
            board=self.instance, uid=value, is_done=False,
        ).exists():
            raise serializers.ValidationError(
                "commitment_column_uid must be the uid of a column on this board that is not a done column, or null."
            )
        return value

    def validate_time_zone(self, value):
        """An IANA zone name from the tz database, or null (#2051).

        Membership in ``available_timezones()`` rather than a bare
        ``ZoneInfo(value)``: the set holds only real zone keys, so it refuses
        ``localtime``, ``posixrules``, a directory such as ``America``, a path,
        and a case variant that a case-insensitive filesystem would otherwise
        resolve (``europe/london`` on a macOS dev box, a 500 on Linux later).
        Empty or null means UTC, the ADR's rule, and is stored as null. The
        name is stored as sent, so ``UTC`` stays ``UTC``: it buckets exactly
        as null does.
        """
        if not value:
            return None
        if value not in _available_time_zones():
            raise serializers.ValidationError(
                "time_zone must be an IANA time zone name such as America/Los_Angeles, or null for UTC."
            )
        return value

    def validate_swimlane_rollup_field(self, value, stored_id=None):
        """Only a number field can be summed (#2275).

        The board scoping already happened in the field's queryset, so the
        definition here is this board's and naming its type leaks nothing.

        The currently stored id is accepted unchanged even when the field was
        retyped away from number (allowed while it has no values; the id is
        deliberately kept): otherwise a PUT of the GET body, or a PATCH echoing
        the id, would 400 on a field the request does not change. Same
        echo-back rule as ``group``. A different non-number id still 400s.
        """
        if stored_id is None:
            stored_id = getattr(self.instance, "swimlane_rollup_field_id", None)
        if value is not None and value.pk == stored_id:
            return value
        if value is not None and value.field_type != CustomFieldDefinition.FieldType.NUMBER:
            raise serializers.ValidationError(
                "swimlane_rollup_field must be a number field."
            )
        return value

    def validate_class_of_service_field(self, value, stored_id=None):
        """Only a dropdown gives a card exactly one class (#1103).

        The stored id is accepted unchanged after a retype, as for
        ``swimlane_rollup_field`` above and for the same reason.
        """
        if stored_id is None:
            stored_id = getattr(self.instance, "class_of_service_field_id", None)
        if value is not None and value.pk != stored_id and (
            value.field_type != CustomFieldDefinition.FieldType.DROPDOWN
        ):
            raise serializers.ValidationError("class_of_service_field must be a dropdown field.")
        return value

    def validate_group(self, value):
        """Restrict placing a board in a group to admins of that group (#1655).

        ``group`` is a documented writable field on ``POST /boards/`` and
        ``PATCH``/``PUT /boards/{id}/``, so it stays writable for backward
        compatibility, but it must not be a way around the rule enforced by
        ``POST /groups/{id}/boards/``: a board placed in a group is visible to
        that group's members and administered by its admins, so only an admin
        of the target group (or of an ancestor, or an all-content site admin)
        may put it there. ``_require_group_admin`` is reused so the two paths
        cannot drift.

        * ``None`` on create means a personal board. On update it detaches the
          board, which needs admin standing on the group being left (or an
          ancestor, or all-content access), the same as ``move-group``: board
          admin alone (checked in ``BoardViewSet.perform_update``) is not
          enough. Moving to a different group needs that standing on the
          group left as well as on the target. A board that leaves a subgroup
          needs admin on a group that stays above it, or on the top-level
          group when none does (``groups.models.user_may_end_group_access``).
        * Re-sending the board's current group on update is accepted as a
          no-op, so a client that round-trips the representation it read
          (PUT, or PATCH echoing ``group``) keeps working.
        * Without a request there is no caller to authorize, so the change is
          refused rather than silently allowed.
        """
        current_group_id = self.instance.group_id if self.instance is not None else None
        self._check_group_change(value, current_group_id)
        return value

    def _check_group_change(self, value, current_group_id, reread=False):
        """Raise the uniform group error unless the caller may move to ``value``.

        Shared by validate_group (against the instance the serializer was bound
        to) and recheck_group_under_lock (against the row re-read under the
        board lock), so both apply exactly the same rule and message.
        """
        if value is not None and value.pk == current_group_id:
            return
        request = self.context.get("request")
        user = getattr(request, "user", None)
        if reread:
            # The caller's account as stored now, like the group below (Rule 35);
            # None (gone or inactive) is refused by both checks.
            user = User.objects.filter(pk=getattr(user, "pk", None), is_active=True).first()
        if value is not None:
            # The target is judged FIRST, with the uniform 400. Were the leave
            # check (a 403) first, a caller without leave standing would get
            # 403 for an existing group it cannot administer but 400 for an
            # unknown id, which reveals which group ids exist.
            if reread:
                # ``value`` was loaded before the write transaction and carries
                # the parent chain of that moment; judge the stored group.
                value = type(value).objects.filter(pk=value.pk).first() or value
            # code="does_not_exist" matches the error DRF raises for an unknown
            # id, so the error detail is identical down to its code.
            if user is None or not user.is_authenticated:
                raise serializers.ValidationError(_BOARD_GROUP_NOT_ALLOWED_MSG, code="does_not_exist")
            from rest_framework.exceptions import PermissionDenied
            from groups.views import _require_group_admin
            try:
                _require_group_admin(user, value)
            except PermissionDenied:
                # Same message as an unknown id (Meta.extra_kwargs above), so
                # the response does not reveal whether the group exists.
                raise serializers.ValidationError(_BOARD_GROUP_NOT_ALLOWED_MSG, code="does_not_exist")
        if current_group_id is not None:
            # The board is leaving the group it is in (to null or another
            # group): admin standing on that group, read again, fail closed.
            # PermissionDenied (403), not the uniform 400: the caller can see
            # the board and its group already. Raised through to the view.
            from groups.views import require_group_admin_to_leave
            require_group_admin_to_leave(user, current_group_id, value.pk if value is not None else None)

    def validate_parent_name_singular(self, value):
        """What a parent card on this board is called (#2212)."""
        return _clean_parent_name(value)

    def validate_parent_name_plural(self, value):
        """The plural of ``parent_name_singular`` (#2212); falls back on its own."""
        return _clean_parent_name(value)

    def validate_default_child_board(self, value):
        """Accept a clear, an echo, or a target the caller administers (#2208).

        * ``None`` clears it: ADMIN on this board only, which
          ``BoardViewSet.perform_update`` already enforces.
        * Re-sending the current value is a no-op, so a round-tripped
          representation keeps working (as ``validate_group``).
        * Otherwise the caller needs ADMIN on the target too (the dual check
          board moves use), and the target must qualify
          (``card_links.board_qualifies_as_child``). Every refusal is the same
          body. Without an authenticated request there is no caller to
          authorize, so it is refused (#1075). On create it is refused: the
          board's flag and its admin are only settled once it exists.
        """
        if value is None:
            return value
        if self.instance is not None and value.pk == self.instance.default_child_board_id:
            return value
        self._check_default_child_board(value)
        return value

    def _check_default_child_board(self, value):
        from .services.card_links import board_qualifies_as_child

        refuse = serializers.ValidationError(DEFAULT_CHILD_BOARD_NOT_ALLOWED_MSG, code="does_not_exist")
        request = self.context.get("request")
        user = getattr(request, "user", None)
        if user is None or not user.is_authenticated or self.instance is None:
            raise refuse
        if value.pk == self.instance.pk:
            raise refuse
        target = (
            Board.objects.select_related(GROUP_ANCESTOR_SELECT_RELATED).filter(pk=value.pk).first()
        )
        if target is None:
            raise refuse
        role = get_board_roles(user, [target])[target.pk]
        if role not in (BoardMembership.Role.ADMIN, SITE_ADMIN) or not board_qualifies_as_child(target):
            raise refuse

    def recheck_default_child_board_under_lock(self, board):
        """Re-apply the default-child-board rule against the locked rows (#2208).

        Call after both boards are locked and ``board`` refreshed, before
        ``save()``. A write that turns the flag off also clears the default in
        the same write (a child tier has no child board). A non-null value
        needs the flag on as it will be stored, and, unless it is an echo of
        the stored value, the target re-judged as stored now: a flag turned on
        or an admin role lost while this request waited is the same 400.
        """
        flag = self.validated_data.get("cards_can_have_children", board.cards_can_have_children)
        if "default_child_board" not in self.validated_data:
            if not flag and board.default_child_board_id is not None:
                self.validated_data["default_child_board"] = None
            return
        value = self.validated_data["default_child_board"]
        if value is None:
            return
        if value.pk == board.default_child_board_id:
            # An echo of the stored value is accepted even as the flag turns
            # off: a child tier has no child board, so the write clears it.
            if not flag:
                self.validated_data["default_child_board"] = None
            return
        if not flag:
            raise serializers.ValidationError({"default_child_board": [DEFAULT_CHILD_BOARD_FLAG_OFF_MSG]})
        try:
            self._check_default_child_board(value)
        except serializers.ValidationError as exc:
            raise serializers.ValidationError({"default_child_board": exc.detail})

    def recheck_group_under_lock(self, board):
        """Re-apply the group rule against ``board`` as re-read under its row lock.

        validate_group accepts re-sending the board's current group without a
        group-admin check, but "current" there is the snapshot the serializer
        was bound to, read before BoardViewSet.perform_update takes the lock.
        If another request changed the board's group in between, the value
        sent is no longer an echo but a move, so it must pass the same rule.
        Call after ``refresh_from_db()`` under the lock and before ``save()``.

        On create there is no board yet: pass ``None`` and the group is judged
        as a placement from no group, so the caller's standing in the target
        group is re-read inside the write transaction, as on update. The group
        itself is read again too, so a parent chain that changed since
        validation is judged as stored.
        """
        if "group" not in self.validated_data:
            return
        current_group_id = board.group_id if board is not None else None
        try:
            self._check_group_change(
                self.validated_data["group"], current_group_id, reread=True
            )
        except serializers.ValidationError as exc:
            raise serializers.ValidationError({"group": exc.detail})

    def recheck_lane_details_cap_under_lock(self, board):
        """Apply a ``lane_details_cap`` change under the board row lock (#2439).

        Materializes an unset board's tiers (its cap grown to fit, #2658, but
        never past the new cap without a 400), then refuses a cap
        below the Details count. Under the lock because a definition PATCH
        moving a field into Details takes the same board row first, so the
        count read here cannot change before ``save()``. A failure is a 400 and
        rolls the materialization (and its deferred events) back.
        """
        new_cap = self.validated_data.get("lane_details_cap")
        if new_cap is None or new_cap == board.lane_details_cap:
            return
        request = self.context.get("request")
        lane_field_tiers.recheck_lane_details_cap(
            board, new_cap, actor_id=getattr(getattr(request, "user", None), "id", None)
        )

    def recheck_rollup_field_under_lock(self, board):
        """Re-read the chosen rollup field under the board row lock (#2275).

        ``swimlane_rollup_field`` was validated before BoardViewSet.perform_update
        took the board lock. A custom field delete (or retype) committed in
        between would leave ``save()`` writing an id that no longer exists, an
        IntegrityError at COMMIT on Postgres (a 500). Every definition update
        and delete takes this board row first (``lock_board_and_row_or_404``),
        so once the caller holds it the definition cannot change under us:
        re-reading it here is exact, and a field gone or retyped meanwhile is
        the same 400 a request naming it afterward would get. Call after the
        board lock and before ``save()``.
        """
        self._recheck_field_choice(board, "swimlane_rollup_field", self.validate_swimlane_rollup_field)

    def recheck_class_field_under_lock(self, board):
        """The same re-read for ``class_of_service_field`` (#1103)."""
        self._recheck_field_choice(board, "class_of_service_field", self.validate_class_of_service_field)

    def _recheck_field_choice(self, board, name, validate):
        chosen = self.validated_data.get(name)
        if chosen is None:
            return
        fresh = CustomFieldDefinition.objects.filter(pk=chosen.pk, board=board).first()
        if fresh is None:
            message = self.fields[name].error_messages["does_not_exist"]
            raise serializers.ValidationError({name: [message.format(pk_value=chosen.pk)]})
        try:
            self.validated_data[name] = validate(fresh, stored_id=getattr(board, f"{name}_id"))
        except serializers.ValidationError as exc:
            raise serializers.ValidationError({name: exc.detail})

    @extend_schema_field(GroupBriefSerializer(allow_null=True))
    def get_group_detail(self, obj):
        # Nested expansion is opt-in via ``?expand=group`` so the default response
        # shape stays unchanged — list endpoints do not pay for a join they didn't
        # ask for. See #817.
        #
        # The key is always present; its *value* is null unless expansion was
        # requested. The ``@extend_schema_field`` above says exactly that — an
        # undecorated SerializerMethodField is described as ``string`` in the
        # schema, which is how a generated client ends up with the wrong type
        # for a nested object (#1079).
        if not _expand_requested(self.context, "group") or obj.group_id is None:
            return None
        # Forward context so nested serializers can see ``group_ancestor_map``
        # (when the viewset pre-bulked ancestors to avoid N+1) — see #845.
        return GroupBriefSerializer(obj.group, context=self.context).data

    def validate_stale_warning_pct(self, value):
        if value < 0 or value > 100:
            raise serializers.ValidationError("stale_warning_pct must be between 0 and 100.")
        return value

    def validate_card_density(self, value):
        # #961: gate the choice set at the serializer so the DB column stays a
        # plain CharField that will accept future tiers (e.g. ``relaxed``)
        # without a schema migration. Middle tier is named ``standard`` rather
        # than ``compact`` to avoid colliding with the per-user "Card layout:
        # Compact / Expanded" toolbar pref.
        allowed = {"comfortable", "standard", "dense"}
        if value not in allowed:
            raise serializers.ValidationError(
                f"card_density must be one of: {sorted(allowed)}."
            )
        return value

    def validate_allowed_priorities(self, value):
        # allowed_priorities is a bare JSONField (any JSON value is valid input
        # at the field level) — a non-list truthy value like `true` reaches here
        # and `any(v not in valid for v in value)` crashes with an unhandled 500
        # (`'bool' object is not iterable`) instead of a normal 400 (found by
        # backend-schema-fuzz). The type check must run before any emptiness
        # shortcut: a falsy non-list (`false`, `0`, `""`, `{}`) would otherwise
        # be stored and later violate the documented array schema on every read.
        if not isinstance(value, list):
            raise serializers.ValidationError(
                "allowed_priorities must be a list of priority values."
            )
        # Reject an absurdly long list before the `any(...)` scan below (#1169
        # L1) — otherwise a list of a million valid-but-repeated entries (e.g.
        # "low") pays the full O(n) scan on every write instead of being
        # rejected in O(1). Shared with GroupSerializer's identical check
        # (#1186).
        check_allowed_priorities_length(value)
        if not value:
            return value
        valid = {p[0] for p in Card.Priority.choices}
        # `not isinstance(v, str)` must short-circuit before `v not in valid`:
        # a nested list/dict item is unhashable and crashes the membership
        # test with an unhandled TypeError instead of a normal 400 (#1185).
        # Mirrors GroupSerializer.validate_allowed_priorities' per-item
        # isinstance guard for the same failure mode (#1165).
        if any(not isinstance(v, str) or v not in valid for v in value):
            raise serializers.ValidationError(
                f"Invalid priority value. Must be one of: {sorted(valid)}."
            )
        # De-duplicate, preserving first-occurrence order (backward
        # compatible — a request with duplicates validated and stored as-is
        # before this change, so it must keep returning 200; only the stored
        # list shrinks, bounding it by the number of valid priorities).
        seen = set()
        deduped = []
        for v in value:
            if v not in seen:
                seen.add(v)
                deduped.append(v)
        return deduped

    def validate(self, attrs):
        # `template` is validated at the object level (rather than a normal
        # `validate_template` field validator) so an unknown slug's error
        # body carries a top-level `code` key — `{"code": "unknown_template",
        # "detail": "..."}` — instead of this codebase's usual
        # `{"template": ["..."]}` shape nested under the field name. It is
        # raised as CodedValidationError, not ValidationError, so DRF's
        # `as_serializer_error()` does not coerce the values into single-item
        # lists: `code` is a plain string, the 1.1 shape a caller compares
        # with `body.code === "unknown_template"` (#1660). `template` is a
        # public, documented request field (docs/api/board-crud.md) and an
        # unknown slug is a distinct, machine-checkable failure mode a
        # caller needs to branch on (e.g. a stale client's saved slug vs.
        # any other 400) — not a message it should have to string-match
        # (#1115).
        #
        # `template` only selects columns at board *creation* time — it has
        # no effect on an existing board. Before this field was declared,
        # DRF silently dropped an unrecognized `template` key on PUT/PATCH
        # (unknown input keys are ignored); this serializer is also used by
        # BoardViewSet.perform_update (backend/boards/views/boards.py), so
        # without this guard a stray or mistyped `template` in an update
        # body would start rejecting an otherwise-valid update with a 400 —
        # a regression this codebase's backward-compatibility rules don't
        # allow. `self.instance` is only set on an update (see
        # UpdateModelMixin.update() / get_serializer(instance, ...)), so
        # this drops the field as a no-op rather than validating it.
        if self.instance is not None:
            attrs.pop("template", None)
            attrs.pop("example_cards", None)  # creation only, the same rule (#970)
            return attrs

        template_slug = (attrs.get("template") or "").strip()
        if template_slug:
            if not BoardTemplate.objects.filter(slug=template_slug, is_active=True).exists():
                raise CodedValidationError(
                    "unknown_template",
                    f"Unknown board template: {template_slug!r}.",
                )
            attrs["template"] = template_slug
        else:
            # Omitted, blank, or null all mean "use the default" — only an
            # explicit, non-matching slug is rejected. This keeps the 1.0
            # contract for clients that never send `template` at all.
            attrs["template"] = ""
        return attrs

    def create(self, validated_data):
        # `template` is not a Board model field (see the field's docstring
        # above) — pop it from this *local* merged copy before delegating to
        # ModelSerializer.create(), which would otherwise pass it straight
        # into Board(...) and crash. This does not affect
        # `self.validated_data`: DRF's Serializer.save() builds
        # `{**self.validated_data, **kwargs}` — a new dict — before calling
        # create(), so the view can still read
        # `serializer.validated_data["template"]` after `.save()` returns.
        validated_data.pop("template", None)
        validated_data.pop("example_cards", None)
        if "card_sections" in validated_data:
            sections = self._without_child_cards_mirror(
                validated_data["card_sections"],
                validated_data.get("cards_can_have_children", Board._meta.get_field("cards_can_have_children").default),
            )
            validated_data["card_sections"] = stored_card_sections(sections)
        return super().create(validated_data)

    @staticmethod
    def _without_child_cards_mirror(sections, effective):
        """Drop ``child_cards`` from a written map, refusing a value that differs.

        ``child_cards`` mirrors ``cards_can_have_children`` (owner ruling
        2026-12-05). ``effective`` is that setting after this request, so a
        PATCH that changes it and sends the matching mirror in one body is
        accepted, and a client can send back the map it read. Never stored and
        never audited.
        """
        if "child_cards" in sections and sections["child_cards"] != bool(effective):
            raise serializers.ValidationError({"card_sections": [CHILD_CARDS_MIRROR_MSG]})
        return {k: v for k, v in sections.items() if k != "child_cards"}

    def update(self, instance, validated_data):
        """Merge a partial ``card_sections`` over the stored map (#2891).

        ``instance`` is the row ``perform_update`` reloaded under the board
        lock, so two admins each flipping a different switch both land. Turning
        Dimensions off is refused while an entry requirement on this board needs
        a dimension to be done (#2831), or while a stage tracks a dimension
        (owner ruling 2026-12-05): without the dimension neither could be seen. The other switches are never refused (display only).
        """
        if "card_sections" in validated_data:
            sections = self._without_child_cards_mirror(
                validated_data["card_sections"],
                validated_data.get("cards_can_have_children", instance.cards_can_have_children),
            )
            current = stored_card_sections(instance.card_sections)
            merged = {**current, **sections}
            if current["dimensions"] and not merged["dimensions"]:
                if ColumnEntryRequirement.objects.filter(
                    column__board=instance, operator=ColumnEntryRequirement.Operator.SATISFIED,
                ).exists():
                    raise serializers.ValidationError({"card_sections": [CARD_SECTIONS_DIMENSIONS_LOCKED_MSG]})
                # A stage track shows a dimension per card (owner ruling
                # 2026-12-05, like the #2730 per-field toggle): with Dimensions
                # off the track would show values nobody can see or set.
                if StageTrack.objects.filter(column__board=instance).exists():
                    raise serializers.ValidationError({"card_sections": [CARD_SECTIONS_DIMENSIONS_TRACKS_LOCKED_MSG]})
            validated_data["card_sections"] = merged
        return super().update(instance, validated_data)

    def get_member_count(self, obj) -> int:
        # Use the annotation injected by BoardViewSet.get_queryset() when available
        # to avoid a subquery per board on the list endpoint.
        if hasattr(obj, "_member_count"):
            return obj._member_count
        note_fallback(self, "get_member_count")
        return obj.memberships.count()

    def get_card_count(self, obj) -> int:
        if hasattr(obj, "_card_count"):
            return obj._card_count
        note_fallback(self, "get_card_count")
        # Live cards only, matching annotate_board_counts and stage_counts, so
        # card_count == sum(stage_counts) on an unannotated render too (#2483).
        return obj.cards.filter(archived_at__isnull=True).count()

    def get_archived_card_count(self, obj) -> int:
        # Annotated alongside _card_count by every queryset that feeds this
        # serializer, so the list endpoints stay N+1-free; the fallback only
        # fires for a bare instance.
        if hasattr(obj, "_archived_card_count"):
            return obj._archived_card_count
        note_fallback(self, "get_archived_card_count")
        return obj.cards.filter(archived_at__isnull=False).count()

    @extend_schema_field(serializers.DateTimeField(allow_null=True))
    def get_last_activity_at(self, obj):
        """The later of the board row's own edit and its newest live card's.

        A card write does not touch ``Board.updated_at``, so that field alone
        calls a busy board stale. Rendered through ``DateTimeField`` so the
        value is the same string type as ``updated_at`` in a response and in a
        broadcast payload, which cannot carry a ``datetime``.
        """
        if hasattr(obj, "_last_card_updated_at"):
            newest_card = obj._last_card_updated_at
        else:
            note_fallback(self, "get_last_activity_at")
            newest_card = (
                obj.cards.filter(archived_at__isnull=True)
                .order_by("-updated_at").values_list("updated_at", flat=True).first()
            )
        latest = max((t for t in (obj.updated_at, newest_card) if t is not None), default=None)
        return None if latest is None else serializers.DateTimeField().to_representation(latest)

    def prime_stage_counts(self, items):
        """Load every listed board's stage counts in one query (BoardListSerializer)."""
        self._stage_counts_map = stage_counts_for_boards(obj.pk for obj in items)

    @extend_schema_field(BoardStageCountSerializer(many=True))
    def get_stage_counts(self, obj):
        primed = getattr(self, "_stage_counts_map", None)
        if primed is not None and obj.pk in primed:
            return primed[obj.pk]
        # A single board (retrieve, a write's response or broadcast) pays one
        # query; a list that reaches here skipped BoardListSerializer.
        note_fallback(self, "get_stage_counts")
        return stage_counts_for_boards([obj.pk])[obj.pk]

    def get_group_name(self, obj) -> str | None:
        return _group_name_for_board(obj)

    def _health_start(self, obj):
        return _board_health_start(obj)

    def get_is_starred(self, obj) -> bool:
        if hasattr(obj, "_is_starred"):
            return obj._is_starred
        # _user_favorites is prefetched by get_board_for_user() — use it when present
        # to avoid a live EXISTS query on mutation responses (share, move_group, etc.).
        if hasattr(obj, "_user_favorites"):
            return bool(obj._user_favorites)
        request = self.context.get("request")
        if not request or not request.user.is_authenticated:
            return False
        # Footgun: this live EXISTS query fires when BoardSerializer is used with a bare
        # Board.objects.get() that carries neither annotation. Always fetch boards through
        # BoardViewSet.get_queryset() or get_board_for_user() to avoid the extra query.
        note_fallback(self, "get_is_starred")
        return obj.favorites.filter(user=request.user).exists()


# Every role a row of the *effective* roster can carry: the four membership
# roles plus ``site_admin``, which exists only on synthesized rows (#1137).
EFFECTIVE_BOARD_ROLE_CHOICES = [*BoardMembership.Role.choices, ("site_admin", "Site admin")]


class EffectiveBoardMemberSerializer(serializers.Serializer):
    """Schema-only description of one ``BoardFull.members`` row (#1137).

    Never instantiated at runtime — ``BoardFullSerializer.get_members()`` builds
    the rows itself. It exists so the published OpenAPI document tells the truth
    about them.

    Why this is not ``BoardMembershipSerializer``: ``members`` on ``/full/`` is the
    board's *effective roster*, not its membership rows. ``get_members()`` also
    synthesizes entries for group-inherited members, the board owner and site
    admins, none of which has a ``BoardMembership`` row on this board — so those
    entries carry ``id: null``, and site admins carry ``role: "site_admin"``, a
    value ``BoardMembership.Role`` does not contain. Describing ``/full/`` with the
    ``BoardMembership`` component would declare both impossible; widening that
    component instead would loosen ``/boards/{id}/members/``, whose rows are
    always real memberships and never carry either.
    """

    id = serializers.IntegerField(
        allow_null=True, read_only=True,
        help_text="BoardMembership id, or null for a member with no membership row "
                  "on this board (group-inherited, board owner, or site admin).",
    )
    user = BoardUserSerializer(read_only=True)
    role = serializers.ChoiceField(choices=EFFECTIVE_BOARD_ROLE_CHOICES, read_only=True)
    # Not read_only: drf-spectacular marks every read-only field required, and
    # get_members() omits this one for viewers below admin (#920), except on
    # the requesting user's own row (#1173). Schema-only, so nothing can
    # write through it.
    is_moderator = serializers.BooleanField(
        required=False,
        help_text="Present when the requesting user is an admin or site admin, "
                  "or on the row belonging to the requesting user themselves.",
    )
    # Same reason as is_moderator for not being read_only: get_members() omits
    # it for viewers below admin (#1290), and for a board admin who is not a
    # site admin on rows with no membership row (#1714). No self-row exception.
    is_site_admin = serializers.BooleanField(
        required=False,
        help_text="Whether the member is a site administrator. Present when "
                  "the requesting user is a site admin, and for a board admin "
                  "on rows backed by a membership on this board (id not null).",
    )
    # Not read_only, same reason as is_site_admin: get_members() omits it for
    # readers who are not site admins, board admins included (#1301).
    has_all_content_access = serializers.BooleanField(
        required=False,
        help_text="Whether the member has all-content access, which always "
                  "resolves to full access and overrides this row's role. "
                  "Present only for a site admin reader (board role "
                  "site_admin, or an instance site admin), on every row.",
    )
    # Every reader, every row (#1392, ADR 0037).
    is_active = serializers.BooleanField(
        read_only=True,
        help_text="False for a deactivated account, which can't be assigned or "
                  "named in a person field. On every row, for every reader.",
    )
    joined_at = serializers.DateTimeField(read_only=True)


@extend_schema_serializer(deprecate_fields=["allowed_priorities"])
class BoardFullSerializer(AutoHealthBoardFieldsMixin, HealthStatusFieldsMixin, serializers.ModelSerializer):
    owner = BoardUserSerializer(read_only=True)
    columns = ColumnSerializer(many=True, read_only=True)
    swimlanes = serializers.SerializerMethodField()
    cards = serializers.SerializerMethodField()
    labels = LabelSerializer(many=True, read_only=True)
    # #2891: the same normalized switch map BoardSerializer renders.
    card_sections = CardSectionsField(read_only=True)
    members = serializers.SerializerMethodField()
    # Schema only: the model JSONField would otherwise publish with no type now
    # that BoardFull is a component (#1137). Output is identical — a read-only
    # JSONField returns the stored value unchanged either way.
    allowed_priorities = AllowedPrioritiesField(
        read_only=True, help_text=field_enforcement.BOARD_ALLOWED_PRIORITIES,
    )
    # A SerializerMethodField, not `CharField(source="group.name", default=None)`
    # — same #1166 SkipField-under-partial pitfall as BoardSerializer.group_name
    # above (dotted-source fields fall back to Field.get_default(), which raises
    # SkipField() unconditionally whenever the root serializer is bound with
    # partial=True). BoardFullSerializer is currently only ever instantiated
    # read-only, from BoardViewSet.full() — but filed as #1189 so a future
    # partial-bound reuse doesn't silently reintroduce the bug. See
    # _group_name_for_board() above.
    group_name = serializers.SerializerMethodField(allow_null=True)
    group_detail = serializers.SerializerMethodField()
    current_user_role = serializers.SerializerMethodField()
    is_starred = serializers.SerializerMethodField()
    # Deprecated since 1.2 (#1935): kept with the same name, type and admin-only
    # gating under the 1.0 contract, and removed in 2.0. Clients get the token
    # from the share action's response, once, and read ``share_link_active``
    # here instead.
    share_token = serializers.SerializerMethodField()
    share_token_expires_at = serializers.SerializerMethodField()
    capabilities = serializers.SerializerMethodField()
    # Additive (#1935): whether a share link is set, without the token, so the
    # settings modal can show that a link is active without reading the token.
    share_link_active = serializers.SerializerMethodField()
    # Archived cards are excluded from ``cards`` above, but Card.board is
    # on_delete=CASCADE so deleting the board destroys them too. The settings
    # modal's Danger Zone reads this to require typed-name confirmation and to
    # name the archived cards it will delete (#1289). Additive field.
    archived_card_count = serializers.SerializerMethodField()
    # The board's custom field schema, shipped with the board so the client can
    # render and edit values without a second round trip (#371). Read-only here:
    # definitions are managed through /boards/{id}/custom-fields/, which is
    # admin-gated, while /full/ is readable by every role.
    custom_field_definitions = CustomFieldDefinitionSerializer(many=True, read_only=True)
    # The board's swimlane (row) field schema (#1140), shipped with the board for
    # the same reason as the card schema above: the client renders and edits row
    # values without a second round trip. Read-only here; definitions are managed
    # through the admin-gated /boards/{id}/swimlane-custom-fields/. The schema is
    # readable by every role, except the thresholds of an admin-only field,
    # which the nested serializer resets by ``context["role"]`` (#2217). Whether
    # a given row *value* is readable is decided per definition by is_admin_only
    # on the swimlane serializers, not here.
    swimlane_custom_field_definitions = SwimlaneCustomFieldDefinitionSerializer(
        many=True, read_only=True
    )
    # The board's field sets (#2570), shipped with the board like the field
    # schema above; managed through the admin-gated /boards/{id}/field-sets/.
    custom_field_sets = CustomFieldSetSerializer(many=True, read_only=True)
    # Read-only here like every field of /full/; written through
    # PATCH /boards/{id}/ (BoardSerializer). Overrides the mixin's writable one.
    health_status = serializers.ChoiceField(
        choices=HealthStatus.choices, allow_null=True, read_only=True,
        help_text=HEALTH_STATUS_HELP,
    )
    # Read-only here like every field of /full/; written through
    # PATCH /boards/{id}/ (BoardSerializer). Overrides the mixin's writable one.
    health_review_days = serializers.IntegerField(
        read_only=True, allow_null=True, help_text=HEALTH_REVIEW_DAYS_HELP,
    )
    # Read-only here like every field of /full/; written through
    # PATCH /boards/{id}/ (BoardSerializer).
    default_preset = serializers.ChoiceField(
        choices=BoardPresetId.choices, allow_null=True, read_only=True,
        help_text=DEFAULT_PRESET_HELP,
    )
    # Read-only here like every field of /full/; written through
    # PATCH /boards/{id}/ (BoardSerializer) (#2275).
    swimlane_rollup_field = serializers.PrimaryKeyRelatedField(
        read_only=True, allow_null=True, help_text=SWIMLANE_ROLLUP_FIELD_HELP,
    )
    class_of_service_field = serializers.PrimaryKeyRelatedField(
        read_only=True, allow_null=True, help_text=CLASS_OF_SERVICE_FIELD_HELP,
    )

    # Additive (#3502): whether turning cards_can_have_children on would be refused.
    cards_can_have_children_blocked = serializers.SerializerMethodField()
    example_card_uids = _example_card_uids_field()

    # Additive (#2089): a change-feed position computed by BoardViewSet.full()
    # before it reads the board, so it is not on the instance. See get_event_cursor.
    event_cursor = serializers.SerializerMethodField()

    class Meta:
        model = Board
        fields = [
            "id", "uid", "name", "description", "owner", "group", "group_name", "group_detail", "columns", "swimlanes",
            "cards", "labels", "members", "custom_field_definitions",
            "swimlane_custom_field_definitions", "staleness_threshold_days", "stale_warning_pct",
            "allowed_priorities", "enforce_wip_limits", "enforce_wip_hard", "enforce_weight_limits", "allow_assignee_override", "export_min_role", "card_density", "show_wip_at_limit", "always_show_column_rules", "show_row_chip_field_names", "lane_details_cap", "per_swimlane_field_order", "created_at", "updated_at", "current_user_role", "is_starred", "share_token", "share_token_expires_at", "capabilities",
            "archived_card_count", "share_link_active", "event_cursor",
            "health_status", "effective_health_status", "health_status_source",
            *HEALTH_HISTORY_FIELDS,
            "default_preset",
            # Additive (#2244): the review cue.
            *HEALTH_REVIEW_FIELDS,
            # Additive (#2245): auto health status.
            *AUTO_HEALTH_BOARD_FIELDS,
            # Additive (#2275): the swimlane band rollup field.
            "swimlane_rollup_field",
            # Additive (#2050): where cycle time starts; written via PATCH /boards/{id}/.
            "commitment_column_uid",
            # Additive (#2051): the zone flow-metric days are dated in; written via PATCH /boards/{id}/.
            "time_zone",
            # Additive (#2208): two-tier card links; written via PATCH /boards/{id}/.
            "cards_can_have_children",
            # Additive (#2208 part 2): id only; written via PATCH /boards/{id}/.
            "default_child_board",
            # Additive (#2212): parent-card naming; written via PATCH /boards/{id}/.
            "parent_name_singular",
            "parent_name_plural",
            # Additive (#2570): custom field sets.
            "custom_field_sets",
            # Additive (#2891): card section switches; written via PATCH /boards/{id}/.
            "card_sections",
            # Additive (#2894): read-only; written by POST /boards/{id}/weight-limits/.
            "weight_limits_suspended",
            # Additive (#1103): the class of service field; written via PATCH /boards/{id}/.
            "class_of_service_field",
            # Additive (#3502): read-only, computed; /full/ only, never on board.updated.
            "cards_can_have_children_blocked",
            # Additive (#970): read-only; cleared by POST /boards/{id}/clear-example-cards/.
            "example_card_uids",
        ]
        # `group` is read-only here: this serializer only renders /full/, and a
        # group change goes through BoardSerializer.validate_group or move-group.
        read_only_fields = ["uid", "group", "commitment_column_uid", "time_zone", "cards_can_have_children", "default_child_board", "parent_name_singular", "parent_name_plural", "card_sections", "weight_limits_suspended"]
        extra_kwargs = _BOARD_ENFORCEMENT_EXTRA_KWARGS

    @extend_schema_field(serializers.IntegerField(
        allow_null=True,
        help_text=(
            "Added in 1.3 (#2089). Pass as `after` to `GET /boards/{id}/events/` to replay what "
            "was committed after this snapshot was read. `0` is a valid cursor. `null` when a "
            "write was still committing: re-read `/full/` instead."
        ),
    ))
    def get_event_cursor(self, obj):
        """The snapshot's feed position, or ``None`` when the caller supplied none.

        ``None`` is the safe answer to a missing input: it tells a client to
        re-read rather than to replay from a point nobody proved is behind the
        snapshot. ``0`` is a real cursor, so it must not collapse into it.
        """
        return self.context.get("event_cursor")

    @extend_schema_field(serializers.BooleanField(
        help_text=(
            "Added in 1.3 (#3502). `true` when turning `cards_can_have_children` on would be "
            "refused right now. It does not say why. Always `false` while the setting is on. "
            "Computed on each read and not sent on `board.updated`."
        ),
    ))
    def get_cards_can_have_children_blocked(self, obj) -> bool:
        from .services import card_links

        return card_links.turning_on_refused(obj)

    def get_archived_card_count(self, obj) -> int:
        # BoardViewSet.full() annotates this via get_board_for_user(
        # with_archived_card_count=True); the fallback covers any other caller.
        if hasattr(obj, "_archived_card_count"):
            return obj._archived_card_count
        note_fallback(self, "get_archived_card_count")
        return obj.cards.filter(archived_at__isnull=False).count()

    def get_group_name(self, obj) -> str | None:
        return _group_name_for_board(obj)

    def _health_start(self, obj):
        # get_board_for_user loads the group's ancestor chain, so /full/
        # resolves health from loaded rows with no extra query.
        return _board_health_start(obj)

    @extend_schema_field(GroupBriefSerializer(allow_null=True))
    def get_group_detail(self, obj):
        # See BoardSerializer.get_group_detail — same gating rule (#817).
        if not _expand_requested(self.context, "group") or obj.group_id is None:
            return None
        from groups.serializers import GroupBriefSerializer
        return GroupBriefSerializer(obj.group, context=self.context).data

    def to_representation(self, instance):
        """Pre-compute board-scoped caches before delegating to field serialization.

        Effective member IDs are used by both get_cards() (via
        _get_effective_member_ids) and get_members() for the group-inherited
        membership block. Computing the GroupMembership set once here and
        caching on the board instance avoids a redundant GroupMembership query
        the second time either field accesses the ancestor chain (#695).

        Caches the full GroupMembership rows (with ``select_related("user")``)
        on ``_cached_group_memberships`` so that ``get_members()`` can iterate
        them directly without issuing a second query for the same group_id
        filter (#927).  ``_get_effective_member_ids`` and
        ``_get_assignable_member_ids`` read the same cached rows.
        """
        if instance.group_id and not hasattr(instance, "_cached_group_memberships"):
            from groups.models import GroupMembership as _GM, Group as _Group
            from groups.models import _GROUP_TRAVERSAL_MAX_DEPTH
            group_obj = instance.group
            # Ensure the ancestor chain is loaded — mirrors the guard in
            # get_members() so cold-cache callers don't trigger per-level FK
            # queries during the while-loop below (#650).
            if group_obj.parent_id is not None and "parent" not in group_obj.__dict__:
                _ancestor_related = ["__".join(["parent"] * d) for d in range(1, 7)]
                group_obj = _Group.objects.select_related(*_ancestor_related).get(pk=instance.group_id)
            ancestor_ids = []
            node = group_obj
            depth = 0
            while node and depth < _GROUP_TRAVERSAL_MAX_DEPTH:
                ancestor_ids.append(node.pk)
                node = node.parent
                depth += 1
            if ancestor_ids:
                instance._cached_group_memberships = list(
                    _GM.objects.filter(group_id__in=ancestor_ids).select_related("user")
                )
            else:
                instance._cached_group_memberships = []
        return super().to_representation(instance)

    # Admin requesters additionally receive contact_email/notes (the admin
    # serializer); `Swimlane` describes the fields every role gets.
    @extend_schema_field(SwimlaneSerializer(many=True))
    def get_swimlanes(self, obj):
        """Serialize swimlanes with role-appropriate field exposure.

        Admin and site_admin members see contact_email and notes.
        Member and viewer roles receive the public serializer which omits those fields.

        get_board_role() is used (not a direct memberships lookup) so group-inherited
        admin roles are handled correctly.
        """
        from .permissions import get_board_role, SITE_ADMIN
        from .models import BoardMembership as BM

        request = self.context.get("request")
        role = self.context.get("role")
        if role is None and request and request.user.is_authenticated:
            role = get_board_role(request.user, obj)
        use_admin = role in (BM.Role.ADMIN, SITE_ADMIN)
        serializer_class = SwimlaneAdminSerializer if use_admin else SwimlaneSerializer
        # obj.swimlanes.all() is not prefetched by get_board_for_user, and both
        # serializers now read each value's definition for is_admin_only, so
        # without this the /full/ payload costs 1 + 2N queries in swimlane count
        # (#1140). .all() on the prefetched manager keeps the cache; a .filter()
        # here would escape it.
        from .services.swimlane_team import team_prefetch

        lanes = obj.swimlanes.select_related("board", "health_status_changed_by").prefetch_related(_swimlane_custom_field_prefetch(), "track_exceptions", team_prefetch())
        return serializer_class(lanes, many=True, context=self.context).data

    @extend_schema_field(CardSerializer(many=True))
    def get_cards(self, obj):
        """Return only active (non-archived) cards for the board view.

        Archived cards are excluded here; they are fetched separately via the
        /cards/archived/ action when the user opens the Archived tab of the Activity drawer.

        Member IDs and board labels are pre-computed once here and threaded
        through context so CardSerializer.__init__ does not re-query them
        for every card instance (N+1 fix — see #490).

        Site-admin users are pre-fetched here and cached in context so
        get_members() can reuse the same objects without a second identical
        query. ("cards" precedes "members" in Meta.fields so this runs first.)
        """
        from accounts.models import User
        from .utils import _get_effective_member_ids, _get_assignable_member_ids
        # Pre-fetch site admins once; get_members() will read from context.
        site_admin_users = self.context.get("_site_admin_users")
        if site_admin_users is None:
            site_admin_users = list(
                User.objects.filter(can_access_all_content=True).only(
                    "id", "username", "display_name", "avatar_url", "is_site_admin",
                    "can_access_all_content", "is_active",
                )
            )
            self.context["_site_admin_users"] = site_admin_users
        site_admin_ids = {u.pk for u in site_admin_users}
        # One StaleRule for the board (#2913): per-column cutoffs from one
        # timezone.now(), read by get_is_stale() from each row's annotations
        # (#669). Reads the board's columns, prefetched by get_board_for_user.
        from .services.staleness import StaleRule

        stale_rule = StaleRule.for_board(obj, timezone.now())
        qs = _card_queryset(obj.cards.filter(archived_at__isnull=True))
        member_ids = _get_effective_member_ids(obj, site_admin_ids=site_admin_ids)
        assignable_ids = _get_assignable_member_ids(obj, site_admin_ids=site_admin_ids)
        # Reuse the labels prefetch loaded by get_board_for_user() rather than
        # issuing a second Label query.  The board must be fetched via
        # get_board_for_user() (which prefetches "labels") for this to hit the
        # cache; a bare Board.objects.get() would fall back to a live query.
        board_labels_qs = obj.labels.all()
        ctx = {**self.context, "board": obj, "_member_ids": member_ids, "_assignable_member_ids": assignable_ids, "_board_labels_qs": board_labels_qs, STALE_RULE_CONTEXT_KEY: stale_rule}
        cards = list(qs)
        # ``parent`` (#1104) only when the caller named a viewer: BoardViewSet.full
        # does; the MCP tools and the export do not, so their cards carry no
        # ``parent`` (fail closed, #1075).
        if "card_parent_viewer" in self.context:
            from .services import card_links
            from .services.planned_children import CARD_PLANNED_CONTEXT_KEY

            ctx[CARD_PLANNED_CONTEXT_KEY] = {}
            ctx[CARD_PARENTS_CONTEXT_KEY] = card_links.parents_for_viewer(
                [c.pk for c in cards], self.context["card_parent_viewer"],
                # ``obj`` came from get_board_for_user() with the ancestor chain,
                # so the children's board costs no extra query (#2536).
                known_boards=(obj,),
                # #2371: filled from the same links query, no extra query.
                planned=ctx[CARD_PLANNED_CONTEXT_KEY],
            )
            # ``children_rollup`` (#2210), for the same viewer: every card of
            # a parent-tier board, and on a flag-off board only its leftover
            # parents (#2446; one ids query there).
            ctx[CARD_CHILDREN_ROLLUP_CONTEXT_KEY] = card_links.rollups_for_board_cards(
                obj, [c.pk for c in cards], self.context["card_parent_viewer"],
            )
        return CardSerializer(cards, many=True, context=ctx).data

    # Schema only (#1137): these rows are the effective roster, not
    # BoardMembership rows — see EffectiveBoardMemberSerializer for why they get
    # their own component. Runtime output is unaffected.
    @extend_schema_field(EffectiveBoardMemberSerializer(many=True))
    def get_members(self, obj):
        """Return the effective member list for @mention autocomplete and the members panel.

        Combines four sources, in precedence order (first writer wins per user):
          1. Direct BoardMembership rows — decide before any group role. An admin
             of the board's groups is listed as admin even on a lower row.
          2. Group-inherited memberships — walk the group ancestor chain (capped at
             6 levels) and include each user not already seen from step 1.
          3. Board owner — always included as admin even without an explicit row.
          4. Site admins (``can_access_all_content`` users with no role above) —
             listed for site-admin readers only, see ``site_admin_roster_visible``
             (#1714).

        The ``id`` field is None for inherited/implicit members (they have no
        BoardMembership row on this board).
        """
        # Direct board members keyed by user_id.
        # Use the prefetch loaded by get_board_for_user() when available to avoid
        # a live select_related query on every /full/ request.
        seen = {}
        memberships = getattr(obj, "_prefetched_memberships", None)
        if memberships is None:
            # Footgun: cold-path fallback fires a live select_related query for every
            # member. BoardFullSerializer requires a board fetched via get_board_for_user()
            # so that _prefetched_memberships is populated. A bare Board.objects.get()
            # caller will silently take this path and issue an extra query.
            memberships = list(obj.memberships.select_related("user").all())
        for m in memberships:
            seen[m.user_id] = {"id": m.id, "user": m.user, "role": m.role, "is_moderator": m.is_moderator, "joined_at": m.joined_at}

        # Group-inherited members — collect ancestor group IDs in a single
        # traversal (parent FK only, no memberships fetched yet), then load
        # all group memberships for those IDs in one query instead of one
        # query per ancestor level.
        if obj.group_id:
            # Guard: ensure the full ancestor chain is loaded before traversal.
            # The normal entry point (get_board_for_user) pre-loads up to 6
            # parent levels via select_related("group__parent__parent...") so
            # no extra queries are issued on the happy path.
            # Cold-cache callers (e.g. tests that fetch the board with a bare
            # Board.objects.get()) would otherwise trigger up to 6 live FK
            # queries during the while-loop below — one per unresolved parent
            # FK — which is the N+1 being fixed here (#650).
            # Detect a cold-cache situation by checking whether the group's
            # parent FK has already been resolved in Django's instance cache.
            # If it hasn't, re-fetch the group with the full ancestor chain in
            # a single query before starting the traversal.
            from groups.models import Group as _Group
            group_obj = obj.group
            if group_obj.parent_id is not None and "parent" not in group_obj.__dict__:
                _ancestor_related = ["__".join(["parent"] * d) for d in range(1, 7)]
                group_obj = _Group.objects.select_related(*_ancestor_related).get(pk=obj.group_id)
            ancestor_ids = []
            node = group_obj
            depth = 0
            while node and depth < 6:
                ancestor_ids.append(node.pk)
                node = node.parent
                depth += 1
            if ancestor_ids:
                # Reuse the GroupMembership list pre-fetched by to_representation()
                # rather than re-issuing the same filter+select_related query (#927).
                # The cold-cache fallback (no _cached_group_memberships attribute)
                # only kicks in for callers that bypass to_representation() — e.g.
                # tests or non-standard call paths.
                cached_gms = getattr(obj, "_cached_group_memberships", None)
                if cached_gms is None:
                    from groups.models import GroupMembership
                    cached_gms = list(
                        GroupMembership.objects
                        .filter(group_id__in=ancestor_ids)
                        .select_related("user")
                    )
                # Same rule as get_board_role: the highest role in the group
                # chain, and a stored group role outside the enum is skipped. A
                # user with any explicit board row (even an out-of-enum one,
                # listed so admins can remove it) is already in ``seen`` and
                # keeps that row; its role reads admin for a group admin. The
                # row keeps its id, so an admin can still remove it, as for an
                # owner below (#1905).
                from groups.roles import highest_group_role

                from .permissions import explicit_board_role
                by_user = {}
                for gm in cached_gms:
                    by_user.setdefault(gm.user_id, {})[gm.group_id] = gm
                for uid, by_group in by_user.items():
                    role, source_id = highest_group_role(
                        ancestor_ids, {gid: gm.role for gid, gm in by_group.items()},
                    )
                    if role is None:
                        continue
                    if uid in seen:
                        # An out-of-enum row stays as stored: it grants nothing.
                        listed = explicit_board_role(seen[uid]["role"], role)
                        if listed is not None:
                            seen[uid] = {**seen[uid], "role": listed}
                        continue
                    gm = by_group[source_id]
                    seen[uid] = {"id": None, "user": gm.user, "role": gm.role, "is_moderator": False, "joined_at": gm.joined_at}

        # Include the board owner if not already present
        if obj.owner_id and obj.owner_id not in seen:
            seen[obj.owner_id] = {"id": None, "user": obj.owner, "role": "admin", "is_moderator": False, "joined_at": obj.created_at}
        elif obj.owner_id and seen[obj.owner_id]["role"] != BoardMembership.Role.ADMIN:
            # get_board_role puts ownership above any explicit row, so an owner
            # whose stored row says viewer (or a role outside the enum) is an
            # admin here and is assignable. Show that, or the assignee pickers
            # hide an owner the server accepts (#1905). The row keeps its id,
            # so an admin can still find and remove the stored membership.
            # All-content owners are left alone: the rung above ownership is
            # signalled by has_all_content_access (below), not by ``role``.
            seen[obj.owner_id] = {**seen[obj.owner_id], "role": BoardMembership.Role.ADMIN}

        # Resolve the requesting user's role once here rather than per row: it
        # decides which rows are listed below and which flags each row carries
        # (#920, #1290, #1714).
        from .permissions import get_board_role
        viewer_role = self.context.get("role")
        request = self.context.get("request")
        if viewer_role is None and request and request.user.is_authenticated:
            viewer_role = get_board_role(request.user, obj)

        requesting_user_id = request.user.id if request and request.user.is_authenticated else None
        roster_visible = site_admin_roster_visible(
            viewer_role,
            getattr(request.user, "is_site_admin", False) if request else False,
        )

        # Users with can_access_all_content can open every board, so for a
        # site-admin reader they are listed (as role "site_admin") for @mention
        # autocomplete and member management. Every other reader gets the
        # board's own members only (#1714): who has instance-wide access is an
        # instance fact, not a board one. Mentioning such a user by typing their
        # @username still notifies them (notify_new_mentions resolves against
        # _get_effective_member_ids, which still includes them).
        # Reuse the list pre-fetched by get_cards() when available (cached in context so
        # the can_access_all_content query runs at most once per /full/ request — #651/#538).
        # Write back to context on a cold-cache call so repeated get_members() calls
        # (e.g. from tests or non-standard call order) also benefit from the cache.
        if roster_visible:
            site_admin_users = self.context.get("_site_admin_users")
            if site_admin_users is None:
                from accounts.models import User as _User
                site_admin_users = list(
                    _User.objects.filter(can_access_all_content=True).only(
                        "id", "username", "display_name", "avatar_url", "is_site_admin",
                        "can_access_all_content", "is_active",
                    )
                )
                self.context["_site_admin_users"] = site_admin_users
            for u in site_admin_users:
                if u.pk not in seen:
                    seen[u.pk] = {"id": None, "user": u, "role": "site_admin", "is_moderator": False, "joined_at": obj.created_at}

        result = []
        for entry in seen.values():
            # Use BoardUserSerializer so private per-user fields (notification prefs,
            # UI prefs, can_access_all_content) are not exposed to other board members.
            row = {
                "id": entry["id"],
                "user": BoardUserSerializer(entry["user"], context=self.context).data,
                "role": entry["role"],
                "joined_at": entry["joined_at"],
                # A deactivated account can't be assigned, and a person field
                # that names one reads "Former member" (#1392). The owner ruled
                # on 2027-01-01 (ADR 0037) that every reader gets it; why a card
                # needs reassignment still goes to board admins only.
                "is_active": entry["user"].is_active,
            }
            # #920 hides is_moderator from non-admin viewers because it's an
            # internal trust tier that shouldn't leak to OTHER members. But
            # hiding it on the requester's OWN row breaks the feature it
            # gates: frontend consumers (CardDetail.tsx, ArchivedCardsPanel.tsx,
            # BulkActionToolbar.tsx) check `is_moderator` on the current
            # user's row to decide whether to show moderator-only UI, so a
            # non-admin member promoted to moderator would never see their
            # own moderator controls (#1173). moderator_field_visible() reveals
            # it only for the row that is the requesting user; every other
            # non-admin-visible row still omits it. BoardMembershipSerializer,
            # BoardConsumer.board_event, and BoardEventSerializer.to_representation
            # call the same helper, so all four surfaces share one definition
            # of the rule (#1191).
            if moderator_field_visible(viewer_role, requesting_user_id, entry["user"].pk):
                row["is_moderator"] = entry["is_moderator"]
            # The member-controls lock signal (#1290), keyed on the real flag
            # the members endpoints check rather than on ``role`` (which says
            # ``site_admin`` for can_access_all_content, a different flag).
            # ``is_site_admin`` is in the .only() list of the site-admin query
            # above, so this never triggers a deferred-field load.
            # A board admin who is not a site admin gets it only on rows with
            # a membership row on this board (``id`` set): the endpoints refuse
            # a change only to an existing membership (#1706), so those are the
            # only rows the Members tab locks. A group-inherited or owner row is
            # an ordinary target for them and carries no flag (#1714).
            if site_admin_field_visible(viewer_role) and (
                roster_visible or entry["id"] is not None
            ):
                row["is_site_admin"] = entry["user"].is_site_admin
            # Effective-access signal for the Members panel (#1301).
            # ``can_access_all_content`` always resolves to full access, ahead
            # of any explicit membership, so a row whose stored ``role`` says
            # "viewer" can still be a full-access user. ``role`` cannot say so
            # (it is the stored role whenever a membership exists), and the
            # flag itself is deliberately kept off the nested user.
            # An instance fact, so it follows the roster rule (#1714): site
            # admins get it on every row, and everyone else, board admins
            # included, gets no key. What another reader may assign is judged
            # by the listed role alone (``assignable_ids_for``), so no answer
            # differs between such a row and an ordinary one.
            if roster_visible:
                row["has_all_content_access"] = bool(entry["user"].can_access_all_content)
            result.append(row)
        return result

    @extend_schema_field(serializers.ChoiceField(choices=EFFECTIVE_BOARD_ROLE_CHOICES, allow_null=True))
    def get_current_user_role(self, obj):
        # Reuse the role already resolved by the view (threaded via context) to
        # avoid a second get_board_role() call on the same request.
        role = self.context.get("role")
        if role is not None:
            return role
        request = self.context.get("request")
        if not request:
            return None
        from .permissions import get_board_role
        return get_board_role(request.user, obj)

    def get_is_starred(self, obj) -> bool:
        # Use the prefetched _user_favorites attr when available (set by
        # get_board_for_user via Prefetch(to_attr="_user_favorites")) to avoid
        # a per-request favorites query on the full board endpoint.
        if hasattr(obj, "_user_favorites"):
            return len(obj._user_favorites) > 0
        request = self.context.get("request")
        if not request or not request.user.is_authenticated:
            return False
        return obj.favorites.filter(user=request.user).exists()

    def _resolved_role(self, obj):
        """Return the current user's role, reading from context or resolving live.

        get_share_token, get_share_token_expires_at and get_share_link_active
        need the role to gate admin-only fields. Centralising the resolution here avoids two
        independent get_board_role() calls per /full/ response when role is
        absent from context.
        """
        from .permissions import get_board_role
        role = self.context.get("role")
        if role is None:
            request = self.context.get("request")
            if request and request.user.is_authenticated:
                role = get_board_role(request.user, obj)
        return role

    @extend_schema_field({
        "type": "string",
        "nullable": True,
        "deprecated": True,
        "description": (
            "Deprecated since 1.2; removed in 2.0. The share link token, for board "
            "admins only (null for other roles). The share action's response "
            "(POST /api/v1/boards/{id}/share/) returns the token when the link is "
            "created or rotated; use share_link_active to tell whether a link is set."
        ),
    })
    def get_share_token(self, obj):
        """Return the share token only to board admins; return null for all other roles.

        The token is a secret credential — exposing it to members/viewers would
        let them share the board publicly without admin intent.

        Deprecated since 1.2 (#1935). The 1.0 contract forbids removing or
        retyping a response field in a minor release, so this keeps its name,
        type and gating until 2.0. The token is meant to be shown once, in the
        share action's response; the SPA no longer reads it here.
        """
        from .models import BoardMembership as BM
        from .permissions import SITE_ADMIN
        if self._resolved_role(obj) in (BM.Role.ADMIN, SITE_ADMIN):
            return str(obj.share_token) if self._has_live_share_link(obj) else None
        return None

    @extend_schema_field(serializers.DateTimeField(allow_null=True))
    def get_share_token_expires_at(self, obj):
        """Expose the share-link TTL only to board admins; null for all others.

        Mirrors the visibility rules of get_share_token — the expiry timestamp
        is only meaningful alongside the token itself, and both are admin-only
        state.
        """
        from .models import BoardMembership as BM
        from .permissions import SITE_ADMIN
        if self._resolved_role(obj) in (BM.Role.ADMIN, SITE_ADMIN):
            if not self._has_live_share_link(obj) or obj.share_token_expires_at is None:
                return None
            return obj.share_token_expires_at.isoformat()
        return None

    @extend_schema_field(serializers.BooleanField(
        allow_null=True,
        help_text=(
            "Whether the board has a share link set (it may have expired; see "
            "share_token_expires_at). False for a link with no recorded enabler, "
            "which does not resolve. Board admins only; null for other roles."
        ),
    ))
    def get_share_link_active(self, obj):
        """Tell board admins whether a share link is set, without the token.

        Same gating as get_share_token (null below admin, so a lower role learns
        nothing it could not learn before). It replaces reading the deprecated
        ``share_token`` field just to decide whether a link exists (#1935).
        An expired link still reads ``true``: the token is still stored, and
        the admin rotates or disables it from the settings modal. A link with
        no recorded enabler reads ``false`` (#1939, ``_has_live_share_link``). When the
        stored token is removed in 2.0 (#1936), derive this from
        ``share_token_hash`` instead.
        """
        from .models import BoardMembership as BM
        from .permissions import SITE_ADMIN
        if self._resolved_role(obj) in (BM.Role.ADMIN, SITE_ADMIN):
            return self._has_live_share_link(obj)
        return None

    @staticmethod
    def _has_live_share_link(obj):
        """True when the board has a share link that can resolve.

        A link with no recorded enabler never resolves (#1939, see
        ``boards/services/share_links.py``), so the three share fields report
        it as no link: the Sharing tab then shows sharing as off, and turning
        it on issues a new link that records the admin. Same answer as after
        the public view clears such a link on its first read.
        """
        return obj.has_live_share_link()

    @extend_schema_field({"type": "object", "additionalProperties": {"type": "boolean"}})
    def get_capabilities(self, obj):
        """Return feature flags for enterprise-registered extension points.

        The keys are a public, additive-only contract (documented in
        ``docs/api/board-crud.md``): a key is never removed or renamed, and the
        client treats an absent key as ``False``. Currently ``movement_export``
        only. Each value is a bool derived from whether the matching
        ``boards.hooks`` list is non-empty, so OSS returns ``False`` for every
        key and enterprise flips one by registering a backend (e.g.
        ``MOVEMENT_EXPORT_BACKENDS``). A new key must be added to that page and
        to ``BoardCapabilitiesContractTests`` in ``test_extensibility.py``.
        """
        from .hooks import MOVEMENT_EXPORT_BACKENDS
        return {"movement_export": bool(MOVEMENT_EXPORT_BACKENDS)}


class CardTimelineEntrySerializer(serializers.Serializer):
    """Read-only serializer for unified card timeline entries (movements + activities).

    Each entry has a common envelope (id, kind, ts, actor, event_type, data) so the
    frontend can render heterogeneous entry types from a single list response.
    """

    id = serializers.IntegerField()
    kind = serializers.CharField()
    ts = serializers.DateTimeField()
    actor = BoardUserSerializer(allow_null=True)
    event_type = serializers.CharField()
    data = serializers.DictField()
    # Additive (#1675): set when the movement or activity came from a board
    # import with history — ``actor`` is then the importer and this is the
    # username the source file named. Null on every other entry.
    imported_from_username = serializers.CharField(allow_null=True, required=False)


class BoardTimelineCardSerializer(serializers.Serializer):
    """The card a board timeline entry is about (#446).

    ``deleted`` entries carry the uid and title recorded with the row; ``id``
    is then null, since nothing can be opened.
    """

    id = serializers.IntegerField(allow_null=True)
    uid = serializers.CharField(allow_blank=True)
    title = serializers.CharField(allow_blank=True)
    archived = serializers.BooleanField()
    deleted = serializers.BooleanField()


class BoardTimelineEntrySerializer(CardTimelineEntrySerializer):
    """One entry of ``GET /boards/{id}/timeline/`` (#446): a card timeline entry plus its card."""

    card = BoardTimelineCardSerializer()


class CardStageSegmentSerializer(serializers.Serializer):
    """One stay of a card in one stage and one swimlane (#1388); see ``services.stage_history``."""

    # Null once the column is deleted; ``column_name`` then keeps its last name.
    column_uid = serializers.CharField(allow_null=True)
    column_name = serializers.CharField(allow_blank=True)
    # Null with a name: the swimlane was deleted. Null with "": not known.
    swimlane_id = serializers.IntegerField(allow_null=True)
    swimlane_name = serializers.CharField(allow_blank=True)
    # Null only on a current stay the history has no record of entering.
    entered_at = serializers.DateTimeField(allow_null=True)
    left_at = serializers.DateTimeField(allow_null=True)
    measured = serializers.BooleanField()
    # True where the history records a restore from the archive starting this stay.
    restored = serializers.BooleanField()


class CardBlockedSpanSerializer(serializers.Serializer):
    """When the card was manually blocked (#1388). No reason: ``blocks/`` carries that."""

    started_at = serializers.DateTimeField()
    ended_at = serializers.DateTimeField(allow_null=True)


class CardStageHistorySerializer(serializers.Serializer):
    """``GET /boards/{id}/cards/{id}/stage-history/`` (#1388)."""

    segments = CardStageSegmentSerializer(many=True)
    blocked_spans = CardBlockedSpanSerializer(many=True)


class SavedFilterSerializer(serializers.ModelSerializer):
    """Serializer for user-scoped saved filter presets on a board.

    ``state_json`` shape is validated here (not only on the frontend) so
    malformed payloads — including ones constructed by a future board-import
    flow — never reach the database. The validation is intentionally shallow:
    it checks keys and types without enforcing value ranges, so additive
    schema changes don't require an MR to unblock new clients.

    ``state_version`` is optional on write (defaults to 1 for callers that
    predate the versioning scheme) and always present on read. Forward-compat:
    we do not reject ``state_version`` values higher than the current server
    knows about — a mixed-version deploy where a newer client posts v2 to an
    older server would otherwise lose the user's save.
    """

    # Known top-level keys in the v1 FilterState shape. Extra keys are
    # rejected so typos and accidental payload bloat fail loudly rather than
    # piling up as stale state in the DB.
    # blockedOnly (#1149) is additive: a filter saved without it still loads.
    # customFields / visibleCustomFieldFilterIds (#371, #2213): the frontend
    # always posts both (EMPTY_FILTER carries them), so omitting them here made
    # every save a 400. Pinned against FilterState by the shared fixture
    # boards/tests/fixtures/filter_state_keys.json.
    # laneFilter (#2205) is additive and optional: rules that hide swimlanes by
    # their own custom field values. A filter saved without it still loads.
    _STATE_V1_KEYS = {
        "search", "assigneeIds", "labelIds", "priorities", "dueDate", "blockedOnly",
        "customFields", "visibleCustomFieldFilterIds", "laneFilter",
        "subColumnIds", "trackStates", "parentFilter", "plannedFilter",
        "parentLaneFilter", "entryFilter", "dueRange", "cardJoin", "labelJoin",
    }
    # labelJoin (#3048) is additive and optional, with cardJoin's values: how the
    # picked labels combine within the Label filter. "and" (also what an absent
    # key means, so every filter saved before it keeps its results) or "or".
    # cardJoin (#1309) is additive and optional: "and" (the default, also what
    # an absent key means) or "or", how the card filter dimensions combine.
    # Search and lane filters always AND. Mirrored in
    # frontend/src/utils/filterCards.ts (pinned by filter_state_keys.json).
    _CARD_JOIN_VALUES = {"and", "or"}
    # dueRange (#2742) is additive and optional: the Due date Custom range,
    # {from?, to?} inclusive YYYY-MM-DD bounds, matched client-side on
    # Card.due_date. A separate key rather than a new dueDate value, so an
    # older client reads a saved range as "no due-date filter". Mirrored in
    # frontend/src/utils/dueRangeFilter.ts (pinned by filter_state_keys.json).
    _DUE_RANGE_KEYS = {"from", "to"}
    # entryFilter (#2656) is additive and optional: "unmet" or "overridden",
    # the board's Entry requirements facet, matched client-side. Mirrored in
    # frontend/src/utils/entryFilter.ts (pinned by filter_state_keys.json).
    _ENTRY_FILTER_VALUES = {"unmet", "overridden"}
    # plannedFilter (#2550) is additive and optional: "hide" or "only" planned
    # children, matched client-side on the card's own planned state. Mirrored
    # in frontend/src/utils/plannedFilter.ts (pinned by filter_state_keys.json).
    _PLANNED_FILTER_VALUES = {"hide", "only"}
    # parentFilter (#2209) is additive and optional: "any", "none" or one
    # parent card id, matched client-side on Card.parent. The id is never
    # resolved here: the client names only parents the viewer can open, and a
    # saved id that names any other card matches nothing on the board. The
    # bound is mirrored in frontend/src/utils/parentFilter.ts.
    _PARENT_FILTER_WORDS = {"any", "none"}
    # parentLaneFilter (#2370) is additive and optional: one lane id on a
    # parent board, matched client-side on Card.parent.swimlane_id. Never
    # resolved here, for the same reason as parentFilter; same id bound.
    _PARENT_FILTER_MAX_ID = 2**31 - 1
    # subColumnIds / trackStates (#2367) are additive and optional: show only
    # cards in those sub-columns / with a track in one of those states. A
    # filter saved without them still loads. The state enum is mirrored in
    # frontend/src/utils/stageFilter.ts (pinned by filter_state_keys.json).
    _STAGE_FILTER_MAX_ITEMS = 50
    _TRACK_STATES = {"done", "open", "not_applicable"}
    # Bounds keep a user-controlled JSON blob small; checked before any
    # per-item work so an oversized payload fails fast.
    _CF_MAX_ENTRIES = 50
    _CF_MAX_VALUES = 50
    _CF_MAX_STRING = 500
    _CF_KINDS_EQUALS = {"number", "date"}
    # #2357 — operators a number entry may carry, additive-only and mirrored in
    # frontend/src/utils/numberFilter.ts (pinned by filter_state_keys.json).
    # An absent op means "eq". There is no gte/lte: "at least"/"at most" are a
    # "between" with one bound left empty.
    _CF_NUMBER_OPS = {"eq", "between", "empty", "not_empty"}
    _CF_KINDS_VALUES = {"choice", "multi_choice"}
    # #1847 — operators for the other custom-field kinds, on the #2357 model:
    # additive, an absent op is the legacy meaning (eq / contains / in / any),
    # and every non-legacy op leaves the legacy key empty (equals "", query "",
    # values []) so an older SPA sees an inactive filter, never a wrong one.
    # The operand lives in a new key (min/max/preset, operand, operands).
    # Mirrored in frontend/src/utils/customFieldFilter.ts (pinned by
    # filter_state_keys.json).
    _CF_DATE_OPS = {"eq", "between", "before", "after", "empty", "not_empty", "relative"}
    _CF_DATE_RELATIVE = {"overdue", "today", "next_7", "last_30"}
    _CF_TEXT_OPS = {"contains", "exact", "starts", "empty", "not_empty"}
    _CF_CHOICE_OPS = {"in", "not_in", "empty", "not_empty"}
    _CF_MULTI_OPS = {"any", "all", "none", "empty", "not_empty"}
    # #2653 — dimension filter keys a "choice" entry may carry, additive-only and
    # mirrored in frontend/src/utils/dimensionFilter.ts (pinned by
    # filter_state_keys.json). "not_set" is its own resolution here, unlike the
    # track-state filter, which counts an unset dimension as open.
    _CF_DIMENSION_RESOLUTIONS = {"open", "not_set", "done", "not_applicable"}
    _STATE_V1_DUE_DATE = {"overdue", "today", "this_week", "none"}
    # laneFilter bounds, mirrored in frontend/src/utils/laneFilter.ts. The op
    # enum is additive-only: a new operator is added here and in the client.
    _LANE_MAX_ITEMS = 20
    _LANE_MAX_RULES = 50
    _LANE_MAX_ID = 2**31 - 1
    _LANE_OPS = {"is", "is_not", "between", "contains", "not_contains", "wildcard", "is_set", "is_empty"}
    # #2247: presence operators, valid only on an enum built-in (health_status).
    _LANE_PRESENCE_OPS = {"is_set", "is_empty"}
    # Ops whose operand is one typed string (#2226, #2227).
    _LANE_TEXT_OPS = {"contains", "not_contains", "wildcard"}
    # #2336: built-in swimlane fields a lane rule may name instead of a custom
    # field id. Pinned against filter_state_keys.json (laneBuiltinFields).
    # #3133: "lane" names one swimlane by id (lane names are not unique), as a
    # digit string, with is / is_not only. Evaluated client-side like the rest.
    _LANE_BUILTIN_FIELDS = frozenset({"name", "contact_email", "health_status", "lane"})
    _LANE_ID_OPS = {"is", "is_not"}
    # #2247: enum built-ins and their allowed values. The lane filter reads the
    # lane's effective status (pin, else computed); the values are the stored
    # HealthStatus enum, so an unknown one is rejected here rather than saved
    # as a rule that can never match.
    _LANE_ENUM_BUILTINS = {"health_status": frozenset(HealthStatus.values)}
    _LANE_ENUM_OPS = {"is", "is_not", "is_set", "is_empty"}
    _LANE_JOINS = {"and", "or"}
    _LANE_RULE_KEYS = {"kind", "id", "join", "field", "op", "value", "values", "min", "max"}
    # #2659: a multi-select ``is`` / ``is_not`` rule may name several values in
    # an optional ``values`` list (any-of / none-of). Additive: a one-value rule
    # keeps ``value``. Capped at the most choices a multi-select field may have
    # (100, validate_definition_choices), so ticking every choice always saves; the
    # 64 KB state_json cap bounds the total. Mirrored in laneFilter.ts.
    _LANE_MAX_VALUES = 100
    _LANE_VALUES_OPS = {"is", "is_not"}
    _LANE_GROUP_KEYS = {"kind", "id", "join", "rules"}
    _STATE_V1_PRIORITIES = {"low", "medium", "high", "urgent"}

    # Declared explicitly, rather than left to the auto-generated JSONField,
    # so drf-spectacular publishes an object schema instead of an untyped one
    # (#1294). Documentation only: BoardViewSet.saved_filters never runs this
    # serializer's own validation cycle (it calls validate_state_json()
    # standalone and creates the row directly), so this does not change what
    # is accepted or returned.
    state_json = serializers.DictField(
        help_text=(
            "Serialized FilterState: {search, assigneeIds, labelIds, priorities, dueDate, "
            "blockedOnly, customFields, visibleCustomFieldFilterIds, laneFilter, subColumnIds, trackStates, parentFilter, plannedFilter, parentLaneFilter, entryFilter, dueRange, cardJoin, labelJoin}."
        ),
    )

    class Meta:
        model = SavedFilter
        fields = ["id", "name", "state_json", "state_version", "created_at"]
        read_only_fields = ["id", "created_at"]
        extra_kwargs = {
            # Keep state_version optional on write so existing clients that
            # don't know about it still succeed; model default (1) fills in.
            "state_version": {"required": False, "default": 1, "min_value": 1},
        }

    def validate_state_json(self, value):
        """Shape check for v1 FilterState. Rejects unknown keys and wrong
        types. Values inside recognized keys get a light type check only —
        the frontend remains responsible for semantic validity (e.g. that
        an assigneeId corresponds to a real user)."""
        if not isinstance(value, dict):
            raise serializers.ValidationError("state_json must be an object.")

        unknown = set(value.keys()) - self._STATE_V1_KEYS
        if unknown:
            raise serializers.ValidationError(
                f"Unknown keys in state_json: {sorted(unknown)}."
            )

        if "search" in value and not isinstance(value["search"], str):
            raise serializers.ValidationError("state_json.search must be a string.")
        # isinstance before the set lookup: a list/dict is unhashable and would 500.
        if "cardJoin" in value and not (
            isinstance(value["cardJoin"], str) and value["cardJoin"] in self._CARD_JOIN_VALUES
        ):
            raise serializers.ValidationError('state_json.cardJoin must be "and" or "or".')
        if "labelJoin" in value and not (
            isinstance(value["labelJoin"], str) and value["labelJoin"] in self._CARD_JOIN_VALUES
        ):
            raise serializers.ValidationError('state_json.labelJoin must be "and" or "or".')
        if "search" in value:
            self._reject_nul(value["search"], "state_json.search")
        for list_key in ("assigneeIds", "labelIds"):
            if list_key in value:
                items = value[list_key]
                if not isinstance(items, list) or not all(isinstance(x, int) and not isinstance(x, bool) for x in items):
                    raise serializers.ValidationError(
                        f"state_json.{list_key} must be a list of integers."
                    )
        if "priorities" in value:
            prios = value["priorities"]
            if not isinstance(prios, list) or not all(isinstance(p, str) and p in self._STATE_V1_PRIORITIES for p in prios):
                raise serializers.ValidationError(
                    f"state_json.priorities must be a list with values from {sorted(self._STATE_V1_PRIORITIES)}."
                )
        if "dueDate" in value:
            # None is the "no filter" value in the frontend FilterState type;
            # it round-trips through saved presets so we must accept it here.
            if value["dueDate"] is not None and not (isinstance(value["dueDate"], str) and value["dueDate"] in self._STATE_V1_DUE_DATE):
                raise serializers.ValidationError(
                    f"state_json.dueDate must be null or one of {sorted(self._STATE_V1_DUE_DATE)}."
                )
        if "dueRange" in value:
            self._validate_due_range(value["dueRange"])
        if "blockedOnly" in value and not isinstance(value["blockedOnly"], bool):
            raise serializers.ValidationError("state_json.blockedOnly must be true or false.")
        if "subColumnIds" in value:
            ids = value["subColumnIds"]
            if (
                not isinstance(ids, list)
                or len(ids) > self._STAGE_FILTER_MAX_ITEMS
                or not all(isinstance(x, int) and not isinstance(x, bool) for x in ids)
            ):
                raise serializers.ValidationError(
                    f"state_json.subColumnIds must be a list of at most {self._STAGE_FILTER_MAX_ITEMS} integers."
                )
        if "trackStates" in value:
            states = value["trackStates"]
            if (
                not isinstance(states, list)
                or len(states) > len(self._TRACK_STATES)
                or not all(isinstance(s, str) and s in self._TRACK_STATES for s in states)
            ):
                raise serializers.ValidationError(
                    f"state_json.trackStates must be a list with values from {sorted(self._TRACK_STATES)}."
                )
        if "parentFilter" in value:
            pf = value["parentFilter"]
            is_id = isinstance(pf, int) and not isinstance(pf, bool) and 0 < pf <= self._PARENT_FILTER_MAX_ID
            if not is_id and not (isinstance(pf, str) and pf in self._PARENT_FILTER_WORDS):
                raise serializers.ValidationError(
                    'state_json.parentFilter must be "any", "none" or a card id.'
                )
        if "parentLaneFilter" in value:
            pl = value["parentLaneFilter"]
            if not (isinstance(pl, int) and not isinstance(pl, bool) and 0 < pl <= self._PARENT_FILTER_MAX_ID):
                raise serializers.ValidationError("state_json.parentLaneFilter must be a lane id.")
        if "plannedFilter" in value:
            pl = value["plannedFilter"]
            if not (isinstance(pl, str) and pl in self._PLANNED_FILTER_VALUES):
                raise serializers.ValidationError('state_json.plannedFilter must be "hide" or "only".')
        if "entryFilter" in value:
            ef = value["entryFilter"]
            if not (isinstance(ef, str) and ef in self._ENTRY_FILTER_VALUES):
                raise serializers.ValidationError('state_json.entryFilter must be "unmet" or "overridden".')
        if "customFields" in value:
            self._validate_custom_fields(value["customFields"])
        if "laneFilter" in value:
            self._validate_lane_filter(value["laneFilter"])
        if "visibleCustomFieldFilterIds" in value:
            ids = value["visibleCustomFieldFilterIds"]
            if (
                not isinstance(ids, list)
                or len(ids) > self._CF_MAX_ENTRIES
                or not all(isinstance(x, int) and not isinstance(x, bool) for x in ids)
            ):
                raise serializers.ValidationError(
                    "state_json.visibleCustomFieldFilterIds must be a list of at most "
                    f"{self._CF_MAX_ENTRIES} integers."
                )

        return value

    @staticmethod
    def _reject_nul(value, label):
        """Postgres jsonb refuses NUL (\\u0000) with a DataError (500), so reject
        it as a 400. Reuses ``reject_nul_byte``; its ValidationError carries a
        plain string message, which the view flattens to the string ``detail``."""
        reject_nul_byte(value, field_label=label)

    def _validate_due_range(self, rng):
        """#2742 — {from?, to?}, each a real YYYY-MM-DD date. No other key,
        and no ordering rule: a From after To is saved as typed (it matches
        nothing, and the editor says so), like a number "between" whose min
        exceeds its max."""
        err = 'state_json.dueRange must be an object with optional "from" and "to" dates (YYYY-MM-DD).'
        if not isinstance(rng, dict) or set(rng) - self._DUE_RANGE_KEYS:
            raise serializers.ValidationError(err)
        for bound in rng.values():
            # The pattern first: date.fromisoformat also takes "20260301" and
            # ISO week dates ("2026-W09-1"), which the client never writes.
            if not isinstance(bound, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", bound):
                raise serializers.ValidationError(err)
            try:
                datetime.date.fromisoformat(bound)
            except ValueError:
                raise serializers.ValidationError(err) from None

    def _validate_custom_fields(self, cf):
        """Shape check for ``customFields``: {"<field id>": {kind, ...}}.

        Always raises a plain string message (never a dict) because the view
        flattens errors into the string ``detail`` the SPA displays.
        """
        err = serializers.ValidationError
        cap = self._CF_MAX_STRING
        if not isinstance(cf, dict) or len(cf) > self._CF_MAX_ENTRIES:
            raise err(
                f"state_json.customFields must be an object with at most {self._CF_MAX_ENTRIES} entries."
            )
        for key, entry in cf.items():
            if not (isinstance(key, str) and key.isascii() and key.isdigit()):
                raise err("state_json.customFields keys must be numeric field ids.")
            if not isinstance(entry, dict):
                raise err("state_json.customFields values must be objects.")
            kind = entry.get("kind")
            # A list/dict kind is unhashable and would 500 on the set lookups below.
            if not isinstance(kind, str):
                kind = None
            if kind == "text":
                if not isinstance(entry.get("query"), str) or len(entry["query"]) > cap:
                    raise err(f"state_json.customFields text query must be a string of at most {cap} characters.")
                self._reject_nul(entry["query"], "state_json.customFields text query")
                self._validate_text_operator(entry)
            elif kind in self._CF_KINDS_EQUALS:
                if not isinstance(entry.get("equals"), str) or len(entry["equals"]) > cap:
                    raise err(f"state_json.customFields {kind} equals must be a string of at most {cap} characters.")
                self._reject_nul(entry["equals"], f"state_json.customFields {kind} equals")
                if kind == "number":
                    self._validate_number_operator(entry)
                else:
                    self._validate_date_operator(entry)
            elif kind in self._CF_KINDS_VALUES:
                vals = entry.get("values")
                if (
                    not isinstance(vals, list)
                    or len(vals) > self._CF_MAX_VALUES
                    or not all(isinstance(v, str) and len(v) <= cap for v in vals)
                ):
                    raise err(
                        f"state_json.customFields {kind} values must be a list of at most "
                        f"{self._CF_MAX_VALUES} strings of at most {cap} characters."
                    )
                for v in vals:
                    self._reject_nul(v, f"state_json.customFields {kind} values")
                self._validate_dimension_keys(kind, entry)
                self._validate_list_operator(kind, entry)
            else:
                raise err(
                    "state_json.customFields kind must be one of "
                    "['choice', 'date', 'multi_choice', 'number', 'text']."
                )

    def _validate_dimension_keys(self, kind, entry):
        """#2653 — optional ``resolutions``/``unassigned``/``stale`` on a choice
        entry (a dimension field's Resolution, Unassigned and Stale filters).

        Additive: an entry saved before 1.3 is ``{kind, values}`` and still
        passes. Unknown keys on a choice or multi-select entry are ignored, as
        they were before 1.3 (saved filters are a 1.0 public contract, and the
        SPA can re-save a stored entry that carries an extra key). Only a
        malformed value of the three new keys is a 400, and only on ``choice``
        entries; a ``multi_choice`` entry's dimension keys are ignored. The keys
        are not checked against the field: this validator has no board context,
        and the client applies them to dimension fields only.
        """
        err = serializers.ValidationError
        if kind != "choice":
            return
        if "resolutions" in entry:
            res = entry["resolutions"]
            # isinstance before the set lookup: a list or dict item is a 400, not a 500.
            if (
                not isinstance(res, list)
                or len(res) > len(self._CF_DIMENSION_RESOLUTIONS)
                or not all(isinstance(r, str) and r in self._CF_DIMENSION_RESOLUTIONS for r in res)
                or len(set(res)) != len(res)
            ):
                raise err(
                    "state_json.customFields choice resolutions must be a list of distinct values from "
                    f"{sorted(self._CF_DIMENSION_RESOLUTIONS)}."
                )
        for flag in ("unassigned", "stale"):
            if flag in entry and not isinstance(entry[flag], bool):
                raise err(f"state_json.customFields choice {flag} must be true or false.")

    def _validate_number_operator(self, entry):
        """#2357 — optional ``op``/``min``/``max`` on a number entry, on top of the
        ``equals`` string every number entry still carries (an older SPA reads
        only ``equals``; the client writes ``equals: ""`` for every non-eq op so
        that SPA sees an inactive filter rather than a wrong one).

        #3051 — a non-eq op with a non-empty ``equals`` is a 400, as #1847 does
        for date/text/list: a pre-#2357 SPA would apply that ``equals`` as an
        exact match and show a wrong filter. Write-only: a row stored before
        this check still lists unchanged (see docs/adr/0031-saved-filter-number-operators.md,
        "Saved-filter number operators require an empty legacy equals").

        Bounds are opaque strings here — nothing server-side applies a card
        filter, so the client decides what a non-numeric bound means. A min
        greater than max is a valid (empty-result) filter, not a 400.
        """
        err = serializers.ValidationError
        op = self._cf_op("number", entry, self._CF_NUMBER_OPS, "eq")
        if op != "eq" and entry["equals"]:
            raise err("state_json.customFields number equals must be empty unless op is eq.")
        self._validate_operand_strings("number", entry, ("min", "max"))
        # Whitespace-only counts as blank, matching the client's finiteBound.
        if op == "between" and not (entry.get("min", "").strip() or entry.get("max", "").strip()):
            raise err("state_json.customFields number between needs a min or a max.")

    def _cf_op(self, kind, entry, ops, default):
        """The entry's ``op`` (``default`` when absent), or a 400 when it is not
        in ``ops``. Type-checked before the set lookup: a list/dict op is
        unhashable and would 500."""
        op = entry.get("op", default)
        if not isinstance(op, str) or op not in ops:
            raise serializers.ValidationError(
                f"state_json.customFields {kind} op must be one of {sorted(ops)}."
            )
        return op

    def _validate_operand_strings(self, kind, entry, keys):
        """Each present key in ``keys`` is a string of at most ``_CF_MAX_STRING``
        characters with no NUL (#2357 min/max, #1847 date bounds, preset and
        text operand). Opaque otherwise: nothing server-side applies a card
        filter, so the client decides what a malformed bound means (it treats
        one as absent)."""
        cap = self._CF_MAX_STRING
        for key in keys:
            if key not in entry:
                continue
            value = entry[key]
            if not isinstance(value, str) or len(value) > cap:
                raise serializers.ValidationError(
                    f"state_json.customFields {kind} {key} must be a string of at most {cap} characters."
                )
            self._reject_nul(value, f"state_json.customFields {kind} {key}")

    def _validate_date_operator(self, entry):
        """#1847 — optional ``op``/``min``/``max``/``preset`` on a date entry.
        An absent op means "eq" (the legacy ``equals`` match). Required operands
        are checked so a saved filter can never be an always-inactive shell:
        between needs a bound, before needs max, after needs min (both
        exclusive, kept in their own slot rather than rewritten to an inclusive
        between, so the chip reads back what the user picked), and relative
        needs a known preset."""
        err = serializers.ValidationError
        op = self._cf_op("date", entry, self._CF_DATE_OPS, "eq")
        self._validate_operand_strings("date", entry, ("min", "max", "preset"))
        # The legacy ``equals`` is what an older SPA reads: a new operator that left
        # it filled would show that SPA a wrong "on <date>" filter.
        if op != "eq" and entry["equals"]:
            raise err("state_json.customFields date equals must be empty unless op is eq.")
        lo = entry.get("min", "").strip()
        hi = entry.get("max", "").strip()
        if op == "between" and not (lo or hi):
            raise err("state_json.customFields date between needs a min or a max.")
        if op == "before" and not hi:
            raise err("state_json.customFields date before needs a max.")
        if op == "after" and not lo:
            raise err("state_json.customFields date after needs a min.")
        if op == "relative" and entry.get("preset") not in self._CF_DATE_RELATIVE:
            raise err(
                "state_json.customFields date relative preset must be one of "
                f"{sorted(self._CF_DATE_RELATIVE)}."
            )

    def _validate_text_operator(self, entry):
        """#1847 — optional ``op``/``operand`` on a text (or URL) entry. An absent
        op means "contains" (the legacy ``query`` match); exact and starts carry
        their value in ``operand`` with ``query`` left empty."""
        op = self._cf_op("text", entry, self._CF_TEXT_OPS, "contains")
        # Same reason as date ``equals``: an older SPA reads only ``query``.
        if op != "contains" and entry["query"]:
            raise serializers.ValidationError("state_json.customFields text query must be empty unless op is contains.")
        self._validate_operand_strings("text", entry, ("operand",))
        if op in ("exact", "starts") and not entry.get("operand", "").strip():
            raise serializers.ValidationError(f"state_json.customFields text {op} needs an operand.")

    def _validate_list_operator(self, kind, entry):
        """#1847 — optional ``op``/``operands`` on a dropdown/checkbox
        (``choice``) or multi-select (``multi_choice``) entry. An absent op means
        "in" / "any" (the legacy ``values`` match). not_in / all / none carry
        their choices in ``operands`` with ``values`` left empty, so an older
        SPA does not read an exclusion as an inclusion."""
        err = serializers.ValidationError
        cap = self._CF_MAX_STRING
        ops, default = (self._CF_CHOICE_OPS, "in") if kind == "choice" else (self._CF_MULTI_OPS, "any")
        op = self._cf_op(kind, entry, ops, default)
        # Same reason: an older SPA reads only ``values``, so a not_in / all / none entry
        # that left it filled would read as an inclusion.
        if op != default and entry["values"]:
            raise err(f"state_json.customFields {kind} values must be empty unless op is {default}.")
        if "operands" in entry:
            vals = entry["operands"]
            if (
                not isinstance(vals, list)
                or len(vals) > self._CF_MAX_VALUES
                or not all(isinstance(v, str) and len(v) <= cap for v in vals)
            ):
                raise err(
                    f"state_json.customFields {kind} operands must be a list of at most "
                    f"{self._CF_MAX_VALUES} strings of at most {cap} characters."
                )
            for v in vals:
                self._reject_nul(v, f"state_json.customFields {kind} operands")
        if op in ("not_in", "all", "none") and not entry.get("operands"):
            raise err(f"state_json.customFields {kind} {op} needs at least one operand.")

    def _is_lane_id(self, v):
        return isinstance(v, int) and not isinstance(v, bool) and 0 <= v <= self._LANE_MAX_ID

    def _validate_lane_rule(self, rule):
        """One leaf rule of ``laneFilter``. Type checks run before any set
        lookup so an unhashable value is a 400, never a 500."""
        err = serializers.ValidationError
        cap = self._CF_MAX_STRING
        if not isinstance(rule, dict) or rule.get("kind", "rule") != "rule":
            raise err("state_json.laneFilter rules must be rule objects; groups cannot be nested.")
        if not set(rule.keys()) <= self._LANE_RULE_KEYS:
            raise err("state_json.laneFilter rule has unknown keys.")
        if not self._is_lane_id(rule.get("id")):
            raise err("state_json.laneFilter rule id must be a non-negative integer.")
        join = rule.get("join", "and")
        if not (isinstance(join, str) and join in self._LANE_JOINS):
            raise err("state_json.laneFilter join must be 'and' or 'or'.")
        field = rule.get("field")
        # isinstance before the set lookup: a list or dict field is a 400, not a 500.
        # Deliberately no role check for "contact_email" (admin-only, #2336): this
        # validator has no board or role context, a demoted admin's stored state
        # would otherwise become unsavable, saved filters are private to their
        # owner and evaluated client-side, and contact_email is never sent to
        # non-admins, whose clients drop such a rule (pruneLaneFilter).
        builtin = isinstance(field, str) and field in self._LANE_BUILTIN_FIELDS
        if not (field is None or self._is_lane_id(field) or builtin):
            raise err("state_json.laneFilter rule field must be a field id, a built-in field name, or null.")
        op = rule.get("op")
        if not (isinstance(op, str) and op in self._LANE_OPS):
            raise err(f"state_json.laneFilter rule op must be one of {sorted(self._LANE_OPS)}.")
        enum_values = self._LANE_ENUM_BUILTINS.get(field) if builtin else None
        if op in self._LANE_PRESENCE_OPS and enum_values is None:
            raise err(f"state_json.laneFilter rule op {op} is only valid on {sorted(self._LANE_ENUM_BUILTINS)}.")
        if enum_values is not None:
            # An enum built-in takes is / is not over its fixed values, or a
            # presence operator with no operand at all.
            if op not in self._LANE_ENUM_OPS:
                raise err(f"state_json.laneFilter rule on {field} must use one of {sorted(self._LANE_ENUM_OPS)}.")
            if "min" in rule or "max" in rule:
                raise err(f"state_json.laneFilter rule on {field} takes a value, not min or max.")
            if op in self._LANE_PRESENCE_OPS:
                if "value" in rule:
                    raise err(f"state_json.laneFilter {op} rule takes no value.")
            elif "value" in rule and rule["value"] != "" and not (
                isinstance(rule["value"], str) and rule["value"] in enum_values
            ):
                # An absent or "" value is a half-built rule (the popover
                # creates one before a value is picked); text built-ins and
                # custom dropdowns save those too, and the client ignores it.
                raise err(f"state_json.laneFilter rule on {field} needs a value of {sorted(enum_values)}.")
        elif field == "lane":
            # #3133: is / is not over one lane id. "" is a half-built rule, as above.
            if op not in self._LANE_ID_OPS or "min" in rule or "max" in rule or "values" in rule:
                raise err(f"state_json.laneFilter rule on lane must use one of {sorted(self._LANE_ID_OPS)} and one value.")
            v = rule.get("value", "")
            if not (isinstance(v, str) and (v == "" or (len(v) <= 10 and v.isascii() and v.isdigit() and self._is_lane_id(int(v))))):
                raise err("state_json.laneFilter rule on lane needs a lane id as a string of digits.")
        elif builtin and (op == "between" or "min" in rule or "max" in rule):
            # Text built-ins: no range operator or bounds.
            raise err(f"state_json.laneFilter rule on {field} takes a text operator and a value, not between, min or max.")
        for key in ("value", "min", "max"):
            if key in rule:
                v = rule[key]
                if not isinstance(v, str) or len(v) > cap:
                    raise err(f"state_json.laneFilter rule {key} must be a string of at most {cap} characters.")
                self._reject_nul(v, f"state_json.laneFilter rule {key}")
        if "values" in rule:
            self._validate_lane_rule_values(rule, field, op)
        if op in self._LANE_TEXT_OPS:
            # #2226/#2227: a text match has one operand, the value string (the
            # cap above bounds it); range bounds would be silently ignored.
            if not isinstance(rule.get("value"), str):
                raise err(f"state_json.laneFilter {op} rule needs a string value.")
            if "min" in rule or "max" in rule:
                raise err(f"state_json.laneFilter {op} rule takes a value, not min or max.")

    def _validate_lane_rule_values(self, rule, field, op):
        """#2659 — ``values`` on a multi-select rule: 1 to _LANE_MAX_VALUES
        non-empty strings, each bounded like ``value``. The validator has no
        board context, so like ``value`` on a custom field it checks the
        shape, not that each entry is one of the field's choices; the client
        matches whole entries, so an unknown one simply matches no lane. It
        only fits ``is`` / ``is_not`` on a custom field id and is never mixed
        with ``value``, ``min`` or ``max``, so a rule has one reading."""
        err = serializers.ValidationError
        cap = self._CF_MAX_STRING
        values = rule["values"]
        if not isinstance(values, list) or not 1 <= len(values) <= self._LANE_MAX_VALUES:
            raise err(f"state_json.laneFilter rule values must be a list of 1 to {self._LANE_MAX_VALUES} strings.")
        for v in values:
            if not isinstance(v, str) or v == "" or len(v) > cap:
                raise err(f"state_json.laneFilter rule values must be non-empty strings of at most {cap} characters.")
            self._reject_nul(v, "state_json.laneFilter rule values")
        if not self._is_lane_id(field) or op not in self._LANE_VALUES_OPS:
            raise err("state_json.laneFilter rule values is only valid with is or is_not on a swimlane field id.")
        if "value" in rule or "min" in rule or "max" in rule:
            raise err("state_json.laneFilter rule values cannot be combined with value, min or max.")

    def _validate_lane_filter(self, lf):
        """Shape check for ``laneFilter`` (#2205): {"items": [rule | group],
        "hideUnmatched"?: bool} (#2214),
        groups one level deep, bounded counts. Messages are plain strings
        because the view flattens errors into the string ``detail``."""
        err = serializers.ValidationError
        # ``hideUnmatched`` (#2214) is an optional bool beside ``items``: a setting
        # on the lane filter ("hide lanes with no matching cards"), not a rule.
        # Any other key is still rejected, and ``items`` stays required.
        if not isinstance(lf, dict) or "items" not in lf or not set(lf.keys()) <= {"items", "hideUnmatched"}:
            raise err("state_json.laneFilter must be an object with an items list.")
        if "hideUnmatched" in lf and not isinstance(lf["hideUnmatched"], bool):
            raise err("state_json.laneFilter hideUnmatched must be true or false.")
        items = lf["items"]
        if not isinstance(items, list) or len(items) > self._LANE_MAX_ITEMS:
            raise err(f"state_json.laneFilter items must be a list of at most {self._LANE_MAX_ITEMS} entries.")
        total = 0
        for item in items:
            if isinstance(item, dict) and item.get("kind") == "group":
                if not set(item.keys()) <= self._LANE_GROUP_KEYS:
                    raise err("state_json.laneFilter group has unknown keys.")
                if not self._is_lane_id(item.get("id")):
                    raise err("state_json.laneFilter group id must be a non-negative integer.")
                join = item.get("join", "and")
                if not (isinstance(join, str) and join in self._LANE_JOINS):
                    raise err("state_json.laneFilter join must be 'and' or 'or'.")
                rules = item.get("rules")
                if not isinstance(rules, list):
                    raise err("state_json.laneFilter group rules must be a list.")
                total += len(rules)
                if total > self._LANE_MAX_RULES:
                    break
                for rule in rules:
                    self._validate_lane_rule(rule)
            else:
                total += 1
                if total > self._LANE_MAX_RULES:
                    break
                self._validate_lane_rule(item)
        if total > self._LANE_MAX_RULES:
            raise err(f"state_json.laneFilter may hold at most {self._LANE_MAX_RULES} rules.")


# ---------------------------------------------------------------------------
# Public (unauthenticated) share-link serializers
# ---------------------------------------------------------------------------

class PublicAssigneeSerializer(serializers.Serializer):
    """Minimal user representation for public board views — display_name only.

    Intentionally omits id, username, and email to prevent PII leakage on
    publicly accessible share-link endpoints.
    """
    display_name = serializers.CharField()


class PublicCardSerializer(serializers.ModelSerializer):
    """Read-only card representation for public share-link views.

    Excludes comments, movement history, attachments, and any field that
    could expose PII or sensitive board-internal data.

    Requires the card queryset to be built via PublicBoardSerializer.get_cards()
    which sets up the necessary prefetches (checklist_items), the last-move
    annotations (#1883) and
    select_related(board) so that no per-card queries are issued.
    """
    # ParkedLabelListSerializer (#1333, same pattern CardSerializer/
    # CardQuerySerializer use, #1223/#1212) reads the to_attr list
    # PublicBoardSerializer.get_cards() parks the labels on, instead of a
    # plain LabelSerializer(many=True) resolving to the M2M manager and
    # calling .all() on it once per card on every anonymous page view.
    labels = ParkedLabelListSerializer(child=LabelSerializer(), read_only=True)
    # allow_null=True (#1192): Card.assignee is a SET_NULL FK with null=True —
    # an unassigned card is the common case, and serializes with `assignee: null`.
    # Same declared-nested-field gap as CardCommentSerializer.author.
    # Schema-only: read_only, so nothing about request validation changes.
    assignee = PublicAssigneeSerializer(read_only=True, allow_null=True)
    checklist_total = serializers.SerializerMethodField()
    checklist_done = serializers.SerializerMethodField()
    last_moved_at = serializers.SerializerMethodField()
    last_move_is_creation = serializers.SerializerMethodField()
    is_stale = serializers.SerializerMethodField()
    blocker_count = serializers.SerializerMethodField()

    class Meta:
        model = Card
        # `blocker_count` is included but the relation *list* deliberately is
        # not (#449). The count discloses nothing new: relations are
        # same-board-only, so every blocker is itself a card this payload
        # already serves in full, and the count is a derived fact over data
        # that is on the wire regardless. The relation rows are a different
        # matter — CardRelation carries `created_by` and `created_at`, and this
        # serializer is a deliberate whitelist that excludes actor identity and
        # timestamps (#926, #371). Anonymous visitors get the blocked signal,
        # not who created the link or when.
        fields = [
            "uid", "column", "swimlane", "title", "priority", "labels",
            "due_date", "weight", "position",
            "checklist_total", "checklist_done", "assignee",
            "last_moved_at", "last_move_is_creation", "is_stale", "blocker_count",
            # Index of the card's sub-column in a gated stage (#1102); the
            # public column payload already exposes the sub-column names.
            "gates_passed",
        ]
        read_only_fields = ["gates_passed"]

    # checklist_items are parked with to_attr by get_cards() below (the newest
    # movement comes from annotations, #1883) and read through the same _card_* accessors as CardSerializer
    # (#1212) — see the "Parked prefetches" comment above _card_checklist_items().

    def get_checklist_total(self, obj) -> int:
        # len() on the prefetched rows uses memory; .count() would query.
        return len(_card_checklist_items(obj))

    def get_checklist_done(self, obj) -> int:
        return sum(1 for item in _card_checklist_items(obj) if item.is_checked)

    def get_blocker_count(self, obj) -> int:
        # Same helper as CardSerializer so the authenticated and anonymous
        # boards cannot disagree about which blockers count (#449).
        return _blocker_count(obj)

    @extend_schema_field(serializers.DateTimeField(allow_null=True))
    def get_last_moved_at(self, obj):
        return _last_moved_at(obj)

    def get_last_move_is_creation(self, obj) -> bool:
        return _last_move_is_creation(obj)

    def get_is_stale(self, obj) -> bool:
        # PublicBoardSerializer.get_cards() passes one StaleRule for the board
        # and annotates the clock (#926, #2913), so this is Python only. A
        # hand-built queryset without the rule uses the card's own column.
        return _row_is_stale(obj, self.context.get(STALE_RULE_CONTEXT_KEY))


class PublicNumberFormatSerializer(serializers.Serializer):
    """Number format of the field a public computed value reads (#3224).

    Format only: the field's name, type and id are not served. Types and
    nullability mirror the ``CustomFieldDefinition`` model fields.
    """

    number_prefix = serializers.CharField(allow_blank=True)
    number_suffix = serializers.CharField(allow_blank=True)
    number_decimals = serializers.IntegerField(allow_null=True)


class PublicComputedValueLaneSerializer(serializers.Serializer):
    """One swimlane's public value (#3224). Whole lane, no filter."""

    swimlane_id = serializers.IntegerField()
    value = serializers.FloatField(
        allow_null=True,
        help_text="The aggregate, or null when no card in scope has a number. A count is never null.",
    )
    cards = serializers.IntegerField(help_text="Cards in scope in this swimlane.")
    without_number = serializers.IntegerField(
        help_text="Cards in scope with no numeric value for the field.",
    )


class PublicComputedValueSerializer(serializers.Serializer):
    """A swimlane value on the public share body (#3224).

    An explicit allow-list, deliberately not a subclass of the authenticated
    definition or result serializers, so a field added there never reaches
    anonymous viewers (threat model R3). No ids, scope, filter mode,
    placement, grouping or timestamps.
    """

    uid = serializers.CharField()
    label = serializers.CharField()
    aggregate = serializers.ChoiceField(choices=ComputedValueDefinition.Aggregate.choices)
    number_format = PublicNumberFormatSerializer(
        allow_null=True,
        help_text="Null when the value counts cards rather than reading a number field.",
    )
    lanes = PublicComputedValueLaneSerializer(many=True)


class PublicBoardSerializer(serializers.ModelSerializer):
    """Board payload served to unauthenticated share-link visitors.

    Includes only the data required to render the static read-only board grid.
    Excluded: members list, share_token, swimlane contact_email/notes,
    card comments, card movements, column ``policy`` (#1101), and any user
    PK/email fields.
    """
    columns = PublicColumnSerializer(many=True, read_only=True)  # no policy
    swimlanes = PublicSwimlaneSerializer(many=True, read_only=True)  # no contact_email/notes/custom fields
    labels = LabelSerializer(many=True, read_only=True)
    cards = serializers.SerializerMethodField()
    # The card section switches (#2891, owner ruling 2026-12-05): the share
    # page hides what the board hides. Display only and read-only; the cards
    # below keep every stored value, as on the authenticated board payload.
    card_sections = CardSectionsField(read_only=True)
    # Swimlane values a board admin opted into the share link (#3224). Built by
    # ShareBoardView after its gate and passed in context; this field never
    # evaluates, so a serializer built without the context serves [] (#1075).
    computed_values = serializers.SerializerMethodField()

    class Meta:
        model = Board
        # staleness_threshold_days intentionally omitted: it is an internal board
        # configuration value; is_stale is computed server-side so the threshold
        # does not need to be exposed to anonymous share-link visitors.
        fields = [
            "uid", "name", "columns", "swimlanes", "labels", "cards", "card_sections",
            "computed_values",
        ]

    @extend_schema_field(PublicComputedValueSerializer(many=True))
    def get_computed_values(self, obj):
        from .services.public_share import PUBLIC_COMPUTED_VALUES_CONTEXT_KEY

        values = self.context.get(PUBLIC_COMPUTED_VALUES_CONTEXT_KEY) or []
        return PublicComputedValueSerializer(values, many=True).data

    @extend_schema_field(PublicCardSerializer(many=True))
    def get_cards(self, obj):
        # One card-set predicate for the cards and the computed values (#3224
        # R6), called through the module attribute so a patch covers both.
        from .services import public_share

        qs = (
            public_share.public_share_cards(obj)
            .select_related("assignee", "board")
            .prefetch_related(
                # Parked with to_attr, read through _card_labels() via
                # ParkedLabelListSerializer (#1333, mirrors _card_queryset,
                # #1223/#1212).
                Prefetch("labels", to_attr=_PARKED_LABELS),
                # Parked with to_attr, same as _card_queryset (#1212).
                Prefetch("checklist_items", to_attr=_PARKED_CHECKLIST_ITEMS),
                # Shared with _card_queryset so the public board's blocked
                # indicator matches the authenticated one exactly (#449).
                # Without this the public path would issue one COUNT(*) per
                # card through _blocker_count's cold-path fallback.
                _active_blockers_prefetch(),
            )
        )
        # is_stale under the column-entry clock (#2913 AC-3), in Python from
        # the row's annotations with one StaleRule for the board, as on the
        # authenticated board payload (#926): no SQL CASE, which would
        # re-inline the _column_entered_at subquery.
        from .services.staleness import StaleRule

        stale_rule = StaleRule.for_board(obj, timezone.now())
        qs = _annotate_planned_clock(_annotate_column_entered_at(_annotate_last_move(qs)))
        return PublicCardSerializer(qs, many=True, context={STALE_RULE_CONTEXT_KEY: stale_rule}).data


class _StrictBooleanField(serializers.BooleanField):
    """A BooleanField that accepts only JSON ``true``/``false`` (#119).

    DRF's BooleanField also coerces ``"yes"``, ``1``, ``"off"`` and friends.
    The import ``options`` field is a JSON object a client builds on purpose,
    so a non-boolean there is a client bug worth a 400, not a guess.
    """

    def to_internal_value(self, data):
        if not isinstance(data, bool):
            self.fail("invalid", input=data)
        return data


SHIFT_ANCHOR_MAX_YEARS = 10


def shift_today():
    """Today on the import date-shift clock: the UTC date (#1949).

    The one clock for the shift, its default target and its bounds, so a
    target of "today" can never fail the "not in the future" check.
    """
    return timezone.now().date()


def check_shift_anchor(value, name):
    """Bound a date that an import shifts the file's dates from or to (#1452, #1949).

    Shared by the ``shift_dates_from`` and ``shift_dates_to`` options and a
    file's own ``date_anchor`` so they refuse the same values. A future source
    would move dates backward past their anchor; a future target would date
    history and comments after the moment of import; a very old one is almost
    certainly a mistake.
    """
    today = shift_today()
    if value > today:
        raise serializers.ValidationError(f"{name} cannot be in the future.")
    if (today - value).days > SHIFT_ANCHOR_MAX_YEARS * 366:
        raise serializers.ValidationError(
            f"{name} cannot be more than {SHIFT_ANCHOR_MAX_YEARS} years ago."
        )
    return value


class ImportDateAnchorSerializer(serializers.Serializer):
    """Validate a JSON import file's optional top-level ``date_anchor`` (#1949).

    The shipped sample files carry the day their dates were generated around.
    The importer reads it only when the caller sent no ``shift_dates_from``
    and did not turn shifting off, and validates it here, at the boundary,
    with the same rules as the option it stands in for.
    """

    date_anchor = serializers.DateField()

    def validate_date_anchor(self, value):
        return check_shift_anchor(value, "date_anchor")


class ImportOptionsSerializer(serializers.Serializer):
    """Validate the ``options`` field of ``POST /boards/import/`` (#119).

    Every flag is optional and defaults to ``True``, so an absent field or an
    empty object imports everything, exactly as before the field existed.
    Board structure (name, columns, swimlanes) is not a flag: cards need it,
    and a board without it is not a valid import.

    ``comments``, ``checklist`` and ``history`` live on cards, so they depend
    on ``cards``. An omitted dependent follows its parent — ``{"cards": false}``
    alone means "structure and labels only" — but an explicit contradiction
    (``{"cards": false, "comments": true}``) is rejected rather than silently
    resolved one way or the other, because the client clearly meant something
    the server cannot do.
    """

    OPTION_KEYS = ("labels", "cards", "comments", "checklist", "history")
    DEPENDENTS = ("comments", "checklist", "history")

    labels = _StrictBooleanField(default=True)
    cards = _StrictBooleanField(default=True)
    comments = _StrictBooleanField(default=True)
    checklist = _StrictBooleanField(default=True)
    history = _StrictBooleanField(default=True)
    # Sample-board flow (#1452): shift every date in the file by
    # (target - this date), the target being ``shift_dates_to`` or today, so the
    # imported board is dated around that day. When absent, a file's own
    # ``date_anchor`` stands in (#1949); a file without one is not shifted.
    # Omitted from ``options_applied`` unless given or taken from the file.
    shift_dates_from = serializers.DateField(required=False)
    # #1949: a file that carries a top-level ``date_anchor`` (the shipped
    # samples do) is shifted from that anchor by default when
    # ``shift_dates_from`` is absent. ``false`` turns that default off and
    # imports the file's dates as written. Absent by default (so it is not
    # echoed in ``options_applied`` unless sent); absent means ``true``.
    shift_dates = _StrictBooleanField(required=False)
    # #1949: the day the shifted board is dated around. Defaults to today
    # (UTC) when omitted. Used only when a shift happens (an explicit
    # ``shift_dates_from`` or the file's ``date_anchor``); otherwise, and
    # whenever ``shift_dates`` is false, it is ignored.
    shift_dates_to = serializers.DateField(required=False)
    # #1441, JSON only: add the file's ``members`` to the new board, matched by
    # username within the importer's pool (Rule 5), roles capped at member.
    # Opt-in, and absent unless sent so ``options_applied`` is unchanged for
    # existing clients: it adds other people to a board and notifies them.
    import_members = _StrictBooleanField(required=False)

    def validate_shift_dates_from(self, value):
        return check_shift_anchor(value, "shift_dates_from")

    def validate_shift_dates_to(self, value):
        return check_shift_anchor(value, "shift_dates_to")

    def validate(self, attrs):
        initial = self.initial_data if isinstance(self.initial_data, dict) else {}
        unknown = sorted(set(initial) - set(self.fields))
        if unknown:
            raise serializers.ValidationError(
                f"Unknown import option(s): {', '.join(unknown)}."
            )
        # Kept as an ISO string: the resolved options are echoed in the response
        # and embedded in the persisted ``board.created`` event payload, both of
        # which must stay JSON-native.
        if "shift_dates_from" in attrs:
            # "Shift from this date" and "do not shift" cannot both be meant;
            # refused like the cards/dependents contradiction below.
            if attrs.get("shift_dates") is False:
                raise serializers.ValidationError(
                    "Import option shift_dates_from requires 'shift_dates'."
                )
            attrs["shift_dates_from"] = attrs["shift_dates_from"].isoformat()
        if "shift_dates_to" in attrs:
            attrs["shift_dates_to"] = attrs["shift_dates_to"].isoformat()
        if not attrs["cards"]:
            contradictions = [k for k in self.DEPENDENTS if initial.get(k) is True]
            if contradictions:
                raise serializers.ValidationError(
                    f"Import option(s) {', '.join(contradictions)} require 'cards'."
                )
            for key in self.DEPENDENTS:
                attrs[key] = False
        return attrs


class CSVImportOptionsSerializer(ImportOptionsSerializer):
    """``options`` for a CSV import: a CSV row carries no comments, checklist
    items or history, so only ``labels`` and ``cards`` are accepted (#119)."""

    comments = None
    checklist = None
    history = None
    # Dates in a CSV are the user's own; only the sample JSON files shift.
    shift_dates_from = None
    shift_dates = None
    shift_dates_to = None
    # A CSV carries no members (#1441).
    import_members = None
    # #1527: type ``Custom:`` / ``Swimlane Custom:`` columns from their cells
    # instead of always creating ``text`` fields. Opt-in, and absent unless
    # sent (so ``options_applied`` is unchanged for existing clients): a
    # field's type is frozen once it holds values (#1121), so a wrong guess
    # could not be undone after the import. CSV only; the JSON file carries
    # each field's type.
    infer_field_types = _StrictBooleanField(required=False)

    def validate(self, attrs):
        attrs = super().validate(attrs)
        # Reported back in ``import_summary.options_applied`` so a client sees
        # the same five keys for either format; they follow ``cards``.
        for key in self.DEPENDENTS:
            attrs[key] = attrs["cards"]
        return attrs


# ---------------------------------------------------------------------------
# Board invites (#1444)
# ---------------------------------------------------------------------------

#: Expiry choices for an emailed board invite, in days. Default 7.
BOARD_INVITE_EXPIRY_DAYS = (1, 7, 30)


class BoardInviteLinkSerializer(serializers.ModelSerializer):
    """One row of the admin-only ``GET /boards/<id>/invite-links/`` list.

    Never carries the token (only its hash is stored) or anything about the
    address an invite was emailed to: the address itself is not stored, and its
    keyed hash (``recipient_hash``, #1678) is deliberately not a field here.
    """

    # Effective status: a pending invite whose sender was deleted or is no
    # longer a board admin lists as "revoked", matching the join endpoints.
    status = serializers.SerializerMethodField()
    is_expired = serializers.BooleanField(read_only=True)
    # SerializerMethodField for the same reasons as GroupInviteLinkSerializer
    # (#1294 / #1226): created_by is a nullable FK.
    created_by_username = serializers.SerializerMethodField(allow_null=True)
    can_register = serializers.SerializerMethodField(
        help_text=(
            "Advisory: whether a new person could create an account from this "
            "invite under the site's current registration mode, computed at read "
            "time. Always false for an invite that is not pending."
        ),
    )

    class Meta:
        model = BoardInviteLink
        fields = [
            "id", "prefix", "name", "role", "delivery", "created_at", "created_by_username",
            "expires_at", "is_expired", "single_use", "used_at", "status", "can_register",
            # Additive (#439): redemptions so far — the only usage signal a
            # multi-use shareable link has, since it never stamps used_at.
            "use_count",
        ]
        read_only_fields = fields

    def get_created_by_username(self, obj) -> str | None:
        return obj.created_by.username if obj.created_by_id else None

    def get_status(self, obj) -> str:
        from .invites import effective_status

        return effective_status(obj, self.context.get("board"), self.context.get("sender_admin_memo"))

    def get_can_register(self, obj) -> bool:
        from .invites import board_link_can_register

        # An invite nobody can use cannot admit a new account either.
        if self.get_status(obj) != "pending":
            return False
        # The list view passes the board and per-request memos so this stays
        # O(senders), not O(rows), in queries (#1444 perf review).
        return board_link_can_register(
            obj,
            board=self.context.get("board"),
            admits_memo=self.context.get("sender_admits_memo"),
        )


class BoardInviteLinkEmailSerializer(serializers.Serializer):
    """Input for ``POST /boards/<id>/invite-links/send/`` (#1444).

    No free-text message field, like the group and site equivalents: the
    instance's trusted sender address must not carry caller-chosen prose.
    Admin and the moderator flag are not grantable by invite.
    """

    email = InviteEmailField()
    role = serializers.ChoiceField(
        choices=[("member", "Member"), ("collaborator", "Collaborator"), ("viewer", "Viewer")],
        required=False,
        default="member",
    )
    expiry_days = serializers.ChoiceField(
        choices=BOARD_INVITE_EXPIRY_DAYS, required=False, default=7,
    )


class BoardInviteLinkCreateSerializer(serializers.Serializer):
    """Input for ``POST /boards/<id>/invite-links/`` — a shareable link (#439).

    ``expiry_days`` is required and has no "never" option: a shareable board
    link is a bearer credential that may be pasted anywhere, so it must age
    out on its own (group links follow the same rule since #1727, with a
    7-day default instead of a required field). Admin and the moderator flag
    are not grantable by invite.
    """

    name = serializers.CharField(max_length=100, required=False, default="", allow_blank=True)
    role = serializers.ChoiceField(
        choices=[("member", "Member"), ("collaborator", "Collaborator"), ("viewer", "Viewer")],
        required=False,
        default="member",
    )
    expiry_days = serializers.ChoiceField(choices=BOARD_INVITE_EXPIRY_DAYS)
    single_use = serializers.BooleanField(required=False, default=False)


class BoardInviteLinkCreateBadRequestSerializer(serializers.Serializer):
    """Schema-only: the two shapes the create endpoint's 400 can take (#439).

    The cap-reached 400 is ``{detail}``; a field-validation 400 is DRF's
    ``{field: [errors]}`` with no ``detail``. Every property is optional, the
    same reasoning as ``visiban.invite_email.InviteEmailBadRequestSerializer``
    (#731): otherwise schemathesis flags the validation shape as a schema
    violation.
    """

    detail = serializers.CharField(required=False)
    name = serializers.ListField(child=serializers.CharField(), required=False)
    role = serializers.ListField(child=serializers.CharField(), required=False)
    expiry_days = serializers.ListField(child=serializers.CharField(), required=False)
    single_use = serializers.ListField(child=serializers.CharField(), required=False)


class BoardInviteLinkCreateResponseSerializer(BoardInviteLinkSerializer):
    """The create response: the list row plus the raw ``token``, returned once.

    Only the SHA-256 of the token is stored, so this is the single moment the
    link can be copied. Same ``token`` name as the group create response.
    """

    token = serializers.CharField(read_only=True)

    class Meta(BoardInviteLinkSerializer.Meta):
        fields = BoardInviteLinkSerializer.Meta.fields + ["token"]
        read_only_fields = fields


class AdminBoardInviteLinkSerializer(serializers.ModelSerializer):
    """One row of the site-admin ``GET /admin/board-invite-links/`` list (#439).

    Covers every board, emailed and shareable alike. Never carries the token or
    an address. ``status`` is the stored status (the model property), so it
    always agrees with the ORM ``?status=`` filter the rows were paginated by.
    """

    board_id = serializers.IntegerField(read_only=True)
    board_name = serializers.CharField(source="board.name", read_only=True)
    status = serializers.CharField(read_only=True)
    created_by_username = serializers.SerializerMethodField(allow_null=True)
    can_register = serializers.SerializerMethodField(
        help_text=(
            "Advisory: whether a new person could create an account from this "
            "invite under the site's current registration mode, computed at read "
            "time. Always false for an invite that is not pending."
        ),
    )

    class Meta:
        model = BoardInviteLink
        fields = [
            "id", "board_id", "board_name", "role", "delivery", "status", "prefix",
            "expires_at", "created_at", "created_by_username", "single_use", "use_count",
            "can_register",
        ]
        read_only_fields = fields

    def get_created_by_username(self, obj) -> str | None:
        return obj.created_by.username if obj.created_by_id else None

    def get_can_register(self, obj) -> bool:
        from .invites import board_link_can_register_cheap

        return board_link_can_register_cheap(obj, mode=self.context.get("registration_mode"))



class CardGateTransitionSerializer(serializers.ModelSerializer):
    """One gate of a stage passed or reopened (#1102).

    The REST move response, the ``card_moved`` WebSocket event, the MCP
    ``move_card`` tool and the card's gate history all use this one shape
    (security invariant Rule 10). ``card_uid`` / ``card_title`` are the
    snapshots, so a row outlives its card.
    """

    actor = serializers.SerializerMethodField()
    column = serializers.IntegerField(source="column_id", read_only=True, allow_null=True)
    movement = serializers.IntegerField(source="movement_id", read_only=True, allow_null=True)

    class Meta:
        model = CardGateTransition
        fields = [
            "id", "card_uid", "card_title", "column", "column_name", "column_uid",
            "sub_column_name", "sub_column_uid", "kind", "from_index", "to_index",
            "reason", "cause", "movement", "actor", "created_at", "imported_from_username",
        ]
        read_only_fields = fields

    @extend_schema_field({"type": "string", "nullable": True})
    def get_actor(self, obj):
        return obj.actor.username if obj.actor_id else None


_COMPUTED_DEFAULT_LABELS = {
    ComputedValueDefinition.Aggregate.SUM: "{name} total",
    ComputedValueDefinition.Aggregate.AVERAGE: "Average {name}",
    ComputedValueDefinition.Aggregate.MIN: "Lowest {name}",
    ComputedValueDefinition.Aggregate.MAX: "Highest {name}",
    ComputedValueDefinition.Aggregate.COUNT: "{name} count",
}


def default_computed_value_label(aggregate, field):
    """The band label when an admin leaves it empty, e.g. "Seats total" (#1851).

    Derived on the server so API and MCP clients read the same label the band
    shows. Truncated to the 24-character label cap.
    """
    name = field.name if field is not None else "Card"
    template = _COMPUTED_DEFAULT_LABELS.get(aggregate, "{name}")
    return template.format(name=name)[: ComputedValueDefinition.LABEL_MAX_LENGTH]


class ComputedValueDefinitionSerializer(serializers.ModelSerializer):
    """A board's computed value definition (#1851): aggregate, field, scope.

    ``position`` is read-only and changes only through ``reorder``. Every id
    the body names (``field``, ``scope_label``, ``scope_column_ids``,
    ``group_field``) must belong to the board in context, which the view sets;
    without a board in context validation fails rather than skipping the
    ownership checks (#1075).

    ``placement`` is fixed at create (#2664): each placement has its own cap,
    counted at create, so letting a PATCH move a definition between placements
    would walk around both caps. Sending the current value is accepted.
    """

    field = serializers.PrimaryKeyRelatedField(
        queryset=CustomFieldDefinition.objects.all(), allow_null=True, required=False,
        help_text="Card number field the aggregate reads. Required unless aggregate is 'count'.",
    )
    scope_label = serializers.PrimaryKeyRelatedField(
        queryset=Label.objects.all(), allow_null=True, required=False,
        help_text="Label a 'label' card scope counts. Required when card_scope is 'label'.",
    )
    scope_column_ids = serializers.ListField(
        child=serializers.IntegerField(), required=False,
        max_length=ComputedValueDefinition.MAX_SCOPE_COLUMNS,
        help_text="Column ids a 'columns' card scope counts. Required when card_scope is 'columns'.",
    )
    label = serializers.CharField(
        max_length=ComputedValueDefinition.LABEL_MAX_LENGTH, allow_blank=True, required=False,
        help_text="Label on the band, at most 24 characters. Empty derives one, e.g. 'Seats total'.",
    )
    group_field = serializers.PrimaryKeyRelatedField(
        queryset=CustomFieldDefinition.objects.all(), allow_null=True, required=False,
        help_text="Dropdown field whose choices a group_by='field' definition groups by.",
    )
    version = serializers.SerializerMethodField(
        help_text=(
            "Hash of the content the value depends on (calculation, field, card scope, "
            "filter mode, grouping; not the label). The results read carries the same "
            "value for the definition each result was computed for (#3228)."
        ),
    )

    @extend_schema_field(serializers.CharField())
    def get_version(self, obj):
        return definition_version(obj)

    def get_fields(self):
        # Scope the related querysets to the board in context, so an id on
        # another board and an id that does not exist give the same error (no
        # cross-board existence oracle). No board in context: nothing resolves
        # (#1075), and validate() rejects the body anyway.
        fields = super().get_fields()
        board = self.context.get("board")
        if board is None:
            fields["field"].queryset = CustomFieldDefinition.objects.none()
            fields["group_field"].queryset = CustomFieldDefinition.objects.none()
            fields["scope_label"].queryset = Label.objects.none()
        else:
            fields["field"].queryset = CustomFieldDefinition.objects.filter(board=board)
            fields["group_field"].queryset = CustomFieldDefinition.objects.filter(board=board)
            fields["scope_label"].queryset = Label.objects.filter(board=board)
        return fields

    class Meta:
        model = ComputedValueDefinition
        fields = [
            "id", "uid", "position", "label", "aggregate", "field", "card_scope",
            "scope_label", "scope_column_ids", "filter_mode", "placement",
            "group_by", "group_field", "show_on_share_link", "version", "created_at", "updated_at",
        ]
        read_only_fields = ["id", "uid", "position", "version", "created_at", "updated_at"]
        extra_kwargs = {
            "show_on_share_link": {
                "required": False,
                "help_text": (
                    "Show this swimlane value to anyone holding the board's public share "
                    "link. Off by default. Refused on a Summary widget."
                ),
            },
        }

    def validate(self, attrs):
        board = self.context.get("board")
        if board is None:
            # Deny on absent input (#1075): without a board the ownership
            # checks below cannot run, so nothing is valid.
            raise serializers.ValidationError("Board context is required.")
        instance = self.instance

        def current(name, default=None):
            if name in attrs:
                return attrs[name]
            return getattr(instance, name, default) if instance is not None else default

        aggregate = current("aggregate", ComputedValueDefinition.Aggregate.SUM)
        field = current("field")
        if field is not None:
            if field.board_id != board.id:
                raise serializers.ValidationError({"field": "Field not found on this board."})
            if "field" in attrs and field.field_type != CustomFieldDefinition.FieldType.NUMBER:
                raise serializers.ValidationError({"field": "Only number fields can be aggregated."})
        elif aggregate != ComputedValueDefinition.Aggregate.COUNT:
            raise serializers.ValidationError(
                {"field": "A number field is required for this calculation."}
            )

        scope = current("card_scope", ComputedValueDefinition.CardScope.ALL)
        scope_label = current("scope_label")
        if scope_label is not None and scope_label.board_id != board.id:
            raise serializers.ValidationError({"scope_label": "Label not found on this board."})
        if scope == ComputedValueDefinition.CardScope.LABEL and scope_label is None:
            raise serializers.ValidationError({"scope_label": "Choose a label for this scope."})
        if scope != ComputedValueDefinition.CardScope.LABEL and "card_scope" in attrs:
            attrs["scope_label"] = None

        column_ids = current("scope_column_ids", [])
        if "scope_column_ids" in attrs:
            column_ids = list(dict.fromkeys(attrs["scope_column_ids"]))
            # An id past the database integer range would raise OverflowError
            # in the pk__in lookup (a 500); reject it like any foreign id.
            if not all(id_in_db_range(i) for i in column_ids):
                raise serializers.ValidationError(
                    {"scope_column_ids": "Every column must be on this board."}
                )
            found = set(board.columns.filter(pk__in=column_ids).values_list("id", flat=True))
            if len(found) != len(column_ids):
                raise serializers.ValidationError(
                    {"scope_column_ids": "Every column must be on this board."}
                )
            attrs["scope_column_ids"] = column_ids
        if scope == ComputedValueDefinition.CardScope.COLUMNS and not column_ids:
            raise serializers.ValidationError(
                {"scope_column_ids": "Choose at least one column for this scope."}
            )
        if scope != ComputedValueDefinition.CardScope.COLUMNS and "card_scope" in attrs:
            attrs["scope_column_ids"] = []

        self._validate_grouping(attrs, board, current)

        label = current("label", "")
        if not (label or "").strip():
            attrs["label"] = default_computed_value_label(aggregate, field)
        else:
            attrs["label"] = label.strip()
        return attrs

    def _validate_grouping(self, attrs, board, current):
        """Placement and grouping rules (#2664)."""
        Placement = ComputedValueDefinition.Placement
        GroupBy = ComputedValueDefinition.GroupBy
        instance = self.instance
        if instance is not None and "placement" in attrs and attrs["placement"] != instance.placement:
            raise serializers.ValidationError(
                {"placement": ["The placement cannot change. Remove this value and add a new one."]}
            )
        placement = current("placement", Placement.SWIMLANE)
        # Summary widgets are never served on a share link (#3224, owner
        # decision 4; #3227 tracks them). Refused rather than stored, so a
        # widget is not published silently the day that lands.
        if placement == Placement.SUMMARY and current("show_on_share_link", False):
            raise serializers.ValidationError(
                {"show_on_share_link": "Summary widgets are not shown on share links."}
            )
        group_by = current("group_by", GroupBy.SWIMLANE)
        if placement == Placement.SWIMLANE and group_by != GroupBy.SWIMLANE:
            raise serializers.ValidationError(
                {"group_by": "Swimlane values are always grouped by swimlane."}
            )
        group_field = current("group_field")
        if group_by == GroupBy.FIELD:
            if group_field is None:
                raise serializers.ValidationError(
                    {"group_field": "Choose a dropdown field to group by."}
                )
            if group_field.board_id != board.id:
                raise serializers.ValidationError({"group_field": "Field not found on this board."})
            # Type checked only when the request names the field: a field
            # retyped later keeps its widget, which then has no groups.
            if (
                "group_field" in attrs
                and group_field.field_type != CustomFieldDefinition.FieldType.DROPDOWN
            ):
                raise serializers.ValidationError(
                    {"group_field": "Only dropdown fields can group values."}
                )
        elif "group_by" in attrs or "group_field" in attrs:
            # Only a request that touches the grouping clears the field: a
            # label-only PATCH validated before a concurrent regroup commits
            # must not null the field that regroup set (it saves after
            # ``refresh_from_db`` under the lock).
            attrs["group_field"] = None


class ComputedValueLaneResultSerializer(serializers.Serializer):
    """One swimlane's value for one definition. Schema only; built by the service."""

    swimlane_id = serializers.IntegerField()
    value = serializers.FloatField(
        allow_null=True,
        help_text="The aggregate, or null when no card in scope has a number (shown as an em dash). A count is never null.",
    )
    cards = serializers.IntegerField(help_text="Cards in scope in this swimlane.")
    without_number = serializers.IntegerField(
        help_text="Cards in scope with no numeric value for the field; left out of the aggregate.",
    )


class ComputedValueGroupResultSerializer(serializers.Serializer):
    """One group's value for one definition (#2664). Schema only; built by the service."""

    kind = serializers.ChoiceField(
        choices=["swimlane", "column", "choice", "other", "none"],
        help_text=(
            "'swimlane' or 'column' (id set), 'choice' (one dropdown choice), "
            "'other' (stored values that are no longer choices) or 'none' (no value)."
        ),
    )
    id = serializers.IntegerField(allow_null=True, help_text="Swimlane or column id; null otherwise.")
    choice = serializers.CharField(allow_null=True, help_text="The dropdown choice; null otherwise.")
    value = serializers.FloatField(
        allow_null=True,
        help_text="The aggregate, or null when no card in scope has a number. A count is never null.",
    )
    cards = serializers.IntegerField(help_text="Cards in scope in this group.")
    without_number = serializers.IntegerField(
        help_text="Cards in scope with no numeric value for the field; left out of the aggregate.",
    )


class ComputedValueResultSerializer(serializers.Serializer):
    """One definition's values per swimlane and per group (#1851, #2664). Schema only."""

    id = serializers.IntegerField()
    uid = serializers.CharField()
    version = serializers.CharField(
        help_text=(
            "The definition `version` these values were computed for (#3228). A client "
            "shows them only under a definition with the same `version`."
        ),
    )
    shown_only = serializers.BooleanField(
        help_text="True when the value counts only the shown cards the request named.",
    )
    lanes = ComputedValueLaneResultSerializer(many=True)
    group_by = serializers.ChoiceField(
        choices=ComputedValueDefinition.GroupBy.choices,
        help_text="What ``groups`` is broken down by.",
    )
    groups = ComputedValueGroupResultSerializer(
        many=True,
        help_text=(
            "One entry per swimlane or column in board order, or per dropdown "
            "choice in the field's order, then 'other' and 'none' when they "
            "have cards. Empty when the group field is no longer a dropdown."
        ),
    )


# ---------------------------------------------------------------------------
# Weight limits when weight is turned off (#2894)
# ---------------------------------------------------------------------------


class WeightLimitItemSerializer(serializers.Serializer):
    """One column or lane weight limit and its card-count proposal (#2894)."""

    kind = serializers.ChoiceField(choices=["column", "swimlane"])
    uid = serializers.CharField()
    name = serializers.CharField()
    weight_limit = serializers.IntegerField(allow_null=True)
    wip_limit = serializers.IntegerField(allow_null=True)
    average_weight = serializers.FloatField(allow_null=True, help_text=(
        "Average weight of the open cards with a weight above 0 that this limit counts, "
        "to one decimal; null when there are none on the board either."
    ))
    average_source = serializers.ChoiceField(choices=["own", "board", "none"], help_text=(
        "own: this column's or lane's cards; board: none here, so the board's average; "
        "none: no weighted card on the board, so an average of 1."
    ))
    proposed_wip_limit = serializers.IntegerField(help_text="ceil(weight_limit / average), at least 1.")
    keeps_wip_limit = serializers.BooleanField(help_text=(
        "True when a WIP limit is already set: switching to card counts keeps it."
    ))
    # Computed from the WIP mode the placement checks apply to this row
    # (_column_limit_modes / _swimlane_limit_modes): the switch never changes
    # WIP enforcement, so the admin is told when the card count it sets (or
    # keeps) will not refuse anything, or will refuse even a forced admin move.
    card_count_enforced = serializers.BooleanField(help_text=(
        "True when this row's card-count limit (the one the switch sets, or the WIP limit it "
        "keeps) is enforced: a column on a board with WIP limits (soft or hard) on, or a lane "
        "with its own limit_enforcement or inheriting such a board. False means the card "
        "count is informational: nothing refuses a move by it."
    ))
    card_count_hard = serializers.BooleanField(help_text=(
        "True when that card-count limit is a hard limit (enforce_wip_hard, or a lane whose "
        "own limit_enforcement is hard): even an admin cannot override it, unlike a weight limit."
    ))


class WeightLimitsStateSerializer(serializers.Serializer):
    limits = WeightLimitItemSerializer(many=True, help_text=(
        "The weight limits the offered outcome acts on: the ones enforced now, or, while "
        "the limits are switched to card counts, the ones a restore enforces again."
    ))
    active = serializers.BooleanField(help_text="Whether any weight limit is enforced right now.")
    restorable = serializers.BooleanField(help_text=(
        "Whether the weight limits were switched to card counts and a restore enforces "
        "at least one of them again."
    ))


class WeightLimitsActionSerializer(serializers.Serializer):
    action = serializers.ChoiceField(choices=["card_counts", "remove", "restore"])


class ClearExampleCardsResultSerializer(serializers.Serializer):
    """Response of ``POST /boards/{id}/clear-example-cards/`` (#970)."""

    deleted_card_uids = serializers.ListField(child=serializers.CharField(), help_text=(
        "Example cards deleted by this request, archived ones included."
    ))
    kept_card_uids = serializers.ListField(child=serializers.CharField(), help_text=(
        "Example cards kept because someone put their own work in them. They are ordinary cards now."
    ))


class WeightLimitsResultSerializer(serializers.Serializer):
    action = serializers.ChoiceField(choices=["card_counts", "remove", "restore"])
    limits = WeightLimitItemSerializer(many=True, help_text=(
        "The limits the action acted on, as they were before it, with their proposals."
    ))
    board = BoardSerializer()


class JsonIdField(serializers.IntegerField):
    """An id from a JSON body: a JSON integer only (see ``is_json_id``)."""

    def __init__(self, **kwargs):
        super().__init__(min_value=0, **kwargs)

    def to_internal_value(self, data):
        if not is_json_id(data):
            self.fail("invalid")
        return data


# My view, a user's own swimlane order (#2705). Bounds on what one row may store.
LANE_VIEW_MAX_LANES = 2000
LANE_VIEW_MAX_PINS = 200
# The keys frontend/src/utils/laneSort.ts (KEY_RE) reads from the board URL.
LANE_SORT_KEY_PATTERN = r"^(name|health|card_count|wip|f:[0-9]{1,10}|sum:[0-9]{1,10})$"
_LANE_SORT_KEY_HELP = (
    "`name`, `health`, `card_count`, `wip`, `f:<swimlane field id>` or `sum:<number card field id>`."
)


class LaneViewSortSerializer(serializers.Serializer):
    """The saved sort rule of a My view, as it is returned."""

    key = serializers.CharField(help_text=_LANE_SORT_KEY_HELP)
    reverse = serializers.BooleanField()
    then_by = serializers.CharField(allow_null=True, help_text="Tie-breaker key, or null.")
    empty_first = serializers.BooleanField(help_text="Lanes with no value come first.")
    pins = serializers.ListField(child=serializers.IntegerField(), help_text="Lane ids kept on top.")
    label = serializers.CharField(allow_null=True, help_text=(
        "The field's current name, or the name it had when saved if it was deleted since. "
        "Null for a built-in key and for a field the caller may not read."
    ))
    then_by_label = serializers.CharField(allow_null=True, help_text="As `label`, for `then_by`.")


class LaneViewSerializer(serializers.Serializer):
    """The caller's own My view on one board."""

    is_active = serializers.BooleanField(help_text="False: the caller looks at the board order and keeps this view.")
    # A plain string, not a choice set, which would add an enum component to the schema.
    kind = serializers.CharField(help_text='"sort" or "manual": which of `sort` and `lane_ids` applies.')
    sort = LaneViewSortSerializer(allow_null=True)
    lane_ids = serializers.ListField(child=serializers.IntegerField(), help_text=(
        "The order made by hand. Lanes deleted since are left out; a lane on the board that is "
        "not listed was added since and belongs at the end."
    ))


class BoardOrderChangeSerializer(serializers.Serializer):
    changed_by = serializers.CharField(allow_null=True, help_text="Display name, or null when it is not known.")


class LaneViewStateSerializer(serializers.Serializer):
    """``GET`` and ``PUT /boards/{id}/lane-view/``."""

    view = LaneViewSerializer(allow_null=True)
    board_order_change = BoardOrderChangeSerializer(allow_null=True, help_text=(
        "Set while the view is active and someone else changed the board order since the caller last looked at it."
    ))


class LaneViewSortWriteSerializer(serializers.Serializer):
    """The sort rule in a ``PUT``. Labels are written by the server, so none is read."""

    key = serializers.RegexField(LANE_SORT_KEY_PATTERN, help_text=_LANE_SORT_KEY_HELP)
    reverse = serializers.BooleanField(default=False)
    then_by = serializers.RegexField(LANE_SORT_KEY_PATTERN, allow_null=True, default=None)
    empty_first = serializers.BooleanField(default=False)
    pins = serializers.ListField(child=JsonIdField(), max_length=LANE_VIEW_MAX_PINS, default=list)


class LaneViewWriteSerializer(serializers.Serializer):
    """``PUT /boards/{id}/lane-view/``: a full replace.

    ``is_active``, ``kind`` and the part ``kind`` selects must be sent: a body
    that leaves one out is a 400, never a guess that would clear a saved order.
    """

    is_active = serializers.BooleanField()
    kind = serializers.ChoiceField(choices=["sort", "manual"])
    sort = LaneViewSortWriteSerializer(required=False, allow_null=True)
    lane_ids = serializers.ListField(child=JsonIdField(), max_length=LANE_VIEW_MAX_LANES, required=False)

    def validate(self, attrs):
        if attrs["kind"] == "sort" and attrs.get("sort") is None:
            raise serializers.ValidationError({"sort": "sort is required when kind is sort."})
        if attrs["kind"] == "manual" and "lane_ids" not in attrs:
            raise serializers.ValidationError({"lane_ids": "lane_ids is required when kind is manual."})
        return attrs


class LaneViewSeenSerializer(serializers.Serializer):
    """``POST /boards/{id}/lane-view/seen/``."""

    lanes = serializers.ListField(
        child=JsonIdField(), max_length=LANE_VIEW_MAX_LANES, required=False,
        help_text="New lanes the caller has now seen; they join the end of the order made by hand.",
    )
    board_order = serializers.BooleanField(
        required=False, help_text="True: the caller has now seen the current board order.",
    )

    def validate(self, attrs):
        if "lanes" not in attrs and "board_order" not in attrs:
            raise serializers.ValidationError("Send lanes, board_order or both.")
        return attrs


class LaneOrderSummarySerializer(serializers.Serializer):
    """``GET /boards/{id}/lane-order-summary/``: counts only, never who uses My view."""

    last_changed_by = serializers.CharField(allow_null=True)
    last_changed_at = serializers.DateTimeField(allow_null=True)
    member_count = serializers.IntegerField()
    own_order_count = serializers.IntegerField(help_text="Members whose own lane order is on.")
