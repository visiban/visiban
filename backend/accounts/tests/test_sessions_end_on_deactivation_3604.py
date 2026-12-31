"""Deactivating an account ends its sessions for good (#3604, registry Rule 3).

Each route that can switch an account off is run against a real signed-in
session and an open WebSocket's credential, then the account is reactivated:
the session stays signed out, and the password signs in again.
"""

from django.core.cache import cache
from django.db import transaction
from django.test import Client, TestCase, override_settings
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

    ROUTES = (
        "patch", "deactivate_endpoint", "django_admin_form", "model_save",
        "model_save_update_fields",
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

    def test_an_account_switched_off_without_a_save_loses_them_on_reactivation(self):
        """A ``QuerySet.update``, or a deactivation made by an earlier release."""
        self.queryset_update(False)
        self.patch(True)
        self.assertEqual(self.session.get(ME).status_code, 401)
        self.assertEqual(self.bystander_session.get(ME).status_code, 200)

    @override_settings(SESSION_ENGINE="django.contrib.sessions.backends.cached_db")
    def test_the_cached_copy_goes_too(self):
        session = self.signed_in(self.user)
        with self.captureOnCommitCallbacks(execute=True):
            self.patch(False)
        self.patch(True)
        self.assertEqual(session.get(ME).status_code, 401)

    @override_settings(SESSION_ENGINE="django.contrib.sessions.backends.cache")
    def test_an_engine_without_rows_is_logged_and_the_deactivation_stands(self):
        with self.assertLogs("accounts.credentials", level="WARNING") as logs:
            self.patch(False)
        self.assertFalse(self.reload().is_active)
        self.assertNotIn(self.user.username, "\n".join(logs.output))

    def test_a_rolled_back_deactivation_keeps_the_sessions(self):
        with self.assertRaises(RuntimeError), transaction.atomic():
            self.model_save(False)
            raise RuntimeError
        self.assertEqual(self.session.get(ME).status_code, 200)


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

    def test_an_instance_loaded_earlier_does_not_bring_a_session_back(self):
        early = User.objects.get(pk=self.user.pk)
        self.patch(False)
        early.display_name = "Saved Late"
        early.save()
        self.assertEqual(self.session.get(ME).status_code, 401)

    def test_a_save_that_does_not_write_is_active_ends_nothing(self):
        User.objects.filter(pk=self.user.pk).update(is_active=False)
        early = self.reload()
        User.objects.filter(pk=self.user.pk).update(is_active=True)
        early.save(update_fields=["is_superuser"])
        self.assertSignedIn()

    def test_a_stale_superuser_flag_is_not_judged_by_an_is_active_save(self):
        early = User.objects.get(pk=self.user.pk)
        User.objects.filter(pk=self.user.pk).update(
            is_superuser=True, is_site_admin=True, can_access_all_content=True
        )
        early.is_active = False
        early.save(update_fields=["is_active"])
        self.assertTrue(self.reload().is_site_admin)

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
