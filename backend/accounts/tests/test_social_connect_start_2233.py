"""Server-side start of the Connect account round trip (#2233).

``POST /api/v1/auth/me/connected-accounts/<provider>/connect/`` runs allauth's
``provider.redirect(process="connect")`` and answers the provider URL, so the
SPA never has to post a cross-origin form (which carries ``Origin: null``
under ``Referrer-Policy: same-origin``, #1531/#2045). These tests pin who may
start a connect, which providers, that the state lands in the caller's own
session bound to ``process=connect``, and that CSRF still applies.
"""
from unittest import mock
from urllib.parse import parse_qs, urlparse

from allauth.core.exceptions import ImmediateHttpResponse
from allauth.socialaccount.internal.statekit import STATES_SESSION_KEY
from django.http import HttpResponse, HttpResponseRedirect
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from accounts.authentication import SCOPE_READ, SCOPE_WRITE
from accounts.credentials import PROVIDER_CONNECT_SESSION_REQUIRED_MESSAGE
from accounts.models import PersonalAccessToken, User

SPA_ORIGIN = "https://app.example.com"
PROVIDERS = {
    "google": {"APP": {"client_id": "g-id", "secret": "g-secret"}},
    "github": {"APP": {"client_id": "gh-id", "secret": "gh-secret"}},
    "gitlab": {"APP": {"client_id": "", "secret": ""}},
}


def start_url(provider: str) -> str:
    return f"/api/v1/auth/me/connected-accounts/{provider}/connect/"


def _states(client) -> dict:
    return client.session.get(STATES_SESSION_KEY, {})


