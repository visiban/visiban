"""Audit rows for board enforcement settings (#1923, #2584).

Board saves otherwise leave only a ``board.updated`` feed row, which carries
no old value and is pruned after ``BOARD_EVENT_RETENTION_DAYS``. Every toggle
that widens or relaxes who can place a card past a limit is recorded here, on
every write path that changes it (the board and swimlane create and PATCH/PUT
views, and the Django admin add and change forms).
"""

from ..card_sections import STORED_CARD_SECTION_KEYS, default_card_sections, stored_card_sections
from ..models import BoardSettingChange

# Board fields audited on every change. ``allow_assignee_override`` widens who
# can force past a Block limit; the three ``enforce_*`` flags turn limits on,
# off, or hard.
AUDITED_BOARD_SETTINGS = (
    "allow_assignee_override",
    "enforce_wip_limits",
    "enforce_wip_hard",
    "enforce_weight_limits",
    # #2894: weight limits switched to card counts (and the restore marker).
    "weight_limits_suspended",
    # #2931: moving the commitment point re-states past cycle time and age, so
    # a retrospective needs to know when it moved.
    "commitment_column_uid",
    # #2913: the board's staleness default. Columns that override it are
    # audited separately (record_column_staleness_change).
    "staleness_threshold_days",
    # #3174: the board lock that shows column rules to everyone. Display only,
    # but it overrides each member's own setting, so members (and a later
    # admin) need to know who turned it on or off, and when.
    "always_show_column_rules",
    # #1103: naming, switching or clearing the class of service field turns
    # every column's class limits on or off. Stored by field name.
    "class_of_service_field",
)

# Card section switches (#2891), one audit row per switch that changed, named
# ``card_sections.<key>`` so the setting column stays a flat, filterable name.
# ``child_cards`` is not one: it mirrors ``cards_can_have_children`` and is never
# stored, so it never changes on its own (owner ruling 2026-12-05).
AUDITED_CARD_SECTION_SETTINGS = tuple(f"card_sections.{key}" for key in STORED_CARD_SECTION_KEYS)


def _as_text(value):
    if isinstance(value, bool):
        return "true" if value else "false"
    return "" if value is None else _fit(str(value))


def _current(board, name):
    if name.startswith("card_sections."):
        return stored_card_sections(board.card_sections)[name.split(".", 1)[1]]
    if name == "class_of_service_field":
        # The name, not the id: the row must still say which field it was after
        # that field is deleted. Unique per board, so two fields never compare equal.
        field = board.class_of_service_field
        return None if field is None else field.name
    return getattr(board, name)


def snapshot_board_settings(board):
    """The audited values of ``board`` as they are now (read under the lock)."""
    return {name: _current(board, name) for name in (*AUDITED_BOARD_SETTINGS, *AUDITED_CARD_SECTION_SETTINGS)}


def record_board_setting_changes(*, board, actor, before):
    """Write one ``BoardSettingChange`` per audited field that changed.

    ``before`` is ``snapshot_board_settings`` taken under the board lock before
    the save; call this after the save, in the same transaction. One INSERT at
    most, none when nothing audited changed.
    """
    rows = [
        BoardSettingChange(
            board=board, actor=actor, setting=name,
            old_value=_as_text(old), new_value=_as_text(_current(board, name)),
        )
        for name, old in before.items()
        if _current(board, name) != old
    ]
    if rows:
        BoardSettingChange.objects.bulk_create(rows)
    return rows


def record_board_initial_settings(*, board, actor):
    """Record the audited settings a new board was created with (#2584).

    Only values that differ from the model default, as a change from it.
    """
    defaults = {name: board._meta.get_field(name).get_default() for name in AUDITED_BOARD_SETTINGS}
    defaults.update({f"card_sections.{k}": v for k, v in default_card_sections().items()})
    return record_board_setting_changes(board=board, actor=actor, before=defaults)


def record_class_field_deleted(*, board_id, name, actor):
    """Record that deleting the class of service field cleared the setting (#1103).

    The delete nulls ``Board.class_of_service_field`` in the database, so no
    board save runs and ``record_board_setting_changes`` never sees it. Every
    class limit stops applying from then on.
    """
    return BoardSettingChange.objects.create(
        board_id=board_id, actor=actor, setting="class_of_service_field", old_value=_as_text(name), new_value="",
    )


