"""One card's own journey: every stay in a stage, in order (#1388).

The per-card complement of the board-level dwell metrics. The stays come from
``flow_metrics.load_board_flow`` narrowed to one card, so a stay here is the
same ``Visit`` the board's dwell figures count and the two cannot disagree.
Nothing in this module works out a dwell of its own; it only names, orders and
splits what the replay returns, and fills the two places where the replay has
no visit because the history has no row for it:

- **Before the first recorded move.** A card with no creation movement (older
  than the log, or imported without history) was in its first column from
  ``created_at``, the rule ``flow_metrics._replay_placements`` already uses.
- **Now, when the record does not lead there.** A card moved or restored
  without a movement (the Django admin, a queryset update) is in a column with
  no record of when it got there. That stay is listed unmeasured with no entry
  time, rather than left out or dated by guesswork.
"""
import bisect

from django.db.models import Q
from django.utils import timezone

from ..models import CardBlock, CardMovement, Swimlane
from . import flow_metrics as fm

_ROW_FIELDS = (
    "moved_at",
    "from_column_uid", "from_column__uid", "from_column_name",
    "to_column_uid", "to_column__uid", "to_column_name",
    "from_swimlane_id", "from_swimlane_name", "to_swimlane_id", "to_swimlane_name",
)


def stage_history(board, card, *, now=None):
    """``{"segments": [...], "blocked_spans": [...]}`` for ``card``, oldest first.

    The caller must already have resolved ``card`` on ``board`` for the reader:
    this function does no access check. A fixed number of queries, whatever the
    length of the history.
    """
    now = now or timezone.now()
    live = []

    def keep_rows(_flow, rows):
        live.extend(fm._live_rows(rows, now)[0])

    flow = fm.load_board_flow(board, cards_matching=Q(pk=card.pk), now=now, on_card_rows=keep_rows)
    if not flow.cards:
        # Hard-deleted between the caller's lookup and this read.
        return {"segments": [], "blocked_spans": []}
    history = flow.cards[0]
    # The replay's rows carry no names (#2334 keeps them join-free). They are
    # read here once, because a deleted column or lane has a name nowhere else.
    rows = list(
        CardMovement.objects.filter(card=card, moved_at__lte=now).order_by("moved_at", "id").values(*_ROW_FIELDS)
    )
    column_names = _column_names(flow, rows)
    lanes = _lane_spans(board, history, rows)
    lane_ends = [span[1] for span in lanes[:-1]]

    segments = []
    for key, start, end, measured, restored in _stays(history, live, now):
        for part, (entered, left, lane_id, lane_name) in enumerate(_split_by_lane(start, end, lanes, lane_ends)):
            segments.append({
                "column_uid": flow.column_ref(key),
                "column_name": key.name if isinstance(key, fm._NameKey) else column_names.get(key, ""),
                "swimlane_id": lane_id,
                "swimlane_name": lane_name,
                "entered_at": entered,
                "left_at": left,
                "measured": measured,
                # Only the lane part the card was restored into.
                "restored": restored and part == 0,
            })
    return {"segments": segments, "blocked_spans": _blocked_spans(card, history)}


def _stays(history, live, now):
    """``(column key, start or None, end or None, measured, restored)`` for each stay, oldest first."""
    stays = []
    if not history.has_creation:
        stays.extend(_stay_before_the_log(history, live, now))
    stays.extend((visit.key, visit.start, visit.end, visit.measured, visit.restored) for visit in history.visits)
    if history.archived_at is None:
        in_current = bool(stays) and stays[-1][2] is None and stays[-1][0] == history.column_uid
        if not in_current:
            stays.append((history.column_uid, None, None, False, False))
    return stays


def _stay_before_the_log(history, live, now):
    """The stay from ``created_at`` to the first row that ends one, if it has any length."""
    # The replay's own rule for where and when a card with no creation row starts.
    start, key = history.placements[0][0], (live[0].from_key if live else None) or history.column_uid
    for mv in live:
        if mv.is_transition or mv.movement_type == CardMovement.MovementType.ARCHIVED:
            end, measured = mv.moved_at, mv.from_key == key
            break
        if mv.movement_type == CardMovement.MovementType.UNARCHIVED:
            # Restored with no archive on record: this stay has no observable
            # end, as in ``_replay_visits``.
            end, measured = mv.moved_at, False
            break
    else:
        end = history.archived_at
        measured = key == history.column_uid and (end is None or end <= now)
    if end is not None and end <= start:
        return []
    return [(key, start, end, measured, False)]


