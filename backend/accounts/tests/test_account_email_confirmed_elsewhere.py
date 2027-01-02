"""An address another account has confirmed cannot become an account email."""
from unittest import mock

from allauth.account.models import EmailAddress
from django.core.cache import cache
from django.test import Client, TestCase, override_settings

from accounts import signup_lock
from accounts.models import User
from accounts.tests.email_change_helpers import reauthenticate
from accounts.validators import EMAIL_TAKEN_MESSAGE

PASSWORD = "Str0ng-Passphrase-7319!"
ME = "/api/v1/auth/me/"
PAGE = "/accounts/email/"
CURRENT = "lee@example.com"
WANTED = "shared@example.com"


def _confirm_on_another_account():
    # The holder signs in with a different address, so only the confirmed row
    # ties WANTED to it.
    holder = User.objects.create_user(username="holder", email="holder@example.com", password=PASSWORD)
    EmailAddress.objects.create(user=holder, email=WANTED, verified=True, primary=False)


def _during_the_lock(write):
    """Run ``write`` as the request takes the address lock, after its first checks."""
    original = signup_lock.lock_signup_email

    def lock(*args):
        original(*args)
        write()

    return mock.patch.object(signup_lock, "lock_signup_email", lock)


@override_settings(ACCOUNT_EMAIL_VERIFICATION="optional")
class _Case(TestCase):
    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user(username="lee", email=CURRENT, password=PASSWORD)
        self.client = Client()
        self.client.force_login(self.user)
        reauthenticate(self.client, PASSWORD)

    def assert_unchanged(self):
        self.user.refresh_from_db()
        self.assertEqual(self.user.email, CURRENT)


class SettingsEmailChangeTests(_Case):
    def _patch(self, email=WANTED):
        return self.client.patch(
            ME, {"email": email, "current_password": PASSWORD}, content_type="application/json"
        )

    def assert_taken(self, response):
        self.assertEqual(
            (response.status_code, response.json()), (400, {"email": [EMAIL_TAKEN_MESSAGE]})
        )
        self.assert_unchanged()

    def test_an_address_confirmed_on_another_account_is_refused(self):
        _confirm_on_another_account()
        self.assert_taken(self._patch(WANTED.upper()))

    def test_an_address_confirmed_after_validation_is_refused_under_the_lock(self):
        with _during_the_lock(_confirm_on_another_account):
            self.assert_taken(self._patch())

    def test_an_address_nobody_has_confirmed_is_accepted(self):
        self.assertEqual(self._patch().status_code, 200)


class MakePrimaryTests(_Case):
    def _make_primary(self):
        return self.client.post(PAGE, {"email": WANTED, "action_primary": ""}, follow=True)

    def _waiting_row(self):
        EmailAddress.objects.create(user=self.user, email=WANTED, verified=False, primary=False)

    def assert_taken(self, response):
        self.assertIn(EMAIL_TAKEN_MESSAGE, [str(m) for m in response.context["messages"]])
        self.assert_unchanged()

    def test_a_waiting_row_confirmed_on_another_account_is_refused(self):
        self._waiting_row()
        _confirm_on_another_account()
        self.assert_taken(self._make_primary())

    def test_an_address_confirmed_while_waiting_for_the_lock_is_refused(self):
        self._waiting_row()
        with _during_the_lock(_confirm_on_another_account):
            self.assert_taken(self._make_primary())
