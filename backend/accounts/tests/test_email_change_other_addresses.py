"""Which other addresses stay when the account email is written directly.

Rule: ``accounts.email_change.reconcile_addresses_after_email_write``. An
account email that is not confirmed is the only address of the account.
"""

from unittest.mock import patch

from allauth.account.models import EmailAddress, EmailConfirmationHMAC
from django.core.cache import cache
from django.test import TestCase, override_settings
from django.urls import reverse
from rest_framework.test import APIClient

from accounts.email_change import keep_only_account_email
from accounts.models import User
from accounts.signup_lock import lock_signup_email
from accounts.tests.email_change_helpers import (
    PROFILE_PATHS,
    PasswordConfirmingAPIClient,
    reauthenticate,
)
from accounts.tests.test_admin_user_form_concurrent_edits import (
    _PLAIN_STATIC,
    _ROW_VERSION_RE,
    _form_data,
)

FIRST = "first@one.example"
SECOND = "second@two.example"
THIRD = "third@three.example"
WAITING = "waiting@four.example"
PASSWORD = "pass12345678"  # gitleaks:allow -- test-only fixture password


class OtherAddressesTests(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self._account()

    def _account(self):
        User.objects.filter(username="owner").delete()
        self.user = User.objects.create_user(username="owner", email=FIRST, password=PASSWORD)
        EmailAddress.objects.create(user=self.user, email=FIRST, primary=True, verified=True)
        self.second = EmailAddress.objects.create(user=self.user, email=SECOND, verified=True)

    def _rows(self):
        return set(
            EmailAddress.objects.filter(user=self.user).values_list("email", "primary", "verified")
        )

    def _patch(self, email, path=PROFILE_PATHS[0]):
        client = PasswordConfirmingAPIClient(password=PASSWORD)
        client.force_login(self.user)
        with self.captureOnCommitCallbacks(execute=True):
            response = client.patch(path, {"email": email}, format="json")
        self.assertEqual(response.status_code, 200, response.content)
        self.user.refresh_from_db()
        return response.json()

    def _save(self, email):
        self.user.email = email
        self.user.save(update_fields=["email"])

    def _track(self, email):
        row = EmailAddress.objects.create(user=self.user, email=email)
        self.user.pending_email_address = row
        self.user.save(update_fields=["pending_email_address"])
        return row

    def test_changing_away_and_back_keeps_only_the_account_email(self):
        for mode in ("optional", "none"):
            for path in PROFILE_PATHS:
                with self.subTest(mode=mode, path=path), override_settings(
                    ACCOUNT_EMAIL_VERIFICATION=mode
                ):
                    self._account()
                    self._patch(THIRD, path)
                    self.assertEqual(self._rows(), {(THIRD, True, False)})
                    self._patch(FIRST, path)
                    self.assertEqual(self._rows(), {(FIRST, True, False)})

    @override_settings(ACCOUNT_EMAIL_VERIFICATION="optional")
    def test_an_address_the_account_confirmed_keeps_the_others(self):
        EmailAddress.objects.create(user=self.user, email=THIRD, verified=True)
        EmailAddress.objects.create(user=self.user, email=WAITING)
        self._patch(SECOND.upper())
        self.assertEqual(
            self._rows(), {(SECOND, True, True), (THIRD, False, True), (WAITING, False, False)}
        )

    @override_settings(ACCOUNT_EMAIL_VERIFICATION="optional")
    def test_a_row_waiting_for_confirmation_is_no_confirmed_address(self):
        EmailAddress.objects.create(user=self.user, email=THIRD)
        EmailAddress.objects.create(user=self.user, email=WAITING)
        self._patch(THIRD)
        self.assertEqual(self._rows(), {(THIRD, True, False)})

    def test_a_removed_address_cannot_be_confirmed_by_its_earlier_link(self):
        waiting = EmailAddress.objects.create(user=self.user, email=WAITING)
        key = EmailConfirmationHMAC(waiting).key
        self._save(THIRD)
        response = APIClient().post(
            "/api/v1/auth/registration/verify-email/", {"key": key}, format="json"
        )
        self.assertEqual(response.status_code, 404)
        self.assertEqual(self._rows(), {(THIRD, True, False)})

    def test_a_letter_that_only_folds_to_the_same_one_is_another_address(self):
        """PostgreSQL upper-cases U+017F to S, so its own comparison is not enough."""
        other = "\u017f" + SECOND[1:]
        self._save(other)
        self.assertEqual(self._rows(), {(other, True, False)})

    def test_letter_case_alone_removes_nothing(self):
        before = self._rows()
        self._save(FIRST.upper())
        self.assertEqual(self._rows(), before)
        EmailAddress.objects.filter(user=self.user, email=FIRST).update(verified=False)
        self._save(FIRST.title())
        self.assertEqual(self._rows(), {(FIRST, True, False), (SECOND, False, True)})

    @override_settings(ACCOUNT_EMAIL_VERIFICATION="optional")
    def test_clearing_the_email_keeps_the_others_until_a_new_one_is_set(self):
        self._patch("")
        self.assertEqual(self._rows(), {(SECOND, False, True)})
        self._patch(THIRD)
        self.assertEqual(self._rows(), {(THIRD, True, False)})

    @override_settings(ACCOUNT_EMAIL_VERIFICATION="optional")
    def test_clearing_the_email_then_setting_a_confirmed_one(self):
        EmailAddress.objects.create(user=self.user, email=THIRD, verified=True)
        self._patch("")
        self._patch(SECOND)
        self.assertEqual(self._rows(), {(SECOND, True, True), (THIRD, False, True)})

    def test_a_pending_change_ends_with_the_removed_rows(self):
        for new_email in (THIRD, WAITING):
            with self.subTest(new_email=new_email):
                self._account()
                self._track(WAITING)
                self._save(new_email)
                self.assertIsNone(self.user.pending_email_address_id)
                self.user.refresh_from_db()
                self.assertIsNone(self.user.pending_email_address_id)
                self.assertEqual(self._rows(), {(new_email, True, False)})

    def test_another_account_keeps_its_addresses(self):
        other = User.objects.create_user(username="other", email="o@five.example")
        EmailAddress.objects.create(user=other, email="o2@five.example", verified=True)
        self._save(THIRD)
        self.assertEqual(EmailAddress.objects.filter(user=other).count(), 1)

    @_PLAIN_STATIC
    def test_the_django_admin_user_form_in_every_mode(self):
        admin = User.objects.create_superuser("root", "root@example.com", PASSWORD)
        for mode in ("mandatory", "optional", "none"):
            for email, expected in (
                (THIRD, {(THIRD, True, False)}),
                (SECOND, {(SECOND, True, True), (WAITING, False, False)}),
            ):
                with self.subTest(mode=mode, email=email), override_settings(
                    ACCOUNT_EMAIL_VERIFICATION=mode
                ):
                    self._account()
                    EmailAddress.objects.create(user=self.user, email=WAITING)
                    self.client.force_login(admin)
                    url = reverse("admin:accounts_user_change", args=[self.user.pk])
                    version = _ROW_VERSION_RE.search(self.client.get(url).content.decode()).group(1)
                    response = self.client.post(
                        url, _form_data(self.user, email=email, row_version=version)
                    )
                    self.assertEqual(response.status_code, 302)
                    self.assertEqual(self._rows(), expected)

    def _primary_row_ahead_of_the_account_email(self, account_email):
        """An unconfirmed primary row for THIRD beside a confirmed SECOND."""
        self._account()
        EmailAddress.objects.filter(user=self.user, email=FIRST).update(
            email=THIRD, verified=False
        )
        User.objects.filter(pk=self.user.pk).update(email=account_email)
        self.user.refresh_from_db()

    def test_profile_change_to_the_unconfirmed_primary_row_keeps_only_it(self):
        for mode in ("optional", "none"):
            for account_email in ("", FIRST):
                with self.subTest(mode=mode, account_email=account_email), override_settings(
                    ACCOUNT_EMAIL_VERIFICATION=mode
                ):
                    self._primary_row_ahead_of_the_account_email(account_email)
                    self._patch(THIRD)
                    self.assertEqual(self._rows(), {(THIRD, True, False)})

    @_PLAIN_STATIC
    def test_admin_change_to_the_unconfirmed_primary_row_keeps_only_it(self):
        admin = User.objects.create_superuser("root", "root@example.com", PASSWORD)
        for mode in ("mandatory", "optional", "none"):
            for account_email in ("", FIRST):
                with self.subTest(mode=mode, account_email=account_email), override_settings(
                    ACCOUNT_EMAIL_VERIFICATION=mode
                ):
                    self._primary_row_ahead_of_the_account_email(account_email)
                    self.client.force_login(admin)
                    url = reverse("admin:accounts_user_change", args=[self.user.pk])
                    version = _ROW_VERSION_RE.search(self.client.get(url).content.decode()).group(1)
                    response = self.client.post(
                        url, _form_data(self.user, email=THIRD, row_version=version)
                    )
                    self.assertEqual(response.status_code, 302)
                    self.assertEqual(self._rows(), {(THIRD, True, False)})

    def test_a_confirmed_primary_row_that_only_folds_to_the_new_email_is_removed(self):
        """PostgreSQL matches U+017F to S case-insensitively; SQLite does not."""
        folded = "\u017f" + SECOND[1:]
        EmailAddress.objects.filter(user=self.user, email=FIRST).delete()
        EmailAddress.objects.filter(pk=self.second.pk).update(email=folded, primary=True)
        User.objects.filter(pk=self.user.pk).update(email=folded)
        self.user.refresh_from_db()
        self._save(SECOND)
        self.assertEqual(self._rows(), {(SECOND, True, False)})

    @override_settings(ACCOUNT_EMAIL_VERIFICATION="mandatory")
    def test_make_primary_on_the_pending_address_ends_the_pending_change(self):
        self.user = User.objects.create_user(username="fresh", email=FIRST, password=PASSWORD)
        EmailAddress.objects.create(user=self.user, email=FIRST, primary=True)
        self.assertEqual(self._patch(WAITING)["pending_email"], WAITING)
        self.client.force_login(self.user)
        reauthenticate(self.client, PASSWORD)
        with self.captureOnCommitCallbacks(execute=True):
            self.client.post("/accounts/email/", {"email": WAITING, "action_primary": ""})
        self.user.refresh_from_db()
        self.assertEqual(self.user.email, WAITING)
        self.assertIsNone(self.user.pending_email_address_id)
        self.assertEqual(self._rows(), {(WAITING, True, False)})
        api = APIClient()
        api.force_login(self.user)
        self.assertIsNone(api.get(PROFILE_PATHS[0]).json()["pending_email"])

    def test_make_primary_writes_nothing_for_a_row_rewritten_before_the_lock(self):
        self.user.email = ""
        self.user.save(update_fields=["email"])
        EmailAddress.objects.filter(user=self.user).delete()
        row = EmailAddress.objects.create(user=self.user, email=THIRD)
        self.client.force_login(self.user)
        reauthenticate(self.client, PASSWORD)

        def rewrite_then_lock(email):
            EmailAddress.objects.filter(pk=row.pk).update(email=WAITING)
            lock_signup_email(email)

        with patch("accounts.signup_lock.lock_signup_email", side_effect=rewrite_then_lock):
            self.client.post("/accounts/email/", {"email": THIRD, "action_primary": ""})
        self.user.refresh_from_db()
        self.assertEqual(self.user.email, "")
        self.assertEqual(self._rows(), {(WAITING, False, False)})

    @override_settings(ACCOUNT_EMAIL_VERIFICATION="mandatory")
    def test_a_change_that_waits_for_its_link_keeps_the_others(self):
        self.assertEqual(self._patch(THIRD)["pending_email"], THIRD)
        self.assertEqual(
            self._rows(), {(FIRST, True, True), (SECOND, False, True), (THIRD, False, False)}
        )
        response = APIClient().post(
            "/api/v1/auth/registration/verify-email/",
            {"key": EmailConfirmationHMAC(self.user.pending_email_address).key},
            format="json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.user.refresh_from_db()
        self.assertEqual(self.user.email, THIRD)
        self.assertEqual(self._rows(), {(THIRD, True, True), (SECOND, False, True)})

    @override_settings(ACCOUNT_EMAIL_VERIFICATION="mandatory")
    def test_switching_to_a_confirmed_address_keeps_the_others(self):
        EmailAddress.objects.create(user=self.user, email=THIRD, verified=True)
        self._patch(SECOND)
        self.assertEqual(self.user.email, SECOND)
        self.assertEqual(self._rows(), {(SECOND, True, True), (THIRD, False, True)})

    @override_settings(ACCOUNT_EMAIL_VERIFICATION="optional")
    def test_make_primary_refuses_an_unconfirmed_address_next_to_a_confirmed_one(self):
        """Only an account with no confirmed address can promote an unconfirmed one."""
        EmailAddress.objects.create(user=self.user, email=THIRD)
        before = self._rows()
        self.client.force_login(self.user)
        reauthenticate(self.client, PASSWORD)
        self.client.post("/accounts/email/", {"email": THIRD, "action_primary": ""})
        self.user.refresh_from_db()
        self.assertEqual(self.user.email, FIRST)
        self.assertEqual(self._rows(), before)
        self.client.post("/accounts/email/", {"email": SECOND, "action_primary": ""})
        self.user.refresh_from_db()
        self.assertEqual(self.user.email, SECOND)
        self.assertEqual(
            self._rows(), {(SECOND, True, True), (FIRST, False, True), (THIRD, False, False)}
        )

    def test_make_primary_on_an_unconfirmed_address_keeps_only_that_one(self):
        for mode in ("optional", "none"):
            with self.subTest(mode=mode), override_settings(ACCOUNT_EMAIL_VERIFICATION=mode):
                cache.clear()
                User.objects.filter(username="owner").delete()
                self.user = User.objects.create_user(
                    username="owner", email="", password=PASSWORD
                )
                self.client.force_login(self.user)
                reauthenticate(self.client, PASSWORD)
                for address in (THIRD, WAITING):
                    with self.captureOnCommitCallbacks(execute=True):
                        self.client.post(
                            "/accounts/email/", {"email": address, "action_add": ""}
                        )
                self.assertEqual({row[0] for row in self._rows()}, {THIRD, WAITING})
                other = User.objects.get_or_create(username="bystander")[0]
                EmailAddress.objects.get_or_create(user=other, email="b@five.example")
                key = EmailConfirmationHMAC(
                    EmailAddress.objects.get(user=self.user, email=WAITING)
                ).key
                with self.captureOnCommitCallbacks(execute=True):
                    self.client.post(
                        "/accounts/email/", {"email": THIRD, "action_primary": ""}
                    )
                self.user.refresh_from_db()
                self.assertEqual(self.user.email, THIRD)
                self.assertEqual(self._rows(), {(THIRD, True, False)})
                self.assertEqual(EmailAddress.objects.filter(user=other).count(), 1)
                response = APIClient().post(
                    "/api/v1/auth/registration/verify-email/", {"key": key}, format="json"
                )
                self.assertEqual(response.status_code, 404)
                self.assertEqual(self._rows(), {(THIRD, True, False)})

    def test_make_primary_writes_nothing_for_a_row_removed_before_the_lock(self):
        self.user.email = ""
        self.user.save(update_fields=["email"])
        EmailAddress.objects.filter(user=self.user).delete()
        EmailAddress.objects.create(user=self.user, email=WAITING)
        row = EmailAddress.objects.create(user=self.user, email=THIRD)
        self.client.force_login(self.user)
        reauthenticate(self.client, PASSWORD)

        def remove_then_lock(email):
            EmailAddress.objects.filter(pk=row.pk).delete()
            lock_signup_email(email)

        with patch("accounts.signup_lock.lock_signup_email", side_effect=remove_then_lock) as lock:
            response = self.client.post(
                "/accounts/email/", {"email": THIRD, "action_primary": ""}
            )
        lock.assert_called_once()
        self.assertEqual(response.status_code, 302)
        self.user.refresh_from_db()
        self.assertEqual(self.user.email, "")
        self.assertEqual(self._rows(), {(WAITING, False, False)})

    def test_keeping_one_address_needs_an_account_and_an_email(self):
        before = self._rows()
        for user_id, email in ((None, FIRST), (self.user.pk, ""), (self.user.pk, None)):
            with self.subTest(user_id=user_id, email=email):
                with self.assertRaises(ValueError):
                    keep_only_account_email(user_id, email)
                self.assertEqual(self._rows(), before)
