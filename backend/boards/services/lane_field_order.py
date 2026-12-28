"""One swimlane's own field order (#1456).

``Swimlane.custom_field_order`` is a list of swimlane custom field ids, or null for
"follows the board order". It is resolved at read time, so adding or deleting a field
writes no lane: the effective order is the listed ids that still exist, then every other
field by board position, and only while ``Board.per_swimlane_field_order`` is on. The
client half is ``laneFieldOrder`` in ``frontend/src/utils/laneBand.ts``.

Every function here must be called inside the write's transaction, with the board row
locked. A field delete and the flag's own PATCH take that row first, so what is read here
stays true until the write commits.
"""

from rest_framework.exceptions import ValidationError

from ..models import Board, Swimlane, SwimlaneCustomFieldDefinition

#: More entries than a board can have fields is never a real order.
MAX_ORDER_LENGTH = SwimlaneCustomFieldDefinition.MAX_PER_BOARD

ORDER_OFF_MSG = "This board uses one field order for all swimlanes."


def resolve_order_under_lock(board, validated_data):
    """Make a lane write's ``custom_field_order`` storable, or answer 400.

    Ids that are not fields of *board* (deleted meanwhile, or another board's) are dropped
    without a word: an error naming them would tell the caller which ids exist elsewhere,
    and the read rule ignores them anyway. A list left empty is stored as null. The flag is
    read here and not from *board*, which the viewset loaded before the lock.
    """
    if "custom_field_order" not in validated_data:
        return
    order = validated_data["custom_field_order"]
    if not order:
        validated_data["custom_field_order"] = None
        return
    if not Board.objects.filter(pk=board.pk, per_swimlane_field_order=True).exists():
        raise ValidationError({"custom_field_order": [ORDER_OFF_MSG]})
    # Compared in Python, so an id too large for the column is unknown, not a database error.
    live = set(
        SwimlaneCustomFieldDefinition.objects.filter(board=board).values_list("pk", flat=True)
    )
    validated_data["custom_field_order"] = [pk for pk in order if pk in live] or None


def clear_lane_orders(board_id):
    """Put every lane of the board back on the board order; return the ids of those that changed."""
    lanes = Swimlane.objects.filter(board_id=board_id, custom_field_order__isnull=False)
    lane_ids = list(lanes.values_list("pk", flat=True))
    if lane_ids:
        Swimlane.objects.filter(pk__in=lane_ids).update(custom_field_order=None)
    return lane_ids
