"""The open checks one user owns, across every board they can open (#3497).

A "check" is a dimension on a card; its owner is ``CardDimensionPlan.owner``,
who is often not the card's assignee. Backs
``GET /api/v1/cards/dimension-plans/mine/`` and Home's "My checks".

Two rules shape the read:

* **Access.** Every plan is matched against the ids of the boards
  ``get_accessible_boards_queryset`` returns for the caller, never on
  ``owner_id`` alone: removing a member does not clear the plans they own.
* **Open.** ``dimension_matrix._cell_resolution`` decides, the rule behind the
  matrix's cells and counts. It reads a JSON mapping per dimension, so it runs
  in Python, over every candidate row: slicing in SQL first could fill the page
  with done checks and hide open ones behind them. The candidate read is
  narrow (no joins into full rows); only the listed plans are loaded in full.

The query count does not depend on the number of boards or checks: accessible
boards (plus one query per level of the caller's group tree), candidates,
dimensions, listed plans.
"""

from django.db.models import Exists, F, OuterRef, Subquery

from ..card_sections import stored_card_sections
from ..models import (
    CardDimensionPlan, CustomFieldDefinition, CustomFieldValue, SwimlaneTrackException,
)
from .dimension_matrix import OPEN_RESOLUTIONS, _cell_resolution

#: Rows returned at most. Fixed, with no query parameter to raise it: Home
#: shows five and expands to this, and the count says how many there are.
MY_DIMENSION_PLANS_LIMIT = 50


def _candidates(user, board_ids):
    """Every plan the user owns on a live card of ``board_ids``, in list order.

    Tuples of (plan pk, field id, value, lane marks the field not applicable).
    A plan is kept when its field stops being a dimension. The default manager
    already hides those (#3488); ``is_dimension`` is repeated here so this read
    does not depend on which manager it goes through.
    The field must belong to the card's own board: access is checked on that
    board, and a plan left behind by a card moved in the Django admin would name
    a field of the old one.
    """
    return list(
        CardDimensionPlan.objects.filter(
            owner_id=user.pk,
            field_definition__is_dimension=True,
            card__board_id__in=board_ids,
            field_definition__board_id=F("card__board_id"),
            card__archived_at__isnull=True,
            card__column__is_done=False,
        )
        .annotate(
            _value=Subquery(
                CustomFieldValue.objects.filter(
                    card_id=OuterRef("card_id"), field_definition_id=OuterRef("field_definition_id"),
                ).values("value")[:1]
            ),
            _lane_na=Exists(SwimlaneTrackException.objects.filter(
                field_definition_id=OuterRef("field_definition_id"),
                swimlane_id=OuterRef("card__swimlane_id"),
            )),
        )
        .order_by(
            F("target_date").asc(nulls_last=True), "card_id",
            "field_definition__position", "field_definition_id",
        )
        .values_list("pk", "field_definition_id", "_value", "_lane_na")
    )


def owned_open_checks(user):
    """``(count, plans)``: how many open checks ``user`` owns, and the first
    :data:`MY_DIMENSION_PLANS_LIMIT` as :class:`CardDimensionPlan` rows with
    their card, board, column and field loaded and ``check_value`` set (the
    dimension's value, or None when it has none).

    Soonest target date first, no date last. Checks on a board that hides its
    Dimensions card section are left out: the opened card on that board has no
    Dimensions section, so a row here would open a card without the check on it
    (the Matrix layout still shows it).
    """
    # Imported here: views import services, so a module-level import is a cycle.
    from ..views._helpers import get_accessible_boards_queryset

    # A literal id list, not a subquery, for planning cost (#1805).
    board_ids = frozenset(get_accessible_boards_queryset(user).values_list("id", flat=True))
    if not board_ids:
        return 0, []
    candidates = _candidates(user, list(board_ids))
    if not candidates:
        return 0, []

    # Once per distinct dimension rather than on each candidate row, which
    # would carry the same two JSON blobs once per card.
    resolutions = {}
    for pk, choice_resolutions, sections in CustomFieldDefinition.objects.filter(
        pk__in={fid for _pk, fid, _value, _na in candidates},
    ).values_list("pk", "choice_resolutions", "board__card_sections"):
        # In Python: a missing key means on, which a JSON exclude gets wrong.
        if stored_card_sections(sections)["dimensions"]:
            resolutions[pk] = choice_resolutions

    open_checks = [
        (pk, value or None) for pk, fid, value, lane_na in candidates
        if fid in resolutions and _cell_resolution(value, resolutions[fid], lane_na) in OPEN_RESOLUTIONS
    ]
    listed = open_checks[:MY_DIMENSION_PLANS_LIMIT]
    if not listed:
        return 0, []

    # Checked again on the loaded rows, because they are a later statement: a
    # card moved to a board the caller cannot open, or a check handed to
    # someone else, drops off instead of leaking (as CardQueryViewSet does).
    loaded = {
        plan.pk: plan
        for plan in CardDimensionPlan.objects.filter(pk__in=[pk for pk, _value in listed])
        .select_related("card__board", "card__column", "field_definition")
        .defer("card__description")  # the one unbounded text column, and no row shows it
        if plan.owner_id == user.pk
        and plan.field_definition.is_dimension
        and plan.card.board_id in board_ids
        and plan.field_definition.board_id == plan.card.board_id
        and plan.card.archived_at is None
        and not plan.card.column.is_done
    }
    plans = []
    for pk, value in listed:
        plan = loaded.get(pk)
        if plan is not None:
            plan.check_value = value
            plans.append(plan)
    return len(open_checks) - (len(listed) - len(plans)), plans
