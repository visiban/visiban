"""Turning weight off on a board that limits work by weight (#2894, slice 5b of #2887).

Hiding the Weight card section (#2891) is display only, so on its own it would
leave every weight limit refusing moves by a number nobody can see. A board
admin who turns Weight off while a column or lane has a weight limit chooses
one of three outcomes (the third, "keep weight on", changes nothing and never
reaches the server):

Both acting outcomes act only on the weight limits **enforced right now**
(``enforced_limits``): a column's stored limit on a board with
``enforce_weight_limits`` off, or an inheriting lane's there, is informational
and neither outcome touches it. With no enforced weight limit both are refused
(``NothingEnforced``, 409): there is nothing to switch or remove, and a switch
would set the restore marker on a board whose limits were never switched.

* ``card_counts``: switch the limits to card counts. ``enforce_weight_limits``
  goes off, the Weight section goes off, ``weight_limits_suspended`` goes on,
  and ``weight_limits_restore_enforcement`` records whether
  ``enforce_weight_limits`` was on. Every ``weight_limit`` stays stored,
  inactive. Where an enforced column or lane limit has no WIP limit, it gets
  ``ceil(weight_limit / average card weight)`` (``_proposal``); an existing
  WIP limit is never changed.
* ``remove``: the enforced ``weight_limit`` values are set to NULL and the
  Weight section goes off. Cannot be restored; card weights are kept.
* ``restore``: only after ``card_counts``. The suspension ends,
  ``enforce_weight_limits`` goes back to the value it had before the switch
  (never on when it was off: on such a board only the lanes with their own
  ``limit_enforcement`` enforced a weight limit, and only they do again), and
  the Weight section goes back on. The card-count limits the switch set are
  kept (the rule, not an open question): a restore brings back the weight
  limits and the prior enforcement only, so an admin's later edits to those
  card-count limits are never overwritten; the admin changes them in column
  and lane settings.

The switch never changes WIP enforcement. On a board with WIP limits off the
card counts it sets are informational (nothing refuses a move by them), and
on a hard-WIP board, or a lane whose own mode is hard, they are limits an admin
cannot override, where the weight limit could be. Both are deliberate and are
disclosed per item (``card_count_enforced``, ``card_count_hard``), computed by
the same mode functions the placement checks use.

Why a board field and not just ``enforce_weight_limits``: a lane with its own
``limit_enforcement`` (block or hard) enforces its weight limit whatever the
board flag says (``services/cards.py::_swimlane_limit_modes``), and that
choice also sets the lane's WIP mode, so it cannot be cleared without changing
WIP. ``weight_limits_suspended`` switches the lane's weight off (and only
weight), and doubles as the restore marker: a board that was merely configured
with ``enforce_weight_limits`` off, before or without this switch, is never
offered a restore. ``weight_limits_restore_enforcement`` (internal) records
the board flag the switch turned off, so the restore turns back on only what
was enforced before it. It is not in an export (#3611): a switched board that
was imported restores with the board flag on.

Atomic and serialized: the board row is locked first (the same ``FOR NO KEY
UPDATE`` the other board-scoped writes take), then the board's columns and
lanes, so two conversions, or a conversion and a restore, run one after the
other and the second sees the first's result. Audited in
``BoardSettingChange``: the board toggles through ``setting_changes``, plus
one ``weight_limits`` row naming the outcome and one row per column or lane
whose limit changed.
"""

from dataclasses import dataclass
from types import SimpleNamespace

from django.db.models import Count, Sum

from ..card_sections import stored_card_sections
from ..models import BoardSettingChange, Card, Column, Swimlane
from . import setting_changes
from .cards import active_wip_limit

CARD_COUNTS = "card_counts"
REMOVE = "remove"
RESTORE = "restore"
ACTIONS = (CARD_COUNTS, REMOVE, RESTORE)


class NothingToRestore(Exception):
    """``restore`` on a board whose weight limits were not switched to card counts."""


