"""Column entry requirements: the server evaluator (#1923).

A column's ``ColumnEntryRequirement`` rows are AND-ed conditions a card must
meet when it moves *forward* into the column, is created in it, or is
restored into it. This module is split in two on purpose:

* ``applies_in_lane`` and ``condition_met`` are pure functions over plain
  values. They are the whole rule, and the shared fixture table
  (``frontend/src/test/fixtures/entry-requirements-cases.json``, #2582) is
  asserted against them, so the client evaluator (MR C) can be held to the
  same cases.
* ``unmet_requirements`` loads what the pure functions need for one card in
  at most three queries, and is called by ``enforce_column_limits`` while the
  caller holds the card row lock, so a concurrent value clear (``update_card``
  locks the card before writing values) cannot race the move.

The unmet list names requirements, fields and sets, and carries the
requirement's own ``operand``; it never carries a card's field value.
"""

from __future__ import annotations

import json
from decimal import Decimal, InvalidOperation

from django.db.models import Exists, OuterRef

from ..models import (
    Board, ColumnEntryRequirement, CustomFieldDefinition, CustomFieldSet, CustomFieldValue,
    SwimlaneTrackException,
)
from .column_config import as_lists

_Op = ColumnEntryRequirement.Operator
_FT = CustomFieldDefinition.FieldType

#: Field types whose values a set-complete requirement ignores. A checkbox has
#: no "unfilled" state the board shows (unset reads as unchecked), so it can
#: neither be required on its own nor hold a set back (owner, 2026-11-24).
SET_COMPLETE_IGNORED_TYPES = frozenset({_FT.CHECKBOX})

#: Operators each field type accepts. Checkbox accepts none in 1.3. A
#: dimension (a dropdown with ``is_dimension``) also accepts ``satisfied``.
OPERATORS_BY_TYPE = {
    _FT.TEXT: frozenset({_Op.FILLED}),
    _FT.URL: frozenset({_Op.FILLED}),
    _FT.DATE: frozenset({_Op.FILLED}),
    _FT.DROPDOWN: frozenset({_Op.FILLED}),
    # A stored person counts as filled after they leave the board (#1392): the
    # field still says who it was.
    _FT.PERSON: frozenset({_Op.FILLED}),
    _FT.NUMBER: frozenset({_Op.FILLED, _Op.GT, _Op.GTE, _Op.LT, _Op.LTE}),
    _FT.MULTI_SELECT: frozenset({_Op.FILLED, _Op.MIN_COUNT}),
    _FT.CHECKBOX: frozenset(),
}


def operators_for(field_type, *, is_dimension=False):
    ops = set(OPERATORS_BY_TYPE.get(field_type, ()))
    if is_dimension:
        ops.add(_Op.SATISFIED)
    return ops


def applies_in_lane(*, set_scope, set_lane_ids, lane_id):
    """Whether a requirement applies to a card in ``lane_id``.

    Lane scope is derived, never stored: a requirement follows the field set
    it belongs to (its own set for set-complete, else its field's set). An
    ungrouped field (``set_scope`` None) and an ``all`` set apply everywhere;
    a ``swimlanes`` set applies only in its listed lanes. Deleting the set, or
    moving the field out of it, therefore widens the requirement to every
    lane (owner Q3); the confirm on those paths lists the affected rows.
    """
    if set_scope is None or set_scope == CustomFieldSet.Scope.ALL:
        return True
    return lane_id is not None and lane_id in set_lane_ids


def is_filled(field_type, value):
    """"Filled" has one meaning everywhere: a stored, non-blank value.

    A cleared field has no row (``CustomFieldValue`` docstring), so ``None``
    is the usual unset; a blank string or an empty multi-select array (only a
    raw write could store either) also reads as unset.
    """
    if value is None:
        return False
    text = str(value).strip()
    if not text:
        return False
    if field_type == _FT.MULTI_SELECT:
        return _choice_count(text) > 0
    return True


def _choice_count(value):
    try:
        parsed = json.loads(value)
    except (TypeError, ValueError):
        return 0
    return len(parsed) if isinstance(parsed, list) else 0


