"""Stage settings: sub-columns, tracks and lane exceptions (#1102, #1921).

One writer, ``save_stage``, behind ``PUT /boards/{id}/columns/{id}/stage/``,
so a column PATCH keeps its 1.x shape and the three parts are saved together
or not at all.

Lock order is the ``move_card`` contract: **cards, then the column**. A move
locks its source and target cells' cards, then the column rows, and only then
reads the column's sub-columns (``services.cards``). Taking the column first
here would deadlock against a move that holds a card in it and waits for the
column. As in ``move_card`` (#1567), the card set is re-read once the column
row is held, since a move may have committed a card into the column while
this save waited; the attempt is retried when that happens.

Every save takes the board row before anything else (``FOR NO KEY UPDATE``,
#2891; every save, not only one that sends ``tracks``, since #3116), so the
Dimensions switch it reads cannot be turned off under it: board, then cards,
then the column, the order every board-scoped write takes
(``lock_stage_rows``).

When the save changes tracks, the definition rows of the old and new track
fields come next (``lock_track_fields``, #2835): **cards, then the column, then
the track fields' definition rows in pk order**. See that function for why.
"""

from django.db import transaction
from django.db.models import Count, F, Q

from visiban.request_shape import id_in_db_range

from .. import broadcast as _broadcast
from ..models import (
    Board, Card, CardGateTransition, Column, CustomFieldDefinition, StageTrack, SubColumn,
    Swimlane, SwimlaneTrackException,
)
from .cards import build_gate_transitions
from .errors import ColumnNotFound, VersionConflict

_ATTEMPTS = 3

SUB_COLUMN_NAME_MAX = 100


class StageValidationError(Exception):
    """A 400 for the stage action, keyed like a serializer error.

    Raisers pass ``{field: message}``; ``errors`` holds every message in a
    list. DRF keeps a dict detail as given, so the view would otherwise render
    a bare string (#3600).
    """

    def __init__(self, errors):
        self.errors = {
            field: message if isinstance(message, list) else [message]
            for field, message in errors.items()
        }
        super().__init__(self.errors)


class _CellGainedCard(Exception):
    pass


def _clean_sub_columns(column, raw, existing):
    """Validate the submitted sub-column list; return ``[(existing_or_None, name)]``."""
    if not isinstance(raw, list):
        raise StageValidationError({"sub_columns": "Must be a list."})
    if len(raw) == 1:
        raise StageValidationError({
            "sub_columns": "A column has no sub-columns or at least two.",
        })
    if len(raw) > SubColumn.MAX_PER_COLUMN:
        raise StageValidationError({
            "sub_columns": f"A column can have at most {SubColumn.MAX_PER_COLUMN} sub-columns.",
        })
    by_id = {s.pk: s for s in existing}
    out, names = [], set()
    for entry in raw:
        if not isinstance(entry, dict):
            raise StageValidationError({"sub_columns": "Each sub-column must be an object."})
        name = entry.get("name")
        if not isinstance(name, str) or not name.strip():
            raise StageValidationError({"sub_columns": "Each sub-column needs a name."})
        name = name.strip()
        if "\x00" in name or len(name) > SUB_COLUMN_NAME_MAX:
            raise StageValidationError({
                "sub_columns": (
                    f"Sub-column names are at most {SUB_COLUMN_NAME_MAX} characters "
                    "without NUL (0x00) characters."
                ),
            })
        if name.casefold() in names:
            raise StageValidationError({"sub_columns": "Sub-column names must be unique."})
        names.add(name.casefold())
        sid = entry.get("id")
        if sid is None:
            out.append((None, name))
            continue
        if isinstance(sid, bool) or not isinstance(sid, int) or sid not in by_id:
            raise StageValidationError({
                "sub_columns": "A sub-column id does not belong to this column.",
            })
        out.append((by_id.pop(sid), name))
    # Kept sub-columns may be reordered (#2368). A card follows its own
    # sub-column to the new index (``_remap``), so a reorder is a re-index,
    # not a pass: no gate is crossed and no history is written.
    #
    # A reorder plus a removal in one save is refused: a card in the removed
    # sub-column falls back to the nearest kept one before it in the OLD
    # order, but that sub-column's NEW index can be at or after the card's,
    # so the "back" move would be recorded as a forward pass (or a fall-back
    # that leaves the index unchanged would write no row at all).
    kept_new_order = [e.pk for e, _ in out if e is not None]
    kept_old_order = [s.pk for s in existing if s.pk in set(kept_new_order)]
    if by_id and kept_new_order != kept_old_order:
        raise StageValidationError({
            "sub_columns": "Reorder and remove sub-columns in separate saves",
        })
    return out


