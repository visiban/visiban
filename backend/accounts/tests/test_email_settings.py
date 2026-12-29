"""Tests for DB-backed SMTP configuration in the admin UI (issue #306).

A note on what these cover, because there was no baseline at all: before this
issue no backend test in the repo touched ``mail.outbox`` or
``override_settings(EMAIL_*)``. The cases below therefore establish the
contract from scratch rather than extending an existing suite — in particular
the precedence rule (all-or-nothing per source, never a field-level merge), the
encryption-key-rotation path, and the guarantee that a raw SMTP error never
reaches the client.
"""
import smtplib
import socket
import ssl
from unittest import mock

import jsonschema
from django.core import mail
from django.core.mail import EmailMessage
from django.db import connection
from django.test import TestCase, override_settings
from django.test.utils import CaptureQueriesContext
from drf_spectacular.generators import SchemaGenerator
from rest_framework import status
from rest_framework.authtoken.models import Token
from rest_framework.test import APIClient

from accounts.admin_views import EMAIL_TEST_ERROR_DETAILS
from accounts.models import AdminActionLog, PersonalAccessToken, SiteEmailSetting, User
from boards.tests.test_move_schema_contract import _openapi3_nullable_to_jsonschema
from visiban.crypto import (
    SecretDecryptionError,
    decrypt_secret,
    encrypt_secret,
    secret_is_decryptable,
)
from visiban.mail import (
    DatabaseAwareEmailBackend,
    EmailConfigUnusable,
    build_smtp_backend,
    classify_smtp_error,
    env_email_config,
    resolve_email_config,
)

SETTINGS_URL = "/api/v1/admin/email-settings/"
TEST_URL = "/api/v1/admin/email-settings/test/"


class CryptoTests(TestCase):
    """The encryption helper, including the rotation behavior #306 depends on."""

    def test_round_trip(self):
        self.assertEqual(decrypt_secret(encrypt_secret("hunter2")), "hunter2")

    def test_empty_string_is_not_encrypted(self):
        # "No secret stored" must stay distinguishable from a ciphertext that
        # happens to decrypt to "".
        self.assertEqual(encrypt_secret(""), "")
        self.assertEqual(decrypt_secret(""), "")

    def test_ciphertext_does_not_contain_plaintext(self):
        self.assertNotIn("hunter2", encrypt_secret("hunter2"))

    def test_stored_value_carries_version_and_fingerprint(self):
        stored = encrypt_secret("hunter2")
        version, fingerprint, _token = stored.split(":", 2)
        self.assertEqual(version, "v1")
        self.assertEqual(len(fingerprint), 8)

    def test_key_change_is_detected_without_decrypting(self):
        stored = encrypt_secret("hunter2")
        self.assertTrue(secret_is_decryptable(stored))
        with override_settings(SECRET_KEY="a-completely-different-secret-key"):
            self.assertFalse(secret_is_decryptable(stored))

    def test_key_change_raises_the_dedicated_error(self):
        # The whole point: a rotated key must not surface as a generic auth
        # failure, because the remedy is completely different.
        stored = encrypt_secret("hunter2")
        with override_settings(SECRET_KEY="a-completely-different-secret-key"):
            with self.assertRaises(SecretDecryptionError):
                decrypt_secret(stored)

    def test_malformed_value_raises_rather_than_returning_garbage(self):
        with self.assertRaises(SecretDecryptionError):
            decrypt_secret("not-a-valid-stored-secret")

    def test_dedicated_key_overrides_secret_key(self):
        import base64
        import os

        dedicated = base64.urlsafe_b64encode(os.urandom(32)).decode()
        with override_settings(SECRET_ENCRYPTION_KEY=dedicated):
            stored = encrypt_secret("hunter2")
            self.assertEqual(decrypt_secret(stored), "hunter2")
            # Rotating SECRET_KEY must NOT affect a value encrypted under the
            # dedicated key — that is the entire reason the escape hatch exists.
            with override_settings(SECRET_KEY="rotated", SECRET_ENCRYPTION_KEY=dedicated):
                self.assertEqual(decrypt_secret(stored), "hunter2")


