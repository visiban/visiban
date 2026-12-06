"""Turning weight off on a board that limits work by weight (#2894, slice 5b of #2887).

Hiding the Weight card section (#2891) is display only, so on its own it would
leave every weight limit refusing moves by a number nobody can see. A board
admin who turns Weight off while a column or lane has a weight limit chooses
one of three outcomes (the third, "keep weight on", changes nothing and never
reaches the server):

* ``card_counts``: switch the limits to card counts. ``enforce_weight_limits``
  goes off, the Weight section goes off, and ``weight_limits_suspended`` goes
  on. Every ``weight_limit`` stays stored, inactive. Where a limited column or
  lane has no WIP limit, it gets ``ceil(weight_limit / average card weight)``
  (``_proposal``); an existing WIP limit is never changed.
* ``remove``: every ``weight_limit`` on the board's columns and lanes is set to
  NULL and the Weight section goes off. Cannot be restored; card weights are
  kept.
* ``restore``: only after ``card_counts``. ``enforce_weight_limits`` and the
  Weight section go back on and the suspension ends, so the stored limits are
  enforced again. The card-count limits the switch set are kept: the admin
  sees and edits them in column and lane settings.

Why a board field and not just ``enforce_weight_limits``: a lane with its own
``limit_enforcement`` (block or hard) enforces its weight limit whatever the
board flag says (``services/cards.py::_swimlane_limit_modes``), and that
choice also sets the lane's WIP mode, so it cannot be cleared without changing
WIP. ``weight_limits_suspended`` switches the lane's weight off (and only
weight), and doubles as the restore marker: a board that was merely configured
with ``enforce_weight_limits`` off, before or without this switch, is never
offered a restore.

Atomic and serialized: the board row is locked first (the same ``FOR NO KEY
UPDATE`` the other board-scoped writes take), then the board's columns and
lanes, so two conversions, or a conversion and a restore, run one after the
other and the second sees the first's result. Audited in
``BoardSettingChange``: the board toggles through ``setting_changes``, plus
one ``weight_limits`` row naming the outcome and one row per column or lane
whose limit changed.
"""

from dataclasses import dataclass

from django.db.models import Count, Sum

from ..card_sections import stored_card_sections
from ..models import BoardSettingChange, Card, Column, Swimlane
from . import setting_changes

CARD_COUNTS = "card_counts"
REMOVE = "remove"
RESTORE = "restore"
ACTIONS = (CARD_COUNTS, REMOVE, RESTORE)


class NothingToRestore(Exception):
    """``restore`` on a board whose weight limits were not switched to card counts."""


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

    def as_dict(self):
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


def _proposal(kind, obj, n, total, board_n, board_total):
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
        average_source=source, proposed_wip_limit=wip, has_wip_limit=obj.wip_limit is not None,
    )


def proposals(board, *, columns=None, lanes=None):
    """Every column and lane with a weight limit and its card-count proposal,
    columns in board order then lanes in board order."""
    if columns is None:
        columns = list(board.columns.filter(weight_limit__isnull=False).order_by("position", "pk"))
    if lanes is None:
        lanes = list(board.swimlanes.filter(weight_limit__isnull=False).order_by("position", "pk"))
    if not columns and not lanes:
        return []
    weighted = _open_weighted(board)
    board_agg = weighted.aggregate(n=Count("pk"), total=Sum("weight"))
    board_n, board_total = board_agg["n"], board_agg["total"] or 0
    per_column = {
        row["column_id"]: (row["n"], row["total"] or 0)
        for row in weighted.filter(column__in=columns).values("column_id").annotate(n=Count("pk"), total=Sum("weight"))
    }
    out = [
        _proposal("column", col, *per_column.get(col.pk, (0, 0)), board_n, board_total)
        for col in columns
    ]
    for lane in lanes:
        agg = _lane_counted(weighted, lane).aggregate(n=Count("pk"), total=Sum("weight"))
        out.append(_proposal("swimlane", lane, agg["n"], agg["total"] or 0, board_n, board_total))
    return out


