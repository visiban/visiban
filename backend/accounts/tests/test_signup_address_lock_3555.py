"""Account creations and email changes for one address run one after the other (#3555).

Each path checks that the address is free and then writes it. The PostgreSQL
tests hold the address's signup lock, start a creation or an email change,
prove that it waits, create an account with the address and release. The
request must then give the answer it gives when the account existed from the
start.
"""
import json
import threading
from unittest import mock

from allauth.account.models import EmailAddress, EmailConfirmationHMAC
from allauth.socialaccount.models import SocialAccount
from django.core.cache import cache
from django.core.mail import EmailMessage
from django.db import IntegrityError, connection, transaction
from django.db import connections as _conns
from django.test import Client, SimpleTestCase, TestCase, TransactionTestCase, override_settings

from accounts import signup_lock
from accounts.adapter import PENDING_INVITE_SESSION_KEY, SocialRegistrationAdapter
from accounts.models import InviteLink, SiteSetting, User
from accounts.signup_lock import lock_signup_email, lock_submitted_signup_email
from accounts.tests.email_change_helpers import PasswordConfirmingAPIClient, reauthenticate
from accounts.tests.social_signup_helpers import (
    FRONTEND, callback, gitlab_payload, make_admin, provider_settings, set_mode, site_invite,
)
from accounts.validators import EMAIL_TAKEN_MESSAGE
from boards.tests.lock_wait import assert_blocked_on_lock

ADDRESS = "maya@example.com"
WAIT = 20
REGISTER = "/api/v1/auth/registration/"
ADMIN_USERS = "/api/v1/admin/users/"
PASSWORD = "Correct-horse-battery-9"  # gitleaks:allow -- test-only fixture password
IN_USE = {"email": ["User is already registered with this e-mail address."]}


def _post(client, url, body):
    return client.post(url, json.dumps(body), content_type="application/json")


class LockKeyTests(SimpleTestCase):
    def test_case_and_outer_spaces_do_not_matter(self):
        self.assertEqual(signup_lock._lock_key(" Maya@Example.com "), signup_lock._lock_key(ADDRESS))

    def test_an_address_and_its_lowercase_form_have_one_key(self):
        address = "\u212aim@example.com"  # Kelvin sign
        self.assertEqual(signup_lock._lock_key(address), signup_lock._lock_key(address.lower()))

    def test_another_address_has_another_key(self):
        self.assertNotEqual(signup_lock._lock_key("maya+1@example.com"), signup_lock._lock_key(ADDRESS))

    def test_a_lone_surrogate_has_a_key(self):
        self.assertIsInstance(signup_lock._lock_key("\ud800@example.com"), int)


class LockCallTests(TestCase):
    def _keys(self, call):
        with mock.patch.object(signup_lock, "connection") as fake:
            fake.vendor = "postgresql"
            fake.in_atomic_block = True
            call()
            execute = fake.cursor.return_value.__enter__.return_value.execute
            return [args.args[1][0] for args in execute.call_args_list]

    def test_several_addresses_are_locked_once_each_in_one_order(self):
        forward = self._keys(lambda: lock_signup_email("a@example.com", "b@example.com", "A@example.com"))
        backward = self._keys(lambda: lock_signup_email("b@example.com", "a@example.com"))
        self.assertEqual(len(forward), 2)
        self.assertEqual(forward, backward)

    def test_a_missing_or_malformed_address_locks_nothing(self):
        self.assertEqual(self._keys(lambda: lock_signup_email(None, "", "  ", 7, ["a@example.com"])), [])
        for body in (None, [], "text", {}, {"email": None}, {"email": {"a": 1}}, {"username": None}):
            self.assertEqual(self._keys(lambda body=body: lock_submitted_signup_email(body)), [])

    def test_a_submitted_username_is_locked_with_the_address(self):
        body = {"email": ADDRESS, "username": "maya"}
        self.assertEqual(
            self._keys(lambda: lock_submitted_signup_email(body)),
            self._keys(lambda: lock_signup_email("maya", ADDRESS)),
        )

    def test_another_database_locks_nothing(self):
        with mock.patch.object(signup_lock, "connection") as fake:
            fake.vendor = "sqlite"
            fake.in_atomic_block = True
            lock_signup_email(ADDRESS)
            fake.cursor.assert_not_called()


class LockNeedsTransactionTests(TransactionTestCase):
    def test_a_call_outside_a_transaction_is_an_error(self):
        with self.assertRaises(transaction.TransactionManagementError):
            lock_signup_email(ADDRESS)


