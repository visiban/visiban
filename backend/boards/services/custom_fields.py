"""Persistence for per-card custom field values (#371).

This module owns *writing* values, not validating them. Validation and casting
live at the serializer boundary — the project rule — in
``boards.serializers.CustomFieldValuesField``, which hands this function a list
of ``(definition, normalized_value)`` pairs that are already known to be legal
for their types and to belong to the card's board.

What is here, and why it is not in the serializer:

* the **diff**, so that a submitted value identical to the stored one writes
  nothing and sends no signal — the difference between "the client echoed the
  representation it was given" and "the user changed something";
* the ``custom_field_value_changed`` signal fan-out, which is an OSS extension
  point (the enterprise field-change audit trail consumes it) and therefore
  must fire from exactly one place;
* the delete-on-empty rule, so that "unset" has a single representation.

It is called from inside ``boards.services.cards.update_card`` /
``create_card``'s transaction (the serializer's ``save()`` runs there), so every
write here rolls back with the card if any later step fails, and the
``card.updated`` broadcast the service defers already reflects it.

One other writer of existing card values lives here: ``rename_choice_values``
(#3489), which moves many cards from a dimension's old choice name to its new
one inside the definition save. It keeps the history row and the signal of a
normal edit, and leaves ``value_changed_at`` alone, because the card's state did
not change.
"""

from django.db.models import Case, F, Q, TextField, Value, When
from django.utils import timezone

from ..custom_field_types import activity_value_type
from ..models import (
    Card, CardActivity, CardDimensionPlan, CustomFieldValue, SwimlaneCustomFieldValue,
)
from ..signals import (
    custom_field_value_changed, swimlane_custom_field_value_changed,
)


def lock_field_cards(*, board_id, field_id, planned=False, holding=()):
    """Lock the cards a definition save is about to touch, and return them (#3488).

    ``planned`` selects the cards with a plan for the field, hidden plans
    included; ``holding`` those whose value for it is one of the given strings
    (#3489). Archived cards are included in both. With neither, nothing is
    selected and no query runs.

    Call it inside the transaction, after the board row lock and BEFORE the
    definition row lock: ``set_dimension_plan`` locks card -> field, so taking
    the cards after the definition could deadlock with it. One statement in pk
    order, ``FOR NO KEY UPDATE``, like every other multi-card lock.
    """
    wanted = Q()
    if planned:
        # all_objects: the field is not a dimension yet, so its plans are hidden.
        wanted |= Q(pk__in=CardDimensionPlan.all_objects.filter(
            field_definition_id=field_id,
        ).values("card_id"))
    if holding:
        wanted |= Q(pk__in=CustomFieldValue.objects.filter(
            field_definition_id=field_id, value__in=list(holding),
        ).values("card_id"))
    if not wanted:
        return []
    return list(
        Card.objects.select_for_update(no_key=True)
        .filter(wanted, board_id=board_id)
        .order_by("pk")
    )


def rename_choice_values(*, definition, renames, cards, actor):
    """Move ``cards`` from each old choice name in ``renames`` to its new one (#3489).

    ``renames`` is a map cleaned by ``serializers.clean_choice_renames`` and
    ``cards`` the rows ``lock_field_cards(holding=renames)`` locked in the same
    transaction. Returns the cards whose value changed, archived ones included:
    a card restored later must not come back reading as open.

    ``value_changed_at`` is deliberately not written. A rename is not a state
    change, so the age shown in the matrix must not restart.
    """
    by_id = {card.pk: card for card in cards}
    rows = CustomFieldValue.objects.filter(
        field_definition=definition, card_id__in=by_id, value__in=list(renames),
    )
    held = list(rows.order_by("card_id").values_list("card_id", "value"))
    if not held:
        return []
    # One statement: an UPDATE per pair would apply a swap or chain twice.
    rows.update(value=Case(
        *[When(value=old, then=Value(new)) for old, new in renames.items()],
        default=F("value"), output_field=TextField(),
    ))
    changed = [(by_id[card_id], old, renames[old]) for card_id, old in held]
    CardActivity.objects.bulk_create([
        CardActivity(
            card=card,
            event_type=CardActivity.EventType.CUSTOM_FIELD_CHANGED,
            from_value=old,
            to_value=new,
            actor=actor,
            item_text=definition.name[:500],
        )
        for card, old, new in changed
    ], batch_size=1000)
    # What any value edit does to its card. ``update()`` skips ``auto_now``.
    Card.objects.filter(pk__in=[card.pk for card, _, _ in changed]).update(
        version=F("version") + 1, updated_at=timezone.now(),
    )
    for card, old, new in changed:
        # Inside the transaction, once per value, like ``_apply_values``.
        custom_field_value_changed.send(
            sender=CustomFieldValue, card=card, field_definition=definition,
            old_value=old, new_value=new, actor=actor,
        )
    return [card for card, _, _ in changed]


