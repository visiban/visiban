"""The site setting "Require email confirmation": who may change it, and how (#3647).

The rules live in ``accounts.email_confirmation_setting`` and are shared by the
admin API and the Django admin form. The automatic turn-on is covered in
``test_email_confirmation_turn_on_3647.py``.
"""

import re
import threading
from unittest import skipUnless
from unittest.mock import patch

from allauth.account.models import EmailAddress
from django.core import mail
from django.core.cache import cache
from django.db import connection, connections, transaction
from django.test import Client, SimpleTestCase, TestCase, TransactionTestCase, override_settings
from django.urls import reverse
from rest_framework.test import APIClient

from accounts import email_confirmation_setting
from accounts.admin import SiteSettingAdminForm
from accounts.admin_views import SiteSettingSerializer
from accounts.models import AdminActionLog, PersonalAccessToken, SiteEmailSetting, SiteSetting, User
from accounts.sign_in_confirmation import account_email_is_confirmed
from boards.tests.lock_wait import assert_blocked_on_lock
from visiban.mail import account_mail_available

SETTINGS = "/api/v1/admin/settings/"
STATUS = "/api/v1/admin/settings/email-confirmation/"
SEND_LINK = "/api/v1/admin/settings/email-confirmation/send-link/"
PASSWORD = "Sup3rS3cr3t!xyz"
FIELD = "require_email_confirmation"
DB_BACKEND = "visiban.mail.DatabaseAwareEmailBackend"
CONSOLE = "django.core.mail.backends.console.EmailBackend"

# The suite may run with EMAIL_VERIFICATION set; these tests choose for themselves.
site_setting_decides = override_settings(ACCOUNT_EMAIL_VERIFICATION=None)
no_mail = override_settings(EMAIL_BACKEND=CONSOLE)


class Base:
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        SiteSetting.objects.all().delete()
        self.admin = User.objects.create_superuser("root3647", "Root3647@example.com", PASSWORD)
        self.client = APIClient()
        self.client.force_login(self.admin)

    def confirm(self, user=None):
        user = user or self.admin
        return EmailAddress.objects.create(
            user=user, email=user.email.lower(), verified=True, primary=True
        )

    def store(self, value, **extra):
        SiteSetting.objects.update_or_create(pk=1, defaults={FIELD: value, **extra})

    def stored(self):
        return SiteSetting.objects.get(pk=1).require_email_confirmation

    def patch(self, client=None, **data):
        return (client or self.client).patch(SETTINGS, data, format="json")

    def rows(self):
        return list(
            AdminActionLog.objects.filter(action__startswith=FIELD)
            .order_by("pk")
            .values_list("action", "actor_id", "source", "metadata")
        )

    def assert_refused(self, response, reason):
        self.assertEqual(response.status_code, 400, response.content[:300])
        self.assertEqual(
            response.json(), {FIELD: [email_confirmation_setting.BLOCKED_MESSAGES[reason]]}
        )


