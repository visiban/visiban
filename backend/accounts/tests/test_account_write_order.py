"""An account change judges the administrator who asked for it under its lock.

Every ``PATCH /api/v1/admin/users/{id}/``, raising changes included, the site
and board invite routes and the Django admin user form read the acting account
again once their row lock is granted (security invariants Rule 35). A change
that waited behind one to the caller's own account is answered on the account as
it is now.

The ordering cases need PostgreSQL. The others run everywhere.
"""

import uuid
from types import SimpleNamespace
from unittest import mock, skipUnless

from django.contrib import admin
from django.contrib.auth.models import AnonymousUser, Permission
from django.contrib.auth.models import Group as AuthGroup
from django.core.exceptions import PermissionDenied
from django.db import connection
from django.test import TestCase, TransactionTestCase
from rest_framework.test import APIClient

from accounts.admin_views import actor_standing_refusal
from accounts.models import InviteLink, SiteEmailSetting, SiteSetting, User
from boards.models import Board, BoardInviteLink, BoardMembership
from boards.tests.lock_wait import run_queued_behind
from visiban.admin_actor import admin_actor_may, require_current_admin_actor

USERS = "/api/v1/admin/users/"
INVITES = "/api/v1/admin/invite-links/"
SETTINGS = "/api/v1/admin/settings/"


def _client(user):
    client = APIClient()
    client.force_authenticate(User.objects.get(pk=user.pk))
    return client


def _patch(actor, target, **body):
    return _client(actor).patch(f"{USERS}{target.pk}/", body, format="json")


class _Accounts:
    def setUp(self):
        super().setUp()
        SiteSetting.get()
        self.root = User.objects.create_superuser(
            username="ao_root", password="pw", email="ao_root@example.com")
        self.a = User.objects.create_user(username="ao_a", password="pw", is_site_admin=True)
        self.plain = User.objects.create_user(username="ao_plain", password="pw")


@skipUnless(connection.vendor == "postgresql", "row locks are only observable on PostgreSQL")
class QueuedAccountWriteTests(_Accounts, TransactionTestCase):
    def assert_refused_behind(self, first, second):
        one, two = run_queued_behind(self, first, second)
        self.assertEqual(one.status_code, 200, one.data)
        self.assertEqual(two.status_code, 403, two.data)
        self.assertEqual(list(two.data), ["detail"])
        self.a.refresh_from_db()

    def test_own_activation_write_behind_a_deactivation(self):
        for label, first in (
            ("patch", lambda: _patch(self.root, self.a, is_active=False)),
            ("endpoint", lambda: _client(self.root).post(f"{USERS}{self.a.pk}/deactivate/", {}, format="json")),
        ):
            with self.subTest(label):
                User.objects.filter(pk=self.a.pk).update(is_active=True)
                self.assert_refused_behind(first, lambda: _patch(self.a, self.a, is_active=True))
                self.assertFalse(self.a.is_active)

    def test_own_role_write_behind_a_demotion(self):
        self.assert_refused_behind(
            lambda: _patch(self.root, self.a, is_site_admin=False),
            lambda: _patch(self.a, self.a, is_site_admin=True),
        )
        self.assertFalse(self.a.is_site_admin)

    def test_promotion_by_an_account_demoted_while_waiting(self):
        def demote():
            User.objects.select_for_update(no_key=True).get(pk=self.plain.pk)
            return _patch(self.root, self.a, is_site_admin=False)

        self.assert_refused_behind(demote, lambda: _patch(self.a, self.plain, is_site_admin=True))
        self.plain.refresh_from_db()
        self.assertFalse(self.plain.is_site_admin)

    def test_site_invite_create_by_an_account_demoted_while_waiting(self):
        def demote():
            SiteSetting.objects.select_for_update().get(pk=1)
            return _patch(self.root, self.a, is_site_admin=False)

        self.assert_refused_behind(demote, lambda: _client(self.a).post(INVITES, {}, format="json"))
        self.assertFalse(InviteLink.objects.exists())

    def test_user_form_save_by_an_account_deactivated_while_waiting(self):
        """The form's lock covers the acting account, so its save waits for a change to it."""
        staff = User.objects.create_user(username="ao_staff", password="pw", is_staff=True)
        staff.user_permissions.set(Permission.objects.filter(codename="change_user"))
        User.objects.filter(pk=self.plain.pk).update(is_active=False)
        request = SimpleNamespace(user=User.objects.get(pk=staff.pk))

        def save():
            obj = User.objects.get(pk=self.plain.pk)
            obj.is_active = True
            try:
                admin.site._registry[User].save_model(request, obj, None, True)
            except PermissionDenied:
                return "refused"
            return "saved"

        first, second = run_queued_behind(self, lambda: _patch(self.root, staff, is_active=False), save)
        self.assertEqual((first.status_code, second), (200, "refused"))
        self.plain.refresh_from_db()
        self.assertFalse(self.plain.is_active)

    def test_queued_write_by_a_current_administrator_still_applies(self):
        first, second = run_queued_behind(
            self,
            lambda: _patch(self.root, self.plain, must_change_password=True),
            lambda: _patch(self.a, self.plain, is_site_admin=True),
        )
        self.assertEqual((first.status_code, second.status_code), (200, 200))
        self.plain.refresh_from_db()
        self.assertEqual((self.plain.is_site_admin, self.plain.must_change_password), (True, True))


