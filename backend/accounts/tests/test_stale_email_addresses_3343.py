"""An address an account no longer uses keeps no ``EmailAddress`` row (#3343)."""
import importlib
from types import SimpleNamespace
from unittest import mock

import pytest
from allauth.account.models import EmailAddress, EmailConfirmationHMAC
from allauth.core.context import request_context
from allauth.socialaccount.internal.flows.login import complete_login
from django.contrib.messages.storage.fallback import FallbackStorage
from django.core import mail
from django.core.cache import cache
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.test import TestCase, override_settings
from django.urls import reverse
from rest_framework.test import APIClient

from accounts import credentials
from accounts.email_change import reconcile_addresses_after_email_write
from accounts.models import User
from accounts.tests.email_change_helpers import PasswordConfirmingAPIClient
from accounts.tests.provider_sign_in_helpers import link_identity
from accounts.tests.test_admin_user_form_concurrent_edits import (
    _PLAIN_STATIC,
    _ROW_VERSION_RE,
    _form_data,
)
from accounts.tests.test_social_connect import _request, _sociallogin

PASSWORD = "Str0ng-pass-3343"
OLD = "old@example.com"
NEW = "new@example.com"

_migration = importlib.import_module(
    "accounts.migrations.0049_remove_stale_primary_email_addresses"
)


def _addresses(user):
    return set(
        EmailAddress.objects.filter(user=user).values_list("email", "primary", "verified")
    )


def _historical_apps():
    # Leaf state, as in test_data_migrations_executor_1987.
    loader = MigrationExecutor(connection).loader
    return loader.project_state(loader.graph.leaf_nodes()).apps


def _provider_sign_in(user):
    """Run allauth's provider callback for *user*; return (signed in, mail recipients)."""
    provider, uid = link_identity(user, "github")
    request = _request()
    request._messages = FallbackStorage(request)  # allauth adds one on sign-in
    mail.outbox.clear()
    with request_context(request):
        complete_login(request, _sociallogin(request, "idp@example.com", provider=provider, uid=uid))
    signed_in = request.session.get("_auth_user_id") == str(user.pk)
    return signed_in, [m.to for m in mail.outbox if "/confirm-email/" in m.body]


def _password_sign_in(username):
    return APIClient().post(
        "/api/v1/auth/login/", {"username": username, "password": PASSWORD}, format="json"
    )


def _confirm(address):
    response = APIClient().post(
        "/api/v1/auth/registration/verify-email/",
        {"key": EmailConfirmationHMAC(address).key},
        format="json",
    )
    assert response.status_code == 200, response.content


def _reset_link_recipients(testcase, email):
    mail.outbox.clear()
    with testcase.captureOnCommitCallbacks(execute=True):
        response = APIClient().post(
            "/api/v1/auth/password/reset/", {"email": email}, format="json"
        )
    testcase.assertEqual(response.status_code, 200)
    return [m.to for m in mail.outbox if "/reset-password/" in m.body]


