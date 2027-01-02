"""Where and when confirmation mail is sent, and what a failed send leaves behind (#3647)."""
import threading
from unittest import mock

from django.contrib import admin
from django.core import mail
from django.core.mail import EmailMessage
from django.test import SimpleTestCase, TestCase, override_settings

from accounts import confirmation_mail
from accounts.models import SiteSetting, User
from accounts.tests.test_confirmation_resend_3647 import EMAIL, ResendTestCase
from accounts.tests.test_require_email_confirmation_setting_3647 import (
    SEND_LINK,
    Base,
    site_setting_decides,
)
from visiban.mail import DatabaseAwareEmailBackend, database_released_while_sending


class RegistrationMailTests(ResendTestCase):
    def test_both_registration_answers_hand_their_mail_over(self):
        for email, subject in (("new3647@example.com", "new account"), (EMAIL, "address in use")):
            with self.subTest(subject), mock.patch.object(
                confirmation_mail, "queue_registration_mail"
            ) as queue:
                mail.outbox.clear()
                self.register(email)
                queue.assert_called_once()
                self.assertEqual(mail.outbox, [])
                queue.call_args.args[0]()
                self.assertMailed(email)

    def test_a_failed_send_is_logged_without_the_address(self):
        with mock.patch(
            "django.core.mail.message.EmailMultiAlternatives.send", side_effect=OSError(EMAIL)
        ), mock.patch(
            "django.core.mail.message.EmailMessage.send", side_effect=OSError(EMAIL)
        ), self.assertLogs("accounts.adapter", "WARNING") as logs:
            self.register(EMAIL)
        self.assertNotIn(EMAIL, "".join(logs.output))

    @override_settings(ACCOUNT_EMAIL_VERIFICATION="optional")
    def test_without_required_confirmation_it_stays_in_the_request(self):
        with mock.patch.object(confirmation_mail, "queue_registration_mail") as queue:
            self.register("new3647@example.com")
        queue.assert_not_called()
        self.assertMailed("new3647@example.com")


@override_settings(NOTIFICATION_EMAIL_ASYNC=True)
class RegistrationMailThreadTests(SimpleTestCase):
    def test_the_answer_does_not_wait_for_the_send(self):
        release, done = threading.Event(), threading.Event()

        def deliver():
            release.wait(10)
            done.set()

        confirmation_mail.queue_registration_mail(deliver)
        self.assertFalse(done.is_set())
        release.set()
        self.assertTrue(done.wait(10))
        for thread in threading.enumerate():
            if thread.name == "visiban-confirmation-mail":
                thread.join(10)


class DatabaseReleaseTests(SimpleTestCase):
    def send(self, *, in_atomic_block):
        database = mock.Mock(in_atomic_block=in_atomic_block)
        seen = []
        backend = mock.Mock()
        backend.send_messages.side_effect = lambda messages: seen.append(database.close.called)
        config = mock.Mock(source="database", timeout=5, from_email="")
        with mock.patch("visiban.mail.resolve_email_config", return_value=config), mock.patch(
            "visiban.mail.build_smtp_backend", return_value=backend
        ), mock.patch("visiban.mail.connections.all", return_value=[database]):
            DatabaseAwareEmailBackend().send_messages([EmailMessage(to=[EMAIL])])
        return seen

    def test_the_connection_is_closed_before_the_send_only_when_asked(self):
        self.assertEqual(self.send(in_atomic_block=False), [False])
        with database_released_while_sending():
            self.assertEqual(self.send(in_atomic_block=False), [True])
            self.assertEqual(self.send(in_atomic_block=True), [False])

    def test_both_background_sends_ask(self):
        from visiban.mail import _release_database

        asked = []
        with override_settings(NOTIFICATION_EMAIL_ASYNC=False):
            confirmation_mail.queue_registration_mail(lambda: asked.append(_release_database.get()))
        with mock.patch.object(confirmation_mail, "address_to_confirm"), mock.patch.object(
            confirmation_mail, "claim_resend", return_value=True
        ), mock.patch.object(
            confirmation_mail,
            "send_link",
            side_effect=lambda *a: asked.append(_release_database.get()),
        ):
            confirmation_mail.resend_link(EMAIL)
        self.assertEqual(asked, [True, True])


@site_setting_decides
class UnsentLinkTests(Base, TestCase):
    def fail_to_send(self):
        with mock.patch("accounts.admin_views.send_link", side_effect=OSError), self.assertLogs(
            "accounts.admin_views", "WARNING"
        ):
            self.assertEqual(self.client.post(SEND_LINK).status_code, 502)

    def recorded(self):
        return SiteSetting.objects.get(pk=1).email_confirmation_requested_by

    def test_a_new_request_is_cleared(self):
        self.fail_to_send()
        self.assertIsNone(self.recorded())

    @override_settings(ACCOUNT_EMAIL_CONFIRMATION_COOLDOWN=0)
    def test_an_earlier_request_stays(self):
        other = User.objects.create_superuser("two3647", "two3647@example.com", "Pw-3647.x-enough")
        for earlier in (self.admin.pk, other.pk):
            with self.subTest(own=earlier == self.admin.pk):
                SiteSetting.objects.update_or_create(
                    pk=1, defaults={"email_confirmation_requested_by": earlier}
                )
                self.fail_to_send()
                self.assertEqual(self.recorded(), earlier)


class DjangoAdminFormInputTests(TestCase):
    def test_a_refused_change_is_not_saved_without_the_form(self):
        model_admin = admin.site._registry[SiteSetting]
        root = User.objects.create_superuser(username="form_root", password="pw", email="form_root@example.com")
        request = mock.Mock(user=root)
        with mock.patch("accounts.admin.change_refusal", return_value="Refused."), self.assertRaises(
            AttributeError
        ):
            model_admin.save_model(
                request, SiteSetting(require_email_confirmation=True), form=None, change=False
            )
        self.assertFalse(SiteSetting.objects.filter(require_email_confirmation=True).exists())
