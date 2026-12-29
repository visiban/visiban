"""Granting all-content access is superuser-only (#1830).

``can_access_all_content`` covers every board and group, so the grant takes a
superuser, judged on a fresh read of the actor under the target's row lock.
Revoking stays with any site admin.
"""
from unittest import mock

from django.contrib import admin as django_admin
from django.contrib.admin.utils import flatten_fieldsets
from django.contrib.auth.models import AnonymousUser
from django.test import RequestFactory, TestCase, override_settings
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APIClient

from accounts import admin_views
from accounts.admin import VisibanUserAdmin
from accounts.models import (
    PersonalAccessToken,
    SCOPE_ADMIN,
    SCOPE_WRITE,
    User,
)
from accounts.serializers import UserSerializer
from accounts.tests.test_admin_access_revocation import _form_data

PW = "flagpass123!"
GRANT_MESSAGE = "Only a superuser can grant all-content access."


def _site_admin(name):
    user = User.objects.create_user(username=name, password=PW)
    User.objects.filter(pk=user.pk).update(is_site_admin=True)
    return User.objects.get(pk=user.pk)


def _superuser(name):
    return User.objects.create_superuser(
        username=name, email=f"{name}@example.com", password=PW
    )


class AccessFlagTestCase(TestCase):
    def _url(self, user):
        return f"/api/v1/admin/users/{user.pk}/"

    def _patch(self, actor, target, payload):
        client = APIClient()
        client.force_authenticate(actor)
        return client.patch(self._url(target), payload, format="json")

    def assert_grant_refused(self, response, target):
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.content)
        self.assertEqual(
            response.json(),
            {"can_access_all_content": [GRANT_MESSAGE], "detail": GRANT_MESSAGE},
        )
        target.refresh_from_db()
        self.assertFalse(target.can_access_all_content)


class AllContentGrantRefusalTests(AccessFlagTestCase):
    def setUp(self):
        self.admin = _site_admin("admin_1830")
        self.other = User.objects.create_user(username="other_1830", password=PW)

    def test_site_admin_cannot_grant_themselves(self):
        self.assert_grant_refused(
            self._patch(self.admin, self.admin, {"can_access_all_content": True}), self.admin
        )

    def test_site_admin_cannot_grant_another_account(self):
        self.assert_grant_refused(
            self._patch(self.admin, self.other, {"can_access_all_content": True}), self.other
        )

    def test_refusal_applies_nothing_else_in_the_request(self):
        r = self._patch(
            self.admin, self.other, {"can_access_all_content": True, "must_change_password": True}
        )
        self.assert_grant_refused(r, self.other)
        self.assertFalse(self.other.must_change_password)

    def test_site_admin_pat_with_admin_scope_is_refused(self):
        _, raw = PersonalAccessToken.generate(
            self.admin, "t-1830", scopes=[SCOPE_ADMIN, SCOPE_WRITE]
        )
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Token {raw}")
        r = client.patch(self._url(self.other), {"can_access_all_content": True}, format="json")
        self.assert_grant_refused(r, self.other)

    def test_superuser_can_grant_another_account(self):
        root = _superuser("root_1830")
        r = self._patch(root, self.other, {"can_access_all_content": True})
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
        self.assertTrue(r.json()["can_access_all_content"])
        self.other.refresh_from_db()
        self.assertTrue(self.other.can_access_all_content)

    def test_actor_who_lost_superuser_status_is_refused(self):
        # request.user keeps the values read at sign-in: only the row is current.
        stale_actor = _superuser("stale_1830")
        User.objects.filter(pk=stale_actor.pk).update(is_superuser=False)
        self.assertTrue(stale_actor.is_superuser)
        self.assert_grant_refused(
            self._patch(stale_actor, self.other, {"can_access_all_content": True}), self.other
        )

    def test_deactivated_superuser_actor_is_refused(self):
        stale_actor = _superuser("gone_1830")
        User.objects.filter(pk=stale_actor.pk).update(is_active=False)
        self.assert_grant_refused(
            self._patch(stale_actor, self.other, {"can_access_all_content": True}), self.other
        )

    def test_grant_is_judged_on_the_locked_row(self):
        # The unlocked read saw the flag on, so this looked like a no-op; it was
        # revoked before the lock, which makes the request a grant after all.
        User.objects.filter(pk=self.other.pk).update(can_access_all_content=True)
        real_lock = admin_views.lock_user_row

        def lock_after_concurrent_revoke(pk):
            User.objects.filter(pk=pk).update(can_access_all_content=False)
            return real_lock(pk)

        with mock.patch.object(
            admin_views, "lock_user_row", side_effect=lock_after_concurrent_revoke
        ):
            r = self._patch(self.admin, self.other, {"can_access_all_content": True})
        self.assert_grant_refused(r, self.other)

    def test_site_admin_setting_a_flag_already_on_is_a_no_op(self):
        User.objects.filter(pk=self.other.pk).update(can_access_all_content=True)
        r = self._patch(self.admin, self.other, {"can_access_all_content": True})
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
        self.other.refresh_from_db()
        self.assertTrue(self.other.can_access_all_content)

    def test_site_admin_can_revoke_and_their_own_flag_too(self):
        for target in (self.other, self.admin):
            with self.subTest(target=target.username):
                User.objects.filter(pk=target.pk).update(can_access_all_content=True)
                r = self._patch(self.admin, target, {"can_access_all_content": False})
                self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
                target.refresh_from_db()
                self.assertFalse(target.can_access_all_content)


