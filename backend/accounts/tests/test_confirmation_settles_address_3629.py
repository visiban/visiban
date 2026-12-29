"""An address confirmation settles the account under the address lock (#3629).

A confirmation that writes the account email checks the address and writes it in
one short transaction, then allauth reports it. An address in use answers 409
and leaves everything as it was, so the link works once the address is free.
"""
from unittest import mock

from allauth.account.models import EmailAddress, EmailConfirmationHMAC
from allauth.account.signals import email_confirmed
from django.core import mail
from django.contrib import messages
from django.core.cache import cache
from django.db import connection, transaction
from django.test import Client, RequestFactory, TestCase, TransactionTestCase, override_settings
from rest_framework.test import APIClient

from accounts.adapter import RegistrationAdapter
from accounts.email_change import confirmation_would_collide, get_pending_email
from accounts.models import User
from accounts.tests.test_signup_address_lock_3555 import ADDRESS, REGISTER, AddressLockTestCase, _post
from accounts.views import EMAIL_IN_USE_MESSAGE
from boards.tests.lock_wait import assert_blocked_on_lock

VERIFY = f"{REGISTER}verify-email/"
CURRENT = "lee@example.com"
IN_USE = {"detail": EMAIL_IN_USE_MESSAGE, "code": "email_in_use"}


def _account(*, tracked):
    """An account with a pending change to ADDRESS, or one whose first address is ADDRESS."""
    user = User.objects.create_user(username="lee", email=CURRENT if tracked else "")
    if tracked:
        EmailAddress.objects.create(user=user, email=CURRENT, verified=True, primary=True)
    address = EmailAddress.objects.create(user=user, email=ADDRESS)
    if tracked:
        User.objects.filter(pk=user.pk).update(pending_email_address=address)
        user.refresh_from_db()
    return user, address


def _confirm(address):
    return APIClient().post(VERIFY, {"key": EmailConfirmationHMAC(address).key}, format="json")


def _state(user):
    user.refresh_from_db()
    rows = set(EmailAddress.objects.filter(user=user).values_list("email", "primary", "verified"))
    return user.email, get_pending_email(user), rows


class _Confirmed:
    """Records each ``email_confirmed`` and whether a transaction was open."""

    def __init__(self, test):
        self.calls = []
        email_confirmed.connect(self._record, weak=False, dispatch_uid="test-3629")
        test.addCleanup(email_confirmed.disconnect, dispatch_uid="test-3629")

    def _record(self, sender, **kwargs):
        self.calls.append(connection.in_atomic_block)