def _check_track_ids(raw):
    """Shape-check the ``tracks`` list (no query); return it."""
    if not isinstance(raw, list) or any(
        isinstance(x, bool) or not isinstance(x, int) for x in raw
    ):
        raise StageValidationError({"tracks": "Must be a list of field ids."})
    if len(set(raw)) != len(raw):
        raise StageValidationError({"tracks": "A check can appear once."})
    if not all(id_in_db_range(x) for x in raw):
        # Same 400 as an unknown id; an out-of-range int would overflow the
        # integer parameter in the queries that follow (a 500).
        raise StageValidationError({
            "tracks": "Each entry must be a check on this board.",
        })
    return raw


def lock_track_fields(board_ids, field_ids):
    """Lock the definition rows of ``field_ids`` ``FOR NO KEY UPDATE``, pk-ordered (#2835).

    Why: whether a field still has a stage track decides two writes that read
    tracks across columns. Removing a field's last track deletes its lane
    exceptions (``clear_orphan_lane_exceptions``, #2832), and turning its
    Dimension switch off is refused while a track exists (#2831). Locking
    only the column being saved left both racy: two saves each dropping the
    field from one of its last two stages each still saw the other's track
    and both skipped the cleanup, and a save adding a track read
    ``is_dimension`` before a concurrent switch-off committed. Every writer
    that adds or removes a track (stage save, REST and admin column deletes)
    and the switch-off itself (board row, then this row, through
    ``lock_board_and_row_or_404``) now hold the row, so each reads the
    other's committed result.

    Lock order: these rows come **after** any card and column rows the
    caller holds, in one statement ordered by pk, the order the entry
    requirement save (board, column, then fields) and the dimension plan
    write (card, then field) already take. Never take the board row after
    this: a column PATCH holds the board row and waits on the column, so a
    board lock here would close a cycle (``docs/development/service-layer-lock-order.md``).
    ``FOR NO KEY UPDATE`` conflicts with itself and with the switch-off's
    lock, but not with the ``FOR KEY SHARE`` a card value or track insert
    takes on the row. Scoped to ``board_ids`` so a request cannot lock
    another board's fields. On SQLite the lock clause is a no-op.
    """
    ids = sorted(set(field_ids))
    if not ids:
        return
    list(
        CustomFieldDefinition.objects.select_for_update(no_key=True)
        .filter(board_id__in=list(board_ids), pk__in=ids)
        .order_by("pk").values_list("pk", flat=True)
    )


def _clean_tracks(board, raw):
    fields = {
        f.pk: f for f in CustomFieldDefinition.objects.filter(
            board=board, pk__in=raw, is_dimension=True,
        )
    }
    if len(fields) != len(raw):
        raise StageValidationError({
            "tracks": "Each entry must be a check on this board.",
        })
    return [fields[x] for x in raw]


def _clean_exceptions(board, raw, track_field_ids):
    if not isinstance(raw, list):
        raise StageValidationError({"not_applicable": "Must be a list."})
    pairs = set()
    for entry in raw:
        if not isinstance(entry, dict):
            raise StageValidationError({"not_applicable": "Each entry must be an object."})
        lane, field = entry.get("swimlane_id"), entry.get("field_id")
        if any(isinstance(v, bool) or not isinstance(v, int) for v in (lane, field)):
            raise StageValidationError({
                "not_applicable": "Each entry needs integer swimlane_id and field_id.",
            })
        if field not in track_field_ids:
            raise StageValidationError({
                "not_applicable": "A not-applicable entry must name one of this column's checks.",
            })
        pairs.add((lane, field))
    lane_ids = {lane for lane, _ in pairs}
    if not all(id_in_db_range(i) for i in lane_ids):
        raise StageValidationError({
            "not_applicable": "A swimlane does not belong to this board.",
        })
    if Swimlane.objects.filter(board=board, pk__in=lane_ids).count() != len(lane_ids):
        raise StageValidationError({
            "not_applicable": "A swimlane does not belong to this board.",
        })
    return pairs


