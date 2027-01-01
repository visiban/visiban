"""Every place that works out a group or board role gives the same answer.

The role in effect is the highest one a person holds on a group and its
ancestors (``groups.roles``), and an admin of a board's groups is an admin of
the board whatever older explicit row exists. Each case below builds one tree,
three levels deep, and asks every lookup about it, before and after the
parent's role goes up and comes back down.
"""

from types import SimpleNamespace
from unittest.mock import patch

from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APIClient

from accounts.models import User
from boards.consumers import _lookup_role
from boards.models import Board, BoardMembership, Column
from boards.permissions import (
    GROUP_ANCESTOR_SELECT_RELATED,
    can_modify_others_content,
    get_board_role,
    get_board_roles,
    group_derived_board_role,
    group_derived_board_roles,
)
from boards.services.reassignment import REASON_VIEW_ONLY, AccessSnapshot
from boards.utils import _get_assignable_member_ids, _group_inherited_roles
from boards.views._helpers import get_accessible_boards_queryset, get_board_for_user
from groups.access_diff import compute_access_diff
from groups.counts import annotate_group_counts
from groups.models import Group, GroupMembership, group_role_resolver, user_is_group_admin
from groups.roles import GROUP_ROLE_RANK, highest_group_role
from groups.services import highest_inherited_role

ROLES = ("viewer", "collaborator", "member", "admin")


def higher(*roles):
    return max((r for r in roles if r), key=GROUP_ROLE_RANK.__getitem__, default=None)


class RuleTests(TestCase):
    def test_highest_wins_and_the_nearest_is_the_source_for_equal_roles(self):
        self.assertEqual(highest_group_role([3, 2, 1], {3: "viewer", 1: "admin"}), ("admin", 1))
        self.assertEqual(highest_group_role([3, 2, 1], {2: "member", 1: "member"}), ("member", 2))

    def test_absent_and_unknown_input_gives_no_role(self):
        self.assertEqual(highest_group_role([], {1: "admin"}), (None, None))
        self.assertEqual(highest_group_role([1], {}), (None, None))
        self.assertEqual(highest_group_role([2, 1], {2: "owner", 1: None}), (None, None))
        self.assertEqual(highest_group_role([2, 1], {2: "owner", 1: "viewer"}), ("viewer", 1))

    def test_the_rank_covers_exactly_the_stored_roles_in_board_order(self):
        from boards.invites import ROLE_RANK

        self.assertEqual(set(GROUP_ROLE_RANK), set(GroupMembership.Role.values))
        self.assertEqual(GROUP_ROLE_RANK, {str(r): ROLE_RANK[r] for r in GroupMembership.Role.values})