@override_settings(ACCOUNT_EMAIL_VERIFICATION="mandatory")
class ConfirmationTests(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.confirmed = _Confirmed(self)

    def _take(self, *emails):
        self.other = User.objects.create_user(username="earlier", email=ADDRESS)

    def _assert_refused(self, response, user, before):
        self.assertEqual((response.status_code, response.json()), (409, IN_USE))
        self.assertEqual(_state(user), before)
        self.assertEqual(self.confirmed.calls, [])
        self.assertEqual(mail.outbox, [])

    def test_address_taken_after_the_first_check(self):
        for tracked in (True, False):
            with self.subTest(tracked=tracked):
                user, address = _account(tracked=tracked)
                before = _state(user)
                with (
                    self.captureOnCommitCallbacks(execute=True),
                    mock.patch("accounts.signup_lock.lock_signup_email", self._take),
                ):
                    response = _confirm(address)
                self._assert_refused(response, user, before)
                # The link still works once the address is free.
                self.other.delete()
                self.assertEqual(_confirm(address).status_code, 200)
                self.assertEqual(_state(user), (ADDRESS, None, {(ADDRESS, True, True)}))
                user.delete()
                self.confirmed.calls.clear()

    def test_first_address_already_in_use(self):
        user, address = _account(tracked=False)
        before = _state(user)
        self._take()
        self._assert_refused(_confirm(address), user, before)

    def test_first_address_used_as_a_username(self):
        user, address = _account(tracked=False)
        before = _state(user)
        User.objects.create_user(username=ADDRESS)
        self._assert_refused(_confirm(address), user, before)

    def test_address_confirmed_by_another_account_after_the_first_check(self):
        user, address = _account(tracked=False)
        before = _state(user)

        def confirm_elsewhere(*emails):
            other = User.objects.create_user(username="earlier")
            EmailAddress.objects.create(user=other, email=ADDRESS, verified=True)

        with mock.patch("accounts.signup_lock.lock_signup_email", confirm_elsewhere):
            response = _confirm(address)
        self._assert_refused(response, user, before)

    def test_confirmation_is_answered_and_reported_once(self):
        for tracked in (True, False):
            with self.subTest(tracked=tracked):
                user, address = _account(tracked=tracked)
                response = _confirm(address)
                self.assertEqual((response.status_code, response.json()), (200, {"detail": "ok"}))
                self.assertEqual(_state(user), (ADDRESS, None, {(ADDRESS, True, True)}))
                self.assertEqual(len(self.confirmed.calls), 1)
                # A link that was followed is used up.
                self.assertEqual(_confirm(address).status_code, 404)
                self.assertEqual(len(self.confirmed.calls), 1)
                user.delete()
                self.confirmed.calls.clear()

    def test_additional_address_may_match_an_unconfirmed_account_email(self):
        """It does not become the account email, so only allauth's own rule applies."""
        user = User.objects.create_user(username="lee", email=CURRENT)
        address = EmailAddress.objects.create(user=user, email=ADDRESS)
        self._take()
        self.assertEqual(_confirm(address).status_code, 200)
        self.assertEqual(_state(user)[0], CURRENT)

    def test_adapter_refusal_shows_the_failure_message(self):
        user, address = _account(tracked=False)
        self._take()
        request = RequestFactory().post(VERIFY)
        with mock.patch.object(RegistrationAdapter, "add_message") as add_message:
            confirmed = RegistrationAdapter().confirm_email(request, address)
        self.assertFalse(confirmed)
        add_message.assert_called_once_with(
            request,
            messages.ERROR,
            "account/messages/email_confirmation_failed.txt",
            {"email": ADDRESS},
        )

    def test_an_address_without_an_account_is_refused(self):
        self.assertTrue(confirmation_would_collide(EmailAddress(user=None, email=ADDRESS)))


@override_settings(ACCOUNT_EMAIL_VERIFICATION="mandatory")
class ReportOutsideTheTransactionTests(TransactionTestCase):
    def test_receivers_run_after_the_commit(self):
        cache.clear()
        self.addCleanup(cache.clear)
        confirmed = _Confirmed(self)
        for tracked in (True, False):
            with self.subTest(tracked=tracked):
                user, address = _account(tracked=tracked)
                self.assertEqual(_confirm(address).status_code, 200)
                self.assertEqual(confirmed.calls, [False])
                confirmed.calls.clear()
                user.delete()


@override_settings(ACCOUNT_EMAIL_VERIFICATION="mandatory")
class ConfirmationWaitsForTheAddressTests(AddressLockTestCase):
    def test_confirmation_waits_then_refuses_an_address_in_use(self):
        for tracked in (True, False):
            with self.subTest(tracked=tracked):
                user, address = _account(tracked=tracked)
                before = _state(user)
                key = EmailConfirmationHMAC(address).key

                def user_row_is_free(user=user):
                    User.objects.select_for_update(nowait=True).get(pk=user.pk)

                response = self._create_while_waiting(
                    lambda key=key: _post(Client(), VERIFY, {"key": key}),
                    while_waiting=user_row_is_free,
                )
                self.assertEqual((response.status_code, response.json()), (409, IN_USE))
                self.assertEqual(_state(user), before)
                User.objects.get(username="earlier").delete()
                self.assertEqual(_post(Client(), VERIFY, {"key": key}).status_code, 200)
                self.assertEqual(_state(user), (ADDRESS, None, {(ADDRESS, True, True)}))
                user.delete()

    def test_confirmation_waits_for_the_user_row(self):
        for tracked in (True, False):
            with self.subTest(tracked=tracked):
                user, address = _account(tracked=tracked)
                key = EmailConfirmationHMAC(address).key
                statements = []

                def record(execute, sql, params, many, context, statements=statements):
                    statements.append(sql)
                    return execute(sql, params, many, context)

                def confirm(key=key, record=record):
                    # ``connection`` is per thread, so this records only the request.
                    with connection.execute_wrapper(record):
                        return _post(Client(), VERIFY, {"key": key})

                with transaction.atomic():
                    User.objects.select_for_update().get(pk=user.pk)
                    thread, result = self._start(confirm)
                    assert_blocked_on_lock(self, thread, "the confirmation did not wait for the user row")
                    # The row lock comes straight after the address lock, so nothing
                    # is read or written under the address lock before the row is held.
                    self.assertIn("advisory", statements[-2])
                    self.assertIn(f'FROM "{User._meta.db_table}"', statements[-1])
                    self.assertIn("FOR UPDATE", statements[-1])
                    EmailAddress.objects.filter(pk=address.pk).delete()
                thread.join(10)
                self.assertFalse(thread.is_alive())
                self.assertEqual(result["response"].status_code, 404)
                self.assertFalse(EmailAddress.objects.filter(user=user, email=ADDRESS).exists())
                user.refresh_from_db()
                self.assertEqual(user.email, CURRENT if tracked else "")
                user.delete()
