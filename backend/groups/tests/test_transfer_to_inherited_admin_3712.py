"""Transferring a subgroup to an admin of a parent group (#3712).

Nothing else gives such a person a direct admin membership: no invite grants
admin, and a lower direct role is refused below the inherited one (Rule 25). So
the transfer itself creates it, or raises a lower direct row, in the same
transaction. The inherited role is judged under locks; the concurrent tests are
PostgreSQL only, since SQLite has no row locks.
"""

from unittest import skipUnless
from unittest.mock import patch

from django.db import connection
from django.test import TestCase
from rest_framework.test import APIClient

import groups.moves as moves
import groups.services as services
from accounts.models import SiteSetting, User
from groups.models import Group, GroupHistoryEntry, GroupMembership
from groups.services import GroupTransferError, transfer_group_ownership
from groups.tests.test_group_invite_vs_group_delete import _GroupDeleteRaceBase

Role = GroupMembership.Role
NOT_A_MEMBER = "New owner must already be a group member."
NOT_AN_ADMIN = "New owner must be an admin of this group."
INACTIVE = "New owner must be an active user."


def _client(user):
    client = APIClient()
    client.force_authenticate(User.objects.get(pk=user.pk))
    return client


def _setup_tree(test):
    """Root > Mid > Child. ``owner`` owns all three; ``heir`` is an admin of Root only."""
    test.owner = User.objects.create_user(username="owner3712", password="p")
    test.heir = User.objects.create_user(username="heir3712", password="p")
    test.root = Group.objects.create(name="Root", owner=test.owner)
    test.mid = Group.objects.create(name="Mid", owner=test.owner, parent=test.root)
    test.child = Group.objects.create(name="Child", owner=test.owner, parent=test.mid)
    for group in (test.root, test.mid, test.child):
        GroupMembership.objects.create(group=group, user=test.owner, role=Role.ADMIN)
    GroupMembership.objects.create(group=test.root, user=test.heir, role=Role.ADMIN)


def _post_transfer(test, user, *, caller=None):
    return _client(caller or test.owner).post(
        f"/api/v1/groups/{test.child.pk}/transfer-ownership/",
        {"new_owner_id": user.pk, "confirmation": "Child"}, format="json",
    )


def _roles(group, user):
    return list(GroupMembership.objects.filter(group=group, user=user).values_list("role", flat=True))


class _Tree(TestCase):
    def setUp(self):
        _setup_tree(self)

    def _user(self, name, **parents):
        """A user holding ``role`` on each named group, e.g. ``root="member"``."""
        user = User.objects.create_user(username=name, password="p")
        for group, role in parents.items():
            GroupMembership.objects.create(group=getattr(self, group), user=user, role=role)
        return user

    def _assert_refused(self, response, detail):
        self.assertEqual(response.status_code, 400, response.content[:300])
        self.assertEqual(response.json(), {"detail": detail})
        self.child.refresh_from_db()
        self.assertEqual(self.child.owner_id, self.owner.pk)


