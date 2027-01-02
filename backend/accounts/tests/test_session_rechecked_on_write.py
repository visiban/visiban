"""A provider link or an address is written only while the session still matches the account.

``accounts.credentials.lock_session_user`` compares the session with the stored
row under the user row lock, in the transaction that writes the link or the
address. Each test commits a password reset after the request was authenticated
and before it writes.
"""

import threading
from unittest import mock

from allauth.account.internal.flows.login import record_authentication
from allauth.account.models import EmailAddress
from allauth.socialaccount.models import SocialAccount
from django.contrib.auth import HASH_SESSION_KEY
from django.contrib.auth.models import AnonymousUser
from django.contrib.sessions.backends.db import SessionStore
from django.core import mail
from django.core.cache import cache
from django.db import connection, transaction
from django.db import connections as _conns
from django.test import Client, RequestFactory, TestCase, TransactionTestCase, override_settings

from accounts import adapter, credentials
from accounts.models import User
from accounts.serializers import UserSerializer
from accounts.tests.email_change_helpers import reauthenticate
from accounts.tests.social_signup_helpers import FRONTEND, callback
from accounts.tests.test_social_signup_welcome import welcome_settings
from boards.tests.lock_wait import assert_blocked_on_lock

ACCOUNT = "owner@one.example"
SECOND = "second@two.example"
ME = "/api/v1/auth/me/"
EMAIL_PAGE = "/accounts/email/"
PASSWORD = "pass12345678"  # gitleaks:allow -- test-only fixture password
NEW_PASSWORD = "NewPassword9876"  # gitleaks:allow -- test-only fixture password
GOOGLE = {"sub": "42", "email": "owner@provider.example", "email_verified": True}
MODES = ("mandatory", "optional", "none")


def _account(password=PASSWORD):
    user = User.objects.create_user(username="owner", email=ACCOUNT, password=password)
    EmailAddress.objects.create(user=user, email=ACCOUNT, verified=True, primary=True)
    return user


def _reset(user):
    with transaction.atomic():
        locked = credentials.lock_user_row(user)
        first_password = not locked.has_usable_password()
        locked.set_password(NEW_PASSWORD)
        locked.save(update_fields=["password"])
        credentials.finalize_password_reset(locked, first_password=first_password)


def _signed_in(user, *, provider=None):
    client = Client()
    client.force_login(user)
    if provider is None:
        reauthenticate(client, PASSWORD)
    else:
        request = RequestFactory().get("/")
        request.session, request.user = client.session, user
        record_authentication(request, user, "socialaccount", provider=provider, uid="uid-7319.58")
        request.session.save()
    return client


def _before(target, name, action):
    """Run *action* once, just before ``target.name`` is called."""
    original, done = getattr(target, name), []

    def run(*args, **kwargs):
        if not done:
            done.append(True)
            action()
        return original(*args, **kwargs)

    return mock.patch.object(target, name, run)


@welcome_settings
class WriteAfterAResetTests(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)

    def _addresses(self, user):
        return set(EmailAddress.objects.filter(user=user).values_list("email", "verified", "primary"))

    def _connect(self, client):
        return callback(client, "google", GOOGLE, process="connect")

    def test_a_provider_is_not_linked(self):
        user = _account()
        client = _signed_in(user)
        with _before(adapter, "_connect_target", lambda: _reset(user)):
            response = self._connect(client)
        self.assertEqual(response["Location"], FRONTEND)
        self.assertFalse(SocialAccount.objects.exists())

    def test_a_provider_is_not_linked_once_a_forced_change_is_due(self):
        user = _account()
        client = _signed_in(user)
        due = User.objects.filter(pk=user.pk)
        with _before(adapter, "_connect_target", lambda: due.update(must_change_password=True)):
            response = self._connect(client)
        self.assertEqual(response["Location"], FRONTEND)
        self.assertFalse(SocialAccount.objects.exists())

    def test_a_provider_is_linked_while_the_session_holds(self):
        user = _account()
        response = self._connect(_signed_in(user))
        self.assertIn("connected=google", response["Location"])
        self.assertEqual(SocialAccount.objects.get().user_id, user.pk)

    def test_an_address_is_not_added(self):
        user = _account()
        client = _signed_in(user)
        with _before(credentials, "session_recently_authenticated", lambda: _reset(user)):
            with self.captureOnCommitCallbacks(execute=True):
                response = client.post(EMAIL_PAGE, {"email": SECOND, "action_add": ""})
        self.assertEqual(response["Location"], EMAIL_PAGE)
        self.assertEqual(self._addresses(user), {(ACCOUNT, True, True)})
        self.assertEqual([m for m in mail.outbox if m.to == [SECOND]], [])
        # The session has ended, so the page asks for a sign-in.
        self.assertIn("login", client.get(EMAIL_PAGE)["Location"])

    def test_an_address_is_not_made_primary(self):
        user = _account()
        EmailAddress.objects.create(user=user, email=SECOND, verified=True, primary=False)
        client = _signed_in(user)
        with _before(credentials, "session_recently_authenticated", lambda: _reset(user)):
            client.post(EMAIL_PAGE, {"email": SECOND, "action_primary": ""})
        user.refresh_from_db()
        self.assertEqual(user.email, ACCOUNT)
        self.assertEqual(self._addresses(user), {(ACCOUNT, True, True), (SECOND, True, False)})

    def test_the_email_of_an_account_without_a_password_is_not_changed(self):
        user = _account(password=None)
        SocialAccount.objects.create(user=user, provider="google", uid="uid-7319.58")
        original = credentials.email_change_requires_recent_login

        for mode, email in [*((mode, SECOND) for mode in MODES), ("optional", "")]:
            with self.subTest(mode=mode, email=email), override_settings(ACCOUNT_EMAIL_VERIFICATION=mode):
                User.objects.filter(pk=user.pk).update(password="!none")
                user.refresh_from_db()
                client = _signed_in(user, provider="google")

                def check_then_reset(*args):
                    refused = original(*args)
                    _reset(user)
                    return refused

                with mock.patch.object(credentials, "email_change_requires_recent_login", check_then_reset):
                    response = client.patch(ME, {"email": email}, content_type="application/json")
                self.assertIn(response.status_code, (401, 403), response.content)
                user.refresh_from_db()
                self.assertEqual((user.email, user.pending_email_address_id), (ACCOUNT, None))
                self.assertEqual(self._addresses(user), {(ACCOUNT, True, True)})

    def test_the_email_of_an_account_without_a_password_is_changed_while_the_session_holds(self):
        user = _account(password=None)
        SocialAccount.objects.create(user=user, provider="google", uid="uid-7319.58")
        with override_settings(ACCOUNT_EMAIL_VERIFICATION="optional"):
            response = _signed_in(user, provider="google").patch(
                ME, {"email": SECOND}, content_type="application/json"
            )
        self.assertEqual(response.status_code, 200, response.content)
        user.refresh_from_db()
        self.assertEqual(user.email, SECOND)


