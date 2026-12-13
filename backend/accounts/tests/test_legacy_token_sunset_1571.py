"""Sunset of pre-1.2 (unscoped) personal access tokens (#1571).

1.3 is the notice release: a legacy token (``scopes IS NULL``) still works,
each use is logged at most once per token per hour, and REST responses carry
``Deprecation`` and ``Link`` headers. ``PAT_REFUSE_LEGACY_TOKENS`` refuses
them with a plain 401 on REST, MCP and the WebSocket re-check. Both sides of
the switch are tested, as is the admin listing that lets operators find them.
"""
from datetime import timedelta
from unittest import mock

from django.core.cache import cache
from django.test import TestCase, TransactionTestCase, override_settings
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from accounts import authentication
from accounts.admin_views import legacy_token_queryset
from accounts.authentication import (
    LEGACY_TOKEN_DOCS_URL,
    LEGACY_TOKEN_REFUSED_MESSAGE,
    InvalidPersonalAccessToken,
    resolve_personal_access_token,
)
from accounts.models import SCOPE_ADMIN, SCOPE_READ, SCOPE_WRITE, PersonalAccessToken, User

ME = "/api/v1/auth/me/"
LIST = "/api/v1/admin/legacy-tokens/"
PW = "sunsetpass1571!"
LOGGER = "accounts.authentication"


class _Base(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        authentication._legacy_logged_at.clear()
        self.addCleanup(authentication._legacy_logged_at.clear)
        self.user = User.objects.create_user(username="holder_1571", password=PW)
        self.legacy, self.legacy_raw = PersonalAccessToken.generate(self.user, "old-1571")
        self.scoped, self.scoped_raw = PersonalAccessToken.generate(
            self.user, "new-1571", scopes=[SCOPE_READ, SCOPE_WRITE]
        )

    def _client(self, raw):
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Token {raw}")
        return client


class LegacyTokenMaintenanceBypassTests(_Base):
    """A refused legacy token must not carry an admin through maintenance mode."""

    def setUp(self):
        super().setUp()
        from accounts.models import SiteSetting, invalidate_maintenance_mode_cache

        User.objects.filter(pk=self.user.pk).update(is_site_admin=True)
        site = SiteSetting.get()
        site.maintenance_mode = True
        site.save(update_fields=["maintenance_mode"])
        invalidate_maintenance_mode_cache()
        self.addCleanup(invalidate_maintenance_mode_cache)

    def _write(self):
        return self._client(self.legacy_raw).patch(ME, {"first_name": "x"}, format="json")

    @override_settings(PAT_REFUSE_LEGACY_TOKENS=True)
    def test_refused_legacy_admin_token_gets_the_maintenance_503(self):
        r = self._write()
        self.assertEqual(r.status_code, status.HTTP_503_SERVICE_UNAVAILABLE)
        self.assertEqual(r.json()["code"], "maintenance_mode")

    @override_settings(PAT_REFUSE_LEGACY_TOKENS=False)
    def test_legacy_admin_token_passes_maintenance_with_the_switch_off(self):
        r = self._write()
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)