class TransferToInheritedAdminTests(_Tree):
    def test_inherited_admin_becomes_owner_with_a_direct_admin_row(self):
        response = _post_transfer(self, self.heir)
        self.assertEqual(response.status_code, 200, response.content[:300])
        self.assertEqual(response.json()["owner"]["id"], self.heir.pk)
        self.child.refresh_from_db()
        self.assertEqual(self.child.owner_id, self.heir.pk)
        self.assertEqual(_roles(self.child, self.heir), [Role.ADMIN])
        self.assertEqual(_roles(self.child, self.owner), [Role.ADMIN])
        # Only this group gains a row; the parent role stays as it was.
        self.assertEqual(_roles(self.mid, self.heir), [])
        self.assertEqual(_roles(self.root, self.heir), [Role.ADMIN])
        # The direct row is what the owner-only actions check (Rule 18).
        back = _post_transfer(self, self.owner, caller=self.heir)
        self.assertEqual(back.status_code, 200, back.content[:300])

    def test_lower_direct_row_is_raised_and_recorded(self):
        row = GroupMembership.objects.create(group=self.child, user=self.heir, role=Role.VIEWER)
        response = _post_transfer(self, self.heir)
        self.assertEqual(response.status_code, 200, response.content[:300])
        row.refresh_from_db()
        self.assertEqual(row.role, Role.ADMIN)
        entry = GroupHistoryEntry.objects.get(group=self.child, event="group.role_changed")
        self.assertEqual(
            (entry.subject_user_id, entry.from_role, entry.to_role, entry.actor_id),
            (self.heir.pk, Role.VIEWER, Role.ADMIN, self.owner.pk),
        )

    def test_inactive_inherited_admin_is_refused(self):
        User.objects.filter(pk=self.heir.pk).update(is_active=False)
        self._assert_refused(_post_transfer(self, self.heir), INACTIVE)
        self.assertEqual(_roles(self.child, self.heir), [])

    def test_refusals_say_no_more_than_before_about_people_who_are_not_admins(self):
        outsider = self._user("outsider")
        inherited_member = self._user("inherited_member", root=Role.MEMBER)
        for user in (outsider, inherited_member):
            for active in (True, False):
                User.objects.filter(pk=user.pk).update(is_active=active)
                with self.subTest(user=user.username, active=active):
                    self._assert_refused(_post_transfer(self, user), NOT_A_MEMBER)
                    self.assertEqual(_roles(self.child, user), [])

    def test_lower_direct_row_under_a_lower_inherited_role_is_refused(self):
        user = self._user("both_lower", root=Role.MEMBER, child=Role.VIEWER)
        self._assert_refused(_post_transfer(self, user), NOT_AN_ADMIN)
        self.assertEqual(_roles(self.child, user), [Role.VIEWER])

    def test_admin_of_a_descendant_or_unrelated_group_is_refused(self):
        leaf = Group.objects.create(name="Leaf", owner=self.owner, parent=self.child)
        other = Group.objects.create(name="Other", owner=self.owner)
        for group in (leaf, other):
            user = User.objects.create_user(username=f"admin_of_{group.name}", password="p")
            GroupMembership.objects.create(group=group, user=user, role=Role.ADMIN)
            with self.subTest(group=group.name):
                self._assert_refused(_post_transfer(self, user), NOT_A_MEMBER)

    def test_only_the_owner_can_transfer(self):
        response = _post_transfer(self, self.heir, caller=self.heir)
        self.assertEqual(response.status_code, 403)
        self.assertEqual(_roles(self.child, self.heir), [])

    def test_unresolved_inherited_role_denies(self):
        """The absent-input branch (#1075): no chain to read the role from, so no transfer."""
        with patch.object(services, "ancestor_chain_ids", return_value=[]):
            self._assert_refused(_post_transfer(self, self.heir), NOT_A_MEMBER)
        # A chain with a hole (the middle group was not locked) stops at the hole.
        with patch.object(services, "ancestor_chain_ids", return_value=[self.root.pk]):
            self._assert_refused(_post_transfer(self, self.heir), NOT_A_MEMBER)
        with self.assertRaisesMessage(GroupTransferError, NOT_A_MEMBER):
            transfer_group_ownership(self.child.pk, None, require_active=True, actor=self.owner)

    def test_absent_actor_is_refused(self):
        with self.assertRaises(ValueError):
            transfer_group_ownership(self.child.pk, self.heir.pk, require_active=True, actor=None)
        self.assertEqual(_roles(self.child, self.heir), [])

    def test_site_admin_row_is_raised_like_any_other(self):
        """The refusal to change a site admin's row does not cover a transfer to them."""
        User.objects.filter(pk=self.heir.pk).update(is_site_admin=True)
        GroupMembership.objects.create(group=self.child, user=self.heir, role=Role.VIEWER)
        self.assertEqual(_post_transfer(self, self.heir).status_code, 200)
        self.assertEqual(_roles(self.child, self.heir), [Role.ADMIN])

    def test_administrator_route_still_needs_a_direct_row(self):
        with self.assertRaisesMessage(GroupTransferError, NOT_A_MEMBER):
            transfer_group_ownership(
                self.child.pk, self.heir.pk, require_admin_role=False, require_active=True, actor=self.owner,
            )