@override_settings(ACCOUNT_EMAIL_VERIFICATION="mandatory")
class MandatoryVerificationAdminEditTests(TestCase):
    """What the 1.3 upgrade guide says about Django admin email edits."""

    def setUp(self):
        cache.clear()  # allauth's limit on confirmation mails per address
        self.user = User.objects.create_user(username="ann_3343", email=OLD, password=PASSWORD)
        EmailAddress.objects.create(user=self.user, email=OLD, primary=True, verified=True)
        self.admin = User.objects.create_superuser("root_3343", "root@example.com", PASSWORD)
        self.client.force_login(self.admin)

    def _admin_sets_email(self, email):
        url = reverse("admin:accounts_user_change", args=[self.user.pk])
        version = _ROW_VERSION_RE.search(self.client.get(url).content.decode()).group(1)
        response = self.client.post(url, _form_data(self.user, email=email, row_version=version))
        self.assertEqual(response.status_code, 302)
        self.user.refresh_from_db()
        self.assertEqual(self.user.email, email)

    @_PLAIN_STATIC
    def test_new_address_must_be_confirmed_before_the_next_sign_in(self):
        self.assertEqual(_provider_sign_in(self.user), (True, []))
        self.assertEqual(_password_sign_in("ann_3343").status_code, 200)
        self._admin_sets_email(NEW)
        # Both sign-ins are refused, and each mails a link to the new address
        # (at most one per cooldown, hence the clear between them).
        self.assertEqual(_provider_sign_in(self.user), (False, [[NEW]]))
        mail.outbox.clear()
        cache.clear()
        self.assertEqual(_password_sign_in("ann_3343").status_code, 400)
        self.assertEqual([m.to for m in mail.outbox], [[NEW]])
        _confirm(EmailAddress.objects.get(user=self.user, email=NEW))
        self.assertEqual(_provider_sign_in(self.user), (True, []))
        self.assertEqual(_password_sign_in("ann_3343").status_code, 200)

    @_PLAIN_STATIC
    def test_administrator_can_confirm_the_address(self):
        self._admin_sets_email(NEW)
        row = EmailAddress.objects.get(user=self.user, email=NEW)
        response = self.client.post(
            reverse("admin:account_emailaddress_changelist"),
            {"action": "make_verified", "_selected_action": [row.pk]},
        )
        self.assertEqual(response.status_code, 302)
        self.assertEqual(_addresses(self.user), {(NEW, True, True)})
        self.assertEqual(_provider_sign_in(self.user), (True, []))
        self.assertEqual(_password_sign_in("ann_3343").status_code, 200)

    @_PLAIN_STATIC
    def test_clearing_the_address_leaves_nothing_to_confirm(self):
        self._admin_sets_email("")
        self.assertEqual(_provider_sign_in(self.user), (False, []))
        self.assertEqual(_password_sign_in("ann_3343").status_code, 400)

    @_PLAIN_STATIC
    def test_correcting_an_account_the_migration_skipped(self):
        User.objects.filter(pk=self.user.pk).update(email="")
        self.user.refresh_from_db()
        self._admin_sets_email(OLD)  # the same address: stays confirmed
        self.assertEqual(_addresses(self.user), {(OLD, True, True)})
        self.assertEqual(_password_sign_in("ann_3343").status_code, 200)
        User.objects.filter(pk=self.user.pk).update(email="")
        self.user.refresh_from_db()
        self._admin_sets_email(NEW)
        self.assertEqual(_addresses(self.user), {(NEW, True, False)})
        self.assertEqual(_reset_link_recipients(self, OLD), [])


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
        # Adding an address needs a confirmed account email.
        EmailAddress.objects.filter(user=self.user).update(verified=True)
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
            {(NEW, True, True), ("second@example.com", False, True)},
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
    def setUp(self):
        cache.clear()  # allauth's limit on confirmation mails per address

    def _user(self, name, email, *rows):
        user = User.objects.create_user(username=name, email=email, password=PASSWORD)
        for address, primary, verified in rows:
            EmailAddress.objects.create(
                user=user, email=address, primary=primary, verified=verified
            )
        return user

    def test_each_batch_commits_on_its_own(self):
        # The previous release may still be serving, so row locks must not be
        # held until the whole run ends: the migration is non-atomic and each
        # batch opens its own transaction. A failure in the second batch
        # therefore leaves the first one done, and a re-run finishes the rest.
        self.assertIs(_migration.Migration.atomic, False)
        first = self._user("batch1_3343", NEW, (OLD, True, True))
        second = self._user("batch2_3343", "b@example.com", ("a@example.com", True, True))
        deletes = 0

        def fail_second_delete(execute, sql, params, many, context):
            nonlocal deletes
            if sql.startswith("DELETE") and "account_emailaddress" in sql:
                deletes += 1
                if deletes == 2:
                    raise RuntimeError("second batch")
            return execute(sql, params, many, context)

        with mock.patch.object(_migration, "BATCH", 1):
            with connection.execute_wrapper(fail_second_delete):
                with self.assertRaisesMessage(RuntimeError, "second batch"):
                    self._run()
            self.assertEqual(_addresses(first), {(NEW, True, False)})
            self.assertEqual(_addresses(second), {("a@example.com", True, True)})
            self._run()
        self.assertEqual(_addresses(second), {("b@example.com", True, False)})

    def _run(self):
        _migration.remove_stale_email_addresses(
            _historical_apps(), SimpleNamespace(connection=connection)
        )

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
        for mode in ("optional", "none"):
            with self.subTest(mode=mode), override_settings(ACCOUNT_EMAIL_VERIFICATION=mode):
                user = self._user(f"blank_{mode}_3343", "", (OLD, True, True))
                self._run()
                self.assertEqual(_addresses(user), set())
                self.assertEqual(_provider_sign_in(user), (True, []))
                self.assertEqual(_password_sign_in(user.username).status_code, 200)

    @override_settings(ACCOUNT_EMAIL_VERIFICATION="mandatory")
    def test_blank_account_email_skipped_when_verification_is_mandatory(self):
        rows = {(OLD, True, True), ("pending@example.com", False, False)}
        user = self._user("blank_3343", "", *rows)
        pending = EmailAddress.objects.get(user=user, email="pending@example.com")
        User.objects.filter(pk=user.pk).update(pending_email_address=pending)
        spaces = self._user("spaces_3343", "", ("spaces@example.com", True, True))
        User.objects.filter(pk=spaces.pk).update(email="  ")
        self._run()
        self.assertEqual(_addresses(user), rows)
        user.refresh_from_db()
        self.assertEqual(user.pending_email_address_id, pending.pk)
        self.assertEqual(_addresses(spaces), {("spaces@example.com", True, True)})
        # The kept address still resets the password. Signing in, with the
        # provider or the password, waits for an account email (#3649), and
        # there is none to mail a link to.
        self.assertEqual(_provider_sign_in(user), (False, []))
        self.assertEqual(_password_sign_in("blank_3343").status_code, 400)
        self.assertEqual(_reset_link_recipients(self, OLD), [[OLD]])

    @override_settings(ACCOUNT_EMAIL_VERIFICATION="mandatory")
    def test_other_accounts_are_cleaned_when_verification_is_mandatory(self):
        user = self._user("stale_3343", NEW, (OLD, True, True))
        kept = self._user(
            "kept_3343", "k@example.com", ("k-old@example.com", True, True), ("k2@example.com", False, True)
        )
        self._run()
        self.assertEqual(_addresses(user), {(NEW, True, False)})
        # Sign-in waits for the current address, which gets the mail.
        self.assertEqual(_provider_sign_in(user), (False, [[NEW]]))
        _confirm(EmailAddress.objects.get(user=user, email=NEW))
        self.assertEqual(_provider_sign_in(user), (True, []))
        # A provider sign-in asks for the account email too (#3649).
        self.assertEqual(_provider_sign_in(kept), (False, [["k@example.com"]]))
        _confirm(EmailAddress.objects.get(user=kept, email="k@example.com"))
        self.assertEqual(_provider_sign_in(kept), (True, []))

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
