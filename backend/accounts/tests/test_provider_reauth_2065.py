"""Provider re-authentication round trip (#2065).

``POST /api/v1/auth/me/connected-accounts/<provider>/reauth/`` starts an
allauth ``redirect``-process round trip; its callback only records the
``socialaccount`` authentication the webhook take-over gate reads. These tests
pin who may start one, what ``return_to`` may be, and that the callback records
nothing unless the identity that came back is linked to the signed-in user.
"""
from unittest.mock import patch
from urllib.parse import parse_qs, urlparse

from allauth.socialaccount.providers.github.views import GitHubOAuth2Adapter
from allauth.socialaccount.providers.oauth2.client import OAuth2Client
from allauth.account.authentication import AUTHENTICATION_METHODS_SESSION_KEY
from allauth.account.models import EmailAddress
from allauth.socialaccount.adapter import get_adapter
from allauth.socialaccount.internal.flows.login import complete_login
from allauth.socialaccount.internal.statekit import STATES_SESSION_KEY
from allauth.socialaccount.models import SocialAccount, SocialLogin
from allauth.core import context
from django.contrib.auth.models import AnonymousUser
from django.contrib.messages.storage.fallback import FallbackStorage
from django.contrib.sessions.backends.db import SessionStore
from django.test import RequestFactory, TestCase, override_settings
from django.utils.functional import SimpleLazyObject
from rest_framework.test import APIClient

from accounts.authentication import SCOPE_WRITE
from accounts.credentials import session_recently_signed_in_by_provider
from accounts.models import PersonalAccessToken, User
from accounts.social_connect import REAUTH_STATE_KEY, safe_return_path

SPA = "https://app.example.com"
PROVIDERS = {
    "google": {"APP": {"client_id": "g-id", "secret": "g-secret"}},
    "github": {"APP": {"client_id": "gh-id", "secret": "gh-secret"}},
}
RETURN_TO = "/boards/5?settings=webhooks&webhook=7&takeover=1"


def reauth_url(provider: str) -> str:
    return f"/api/v1/auth/me/connected-accounts/{provider}/reauth/"


def _sso_user(username="sso", uid="gh-1"):
    user = User.objects.create_user(username=username, email=f"{username}@example.com")
    user.set_unusable_password()
    user.save()
    SocialAccount.objects.create(user=user, provider="github", uid=uid)
    return user


@override_settings(SOCIALACCOUNT_PROVIDERS=PROVIDERS, FRONTEND_URL=SPA)
class ReauthStartTests(TestCase):
    def setUp(self):
        self.user = _sso_user()
        self.client = APIClient()
        self.client.force_login(self.user)

    def _start(self, provider="github", return_to=RETURN_TO, client=None):
        return (client or self.client).post(
            reauth_url(provider), {"return_to": return_to}, format="json"
        )

    def test_stashes_a_redirect_state_that_returns_to_the_spa(self):
        response = self._start()
        self.assertEqual(response.status_code, 200, response.content)
        url = urlparse(response.json()["authorization_url"])
        self.assertEqual(url.netloc, "github.com")
        state_id = parse_qs(url.query)["state"][0]
        state, *_ = self.client.session[STATES_SESSION_KEY][state_id]
        self.assertEqual(state["process"], "redirect")
        self.assertEqual(state["next"], SPA + RETURN_TO)
        self.assertEqual(state["data"], {REAUTH_STATE_KEY: True})

    def test_refuses_a_return_to_that_leaves_the_site(self):
        for value in (
            None, "", "boards/5", "https://evil.example/", "//evil.example/",
            "/\\evil.example", "\\\\evil.example", "/a b", "/a\r\nSet-Cookie: x",
            "javascript:alert(1)", "/boards/5#x", "/" + "a" * 600, 7,
        ):
            with self.subTest(value=value):
                response = self._start(return_to=value)
                self.assertEqual(response.status_code, 400, response.content)
                self.assertIn("return_to", response.json())
        self.assertNotIn(STATES_SESSION_KEY, self.client.session)

    def test_missing_or_non_object_body_is_refused(self):
        for body in ({}, ["/boards/5"]):
            response = self.client.post(reauth_url("github"), body, format="json")
            self.assertEqual(response.status_code, 400, response.content)

    def test_provider_not_linked_or_not_configured_is_404(self):
        for provider in ("google", "gitlab", "nope"):
            with self.subTest(provider=provider):
                self.assertEqual(self._start(provider=provider).status_code, 404)

    def test_token_and_anonymous_callers_are_refused(self):
        _, raw = PersonalAccessToken.generate(self.user, "t", scopes=[SCOPE_WRITE])
        token_client = APIClient()
        token_client.credentials(HTTP_AUTHORIZATION=f"Token {raw}")
        self.assertEqual(self._start(client=token_client).status_code, 403)
        self.assertIn(self._start(client=APIClient()).status_code, (401, 403))

    def test_safe_return_path_keeps_a_relative_path(self):
        self.assertEqual(safe_return_path(RETURN_TO), RETURN_TO)


