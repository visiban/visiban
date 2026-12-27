"""My view: one user's own swimlane order on one board (#2705, ADR 0040).

Every function takes the board the caller was already authorized for, and reads
or writes only that user's row. Nothing here broadcasts, records a board event
or writes ``Swimlane.position``: the order is private to its owner.

:func:`save_own_view`, :func:`clear_own_view` and :func:`mark_seen` expect the caller to hold the
board row lock, which is what makes two first saves by one user leave one row.
"""

from typing import NamedTuple

from django.contrib.auth import get_user_model
from rest_framework.exceptions import ValidationError

from ..broadcast import EVT_SWIMLANE_REORDERED
from ..models import (
    BoardEvent, BoardLaneView, BoardMembership, CustomFieldDefinition, SwimlaneCustomFieldDefinition,
)
from ..permissions import SITE_ADMIN, site_admin_roster_visible
from ..utils import _get_effective_member_ids

#: One answer for a field that is deleted, on another board, of a type that
#: cannot be sorted or hidden from the caller, so it does not say which.
FIELD_REFUSED = "This field can't be used to sort the lanes of this board."


class _Field(NamedTuple):
    exists: bool
    readable: bool
    #: What the web app calls the sort: the field's name, or "Sum of <name>".
    label: str | None
    admin_only: bool


_BUILT_IN = _Field(exists=True, readable=True, label=None, admin_only=False)
_GONE = _Field(exists=False, readable=False, label=None, admin_only=False)


def _fields(board, role, keys):
    """``{key: _Field}`` for the sort keys in *keys*, in at most two queries.

    An unknown role reads as below admin, so an admin-only field stays hidden.
    """
    keys = [k for k in keys if k]
    ids = {"f": [], "sum": []}
    for key in keys:
        prefix, _, field_id = key.partition(":")
        if field_id:
            ids[prefix].append(int(field_id))
    found = {}
    if ids["f"]:
        sees_admin_only = role in (BoardMembership.Role.ADMIN, SITE_ADMIN)
        for pk, name, admin_only in SwimlaneCustomFieldDefinition.objects.filter(
            board=board, pk__in=ids["f"],
        ).values_list("pk", "name", "is_admin_only"):
            readable = sees_admin_only or not admin_only
            found[f"f:{pk}"] = _Field(True, readable, name if readable else None, admin_only)
    if ids["sum"]:
        for pk, name in CustomFieldDefinition.objects.filter(
            board=board, pk__in=ids["sum"], field_type=CustomFieldDefinition.FieldType.NUMBER,
        ).values_list("pk", "name"):
            found[f"sum:{pk}"] = _Field(True, True, f"Sum of {name}", False)
    return {key: found.get(key, _GONE) if ":" in key else _BUILT_IN for key in keys}


def _lane_order(board):
    return list(board.swimlanes.order_by("position", "id").values_list("id", flat=True))


def _on_board(ids, order):
    """*ids* in their own order, without repeats and lanes not in *order*."""
    live = set(order)
    return [i for i in dict.fromkeys(ids) if i in live]


def _order_differs(seen, current):
    """True if the lanes both lists hold are in a different order.

    Adding or deleting a lane is not a change of order.
    """
    return _on_board(seen, current) != _on_board(current, seen)


def _own(board, user):
    return BoardLaneView.objects.filter(board=board, user=user).first()


def _last_reorder(board):
    """``(actor_id, created_at)`` of the newest reorder still in the feed, or ``(None, None)``.

    Only event retention bounds the scan when a board has none. That is accepted: it runs for the admin
    summary and while a changed order is unseen, never on a load without a view.
    """
    row = (
        BoardEvent.objects.filter(board_id=board.pk, event=EVT_SWIMLANE_REORDERED)
        .order_by("-id").values_list("actor_id", "created_at").first()
    )
    return row or (None, None)


def _actor_name(board, actor_id, member_ids, reader, role):
    """The name of whoever reordered the board, if *reader* may be told it.

    None once they have left the board. A site admin with no role on the board
    is hidden from everyone but site admins, as on the roster (#1714).
    """
    if actor_id is None:
        return None
    actor = (
        get_user_model().objects.filter(pk=actor_id)
        .only("display_name", "username", "can_access_all_content").first()
    )
    if actor is None:
        return None
    if actor_id not in member_ids and not (
        actor.can_access_all_content and site_admin_roster_visible(role, reader.is_site_admin)
    ):
        return None
    return actor.display_name or actor.username