def has_active_weight_limit(board, *, columns=None, lanes=None):
    """Whether any weight limit on ``board`` is enforced right now."""
    from .cards import _column_limit_modes, _swimlane_limit_modes

    if columns is None:
        columns = board.columns.filter(weight_limit__isnull=False)
    if lanes is None:
        lanes = board.swimlanes.filter(weight_limit__isnull=False)
    if _column_limit_modes(board)[1] and any(c.weight_limit is not None for c in columns):
        return True
    return any(
        lane.weight_limit is not None and _swimlane_limit_modes(board, lane)[1] for lane in lanes
    )


def state(board):
    """What the settings UI needs: the limits, whether any is enforced, and
    whether a restore is on offer."""
    items = proposals(board)
    return {
        "limits": [p.as_dict() for p in items],
        "active": has_active_weight_limit(
            board, columns=[p.obj for p in items if p.kind == "column"],
            lanes=[p.obj for p in items if p.kind == "swimlane"],
        ),
        "restorable": restorable(board, has_limits=bool(items)),
    }


def restorable(board, *, has_limits):
    """A restore is offered only for limits this switch suspended: the marker
    is set, enforcement is still off, and a weight limit is still stored."""
    return bool(board.weight_limits_suspended) and not board.enforce_weight_limits and has_limits


def _audit(board, actor, setting, old, new):
    return BoardSettingChange(board=board, actor=actor, setting=setting, old_value=str(old), new_value=str(new))


def apply(board, *, action, actor):
    """Apply ``action`` to ``board``, whose row the caller has locked in the
    current transaction (``lock_board_row_or_404``) and refreshed.

    Returns ``(items, changed_columns, changed_lanes)``: the proposals the
    action acted on, and the rows it saved (for the caller's broadcasts).
    Raises ``NothingToRestore`` for a restore with nothing suspended.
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
        if not restorable(board, has_limits=bool(columns or lanes)):
            raise NothingToRestore()
        items = proposals(board, columns=columns, lanes=lanes)
        board.enforce_weight_limits = True
        board.weight_limits_suspended = False
        board.card_sections = {**sections, "weight": True}
        audit.append(_audit(board, actor, "weight_limits", CARD_COUNTS, "weight"))
    elif action == CARD_COUNTS:
        items = proposals(board, columns=columns, lanes=lanes)
        for p in items:
            if p.has_wip_limit:
                continue  # only where the WIP limit is empty
            p.obj.wip_limit = p.proposed_wip_limit
            p.obj.save(update_fields=["wip_limit"])
            (changed_columns if p.kind == "column" else changed_lanes).append(p.obj)
            audit.append(_audit(board, actor, f"{p.kind}:{p.obj.uid}:wip_limit", "", p.proposed_wip_limit))
        board.enforce_weight_limits = False
        board.weight_limits_suspended = True
        board.card_sections = {**sections, "weight": False}
        audit.append(_audit(board, actor, "weight_limits", "weight", CARD_COUNTS))
    else:  # REMOVE
        items = proposals(board, columns=columns, lanes=lanes)
        for p in items:
            audit.append(_audit(board, actor, f"{p.kind}:{p.obj.uid}:weight_limit", p.weight_limit, ""))
            p.obj.weight_limit = None
        Column.objects.filter(pk__in=[c.pk for c in columns]).update(weight_limit=None)
        Swimlane.objects.filter(pk__in=[s.pk for s in lanes]).update(weight_limit=None)
        changed_columns, changed_lanes = columns, lanes
        board.weight_limits_suspended = False
        board.card_sections = {**sections, "weight": False}
        audit.append(_audit(board, actor, "weight_limits", len(items), "removed"))

    board.save(update_fields=["enforce_weight_limits", "weight_limits_suspended", "card_sections", "updated_at"])
    setting_changes.record_board_setting_changes(board=board, actor=actor, before=before)
    BoardSettingChange.objects.bulk_create(audit)
    return items, changed_columns, changed_lanes

