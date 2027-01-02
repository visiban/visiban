"""A reset through the account's own, not yet confirmed address keeps only that address.

Rule: ``accounts.credentials.keep_only_unconfirmed_account_email``. Every
other reset leaves confirmed addresses and connected providers as they were.
"""

import re

from allauth.account.forms import EmailAwarePasswordResetTokenGenerator, default_token_generator
from allauth.account.models import EmailAddress, EmailConfirmationHMAC
from allauth.account.signals import password_reset
from allauth.account.utils import user_pk_to_url_str
from allauth.socialaccount.models import SocialAccount
from django.core import mail
from django.core.cache import cache
from django.test import TestCase, override_settings
from rest_framework.authtoken.models import Token
from rest_framework.test import APIClient

from accounts import credentials
from accounts.models import PersonalAccessToken, User
from accounts.no_password_notices import mark_reset_notice_handled
from accounts.tests.email_change_helpers import reauthenticate
from accounts.tests.test_password_reset import _redeem_via_allauth_html_page
from accounts.tokens import AddressBoundTokenGenerator, link_went_to_account_email

RESET_URL = "/api/v1/auth/password/reset/"
CONFIRM_URL = "/api/v1/auth/password/reset/confirm/"
LOGIN_URL = "/api/v1/auth/login/"
ACCOUNT = "owner@one.example"
SECOND = "second@two.example"
PASSWORD = "pass12345678"  # gitleaks:allow -- test-only fixture password
NEW_PASSWORD = "NewPassword9876"  # gitleaks:allow -- test-only fixture password