def _apply_values(*, value_model, owner_field, owner, pairs, signal, signal_kwarg, actor,
                  stamp_field=None):
    """Shared diff-and-write for card (#371) and swimlane (#1140) field values.

    The two callers differ only in which model holds the rows, which column
    points at the owner, and which signal announces a change — everything that
    actually carries risk (the diff, the delete-on-empty rule, the bulk write
    shape, firing the signal exactly once per real change) is identical, so it
    lives here once rather than in two copies free to drift apart.

    ``stamp_field`` names a column set to the write time on every row whose
    value really changed (#2651, card values only: ``value_changed_at``). An
    echo of the stored value is skipped above the stamp, so it never moves the
    clock.

    Returns the list of ``(definition, old_value, new_value)`` triples that
    changed, so callers can distinguish a real edit from an echo.
    """
    stamp = {stamp_field: timezone.now()} if stamp_field else {}
    definitions = {definition.pk: definition for definition, _ in pairs}
    existing = {
        row.field_definition_id: row
        for row in value_model.objects.filter(
            **{owner_field: owner}, field_definition_id__in=definitions
        )
    }

    changed = []
    to_create = []
    to_update = []
    to_delete = []
    for definition, new_value in pairs:
        row = existing.get(definition.pk)
        old_value = row.value if row is not None else ""
        if old_value == new_value:
            continue
        if new_value == "":
            # Clearing: drop the row so "unset" is always the absence of a row
            # and never a row holding "".
            to_delete.append(row.pk)
        elif row is None:
            to_create.append(
                value_model(
                    **{owner_field: owner}, field_definition=definition, value=new_value,
                    **stamp,
                )
            )
        else:
            row.value = new_value
            for name, when in stamp.items():
                setattr(row, name, when)
            to_update.append(row)
        changed.append((definition, old_value, new_value))

    # Bulk-written so an owner carrying the board's full field set costs three
    # queries rather than one per field.
    if to_delete:
        value_model.objects.filter(pk__in=to_delete).delete()
    if to_create:
        value_model.objects.bulk_create(to_create)
    if to_update:
        value_model.objects.bulk_update(to_update, ["value", *stamp])

    for definition, old_value, new_value in changed:
        # Sent inside the caller's transaction — see the signal's own docs in
        # boards/signals.py for what a receiver may and may not do there.
        signal.send(
            sender=value_model,
            field_definition=definition,
            old_value=old_value,
            new_value=new_value,
            actor=actor,
            **{signal_kwarg: owner},
        )
    return changed


def apply_custom_field_values(*, card, pairs, actor=None):
    """Write *pairs* onto *card*, returning the definitions that changed.

    ``pairs`` is a list of ``(CustomFieldDefinition, value)`` tuples, where
    ``value`` is the normalized string to store; an empty string means "clear
    this field", which deletes the row rather than storing a blank one.

    Only the definitions named in ``pairs`` are touched — a PATCH that submits
    one field does not clear the others. That is what makes the field usable
    from a partial update, which is how the card endpoint is used in practice.

    Returns the list of definitions whose stored value actually changed, so a
    caller can tell a real edit from an echo of the current representation.
    """
    if not pairs:
        return []
    changed = _apply_values(
        value_model=CustomFieldValue,
        owner_field="card",
        owner=card,
        pairs=pairs,
        signal=custom_field_value_changed,
        signal_kwarg="card",
        actor=actor,
        stamp_field="value_changed_at",
    )
    # #1909 / #1921: every real change leaves a card activity row with the old
    # and new values and the actor, on every path that reaches this one writer
    # (REST and the board UI; MCP has no custom-field write tool). ``item_text`` snapshots the
    # field's name so History stays readable after a rename or delete. One
    # bulk INSERT however many fields changed.
    if changed:
        CardActivity.objects.bulk_create([
            CardActivity(
                card=card,
                event_type=CardActivity.EventType.CUSTOM_FIELD_CHANGED,
                from_value=old_value,
                to_value=new_value,
                actor=actor if getattr(actor, "pk", None) else None,
                item_text=definition.name[:500],
                value_type=activity_value_type(definition.field_type),
            )
            for definition, old_value, new_value in changed
        ])
    return [definition for definition, _, _ in changed]


def apply_swimlane_custom_field_values(*, swimlane, pairs, actor=None):
    """Write *pairs* onto *swimlane*, returning the definitions that changed.

    The row-level counterpart to :func:`apply_custom_field_values`, with the
    same contract: ``pairs`` holds ``(SwimlaneCustomFieldDefinition, value)``
    tuples already normalized and validated at the serializer boundary, an
    empty string clears (and deletes) the row, and unnamed definitions are left
    alone so a partial update stays partial.

    Called from inside ``SwimlaneViewSet.perform_update``'s transaction, so
    every write here rolls back with the swimlane if a later step fails, and
    the ``swimlane.updated`` event that view records already reflects it.
    """
    if not pairs:
        return []
    changed = _apply_values(
        value_model=SwimlaneCustomFieldValue,
        owner_field="swimlane",
        owner=swimlane,
        pairs=pairs,
        signal=swimlane_custom_field_value_changed,
        signal_kwarg="swimlane",
        actor=actor,
    )
    return [definition for definition, _, _ in changed]
