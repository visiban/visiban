"""A link a site admin asked for turns "Require email confirmation" on (#3647).

Only a person opening a mailed link can do that (``RegistrationAdapter.confirm_email``),
only for the site admin who asked, and only while nobody has decided. A failure
never undoes the confirmation.
"""

import re
import threading
from unittest import skipUnless
from unittest.mock import patch

from allauth.account.models import EmailAddress, EmailConfirmationHMAC
from django.core import mail
from django.core.cache import cache
from django.db import DatabaseError, connection, connections, transaction
from django.test import TestCase, TransactionTestCase, override_settings
from rest_framework.test import APIClient

from accounts.email_confirmation_setting import turn_on_after_link
from accounts.models import AdminActionLog, SiteSetting, User
from accounts.sign_in_confirmation import account_email_is_confirmed, confirm_account_email
from boards.tests.lock_wait import assert_blocked_on_lock

SETTINGS = "/api/v1/admin/settings/"
SEND_LINK = "/api/v1/admin/settings/email-confirmation/send-link/"
VERIFY = "/api/v1/auth/registration/verify-email/"
PASSWORD = "Sup3rS3cr3t!xyz"
CONSOLE = "django.core.mail.backends.console.EmailBackend"

site_setting_decides = override_settings(ACCOUNT_EMAIL_VERIFICATION=None)


class Base:
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        SiteSetting.objects.all().delete()
        self.admin = User.objects.create_superuser("root3647", "Root3647@example.com", PASSWORD)
        self.client = APIClient()
        self.client.force_login(self.admin)

    def request_link(self):
        response = self.client.post(SEND_LINK)
        self.assertEqual(response.status_code, 200, response.content[:300])
        return self.key_for(self.admin)

    def key_for(self, user):
        address = EmailAddress.objects.get(user=user, email__iexact=user.email)
        return EmailConfirmationHMAC(address).key

    def open(self, key, expected=200):
        response = APIClient().post(VERIFY, {"key": key}, format="json")
        self.assertEqual(response.status_code, expected, response.content[:300])

    def row(self):
        return SiteSetting.objects.get(pk=1)

    def logged(self):
        return list(
            AdminActionLog.objects.filter(action__startswith="require_email_confirmation")
            .order_by("pk")
            .values_list("action", "actor_id", "source", "metadata")
        )

    def assert_confirmed_but(self, value):
        """The address is confirmed, and the setting still holds *value*."""
        self.assertTrue(account_email_is_confirmed(User.objects.get(pk=self.admin.pk)))
        self.assertIs(self.row().require_email_confirmation, value)
        self.assertNotIn("email_link", [entry[2] for entry in self.logged()])


@site_setting_decides
class TurnOnTests(Base, TestCase):
    def test_the_link_in_the_mail_turns_it_on(self):
        self.request_link()
        key = re.search(r"/confirm-email/([^/\s]+)", mail.outbox[0].body).group(1)
        self.open(key)
        self.assertIs(self.row().require_email_confirmation, True)
        self.assertEqual(self.logged(), [(
            "require_email_confirmation.enabled", self.admin.pk, "email_link",
            {"from": None, "to": True},
        )])
        body = self.client.get(SETTINGS).json()
        self.assertEqual(
            (body["email_confirmation_mode"], body["email_confirmation_source"]),
            ("mandatory", "stored"),
        )

    def test_off_before_the_link_is_opened_wins(self):
        key = self.request_link()
        response = self.client.patch(SETTINGS, {"require_email_confirmation": False}, format="json")
        self.assertEqual(response.status_code, 200)
        self.open(key)
        self.assert_confirmed_but(False)

    def test_nobody_asked(self):
        SiteSetting.get()
        EmailAddress.objects.create(user=self.admin, email="root3647@example.com", verified=False)
        self.open(self.key_for(self.admin))
        self.assert_confirmed_but(None)

    def test_somebody_else_asked(self):
        self.request_link()
        SiteSetting.objects.update(email_confirmation_requested_by=self.admin.pk + 1000)
        self.open(self.key_for(self.admin))
        self.assert_confirmed_but(None)

    def test_no_longer_a_site_admin(self):
        key = self.request_link()
        User.objects.filter(pk=self.admin.pk).update(is_site_admin=False, is_superuser=False)
        self.open(key)
        self.assert_confirmed_but(None)

    def test_a_deactivated_account(self):
        key = self.request_link()
        User.objects.filter(pk=self.admin.pk).update(is_active=False)
        APIClient().post(VERIFY, {"key": key}, format="json")
        self.assertIsNone(self.row().require_email_confirmation)

    def test_another_address_of_the_account(self):
        self.request_link()
        second = EmailAddress.objects.create(
            user=self.admin, email="second3647@example.com", verified=False
        )
        self.open(EmailConfirmationHMAC(second).key)
        self.assertIsNone(self.row().require_email_confirmation)

    def test_mail_stopped_working(self):
        key = self.request_link()
        with override_settings(EMAIL_BACKEND=CONSOLE):
            self.open(key)
        self.assert_confirmed_but(None)

    def test_demo_mode(self):
        key = self.request_link()
        address = EmailAddress.objects.get(user=self.admin)
        with override_settings(DEMO_MODE=True):
            # The demo fence refuses the request; the rule holds without it too.
            APIClient().post(VERIFY, {"key": key}, format="json")
            EmailAddress.objects.update(verified=True)
            self.assertIs(turn_on_after_link(address), False)
        self.assertIsNone(self.row().require_email_confirmation)

    def test_the_environment_decides(self):
        key = self.request_link()
        for mode in ("none", "optional", "mandatory"):
            with self.subTest(mode=mode), override_settings(ACCOUNT_EMAIL_VERIFICATION=mode):
                EmailAddress.objects.update(verified=False)
                self.open(key)
                self.assert_confirmed_but(None)

    def test_a_confirmation_without_a_link(self):
        """A provider, or an operator, proves nothing about mail."""
        self.request_link()
        self.assertIs(confirm_account_email(self.admin), True)
        self.assert_confirmed_but(None)

    def test_an_error_keeps_the_confirmation(self):
        key = self.request_link()
        with (
            patch(
                "accounts.email_confirmation_setting.record_site_setting_changes",
                side_effect=DatabaseError("root3647@example.com"),
            ),
            self.assertLogs("accounts.email_confirmation_setting", "WARNING") as logs,
        ):
            self.open(key)
        self.assertNotIn("@", logs.output[0])
        self.assert_confirmed_but(None)


