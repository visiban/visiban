"""BoardViewSet mixin for summary and analytics actions."""

import dataclasses
import datetime
import json
import logging
import statistics
from collections import Counter
from typing import NamedTuple
from types import SimpleNamespace

from django.db.models import Count, Exists, F, OuterRef, Q
from django.utils import timezone
from django.utils.dateparse import parse_date
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import (
    OpenApiParameter, OpenApiResponse, PolymorphicProxySerializer, extend_schema, inline_serializer,
)
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.renderers import JSONRenderer
from rest_framework import serializers, status

from accounts.serializers import BoardUserSerializer

from ..models import Board, BoardExportLog, BoardMembership, Card, CardMovement, CardRelation
from ..serializers import BoardTimelineEntrySerializer, CardMovementSerializer
from .. import hooks
from ..permissions import GROUP_ANCESTOR_SELECT_RELATED, SITE_ADMIN, analytics_extensions_for_role, get_board_roles
from ..services import flow_grouping, flow_metrics, forecast
from ..services import timeline as timeline_service
from ..services.analytics_admission import AnalyticsAbandoned, AnalyticsTimedOut, analytics_slot, check_deadline
from visiban.exceptions import INVALID_QUERY_PARAM, CodedValidationError
from visiban.request_shape import MAX_DB_INT, OFFSET_QUERY_PARAMETER, parse_offset, query_text
from ._helpers import get_board_for_user

_logger = logging.getLogger(__name__)


# Response schemas for summary/ and analytics/ (#1783). Both actions return a
# hand-built dict, so without these the schema showed the viewset's Board
# serializer, a shape neither has ever returned. Schema only: each mirrors the
# dict the view builds below, field for field, and changes nothing at runtime.
# Per-column maps are keyed by column name.
_BOARD_SUMMARY_RESPONSE = inline_serializer(
    name="BoardSummary",
    fields={
        "swimlanes": inline_serializer(
            name="BoardSummarySwimlane",
            many=True,
            fields={
                "id": serializers.IntegerField(),
                "name": serializers.CharField(),
                "color": serializers.CharField(),
                "total_cards": serializers.IntegerField(),
                "stage_distribution": serializers.DictField(
                    child=serializers.IntegerField(),
                    help_text="Active card count per column, keyed by column name (every column, zeros included).",
                ),
                "velocity_7d": serializers.IntegerField(),
                "velocity_30d": serializers.IntegerField(),
                "active_cards": serializers.IntegerField(),
                "done_30d": serializers.IntegerField(),
                "avg_cycle_days": serializers.FloatField(allow_null=True),
                "blocked_cards": serializers.IntegerField(
                    help_text=(
                        "Active cards in the swimlane (not archived, not in a done column, "
                        "as active_cards) that are blocked, manually or by an active "
                        "blocking relation (the card's `is_blocked`). Additive (#1149)."
                    ),
                ),
            },
        ),
        "extension_panels": serializers.ListField(
            child=serializers.DictField(),
            help_text="Panels from the ANALYTICS_EXTENSIONS hook; empty in OSS.",
        ),
    },
)

class BoardAnalyticsSubColumnMedianSerializer(serializers.Serializer):
    """One per-sub-column median of a heatmap cell (#2764)."""

    median_days = serializers.FloatField(allow_null=True)
    sample_size = serializers.IntegerField()


_BOARD_ANALYTICS_RESPONSE = inline_serializer(
    name="BoardAnalytics",
    fields={
        "days": serializers.IntegerField(),
        "columns": serializers.ListField(child=serializers.CharField()),
        "done_columns": serializers.ListField(child=serializers.CharField()),
        "board_medians": serializers.DictField(
            child=serializers.FloatField(allow_null=True),
            help_text="Median dwell days per active column, keyed by column name. Kept for backward compatibility.",
        ),
        "age_excluded_incomplete_history": serializers.IntegerField(
            help_text=(
                "Added in 1.3 (#2834): cards under the same filters whose current stay Age mode cannot "
                "measure (missing or broken history, or restored from the archive with no record of it), "
                "so they are not mistaken for cards that are not aging. Only live cards outside a done "
                "column count, so the number does not depend on `days`; counted like MCP "
                "`aging_cards`' `excluded_incomplete_history` otherwise."
            ),
        ),
        "swimlanes": inline_serializer(
            name="BoardAnalyticsSwimlane",
            many=True,
            fields={
                "id": serializers.IntegerField(),
                "name": serializers.CharField(),
                "avg_days_per_column": serializers.DictField(
                    child=serializers.FloatField(allow_null=True),
                    help_text="Deprecated: use throughput_avg_days_per_column.",
                ),
                "is_outlier": serializers.DictField(child=serializers.BooleanField()),
                "age_avg_days_per_column": serializers.DictField(child=serializers.FloatField(allow_null=True)),
                "age_is_outlier": serializers.DictField(child=serializers.BooleanField()),
                "throughput_avg_days_per_column": serializers.DictField(
                    child=serializers.FloatField(allow_null=True),
                ),
                "throughput_card_count_per_column": serializers.DictField(child=serializers.IntegerField()),
                "throughput_is_outlier": serializers.DictField(child=serializers.BooleanField()),
                "age_is_warning": serializers.DictField(
                    child=serializers.BooleanField(),
                    help_text=(
                        "Whether the unrounded current-dwell mean is in the warning band: at or above "
                        "stale_warning_pct of the threshold and below the threshold (a threshold of 0 counts as 1 day). Additive (#2306)."
                    ),
                ),
                "throughput_is_warning": serializers.DictField(
                    child=serializers.BooleanField(),
                    help_text=(
                        "Whether the unrounded completed-dwell mean is in the warning band: at or above "
                        "stale_warning_pct of the threshold and below the threshold (a threshold of 0 counts as 1 day). Additive (#2306)."
                    ),
                ),
                "age_heat_level": serializers.DictField(
                    child=serializers.ChoiceField(choices=["ok", "warning", "high"], allow_null=True),
                    help_text=(
                        "The heatmap tier of the unrounded current-dwell mean: `high` at or past the "
                        "threshold, `warning` in the warning band, `ok` below it, null with no mean. A "
                        "threshold of 0 counts as 1 day for every tier. Additive (#2331)."
                    ),
                ),
                "throughput_heat_level": serializers.DictField(
                    child=serializers.ChoiceField(choices=["ok", "warning", "high"], allow_null=True),
                    help_text="The same heatmap tier for the unrounded completed-dwell mean. Additive (#2331).",
                ),
                "throughput_wait_avg_days_per_column": serializers.DictField(
                    child=serializers.FloatField(allow_null=True),
                    help_text=(
                        "Gated stages only (#2360): the mean of the In period visits' time in the stage's "
                        "last sub-column, which counts as wait time (#1102), or 0 in a column that counts it as "
                        "work (`last_sub_column_is_work`, #3493). The mean is over visits with "
                        "a gate record only (#2752), while throughput_avg_days_per_column counts every "
                        "visit, so on a board with history from before the stage had sub-columns the "
                        "two are not a subtraction pair. A stage with no sub-columns is absent. Additive."
                    ),
                ),
                "age_wait_avg_days_per_column": serializers.DictField(
                    child=serializers.FloatField(allow_null=True),
                    help_text=(
                        "The same wait-time mean for current dwell (Age mode), visits with a gate record "
                        "only. Additive (#2360)."
                    ),
                ),
                "throughput_work_avg_days_per_column": serializers.DictField(
                    child=serializers.FloatField(allow_null=True),
                    help_text=(
                        "Gated stages only (#2750): the mean work time (every sub-column not counted as wait) "
                        "of the same In period visits as throughput_wait_avg_days_per_column, so the two "
                        "add up to the mean of the visits with a gate record. A stage with no sub-columns "
                        "is absent. Additive."
                    ),
                ),
                "age_work_avg_days_per_column": serializers.DictField(
                    child=serializers.FloatField(allow_null=True),
                    help_text="The same work-time mean for current dwell (Age mode). Additive (#2750).",
                ),
                "throughput_sub_column_medians": serializers.DictField(
                    child=serializers.DictField(child=BoardAnalyticsSubColumnMedianSerializer()),
                    help_text=(
                        "Gated stages only (#2764): column name, then `sub_column_uid`, to the median of the "
                        "time the In period visits spent in that sub-column (`median_days`, null under 5 "
                        "samples) and `sample_size`. A sub-column with no sample, and a column with none, "
                        "has no entry. Additive."
                    ),
                ),
                "age_sub_column_medians": serializers.DictField(
                    child=serializers.DictField(child=BoardAnalyticsSubColumnMedianSerializer()),
                    help_text=(
                        "The same for current dwell (Age mode): the time the cards in the stage now have "
                        "spent in each sub-column so far. Additive (#2764)."
                    ),
                ),
                "deal_velocity_days": serializers.FloatField(allow_null=True),
                "stalled_cards": inline_serializer(
                    name="BoardAnalyticsStalledCard",
                    many=True,
                    fields={
                        "id": serializers.IntegerField(),
                        "uid": serializers.CharField(),
                        "title": serializers.CharField(),
                        "days_since_move": serializers.IntegerField(
                            help_text="Whole days since the card last moved, floored. Kept an integer for compatibility.",
                        ),
                        "days_since_move_exact": serializers.FloatField(
                            help_text="Days since the card last moved, rounded to 0.1 (#2297).",
                        ),
                        "column_age_days": serializers.FloatField(
                            help_text=(
                                "Days since the card entered its current column (or since its release, for a card "
                                "released from planned, if that is later), rounded to 0.1: what "
                                "stalled is decided on against its column's threshold (#2913). Additive."
                            ),
                        ),
                    },
                ),
                "stalled_cards_total": serializers.IntegerField(
                    required=False,
                    help_text=(
                        "Only with `limit` (#2429): this swimlane's stalled cards before the cut. `limit` "
                        "applies to the stalled cards of all swimlanes shown together and keeps the "
                        "longest-unmoved ones, each list in its usual order."
                    ),
                ),
            },
        ),
        "sub_columns": serializers.DictField(
            child=inline_serializer(
                name="BoardAnalyticsSubColumn",
                many=True,
                fields={
                    "sub_column_uid": serializers.CharField(),
                    "name": serializers.CharField(),
                    "is_wait": serializers.BooleanField(),
                },
            ),
            help_text=(
                "Gated stages only (#2764): column name to its current sub-columns in board order; `is_wait` is "
                "true on the last one, unless the column counts it as work (#3493). `{}` on a board with no gated stage, and when the filters load no "
                "card. Additive."
            ),
        ),
        "stalled_threshold_days": serializers.IntegerField(),
        "staleness_threshold_days": serializers.IntegerField(),
        "stale_warning_pct": serializers.IntegerField(),
        "column_stale_threshold_days": serializers.DictField(
            child=serializers.IntegerField(allow_null=True),
            help_text=(
                "Column name to its effective stale threshold in days (#2913), null for a done or "
                "never-stale column. Each column's tiers, outlier and warning flags and stalled cards use "
                "it; with `stalled_days`, stalled cards use that number instead, except in never-stale "
                "columns. Additive."
            ),
        ),
        "threshold_changes": inline_serializer(
            name="BoardAnalyticsThresholdChange",
            many=True,
            fields={
                "column_name": serializers.CharField(
                    allow_null=True, help_text="Null for the board default.",
                ),
                "changed_at": serializers.DateTimeField(),
                "old_value": serializers.CharField(),
                "new_value": serializers.CharField(),
            },
            help_text=(
                "Changes inside the range to the board default or a not-done column's stale threshold "
                "(#2913), newest first, at most 3. Values use the setting-changes encoding: \"\" board "
                "default, \"14\" days, \"never\" or \"never:14\" never stale. No actor. Additive."
            ),
        ),
        "threshold_changes_total": serializers.IntegerField(
            help_text="All such changes inside the range, before the cut to 3 (#2913). Additive.",
        ),
        "sampled": serializers.BooleanField(
            required=False,
            help_text=(
                "Only with `limit` (#2429): true when a swimlane's `stalled_cards` was cut to it, "
                "or `swimlanes` was (#2548), or the sub-column medians were (#2833)."
            ),
        ),
        "sub_column_medians_truncated": serializers.BooleanField(
            required=False,
            help_text=(
                "Only with `limit` (#2833): true when `throughput_sub_column_medians` and "
                "`age_sub_column_medians` were emptied on the swimlane rows past "
                "`sub_column_medians_row_limit`, so an empty map there may mean cut, not no samples."
            ),
        ),
        "sub_column_medians_row_limit": serializers.IntegerField(
            required=False,
            help_text=(
                "Only with `limit` (#2833): how many swimlane rows keep their sub-column medians, "
                "the rows the `limit` cut ranks first."
            ),
        ),
        "swimlanes_total": serializers.IntegerField(
            required=False,
            help_text=(
                "Only with `limit` (#2548): the swimlane rows before the cut. `limit` also caps "
                "`swimlanes`, keeping the lanes with the most stalled cards, then the most `high` "
                "and `warning` cells, then the most cells with data, in board order."
            ),
        ),
        "blocked": inline_serializer(
            name="BoardAnalyticsBlocked",
            help_text=(
                "Manual blocked time in the `days` window (#1149), by the column each "
                "block started in. Additive."
            ),
            fields={
                "total": inline_serializer(
                    name="BoardAnalyticsBlockedTotal",
                    help_text="Every block in the window, including blocks in deleted columns.",
                    fields={
                        "days": serializers.FloatField(),
                        "seconds": serializers.IntegerField(),
                        "blocks": serializers.IntegerField(),
                    },
                ),
                "days_per_column": serializers.DictField(
                    child=serializers.FloatField(),
                    help_text="Blocked days inside the window per column, keyed by column name (every column, zeros included).",
                ),
                "seconds_per_column": serializers.DictField(
                    child=serializers.IntegerField(),
                    help_text="The same blocked time in whole seconds, for sub-day display.",
                ),
                "blocks_per_column": serializers.DictField(
                    child=serializers.IntegerField(),
                    help_text="Blocks overlapping the window per column, keyed by column name.",
                ),
                "top_reasons": inline_serializer(
                    name="BoardAnalyticsBlockedReason",
                    many=True,
                    fields={
                        "reason": serializers.CharField(),
                        "count": serializers.IntegerField(),
                        "total_days": serializers.FloatField(),
                        "total_seconds": serializers.IntegerField(),
                    },
                ),
                "reason_count": serializers.IntegerField(
                    help_text=(
                        "Distinct reasons before `top_reasons` was cut to 10, as `metrics/blocked`'s "
                        "`reason_count`. Additive (#2788)."
                    ),
                ),
            },
        ),
    },
)

# A bad query parameter answers ``{detail, code}`` with this code (#1825): the
# one 400 shape for bad query parameters across the API (docs/api/index.md,
# "Error responses"), so a client tells "fix your parameter" apart from other
# 400s without parsing the prose in ``detail``.
_INVALID_QUERY_PARAM = "invalid_query_param"

_BAD_QUERY_PARAM_SERIALIZER = inline_serializer(
    name="BoardAnalyticsBadRequest",
    fields={
        "detail": serializers.CharField(),
        "code": serializers.CharField(help_text="Always `invalid_query_param`."),
    },
)

_ANALYTICS_400 = OpenApiResponse(
    description=(
        "`days` or `stalled_days` is not an integer or is out of range, `swimlane_id` or "
        "`label_id` is not a swimlane or label on this board, or `parent_id` is not a parent "
        "you can filter by (`code: invalid_query_param`)."
    ),
    response=_BAD_QUERY_PARAM_SERIALIZER,
)

_ADMISSION_ERROR_SERIALIZER = inline_serializer(
    name="AnalyticsAdmissionError",
    fields={
        "code": serializers.CharField(
            help_text="`analytics_busy` (503), `analytics_timeout` (503) or `analytics_too_large` (422).",
        ),
        "detail": serializers.CharField(),
    },
)

# Every action that replays board history is admitted through analytics_slot
# (#2428); these are its refusals. The bodies are constant.
_ADMISSION_RESPONSES = {
    422: OpenApiResponse(
        description=(
            "The board has more movement history than one request may read on this server "
            "(`ANALYTICS_MAX_MOVEMENTS`; `code: analytics_too_large`). Not retried."
        ),
        response=_ADMISSION_ERROR_SERIALIZER,
    ),
    503: OpenApiResponse(
        description=(
            "No analytics slot came free in time (`ANALYTICS_MAX_CONCURRENT`; `code: analytics_busy`). "
            "Retry after the `Retry-After` seconds. Or the request ran past the server's time limit "
            "(`ANALYTICS_MAX_SECONDS`; `code: analytics_timeout`, no `Retry-After`): try a shorter range."
        ),
        response=_ADMISSION_ERROR_SERIALIZER,
    ),
}


def _analytics_slot(request, board, endpoint):
    """The REST side of the analytics gate (#2428): waits a bounded time for a slot.

    Taken after ``get_board_for_user`` and parameter validation, so a refusal
    is never an answer about a board the caller cannot see.
    """
    return analytics_slot(request.user, board_id=board.pk, endpoint=endpoint, wait=True)


def _rendered(view, request, data):
    """``Response(data)``, finalized and rendered now, inside the caller's slot.

    DRF renders a ``Response`` after the view returns, which for a body built
    inside ``_analytics_slot`` would be after the slot is given back: the JSON
    encoding of a large payload would then run outside both the concurrency
    limit and the deadline. Rendering here keeps it inside. ``dispatch`` then
    finalizes the response again (it only sets the same renderer and headers
    once more), and Django's handler skips a response that is already rendered.
    """
    check_deadline()
    response = view.finalize_response(request, Response(data))
    response.render()
    return response


def _log_dropped_panel(fn, reason):
    # The callable's name and a fixed reason or exception type only: never the
    # panel contents or exception text, which may carry sensitive data.
    _logger.warning(
        "ANALYTICS_EXTENSIONS callable %s.%s dropped (%s)",
        getattr(fn, "__module__", "?"), getattr(fn, "__qualname__", type(fn).__name__), reason,
    )


def _extension_panels(ticket, board, request, role):
    """The summary's ``extension_panels``, run in what is left of the request's time (#3617).

    Panels are optional: the core summary is computed before they run, so time
    spent here must not refuse it. ``ticket`` is the slot's. A panel still
    running at the deadline is dropped when it returns, and the ones after it
    are not called. OSS cannot stop a panel that is running, but each query it
    starts is bounded by the time left (``_DeadlineWrapper``). A client that has
    gone still ends the request.
    """
    # Filtered on the caller's role BEFORE any panel runs (#1826): a panel
    # whose min_role is above it is never called, so it cannot leak data to
    # a viewer by forgetting its own role check. The role is the one
    # get_board_for_user authorized this request with.
    fns = analytics_extensions_for_role(role)
    if not fns:
        return []
    # The core data itself must be on time; only panels may be dropped for it.
    ticket.check_deadline()
    panels = []
    for fn in fns:
        try:
            # Before the call, so nothing runs once the time is used; again
            # after it, so a panel that overran is dropped, never sent late.
            ticket.check_deadline()
            panel = fn(board, request)
            # Validate here, not in the renderer: a NaN/inf or non-serializable
            # value makes DRF's JSONRenderer raise after the view returns, which
            # would 500 the whole summary and lose the swimlane data. The panel
            # is rendered with DRF's own JSONRenderer (same encoder, strict NaN
            # handling and UTF-8 encoding, so a lone surrogate fails here too)
            # and the result parsed back, so it matches what the renderer would
            # emit and a one-shot iterable is not exhausted by validation.
            if not isinstance(panel, dict):
                raise TypeError("panel must be a dict")
            panel = json.loads(JSONRenderer().render(panel))
            ticket.check_deadline()
        except AnalyticsAbandoned:
            raise
        except AnalyticsTimedOut:
            _log_dropped_panel(fn, "time limit")
        except Exception as exc:
            # A statement the database canceled at the deadline raises OperationalError.
            _log_dropped_panel(fn, "time limit" if ticket.remaining() <= 0 else type(exc).__name__)
        else:
            panels.append(panel)
    ticket.allow_finish()
    return panels


_MOVEMENTS_400 = OpenApiResponse(
    description=(
        "`moved_after` or `moved_before` is not an ISO date, `swimlane_id`, `to_column_id`, "
        "`moved_by_id` or `parent_id` is not an integer, `exclude_type` contains a NUL (0x00) character, or "
        "`offset` is above 2^62 (`code: invalid_query_param`)."
    ),
    response=_BAD_QUERY_PARAM_SERIALIZER,
)

# Board timeline page size (#446).
_TIMELINE_DEFAULT_LIMIT = 50
_TIMELINE_MAX_LIMIT = 200

_TIMELINE_400 = OpenApiResponse(
    description=(
        "`since` or `until` is not an ISO date, `actor_id`, `swimlane_id` or `limit` is not an integer, "
        "`limit` is outside 1 to 200, `event_types` names an unknown group, or `cursor` is not a "
        "`next_cursor` this endpoint returned (`code: invalid_query_param`)."
    ),
    response=_BAD_QUERY_PARAM_SERIALIZER,
)

# Signed 64-bit range. An id outside it can never match a row; before this it
# matched nothing or errored, depending on the database, and it is now refused
# as a bad parameter. Ids inside it, including 0 and negatives, were always
# accepted (matching nothing) and stay accepted.
_MIN_ID = -(2**63)
_MAX_ID = 2**63 - 1


def _heatmap_extra_term(board, buffer_cutoff, done_col_ids):
    """The heatmap's ``also_matching`` term: live done cards moved since ``buffer_cutoff``.

    Narrowed the way ``flow_metrics.load_recent_dwell`` narrows its own
    movement term (#2567, #2579). A live card outside a done column is
    already kept by the dwell load's first term, so naming only the done
    columns' cards cannot change the loaded set, and with no done column the
    term has nothing to add (``pk__in=[]`` compiles away inside the ``OR``).
    ``movements_on_board`` gives the subquery the board-scoped, index-only
    path instead of the instance-wide ``moved_at`` range scan.
    """
    if not done_col_ids:
        return Q(pk__in=[])
    return Q(archived_at__isnull=True) & Q(pk__in=flow_metrics.movements_on_board(
        board, card__archived_at__isnull=True, card__column_id__in=done_col_ids,
        moved_at__gte=buffer_cutoff,
    ))


