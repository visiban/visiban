"""A write that changes who can reach a group judges the caller under its lock.

Member role change and removal, group invites, subgroup create, a move and an
ownership transfer are written after the group row lock is granted. The caller
is read again at that point (``groups.views.require_group_admin_reread``,
security invariants Rule 35), so a write that waited behind a change to the
caller's own role is answered on the role they have now.

The ordering cases need PostgreSQL. The others run everywhere.
"""

from unittest import mock, skipUnless

from django.contrib.auth.models import AnonymousUser
from django.db import connection
from django.test import TestCase, TransactionTestCase
from rest_framework.exceptions import PermissionDenied
from rest_framework.test import APIClient

from accounts.models import SiteSetting, User
from boards.tests.lock_wait import run_queued_behind
from groups.models import Group, GroupInviteLink, GroupMembership
from groups.moves import SYSTEM, reparent_group
from groups.services import GroupTransferForbidden, transfer_group_ownership
from groups.views import require_group_admin_reread


def _client(user):
    client = APIClient()
    client.force_authenticate(User.objects.get(pk=user.pk))
    return client


class _GroupData:
    def setUp(self):
        super().setUp()
        SiteSetting.get()
        patcher = mock.patch("groups.broadcast.broadcast_group_event")
        patcher.start()
        self.addCleanup(patcher.stop)
        self.owner = User.objects.create_user(username="go_owner", password="pw")
        self.admin = User.objects.create_user(username="go_admin", password="pw")
        self.other = User.objects.create_user(username="go_other", password="pw")
        self.member = User.objects.create_user(username="go_member", password="pw")
        self.group = Group.objects.create(name="Order", owner=self.owner)
        for user, role in (
            (self.owner, "admin"), (self.admin, "admin"), (self.other, "admin"), (self.member, "member"),
        ):
            GroupMembership.objects.create(group=self.group, user=user, role=role)
        self.url = f"/api/v1/groups/{self.group.pk}/"

    def role_of(self, user):
        return (
            GroupMembership.objects.filter(group=self.group, user=user)
            .values_list("role", flat=True).first()
        )

    def set_role(self, actor, user, role):
        return _client(actor).patch(f"{self.url}members/{user.pk}/", {"role": role}, format="json")

    def remove(self, actor, user):
        return _client(actor).delete(f"{self.url}members/{user.pk}/")

    def transfer(self, actor, heir):
        return _client(actor).post(
            f"{self.url}transfer-ownership/",
            {"new_owner_id": heir.pk, "confirmation": self.group.name}, format="json",
        )


@skipUnless(connection.vendor == "postgresql", "row locks are only observable on PostgreSQL")
class QueuedGroupAccessWriteTests(_GroupData, TransactionTestCase):
    def after_demotion(self, write):
        """``write`` queued behind the demotion of ``self.admin``, its caller."""
        first, second = run_queued_behind(
            self, lambda: self.set_role(self.owner, self.admin, "member"), write)
        self.assertEqual(first.status_code, 200, first.data)
        self.assertEqual(second.status_code, 403, getattr(second, "data", None))
        self.assertEqual(list(second.data), ["detail"])
        self.assertEqual(self.role_of(self.admin), "member")

    def test_group_delete_behind_a_change_to_all_content_access(self):
        everywhere = User.objects.create_user(username="go_all", password="pw")
        User.objects.filter(pk=everywhere.pk).update(can_access_all_content=True)

        def withdraw():
            Group.objects.select_for_update().get(pk=self.group.pk)
            return User.objects.filter(pk=everywhere.pk).update(can_access_all_content=False)

        _, second = run_queued_behind(self, withdraw, lambda: _client(everywhere).delete(self.url))
        self.assertEqual(second.status_code, 403, getattr(second, "data", None))
        self.assertTrue(Group.objects.filter(pk=self.group.pk).exists())

    def test_own_role_write_behind_a_demotion(self):
        self.after_demotion(lambda: self.set_role(self.admin, self.admin, "admin"))

    def test_role_change_behind_a_demotion(self):
        self.after_demotion(lambda: self.set_role(self.admin, self.member, "admin"))
        self.assertEqual(self.role_of(self.member), "member")

    def test_removal_behind_a_removal(self):
        first, second = run_queued_behind(
            self, lambda: self.remove(self.owner, self.admin), lambda: self.remove(self.admin, self.member))
        self.assertEqual((first.status_code, second.status_code), (204, 403))
        self.assertEqual(self.role_of(self.member), "member")

    def test_invite_link_create_behind_a_demotion(self):
        self.after_demotion(lambda: _client(self.admin).post(
            f"{self.url}invite-links/", {"name": "x", "role": "member", "expiry_days": 7}, format="json"))
        self.assertFalse(GroupInviteLink.objects.exists())

    def test_invite_send_behind_a_demotion(self):
        with mock.patch("visiban.invite_email.invite_email_enabled", return_value=True):
            self.after_demotion(lambda: _client(self.admin).post(
                f"{self.url}invite-links/send/",
                {"email": "someone@example.com", "role": "member", "expiry_days": 7}, format="json"))
        self.assertFalse(GroupInviteLink.objects.exists())

    def test_invite_revoke_behind_a_demotion(self):
        link, _raw = GroupInviteLink.generate(group=self.group, created_by=self.owner)
        self.after_demotion(lambda: _client(self.admin).delete(f"{self.url}invite-links/{link.pk}/"))
        link.refresh_from_db()
        self.assertTrue(link.is_active)

    def test_subgroup_create_behind_a_demotion(self):
        self.after_demotion(lambda: _client(self.admin).post(
            "/api/v1/groups/", {"name": "Child", "parent": self.group.pk}, format="json"))
        self.assertFalse(Group.objects.filter(parent=self.group).exists())

    def test_transfer_behind_a_transfer(self):
        first, second = run_queued_behind(
            self, lambda: self.transfer(self.owner, self.admin), lambda: self.transfer(self.owner, self.other))
        self.assertEqual(first.status_code, 200, first.data)
        # A changed owner keeps its documented 400.
        self.assertEqual(second.status_code, 400, second.data)
        self.group.refresh_from_db()
        self.assertEqual(self.group.owner_id, self.admin.pk)

    def test_transfer_by_an_account_deactivated_while_waiting(self):
        def deactivate():
            Group.objects.select_for_update().get(pk=self.group.pk)
            return User.objects.filter(pk=self.owner.pk).update(is_active=False)

        _, second = run_queued_behind(self, deactivate, lambda: self.transfer(self.owner, self.admin))
        self.assertEqual(second.status_code, 403, second.data)
        self.group.refresh_from_db()
        self.assertEqual(self.group.owner_id, self.owner.pk)

    def test_queued_writes_by_a_current_admin_still_apply(self):
        first, second = run_queued_behind(
            self,
            lambda: self.set_role(self.owner, self.other, "member"),
            lambda: self.set_role(self.admin, self.member, "admin"),
        )
        self.assertEqual((first.status_code, second.status_code), (200, 200))
        self.assertEqual((self.role_of(self.other), self.role_of(self.member)), ("member", "admin"))


