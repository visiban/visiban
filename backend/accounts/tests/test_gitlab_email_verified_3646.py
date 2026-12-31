"""GitLab's own ``email_verified`` claim on a first sign-in (#3646).

Most tests go through the real ``/accounts/gitlab/login/callback/``: only the
HTTP calls to GitLab (token exchange, ``/api/v4/user``, ``/oauth/userinfo``)
are answered by a fake, so allauth's own flow hands the adapter its token.
"""
import json
from datetime import timedelta
from unittest import mock
from urllib.parse import parse_qs, urlsplit

import requests
from allauth.account.models import EmailAddress
from allauth.socialaccount.models import SocialAccount, SocialToken
from django.core import mail
from django.core.cache import cache
from django.test import TestCase, override_settings
from django.utils import timezone

from accounts.models import SiteSetting, User
from accounts.tests.social_signup_helpers import (
    FRONTEND, PROVIDERS, WELCOME, callback, gitlab_payload, set_mode,
)
from boards.tests.invite_fixtures import generate_invite
from groups.models import Group, GroupInviteLink, GroupMembership

Mode = SiteSetting.RegistrationMode

GITLAB = "https://gitlab.internal.example"
USERINFO = f"{GITLAB}/oauth/userinfo"
EMAIL = "maya@example.com"
TOKEN = "not-a-real-token"
LOGIN = "/accounts/gitlab/login/"
CALLBACK = "/accounts/gitlab/login/callback/"


def _response(status, body):
    response = requests.Response()
    response.status_code = status
    response.headers["content-type"] = "application/json"
    response._content = (body if isinstance(body, str) else json.dumps(body)).encode()
    return response


def _claims(**changes):
    claims = {"sub": "7", "email": EMAIL, "email_verified": True, **changes}
    return {key: value for key, value in claims.items() if value is not None}


class FakeGitLab:
    def __init__(self):
        self.calls = []
        self.token = TOKEN
        self.userinfo = (200, _claims())

    def __call__(self, session, method, url, **kwargs):
        self.calls.append((url, kwargs))
        if url.endswith("/oauth/token"):
            return _response(200, {"access_token": self.token, "token_type": "Bearer"})
        if url.endswith("/api/v4/user"):
            return _response(200, gitlab_payload(email=EMAIL))
        if url.endswith("/oauth/userinfo"):
            if isinstance(self.userinfo, Exception):
                raise self.userinfo
            return _response(*self.userinfo)
        raise AssertionError("unexpected outbound request")

    @property
    def userinfo_calls(self):
        return [call for call in self.calls if call[0].endswith("/oauth/userinfo")]


@override_settings(
    ROOT_URLCONF="accounts.tests.social_signup_helpers",
    SOCIALACCOUNT_PROVIDERS={
        **PROVIDERS,
        "gitlab": {"APP": {"client_id": "gl-id", "secret": "x", "settings": {"gitlab_url": GITLAB}}},
    },
    FRONTEND_URL=FRONTEND,
    LOGIN_REDIRECT_URL=FRONTEND,
    ACCOUNT_EMAIL_VERIFICATION="optional",
)
class GitLabTestCase(TestCase):
    def setUp(self):
        cache.clear()
        set_mode(Mode.OPEN)
        mail.outbox.clear()
        self.gitlab = FakeGitLab()
        patcher = mock.patch.object(requests.Session, "request", autospec=True, side_effect=self.gitlab)
        patcher.start()
        self.addCleanup(patcher.stop)

    def sign_in(self, **params):
        """Start at the login view and return the callback's response."""
        query = "&".join(f"{key}={value}" for key, value in params.items())
        started = self.client.post(f"{LOGIN}?{query}" if query else LOGIN)
        state = parse_qs(urlsplit(started["Location"]).query)["state"][0]
        with self.captureOnCommitCallbacks(execute=True):
            return self.client.get(CALLBACK, {"code": "c", "state": state})

    def assertSignedUp(self, response):
        self.assertEqual(response.status_code, 302)
        self.assertEqual(response["Location"], f"{FRONTEND}/?signed_up=1")
        user = User.objects.get(email=EMAIL)
        self.assertEqual(self.client.session["_auth_user_id"], str(user.pk))
        self.assertTrue(EmailAddress.objects.get(user=user, email=EMAIL).verified)
        self.assertFalse([m for m in mail.outbox if "confirm-email" in m.body])
        return user

    def assertWelcome(self, response):
        self.assertRedirects(response, WELCOME, fetch_redirect_response=False)
        self.assertFalse(User.objects.filter(email=EMAIL).exists())
        self.assertNotIn(TOKEN, json.dumps(dict(self.client.session)))
        self.assertEqual(mail.outbox, [])


