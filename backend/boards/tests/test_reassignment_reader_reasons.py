"""Needs reassignment reasons as each reader may see them.

``AccessSnapshot.reason()`` is the full rule; it depends on account state
(deactivation, instance-wide access). Site admins read all of it, board admins
only deactivation. ``reason_for_reader()`` gives every other reader, and an
absent or unknown reader role, the reason the board's member list already implies.
"""

from django.test import TestCase
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import Board, BoardMembership, Card, Column, Swimlane
from boards.permissions import GROUP_ANCESTOR_SELECT_RELATED, SITE_ADMIN
from boards.services.reassignment import (
    ACCOUNT_STATE_READER_ROLES,
    ALL_READERS_UNREDACTED,
    REASON_NO_ACCESS,
    REASON_VIEW_ONLY,
    AccessSnapshot,
    cards_needing_reassignment,
)
from boards.views.reassignment import administered_boards, reader_roles_for
from groups.models import Group, GroupMembership

R = BoardMembership.Role
G = GroupMembership.Role

FULL_RULE_READERS = (R.ADMIN, SITE_ADMIN)
LISTED_ROLE_READERS = (R.MEMBER, R.COLLABORATOR, R.VIEWER, None, "", "not-a-role")

# Where a board admin's reason differs from a site admin's: an account with
# all-content access is judged by the board's member list, like any other.
BY_LIST = {"all_content_no_role": REASON_NO_ACCESS, "all_content_viewer": REASON_VIEW_ONLY}

# assignee case -> (reason for site admins, and board admins but for BY_LIST; reason for everyone else)
EXPECTED = {
    "owner": (None, None),
    "member": (None, None),
    "group_member": (None, None),
    "viewer": (REASON_VIEW_ONLY, REASON_VIEW_ONLY),
    "group_viewer": (REASON_VIEW_ONLY, REASON_VIEW_ONLY),
    "no_role": (REASON_NO_ACCESS, REASON_NO_ACCESS),
    "deactivated_member": (REASON_NO_ACCESS, None),
    "deactivated_viewer": (REASON_NO_ACCESS, REASON_VIEW_ONLY),
    "deactivated_no_role": (REASON_NO_ACCESS, REASON_NO_ACCESS),
    "all_content_no_role": (None, REASON_NO_ACCESS),
    "all_content_viewer": (None, REASON_VIEW_ONLY),
    "all_content_member": (None, None),
    "deactivated_all_content_no_role": (REASON_NO_ACCESS, REASON_NO_ACCESS),
}


def _user(name, **extra):
    return User.objects.create_user(username=name, password="pass", **extra)


class _Fixture(TestCase):
    def setUp(self):
        self.owner = _user("owner")
        self.group = Group.objects.create(name="Team", owner=self.owner)
        self.board = Board.objects.create(name="Board", owner=self.owner, group=self.group)
        BoardMembership.objects.create(board=self.board, user=self.owner, role=R.ADMIN)
        self.column = Column.objects.create(board=self.board, name="Todo", position=0)
        self.lane = Swimlane.objects.create(board=self.board, name="Lane", position=0)
        self.people = {"owner": self.owner}
        explicit = {
            "member": R.MEMBER,
            "viewer": R.VIEWER,
            "deactivated_member": R.MEMBER,
            "deactivated_viewer": R.VIEWER,
            "all_content_viewer": R.VIEWER,
            "all_content_member": R.MEMBER,
        }
        for name in EXPECTED:
            if name == "owner":
                continue
            user = _user(
                name,
                is_active=not name.startswith("deactivated"),
                can_access_all_content="all_content" in name,
            )
            self.people[name] = user
            if name in explicit:
                BoardMembership.objects.create(board=self.board, user=user, role=explicit[name])
        GroupMembership.objects.create(group=self.group, user=self.people["group_member"], role=G.MEMBER)
        GroupMembership.objects.create(group=self.group, user=self.people["group_viewer"], role=G.VIEWER)

    def snapshot(self):
        boards = list(
            Board.objects.filter(pk=self.board.pk).select_related(GROUP_ANCESTOR_SELECT_RELATED)
        )
        return AccessSnapshot(boards, user_ids={u.pk for u in self.people.values()})


