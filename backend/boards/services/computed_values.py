"""Server-side evaluation of a board's computed values (#1851).

One evaluation reads every definition's inputs in a fixed number of queries,
whatever the number of definitions (at most eight per placement) or cards:

1. the board's swimlanes (ids, in band order),
2. the board's unarchived cards (id, swimlane, column), narrowed to the shown
   cards when the caller sends them (or read from the caller's card queryset,
   which only narrows, #3224),
3. the custom field values of every number field any definition reads and of
   every dropdown field a definition groups by (#2664),
4. the board's columns (id, done flag, in board order), only when a definition
   is scoped to open cards or groups by column,
5. the card-label rows for the scoped labels, only when a definition is
   scoped to a label.

Every result carries ``lanes`` (one entry per swimlane, the band's shape since
#1851) and ``groups`` (one entry per swimlane, column, or dropdown choice, as
the definition's ``group_by`` says, #2664). Both come from the same pass over
the cards, so a Summary widget grouped by swimlane always matches the band.

Aggregation then runs in Python. That is deliberate: values are text-backed
(``CustomFieldValue.value``), and a SQL cast fails the whole query on one
non-numeric string, which a field retyped away from number still holds. Here
such a value is skipped and counted in ``without_number``, which is what the
band's accessible text reports ("2 cards have no number").

Archived cards are never counted.

Every result also carries the ``version`` of the definition it was computed
for (``definition_version``, #3228), and so does every definition read, so a
client shows a number only under the definition it answers.
"""

from __future__ import annotations

import hashlib
import json
from collections import defaultdict
from decimal import Decimal, DecimalException, InvalidOperation, localcontext

from ..models import Card, ComputedValueDefinition, CustomFieldDefinition, CustomFieldValue

Aggregate = ComputedValueDefinition.Aggregate
CardScope = ComputedValueDefinition.CardScope
FilterMode = ComputedValueDefinition.FilterMode
GroupBy = ComputedValueDefinition.GroupBy


#: Largest and smallest decimal exponent a value may have to be aggregated.
#: The number-field write path accepts any finite Decimal up to 500 characters,
#: so "1e999999999" can be stored; summing or rendering it would build a huge
#: int, overflow, or produce an infinite float (a 500 for every viewer). Values
#: at or beyond +/-10^15 (magnitude >= 10^15), and nonzero values whose
#: magnitude is below 10^-30, count as "no number" instead. ``adjusted()`` is
#: the exponent of the leading digit, so it must stay strictly below the max to
#: keep the bound at 10^15. Both bounds read only the leading digit: a long
#: tail of decimals behind an in-range leading digit is kept.
MAX_ADJUSTED_EXPONENT = 15
MIN_ADJUSTED_EXPONENT = -30
#: Decimal precision for the arithmetic: 1e15 x any realistic card count fits.
_PRECISION = 60


def parse_number(raw):
    """Return ``raw`` as a bounded finite Decimal, or None when it is not one."""
    if raw is None:
        return None
    try:
        number = Decimal(str(raw).strip())
    except (InvalidOperation, ValueError):
        return None
    if not number.is_finite():
        return None
    if number and not (
        MIN_ADJUSTED_EXPONENT <= number.adjusted() < MAX_ADJUSTED_EXPONENT
    ):
        return None
    return number


def _to_json_number(number):
    """Decimal to a JSON number: an int when whole, else a float."""
    if number == number.to_integral_value():
        return int(number)
    return float(number)


def _aggregate(aggregate, numbers):
    with localcontext() as ctx:
        ctx.prec = _PRECISION
        try:
            return _aggregate_in_context(aggregate, numbers)
        except DecimalException:
            # Defense in depth: parse_number bounds every input, so this
            # should not happen; degrade to "no value", never a 500.
            return None if aggregate != Aggregate.COUNT else len(numbers)


