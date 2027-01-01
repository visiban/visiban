"""The access impact of moving a group under another parent (#3031).

One function, ``compute_access_diff``, serves both the advisory move preview
(``GET /groups/{id}/move-preview/``) and the move itself
(``groups.moves.reparent_group`` calls it under the chain lock, before the
write, for the History counts and the "Unassign now" set). The move never
trusts a diff the client sends back: it recomputes this under the lock.

It is a pure read. The caller authorizes before calling it.

What changes on a move, and why only that: direct (custom) rows inside the
moved subtree travel with it, and so do explicit board memberships on its
boards. Only what the subtree inherits from above the moved group changes,
from the old parent chain to the new one.

- **People (access).** A person's access to the moved group is the highest of
  their direct role on it and the highest role they inherit from an ancestor
  (``groups.roles.highest_group_role``). ``lost``: had a
  role, has none after. ``gained``: the reverse. ``role_changed``: a different
  role after (including a direct role now below a newly inherited admin role,
  which the owner ruled tolerated, 2026-12-12). ``unchanged``: the same role.
  Only people holding a row on the moved group or on either chain are judged.
  An account with ``can_access_all_content`` keeps its access whatever moves,
  so a site admin reader and a system move (no reader) leave those accounts
  out. Any other reader gets everyone judged by the roles the member list
  shows, as for the card counts (#3271). ``listed_access`` is that second
  count, for the number a move stores and every group admin can read.
- **Cards.** Open cards on the subtree's boards whose assignee is assignable
  today and would not be after the move, judged with the "needs reassignment"
  rule (#3033, ``boards.services.reassignment.AccessSnapshot``) on the
  predicted ancestor chains. Cards that already needed reassignment before the
  move are not the move's doing and are left alone. The judgment is per
  (board, assignee) pair, read with one ``DISTINCT`` query, so its query count
  follows the number of assignees, not cards (#3080). Scan time still grows
  with open assigned cards until the index and nightly scenario of #3148. The affected cards are
  then counted with one aggregate and their ids read up to
  ``UNASSIGN_MAX_CARDS + 1``: above the cap "Unassign now" is refused, so no
  id past it is ever used. With a reader, both the count they are shown
  (``reader_card_count``) and the cards "Unassign now" takes follow
  ``reason_for_reader()`` for their role on each board (#3271), so the two
  name the same cards. ``listed_card_count`` (no reader) is for a number that
  is stored and shared. Without a reader (a system move) the full rule picks
  the cards.
- **Links.** An estimate of the invite and share links the move revokes: those
  in the subtree whose creator (or enabler) holds admin on the moved group
  only through the old chain and not after. The move's own revocation
  (``_revoke_lapsed_subtree_*``) is authoritative.

Query count is fixed for a subtree (depth is capped at six levels): one query
per subtree level, one membership read, one board read, one (board, assignee)
pair read, the ``AccessSnapshot`` reads, one card count and one bounded id read
when any pair is affected, one site-admin read and two link counts. A reader
adds the two ``get_board_roles`` reads (none for a site admin); the listed
count adds one card count when it differs from the other.

``people_only=True`` (the "See who" list, #3080) computes only the people
sets: no board, card, depth or link reads.
"""

from dataclasses import dataclass

from django.db.models import Q

from .models import _GROUP_TRAVERSAL_MAX_DEPTH, Group, GroupMembership
from .roles import highest_group_role

# "Unassign now" refuses above this many cards rather than truncating: the
# confirmation offers keep-and-flag instead (architect review, 4).
UNASSIGN_MAX_CARDS = 500


@dataclass(frozen=True)
class AccessDiff:
    lost_user_ids: frozenset
    gained_user_ids: frozenset
    role_changed_user_ids: frozenset
    unchanged_user_ids: frozenset
    unchanged_count: int
    unassign_card_ids: tuple
    unassign_card_count: int
    reader_card_count: int
    listed_card_count: int
    subgroups_at_max_depth: int
    invite_links_revoked: int
    share_links_revoked: int
    groups_moved: int
    boards_moved: int
    direct_members_moved: int
    #: ``(lost, gained, role_changed)`` counts by the roles the member list shows.
    listed_access: tuple = (0, 0, 0)


def _chain_ids(parent):
    """``[parent, grandparent, ...]`` ids from the loaded ``parent`` chain, capped."""
    ids, node = [], parent
    while node is not None and len(ids) < _GROUP_TRAVERSAL_MAX_DEPTH:
        ids.append(node.pk)
        node = node.parent
    return ids


