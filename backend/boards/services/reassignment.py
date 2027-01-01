"""Cards whose assignee is no longer assignable on the card's board (#3033).

The one rule behind the "Needs reassignment" queue, its bulk action and its
daily digest and bell notice.

The flag is **derived from current state every time it is read**; nothing is
stored on ``cards`` (owner decision, 2026-12-12). Access can come back by paths
no move touches (a direct membership, another group, a role change,
``can_access_all_content``), so a stored flag would go stale; deriving it means
it clears the moment access is restored or the card is reassigned.

"Assignable" is the ladder of ``boards.utils._get_assignable_member_ids``: an
explicit ``BoardMembership`` row decides (a viewer or out-of-enum row is not
assignable even if a group would make them a member; an admin of the board's
groups is not limited by a lower row), the board owner and
``can_access_all_content`` accounts are always assignable, and a user with no
explicit row is judged by the highest role in the group chain. That helper costs
two to three queries per board; this module resolves any number of boards in a
**fixed five queries** (``AccessSnapshot`` plus the card scan), because the
queue and the digest run over every board a viewer administers. A parity test
pins the two against each other (``test_reassignment_3033.py``).

Two reasons are reported (owner decision on architect review B):

* ``no_access`` -- the assignee has no role on the board at all, or their
  account is deactivated (``is_active=False``) even though a board role
  remains (owner ruling, 2026-12-12: a deactivated account cannot sign in, so
  it cannot own work either). They cannot see the card, so nothing about it
  may reach them (AC4). Deactivation outranks every grant, ownership and
  ``can_access_all_content`` included.
* ``view_only`` -- the assignee is a viewer. They can still read the card but a
  viewer may not own work, so the card still needs a new assignee.

Who may read a reason: ``reason()`` is the full rule, and it depends on account
state (``is_active``, ``can_access_all_content``). Site admins get all of it.
Board admins get it for the people on the board's member list, and a
deactivated account always reads as no access; someone who is not on the list
reads as no access whatever account they have. Anything that serves a
reason to a reader goes through ``reason_for_reader()`` (or passes
``reader_roles`` to ``cards_needing_reassignment``), which gives every other
reader, and a reader whose role is unknown, only what the board's member list
already shows them.
"""

from __future__ import annotations

from dataclasses import dataclass

REASON_NO_ACCESS = "no_access"
REASON_VIEW_ONLY = "view_only"
REASONS = (REASON_NO_ACCESS, REASON_VIEW_ONLY)
# Reader roles that see account state (a deactivated assignee): the board's
# admins and site admins.
ACCOUNT_STATE_READER_ROLES = frozenset({"admin", "site_admin"})
# Explicit marker for callers that act on the full rule without showing a
# reason to a reader. Never inferred from a missing value. Group moves
# call ``reason()`` directly, without the marker, to decide which cards to
# write; the counts the group access diff shows go through
# ``reason_for_reader()`` (#3271).
ALL_READERS_UNREDACTED = object()


@dataclass(frozen=True)
class FlaggedCard:
    card_id: int
    board_id: int
    assignee_id: int
    reason: str


@dataclass(frozen=True)
class FlaggedAssignee:
    """One unassignable assignee on one board, with how many open cards they hold there."""

    board_id: int
    assignee_id: int
    reason: str
    cards: int