def _aggregate_in_context(aggregate, numbers):
    if aggregate == Aggregate.COUNT:
        return len(numbers)
    if not numbers:
        # No numeric values: null, which the band shows as an em dash. Never 0.
        return None
    if aggregate == Aggregate.SUM:
        return _to_json_number(sum(numbers, Decimal(0)))
    if aggregate == Aggregate.AVERAGE:
        return _to_json_number(sum(numbers, Decimal(0)) / len(numbers))
    if aggregate == Aggregate.MIN:
        return _to_json_number(min(numbers))
    if aggregate == Aggregate.MAX:
        return _to_json_number(max(numbers))
    raise ValueError(f"unknown aggregate {aggregate!r}")


def _in_scope(definition, card, done_columns, card_labels, scope_columns):
    """Whether ``card`` (id, swimlane_id, column_id) counts for ``definition``.

    Every branch that depends on an optional input denies when the input is
    absent (#1075): a label scope whose label was deleted, or a columns scope
    with no columns, counts no cards rather than every card.
    """
    card_id, _swimlane_id, column_id = card
    scope = definition.card_scope
    if scope == CardScope.ALL:
        return True
    if scope == CardScope.OPEN:
        return column_id not in done_columns
    if scope == CardScope.LABEL:
        if definition.scope_label_id is None:
            return False
        return definition.scope_label_id in card_labels.get(card_id, ())
    if scope == CardScope.COLUMNS:
        # Precomputed per definition (``scope_columns``); empty denies.
        return column_id in scope_columns
    # Unknown scope (a newer release wrote it during a rolling upgrade):
    # count nothing rather than everything.
    return False


def _group_key_fn(definition, swimlane_ids, column_ids, raw_by_card_field):
    """Return ``(order, key_of)`` for the definition's ``groups``, or None.

    ``order`` lists the group keys that are always present, in display order;
    ``key_of(card)`` names the group a card falls in. None means the
    definition has no groups: a field grouping whose field is gone or is no
    longer a dropdown (never silently regrouped as "no value", #1075), or a
    ``group_by`` this release does not know.
    """
    group_by = definition.group_by
    if group_by == GroupBy.SWIMLANE:
        return [("swimlane", i) for i in swimlane_ids], lambda card: ("swimlane", card[1])
    if group_by == GroupBy.COLUMN:
        return [("column", i) for i in column_ids], lambda card: ("column", card[2])
    if group_by != GroupBy.FIELD or definition.group_field_id is None:
        return None
    group_field = definition.group_field
    if group_field.field_type != CustomFieldDefinition.FieldType.DROPDOWN:
        return None
    raw_choices = group_field.choices_json if isinstance(group_field.choices_json, list) else []
    choices = [str(c) for c in dict.fromkeys(raw_choices)]
    choice_set = set(choices)
    field_id = group_field.id

    def key_of(card):
        raw = raw_by_card_field.get((card[0], field_id))
        if raw is None or not str(raw).strip():
            return ("none", None)
        if raw in choice_set:
            return ("choice", raw)
        return ("other", None)

    return [("choice", c) for c in choices], key_of


def _entry(definition, numbers, cards):
    """The value, card count and "no number" count of one lane or group."""
    if definition.field_id is None:
        # A count with no field counts the cards in scope.
        value = cards if definition.aggregate == Aggregate.COUNT else None
        return value, 0
    return _aggregate(definition.aggregate, numbers), cards - len(numbers)


#: Hex characters of ``definition_version``: 64 bits, ample for telling one
#: definition's successive contents apart.
VERSION_LENGTH = 16