@override_settings(SOCIALACCOUNT_PROVIDERS=PROVIDERS)
class ConnectStartTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            username="alice", email="alice@example.com", password="testpassword123"
        )
        self.client = APIClient()
        self.client.force_login(self.user)

    def test_returns_the_provider_authorization_url(self):
        response = self.client.post(start_url("github"))
        self.assertEqual(response.status_code, 200, response.content)
        url = urlparse(response.json()["authorization_url"])
        self.assertEqual((url.scheme, url.netloc, url.path), ("https", "github.com", "/login/oauth/authorize"))
        query = parse_qs(url.query)
        self.assertEqual(query["client_id"], ["gh-id"])
        self.assertIn("state", query)

    def test_state_is_stashed_in_the_callers_session_as_a_connect(self):
        response = self.client.post(start_url("google"))
        self.assertEqual(response.status_code, 200, response.content)
        state_id = parse_qs(urlparse(response.json()["authorization_url"]).query)["state"][0]
        stored = _states(self.client)
        self.assertIn(state_id, stored)
        state, _created_at = stored[state_id]
        # The callback connects to the session's user only for process=connect.
        self.assertEqual(state["process"], "connect")
        # No caller-supplied next URL: nothing can steer where the flow lands.
        self.assertIsNone(state.get("next"))

    def test_caller_supplied_next_is_ignored(self):
        # Pins the direct provider.redirect() call: redirect_from_request would
        # read next/scope/auth_params from the request.
        response = self.client.post(
            start_url("github") + "?next=https://evil.example/&process=login&scope=repo",
            {"next": "https://evil.example/"},
            format="json",
        )
        url = response.json()["authorization_url"]
        self.assertNotIn("evil.example", url)
        query = parse_qs(urlparse(url).query)
        self.assertNotIn("repo", query.get("scope", [""])[0].split())
        state, _ = _states(self.client)[query["state"][0]]
        self.assertIsNone(state.get("next"))
        self.assertEqual(state["process"], "connect")

    def test_state_never_reaches_another_users_session(self):
        response = self.client.post(start_url("github"))
        state_id = parse_qs(urlparse(response.json()["authorization_url"]).query)["state"][0]
        bob = User.objects.create_user(username="bob", password="testpassword123")
        other = APIClient()
        other.force_login(bob)
        self.assertNotIn(state_id, _states(other))

    def test_google_keeps_pkce(self):
        with override_settings(
            SOCIALACCOUNT_PROVIDERS={**PROVIDERS, "google": {**PROVIDERS["google"], "OAUTH_PKCE_ENABLED": True}}
        ):
            response = self.client.post(start_url("google"))
        query = parse_qs(urlparse(response.json()["authorization_url"]).query)
        self.assertEqual(query["code_challenge_method"], ["S256"])
        state, _ = _states(self.client)[query["state"][0]]
        self.assertTrue(state["pkce_code_verifier"])

    def test_unauthenticated_is_refused(self):
        response = APIClient().post(start_url("github"))
        self.assertEqual(response.status_code, 401)

    def test_unknown_provider_is_404(self):
        response = self.client.post(start_url("myspace"))
        self.assertEqual(response.status_code, 404)
        self.assertEqual(_states(self.client), {})

    def test_unconfigured_provider_is_404(self):
        # gitlab has no client_id: it can't complete a round trip.
        response = self.client.post(start_url("gitlab"))
        self.assertEqual(response.status_code, 404)
        self.assertEqual(_states(self.client), {})

    def test_absent_provider_segment_does_not_resolve(self):
        response = self.client.post("/api/v1/auth/me/connected-accounts//connect/")
        self.assertEqual(response.status_code, 404)

    def test_forced_password_change_pending_is_refused(self):
        self.user.must_change_password = True
        self.user.save(update_fields=["must_change_password"])
        self.assertEqual(self.client.post(start_url("github")).status_code, 403)
        self.assertEqual(_states(self.client), {})

    def test_only_post_is_allowed(self):
        for method in ("get", "put", "patch", "delete"):
            with self.subTest(method=method):
                self.assertEqual(getattr(self.client, method)(start_url("github")).status_code, 405)

    def test_personal_access_token_is_refused_for_every_provider(self):
        _, raw = PersonalAccessToken.generate(self.user, "agent", scopes=[SCOPE_READ, SCOPE_WRITE])
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Token {raw}")
        for provider in ("github", "myspace"):
            response = client.post(start_url(provider))
            self.assertEqual(response.status_code, 403)
            self.assertEqual(response.json()["detail"], PROVIDER_CONNECT_SESSION_REQUIRED_MESSAGE)

    def test_force_authenticated_without_a_session_authenticator_is_refused(self):
        # Absent input (#1075): no SessionAuthentication behind the user, deny.
        client = APIClient()
        client.force_authenticate(self.user)
        self.assertEqual(client.post(start_url("github")).status_code, 403)

    def test_provider_error_page_is_a_502_not_a_url(self):
        with mock.patch(
            "allauth.socialaccount.providers.oauth2.provider.OAuth2Provider.redirect",
            return_value=HttpResponse("error page", status=200),
        ):
            response = self.client.post(start_url("github"))
        self.assertEqual(response.status_code, 502)
        self.assertNotIn("authorization_url", response.json())

    def test_unreachable_discovery_document_is_a_502(self):
        import requests

        with mock.patch(
            "allauth.socialaccount.providers.oauth2.provider.OAuth2Provider.redirect",
            side_effect=requests.ConnectionError("discovery down"),
        ):
            response = self.client.post(start_url("github"))
        self.assertEqual(response.status_code, 502)

    def test_immediate_response_is_a_502(self):
        with mock.patch(
            "allauth.socialaccount.providers.oauth2.provider.OAuth2Provider.redirect",
            side_effect=ImmediateHttpResponse(HttpResponseRedirect("/elsewhere/")),
        ):
            response = self.client.post(start_url("github"))
        self.assertEqual(response.status_code, 502)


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


