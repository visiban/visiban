"""The per-address limit on provider sign-ins started at ``/accounts/<provider>/login/``."""
import re
from unittest import mock

from allauth.socialaccount.internal.statekit import STATES_SESSION_KEY
from django.conf import settings
from django.contrib.auth.models import AnonymousUser
from django.contrib.sessions.middleware import SessionMiddleware
from django.contrib.sessions.models import Session
from django.core.cache import cache
from django.test import Client, RequestFactory, SimpleTestCase, TestCase, override_settings
from django.urls import get_resolver

from accounts.middleware import (
    ProviderStartLimitMiddleware, is_provider_login_path, is_provider_token_login_path,
)
from accounts.models import SiteSetting, User
from accounts.views import ProviderSignInThrottle

PROVIDERS = {
    name: {"APP": {"client_id": f"{name}-id", "secret": f"{name}-secret"}} for name in ("google", "github", "gitlab")
}
GITHUB = "/accounts/github/login/"
API_START = "/api/v1/auth/providers/github/login/"


def rate(value):
    return mock.patch.dict(ProviderSignInThrottle.THROTTLE_RATES, {"provider_sign_in": value})


@override_settings(SOCIALACCOUNT_PROVIDERS=PROVIDERS)
class ProviderStartLimitTests(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        SiteSetting.get()

    def post(self, url=GITHUB, client=None, **extra):
        return (client or Client()).post(url, **extra)

    def assertStarted(self, response, host="github.com"):
        self.assertEqual(response.status_code, 302, response.content[:300])
        self.assertIn(host, response["Location"])

    def test_starts_above_the_limit_get_the_429_page(self):
        with rate("2/min"):
            for _ in range(2):
                self.assertStarted(self.post())
            sessions = Session.objects.count()
            refused = self.post()
            self.assertContains(refused, "Too many attempts", status_code=429)
            self.assertTrue(0 < int(refused["Retry-After"]) <= 60)
            self.assertEqual(Session.objects.count(), sessions)
            # Another address has its own allowance.
            self.assertStarted(self.post(REMOTE_ADDR="203.0.113.9"))

    def test_every_provider_and_the_api_share_one_allowance(self):
        with rate("4/min"):
            self.assertStarted(self.post())
            self.assertStarted(self.post("/accounts/gitlab/login/"), "gitlab.com")
            self.assertStarted(self.post("/accounts/google/login/"), "accounts.google.com")
            self.assertEqual(self.post(API_START).status_code, 200)
            self.assertEqual(self.post("/accounts/gitlab/login/").status_code, 429)
            self.assertEqual(self.post(API_START).status_code, 429)

    def test_an_oidc_start_is_counted(self):
        # The test settings don't mount the OIDC routes, so this calls the hook itself.
        limit = ProviderStartLimitMiddleware(mock.Mock())
        with rate("1/min"):
            for status in (None, 429):
                request = RequestFactory().post("/accounts/oidc/sso/login/")
                SessionMiddleware(mock.Mock()).process_request(request)
                request.user = AnonymousUser()
                response = limit.process_view(request, None, (), {})
                self.assertEqual(response and response.status_code, status)

    def test_an_oidc_logout_shares_the_allowance(self):
        limit = ProviderStartLimitMiddleware(mock.Mock())
        with rate("1/min"):
            for path, status in (
                ("/accounts/oidc/sso/logout/callback/", None),
                ("/accounts/logout/", None),
                ("/accounts/oidc/sso/logout/", None),
                ("/accounts/oidc/sso/logout/", 429),
                ("/accounts/oidc/sso/login/", 429),
            ):
                with self.subTest(path=path, status=status):
                    request = RequestFactory().post(path)
                    SessionMiddleware(mock.Mock()).process_request(request)
                    request.user = AnonymousUser()
                    response = limit.process_view(request, None, (), {})
                    self.assertEqual(response and response.status_code, status)

    def test_the_continue_page_and_other_pages_spend_nothing(self):
        with rate("1/min"):
            for _ in range(3):
                self.assertEqual(self.client.get(GITHUB).status_code, 200)
                self.assertNotEqual(self.client.post("/accounts/login/", {}).status_code, 429)
            self.assertStarted(self.post())

    def test_a_google_token_sign_in_shares_the_allowance(self):
        url = "/accounts/google/login/token/"
        with rate("2/min"):
            for _ in range(3):
                self.assertEqual(self.client.get(url).status_code, 401)
            self.assertNotEqual(self.post(url).status_code, 429)
            self.assertStarted(self.post())
            self.assertEqual(self.post(url).status_code, 429)
            self.assertEqual(self.post().status_code, 429)

    def test_a_request_without_the_csrf_token_spends_nothing(self):
        strict = Client(enforce_csrf_checks=True)
        with rate("1/min"):
            for _ in range(3):
                self.assertEqual(self.post(client=strict).status_code, 403)
            self.assertStarted(self.post())

    def test_a_refused_start_leaves_the_pending_invite_alone(self):
        with rate("1/min"):
            self.assertStarted(self.post(f"{GITHUB}?invite_token=vbnl_first", client=self.client))
            before = dict(self.client.session.items())
            self.assertEqual(self.post(f"{GITHUB}?invite_token=vbnl_second", client=self.client).status_code, 429)
            self.assertEqual(dict(self.client.session.items()), before)

    def test_a_refused_token_sign_in_leaves_the_pending_invite_alone(self):
        with rate("1/min"):
            self.assertStarted(self.post(f"{GITHUB}?invite_token=vbnl_first", client=self.client))
            before = dict(self.client.session.items())
            self.client.cookies["g_csrf_token"] = "double-submit"
            refused = self.client.post(
                "/accounts/google/login/token/?invite_token=vbnl_second", {"g_csrf_token": "double-submit"}
            )
            self.assertEqual(refused.status_code, 429)
            self.assertEqual(dict(self.client.session.items()), before)

    def test_a_signed_out_admin_can_start_during_maintenance(self):
        setting = SiteSetting.get()
        setting.maintenance_mode = True
        setting.save()
        with rate("2/min"):
            self.assertEqual(self.client.get(GITHUB).status_code, 200)
            self.assertStarted(self.post(client=self.client))
            self.assertStarted(self.post(client=self.client))
            self.assertEqual(self.post(client=self.client).status_code, 429)

    def test_connecting_a_provider_still_works(self):
        user = User.objects.create_user(username="connector", email="c@example.com", password="testpassword123")
        self.client.force_login(user)
        with rate("1/min"):
            # Settings starts a connect through the API, which this limit doesn't cover.
            for _ in range(2):
                response = self.client.post("/api/v1/auth/me/connected-accounts/github/connect/")
                self.assertEqual(response.status_code, 200, response.content)
            self.assertStarted(self.post(f"{GITHUB}?process=connect", client=self.client))
            states = self.client.session[STATES_SESSION_KEY].values()
            self.assertIn("connect", [state[0].get("process") for state in states])

    def test_a_cache_outage_does_not_stop_a_start(self):
        from redis.exceptions import ConnectionError as RedisConnectionError

        broken = mock.Mock()
        broken.get.side_effect = RedisConnectionError("down")
        with mock.patch.object(ProviderSignInThrottle, "cache", broken), rate("1/min"):
            self.assertStarted(self.post())
            self.assertStarted(self.post())
        self.assertTrue(broken.get.called)


class ProviderLoginPathTests(SimpleTestCase):
    def test_every_provider_login_url_is_recognized(self):
        """Read from the resolver, so a provider added later is covered too."""
        found = []

        def walk(patterns, prefix=""):
            for entry in patterns:
                route = prefix + str(entry.pattern)
                if hasattr(entry, "url_patterns"):
                    walk(entry.url_patterns, route)
                elif re.fullmatch(r"[a-z_]+_login", entry.name or "") and entry.name != "account_login":
                    found.append("/" + re.sub(r"<[^>]+>", "sso", route))

        walk(get_resolver().url_patterns)
        for url in ("/accounts/google/login/", "/accounts/github/login/", "/accounts/gitlab/login/"):
            self.assertIn(url, found)
        for url in (*found, "/accounts/oidc/sso/login/"):
            with self.subTest(url):
                self.assertTrue(is_provider_login_path(url))

    def test_other_paths_are_not(self):
        for url in ("/accounts/login/", "/accounts/google/login/callback/", "/accounts/google/login/token/", "/api/v1/auth/login/"):
            with self.subTest(url):
                self.assertFalse(is_provider_login_path(url))

    def test_the_token_sign_in_path(self):
        self.assertTrue(is_provider_token_login_path("/accounts/google/login/token/"))
        for url in ("/accounts/google/login/", "/accounts/oidc/sso/login/", "/accounts/login/", "/other/google/login/token/"):
            with self.subTest(url):
                self.assertFalse(is_provider_token_login_path(url))

    def test_the_middleware_order(self):
        order = settings.MIDDLEWARE
        limit = order.index("accounts.middleware.ProviderStartLimitMiddleware")
        self.assertLess(order.index("django.middleware.csrf.CsrfViewMiddleware"), limit)
        self.assertLess(limit, order.index("accounts.middleware.OAuthInviteTokenMiddleware"))
