"""Tests for OAuth + invite-only registration flow.

Covers: invite_utils (shared validation), SocialRegistrationAdapter,
OAuthInviteTokenMiddleware, and the refactored InviteRegisterView.
"""
import hashlib
import re
from datetime import timedelta
from unittest.mock import MagicMock, patch

from django.contrib.sessions.models import Session
from django.test import Client, TestCase, RequestFactory, override_settings
from django.utils import timezone

from accounts.adapter import (
    PENDING_INVITE_SESSION_KEY,
    SocialRegistrationAdapter,
)
from accounts.invite_utils import (
    InviteTokenError,
    consume_invite_token,
    validate_invite_token,
)
from accounts.middleware import OAuthInviteTokenMiddleware
from accounts.models import InviteLink, SiteSetting, User


# ---------------------------------------------------------------------------
# Shared helpers
# ---------------------------------------------------------------------------

def make_user(**kwargs):
    kwargs.setdefault("password", "userpass123!")
    return User.objects.create_user(**kwargs)


def make_admin(**kwargs):
    kwargs.setdefault("username", "admin")
    kwargs.setdefault("password", "adminpass123!")
    u = User.objects.create_user(**kwargs)
    u.is_site_admin = True
    u.save(update_fields=["is_site_admin"])
    return u


def set_mode(mode):
    s = SiteSetting.get()
    s.registration_mode = mode
    s.save()


def create_invite(creator, **kwargs):
    """Create an invite link and return (instance, raw_token)."""
    return InviteLink.generate(created_by=creator, **kwargs)


# ---------------------------------------------------------------------------
# validate_invite_token tests
# ---------------------------------------------------------------------------

class ValidateInviteTokenTests(TestCase):
    def setUp(self):
        self.creator = make_admin(username="creator")  # only site admins mint site invites

    def test_valid_token_returns_link(self):
        link, raw = create_invite(self.creator)
        result = validate_invite_token(raw)
        self.assertEqual(result.pk, link.pk)

    def test_empty_token_raises_missing(self):
        with self.assertRaises(InviteTokenError) as ctx:
            validate_invite_token("")
        self.assertEqual(ctx.exception.code, "invite_missing")

    def test_whitespace_token_raises_missing(self):
        with self.assertRaises(InviteTokenError) as ctx:
            validate_invite_token("   ")
        self.assertEqual(ctx.exception.code, "invite_missing")

    def test_wrong_token_raises_invalid(self):
        create_invite(self.creator)
        with self.assertRaises(InviteTokenError) as ctx:
            validate_invite_token("vbnl_wrong_token_value_here")
        self.assertEqual(ctx.exception.code, "invite_invalid")

    def test_used_token_raises_invalid(self):
        link, raw = create_invite(self.creator, single_use=True)
        link.used_at = timezone.now()
        link.save(update_fields=["used_at"])
        with self.assertRaises(InviteTokenError) as ctx:
            validate_invite_token(raw)
        self.assertEqual(ctx.exception.code, "invite_invalid")

    def test_revoked_token_raises_invalid(self):
        link, raw = create_invite(self.creator)
        link.revoked_at = timezone.now()
        link.save(update_fields=["revoked_at"])
        with self.assertRaises(InviteTokenError) as ctx:
            validate_invite_token(raw)
        self.assertEqual(ctx.exception.code, "invite_invalid")

    def test_expired_token_raises_expired(self):
        link, raw = create_invite(
            self.creator,
            expires_at=timezone.now() - timedelta(hours=1),
        )
        with self.assertRaises(InviteTokenError) as ctx:
            validate_invite_token(raw)
        self.assertEqual(ctx.exception.code, "invite_expired")