def _number(value):
    if value is None:
        return None
    try:
        number = Decimal(str(value).strip())
    except (InvalidOperation, ValueError):
        return None
    return number if number.is_finite() else None


#: The number comparisons, operator to test (#1923; lt/lte #2718).
_NUMBER_COMPARISONS = {
    _Op.GT: lambda number, threshold: number > threshold,
    _Op.GTE: lambda number, threshold: number >= threshold,
    _Op.LT: lambda number, threshold: number < threshold,
    _Op.LTE: lambda number, threshold: number <= threshold,
}


def condition_met(
    *, operator, operand=None, field_type=None, value=None, choice_resolutions=None,
    lane_not_applicable=False, set_values=(),
):
    """Whether one requirement is met, from plain values.

    ``set_values`` is ``[(field_type, value), ...]`` for the set's fields, used
    only by ``set_complete``. ``lane_not_applicable`` is true when the card's
    lane marks the dimension not applicable (``SwimlaneTrackException``), which
    counts as satisfied. A card's own choice that resolves to
    ``not_applicable`` counts as satisfied too: "not applicable" is never a
    reason to hold a card back. An unknown operator is never met (fail closed).
    """
    if operator == _Op.FILLED:
        return is_filled(field_type, value)
    if operator == _Op.MIN_COUNT:
        threshold = _number(operand)
        return value is not None and threshold is not None and _choice_count(value) >= threshold
    if operator in _NUMBER_COMPARISONS:
        # An unset or unparsable value meets no comparison, upper bounds
        # included: "at most 20%" never reads an empty field as zero (#2718).
        number, threshold = _number(value), _number(operand)
        if number is None or threshold is None:
            return False
        return _NUMBER_COMPARISONS[operator](number, threshold)
    if operator == _Op.SATISFIED:
        if lane_not_applicable:
            return True
        if value is None:
            return False
        resolution = (choice_resolutions or {}).get(value, "open")
        return resolution in ("satisfied", "not_applicable")
    if operator == _Op.SET_COMPLETE:
        return all(
            is_filled(ft, v) for ft, v in set_values if ft not in SET_COMPLETE_IGNORED_TYPES
        )
    return False


def format_operand(operand):
    """The operand as a plain decimal string ("50000", "2.5"), or None."""
    if operand is None:
        return None
    text = format(Decimal(operand).normalize(), "f")
    return text


def describe(requirement):
    """The public ``unmet`` item for one requirement: ids, operator, operand
    and names. Never a card's value."""
    field = requirement.field_definition
    field_set = requirement.field_set or (field.field_set if field is not None else None)
    return {
        "requirement_uid": requirement.uid,
        "operator": requirement.operator,
        "operand": format_operand(requirement.operand),
        "field_uid": field.uid if field is not None else None,
        "field_name": field.name if field is not None else None,
        "field_set_uid": field_set.uid if field_set is not None else None,
        "field_set_name": field_set.name if field_set is not None else None,
    }


#: The keys of one ``describe()`` item, in order: the whole public shape of an
#: ``unmet`` item and of the stored Warn record (``CardMovement.entry_unmet``).
UNMET_ITEM_KEYS = (
    "requirement_uid", "operator", "operand",
    "field_uid", "field_name", "field_set_uid", "field_set_name",
)


def warn_record_items(record):
    """A movement's stored Warn record as the public list, or None (#2655).

    Every reader of ``CardMovement.entry_unmet`` (REST history, the card
    timeline, MCP, the JSON export) goes through this, so each serves the same
    seven keys of ``describe()`` and nothing else: the record holds ids,
    operators and names, never a card's value, and a stray key written by some
    future path cannot leak out through a transport that copied the JSON as-is.
    A record that is not a list of objects reads as None.
    """
    if not isinstance(record, list) or not record:
        return None
    items = [{key: item.get(key) for key in UNMET_ITEM_KEYS} for item in record if isinstance(item, dict)]
    return items or None


