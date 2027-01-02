"""The one implementation of the flow metrics (#448, ADR #1532).

Lead time, cycle time, dwell time (completed and current), age, WIP, throughput
and cumulative flow are computed here and nowhere else. The REST endpoints, the
Summary and Analytics views, and the later MCP tools (#1151) all call this
module, so one card gives one number on every surface. The definitions, and the
reasoning behind each rule below, are the "Flow metric definitions" record in
``docs/development/flow-metric-definitions.md``; a rule that looks odd here is explained
there. Change the record first, then this file.

Everything here is independent of HTTP. ``load_board_flow`` issues a fixed
number of queries (columns, cards, movements) whatever the board's size, then
each metric is a pure function over that one in-memory snapshot. That is why a
per-card replay in Python is the shape, not grouped SQL: "the column a card was
in at the end of a day", "complete history" and "first entry into a done column"
are all properties of a card's ordered history, not of any single row, so a
``GROUP BY to_column_id`` cannot answer them.

Every function returns plain JSON-ready data (strings, numbers, lists, dicts),
so a transport serializes the result as it stands.
"""

import bisect
import datetime
import functools
import logging
import zoneinfo
from dataclasses import dataclass, field, replace
from typing import NamedTuple

from django.db.models import Case, CharField, Exists, F, OuterRef, Q, Value, When, Window
from django.db.models.functions import Concat, RowNumber
from django.utils import timezone

from . import analytics_admission
from ..card_signals import is_waiting, signal_date
from ..models import (
    BlockCategory, Card, CardBlock, CardGateTransition, CardMovement, CardRelation, Column, SubColumn,
    SwimlaneCustomFieldValue,
)
from ..sub_column_split import wait_sub_column_index

# The sample-size floor (ADR "Percentiles and sample size"). The one place it
# lives, so the API and the UI cannot disagree: the UI draws what comes back.
MIN_PERCENTILE_SAMPLE_SIZE = 5
PERCENTILES = (50, 85, 95)
SECONDS_PER_DAY = 86_400
# Whole ISO weeks and enough completions for P85/P95 on a small team (ADR).
DEFAULT_RANGE_DAYS = 90


def _section(fn):
    """Check the running request's deadline before a metric walks the snapshot.

    The metrics are Python over an already loaded snapshot, which no query
    wrapper or row loop sees, so each one is a section boundary: a request
    past its ``ANALYTICS_MAX_SECONDS`` stops before the next section, not
    after the whole payload (``analytics_admission.check_deadline``).
    """
    @functools.wraps(fn)
    def checked(*args, **kwargs):
        analytics_admission.check_deadline()
        return fn(*args, **kwargs)
    return checked


def _is_long_range(flow_range):
    """Whether ``flow_range`` is longer than the default window (the pre-check's trigger)."""
    return flow_range.end - flow_range.start > datetime.timedelta(days=DEFAULT_RANGE_DAYS)
# How many reasons the blocked-time summary's "top reasons" list returns (#1149).
TOP_BLOCK_REASONS = 10

# Quoted verbatim from the ADR, and by docs/features/flow-metrics.md.
DEFINITIONS = {
    "lead_time": (
        "the time from when a card was created to its first entry into a done column. "
        "A card created in a done column has no lead time."
    ),
    "cycle_time": (
        "the time from a card's first move out of the column it was created in, to a column "
        "that is not done, until its first entry into a done column. A card created in a done "
        "column, or moved straight from its first column to done, has no cycle time."
    ),
    "dwell_time": (
        "how long a card stayed in one column, from entering it to leaving it, or until now if "
        "it is still there. Moving to another swimlane does not end a stay. Archiving ends it, "
        "and restoring starts a new one."
    ),
    "age": (
        "how long an in-progress card has been in progress: the time since it first moved out "
        "of the column it was created in, or since it last left a done column, whichever is "
        "later."
    ),
    "throughput": "the number of cards whose first entry into a done column falls in a period.",
    "forecast": (
        "the finished cards of past whole days, replayed at random many times, to show when a number of "
        "cards was finished, or how many were finished by a date, in 50, 85 and 95% of the runs."
    ),
    "wip": "the number of cards, not archived, currently in each column that is not done.",
    "cumulative_flow": "for each day, the number of cards in each column at the end of that day.",
    "blocked_time": (
        "the time cards spent blocked, reported as its own metric: total, per column and per reason. "
        "It is never subtracted from lead time, cycle time, dwell time or age. "
        "A block does not count while the card is in a done column: it counts again from a reopen, "
        "and a block set on a card in done counts from when the card leaves."
    ),
    "needs_attention": (
        "the cards, not archived and not in a done column, that are blocked, have been in progress "
        "longer than the 85th percentile of cycle time, or have been in their current column longer "
        "than that column's stale threshold. "
        "A card waiting until a date (#1842) is left out until that date, unless an active blocking relation blocks it."
    ),
}

# A board with a commitment point (#2050) measures cycle time and age from it.
# Quoted verbatim from the ADR's dated #2050 note. Boards without one keep the
# DEFINITIONS above, word for word.
COMMITMENT_DEFINITIONS = {
    "cycle_time": (
        "the time from a card's first entry into the board's commitment column, or a column "
        "after it that is not done, until its first entry into a done column. A card that "
        "reaches a done column first has no cycle time."
    ),
    "age": (
        "how long an in-progress card has been in progress: the time since it first entered the "
        "board's commitment column or a column after it, or since it last left a done column, "
        "whichever is later."
    ),
}


def definition(metric, flow=None):
    """The definition string a response serves for ``metric`` on ``flow``'s board."""
    if flow is not None and flow.committed_uids is not None and metric in COMMITMENT_DEFINITIONS:
        return COMMITMENT_DEFINITIONS[metric]
    return DEFINITIONS[metric]


def committed_column_uids(board, columns):
    """The uids at or past the board's commitment point, or None when it has none (#2050).

    "Past" is by current position: the commitment column and every column after
    it, done columns left out (a done entry is a completion, not a start). A uid
    that no longer names a current, not-done column reads as unset, so deleting
    the commitment column returns the board to the ADR's default rule.
    """
    uid = getattr(board, "commitment_column_uid", None)
    if not uid:
        return None
    anchor = next((c for c in columns if c.uid == uid and not c.is_done), None)
    if anchor is None:
        return None
    return {c.uid for c in columns if not c.is_done and c.position >= anchor.position}

_UTC = datetime.timezone.utc
logger = logging.getLogger(__name__)
_MOVE = CardMovement.MovementType.MOVE
_ARCHIVED = CardMovement.MovementType.ARCHIVED
_UNARCHIVED = CardMovement.MovementType.UNARCHIVED
# The key of the deleted-columns band in a cumulative-flow day's ``counts``: a
# JSON object key is a string, so ``column_uid: null`` reads as "null" there.
NULL_BAND_KEY = "null"
# A cumulative-flow placement for a card that has left the diagram.
_OFF_DIAGRAM = object()


class _NameKey(NamedTuple):
    """A column known only by its name snapshot.

    A distinct type rather than a string, so a name can never compare equal to
    a current column's uid: a column deleted and recreated under the same name
    is a different column (ADR "Current column").
    """

    name: str


def _column_key(snapshot_uid, fk_uid, name):
    """The ADR's column key: uid snapshot, then the FK's uid, then the name, else unknown."""
    if snapshot_uid:
        return snapshot_uid
    if fk_uid:
        return fk_uid
    if name:
        return _NameKey(name)
    return None


def _present(field_name):
    """``field_name`` is truthy in Python's sense: neither NULL nor ``''``."""
    return Q(**{f"{field_name}__isnull": False}) & ~Q(**{field_name: ""})


def _sql_column_key(side):
    """``_column_key`` for the ``from``/``to`` ``side`` of a movement row, as a SQL expression (#2444).

    Used only to pick which rows ``_deciding_rows`` reads; every key the
    replay compares is still built in Python from the raw fields. Each branch
    is type-prefixed (``u`` for a uid, snapshot or FK, ``n`` for a name) so a
    column name never equals a uid, as ``_NameKey`` keeps them apart in
    Python. The snapshot uid and the FK's uid share a prefix because Python
    compares them as the same plain string.
    """
    uid, fk_uid, name = f"{side}_column_uid", f"{side}_column__uid", f"{side}_column_name"
    return Case(
        When(_present(uid), then=Concat(Value("u"), F(uid), output_field=CharField())),
        When(_present(fk_uid), then=Concat(Value("u"), F(fk_uid), output_field=CharField())),
        When(_present(name), then=Concat(Value("n"), F(name), output_field=CharField())),
        default=Value(None, output_field=CharField()),
        output_field=CharField(),
    )


# ── Percentiles ────────────────────────────────────────────────────────────


def percentile_rank(p, n):
    """1-based nearest rank: ⌈p × n / 100⌉ in integer arithmetic, so it never rounds up."""
    return (p * n + 99) // 100


def percentile(sorted_values, p):
    """Nearest-rank percentile of an ascending list, or None under the sample-size rule.

    Returned only with at least ``MIN_PERCENTILE_SAMPLE_SIZE`` values and a rank
    below n, so a value is never just the largest one presented as a tail: p50
    needs 5, p85 needs 7, p95 needs 20.
    """
    n = len(sorted_values)
    if n < MIN_PERCENTILE_SAMPLE_SIZE:
        return None
    # p0 gives rank 0, and sorted_values[-1] would return the max: nearest
    # rank's p0 is the smallest value (#2297).
    rank = max(percentile_rank(p, n), 1)
    if rank >= n:
        return None
    return sorted_values[rank - 1]


def percentiles(values):
    """``{p50, p85, p95}`` for unsorted values, each a number or None."""
    ordered = sorted(values)
    return {f"p{p}": percentile(ordered, p) for p in PERCENTILES}


# ── Response size (#2429) ──────────────────────────────────────────────────

# Share of a downsampled list reserved for the largest values. A scatter is read
# for its tail, so the longest cycles and the oldest WIP are always plotted.
DOWNSAMPLE_OUTLIER_SHARE = 4  # one in four kept samples is an outlier