class NothingEnforced(Exception):
    """``card_counts`` or ``remove`` on a board with no weight limit enforced."""


@dataclass
class LimitProposal:
    """One column or lane weight limit and what ``card_counts`` makes of it."""

    kind: str  # "column" or "swimlane"
    obj: object
    weight_limit: int
    # Average weight of the weighted cards it counts, or None when none has a
    # weight (then ``average_source`` says which fallback was used).
    average_weight: float | None
    average_source: str  # "own", "board" or "none"
    proposed_wip_limit: int
    # True when the row already has a WIP limit, which the switch keeps.
    has_wip_limit: bool
    # The WIP mode the placement checks apply to this row's card-count limit
    # (``_column_limit_modes`` / ``_swimlane_limit_modes``): None, block or
    # hard. The switch never changes WIP enforcement, so on a board with WIP
    # limits off the card count it sets is informational (the admin must be
    # told, not misled), and on a hard-WIP board it becomes a limit an admin
    # cannot override, where the weight limit could be. WIP mode does not
    # depend on the weight flags or the suspension, so it reads the same
    # before and after the switch.
    card_count_mode: str | None = None

    def as_dict(self):
        from .cards import _HARD

        return {
            "kind": self.kind,
            "uid": self.obj.uid,
            "name": self.obj.name,
            "weight_limit": self.weight_limit,
            "wip_limit": self.obj.wip_limit,
            "average_weight": self.average_weight,
            "average_source": self.average_source,
            "proposed_wip_limit": self.proposed_wip_limit,
            "keeps_wip_limit": self.has_wip_limit,
            "card_count_enforced": self.card_count_mode is not None,
            "card_count_hard": self.card_count_mode == _HARD,
        }


def _open_weighted(board):
    """Cards whose weight counts toward a weight limit: open, weight above 0.

    A weight-0 card adds nothing to a weight sum, so it would only drag the
    average down and inflate the card count; it is left out.
    """
    return Card.objects.filter(board=board, archived_at__isnull=True, weight__gt=0)


def _lane_counted(qs, lane):
    """``qs`` narrowed to the columns ``lane``'s limits count, exactly as
    ``services/cards.py::_swimlane_constraints`` counts them."""
    qs = qs.filter(swimlane=lane)
    if lane.limit_column_ids is None:
        return qs.filter(column__is_done=False)
    if isinstance(lane.limit_column_ids, list):
        return qs.filter(column_id__in=lane.limit_column_ids)
    return qs