class AccessSnapshot:
    """Every role fact the reassignment rule needs for *boards*, in four queries.

    *boards* must be loaded with ``GROUP_ANCESTOR_SELECT_RELATED`` so the
    ancestor walk costs no query. *user_ids* narrows the membership reads to the
    people being judged (the assignees, or a proposed new assignee); ``None``
    loads every membership on those boards, which the digest needs to find each
    board's admins.
    """

    def __init__(self, boards, user_ids=None):
        from accounts.models import User
        from boards.models import BoardMembership
        from boards.permissions import _group_ancestor_ids
        from groups.models import GroupMembership

        self.boards = {b.pk: b for b in boards}
        self.ancestors = {pk: _group_ancestor_ids(b) for pk, b in self.boards.items()}
        user_filter = {} if user_ids is None else {"user_id__in": list(user_ids)}

        # Active only: a deactivated site admin with no role on the board falls
        # through the ladder to no_access (one with a role is caught by
        # inactive_ids below).
        self.site_admin_ids = set(
            User.objects.filter(can_access_all_content=True, is_active=True).values_list("pk", flat=True)
        )
        self.explicit = {}  # board_id -> {user_id: role}
        if self.boards:
            for board_id, user_id, role in BoardMembership.objects.filter(
                board_id__in=list(self.boards), **user_filter
            ).values_list("board_id", "user_id", "role"):
                self.explicit.setdefault(board_id, {})[user_id] = role
        group_ids = {gid for ids in self.ancestors.values() for gid in ids}
        self._user_ids = None if user_ids is None else set(user_ids)
        self._loaded_group_ids = frozenset(group_ids)
        self.group_roles = {}  # group_id -> {user_id: role}
        if group_ids:
            for group_id, user_id, role in GroupMembership.objects.filter(
                group_id__in=group_ids, **user_filter
            ).values_list("group_id", "user_id", "role"):
                self.group_roles.setdefault(group_id, {})[user_id] = role
        # Deactivated accounts among the people being judged: with *user_ids*
        # given, exactly those; with ``None``, everyone the snapshot can grant a
        # role to (owners, explicit rows, ancestor-group rows), so the read stays
        # bounded by the boards rather than the instance.
        if user_ids is None:
            judged = {b.owner_id for b in self.boards.values() if b.owner_id is not None}
            judged.update(uid for roles in self.explicit.values() for uid in roles)
            judged.update(uid for roles in self.group_roles.values() for uid in roles)
        else:
            judged = {uid for uid in user_ids if uid is not None}
        self.inactive_ids = set(
            User.objects.filter(pk__in=list(judged), is_active=False).values_list("pk", flat=True)
        ) if judged else set()
        self._viewer = BoardMembership.Role.VIEWER

    def with_ancestors(self, ancestors):
        """A copy judging the same people on the same boards under other group chains.

        *ancestors* maps board id to the predicted ``[group ids]``, nearest
        first. Used by a group move's access preview (#3031) to apply this rule
        to the state after the move without writing it. One membership query
        for chain groups this snapshot has not read; none when it has them all.
        """
        from groups.models import GroupMembership

        clone = object.__new__(type(self))
        clone.__dict__.update(self.__dict__)
        clone.ancestors = {pk: list(ancestors.get(pk, ())) for pk in self.boards}
        clone.group_roles = dict(self.group_roles)
        wanted = {gid for ids in clone.ancestors.values() for gid in ids}
        missing = wanted - set(self._loaded_group_ids)
        if missing:
            user_filter = {} if self._user_ids is None else {"user_id__in": list(self._user_ids)}
            for group_id, user_id, role in GroupMembership.objects.filter(
                group_id__in=missing, **user_filter
            ).values_list("group_id", "user_id", "role"):
                clone.group_roles.setdefault(group_id, {})[user_id] = role
        clone._loaded_group_ids = frozenset(self._loaded_group_ids | missing)
        return clone

    def _inherited_role(self, board_id, user_id):
        from groups.roles import highest_group_role

        chain = self.ancestors.get(board_id, ())
        return highest_group_role(
            chain, {gid: self.group_roles.get(gid, {}).get(user_id) for gid in chain},
        )[0]

    def _member_role(self, board_id, user_id):
        """The role from the explicit row or the group chain, or None; ``get_board_role``'s rungs 3 and 4."""
        from boards.permissions import explicit_board_role

        explicit = self.explicit.get(board_id, {})
        inherited = self._inherited_role(board_id, user_id)
        if user_id in explicit:
            return explicit_board_role(explicit[user_id], inherited)
        return inherited

    def reason(self, board_id, user_id):
        """``None`` when *user_id* is assignable on the board, else the reason.

        Absent-input guard (#1075, AC5): an unknown board or a missing user
        resolves to ``no_access`` -- denied, never skipped as assignable.
        """
        board = self.boards.get(board_id)
        if board is None or user_id is None:
            return REASON_NO_ACCESS
        # Owner ruling: a deactivated account that still holds a role is flagged.
        if user_id in self.inactive_ids:
            return REASON_NO_ACCESS
        if user_id == board.owner_id or user_id in self.site_admin_ids:
            return None
        role = self._member_role(board_id, user_id)
        if role is None:
            return REASON_NO_ACCESS
        return REASON_VIEW_ONLY if role == self._viewer else None

    def reason_for_reader(self, board_id, user_id, reader_role):
        """``reason()`` as a reader with *reader_role* on the board may see it.

        Site admins get ``reason()`` unchanged. Board admins get it too, except
        that an assignee who is not on the board's member list reads as no
        access, as for any other account that is not on it. Every other
        reader, and an absent or unknown *reader_role* (#1075: fail closed),
        gets the reason the board's member list already implies for them: the
        assignee's listed role decides, and nothing about the account itself
        (deactivated, or holding instance-wide access) changes the answer.
        """
        if reader_role in ACCOUNT_STATE_READER_ROLES:
            if reader_role != "site_admin" and not self._is_listed(board_id, user_id):
                return REASON_NO_ACCESS
            return self.reason(board_id, user_id)
        return self._listed_role_reason(board_id, user_id)

    def _is_listed(self, board_id, user_id):
        """On the member list a board admin reads: owner, explicit row of any role, or a group role."""
        board = self.boards.get(board_id)
        if board is None or user_id is None:
            return False
        return (
            user_id == board.owner_id
            or user_id in self.explicit.get(board_id, {})
            or self._inherited_role(board_id, user_id) is not None
        )

    def _listed_role_reason(self, board_id, user_id):
        # The role a non-site-admin reader sees for the assignee in ``/full/``
        # members (#1714): owner, explicit row, group role; instance-wide
        # accounts with none of these are not listed, so they read as no access.
        board = self.boards.get(board_id)
        if board is None or user_id is None:
            return REASON_NO_ACCESS
        if user_id == board.owner_id:
            return None
        role = self._member_role(board_id, user_id)
        if role is None:
            return REASON_NO_ACCESS
        return REASON_VIEW_ONLY if role == self._viewer else None

    def admin_ids(self, board_id):
        """Accounts whose own role on the board is admin (owner, explicit, inherited).

        Same audience as ``webhooks.notices.board_admin_ids``: accounts that see
        every board only through ``can_access_all_content`` are not told about
        every board on the instance. Requires a snapshot built with
        ``user_ids=None``. Inactive accounts are filtered by the caller.
        """
        from boards.models import BoardMembership

        board = self.boards.get(board_id)
        if board is None:
            return set()
        admin = BoardMembership.Role.ADMIN
        ids = {uid for uid, role in self.explicit.get(board_id, {}).items() if role == admin}
        if board.owner_id is not None:
            ids.add(board.owner_id)
        candidates = {
            uid
            for gid in self.ancestors.get(board_id, ())
            for uid in self.group_roles.get(gid, {})
        }
        ids.update(
            uid for uid in candidates if self._member_role(board_id, uid) == admin
        )
        return ids


