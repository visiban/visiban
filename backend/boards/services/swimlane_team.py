"""Swimlane default team (#2211): store a lane's team and keep it honest.

A card has one assignee, so the team pre-assigns its **first** eligible member
(#2206 decision G, 2026-11-22); the others are listed in the create dialog's
caption, not assigned. True multi-assignee is #2510. Two rules keep what is
stored valid:

- **The board decides.** A team member must be an active, non-viewer person
  listed in the lane's board member list when the team is written.
- **Pruned on removal.** Removing a person from the board takes them off its
  lane teams, through the REST endpoint and the Django admin alike.
"""

from django.db.models import Prefetch

from boards.models import SwimlaneTeamMember


def team_prefetch():
    """The ``team_members`` prefetch every lane read uses (#2211).

    Ordered by pk (team order) and joined to the user for ``is_active``, so
    ``default_team`` and ``default_team_members`` cost one query for every lane
    of a read, not one per lane.
    """
    return Prefetch(
        "team_members",
        queryset=SwimlaneTeamMember.objects.select_related("user")
        .only("id", "swimlane_id", "user_id", "user__id", "user__is_active")
        .order_by("pk"),
    )


def eligible_ids(board):
    """The people a lane's default team may hold: active, listed board members.

    A team accepts only people who appear in the board's member list (the
    ``members`` payload of ``/full/``): the owner, explicit non-viewer members
    and non-viewer members inherited from a group. It uses the same ladder as
    ``_get_assignable_member_ids`` with ``site_admin_ids=()`` so people who
    reach the board only through instance-wide access are not
    accepted unless they are also listed; the card ``assignee_id`` rule is not
    changed. Fails closed: with no board there is nobody.
    """
    from accounts.models import User
    from boards.utils import _get_assignable_member_ids

    if board is None:
        return set()
    listed_ids = _get_assignable_member_ids(board, site_admin_ids=())
    return set(User.objects.filter(pk__in=listed_ids, is_active=True).values_list("pk", flat=True))


def team_member_ids(swimlane):
    """The lane's team as user ids, in the order the team was built.

    Reads ``swimlane.team_members.all()`` so a caller's prefetch serves it.
    """
    return [m.user_id for m in swimlane.team_members.all()]


def team_members_payload(swimlane):
    """``default_team_members``: ``[{"id", "is_active"}]`` in team order (#2211).

    ``is_active`` lets Edit swimlane mark a deactivated member, who must be
    removed before the team can be saved (the write refuses them), and keeps
    the create surfaces from offering them.
    """
    # DRF clears the prefetch after perform_update, so a PATCH response reads the
    # team cold: join the user then, or it costs one query per member.
    if "team_members" in getattr(swimlane, "_prefetched_objects_cache", {}):
        members = swimlane.team_members.all()
    else:
        members = swimlane.team_members.select_related("user").order_by("pk")
    return [{"id": m.user_id, "is_active": m.user.is_active} for m in members]


def active_team_ids(swimlane):
    """The lane's active team members' ids, in team order (#2211).

    Read from the ``team_prefetch()`` cache when the lane carries it (no
    query), else one query. Fails closed: no lane gives nobody.
    """
    if swimlane is None:
        return []
    cached = getattr(swimlane, "_prefetched_objects_cache", {}).get("team_members")
    if cached is not None:
        return [m.user_id for m in cached if m.user.is_active]
    return list(
        SwimlaneTeamMember.objects.filter(swimlane_id=swimlane.pk, user__is_active=True)
        .order_by("pk").values_list("user_id", flat=True)
    )


