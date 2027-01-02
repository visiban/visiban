"""After a password reset, the owner is told which sign-in providers and other addresses the account has.

A reset keeps the account's connected providers and confirmed addresses. Its
notice names the providers, lists the other addresses in masked form and says
where to remove one (``accounts.credentials.finalize_password_reset``).
"""

import os
import re
from io import StringIO
from unittest.mock import patch
from urllib.parse import parse_qs, urlparse

from allauth.account.forms import default_token_generator
from allauth.account.models import EmailAddress
from allauth.account.signals import password_reset
from allauth.account.utils import user_pk_to_url_str
from allauth.socialaccount.models import SocialAccount
from allauth.socialaccount.providers.github.views import GitHubOAuth2Adapter
from allauth.socialaccount.providers.oauth2.client import OAuth2Client
from django.core import mail
from django.core.cache import cache
from django.core.management import call_command
from django.db import transaction
from django.test import SimpleTestCase, TestCase, override_settings
from rest_framework.test import APIClient

from accounts import credentials
from accounts.models import User
from accounts.no_password_notices import FIRST_PASSWORD_NOTICE_LIMIT, masked_address
from accounts.social_connect import linked_provider_names
from accounts.tests.test_password_reset import _redeem_via_allauth_html_page

RESET_CONFIRM_URL = "/api/v1/auth/password/reset/confirm/"
PASSWORD = "pass12345678"  # gitleaks:allow -- test-only fixture password
NEW_PASSWORD = "NewPassword9876"  # gitleaks:allow -- test-only fixture password
RESET_SUBJECT = "The password on your Visiban account was reset"
FIRST_SUBJECT = "A password was set on your Visiban account"
PROVIDER_UID = "uid-7319.58"
PROVIDER_EMAIL = "someone@provider.example"
OIDC = {"openid_connect": {"APPS": [{"provider_id": "oidc", "name": "Acme SSO", "client_id": "x"}]}}


