"""The single writer of ``Group.parent`` (#3036).

Every change of a group's parent goes through ``reparent_group``: today the
REST PATCH/PUT of ``parent``, and any later path (undo, bulk moves, an add-on's
own writer) must call it rather than write the column. One writer means the
authority rules, the extension guards and the change signal cannot be skipped
by a path that forgot them; ``groups/tests/test_group_parent_writer_scan_3036.py``
fails the build on any other writer.

Order inside one transaction, and why:

1. Lock the moved group and the new parent's ancestor chain in one pk-ordered
   ``SELECT ... FOR UPDATE``, the shape group create uses, so two moves (or a
   move and a create) in the same chain serialize without lock-order inversion.
2. Reload the group and re-check the move rules against the locked rows. The
   caller's earlier validation judged a snapshot; someone may have moved the
   group, or the destination's chain, since.
3. Run ``groups.hooks.GROUP_MOVE_GUARDS`` on the reloaded rows. Guards run
   under the lock, so a guard decides on the state that is about to change.
4. Write ``parent`` by primary key (``.update(parent_id=...)``), never with
   ``save()`` on an instance a guard has seen: a guard that mutates its
   arguments cannot persist anything.
5. Revoke invite and share links whose creators held admin only through the
   old ancestor chain.
6. Write the group's History row (#3032) in the same transaction. An undo
   (``undo_of``) consumes the History row of the move it reverses here, after
   the chain lock: lock order is always the group chain first, then the
   History row, so an undo and a concurrent move cannot deadlock.
7. On commit, send ``groups.signals.group_moved``.

The caller owns the ``group.updated`` broadcast: a REST update broadcasts once
for the whole request, after its other fields are saved.
"""

import logging
from dataclasses import dataclass

from datetime import timedelta

from django.contrib.auth import get_user_model
from django.db import transaction
from django.db.models import Exists, OuterRef
from django.utils import timezone
from rest_framework import serializers as drf_serializers
from rest_framework.exceptions import NotFound

from . import hooks
from .models import Group
from .signals import SOURCES, group_moved, send_after_commit

logger = logging.getLogger(__name__)


class _SystemActor:
    """The actor of a move no person made (a sync job, a management command).

    An explicit marker rather than ``None``: a missing actor is a bug and is
    refused, so a guard written with people in mind never mistakes "nobody
    passed one" for "the system did this".
    """

    __slots__ = ()
    pk = None
    id = None
    is_authenticated = False
    can_access_all_content = False

    def __repr__(self):
        return "groups.moves.SYSTEM"


SYSTEM = _SystemActor()

GROUP_MOVE_REFUSED_CODE = "group_move_refused"
GENERIC_REFUSAL = "This group can't be moved right now."
MAX_REASON_LENGTH = 200


class GroupMoveRefused(Exception):
    """A ``GROUP_MOVE_GUARDS`` guard refused the move.

    ``reason`` is the text shown to the actor and ``code`` the stable
    machine-readable reason, the same ``{detail, code}`` contract as the other
    group refusals.
    """

    code = GROUP_MOVE_REFUSED_CODE

    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason


# Undo of a move (#3032): only the actor who made it, within this window plus
# a grace for request latency, both checked server-side. After it the client
# offers "Move back...", an ordinary new move with its own confirmation.
UNDO_WINDOW_SECONDS = 10
UNDO_GRACE_SECONDS = 5

UNDO_EXPIRED = "undo_expired"
UNDO_SUPERSEDED = "undo_superseded"
UNDO_USED = "undo_used"
UNDO_MESSAGES = {
    UNDO_EXPIRED: "The time to undo this move has passed. Use Move back instead.",
    UNDO_SUPERSEDED: "This group has moved again since, so this move can't be undone.",
    UNDO_USED: "This move has already been undone.",
}