class ConsumeInviteTokenTests(TestCase):
    def setUp(self):
        self.creator = make_admin(username="creator")  # only site admins mint site invites

    def test_single_use_sets_used_at(self):
        link, raw = create_invite(self.creator, single_use=True)
        self.assertIsNone(link.used_at)
        consume_invite_token(link)
        link.refresh_from_db()
        self.assertIsNotNone(link.used_at)

    def test_single_use_increments_use_count(self):
        link, raw = create_invite(self.creator, single_use=True)
        self.assertEqual(link.use_count, 0)
        consume_invite_token(link)
        link.refresh_from_db()
        self.assertEqual(link.use_count, 1)

    def test_multi_use_does_not_set_used_at(self):
        link, raw = create_invite(self.creator, single_use=False)
        consume_invite_token(link)
        link.refresh_from_db()
        self.assertIsNone(link.used_at)

    def test_multi_use_increments_use_count_each_call(self):
        # Audit visibility: every successful consumption of a multi-use link
        # must bump the counter so operators can see how widely a leaked
        # link was used before revocation.
        link, raw = create_invite(self.creator, single_use=False)
        consume_invite_token(link)
        consume_invite_token(link)
        consume_invite_token(link)
        link.refresh_from_db()
        self.assertEqual(link.use_count, 3)
        self.assertIsNone(link.used_at)

    def test_single_use_already_stamped_raises_and_does_not_count(self):
        # Defense in depth (#1489): a stale in-memory link whose row was
        # already consumed must not be consumed twice.
        link, raw = create_invite(self.creator, single_use=True)
        InviteLink.objects.filter(pk=link.pk).update(used_at=timezone.now())
        with self.assertRaises(InviteTokenError) as ctx:
            consume_invite_token(link)
        self.assertEqual(ctx.exception.code, "invite_invalid")
        link.refresh_from_db()
        self.assertEqual(link.use_count, 0)

    def test_consume_refreshes_in_memory_instance(self):
        # The caller's `link` reference must reflect the new values so subsequent
        # reads (e.g. in the same request lifecycle) see the incremented counter
        # instead of a stale 0.
        link, raw = create_invite(self.creator, single_use=False)
        consume_invite_token(link)
        self.assertEqual(link.use_count, 1)


# ---------------------------------------------------------------------------
# OAuthInviteTokenMiddleware tests
# ---------------------------------------------------------------------------