def record_swimlane_enforcement_change(*, swimlane, actor, old_value):
    """Record a change to a swimlane's ``limit_enforcement`` (#2584).

    ``setting`` names the lane by uid, which survives a rename.
    """
    if swimlane.limit_enforcement == old_value:
        return None
    return BoardSettingChange.objects.create(
        board_id=swimlane.board_id, actor=actor,
        setting=f"swimlane:{swimlane.uid}:limit_enforcement",
        old_value=_as_text(old_value), new_value=_as_text(swimlane.limit_enforcement),
    )


def record_commitment_column_lost(*, board_id, column, actor, skip_if_done=False):
    """Record that the commitment column stopped counting as one (#2968).

    Deleting the commitment column or marking it done leaves the stored uid
    untouched but makes it read as unset (``committed_column_uids``), so cycle
    time and age are measured against the ADR default from then on. No board
    field changes, so ``record_board_setting_changes`` never fires; this writes
    the effective change, old uid to null. Call under the board lock, in the
    same transaction as the column write. Returns None when ``column`` is not
    the board's commitment column.

    ``skip_if_done`` is for the delete paths: a column already done read as
    unset before the delete, so marking it done recorded the loss and a second
    row for the delete would count one effective change twice. The mark-done
    and board-move paths leave it off (the instance is already done when they
    call, or the loss is on the board it left). Reads ``is_done`` from the
    database, under the same lock, not from the possibly stale instance.
    """
    from ..models import Board, Column

    if skip_if_done and Column.objects.filter(pk=column.pk, is_done=True).exists():
        return None

    uid = Board.objects.filter(pk=board_id).values_list("commitment_column_uid", flat=True).first()
    if not uid or uid != column.uid:
        return None
    return BoardSettingChange.objects.create(
        board_id=board_id, actor=actor, setting="commitment_column_uid", old_value=uid, new_value="",
    )


def encode_column_staleness(*, never_stale, days):
    """One text value for a column's staleness setting (#2913 AC-6).

    ``""`` follows the board default, ``"14"`` is a custom number of days,
    ``"never"`` is never stale with no days stored, and ``"never:14"`` is never
    stale with 14 days kept for when it is turned off. One value, so turning
    never-stale on and off (which keeps the days) is one row, not two.
    """
    if never_stale:
        return "never" if days is None else f"never:{days}"
    return "" if days is None else str(days)


def column_staleness_value(column):
    """``encode_column_staleness`` for ``column`` as it is now."""
    return encode_column_staleness(never_stale=column.never_stale, days=column.staleness_threshold_days)


def record_column_staleness_change(*, column, actor, old_value):
    """Record a change to a column's staleness setting (#2913 AC-6).

    ``old_value`` is :func:`column_staleness_value` of the row read under the
    column lock before the save; call this after the save, in the same
    transaction. ``setting`` names the column by uid, which survives a rename.
    The row's ``changed_at`` is when the new threshold took effect. Returns
    None, writing nothing, when the encoded value did not change.
    """
    new_value = column_staleness_value(column)
    if new_value == old_value:
        return None
    return BoardSettingChange.objects.create(
        board_id=column.board_id, actor=actor,
        setting=f"column:{column.uid}:staleness",
        old_value=old_value, new_value=new_value,
    )


# ── Column configuration (#3117) ────────────────────────────────────────────
#
# Stage, Count as completed (``is_done``), policy and entry requirement changes
# were unaudited: a column save left only a ``column.updated`` feed row, with
# no old value, pruned after ``BOARD_EVENT_RETENTION_DAYS``. ``is_done`` matters
# most because it re-buckets past flow metrics. Each setting is one row named
# ``column:<uid>:<setting>`` (the uid survives a rename), like staleness.
#
# ``BoardSettingChange`` values are at most 100 characters, so a list-valued
# setting is stored as a short readable summary plus an 8-character digest of
# the full value: two different lists never read as the same value, and the
# summary still says what kind of change it was.

VALUE_MAX = 100


