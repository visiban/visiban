"""Account creations for one email address run one after the other (#3555).

Each path checks that the address is free and then inserts. The PostgreSQL
tests hold the address's signup lock, start a creation, prove that it waits,
create an account with the address and release. The creation must then give the
answer it gives when the account existed from the start.
"""
import json
import threading
from unittest import mock

from allauth.socialaccount.models import SocialAccount
from django.core.cache import cache
from django.core.mail import EmailMessage
from django.db import connection, transaction
from django.db import connections as _conns
from django.test import Client, SimpleTestCase, TestCase, TransactionTestCase, override_settings

from accounts import signup_lock
from accounts.adapter import SocialRegistrationAdapter
from accounts.models import InviteLink, SiteSetting, User
from accounts.signup_lock import lock_signup_email, lock_submitted_signup_email
from accounts.tests.social_signup_helpers import (
    API, FRONTEND, callback, gitlab_payload, make_admin, set_mode, site_invite,
)
from accounts.tests.test_social_signup_welcome import IN_USE, PASSWORD, welcome_settings
from boards.tests.lock_wait import assert_blocked_on_lock

ADDRESS = "maya@example.com"
WAIT = 20
REGISTER = "/api/v1/auth/registration/"
ADMIN_USERS = "/api/v1/admin/users/"


def _post(client, url, body):
    return client.post(url, json.dumps(body), content_type="application/json")


class LockKeyTests(SimpleTestCase):
    def test_case_and_outer_spaces_do_not_matter(self):
        self.assertEqual(signup_lock._lock_key(" Maya@Example.com "), signup_lock._lock_key(ADDRESS))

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
        for body in (None, [], "text", {}, {"email": None}, {"email": {"a": 1}}):
            self.assertEqual(self._keys(lambda body=body: lock_submitted_signup_email(body)), [])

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


class CreateAccountNeedsACheckTests(SimpleTestCase):
    def test_a_missing_address_check_is_an_error(self):
        with self.assertRaises(TypeError):
            SocialRegistrationAdapter().create_account(None, None)


@welcome_settings
class SignupWaitsForTheAddressTests(TransactionTestCase):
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
            assert_blocked_on_lock(self, thread, "the creation did not wait for the address")
            if while_waiting is not None:
                while_waiting()
            User.objects.create_user(username="earlier", email=ADDRESS)
        thread.join(WAIT)
        self.assertFalse(thread.is_alive())
        self.assertEqual(User.objects.filter(email__iexact=ADDRESS).count(), 1)
        return result["response"]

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

    def test_welcome_step(self):
        client = Client()
        callback(client, "gitlab", gitlab_payload())
        body = {
            "signup_id": client.get(API).json()["signup_id"],
            "name": "Maya", "username": "maya", "email": ADDRESS,
        }
        response = self._create_while_waiting(lambda: _post(client, API, body))
        self.assertEqual((response.status_code, response.json()), (400, IN_USE))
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
        client = Client()
        callback(client, "gitlab", gitlab_payload())
        body = {
            "signup_id": client.get(API).json()["signup_id"],
            "name": "Maya", "username": "maya2", "email": ADDRESS,
        }
        with transaction.atomic():
            lock_signup_email(ADDRESS)
            first, one = self._start(lambda: callback(Client(), "google", google))
            second, two = self._start(lambda: _post(client, API, body))
            assert_blocked_on_lock(self, first, "the callback did not wait")
            assert_blocked_on_lock(self, second, "the Welcome step did not wait")
        first.join(WAIT)
        second.join(WAIT)
        self.assertEqual(User.objects.filter(email__iexact=ADDRESS).count(), 1)
        self.assertEqual(SocialAccount.objects.count(), 1)
        created = [one["response"]["Location"] == f"{FRONTEND}/?signed_up=1", two["response"].status_code == 201]
        self.assertEqual(sorted(created), [False, True])
