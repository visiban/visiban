"""``/api/v1/boards/{id}/webhooks/`` access, validation and lifecycle (#863)."""

from datetime import timedelta
from unittest.mock import patch

from django.core.cache import cache
from django.db import connection
from django.test import TestCase, override_settings
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import PersonalAccessToken
from boards.models import BoardEvent, BoardEventPruneMark
from groups.models import Group, GroupMembership
from visiban import crypto
from webhooks import dispatch
from webhooks.models import SUBSCRIBABLE_EVENT_TYPES, WebhookDispatcherState, WebhookSubscription
from webhooks.views import WebhookConfigThrottle, WebhookTestThrottle

from .base import (
    ENABLED,
    HOOK_URL,
    _make_board,
    _make_membership,
    _make_user,
    admin_and_board,
    make_subscription,
    prune,
    resolving,
)


def _url(board_id, suffix=""):
    return f"/api/v1/boards/{board_id}/webhooks/{suffix}"


class WebhookApiBase(TestCase):
    def setUp(self):
        cache.clear()
        self.admin, self.board = admin_and_board()
        self.client = APIClient()
        self.client.force_login(self.admin)

    def create(self, client=None, **body):
        body.setdefault("url", HOOK_URL)
        with resolving():
            return (client or self.client).post(_url(self.board.pk), body, format="json")


@ENABLED
class AccessTests(WebhookApiBase):
    def test_admin_crud_round_trip(self):
        r = self.create(name="Deploys", event_types=["card.moved"])
        self.assertEqual(r.status_code, 201, r.content)
        sid = r.data["id"]
        self.assertEqual(r.data["event_types"], ["card.moved"])
        self.assertEqual(self.client.get(_url(self.board.pk)).data[0]["id"], sid)
        self.assertEqual(self.client.get(_url(self.board.pk, f"{sid}/")).data["name"], "Deploys")
        r = self.client.patch(_url(self.board.pk, f"{sid}/"), {"name": "Renamed"}, format="json")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.data["name"], "Renamed")
        r = self.client.post(_url(self.board.pk, f"{sid}/disable/"))
        self.assertEqual((r.status_code, r.data["enabled"], r.data["disabled_reason"]), (200, False, "manual"))
        self.assertEqual(self.client.delete(_url(self.board.pk, f"{sid}/")).status_code, 204)
        self.assertFalse(WebhookSubscription.objects.exists())

    def test_put_is_not_routed(self):
        sub = make_subscription(self.board, self.admin)
        self.assertEqual(self.client.put(_url(self.board.pk, f"{sub.pk}/"), {}, format="json").status_code, 405)

    def test_roles_below_admin_get_403(self):
        sub = make_subscription(self.board, self.admin)
        for role in ("member", "collaborator", "viewer"):
            user = _make_user()
            _make_membership(self.board, user, role)
            c = APIClient()
            c.force_login(user)
            with self.subTest(role=role):
                self.assertEqual(c.get(_url(self.board.pk)).status_code, 403)
                self.assertEqual(c.get(_url(self.board.pk, "status/")).status_code, 403)
                self.assertEqual(c.post(_url(self.board.pk), {"url": HOOK_URL}, format="json").status_code, 403)
                self.assertEqual(c.delete(_url(self.board.pk, f"{sub.pk}/")).status_code, 403)
                self.assertEqual(c.post(_url(self.board.pk, f"{sub.pk}/test/")).status_code, 403)

    def test_non_member_gets_404(self):
        c = APIClient()
        c.force_login(_make_user())
        self.assertEqual(c.get(_url(self.board.pk)).status_code, 404)
        self.assertEqual(c.get(_url(self.board.pk, "status/")).status_code, 404)
        self.assertEqual(c.post(_url(self.board.pk), {"url": HOOK_URL}, format="json").status_code, 404)

    def test_anonymous_is_refused(self):
        self.assertIn(APIClient().get(_url(self.board.pk)).status_code, (401, 403))

    def test_subscription_from_another_board_is_404(self):
        other_admin, other_board = admin_and_board("Other board")
        foreign = make_subscription(other_board, other_admin)
        for method, suffix in [
            ("get", f"{foreign.pk}/"),
            ("patch", f"{foreign.pk}/"),
            ("delete", f"{foreign.pk}/"),
            ("post", f"{foreign.pk}/disable/"),
            ("post", f"{foreign.pk}/rotate/"),
            ("post", f"{foreign.pk}/test/"),
            ("post", f"{foreign.pk}/reenable/"),
        ]:
            with self.subTest(method=method, suffix=suffix):
                r = getattr(self.client, method)(_url(self.board.pk, suffix), {}, format="json")
                self.assertEqual(r.status_code, 404)
        foreign.refresh_from_db()
        self.assertTrue(foreign.enabled)

    def test_site_admin_with_all_content_access_may_manage(self):
        site = _make_user(can_access_all_content=True)
        c = APIClient()
        c.force_login(site)
        self.assertEqual(c.get(_url(self.board.pk)).status_code, 200)

    def test_group_inherited_admin_may_manage(self):
        group = Group.objects.create(name="G", owner=self.admin)
        self.board.group = group
        self.board.save(update_fields=["group"])
        gadmin = _make_user()
        GroupMembership.objects.create(group=group, user=gadmin, role="admin")
        c = APIClient()
        c.force_login(gadmin)
        self.assertEqual(c.get(_url(self.board.pk)).status_code, 200)


