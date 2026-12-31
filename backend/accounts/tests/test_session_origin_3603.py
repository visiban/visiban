"""A web page may start a session only from a trusted origin (#3603, registry Rule 30)."""

from django.conf import settings
from django.contrib.auth import SESSION_KEY
from django.core.cache import cache
from django.middleware.csrf import CsrfViewMiddleware
from django.test import RequestFactory, SimpleTestCase, TestCase, override_settings
from django.urls import path, resolve
from rest_framework.permissions import AllowAny
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.test import APIClient, APIRequestFactory
from rest_framework.views import APIView

from accounts.models import SiteSetting, User
from accounts.session_origin import (
    UNTRUSTED_ORIGIN_CODE,
    UNTRUSTED_ORIGIN_DETAIL,
    SessionStartOriginMixin,
    origin_is_trusted,
    request_may_start_session,
)
from accounts.tests.test_auth_entry_points import _dotted, _walk
from visiban import urls as root_urls

PASSWORD = "correct-horse-battery-staple-1"  # gitleaks:allow -- test-only fixture password, not a credential
WEB_APP = "https://app.example.com"
OTHER_SITE = "https://other.example.net"
LOGIN = "/api/v1/auth/login/"
REGISTER = "/api/v1/auth/registration/"

trusted_web_app = override_settings(CSRF_TRUSTED_ORIGINS=[WEB_APP])