def downsample(samples, limit, value_key="value_days"):
    """At most ``limit`` of ``samples``, in their original order, and whether any were dropped.

    WHY this shape (#2429): a 12k-card board's scatter is 12k dots and megabytes
    of JSON that the chart cannot show apart. Every number the response states
    (``sample_size``, ``percentiles``, counts) is computed by the caller on the
    whole list *before* this runs, so sampling moves only which dots are drawn.
    The ``limit // 4`` largest values (at least one, so a limit below 4 still
    keeps the largest) are always kept, because the tail is what
    a cycle-time or aging chart is read for, and the rest is an even stride over
    the remaining samples in their original order (by time for cycle time, by
    column then age for WIP age), so the shape of the cloud is kept. It is
    deterministic: the same board and query give the same dots. ``limit`` None
    returns the list unchanged.
    """
    if limit is None or len(samples) <= limit:
        return samples, False
    by_value = sorted(range(len(samples)), key=lambda i: (-samples[i][value_key], i))
    kept = set(by_value[: max(1, limit // DOWNSAMPLE_OUTLIER_SHARE)])
    rest = [i for i in range(len(samples)) if i not in kept]
    room = limit - len(kept)
    if room:  # 0 only when limit is 1: the largest alone fills it
        step = len(rest) / room
        kept.update(rest[int(k * step)] for k in range(room))
    return [samples[i] for i in sorted(kept)], True


# ── Time ranges ────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class FlowRange:
    """One requested range, in the two forms the ADR gives it.

    ``start``/``end`` is the half-open window samples fall in (a sample belongs
    to the window its completion, or visit close, falls in). ``first_day`` and
    ``last_day`` are the inclusive whole days a bucketed output covers, dates
    in ``zone`` (UTC unless the board sets ``time_zone``, #2051);
    ``first_day > last_day`` means no whole day is available yet.
    """

    start: datetime.datetime
    end: datetime.datetime
    first_day: datetime.date
    last_day: datetime.date
    zone: datetime.tzinfo

    def contains(self, moment):
        return self.start <= moment < self.end

    def local_date(self, moment):
        """The date ``moment`` falls on in the range's zone: the day it is bucketed in."""
        return _local_date(moment, self.zone)

    def midnight(self, day):
        """The UTC instant ``day`` opens at in the range's zone."""
        return _midnight(day, self.zone)

    @property
    def days(self):
        """Every bucketed day in the range, ascending."""
        count = (self.last_day - self.first_day).days + 1
        return [self.first_day + datetime.timedelta(days=i) for i in range(max(count, 0))]


def _utc_date(moment):
    return moment.astimezone(_UTC).date()


def _local_date(moment, zone):
    return moment.astimezone(zone).date()


def _midnight(day, zone=_UTC):
    """The UTC instant ``day`` opens at in ``zone`` (#2051).

    Built from the local wall clock, never by adding 24 hours to another
    midnight, so a day across a daylight-saving change is 23 or 25 hours long.
    In a zone whose clocks skip midnight itself (a spring-forward at 00:00),
    PEP 495's ``fold=0`` reads the skipped 00:00 with the offset before the
    change, which is the first instant that exists on ``day``. Returned in
    UTC so a UTC board's query parameters are exactly what they were.
    """
    return datetime.datetime(day.year, day.month, day.day, tzinfo=zone).astimezone(_UTC)


def zone_of(board):
    """The zone a board's flow metrics bucket days in: its ``time_zone``, else UTC (#2051).

    ``None`` (the default) is the ADR's UTC rule. A stored name the installed
    tz database no longer has reads as UTC rather than failing every analytics
    request; the serializer only accepts names the database has.
    """
    name = getattr(board, "time_zone", None)
    if not name:
        return _UTC
    try:
        return zoneinfo.ZoneInfo(name)
    except (zoneinfo.ZoneInfoNotFoundError, ValueError, OSError):
        # The board id only: the name is user-chosen text.
        logger.warning("Board %s time zone is not in the tz database; bucketing in UTC.", getattr(board, "pk", None))
        return _UTC


def rolling_range(days=DEFAULT_RANGE_DAYS, *, now=None, zone):
    """``days=N``: samples in ``[now - N×24h, now)``, buckets in the N whole days before today.

    Today is still running, so it is never a bucket: a partial last day would
    enter #1100's simulation as a slow day and bias every forecast later.
    "Today" and the bucketed days are dates in ``zone`` (#2051); the sample
    window is elapsed time, the same N × 24 hours in every zone.

    ``zone`` is required (#2633): a caller that forgot it would bucket a
    non-UTC board in UTC and no test would notice. Pass ``zone_of(board)``.
    """
    now = now or timezone.now()
    today = _local_date(now, zone)
    return FlowRange(
        start=now - datetime.timedelta(days=days),
        end=now,
        first_day=today - datetime.timedelta(days=days),
        last_day=today - datetime.timedelta(days=1),
        zone=zone,
    )


def date_range(from_date, to_date, *, now=None, zone):
    """Dates in ``zone``, inclusive at both ends: ``[from_date 00:00, to_date + 1 day 00:00)``.

    ``zone`` is required (#2633), as for ``rolling_range``: pass
    ``zone_of(board)``.
    """
    now = now or timezone.now()
    yesterday = _local_date(now, zone) - datetime.timedelta(days=1)
    return FlowRange(
        start=_midnight(from_date, zone),
        end=_midnight(to_date + datetime.timedelta(days=1), zone),
        first_day=from_date,
        last_day=min(to_date, yesterday),
        zone=zone,
    )


def _iso(moment):
    """A UTC ISO 8601 timestamp, the form the rest of the API serves."""
    return moment.astimezone(_UTC).isoformat().replace("+00:00", "Z")


def _ordered_by_end(pairs):
    """The samples of ``(end_datetime, sample)`` pairs, oldest end first.

    Sorted by the datetime, never by the served string: ``_iso`` drops zero
    microseconds, so ``…:05Z`` would sort after ``…:05.500000Z`` (#2297).
    """
    pairs.sort(key=lambda pair: pair[0])
    return [sample for _, sample in pairs]


def _days_between(start, end):
    """Elapsed calendar days: seconds ÷ 86,400. Never rounded here; display rounds."""
    return (end - start).total_seconds() / SECONDS_PER_DAY


# ── Per-card history ───────────────────────────────────────────────────────


class _Movement(NamedTuple):
    moved_at: datetime.datetime
    movement_type: str
    from_key: object
    to_key: object
    # The card's gate position on entering ``to_key`` (#1102); None for a
    # stage with no sub-columns and for rows written before 1.3.
    to_gates: int | None = None
    # The row's pk: a visit remembers the movement that started it, so the
    # gate rows that movement wrote are read as its entry position (#2360).
    id: int | None = None
    # The swimlane the row left the card in (#2334): ``to_swimlane_id``, None
    # when that swimlane was deleted or an import named one the board lacks.
    to_lane: int | None = None
    # The raw ``to_column_id`` FK (NULL once the column is deleted), read only
    # for an ``on_card_rows`` caller: the ``/analytics/`` heatmap's frozen
    # rules match columns by this id (#2451). None otherwise.
    to_column_id: int | None = None

    @property
    def is_transition(self):
        return (
            self.movement_type == _MOVE
            and self.from_key is not None
            and self.to_key is not None
            and self.from_key != self.to_key
        )


@dataclass(slots=True)
class Visit:
    """One stay of a card in one column (ADR "Visit")."""

    key: object
    start: datetime.datetime
    end: datetime.datetime | None = None
    # False when continuity broke inside the visit, or it is open in a column
    # that does not match Card.column. Such a visit is reported as excluded.
    measured: bool = True
    # Gated stages (#2360): the gate position the card entered with, and the
    # ``(begin, end)`` spans it spent in the sub-column that counts as waiting:
    # the last one (#1102), unless the column counts it as work (#3493), where
    # the list is empty. ``wait_spans`` stays None in a stage with no
    # sub-columns, so its visits report no work/wait split at all.
    entry_gates: int | None = None
    wait_spans: list | None = None
    # The movement that started the visit, and whether it was a restore (#2360).
    entry_movement_id: int | None = None
    restored: bool = False
    # Gated stages (#2752): ``(begin, end, sub-column uid)`` for each stay in
    # one of the stage's current sub-columns, from the same walk as
    # ``wait_spans``; None outside a gated stage.
    sub_spans: list | None = None
    # Stays in ``sub_spans`` whose sub-column is a guess (#3719), see
    # ``_sub_column_spans``.
    sub_tags: dict | None = None

    @property
    def is_open(self):
        return self.end is None

    def wait_days(self, since=None, until=None):
        """Days in the sub-column that counts as waiting, clipped to ``[since, until]``; None when not gated."""
        if self.wait_spans is None:
            return None
        seconds = 0.0
        for begin, end in self.wait_spans:
            begin = max(begin, since) if since is not None else begin
            end = min(end, until) if until is not None else end
            if end > begin:
                seconds += (end - begin).total_seconds()
        return seconds / SECONDS_PER_DAY

    def value_days(self, now):
        """The visit's length, or None if its end comes before its start (never clamped)."""
        end = self.end if self.end is not None else now
        return _days_between(self.start, end) if end >= self.start else None


@dataclass(slots=True)
class CardFlow:
    """What one card's history means under the ADR, computed once per request."""

    id: int
    uid: str
    title: str
    swimlane_id: int
    assignee_id: int | None
    created_at: datetime.datetime
    archived_at: datetime.datetime | None
    blocked_at: datetime.datetime | None
    column_uid: str
    # The manual block's free text, mirrored from the open ``CardBlock`` onto
    # the card row (#1149), so it rides the same query as ``blocked_at`` (#2281).
    blocked_reason: str = ""
    # The current swimlane's name, joined on the card query (#2283), so the
    # drill-down's directory can name it without a query of its own.
    swimlane_name: str = ""
    # The card row's ``column_id`` and ``position``, for the ``/analytics/``
    # heatmap, which reads its cards off this load (#2451).
    column_id: int | None = None
    position: int = 0
    has_creation: bool = False
    created_in_done: bool = False
    # Created, then the first transition reached a done column: the card has
    # no cycle time whatever else is wrong with its history.
    straight_to_done: bool = False
    complete_history: bool = False
    lead_start: datetime.datetime | None = None
    completion_at: datetime.datetime | None = None
    # The first done entry is dated after this request: no period holds it, and
    # it is reported as excluded rather than disappearing silently.
    completion_is_future: bool = False
    cycle_start: datetime.datetime | None = None
    # The card's latest movement of any kind that is not dated after the
    # request, for "needs attention" (#2260). None when it has none.
    last_moved_at: datetime.datetime | None = None
    # The planned-child rule (#2371, #2554), read off the same two predicates
    # ``serializers._annotate_is_stale`` uses: planned and not yet released,
    # and when the planned link was released.
    planned_active: bool = False
    planned_released_at: datetime.datetime | None = None
    # The manual block's "Waiting until" date (#1842) and whether the card is
    # waiting at the load's ``now`` (``card_signals.is_waiting``).
    blocked_until: datetime.date | None = None
    waiting: bool = False
    # ``Card.gates_passed`` (#1102): which sub-column of a gated stage the card
    # is in now, for the per-sub-column current count (#2752).
    gates_passed: int = 0
    reopens: list = field(default_factory=list)
    # Done entries from a not-done column after the first completion: each
    # closes the round of work its reopen started (#2297).
    recompletions: list = field(default_factory=list)
    visits: list = field(default_factory=list)
    placements: list = field(default_factory=list)
    # The card's swimlane over time (#2334): ``[(moment, swimlane id or None)]``,
    # one entry per change, oldest first. Empty when the history cannot say
    # (no movements, or the last one disagrees with ``swimlane_id``): then the
    # current swimlane stands for the whole history; see ``lane_at``.
    lanes: list = field(default_factory=list)

    def lane_at(self, moment):
        """The swimlane the card was in at ``moment``, for event-time attribution (#2334).

        Without a timeline, or with no moment (an open visit, or now), the
        current swimlane: nothing better is known, and a card is never left
        without one. None means the history names a swimlane that no longer
        exists on the board, and the caller counts the sample under no
        swimlane rather than moving it to the current one. Before the first
        row (a card with no creation movement) the earliest known one stands.
        """
        if not self.lanes or moment is None:
            return self.swimlane_id
        index = bisect.bisect_right(self.lanes, moment, key=_lane_moment) - 1
        return self.lanes[max(index, 0)][1]

    def lane_before(self, moment):
        """The swimlane the card was in just before ``moment``, for a closed visit (#2334).

        A visit ends at the movement that took the card out of the column, and
        that one row can also change the swimlane (a drag into another column
        in another swimlane). ``lane_at`` reads that row's destination, but the
        stay was spent in the swimlane the card left the column from, so a
        visit's end reads the row before it: a change dated exactly at
        ``moment`` is not yet in effect. The fallbacks are ``lane_at``'s: the
        current swimlane without a timeline or a moment (#1075), and the
        earliest known one before the first row.
        """
        if not self.lanes or moment is None:
            return self.swimlane_id
        index = bisect.bisect_left(self.lanes, moment, key=_lane_moment) - 1
        return self.lanes[max(index, 0)][1]

    def lane_spans(self):
        """``(begin or None, end or None, swimlane id or None)`` covering all time (#2334).

        Open-ended at both ends, so clipping any span against them loses
        nothing: the first swimlane reaches back, the last forward.
        """
        if not self.lanes:
            return [(None, None, self.swimlane_id)]
        ends = [moment for moment, _ in self.lanes[1:]] + [None]
        begins = [None] + ends[:-1]
        return [(begin, end, lane) for begin, end, (_, lane) in zip(begins, ends, self.lanes)]

    def reopened_after(self, moment):
        return any(t >= moment for t in self.reopens)

    @property
    def age_start(self):
        """The later of the cycle start and the latest reopen, or None."""
        candidates = [t for t in (self.cycle_start, self.reopens[-1] if self.reopens else None) if t]
        return max(candidates) if candidates else None

    def is_in_progress(self, done_uids):
        return (
            self.archived_at is None
            and self.column_uid not in done_uids
            and self.complete_history
            and self.age_start is not None
        )

    @property
    def open_visit(self):
        last = self.visits[-1] if self.visits else None
        return last if last is not None and last.is_open else None


def _lane_moment(entry):
    return entry[0]


def _replay_lanes(flow, live):
    """``flow.lanes`` from every live row, not just transitions (#2334).

    A swimlane-only move is not a transition, so the visit loop never sees it.
    When the last row's swimlane is not the card's (moved by a queryset update
    or the admin, which write no movement), the timeline is wrong somewhere and
    the card falls back to its current swimlane throughout, as an inconsistent
    column history falls back on ``complete_history``.
    """
    lanes = []
    for mv in live:
        if not lanes or lanes[-1][1] != mv.to_lane:
            lanes.append((mv.moved_at, mv.to_lane))
    return lanes if lanes and lanes[-1][1] == flow.swimlane_id else []


def _replay_visits(flow, live, creation, now):
    """Walk the ordered history into visits; returns them for ``flow.visits``."""
    visits = []
    current = None

    def close(end, leaves_from):
        nonlocal current
        current.end = end
        # Leaving from another column key means something changed the card
        # without writing a movement while this visit was open.
        current.measured = current.key == leaves_from
        current = None

    for mv in live:
        if mv is creation:
            current = Visit(key=mv.to_key, start=mv.moved_at, entry_gates=mv.to_gates, entry_movement_id=mv.id)
            visits.append(current)
        elif mv.is_transition:
            if current is not None:
                close(mv.moved_at, mv.from_key)
            current = Visit(key=mv.to_key, start=mv.moved_at, entry_gates=mv.to_gates, entry_movement_id=mv.id)
            visits.append(current)
        elif mv.movement_type == _ARCHIVED:
            if current is not None:
                close(mv.moved_at, mv.from_key)
        elif mv.movement_type == _UNARCHIVED:
            if current is not None:
                # A restore with no archive before it: the earlier stay has no
                # observable end, so it cannot be measured.
                current.measured = False
                current.end = mv.moved_at
            current = Visit(
                key=mv.to_key, start=mv.moved_at, measured=mv.to_key is not None, entry_gates=mv.to_gates,
                entry_movement_id=mv.id, restored=True,
            )
            visits.append(current)
        # A swimlane-only move does not end a stay. An unattributable move is
        # not a transition, so it closes nothing; the next transition then
        # leaves from another key and marks the visit unmeasured.

    if current is not None:
        if flow.archived_at is not None:
            # Archived without an ``archived`` event (the Django admin, or an
            # import that sets archived_at): the visit ends at archived_at.
            current.end = flow.archived_at
            if flow.archived_at > now:
                current.measured = False
        elif current.key != flow.column_uid:
            current.measured = False
    return visits


def _replay_placements(flow, live, creation, done_uids, now):
    """The card's column over time, for cumulative flow: ``[(moment, key or off-diagram)]``.

    Stops are in time order, whatever produced them, so the diagram's segments and
    a day's card list read the same position. An imported ``created_at`` or an
    admin's ``archived_at`` can fall anywhere among the movements.
    """
    if creation is not None:
        start, position = creation.moved_at, creation.to_key
    else:
        # No creation movement: placed from created_at, in the source of its
        # earliest movement, or in its current column if there is none. An
        # imported created_at later than that movement cannot place the card
        # after it, or the card would go back to the source.
        source = live[0].from_key if live else None
        start = min(flow.created_at, live[0].moved_at) if live else flow.created_at
        position = source if source is not None else flow.column_uid

    changes = [(start, _MOVE, position)]
    last_archive_event = None
    for mv in live:
        if mv is creation:
            continue
        if mv.is_transition:
            changes.append((mv.moved_at, _MOVE, mv.to_key))
        elif mv.movement_type in (_ARCHIVED, _UNARCHIVED):
            changes.append((mv.moved_at, mv.movement_type, None))
            last_archive_event = mv.movement_type
    if flow.archived_at is not None and last_archive_event != _ARCHIVED and flow.archived_at <= now:
        changes.append((flow.archived_at, _ARCHIVED, None))
    # A stable sort: rows that tie on moved_at keep their movement order.
    changes.sort(key=lambda change: change[0])

    placements = []
    archived = False
    for moment, kind, key in changes:
        if kind == _MOVE:
            position = key
        else:
            archived = kind == _ARCHIVED
        # Finished work is cumulative: archiving a done card must not shrink the
        # done band. Any other archived card leaves the diagram.
        placements.append((moment, position if (not archived or position in done_uids) else _OFF_DIAGRAM))
    return placements


def _live_rows(rows, now):
    """``(live, misdated)``: the rows up to the first one dated after ``now``."""
    for index, mv in enumerate(rows):
        if mv.moved_at > now:
            return rows[:index], True
    return rows, False


def _creation_row(live):
    """The card's creation movement: its first row, when that row places it from nowhere."""
    first = live[0] if live else None
    if first is not None and first.movement_type == _MOVE and first.from_key is None and first.to_key is not None:
        return first
    return None


def _analyze_card(flow, rows, done_uids, now, committed_uids=None):
    """Fill ``flow`` from the card's movements, ordered by ``(moved_at, id)``."""
    # A movement dated after this request is misdated: it and everything after
    # it are ignored, and the card has incomplete history.
    live, misdated = _live_rows(rows, now)

    creation = _creation_row(live)
    flow.has_creation = creation is not None
    flow.last_moved_at = live[-1].moved_at if live else None
    flow.created_in_done = creation is not None and creation.to_key in done_uids
    flow.lead_start = creation.moved_at if creation is not None else flow.created_at
    if flow.created_in_done:
        flow.completion_at = creation.moved_at

    chain_head = creation.to_key if creation is not None else None
    continuous = True
    unattributable = False
    first_transition = None
    last_archive_event = None
    for mv in live:
        if mv is creation:
            continue
        if mv.from_key is None or mv.to_key is None:
            unattributable = True
        if mv.movement_type == _ARCHIVED or mv.movement_type == _UNARCHIVED:
            last_archive_event = mv.movement_type
        if not mv.is_transition:
            continue
        if first_transition is None:
            first_transition = mv
        if chain_head is not None and mv.from_key != chain_head:
            continuous = False
        chain_head = mv.to_key
        if flow.completion_at is None and mv.to_key in done_uids:
            flow.completion_at = mv.moved_at
        elif mv.to_key in done_uids and mv.from_key not in done_uids:
            flow.recompletions.append(mv.moved_at)
        if mv.from_key in done_uids and mv.to_key not in done_uids:
            flow.reopens.append(mv.moved_at)

    if committed_uids is not None:
        _commitment_start(flow, live, creation, done_uids, committed_uids)
    elif creation is not None and not flow.created_in_done and first_transition is not None:
        if first_transition.to_key in done_uids:
            flow.straight_to_done = True
        elif first_transition.from_key == creation.to_key:
            flow.cycle_start = first_transition.moved_at

    if chain_head is not None and chain_head != flow.column_uid:
        continuous = False
    if (last_archive_event == _ARCHIVED) != (flow.archived_at is not None):
        continuous = False
    flow.complete_history = creation is not None and continuous and not unattributable and not misdated

    if flow.completion_at is None and misdated:
        flow.completion_is_future = any(
            mv.to_key in done_uids and (mv.is_transition or mv.from_key is None)
            for mv in rows[len(live):]
        )
    flow.visits = _replay_visits(flow, live, creation, now)
    flow.placements = _replay_placements(flow, live, creation, done_uids, now)
    flow.lanes = _replay_lanes(flow, live)


def _commitment_start(flow, live, creation, done_uids, committed_uids):
    """Cycle start on a board with a commitment point (#2050, ADR dated note).

    The card's first arrival at or past the commitment point: the creation
    movement when the card was created there, else its first transition into
    such a column. A card that reaches a done column first never starts (it is
    marked ``straight_to_done`` so it is not counted as an exclusion), and a
    card created in a done column has no start, as under the default rule.
    """
    if creation is None or flow.created_in_done:
        return
    if creation.to_key in committed_uids:
        flow.cycle_start = creation.moved_at
        return
    for mv in live:
        if mv is creation or not mv.is_transition:
            continue
        if mv.to_key in done_uids:
            flow.straight_to_done = True
            return
        if mv.to_key in committed_uids:
            flow.cycle_start = mv.moved_at
            return


# ── The snapshot every metric reads ────────────────────────────────────────


@dataclass
class BoardFlow:
    """One board's columns and analyzed cards, at one moment, under one filter."""

    board: object
    now: datetime.datetime
    columns: list
    cards: list
    done_uids: set
    current_uids: set
    # The filter the snapshot was loaded under, for metrics with their own rows.
    swimlane_id: int | None = None
    label_id: int | None = None
    # One visible parent's children only (#2754); validated by the caller against
    # ``flow_grouping.visible_parents``, never a raw request value.
    parent_id: int | None = None
    # #3020: leave blocks categorized External out of every blocked figure
    # (blocked time, reasons, blocked share, WIP age's blocked days) and out of
    # Needs attention's "blocked" reason. Elapsed age and cycle time never read
    # blocks, so they do not move. Set from the request's
    # ``exclude_external_blocks`` before any section runs; False is the
    # behavior every board had before categories existed.
    exclude_external_blocks: bool = False
    # Column uids at or past the board's commitment point, or None when the
    # board has none and the ADR's default cycle start applies (#2050).
    committed_uids: set | None = None
    # ``{column uid: _GateStage}`` for the gated stages (#2360).
    gate_last: dict = field(default_factory=dict)
    # ``{placement key: card count}`` for the cards a range-bounded load left
    # out because their history ended before the range (#2425): each still
    # sits in one cumulative-flow band for the whole window. Only
    # ``load_cumulative_flow`` fills it; ``cumulative_flow`` adds it in.
    settled_placements: dict = field(default_factory=dict)
    # ``{(range start, range end): [block span]}``: the range's ``CardBlock``
    # rows, read once per request and shared by ``blocked_summary`` and the
    # per-sub-column ``blocked_days`` (#2752, #2757). ``dataclasses.replace``
    # keeps the same dict, so a grouped sub-flow reads no rows of its own.
    block_spans: dict = field(default_factory=dict)
    # Results derived from ``cards`` that several sections of one request ask
    # for (#2784): cycle time, the blocked set, the uid index and the groups.
    # ``init=False``, unlike ``block_spans``, so ``dataclasses.replace`` gives a
    # grouped sub-flow, which holds other cards, an empty one of its own.
    memo: dict = field(default_factory=dict, init=False, repr=False, compare=False)

    def column_ref(self, key):
        """``key`` as a response ``column_uid``: a current column's uid, or None if deleted."""
        return key if isinstance(key, str) and key in self.current_uids else None


def _base_cards(board, swimlane_id, label_id, parent_id=None):
    """The cards a filter selects, archived ones included: every filter reads current state.

    ADR "Filters": the card's current swimlane and current labels, as the board
    movements endpoint's ``swimlane_id`` does, and its current parent (#2754).
    ``parent_id`` must already be a parent the viewer can open
    (``flow_grouping.visible_parents``); this function does no access check.
    """
    cards = Card.objects.filter(board=board)
    if swimlane_id is not None:
        cards = cards.filter(swimlane_id=swimlane_id)
    if label_id is not None:
        cards = cards.filter(labels=label_id)
    if parent_id is not None:
        cards = cards.filter(parent_link__parent_id=parent_id)
    return cards


def load_board_flow(
    board, *, swimlane_id=None, label_id=None, parent_id=None, now=None, columns=None, cards_matching=None,
    gate_index_as_full=False, on_card_rows=None,
):
    """Load and analyze a board's history in a fixed number of queries.

    Pass ``columns`` (the board's columns, in position order) when the caller
    already holds them. Hard-deleted cards are out by construction: this reads
    through ``Card``, and their retained movements have ``card`` NULL.

    ``cards_matching`` narrows which cards are loaded, each still with its whole
    history, for a caller that can prove the others cannot change its answer.

    ``gate_index_as_full`` keeps ``gate_last`` what an unnarrowed load would
    give when the narrowed one selects no card: the index is read whenever the
    filter selects any card at all (one EXISTS query, only in that case), so a
    dwell response's ``work_percentiles`` does not turn from ``{p50: null...}``
    into ``null`` just because no card is recent (#2425).

    ``on_card_rows(card, rows)`` is called once per loaded card, after it is
    analyzed, with its whole history in ``(moved_at, id)`` order and each
    row's ``to_column_id`` filled. It lets a caller derive its own per-card
    figures from this one read instead of reading the same movements again
    (#2451). Each card's rows are dropped once it is analyzed, so the load
    holds one card's raw history less at a time as the analysis proceeds.
    """
    now = now or timezone.now()
    if columns is None:
        columns = list(Column.objects.filter(board=board).order_by("position"))
    done_uids = {c.uid for c in columns if c.is_done}
    committed_uids = committed_column_uids(board, columns)

    selected = _base_cards(board, swimlane_id, label_id, parent_id)
    if cards_matching is not None:
        selected = selected.filter(cards_matching)
    cards = _card_flows(selected, now)

    rows_by_card: dict[int, list] = {}
    for card_id, movement in _movement_rows(selected, column_ids=on_card_rows is not None):
        rows_by_card.setdefault(card_id, []).append(movement)
    # The replay is Python after the last row has streamed: check the
    # running request's deadline once per card so a long analysis stops at
    # it. With no active ticket this does nothing (the row stream above
    # already counted against its own per-load deadline), so the replay
    # adds no second, independent bound.
    for card in cards:
        analytics_admission.check_deadline()
        rows = rows_by_card.pop(card.id, [])
        _analyze_card(card, rows, done_uids, now, committed_uids)
        if on_card_rows is not None:
            on_card_rows(card, rows)
    del rows_by_card
    # No cards, no gate history to read: a narrowed load that selects nothing
    # stays query-free (NarrowedLoadTests), unless the caller asked for the
    # full load's index (see ``gate_index_as_full``).
    any_card = bool(cards) or (
        gate_index_as_full and cards_matching is not None
        and _base_cards(board, swimlane_id, label_id, parent_id).exists()
    )
    gate_last = _gate_last_index(board) if any_card else {}
    if gate_last and cards:
        _attach_wait(cards, selected, gate_last, now)
    return BoardFlow(
        board=board, now=now, columns=columns, cards=cards,
        done_uids=done_uids, current_uids={c.uid for c in columns},
        swimlane_id=swimlane_id, label_id=label_id, parent_id=parent_id, committed_uids=committed_uids,
        gate_last=gate_last,
    )


def _card_flows(selected, now):
    """One bare ``CardFlow`` per card of ``selected``, by id: the card row, nothing analyzed yet."""
    # Local import: serializers import this module's siblings. The planned annotations ride the
    # existing card query as subqueries, so the analytics query count does not move (#2554).
    from ..serializers import _annotate_planned_clock

    today = signal_date(now)
    return [
        CardFlow(
            id=row["id"], uid=row["uid"], title=row["title"], swimlane_id=row["swimlane_id"],
            assignee_id=row["assignee_id"], created_at=row["created_at"],
            archived_at=row["archived_at"], blocked_at=row["blocked_at"],
            column_uid=row["column__uid"], blocked_reason=row["blocked_reason"],
            swimlane_name=row["swimlane__name"], column_id=row["column_id"], position=row["position"],
            planned_active=bool(row["_planned_active"]), planned_released_at=row["_planned_released_at"],
            gates_passed=row["gates_passed"] or 0, blocked_until=row["blocked_until"],
            waiting=is_waiting(row["blocked_at"], row["blocked_until"], today),
        )
        for row in _annotate_planned_clock(selected).order_by("id").values(
            "id", "uid", "title", "swimlane_id", "assignee_id", "created_at",
            "archived_at", "blocked_at", "column__uid", "blocked_reason", "swimlane__name",
            "column_id", "position", "_planned_active", "_planned_released_at", "gates_passed", "blocked_until",
        )
    ]


_MOVEMENT_FIELDS = (
    "card_id", "moved_at", "movement_type",
    "from_column_uid", "from_column__uid", "from_column_name",
    "to_column_uid", "to_column__uid", "to_column_name", "to_gates_passed", "id",
    # The local FK columns, never ``to_swimlane__*``: no join (#2334).
    "to_swimlane_id",
)


def _movement_from_row(row, interned, column_ids):
    """``(card_id, _Movement)`` from one ``_MOVEMENT_FIELDS`` row (plus ``to_column_id`` with ``column_ids``)."""
    (
        card_id, moved_at, kind, from_uid, from_fk, from_name, to_uid, to_fk, to_name, to_gates, movement_id,
        to_lane,
    ) = row[:12]
    to_column_id = interned.setdefault(row[12], row[12]) if column_ids else None
    return card_id, _Movement(
        moved_at, kind,
        _column_key(from_uid, from_fk, from_name),
        _column_key(to_uid, to_fk, to_name),
        to_gates,
        movement_id,
        to_lane,
        to_column_id,
    )


def _movement_rows(selected, *, column_ids=False, held=True):
    """``(card_id, _Movement)`` for every movement of ``selected``, by card then ``(moved_at, id)``.

    Streamed in chunks, so a caller that folds each card's rows as they arrive
    holds one card's history at a time. ``column_ids`` also reads the raw
    ``to_column_id`` (a local column, no join) into ``_Movement.to_column_id``.
    ``held=False`` is for such a folding caller: its rows count against the
    wider streamed ceiling, not the held-rows budget (#2428).
    """
    fields = (*_MOVEMENT_FIELDS, "to_column_id") if column_ids else _MOVEMENT_FIELDS
    movements = (
        CardMovement.objects.filter(card__in=selected.order_by().values("id"))
        .order_by("card_id", "moved_at", "id")
        .values_list(*fields)
    )
    # One int object per column id rather than one per row: the ids repeat on
    # every row, and on a year of history that is ~600k ints (#2451).
    interned: dict = {}
    # The size limit (#2428): rows are counted as they stream, on the
    # request's ticket when one is active (every load of one request shares
    # it), else on a per-load counter at ANALYTICS_MAX_MOVEMENTS. Refused at
    # the first row past the limit, before more are held (the count
    # below makes this a backstop for a table that grew meanwhile).
    counter = analytics_admission.row_counter()
    if held:
        # Why a count first, for this movement-history load and every range (#2880;
        # the other row-holding loops have no count and rely on the per-row check): the
        # budget is on the rows the load holds, which is each loaded card's
        # whole history, so the in-range lower bound of
        # ``refuse_if_range_exceeds_budget`` misses a default-range load on an
        # old board (few movements in the window, long histories behind them).
        # This counts exactly the rows the stream below would read, stopped
        # one past the room left on the budget, so a load that would be
        # refused is refused before it reads or decodes any of them. It
        # applies the same filters as the stream (it counts through
        # ``selected``), so a swimlane/label/parent filter needs no skip here.
        # A load under the budget pays this one bounded count on top of the stream.
        room = max(0, counter.budget - counter.movements)
        counted = (
            CardMovement.objects.filter(card__in=selected.order_by().values("id")).order_by().values("id")
        )
        if counted[: room + 1].count() > room:
            raise analytics_admission.AnalyticsTooLarge()
    for row in movements.iterator(chunk_size=2000):
        counter.count_rows(1, held=held)
        yield _movement_from_row(row, interned, column_ids)


# The ``kind`` ``_deciding_rows`` gives a row: a transition, an archive-type
# row (before ``as_of``, or at or after it), anything else.
_TRANSITION, _ARCHIVE_BEFORE, _ARCHIVE_AFTER, _OTHER = "T", "A", "Z", "O"


def _movement_kinds(movements, as_of):
    """``movements`` annotated with ``from_key``/``to_key`` (``_sql_column_key``) and ``kind`` (#2444).

    ``kind`` is ``T`` for a transition (``_Movement.is_transition``), ``A``
    for an archive-type row, ``O`` otherwise. With ``as_of``, only a row
    dated before it is ``T`` or ``A``; an archive-type row at or after it is
    ``Z``, and a later transition is ``O``.
    """
    before = Q() if as_of is None else Q(moved_at__lt=as_of)
    archive = Q(movement_type__in=[_ARCHIVED, _UNARCHIVED])
    transition = (
        Q(movement_type=_MOVE) & Q(from_key__isnull=False) & Q(to_key__isnull=False) & ~Q(from_key=F("to_key"))
    )
    whens = [When(transition & before, then=Value(_TRANSITION)), When(archive & before, then=Value(_ARCHIVE_BEFORE))]
    if as_of is not None:
        whens.append(When(archive, then=Value(_ARCHIVE_AFTER)))
    return movements.annotate(from_key=_sql_column_key("from"), to_key=_sql_column_key("to")).annotate(
        kind=Case(*whens, default=Value(_OTHER), output_field=CharField()),
    )


def _deciding_rows(cards, *, now, as_of=None):
    """``(card_id, [_Movement])`` per card of ``cards`` with any row: only the rows its placement needs (#2444).

    Each card's list is in ``(moved_at, id)`` order and holds at most three
    rows, four with ``as_of``. WHY that is enough for ``_replay_placements``
    (``_live_rows`` first cuts at ``now``, so the read keeps ``moved_at <=
    now``: on rows in ``moved_at`` order that is the same cut):

    * Its start, and so its first position, reads only the first live row:
      the creation row (``_creation_row`` is the first row or nothing), or
      that row's source and ``moved_at``.
    * Its position after any moment is the ``to_key`` of the last transition
      at or before it (or the start); nothing else moves it.
    * Its archived state after any moment is the last archive-type row at or
      before it, or the synthetic ``archived_at``, which is added only when
      the last archive-type row of the *whole* live history is not
      ``archived``.

    Without ``as_of`` the caller reads the last placement only: the first
    row, the last transition and the last archive-type row (three). With
    ``as_of`` (the drill-down, ``as_of = midnight(D + 1)``) the caller reads
    the last placement before ``as_of``: the first row, the last transition
    before ``as_of``, the last archive-type row before it, and the last
    archive-type row at or after it (up to ``now``), which only decides
    whether the synthetic ``archived_at`` exists (four). A dropped row never
    moves a kept one relative to another, and rows that tie on ``moved_at``
    keep their ``id`` order, which is all the stable sort reads.

    ``kind`` is decided on ``_sql_column_key``, the SQL mirror of
    ``_column_key``, only to choose rows; the kept rows' keys are rebuilt in
    Python by ``_movement_from_row``, so the replay never reads a SQL key.

    One statement, uncorrelated: ``card_id IN (<cards>)`` carries the board
    bound, and the window functions rank inside each card (no ``DISTINCT
    ON``, which SQLite lacks; no per-card subquery, see #2502).
    """
    movements = (
        _movement_kinds(
            CardMovement.objects.filter(card_id__in=cards.order_by().values("id"), moved_at__lte=now), as_of,
        )
        .annotate(
            first_rank=Window(
                RowNumber(), partition_by=[F("card_id")], order_by=[F("moved_at").asc(), F("id").asc()],
            ),
            kind_rank=Window(
                RowNumber(), partition_by=[F("card_id"), F("kind")], order_by=[F("moved_at").desc(), F("id").desc()],
            ),
        )
        .filter(Q(first_rank=1) | Q(kind__in=[_TRANSITION, _ARCHIVE_BEFORE, _ARCHIVE_AFTER], kind_rank=1))
        .order_by("card_id", "moved_at", "id")
        .values_list(*_MOVEMENT_FIELDS)
    )
    interned: dict = {}
    # The size limit (#2428): each caller places a card on its few rows and
    # drops them (the cumulative-flow settled pass, the day drill-down), so
    # they count as streamed rows. A card with any history has at least one
    # deciding row, so this also bounds how many cards the pass reads.
    counter = analytics_admission.row_counter()
    current_id, history = None, []
    for row in movements.iterator(chunk_size=2000):
        counter.count_rows(1, held=False)
        card_id, movement = _movement_from_row(row, interned, False)
        if card_id != current_id:
            if current_id is not None:
                yield current_id, history
            current_id, history = card_id, []
        history.append(movement)
    if current_id is not None:
        yield current_id, history


class _GateStage(NamedTuple):
    """A gated stage as it is now: which sub-column is last, and which one waits (#2360, #3493)."""

    # The last index, only ever a clamp for a recorded position.
    last: int
    # The sub-column whose time is wait (``wait_sub_column_index``), or None in a
    # column that counts its last sub-column as work, where nothing waits.
    wait_uid: str | None
    uids: frozenset
    # The stage's sub-column uids and names in board order (#2752).
    order: tuple = ()
    names: tuple = ()

    def sub_at(self, index, sub_uid):
        """The current sub-column a recorded position falls in (#2752), by the rule ``waits`` uses.

        Its own uid when that still belongs to the stage, else the sub-column
        at ``index`` today, clamped to the last, so the waiting sub-column's
        spans are exactly the visit's wait spans.
        """
        if sub_uid and sub_uid in self.uids:
            return sub_uid
        if not self.order:
            return ""
        return self.order[min(max(index, 0), len(self.order) - 1)]

    def uid_named(self, name):
        """The current sub-column called ``name``, or None: names are unique in a column (#3719)."""
        return self.order[self.names.index(name)] if name in self.names else None

    def waits(self, index, sub_uid):
        """True when a card at this position sits in the sub-column that counts as waiting.

        Never in a column that counts its last sub-column as work (#3493).
        A position is judged by its sub-column's identity when it has one that
        still belongs to the stage, so an edit that re-indexes sub-columns (a
        count change, a reorder) does not move recorded time between work and
        wait. Without one (an entry at gate 0 writes no row, and a deleted
        sub-column's uid matches nothing) the index decides, against today's
        stage.
        """
        if self.wait_uid is None:
            return False
        if sub_uid and sub_uid in self.uids:
            return sub_uid == self.wait_uid
        return index >= self.last


class _Gate(NamedTuple):
    at: datetime.datetime
    key: object
    to_index: int
    sub_uid: str
    movement_id: int | None


def _gate_last_index(board):
    """``{column uid: _GateStage}`` for the board's gated stages (#2360).

    The stage's current sub-columns decide which one is "last", so time
    recorded before a stage edit is judged against today's last sub-column
    (documented in docs/features/flow-metrics.md). So is what that sub-column
    counts as (#3493): the setting applies to all recorded time, past included.
    """
    rows = (
        SubColumn.objects.filter(column__board=board)
        .order_by("column_id", "position", "id")
        .values_list("column__uid", "uid", "name", "column__last_sub_column_is_work")
    )
    by_column: dict = {}
    last_is_work: dict = {}
    for column_uid, uid, name, is_work in rows:
        by_column.setdefault(column_uid, []).append((uid, name))
        last_is_work[column_uid] = is_work
    stages = {}
    for column_uid, subs in by_column.items():
        if len(subs) > 1:
            uids = tuple(uid for uid, _ in subs)
            waits = wait_sub_column_index(len(uids), last_is_work[column_uid])
            stages[column_uid] = _GateStage(
                len(uids) - 1, None if waits is None else uids[waits], frozenset(uids), uids,
                tuple(name for _, name in subs),
            )
    return stages


def _attach_wait(cards, selected, gate_last, now):
    """Fill ``Visit.wait_spans`` for visits to gated stages from the gate history.

    One query. The rows the visit's own entering movement wrote are the gates
    the card was placed past as it entered, so they give its entry position.
    Every other row in the visit moves it in place, including rows linked to a
    lane-only move inside the stage, which changes the gate but starts no visit.
    """
    by_card: dict[int, list] = {}
    # Held until the cards are analyzed, so counted as held rows (#2428).
    counter = analytics_admission.row_counter()
    rows = (
        CardGateTransition.objects.filter(card__in=selected.order_by().values("id"))
        .order_by("card_id", "created_at", "id")
        .values_list(
            "card_id", "created_at", "column_uid", "column__uid", "column_name", "to_index",
            "sub_column_uid", "movement_id",
        )
    )
    for card_id, at, uid, fk, name, to_index, sub_uid, movement_id in rows.iterator(chunk_size=2000):
        counter.count_rows(1, held=True)
        by_card.setdefault(card_id, []).append(_Gate(at, _column_key(uid, fk, name), to_index, sub_uid, movement_id))
    for card in cards:
        transitions = by_card.get(card.id, ())
        # Per stage: the position the card held when its last visit there ended,
        # and whether that visit had gate evidence.
        left, evidenced = {}, {}
        # Per stage: the movement whose recorded sub-column name a carried
        # fallback position still stands for (#3719).
        origins = {}
        for visit in card.visits:
            stage = gate_last.get(visit.key)
            if stage is None:
                continue
            carried = visit.restored and visit.entry_gates is None and visit.key in left
            origin = origins.get(visit.key) if carried else visit.entry_movement_id
            # A gate row while archived moved the card off the position the
            # recorded name stood for. Read ``left`` before it is overwritten.
            if carried and any(g.key == visit.key and left[visit.key][1] <= g.at < visit.start for g in transitions):
                origin = None
            entry = _entry_position(visit, transitions, left.get(visit.key))
            wait_spans, position = _wait_spans(visit, transitions, stage, entry, now)
            end = visit.end if visit.end is not None else now
            evidence = _has_gate_evidence(visit, transitions, end, evidenced.get(visit.key, False))
            left[visit.key] = (position, end)
            moved = any(
                g.key == visit.key and visit.start <= g.at < end and g.movement_id != visit.entry_movement_id
                for g in transitions
            )
            origins[visit.key] = None if moved else origin
            evidenced[visit.key] = evidence
            if evidence:
                visit.wait_spans = wait_spans
                visit.sub_spans, visit.sub_tags = _sub_column_spans(visit, transitions, stage, entry, origin, now)


def _has_gate_evidence(visit, transitions, end, carried):
    """True when the visit's position in its stage is recorded, not guessed (#2752).

    A visit that began before gate recording or before the stage had
    sub-columns (no ``to_gates_passed``) with no gate row inside it holds no
    record of which sub-column it was in: the entry position falls back to 0,
    which would give the whole visit to the first sub-column and make its
    median the stage's time on every upgraded board. Such a visit is left out
    of the dwell work/wait split, the heatmap wait means and every
    per-sub-column number ("earlier visits are left out"). A cycle-time sample
    counts its time as work, and the cycle-time ``wait_share`` leaves that
    sample out. A restore writes no
    ``to_gates_passed`` and resumes the last visit's position, so it carries
    that visit's evidence.
    """
    if visit.entry_gates is not None or (visit.restored and carried):
        return True
    return any(
        (g.movement_id is not None and g.movement_id == visit.entry_movement_id)
        or (g.key == visit.key and visit.start <= g.at < end)
        for g in transitions
    )


def _entry_position(visit, transitions, left):
    """``(index, sub-column uid)`` the card held as the visit started.

    The last row its entering movement wrote, if any; else the movement's
    ``to_gates_passed`` (0 when the row predates gate recording). An archive
    and restore never write ``to_gates_passed``, and the card keeps its
    sub-column while archived, so a restore picks up where the card's last
    visit to the stage left off, plus any row written while it was archived.
    """
    linked = [g for g in transitions if g.movement_id is not None and g.movement_id == visit.entry_movement_id]
    if linked:
        return linked[-1].to_index, linked[-1].sub_uid
    if visit.restored and visit.entry_gates is None and left is not None:
        (index, sub_uid), since = left
        for g in transitions:
            if g.key == visit.key and since <= g.at < visit.start:
                index, sub_uid = g.to_index, g.sub_uid
        return index, sub_uid
    return visit.entry_gates or 0, ""


def _wait_spans(visit, transitions, stage, entry, now):
    """The visit's spans in the sub-column that counts as waiting, and its final position.

    #1102: sub-columns before the last count as work time and the last counts
    as wait time, unless the column counts it as work (#3493): then there are
    no spans, and the visit is all work. The card starts at ``entry``, then each later row inside the
    visit sets its position. Blocked time is not subtracted from work, so
    work + wait is the sample's value: #1102 asked for "minus blocked time",
    and the owner decided against it (2026-11-28, #2757, dated note under ADR
    #1532): blocked time counts in the sub-column where it happened, so it is
    wait in the last sub-column and work before it, as every other measure
    keeps it.
    """
    end = visit.end if visit.end is not None else now
    index, sub_uid = entry
    spans = []
    if end <= visit.start:
        return spans, entry
    since = visit.start
    for g in transitions:
        if g.key != visit.key or g.at < visit.start:
            continue
        if g.movement_id is not None and g.movement_id == visit.entry_movement_id:
            continue
        if g.at >= end:
            break
        if stage.waits(index, sub_uid) and g.at > since:
            spans.append((since, g.at))
        index, sub_uid, since = g.to_index, g.sub_uid, g.at
    if stage.waits(index, sub_uid) and end > since:
        spans.append((since, end))
    return spans, (index, sub_uid)


def _sub_column_spans(visit, transitions, stage, entry, origin, now):
    """The visit's ``(begin, end, sub-column uid)`` stays, oldest first (#2752).

    The walk ``_wait_spans`` makes, keeping every sub-column rather than only
    the last, so the spans whose sub-column is the stage's last are the visit's
    wait spans. A separate helper so ``_wait_spans`` keeps its shape. A
    sub-column passed at once (several gates in one move) gets no span: no
    time was spent there.

    Returns ``(spans, tags)``. A span is tagged when ``sub_at`` only guessed its
    sub-column from the position, which the drawer must not present as fact
    (#3719). ``tags`` is keyed by the span's end, which no later clipping
    moves. The value is the movement that recorded the sub-column's name
    (``origin``, before the first gate), or None when nothing records it (the
    gate row's sub-column was removed).
    """
    end = visit.end if visit.end is not None else now
    if end <= visit.start:
        return [], None
    index, sub_uid = entry
    spans, tags, since = [], {}, visit.start

    def stay(until):
        spans.append((since, until, stage.sub_at(index, sub_uid)))
        if sub_uid not in stage.uids:
            tags[until] = None if sub_uid else origin

    for g in transitions:
        if g.key != visit.key or g.at < visit.start:
            continue
        if g.movement_id is not None and g.movement_id == visit.entry_movement_id:
            continue
        if g.at >= end:
            break
        if g.at > since:
            stay(g.at)
        index, sub_uid, since, origin = g.to_index, g.sub_uid, g.at, None
    if end > since:
        stay(end)
    return spans, tags or None


def _split(value, wait):
    """``(wait_days, work_days)`` for a sample, or ``(None, None)`` with no gated time to split."""
    if wait is None or value is None:
        return None, None
    wait = min(wait, value)
    return wait, value - wait


def load_recent_completions(board, flow_range, *, columns):
    """Only the cards a first completion inside ``flow_range`` can come from.

    The Summary view opens on every visit and must not cost the board's whole
    history. A first completion in the range needs a row into a done column in
    the range, so cards without one are skipped. A card with one is loaded whole,
    because its row may be a second entry, and its cycle time needs its history.
    """
    done = [c for c in columns if c.is_done]
    if not done:
        return load_board_flow(board, now=flow_range.end, columns=columns, cards_matching=Q(pk__in=[]))
    entered_done = CardMovement.objects.filter(
        Q(to_column_uid__in=[c.uid for c in done]) | Q(to_column_uid="", to_column_id__in=[c.id for c in done]),
        card=OuterRef("pk"),
        moved_at__gte=flow_range.start,
        moved_at__lte=flow_range.end,
    )
    return load_board_flow(board, now=flow_range.end, columns=columns, cards_matching=Exists(entered_done))


def movements_on_board(board, *filters, **lookups):
    """``card_id`` of ``board``'s cards' movements matching the filters, board-scoped (#2579).

    For an uncorrelated ``pk__in`` term. Bounding the subquery only by
    ``card__board`` left the planner one board-scoped driver, a probe of
    ``movement_card_moved_idx`` per candidate card, and on the aged nightly
    board (about 10,150 candidates) it preferred the instance-wide
    ``card_movements_moved_at`` range scan, a heap fetch per row of every
    board. This names the movement's own ``board`` column as well, which
    ``movement_board_moved_card_idx`` (``board, moved_at, card``)
    serves as an index-only range read of this board's rows.

    The extra term never narrows the match. A card's movements carry its
    current board: the only path that moves a card to another board, the
    Django admin (``CardAdmin.save_model``), rewrites its rows' ``board`` too,
    and every writer fills ``board`` from the card (``CardMovement.save``, the
    import's and the load fixture's ``bulk_create``), so a row of a card on
    ``board`` carries either ``board`` or, for a row written by a release
    older than migration 0080 during a rolling upgrade, NULL. The NULL rows
    are kept by a second ``UNION`` arm, an empty slice of the same index in
    practice. A ``UNION`` and not ``board = X OR board IS NULL``: the ``OR``
    can only be served by a bitmap scan, which fetches the heap and lost the
    index-only read (measured on the nightly fixture, it kept the
    ``moved_at`` scan and made the load-test board's 30-day read 4x worse).
    ``card__board`` stays in both arms, so the result is exactly the old one.
    """
    # order_by(): the model's default ordering would put an ORDER BY in each
    # arm, which a compound statement does not allow (SQLite refuses it).
    base = CardMovement.objects.order_by().filter(*filters, card__board=board, **lookups)
    return base.filter(board=board).values("card_id").union(
        base.filter(board__isnull=True).values("card_id")
    )


def refuse_if_range_exceeds_budget(board, flow_range, *, swimlane_id=None, label_id=None, parent_id=None):
    """Raise ``AnalyticsTooLarge`` before a long-window load that the size limit would refuse anyway.

    Every movement of the board's cards dated inside ``flow_range`` is a row
    ``load_recent_dwell`` holds: a card with such a movement is in its
    loaded set by construction (the ``moved`` term), and the load reads each
    loaded card's whole history. So the count of those movements is a lower
    bound on the held rows, and once it is past the request's budget the
    load could only end in the same ``analytics_too_large``, later and after
    reading every row up to the limit. This answers that refusal first, from
    one index-only count of ``movement_board_moved_card_idx``
    (``board, moved_at, card``), stopped one row past the budget. Rows whose
    ``board`` is still NULL (written before migration 0080) are left out of
    the count, which keeps it a lower bound; the streamed count in
    ``_movement_rows`` stays the real limit. A swimlane or label filter
    skips the check: the count would then join ``cards`` and read the heap
    per row, and a selective filter would walk the whole range for an early
    exit that rarely fires; the streamed count still applies.
    """
    if swimlane_id is not None or label_id is not None or parent_id is not None:
        return
    counter = analytics_admission.row_counter()
    room = max(0, counter.budget - counter.movements)
    in_range = CardMovement.objects.order_by().filter(
        board=board, card__isnull=False, moved_at__gte=flow_range.start, moved_at__lte=flow_range.end,
    )
    # card_id, a key column of the index: an index-only read on its face.
    if in_range.values("card_id")[: room + 1].count() > room:
        raise analytics_admission.AnalyticsTooLarge()


def load_recent_dwell(
    board, flow_range, *, columns, swimlane_id=None, label_id=None, parent_id=None, also_matching=None, on_card_rows=None, now=None):
    """Only the cards current dwell or a visit closing in ``flow_range`` can come from.

    An open visit needs a live card outside a done column. A visit closes at a
    movement or at ``archived_at``, so a card with neither in the range has no
    visit closing in it. Finished work older than the range is therefore skipped.

    ``also_matching`` loads more cards for a caller that reads its own figures
    through ``on_card_rows`` (#2451). Such a card adds no dwell or wait
    sample: any card outside the set above has no open visit and no visit
    closing in the range (the ``can_affect_range`` argument, which keeps every
    live card for the same reason). It can still make the load non-empty
    where the set above is empty, and a non-empty load reads the board's gate
    index (``load_board_flow``'s ``any_card``), which the heatmap turns into a
    ``wait`` key per gated stage. So when no loaded card is in the set above,
    ``gate_last`` is reset to ``{}``, the answer a load of that set gives.

    The movement term is an uncorrelated ``IN`` instead of a correlated
    ``EXISTS`` inside this ``OR`` (#2502, #2506), and it names only the cards
    the two other terms skip (#2567), as ``can_affect_range`` does: this
    board's cards archived before the range, or live in a done column. That
    is the exact complement of the other terms (``archived_at`` is compared
    only where it is set, and ``column`` and ``is_done`` are NOT NULL), so the
    kept set is the same. That holds for a consistent ``columns`` snapshot:
    ``done_ids`` comes from the caller's ``columns`` list while the live term
    reads ``column__is_done`` in the database, so a column flipped to done
    between the caller's columns read and this query can drop a live card
    that moved in range from that one response (both callers read ``columns``
    immediately before the load). The done columns come from ``columns``, which
    ``load_board_flow`` already requires to be the board's columns and which
    ``note`` below reads for the same rule; naming them as ids keeps a join to
    ``columns`` out of the subquery, which on the aged board flipped the
    90-day plan to one index probe per archived card (17.5k -> 131.7k
    buffers when measured).

    Measured on the nightly fixture (PostgreSQL 17.11, ``EXPLAIN (ANALYZE,
    BUFFERS)``, every statement that reads movements; figures in
    ``docs/development/nightly-load-test-history.md``): on the load-test board the
    subquery drives from its 479 such cards (476 live done, 3 archived)
    instead of reading every
    board's movements in the range from ``card_movements_moved_at``, 90,043
    -> 13,726 buffers at 30 days and 26,011 -> 8,740 at 90. On the aged board
    the planner keeps its plan (64,752 buffers at 30 days, unchanged; 17,542
    -> 17,546 at 90, the same plan): with
    10,150 such cards to probe (9,640 archived), the instance-wide ``moved_at`` range scan
    is still the cheaper read at 30 days. That residual is a planner choice,
    not a wider bound.

    #2579 removes that residual by giving the planner a board-scoped driver:
    ``movements_on_board`` also names the movement's own ``board`` column, so
    the range read is an index-only scan of ``movement_board_moved_card_idx``
    instead of every board's movements in ``card_movements_moved_at`` (aged
    board, cards load: 30,706 -> 2,246 buffers at 30 days). The term is redundant
    with ``card__board``, so the kept set is unchanged. Figures are in
    ``docs/development/nightly-load-test-history.md``.
    """
    done_ids = {c.id for c in columns if c.is_done}
    skipped = Q(card__archived_at__lt=flow_range.start)
    if done_ids:
        skipped |= Q(card__archived_at__isnull=True, card__column_id__in=done_ids)
    moved = movements_on_board(
        board, skipped, moved_at__gte=flow_range.start, moved_at__lte=flow_range.end,
    )
    relevant = (
        (Q(archived_at__isnull=True) & ~Q(column__is_done=True))
        | Q(archived_at__gte=flow_range.start)
        | Q(pk__in=moved)
    )
    if also_matching is None:
        return load_board_flow(
            board, swimlane_id=swimlane_id, label_id=label_id, parent_id=parent_id, now=flow_range.end if now is None else now,
            columns=columns, cards_matching=relevant, on_card_rows=on_card_rows,
        )

    in_dwell_set = False

    def note(card, rows):
        # ``relevant`` above, in Python, on the rows the load already holds.
        nonlocal in_dwell_set
        if not in_dwell_set and (
            (card.archived_at is None and card.column_id not in done_ids)
            or (card.archived_at is not None and card.archived_at >= flow_range.start)
            or any(flow_range.start <= row.moved_at <= flow_range.end for row in rows)
        ):
            in_dwell_set = True
        if on_card_rows is not None:
            on_card_rows(card, rows)

    flow = load_board_flow(
        board, swimlane_id=swimlane_id, label_id=label_id, parent_id=parent_id, now=flow_range.end if now is None else now,
        columns=columns, cards_matching=relevant | also_matching, on_card_rows=note,
    )
    if not in_dwell_set:
        flow.gate_last = {}
    return flow


def range_boundary(flow_range, now):
    """The earliest moment anything a ``flow_range`` response reports can be dated (#2425).

    The window's ``start``, or the midnight its first bucketed day opens at
    when that is earlier (a rolling range starts mid-day, and throughput and
    cumulative flow bucket whole days in the range's zone), and never later than ``now``, so a
    row dated after the request (counted as an exclusion in every range) is
    always on the near side of it.
    """
    return min(flow_range.start, flow_range.midnight(flow_range.first_day), now)


def can_affect_range(board, boundary):
    """The cards of ``board`` whose history can change a range metric's answer, as a ``Q`` (#2425).

    WHY this is safe. Every number a range endpoint returns is dated by one
    of: a movement (a first completion, a cycle start, a reopen, the end of a
    visit, a cumulative-flow placement), the card's ``archived_at`` (the end of
    its last visit, or of its last round of work), its ``created_at`` (the
    placement of a card with no creation movement), or "now" for a card that
    is still on the board (WIP age, needs attention, an open visit or round).
    So a card that is archived, was archived before ``boundary``, was created
    before it, and has no movement at or after it has every such moment
    before the range: it can be no sample, no exclusion, no started or
    completed count, no closed visit and no in-progress window inside it.

    The cards kept are loaded with their whole history, not just the part in
    the range: a completion in the range still needs the cycle start years
    before it, and a reopen in the range still needs to know the first
    completion was older. Live cards are always kept, done or not, so the
    snapshot metrics read the same cards as an unnarrowed load. The one
    thing a skipped card still contributes is its cumulative-flow band, since
    finished work stays in the done band for ever; ``load_cumulative_flow``
    counts that separately.

    WHY the movement term is an uncorrelated, board-bounded ``IN`` and not a
    correlated ``EXISTS (... card_id = cards.id ...)`` (#2502). Inside an
    ``OR``, PostgreSQL cannot turn a correlated ``EXISTS`` into a semi-join,
    so it stays a per-row SubPlan in the filter on ``cards``. With that
    filter on it, the planner stopped driving the movement read from this
    board's cards and instead walked the whole ``card_movements_card_id``
    index, every board's movements, probing ``cards`` for each one (EXPLAIN
    on the nightly fixture: 151,674 movement rows read to return 24,919,
    56 ms, against 20 ms driven from the board's 2,395 cards). The cost then
    followed the whole instance's history, not this board's: the 2026-11-21
    nightly's wip-age p95 rose 364 -> 531 ms with every range metric close
    behind. An uncorrelated ``IN`` is a hashed SubPlan, run at most once
    per statement and only when a row reaches it (a live card never does).
    The term only matters for a card the first three terms skip (archived,
    and created, before ``boundary``), so the subquery reads only those
    cards of this board and their recent movements: the same cards kept,
    by the same rule.

    WHY ``movements_on_board`` (#2630). Bounded only by ``card__board``, the
    subquery had no board-scoped movement index to drive from, so on the aged
    nightly board it read every board's movements since ``boundary`` (an
    index read with only ``moved_at`` in its condition: 14,714 rows at 30
    days, 50,248 at 90) and hash-joined them to the board's archived cards.
    Naming the movement's own ``board`` column makes it an index-only range
    read of this board's slice of ``movement_board_moved_card_idx`` (7,449
    rows, 41 buffers at 30 days). The term is redundant with ``card__board``
    (see ``movements_on_board``), so the kept set is unchanged
    (``RangeLoadBoardScopedMovementTests``).
    """
    moved = movements_on_board(
        board, card__archived_at__lt=boundary, card__created_at__lt=boundary, moved_at__gte=boundary,
    )
    return (
        Q(archived_at__isnull=True)
        | Q(archived_at__gte=boundary)
        | Q(created_at__gte=boundary)
        | Q(pk__in=moved)
    )


def load_range_flow(board, flow_range, *, now, swimlane_id=None, label_id=None, parent_id=None, columns=None):
    """The snapshot cycle time, throughput, dwell, WIP age, attention and swimlanes read (#2425).

    Only the cards ``can_affect_range`` keeps, so the cost follows the cards
    live now or active since the range opened, not the board's age. Every
    number is the same as on an unnarrowed load (``RangeNarrowingEquivalenceTests``).

    A range longer than the default is first checked against the size limit
    (``refuse_if_range_exceeds_budget``), as the heatmap does: every movement
    dated in the range belongs to a card ``can_affect_range`` keeps (the range
    opens at or after ``range_boundary``), and that card is loaded with its
    whole history, so the count is a lower bound on the rows this load holds.
    Every caller of this loader (the ``metrics/*`` range endpoints, the
    Overview through ``load_cumulative_flow`` and the MCP tools) gets it.
    """
    if _is_long_range(flow_range):
        refuse_if_range_exceeds_budget(
            board, flow_range, swimlane_id=swimlane_id, label_id=label_id, parent_id=parent_id,
        )
    return load_board_flow(
        board, swimlane_id=swimlane_id, label_id=label_id, parent_id=parent_id, now=now, columns=columns,
        cards_matching=can_affect_range(board, range_boundary(flow_range, now)), gate_index_as_full=True,
    )


def load_cumulative_flow(board, flow_range, *, now, swimlane_id=None, label_id=None, parent_id=None, columns=None):
    """The snapshot ``cumulative_flow`` reads: a range load, plus where each skipped card rests (#2425).

    A card ``can_affect_range`` skips has every placement dated before the
    first bucketed day, so the diagram reads only its last one, for the whole
    window, and none of its band changes fall inside it. Only the (at most
    three) rows that placement depends on are read per card
    (``_deciding_rows``, #2444), so the cost follows the skipped cards, not
    their whole history; ``_replay_placements`` itself decides the
    placement, so the rule is the one the full load applies. Two queries
    more than a range load: the skipped cards and their deciding rows.
    """
    flow = load_range_flow(
        board, flow_range, now=now, swimlane_id=swimlane_id, label_id=label_id, parent_id=parent_id, columns=columns,
    )
    settled = _base_cards(board, swimlane_id, label_id, parent_id).exclude(
        can_affect_range(board, range_boundary(flow_range, now)),
    )
    rows = settled.order_by("id").values_list("id", "created_at", "archived_at", "column__uid")
    cards = {card_id: (created_at, archived_at, column_uid) for card_id, created_at, archived_at, column_uid in rows}
    if not cards:
        return flow
    counts: dict = {}

    def rest(card_id, history):
        # A card restored (or newly moved) between the row query and the
        # movement query streams movements but is not in ``cards``; it is no
        # longer settled, so skip it rather than raise. The residual: that
        # card was also missed by the range load if it changed before that
        # query ran, which would need one snapshot to close; two reads a few
        # ms apart on a live board are accepted, as for the other loaders.
        if (resting := cards.pop(card_id, None)) is None:
            return
        created_at, archived_at, column_uid = resting
        live, _ = _live_rows(history, now)
        # Only created_at, archived_at and column_uid are real: they are all
        # _replay_placements reads (RangeNarrowingEquivalenceTests pins it).
        stub = CardFlow(
            id=card_id, uid="", title="", swimlane_id=0, assignee_id=None, created_at=created_at,
            archived_at=archived_at, blocked_at=None, column_uid=column_uid,
        )
        placement = _replay_placements(stub, live, _creation_row(live), flow.done_uids, now)[-1][1]
        if placement is not _OFF_DIAGRAM:
            counts[placement] = counts.get(placement, 0) + 1

    for card_id, history in _deciding_rows(settled, now=now):
        rest(card_id, history)
    # Skipped cards with no movement at all rest where ``created_at`` placed them.
    for card_id in list(cards):
        rest(card_id, [])
    flow.settled_placements = counts
    return flow


class _PlacementSubject(NamedTuple):
    """The three card fields ``_replay_placements`` reads, for a card with no ``CardFlow``."""

    created_at: datetime.datetime
    archived_at: datetime.datetime | None
    column_uid: str | None


@dataclass(slots=True)
class _DayCard:
    """One card of a day drill-down (#2962): only what ``cumulative_flow_cards`` and ``card_directory`` read.

    ``placements`` holds the card's last placement dated on or before the day,
    or nothing, so ``cumulative_flow_cards`` reads the same band from it that
    it reads from the card's whole placement list.
    """

    id: int
    uid: str
    title: str
    swimlane_id: int
    swimlane_name: str
    assignee_id: int | None
    archived_at: datetime.datetime | None
    placements: tuple


def load_cumulative_day(board, day, *, now, swimlane_id=None, label_id=None, parent_id=None, columns=None):
    """The snapshot ``cumulative_flow_cards`` reads for one ``day``'s drill-down (#2444).

    Every card the filter selects is loaded, finished work from any year
    included (it still rests in the done band that day), but only the rows
    its placement at the end of ``day`` depends on (``_deciding_rows`` with
    ``as_of`` the next midnight: at most four per card), not its whole
    history. ``_replay_placements`` decides the placement on those rows, so
    the answer is the one a full load gives (``CumulativeDayEquivalenceTests``).

    The result is partial on purpose: its cards are only those resting in a
    band at the end of ``day``, as ``_DayCard``s, not ``CardFlow``s, each
    holding only that one placement, and
    nothing ``_analyze_card`` fills (visits, completions, lanes) is set, nor
    ``gate_last``. Only ``cumulative_flow_cards`` (for this ``day``, in the
    board's zone) and ``card_directory`` may read it. Three queries: the
    columns (unless passed), the cards and their deciding rows, plus
    ``card_directory``'s assignees. The endpoint as a whole runs five
    (``EndpointQueryCountTests.DAY_BUDGET`` pins it).

    Memory (#2962): on a 3-year board this reads every card of the board, so a
    card is kept as a ``_DayCard``, the fields those two read and its one
    placement at the end of ``day``, never a full ``CardFlow`` with its whole
    placement list, and a card in no band that day (created later, or
    archived off the diagram) is not kept at all. The cards stream (``iterator``) and are merged with the
    deciding rows, which come in the same card id order, so neither query's
    whole result is held at once, and a card is placed as it arrives.
    """
    if columns is None:
        columns = list(Column.objects.filter(board=board).order_by("position"))
    done_uids = {c.uid for c in columns if c.is_done}
    selected = _base_cards(board, swimlane_id, label_id, parent_id)
    zone = zone_of(board)
    as_of = _midnight(day + datetime.timedelta(days=1), zone)
    rows = selected.order_by("id").values_list(
        "id", "uid", "title", "swimlane_id", "swimlane__name", "assignee_id", "created_at", "archived_at",
        "column__uid",
    ).iterator(chunk_size=2000)
    # One str per swimlane name, not one per card.
    lane_names: dict = {}
    cards = []
    # The card read runs before the rows read, as it always has: a card added
    # between the two has rows but no card here and is not in this day's
    # answer, as for ``load_cumulative_flow``'s race.
    deciding = None
    pending = None
    for card_id, uid, title, swimlane_id_, lane_name, assignee_id, created_at, archived_at, column_uid in rows:
        if deciding is None:
            deciding = _deciding_rows(selected, now=now, as_of=as_of)
            pending = next(deciding, None)
        while pending is not None and pending[0] < card_id:
            pending = next(deciding, None)
        history = []
        if pending is not None and pending[0] == card_id:
            history = pending[1]
            pending = next(deciding, None)
        live, _ = _live_rows(history, now)
        subject = _PlacementSubject(created_at, archived_at, column_uid)
        # ``cumulative_flow_cards``'s own read (the last placement dated on or
        # before ``day``), kept alone: it is all that function reads.
        at_day_end = None
        for moment, placement in _replay_placements(subject, live, _creation_row(live), done_uids, now):
            if _local_date(moment, zone) <= day:
                at_day_end = (moment, placement)
        if at_day_end is None or at_day_end[1] is None or at_day_end[1] is _OFF_DIAGRAM:
            # In no band that day (not yet placed, or archived off the
            # diagram), so in neither list nor the directory: not kept.
            continue
        cards.append(_DayCard(
            id=card_id, uid=uid, title=title, swimlane_id=swimlane_id_,
            swimlane_name=lane_names.setdefault(lane_name, lane_name), assignee_id=assignee_id,
            archived_at=archived_at, placements=(at_day_end,),
        ))
    # Read the rows to the end, as the loop before #2962 did: rows past the
    # last card (the race above) still count against the size limit, the
    # cursor is closed here rather than at garbage collection, and with no
    # card at all the rows read still runs, so the query count does not
    # depend on the board.
    for _ in deciding if deciding is not None else _deciding_rows(selected, now=now, as_of=as_of):
        pass
    return BoardFlow(
        board=board, now=now, columns=columns, cards=cards,
        done_uids=done_uids, current_uids={c.uid for c in columns},
        swimlane_id=swimlane_id, label_id=label_id, parent_id=parent_id, committed_uids=None, gate_last={},
    )


@_section
def card_directory(flow, uids):
    """Who and what each uid in a response is: the drill-down's cards and owners.

    One query for the assignees; the rest, the swimlane's name included, was
    loaded with the cards. ``swimlane`` is the card's current lane, the one the
    swimlane filter reads, so every card has one. A response
    names cards by uid, and archived cards are not on the board payload, so the
    client cannot resolve them from what it already holds. Transitions come from
    the existing card movements endpoint, by the ``id`` returned here.
    """
    from accounts.models import User
    from accounts.serializers import BoardUserSerializer

    index = flow.memo.get("card_index")
    if index is None:
        index = flow.memo["card_index"] = {card.uid: position for position, card in enumerate(flow.cards)}
    # Positions, sorted: the response keeps ``flow.cards`` order.
    cards = [flow.cards[position] for position in sorted({index[uid] for uid in uids if uid in index})]
    assignee_ids = {card.assignee_id for card in cards if card.assignee_id is not None}
    # Read once per flow: the overview's four directories name mostly the same people.
    assignees = flow.memo.setdefault("assignees", {})
    missing = assignee_ids - assignees.keys()
    if missing:
        assignees.update((user.id, BoardUserSerializer(user).data) for user in User.objects.filter(pk__in=missing))
    # One ``swimlane`` object per lane, shared by its cards, as ``assignee`` is
    # (#2962): a day drill-down lists every card of a board, and a dict per
    # card was ~200 bytes each. The JSON is the same; nothing edits an entry.
    lanes: dict = {}
    return [
        {
            "uid": card.uid,
            "id": card.id,
            "title": card.title,
            "archived": card.archived_at is not None,
            "assignee": assignees.get(card.assignee_id),
            "swimlane": lanes.setdefault(
                (card.swimlane_id, card.swimlane_name), {"id": card.swimlane_id, "name": card.swimlane_name},
            ),
        }
        for card in cards
    ]


# ── Durations ──────────────────────────────────────────────────────────────


def _duration_response(metric, samples, excluded, flow=None):
    values = [s["value_days"] for s in samples]
    return {
        "definition": definition(metric, flow),
        "sample_size": len(samples),
        "excluded_incomplete_history": excluded,
        "percentiles": percentiles(values),
        "samples": samples,
    }


def _completion_sample(card, start, value):
    return {
        "card_uid": card.uid,
        "value_days": value,
        "start": _iso(start),
        "end": _iso(card.completion_at),
        "reopened": card.reopened_after(card.completion_at),
    }


@_section
def lead_time(flow, flow_range):
    """Lead time of the cards whose first completion falls in the range."""
    samples, excluded = [], 0
    for card in flow.cards:
        if card.completion_is_future:
            excluded += 1
        if card.completion_at is None or card.created_in_done or not flow_range.contains(card.completion_at):
            continue
        if card.completion_at < card.lead_start:
            excluded += 1
            continue
        samples.append((
            card.completion_at,
            _completion_sample(card, card.lead_start, _days_between(card.lead_start, card.completion_at)),
        ))
    return _duration_response("lead_time", _ordered_by_end(samples), excluded)


@_section
def cycle_time(flow, flow_range):
    """Cycle time of the cards whose first completion falls in the range.

    Computed once per flow and range (#2784): the overview's cycle-time, WIP age
    and attention sections all need it. Each caller gets its own response dict,
    percentiles and sample dicts, since the payload builders add keys and cut
    the sample list.
    """
    key = ("cycle_time", flow_range.start, flow_range.end)
    if key not in flow.memo:
        flow.memo[key] = _cycle_time(flow, flow_range)
    result = flow.memo[key]
    return {
        **result,
        "percentiles": dict(result["percentiles"]),
        "samples": [dict(sample) for sample in result["samples"]],
    }


def _cycle_time(flow, flow_range):
    samples, excluded = [], 0
    unrecorded = set()  # card uids left out of the share only (#2750)
    for card in flow.cards:
        if card.completion_is_future:
            excluded += 1
        if card.completion_at is None or not flow_range.contains(card.completion_at):
            continue
        if card.complete_history:
            if card.cycle_start is not None:
                value = _days_between(card.cycle_start, card.completion_at)
                sample = _completion_sample(card, card.cycle_start, value)
                # Additive (#2360): the cycle's time in gated stages' last
                # sub-columns. 0 for a cycle that crossed no gated stage, so
                # work_days equals value_days there.
                wait = sum(
                    visit.wait_days(card.cycle_start, card.completion_at) or 0.0
                    for visit in card.visits
                    if visit.key not in flow.done_uids
                )
                sample["wait_days"], sample["work_days"] = _split(value, wait)
                if _has_unrecorded_gated_time(flow, card):
                    unrecorded.add(card.uid)
                samples.append((card.completion_at, sample))
        elif not (card.created_in_done or card.straight_to_done):
            # Left out only for its history. A card that would have no cycle
            # time anyway is not an exclusion.
            excluded += 1
    response = _duration_response("cycle_time", _ordered_by_end(samples), excluded, flow)
    # Additive (#2750): "Of a typical card's time, 3.1d is waiting." Null on a
    # board with no sub-columns, so an ungated board reads as it did.
    # The sample's own wait_days reads 0 for an unrecorded visit, which is unknown rather than no
    # wait, so the share (and its sample floor) is over the other cycles only.
    recorded = [s for s in response["samples"] if s["card_uid"] not in unrecorded]
    share = _wait_share(recorded, response["percentiles"]["p50"]) if flow.gate_last else None
    response["wait_share"], response["wait_part_days"] = share or (None, None)
    return response


def _has_unrecorded_gated_time(flow, card):
    """True when ``card``'s cycle spent time in a gated stage with no sub-column record (#2750)."""
    return any(
        visit.key in flow.gate_last
        and visit.key not in flow.done_uids
        and visit.wait_spans is None
        and max(visit.start, card.cycle_start)
        < (card.completion_at if visit.end is None else min(visit.end, card.completion_at))
        for visit in card.visits
    )


def _wait_share(samples, p50):
    """``(share, wait_part)`` of a median, or None when it cannot be told (#2750).

    WHY a share and not the wait median: independent work and wait medians do
    not add up to the median of the whole (each is the middle of a different
    ordering), so a "6.2d, of which work 3.6d, wait 2.6d" line built from them
    would not add up. Σwait / Σvalue over the samples with a split is a ratio
    of the same visits, and applying it to p50 does add up. Withheld with p50,
    with fewer than MIN_PERCENTILE_SAMPLE_SIZE split samples, or with no time.
    """
    split = [s for s in samples if s.get("wait_days") is not None]
    total = sum(s["value_days"] for s in split)
    # The share has its own floor: on a board split recently, p50 can rest on many visits while
    # only one or two have a sub-column record, and a share of one visit is not a typical card.
    if p50 is None or len(split) < MIN_PERCENTILE_SAMPLE_SIZE or total <= 0:
        return None
    share = min(1.0, sum(s["wait_days"] for s in split) / total)
    return round(share, 3), round(p50 * share, 2)


def _column_entries(flow):
    return [c for c in flow.columns if not c.is_done]


def _dwell_response(flow, samples, excluded):
    per_column = {c.uid: [] for c in _column_entries(flow)}
    waits = {c.uid: [] for c in _column_entries(flow)}
    works = {c.uid: [] for c in _column_entries(flow)}
    split_samples = {c.uid: [] for c in _column_entries(flow)}
    for sample in samples:
        if sample["column_uid"] in per_column:
            per_column[sample["column_uid"]].append(sample["value_days"])
            if sample.get("wait_days") is not None:
                waits[sample["column_uid"]].append(sample["wait_days"])
                works[sample["column_uid"]].append(sample["work_days"])
                split_samples[sample["column_uid"]].append(sample)
    response = _duration_response("dwell_time", samples, excluded)
    column_percentiles = {uid: percentiles(values) for uid, values in per_column.items()}
    response["columns"] = [
        {
            "column_uid": c.uid,
            "column_name": c.name,
            "sample_size": len(per_column[c.uid]),
            "percentiles": column_percentiles[c.uid],
            # Additive (#2360): null for a stage with no sub-columns.
            "work_percentiles": percentiles(works[c.uid]) if c.uid in flow.gate_last else None,
            "wait_percentiles": percentiles(waits[c.uid]) if c.uid in flow.gate_last else None,
            # Additive (#2750, #2765): the median's work and wait parts by share,
            # and how many visits the share is over (the ones with a sub-column record).
            **_column_share(c.uid in flow.gate_last, split_samples[c.uid], column_percentiles[c.uid]["p50"]),
        }
        for c in _column_entries(flow)
    ]
    return response


def _column_share(gated, split_samples, p50):
    """A dwell column's ``wait_share``, ``work_part_days``, ``wait_part_days`` and ``split_sample_size`` (#2750).

    All null for a stage with no sub-columns. ``split_sample_size`` is a count
    once the stage is split; the other three are null while p50 is withheld.
    """
    if not gated:
        return {"wait_share": None, "work_part_days": None, "wait_part_days": None, "split_sample_size": None}
    share = _wait_share(split_samples, p50)
    return {
        "wait_share": share[0] if share else None,
        "work_part_days": round(p50 - share[1], 2) if share else None,
        "wait_part_days": share[1] if share else None,
        "split_sample_size": len(split_samples),
    }


def _outside_planned(card, visit):
    """``visit`` without the time ``card`` spent as a planned child (#2755), or None when none is left.

    The planned-child rule for time (#2371, #2554): a planned child waits for its
    parent on purpose, so that wait is neither dwell nor age, just as it is never
    stalled (``stall_clock_start``). It stays in WIP, which counts cards, not time.
    A child still planned has no dwell at all; a released one is measured from
    ``planned_released_at``, the instant its stall clock starts, so a visit that
    began earlier is clipped to it and one that ended earlier is dropped.
    """
    if card.planned_active:
        return None
    released = card.planned_released_at
    if released is None or visit.start >= released:
        return visit
    if visit.end is not None and visit.end <= released:
        return None
    spans = visit.wait_spans
    if spans is not None:
        spans = [(max(begin, released), end) for begin, end in spans if end > released]
    # The per-sub-column stays get the same clip (#2822), so a released child's
    # planned wait is in no sub-column's percentiles either. Sub-column counts
    # and blocked time read ``card.visits`` unclipped on purpose: they count
    # cards and blocks, as WIP, cumulative flow and the column's blocked time do.
    sub_spans = visit.sub_spans
    if sub_spans is not None:
        sub_spans = [(max(begin, released), end, uid) for begin, end, uid in sub_spans if end > released]
    return replace(visit, start=released, wait_spans=spans, sub_spans=sub_spans)


def _dwell_visits(flow):
    """``(card, visit)`` for every visit to a column that is not done, outside planned time (#2755)."""
    for card in flow.cards:
        for visit in card.visits:
            if visit.key in flow.done_uids:
                continue
            visit = _outside_planned(card, visit)
            if visit is not None:
                yield card, visit


def aging_start(card):
    """When ``card``'s age clock starts under the planned-child rule (#2755), or None.

    ``age_start``, except that a planned child has no age and a released one is
    aged from no earlier than its release (``_outside_planned``).
    """
    start = card.age_start
    if start is None or card.planned_active:
        return None
    released = card.planned_released_at
    return released if released is not None and released > start else start


@_section
def completed_dwell(flow, flow_range):
    """Visits that closed in the range, at their full length, wherever they started."""
    samples, excluded = [], 0
    for card, visit in _dwell_visits(flow):
        if visit.is_open or not flow_range.contains(visit.end):
            continue
        value = visit.value_days(flow.now)
        if not visit.measured or value is None:
            excluded += 1
            continue
        wait, work = _split(value, visit.wait_days())
        samples.append((visit.end, {
            "card_uid": card.uid,
            "column_uid": flow.column_ref(visit.key),
            "value_days": value,
            "start": _iso(visit.start),
            "end": _iso(visit.end),
            "reopened": card.reopened_after(visit.end),
            # Additive (#2360): null outside a gated stage.
            "wait_days": wait,
            "work_days": work,
        }))
    return _dwell_response(flow, _ordered_by_end(samples), excluded)


@_section
def column_dwell(flow, flow_range):
    """Completed dwell per current not-done column, without the samples (#2260).

    The Analytics redesign's "Where the time goes" reads only the per-column
    percentiles; the visits themselves stay on ``completed_dwell`` (and MCP).
    """
    dwell = completed_dwell(flow, flow_range)
    # Additive (#2752): only a gated stage's entry gains ``sub_columns``, so an
    # ungated board's response is unchanged.
    by_stage = sub_column_flow(flow, flow_range)
    for column in dwell["columns"]:
        if column["column_uid"] in by_stage:
            column["sub_columns"] = by_stage[column["column_uid"]]
    return {
        "definition": dwell["definition"],
        "sample_size": dwell["sample_size"],
        "excluded_incomplete_history": dwell["excluded_incomplete_history"],
        "columns": dwell["columns"],
    }


def _count_moments(flow_range, now):
    """The instants cumulative flow's ``start_count`` and ``end_count`` are read at, or None.

    Cumulative flow counts a band at the end of each whole day in the range's
    zone (never past now), so a sub-column's counts are read at the same two
    instants and its queue change sits on the flow row's scale. None, as in
    cumulative flow, when the range has no whole day yet.
    """
    if flow_range.first_day > flow_range.last_day:
        return None
    one = datetime.timedelta(days=1)
    return (
        min(flow_range.midnight(flow_range.first_day + one), now),
        min(flow_range.midnight(flow_range.last_day + one), now),
    )


def _sub_column_at(visit, moment):
    """The sub-column uid the visit held at ``moment``, or None when it was not in the stage then."""
    spans = visit.sub_spans or ()
    for i, (begin, end, sub_uid) in enumerate(spans):
        # An open visit's last stay runs on past now, where the end-of-day
        # instant of today is clipped to.
        last_open = visit.is_open and i == len(spans) - 1
        if begin <= moment and (moment < end or last_open):
            return sub_uid
    return None


@_section
def sub_column_flow(flow, flow_range):
    """``{column uid: [entry per sub-column]}`` for the gated stages that are not done (#2752).

    Each entry is one of the stage's current sub-columns, in board order:
    cards in it now (``Card.gates_passed``, as the board's own sub-column
    counts read it), cards in it at cumulative flow's two count instants, and
    completed dwell per sub-column: for each visit to the stage that closed in
    the range, its total time in that sub-column, a sample only when it spent
    some. Those are separate medians, so they need not add up to the stage's.

    ``blocked_days`` is each sub-column's blocked time in the range (#2757,
    ``_sub_column_blocked_seconds``).

    Spans and counts come from the gate history ``_attach_wait`` already read
    (``Visit.sub_spans``); the one query is the range's block rows, which the
    overview shares with ``blocked_summary``. Counts read every card,
    as WIP and cumulative flow do; the samples read ``_dwell_visits``, so they
    follow the dwell rule wherever it changes.
    """
    stages = {c.uid: flow.gate_last[c.uid] for c in _column_entries(flow) if c.uid in flow.gate_last}
    if not stages:
        return {}
    samples = {uid: {sub: [] for sub in stage.order} for uid, stage in stages.items()}
    current = {uid: dict.fromkeys(stage.order, 0) for uid, stage in stages.items()}
    moments = _count_moments(flow_range, flow.now)
    at_start = {uid: dict.fromkeys(stage.order, 0) for uid, stage in stages.items()}
    at_end = {uid: dict.fromkeys(stage.order, 0) for uid, stage in stages.items()}
    for card in flow.cards:
        stage = stages.get(card.column_uid)
        if stage is not None and card.archived_at is None:
            current[card.column_uid][stage.sub_at(card.gates_passed, "")] += 1
        if moments is None:
            continue
        for visit in card.visits:
            if visit.key not in stages or not visit.sub_spans:
                continue
            for moment, counts in zip(moments, (at_start, at_end)):
                sub_uid = _sub_column_at(visit, moment)
                if sub_uid in counts[visit.key]:
                    counts[visit.key][sub_uid] += 1
    blocked = _sub_column_blocked_seconds(flow, flow_range, stages)
    for _card, visit in _dwell_visits(flow):
        if visit.key not in stages or not visit.sub_spans or visit.is_open:
            continue
        if not flow_range.contains(visit.end) or not visit.measured or visit.value_days(flow.now) is None:
            continue
        for sub_uid, days in _sub_column_days(visit):
            if sub_uid in samples[visit.key]:
                samples[visit.key][sub_uid].append(days)
    return {
        uid: [
            {
                "sub_column_uid": sub_uid,
                "name": name,
                "is_wait": sub_uid == stage.wait_uid,
                "current_count": current[uid][sub_uid],
                "start_count": at_start[uid][sub_uid] if moments is not None else None,
                "end_count": at_end[uid][sub_uid] if moments is not None else None,
                "sample_size": len(samples[uid][sub_uid]),
                "percentiles": percentiles(samples[uid][sub_uid]),
                "blocked_days": blocked[uid][sub_uid] / SECONDS_PER_DAY,
            }
            for sub_uid, name in zip(stage.order, stage.names)
        ]
        for uid, stage in stages.items()
    }


def _sub_column_days(visit):
    """``(sub-column uid, days)`` for each sub-column the visit spent time in (#2752).

    A visit that returned to a sub-column is one sample of its total time
    there. The drawer's and the heatmap's per-sub-column medians both read
    this, so they cannot count a stay differently.
    """
    seconds: dict = {}
    for begin, end, sub_uid in visit.sub_spans or ():
        seconds[sub_uid] = seconds.get(sub_uid, 0.0) + (end - begin).total_seconds()
    return [(sub_uid, total / SECONDS_PER_DAY) for sub_uid, total in seconds.items() if total > 0]


@_section
def stage_sub_columns(flow):
    """``{column uid: [{sub_column_uid, name, is_wait}]}`` for the gated stages, in board order (#2764)."""
    return {
        uid: [
            {"sub_column_uid": sub_uid, "name": name, "is_wait": sub_uid == stage.wait_uid}
            for sub_uid, name in zip(stage.order, stage.names)
        ]
        for uid, stage in flow.gate_last.items()
    }


def _sub_column_medians(flow, visits):
    """``{swimlane id: {column uid: {sub-column uid: {median_days, sample_size}}}}`` (#2764).

    Only sub-columns with at least one sample get an entry, so a heatmap row
    grows with what its lane holds, not with the board's stage setup (#2548).
    ``median_days`` is None under the percentile sample-size rule, as in the
    column drawer.
    """
    samples: dict = {}
    if not flow.gate_last:
        return samples
    for card, visit in visits:
        stage = flow.gate_last.get(visit.key)
        if stage is None or not visit.measured or visit.value_days(flow.now) is None:
            continue
        for sub_uid, days in _sub_column_days(visit):
            if sub_uid in stage.uids:
                by_column = samples.setdefault(card.swimlane_id, {}).setdefault(visit.key, {})
                by_column.setdefault(sub_uid, []).append(days)
    result: dict = {}
    for swimlane_id, columns in samples.items():
        for column_uid, subs in columns.items():
            entries = result.setdefault(swimlane_id, {}).setdefault(column_uid, {})
            for sub_uid, values in subs.items():
                median = percentile(sorted(values), 50)
                entries[sub_uid] = {
                    "median_days": None if median is None else round(median, 1),
                    "sample_size": len(values),
                }
    return result


@_section
def completed_sub_column_medians_by_swimlane(flow, flow_range):
    """Per-sub-column medians of the heatmap's In period mode: the drawer's samples, per swimlane (#2764)."""
    return _sub_column_medians(flow, _completed_visits(flow, flow_range))


@_section
def current_sub_column_medians_by_swimlane(flow):
    """The same for the Current mode: open visits' time in each sub-column so far (#2764)."""
    return _sub_column_medians(flow, ((card, visit) for card, visit in _dwell_visits(flow) if visit.is_open))


def _sub_column_blocked_seconds(flow, flow_range, stages):
    """``{column uid: {sub-column uid: blocked seconds in the range}}`` (#2757).

    Owner decision 2026-11-28 (#2757, ADR #1532 note): blocked time is never
    subtracted from work; it counts in the sub-column where it happened, so a
    block while the card sat in the sub-column that counts as waiting is wait
    and any other is work. Each block's part inside the range is intersected with
    the card's stays (``Visit.sub_spans``); a visit with no gate evidence has
    none, so it adds nothing. Overlapping blocks each count, as in
    ``blocked_summary``. The block rows are the ones ``blocked_summary`` reads
    (``_range_block_spans``), so the overview runs no query for them.
    """
    blocked = {uid: dict.fromkeys(stage.order, 0.0) for uid, stage in stages.items()}
    cards = {card.id: card for card in flow.cards}
    for card_id, _column_id, _reason, pieces in _range_block_spans(flow, flow_range):
        card = cards.get(card_id)
        if card is None:
            continue
        for visit in card.visits:
            if visit.key not in stages or not visit.sub_spans:
                continue
            for span_begin, span_end, sub_uid in visit.sub_spans:
                for begin, end in pieces:
                    overlap = (min(end, span_end) - max(begin, span_begin)).total_seconds()
                    if overlap > 0 and sub_uid in blocked[visit.key]:
                        blocked[visit.key][sub_uid] += overlap
    return blocked


@_section
def current_dwell_excluded(flow, live_outside_done_only=False):
    """How many open stays current dwell cannot measure (#2788, #2834).

    An unmeasured open visit, plus a live card restored from the archive with
    no record of it (``_restored_without_record``). ``current_dwell`` reports
    this as ``excluded_incomplete_history``; the heatmap's Age mode reports
    the same count without building the samples.

    ``live_outside_done_only`` (the heatmap, #2834) counts only live cards whose
    current column is not done: those are the cards every heatmap load holds,
    so the count does not move with which done cards the period happens to
    load, and a card sitting in Done is never "left out of Age mode".
    """
    excluded = sum(
        1 for card, visit in _dwell_visits(flow)
        if visit.is_open and not visit.measured
        and (not live_outside_done_only or (card.archived_at is None and card.column_uid not in flow.done_uids))
    )
    return excluded + sum(1 for card in flow.cards if _restored_without_record(card, flow))


@_section
def current_dwell(flow):
    """Open visits, measured now. A snapshot: no range."""
    open_visits = [(card, visit) for card, visit in _dwell_visits(flow) if visit.is_open and visit.measured]
    excluded = current_dwell_excluded(flow)
    blocked = blocked_card_ids(flow, [card for card, _ in open_visits])
    samples = [
        {
            "card_uid": card.uid,
            "column_uid": flow.column_ref(visit.key),
            "value_days": visit.value_days(flow.now),
            "start": _iso(visit.start),
            "end": None,
            # Additive to the ADR's sample: #1151's aging_cards names blocked cards.
            "is_blocked": card.id in blocked,
            # Additive (#2360): null outside a gated stage.
            **dict(zip(("wait_days", "work_days"), _split(visit.value_days(flow.now), visit.wait_days()))),
        }
        for card, visit in open_visits
    ]
    return _dwell_response(flow, samples, excluded)


def _restored_without_record(card, flow):
    """True for a live card outside done whose history ends closed (#2788).

    A card whose ``archived_at`` was cleared without an ``unarchived``
    movement (the Django admin, a queryset update) has an archive as the last
    word of its history, so it has no open visit: it is in a column now with
    no record of when it got there. Its history is incomplete, so Current
    dwell counts it in ``excluded_incomplete_history`` instead of dropping it
    silently. A planned child is left out, as it has no dwell anyway (#2755),
    and a card with no visits at all (imported without history) is not this
    case and is unchanged.
    """
    return (
        card.archived_at is None
        and card.column_uid not in flow.done_uids
        and not card.planned_active
        and bool(card.visits)
        and card.open_visit is None
    )


@_section
def column_entered_at(flow):
    """``{card_id: start of its open visit}`` for the #459 overlay's ``column_entered_at``.

    Only cards with a measured open visit in a column that is not done; every
    other card (archived, in a done column, unmeasured) is absent, meaning null.
    """
    entered = {}
    for card in flow.cards:
        visit = card.open_visit
        if visit is not None and visit.measured and visit.key not in flow.done_uids and card.archived_at is None:
            entered[card.id] = visit.start
    return entered


def _recorded_sub_columns(cards):
    """``{movement id: sub-column name it recorded}`` for the guessed stays of ``cards`` (#3719).

    One query for all of them, and none when every stay is known by identity.
    """
    ids = {
        movement_id
        for card in cards for visit in card.visits for movement_id in (visit.sub_tags or {}).values()
        if movement_id is not None
    }
    if not ids:
        return {}
    return dict(CardMovement.objects.filter(id__in=ids).values_list("id", "to_sub_column_name"))


def _dwell_by_column(flow, card, since=None, blocks=(), recorded=None):
    """The card's measured visits summed per column key, in order of first entry.

    With ``since`` each visit is clipped to ``[since, now]`` (#2292): the drawer
    passes the card's ``age_start`` so the per-column shares sum to the age and
    time before the age clock started, or in an earlier cycle, is not counted.

    A gated stage's entry also carries the card's own work/wait split (#2765),
    read from the same ``Visit.sub_spans`` as the column figures and clipped
    the same way, so the drawer never rebuilds the server's sub-column rules.
    ``blocks`` is the card's ``(begin, end)`` block intervals over its age
    window, from the query ``_blocked_seconds_in_progress`` already makes.
    """
    totals: dict[object, float] = {}
    splits: dict[object, dict] = {}
    for visit in card.visits:
        if visit.key in flow.done_uids or not visit.measured:
            continue
        sub_spans, tags = visit.sub_spans, visit.sub_tags or {}
        if since is not None:
            end = visit.end if visit.end is not None else flow.now
            if end <= since:
                continue
            if sub_spans is not None:
                sub_spans = [(max(b, since), e, uid) for b, e, uid in sub_spans if e > since]
            visit = Visit(key=visit.key, start=max(visit.start, since), end=visit.end, measured=True)
        value = visit.value_days(flow.now)
        if value is not None:
            totals[visit.key] = totals.get(visit.key, 0.0) + value
            if visit.key in flow.gate_last:
                _add_card_split(
                    splits.setdefault(visit.key, {}), sub_spans, blocks,
                    stage=flow.gate_last[visit.key], tags=tags, recorded=recorded or {},
                )
    return [
        {
            "column_uid": flow.column_ref(key),
            "value_days": value,
            **(_card_split(flow.gate_last[key], splits.get(key, {}), value) if key in flow.gate_last else {}),
        }
        for key, value in totals.items()
    ]


def _add_card_split(acc, sub_spans, blocks, *, stage, tags, recorded):
    """Add one visit's per-sub-column seconds and blocked seconds to ``acc`` (#2765).

    A visit with no sub-column record (``sub_spans`` None) adds nothing, so its
    time stays unrecorded. Blocked time is the overlap of each block with each
    stay, never subtracted from the stay (#2757).

    ``seconds`` and ``blocked`` follow the position rule, which decides work and
    wait. ``named`` holds the same time under the sub-column the record can
    actually name (None when it cannot), and ``renamed`` says the two differ
    (#3719).
    """
    if sub_spans is None:
        return
    acc["recorded"] = True
    seconds, blocked = acc.setdefault("seconds", {}), acc.setdefault("blocked", {})
    named = acc.setdefault("named", {})
    for begin, end, sub_uid in sub_spans:
        if end <= begin:
            continue
        name_uid = stage.uid_named(recorded.get(tags[end])) if end in tags else sub_uid
        if name_uid != sub_uid:
            acc["renamed"] = True
        part = named.setdefault(name_uid, [0.0, 0.0])
        seconds[sub_uid] = seconds.get(sub_uid, 0.0) + (end - begin).total_seconds()
        part[0] += (end - begin).total_seconds()
        for block_begin, block_end in blocks:
            overlap = (min(end, block_end) - max(begin, block_begin)).total_seconds()
            if overlap > 0:
                blocked[sub_uid] = blocked.get(sub_uid, 0.0) + overlap
                part[1] += overlap


def _card_split(stage, acc, value_days):
    """A gated entry's ``work_days``, ``wait_days``, ``unrecorded_days`` and ``sub_columns`` (#2765).

    With no recorded visit, work and wait are null, ``sub_columns`` is empty
    and the whole entry is unrecorded: an unknown split is never shown as zeros.

    A sub-column with no time and no blocked time is left out of ``sub_columns``
    to keep the worst-case payload under the Overview's 1 MiB budget. The
    totals are still summed from every span, so omitting rows never changes
    them. A recorded card whose rows are all zero gives ``sub_columns: []`` with
    numeric (0.0) work and wait, unlike the unrecorded case (null).
    """
    if not acc.get("recorded"):
        return {"work_days": None, "wait_days": None, "unrecorded_days": value_days, "sub_columns": []}
    seconds, blocked = acc["seconds"], acc["blocked"]
    wait = seconds.get(stage.wait_uid, 0.0) / SECONDS_PER_DAY
    work = sum(v for uid, v in seconds.items() if uid != stage.wait_uid) / SECONDS_PER_DAY
    split = {
        "work_days": work,
        "wait_days": wait,
        "unrecorded_days": max(0.0, value_days - work - wait),
        "sub_columns": [
            {
                "sub_column_uid": sub_uid,
                "is_wait": sub_uid == stage.wait_uid,
                "value_days": seconds.get(sub_uid, 0.0) / SECONDS_PER_DAY,
                "blocked_days": blocked.get(sub_uid, 0.0) / SECONDS_PER_DAY,
            }
            for sub_uid in stage.order
            if seconds.get(sub_uid, 0.0) > 0 or blocked.get(sub_uid, 0.0) > 0
        ],
    }
    # Sent only when ``sub_columns`` names a part the record cannot (#3719).
    if acc.get("renamed"):
        named = acc["named"]
        split["time_by_sub_column"] = [
            {
                "sub_column_uid": sub_uid,
                "value_days": named[sub_uid][0] / SECONDS_PER_DAY,
                "blocked_days": named[sub_uid][1] / SECONDS_PER_DAY,
            }
            for sub_uid in (*stage.order, None)
            if sub_uid in named
        ]
    return split


def _relation_blocked_ids(card_ids):
    """Of ``card_ids``, the ones an active ``blocks`` relation blocks (#449). No query for none."""
    if not card_ids:
        return set()
    return set(
        CardRelation.objects.filter(
            to_card_id__in=list(card_ids),
            relation_type=CardRelation.Type.BLOCKS,
            from_card__archived_at__isnull=True,
            # Only same-board relation rows count (#2229).
            from_card__board_id=F("to_card__board_id"),
        ).values_list("to_card_id", flat=True)
    )


@_section
def blocked_card_ids(flow, cards):
    """Which of ``cards`` are blocked now: manually or by an active relation (#1149, #449).

    The same union as ``CardSerializer.is_blocked``. One query, for the
    relations, per flow (#2784): the first call reads every live not-done card
    with the ones asked for, and the overview's later sections ask for subsets.
    """
    if not cards:
        return set()
    wanted = {card.id for card in cards}
    asked, blocked = flow.memo.get("blocked", (set(), set()))
    if not wanted <= asked:
        unread = {card.id: card for card in (*_live_wip(flow), *cards) if card.id not in asked}
        by_relation = _relation_blocked_ids(unread)
        asked = asked | unread.keys()
        blocked = blocked | by_relation | {card_id for card_id, card in unread.items() if card.blocked_at is not None}
        flow.memo["blocked"] = (asked, blocked)
    return wanted & blocked


def _block_intervals(flow, flow_range):
    """``(card_id, column_id, reason, seconds)`` for each block's part inside the range (#1149, #2260).

    A thin wrapper over ``_block_spans``, which carries the same rows with their bounds.

    ADR "Blocked time": reported as its own metric, never subtracted. One query
    over ``CardBlock`` (indexed by board). A block counts for the part of it that
    falls inside the range; an open block runs to now, or to ``archived_at`` while
    its card is archived (a restore clears ``archived_at``, so the block then runs
    to now again). A block never counts while its card is in a done column
    (#2775, see ``_done_stretches``): a card reopened while still blocked counts
    again from the reopen, and a block set in done counts from when the card
    leaves. The ``CardBlock`` row itself stays open. An open block whose card was hard-deleted has no end anyone can
    observe, so it is left out rather than accruing time forever.

    Every end is clipped to the end of the range, and never later than now: an
    imported block can carry a future timestamp, and it must not inflate anyone's
    numbers, and a date range that ended in the past must not count time after it
    (#2260). A rolling range ends at now, so it is unaffected by the second clip.

    Rows come newest first, so the first spelling of a reason seen is the newest.
    Under a swimlane or label filter only blocks of live cards it selects count:
    a hard-deleted card has no current swimlane or labels to match. ``flow.cards``
    is never read, so a narrowed load gives the same intervals as a full one.
    """
    for card_id, column_id, reason, pieces in _range_block_spans(flow, flow_range):
        yield card_id, column_id, reason, sum((end - begin).total_seconds() for begin, end in pieces)


def _range_block_spans(flow, flow_range):
    """``_block_spans`` read once per flow and range (``BoardFlow.block_spans``), so the overview's sections share one query."""
    key = (flow_range.start, flow_range.end)
    if key not in flow.block_spans:
        flow.block_spans[key] = list(_block_spans(flow, flow_range))
    return flow.block_spans[key]


def _done_transitions(flow, card_ids, counter, after):
    """``{card_id: [(moved_at, to_done), ...]}``, oldest first: each move into or out of a done column (#2775).

    Only transitions count, as in ``_analyze_card``: a move whose source or
    destination is not recorded says nothing about when the card entered or left
    done, and a done to done move neither enters nor leaves. Read from the
    movements, not ``flow.cards``, because the blocked metrics must give the same
    figure whatever ``flow.cards`` holds. One query for every blocked card. Only
    moves after ``after`` (the oldest block's start) are read: an earlier one
    cannot fall inside a block, and the first exit read says the card was in done
    before it. The range's end is no bound, since a move past it still tells
    where the card was inside the range, but now is: a move dated after the
    request is misdated, and ``_analyze_card`` ignores it too (``_live_rows``).
    """
    done = [c for c in flow.columns if c.is_done]
    if not done:
        return {}
    uids, ids = [c.uid for c in done], [c.id for c in done]
    into = Q(to_column_uid__in=uids) | Q(to_column_uid="", to_column_id__in=ids)
    out_of = Q(from_column_uid__in=uids) | Q(from_column_uid="", from_column_id__in=ids)
    rows = (
        CardMovement.objects.filter(
            card_id__in=card_ids, movement_type=_MOVE, moved_at__gt=after, moved_at__lte=flow.now,
        )
        # Done to done and not-done to not-done rows change nothing: leave them unread, so
        # they cost nothing against the held-rows budget. A blank side is settled below.
        .filter((into & ~out_of) | (out_of & ~into))
        .order_by("moved_at", "id")
        .values_list(
            "card_id", "moved_at", "from_column_uid", "from_column__uid", "from_column_name",
            "to_column_uid", "to_column__uid", "to_column_name",
        )
    )
    transitions: dict[int, list] = {}
    for card_id, moved_at, from_uid, from_fk, from_name, to_uid, to_fk, to_name in rows.iterator(chunk_size=2000):
        counter.count_rows(1, held=True)
        source, destination = _column_key(from_uid, from_fk, from_name), _column_key(to_uid, to_fk, to_name)
        if source is None or destination is None:
            continue
        to_done = destination in flow.done_uids
        if (source in flow.done_uids) != to_done:
            transitions.setdefault(card_id, []).append((moved_at, to_done))
    return transitions


def _done_stretches(transitions, in_done_now):
    """``[(begin, end), ...]``: when the card was in a done column; None is an open bound (#2775).

    The one reading of "done intervals of a card" the blocked metrics share.
    ``transitions`` is ``_done_transitions``' list for the card. Done to done
    moves are not in it, so they never end a stretch. Where history leaves the
    entry unrecorded, the time that cannot be placed outside done goes in the
    stretch, so it counts no blocked time:

    - an exit with no entry before it runs back to the previous exit, or to the
      start of what was read;
    - a second entry with no exit between keeps the first stretch open;
    - a card that ``in_done_now`` while the last transition left it outside done
      gets a stretch from that exit (or the start) with no end. The caller passes
      False where it has its own evidence the card was outside done.
    """
    stretches = []
    entered = None
    in_done = False
    last_exit = None
    for moved_at, to_done in transitions:
        if to_done:
            if not in_done:
                entered, in_done = moved_at, True
            continue
        stretches.append((entered if in_done else last_exit, moved_at))
        in_done, last_exit = False, moved_at
    if in_done:
        stretches.append((entered, None))
    elif in_done_now:
        stretches.append((last_exit, None))
    return stretches


def _outside_done(begin, end, stretches):
    """The parts of ``[begin, end)`` that fall in none of ``stretches``, in order (#2775)."""
    pieces = [(begin, end)]
    for low, high in stretches:
        remaining = []
        for b, e in pieces:
            if (low is not None and low >= e) or (high is not None and high <= b):
                remaining.append((b, e))
                continue
            if low is not None and low > b:
                remaining.append((b, low))
            if high is not None and high < e:
                remaining.append((high, e))
        pieces = remaining
    return pieces


def _without_external(flow, rows):
    """``rows`` (a ``CardBlock`` queryset) less External blocks when the flow asks for it (#3020).

    Null (uncategorized) and Internal blocks always stay: only a block someone
    marked External is left out, so a board nobody categorized reads the same
    with the option on or off. ``category`` is NULL on most rows, and SQL's
    ``<>`` drops NULLs, so the exclusion is spelled as "is External" negated.
    """
    if not flow.exclude_external_blocks:
        return rows
    return rows.exclude(category=BlockCategory.EXTERNAL)


def _external_only_blocked(flow, card_ids):
    """Of ``card_ids`` (blocked now), the ones blocked only by an External manual block (#3020).

    Needs attention drops its "blocked" reason for these when the flow leaves
    External blocks out. A card that a live same-board relation also blocks
    (#449) keeps the reason: that block is not categorized and is not the
    External one. Two queries, read only when the option is on and some
    candidate is blocked.
    """
    if not flow.exclude_external_blocks or not card_ids:
        return set()
    external = set(
        CardBlock.objects.filter(
            card_id__in=list(card_ids), unblocked_at__isnull=True, category=BlockCategory.EXTERNAL,
        ).values_list("card_id", flat=True)
    )
    if not external:
        return set()
    return external - _relation_blocked_ids(external)


def _block_spans(flow, flow_range):
    """``(card_id, column_id, reason, pieces)`` of each block clipped to the range; see ``_block_intervals``.

    ``pieces`` is the block's counted ``(begin, end)`` spans in order: more than
    one when the card spent part of the block in a done column (#2775). One
    block is still one row, so it is one block in every count. A block with no
    counted time is left out, as a zero-length block always was.
    """
    range_end = min(flow.now, flow_range.end)
    start = flow_range.start
    rows = (
        CardBlock.objects.filter(board=flow.board, blocked_at__lt=range_end)
        .filter(Q(unblocked_at__isnull=True) | Q(unblocked_at__gte=start))
        .exclude(card__isnull=True, unblocked_at__isnull=True)
    )
    rows = _without_external(flow, rows)
    if flow.swimlane_id is not None or flow.label_id is not None or flow.parent_id is not None:
        rows = rows.filter(card__in=_base_cards(flow.board, flow.swimlane_id, flow.label_id, flow.parent_id).order_by().values("id"))
    # Counted as held rows against the request's size limit, like every card-history read (#2428).
    counter = analytics_admission.row_counter()
    blocks = []
    for row in rows.order_by("-blocked_at", "-id").values(
        "card_id", "column_id", "reason", "blocked_at", "unblocked_at", "card__archived_at", "card__column_id",
    ).iterator(chunk_size=2000):
        counter.count_rows(1, held=True)
        blocks.append(row)
    # No block on a live card, no movements to read (a deleted card's block has none to join).
    transitions = {}
    if any(row["card_id"] is not None for row in blocks):
        # ``blocks`` is newest first, so the last one started earliest.
        transitions = _done_transitions(flow, rows.order_by().values("card_id"), counter, blocks[-1]["blocked_at"])
    done_column_ids = {c.id for c in flow.columns if c.is_done}
    for row in blocks:
        end = min(row["unblocked_at"] or row["card__archived_at"] or flow.now, range_end)
        begin = max(row["blocked_at"], start)
        if end <= begin:
            continue
        # A card in done now with no recorded entry: the unplaced time counts nothing,
        # except on a closed block set outside done, whose own column says where the
        # card was, so missing history does not erase it (#2775).
        stretches = _done_stretches(
            transitions.get(row["card_id"], ()),
            row["card__column_id"] in done_column_ids
            and (row["unblocked_at"] is None or row["column_id"] in done_column_ids),
        )
        pieces = _outside_done(begin, end, stretches)
        if pieces:
            yield row["card_id"], row["column_id"], row["reason"], pieces


def _reason_key(reason):
    """Reasons cluster case- and whitespace-insensitively: one cause typed twice is one reason."""
    return " ".join(reason.split()).casefold()


@_section
def blocked_time(flow, flow_range):
    """Blocked time per column name and the most common reasons, for ``/analytics/`` (#1149).

    Time is attributed to the column the card was in when it was blocked
    (``CardBlock.column``), by identity and never by name: a column deleted and
    recreated under the same name is a different column (ADR "Current column"). A
    block in a column that no longer exists has no per-column line, but it counts
    toward ``total`` and ``top_reasons``.

    Column names are unique on a board (``unique_together``), so keying by name
    merges no two live columns. Each per-column ``days`` is rounded on its own,
    so they need not add up to ``total.days``; ``seconds_per_column`` sums
    exactly (#2297). Reasons rank by block count here; ``blocked_summary``
    (``metrics/blocked``, and MCP) ranks by time.

    Rows are summed in Python rather than in SQL because of the reason clustering.
    The row count is the blocks overlapping the range on one board, which stays
    small next to the movement rows the same request already loaded.
    """
    col_id_to_name = {c.id: c.name for c in flow.columns}
    seconds_per_column = {c.name: 0.0 for c in flow.columns}
    blocks_per_column = {c.name: 0 for c in flow.columns}
    reasons: dict[str, dict] = {}
    total_seconds = 0.0
    total_blocks = 0
    for _card_id, column_id, reason, seconds in _block_intervals(flow, flow_range):
        total_seconds += seconds
        total_blocks += 1
        name = col_id_to_name.get(column_id)
        if name is not None:
            seconds_per_column[name] += seconds
            blocks_per_column[name] += 1
        bucket = reasons.setdefault(_reason_key(reason), {"reason": reason.strip(), "count": 0, "seconds": 0.0})
        bucket["count"] += 1
        bucket["seconds"] += seconds
    top = sorted(reasons.values(), key=lambda r: (-r["count"], -r["seconds"], r["reason"]))
    return {
        # Every block in the range, including those in deleted columns, which no
        # per-column line holds and which top_reasons may have capped away.
        "total": {
            "days": round(total_seconds / SECONDS_PER_DAY, 1),
            "seconds": int(total_seconds),
            "blocks": total_blocks,
        },
        "days_per_column": {k: round(v / SECONDS_PER_DAY, 1) for k, v in seconds_per_column.items()},
        "seconds_per_column": {k: int(v) for k, v in seconds_per_column.items()},
        "blocks_per_column": blocks_per_column,
        "top_reasons": [
            {
                "reason": r["reason"], "count": r["count"],
                "total_days": round(r["seconds"] / SECONDS_PER_DAY, 1), "total_seconds": int(r["seconds"]),
            }
            for r in top[:TOP_BLOCK_REASONS]
        ],
        # Additive (#2788): how many distinct reasons there were before the
        # cut, as ``blocked_summary``'s ``reason_count``.
        "reason_count": len(reasons),
    }


def load_live_wip(board, *, swimlane_id=None, label_id=None, parent_id=None, now=None):
    """Only the cards ``blocked_summary`` reads: not archived and not in a done column.

    ``_block_intervals`` never reads ``flow.cards``, and ``blocked_now`` counts
    only these cards, so loading the rest could not change the answer.
    """
    return load_board_flow(
        board, swimlane_id=swimlane_id, label_id=label_id, parent_id=parent_id, now=now,
        cards_matching=Q(archived_at__isnull=True) & ~Q(column__is_done=True),
    )


def _live_wip(flow):
    return [card for card in flow.cards if card.archived_at is None and card.column_uid not in flow.done_uids]


@_section
def blocked_summary(flow, flow_range):
    """Blocked time for the Analytics redesign: by column uid and by reason, unrounded (#2260).

    The same intervals as ``blocked_time``, keyed by ``column_uid`` rather than
    name, with reasons ranked by time rather than count: the redesign asks "why
    do cards get blocked", and a reason that holds cards longest answers it.
    """
    per_column = {c.id: [0.0, 0] for c in flow.columns}
    reasons: dict[str, dict] = {}
    total_seconds = 0.0
    total_blocks = 0
    for _card_id, column_id, reason, seconds in _block_intervals(flow, flow_range):
        total_seconds += seconds
        total_blocks += 1
        if column_id in per_column:
            per_column[column_id][0] += seconds
            per_column[column_id][1] += 1
        bucket = reasons.setdefault(_reason_key(reason), {"reason": reason.strip(), "seconds": 0.0, "blocks": 0})
        bucket["seconds"] += seconds
        bucket["blocks"] += 1
    ranked = sorted(reasons.values(), key=lambda r: (-r["seconds"], -r["blocks"], r["reason"]))
    return {
        "definition": DEFINITIONS["blocked_time"],
        "total": {"days": total_seconds / SECONDS_PER_DAY, "blocks": total_blocks},
        "blocked_now": len(blocked_card_ids(flow, _live_wip(flow))),
        "columns": [
            {
                "column_uid": c.uid,
                "column_name": c.name,
                "days": per_column[c.id][0] / SECONDS_PER_DAY,
                "blocks": per_column[c.id][1],
            }
            for c in flow.columns
        ],
        "reasons": [
            {"reason": r["reason"], "days": r["seconds"] / SECONDS_PER_DAY, "blocks": r["blocks"]}
            for r in ranked[:TOP_BLOCK_REASONS]
        ],
        "reason_count": len(reasons),
    }


def _blocked_seconds_in_progress(flow, in_progress, intervals=None):
    """Blocked seconds per card, from its age start to now (#1149, ADR "Blocked time").

    Reported beside age, never subtracted from it. One query, indexed by board.

    No time in a done column can fall in this window (#2775): a card in progress
    has complete history and is not in done now, so its last done stretch ended
    at its latest reopen, and age starts at or after that reopen. A block left
    on from before the reopen therefore counts from the reopen. ``intervals``
    is ``_block_intervals_in_progress``'s result when the caller already holds it.
    """
    if intervals is None:
        intervals = _block_intervals_in_progress(flow, in_progress)
    return {card_id: sum((e - b).total_seconds() for b, e in spans) for card_id, spans in intervals.items()}


def _block_intervals_in_progress(flow, in_progress):
    """``{card id: [(begin, end)]}``: each block clipped to the card's age window (#2765).

    The one query ``_blocked_seconds_in_progress`` sums; the drawer's
    per-sub-column blocked time reads the same intervals. Read once per flow
    (#3019): WIP age and Needs attention ask for the same cards in progress, so
    the overview's second section reads no rows and charges none against the
    request's size limit. A card's window depends only on the card, so a
    later call reads only the cards no earlier call asked for.
    """
    if not in_progress:
        return {}
    asked, known = flow.memo.get("age_block_intervals", (frozenset(), {}))
    unread = [card for card in in_progress if card.id not in asked]
    if unread:
        known = {**known, **_read_block_intervals_in_progress(flow, unread)}
        asked = asked | {card.id for card in unread}
        flow.memo["age_block_intervals"] = (asked, known)
    return {card.id: known[card.id] for card in in_progress if card.id in known}


def _read_block_intervals_in_progress(flow, in_progress):
    """The query behind ``_block_intervals_in_progress``, for cards it has not read yet."""
    starts = {card.id: aging_start(card) for card in in_progress}
    oldest = min(starts.values())
    intervals: dict[int, list] = {}
    rows = (
        _without_external(flow, CardBlock.objects.filter(board=flow.board, card_id__in=starts, blocked_at__lte=flow.now))
        .filter(Q(unblocked_at__isnull=True) | Q(unblocked_at__gte=oldest))
        .values_list("card_id", "blocked_at", "unblocked_at")
    )
    # Counted as held rows against the request's size limit (#2428).
    counter = analytics_admission.row_counter()
    for card_id, blocked_at, unblocked_at in rows.iterator(chunk_size=2000):
        counter.count_rows(1, held=True)
        begin = max(blocked_at, starts[card_id])
        end = min(unblocked_at or flow.now, flow.now)
        if end > begin:
            intervals.setdefault(card_id, []).append((begin, end))
    return intervals


@_section
def age(flow, flow_range):
    """WIP age of cards in progress, with the cycle-time percentiles for the aging zones.

    Age is a snapshot and takes no range. The range only moves
    ``cycle_time_percentiles``: the zones are cycle times completed in the range.
    """
    position = {c.uid: c.position for c in flow.columns}
    in_progress = []
    excluded = 0
    # The live WIP per column (#2287): every card not archived in the column,
    # the count the board's column header holds against its WIP limit. The
    # samples leave out cards that have not started and cards with broken
    # history, so they cannot be that count.
    wip_counts: dict[str, int] = {}
    for card in flow.cards:
        if card.archived_at is not None or card.column_uid in flow.done_uids:
            continue
        wip_counts[card.column_uid] = wip_counts.get(card.column_uid, 0) + 1
        if not card.complete_history:
            excluded += 1
        elif aging_start(card) is not None:
            # A planned child stays in ``wip_count`` but has no age (#2755).
            in_progress.append(card)
    block_intervals = _block_intervals_in_progress(flow, in_progress)
    blocked_seconds = _blocked_seconds_in_progress(flow, in_progress, block_intervals)
    blocked = blocked_card_ids(flow, in_progress)
    recorded = _recorded_sub_columns(in_progress)
    samples = [
        {
            "card_uid": card.uid,
            "column_uid": card.column_uid,
            "value_days": _days_between(aging_start(card), flow.now),
            "start": _iso(aging_start(card)),
            "dwell_by_column": _dwell_by_column(
                flow, card, since=aging_start(card), blocks=block_intervals.get(card.id, ()), recorded=recorded,
            ),
            # Additive to the ADR's sample for the drawer's blocked time and
            # the chart's square mark.
            "is_blocked": card.id in blocked,
            "blocked_days": blocked_seconds.get(card.id, 0.0) / SECONDS_PER_DAY,
        }
        for card in in_progress
    ]
    samples.sort(key=lambda s: (position.get(s["column_uid"], 0), -s["value_days"]))
    return {
        "definition": definition("age", flow),
        "sample_size": len(samples),
        "excluded_incomplete_history": excluded,
        "cycle_time_percentiles": cycle_time(flow, flow_range)["percentiles"],
        # Additive to the ADR's shape: the chart's x-axis, so an empty column
        # keeps its place and the client needs no second source of order.
        "columns": [
            {"column_uid": c.uid, "column_name": c.name, "wip_count": wip_counts.get(c.uid, 0)}
            for c in _column_entries(flow)
        ],
        "samples": samples,
    }


ATTENTION_REASONS = ("blocked", "past_p85", "stalled")


def _attention_block_reason(card, reasons):
    """The manual block's text for an item marked ``blocked``, or None (#2281).

    Only a manual block carries text: a card blocked only by a relation (#449)
    has none, and neither does one whose ``blocked_at`` is clear (a stale
    reason left on the row is not a block). An empty or whitespace-only reason
    is None, never "", so a client has one "no reason" case to handle.
    """
    if "blocked" not in reasons or card.blocked_at is None or card.waiting:
        # Waiting (#1842): it is listed for its relation, not for this reason.
        return None
    return card.blocked_reason.strip() or None


def stall_clock_start(card, unmoved_since):
    """When the "stalled" clock of ``card`` starts, or None when it never runs (#2554).

    The one planned-child rule for every stalled judgment (Needs attention and the
    heatmap's ``stalled_cards``), so they cannot drift apart: a planned child is
    never stalled, and a released one counts from the later of its last move and
    ``planned_released_at``, the rule ``_annotate_is_stale`` applies (Rule 10). A card
    waiting until a date not reached yet (#1842) is never stalled either.
    ``unmoved_since`` is the card's last move, or ``created_at`` with none.
    """
    if card.planned_active or card.waiting:
        return None
    released = card.planned_released_at
    if released is not None and (unmoved_since is None or released > unmoved_since):
        return released
    return unmoved_since


def column_age_start(card):
    """The stale age start of a loaded ``CardFlow`` (#2913 AC-3), or None.

    The open visit's start when it is measured (the flow service's twin of
    ``_column_entered_at``: a visit open in a column that does not match the
    card's, or with broken continuity, is not measured, and the annotation is
    NULL there too), else the last move, else ``created_at``; then the planned
    rule of :func:`stall_clock_start`. One definition with
    ``staleness.stale_age_start``, which the API's ``is_stale`` uses.
    """
    return stall_clock_start(card, column_age_start_unplanned(card))


def column_age_start_unplanned(card):
    """:func:`column_age_start` without the planned rule: the plain time in the column."""
    visit = card.open_visit
    entered = visit.start if visit is not None and visit.measured else None
    return entered or card.last_moved_at or card.created_at


def column_thresholds(board, columns):
    """``column uid -> days or None`` from each column's effective threshold (#2913).

    ``None`` for a done or never-stale column. Sets ``column.board`` so no
    column reads the board again.
    """
    from .staleness import effective_stale_threshold

    out = {}
    for column in columns:
        column.board = board
        out[column.uid] = effective_stale_threshold(column)
    return out


@_section
def needs_attention(flow, flow_range, *, stalled_days, thresholds=None):
    """Live cards outside done that are blocked, past the cycle-time p85, or stalled (#2260).

    The base is every card not archived and not in a done column, the old
    stalled-cards table's base, not only cards in progress: a backlog card that
    has sat for weeks is stalled whether or not it has started. ``past_p85``
    needs an age, so it applies only to cards in progress (ADR "Age"), and only
    when p85 exists under the sample-size rule. Both comparisons are strict.
    One pass over the cards, so each card is listed once with all its reasons.
    The range moves only the p85, as on wip-age.

    "stalled" (#2913 AC-4 h) is decided on each item's ``column_age_days``
    (time since it entered its column, :func:`column_age_start`) against its
    column's ``stale_threshold_days`` from ``thresholds`` (column uid -> days
    or None for never). ``stalled_days`` is echoed as ``stalled_threshold_days``
    (the board value), and ``unmoved_days`` still counts from the last move.
    A waiting card (#1842) is left out whatever its reasons, unless an active
    ``blocks`` relation blocks it; ``waiting_excluded`` counts the ones left out,
    so the list never hides work silently.
    Without ``thresholds`` every column uses ``stalled_days``: a caller serving
    a board passes :func:`column_thresholds`, as ``_attention_payload`` does.
    """
    if thresholds is None:
        thresholds = {c.uid: stalled_days for c in flow.columns}
    ct_percentiles = cycle_time(flow, flow_range)["percentiles"]
    p85 = ct_percentiles["p85"]
    candidates = _live_wip(flow)
    blocked = blocked_card_ids(flow, candidates)
    # #3020: an External block alone no longer lists a card as "blocked";
    # "past_p85" and "stalled" still apply to it.
    blocked = blocked - _external_only_blocked(flow, blocked)
    waiting = {card.id for card in candidates if card.waiting}
    excluded = waiting - _relation_blocked_ids(waiting)
    entries = []
    for card in candidates:
        if card.id in excluded:
            continue
        # A planned child has no age, so it is never past p85 (#2755); see ``aging_start``.
        start = aging_start(card) if card.is_in_progress(flow.done_uids) else None
        age_days = _days_between(start, flow.now) if start is not None else None
        # A card with no live movement row (imported or legacy data) has "not moved" since it was created;
        # without this fallback it could never be stalled (#2291). ``created_at`` is the import time unless
        # the importer set it, and Card has no separate import timestamp.
        unmoved_since = card.last_moved_at if card.last_moved_at is not None else card.created_at
        clock_start = stall_clock_start(card, unmoved_since)
        # A planned child has no running clock; it is still listed (if blocked) with its plain unmoved days.
        unmoved_days = _days_between(clock_start if clock_start is not None else unmoved_since, flow.now)
        column_start = column_age_start(card)
        # The planned child's column age is likewise its plain time in the column.
        column_age_days = _days_between(
            column_start if column_start is not None else column_age_start_unplanned(card), flow.now,
        )
        threshold = thresholds.get(card.column_uid)
        reasons = []
        if card.id in blocked:
            reasons.append("blocked")
        if age_days is not None and p85 is not None and age_days > p85:
            reasons.append("past_p85")
        if (
            column_start is not None and threshold is not None
            and column_age_days is not None and column_age_days > threshold
        ):
            reasons.append("stalled")
        if reasons:
            entries.append((card, start, age_days, unmoved_days, reasons, column_age_days, threshold))
    # Blocked days beside age (#3019): the WIP age samples' rule and query, so a
    # card reads the same figure on both. Only for a card with an age; reported
    # beside it, never subtracted, and no reason or percentile reads it.
    blocked_seconds = _blocked_seconds_in_progress(flow, [e[0] for e in entries if e[1] is not None])
    entries = [(card, age_days, unmoved_days, reasons, col_age, threshold) for card, _start, age_days, unmoved_days, reasons, col_age, threshold in entries]
    entries.sort(key=lambda e: (e[1] is None, -(e[1] or 0.0), e[2] is None, -(e[2] or 0.0), e[0].id))
    return {
        "definition": DEFINITIONS["needs_attention"],
        "stalled_threshold_days": stalled_days,
        # Additive (#1842): waiting cards left out of ``items``.
        "waiting_excluded": len(excluded),
        "cycle_time_percentiles": ct_percentiles,
        "items": [
            {
                "card_uid": card.uid,
                "column_uid": card.column_uid,
                "swimlane_id": card.swimlane_id,
                "age_days": age_days,
                # Additive (#3019): null exactly when ``age_days`` is.
                "blocked_days": (
                    blocked_seconds.get(card.id, 0.0) / SECONDS_PER_DAY if age_days is not None else None
                ),
                "unmoved_days": unmoved_days,
                # Additive (#2913 AC-4 h): what "stalled" is decided on.
                "column_age_days": column_age_days,
                "stale_threshold_days": threshold,
                "reasons": reasons,
                "block_reason": _attention_block_reason(card, reasons),
            }
            for card, age_days, unmoved_days, reasons, column_age_days, threshold in entries
        ],
    }


# ── Counts ─────────────────────────────────────────────────────────────────


@_section
def wip(flow):
    """Cards per current not-done column, from ``Card.column``, whatever their history."""
    per_column: dict[str, list] = {c.uid: [] for c in _column_entries(flow)}
    for card in flow.cards:
        if card.archived_at is None and card.column_uid in per_column:
            per_column[card.column_uid].append(card.uid)
    return {
        "definition": DEFINITIONS["wip"],
        "columns": [
            {
                "column_uid": c.uid,
                "column_name": c.name,
                "count": len(per_column[c.uid]),
                "card_uids": per_column[c.uid],
            }
            for c in _column_entries(flow)
        ],
    }


def _periods(flow_range, period):
    """The whole periods in the range: ``[(first_day, last_day)]``, ascending."""
    if period == "day":
        return [(day, day) for day in flow_range.days]
    first = flow_range.first_day
    monday = first + datetime.timedelta(days=(7 - first.weekday()) % 7)
    weeks = []
    while monday + datetime.timedelta(days=6) <= flow_range.last_day:
        weeks.append((monday, monday + datetime.timedelta(days=6)))
        monday += datetime.timedelta(days=7)
    return weeks


@_section
def throughput(flow, flow_range, period="week"):
    """Completions per whole day or ISO week, in the range's zone (UTC by default). Zero periods count toward the median.

    ``total`` sums the whole periods, so a partial week at either end of the
    range is in neither. ``completed_in_range`` (#2288) counts the first
    completions in ``[start, end)`` instead, the window the cycle-time sample
    uses, so the Analytics Done box and its "in N days" caption agree.
    """
    periods = _periods(flow_range, period)
    index_of_day = {}
    for index, (first, last) in enumerate(periods):
        for offset in range((last - first).days + 1):
            index_of_day[first + datetime.timedelta(days=offset)] = index
    buckets: list[list] = [[] for _ in periods]
    # Starts are counted by cycle start, the same anchor cycle time uses: a
    # reopen is not a start, and a card with no creation movement never starts.
    started = [0] * len(periods)
    for card in flow.cards:
        if card.cycle_start is not None:
            index = index_of_day.get(flow_range.local_date(card.cycle_start))
            if index is not None:
                started[index] += 1
    completed = sorted(
        (card for card in flow.cards if card.completion_at is not None),
        key=lambda card: card.completion_at,
    )
    for card in completed:
        index = index_of_day.get(flow_range.local_date(card.completion_at))
        if index is not None:
            buckets[index].append(card.uid)
    samples = [
        {"start": first.isoformat(), "count": len(uids), "card_uids": uids, "started": begun}
        for (first, _), uids, begun in zip(periods, buckets, started)
    ]
    counts = sorted(len(uids) for uids in buckets)
    return {
        "definition": DEFINITIONS["throughput"],
        "period": period,
        "total": sum(counts),
        "completed_in_range": sum(1 for card in completed if flow_range.contains(card.completion_at)),
        "median": percentile(counts, 50),
        "samples": samples,
    }


class DailyFinishes(NamedTuple):
    """Cards finished per whole day, oldest first, and the days covered (None when there are none)."""

    first_day: datetime.date | None
    last_day: datetime.date | None
    counts: list


def _history_first_day(flow, flow_range):
    """The first bucketed day the scope had cards to finish, or None when it never had any (#1100).

    A board or swimlane younger than the window did not finish zero cards on
    the days before it existed. Those zeros would pull every forecast later,
    and its first day often holds the whole setup, so the history starts on the
    day after the earliest card.

    WHY the ``exists()``: ``load_range_flow`` leaves out archived cards that
    did nothing in the range, so the earliest *loaded* card can be younger than
    the scope, and real quiet days would be trimmed away. With no card created
    before the window, every card of the scope is loaded. A loaded card that is
    already older settles it without the query, which is the usual case.
    """
    first_day = flow_range.first_day
    window_start = flow_range.midnight(first_day)
    # An imported card's history can be older than its row, so its own dates count too.
    moments = [
        moment for card in flow.cards for moment in (card.lead_start, card.completion_at, card.created_at) if moment
    ]
    earliest = min(moments, default=None)
    if earliest is not None and earliest < window_start:
        return first_day
    scope = _base_cards(flow.board, flow.swimlane_id, flow.label_id, flow.parent_id)
    if scope.filter(created_at__lt=window_start).exists():
        return first_day
    if earliest is None:
        return None
    return flow_range.local_date(earliest) + datetime.timedelta(days=1)


@_section
def daily_finishes(flow, flow_range):
    """The forecast's sample: ``throughput`` by day, without the days before the scope had history (#1100).

    Built from ``throughput`` itself, so the forecast and the Throughput chart
    cannot count a card differently. Today is never in it (see ``FlowRange``).
    """
    samples = throughput(flow, flow_range, "day")["samples"]
    first_day = _history_first_day(flow, flow_range) if samples else None
    if first_day is None or first_day > flow_range.last_day:
        return DailyFinishes(None, None, [])
    skipped = (first_day - flow_range.first_day).days
    return DailyFinishes(first_day, flow_range.last_day, [sample["count"] for sample in samples[skipped:]])


def _band(flow, placement):
    """The cumulative-flow band of a placement: a current column's uid, or the deleted band."""
    return placement if isinstance(placement, str) and placement in flow.current_uids else NULL_BAND_KEY


def _cfd_columns(flow):
    return [
        *({"column_uid": c.uid, "column_name": c.name, "is_done": c.is_done} for c in flow.columns),
        {"column_uid": None, "column_name": None, "is_done": False},
    ]


def _bottleneck(flow, first_counts, last_counts):
    """The current not-done column that grew most across the window; earlier position wins a tie.

    The board's first not-done column is the intake: new work arriving there is
    not a queue that is failing to drain, so it never counts (#2290). A board
    with one not-done column therefore has no bottleneck.
    """
    best, best_growth = None, 0
    for column in _column_entries(flow)[1:]:
        growth = last_counts[column.uid] - first_counts[column.uid]
        if growth > best_growth:
            best, best_growth = column.uid, growth
    return best


@_section
def cumulative_flow(flow, flow_range):
    """Cards per column at the end of each whole day (in the range's zone), plus the bottleneck.

    Each card contributes one ``+1``/``-1`` pair per placement to a difference
    array, and one pass turns those into daily counts. So the cost grows with
    movements plus days × columns, never with days × cards (no per-day loop).

    Each column also carries its flow across the window (#2260): ``entered`` and
    ``left`` count band changes dated after the first day and up to the last, so
    ``end_count - start_count == entered - left`` holds exactly for every band,
    and the bottleneck, which reads the same first and last day, is unchanged.
    Archiving outside done leaves a band; archiving in done does not.

    ``completed`` and ``completed_per_week`` (#2307) are the done band's rate.
    Summing the done columns' ``entered`` counts a card that moves Done A to
    Done B twice, and a reopened card each time it finishes again. They count
    first completions instead (``completion_at``, the throughput definition:
    a card's first entry into a done column), in the same window as
    ``entered``, so the rate sits on the row's scale and matches throughput.
    """
    days = flow_range.days
    index = {day: i for i, day in enumerate(days)}
    bands = [c.uid for c in flow.columns] + [NULL_BAND_KEY]
    deltas = {band: [0] * (len(days) + 1) for band in bands}
    entered = dict.fromkeys(bands, 0)
    left = dict.fromkeys(bands, 0)

    def to_index(day):
        if day <= flow_range.first_day:
            return 0
        return index.get(day, len(days))

    # Cards a range load skipped (#2425): every placement before the first
    # day, so each sits in its last band from the first day to the last.
    for placement, count in flow.settled_placements.items():
        if days:
            deltas[_band(flow, placement)][0] += count
            deltas[_band(flow, placement)][len(days)] -= count

    for card in flow.cards:
        stops = card.placements
        prev_band = None
        for i, (moment, placement) in enumerate(stops):
            band = None if placement is _OFF_DIAGRAM else _band(flow, placement)
            if band != prev_band:
                if days and flow_range.first_day < flow_range.local_date(moment) <= flow_range.last_day:
                    if prev_band is not None:
                        left[prev_band] += 1
                    if band is not None:
                        entered[band] += 1
                prev_band = band
            if band is None:
                continue
            start = to_index(flow_range.local_date(moment))
            end = to_index(flow_range.local_date(stops[i + 1][0])) if i + 1 < len(stops) else len(days)
            if start < end:
                deltas[band][start] += 1
                deltas[band][end] -= 1

    running = dict.fromkeys(bands, 0)
    rows = []
    for i, day in enumerate(days):
        counts = {}
        for band in bands:
            running[band] += deltas[band][i]
            counts[band] = running[band]
        rows.append({"date": day.isoformat(), "counts": counts})
    # The window holds len(days) - 1 whole days of change (it opens at the end of the first).
    span = len(days) - 1
    columns = _cfd_columns(flow)
    for column in columns:
        band = column["column_uid"] if column["column_uid"] is not None else NULL_BAND_KEY
        column.update({
            "start_count": rows[0]["counts"][band] if rows else None,
            "end_count": rows[-1]["counts"][band] if rows else None,
            "entered": entered[band],
            "left": left[band],
            "entered_per_week": entered[band] * 7 / span if span >= 1 else None,
            "left_per_week": left[band] * 7 / span if span >= 1 else None,
        })
    completed = sum(
        1 for card in flow.cards
        if days and card.completion_at is not None
        and flow_range.first_day < flow_range.local_date(card.completion_at) <= flow_range.last_day
    )
    return {
        "definition": DEFINITIONS["cumulative_flow"],
        "columns": columns,
        "completed": completed,
        "completed_per_week": completed * 7 / span if span >= 1 else None,
        "days": rows,
        "bottleneck_column_uid": (
            _bottleneck(flow, rows[0]["counts"], rows[-1]["counts"]) if rows else None
        ),
    }


@_section
def cumulative_flow_cards(flow, day, *, zone):
    """The cards behind one cumulative-flow day: the same placement rule, read at its end.

    ``day`` is a date in ``zone``, the board's (``zone_of``, #2051).
    """
    per_band: dict[str, list] = {c.uid: [] for c in flow.columns}
    per_band[NULL_BAND_KEY] = []
    for card in flow.cards:
        at_day_end = None
        for moment, placement in card.placements:
            if _local_date(moment, zone) <= day:
                at_day_end = placement
        if at_day_end is not None and at_day_end is not _OFF_DIAGRAM:
            per_band[_band(flow, at_day_end)].append(card.uid)
    return {
        "definition": DEFINITIONS["cumulative_flow"],
        "date": day.isoformat(),
        "columns": [
            *({"column_uid": c.uid, "card_uids": per_band[c.uid]} for c in flow.columns),
            {"column_uid": None, "card_uids": per_band[NULL_BAND_KEY]},
        ],
    }


# ── Roll-ups for the Summary and Analytics views ───────────────────────────


@_section
def swimlane_completion_rollup(flow):
    """``{swimlane_id: {velocity_7d, velocity_30d, avg_cycle_days}}`` for ``summary``.

    Velocities count cards by first completion, archived or not, so a card that
    bounces or moves Done → Released counts once. ``avg_cycle_days`` stays a
    mean because its documented name says average; 1.x clients read it rounded.
    """
    # Elapsed-time windows (``contains``); the zone only keeps the range whole.
    last_7 = rolling_range(7, now=flow.now, zone=zone_of(flow.board))
    last_30 = rolling_range(30, now=flow.now, zone=zone_of(flow.board))
    rollup: dict[int, dict] = {}
    cycles: dict[int, list] = {}
    for card in flow.cards:
        if card.completion_at is None:
            continue
        row = rollup.setdefault(card.swimlane_id, {"velocity_7d": 0, "velocity_30d": 0, "avg_cycle_days": None})
        if last_7.contains(card.completion_at):
            row["velocity_7d"] += 1
        if last_30.contains(card.completion_at):
            row["velocity_30d"] += 1
            if card.complete_history and card.cycle_start is not None:
                cycles.setdefault(card.swimlane_id, []).append(_days_between(card.cycle_start, card.completion_at))
    for swimlane_id, values in cycles.items():
        rollup[swimlane_id]["avg_cycle_days"] = round(sum(values) / len(values), 1)
    return rollup


def _dwell_by_swimlane(flow, visits):
    """``{swimlane_id: {column_uid: [days]}}`` for measured visits in current columns."""
    grouped: dict[int, dict[str, list]] = {}
    for card, visit in visits:
        value = visit.value_days(flow.now)
        if value is None or not visit.measured or flow.column_ref(visit.key) is None:
            continue
        grouped.setdefault(card.swimlane_id, {}).setdefault(visit.key, []).append(value)
    return grouped


def _split_by_swimlane(flow, visits):
    """``({swimlane_id: {column_uid: [wait days]}}, {...: [work days]})`` for measured visits to gated stages.

    One pass for both (#2750): work is the visit's value less its wait, over the
    same visits with a gate record as the wait (#2360), so the two means pair up.
    A board with no sub-columns returns at once: only gated stages carry a wait.
    """
    waits: dict[int, dict[str, list]] = {}
    works: dict[int, dict[str, list]] = {}
    if not flow.gate_last:
        return waits, works
    for card, visit in visits:
        if visit.key not in flow.gate_last or not visit.measured:
            continue
        value = visit.value_days(flow.now)
        wait = visit.wait_days()
        if value is None or wait is None or flow.column_ref(visit.key) is None:
            continue
        wait = min(wait, value)
        waits.setdefault(card.swimlane_id, {}).setdefault(visit.key, []).append(wait)
        works.setdefault(card.swimlane_id, {}).setdefault(visit.key, []).append(value - wait)
    return waits, works


def _completed_visits(flow, flow_range):
    return (
        (card, visit)
        for card, visit in _dwell_visits(flow)
        if not visit.is_open and flow_range.contains(visit.end)
    )


@_section
def completed_split_by_swimlane(flow, flow_range):
    """Wait and work time of the heatmap's In period cells, over visits with a gate record (#2360, #2752, #2750)."""
    return _split_by_swimlane(flow, _completed_visits(flow, flow_range))


@_section
def current_split_by_swimlane(flow):
    """Wait and work time of the heatmap's Age cells, over visits with a gate record (#2360, #2752, #2750)."""
    return _split_by_swimlane(flow, ((card, visit) for card, visit in _dwell_visits(flow) if visit.is_open))


@_section
def completed_dwell_by_swimlane(flow, flow_range):
    """Completed dwell grouped for the heatmap's In period mode."""
    return _dwell_by_swimlane(
        flow,
        (
            (card, visit)
            for card, visit in _dwell_visits(flow)
            if not visit.is_open and flow_range.contains(visit.end)
        ),
    )


@_section
def current_dwell_by_swimlane(flow):
    """Current dwell grouped for the heatmap's Age mode."""
    return _dwell_by_swimlane(flow, ((card, visit) for card, visit in _dwell_visits(flow) if visit.is_open))


# ── Swimlane comparison (#2266, analytics redesign "Swimlanes tab") ─────────

# Spec "Decisions": slower and faster need a 20% difference AND 10 finished
# cards. Constants, not settings, so the API, the docs and the page agree.
SWIMLANE_STATUS_THRESHOLD_PCT = 20
SWIMLANE_STATUS_MIN_FINISHED = 10
# Rolling-median points returned per swimlane (the page draws eight bars).
SWIMLANE_TREND_POINTS = 8


def _compare_to(value, reference):
    """``"slower"``, ``"faster"`` or ``"steady"``: ``value`` against ``reference`` by the 20% rule.

    Strictly more than the threshold either way, so exactly 20% is steady. Done
    in integer-scaled form (``value * 100`` against ``reference * 120``) so the
    boundary is not at the mercy of ``1.2`` having no exact binary form.
    """
    if value * 100 > reference * (100 + SWIMLANE_STATUS_THRESHOLD_PCT):
        return "slower"
    if value * 100 < reference * (100 - SWIMLANE_STATUS_THRESHOLD_PCT):
        return "faster"
    return "steady"


def swimlane_status(median, finished, board_median):
    """A swimlane's status against the board: ``slower``, ``in_line``, ``faster`` or None.

    WHY 20% and 10 cards (spec "Decisions", settled 2026-11-14): a median of a
    handful of cards moves a lot on one card, so a verdict on fewer than 10
    would flag lanes for noise, and a smaller gap than 20% is within the
    ordinary week-to-week wobble of a healthy team. Below either bar the lane
    shows its numbers and no verdict. Both are named constants, never settings.
    """
    if median is None or board_median is None or finished < SWIMLANE_STATUS_MIN_FINISHED:
        return None
    verdict = _compare_to(median, board_median)
    return "in_line" if verdict == "steady" else verdict


def swimlane_trend(points, finished):
    """The first-to-last rolling-median trend of one swimlane, or None.

    Same 20% rule as the status, applied to the first and last rolling medians
    inside the selected period only (the cross-period comparison is Enterprise).
    No 10-card floor of its own: the trend is two numbers the page prints beside
    the word, and each end point already needs the 5-card percentile floor of
    its own window. Those two end windows are separate, so in practice a lane
    needs about 10 finished cards before both are filled; 9 almost always gives
    None, because the first and last windows together cover the period without
    overlapping (they share only the mid-period instant). None when the
    swimlane has fewer than 5 finished cards, or when
    either end point is withheld.
    """
    if finished < MIN_PERCENTILE_SAMPLE_SIZE:
        return None
    first, last = points[0]["median_days"], points[-1]["median_days"]
    if first is None or last is None:
        return None
    return {"direction": _compare_to(last, first), "first_days": first, "last_days": last}


def _rolling_points(samples, flow_range, now):
    """Eight rolling medians over windows half as long as the period.

    Window ``i`` ends at ``start + W + i * W / 7`` for ``W`` = half the period, so
    every window is full width and the last ends at the end of the period, or
    at now when the period ends later: a date range ending today runs to
    tomorrow's midnight, and windows reaching past now would hold no cards
    there and fall under the 5-card floor (#2297). ``samples`` are
    ``(end, value_days)``. A window with under 5 cards withholds its median,
    like every other median.
    """
    end = max(min(flow_range.end, now), flow_range.start)
    half = (end - flow_range.start) / 2
    step = half / (SWIMLANE_TREND_POINTS - 1)
    points = []
    for i in range(SWIMLANE_TREND_POINTS):
        hi = flow_range.start + half + step * i
        values = sorted(v for end, v in samples if hi - half <= end <= hi)
        points.append({"at": _iso(hi), "median_days": percentile(values, 50), "sample_size": len(values)})
    return points


def swimlane_group_values(board, definition):
    """``({swimlane_id: value}, groups)`` for "Group lanes by" one swimlane custom field.

    One query. A lane with no value, or one that is no longer a choice, has no
    group (None). ``groups`` lists the field's valid values in field order.
    """
    if definition.field_type == definition.FieldType.CHECKBOX:
        valid = ["true", "false"]
        groups = [{"key": key, "name": None} for key in valid]
    else:
        valid = []
        for choice in definition.choices_json:
            if isinstance(choice, str) and choice not in valid:
                valid.append(choice)
        groups = [{"key": key, "name": key} for key in valid]
    values = {
        lane_id: value
        for lane_id, value in SwimlaneCustomFieldValue.objects.filter(
            field_definition=definition, swimlane__board=board,
        ).values_list("swimlane_id", "value")
        if value in valid
    }
    return values, groups


def _in_progress_spans(card):
    """``(begin, end_or_None)`` for each round of work: first, and after every reopen.

    The first runs from the cycle start to the first completion. Each reopen
    starts another that runs to the next done entry; an open one ends where the
    caller says (archive or now). A card with no cycle start still gets its
    reopen rounds, as its age does (ADR "Reopened cards").
    """
    spans = []
    if card.cycle_start is not None:
        spans.append((card.cycle_start, card.completion_at))
    later = sorted(card.recompletions)
    for reopen in card.reopens:
        close = next((t for t in later if t > reopen), None)
        spans.append((reopen, close))
    return spans


def _in_progress_windows(flow, flow_range):
    """``{card_id: [(begin, end), ...]}``: when each card was in progress inside the range.

    From the cycle start to the first completion, and from every reopen to the
    next completion (an open round ends at archive, or now), clipped to the
    range. Post-reopen time counts, so blocked share covers the same in-progress
    time that age and ``in_progress`` count (#2297; "Blocked share" in
    docs/development/flow-metric-definitions.md); planned time does not (#2755). Cards with neither a measured cycle start nor a reopen have no window.
    """
    end_of_range = min(flow.now, flow_range.end)
    windows = {}
    for card in flow.cards:
        # A planned child has no in-progress time and a released one starts at
        # its release, the ``aging_start`` rule (#2755), so blocked share agrees with age.
        if not card.complete_history or card.planned_active:
            continue
        released = card.planned_released_at
        clipped = []
        for begin, end in _in_progress_spans(card):
            if released is not None and released > begin:
                begin = released
            begin = max(begin, flow_range.start)
            end = min(end or card.archived_at or flow.now, end_of_range)
            if end > begin:
                clipped.append((begin, end))
        if clipped:
            windows[card.id] = clipped
    return windows


def _union_seconds(spans):
    """Total length of possibly overlapping ``(begin, end)`` spans, counting overlap once."""
    total, current_end = 0.0, None
    for begin, end in sorted(spans):
        if current_end is not None and begin < current_end:
            begin = current_end
        if end > begin:
            total += (end - begin).total_seconds()
            current_end = end if current_end is None else max(current_end, end)
    return total


def _clip(spans, begin, end):
    """``spans`` cut to ``[begin, end)``; a None bound is open."""
    clipped = []
    for low, high in spans:
        low = max(low, begin) if begin is not None else low
        high = min(high, end) if end is not None else high
        if high > low:
            clipped.append((low, high))
    return clipped


def _lane_blocked_and_elapsed(flow, flow_range):
    """``({swimlane_id: blocked_seconds}, {swimlane_id: elapsed_seconds})`` while cards were in progress.

    Both sides use the same per-card window, so a block opened in the backlog
    or after completion adds to neither, and overlapping blocks count once.
    Each second goes to the swimlane the card was in at that second (#2334):
    a card that changed swimlane mid-work splits its time between the two.
    """
    windows = _in_progress_windows(flow, flow_range)
    spans: dict[int, list] = {}
    for card_id, _column_id, _reason, pieces in _block_spans(flow, flow_range):
        for begin, end in pieces:
            for low, high in windows.get(card_id, ()):
                b, e = max(begin, low), min(end, high)
                if e > b:
                    spans.setdefault(card_id, []).append((b, e))
    blocked: dict[int, float] = {}
    elapsed: dict[int, float] = {}
    for card in flow.cards:
        window = windows.get(card.id)
        if window is None:
            continue
        card_spans = spans.get(card.id, ())
        for begin, end, lane in card.lane_spans():
            elapsed[lane] = elapsed.get(lane, 0.0) + _union_seconds(_clip(window, begin, end))
            blocked[lane] = blocked.get(lane, 0.0) + _union_seconds(_clip(card_spans, begin, end))
    return blocked, elapsed


@_section
def split_by_swimlane(flow, flow_range):
    """``{swimlane id or None: (work days, wait days, card ids)}`` in sub-columns (#2751).

    The #2360 work/wait split of the visits to gated stages that closed in the
    range (the heatmap's In period visits, planned time left out, #2755), each
    under the swimlane the card left the column from (#2334, ``lane_before``).
    """
    totals: dict = {}
    for card, visit in _dwell_visits(flow):
        if visit.is_open or not visit.measured or not flow_range.contains(visit.end):
            continue
        wait, work = _split(visit.value_days(flow.now), visit.wait_days())
        if wait is None:
            continue
        entry = totals.setdefault(card.lane_before(visit.end), [0.0, 0.0, set()])
        entry[0] += work
        entry[1] += wait
        entry[2].add(card.id)
    return totals


def split_fields(flow, entries):
    """``split_work_days``, ``split_wait_days`` and ``split_finished`` over ``entries`` (#2751).

    All null on a board with no gated stage, where there is nothing to split,
    and also when no card loaded in the range (``gate_last`` is only computed
    from loaded cards).
    ``split_finished`` counts the cards behind the sums; under the sample-size
    floor (``MIN_PERCENTILE_SAMPLE_SIZE``) the sums are withheld as null, so a
    share is never drawn from one or two cards, the rule every percentile follows.
    """
    if not flow.gate_last:
        return {"split_work_days": None, "split_wait_days": None, "split_finished": None}
    work = sum(entry[0] for entry in entries)
    wait = sum(entry[1] for entry in entries)
    finished = len(set().union(*(entry[2] for entry in entries)))
    enough = finished >= MIN_PERCENTILE_SAMPLE_SIZE
    return {
        "split_work_days": work if enough else None,
        "split_wait_days": wait if enough else None,
        "split_finished": finished,
    }


@_section
def swimlane_comparison(flow, flow_range, swimlanes, group_definition=None):
    """Per-swimlane cycle time, trend, blocked share and status, for the Swimlanes tab (#2266).

    Every number is one pass over ``flow.cards`` and the one ``CardBlock`` query
    of ``_block_intervals``, bucketed by swimlane: no query per lane. A lane's
    cycle time is ``cycle_time``'s own samples, so its median and p85 follow the
    same definition and sample-size rule (p50 needs 5, p85 needs 7) as the board.

    ``swimlanes`` is the board's swimlane rows in display order; a lane with no
    cards still gets a row, so the page can say "0 finished". The board median
    is for the same filters (label, period) and every swimlane.

    Attribution is at event time (#2334): a finished card counts under the
    swimlane it completed in, ``in_progress`` under the one it is in now. A
    completion in a since-deleted swimlane is in the board numbers and in no row.
    Counts follow the swimlane at their instant and blocked share follows where
    the time was spent, so a card dragged into done from another swimlane is
    finished in the one it was dropped in and blocked in the one it left.

    Blocked share is the lane's blocked seconds over its in-progress seconds,
    both counted only while each card was in progress inside the range: from
    its cycle start to its first completion, and again from each reopen. A card
    with neither a cycle start nor a reopen has no window and no share.
    """
    done_uids = flow.done_uids
    samples = cycle_time(flow, flow_range)["samples"]
    lane_of = {card.uid: card.lane_at(card.completion_at) for card in flow.cards if card.completion_at is not None}
    by_lane: dict[int | None, list] = {}
    for sample in samples:
        end = datetime.datetime.fromisoformat(sample["end"])
        by_lane.setdefault(lane_of[sample["card_uid"]], []).append((end, sample["value_days"]))
    in_progress: dict[int, int] = {}
    for card in flow.cards:
        if card.is_in_progress(done_uids):
            in_progress[card.swimlane_id] = in_progress.get(card.swimlane_id, 0) + 1

    lane_blocked, lane_elapsed = _lane_blocked_and_elapsed(flow, flow_range)
    splits = split_by_swimlane(flow, flow_range)

    board_values = sorted(v for rows in by_lane.values() for _, v in rows)
    board_median = percentile(board_values, 50)
    group_values, groups = swimlane_group_values(flow.board, group_definition) if group_definition else ({}, [])

    rows = []
    for lane in swimlanes:
        lane_samples = by_lane.get(lane.id, [])
        values = sorted(v for _, v in lane_samples)
        finished = len(values)
        median = percentile(values, 50)
        points = _rolling_points(lane_samples, flow_range, flow.now)
        total = lane_elapsed.get(lane.id)
        rows.append({
            "id": lane.id,
            "name": lane.name,
            "position": lane.position,
            "group": group_values.get(lane.id),
            "finished": finished,
            "in_progress": in_progress.get(lane.id, 0),
            "median_days": median,
            "p85_days": percentile(values, 85),
            "blocked_share": round(lane_blocked[lane.id] / total, 4) if total else None,
            "rolling_median": points,
            "status": swimlane_status(median, finished, board_median),
            "trend": swimlane_trend(points, finished),
            # Additive (#2751): the lane's time in sub-columns, work vs wait.
            **split_fields(flow, [splits[lane.id]] if lane.id in splits else []),
        })
    payload = {
        "definition": definition("cycle_time", flow),
        "board": {
            "finished": len(board_values),
            "median_days": board_median,
            "p85_days": percentile(board_values, 85),
            # Additive (#2751): every swimlane's, a deleted one's included.
            **split_fields(flow, list(splits.values())),
        },
        "status_threshold_pct": SWIMLANE_STATUS_THRESHOLD_PCT,
        "status_min_finished": SWIMLANE_STATUS_MIN_FINISHED,
        "swimlanes": rows,
        "grouping": None,
    }
    if group_definition is not None:
        payload["grouping"] = {
            "field_id": group_definition.id,
            "field_name": group_definition.name,
            "field_type": group_definition.field_type,
            "groups": groups,
        }
    return payload