def _ceil_div(a, b):
    return -(-a // b)


def _proposal(kind, obj, n, total, board_n, board_total, card_count_mode):
    """``ceil(weight_limit / average)`` with the average ``total / n`` taken
    exactly (integers, no float rounding). With no weighted card in the row,
    the board's average is used; with none on the board either, an average of
    1 (the card-count limit equals the weight limit, one card per point)."""
    if n:
        source, num, den = "own", total, n
    elif board_n:
        source, num, den = "board", board_total, board_n
    else:
        source, num, den = "none", 1, 1
    wip = max(1, _ceil_div(obj.weight_limit * den, num))
    average = round(num / den, 1) if source != "none" else None
    return LimitProposal(
        kind=kind, obj=obj, weight_limit=obj.weight_limit, average_weight=average,
        average_source=source, proposed_wip_limit=wip, has_wip_limit=active_wip_limit(obj.wip_limit) is not None,
        card_count_mode=card_count_mode,
    )


def proposals(board, *, columns=None, lanes=None):
    """The card-count proposal for each of ``columns`` and ``lanes`` (by
    default every column and lane with a weight limit), columns in board order
    then lanes in board order."""
    if columns is None or lanes is None:
        stored_columns, stored_lanes = _stored_limits(board)
        columns = stored_columns if columns is None else columns
        lanes = stored_lanes if lanes is None else lanes
    if not columns and not lanes:
        return []
    from .cards import _column_limit_modes, _swimlane_limit_modes

    weighted = _open_weighted(board)
    column_wip_mode = _column_limit_modes(board)[0]
    board_agg = weighted.aggregate(n=Count("pk"), total=Sum("weight"))
    board_n, board_total = board_agg["n"], board_agg["total"] or 0
    per_column = {
        row["column_id"]: (row["n"], row["total"] or 0)
        for row in weighted.filter(column__in=columns).values("column_id").annotate(n=Count("pk"), total=Sum("weight"))
    }
    out = [
        _proposal("column", col, *per_column.get(col.pk, (0, 0)), board_n, board_total, column_wip_mode)
        for col in columns
    ]
    for lane in lanes:
        agg = _lane_counted(weighted, lane).aggregate(n=Count("pk"), total=Sum("weight"))
        out.append(_proposal(
            "swimlane", lane, agg["n"], agg["total"] or 0, board_n, board_total,
            _swimlane_limit_modes(board, lane)[0],
        ))
    return out


def _stored_limits(board):
    return (
        list(board.columns.filter(weight_limit__isnull=False).order_by("position", "pk")),
        list(board.swimlanes.filter(weight_limit__isnull=False).order_by("position", "pk")),
    )


def enforced_limits(flags, columns, lanes):
    """The ``columns`` and ``lanes`` whose weight limit ``flags`` enforce,
    by the same rule the placement checks use (``services/cards.py``
    ``_column_limit_modes`` / ``_swimlane_limit_modes``). ``flags`` is the
    board, or ``_restored_flags(board)`` for what a restore would enforce."""
    from .cards import _column_limit_modes, _swimlane_limit_modes

    column_weight = _column_limit_modes(flags)[1]
    return (
        [c for c in columns if c.weight_limit is not None and column_weight],
        [s for s in lanes if s.weight_limit is not None and _swimlane_limit_modes(flags, s)[1]],
    )


def _restored_flags(board):
    """The limit flags ``board`` has after a restore."""
    return SimpleNamespace(
        enforce_wip_hard=board.enforce_wip_hard,
        enforce_wip_limits=board.enforce_wip_limits,
        enforce_weight_limits=bool(board.weight_limits_restore_enforcement),
        weight_limits_suspended=False,
    )


def has_active_weight_limit(board, *, columns=None, lanes=None):
    """Whether any weight limit on ``board`` is enforced right now."""
    if columns is None or lanes is None:
        columns, lanes = _stored_limits(board)
    return any(enforced_limits(board, columns, lanes))


def _suspended(board):
    from .cards import _weight_limits_suspended

    return _weight_limits_suspended(board)


def state(board):
    """What the settings UI needs: whether any weight limit is enforced,
    whether a restore is on offer, and the limits the offered outcome acts on:
    while the limits are switched to card counts, the ones a restore enforces
    again; otherwise the ones enforced now (what a switch or a remove acts on)."""
    columns, lanes = _stored_limits(board)
    suspended = _suspended(board)
    acted_columns, acted_lanes = enforced_limits(
        _restored_flags(board) if suspended else board, columns, lanes,
    )
    return {
        "limits": [p.as_dict() for p in proposals(board, columns=acted_columns, lanes=acted_lanes)],
        "active": has_active_weight_limit(board, columns=columns, lanes=lanes),
        "restorable": suspended and bool(acted_columns or acted_lanes),
    }


def restorable(board, *, columns, lanes):
    """A restore is offered only for limits this switch suspended: the marker
    is set, enforcement is still off, and at least one stored weight limit is
    enforced again by the restore."""
    return _suspended(board) and any(enforced_limits(_restored_flags(board), columns, lanes))


def _audit(board, actor, setting, old, new):
    return BoardSettingChange(board=board, actor=actor, setting=setting, old_value=str(old), new_value=str(new))


def apply(board, *, action, actor):
    """Apply ``action`` to ``board``, whose row the caller has locked in the
    current transaction (``lock_board_row_or_404``) and refreshed.

    Returns ``(items, changed_columns, changed_lanes)``: the proposals the
    action acted on, and the rows it saved (for the caller's broadcasts).
    Raises ``NothingToRestore`` for a restore with nothing suspended, and
    ``NothingEnforced`` for a switch or a remove with no weight limit enforced.
    """
    if action not in ACTIONS:
        raise ValueError(action)
    # The rows this action rewrites, locked after the board (lock order:
    # board, then its columns, then its lanes, by pk).
    columns = list(
        Column.objects.select_for_update().filter(board=board, weight_limit__isnull=False).order_by("pk")
    )
    lanes = list(
        Swimlane.objects.select_for_update().filter(board=board, weight_limit__isnull=False).order_by("pk")
    )
    columns.sort(key=lambda c: (c.position, c.pk))
    lanes.sort(key=lambda s: (s.position, s.pk))
    before = setting_changes.snapshot_board_settings(board)
    sections = stored_card_sections(board.card_sections)
    audit = []
    changed_columns, changed_lanes = [], []

    if action == RESTORE:
        if not restorable(board, columns=columns, lanes=lanes):
            raise NothingToRestore()
        restored_columns, restored_lanes = enforced_limits(_restored_flags(board), columns, lanes)
        items = proposals(board, columns=restored_columns, lanes=restored_lanes)
        # Back to the enforcement the switch turned off, never further.
        board.enforce_weight_limits = bool(board.weight_limits_restore_enforcement)
        board.weight_limits_suspended = False
        board.weight_limits_restore_enforcement = False
        board.card_sections = {**sections, "weight": True}
        audit.append(_audit(board, actor, "weight_limits", CARD_COUNTS, "weight"))
        _save(board, actor, before, audit)
        return items, changed_columns, changed_lanes

    # A switch or a remove acts on the limits enforced now, and only on them.
    columns, lanes = enforced_limits(board, columns, lanes)
    if not (columns or lanes):
        raise NothingEnforced()
    items = proposals(board, columns=columns, lanes=lanes)
    if action == CARD_COUNTS:
        for p in items:
            if p.has_wip_limit:
                continue  # only where the WIP limit is empty
            p.obj.wip_limit = p.proposed_wip_limit
            p.obj.save(update_fields=["wip_limit"])
            (changed_columns if p.kind == "column" else changed_lanes).append(p.obj)
            audit.append(_audit(board, actor, f"{p.kind}:{p.obj.uid}:wip_limit", "", p.proposed_wip_limit))
        # Recorded before it goes off: a restore puts back exactly this.
        board.weight_limits_restore_enforcement = board.enforce_weight_limits
        board.enforce_weight_limits = False
        board.weight_limits_suspended = True
        board.card_sections = {**sections, "weight": False}
        audit.append(_audit(board, actor, "weight_limits", "weight", CARD_COUNTS))
    else:  # REMOVE
        for p in items:
            audit.append(_audit(board, actor, f"{p.kind}:{p.obj.uid}:weight_limit", p.weight_limit, ""))
            p.obj.weight_limit = None
        Column.objects.filter(pk__in=[c.pk for c in columns]).update(weight_limit=None)
        Swimlane.objects.filter(pk__in=[s.pk for s in lanes]).update(weight_limit=None)
        changed_columns, changed_lanes = columns, lanes
        board.weight_limits_suspended = False
        board.weight_limits_restore_enforcement = False
        board.card_sections = {**sections, "weight": False}
        audit.append(_audit(board, actor, "weight_limits", len(items), "removed"))

    _save(board, actor, before, audit)
    return items, changed_columns, changed_lanes


def _save(board, actor, before, audit):
    board.save(update_fields=[
        "enforce_weight_limits", "weight_limits_suspended", "weight_limits_restore_enforcement",
        "card_sections", "updated_at",
    ])
    setting_changes.record_board_setting_changes(board=board, actor=actor, before=before)
    BoardSettingChange.objects.bulk_create(audit)