def _invalid_query_param(detail):
    return Response({"detail": detail, "code": _INVALID_QUERY_PARAM}, status=status.HTTP_400_BAD_REQUEST)


def _local_day_start(day, zone):
    """The UTC instant ``day`` opens at in ``zone``, the board's (#2788).

    ``zone`` is ``_movement_day_zone(board)``: the board's ``time_zone``, so
    History's ``moved_after``/``moved_before`` days are the same local days the
    flow metrics bucket in, and a move the cumulative-flow drill lists on a day
    is in History filtered to that day. Built from the local wall clock with
    ``fold=0``, as ``flow_metrics._midnight`` builds a range's days, so a
    daylight-saving day is 23 or 25 hours long.

    ``moved_at__date__gte/lte`` wraps the column in a time-zone cast that cannot
    use an index on ``moved_at`` (#1961); a half-open range on the raw column
    keeps the index. Returns None when the boundary is outside the
    representable range (near ``date.min`` or ``date.max``); the caller then
    omits that bound, which matches every row anyway.
    """
    try:
        return datetime.datetime(day.year, day.month, day.day, tzinfo=zone).astimezone(datetime.timezone.utc)
    except OverflowError:
        return None


def _movement_day_zone(board):
    """The zone History's day filters read: the board's ``time_zone`` (#2788).

    A board with no zone keeps the server's current zone, the boundary these
    filters always had. ``settings.TIME_ZONE`` is UTC, which is also what the
    flow metrics read for a null zone (``flow_metrics.zone_of``), so the two
    agree on every board; keeping the server zone rather than hard-coding UTC
    means a null-zone board's History never changes.
    """
    if getattr(board, "time_zone", None):
        return flow_metrics.zone_of(board)
    return timezone.get_current_timezone()


def _parse_iso_date(value):
    """Return a ``date`` for a ``YYYY-MM-DD`` string, or None if it is not one.

    Uses ``parse_date`` because it is what ``DateField.to_python`` used when the
    raw string went straight to the ORM, so the accepted set (for example
    non-padded ``2026-1-1``) is unchanged. It returns None on a format mismatch
    and raises ValueError for an impossible date such as 2026-02-30.
    """
    try:
        return parse_date(value)
    except ValueError:
        return None


def _parse_id(value):
    """Return an int in the signed 64-bit range for an id query param, or None if it is not one."""
    try:
        parsed = int(value)
    except ValueError:
        return None
    return parsed if _MIN_ID <= parsed <= _MAX_ID else None


# ── Flow metrics (#448, ADR #1532): query validation and response schemas ──

# Bounds a day-loop and the size of a cumulative-flow response.
_MAX_FLOW_RANGE_DAYS = 366
# Far outside any real history, and far enough from date.min and date.max that
# adding or subtracting a range can never overflow into a 500.
_MIN_FLOW_DATE = datetime.date(1970, 1, 1)
_MAX_FLOW_DATE = datetime.date(9000, 1, 1)


class _ListLimitField(serializers.Field):
    """``limit`` (#2429): a positive integer, or ``all`` for no cap (None).

    Absent and ``all`` mean the same thing, the uncapped response every client
    got before 1.3, so a caller that never sends it sees no change.
    """

    default_error_messages = {"invalid": 'Must be a positive integer or "all".'}

    def to_internal_value(self, data):
        if data == "all":
            return None
        try:
            value = int(data)
        except (TypeError, ValueError):
            self.fail("invalid")
        if not 1 <= value <= MAX_DB_INT:
            self.fail("invalid")
        return value

    def to_representation(self, value):
        return value


class _ListLimitMixin(serializers.Serializer):
    """``limit`` (#2429), only on the six endpoints that cap a per-card list.

    Kept off the shared filters on purpose: dwell, cumulative flow, swimlanes
    and blocked have nothing to cap, so a ``limit`` there stays an unknown
    parameter they ignore, exactly as before 1.3, never a 400.
    """

    limit = _ListLimitField(required=False)


class FlowMetricsQuerySerializer(serializers.Serializer):
    """The filters every ``metrics/*`` endpoint accepts, validated at the boundary.

    ``context["board"]`` is required: a swimlane or label id must belong to this
    board, and one that does not gets the same answer as one that does not
    exist, so ids on other boards cannot be probed through it.
    """

    days = serializers.IntegerField(required=False, min_value=1, max_value=365)
    from_date = serializers.DateField(required=False)
    to_date = serializers.DateField(required=False)
    swimlane_id = serializers.IntegerField(required=False, min_value=1, max_value=MAX_DB_INT)
    label_id = serializers.IntegerField(required=False, min_value=1, max_value=MAX_DB_INT)
    # Only one visible parent's children (#2754); see ``validate_parent_id``.
    parent_id = serializers.IntegerField(required=False, min_value=1, max_value=MAX_DB_INT)
    # #3020: leave External blocks out of the blocked figures; see ``_with_block_filter``.
    exclude_external_blocks = serializers.BooleanField(required=False, default=False)

    def _in_bounds(self, value):
        if not _MIN_FLOW_DATE <= value <= _MAX_FLOW_DATE:
            raise serializers.ValidationError("Date is out of range.")
        return value

    validate_from_date = _in_bounds
    validate_to_date = _in_bounds

    def validate_swimlane_id(self, value):
        if not self.context["board"].swimlanes.filter(pk=value).exists():
            raise serializers.ValidationError("Not a swimlane on this board.")
        return value

    def validate_label_id(self, value):
        if not self.context["board"].labels.filter(pk=value).exists():
            raise serializers.ValidationError("Not a label on this board.")
        return value

    def validate_parent_id(self, value):
        """A parent of this board's cards that the caller can open, or the one fixed 400 (#2754).

        Membership in ``flow_grouping.visible_parents``, the set the parent
        list and the Parent breakdown use, is the only check, so a missing id,
        a hidden parent (with or without children here), a card that is not a
        parent, and a parent whose children are on another board all get the
        same message, which never echoes the id. With no ``user`` in the
        context the set is empty and every id is refused (#1075).
        """
        if value not in flow_grouping.visible_parents(self.context["board"], self.context.get("user")):
            raise serializers.ValidationError(flow_grouping.PARENT_NOT_ON_BOARD)
        return value

    def validate(self, attrs):
        return _resolve_date_range(attrs, self.context["board"], has_days="days" in attrs, now=self.context.get("now"))


class GroupedFlowMetricsQuerySerializer(FlowMetricsQuerySerializer):
    """The base filters plus ``group_by`` (#2265), for the four endpoints that break down.

    ``group_by_field_id`` always names a *card* custom field. Every id that is
    not a dropdown or checkbox field on this board, whether it does not exist,
    is on another board, or has another type, gets the same message, so the
    400 says nothing about fields the caller cannot see.
    """

    group_by = serializers.ChoiceField(choices=flow_grouping.GROUP_BY_CHOICES, required=False)
    group_by_field_id = serializers.IntegerField(required=False, min_value=1, max_value=MAX_DB_INT)

    def validate_group_by_field_id(self, value):
        definition = (
            self.context["board"]
            .custom_field_definitions.filter(pk=value, field_type__in=flow_grouping.GROUPABLE_FIELD_TYPES)
            .first()
        )
        if definition is None:
            raise serializers.ValidationError("Not a dropdown or checkbox card field on this board.")
        return definition

    def validate(self, attrs):
        attrs = super().validate(attrs)
        # The field validator returned the definition: hand it on, not refetched.
        definition = attrs.pop("group_by_field_id", None)
        by = attrs.get("group_by")
        if definition is not None and by != flow_grouping.CUSTOM_FIELD:
            raise serializers.ValidationError({"group_by_field_id": "Only with group_by=custom_field."})
        if by == flow_grouping.CUSTOM_FIELD and definition is None:
            raise serializers.ValidationError({"group_by_field_id": "Required with group_by=custom_field."})
        attrs["group_by_field"] = definition
        return attrs


def _resolve_date_range(attrs, board, *, has_days, now=None):
    """Fill in and bound an explicit ``from_date``/``to_date`` range, shared by ``metrics/*`` and ``analytics`` (#3105).

    One rule for both endpoints, so a custom range means the same days on the
    heatmap as on the charts: either end may be omitted (``to_date`` defaults to
    today in the board's zone, ``from_date`` to the default range before it), the
    range is inclusive, at most ``_MAX_FLOW_RANGE_DAYS`` long, and it cannot be
    combined with ``days``. ``now`` is for a caller that must date the range and
    its answer from one moment (the forecast); absent, the clock is read here.
    """
    from_date, to_date = attrs.get("from_date"), attrs.get("to_date")
    if has_days and (from_date or to_date):
        raise serializers.ValidationError("Send either days or from_date/to_date, not both.")
    if from_date or to_date:
        # "Today" in the board's time zone (#2051), the zone date_range reads.
        zone = flow_metrics.zone_of(board)
        to_date = to_date or (now or timezone.now()).astimezone(zone).date()
        from_date = from_date or to_date - datetime.timedelta(days=flow_metrics.DEFAULT_RANGE_DAYS - 1)
        if from_date > to_date:
            raise serializers.ValidationError("from_date must not be after to_date.")
        if (to_date - from_date).days + 1 > _MAX_FLOW_RANGE_DAYS:
            raise serializers.ValidationError(f"The date range must not exceed {_MAX_FLOW_RANGE_DAYS} days.")
        attrs["from_date"], attrs["to_date"] = from_date, to_date
    return attrs


class AnalyticsFilterQuerySerializer(_ListLimitMixin, serializers.Serializer):
    """The optional ``swimlane_id`` / ``label_id`` / ``parent_id`` filters of ``analytics`` (#2280, #2754).

    Validated exactly as on ``metrics/*`` (reusing its validators) so an id on
    another board gets the same 400 as one that does not exist. ``parent_id``
    reuses ``validate_parent_id``, the one ``visible_parents`` membership check,
    so a hidden parent gets the same fixed 400 here as on ``metrics/*``: there
    is no second access check to drift.
    """

    swimlane_id = serializers.IntegerField(required=False, min_value=1, max_value=MAX_DB_INT)
    label_id = serializers.IntegerField(required=False, min_value=1, max_value=MAX_DB_INT)
    parent_id = serializers.IntegerField(required=False, min_value=1, max_value=MAX_DB_INT)
    # #3020: leave External blocks out of the blocked figures; see ``_with_block_filter``.
    exclude_external_blocks = serializers.BooleanField(required=False, default=False)

    # #3105: an explicit range instead of ``days``, validated as on ``metrics/*``.
    from_date = serializers.DateField(required=False)
    to_date = serializers.DateField(required=False)

    validate_swimlane_id = FlowMetricsQuerySerializer.validate_swimlane_id
    validate_label_id = FlowMetricsQuerySerializer.validate_label_id
    validate_parent_id = FlowMetricsQuerySerializer.validate_parent_id
    validate_from_date = FlowMetricsQuerySerializer._in_bounds
    validate_to_date = FlowMetricsQuerySerializer._in_bounds

    def validate(self, attrs):
        attrs = super().validate(attrs)
        # An empty ``days=`` reads as absent here (#2788), so only a value conflicts.
        return _resolve_date_range(attrs, self.context["board"], has_days=bool(self.initial_data.get("days")))


class SwimlaneComparisonQuerySerializer(FlowMetricsQuerySerializer):
    """The period and label filters plus ``group_by_field_id`` for ``metrics/swimlanes`` (#2266).

    It compares swimlanes, so it takes no ``swimlane_id``: the field is removed
    and a stray one is ignored like any unknown parameter. ``group_by_field_id``
    names a *swimlane* custom field ("Group lanes by"); every id that is not a
    dropdown or checkbox swimlane field on this board gets the same message.
    """

    swimlane_id = None
    group_by_field_id = serializers.IntegerField(required=False, min_value=1, max_value=MAX_DB_INT)

    def validate_group_by_field_id(self, value):
        fields = self.context["board"].swimlane_custom_field_definitions.filter(
            pk=value, field_type__in=flow_grouping.GROUPABLE_FIELD_TYPES,
        )
        # An admin-only field's values are hidden from every other role by the
        # swimlane serializers; grouping by one would hand them out as `group`.
        # Same message as a missing field so its existence is not revealed.
        if self.context["role"] not in (BoardMembership.Role.ADMIN, SITE_ADMIN):
            fields = fields.filter(is_admin_only=False)
        definition = fields.first()
        if definition is None:
            raise serializers.ValidationError("Not a dropdown or checkbox swimlane field on this board.")
        return definition


class CappedGroupedFlowMetricsQuerySerializer(_ListLimitMixin, GroupedFlowMetricsQuerySerializer):
    """``metrics/cycle-time`` and ``metrics/wip-age``: the grouped filters plus ``limit`` (#2429)."""


class AttentionQuerySerializer(_ListLimitMixin, FlowMetricsQuerySerializer):
    """``metrics/attention``: the base filters plus ``limit`` (#2429)."""


class ThroughputQuerySerializer(_ListLimitMixin, GroupedFlowMetricsQuerySerializer):
    period = serializers.ChoiceField(choices=["day", "week"], required=False, default="week")


class FlowOverviewQuerySerializer(ThroughputQuerySerializer):
    """``metrics/overview`` (#2426): the filters, ``group_by`` and throughput's ``period``.

    No cumulative-flow ``date``: that drill-down lists every card of the board
    resting in a band that day, so it loads every card (with only the few
    movement rows that decide its placement, #2444) and stays on its own
    endpoint; a stray one is ignored like any unknown parameter.
    """


class ForecastQuerySerializer(FlowMetricsQuerySerializer):
    """``metrics/forecast`` (#1100): the filters and exactly one question, ``cards`` or ``by_date``.

    ``context["now"]`` is required: the caller reads the clock once and dates
    the answer from the same moment, so "tomorrow" cannot turn into today
    between the check here and the simulation.
    """

    cards = serializers.IntegerField(required=False, min_value=1, max_value=forecast.MAX_CARDS)
    by_date = serializers.DateField(required=False)

    def validate(self, attrs):
        now = self.context["now"]  # Read first, so its absence raises for either question.
        attrs = super().validate(attrs)
        if ("cards" in attrs) == ("by_date" in attrs):
            raise serializers.ValidationError("Send exactly one of cards and by_date.")
        if "by_date" in attrs:
            today = now.astimezone(flow_metrics.zone_of(self.context["board"])).date()
            if not 1 <= (attrs["by_date"] - today).days <= forecast.HORIZON_DAYS:
                raise serializers.ValidationError(
                    {"by_date": f"Must be from tomorrow to {forecast.HORIZON_DAYS} days from today."},
                )
        return attrs


class CumulativeFlowQuerySerializer(FlowMetricsQuerySerializer):
    date = serializers.DateField(required=False)
    # ``limit`` (#2779) caps each band's card list on the ``date`` drill-down. It is
    # not a declared field: it is read raw from the query and parsed in ``validate``
    # only with ``date``. The diagram has no list to cap, so a stray ``limit`` there
    # stays an unknown parameter it ignores, as before 1.3, whatever its value (even
    # one a CharField would refuse, such as a NUL), never a 400 (the same rule as
    # ``_ListLimitMixin``).

    validate_date = FlowMetricsQuerySerializer._in_bounds

    def validate(self, attrs):
        attrs = super().validate(attrs)
        raw = self.initial_data.get("limit")
        if raw is not None and attrs.get("date") is not None:
            try:
                attrs["limit"] = _ListLimitField().to_internal_value(raw)
            except serializers.ValidationError as exc:
                raise serializers.ValidationError({"limit": exc.detail}) from exc
        return attrs


class _HeatmapCard(NamedTuple):
    """One card's part of the ``analytics`` heatmap, derived as the flow load analyzes it (#2427, #2451)."""

    id: int
    swimlane_id: int
    position: int
    # ``(column name, clamped days)`` per stay, in the order the frozen
    # avg_days_per_column has always appended them.
    dwells: list
    velocity: float | None
    stalled: dict | None


def _swimlane_row_rank(item):
    """Sort key for ``(index, row)``: most worth reading first (#2548); the cut and the medians cap (#2833) share it."""
    index, sw = item
    levels = [*sw["age_heat_level"].values(), *sw["throughput_heat_level"].values()]
    cells = [*sw["age_avg_days_per_column"].values(), *sw["throughput_avg_days_per_column"].values()]
    return (
        -len(sw["stalled_cards"]),
        -levels.count("high"),
        -levels.count("warning"),
        -sum(v is not None for v in cells),
        index,
    )


# At most this many heatmap rows carry the two sub-column median maps when the
# request has a ``limit`` (#2833). Each median row adds up to ~3.1 KB (1,000
# lanes, 6 gated columns of 4 sub-columns, both modes: 1.56 MiB at ``limit=300``),
# so 100 rows bound that list's worst case (the rest of the Overview is not capped by this).
_SUB_COLUMN_MEDIANS_ROW_CAP = 100


def _cap_sub_column_medians(rows):
    """Empty the two sub-column median maps on all but the most worth-reading rows (#2833).

    Returns whether any row lost a non-empty map. The field shape is unchanged
    (the same keys, an empty object where a row lost them), the rows kept are the
    ones ``_cut_swimlane_rows`` ranks first, and a request without ``limit`` never
    reaches this.
    """
    carrying = [
        (i, sw) for i, sw in enumerate(rows) if sw["throughput_sub_column_medians"] or sw["age_sub_column_medians"]
    ]
    if len(carrying) <= _SUB_COLUMN_MEDIANS_ROW_CAP:
        return False
    for _, sw in sorted(carrying, key=_swimlane_row_rank)[_SUB_COLUMN_MEDIANS_ROW_CAP:]:
        sw["throughput_sub_column_medians"] = {}
        sw["age_sub_column_medians"] = {}
    return True


def _cut_swimlane_rows(rows, limit):
    """At most ``limit`` heatmap rows, the ones most worth reading, in board order (#2548).

    WHY: a heatmap row is about 1.1 KB of per-column maps whatever the lane holds (a split column's sub-column medians add to it, #2764),
    so on a 1,000-swimlane board the rows alone are about 1.1 MB, and a per-card
    cap cannot shrink them. A table of hundreds of rows is not read row by row;
    it is scanned for the red. So the cut keeps the lanes with the most stalled
    cards, then the most over-threshold cells, then the most warning cells, then
    the most cells with any data (both Current and In period count, since the
    mode is the reader's), and an empty lane last. Ties keep board order, so the
    cut is deterministic, and the kept rows stay in board order. Every number
    outside ``swimlanes`` (``board_medians``, ``blocked``) was computed from every
    lane before this runs.
    """
    kept = sorted(sorted(enumerate(rows), key=_swimlane_row_rank)[:limit])
    return [sw for _, sw in kept]


def _heatmap_card(card, rows, *, now, days, period_cutoff, buffer_cutoff, stall_cutoffs, col_id_to_name, done_col_ids, period_end=None):
    """The heatmap's frozen per-card figures from the card's whole history (#2451).

    ``rows`` is every movement of the card in ``(moved_at, id)`` order, from
    the flow service's load. Before #2451 the view read the same rows a
    second time: four per-card SQL annotations (last move, its destination,
    first move, the destination before the buffer) and the movements inside
    a 2x-window buffer. Each is read here off ``rows`` instead, with the same
    order and the same columns (``to_column_id``, the FK, NULL once a column
    is deleted), so every number is unchanged (``analytics_2427_pinned.json``).

    ``period_end`` (#3105) closes a window that ended before ``now`` (an
    explicit ``to_date`` in the past): a stay is cut off there, and velocity
    counts only a card whose last movement falls inside the window. It defaults
    to ``now``, which leaves every rolling-window figure unchanged. Stalled cards
    stay a snapshot of now whatever the window.
    """
    period_end = now if period_end is None else period_end
    last_moved_at = rows[-1].moved_at if rows else None
    last_col_id = rows[-1].to_column_id if rows else None
    first_moved_at = rows[0].moved_at if rows else None
    # The column the card was in when the movement buffer opens (its last
    # movement before the buffer). Seeds the frozen clamped dwell for a column
    # entered before the buffer (#2295). None when it had no earlier movement.
    pre_buffer_col_id = None
    first_in_buffer = len(rows)
    for index, mv in enumerate(rows):
        if mv.moved_at >= buffer_cutoff:
            first_in_buffer = index
            break
        pre_buffer_col_id = mv.to_column_id
    # The 2x analysis-window buffer: all the frozen clamped-dwell logic reads
    # (movements entering just before period_cutoff). Stall detection and
    # velocity use the whole-history figures above.
    movements = rows[first_in_buffer:]
    dwells = []

    # ── Clamped dwell (the frozen avg_days_per_column) ──────────────
    # A column entered before the buffer has no buffered movement of its own:
    # seed it with a leading stand-in dated at the buffer start, whose clamp to
    # period_cutoff gives the in-window dwell. It also covers an archived card
    # with no buffered movements. An active card with none is the
    # long-dwelling case below.
    dwell_moves = movements
    if pre_buffer_col_id is not None and (movements or card.archived_at is not None):
        stand_in = SimpleNamespace(to_column_id=pre_buffer_col_id, moved_at=buffer_cutoff)
        # Leading in-buffer movements into the same column (swimlane-only
        # moves, archived/unarchived rows) continue the stay the stand-in
        # already carries; keeping any would split one visit into several
        # dwell entries. Skip every leading one, not just the first.
        first_other = 0
        while first_other < len(movements) and movements[first_other].to_column_id == pre_buffer_col_id:
            first_other += 1
        dwell_moves = [stand_in, *movements[first_other:]]
    for i, mv in enumerate(dwell_moves):
        col_name = col_id_to_name.get(mv.to_column_id)
        if not col_name:
            continue
        # Done columns are terminal — dwell is not tracked here. The card's
        # clock stops at entry into a done column; counting time spent there
        # would inflate the heatmap with post-completion idle time.
        if mv.to_column_id in done_col_ids:
            continue
        # For archived cards use archived_at as the terminal timestamp so
        # dwell time covers only the active period, not time since archiving.
        exit_ = dwell_moves[i + 1].moved_at if i + 1 < len(dwell_moves) else (card.archived_at or now)
        # Skip movements that ended entirely before the analysis window,
        # and stays that began after it closed (#3105).
        if exit_ <= period_cutoff or mv.moved_at >= period_end:
            continue
        exit_ = min(exit_, period_end)
        effective_entry_clamped = max(mv.moved_at, period_cutoff)
        dwells.append((col_name, (exit_ - effective_entry_clamped).total_seconds() / 86400))

    # ── Long-dwelling cards (no movements in the 2× buffer) ──────────
    # Cards sitting in their current column since before the buffer start
    # still contribute to the deprecated avg_days_per_column: their clamped
    # dwell is exactly ``days`` (entry clamped to period_cutoff, exit = now).
    # The ``last_moved_at is not None`` guard excludes never-moved cards.
    if (
        not movements
        and last_moved_at is not None
        and card.archived_at is None
        and card.column_id not in done_col_ids
    ):
        stale_col_name = col_id_to_name.get(card.column_id)
        if stale_col_name:
            # A custom window (#3105) counts only the part of it that has elapsed; one wholly in the future, nothing.
            span = float(days) if period_end == now and period_cutoff == now - datetime.timedelta(days=days) \
                else (period_end - period_cutoff).total_seconds() / 86400
            if span > 0:
                dwells.append((stale_col_name, span))

    # ── Velocity ──────────────────────────────────────────────────────
    # Only cards whose last movement fell at or after period_cutoff, measured
    # from the card's first-ever movement. A card whose only movement is its
    # creation row has not moved yet: its 0.0 days is no cycle (#2297).
    # Creation is always a card's first movement, so the last one is a
    # creation row only when it is the only one, and it is then also the
    # card's first-ever movement. from_column_id is not a usable test: it
    # goes NULL when a column is deleted, which would drop a real move out.
    velocity = None
    if (
        movements
        and movements[-1].moved_at >= period_cutoff
        and movements[-1].moved_at <= period_end
        and first_moved_at is not None
        and not (len(movements) == 1 and movements[0].moved_at == first_moved_at)
    ):
        velocity = (movements[-1].moved_at - first_moved_at).total_seconds() / 86400

    # ── Stalled detection ────────────────────────────────────────────
    # Cards in done columns are excluded — they have completed the workflow.
    # The last movement's destination and time cover all-time history, so
    # cards stalled before the buffer are still detected correctly.
    stalled = None
    if card.archived_at is None:
        last_col_is_done = last_col_id in done_col_ids or card.column_id in done_col_ids
        # A card with no movement counts from created_at (#2291); a planned
        # child is never stalled and a released one counts from its release,
        # through the helper Needs attention shares (#2554), matching is_stale.
        last_moved = flow_metrics.stall_clock_start(card, last_moved_at or card.created_at)
        # Stalled is the column age against the card's column's cutoff (#2913
        # AC-3, AC-4 m): None for a never-stale or done column.
        age_start = flow_metrics.column_age_start(card)
        stall_cutoff = stall_cutoffs.get(card.column_id)
        if (
            not last_col_is_done and last_moved is not None and age_start is not None
            and stall_cutoff is not None and age_start < stall_cutoff
        ):
            stalled = {
                "id": card.id,
                "uid": card.uid,
                "title": card.title,
                "days_since_move": (now - last_moved).days,
                # The floor above shows a card 7.9 days unmoved as "7" under a
                # 7-day threshold; this one matches Needs attention's
                # unfloored days (#2297).
                "days_since_move_exact": round((now - last_moved).total_seconds() / 86400, 1),
                "column_age_days": round((now - age_start).total_seconds() / 86400, 1),
            }
    return _HeatmapCard(card.id, card.swimlane_id, card.position, dwells, velocity, stalled)


