"""Asking for a confirmation link again, and how often one is sent (#3647)."""
import re
import threading
import time
from unittest import mock

from allauth.account.models import EmailAddress
from django.core import mail
from django.core.cache import cache
from django.test import Client, SimpleTestCase, TestCase, override_settings
from rest_framework.test import APIClient

from accounts import confirmation_mail
from accounts.models import User

RESEND = "/api/v1/auth/registration/resend-email/"
REGISTER = "/api/v1/auth/registration/"
LOGIN = "/api/v1/auth/login/"
VERIFY = "/api/v1/auth/registration/verify-email/"
PASSWORD = "Pw-3647.long-enough"  # gitleaks:allow -- test-only fixture password, not a credential
EMAIL = "kim3647@example.com"


@override_settings(ACCOUNT_EMAIL_VERIFICATION="mandatory", NOTIFICATION_EMAIL_ASYNC=False)
class ResendTestCase(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.user = User.objects.create_user(username="kim3647", email=EMAIL, password=PASSWORD)

    def row(self, *, user=None, email=EMAIL, verified=False, primary=True):
        return EmailAddress.objects.create(
            user=user or self.user, email=email, verified=verified, primary=primary
        )

    def resend(self, email=EMAIL):
        response = APIClient().post(RESEND, {"email": email}, format="json")
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json(), {"detail": "ok"})
        return response

    def login(self):
        return APIClient().post(LOGIN, {"username": "kim3647", "password": PASSWORD}, format="json")

    def register(self, email=EMAIL):
        with self.captureOnCommitCallbacks(execute=True):
            response = Client().post(
                REGISTER, {"email": email, "password1": PASSWORD, "password2": PASSWORD},
                content_type="application/json",
            )
        self.assertEqual(response.status_code, 201, response.content)
        return response

    def assertMailed(self, *recipients):
        self.assertEqual([m.to for m in mail.outbox], [[r] for r in recipients])

    def pass_time(self, seconds):
        """Move allauth's rate-limit clock forward."""
        now = time.time() + seconds
        patcher = mock.patch("allauth.core.internal.ratelimit.time.time", return_value=now)
        patcher.start()
        self.addCleanup(patcher.stop)