class FeatureGateTests(WebhookApiBase):
    @override_settings(WEBHOOKS_ENABLED=False)
    def test_feature_off_refuses_everything_but_status(self):
        sub = make_subscription(self.board, self.admin)
        r = self.client.get(_url(self.board.pk, "status/"))
        self.assertEqual(r.status_code, 200)
        self.assertFalse(r.data["enabled"])
        for method, suffix in [("get", ""), ("post", ""), ("get", f"{sub.pk}/"), ("delete", f"{sub.pk}/"), ("post", f"{sub.pk}/test/")]:
            with self.subTest(method=method, suffix=suffix):
                r = getattr(self.client, method)(_url(self.board.pk, suffix), {"url": HOOK_URL}, format="json")
                self.assertEqual(r.status_code, 403)
                self.assertEqual(r.data["code"], "webhooks_disabled")

    @override_settings(WEBHOOKS_ENABLED=True, DEMO_MODE=True)
    def test_demo_mode_counts_as_off(self):
        self.assertFalse(self.client.get(_url(self.board.pk, "status/")).data["enabled"])
        self.assertFalse(dispatch.webhooks_enabled())

    @ENABLED
    def test_status_reports_dispatcher_heartbeat_and_event_types(self):
        r = self.client.get(_url(self.board.pk, "status/"))
        self.assertEqual(r.data["enabled"], True)
        self.assertIsNone(r.data["dispatcher_last_run_at"])
        self.assertTrue(r.data["dispatcher_stale"])
        self.assertEqual(r.data["subscribable_event_types"], list(SUBSCRIBABLE_EVENT_TYPES))
        self.assertEqual((r.data["disable_after_failures"], r.data["test_timeout_seconds"]), (20, 10.0))
        for excluded in ("board.star_changed", "saved_filter.created", "share_link.updated", "ping", "board.deleted"):
            self.assertNotIn(excluded, r.data["subscribable_event_types"])
        self.assertIn("card.moved", r.data["subscribable_event_types"])
        dispatch.run_once()
        r = self.client.get(_url(self.board.pk, "status/"))
        self.assertIsNotNone(r.data["dispatcher_last_run_at"])
        self.assertFalse(r.data["dispatcher_stale"])
        self.assertEqual(WebhookDispatcherState.objects.count(), 1)


@ENABLED
class SessionRequiredTests(WebhookApiBase):
    def setUp(self):
        super().setUp()
        self.sub = make_subscription(self.board, self.admin)
        _, raw = PersonalAccessToken.generate(self.admin, "t-863")
        self.pat = APIClient()
        self.pat.credentials(HTTP_AUTHORIZATION=f"Token {raw}")

    def test_pat_refused_on_session_only_actions(self):
        cases = [
            ("post", "", {"url": HOOK_URL}),
            ("patch", f"{self.sub.pk}/", {"url": HOOK_URL}),
            ("post", f"{self.sub.pk}/reenable/", {}),
            ("post", f"{self.sub.pk}/rotate/", {}),
            ("post", f"{self.sub.pk}/test/", {}),
        ]
        before = WebhookSubscription.objects.get(pk=self.sub.pk)
        for method, suffix, body in cases:
            with self.subTest(method=method, suffix=suffix), resolving():
                r = getattr(self.pat, method)(_url(self.board.pk, suffix), body, format="json")
                self.assertEqual(r.status_code, 403, r.content)
                self.assertEqual(r.data["code"], "session_required")
        after = WebhookSubscription.objects.get(pk=self.sub.pk)
        self.assertEqual(before.secret_encrypted, after.secret_encrypted)
        self.assertEqual(before.url_encrypted, after.url_encrypted)

    def test_pat_allowed_on_read_and_narrowing_actions(self):
        self.assertEqual(self.pat.get(_url(self.board.pk)).status_code, 200)
        self.assertEqual(self.pat.get(_url(self.board.pk, f"{self.sub.pk}/")).status_code, 200)
        r = self.pat.patch(_url(self.board.pk, f"{self.sub.pk}/"), {"name": "x", "event_types": ["card.created"]}, format="json")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(self.pat.post(_url(self.board.pk, f"{self.sub.pk}/disable/")).status_code, 200)
        self.assertEqual(self.pat.delete(_url(self.board.pk, f"{self.sub.pk}/")).status_code, 204)

    def test_force_authenticate_is_not_a_session(self):
        c = APIClient()
        c.force_authenticate(self.admin)
        r = c.post(_url(self.board.pk, f"{self.sub.pk}/rotate/"))
        self.assertEqual(r.data["code"], "session_required")