class OAuthInviteTokenMiddlewareTests(TestCase):
    def setUp(self):
        self.factory = RequestFactory()
        self.get_response = MagicMock(return_value=MagicMock(status_code=200))
        self.middleware = OAuthInviteTokenMiddleware(self.get_response)

    def _make_request(self, path, query="", method="post", pending=None):
        request = getattr(self.factory, method)(path + ("?" + query if query else ""))
        request.session = {} if pending is None else {PENDING_INVITE_SESSION_KEY: pending}
        return request

    def _process(self, request):
        """The hook Django runs once the URL has resolved; it never answers."""
        self.assertIsNone(self.middleware.process_view(request, None, (), {}))

    def test_stashes_token_on_oauth_login_path(self):
        request = self._make_request(
            "/accounts/google/login/",
            "process=login&invite_token=vbnl_abc123",
        )
        self._process(request)
        self.assertEqual(request.session[PENDING_INVITE_SESSION_KEY], "vbnl_abc123")

    def test_ignores_unknown_prefix_tokens(self):
        request = self._make_request(
            "/accounts/google/login/",
            "process=login&invite_token=not_a_valid_prefix",
        )
        self._process(request)
        self.assertNotIn(PENDING_INVITE_SESSION_KEY, request.session)

    def test_ignores_non_oauth_paths(self):
        request = self._make_request(
            "/api/v1/auth/login/",
            "invite_token=vbnl_abc123",
        )
        self._process(request)
        self.assertNotIn(PENDING_INVITE_SESSION_KEY, request.session)

    def test_ignores_callback_path(self):
        request = self._make_request(
            "/accounts/google/login/callback/",
            "invite_token=vbnl_abc123",
        )
        self._process(request)
        self.assertNotIn(PENDING_INVITE_SESSION_KEY, request.session)

    def test_works_for_all_providers(self):
        for provider in ["google", "github", "gitlab", "oidc"]:
            request = self._make_request(
                f"/accounts/{provider}/login/",
                "invite_token=vbnl_test123",
            )
            self._process(request)
            self.assertEqual(
                request.session.get(PENDING_INVITE_SESSION_KEY),
                "vbnl_test123",
                f"Failed for provider {provider}",
            )

    def test_works_for_generic_oidc_nested_path(self):
        """allauth serves OIDC apps at /accounts/oidc/<provider_id>/login/ (#1314)."""
        request = self._make_request("/accounts/oidc/oidc/login/", "invite_token=vbnl_oidc1")
        self._process(request)
        self.assertEqual(request.session.get(PENDING_INVITE_SESSION_KEY), "vbnl_oidc1")

    def test_ignores_generic_oidc_callback_path(self):
        request = self._make_request("/accounts/oidc/oidc/login/callback/", "invite_token=vbnl_oidc1")
        self._process(request)
        self.assertNotIn(PENDING_INVITE_SESSION_KEY, request.session)

    def test_no_token_param_leaves_no_invite_pending(self):
        request = self._make_request("/accounts/google/login/", "process=login")
        self._process(request)
        self.assertNotIn(PENDING_INVITE_SESSION_KEY, request.session)

    def test_the_pending_invite_is_the_one_this_sign_in_came_with(self):
        for query, expected in (
            ("invite_token=vbng_query", "vbng_query"),
            ("invite_token=not_a_valid_prefix", None),
            ("invite_token=", None),
            ("process=login", None),
        ):
            with self.subTest(query=query):
                request = self._make_request("/accounts/google/login/", query, pending="vbnl_pending")
                self._process(request)
                self.assertEqual(request.session.get(PENDING_INVITE_SESSION_KEY), expected)

    def test_only_a_post_starts_a_sign_in(self):
        for method in ("get", "head"):
            with self.subTest(method=method):
                request = self._make_request(
                    "/accounts/google/login/", "invite_token=vbnl_query", method=method, pending="vbnl_pending"
                )
                self._process(request)
                self.assertEqual(request.session, {PENDING_INVITE_SESSION_KEY: "vbnl_pending"})

    def test_the_callback_keeps_the_pending_invite(self):
        request = self._make_request("/accounts/google/login/callback/", pending="vbnl_pending")
        self._process(request)
        self.assertEqual(request.session, {PENDING_INVITE_SESSION_KEY: "vbnl_pending"})

    def test_the_request_is_passed_through(self):
        request = self._make_request("/accounts/google/login/", "invite_token=vbnl_abc123")
        self.assertIs(self.middleware(request), self.get_response.return_value)


@override_settings(SOCIALACCOUNT_PROVIDERS={"google": {"APP": {"client_id": "g-id", "secret": "g-secret"}}})
class ContinuePageInviteTests(TestCase):
    """The pending invite follows a sign-in started from allauth's Continue page."""

    URL = "/accounts/google/login/"
    INVITE_URL = f"{URL}?process=login&invite_token=vbnl_abc123"

    def setUp(self):
        SiteSetting.get()  # creates the singleton, so a first read is not counted as a write
        self.client = Client(enforce_csrf_checks=True)

    def _submit_the_page(self, url):
        """GET the page, then submit its form as a browser does."""
        page = self.client.get(url)
        self.assertEqual(page.status_code, 200)
        html = page.content.decode()
        forms = re.findall(r"<form[^>]*>", html)
        self.assertEqual(len(forms), 1)
        # No action: the form posts back to the page's address, query string included.
        self.assertNotIn("action=", forms[0])
        token = re.search(r'name="csrfmiddlewaretoken" value="(\w+)"', html)[1]
        return self.client.post(url, {"csrfmiddlewaretoken": token})

    def test_the_invite_link_keeps_its_invite_through_the_page_and_its_form(self):
        response = self._submit_the_page(self.INVITE_URL)
        self.assertEqual(response.status_code, 302)
        self.assertTrue(response["Location"].startswith("https://accounts.google.com/"))
        self.assertEqual(self.client.session[PENDING_INVITE_SESSION_KEY], "vbnl_abc123")

    def test_a_sign_in_without_an_invite_leaves_none_pending(self):
        self._submit_the_page(self.INVITE_URL)
        self.assertEqual(self._submit_the_page(f"{self.URL}?process=login").status_code, 302)
        self.assertNotIn(PENDING_INVITE_SESSION_KEY, self.client.session)

    def test_only_the_submitted_form_makes_the_invite_pending(self):
        for method in ("GET", "HEAD"):
            with self.subTest(method=method):
                response = self.client.generic(method, self.INVITE_URL)
                self.assertEqual(response.status_code, 200)
                self.assertNotIn("sessionid", response.cookies)
                self.assertEqual(Session.objects.count(), 0)

    def test_a_refused_form_does_not_make_the_invite_pending(self):
        response = self.client.post(self.INVITE_URL)
        self.assertEqual(response.status_code, 403)
        self.assertNotIn("sessionid", response.cookies)
        self.assertEqual(Session.objects.count(), 0)