_THRESHOLD_CHANGES_SHOWN = 3


def _threshold_changes(board, columns, *, since, until):
    """``threshold_changes`` and ``threshold_changes_total`` for the heatmap (#2913 AC-6).

    The board default and ``columns`` (the not-done columns the heatmap
    colors) only, changed inside ``[since, until]``, newest first, at most
    three; no actor. One query: the rows of a few settings over at most 365
    days are few.
    """
    from ..models import BoardSettingChange

    names = {f"column:{c.uid}:staleness": c.name for c in columns}
    rows = list(
        BoardSettingChange.objects.filter(
            board_id=board.pk, setting__in=["staleness_threshold_days", *names],
            created_at__gte=since, created_at__lte=until,
        ).order_by("-created_at", "-id").values_list("setting", "created_at", "old_value", "new_value")
    )
    return {
        "threshold_changes": [
            {"column_name": names.get(setting), "changed_at": at, "old_value": old, "new_value": new}
            for setting, at, old, new in rows[:_THRESHOLD_CHANGES_SHOWN]
        ],
        "threshold_changes_total": len(rows),
    }


def _flow_query(serializer_class, request, board, **context):
    """Validated query params, or a 400 in the API-wide bad-parameter shape (#1825)."""
    # ``user`` is read by the parent filter's validator (#2754).
    serializer = serializer_class(data=request.query_params, context={"board": board, "user": request.user, **context})
    if not serializer.is_valid():
        field, errors = next(iter(serializer.errors.items()))
        prefix = "" if field == "non_field_errors" else f"{field}: "
        raise CodedValidationError(INVALID_QUERY_PARAM, f"{prefix}{errors[0]}")
    return serializer.validated_data


def _flow_range(params, now, board):
    """The request's range, its days dated in the board's time zone (#2051; UTC when unset)."""
    zone = flow_metrics.zone_of(board)
    if "from_date" in params:
        return flow_metrics.date_range(params["from_date"], params["to_date"], now=now, zone=zone)
    return flow_metrics.rolling_range(params.get("days", flow_metrics.DEFAULT_RANGE_DAYS), now=now, zone=zone)


def _with_block_filter(flow, params):
    """``flow`` set to leave External blocks out when the request asks (#3020).

    Must run before any section reads the flow: the block rows are read once
    per flow and range and then shared. Absent or false keeps ``flow`` as it
    is, so every existing caller's numbers are unchanged.
    """
    if params.get("exclude_external_blocks"):
        return dataclasses.replace(flow, exclude_external_blocks=True)
    return flow


def _load_range_flow(board, params, now, flow_range):
    """Only the cards that can change a metric inside ``flow_range`` (#2425, see ``can_affect_range``).

    Cost follows the cards live now or active since the range opened, not the
    board's age; the numbers are the same as on a whole-history ``load_board_flow``.
    """
    return _with_block_filter(flow_metrics.load_range_flow(
        board, flow_range, now=now, swimlane_id=params.get("swimlane_id"), label_id=params.get("label_id"),
        parent_id=params.get("parent_id"),
    ), params)


def _grouping(board, params, flow, user):
    """The card group keys for ``group_by``, or None when the request asked for no breakdown.

    ``user`` is the viewer: the parent breakdown (#2754) groups only by parents they can open.
    """
    by = params.get("group_by")
    if by is None:
        return None
    return flow_grouping.load_grouping(board, flow, by, params.get("group_by_field"), user=user)


_FLOW_FILTER_PARAMETERS = [
    OpenApiParameter(
        name="days", type={"type": "integer", "minimum": 1, "maximum": 365},
        location=OpenApiParameter.QUERY, required=False,
        description=(
            f"Rolling range in days (default {flow_metrics.DEFAULT_RANGE_DAYS}). "
            "Cannot be combined with `from_date` or `to_date`."
        ),
    ),
    OpenApiParameter(
        name="from_date", type=OpenApiTypes.DATE, location=OpenApiParameter.QUERY, required=False,
        description="First day of the range, inclusive (`YYYY-MM-DD`), in the board's `time_zone` (UTC when null).",
    ),
    OpenApiParameter(
        name="to_date", type=OpenApiTypes.DATE, location=OpenApiParameter.QUERY, required=False,
        description=f"Last day of the range, inclusive, in the board's `time_zone` (UTC when null). A range holds at most {_MAX_FLOW_RANGE_DAYS} days.",
    ),
    OpenApiParameter(
        name="swimlane_id", type={"type": "integer", "format": "int64", "minimum": 1},
        location=OpenApiParameter.QUERY, required=False,
        description="Only cards now in this swimlane of this board.",
    ),
    OpenApiParameter(
        name="label_id", type={"type": "integer", "format": "int64", "minimum": 1},
        location=OpenApiParameter.QUERY, required=False,
        description="Only cards now carrying this label of this board.",
    ),
    OpenApiParameter(
        name="parent_id", type={"type": "integer", "format": "int64", "minimum": 1},
        location=OpenApiParameter.QUERY, required=False,
        description=(
            "Added in 1.3 (#2754). Only the cards whose current parent is this card. It must be a parent of "
            "this board's cards on a board the caller can open (see `metrics/parents`); any other id gets "
            "the one 400 `parent_id: Not a parent on this board.`"
        ),
    ),
    OpenApiParameter(
        name="exclude_external_blocks", type=OpenApiTypes.BOOL, location=OpenApiParameter.QUERY, required=False,
        description=(
            "Added in 1.3 (#3020). `true` leaves blocks categorized `external` out of blocked time, "
            "blocked reasons, blocked share and WIP age's `blocked_days`, and stops an external block alone "
            "from listing a card under `blocked` in attention. Uncategorized and `internal` blocks always "
            "count. Elapsed age and cycle time never change. Default `false`."
        ),
    ),
]

# Only on cycle-time, throughput, wip-age and dwell: the other metric
# endpoints do not break down, and ignore these like any unknown parameter.
_FLOW_GROUP_PARAMETERS = [
    OpenApiParameter(
        name="group_by", type={"type": "string", "enum": list(flow_grouping.GROUP_BY_CHOICES)},
        location=OpenApiParameter.QUERY, required=False,
        description=(
            "Break the numbers down by swimlane, label, or one card custom field "
            "(`custom_field`, with `group_by_field_id`). Labels and fields are each card's current ones. "
            "A swimlane is the one the card was in when the sample is dated (#2334): its first completion "
            "for cycle time and throughput, the visit's end for dwell, now for wip-age; history in a "
            "deleted swimlane counts in `excluded`. Adds `grouping` to the response and group keys "
            "to the samples; without it the response is unchanged."
        ),
    ),
    OpenApiParameter(
        name="group_by_field_id", type={"type": "integer", "format": "int64", "minimum": 1},
        location=OpenApiParameter.QUERY, required=False,
        description=(
            "A dropdown or checkbox card custom field of this board. Required with "
            "`group_by=custom_field` and refused with any other `group_by`."
        ),
    ),
]

_LIMIT_PARAMETER = OpenApiParameter(
    name="limit", type={"oneOf": [
        {"type": "integer", "format": "int64", "minimum": 1, "maximum": MAX_DB_INT},
        {"type": "string", "enum": ["all"]},
    ]},
    location=OpenApiParameter.QUERY, required=False,
    description=(
        "Added in 1.3 (#2429). Cap each per-card list at this many entries; `all`, or no `limit`, "
        "returns every entry, as before. Scatter samples are downsampled (the `limit / 4` largest "
        "values, at least one, always kept), other lists truncated in their documented order. Every count and percentile is still "
        "computed from the whole set. With `limit`, the response adds `sampled` and the full sizes "
        "(`samples_total`, `items_total`, `stalled_cards_total`, and on `analytics/` `swimlanes_total`: "
        "it also caps the heatmap's swimlane rows, #2548). On `metrics/overview/`, when an integer `limit` is sent, "
        "`wip_age.samples` is cut to at most 170 (#2848), and each section's card list is cut to a byte budget so the "
        "response stays under 1 MiB however long its titles and names are (#2854); each cut list says `sampled: true`. "
        "`cumulative_flow.days` is thinned first; no column is dropped, so a board whose columns alone fill the budget "
        "can still pass 1 MiB, an accepted limit (#3023). "
        "Without `limit`, with `limit=all`, and on `metrics/wip-age/`, nothing is cut this way."
    ),
)

_FLOW_400 = OpenApiResponse(
    description=(
        "A filter is malformed or out of range, names a swimlane or label that is not on "
        "this board, or `group_by_field_id` is not a dropdown or checkbox card field of this "
        "board (`code: invalid_query_param`). Since 1.3 (#2754) a `parent_id` that is not a parent of "
        "this board's cards on a board the caller can open gets the one message "
        "`parent_id: Not a parent on this board.`, whatever the reason."
    ),
    response=_BAD_QUERY_PARAM_SERIALIZER,
)

_PERCENTILES_FIELD = inline_serializer(
    name="FlowPercentiles",
    help_text=(
        "Nearest-rank percentiles in days. A value is null below the sample-size rule: "
        "p50 needs 5 values, p85 needs 7, p95 needs 20."
    ),
    fields={
        "p50": serializers.FloatField(allow_null=True),
        "p85": serializers.FloatField(allow_null=True),
        "p95": serializers.FloatField(allow_null=True),
    },
)

_FLOW_CARD_FIELD = inline_serializer(
    name="FlowCard",
    many=True,
    help_text="Every card the response names by uid: the drill-down's cards and owners.",
    fields={
        "uid": serializers.CharField(),
        "id": serializers.IntegerField(),
        "title": serializers.CharField(),
        "archived": serializers.BooleanField(),
        "assignee": BoardUserSerializer(allow_null=True),
        "swimlane": inline_serializer(
            name="FlowCardSwimlane",
            help_text="The card's current swimlane (added in 1.3, #2283).",
            fields={"id": serializers.IntegerField(), "name": serializers.CharField()},
        ),
    },
)

def _grouping_field(prefix, aggregates, envelope=None):
    """The ``grouping`` envelope of one endpoint (#2265); present only with ``group_by``.

    ``envelope`` adds fields of the envelope itself for one endpoint (cycle time's
    ``excluded_percentiles``, #2754).
    """
    return inline_serializer(
        name=f"{prefix}Grouping",
        required=False,
        help_text=(
            "Only with `group_by`. Groups are ranked by their cards active in the range, at most five "
            "named ones; the rest collapse into one last group with key and name null. A group's index "
            "is its chart color."
        ),
        fields={
            "by": serializers.ChoiceField(choices=list(flow_grouping.GROUP_BY_CHOICES)),
            "field_id": serializers.IntegerField(allow_null=True),
            "excluded": serializers.IntegerField(
                help_text="Counted in this endpoint's unit: what belongs to no group (no value, or a stale one).",
            ),
            "overlapping": serializers.BooleanField(
                help_text=(
                    "True when at least one of the cards active in the range counts in two or more "
                    "groups (label grouping), so group sizes can add up to more than an endpoint's "
                    "ungrouped total. It reflects label overlap across the cards active in the range, not per endpoint."
                ),
            ),
            "groups": inline_serializer(
                name=f"{prefix}Group",
                many=True,
                fields={
                    "key": serializers.CharField(
                        allow_null=True,
                        help_text=(
                            "Swimlane or label id as a string, the dropdown choice, or \"true\"/\"false\". "
                            "Null for Other."
                        ),
                    ),
                    "name": serializers.CharField(allow_null=True),
                    "member_keys": serializers.ListField(child=serializers.CharField()),
                    **aggregates,
                },
            ),
            **(envelope or {}),
        },
    )


_GROUP_KEYS_FIELD = serializers.ListField(
    child=serializers.CharField(),
    required=False,
    help_text="Only with `group_by`: the card's group keys (see `grouping.groups[].member_keys`).",
)

_CYCLE_TIME_RESPONSE = inline_serializer(
    name="FlowCycleTime",
    fields={
        "definition": serializers.CharField(),
        "sample_size": serializers.IntegerField(),
        "excluded_incomplete_history": serializers.IntegerField(),
        "percentiles": _PERCENTILES_FIELD,
        "wait_share": serializers.FloatField(
            required=False, allow_null=True,
            help_text=(
                "Σwait_days / Σvalue_days, 0 to 1, over the samples with no gated-stage visit lacking a "
                "sub-column record (#2750). Null on a board with no sub-columns, while `percentiles.p50` "
                "is withheld, or with fewer than 5 such samples. Additive."
            ),
        ),
        "wait_part_days": serializers.FloatField(
            required=False, allow_null=True,
            help_text="`percentiles.p50` times `wait_share`: how much of a typical cycle is waiting (#2750). Additive.",
        ),
        "samples": inline_serializer(
            name="FlowCycleTimeSample",
            many=True,
            fields={
                "card_uid": serializers.CharField(),
                "value_days": serializers.FloatField(),
                "start": serializers.DateTimeField(),
                "end": serializers.DateTimeField(),
                "reopened": serializers.BooleanField(),
                "group_keys": _GROUP_KEYS_FIELD,
                "wait_days": serializers.FloatField(
                    allow_null=True,
                    help_text="Days of the cycle in gated stages' last sub-columns, except in columns that count them as work (#2360, #3493); 0 when none. Additive.",
                ),
                "work_days": serializers.FloatField(
                    allow_null=True, help_text="`value_days` minus `wait_days` (#2360). Additive.",
                ),
            },
        ),
        "cards": _FLOW_CARD_FIELD,
        "samples_total": serializers.IntegerField(
            required=False, help_text="Only with `limit` (#2429): samples before downsampling, equal to `sample_size`.",
        ),
        "sampled": serializers.BooleanField(
            required=False, help_text="Only with `limit` (#2429): true when a list in this response was cut to it, or, on `metrics/overview/`, by its byte budget (#2854).",
        ),
        "grouping": _grouping_field("FlowCycleTime", {
            "sample_size": serializers.IntegerField(),
            "percentiles": _PERCENTILES_FIELD,
            "lead_time": inline_serializer(
                name="FlowCycleTimeGroupLeadTime",
                help_text="The group's lead time, under the same rules (added in 1.3, #2756).",
                fields={"sample_size": serializers.IntegerField(), "percentiles": _PERCENTILES_FIELD},
            ),
        }, envelope={
            "excluded_percentiles": inline_serializer(
                name="FlowCycleTimeExcludedPercentiles",
                help_text=(
                    "Added in 1.3 (#2754): the percentiles of the samples counted in `excluded`, under the "
                    "same sample-size rule, so the cards in no group can be drawn as a bar of their own."
                ),
                fields={"p50": serializers.FloatField(allow_null=True), "p85": serializers.FloatField(allow_null=True),
                        "p95": serializers.FloatField(allow_null=True)},
            ),
        }),
        "lead_time": inline_serializer(
            name="FlowLeadTime",
            help_text=(
                "Added in 1.3 (#2756): lead time of the cards whose first completion falls in the range, "
                "from creation to done, under the same filters, sample-size rule and `limit` as cycle time. "
                "`cards` names its cards too."
            ),
            fields={
                "definition": serializers.CharField(),
                "sample_size": serializers.IntegerField(),
                "excluded_incomplete_history": serializers.IntegerField(),
                "percentiles": _PERCENTILES_FIELD,
                "samples": inline_serializer(
                    name="FlowLeadTimeSample",
                    many=True,
                    fields={
                        "card_uid": serializers.CharField(),
                        "value_days": serializers.FloatField(),
                        "start": serializers.DateTimeField(),
                        "end": serializers.DateTimeField(),
                        "reopened": serializers.BooleanField(),
                        "group_keys": _GROUP_KEYS_FIELD,
                    },
                ),
                "samples_total": serializers.IntegerField(
                    required=False, help_text="Only with `limit`: samples before downsampling.",
                ),
                "sampled": serializers.BooleanField(
                    required=False, help_text="Only with `limit`: true when `samples` was cut to it, or, on `metrics/overview/`, by its byte budget (#2854).",
                ),
            },
        ),
    },
)

_SWIMLANE_COMPARISON_RESPONSE = inline_serializer(
    name="FlowSwimlaneComparison",
    fields={
        "definition": serializers.CharField(),
        "board": inline_serializer(
            name="FlowSwimlaneBoard",
            fields={
                "finished": serializers.IntegerField(),
                "median_days": serializers.FloatField(allow_null=True),
                "p85_days": serializers.FloatField(allow_null=True),
                "split_work_days": serializers.FloatField(
                    allow_null=True, help_text="Added in 1.3 (#2751): work days in sub-columns; null with no gated stage, no card in the range or under 5 cards.",
                ),
                "split_wait_days": serializers.FloatField(
                    allow_null=True, help_text="Added in 1.3 (#2751): wait days (last sub-columns, except in columns that count them as work, #3493); null like split_work_days.",
                ),
                "split_finished": serializers.IntegerField(
                    allow_null=True, help_text="Added in 1.3 (#2751): cards behind the split; null with no gated stage or no card in the range.",
                ),
            },
        ),
        "status_threshold_pct": serializers.IntegerField(),
        "status_min_finished": serializers.IntegerField(),
        "swimlanes": inline_serializer(
            name="FlowSwimlaneRow",
            many=True,
            fields={
                "id": serializers.IntegerField(),
                "name": serializers.CharField(),
                "position": serializers.IntegerField(),
                "group": serializers.CharField(allow_null=True),
                "finished": serializers.IntegerField(),
                "in_progress": serializers.IntegerField(),
                "median_days": serializers.FloatField(allow_null=True),
                "p85_days": serializers.FloatField(allow_null=True),
                "blocked_share": serializers.FloatField(allow_null=True),
                "split_work_days": serializers.FloatField(
                    allow_null=True, help_text="Added in 1.3 (#2751): work days in sub-columns; null with no gated stage, no card in the range or under 5 cards.",
                ),
                "split_wait_days": serializers.FloatField(
                    allow_null=True, help_text="Added in 1.3 (#2751): wait days (last sub-columns, except in columns that count them as work, #3493); null like split_work_days.",
                ),
                "split_finished": serializers.IntegerField(
                    allow_null=True, help_text="Added in 1.3 (#2751): cards behind the split; null with no gated stage or no card in the range.",
                ),
                "rolling_median": inline_serializer(
                    name="FlowSwimlaneRollingPoint",
                    many=True,
                    fields={
                        "at": serializers.DateTimeField(),
                        "median_days": serializers.FloatField(allow_null=True),
                        "sample_size": serializers.IntegerField(),
                    },
                ),
                "status": serializers.ChoiceField(choices=["slower", "in_line", "faster"], allow_null=True),
                "trend": inline_serializer(
                    name="FlowSwimlaneTrend",
                    allow_null=True,
                    fields={
                        "direction": serializers.ChoiceField(choices=["slower", "steady", "faster"]),
                        "first_days": serializers.FloatField(),
                        "last_days": serializers.FloatField(),
                    },
                ),
            },
        ),
        "grouping": inline_serializer(
            name="FlowSwimlaneGrouping",
            allow_null=True,
            fields={
                "field_id": serializers.IntegerField(),
                "field_name": serializers.CharField(),
                "field_type": serializers.CharField(),
                "groups": inline_serializer(
                    name="FlowSwimlaneGroup",
                    many=True,
                    fields={"key": serializers.CharField(), "name": serializers.CharField(allow_null=True)},
                ),
            },
        ),
    },
)