def _remap(cards, old_subs, plan):
    """Return ``{card_pk: (new_index, fell_back)}`` for every card whose index changes.

    ``fell_back`` is True only when the card's own sub-column was removed;
    a pure re-index (a sub-column inserted or removed ahead of a kept one)
    passes no gate and writes no history (#2360).

    A card keeps its sub-column when that sub-column is kept, at its new
    index. A card in a removed sub-column falls back to the nearest kept
    sub-column before it, or 0, so removing sub-column i moves each card at
    p >= i (p > 0) to p - 1, as #1102 specifies. A column that stops being a
    stage puts every card at 0.
    """
    new_index_of = {}
    for idx, (existing, _name) in enumerate(plan):
        if existing is not None:
            new_index_of[existing.pk] = idx
    old_pk_at = [s.pk for s in old_subs]
    out = {}
    for card in cards:
        p = card.gates_passed
        new = 0
        own_removed = bool(old_pk_at) and old_pk_at[min(p, len(old_pk_at) - 1)] not in new_index_of
        if plan:
            for q in range(min(p, len(old_pk_at) - 1), -1, -1):
                if old_pk_at[q] in new_index_of:
                    new = new_index_of[old_pk_at[q]]
                    break
        if new != p:
            out[card.pk] = (new, own_removed)
    return out


def stage_card_counts(*, board, column_id):
    """Cards in each sub-column of a stage, archived ones counted apart (#2368).

    The Stage settings panel warns "N cards will move" before a save. The
    client only holds active cards, but ``_remap`` moves archived cards too
    (they carry ``gates_passed`` and come back where they were), so the panel
    reads the server's counts. A card's sub-column is
    ``min(gates_passed, last)``, the clamp ``_remap`` uses. One aggregate
    query; a plain column returns ``[]``.

    Authorization is the caller's (board admin only, like the save).
    """
    # The URL only says [0-9]+; an id past the column type's range would overflow
    # the query parameter (a 500), so it is the same 404 as an unknown id.
    if not id_in_db_range(int(column_id)):
        raise ColumnNotFound()
    column = Column.objects.filter(board=board, pk=column_id).first()
    if column is None:
        raise ColumnNotFound()
    subs = list(SubColumn.objects.filter(column=column).order_by("position", "id"))
    if not subs:
        return []
    out = [{"id": s.pk, "cards": 0, "archived_cards": 0} for s in subs]
    rows = (
        Card.objects.filter(board=board, column=column)
        .values("gates_passed")
        .annotate(
            active=Count("pk", filter=Q(archived_at__isnull=True)),
            archived=Count("pk", filter=Q(archived_at__isnull=False)),
        )
        .order_by()
    )
    for row in rows:
        entry = out[min(max(row["gates_passed"], 0), len(subs) - 1)]
        entry["cards"] += row["active"]
        entry["archived_cards"] += row["archived"]
    return out


def stage_lane_exceptions(field_ids):
    """The sorted ``(swimlane_id, field_id)`` exceptions of these track fields.

    Exceptions are keyed (swimlane, field), not by stage, so a stage's are the
    ones naming its tracks. One query; the configuration save's ``base`` and
    the stage audit row read the same set (#3116, #3117).
    """
    if not field_ids:
        return []
    return sorted(
        SwimlaneTrackException.objects.filter(field_definition_id__in=field_ids)
        .values_list("swimlane_id", "field_definition_id")
    )


def clear_orphan_lane_exceptions(field_ids):
    """Delete lane exceptions of fields no stage tracks any more; return the lane ids.

    Exceptions are keyed (swimlane, field), not by stage, so one stays while
    any stage still tracks the field. With the last track gone nothing in the
    product can show or edit it, yet it would go on reading "not applicable"
    in entry requirements and the dimension matrix (#2832). Call inside the
    write's transaction, after the tracks are removed, with ``field_ids``
    locked by ``lock_track_fields`` before the removal (#2835): otherwise a
    concurrent removal of the field's other track is not seen here.
    """
    if not field_ids:
        return set()
    orphans = SwimlaneTrackException.objects.filter(field_definition_id__in=field_ids).exclude(
        field_definition_id__in=StageTrack.objects.filter(
            field_definition_id__in=field_ids,
        ).values("field_definition_id"),
    )
    lane_ids = set(orphans.values_list("swimlane_id", flat=True))
    if lane_ids:
        orphans.delete()
    return lane_ids


