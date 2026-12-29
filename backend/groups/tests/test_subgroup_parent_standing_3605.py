"""What leaves a subgroup is decided by the admins above every group that loses it (#3605).

One rule (``groups.models.user_may_end_group_access``) for taking a board out
of a group, moving a subgroup and deleting one: admin on a group that stays
above what moves, or on the top-level group when none does.
"""
import threading
from unittest import mock, skipUnless

from django.contrib.auth.models import AnonymousUser
from django.db import connection, connections, transaction
from django.test import TestCase, TransactionTestCase
from rest_framework.exceptions import PermissionDenied
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import Board, BoardMembership
from boards.permissions import get_board_role
from boards.tests.lock_wait import assert_blocked_on_lock
from groups import services
from groups.models import Group, GroupMembership, user_may_end_group_access
from groups.views import _subgroup_delete_refusal, require_group_admin_to_leave

ADMIN = GroupMembership.Role.ADMIN
LEAVE_REFUSED = (
    "You must be an admin of a group that stays above this board, or of its "
    "top-level group when none does, to move it there."
)
DELETE_NEEDS_ABOVE = "You must also be an admin of a group above this subgroup to delete it."
DELETE_NEEDS_TOP = (
    "This subgroup or one of its subgroups holds boards, so you must also be an admin of its "
    "top-level group to delete it. You can move the boards to a group above it first."
)


def _user(name, **extra):
    return User.objects.create_user(username=f"{name}3605", password="pass", **extra)


def _client(user):
    client = APIClient()
    client.force_authenticate(user)
    return client


class _Tree(TestCase):
    """root > division > team > nested; team2 under division, division2 under root, and a separate root ``other``.

    ``root_admin`` and ``division_admin`` administer those groups only.
    ``lead`` owns and administers every group below division, division2 and
    other, and holds nothing on division or root. ``board`` is in team;
    ``lead`` and ``division_admin`` are admins of it.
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
        cls.team2 = cls._group("Team 2", cls.lead, cls.division)
        cls.nested = cls._group("Nested", cls.lead, cls.team)
        cls.division2 = cls._group("Division 2", cls.lead, cls.root)
        cls.other = cls._group("Other", cls.lead)
        cls.board = Board.objects.create(name="B", owner=cls.lead, group=cls.team)
        BoardMembership.objects.create(board=cls.board, user=cls.lead, role=BoardMembership.Role.ADMIN)

    @staticmethod
    def _group(name, owner, parent=None):
        group = Group.objects.create(name=name, owner=owner, parent=parent)
        GroupMembership.objects.create(group=group, user=owner, role=ADMIN)
        return group

    @staticmethod
    def _make_admin(user, *groups):
        for group in groups:
            GroupMembership.objects.update_or_create(group=group, user=user, defaults={"role": ADMIN})

    def _delete(self, user, group):
        return _client(user).delete(f"/api/v1/groups/{group.pk}/")

    def _move_group(self, user, destination, board=None):
        return _client(user).post(
            f"/api/v1/boards/{(board or self.board).pk}/move-group/",
            {"group_id": destination.pk if destination else None}, format="json",
        )

    def _patch(self, user, destination):
        return _client(user).patch(
            f"/api/v1/boards/{self.board.pk}/",
            {"group": destination.pk if destination else None}, format="json",
        )

    def _put(self, user, destination):
        return _client(user).put(
            f"/api/v1/boards/{self.board.pk}/",
            {"name": "B", "group": destination.pk if destination else None}, format="json",
        )

    def _each_route(self, user, source, destination, expected):
        """The three ways to change a board's group give the same answer."""
        for route in (self._move_group, self._patch, self._put):
            with self.subTest(route=route.__name__, source=source.name, destination=destination and destination.name):
                Board.objects.filter(pk=self.board.pk).update(group=source)
                r = route(user, destination)
                self.assertEqual(r.status_code, expected, r.content)
                self.board.refresh_from_db()
                kept = source.pk if expected == 403 else (destination.pk if destination else None)
                self.assertEqual(self.board.group_id, kept)
                if expected == 403:
                    self.assertEqual(r.json()["detail"], LEAVE_REFUSED)