_THROUGHPUT_RESPONSE = inline_serializer(
    name="FlowThroughput",
    fields={
        "definition": serializers.CharField(),
        "period": serializers.ChoiceField(choices=["day", "week"]),
        "total": serializers.IntegerField(
            help_text="Completions in the whole periods only: a partial week at either end of the range is left out.",
        ),
        "completed_in_range": serializers.IntegerField(
            help_text=(
                "First completions anywhere in the range, the window the cycle-time sample uses (#2288). "
                "Differs from `total` when the range does not start on a Monday and end on a Sunday."
            ),
        ),
        "median": serializers.IntegerField(
            allow_null=True, help_text="Nearest-rank p50 of the period counts; null under five whole periods.",
        ),
        "samples": inline_serializer(
            name="FlowThroughputSample",
            many=True,
            fields={
                "start": serializers.DateField(),
                "count": serializers.IntegerField(),
                "card_uids": serializers.ListField(child=serializers.CharField()),
                "started": serializers.IntegerField(
                    help_text=(
                        "Cards whose cycle started in the period (#2260). A reopen is not a start, and "
                        "a card with no creation movement never starts."
                    ),
                ),
                "by_group": inline_serializer(
                    name="FlowThroughputGroupCount",
                    many=True,
                    required=False,
                    help_text="Only with `group_by`: one entry per `grouping.groups` entry, in order, zeros included.",
                    fields={
                        "key": serializers.CharField(allow_null=True),
                        "count": serializers.IntegerField(),
                        "card_uids": serializers.ListField(child=serializers.CharField()),
                    },
                ),
            },
        ),
        "cards": _FLOW_CARD_FIELD,
        "sampled": serializers.BooleanField(
            required=False, help_text="Only with `limit` (#2429): true when a period's `card_uids` was cut to it, or, on `metrics/overview/`, by its byte budget (#2854); `count` is never cut.",
        ),
        "grouping": _grouping_field("FlowThroughput", {
            "total": serializers.IntegerField(),
            "median": serializers.IntegerField(allow_null=True),
        }),
    },
)

_CUMULATIVE_FLOW_RESPONSE = inline_serializer(
    name="FlowCumulativeFlow",
    fields={
        "definition": serializers.CharField(),
        "columns": inline_serializer(
            name="FlowCumulativeFlowColumn",
            many=True,
            help_text="Position order; the last entry, column_uid null, is every deleted column.",
            fields={
                "column_uid": serializers.CharField(allow_null=True),
                "column_name": serializers.CharField(allow_null=True),
                "is_done": serializers.BooleanField(),
                # Additive (#2260): the column's flow across the window.
                "start_count": serializers.IntegerField(
                    allow_null=True, help_text="Cards at the end of the first day; null with no whole day.",
                ),
                "end_count": serializers.IntegerField(
                    allow_null=True, help_text="Cards at the end of the last day; null with no whole day.",
                ),
                "entered": serializers.IntegerField(
                    help_text="Cards that entered after the first day, up to the end of the last.",
                ),
                "left": serializers.IntegerField(
                    help_text="Cards that left in the same window; end_count - start_count == entered - left.",
                ),
                "entered_per_week": serializers.FloatField(
                    allow_null=True, help_text="entered × 7 ÷ (days − 1); null under two whole days.",
                ),
                "left_per_week": serializers.FloatField(
                    allow_null=True, help_text="left × 7 ÷ (days − 1); null under two whole days.",
                ),
            },
        ),
        "days": inline_serializer(
            name="FlowCumulativeFlowDay",
            many=True,
            fields={
                "date": serializers.DateField(),
                "counts": serializers.DictField(
                    child=serializers.IntegerField(),
                    help_text='Cards per column_uid; the deleted-columns band is under the key "null".',
                ),
            },
        ),
        "bottleneck_column_uid": serializers.CharField(allow_null=True),
        "sampled": serializers.BooleanField(
            required=False,
            help_text="Only in the Overview with `limit` (#2873): true when `days` was thinned to keep the response under 1 MiB.",
        ),
        "days_total": serializers.IntegerField(
            required=False, help_text="Only with `sampled` (#2873): the whole days before the thinning; every other figure counts all of them.",
        ),
        "completed": serializers.IntegerField(
            help_text="First completions after the first day, up to the end of the last (#2307).",
        ),
        "completed_per_week": serializers.FloatField(
            allow_null=True, help_text="completed × 7 ÷ (days − 1); null under two whole days.",
        ),
    },
)

_CUMULATIVE_FLOW_DAY_RESPONSE = inline_serializer(
    name="FlowCumulativeFlowCards",
    fields={
        "definition": serializers.CharField(),
        "date": serializers.DateField(),
        "columns": inline_serializer(
            name="FlowCumulativeFlowCardsColumn",
            many=True,
            fields={
                "column_uid": serializers.CharField(allow_null=True),
                "card_uids": serializers.ListField(child=serializers.CharField()),
                "card_uids_total": serializers.IntegerField(
                    required=False,
                    help_text="Only with `limit` (#2779): the band's card count before `card_uids` was cut to it.",
                ),
            },
        ),
        "cards": _FLOW_CARD_FIELD,
        "sampled": serializers.BooleanField(
            required=False, help_text="Only with `limit` (#2779): true when a band's `card_uids` was cut to it.",
        ),
    },
)

_WIP_AGE_RESPONSE = inline_serializer(
    name="FlowWipAge",
    fields={
        "definition": serializers.CharField(),
        "sample_size": serializers.IntegerField(),
        "excluded_incomplete_history": serializers.IntegerField(),
        "cycle_time_percentiles": _PERCENTILES_FIELD,
        "columns": inline_serializer(
            name="FlowWipAgeColumn",
            many=True,
            help_text="The columns that are not done, in position order.",
            fields={
                "column_uid": serializers.CharField(),
                "column_name": serializers.CharField(),
                "wip_count": serializers.IntegerField(
                    help_text=(
                        "Cards not archived in the column now, the count its WIP limit applies to (#2287). "
                        "Includes cards that have not started and cards with incomplete history, which "
                        "have no sample."
                    ),
                ),
                "sample_count": serializers.IntegerField(
                    required=False, help_text="Only with `limit` (#2429): the column's samples before downsampling.",
                ),
                "past_p85_count": serializers.IntegerField(
                    required=False, help_text="Only with `limit` (#2429): of those, older than the cycle-time p85.",
                ),
            },
        ),
        "samples": inline_serializer(
            name="FlowWipAgeSample",
            many=True,
            fields={
                "card_uid": serializers.CharField(),
                "column_uid": serializers.CharField(),
                "value_days": serializers.FloatField(),
                "start": serializers.DateTimeField(),
                "dwell_by_column": inline_serializer(
                    name="FlowWipAgeDwell",
                    many=True,
                    fields={
                        "column_uid": serializers.CharField(allow_null=True),
                        "value_days": serializers.FloatField(),
                        # Additive (#2765): only on a gated stage's entry; the keys are absent otherwise.
                        "work_days": serializers.FloatField(
                            required=False, allow_null=True,
                            help_text="Gated stages only (#2765): the card's time in the sub-columns not counted as wait, "
                            "over its visits with a sub-column record. Null when none has one.",
                        ),
                        "wait_days": serializers.FloatField(
                            required=False, allow_null=True,
                            help_text="Gated stages only (#2765): the card's time in the last sub-column, or 0 when the column "
                            "counts that time as work (#3493). Null when no visit has a sub-column record.",
                        ),
                        "unrecorded_days": serializers.FloatField(
                            required=False,
                            help_text="Gated stages only (#2765): `value_days` less work and wait, the time "
                            "with no sub-column record.",
                        ),
                        "sub_columns": inline_serializer(
                            name="FlowWipAgeDwellSubColumn",
                            many=True,
                            required=False,
                            help_text="Gated stages only (#2765): the stage's current sub-columns in board order; "
                            "empty when no visit has a sub-column record. Blocked time is never subtracted.",
                            fields={
                                "sub_column_uid": serializers.CharField(),
                                "is_wait": serializers.BooleanField(),
                                "value_days": serializers.FloatField(),
                                "blocked_days": serializers.FloatField(),
                            },
                        ),
                        "time_by_sub_column": inline_serializer(
                            name="FlowWipAgeDwellNamedTime",
                            many=True,
                            required=False,
                            help_text="Gated stages only (#3719): the time in `sub_columns` by the sub-column the card's "
                            "movement recorded. Present only when `sub_columns` names a part by position alone and that "
                            "name differs from the recorded one.",
                            fields={
                                "sub_column_uid": serializers.CharField(
                                    allow_null=True,
                                    help_text="Null when no current sub-column has the recorded name, or none was recorded.",
                                ),
                                "value_days": serializers.FloatField(),
                                "blocked_days": serializers.FloatField(),
                            },
                        ),
                    },
                ),
                "is_blocked": serializers.BooleanField(),
                "blocked_days": serializers.FloatField(),
                "group_keys": _GROUP_KEYS_FIELD,
            },
        ),
        "cards": _FLOW_CARD_FIELD,
        "samples_total": serializers.IntegerField(
            required=False, help_text="Only with `limit` (#2429): samples before downsampling, equal to `sample_size`.",
        ),
        "past_p85_count": serializers.IntegerField(
            required=False,
            help_text="Only with `limit` (#2429): samples older than `cycle_time_percentiles.p85`, from the whole set.",
        ),
        "sampled": serializers.BooleanField(
            required=False, help_text="Only with `limit` (#2429): true when a list in this response was cut to it, or, on `metrics/overview/`, by its byte budget (#2854).",
        ),
        "grouping": _grouping_field("FlowWipAge", {"sample_size": serializers.IntegerField()}),
    },
)

_DWELL_COLUMN_FIELD = inline_serializer(
    name="FlowDwellColumn",
    many=True,
    help_text="The columns that are not done, in position order.",
    fields={
        "column_uid": serializers.CharField(),
        "column_name": serializers.CharField(),
        "sample_size": serializers.IntegerField(),
        "percentiles": _PERCENTILES_FIELD,
        "work_percentiles": serializers.DictField(
            child=serializers.FloatField(allow_null=True), allow_null=True,
            help_text=(
                "Gated stages only (#2360): `{p50, p85, p95}` of the visits' work time (sub-columns "
                "before the last, and the last too when the column counts it as work, #3493). Null for a stage with no sub-columns. Additive."
            ),
        ),
        "wait_percentiles": serializers.DictField(
            child=serializers.FloatField(allow_null=True), allow_null=True,
            help_text="The same for wait time (the last sub-column; zeros when the column counts it as work, #3493), null for a stage with no sub-columns. Additive (#2360).",
        ),
        "wait_share": serializers.FloatField(
            allow_null=True,
            help_text=(
                "Gated stages only (#2750): Σwait / Σtime over the visits with a sub-column record, 0 to 1. "
                "Null for a stage with no sub-columns, while `percentiles.p50` is withheld, or while fewer than 5 visits "
                "have a sub-column record (`split_sample_size`). Additive."
            ),
        ),
        "work_part_days": serializers.FloatField(
            allow_null=True,
            help_text="`percentiles.p50` times (1 - `wait_share`): the median's work part, so work + wait = p50. Additive (#2750).",
        ),
        "wait_part_days": serializers.FloatField(
            allow_null=True,
            help_text="`percentiles.p50` times `wait_share`: the median's wait part. Additive (#2750).",
        ),
        "split_sample_size": serializers.IntegerField(
            allow_null=True,
            help_text="Gated stages only: how many visits have a sub-column record, the sample of the split. Null otherwise. Additive (#2750).",
        ),
        "sub_columns": inline_serializer(
            name="FlowDwellSubColumn",
            many=True,
            required=False,
            help_text=(
                "Gated stages only (#2752): one entry per current sub-column, in board order. Absent "
                "for a stage with no sub-columns. `percentiles` are each sub-column's own median "
                "(and p85, p95) of the time closed visits spent there, so they need not add up to the "
                "stage's. Counts read every card, as WIP and cumulative flow do. Visits with no gate record "
                "(begun before gates were recorded or before the stage had sub-columns, with no gate move "
                "inside the visit) are left out of every "
                "number but `current_count`. Additive."
            ),
            fields={
                "sub_column_uid": serializers.CharField(),
                "name": serializers.CharField(),
                "is_wait": serializers.BooleanField(help_text=(
                    "True when time in this sub-column counts as wait: the last one, unless the column counts it "
                    "as work (#1102, #3493). At most one per column."
                )),
                "current_count": serializers.IntegerField(help_text="Cards not archived in this sub-column now."),
                "start_count": serializers.IntegerField(
                    allow_null=True, help_text="Cards here at the end of the range's first day, as cumulative flow's `start_count`.",
                ),
                "end_count": serializers.IntegerField(
                    allow_null=True, help_text="Cards here at the end of the range's last day (never past now).",
                ),
                "sample_size": serializers.IntegerField(),
                "percentiles": _PERCENTILES_FIELD,
                "blocked_days": serializers.FloatField(help_text=(
                    "Blocked time in this sub-column inside the range, in days, unrounded (#2757). Never "
                    "subtracted from any time: a block counts in the sub-column the card was in while "
                    "blocked, so it is wait where `is_wait` is true and work elsewhere."
                )),
            },
        ),
    },
)

_DWELL_RESPONSE = inline_serializer(
    name="FlowDwell",
    fields={
        "definition": serializers.CharField(),
        "sample_size": serializers.IntegerField(),
        "excluded_incomplete_history": serializers.IntegerField(),
        "columns": _DWELL_COLUMN_FIELD,
        "grouping": _grouping_field("FlowDwell", {
            "sample_size": serializers.IntegerField(help_text="Visits, as the top-level sample_size."),
            "columns": _DWELL_COLUMN_FIELD,
        }),
    },
)

_BLOCKED_RESPONSE = inline_serializer(
    name="FlowBlocked",
    fields={
        "definition": serializers.CharField(),
        "total": inline_serializer(
            name="FlowBlockedTotal",
            help_text="Every block in the range, including those in deleted columns.",
            fields={"days": serializers.FloatField(), "blocks": serializers.IntegerField()},
        ),
        "blocked_now": serializers.IntegerField(
            help_text="Cards not archived and not in a done column that are blocked now.",
        ),
        "columns": inline_serializer(
            name="FlowBlockedColumn",
            many=True,
            help_text="Every current column, in position order, by the column the card was in when blocked.",
            fields={
                "column_uid": serializers.CharField(),
                "column_name": serializers.CharField(),
                "days": serializers.FloatField(),
                "blocks": serializers.IntegerField(),
            },
        ),
        "reasons": inline_serializer(
            name="FlowBlockedReason",
            many=True,
            help_text=f"The top {flow_metrics.TOP_BLOCK_REASONS} reasons by days, then blocks, then reason.",
            fields={
                "reason": serializers.CharField(),
                "days": serializers.FloatField(),
                "blocks": serializers.IntegerField(),
            },
        ),
        "reason_count": serializers.IntegerField(help_text="Distinct reasons before the cap."),
    },
)

_ATTENTION_RESPONSE = inline_serializer(
    name="FlowAttention",
    fields={
        "definition": serializers.CharField(),
        "waiting_excluded": serializers.IntegerField(
            help_text="Since 1.3 (#1842): cards waiting until a date, left out of `items`. A waiting card an active relation blocks is listed.",
        ),
        "stalled_threshold_days": serializers.IntegerField(),
        "cycle_time_percentiles": _PERCENTILES_FIELD,
        "items": inline_serializer(
            name="FlowAttentionItem",
            many=True,
            help_text="Oldest first by age, then by time unmoved (nulls last), then card id.",
            fields={
                "card_uid": serializers.CharField(),
                "column_uid": serializers.CharField(),
                "swimlane_id": serializers.IntegerField(),
                "age_days": serializers.FloatField(
                    allow_null=True, help_text="Days in progress; null when the card is not in progress.",
                ),
                "blocked_days": serializers.FloatField(
                    allow_null=True,
                    help_text=(
                        "Days the card spent blocked since its age clock started, the WIP age sample's "
                        "blocked_days rule (#3019). Reported beside age_days, never subtracted. Null exactly "
                        "when age_days is null; 0 for a card in progress that was never blocked."
                    ),
                ),
                "unmoved_days": serializers.FloatField(
                    allow_null=True, help_text="Days since the card last moved, or since it was created when it has no movement.",
                ),
                "column_age_days": serializers.FloatField(
                    allow_null=True,
                    help_text=(
                        "Days since the card entered its current column (else since its last move, else its "
                        "creation; a released planned child from its release). Stalled is decided on this "
                        "against stale_threshold_days (#2913). Additive."
                    ),
                ),
                "stale_threshold_days": serializers.IntegerField(
                    allow_null=True,
                    help_text="The card's column's effective stale threshold; null for a never-stale column (#2913). Additive.",
                ),
                "reasons": serializers.ListField(
                    child=serializers.ChoiceField(choices=list(flow_metrics.ATTENTION_REASONS)),
                    help_text="Never empty, in the order blocked, past_p85, stalled.",
                ),
                "block_reason": serializers.CharField(
                    allow_null=True,
                    help_text=(
                        "The manual block's reason, trimmed, when reasons include blocked. Null when the "
                        "card is not blocked, is blocked only by a relation, or its block has no reason."
                    ),
                ),
            },
        ),
        "cards": _FLOW_CARD_FIELD,
        "items_total": serializers.IntegerField(
            required=False, help_text="Only with `limit` (#2429): items before the cut.",
        ),
        "sampled": serializers.BooleanField(
            required=False, help_text="Only with `limit` (#2429): true when a list in this response was cut to it, or, on `metrics/overview/`, by its byte budget (#2854).",
        ),
    },
)

_FORECAST_RESPONSE = inline_serializer(
    name="FlowForecast",
    fields={
        "definition": serializers.CharField(),
        "question": serializers.ChoiceField(
            choices=["when", "how_many"], help_text="`when` for `cards`, `how_many` for `by_date`.",
        ),
        "as_of": serializers.DateField(help_text="Today in the board's `time_zone` (UTC when null). Runs start the day after."),
        "cards": serializers.IntegerField(allow_null=True, help_text="The requested count; null for `how_many`."),
        "by_date": serializers.DateField(allow_null=True, help_text="The requested date; null for `when`."),
        "history": serializers.ChoiceField(
            choices=[forecast.INSUFFICIENT, forecast.LIMITED, forecast.OK],
            help_text=(
                "`insufficient`: below `minimum`, so there is no result. `limited`: a result from cards finished on "
                f"fewer than {forecast.STEADY_FINISH_DAYS} different days."
            ),
        ),
        "sample": inline_serializer(
            name="FlowForecastSample",
            help_text="The past days the runs draw from. The dates are null when there is no whole day of history.",
            fields={
                "first_day": serializers.DateField(allow_null=True),
                "last_day": serializers.DateField(allow_null=True),
                "days": serializers.IntegerField(),
                "finished": serializers.IntegerField(help_text="Cards finished on those days."),
                "finish_days": serializers.IntegerField(help_text="Days with at least one finished card."),
            },
        ),
        "minimum": inline_serializer(
            name="FlowForecastMinimum",
            help_text="The history a result needs: both must be met.",
            fields={"days": serializers.IntegerField(), "finish_days": serializers.IntegerField()},
        ),
        "finish_dates": inline_serializer(
            name="FlowForecastFinishDates",
            allow_null=True,
            help_text=(
                "For `when`: the date by which that share of runs had finished `cards` cards. A null date is more than "
                "`horizon_days` away. Null for `how_many`, and when `history` is `insufficient`."
            ),
            fields={f"p{p}": serializers.DateField(allow_null=True) for p in forecast.PERCENTILES},
        ),
        "card_counts": inline_serializer(
            name="FlowForecastCardCounts",
            allow_null=True,
            help_text=(
                "For `how_many`: that share of runs finished at least this many cards by `by_date`, so p85 is at most "
                "p50. Null for `when`, and when `history` is `insufficient`."
            ),
            fields={f"p{p}": serializers.IntegerField() for p in forecast.PERCENTILES},
        ),
        "histogram": inline_serializer(
            name="FlowForecastBin",
            many=True,
            help_text=(
                f"At most {forecast.MAX_BINS} bins of one width, `start` and `end` both inclusive: days after `as_of` "
                "for `when`, finished cards for `how_many`."
            ),
            fields={
                "start": serializers.IntegerField(), "end": serializers.IntegerField(), "runs": serializers.IntegerField(),
            },
        ),
        "runs": serializers.IntegerField(help_text="Simulated runs; 0 when `history` is `insufficient`."),
        "runs_beyond_horizon": serializers.IntegerField(
            help_text="Runs that had not finished `cards` cards after `horizon_days`. They are in no bin.",
        ),
        "horizon_days": serializers.IntegerField(),
    },
)

_OVERVIEW_RESPONSE = inline_serializer(
    name="FlowOverview",
    help_text=(
        "Each section is exactly what its own `metrics/*` endpoint returns for the same query (#2426), except that "
        "with an integer `limit` its card lists may be cut further to keep the response under 1 MiB (#2848, #2854): "
        "`group_by` breaks down cycle_time, throughput, wip_age and dwell, and `period` buckets throughput."
    ),
    fields={
        "cycle_time": _CYCLE_TIME_RESPONSE,
        "throughput": _THROUGHPUT_RESPONSE,
        "cumulative_flow": _CUMULATIVE_FLOW_RESPONSE,
        "wip_age": _WIP_AGE_RESPONSE,
        "dwell": _DWELL_RESPONSE,
        "blocked": _BLOCKED_RESPONSE,
        "attention": _ATTENTION_RESPONSE,
    },
)


def _cap_samples(payload, limit):
    """Downsample ``payload["samples"]`` to ``limit`` (#2429), after every number was computed.

    Without a limit the payload is left exactly as before, with no new keys, so
    a client that does not send ``limit`` gets a byte-identical response.
    """
    if limit is None:
        return
    payload["samples_total"] = len(payload["samples"])
    payload["samples"], payload["sampled"] = flow_metrics.downsample(payload["samples"], limit)