class VerifiedClaimTests(GitLabTestCase):
    def test_account_created_without_welcome_in_every_verification_mode(self):
        for mode in ("none", "optional", "mandatory"):
            with self.subTest(mode=mode), override_settings(ACCOUNT_EMAIL_VERIFICATION=mode):
                User.objects.all().delete()
                self.client.logout()
                cache.clear()
                mail.outbox.clear()
                self.assertSignedUp(self.sign_in())

    def test_text_true_and_another_letter_case_count(self):
        self.gitlab.userinfo = (200, _claims(email_verified="True", email="Maya@Example.COM", sub=7))
        self.assertSignedUp(self.sign_in())

    def test_token_is_sent_as_a_header_to_the_configured_instance(self):
        with mock.patch("accounts.adapter.tls_trust.requests_kwargs", return_value={"verify": "/ca.pem"}):
            self.assertSignedUp(self.sign_in())
        [(url, kwargs)] = self.gitlab.userinfo_calls
        self.assertEqual(url, USERINFO)
        self.assertEqual(kwargs["headers"], {"Authorization": f"Bearer {TOKEN}"})
        self.assertIs(kwargs["allow_redirects"], False)
        self.assertEqual(kwargs["verify"], "/ca.pem")
        self.assertIsNotNone(kwargs["timeout"])
        self.assertNotIn("params", {key for key, value in kwargs.items() if value})
        self.assertEqual(SocialToken.objects.count(), 0)

    def test_emailed_invite_is_granted_at_sign_up_under_mandatory(self):
        sender = User.objects.create_user(username="gadmin", password="p", email="gadmin@acme.test")
        User.objects.filter(pk=sender.pk).update(is_site_admin=True)
        sender.refresh_from_db()
        group = Group.objects.create(name="Platform Team", owner=sender)
        GroupMembership.objects.create(group=group, user=sender, role=GroupMembership.Role.ADMIN)
        link, raw = generate_invite(
            GroupInviteLink,
            group=group, created_by=sender, role=GroupInviteLink.Role.MEMBER,
            expires_at=timezone.now() + timedelta(days=7), single_use=True,
            delivery=GroupInviteLink.Delivery.EMAIL, recipient_email=EMAIL,
        )
        set_mode(Mode.INVITE_ONLY)
        with override_settings(ACCOUNT_EMAIL_VERIFICATION="mandatory"):
            user = self.assertSignedUp(self.sign_in(invite_token=raw))
        self.assertTrue(GroupMembership.objects.filter(group=group, user=user).exists())


