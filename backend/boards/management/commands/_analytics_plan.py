"""Analytics-grade finished-card history for seeded boards (#2759).

The Analytics Swimlanes tab needs, per lane and on a 90-day window, at least
10 finished cards for a verdict (``SWIMLANE_STATUS_MIN_FINISHED``) and at
least 5 in each half of the period for a trend (``swimlane_trend`` compares
the first and last half-period rolling medians), plus ``CardBlock`` time for
a blocked share and, in gated stages, gate passes for the work/wait split.
The cards a board shows today cannot carry that much history without
crowding the board, so this module plans a separate set of cards that were
finished and archived over the last ~180 days: they are on the board's
history and in its metrics, and off its face.

This module is the one planner (#2774): ``_analytics_history`` writes its
plans as rows on every demo board, and the gallery samples are exported from
those seeded boards, so there is one history path. It is pure: no
ORM, no clock, no shared ``random`` stream. Every value comes from a
``random.Random`` seeded from the board key, lane and card number, so a
re-seed writes the same history and no other seeded value moves.

Times are float "days before the anchor" (larger is earlier), rounded to
whole hours. Every stamp is at least a day before the anchor, so an import
shifted to the import day never dates anything in the future (#1889).
"""

import random
import zlib
from dataclasses import dataclass, field

#: Finished cards per lane in the 90 days before the anchor, and in the 90 before that.
#: Lanes past the profiled ones (a 10-lane sample's last four) get the minor
#: counts: enough for a median, not a verdict, which keeps the files small.
RECENT_PER_LANE = 14
OLDER_PER_LANE = 6
MINOR_RECENT_PER_LANE = 6
MINOR_OLDER_PER_LANE = 2
#: The window the recent cards fill, and how far back the older ones reach.
RECENT_DAYS = 90
HISTORY_DAYS = 180
#: A typical lane's cycle time in days, before its profile's multiplier.
BASE_CYCLE_DAYS = 6.0

#: Lane profiles, assigned by lane position and cycled on boards with more lanes.
#: WHY skewed: an even board shows every lane "In line" and every trend
#: "Steady", which demonstrates nothing. The Swimlanes design shows a slow
#: lane, a fast one, one improving and one worsening over the period, and
#: blocked shares spread over roughly 0-30%. The multipliers are far enough
#: from 1.0 that the 20% verdict rule holds through the per-card noise.
#: (name, multiplier at the start of the recent window, at its end, blocked fraction)
LANE_PROFILES = (
    ("slow", 1.9, 1.9, 0.26),
    ("fast", 0.5, 0.5, 0.0),
    ("improving", 1.7, 0.55, 0.12),
    ("worsening", 0.55, 1.7, 0.07),
    ("steady", 1.0, 1.0, 0.18),
    ("steady", 1.05, 1.05, 0.04),
)

#: Share of a blocked-prone lane's cards that get a block.
_BLOCKED_CARD_SHARE = 0.55

BLOCK_REASONS = (
    "Waiting on a decision from the stakeholder.",
    "Blocked on a vendor reply.",
    "Needs access that has not been granted yet.",
    "Waiting on another team's change to land.",
)
BLOCK_RESOLUTIONS = (
    "Decision made; work resumed.",
    "Vendor replied with what we needed.",
    "Access granted.",
    "The dependency landed.",
)


@dataclass
class PlannedBlock:
    start: float
    end: float
    #: Index into ``PlannedCard.arrivals`` of the column the block began in.
    step: int
    reason: str
    resolution: str


@dataclass
class PlannedCard:
    lane: int
    #: 1-based number of the card within its lane, oldest first.
    seq: int
    profile: str
    #: ``(path index, days before anchor)``: the card's arrival in each column of
    #: the path, the first being its creation and the last its completion.
    arrivals: list
    archived: float
    block: PlannedBlock | None = None
    #: ``(to_index, days before anchor)`` gate passes in the gated stage.
    gates: list = field(default_factory=list)

    @property
    def done(self):
        return self.arrivals[-1][1]

    @property
    def created(self):
        return self.arrivals[0][1]


def _hours(days):
    return round(days * 24) / 24


#: On a board with a rework column, one finished card in this many was sent back.
REWORK_EVERY = 4


def _skip_step(card, step):
    """Take ``step`` out of the card's walk: the column before it keeps the time."""
    card.arrivals = [arrival for arrival in card.arrivals if arrival[0] != step]
    if card.block:
        card.block.step = max(i for i, (_, at) in enumerate(card.arrivals[:-1]) if at >= card.block.start)