@ENABLED
class CreateTests(WebhookApiBase):
    def test_create_returns_url_and_secret_once_with_no_store(self):
        BoardEvent.objects.create(board_id=self.board.pk, event="card.created", data={})
        latest = BoardEvent.objects.create(board_id=self.board.pk, event="card.created", data={})
        r = self.create(name="n")
        self.assertEqual(r.status_code, 201)
        self.assertEqual(r["Cache-Control"], "no-store")
        self.assertEqual(r.data["url"], HOOK_URL)
        self.assertTrue(r.data["secret"].startswith("whsec_"))
        self.assertGreaterEqual(len(r.data["secret"]), 40)
        self.assertEqual(r.data["url_display"], "hooks.example.com/…/=abc")
        self.assertEqual(r.data["url_host"], "hooks.example.com")
        self.assertEqual(r.data["configured_by"]["id"], self.admin.pk)
        self.assertEqual(r.data["created_by"]["id"], self.admin.pk)
        # is_site_admin is the one field added over BoardUserSerializer (#2068).
        self.assertEqual(
            set(r.data["configured_by"]), {"id", "username", "display_name", "avatar_url", "is_site_admin"}
        )
        self.assertEqual(set(r.data["created_by"]), set(r.data["configured_by"]))
        self.assertIs(r.data["created_by"]["is_site_admin"], False)
        # D5: starts at the board's newest event.
        self.assertEqual(r.data["last_delivered_event_id"], latest.pk)
        sub = WebhookSubscription.objects.get()
        self.assertNotIn("s3cr3tpath", sub.url_encrypted)
        self.assertNotIn(r.data["secret"], sub.secret_encrypted)
        self.assertEqual(sub.get_url(), HOOK_URL)
        self.assertEqual(sub.get_secret(), r.data["secret"])

    def test_create_on_empty_board_is_not_expired_by_its_first_event(self):
        # Cursor 0 and nothing pruned: not expired. Still "never scanned", so
        # it keeps its place at the front of the dispatch order.
        self.create(name="n")
        sub = WebhookSubscription.objects.get()
        self.assertEqual(sub.cursor, 0)
        self.assertIsNone(sub.last_scanned_at)
        BoardEvent.objects.create(board_id=self.board.pk, event="card.created", data={})
        self.assertFalse(dispatch.cursor_expired(sub))

    def test_create_on_a_fully_pruned_board_starts_at_the_prune_mark(self):
        # Every event pruned: the newest surviving id is gone, so a cursor of
        # 0 would sit below the mark and be expired at once (#2058).
        e1, e2 = (BoardEvent.objects.create(board_id=self.board.pk, event="card.created", data={}) for _ in range(2))
        prune(e1, e2)
        r = self.create(name="n")
        self.assertEqual(r.data["last_delivered_event_id"], e2.pk)
        self.assertFalse(dispatch.cursor_expired(WebhookSubscription.objects.get()))

    def test_url_and_secret_never_returned_after_create(self):
        sid = self.create().data["id"]
        for r in (
            self.client.get(_url(self.board.pk)),
            self.client.get(_url(self.board.pk, f"{sid}/")),
            self.client.patch(_url(self.board.pk, f"{sid}/"), {"name": "z"}, format="json"),
            self.client.post(_url(self.board.pk, f"{sid}/disable/")),
        ):
            body = r.content.decode()
            self.assertNotIn("s3cr3tpath", body)
            self.assertNotIn("whsec_", body)
            self.assertNotIn('"secret"', body)

    def test_empty_board_cursor_is_zero(self):
        self.assertEqual(self.create().data["last_delivered_event_id"], 0)

    def test_invalid_url_codes(self):
        for url, reason in [
            ("ftp://x.example/", "format"),
            ("https://user:pw@hooks.example.com/", "creds"),
            ("not a url", "format"),
            ("https://hooks.example.com:0/", "format"),
            ("http://hooks.example.com/", "http"),
        ]:
            with self.subTest(url=url):
                r = self.create(url=url)
                self.assertEqual(r.status_code, 400)
                self.assertEqual(r.data, {"code": "invalid_url", "reason": reason, "detail": r.data["detail"]})
                self.assertIsInstance(r.data["code"], str)
        r = self.client.post(_url(self.board.pk), {"name": "no url"}, format="json")
        self.assertEqual(r.data["code"], "invalid_url")
        r = self.client.post(_url(self.board.pk), {"url": 5}, format="json")
        self.assertEqual(r.data["code"], "invalid_url")

    def test_url_not_allowed_is_one_neutral_code(self):
        details = set()
        for addrs in (("10.0.0.1",), ("127.0.0.1",), ("169.254.169.254",), ("93.184.216.34", "192.168.0.1"), ()):
            with self.subTest(addrs=addrs), patch("visiban.egress._resolve", return_value=[__import__("ipaddress").ip_address(a) for a in addrs]):
                r = self.client.post(_url(self.board.pk), {"url": "https://internal.example.com/"}, format="json")
                self.assertEqual(r.status_code, 400)
                self.assertEqual(r.data["code"], "url_not_allowed")
                details.add(r.data["detail"])
        with patch("visiban.egress._resolve", side_effect=OSError("nxdomain internal.example.com")):
            r = self.client.post(_url(self.board.pk), {"url": "https://internal.example.com/"}, format="json")
            self.assertEqual(r.data["code"], "url_not_allowed")
            details.add(r.data["detail"])
        self.assertEqual(len(details), 1)
        detail = details.pop()
        self.assertEqual(detail, "Visiban can't send to this address. If it should be allowed, ask your Visiban operator.")
        for addr in ("10.0.0.1", "127.0.0.1", "169.254", "192.168"):
            self.assertNotIn(addr, detail)
        self.assertFalse(WebhookSubscription.objects.exists())

    def test_http_needs_allowlist(self):
        r = self.create(url="http://hooks.example.com/x")
        self.assertEqual((r.data["code"], r.data["reason"]), ("invalid_url", "http"))
        with override_settings(WEBHOOK_ALLOWED_PRIVATE_TARGETS="n8n.lan"):
            r = self.create(url="http://hooks.example.com/x")
            self.assertEqual(r.data["code"], "url_not_allowed")
            with resolving("192.168.1.5"):
                r = self.client.post(_url(self.board.pk), {"url": "http://n8n.lan:5678/hook"}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(r.data["url_display"], "n8n.lan/…/hook")

    def test_invalid_event_types(self):
        for value in [["board.star_changed"], ["saved_filter.created"], ["share_link.updated"], ["ping"], ["board.deleted"], ["nope"], "card.moved", [1], ["card.moved", "card.moved"], None]:
            with self.subTest(value=value):
                r = self.create(event_types=value)
                self.assertEqual(r.status_code, 400, r.content)
                self.assertEqual(r.data["code"], "invalid_event_types")

    def test_non_object_body(self):
        r = self.client.post(_url(self.board.pk), [1, 2], format="json")
        self.assertEqual(r.status_code, 400)

    @override_settings(WEBHOOK_MAX_PER_BOARD=2)
    def test_limit_per_board(self):
        self.assertEqual(self.create().status_code, 201)
        self.assertEqual(self.create().status_code, 201)
        r = self.create()
        self.assertEqual((r.status_code, r.data["code"]), (400, "limit_reached"))

    @override_settings(WEBHOOK_MAX_PER_USER=1)
    def test_limit_per_user(self):
        self.assertEqual(self.create().status_code, 201)
        _, board2 = admin_and_board("Second")
        _make_membership(board2, self.admin, "admin")
        with resolving():
            r = self.client.post(_url(board2.pk), {"url": HOOK_URL}, format="json")
        self.assertEqual(r.data["code"], "limit_reached")

    @override_settings(WEBHOOK_MAX_TOTAL=1)
    def test_limit_total(self):
        other_admin, other = admin_and_board("Elsewhere")
        make_subscription(other, other_admin)
        self.assertEqual(self.create().data["code"], "limit_reached")

    def test_create_is_throttled(self):
        with patch.dict(WebhookConfigThrottle.THROTTLE_RATES, {"webhook_config": "1/hour"}):
            self.assertEqual(self.create().status_code, 201)
            self.assertEqual(self.create().status_code, 429)


@ENABLED
class SiteAdminFlagTests(WebhookApiBase):
    """``created_by`` / ``configured_by`` carry ``is_site_admin`` (#2068)."""

    def test_site_admin_creator_and_owner_flagged_on_list_and_detail(self):
        site_admin = _make_user()
        site_admin.is_site_admin = True
        site_admin.save(update_fields=["is_site_admin"])
        sub = make_subscription(self.board, site_admin)
        WebhookSubscription.objects.filter(pk=sub.pk).update(configured_by=self.admin)
        listed = self.client.get(_url(self.board.pk)).data[0]
        detail = self.client.get(_url(self.board.pk, f"{sub.pk}/")).data
        for body in (listed, detail):
            self.assertIs(body["created_by"]["is_site_admin"], True)
            self.assertIs(body["configured_by"]["is_site_admin"], False)

    def test_flag_is_not_added_to_board_user_serializer(self):
        from accounts.serializers import BoardUserSerializer

        self.assertNotIn("is_site_admin", BoardUserSerializer(self.admin).data)


@ENABLED
class UpdateTests(WebhookApiBase):
    def test_url_change_revalidates_and_restamps_owner(self):
        sub = make_subscription(self.board, self.admin)
        other = _make_user()
        _make_membership(self.board, other, "admin")
        c = APIClient()
        c.force_login(other)
        with resolving("10.0.0.9"):
            r = c.patch(_url(self.board.pk, f"{sub.pk}/"), {"url": "https://new.example.com/h"}, format="json")
        self.assertEqual(r.data["code"], "url_not_allowed")
        with resolving():
            r = c.patch(_url(self.board.pk, f"{sub.pk}/"), {"url": "https://new.example.com/h"}, format="json")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.data["configured_by"]["id"], other.pk)
        self.assertEqual(r.data["created_by"]["id"], self.admin.pk)
        self.assertEqual(r.data["url_host"], "new.example.com")
        self.assertNotIn("url", r.data)

    def test_rename_does_not_restamp_owner(self):
        sub = make_subscription(self.board, self.admin)
        other = _make_user()
        _make_membership(self.board, other, "admin")
        c = APIClient()
        c.force_login(other)
        r = c.patch(_url(self.board.pk, f"{sub.pk}/"), {"name": "x", "event_types": []}, format="json")
        self.assertEqual(r.data["configured_by"]["id"], self.admin.pk)