@override_settings(SOCIALACCOUNT_PROVIDERS=PROVIDERS, FRONTEND_URL=SPA)
class ReauthCallbackTests(TestCase):
    def setUp(self):
        self.user = _sso_user()

    def _run(self, *, user, uid="gh-1", email="sso@example.com", data=None):
        request = RequestFactory().get("/accounts/github/login/callback/")
        request.session = SessionStore()
        # Lazy, as AuthenticationMiddleware leaves it (#3146).
        request.user = SimpleLazyObject(lambda: user)
        request._messages = FallbackStorage(request)
        login = SocialLogin(
            user=User(email=email),
            account=SocialAccount(provider="github", uid=uid, extra_data={}),
            email_addresses=[EmailAddress(email=email, verified=True, primary=True)],
        )
        login.provider = get_adapter().get_provider(request, "github")
        login.state = {
            "process": "redirect",
            "next": SPA + RETURN_TO,
            "data": {REAUTH_STATE_KEY: True} if data is None else data,
        }
        with context.request_context(request):
            response = complete_login(request, login)
        return request, response

    def test_the_linked_identity_records_a_recent_sign_in_and_returns(self):
        request, response = self._run(user=self.user)
        self.assertEqual(response["Location"], SPA + RETURN_TO)
        self.assertTrue(session_recently_signed_in_by_provider(request, self.user))
        # Nobody was signed out or in.
        self.assertEqual(request.user.pk, self.user.pk)

    def test_another_identity_records_nothing_and_says_so(self):
        _sso_user("other", uid="gh-2")
        for uid in ("gh-2", "gh-unknown"):
            with self.subTest(uid=uid):
                request, response = self._run(user=self.user, uid=uid)
                self.assertEqual(
                    response["Location"], SPA + RETURN_TO + "&reauth_error=identity_mismatch"
                )
                self.assertNotIn(AUTHENTICATION_METHODS_SESSION_KEY, request.session)
        self.assertFalse(SocialAccount.objects.filter(uid="gh-unknown").exists())

    def test_anonymous_inactive_and_forced_change_record_nothing(self):
        request, _ = self._run(user=AnonymousUser())
        self.assertNotIn(AUTHENTICATION_METHODS_SESSION_KEY, request.session)
        for field, value in (("is_active", False), ("must_change_password", True)):
            with self.subTest(field=field):
                User.objects.filter(pk=self.user.pk).update(**{field: value})
                request, _ = self._run(user=self.user)
                self.assertNotIn(AUTHENTICATION_METHODS_SESSION_KEY, request.session)
                User.objects.filter(pk=self.user.pk).update(is_active=True, must_change_password=False)

    def test_a_redirect_without_the_marker_records_nothing(self):
        request, response = self._run(user=self.user, data={})
        self.assertEqual(response["Location"], SPA + RETURN_TO)
        self.assertNotIn(AUTHENTICATION_METHODS_SESSION_KEY, request.session)