class TooManyToUnassign(Exception):
    """"Unassign now" would touch more than ``UNASSIGN_MAX_CARDS`` cards (#3031).

    Refused rather than truncated: the caller answers 400 with the exact count
    and the confirmation offers "Keep and flag" instead.
    """

    code = "unassign_over_cap"

    def __init__(self, count, cap):
        super().__init__(f"{count} cards would be unassigned; the most one move can unassign is {cap}.")
        self.count = count
        self.cap = cap
        self.reason = str(self)


class UndoRefused(Exception):
    """An undo could not consume its History row; ``code`` is one of the ``UNDO_*`` codes."""

    def __init__(self, code):
        super().__init__(UNDO_MESSAGES[code])
        self.code = code
        self.reason = UNDO_MESSAGES[code]


@dataclass(frozen=True)
class MoveResult:
    group_id: int
    old_parent_id: int | None
    new_parent_id: int | None
    moved: bool
    history_entry_id: int | None = None
    cards_unassigned: int = 0


def _guard_name(guard):
    return f"{getattr(guard, '__module__', '?')}.{getattr(guard, '__qualname__', type(guard).__name__)}"


def run_move_guards(group, new_parent, actor):
    """Raise ``GroupMoveRefused`` unless every registered guard returns None.

    Fails closed: only ``None`` allows. A refusal must be a non-empty string of
    at most ``MAX_REASON_LENGTH`` characters to be shown; any other value, and
    any exception, refuses with ``GENERIC_REFUSAL``. The exception's message is
    neither logged nor returned: it may carry directory or user details.
    """
    for guard in list(hooks.GROUP_MOVE_GUARDS):
        try:
            result = guard(group, new_parent, actor)
        except Exception as exc:  # noqa: BLE001 - fail closed on any guard error
            logger.error(
                "group move guard %s raised %s for group %s; move refused",
                _guard_name(guard), type(exc).__name__, group.pk,
            )
            raise GroupMoveRefused(GENERIC_REFUSAL) from None
        if result is None:
            continue
        if isinstance(result, str) and result.strip() and len(result.strip()) <= MAX_REASON_LENGTH:
            raise GroupMoveRefused(result.strip())
        logger.warning(
            "group move guard %s returned an invalid refusal (%s) for group %s; move refused",
            _guard_name(guard), type(result).__name__, group.pk,
        )
        raise GroupMoveRefused(GENERIC_REFUSAL)


def _consume_undo(entry, group_id, actor):
    """Claim ``entry`` for undo, once, or raise ``UndoRefused`` (security invariants Rule 4).

    One conditional UPDATE checked by row count, so two concurrent undos of
    one move cannot both pass: only the move's own actor, inside the window,
    not already undone, and still the group's latest move. Runs after the
    group chain lock, inside the move's transaction, so a refusal later in
    the move (authority, guards, depth) rolls the claim back.
    """
    from .models import GroupHistoryEntry, GroupHistoryEvent

    now = timezone.now()
    cutoff = now - timedelta(seconds=UNDO_WINDOW_SECONDS + UNDO_GRACE_SECONDS)
    newer = GroupHistoryEntry.objects.filter(
        group_id=group_id, event=GroupHistoryEvent.MOVED, id__gt=OuterRef("id"),
    )
    claimed = (
        GroupHistoryEntry.objects.filter(
            pk=entry.pk, group_id=group_id, event=GroupHistoryEvent.MOVED,
            actor_id=getattr(actor, "pk", None), undone_at__isnull=True, created_at__gte=cutoff,
        )
        .exclude(actor_id__isnull=True)
        .filter(~Exists(newer))
        .update(undone_at=now)
    )
    if claimed == 1:
        return
    fresh = GroupHistoryEntry.objects.filter(pk=entry.pk).first()
    if fresh is None or fresh.undone_at is not None:
        raise UndoRefused(UNDO_USED)
    if GroupHistoryEntry.objects.filter(group_id=group_id, event=GroupHistoryEvent.MOVED, id__gt=entry.pk).exists():
        raise UndoRefused(UNDO_SUPERSEDED)
    raise UndoRefused(UNDO_EXPIRED)