class SerializerWithoutARequestTests(TestCase):
    def test_server_code_changes_the_email_with_no_session_to_check(self):
        """No HTTP request reaches this: every view passes its request to the serializer."""
        user = _account(password=None)
        serializer = UserSerializer(user, data={"email": SECOND}, partial=True)
        with override_settings(ACCOUNT_EMAIL_VERIFICATION="optional"):
            serializer.is_valid(raise_exception=True)
            serializer.save()
        user.refresh_from_db()
        self.assertEqual(user.email, SECOND)


class LockSessionUserTests(TestCase):
    def setUp(self):
        self.user = _account()

    def _request(self):
        request = RequestFactory().get("/")
        request.user = self.user
        request.session = SessionStore()
        request.session[HASH_SESSION_KEY] = self.user.get_session_auth_hash()
        return request

    def test_a_matching_session_returns_the_stored_row(self):
        self.assertEqual(credentials.lock_session_user(self._request()), self.user)

    def test_an_absent_input_returns_none(self):
        self.assertIsNone(credentials.lock_session_user(None))
        for name, change in {
            "session": lambda r: delattr(r, "session"),
            "session is None": lambda r: setattr(r, "session", None),
            "user": lambda r: delattr(r, "user"),
            "signed-in user": lambda r: setattr(r, "user", AnonymousUser()),
            "hash": lambda r: r.session.pop(HASH_SESSION_KEY),
            "empty hash": lambda r: r.session.update({HASH_SESSION_KEY: ""}),
        }.items():
            with self.subTest(missing=name):
                request = self._request()
                change(request)
                self.assertIsNone(credentials.lock_session_user(request))

    def test_a_changed_inactive_or_deleted_account_returns_none(self):
        stored = User.objects.filter(pk=self.user.pk)
        for change in (
            lambda: stored.update(password="!changed"),
            lambda: stored.update(is_active=False),
            stored.delete,
        ):
            with self.subTest(), transaction.atomic():
                request = self._request()
                change()
                # ``request.user`` read again after the change makes no difference.
                request.user = stored.first() or self.user
                self.assertIsNone(credentials.lock_session_user(request))
                transaction.set_rollback(True)


@welcome_settings
class WriteWaitsForTheResetTests(TransactionTestCase):
    def setUp(self):
        if connection.vendor != "postgresql":
            self.skipTest("Row locks need PostgreSQL.")
        cache.clear()
        self.addCleanup(cache.clear)

    def _during_a_reset(self, user, request):
        """Send *request* while a reset holds the user row, and return its response."""
        result = {}

        def run():
            try:
                result["response"] = request()
            finally:
                _conns.close_all()

        with transaction.atomic():
            credentials.lock_user_row(user)
            thread = threading.Thread(target=run)
            thread.start()
            assert_blocked_on_lock(self, thread, "the write did not wait for the user row")
            _reset(user)
        thread.join(20)
        self.assertFalse(thread.is_alive())
        return result["response"]

    def test_a_provider_link_waits_and_is_refused(self):
        user = _account()
        client = _signed_in(user)
        response = self._during_a_reset(
            user, lambda: callback(client, "google", GOOGLE, process="connect")
        )
        self.assertEqual(response["Location"], FRONTEND)
        self.assertFalse(SocialAccount.objects.exists())

    def test_an_added_address_waits_and_is_refused(self):
        user = _account()
        client = _signed_in(user)
        self._during_a_reset(
            user, lambda: client.post(EMAIL_PAGE, {"email": SECOND, "action_add": ""})
        )
        self.assertEqual(list(EmailAddress.objects.values_list("email", flat=True)), [ACCOUNT])

    def test_an_email_change_waits_and_is_refused(self):
        user = _account(password=None)
        SocialAccount.objects.create(user=user, provider="google", uid="uid-7319.58")
        client = _signed_in(user, provider="google")
        with override_settings(ACCOUNT_EMAIL_VERIFICATION="optional"):
            response = self._during_a_reset(
                user, lambda: client.patch(ME, {"email": SECOND}, content_type="application/json")
            )
        self.assertIn(response.status_code, (401, 403))
        user.refresh_from_db()
        self.assertEqual(user.email, ACCOUNT)
