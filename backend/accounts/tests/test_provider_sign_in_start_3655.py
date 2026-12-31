"""Starting a provider sign-in through the API (#3655, ADR 0041).

``POST /api/v1/auth/providers/<provider>/login/`` runs allauth's
``provider.redirect(process="login")`` for a signed-out browser and answers the
provider URL, so the sign-in and invite pages go straight to the provider.
These tests pin who may start one, which providers, that the state and the
pending invite land in the caller's own session, and that CSRF always applies.
"""
from unittest import mock
from urllib.parse import parse_qs, urlparse

from allauth.core.exceptions import ImmediateHttpResponse
from allauth.socialaccount import app_settings as social_settings
from allauth.socialaccount.internal.statekit import STATES_SESSION_KEY
from allauth.socialaccount.models import SocialAccount
from django.contrib.sessions.models import Session
from django.core.cache import cache
from django.http import HttpResponse, HttpResponseRedirect
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from accounts.adapter import PENDING_INVITE_SESSION_KEY
from accounts.authentication import SCOPE_READ, SCOPE_WRITE
from accounts.models import PersonalAccessToken, SiteSetting, User
from accounts.tests.social_signup_helpers import callback, set_mode
from accounts.tests.test_oauth_invite_concurrency import _Fixture as InviteFixture
from accounts.views import ProviderSignInThrottle

SPA_ORIGIN = "https://app.example.com"
PROVIDERS = {
    "google": {"APP": {"client_id": "g-id", "secret": "g-secret"}},
    "github": {"APP": {"client_id": "gh-id", "secret": "gh-secret"}},
    "gitlab": {"APP": {"client_id": "", "secret": ""}},
}
ALL_PROVIDERS = {**PROVIDERS, "gitlab": {"APP": {"client_id": "gl-id", "secret": "gl-secret"}}}
OIDC_PROVIDERS = {
    **PROVIDERS,
    "openid_connect": {
        "APPS": [
            {
                "provider_id": "oidc",
                "name": "Keycloak",
                "client_id": "oidc-id",
                "secret": "oidc-secret",
                "settings": {"server_url": "https://sso.example.com/realms/r"},
            }
        ]
    },
}
OIDC_DISCOVERY = {
    "issuer": "https://sso.example.com/realms/r",
    "authorization_endpoint": "https://sso.example.com/realms/r/auth",
    "token_endpoint": "https://sso.example.com/realms/r/token",
    "userinfo_endpoint": "https://sso.example.com/realms/r/userinfo",
}
REDIRECT = "allauth.socialaccount.providers.oauth2.provider.OAuth2Provider.redirect"
PROVIDERS_URL = "/api/v1/auth/providers/"


def start_url(provider: str) -> str:
    return f"{PROVIDERS_URL}{provider}/login/"


def _states(client) -> dict:
    return client.session.get(STATES_SESSION_KEY, {})


def _state_of(client, response) -> dict:
    query = parse_qs(urlparse(response.json()["authorization_url"]).query)
    state, *_ = _states(client)[query["state"][0]]
    return state


class StartTestCase(TestCase):
    def setUp(self):
        cache.clear()  # throttle history is per IP, shared by every test
        self.addCleanup(cache.clear)
        self.client = APIClient()

    def start(self, provider="github", body=None, **extra):
        return self.client.post(start_url(provider), {} if body is None else body, format="json", **extra)


