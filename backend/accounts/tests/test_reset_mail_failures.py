"""The reset endpoint answers the same whether or not the mail could be sent."""

from smtplib import SMTPException
from unittest.mock import patch

from allauth.account.models import EmailAddress
from allauth.socialaccount.models import SocialAccount
from django.core import mail
from django.core.cache import cache
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from accounts.models import User

RESET_URL = "/api/v1/auth/password/reset/"
PASSWORD = "pass12345678"  # gitleaks:allow -- test-only fixture password
UNCONFIGURED = {
    "EMAIL_BACKEND": "visiban.mail.DatabaseAwareEmailBackend",
    "DEBUG": False,
    "EMAIL_HOST": "localhost",
    "DEFAULT_FROM_EMAIL": "noreply@example.com",
}


class ResetMailFailureTests(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.with_password = self._account("keyed", "keyed@one.example", PASSWORD)
        self.provider_only = self._account("linked", "linked@one.example", None)
        SocialAccount.objects.create(user=self.provider_only, provider="github", uid="uid-7319.58")

    def _account(self, username, email, password):
        user = User.objects.create_user(username=username, email=email, password=password)
        EmailAddress.objects.create(user=user, email=email, verified=False, primary=True)
        return user

    def _answers(self):
        client = APIClient(raise_request_exception=False)
        out = []
        for email in ("nobody@one.example", "keyed@one.example", "linked@one.example"):
            response = client.post(RESET_URL, {"email": email})
            out.append((response.status_code, response.json() if response.status_code == 200 else None))
        return out

    def _assert_same(self):
        with self.assertLogs("accounts.forms", "WARNING") as logs:
            answers = self._answers()
        self.assertEqual(answers[0][0], 200)
        self.assertEqual(answers, [answers[0]] * 3)
        self.assertEqual(len(logs.output), 2)
        self.assertNotIn("one.example", "\n".join(logs.output))

    @override_settings(**UNCONFIGURED)
    def test_mail_not_set_up(self):
        self._assert_same()

    def test_send_fails(self):
        error = SMTPException("refused for <keyed@one.example>")
        with patch("django.core.mail.EmailMessage.send", side_effect=error):
            self._assert_same()

    def test_one_failed_send_does_not_stop_the_next(self):
        second = self._account("second", "spare@one.example", PASSWORD)
        User.objects.filter(pk=second.pk).update(email="keyed@one.example")
        real_send = mail.EmailMessage.send
        calls = []

        def flaky(message, *args, **kwargs):
            calls.append(message)
            if len(calls) == 1:
                raise SMTPException("refused")
            return real_send(message, *args, **kwargs)

        with patch("django.core.mail.EmailMessage.send", flaky), self.assertLogs("accounts.forms", "WARNING"):
            response = APIClient().post(RESET_URL, {"email": "keyed@one.example"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(calls), 2)
        self.assertEqual(len(mail.outbox), 1)
