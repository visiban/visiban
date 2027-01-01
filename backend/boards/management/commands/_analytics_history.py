"""Write the planned Analytics history onto a seeded board as rows (#2759).

``_analytics_plan`` plans the finished, archived cards that give a board
enough history for the Analytics Swimlanes tab (lane verdicts, trends, blocked
share) and, in a gated stage, the gate passes that give the work/wait split.
This writes those plans straight into the database for every demo board
(including the Trello-imported one). The gallery samples are exported from
those same seeded boards (#2774), so this is the one history path for both.

Each card's history is complete in the forms the API writes (#1889): a
creation movement noted "Card created", one movement per column, the
``archived`` movement, and a ``blocked`` / ``unblocked`` activity pair beside
each ``CardBlock``, and the ``assignee_change`` for the person each card is
assigned to. The cards are at default priority and weight with no labels,
so nothing else on them needs an activity. Rows are bulk-written (a demo
reset writes over a thousand of these cards); the ``auto_now_add`` stamps
are set back with ``bulk_update`` afterwards, the bulk form of the
create-then-backdate pattern ``_seed_history`` uses.
"""

import datetime
import re
import zlib

from boards.models import Card, CardActivity, CardBlock, CardGateTransition, CardMovement, SubColumn

from . import _analytics_plan
from ._seed_history import CREATED_NOTE

# Outcome words that mark a "lost" column:
# history finishes in the win column, never in Lost or Denied.
_LOST_RX = re.compile(r"lost|rejected|denied|churned", re.IGNORECASE)
_BATCH = 500


def planner():
    """The planner module (kept as a function so callers and tests read it one way)."""
    return _analytics_plan


def history_title(lane_name, seq):
    """The title of one history card; tests use it to tell history from the board's face."""
    return f"{lane_name} -- finished item {seq:02d}"


#: The substring every history card's title carries.
HISTORY_TITLE_MARK = " -- finished item "


