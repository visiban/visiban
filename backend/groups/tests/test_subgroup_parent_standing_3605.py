"""Ending the access a subgroup's parent chain gives needs admin above it (#3605).

One rule (``groups.models.user_is_group_admin_above``) for moving a subgroup,
deleting it, and taking a board out from under the groups above it.
"""
from django.test import TestCase
from rest_framework.exceptions import PermissionDenied
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import Board, BoardMembership
from boards.permissions import get_board_role
from groups.models import (
    Group, GroupMembership, access_above_continues, user_is_group_admin_above,
)
from groups.views import require_group_admin_to_leave

ADMIN = GroupMembership.Role.ADMIN


def _user(name, **extra):
    return User.objects.create_user(username=f"{name}3605", password="pass", **extra)


def _client(user):
    client = APIClient()
    client.force_authenticate(user)
    return client


class _Tree(TestCase):
    """root > division > team, with a sibling team, a group under team, and a separate root.

    ``lead`` owns and administers team, sibling, nested and other, and holds
    nothing on division or root.
    """

    @classmethod
    def setUpTestData(cls):
        cls.root_admin = _user("root")
        cls.division_admin = _user("division")
        cls.lead = _user("lead")
        cls.all_content = _user("all", can_access_all_content=True)
        cls.root = cls._group("Root", cls.root_admin)
        cls.division = cls._group("Division", cls.division_admin, cls.root)
        cls.team = cls._group("Team", cls.lead, cls.division)
        cls.sibling = cls._group("Sibling", cls.lead, cls.division)
        cls.nested = cls._group("Nested", cls.lead, cls.team)
        cls.under_root = cls._group("Under root", cls.lead, cls.root)
        cls.other = cls._group("Other", cls.lead)
        cls.board = Board.objects.create(name="B", owner=cls.lead, group=cls.team)
        BoardMembership.objects.create(board=cls.board, user=cls.lead, role=BoardMembership.Role.ADMIN)

    @staticmethod
    def _group(name, owner, parent=None):
        group = Group.objects.create(name=name, owner=owner, parent=parent)
        GroupMembership.objects.create(group=group, user=owner, role=ADMIN)
        return group


class DeleteSubgroupTests(_Tree):
    def _delete(self, user, group):
        return _client(user).delete(f"/api/v1/groups/{group.pk}/")

    def test_owner_without_standing_above_is_refused(self):
        r = self._delete(self.lead, self.team)
        self.assertEqual(r.status_code, 403)
        self.assertEqual(
            r.json(), {"detail": "You must also be an admin of a group above this subgroup to delete it."},
        )
        self.board.refresh_from_db()
        self.assertEqual(self.board.group_id, self.team.pk)

    def test_owner_who_is_admin_of_the_parent_or_of_a_higher_group_may_delete(self):
        for above in (self.division, self.root):
            with self.subTest(above=above.name):
                group = self._group(f"Under {above.name}", self.lead, self.division)
                row = GroupMembership.objects.create(group=above, user=self.lead, role=ADMIN)
                self.assertEqual(self._delete(self.lead, group).status_code, 204)
                row.delete()

    def test_a_member_role_above_is_not_enough(self):
        GroupMembership.objects.create(group=self.division, user=self.lead, role=GroupMembership.Role.MEMBER)
        self.assertEqual(self._delete(self.lead, self.team).status_code, 403)

    def test_an_admin_above_who_does_not_own_the_subgroup_is_still_refused(self):
        r = self._delete(self.division_admin, self.team)
        self.assertEqual(r.status_code, 403)
        self.assertEqual(r.json()["detail"], "Only the group owner can delete this group.")

    def test_all_content_access_may_delete(self):
        self.assertEqual(self._delete(self.all_content, self.team).status_code, 204)

    def test_a_top_level_group_needs_no_more_than_before(self):
        self.assertEqual(self._delete(self.lead, self.other).status_code, 204)

    def test_the_parent_is_judged_again_under_the_group_lock(self):
        """A parent set while the delete waits for the row lock is the one that counts."""
        from unittest import mock

        from groups import services

        real = services.lock_group_subtree_for_delete

        def moved_meanwhile(group_id):
            Group.objects.filter(pk=group_id).update(parent=self.division)
            return real(group_id)

        with mock.patch("groups.services.lock_group_subtree_for_delete", side_effect=moved_meanwhile):
            r = self._delete(self.lead, self.other)
        self.assertEqual(r.status_code, 403)
        self.assertTrue(Group.objects.filter(pk=self.other.pk).exists())