@ENABLED
class UrlChangeFailureStateTests(WebhookApiBase):
    """A new URL starts with a clean failure state (#3351)."""

    def failing(self, **fields):
        return make_subscription(
            self.board,
            self.admin,
            consecutive_failures=19,
            failing_since=timezone.now() - timedelta(hours=23),
            next_attempt_at=timezone.now() + timedelta(hours=1),
            last_error_code="http_error",
            **fields,
        )

    def patch_sub(self, sub, body):
        with resolving():
            r = self.client.patch(_url(self.board.pk, f"{sub.pk}/"), body, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        sub.refresh_from_db()
        return (sub.consecutive_failures, sub.failing_since, sub.next_attempt_at, sub.last_error_code)

    def test_new_url_resets_the_failure_state(self):
        sub = self.failing()
        self.assertEqual(self.patch_sub(sub, {"url": "https://new.example.com/h"}), (0, None, None, ""))

    def test_resending_the_same_url_resets_too(self):
        sub = self.failing()
        self.assertEqual(self.patch_sub(sub, {"url": sub.get_url()}), (0, None, None, ""))

    def test_url_change_does_not_turn_a_disabled_webhook_on(self):
        sub = self.failing(enabled=False, disabled_reason="failures")
        self.patch_sub(sub, {"url": "https://new.example.com/h"})
        self.assertEqual((sub.enabled, sub.disabled_reason), (False, "failures"))

    def test_patch_without_url_keeps_the_failure_state(self):
        sub = self.failing()
        state = self.patch_sub(sub, {"name": "Renamed"})
        self.assertEqual((state[0], state[3]), (19, "http_error"))
        self.assertIsNotNone(state[2])


@ENABLED
class RotateReenableTestActionTests(WebhookApiBase):
    def test_rotate_returns_new_secret_once_and_invalidates_old(self):
        sub = make_subscription(self.board, self.admin, secret="whsec_old")
        r = self.client.post(_url(self.board.pk, f"{sub.pk}/rotate/"))
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r["Cache-Control"], "no-store")
        self.assertTrue(r.data["secret"].startswith("whsec_"))
        sub.refresh_from_db()
        self.assertEqual(sub.get_secret(), r.data["secret"])
        self.assertNotEqual(sub.get_secret(), "whsec_old")
        self.assertIsNotNone(sub.secret_rotated_at)
        self.assertNotIn("secret", self.client.get(_url(self.board.pk, f"{sub.pk}/")).data)

    def test_reenable_from_cursor_and_latest(self):
        e1 = BoardEvent.objects.create(board_id=self.board.pk, event="card.created", data={})
        sub = make_subscription(self.board, self.admin, cursor=e1.pk)
        dispatch.disable(sub.pk, "failures", notify=False)
        e2 = BoardEvent.objects.create(board_id=self.board.pk, event="card.created", data={})
        r = self.client.post(_url(self.board.pk, f"{sub.pk}/reenable/"), {}, format="json")
        self.assertEqual((r.status_code, r.data["enabled"], r.data["disabled_reason"]), (200, True, None))
        self.assertEqual(r.data["last_delivered_event_id"], e1.pk)
        dispatch.disable(sub.pk, "manual", notify=False)
        r = self.client.post(_url(self.board.pk, f"{sub.pk}/reenable/"), {"resume_from": "latest"}, format="json")
        self.assertEqual(r.data["last_delivered_event_id"], e2.pk)
        r = self.client.post(_url(self.board.pk, f"{sub.pk}/reenable/"), {"resume_from": "bogus"}, format="json")
        self.assertEqual(r.status_code, 400)

    def _event(self):
        return BoardEvent.objects.create(board_id=self.board.pk, event="card.created", data={})

    def _reenable(self, sub, resume_from):
        return self.client.post(_url(self.board.pk, f"{sub.pk}/reenable/"), {"resume_from": resume_from}, format="json")

    def test_reenable_cursor_expired_is_409_and_latest_works(self):
        e1 = self._event()
        sub = make_subscription(self.board, self.admin, cursor=e1.pk)
        dispatch.disable(sub.pk, "manual", notify=False)
        e2 = self._event()
        prune(e1, e2)
        e3 = self._event()
        r = self._reenable(sub, "cursor")
        self.assertEqual((r.status_code, r.data["code"]), (409, "cursor_expired"))
        self.assertEqual(
            r.data["detail"],
            "Events after the point where this webhook stopped were removed by history cleanup. "
            "Re-enable with resume_from: latest.",
        )
        sub.refresh_from_db()
        self.assertFalse(sub.enabled)
        r = self._reenable(sub, "latest")
        self.assertEqual((r.status_code, r.data["last_delivered_event_id"]), (200, e3.pk))

    def test_reenable_from_cursor_is_200_when_only_events_it_would_not_get_were_pruned(self):
        # #2079: an unsubscribed type, another user's star and an admin-only
        # row. Nothing it could have delivered is gone, so `cursor` still works
        # and nobody is pushed to `latest`, which would skip the retained e3.
        e1 = self._event()
        sub = make_subscription(self.board, self.admin, cursor=e1.pk, event_types=["card.created"])
        dispatch.disable(sub.pk, "manual", notify=False)
        rows = [
            BoardEvent.objects.create(board_id=self.board.pk, event="card.moved", data={}),
            BoardEvent.objects.create(board_id=self.board.pk, event="board.star_changed", data={}, actor_id=self.admin.pk),
            BoardEvent.objects.create(board_id=self.board.pk, event="share_link.updated", data={}),
        ]
        prune(e1, *rows)
        e3 = self._event()
        r = self._reenable(sub, "cursor")
        self.assertEqual((r.status_code, r.data["enabled"], r.data["last_delivered_event_id"]), (200, True, e1.pk))
        self.assertGreater(e3.pk, e1.pk)

    def _assert_floor_above_cursor_zero(self):
        # An empty table can hand out id 1, whose floor is 0: the test would
        # then pass whether or not the webhook path counts the floor.
        self.assertGreater(BoardEventPruneMark.objects.get(board_id=self.board.pk).unrecorded_floor, 0)

    def _another_boards_event(self):
        _, other = admin_and_board("Other reenable board")
        return BoardEvent.objects.create(board_id=other.pk, event="card.created", data={})

    def test_reenable_cursor_zero_is_200_when_only_an_unsubscribed_type_was_pruned(self):
        # #2079: the first prune's floor is above cursor 0, and must not push an
        # admin to `latest` for an event this webhook could never have received.
        sub = make_subscription(self.board, self.admin, cursor=0, event_types=["card.created"])
        dispatch.disable(sub.pk, "manual", notify=False)
        self._another_boards_event()
        prune(BoardEvent.objects.create(board_id=self.board.pk, event="card.moved", data={}))
        self._assert_floor_above_cursor_zero()
        self._event()
        r = self._reenable(sub, "cursor")
        self.assertEqual((r.status_code, r.data["enabled"], r.data["last_delivered_event_id"]), (200, True, 0))

    def test_reenable_cursor_zero_is_200_when_only_per_user_and_admin_only_rows_were_pruned(self):
        sub = make_subscription(self.board, self.admin, cursor=0)
        dispatch.disable(sub.pk, "manual", notify=False)
        self._another_boards_event()
        prune(
            BoardEvent.objects.create(board_id=self.board.pk, event="board.star_changed", data={}, actor_id=self.admin.pk),
            BoardEvent.objects.create(board_id=self.board.pk, event="share_link.updated", data={}),
        )
        self._assert_floor_above_cursor_zero()
        r = self._reenable(sub, "cursor")
        self.assertEqual((r.status_code, r.data["enabled"], r.data["last_delivered_event_id"]), (200, True, 0))

    def test_reenable_cursor_zero_is_409_when_a_subscribed_type_was_pruned(self):
        sub = make_subscription(self.board, self.admin, cursor=0, event_types=["card.created"])
        dispatch.disable(sub.pk, "manual", notify=False)
        prune(self._event())
        r = self._reenable(sub, "cursor")
        self.assertEqual((r.status_code, r.data["code"]), (409, "cursor_expired"))

    def test_reenable_from_cursor_is_409_when_a_subscribed_type_was_pruned(self):
        e1 = self._event()
        sub = make_subscription(self.board, self.admin, cursor=e1.pk, event_types=["card.created"])
        dispatch.disable(sub.pk, "manual", notify=False)
        prune(e1, self._event())
        r = self._reenable(sub, "cursor")
        self.assertEqual((r.status_code, r.data["code"]), (409, "cursor_expired"))

    def test_latest_starts_past_marks_of_every_type(self):
        # Board-wide on purpose: a later widening of event_types must not find
        # an old mark above a new webhook's cursor.
        e1 = BoardEvent.objects.create(board_id=self.board.pk, event="card.moved", data={})
        prune(e1)
        sub = make_subscription(self.board, self.admin, cursor=e1.pk - 1, event_types=["card.created"])
        dispatch.disable(sub.pk, "manual", notify=False)
        r = self._reenable(sub, "latest")
        self.assertEqual((r.status_code, r.data["last_delivered_event_id"]), (200, e1.pk))
        sub.refresh_from_db()
        WebhookSubscription.objects.filter(pk=sub.pk).update(event_types=["card.moved"])
        sub.refresh_from_db()
        self.assertFalse(dispatch.cursor_expired(sub))

    def test_reenable_from_cursor_is_409_when_every_missed_event_was_pruned(self):
        # No newer row to reveal the gap: the old rule answered 200 here and
        # the lost events went unreported (#2058).
        e1 = self._event()
        sub = make_subscription(self.board, self.admin, cursor=e1.pk)
        dispatch.disable(sub.pk, "failures", notify=False)
        e2 = self._event()
        prune(e1, e2)
        self.assertFalse(BoardEvent.objects.filter(board_id=self.board.pk).exists())
        r = self._reenable(sub, "cursor")
        self.assertEqual((r.status_code, r.data["code"]), (409, "cursor_expired"))

    def test_reenable_from_latest_after_a_full_prune_resumes_at_the_mark(self):
        # The newest surviving id is gone (or below the mark); resuming there
        # would be expired again at once. It resumes at the mark instead.
        e1 = self._event()
        sub = make_subscription(self.board, self.admin, cursor=e1.pk)
        dispatch.disable(sub.pk, "manual", notify=False)
        e2 = self._event()
        prune(e1, e2)
        r = self._reenable(sub, "latest")
        self.assertEqual((r.status_code, r.data["last_delivered_event_id"]), (200, e2.pk))
        sub.refresh_from_db()
        self.assertFalse(dispatch.cursor_expired(sub))

    def test_reenable_cursor_zero_unscanned_for_days_with_nothing_pruned_is_200(self):
        # The false positive: the old rule judged a cursor of 0 by a 23-hour
        # scan gap and refused it although nothing was pruned (#2058).
        sub = make_subscription(self.board, self.admin, cursor=0)
        WebhookSubscription.objects.filter(pk=sub.pk).update(
            last_scanned_at=None, created_at=timezone.now() - timedelta(days=2)
        )
        dispatch.disable(sub.pk, "manual", notify=False)
        self._event()
        r = self._reenable(sub, "cursor")
        self.assertEqual((r.status_code, r.data["enabled"], r.data["last_delivered_event_id"]), (200, True, 0))

    def test_reenable_idle_cursor_whose_own_row_was_pruned_is_200(self):
        e1 = self._event()
        sub = make_subscription(self.board, self.admin, cursor=e1.pk)
        WebhookSubscription.objects.filter(pk=sub.pk).update(last_scanned_at=timezone.now() - timedelta(days=40))
        dispatch.disable(sub.pk, "manual", notify=False)
        prune(e1)
        self._event()
        r = self._reenable(sub, "cursor")
        self.assertEqual((r.status_code, r.data["last_delivered_event_id"]), (200, e1.pk))

    def test_reenable_on_an_enabled_webhook_leaves_an_expired_cursor_for_the_dispatcher(self):
        # On a webhook that is already on, reenable validates nothing and
        # ignores resume_from; the gap stays visible to the next run.
        e1 = self._event()
        sub = make_subscription(self.board, self.admin, cursor=e1.pk)
        stale = timezone.now() - timedelta(days=2)
        WebhookSubscription.objects.filter(pk=sub.pk).update(last_scanned_at=stale)
        e2 = self._event()
        prune(e1, e2)
        self._event()
        sub.refresh_from_db()
        self.assertTrue(dispatch.cursor_expired(sub))
        r = self.client.post(_url(self.board.pk, f"{sub.pk}/reenable/"), {}, format="json")
        self.assertEqual(r.status_code, 200)
        sub.refresh_from_db()
        self.assertEqual((sub.cursor, sub.last_scanned_at), (e1.pk, stale))
        self.assertTrue(dispatch.cursor_expired(sub))

    def test_reenable_restamps_owner(self):
        sub = make_subscription(self.board, self.admin)
        dispatch.disable(sub.pk, "creator_lost_access", notify=False)
        other = _make_user()
        _make_membership(self.board, other, "admin")
        c = APIClient()
        c.force_login(other)
        r = c.post(_url(self.board.pk, f"{sub.pk}/reenable/"), {"current_password": "pass"}, format="json")
        self.assertEqual(r.data["configured_by"]["id"], other.pk)

    def test_reenable_refused_when_secret_unreadable(self):
        sub = make_subscription(self.board, self.admin)
        dispatch.disable(sub.pk, "secret_unavailable", notify=False)
        # Written under another key (fingerprint mismatch), as after a key rotation.
        WebhookSubscription.objects.filter(pk=sub.pk).update(url_encrypted="v1:00000000:token")
        r = self.client.post(_url(self.board.pk, f"{sub.pk}/reenable/"), {}, format="json")
        self.assertEqual((r.status_code, r.data["code"]), (409, "secret_unavailable"))

    def test_send_test_reports_outcome_without_touching_state(self):
        sub = make_subscription(self.board, self.admin)
        with patch("visiban.egress.guarded_post", return_value=204) as post:
            r = self.client.post(_url(self.board.pk, f"{sub.pk}/test/"))
        self.assertEqual(set(r.data), {"ok", "code", "status_code", "latency_ms"})
        self.assertEqual((r.data["ok"], r.data["code"], r.data["status_code"]), (True, None, 204))
        self.assertIsInstance(r.data["latency_ms"], int)
        body = post.call_args.args[1]
        headers = post.call_args.args[2]
        self.assertIn(b'"event":"webhook.test"', body)
        self.assertIn(b'"id":0', body)
        self.assertEqual(headers["X-Visiban-Event-Id"], "0")
        with patch("visiban.egress.guarded_post", return_value=500):
            r = self.client.post(_url(self.board.pk, f"{sub.pk}/test/"))
        self.assertEqual((r.data["ok"], r.data["code"], r.data["status_code"]), (False, "http_error", 500))
        self.assertIsInstance(r.data["latency_ms"], int)
        from visiban.egress import EgressError

        with patch("visiban.egress.guarded_post", side_effect=EgressError("timeout")):
            r = self.client.post(_url(self.board.pk, f"{sub.pk}/test/"))
        self.assertEqual(r.data, {"ok": False, "code": "timeout", "status_code": None, "latency_ms": None})
        sub.refresh_from_db()
        self.assertEqual((sub.consecutive_failures, sub.last_error_code, sub.cursor), (0, "", 0))

    def test_send_test_rejects_private_target_at_send_time(self):
        sub = make_subscription(self.board, self.admin)
        with resolving("127.0.0.1"):
            r = self.client.post(_url(self.board.pk, f"{sub.pk}/test/"))
        self.assertEqual(r.data, {"ok": False, "code": "connection_failed", "status_code": None, "latency_ms": None})

    def test_send_test_is_throttled(self):
        sub = make_subscription(self.board, self.admin)
        with patch.dict(WebhookTestThrottle.THROTTLE_RATES, {"webhook_test": "1/hour"}), patch(
            "visiban.egress.guarded_post", return_value=200
        ):
            self.assertEqual(self.client.post(_url(self.board.pk, f"{sub.pk}/test/")).status_code, 200)
            self.assertEqual(self.client.post(_url(self.board.pk, f"{sub.pk}/test/")).status_code, 429)

    def test_secret_unreadable_test_reports_code(self):
        sub = make_subscription(self.board, self.admin)
        WebhookSubscription.objects.filter(pk=sub.pk).update(secret_encrypted="v1:00000000:garbage")
        r = self.client.post(_url(self.board.pk, f"{sub.pk}/test/"))
        self.assertEqual(r.data["code"], "secret_unavailable")
        self.assertFalse(crypto.secret_is_decryptable("v1:00000000:garbage", info=crypto.WEBHOOK_SECRET_INFO))