class HtmlSignupMailTests(TransactionTestCase):
    """The form's mail is sent once the account is committed and the lock is released."""

    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        set_mode(SiteSetting.RegistrationMode.OPEN)

    def _sign_up(self, send):
        with mock.patch.object(EmailMessage, "send", send):
            return self.client.post(
                "/accounts/signup/",
                {"username": "maya", "email": ADDRESS, "password1": PASSWORD, "password2": PASSWORD},
            )

    def test_mail_is_sent_outside_the_transaction(self):
        in_transaction = []
        response = self._sign_up(lambda message, **kwargs: in_transaction.append(connection.in_atomic_block))
        self.assertEqual(response.status_code, 302)
        self.assertTrue(in_transaction)
        self.assertNotIn(True, in_transaction)

    def test_a_failed_send_keeps_the_account(self):
        def fail(message, **kwargs):
            raise OSError("mail server is down")

        self.assertEqual(self._sign_up(fail).status_code, 302)
        self.assertTrue(User.objects.filter(email=ADDRESS).exists())


class AddressLockTestCase(TransactionTestCase):
    def setUp(self):
        if connection.vendor != "postgresql":
            self.skipTest("Advisory locks need PostgreSQL.")
        cache.clear()
        self.addCleanup(cache.clear)
        set_mode(SiteSetting.RegistrationMode.OPEN)

    def _start(self, request):
        result = {}

        def run():
            try:
                result["response"] = request()
            finally:
                _conns.close_all()

        thread = threading.Thread(target=run)
        thread.start()
        return thread, result

    def _create_while_waiting(self, request, *, while_waiting=None):
        """Run *request*, and create an account for ADDRESS while it waits for the lock."""
        with transaction.atomic():
            lock_signup_email(ADDRESS.upper())
            thread, result = self._start(request)
            assert_blocked_on_lock(self, thread, "the request did not wait for the address")
            if while_waiting is not None:
                while_waiting()
            User.objects.create_user(username="earlier", email=ADDRESS)
        thread.join(WAIT)
        self.assertFalse(thread.is_alive())
        self.assertEqual(User.objects.filter(email__iexact=ADDRESS).count(), 1)
        return result["response"]


@provider_settings
class SignupWaitsForTheAddressTests(AddressLockTestCase):
    @staticmethod
    def _registration(**extra):
        return {"username": "maya", "email": ADDRESS, "password1": PASSWORD, "password2": PASSWORD, **extra}

    def test_registration(self):
        response = self._create_while_waiting(lambda: _post(Client(), REGISTER, self._registration()))
        self.assertEqual((response.status_code, response.json()), (400, IN_USE))

    def test_registration_under_mandatory_verification_keeps_its_one_answer(self):
        with override_settings(ACCOUNT_EMAIL_VERIFICATION="mandatory"):
            response = self._create_while_waiting(lambda: _post(Client(), REGISTER, self._registration()))
        self.assertEqual(response.status_code, 201)

    def test_invite_registration_waits_before_it_locks_the_invite(self):
        link, raw = site_invite()
        set_mode(SiteSetting.RegistrationMode.INVITE_ONLY)

        def invite_is_free():
            InviteLink.objects.select_for_update(nowait=True).get(pk=link.pk)

        response = self._create_while_waiting(
            lambda: _post(Client(), REGISTER, self._registration(invite_token=raw)),
            while_waiting=invite_is_free,
        )
        self.assertEqual((response.status_code, response.json()), (400, IN_USE))
        link.refresh_from_db()
        self.assertEqual(link.use_count, 0)

    def test_html_signup_form(self):
        response = self._create_while_waiting(lambda: Client().post(
            "/accounts/signup/",
            {"username": "maya", "email": ADDRESS, "password1": PASSWORD, "password2": PASSWORD},
        ))
        self.assertEqual(response.status_code, 200)

    def test_provider_callback(self):
        payload = {"sub": "42", "email": ADDRESS, "email_verified": True, "given_name": "Maya"}
        response = self._create_while_waiting(lambda: callback(Client(), "google", payload))
        self.assertEqual(response["Location"], f"{FRONTEND}?auth_error=account_exists&provider=google")
        self.assertFalse(SocialAccount.objects.exists())

    def test_administrator(self):
        client = Client()
        client.force_login(make_admin())
        response = self._create_while_waiting(
            lambda: _post(client, ADMIN_USERS, {"username": "maya", "email": ADDRESS, "password": PASSWORD})
        )
        self.assertEqual(response.status_code, 400, response.content)
        self.assertIn("email", response.json())

    def test_another_address_does_not_wait(self):
        with transaction.atomic():
            lock_signup_email("someone-else@example.com")
            thread, result = self._start(lambda: _post(Client(), REGISTER, self._registration()))
            thread.join(WAIT)
            self.assertFalse(thread.is_alive())
        self.assertEqual(result["response"].status_code, 201)

    def test_two_providers_reporting_one_address_create_one_account(self):
        google = {"sub": "42", "email": ADDRESS, "email_verified": True, "given_name": "Maya"}
        with transaction.atomic():
            lock_signup_email(ADDRESS)
            first, one = self._start(lambda: callback(Client(), "google", google))
            second, two = self._start(lambda: callback(Client(), "gitlab", gitlab_payload()))
            assert_blocked_on_lock(self, first, "the first callback did not wait")
            assert_blocked_on_lock(self, second, "the second callback did not wait")
        first.join(WAIT)
        second.join(WAIT)
        self.assertEqual(User.objects.filter(email__iexact=ADDRESS).count(), 1)
        self.assertEqual(SocialAccount.objects.count(), 1)
        created = [result["response"]["Location"] == FRONTEND for result in (one, two)]
        self.assertEqual(sorted(created), [False, True])