class EmailConfigResolutionTests(TestCase):
    """The precedence rule: all-or-nothing per source, never a merge."""

    @override_settings(EMAIL_HOST="env.example.org", EMAIL_PORT=2525,
                       DEFAULT_FROM_EMAIL="env@visiban.test")
    def test_defaults_to_env_when_no_db_config(self):
        config = resolve_email_config()
        self.assertEqual(config.source, "env")
        self.assertEqual(config.host, "env.example.org")
        self.assertEqual(config.port, 2525)

    @override_settings(EMAIL_HOST="env.example.org", DEFAULT_FROM_EMAIL="env@visiban.test")
    def test_partial_db_row_does_not_override_env(self):
        # The realistic half-row: an admin saved a host and got interrupted.
        # config_source stays 'env', so env config keeps working untouched.
        cfg = SiteEmailSetting.get()
        cfg.host = "half.example.org"
        cfg.save()

        config = resolve_email_config()
        self.assertEqual(config.source, "env")
        self.assertEqual(config.host, "env.example.org")

    @override_settings(EMAIL_HOST="env.example.org", EMAIL_HOST_PASSWORD="env-password")
    def test_database_source_never_merges_env_fields(self):
        cfg = SiteEmailSetting.get()
        cfg.host = "db.example.org"
        cfg.from_email = "db@visiban.test"
        cfg.config_source = SiteEmailSetting.ConfigSource.DATABASE
        cfg.save()

        config = resolve_email_config()
        self.assertEqual(config.source, "database")
        self.assertEqual(config.host, "db.example.org")
        # No username is set, so no password — the env password must NOT leak in.
        self.assertEqual(config.password, "")

    def test_incomplete_database_source_raises_rather_than_falling_back(self):
        # Reachable only by a raw ORM write; the serializer refuses it. Falling
        # back would re-route mail through a server the admin did not choose.
        cfg = SiteEmailSetting.get()
        cfg.config_source = SiteEmailSetting.ConfigSource.DATABASE
        cfg.save()
        with self.assertRaises(EmailConfigUnusable):
            resolve_email_config()

    def test_undecryptable_password_raises_rather_than_falling_back(self):
        cfg = SiteEmailSetting.get()
        cfg.host = "db.example.org"
        cfg.from_email = "db@visiban.test"
        cfg.username = "mailer"
        cfg.set_password("hunter2")
        cfg.config_source = SiteEmailSetting.ConfigSource.DATABASE
        cfg.save()

        with override_settings(SECRET_KEY="rotated-key-value"):
            with self.assertRaises(EmailConfigUnusable):
                resolve_email_config()

    def test_unauthenticated_relay_is_a_complete_config(self):
        # A local Postfix or an SES VPC endpoint needs no credentials; demanding
        # a password there would reject a valid deployment.
        cfg = SiteEmailSetting.get()
        cfg.host = "localhost"
        cfg.from_email = "db@visiban.test"
        cfg.config_source = SiteEmailSetting.ConfigSource.DATABASE
        cfg.save()
        self.assertTrue(cfg.db_config_is_complete())
        self.assertEqual(resolve_email_config().source, "database")


class ErrorClassificationTests(TestCase):
    """The sanitized taxonomy never leaks the underlying error text."""

    def test_auth_failure(self):
        exc = smtplib.SMTPAuthenticationError(535, b"5.7.8 Username and Password not accepted")
        self.assertEqual(classify_smtp_error(exc), "auth_failed")

    def test_dns_failure(self):
        self.assertEqual(classify_smtp_error(socket.gaierror("no such host")), "dns_failure")

    def test_connection_refused(self):
        self.assertEqual(classify_smtp_error(ConnectionRefusedError()), "connection_refused")

    def test_timeout(self):
        self.assertEqual(classify_smtp_error(TimeoutError()), "timeout")

    def test_unknown_falls_through(self):
        self.assertEqual(classify_smtp_error(ValueError("something else")), "unknown")