@ENABLED
class BoardDeletionTests(WebhookApiBase):
    def test_board_delete_cascades(self):
        make_subscription(self.board, self.admin)
        self.board.delete()
        self.assertFalse(WebhookSubscription.objects.exists())


class SeparateBoardFixtureTests(TestCase):
    def test_make_board_helper_is_admin(self):
        u = _make_user()
        b = _make_board(u)
        self.assertEqual(b.memberships.get(user=u).role, "admin")


@ENABLED
class NeutralRefusalTests(WebhookApiBase):
    """Every address refusal: same status, same body, same timing (#863 follow-up spec)."""

    def _refuse(self, url, addrs=None, side_effect=None):
        import ipaddress as _ip

        kwargs = {"side_effect": side_effect} if side_effect else {"return_value": [_ip.ip_address(a) for a in addrs or ()]}
        with patch("visiban.egress._resolve", **kwargs), patch("webhooks.serializers._sleep") as sleep, patch(
            "webhooks.serializers.time.monotonic", side_effect=[100.0, 100.05]
        ):
            r = self.client.post(_url(self.board.pk), {"url": url}, format="json")
        return r, sleep

    @override_settings(WEBHOOK_REFUSAL_FLOOR_SECONDS=None, WEBHOOK_CONNECT_TIMEOUT_SECONDS=3)
    def test_every_rule_answers_identically_and_waits_for_the_same_floor(self):
        cases = [
            ("https://10.0.0.1/hook", None, None),  # private literal, no DNS
            ("https://169.254.169.254/latest", None, None),  # metadata literal
            ("https://[::1]/x", None, None),  # loopback literal
            ("https://internal.example.com/", ["192.168.0.9"], None),  # resolves to private
            ("https://meta.example.com/", ["169.254.169.254"], None),  # resolves to metadata
            ("https://nx.example.com/", None, OSError("nxdomain")),  # does not resolve
        ]
        bodies = set()
        for url, addrs, err in cases:
            with self.subTest(url=url):
                r, sleep = self._refuse(url, addrs, err)
                self.assertEqual(r.status_code, 400)
                bodies.add(r.content)
                # The refusal is held until the same floor (the DNS deadline).
                sleep.assert_called_once()
                self.assertAlmostEqual(sleep.call_args.args[0], 3 - 0.05, places=3)
        self.assertEqual(len(bodies), 1)
        self.assertNotIn(b"10.0.0.1", bodies.pop())

    def test_input_shape_errors_answer_at_once(self):
        with patch("webhooks.serializers._sleep") as sleep:
            r = self.client.post(_url(self.board.pk), {"url": "https://u:p@hooks.example.com/"}, format="json")
        self.assertEqual(r.data["reason"], "creds")
        sleep.assert_not_called()