def _subtree_member_ids(group_id):
    """``(group ids, board ids)`` in the moved subtree, the group itself included.

    The History row counts them; the post-commit access re-check (#3062)
    sends to their channels.
    """
    from boards.models import Board

    from .services import _subtree_ids

    ids = _subtree_ids(group_id)
    return set(ids), set(Board.objects.filter(group_id__in=ids).order_by().values_list("pk", flat=True))


def _request_subtree_access_recheck(
    group_id, pre_group_ids, pre_board_ids, framed_board_ids=(), framed_group_ids=(),
):
    """Ask the moved subtree's sockets to re-check access now (#3062). Post-commit.

    A move ends the access of anyone who reached the subtree only through the
    old parent chain, and no ``member.removed`` names them. Every socket on
    the subtree's group and board channels re-checks instead (see
    ``boards.broadcast.request_access_recheck``), before the move's own
    ``group.updated`` frames go out on those channels.

    The subtree is read twice and unioned, as the member-removal eviction
    does: under the move's lock (``pre_*``), and again here after the
    commit, so a board placed in or moved out of the subtree meanwhile is
    still asked. A failed re-read falls back to the first read.

    The channels that get one of the move's ``group.updated`` frames (the
    moved group, then each subtree group that has subgroups, by depth) are
    asked first, and so are the board channels the move recorded frames on
    (``framed_board_ids``: lapsed share links, cards unassigned or restored)
    and the group channels that got an ``invite_link.revoked``
    (``framed_group_ids``), so the fan-out cap on a very large subtree drops only channels that get
    no frame from the move; the periodic re-check covers those.
    """
    from boards.broadcast import request_access_recheck

    from .broadcast import _moved_subtree_listing_groups

    try:
        framed = _moved_subtree_listing_groups(group_id)
    except Exception as exc:  # noqa: BLE001 — best-effort ordering, see docstring
        framed = []
        logger.warning(
            "group move access re-check ordering read failed: group_id=%s error=%s",
            group_id,
            type(exc).__name__,
        )

    try:
        post_group_ids, post_board_ids = _subtree_member_ids(group_id)
    except Exception as exc:  # noqa: BLE001 — best-effort re-read, see docstring
        post_group_ids, post_board_ids = set(), set()
        logger.warning(
            "group move access re-check subtree re-read failed: group_id=%s error=%s",
            group_id,
            type(exc).__name__,
        )
    request_access_recheck(
        board_ids=set(pre_board_ids) | post_board_ids,
        group_ids=set(pre_group_ids) | post_group_ids,
        first_board_ids=framed_board_ids,
        first_group_ids=[group_id, *framed, *framed_group_ids],
    )


def _reason_for_actor(snapshot, actor, roles):
    """``reason(board_id, user_id)`` as *actor* sees it; the full rule for a system move, which has no actor."""
    from boards.services.reassignment import reader_role_for

    if getattr(actor, "pk", None) is None:
        return snapshot.reason
    return lambda board_id, user_id: snapshot.reason_for_reader(
        board_id, user_id, reader_role_for(actor, roles.get(board_id)),
    )


