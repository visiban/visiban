"""``/accounts/email/`` adds an address only once the account's own email is confirmed.

Rule: ``accounts.forms.VisibanAddEmailForm.clean_email``. Changing the account
email in Settings doesn't depend on it, so an install that sends no mail keeps
a way to change an address.
"""

from types import SimpleNamespace

from allauth.account.models import EmailAddress
from django import forms
from django.core import mail
from django.core.cache import cache
from django.test import Client, TestCase, override_settings

from accounts.forms import CONFIRM_ACCOUNT_EMAIL_FIRST_MESSAGE, VisibanAddEmailForm
from accounts.models import User
from accounts.tests.email_change_helpers import reauthenticate

ACCOUNT = "Owner@one.example"
SECOND = "second@two.example"
PAGE = "/accounts/email/"
PASSWORD = "pass12345678"  # gitleaks:allow -- test-only fixture password
MODES = ("mandatory", "optional", "none")


class AddAddressTests(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)

    def _client(self, email=ACCOUNT, **row):
        self.user = User.objects.create_user(username="owner", email=email, password=PASSWORD)
        if row:
            EmailAddress.objects.create(user=self.user, email=email.lower(), primary=True, **row)
        client = Client()
        client.force_login(self.user)
        reauthenticate(client, PASSWORD)
        return client

    def _add(self, client):
        with self.captureOnCommitCallbacks(execute=True):
            return client.post(PAGE, {"email": SECOND, "action_add": ""})

    def _added(self):
        return EmailAddress.objects.filter(user=self.user, email=SECOND).exists()

    def test_an_unconfirmed_account_email_refuses_it(self):
        for mode in MODES:
            for row in ({}, {"verified": False}):
                with self.subTest(mode=mode, row=row), override_settings(ACCOUNT_EMAIL_VERIFICATION=mode):
                    client = self._client(**row)
                    response = self._add(client)
                    self.assertContains(response, CONFIRM_ACCOUNT_EMAIL_FIRST_MESSAGE)
                    self.assertFalse(self._added())
                    self.assertEqual(mail.outbox, [])
                    self.user.delete()

    def test_a_confirmed_account_email_allows_it(self):
        for mode in MODES:
            with self.subTest(mode=mode), override_settings(ACCOUNT_EMAIL_VERIFICATION=mode):
                mail.outbox = []
                cache.clear()
                client = self._client(verified=True)
                self.assertEqual(self._add(client).status_code, 302)
                self.assertTrue(self._added())
                self.assertEqual([m.to for m in mail.outbox], [[SECOND]])
                self.user.delete()

    def test_an_account_with_no_email_adds_its_first_one(self):
        self._add(self._client(email=""))
        self.assertTrue(self._added())

    def test_another_confirmed_address_is_not_enough(self):
        client = self._client(verified=False)
        EmailAddress.objects.create(user=self.user, email="third@three.example", verified=True)
        self._add(client)
        self.assertFalse(self._added())

    def test_a_missing_account_is_refused(self):
        form = VisibanAddEmailForm(data={"email": SECOND}, user=User(username="gone"))
        form.cleaned_data = {"email": SECOND}
        form.user = SimpleNamespace(pk=None)
        with self.assertRaises(forms.ValidationError):
            form._check_account_email_is_confirmed()

    def test_the_account_email_changes_in_settings_without_any_mail(self):
        """With mail failing, an unconfirmed account still changes its email."""
        for mode in ("optional", "none"):
            with self.subTest(mode=mode), override_settings(
                ACCOUNT_EMAIL_VERIFICATION=mode, EMAIL_BACKEND="accounts.tests.no_such_backend.Backend"
            ):
                client = self._client(verified=False)
                with self.captureOnCommitCallbacks(execute=True):
                    response = client.patch(
                        "/api/v1/auth/me/",
                        {"email": SECOND, "current_password": PASSWORD},
                        content_type="application/json",
                    )
                self.assertEqual(response.status_code, 200, response.content)
                self.user.refresh_from_db()
                self.assertEqual(self.user.email, SECOND)
                self.user.delete()