class _Tree(TestCase):
    """Top > Middle > Leaf, a board in Leaf, and one person whose role is asked about."""

    def setUp(self):
        self.owner = User.objects.create_user(username="rl_owner", password="pw")
        self.person = User.objects.create_user(username="rl_person", password="pw")
        self.top = Group.objects.create(name="Top", owner=self.owner)
        self.middle = Group.objects.create(name="Middle", owner=self.owner, parent=self.top)
        self.leaf = Group.objects.create(name="Leaf", owner=self.owner, parent=self.middle)
        GroupMembership.objects.create(group=self.top, user=self.owner, role="admin")
        self.board = Board.objects.create(name="Board", owner=self.owner, group=self.leaf)
        Column.objects.create(board=self.board, name="To do", position=0)
        self.api = APIClient()
        self.api.force_authenticate(self.person)
        self.admin_api = APIClient()
        self.admin_api.force_authenticate(self.owner)

    def _bare(self):
        return Board.objects.get(pk=self.board.pk)

    def _loaded(self):
        return Board.objects.select_related(GROUP_ANCESTOR_SELECT_RELATED).get(pk=self.board.pk)

    def board_answers(self):
        """``{lookup: role}`` for every way a board role is worked out."""
        answers = {
            "get_board_role, bare board": get_board_role(self.person, self._bare()),
            "get_board_role, loaded board": get_board_role(self.person, self._loaded()),
            "get_board_roles": get_board_roles(self.person, [self._loaded()])[self.board.pk],
        }
        for slim in (False, True):
            _, role = get_board_for_user(self.board.pk, self.person, slim=slim)
            answers[f"get_board_for_user, slim={slim}"] = role
        full = self.api.get(f"/api/v1/boards/{self.board.pk}/full/").json()
        answers["/full/ current_user_role"] = full["current_user_role"]
        row = next(m for m in full["members"] if m["user"]["id"] == self.person.pk)
        answers["/full/ roster"] = row["role"]
        answers["AccessSnapshot"] = AccessSnapshot([self._loaded()])._member_role(self.board.pk, self.person.pk)
        # What the board socket resolves on connect and on each access re-check.
        answers["realtime"] = _lookup_role(self.person, self.board.pk)
        return answers

    def assert_board_role(self, expected):
        for lookup, role in self.board_answers().items():
            self.assertEqual(role, expected, lookup)
        board = self._loaded()
        assignable = expected != "viewer"
        self.assertEqual(self.person.pk in _get_assignable_member_ids(board), assignable)
        snapshot = AccessSnapshot([board])
        reason = None if assignable else REASON_VIEW_ONLY
        self.assertEqual(snapshot.reason(self.board.pk, self.person.pk), reason)
        self.assertEqual(snapshot.reason_for_reader(self.board.pk, self.person.pk, None), reason)
        self.assertEqual(self.person.pk in snapshot.admin_ids(self.board.pk), expected == "admin")
        self.assertTrue(get_accessible_boards_queryset(self.person).filter(pk=self.board.pk).exists())
        # A column write is a board admin's.
        resp = self.api.post(
            f"/api/v1/boards/{self.board.pk}/columns/", {"name": "Extra"}, format="json",
        )
        self.assertEqual(resp.status_code == 201, expected == "admin", resp.content)
        Column.objects.filter(board=self.board, name="Extra").delete()

    def assert_group_role(self, expected, *, stored, above):
        """The group side, asked about Leaf. *stored* is the direct role, *above* the inherited one."""
        board = self._loaded()
        self.assertEqual(group_derived_board_role(self.person, board), expected)
        self.assertEqual(group_derived_board_roles([self.person], board)[self.person.pk], expected)
        self.assertEqual(_group_inherited_roles(board)[self.person.pk], expected)
        self.assertEqual(highest_inherited_role(self.leaf.pk, self.person.pk), above)
        leaf = Group.objects.get(pk=self.leaf.pk)
        self.assertEqual(group_role_resolver(self.person)(leaf)[0], expected)
        self.assertEqual(user_is_group_admin(self.person, leaf), expected == "admin")
        self.assertEqual(
            self.api.get(f"/api/v1/groups/{self.leaf.pk}/").json()["current_user_role"], expected,
        )
        # The Access tab: the stored role, and the inherited one beside it.
        paged = self.admin_api.get(f"/api/v1/groups/{self.leaf.pk}/members/paged/").json()["results"]
        bare = self.admin_api.get(f"/api/v1/groups/{self.leaf.pk}/members/").json()
        for rows in (bare, paged):
            listed = [r for r in rows if r["user"]["id"] == self.person.pk]
            self.assertEqual(len(listed), 1)
            row = listed[0]
            self.assertEqual(higher(row["role"], row["inherited_role"]), expected)
            if stored is not None:
                self.assertEqual((row["role"], row["inherited_role"]), (stored, above))
        raises = stored is not None and GROUP_ROLE_RANK[stored] > GROUP_ROLE_RANK.get(above, 0)
        count = annotate_group_counts(Group.objects.filter(pk=self.leaf.pk)).get()._custom_direct_count
        self.assertEqual(count, int(raises))
        # Inviting people to the group is a group admin's.
        resp = self.api.post(f"/api/v1/groups/{self.leaf.pk}/invite-links/", {"role": "member"}, format="json")
        self.assertEqual(resp.status_code == 201, expected == "admin", resp.content)


