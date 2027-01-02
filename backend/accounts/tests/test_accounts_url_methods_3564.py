"""Request methods on the URLs under ``/accounts/`` (#3564).

Provider sign-in and callback URLs, and the pages allauth's own views render,
accept GET, HEAD and POST; every other method gets a 405. Pages that only
redirect are unchanged.
The URL list comes from the resolver, so a view added under ``accounts/`` later
is exercised here without editing a hand-written list.
"""
import re

from allauth.socialaccount.internal.statekit import STATES_SESSION_KEY
from django.db import connection
from django.test import Client, TestCase, override_settings
from django.test.utils import CaptureQueriesContext
from django.urls import URLPattern, get_resolver, include, path, resolve

from accounts.adapter import PENDING_INVITE_SESSION_KEY
from accounts.models import SiteSetting, User

PROVIDERS = {
    name: {"APP": {"client_id": f"{name}-id", "secret": f"{name}-secret"}}
    for name in ("google", "github", "gitlab")
}
PROVIDER_LOGIN_URLS = [f"/accounts/{name}/login/" for name in PROVIDERS]
REFUSED = ("OPTIONS", "TRACE", "PUT", "PATCH", "DELETE", "PROPFIND")
ALLOW = "GET, HEAD, POST"
# Values for the captured groups in the routes under accounts/.
SAMPLE_KWARGS = {"key": "abc123", "uidb36": "1", "provider_id": "sso"}


def _fill(route: str) -> str:
    """Turn a resolver pattern (path() or re_path()) into a concrete URL."""
    route = route.replace("^", "").replace("$", "")
    route = re.sub(r"\(\?P<(\w+)>(?:\[[^\]]*\][^)]*|\.\+)\)", lambda m: SAMPLE_KWARGS[m[1]], route)
    return "/" + route


def _accounts_patterns(patterns=None, prefix=""):
    for entry in get_resolver().url_patterns if patterns is None else patterns:
        route = prefix + str(entry.pattern)
        if isinstance(entry, URLPattern):
            if route.lstrip("^").startswith("accounts/"):
                yield route, entry.callback
        else:
            yield from _accounts_patterns(entry.url_patterns, route)


def _is_allauth(view) -> bool:
    cls = getattr(view, "view_class", None)
    owners = cls.__mro__ if cls else (view,)
    return any(owner.__module__.startswith("allauth.") for owner in owners)


ALL_ACCOUNTS_URLS = sorted({_fill(route) for route, _view in _accounts_patterns()})
# Judged by the view that answers the URL: project routes registered ahead of
# the allauth include shadow some of allauth's own.
ALLAUTH_URLS = [url for url in ALL_ACCOUNTS_URLS if _is_allauth(resolve(url).func)]