class UnverifiedTests(GitLabTestCase):
    REFUSED = {
        "claim false": (200, _claims(email_verified=False)),
        "claim missing": (200, _claims(email_verified=None)),
        "claim one": (200, _claims(email_verified=1)),
        "claim text yes": (200, _claims(email_verified="yes")),
        "another address": (200, _claims(email="other@example.com")),
        "no address": (200, _claims(email=None)),
        "address not text": (200, _claims(email=[EMAIL])),
        "another sub": (200, _claims(sub="8")),
        "no sub": (200, _claims(sub=None)),
        "not an object": (200, [_claims()]),
        "invalid JSON": (200, "<html>"),
        "unauthorized": (401, _claims()),
        "redirect": (302, _claims()),
        "created": (201, _claims()),
        "timeout": requests.Timeout(f"{USERINFO} {TOKEN} {EMAIL}"),
        "connection": requests.ConnectionError(f"{USERINFO} {TOKEN} {EMAIL}"),
    }

    def test_anything_else_reaches_welcome(self):
        for name, answer in self.REFUSED.items():
            with self.subTest(name):
                cache.clear()
                self.gitlab.userinfo = answer
                self.gitlab.calls.clear()
                self.assertWelcome(self.sign_in())
                self.assertEqual(len(self.gitlab.userinfo_calls), 1)

    def test_failures_log_no_token_address_or_url(self):
        for name in ("unauthorized", "invalid JSON", "timeout", "connection"):
            with self.subTest(name), self.assertLogs("accounts.adapter", "WARNING") as logs:
                cache.clear()
                self.gitlab.userinfo = self.REFUSED[name]
                self.assertWelcome(self.sign_in())
                output = "\n".join(logs.output)
                for secret in (TOKEN, EMAIL, GITLAB):
                    self.assertNotIn(secret, output)

    def test_no_token_reads_nothing(self):
        response = callback(self.client, "gitlab", gitlab_payload(email=EMAIL))
        self.assertWelcome(response)
        self.assertEqual(self.gitlab.calls, [])

    def test_no_address_reads_nothing(self):
        response = callback(self.client, "gitlab", gitlab_payload(email=None), token=TOKEN)
        self.assertRedirects(response, WELCOME, fetch_redirect_response=False)
        self.assertEqual(self.gitlab.calls, [])


class NotCalledTests(GitLabTestCase):
    def linked_user(self, **kwargs):
        user = User.objects.create_user(username="maya", email=EMAIL, **kwargs)
        SocialAccount.objects.create(user=user, provider="gitlab", uid="7")
        return user

    def test_linked_identity(self):
        user = self.linked_user(password="p")
        self.sign_in()
        self.assertEqual(self.client.session["_auth_user_id"], str(user.pk))
        self.assertEqual(self.gitlab.userinfo_calls, [])

    def test_connect(self):
        user = User.objects.create_user(username="maya", email=EMAIL)
        self.client.force_login(user)
        self.sign_in(process="connect")
        self.assertTrue(SocialAccount.objects.filter(user=user, provider="gitlab").exists())
        self.assertEqual(self.gitlab.userinfo_calls, [])

    def test_reauthentication(self):
        self.client.force_login(self.linked_user())
        self.sign_in(process="redirect", next="/")
        self.assertTrue(self.gitlab.calls)
        self.assertEqual(self.gitlab.userinfo_calls, [])

    def test_other_providers(self):
        payload = {"id": 7, "login": "maya", "email": None, "emails": [
            {"email": EMAIL, "primary": True, "verified": False},
        ]}
        response = callback(self.client, "github", payload, token=TOKEN)
        self.assertRedirects(response, WELCOME, fetch_redirect_response=False)
        response = callback(self.client, "google", {"sub": "7", "email": EMAIL}, token=TOKEN)
        self.assertRedirects(response, WELCOME, fetch_redirect_response=False)
        self.assertEqual(self.gitlab.calls, [])


class CollisionTests(GitLabTestCase):
    def test_existing_address_is_still_sent_to_login_not_signed_in(self):
        User.objects.create_user(username="holder", password="p", email=EMAIL)
        response = self.sign_in()
        self.assertIn("auth_error=account_exists", response["Location"])
        self.assertNotIn("_auth_user_id", self.client.session)
        self.assertFalse(SocialAccount.objects.exists())

    def test_confirmed_address_names_the_other_provider(self):
        # The provider is named only for a verified address, so GitLab's
        # claim has to be read before the collision check.
        holder = User.objects.create_user(username="holder", email=EMAIL)
        SocialAccount.objects.create(user=holder, provider="github", uid="99")
        location = self.sign_in()["Location"]
        self.assertIn("auth_error=account_exists_provider", location)
        self.assertIn("via=github", location)
