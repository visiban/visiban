"""An address counts as an account's own once it is confirmed, primary or the account email.

Rule: ``accounts.social_connect.find_accounts_for_email``. An address that only
waits for confirmation on one account does not stop another person from signing
up with it, and can't be confirmed afterwards.
"""

from unittest import mock

from allauth.account.models import EmailAddress, EmailConfirmationHMAC
from allauth.socialaccount.models import SocialAccount
from allauth.socialaccount.providers.google.provider import GoogleProvider
from django.core import mail
from django.core.cache import cache
from django.test import Client, TestCase, override_settings

from accounts.confirmation_mail import address_to_confirm
from accounts.models import SiteSetting, User
from accounts.social_connect import PENDING_CONNECT_SESSION_KEY, find_accounts_for_email
from accounts.tests.social_signup_helpers import API, FRONTEND, WELCOME, callback, gitlab_payload, set_mode
from accounts.tests.test_social_signup_welcome import IN_USE, welcome_settings

ADDRESS = "maya@example.com"
VERIFY = "/api/v1/auth/registration/verify-email/"
GOOGLE = {"sub": "42", "email": ADDRESS, "email_verified": True, "given_name": "Maya"}
MODES = ("mandatory", "optional", "none")


@welcome_settings
class UnconfirmedAddressTests(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        set_mode(SiteSetting.RegistrationMode.OPEN)
        self.holder = User.objects.create_user(username="holder", email="holder@example.com")
        EmailAddress.objects.create(user=self.holder, email=self.holder.email, verified=True, primary=True)

    def _listed(self, *, pending=False, **fields):
        row = EmailAddress.objects.create(user=self.holder, email=ADDRESS, **fields)
        if pending:
            User.objects.filter(pk=self.holder.pk).update(pending_email_address=row)
        return row

    def _confirm(self, row):
        return Client().post(VERIFY, {"key": EmailConfirmationHMAC(row).key}, content_type="application/json")

    def test_a_first_provider_sign_up_creates_the_account(self):
        for mode in MODES:
            for pending in (False, True):
                with self.subTest(mode=mode, pending=pending), override_settings(ACCOUNT_EMAIL_VERIFICATION=mode):
                    row = self._listed(pending=pending)
                    client = Client()
                    response = callback(client, "google", GOOGLE)
                    self.assertEqual(response["Location"], f"{FRONTEND}/?signed_up=1")
                    account = SocialAccount.objects.get(uid="42").user
                    self.assertEqual(account.email, ADDRESS)
                    self.assertNotEqual(account.pk, self.holder.pk)
                    self.assertNotIn(PENDING_CONNECT_SESSION_KEY, client.session)

                    # The waiting row can no longer be confirmed or promoted.
                    self.assertEqual(self._confirm(row).status_code, 409)
                    self.assertIsNone(address_to_confirm(ADDRESS))
                    self.holder.refresh_from_db()
                    self.assertEqual(self.holder.email, "holder@example.com")
                    self.assertEqual(
                        list(EmailAddress.objects.filter(email=ADDRESS, verified=True).values_list("user_id", flat=True)),
                        [account.pk],
                    )
                    account.delete()
                    row.delete()

    def test_the_provider_follow_up_runs_after_the_sign_up(self):
        self._listed()
        with mock.patch.object(GoogleProvider, "_on_login_processed") as follow_up:
            callback(Client(), "google", GOOGLE)
        self.assertTrue(SocialAccount.objects.filter(uid="42").exists())
        follow_up.assert_called_once()

    def test_a_provider_username_in_use_is_replaced(self):
        """The same as without a waiting address: allauth generates a username."""
        self._listed()
        User.objects.create_user(username="maya", email="other@example.com")
        payload = {**GOOGLE, "sub": "43"}
        original = GoogleProvider.extract_common_fields
        with mock.patch.object(
            GoogleProvider, "extract_common_fields", lambda p, data: {**original(p, data), "username": "maya"}
        ):
            response = callback(Client(), "google", payload)
        self.assertEqual(response["Location"], f"{FRONTEND}/?signed_up=1")
        username = SocialAccount.objects.get(uid="43").user.username
        self.assertTrue(username)
        self.assertNotEqual(username, "maya")

    def test_other_addresses_from_the_provider_are_listed_unless_an_account_answers_to_them(self):
        listed, primary, account_email, confirmed, free = (
            f"{name}@example.org" for name in ("listed", "primary", "account", "confirmed", "free")
        )
        EmailAddress.objects.create(user=self.holder, email=listed)
        User.objects.create_user(username="other", email=account_email)
        for name, fields in ((primary, {"primary": True}), (confirmed, {"verified": True})):
            EmailAddress.objects.create(user=User.objects.create_user(username=name), email=name, **fields)
        original = GoogleProvider.extract_email_addresses

        def several(provider, data):
            return original(provider, data) + [
                EmailAddress(email=email, verified=True)
                for email in (listed, primary, account_email, confirmed, free)
            ]

        with mock.patch.object(GoogleProvider, "extract_email_addresses", several):
            callback(Client(), "google", GOOGLE)
        account = SocialAccount.objects.get(uid="42").user
        self.assertEqual(account.email, ADDRESS)
        self.assertEqual(
            set(EmailAddress.objects.filter(user=account).values_list("email", "verified", "primary")),
            {(ADDRESS, True, True), (listed, True, False), (free, True, False)},
        )

    def test_an_address_the_provider_did_not_verify_goes_to_the_welcome_step(self):
        self._listed()
        client = Client()
        self.assertEqual(callback(client, "gitlab", gitlab_payload())["Location"], WELCOME)
        self.assertNotIn(PENDING_CONNECT_SESSION_KEY, client.session)

    def test_the_welcome_step_offers_to_connect_to_the_accounts_that_match(self):
        """Only the account that uses the address, not one that lists it unconfirmed."""
        self._listed()
        client = Client()
        callback(client, "gitlab", gitlab_payload())
        owner = User.objects.create_user(username="owner", email=ADDRESS)
        pending = client.get(API).json()
        response = client.post(
            API,
            {"signup_id": pending["signup_id"], "name": "Maya", "username": "maya", "email": ADDRESS},
            content_type="application/json",
        )
        self.assertEqual((response.status_code, response.json()), (400, IN_USE))
        self.assertEqual(client.session[PENDING_CONNECT_SESSION_KEY]["user_ids"], [owner.pk])

    def test_what_still_matches(self):
        for fields in ({"verified": True}, {"primary": True}):
            with self.subTest(fields):
                EmailAddress.objects.filter(user=self.holder).update(primary=False)
                row = self._listed(**fields)
                self.assertEqual(list(find_accounts_for_email(ADDRESS.upper())), [self.holder])
                response = callback(Client(), "google", GOOGLE)
                self.assertEqual(response["Location"], f"{FRONTEND}?auth_error=account_exists&provider=google")
                row.delete()
        self.assertEqual(list(find_accounts_for_email("HOLDER@example.com")), [self.holder])
        self.assertEqual(list(find_accounts_for_email(ADDRESS)), [])
        self.assertEqual(list(find_accounts_for_email("")), [])
        self.assertFalse(SocialAccount.objects.exists())
        self.assertEqual(mail.outbox, [])
