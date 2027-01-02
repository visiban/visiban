"""A provider sign-in that is canceled or failed, and then tried again with its invite.

The whole round trip through the real middleware and allauth views: start at
the provider's login URL, come back canceled, start again, callback. Only the
provider's own two answers are replaced (``github_callback``).
"""
from allauth.socialaccount.providers.base import AuthError
from django.test import RequestFactory, TestCase, override_settings

from accounts.adapter import PENDING_INVITE_SESSION_KEY, SocialRegistrationAdapter
from accounts.models import SiteSetting, User
from accounts.tests.social_signup_helpers import FRONTEND, PROVIDERS, github_callback, set_mode
from accounts.tests.test_oauth_invite_concurrency import KINDS
from accounts.tests.test_oauth_invite_concurrency import _Fixture as InviteFixture
from boards.models import BoardMembership
from groups.models import GroupMembership

START = "/accounts/github/login/?process=login"
CANCELED = f"{FRONTEND}?auth_error=oauth_canceled"
FAILED = f"{FRONTEND}?auth_error=oauth_failed"
EMAIL = "retry@example.com"
PROFILE = {
    "id": 4242, "login": "retry", "name": "Retry", "email": EMAIL,
    "emails": [{"email": EMAIL, "primary": True, "verified": True}],
}


@override_settings(SOCIALACCOUNT_PROVIDERS=PROVIDERS, FRONTEND_URL=FRONTEND, LOGIN_REDIRECT_URL=FRONTEND)
class ProviderSignInRetryTests(InviteFixture, TestCase):
    def setUp(self):
        set_mode(SiteSetting.RegistrationMode.INVITE_ONLY)

    def start(self, raw=None):
        response = self.client.post(f"{START}&invite_token={raw}" if raw else START)
        self.assertEqual(response.status_code, 302)
        self.assertTrue(response["Location"].startswith("https://github.com/"), response["Location"])
        return response

    def finish(self, start):
        with self.captureOnCommitCallbacks(execute=True):
            return github_callback(self.client, start, PROFILE)

    def assertSignedUpWithTheInvite(self, kind):
        user = User.objects.get(email=EMAIL)
        self.assertEqual(self.client.session["_auth_user_id"], str(user.pk))
        self.link.refresh_from_db()
        self.assertIsNotNone(self.link.used_at)
        if kind == "group":
            self.assertTrue(GroupMembership.objects.filter(group=self.link.group, user=user).exists())
        if kind == "board":
            self.assertTrue(BoardMembership.objects.filter(board=self.link.board, user=user).exists())
        self.assertNotIn(PENDING_INVITE_SESSION_KEY, self.client.session)

    def test_a_second_try_with_the_invite_creates_the_account(self):
        for kind in KINDS:
            for error, back in (("access_denied", CANCELED), ("server_error", FAILED)):
                with self.subTest(kind=kind, error=error):
                    User.objects.filter(email=EMAIL).delete()
                    User.objects.filter(username=f"inv_admin_{kind}").delete()
                    self.client.logout()
                    raw = self.make_invite(kind)
                    response = github_callback(self.client, self.start(raw), error=error)
                    self.assertRedirects(response, back, fetch_redirect_response=False)
                    self.assertFalse(User.objects.filter(email=EMAIL).exists())
                    response = self.finish(self.start(raw))
                    self.assertRedirects(response, FRONTEND, fetch_redirect_response=False)
                    self.assertSignedUpWithTheInvite(kind)

    def test_a_second_try_without_the_invite_does_not_use_it(self):
        raw = self.make_invite("site")
        github_callback(self.client, self.start(raw), error="access_denied")
        response = self.finish(self.start())
        self.assertRedirects(response, f"{FRONTEND}?auth_error=invite_required", fetch_redirect_response=False)
        self.assertFalse(User.objects.filter(email=EMAIL).exists())
        self.link.refresh_from_db()
        self.assertIsNone(self.link.used_at)

    def test_a_used_invite_is_refused_on_the_next_try(self):
        raw = self.make_invite("site")
        self.finish(self.start(raw))
        self.client.logout()
        User.objects.filter(email=EMAIL).delete()
        response = self.finish(self.start(raw))
        self.assertRedirects(response, f"{FRONTEND}?auth_error=invite_invalid", fetch_redirect_response=False)
        self.assertNotIn(PENDING_INVITE_SESSION_KEY, self.client.session)

    def test_an_existing_account_sign_in_drops_the_pending_invite(self):
        self.finish(self.start(self.make_invite("site")))
        self.client.logout()
        start = self.start()
        session = self.client.session
        session[PENDING_INVITE_SESSION_KEY] = "left-over"
        session.save()
        self.finish(start)
        self.assertEqual(self.client.session["_auth_user_id"], str(User.objects.get(email=EMAIL).pk))
        self.assertNotIn(PENDING_INVITE_SESSION_KEY, self.client.session)

    def test_a_canceled_connect_keeps_allauths_page(self):
        user = User.objects.create_user(username="pw", email="pw@example.com", password="pass12345678")
        self.client.force_login(user)
        start = self.client.post("/accounts/github/login/?process=connect")
        response = github_callback(self.client, start, error="access_denied")
        self.assertRedirects(response, "/accounts/3rdparty/login/cancelled/", fetch_redirect_response=False)

    def test_without_the_session_state_nothing_is_redirected(self):
        request = RequestFactory().get("/accounts/github/login/callback/")
        for context in (None, {}, {"state": None}, {"state": {}}, {"state": "login"}):
            with self.subTest(context=context):
                self.assertIsNone(SocialRegistrationAdapter().on_authentication_error(
                    request, None, error=AuthError.CANCELLED, extra_context=context
                ))