class MoveBoardOutOfSubgroupTests(_Tree):
    def _move_group(self, user, destination):
        return _client(user).post(
            f"/api/v1/boards/{self.board.pk}/move-group/",
            {"group_id": destination.pk if destination else None}, format="json",
        )

    def _patch(self, user, destination):
        return _client(user).patch(
            f"/api/v1/boards/{self.board.pk}/",
            {"group": destination.pk if destination else None}, format="json",
        )

    def _each_route(self, user, destination, expected):
        for route in (self._move_group, self._patch):
            with self.subTest(route=route.__name__, destination=destination and destination.name):
                Board.objects.filter(pk=self.board.pk).update(group=self.team)
                r = route(user, destination)
                self.assertEqual(r.status_code, expected, r.content)
                self.board.refresh_from_db()
                kept = self.team.pk if expected == 403 else (destination.pk if destination else None)
                self.assertEqual(self.board.group_id, kept)
                if expected == 403:
                    self.assertEqual(
                        r.json()["detail"],
                        "You must be an admin of a group above this subgroup to move a board out from under it.",
                    )

    def test_a_subgroup_admin_may_not_move_it_out_from_under_the_groups_above(self):
        # Personal, a separate tree, and a group that leaves only Division behind.
        for destination in (None, self.other, self.under_root):
            self._each_route(self.lead, destination, 403)

    def test_a_role_below_admin_above_is_not_enough(self):
        for role in (GroupMembership.Role.MEMBER, GroupMembership.Role.VIEWER):
            row = GroupMembership.objects.create(group=self.division, user=self.lead, role=role)
            self._each_route(self.lead, None, 403)
            row.delete()

    def test_a_subgroup_admin_may_move_it_where_every_group_above_still_applies(self):
        for destination in (self.sibling, self.nested):
            self._each_route(self.lead, destination, 200)
            self.assertEqual(get_board_role(self.division_admin, self.board), "admin")
            self.assertEqual(get_board_role(self.root_admin, self.board), "admin")

    def test_an_admin_above_may_move_it_out(self):
        for above in (self.division, self.root):
            row = GroupMembership.objects.create(group=above, user=self.lead, role=ADMIN)
            for destination in (None, self.other):
                self._each_route(self.lead, destination, 200)
            row.delete()

    def test_all_content_access_may_move_it_out(self):
        for destination in (None, self.other):
            self._each_route(self.all_content, destination, 200)

    def test_a_board_in_a_top_level_group_follows_that_group_alone(self):
        Board.objects.filter(pk=self.board.pk).update(group=self.other)
        self.assertEqual(self._move_group(self.lead, None).status_code, 200)


class RuleTests(_Tree):
    def test_moving_the_subgroup_follows_the_same_rule(self):
        for user, allowed in (
            (self.lead, False), (self.division_admin, True), (self.root_admin, True), (self.all_content, True),
        ):
            with self.subTest(user=user.username):
                self.assertIs(user_is_group_admin_above(user, Group.objects.get(pk=self.team.pk)), allowed)
                r = _client(user).patch(f"/api/v1/groups/{self.team.pk}/", {"parent": None}, format="json")
                self.assertEqual(r.status_code, 200 if allowed else 403, r.content)
                Group.objects.filter(pk=self.team.pk).update(parent=self.division)

    def test_no_destination_is_the_strictest_case(self):
        with self.assertRaises(PermissionDenied):
            require_group_admin_to_leave(self.lead, self.team.pk)
        require_group_admin_to_leave(self.lead, self.team.pk, self.sibling.pk)
        require_group_admin_to_leave(self.lead, self.other.pk)

    def test_the_leave_check_loads_the_parent_chain_once(self):
        """The group with its chain, admin on it, admin above it, then the destination's chain."""
        with self.assertNumQueries(4):
            require_group_admin_to_leave(self.lead, self.team.pk, self.sibling.pk)
        # Admin above it: the destination is not read.
        with self.assertNumQueries(3):
            require_group_admin_to_leave(self.lead, self.nested.pk, None)

    def test_a_destination_that_does_not_exist_keeps_nothing(self):
        missing = Group.objects.order_by("-pk").first().pk + 1000
        self.assertFalse(access_above_continues(self.team, missing))
        self.assertFalse(access_above_continues(self.team, None))
        self.assertTrue(access_above_continues(self.other, None))