class MiddleGroupAdminTests(_Tree):
    """An admin of a group in the middle decides inside that group, and no further."""

    def setUp(self):
        self.admin = self.division_admin
        self._make_admin(self.admin, self.other, self.division2)

    def test_boards_move_freely_inside_the_group(self):
        for source, destination in (
            (self.division, self.team), (self.team, self.division), (self.team, self.team2),
            (self.nested, self.division), (self.nested, self.team2), (self.division, self.nested),
        ):
            self._each_route(self.admin, source, destination, 200)
            self.assertEqual(get_board_role(self.root_admin, self.board), "admin")

    def test_a_board_does_not_leave_the_group(self):
        # To another subgroup of Root, to another tree, and to personal.
        for source in (self.division, self.team, self.nested):
            for destination in (self.division2, self.other, None):
                self._each_route(self.admin, source, destination, 403)

    def test_a_subgroup_follows_the_rule_whoever_created_it(self):
        client = _client(self.admin)
        r = client.post("/api/v1/groups/", {"name": "New", "parent": self.division.pk}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        new = Group.objects.get(pk=r.json()["id"])
        board = Board.objects.create(name="In division", owner=self.lead, group=self.division)

        self.assertEqual(self._move_group(self.admin, new, board).status_code, 200)

        r = self._move_group(self.admin, None, board)
        self.assertEqual((r.status_code, r.json()["detail"]), (403, LEAVE_REFUSED))
        r = self._delete(self.admin, new)
        self.assertEqual((r.status_code, r.json()["detail"]), (403, DELETE_NEEDS_TOP))
        for target in (None, self.other.pk, self.division2.pk, self.root.pk):
            with self.subTest(target=target):
                for r in (
                    client.patch(f"/api/v1/groups/{new.pk}/", {"parent": target}, format="json"),
                    client.post(f"/api/v1/groups/{new.pk}/move/", {"parent": target}, format="json"),
                ):
                    self.assertEqual(r.status_code, 403, r.content)
        board.refresh_from_db()
        new.refresh_from_db()
        self.assertEqual((board.group_id, new.parent_id), (new.pk, self.division.pk))
        self.assertEqual(get_board_role(self.root_admin, board), "admin")

        # The boards moved back up, the empty subgroup is theirs to delete.
        self.assertEqual(self._move_group(self.admin, self.division, board).status_code, 200)
        self.assertEqual(self._delete(self.admin, new).status_code, 204)

    def test_subgroups_move_only_inside_the_group(self):
        client = _client(self.admin)
        for moving, target, expected in (
            (self.nested, self.division, 200), (self.nested, self.team2, 200), (self.team2, self.team, 200),
            (self.nested, self.root, 403), (self.nested, self.division2, 403), (self.nested, None, 403),
            (self.team, self.other, 403), (self.division, None, 403), (self.division, self.other, 403),
        ):
            with self.subTest(moving=moving.name, target=target and target.name):
                parent_id = moving.parent_id
                r = client.patch(
                    f"/api/v1/groups/{moving.pk}/", {"parent": target.pk if target else None}, format="json",
                )
                self.assertEqual(r.status_code, expected, r.content)
                Group.objects.filter(pk=moving.pk).update(parent=parent_id)


class TopGroupAdminTests(_Tree):
    """An admin of the top-level group decides for the whole tree."""

    def test_boards_go_anywhere_from_any_depth(self):
        self._make_admin(self.root_admin, self.other)
        # A board member too, so the board stays readable once it is personal.
        BoardMembership.objects.create(board=self.board, user=self.root_admin, role=BoardMembership.Role.ADMIN)
        for source in (self.root, self.division, self.team, self.nested):
            for destination in (None, self.other, self.division2):
                self._each_route(self.root_admin, source, destination, 200)

    def test_subgroups_go_anywhere_from_any_depth(self):
        self._make_admin(self.root_admin, self.other)
        for moving in (self.division, self.team, self.nested):
            for target in (None, self.other):
                with self.subTest(moving=moving.name, target=target and target.name):
                    parent_id = moving.parent_id
                    r = _client(self.root_admin).patch(
                        f"/api/v1/groups/{moving.pk}/", {"parent": target.pk if target else None}, format="json",
                    )
                    self.assertEqual(r.status_code, 200, r.content)
                    Group.objects.filter(pk=moving.pk).update(parent=parent_id)

    def test_an_owner_who_administers_it_deletes_a_subgroup_with_boards(self):
        self._make_admin(self.lead, self.root)
        self.assertEqual(self._delete(self.lead, self.team).status_code, 204)
        self.board.refresh_from_db()
        self.assertIsNone(self.board.group_id)

    def test_all_content_access_may_do_all_three(self):
        for destination in (None, self.other):
            self._each_route(self.all_content, self.nested, destination, 200)
        r = _client(self.all_content).patch(f"/api/v1/groups/{self.nested.pk}/", {"parent": None}, format="json")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(self._delete(self.all_content, self.team).status_code, 204)


class SubgroupAdminTests(_Tree):
    """An admin of the subgroup alone moves its boards further down it, and nowhere else."""

    def test_a_board_moves_down_only(self):
        self._each_route(self.lead, self.team, self.nested, 200)
        # Admin of both ends, but of no group that is over both.
        for destination in (self.team2, self.division2, self.other, None):
            self._each_route(self.lead, self.team, destination, 403)

    def test_a_role_below_admin_above_is_not_enough(self):
        for role in (GroupMembership.Role.MEMBER, GroupMembership.Role.VIEWER):
            for group in (self.division, self.root):
                GroupMembership.objects.create(group=group, user=self.lead, role=role)
            self._each_route(self.lead, self.team, None, 403)
            self.assertEqual(self._delete(self.lead, self.team).status_code, 403)
            GroupMembership.objects.filter(group__in=[self.division, self.root], user=self.lead).delete()


class DeleteSubgroupTests(_Tree):
    def test_owner_without_standing_above_is_refused(self):
        for group in (self.team, self.team2):  # with and without boards
            r = self._delete(self.lead, group)
            self.assertEqual((r.status_code, r.json()), (403, {"detail": DELETE_NEEDS_ABOVE}))
        self.board.refresh_from_db()
        self.assertEqual(self.board.group_id, self.team.pk)

    def test_a_subtree_with_boards_needs_admin_of_the_top_level_group(self):
        self._make_admin(self.lead, self.division)
        # Directly in the group, then in one of its subgroups.
        for holder in (self.team, self.nested):
            Board.objects.filter(pk=self.board.pk).update(group=holder)
            r = self._delete(self.lead, self.team)
            self.assertEqual((r.status_code, r.json()), (403, {"detail": DELETE_NEEDS_TOP}))
        Board.objects.filter(pk=self.board.pk).update(group=self.division)
        self.assertEqual(self._delete(self.lead, self.team).status_code, 204)

    def test_an_admin_above_who_does_not_own_the_subgroup_is_still_refused(self):
        r = self._delete(self.division_admin, self.team)
        self.assertEqual((r.status_code, r.json()["detail"]), (403, "Only the group owner can delete this group."))

    def _delete_with(self, group, change):
        """Delete ``group`` as ``lead``, with ``change`` committed just before the row locks are held."""
        real = services.lock_group_subtree_for_delete

        def changed_meanwhile(group_id):
            change()
            return real(group_id)

        with mock.patch("groups.services.lock_group_subtree_for_delete", side_effect=changed_meanwhile):
            return self._delete(self.lead, group)

    def test_the_parent_is_judged_again_under_the_group_lock(self):
        r = self._delete_with(
            self.other, lambda: Group.objects.filter(pk=self.other.pk).update(parent=self.division),
        )
        self.assertEqual((r.status_code, r.json()["detail"]), (403, DELETE_NEEDS_ABOVE))
        self.assertTrue(Group.objects.filter(pk=self.other.pk).exists())

    def test_the_boards_are_the_ones_read_under_the_group_lock(self):
        self._make_admin(self.lead, self.division)
        r = self._delete_with(
            self.team2, lambda: Board.objects.filter(pk=self.board.pk).update(group=self.team2),
        )
        self.assertEqual((r.status_code, r.json()["detail"]), (403, DELETE_NEEDS_TOP))
        self.assertTrue(Group.objects.filter(pk=self.team2.pk).exists())


class TopLevelGroupTests(_Tree):
    """A top-level group has nobody above it: its own admins decide, as before."""

    def test_its_boards_go_anywhere(self):
        for destination in (None, self.division2):
            self._each_route(self.lead, self.other, destination, 200)

    def test_its_owner_deletes_it_with_boards(self):
        Board.objects.filter(pk=self.board.pk).update(group=self.other)
        self.assertEqual(self._delete(self.lead, self.other).status_code, 204)

    def test_its_admins_move_it(self):
        r = _client(self.lead).patch(f"/api/v1/groups/{self.other.pk}/", {"parent": self.division2.pk}, format="json")
        self.assertEqual(r.status_code, 200)


class RuleTests(_Tree):
    def test_an_absent_or_anonymous_user_is_denied(self):
        for user in (None, AnonymousUser()):
            for group in (self.team, self.other):
                with self.subTest(user=user, group=group.name):
                    self.assertFalse(user_may_end_group_access(user, group, None))
                    self.assertFalse(user_may_end_group_access(user, group, group.pk))
                    self.assertEqual(_subgroup_delete_refusal(user, group, holds_boards=False), DELETE_NEEDS_ABOVE)

    def test_the_preview_and_the_undo_of_a_move_follow_the_same_rule(self):
        client = _client(self.division_admin)
        url = f"/api/v1/groups/{self.nested.pk}/"
        for target, expected in ((self.team2.pk, 200), (self.root.pk, 403), ("top", 403)):
            with self.subTest(target=target):
                self.assertEqual(client.get(f"{url}move-preview/", {"parent": target}).status_code, expected)
        moved = _client(self.root_admin).post(
            f"/api/v1/groups/{self.division2.pk}/move/", {"parent": self.division.pk}, format="json",
        )
        self.assertEqual(moved.status_code, 200, moved.content)
        entry = moved.json()["history_entry_id"]
        undo = f"/api/v1/groups/{self.division2.pk}/history/{entry}/undo/"
        self.assertEqual(client.post(undo).status_code, 403)
        self.assertEqual(_client(self.root_admin).post(undo).status_code, 201)

    def test_the_mover_needs_standing_in_the_new_place_to_undo(self):
        # Other, placed under Team, leaves Root's tree again only with admin on Root. Division 2,
        # made top level, is moved only by its own admins; Root's admin can no longer open it.
        for mover, group, parent, undone in (
            (self.lead, self.other, self.team.pk, 403),
            (self.root_admin, self.division2, None, 404),
        ):
            with self.subTest(mover=mover.username, group=group.name):
                url = f"/api/v1/groups/{group.pk}/"
                moved = _client(mover).post(f"{url}move/", {"parent": parent}, format="json")
                self.assertEqual(moved.status_code, 200, moved.content)
                entry = moved.json()["history_entry_id"]
                undo = _client(mover).post(f"{url}history/{entry}/undo/")
                self.assertEqual(undo.status_code, undone, undo.content)

    def test_no_destination_is_the_strictest_case(self):
        self._make_admin(self.lead, self.division)
        require_group_admin_to_leave(self.lead, self.team.pk, self.team2.pk)
        with self.assertRaises(PermissionDenied):
            require_group_admin_to_leave(self.lead, self.team.pk)

    def test_a_destination_that_does_not_exist_keeps_nothing(self):
        missing = Group.objects.order_by("-pk").first().pk + 1000
        self.assertFalse(user_may_end_group_access(self.division_admin, self.team, missing))
        self.assertTrue(user_may_end_group_access(self.root_admin, self.team, missing))

    def test_a_subgroup_move_answers_alike_for_a_hidden_and_an_unknown_parent(self):
        hidden = self._group("Hidden", self.root_admin)
        missing = Group.objects.order_by("-pk").first().pk + 1000
        for user in (self.lead, self.division_admin, self.root_admin):
            url = f"/api/v1/groups/{self.team.pk}/"
            GroupMembership.objects.filter(group=hidden).delete()
            answers = [_client(user).patch(url, {"parent": pk}, format="json") for pk in (hidden.pk, missing)]
            with self.subTest(user=user.username):
                self.assertEqual(answers[0].status_code, 400 if user == self.root_admin else 403)
                self.assertEqual(
                    (answers[0].status_code, answers[0].json()), (answers[1].status_code, answers[1].json()),
                )

    def test_the_leave_check_loads_the_parent_chain_once(self):
        """The group with its chain, admin on it, the destination's chain, then admin on what stays."""
        with self.assertNumQueries(4):
            require_group_admin_to_leave(self.division_admin, self.nested.pk, self.team2.pk)
        # No destination: there is no second chain to read.
        with self.assertNumQueries(3):
            require_group_admin_to_leave(self.root_admin, self.nested.pk, None)


@skipUnless(connection.vendor == "postgresql", "row locks need PostgreSQL")
class DeleteWaitsForABoardTests(TransactionTestCase):
    """A delete that queues behind a board being placed in the subgroup is judged with that board in it."""

    def test_the_delete_sees_the_board_it_waited_for(self):
        root_admin, admin = _user("root"), _user("division")
        root = _Tree._group("Root", root_admin)
        division = _Tree._group("Division", admin, root)
        team = _Tree._group("Team", admin, division)
        board = Board.objects.create(name="B", owner=admin, group=division)
        answers = []

        def delete():
            try:
                answers.append(_client(admin).delete(f"/api/v1/groups/{team.pk}/"))
            finally:
                connections.close_all()

        thread = threading.Thread(target=delete, daemon=True)
        with transaction.atomic():
            self.assertTrue(services.lock_group_for_board_placement(team.pk))
            Board.objects.filter(pk=board.pk).update(group=team)
            thread.start()
            assert_blocked_on_lock(self, thread, "the delete should wait for the placement")
        thread.join(30)
        self.assertEqual([(r.status_code, r.json()["detail"]) for r in answers], [(403, DELETE_NEEDS_TOP)])
        self.assertTrue(Group.objects.filter(pk=team.pk).exists())
