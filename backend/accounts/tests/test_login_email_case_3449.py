"""Login API under mandatory email verification with a mixed-case stored email (#3449).

dj-rest-auth's verification check matched the ``EmailAddress`` row to
``user.email`` case-sensitively, so an account whose stored email has capital
letters could not log in through the API even after confirming the address.
"""

from allauth.account.models import EmailAddress
from django.core.cache import cache
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from accounts.models import User

LOGIN_URL = "/api/v1/auth/login/"
PASSWORD = "Pw-3449.long-enough"  # gitleaks:allow -- test-only fixture password, not a credential


@override_settings(ACCOUNT_EMAIL_VERIFICATION="mandatory")
class MandatoryVerificationEmailCaseTests(TestCase):
    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user(username="mixed3449", email="Mixed.Case@Example.com", password=PASSWORD)
        self.client = APIClient()

    def _address(self, verified):
        # allauth stores the address lowercased; User.email keeps its case.
        return EmailAddress.objects.create(user=self.user, email="mixed.case@example.com", primary=True,
                                           verified=verified)

    def _login(self, **credentials):
        return self.client.post(LOGIN_URL, {"password": PASSWORD, **credentials}, format="json")

    def test_verified_mixed_case_address_logs_in(self):
        self._address(verified=True)
        for credentials in ({"username": "mixed3449"}, {"email": "Mixed.Case@Example.com"}):
            with self.subTest(credentials=credentials):
                resp = self._login(**credentials)
                self.assertEqual(resp.status_code, 200, resp.content)
                self.assertIn("key", resp.data)

    def test_unverified_mixed_case_address_is_still_refused(self):
        self._address(verified=False)
        resp = self._login(username="mixed3449")
        self.assertEqual(resp.status_code, 400)
        self.assertNotIn("key", resp.data)

    def test_no_address_row_is_refused(self):
        resp = self._login(username="mixed3449")
        self.assertEqual(resp.status_code, 400)

    def test_another_users_verified_address_does_not_count(self):
        other = User.objects.create_user(username="other3449", email="other3449@example.com", password=PASSWORD)
        EmailAddress.objects.create(user=other, email="mixed.case@example.com", verified=True)
        self.assertEqual(self._login(username="mixed3449").status_code, 400)

    def test_empty_email_is_refused(self):
        # Absent input fails closed (#1075): no address cannot match a verified one.
        User.objects.filter(pk=self.user.pk).update(email="")
        EmailAddress.objects.create(user=self.user, email="", verified=True)
        self.assertEqual(self._login(username="mixed3449").status_code, 400)


@override_settings(ACCOUNT_EMAIL_VERIFICATION="optional")
class OptionalVerificationTests(TestCase):
    def test_unverified_address_logs_in_when_verification_is_optional(self):
        cache.clear()
        User.objects.create_user(username="opt3449", email="Opt@Example.com", password=PASSWORD)
        resp = APIClient().post(LOGIN_URL, {"username": "opt3449", "password": PASSWORD}, format="json")
        self.assertEqual(resp.status_code, 200, resp.content)
