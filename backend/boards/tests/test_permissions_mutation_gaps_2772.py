"""Gap tests for the ``boards/permissions.py`` mutants that survived 2026-11-29 (#2772).

Pins the exact return values of the sibling-frame predicate (#2443), the
audience gate (fail closed on an absent or malformed audience, #1075) and
``group_derived_board_role`` (#1942). Every assertion is on the exact tuple or
value, because the mutants only change a constant, a connective or a boundary.
"""

from django.test import SimpleTestCase, TestCase

from boards.models import Board
from boards.permissions import audience_gate, group_derived_board_role, is_sibling_frame
from boards.tests.conftest import _make_user
from groups.models import Group, GroupMembership

PARENT_CHANGED = "card.parent_changed"
SIBLINGS = {"card_ids": [1], "siblings": True}


class IsSiblingFrameTests(SimpleTestCase):
    def test_true_only_for_the_parent_changed_siblings_frame(self):
        self.assertIs(is_sibling_frame(PARENT_CHANGED, SIBLINGS), True)

    def test_other_event_type_is_not_a_sibling_frame(self):
        self.assertIs(is_sibling_frame("card.updated", SIBLINGS), False)

    def test_non_dict_data_is_not_a_sibling_frame(self):
        self.assertIs(is_sibling_frame(PARENT_CHANGED, ["siblings"]), False)
        self.assertIs(is_sibling_frame(PARENT_CHANGED, None), False)

    def test_siblings_must_be_the_boolean_true(self):
        self.assertIs(is_sibling_frame(PARENT_CHANGED, {"siblings": False}), False)
        self.assertIs(is_sibling_frame(PARENT_CHANGED, {"siblings": 1}), False)
        self.assertIs(is_sibling_frame(PARENT_CHANGED, {"card_ids": [1]}), False)


class AudienceGateTests(SimpleTestCase):
    def test_ungated_frame_with_no_audience(self):
        self.assertEqual(audience_gate("card.updated", {"a": 1}, None), (False, None))
        self.assertEqual(
            audience_gate(PARENT_CHANGED, {"siblings": False}, None), (False, None)
        )

    def test_positive_int_audience_is_returned(self):
        self.assertEqual(audience_gate("card.updated", {}, 7), (True, 7))
        self.assertEqual(audience_gate("card.updated", {}, 1), (True, 1))

    def test_sibling_frame_is_gated_even_without_an_audience(self):
        self.assertEqual(audience_gate(PARENT_CHANGED, SIBLINGS, None), (True, None))

    def test_sibling_frame_with_an_audience_keeps_it(self):
        self.assertEqual(audience_gate(PARENT_CHANGED, SIBLINGS, 5), (True, 5))

    def test_malformed_audience_is_gated_with_no_board(self):
        for bad in (0, -3, True, False, "7", 7.0, [7]):
            with self.subTest(audience=bad):
                self.assertEqual(audience_gate("card.updated", {}, bad), (True, None))
        self.assertEqual(audience_gate(PARENT_CHANGED, SIBLINGS, 0), (True, None))


class GroupDerivedBoardRoleTests(TestCase):
    def setUp(self):
        self.owner = _make_user("gdr-owner")
        self.user = _make_user("gdr-user")
        self.group = Group.objects.create(name="G", owner=self.owner)

    def _board(self, group):
        board = Board.objects.create(name="B", owner=self.owner, group=group)
        return Board.objects.select_related("group__parent__parent").get(pk=board.pk)

    def test_none_when_board_has_no_group(self):
        self.assertIsNone(group_derived_board_role(self.user, self._board(None)))

    def test_none_when_user_is_in_no_ancestor_group(self):
        self.assertIsNone(group_derived_board_role(self.user, self._board(self.group)))

    def test_returns_the_users_group_role(self):
        GroupMembership.objects.create(
            group=self.group, user=self.user, role=GroupMembership.Role.ADMIN
        )
        self.assertEqual(
            group_derived_board_role(self.user, self._board(self.group)),
            GroupMembership.Role.ADMIN,
        )

    def test_another_users_membership_does_not_count(self):
        other = _make_user("gdr-other")
        GroupMembership.objects.create(
            group=self.group, user=other, role=GroupMembership.Role.ADMIN
        )
        self.assertIsNone(group_derived_board_role(self.user, self._board(self.group)))

    def test_highest_ancestor_role_wins(self):
        child = Group.objects.create(name="child", owner=self.owner, parent=self.group)
        GroupMembership.objects.create(
            group=self.group, user=self.user, role=GroupMembership.Role.ADMIN
        )
        GroupMembership.objects.create(
            group=child, user=self.user, role=GroupMembership.Role.MEMBER
        )
        self.assertEqual(
            group_derived_board_role(self.user, self._board(child)),
            GroupMembership.Role.ADMIN,
        )

    def test_parent_role_inherited_when_child_has_none(self):
        child = Group.objects.create(name="child2", owner=self.owner, parent=self.group)
        GroupMembership.objects.create(
            group=self.group, user=self.user, role=GroupMembership.Role.ADMIN
        )
        self.assertEqual(
            group_derived_board_role(self.user, self._board(child)),
            GroupMembership.Role.ADMIN,
        )