def unmet_requirements(*, column, card, swimlane_id):
    """The requirements of ``column`` that ``card`` would not meet in lane
    ``swimlane_id``, as ``describe()`` items in requirement order.

    At most three queries: the requirements (with lane membership and lane
    N/A resolved by ``Exists`` annotations), the fields of any set-complete
    set, and the card's values for every field involved.
    """
    through = CustomFieldSet.swimlanes.through
    requirements = list(
        ColumnEntryRequirement.objects.filter(column_id=column.pk)
        .select_related("field_definition__field_set", "field_set")
        .annotate(
            _own_set_in_lane=Exists(through.objects.filter(
                customfieldset_id=OuterRef("field_set_id"), swimlane_id=swimlane_id,
            )),
            _field_set_in_lane=Exists(through.objects.filter(
                customfieldset_id=OuterRef("field_definition__field_set_id"), swimlane_id=swimlane_id,
            )),
            _lane_na=Exists(SwimlaneTrackException.objects.filter(
                field_definition_id=OuterRef("field_definition_id"), swimlane_id=swimlane_id,
            )),
        )
        .order_by("position", "id")
    )
    in_scope = []
    for req in requirements:
        field_set = req.field_set or (req.field_definition.field_set if req.field_definition else None)
        in_lane = req._own_set_in_lane if req.field_set_id else req._field_set_in_lane
        lane_ids = {swimlane_id} if in_lane else set()
        if applies_in_lane(
            set_scope=field_set.scope if field_set is not None else None,
            set_lane_ids=lane_ids, lane_id=swimlane_id,
        ):
            in_scope.append(req)
    if not in_scope:
        return []

    set_ids = {r.field_set_id for r in in_scope if r.operator == _Op.SET_COMPLETE}
    set_fields = {}
    def_ids = {r.field_definition_id for r in in_scope if r.field_definition_id}
    if set_ids:
        for pk, set_id, field_type in CustomFieldDefinition.objects.filter(
            field_set_id__in=set_ids,
        ).values_list("pk", "field_set_id", "field_type"):
            set_fields.setdefault(set_id, []).append((pk, field_type))
            def_ids.add(pk)
    values = dict(
        CustomFieldValue.objects.filter(card_id=card.pk, field_definition_id__in=def_ids)
        .values_list("field_definition_id", "value")
    ) if def_ids else {}

    unmet = []
    for req in in_scope:
        field = req.field_definition
        met = condition_met(
            operator=req.operator, operand=req.operand,
            field_type=field.field_type if field else None,
            value=values.get(req.field_definition_id),
            choice_resolutions=field.choice_resolutions if field else None,
            lane_not_applicable=bool(req._lane_na),
            set_values=[(ft, values.get(pk)) for pk, ft in set_fields.get(req.field_set_id, ())],
        )
        if not met:
            unmet.append(describe(req))
    return unmet


def snapshot(unmet):
    """The ``CardOverride.unmet`` form: ids and operators only."""
    return [
        {
            "kind": "entry_requirements", "requirement_uid": u["requirement_uid"],
            "operator": u["operator"], "field_uid": u["field_uid"],
            "field_set_uid": u["field_set_uid"],
        }
        for u in unmet
    ]


# ---------------------------------------------------------------------------
# Replace-all write (PUT .../columns/{id}/entry-requirements/)
# ---------------------------------------------------------------------------

class EntryRequirementsInvalid(Exception):
    """A 400 for the replace-all write; ``errors`` is the response body.

    Field messages are held in lists, per-index ones included. DRF keeps a
    dict detail as given, so the view would otherwise render bare strings
    (#3600). ``detail`` is not a field and stays a string.
    """

    def __init__(self, errors):
        self.errors = {
            key: value if key == "detail" else as_lists(value)
            for key, value in errors.items()
        }
        super().__init__(self.errors)


def _clean_operand(operator, raw, index):
    if operator not in ColumnEntryRequirement.OPERAND_OPERATORS:
        if raw not in (None, ""):
            raise EntryRequirementsInvalid({"requirements": {index: "This operator takes no operand."}})
        return None
    number = _number(raw) if not isinstance(raw, bool) else None
    if number is None:
        raise EntryRequirementsInvalid({"requirements": {index: "Enter a number for this condition."}})
    if abs(number) >= Decimal("1e14"):
        raise EntryRequirementsInvalid({"requirements": {index: "That number is too large."}})
    if operator == _Op.MIN_COUNT and (number != number.to_integral_value() or number < 1):
        raise EntryRequirementsInvalid({"requirements": {index: "Enter a whole number of at least 1."}})
    return number.quantize(Decimal("0.000001"))


