"""CSRF_COOKIE_DOMAIN: parsing, the cookie it produces, and its checks (#3579)."""

from django.conf import settings
from django.core.exceptions import ImproperlyConfigured
from django.test import SimpleTestCase, TestCase, override_settings

from accounts.checks import check_csrf_cookie_domain_covers_origins
from accounts.models import User
from boards.tests.test_force_insecure_cookies import _PROD_HTTPS_ENV, ForceInsecureCookiesTests
from visiban.cookie_domain import SHARED_CSRF_COOKIE_NAME, parse_csrf_cookie_domain

USER_URL = "/api/v1/auth/user/"
OLD_TOKEN = "a" * 32
SHARED = SHARED_CSRF_COOKIE_NAME


class ParseCsrfCookieDomainTests(SimpleTestCase):
    def test_unset_or_blank_is_none(self):
        for raw in (None, "", "   "):
            with self.subTest(raw=raw):
                self.assertIsNone(parse_csrf_cookie_domain(raw))

    def test_valid_domains(self):
        for raw in ("example.com", ".example.com", " boards.corp.example ", "e2e.localhost"):
            with self.subTest(raw=raw):
                self.assertEqual(parse_csrf_cookie_domain(raw), raw.strip().lstrip("."))

    def test_rejected_forms(self):
        for raw in (
            "https://example.com",
            "example.com:8443",
            "example.com/app",
            "exa mple.com",
            "a.example.com,b.example.com",
            "192.168.1.10",
            "::1",
            "[2001:db8::1]",
            "localhost",
            ".com",
            "..example.com",
            "example.com.",
            "*.example.com",
            "-bad.example.com",
        ):
            with self.subTest(raw=raw), self.assertRaises(ImproperlyConfigured):
                parse_csrf_cookie_domain(raw)


class CsrfCookieDomainStartupTests(SimpleTestCase):
    """The env var as settings.py reads it, in a fresh process."""

    databases = []

    def _load(self, value):
        script = ForceInsecureCookiesTests("test_default_production_cookies_are_secure")
        return script._eval_settings(_PROD_HTTPS_ENV, {"CSRF_COOKIE_DOMAIN": value})

    def test_invalid_value_stops_startup(self):
        _, err = self._load("https://example.com")
        self.assertIn("CSRF_COOKIE_DOMAIN", err)

    def test_blank_value_loads(self):
        _, err = self._load("  ")
        self.assertIsNone(err)


class CsrfCookieDomainCookieTests(TestCase):
    def setUp(self):
        user = User.objects.create_user(username="split", password="pw-split-3579!")
        self.client.force_login(user)
        self.client.cookies["csrftoken"] = OLD_TOKEN

    def test_default_setting_is_unset(self):
        self.assertIsNone(settings.CSRF_COOKIE_DOMAIN)

    @override_settings(CSRF_COOKIE_DOMAIN=None)
    def test_unset_sends_no_cookie_on_the_user_read(self):
        response = self.client.get(USER_URL)
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("csrftoken", response.cookies)

    @override_settings(CSRF_COOKIE_DOMAIN="example.com", CSRF_COOKIE_NAME=SHARED)
    def test_user_read_sends_an_older_session_the_shared_cookie(self):
        """Fails without the middleware: an existing session never gets the cookie."""
        response = self.client.get(USER_URL)
        self.assertEqual(response.cookies[SHARED]["domain"], "example.com")
        self.assertNotIn("csrftoken", response.cookies)
        self.assertNotIn("sessionid", response.cookies)

    def test_set_cookie_domain_on_sign_in(self):
        cases = ((None, "csrftoken", ""), ("example.com", SHARED, "example.com"))
        for domain, name, expected in cases:
            with (
                self.subTest(domain=domain),
                override_settings(CSRF_COOKIE_DOMAIN=domain, CSRF_COOKIE_NAME=name),
            ):
                response = self.client_class().post(
                    "/api/v1/auth/login/",
                    {"username": "split", "password": "pw-split-3579!"},
                    content_type="application/json",
                )
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.cookies[name]["domain"], expected)
                self.assertEqual(response.cookies["sessionid"]["domain"], "")


