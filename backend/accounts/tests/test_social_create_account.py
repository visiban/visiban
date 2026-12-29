"""``SocialRegistrationAdapter.create_account``: all of a provider signup, or none of it (#1318)."""
from unittest import mock

from allauth.account.models import EmailAddress
from allauth.socialaccount.adapter import get_adapter
from allauth.socialaccount.models import SocialAccount, SocialLogin
from django.db import IntegrityError
from django.test import RequestFactory, TestCase

from accounts.adapter import PENDING_INVITE_SESSION_KEY, SignupRefused, SocialRegistrationAdapter
from accounts.models import InviteLink, SiteSetting, User
from accounts.validators import registration_email_in_use


def set_mode(mode):
    setting = SiteSetting.get()
    setting.registration_mode = mode
    setting.save()


def make_login(request, uid="uid-1", username="newcomer", email="newcomer@example.com"):
    sociallogin = SocialLogin(
        user=User(username=username, email=email),
        account=SocialAccount(provider="github", uid=uid, extra_data={}),
        email_addresses=[EmailAddress(email=email, verified=True, primary=True)],
    )
    sociallogin.provider = get_adapter().get_provider(request, "github")
    return sociallogin


class CreateAccountTests(TestCase):
    def setUp(self):
        self.addCleanup(set_mode, SiteSetting.RegistrationMode.OPEN)
        self.request = RequestFactory().get("/accounts/github/login/callback/")
        self.request.session = {}

    def create(self, **kwargs):
        return SocialRegistrationAdapter().create_account(
            self.request, make_login(self.request, **kwargs), check_address=lambda: None
        )

    def _site_invite(self):
        admin = User.objects.create_user(username="inviter", password="p", email="inviter@example.com")
        User.objects.filter(pk=admin.pk).update(is_site_admin=True)
        admin.refresh_from_db()
        return InviteLink.generate(created_by=admin, single_use=True)

    def test_open_mode_creates_user_identity_and_address(self):
        user = self.create()
        self.assertEqual(user.username, "newcomer")
        self.assertTrue(SocialAccount.objects.filter(user=user, uid="uid-1").exists())
        self.assertTrue(EmailAddress.objects.filter(user=user, verified=True).exists())

    def test_open_mode_existing_identity_leaves_no_second_user(self):
        self.create()
        with self.assertRaises(IntegrityError):
            self.create(username="second", email="second@example.com")
        self.assertFalse(User.objects.filter(username="second").exists())
        self.assertEqual(SocialAccount.objects.filter(uid="uid-1").count(), 1)

    def test_closed_mode_is_refused_with_the_gate_code(self):
        set_mode(SiteSetting.RegistrationMode.CLOSED)
        with self.assertRaises(SignupRefused) as ctx:
            self.create()
        self.assertEqual(ctx.exception.code, "signup_closed")
        self.assertFalse(User.objects.filter(username="newcomer").exists())

    def test_invite_only_without_a_token_is_refused(self):
        set_mode(SiteSetting.RegistrationMode.INVITE_ONLY)
        with self.assertRaises(SignupRefused) as ctx:
            self.create()
        self.assertEqual(ctx.exception.code, "invite_required")
        self.assertFalse(User.objects.filter(username="newcomer").exists())

    def test_invite_is_consumed_and_dropped_from_the_session(self):
        link, raw = self._site_invite()
        set_mode(SiteSetting.RegistrationMode.INVITE_ONLY)
        self.request.session[PENDING_INVITE_SESSION_KEY] = raw
        self.create()
        link.refresh_from_db()
        self.assertIsNotNone(link.used_at)
        self.assertNotIn(PENDING_INVITE_SESSION_KEY, self.request.session)

    def test_refused_invite_is_dropped_from_the_session(self):
        set_mode(SiteSetting.RegistrationMode.INVITE_ONLY)
        self.request.session[PENDING_INVITE_SESSION_KEY] = "vbnl_unknown"
        with self.assertRaises(SignupRefused) as ctx:
            self.create()
        self.assertEqual(ctx.exception.code, "invite_invalid")
        self.assertNotIn(PENDING_INVITE_SESSION_KEY, self.request.session)

    def test_a_lost_username_keeps_the_invite_usable(self):
        link, raw = self._site_invite()
        set_mode(SiteSetting.RegistrationMode.INVITE_ONLY)
        self.request.session[PENDING_INVITE_SESSION_KEY] = raw
        with self.assertRaises(IntegrityError):
            self.create(username="inviter")
        link.refresh_from_db()
        self.assertIsNone(link.used_at)
        self.assertEqual(self.request.session[PENDING_INVITE_SESSION_KEY], raw)


class RegistrationEmailInUseTests(TestCase):
    def test_absent_address_is_not_in_use(self):
        for value in ("", None):
            with self.subTest(value=value):
                self.assertFalse(registration_email_in_use(value))

    def test_account_email_username_and_verified_address_are_in_use(self):
        user = User.objects.create_user(username="name@example.com", password="p", email="holder@example.com")
        EmailAddress.objects.create(user=user, email="second@example.com", verified=True)
        for value in ("HOLDER@example.com", "name@example.com", "second@example.com"):
            with self.subTest(value=value):
                self.assertTrue(registration_email_in_use(value))
        self.assertFalse(registration_email_in_use("free@example.com"))

    def test_rest_registration_uses_the_shared_rule(self):
        with mock.patch("accounts.serializers.registration_email_in_use", return_value=True) as rule:
            response = self.client.post(
                "/api/v1/auth/registration/",
                {"email": "free@example.com", "password1": "Correct-horse-9", "password2": "Correct-horse-9"},
            )
        rule.assert_called_once()
        self.assertEqual(response.status_code, 400)
        self.assertEqual(
            response.json()["email"], ["User is already registered with this e-mail address."]
        )