@override_settings(ACCOUNT_EMAIL_VERIFICATION="optional")
class ResetThroughUnconfirmedAccountEmailTests(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)

    def _account(self, *, email=ACCOUNT, confirmed=False, password=PASSWORD):
        user = User.objects.create_user(username="owner", email=email, password=password)
        if email:
            EmailAddress.objects.create(user=user, email=email, verified=confirmed, primary=True)
        EmailAddress.objects.create(user=user, email=SECOND, verified=True, primary=False)
        SocialAccount.objects.create(user=user, provider="github", uid="uid-7319.58")
        return user

    def _link(self, address, url=RESET_URL):
        """``(uid, token)`` from the mail a reset request for *address* sends, or ``None``."""
        mail.outbox = []
        with self.captureOnCommitCallbacks(execute=True):
            APIClient().post(url, {"email": address})
        links = [
            (message.to, found.groups()) for message in mail.outbox
            if (found := re.search(r"/(?:reset-password|key)/([0-9A-Za-z]+)[/-]([0-9a-z]+-[0-9a-f]+)", message.body))
        ]
        if not links:
            return None
        self.assertEqual([to for to, _ in links], [[address]])
        return links[0][1]

    def _redeem(self, uid, token, password=NEW_PASSWORD):
        with self.captureOnCommitCallbacks(execute=True):
            return APIClient().post(CONFIRM_URL, {
                "uid": uid, "token": token, "new_password1": password, "new_password2": password,
            })

    def _reset(self, address):
        response = self._redeem(*self._link(address))
        self.assertEqual(response.status_code, 200, response.content)

    def _methods(self, user):
        return (
            set(EmailAddress.objects.filter(user=user).values_list("email", flat=True)),
            user.socialaccount_set.count(),
        )

    def test_the_whole_flow_over_http(self):
        """Register, add and confirm a second address, then reset through the account email."""
        earlier = APIClient()
        with self.captureOnCommitCallbacks(execute=True):
            response = earlier.post("/api/v1/auth/registration/", {
                "username": "owner", "email": ACCOUNT, "password1": PASSWORD, "password2": PASSWORD,
            })
        self.assertEqual(response.status_code, 201, response.content)
        user = User.objects.get(username="owner")
        earlier.force_login(user)
        reauthenticate(earlier, PASSWORD)
        with self.captureOnCommitCallbacks(execute=True):
            earlier.post("/accounts/email/", {"email": SECOND, "action_add": ""})
        key = EmailConfirmationHMAC(EmailAddress.objects.get(user=user, email=SECOND)).key
        response = APIClient().post("/api/v1/auth/registration/verify-email/", {"key": key})
        self.assertEqual(response.status_code, 200, response.content)
        self.assertTrue(EmailAddress.objects.get(user=user, email=SECOND).verified)
        PersonalAccessToken.generate(user, "earlier")
        Token.objects.get_or_create(user=user)
        self.assertEqual(earlier.get("/api/v1/auth/me/").status_code, 200)

        self._reset(ACCOUNT)

        self.assertIn(earlier.get("/api/v1/auth/me/").status_code, (401, 403))
        self.assertFalse(user.personal_access_tokens.exists())
        self.assertFalse(Token.objects.filter(user=user).exists())
        self.assertEqual(self._methods(user), ({ACCOUNT}, 0))
        self.assertIsNone(self._link(SECOND))
        response = APIClient().post(LOGIN_URL, {"username": ACCOUNT, "password": NEW_PASSWORD})
        self.assertEqual(response.status_code, 200, response.content)

    def test_confirmed_additions_and_providers_go(self):
        user = self._account()
        other = User.objects.create_user(username="other", email="other@one.example")
        EmailAddress.objects.create(user=other, email=other.email, verified=True, primary=True)
        SocialAccount.objects.create(user=other, provider="github", uid="uid-7319.59")
        self._reset(ACCOUNT)
        self.assertEqual(self._methods(user), ({ACCOUNT}, 0))
        self.assertEqual(self._methods(other), ({other.email}, 1))
        # A reset is not a confirmation: the address stays as it was.
        row = EmailAddress.objects.get(user=user)
        self.assertEqual((row.verified, row.primary), (False, True))

    def test_the_account_email_is_told_which_providers_were_disconnected(self):
        self._account()
        uid, token = self._link(ACCOUNT)
        mail.outbox = []
        self.assertEqual(self._redeem(uid, token).status_code, 200)
        told = [m for m in mail.outbox if "were disconnected" in m.body]
        self.assertEqual([m.to for m in told], [[ACCOUNT]])
        self.assertIn("- GitHub", told[0].body)
        self.assertNotIn("uid-7319.58", told[0].body)
        self.assertFalse([m for m in mail.outbox if "still connected" in m.body])

    def test_no_disconnect_notice_when_providers_are_kept(self):
        self._account()
        uid, token = self._link(SECOND)
        mail.outbox = []
        self.assertEqual(self._redeem(uid, token).status_code, 200)
        self.assertFalse([m for m in mail.outbox if "were disconnected" in m.body])

    def test_a_waiting_email_change_is_withdrawn(self):
        user = self._account()
        pending = EmailAddress.objects.create(user=user, email="next@one.example", verified=False, primary=False)
        User.objects.filter(pk=user.pk).update(pending_email_address=pending)
        self._reset(ACCOUNT)
        user.refresh_from_db()
        self.assertIsNone(user.pending_email_address_id)
        self.assertEqual(self._methods(user), ({ACCOUNT}, 0))

    def test_every_confirmation_mode(self):
        for mode in ("mandatory", "optional", "none"):
            with self.subTest(mode=mode), override_settings(ACCOUNT_EMAIL_VERIFICATION=mode):
                User.objects.all().delete()
                cache.clear()
                user = self._account()
                self._reset(ACCOUNT)
                self.assertEqual(self._methods(user), ({ACCOUNT}, 0))

    def test_a_confirmed_account_keeps_everything(self):
        user = self._account(confirmed=True)
        for address in (ACCOUNT, SECOND):
            with self.subTest(address=address):
                cache.clear()
                self._reset(address)
                self.assertEqual(self._methods(user), ({ACCOUNT, SECOND}, 1))

    def test_a_reset_through_another_confirmed_address_keeps_everything(self):
        user = self._account()
        self._reset(SECOND)
        self.assertEqual(self._methods(user), ({ACCOUNT, SECOND}, 1))
        user.refresh_from_db()
        self.assertTrue(user.check_password(NEW_PASSWORD))

    def test_a_first_password_through_another_confirmed_address_keeps_everything(self):
        user = self._account(password=None)
        self._reset(SECOND)
        self.assertEqual(self._methods(user), ({ACCOUNT, SECOND}, 1))

    def test_the_html_pages_apply_the_same_rule(self):
        for address, expected in ((SECOND, ({ACCOUNT, SECOND}, 1)), (ACCOUNT, ({ACCOUNT}, 0))):
            with self.subTest(address=address), override_settings(ROOT_URLCONF="accounts.tests.allauth_reset_urls"):
                User.objects.all().delete()
                cache.clear()
                user = self._account()
                uid, token = self._link(address, url="/accounts/password/reset/")
                self.assertEqual(_redeem_via_allauth_html_page(uid, token, NEW_PASSWORD).status_code, 302)
                self.assertEqual(self._methods(user), expected)

    def test_a_route_that_cannot_tell_the_address_counts_as_the_account_email(self):
        user = self._account()
        password_reset.send(sender=User, request=None, user=user)
        self.assertEqual(self._methods(user), ({ACCOUNT}, 0))

    def test_the_signal_leaves_a_reset_that_a_form_finalized(self):
        user = self._account()
        mark_reset_notice_handled(user)
        password_reset.send(sender=User, request=None, user=user)
        self.assertEqual(self._methods(user), ({ACCOUNT, SECOND}, 1))

    def test_the_default_of_finalize_is_the_account_email(self):
        user = self._account()
        credentials.finalize_password_reset(user)
        self.assertEqual(self._methods(user), ({ACCOUNT}, 0))

    def test_an_account_with_no_email_keeps_everything(self):
        user = self._account(email="")
        credentials.finalize_password_reset(user)
        self.assertEqual(self._methods(user), ({SECOND}, 1))

    def test_a_confirmation_after_the_user_was_loaded_counts(self):
        user = self._account()
        EmailAddress.objects.filter(user=user, email=ACCOUNT).update(verified=True)
        credentials.finalize_password_reset(user)
        self.assertEqual(self._methods(user), ({ACCOUNT, SECOND}, 1))

    def test_an_account_without_a_row_for_its_email_gets_a_primary_one(self):
        """An administrator-made account has no row until something creates it."""
        user = self._account()
        EmailAddress.objects.filter(user=user, email=ACCOUNT).delete()
        EmailAddress.objects.filter(user=user).update(primary=True)
        credentials.finalize_password_reset(user)
        row = EmailAddress.objects.get(user=user)
        self.assertEqual((row.email, row.verified, row.primary), (ACCOUNT, False, True))

    def test_two_rows_for_the_account_email_keep_the_primary_one_primary(self):
        """Rows that differ in letter case can exist side by side; one may already be primary."""
        user = self._account()
        EmailAddress.objects.filter(user=user, email=ACCOUNT).delete()
        EmailAddress.objects.create(user=user, email="Owner@One.Example", verified=False, primary=False)
        EmailAddress.objects.create(user=user, email=ACCOUNT, verified=False, primary=True)
        credentials.finalize_password_reset(user)
        self.assertEqual(
            list(EmailAddress.objects.filter(user=user, primary=True).values_list("email", flat=True)), [ACCOUNT]
        )
        self.assertFalse(EmailAddress.objects.filter(user=user, email=SECOND).exists())

    def test_an_address_only_the_database_calls_equal_does_not_count(self):
        # U+017F is matched by "s" in some case foldings and is another mailbox.
        user = self._account(email="sam@one.example")
        EmailAddress.objects.filter(user=user, email=SECOND).update(email="\u017fam@one.example")
        credentials.finalize_password_reset(user)
        self.assertEqual(self._methods(user), ({"sam@one.example"}, 0))

    def test_methods_added_again_stay_once_the_account_email_is_confirmed(self):
        user = self._account()
        self._reset(ACCOUNT)
        EmailAddress.objects.filter(user=user).update(verified=True)
        EmailAddress.objects.create(user=user, email=SECOND, verified=True, primary=False)
        SocialAccount.objects.create(user=user, provider="github", uid="uid-7319.58")
        cache.clear()
        self._reset(ACCOUNT)
        self.assertEqual(self._methods(user), ({ACCOUNT, SECOND}, 1))

    def test_a_link_made_by_allauth_still_works(self):
        user = self._account()
        token = EmailAwarePasswordResetTokenGenerator().make_token(user)
        self.assertEqual(self._redeem(user_pk_to_url_str(user), token).status_code, 200)
        self.assertEqual(self._methods(user), ({ACCOUNT}, 0))

    def test_a_link_stops_working_when_its_address_is_no_longer_confirmed(self):
        user = self._account()
        uid, token = self._link(SECOND)
        EmailAddress.objects.filter(user=user, email=SECOND).update(verified=False)
        self.assertEqual(self._redeem(uid, token).status_code, 400)

    def test_a_link_works_once(self):
        self._account()
        for address in (SECOND, ACCOUNT):
            with self.subTest(address=address):
                cache.clear()
                uid, token = self._link(address)
                self.assertEqual(self._redeem(uid, token).status_code, 200)
                self.assertEqual(self._redeem(uid, token, "AnotherPass9876").status_code, 400)

    def test_absent_input_is_never_a_valid_token(self):
        user = self._account()
        self.assertFalse(default_token_generator.check_token(user, None))
        self.assertFalse(default_token_generator.check_token(user, ""))
        self.assertFalse(default_token_generator.check_token(None, "token"))

    def test_an_unrecognized_token_counts_as_the_account_email(self):
        user = self._account()
        other = AddressBoundTokenGenerator(SECOND).make_token(user)
        self.assertFalse(link_went_to_account_email(user, other))
        for token in (default_token_generator.make_token(user), None, "", "not-a-token"):
            with self.subTest(token=token):
                self.assertTrue(link_went_to_account_email(user, token))

    def _mail(self, address):
        """``{recipient: (uid, token)}`` for every link a reset request for *address* sends."""
        mail.outbox = []
        with self.captureOnCommitCallbacks(execute=True):
            APIClient().post(RESET_URL, {"email": address})
        return [
            (message.to[0], *re.search(r"/reset-password/([0-9A-Za-z]+)/([0-9a-z]+-[0-9a-f]+)", message.body).groups())
            for message in mail.outbox
        ]

    def test_letter_case_does_not_change_which_address_a_link_went_to(self):
        """The link carries the typed address, the account its stored one."""
        for stored, typed in (
            (ACCOUNT, ACCOUNT.upper()),
            ("Owner@One.Example", ACCOUNT),
            ("Owner@One.Example", "oWNER@one.example"),
        ):
            with self.subTest(stored=stored, typed=typed):
                User.objects.all().delete()
                cache.clear()
                user = self._account(email=stored)
                [(_, uid, token)] = self._mail(typed)
                self.assertEqual(self._redeem(uid, token).status_code, 200)
                addresses, providers = self._methods(user)
                # allauth may add its own lowercase row next to one with capitals.
                self.assertEqual(({address.lower() for address in addresses}, providers), ({ACCOUNT}, 0))
        for typed in (SECOND.upper(), "Second@Two.example"):
            with self.subTest(typed=typed):
                User.objects.all().delete()
                cache.clear()
                user = self._account()
                [(_, uid, token)] = self._mail(typed)
                self.assertEqual(self._redeem(uid, token).status_code, 200)
                self.assertEqual(self._methods(user), ({ACCOUNT, SECOND}, 1))

    def test_an_account_email_with_capitals_and_no_row(self):
        user = self._account(email="Owner@One.Example")
        EmailAddress.objects.filter(user=user).exclude(email=SECOND).delete()
        [(_, uid, token)] = self._mail(ACCOUNT)
        self.assertEqual(self._redeem(uid, token).status_code, 200)
        self.assertEqual(self._methods(user), ({ACCOUNT}, 0))

    def test_one_request_that_mails_two_accounts(self):
        """The same typed address is the account email of one and a confirmed extra of the other."""
        user = self._account()
        other = User.objects.create_user(username="other", email="other@one.example", password=PASSWORD)
        EmailAddress.objects.create(user=other, email=other.email, verified=False, primary=True)
        EmailAddress.objects.create(user=other, email=ACCOUNT, verified=True, primary=False)
        SocialAccount.objects.create(user=other, provider="github", uid="uid-7319.59")
        links = self._mail(ACCOUNT)
        self.assertEqual({uid for _, uid, _ in links}, {user_pk_to_url_str(user), user_pk_to_url_str(other)})
        for _, uid, token in links:
            self.assertEqual(self._redeem(uid, token).status_code, 200)
        self.assertEqual(self._methods(user), ({ACCOUNT}, 0))
        self.assertEqual(self._methods(other), ({other.email, ACCOUNT}, 1))

    def test_an_administrator_or_operator_password_keeps_them(self):
        """Neither says who holds the account email, so those routes are unchanged."""
        for helper in (
            credentials.require_password_change_after_admin_set,
            credentials.revoke_credentials_after_operator_reset,
        ):
            with self.subTest(helper=helper.__name__):
                User.objects.all().delete()
                user = self._account()
                helper(user)
                self.assertEqual(self._methods(user), ({ACCOUNT, SECOND}, 1))