def _restore_unassigned_cards(entry, actor, framed_board_ids=None):
    """Give back the cards ``entry``'s move unassigned ("Unassign now"), where still safe.

    Compare-and-set, the same write the "Reassign" flow's per-card assign
    makes (``boards.views.reassignment._assign_on_board``): a card is restored only
    while it is still unassigned and not archived (someone may have assigned or
    archived it since), only to a previous assignee who is assignable on that
    board again after the undo, in the actor's view as for the unassignment, and
    only where the actor may assign there. The
    write goes through ``card_services.update_card``, so it bumps ``version``
    and ``updated_at``, records the activity row and broadcasts ``card.updated`` on commit, exactly as a manual
    reassignment does. Links the move revoked are never restored.

    Lock order: the caller holds the group chain. Then every board row
    ``FOR SHARE`` in pk order, then each card row in pk order, the board ->
    card order ``update_card`` and the container deletes take, so this cannot
    invert either.
    """
    from boards.models import Board, Card
    from boards.permissions import GROUP_ANCESTOR_SELECT_RELATED, get_board_roles
    from boards.services import cards as card_services
    from boards.services.errors import CardServiceError
    from boards.services.reassignment import AccessSnapshot
    from boards.views._helpers import render_card_payloads

    rows = sorted(entry.unassignments.select_related("previous_assignee"), key=lambda r: r.card_id)
    if not rows:
        return 0
    # card_id is a plain integer (no FK, see GroupMoveUnassignment): a card
    # deleted since the move has no row here and is skipped, like an archived one.
    card_boards = dict(Card.objects.filter(pk__in=[r.card_id for r in rows]).values_list("pk", "board_id"))
    rows = [r for r in rows if r.card_id in card_boards]
    if not rows:
        return 0
    board_ids = sorted({card_boards[r.card_id] for r in rows})
    if framed_board_ids is not None:
        # The boards this restore can record card frames on (#3062).
        framed_board_ids.extend(board_ids)
    for board_id in board_ids:
        card_services.lock_board_for_card_write(board_id)
    boards = {
        b.pk: b for b in Board.objects.filter(pk__in=board_ids).select_related(GROUP_ANCESTOR_SELECT_RELATED)
    }
    snapshot = AccessSnapshot(boards.values(), {r.previous_assignee_id for r in rows})
    roles = get_board_roles(actor, list(boards.values()))
    reason = _reason_for_actor(snapshot, actor, roles)
    restored = 0
    # card.updated frames rendered in bulk per board after the writes, like
    # _unassign_cards (#3080).
    deferred_by_board = {}
    for row in rows:
        board = boards.get(card_boards[row.card_id])
        if board is None:
            continue
        try:
            locked = card_services.lock_card_for_write(row.card_id)
        except CardServiceError:
            continue
        if locked.assignee_id is not None or locked.archived_at is not None or locked.board_id != board.pk:
            continue
        # Checked under the card lock (after the board locks), so the doc'd
        # lock order holds and the assignee check is not stale at the write.
        previous = row.previous_assignee_id
        if previous in snapshot.inactive_ids or reason(board.pk, previous) is not None:
            continue
        card = locked
        previous_assignee_id = row.previous_assignee_id

        def apply(card=card, previous_assignee_id=previous_assignee_id):
            card.assignee_id = previous_assignee_id
            # Setting the attname drops the cached (empty) assignee, so
            # update_card's activity row resolves the restored one.
            card.save(update_fields=["assignee", "updated_at"])

        try:
            card_services.update_card(
                actor=actor,
                board=board,
                role=roles.get(board.pk),
                card=card,
                submitted={"assignee_id": previous_assignee_id},
                apply=apply,
                render=None,
                # A restore can touch many cards; like the unassignment it
                # undoes, it sends no per-card notification.
                notify_assignee=False,
                deferred_card_updates=deferred_by_board.setdefault(board.pk, []),
            )
        except CardServiceError:
            # The actor may no longer assign on this board, or the card went;
            # leave it unassigned, as a refused manual reassignment would.
            continue
        restored += 1
    for board_id, ids in sorted(deferred_by_board.items()):
        card_services.record_card_updated_frames(boards[board_id], ids, actor.pk, render_card_payloads)
    return restored