class ActingAccountRereadTests(_Accounts, TestCase):
    def setUp(self):
        super().setUp()
        self.board = Board.objects.create(name="B", owner=self.plain)
        BoardMembership.objects.create(board=self.board, user=self.plain, role="admin")

    def test_every_route_reads_the_stored_account(self):
        """Each route is called with an account whose stored row stopped being a site admin."""
        site_link, _ = InviteLink.generate(created_by=self.root)
        board_link, _ = BoardInviteLink.generate(
            board=self.board, created_by=self.plain, name="x", role="member", single_use=False,
            expires_at=None, delivery=BoardInviteLink.Delivery.LINK,
        )
        stale = User.objects.get(pk=self.a.pk)
        User.objects.filter(pk=self.a.pk).update(is_site_admin=False)
        client = APIClient()
        client.force_authenticate(stale)
        password = f"Pw-{uuid.uuid4()}"
        plain = f"{USERS}{self.plain.pk}/"
        routes = (
            ("patch", plain, {"is_active": True}),
            ("patch", plain, {"is_site_admin": True}),
            ("patch", plain, {"must_change_password": True}),
            ("patch", plain, {"can_access_all_content": False}),
            ("post", f"{plain}deactivate/", {}),
            ("post", USERS, {"username": "ao_new", "email": "ao_new@example.com", "password": password}),
            ("post", INVITES, {}),
            ("post", f"{INVITES}send/", {"email": "ao_x@example.com", "expires_in_days": 7}),
            ("delete", f"{INVITES}{site_link.pk}/", None),
            ("delete", f"/api/v1/admin/board-invite-links/{board_link.pk}/", None),
            ("patch", SETTINGS, {"registration_mode": "closed"}),
            ("patch", "/api/v1/admin/email-settings/", {"host": "smtp.example.com"}),
            ("post", f"{plain}clear-lockout/", {}),
        )
        with mock.patch("visiban.invite_email.invite_email_enabled", return_value=True):
            for method, url, body in routes:
                with self.subTest(method=method, url=url, body=list(body or ())):
                    response = getattr(client, method)(url, body, format="json")
                    self.assertEqual(response.status_code, 403, getattr(response, "data", None))
                    self.assertEqual(list(response.data), ["detail"])
        self.plain.refresh_from_db()
        self.assertEqual(
            (self.plain.is_active, self.plain.is_site_admin, self.plain.must_change_password),
            (True, False, False),
        )
        self.assertFalse(User.objects.filter(username="ao_new").exists())
        self.assertEqual(InviteLink.objects.filter(revoked_at__isnull=True).count(), 1)
        self.assertTrue(BoardInviteLink.objects.filter(pk=board_link.pk, revoked_at__isnull=True).exists())
        self.assertNotEqual(SiteSetting.objects.get(pk=1).registration_mode, "closed")
        self.assertFalse(SiteEmailSetting.objects.filter(host="smtp.example.com").exists())

    def test_settings_form_save_reads_the_stored_account(self):
        stale = User.objects.get(pk=self.root.pk)
        User.objects.filter(pk=self.root.pk).update(is_staff=False)
        obj = SiteSetting.objects.get(pk=1)
        obj.registration_mode = "closed"
        with self.assertRaises(PermissionDenied):
            admin.site._registry[SiteSetting].save_model(SimpleNamespace(user=stale), obj, None, True)
        self.assertNotEqual(SiteSetting.objects.get(pk=1).registration_mode, "closed")

    def test_superuser_rules_use_the_stored_flag(self):
        other = User.objects.create_superuser(username="ao_su", password="pw", email="ao_su@example.com")
        stale = User.objects.get(pk=self.root.pk)
        # Still a site admin, no longer a superuser.
        User.objects.filter(pk=self.root.pk).update(is_superuser=False)
        client = APIClient()
        client.force_authenticate(stale)
        for response in (
            client.patch(f"{USERS}{other.pk}/", {"must_change_password": True}, format="json"),
            client.patch(f"{USERS}{self.plain.pk}/", {"can_access_all_content": True}, format="json"),
            client.post(f"{USERS}{other.pk}/deactivate/", {}, format="json"),
        ):
            self.assertEqual(response.status_code, 400, response.data)
        other.refresh_from_db()
        self.plain.refresh_from_db()
        self.assertEqual(
            (other.is_active, other.must_change_password, self.plain.can_access_all_content),
            (True, False, False),
        )

    def test_absent_actor_is_refused(self):
        for actor in (None, AnonymousUser(), User(is_site_admin=True)):
            with self.subTest(actor=type(actor).__name__):
                self.assertEqual(actor_standing_refusal(actor).status, 403)
                self.assertFalse(admin_actor_may(actor if isinstance(actor, User) else None, User, "change"))
                with self.assertRaises(PermissionDenied):
                    require_current_admin_actor(SimpleNamespace(user=actor), User, "change")

    def test_user_form_add_reads_the_stored_account(self):
        stale = User.objects.get(pk=self.root.pk)
        User.objects.filter(pk=self.root.pk).update(is_staff=False)
        new = User(username="ao_added")
        new.set_password("pw")
        with self.assertRaises(PermissionDenied):
            admin.site._registry[User].save_model(SimpleNamespace(user=stale), new, None, False)
        self.assertFalse(User.objects.filter(username="ao_added").exists())

    def test_user_delete_reads_the_stored_staff_flag(self):
        stale = User.objects.get(pk=self.root.pk)
        User.objects.filter(pk=self.root.pk).update(is_staff=False)
        target = User.objects.create_user(username="ao_target", password="pw")
        with self.assertRaises(PermissionDenied):
            admin.site._registry[User].delete_model(SimpleNamespace(user=stale), target)
        self.assertTrue(User.objects.filter(username="ao_target").exists())

    def test_permission_group_save_needs_a_current_superuser(self):
        stale = User.objects.get(pk=self.root.pk)
        group = AuthGroup.objects.create(name="ao_group")
        form_admin = admin.site._registry[AuthGroup]
        User.objects.filter(pk=self.root.pk).update(is_superuser=False)
        # Staff with the model permissions, which this superuser-only page does not accept.
        stale.user_permissions.set(Permission.objects.filter(content_type__model="group"))
        for obj, change in ((group, True), (AuthGroup(name="ao_other"), False)):
            with self.subTest(change=change), self.assertRaises(PermissionDenied):
                form_admin.save_model(SimpleNamespace(user=stale), obj, None, change)
        self.assertEqual(AuthGroup.objects.count(), 1)
        User.objects.filter(pk=self.root.pk).update(is_superuser=True)
        form_admin.save_model(SimpleNamespace(user=stale), AuthGroup(name="ao_other"), None, False)
        self.assertEqual(AuthGroup.objects.count(), 2)