def clean_requirements(*, board, column, data, lock=True):
    """Validate a replace-all body; return ``(mode, [unsaved rows])``.

    ``lock=False`` is for the dry run (``preview_requirements``), which saves
    nothing: it reads the fields and sets without row locks, so counting a
    large column's cards never holds a lock a concurrent field write waits on.

    ``entry_enforcement`` is optional: when absent, a column that gains its
    first requirements starts in ``warn`` (the owner default) and one whose
    list is emptied goes back to NULL. An explicit ``null`` with rows keeps
    the rows and turns evaluation off (owner ruling). Every field and set is
    resolved by uid *on this board*, so a uid from another board is a 400,
    not a cross-board reference.
    """
    from ..models import Column

    if not isinstance(data, dict):
        raise EntryRequirementsInvalid({"detail": "Expected a JSON object."})
    items = data.get("requirements", [])
    if not isinstance(items, list):
        raise EntryRequirementsInvalid({"requirements": "Must be a list."})
    if len(items) > ColumnEntryRequirement.MAX_PER_COLUMN:
        raise EntryRequirementsInvalid({
            "requirements": (
                f"A column can have up to {ColumnEntryRequirement.MAX_PER_COLUMN} requirements."
            ),
        })
    modes = {c.value for c in Column.EntryEnforcement}
    if "entry_enforcement" in data:
        mode = data["entry_enforcement"]
        if mode is not None and not (isinstance(mode, str) and mode in modes):
            raise EntryRequirementsInvalid({"entry_enforcement": "Choose warn, block or hard, or null."})
    else:
        # Only the FIRST save starts in warn. A column that already has rows
        # keeps its mode, including null (switched off), so a PUT that omits
        # the key never switches evaluation back on.
        if column.entry_requirements.exists():
            mode = column.entry_enforcement
        else:
            mode = Column.EntryEnforcement.WARN.value if items else None
    if not items:
        mode = None

    # Only strings are valid uids; a list or dict from a malformed body must
    # fall through to the per-row 400, never an unhashable-type TypeError.
    field_uids = {
        i["field_uid"] for i in items
        if isinstance(i, dict) and isinstance(i.get("field_uid"), str) and i["field_uid"]
    }
    set_uids = {
        i["field_set_uid"] for i in items
        if isinstance(i, dict) and isinstance(i.get("field_set_uid"), str) and i["field_set_uid"]
    }
    # Locked so a concurrent delete either finishes first (the uid is then
    # unknown: a 400) or waits for this write, never an FK error at COMMIT.
    # In pk order, as the stage save and column delete lock track fields
    # (``stages.lock_track_fields``, #2835): two statements locking the same
    # rows in scan order could each hold one the other waits on.
    field_qs = CustomFieldDefinition.objects.select_for_update(no_key=True) if lock else CustomFieldDefinition.objects
    set_qs = CustomFieldSet.objects.select_for_update(no_key=True) if lock else CustomFieldSet.objects
    fields = {
        f.uid: f for f in field_qs.filter(board_id=board.pk, uid__in=list(field_uids)).order_by("pk")
    } if field_uids else {}
    sets = {
        s.uid: s for s in set_qs.filter(board_id=board.pk, uid__in=list(set_uids))
    } if set_uids else {}

    rows = []
    for index, item in enumerate(items):
        if not isinstance(item, dict):
            raise EntryRequirementsInvalid({"requirements": {index: "Each requirement must be an object."}})
        operator = item.get("operator")
        field_uid, set_uid = item.get("field_uid"), item.get("field_set_uid")
        if not isinstance(operator, str):
            raise EntryRequirementsInvalid({"requirements": {index: "Choose an operator."}})
        if (field_uid is not None and not isinstance(field_uid, str)) or (
            set_uid is not None and not isinstance(set_uid, str)
        ):
            raise EntryRequirementsInvalid({"requirements": {index: "Field and set uids must be strings."}})
        if bool(field_uid) == bool(set_uid):
            raise EntryRequirementsInvalid({"requirements": {index: "Name exactly one field_uid or field_set_uid."}})
        if set_uid:
            field_set = sets.get(set_uid)
            if field_set is None:
                raise EntryRequirementsInvalid({"requirements": {index: "Unknown field set on this board."}})
            if operator != _Op.SET_COMPLETE:
                raise EntryRequirementsInvalid({"requirements": {index: "A field set takes set_complete."}})
            rows.append(ColumnEntryRequirement(
                column=column, field_set=field_set, operator=operator,
                operand=_clean_operand(operator, item.get("operand"), index), position=index,
            ))
            continue
        field = fields.get(field_uid)
        if field is None:
            raise EntryRequirementsInvalid({"requirements": {index: "Unknown field on this board."}})
        allowed = operators_for(field.field_type, is_dimension=field.is_dimension)
        if operator not in allowed:
            message = (
                "Checkbox fields can't be required yet." if not allowed
                else f"A {field.field_type} field takes: {', '.join(sorted(allowed))}."
            )
            raise EntryRequirementsInvalid({"requirements": {index: message}})
        rows.append(ColumnEntryRequirement(
            column=column, field_definition=field, operator=operator,
            operand=_clean_operand(operator, item.get("operand"), index), position=index,
        ))
    return mode, rows


