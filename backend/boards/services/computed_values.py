"""Server-side evaluation of a board's computed values (#1851).

One evaluation reads every definition's inputs in a fixed number of queries,
whatever the number of definitions (at most eight) or swimlanes:

1. the board's swimlanes (ids, in band order),
2. the board's unarchived cards (id, swimlane, column), narrowed to the shown
   cards when the caller sends them,
3. the custom field values of every field any definition reads,
4. the done-column ids, only when a definition is scoped to open cards,
5. the card-label rows for the scoped labels, only when a definition is
   scoped to a label.

Aggregation then runs in Python. That is deliberate: values are text-backed
(``CustomFieldValue.value``), and a SQL cast fails the whole query on one
non-numeric string, which a field retyped away from number still holds. Here
such a value is skipped and counted in ``without_number``, which is what the
band's accessible text reports ("2 cards have no number").

Archived cards are never counted.
"""

from __future__ import annotations

from collections import defaultdict
from decimal import (
    ROUND_HALF_UP, Decimal, DecimalException, InvalidOperation, localcontext,
)

from ..models import Card, ComputedValueDefinition, CustomFieldDefinition, CustomFieldValue

Aggregate = ComputedValueDefinition.Aggregate
CardScope = ComputedValueDefinition.CardScope
FilterMode = ComputedValueDefinition.FilterMode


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


#: Most places an unset-decimals average keeps (the client's NUMBER_DECIMALS_MAX).
AVERAGE_PLACES_MAX = 10


def round_half_away(number, places):
    """Round a Decimal to ``places`` decimals, half away from zero (#3016).

    ``ROUND_HALF_UP`` is half away from zero in ``decimal``. The client does the
    same on scaled integers (``frontend/src/utils/exactNumber.ts``); the shared
    ``decimal_math_vectors.json`` pins the two together. A value that rounds to
    zero is a plain zero, never ``-0``.
    """
    rounded = number.quantize(Decimal(1).scaleb(-places), rounding=ROUND_HALF_UP)
    return rounded + 0 if rounded == 0 else rounded


def average(numbers):
    """Exact mean at the largest input scale + 2 places, at most 10 (#3016)."""
    scale = max(max(-n.as_tuple().exponent, 0) for n in numbers)
    return round_half_away(
        sum(numbers, Decimal(0)) / len(numbers),
        min(scale + 2, AVERAGE_PLACES_MAX),
    )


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
        return _to_json_number(average(numbers))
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


def evaluate(board, definitions, *, shown_card_ids=None, hidden_card_ids=None):
    """Return one result per definition, each with one entry per swimlane.

    ``shown_card_ids`` is the set of cards the viewer can see while a board
    filter is on, or None when no filter is on. It only ever narrows: ids that
    are not unarchived cards of ``board`` match nothing, so a caller cannot
    widen the read past the board it is authorized for. ``hidden_card_ids``
    is the complement form (every unarchived card except these); the caller
    sends one or neither. Definitions with ``filter_mode="whole_lane"`` ignore
    both.
    """
    definitions = list(definitions)
    swimlane_ids = list(
        board.swimlanes.order_by("position", "id").values_list("id", flat=True)
    )
    if not definitions:
        return []

    cards = list(
        Card.objects.filter(board=board, archived_at__isnull=True)
        .values_list("id", "swimlane_id", "column_id")
    )
    shown = None if shown_card_ids is None else set(shown_card_ids)
    if hidden_card_ids is not None:
        hidden = set(hidden_card_ids)
        shown = {card[0] for card in cards if card[0] not in hidden}

    done_columns = set()
    if any(d.card_scope == CardScope.OPEN for d in definitions):
        done_columns = set(
            board.columns.filter(is_done=True).values_list("id", flat=True)
        )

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
    numbers_by_card_field = {}
    if number_field_ids:
        for card_id, field_id, raw in CustomFieldValue.objects.filter(
            card__board=board,
            card__archived_at__isnull=True,
            field_definition_id__in=number_field_ids,
        ).values_list("card_id", "field_definition_id", "value"):
            numbers_by_card_field[(card_id, field_id)] = parse_number(raw)

    results = []
    for definition in definitions:
        shown_only = shown is not None and definition.filter_mode == FilterMode.FOLLOW
        columns = definition.scope_column_ids
        scope_columns = set(columns) if isinstance(columns, list) else set()
        numbers = defaultdict(list)
        in_scope = defaultdict(int)
        for card in cards:
            if shown_only and card[0] not in shown:
                continue
            if not _in_scope(definition, card, done_columns, card_labels, scope_columns):
                continue
            in_scope[card[1]] += 1
            if definition.field_id is None:
                continue
            number = numbers_by_card_field.get((card[0], definition.field_id))
            if number is not None:
                numbers[card[1]].append(number)

        lanes = []
        for swimlane_id in swimlane_ids:
            lane_numbers = numbers[swimlane_id]
            if definition.field_id is None:
                # A count with no field counts the cards in scope.
                value = in_scope[swimlane_id] if definition.aggregate == Aggregate.COUNT else None
                without_number = 0
            else:
                value = _aggregate(definition.aggregate, lane_numbers)
                without_number = in_scope[swimlane_id] - len(lane_numbers)
            lanes.append({
                "swimlane_id": swimlane_id,
                "value": value,
                "cards": in_scope[swimlane_id],
                "without_number": without_number,
            })
        results.append({
            "id": definition.id,
            "uid": definition.uid,
            "shown_only": shown_only,
            "lanes": lanes,
        })
    return results


def record_cascade_deleted(board_id, rows, actor_id):
    """Send ``computed_value.deleted`` for definitions a field delete cascaded.

    ``rows`` is ``[(id, uid), ...]`` read before the delete. Call inside the
    deleting transaction: ``record_board_event`` defers the publish to commit.
    At most eight rows per board, so this is never a storm.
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