@site_setting_decides
class SettingsApiTests(Base, TestCase):
    def test_reads_the_value_in_effect_and_where_it_comes_from(self):
        for value, expected in (
            (None, (False, "optional", "default")),
            (False, (False, "optional", "stored")),
            (True, (True, "mandatory", "stored")),
        ):
            with self.subTest(value=value):
                self.store(value)
                body = self.client.get(SETTINGS).json()
                self.assertEqual(
                    (body[FIELD], body["email_confirmation_mode"], body["email_confirmation_source"]),
                    expected,
                )
                self.assertNotIn("email_confirmation_requested_by", body)

    def test_turning_it_on_and_off(self):
        self.confirm()
        body = self.patch(**{FIELD: True}).json()
        # The answer holds the new value although this request had read the old one.
        self.assertEqual(
            (body[FIELD], body["email_confirmation_mode"], body["email_confirmation_source"]),
            (True, "mandatory", "stored"),
        )
        self.assertIs(self.stored(), True)
        self.assertIs(self.patch(**{FIELD: False}).json()[FIELD], False)
        self.assertIs(self.stored(), False)
        self.assertEqual(self.rows(), [
            (f"{FIELD}.enabled", self.admin.pk, "admin_api", {"from": None, "to": True}),
            (f"{FIELD}.disabled", self.admin.pk, "admin_api", {"from": True, "to": False}),
        ])

    def test_off_while_undecided_is_a_decision(self):
        response = self.patch(**{FIELD: False})
        self.assertEqual(response.json()["email_confirmation_source"], "stored")
        self.assertIs(self.stored(), False)
        self.assertEqual(
            self.rows(),
            [(f"{FIELD}.disabled", self.admin.pk, "admin_api", {"from": None, "to": False})],
        )
        self.patch(**{FIELD: False})
        self.assertEqual(len(self.rows()), 1, "a value that did not change is not logged")

    def test_another_setting_leaves_it_undecided(self):
        self.assertEqual(self.patch(uploads_enabled=False).status_code, 200)
        self.assertIsNone(self.stored())

    def test_null_is_refused(self):
        self.store(True)
        self.assertEqual(self.patch(**{FIELD: None}).status_code, 400)
        self.assertIs(self.stored(), True)

    def test_the_mode_and_source_are_read_only(self):
        self.assertEqual(
            self.patch(email_confirmation_mode="mandatory", email_confirmation_source="stored").status_code,
            200,
        )
        self.assertIsNone(self.stored())

    def test_on_needs_a_confirmed_address(self):
        EmailAddress.objects.create(user=self.admin, email="other@example.com", verified=True)
        self.assert_refused(self.patch(**{FIELD: True}, uploads_enabled=False), "own_email_unconfirmed")
        self.assertIsNone(self.stored())
        self.assertTrue(SiteSetting.objects.get(pk=1).uploads_enabled, "nothing else was saved")

    def test_on_needs_working_mail(self):
        self.confirm()
        with no_mail:
            self.assert_refused(self.patch(**{FIELD: True}), "mail_unavailable")

    def test_on_is_refused_in_demo_mode(self):
        # The demo fence refuses the write itself, so ask the rule the view uses.
        self.confirm()
        with override_settings(DEMO_MODE=True):
            self.assertEqual(self.patch(**{FIELD: True}).status_code, 403)
            self.assertEqual(
                email_confirmation_setting.change_refusal(self.admin, True, SiteSetting()),
                email_confirmation_setting.BLOCKED_MESSAGES["demo_mode"],
            )
        self.assertFalse(SiteSetting.objects.filter(require_email_confirmation=True).exists())

    def test_only_turning_it_on_is_guarded(self):
        self.store(True)
        with no_mail:
            self.assertEqual(self.patch(**{FIELD: True}).status_code, 200, "it is already on")
            self.assertEqual(self.patch(**{FIELD: False}).status_code, 200)

    def test_the_guard_runs_again_on_the_locked_row(self):
        self.confirm()
        answers = iter([None, "locked says no"])
        with patch("accounts.email_confirmation_setting.change_refusal", side_effect=lambda *a: next(answers)):
            response = self.patch(**{FIELD: True}, uploads_enabled=False)
        self.assertEqual((response.status_code, response.json()), (400, {FIELD: ["locked says no"]}))
        self.assertIsNone(self.stored())
        self.assertTrue(SiteSetting.objects.get(pk=1).uploads_enabled)

    def test_a_token_with_the_admin_scope_may_change_it(self):
        self.confirm()
        for scopes, expected in ((["read", "write"], 403), (["read", "write", "admin"], 200)):
            with self.subTest(scopes=scopes):
                _, raw = PersonalAccessToken.generate(self.admin, f"t{len(scopes)}", scopes=scopes)
                client = APIClient()
                client.credentials(HTTP_AUTHORIZATION=f"Token {raw}")
                self.assertEqual(self.patch(client, **{FIELD: True}).status_code, expected)
        self.assertIs(self.stored(), True)

    def test_a_member_may_not(self):
        client = APIClient()
        client.force_login(User.objects.create_user("m3647", "m3647@example.com", PASSWORD))
        self.assertEqual(self.patch(client, **{FIELD: True}).status_code, 403)
        self.assertEqual(client.get(STATUS).status_code, 403)
        self.assertEqual(client.post(SEND_LINK).status_code, 403)
        self.assertEqual(APIClient().get(STATUS).status_code, 401)

    def test_a_serializer_without_its_inputs_refuses(self):
        no_actor = SiteSettingSerializer(data={FIELD: True}, partial=True, current=SiteSetting())
        self.assertFalse(no_actor.is_valid())
        self.confirm()
        no_row = SiteSettingSerializer(data={FIELD: True}, partial=True, actor=self.admin)
        self.assertFalse(no_row.is_valid())