def definition_version(definition):
    """Return a short hash of the definition content its number depends on (#3228).

    The results read and the definition read both carry it, so a client
    compares two server values and never recomputes it. A remote viewer whose
    definition list is behind an edit then holds back a result computed for the
    newer content instead of showing it under the older label and suffix.

    The inputs are what ``evaluate`` reads: calculation, field, card scope
    (label, columns), filter mode and grouping. Left out on purpose: the label
    (a rename keeps the number, as it always has on screen), position,
    placement (fixed at create), ``show_on_share_link`` and the timestamps.
    ``updated_at`` is not used because it moves on every save, including a
    rename or a share-link toggle, which would blank the number for nothing.
    The scoped column ids are sorted, because ``evaluate`` reads them as a set.
    """
    columns = definition.scope_column_ids
    content = [
        definition.aggregate,
        definition.field_id,
        definition.card_scope,
        definition.scope_label_id,
        sorted(c for c in columns if isinstance(c, int)) if isinstance(columns, list) else [],
        definition.filter_mode,
        definition.group_by,
        definition.group_field_id,
    ]
    raw = json.dumps(content, separators=(",", ":"))
    return hashlib.sha256(raw.encode()).hexdigest()[:VERSION_LENGTH]


def evaluate(board, definitions, *, shown_card_ids=None, hidden_card_ids=None, cards=None):
    """Return one result per definition: values per swimlane and per group.

    ``shown_card_ids`` is the set of cards the viewer can see while a board
    filter is on, or None when no filter is on. It only ever narrows: ids that
    are not unarchived cards of ``board`` match nothing, so a caller cannot
    widen the read past the board it is authorized for. ``hidden_card_ids``
    is the complement form (every unarchived card except these); the caller
    sends one or neither. Definitions with ``filter_mode="whole_lane"`` ignore
    both.

    ``cards`` is an optional card queryset that replaces the default "every
    unarchived card of ``board``" read (#3224: the public share passes its own
    card-set helper, so the values count exactly the cards the share serves).
    It only narrows too: it is filtered to ``board`` again here.

    Callers pass definitions with ``field`` and ``group_field`` loaded
    (``select_related``), or each costs a query.
    """
    definitions = list(definitions)
    swimlane_ids = list(
        board.swimlanes.order_by("position", "id").values_list("id", flat=True)
    )
    if not definitions:
        return []

    card_qs = (
        Card.objects.filter(board=board, archived_at__isnull=True)
        if cards is None else cards.filter(board=board)
    )
    cards = list(card_qs.values_list("id", "swimlane_id", "column_id"))
    shown = None if shown_card_ids is None else set(shown_card_ids)
    if hidden_card_ids is not None:
        hidden = set(hidden_card_ids)
        shown = {card[0] for card in cards if card[0] not in hidden}

    # One columns read serves both the open-cards scope and column grouping.
    done_columns = set()
    column_ids = []
    if any(
        d.card_scope == CardScope.OPEN or d.group_by == GroupBy.COLUMN for d in definitions
    ):
        for column_id, is_done in board.columns.order_by("position", "id").values_list(
            "id", "is_done"
        ):
            column_ids.append(column_id)
            if is_done:
                done_columns.add(column_id)

    card_labels = defaultdict(set)
    label_ids = {
        d.scope_label_id for d in definitions
        if d.card_scope == CardScope.LABEL and d.scope_label_id is not None
    }
    if label_ids:
        through = Card.labels.through
        for card_id, label_id in through.objects.filter(
            card__board=board, label_id__in=label_ids,
        ).values_list("card_id", "label_id"):
            card_labels[card_id].add(label_id)

    # Only number fields feed an aggregate: a field retyped away from number
    # keeps its definition, and every one of its values counts as "no number".
    number_field_ids = {
        d.field_id for d in definitions
        if d.field_id is not None
        and d.field.field_type == CustomFieldDefinition.FieldType.NUMBER
    }
    # Only dropdown fields group: a group field retyped away from dropdown
    # leaves its definition with no groups.
    group_field_ids = {
        d.group_field_id for d in definitions
        if d.group_by == GroupBy.FIELD and d.group_field_id is not None
        and d.group_field.field_type == CustomFieldDefinition.FieldType.DROPDOWN
    }
    numbers_by_card_field = {}
    raw_by_card_field = {}
    if number_field_ids or group_field_ids:
        for card_id, field_id, raw in CustomFieldValue.objects.filter(
            card__board=board,
            card__archived_at__isnull=True,
            field_definition_id__in=number_field_ids | group_field_ids,
        ).values_list("card_id", "field_definition_id", "value"):
            if field_id in number_field_ids:
                numbers_by_card_field[(card_id, field_id)] = parse_number(raw)
            if field_id in group_field_ids:
                raw_by_card_field[(card_id, field_id)] = raw

    results = []
    for definition in definitions:
        shown_only = shown is not None and definition.filter_mode == FilterMode.FOLLOW
        columns = definition.scope_column_ids
        scope_columns = set(columns) if isinstance(columns, list) else set()
        grouping = _group_key_fn(definition, swimlane_ids, column_ids, raw_by_card_field)
        key_of = grouping[1] if grouping is not None else None
        numbers = defaultdict(list)
        in_scope = defaultdict(int)
        group_numbers = defaultdict(list)
        group_cards = defaultdict(int)
        for card in cards:
            if shown_only and card[0] not in shown:
                continue
            if not _in_scope(definition, card, done_columns, card_labels, scope_columns):
                continue
            in_scope[card[1]] += 1
            group = key_of(card) if key_of is not None else None
            if group is not None:
                group_cards[group] += 1
            if definition.field_id is None:
                continue
            number = numbers_by_card_field.get((card[0], definition.field_id))
            if number is not None:
                numbers[card[1]].append(number)
                if group is not None:
                    group_numbers[group].append(number)

        lanes = []
        for swimlane_id in swimlane_ids:
            value, without_number = _entry(definition, numbers[swimlane_id], in_scope[swimlane_id])
            lanes.append({
                "swimlane_id": swimlane_id,
                "value": value,
                "cards": in_scope[swimlane_id],
                "without_number": without_number,
            })

        groups = []
        if grouping is not None:
            keys = list(grouping[0])
            # "other" and "none" appear only when some card falls in them.
            keys += [k for k in (("other", None), ("none", None)) if group_cards[k]]
            for kind, ident in keys:
                key = (kind, ident)
                value, without_number = _entry(definition, group_numbers[key], group_cards[key])
                groups.append({
                    "kind": kind,
                    "id": ident if kind in ("swimlane", "column") else None,
                    "choice": ident if kind == "choice" else None,
                    "value": value,
                    "cards": group_cards[key],
                    "without_number": without_number,
                })
        results.append({
            "id": definition.id,
            "uid": definition.uid,
            "version": definition_version(definition),
            "shown_only": shown_only,
            "lanes": lanes,
            "group_by": definition.group_by,
            "groups": groups,
        })
    return results