@override_settings(SOCIALACCOUNT_PROVIDERS=PROVIDERS, FRONTEND_URL=SPA)
class ReauthProviderErrorTests(TestCase):
    """A canceled or failed provider sign-in comes back to the SPA."""

    def setUp(self):
        self.client = APIClient()
        self.client.force_login(_sso_user())

    def _callback(self, query):
        start = self.client.post(reauth_url("github"), {"return_to": RETURN_TO}, format="json")
        state = parse_qs(urlparse(start.json()["authorization_url"]).query)["state"][0]
        return self.client.get("/accounts/github/login/callback/", {"state": state, **query})

    def test_cancel_and_error_return_to_the_spa_with_a_code(self):
        for query, code in (
            ({"error": "access_denied"}, "canceled"),
            ({"error": "server_error"}, "failed"),
        ):
            with self.subTest(code=code):
                response = self._callback(query)
                self.assertEqual(response.status_code, 302)
                self.assertEqual(
                    response["Location"], f"{SPA}{RETURN_TO}&reauth_error={code}"
                )

    def test_states_without_the_marker_or_missing_keep_allauth_behavior(self):
        adapter = get_adapter()
        for extra in (
            None,
            {},
            {"state": {"process": "login", "next": SPA, "data": {REAUTH_STATE_KEY: True}}},
            {"state": {"process": "redirect", "next": SPA}},
            {"state": {"process": "redirect", "data": {REAUTH_STATE_KEY: True}}},
        ):
            with self.subTest(extra=extra):
                self.assertIsNone(
                    adapter.on_authentication_error(None, None, extra_context=extra)
                )


@override_settings(SOCIALACCOUNT_PROVIDERS=PROVIDERS, FRONTEND_URL=SPA)
class RealCallbackTests(TestCase):
    """#3146: the callback through the real middleware and allauth view.

    The adapter-level tests build ``request`` by hand, so they cannot see a
    crash that only the real request objects cause. Only the provider's token
    exchange and profile fetch are replaced here.
    """

    def _round_trip(self, start_url, uid="gh-1"):
        def complete_login(adapter, request, app, token, **kwargs):
            return adapter.get_provider().sociallogin_from_response(
                request, {"id": uid, "login": uid, "email": None}
            )

        state = parse_qs(urlparse(start_url).query)["state"][0]
        with patch.object(GitHubOAuth2Adapter, "complete_login", complete_login), patch.object(
            OAuth2Client, "get_access_token", return_value={"access_token": "t"}
        ):
            return self.client.get("/accounts/github/login/callback/", {"code": "c", "state": state})

    def test_connect_links_the_identity_after_a_password_confirmation(self):
        user = User.objects.create_user(username="pw", email="pw@example.com", password="pass12345678")
        self.client.force_login(user)
        self.client.post("/accounts/reauthenticate/", {"password": "pass12345678"})
        start = self.client.post("/accounts/github/login/?process=connect")
        response = self._round_trip(start["Location"])
        self.assertEqual(response.status_code, 302)
        self.assertTrue(response["Location"].endswith("/settings?connected=github"), response["Location"])
        self.assertTrue(SocialAccount.objects.filter(user=user, uid="gh-1").exists())

    def test_provider_reauth_returns_to_the_requested_page(self):
        self.client = APIClient()
        self.client.force_login(_sso_user())
        start = self.client.post(reauth_url("github"), {"return_to": RETURN_TO}, format="json")
        response = self._round_trip(start.json()["authorization_url"])
        self.assertEqual(response.status_code, 302)
        self.assertTrue(response["Location"].endswith(RETURN_TO), response["Location"])
        methods = self.client.session["account_authentication_methods"]
        self.assertEqual(methods[-1]["method"], "socialaccount")
