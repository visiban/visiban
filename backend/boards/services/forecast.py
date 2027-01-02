"""Throughput forecasting: replay past days at random and read off how the runs ended (#1100).

A stable extension contract. ``forecast_throughput(sample, target, window, seed)``
takes a series of finished-card counts and knows nothing about boards, dates,
the clock or the database, so a caller that has a daily series from anywhere can
use it. For 1.x the signature, the two target types and what each percentile
means are stable. ``RUNS``, the history floor and the exact values returned for
a given input may change in a minor release, with a changelog entry.

Standard library only, on purpose: ``boards/tests/test_forecast_1100.py`` fails
if this module imports Django or anything from ``boards``.
"""

import hashlib
import random
from collections.abc import Sequence
from dataclasses import dataclass

# How many futures one forecast simulates. At 5,000 the 50/85/95% results were
# the same for every seed tried on a steady series, at about 0.3 s worst case.
RUNS = 5000
# The furthest day a run is followed to, and the furthest a target may be.
HORIZON_DAYS = 365
MAX_CARDS = 10_000
PERCENTILES = (50, 85, 95)
MAX_BINS = 20

# The history floor. Below it no number is returned, only what was found. It
# counts days with a finish as well as days, so one bulk update of old cards
# cannot pass for a pace. It lives here, not in the view, so no caller skips it.
MIN_SAMPLED_DAYS = 14
MIN_FINISH_DAYS = 5
# Below this many finish days the result is returned with a caution.
STEADY_FINISH_DAYS = 20

INSUFFICIENT = "insufficient"
LIMITED = "limited"
OK = "ok"

# Part of the seed. Change it only together with the way runs are drawn.
_SEED_PREFIX = b"visiban-forecast-1:"


@dataclass(frozen=True)
class FinishCards:
    """When will the next ``cards`` cards be finished? Answers are days from now."""

    cards: int


@dataclass(frozen=True)
class WithinDays:
    """How many cards will be finished within ``days`` days? Answers are card counts."""

    days: int


@dataclass(frozen=True)
class Bin:
    """``runs`` runs ended on a value from ``start`` to ``end``, both inclusive."""

    start: int
    end: int
    runs: int


@dataclass(frozen=True)
class Forecast:
    """What the simulation found, in the target's unit (see the two target types).

    ``percentiles`` maps 50, 85 and 95 to a value, and is None below the history
    floor. For ``FinishCards``, p85 is the day by which 85% of runs had
    finished, or None when that is past ``HORIZON_DAYS``. For ``WithinDays``,
    p85 is the count that 85% of runs reached *at least*, so it is smaller than
    p50. Either way a higher percentile is the more cautious answer.
    """

    history: str
    sampled_days: int
    finished: int
    finish_days: int
    percentiles: dict[int, int | None] | None
    histogram: tuple[Bin, ...]
    runs: int
    runs_beyond_horizon: int


def question_errors(*, has_cards, by_date, today):
    """``{argument: message}`` for the "exactly one question" rule and the ``by_date`` horizon (#3547).

    One rule for REST's ``ForecastQuerySerializer`` and the MCP tool, so the
    two cannot drift. ``by_date`` is a ``date`` or None; ``today`` is the
    board-zone date of the one clock read the caller also dates the answer
    from. The key ``"non_field_errors"`` is the both/neither message.
    """
    if has_cards == (by_date is not None):
        return {"non_field_errors": "Send exactly one of cards and by_date."}
    if by_date is not None and not 1 <= (by_date - today).days <= HORIZON_DAYS:
        return {"by_date": f"Must be from tomorrow to {HORIZON_DAYS} days from today."}
    return {}


def _windowed(sample: Sequence[int], window: int) -> list[int]:
    """The ``window`` most recent days of ``sample``, checked. A shorter sample is used whole."""
    if window < 1:
        raise ValueError("window must be at least 1 day")
    recent = list(sample[-window:])
    if any(count < 0 for count in recent):
        raise ValueError("a day cannot have a negative number of finished cards")
    return recent