def _board_order_change(board, user, role, view, order):
    if not view.is_active or not _order_differs(view.seen_board_order, order):
        return None
    actor_id, _ = _last_reorder(board)
    if actor_id == user.pk:
        return None
    members = _get_effective_member_ids(board, site_admin_ids=())
    return {"changed_by": _actor_name(board, actor_id, members, user, role)}


def _label_to_show(field, snapshot):
    """The snapshot is only for a field that is gone.

    One that still exists but is admin-only now, or whose reader was demoted,
    has no name here.
    """
    if field is None:
        return None
    return field.label if field.exists else snapshot


def _label_to_store(field):
    return None if field is None or field.admin_only else field.label


def _sort_out(board, role, sort):
    if sort is None:
        return None
    fields = _fields(board, role, [sort["key"], sort["then_by"]])
    return {
        **sort,
        "label": _label_to_show(fields.get(sort["key"]), sort["label"]),
        "then_by_label": _label_to_show(fields.get(sort["then_by"]), sort["then_by_label"]),
    }


def state(board, user, role):
    """The body of ``GET`` and ``PUT /boards/{id}/lane-view/``."""
    view = _own(board, user)
    if view is None:
        return {"view": None, "board_order_change": None}
    order = _lane_order(board)
    return {
        "view": {
            "is_active": view.is_active,
            "kind": view.kind,
            "sort": _sort_out(board, role, view.sort),
            "lane_ids": _on_board(view.lane_ids, order),
        },
        "board_order_change": _board_order_change(board, user, role, view, order),
    }


def _sort_in(board, role, raw, order):
    """The sort to store, with server-written labels; a 400 for a field the caller cannot use."""
    if raw is None:
        return None
    # The web app ignores a tie-breaker equal to the main key; store none.
    then_by = raw["then_by"] if raw["then_by"] != raw["key"] else None
    fields = _fields(board, role, [raw["key"], then_by])
    if not all(field.readable for field in fields.values()):
        raise ValidationError({"sort": FIELD_REFUSED})
    return {
        "key": raw["key"],
        "reverse": raw["reverse"],
        "then_by": then_by,
        "empty_first": raw["empty_first"],
        "pins": _on_board(raw["pins"], order),
        "label": _label_to_store(fields.get(raw["key"])),
        "then_by_label": _label_to_store(fields.get(then_by)),
    }


def save_own_view(board, user, role, data):
    """Replace *user*'s view with *data* (validated ``LaneViewWriteSerializer``)."""
    order = _lane_order(board)
    sort = _sort_in(board, role, data.get("sort"), order)
    lane_ids = _on_board(data.get("lane_ids", []), order)
    if not data["is_active"] and sort is None and not lane_ids:
        clear_own_view(board, user)
        return
    view = _own(board, user)
    if view is None:
        view = BoardLaneView(board=board, user=user, is_active=False)
    if view.pk is None or (data["is_active"] and not view.is_active):
        # Turning the view on starts from the board order on screen now.
        view.seen_board_order = order
    view.is_active = data["is_active"]
    view.kind = data["kind"]
    view.sort = sort
    view.lane_ids = lane_ids
    view.save()


def clear_own_view(board, user):
    # Bound to a name first: scripts/check-broadcast-deferral.py reads a chained
    # ``.delete()`` as a call to the view methods of that name, which broadcast.
    own = BoardLaneView.objects.filter(board=board, user=user)
    own.delete()


def mark_seen(board, user, lanes=None, board_order=False):
    """Record what *user* has now looked at. Does nothing when they have no view."""
    view = _own(board, user)
    if view is None:
        return
    order = _lane_order(board)
    # A view that has only ever been a sort has no order made by hand to extend.
    if lanes and (view.lane_ids or view.kind == BoardLaneView.Kind.MANUAL):
        view.lane_ids = _on_board([*view.lane_ids, *lanes], order)
    if board_order:
        view.seen_board_order = order
    view.save(update_fields=["lane_ids", "seen_board_order", "updated_at"])


def summary(board, reader, role):
    """The body of ``GET /boards/{id}/lane-order-summary/``: counts, never who.

    Counts the board's own members. Including site admins with no role on it
    would reveal how many there are (#1714). A removed member keeps their row,
    like a saved filter, and is not counted.
    """
    members = _get_effective_member_ids(board, site_admin_ids=())
    actor_id, changed_at = _last_reorder(board)
    return {
        "last_changed_by": _actor_name(board, actor_id, members, reader, role),
        "last_changed_at": changed_at,
        "member_count": len(members),
        "own_order_count": BoardLaneView.objects.filter(
            board=board, is_active=True, user_id__in=members,
        ).count(),
    }
