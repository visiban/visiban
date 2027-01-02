"""Confirming a secondary address never changes the account email (#3446)."""
import os
from unittest.mock import patch

from allauth.account.adapter import get_adapter
from allauth.account.models import EmailAddress, EmailConfirmationHMAC
from django.contrib.messages.storage import default_storage
from django.contrib.sessions.backends.db import SessionStore
from django.core import checks
from django.core.cache import cache
from django.core.management import call_command
from django.test import RequestFactory, TestCase, override_settings
from rest_framework.test import APIClient

from accounts.checks import check_login_by_code_off
from accounts.models import User
from accounts.tests.email_change_helpers import PasswordConfirmingAPIClient, reauthenticate

PASSWORD = "Fixture pass, not real 1!"
ACCOUNT = "owner@example.com"
SECOND = "second@example.com"


def _rows(user):
    return set(
        EmailAddress.objects.filter(user=user).values_list("email", "primary", "verified")
    )


def _confirm(address):
    return APIClient().post(
        "/api/v1/auth/registration/verify-email/",
        {"key": EmailConfirmationHMAC(address).key},
        format="json",
    )


class ConfirmSecondaryAddressTests(TestCase):
    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user(username="ann_3446", email=ACCOUNT, password=PASSWORD)

    def _add(self, email=SECOND, **kwargs):
        return EmailAddress.objects.create(user=self.user, email=email, **kwargs)

    def _confirm_ok(self, address):
        response = _confirm(address)
        self.assertEqual(response.status_code, 200, response.content)
        self.user.refresh_from_db()

    def test_account_email_is_kept(self):
        self._confirm_ok(self._add())
        self.assertEqual(self.user.email, ACCOUNT)
        # The account email's own row is primary and still unconfirmed.
        self.assertEqual(_rows(self.user), {(ACCOUNT, True, False), (SECOND, False, True)})

    def test_account_email_stays_primary(self):
        self._add(ACCOUNT)
        self._confirm_ok(self._add())
        self.assertEqual(self.user.email, ACCOUNT)
        self.assertEqual(_rows(self.user), {(ACCOUNT, True, False), (SECOND, False, True)})

    def test_account_with_a_confirmed_non_primary_row(self):
        self._add(ACCOUNT, verified=True)
        self._confirm_ok(self._add())
        self.assertEqual(self.user.email, ACCOUNT)
        self.assertEqual(_rows(self.user), {(ACCOUNT, True, True), (SECOND, False, True)})

    def test_account_email_in_mixed_case(self):
        User.objects.filter(pk=self.user.pk).update(email="Owner@Example.com")
        self._add(ACCOUNT)
        self._confirm_ok(self._add())
        self.assertEqual(self.user.email, "Owner@Example.com")
        self.assertEqual(_rows(self.user), {(ACCOUNT, True, False), (SECOND, False, True)})

    def test_account_email_confirmed_by_another_account(self):
        other = User.objects.create_user(username="bob_3446", password=PASSWORD)
        EmailAddress.objects.create(user=other, email=ACCOUNT, primary=True, verified=True)
        self._confirm_ok(self._add())
        self.assertEqual(self.user.email, ACCOUNT)
        self.assertEqual(_rows(self.user), {(ACCOUNT, True, False), (SECOND, False, True)})
        self.assertEqual(_rows(other), {(ACCOUNT, True, True)})

    def test_confirming_the_account_email_itself(self):
        self._confirm_ok(self._add(ACCOUNT))
        self.assertEqual(self.user.email, ACCOUNT)
        self.assertEqual(_rows(self.user), {(ACCOUNT, True, True)})

    def test_blank_account_email_takes_the_first_confirmed_address(self):
        User.objects.filter(pk=self.user.pk).update(email="")
        self._confirm_ok(self._add())
        self.assertEqual(self.user.email, SECOND)
        self.assertEqual(_rows(self.user), {(SECOND, True, True)})

    def test_existing_primary_row_is_left_alone(self):
        self._add(ACCOUNT, primary=True, verified=True)
        self._confirm_ok(self._add())
        self.assertEqual(self.user.email, ACCOUNT)
        self.assertEqual(_rows(self.user), {(ACCOUNT, True, True), (SECOND, False, True)})

    def test_failed_confirmation_writes_nothing(self):
        other = User.objects.create_user(username="bob_3446", password=PASSWORD)
        EmailAddress.objects.create(user=other, email=SECOND, primary=True, verified=True)
        # Through the adapter itself: the REST view refuses before reaching it.
        address = self._add()
        request = RequestFactory().post("/")
        request.session = SessionStore()
        request._messages = default_storage(request)
        self.assertFalse(get_adapter(request).confirm_email(request, address))
        self.user.refresh_from_db()
        self.assertEqual(self.user.email, ACCOUNT)
        self.assertEqual(_rows(self.user), {(SECOND, False, False)})

    def test_address_without_an_account_is_refused(self):
        """Absent input (#1075): no account, nothing to confirm."""
        request = RequestFactory().post("/")
        address = EmailAddress(user=None, email=SECOND)
        self.assertFalse(get_adapter(request).confirm_email(request, address))
        self.assertFalse(address.verified)
        self.assertFalse(EmailAddress.objects.exists())

    def test_address_added_on_the_manage_email_page(self):
        # Adding an address needs a confirmed account email.
        EmailAddress.objects.create(user=self.user, email=ACCOUNT, verified=True)
        self.client.force_login(self.user)
        reauthenticate(self.client, PASSWORD)
        self.client.post("/accounts/email/", {"action_add": "", "email": SECOND})
        self._confirm_ok(EmailAddress.objects.get(user=self.user, email=SECOND))
        self.assertEqual(self.user.email, ACCOUNT)
        self.assertEqual(_rows(self.user), {(ACCOUNT, True, True), (SECOND, False, True)})