def listed_team_ids(swimlane, lane_board):
    """The lane's active team members still listed as non-viewers on the lane's board (#2211).

    The team write only accepts listed, non-viewer members of the lane's board
    (``eligible_ids``) and the web app's Add card pick applies the same rule,
    but a stored team is not rewritten when a member is demoted to viewer or
    loses access to that board some other way (only a removal prunes it). So
    every reader that *acts* on the team (Add child's pre-assignment, the
    chooser's ``member_ids`` and the Edit swimlane warning) filters it here:
    someone the band and Edit swimlane hide is never pre-assigned, notified or
    named. One membership resolution, whatever the team size.

    ``lane_board`` is the lane's own board, passed in because every caller has
    it loaded. Fails closed (#1075): no lane, no board, or a board that is not
    the lane's gives nobody.
    """
    from boards.utils import _get_assignable_member_ids

    if swimlane is None or lane_board is None or lane_board.pk != swimlane.board_id:
        return []
    team = active_team_ids(swimlane)
    if not team:
        return []
    listed = _get_assignable_member_ids(lane_board, site_admin_ids=())
    return [uid for uid in team if uid in listed]


def _assignable_roles():
    from boards.models import BoardMembership
    from boards.permissions import SITE_ADMIN

    return (set(BoardMembership.Role.values) - {BoardMembership.Role.VIEWER}) | {SITE_ADMIN}


def assignable_boards_by_member(team_ids, boards):
    """``{user_id: {board_id, ...}}``: the boards in ``boards`` each member can be assigned on.

    Same rule as ``boards.utils._get_assignable_member_ids`` (the card
    ``assignee_id`` rule): an active user whose effective role there is not
    viewer, owner and site admins included. It is resolved per *member* with
    the batched ``get_board_roles`` (two queries each, none for a site admin),
    so the cost follows the team size, which is capped, not the board count,
    which is not (#2211 perf-check). ``boards`` must carry
    ``GROUP_ANCESTOR_SELECT_RELATED``.
    """
    from accounts.models import User
    from boards.permissions import get_board_roles

    boards = [b for b in boards if b is not None]
    out = {uid: set() for uid in team_ids}
    if not boards or not team_ids:
        return out
    users = User.objects.in_bulk(team_ids)
    allowed = _assignable_roles()
    for uid in team_ids:
        user = users.get(uid)
        if user is None or not user.is_active:
            continue
        roles = get_board_roles(user, boards)
        out[uid] = {pk for pk, role in roles.items() if role in allowed}
    return out


def default_assignees(team_ids, boards, caller, roles):
    """``{board_id: first of team_ids that caller may assign there, or None}`` (#2211).

    Who *caller* may assign on a board is ``boards.utils.assignable_ids_for``,
    read here for many boards at once: an active member the needs-reassignment
    rule gives no reason for, as the caller sees it. *roles* is
    ``{board_id: the caller's role}``; an absent caller or role gets the
    narrowest answer (#1075). *boards* must carry ``GROUP_ANCESTOR_SELECT_RELATED``.
    The query count is fixed, whatever the number of boards or members.
    """
    from boards.services.reassignment import AccessSnapshot, reader_role_for

    boards = [b for b in boards if b is not None]
    if not boards or not team_ids:
        return {b.pk: None for b in boards}
    snapshot = AccessSnapshot(boards, user_ids=team_ids)
    active = [uid for uid in team_ids if uid not in snapshot.inactive_ids]
    out = {}
    for board in boards:
        reader = reader_role_for(caller, roles.get(board.pk)) if caller is not None else None
        out[board.pk] = next(
            (uid for uid in active if snapshot.reason_for_reader(board.pk, uid, reader) is None), None,
        )
    return out


def default_assignee_id(swimlane, target_board, lane_board=None, *, caller=None, role=None):
    """The person a new card on ``target_board`` gets from ``swimlane``'s team, or None.

    The first team member, in team order, who is still a listed non-viewer
    member of the lane's own board (``listed_team_ids``) and whom ``caller``,
    whose role there is ``role``, may assign on ``target_board`` (the card
    ``assignee_id`` rule, Rule 5). ``target_board`` is the lane's own board for a card
    created in it, and the child board for Add child, so a member who can't be
    assigned there is skipped, not refused. ``lane_board`` defaults to
    ``swimlane.board``. Fails closed (#1075): no lane, no board or no team
    gives None, never someone.
    """
    if swimlane is None or target_board is None:
        return None
    team = listed_team_ids(swimlane, lane_board if lane_board is not None else swimlane.board)
    if not team:
        return None
    return default_assignees(team, [target_board], caller, {target_board.pk: role})[target_board.pk]


