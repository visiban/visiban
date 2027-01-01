"""A password set on an account nobody confirmed or used drops its provider links (#3601).

The rule is ``accounts.credentials.disconnect_providers_of_unused_account``.
A confirmed account keeps its providers (``test_reset_provider_notice``). A
reset link sent to an unconfirmed account email removes them too, used account
or not (``test_reset_unconfirmed_account_email``); an operator or administrator
password does not.
"""

from io import StringIO
from unittest.mock import patch

from allauth.account.forms import default_token_generator
from allauth.account.models import EmailAddress
from allauth.account.signals import password_reset
from allauth.account.utils import user_pk_to_url_str
from allauth.socialaccount.models import SocialAccount
from django.core import mail
from django.core.cache import cache
from django.core.management import call_command
from django.db import transaction
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from accounts import credentials
from accounts.models import User
from accounts.tests.test_password_reset import _redeem_via_allauth_html_page

RESET_CONFIRM_URL = "/api/v1/auth/password/reset/confirm/"
PASSWORD = "pass12345678"  # gitleaks:allow -- test-only fixture password
NEW_PASSWORD = "NewPassword9876"  # gitleaks:allow -- test-only fixture password


@override_settings(ACCOUNT_EMAIL_VERIFICATION="mandatory")
class UnusedAccountProviderTests(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)

    def _account(self, *, verified=False, last_login=None):
        user = User.objects.create_user(username="owner", email="owner@one.example", password=PASSWORD)
        User.objects.filter(pk=user.pk).update(last_login=last_login)
        user.refresh_from_db()
        EmailAddress.objects.create(user=user, email=user.email, verified=verified, primary=True)
        SocialAccount.objects.create(user=user, provider="github", uid="uid-7319.58")
        return user

    def _reset_rest(self, user):
        response = APIClient().post(RESET_CONFIRM_URL, {
            "uid": user_pk_to_url_str(user),
            "token": default_token_generator.make_token(user),
            "new_password1": NEW_PASSWORD, "new_password2": NEW_PASSWORD,
        })
        self.assertEqual(response.status_code, 200, response.content)

    def _reset_html(self, user):
        with override_settings(ROOT_URLCONF="accounts.tests.allauth_reset_urls"):
            response = _redeem_via_allauth_html_page(
                user_pk_to_url_str(user), default_token_generator.make_token(user), NEW_PASSWORD
            )
        self.assertEqual(response.status_code, 302)

    def _reset_signal(self, user):
        password_reset.send(sender=User, request=None, user=user)

    def _changepassword(self, user):
        with patch("getpass.getpass", return_value=NEW_PASSWORD):
            call_command("changepassword", user.username, stdout=StringIO(), stderr=StringIO())

    def _administrator(self, user):
        user.set_password(NEW_PASSWORD)
        user.save(update_fields=["password"])
        credentials.require_password_change_after_admin_set(user)

    def _links_after(self, route, **account):
        """``(links left, messages sent)`` once *route* set a password on a new account."""
        with transaction.atomic():
            user = self._account(**account)
            mail.outbox = []
            with self.captureOnCommitCallbacks(execute=True):
                route(user)
            left = user.socialaccount_set.count()
            transaction.set_rollback(True)
        return left, len(mail.outbox)

    def _reset_routes(self):
        return (self._reset_rest, self._reset_html, self._reset_signal)

    def _other_routes(self):
        return (self._changepassword, self._administrator)

    def assert_every_route(self, expected, **account):
        self.assert_routes(self._reset_routes() + self._other_routes(), expected, **account)

    def assert_routes(self, routes, expected, **account):
        for route in routes:
            with self.subTest(route=route.__name__):
                self.assertEqual(self._links_after(route, **account), expected)

    def test_an_unused_unconfirmed_account_loses_its_links_and_gets_no_provider_notice(self):
        self.assert_every_route((0, 0))

    def test_a_confirmed_account_keeps_its_links(self):
        self.assert_every_route((1, 1), verified=True)

    def test_an_account_that_signed_in_before_keeps_its_links_unless_reset_by_link(self):
        self.assert_routes(self._other_routes(), (1, 1), last_login=timezone.now())
        # One message: it names the disconnected provider to the account email.
        self.assert_routes(self._reset_routes(), (0, 1), last_login=timezone.now())

    def test_links_are_kept_when_verification_is_not_mandatory_unless_reset_by_link(self):
        for mode in ("optional", "none"):
            with override_settings(ACCOUNT_EMAIL_VERIFICATION=mode):
                self.assert_routes(self._other_routes(), (1, 1))
                self.assert_routes(self._reset_routes(), (0, 1))

    def test_a_sign_in_after_the_user_was_loaded_counts(self):
        user = self._account()
        User.objects.filter(pk=user.pk).update(last_login=timezone.now())
        credentials.revoke_credentials_after_operator_reset(user)
        self.assertEqual(user.socialaccount_set.count(), 1)

    def test_other_accounts_are_not_touched(self):
        other = User.objects.create_user(username="other", email="other@one.example")
        SocialAccount.objects.create(user=other, provider="github", uid="uid-7319.59")
        self._reset_rest(self._account())
        self.assertEqual(SocialAccount.objects.get().user_id, other.pk)

    def test_disabling_password_sign_in_keeps_the_links(self):
        user = self._account()
        user.set_unusable_password()
        user.save(update_fields=["password"])
        credentials.require_password_change_after_admin_set(user)
        self.assertEqual(user.socialaccount_set.count(), 1)
