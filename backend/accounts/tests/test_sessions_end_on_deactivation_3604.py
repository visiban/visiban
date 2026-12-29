"""Deactivating an account ends its sessions for good (#3604, registry Rule 3).

Each route that can switch an account off is run against a real signed-in
session and an open WebSocket's credential, then the account is reactivated:
the session stays signed out, and the password signs in again.
"""

from django.conf import settings
from django.contrib.auth import get_user_model
from django.contrib.auth.base_user import AbstractBaseUser
from django.core.cache import cache
from django.test import Client, SimpleTestCase, TestCase, override_settings
from django.urls import reverse
from rest_framework.test import APIClient

from accounts.models import User
from accounts.tests.test_admin_access_revocation import _form_data
from accounts.tests.test_admin_user_form_guards import _PLAIN_STATIC
from accounts.tests.ws_helpers import bound_scope, login_session
from accounts.ws_auth import load_live_ws_user

PASSWORD = "correct-horse-battery-staple-1"  # gitleaks:allow -- test-only fixture password, not a credential
ME = "/api/v1/auth/me/"


class _Base(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.admin = User.objects.create_superuser(username="epoch_admin", password=PASSWORD)
        self.api = APIClient()
        self.api.force_authenticate(self.admin)
        self.user = User.objects.create_user(username="epoch_user", password=PASSWORD)
        self.bystander = User.objects.create_user(username="epoch_other", password=PASSWORD)
        self.session = self.signed_in(self.user)
        self.bystander_session = self.signed_in(self.bystander)

    def signed_in(self, user):
        client = APIClient()
        response = client.post(
            "/api/v1/auth/login/", {"username": user.username, "password": PASSWORD}, format="json"
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(client.get(ME).status_code, 200)
        return client

    def socket_scope(self, user):
        """The scope of a socket admitted on a session signed in now."""
        fresh = User.objects.get(pk=user.pk)
        return {"user": fresh, **bound_scope(fresh, login_session(fresh))}

    def reload(self):
        self.user = User.objects.get(pk=self.user.pk)
        return self.user

    # -- routes that write is_active ---------------------------------------

    def patch(self, active):
        response = self.api.patch(
            f"/api/v1/admin/users/{self.user.pk}/", {"is_active": active}, format="json"
        )
        self.assertEqual(response.status_code, 200, response.content)

    def deactivate_endpoint(self, active):
        if active:
            return self.patch(True)
        response = self.api.post(f"/api/v1/admin/users/{self.user.pk}/deactivate/", {}, format="json")
        self.assertEqual(response.status_code, 200, response.content)

    def django_admin_form(self, active):
        client = Client()
        client.force_login(self.admin)
        data = _form_data(self.reload(), is_active="on")
        if not active:
            data.pop("is_active")
        response = client.post(reverse("admin:accounts_user_change", args=[self.user.pk]), data)
        self.assertEqual(response.status_code, 302)

    def model_save(self, active):
        self.reload().is_active = active
        self.user.save()

    def model_save_update_fields(self, active):
        self.reload().is_active = active
        self.user.save(update_fields=["is_active"])

    def queryset_update(self, active):
        User.objects.filter(pk=self.user.pk).update(is_active=active)

    def bulk_update(self, active):
        self.reload().is_active = active
        User.objects.bulk_update([self.user], ["is_active"])

    ROUTES = (
        "patch", "deactivate_endpoint", "django_admin_form", "model_save",
        "model_save_update_fields", "queryset_update", "bulk_update",
    )


@_PLAIN_STATIC
class DeactivateThenReactivateTests(_Base):
    def test_sessions_stay_signed_out_on_every_route(self):
        for route in self.ROUTES:
            with self.subTest(route=route):
                write = getattr(self, route)
                session = self.signed_in(self.user)
                scope = self.socket_scope(self.user)
                self.assertIsNotNone(load_live_ws_user(scope))

                write(False)
                self.assertFalse(self.reload().is_active)
                self.assertIsNone(load_live_ws_user(scope))

                write(True)
                self.assertTrue(self.reload().is_active)
                self.assertIsNone(load_live_ws_user(scope))
                # The request here is the session's first since the deactivation.
                self.assertEqual(session.get(ME).status_code, 401)

                # The password still works, and the new session holds.
                self.assertEqual(self.signed_in(self.user).get(ME).status_code, 200)
                self.assertEqual(self.bystander_session.get(ME).status_code, 200)

    @override_settings(SESSION_ENGINE="django.contrib.sessions.backends.cache")
    def test_cache_sessions_follow_the_same_rule(self):
        session = self.signed_in(self.user)
        self.patch(False)
        self.patch(True)
        self.assertEqual(session.get(ME).status_code, 401)

    def test_an_account_deactivated_before_the_column_existed(self):
        User.objects.filter(pk=self.user.pk).update(is_active=False, session_epoch=None)
        self.patch(True)
        self.assertEqual(self.session.get(ME).status_code, 401)


class OtherWritesKeepSessionsTests(_Base):
    def assertSignedIn(self):
        self.assertEqual(self.session.get(ME).status_code, 200)

    def test_writes_that_do_not_change_is_active(self):
        self.reload().display_name = "New Name"
        self.user.save()
        self.assertSignedIn()
        self.user.save()
        self.assertSignedIn()
        self.user.save(update_fields=["is_active"])
        self.assertSignedIn()
        self.patch(True)
        self.assertSignedIn()
        User.objects.update(is_active=True)
        self.assertSignedIn()
        self.assertIsNone(self.reload().session_epoch)

    def test_an_instance_loaded_earlier_does_not_restore_the_old_epoch(self):
        early = User.objects.get(pk=self.user.pk)
        self.patch(False)
        self.patch(True)
        early.display_name = "Saved Late"
        early.save()
        self.assertIsNotNone(self.reload().session_epoch)
        self.assertEqual(self.session.get(ME).status_code, 401)

    def test_a_bulk_write_leaves_accounts_already_in_that_state_alone(self):
        already_active = self.bystander
        self.patch(False)
        User.objects.filter(pk__in=[self.user.pk, already_active.pk]).update(is_active=True)
        self.assertEqual(self.bystander_session.get(ME).status_code, 200)
        self.assertEqual(self.session.get(ME).status_code, 401)

    def test_the_saved_instance_reads_the_stored_epoch(self):
        self.reload().is_active = False
        self.user.save(update_fields=["is_active"])
        self.assertEqual(self.user.session_epoch, User.objects.get(pk=self.user.pk).session_epoch)
        self.assertIsInstance(self.user.session_epoch, str)

    def test_a_password_change_still_ends_sessions(self):
        self.patch(False)
        self.patch(True)
        session = self.signed_in(self.user)
        self.reload().set_password(PASSWORD + "x")
        self.user.save()
        self.assertEqual(session.get(ME).status_code, 401)

    def test_an_instance_loaded_without_is_active_does_not_write_it(self):
        partial = User.objects.only("display_name").get(pk=self.user.pk)
        self.patch(False)
        partial.display_name = "Partly Loaded"
        partial.save()
        self.assertFalse(self.reload().is_active)
        self.assertEqual(self.user.display_name, "Partly Loaded")

    def test_saving_an_account_adds_no_query(self):
        self.reload()
        with self.assertNumQueries(3):  # two pre_save reads (accounts/signals.py) and the UPDATE
            self.user.save()

    def test_the_epoch_is_not_served(self):
        self.patch(False)
        self.patch(True)
        epoch = self.reload().session_epoch
        listed = self.api.get("/api/v1/admin/users/")
        own = self.signed_in(self.user).get(ME)
        for response in (listed, own):
            self.assertNotIn(epoch, response.content.decode())
            self.assertNotIn("session_epoch", response.content.decode())


class SessionHashTests(SimpleTestCase):
    def test_without_an_epoch_the_hash_is_djangos_own(self):
        """An upgrade signs nobody out."""
        user = get_user_model()(password="stored-hash")
        self.assertEqual(user.get_session_auth_hash(), AbstractBaseUser._get_session_auth_hash(user))

    def test_the_epoch_changes_the_hash(self):
        plain = User(password="stored-hash").get_session_auth_hash()
        one = User(password="stored-hash", session_epoch="a").get_session_auth_hash()
        two = User(password="stored-hash", session_epoch="b").get_session_auth_hash()
        self.assertEqual(len({plain, one, two}), 3)

    def test_the_epoch_counts_under_a_fallback_key(self):
        before = User(password="stored-hash", session_epoch="a")
        old_hash = before.get_session_auth_hash()
        old_key = settings.SECRET_KEY
        with override_settings(SECRET_KEY="another-test-key", SECRET_KEY_FALLBACKS=[old_key]):
            self.assertIn(old_hash, list(before.get_session_auth_fallback_hash()))
            after = User(password="stored-hash", session_epoch="b")
            self.assertNotIn(old_hash, list(after.get_session_auth_fallback_hash()))