class PinnedTests(Base, TestCase):
    """The environment variable, or an extension, fixes the mode."""

    PINS = (("mandatory", True), ("optional", False), ("none", False))

    def test_the_value_read_can_be_sent_back_and_is_not_stored(self):
        for mode, value in self.PINS:
            for stored in (None, False, True):
                with self.subTest(mode=mode, stored=stored), override_settings(
                    ACCOUNT_EMAIL_VERIFICATION=mode
                ):
                    self.store(stored)
                    body = self.client.get(SETTINGS).json()
                    self.assertEqual(
                        (body[FIELD], body["email_confirmation_mode"], body["email_confirmation_source"]),
                        (value, mode, "environment"),
                    )
                    response = self.patch(**body)
                    self.assertEqual(response.status_code, 200, response.content[:300])
                    self.assertEqual(response.json(), body)
                    self.assertIs(self.stored(), stored)
        self.assertEqual(self.rows(), [])

    def test_another_value_is_refused(self):
        self.confirm()
        for mode, value in self.PINS:
            with self.subTest(mode=mode), override_settings(ACCOUNT_EMAIL_VERIFICATION=mode):
                self.assert_refused(self.patch(**{FIELD: not value}), "pinned")

    @override_settings(ACCOUNT_EMAIL_VERIFICATION="optional")
    def test_a_link_only_confirms(self):
        self.assertEqual(self.client.get(STATUS).json()["blocked_reason"], "pinned")
        response = self.client.post(SEND_LINK)
        self.assertEqual((response.status_code, response.json()["turns_on_setting"]), (200, False))
        self.assertIsNone(SiteSetting.objects.get_or_create(pk=1)[0].email_confirmation_requested_by)


@site_setting_decides
class StatusTests(Base, TestCase):
    def user(self, name, email, **extra):
        return User.objects.create_user(name, email, PASSWORD, **extra)

    def test_counts(self):
        self.confirm()
        case = self.user("case", "Case@Example.com")
        self.confirm(case)
        self.user("unconfirmed", "a_b@example.com")
        # Not the account email, not verified, and a near miss for a LIKE pattern.
        second = self.user("second", "second@example.com")
        EmailAddress.objects.create(user=second, email="else@example.com", verified=True)
        EmailAddress.objects.create(user=second, email="second@example.com", verified=False)
        like = self.user("like", "c_d@example.com")
        EmailAddress.objects.create(user=like, email="cxd@example.com", verified=True)
        self.user("admin2", "admin2@example.com", is_site_admin=True)
        self.user("blank", "")
        self.user("gone", "gone@example.com", is_active=False)
        self.user("gone_blank", "", is_active=False)
        body = self.client.get(STATUS).json()
        self.assertEqual(body, {
            "own_email_confirmed": True,
            "mail_available": True,
            "link_requested": False,
            "unconfirmed_active_users": 4,
            "unconfirmed_site_admins": 1,
            "active_users_without_email": 1,
            "blocked_reason": None,
        })
        by_rule = sum(
            not account_email_is_confirmed(user) for user in User.objects.filter(is_active=True)
        )
        self.assertEqual(
            by_rule, body["unconfirmed_active_users"] + body["active_users_without_email"]
        )

    def test_blocked_reason_names_what_to_fix_first(self):
        self.assertEqual(self.client.get(STATUS).json()["blocked_reason"], "own_email_unconfirmed")
        with no_mail:
            body = self.client.get(STATUS).json()
            self.assertEqual((body["blocked_reason"], body["mail_available"]), ("mail_unavailable", False))
        with override_settings(DEMO_MODE=True):
            self.assertEqual(self.client.get(STATUS).json()["blocked_reason"], "demo_mode")
        self.assertEqual(email_confirmation_setting.blocked_reason(None), "own_email_unconfirmed")

    def test_link_requested_is_the_callers_own_request(self):
        self.client.post(SEND_LINK)
        self.assertIs(self.client.get(STATUS).json()["link_requested"], True)
        other = User.objects.create_superuser("root2", "root2@example.com", PASSWORD)
        client = APIClient()
        client.force_login(other)
        self.assertIs(client.get(STATUS).json()["link_requested"], False)
        self.store(False)
        self.assertIs(self.client.get(STATUS).json()["link_requested"], False)