def _cap_day_bands(payload, limit):
    """Cut each band of a cumulative-flow day to ``limit`` uids (#2779), keeping its full size.

    On a board with thousands of finished cards one day names every one of them,
    so the drill-down drawer would download and mount them all. Without a limit
    the payload is left exactly as before, with no new keys, so a client that
    does not send ``limit`` gets a byte-identical response.
    """
    if limit is None:
        return
    sampled = False
    for band in payload["columns"]:
        band["card_uids_total"] = len(band["card_uids"])
        if band["card_uids_total"] > limit:
            band["card_uids"] = band["card_uids"][:limit]
            sampled = True
    payload["sampled"] = sampled


def _cycle_time_payload(flow, flow_range, grouping, limit=None):
    payload = flow_metrics.cycle_time(flow, flow_range)
    # Additive (#2756): lead time rides the cycle-time response as a sibling,
    # for the chart's "Cycle time | Lead time" switch, under the same filters,
    # range, sample-size rule, grouping and ``limit``.
    lead = flow_metrics.lead_time(flow, flow_range)
    payload["lead_time"] = lead
    if grouping is not None:
        flow_grouping.group_cycle_time(payload, flow, flow_range, grouping)
    # The group percentiles are recomputed from ``flow`` (group_cycle_time),
    # never from these samples, so the cap cannot change them; it runs after
    # grouping only so each kept sample carries its ``group_keys``.
    _cap_samples(payload, limit)
    _cap_samples(lead, limit)
    payload["cards"] = flow_metrics.card_directory(
        flow, (s["card_uid"] for samples in (payload["samples"], lead["samples"]) for s in samples),
    )
    return payload


def _throughput_payload(flow, flow_range, period, grouping, limit=None):
    payload = flow_metrics.throughput(flow, flow_range, period)
    if grouping is not None:
        flow_grouping.group_throughput(payload, flow, flow_range, grouping, period)
    if limit is not None:
        # Each period's ``count`` stays the whole count; only the drill-down's
        # uid list is cut, in its documented order (#2429).
        sampled = False
        for sample in payload["samples"]:
            for entry in (sample, *sample.get("by_group", ())):
                if len(entry["card_uids"]) > limit:
                    entry["card_uids"] = entry["card_uids"][:limit]
                    sampled = True
        payload["sampled"] = sampled
    # Over the by_group lists too: each was cut on its own, so with ``limit``
    # a group can name a card its period's top-level list dropped (#2429).
    payload["cards"] = flow_metrics.card_directory(
        flow,
        (
            uid
            for sample in payload["samples"]
            for entry in (sample, *sample.get("by_group", ()))
            for uid in entry["card_uids"]
        ),
    )
    return payload


# The most WIP-age samples ``metrics/overview`` sends when an integer ``limit`` is sent (#2848).
# Without ``limit`` or with ``limit=all`` the Overview is uncapped (``_cap_samples`` returns
# early). With the per-card work/wait split (#2765) a sample is up to ~4.4 KB (six gated
# stages of four sub-columns, every row non-zero) plus its card directory row.
# NARROWED CLAIM (owner decision, 2026-12-02): the 1 MiB budget is verified on the ``wip_age``
# list with realistic titles, the fixture in test_overview_wip_age_size_2765.py (500-character
# CJK titles plus an assignee: whole Overview 1,035,087 B at 170 samples, 868,487 B with ASCII
# titles; 220 was 1,329,424 B). It is NOT guaranteed for every legal payload. Measured at 170
# samples / limit=300: 500-character emoji titles 1,123,487 B (over 1 MiB); plus the longest
# legal user fields 1,282,947 B; plus a 255-character emoji swimlane name 1,455,667 B. The
# per-section byte budget below (#2854) now holds 1 MiB for those; this count cap stays, as the
# most samples the Overview's chart draws.
# Each sample adds ~5.9 KB. The field shape is unchanged: ``samples_total`` and ``sampled``
# already say the list was cut, and every count and percentile is computed on the whole set
# before the cut. A client that wants more asks ``metrics/wip-age``, which this cap does not touch.
_OVERVIEW_WIP_AGE_SAMPLE_CAP = 170


# Per-section byte budget for ``metrics/overview`` (#2854). The 170-sample cap above bounds the
# COUNT of WIP-age samples; this bounds the BYTES of each section that carries per-card lists,
# because the size of one row depends on content the count cannot see.
#
# Worst legal content per card-directory row (one per card a section names): a 500-character
# emoji title (2,000 B in UTF-8), a 255-character emoji swimlane name (1,020 B) and an assignee
# with the longest user fields (~940 B), about 4.2 KB with keys and ids. Measured per list row at
# ``limit=300`` with that content (#2854):
#   - wip_age:    ~8.5 KB per sample (the work/wait split of six gated stages, #2765, plus its
#                 directory row). 170 samples were 1,455,667 B on their own.
#   - cycle_time: ~4.6 KB per card (a cycle and a lead sample, ~200 B each, sharing one directory
#                 row). Up to 300 + 300 samples naming up to 600 cards: ~2.6 MB.
#   - throughput: ~4.2 KB per uid (a directory row per distinct card). Every period's list is cut
#                 at ``limit`` on its own, so 13 weekly periods can name 3,900 cards: ~16 MB.
#   - attention:  ~4.5 KB per item (reasons and a block reason, plus its directory row): ~1.3 MB.
# Each is over 1 MiB alone, so no count cap can hold the budget. Instead the four list sections
# share the room the other three leave:
#   room = 1 MiB - _OVERVIEW_BYTE_MARGIN - bytes(cumulative_flow + dwell + blocked)
#          - each list section's emptied size (its per-column entries and shell, which no cut removes)
# and each list section's budget is its emptied size plus its share of that room (#3023).
# The three aggregate sections hold no per-card list (only counts per column and day, column
# names, and blocked's top 10 block reasons), so they do not grow with the number of cards. Each list section is guaranteed its share of the room
# (_OVERVIEW_SECTION_SHARES, which sum to 1); room a smaller section does not use goes to the
# others (_section_budgets). The shares follow the per-row costs above, so when every section is
# at its worst each chart still keeps a readable number of rows (the test fixture keeps 47
# WIP-age samples, 56 cycle-time cards, 46 throughput cards and 27 attention items, 1,017,885 B
# in all, where the uncut lists were several MB). Because the budgets never add up
# to more than the room, the whole Overview stays under 1 MiB, except on a board whose columns
# alone fill it (below). With ordinary titles (tens of
# ASCII characters) a row is a few hundred bytes and nothing is cut.
# The margin covers the section keys and braces of the outer object and the ~1.3 KB a CI run
# measured above a local one (#2848).
# The one aggregate section that grows with columns x days is ``cumulative_flow.days`` (one count
# per column per day, up to 366 days). When the sections do not fit, ``_thin_cumulative_flow``
# first keeps fewer, evenly spaced days (always the first and last, so the chart's start and end,
# the bottleneck and every ``columns`` figure, computed before the cut, still agree), and says so
# with ``sampled: true`` and ``days_total`` on ``cumulative_flow`` (#2873). It leaves the card
# lists at least ``_OVERVIEW_LIST_RESERVE`` bytes, and takes the rest of the room.
# What it does NOT hold, by decision (#3023, an accepted limit): a board whose COLUMNS alone fill
# the budget. The per-column sections are ``columns`` of ``cumulative_flow`` (with its count on the
# two days kept), ``dwell`` and ``blocked``, and ``wip_age.columns`` (~80 B per column), which no
# row cut removes. Nothing caps a board's column count, and no per-column entry is cut or
# summarized, since either would remove response data under the API contract. When the aggregate
# sections plus each list section's emptied size reach the budget (after the days are thinned to
# two), no cut can hold it: the response passes 1 MiB and the lists are left as ``limit`` cut them,
# not emptied. Below that, the lists are cut to fit as above and the response stays under 1 MiB
# (test_overview_column_overrun_3023.py pins both).
# Like the sample cap, the budget applies only when an integer ``limit`` is sent: that is when
# each list already says it was cut (``sampled``, with ``samples_total`` or ``items_total``).
# Without ``limit``, or with ``limit=all``, the response is unchanged and uncapped. No field is
# added, removed or retyped; every count and percentile is still computed before the cut.
OVERVIEW_BYTE_BUDGET = 1024 * 1024
_OVERVIEW_BYTE_MARGIN = 16 * 1024
_OVERVIEW_LIST_RESERVE = 256 * 1024
_OVERVIEW_SECTION_SHARES = {"wip_age": 0.40, "cycle_time": 0.25, "throughput": 0.20, "attention": 0.15}


def _json_bytes(data, media_type=None):
    """Bytes of ``data`` as the API renders it for ``media_type``, by DRF's own renderer.

    Not ``json.dumps`` alone: the renderer also escapes U+2028 and U+2029 to six bytes each,
    so a title full of them would be undercounted by half (#2854). ``media_type`` is the
    negotiated one: ``application/json; indent=4`` makes the body much larger. An indented
    section is measured inside a list, because every one of its lines is sent one level deeper
    than it would be on its own.
    """
    renderer = JSONRenderer()
    if renderer.get_indent(media_type or "", {}):
        data = [data]
    return len(renderer.render(data, media_type))


def _fit_rows(payload, budget, rows, apply, media_type=None):
    """Call ``apply(n)`` with the largest ``n`` in 0..rows-1 that brings ``payload`` under ``budget``.

    Returns True when it cut. ``apply(n)`` rebuilds the section's lists at ``n`` rows (from the
    lists it holds, not from what an earlier trial left) and its card directory, so each trial is
    measured as it would be sent. A binary search: the size grows with ``n``, and the search only
    runs when the section is already over its budget. ``n`` 0 empties the lists, leaving the
    section's counts, which is the best that can be done when even one row does not fit.
    """
    if rows == 0 or _json_bytes(payload, media_type) <= budget:
        return False  # nothing to cut: an empty list is not reported as sampled
    best, lo, hi = 0, 1, rows - 1
    while lo <= hi:
        check_deadline()  # each trial re-renders the section; keep the request bound (#2854)
        mid = (lo + hi) // 2
        apply(mid)
        if _json_bytes(payload, media_type) <= budget:
            best, lo = mid, mid + 1
        else:
            hi = mid - 1
    apply(best)
    return True


def _section_budgets(room, sizes):
    """Each list section's byte budget: its share of ``room``, plus what smaller sections leave.

    Sections are taken smallest first (by size over share). One that fits its fair share of the
    room still left keeps its whole size and is not cut; the rest of the room is split again
    among the others by their shares. So a section is cut only when it is over its share AND the
    others did not leave enough, and the budgets never add up to more than ``room``.
    """
    budgets, left = {}, room
    pending = sorted(sizes, key=lambda name: sizes[name] / _OVERVIEW_SECTION_SHARES[name])
    for i, name in enumerate(pending):
        shares = sum(_OVERVIEW_SECTION_SHARES[other] for other in pending[i:])
        fair = int(left * _OVERVIEW_SECTION_SHARES[name] / shares)
        budgets[name] = min(sizes[name], fair)
        left -= budgets[name]
    return budgets


def _downsampled(samples, n):
    return flow_metrics.downsample(samples, n)[0] if n else []


def _thin_cumulative_flow(sections, media_type=None):
    """Keep fewer, evenly spaced days of ``cumulative_flow`` when the Overview cannot fit (#2873).

    The days section is columns x days, so it is what a wide, long board overflows with. The days
    kept always include the first and last, never fewer than two. ``columns``, ``bottleneck_column_uid``
    and ``completed`` were computed from every day, so they do not change; the section gains
    ``sampled: true`` and ``days_total`` (additive, present only when days were dropped). The card
    lists keep at least ``_OVERVIEW_LIST_RESERVE`` bytes (or what they use, when less).
    """
    cfd = sections["cumulative_flow"]
    days = cfd["days"]
    if len(days) <= 2:
        return
    others = sum(_json_bytes(sections[name], media_type) for name in ("dwell", "blocked"))
    lists = sum(_json_bytes(sections[name], media_type) for name in _OVERVIEW_SECTION_SHARES)
    budget = OVERVIEW_BYTE_BUDGET - _OVERVIEW_BYTE_MARGIN - others - min(lists, _OVERVIEW_LIST_RESERVE)
    last = len(days) - 1

    def apply(n):
        keep = max(n, 2)
        cfd["days"] = [days[round(i * last / (keep - 1))] for i in range(keep)]

    if _fit_rows(cfd, budget, len(days), apply, media_type):
        cfd["sampled"] = True
        cfd["days_total"] = len(days)


def _emptied_bytes(section, apply, slots, media_type=None):
    """Bytes of ``section`` with its card lists emptied by ``apply(0)``: the part no cut removes.

    A list section also carries per-column or shell bytes (``wip_age.columns`` is one entry per
    column, ~80 B each) that ``_fit_rows`` cannot cut. ``slots`` are the ``(holder, key)`` pairs
    ``apply`` rewrites; they are put back afterwards, so the section is left as it was.
    """
    saved = [(holder, key, holder[key]) for holder, key in slots]
    apply(0)
    try:
        return _json_bytes(section, media_type)
    finally:
        for holder, key, value in saved:
            holder[key] = value


def _fit_overview_sections(sections, flow, media_type=None):
    """Cut the Overview's four per-card lists to their byte budgets (#2854), see the comment above.

    ``sections`` is the Overview built with an integer ``limit``, so every list already carries its
    ``sampled`` flag and its full size; this only sets ``sampled`` to true where it cuts further.
    """
    _thin_cumulative_flow(sections, media_type)

    wip = sections["wip_age"]
    wip_samples = wip["samples"]

    def apply_wip(n):
        wip["samples"] = _downsampled(wip_samples, n)
        wip["cards"] = flow_metrics.card_directory(flow, (s["card_uid"] for s in wip["samples"]))

    cycle = sections["cycle_time"]
    lead = cycle["lead_time"]
    cycle_samples, lead_samples = cycle["samples"], lead["samples"]

    def apply_cycle(n):
        cycle["samples"], lead["samples"] = _downsampled(cycle_samples, n), _downsampled(lead_samples, n)
        cycle["cards"] = flow_metrics.card_directory(
            flow, (s["card_uid"] for samples in (cycle["samples"], lead["samples"]) for s in samples),
        )

    throughput = sections["throughput"]
    entries = [
        (entry, entry["card_uids"])
        for sample in throughput["samples"] for entry in (sample, *sample.get("by_group", ()))
    ]

    def apply_throughput(n):
        for entry, uids in entries:
            entry["card_uids"] = uids[:n]
        throughput["cards"] = flow_metrics.card_directory(flow, (u for entry, _ in entries for u in entry["card_uids"]))

    attention = sections["attention"]
    items = attention["items"]

    def apply_attention(n):
        attention["items"] = items[:n]
        attention["cards"] = flow_metrics.card_directory(flow, (item["card_uid"] for item in attention["items"]))

    floors = {
        "wip_age": _emptied_bytes(wip, apply_wip, [(wip, "samples"), (wip, "cards")], media_type),
        "cycle_time": _emptied_bytes(
            cycle, apply_cycle, [(cycle, "samples"), (lead, "samples"), (cycle, "cards")], media_type,
        ),
        "throughput": _emptied_bytes(
            throughput, apply_throughput,
            [(entry, "card_uids") for entry, _ in entries] + [(throughput, "cards")], media_type,
        ),
        "attention": _emptied_bytes(attention, apply_attention, [(attention, "items"), (attention, "cards")], media_type),
    }
    floor = sum(floors.values())

    def room():
        fixed = sum(_json_bytes(sections[name], media_type) for name in ("cumulative_flow", "dwell", "blocked"))
        return OVERVIEW_BYTE_BUDGET - _OVERVIEW_BYTE_MARGIN - fixed - floor

    if room() < 0:
        # The lists' uncuttable parts are larger than the reserve the days left them: thin the
        # days for those first, as far as the two that always stay (#2873).
        _rethin_cumulative_flow(sections, media_type, lists=floor)
    left = room()
    if left < 0:
        # The uncuttable bytes alone (the aggregate sections and each list section emptied, its
        # per-column entries included) fill the budget, so no cut can hold it: keep the lists as
        # the ``limit`` cut left them rather than send empty charts beside non-zero counts (#3023).
        return
    sizes = {name: _json_bytes(sections[name], media_type) for name in _OVERVIEW_SECTION_SHARES}
    # Share only the cuttable bytes, then give each section back its floor: every budget is at
    # least what the section weighs emptied, so a cut always lands under it, and the budgets add
    # up to no more than the room the aggregate sections leave.
    shares = _section_budgets(left, {name: sizes[name] - floors[name] for name in sizes})
    budgets = {name: floors[name] + shares[name] for name in sizes}

    if sizes["wip_age"] > budgets["wip_age"] and _fit_rows(wip, budgets["wip_age"], len(wip_samples), apply_wip, media_type):
        wip["sampled"] = True

    if sizes["cycle_time"] > budgets["cycle_time"] and _fit_rows(cycle, budgets["cycle_time"], max(len(cycle_samples), len(lead_samples)), apply_cycle, media_type):
        cycle["sampled"] = cycle["sampled"] or len(cycle["samples"]) < len(cycle_samples)
        lead["sampled"] = lead["sampled"] or len(lead["samples"]) < len(lead_samples)

    if sizes["throughput"] > budgets["throughput"] and _fit_rows(throughput, budgets["throughput"], max((len(u) for _, u in entries), default=0), apply_throughput, media_type):
        throughput["sampled"] = True

    if sizes["attention"] > budgets["attention"] and _fit_rows(attention, budgets["attention"], len(items), apply_attention, media_type):
        attention["sampled"] = True

    _rethin_cumulative_flow(sections, media_type)


def _rethin_cumulative_flow(sections, media_type=None, lists=None):
    """Thin the days again when the lists' uncuttable parts left the whole response over budget (#2873).

    ``_thin_cumulative_flow`` reserves at most ``_OVERVIEW_LIST_RESERVE`` for the four list sections,
    but their ``columns``, ``grouping`` and per-period counts cannot be cut, only their card rows.
    When those fixed parts are larger than the reserve, the days were left too many; take the
    overage out of the days, down to the two that always stay. ``lists`` stands in for the four
    list sections' bytes when given: their emptied size, before any row is cut (#3023).
    """
    cfd = sections["cumulative_flow"]
    days = cfd["days"]
    if len(days) <= 2:
        return
    if lists is None:
        lists = sum(_json_bytes(sections[name], media_type) for name in _OVERVIEW_SECTION_SHARES)
    total = lists + sum(_json_bytes(sections[name], media_type) for name in ("cumulative_flow", "dwell", "blocked"))
    over = total - (OVERVIEW_BYTE_BUDGET - _OVERVIEW_BYTE_MARGIN)
    if over <= 0:
        return
    days_total = cfd.get("days_total", len(days))
    last = len(days) - 1

    def apply(n):
        keep = max(n, 2)
        cfd["days"] = [days[round(i * last / (keep - 1))] for i in range(keep)]

    if _fit_rows(cfd, _json_bytes(cfd, media_type) - over, len(days), apply, media_type):
        cfd["sampled"] = True
        cfd["days_total"] = days_total


def _wip_age_payload(flow, flow_range, grouping, limit=None, cap=None):
    payload = flow_metrics.age(flow, flow_range)
    if grouping is not None:
        flow_grouping.group_wip_age(payload, flow, flow_range, grouping)
    if limit is not None:
        # The counts a client used to take from the samples (the headline's
        # "past 85th percentile", the column drawer's), stated from the whole
        # set so they survive the downsampling below (#2429). Strict ``>`` as
        # the chart's ring and the attention list use.
        p85 = payload["cycle_time_percentiles"]["p85"]
        per_column, past = Counter(), Counter()
        for sample in payload["samples"]:
            per_column[sample["column_uid"]] += 1
            if p85 is not None and sample["value_days"] > p85:
                past[sample["column_uid"]] += 1
        payload["past_p85_count"] = sum(past.values())
        for column in payload["columns"]:
            column["sample_count"] = per_column[column["column_uid"]]
            column["past_p85_count"] = past[column["column_uid"]]
    _cap_samples(payload, limit if cap is None or limit is None else min(limit, cap))
    payload["cards"] = flow_metrics.card_directory(flow, (s["card_uid"] for s in payload["samples"]))
    return payload


def _dwell_payload(flow, flow_range, grouping):
    payload = flow_metrics.column_dwell(flow, flow_range)
    if grouping is not None:
        flow_grouping.group_dwell(payload, flow, flow_range, grouping)
    return payload


def _attention_payload(board, flow, flow_range, limit=None):
    # Stalled per item from its column's threshold (#2913); stalled_threshold_days
    # keeps echoing the board value.
    payload = flow_metrics.needs_attention(
        flow, flow_range, stalled_days=board.staleness_threshold_days,
        thresholds=flow_metrics.column_thresholds(board, flow.columns),
    )
    if limit is not None:
        # The list's own order (in progress first by age, then the rest by days
        # without movement), so the cut drops cards not in progress first (#2429).
        payload["items_total"] = len(payload["items"])
        payload["sampled"] = len(payload["items"]) > limit
        payload["items"] = payload["items"][:limit]
    payload["cards"] = flow_metrics.card_directory(flow, (item["card_uid"] for item in payload["items"]))
    return payload


