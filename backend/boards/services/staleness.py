"""The one staleness rule: how many days a card may sit in a column (#2913).

Every consumer of "is this card stale" reads its threshold from here, so a
column's own days, its never-stale switch and the board default can never be
combined differently in two places. Two views of the same rule:

* :func:`column_stale_days` does not treat a done column as never stale. It is
  what the public API's ``is_stale`` uses, which has deliberately ignored done
  columns since #1845 (changing that would change a public value for
  Done-column cards): a done column reads the board value, whatever it stores
  (#2913 AC-3, "judged on its last move against the board value, exactly as
  today").
* :func:`effective_stale_threshold` returns ``None`` for a done column. The UI,
  the stale digest, board health, Needs attention and the heatmap use it,
  since a finished card is not "stuck".

:class:`StaleRule` turns the per-column rule into cutoffs computed against one
``now``, and gives the same answer as a SQL expression and in Python (a
parity test pins the two together).

Every function raises ``ValueError`` when called without a column (#1075): a
missing column must never silently fall back to "use the board default".
"""

import datetime
import math
import re

from django.db.models import BooleanField, Case, DateTimeField, F, Q, Value, When
from django.db.models.functions import Coalesce, Greatest
from django.db.models.lookups import LessThan

from ..card_signals import signal_date, waiting_q

# ``staleness_source`` values. Part of the public API and frozen at GA
# (#2913 AC-5): add values, never rename or remove one.
SOURCE_DONE = "done"
SOURCE_NEVER = "never"
SOURCE_COLUMN = "column"
SOURCE_BOARD = "board"
# Older than any stored timestamp: stands in for "no release" in the SQL twin.
_NO_RELEASE_FLOOR = datetime.datetime(1900, 1, 1, tzinfo=datetime.timezone.utc)
STALENESS_SOURCES = (SOURCE_BOARD, SOURCE_COLUMN, SOURCE_NEVER, SOURCE_DONE)


# The validation messages (#2913 AC-13). The column PATCH, the board import and
# the settings UI (MR-D) all return these exact strings, so a user sees the
# same words whichever path rejected the value. Wording is the design canvas's
# artboard 6 (#3056); the client twin is STALE_DAYS_MESSAGES.
MAX_DAYS = 36500  # == models.MAX_STALENESS_THRESHOLD_DAYS; asserted in tests.
MSG_REQUIRED = "Enter a number of days."
MSG_ZERO = "Use 1 day or more. To turn staleness off here, choose Never goes stale."
# The board default has no "Never goes stale" control (only a column does), so it
# gets its own zero message rather than advice it cannot follow (#3061).
MSG_ZERO_BOARD = "Use 1 day or more."
MSG_NEGATIVE = "Enter a whole number of days, like 14."
MSG_TOO_MANY = f"At most {MAX_DAYS} days (100 years)."
MSG_NOT_A_NUMBER = "Enter a whole number of days, like 14."
MSG_PART_OF_DAY = "Whole days only."

_INTEGER = re.compile(r"[+-]?\d+", re.ASCII)
_DECIMAL = re.compile(r"[+-]?(\d+\.\d*|\.\d+)", re.ASCII)


class StalenessDaysError(ValueError):
    """A staleness threshold that breaks an AC-13 rule; ``str()`` is the message."""


def parse_staleness_days(value, *, allow_empty, board_default=False):
    """Return ``value`` as whole days (1..36500), or ``None`` for empty.

    Accepts an int or a numeric string; surrounding spaces are ignored.
    ``None``, ``""`` and all-spaces are empty: ``None`` when ``allow_empty``
    (a column following the board default), else :data:`MSG_REQUIRED` (a
    board must have a number). Raises :class:`StalenessDaysError` otherwise,
    checking in this order: empty, words, part of a day, negative, zero, too
    many. ``True``/``False`` are words, not 1/0.
    """
    if isinstance(value, str):
        value = value.strip()
    if value is None or value == "":
        if allow_empty:
            return None
        raise StalenessDaysError(MSG_REQUIRED)
    if isinstance(value, bool):
        raise StalenessDaysError(MSG_NOT_A_NUMBER)
    if isinstance(value, float):
        if not math.isfinite(value):
            raise StalenessDaysError(MSG_NOT_A_NUMBER)
        if not value.is_integer():
            raise StalenessDaysError(MSG_PART_OF_DAY)
        value = int(value)
    elif isinstance(value, str):
        if _INTEGER.fullmatch(value):
            # Decide on the digit count before int(): Python refuses to
            # convert more than 4300 digits (a plain ValueError, so a 500),
            # and any value past five significant digits is out of range.
            if len(value.lstrip("+-").lstrip("0")) > len(str(MAX_DAYS)):
                raise StalenessDaysError(MSG_NEGATIVE if value.startswith("-") else MSG_TOO_MANY)
            value = int(value)
        elif _DECIMAL.fullmatch(value):
            number = float(value)
            if not number.is_integer():
                raise StalenessDaysError(MSG_PART_OF_DAY)
            value = int(number)
        else:
            raise StalenessDaysError(MSG_NOT_A_NUMBER)
    elif not isinstance(value, int):
        raise StalenessDaysError(MSG_NOT_A_NUMBER)
    if value < 0:
        raise StalenessDaysError(MSG_NEGATIVE)
    if value == 0:
        # The board default has no "Never goes stale" control, so it must not be told to choose it (#3061).
        raise StalenessDaysError(MSG_ZERO_BOARD if board_default else MSG_ZERO)
    if value > MAX_DAYS:
        raise StalenessDaysError(MSG_TOO_MANY)
    return value