DIMENSIONS_OFF_REQUIREMENT_MSG = (
    "Checks is off on this board, so a requirement that a check is done "
    "can't be added. Turn Checks on in Board settings, Cards first."
)


def _refuse_new_satisfied_while_dimensions_off(*, board, column, rows):
    """Refuse a new ``satisfied`` requirement while the board's Dimensions switch is off (#2891).

    The other half of the #2831 rule (owner ruling 2026-12-05): the switch
    cannot turn off while such a requirement exists (``BoardSerializer.update``),
    and such a requirement cannot be added while it is off, since nobody could
    see the dimension the card must satisfy. Race-safe because both writes hold
    the board row lock (``FOR NO KEY UPDATE``) and this reads the switch after
    taking it. A ``satisfied`` row the column already has on the same field is
    kept as is: requirements allowed before are unaffected.
    """
    from ..card_sections import stored_card_sections

    new = [(i, r) for i, r in enumerate(rows) if r.operator == _Op.SATISFIED]
    if not new:
        return
    stored = Board.objects.filter(pk=board.pk).values_list("card_sections", flat=True).first()
    if stored_card_sections(stored)["dimensions"]:
        return
    existing = set(
        ColumnEntryRequirement.objects.filter(column=column, operator=_Op.SATISFIED)
        .values_list("field_definition_id", flat=True)
    )
    for index, row in new:
        if row.field_definition_id not in existing:
            raise EntryRequirementsInvalid({"requirements": {index: DIMENSIONS_OFF_REQUIREMENT_MSG}})


def save_requirements(*, board, column, data):
    """Replace ``column``'s requirements and mode. The caller holds the board
    and column row locks (``lock_board_and_row_or_404``): the cap is a count
    over the column's rows, and a move evaluating them locks the column."""
    mode, rows = clean_requirements(board=board, column=column, data=data)
    _refuse_new_satisfied_while_dimensions_off(board=board, column=column, rows=rows)
    ColumnEntryRequirement.objects.filter(column=column).delete()
    ColumnEntryRequirement.objects.bulk_create(rows)
    if column.entry_enforcement != mode:
        column.entry_enforcement = mode
        column.save(update_fields=["entry_enforcement"])
    return column


# ---------------------------------------------------------------------------
# Save preview (POST .../columns/{id}/entry-requirements-preview/, #2649)
# ---------------------------------------------------------------------------

#: Modes that refuse a card, so a save into one of them can strand cards.
BLOCKING_MODES = frozenset({"block", "hard"})


# Cards per value query in ``_unmet_card_ids``: bounds the ``IN`` list and the rows held at once.
_VALUE_CHUNK = 1000


