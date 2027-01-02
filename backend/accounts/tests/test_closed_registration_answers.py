"""With registration closed the register endpoint says one thing, whatever is typed."""

from django.core.cache import cache
from django.test import TestCase, override_settings
from django.urls import reverse
from rest_framework.test import APIClient

from accounts.models import SiteSetting, User

REGISTER_URL = "/api/v1/auth/registration/"
SENT_NAME = "account_email_verification_sent"
PASSWORD = "Zz9-long-passphrase"  # gitleaks:allow -- test-only fixture password


class ClosedRegistrationTests(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        User.objects.create_user(username="known", email="known@one.example", password=PASSWORD)
        setting = SiteSetting.get()
        setting.registration_mode = SiteSetting.RegistrationMode.CLOSED
        setting.save()

    def _answer(self, **overrides):
        body = {
            "username": "fresh", "email": "fresh@one.example",
            "password1": PASSWORD, "password2": PASSWORD, **overrides,
        }
        response = APIClient().post(REGISTER_URL, body, format="json")
        return response.status_code, response.json()

    def test_known_and_unknown_names_answer_alike(self):
        for mode in ("none", "optional", "mandatory"):
            with self.subTest(mode=mode), override_settings(ACCOUNT_EMAIL_VERIFICATION=mode):
                cache.clear()
                unknown = self._answer()
                self.assertEqual(unknown[0], 403)
                self.assertEqual(self._answer(username="known"), unknown)
                self.assertEqual(self._answer(email="known@one.example"), unknown)
                self.assertEqual(self._answer(username="known@one.example"), unknown)
        self.assertEqual(User.objects.count(), 1)


class VerificationSentPlaceholderTests(TestCase):
    def test_get_sends_the_browser_to_the_app(self):
        url = reverse(SENT_NAME)
        self.assertEqual(url, "/api/v1/auth/registration/account-email-verification-sent")
        for address in (url, f"{url}/"):
            response = self.client.get(address)
            self.assertEqual(response.status_code, 302)
            self.assertEqual(response["Location"], "http://localhost:5173")
