"""Class of service limits (#1103): which stored limits apply, and how they are kept true.

A board names one of its dropdown custom fields as its class of service
(``Board.class_of_service_field``); a column can then limit how many cards of
each class it holds (``Column.class_wip_limits``). There is no class model and
no card column: a card's class is its value for that field. See
``docs/adr/0039-classes-of-service.md``.

Stored and API value: ``None`` or ``{"field": <definition id>, "limits":
{"Expedite": 1}}``. The field id is kept beside the limits so that limits
written for one class field never apply to another: when the board switches its
class field they become inert, and switching back restores them.

:func:`active_class_limits` is the one reader of that rule; the web client's
twin is ``frontend/src/utils/classLimits.ts``. Enforcement is
``boards.services.cards.enforce_column_limits``.
"""

import json

from ..models import Board, BoardSettingChange, Column, CustomFieldDefinition, CustomFieldValue

CLASS_LIMIT_MAX = 2147483647

MSG_SHAPE = "class_wip_limits must be null or an object with field and limits."
MSG_FIELD = "class_wip_limits.field must be the board's class of service field."
_NAME_SHOWN_MAX = 100


class ClassLimitsInvalid(Exception):
    """A submitted ``class_wip_limits`` value is refused; ``str(exc)`` is the message."""


def _is_limit(value):
    # bool is an int subclass: ``true`` must never read as a limit of 1.
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


def _limits_for(stored, field_id):
    """The ``{class: limit}`` map in ``stored`` when it was written for ``field_id``.

    ``{}`` for anything else, a malformed value included (a raw write or the
    admin's shell can store any JSON), so a reader never raises on it.
    """
    if field_id is None or not isinstance(stored, dict) or stored.get("field") != field_id:
        return {}
    limits = stored.get("limits")
    if not isinstance(limits, dict):
        return {}
    return {name: n for name, n in limits.items() if isinstance(name, str) and _is_limit(n)}


def active_class_limits(board, column):
    """``{class name: limit}`` for the limits of ``column`` that apply now; no query.

    A limit applies only when it was written for the board's current class
    field, so a board with no class field has none.
    """
    return _limits_for(column.class_wip_limits, board.class_of_service_field_id)


def card_class(board, card):
    """The card's class: its stored value for the board's class field, or ``""``.

    Read by ``card.pk`` rather than from a prefetch: the admin form passes a
    stand-in with only ``pk`` and ``weight``, and a create or an edit must see
    the value written in this transaction. One query.
    """
    if board.class_of_service_field_id is None or card.pk is None:
        return ""
    return CustomFieldValue.objects.filter(
        card_id=card.pk, field_definition_id=board.class_of_service_field_id,
    ).values_list("value", flat=True).first() or ""


def class_cards(*, board, column, name, exclude_card_id=None):
    """The value rows of the active cards in ``column``, any swimlane, of class ``name``.

    One row per card (``unique_together`` card and field), so ``.count()`` is a
    card count. The planner drives from ``cfv_definition_value_idx`` or the
    cards' column index, whichever is smaller.
    """
    return CustomFieldValue.objects.filter(
        field_definition_id=board.class_of_service_field_id, value=name,
        card__board=board, card__column=column, card__archived_at__isnull=True,
    ).exclude(card_id=exclude_card_id)


def same_limits(value, stored):
    """Whether ``value`` is ``stored`` sent back. Compared as JSON, not with ``==``,
    which reads ``true`` and ``1.0`` as a stored ``1`` and would save them."""
    return json.dumps(value, sort_keys=True) == json.dumps(stored, sort_keys=True)