@provider_settings
class EmailChangeWaitsForTheAddressTests(AddressLockTestCase):
    """A user's own email change to an address waits for a sign-up with it."""

    CURRENT = "lee@example.com"
    ME = "/api/v1/auth/me/"
    MANAGE = "/accounts/email/"

    def setUp(self):
        super().setUp()
        self.user = User.objects.create_user(username="lee", email=self.CURRENT, password=PASSWORD)
        EmailAddress.objects.create(user=self.user, email=self.CURRENT, verified=True, primary=True)

    def _change_while_waiting(self, request):
        """The change waits for the address before it locks the user row, then writes nothing."""

        def user_row_is_free():
            User.objects.select_for_update(nowait=True).get(pk=self.user.pk)

        response = self._create_while_waiting(request, while_waiting=user_row_is_free)
        self.user.refresh_from_db()
        self.assertEqual(self.user.email, self.CURRENT)
        self.assertEqual(
            list(EmailAddress.objects.filter(user=self.user, primary=True).values_list("email", flat=True)),
            [self.CURRENT],
        )
        return response

    def _api_client(self):
        client = PasswordConfirmingAPIClient(password=PASSWORD)
        client.force_login(self.user)
        return client

    def _other_address(self, *, verified):
        return EmailAddress.objects.create(user=self.user, email=ADDRESS, verified=verified, primary=False)

    def _patch(self, client, email=ADDRESS, **extra):
        return client.patch(self.ME, {"email": email, **extra}, format="json")

    def assert_taken(self, response):
        self.assertEqual((response.status_code, response.json()), (400, {"email": [EMAIL_TAKEN_MESSAGE]}))

    def test_profile(self):
        client = self._api_client()
        self.assert_taken(
            self._change_while_waiting(lambda: self._patch(client, ADDRESS.upper(), display_name="Lee Two"))
        )
        # The whole request is refused, not only the address.
        self.assertNotEqual(self.user.display_name, "Lee Two")

    def test_profile_to_a_confirmed_address_under_mandatory_verification(self):
        self._other_address(verified=True)
        client = self._api_client()
        with override_settings(ACCOUNT_EMAIL_VERIFICATION="mandatory"):
            self.assert_taken(self._change_while_waiting(lambda: self._patch(client)))

    def test_confirming_a_pending_change(self):
        address = self._other_address(verified=False)
        User.objects.filter(pk=self.user.pk).update(pending_email_address=address)
        key = EmailConfirmationHMAC(address).key
        with override_settings(ACCOUNT_EMAIL_VERIFICATION="mandatory"):
            self._change_while_waiting(
                lambda: _post(Client(), f"{REGISTER}verify-email/", {"key": key})
            )
        # The account email stays, and the account keeps its pointer to the change.
        self.assertEqual(self.user.pending_email_address_id, address.pk)

    def test_make_primary(self):
        self._other_address(verified=True)
        client = Client()
        client.force_login(self.user)
        reauthenticate(client, PASSWORD)
        response = self._change_while_waiting(
            lambda: client.post(self.MANAGE, {"email": ADDRESS, "action_primary": ""})
        )
        self.assertEqual(response.status_code, 302)

    def test_a_sign_up_waits_for_a_profile_change(self):
        client = self._api_client()
        body = {"username": "maya", "email": ADDRESS, "password1": PASSWORD, "password2": PASSWORD}
        with transaction.atomic():
            # Holding the user row stops the change after it has the address.
            User.objects.select_for_update().get(pk=self.user.pk)
            change, changed = self._start(lambda: self._patch(client))
            assert_blocked_on_lock(self, change, "the change did not wait for the user row")
            signup, signed_up = self._start(lambda: _post(Client(), REGISTER, body))
            assert_blocked_on_lock(self, signup, "the sign-up did not wait for the address")
        change.join(WAIT)
        signup.join(WAIT)
        self.assertEqual(changed["response"].status_code, 200)
        self.assertEqual((signed_up["response"].status_code, signed_up["response"].json()), (400, IN_USE))
        self.assertEqual(User.objects.get(email__iexact=ADDRESS), self.user)

    def test_another_field_does_not_wait(self):
        client = self._api_client()
        with transaction.atomic():
            lock_signup_email(ADDRESS, self.CURRENT)
            thread, result = self._start(
                lambda: client.patch(self.ME, {"display_name": "Lee Two"}, format="json")
            )
            thread.join(WAIT)
            self.assertFalse(thread.is_alive())
        self.assertEqual(result["response"].status_code, 200)


