"""Tests for #211/#212: site admin API endpoints."""
from datetime import timedelta

from allauth.account.models import EmailAddress
from django.core.cache import cache
from django.test import TestCase
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from accounts.models import SiteSetting, User


def make_admin(**kwargs):
    kwargs.setdefault("username", "admin")
    kwargs.setdefault("password", "adminpass123!")
    u = User.objects.create_user(**kwargs)
    u.is_site_admin = True
    u.save(update_fields=["is_site_admin"])
    return u


def make_user(**kwargs):
    kwargs.setdefault("password", "userpass123!")
    return User.objects.create_user(**kwargs)


# ---------------------------------------------------------------------------
# IsSiteAdmin permission
# ---------------------------------------------------------------------------

class IsSiteAdminPermissionTests(TestCase):
    def setUp(self):
        self.client = APIClient()

    def test_unauthenticated_rejected(self):
        r = self.client.get("/api/v1/admin/settings/")
        self.assertEqual(r.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_regular_user_rejected(self):
        user = make_user(username="reg")
        self.client.force_authenticate(user)
        r = self.client.get("/api/v1/admin/settings/")
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

    def test_site_admin_allowed(self):
        admin = make_admin()
        self.client.force_authenticate(admin)
        r = self.client.get("/api/v1/admin/settings/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)


# ---------------------------------------------------------------------------
# AdminSettingsView
# ---------------------------------------------------------------------------

class AdminSettingsViewTests(TestCase):
    def setUp(self):
        self.admin = make_admin()
        self.client = APIClient()
        self.client.force_authenticate(self.admin)

    def test_get_returns_registration_mode(self):
        r = self.client.get("/api/v1/admin/settings/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertIn("registration_mode", r.json())
        self.assertEqual(r.json()["registration_mode"], "open")

    def test_patch_registration_mode(self):
        r = self.client.patch("/api/v1/admin/settings/", {"registration_mode": "closed"})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(r.json()["registration_mode"], "closed")
        self.assertEqual(SiteSetting.get().registration_mode, "closed")

    def test_patch_invite_only(self):
        r = self.client.patch("/api/v1/admin/settings/", {"registration_mode": "invite_only"})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(r.json()["registration_mode"], "invite_only")

    def test_patch_invalid_mode_rejected(self):
        r = self.client.patch("/api/v1/admin/settings/", {"registration_mode": "bananas"})
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_non_admin_cannot_patch(self):
        reg = make_user(username="reg2")
        self.client.force_authenticate(reg)
        r = self.client.patch("/api/v1/admin/settings/", {"registration_mode": "closed"})
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

    def test_get_returns_uploads_enabled(self):
        r = self.client.get("/api/v1/admin/settings/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertIn("uploads_enabled", r.json())
        self.assertTrue(r.json()["uploads_enabled"])

    def test_patch_uploads_enabled_false(self):
        r = self.client.patch("/api/v1/admin/settings/", {"uploads_enabled": False})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertFalse(r.json()["uploads_enabled"])
        self.assertFalse(SiteSetting.get().uploads_enabled)

    def test_patch_uploads_enabled_true(self):
        s = SiteSetting.get()
        s.uploads_enabled = False
        s.save(update_fields=["uploads_enabled"])
        r = self.client.patch("/api/v1/admin/settings/", {"uploads_enabled": True})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertTrue(r.json()["uploads_enabled"])
        self.assertTrue(SiteSetting.get().uploads_enabled)


# ---------------------------------------------------------------------------
# AdminUsersView — GET
# ---------------------------------------------------------------------------

class AdminUsersListTests(TestCase):
    def setUp(self):
        self.admin = make_admin()
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        make_user(username="alice", email="alice@example.com")
        make_user(username="bob", email="bob@example.com")

    def test_lists_all_users(self):
        r = self.client.get("/api/v1/admin/users/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        usernames = [u["username"] for u in r.json()["results"]]
        self.assertIn("alice", usernames)
        self.assertIn("bob", usernames)

    def test_response_uses_offset_count_envelope(self):
        """#806 — AdminUserPagination must return the project-wide {count, offset, page_size, results} envelope.

        Plus the additive ``counts`` (#2501) and ``activity`` (#3184) fields.
        """
        r = self.client.get("/api/v1/admin/users/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        body = r.json()
        self.assertEqual(set(body.keys()), {"count", "offset", "page_size", "results", "counts", "activity"})
        self.assertIsInstance(body["count"], int)
        self.assertEqual(body["offset"], 0)
        self.assertEqual(body["page_size"], 50)

    def test_lists_is_superuser_per_row(self):
        """``is_superuser`` is in every row so the page can leave out refused actions."""
        User.objects.filter(username="alice").update(is_superuser=True)
        r = self.client.get("/api/v1/admin/users/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        flags = {u["username"]: u["is_superuser"] for u in r.json()["results"]}
        self.assertIs(flags["alice"], True)
        self.assertIs(flags["bob"], False)
        self.assertIs(flags["admin"], False)

    def test_search_by_username(self):
        r = self.client.get("/api/v1/admin/users/?search=alice")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        results = r.json()["results"]
        self.assertEqual(len(results), 1)
        self.assertEqual(results[0]["username"], "alice")

    def test_search_by_email(self):
        r = self.client.get("/api/v1/admin/users/?search=bob@example")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        results = r.json()["results"]
        self.assertEqual(len(results), 1)
        self.assertEqual(results[0]["username"], "bob")

    def test_non_admin_rejected(self):
        reg = make_user(username="reg3")
        self.client.force_authenticate(reg)
        r = self.client.get("/api/v1/admin/users/")
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

    def test_owned_boards_included_in_response(self):
        """Each user in the list should include their owned_boards array."""
        from boards.models import Board
        alice = User.objects.get(username="alice")
        Board.objects.create(name="Alice Board", owner=alice)
        r = self.client.get("/api/v1/admin/users/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        alice_data = next(u for u in r.json()["results"] if u["username"] == "alice")
        self.assertEqual(len(alice_data["owned_boards"]), 1)
        self.assertEqual(alice_data["owned_boards"][0]["name"], "Alice Board")

    def test_owned_boards_uses_prefetch_not_per_user_query(self):
        """Query count must not scale with the number of users (no N+1).

        With N+1, adding 10 users would add 10 queries. With the prefetch fix
        the total remains constant regardless of how many users are in the page.
        """
        from django.test.utils import CaptureQueriesContext
        from django.db import connection
        from boards.models import Board
        alice = User.objects.get(username="alice")
        bob = User.objects.get(username="bob")
        Board.objects.create(name="Alice Board", owner=alice)
        Board.objects.create(name="Bob Board", owner=bob)
        # Baseline query count with 3 users (admin + alice + bob).
        with CaptureQueriesContext(connection) as small:
            r = self.client.get("/api/v1/admin/users/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        small_count = len(small.captured_queries)

        # Add 10 more users, each with a board.
        extras = [make_user(username=f"extra{i}", email=f"extra{i}@example.com") for i in range(10)]
        for u in extras:
            Board.objects.create(name=f"Board {u.username}", owner=u)

        with CaptureQueriesContext(connection) as large:
            r = self.client.get("/api/v1/admin/users/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        large_count = len(large.captured_queries)

        # With prefetch: query count is the same regardless of user count.
        # Without prefetch (N+1): large_count would be small_count + 10.
        self.assertEqual(small_count, large_count, (
            f"Query count grew from {small_count} to {large_count} when adding 10 users "
            f"— indicates a per-user N+1 query for owned_boards."
        ))


# ---------------------------------------------------------------------------
# AdminUsersView — POST (create user)
# ---------------------------------------------------------------------------

class AdminCreateUserTests(TestCase):
    def setUp(self):
        self.admin = make_admin()
        self.client = APIClient()
        self.client.force_authenticate(self.admin)

    def test_create_user_with_force_password_reset(self):
        r = self.client.post("/api/v1/admin/users/", {
            "username": "newuser",
            "email": "new@example.com",
            "password": "SecurePass123!",
            "force_password_reset": True,
        })
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)
        u = User.objects.get(username="newuser")
        self.assertTrue(u.must_change_password)

    def test_create_user_without_force_reset(self):
        r = self.client.post("/api/v1/admin/users/", {
            "username": "newuser2",
            "email": "new2@example.com",
            "password": "SecurePass123!",
            "force_password_reset": False,
        })
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)
        u = User.objects.get(username="newuser2")
        self.assertFalse(u.must_change_password)

    def test_create_user_defaults_to_force_reset(self):
        r = self.client.post("/api/v1/admin/users/", {
            "username": "newuser3",
            "email": "new3@example.com",
            "password": "SecurePass123!",
        })
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)
        u = User.objects.get(username="newuser3")
        self.assertTrue(u.must_change_password)

    def test_address_confirmed_by_another_account_rejected(self):
        EmailAddress.objects.create(user=self.admin, email="second@example.com", verified=True)
        response = self.client.post(
            "/api/v1/admin/users/",
            {"username": "newperson", "email": "Second@example.com", "password": "longenoughpassword1"},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(
            response.data,
            {"email": ["That email address is already another user's username or email."]},
        )
        self.assertFalse(User.objects.filter(username="newperson").exists())

    def test_duplicate_username_rejected(self):
        make_user(username="existing")
        r = self.client.post("/api/v1/admin/users/", {
            "username": "existing",
            "email": "other@example.com",
            "password": "SecurePass123!",
        })
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_short_password_rejected(self):
        r = self.client.post("/api/v1/admin/users/", {
            "username": "shortpass",
            "email": "short@example.com",
            "password": "abc",
        })
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_non_admin_rejected(self):
        reg = make_user(username="reg4")
        self.client.force_authenticate(reg)
        r = self.client.post("/api/v1/admin/users/", {
            "username": "shouldfail",
            "email": "fail@example.com",
            "password": "SecurePass123!",
        })
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)


# ---------------------------------------------------------------------------
# AdminUserDetailView — PATCH
# ---------------------------------------------------------------------------

class AdminPatchUserTests(TestCase):
    def setUp(self):
        self.admin = make_admin()
        self.target = make_user(username="target")
        self.client = APIClient()
        self.client.force_authenticate(self.admin)

    def test_patch_response_carries_is_superuser(self):
        r = self.client.patch(f"/api/v1/admin/users/{self.target.pk}/", {"must_change_password": True})
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
        self.assertIs(r.json()["is_superuser"], False)

        # Only a superuser may change a superuser account's flags, so the
        # actor is promoted before the target is.
        User.objects.filter(pk__in=[self.admin.pk, self.target.pk]).update(is_superuser=True)
        self.admin.refresh_from_db()
        self.client.force_authenticate(self.admin)
        r = self.client.patch(f"/api/v1/admin/users/{self.target.pk}/", {"must_change_password": False})
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
        self.assertIs(r.json()["is_superuser"], True)

    def test_is_superuser_is_read_only(self):
        """A PATCH carrying ``is_superuser`` leaves the flag unchanged either way."""
        r = self.client.patch(
            f"/api/v1/admin/users/{self.target.pk}/", {"is_superuser": True}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
        self.assertIs(r.json()["is_superuser"], False)
        self.target.refresh_from_db()
        self.assertFalse(self.target.is_superuser)

        User.objects.filter(pk=self.target.pk).update(is_superuser=True)
        r = self.client.patch(
            f"/api/v1/admin/users/{self.target.pk}/", {"is_superuser": False}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
        self.assertIs(r.json()["is_superuser"], True)
        self.target.refresh_from_db()
        self.assertTrue(self.target.is_superuser)

    def test_demoting_a_superuser_from_site_admin_is_refused(self):
        from accounts.models import InviteLink

        User.objects.filter(pk=self.target.pk).update(is_superuser=True)
        self.target.refresh_from_db()
        self.target.save()  # superuser promotion derives the site admin flags
        link, _ = InviteLink.generate(created_by=self.target)

        r = self.client.patch(f"/api/v1/admin/users/{self.target.pk}/", {"is_site_admin": False})

        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.content)
        self.assertIn("is_site_admin", r.json())
        self.assertIn("superuser", r.json()["detail"])
        self.target.refresh_from_db()
        self.assertTrue(self.target.is_site_admin)
        self.assertTrue(self.target.can_access_all_content)
        link.refresh_from_db()
        self.assertIsNone(link.revoked_at)

    def test_demotion_rechecks_superuser_on_the_locked_row(self):
        from unittest.mock import patch

        from accounts import admin_views

        User.objects.filter(pk=self.target.pk).update(is_site_admin=True)
        real_lock = admin_views.lock_user_row

        def lock_after_concurrent_grant(pk):
            # Superuser status granted between the view's read and the lock.
            User.objects.filter(pk=pk).update(is_superuser=True)
            return real_lock(pk)

        with patch.object(admin_views, "lock_user_row", side_effect=lock_after_concurrent_grant):
            r = self.client.patch(f"/api/v1/admin/users/{self.target.pk}/", {"is_site_admin": False})

        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.content)
        self.assertIn("is_site_admin", r.json())
        self.assertIn("superuser", r.json()["detail"])
        self.target.refresh_from_db()
        self.assertTrue(self.target.is_site_admin)

    def test_patch_not_touching_site_admin_on_a_superuser_is_unaffected(self):
        User.objects.filter(pk=self.target.pk).update(is_superuser=True)
        r = self.client.patch(f"/api/v1/admin/users/{self.target.pk}/", {"has_completed_tour": True})
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
        # Re-asserting site admin on a superuser is not a demotion.
        r = self.client.patch(f"/api/v1/admin/users/{self.target.pk}/", {"is_site_admin": True})
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)

    def test_clearing_all_content_access_on_a_superuser_is_refused(self):
        User.objects.filter(pk=self.target.pk).update(is_superuser=True)
        self.target.refresh_from_db()
        self.target.save()  # superuser promotion derives the flags

        r = self.client.patch(
            f"/api/v1/admin/users/{self.target.pk}/", {"can_access_all_content": False}
        )

        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.content)
        self.assertIn("can_access_all_content", r.json())
        self.assertIn("superuser", r.json()["detail"])
        self.target.refresh_from_db()
        self.assertTrue(self.target.is_site_admin)
        self.assertTrue(self.target.can_access_all_content)

    def _actors_1614(self):
        from accounts.models import SCOPE_ADMIN, SCOPE_WRITE, PersonalAccessToken

        superuser = User.objects.create_superuser(
            username="actor_su_1614", email="actor_su_1614@example.com", password="pw123456!x"
        )
        site_admin = make_admin(username="actor_sa_1614")
        pat_owner = make_admin(username="actor_pat_1614")
        _, raw = PersonalAccessToken.generate(
            pat_owner, "t-1614", scopes=[SCOPE_ADMIN, SCOPE_WRITE]
        )
        return [
            ("superuser", superuser, None),
            ("site_admin", site_admin, None),
            ("pat", None, raw),
        ]

    def test_all_content_rule_holds_for_every_actor_type(self):
        for label, user, raw in self._actors_1614():
            with self.subTest(actor=label):
                su_target = make_user(username=f"su_target_{label}_1614")
                User.objects.filter(pk=su_target.pk).update(is_superuser=True)
                su_target.refresh_from_db()
                su_target.save()
                plain = make_user(username=f"plain_target_{label}_1614")
                User.objects.filter(pk=plain.pk).update(can_access_all_content=True)
                client = APIClient()
                if raw:
                    client.credentials(HTTP_AUTHORIZATION=f"Token {raw}")
                else:
                    client.force_authenticate(user)
                r = client.patch(
                    f"/api/v1/admin/users/{su_target.pk}/", {"can_access_all_content": False}
                )
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.content)
                su_target.refresh_from_db()
                self.assertTrue(su_target.can_access_all_content)
                r = client.patch(
                    f"/api/v1/admin/users/{plain.pk}/", {"can_access_all_content": False}
                )
                self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
                plain.refresh_from_db()
                self.assertFalse(plain.can_access_all_content)

    def test_pat_without_admin_scope_cannot_patch_users(self):
        from accounts.models import SCOPE_READ, SCOPE_WRITE, PersonalAccessToken

        owner = make_admin(username="noscope_1614")
        _, raw = PersonalAccessToken.generate(owner, "t-ns-1614", scopes=[SCOPE_READ, SCOPE_WRITE])
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Token {raw}")
        r = client.patch(f"/api/v1/admin/users/{self.target.pk}/", {"has_completed_tour": True})
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN, r.content)

    def test_all_content_clear_rechecks_superuser_on_the_locked_row(self):
        from unittest.mock import patch

        from accounts import admin_views

        User.objects.filter(pk=self.target.pk).update(can_access_all_content=True)
        real_lock = admin_views.lock_user_row

        def lock_after_concurrent_grant(pk):
            User.objects.filter(pk=pk).update(is_superuser=True)
            return real_lock(pk)

        with patch.object(admin_views, "lock_user_row", side_effect=lock_after_concurrent_grant):
            r = self.client.patch(
                f"/api/v1/admin/users/{self.target.pk}/", {"can_access_all_content": False}
            )

        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.content)
        self.assertIn("can_access_all_content", r.json())
        self.assertIn("superuser", r.json()["detail"])
        self.target.refresh_from_db()
        self.assertTrue(self.target.can_access_all_content)

    def test_superuser_actor_may_grant_all_content_on_superuser(self):
        User.objects.filter(pk=self.target.pk).update(is_superuser=True)
        api = APIClient()
        api.force_authenticate(User.objects.create_superuser(
            username="root_1614", email="root1614@example.com", password="rootpass123!"
        ))
        r = api.patch(
            f"/api/v1/admin/users/{self.target.pk}/", {"can_access_all_content": True},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)

    def test_non_superuser_clear_of_all_content_still_works(self):
        other = make_user(username="plain_1614")
        User.objects.filter(pk=other.pk).update(can_access_all_content=True)
        r = self.client.patch(
            f"/api/v1/admin/users/{other.pk}/", {"can_access_all_content": False}
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
        other.refresh_from_db()
        self.assertFalse(other.can_access_all_content)

    def test_demoting_a_non_superuser_site_admin_succeeds(self):
        User.objects.filter(pk=self.target.pk).update(is_site_admin=True)
        r = self.client.patch(f"/api/v1/admin/users/{self.target.pk}/", {"is_site_admin": False})
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
        self.target.refresh_from_db()
        self.assertFalse(self.target.is_site_admin)

    def test_deactivate_user(self):
        r = self.client.patch(f"/api/v1/admin/users/{self.target.pk}/", {"is_active": False})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.target.refresh_from_db()
        self.assertFalse(self.target.is_active)

    def test_reactivate_user(self):
        self.target.is_active = False
        self.target.save(update_fields=["is_active"])
        r = self.client.patch(f"/api/v1/admin/users/{self.target.pk}/", {"is_active": True})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.target.refresh_from_db()
        self.assertTrue(self.target.is_active)

    def test_deactivating_self_rejected(self):
        r = self.client.patch(f"/api/v1/admin/users/{self.admin.pk}/", {"is_active": False})
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("cannot deactivate", r.json()["detail"].lower())

    def test_promote_to_site_admin(self):
        r = self.client.patch(f"/api/v1/admin/users/{self.target.pk}/", {"is_site_admin": True})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.target.refresh_from_db()
        self.assertTrue(self.target.is_site_admin)

    def test_demote_last_site_admin_rejected(self):
        # Only one admin in the system; trying to demote them is rejected.
        r = self.client.patch(f"/api/v1/admin/users/{self.admin.pk}/", {"is_site_admin": False})
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_demote_when_another_admin_exists(self):
        # A second admin exists, so demoting this one is allowed.
        other_admin = make_user(username="otheradmin2")
        other_admin.is_site_admin = True
        other_admin.save(update_fields=["is_site_admin"])
        # Demote the target (not self) — target was promoted in a previous test
        # but this is isolated — target has is_site_admin=False by default.
        # Instead, demote the other_admin.
        r = self.client.patch(f"/api/v1/admin/users/{other_admin.pk}/", {"is_site_admin": False})
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_force_password_reset(self):
        r = self.client.patch(f"/api/v1/admin/users/{self.target.pk}/", {"must_change_password": True})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.target.refresh_from_db()
        self.assertTrue(self.target.must_change_password)

    def test_admin_reset_tour_flag(self):
        """Admin can reset a user's onboarding tour flag."""
        self.target.has_completed_tour = True
        self.target.save(update_fields=["has_completed_tour"])
        r = self.client.patch(f"/api/v1/admin/users/{self.target.pk}/", {"has_completed_tour": False})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.target.refresh_from_db()
        self.assertFalse(self.target.has_completed_tour)

    def test_non_admin_rejected(self):
        reg = make_user(username="reg5")
        self.client.force_authenticate(reg)
        r = self.client.patch(f"/api/v1/admin/users/{self.target.pk}/", {"is_active": False})
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

    def test_user_not_found_returns_404(self):
        r = self.client.patch("/api/v1/admin/users/99999/", {"is_active": False})
        self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)


# ---------------------------------------------------------------------------
# SiteSetting singleton enforcement
# ---------------------------------------------------------------------------

class SiteSettingSingletonTests(TestCase):
    def test_get_creates_singleton(self):
        self.assertEqual(SiteSetting.objects.count(), 0)
        s = SiteSetting.get()
        self.assertEqual(SiteSetting.objects.count(), 1)
        self.assertEqual(s.registration_mode, "open")

    def test_save_enforces_singleton(self):
        SiteSetting.get()
        duplicate = SiteSetting(registration_mode="closed")
        duplicate.save()
        self.assertEqual(SiteSetting.objects.count(), 1)
        self.assertEqual(SiteSetting.objects.get(pk=1).registration_mode, "closed")


# ---------------------------------------------------------------------------
# Adapter: registration_mode enforcement
# ---------------------------------------------------------------------------

class RegistrationAdapterModeTests(TestCase):
    def setUp(self):
        from django.test import RequestFactory
        from accounts.adapter import RegistrationAdapter, invalidate_registration_mode_cache
        # Clear any cache left by a prior test so mode defaults to 'open'.
        invalidate_registration_mode_cache()
        self.adapter = RegistrationAdapter()
        self.request = RequestFactory().get("/")

    def test_open_allows_signup(self):
        self.assertTrue(self.adapter.is_open_for_signup(self.request))

    def test_closed_blocks_signup(self):
        s = SiteSetting.get()
        s.registration_mode = "closed"
        s.save()
        self.assertFalse(self.adapter.is_open_for_signup(self.request))

    def test_invite_only_blocks_oauth_signup(self):
        # invite_only blocks the allauth/OAuth flow; token validation happens
        # at the REST endpoint level (not tested here).
        s = SiteSetting.get()
        s.registration_mode = "invite_only"
        s.save()
        self.assertFalse(self.adapter.is_open_for_signup(self.request))

    def test_reopened_after_closed(self):
        s = SiteSetting.get()
        s.registration_mode = "closed"
        s.save()
        self.assertFalse(self.adapter.is_open_for_signup(self.request))
        s.registration_mode = "open"
        s.save()
        self.assertTrue(self.adapter.is_open_for_signup(self.request))


# ---------------------------------------------------------------------------
# First-user bootstrap: superuser → is_site_admin
# ---------------------------------------------------------------------------

class SuperuserSiteAdminBootstrapTests(TestCase):
    def test_creating_superuser_sets_is_site_admin(self):
        u = User.objects.create_superuser(username="su", password="superpass123!")
        u.refresh_from_db()
        self.assertTrue(u.is_site_admin)

    def test_regular_user_does_not_get_site_admin(self):
        u = User.objects.create_user(username="normal", password="normalpass123!")
        u.refresh_from_db()
        self.assertFalse(u.is_site_admin)


# ---------------------------------------------------------------------------
# AdminUserDeactivateView — POST /api/admin/users/{pk}/deactivate/
# ---------------------------------------------------------------------------

class AdminUserDeactivateViewTests(TestCase):
    def setUp(self):
        from boards.models import Board, BoardMembership
        self.Board = Board
        self.BoardMembership = BoardMembership

        self.admin = make_admin()
        self.client = APIClient()
        self.client.force_authenticate(self.admin)

    def _make_user(self, username, **kwargs):
        return make_user(username=username, **kwargs)

    def _make_board(self, owner, name="Test Board"):
        return self.Board.objects.create(name=name, owner=owner)

    def _deactivate(self, pk, payload=None):
        return self.client.post(f"/api/v1/admin/users/{pk}/deactivate/", payload or {}, format="json")

    # --- happy path: no boards ---

    def test_deactivate_user_with_no_boards_succeeds(self):
        target = self._make_user("noboards")
        r = self._deactivate(target.pk)
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        target.refresh_from_db()
        self.assertFalse(target.is_active)

    def test_response_reflects_is_active_false(self):
        target = self._make_user("noboards2")
        r = self._deactivate(target.pk)
        self.assertFalse(r.json()["is_active"])

    # --- 409 when user owns boards and no transfers provided ---

    def test_deactivate_board_owner_without_transfers_returns_409(self):
        owner = self._make_user("boardowner")
        self._make_board(owner)
        r = self._deactivate(owner.pk)
        self.assertEqual(r.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(r.json()["code"], "owned_boards")

    def test_409_response_lists_owned_boards(self):
        owner = self._make_user("boardowner2")
        self._make_board(owner, name="Alpha")
        r = self._deactivate(owner.pk)
        board_names = [b["name"] for b in r.json()["owned_boards"]]
        self.assertIn("Alpha", board_names)

    def test_user_not_deactivated_after_409(self):
        owner = self._make_user("boardowner3")
        self._make_board(owner)
        res = self._deactivate(owner.pk)
        self.assertEqual(res.status_code, 409)
        owner.refresh_from_db()
        self.assertTrue(owner.is_active)

    # --- happy path: boards with valid transfers ---

    def test_deactivate_with_valid_transfer_succeeds(self):
        owner = self._make_user("xferowner")
        member = self._make_user("xfermember")
        board = self._make_board(owner)
        self.BoardMembership.objects.create(board=board, user=member, role="member")

        r = self._deactivate(owner.pk, {"transfers": [{"board_id": board.pk, "transfer_to": member.pk}]})
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_malformed_transfer_item_errors_keyed_by_index(self):
        """DRF 3.18 reports many=True item errors as {index: errors}, not a list (#1846).

        Pins the public 400 shape of the deactivate endpoint so a future DRF change
        (or flipping LIST_SERIALIZER_ERRORS_AS_DICT) is caught here.
        """
        owner = self._make_user("xferowner_shape")
        member = self._make_user("xfermember_shape")
        board = self._make_board(owner)
        self.BoardMembership.objects.create(board=board, user=member, role="member")

        r = self._deactivate(
            owner.pk,
            {"transfers": [
                {"board_id": board.pk, "transfer_to": member.pk},
                {"board_id": "not-an-int"},
            ]},
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        errors = r.data["transfers"]
        self.assertIsInstance(errors, dict)
        self.assertEqual(set(errors), {1})
        self.assertIn("board_id", errors[1])
        self.assertIn("transfer_to", errors[1])

    def test_board_ownership_transferred_after_deactivation(self):
        owner = self._make_user("xferowner2")
        member = self._make_user("xfermember2")
        board = self._make_board(owner)
        self.BoardMembership.objects.create(board=board, user=member, role="member")

        self._deactivate(owner.pk, {"transfers": [{"board_id": board.pk, "transfer_to": member.pk}]})
        board.refresh_from_db()
        self.assertEqual(board.owner_id, member.pk)

    def test_deactivated_user_marked_inactive_after_transfer(self):
        owner = self._make_user("xferowner3")
        member = self._make_user("xfermember3")
        board = self._make_board(owner)
        self.BoardMembership.objects.create(board=board, user=member, role="member")

        self._deactivate(owner.pk, {"transfers": [{"board_id": board.pk, "transfer_to": member.pk}]})
        owner.refresh_from_db()
        self.assertFalse(owner.is_active)

    # --- transfer target is not a board member ---

    def test_transfer_to_non_member_returns_400(self):
        owner = self._make_user("nonmemberowner")
        outsider = self._make_user("outsider")
        board = self._make_board(owner)
        # outsider has no BoardMembership for this board

        r = self._deactivate(owner.pk, {"transfers": [{"board_id": board.pk, "transfer_to": outsider.pk}]})
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_transfer_to_non_member_does_not_deactivate_user(self):
        owner = self._make_user("nonmemberowner2")
        outsider = self._make_user("outsider2")
        board = self._make_board(owner)
        res = self._deactivate(owner.pk, {"transfers": [{"board_id": board.pk, "transfer_to": outsider.pk}]})
        self.assertEqual(res.status_code, 400)
        owner.refresh_from_db()
        self.assertTrue(owner.is_active)

    # --- transfer target is inactive ---

    def test_transfer_to_inactive_user_returns_400(self):
        owner = self._make_user("inactiveowner")
        inactive = self._make_user("inactivetarget")
        inactive.is_active = False
        inactive.save(update_fields=["is_active"])
        board = self._make_board(owner)
        self.BoardMembership.objects.create(board=board, user=inactive, role="member")

        r = self._deactivate(owner.pk, {"transfers": [{"board_id": board.pk, "transfer_to": inactive.pk}]})
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    # --- incomplete transfers (not all owned boards covered) ---

    def test_missing_transfer_for_one_board_returns_400(self):
        owner = self._make_user("twoboardowner")
        member = self._make_user("twoboardmember")
        board1 = self._make_board(owner, name="Board One")
        board2 = self._make_board(owner, name="Board Two")
        self.BoardMembership.objects.create(board=board1, user=member, role="member")
        self.BoardMembership.objects.create(board=board2, user=member, role="member")

        # Only provide a transfer for board1, not board2.
        r = self._deactivate(owner.pk, {"transfers": [{"board_id": board1.pk, "transfer_to": member.pk}]})
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    # --- invite links revoked on deactivation ---

    def test_pending_invite_links_revoked_on_deactivation(self):
        from accounts.models import InviteLink
        target = self._make_user("inviteuser")
        link, _ = InviteLink.generate(created_by=target)
        self.assertIsNone(link.revoked_at)

        self._deactivate(target.pk)

        link.refresh_from_db()
        self.assertIsNotNone(link.revoked_at)

    def test_already_used_invite_link_not_touched_on_deactivation(self):
        from accounts.models import InviteLink
        target = self._make_user("inviteuser2")
        link, _ = InviteLink.generate(created_by=target)
        link.used_at = timezone.now()
        link.save(update_fields=["used_at"])

        res = self._deactivate(target.pk)
        self.assertEqual(res.status_code, 200)

        # used_at links are not pending — revoked_at should stay null.
        link.refresh_from_db()
        self.assertIsNone(link.revoked_at)

    def test_already_revoked_invite_link_not_re_stamped(self):
        from accounts.models import InviteLink
        target = self._make_user("inviteuser3")
        original_revoked = timezone.now() - timedelta(hours=1)
        link, _ = InviteLink.generate(created_by=target)
        link.revoked_at = original_revoked
        link.save(update_fields=["revoked_at"])

        res = self._deactivate(target.pk)
        self.assertEqual(res.status_code, 200)

        link.refresh_from_db()
        # The timestamp should not be updated — the bulk update only touches
        # links where revoked_at__isnull=True, so this link is not re-stamped.
        self.assertAlmostEqual(
            link.revoked_at.timestamp(),
            original_revoked.timestamp(),
            delta=1,
        )

    # --- self-deactivation guard ---

    def test_cannot_deactivate_self(self):
        r = self._deactivate(self.admin.pk)
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("cannot deactivate", r.json()["detail"].lower())

    def test_self_remains_active_after_rejected_attempt(self):
        res = self._deactivate(self.admin.pk)
        self.assertEqual(res.status_code, 400)
        self.admin.refresh_from_db()
        self.assertTrue(self.admin.is_active)

    # --- already-inactive user ---

    def test_cannot_deactivate_already_inactive_user(self):
        target = self._make_user("alreadyinactive")
        target.is_active = False
        target.save(update_fields=["is_active"])
        r = self._deactivate(target.pk)
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("already inactive", r.json()["detail"].lower())

    # --- 404 ---

    def test_nonexistent_user_returns_404(self):
        r = self._deactivate(99999)
        self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)

    # --- permission ---

    def test_non_admin_rejected(self):
        target = self._make_user("noadmindeact")
        regular = self._make_user("regulardeact")
        self.client.force_authenticate(regular)
        r = self._deactivate(target.pk)
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)


# ---------------------------------------------------------------------------
# AdminUserDetailView.patch — 409 guard for board-owning users
# ---------------------------------------------------------------------------

class AdminPatchUserBoardOwner409Tests(TestCase):
    def setUp(self):
        from boards.models import Board
        self.Board = Board

        self.admin = make_admin(username="patch409admin")
        self.client = APIClient()
        self.client.force_authenticate(self.admin)

    def test_patch_is_active_false_on_board_owner_returns_409(self):
        owner = make_user(username="patchboardowner")
        self.Board.objects.create(name="Owned Board", owner=owner)

        r = self.client.patch(f"/api/v1/admin/users/{owner.pk}/", {"is_active": False})
        self.assertEqual(r.status_code, status.HTTP_409_CONFLICT)

    def test_409_response_contains_code_and_owned_boards(self):
        owner = make_user(username="patchboardowner2")
        self.Board.objects.create(name="My Board", owner=owner)

        r = self.client.patch(f"/api/v1/admin/users/{owner.pk}/", {"is_active": False})
        data = r.json()
        self.assertEqual(data["code"], "owned_boards")
        self.assertTrue(len(data["owned_boards"]) > 0)
        self.assertIn("My Board", [b["name"] for b in data["owned_boards"]])

    def test_409_does_not_deactivate_user(self):
        owner = make_user(username="patchboardowner3")
        self.Board.objects.create(name="Safe Board", owner=owner)

        res = self.client.patch(f"/api/v1/admin/users/{owner.pk}/", {"is_active": False})
        self.assertEqual(res.status_code, 409)
        owner.refresh_from_db()
        self.assertTrue(owner.is_active)

    def test_patch_is_active_false_on_user_without_boards_succeeds(self):
        # Confirm the 409 only triggers when boards are owned.
        target = make_user(username="patchnoboards")
        r = self.client.patch(f"/api/v1/admin/users/{target.pk}/", {"is_active": False})
        self.assertEqual(r.status_code, status.HTTP_200_OK)


# ---------------------------------------------------------------------------
# MustNotHavePendingPasswordChange enforced on all admin endpoints
# ---------------------------------------------------------------------------

class AdminMustChangePwdBlocksTests(TestCase):
    """An admin with must_change_password=True must be blocked from all admin endpoints.

    _ADMIN_PERMISSIONS includes MustNotHavePendingPasswordChange explicitly
    because class-level permission_classes replaces the global DEFAULT list.
    This test verifies that the constant actually enforces the block.
    """

    def setUp(self):
        self.admin = make_admin(username="pwdblock_admin")
        self.admin.must_change_password = True
        self.admin.save(update_fields=["must_change_password"])
        self.client = APIClient()
        self.client.force_authenticate(self.admin)

    def test_get_settings_blocked(self):
        r = self.client.get("/api/v1/admin/settings/")
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

    def test_get_users_blocked(self):
        r = self.client.get("/api/v1/admin/users/")
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

    def test_get_invite_links_blocked(self):
        r = self.client.get("/api/v1/admin/invite-links/")
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

    def test_post_invite_links_blocked(self):
        r = self.client.post("/api/v1/admin/invite-links/", {})
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

    def test_deactivate_user_blocked(self):
        target = make_user(username="pwdblock_target")
        r = self.client.post(f"/api/v1/admin/users/{target.pk}/deactivate/", {})
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

    def test_get_action_log_blocked(self):
        r = self.client.get("/api/v1/admin/action-log/")
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

    def test_get_email_settings_blocked(self):
        r = self.client.get("/api/v1/admin/email-settings/")
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

    def test_patch_email_settings_blocked(self):
        # The actor must be a superuser: a plain site admin is refused by the
        # superuser rule before the pending-change gates run, which would let
        # this test pass with those gates removed.
        self.admin.is_superuser = True
        self.admin.save(update_fields=["is_superuser"])
        r = self.client.patch("/api/v1/admin/email-settings/", {})
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

    def test_send_test_email_blocked(self):
        r = self.client.post("/api/v1/admin/email-settings/test/", {})
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)


class AdminMustChangeUsernameBlocksTests(TestCase):
    """The must_change_username counterpart of the class above.

    _ADMIN_PERMISSIONS gained MustNotHavePendingUsernameChange in #1110, after
    an audit found a site admin with must_change_username=True could reach every
    /api/v1/admin/* route. Until now nothing asserted the *behaviour* — the only
    coverage was a list-membership check, which would still pass if the
    permission class itself stopped blocking. Added with #1126 alongside the new
    action-log route, since that route is gated by the same shared list.
    """

    def setUp(self):
        self.admin = make_admin(username="unameblock_admin")
        self.admin.must_change_username = True
        self.admin.save(update_fields=["must_change_username"])
        self.client = APIClient()
        self.client.force_authenticate(self.admin)

    def test_get_action_log_blocked(self):
        r = self.client.get("/api/v1/admin/action-log/")
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

    def test_get_email_settings_blocked(self):
        r = self.client.get("/api/v1/admin/email-settings/")
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

    def test_patch_email_settings_blocked(self):
        # The actor must be a superuser: a plain site admin is refused by the
        # superuser rule before the pending-change gates run, which would let
        # this test pass with those gates removed.
        self.admin.is_superuser = True
        self.admin.save(update_fields=["is_superuser"])
        r = self.client.patch("/api/v1/admin/email-settings/", {})
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

    def test_send_test_email_blocked(self):
        r = self.client.post("/api/v1/admin/email-settings/test/", {})
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

    def test_get_settings_blocked(self):
        r = self.client.get("/api/v1/admin/settings/")
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

    def test_patch_settings_blocked(self):
        r = self.client.patch(
            "/api/v1/admin/settings/", {"maintenance_mode": True}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

    def test_get_users_blocked(self):
        r = self.client.get("/api/v1/admin/users/")
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

    def test_get_invite_links_blocked(self):
        r = self.client.get("/api/v1/admin/invite-links/")
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)


# ---------------------------------------------------------------------------
# AdminCreateUserSerializer — password validator integration (Fix 3)
# ---------------------------------------------------------------------------

class AdminCreateUserPasswordValidatorTests(TestCase):
    """AdminCreateUserSerializer.validate_password() must run AUTH_PASSWORD_VALIDATORS.

    The serializer min_length=12 is a pre-check; these tests confirm that the
    validate_password() call added to admin_views.py correctly delegates to
    Django's CommonPasswordValidator and NumericPasswordValidator for passwords
    that are long enough to pass the length check.
    """

    def setUp(self):
        self.admin = make_admin(username="createpw_admin")
        self.client = APIClient()
        self.client.force_authenticate(self.admin)

    def _create(self, password, username="newcreateuser", email="newcreate@example.com"):
        return self.client.post("/api/v1/admin/users/", {
            "username": username,
            "email": email,
            "password": password,
        })

    # ------------------------------------------------------------------
    # CommonPasswordValidator
    # ------------------------------------------------------------------

    def test_common_password_rejected(self):
        # "123456789012" is >= 12 chars so it passes the length check, but
        # CommonPasswordValidator must reject it.
        r = self._create("123456789012")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_common_password_user_not_created(self):
        res = self._create("123456789012")
        self.assertEqual(res.status_code, 400)
        self.assertFalse(User.objects.filter(username="newcreateuser").exists())

    # ------------------------------------------------------------------
    # NumericPasswordValidator
    # ------------------------------------------------------------------

    def test_all_numeric_password_rejected(self):
        # A random-looking digit-only string that is not on the common list
        # but still fails NumericPasswordValidator.
        r = self._create("934857263849", username="numericpwuser", email="numericpw@example.com")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    # ------------------------------------------------------------------
    # Strong password: must succeed end-to-end
    # ------------------------------------------------------------------

    def test_strong_password_creates_user(self):
        r = self._create(
            "Tr0ub4dor&3xtra!",
            username="strongpwuser",
            email="strongpw@example.com",
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)
        self.assertTrue(User.objects.filter(username="strongpwuser").exists())


# ---------------------------------------------------------------------------
# AdminUserDeactivateView — PATs deleted on deactivation (Fix 4)
# ---------------------------------------------------------------------------

class AdminDeactivatePATRevocationTests(TestCase):
    """Deactivating a user via POST /api/admin/users/{pk}/deactivate/ must delete
    all their personal access tokens.

    Covers the target.personal_access_tokens.all().delete() line added to
    AdminUserDeactivateView in admin_views.py.
    """

    def setUp(self):
        from accounts.models import PersonalAccessToken
        self.PersonalAccessToken = PersonalAccessToken

        self.admin = make_admin(username="deactpat_admin")
        self.client = APIClient()
        self.client.force_authenticate(self.admin)

    def _deactivate(self, pk, payload=None):
        return self.client.post(
            f"/api/v1/admin/users/{pk}/deactivate/", payload or {}, format="json"
        )

    def test_deactivating_user_deletes_all_their_pats(self):
        target = make_user(username="patowner")
        self.PersonalAccessToken.generate(target, "ci-token-1")
        self.PersonalAccessToken.generate(target, "ci-token-2")
        self.assertEqual(target.personal_access_tokens.count(), 2)

        r = self._deactivate(target.pk)
        self.assertEqual(r.status_code, status.HTTP_200_OK)

        self.assertEqual(
            self.PersonalAccessToken.objects.filter(user=target).count(),
            0,
            "All PATs belonging to the deactivated user must be deleted.",
        )

    def test_deactivated_user_pat_cannot_authenticate(self):
        """A PAT issued before deactivation must not work after the user is deactivated."""
        from rest_framework.test import APIClient as FreshClient
        target = make_user(username="patownerauth")
        _, raw = self.PersonalAccessToken.generate(target, "ci")

        self._deactivate(target.pk)

        unauthenticated = FreshClient()
        r = unauthenticated.get("/api/v1/auth/me/", HTTP_AUTHORIZATION=f"Token {raw}")
        # Token record is gone — PATAuthentication raises "Invalid or revoked token."
        self.assertEqual(r.status_code, 401)

    def _assert_auth_token_gone_after_cycle(self, deactivate):
        """Token revoked on deactivation and not restored by reactivation."""
        from rest_framework.authtoken.models import Token
        from rest_framework.test import APIClient as FreshClient

        target = make_user(username="tokowner_" + deactivate.__name__)
        token = Token.objects.create(user=target)

        deactivate(target.pk)
        self.assertFalse(Token.objects.filter(user=target).exists())

        r = self.client.patch(f"/api/v1/admin/users/{target.pk}/", {"is_active": True})
        self.assertEqual(r.status_code, status.HTTP_200_OK)

        fresh = FreshClient()
        r = fresh.get("/api/v1/auth/me/", HTTP_AUTHORIZATION=f"Token {token.key}")
        self.assertEqual(r.status_code, 401)

    def test_deactivate_endpoint_revokes_auth_token(self):
        def via_post(pk):
            r = self._deactivate(pk)
            self.assertEqual(r.status_code, status.HTTP_200_OK)

        self._assert_auth_token_gone_after_cycle(via_post)

    def test_patch_is_active_false_revokes_auth_token(self):
        def via_patch(pk):
            r = self.client.patch(f"/api/v1/admin/users/{pk}/", {"is_active": False})
            self.assertEqual(r.status_code, status.HTTP_200_OK)

        self._assert_auth_token_gone_after_cycle(via_patch)

    def test_deactivation_with_no_pats_still_succeeds(self):
        """Deactivating a user who has no PATs must not raise an error."""
        target = make_user(username="nopats")
        self.assertEqual(target.personal_access_tokens.count(), 0)
        r = self._deactivate(target.pk)
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_other_users_pats_are_not_deleted(self):
        """Only the deactivated user's PATs are removed; other users' tokens stay intact."""
        target = make_user(username="patdeact_target")
        bystander = make_user(username="patdeact_bystander")
        self.PersonalAccessToken.generate(bystander, "safe-token")

        res = self._deactivate(target.pk)
        self.assertEqual(res.status_code, 200)

        self.assertEqual(
            self.PersonalAccessToken.objects.filter(user=bystander).count(),
            1,
            "PATs belonging to other users must not be deleted.",
        )


# ---------------------------------------------------------------------------
# AdminUserClearLockoutView (#1203)
# ---------------------------------------------------------------------------

class AdminUserClearLockoutViewTests(TestCase):
    """POST /api/v1/admin/users/{pk}/clear-lockout/

    Gives a site admin an early-recovery lever for a locked-out account (5
    failed logins / 5 min, #1199) that doesn't depend on the user completing a
    password reset (see ``accounts.tests.test_password_reset
    .LoginLockoutEarlyRecoveryTests`` for that path).
    """

    PASSWORD = "correct-horse-battery-staple-1"  # gitleaks:allow -- test-only fixture password, not a credential

    def setUp(self):
        self.admin = make_admin()
        self.target = make_user(
            username="lockout_admin_target", email="lockoutadmin@example.com", password=self.PASSWORD
        )
        self.client = APIClient()
        # Same isolation reasoning as LoginPerAccountLockoutTests: allauth's
        # ratelimit bucket lives in Django's default cache, not per-TestCase state.
        cache.clear()
        self.addCleanup(cache.clear)

    def _post_login(self, username, password, ip):
        anon = APIClient()
        return anon.post(
            "/api/v1/auth/login/",
            {"username": username, "password": password},
            format="json",
            HTTP_X_FORWARDED_FOR=ip,
            REMOTE_ADDR=ip,
        )

    def _lock_out_target(self):
        for i in range(5):
            r = self._post_login(self.target.username, "wrong-password", f"192.0.2.{i + 1}")
            self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.content)
        locked = self._post_login(self.target.username, self.PASSWORD, "192.0.2.99")
        self.assertEqual(locked.status_code, status.HTTP_400_BAD_REQUEST, locked.content)

    def test_admin_can_clear_lockout(self):
        self._lock_out_target()

        self.client.force_authenticate(self.admin)
        r = self.client.post(f"/api/v1/admin/users/{self.target.pk}/clear-lockout/")
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
        self.assertEqual(r.json()["id"], self.target.pk)

        # The previously locked-out user can now log in immediately with
        # their (unchanged) correct password.
        r2 = self._post_login(self.target.username, self.PASSWORD, "192.0.2.201")
        self.assertEqual(r2.status_code, status.HTTP_200_OK, r2.content)

    def test_non_admin_gets_403(self):
        self._lock_out_target()
        reg = make_user(username="lockout_not_admin")
        self.client.force_authenticate(reg)

        r = self.client.post(f"/api/v1/admin/users/{self.target.pk}/clear-lockout/")
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

        # The lockout must be untouched by the rejected attempt.
        still_locked = self._post_login(self.target.username, self.PASSWORD, "192.0.2.202")
        self.assertEqual(still_locked.status_code, status.HTTP_400_BAD_REQUEST, still_locked.content)

    def test_unauthenticated_gets_401(self):
        r = self.client.post(f"/api/v1/admin/users/{self.target.pk}/clear-lockout/")
        self.assertEqual(r.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_unknown_user_returns_404(self):
        self.client.force_authenticate(self.admin)
        r = self.client.post("/api/v1/admin/users/999999/clear-lockout/")
        self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)

    def test_clearing_a_non_locked_out_account_is_a_harmless_no_op(self):
        """Idempotency: nothing to clear must not error."""
        self.client.force_authenticate(self.admin)
        r = self.client.post(f"/api/v1/admin/users/{self.target.pk}/clear-lockout/")
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)

    def test_unlock_is_recorded(self):
        self._lock_out_target()
        self.client.force_authenticate(self.admin)

        with self.assertLogs("accounts.admin_views", level="INFO") as captured:
            r = self.client.post(f"/api/v1/admin/users/{self.target.pk}/clear-lockout/")
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)

        matching = [
            msg for msg in captured.output
            if "user.lockout_cleared" in msg and f"pk={self.target.pk}" in msg
            and f"cleared_by={self.admin.pk}" in msg
        ]
        self.assertTrue(matching, captured.output)
        # CLAUDE.md: never log PII (username/email) in a log statement.
        for msg in captured.output:
            self.assertNotIn(self.target.username, msg)
            self.assertNotIn(self.target.email, msg)

    def test_does_not_clear_the_admins_own_per_ip_rate_limit(self):
        """The admin's own request has an IP too — the per-IP `login_failed`
        rate (10 failed attempts/minute, across any accounts) computed from
        THAT IP must not be cleared as a side effect of calling this
        endpoint. See accounts.adapter.clear_login_lockout's docstring: only
        the per-account (/key) rate is ever cleared, deliberately never the
        per-IP one, regardless of whose request triggers the clear."""
        admin_ip = "203.0.113.77"
        for i in range(10):
            make_user(username=f"admin_ip_user{i}")
            r = self._post_login(f"admin_ip_user{i}", "wrong-password", admin_ip)
            self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.content)

        self.client.force_authenticate(self.admin)
        r = self.client.post(
            f"/api/v1/admin/users/{self.target.pk}/clear-lockout/",
            REMOTE_ADDR=admin_ip,
            HTTP_X_FORWARDED_FOR=admin_ip,
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)

        # The per-IP bucket for the admin's own IP must still be tripped.
        untouched = make_user(username="admin_ip_untouched", password=self.PASSWORD)
        r = self._post_login(untouched.username, self.PASSWORD, admin_ip)
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.content)
        self.assertIn("Too many", str(r.json()))