def _unassign_cards(entry, card_ids, actor, framed_board_ids=None):
    """"Unassign now" (#3031): unassign ``card_ids`` and record each for undo.

    Runs after the parent write, under the group chain lock. Each card is
    re-judged under its row lock against the post-move state (a fresh
    ``AccessSnapshot``), so a card reassigned meanwhile, or whose assignee is
    assignable after all, is left alone. "Assignable" is the actor's view, the
    one the preview counted. The write goes through
    ``card_services.update_card``: it records the ``assignee_change`` activity
    and sends ``card.updated`` on commit, as a manual unassign does. A card
    the actor may not change there stays assigned (and flagged).

    The ``card.updated`` frames are rendered in bulk (#3080): ``update_card``
    defers each card's frame, and one ``render_card_payloads`` pass per board
    renders them all after the writes, still under the lock and in the same
    transaction. The activity rows are unchanged.

    Lock order, the one ``_restore_unassigned_cards`` documents: group chain,
    then board rows ``FOR SHARE`` in pk order, then card rows in pk order.
    """
    from boards.models import Board, Card
    from boards.permissions import GROUP_ANCESTOR_SELECT_RELATED, get_board_roles
    from boards.services import cards as card_services
    from boards.services.errors import CardServiceError
    from boards.services.reassignment import AccessSnapshot
    from boards.views._helpers import render_card_payloads

    from .models import GroupMoveUnassignment

    card_boards = dict(Card.objects.filter(pk__in=list(card_ids)).values_list("pk", "board_id"))
    if not card_boards:
        return 0
    board_ids = sorted(set(card_boards.values()))
    if framed_board_ids is not None:
        # The boards this unassignment can record card frames on (#3062).
        framed_board_ids.extend(board_ids)
    for board_id in board_ids:
        card_services.lock_board_for_card_write(board_id)
    boards = {
        b.pk: b for b in Board.objects.filter(pk__in=board_ids).select_related(GROUP_ANCESTOR_SELECT_RELATED)
    }
    locked_cards = []
    for card_id in sorted(card_boards):
        try:
            locked_cards.append(card_services.lock_card_for_write(card_id))
        except CardServiceError:
            continue
    snapshot = AccessSnapshot(boards.values(), {c.assignee_id for c in locked_cards if c.assignee_id})
    roles = get_board_roles(actor, list(boards.values()))
    reason = _reason_for_actor(snapshot, actor, roles)

    unassigned = []
    deferred_by_board = {}
    for card in locked_cards:
        board = boards.get(card.board_id)
        if board is None or card.assignee_id is None or card.archived_at is not None:
            continue
        if reason(board.pk, card.assignee_id) is None:
            continue
        previous_assignee_id = card.assignee_id

        def apply(card=card):
            card.assignee_id = None
            card.save(update_fields=["assignee", "updated_at"])

        try:
            card_services.update_card(
                actor=actor,
                board=board,
                role=roles.get(board.pk),
                card=card,
                submitted={"assignee_id": None},
                apply=apply,
                render=None,
                # One move can unassign many cards; nobody is notified per card.
                notify_assignee=False,
                deferred_card_updates=deferred_by_board.setdefault(board.pk, []),
            )
        except CardServiceError:
            continue
        unassigned.append(GroupMoveUnassignment(entry=entry, card_id=card.pk, previous_assignee_id=previous_assignee_id))
    for board_id, ids in sorted(deferred_by_board.items()):
        card_services.record_card_updated_frames(boards[board_id], ids, actor.pk, render_card_payloads)
    GroupMoveUnassignment.objects.bulk_create(unassigned)
    return len(unassigned)