def _unmet_card_ids(rows, cards):
    """The ids of ``cards`` (``[(card_id, swimlane_id)]``) that would not meet
    the requirement ``rows`` entering their column in their own lane.

    The bulk twin of ``unmet_requirements``: the same lane scoping (a row
    follows its own set, else its field's set) and the same pure
    ``applies_in_lane`` / ``condition_met`` rule, loaded for every card at
    once. Five queries plus one per ``_VALUE_CHUNK`` cards, whatever the
    number of rows, so the editor's preview never fans out per card (#2649)
    and no single ``IN`` list grows with the column.
    """
    if not rows or not cards:
        return set()
    set_id_of = {
        id(r): r.field_set_id or (r.field_definition.field_set_id if r.field_definition else None)
        for r in rows
    }
    set_ids = {s for s in set_id_of.values() if s is not None}
    scopes, lanes = {}, {}
    if set_ids:
        scopes = dict(CustomFieldSet.objects.filter(pk__in=set_ids).values_list("pk", "scope"))
        through = CustomFieldSet.swimlanes.through
        for set_id, lane_id in through.objects.filter(customfieldset_id__in=set_ids).values_list(
            "customfieldset_id", "swimlane_id",
        ):
            lanes.setdefault(set_id, set()).add(lane_id)
    def_ids = {r.field_definition_id for r in rows if r.field_definition_id}
    lane_na = set(
        SwimlaneTrackException.objects.filter(field_definition_id__in=def_ids)
        .values_list("field_definition_id", "swimlane_id")
    ) if def_ids else set()
    complete_set_ids = {r.field_set_id for r in rows if r.operator == _Op.SET_COMPLETE}
    set_fields = {}
    if complete_set_ids:
        for pk, set_id, field_type in CustomFieldDefinition.objects.filter(
            field_set_id__in=complete_set_ids,
        ).values_list("pk", "field_set_id", "field_type"):
            set_fields.setdefault(set_id, []).append((pk, field_type))
            def_ids.add(pk)
    card_ids = [card_id for card_id, _ in cards]
    values = {}
    if def_ids:
        for start in range(0, len(card_ids), _VALUE_CHUNK):
            values.update(
                ((card_id, def_id), value)
                for card_id, def_id, value in CustomFieldValue.objects.filter(
                    card_id__in=card_ids[start:start + _VALUE_CHUNK], field_definition_id__in=def_ids,
                ).values_list("card_id", "field_definition_id", "value")
            )

    unmet = set()
    for card_id, lane_id in cards:
        for req in rows:
            set_id = set_id_of[id(req)]
            if not applies_in_lane(
                set_scope=scopes.get(set_id) if set_id is not None else None,
                set_lane_ids=lanes.get(set_id, set()), lane_id=lane_id,
            ):
                continue
            field = req.field_definition
            if not condition_met(
                operator=req.operator, operand=req.operand,
                field_type=field.field_type if field else None,
                value=values.get((card_id, req.field_definition_id)),
                choice_resolutions=field.choice_resolutions if field else None,
                lane_not_applicable=(req.field_definition_id, lane_id) in lane_na,
                set_values=[
                    (ft, values.get((card_id, pk))) for pk, ft in set_fields.get(req.field_set_id, ())
                ],
            ):
                unmet.add(card_id)
                break
    return unmet


