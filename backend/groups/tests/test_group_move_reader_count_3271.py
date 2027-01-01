"""The group move's card counts follow the reader's role on each board (#3271).

In this tree the full rule counts one card (``plat``'s). A board admin's count
is two: the assignee with instance-wide access leaves the member list with the
move. The member-list view counts three: it also counts the deactivated one.
"""
from unittest import mock

from django.core.cache import cache
from django.test import TestCase

from accounts.models import User
from boards.models import BoardMembership
from boards.tests.test_reassignment_3033 import _board, _card
from groups import access_diff
from groups.access_diff import compute_access_diff
from groups.models import Group, GroupHistoryEntry, GroupInviteLink, GroupMembership
from groups.serializers import _PARENT_CHAIN_RELATED
from groups.tests.test_group_move_ui_3031 import _Tree, _client

FULL = 1
BOARD_ADMIN = 2
LISTED = 3


class ReaderCountTests(_Tree, TestCase):
    def setUp(self):
        cache.clear()
        self.build()
        self.inactive = User.objects.create_user(username="gone", password="pw", is_active=False)
        self.wide = User.objects.create_user(username="wide", password="pw", can_access_all_content=True)
        for user in (self.inactive, self.wide):
            GroupMembership.objects.create(group=self.platform, user=user, role=GroupMembership.Role.MEMBER)
            _card(self.board, user.username, assignee=user)
        # Group admin whose board row stores an unknown role, so no role on the board.
        self.gadmin = User.objects.create_user(username="gadmin", password="pw")
        GroupMembership.objects.create(group=self.root, user=self.gadmin, role=GroupMembership.Role.ADMIN)
        self.row = BoardMembership.objects.create(
            board=self.board, user=self.gadmin, role="bogus",
        )

    def count(self, user):
        response = self.preview(self.backend.pk, user=user)
        self.assertEqual(response.status_code, 200, response.content)
        return response.json()["cards_assigned_to_losers"]

    def diff(self, **kwargs):
        load = Group.objects.select_related(*_PARENT_CHAIN_RELATED).get
        return compute_access_diff(load(pk=self.team.pk), load(pk=self.backend.pk), **kwargs)

    def test_reader_without_a_board_role_gets_the_member_list_count(self):
        self.assertEqual(self.count(self.gadmin), LISTED)

    def test_a_lower_board_row_does_not_change_a_group_admins_count(self):
        self.row.role = BoardMembership.Role.MEMBER
        self.row.save(update_fields=["role"])
        self.assertEqual(self.count(self.gadmin), BOARD_ADMIN)

    def test_board_owner_and_board_admin_get_the_board_admin_count(self):
        self.assertEqual(self.count(self.mover), BOARD_ADMIN)
        self.row.role = BoardMembership.Role.ADMIN
        self.row.save(update_fields=["role"])
        self.assertEqual(self.count(self.gadmin), BOARD_ADMIN)

    def test_site_admin_gets_the_full_count(self):
        self.gadmin.can_access_all_content = True
        self.gadmin.save(update_fields=["can_access_all_content"])
        self.assertEqual(self.count(self.gadmin), FULL)

    def test_standing_is_judged_per_board(self):
        other = _board("Second board", self.mover, group=self.team)
        BoardMembership.objects.create(board=other, user=self.gadmin, role=BoardMembership.Role.ADMIN)
        for user in (self.plat, self.inactive, self.wide):
            _card(other, f"other {user.username}", assignee=user)
        self.assertEqual(self.count(self.gadmin), LISTED + BOARD_ADMIN)

    def test_without_a_reader_the_full_rule_is_not_used(self):
        diff = self.diff()
        self.assertEqual(diff.reader_card_count, LISTED)
        self.assertEqual(diff.listed_card_count, LISTED)
        # The set the move writes is unchanged.
        self.assertEqual(diff.unassign_card_count, FULL)
        self.assertEqual(diff.unassign_card_ids, (self.plat_card.pk,))

    def test_over_cap_refusal_reports_the_actors_count(self):
        with mock.patch.object(access_diff, "UNASSIGN_MAX_CARDS", 0):
            for user, expected in ((self.gadmin, LISTED), (self.mover, BOARD_ADMIN)):
                response = self.move(self.backend.pk, user=user, card_assignment="unassign")
                self.assertEqual(response.status_code, 400, response.content)
                self.assertEqual(response.json()["count"], expected)

    def test_stored_keep_flag_count_uses_the_member_list_for_any_actor(self):
        response = self.move(self.backend.pk, user=self.mover, card_assignment="keep_flag")
        self.assertEqual(response.status_code, 200, response.content)
        entry = GroupHistoryEntry.objects.get(pk=response.json()["history_entry_id"])
        self.assertEqual(entry.cards_affected, LISTED)

    def test_unassign_takes_the_cards_the_preview_counted(self):
        expected = self.count(self.mover)
        response = self.move(self.backend.pk, user=self.mover, card_assignment="unassign")
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual((expected, response.json()["cards_unassigned"]), (BOARD_ADMIN, BOARD_ADMIN))
        # Deactivated before the move too, so the move is not why that card needs someone.
        self.assertTrue(self.board.cards.filter(assignee=self.inactive).exists())
        self.assertFalse(self.board.cards.filter(assignee__in=(self.plat, self.wide)).exists())

    def test_unassign_by_a_site_admin_keeps_an_assignee_with_full_access(self):
        self.gadmin.can_access_all_content = True
        self.gadmin.save(update_fields=["can_access_all_content"])
        expected = self.count(self.gadmin)
        response = self.move(self.backend.pk, user=self.gadmin, card_assignment="unassign")
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual((expected, response.json()["cards_unassigned"]), (FULL, FULL))
        self.assertEqual(self.board.cards.filter(assignee__in=(self.inactive, self.wide)).count(), 2)

    def undo(self, *, leaving):
        """Move with "Unassign now", then undo it; return who is assigned again. *leaving* quit Platform between."""
        moved = self.move(self.backend.pk, user=self.mover, card_assignment="unassign")
        self.assertEqual((moved.status_code, moved.json()["cards_unassigned"]), (200, BOARD_ADMIN))
        GroupMembership.objects.filter(group=self.platform, user__in=leaving).delete()
        undone = _client(self.mover).post(
            f"/api/v1/groups/{self.team.pk}/history/{moved.json()['history_entry_id']}/undo/",
        )
        self.assertEqual(undone.status_code, 201, undone.content)
        cards = self.board.cards.filter(assignee__in=(self.plat, self.wide))
        return set(cards.values_list("assignee__username", flat=True))

    def test_undo_gives_the_cards_back(self):
        self.assertEqual(self.undo(leaving=()), {"plat", "wide"})

    def test_undo_gives_back_only_cards_the_actor_may_assign(self):
        self.assertEqual(self.undo(leaving=(self.plat, self.wide)), set())


