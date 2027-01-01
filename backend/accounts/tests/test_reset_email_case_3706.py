"""A password reset finds an account whatever the letter case of its address (#3706)."""
from allauth.account.models import EmailAddress
from allauth.socialaccount.models import SocialAccount
from django.core import mail
from django.core.cache import cache
from django.core.management import call_command
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from accounts.models import User

STORED = "Made@corp.example"
RESET_URL = "/api/v1/auth/password/reset/"
HTML_RESET_URL = "/accounts/password/reset/"
LINK_MARKER = "/reset-password/"


class ResetEmailCaseTests(TestCase):
    def setUp(self):
        cache.clear()  # the reset endpoint is throttled
        self.client = APIClient()

    def _request(self, email):
        cache.clear()
        mail.outbox = []
        return self.client.post(RESET_URL, {"email": email}, format="json")

    def _account(self, email=STORED, username="made", password="OldPassw0rd!x"):
        user = User.objects.create_user(username=username, email=email, password=password)
        self.assertFalse(EmailAddress.objects.filter(user=user).exists())
        return user

    def _assert_link_to(self, address):
        self.assertEqual([m.to for m in mail.outbox], [[address]])
        self.assertIn(LINK_MARKER, mail.outbox[0].body)

    def _redeem(self, body):
        uid, token = body.split(LINK_MARKER, 1)[1].split()[0].split("/")[:2]
        cache.clear()
        return self.client.post(
            f"{RESET_URL}confirm/",
            {
                "uid": uid,
                "token": token,
                "new_password1": "NewPassw0rd!xyz",
                "new_password2": "NewPassw0rd!xyz",
            },
            format="json",
        )

    def test_admin_created_account_any_typed_case(self):
        admin = User.objects.create_superuser("boss", "boss@corp.example", "AdminPassw0rd!")
        self.client.force_authenticate(admin)
        created = self.client.post(
            "/api/v1/admin/users/",
            {"username": "made", "email": STORED, "password": "TempPassw0rd!x"},
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.content)
        self.client.force_authenticate(None)
        user = User.objects.get(username="made")
        self.assertEqual(user.email, STORED)
        EmailAddress.objects.filter(user=user).delete()
        for typed in (STORED, STORED.lower(), STORED.upper()):
            EmailAddress.objects.filter(user=user).delete()
            self.assertEqual(self._request(typed).status_code, 200)
            self._assert_link_to(STORED)
        self.assertEqual(self._redeem(mail.outbox[0].body).status_code, 200)

    def test_createsuperuser_account(self):
        call_command(
            "createsuperuser", interactive=False, username="root", email=STORED, verbosity=0
        )
        user = User.objects.get(username="root")
        user.set_password("OldPassw0rd!x")
        user.save()
        self.assertFalse(EmailAddress.objects.filter(user=user).exists())

        self.assertEqual(self._request(STORED.lower()).status_code, 200)

        self._assert_link_to(STORED)
        self.assertEqual(self._redeem(mail.outbox[0].body).status_code, 200)

    def test_response_is_identical_whether_or_not_an_account_matched(self):
        self._account()
        matched = self._request(STORED.upper())
        unmatched = self._request("nobody@corp.example")
        self.assertEqual(matched.status_code, unmatched.status_code)
        self.assertEqual(matched.content, unmatched.content)
        self.assertEqual(mail.outbox, [])

    def test_inactive_account_gets_nothing(self):
        user = self._account()
        user.is_active = False
        user.save()
        for typed in (STORED, STORED.lower()):
            self.assertEqual(self._request(typed).status_code, 200)
            self.assertEqual(mail.outbox, [])

    def test_mail_never_goes_to_the_typed_string(self):
        """U+212A (Kelvin sign) lowercases to "k": equal on lookup, not the same text."""
        self._account(email="kim@corp.example")
        self._request("\u212aim@corp.example")
        for message in mail.outbox:
            self.assertEqual(message.to, ["kim@corp.example"])

    def test_dotless_i_does_not_match(self):
        """It uppercases to "I" in the database, so the Unicode comparison must reject it."""
        self._account(email="IVY@corp.example")
        self.assertEqual(self._request("\u0131vy@corp.example").status_code, 200)
        self.assertEqual(mail.outbox, [])

    def test_two_accounts_differing_only_by_case_each_get_their_own_link(self):
        self._account()
        self._account(email=STORED.lower(), username="made2")
        for typed in (STORED, STORED.lower()):
            self.assertEqual(self._request(typed).status_code, 200)
            self.assertEqual(
                sorted(m.to[0] for m in mail.outbox), [STORED, STORED.lower()]
            )

    def test_password_less_account_still_gets_only_the_provider_notice(self):
        user = self._account(password=None)
        SocialAccount.objects.create(user=user, provider="google", uid="g-3706", extra_data={})

        self.assertEqual(self._request(STORED.lower()).status_code, 200)

        self.assertEqual([m.to for m in mail.outbox], [[STORED]])
        self.assertNotIn(LINK_MARKER, mail.outbox[0].body)
        self.assertIn("Google", mail.outbox[0].body)


@override_settings(ROOT_URLCONF="accounts.tests.allauth_reset_urls")
class HtmlResetEmailCaseTests(TestCase):
    """allauth's own reset page, for a URLconf that mounts it."""

    def setUp(self):
        cache.clear()

    def _request(self, email):
        cache.clear()
        mail.outbox = []
        return self.client.post(HTML_RESET_URL, {"email": email})

    def test_link_goes_to_the_stored_address(self):
        User.objects.create_user(username="made", email=STORED, password="OldPassw0rd!x")

        self.assertEqual(self._request(STORED.upper()).status_code, 302)

        self.assertEqual([m.to for m in mail.outbox], [[STORED]])
        self.assertIn("password", mail.outbox[0].body.lower())
        self.assertNotIn("/accounts/signup", mail.outbox[0].body)

    def test_confirmed_owner_is_still_preferred(self):
        owner = User.objects.create_user(
            username="owner", email=STORED.lower(), password="OldPassw0rd!x"
        )
        EmailAddress.objects.create(user=owner, email=STORED.lower(), verified=True, primary=True)
        User.objects.create_user(username="other", email=STORED, password="OldPassw0rd!x")

        self._request(STORED)

        self.assertEqual([m.to for m in mail.outbox], [[STORED.lower()]])