def team_access(swimlane, viewer):
    """Which team members can't be assigned on the child boards this lane feeds (#2211).

    Only members still listed as non-viewers on the lane's board are reported
    (``listed_team_ids``'s rule): the others are never pre-assigned anyway.

    The child boards are the boards the lane's parent cards already have
    children on, plus the parent board's default child board. A member who
    can't be assigned on one of them is skipped when a child is created there.
    Board names are sent only for boards ``viewer`` can open (shared rule 5);
    the others are counted in ``hidden_count``. Fails closed (#1075): no lane
    or no viewer gives no members. Queries follow the team size, not the
    number of child boards (``assignable_boards_by_member``).

    Returns ``{"members": [{"id", "boards": [{"id", "name"}], "hidden_count"}]}``
    with one entry per team member who has at least one such board.
    """
    if swimlane is None or viewer is None or not getattr(viewer, "is_authenticated", False):
        return {"members": []}
    from boards.models import Board, CardParentLink
    from boards.permissions import GROUP_ANCESTOR_SELECT_RELATED, get_board_roles

    from boards.utils import _get_assignable_member_ids

    team = team_member_ids(swimlane)
    if not team:
        return {"members": []}
    lane_board = Board.objects.select_related(GROUP_ANCESTOR_SELECT_RELATED).filter(pk=swimlane.board_id).first()
    if lane_board is None:
        return {"members": []}
    # Someone the team keeps but who is no longer a listed non-viewer here is
    # hidden by Edit swimlane and never pre-assigned (``listed_team_ids``), so
    # they are not reported either. A deactivated member stays: Edit swimlane
    # marks them for removal.
    listed = _get_assignable_member_ids(lane_board, site_admin_ids=())
    team = [uid for uid in team if uid in listed]
    if not team:
        return {"members": []}
    board_ids = set(
        CardParentLink.objects.filter(parent__swimlane_id=swimlane.pk)
        .values_list("child__board_id", flat=True).distinct()
    )
    default_child = lane_board.default_child_board_id
    if default_child is not None:
        board_ids.add(default_child)
    boards = list(
        Board.objects.filter(pk__in=board_ids).select_related(GROUP_ANCESTOR_SELECT_RELATED).order_by("name", "pk")
    )
    roles = get_board_roles(viewer, boards) if boards else {}
    by_member = assignable_boards_by_member(team, boards)
    missing = {uid: {"id": uid, "boards": [], "hidden_count": 0} for uid in team}
    for board in boards:
        for uid in team:
            if board.pk in by_member[uid]:
                continue
            if roles.get(board.pk) is None:
                missing[uid]["hidden_count"] += 1
            else:
                missing[uid]["boards"].append({"id": board.pk, "name": board.name})
    return {"members": [m for m in missing.values() if m["boards"] or m["hidden_count"]]}


def set_team(swimlane, user_ids, assignable_ids):
    """Replace the lane's team with ``user_ids`` (already validated), keeping order.

    Rows for people who stay keep their id, so their place in the order is
    kept; new people are appended in the order given. ``assignable_ids`` is
    re-applied under the caller's lock so a member removed while the request
    queued is not written back.
    """
    wanted = [uid for uid in dict.fromkeys(user_ids) if uid in assignable_ids]
    current = set(
        SwimlaneTeamMember.objects.filter(swimlane=swimlane).values_list("user_id", flat=True)
    )
    SwimlaneTeamMember.objects.filter(swimlane=swimlane).exclude(user_id__in=wanted).delete()
    SwimlaneTeamMember.objects.bulk_create(
        [SwimlaneTeamMember(swimlane=swimlane, user_id=uid) for uid in wanted if uid not in current]
    )


def remove_from_board_teams(board_id, user_id):
    """Take a person off every lane team on a board (member removal, #2211).

    Shared by the REST member removal and the Django admin delete so a person
    removed either way does not return to a team silently when re-added.
    """
    SwimlaneTeamMember.objects.filter(swimlane__board_id=board_id, user_id=user_id).delete()