@ENABLED
class ReportedCursorTests(WebhookApiBase):
    """``last_delivered_event_id`` is a position on the webhook's own feed (#2135).

    The stored ``cursor`` stays board-wide (it drives delivery); the API reports
    the highest position at or below it that the webhook reader, and so every
    board admin, may see.
    """

    def setUp(self):
        super().setUp()
        self.member = _make_user(email="reported-cursor-member@example.com")
        _make_membership(self.board, self.member, "member")

    def _event(self, name="card.created", **kw):
        return BoardEvent.objects.create(board_id=self.board.pk, event=name, data={}, **kw)

    def _members_star(self):
        # Per-user: shown on the member's own feed only.
        return self._event("board.star_changed", actor_id=self.member.pk)

    def _admin_feed_ids(self):
        r = self.client.get(f"/api/v1/boards/{self.board.pk}/events/")
        self.assertEqual(r.status_code, 200)
        return {row["id"] for row in r.data["results"]}

    def test_create_reports_the_newest_row_on_the_webhooks_feed(self):
        public = self._event()
        star = self._members_star()
        r = self.create(name="n")
        self.assertEqual(r.status_code, 201)
        self.assertEqual(r.data["last_delivered_event_id"], public.pk)
        self.assertIn(r.data["last_delivered_event_id"], self._admin_feed_ids())
        # Stored value unchanged: board-wide, so delivery starts where it did.
        self.assertEqual(WebhookSubscription.objects.get().cursor, star.pk)

    def test_create_reports_past_no_admin_only_row_either(self):
        public = self._event()
        self._event("share_link.updated")
        self.assertEqual(self.create(name="n").data["last_delivered_event_id"], public.pk)

    def test_create_with_only_rows_the_webhook_never_reads_reports_zero(self):
        self._members_star()
        self.assertEqual(self.create(name="n").data["last_delivered_event_id"], 0)

    def test_reenable_latest_reports_the_newest_row_on_the_webhooks_feed(self):
        e1 = self._event()
        sub = make_subscription(self.board, self.admin, cursor=e1.pk)
        dispatch.disable(sub.pk, "manual", notify=False)
        e2 = self._event()
        star = self._members_star()
        r = self.client.post(_url(self.board.pk, f"{sub.pk}/reenable/"), {"resume_from": "latest"}, format="json")
        self.assertEqual((r.status_code, r.data["last_delivered_event_id"]), (200, e2.pk))
        sub.refresh_from_db()
        self.assertEqual(sub.cursor, star.pk)

    def test_reenable_from_cursor_reports_below_a_stored_per_user_position(self):
        e1 = self._event()
        star = self._members_star()
        sub = make_subscription(self.board, self.admin, cursor=star.pk)
        dispatch.disable(sub.pk, "manual", notify=False)
        r = self.client.post(_url(self.board.pk, f"{sub.pk}/reenable/"), {}, format="json")
        self.assertEqual((r.status_code, r.data["last_delivered_event_id"]), (200, e1.pk))
        sub.refresh_from_db()
        self.assertEqual(sub.cursor, star.pk)

    def test_every_read_agrees(self):
        # Between e1 and the stored cursor: an admin-only row and another user's
        # per-user row. Neither is on the webhook reader's feed, so every read,
        # the list annotation included, stays at e1.
        e1 = self._event()
        admin_only = self._event("share_link.updated")
        star = self._members_star()
        self.assertLess(admin_only.pk, star.pk)
        sub = make_subscription(self.board, self.admin, cursor=star.pk)
        reads = {
            "list": self.client.get(_url(self.board.pk)).data[0],
            "retrieve": self.client.get(_url(self.board.pk, f"{sub.pk}/")).data,
            "update": self.client.patch(_url(self.board.pk, f"{sub.pk}/"), {"name": "z"}, format="json").data,
            "rotate": self.client.post(_url(self.board.pk, f"{sub.pk}/rotate/")).data,
            "disable": self.client.post(_url(self.board.pk, f"{sub.pk}/disable/")).data,
        }
        for name, body in reads.items():
            with self.subTest(read=name):
                self.assertEqual(body["last_delivered_event_id"], e1.pk)

    def test_fully_pruned_board_reports_the_webhooks_own_prune_mark(self):
        e1 = self._event()
        star = self._members_star()
        prune(e1, star)
        r = self.create(name="n")
        self.assertEqual(r.data["last_delivered_event_id"], e1.pk)
        sub = WebhookSubscription.objects.get()
        self.assertEqual(sub.cursor, star.pk)
        self.assertFalse(dispatch.cursor_expired(sub))

    def test_never_reports_above_the_stored_cursor(self):
        # A mark of a type this webhook skips sits above its stored cursor; the
        # report stays at or below the stored value.
        e1 = self._event()
        sub = make_subscription(self.board, self.admin, cursor=e1.pk, event_types=["card.created"])
        moved = self._event("card.moved")
        prune(moved)
        self.assertGreater(moved.pk, sub.cursor)
        body = self.client.get(_url(self.board.pk, f"{sub.pk}/")).data
        self.assertEqual(body["last_delivered_event_id"], e1.pk)

    def test_ordinary_board_reports_the_stored_cursor(self):
        # No per-user or admin-only rows: the report and the stored value match.
        self._event()
        e2 = self._event("card.moved")
        r = self.create(name="n")
        sub = WebhookSubscription.objects.get()
        self.assertEqual((r.data["last_delivered_event_id"], sub.cursor), (e2.pk, e2.pk))
        self.assertEqual(self.client.get(_url(self.board.pk)).data[0]["last_delivered_event_id"], e2.pk)

    def test_list_reads_the_reported_cursor_in_its_one_query(self):
        self._event()
        star = self._members_star()
        make_subscription(self.board, self.admin, cursor=star.pk)

        def list_queries():
            with CaptureQueriesContext(connection) as ctx:
                r = self.client.get(_url(self.board.pk))
            self.assertEqual(r.status_code, 200)
            return len(ctx.captured_queries)

        one = list_queries()
        for _ in range(3):
            make_subscription(self.board, self.admin, cursor=star.pk)
        self.assertEqual(list_queries(), one)
