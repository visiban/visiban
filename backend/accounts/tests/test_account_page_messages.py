"""Account page messages are kept in the session and shown on the page that needs them.

allauth's messages are queued only for its ``/accounts/email/`` page
(``RegistrationAdapter.add_message``), and Django's message framework stores
them in the session (``visiban.message_storage``).
"""
import re
from unittest import mock

from allauth.account.models import EmailAddress
from allauth.socialaccount.models import SocialAccount
from allauth.socialaccount.providers import registry
from allauth.socialaccount.providers.openid_connect.provider import OpenIDConnectProvider
from django.conf import settings
from django.contrib.messages import constants
from django.contrib.messages.storage.base import Message
from django.contrib.messages.storage.cookie import CookieStorage
from django.contrib.messages.storage.session import SessionStorage
from django.core import mail
from django.core.cache import cache
from django.http import HttpResponse
from django.test import RequestFactory, TestCase, override_settings
from django.urls import reverse

from accounts.adapter import RegistrationAdapter
from accounts.models import User
from accounts.tests.email_change_helpers import reauthenticate
from accounts.tests.social_signup_helpers import FRONTEND, PROVIDERS, callback, gitlab_payload

LOGIN_PAGE = "/accounts/login/"
EMAIL_PAGE = "/accounts/email/"
PASSWORD = "Pw-account.long-enough"  # gitleaks:allow -- test-only fixture password, not a credential
EMAIL = "kim.pages@example.com"
NEW_EMAIL = "kim.pages.new@example.com"
UID = "7"
DEFAULT_STORAGE_TEXT = "Message from the default storage"