def record_lane_updates(board_id, lane_ids, actor_id):
    """One ``swimlane_updated`` per lane whose exceptions changed (deferred to commit)."""
    if not lane_ids:
        return
    from ..serializers import SwimlaneSerializer, _swimlane_custom_field_prefetch
    from .swimlane_team import team_prefetch

    lanes = Swimlane.objects.filter(pk__in=lane_ids, board_id=board_id).select_related("board", "health_status_changed_by").prefetch_related(
        _swimlane_custom_field_prefetch(), "track_exceptions", team_prefetch(),
    ).order_by("position", "pk")
    for lane in lanes:
        _broadcast.record_board_event(
            board_id, _broadcast.EVT_SWIMLANE_UPDATED, SwimlaneSerializer(lane).data,
            actor_id=actor_id,
        )


def record_pinned_lane_updates(board_id, actor_id):
    """Re-send every lane that carries a manual health pin (#2248).

    A pinned lane's ``health_review_due_at`` is computed from the board's
    ``health_review_days`` on read, so a change to that setting leaves an open
    lane view with a stale cue. Unpinned lanes have no cue, so nothing about
    them changed. One helper for the REST PATCH and the Django admin so the two
    write paths cannot drift.
    """
    from groups.health import valid_health_status

    pinned = [
        pk for pk, st in Swimlane.objects.filter(board_id=board_id).values_list("pk", "health_status")
        if valid_health_status(st)
    ]
    record_lane_updates(board_id, pinned, actor_id)


def save_stage(*, actor, board, column_id, data):
    """Save a column's stage settings atomically; return ``(column, remapped, lanes)``.

    ``data`` keys, each optional (omitted = unchanged):

    * ``sub_columns``: ``[{"id"?: int, "name": str}]`` in order. An entry with
      an ``id`` keeps (and may rename) that sub-column; one without is new.
      ``[]`` turns the stage back into a plain column.
    * ``tracks``: ordered dimension field ids. Removing a track keeps the field
      and card values; if no other stage tracks the field, its lane
      exceptions are deleted too (#2832).
    * ``not_applicable``: ``[{"swimlane_id", "field_id"}]``, replacing the
      exceptions for this stage's tracks (other dimensions are untouched).

    Authorization is the caller's (board admin only).
    """
    for _attempt in range(_ATTEMPTS):
        try:
            return _save_stage_attempt(actor=actor, board=board, column_id=column_id, data=data)
        except _CellGainedCard:
            continue
    raise VersionConflict(None, detail=(
        "Cards kept moving into this column while its settings were being saved. "
        "Nothing was changed. Please try again."
    ))


DIMENSIONS_OFF_TRACK_MSG = (
    "Checks is off on this board, so a column can't show one. "
    "Turn Checks on in Board settings, Cards first."
)


def _refuse_new_tracks_while_dimensions_off(*, board, column, fields):
    """Refuse a track this stage does not have yet while Dimensions is off (#2891).

    The other half of the owner ruling of 2026-12-05: the switch cannot turn
    off while a stage track exists (``BoardSerializer.update``), and a track
    cannot be added while it is off. Race-safe because the caller holds the
    board row lock (``FOR NO KEY UPDATE``), the lock the board PATCH takes, and
    the switch is read after taking it. A track the stage already has is kept
    (reorder and removal stay allowed).
    """
    from ..card_sections import stored_card_sections

    stored = Board.objects.filter(pk=board.pk).values_list("card_sections", flat=True).first()
    if stored_card_sections(stored)["dimensions"]:
        return
    existing = set(StageTrack.objects.filter(column=column).values_list("field_definition_id", flat=True))
    if any(field.pk not in existing for field in fields):
        raise StageValidationError({"tracks": [DIMENSIONS_OFF_TRACK_MSG]})