class ResetProviderNoticeTests(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)

    def _account(self, *providers, password=PASSWORD, second=True):
        user = User.objects.create_user(username="owner", email="owner@one.example", password=password)
        if password is None:
            user.set_unusable_password()
            user.save()
        for email, verified in (("owner@one.example", True), ("owner@two.example", True), ("no@three.example", False)):
            if email == "owner@two.example" and not second:
                continue
            EmailAddress.objects.create(
                user=user, email=email, verified=verified, primary=email == "owner@one.example"
            )
        for index, provider in enumerate(providers):
            SocialAccount.objects.create(
                user=user, provider=provider, uid=f"{PROVIDER_UID}-{index}",
                extra_data={"email": PROVIDER_EMAIL, "login": "provider-login"},
            )
        return user

    def _reset_rest(self, user):
        with self.captureOnCommitCallbacks(execute=True):
            response = APIClient().post(RESET_CONFIRM_URL, {
                "uid": user_pk_to_url_str(user),
                "token": default_token_generator.make_token(user),
                "new_password1": NEW_PASSWORD, "new_password2": NEW_PASSWORD,
            })
        self.assertEqual(response.status_code, 200, response.content)

    def _reset_html(self, user):
        with override_settings(ROOT_URLCONF="accounts.tests.allauth_reset_urls"), \
                self.captureOnCommitCallbacks(execute=True):
            response = _redeem_via_allauth_html_page(
                user_pk_to_url_str(user), default_token_generator.make_token(user), NEW_PASSWORD
            )
        self.assertEqual(response.status_code, 302)

    def _reset_signal_only(self, user):
        with self.captureOnCommitCallbacks(execute=True):
            password_reset.send(sender=User, request=None, user=user)

    @override_settings(SOCIALACCOUNT_PROVIDERS={"github": {"APP": {"client_id": "id", "secret": "s"}}})
    def test_a_connected_provider_still_signs_in_after_a_reset(self):
        user = self._account("github")
        self._reset_rest(user)
        client = APIClient()
        start = client.post("/accounts/github/login/")
        state = parse_qs(urlparse(start["Location"]).query)["state"][0]

        def complete_login(adapter, request, app, token, **kwargs):
            return adapter.get_provider().sociallogin_from_response(
                request, {"id": f"{PROVIDER_UID}-0", "login": "provider-login", "email": None}
            )

        with patch.object(GitHubOAuth2Adapter, "complete_login", complete_login), patch.object(
            OAuth2Client, "get_access_token", return_value={"access_token": "t"}
        ):
            client.get("/accounts/github/login/callback/", {"code": "c", "state": state})
        self.assertEqual(client.session["_auth_user_id"], str(user.pk))

    def _sent(self):
        return sorted((message.subject, *message.to) for message in mail.outbox)

    def test_every_reset_route_sends_one_notice_per_address(self):
        for route in (self._reset_rest, self._reset_html, self._reset_signal_only):
            with self.subTest(route=route.__name__), transaction.atomic():
                user = self._account("github", "google")
                mail.outbox = []
                route(user)
                self.assertEqual(
                    self._sent(),
                    [(RESET_SUBJECT, "owner@one.example"), (RESET_SUBJECT, "owner@two.example")],
                )
                for message in mail.outbox:
                    self.assertIn("\n- GitHub\n- Google\n", message.body)
                    self.assertIn("Settings, then Security", message.body)
                self.assertEqual(user.socialaccount_set.count(), 2)
                transaction.set_rollback(True)

    def test_a_first_password_from_a_reset_names_the_providers_in_its_own_notice(self):
        for route in (self._reset_rest, self._reset_html):
            with self.subTest(route=route.__name__), transaction.atomic():
                user = self._account("gitlab", password=None)
                mail.outbox = []
                route(user)
                self.assertEqual(
                    self._sent(),
                    [(FIRST_SUBJECT, "owner@one.example"), (FIRST_SUBJECT, "owner@two.example")],
                )
                for message in mail.outbox:
                    self.assertIn("\n- GitLab\n", message.body)
                    self.assertIn("Settings, then Security", message.body)
                transaction.set_rollback(True)

    def _others(self):
        """``{recipient: the addresses its message lists}``."""
        return {m.to[0]: re.findall(r"^- (\S*@\S*)$", m.body, re.M) for m in mail.outbox}

    OTHERS = {"owner@one.example": ["o***@t***.example"], "owner@two.example": ["o***@o***.example"]}

    def test_every_reset_route_lists_the_other_addresses(self):
        routes = (
            self._reset_rest, self._reset_html, self._reset_signal_only, self._operator_reset, self._admin_set,
        )
        for route in routes:
            for providers in ((), ("github",)):
                with self.subTest(route=route.__name__, providers=providers), transaction.atomic():
                    user = self._account(*providers)
                    mail.outbox = []
                    route(user)
                    self.assertEqual(
                        self._sent(),
                        [(RESET_SUBJECT, "owner@one.example"), (RESET_SUBJECT, "owner@two.example")],
                    )
                    self.assertEqual(self._others(), self.OTHERS)
                    for message in mail.outbox:
                        self.assertIn("open the /accounts/email/ page", message.body)
                        self.assertEqual("sign-in providers" in message.body, bool(providers))
                    transaction.set_rollback(True)

    def test_an_unconfirmed_account_email_is_still_listed(self):
        user = self._account()
        EmailAddress.objects.filter(user=user, email="owner@one.example").update(verified=False)
        self._operator_reset(user)
        self.assertEqual(self._others()["owner@two.example"], ["o***@o***.example"])

    def test_a_first_password_notice_lists_the_other_addresses(self):
        for route in (self._reset_rest, self._reset_html):
            with self.subTest(route=route.__name__), transaction.atomic():
                user = self._account(password=None)
                mail.outbox = []
                route(user)
                self.assertEqual({m.subject for m in mail.outbox}, {FIRST_SUBJECT})
                self.assertEqual(self._others(), self.OTHERS)
                transaction.set_rollback(True)

    def test_the_list_has_every_address_when_the_recipients_are_capped(self):
        user = self._account()
        for index in range(FIRST_PASSWORD_NOTICE_LIMIT + 2):
            EmailAddress.objects.create(user=user, email=f"{index}@more.example", verified=True)
        self._reset_rest(user)
        self.assertEqual(len(mail.outbox), FIRST_PASSWORD_NOTICE_LIMIT)
        for addresses in self._others().values():
            self.assertEqual(len(addresses), FIRST_PASSWORD_NOTICE_LIMIT + 3)

    def test_an_account_with_nothing_to_list_gets_no_notice(self):
        for route in (self._reset_rest, self._reset_html, self._reset_signal_only):
            with self.subTest(route=route.__name__), transaction.atomic():
                user = self._account(second=False)
                mail.outbox = []
                route(user)
                self.assertEqual(mail.outbox, [])
                transaction.set_rollback(True)

    def test_a_first_password_with_no_provider_keeps_its_notice_unchanged(self):
        user = self._account(password=None, second=False)
        self._reset_rest(user)
        self.assertEqual({m.subject for m in mail.outbox}, {FIRST_SUBJECT})
        for message in mail.outbox:
            self.assertNotIn("provider", message.body)
            self.assertIn("were revoked.\n\nIf you did this", message.body)

    def test_a_password_change_sends_no_reset_notice(self):
        user = self._account("github")
        with self.captureOnCommitCallbacks(execute=True):
            credentials.finalize_password_change(user)
        self.assertEqual(mail.outbox, [])

    def test_the_notice_carries_display_names_and_masked_addresses_only(self):
        self._reset_rest(self._account("github", "github", "oidc"))
        self.assertTrue(mail.outbox)
        for message in mail.outbox:
            for value in (PROVIDER_UID, PROVIDER_EMAIL, "provider-login", "owner", "two.example", "no@", "n***"):
                self.assertNotIn(value, message.body)

    def test_a_rolled_back_reset_sends_nothing(self):
        user = self._account("github")
        with self.captureOnCommitCallbacks(execute=True), self.assertRaises(RuntimeError):
            with transaction.atomic():
                credentials.finalize_password_reset(user)
                raise RuntimeError("roll back")
        self.assertEqual(mail.outbox, [])

    def test_a_mail_failure_keeps_the_reset_and_logs_no_address(self):
        user = self._account("github")
        with patch("django.core.mail.EmailMessage.send", side_effect=OSError("relay down")), \
                self.assertLogs("accounts.email_change", level="WARNING") as logs:
            self._reset_rest(user)
        user.refresh_from_db()
        self.assertTrue(user.check_password(NEW_PASSWORD))
        joined = "\n".join(logs.output)
        self.assertIn(f"user_id={user.pk} exc=OSError", joined)
        for value in ("@", "GitHub", PROVIDER_UID):
            self.assertNotIn(value, joined)

    def test_display_names(self):
        user = self._account("oidc", "github", "github", "other-idp")
        with override_settings(SOCIALACCOUNT_PROVIDERS=OIDC):
            self.assertEqual(linked_provider_names(user), ["Acme SSO", "GitHub (2 accounts)", "other-idp"])
        with override_settings(SOCIALACCOUNT_PROVIDERS={}):
            self.assertEqual(linked_provider_names(user)[0], "SSO")

    def _operator_reset(self, user):
        out = StringIO()
        with patch("getpass.getpass", return_value=NEW_PASSWORD), \
                self.captureOnCommitCallbacks(execute=True):
            call_command("changepassword", user.username, stdout=out)
        return out.getvalue()

    def _admin_set(self, user, **data):
        admin = User.objects.create_superuser(username="adm", password=PASSWORD)
        self.client.force_login(admin)
        data = data or {"password1": NEW_PASSWORD, "password2": NEW_PASSWORD, "usable_password": "true"}
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.post(f"/admin/accounts/user/{user.pk}/password/", data)
        self.assertEqual(response.status_code, 302)

    def _bootstrap_promotion(self, user):
        out = StringIO()
        with patch.dict(os.environ, {"DJANGO_SUPERUSER_USERNAME": user.username}), \
                patch("accounts.management.commands.ensure_site_admin.write_secret_file"), \
                self.captureOnCommitCallbacks(execute=True):
            call_command("ensure_site_admin", stdout=out)
        return out.getvalue()

    def test_operator_and_administrator_passwords_send_one_notice_per_address(self):
        for route in (self._operator_reset, self._admin_set, self._bootstrap_promotion):
            for password in (PASSWORD, None):
                with self.subTest(route=route.__name__, password=password), transaction.atomic():
                    user = self._account("github", "google", password=password)
                    mail.outbox = []
                    route(user)
                    self.assertEqual(
                        self._sent(),
                        [(RESET_SUBJECT, "owner@one.example"), (RESET_SUBJECT, "owner@two.example")],
                    )
                    for message in mail.outbox:
                        self.assertIn("\n- GitHub\n- Google\n", message.body)
                        self.assertIn("Settings, then Security", message.body)
                        self.assertNotIn("reset link", message.body)
                    self.assertEqual(user.socialaccount_set.count(), 2)
                    transaction.set_rollback(True)

    def test_operator_and_administrator_passwords_with_nothing_to_list_send_nothing(self):
        for route in (self._operator_reset, self._admin_set):
            with self.subTest(route=route.__name__), transaction.atomic():
                user = self._account(second=False)
                mail.outbox = []
                output = route(user)
                self.assertEqual(mail.outbox, [])
                self.assertNotIn("sign-in providers", output or "")
                transaction.set_rollback(True)

    def test_the_operator_command_prints_the_provider_names(self):
        output = self._operator_reset(self._account("github", "google"))
        self.assertIn("still connected: GitHub, Google.", output)
        for value in (PROVIDER_UID, PROVIDER_EMAIL, "provider-login"):
            self.assertNotIn(value, output)

    def test_disabling_password_sign_in_sends_no_notice(self):
        user = self._account("github")
        mail.outbox = []
        self._admin_set(user, **{"usable_password": "false", "unset-password": "1"})
        user.refresh_from_db()
        self.assertFalse(user.has_usable_password())
        self.assertEqual(mail.outbox, [])

    def test_the_forced_change_after_an_administrator_password_sends_nothing_more(self):
        user = self._account("github")
        self._admin_set(user)
        user.refresh_from_db()
        self.assertTrue(user.must_change_password)
        mail.outbox = []
        client = APIClient()
        client.force_login(user)
        with self.captureOnCommitCallbacks(execute=True):
            response = client.post("/api/v1/auth/password/change/", {
                "old_password": NEW_PASSWORD,
                "new_password1": f"{NEW_PASSWORD}x", "new_password2": f"{NEW_PASSWORD}x",
            })
        self.assertEqual(response.status_code, 200, response.content)
        user.refresh_from_db()
        self.assertFalse(user.must_change_password)
        self.assertEqual(mail.outbox, [])

    def test_a_mail_failure_keeps_an_operator_or_administrator_password(self):
        for route in (self._operator_reset, self._admin_set):
            with self.subTest(route=route.__name__), transaction.atomic():
                user = self._account("github")
                with patch("django.core.mail.EmailMessage.send", side_effect=OSError("relay down")), \
                        self.assertLogs("accounts.email_change", level="WARNING"):
                    route(user)
                user.refresh_from_db()
                self.assertTrue(user.check_password(NEW_PASSWORD))
                transaction.set_rollback(True)


class MaskedAddressTests(SimpleTestCase):
    def test_what_is_left_of_an_address(self):
        for email, masked in {
            "jordan@example.com": "j***@e***.com",
            " J.Doe@mail.example.co ": "J***@m***.co",
            "9@x.io": "9***@x***.io",
            "call-now@visit-this.site.example": "c***@v***.example",
            "root@localhost": "r***@l***",
            "a@x.someLongerText": "a***@x***",
            "a@x.a1b2": "a***@x***",
            "'quoted'@example.com": "***@e***.com",
            "\u00e9a@\u00e9b.\u00e9c": "***@***",
            "": "***@***",
        }.items():
            with self.subTest(email):
                self.assertEqual(masked_address(email), masked)