class SubgroupRoleTests(_Tree):
    """A direct role on a subgroup never gives less than the parent groups give."""

    def _cases(self):
        for where in ("top", "middle"):
            for promoted in ("member", "admin"):
                for demoted in ("collaborator", "viewer"):
                    yield where, promoted, demoted

    def test_every_lookup_follows_the_parent_up_and_down_again(self):
        direct = GroupMembership.objects.create(group=self.leaf, user=self.person, role="viewer")
        for where, promoted, demoted in self._cases():
            with self.subTest(where=where, promoted=promoted, demoted=demoted):
                above = GroupMembership.objects.create(group=getattr(self, where), user=self.person, role=promoted)
                self.assert_group_role(promoted, stored="viewer", above=promoted)
                self.assert_board_role(promoted)
                # The demotion takes effect by itself: no row below was changed.
                GroupMembership.objects.filter(pk=above.pk).update(role=demoted)
                self.assert_group_role(demoted, stored="viewer", above=demoted)
                self.assert_board_role(demoted)
                above.delete()
                self.assert_group_role("viewer", stored="viewer", above=None)
                self.assert_board_role("viewer")
                direct.refresh_from_db()
                self.assertEqual(direct.role, "viewer")

    def test_a_higher_direct_role_still_raises(self):
        GroupMembership.objects.create(group=self.top, user=self.person, role="viewer")
        GroupMembership.objects.create(group=self.leaf, user=self.person, role="member")
        self.assert_group_role("member", stored="member", above="viewer")
        self.assert_board_role("member")

    def test_three_levels_take_the_highest_wherever_it_is(self):
        for roles in (("admin", "viewer", "member"), ("member", "admin", "viewer"), ("viewer", "collaborator", "admin")):
            with self.subTest(roles=roles):
                for group, role in zip((self.top, self.middle, self.leaf), roles):
                    GroupMembership.objects.update_or_create(group=group, user=self.person, defaults={"role": role})
                self.assert_group_role("admin", stored=roles[2], above=higher(*roles[:2]))
                self.assert_board_role("admin")

    def test_an_inherited_row_names_the_group_with_the_highest_role(self):
        GroupMembership.objects.create(group=self.top, user=self.person, role="admin")
        GroupMembership.objects.create(group=self.middle, user=self.person, role="viewer")
        self.assert_group_role("admin", stored=None, above="admin")
        rows = self.admin_api.get(f"/api/v1/groups/{self.leaf.pk}/members/").json()
        row = next(r for r in rows if r["user"]["id"] == self.person.pk)
        self.assertEqual((row["role"], row["inherited_from"]), ("admin", "Top"))
        detail = self.api.get(f"/api/v1/groups/{self.leaf.pk}/").json()
        self.assertEqual(detail["current_user_role_source"], {"id": self.top.pk, "name": "Top"})

    def test_an_unknown_stored_role_neither_grants_nor_hides(self):
        GroupMembership.objects.create(group=self.leaf, user=self.person, role="bogus")
        self.assertIsNone(get_board_role(self.person, self._loaded()))
        GroupMembership.objects.create(group=self.top, user=self.person, role="member")
        self.assert_board_role("member")

    def test_a_group_moderator_flag_is_never_inherited(self):
        """A group role raises the role only; moderating others' cards needs the board flag."""
        GroupMembership.objects.create(group=self.top, user=self.person, role="member")
        GroupMembership.objects.create(group=self.leaf, user=self.person, role="viewer")
        board = self._loaded()
        role = get_board_role(self.person, board)
        self.assertEqual(role, "member")
        self.assertFalse(can_modify_others_content(board, role, self.person))

    def test_the_move_preview_judges_by_the_same_rule(self):
        """Leaf moves away from Middle: the admin role from Top goes, the direct viewer row stays."""
        GroupMembership.objects.create(group=self.top, user=self.person, role="admin")
        GroupMembership.objects.create(group=self.middle, user=self.person, role="viewer")
        GroupMembership.objects.create(group=self.leaf, user=self.person, role="viewer")
        diff = compute_access_diff(Group.objects.get(pk=self.leaf.pk), None, people_only=True)
        self.assertIn(self.person.pk, diff.role_changed_user_ids)
        under_top = compute_access_diff(Group.objects.get(pk=self.leaf.pk), self.top, people_only=True)
        self.assertIn(self.person.pk, under_top.unchanged_user_ids)