class TransferFramesTests(_Tree):
    def _frames(self, user):
        with patch("groups.broadcast.broadcast_group_event") as send:
            with self.captureOnCommitCallbacks(execute=False) as callbacks:
                self.assertEqual(_post_transfer(self, user).status_code, 200)
            send.assert_not_called()
            for callback in callbacks:
                callback()
        return [(c.args[0], c.args[1], c.args[2], c.kwargs.get("actor_id")) for c in send.call_args_list]

    def test_created_row_is_announced_like_a_join(self):
        frames = self._frames(self.heir)
        added = [f for f in frames if f[1] == "member.added"]
        self.assertEqual(len(added), 1)
        group_id, _event, data, actor_id = added[0]
        row = GroupMembership.objects.get(group=self.child, user=self.heir)
        self.assertEqual((group_id, actor_id), (self.child.pk, self.owner.pk))
        self.assertEqual(
            (data["id"], data["user"]["id"], data["role"], data["is_inherited"], data["inherited_role"]),
            (row.pk, self.heir.pk, Role.ADMIN, False, Role.ADMIN),
        )
        self.assertNotIn("is_active", data)
        self.assertNotIn("inherited_role_group", data)
        self.assertIn((self.child.pk, "group.updated"), [f[:2] for f in frames])

    def test_raised_row_is_announced_like_a_role_change(self):
        GroupMembership.objects.create(group=self.child, user=self.heir, role=Role.MEMBER)
        frames = [f for f in self._frames(self.heir) if f[0] == self.child.pk and f[1].startswith("member.")]
        self.assertEqual([(f[1], f[2]["role"]) for f in frames], [("member.updated", Role.ADMIN)])

    def test_direct_admin_gets_no_member_frame_on_the_group(self):
        GroupMembership.objects.create(group=self.child, user=self.heir, role=Role.ADMIN)
        frames = self._frames(self.heir)
        self.assertEqual([f[1] for f in frames if f[0] == self.child.pk and f[1].startswith("member.")], [])


class OwnerMemberRowsTests(_Tree):
    """What the owner's New owner list reads from the members list."""

    def _rows(self, path, reader=None):
        data = _client(reader or self.owner).get(f"/api/v1/groups/{self.child.pk}/{path}/").json()
        return {r["user"]["id"]: r for r in (data["results"] if path == "members/paged" else data)}

    def test_owner_sees_account_state_of_inherited_admins_and_the_source_of_an_inherited_role(self):
        User.objects.filter(pk=self.heir.pk).update(is_active=False)
        raised = self._user("raised", root=Role.ADMIN, mid=Role.MEMBER, child=Role.VIEWER)
        plain = self._user("plain", child=Role.MEMBER)
        inherited_member = self._user("inherited_member", root=Role.MEMBER)
        for path in ("members", "members/paged"):
            with self.subTest(path=path):
                rows = self._rows(path)
                self.assertIs(rows[self.heir.pk]["is_active"], False)
                self.assertNotIn("inherited_role_group", rows[self.heir.pk])
                self.assertEqual(
                    rows[raised.pk]["inherited_role_group"], {"id": self.root.pk, "name": "Root"},
                )
                self.assertNotIn("inherited_role_group", rows[plain.pk])
                # Not someone who can receive ownership, so nothing about the account.
                self.assertNotIn("is_active", rows[inherited_member.pk])

    def test_row_built_without_the_owner_flag_has_neither_key(self):
        from groups.views import _group_member_row

        row = _group_member_row(
            GroupMembership.objects.get(group=self.child, user=self.owner), source=None,
            include_site_admin=False, include_all_content=False,
            inherited_role=Role.ADMIN, inherited_role_group=(self.root.pk, "Root"),
        )
        self.assertNotIn("is_active", row)
        self.assertNotIn("inherited_role_group", row)

    def test_other_readers_get_neither_key(self):
        for path in ("members", "members/paged"):
            with self.subTest(path=path):
                for row in self._rows(path, reader=self.heir).values():
                    self.assertNotIn("is_active", row)
                    self.assertNotIn("inherited_role_group", row)


