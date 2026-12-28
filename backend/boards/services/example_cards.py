"""Example cards on a first board (#970).

A new board created with ``example_cards: true`` starts with up to three cards,
each teaching one gesture: move, open, archive. ``Board.example_card_uids``
names them until someone clears them, once, with
``POST /boards/{id}/clear-example-cards/``.

The mark lives on the board, not on the card: it concerns three cards of one
board, and "never come back" is then simply "the marker is null".
"""

from django.db.models import Exists, OuterRef, Q

from .. import broadcast as _broadcast
from ..models import BoardMembership, Card, CardActivity
from ..permissions import SITE_ADMIN

DEFAULT_LANE_NAME = "General"

# The labels are the card menu's own (``frontend/src/utils/cardActions.ts``):
# "Move to…" and "Archive card". Dragging is not offered on a phone, the menu is.
MOVE = ("Move this card", "Drag it to the next column, or choose Move to… from its ⋯ menu.")
OPEN = ("Open this card", "Details, comments, and history are all in here.")
ARCHIVE = (
    "Archive this card",
    "Choose Archive card from its ⋯ menu. Archived cards leave the board but are not deleted.",
)

# Every (title, description) an example card was ever created with. A card whose
# text is not here was rewritten by someone, whatever wrote it (the Django admin
# records no title change), so Clear keeps it. When the wording above changes,
# add the OLD pair here, or Clear keeps the untouched examples of older boards.
_KNOWN_TEXT = frozenset({MOVE, OPEN, ARCHIVE})

# Following the lessons must not block the cleanup: a move, reorder, open,
# archive or restore writes no activity row, except this one when the move went
# past a limit. Every other type (an edit, a comment, an assignee, a label, an
# event type added later) counts as the user's own work, so a new type keeps the
# card until someone decides otherwise.
_LESSON_EVENTS = frozenset({CardActivity.EventType.OVERRIDE_USED})

# Rows that hang off a card. Checked as well as the activity, because not every
# writer records one (the Django admin inlines, ``external_ref``) and because
# ``purge_card_history`` can remove the activity of a live card.
_USER_ROWS = (
    "comments", "checklist_items", "attachments", "references", "custom_field_values", "dimension_plans",
    "child_links", "parent_link", "outgoing_relations", "incoming_relations", "external_ref",
)


def _example_layout(columns):
    """Pair each example's text with the column it goes in.

    One per column when there are three: the first, a middle one, and the first
    done column (the last column on a board without one). Two columns put the
    open example next to the move one; a single column has nowhere to move to,
    so that example is left out.
    """
    first = columns[0]
    if len(columns) == 1:
        return [(first, OPEN), (first, ARCHIVE)]
    end = next((i for i, column in enumerate(columns) if i > 0 and column.is_done), len(columns) - 1)
    between = columns[1:end]
    middle = between[len(between) // 2] if between else first
    return [(first, MOVE), (middle, OPEN), (columns[end], ARCHIVE)]


def add_example_cards(board, *, actor):
    """Create the example cards on a board being created, and mark them on it.

    Call inside the create transaction, after the columns and the swimlane. A
    board with no column or no swimlane has no cell to put a card in and stays
    unmarked. Rows are inserted directly instead of through ``create_card``:
    nobody created these cards, so they get no movement, activity, hook or
    notification, and the metrics of a real board do not start with fake work.
    ``board.created`` already tells every client about the new board.
    """
    columns = list(board.columns.order_by("position", "pk"))
    lane = board.swimlanes.order_by("position", "pk").first()
    if not columns or lane is None:
        return
    filled = {}
    cards = []
    for column, (title, description) in _example_layout(columns):
        position = filled.get(column.pk, 0)
        filled[column.pk] = position + 1
        cards.append(Card(
            board=board, column=column, swimlane=lane, title=title, description=description,
            position=position, created_by=actor,
        ))
    Card.objects.bulk_create(cards)
    board.example_card_uids = [card.uid for card in cards]
    board.save(update_fields=["example_card_uids"])


def _has_user_work():
    """Whether someone put their own work in a card, as a queryset condition."""
    known = Q()
    for title, description in _KNOWN_TEXT:
        known |= Q(title=title, description=description)
    # The values an example is created with: the Django admin can change these too.
    untouched = Q(
        assignee=None, due_date=None, next_action="", blocked_at=None,
        priority=Card.Priority.MEDIUM, weight=1,
    )
    condition = ~known | ~untouched | Q(Exists(Card.labels.through.objects.filter(card=OuterRef("pk")))) | Q(Exists(
        CardActivity.objects.filter(card=OuterRef("pk")).exclude(event_type__in=_LESSON_EVENTS)
    ))
    for name in _USER_ROWS:
        relation = Card._meta.get_field(name)
        condition |= Q(Exists(
            relation.related_model.objects.filter(**{relation.field.name: OuterRef("pk")})
        ))
    return condition


def clear_example_cards(board, *, actor, role=None):
    """Delete the board's example cards and drop the mark; return ``(deleted, kept)`` uids.

    ``board`` must be the locked row, read under the lock: a second Clear that
    waited then finds the marker null and does nothing. An example that holds
    someone's own work is kept and becomes an ordinary card, as does one moved
    to another board or already deleted (neither is reported). Movements and
    activity of the deleted cards stay, as for any deleted card.

    Only a board admin or site admin may clear: the archived examples are
    deleted below without ``delete_card``, so its role checks cannot be relied
    on. ``role`` is believed only as ``_resolve_role`` allows.

    The caller sends ``board.updated``, and only when the board was marked.
    """
    from .cards import (
        NotPermitted, _broadcast_after_commit, _fire_hooks, _resolve_role, delete_card, lock_cards_for_cascade,
    )

    uids = board.example_card_uids
    if uids is None:
        return [], []
    role = _resolve_role(actor, board, role) if actor is not None else None
    if role not in (BoardMembership.Role.ADMIN, SITE_ADMIN):
        raise NotPermitted()
    examples = Card.objects.filter(board=board, uid__in=uids)
    # Card rows before the check: a comment or an edit in flight commits first
    # and is then seen, and one that starts later waits and finds the card gone.
    lock_cards_for_cascade(examples)
    kept_pks = set(examples.filter(_has_user_work()).values_list("pk", flat=True))
    deleted, kept = [], []
    for card in examples.order_by("pk"):
        if card.pk in kept_pks:
            kept.append(card.uid)
            continue
        deleted.append(card.uid)
        if card.archived_at is None:
            delete_card(actor=actor, board=board, card=card, role=role)
            continue
        # ``delete_card`` refuses an archived card. An example with a link or a
        # relation is kept, so there is no peer to tell here.
        card_id = card.pk
        card.delete()
        _broadcast_after_commit(board.pk, _broadcast.EVT_CARD_DELETED, {"card_uid": card.uid}, actor.id)
        _fire_hooks("card.deleted", card_id, board.pk, actor.id)
    board.example_card_uids = None
    board.save(update_fields=["example_card_uids", "updated_at"])
    return deleted, kept
