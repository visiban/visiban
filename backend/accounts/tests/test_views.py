"""Tests for accounts views: CurrentUserView, ChangePasswordView, AuthProvidersView."""
from django.core.cache import cache
from django.test import TestCase, Client as DjangoTestClient, override_settings
from rest_framework import status
from rest_framework.test import APIClient

from accounts.models import User


class CurrentUserViewTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="alice", password="pass12345678")
        self.client = APIClient()
        self.client.force_login(self.user)

    def test_get_current_user(self):
        r = self.client.get("/api/v1/auth/me/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(r.json()["username"], "alice")

    def test_patch_current_user(self):
        r = self.client.patch("/api/v1/auth/me/", {"first_name": "Alice"})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(r.json()["first_name"], "Alice")

    def test_patch_invalid_returns_400(self):
        r = self.client.patch("/api/v1/auth/me/", {"username": ""})
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("username", r.json())
        self.user.refresh_from_db()
        self.assertEqual(self.user.username, "alice")

    def test_unauthenticated_returns_401(self):
        self.client.force_authenticate(user=None)
        r = self.client.get("/api/v1/auth/me/")
        self.assertEqual(r.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_patch_has_completed_tour(self):
        """User can mark the onboarding tour as completed via PATCH /api/auth/me/."""
        self.assertFalse(self.user.has_completed_tour)
        r = self.client.patch("/api/v1/auth/me/", {"has_completed_tour": True})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertTrue(r.json()["has_completed_tour"])
        self.user.refresh_from_db()
        self.assertTrue(self.user.has_completed_tour)

    def test_patch_has_completed_tour_reset(self):
        """User can reset the onboarding tour via PATCH has_completed_tour=False."""
        self.user.has_completed_tour = True
        self.user.save(update_fields=["has_completed_tour"])
        r = self.client.patch("/api/v1/auth/me/", {"has_completed_tour": False})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertFalse(r.json()["has_completed_tour"])
        self.user.refresh_from_db()
        self.assertFalse(self.user.has_completed_tour)

    def test_get_returns_has_completed_tour(self):
        """GET /api/auth/me/ includes has_completed_tour in the response."""
        r = self.client.get("/api/v1/auth/me/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertIn("has_completed_tour", r.json())
        self.assertFalse(r.json()["has_completed_tour"])

    def test_theme_defaults_to_system(self):
        r = self.client.get("/api/v1/auth/me/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(r.json()["theme"], "system")

    def test_patch_theme_to_light(self):
        r = self.client.patch("/api/v1/auth/me/", {"theme": "light"})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(r.json()["theme"], "light")
        self.user.refresh_from_db()
        self.assertEqual(self.user.theme, "light")

    def test_patch_theme_to_dark(self):
        r = self.client.patch("/api/v1/auth/me/", {"theme": "dark"})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(r.json()["theme"], "dark")

    def test_patch_theme_invalid_returns_400(self):
        r = self.client.patch("/api/v1/auth/me/", {"theme": "midnight"})
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("theme", r.json())


class UserDetailsFlagExposureTests(TestCase):
    """The SPA bootstraps and re-saves its current-user object through
    dj-rest-auth's GET/PATCH /api/v1/auth/user/ (USER_DETAILS_SERIALIZER), not
    through /auth/me/. Instance feature flags (git_lens_enabled, uploads_enabled)
    must be carried by that endpoint or they never reach the frontend — and a
    profile PATCH would clobber them back out of the in-memory user. Regression
    guard for the Issue Board Lens not appearing despite GIT_LENS_ENABLED=true.
    """

    def setUp(self):
        self.user = User.objects.create_user(username="carol", password="pass12345678")
        self.client = APIClient()
        self.client.force_login(self.user)

    @override_settings(GIT_LENS_ENABLED=True)
    def test_user_endpoint_exposes_git_lens_enabled_true(self):
        r = self.client.get("/api/v1/auth/user/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertIn("git_lens_enabled", r.json())
        self.assertTrue(r.json()["git_lens_enabled"])

    @override_settings(GIT_LENS_ENABLED=False)
    def test_user_endpoint_reflects_git_lens_disabled(self):
        r = self.client.get("/api/v1/auth/user/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertFalse(r.json()["git_lens_enabled"])

    def test_user_endpoint_exposes_uploads_enabled(self):
        # Latent gap fixed in the same change: uploads_enabled was likewise only
        # on /auth/me/, never on the endpoint the SPA actually reads.
        r = self.client.get("/api/v1/auth/user/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertIn("uploads_enabled", r.json())

    @override_settings(GIT_LENS_ENABLED=True)
    def test_profile_patch_does_not_clobber_git_lens_enabled(self):
        # ThemeServerSync / ProfileTab feed this PATCH response straight back into
        # the user context via setUser; the flag must survive a profile save.
        r = self.client.patch("/api/v1/auth/user/", {"first_name": "Carol"})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(r.json()["first_name"], "Carol")
        self.assertTrue(r.json()["git_lens_enabled"])

    def test_avatar_url_over_max_length_is_a_clean_400(self):
        # #1120: AvatarUrlField (accounts/serializers.py) declares its OpenAPI
        # schema's maxLength directly rather than via ModelSerializer
        # auto-generation, since it also overrides the field type to drop
        # `format: uri`. The actual DRF `max_length` kwarg has to be set to
        # match, or an overlong value skips validation and hits Postgres's
        # `character varying(200)` column directly as an uncaught DataError.
        r = self.client.patch("/api/v1/auth/user/", {"avatar_url": "https://example.com/" + "x" * 181})
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("avatar_url", r.json())

    def test_avatar_url_rejects_non_http_schemes_and_userinfo(self):
        # #1679: the SPA renders avatar_url as <img src>, so only absolute
        # http(s) URLs without userinfo may be written.
        for bad in (
            "javascript:alert(1)",
            "data:image/svg+xml;base64,PHN2Zz4=",
            "ftp://example.com/a.png",
            "/media/avatars/a.png",
            "//example.com/a.png",
            "https://user:pw@example.com/a.png",
            "https:///a.png",
            "not a url",
            "http://[bad",
            "https://exa mple.com/x",
            "https://example.com/a\tb",
            "http://a:b/x",
            "http://a:99999/x",
        ):
            with self.subTest(value=bad):
                r = self.client.patch("/api/v1/auth/user/", {"avatar_url": bad})
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertIn("avatar_url", r.json())

    def test_avatar_url_accepts_http_https_and_blank(self):
        for good in (
            "https://avatars.example.com/u/1.png?s=64",
            "http://example.com/a.png",
            "HTTPS://example.com/a.png",
            "",
        ):
            with self.subTest(value=good):
                r = self.client.patch("/api/v1/auth/user/", {"avatar_url": good})
                self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
                self.assertEqual(r.json()["avatar_url"], good)

    def test_existing_stored_avatar_url_is_still_readable(self):
        # Validation is write-only: a legacy row holding a non-http value must
        # still serialize, and an unrelated PATCH must not trip on it.
        type(self.user).objects.filter(pk=self.user.pk).update(
            avatar_url="/media/avatars/legacy.png"
        )
        self.user.refresh_from_db()  # force_authenticate hands the view this object
        r = self.client.get("/api/v1/auth/user/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(r.json()["avatar_url"], "/media/avatars/legacy.png")
        r = self.client.patch("/api/v1/auth/user/", {"first_name": "Dana"})
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_astral_plane_username_is_a_clean_400(self):
        # #1120: backend-schema-fuzz PATCHed this endpoint with a username
        # containing an astral-plane code point (outside the Basic
        # Multilingual Plane). Python's `\w` — and so Django's own
        # UnicodeUsernameValidator — accepts it, but the JSON Schema
        # conformance check (and the JS frontend, which is UTF-16 internally)
        # does not, so the stored value broke every subsequent response
        # embedding that user. Must now be rejected at write time.
        r = self.client.patch("/api/v1/auth/user/", {"username": "Ìx\U00017521"})
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("username", r.json())
        self.user.refresh_from_db()
        self.assertEqual(self.user.username, "carol")


class ChangePasswordViewTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="bob", password="oldpassword123")
        self.client = APIClient()
        self.client.force_login(self.user)

    def test_correct_password_change(self):
        r = self.client.post("/api/v1/auth/change-password/", {
            "current_password": "oldpassword123",
            "new_password": "newpassword456secure",
        })
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.user.refresh_from_db()
        self.assertTrue(self.user.check_password("newpassword456secure"))
        self.assertFalse(self.user.must_change_password)

    def test_wrong_current_password_rejected(self):
        r = self.client.post("/api/v1/auth/change-password/", {
            "current_password": "wrongpassword",
            "new_password": "newpassword456secure",
        })
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("incorrect", r.json()["detail"].lower())

    def test_new_password_too_short(self):
        r = self.client.post("/api/v1/auth/change-password/", {
            "current_password": "oldpassword123",
            "new_password": "short",
        })
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("12", r.json()["detail"])

    def test_empty_new_password_rejected(self):
        r = self.client.post("/api/v1/auth/change-password/", {
            "current_password": "oldpassword123",
            "new_password": "",
        })
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_session_preserved_after_password_change(self):
        """Session must stay alive after password change (update_session_auth_hash)."""
        django_client = DjangoTestClient()
        django_client.login(username="bob", password="oldpassword123")

        r = django_client.post(
            "/api/v1/auth/change-password/",
            data='{"current_password": "oldpassword123", "new_password": "newpassword456secure"}',
            content_type="application/json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)

        # Session must still be valid — authenticated endpoint returns 200, not 401/403.
        r2 = django_client.get("/api/v1/auth/me/")
        self.assertEqual(r2.status_code, status.HTTP_200_OK)


class ChangePasswordValidatorTests(TestCase):
    """ChangePasswordView must run AUTH_PASSWORD_VALIDATORS after the length check.

    Covers the validate_password() call added to accounts/views.py. All
    passwords used here are at least 12 characters so they pass the length
    pre-check and reach the Django validator pipeline.
    """

    def setUp(self):
        # Rate-limit counts live in the shared cache and outlast a test.
        cache.clear()
        self.user = User.objects.create_user(username="pwval_user", password="OldPassword123!")
        self.client = APIClient()
        self.client.force_login(self.user)

    def _change(self, new_password):
        return self.client.post("/api/v1/auth/change-password/", {
            "current_password": "OldPassword123!",
            "new_password": new_password,
        })

    # ------------------------------------------------------------------
    # CommonPasswordValidator
    # ------------------------------------------------------------------

    def test_common_password_rejected(self):
        # "123456789012" is 12 chars (passes length check) but is on Django's
        # common-password list, so CommonPasswordValidator must reject it.
        r = self._change("123456789012")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_common_password_error_is_string(self):
        """validate_password() messages are joined into a single string for API compat."""
        r = self._change("123456789012")
        detail = r.json()["detail"]
        self.assertIsInstance(detail, str)
        self.assertTrue(len(detail) > 0)

    # ------------------------------------------------------------------
    # NumericPasswordValidator
    # ------------------------------------------------------------------

    def test_all_numeric_password_rejected(self):
        # A random-looking all-digit string that is not on the common list
        # but still fails NumericPasswordValidator.
        r = self._change("934857263849")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    # ------------------------------------------------------------------
    # Strong password passes all validators
    # ------------------------------------------------------------------

    def test_strong_password_accepted(self):
        r = self._change("Tr0ub4dor&3xtra!")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.user.refresh_from_db()
        self.assertTrue(self.user.check_password("Tr0ub4dor&3xtra!"))


class AuthProvidersViewTests(TestCase):
    def setUp(self):
        self.client = APIClient()

    def test_providers_returns_expected_keys(self):
        r = self.client.get("/api/v1/auth/providers/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        data = r.json()
        self.assertIn("google", data)
        self.assertIn("github", data)
        self.assertIn("gitlab", data)
        # OIDC keys added in #349 — must always be present even when not configured.
        self.assertIn("oidc", data)
        self.assertIn("oidc_name", data)

    def test_providers_unauthenticated_allowed(self):
        # AllowAny — no auth needed
        r = self.client.get("/api/v1/auth/providers/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)


class UserSearchViewTests(TestCase):
    """Tests for GET /api/users/?search=<query>."""

    def setUp(self):
        self.requester = User.objects.create_user(
            username="searcher", email="searcher@example.com", password="pass"
        )
        self.alice = User.objects.create_user(
            username="alice", email="alice@example.com",
            password="pass", display_name="Alice Wonderland",
        )
        self.bob = User.objects.create_user(
            username="bob", email="bob@example.com",
            password="pass", display_name="Bob Builder",
        )
        self.client = APIClient()
        self.client.force_login(self.requester)

    def test_search_by_display_name(self):
        r = self.client.get("/api/v1/users/", {"search": "Alice"})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        usernames = [u["username"] for u in r.json()]
        self.assertIn("alice", usernames)
        self.assertNotIn("bob", usernames)

    def test_search_by_username(self):
        r = self.client.get("/api/v1/users/", {"search": "bo"})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        usernames = [u["username"] for u in r.json()]
        self.assertIn("bob", usernames)

    def test_search_by_email_does_not_leak_existence(self):
        # Email filtering was removed to prevent a silent email-existence oracle:
        # an email-style query returning results would confirm account existence
        # even though the email field is not returned in the response body.
        r = self.client.get("/api/v1/users/", {"search": "alice@"})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(r.json(), [])

    def test_short_query_returns_empty(self):
        """Queries shorter than 2 characters return an empty list."""
        r = self.client.get("/api/v1/users/", {"search": "a"})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(r.json(), [])

    def test_empty_query_returns_empty(self):
        r = self.client.get("/api/v1/users/", {"search": ""})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(r.json(), [])

    def test_results_exclude_requester(self):
        """The authenticated user must not appear in their own search results."""
        r = self.client.get("/api/v1/users/", {"search": "searcher"})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        usernames = [u["username"] for u in r.json()]
        self.assertNotIn("searcher", usernames)

    def test_results_capped_at_ten(self):
        """Results are limited to 10 regardless of how many users match."""
        for i in range(15):
            User.objects.create_user(username=f"match_user_{i}", password="pass",
                                     display_name=f"Matching User {i}")
        r = self.client.get("/api/v1/users/", {"search": "match"})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertLessEqual(len(r.json()), 10)

    def test_response_uses_public_serializer_fields(self):
        """Response includes only the public fields (id, username, display_name, avatar_url)."""
        r = self.client.get("/api/v1/users/", {"search": "alice"})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        result = r.json()[0]
        self.assertIn("id", result)
        self.assertIn("username", result)
        self.assertIn("display_name", result)
        self.assertIn("avatar_url", result)
        # Private fields must not be exposed
        self.assertNotIn("email", result)
        self.assertNotIn("must_change_password", result)
        self.assertNotIn("notif_card_assigned", result)

    def test_unauthenticated_returns_401(self):
        self.client.force_authenticate(user=None)
        r = self.client.get("/api/v1/users/", {"search": "alice"})
        self.assertEqual(r.status_code, status.HTTP_401_UNAUTHORIZED)


class CurrentUserSerializerWritableFieldsTests(TestCase):
    """Allowlist test for CurrentUserSerializer writable fields (#589).

    A denylist test silently passes when a new sensitive field is added to the
    serializer without being marked read_only.  This allowlist test fails fast
    whenever the serializer changes, forcing an explicit decision about whether
    each new field should be writable via PATCH /api/auth/me/.
    """

    def test_writable_fields_match_allowlist(self):
        """Only explicitly approved fields may be writable via PATCH /api/auth/me/."""
        from accounts.serializers import CurrentUserSerializer

        # Fields that are intentionally writable by the authenticated user.
        # To add a new writable field: add it here AND confirm it is safe to expose
        # via the user-facing profile update endpoint before merging.
        ALLOWED_WRITABLE = {
            "username",
            "email",
            "first_name",
            "last_name",
            "avatar_url",
            "display_name",
            "timezone",
            "date_format",
            "time_format",
            "number_locale",
            "close_editor_on_enter",
            "has_completed_tour",
            "theme",
            # #3174/#3176 — the person's own display preferences: whether
            # column rules always show (tri-state, null = has not chosen) and
            # whether Filters opens with Advanced expanded. Safe to expose:
            # presentation only, they change nothing anyone else sees and gate
            # no data.
            "show_column_rules",
            "advanced_filters_open",
            "notif_card_assigned",
            "notif_mentioned",
            "notif_due_soon",
            "notif_card_moved",
            "notif_comment_added",
            "notif_board_invite",
            "notif_stale",
            # #356 — per-event email delivery opt-ins. Safe to expose: they are
            # the user's own booleans, and every one of them only ever narrows or
            # widens what that same user receives.
            "email_notif_card_assigned",
            "email_notif_mentioned",
            "email_notif_due_soon",
            "email_notif_card_moved",
            "email_notif_comment_added",
            "default_board_id",
            # Write-only, never stored: confirms an email change on an account
            # with a password (accounts.credentials.
            # email_change_requires_current_password).
            "current_password",
        }

        serializer = CurrentUserSerializer()
        writable = {
            name for name, field in serializer.fields.items()
            if not field.read_only
        }

        self.assertEqual(
            writable,
            ALLOWED_WRITABLE,
            "CurrentUserSerializer writable fields have changed. "
            "Update ALLOWED_WRITABLE with an explicit decision about whether "
            "the new/removed field should be writable via PATCH /api/auth/me/. "
            f"Unexpected writable: {writable - ALLOWED_WRITABLE!r}. "
            f"Missing from serializer: {ALLOWED_WRITABLE - writable!r}.",
        )


class CurrentUserIsSuperuserTests(TestCase):
    """``is_superuser`` reaches the caller about themselves, and nobody else (#1644).

    The admin users page reads it to leave out what the API refuses a site admin
    on a superuser account. Whether *another* account is a superuser stays off
    every payload a board member can read.
    """

    def setUp(self):
        self.client = APIClient()
        self.user = User.objects.create_user(username="plain1644", password="pw-1644-Abcdef!")
        self.client.force_authenticate(self.user)

    def test_own_status_on_both_identity_endpoints(self):
        for url in ("/api/v1/auth/user/", "/api/v1/auth/me/"):
            with self.subTest(url=url, superuser=False):
                self.assertIs(self.client.get(url).json()["is_superuser"], False)
        User.objects.filter(pk=self.user.pk).update(is_superuser=True)
        self.user.refresh_from_db()
        for url in ("/api/v1/auth/user/", "/api/v1/auth/me/"):
            with self.subTest(url=url, superuser=True):
                self.assertIs(self.client.get(url).json()["is_superuser"], True)

    def test_a_site_admin_reads_false(self):
        """The case the page turns on: site admin alone is not superuser."""
        User.objects.filter(pk=self.user.pk).update(is_site_admin=True)
        self.user.refresh_from_db()
        body = self.client.get("/api/v1/auth/user/").json()
        self.assertIs(body["is_site_admin"], True)
        self.assertIs(body["is_superuser"], False)

    def test_read_only_on_both_identity_endpoints(self):
        """Sending it on the caller's own PATCH can never grant it."""
        for url in ("/api/v1/auth/user/", "/api/v1/auth/me/"):
            with self.subTest(url=url):
                r = self.client.patch(url, {"is_superuser": True}, format="json")
                self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
                self.assertIs(r.json()["is_superuser"], False)
                self.user.refresh_from_db()
                self.assertFalse(self.user.is_superuser)

    def test_not_on_the_embedded_user_serializer(self):
        from accounts.serializers import PublicUserSerializer, UserSerializer

        self.assertNotIn("is_superuser", UserSerializer().fields)
        self.assertNotIn("is_superuser", PublicUserSerializer().fields)

    def test_not_on_the_user_search(self):
        User.objects.create_superuser(username="root1644", password="pw-1644-Abcdef!")
        r = self.client.get("/api/v1/users/", {"search": "root1644"})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual([row["username"] for row in r.json()], ["root1644"])
        self.assertNotIn("is_superuser", r.json()[0])


class UserSearchMatchingTests(TestCase):
    """Search matches active users, on returned fields only (#1670)."""

    def setUp(self):
        self.requester = User.objects.create_user(username="searcher", password="pass")
        self.client = APIClient()
        self.client.force_login(self.requester)

    def test_inactive_users_are_excluded(self):
        User.objects.create_user(username="zelda_active", password="pass")
        User.objects.create_user(username="zelda_gone", password="pass", is_active=False)
        r = self.client.get("/api/v1/users/", {"search": "zelda"})
        self.assertEqual([u["username"] for u in r.data], ["zelda_active"])

    def test_first_name_is_not_matched(self):
        User.objects.create_user(username="plain", password="pass", first_name="Quentin")
        r = self.client.get("/api/v1/users/", {"search": "Quentin"})
        self.assertEqual(r.data, [])