def reader_role_for(user, role):
    """The reader role *user*'s board *role* gives for a reason.

    ``site_admin`` for a site admin with any role on the board, the readers
    whose member list shows every account (``site_admin_roster_visible``), so
    this agrees with ``boards.utils.assignable_ids_for``. Any other role, an
    absent role and an absent user's role are returned as they are (#1075).
    """
    from boards.permissions import SITE_ADMIN, site_admin_roster_visible

    if role is not None and site_admin_roster_visible(role, getattr(user, "is_site_admin", False)):
        return SITE_ADMIN
    return role


def _open_assigned_cards(boards):
    from boards.models import Card

    return Card.objects.filter(
        board_id__in=[b.pk for b in boards],
        archived_at__isnull=True,
        assignee_id__isnull=False,
    )


def _reason_for(snapshot, reader_roles, board_id, assignee_id):
    if reader_roles is ALL_READERS_UNREDACTED:
        return snapshot.reason(board_id, assignee_id)
    return snapshot.reason_for_reader(board_id, assignee_id, (reader_roles or {}).get(board_id))


def flagged_assignees(boards, *, reader_roles):
    """Return ``[FlaggedAssignee]``: who is not assignable where, and on how many open cards.

    The flag depends only on the board and the assignee, never on the card, so
    the queue judges each distinct pair once and lets SQL count the cards
    (#3358): what is read grows with boards times assignees, not with cards.
    *reader_roles* is as for ``cards_needing_reassignment``. Ordered by board
    id, then assignee id. Five queries whatever the number of boards.
    """
    from django.db.models import Count

    boards = list(boards)
    if not boards:
        return []
    pairs = list(
        _open_assigned_cards(boards)
        .order_by("board_id", "assignee_id")
        .values_list("board_id", "assignee_id")
        .annotate(n=Count("pk"))
    )
    if not pairs:
        return []
    snapshot = AccessSnapshot(boards, user_ids={a for _, a, _ in pairs})
    judged = ((b, a, _reason_for(snapshot, reader_roles, b, a), n) for b, a, n in pairs)
    return [FlaggedAssignee(b, a, reason, n) for b, a, reason, n in judged if reason is not None]