@override_settings(
    STORAGES={
        "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
        "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
    }
)
class DjangoAdminAccessFlagTests(AccessFlagTestCase):
    def setUp(self):
        self.root = _superuser("root_dj_1830")
        self.target = User.objects.create_user(
            username="target_dj_1830", email="target_dj_1830@example.com", password=PW
        )
        self.client.force_login(self.root)

    def _post(self, **overrides):
        return self.client.post(
            reverse("admin:accounts_user_change", args=[self.target.pk]),
            _form_data(self.target, **overrides),
        )

    def test_promotion_by_an_actor_who_lost_superuser_status_is_refused(self):
        # The form was built for a superuser; the status is gone by the time the
        # target row is locked, the point the save re-checks it.
        def demote_actor(form, stored):
            User.objects.filter(pk=self.root.pk).update(is_superuser=False)

        with mock.patch.object(VisibanUserAdmin, "check_row_version", side_effect=demote_actor):
            self._post(is_superuser="on")
        self.target.refresh_from_db()
        self.assertFalse(self.target.is_superuser)
        self.assertFalse(self.target.can_access_all_content)


class DjangoAdminFormFieldTests(TestCase):
    def test_user_forms_carry_neither_flag(self):
        # get_readonly_fields covers only is_staff, is_superuser, groups and
        # user_permissions, so a flag added to a fieldset would be writable by
        # any staff account with change_user, and would skip the save_model check.
        model_admin = django_admin.site._registry[User]
        request = RequestFactory().get("/")
        request.user = _superuser("root_form_1830")
        target = User.objects.create_user(username="target_form_1830", password=PW)
        for obj in (None, target):
            with self.subTest(form="add" if obj is None else "change"):
                fields = flatten_fieldsets(model_admin.get_fieldsets(request, obj))
                self.assertNotIn("can_access_all_content", fields)
                self.assertNotIn("is_site_admin", fields)


class CurrentUserApiIgnoresFlagsTests(AccessFlagTestCase):
    URLS = ("/api/v1/auth/me/", "/api/v1/auth/user/")

    def _assert_unchanged(self, user, *, expected):
        client = APIClient()
        client.force_authenticate(user)
        for url in self.URLS:
            with self.subTest(url=url, expected=expected):
                r = client.patch(
                    url,
                    {"can_access_all_content": not expected, "is_site_admin": not expected},
                    format="json",
                )
                self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
                self.assertEqual(r.json()["can_access_all_content"], expected)
                self.assertEqual(r.json()["is_site_admin"], expected)
                user.refresh_from_db()
                self.assertEqual(user.can_access_all_content, expected)
                self.assertEqual(user.is_site_admin, expected)

    def test_a_user_cannot_set_either_flag_on_their_own_account(self):
        self._assert_unchanged(
            User.objects.create_user(username="plain_me_1830", password=PW), expected=False
        )

    def test_a_holder_cannot_clear_either_flag_here(self):
        holder = User.objects.create_user(username="holder_me_1830", password=PW)
        User.objects.filter(pk=holder.pk).update(is_site_admin=True, can_access_all_content=True)
        self._assert_unchanged(User.objects.get(pk=holder.pk), expected=True)


class IsCurrentSuperuserTests(TestCase):
    """The guard's helper answers False when it has no actor to look up (#1075)."""

    def test_missing_or_anonymous_actor_is_not_a_superuser(self):
        for actor in (None, AnonymousUser(), User(username="unsaved_1830", is_superuser=True)):
            with self.subTest(actor=repr(actor)):
                self.assertFalse(admin_views.is_current_superuser(actor))

    def test_reads_the_stored_row(self):
        root = _superuser("root_row_1830")
        self.assertTrue(admin_views.is_current_superuser(root))
        User.objects.filter(pk=root.pk).update(is_superuser=False)
        self.assertTrue(root.is_superuser)
        self.assertFalse(admin_views.is_current_superuser(root))


class CurrentUserSuperuserFieldTests(AccessFlagTestCase):
    """The caller's own superuser status is on the current-user object, read-only."""

    def test_reported_for_the_caller_and_ignored_on_write(self):
        for user, expected in (
            (_superuser("root_me_1830"), True), (_site_admin("admin_me_1830"), False),
        ):
            client = APIClient()
            client.force_authenticate(user)
            with self.subTest(user=user.username):
                self.assertIs(client.get("/api/v1/auth/user/").json()["is_superuser"], expected)
                r = client.patch(
                    "/api/v1/auth/me/", {"is_superuser": not expected}, format="json"
                )
                self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
                user.refresh_from_db()
                self.assertIs(user.is_superuser, expected)

    def test_not_on_the_embedded_user_object(self):
        self.assertNotIn("is_superuser", UserSerializer.Meta.fields)
