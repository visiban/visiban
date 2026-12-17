"""What an anonymous public share-link holder sees (#3224).

Two helpers, both called only after ``ShareBoardView.get``'s gate (token hash,
stored-hash check, enabler standing, expiry), inside the per-link share body:

- ``public_share_cards`` is the one card-set predicate for the share. The
  share's card list (``PublicBoardSerializer.get_cards``) and its computed
  values both read it, so any later share-side card, lane or column hiding
  narrows the values too (threat model R6). Callers reach it through this
  module's attribute (``public_share.public_share_cards(...)``), never a
  ``from`` import, so a test patching it covers both readers.
- ``public_computed_values`` evaluates the swimlane values a board admin opted
  into the link. Whole lane only: it passes no shown or hidden card set, so a
  definition's filter mode never lets a caller isolate one card (R1). It reads
  no request input, which is what keeps the per-link body cache safe to share
  between holders. It returns an allow-listed shape with no ``groups``, no
  field or column ids and no field name (R3, R4).
"""

from __future__ import annotations

from ..models import ComputedValueDefinition
from . import computed_values

# Serializer context key carrying the precomputed values into
# ``PublicBoardSerializer``. A serializer built without it serves ``[]`` and
# never evaluates (#1075, R10).
PUBLIC_COMPUTED_VALUES_CONTEXT_KEY = "public_computed_values"


def public_share_cards(board):
    """The cards a share-link holder sees: every unarchived card of ``board``."""
    return board.cards.filter(archived_at__isnull=True)


def public_definitions(board):
    """Definitions served on the share: swimlane placement, opted in.

    The placement filter stays even though the serializer refuses the flag on
    a Summary widget: a row forced true by any other writer is still never
    served (R4).
    """
    return ComputedValueDefinition.objects.filter(
        board=board,
        placement=ComputedValueDefinition.Placement.SWIMLANE,
        show_on_share_link=True,
    )


def public_computed_values(board):
    """Opted-in swimlane values for the share body, in band order."""
    definitions = list(
        public_definitions(board).select_related("field", "group_field").order_by("position", "id")
    )
    if not definitions:
        return []
    results = {
        result["id"]: result
        for result in computed_values.evaluate(
            board, definitions, cards=public_share_cards(board),
        )
    }
    served = []
    for definition in definitions:
        field = definition.field
        served.append({
            "uid": definition.uid,
            "label": definition.label,
            "aggregate": definition.aggregate,
            # Null exactly when the value counts cards (no field): the client
            # then never says "N cards have no number".
            "number_format": None if field is None else {
                "number_prefix": field.number_prefix,
                "number_suffix": field.number_suffix,
                "number_decimals": field.number_decimals,
            },
            "lanes": [
                {
                    "swimlane_id": lane["swimlane_id"],
                    "value": lane["value"],
                    "cards": lane["cards"],
                    "without_number": lane["without_number"],
                }
                for lane in results[definition.id]["lanes"]
            ],
        })
    return served
