"""An address an account no longer uses keeps no ``EmailAddress`` row (#3343)."""
import importlib

import pytest
from allauth.account.models import EmailAddress, EmailConfirmationHMAC
from django.core import mail
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.test import TestCase, override_settings
from django.urls import reverse
from rest_framework.test import APIClient

from accounts import credentials
from accounts.email_change import reconcile_addresses_after_email_write
from accounts.models import User
from accounts.tests.email_change_helpers import PasswordConfirmingAPIClient
from accounts.tests.test_admin_user_form_concurrent_edits import (
    _PLAIN_STATIC,
    _ROW_VERSION_RE,
    _form_data,
)

PASSWORD = "Str0ng-pass-3343"
OLD = "old@example.com"
NEW = "new@example.com"

_migration = importlib.import_module(
    "accounts.migrations.0048_remove_stale_primary_email_addresses"
)


def _addresses(user):
    return set(
        EmailAddress.objects.filter(user=user).values_list("email", "primary", "verified")
    )


def _historical_apps():
    # Leaf state, as in test_data_migrations_executor_1987.
    loader = MigrationExecutor(connection).loader
    return loader.project_state(loader.graph.leaf_nodes()).apps


class DirectEmailWriteTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="ann_3343", email=OLD, password=PASSWORD)
        self.primary = EmailAddress.objects.create(
            user=self.user, email=OLD, primary=True, verified=True
        )

    def _patch_email(self, path, email):
        client = PasswordConfirmingAPIClient(password=PASSWORD)
        self.assertTrue(client.login(username="ann_3343", password=PASSWORD))
        with self.captureOnCommitCallbacks(execute=True):
            response = client.patch(path, {"email": email}, format="json")
        self.assertEqual(response.status_code, 200, response.content)

    def _reset_recipients(self, email):
        mail.outbox.clear()
        with self.captureOnCommitCallbacks(execute=True):
            response = APIClient().post(
                "/api/v1/auth/password/reset/", {"email": email}, format="json"
            )
        self.assertEqual(response.status_code, 200)
        return [m for m in mail.outbox if "/reset-password/" in m.body]

    @override_settings(ACCOUNT_EMAIL_VERIFICATION="optional")
    def test_profile_change_ends_reset_by_old_address(self):
        for path in ("/api/v1/auth/me/", "/api/v1/auth/user/"):
            with self.subTest(path=path):
                User.objects.filter(pk=self.user.pk).update(email=OLD)
                EmailAddress.objects.filter(user=self.user).delete()
                EmailAddress.objects.create(
                    user=self.user, email=OLD, primary=True, verified=True
                )
                self._patch_email(path, NEW)
                self.assertFalse(
                    EmailAddress.objects.filter(user=self.user, email=OLD).exists()
                )
                self.assertEqual(self._reset_recipients(OLD), [])
                sent = self._reset_recipients(NEW)
                self.assertEqual([m.to for m in sent], [[NEW]])

    @override_settings(ACCOUNT_EMAIL_VERIFICATION="optional")
    def test_successive_changes_leave_only_the_last_address(self):
        self._patch_email("/api/v1/auth/me/", "second@example.com")
        self._reset_recipients("second@example.com")  # allauth adds the row here
        self._patch_email("/api/v1/auth/me/", NEW)
        self.assertEqual(self._reset_recipients("second@example.com"), [])
        self.assertFalse(
            EmailAddress.objects.filter(user=self.user).exclude(email=NEW).exists()
        )

    @override_settings(ACCOUNT_EMAIL_VERIFICATION="optional")
    def test_clearing_the_email_removes_the_row(self):
        self._patch_email("/api/v1/auth/me/", "")
        self.assertEqual(_addresses(self.user), set())

    @_PLAIN_STATIC
    def test_django_admin_change_is_covered(self):
        admin = User.objects.create_superuser("root_3343", "root@example.com", PASSWORD)
        self.client.force_login(admin)
        url = reverse("admin:accounts_user_change", args=[self.user.pk])
        version = _ROW_VERSION_RE.search(self.client.get(url).content.decode()).group(1)
        response = self.client.post(url, _form_data(self.user, email=NEW, row_version=version))
        self.assertEqual(response.status_code, 302)
        self.user.refresh_from_db()
        self.assertEqual(self.user.email, NEW)
        self.assertFalse(EmailAddress.objects.filter(user=self.user, email=OLD).exists())

    def test_change_without_a_transaction_or_update_fields(self):
        self.user.email = NEW
        self.user.save()
        self.assertEqual(_addresses(self.user), {(NEW, True, False)})

    @override_settings(ACCOUNT_EMAIL_VERIFICATION="optional")
    def test_confirming_a_secondary_address_keeps_the_account_email(self):
        self._patch_email("/api/v1/auth/me/", "New@Example.com")
        self.assertEqual(_addresses(self.user), {(NEW, True, False)})
        client = APIClient()
        client.force_login(self.user)
        # The page's own "Add" action, which asks for the password first, then
        # the link in the mail it sends.
        client.post("/accounts/reauthenticate/", {"password": PASSWORD})
        response = client.post(
            "/accounts/email/", {"action_add": "", "email": "second@example.com"}
        )
        self.assertEqual(response.status_code, 302)
        second = EmailAddress.objects.get(user=self.user, email="second@example.com")
        response = APIClient().post(
            "/api/v1/auth/registration/verify-email/",
            {"key": EmailConfirmationHMAC(second).key},
            format="json",
        )
        self.assertEqual(response.status_code, 200)
        self.user.refresh_from_db()
        self.assertEqual(self.user.email.lower(), NEW)
        self.assertEqual(
            _addresses(self.user),
            {(NEW, True, False), ("second@example.com", False, True)},
        )

    @override_settings(ACCOUNT_EMAIL_VERIFICATION="optional")
    def test_setting_a_password_keeps_the_new_address(self):
        self._patch_email("/api/v1/auth/me/", NEW)
        self.user.refresh_from_db()
        credentials.finalize_password_change(self.user)
        self.assertEqual(_addresses(self.user), {(NEW, True, False)})
        self.assertEqual([m.to for m in self._reset_recipients(NEW)], [[NEW]])

    @override_settings(ACCOUNT_EMAIL_VERIFICATION="optional")
    def test_sign_in_by_the_new_address(self):
        self._patch_email("/api/v1/auth/me/", NEW)
        response = APIClient().post(
            "/api/v1/auth/login/", {"email": NEW, "password": PASSWORD}, format="json"
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(_addresses(self.user), {(NEW, True, False)})

    def test_overlapping_saves_follow_the_stored_email(self):
        """The save reconciled last is not always the one written last."""
        User.objects.filter(pk=self.user.pk).update(email=NEW)
        self.user.email = "overtaken@example.com"
        reconcile_addresses_after_email_write(self.user, OLD)
        self.assertEqual(_addresses(self.user), {(NEW, True, False)})

    def test_existing_row_for_the_new_address_becomes_primary(self):
        EmailAddress.objects.create(user=self.user, email=NEW, primary=False, verified=True)
        EmailAddress.objects.create(
            user=self.user, email="other@example.com", primary=False, verified=True
        )
        self.user.email = NEW
        self.user.save(update_fields=["email"])
        self.assertEqual(
            _addresses(self.user),
            {(NEW, True, True), ("other@example.com", False, True)},
        )

    def test_pending_change_is_withdrawn(self):
        pending = EmailAddress.objects.create(
            user=self.user, email="pending@example.com", primary=False, verified=False
        )
        self.user.pending_email_address = pending
        self.user.save(update_fields=["pending_email_address"])
        self.user.email = NEW
        self.user.save(update_fields=["email"])
        self.user.refresh_from_db()
        self.assertIsNone(self.user.pending_email_address_id)
        self.assertFalse(EmailAddress.objects.filter(pk=pending.pk).exists())

    def test_allauth_make_primary_keeps_the_other_address(self):
        other = EmailAddress.objects.create(user=self.user, email=NEW, primary=False, verified=True)
        other.set_as_primary()
        self.user.refresh_from_db()
        self.assertEqual(self.user.email, NEW)
        self.assertEqual(_addresses(self.user), {(NEW, True, True), (OLD, False, True)})

    def test_allauth_make_primary_drops_an_unconfirmed_previous_address(self):
        EmailAddress.objects.filter(pk=self.primary.pk).update(verified=False)
        other = EmailAddress.objects.create(user=self.user, email=NEW, primary=False, verified=True)
        other.set_as_primary()
        self.assertEqual(_addresses(self.user), {(NEW, True, True)})

    @override_settings(ACCOUNT_EMAIL_VERIFICATION="mandatory")
    def test_confirmed_change_drops_a_previous_address_that_was_never_primary(self):
        EmailAddress.objects.filter(pk=self.primary.pk).update(primary=False, verified=False)
        self._patch_email("/api/v1/auth/me/", NEW)
        self.user.refresh_from_db()
        key = EmailConfirmationHMAC(self.user.pending_email_address).key
        response = APIClient().post(
            "/api/v1/auth/registration/verify-email/", {"key": key}, format="json"
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(_addresses(self.user), {(NEW, True, True)})

    def test_case_only_change_and_unrelated_save_keep_the_row(self):
        self.user.email = OLD.upper()
        self.user.save(update_fields=["email"])
        self.user.first_name = "Ann"
        self.user.save()
        self.assertEqual(_addresses(self.user), {(OLD, True, True)})

    @override_settings(ACCOUNT_EMAIL_VERIFICATION="mandatory")
    def test_switching_to_a_confirmed_address_drops_the_old_one(self):
        EmailAddress.objects.create(user=self.user, email=NEW, primary=False, verified=True)
        self._patch_email("/api/v1/auth/me/", NEW)
        self.user.refresh_from_db()
        self.assertEqual(self.user.email, NEW)
        self.assertEqual(_addresses(self.user), {(NEW, True, True)})


@pytest.mark.migrations
class StaleAddressMigrationTests(TestCase):
    def _user(self, name, email, *rows):
        user = User.objects.create_user(username=name, email=email, password=PASSWORD)
        for address, primary, verified in rows:
            EmailAddress.objects.create(
                user=user, email=address, primary=primary, verified=verified
            )
        return user

    def _run(self):
        _migration.remove_stale_email_addresses(_historical_apps(), None)

    def test_out_of_date_primary_and_unconfirmed_rows_removed(self):
        user = self._user(
            "stale_3343",
            NEW,
            (OLD, True, True),
            ("between@example.com", False, False),
            (NEW, False, False),
            ("confirmed@example.com", False, True),
        )
        pending = EmailAddress.objects.create(
            user=user, email="pending@example.com", primary=False, verified=False
        )
        User.objects.filter(pk=user.pk).update(pending_email_address=pending)
        expected = {(NEW, True, False), ("confirmed@example.com", False, True)}
        for _ in range(2):
            self._run()
            self.assertEqual(_addresses(user), expected)
            user.refresh_from_db()
            self.assertIsNone(user.pending_email_address_id)

    def test_unconfirmed_row_without_any_primary_removed(self):
        """The shape allauth leaves on an account created without address rows."""
        user = self._user("noprim_3343", NEW, (OLD, False, False))
        both = self._user("both_3343", "b@example.com", ("a@example.com", False, False), ("b@example.com", False, False))
        self._run()
        self.assertEqual(_addresses(user), {(NEW, True, False)})
        self.assertEqual(_addresses(both), {("b@example.com", True, False)})

    def test_account_email_without_a_row_gets_an_unconfirmed_primary(self):
        user = self._user(
            "norow_3343", "New@Example.com", (OLD, True, True), ("confirmed@example.com", False, True)
        )
        for _ in range(2):
            self._run()
            self.assertEqual(
                _addresses(user), {(NEW, True, False), ("confirmed@example.com", False, True)}
            )

    def test_blank_account_email_removes_the_primary(self):
        user = self._user("blank_3343", "", (OLD, True, True))
        self._run()
        self.assertEqual(_addresses(user), set())

    def test_matching_accounts_untouched(self):
        rows = {("mixed@example.com", True, True), ("extra@example.com", False, False)}
        user = self._user("fine_3343", "Mixed@Example.com", *rows)
        lone = self._user("lone_3343", "lone@example.com", ("lone@example.com", False, False))
        accented = self._user("accent_3343", "JÖRG@example.com", ("jörg@example.com", True, True))
        self._user("no_rows_3343", "none@example.com")
        self._run()
        self.assertEqual(_addresses(user), rows)
        self.assertEqual(_addresses(lone), {("lone@example.com", False, False)})
        self.assertEqual(_addresses(accented), {("jörg@example.com", True, True)})

    def test_wildcard_characters_are_literal(self):
        user = self._user("wild_3343", "a_b@example.com", ("axb@example.com", True, True))
        self._run()
        self.assertEqual(_addresses(user), {("a_b@example.com", True, False)})