def _digest(value):
    import hashlib
    import json

    raw = json.dumps(value, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(raw.encode()).hexdigest()[:8]


def _fit(text):
    return text if len(text) <= VALUE_MAX else f"{text[:VALUE_MAX - 1]}…"


def column_policy_value(column):
    """The audited text of ``column.policy``: ``""`` when it has none."""
    policy = column.policy
    if not policy:
        return ""
    entry = policy.get("entry") or []
    done = policy.get("done") or []
    mode = policy.get("mode") or "advisory"
    return _fit(f"{mode} · entry {len(entry)} · done {len(done)} · {_digest(policy)}")


def column_class_limits_value(column):
    """The audited text of ``column.class_wip_limits`` (#1103), ``""`` when it has none.

    Names the classes, with a digest when they do not fit, and starts with the
    field id: the same names under another class field are a different setting.
    """
    stored = column.class_wip_limits
    if not stored:
        return ""
    limits = stored.get("limits") if isinstance(stored, dict) else None
    if not isinstance(limits, dict):
        return _fit(f"invalid {_digest(stored)}")
    text = f"field {stored.get('field')}: " + ", ".join(f"{name} {n}" for name, n in sorted(limits.items()))
    return text if len(text) <= VALUE_MAX else f"{text[:VALUE_MAX - 10]}… {_digest(stored)}"


def column_requirements_value(column):
    """The audited text of a column's entry requirements and their mode.

    ``""`` when it has neither. Read from the database, so call it under the
    column lock before the save and again after it.
    """
    from ..models import Column, ColumnEntryRequirement

    rows = list(
        ColumnEntryRequirement.objects.filter(column_id=column.pk).order_by("position", "id")
        .values_list("field_definition_id", "field_set_id", "operator", "operand")
    )
    mode = Column.objects.filter(pk=column.pk).values_list("entry_enforcement", flat=True).first()
    if not rows and not mode:
        return ""
    noun = "requirement" if len(rows) == 1 else "requirements"
    return _fit(f"{mode or 'off'} · {len(rows)} {noun} · {_digest(rows)}")


def column_stage_state(column):
    """``(key, text)`` for a column's stage: sub-columns, tracks and lane exceptions.

    ``key`` compares by sub-column names, track field ids and the
    ``(swimlane_id, field_id)`` "not applicable" pairs of this stage's tracks,
    so renaming a track's field is not a stage change but adding or removing a
    lane exception is. ``text`` names the sub-columns and tracks for the
    reader and counts the exceptions, with a digest of the pairs so two
    different sets of exceptions never read the same.
    """
    from ..models import StageTrack, SubColumn
    from .stages import stage_lane_exceptions

    subs = list(SubColumn.objects.filter(column_id=column.pk).order_by("position", "id").values_list("name", flat=True))
    tracks = list(
        StageTrack.objects.filter(column_id=column.pk).order_by("position", "id")
        .values_list("field_definition_id", "field_definition__name")
    )
    pairs = stage_lane_exceptions([t[0] for t in tracks])
    key = (tuple(subs), tuple(t[0] for t in tracks), tuple(pairs))
    if not subs and not tracks:
        return key, ""
    text = " > ".join(subs) if subs else "plain"
    if tracks:
        text += " · checks: " + ", ".join(name for _id, name in tracks)
    suffix = ""
    if pairs:
        noun = "lane exception" if len(pairs) == 1 else "lane exceptions"
        suffix = f" · {len(pairs)} {noun} {_digest(pairs)}"
    if len(text) + len(suffix) > VALUE_MAX:
        text = f"{text[:VALUE_MAX - 10 - len(suffix)]}… {_digest(key)}"
    return key, text + suffix


def record_column_stage_change(*, column, actor, before):
    """One ``column:<uid>:stage`` row when the stage changed (#3117).

    Lane exceptions are part of the stage (see :func:`column_stage_state`), so
    an exception edit alone writes a row too.

    ``before`` is :func:`column_stage_state` read under the stage locks before
    the save; call this after it, in the same transaction.
    """
    key, text = column_stage_state(column)
    if key == before[0]:
        return None
    return BoardSettingChange.objects.create(
        board_id=column.board_id, actor=actor, setting=f"column:{column.uid}:stage",
        old_value=before[1], new_value=text,
    )


def record_column_requirements_change(*, column, actor, old_value):
    """One ``column:<uid>:entry_requirements`` row when they changed (#3117)."""
    new_value = column_requirements_value(column)
    if new_value == old_value:
        return None
    return BoardSettingChange.objects.create(
        board_id=column.board_id, actor=actor, setting=f"column:{column.uid}:entry_requirements",
        old_value=old_value, new_value=new_value,
    )


def snapshot_column_settings(column):
    """The audited column-row values (``is_done``, policy, the last sub-column, class limits) as they are now."""
    return {
        "is_done": column.is_done, "policy": column_policy_value(column),
        "last_sub_column_is_work": column.last_sub_column_is_work,
        "class_wip_limits": column_class_limits_value(column),
    }


def record_column_setting_changes(*, column, actor, before):
    """Audit ``is_done``, policy, ``last_sub_column_is_work`` and class limit changes (#3117, #3493, #1103).

    ``before`` is :func:`snapshot_column_settings` of the row read under the
    column lock; call this after the save, in the same transaction.

    Marking the commitment column done already writes the #2968 row (the
    commitment point reads as unset from then on). That row is the record of
    this change, so no ``is_done`` row is written beside it: one action, one
    row. Every other ``is_done`` flip, including un-marking the commitment
    column, writes ``column:<uid>:is_done``.
    """
    rows = []
    if column.is_done != before["is_done"]:
        lost = None
        if column.is_done:
            lost = record_commitment_column_lost(board_id=column.board_id, column=column, actor=actor)
        if lost is None:
            rows.append(BoardSettingChange(
                board_id=column.board_id, actor=actor, setting=f"column:{column.uid}:is_done",
                old_value=_as_text(before["is_done"]), new_value=_as_text(column.is_done),
            ))
    policy = column_policy_value(column)
    if policy != before["policy"]:
        rows.append(BoardSettingChange(
            board_id=column.board_id, actor=actor, setting=f"column:{column.uid}:policy",
            old_value=before["policy"], new_value=policy,
        ))
    # It re-counts recorded time, so past reports change with it (#3493); this
    # row is the record of when and by whom.
    if column.last_sub_column_is_work != before["last_sub_column_is_work"]:
        rows.append(BoardSettingChange(
            board_id=column.board_id, actor=actor, setting=f"column:{column.uid}:last_sub_column_is_work",
            old_value=_as_text(before["last_sub_column_is_work"]), new_value=_as_text(column.last_sub_column_is_work),
        ))
    class_limits = column_class_limits_value(column)
    if class_limits != before["class_wip_limits"]:
        rows.append(BoardSettingChange(
            board_id=column.board_id, actor=actor, setting=f"column:{column.uid}:class_wip_limits",
            old_value=before["class_wip_limits"], new_value=class_limits,
        ))
    if rows:
        BoardSettingChange.objects.bulk_create(rows)
    return rows


def snapshot_column_cascade(column_ids):
    """Stage and entry requirement audit values of columns a cascade will change.

    A delete that cascades into columns (a dimension field taking its stage
    tracks, lane exceptions and entry requirements; a field set taking its
    set-complete requirements) writes no column row of its own, so the caller
    reads this before the delete, in the same transaction, and passes it to
    :func:`record_column_cascade_changes` after it (#3117).
    """
    from ..models import Column

    if not column_ids:
        return []
    return [
        (column, column_stage_state(column), column_requirements_value(column))
        for column in Column.objects.filter(pk__in=column_ids).order_by("position", "pk")
    ]


def lane_exception_column_ids(board_id, lane_ids):
    """The board's columns whose stage tracks a field these lanes mark not applicable."""
    from ..models import StageTrack, SwimlaneTrackException

    return list(
        StageTrack.objects.filter(
            column__board_id=board_id,
            field_definition_id__in=SwimlaneTrackException.objects.filter(
                swimlane_id__in=lane_ids,
            ).values("field_definition_id"),
        ).values_list("column_id", flat=True).distinct()
    )


def record_column_cascade_changes(*, snapshot, actor):
    """``column:<uid>:stage`` and ``column:<uid>:entry_requirements`` rows for a cascade."""
    for column, stage_before, requirements_before in snapshot:
        record_column_stage_change(column=column, actor=actor, before=stage_before)
        record_column_requirements_change(column=column, actor=actor, old_value=requirements_before)