@override_settings(SOCIALACCOUNT_PROVIDERS=ALL_PROVIDERS)
class ProviderSignInStartTests(StartTestCase):
    def test_each_provider_answers_its_own_authorization_url(self):
        for provider, host, client_id in (
            ("google", "accounts.google.com", "g-id"),
            ("github", "github.com", "gh-id"),
            ("gitlab", "gitlab.com", "gl-id"),
        ):
            with self.subTest(provider=provider):
                response = self.start(provider)
                self.assertEqual(response.status_code, 200, response.content)
                self.assertEqual(set(response.json()), {"authorization_url"})
                url = urlparse(response.json()["authorization_url"])
                query = parse_qs(url.query)
                self.assertEqual((url.scheme, url.netloc), ("https", host))
                self.assertEqual(query["client_id"], [client_id])
                # The registered callback URL is the one it has always been.
                self.assertEqual(
                    query["redirect_uri"], [f"http://testserver/accounts/{provider}/login/callback/"]
                )
                state = _state_of(self.client, response)
                self.assertEqual(state["process"], "login")
                self.assertIsNone(state.get("next"))

    def test_the_answer_is_never_cached(self):
        self.assertIn("no-store", self.start()["Cache-Control"])

    def test_nothing_is_read_from_the_query_or_an_unknown_field(self):
        response = self.client.post(
            start_url("github") + "?process=connect&next=https://elsewhere.example/&scope=repo&auth_params=a%3Db"
            "&invite_token=vbnl_query",
            {"next": "https://elsewhere.example/", "process": "connect"},
            format="json",
        )
        url = response.json()["authorization_url"]
        self.assertNotIn("elsewhere.example", url)
        query = parse_qs(urlparse(url).query)
        self.assertNotIn("repo", query.get("scope", [""])[0].split())
        self.assertNotIn("a", query)
        state = _state_of(self.client, response)
        self.assertEqual(state["process"], "login")
        self.assertIsNone(state.get("next"))
        self.assertNotIn(PENDING_INVITE_SESSION_KEY, self.client.session)

    def test_a_signed_in_browser_can_still_switch_account(self):
        self.client.force_login(User.objects.create_user(username="alice", password="testpassword123"))
        self.assertEqual(self.start().status_code, 200)

    def test_only_post_is_allowed(self):
        client = APIClient(enforce_csrf_checks=True)
        for method in ("get", "put", "patch", "delete"):
            with self.subTest(method=method):
                self.assertEqual(getattr(client, method)(start_url("github")).status_code, 405)

    def test_the_continue_page_stays(self):
        self.assertFalse(social_settings.LOGIN_ON_GET)
        response = self.client.get("/accounts/github/login/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(_states(self.client), {})

    def test_provider_failures_are_a_502_and_are_logged_by_class_only(self):
        import requests

        for name, patch in {
            "error page": {"return_value": HttpResponse("error page", status=200)},
            "ImmediateHttpResponse": {"side_effect": ImmediateHttpResponse(HttpResponseRedirect("/elsewhere/"))},
            "ConnectionError": {"side_effect": requests.ConnectionError("sso.internal is down")},
            "KeyError": {"side_effect": KeyError("authorization_endpoint")},
        }.items():
            with self.subTest(name), mock.patch(REDIRECT, **patch):
                with self.assertLogs("accounts.social_connect", level="WARNING") as logs:
                    response = self.start(body={"invite_token": "vbnl_abc"})
                self.assertEqual(response.status_code, 502)
                self.assertEqual(set(response.json()), {"detail"})
                self.assertIn(name if name != "error page" else "exc=none", logs.output[0])
                self.assertNotIn("sso.internal", logs.output[0])
                self.assertNotIn("vbnl_", logs.output[0])


@override_settings(SOCIALACCOUNT_PROVIDERS=PROVIDERS)
class ProviderSignInAvailabilityTests(StartTestCase):
    def test_unknown_and_unconfigured_providers_look_the_same(self):
        unknown, unconfigured = self.start("myspace"), self.start("gitlab")
        self.assertEqual((unknown.status_code, unconfigured.status_code), (404, 404))
        self.assertEqual(unknown.json(), unconfigured.json())
        self.assertEqual(_states(self.client), {})

    def test_oidc_is_404_when_no_oidc_app_is_configured(self):
        self.assertEqual(self.start("oidc").status_code, 404)

    def test_an_absent_provider_segment_does_not_resolve(self):
        self.assertEqual(self.client.post(PROVIDERS_URL + "/login/").status_code, 404)

    def test_a_malformed_body_is_a_400_and_starts_nothing(self):
        for body in ({"invite_token": 12}, {"invite_token": ["vbnl_a"]}, {"invite_token": True},
                     {"invite_token": None}, {"invite_token": "vbnl_" + "a" * 251}, ["vbnl_a"]):
            with self.subTest(body=str(body)[:40]):
                self.assertEqual(self.start(body=body).status_code, 400)
        self.assertEqual(_states(self.client), {})

    def test_the_longest_accepted_token_and_an_empty_body(self):
        self.assertEqual(self.start(body={"invite_token": "vbnl_" + "a" * 250}).status_code, 200)
        self.assertEqual(self.client.post(start_url("github")).status_code, 200)


@override_settings(SOCIALACCOUNT_PROVIDERS=PROVIDERS)
class ProviderSignInThrottleTests(StartTestCase):
    def test_the_start_has_its_own_per_address_limit(self):
        with mock.patch.dict(ProviderSignInThrottle.THROTTLE_RATES, {"provider_sign_in": "2/min"}):
            self.assertEqual([self.start().status_code for _ in range(3)], [200, 200, 429])
            # Signing in doesn't start a new allowance; another address has its own.
            self.client.force_login(User.objects.create_user(username="alice", password="testpassword123"))
            self.assertEqual(self.start().status_code, 429)
            self.assertEqual(self.start(REMOTE_ADDR="203.0.113.9").status_code, 200)

    def test_only_a_post_spends_the_allowance(self):
        with mock.patch.dict(ProviderSignInThrottle.THROTTLE_RATES, {"provider_sign_in": "20/min"}):
            for _ in range(21):
                self.assertEqual(self.client.get(start_url("github")).status_code, 405)
            self.assertEqual([self.start().status_code for _ in range(20)], [200] * 20)
            self.assertEqual(self.start().status_code, 429)


@override_settings(SOCIALACCOUNT_PROVIDERS=PROVIDERS, CSRF_TRUSTED_ORIGINS=[SPA_ORIGIN])
class ProviderSignInCsrfTests(StartTestCase):
    """The caller is signed out, and the CSRF token is still required."""

    def setUp(self):
        super().setUp()
        SiteSetting.get()
        self.client = APIClient(enforce_csrf_checks=True)

    def _fresh_token(self):
        """What a new browser gets from the request both pages make first."""
        response = self.client.get(PROVIDERS_URL, HTTP_ORIGIN=SPA_ORIGIN, secure=True)
        self.assertIn("no-store", response["Cache-Control"])
        return response.cookies["csrftoken"].value

    def test_a_new_browser_gets_its_token_from_the_provider_list(self):
        token = self._fresh_token()
        response = self.start(HTTP_ORIGIN=SPA_ORIGIN, HTTP_X_CSRFTOKEN=token, secure=True)
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(len(_states(self.client)), 1)

    def test_a_refused_request_writes_no_session_and_spends_no_allowance(self):
        token = self._fresh_token()
        user = User.objects.create_user(username="alice", password="testpassword123")
        _, raw = PersonalAccessToken.generate(user, "agent", scopes=[SCOPE_READ, SCOPE_WRITE])
        for name, headers in {
            "no token": {"HTTP_ORIGIN": SPA_ORIGIN},
            "wrong token": {"HTTP_ORIGIN": SPA_ORIGIN, "HTTP_X_CSRFTOKEN": "k" * 32},
            "untrusted origin": {"HTTP_ORIGIN": "https://elsewhere.example", "HTTP_X_CSRFTOKEN": token},
            "null origin": {"HTTP_ORIGIN": "null", "HTTP_X_CSRFTOKEN": token},
            "access token instead": {"HTTP_ORIGIN": SPA_ORIGIN, "HTTP_AUTHORIZATION": f"Token {raw}"},
        }.items():
            with self.subTest(name), mock.patch.object(ProviderSignInThrottle, "allow_request") as throttle:
                response = self.start(body={"invite_token": "vbnl_abc"}, secure=True, **headers)
                self.assertEqual(response.status_code, 403)
                self.assertNotIn("sessionid", response.cookies)
                self.assertEqual(Session.objects.count(), 0)
                throttle.assert_not_called()

    def test_a_browser_without_the_cookie_is_refused(self):
        response = self.start(HTTP_ORIGIN=SPA_ORIGIN, HTTP_X_CSRFTOKEN="k" * 32, secure=True)
        self.assertEqual(response.status_code, 403)


@override_settings(SOCIALACCOUNT_PROVIDERS=PROVIDERS)
class ProviderSignInInviteTests(StartTestCase):
    def _pending(self):
        return self.client.session.get(PENDING_INVITE_SESSION_KEY)

    def test_the_pending_invite_follows_the_sign_in_that_starts(self):
        for body, expected in (
            ({"invite_token": "vbnl_a"}, "vbnl_a"),
            ({"invite_token": "vbng_b"}, "vbng_b"),
            ({}, None),
            ({"invite_token": "vbnb_c"}, "vbnb_c"),
            ({"invite_token": ""}, None),
            ({"invite_token": "vbnl_a"}, "vbnl_a"),
            ({"invite_token": "group-token-without-a-prefix"}, None),
        ):
            with self.subTest(body=body):
                response = self.start(body=body)
                # The answer never says whether the invite is any good.
                self.assertEqual((response.status_code, set(response.json())), (200, {"authorization_url"}))
                self.assertEqual(self._pending(), expected)

    def test_a_start_that_fails_leaves_the_pending_invite(self):
        self.start(body={"invite_token": "vbnl_a"})
        with mock.patch(REDIRECT, side_effect=KeyError("authorization_endpoint")):
            self.assertEqual(self.start(body={"invite_token": "vbnl_b"}).status_code, 502)
        self.assertEqual(self.start("gitlab", body={"invite_token": "vbnl_b"}).status_code, 404)
        self.assertEqual(self.start(body={"invite_token": 1}).status_code, 400)
        self.assertEqual(self._pending(), "vbnl_a")


@override_settings(SOCIALACCOUNT_PROVIDERS=PROVIDERS, ROOT_URLCONF="accounts.tests.social_signup_helpers")
class ProviderSignInInviteCallbackTests(InviteFixture, StartTestCase):
    """On an invite-only site, each kind of invite admits the account at the callback."""

    def setUp(self):
        super().setUp()
        set_mode(SiteSetting.RegistrationMode.INVITE_ONLY)

    def test_every_kind_of_invite_reaches_the_callback(self):
        for kind in ("site", "group", "board"):
            with self.subTest(kind=kind):
                self.client = APIClient()
                raw = self.make_invite(kind)
                self.assertEqual(self.start("google", body={"invite_token": raw}).status_code, 200)
                email = f"new_{kind}@example.com"
                payload = {"sub": f"g-{kind}", "email": email, "email_verified": True, "name": "New Person"}
                response = callback(self.client, "google", payload)
                self.assertNotIn("auth_error", response["Location"])
                self.assertTrue(User.objects.filter(email=email).exists())
                self.link.refresh_from_db()
                self.assertIsNotNone(self.link.used_at)

    def test_a_second_try_with_the_same_invite_is_accepted(self):
        """The first try was left at the provider; the login page sends the invite again."""
        raw = self.make_invite("site")
        for _ in range(2):
            self.assertEqual(self.start("google", body={"invite_token": raw}).status_code, 200)
        payload = {"sub": "g-2", "email": "retry@example.com", "email_verified": True, "name": "New Person"}
        self.assertNotIn("auth_error", callback(self.client, "google", payload)["Location"])
        self.assertTrue(User.objects.filter(email="retry@example.com").exists())

    def test_an_existing_account_signs_in_and_leaves_the_invite_unused(self):
        user = User.objects.create_user(username="maya", password="p", email="maya@example.com")
        SocialAccount.objects.create(user=user, provider="google", uid="g-maya")
        self.start("google", body={"invite_token": self.make_invite("site")})
        payload = {"sub": "g-maya", "email": user.email, "email_verified": True, "name": "Maya"}
        self.assertNotIn("auth_error", callback(self.client, "google", payload)["Location"])
        self.assertEqual(self.client.session.get("_auth_user_id"), str(user.pk))
        self.link.refresh_from_db()
        self.assertEqual((self.link.used_at, self.link.use_count), (None, 0))

    def test_without_an_invite_the_callback_refuses(self):
        self.start("google", body={"invite_token": self.make_invite("site")})
        self.start("google")
        payload = {"sub": "g-1", "email": "new@example.com", "email_verified": True, "name": "New Person"}
        self.assertIn("auth_error=invite_required", callback(self.client, "google", payload)["Location"])
        self.assertFalse(User.objects.filter(email="new@example.com").exists())


@override_settings(SOCIALACCOUNT_PROVIDERS=OIDC_PROVIDERS)
class OidcStartTests(StartTestCase):
    """Generic OIDC, whose URL comes from a discovery document fetched at the start.

    The test settings don't install ``openid_connect`` (it is gated on the OIDC
    env vars), so the provider is registered for the test and its unmounted
    callback URL is stubbed; the app lookup and the fetch run for real.
    """

    def setUp(self):
        super().setUp()
        from allauth.socialaccount.providers import registry
        from allauth.socialaccount.providers.openid_connect.provider import OpenIDConnectProvider

        registry.register(OpenIDConnectProvider)
        self.addCleanup(registry.provider_map.pop, OpenIDConnectProvider.id, None)
        patcher = mock.patch(
            "allauth.socialaccount.providers.openid_connect.views.OpenIDConnectOAuth2Adapter.get_callback_url",
            return_value="https://app.example.com/accounts/oidc/oidc/login/callback/",
        )
        patcher.start()
        self.addCleanup(patcher.stop)

    def _discovery(self, document):
        answer = mock.Mock(status_code=200)
        answer.json.return_value = document
        answer.raise_for_status.return_value = None
        return mock.patch("requests.Session.get", return_value=answer)

    def test_oidc_starts(self):
        with self._discovery(OIDC_DISCOVERY):
            response = self.start("oidc")
        self.assertEqual(response.status_code, 200, response.content)
        url = urlparse(response.json()["authorization_url"])
        self.assertEqual((url.netloc, url.path), ("sso.example.com", "/realms/r/auth"))
        self.assertEqual(_state_of(self.client, response)["process"], "login")

    def test_an_unreachable_provider_is_a_502(self):
        import requests

        with mock.patch("requests.Session.get", side_effect=requests.ConnectionError("down")):
            response = self.start("oidc")
        self.assertEqual(response.status_code, 502)
        self.assertEqual(Session.objects.count(), 0)

    def test_an_incomplete_discovery_document_is_a_502_on_every_start(self):
        user = User.objects.create_user(username="alice", password="testpassword123")
        SocialAccount.objects.create(user=user, provider="oidc", uid="1", extra_data={})
        self.client.force_login(user)
        mine = "/api/v1/auth/me/connected-accounts/oidc"
        for missing in ("authorization_endpoint", "token_endpoint"):
            document = {k: v for k, v in OIDC_DISCOVERY.items() if k != missing}
            for url, body in (
                (start_url("oidc"), {}),
                (f"{mine}/connect/", {}),
                (f"{mine}/reauth/", {"return_to": "/settings"}),
            ):
                with self.subTest(url=url, missing=missing), self._discovery(document):
                    response = self.client.post(url, body, format="json")
                    self.assertEqual(response.status_code, 502, response.content)
                    self.assertNotIn("authorization_url", response.json())