@override_settings(SOCIALACCOUNT_PROVIDERS={"google": {"APP": {"client_id": "g-id", "secret": "g-secret"}}})
class TokenSignInInviteTests(TestCase):
    """The pending invite follows Google's token sign-in."""

    URL = "/accounts/google/login/token/"

    def setUp(self):
        SiteSetting.get()
        self.client = Client(enforce_csrf_checks=False)
        self.client.post("/accounts/google/login/?invite_token=vbnl_earlier")
        self.assertEqual(self.client.session[PENDING_INVITE_SESSION_KEY], "vbnl_earlier")
        self.client.handler.enforce_csrf_checks = True

    def _sign_in(self, query="", cookie="double-submit", body="double-submit"):
        """POST as Google's button does; the credential itself is not a real one."""
        self.client.cookies.pop("g_csrf_token", None)
        if cookie is not None:
            self.client.cookies["g_csrf_token"] = cookie
        data = {"credential": "not-a-jwt"}
        if body is not None:
            data["g_csrf_token"] = body
        response = self.client.post(self.URL + query, data)
        self.assertEqual(response.status_code, 401)

    def test_an_invite_from_an_earlier_start_is_not_used(self):
        self._sign_in()
        self.assertNotIn(PENDING_INVITE_SESSION_KEY, self.client.session)

    def test_the_invite_this_start_carries_is_pending(self):
        self._sign_in("?invite_token=vbnl_this_start")
        self.assertEqual(self.client.session[PENDING_INVITE_SESSION_KEY], "vbnl_this_start")

    def test_a_refused_sign_in_leaves_the_pending_invite_alone(self):
        for cookie, body in (
            (None, "double-submit"),
            ("double-submit", None),
            ("double-submit", "something-else"),
            (None, None),
            ("", ""),
        ):
            with self.subTest(cookie=cookie, body=body):
                self._sign_in("?invite_token=vbnl_this_start", cookie=cookie, body=body)
                self.assertEqual(self.client.session[PENDING_INVITE_SESSION_KEY], "vbnl_earlier")


# ---------------------------------------------------------------------------
# SocialRegistrationAdapter tests
# ---------------------------------------------------------------------------

