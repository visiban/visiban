"""What ``POST /api/v1/auth/logout/`` ends for each way of authenticating."""
from django.contrib.sessions.models import Session
from django.core.cache import cache
from rest_framework.authtoken.models import Token
from rest_framework.test import APIClient, APITestCase

from accounts.models import (
    SCOPE_ADMIN,
    SCOPE_READ,
    SCOPE_WRITE,
    PersonalAccessToken,
    User,
)

LOGOUT = ("/api/v1/auth/logout/", "/api/v1/auth/logout")
LOGIN = "/api/v1/auth/login/"
ME = "/api/v1/auth/me/"
PASSWORD = "Pw-logout.long-enough"  # gitleaks:allow -- test-only fixture password, not a credential


class LogoutCredentialTests(APITestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.user = User.objects.create_user(username="logout_user", password=PASSWORD, is_site_admin=True)
        self.login_key = Token.objects.create(user=self.user).key

    def client_with(self, credential):
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Token {credential}")
        return client

    def access_token(self, scopes):
        return PersonalAccessToken.generate(self.user, "automation", scopes=scopes)[1]

    def assertSignedInEverywhere(self, browser):
        self.assertTrue(Token.objects.filter(key=self.login_key).exists())
        self.assertEqual(self.client_with(self.login_key).get(ME).status_code, 200)
        self.assertEqual(browser.get(ME).status_code, 200)

    def test_a_personal_access_token_is_refused_and_nothing_is_deleted(self):
        browser = APIClient()
        browser.force_login(self.user)
        for scopes in ([SCOPE_WRITE], [SCOPE_READ, SCOPE_WRITE], [SCOPE_READ, SCOPE_WRITE, SCOPE_ADMIN], None):
            raw = self.access_token(scopes)
            for url in LOGOUT:
                with self.subTest(scopes=scopes, url=url):
                    response = self.client_with(raw).post(url)
                    self.assertEqual(response.status_code, 403, response.content)
                    self.assertIn("access token can't sign out", response.json()["detail"])
                    self.assertSignedInEverywhere(browser)
            with self.subTest("the access token still works", scopes=scopes):
                if scopes is None or SCOPE_READ in scopes:
                    self.assertEqual(self.client_with(raw).get(ME).status_code, 200)

    def test_a_token_that_may_not_write_is_refused_too(self):
        for scopes in ([SCOPE_READ], []):
            with self.subTest(scopes=scopes):
                self.assertEqual(self.client_with(self.access_token(scopes)).post(LOGOUT[0]).status_code, 403)
                self.assertTrue(Token.objects.filter(key=self.login_key).exists())

    def test_a_session_ends_the_session_and_the_login_token(self):
        browser = APIClient()
        self.assertEqual(
            browser.post(LOGIN, {"username": "logout_user", "password": PASSWORD}, format="json").status_code, 200
        )
        self.assertEqual(Session.objects.count(), 1)
        response = browser.post(LOGOUT[0])
        self.assertEqual((response.status_code, response.json()), (200, {"detail": "Successfully logged out."}))
        self.assertEqual(Session.objects.count(), 0)
        self.assertFalse(Token.objects.filter(user=self.user).exists())
        self.assertEqual(browser.get(ME).status_code, 401)

    def test_the_login_token_deletes_itself(self):
        client = self.client_with(self.login_key)
        response = client.post(LOGOUT[0])
        self.assertEqual((response.status_code, response.json()), (200, {"detail": "Successfully logged out."}))
        self.assertFalse(Token.objects.filter(user=self.user).exists())
        self.assertEqual(client.get(ME).status_code, 401)

    def test_no_credential_ends_nothing(self):
        response = APIClient().post(LOGOUT[0])
        self.assertEqual((response.status_code, response.json()), (200, {"detail": "Successfully logged out."}))
        self.assertTrue(Token.objects.filter(key=self.login_key).exists())

    def test_get_is_not_allowed(self):
        self.assertEqual(self.client_with(self.login_key).get(LOGOUT[0]).status_code, 405)
        self.assertTrue(Token.objects.filter(key=self.login_key).exists())