@override_settings(
    ROOT_URLCONF="accounts.tests.social_signup_helpers",
    SOCIALACCOUNT_PROVIDERS=PROVIDERS,
    FRONTEND_URL=FRONTEND,
    LOGIN_REDIRECT_URL=FRONTEND,
    ACCOUNT_EMAIL_VERIFICATION="optional",
    STORAGES={
        "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
        "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
    },
)
class MessagePageTestCase(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.user = User.objects.create_user(username="kimpages", email=EMAIL, password=PASSWORD)
        EmailAddress.objects.create(user=self.user, email=EMAIL, verified=True, primary=True)

    def shown(self, response):
        self.assertEqual(response.status_code, 200)
        return [str(message) for message in response.context["messages"]]

    def assertNoMessagesOnLoginPage(self):
        self.assertNotIn("_auth_user_id", self.client.session)
        response = self.client.get(LOGIN_PAGE)
        self.assertEqual(self.shown(response), [])

    def sign_out(self):
        self.assertEqual(self.client.post("/api/v1/auth/logout/").status_code, 200)

    def password_sign_in(self):
        response = self.client.post(LOGIN_PAGE, {"login": "kimpages", "password": PASSWORD})
        self.assertEqual(response.status_code, 302)

    def provider_callback(self, payload, **params):
        # The OIDC app is installed only when its environment variables are set.
        with mock.patch.dict(registry.provider_map, {OpenIDConnectProvider.id: OpenIDConnectProvider}):
            with self.captureOnCommitCallbacks(execute=True):
                return callback(self.client, "gitlab", payload, **params)


class MessageScopeTests(MessagePageTestCase):
    """Account page messages are shown on the email page only, never on the sign-in page."""

    def test_the_login_page_shows_none_for_a_provider_sign_in(self):
        SocialAccount.objects.create(user=self.user, provider="gitlab", uid=UID)
        self.provider_callback(gitlab_payload(uid=int(UID), email=EMAIL))
        self.assertEqual(self.client.session["_auth_user_id"], str(self.user.pk))
        self.sign_out()
        self.assertNoMessagesOnLoginPage()

    def test_the_login_page_shows_none_for_a_provider_sign_up(self):
        payload = {
            "id": 9002, "login": "newpages", "name": "New", "email": NEW_EMAIL,
            "emails": [{"email": NEW_EMAIL, "primary": True, "verified": True}],
        }
        with self.captureOnCommitCallbacks(execute=True):
            callback(self.client, "github", payload)
        user = User.objects.get(email=NEW_EMAIL)
        self.assertEqual(self.client.session["_auth_user_id"], str(user.pk))
        self.sign_out()
        self.assertNoMessagesOnLoginPage()

    def test_the_login_page_shows_none_for_a_password_sign_in(self):
        self.password_sign_in()
        self.sign_out()
        self.assertNoMessagesOnLoginPage()

    @override_settings(ACCOUNT_EMAIL_VERIFICATION="mandatory")
    def test_the_login_page_shows_none_for_an_email_confirmation(self):
        EmailAddress.objects.filter(user=self.user).update(verified=False)
        self.password_sign_in()
        self.assertNoMessagesOnLoginPage()
        key = re.search(r"/confirm-email/([\w:\-]+)", mail.outbox[-1].body).group(1)
        with self.captureOnCommitCallbacks(execute=True):
            confirmed = self.client.post(
                "/api/v1/auth/registration/verify-email/", {"key": key}, content_type="application/json"
            )
        self.assertEqual(confirmed.status_code, 200, confirmed.content)
        self.assertNoMessagesOnLoginPage()

    @override_settings(ACCOUNT_EMAIL_VERIFICATION="mandatory")
    def test_the_login_page_shows_none_for_an_email_change(self):
        self.password_sign_in()
        mail.outbox.clear()
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.patch(
                "/api/v1/auth/me/", {"email": NEW_EMAIL, "current_password": PASSWORD},
                content_type="application/json",
            )
        self.assertEqual(response.status_code, 200, response.content)
        self.assertIn([NEW_EMAIL], [message.to for message in mail.outbox])
        self.sign_out()
        self.assertNoMessagesOnLoginPage()

    def test_the_login_page_shows_none_for_connecting_and_disconnecting_a_provider(self):
        self.password_sign_in()
        self.provider_callback(gitlab_payload(uid=int(UID), email=EMAIL), process="connect")
        account = SocialAccount.objects.get(user=self.user, provider="gitlab")
        self.sign_out()
        self.assertNoMessagesOnLoginPage()

        self.password_sign_in()
        reauthenticate(self.client, PASSWORD)
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.delete("/api/v1/auth/me/connected-accounts/gitlab/")
        self.assertEqual(response.status_code, 204, response.content)
        self.assertFalse(SocialAccount.objects.filter(pk=account.pk).exists())
        self.sign_out()
        self.assertNoMessagesOnLoginPage()

    def test_the_login_page_shows_none_for_the_accounts_page_logout(self):
        self.password_sign_in()
        self.assertEqual(self.client.post("/accounts/logout/").status_code, 302)
        self.assertNoMessagesOnLoginPage()


class EmailPageTests(MessagePageTestCase):
    def setUp(self):
        super().setUp()
        self.client.force_login(self.user)

    def add_address(self, email=NEW_EMAIL):
        return self.client.post(EMAIL_PAGE, {"email": email, "action_add": ""})

    def assertConfirmationShownOnce(self):
        messages = self.shown(self.client.get(EMAIL_PAGE))
        self.assertEqual(len(messages), 1, messages)
        self.assertIn(NEW_EMAIL, messages[0])
        self.assertEqual(self.shown(self.client.get(EMAIL_PAGE)), [])

    def test_a_message_is_shown_there(self):
        reauthenticate(self.client, PASSWORD)
        response = self.add_address()
        self.assertEqual(response.status_code, 302)
        self.assertNotIn(CookieStorage.cookie_name, response.cookies)
        self.assertConfirmationShownOnce()

    def test_a_message_is_shown_when_the_request_resumes_after_the_password(self):
        first = self.add_address()
        self.assertIn("/accounts/reauthenticate/", first["Location"])
        response = self.client.post(first["Location"], {"password": PASSWORD})
        self.assertEqual(response.status_code, 302)
        self.assertConfirmationShownOnce()

    def test_another_sign_in_starts_without_messages(self):
        other = User.objects.create_user(username="leepages", email="lee.pages@example.com", password=PASSWORD)
        reauthenticate(self.client, PASSWORD)
        self.add_address()
        # allauth's own sign-in page redirects a signed-in caller, the API switches.
        response = self.client.post(
            "/api/v1/auth/login/", {"username": "leepages", "password": PASSWORD}, content_type="application/json"
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(self.client.session["_auth_user_id"], str(other.pk))
        self.assertEqual(self.shown(self.client.get(EMAIL_PAGE)), [])

    def test_messages_end_with_the_session(self):
        reauthenticate(self.client, PASSWORD)
        self.add_address()
        self.sign_out()
        self.assertNoMessagesOnLoginPage()


class MessageStorageTests(MessagePageTestCase):
    """Messages are read from the session storage only, and a messages cookie is deleted."""

    def seed_cookie(self):
        request = RequestFactory().get("/")
        storage = CookieStorage(request)
        storage.add(constants.INFO, DEFAULT_STORAGE_TEXT)
        response = HttpResponse()
        storage.update(response)
        self.client.cookies[CookieStorage.cookie_name] = response.cookies[CookieStorage.cookie_name].value

    def seed_session(self):
        request = RequestFactory().get("/")
        request.session = self.client.session
        session = self.client.session
        session[SessionStorage.session_key] = SessionStorage(request).serialize_messages(
            [Message(constants.INFO, DEFAULT_STORAGE_TEXT)]
        )
        session.save()

    @override_settings(SESSION_COOKIE_DOMAIN="testserver", SESSION_COOKIE_SAMESITE="Strict")
    def test_a_messages_cookie_is_deleted_and_not_shown(self):
        self.seed_cookie()
        response = self.client.get(LOGIN_PAGE)
        self.assertEqual(self.shown(response), [])
        cookie = response.cookies[CookieStorage.cookie_name]
        self.assertEqual(cookie.value, "")
        self.assertEqual(cookie["max-age"], 0)
        self.assertEqual(cookie["domain"], settings.SESSION_COOKIE_DOMAIN)
        self.assertEqual(cookie["samesite"], settings.SESSION_COOKIE_SAMESITE)

    def test_default_storage_session_data_is_not_shown(self):
        self.seed_session()
        self.assertEqual(self.shown(self.client.get(LOGIN_PAGE)), [])

    def test_no_cookie_is_touched_when_the_request_carries_none(self):
        response = self.client.get(LOGIN_PAGE)
        self.assertNotIn(CookieStorage.cookie_name, response.cookies)


@override_settings(STORAGES={
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
})
class DjangoAdminMessageTests(TestCase):
    def test_an_admin_message_is_still_shown(self):
        root = User.objects.create_superuser("rootpages", "root.pages@example.com", PASSWORD)
        self.client.force_login(root)
        response = self.client.post(
            reverse("admin:auth_group_add"), {"name": "Readers"}, follow=True
        )
        self.assertEqual(len(response.context["messages"]), 1)
        self.assertContains(response, "was added successfully")


class AbsentInputTests(TestCase):
    """A request the rule cannot judge gets no message (#1075)."""

    def test_a_request_without_a_user_queues_nothing(self):
        request = RequestFactory().get(EMAIL_PAGE)
        with mock.patch("django.contrib.messages.add_message") as add:
            RegistrationAdapter(request).add_message(request, constants.INFO, message="Hello")
        add.assert_not_called()
