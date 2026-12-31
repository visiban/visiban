"""A required password change needs a password different from the stored one.

Every route that finalizes a password a user chose applies the rule while
``must_change_password`` is set. A refusal writes nothing, and an ordinary
change may keep the same password.
"""
from allauth.account.adapter import get_adapter
from allauth.account.forms import default_token_generator
from allauth.account.utils import user_pk_to_url_str
from django.conf import settings
from django.contrib.messages import get_messages
from django.core.cache import cache
from django.core.exceptions import PermissionDenied
from django.test import Client, SimpleTestCase, TestCase, override_settings
from django.urls import reverse
from rest_framework.test import APIClient

from accounts.credentials import (
    FORCED_CHANGE_SAME_PASSWORD_MESSAGE as REFUSAL,
    forced_change_repeats_password,
)
from accounts.forms import VisibanChangePasswordForm, VisibanResetPasswordKeyForm, VisibanSetPasswordForm
from accounts.models import PersonalAccessToken, User

TEMPORARY = "temporary-password-1234"
OWN = "chosen-password-5678"
CHANGE = "/api/v1/auth/change-password/"
REST_CHANGE = "/api/v1/auth/password/change/"
RESET = "/api/v1/auth/password/reset/confirm/"

_NO_GATE = [m for m in settings.MIDDLEWARE if not m.endswith("PendingAccountActionMiddleware")]
_PLAIN_STATIC = {
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
}


class RuleTests(SimpleTestCase):
    def _user(self, *, required=True, password=TEMPORARY):
        user = User(username="maya", must_change_password=required)
        user.set_password(password)
        return user

    def test_the_stored_password_is_refused_and_another_one_is_not(self):
        self.assertTrue(forced_change_repeats_password(self._user(), TEMPORARY))
        self.assertFalse(forced_change_repeats_password(self._user(), OWN))

    def test_an_ordinary_change_may_repeat_it(self):
        self.assertFalse(forced_change_repeats_password(self._user(required=False), TEMPORARY))

    def test_an_account_with_no_usable_password_is_unaffected(self):
        self.assertFalse(forced_change_repeats_password(self._user(password=None), OWN))

    def test_a_missing_user_or_password_is_refused(self):
        self.assertTrue(forced_change_repeats_password(None, OWN))
        for missing in (None, ""):
            self.assertTrue(forced_change_repeats_password(self._user(), missing))

    def test_the_message_is_not_attached_to_the_current_password_field(self):
        self.assertNotIn("current password", REFUSAL.lower())