def board_stale_days(board):
    """The board default in days, with a stored 0 read as 1 (#3022).

    Writes of 0 are rejected since #3022 (the model's ``MinValueValidator``,
    so the board PATCH and the Django admin both refuse it), but rows saved
    before that, and a JSON import of an export that carries 0 (#2916 keeps
    that round trip working), can still hold 0. Rejecting the existing value
    on read would break boards that work today, so every consumer reads it
    through here instead: 0 meant "stale at once", and 1 day is the nearest
    value a user can now save. The API keeps returning the stored number.
    """
    if board is None:
        raise ValueError("A board is required to resolve its staleness threshold.")
    return max(1, board.staleness_threshold_days)


def stale_age_start(*, column_entered_at, last_moved_at, created_at, planned_active, planned_released_at, waiting):
    """When a card's stale age starts counting, or ``None`` (#2913 AC-3).

    The start of its open visit to its current column, else its last move,
    else its creation; then the later of that and a released planned child's
    ``planned_released_at``. ``None`` while the card is a planned child (it is
    never stale then), and while it is ``waiting`` (#1842,
    ``card_signals.is_waiting``): a card blocked until a date not reached yet is
    not stale. When that date comes the age is the real one, so the card may be
    stale at once. ``waiting`` has no default, so no caller can forget to ask.
    Swimlane moves, sub-column moves and reorders do not
    open a visit, so they do not reset the age; leaving a column and coming
    back does. A done-column card has no ``column_entered_at`` (the annotation
    short-circuits it), so it falls back to its last move.

    :func:`stale_age_start_expression` is the SQL twin, used only where the
    database must filter or count.
    """
    if planned_active or waiting:
        return None
    base = column_entered_at or last_moved_at or created_at
    if planned_released_at is not None and (base is None or planned_released_at > base):
        return planned_released_at
    return base


def stale_age_start_expression(today):
    """SQL twin of :func:`stale_age_start`; ``today`` decides which cards are waiting (#1842).

    Reads the ``_column_entered_at``, ``_last_moved_at``, ``_planned_active``
    and ``_planned_released_at`` annotations. Django inlines an annotation's
    correlated subquery at every reference, so ``_column_entered_at`` is
    referenced exactly once: "the later of base and the release" is a
    ``GREATEST`` against a floor that any real timestamp beats, not a
    ``CASE`` that repeats the base in its condition and its result (#2917).
    """
    base = Coalesce(F("_column_entered_at"), F("_last_moved_at"), F("created_at"), output_field=DateTimeField())
    release_or_floor = Coalesce(
        F("_planned_released_at"), Value(_NO_RELEASE_FLOOR, output_field=DateTimeField()), output_field=DateTimeField()
    )
    return Case(
        When(Q(_planned_active=True) | waiting_q(today), then=Value(None, output_field=DateTimeField())),
        default=Greatest(base, release_or_floor, output_field=DateTimeField()),
        output_field=DateTimeField(),
    )


def _require_column(column):
    if column is None:
        raise ValueError("A column is required to resolve its staleness threshold.")


def column_stale_days(column):
    """Days before a card in ``column`` is stale, or ``None`` for never.

    A done column reads the board value (see the module doc); otherwise
    ``never_stale`` wins, then the column's own days, then the board's
    ``staleness_threshold_days`` (a stored 0 read as 1, :func:`board_stale_days`).
    Reads ``column.board`` only when the column has no days of its own, so
    callers rendering many columns should have the board cached on them.
    """
    _require_column(column)
    if column.is_done:
        return board_stale_days(column.board)
    if column.never_stale:
        return None
    if column.staleness_threshold_days is not None:
        return column.staleness_threshold_days
    return board_stale_days(column.board)


def effective_stale_threshold(column):
    """As :func:`column_stale_days`, but ``None`` for a done column."""
    _require_column(column)
    if column.is_done:
        return None
    return column_stale_days(column)