@site_setting_decides
class SendLinkTests(Base, TestCase):
    def assert_code(self, response, http_status, code):
        self.assertEqual((response.status_code, response.json()["code"]), (http_status, code))
        self.assertTrue(response.json()["detail"])

    def test_an_admin_without_an_address_row_gets_a_link(self):
        self.assertFalse(EmailAddress.objects.exists())
        response = self.client.post(SEND_LINK)
        self.assertEqual((response.status_code, response.json()["turns_on_setting"]), (200, True))
        self.assertEqual([m.to for m in mail.outbox], [["root3647@example.com"]])
        self.assertRegex(mail.outbox[0].body, r"https?://\S+")
        row = SiteSetting.objects.get(pk=1)
        self.assertEqual(row.email_confirmation_requested_by, self.admin.pk)
        self.assertIsNone(row.require_email_confirmation, "asking decides nothing")

    def test_a_decided_setting_is_left_alone(self):
        for value in (False, True):
            with self.subTest(value=value):
                cache.clear()
                self.store(value, email_confirmation_requested_by=None)
                response = self.client.post(SEND_LINK)
                self.assertIs(response.json()["turns_on_setting"], False)
                self.assertIsNone(SiteSetting.objects.get(pk=1).email_confirmation_requested_by)

    def test_the_wait_between_links(self):
        self.client.post(SEND_LINK)
        response = self.client.post(SEND_LINK)
        self.assert_code(response, 429, "cooldown")
        self.assertEqual(response["Retry-After"], "180")
        self.assertEqual(len(mail.outbox), 1)

    @override_settings(ACCOUNT_EMAIL_CONFIRMATION_COOLDOWN=0)
    def test_the_hourly_allowance(self):
        codes = [self.client.post(SEND_LINK).status_code for _ in range(6)]
        self.assertEqual(codes, [200] * 5 + [429])
        self.assertEqual(self.client.post(SEND_LINK)["Retry-After"], "3600")

    def test_refusals_record_and_send_nothing(self):
        def nothing():
            self.assertEqual(mail.outbox, [])
            self.assertFalse(
                SiteSetting.objects.filter(email_confirmation_requested_by__isnull=False).exists()
            )

        with no_mail:
            self.assert_code(self.client.post(SEND_LINK), 409, "mail_unavailable")
        nothing()
        other = User.objects.create_user("o3647", "o3647@example.com", PASSWORD)
        taken = EmailAddress.objects.create(user=other, email="root3647@example.com", verified=True)
        self.assert_code(self.client.post(SEND_LINK), 409, "email_in_use")
        nothing()
        taken.delete()
        EmailAddress.objects.all().delete()
        self.confirm()
        self.assert_code(self.client.post(SEND_LINK), 409, "already_confirmed")
        nothing()
        User.objects.filter(pk=self.admin.pk).update(email="")
        self.assert_code(self.client.post(SEND_LINK), 409, "no_email")
        nothing()

    def test_a_token_is_refused(self):
        _, raw = PersonalAccessToken.generate(self.admin, "t", scopes=["read", "write", "admin"])
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Token {raw}")
        self.assertEqual(client.post(SEND_LINK).status_code, 403)
        self.assertEqual(client.get(STATUS).status_code, 200)
        self.assertEqual(mail.outbox, [])

    def test_a_mail_server_that_refuses(self):
        with (
            patch("accounts.admin_views.send_link", side_effect=OSError("root3647@example.com")),
            self.assertLogs("accounts.admin_views", "WARNING") as logs,
        ):
            self.assert_code(self.client.post(SEND_LINK), 502, "send_failed")
        self.assertNotIn("@", logs.output[0])

    @override_settings(DEMO_MODE=True)
    def test_the_demo_refuses_it(self):
        self.assertEqual(self.client.post(SEND_LINK).status_code, 403)
        self.assertEqual(mail.outbox, [])