def plan(key, path_len, lane_count, *, gated_step=None, gate_count=0,
         recent=RECENT_PER_LANE, older=OLDER_PER_LANE, rework_step=None):
    """Plan the finished cards for one board.

    ``path_len`` is the number of columns a card walks, from the first column
    to the done column inclusive (at least 2). ``gated_step`` is the path index
    of a stage split into sub-columns and ``gate_count`` its number of gates
    (sub-columns minus one): each card passing through it passes every gate,
    the last one well before it leaves, so the time in the last sub-column
    (#1102 "wait") is a real share of the stage. ``rework_step`` is the path
    index of a column a card enters only when it is sent back (#3529): one card
    in ``REWORK_EVERY`` walks through it and the rest skip it. It draws no random
    numbers, so a plan without it is unchanged. Returns a list of
    ``PlannedCard``, lane by lane, oldest first.
    """
    if path_len < 2:
        raise ValueError("a finished card needs at least a first and a done column")
    if rework_step is not None and (rework_step == gated_step or not 0 < rework_step < path_len - 1):
        raise ValueError("a rework column lies between the first and the done column and has no gates")
    cards = []
    for lane in range(lane_count):
        name, start_mult, end_mult, blocked = LANE_PROFILES[lane % len(LANE_PROFILES)]
        # Done times, newest last: ``older`` spread over days 91-178, then
        # ``recent`` spread over days 2-89, jittered inside even slots so both
        # half-period trend windows always fill.
        major = lane < len(LANE_PROFILES)
        n_recent = recent if major else min(recent, MINOR_RECENT_PER_LANE)
        n_older = older if major else min(older, MINOR_OLDER_PER_LANE)
        slots = [(RECENT_DAYS + 1, HISTORY_DAYS - 2, n_older), (2, RECENT_DAYS - 1, n_recent)]
        seq = 0
        for lo, hi, n in slots:
            width = (hi - lo) / n if n else 0
            for k in range(n):
                seq += 1
                rng = random.Random(zlib.crc32(f"{key}|analytics|{lane}|{seq}".encode()))
                done = hi - (k + rng.uniform(0.15, 0.85)) * width
                # The profile's multiplier moves across the recent window only,
                # so the trend reads inside the 90-day view; older cards keep
                # the starting pace.
                frac = min(1.0, max(0.0, (RECENT_DAYS - done) / RECENT_DAYS))
                mult = start_mult + (end_mult - start_mult) * frac
                cycle = max(0.5, BASE_CYCLE_DAYS * mult * rng.uniform(0.75, 1.3))
                cards.append(_plan_card(rng, lane, seq, name, done, cycle, path_len,
                                        gated_step, gate_count, blocked))
                if rework_step is not None and seq % REWORK_EVERY:
                    _skip_step(cards[-1], rework_step)
    return cards


def _plan_card(rng, lane, seq, profile, done, cycle, path_len, gated_step, gate_count, blocked):
    done = _hours(done)
    left_first = done + cycle
    created = _hours(left_first + rng.uniform(1.0, 6.0))
    # Cycle time split over the columns between the first and the done one.
    middle = path_len - 2
    arrivals = [(0, created)]
    if middle:
        weights = [rng.uniform(0.6, 1.4) for _ in range(middle)]
        total = sum(weights)
        at = left_first
        for i, w in enumerate(weights, start=1):
            arrivals.append((i, _hours(at)))
            at -= cycle * w / total
    arrivals.append((path_len - 1, done))
    # Strictly increasing in time (decreasing days) after rounding.
    for i in range(1, len(arrivals)):
        if arrivals[i][1] >= arrivals[i - 1][1]:
            arrivals[i] = (arrivals[i][0], arrivals[i - 1][1] - 1 / 24)
    archived = _hours(max(1.0, done - rng.uniform(0.5, 3.0)))
    if archived >= done:
        archived = done - 1 / 24
    card = PlannedCard(lane=lane, seq=seq, profile=profile, arrivals=arrivals, archived=archived)

    if blocked and rng.random() < _BLOCKED_CARD_SHARE:
        # Sized so the lane's blocked seconds over its in-progress seconds land
        # near the profile's fraction; kept inside the in-progress window.
        start = _hours(arrivals[1][1] - 0.1 * cycle) if len(arrivals) > 1 else done
        length = min(0.8, blocked / _BLOCKED_CARD_SHARE) * cycle
        end = _hours(max(start - length, done + 1 / 24))
        if end < start:
            step = max(i for i, (_, at) in enumerate(arrivals[:-1]) if at >= start)
            n = rng.randrange(len(BLOCK_REASONS))
            card.block = PlannedBlock(start, end, step, BLOCK_REASONS[n], BLOCK_RESOLUTIONS[n])

    if gated_step is not None and gate_count and 0 < gated_step < path_len - 1:
        enter, leave = arrivals[gated_step][1], arrivals[gated_step + 1][1]
        dwell = enter - leave
        # Work is the first share of the stage, wait (the last sub-column) the rest.
        work = dwell * rng.uniform(0.4, 0.7)
        gates = []
        for g in range(1, gate_count + 1):
            at = _hours(enter - work * g / gate_count)
            if gates and at >= gates[-1][1]:
                at = gates[-1][1] - 1 / 24
            gates.append((g, at))
        if gates[-1][1] > leave:
            card.gates = gates
    return card