class LegacyTokenNoticeTests(_Base):
    """Switch off (the 1.3 default): works, logged, deprecation headers."""

    def test_deprecated_endpoint_keeps_its_own_link_relation(self):
        # set_collapsed sets Link rel="successor-version"; the notice appends.
        from boards.models import Board, BoardMembership, Swimlane

        board = Board.objects.create(name="b1571", owner=self.user)
        BoardMembership.objects.get_or_create(
            board=board, user=self.user, defaults={"role": BoardMembership.Role.ADMIN}
        )
        lane = Swimlane.objects.create(board=board, name="l1571")
        r = self._client(self.legacy_raw).patch(
            f"/api/v1/boards/{board.pk}/swimlanes/{lane.pk}/set_collapsed/",
            {"is_collapsed": True},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
        self.assertIn('rel="successor-version"', r["Link"])
        self.assertIn(f'<{LEGACY_TOKEN_DOCS_URL}>; rel="deprecation"', r["Link"])

    def test_legacy_token_still_authenticates_with_deprecation_headers(self):
        r = self._client(self.legacy_raw).get(ME)
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
        self.assertEqual(r["Deprecation"], "@1793404800")  # 2026-10-31T00:00:00Z
        self.assertEqual(r["Link"], f'<{LEGACY_TOKEN_DOCS_URL}>; rel="deprecation"')
        self.assertNotIn("Sunset", r)

    def test_scoped_and_session_requests_carry_no_deprecation_header(self):
        r = self._client(self.scoped_raw).get(ME)
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertNotIn("Deprecation", r)
        session = APIClient()
        session.force_authenticate(self.user)
        self.assertNotIn("Deprecation", session.get(ME))

    def test_empty_scope_list_is_not_legacy(self):
        PersonalAccessToken.objects.filter(pk=self.scoped.pk).update(scopes=[])
        with self.assertNoLogs(LOGGER, level="WARNING"):
            r = self._client(self.scoped_raw).get(ME)
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)
        self.assertNotIn("Deprecation", r)

    def test_use_is_logged_with_ids_only_once_per_hour(self):
        with self.assertLogs(LOGGER, level="WARNING") as logs:
            self._client(self.legacy_raw).get(ME)
            self._client(self.legacy_raw).get(ME)
        self.assertEqual(
            logs.output,
            [
                f"WARNING:{LOGGER}:pat.legacy_token_used "
                f"pat_id={self.legacy.pk} user_id={self.user.pk}"
            ],
        )
        text = "\n".join(logs.output)
        self.assertNotIn(self.legacy_raw, text)
        self.assertNotIn(self.legacy.prefix, text)
        self.assertNotIn(self.user.username, text)

    def test_log_limit_holds_across_processes_through_the_cache(self):
        with self.assertLogs(LOGGER, level="WARNING"):
            self._client(self.legacy_raw).get(ME)
        # A second process has an empty local memo; the cache still says logged.
        authentication._legacy_logged_at.clear()
        with self.assertNoLogs(LOGGER, level="WARNING"):
            self._client(self.legacy_raw).get(ME)

    def test_cache_outage_does_not_fail_the_request(self):
        with mock.patch.object(authentication.cache, "add", side_effect=ConnectionError("down")):
            with self.assertLogs(LOGGER, level="WARNING"):
                r = self._client(self.legacy_raw).get(ME)
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_expired_legacy_token_keeps_the_expiry_message(self):
        PersonalAccessToken.objects.filter(pk=self.legacy.pk).update(
            expires_at=timezone.now() - timedelta(days=1)
        )
        with self.assertNoLogs(LOGGER, level="WARNING"):
            r = self._client(self.legacy_raw).get(ME)
        self.assertEqual(r.status_code, status.HTTP_401_UNAUTHORIZED)
        self.assertEqual(r.json(), {"detail": "Token has expired."})


@override_settings(PAT_REFUSE_LEGACY_TOKENS=True)
class LegacyTokenCutoffTests(_Base):
    """Switch on: a plain 401 on every transport; scoped tokens unaffected."""

    def test_rest_refuses_with_a_plain_401(self):
        r = self._client(self.legacy_raw).get(ME)
        self.assertEqual(r.status_code, status.HTTP_401_UNAUTHORIZED)
        self.assertEqual(r.json(), {"detail": LEGACY_TOKEN_REFUSED_MESSAGE})

    def test_refused_use_is_still_logged(self):
        with self.assertLogs(LOGGER, level="WARNING") as logs:
            self._client(self.legacy_raw).get(ME)
        self.assertIn(f"pat_id={self.legacy.pk}", logs.output[0])

    def test_scoped_token_is_unaffected(self):
        r = self._client(self.scoped_raw).get(ME)
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_shared_resolver_refuses_so_mcp_bearer_refuses_too(self):
        with self.assertRaises(InvalidPersonalAccessToken) as ctx:
            resolve_personal_access_token(self.legacy_raw)
        self.assertEqual(ctx.exception.detail, LEGACY_TOKEN_REFUSED_MESSAGE)

    def test_mcp_bearer_path_refuses_with_the_cutoff_message(self):
        from mcp_server.auth import _authenticate_and_authorize

        with self.assertRaises(InvalidPersonalAccessToken) as ctx:
            _authenticate_and_authorize(self.legacy_raw)
        self.assertEqual(ctx.exception.detail, LEGACY_TOKEN_REFUSED_MESSAGE)

    def test_websocket_recheck_drops_a_legacy_pat_credential(self):
        from accounts.ws_auth import CREDENTIAL_PAT, _credential_ref_is_live

        self.assertFalse(
            _credential_ref_is_live({"kind": CREDENTIAL_PAT, "ref": self.legacy.pk}, self.user)
        )
        self.assertTrue(
            _credential_ref_is_live({"kind": CREDENTIAL_PAT, "ref": self.scoped.pk}, self.user)
        )