@override_settings(
    STORAGES={
        "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
        "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
    }
)
class DjangoAdminTests(Base, TestCase):
    def setUp(self):
        super().setUp()
        SiteSetting.get()
        self.client = Client()
        self.client.force_login(self.admin)
        self.url = reverse("admin:accounts_sitesetting_change", args=[1])

    def form(self):
        return self.client.get(self.url).context["adminform"].form

    def save(self, **data):
        version = self.form()["row_version"].value()
        return self.client.post(
            self.url, {"registration_mode": "open", "row_version": version, **data}
        )

    @site_setting_decides
    def test_undecided_is_shown_and_survives_another_change(self):
        form = self.form()
        self.assertNotIn("email_confirmation_requested_by", form.fields)
        self.assertEqual([c[0] for c in form.fields[FIELD].widget.choices], ["unknown", "true", "false"])
        self.assertEqual(form[FIELD].value(), None)
        for extra in ({FIELD: "unknown"}, {}):
            with self.subTest(extra=extra):
                self.store(None, uploads_enabled=True)
                self.assertEqual(self.save(**extra).status_code, 302)
                self.assertFalse(SiteSetting.objects.get(pk=1).uploads_enabled)
                self.assertIsNone(self.stored())
        self.assertEqual(self.rows(), [])

    @site_setting_decides
    def test_a_decision_cannot_be_taken_back(self):
        for value in (True, False):
            self.store(value)
            self.assertEqual(
                [c[0] for c in self.form().fields[FIELD].widget.choices], ["true", "false"]
            )
            for extra in ({FIELD: "unknown"}, {}):
                with self.subTest(value=value, extra=extra):
                    self.assertEqual(self.save(**extra).status_code, 302)
                    self.assertIs(self.stored(), value)

    @site_setting_decides
    def test_the_guard_and_the_log(self):
        response = self.save(**{FIELD: "true"})
        self.assertEqual(response.status_code, 200)
        messages = email_confirmation_setting.BLOCKED_MESSAGES
        self.assertEqual(
            response.context["adminform"].form.errors[FIELD], [messages["own_email_unconfirmed"]]
        )
        self.confirm()
        with no_mail:
            response = self.save(**{FIELD: "true"})
            self.assertEqual(
                response.context["adminform"].form.errors[FIELD], [messages["mail_unavailable"]]
            )
        self.assertIsNone(self.stored())
        self.assertEqual(self.save(**{FIELD: "true"}).status_code, 302)
        self.assertEqual(self.save(**{FIELD: "false"}).status_code, 302)
        self.assertEqual([row[0::2] for row in self.rows()], [
            (f"{FIELD}.enabled", "django_admin"), (f"{FIELD}.disabled", "django_admin"),
        ])

    @site_setting_decides
    def test_the_guard_runs_again_on_the_locked_row(self):
        self.confirm()
        answers = iter([None, "locked says no"])
        with patch("accounts.admin.change_refusal", side_effect=lambda *a: next(answers)):
            response = self.save(**{FIELD: "true"})
        self.assertRedirects(response, self.url, fetch_redirect_response=False)
        self.assertIsNone(self.stored())
        page = self.client.get(response.url)
        self.assertEqual([str(m) for m in page.context["messages"]], ["locked says no"])

    @site_setting_decides
    def test_a_form_without_an_administrator_refuses(self):
        form = SiteSettingAdminForm(
            {"registration_mode": "open", FIELD: "true"}, instance=SiteSetting.get()
        )
        self.assertIn(FIELD, form.errors)

    @override_settings(ACCOUNT_EMAIL_VERIFICATION="none")
    def test_read_only_while_pinned(self):
        self.confirm()
        field = self.form().fields[FIELD]
        self.assertTrue(field.disabled)
        self.assertIn("EMAIL_VERIFICATION", field.help_text)
        self.assertEqual(self.save(**{FIELD: "true"}).status_code, 302)
        self.assertIsNone(self.stored())