def flagged_card_window(flagged, start, size):
    """Cards ``start`` to ``start + size`` of the queue *flagged* describes.

    *flagged* comes from ``flagged_assignees``. Returns ``[(FlaggedCard,
    title)]`` ordered by board, then card id, the order
    ``cards_needing_reassignment`` uses. One query, over only the boards the
    window falls on: the per-board counts already say where each board's cards
    begin, so at most *size* boards are named however many are flagged.
    """
    from django.db.models import Q

    from boards.models import Card

    by_board = {}
    for f in flagged:
        by_board.setdefault(f.board_id, []).append(f)
    match, skip, passed = Q(), None, 0
    for board_id in sorted(by_board):
        held = sum(f.cards for f in by_board[board_id])
        if passed + held > start and passed < start + size:
            if skip is None:
                skip = start - passed
            match |= Q(board_id=board_id, assignee_id__in=[f.assignee_id for f in by_board[board_id]])
        passed += held
    if skip is None:
        return []
    reasons = {(f.board_id, f.assignee_id): f.reason for f in flagged}
    rows = (
        Card.objects.filter(match, archived_at__isnull=True)
        .order_by("board_id", "pk")
        .values_list("pk", "board_id", "assignee_id", "title")[skip:skip + size]
    )
    return [(FlaggedCard(pk, b, a, reasons[b, a]), title) for pk, b, a, title in rows]


def cards_needing_reassignment(boards, *, reader_roles, card_ids=None):
    """Return ``[FlaggedCard]`` for open cards on *boards* whose assignee is not assignable.

    *reader_roles* (required; there is no default): a ``{board_id: role}`` map of the reader's role per board
    when the result is served to a reader; each card is then judged by
    ``reason_for_reader`` (a board missing from the map is judged as for an
    unknown reader). ``ALL_READERS_UNREDACTED`` applies the full rule and must be
    passed explicitly, for callers that serve no reason to a reader outside the admin audience.

    Fixed query count over the whole board set: one card scan plus the four
    ``AccessSnapshot`` reads, however many boards, cards or distinct assignees.
    *card_ids* narrows the scan (the bulk action re-derives the flag for just
    the cards it was asked to change). Ordered by board, then card id. Loads one
    row per open assigned card: a paginated or counting caller uses
    ``flagged_assignees`` and ``flagged_card_window`` instead (#3358).
    """
    boards = list(boards)
    if not boards:
        return []
    qs = _open_assigned_cards(boards)
    if card_ids is not None:
        qs = qs.filter(pk__in=list(card_ids))
    rows = list(qs.order_by("board_id", "pk").values_list("pk", "board_id", "assignee_id"))
    if not rows:
        return []
    snapshot = AccessSnapshot(boards, user_ids={a for _, _, a in rows})
    flagged = []
    for card_id, board_id, assignee_id in rows:
        reason = _reason_for(snapshot, reader_roles, board_id, assignee_id)
        if reason is not None:
            flagged.append(FlaggedCard(card_id, board_id, assignee_id, reason))
    return flagged