class LegacyTokenSwitchOffTransportTests(_Base):
    """The other side of the switch on the MCP and WebSocket paths."""

    def test_mcp_bearer_path_keeps_its_own_legacy_refusal(self):
        from mcp_server.auth import _authenticate_and_authorize

        with self.assertRaises(InvalidPersonalAccessToken) as ctx:
            _authenticate_and_authorize(self.legacy_raw)
        self.assertIn("predates MCP scopes", ctx.exception.detail)

    def test_websocket_recheck_keeps_a_legacy_pat_credential(self):
        from accounts.ws_auth import CREDENTIAL_PAT, _credential_ref_is_live

        self.assertTrue(
            _credential_ref_is_live({"kind": CREDENTIAL_PAT, "ref": self.legacy.pk}, self.user)
        )


class AdminLegacyTokenListTests(_Base):
    def setUp(self):
        super().setUp()
        self.admin = User.objects.create_user(username="admin_1571", password=PW)
        User.objects.filter(pk=self.admin.pk).update(is_site_admin=True)
        self.admin.refresh_from_db()

    def _admin_client(self):
        client = APIClient()
        client.force_authenticate(self.admin)
        return client

    def test_anonymous_is_401(self):
        self.assertEqual(APIClient().get(LIST).status_code, status.HTTP_401_UNAUTHORIZED)

    def test_non_admin_is_403(self):
        client = APIClient()
        client.force_authenticate(self.user)
        self.assertEqual(client.get(LIST).status_code, status.HTTP_403_FORBIDDEN)

    def test_admin_token_without_the_admin_scope_is_403(self):
        _, raw = PersonalAccessToken.generate(self.admin, "no-admin", scopes=[SCOPE_READ])
        self.assertEqual(self._client(raw).get(LIST).status_code, status.HTTP_403_FORBIDDEN)

    def test_admin_token_with_the_admin_scope_lists(self):
        _, raw = PersonalAccessToken.generate(
            self.admin, "admin-read", scopes=[SCOPE_ADMIN, SCOPE_READ]
        )
        self.assertEqual(self._client(raw).get(LIST).status_code, status.HTTP_200_OK)

    def test_lists_unexpired_legacy_tokens_with_owner_and_no_secret(self):
        expired, _ = PersonalAccessToken.generate(
            self.user, "expired-1571", expires_at=timezone.now() - timedelta(days=1)
        )
        r = self._admin_client().get(LIST)
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
        body = r.json()
        self.assertEqual(body["count"], 1)
        (row,) = body["results"]
        self.assertEqual(
            set(row),
            {"id", "name", "prefix", "owner", "created_at", "last_used_at", "expires_at"},
        )
        self.assertEqual(row["id"], self.legacy.pk)
        self.assertEqual(row["owner"], {"id": self.user.pk, "username": self.user.username})
        self.assertIsNone(row["last_used_at"])
        self.assertIsNone(row["expires_at"])
        self.assertNotIn(self.legacy.token_hash, r.content.decode())
        self.assertNotIn(expired.pk, [x["id"] for x in body["results"]])

    def test_orders_recently_used_first_and_never_used_last(self):
        newer, _ = PersonalAccessToken.generate(self.user, "newer-1571")
        PersonalAccessToken.objects.filter(pk=self.legacy.pk).update(last_used_at=timezone.now())
        ids = [x["id"] for x in self._admin_client().get(LIST).json()["results"]]
        self.assertEqual(ids, [self.legacy.pk, newer.pk])

    def test_orm_filter_agrees_with_is_legacy(self):
        empty, _ = PersonalAccessToken.generate(self.user, "empty-1571", scopes=[])
        listed = set(legacy_token_queryset().values_list("pk", flat=True))
        for pat in PersonalAccessToken.objects.all():
            self.assertEqual(pat.pk in listed, pat.is_legacy, pat.name)
        self.assertNotIn(empty.pk, listed)

    @override_settings(PAT_REFUSE_LEGACY_TOKENS=True)
    def test_list_still_works_for_a_session_admin_with_the_switch_on(self):
        self.assertEqual(self._admin_client().get(LIST).json()["count"], 1)