class ResendTests(ResendTestCase):
    def test_an_unconfirmed_address_is_sent_a_working_link(self):
        self.row()
        self.resend()
        self.assertMailed(EMAIL)
        key = re.search(r"/confirm-email/([\w:\-]+)", mail.outbox[0].body).group(1)
        self.assertEqual(APIClient().post(VERIFY, {"key": key}, format="json").status_code, 200)
        self.assertEqual(self.login().status_code, 200)

    def test_letter_case_does_not_matter(self):
        self.row()
        self.resend(EMAIL.upper())
        self.assertMailed(EMAIL)

    def test_an_account_email_without_a_row_gets_one_and_a_link(self):
        User.objects.filter(pk=self.user.pk).update(email=EMAIL.title())
        self.resend()
        self.assertMailed(EMAIL)
        row = EmailAddress.objects.get(user=self.user)
        self.assertEqual((row.email, row.verified), (EMAIL, False))

    def test_the_account_whose_email_it_is_comes_first(self):
        other = User.objects.create_user(username="lee3647", email="lee3647@example.com", password=PASSWORD)
        self.row(user=other, primary=False)
        self.assertEqual(confirmation_mail.address_to_confirm(EMAIL).user_id, self.user.pk)

    def test_an_added_address_waiting_for_confirmation_is_sent_a_link(self):
        added = "added3647@example.com"
        self.row(email=added, primary=False)
        self.resend(added)
        self.assertMailed(added)

    def test_addresses_with_nothing_to_confirm_are_sent_nothing(self):
        inactive = User.objects.create_user(username="off3647", email="off3647@example.com", password=PASSWORD)
        User.objects.filter(pk=inactive.pk).update(is_active=False)
        no_row = User.objects.create_user(username="off2-3647", email="off2-3647@example.com", password=PASSWORD)
        User.objects.filter(pk=no_row.pk).update(is_active=False)
        self.row(user=inactive, email=inactive.email)
        self.row(verified=True)
        rows = EmailAddress.objects.count()
        for email in (EMAIL, inactive.email, no_row.email, "nobody3647@example.com"):
            with self.subTest(email=email):
                self.resend(email)
                self.assertEqual(mail.outbox, [])
        self.assertEqual(EmailAddress.objects.count(), rows)

    def test_an_address_confirmed_on_another_account_is_sent_nothing(self):
        other = User.objects.create_user(username="lee3647", email="lee3647@example.com", password=PASSWORD)
        self.row(user=other, verified=True, primary=False)
        self.resend()
        self.assertEqual(mail.outbox, [])

    def test_an_absent_address_finds_nothing(self):
        User.objects.create_user(username="blank3647", email="", password=PASSWORD)
        for email in (None, "", "  "):
            with self.subTest(email=email):
                self.assertIsNone(confirmation_mail.address_to_confirm(email))
        self.assertEqual(APIClient().post(RESEND, {}, format="json").status_code, 400)

    def test_the_account_is_read_again_before_a_row_is_added(self):
        moved = User.objects.get(pk=self.user.pk)
        moved.email = "moved3647@example.com"
        off = User.objects.get(pk=self.user.pk)
        off.is_active = False
        for locked in (moved, off):
            with self.subTest(email=locked.email, active=locked.is_active), mock.patch(
                "accounts.credentials.lock_user_row", return_value=locked
            ):
                self.assertIsNone(confirmation_mail.address_to_confirm(EMAIL))
        with mock.patch("accounts.credentials.lock_user_row", side_effect=User.DoesNotExist):
            self.assertIsNone(confirmation_mail.address_to_confirm(EMAIL))
        self.assertFalse(EmailAddress.objects.exists())

    def test_a_mail_failure_gives_the_same_answer_and_logs_no_address(self):
        self.row()
        with mock.patch(
            "django.core.mail.message.EmailMessage.send", side_effect=OSError(EMAIL)
        ) as send, self.assertLogs("accounts.confirmation_mail", "WARNING") as logs:
            self.resend()
        self.assertTrue(send.called)
        self.assertNotIn(EMAIL, "".join(logs.output))

    @override_settings(NOTIFICATION_EMAIL_TIMEOUT=7)
    def test_the_mail_has_a_socket_timeout(self):
        self.row()
        with mock.patch("accounts.adapter.get_connection", wraps=mail.get_connection) as get_connection:
            self.resend()
        get_connection.assert_called_once_with(timeout=7)
        self.assertMailed(EMAIL)

    def test_it_works_in_every_confirmation_mode(self):
        self.row()
        for mode in ("optional", "none", "mandatory"):
            with self.subTest(mode=mode), override_settings(ACCOUNT_EMAIL_VERIFICATION=mode):
                cache.clear()
                mail.outbox.clear()
                self.resend()
                self.assertMailed(EMAIL)