class SocialRegistrationAdapterIsOpenTests(TestCase):
    """Test is_open_for_signup across registration modes."""

    def setUp(self):
        self.creator = make_admin(username="creator")  # only site admins mint site invites
        self.adapter = SocialRegistrationAdapter()
        self.factory = RequestFactory()

    def _request_with_session(self, token=None):
        request = self.factory.get("/accounts/google/login/callback/")
        request.session = {}
        if token:
            request.session[PENDING_INVITE_SESSION_KEY] = token
        return request

    def test_open_mode_allows_signup(self):
        set_mode(SiteSetting.RegistrationMode.OPEN)
        request = self._request_with_session()
        self.assertTrue(self.adapter.is_open_for_signup(request, MagicMock()))

    def test_closed_mode_redirects(self):
        # #1323: CLOSED mode must redirect to the frontend with
        # auth_error=signup_closed instead of returning False directly —
        # returning False lets allauth render its own stock
        # "account/signup_closed" template in-process, a UX dead-end for
        # the SPA (same class of bug as the INVITE_ONLY branches below).
        set_mode(SiteSetting.RegistrationMode.CLOSED)
        request = self._request_with_session()
        from allauth.core.exceptions import ImmediateHttpResponse
        with self.assertRaises(ImmediateHttpResponse) as ctx:
            self.adapter.is_open_for_signup(request, MagicMock())
        self.assertIn("auth_error=signup_closed", ctx.exception.response.url)

    def test_invite_only_with_valid_token_allows_signup(self):
        set_mode(SiteSetting.RegistrationMode.INVITE_ONLY)
        _link, raw = create_invite(self.creator)
        request = self._request_with_session(token=raw)
        self.assertTrue(self.adapter.is_open_for_signup(request, MagicMock()))

    def test_invite_only_token_whose_creator_lost_site_admin_redirects(self):
        """OAuth signup re-checks the site invite's creator too (#1540)."""
        set_mode(SiteSetting.RegistrationMode.INVITE_ONLY)
        _link, raw = create_invite(self.creator)
        User.objects.filter(pk=self.creator.pk).update(is_site_admin=False)
        request = self._request_with_session(token=raw)
        from allauth.core.exceptions import ImmediateHttpResponse
        with self.assertRaises(ImmediateHttpResponse) as ctx:
            self.adapter.is_open_for_signup(request, MagicMock())
        self.assertIn("auth_error=invite_invalid", ctx.exception.response.url)

    def test_invite_only_without_token_redirects(self):
        set_mode(SiteSetting.RegistrationMode.INVITE_ONLY)
        request = self._request_with_session()
        from allauth.core.exceptions import ImmediateHttpResponse
        with self.assertRaises(ImmediateHttpResponse) as ctx:
            self.adapter.is_open_for_signup(request, MagicMock())
        self.assertIn("auth_error=invite_required", ctx.exception.response.url)

    def test_invite_only_with_expired_token_redirects(self):
        set_mode(SiteSetting.RegistrationMode.INVITE_ONLY)
        _link, raw = create_invite(
            self.creator,
            expires_at=timezone.now() - timedelta(hours=1),
        )
        request = self._request_with_session(token=raw)
        from allauth.core.exceptions import ImmediateHttpResponse
        with self.assertRaises(ImmediateHttpResponse) as ctx:
            self.adapter.is_open_for_signup(request, MagicMock())
        self.assertIn("auth_error=invite_expired", ctx.exception.response.url)
        # Session should be cleaned up.
        self.assertNotIn(PENDING_INVITE_SESSION_KEY, request.session)

    def test_invite_only_with_used_token_redirects(self):
        set_mode(SiteSetting.RegistrationMode.INVITE_ONLY)
        link, raw = create_invite(self.creator, single_use=True)
        link.used_at = timezone.now()
        link.save(update_fields=["used_at"])
        request = self._request_with_session(token=raw)
        from allauth.core.exceptions import ImmediateHttpResponse
        with self.assertRaises(ImmediateHttpResponse) as ctx:
            self.adapter.is_open_for_signup(request, MagicMock())
        self.assertIn("auth_error=invite_invalid", ctx.exception.response.url)

    def test_invite_only_with_bogus_token_redirects(self):
        set_mode(SiteSetting.RegistrationMode.INVITE_ONLY)
        request = self._request_with_session(token="vbnl_totally_bogus_value")
        from allauth.core.exceptions import ImmediateHttpResponse
        with self.assertRaises(ImmediateHttpResponse):
            self.adapter.is_open_for_signup(request, MagicMock())