class GroupCallerRereadTests(_GroupData, TestCase):
    def test_returns_the_stored_account(self):
        account = require_group_admin_reread(self.admin, self.group)
        self.assertEqual(account.pk, self.admin.pk)
        self.assertIsNot(account, self.admin)

    def test_absent_or_anonymous_caller_is_refused(self):
        for user in (None, AnonymousUser(), User()):
            with self.subTest(user=type(user).__name__), self.assertRaises(PermissionDenied):
                require_group_admin_reread(user, self.group)

    def test_reads_the_account_row_not_the_instance(self):
        self.member.can_access_all_content = True  # on the instance only
        with self.assertRaises(PermissionDenied):
            require_group_admin_reread(self.member, self.group)
        User.objects.filter(pk=self.admin.pk).update(is_active=False)
        with self.assertRaises(PermissionDenied):
            require_group_admin_reread(self.admin, self.group)

    def test_site_admin_membership_rule_uses_the_current_flag(self):
        """Judged under the locks: the caller stopped being a site admin, or the target became one."""
        from groups import services

        real = services.lock_membership_for_removal_or_demotion
        cases = (
            ("caller", {"before": [self.admin, self.member], "unset": self.admin, "set": None}),
            ("target", {"before": [], "unset": None, "set": self.member}),
        )
        for method in ("patch", "delete"):
            for label, case in cases:
                User.objects.update(is_site_admin=False)
                User.objects.filter(pk__in=[u.pk for u in case["before"]]).update(is_site_admin=True)

                def change_then_lock(*args, **kwargs):
                    if case["unset"]:
                        User.objects.filter(pk=case["unset"].pk).update(is_site_admin=False)
                    if case["set"]:
                        User.objects.filter(pk=case["set"].pk).update(is_site_admin=True)
                    return real(*args, **kwargs)

                client = _client(self.admin)
                with self.subTest(method=method, changed=label), mock.patch.object(
                    services, "lock_membership_for_removal_or_demotion", side_effect=change_then_lock,
                ):
                    response = getattr(client, method)(
                        f"{self.url}members/{self.member.pk}/", {"role": "viewer"}, format="json")
                    self.assertEqual(response.status_code, 403)
                    self.assertEqual(
                        response.data["detail"], "Cannot modify a site admin's group membership.")
                    self.assertEqual(self.role_of(self.member), "member")

    def test_move_reads_the_account_row(self):
        child = Group.objects.create(name="Child", owner=self.admin, parent=self.group)
        User.objects.filter(pk=self.admin.pk).update(is_active=False)
        for actor in (self.admin, User(can_access_all_content=True)):
            with self.subTest(pk=actor.pk), self.assertRaises(PermissionDenied):
                reparent_group(child, None, actor=actor, source="api")
        self.assertTrue(reparent_group(child, None, actor=self.owner, source="api").moved)

    def test_transfer_actor(self):
        """The administrator route needs a current superuser; SYSTEM has no account to read."""
        boss = User.objects.create_superuser(username="go_root", password="pw", email="go@example.com")
        User.objects.filter(pk=boss.pk).update(is_superuser=False)
        for actor in (boss, self.owner, User(is_superuser=True)):
            with self.subTest(pk=actor.pk), self.assertRaises(GroupTransferForbidden):
                transfer_group_ownership(
                    self.group.pk, self.member.pk, require_admin_role=False, actor=actor)
        User.objects.filter(pk=boss.pk).update(is_superuser=True)
        for actor, heir in ((boss, self.member), (SYSTEM, self.other)):
            group = transfer_group_ownership(
                self.group.pk, heir.pk, require_admin_role=False, actor=actor)
            self.assertEqual(group.owner_id, heir.pk)