@override_settings(CSRF_COOKIE_DOMAIN=None, CSRF_COOKIE_NAME="csrftoken")
class CsrfCookieDomainTurnedOffTests(TestCase):
    """A browser left with only the shared cookie after the setting is removed."""

    def setUp(self):
        user = User.objects.create_user(username="off", password="pw-off-3579!")
        self.client = self.client_class(enforce_csrf_checks=True)
        self.client.force_login(user)
        self.client.cookies[SHARED] = OLD_TOKEN

    def _sign_out(self, token):
        return self.client.post("/api/v1/auth/logout/", headers={"x-csrftoken": token})

    def test_user_read_issues_a_cookie_that_can_sign_out(self):
        """Fails without the middleware branch: no cookie, so sign-out is a 403."""
        self.assertEqual(self._sign_out(OLD_TOKEN).status_code, 403)
        response = self.client.get(USER_URL)
        self.assertEqual(response.cookies["csrftoken"]["domain"], "")
        self.assertNotIn(SHARED, response.cookies)
        # What the web app sends on one hostname: the csrftoken cookie.
        self.assertEqual(self._sign_out(response.cookies["csrftoken"].value).status_code, 200)
        self.assertEqual(self.client.get(USER_URL).status_code, 401)

    def test_nothing_is_sent_when_the_browser_already_has_csrftoken(self):
        self.client.cookies["csrftoken"] = "b" * 32
        response = self.client.get(USER_URL)
        self.assertNotIn("csrftoken", response.cookies)


class CsrfCookieDomainRefererTests(TestCase):
    @override_settings(
        ALLOWED_HOSTS=["api.example.com"],
        CSRF_TRUSTED_ORIGINS=["https://app.example.com"],
    )
    def test_over_https_the_api_referer_alone_is_refused_with_a_domain_set(self):
        """The documented limit: Django matches a Referer against the domain."""
        user = User.objects.create_user(username="api-ref", password="pw-ref-3579!")
        referer = {"referer": "https://api.example.com/"}
        cases = (
            (None, "csrftoken", referer, 200),
            ("example.com", SHARED, referer, 403),
            ("example.com", SHARED, {"origin": "https://api.example.com"}, 200),
            ("example.com", SHARED, {"origin": "https://app.example.com"}, 200),
        )
        for domain, name, headers, status in cases:
            with (
                self.subTest(domain=domain, headers=headers),
                override_settings(CSRF_COOKIE_DOMAIN=domain, CSRF_COOKIE_NAME=name),
            ):
                client = self.client_class(enforce_csrf_checks=True)
                client.force_login(user)
                client.cookies[name] = OLD_TOKEN
                response = client.patch(
                    "/api/v1/auth/me/",
                    {},
                    content_type="application/json",
                    secure=True,
                    headers={"host": "api.example.com", "x-csrftoken": OLD_TOKEN, **headers},
                )
                self.assertEqual(response.status_code, status, response.content)

    def test_sibling_referer_without_origin_is_refused(self):
        """A dotted value would let Django accept any subdomain's Referer."""
        user = User.objects.create_user(username="ref", password="pw-ref-3579!")
        client = self.client_class(enforce_csrf_checks=True)
        client.force_login(user)
        client.cookies[SHARED] = OLD_TOKEN
        with override_settings(
            CSRF_COOKIE_DOMAIN=parse_csrf_cookie_domain(".example.com"),
            CSRF_COOKIE_NAME=SHARED,
        ):
            response = client.patch(
                "/api/v1/auth/me/",
                {},
                content_type="application/json",
                secure=True,
                headers={"referer": "https://other.example.com/", "x-csrftoken": OLD_TOKEN},
            )
        self.assertEqual(response.status_code, 403)
        self.assertIn("Referer", response.json()["detail"])


class CsrfCookieDomainCheckTests(SimpleTestCase):
    def _ids(self, domain, origins):
        with override_settings(CSRF_COOKIE_DOMAIN=domain, CSRF_TRUSTED_ORIGINS=origins):
            return [e.id for e in check_csrf_cookie_domain_covers_origins(None)]

    def test_silent_when_unset_or_covered(self):
        self.assertEqual(self._ids(None, []), [])
        self.assertEqual(self._ids(".example.com", ["https://app.example.com"]), [])
        self.assertEqual(self._ids("example.com", ["https://*.example.com"]), [])

    def test_warns_when_no_origin_is_under_the_domain(self):
        for origins in ([], ["https://app.example.org"], ["https://badexample.com"]):
            with self.subTest(origins=origins):
                self.assertEqual(self._ids("example.com", origins), ["accounts.W005"])