def _forecast_payload(params, sample, today):
    """The ``metrics/forecast`` body: the simulation's day numbers and counts as dates and named fields.

    ``finish_dates`` and ``card_counts`` are two fields, not one that holds
    either, so a client never has to look at ``question`` to know a value's type.
    """
    cards, by_date = params.get("cards"), params.get("by_date")
    target = forecast.WithinDays((by_date - today).days) if cards is None else forecast.FinishCards(cards)
    window = max(len(sample.counts), 1)
    found = forecast.forecast_throughput(sample.counts, target, window, forecast.seed_for(sample.counts, window))
    finish_dates = card_counts = None
    if found.percentiles is not None and cards is not None:
        finish_dates = {
            f"p{p}": None if day is None else today + datetime.timedelta(days=day) for p, day in found.percentiles.items()
        }
    elif found.percentiles is not None:
        card_counts = {f"p{p}": count for p, count in found.percentiles.items()}
    return {
        "definition": flow_metrics.definition("forecast"),
        "question": "how_many" if cards is None else "when",
        "as_of": today,
        "cards": cards,
        "by_date": by_date,
        "history": found.history,
        "sample": {
            "first_day": sample.first_day, "last_day": sample.last_day, "days": found.sampled_days,
            "finished": found.finished, "finish_days": found.finish_days,
        },
        "minimum": {"days": forecast.MIN_SAMPLED_DAYS, "finish_days": forecast.MIN_FINISH_DAYS},
        "finish_dates": finish_dates,
        "card_counts": card_counts,
        "histogram": [{"start": b.start, "end": b.end, "runs": b.runs} for b in found.histogram],
        "runs": found.runs,
        "runs_beyond_horizon": found.runs_beyond_horizon,
        "horizon_days": forecast.HORIZON_DAYS,
    }