def clean_class_limits(value, *, field, stored=None):
    """Validate a submitted value and return what to store (``None`` for no limits).

    ``field`` is the board's current class field (a definition) or ``None``,
    and ``stored`` the column's value now. The stored value sent back unchanged
    is accepted even when it is inert, so a PUT of the GET body does not fail on
    a field it does not change. A limit of null, 0 or below means no limit for
    that class, as 0 does for ``wip_limit`` (#3245).
    """
    if value is None or same_limits(value, stored):
        return value
    if not isinstance(value, dict) or set(value) != {"field", "limits"} or not isinstance(value["limits"], dict):
        raise ClassLimitsInvalid(MSG_SHAPE)
    field_id = value["field"]
    if field is None or isinstance(field_id, bool) or not isinstance(field_id, int) or field_id != field.pk:
        raise ClassLimitsInvalid(MSG_FIELD)
    choices = _choices(field)
    limits = {}
    for name, limit in value["limits"].items():
        shown = name[:_NAME_SHOWN_MAX]
        if name not in choices:
            raise ClassLimitsInvalid(f'"{shown}" is not a choice of the board\'s class of service field.')
        if limit is None:
            continue
        if isinstance(limit, bool) or not isinstance(limit, int):
            raise ClassLimitsInvalid(f'The limit for "{shown}" must be a whole number, or null for no limit.')
        if limit > CLASS_LIMIT_MAX:
            raise ClassLimitsInvalid(f'The limit for "{shown}" must be at most {CLASS_LIMIT_MAX}.')
        if limit > 0:
            limits[name] = limit
    return {"field": field.pk, "limits": limits} if limits else None


def _choices(definition):
    """The definition's choices, or none when it is not a dropdown (retyped away)."""
    if definition.field_type != CustomFieldDefinition.FieldType.DROPDOWN:
        return set()
    return set(definition.choices_json or [])


def current_class_field(board_id):
    """The board's class field as stored now, or ``None``. Read under the board
    lock, it cannot change before COMMIT: every writer of it takes that lock."""
    return CustomFieldDefinition.objects.filter(
        board_id=board_id, pk__in=_class_field_ids(board_id),
    ).first()


def _class_field_ids(board_id):
    return Board.objects.filter(pk=board_id).values("class_of_service_field_id")


def is_class_field(definition):
    """Whether ``definition`` is its board's class of service field."""
    if definition is None or definition.pk is None:
        return False
    return definition.pk in _class_field_ids(definition.board_id).values_list(
        "class_of_service_field_id", flat=True,
    )


def sync_limits_to_choices(*, definition, renames, actor):
    """Follow a saved choice list: rename or prune the class limits keyed by it.

    Covers every column whose stored limits were written for ``definition``,
    also when the board has since switched to another class field: those limits
    are inert, and switching back must not restore a name nobody can pick. One
    audit row per changed column. Returns the changed columns' ids in board
    order, for the caller to send ``column.updated``.

    Call in the definition save's transaction, after the save: the board row,
    the cards and the definition row are locked by then, and the column rows
    are locked here, so the order stays board -> cards -> definition -> column.
    The columns are locked in pk order, not board order: a card move and a
    column reorder lock them by pk without the board row first, so any other
    order deadlocks against them on a reordered board.
    """
    from .setting_changes import column_class_limits_value

    locked = list(Column.objects.select_for_update(no_key=True).filter(
        board_id=definition.board_id, class_wip_limits__isnull=False,
    ).order_by("pk"))
    columns = [
        c for c in sorted(locked, key=lambda c: (c.position, c.pk))
        if isinstance(c.class_wip_limits, dict) and c.class_wip_limits.get("field") == definition.pk
    ]
    choices = _choices(definition)
    changed, rows = [], []
    for column in columns:
        # One pass over the old map, so a swap does not rename a key twice.
        limits = {
            renames.get(name, name): n
            for name, n in _limits_for(column.class_wip_limits, definition.pk).items()
            if renames.get(name, name) in choices
        }
        value = {"field": definition.pk, "limits": limits} if limits else None
        if value == column.class_wip_limits:
            continue
        old = column_class_limits_value(column)
        column.class_wip_limits = value
        changed.append(column)
        rows.append(BoardSettingChange(
            board_id=column.board_id, actor=actor, setting=f"column:{column.uid}:class_wip_limits",
            old_value=old, new_value=column_class_limits_value(column),
        ))
        # One UPDATE each, not bulk_update: that would write a cleared value as
        # JSON null instead of SQL NULL.
        column.save(update_fields=["class_wip_limits"])
    if rows:
        BoardSettingChange.objects.bulk_create(rows)
    return [column.pk for column in changed]
