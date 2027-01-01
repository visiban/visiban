"""Which addresses of an account password reset mail is sent to."""
import os
import re
from unittest import mock

from allauth.account.models import EmailAddress
from allauth.socialaccount.models import SocialAccount
from django.core import mail
from django.core.cache import cache
from django.core.management import call_command
from django.test import Client, SimpleTestCase, TestCase, override_settings
from rest_framework.test import APIClient

from accounts.forms import same_address
from accounts.models import User
from accounts.tests.email_change_helpers import reauthenticate

RESET = "/api/v1/auth/password/reset/"
CONFIRM = "/api/v1/auth/password/reset/confirm/"
LOGIN = "/api/v1/auth/login/"
ME = "/api/v1/auth/me/"
PASSWORD = "Pw-reset.long-enough"  # gitleaks:allow -- test-only fixture password, not a credential
NEW_PASSWORD = "Pw-reset.newly-chosen"  # gitleaks:allow -- test-only fixture password, not a credential
OWN = "robin.reset@example.com"
OTHER = "other.reset@example.org"
MODES = ("mandatory", "optional", "none")


class ResetAddressTestCase(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)

    def reset(self, email):
        """Ask for a reset and return the mail it sent."""
        mail.outbox.clear()
        cache.clear()
        response = APIClient().post(RESET, {"email": email}, format="json")
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json(), {"detail": "Password reset e-mail has been sent."})
        return list(mail.outbox)

    def assertLinkWorks(self, email, user):
        sent = self.reset(email)
        self.assertEqual(len(sent), 1)
        uid, token = re.search(r"/reset-password/([^/\s]+)/([^/\s]+)", sent[0].body).groups()
        response = APIClient().post(
            CONFIRM,
            {"uid": uid, "token": token, "new_password1": NEW_PASSWORD, "new_password2": NEW_PASSWORD},
            format="json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        user.refresh_from_db()
        self.assertTrue(user.check_password(NEW_PASSWORD))

    def member(self, **kwargs):
        fields = {"username": "robin_reset", "email": OWN, "password": PASSWORD, **kwargs}
        return User.objects.create_user(**fields)


class UnconfirmedAddressTests(ResetAddressTestCase):
    def test_an_email_change_waiting_for_confirmation_gets_no_mail(self):
        with override_settings(ACCOUNT_EMAIL_VERIFICATION="mandatory"):
            user = self.member()
            EmailAddress.objects.create(user=user, email=OWN, verified=True, primary=True)
            client = APIClient()
            self.assertTrue(client.login(username="robin_reset", password=PASSWORD))
            response = client.patch(ME, {"email": OTHER, "current_password": PASSWORD}, format="json")
            self.assertEqual(response.status_code, 200, response.content)
        user.refresh_from_db()
        self.assertEqual(user.email, OWN)
        self.assertTrue(EmailAddress.objects.filter(user=user, email=OTHER, verified=False).exists())
        # The row outlives a change of the setting, so every mode is asked.
        for mode in MODES:
            with self.subTest(mode), override_settings(ACCOUNT_EMAIL_VERIFICATION=mode):
                self.assertEqual(self.reset(OTHER), [])
                self.assertEqual(len(self.reset(OWN)), 1)

    def test_an_address_added_on_the_email_page_gets_no_mail_until_it_is_confirmed(self):
        for number, mode in enumerate(MODES):
            with self.subTest(mode), override_settings(ACCOUNT_EMAIL_VERIFICATION=mode):
                own, added = f"own{number}@example.com", f"added{number}@example.org"
                user = self.member(username=f"robin_{number}", email=own)
                EmailAddress.objects.create(user=user, email=own, verified=True, primary=True)
                client = Client()
                client.force_login(user)
                reauthenticate(client, PASSWORD)
                client.post("/accounts/email/", {"email": added, "action_add": ""})
                row = EmailAddress.objects.get(user=user, email=added)
                self.assertFalse(row.verified)
                self.assertEqual(self.reset(added), [])
                row.verified = True
                row.save()
                self.assertLinkWorks(added, user)

    def test_only_the_account_whose_own_address_it_is_gets_a_link(self):
        owner = self.member()
        lister = self.member(username="lister", email="lister@example.com")
        EmailAddress.objects.create(user=lister, email=OWN, verified=False, primary=False)
        self.assertLinkWorks(OWN, owner)
        lister.refresh_from_db()
        self.assertTrue(lister.check_password(PASSWORD))

    def test_an_unconfirmed_address_gets_no_provider_hint(self):
        user = self.member(password=None)
        SocialAccount.objects.create(user=user, provider="github", uid="reset-1")
        EmailAddress.objects.create(user=user, email=OTHER, verified=False, primary=False)
        self.assertEqual(self.reset(OTHER), [])
        # Control: the account's own address still gets the hint, without a link.
        (sent,) = self.reset(OWN)
        self.assertNotIn("/reset-password/", sent.body)

    def test_a_blank_account_email_matches_nothing(self):
        user = self.member(email="")
        row = EmailAddress.objects.create(user=user, email=OTHER, verified=False, primary=False)
        self.assertEqual(self.reset(OTHER), [])
        row.verified = True
        row.save()
        self.assertLinkWorks(OTHER, user)

    @override_settings(
        ROOT_URLCONF="accounts.tests.allauth_reset_urls",
        ACCOUNT_RATE_LIMITS={"reset_password": False},  # allauth's own per-minute limit
    )
    def test_the_no_account_notice_has_the_hourly_allowance(self):
        answers = {
            (response.status_code, response.get("Location"))
            for response in (
                Client().post("/accounts/password/reset/", {"email": "nobody@example.com"}) for _ in range(8)
            )
        }
        self.assertEqual(len(answers), 1, answers)
        self.assertEqual(len(mail.outbox), 5)

    @override_settings(ROOT_URLCONF="accounts.tests.allauth_reset_urls")
    def test_a_mounted_allauth_page_applies_the_same_rule(self):
        user = self.member()
        EmailAddress.objects.create(user=user, email=OTHER, verified=False, primary=False)
        Client().post("/accounts/password/reset/", {"email": OTHER})
        self.assertEqual(mail.outbox, [])
        Client().post("/accounts/password/reset/", {"email": OWN})
        self.assertEqual(len(mail.outbox), 1)


class StillWorksTests(ResetAddressTestCase):
    def test_a_sign_up_address_that_was_never_confirmed(self):
        for number, mode in enumerate(MODES):
            with self.subTest(mode), override_settings(
                ACCOUNT_EMAIL_VERIFICATION=mode, NOTIFICATION_EMAIL_ASYNC=False
            ):
                email = f"fresh{number}@example.com"
                response = APIClient().post(
                    "/api/v1/auth/registration/",
                    {"email": email, "username": f"fresh{number}", "password1": PASSWORD, "password2": PASSWORD},
                    format="json",
                )
                self.assertEqual(response.status_code, 201, response.content)
                user = User.objects.get(email=email)
                self.assertFalse(EmailAddress.objects.filter(user=user, verified=True).exists())
                self.assertLinkWorks(email, user)

    def test_another_letter_case(self):
        user = self.member()
        self.assertLinkWorks("Robin.Reset@Example.COM", user)

    def test_a_createsuperuser_account(self):
        with mock.patch.dict(os.environ, {"DJANGO_SUPERUSER_PASSWORD": PASSWORD}):
            call_command(
                "createsuperuser", "--noinput", username="root_reset", email="root.reset@example.com", verbosity=0
            )
        user = User.objects.get(username="root_reset")
        self.assertFalse(EmailAddress.objects.filter(user=user).exists())
        self.assertLinkWorks("root.reset@example.com", user)

    def test_a_confirmed_account_without_a_password(self):
        user = self.member(password=None)
        SocialAccount.objects.create(user=user, provider="github", uid="reset-2")
        EmailAddress.objects.create(user=user, email=OWN, verified=True, primary=True)
        self.assertLinkWorks(OWN.upper(), user)


class StoredWithCapitalsTests(ResetAddressTestCase):
    """An account email stored with capitals, before the account has an address row (#3706)."""

    CASES = ("Made.Reset@corp.example", "made.reset@corp.example", "MADE.RESET@CORP.EXAMPLE")

    def assertEveryCaseGetsOneLink(self, user):
        self.assertEqual(user.email, self.CASES[0])
        self.assertFalse(EmailAddress.objects.filter(user=user).exists())
        for typed in self.CASES:
            with self.subTest(typed):
                self.assertLinkWorks(typed, user)

    def test_an_account_an_administrator_created(self):
        admin = self.member(username="reset_admin", email="reset.admin@example.com", is_site_admin=True)
        client = APIClient()
        client.force_authenticate(admin)
        response = client.post(
            "/api/v1/admin/users/",
            {"username": "made_reset", "email": self.CASES[0], "password": PASSWORD},
            format="json",
        )
        self.assertEqual(response.status_code, 201, response.content)
        self.assertEveryCaseGetsOneLink(User.objects.get(username="made_reset"))

    def test_an_account_createsuperuser_made(self):
        with mock.patch.dict(os.environ, {"DJANGO_SUPERUSER_PASSWORD": PASSWORD}):
            call_command("createsuperuser", "--noinput", username="made_root", email=self.CASES[0], verbosity=0)
        self.assertEveryCaseGetsOneLink(User.objects.get(username="made_root"))

    def test_an_account_with_an_address_row_gets_one_mail(self):
        user = self.member(email=self.CASES[0])
        EmailAddress.objects.create(user=user, email=self.CASES[1], verified=True, primary=True)
        self.assertEqual(len(self.reset(self.CASES[0])), 1)

    def test_an_inactive_account_gets_no_mail(self):
        self.member(email=self.CASES[0], is_active=False)
        self.assertEqual(self.reset(self.CASES[0]), [])

    @override_settings(ROOT_URLCONF="accounts.tests.allauth_reset_urls")
    def test_a_mounted_allauth_page_finds_it_too(self):
        self.member(email=self.CASES[0])
        Client().post("/accounts/password/reset/", {"email": self.CASES[1]})
        self.assertEqual(len(mail.outbox), 1)
        self.assertIn("/password/reset/key/", mail.outbox[0].body)


class SameAddressTests(SimpleTestCase):
    def test_only_letter_case_is_ignored(self):
        self.assertTrue(same_address("Kim@Example.com", "kIM@example.COM"))
        self.assertFalse(same_address("kim@example.com", "kin@example.com"))
        # U+212A lowercases to "k", U+0131 uppercases to "I".
        self.assertFalse(same_address("\u212aim@example.com", "kim@example.com"))
        self.assertFalse(same_address("k\u0131m@example.com", "kim@example.com"))

    def test_a_missing_address_matches_nothing(self):
        for a, b in ((None, None), ("", ""), ("", "kim@example.com"), (None, "kim@example.com"), (" ", " ")):
            with self.subTest(a=a, b=b):
                self.assertFalse(same_address(a, b))