def add_analytics_history(board, *, key, actor, anchor, assignees=(), rework_column=None, assign_on_pickup=False, **counts):
    """Write the planned finished cards onto ``board``; return how many were written.

    ``key`` seeds the plan (the board name, so each board differs and a
    re-seed repeats). ``actor`` is credited with every history row. ``anchor``
    is the instant ages count back from. ``assignees`` are the people the
    cards are assigned to in turn (each assignment has its activity, so a
    card's History tab shows activity beside its moves, #2596); none leaves
    the cards unassigned. ``rework_column`` names a column most cards skip
    (#3529). ``counts`` pass through to the
    planner (``recent``, ``older``).
    """
    history = planner()
    columns = list(board.columns.order_by("position", "id"))
    done = [i for i, c in enumerate(columns) if c.is_done]
    if not done:
        return 0
    done_idx = next((i for i in done if not _LOST_RX.search(columns[i].name)), done[0])
    path = [c for i, c in enumerate(columns[: done_idx + 1]) if not c.is_done or i == done_idx]
    lanes = list(board.swimlanes.order_by("position", "id"))
    if len(path) < 2 or not lanes:
        return 0
    subs_by_column = {}
    for sub in SubColumn.objects.filter(column__in=path).order_by("position", "id"):
        subs_by_column.setdefault(sub.column_id, []).append(sub)
    gated_step = next((i for i, c in enumerate(path) if len(subs_by_column.get(c.id, ())) > 1), None)
    gate_subs = subs_by_column.get(path[gated_step].id, []) if gated_step is not None else []
    rework_step = [c.name for c in path].index(rework_column) if rework_column else None
    plans = history.plan(
        board.name if key is None else key, len(path), len(lanes),
        gated_step=gated_step, gate_count=max(0, len(gate_subs) - 1), rework_step=rework_step, **counts,
    )

    def at(days):
        return anchor - datetime.timedelta(days=days)

    done_col = path[-1]
    start_pos = board.cards.filter(column=done_col).count()
    cards = [
        Card(
            board=board, column=done_col, swimlane=lanes[p.lane], title=history_title(lanes[p.lane].name, p.seq),
            created_by=actor, position=start_pos + n, archived_at=at(p.archived),
            assignee=assignees[(p.lane * 7 + p.seq) % len(assignees)] if assignees else None,
        )
        for n, p in enumerate(plans)
    ]
    Card.objects.bulk_create(cards, batch_size=_BATCH)
    for card, p in zip(cards, plans):
        card.created_at = at(p.created)
    Card.objects.bulk_update(cards, ["created_at"], batch_size=_BATCH)

    movements, stamps, entering, leaving = [], [], {}, {}
    activities, activity_stamps = [], []
    blocks, gates = [], []
    for card, p in zip(cards, plans):
        lane = card.swimlane
        for i, (step, days) in enumerate(p.arrivals):
            src = path[p.arrivals[i - 1][0]] if i else None
            dst = path[step]
            mv = CardMovement(
                card=card, from_column=src, to_column=dst, from_swimlane=lane if i else None, to_swimlane=lane,
                from_column_name=src.name if src else "", to_column_name=dst.name,
                from_column_uid=src.uid if src else "", to_column_uid=dst.uid,
                from_swimlane_name=lane.name if i else "", to_swimlane_name=lane.name,
                from_swimlane_uid=lane.uid if i else "", to_swimlane_uid=lane.uid,
                moved_by=actor, notes="" if i else CREATED_NOTE,
            )
            movements.append(mv)
            stamps.append(at(days))
            if gated_step is not None and step == gated_step:
                entering[card.pk] = mv
            if gated_step is not None and i and p.arrivals[i - 1][0] == gated_step:
                leaving[card.pk] = mv
        movements.append(CardMovement(
            card=card, from_column=done_col, to_column=done_col, from_swimlane=lane, to_swimlane=lane,
            from_column_name=done_col.name, to_column_name=done_col.name,
            from_column_uid=done_col.uid, to_column_uid=done_col.uid,
            from_swimlane_name=lane.name, to_swimlane_name=lane.name,
            from_swimlane_uid=lane.uid, to_swimlane_uid=lane.uid,
            moved_by=actor, movement_type=CardMovement.MovementType.ARCHIVED,
        ))
        stamps.append(at(p.archived))
        if card.assignee_id:
            # update_card's shape: "Unassigned" for the empty side (#1889).
            activities.append(CardActivity(
                card=card, board=board, card_uid=card.uid, card_title=card.title, actor=actor,
                event_type="assignee_change", from_value="Unassigned", to_value=card.assignee.username,
            ))
            # With ``assign_on_pickup`` the card had nobody until it left the first column (#3529).
            activity_stamps.append(
                at(next(days for step, days in p.arrivals if step > 0)) if assign_on_pickup
                else at(p.created) + datetime.timedelta(hours=1)
            )
        if p.block:
            b = p.block
            column = path[p.arrivals[b.step][0]]
            blocks.append(CardBlock(
                card=card, board=board, card_uid=card.uid, card_title=card.title,
                blocked_at=at(b.start), blocked_by=actor, reason=b.reason,
                unblocked_at=at(b.end), unblocked_by=actor, resolution=b.resolution,
                column=column, column_name=column.name, column_uid=column.uid,
            ))
            # The pair the block and unblock endpoints write beside the row.
            for event_type, from_value, to_value, days in (
                ("blocked", "", b.reason, b.start), ("unblocked", b.reason, b.resolution, b.end),
            ):
                activities.append(CardActivity(
                    card=card, board=board, card_uid=card.uid, card_title=card.title, actor=actor, event_type=event_type, from_value=from_value, to_value=to_value,
                ))
                activity_stamps.append(at(days))
        if p.gates:
            stage = path[gated_step]
            for to_index, days in p.gates:
                sub = gate_subs[to_index]
                gates.append(CardGateTransition(
                    card=card, board=board, card_uid=card.uid, card_title=card.title, column=stage,
                    column_name=stage.name, column_uid=stage.uid, sub_column_name=sub.name,
                    sub_column_uid=sub.uid, kind=CardGateTransition.Kind.PASS,
                    from_index=to_index - 1, to_index=to_index, actor=actor, created_at=at(days),
                ))
    CardMovement.objects.bulk_create(movements, batch_size=_BATCH)
    for mv, stamp in zip(movements, stamps):
        mv.moved_at = stamp
    CardMovement.objects.bulk_update(movements, ["moved_at"], batch_size=_BATCH)
    # The move into the gated stage records the gate the card entered at (0)
    # and the move out records the gates passed on exit (all of them) and none
    # left open, as services.cards.move_card writes them for a stage with
    # sub-columns.
    if entering:
        for mv in entering.values():
            mv.to_gates_passed = 0
            mv.to_sub_column_name = gate_subs[0].name if gate_subs else None
        CardMovement.objects.bulk_update(
            list(entering.values()), ["to_gates_passed", "to_sub_column_name"], batch_size=_BATCH,
        )
    if leaving:
        for mv in leaving.values():
            mv.from_gates_passed = max(0, len(gate_subs) - 1)
            mv.from_gates_open = 0
        CardMovement.objects.bulk_update(
            list(leaving.values()), ["from_gates_passed", "from_gates_open"], batch_size=_BATCH,
        )
    CardActivity.objects.bulk_create(activities, batch_size=_BATCH)
    for act, stamp in zip(activities, activity_stamps):
        act.created_at = stamp
    CardActivity.objects.bulk_update(activities, ["created_at"], batch_size=_BATCH)
    CardBlock.objects.bulk_create(blocks, batch_size=_BATCH)
    CardGateTransition.objects.bulk_create(gates, batch_size=_BATCH)
    # The plan gates one stage; any other stage split into sub-columns gets its
    # passes here, so every gated stage has a work/wait split (#2759).
    add_history_gates(board, actor=actor)
    return len(cards)