class _RouteTestCase(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.user = User.objects.create_user(
            username="maya", email="maya@example.com", password=TEMPORARY, must_change_password=True
        )
        PersonalAccessToken.generate(self.user, "cli")
        self.stored_hash = User.objects.get(pk=self.user.pk).password

    def assert_nothing_written(self):
        stored = User.objects.get(pk=self.user.pk)
        self.assertEqual(stored.password, self.stored_hash)
        self.assertTrue(stored.must_change_password)
        self.assertEqual(stored.personal_access_tokens.count(), 1)

    def assert_changed(self, password=OWN):
        stored = User.objects.get(pk=self.user.pk)
        self.assertTrue(stored.check_password(password))
        self.assertFalse(stored.must_change_password)
        self.assertEqual(stored.personal_access_tokens.count(), 0)

    def ordinary(self):
        User.objects.filter(pk=self.user.pk).update(must_change_password=False)
        self.user.refresh_from_db()

    def client_for_user(self):
        client = APIClient()
        client.force_login(self.user)
        return client


class ChangePasswordRouteTests(_RouteTestCase):
    def _post(self, new, current=TEMPORARY):
        return self.client_for_user().post(
            CHANGE, {"current_password": current, "new_password": new}, format="json"
        )

    def test_the_same_password_is_refused(self):
        response = self._post(TEMPORARY)
        self.assertEqual((response.status_code, response.json()), (400, {"detail": REFUSAL}))
        self.assert_nothing_written()

    def test_a_different_password_is_accepted(self):
        self.assertEqual(self._post(OWN).status_code, 200)
        self.assert_changed()

    def test_the_current_password_is_checked_first(self):
        response = self._post(TEMPORARY, current="not-the-password-1")
        self.assertEqual(response.json(), {"detail": "Current password is incorrect."})
        self.assert_nothing_written()

    def test_an_ordinary_change_may_keep_the_password_and_revokes_tokens(self):
        self.ordinary()
        self.assertEqual(self._post(TEMPORARY).status_code, 200)
        self.assert_changed(TEMPORARY)


class RestPasswordChangeRouteTests(_RouteTestCase):
    def _post(self, new, old=TEMPORARY):
        return self.client_for_user().post(
            REST_CHANGE, {"old_password": old, "new_password1": new, "new_password2": new}, format="json"
        )

    def test_the_same_password_is_refused(self):
        response = self._post(TEMPORARY)
        self.assertEqual((response.status_code, response.json()), (400, {"new_password2": [REFUSAL]}))
        self.assert_nothing_written()

    def test_a_different_password_is_accepted(self):
        self.assertEqual(self._post(OWN).status_code, 200)
        self.assert_changed()

    def test_the_current_password_is_checked_first(self):
        response = self._post(TEMPORARY, old="not-the-password-1")
        self.assertEqual(response.status_code, 400)
        self.assertEqual(list(response.json()), ["old_password"])
        self.assert_nothing_written()

    def test_an_ordinary_change_may_keep_the_password(self):
        self.ordinary()
        self.assertEqual(self._post(TEMPORARY).status_code, 200)
        self.assert_changed(TEMPORARY)


class ResetLinkRouteTests(_RouteTestCase):
    def setUp(self):
        super().setUp()
        self.token = default_token_generator.make_token(self.user)

    def _post(self, new):
        return APIClient().post(
            RESET,
            {
                "uid": user_pk_to_url_str(self.user), "token": self.token,
                "new_password1": new, "new_password2": new,
            },
            format="json",
        )

    def test_the_same_password_is_refused_and_the_link_still_works(self):
        response = self._post(TEMPORARY)
        self.assertEqual((response.status_code, response.json()), (400, {"new_password2": [REFUSAL]}))
        self.assert_nothing_written()
        self.assertEqual(self._post(OWN).status_code, 200)
        self.assert_changed()

    def test_an_ordinary_reset_may_keep_the_password(self):
        self.ordinary()
        self.assertEqual(self._post(TEMPORARY).status_code, 200)
        self.assert_changed(TEMPORARY)


class AllauthFormTests(_RouteTestCase):
    def _change(self, new, old=TEMPORARY):
        return VisibanChangePasswordForm(
            data={"oldpassword": old, "password1": new, "password2": new}, user=self.user
        )

    def _reset(self, new):
        return VisibanResetPasswordKeyForm(
            data={"password1": new, "password2": new},
            user=self.user, temp_key=default_token_generator.make_token(self.user),
        )

    def test_the_change_form_refuses_the_same_password(self):
        form = self._change(TEMPORARY)
        self.assertFalse(form.is_valid())
        self.assertEqual(form.errors, {"password1": [REFUSAL]})

    def test_the_change_form_checks_the_current_password_first(self):
        form = self._change(TEMPORARY, old="not-the-password-1")
        self.assertFalse(form.is_valid())
        self.assertEqual(list(form.errors), ["oldpassword"])

    def test_the_change_form_accepts_another_password(self):
        form = self._change(OWN)
        self.assertTrue(form.is_valid(), form.errors)
        form.save()
        self.assert_changed()

    def test_the_reset_form_refuses_the_same_password(self):
        form = self._reset(TEMPORARY)
        self.assertFalse(form.is_valid())
        self.assertEqual(form.errors, {"password1": [REFUSAL]})
        self.assert_nothing_written()

    def test_the_reset_form_accepts_another_password(self):
        form = self._reset(OWN)
        self.assertTrue(form.is_valid(), form.errors)
        form.save()
        self.assert_changed()

    def test_a_requirement_set_after_the_form_was_checked_is_honored(self):
        """The save judges the locked row, not the copy the form was built with."""
        self.ordinary()
        form = self._change(TEMPORARY)
        self.assertTrue(form.is_valid(), form.errors)
        User.objects.filter(pk=self.user.pk).update(must_change_password=True)
        with self.assertRaises(PermissionDenied):
            form.save()
        self.assert_nothing_written()

    def test_the_set_form_judges_the_locked_row(self):
        form = VisibanSetPasswordForm(
            data={"password1": TEMPORARY, "password2": TEMPORARY}, user=self.user
        )
        self.assertTrue(form.is_valid(), form.errors)
        with self.assertRaises(PermissionDenied):
            form.save()
        self.assert_nothing_written()

    def test_a_first_password_is_accepted(self):
        self.user.set_unusable_password()
        self.user.save(update_fields=["password"])
        get_adapter().set_password(self.user, OWN)
        self.assert_changed()


@override_settings(STORAGES=_PLAIN_STATIC, MIDDLEWARE=_NO_GATE)
class AdminOwnPasswordTests(_RouteTestCase):
    """The middleware keeps a pending account off ``/admin/``; the form applies the rule itself."""

    def setUp(self):
        super().setUp()
        User.objects.filter(pk=self.user.pk).update(is_staff=True, is_superuser=True)
        self.user.refresh_from_db()

    def _post(self, target, new):
        client = Client()
        client.force_login(self.user)
        url = reverse("admin:auth_user_password_change", args=[target.pk])
        return url, client.post(url, {"password1": new, "password2": new, "usable_password": "true"})

    def test_the_same_password_is_refused(self):
        url, response = self._post(self.user, TEMPORARY)
        self.assertRedirects(response, url, fetch_redirect_response=False)
        self.assertEqual([str(m) for m in get_messages(response.wsgi_request)], [REFUSAL])
        self.assert_nothing_written()

    def test_a_different_password_is_accepted(self):
        self.assertEqual(self._post(self.user, OWN)[1].status_code, 302)
        self.assert_changed()

    def test_the_form_answers_a_blank_or_mismatched_password(self):
        client = Client()
        client.force_login(self.user)
        url = reverse("admin:auth_user_password_change", args=[self.user.pk])
        for repeated in ("", "not-the-password-1"):
            with self.subTest(repeated=repeated):
                response = client.post(
                    url, {"password1": TEMPORARY, "password2": repeated, "usable_password": "true"}
                )
                self.assertEqual(response.status_code, 200)
                self.assertIn("password2", response.context["adminForm"].form.errors)
                self.assert_nothing_written()

    def test_an_actor_without_the_change_permission_gets_the_ordinary_403(self):
        User.objects.filter(pk=self.user.pk).update(is_superuser=False)
        for new in (TEMPORARY, OWN):
            self.assertEqual(self._post(self.user, new)[1].status_code, 403)
        self.assert_nothing_written()

    def test_another_account_still_has_to_change_it(self):
        other = User.objects.create_user(
            username="sam", password=TEMPORARY, must_change_password=True
        )
        self.assertEqual(self._post(other, TEMPORARY)[1].status_code, 302)
        other.refresh_from_db()
        self.assertTrue(other.must_change_password)