def subtree_levels(group_id):
    """``{group_id: depth below the moved group}`` (0 for the group), one query per level."""
    levels, frontier, depth = {group_id: 0}, [group_id], 0
    while frontier and depth < _GROUP_TRAVERSAL_MAX_DEPTH:
        depth += 1
        frontier = [
            pk for pk in Group.objects.filter(parent_id__in=frontier).values_list("pk", flat=True)
            if pk not in levels
        ]
        for pk in frontier:
            levels[pk] = depth
    return levels


def _role_in_chain(chain_ids, roles_by_group, user_id):
    return highest_group_role(
        chain_ids, {gid: roles_by_group.get(gid, {}).get(user_id) for gid in chain_ids},
    )[0]


def compute_access_diff(group, new_parent, *, reader=None, people_only=False):
    """Return the ``AccessDiff`` of moving ``group`` under ``new_parent`` (None: top level).

    Both must be loaded with the ``parent`` chain (``_PARENT_CHAIN_RELATED``)
    so the chain walks cost no query. ``people_only`` skips everything but
    the people sets; the other fields are then zero or empty.

    ``unassign_card_ids`` holds at most ``UNASSIGN_MAX_CARDS + 1`` ids, in pk
    order; ``unassign_card_count`` is the full count. ``reader`` is the user
    who will be shown ``reader_card_count`` and whose "Unassign now" takes
    ``unassign_card_ids``; without one the count equals ``listed_card_count``
    (never the full rule).
    """
    from boards.models import Board, BoardMembership, Card
    from boards.permissions import (
        GROUP_ANCESTOR_SELECT_RELATED, _group_ancestor_ids, get_board_roles, reads_all_content_access,
    )
    from boards.services.reassignment import AccessSnapshot, reader_role_for

    old_chain = _chain_ids(group.parent)
    new_chain = _chain_ids(new_parent)
    levels = subtree_levels(group.pk)
    subtree_ids = set(levels)

    # People: one read over the moved group and both chains.
    allowed = set(GroupMembership.Role.values)
    roles_by_group = {}
    for gid, uid, role in GroupMembership.objects.filter(
        group_id__in={group.pk, *old_chain, *new_chain},
    ).values_list("group_id", "user_id", "role"):
        if role in allowed:
            roles_by_group.setdefault(gid, {})[uid] = role
    direct = roles_by_group.get(group.pk, {})
    people = set(direct)
    for gid in (*old_chain, *new_chain):
        people.update(roles_by_group.get(gid, {}))
    kept = set()
    if people:
        # Site admins reach every group through ``can_access_all_content``, so
        # no move changes their access and no link they made lapses with one.
        # One query; without it a site admin on the old chain read as "lost".
        from django.contrib.auth import get_user_model

        kept = set(
            get_user_model().objects.filter(pk__in=people, can_access_all_content=True)
            .values_list("pk", flat=True)
        )
    full_view = reader is None or reads_all_content_access(reader)
    listed = [0, 0, 0]
    lost, gained, changed, unchanged = set(), set(), set(), set()
    old_admin_only = set()
    for uid in people:
        before = _role_in_chain([group.pk, *old_chain], roles_by_group, uid)
        after = _role_in_chain([group.pk, *new_chain], roles_by_group, uid)
        if before != after:
            listed[0 if after is None else 1 if before is None else 2] += 1
        if full_view and uid in kept:
            continue
        if before is not None and after is None:
            lost.add(uid)
        elif before is None and after is not None:
            gained.add(uid)
        elif before != after:
            changed.add(uid)
        elif before is not None:
            unchanged.add(uid)
        if before == GroupMembership.Role.ADMIN and after != GroupMembership.Role.ADMIN:
            old_admin_only.add(uid)

    if people_only:
        return AccessDiff(
            lost_user_ids=frozenset(lost), gained_user_ids=frozenset(gained),
            role_changed_user_ids=frozenset(changed), unchanged_user_ids=frozenset(unchanged),
            unchanged_count=len(unchanged), unassign_card_ids=(), unassign_card_count=0,
            reader_card_count=0, listed_card_count=0,
            subgroups_at_max_depth=0, invite_links_revoked=0, share_links_revoked=0,
            groups_moved=len(subtree_ids), boards_moved=0, direct_members_moved=0,
            listed_access=tuple(listed),
        )

    # Cards: newly unassignable after the move, judged on predicted chains,
    # one (board, assignee) pair at a time (#3080).
    boards = list(Board.objects.filter(group_id__in=subtree_ids).select_related(GROUP_ANCESTOR_SELECT_RELATED))
    unassign, unassign_count, reader_count, listed_count = (), 0, 0, 0
    if boards:
        open_assigned = Card.objects.filter(
            board_id__in=[b.pk for b in boards], archived_at__isnull=True, assignee_id__isnull=False,
        )
        pairs = list(open_assigned.order_by().values_list("board_id", "assignee_id").distinct())
        if pairs:
            snapshot = AccessSnapshot(boards, user_ids={a for _, a in pairs})
            predicted = {}
            for board in boards:
                actual = _group_ancestor_ids(board)
                cut = actual.index(group.pk) + 1 if group.pk in actual else len(actual)
                predicted[board.pk] = (actual[:cut] + new_chain)[:_GROUP_TRAVERSAL_MAX_DEPTH]
            after = snapshot.with_ancestors(predicted)
            def judge(reason_before, reason_after):
                found = {}
                for board_id, assignee_id in pairs:
                    if reason_before(board_id, assignee_id) is None and reason_after(board_id, assignee_id) is not None:
                        found.setdefault(board_id, set()).add(assignee_id)
                return found

            def judge_for(roles):
                return judge(
                    lambda b, a: snapshot.reason_for_reader(b, a, roles.get(b)),
                    lambda b, a: after.reason_for_reader(b, a, roles.get(b)),
                )

            def match_for(found):
                match = Q()
                for board_id, assignee_ids in sorted(found.items()):
                    match |= Q(board_id=board_id, assignee_id__in=sorted(assignee_ids))
                return open_assigned.filter(match)

            if reader is None:
                affected = judge(snapshot.reason, after.reason)
            else:
                affected = judge_for({
                    pk: reader_role_for(reader, role) for pk, role in get_board_roles(reader, boards).items()
                })
            if affected:
                matched = match_for(affected)
                unassign_count = matched.count()
                unassign = tuple(
                    matched.order_by("pk").values_list("pk", flat=True)[: UNASSIGN_MAX_CARDS + 1]
                )

            def shown_count(found):
                if found == affected:
                    return unassign_count
                return match_for(found).count() if found else 0

            listed_count = shown_count(judge_for({}))
            reader_count = listed_count if reader is None else unassign_count

    # A subgroup on level six can have no children of its own.
    new_level = len(new_chain) + 1
    at_max = sum(1 for d in levels.values() if new_level + d == _GROUP_TRAVERSAL_MAX_DEPTH and d > 0)

    from .models import GroupInviteLink

    invite_revoked = share_revoked = 0
    if old_admin_only:
        # Someone holding a direct admin row inside the subtree keeps admin
        # wherever that row reaches; leave them out of the estimate.
        keeps = set(
            GroupMembership.objects.filter(
                group_id__in=subtree_ids, user_id__in=old_admin_only, role=GroupMembership.Role.ADMIN,
            ).values_list("user_id", flat=True)
        )
        lapsing = old_admin_only - keeps
        if lapsing:
            invite_revoked = GroupInviteLink.objects.filter(
                group_id__in=subtree_ids, created_by_id__in=lapsing, is_active=True, used_at__isnull=True,
            ).count()
            # A link survives only on the standing of its own enabler (the rule
            # ``revoke_lapsed_share_links`` applies), so the board-admin row that
            # keeps it must be the enabler's, not any lapsing admin's.
            from django.db.models import Exists, OuterRef

            share_revoked = (
                Board.objects.filter(group_id__in=subtree_ids, share_token__isnull=False, share_enabled_by_id__in=lapsing)
                .exclude(
                    Exists(BoardMembership.objects.filter(
                        board_id=OuterRef("pk"), user_id=OuterRef("share_enabled_by_id"), role=BoardMembership.Role.ADMIN,
                    ))
                )
                .count()
            )

    return AccessDiff(
        lost_user_ids=frozenset(lost),
        gained_user_ids=frozenset(gained),
        role_changed_user_ids=frozenset(changed),
        unchanged_user_ids=frozenset(unchanged),
        unchanged_count=len(unchanged),
        unassign_card_ids=unassign,
        unassign_card_count=unassign_count,
        reader_card_count=reader_count,
        listed_card_count=listed_count,
        subgroups_at_max_depth=at_max,
        invite_links_revoked=invite_revoked,
        share_links_revoked=share_revoked,
        groups_moved=len(subtree_ids),
        boards_moved=len(boards),
        direct_members_moved=GroupMembership.objects.filter(group_id__in=subtree_ids).values("user_id").distinct().count(),
        listed_access=tuple(listed),
    )