def preview_requirements(*, board, column, data):
    """What a replace-all save of ``data`` would do to the cards waiting to
    enter ``column`` (#2649), without saving anything.

    The cards counted are the active cards of the column just before
    ``column`` on the board: entry is checked on a forward move, so those are
    the cards a stricter rule holds back next ("12 cards in Discovery don't
    meet these requirements"). The first column has no such cards.

    Returns ``source_column`` (``{id, name}`` or None), ``cards`` (cards that
    do not meet the proposed requirements; 0 when the proposed mode is off)
    and ``newly_blocked`` (of those, the cards the proposed mode would refuse
    that the saved requirements let in today: the trigger for the editor's
    "Save and block entry?" confirm). Validation is ``clean_requirements``'s,
    so a body the PUT would refuse is refused here with the same 400.
    """
    from ..models import Card, Column

    mode, rows = clean_requirements(board=board, column=column, data=data, lock=False)
    source = (
        Column.objects.filter(board_id=board.pk, position__lt=column.position)
        .order_by("-position", "-id").only("pk", "name").first()
    )
    result = {
        "source_column": {"id": source.pk, "name": source.name} if source else None,
        "cards": 0, "newly_blocked": 0,
    }
    if source is None or mode is None or not rows:
        return result
    cards = list(
        Card.objects.filter(column_id=source.pk, archived_at__isnull=True)
        .order_by().values_list("pk", "swimlane_id")
    )
    proposed = _unmet_card_ids(rows, cards)
    result["cards"] = len(proposed)
    if mode in BLOCKING_MODES and proposed:
        blocked_today = set()
        if column.entry_enforcement in BLOCKING_MODES:
            saved = list(
                ColumnEntryRequirement.objects.filter(column_id=column.pk)
                .select_related("field_definition")
            )
            blocked_today = _unmet_card_ids(saved, [c for c in cards if c[0] in proposed])
        result["newly_blocked"] = len(proposed - blocked_today)
    return result


def affected_requirements_for_fields(fields):
    """``affected_requirements`` for several fields in one query (a membership
    dry run would otherwise run one query per field). Same item shape and
    ordering as the single-field form."""
    ids = [
        f.pk for f in fields
        if f.field_set is not None and f.field_set.scope == CustomFieldSet.Scope.SWIMLANES
    ]
    if not ids:
        return []
    qs = ColumnEntryRequirement.objects.select_related("column", "field_definition", "field_set").filter(
        field_definition_id__in=ids,
    )
    return _affected_items(qs)


def _affected_items(qs):
    return [
        {
            "requirement_uid": r.uid, "column_uid": r.column.uid, "column_name": r.column.name,
            "operator": r.operator,
            # A set_complete row has no field: field_uid/field_name are null
            # and field_set_name names the set (additive key, #1923).
            "field_uid": r.field_definition.uid if r.field_definition else None,
            "field_name": r.field_definition.name if r.field_definition else None,
            "field_set_name": r.field_set.name if r.field_set else None,
        }
        for r in qs.order_by("column__position", "position", "id")
    ]


def affected_requirements(*, field_set=None, field=None):
    """Requirements whose lane scope would widen to every lane if ``field_set``
    were deleted or ``field`` moved out of its set (owner Q3), as
    ``{requirement_uid, column_uid, column_name, operator, field_uid,
    field_name}`` items. Only a lane-scoped set narrows anything, so an
    ``all`` set returns nothing."""
    if field_set is None and field is not None:
        field_set = field.field_set
    if field_set is None or field_set.scope != CustomFieldSet.Scope.SWIMLANES:
        return []
    qs = ColumnEntryRequirement.objects.select_related("column", "field_definition", "field_set")
    if field is not None:
        qs = qs.filter(field_definition=field)
    else:
        # A set's own set-complete rows are deleted with it (CASCADE); only
        # its fields' conditions survive and widen.
        qs = qs.filter(field_definition__field_set=field_set)
    return _affected_items(qs)


def affected_set_complete_requirements(field_set):
    """The set's own ``set_complete`` rows. A scope change keeps the set, so
    these widen with it (``unmet_requirements`` reads the set's scope); a
    delete removes them, which is why ``affected_requirements`` omits them."""
    qs = ColumnEntryRequirement.objects.select_related("column", "field_definition", "field_set").filter(
        field_set=field_set,
    )
    return _affected_items(qs)


# ---------------------------------------------------------------------------
# What a field change does to the requirements that name the field (#3675)
# ---------------------------------------------------------------------------

#: ``requirement_problem`` codes: the field's type does not take the condition,
#: fewer choices exist than it asks for, or no choice counts as done.
PROBLEM_FIELD_TYPE = "field_type"
PROBLEM_TOO_FEW_CHOICES = "too_few_choices"
PROBLEM_NO_DONE_CHOICE = "no_done_choice"