class MakePrimaryMailTests(TransactionTestCase):
    """allauth's own "email changed" mail is sent once the locks are released."""

    def test_mail_is_sent_outside_the_transaction(self):
        cache.clear()
        self.addCleanup(cache.clear)
        user = User.objects.create_user(username="lee", email="lee@example.com", password=PASSWORD)
        EmailAddress.objects.create(user=user, email="lee@example.com", verified=True, primary=True)
        EmailAddress.objects.create(user=user, email=ADDRESS, verified=True, primary=False)
        self.client.force_login(user)
        reauthenticate(self.client, PASSWORD)
        in_transaction = []

        def send(message, **kwargs):
            in_transaction.append(connection.in_atomic_block)

        with override_settings(ACCOUNT_EMAIL_NOTIFICATIONS=True), mock.patch.object(EmailMessage, "send", send):
            self.client.post("/accounts/email/", {"email": ADDRESS, "action_primary": ""})
        user.refresh_from_db()
        self.assertEqual(user.email, ADDRESS)
        # allauth's mail and the notice to the previous address.
        self.assertEqual(in_transaction, [False, False])


@provider_settings
class ProviderSignupIsOneStepTests(TransactionTestCase):
    """The user, the provider identity and the address are kept or rolled back together."""

    PAYLOAD = {"sub": "42", "email": ADDRESS, "email_verified": True, "given_name": "Maya"}

    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        set_mode(SiteSetting.RegistrationMode.OPEN)

    def test_a_first_sign_in_creates_the_account(self):
        self.assertEqual(callback(self.client, "google", self.PAYLOAD)["Location"], FRONTEND)
        self.assertEqual(SocialAccount.objects.get().user, User.objects.get(email=ADDRESS))

    def _with_link_made_after_the_checks(self, error):
        """Fail the identity insert, as a unique row written by another sign-up would."""
        with mock.patch.object(SocialAccount, "save", side_effect=error):
            return callback(Client(raise_request_exception=False), "google", self.PAYLOAD)

    def test_a_failed_identity_insert_leaves_no_user(self):
        response = self._with_link_made_after_the_checks(IntegrityError("duplicate key"))
        self.assertEqual(response.status_code, 500)
        self.assertFalse(User.objects.filter(email=ADDRESS).exists())

    def test_an_identity_linked_in_the_meantime_answers_oauth_failed(self):
        other = User.objects.create_user(username="other", email="other@example.com")
        SocialAccount.objects.create(user=other, provider="google", uid="42")
        # The callback looked the identity up before the other sign-up finished.
        with mock.patch("allauth.socialaccount.models.SocialLogin.lookup"):
            response = callback(self.client, "google", self.PAYLOAD)
        self.assertEqual(response["Location"], f"{FRONTEND}?auth_error=oauth_failed")
        self.assertFalse(User.objects.filter(email=ADDRESS).exists())

    def test_an_invite_stays_unused_and_pending_when_the_address_was_taken(self):
        link, raw = site_invite()
        set_mode(SiteSetting.RegistrationMode.INVITE_ONLY)
        session = self.client.session
        session[PENDING_INVITE_SESSION_KEY] = raw
        session.save()
        real = SocialRegistrationAdapter._lock_and_recheck_address

        def taken_first(adapter, request, sociallogin):
            User.objects.create_user(username="earlier", email=ADDRESS)
            return real(adapter, request, sociallogin)

        with mock.patch.object(SocialRegistrationAdapter, "_lock_and_recheck_address", taken_first):
            response = callback(self.client, "google", self.PAYLOAD)
        self.assertEqual(response["Location"], f"{FRONTEND}?auth_error=account_exists&provider=google")
        self.assertFalse(SocialAccount.objects.exists())
        link.refresh_from_db()
        self.assertEqual(link.use_count, 0)
        self.assertEqual(self.client.session[PENDING_INVITE_SESSION_KEY], raw)
