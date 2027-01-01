"""One address rule on provider sign-up, and an unchanged username is not written.

The provider callback applies the Welcome step's address rule, which compares
with usernames as well as emails. The profile API and choose-username leave a
resent, unchanged username alone and answer with the stored one.
"""
from unittest import mock

from allauth.socialaccount.models import SocialAccount
from django.test import TestCase, override_settings

from accounts.models import InviteLink, SiteSetting, User
from accounts.social_connect import PENDING_CONNECT_SESSION_KEY
from accounts.tests.email_change_helpers import PasswordConfirmingAPIClient
from accounts.tests.social_signup_helpers import FRONTEND, PROVIDERS, callback, set_mode, site_invite
from accounts.tests.test_social_signup_welcome import welcome_settings

PW = "Str0ng-pass-phrase!"
ADDRESS = "maya@example.com"
PUBLIC = "public@example.com"
FREE = "free@example.com"
ME = "/api/v1/auth/me/"
CHOOSE_USERNAME = "/api/v1/auth/choose-username/"


def _provider_callback(client, email=ADDRESS, login="maya", public=None):
    """A GitHub callback with a verified primary address, so there is no Welcome step."""
    emails = [{"email": email, "primary": True, "verified": True}]
    payload = {"id": 1, "login": login, "name": "Maya", "email": public or email, "emails": emails}
    return callback(client, "github", payload)


@welcome_settings
@override_settings(SOCIALACCOUNT_PROVIDERS=PROVIDERS, LOGIN_REDIRECT_URL=FRONTEND, FRONTEND_URL=FRONTEND)
class ProviderAddressTests(TestCase):
    def setUp(self):
        set_mode(SiteSetting.RegistrationMode.OPEN)

    def holder(self, username=ADDRESS.upper(), **extra):
        return User.objects.create_user(username=username, email="other@example.com", password=PW, **extra)

    def assert_refused(self, response, users):
        self.assertIn("auth_error=account_exists", response["Location"])
        self.assertIn("provider=github", response["Location"])
        self.assertEqual(User.objects.count(), users)
        self.assertFalse(SocialAccount.objects.exists())
        self.assertNotIn(PENDING_CONNECT_SESSION_KEY, self.client.session)

    def test_an_address_that_is_a_username_is_refused(self):
        for active in (True, False):
            with self.subTest(active=active):
                User.objects.all().delete()
                self.holder(is_active=active)
                users = User.objects.count()
                session = self.client.session
                session[PENDING_CONNECT_SESSION_KEY] = {"provider": "google", "user_ids": [1]}
                session.save()
                self.assert_refused(_provider_callback(self.client), users)

    def test_the_profile_address_is_checked_too(self):
        self.holder(username=PUBLIC)
        users = User.objects.count()
        self.assert_refused(_provider_callback(self.client, email=FREE, public=PUBLIC), users)

    def test_an_invite_is_not_redeemed(self):
        set_mode(SiteSetting.RegistrationMode.INVITE_ONLY)
        invite, raw_token = site_invite()
        self.holder()
        users = User.objects.count()
        session = self.client.session
        session["pending_invite_token"] = raw_token
        session.save()
        self.assert_refused(_provider_callback(self.client), users)
        invite = InviteLink.objects.get(pk=invite.pk)
        self.assertIsNone(invite.used_at)

    def test_a_name_taken_before_the_locked_check_is_refused(self):
        locked = []

        def lock(*names):
            locked.append(names)
            self.holder()

        with mock.patch("accounts.signup_lock.lock_signup_email", lock):
            response = _provider_callback(self.client)
        self.assertEqual(len(locked), 1)
        self.assertIn(ADDRESS, locked[0])
        # The holder is created inside the sign-up's transaction here, so it is
        # rolled back with it.
        self.assert_refused(response, 0)

    def test_a_free_address_signs_up_and_can_sign_in_again(self):
        self.assertIn("signed_up=1", _provider_callback(self.client, login=ADDRESS)["Location"])
        user = SocialAccount.objects.get().user
        self.assertEqual(user.email, ADDRESS)
        # A linked identity is not judged by the sign-up rule.
        self.client.logout()
        User.objects.filter(pk=user.pk).update(username="maya")
        self.holder()
        response = _provider_callback(self.client)
        self.assertNotIn("auth_error", response["Location"])
        self.assertEqual(self.client.session["_auth_user_id"], str(user.pk))


class UnchangedUsernameTests(TestCase):
    """An administrator's rename lands after the request has loaded the user."""

    def setUp(self):
        set_mode(SiteSetting.RegistrationMode.OPEN)
        self.user = User.objects.create_user(username="lee", email="lee@example.com", password=PW)
        self.client = PasswordConfirmingAPIClient(password=PW)
        self.client.force_login(self.user)

    def _renamed_meanwhile(self, request):
        """Rename between the load of ``request.user`` and the view's own work."""
        from rest_framework.views import APIView

        initial = APIView.initial

        def rename_after_load(view, drf_request, *args, **kwargs):
            initial(view, drf_request, *args, **kwargs)
            self.assertEqual(drf_request.user.username, "lee")
            User.objects.filter(pk=self.user.pk).update(username="renamed")

        with mock.patch.object(APIView, "initial", rename_after_load):
            return request()

    def assert_kept(self, response):
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()["username"], "renamed")
        self.user.refresh_from_db()
        self.assertEqual(self.user.username, "renamed")

    def test_the_profile_keeps_a_rename_and_saves_the_other_field(self):
        response = self._renamed_meanwhile(lambda: self.client.patch(
            ME, {"username": "lee", "display_name": "Lee Two"}, format="json"
        ))
        self.assert_kept(response)
        self.assertEqual(self.user.display_name, "Lee Two")

    def test_choose_username_keeps_a_rename(self):
        self.assert_kept(self._renamed_meanwhile(
            lambda: self.client.post(CHOOSE_USERNAME, {"username": "lee"}, format="json")
        ))

    def test_choose_username_still_clears_a_forced_change(self):
        User.objects.filter(pk=self.user.pk).update(must_change_username=True)
        self.assert_kept(self._renamed_meanwhile(
            lambda: self.client.post(CHOOSE_USERNAME, {"username": "lee"}, format="json")
        ))
        self.assertFalse(self.user.must_change_username)

    def test_a_change_of_case_is_written(self):
        for send in (
            lambda name: self.client.patch(ME, {"username": name}, format="json"),
            lambda name: self.client.post(CHOOSE_USERNAME, {"username": name}, format="json"),
        ):
            User.objects.filter(pk=self.user.pk).update(username="lee")
            response = send("Lee")
            self.assertEqual(response.status_code, 200, response.content)
            self.user.refresh_from_db()
            self.assertEqual((self.user.username, response.json()["username"]), ("Lee", "Lee"))