@site_setting_decides
class ChangedAddressTests(Base, TransactionTestCase):
    """Real commits: the request is dropped once the change of address has committed."""

    def test_a_changed_account_email_drops_the_request(self):
        self.request_link()
        self.admin.email = "elsewhere3647@example.com"
        self.admin.save(update_fields=["email"])
        self.assertIsNone(self.row().email_confirmation_requested_by)
        status = self.client.get(f"{SETTINGS}email-confirmation/").json()
        self.assertFalse(status["link_requested"])
        address, _ = EmailAddress.objects.get_or_create(user=self.admin, email=self.admin.email)
        self.open(EmailConfirmationHMAC(address).key)
        self.assert_confirmed_but(None)

    def test_a_confirmed_email_change_drops_the_request(self):
        """The link that completes a change of address is not the link that was asked for."""
        SiteSetting.objects.get_or_create(pk=1)
        SiteSetting.objects.filter(pk=1).update(email_confirmation_requested_by=self.admin.pk)
        new = EmailAddress.objects.create(user=self.admin, email="new3647@example.com", verified=False)
        User.objects.filter(pk=self.admin.pk).update(pending_email_address=new)
        self.open(EmailConfirmationHMAC(new).key)
        self.admin.refresh_from_db()
        self.assertEqual(self.admin.email, "new3647@example.com")
        self.assertIsNone(self.row().email_confirmation_requested_by)
        self.assert_confirmed_but(None)

    def test_the_request_survives_other_changes(self):
        """A new spelling of the same address, another field, or another user's change."""
        self.request_link()
        self.admin.email = "ROOT3647@example.com"
        self.admin.display_name = "Root"
        self.admin.save()
        other = User.objects.create_user("other3647", "other3647@example.com", PASSWORD)
        other.email = "other3647b@example.com"
        other.save()
        self.assertEqual(self.row().email_confirmation_requested_by, self.admin.pk)


@skipUnless(connection.vendor == "postgresql", "row locks are only observable on PostgreSQL")
@site_setting_decides
class TurnOnRaceTests(Base, TransactionTestCase):
    def in_thread(self, target, *args):
        def run():
            try:
                target(*args)
            finally:
                connections.close_all()

        thread = threading.Thread(target=run)
        thread.start()
        return thread

    def test_a_manual_off_that_holds_the_row_wins(self):
        key = self.request_link()
        with transaction.atomic():
            setting = SiteSetting.objects.select_for_update().get(pk=1)
            opener = self.in_thread(self.open, key)
            assert_blocked_on_lock(self, opener, "the link must wait for the settings row")
            setting.require_email_confirmation = False
            setting.save(update_fields=["require_email_confirmation"])
        opener.join(30)
        self.assert_confirmed_but(False)

    def test_two_links_at_once_turn_it_on_once(self):
        # A used link finds nothing to confirm, so the two meet after confirming.
        self.request_link()
        EmailAddress.objects.update(verified=True)
        address = EmailAddress.objects.get(user=self.admin)
        results = []
        turn_on = lambda: results.append(turn_on_after_link(address))  # noqa: E731
        with transaction.atomic():
            SiteSetting.objects.select_for_update().get(pk=1)
            openers = [self.in_thread(turn_on) for _ in range(2)]
            for opener in openers:
                assert_blocked_on_lock(self, opener, "each link must wait for the settings row")
        for opener in openers:
            opener.join(30)
        self.assertEqual(sorted(results), [False, True])
        self.assertIs(self.row().require_email_confirmation, True)
        self.assertEqual(len(self.logged()), 1)
