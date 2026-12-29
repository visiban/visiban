"""Setting a password withdraws address changes that were never confirmed (#3345).

One test per route that sets a password, plus the rule for which rows stay.
"""
import io
from unittest.mock import patch

from allauth.account.forms import default_token_generator
from allauth.account.models import EmailAddress, EmailConfirmationHMAC
from allauth.account.utils import user_pk_to_url_str
from django.core.cache import cache
from django.core.management import call_command
from django.http import Http404
from django.test import TestCase, override_settings
from django.urls import reverse
from rest_framework.test import APIClient

from accounts import credentials
from accounts.models import User

PASSWORD = "Str0ng-pass-3345"  # gitleaks:allow -- test-only password for throwaway test users
NEW_PASSWORD = "An0ther-pass-3345"  # gitleaks:allow -- test-only password for throwaway test users
CURRENT = "kim@example.com"
PENDING = "pending@example.com"
VERIFY_EMAIL_URL = "/api/v1/auth/registration/verify-email/"


@override_settings(ACCOUNT_EMAIL_VERIFICATION="mandatory")
class PasswordWithdrawsUnconfirmedAddressesTests(TestCase):
    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user(username="kim_3345", email=CURRENT, password=PASSWORD)
        EmailAddress.objects.create(user=self.user, email=CURRENT, primary=True, verified=True)
        EmailAddress.objects.create(
            user=self.user, email="confirmed@example.com", primary=False, verified=True
        )
        EmailAddress.objects.create(
            user=self.user, email="added@example.com", primary=False, verified=False
        )
        self.pending = EmailAddress.objects.create(
            user=self.user, email=PENDING, primary=False, verified=False
        )
        User.objects.filter(pk=self.user.pk).update(pending_email_address=self.pending)
        self.user.refresh_from_db()
        self.key = EmailConfirmationHMAC(self.pending).key

    def assert_withdrawn(self):
        self.user.refresh_from_db()
        self.assertIsNone(self.user.pending_email_address_id)
        self.assertEqual(
            set(EmailAddress.objects.filter(user=self.user).values_list("email", flat=True)),
            {CURRENT, "confirmed@example.com"},
        )
        response = APIClient().post(VERIFY_EMAIL_URL, {"key": self.key}, format="json")
        self.assertEqual(response.status_code, 404)
        self.user.refresh_from_db()
        self.assertEqual(self.user.email, CURRENT)

    def _session(self):
        client = APIClient()
        client.force_login(self.user)
        return client

    def test_change_password_endpoint(self):
        response = self._session().post(
            "/api/v1/auth/change-password/",
            {"current_password": PASSWORD, "new_password": NEW_PASSWORD},
            format="json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assert_withdrawn()

    def test_dj_rest_auth_password_change(self):
        response = self._session().post(
            "/api/v1/auth/password/change/",
            {
                "old_password": PASSWORD,
                "new_password1": NEW_PASSWORD,
                "new_password2": NEW_PASSWORD,
            },
            format="json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assert_withdrawn()

    def test_password_reset_confirm(self):
        response = APIClient().post(
            "/api/v1/auth/password/reset/confirm/",
            {
                "uid": user_pk_to_url_str(self.user),
                "token": default_token_generator.make_token(self.user),
                "new_password1": NEW_PASSWORD,
                "new_password2": NEW_PASSWORD,
            },
            format="json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assert_withdrawn()

    def test_operator_changepassword_command(self):
        with patch("getpass.getpass", return_value=NEW_PASSWORD):
            call_command("changepassword", "kim_3345", stdout=io.StringIO())
        self.user.refresh_from_db()
        self.assertTrue(self.user.check_password(NEW_PASSWORD))
        self.assert_withdrawn()

    def test_django_admin_sets_password(self):
        admin = User.objects.create_superuser("root_3345", "root@example.com", PASSWORD)
        self.client.force_login(admin)
        response = self.client.post(
            reverse("admin:auth_user_password_change", args=[self.user.pk]),
            {"password1": NEW_PASSWORD, "password2": NEW_PASSWORD, "usable_password": "true"},
        )
        self.assertEqual(response.status_code, 302)
        self.assert_withdrawn()

    def test_unverified_row_for_the_account_email_stays(self):
        """On optional/none installs the account's own row is often unverified and secondary."""
        EmailAddress.objects.filter(user=self.user).delete()
        EmailAddress.objects.create(
            user=self.user, email=CURRENT, primary=False, verified=False
        )
        User.objects.filter(pk=self.user.pk).update(email="Kim@Example.com")
        credentials.finalize_password_change(self.user)
        self.assertEqual(
            list(EmailAddress.objects.filter(user=self.user).values_list("email", flat=True)),
            [CURRENT],
        )

    def test_account_without_an_email_keeps_only_confirmed_addresses(self):
        User.objects.filter(pk=self.user.pk).update(email="")
        credentials.finalize_password_change(self.user)
        self.assertEqual(
            set(EmailAddress.objects.filter(user=self.user).values_list("email", flat=True)),
            {CURRENT, "confirmed@example.com"},
        )

    def test_out_of_date_unconfirmed_primary_is_removed(self):
        User.objects.filter(pk=self.user.pk).update(email="moved@example.com")
        EmailAddress.objects.filter(user=self.user, primary=True).update(verified=False)
        credentials.finalize_password_change(self.user)
        self.assertEqual(
            list(EmailAddress.objects.filter(user=self.user).values_list("email", flat=True)),
            ["confirmed@example.com"],
        )

    def test_confirmation_overlapping_a_password_change_does_not_restore_the_address(self):
        """The row is withdrawn after the confirmation loaded it, before it is saved."""

        def withdraw_first(*emails):
            credentials.finalize_password_change(self.user)

        with patch("accounts.signup_lock.lock_signup_email", withdraw_first):
            response = APIClient().post(VERIFY_EMAIL_URL, {"key": self.key}, format="json")
        self.assertEqual(response.status_code, 404)
        self.assert_withdrawn()

    def test_saving_a_withdrawn_address_does_not_restore_it(self):
        """The admin's verify action saves a row it loaded earlier."""
        loaded = EmailAddress.objects.get(pk=self.pending.pk)
        credentials.finalize_password_change(self.user)
        loaded.verified = True
        with self.assertRaises(Http404):
            loaded.save()
        self.assert_withdrawn()

    def test_another_account_is_untouched(self):
        other = User.objects.create_user(username="lee_3345", email="lee@example.com")
        EmailAddress.objects.create(
            user=other, email="lee2@example.com", primary=False, verified=False
        )
        credentials.finalize_password_change(self.user)
        self.assertTrue(EmailAddress.objects.filter(user=other).exists())