def requirement_problem(
    *, operator, operand=None, field_type, is_dimension=False, choices=None, choice_resolutions=None,
):
    """Why no card could be filled in to meet this condition, or None (#3675).

    About the field's definition, never a card: a card that still holds a
    removed choice, or sits in a lane where the check is not applicable, may
    go on meeting the condition. An absent definition part (no choices, no
    resolutions) reads as a problem, never as fine.
    """
    if operator not in operators_for(field_type, is_dimension=is_dimension):
        return PROBLEM_FIELD_TYPE
    if operator == _Op.MIN_COUNT:
        threshold = _number(operand)
        if threshold is None or len(choices or ()) < threshold:
            return PROBLEM_TOO_FEW_CHOICES
    if operator == _Op.SATISFIED:
        resolutions = choice_resolutions or {}
        if not any(resolutions.get(c) in ("satisfied", "not_applicable") for c in choices or ()):
            return PROBLEM_NO_DONE_CHOICE
    return None


def _definition_shape(field, changes=None):
    """The definition parts ``requirement_problem`` reads, with *changes* applied."""
    changes = changes or {}
    return {
        "field_type": changes.get("field_type", field.field_type),
        "is_dimension": changes.get("is_dimension", field.is_dimension),
        "choices": changes.get("choices_json", field.choices_json),
        "choice_resolutions": changes.get("choice_resolutions", field.choice_resolutions),
    }


def _requirement_warning(req, field, problem):
    """One item of the lists below: the ``affected_requirements`` keys of the
    field-set dry run, plus the condition's number, the column's mode (null is
    off) and ``problem``."""
    return {
        "requirement_uid": req.uid, "column_uid": req.column.uid, "column_name": req.column.name,
        "operator": req.operator,
        "field_uid": field.uid if field is not None else None,
        "field_name": field.name if field is not None else None,
        "field_set_name": req.field_set.name if req.field_set else None,
        "operand": format_operand(req.operand),
        "entry_enforcement": req.column.entry_enforcement,
        "problem": problem,
    }


def _field_requirements(field):
    return (
        ColumnEntryRequirement.objects.filter(field_definition=field)
        .select_related("column", "field_set").order_by("column__position", "position", "id")
    )


def requirements_removed_with_field(field):
    """The requirements a delete of *field* removes (CASCADE), in column order."""
    return [_requirement_warning(req, field, None) for req in _field_requirements(field)]


def requirements_affected_by_change(field, changes, *, renames=None):
    """The requirements on *field* that an unsaved edit would touch, in column order.

    *changes* is the serializer's ``validated_data`` and *renames* its cleaned
    ``choice_renames``. Listed: every requirement when the edit drops a choice
    (a renamed one is not dropped), and any that gains a ``problem``. An edit
    that touches neither lists nothing, even on a field whose requirement was
    already impossible, so a plain rename never warns.
    """
    before, after = _definition_shape(field), _definition_shape(field, changes)
    kept = set(after["choices"] or ()) | set(renames or ())
    dropped = any(choice not in kept for choice in before["choices"] or ())
    items = []
    for req in _field_requirements(field):
        problem = requirement_problem(operator=req.operator, operand=req.operand, **after)
        was = requirement_problem(operator=req.operator, operand=req.operand, **before)
        if dropped or (problem is not None and problem != was):
            items.append(_requirement_warning(req, field, problem))
    return items


def impossible_requirements(*, field=None, column=None):
    """The saved requirements of one field, or of one column, that no card can
    be filled in to meet. One query. Names nothing unless asked for a field or
    a column: with neither it raises rather than scan every board."""
    if field is None and column is None:
        raise ValueError("impossible_requirements needs a field or a column")
    qs = ColumnEntryRequirement.objects.filter(field_definition__isnull=False)
    if field is not None:
        qs = qs.filter(field_definition=field)
    if column is not None:
        qs = qs.filter(column=column)
    items = []
    for req in qs.select_related("column", "field_definition", "field_set").order_by(
        "column__position", "position", "id",
    ):
        problem = requirement_problem(
            operator=req.operator, operand=req.operand, **_definition_shape(req.field_definition),
        )
        if problem is not None:
            items.append(_requirement_warning(req, req.field_definition, problem))
    return items