class ExplicitBoardRowTests(_Tree):
    """An explicit board row may narrow a group member, never a group admin."""

    def setUp(self):
        super().setUp()
        self.row = BoardMembership.objects.create(board=self.board, user=self.person, role="viewer")

    def test_a_group_admin_is_admin_whatever_the_older_row_says(self):
        for where in ("top", "middle", "leaf"):
            for stored in ("viewer", "collaborator", "member"):
                with self.subTest(where=where, stored=stored):
                    BoardMembership.objects.filter(pk=self.row.pk).update(role=stored)
                    membership = GroupMembership.objects.create(
                        group=getattr(self, where), user=self.person, role="admin",
                    )
                    self.assert_board_role("admin")
                    # Demoted again, the explicit row decides as before.
                    GroupMembership.objects.filter(pk=membership.pk).update(role="member")
                    self.assert_board_role(stored)
                    membership.delete()
                    self.row.refresh_from_db()
                    self.assertEqual(self.row.role, stored)

    def test_the_row_still_narrows_a_group_member(self):
        GroupMembership.objects.create(group=self.leaf, user=self.person, role="member")
        self.assert_board_role("viewer")

    def test_the_roster_keeps_the_rows_id_so_it_can_be_removed(self):
        GroupMembership.objects.create(group=self.top, user=self.person, role="admin")
        full = self.admin_api.get(f"/api/v1/boards/{self.board.pk}/full/").json()
        row = next(m for m in full["members"] if m["user"]["id"] == self.person.pk)
        self.assertEqual((row["id"], row["role"]), (self.row.pk, "admin"))

    def test_a_row_with_an_unknown_role_keeps_granting_nothing(self):
        GroupMembership.objects.create(group=self.top, user=self.person, role="admin")
        BoardMembership.objects.filter(pk=self.row.pk).update(role="bogus")
        self.assertIsNone(get_board_role(self.person, self._loaded()))
        self.assertIsNone(get_board_roles(self.person, [self._loaded()])[self.board.pk])
        self.assertNotIn(self.person.pk, _get_assignable_member_ids(self._loaded()))
        self.assertEqual(self.api.get(f"/api/v1/boards/{self.board.pk}/full/").status_code, 404)

    def test_a_stored_moderator_flag_on_a_viewer_row_stays_off(self):
        BoardMembership.objects.filter(pk=self.row.pk).update(is_moderator=True)
        membership = GroupMembership.objects.create(group=self.top, user=self.person, role="admin")
        GroupMembership.objects.filter(pk=membership.pk).update(role="member")
        board, role = get_board_for_user(self.board.pk, self.person)
        self.assertEqual(role, "viewer")
        self.assertFalse(can_modify_others_content(board, role, self.person))

    def test_the_answer_kept_on_the_board_is_for_the_caller_only(self):
        """A board loaded for a group admin does not make another member one."""
        admin = User.objects.create_user(username="rl_admin", password="pw")
        GroupMembership.objects.create(group=self.top, user=admin, role="admin")
        BoardMembership.objects.create(board=self.board, user=admin, role="viewer")
        board, role = get_board_for_user(self.board.pk, admin)
        self.assertEqual(role, "admin")
        self.assertEqual(get_board_role(self.person, board), "viewer")
        # And with no answer kept at all, it is read from the rows.
        del board._group_admin_for
        self.assertEqual(get_board_role(admin, board), "admin")


class QueryCountTests(_Tree):
    """Working the role out costs no more queries than reading the explicit row did."""

    def _count(self, fn):
        with CaptureQueriesContext(connection) as ctx:
            fn()
        return len(ctx.captured_queries)

    def test_an_explicit_row_costs_one_query(self):
        BoardMembership.objects.create(board=self.board, user=self.person, role="viewer")
        for role in (None, "member", "admin"):
            with self.subTest(group_role=role):
                if role:
                    GroupMembership.objects.update_or_create(
                        group=self.top, user=self.person, defaults={"role": role},
                    )
                board = self._loaded()
                self.assertEqual(self._count(lambda: get_board_role(self.person, board)), 1)

    def test_loading_the_board_for_a_user_answers_it_too(self):
        BoardMembership.objects.create(board=self.board, user=self.person, role="viewer")
        plain = self._count(lambda: get_board_for_user(self.board.pk, self.person))
        GroupMembership.objects.create(group=self.top, user=self.person, role="admin")
        self.assertEqual(self._count(lambda: get_board_for_user(self.board.pk, self.person)), plain)
        # The board and its prefetches: no role query.
        self.assertEqual(plain, 4)

    def test_the_bulk_lookup_stays_at_two(self):
        GroupMembership.objects.create(group=self.top, user=self.person, role="admin")
        for i in range(4):
            board = Board.objects.create(name=f"B{i}", owner=self.owner, group=self.leaf)
            BoardMembership.objects.create(board=board, user=self.person, role="viewer")
        boards = list(Board.objects.select_related(GROUP_ANCESTOR_SELECT_RELATED).all())
        with self.assertNumQueries(2):
            roles = get_board_roles(self.person, boards)
        self.assertEqual(set(roles.values()), {"admin"})