def staleness_source(column):
    """Which rule decides ``column``'s threshold: done, never, column or board.

    Checked in that order, so a done column that also has days or
    ``never_stale`` stored reads ``done`` (the stored values apply again if it
    stops being done).
    """
    _require_column(column)
    if column.is_done:
        return SOURCE_DONE
    if column.never_stale:
        return SOURCE_NEVER
    if column.staleness_threshold_days is not None:
        return SOURCE_COLUMN
    return SOURCE_BOARD


class StaleRule:
    """Per-column stale cutoffs for one board, all computed from one ``now``.

    A card is stale when the moment its age counts from (its "clock") is
    before its column's cutoff. A column with no threshold has cutoff
    ``None`` and its cards are never stale. The SQL form uses one literal
    cutoff per column (no interval arithmetic in the database), so the SQL and
    Python answers cannot drift apart on time zones or rounding.

    Which moment is the clock (last move, column entry, a planned child's
    release) is the caller's choice; this class only owns the threshold.
    """

    def __init__(self, *, cutoffs, default_cutoff, today, board_id=None):
        # The instance-zone date of the rule's ``now``: which cards are waiting (#1842).
        self.today = today
        # The board the rule was built for, so a reader can check a card is on it.
        self.board_id = board_id
        # column id -> aware datetime, or None for "never stale".
        self.cutoffs = cutoffs
        # For a card whose column is not on the board the rule was built for.
        # Never reached for a card on that board; the board default keeps the
        # answer the pre-#2913 rule gave rather than inventing a new one.
        self.default_cutoff = default_cutoff

    @classmethod
    def for_board(cls, board, now, *, columns=None, skip_done=False):
        """Build the rule for ``board`` at ``now``.

        ``skip_done=False`` follows :func:`column_stale_days` (the API's
        ``is_stale``); ``skip_done=True`` follows
        :func:`effective_stale_threshold` (done columns are never stale).
        ``columns`` may pass the board's columns already loaded; otherwise one
        query reads them.
        """
        if board is None:
            raise ValueError("A board is required to build a StaleRule.")
        if columns is None:
            columns = list(board.columns.all())
        resolve = effective_stale_threshold if skip_done else column_stale_days
        cutoffs = {}
        for column in columns:
            # The board instance we were given, so no column re-reads it.
            column.board = board
            days = resolve(column)
            cutoffs[column.pk] = None if days is None else now - datetime.timedelta(days=days)
        default_cutoff = now - datetime.timedelta(days=board_stale_days(board))
        return cls(cutoffs=cutoffs, default_cutoff=default_cutoff, today=signal_date(now), board_id=board.pk)

    @classmethod
    def for_boards(cls, columns, now, *, skip_done=True):
        """One rule over the columns of many boards, for a count across boards (#3186).

        ``columns`` are the boards' columns, each with its ``board`` already
        loaded (``select_related("board")``), so resolving a threshold reads
        nothing. Each column gets exactly the cutoff :meth:`for_board` would
        give it on its own board, so a card counts the same here as in that
        board's health counts.

        ``board_id`` is ``None``: the rule belongs to no single board. The
        default cutoff is ``None`` (never stale), not some board's default: a
        card whose column is not in ``columns`` (a column created after they
        were read) is left uncounted for one request rather than judged
        against another board's threshold.
        """
        if columns is None:
            raise ValueError("Columns are required to build a StaleRule across boards.")
        resolve = effective_stale_threshold if skip_done else column_stale_days
        cutoffs = {}
        for column in columns:
            days = resolve(column)
            cutoffs[column.pk] = None if days is None else now - datetime.timedelta(days=days)
        return cls(cutoffs=cutoffs, default_cutoff=None, today=signal_date(now), board_id=None)

    def cutoff_for(self, column_id):
        """The cutoff for a card in ``column_id`` (``None``: never stale)."""
        return self.cutoffs.get(column_id, self.default_cutoff)

    def cutoff_expression(self, column_field="column_id"):
        """SQL ``CASE`` giving each row's cutoff from its column id."""
        whens = [
            When(**{column_field: column_id}, then=Value(cutoff, output_field=DateTimeField()))
            for column_id, cutoff in self.cutoffs.items()
        ]
        default = Value(self.default_cutoff, output_field=DateTimeField())
        if not whens:
            return default
        return Case(*whens, default=default, output_field=DateTimeField())

    def is_stale_expression(self, clock, column_field="column_id"):
        """SQL boolean: the row's ``clock`` is before its column's cutoff.

        ``clock`` is a field name or expression. A NULL clock or a NULL
        cutoff (never stale) compares NULL, which ``CASE`` treats as false.
        """
        clock_expr = F(clock) if isinstance(clock, str) else clock
        return Case(
            When(LessThan(clock_expr, self.cutoff_expression(column_field)), then=Value(True)),
            default=Value(False),
            output_field=BooleanField(),
        )

    def is_stale(self, card, clock):
        """Python twin of :meth:`is_stale_expression` for one card."""
        cutoff = self.cutoff_for(card.column_id)
        return cutoff is not None and clock is not None and clock < cutoff