def record_cascade_deleted(board_id, rows, actor_id):
    """Send ``computed_value.deleted`` for definitions a field delete cascaded.

    ``rows`` is ``[(id, uid), ...]`` read before the delete. Call inside the
    deleting transaction: ``record_board_event`` defers the publish to commit.
    At most sixteen rows per board (eight per placement), so this is never a storm.
    """
    from .. import broadcast as _broadcast

    for pk, uid in rows:
        _broadcast.record_board_event(
            board_id, _broadcast.EVT_COMPUTED_VALUE_DELETED,
            {"id": pk, "uid": uid}, actor_id=actor_id,
        )


def record_cascade_updated(board_id, definition_ids, actor_id):
    """Send ``computed_value.updated`` for definitions a label delete rewrote.

    ``scope_label`` is ``SET_NULL``; ``label.deleted`` carries only the label
    uid, so clients could not otherwise learn which definitions changed.
    """
    if not definition_ids:
        return
    from .. import broadcast as _broadcast
    from ..serializers import ComputedValueDefinitionSerializer

    for definition in ComputedValueDefinition.objects.filter(pk__in=definition_ids):
        _broadcast.record_board_event(
            board_id, _broadcast.EVT_COMPUTED_VALUE_UPDATED,
            ComputedValueDefinitionSerializer(definition).data, actor_id=actor_id,
        )