class SubgroupFrameTests(_Tree):
    """A role change reaches the subgroups whose listed row it changes."""

    def _inherited_frames(self, call):
        with patch("groups.broadcast.broadcast_group_event") as send:
            with self.captureOnCommitCallbacks(execute=True):
                resp = call()
        self.assertLess(resp.status_code, 300, resp.content)
        return {
            c.args[0]: (c.args[2]["role"], c.args[2]["inherited_from"])
            for c in send.call_args_list
            if c.args[1] == "member.updated" and c.args[2].get("id") is None
        }

    def _set_top(self, role):
        return self._inherited_frames(lambda: self.admin_api.patch(
            f"/api/v1/groups/{self.top.pk}/members/{self.person.pk}/", {"role": role}, format="json",
        ))

    def test_promotion_and_demotion_switch_the_listed_row(self):
        GroupMembership.objects.create(group=self.top, user=self.person, role="viewer")
        GroupMembership.objects.create(group=self.middle, user=self.person, role="collaborator")
        # Leaf listed Middle's collaborator row; Top's admin row outranks it.
        self.assertEqual(self._set_top("admin"), {self.leaf.pk: ("admin", "Top")})
        # Back down: Leaf lists Middle's row again.
        self.assertEqual(self._set_top("viewer"), {self.leaf.pk: ("collaborator", "Middle")})
        # A change that leaves Middle's row in effect changes nothing on Leaf.
        self.assertEqual(self._set_top("collaborator"), {})

    def test_a_removed_higher_row_hands_over_to_the_nearer_one(self):
        GroupMembership.objects.create(group=self.top, user=self.person, role="admin")
        GroupMembership.objects.create(group=self.middle, user=self.person, role="viewer")
        frames = self._inherited_frames(
            lambda: self.admin_api.delete(f"/api/v1/groups/{self.top.pk}/members/{self.person.pk}/")
        )
        self.assertEqual(frames, {self.leaf.pk: ("viewer", "Middle")})

    def test_frames_match_what_the_members_list_shows(self):
        GroupMembership.objects.create(group=self.top, user=self.person, role="member")
        GroupMembership.objects.create(group=self.middle, user=self.person, role="viewer")
        frames = self._set_top("admin")
        rows = self.admin_api.get(f"/api/v1/groups/{self.leaf.pk}/members/").json()
        row = next(r for r in rows if r["user"]["id"] == self.person.pk)
        self.assertEqual(frames[self.leaf.pk], (row["role"], row["inherited_from"]))


class AbsentInputTests(TestCase):
    def test_a_board_with_no_group_ignores_group_roles(self):
        owner = User.objects.create_user(username="rl_solo", password="pw")
        person = User.objects.create_user(username="rl_solo_person", password="pw")
        group = Group.objects.create(name="Elsewhere", owner=owner)
        GroupMembership.objects.create(group=group, user=person, role="admin")
        board = Board.objects.create(name="Solo", owner=owner)
        self.assertIsNone(get_board_role(person, board))
        BoardMembership.objects.create(board=board, user=person, role="viewer")
        self.assertEqual(get_board_role(person, board), "viewer")
        self.assertEqual(get_board_for_user(board.pk, person)[1], "viewer")
        self.assertEqual(get_board_roles(person, [board])[board.pk], "viewer")

    def test_no_viewer_has_no_group_role(self):
        self.assertEqual(group_role_resolver(None)(SimpleNamespace(pk=1, parent=None)), (None, None))

    def test_the_listed_source_reads_the_chain_only(self):
        from groups.broadcast import _listing_source

        inherited = {1: ("member", None), 9: ("admin", None)}
        self.assertEqual(_listing_source([1, 2], inherited), 1)
        self.assertEqual(_listing_source([1, 2], inherited, {2: "admin", 9: "admin"}), 2)
        self.assertEqual(_listing_source([1, 2], inherited, {1: None}), None)
        self.assertEqual(_listing_source([1, 2], {}), None)
