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
)

# Card section switches (#2891), one audit row per switch that changed, named
# ``card_sections.<key>`` so the setting column stays a flat, filterable name.
# ``child_cards`` is not one: it mirrors ``cards_can_have_children`` and is never
# stored, so it never changes on its own (owner ruling 2026-12-05).
AUDITED_CARD_SECTION_SETTINGS = tuple(f"card_sections.{key}" for key in STORED_CARD_SECTION_KEYS)


def _as_text(value):
    if isinstance(value, bool):
        return "true" if value else "false"
    return "" if value is None else str(value)


def _current(board, name):
    if name.startswith("card_sections."):
        return stored_card_sections(board.card_sections)[name.split(".", 1)[1]]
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
    defaults = {name: board._meta.get_field(name).default for name in AUDITED_BOARD_SETTINGS}
    defaults.update({f"card_sections.{k}": v for k, v in default_card_sections().items()})
    return record_board_setting_changes(board=board, actor=actor, before=defaults)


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