@skipUnless(connection.vendor == "postgresql", "row locks are only observable on PostgreSQL")
class TransferVsInheritedRoleLossTests(_GroupDeleteRaceBase):
    """The inherited role cannot end between the check and the write."""

    # Each holder pauses inside its transaction, with its locks taken.
    REMOVAL_HOLD = (services, "lock_membership_for_removal_or_demotion", False)
    MOVE_HOLD = (moves, "run_move_guards", False)
    TRANSFER_HOLD = (services, "_send_direct_member_frame_after_commit", False)

    def setUp(self):
        # Not super().setUp(): only the base's _race / _thread harness is used.
        # The row exists before the threads start, so no request creates it mid-race.
        SiteSetting.get()
        patcher = patch("groups.broadcast.broadcast_group_event")
        patcher.start()
        self.addCleanup(patcher.stop)
        _setup_tree(self)

    def _transfer(self):
        return _post_transfer(self, self.heir)

    def _remove_from_root(self):
        return _client(self.owner).delete(f"/api/v1/groups/{self.root.pk}/members/{self.heir.pk}/")

    def _demote_on_root(self):
        return _client(self.owner).patch(
            f"/api/v1/groups/{self.root.pk}/members/{self.heir.pk}/", {"role": "member"}, format="json",
        )

    def _move_mid_to_top_level(self):
        mid = Group.objects.get(pk=self.mid.pk)
        return moves.reparent_group(mid, None, actor=moves.SYSTEM, source="system")

    def _assert_transfer_refused(self, response):
        self.assertEqual(response.status_code, 400, response.content[:300])
        self.assertEqual(response.json(), {"detail": NOT_A_MEMBER})
        self.assertEqual(Group.objects.get(pk=self.child.pk).owner_id, self.owner.pk)
        self.assertEqual(_roles(self.child, self.heir), [])

    def test_transfer_behind_a_removal_from_the_parent_is_refused(self):
        removed, transferred = self._race(self.REMOVAL_HOLD, self._remove_from_root, self._transfer)
        self.assertEqual(removed.status_code, 204, removed.content[:300])
        self._assert_transfer_refused(transferred)

    def test_transfer_behind_a_demotion_on_the_parent_is_refused(self):
        demoted, transferred = self._race(self.REMOVAL_HOLD, self._demote_on_root, self._transfer)
        self.assertEqual(demoted.status_code, 200, demoted.content[:300])
        self._assert_transfer_refused(transferred)

    def test_transfer_behind_a_move_of_an_ancestor_is_refused(self):
        moved, transferred = self._race(self.MOVE_HOLD, self._move_mid_to_top_level, self._transfer)
        self.assertTrue(moved.moved)
        self._assert_transfer_refused(transferred)

    def test_removal_and_move_behind_a_transfer_wait_and_leave_the_owner_a_direct_admin(self):
        for label, second in (("removal", self._remove_from_root), ("move", self._move_mid_to_top_level)):
            with self.subTest(label):
                Group.objects.filter(pk=self.child.pk).update(owner=self.owner)
                GroupMembership.objects.filter(group=self.child, user=self.heir).delete()
                GroupMembership.objects.get_or_create(
                    group=self.root, user=self.heir, defaults={"role": Role.ADMIN},
                )
                transferred, _other = self._race(self.TRANSFER_HOLD, self._transfer, second)
                self.assertEqual(transferred.status_code, 200, transferred.content[:300])
                self.assertEqual(Group.objects.get(pk=self.child.pk).owner_id, self.heir.pk)
                self.assertEqual(_roles(self.child, self.heir), [Role.ADMIN])
