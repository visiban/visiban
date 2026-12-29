"""Failed confirmations on the reauthenticate page count against the account (#3602).

``/accounts/reauthenticate/`` spends the same per-account ``login_failed``
budget as a sign-in, whatever addresses the account has, so one lockout covers
both and one unlock clears both.
"""

from allauth.account import app_settings
from allauth.account.models import EmailAddress
from allauth.core.internal import ratelimit
from django.contrib.sites.models import Site
from django.core.cache import cache
from django.test import RequestFactory, TestCase

from accounts.adapter import account_lockout_cache_seed, clear_login_lockout
from accounts.models import User

REAUTHENTICATE_URL = "/accounts/reauthenticate/"
LOGIN_URL = "/api/v1/auth/login/"
PASSWORD = "pass12345678"  # gitleaks:allow -- test-only fixture password
OTHER_PASSWORD = "other1234567"  # gitleaks:allow -- test-only fixture password
KEY_LIMIT = 5


class ReauthenticationLockoutTests(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.user = self._user("robin", "robin@example.com", PASSWORD)
        self.client.force_login(self.user)

    @staticmethod
    def _user(username, email, password, primary=None):
        user = User.objects.create_user(username=username, email=email, password=password)
        EmailAddress.objects.create(user=user, email=primary or email, verified=False, primary=True)
        return user

    def _confirm(self, password, ip="192.0.2.1"):
        return self.client.post(REAUTHENTICATE_URL, {"password": password}, REMOTE_ADDR=ip)

    def _fail(self, times=KEY_LIMIT):
        # A new address each time, so only the per-account rate is reached.
        for i in range(times):
            self.assertEqual(self._confirm("wrong-password", ip=f"198.51.100.{i + 1}").status_code, 200)

    def _locked(self, user):
        seed = account_lockout_cache_seed(Site.objects.get_current().domain, user)
        return not ratelimit.consume(
            RequestFactory().post("/", REMOTE_ADDR="203.0.113.9"),
            config=app_settings.RATE_LIMITS, action="login_failed", key=seed, dry_run=True,
        )

    def _assert_shares_the_account_budget(self):
        self._fail()
        self.assertTrue(self._locked(self.user))
        self.assertEqual(self._confirm(PASSWORD).status_code, 200)
        login = self.client_class().post(
            LOGIN_URL, {"username": "robin", "password": PASSWORD}, REMOTE_ADDR="203.0.113.10"
        )
        self.assertNotEqual(login.status_code, 200)
        clear_login_lockout(RequestFactory().post("/"), self.user)
        self.assertEqual(self._confirm(PASSWORD, ip="203.0.113.11").status_code, 302)

    def test_an_account_with_its_own_address(self):
        self._assert_shares_the_account_budget()

    def test_an_address_shared_with_another_account(self):
        other = self._user("other", "robin@example.com", OTHER_PASSWORD)
        self._assert_shares_the_account_budget()
        self.assertFalse(self._locked(other))

    def test_a_primary_address_that_differs_from_the_account_email(self):
        EmailAddress.objects.filter(user=self.user).update(email="elsewhere@example.com")
        self._assert_shares_the_account_budget()

    def test_a_primary_address_that_is_another_accounts_email(self):
        EmailAddress.objects.filter(user=self.user).update(email="other@example.com")
        other = self._user("other", "other@example.com", OTHER_PASSWORD, primary="second@example.com")
        self._assert_shares_the_account_budget()
        self.assertFalse(self._locked(other))

    def test_a_wrong_password_is_counted_whatever_the_primary_address(self):
        EmailAddress.objects.filter(user=self.user).update(email="other@example.com")
        self._user("other", "other@example.com", OTHER_PASSWORD, primary="second@example.com")
        for i in range(KEY_LIMIT):
            self.assertEqual(self._confirm(OTHER_PASSWORD, ip=f"198.51.100.{i + 1}").status_code, 200)
        self.assertTrue(self._locked(self.user))

    def test_a_correct_password_gives_its_unit_back(self):
        self._fail(KEY_LIMIT - 1)
        for i in range(3):
            self.assertEqual(self._confirm(PASSWORD, ip=f"203.0.113.{i + 20}").status_code, 302)
        self.assertFalse(self._locked(self.user))