class ReaderPeopleTests(_Tree, TestCase):
    """Who the move affects, for a reader who is not a site admin, goes by the roles the member list shows."""

    def setUp(self):
        cache.clear()
        self.build()
        self.site_admin = User.objects.create_user(username="sadmin", password="pw", is_site_admin=True)
        GroupMembership.objects.create(group=self.root, user=self.site_admin, role=GroupMembership.Role.ADMIN)
        # Same rows, different accounts: lost, gained, role changed and unchanged, two people each.
        self.pairs = {}
        for name, before, after, direct in (
            ("lost", "admin", None, None), ("gained", None, "member", None),
            ("role_changed", "member", "viewer", None), ("unchanged", None, None, "viewer"),
        ):
            pair = []
            for kind in ("wide", "twin"):
                user = User.objects.create_user(
                    username=f"{kind}_{name}", password="pw", can_access_all_content=kind == "wide",
                )
                for group, role in ((self.platform, before), (self.backend, after), (self.team, direct)):
                    if role:
                        GroupMembership.objects.create(group=group, user=user, role=role)
                pair.append(user)
            self.pairs[name] = pair

    def people(self, reader, change):
        response = _client(reader).get(
            f"/api/v1/groups/{self.team.pk}/move-preview/people/", {"parent": self.backend.pk, "change": change},
        )
        self.assertEqual(response.status_code, 200, response.content)
        return {row["id"] for row in response.json()["results"]}

    def test_a_group_admin_sees_both_people_of_a_pair(self):
        access = self.preview(self.backend.pk).json()["access"]
        for change, (wide, twin) in self.pairs.items():
            with self.subTest(change=change):
                people = self.people(self.mover, change)
                self.assertLessEqual({wide.pk, twin.pk}, people)
                self.assertEqual(access[change], len(people))

    def test_a_site_admin_sees_who_the_move_really_affects(self):
        access = self.preview(self.backend.pk, user=self.site_admin).json()["access"]
        for change, (wide, twin) in self.pairs.items():
            with self.subTest(change=change):
                people = self.people(self.site_admin, change)
                self.assertIn(twin.pk, people)
                self.assertNotIn(wide.pk, people)
                self.assertEqual(access[change], len(people))

    def test_the_link_count_follows_the_same_view(self):
        for user in self.pairs["lost"]:
            GroupInviteLink.objects.create(
                group=self.team, created_by=user, token_hash=f"hash-{user.username}", prefix="p",
            )
        counts = {
            reader.username: self.preview(self.backend.pk, user=reader).json()["links_revoked"]["invite"]
            for reader in (self.mover, self.site_admin)
        }
        self.assertEqual(counts, {"mover": 2, "sadmin": 1})

    def test_the_stored_history_counts_go_by_the_member_list_for_any_actor(self):
        expected = self.preview(self.backend.pk).json()["access"]
        for actor in (self.mover, self.site_admin):
            with self.subTest(actor=actor.username):
                response = self.move(self.backend.pk, user=actor, card_assignment="keep_flag")
                self.assertEqual(response.status_code, 200, response.content)
                entry = GroupHistoryEntry.objects.get(pk=response.json()["history_entry_id"])
                self.assertEqual(
                    (entry.access_lost, entry.access_gained, entry.access_changed),
                    (expected["lost"], expected["gained"], expected["role_changed"]),
                )
                Group.objects.filter(pk=self.team.pk).update(parent=self.platform)