class AdminEmailSettingsAPITests(TestCase):
    def setUp(self):
        # Changing email settings is superuser-only (#2090), so the default
        # actor for the behavior tests below is a superuser. The restriction
        # itself is covered by EmailSettingsSuperuserOnlyTests.
        self.admin = User.objects.create_user(
            username="admin", email="admin@visiban.test", password="pw",
            is_site_admin=True, is_superuser=True,
        )
        self.member = User.objects.create_user(
            username="member", email="member@visiban.test", password="pw"
        )
        self.client = APIClient()
        self.client.force_authenticate(self.admin)

    # --- permissions ----------------------------------------------------

    def test_non_admin_cannot_read(self):
        self.client.force_authenticate(self.member)
        self.assertEqual(self.client.get(SETTINGS_URL).status_code, status.HTTP_403_FORBIDDEN)

    def test_non_admin_cannot_patch(self):
        self.client.force_authenticate(self.member)
        response = self.client.patch(SETTINGS_URL, {"host": "evil.example.org"}, format="json")
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)

    def test_anonymous_cannot_read(self):
        self.client.force_authenticate(None)
        self.assertEqual(self.client.get(SETTINGS_URL).status_code, status.HTTP_401_UNAUTHORIZED)

    def test_anonymous_cannot_patch(self):
        # IsSiteAdmin gates on is_authenticated for every method, so this is
        # already covered by the same code path as the GET above — asserted
        # separately because a write path losing its gate is the expensive
        # failure, and a reader should not have to derive that it is safe.
        self.client.force_authenticate(None)
        response = self.client.patch(SETTINGS_URL, {"host": "evil.example.org"}, format="json")
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
        self.assertEqual(SiteEmailSetting.get().host, "")

    def test_non_admin_cannot_send_test(self):
        self.client.force_authenticate(self.member)
        self.assertEqual(self.client.post(TEST_URL).status_code, status.HTTP_403_FORBIDDEN)

    # --- read payload ---------------------------------------------------

    def test_get_never_returns_the_password(self):
        cfg = SiteEmailSetting.get()
        cfg.set_password("hunter2")
        cfg.save()

        response = self.client.get(SETTINGS_URL)
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        body = response.json()
        self.assertNotIn("password", body)
        self.assertNotIn("password_ciphertext", body)
        self.assertNotIn("hunter2", response.content.decode())
        self.assertTrue(body["password_set"])
        self.assertTrue(body["password_decryptable"])

    def test_get_does_not_decrypt_the_password(self):
        """Reading the settings page must never materialize the plaintext.

        `_email_settings_payload` reports which configuration is in effect; it
        has no use for the credential. Decrypting one only to discard it would
        put it in a local variable, and therefore in any traceback captured
        from that frame.
        """
        cfg = SiteEmailSetting.get()
        cfg.host = "smtp.visiban.test"
        cfg.from_email = "db@visiban.test"
        cfg.username = "mailer"
        cfg.set_password("hunter2")
        cfg.config_source = SiteEmailSetting.ConfigSource.DATABASE
        cfg.save()

        with mock.patch("visiban.crypto.decrypt_secret") as decrypt:
            response = self.client.get(SETTINGS_URL)

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        decrypt.assert_not_called()
        # The fingerprint check still answers the question a read needs.
        self.assertTrue(response.json()["password_decryptable"])

    def test_get_issues_one_query_for_the_settings_row(self):
        SiteEmailSetting.get()  # materialize so the count excludes the create
        with CaptureQueriesContext(connection) as ctx:
            self.client.get(SETTINGS_URL)
        row_queries = [
            q for q in ctx.captured_queries if "site_email_settings" in q["sql"]
        ]
        self.assertEqual(
            len(row_queries), 1,
            f"expected exactly 1 site_email_settings query, got {len(row_queries)}",
        )

    def test_get_reports_undecryptable_password(self):
        cfg = SiteEmailSetting.get()
        cfg.set_password("hunter2")
        cfg.save()
        with override_settings(SECRET_KEY="rotated-key-value"):
            body = self.client.get(SETTINGS_URL).json()
        self.assertTrue(body["password_set"])
        self.assertFalse(body["password_decryptable"])

    @override_settings(EMAIL_HOST="env.example.org", EMAIL_PORT=2525,
                       DEFAULT_FROM_EMAIL="env@visiban.test", EMAIL_BACKEND_EXPLICIT=False)
    def test_get_reports_effective_env_source(self):
        body = self.client.get(SETTINGS_URL).json()
        self.assertEqual(body["effective_source"], "env")
        self.assertEqual(body["effective_host"], "env.example.org")
        self.assertEqual(body["effective_port"], 2525)

    @override_settings(EMAIL_BACKEND_EXPLICIT=True)
    def test_get_reports_backend_override(self):
        # An operator who pinned EMAIL_BACKEND has bypassed both sources;
        # reporting "env" here would be a lie.
        body = self.client.get(SETTINGS_URL).json()
        self.assertEqual(body["effective_source"], "env_backend_override")

    # --- validation -----------------------------------------------------

    def test_tls_and_ssl_are_mutually_exclusive(self):
        response = self.client.patch(
            SETTINGS_URL, {"use_tls": True, "use_ssl": True}, format="json"
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("use_ssl", response.json())

    def test_mutual_exclusion_is_checked_against_post_patch_state(self):
        # use_tls defaults True, so submitting only use_ssl must still fail —
        # validating just the submitted field would let a two-step PATCH walk
        # the row into an invalid combination.
        response = self.client.patch(SETTINGS_URL, {"use_ssl": True}, format="json")
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_placeholder_sender_is_rejected(self):
        response = self.client.patch(
            SETTINGS_URL, {"from_email": "noreply@example.com"}, format="json"
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("from_email", response.json())

    def test_cannot_switch_to_database_when_incomplete(self):
        response = self.client.patch(
            SETTINGS_URL, {"config_source": "database"}, format="json"
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("config_source", response.json())
        self.assertEqual(
            SiteEmailSetting.get().config_source, SiteEmailSetting.ConfigSource.ENV
        )

    def test_cannot_switch_to_database_when_username_has_no_password(self):
        response = self.client.patch(
            SETTINGS_URL,
            {
                "config_source": "database",
                "host": "smtp.visiban.test",
                "from_email": "db@visiban.test",
                "username": "mailer",
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_cannot_switch_to_database_with_undecryptable_password(self):
        cfg = SiteEmailSetting.get()
        cfg.host = "smtp.visiban.test"
        cfg.from_email = "db@visiban.test"
        cfg.username = "mailer"
        cfg.set_password("hunter2")
        cfg.save()
        with override_settings(SECRET_KEY="rotated-key-value"):
            response = self.client.patch(
                SETTINGS_URL, {"config_source": "database"}, format="json"
            )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_can_switch_to_database_when_complete(self):
        response = self.client.patch(
            SETTINGS_URL,
            {
                "config_source": "database",
                "host": "smtp.visiban.test",
                "from_email": "db@visiban.test",
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.json()["config_source"], "database")

    def test_port_is_bounded(self):
        self.assertEqual(
            self.client.patch(SETTINGS_URL, {"port": 0}, format="json").status_code,
            status.HTTP_400_BAD_REQUEST,
        )
        self.assertEqual(
            self.client.patch(SETTINGS_URL, {"port": 70000}, format="json").status_code,
            status.HTTP_400_BAD_REQUEST,
        )

    # --- password write semantics ---------------------------------------

    def test_password_is_stored_encrypted(self):
        self.client.patch(SETTINGS_URL, {"password": "hunter2"}, format="json")
        cfg = SiteEmailSetting.get()
        self.assertNotIn("hunter2", cfg.password_ciphertext)
        self.assertEqual(cfg.get_password(), "hunter2")

    def test_omitting_password_keeps_the_stored_one(self):
        self.client.patch(SETTINGS_URL, {"password": "hunter2"}, format="json")
        self.client.patch(SETTINGS_URL, {"host": "smtp.visiban.test"}, format="json")
        self.assertEqual(SiteEmailSetting.get().get_password(), "hunter2")

    def test_blank_password_clears_it(self):
        # Blank and absent must stay distinct, or editing the host would either
        # require re-typing the password or silently wipe it.
        self.client.patch(SETTINGS_URL, {"password": "hunter2"}, format="json")
        self.client.patch(SETTINGS_URL, {"password": ""}, format="json")
        self.assertFalse(SiteEmailSetting.get().password_set)

    # --- audit trail ----------------------------------------------------

    def test_server_change_is_audited_with_transition(self):
        self.client.patch(
            SETTINGS_URL, {"host": "smtp.visiban.test", "port": 465, "use_tls": False,
                           "use_ssl": True}, format="json"
        )
        row = AdminActionLog.objects.get(action=AdminActionLog.Action.EMAIL_SERVER_CHANGED)
        self.assertEqual(row.actor_username, "admin")
        self.assertIn("smtp.visiban.test:465", row.metadata["to"])
        self.assertIn("ssl", row.metadata["to"])

    def test_password_change_is_audited_without_any_value(self):
        self.client.patch(SETTINGS_URL, {"password": "hunter2"}, format="json")
        row = AdminActionLog.objects.get(action=AdminActionLog.Action.EMAIL_PASSWORD_CHANGED)
        self.assertEqual(row.metadata, {})
        self.assertNotIn("hunter2", str(row.metadata))

    def test_username_change_is_audited_without_the_value(self):
        # SMTP usernames are routinely email addresses, which must not be logged.
        self.client.patch(SETTINGS_URL, {"username": "mailer@visiban.test"}, format="json")
        row = AdminActionLog.objects.get(action=AdminActionLog.Action.EMAIL_USERNAME_CHANGED)
        self.assertEqual(row.metadata, {})

    def test_unchanged_value_writes_no_audit_row(self):
        # "Only real transitions are recorded" — a log padded with non-events
        # makes a retrospective unreadable.
        self.client.patch(SETTINGS_URL, {"host": "smtp.visiban.test"}, format="json")
        AdminActionLog.objects.all().delete()
        self.client.patch(SETTINGS_URL, {"host": "smtp.visiban.test"}, format="json")
        self.assertEqual(AdminActionLog.objects.count(), 0)

    def test_source_change_is_audited(self):
        self.client.patch(
            SETTINGS_URL,
            {"config_source": "database", "host": "smtp.visiban.test",
             "from_email": "db@visiban.test"},
            format="json",
        )
        row = AdminActionLog.objects.get(action=AdminActionLog.Action.EMAIL_SOURCE_CHANGED)
        self.assertEqual(row.metadata, {"from": "env", "to": "database"})


class DevelopmentConsoleBackendTests(TestCase):
    """The DEBUG console path must survive the placeholder guard.

    These instantiate ``DatabaseAwareEmailBackend`` **directly** on purpose.
    Django's test runner swaps EMAIL_BACKEND for locmem in
    ``setup_test_environment()``, so the real backend is never exercised by an
    ordinary mail test — the whole suite can pass green while every outbound
    email on a stock dev install raises. An ``override_settings(EMAIL_BACKEND=…)``
    test would not catch it either.
    """

    @override_settings(DEBUG=True, DEFAULT_FROM_EMAIL="noreply@example.com")
    def test_debug_console_send_tolerates_the_placeholder_sender(self):
        # .env.example ships DEBUG=true and no DEFAULT_FROM_EMAIL, so this is
        # the stock development configuration. Printing to stdout is not
        # delivering mail from a domain you do not own.
        sent = DatabaseAwareEmailBackend().send_messages(
            [EmailMessage("subject", "body", None, ["someone@visiban.test"])]
        )
        self.assertEqual(sent, 1)

    @override_settings(DEBUG=False, DEFAULT_FROM_EMAIL="noreply@example.com")
    def test_production_smtp_still_refuses_the_placeholder_sender(self):
        with self.assertRaises(EmailConfigUnusable):
            build_smtp_backend(env_email_config())


class PlaceholderSenderTests(TestCase):
    """The guard demoted from import time must still hold at send time.

    The realistic case is a partial env config: a real relay configured via
    EMAIL_HOST/EMAIL_HOST_USER but DEFAULT_FROM_EMAIL left at the shipped
    placeholder. Sending from a domain the operator does not control fails
    SPF/DMARC and silently breaks account recovery.
    """

    @override_settings(EMAIL_HOST="smtp.real.test", DEFAULT_FROM_EMAIL="noreply@example.com")
    def test_env_path_refuses_a_placeholder_sender(self):
        # Asserted at the SMTP construction site, which is where the guard
        # lives — resolution itself stays permissive so the console backend
        # keeps working in development.
        with self.assertRaises(EmailConfigUnusable):
            build_smtp_backend(resolve_email_config())

    @override_settings(DEFAULT_FROM_EMAIL="noreply@example.com")
    def test_database_path_refuses_a_placeholder_sender(self):
        cfg = SiteEmailSetting.get()
        cfg.host = "smtp.real.test"
        cfg.from_email = "noreply@example.com"
        cfg.config_source = SiteEmailSetting.ConfigSource.DATABASE
        cfg.save()
        with self.assertRaises(EmailConfigUnusable):
            build_smtp_backend(resolve_email_config())

    @override_settings(EMAIL_HOST="smtp.real.test", DEFAULT_FROM_EMAIL="noreply@visiban.test")
    def test_a_real_sender_resolves(self):
        self.assertEqual(resolve_email_config().from_email, "noreply@visiban.test")
        # And actually builds a backend without raising.
        self.assertIsNotNone(build_smtp_backend(resolve_email_config()))


# A real sender: the placeholder guard in resolve_email_config would otherwise
# (correctly) refuse every send here, since the test settings leave
# DEFAULT_FROM_EMAIL at the shipped noreply@example.com default.
@override_settings(DEFAULT_FROM_EMAIL="noreply@visiban.test")
class AdminEmailTestEndpointTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create_user(
            username="admin", email="admin@visiban.test", password="pw", is_site_admin=True
        )
        self.client = APIClient()
        self.client.force_authenticate(self.admin)

    @override_settings(EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend")
    def test_success_sends_to_the_requesting_admin_only(self):
        with mock.patch("accounts.admin_views.build_smtp_backend") as build:
            build.return_value = mail.get_connection(
                "django.core.mail.backends.locmem.EmailBackend"
            )
            response = self.client.post(TEST_URL)

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertTrue(response.json()["success"])
        self.assertEqual(len(mail.outbox), 1)
        # Never a body-supplied recipient — that would make this an open relay.
        self.assertEqual(mail.outbox[0].to, ["admin@visiban.test"])

    @override_settings(EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend")
    def test_body_supplied_recipient_is_ignored(self):
        with mock.patch("accounts.admin_views.build_smtp_backend") as build:
            build.return_value = mail.get_connection(
                "django.core.mail.backends.locmem.EmailBackend"
            )
            self.client.post(TEST_URL, {"to": "victim@elsewhere.test"}, format="json")

        self.assertEqual(mail.outbox[0].to, ["admin@visiban.test"])

    def test_auth_failure_returns_code_without_leaking_the_raw_error(self):
        # Some MTAs echo the offending protocol line back, which on an AUTH
        # failure can carry base64-encoded credentials. It must never reach the
        # client.
        secret_bearing = b"5.7.8 rejected AUTH PLAIN AGFkbWluAGh1bnRlcjI="
        with mock.patch("accounts.admin_views.build_smtp_backend") as build:
            build.return_value.send_messages.side_effect = smtplib.SMTPAuthenticationError(
                535, secret_bearing
            )
            response = self.client.post(TEST_URL)

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.json()["code"], "auth_failed")
        self.assertEqual(response.json()["detail"], EMAIL_TEST_ERROR_DETAILS["auth_failed"])
        body = response.content.decode()
        self.assertNotIn("AUTH PLAIN", body)
        self.assertNotIn("AGFkbWluAGh1bnRlcjI=", body)

    def test_auth_failure_does_not_leak_the_raw_error_into_the_log(self):
        """The log sink gets the same protection as the response body.

        For SMTPAuthenticationError the exception message *is* the remote
        server's reply line, which on a rejected AUTH routinely echoes the
        offending command back — including base64 credentials. Logging it with
        exc_info=True would defeat the encryption-at-rest design for exactly
        the value it protects, and log aggregators are a far wider audience
        than the admins entitled to the relay credential.
        """
        secret_bearing = b"5.7.8 rejected AUTH PLAIN AGFkbWluAGh1bnRlcjI="
        with mock.patch("accounts.admin_views.build_smtp_backend") as build:
            build.return_value.send_messages.side_effect = smtplib.SMTPAuthenticationError(
                535, secret_bearing
            )
            with self.assertLogs("accounts.admin_views", level="WARNING") as captured:
                self.client.post(TEST_URL)

        logged = "\n".join(captured.output)
        self.assertNotIn("AGFkbWluAGh1bnRlcjI=", logged)
        self.assertNotIn("AUTH PLAIN", logged)
        self.assertNotIn("hunter2", logged)
        # The actionable taxonomy is still recorded.
        self.assertIn("auth_failed", logged)

    def test_backend_pin_refuses_the_test_instead_of_reporting_success(self):
        # With EMAIL_BACKEND pinned, neither source sends mail — testing the
        # resolved host would give a green check for a path production never
        # uses, and open an outbound connection on an install that opted out.
        with override_settings(EMAIL_BACKEND_EXPLICIT=True):
            with mock.patch("accounts.admin_views.build_smtp_backend") as build:
                response = self.client.post(TEST_URL)
            build.assert_not_called()

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.json()["code"], "backend_pinned")
        self.assertEqual(response.json()["detail"], EMAIL_TEST_ERROR_DETAILS["backend_pinned"])

    def test_connection_refused_is_classified(self):
        with mock.patch("accounts.admin_views.build_smtp_backend") as build:
            build.return_value.send_messages.side_effect = ConnectionRefusedError()
            response = self.client.post(TEST_URL)
        self.assertEqual(response.json()["code"], "connection_refused")

    def test_unusable_config_is_reported(self):
        cfg = SiteEmailSetting.get()
        cfg.config_source = SiteEmailSetting.ConfigSource.DATABASE
        cfg.save()
        response = self.client.post(TEST_URL)
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.json()["code"], "config_unusable")
        # config_unusable keeps visiban.mail's fixed operator-facing literal,
        # which says *which* problem it is; it is never interpolated.
        self.assertEqual(
            response.json()["detail"],
            "Email is set to use the configuration stored in the admin UI, but it is "
            "incomplete. Set a host and a sender address in Admin → Settings → Email.",
        )

    def test_admin_without_email_gets_actionable_error(self):
        self.admin.email = ""
        self.admin.save()
        response = self.client.post(TEST_URL)
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.json()["code"], "no_recipient")
        self.assertEqual(response.json()["detail"], EMAIL_TEST_ERROR_DETAILS["no_recipient"])

    def test_every_smtp_failure_code_carries_its_fixed_string_detail(self):
        """#1682: the failure envelope matches the 1.1 machine-error shape —
        a string ``code`` and an always-present, non-null string ``detail``."""
        cases = [
            ("dns_failure", socket.gaierror(-2, "Name or service not known")),
            ("connection_refused", ConnectionRefusedError()),
            ("tls_failure", ssl.SSLError("wrong version number")),
            ("auth_failed", smtplib.SMTPAuthenticationError(535, b"rejected")),
            ("timeout", socket.timeout("timed out")),
            ("unknown", RuntimeError("boom")),
        ]
        for code, exc in cases:
            with self.subTest(code=code):
                with mock.patch("accounts.admin_views.build_smtp_backend") as build:
                    build.return_value.send_messages.side_effect = exc
                    response = self.client.post(TEST_URL)
                self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
                body = response.json()
                self.assertEqual(set(body), {"success", "code", "detail"})
                self.assertIs(body["success"], False)
                self.assertEqual(body["code"], code)
                self.assertIsInstance(body["detail"], str)
                self.assertTrue(body["detail"])
                self.assertEqual(body["detail"], EMAIL_TEST_ERROR_DETAILS[code])

    def test_exception_text_never_appears_anywhere_in_the_response(self):
        """No SMTP or exception text crosses the API boundary, for any code —
        not in ``detail`` and not in any other key."""
        marker = "LEAKMARKER-7f3a9c"
        exceptions = [
            smtplib.SMTPAuthenticationError(535, f"5.7.8 {marker}".encode()),
            smtplib.SMTPConnectError(421, marker),
            smtplib.SMTPServerDisconnected(marker),
            socket.gaierror(-2, marker),
            ssl.SSLError(marker),
            socket.timeout(marker),
            OSError(marker),
            smtplib.SMTPRecipientsRefused({"admin@visiban.test": (550, marker.encode())}),
            RuntimeError(marker),
        ]
        for exc in exceptions:
            with self.subTest(exc=type(exc).__name__):
                with mock.patch("accounts.admin_views.build_smtp_backend") as build:
                    build.return_value.send_messages.side_effect = exc
                    response = self.client.post(TEST_URL)
                self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertNotIn(marker, response.content.decode())
                self.assertIn(response.json()["detail"], EMAIL_TEST_ERROR_DETAILS.values())

    def test_detail_map_covers_every_code_with_non_empty_text(self):
        self.assertEqual(
            set(EMAIL_TEST_ERROR_DETAILS),
            {
                "dns_failure", "connection_refused", "tls_failure", "auth_failed",
                "timeout", "config_unusable", "no_recipient", "backend_pinned", "unknown",
            },
        )
        for code, detail in EMAIL_TEST_ERROR_DETAILS.items():
            with self.subTest(code=code):
                self.assertIsInstance(detail, str)
                self.assertTrue(detail.strip())

    def test_unrecognized_code_falls_back_to_the_unknown_detail(self):
        with mock.patch("accounts.admin_views.classify_smtp_error", return_value="brand_new"):
            with mock.patch("accounts.admin_views.build_smtp_backend") as build:
                build.return_value.send_messages.side_effect = RuntimeError("boom")
                response = self.client.post(TEST_URL)
        self.assertEqual(response.json()["code"], "brand_new")
        self.assertEqual(response.json()["detail"], EMAIL_TEST_ERROR_DETAILS["unknown"])

    def test_config_unusable_without_detail_falls_back_to_the_fixed_message(self):
        with mock.patch(
            "accounts.admin_views.resolve_email_config",
            side_effect=EmailConfigUnusable("config_unusable", ""),
        ):
            response = self.client.post(TEST_URL)
        self.assertEqual(response.json()["code"], "config_unusable")
        self.assertEqual(response.json()["detail"], EMAIL_TEST_ERROR_DETAILS["config_unusable"])

    @override_settings(EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend")
    def test_success_shape_is_unchanged(self):
        with mock.patch("accounts.admin_views.build_smtp_backend") as build:
            build.return_value = mail.get_connection(
                "django.core.mail.backends.locmem.EmailBackend"
            )
            response = self.client.post(TEST_URL)
        self.assertEqual(
            response.json(), {"success": True, "code": None, "sent_to": "admin@visiban.test"}
        )

    @override_settings(EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend")
    def test_outcome_is_audited_without_the_recipient(self):
        with mock.patch("accounts.admin_views.build_smtp_backend") as build:
            build.return_value = mail.get_connection(
                "django.core.mail.backends.locmem.EmailBackend"
            )
            self.client.post(TEST_URL)

        row = AdminActionLog.objects.get(action=AdminActionLog.Action.EMAIL_TEST_SENT)
        self.assertEqual(row.metadata, {"result": "success"})
        self.assertNotIn("admin@visiban.test", str(row.metadata))

    def test_test_endpoint_is_rate_limited(self):
        """The endpoint opens an outbound connection to an operator-supplied
        host, so the ceiling bounds both relay abuse and use as a network probe.
        Pinned here because the scope being wired is not self-evident from the
        view — dropping `throttle_classes` would silently remove it.

        The rate is patched rather than overridden through settings: DRF caches
        DEFAULT_THROTTLE_RATES on its own APISettings object, so
        override_settings(REST_FRAMEWORK=...) does not reach it.
        """
        from accounts.admin_views import EmailTestThrottle

        EmailTestThrottle().cache.clear()
        with mock.patch.object(EmailTestThrottle, "get_rate", return_value="2/hour"):
            with mock.patch("accounts.admin_views.build_smtp_backend") as build:
                build.return_value.send_messages.side_effect = ConnectionRefusedError()
                first = self.client.post(TEST_URL)
                second = self.client.post(TEST_URL)
                third = self.client.post(TEST_URL)

        self.assertEqual(first.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(second.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(third.status_code, status.HTTP_429_TOO_MANY_REQUESTS)
        EmailTestThrottle().cache.clear()

    def test_failure_is_audited(self):
        with mock.patch("accounts.admin_views.build_smtp_backend") as build:
            build.return_value.send_messages.side_effect = ConnectionRefusedError()
            self.client.post(TEST_URL)
        row = AdminActionLog.objects.get(action=AdminActionLog.Action.EMAIL_TEST_SENT)
        self.assertEqual(row.metadata, {"result": "failure"})


class AdminEmailTestSchemaContractTests(TestCase):
    """The OpenAPI spec declares the aligned 200/400 bodies (#1682).

    Validates real response bodies against the generated schema, the same
    technique as ``groups/tests/test_invite_email_schema_contract.py``.
    """

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.schema = SchemaGenerator().get_schema(request=None, public=True)
        cls.responses = cls.schema["paths"][TEST_URL]["post"]["responses"]

    def _assert_valid(self, status_code, body):
        fragment = self.responses[status_code]["content"]["application/json"]["schema"]
        combined = {**fragment, "components": self.schema["components"]}
        jsonschema.validate(instance=body, schema=_openapi3_nullable_to_jsonschema(combined))

    def test_declares_success_and_failure_bodies(self):
        self.assertIn("200", self.responses)
        self.assertIn("400", self.responses)
        failure = self.schema["components"]["schemas"]["AdminEmailTestFailure"]
        self.assertEqual(set(failure["required"]), {"success", "code", "detail"})
        self.assertNotIn("nullable", failure["properties"]["detail"])

    def test_success_body_matches_schema(self):
        self._assert_valid(
            "200", {"success": True, "code": None, "sent_to": "admin@visiban.test"}
        )

    def test_every_failure_body_matches_schema(self):
        for code, detail in EMAIL_TEST_ERROR_DETAILS.items():
            with self.subTest(code=code):
                self._assert_valid("400", {"success": False, "code": code, "detail": detail})

    def test_null_detail_is_rejected_by_schema(self):
        with self.assertRaises(jsonschema.ValidationError):
            self._assert_valid("400", {"success": False, "code": "timeout", "detail": None})


class EmailSettingsSuperuserOnlyTests(TestCase):
    """Changing email settings requires a superuser; site admins keep read access (#2090)."""

    def setUp(self):
        self.site_admin = User.objects.create_user(
            username="siteadmin", email="sa@visiban.test", password="pw", is_site_admin=True
        )
        self.all_content = User.objects.create_user(
            username="allcontent", email="ac@visiban.test", password="pw",
            is_site_admin=True, can_access_all_content=True,
        )
        self.superuser = User.objects.create_user(
            username="super", email="su@visiban.test", password="pw", is_superuser=True
        )
        self.client = APIClient()

    def _assert_patch_refused(self, user):
        self.client.force_authenticate(user)
        response = self.client.patch(
            SETTINGS_URL, {"config_source": "database", "host": "smtp.other.test"}, format="json"
        )
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(SiteEmailSetting.get().host, "")
        self.assertFalse(AdminActionLog.objects.filter(action__startswith="email_settings.").exists())

    def test_site_admin_cannot_patch(self):
        self._assert_patch_refused(self.site_admin)

    def test_site_admin_with_all_content_access_cannot_patch(self):
        self._assert_patch_refused(self.all_content)

    def test_site_admin_can_still_read(self):
        for user in (self.site_admin, self.all_content):
            self.client.force_authenticate(user)
            self.assertEqual(self.client.get(SETTINGS_URL).status_code, status.HTTP_200_OK)

    def test_permission_class_refuses_every_unsafe_method_for_a_site_admin(self):
        from rest_framework.test import APIRequestFactory

        from accounts.permissions import IsSiteAdminReadOrSuperuserWrite

        factory = APIRequestFactory()
        perm = IsSiteAdminReadOrSuperuserWrite()
        for user, unsafe_allowed in ((self.site_admin, False), (self.superuser, True)):
            for method in ("put", "post", "patch", "delete"):
                request = getattr(factory, method)(SETTINGS_URL)
                request.user = user
                self.assertEqual(perm.has_permission(request, None), unsafe_allowed, method)
            for method in ("get", "head", "options"):
                request = getattr(factory, method)(SETTINGS_URL)
                request.user = user
                self.assertTrue(perm.has_permission(request, None), method)

    def test_permission_class_refuses_a_request_without_a_user(self):
        from django.contrib.auth.models import AnonymousUser
        from rest_framework.test import APIRequestFactory

        from accounts.permissions import IsSiteAdminReadOrSuperuserWrite

        for user in (None, AnonymousUser()):
            for method in ("get", "patch"):
                request = getattr(APIRequestFactory(), method)(SETTINGS_URL)
                request.user = user
                self.assertFalse(
                    IsSiteAdminReadOrSuperuserWrite().has_permission(request, None), (user, method)
                )

    def test_token_callers_follow_the_same_rule(self):
        def pat(user, scopes):
            return PersonalAccessToken.generate(user=user, name="t", scopes=scopes)[1]

        full = ["read", "write", "admin"]
        for raw, expected in (
            (pat(self.site_admin, full), status.HTTP_403_FORBIDDEN),
            (Token.objects.create(user=self.site_admin).key, status.HTTP_403_FORBIDDEN),
            (pat(self.superuser, ["read", "write"]), status.HTTP_403_FORBIDDEN),
            (pat(self.superuser, full), status.HTTP_200_OK),
        ):
            client = APIClient()
            client.credentials(HTTP_AUTHORIZATION=f"Token {raw}")
            response = client.patch(SETTINGS_URL, {"host": "smtp.other.test"}, format="json")
            self.assertEqual(response.status_code, expected)
            stored = "smtp.other.test" if expected == status.HTTP_200_OK else ""
            self.assertEqual(SiteEmailSetting.get().host, stored)

    def test_non_admin_read_gets_the_site_admin_message(self):
        member = User.objects.create_user(username="plain", email="p@visiban.test", password="pw")
        self.client.force_authenticate(member)
        response = self.client.get(SETTINGS_URL)
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertIn("site administrator", response.json()["detail"])

    def test_site_admin_write_gets_the_superuser_message(self):
        self.client.force_authenticate(self.site_admin)
        response = self.client.patch(SETTINGS_URL, {"host": "x.test"}, format="json")
        self.assertIn("superuser", response.json()["detail"])

    def test_superuser_can_patch(self):
        self.client.force_authenticate(self.superuser)
        response = self.client.patch(SETTINGS_URL, {"host": "smtp.other.test"}, format="json")
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(SiteEmailSetting.get().host, "smtp.other.test")

    def test_inactive_superuser_cannot_patch(self):
        self.superuser.is_active = False
        self.superuser.save()
        self.client.force_authenticate(self.superuser)
        response = self.client.patch(SETTINGS_URL, {"host": "smtp.other.test"}, format="json")
        self.assertIn(response.status_code, (401, 403))
        self.assertEqual(SiteEmailSetting.get().host, "")

    def test_site_admin_can_still_use_test_send(self):
        self.client.force_authenticate(self.site_admin)
        with mock.patch("accounts.admin_views.build_smtp_backend") as build:
            build.return_value.send_messages.return_value = 1
            response = self.client.post(TEST_URL)
        self.assertNotEqual(response.status_code, status.HTTP_403_FORBIDDEN)

    def test_test_send_takes_no_overrides_and_uses_stored_config(self):
        """The test-send route changes nothing: it ignores any host in the body."""
        self.client.force_authenticate(self.site_admin)
        with mock.patch("accounts.admin_views.build_smtp_backend") as build:
            build.return_value.send_messages.return_value = 1
            self.client.post(TEST_URL, {"host": "smtp.other.test", "to": "x@y.test"}, format="json")
        self.assertEqual(SiteEmailSetting.get().host, "")
        for call in build.call_args_list:
            self.assertNotIn("smtp.other.test", repr(call))