class BoardAnalyticsMixin:
    """Mixin providing summary and analytics @action methods for BoardViewSet."""

    @extend_schema(responses={200: _BOARD_SUMMARY_RESPONSE, **_ADMISSION_RESPONSES})
    @action(detail=True, methods=["get"])
    def summary(self, request, pk=None):
        """Per-swimlane card counts, stage distribution, velocity, and cycle-time metrics.

        A fixed number of queries, never one per swimlane or cell.

        Velocity, done_30d and avg_cycle_days come from the flow service (#448):
        counts are cards by first completion, and avg_cycle_days is the mean cycle
        time of the cards completed in the last 30 days, as the flow metric record
        (ADR #1532) defines them. That takes a replay in Python, but only of the
        cards that entered a done column in those 30 days.
        """
        # ``slim=True`` skips favorites/labels/memberships prefetches that this
        # aggregate endpoint never reads (#928).
        board, role = get_board_for_user(pk, request.user, slim=True)
        with _analytics_slot(request, board, "summary") as ticket:
            now = timezone.now()

            columns = list(board.columns.order_by("position"))
            swimlanes = list(board.swimlanes.order_by("position"))
            done_column_ids = {col.id for col in columns if col.is_done}

            # Blocked active cards per swimlane (#1149), manual or
            # relation, the same union as CardSerializer.is_blocked. "Active" as
            # in active_cards: not archived and not in a done column, so
            # blocked_cards never exceeds active_cards.
            relation_blocked = Exists(CardRelation.objects.filter(
                to_card=OuterRef("pk"),
                relation_type=CardRelation.Type.BLOCKS,
                from_card__archived_at__isnull=True,
                # Same-board only; see _active_blockers_prefetch (#2229).
                from_card__board_id=F("to_card__board_id"),
            ))
            blocked = Q(blocked_at__isnull=False) | Q(relation_blocked)
            if done_column_ids:
                # Only spares the relation probe on done-column cards; the
                # done columns are left out of the sum below either way.
                blocked = Q(blocked_at__isnull=False) | (~Q(column_id__in=done_column_ids) & Q(relation_blocked))

            # Query 1: card count and blocked count per (swimlane, column), in
            # one scan of the board's live cards (#2432; the blocked count was a
            # second scan before). Grouping by column too keeps blocked_cards
            # exact: it sums only the non-done cells, the same cards the old
            # ``exclude(column_id__in=done_column_ids)`` query counted.
            raw_counts = (
                board.cards.filter(archived_at__isnull=True)
                .values("swimlane_id", "column_id")
                .annotate(cnt=Count("id"), blocked=Count("id", filter=blocked))
            )
            counts: dict[int, dict[int, int]] = {}
            blocked_by_swimlane: dict[int, int] = {}
            for row in raw_counts:
                counts.setdefault(row["swimlane_id"], {})[row["column_id"]] = row["cnt"]
                if row["column_id"] not in done_column_ids:
                    lane_id = row["swimlane_id"]
                    blocked_by_swimlane[lane_id] = blocked_by_swimlane.get(lane_id, 0) + row["blocked"]

            # Queries 2-3: velocity, done_30d and avg_cycle_days, by first completion,
            # from the flow service (ADR #1532, #448). A card that bounces between
            # done columns counts once and stays counted after it is archived.
            rollup = flow_metrics.swimlane_completion_rollup(
                flow_metrics.load_recent_completions(
                    board, flow_metrics.rolling_range(30, now=now, zone=flow_metrics.zone_of(board)), columns=columns,
                )
            )

            result = []
            for swimlane in swimlanes:
                col_counts = counts.get(swimlane.id, {})
                completions = rollup.get(swimlane.id, {})
                done_card_count = sum(col_counts.get(cid, 0) for cid in done_column_ids)
                active_cards = sum(col_counts.values()) - done_card_count
                result.append({
                    "id": swimlane.id,
                    "name": swimlane.name,
                    "color": swimlane.color,
                    "total_cards": sum(col_counts.values()),
                    "stage_distribution": {col.name: col_counts.get(col.id, 0) for col in columns},
                    "velocity_7d": completions.get("velocity_7d", 0),
                    "velocity_30d": completions.get("velocity_30d", 0),
                    "active_cards": active_cards,
                    "done_30d": completions.get("velocity_30d", 0),
                    "avg_cycle_days": completions.get("avg_cycle_days"),
                    "blocked_cards": blocked_by_swimlane.get(swimlane.id, 0),
                })

            extension_panels = _extension_panels(ticket, board, request, role)
            return _rendered(self, request, {"swimlanes": result, "extension_panels": extension_panels})

    @extend_schema(
        parameters=[
            OpenApiParameter(
                name="days", type={"type": "integer", "minimum": 1, "maximum": 365},
                location=OpenApiParameter.QUERY, required=False,
                description="Analysis window in days, 1-365 (default 30). Cannot be combined with `from_date` or `to_date`.",
            ),
            OpenApiParameter(
                name="from_date", type=OpenApiTypes.DATE, location=OpenApiParameter.QUERY, required=False,
                description=(
                    "Since 1.3 (#3105): first day of an explicit window (inclusive, board time zone), as on "
                    "`metrics/*`. When only `to_date` is sent, the window is the 90 days ending on `to_date` "
                    "(`from_date` is 89 days before it). The window "
                    "is at most 366 days. Stalled cards and current dwell are always as of now."
                ),
            ),
            OpenApiParameter(
                name="to_date", type=OpenApiTypes.DATE, location=OpenApiParameter.QUERY, required=False,
                description="Since 1.3 (#3105): last day of an explicit window (inclusive). Defaults to today.",
            ),
            OpenApiParameter(
                name="stalled_days", type={"type": "integer", "minimum": 1, "maximum": 90},
                location=OpenApiParameter.QUERY, required=False,
                description=(
                    "Stalled-card threshold in days, 1-90, for this request only: it replaces the "
                    "threshold of every column except never-stale ones. Omit to use each column's "
                    "effective threshold (#2913)."
                ),
            ),
            OpenApiParameter(
                name="swimlane_id", type={"type": "integer", "minimum": 1},
                location=OpenApiParameter.QUERY, required=False,
                description="Only cards currently in this swimlane, as on `metrics/*`.",
            ),
            OpenApiParameter(
                name="label_id", type={"type": "integer", "minimum": 1},
                location=OpenApiParameter.QUERY, required=False,
                description="Only cards currently carrying this label, as on `metrics/*`.",
            ),
            OpenApiParameter(
                name="parent_id", type={"type": "integer", "minimum": 1},
                location=OpenApiParameter.QUERY, required=False,
                description=(
                    "Since 1.3 (#2754): only the current children of this parent card, as on `metrics/*`. "
                    "Any id that is not a parent of this board's cards that you can open gets the one 400 "
                    "`parent_id: Not a parent on this board.`"
                ),
            ),
            OpenApiParameter(
                name="exclude_external_blocks", type={"type": "boolean"},
                location=OpenApiParameter.QUERY, required=False,
                description=(
                    "Since 1.3 (#3020): `true` leaves blocks categorized `external` out of the blocked "
                    "time, as on `metrics/*`. Default `false`."
                ),
            ),
            _LIMIT_PARAMETER,
        ],
        responses={200: _BOARD_ANALYTICS_RESPONSE, 400: _ANALYTICS_400, **_ADMISSION_RESPONSES},
    )
    @action(detail=True, methods=["get"])
    def analytics(self, request, pk=None):
        """Time-in-column heatmap with outlier detection and stalled cards.

        Query params:
          - ``days`` (int, default 30): window for dwell-time and velocity calculations.
          - ``from_date`` / ``to_date`` (dates, optional, since 1.3, #3105): an explicit inclusive
            window in the board's zone instead of ``days``, validated as on ``metrics/*`` (at
            most 366 days, not combined with ``days``). Stalled cards and the Current mode
            stay a snapshot of now.
          - ``stalled_days`` (int, optional): replaces every column's threshold for the
            stalled cards, except never-stale columns; omit to use each column's effective
            threshold (#2913).
          - ``swimlane_id`` / ``label_id`` (int, optional, #2280): narrow every section
            (dwell, velocity, stalled cards, blocked time) to the cards the flow service's
            ``_base_cards`` selects, so the filter means what it does on ``metrics/*``.
            An id from another board gets the same 400 as a nonexistent one.
          - ``parent_id`` (int, optional, since 1.3, #2754): narrow every section to one visible
            parent's current children, so the heatmap Table view and Export CSV follow the
            Parent filter like the ``metrics/*`` panels. Validated by the same
            ``validate_parent_id`` (one ``visible_parents`` membership check, one fixed 400).

        ``age_avg_days_per_column`` (current dwell) and
        ``throughput_avg_days_per_column`` (completed dwell) are visits from the
        flow service (#448, ADR #1532). The frozen ``avg_days_per_column`` is still
        the gap between consecutive movements, with ``effective_entry =
        max(mv.moved_at, period_cutoff)`` so a card that entered a column before
        the window contributes only its in-window portion.

        ``is_outlier`` is ``True`` when a swimlane/column cell's average dwell time
        meets or exceeds that column's effective stale threshold (#2913; never for a
        never-stale column).
        ``board_medians`` is retained in the response for backward compatibility.
        """
        # ``slim=True`` skips favorites/labels/memberships prefetches that this
        # aggregate endpoint never reads (#928).
        board, _ = get_board_for_user(pk, request.user, slim=True)
        try:
            # An empty ``days=`` reads as absent, as on ``metrics/*`` (#2788);
            # it was a 400 here. The default stays 30 (``metrics/*`` default
            # to 90): changing it would move every existing caller's numbers.
            days = int(request.query_params.get("days") or 30)
        except (ValueError, TypeError):
            return _invalid_query_param("Query param 'days' must be a positive integer.")
        if days <= 0:
            return _invalid_query_param("Query param 'days' must be a positive integer.")
        if days > 365:
            return _invalid_query_param("Query param 'days' must not exceed 365.")
        filters = _flow_query(AnalyticsFilterQuerySerializer, request, board)
        # #3105: an explicit range replaces ``days``; ``days`` keeps working unchanged without one.
        custom_range = "from_date" in filters
        if custom_range:
            days = (filters["to_date"] - filters["from_date"]).days + 1
        swimlane_filter = filters.get("swimlane_id")
        label_filter = filters.get("label_id")
        parent_filter = filters.get("parent_id")
        now = timezone.now()
        # Stall thresholds are independent of the period selector. The period controls
        # the dwell-time analysis window; staleness is how long a card has sat in its
        # current column — these are separate concepts. Each column uses its effective
        # threshold (the board's where it sets none). The stalled_days query param
        # overrides that for this request when explicitly provided.
        if "stalled_days" in request.query_params:
            try:
                stalled_days_param = int(request.query_params["stalled_days"])
            except (ValueError, TypeError):
                return _invalid_query_param("Query param 'stalled_days' must be a positive integer.")
            if stalled_days_param <= 0:
                return _invalid_query_param("Query param 'stalled_days' must be a positive integer.")
            if stalled_days_param > 90:
                return _invalid_query_param("Query param 'stalled_days' must not exceed 90.")
            effective_stalled_days = stalled_days_param
        else:
            stalled_days_param = None
            effective_stalled_days = board.staleness_threshold_days
        # The period window controls which dwell-time data feeds the heatmap.
        zone = flow_metrics.zone_of(board)
        if custom_range:
            # Dates in the board's zone, inclusive, as on ``metrics/*`` (#3105). A window
            # that runs past now ends now: the future has no stays to measure.
            flow_range = flow_metrics.date_range(filters["from_date"], filters["to_date"], now=now, zone=zone)
            period_cutoff, period_end = flow_range.start, min(flow_range.end, now)
        else:
            flow_range = flow_metrics.rolling_range(days, now=now, zone=zone)
            period_cutoff, period_end = now - datetime.timedelta(days=days), now

        with _analytics_slot(request, board, "analytics"):
            columns = list(board.columns.order_by("position"))
            # Load swimlanes into a list here so the loop at the bottom of this method
            # iterates a Python list rather than issuing a fresh queryset.  Calling
            # board.swimlanes.order_by() inside the for-statement bypasses Django's
            # prefetch cache because order_by() always creates a new queryset.
            swimlanes = list(board.swimlanes.order_by("position"))
            if swimlane_filter is not None:
                swimlanes = [sw for sw in swimlanes if sw.id == swimlane_filter]
            # Partition columns into active (dwell tracked) and done (terminal — clock stops
            # on entry). Columns match by identity, never by name (ADR #1532): a column
            # deleted and recreated under the same name is a different column, so it does
            # not inherit the old column's visits or done flag.
            done_col_ids = {c.id for c in columns if c.is_done}
            active_columns = [c for c in columns if not c.is_done]
            col_id_to_name = {c.id: c.name for c in columns}
            # Each column's effective threshold (#2913): None for done and
            # never-stale columns, which are never stalled or colored. A
            # stalled_days param replaces the number, never a "never" (AC-4 m).
            by_uid = flow_metrics.column_thresholds(board, columns)
            col_thresholds = {c.id: by_uid[c.uid] for c in columns}
            stall_cutoffs = {
                col_id: None if days_ is None else now - datetime.timedelta(
                    days=stalled_days_param if stalled_days_param is not None else days_,
                )
                for col_id, days_ in col_thresholds.items()
            }
            # Current and completed dwell come from the flow service (#448), so the
            # heatmap's Current and In period modes agree with the flow charts.
            # The heatmap's own frozen figures (avg_days_per_column, velocity,
            # stalled cards) read the same cards' movements, so they are derived
            # from the flow service's one history load, card by card as it is
            # analyzed, instead of a second read of the window (#2451). The heatmap
            # reads live cards and cards archived in the period. The dwell load
            # already holds every live card outside a done column and every card
            # archived in the period; ``extra`` adds the live done cards with a
            # movement in the 2x buffer. A live done card with none adds nothing
            # to the heatmap (no buffered stay, no velocity, never stalled, not
            # long-dwelling), so it is left out rather than loaded whole (perf-check
            # on !2451). A live done card is no dwell sample, and ``load_recent_dwell``
            # resets the gate index when only such cards were loaded, so the flow
            # answers, the wait keys included, do not move either. The term is an
            # uncorrelated, board-bounded IN, not a correlated EXISTS inside the OR
            # (#2502).
            buffer_cutoff = period_cutoff - datetime.timedelta(days=days)
            heatmap_cards: list[_HeatmapCard] = []

            def heatmap_card(card, rows):
                # The heatmap reads live cards and cards archived within the
                # period; cards archived earlier would inflate past-column counts
                # without adding value to the selected view. The flow load also
                # holds archived cards with a movement in the range, which the
                # heatmap never read.
                if card.archived_at is not None and card.archived_at < period_cutoff:
                    return
                heatmap_cards.append(_heatmap_card(
                    card, rows, now=now, days=days, period_cutoff=period_cutoff, buffer_cutoff=buffer_cutoff,
                    stall_cutoffs=stall_cutoffs, col_id_to_name=col_id_to_name, done_col_ids=done_col_ids,
                    period_end=period_end,
                ))

            # A window longer than the default can hold more history than the
            # size limit allows on an old board; refuse it up front with the
            # same analytics_too_large rather than after reading up to the
            # limit (one bounded count, only for these long windows).
            if days > flow_metrics.DEFAULT_RANGE_DAYS:
                flow_metrics.refuse_if_range_exceeds_budget(
                    board, flow_range, swimlane_id=swimlane_filter, label_id=label_filter, parent_id=parent_filter,
                )
            extra = _heatmap_extra_term(board, buffer_cutoff, done_col_ids)
            flow = flow_metrics.load_recent_dwell(
                board, flow_range, columns=columns, swimlane_id=swimlane_filter, label_id=label_filter,
                parent_id=parent_filter, also_matching=extra, on_card_rows=heatmap_card,
                # #3105: a custom window ends at midnight after to_date; current dwell is still as of now.
                now=now,
            )
            flow = _with_block_filter(flow, filters)
            current_dwell = flow_metrics.current_dwell_by_swimlane(flow)
            # Additive (#2834): the open stays Age mode cannot measure, as in MCP aging_cards (#2828).
            age_excluded = flow_metrics.current_dwell_excluded(flow, live_outside_done_only=True)
            completed_dwell = flow_metrics.completed_dwell_by_swimlane(flow, flow_range)
            current_wait, current_work = flow_metrics.current_split_by_swimlane(flow)
            completed_wait, completed_work = flow_metrics.completed_split_by_swimlane(flow, flow_range)
            gated_columns = [col for col in active_columns if col.uid in flow.gate_last]
            stage_subs = flow_metrics.stage_sub_columns(flow)
            current_subs = flow_metrics.current_sub_column_medians_by_swimlane(flow)
            completed_subs = flow_metrics.completed_sub_column_medians_by_swimlane(flow, flow_range)
            blocked = flow_metrics.blocked_time(flow, flow_range)
            # Everything read from the flow service is now in the dicts above.
            del flow

            swimlane_results = []
            all_col_dwells: dict[str, list[float]] = {c.name: [] for c in active_columns}

            # The order the heatmap always read its cards in (swimlane, then card
            # position; id breaks the ties the database used to break arbitrarily),
            # so the dwell lists, and the stalled list, fill in the same order.
            heatmap_cards.sort(key=lambda c: (c.swimlane_id, c.position, c.id))
            cards_by_swimlane: dict[int, list] = {}
            for _c in heatmap_cards:
                cards_by_swimlane.setdefault(_c.swimlane_id, []).append(_c)

            # swimlane id -> unrounded (avg, age, throughput) means, for the outlier flags.
            raw_means: dict[int, tuple] = {}
            for swimlane in swimlanes:
                check_deadline()
                cards = cards_by_swimlane.get(swimlane.id, [])
                # col_dwells: period-filtered, clamped entry — feeds avg_days_per_column (deprecated).
                col_dwells: dict[str, list[float]] = {c.name: [] for c in active_columns}
                # Measured visits from the flow service, by column uid.
                throughput_dwells = completed_dwell.get(swimlane.id, {})
                age_dwells = current_dwell.get(swimlane.id, {})
                stalled_cards = []
                deal_velocity_days = []

                for card in cards:
                    for col_name, dwell in card.dwells:
                        col_dwells[col_name].append(dwell)
                        all_col_dwells[col_name].append(dwell)
                    if card.velocity is not None:
                        deal_velocity_days.append(card.velocity)
                    if card.stalled is not None:
                        stalled_cards.append(card.stalled)

                def _mean(vals: list[float]) -> float | None:
                    return sum(vals) / len(vals) if vals else None

                def _rounded(means: dict) -> dict:
                    return {k: (round(v, 1) if v is not None else None) for k, v in means.items()}

                # Outliers compare the unrounded means: a rounded 6.96 reads 7.0 and
                # would flag against a 7-day threshold it never reached (#2297).
                raw_avg = {col.name: _mean(col_dwells[col.name]) for col in active_columns}
                raw_throughput = {col.name: _mean(throughput_dwells.get(col.uid, [])) for col in active_columns}
                raw_age = {col.name: _mean(age_dwells.get(col.uid, [])) for col in active_columns}
                avg_days = _rounded(raw_avg)
                throughput_avg = _rounded(raw_throughput)
                throughput_count = {col.name: len(throughput_dwells.get(col.uid, [])) for col in active_columns}
                age_avg = _rounded(raw_age)
                raw_means[swimlane.id] = (raw_avg, raw_age, raw_throughput)

                swimlane_results.append({
                    "id": swimlane.id,
                    "name": swimlane.name,
                    # Deprecated field — kept for backward compatibility; use throughput_avg_days_per_column.
                    "avg_days_per_column": avg_days,
                    "is_outlier": {},  # populated below
                    # Age mode: current dwell, not age, whatever the field name says (ADR #1532).
                    "age_avg_days_per_column": age_avg,
                    "age_is_outlier": {},  # populated below
                    # In period mode (UI name; the field keeps its throughput_ name): completed dwell, visits that closed in the period.
                    "throughput_avg_days_per_column": throughput_avg,
                    "throughput_card_count_per_column": throughput_count,
                    "throughput_is_outlier": {},  # populated below
                    "age_is_warning": {},  # populated below (#2306)
                    "throughput_is_warning": {},  # populated below (#2306)
                    "age_heat_level": {},  # populated below (#2331)
                    "throughput_heat_level": {},  # populated below (#2331)
                    # Additive (#2360): wait means beside the two dwell means above,
                    # over visits with a gate record only (#2752), keyed only by
                    # gated stages so a plain stage reads unchanged.
                    "throughput_wait_avg_days_per_column": _rounded({
                        col.name: _mean(completed_wait.get(swimlane.id, {}).get(col.uid, [])) for col in gated_columns
                    }),
                    "age_wait_avg_days_per_column": _rounded({
                        col.name: _mean(current_wait.get(swimlane.id, {}).get(col.uid, [])) for col in gated_columns
                    }),
                    # Additive (#2750): the work means over the same visits, so
                    # work + wait is the mean of the recorded visits' time.
                    "throughput_work_avg_days_per_column": _rounded({
                        col.name: _mean(completed_work.get(swimlane.id, {}).get(col.uid, [])) for col in gated_columns
                    }),
                    "age_work_avg_days_per_column": _rounded({
                        col.name: _mean(current_work.get(swimlane.id, {}).get(col.uid, [])) for col in gated_columns
                    }),
                    # Additive (#2764): per-sub-column medians, keyed like the
                    # maps above, only where this lane has a sample.
                    "throughput_sub_column_medians": {
                        col.name: completed_subs[swimlane.id][col.uid]
                        for col in gated_columns if col.uid in completed_subs.get(swimlane.id, {})
                    },
                    "age_sub_column_medians": {
                        col.name: current_subs[swimlane.id][col.uid]
                        for col in gated_columns if col.uid in current_subs.get(swimlane.id, {})
                    },
                    "deal_velocity_days": (
                        round(sum(deal_velocity_days) / len(deal_velocity_days), 1)
                        if deal_velocity_days else None
                    ),
                    "stalled_cards": stalled_cards,
                })

            board_medians = {
                col.name: (
                    round(statistics.median(all_col_dwells[col.name]), 1)
                    if all_col_dwells[col.name] else None
                )
                for col in active_columns
            }
            # is_outlier / age_is_outlier / throughput_is_outlier use each column's effective
            # threshold (#2913 AC-11; not stalled_days), so cell coloring is anchored to the
            # configured thresholds regardless of any stalled_days override. A never-stale
            # column has none and is never colored. A board's stored 0 reads as 1 (#3022).
            def _flags(means: dict) -> dict:
                return {
                    col.name: (
                        col_thresholds[col.id] is not None
                        and means[col.name] is not None and means[col.name] >= col_thresholds[col.id]
                    )
                    for col in active_columns
                }

            # The warning band is the card aging tint's rule, not a second one: the
            # single source of truth is ``warningFraction``/``agingStage`` in
            # frontend/src/utils/agingTint.ts (#1841), mirrored here exactly —
            # ``stale_warning_pct`` is the share of the threshold used before the
            # warning starts, 0 turns the band off, 100 leaves it empty, and the ratio
            # divides by max(1, threshold) as the heatmap does. It is served because
            # the client only sees the rounded mean, and a rounded 3.46 reads 3.5 and
            # would turn yellow against a 3.5-day boundary it never reached (#2306).
            pct = board.stale_warning_pct
            warn_fraction = min(100, pct) / 100 if pct > 0 else None

            def _warnings(means: dict) -> dict:
                # ratio < 1 (not "not an outlier"): at threshold 0 every cell is an outlier
                # (mean >= 0) yet a 0.3-day cell is still under the 1-day floor the ratio uses.
                return {
                    col.name: (
                        warn_fraction is not None
                        and col_thresholds[col.id] is not None
                        and means[col.name] is not None
                        and warn_fraction <= means[col.name] / max(1, col_thresholds[col.id]) < 1
                    )
                    for col in active_columns
                }

            def _heat_levels(means: dict) -> dict:
                # The whole tier from the unrounded mean, with the 1-day floor on every
                # tier (#2331). ``is_outlier`` keeps its documented ``mean >= threshold``
                # rule, which at threshold 0 is true for every cell; the heatmap needs the
                # floored comparison the warning band already uses, so it is served here
                # rather than rebuilt in the browser from a rounded value.
                levels = {}
                for col in active_columns:
                    mean = means[col.name]
                    if mean is None or col_thresholds[col.id] is None:
                        levels[col.name] = None
                        continue
                    ratio = mean / max(1, col_thresholds[col.id])
                    if ratio >= 1:
                        levels[col.name] = "high"
                    elif warn_fraction is not None and ratio >= warn_fraction:
                        levels[col.name] = "warning"
                    else:
                        levels[col.name] = "ok"
                return levels

            for sw in swimlane_results:
                raw_avg, raw_age, raw_throughput = raw_means[sw["id"]]
                sw["is_outlier"] = _flags(raw_avg)
                sw["age_is_outlier"] = _flags(raw_age)
                sw["throughput_is_outlier"] = _flags(raw_throughput)
                sw["age_is_warning"] = _warnings(raw_age)
                sw["throughput_is_warning"] = _warnings(raw_throughput)
                sw["age_heat_level"] = _heat_levels(raw_age)
                sw["throughput_heat_level"] = _heat_levels(raw_throughput)

            limit = filters.get("limit")
            sampled = False
            swimlanes_total = len(swimlane_results)
            if limit is not None and swimlanes_total > limit:
                # The rows first (#2548), so the stalled-card cut below spends its
                # budget on the lanes that are shown. Every row is complete before
                # the cut, so a kept row reads exactly as it does uncapped.
                swimlane_results = _cut_swimlane_rows(swimlane_results, limit)
                sampled = True
            medians_truncated = False
            if limit is not None:
                # After the row cut, so the cap spends its rows on the lanes that are shown (#2833).
                medians_truncated = _cap_sub_column_medians(swimlane_results)
                sampled = sampled or medians_truncated
                # One cut across the board, not per swimlane (#2429): a 1,000-lane
                # board with a few stalled cards each is thousands of cards, and the
                # heatmap reads only each lane's count. The cut keeps the board's
                # longest-unmoved cards, each lane's list in its usual order.
                ranked = sorted(
                    ((-card["days_since_move_exact"], card["id"]) for sw in swimlane_results for card in sw["stalled_cards"]),
                )
                keep = {card_id for _, card_id in ranked[:limit]}
                sampled = sampled or len(ranked) > limit
                for sw in swimlane_results:
                    sw["stalled_cards_total"] = len(sw["stalled_cards"])
                    sw["stalled_cards"] = [card for card in sw["stalled_cards"] if card["id"] in keep]

            return _rendered(self, request, {
                "days": days,
                "columns": [c.name for c in columns],
                "done_columns": [c.name for c in columns if c.is_done],
                "board_medians": board_medians,  # kept for backward compat
                "swimlanes": swimlane_results,
                "stalled_threshold_days": effective_stalled_days,
                "staleness_threshold_days": board.staleness_threshold_days,
                "stale_warning_pct": board.stale_warning_pct,
                # Additive (#2913): per-column thresholds and their recent changes.
                "column_stale_threshold_days": {c.name: col_thresholds[c.id] for c in columns},
                **_threshold_changes(board, active_columns, since=period_cutoff, until=period_end),
                # Additive (#1149): blocked time per column and top reasons.
                "blocked": blocked,
                # Additive (#2764): the gated, not-done columns' sub-columns, by column name.
                "sub_columns": {col.name: stage_subs[col.uid] for col in gated_columns},
                # Additive (#2834): cards left out of Age mode (current dwell) for broken or missing history.
                "age_excluded_incomplete_history": age_excluded,
                **(
                    {
                        "sampled": sampled, "swimlanes_total": swimlanes_total,
                        # Additive (#2833): the median maps were emptied on rows past the cap.
                        "sub_column_medians_truncated": medians_truncated,
                        "sub_column_medians_row_limit": _SUB_COLUMN_MEDIANS_ROW_CAP,
                    }
                    if limit is not None else {}
                ),
            })

    @extend_schema(
        summary="Cycle time per completed card, with percentiles",
        parameters=[*_FLOW_FILTER_PARAMETERS, *_FLOW_GROUP_PARAMETERS, _LIMIT_PARAMETER],
        responses={200: _CYCLE_TIME_RESPONSE, 400: _FLOW_400, **_ADMISSION_RESPONSES},
    )
    @action(detail=True, methods=["get"], url_path="metrics/cycle-time")
    def metrics_cycle_time(self, request, pk=None):
        """Cycle time of the cards whose first completion falls in the range."""
        board, _ = get_board_for_user(pk, request.user, slim=True)
        params = _flow_query(CappedGroupedFlowMetricsQuerySerializer, request, board)
        with _analytics_slot(request, board, "metrics_cycle_time"):
            now = timezone.now()
            flow_range = _flow_range(params, now, board)
            flow = _load_range_flow(board, params, now, flow_range)
            return _rendered(self, request, _cycle_time_payload(flow, flow_range, _grouping(board, params, flow, request.user), params.get("limit")))

    @extend_schema(
        summary="Per-swimlane cycle time, trend, blocked share and status against the board",
        description=(
            "A card counts under the swimlane it was in at the time (#2334): finished cards, their "
            "median, 85th percentile and rolling median under the swimlane of their first completion, "
            "`in_progress` under the current swimlane, and blocked share split across the swimlanes a "
            "card was in while in progress. A completion in a deleted swimlane is in `board` only."
        ),
        parameters=[
            *(p for p in _FLOW_FILTER_PARAMETERS if p.name != "swimlane_id"),
            OpenApiParameter(
                name="group_by_field_id", type={"type": "integer", "format": "int64", "minimum": 1},
                location=OpenApiParameter.QUERY, required=False,
                description=(
                    "A dropdown or checkbox swimlane custom field of this board (an admin-only field only for board admins). Adds `grouping` and "
                    "each swimlane's `group`."
                ),
            ),
        ],
        responses={200: _SWIMLANE_COMPARISON_RESPONSE, 400: _FLOW_400, **_ADMISSION_RESPONSES},
    )
    @action(detail=True, methods=["get"], url_path="metrics/swimlanes")
    def metrics_swimlanes(self, request, pk=None):
        """One row per swimlane for the Swimlanes tab, with the board median (#2266)."""
        board, role = get_board_for_user(pk, request.user, slim=True)
        params = _flow_query(SwimlaneComparisonQuerySerializer, request, board, role=role)
        with _analytics_slot(request, board, "metrics_swimlanes"):
            now = timezone.now()
            flow_range = _flow_range(params, now, board)
            flow = _load_range_flow(board, params, now, flow_range)
            lanes = list(board.swimlanes.order_by("position", "id"))
            return _rendered(self, request, flow_metrics.swimlane_comparison(
                flow, flow_range, lanes, params.get("group_by_field_id"),
            ))

    @extend_schema(
        summary="Cards completed per whole ISO week or day in the board's `time_zone` (UTC when null)",
        parameters=[
            *_FLOW_FILTER_PARAMETERS,
            *_FLOW_GROUP_PARAMETERS,
            OpenApiParameter(
                name="period", type={"type": "string", "enum": ["day", "week"]},
                location=OpenApiParameter.QUERY, required=False,
                description="Bucket size (default `week`). Only whole periods inside the range are reported.",
            ),
            _LIMIT_PARAMETER,
        ],
        responses={200: _THROUGHPUT_RESPONSE, 400: _FLOW_400, **_ADMISSION_RESPONSES},
    )
    @action(detail=True, methods=["get"], url_path="metrics/throughput")
    def metrics_throughput(self, request, pk=None):
        """Completed cards per whole period, with the median of the period counts."""
        board, _ = get_board_for_user(pk, request.user, slim=True)
        params = _flow_query(ThroughputQuerySerializer, request, board)
        with _analytics_slot(request, board, "metrics_throughput"):
            now = timezone.now()
            flow_range = _flow_range(params, now, board)
            flow = _load_range_flow(board, params, now, flow_range)
            return _rendered(self, request, _throughput_payload(
                flow, flow_range, params["period"], _grouping(board, params, flow, request.user), params.get("limit"),
            ))

    @extend_schema(
        summary="Cards per column at the end of each day in the board's `time_zone` (UTC when null), or the cards behind one day",
        parameters=[
            *_FLOW_FILTER_PARAMETERS,
            OpenApiParameter(
                name="date", type=OpenApiTypes.DATE, location=OpenApiParameter.QUERY, required=False,
                description=(
                    "Return the cards behind this day's counts instead of the diagram. "
                    "Must be a whole day in the board's `time_zone` (UTC when null) before today."
                ),
            ),
            OpenApiParameter(
                name="limit", type={"oneOf": [
                    {"type": "integer", "format": "int64", "minimum": 1, "maximum": MAX_DB_INT},
                    {"type": "string", "enum": ["all"]},
                ]},
                location=OpenApiParameter.QUERY, required=False,
                description=(
                    "Added in 1.3 (#2779), only with `date`. Cap each band's `card_uids` at this many; "
                    "`all`, or no `limit`, lists every card, as before. With `limit` each band adds "
                    "`card_uids_total`, the response adds `sampled`, and `cards` describes only the listed cards. "
                    "Without `date` it is ignored."
                ),
            ),
        ],
        responses={200: PolymorphicProxySerializer(
            component_name="FlowCumulativeFlowResponse",
            serializers=[_CUMULATIVE_FLOW_RESPONSE, _CUMULATIVE_FLOW_DAY_RESPONSE],
            resource_type_field_name=None,
        ), 400: _FLOW_400, **_ADMISSION_RESPONSES},
    )
    @action(detail=True, methods=["get"], url_path="metrics/cumulative-flow")
    def metrics_cumulative_flow(self, request, pk=None):
        """The cumulative flow diagram and its bottleneck, or one day's cards with ``date``."""
        board, _ = get_board_for_user(pk, request.user, slim=True)
        params = _flow_query(CumulativeFlowQuerySerializer, request, board)
        now = timezone.now()
        day = params.get("date")
        zone = flow_metrics.zone_of(board)
        if day is not None and day >= now.astimezone(zone).date():
            # Today is still running, so it is never a bucket (ADR "Whole days"),
            # and "today" is the board's (#2051). A UTC board keeps its message.
            # The label comes from the resolved zone, never the stored text: a
            # name the tz database lacks reads as UTC here, and its raw value is
            # user-chosen text that must not be echoed.
            raise CodedValidationError(
                INVALID_QUERY_PARAM, f"date must be a whole {getattr(zone, 'key', 'UTC')} day before today.",
            )
        with _analytics_slot(request, board, "metrics_cumulative_flow"):
            if day is None:
                flow_range = _flow_range(params, now, board)
                flow = flow_metrics.load_cumulative_flow(
                    board, flow_range, now=now, swimlane_id=params.get("swimlane_id"), label_id=params.get("label_id"), parent_id=params.get("parent_id"),
                )
                return _rendered(self, request, flow_metrics.cumulative_flow(flow, flow_range))
            # One day's card list names every card resting in each band that day,
            # finished work from any year included, so every filtered card is
            # loaded, but only the few rows that decide where it rests at the end
            # of that day, not its whole history (#2444).
            flow = flow_metrics.load_cumulative_day(
                board, day, now=now, swimlane_id=params.get("swimlane_id"), label_id=params.get("label_id"), parent_id=params.get("parent_id"),
            )
            payload = flow_metrics.cumulative_flow_cards(flow, day, zone=zone)
            _cap_day_bands(payload, params.get("limit"))
            # Only the listed uids: with ``limit`` the directory shrinks with the lists (#2779).
            payload["cards"] = flow_metrics.card_directory(
                flow, (uid for column in payload["columns"] for uid in column["card_uids"]),
            )
            # ``flow`` holds the cards resting in a column that day: let it go before the JSON
            # encoding, the request's other large allocation (#2962).
            del flow
            return _rendered(self, request, payload)

    @extend_schema(
        summary="Age of the cards in progress, with the cycle-time percentiles for the aging zones",
        parameters=[*_FLOW_FILTER_PARAMETERS, *_FLOW_GROUP_PARAMETERS, _LIMIT_PARAMETER],
        responses={200: _WIP_AGE_RESPONSE, 400: _FLOW_400, **_ADMISSION_RESPONSES},
    )
    @action(detail=True, methods=["get"], url_path="metrics/wip-age")
    def metrics_wip_age(self, request, pk=None):
        """WIP age. A snapshot: the range moves only ``cycle_time_percentiles``."""
        board, _ = get_board_for_user(pk, request.user, slim=True)
        params = _flow_query(CappedGroupedFlowMetricsQuerySerializer, request, board)
        with _analytics_slot(request, board, "metrics_wip_age"):
            now = timezone.now()
            flow_range = _flow_range(params, now, board)
            flow = _load_range_flow(board, params, now, flow_range)
            return _rendered(self, request, _wip_age_payload(flow, flow_range, _grouping(board, params, flow, request.user), params.get("limit")))

    @extend_schema(
        summary="Completed dwell time per column, with percentiles",
        parameters=[*_FLOW_FILTER_PARAMETERS, *_FLOW_GROUP_PARAMETERS],
        responses={200: _DWELL_RESPONSE, 400: _FLOW_400, **_ADMISSION_RESPONSES},
    )
    @action(detail=True, methods=["get"], url_path="metrics/dwell")
    def metrics_dwell(self, request, pk=None):
        """Per-column percentiles of the visits that closed in the range (#2260)."""
        board, _ = get_board_for_user(pk, request.user, slim=True)
        params = _flow_query(GroupedFlowMetricsQuerySerializer, request, board)
        with _analytics_slot(request, board, "metrics_dwell"):
            now = timezone.now()
            flow_range = _flow_range(params, now, board)
            flow = _load_range_flow(board, params, now, flow_range)
            return _rendered(self, request, _dwell_payload(flow, flow_range, _grouping(board, params, flow, request.user)))

    @extend_schema(
        summary="Blocked time per column and reason, and the cards blocked now",
        parameters=_FLOW_FILTER_PARAMETERS,
        responses={200: _BLOCKED_RESPONSE, 400: _FLOW_400, **_ADMISSION_RESPONSES},
    )
    @action(detail=True, methods=["get"], url_path="metrics/blocked")
    def metrics_blocked(self, request, pk=None):
        """Blocked time inside the range, under the same filters as the other metrics (#2260)."""
        board, _ = get_board_for_user(pk, request.user, slim=True)
        params = _flow_query(FlowMetricsQuerySerializer, request, board)
        with _analytics_slot(request, board, "metrics_blocked"):
            now = timezone.now()
            # Only live not-done cards: the block rows are their own query, and
            # blocked_now counts only those cards (see load_live_wip).
            flow = _with_block_filter(flow_metrics.load_live_wip(
                board, swimlane_id=params.get("swimlane_id"), label_id=params.get("label_id"), parent_id=params.get("parent_id"), now=now,
            ), params)
            return _rendered(self, request, flow_metrics.blocked_summary(flow, _flow_range(params, now, board)))

    @extend_schema(
        summary="Cards that need attention: blocked, past the cycle-time p85, or stalled",
        parameters=[*_FLOW_FILTER_PARAMETERS, _LIMIT_PARAMETER],
        responses={200: _ATTENTION_RESPONSE, 400: _FLOW_400, **_ADMISSION_RESPONSES},
    )
    @action(detail=True, methods=["get"], url_path="metrics/attention")
    def metrics_attention(self, request, pk=None):
        """A snapshot: the range moves only the cycle-time p85 (#2260)."""
        board, _ = get_board_for_user(pk, request.user, slim=True)
        params = _flow_query(AttentionQuerySerializer, request, board)
        with _analytics_slot(request, board, "metrics_attention"):
            now = timezone.now()
            flow_range = _flow_range(params, now, board)
            flow = _load_range_flow(board, params, now, flow_range)
            return _rendered(self, request, _attention_payload(board, flow, flow_range, params.get("limit")))

    @extend_schema(
        summary="The parents of this board's cards that the caller can open",
        description=(
            "Added in 1.3 (#2754). The choices for the `parent_id` filter and whether `group_by=parent` has "
            "anything to show. Only parents on boards the caller can open are listed; a parent on any other "
            "board is left out, never named or counted. Unarchived parents come first, then archived ones, "
            "each by title. `term` is the parent boards' singular name for a parent (for example "
            "`Initiative`) when every listed parent's board uses the same one, else `null` (say `Parent`); "
            "`term_plural` is the same for the plural (`Initiatives`, else `null`: say `Parents`). "
            "`card_count` is the parent's live children on this board."
        ),
        responses={
            200: inline_serializer(
                name="FlowParentsResponse",
                fields={
                    "term": serializers.CharField(allow_null=True),
                    "term_plural": serializers.CharField(allow_null=True),
                    "parents": inline_serializer(
                        name="FlowParent",
                        many=True,
                        fields={
                            "id": serializers.IntegerField(),
                            "title": serializers.CharField(),
                            "archived": serializers.BooleanField(),
                            "card_count": serializers.IntegerField(),
                        },
                    ),
                },
            ),
        },
    )
    @action(detail=True, methods=["get"], url_path="metrics/parents")
    def metrics_parents(self, request, pk=None):
        """No history is replayed: one links read plus the role batch, so no analytics slot."""
        board, _ = get_board_for_user(pk, request.user, slim=True)
        parents = flow_grouping.visible_parents(board, request.user)
        terms = {entry["parent_name_singular"] for entry in parents.values()}
        # The plural reads only the boards of listed parents, which the caller can open.
        plurals = set(
            Board.objects.filter(pk__in={entry["board_id"] for entry in parents.values()})
            .values_list("parent_name_plural", flat=True)
        ) if parents else set()
        ordered = sorted(parents.items(), key=lambda item: (item[1]["archived"], item[1]["title"].casefold(), item[0]))
        return Response({
            "term": next(iter(terms)) if len(terms) == 1 and "" not in terms else None,
            "term_plural": next(iter(plurals)) if len(plurals) == 1 and "" not in plurals else None,
            "parents": [
                {"id": pk_, "title": entry["title"], "archived": entry["archived"], "card_count": entry["card_count"]}
                for pk_, entry in ordered
            ],
        })

    @extend_schema(
        summary="Every Analytics overview chart from one history load",
        description=(
            "Added in 1.3 (#2426). The cycle-time, throughput, cumulative-flow, wip-age, dwell, blocked and "
            "attention responses for one query, each exactly what its own endpoint returns, computed from "
            "one load of the board's history instead of seven. The cumulative-flow `date` drill-down and "
            "`metrics/swimlanes` stay on their own endpoints."
        ),
        parameters=[
            *_FLOW_FILTER_PARAMETERS,
            *_FLOW_GROUP_PARAMETERS,
            OpenApiParameter(
                name="period", type={"type": "string", "enum": ["day", "week"]},
                location=OpenApiParameter.QUERY, required=False,
                description="Bucket size of the `throughput` section (default `week`).",
            ),
            _LIMIT_PARAMETER,
        ],
        responses={200: _OVERVIEW_RESPONSE, 400: _FLOW_400, **_ADMISSION_RESPONSES},
    )
    @action(detail=True, methods=["get"], url_path="metrics/overview")
    def metrics_overview(self, request, pk=None):
        """The overview's seven sections from one range load (#2426).

        WHY one load serves all seven: ``load_cumulative_flow`` is
        ``load_range_flow`` plus the settled cumulative-flow bands, which only
        ``cumulative_flow`` reads, so cycle time, throughput, WIP age, dwell
        and attention see exactly the snapshot their endpoints load. Blocked
        reads its block rows by its own query and counts ``blocked_now`` over
        the live not-done cards, which every range load keeps (``can_affect_range``
        keeps every live card), so it matches ``load_live_wip`` too. The
        metric functions only read the snapshot, so sharing it cannot leak one
        section into another; ``FlowOverviewTests`` pins every section against
        its own endpoint.
        """
        board, _ = get_board_for_user(pk, request.user, slim=True)
        params = _flow_query(FlowOverviewQuerySerializer, request, board)
        with _analytics_slot(request, board, "metrics_overview"):
            now = timezone.now()
            flow_range = _flow_range(params, now, board)
            flow = _with_block_filter(flow_metrics.load_cumulative_flow(
                board, flow_range, now=now, swimlane_id=params.get("swimlane_id"), label_id=params.get("label_id"), parent_id=params.get("parent_id"),
            ), params)
            grouping = _grouping(board, params, flow, request.user)
            limit = params.get("limit")
            sections = {
                "cycle_time": _cycle_time_payload(flow, flow_range, grouping, limit),
                "throughput": _throughput_payload(flow, flow_range, params["period"], grouping, limit),
                "cumulative_flow": flow_metrics.cumulative_flow(flow, flow_range),
                "wip_age": _wip_age_payload(flow, flow_range, grouping, limit, cap=_OVERVIEW_WIP_AGE_SAMPLE_CAP),
                "dwell": _dwell_payload(flow, flow_range, grouping),
                "blocked": flow_metrics.blocked_summary(flow, flow_range),
                "attention": _attention_payload(board, flow, flow_range, limit),
            }
            response = _rendered(self, request, sections)
            # Only with an integer ``limit``, when every list already says it was cut, and only
            # when the body is near 1 MiB, so an ordinary Overview is rendered once (#2854).
            if limit is not None and len(response.content) > OVERVIEW_BYTE_BUDGET - _OVERVIEW_BYTE_MARGIN:
                _fit_overview_sections(sections, flow, request.accepted_media_type)
                return _rendered(self, request, sections)
            return response

    @extend_schema(
        summary="When the next cards may be finished, or how many by a date, from the board's recent pace",
        description=(
            "Added in 1.3 (#1100). Replays the finished-card counts of past whole days at random, many times, and "
            "returns what happened in 50, 85 and 95% of the runs. It counts whichever cards finish next in the "
            "selected scope, including work added later. The same history always gives the same answer."
        ),
        parameters=[
            *(p for p in _FLOW_FILTER_PARAMETERS if p.name != "exclude_external_blocks"),
            OpenApiParameter(
                name="cards", type={"type": "integer", "minimum": 1, "maximum": forecast.MAX_CARDS},
                location=OpenApiParameter.QUERY, required=False,
                description="When will this many cards be finished? Send exactly one of `cards` and `by_date`.",
            ),
            OpenApiParameter(
                name="by_date", type=OpenApiTypes.DATE, location=OpenApiParameter.QUERY, required=False,
                description=(
                    "How many cards will be finished by the end of this day (`YYYY-MM-DD`)? From tomorrow to "
                    f"{forecast.HORIZON_DAYS} days from today, in the board's `time_zone` (UTC when null)."
                ),
            ),
        ],
        responses={200: _FORECAST_RESPONSE, 400: _FLOW_400, **_ADMISSION_RESPONSES},
    )
    @action(detail=True, methods=["get"], url_path="metrics/forecast")
    def metrics_forecast(self, request, pk=None):
        """A 50/85/95% forecast from the scope's own daily throughput (#1100).

        The clock is read once, before validation: the wait for a slot can
        cross midnight, and a ``by_date`` accepted as tomorrow must still be
        one day away when the runs are drawn.
        """
        board, _ = get_board_for_user(pk, request.user, slim=True)
        now = timezone.now()
        params = _flow_query(ForecastQuerySerializer, request, board, now=now)
        with _analytics_slot(request, board, "metrics_forecast"):
            flow_range = _flow_range(params, now, board)
            sample = flow_metrics.daily_finishes(_load_range_flow(board, params, now, flow_range), flow_range)
            return _rendered(self, request, _forecast_payload(params, sample, flow_range.local_date(now)))

    @extend_schema(
        operation_id="api_v1_boards_timeline_list",
        summary="Board activity: moves, field changes and gate transitions of every card",
        description=(
            "*Since 1.3.* The card timeline's entries for the whole board, newest first, each with the "
            "`card` it is about. Any board role may read it.\n\n"
            "Page with `cursor`: pass the previous answer's `next_cursor` until it is null. There is no "
            "total count. This is a history view, not a sync feed: a change that commits late can appear "
            "above a page already read. To follow changes, use `GET /boards/{id}/events/`.\n\n"
            "A deleted card's moves stay listed (`card.deleted` true, `card.id` null); its other entries "
            "do not. Clients that do not know a `kind` or `event_type` should skip the entry."
        ),
        parameters=[
            OpenApiParameter(
                name="event_types",
                type={"type": "array", "items": {
                    "type": "string", "enum": timeline_service.BOARD_EVENT_GROUPS,
                }},
                location=OpenApiParameter.QUERY, required=False, style="form", explode=False,
                description=(
                    "Comma-separated groups; an entry in any of them is included. Omit for every entry. "
                    "The card timeline's groups, plus `archive` (the archive and restore part of `move`) "
                    "and `block` (the manual block part of `field`)."
                ),
            ),
            OpenApiParameter(
                name="actor_id", type=OpenApiTypes.INT64,
                location=OpenApiParameter.QUERY, required=False,
                description="Only entries made by this user.",
            ),
            OpenApiParameter(
                name="swimlane_id", type=OpenApiTypes.INT64,
                location=OpenApiParameter.QUERY, required=False,
                description=(
                    "Only entries of cards **now** in this swimlane, wherever they were at the time. "
                    "Deleted cards are in none."
                ),
            ),
            OpenApiParameter(
                name="since", type=OpenApiTypes.DATE,
                location=OpenApiParameter.QUERY, required=False,
                description="First day to include (`YYYY-MM-DD`), in the board's `time_zone` (UTC when null).",
            ),
            OpenApiParameter(
                name="until", type=OpenApiTypes.DATE,
                location=OpenApiParameter.QUERY, required=False,
                description="Last day to include (`YYYY-MM-DD`), in the board's `time_zone` (UTC when null).",
            ),
            OpenApiParameter(
                name="limit",
                type={
                    "type": "integer", "minimum": 1, "maximum": _TIMELINE_MAX_LIMIT,
                    "default": _TIMELINE_DEFAULT_LIMIT,
                },
                location=OpenApiParameter.QUERY, required=False,
                description="Entries per page.",
            ),
            OpenApiParameter(
                name="cursor", type=OpenApiTypes.STR,
                location=OpenApiParameter.QUERY, required=False,
                description="The previous page's `next_cursor`. Send the same filters with it.",
            ),
        ],
        responses={
            200: inline_serializer(
                name="BoardTimelinePage",
                fields={
                    "results": BoardTimelineEntrySerializer(many=True),
                    "next_cursor": serializers.CharField(allow_null=True),
                },
            ),
            400: _TIMELINE_400,
        },
    )
    @action(detail=True, methods=["get"], url_path="timeline")
    def timeline(self, request, pk=None):
        """The board's merged history feed (#446); see ``services/timeline.py``.

        Read by every board role, as ``movements/`` and each card's timeline
        are, so it adds no exposure beyond reading those card by card.
        """
        board, _role = get_board_for_user(pk, request.user, slim=True)
        params = request.query_params

        groups = frozenset(g.strip() for g in params.get("event_types", "").split(",") if g.strip())
        unknown = groups.difference(timeline_service.BOARD_EVENT_GROUPS)
        if unknown:
            return _invalid_query_param(
                f"Invalid event_types: {', '.join(sorted(unknown))}. "
                f"Valid groups: {', '.join(sorted(timeline_service.BOARD_EVENT_GROUPS))}."
            )

        ids = {}
        for param in ("actor_id", "swimlane_id"):
            raw = params.get(param)
            ids[param] = _parse_id(raw) if raw else None
            if raw and ids[param] is None:
                return _invalid_query_param(f"{param} must be an integer.")

        # Inclusive days in the board's zone, as ``movements`` reads them (#2788).
        zone = _movement_day_zone(board)
        instants = {}
        for param, extra_days in (("since", 0), ("until", 1)):
            raw = params.get(param)
            day = _parse_iso_date(raw) if raw else None
            if raw and day is None:
                return _invalid_query_param(f"{param} must be a valid ISO date.")
            try:
                instants[param] = (
                    _local_day_start(day + datetime.timedelta(days=extra_days), zone) if day else None
                )
            except OverflowError:
                # The day after date.max: no upper bound, which matches every row.
                instants[param] = None

        limit = _TIMELINE_DEFAULT_LIMIT
        if params.get("limit"):
            limit = _parse_id(params["limit"])
            if limit is None:
                return _invalid_query_param("limit must be an integer.")
            if not 1 <= limit <= _TIMELINE_MAX_LIMIT:
                return _invalid_query_param(f"limit must be between 1 and {_TIMELINE_MAX_LIMIT}.")

        cursor = None
        if params.get("cursor"):
            try:
                cursor = timeline_service.decode_cursor(params["cursor"])
            except timeline_service.InvalidCursor:
                return _invalid_query_param("cursor is not valid. Start again without it.")

        entries, next_cursor = timeline_service.board_timeline_page(
            board, timeline_service.BoardTimelineFilters(groups=groups, **ids, **instants), limit, request.user, cursor,
        )
        return Response({
            "results": BoardTimelineEntrySerializer(entries, many=True).data,
            "next_cursor": next_cursor,
        })

    @extend_schema(
        summary="List board-level movement history with filtering and offset pagination",
        # Every filter is parsed by hand in movements() below (#1975).
        parameters=[
            *(
                OpenApiParameter(
                    name=name, type={"type": "integer", "format": "int64"},
                    location=OpenApiParameter.QUERY, required=False, description=description,
                )
                for name, description in (
                    ("swimlane_id", "Filter by the card's current swimlane ID."),
                    ("to_column_id", "Filter by destination column ID."),
                    ("moved_by_id", "Filter by the ID of the user who performed the move."),
                    ("parent_id", (
                        "Since 1.3 (#2209): only movements of cards whose parent is this card. A parent "
                        "the caller cannot open, or a missing one, returns an empty page."
                    )),
                )
            ),
            OpenApiParameter(
                name="moved_after", type=OpenApiTypes.DATE,
                location=OpenApiParameter.QUERY, required=False,
                description=(
                    "Include movements on or after this date (`YYYY-MM-DD`), a day in the board's "
                    "`time_zone` (UTC when null; since 1.3, #2788)."
                ),
            ),
            OpenApiParameter(
                name="moved_before", type=OpenApiTypes.DATE,
                location=OpenApiParameter.QUERY, required=False,
                description=(
                    "Include movements on or before this date (`YYYY-MM-DD`), a day in the board's "
                    "`time_zone` (UTC when null; since 1.3, #2788)."
                ),
            ),
            OpenApiParameter(
                name="exclude_type", type={"type": "array", "items": {"type": "string"}},
                location=OpenApiParameter.QUERY, required=False, style="form", explode=False,
                description=(
                    "Comma-separated `movement_type` values to exclude (`move`, `archived`, "
                    "`unarchived`); `archived,unarchived` hides system events."
                ),
            ),
            OFFSET_QUERY_PARAMETER,
            # Documented since 1.3 (#2788); the parameter is older.
            OpenApiParameter(
                name="export", type=OpenApiTypes.STR,
                location=OpenApiParameter.QUERY, required=False,
                description=(
                    "Export format (for example `csv`), served only when an enterprise movement export "
                    "backend is registered; without one it is ignored and the JSON page is returned. "
                    "Subject to the board's `export_min_role` and the board export rate limit."
                ),
            ),
        ],
        responses={
            200: inline_serializer(
                name="BoardMovementsPage",
                fields={
                    "count": serializers.IntegerField(),
                    "offset": serializers.IntegerField(),
                    "page_size": serializers.IntegerField(),
                    "results": CardMovementSerializer(many=True),
                },
            ),
            400: _MOVEMENTS_400,
            403: OpenApiResponse(
                description=(
                    "With `export`, when an export backend is registered: the caller is below the board's "
                    "`export_min_role` (`code: export_restricted`, with `min_role`)."
                ),
            ),
            429: OpenApiResponse(
                description=(
                    "With `export`, when an export backend is registered: the board export rate limit "
                    "(20 exports per hour per user, scope `board_export`) is spent."
                ),
            ),
        },
    )
    @action(detail=True, methods=["get"], url_path="movements")
    def movements(self, request, pk=None):
        """Board-level movement history with filtering and offset pagination.

        Returns CardMovement records for the board, newest first, with card
        title and uid denormalized for display. All board members (including
        viewers) may read movement history.

        Query params:
          - ``swimlane_id`` (int): filter by the card's current swimlane.
          - ``to_column_id`` (int): filter by destination column.
          - ``moved_by_id`` (int): filter by the user who performed the move.
          - ``moved_after`` (ISO date): include movements on or after this date.
          - ``moved_before`` (ISO date): include movements on or before this date.
          - ``parent_id`` (int, since 1.3, #2209): only movements of cards whose
            parent is this card ("Movement history of these children").
          - ``exclude_type`` (comma-separated): movement_type values to exclude
            (e.g. ``archived,unarchived`` hides system events).
          - ``offset`` (int, default 0): pagination offset.

        Returns all history when no date params are provided. Page size is fixed at 50.
        """
        board, role = get_board_for_user(pk, request.user)
        PAGE_SIZE = 50

        # Read by the movement's own board (#1469), not card__board: a
        # hard-deleted card's retained history (card NULL) still belongs to
        # this board's History. For live cards the two select the same rows:
        # the API never moves a card between boards, and the Django admin,
        # which can, re-points the card's movements (CardAdmin.save_model).
        # select_related on the nullable card FK is a LEFT JOIN, so retained
        # rows are kept and serialize from their card_uid / card_title
        # snapshot. Served by movement_board_moved_id_idx. Rows an older release
        # wrote during a rolling upgrade, after the 0080 backfill, carry no
        # board; the second branch finds them through their card so they are
        # never missing from History, whether or not
        # backfill_card_movement_snapshots has run. (If their card is deleted
        # first, set_null_keeping_board fills the board.)
        # The card-join branch defeats the (board, -moved_at) index's early
        # exit (about 100x slower on a 10k-row board), so it is added only
        # while rollout rows with no board exist; the probe is an index scan on
        # the same index and the common, backfilled case keeps the fast plan.
        # The probe stays (#2783). Migration 0080 backfilled once, and an older
        # release still serving during that upgrade can write NULL rows after
        # it. While their card exists only the operator's command fills them,
        # and no constraint makes the column NOT NULL, so nothing guarantees
        # there are none. The probe costs about 0.02 ms.
        on_board = Q(board=board)
        if CardMovement.objects.filter(board__isnull=True, card__isnull=False).exists():
            on_board |= Q(board__isnull=True, card__board=board)
        qs = (
            CardMovement.objects
            .filter(on_board)
            .select_related("card", "moved_by", "from_column", "to_column", "from_swimlane", "to_swimlane")
            # "-id" is the tie-break (#2400): offset pages are only stable over a
            # total order, and bulk moves and imports write many rows at the
            # same instant. Served by movement_board_moved_id_idx, which carries
            # the tie-break, so the plan stays a plain index scan with its early
            # exit (docs/development/nightly-load-test-query-plans.md, "Movements history
            # plans"). The enterprise export hook below receives this queryset.
            .order_by("-moved_at", "-id")
        )

        # Date range — no default cutoff; all history is shown when neither
        # param is supplied. Results are always paginated (PAGE_SIZE=50) so the
        # absence of a default window does not cause runaway queries.
        moved_after = request.query_params.get("moved_after")
        moved_before = request.query_params.get("moved_before")
        # Days in the board's zone, as the flow metrics read them (#2788).
        zone = _movement_day_zone(board)
        if moved_after:
            after_date = _parse_iso_date(moved_after)
            if after_date is None:
                return _invalid_query_param("moved_after must be a valid ISO date.")
            after_start = _local_day_start(after_date, zone)
            if after_start is not None:
                qs = qs.filter(moved_at__gte=after_start)
        if moved_before:
            before_date = _parse_iso_date(moved_before)
            if before_date is None:
                return _invalid_query_param("moved_before must be a valid ISO date.")
            # Inclusive end date: strictly before the next local midnight.
            before_end = (
                _local_day_start(before_date + datetime.timedelta(days=1), zone)
                if before_date < datetime.date.max else None
            )
            if before_end is not None:
                qs = qs.filter(moved_at__lt=before_end)

        # Validated before filtering: a non-integer would raise ValueError
        # inside the ORM and surface as a 500.
        for param, lookup in (
            ("swimlane_id", "card__swimlane_id"),
            ("to_column_id", "to_column_id"),
            ("moved_by_id", "moved_by_id"),
        ):
            raw = request.query_params.get(param)
            if raw:
                parsed = _parse_id(raw)
                if parsed is None:
                    # "an integer", not "a positive integer" (#2788): 0 and
                    # negatives were always accepted (matching nothing) and stay so.
                    return _invalid_query_param(f"{param} must be an integer.")
                qs = qs.filter(**{lookup: parsed})

        # Parent filter (#2209, #2499): the children of one parent card. Only a
        # parent the caller can open filters. Any other id (missing, or on a
        # board the caller cannot open) yields the same empty page as a parent
        # with no children here, so the param never confirms that a hidden
        # parent exists, has children on this board, or how many (#1104 rule:
        # an unopenable parent is never disclosed by id or count).
        raw_parent = request.query_params.get("parent_id")
        if raw_parent:
            parent_pk = _parse_id(raw_parent)
            if parent_pk is None:
                return _invalid_query_param("parent_id must be an integer.")
            parent_board_id = Card.objects.filter(pk=parent_pk).values_list("board_id", flat=True).first()
            parent_board = (
                Board.objects.select_related(GROUP_ANCESTOR_SELECT_RELATED).filter(pk=parent_board_id).first()
                if parent_board_id is not None else None
            )
            if parent_board is not None and get_board_roles(request.user, [parent_board])[parent_board.pk] is not None:
                qs = qs.filter(card__parent_link__parent_id=parent_pk)
            else:
                qs = qs.none()

        # NUL-checked (#1887): movement_type__in with a NUL is a DataError (500).
        exclude_type = query_text(request, "exclude_type")
        if exclude_type:
            exclude_types = [t.strip() for t in exclude_type.split(",") if t.strip()]
            qs = qs.exclude(movement_type__in=exclude_types)

        offset = parse_offset(request)

        # Enterprise delivery-report export hook — dispatched when a registered
        # backend is present AND the request includes ?export=<format> (e.g.
        # ?export=csv or ?export=xlsx). OSS always skips this block (empty list).
        # Enterprise registers a callable with signature (board, queryset, request)
        # -> HttpResponse into MOVEMENT_EXPORT_BACKENDS; the first registered
        # backend handles the request.
        export_format = request.query_params.get("export", "").strip()
        if export_format and hooks.MOVEMENT_EXPORT_BACKENDS:
            # Imported here, not at module level, to keep the two view modules
            # decoupled at import time.
            from .import_export import (
                BoardExportThrottle, _can_export_at_min_role, _effective_export_min_role,
                _role_at_export,
            )

            # Same 20/hour export budget as the board export endpoint. Applied
            # only in this branch so ordinary JSON reads are not throttled.
            throttle = BoardExportThrottle()
            if not throttle.allow_request(request, self):
                self.throttled(request, throttle.wait())

            # Apply the same per-board export threshold and audit trail as the
            # board export endpoint (#843, #842) before handing off, so every
            # registered backend inherits them rather than re-implementing them.
            if not _can_export_at_min_role(board, request.user, role):
                return Response(
                    {
                        "detail": "Export is restricted on this board.",
                        "code": "export_restricted",
                        "min_role": _effective_export_min_role(board),
                    },
                    status=status.HTTP_403_FORBIDDEN,
                )
            backend = hooks.MOVEMENT_EXPORT_BACKENDS[0]
            # Live cards only by default (#1469): the hook's queryset has always
            # held only rows with a card, and a backend written against that may
            # read ``mv.card.title`` (an AttributeError, so a 500, on a retained
            # row). A backend that handles ``card=None`` opts in to the retained
            # history of hard-deleted cards (#1796) with
            # ``accepts_deleted_cards = True``: widening the shape in place
            # would break backends this repo cannot see. ``is True``, so only an
            # explicit True opts in (fail closed, as ANALYTICS_EXTENSIONS'
            # min_role does).
            if getattr(backend, "accepts_deleted_cards", False) is True:
                export_qs = qs
            else:
                export_qs = qs.filter(card__isnull=False)
            response = backend(board, export_qs, request)
            # Audit only exports that actually produced data (like the board
            # export, which logs after the body is assembled); a failed or
            # rejected backend call is not an export.
            if getattr(response, "status_code", 500) < 400:
                BoardExportLog.objects.create(
                    board=board,
                    actor=request.user,
                    role_at_export=_role_at_export(board, request.user, role),
                    # export_format is capped at 20 chars; the value is user input.
                    export_format=f"movements_{export_format.lower()}"[:20],
                    row_count=export_qs.count(),
                )
            return response

        # Page fetched without a window function (#1961): Window(Count) is
        # evaluated over every matching row before OFFSET/LIMIT, so each page
        # read the board's whole history. A short page already tells us the
        # total; otherwise a bare COUNT(*) runs (Django drops select_related and
        # ordering from count(), so it touches only the board filter's index).
        # ``count`` is documented as the exact total, so a full page still
        # counts; a has-more or cached figure would change what it means (#2783).
        page = list(qs[offset: offset + PAGE_SIZE])
        if len(page) < PAGE_SIZE and (page or offset == 0):
            total = offset + len(page)
        else:
            total = qs.count()

        serializer = CardMovementSerializer(page, many=True, context={"request": request})
        return Response({
            "count": total,
            "offset": offset,
            "page_size": PAGE_SIZE,
            "results": serializer.data,
        })
