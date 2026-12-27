"""The relations between a board's live cards, for Relations view (#1387).

Edges only. The board payload already carries every live card, so the client
joins these rows to the cards it holds and no card field is exposed twice.
"""

from django.db.models import Case, IntegerField, Value, When

from ..models import CardRelation

#: The most relations one read returns. A server constant, not a query
#: parameter: the number may rise later without a contract change.
BOARD_RELATIONS_LIMIT = 500


def relations_for_board(board):
    """Return ``{"results", "total", "truncated"}`` for ``board``.

    The caller has already resolved the reader's access to ``board``.

    **Both ends are filtered by board and by archive state.** Same-board is a
    view rule with no database constraint behind it (see ``CardRelation``), so a
    stray cross-board row must not leak a card id from a board the reader may
    not open (#2229). Archived cards are left out at either end, the rule
    ``blocker_count`` follows.

    **Blocks first, then newest first.** At the limit something is dropped; it
    should be neither the ordering relation nor the one someone just added. An
    explicit ``Case``, not alphabetical order, so a later type cannot reorder it.
    """
    qs = CardRelation.objects.filter(
        from_card__board=board,
        to_card__board=board,
        from_card__archived_at__isnull=True,
        to_card__archived_at__isnull=True,
    )
    rows = list(
        qs.annotate(
            type_rank=Case(
                When(relation_type=CardRelation.Type.BLOCKS, then=Value(0)),
                default=Value(1),
                output_field=IntegerField(),
            )
        )
        .order_by("type_rank", "-id")
        .values("id", "relation_type", "from_card_id", "to_card_id")[: BOARD_RELATIONS_LIMIT + 1]
    )
    truncated = len(rows) > BOARD_RELATIONS_LIMIT
    # The extra row says whether a COUNT is needed, so the usual board pays one query.
    total = qs.count() if truncated else len(rows)
    return {
        "results": [
            {
                "id": row["id"],
                "relation_type": row["relation_type"],
                "from_card": row["from_card_id"],
                "to_card": row["to_card_id"],
            }
            for row in rows[:BOARD_RELATIONS_LIMIT]
        ],
        "total": total,
        "truncated": truncated,
    }