@override_settings(SOCIALACCOUNT_PROVIDERS=OIDC_PROVIDERS)
class ConnectStartOidcTests(TestCase):
    """``oidc`` as the path provider (the documented value for a generic IdP).

    The test settings don't install ``openid_connect`` (it is gated on the OIDC
    env vars), so the provider class is registered with allauth's registry for
    the test's duration and its (unmounted) callback URL is stubbed; the app lookup, the ``provider_id`` match and the
    discovery fetch all run for real.
    """

    def setUp(self):
        from allauth.socialaccount.providers import registry
        from allauth.socialaccount.providers.openid_connect.provider import OpenIDConnectProvider

        registry.register(OpenIDConnectProvider)
        self.addCleanup(registry.provider_map.pop, OpenIDConnectProvider.id, None)
        # The provider's URL patterns aren't mounted either, so its callback
        # can't be reversed; stub only that.
        patcher = mock.patch(
            "allauth.socialaccount.providers.openid_connect.views."
            "OpenIDConnectOAuth2Adapter.get_callback_url",
            return_value="https://app.example.com/accounts/oidc/login/callback/",
        )
        patcher.start()
        self.addCleanup(patcher.stop)
        self.user = User.objects.create_user(username="alice", password="testpassword123")
        self.client = APIClient()
        self.client.force_login(self.user)

    def test_oidc_resolves_through_the_view(self):
        discovery = mock.Mock(status_code=200)
        discovery.json.return_value = OIDC_DISCOVERY
        discovery.raise_for_status.return_value = None
        with mock.patch("requests.Session.get", return_value=discovery):
            response = self.client.post(start_url("oidc"))
        self.assertEqual(response.status_code, 200, response.content)
        url = urlparse(response.json()["authorization_url"])
        self.assertEqual((url.netloc, url.path), ("sso.example.com", "/realms/r/auth"))
        query = parse_qs(url.query)
        self.assertEqual(query["client_id"], ["oidc-id"])
        state, _ = _states(self.client)[query["state"][0]]
        self.assertEqual(state["process"], "connect")

    def test_oidc_discovery_outage_is_a_502(self):
        import requests

        with mock.patch("requests.Session.get", side_effect=requests.ConnectionError("down")):
            response = self.client.post(start_url("oidc"))
        self.assertEqual(response.status_code, 502)
        self.assertNotIn("authorization_url", response.json())
        self.assertEqual(_states(self.client), {})

    def test_oidc_is_404_when_no_oidc_app_is_configured(self):
        with override_settings(SOCIALACCOUNT_PROVIDERS=PROVIDERS):
            self.assertEqual(self.client.post(start_url("oidc")).status_code, 404)


@override_settings(SOCIALACCOUNT_PROVIDERS=PROVIDERS, CSRF_TRUSTED_ORIGINS=[SPA_ORIGIN])
class ConnectStartCsrfTests(TestCase):
    """CSRF protection is unchanged: the SPA sends the header like any API write."""

    def setUp(self):
        self.user = User.objects.create_user(username="alice", password="testpassword123")
        self.client = APIClient(enforce_csrf_checks=True)
        self.client.force_login(self.user)
        # The csrftoken cookie the SPA reads and echoes in X-CSRFToken.
        self.token = "k" * 32
        self.client.cookies["csrftoken"] = self.token

    def test_without_the_csrf_header_is_refused(self):
        response = self.client.post(start_url("github"), HTTP_ORIGIN=SPA_ORIGIN, secure=True)
        self.assertEqual(response.status_code, 403)
        self.assertEqual(_states(self.client), {})

    def test_cross_origin_fetch_with_the_header_succeeds(self):
        # The #2233 case: a cross-origin SPA's CORS fetch sends its real Origin.
        response = self.client.post(
            start_url("github"), HTTP_ORIGIN=SPA_ORIGIN, HTTP_X_CSRFTOKEN=self.token, secure=True
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assertIn("authorization_url", response.json())

    def test_null_origin_is_never_trusted(self):
        response = self.client.post(
            start_url("github"), HTTP_ORIGIN="null", HTTP_X_CSRFTOKEN=self.token, secure=True
        )
        self.assertEqual(response.status_code, 403)
        self.assertEqual(_states(self.client), {})