def add_history_gates(board, *, actor):
    """Gate passes for history cards that crossed a stage split after they were written.

    The hosted demo splits the imported overlay board's stages into
    sub-columns once the sample is on the board, so the sample's history
    cards walked those stages with no gates to pass and every one of their
    visits would read as all work, no wait. This gives each such visit the
    passes ``plan`` would have: every gate, the last one 40-70% of the way
    through the stay, so the rest is the #1102 "wait" share. Deterministic
    from the card title (a uid is random). Returns the rows written.
    """
    subs_by_column = {}
    for sub in SubColumn.objects.filter(column__board=board).order_by("position", "id"):
        subs_by_column.setdefault(sub.column_id, []).append(sub)
    gated = {cid: subs for cid, subs in subs_by_column.items() if len(subs) > 1}
    if not gated:
        return 0
    # Resolve the card ids up front rather than nesting the title scan and the
    # gate-transition anti-join inside the movement query: as one statement its
    # plan depends on the planner's row estimates, and on CI tables churned by
    # earlier seeding tests it picked a plan that ran for over 25 minutes.
    card_ids = set(board.cards.filter(title__contains=HISTORY_TITLE_MARK).values_list("id", flat=True))
    # A visit already carrying passes is skipped per (card, stage), not per
    # card: the planner gates one stage per board, so a board with two gated
    # stages (Customer Implementation's Build and UAT) has the second to fill.
    done_visits = set(
        CardGateTransition.objects.filter(card_id__in=card_ids).values_list("card_id", "column_id")
    )
    if not card_ids:
        return 0
    moves = (
        CardMovement.objects.filter(card_id__in=card_ids, movement_type=CardMovement.MovementType.MOVE)
        .select_related("card", "to_column")
        .order_by("card_id", "moved_at", "id")
    )
    by_card = {}
    for mv in moves:
        by_card.setdefault(mv.card_id, []).append(mv)
    rows, touched = [], []
    for card_moves in by_card.values():
        for i, mv in enumerate(card_moves[:-1]):
            subs = gated.get(mv.to_column_id)
            if not subs or (mv.card_id, mv.to_column_id) in done_visits:
                continue
            # The movement fields move_card writes: entered at gate 0, left
            # with every gate passed and none open.
            mv.to_gates_passed = 0
            mv.to_sub_column_name = subs[0].name
            leave = card_moves[i + 1]
            leave.from_gates_passed = len(subs) - 1
            leave.from_gates_open = 0
            touched.extend((mv, leave))
            card, stage = mv.card, mv.to_column
            dwell = card_moves[i + 1].moved_at - mv.moved_at
            share = 0.4 + (zlib.crc32(f"{board.name}|gates|{card.title}".encode()) % 31) / 100
            for to_index in range(1, len(subs)):
                sub = subs[to_index]
                rows.append(CardGateTransition(
                    card=card, board=board, card_uid=card.uid, card_title=card.title, column=stage,
                    column_name=stage.name, column_uid=stage.uid, sub_column_name=sub.name,
                    sub_column_uid=sub.uid, kind=CardGateTransition.Kind.PASS,
                    from_index=to_index - 1, to_index=to_index, actor=actor,
                    created_at=mv.moved_at + dwell * share * to_index / (len(subs) - 1),
                ))
    CardGateTransition.objects.bulk_create(rows, batch_size=_BATCH)
    CardMovement.objects.bulk_update(
        touched, ["to_gates_passed", "to_sub_column_name", "from_gates_passed", "from_gates_open"],
        batch_size=_BATCH,
    )
    return len(rows)