class LimitTests(ResendTestCase):
    def test_one_link_per_cooldown_with_the_same_answer(self):
        self.row()
        for email in (EMAIL, EMAIL.upper(), EMAIL):
            self.resend(email)
        self.assertMailed(EMAIL)
        self.assertEqual(confirmation_mail.cooldown_seconds(), 180)
        self.pass_time(181)
        self.resend()
        self.assertMailed(EMAIL, EMAIL)

    def test_an_address_with_nothing_to_send_uses_up_no_allowance(self):
        self.resend("new3647@example.com")
        self.assertTrue(confirmation_mail.claim_resend("new3647@example.com"))

    @override_settings(ACCOUNT_EMAIL_CONFIRMATION_COOLDOWN=0)
    def test_the_hourly_allowance(self):
        self.row()
        for _ in range(confirmation_mail.LINKS_PER_HOUR + 2):
            self.resend()
        self.assertEqual(len(mail.outbox), confirmation_mail.LINKS_PER_HOUR)

    def test_the_sign_in_link_and_new_account_mail_have_their_own_allowance(self):
        self.row()
        self.resend()
        self.register()  # in use: allauth's "already exists" mail
        self.assertEqual(self.login().status_code, 400)
        self.assertMailed(EMAIL, EMAIL, EMAIL)
        self.assertIn("/confirm-email/", mail.outbox[2].body)

    @override_settings(ACCOUNT_EMAIL_CONFIRMATION_COOLDOWN=0)
    def test_a_sign_in_gets_a_link_after_the_allowance_for_anyone_is_used(self):
        self.row()
        for _ in range(confirmation_mail.LINKS_PER_HOUR):
            self.resend()
        mail.outbox.clear()
        first, second = self.register(), self.register("free3647@example.com")
        self.assertEqual(first.json(), second.json())
        self.assertMailed("free3647@example.com")
        mail.outbox.clear()
        for _ in range(confirmation_mail.LINKS_PER_HOUR + 1):
            self.assertEqual(self.login().status_code, 400)
        self.assertEqual(len(mail.outbox), confirmation_mail.LINKS_PER_HOUR)

    def test_the_resend_leaves_allauths_own_allowance_alone(self):
        from allauth.account.internal.flows.email_verification import (
            consume_email_verification_rate_limit,
        )

        self.row()
        self.resend()
        self.assertEqual(self.login().status_code, 400)
        request = mock.Mock(method="POST")
        self.assertTrue(consume_email_verification_rate_limit(request, EMAIL))
        self.assertFalse(consume_email_verification_rate_limit(request, EMAIL))


class RefusalCodeTests(ResendTestCase):
    def test_the_login_refusal_has_a_string_code(self):
        response = self.login()
        self.assertEqual(response.status_code, 400)
        self.assertEqual(
            response.json(),
            {"non_field_errors": ["E-mail is not verified."], "code": "email_unverified"},
        )

    def test_other_refusals_have_no_code(self):
        for body in ({"username": "kim3647", "password": "wrong"}, {"username": "kim3647"}, []):
            with self.subTest(body=body):
                response = APIClient().post(LOGIN, body, format="json")
                self.assertEqual(response.status_code, 400)
                self.assertNotIn("code", response.json())

    def test_registration_has_the_code_only_without_a_session(self):
        expected = {"detail": "Verification e-mail sent.", "code": "email_unverified"}
        self.assertEqual(self.register("new3647@example.com").json(), expected)
        self.assertEqual(self.register(EMAIL).json(), expected)
        with override_settings(ACCOUNT_EMAIL_VERIFICATION="optional"):
            self.assertEqual(set(self.register("other3647@example.com").json()), {"key"})


class QueueTests(SimpleTestCase):
    def test_the_answer_does_not_wait_for_the_work(self):
        started, release, done = threading.Event(), threading.Event(), threading.Event()

        def work(email):
            started.set()
            release.wait(10)
            done.set()

        with mock.patch.object(confirmation_mail, "resend_link", side_effect=work):
            confirmation_mail.queue_resend(EMAIL)
            self.assertTrue(started.wait(10))
            self.assertFalse(done.is_set())
            release.set()
            self.assertTrue(done.wait(10))
            for thread in threading.enumerate():
                if thread.name == "visiban-confirmation-mail":
                    thread.join(10)

    def test_a_request_over_the_limit_in_flight_is_dropped_and_logged(self):
        slots = threading.BoundedSemaphore(1)
        slots.acquire()
        with mock.patch.object(confirmation_mail, "_resend_slots", slots), mock.patch.object(
            confirmation_mail, "resend_link"
        ) as resend_link, self.assertLogs("accounts.confirmation_mail", "WARNING") as logs:
            confirmation_mail.queue_resend(EMAIL)
        resend_link.assert_not_called()
        self.assertNotIn(EMAIL, "".join(logs.output))

    def test_a_thread_that_cannot_start_gives_its_slot_back(self):
        slots = threading.BoundedSemaphore(1)
        with mock.patch.object(confirmation_mail, "_resend_slots", slots), mock.patch(
            "accounts.confirmation_mail.threading.Thread.start", side_effect=RuntimeError
        ), self.assertLogs("accounts.confirmation_mail", "WARNING"):
            confirmation_mail.queue_resend(EMAIL)
        self.assertTrue(slots.acquire(blocking=False))