def seed_for(sample: Sequence[int], window: int) -> int:
    """The seed that belongs to a sample: the same history always gives the same answer.

    It must not depend on the target. With one seed per sample, run ``i`` sees
    the same days whether it is asked for 10 cards or 11, so asking for more
    cards can never give an earlier date.
    """
    recent = _windowed(sample, window)
    digest = hashlib.sha256(_SEED_PREFIX + ",".join(map(str, recent)).encode()).digest()
    return int.from_bytes(digest[:8], "big")


def _rank(p: int, n: int) -> int:
    """1-based nearest rank, ``flow_metrics.percentile_rank`` repeated (a test pins the two equal)."""
    return (p * n + 99) // 100


def _bins(values: list[int]) -> tuple[Bin, ...]:
    """At most ``MAX_BINS`` whole-number bins of one width over ascending ``values``."""
    if not values:
        return ()
    low, high = values[0], values[-1]
    width = -(-(high - low + 1) // MAX_BINS)
    counts = [0] * ((high - low) // width + 1)
    for value in values:
        counts[(value - low) // width] += 1
    return tuple(
        Bin(start=low + i * width, end=low + (i + 1) * width - 1, runs=runs) for i, runs in enumerate(counts)
    )


def _days_to_finish(sample: list[int], cards: int, rng: random.Random) -> int | None:
    """The day a run's running total reaches ``cards``, or None if a year is not enough."""
    draw, n, total = rng.random, len(sample), 0
    for day in range(1, HORIZON_DAYS + 1):
        # ``random()`` and not ``choice()``: only its sequence is guaranteed to
        # be the same on every Python version.
        total += sample[int(draw() * n)]
        if total >= cards:
            return day
    return None


def _finished_within(sample: list[int], days: int, rng: random.Random) -> int:
    draw, n = rng.random, len(sample)
    return sum(sample[int(draw() * n)] for _ in range(days))


def forecast_throughput(
    sample: Sequence[int], target: FinishCards | WithinDays, window: int, seed: int,
) -> Forecast:
    """Simulate ``target`` from daily finished-card counts, oldest first, zeros included.

    Each of ``RUNS`` runs draws whole days at random, with replacement, from the
    last ``window`` days of ``sample``. Pass ``seed_for(sample, window)`` as the
    seed unless the caller has a reason to vary it. Day 1 is the first day after
    the sample's own "today". Raises ``ValueError`` for a target out of range or
    a negative count; too little history is not an error (``history``).
    """
    recent = _windowed(sample, window)
    if isinstance(target, FinishCards):
        if not 1 <= target.cards <= MAX_CARDS:
            raise ValueError(f"cards must be from 1 to {MAX_CARDS}")
    elif not 1 <= target.days <= HORIZON_DAYS:
        raise ValueError(f"days must be from 1 to {HORIZON_DAYS}")

    finish_days = sum(1 for count in recent if count)
    if len(recent) < MIN_SAMPLED_DAYS or finish_days < MIN_FINISH_DAYS:
        return Forecast(
            history=INSUFFICIENT, sampled_days=len(recent), finished=sum(recent), finish_days=finish_days,
            percentiles=None, histogram=(), runs=0, runs_beyond_horizon=0,
        )

    # One generator per run, so a run that stops early never shifts the next
    # one's days. Simulation, not security: a predictable sequence is the point.
    streams = (random.Random(seed + run) for run in range(RUNS))  # nosec B311
    if isinstance(target, FinishCards):
        ended = [_days_to_finish(recent, target.cards, rng) for rng in streams]
        values = sorted(day for day in ended if day is not None)
        # A run that never got there ranks after every run that did.
        ordered = values + [None] * (RUNS - len(values))
    else:
        values = sorted(_finished_within(recent, target.days, rng) for rng in streams)
        # Most first, so p85 is what 85% of runs reached or beat.
        ordered = values[::-1]
    return Forecast(
        history=OK if finish_days >= STEADY_FINISH_DAYS else LIMITED,
        sampled_days=len(recent), finished=sum(recent), finish_days=finish_days,
        percentiles={p: ordered[_rank(p, RUNS) - 1] for p in PERCENTILES},
        histogram=_bins(values), runs=RUNS, runs_beyond_horizon=RUNS - len(values),
    )