class AccountMailAvailableTests(TestCase):
    def test_backends(self):
        smtp = "django.core.mail.backends.smtp.EmailBackend"
        real = "visiban@corp.test"
        for backend, debug, host, sender, expected in (
            ("", False, "mail", real, False),
            (CONSOLE, False, "mail", real, False),
            ("django.core.mail.backends.dummy.EmailBackend", False, "mail", real, False),
            ("django.core.mail.backends.filebased.EmailBackend", False, "mail", real, False),
            ("anymail.backends.mailgun.EmailBackend", False, "", "", True),
            (smtp, False, "mail", real, True),
            (smtp, False, "", real, False),
            (smtp, False, "mail", "noreply@example.com", False),
            (DB_BACKEND, False, "mail", real, True),
            (DB_BACKEND, False, "mail", "noreply@example.com", False),
            (DB_BACKEND, True, "mail", real, False),
        ):
            with self.subTest(backend=backend, debug=debug, host=host, sender=sender), override_settings(
                EMAIL_BACKEND=backend, DEBUG=debug, EMAIL_HOST=host, DEFAULT_FROM_EMAIL=sender
            ):
                self.assertIs(account_mail_available(), expected)

    @override_settings(EMAIL_BACKEND=DB_BACKEND, DEBUG=True)
    def test_the_stored_configuration(self):
        cfg = SiteEmailSetting.get()
        cfg.config_source = SiteEmailSetting.ConfigSource.DATABASE
        cfg.save()
        self.assertIs(account_mail_available(), False, "incomplete")
        cfg.host, cfg.from_email = "mail.corp.test", "visiban@corp.test"
        cfg.save()
        self.assertIs(account_mail_available(), True)


class NamesTests(SimpleTestCase):
    def test_reasons_are_short_codes(self):
        for code in email_confirmation_setting.BLOCKED_MESSAGES:
            self.assertRegex(code, re.compile(r"^[a-z_]+$"))


@skipUnless(connection.vendor == "postgresql", "row locks are only observable on PostgreSQL")
@site_setting_decides
class ConcurrentPatchTests(Base, TransactionTestCase):
    def test_a_second_patch_waits_and_logs_what_really_changed(self):
        self.confirm()
        SiteSetting.get()
        results = []

        def turn_off():
            try:
                client = APIClient()
                client.force_login(self.admin)
                results.append(self.patch(client, **{FIELD: False}).status_code)
            finally:
                connections.close_all()

        with transaction.atomic():
            setting = SiteSetting.objects.select_for_update().get(pk=1)
            waiter = threading.Thread(target=turn_off)
            waiter.start()
            assert_blocked_on_lock(self, waiter, "the second PATCH must wait for the row")
            setting.require_email_confirmation = True
            setting.save(update_fields=[FIELD])
        waiter.join(30)
        self.assertEqual(results, [200])
        self.assertIs(self.stored(), False)
        self.assertEqual([row[3] for row in self.rows()], [{"from": True, "to": False}])
