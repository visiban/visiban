"""The Django admin sign-in page uses the failed-attempt limit of the REST login."""
from django.contrib.auth.hashers import make_password
from django.core.cache import cache
from django.test import TestCase, override_settings

from accounts.adapter import clear_login_lockout
from accounts.admin_sign_in import UNAVAILABLE_MESSAGE
from accounts.models import User

LOGIN_URL = "/admin/login/?next=/admin/"
REST_LOGIN_URL = "/api/v1/auth/login/"
PASSWORD = "Right-horse-9"
LIMITED = "Too many failed"


# Admin pages render static asset URLs; the manifest storage needs collectstatic.
_PLAIN_STATIC = override_settings(
    STORAGES={
        "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
        "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
    }
)


def _staff(username="root", **extra):
    user = User.objects.create(
        username=username, email=f"{username}@example.com", is_staff=True, is_superuser=True,
        password=make_password(PASSWORD), **extra,
    )
    return user


@_PLAIN_STATIC
@override_settings(ACCOUNT_RATE_LIMITS={"login_failed": "100/m/ip,5/300s/key"})
class AdminLoginLimitTests(TestCase):
    def setUp(self):
        cache.clear()
        self.user = _staff()

    def _admin(self, password, username="root"):
        return self.client.post(LOGIN_URL, {"username": username, "password": password})

    def _rest(self, password):
        return self.client.post(
            REST_LOGIN_URL, {"username": "root", "password": password},
            content_type="application/json",
        )

    def _signed_in(self):
        return "_auth_user_id" in self.client.session

    def test_correct_password_within_the_limit_signs_in(self):
        for _ in range(4):
            self.assertEqual(self._admin("wrong").status_code, 200)
        self.assertEqual(self._admin(PASSWORD).status_code, 302)
        self.assertTrue(self._signed_in())

    def test_success_does_not_use_the_budget(self):
        for _ in range(7):
            self.assertEqual(self._admin(PASSWORD).status_code, 302)
            self.client.logout()

    def test_refused_after_the_limit_with_a_form_error(self):
        for _ in range(5):
            self._admin("wrong")
        response = self._admin(PASSWORD)
        self.assertContains(response, LIMITED)
        self.assertFalse(self._signed_in())

    def test_admin_failures_count_for_the_rest_login(self):
        for _ in range(5):
            self._admin("wrong")
        self.assertContains(self._rest(PASSWORD), LIMITED, status_code=400)

    def test_rest_failures_count_for_the_admin_login(self):
        for _ in range(5):
            self._rest("wrong")
        self.assertContains(self._admin(PASSWORD), LIMITED)

    def test_the_email_address_shares_the_account_budget(self):
        for _ in range(5):
            self._admin("wrong", username=self.user.email)
        self.assertContains(self._admin(PASSWORD), LIMITED)

    def test_clearing_the_lockout_from_a_shell_restores_sign_in(self):
        for _ in range(5):
            self._admin("wrong")
        clear_login_lockout(None, self.user)
        self.assertEqual(self._admin(PASSWORD).status_code, 302)

    def test_a_non_staff_account_is_still_refused(self):
        User.objects.create(username="plain", password=make_password(PASSWORD))
        self.assertEqual(self._admin(PASSWORD, username="plain").status_code, 200)
        self.assertFalse(self._signed_in())


@_PLAIN_STATIC
@override_settings(
    # Port 1 is closed, so every cache call fails at once.
    CACHES={
        "default": {
            "BACKEND": "visiban.cache_format.JSONRedisCache",
            "LOCATION": "redis://127.0.0.1:1/1",
            "OPTIONS": {"socket_connect_timeout": 0.5, "socket_timeout": 0.5},
        }
    },
    ACCOUNT_RATE_LIMITS={"login_failed": "100/m/ip,5/300s/key"},
)
class AdminLoginDuringCacheOutageTests(TestCase):
    def test_the_attempt_is_refused_with_a_form_error(self):
        _staff()
        for password in (PASSWORD, "wrong"):
            with self.subTest(password=password):
                response = self.client.post(LOGIN_URL, {"username": "root", "password": password})
                self.assertContains(response, UNAVAILABLE_MESSAGE)
                self.assertNotIn("_auth_user_id", self.client.session)