@override_settings(SOCIALACCOUNT_PROVIDERS=PROVIDERS)
class AccountsUrlMethodTests(TestCase):
    def setUp(self):
        # Creates the singleton now, so a first read is not counted as a write.
        SiteSetting.get()
        self.user = User.objects.create_user(
            username="alice", email="alice@example.com", password="testpassword123"
        )

    def _send(self, method, url):
        """Send *method* and return (response, database writes)."""
        with CaptureQueriesContext(connection) as queries:
            response = self.client.generic(method, url)
        writes = [q["sql"] for q in queries if q["sql"].startswith(("INSERT", "UPDATE", "DELETE"))]
        return response, writes

    def _assert_untouched(self, method, url, signed_in):
        self.client.logout()
        if signed_in:
            self.client.force_login(self.user)
        before = dict(self.client.session.items()) if signed_in else {}
        response, writes = self._send(method, url)
        self.assertEqual(writes, [])
        self.assertNotIn("sessionid", response.cookies)
        if signed_in:
            self.assertEqual(dict(self.client.session.items()), before)
        return response

    def test_walk_found_the_provider_routes(self):
        for url in PROVIDER_LOGIN_URLS + ["/accounts/google/login/callback/", "/accounts/logout/"]:
            self.assertIn(url, ALLAUTH_URLS)
        self.assertIn("/accounts/email/", ALLAUTH_URLS)

    def test_other_methods_are_refused_on_every_allauth_view_url(self):
        for url in ALLAUTH_URLS:
            for method in REFUSED:
                for signed_in in (False, True):
                    with self.subTest(url=url, method=method, signed_in=signed_in):
                        response = self._assert_untouched(method, url, signed_in)
                        self.assertEqual(response.status_code, 405)
                        self.assertEqual(response["Allow"], ALLOW)

    def test_accounts_urls_leave_state_unchanged(self):
        for url in ALL_ACCOUNTS_URLS:
            for method in ("OPTIONS", "TRACE"):
                for signed_in in (False, True):
                    with self.subTest(url=url, method=method, signed_in=signed_in):
                        self._assert_untouched(method, url, signed_in)

    def test_invite_token_is_read_on_sign_in_methods_only(self):
        for url in PROVIDER_LOGIN_URLS:
            for method in REFUSED:
                with self.subTest(url=url, method=method):
                    response, writes = self._send(method, f"{url}?invite_token=vbnl_abc")
                    self.assertEqual(response.status_code, 405)
                    self.assertEqual(writes, [])
                    self.assertNotIn("sessionid", response.cookies)

    def test_the_pending_invite_follows_the_sign_in_that_starts(self):
        url = PROVIDER_LOGIN_URLS[0]
        self.assertEqual(self.client.post(f"{url}?invite_token=vbnl_abc").status_code, 302)
        self.assertEqual(self.client.session[PENDING_INVITE_SESSION_KEY], "vbnl_abc")
        self.assertEqual(self.client.post(url).status_code, 302)
        self.assertNotIn(PENDING_INVITE_SESSION_KEY, self.client.session)

    def test_refused_method_is_405_with_csrf_checks_on(self):
        client = Client(enforce_csrf_checks=True)
        self.assertEqual(client.put(PROVIDER_LOGIN_URLS[0]).status_code, 405)

    def test_post_starts_the_provider_flow(self):
        for url in PROVIDER_LOGIN_URLS:
            with self.subTest(url=url):
                self.client.logout()
                response = self.client.post(url)
                self.assertEqual(response.status_code, 302)
                self.assertIn(STATES_SESSION_KEY, self.client.session)

    def test_get_and_head_are_served_without_starting_the_flow(self):
        for url in PROVIDER_LOGIN_URLS:
            for method in ("GET", "HEAD"):
                with self.subTest(url=url, method=method):
                    response = self.client.generic(method, url)
                    self.assertEqual(response.status_code, 200)
                    self.assertNotIn(STATES_SESSION_KEY, self.client.session)

    def test_cors_preflight_is_unchanged(self):
        with override_settings(CORS_ALLOWED_ORIGINS=["https://app.example.com"]):
            for url in ("/api/v1/boards/", "/accounts/github/login/"):
                with self.subTest(url=url):
                    response = self.client.options(
                        url,
                        HTTP_ORIGIN="https://app.example.com",
                        HTTP_ACCESS_CONTROL_REQUEST_METHOD="POST",
                    )
                    self.assertEqual(response.status_code, 200)
                    self.assertEqual(
                        response["Access-Control-Allow-Origin"], "https://app.example.com"
                    )

    def test_rest_view_built_on_an_allauth_view_is_not_affected(self):
        response = self.client.options("/api/v1/auth/registration/verify-email/")
        self.assertEqual(response.status_code, 200)

    def test_api_options_is_not_affected(self):
        self.client.force_login(self.user)
        self.assertEqual(self.client.options("/api/v1/boards/").status_code, 200)


# The test settings don't install openid_connect (it is gated on the OIDC env
# vars), so its routes are mounted from allauth's own urls module below.
urlpatterns = [path("accounts/", include("allauth.socialaccount.providers.openid_connect.urls"))]


@override_settings(ROOT_URLCONF=__name__)
class OidcSignInMethodTests(TestCase):
    def test_other_methods_are_refused(self):
        for url in ("/accounts/oidc/sso/login/", "/accounts/oidc/sso/login/callback/"):
            for method in REFUSED:
                with self.subTest(url=url, method=method):
                    response = self.client.generic(method, url)
                    self.assertEqual(response.status_code, 405)
                    self.assertEqual(response["Allow"], ALLOW)
                    self.assertNotIn("sessionid", response.cookies)
