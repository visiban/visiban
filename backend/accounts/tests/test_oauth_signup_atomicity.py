"""Two first-time sign-ins for one provider identity create one account (#3555).

The provider proves the address here, so the callback creates the account with
no Welcome step, in OPEN mode. The user, the provider identity and the address
are separate rows written in one transaction; this covers that they are kept or
rolled back together when two callbacks arrive at once.
"""
import threading
from unittest import mock

from allauth.account.models import EmailAddress
from allauth.socialaccount.models import SocialAccount
from django.core.cache import cache
from django.db import connection
from django.db import connections as _conns
from django.test import Client, TransactionTestCase

from accounts.adapter import RegistrationAdapter, SocialRegistrationAdapter
from accounts.models import SiteSetting, User
from accounts.tests.social_signup_helpers import FRONTEND, callback, set_mode
from accounts.tests.test_social_signup_welcome import welcome_settings


@welcome_settings
class ConcurrentFirstSignInTests(TransactionTestCase):
    def setUp(self):
        if connection.vendor == "sqlite":
            self.skipTest("SQLite serializes writers; this test requires PostgreSQL.")
        cache.clear()
        set_mode(SiteSetting.RegistrationMode.OPEN)

    def sign_in_together(self, payloads, *, after_username=False):
        """Run one callback per payload; all pass every check before any of them writes.

        With *after_username* they also all have their generated username by then.
        """
        adapter_class, method = (
            (RegistrationAdapter, "populate_username") if after_username
            else (SocialRegistrationAdapter, "create_account")
        )
        real = getattr(adapter_class, method)
        barrier = threading.Barrier(len(payloads), timeout=20)
        responses = [None] * len(payloads)

        # Patched once around all the threads: mock.patch is process-wide.
        def together(adapter, *args, **kwargs):
            if after_username:
                result = real(adapter, *args, **kwargs)
                barrier.wait()
                return result
            barrier.wait()
            return real(adapter, *args, **kwargs)

        def sign_in(index, payload):
            try:
                responses[index] = callback(Client(raise_request_exception=False), "google", payload)
            finally:
                _conns.close_all()

        threads = [threading.Thread(target=sign_in, args=(i, p)) for i, p in enumerate(payloads)]
        with mock.patch.object(adapter_class, method, together):
            for t in threads:
                t.start()
            for t in threads:
                t.join()
        return responses

    @staticmethod
    def payload(email):
        return {"sub": "42", "email": email, "email_verified": True, "given_name": email.split("@")[0]}

    def assert_one_whole_account(self, responses):
        # One insert of the identity row wins; the other request is sent back to
        # the login page, where signing in again works.
        self.assertEqual(
            sorted(r.headers.get("Location") for r in responses),
            [f"{FRONTEND}/?signed_up=1", f"{FRONTEND}?auth_error=oauth_failed"],
        )
        account = SocialAccount.objects.get(uid="42")
        self.assertEqual(list(User.objects.values_list("pk", flat=True)), [account.user_id])
        self.assertEqual(list(EmailAddress.objects.values_list("user_id", flat=True)), [account.user_id])

    def test_two_first_sign_ins_for_one_identity_create_one_account(self):
        # Different names and addresses, so the provider identity is the only
        # value the two sign-ins share.
        self.assert_one_whole_account(
            self.sign_in_together([self.payload("first@example.com"), self.payload("second@example.com")])
        )

    def test_the_same_identity_and_address_create_one_account(self):
        # Here the second sign-in waits on the address, not on the identity row.
        self.assert_one_whole_account(self.sign_in_together([self.payload("first@example.com")] * 2))

    def test_signing_in_again_reaches_the_account(self):
        self.sign_in_together([self.payload("first@example.com"), self.payload("second@example.com")])
        client = Client()
        callback(client, "google", self.payload("first@example.com"))
        self.assertEqual(client.session["_auth_user_id"], str(User.objects.get().pk))

    def test_two_identities_given_one_username_create_one_account_at_a_time(self):
        payloads = [
            {"sub": sub, "email": f"person{sub}@example.com", "email_verified": True, "given_name": "Robin"}
            for sub in ("42", "43")
        ]
        responses = self.sign_in_together(payloads, after_username=True)
        locations = [r.headers.get("Location") for r in responses]
        refused = f"{FRONTEND}?auth_error=oauth_failed"
        self.assertEqual(sorted(locations), [f"{FRONTEND}/?signed_up=1", refused])
        self.assertEqual(User.objects.count(), 1)
        self.assertEqual(SocialAccount.objects.count(), 1)

        # Signing in again gives the refused one an account with a free username.
        again = callback(Client(), "google", payloads[locations.index(refused)])
        self.assertEqual(again["Location"], f"{FRONTEND}/?signed_up=1")
        self.assertEqual(len(set(User.objects.values_list("username", flat=True))), 2)