@override_settings(LOGIN_REDIRECT_URL="http://localhost:5173")
class SocialRegistrationAdapterSaveUserTests(TestCase):
    """Test that save_user consumes the invite token after user creation."""

    def setUp(self):
        self.creator = make_admin(username="creator")  # only site admins mint site invites
        self.adapter = SocialRegistrationAdapter()
        self.factory = RequestFactory()

    def test_consumes_single_use_token_on_save(self):
        set_mode(SiteSetting.RegistrationMode.INVITE_ONLY)
        link, raw = create_invite(self.creator, single_use=True)

        request = self.factory.get("/")
        request.session = {PENDING_INVITE_SESSION_KEY: raw}

        # Mock sociallogin to return a user from super().save_user()
        mock_sociallogin = MagicMock()
        new_user = make_user(username="newuser_oauth")
        mock_sociallogin.user = new_user

        with patch.object(
            SocialRegistrationAdapter.__bases__[0],
            "save_user",
            return_value=new_user,
        ):
            result = self.adapter.save_user(request, mock_sociallogin, form=None)

        self.assertEqual(result, new_user)
        link.refresh_from_db()
        self.assertIsNotNone(link.used_at)
        # Session key should be consumed (popped).
        self.assertNotIn(PENDING_INVITE_SESSION_KEY, request.session)

    def test_does_not_consume_multi_use_token(self):
        set_mode(SiteSetting.RegistrationMode.INVITE_ONLY)
        link, raw = create_invite(self.creator, single_use=False)

        request = self.factory.get("/")
        request.session = {PENDING_INVITE_SESSION_KEY: raw}

        mock_sociallogin = MagicMock()
        new_user = make_user(username="newuser_multi")
        mock_sociallogin.user = new_user

        with patch.object(
            SocialRegistrationAdapter.__bases__[0],
            "save_user",
            return_value=new_user,
        ):
            self.adapter.save_user(request, mock_sociallogin, form=None)

        link.refresh_from_db()
        self.assertIsNone(link.used_at)

    def test_open_mode_skips_token_consumption(self):
        set_mode(SiteSetting.RegistrationMode.OPEN)

        request = self.factory.get("/")
        request.session = {}

        mock_sociallogin = MagicMock()
        new_user = make_user(username="newuser_open")
        mock_sociallogin.user = new_user

        with patch.object(
            SocialRegistrationAdapter.__bases__[0],
            "save_user",
            return_value=new_user,
        ):
            result = self.adapter.save_user(request, mock_sociallogin, form=None)

        self.assertEqual(result, new_user)


# ---------------------------------------------------------------------------
# InviteRegisterView refactored to use shared utility
# ---------------------------------------------------------------------------

class InviteRegisterViewRefactorTests(TestCase):
    """Verify InviteRegisterView still works after refactoring to use shared utils."""

    def setUp(self):
        self.creator = make_admin()
        self.client.force_login(self.creator)
        # Create an invite link via admin API.
        resp = self.client.post(
            "/api/v1/admin/invite-links/",
            {"ttl_days": 7, "single_use": True},
            content_type="application/json",
        )
        self.assertEqual(resp.status_code, 201)
        self.raw_token = resp.json()["raw_token"]
        self.client.logout()

    def test_invite_only_registration_with_valid_token(self):
        set_mode(SiteSetting.RegistrationMode.INVITE_ONLY)
        resp = self.client.post(
            "/api/v1/auth/registration/",
            {
                "email": "newuser@example.com",
                "password1": "securepassword123!",
                "password2": "securepassword123!",
                "invite_token": self.raw_token,
            },
            content_type="application/json",
        )
        self.assertIn(resp.status_code, (200, 201, 204))

    def test_invite_only_registration_without_token_fails(self):
        set_mode(SiteSetting.RegistrationMode.INVITE_ONLY)
        resp = self.client.post(
            "/api/v1/auth/registration/",
            {
                "email": "newuser2@example.com",
                "password1": "securepassword123!",
                "password2": "securepassword123!",
            },
            content_type="application/json",
        )
        self.assertEqual(resp.status_code, 400)
        self.assertIn("invite_token", resp.json())

    def test_invite_only_registration_with_expired_token_fails(self):
        set_mode(SiteSetting.RegistrationMode.INVITE_ONLY)
        # Expire the token.
        token_hash = hashlib.sha256(self.raw_token.encode()).hexdigest()
        link = InviteLink.objects.get(token_hash=token_hash)
        link.expires_at = timezone.now() - timedelta(hours=1)
        link.save(update_fields=["expires_at"])
        resp = self.client.post(
            "/api/v1/auth/registration/",
            {
                "email": "newuser3@example.com",
                "password1": "securepassword123!",
                "password2": "securepassword123!",
                "invite_token": self.raw_token,
            },
            content_type="application/json",
        )
        self.assertEqual(resp.status_code, 400)