def lock_stage_rows(*, board, column_id):
    """Lock board, the column's cards, then the column; return ``(column, cards)``.

    The order every board-scoped write takes (board -> cards -> column). The
    board row is taken on every stage save, not only one that sends
    ``tracks`` (#2891), so this save, the column configuration save (#3116)
    and the column PATCH (board, then column) share one order. The cards are
    in pk order, archived included: they carry ``gates_passed`` too. Raises
    ``_CellGainedCard`` when a card committed into the column while this
    waited; the caller retries the attempt. Call inside ``transaction.atomic``.
    """
    if Board.objects.select_for_update(no_key=True).filter(pk=board.pk).first() is None:
        raise ColumnNotFound()
    locked_ids = list(
        Card.objects.filter(board=board, column_id=column_id)
        .select_for_update(of=("self",)).order_by("pk").values_list("pk", flat=True)
    )
    column = (
        Column.objects.select_for_update(no_key=True)
        .filter(board=board, pk=column_id).first()
    )
    if column is None:
        raise ColumnNotFound()
    cards = list(Card.objects.filter(board=board, column=column).order_by("pk"))
    if {c.pk for c in cards} - set(locked_ids):
        raise _CellGainedCard()
    return column, cards


def _save_stage_attempt(*, actor, board, column_id, data):
    from .setting_changes import column_stage_state, record_column_stage_change

    with transaction.atomic():
        column, cards = lock_stage_rows(board=board, column_id=column_id)
        before = column_stage_state(column)
        remapped, changed_lanes = apply_stage(actor=actor, board=board, column=column, cards=cards, data=data)
        # #3117: one audit row when the sub-columns or tracks changed.
        record_column_stage_change(column=column, actor=actor, before=before)
        _broadcast_stage(board, column, remapped, changed_lanes, actor)
    return column, remapped, changed_lanes