def reparent_group(group, new_parent, *, actor, source, undo_of=None, card_assignment=None):
    """Move ``group`` under ``new_parent`` (a Group, or None for top level).

    ``actor`` is the acting ``User`` or ``SYSTEM``; ``None`` raises
    ``ValueError`` (an absent actor is refused, never treated as the system).
    ``source`` is one of ``groups.signals.SOURCES``. Opens its own atomic block
    (a savepoint inside a caller's transaction); the locks it takes are held
    until the outermost transaction ends.

    Raises ``NotFound`` when the group was deleted while this waited on the
    lock, ``PermissionDenied`` or ``ValidationError({"parent": [...]})`` when a
    move rule fails (the same answers a PATCH gives), and ``GroupMoveRefused``
    when a guard refuses. A ``new_parent`` equal to the current parent is not a
    move: nothing is written, no guard runs and no signal is sent.

    ``undo_of`` (a ``GroupHistoryEntry`` of a move) makes this the undo of
    that move (#3032): it is consumed once under the lock (``UndoRefused``
    otherwise), and the move is then authorized and guarded in full like any
    other. ``card_assignment`` is the confirmation's card choice, recorded on
    the History row. When given (the move confirmation, #3031), the access
    diff is recomputed here under the lock, never taken from the client: its
    counts go on the History row, and ``"unassign"`` unassigns the cards
    whose assignees the move makes unassignable (``TooManyToUnassign`` above
    ``access_diff.UNASSIGN_MAX_CARDS``). Without it (a PATCH of ``parent``)
    the counts stay null and cards are kept and flagged.
    """
    if actor is None:
        raise ValueError("reparent_group needs an actor: a User or groups.moves.SYSTEM.")
    if source not in SOURCES:
        raise ValueError(f"reparent_group source must be one of {sorted(SOURCES)}.")
    from .serializers import _PARENT_CHAIN_RELATED, _ancestor_chain, check_parent_change

    with transaction.atomic():
        lock_ids = {group.pk}
        if isinstance(new_parent, Group):
            current = Group.objects.select_related(*_PARENT_CHAIN_RELATED).filter(pk=new_parent.pk).first()
            if current is not None:
                lock_ids |= {g.pk for g in _ancestor_chain(current)[0]}
        locked = set(
            Group.objects.select_for_update()
            .filter(pk__in=lock_ids)
            .order_by("pk")
            .values_list("pk", flat=True)
        )
        if group.pk not in locked:
            # Deleted while this move queued on the lock (#1719).
            raise NotFound
        fresh = Group.objects.select_related(*_PARENT_CHAIN_RELATED).get(pk=group.pk)
        old_parent_id = fresh.parent_id
        if undo_of is not None:
            _consume_undo(undo_of, group.pk, actor)
        # The person asking, as stored now: their account flags were read before
        # the lock. None (gone or inactive) is refused by check_parent_change.
        judged = actor if actor is SYSTEM else get_user_model().objects.filter(
            pk=getattr(actor, "pk", None), is_active=True
        ).first()
        try:
            check_parent_change(new_parent, fresh, judged)
        except drf_serializers.ValidationError as exc:
            raise drf_serializers.ValidationError({"parent": exc.detail})
        new_parent_id = new_parent.pk if isinstance(new_parent, Group) else None
        if new_parent_id == old_parent_id:
            if undo_of is not None:
                # The parent already changed back by a path that wrote no
                # History row; raising rolls the claim above back.
                raise UndoRefused(UNDO_SUPERSEDED)
            return MoveResult(group.pk, old_parent_id, old_parent_id, moved=False)

        destination = (
            Group.objects.select_related(*_PARENT_CHAIN_RELATED).get(pk=new_parent_id)
            if new_parent_id is not None
            else None
        )
        run_move_guards(fresh, destination, actor)

        diff = None
        if card_assignment is not None:
            from .access_diff import UNASSIGN_MAX_CARDS, compute_access_diff

            diff = compute_access_diff(
                fresh, destination, reader=actor if getattr(actor, "pk", None) else None,
            )
            if card_assignment == "unassign" and diff.unassign_card_count > UNASSIGN_MAX_CARDS:
                # The number is the actor's view, as in the preview (#3271).
                raise TooManyToUnassign(diff.reader_card_count, UNASSIGN_MAX_CARDS)

        Group.objects.filter(pk=group.pk).update(parent_id=new_parent_id)

        # Registered first, right after the write, so the subtree's sockets
        # re-check access before any frame this move records on their
        # channels: invite and share-link revocations, card unassignment or
        # restore, the group.updated frames below and the caller's own one
        # for the moved group (#3062). on_commit callbacks run in
        # registration order. robust: the move has committed when it runs,
        # so a failure must not answer 500 or skip the frames; the periodic
        # re-check still closes the sockets.
        # framed_board_ids / framed_group_ids are filled below, before the
        # commit, with every board and group channel this move records a
        # frame on; the callback reads them after it.
        subtree_group_ids, subtree_board_ids = _subtree_member_ids(group.pk)
        framed_board_ids, framed_group_ids = [], []
        transaction.on_commit(
            lambda gid=group.pk, gs=frozenset(subtree_group_ids), bs=frozenset(subtree_board_ids),
            fb=framed_board_ids, fg=framed_group_ids: _request_subtree_access_recheck(gid, gs, bs, fb, fg),
            robust=True,
        )

        # Admin rights are inherited down the tree, so they moved with the
        # subtree: invite links (#1513) and board share links (#1865) whose
        # creators administered it only through the old chain lapse now.
        # Imported here: the helpers live with the other views that call them.
        from .views import _revoke_lapsed_subtree_invite_links, _revoke_lapsed_subtree_share_links

        framed_group_ids.extend(_revoke_lapsed_subtree_invite_links(Group.objects.get(pk=group.pk)))
        framed_board_ids.extend(_revoke_lapsed_subtree_share_links(group.pk))

        from .models import GroupHistoryEntry, GroupHistoryEvent

        groups_moved, boards_moved = len(subtree_group_ids), len(subtree_board_ids)
        entry = GroupHistoryEntry.objects.create(
            group_id=group.pk,
            event=GroupHistoryEvent.MOVED,
            actor=actor if getattr(actor, "pk", None) else None,
            source=source,
            from_parent_id=old_parent_id,
            to_parent_id=new_parent_id,
            groups_moved=groups_moved,
            boards_moved=boards_moved,
            card_assignment=card_assignment,
            undoes=undo_of,
            # History is read by every group admin, so the stored numbers have no
            # single reader and go by the member list (#3271).
            access_lost=diff.listed_access[0] if diff else None,
            access_gained=diff.listed_access[1] if diff else None,
            access_changed=diff.listed_access[2] if diff else None,
            # "Unassign now" overwrites the card count below with the cards
            # actually written.
            cards_affected=diff.listed_card_count if diff else None,
        )
        cards_unassigned = 0
        if diff is not None and card_assignment == GroupHistoryEntry.CardAssignment.UNASSIGN and undo_of is None:
            cards_unassigned = _unassign_cards(entry, diff.unassign_card_ids, actor, framed_board_ids)
            GroupHistoryEntry.objects.filter(pk=entry.pk).update(cards_affected=cards_unassigned)
        if undo_of is not None and undo_of.card_assignment == GroupHistoryEntry.CardAssignment.UNASSIGN:
            restored = _restore_unassigned_cards(undo_of, actor, framed_board_ids)
            GroupHistoryEntry.objects.filter(pk=entry.pk).update(cards_affected=restored)

        # The old and new parents' own pages list this group among their
        # subgroups (with its "Custom (+N direct)" count) and show the move
        # in their History tab (#3081): one group.updated each, after commit.
        # The moved group gets its own frame (#3031). Each group deeper in
        # the moved subtree that has subgroups gets one too (#3149): the move
        # changes the inheritance chain, so the "Custom (+N direct)" counts it
        # lists for its own subgroups can change.
        def _broadcast_parents(
            old=old_parent_id, new=new_parent_id, aid=getattr(actor, "pk", None), moved=group.pk,
        ):
            from .broadcast import broadcast_move_parents_updated

            broadcast_move_parents_updated(old, new, actor_id=aid, moved_group_id=moved)

        transaction.on_commit(_broadcast_parents)
        send_after_commit(
            group_moved,
            "group_moved",
            group_id=group.pk,
            old_parent_id=old_parent_id,
            new_parent_id=new_parent_id,
            actor_id=getattr(actor, "pk", None),
            source=source,
            history_entry_id=entry.pk,
            undo_of_entry_id=getattr(undo_of, "pk", None),
        )
    return MoveResult(
        group.pk, old_parent_id, new_parent_id, moved=True, history_entry_id=entry.pk,
        cards_unassigned=cards_unassigned,
    )