class AdminLegacyTokenRevokeTests(_Base):
    """DELETE /api/v1/admin/legacy-tokens/{id}/ (#3045)."""

    def setUp(self):
        super().setUp()
        self.admin = User.objects.create_user(username="admin_3045", password=PW)
        User.objects.filter(pk=self.admin.pk).update(is_site_admin=True)
        self.admin.refresh_from_db()

    def _admin_client(self):
        client = APIClient()
        client.force_authenticate(self.admin)
        return client

    def _url(self, pk=None):
        return f"{LIST}{pk if pk is not None else self.legacy.pk}/"

    def _rows(self):
        from accounts.models import AdminActionLog

        return AdminActionLog.objects.filter(action=AdminActionLog.Action.LEGACY_TOKEN_REVOKED)

    def test_anonymous_is_401_and_token_survives(self):
        self.assertEqual(APIClient().delete(self._url()).status_code, status.HTTP_401_UNAUTHORIZED)
        self.assertTrue(PersonalAccessToken.objects.filter(pk=self.legacy.pk).exists())

    def test_non_admin_is_403_even_for_own_token(self):
        client = APIClient()
        client.force_authenticate(self.user)
        self.assertEqual(client.delete(self._url()).status_code, status.HTTP_403_FORBIDDEN)
        self.assertTrue(PersonalAccessToken.objects.filter(pk=self.legacy.pk).exists())
        self.assertFalse(self._rows().exists())

    def test_admin_token_without_the_admin_scope_is_403(self):
        _, raw = PersonalAccessToken.generate(self.admin, "no-admin", scopes=[SCOPE_READ, SCOPE_WRITE])
        r = self._client(raw).delete(self._url())
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)
        self.assertTrue(PersonalAccessToken.objects.filter(pk=self.legacy.pk).exists())

    def test_admin_token_with_the_admin_scope_revokes(self):
        _, raw = PersonalAccessToken.generate(
            self.admin, "admin-write", scopes=[SCOPE_ADMIN, SCOPE_WRITE]
        )
        r = self._client(raw).delete(self._url())
        self.assertEqual(r.status_code, status.HTTP_204_NO_CONTENT, r.content)

    def test_admin_token_with_only_admin_read_scope_cannot_write(self):
        _, raw = PersonalAccessToken.generate(
            self.admin, "admin-read", scopes=[SCOPE_ADMIN, SCOPE_READ]
        )
        r = self._client(raw).delete(self._url())
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)
        self.assertTrue(PersonalAccessToken.objects.filter(pk=self.legacy.pk).exists())

    def test_site_admin_revokes_and_the_token_then_fails_auth(self):
        self.assertEqual(self._client(self.legacy_raw).get(ME).status_code, status.HTTP_200_OK)
        r = self._admin_client().delete(self._url())
        self.assertEqual(r.status_code, status.HTTP_204_NO_CONTENT, r.content)
        self.assertFalse(PersonalAccessToken.objects.filter(pk=self.legacy.pk).exists())
        self.assertEqual(
            self._client(self.legacy_raw).get(ME).status_code, status.HTTP_401_UNAUTHORIZED
        )
        # The owner's scoped token is untouched.
        self.assertEqual(self._client(self.scoped_raw).get(ME).status_code, status.HTTP_200_OK)

    def test_open_websocket_credential_is_no_longer_live(self):
        from accounts.ws_auth import CREDENTIAL_PAT, _credential_ref_is_live

        cred = {"kind": CREDENTIAL_PAT, "ref": self.legacy.pk}
        self.assertTrue(_credential_ref_is_live(cred, self.user))
        self._admin_client().delete(self._url())
        self.assertFalse(_credential_ref_is_live(cred, self.user))

    def test_action_log_row_names_token_and_owner_but_never_the_secret(self):
        from accounts.models import AdminActionLog

        self._admin_client().delete(self._url())
        (row,) = self._rows()
        self.assertEqual(row.source, AdminActionLog.Source.ADMIN_API)
        self.assertEqual(row.actor_id, self.admin.pk)
        self.assertEqual(row.actor_username, self.admin.username)
        self.assertEqual(
            row.metadata,
            {
                "token_id": self.legacy.pk,
                "prefix": self.legacy.prefix,
                "owner_id": self.user.pk,
                "owner_username": self.user.username,
            },
        )
        dumped = repr(row.metadata) + row.action
        self.assertNotIn(self.legacy_raw, dumped)
        self.assertNotIn(self.legacy.token_hash, dumped)

    def test_request_logs_ids_only(self):
        with self.assertLogs("accounts.admin_views", level="INFO") as logs:
            self._admin_client().delete(self._url())
        text = "\n".join(logs.output)
        self.assertIn(f"pat_id={self.legacy.pk}", text)
        self.assertNotIn(self.legacy_raw, text)
        self.assertNotIn(self.legacy.token_hash, text)

    def test_unknown_id_is_404_with_no_row(self):
        r = self._admin_client().delete(self._url(999999))
        self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)
        self.assertFalse(self._rows().exists())

    def test_scoped_token_is_404_and_survives(self):
        r = self._admin_client().delete(self._url(self.scoped.pk))
        self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)
        self.assertTrue(PersonalAccessToken.objects.filter(pk=self.scoped.pk).exists())

    def test_empty_scope_token_is_404_and_survives(self):
        empty, _ = PersonalAccessToken.generate(self.user, "empty-3045", scopes=[])
        self.assertEqual(
            self._admin_client().delete(self._url(empty.pk)).status_code, status.HTTP_404_NOT_FOUND
        )
        self.assertTrue(PersonalAccessToken.objects.filter(pk=empty.pk).exists())

    def test_expired_legacy_token_is_404(self):
        expired, _ = PersonalAccessToken.generate(
            self.user, "expired-3045", expires_at=timezone.now() - timedelta(days=1)
        )
        self.assertEqual(
            self._admin_client().delete(self._url(expired.pk)).status_code,
            status.HTTP_404_NOT_FOUND,
        )

    def test_repeat_revoke_is_404_and_logs_once(self):
        client = self._admin_client()
        self.assertEqual(client.delete(self._url()).status_code, status.HTTP_204_NO_CONTENT)
        self.assertEqual(client.delete(self._url()).status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(self._rows().count(), 1)

    def test_revoked_token_leaves_the_list(self):
        client = self._admin_client()
        client.delete(self._url())
        self.assertEqual(client.get(LIST).json()["count"], 0)

    def test_admin_can_revoke_their_own_legacy_token(self):
        own, _ = PersonalAccessToken.generate(self.admin, "own-3045")
        self.assertEqual(
            self._admin_client().delete(self._url(own.pk)).status_code, status.HTTP_204_NO_CONTENT
        )

    def test_guard_without_a_user_denies(self):
        """Absent-input guard (#1075): the permission chain given no user denies."""
        from rest_framework.test import APIRequestFactory

        from accounts.admin_views import AdminLegacyTokenRevokeView

        request = APIRequestFactory().delete(self._url())
        response = AdminLegacyTokenRevokeView.as_view()(request, pk=self.legacy.pk)
        self.assertIn(response.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))
        self.assertTrue(PersonalAccessToken.objects.filter(pk=self.legacy.pk).exists())


