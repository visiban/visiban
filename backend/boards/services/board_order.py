"""Optional "Save as board order" inputs to the swimlane reorder endpoint (#2699).

An admin can commit a personal lane sort as the shared order. The write is the
existing ``POST /swimlanes/reorder/`` call; this module parses the two optional
body fields that call gained, so the plain drag reorder (which sends neither) is
byte-for-byte unchanged:

``expected_order``
    The board order (every lane id, in position order) the client built its
    preview from. When it no longer matches the stored order, the save is
    refused with 409 and the current order, so one admin never silently
    overwrites another. Absent means "no check", exactly as before: the field
    is a client opt-in, never a gate a caller can pass by leaving it out,
    because the reorder's own admin check is what authorizes the write.

``board_order``
    Why the order changed: a saved sort (``reason: "sort"``, with the field the
    lanes were sorted by, or null when the sort used an admin-only lane field
    (#2886), and any card filters that shaped the counts), the
    Undo of one (``"undo"``), a restore (``"restore"``), or a lane moved by hand
    from its reorder handle (``"manual"``, #2701). It is recorded in
    the ``swimlane.reordered`` event payload together with the order the board
    had before, so Activity can say why the order is what it is and a later
    restore has the earlier order to put back. A personal sort never reaches
    the server, so it is never recorded.
"""

from django.contrib.auth import get_user_model
from rest_framework.exceptions import ValidationError

from visiban.request_shape import is_json_id

from ..models import BoardEvent

REASONS = ("sort", "undo", "restore", "manual")
# Bounds on client-supplied labels: they are stored in the event feed and sent
# to every board member, so they stay short and few.
MAX_LABEL_LENGTH = 200
MAX_CARD_FILTERS = 20

# Events that change which lanes exist or where they sit: the newest one names
# who changed the board order underneath a preview.
_ORDER_EVENTS = ("swimlane.reordered", "swimlane.created", "swimlane.deleted")


def parse_expected_order(body):
    """Return ``expected_order`` as a list of ints, or None when absent."""
    if "expected_order" not in body or body["expected_order"] is None:
        return None
    value = body["expected_order"]
    if not isinstance(value, list) or not all(is_json_id(i) for i in value):
        raise ValidationError({"expected_order": ["expected_order must be a list of integer swimlane IDs."]})
    return list(value)


def _label(value, field):
    # A NUL cannot be stored in a PostgreSQL text/jsonb value; refuse it as a 400, never a 500.
    if not isinstance(value, str) or not value.strip() or len(value) > MAX_LABEL_LENGTH or "\x00" in value:
        raise ValidationError({"board_order": [f"{field} must be a non-empty string of at most {MAX_LABEL_LENGTH} characters."]})
    return value.strip()


def parse_board_order(body):
    """Return the validated ``board_order`` object, or None when absent."""
    if "board_order" not in body or body["board_order"] is None:
        return None
    raw = body["board_order"]
    if not isinstance(raw, dict):
        raise ValidationError({"board_order": ["board_order must be an object."]})
    reason = raw.get("reason")
    if reason not in REASONS:
        raise ValidationError({"board_order": [f"reason must be one of: {', '.join(REASONS)}."]})
    sort_field = None
    card_filters = []
    if reason == "sort":
        # An explicit null records no field name: the client sends it when the sort used an
        # admin-only lane field, and Activity reads "sorted by a field" (#2886). Leaving the key out
        # is still a 400, so a client cannot drop it by accident.
        if "sort_field" not in raw:
            raise ValidationError({"board_order": ["sort_field is required when reason is sort; it may be null."]})
        sort_field = None if raw["sort_field"] is None else _label(raw["sort_field"], "sort_field")
        filters = raw.get("card_filters", [])
        if filters is None:
            filters = []
        if not isinstance(filters, list) or len(filters) > MAX_CARD_FILTERS:
            raise ValidationError({"board_order": [f"card_filters must be a list of at most {MAX_CARD_FILTERS} strings."]})
        card_filters = [_label(f, "card_filters") for f in filters]
    return {"reason": reason, "sort_field": sort_field, "card_filters": card_filters}


def last_order_changer(board_id):
    """Display name of whoever last changed this board's lanes, or None."""
    actor_id = (
        BoardEvent.objects.filter(board_id=board_id, event__in=_ORDER_EVENTS)
        .order_by("-id")
        .values_list("actor_id", flat=True)
        .first()
    )
    if actor_id is None:
        return None
    user = get_user_model().objects.filter(pk=actor_id).only("display_name", "username").first()
    if user is None:
        return None
    return user.display_name or user.username


def lanes_moved(previous_order, new_order):
    """How many lanes sit at a different index than before."""
    return sum(1 for i, lane_id in enumerate(new_order) if i >= len(previous_order) or previous_order[i] != lane_id)


def board_order_payload(meta, previous_order, new_order, actor):
    """The ``board_order`` object added to the ``swimlane.reordered`` payload."""
    return {
        "reason": meta["reason"],
        "sort_field": meta["sort_field"],
        "card_filters": meta["card_filters"],
        "lanes_moved": lanes_moved(previous_order, new_order),
        "previous_order": list(previous_order),
        # The name as it was at the time: Activity reads it from the stored row, so a later rename
        # does not rewrite history. The id lets a client tell its own save's echo from a teammate's
        # without comparing display names, which two members can share. The feed row and webhook
        # already carry the same actor as ``actor_id``; this is not new information to any reader.
        "actor_name": getattr(actor, "display_name", "") or getattr(actor, "username", ""),
        "actor_id": getattr(actor, "pk", None),
    }