def apply_stage(*, actor, board, column, cards, data):
    """Write the stage parts of ``data``; return ``(remapped, changed_lanes)``.

    The caller holds ``lock_stage_rows`` in an open transaction, audits the
    saved column and broadcasts; other columns whose lane exceptions this
    changes are audited here. No broadcast here, so the column configuration save (#3116)
    sends one ``column.updated`` for the whole save.
    """
    from .setting_changes import record_column_cascade_changes, snapshot_column_cascade

    old_subs = list(SubColumn.objects.filter(column=column).order_by("position", "id"))
    remapped = []
    if "sub_columns" in data:
        plan = _clean_sub_columns(column, data["sub_columns"], old_subs)
        changes = _remap(cards, old_subs, plan)
        kept = {e.pk for e, _ in plan if e is not None}
        SubColumn.objects.filter(column=column).exclude(pk__in=kept).delete()
        # Two passes, like CustomFieldDefinition reorders: move kept rows
        # off every final (position, name) first, then write the finals.
        for existing, _name in plan:
            if existing is not None:
                SubColumn.objects.filter(pk=existing.pk).update(
                    position=existing.position + 100, name=f"~{existing.uid}",
                )
        new_subs = []
        for idx, (existing, name) in enumerate(plan):
            if existing is None:
                new_subs.append(SubColumn.objects.create(column=column, position=idx, name=name))
            else:
                SubColumn.objects.filter(pk=existing.pk).update(position=idx, name=name)
                existing.position, existing.name = idx, name
                new_subs.append(existing)
        # Bulk writes (#2362): one INSERT for every transition and one
        # UPDATE per target sub-column for the remapped cards, so the column lock is held for a
        # constant number of queries however many cards the stage holds.
        # The cards were locked first above, so lock order is unchanged.
        transitions, updated = [], []
        for card in cards:
            if card.pk not in changes:
                continue
            new, fell_back = changes[card.pk]
            # A re-index passes no gate, so it writes no row (flow
            # metrics would count a phantom pass); only a card whose own
            # sub-column was removed falls back and is recorded.
            if fell_back:
                transitions.extend(build_gate_transitions(
                    card=card, column=column, sub_columns=new_subs,
                    from_index=card.gates_passed, to_index=new, actor=actor,
                    cause=CardGateTransition.Cause.STAGE_EDITED,
                ))
            # The card rows are locked, so the version read above is
            # current and +1 is the value the UPDATE writes.
            card.gates_passed = new
            card.version += 1
            updated.append(card)
            # ``archived`` (#3116) lets the editor say how many of the
            # moved cards are archived ones, which the board never shows.
            remapped.append({
                "id": card.pk, "gates_passed": new, "version": card.version,
                "archived": card.archived_at is not None,
                # ``moved`` (#3116): the card's own sub-column was removed and
                # it now sits in another. False for a pure re-index, which
                # keeps the card in its sub-column at a new position.
                "moved": fell_back,
            })
        if transitions:
            CardGateTransition.objects.bulk_create(transitions)
        # One conditional UPDATE per target index rather than bulk_update's
        # CASE chain (a statement that grows with the card count, and that
        # SQLite splits at its parameter limit). Every remapped card's
        # version goes up by one, so only gates_passed differs, and a stage
        # has at most four sub-columns: at most four UPDATEs.
        by_target = {}
        for card in updated:
            by_target.setdefault(card.gates_passed, []).append(card.pk)
        for new, pks in sorted(by_target.items()):
            Card.objects.filter(pk__in=pks).update(gates_passed=new, version=F("version") + 1)

    changed_lanes = set()
    if "tracks" in data:
        raw_tracks = _check_track_ids(data["tracks"])
        # Old and new track fields, locked before tracks or is_dimension
        # are read (#2835). The column is held, so its own tracks cannot
        # change between this read and the lock.
        lock_track_fields([board.pk], [
            *StageTrack.objects.filter(column=column).values_list("field_definition_id", flat=True),
            *raw_tracks,
        ])
        fields = _clean_tracks(board, raw_tracks)
        _refuse_new_tracks_while_dimensions_off(board=board, column=column, fields=fields)
        dropped = StageTrack.objects.filter(column=column).exclude(
            field_definition__in=fields,
        )
        dropped_field_ids = list(dropped.values_list("field_definition_id", flat=True))
        dropped.delete()
        changed_lanes |= clear_orphan_lane_exceptions(dropped_field_ids)
        existing = {t.field_definition_id: t for t in StageTrack.objects.filter(column=column)}
        for idx, field in enumerate(fields):
            if field.pk in existing:
                StageTrack.objects.filter(pk=existing[field.pk].pk).update(position=idx)
            else:
                StageTrack.objects.create(column=column, field_definition=field, position=idx)

    if "not_applicable" in data:
        track_ids = set(
            StageTrack.objects.filter(column=column).values_list("field_definition_id", flat=True)
        )
        pairs = _clean_exceptions(board, data["not_applicable"], track_ids)
        current = set(
            SwimlaneTrackException.objects.filter(
                swimlane__board=board, field_definition_id__in=track_ids,
            ).values_list("swimlane_id", "field_definition_id")
        )
        # #3117: exceptions are keyed (swimlane, field) board-wide, so an edit
        # here changes the audited stage of every other column tracking one of
        # these fields. The caller audits only the saved column. Track changes
        # above cannot reach another column: an exception is dropped with a
        # track only when no stage tracks its field any more.
        siblings = []
        if current != pairs:
            changed_fields = {field for _lane, field in current ^ pairs}
            siblings = snapshot_column_cascade(list(
                StageTrack.objects.filter(column__board=board, field_definition_id__in=changed_fields)
                .exclude(column=column).values_list("column_id", flat=True).distinct()
            ))
        for lane, field in current - pairs:
            SwimlaneTrackException.objects.filter(
                swimlane_id=lane, field_definition_id=field,
            ).delete()
            changed_lanes.add(lane)
        for lane, field in pairs - current:
            SwimlaneTrackException.objects.create(
                swimlane_id=lane, field_definition_id=field, created_by=actor,
            )
            changed_lanes.add(lane)
        record_column_cascade_changes(snapshot=siblings, actor=actor)

    return remapped, changed_lanes


def _broadcast_stage(board, column, remapped, changed_lanes, actor):
    """Existing ``column_updated`` / ``swimlane_updated`` events, additive keys.

    ``record_board_event`` defers the WebSocket send to ``on_commit``.
    """
    from ..serializers import ColumnSerializer
    from ..serializers import entry_requirements_prefetch as _entry_requirements_prefetch

    fresh = Column.objects.prefetch_related(
        "sub_columns", "stage_tracks__field_definition", _entry_requirements_prefetch(),
    ).get(pk=column.pk)
    payload = {**ColumnSerializer(fresh).data, "remapped": remapped}
    _broadcast.record_board_event(
        board.id, _broadcast.EVT_COLUMN_UPDATED, payload, actor_id=actor.id,
    )
    record_lane_updates(board.id, changed_lanes, actor.id)