class AdminLegacyTokenRevokeRaceTests(TransactionTestCase):
    """Two simultaneous revokes of one token: one 204, one 404, one log row (#3045)."""

    def setUp(self):
        from django.db import connection

        if connection.vendor == "sqlite":
            self.skipTest("SQLite has no SELECT FOR UPDATE or concurrent writes; needs PostgreSQL.")
        self.admin = User.objects.create_user(username="race_admin_3045", password=PW)
        User.objects.filter(pk=self.admin.pk).update(is_site_admin=True)
        self.admin.refresh_from_db()
        owner = User.objects.create_user(username="race_owner_3045", password=PW)
        self.token, _ = PersonalAccessToken.generate(owner, "race-3045")

    def test_concurrent_revokes_yield_one_success(self):
        import threading

        from django.db import connections

        from accounts.models import AdminActionLog

        results = []
        barrier = threading.Barrier(2)

        def attempt():
            client = APIClient()
            client.force_authenticate(self.admin)
            try:
                barrier.wait()
                results.append(client.delete(f"{LIST}{self.token.pk}/").status_code)
            finally:
                connections.close_all()

        threads = [threading.Thread(target=attempt) for _ in range(2)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(sorted(results), [status.HTTP_204_NO_CONTENT, status.HTTP_404_NOT_FOUND])
        self.assertEqual(
            AdminActionLog.objects.filter(action=AdminActionLog.Action.LEGACY_TOKEN_REVOKED).count(), 1
        )