class ReaderRoleMatrixTests(_Fixture):
    def test_entitled_reader_roles_are_board_admin_and_site_admin(self):
        self.assertEqual(ACCOUNT_STATE_READER_ROLES, frozenset({R.ADMIN, SITE_ADMIN}))

    def test_reason_matrix(self):
        snap = self.snapshot()
        for name, (full, listed) in EXPECTED.items():
            uid = self.people[name].pk
            self.assertEqual(snap.reason(self.board.pk, uid), full, name)
            for reader in FULL_RULE_READERS:
                with self.subTest(assignee=name, reader=reader):
                    want = BY_LIST.get(name, full) if reader == R.ADMIN else full
                    self.assertEqual(snap.reason_for_reader(self.board.pk, uid, reader), want)
            for reader in LISTED_ROLE_READERS:
                with self.subTest(assignee=name, reader=reader):
                    self.assertEqual(snap.reason_for_reader(self.board.pk, uid, reader), listed)

    def test_absent_assignee_or_board_is_no_access_for_every_reader(self):
        snap = self.snapshot()
        for reader in FULL_RULE_READERS + LISTED_ROLE_READERS:
            with self.subTest(reader=reader):
                self.assertEqual(snap.reason_for_reader(self.board.pk, None, reader), REASON_NO_ACCESS)
                self.assertEqual(
                    snap.reason_for_reader(self.board.pk + 999, self.people["member"].pk, reader),
                    REASON_NO_ACCESS,
                )

    def test_account_state_never_changes_the_reason_for_other_readers(self):
        before = self.snapshot()
        User.objects.filter(pk__in=[u.pk for u in self.people.values()]).update(
            is_active=False, can_access_all_content=True,
        )
        after = self.snapshot()
        for name, user in self.people.items():
            for reader in LISTED_ROLE_READERS:
                with self.subTest(assignee=name, reader=reader):
                    self.assertEqual(
                        before.reason_for_reader(self.board.pk, user.pk, reader),
                        after.reason_for_reader(self.board.pk, user.pk, reader),
                    )


class FlaggedCardsForReaderTests(_Fixture):
    def setUp(self):
        super().setUp()
        for i, (name, user) in enumerate(self.people.items()):
            Card.objects.create(
                board=self.board, column=self.column, swimlane=self.lane, title=name,
                created_by=self.owner, assignee=user, position=i,
            )

    def flagged(self, **kwargs):
        boards = list(
            Board.objects.filter(pk=self.board.pk).select_related(GROUP_ANCESTOR_SELECT_RELATED)
        )
        rows = cards_needing_reassignment(boards, **kwargs)
        titles = dict(Card.objects.values_list("pk", "title"))
        return {titles[f.card_id]: f.reason for f in rows}

    def expected(self, column):
        return {name: pair[column] for name, pair in EXPECTED.items() if pair[column] is not None}

    def test_omitting_reader_roles_is_refused(self):
        boards = list(Board.objects.filter(pk=self.board.pk))
        with self.assertRaises(TypeError):
            cards_needing_reassignment(boards)

    def test_explicit_marker_applies_the_full_rule(self):
        self.assertEqual(self.flagged(reader_roles=ALL_READERS_UNREDACTED), self.expected(0))

    def test_admin_readers(self):
        for role in FULL_RULE_READERS:
            with self.subTest(role=role):
                want = {**self.expected(0), **(BY_LIST if role == R.ADMIN else {})}
                self.assertEqual(self.flagged(reader_roles={self.board.pk: role}), want)

    def test_other_readers_get_the_listed_role_reason(self):
        for role in (R.MEMBER, R.VIEWER):
            with self.subTest(role=role):
                self.assertEqual(self.flagged(reader_roles={self.board.pk: role}), self.expected(1))

    def test_absent_reader_role_fails_closed(self):
        for reader_roles in ({}, None, {self.board.pk: None}):
            with self.subTest(reader_roles=reader_roles):
                self.assertEqual(self.flagged(reader_roles=reader_roles), self.expected(1))


class BoardCueEndpointTests(_Fixture):
    """The in-board cue keeps serving board admins the full rule."""

    def setUp(self):
        super().setUp()
        self.card = Card.objects.create(
            board=self.board, column=self.column, swimlane=self.lane, title="t",
            created_by=self.owner, assignee=self.people["deactivated_member"], position=0,
        )
        self.client = APIClient()

    def get(self, user):
        self.client.force_authenticate(user)
        return self.client.get(f"/api/v1/boards/{self.board.pk}/needs-reassignment/")

    def test_board_admin_sees_the_full_rule(self):
        resp = self.get(self.owner)
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(resp.json()["cards"], [{"card_id": self.card.pk, "reason": REASON_NO_ACCESS}])

    def test_site_admin_reader_sees_the_full_rule(self):
        reader = _user("reader", can_access_all_content=True)
        resp = self.get(reader)
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(resp.json()["cards"], [{"card_id": self.card.pk, "reason": REASON_NO_ACCESS}])

    def test_member_is_refused_without_reasons(self):
        resp = self.get(self.people["member"])
        self.assertEqual(resp.status_code, 403)
        self.assertNotIn("reason", resp.content.decode())


class ReaderRolesForTests(_Fixture):
    def test_administered_boards_carry_the_callers_role(self):
        self.assertEqual(reader_roles_for(administered_boards(self.owner)), {self.board.pk: R.ADMIN})
        reader = _user("reader", can_access_all_content=True)
        self.assertEqual(reader_roles_for(administered_boards(reader)), {self.board.pk: SITE_ADMIN})

    def test_board_without_a_reader_role_maps_to_none(self):
        # A board that did not come through administered_boards (#1075).
        board = Board.objects.get(pk=self.board.pk)
        self.assertEqual(reader_roles_for([board]), {self.board.pk: None})