class _Base(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.user = User.objects.create_user(username="origin_user", password=PASSWORD)
        # enforce_csrf_checks: the behavior a real request gets.
        self.client = APIClient(enforce_csrf_checks=True)

    def assertRefused(self, response):
        self.assertEqual(response.status_code, 403, response.content)
        self.assertEqual(response["Content-Type"], "application/json")
        self.assertEqual(response.json()["code"], UNTRUSTED_ORIGIN_CODE)
        # The sign-in form shows the first value of the body.
        self.assertEqual(list(response.json().values())[0], UNTRUSTED_ORIGIN_DETAIL)
        self.assertNotIn(settings.SESSION_COOKIE_NAME, response.cookies)
        self.assertNotIn(SESSION_KEY, self.client.session)


@trusted_web_app
class LoginOriginTests(_Base):
    credentials = {"username": "origin_user", "password": PASSWORD}

    def _login(self, fmt="json", **headers):
        return self.client.post(LOGIN, self.credentials, format=fmt, **headers)

    def test_a_client_that_sends_no_browser_header_gets_a_token(self):
        response = self._login()
        self.assertEqual(response.status_code, 200, response.content)
        key = response.json()["key"]
        boards = APIClient().get("/api/v1/boards/", HTTP_AUTHORIZATION=f"Token {key}")
        self.assertEqual(boards.status_code, 200)

    def test_the_web_app_on_a_trusted_origin_signs_in(self):
        response = self._login(HTTP_ORIGIN=WEB_APP, HTTP_SEC_FETCH_SITE="same-site")
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(self.client.session[SESSION_KEY], str(self.user.pk))

    def test_the_web_app_on_the_api_host_signs_in(self):
        self.assertEqual(self._login(HTTP_ORIGIN="http://testserver").status_code, 200)

    @override_settings(SECURE_PROXY_SSL_HEADER=("HTTP_X_FORWARDED_PROTO", "https"), SECURE_SSL_REDIRECT=False)
    def test_the_forwarded_scheme_from_the_proxy_counts(self):
        response = self._login(HTTP_HOST="testserver", HTTP_ORIGIN="https://testserver", HTTP_X_FORWARDED_PROTO="https")
        self.assertEqual(response.status_code, 200, response.content)

    def test_another_origin_is_refused_for_every_body_type(self):
        for fmt in ("json", "multipart"):
            with self.subTest(fmt=fmt):
                self.assertRefused(self._login(fmt, HTTP_ORIGIN=OTHER_SITE))
        form = self.client.post(
            LOGIN, "username=origin_user&password=x",
            content_type="application/x-www-form-urlencoded", HTTP_ORIGIN=OTHER_SITE,
        )
        self.assertRefused(form)

    def test_the_route_without_a_trailing_slash_has_the_same_rule(self):
        self.assertRefused(
            self.client.post(LOGIN.rstrip("/"), self.credentials, format="json", HTTP_ORIGIN=OTHER_SITE)
        )

    def test_a_refusal_does_not_use_up_the_sign_in_budget(self):
        for _ in range(40):
            self.assertEqual(self._login(HTTP_ORIGIN=OTHER_SITE).status_code, 403)
        self.assertEqual(self._login().status_code, 200)

    def test_other_methods_answer_as_before(self):
        self.assertEqual(self.client.get(LOGIN, HTTP_ORIGIN=OTHER_SITE).status_code, 405)


@trusted_web_app
class RegistrationOriginTests(_Base):
    body = {
        "username": "origin_new", "email": "origin_new@example.com",
        "password1": PASSWORD, "password2": PASSWORD,
    }

    def _set_mode(self, mode):
        site = SiteSetting.get()
        site.registration_mode = mode
        site.save()

    def test_open_registration(self):
        self._set_mode(SiteSetting.RegistrationMode.OPEN)
        self.assertRefused(self.client.post(REGISTER, self.body, format="json", HTTP_ORIGIN=OTHER_SITE))
        self.assertFalse(User.objects.filter(username="origin_new").exists())
        created = self.client.post(REGISTER, self.body, format="json", HTTP_ORIGIN=WEB_APP)
        self.assertEqual(created.status_code, 201, created.content)

    def test_registration_without_browser_headers(self):
        self._set_mode(SiteSetting.RegistrationMode.OPEN)
        created = self.client.post(REGISTER, self.body, format="json")
        self.assertEqual(created.status_code, 201, created.content)

    def test_invite_registration_is_refused_before_the_invite_is_read(self):
        self._set_mode(SiteSetting.RegistrationMode.INVITE_ONLY)
        body = {**self.body, "invite_token": "vbnl_unknown"}
        self.assertRefused(self.client.post(REGISTER, body, format="json", HTTP_ORIGIN=OTHER_SITE))
        # From the web app the same body reaches the invite check.
        answered = self.client.post(REGISTER, body, format="json", HTTP_ORIGIN=WEB_APP)
        self.assertEqual(answered.status_code, 400)
        self.assertIn("invite_token", answered.json())


@trusted_web_app
class SocialSignupOriginTests(_Base):
    def test_the_welcome_step_needs_the_csrf_token(self):
        response = self.client.post("/api/v1/auth/social-signup/", {}, format="json")
        self.assertEqual(response.status_code, 403)


@trusted_web_app
class RequestHeaderTests(SimpleTestCase):
    """Which header decides, and what a missing one means."""

    def _allowed(self, **headers):
        return request_may_start_session(RequestFactory().post("/", **headers))

    def test_no_header_at_all_is_allowed(self):
        self.assertTrue(self._allowed())

    def test_an_opaque_or_empty_origin_is_refused(self):
        for origin in ("null", ""):
            with self.subTest(origin=origin):
                self.assertFalse(self._allowed(HTTP_ORIGIN=origin))

    def test_origin_decides_over_the_other_headers(self):
        self.assertFalse(self._allowed(HTTP_ORIGIN=OTHER_SITE, HTTP_SEC_FETCH_SITE="same-origin"))
        self.assertTrue(self._allowed(HTTP_ORIGIN=WEB_APP, HTTP_SEC_FETCH_SITE="cross-site"))

    def test_fetch_site_without_origin(self):
        for value, allowed in (("same-origin", True), ("none", True), ("same-site", False), ("cross-site", False)):
            with self.subTest(value=value):
                self.assertIs(self._allowed(HTTP_SEC_FETCH_SITE=value), allowed)

    def test_referer_without_the_other_two(self):
        self.assertTrue(self._allowed(HTTP_REFERER=f"{WEB_APP}/login"))
        for referer in (f"{OTHER_SITE}/page", "", "not a url", "http://[bad"):
            with self.subTest(referer=referer):
                self.assertFalse(self._allowed(HTTP_REFERER=referer))

    @override_settings(
        CSRF_TRUSTED_ORIGINS=[WEB_APP, "https://*.apps.example.org", "http://localhost:5173"],
        ALLOWED_HOSTS=["testserver"],
    )
    def test_the_same_origins_as_the_csrf_check(self):
        origins = (
            "http://testserver", "https://testserver", "http://testserver:8080", WEB_APP,
            "http://app.example.com", "https://app.example.com:8443", "https://a.apps.example.org",
            "https://apps.example.org", "http://a.apps.example.org", "https://*.apps.example.org",
            "http://localhost:5173", "http://localhost:5174", OTHER_SITE, "null", "", "https://[bad",
        )
        for host in ("testserver", "unknown.example.net"):
            for origin in origins:
                with self.subTest(host=host, origin=origin):
                    request = RequestFactory().post("/", HTTP_HOST=host, HTTP_ORIGIN=origin)
                    django_answer = CsrfViewMiddleware(lambda r: None)._origin_verified(request)
                    self.assertIs(origin_is_trusted(request, origin), django_answer)


# ---------------------------------------------------------------------------
# Every route an anonymous POST reaches, and why it cannot start a session from
# another site.
# ---------------------------------------------------------------------------

#: Anonymous POST views without ``SessionStartOriginMixin``, with the reason.
ANONYMOUS_POST_REASONS = {
    "accounts.views.ProviderSignInStartView": (
        "Starts a provider sign-in and signs nobody in; requires the CSRF token (initial)."
    ),
    "accounts.views.SocialSignupView": "Signs in; every write requires the CSRF token (_enforce_csrf).",
    "accounts.views.ThrottledPasswordResetView": "Sends mail only; no sign-in.",
    "accounts.views.ThrottledPasswordResetConfirmView": "Sets the password only; the person signs in next.",
    "accounts.views.VerifyEmailView": "Confirms an address only; no sign-in.",
    "dj_rest_auth.registration.views.ResendEmailVerificationView": "Sends mail only; no sign-in.",
    "dj_rest_auth.views.LogoutView": "Ends a session, never starts one.",
    "visiban.urls.ApiNotFoundView": "Always 404.",
}

#: Views exempt from Django's CSRF middleware that are not DRF views.
CSRF_EXEMPT_REASONS = {
    "allauth.socialaccount.providers.google.views.LoginByTokenView": (
        "Google posts here from its own origin; the view compares its g_csrf_token cookie and field."
    ),
}

#: The same, for views that exist only under some configurations and so may be absent.
OPTIONAL_CSRF_EXEMPT_REASONS = {
    # Installed only when the OIDC env vars are set (visiban/settings.py _OIDC_ENABLED).
    "allauth.socialaccount.providers.openid_connect.views.BackchannelLogoutView": (
        "The provider's server posts here; it answers 400 before reading the request, "
        "because allauth.usersessions is not installed."
    ),
}


def anonymous_post_views(patterns):
    """Dotted path -> class of each DRF view whose POST an anonymous caller reaches."""
    found = {}
    for _route, pattern in _walk(patterns):
        callback = pattern.callback
        cls = getattr(callback, "cls", None)
        if not (isinstance(cls, type) and issubclass(cls, APIView)):
            continue
        actions = getattr(callback, "actions", None)
        if not (("post" in actions) if actions else hasattr(cls, "post")):
            continue
        view = cls(**(getattr(callback, "initkwargs", {}) or {}))
        view.request = Request(APIRequestFactory().post("/"))
        view.args, view.kwargs, view.format_kwarg = (), {}, None
        view.action = actions["post"] if actions else None
        if all(type(p) is AllowAny for p in view.get_permissions()):
            found[_dotted(cls)] = cls
    return found


def csrf_exempt_plain_views(patterns):
    found = set()
    for _route, pattern in _walk(patterns):
        callback = pattern.callback
        cls = getattr(callback, "cls", None)
        if isinstance(cls, type) and issubclass(cls, APIView):
            continue
        if getattr(callback, "csrf_exempt", False):
            found.add(_dotted(getattr(callback, "view_class", None) or callback))
    return found


def oss_patterns():
    """The root patterns without an installed extension's own routes."""
    return [p for p in root_urls.urlpatterns if p not in root_urls.extension_urlpatterns]


class _OpenPostView(APIView):
    permission_classes = [AllowAny]

    def post(self, request):
        return Response()


class SessionStartInventoryTests(SimpleTestCase):
    def test_every_anonymous_post_checks_the_origin_or_has_a_reason(self):
        views = anonymous_post_views(oss_patterns())
        checked = {k for k, cls in views.items() if issubclass(cls, SessionStartOriginMixin)}
        self.assertEqual(
            checked, {"accounts.views.ThrottledLoginView", "accounts.views.InviteRegisterView"}
        )
        self.assertEqual(
            set(views) - checked,
            set(ANONYMOUS_POST_REASONS),
            "A new anonymous POST that can sign the caller in needs SessionStartOriginMixin; "
            "one that cannot needs a reason in ANONYMOUS_POST_REASONS.",
        )

    def test_every_csrf_exempt_plain_view_has_a_reason(self):
        found = csrf_exempt_plain_views(oss_patterns())
        self.assertEqual(found - set(OPTIONAL_CSRF_EXEMPT_REASONS), set(CSRF_EXEMPT_REASONS))

    def test_the_server_rendered_sign_in_pages_use_the_csrf_middleware(self):
        self.assertIn("django.middleware.csrf.CsrfViewMiddleware", settings.MIDDLEWARE)
        for url in ("/accounts/login/", "/accounts/signup/", "/admin/login/"):
            with self.subTest(url=url):
                self.assertFalse(getattr(resolve(url).func, "csrf_exempt", False))

    def test_negative_a_new_anonymous_post_is_found(self):
        found = anonymous_post_views([path("new/", _OpenPostView.as_view())])
        self.assertEqual(list(found.values()), [_OpenPostView])


class NoSessionFromConfirmationTests(TestCase):
    """The reasons above that say "no sign-in", checked on the routes themselves."""

    def test_a_password_reset_and_an_address_confirmation_sign_nobody_in(self):
        from allauth.account.models import EmailAddress, EmailConfirmationHMAC
        from allauth.account.utils import user_pk_to_url_str
        from allauth.account.forms import default_token_generator as reset_tokens

        user = User.objects.create_user(username="confirm_user", email="confirm@example.com", password=PASSWORD)
        client = APIClient()
        reset = client.post(
            "/api/v1/auth/password/reset/confirm/",
            {
                "uid": user_pk_to_url_str(user), "token": reset_tokens.make_token(user),
                "new_password1": PASSWORD + "x", "new_password2": PASSWORD + "x",
            },
            format="json",
        )
        self.assertEqual(reset.status_code, 200, reset.content)
        self.assertNotIn(SESSION_KEY, client.session)
        address = EmailAddress.objects.get(user=user, email="confirm@example.com")
        confirmed = client.post(
            "/api/v1/auth/registration/verify-email/",
            {"key": EmailConfirmationHMAC(address).key}, format="json",
        )
        self.assertEqual(confirmed.status_code, 200, confirmed.content)
        self.assertNotIn(SESSION_KEY, client.session)