def _column_names(flow, rows):
    """``{column key: name}``: a current column's own name, else the last snapshot of a deleted one."""
    names = {}
    for row in rows:
        for side in ("from", "to"):
            name = row[f"{side}_column_name"]
            names[fm._column_key(row[f"{side}_column_uid"], row[f"{side}_column__uid"], name)] = name
    names.update({column.uid: column.name for column in flow.columns})
    return names


def _lane_spans(board, history, rows):
    """``(begin or None, end or None, lane id or None, lane name)`` covering all time.

    ``CardFlow.lane_spans`` with names, plus what the ids alone cannot say:

    - an empty timeline after recorded moves means the history contradicts the
      card's lane, so the lane is unknown (``None`` and ``""``), not today's;
    - a card with no creation row was in the lane its first row left, before it;
    - two deleted lanes in a row are both ``None``, and only their snapshot
      names tell them apart.
    """
    if not rows:
        return [(None, None, history.swimlane_id, history.swimlane_name)]
    if not history.lanes:
        return [(None, None, None, "")]
    names = dict(Swimlane.objects.filter(board=board).values_list("id", "name"))
    spans = []
    first = rows[0]
    if not history.has_creation and (first["from_swimlane_id"] or first["from_swimlane_name"]):
        lane_id = first["from_swimlane_id"]
        spans.append((None, first["moved_at"], lane_id, names.get(lane_id, first["from_swimlane_name"])))
    deleted = [(row["moved_at"], row["to_swimlane_name"]) for row in rows if row["to_swimlane_id"] is None]
    deleted_at = [at for at, _ in deleted]
    for begin, end, lane_id in history.lane_spans():
        if begin is None and spans:
            begin = first["moved_at"]
        if lane_id is not None:
            spans.append((begin, end, lane_id, names.get(lane_id, "")))
            continue
        # Bisected, not filtered: a rescan per span is quadratic on a long history.
        low = 0 if begin is None else bisect.bisect_left(deleted_at, begin)
        high = len(deleted) if end is None else bisect.bisect_left(deleted_at, end)
        inside = deleted[low:high]
        opened, current = begin, inside[0][1] if inside else ""
        for at, name in inside[1:]:
            if name != current:
                spans.append((opened, at, None, current))
                opened, current = at, name
        spans.append((opened, end, None, current))
    return _merged(spans)


def _merged(spans):
    """``spans`` with neighbors in the same lane joined, so a lane that did not change makes no split."""
    merged = []
    for begin, end, lane_id, name in spans:
        if merged and merged[-1][2:] == (lane_id, name):
            merged[-1] = (merged[-1][0], end, lane_id, name)
        else:
            merged.append((begin, end, lane_id, name))
    return merged


def _split_by_lane(start, end, lanes, lane_ends):
    """``(entered, left, lane id, lane name)`` for each lane one stay passed through.

    ``lanes`` are contiguous and in time order, and ``lane_ends`` are their ends
    but the last (open) one, so the walk starts at the lane the stay began in and
    stops at the one it ended in. A scan of every lane per stay would be
    quadratic, and any member can make a history long by moving a card.
    """
    if start is None:
        # Only the unrecorded current stay: it is in the latest lane.
        return [(None, end, *lanes[-1][2:])]
    first = bisect.bisect_right(lane_ends, start)
    if end is not None and end <= start:
        # No length (or an end dated before its start): kept whole, in the lane it began in.
        return [(start, end, *lanes[first][2:])]
    last = len(lanes) - 1 if end is None else bisect.bisect_left(lane_ends, end)
    parts = []
    entered = start
    for _, finish, lane_id, name in lanes[first:last + 1]:
        left = finish if finish is not None and (end is None or finish < end) else end
        parts.append((entered, left, lane_id, name))
        entered = left
    return parts


def _blocked_spans(card, history):
    """Manual blocks of the card, oldest first, done columns included.

    Not ``flow_metrics._block_spans``: that one is board-wide, clipped to a
    range and leaves out time in done columns, because it feeds the blocked
    totals. This list says when the card was blocked, wherever it was. An open
    block on an archived card ends at the archive, as it does there.
    """
    spans = []
    blocks = CardBlock.objects.filter(card=card).order_by("blocked_at", "id").values_list("blocked_at", "unblocked_at")
    for started, ended in blocks:
        ended = ended or history.archived_at
        if ended is None or ended > started:
            spans.append({"started_at": started, "ended_at": ended})
    return spans
