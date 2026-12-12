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
6. On commit, send ``groups.signals.group_moved``.

The caller owns the ``group.updated`` broadcast: a REST update broadcasts once
for the whole request, after its other fields are saved.
"""

import logging
from dataclasses import dataclass

from django.db import transaction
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


@dataclass(frozen=True)
class MoveResult:
    group_id: int
    old_parent_id: int | None
    new_parent_id: int | None
    moved: bool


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


def reparent_group(group, new_parent, *, actor, source):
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
        try:
            check_parent_change(new_parent, fresh, actor)
        except drf_serializers.ValidationError as exc:
            raise drf_serializers.ValidationError({"parent": exc.detail})
        new_parent_id = new_parent.pk if isinstance(new_parent, Group) else None
        if new_parent_id == old_parent_id:
            return MoveResult(group.pk, old_parent_id, old_parent_id, moved=False)

        destination = (
            Group.objects.select_related(*_PARENT_CHAIN_RELATED).get(pk=new_parent_id)
            if new_parent_id is not None
            else None
        )
        run_move_guards(fresh, destination, actor)

        Group.objects.filter(pk=group.pk).update(parent_id=new_parent_id)

        # Admin rights are inherited down the tree, so they moved with the
        # subtree: invite links (#1513) and board share links (#1865) whose
        # creators administered it only through the old chain lapse now.
        # Imported here: the helpers live with the other views that call them.
        from .views import _revoke_lapsed_subtree_invite_links, _revoke_lapsed_subtree_share_links

        _revoke_lapsed_subtree_invite_links(Group.objects.get(pk=group.pk))
        _revoke_lapsed_subtree_share_links(group.pk)

        send_after_commit(
            group_moved,
            "group_moved",
            group_id=group.pk,
            old_parent_id=old_parent_id,
            new_parent_id=new_parent_id,
            actor_id=getattr(actor, "pk", None),
            source=source,
            history_entry_id=None,
            undo_of_entry_id=None,
        )
    return MoveResult(group.pk, old_parent_id, new_parent_id, moved=True)