class EveryAccountTests(TestCase):
    """One rule for every account."""

    def _assert_kept(self, user, email):
        address = EmailAddress.objects.create(user=user, email=SECOND)
        self.assertEqual(_confirm(address).status_code, 200)
        user.refresh_from_db()
        self.assertEqual(user.email, email)
        self.assertEqual(
            EmailAddress.objects.get(user=user, primary=True).email, email.lower()
        )

    def test_createsuperuser(self):
        with patch.dict(os.environ, {"DJANGO_SUPERUSER_PASSWORD": PASSWORD}):
            call_command(
                "createsuperuser", username="root_3446", email=ACCOUNT, interactive=False,
                verbosity=0,
            )
        self._assert_kept(User.objects.get(username="root_3446"), ACCOUNT)

    def test_admin_api(self):
        admin = User.objects.create_superuser("root_3446", "root@example.com", PASSWORD)
        client = APIClient()
        client.force_login(admin)
        response = client.post(
            "/api/v1/admin/users/",
            {"username": "carol_3446", "email": ACCOUNT, "password": PASSWORD},
            format="json",
        )
        self.assertEqual(response.status_code, 201, response.content)
        self._assert_kept(User.objects.get(username="carol_3446"), ACCOUNT)


@override_settings(ACCOUNT_EMAIL_VERIFICATION="mandatory")
class RequestedChangeTests(TestCase):
    """A change the user asked for still replaces the account email once confirmed."""

    def test_requested_change_takes_effect(self):
        cache.clear()
        user = User.objects.create_user(username="ann_3446", email=ACCOUNT, password=PASSWORD)
        client = PasswordConfirmingAPIClient(password=PASSWORD)
        client.force_login(user)
        response = client.patch("/api/v1/auth/me/", {"email": SECOND}, format="json")
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(_confirm(EmailAddress.objects.get(user=user)).status_code, 200)
        user.refresh_from_db()
        self.assertEqual(user.email, SECOND)
        self.assertIsNone(user.pending_email_address_id)
        self.assertEqual(_rows(user), {(SECOND, True, True)})

    def test_added_address_does_not_confirm_the_account_email(self):
        cache.clear()
        user = User.objects.create_user(username="ann_3446", email=ACCOUNT, password=PASSWORD)
        address = EmailAddress.objects.create(user=user, email=SECOND)
        self.assertEqual(_confirm(address).status_code, 200)
        user.refresh_from_db()
        self.assertEqual(user.email, ACCOUNT)
        self.assertEqual(_rows(user), {(ACCOUNT, True, False), (SECOND, False, True)})


class LoginByCodeCheckTests(TestCase):
    def test_off_by_default(self):
        self.assertEqual(check_login_by_code_off(None), [])

    @override_settings(ACCOUNT_LOGIN_BY_CODE_ENABLED=True)
    def test_warns_when_on(self):
        self.assertEqual([w.id for w in check_login_by_code_off(None)], ["accounts.W004"])

    def test_is_registered(self):
        self.assertIn(check_login_by_code_off, checks.registry.registry.get_checks())
