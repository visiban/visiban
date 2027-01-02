"""The webhook dispatcher (#863): order, signing, redaction parity, retry,
auto-disable, cursor expiry, standing, decrypt failure, leases, no leaks."""

import json
import logging
import threading
import time
import uuid
from datetime import timedelta
from io import StringIO
from unittest.mock import patch

from allauth.account.models import EmailAddress
import pytest
from django.core import mail
from django.core.management import call_command
from django.db import connection
from django.test import TestCase, TransactionTestCase, override_settings
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from boards.notifications_email import EMAIL_THREAD_NAME, wait_for_pending_email
from boards.models import (
    BoardEvent,
    BoardEventPruneMark,
    BoardMembership,
    Notification,
    Swimlane,
    SwimlaneCustomFieldDefinition,
)
from groups.models import Group, GroupMembership
from visiban import crypto
from visiban.egress import EgressError
from webhooks import dispatch, signing
from webhooks.models import WebhookSubscription

from .base import ENABLED, HOOK_URL, _make_membership, _make_user, admin_and_board, make_subscription, prune

GOLDEN_SECRET = "whsec_test"
GOLDEN_BODY = b'{"a":1}'
GOLDEN_SIGNATURE = "v1=38877139021993b830af32feea6e18a8da83eb2f6e49ee50bd9e4cf4ca4d3789"


class SigningTests(TestCase):
    def test_golden_vector(self):
        self.assertEqual(signing.sign(GOLDEN_SECRET, 1700000000, GOLDEN_BODY), GOLDEN_SIGNATURE)
        self.assertTrue(signing.verify(GOLDEN_SECRET, 1700000000, GOLDEN_BODY, GOLDEN_SIGNATURE))
        self.assertFalse(signing.verify(GOLDEN_SECRET, 1700000001, GOLDEN_BODY, GOLDEN_SIGNATURE))
        self.assertFalse(signing.verify("whsec_other", 1700000000, GOLDEN_BODY, GOLDEN_SIGNATURE))
        self.assertFalse(signing.verify(GOLDEN_SECRET, 1700000000, GOLDEN_BODY, ""))


class Recorder:
    """Stands in for visiban.egress.guarded_post and records every call."""

    def __init__(self, *outcomes):
        self.calls = []
        self.outcomes = list(outcomes)

    def __call__(self, url, body, headers, **kwargs):
        self.calls.append({"url": url, "body": body, "headers": headers, "row": json.loads(body)})
        outcome = self.outcomes.pop(0) if self.outcomes else 200
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    @property
    def events(self):
        return [c["row"]["event"] for c in self.calls]


@ENABLED
@override_settings(NOTIFICATION_EMAIL_ASYNC=False)
class DispatcherBase(TestCase):
    def setUp(self):
        self.admin, self.board = admin_and_board()
        self.sub = make_subscription(self.board, self.admin, secret=GOLDEN_SECRET)

    def event(self, name="card.created", data=None, actor_id=None, **kw):
        return BoardEvent.objects.create(board_id=self.board.pk, event=name, data=data or {"id": 1}, actor_id=actor_id, **kw)

    def run_with(self, *outcomes):
        rec = Recorder(*outcomes)
        # execute=True: the disable notice's email is sent from on_commit.
        with patch("visiban.egress.guarded_post", rec), self.captureOnCommitCallbacks(execute=True):
            result = dispatch.run_once()
        self.sub.refresh_from_db()
        return rec, result


class DeliveryTests(DispatcherBase):
    def test_delivers_in_event_id_order_and_advances_cursor(self):
        ids = [self.event(f"card.{n}").pk for n in ("created", "updated", "moved")]
        rec, result = self.run_with()
        self.assertEqual([c["row"]["id"] for c in rec.calls], ids)
        self.assertEqual(self.sub.cursor, ids[-1])
        self.assertEqual(result.delivered, 3)
        self.assertIsNotNone(self.sub.last_success_at)
        # Nothing new: a second run posts nothing.
        rec, _ = self.run_with()
        self.assertEqual(rec.calls, [])

    def test_request_shape_and_signature(self):
        row = self.event("card.moved", data={"id": 7, "column": 2}, actor_id=self.admin.pk)
        rec, _ = self.run_with()
        call = rec.calls[0]
        self.assertEqual(call["url"], HOOK_URL)
        self.assertEqual(set(call["row"]), {"id", "event", "data", "actor_id", "actor", "created_at", "redacted_at"})
        self.assertEqual(call["row"]["actor"]["id"], self.admin.pk)
        h = call["headers"]
        self.assertEqual(h["Content-Type"], "application/json")
        self.assertTrue(h["User-Agent"].startswith("Visiban-Webhooks/"))
        self.assertEqual(h["X-Visiban-Event"], "card.moved")
        self.assertEqual(h["X-Visiban-Event-Id"], str(row.pk))
        self.assertEqual(h["X-Visiban-Board-Id"], str(self.board.pk))
        self.assertEqual(h["X-Visiban-Subscription-Id"], str(self.sub.pk))
        ts = int(h["X-Visiban-Timestamp"])
        self.assertLess(abs(ts - timezone.now().timestamp()), 60)
        self.assertTrue(signing.verify(GOLDEN_SECRET, ts, call["body"], h["X-Visiban-Signature"]))

    def test_filtered_types_advance_the_cursor_without_a_post(self):
        WebhookSubscription.objects.filter(pk=self.sub.pk).update(event_types=["card.moved"])
        self.event("card.created")
        moved = self.event("card.moved")
        last = self.event("card.updated")
        rec, _ = self.run_with()
        self.assertEqual(rec.events, ["card.moved"])
        self.assertEqual(rec.calls[0]["row"]["id"], moved.pk)
        self.assertEqual(self.sub.cursor, last.pk)

    def test_per_user_and_admin_only_rows_never_sent_but_cursor_passes_them(self):
        self.event("board.star_changed", data={"user_id": self.admin.pk, "is_starred": True}, actor_id=self.admin.pk)
        tail = self.event("share_link.updated", data={"board_uid": "x", "active": True})
        rec, _ = self.run_with()
        self.assertEqual(rec.calls, [])
        self.assertEqual(self.sub.cursor, tail.pk)

    def test_settle_window_holds_back_fresh_rows_and_everything_after_them(self):
        old = self.event("card.created")
        BoardEvent.objects.filter(pk=old.pk).update(created_at=timezone.now() - timedelta(seconds=30))
        self.event("card.updated")  # fresh
        with override_settings(WEBHOOK_SETTLE_SECONDS=10):
            rec, _ = self.run_with()
        self.assertEqual(rec.events, ["card.created"])
        self.assertEqual(self.sub.cursor, old.pk)

    def test_unsettled_lower_id_blocks_settled_higher_id(self):
        low = self.event("card.created")
        high = self.event("card.updated")
        BoardEvent.objects.filter(pk=high.pk).update(created_at=timezone.now() - timedelta(seconds=60))
        with override_settings(WEBHOOK_SETTLE_SECONDS=10):
            rec, _ = self.run_with()
        self.assertEqual(rec.calls, [])
        self.assertLess(self.sub.cursor, low.pk)

    def test_run_cap_per_subscription(self):
        for _ in range(5):
            self.event()
        with override_settings(WEBHOOK_MAX_EVENTS_PER_RUN=2):
            rec, _ = self.run_with()
        self.assertEqual(len(rec.calls), 2)

    def test_disabled_and_demo_mode_do_nothing(self):
        self.event()
        for overrides in ({"WEBHOOKS_ENABLED": False}, {"DEMO_MODE": True}):
            with self.subTest(**overrides), override_settings(**overrides):
                rec, result = self.run_with()
                self.assertTrue(result.skipped)
                self.assertEqual(rec.calls, [])
        from webhooks.models import WebhookDispatcherState

        self.assertFalse(WebhookDispatcherState.objects.exists())

    def test_leased_subscription_is_skipped(self):
        self.event()
        WebhookSubscription.objects.filter(pk=self.sub.pk).update(lease_until=timezone.now() + timedelta(minutes=5))
        rec, _ = self.run_with()
        self.assertEqual(rec.calls, [])

    def test_process_refuses_a_row_whose_lease_is_still_live(self):
        # _due_ids already filters leased rows, so a run never reaches
        # _process for one; this calls _process directly to pin the
        # conditional UPDATE itself (the race where two runs both saw the row
        # as due). The other run's lease must survive untouched.
        import time as _time

        self.event()
        cursor_before = self.sub.cursor
        other_token = dispatch.uuid.uuid4()
        until = timezone.now() + timedelta(minutes=5)
        WebhookSubscription.objects.filter(pk=self.sub.pk).update(lease_until=until, lease_token=other_token)
        rec = Recorder()
        result = dispatch.RunResult()
        with patch("visiban.egress.guarded_post", rec):
            dispatch._process(self.sub.pk, _time.monotonic() + 60, _time.monotonic, result)
        self.sub.refresh_from_db()
        self.assertEqual(rec.calls, [])
        self.assertEqual(result.lost_lease, 1)
        self.assertEqual((self.sub.lease_token, self.sub.lease_until), (other_token, until))
        self.assertEqual(self.sub.cursor, cursor_before)

    def test_lease_is_released_after_the_run(self):
        self.event()
        self.run_with()
        self.assertIsNone(self.sub.lease_until)
        self.assertIsNone(self.sub.lease_token)


class FairnessAndCostTests(DispatcherBase):
    """perf-check findings on #863: no starvation, bounded idle cost."""

    def test_run_budget_round_robins_by_last_scan_not_by_id(self):
        others = [make_subscription(self.board, self.admin) for _ in range(3)]
        all_ids = [self.sub.pk] + [o.pk for o in others]
        self.event()
        state = {"t": 0.0, "n": 0}
        real_process = dispatch._process

        def two_per_run(sub_id, deadline, clock, result):
            real_process(sub_id, deadline, clock, result)
            state["n"] += 1
            if state["n"] == 2:
                state["t"] = 1e9  # budget spent after two subscriptions

        rec = Recorder()
        with patch("visiban.egress.guarded_post", rec), patch("webhooks.dispatch._process", two_per_run):
            for _ in range(2):
                state.update(t=0.0, n=0)
                dispatch.run_once(budget_seconds=100, clock=lambda: state["t"])
        served = sorted({int(c["headers"]["X-Visiban-Subscription-Id"]) for c in rec.calls})
        self.assertEqual(served, sorted(all_ids), "every subscription served within two budget-limited runs")

    def test_due_order_is_least_recently_scanned_first(self):
        other = make_subscription(self.board, self.admin)
        now = timezone.now()
        WebhookSubscription.objects.filter(pk=self.sub.pk).update(last_scanned_at=now)
        WebhookSubscription.objects.filter(pk=other.pk).update(last_scanned_at=now - timedelta(minutes=5))
        third = make_subscription(self.board, self.admin)  # never scanned
        self.assertEqual(dispatch._due_ids(now), [third.pk, other.pk, self.sub.pk])

    def test_idle_subscription_skips_the_feed(self):
        self.event()
        self.run_with()  # catch up
        with patch("webhooks.dispatch.feed_queryset") as fq:
            rec, _ = self.run_with()
        fq.assert_not_called()
        self.assertEqual(rec.calls, [])
        self.assertIsNotNone(self.sub.last_scanned_at)

    def test_idle_run_still_checks_standing(self):
        self.event()
        self.run_with()
        self.admin.is_active = False
        self.admin.save(update_fields=["is_active"])
        self.run_with()
        self.assertEqual(self.sub.disabled_reason, "creator_lost_access")

    def test_full_page_cut_at_an_unsettled_row(self):
        first = self.event()
        mid = self.event()
        self.event()
        old = timezone.now() - timedelta(seconds=60)
        BoardEvent.objects.filter(pk__in=[first.pk]).update(created_at=old)
        BoardEvent.objects.exclude(pk__in=[first.pk, mid.pk]).update(created_at=old)
        with override_settings(WEBHOOK_SETTLE_SECONDS=10, WEBHOOK_MAX_EVENTS_PER_RUN=2):
            rec, _ = self.run_with()
        self.assertEqual([c["row"]["id"] for c in rec.calls], [first.pk])
        self.assertEqual(self.sub.cursor, first.pk)


@override_settings(WEBHOOK_SUBSCRIPTION_BUDGET_SECONDS=15)
class SlowReceiverTests(DispatcherBase):
    """One slow receiver takes a bounded turn (#3353). Time is injected."""

    SLOW_URL = "https://slow.example.com/h"

    def setUp(self):
        super().setUp()
        self.slow = self.sub
        self.slow.set_url(self.SLOW_URL, "slow.example.com")
        self.slow.save()
        self.fast = make_subscription(self.board, self.admin)
        self.now = 0.0

    def run_timed(self, *, budget=50, cost=9.0):
        sent = []

        def post(url, body, headers, **kwargs):
            slow = url == self.SLOW_URL
            self.now += cost if slow else 0.1
            sent.append(("slow" if slow else "fast", json.loads(body)["id"]))
            return 200

        with patch("visiban.egress.guarded_post", post):
            dispatch.run_once(budget_seconds=budget, clock=lambda: self.now)
        return sent

    def test_slow_subscription_yields_and_nothing_is_lost_or_repeated(self):
        ids = [self.event().pk for _ in range(6)]
        first = self.run_timed(budget=30)
        # 9 s per send: two pass the 15 s cap, the fast one gets its whole
        # turn, then the slow one gets the time that is left.
        self.assertEqual(
            first,
            [("slow", i) for i in ids[:2]] + [("fast", i) for i in ids] + [("slow", i) for i in ids[2:4]],
        )
        sent = first + self.run_timed() + self.run_timed()
        self.assertEqual([i for who, i in sent if who == "slow"], ids)
        self.assertEqual([i for who, i in sent if who == "fast"], ids)

    def test_a_lone_backlog_uses_the_whole_run(self):
        self.fast.delete()
        ids = [self.event().pk for _ in range(6)]
        self.assertEqual([i for _, i in self.run_timed()], ids)

    @override_settings(WEBHOOK_MAX_EVENTS_PER_RUN=3)
    def test_further_turns_stay_inside_the_per_run_event_cap(self):
        ids = [self.event().pk for _ in range(6)]
        sent = self.run_timed()
        self.assertEqual([i for who, i in sent if who == "slow"], ids[:3])

    def test_at_least_one_event_per_turn_even_under_a_tiny_cap(self):
        ids = [self.event().pk for _ in range(2)]
        with override_settings(WEBHOOK_SUBSCRIPTION_BUDGET_SECONDS=0.000001):
            sent = self.run_timed()
        # One per turn, alternating until both are caught up.
        self.assertEqual(sent, [("slow", ids[0]), ("fast", ids[0]), ("slow", ids[1]), ("fast", ids[1])])

    def test_zero_turns_the_cap_off(self):
        ids = [self.event().pk for _ in range(6)]
        with override_settings(WEBHOOK_SUBSCRIPTION_BUDGET_SECONDS=0):
            sent = self.run_timed()
        # The whole backlog in one turn, before the fast one gets any.
        self.assertEqual(sent[:6], [("slow", i) for i in ids])


class RedactionParityTests(DispatcherBase):
    """The webhook payload never has a key the viewer feed does not."""

    def test_payload_is_no_broader_than_the_viewer_feed(self):
        viewer = _make_user()
        _make_membership(self.board, viewer, "viewer")
        member = _make_user()
        lane = Swimlane.objects.create(board=self.board, name="L", position=0)
        secret_field = SwimlaneCustomFieldDefinition.objects.create(
            board=self.board, name="Budget", field_type="text", is_admin_only=True, position=0
        )
        open_field = SwimlaneCustomFieldDefinition.objects.create(
            board=self.board, name="Owner", field_type="text", position=1, is_admin_only=False
        )
        self.event(
            "member.added",
            data={"user": {"id": member.pk}, "role": "member", "is_moderator": True, "is_site_admin": False, "invite": {"id": 3, "created_by_id": 1}},
        )
        self.event("member.updated", data={"user": {"id": member.pk}, "role": "admin", "is_moderator": False})
        self.event("board.updated", data={"id": self.board.pk, "name": "B", "is_starred": True}, actor_id=self.admin.pk)
        self.event(
            "swimlane.updated",
            data={"id": lane.pk, "name": "L", "custom_field_values": [
                {"field_definition": secret_field.pk, "value": "1M"}, {"field_definition": open_field.pk, "value": "Ann"},
            ]},
        )
        # #2217: a definition row stored while the field was shared; it is
        # admin-only now, so its thresholds must not be delivered.
        self.event(
            "swimlane_custom_field.updated",
            data={"id": secret_field.pk, "name": "Budget", "is_admin_only": False,
                  "threshold_direction": "above", "threshold_warn": 7319.58,
                  # #2219 keys too.
                  "threshold_low_alert": -6204.37, "threshold_high_alert": 9108.29,
                  "threshold_alert_date": "2031-07-19"},
        )
        self.event("board.star_changed", data={"user_id": self.admin.pk}, actor_id=self.admin.pk)
        self.event("share_link.updated", data={"board_uid": "u", "active": True})

        rec, _ = self.run_with()
        c = APIClient()
        c.force_login(viewer)
        feed = {row["id"]: row for row in c.get(f"/api/v1/boards/{self.board.pk}/events/").data["results"]}

        self.assertEqual(rec.events, ["member.added", "member.updated", "board.updated", "swimlane.updated", "swimlane_custom_field.updated"])

        def keys(obj, prefix=""):
            out = set()
            if isinstance(obj, dict):
                for k, v in obj.items():
                    out.add(prefix + k)
                    out |= keys(v, prefix + k + ".")
            elif isinstance(obj, list):
                for item in obj:
                    out |= keys(item, prefix + "[].")
            return out

        for call in rec.calls:
            row = call["row"]
            with self.subTest(event=row["event"]):
                self.assertIn(row["id"], feed)
                extra = keys(row) - keys(feed[row["id"]])
                self.assertEqual(extra, set(), f"webhook payload has keys the viewer feed does not: {extra}")
        sent = json.dumps([c["row"] for c in rec.calls])
        self.assertNotIn("is_moderator", sent)
        self.assertNotIn("is_site_admin", sent)
        self.assertNotIn('"invite"', sent)
        self.assertNotIn("is_starred", sent)
        self.assertNotIn("1M", sent)
        self.assertIn("Ann", sent)
        for threshold in ("7319.58", "6204.37", "9108.29", "2031-07-19"):
            self.assertNotIn(threshold, sent)


@pytest.mark.repo_files
class SubscribableTypesTests(TestCase):
    def test_allow_list_is_the_feed_coverage_minus_private_and_admin_rows(self):
        import pathlib
        import re

        from boards.broadcast import BOARD_CHANNEL_EVENTS
        from boards.permissions import ADMIN_ONLY_EVENTS, PER_USER_EVENTS, ROLE_GATED_EVENTS
        from webhooks.models import SUBSCRIBABLE_EVENT_TYPES

        expected = BOARD_CHANNEL_EVENTS - PER_USER_EVENTS - ADMIN_ONLY_EVENTS - ROLE_GATED_EVENTS - {
            "ping", "board.deleted",
        }
        self.assertEqual(set(SUBSCRIBABLE_EVENT_TYPES), expected)
        self.assertEqual(list(SUBSCRIBABLE_EVENT_TYPES), sorted(expected))
        # Every offered prefix is one docs/api/events.md § Event coverage lists.
        doc = (pathlib.Path(__file__).resolve().parents[3] / "docs/api/events.md").read_text()
        section = doc.split("## Event coverage", 1)[1].split("\n## ", 1)[0]
        documented = set(re.findall(r"`([a-z_]+)\.\*`", section))
        offered = {t.rsplit(".", 1)[0] for t in SUBSCRIBABLE_EVENT_TYPES}
        self.assertEqual(offered - documented, set())
        for group in ("custom_field", "swimlane_custom_field", "card", "column", "swimlane", "label", "member", "board"):
            self.assertIn(group, offered)
        for hidden in ("board.star_changed", "saved_filter.created", "saved_filter.deleted", "share_link.updated", "card.extension_changed", "ping", "board.deleted"):
            self.assertNotIn(hidden, SUBSCRIBABLE_EVENT_TYPES)


class AdminOnlySwimlaneValueTests(DispatcherBase):
    """The payload never carries an admin-only swimlane field value (#863 follow-up spec)."""

    def test_admin_only_values_are_dropped_even_for_an_admin_owned_webhook(self):
        lane = Swimlane.objects.create(board=self.board, name="L", position=0)
        hidden = SwimlaneCustomFieldDefinition.objects.create(
            board=self.board, name="Budget", field_type="text", is_admin_only=True, position=0
        )
        shown = SwimlaneCustomFieldDefinition.objects.create(
            board=self.board, name="Owner", field_type="text", is_admin_only=False, position=1
        )
        self.event("swimlane.updated", data={"id": lane.pk, "custom_field_values": [
            {"field_definition": hidden.pk, "value": "ADMIN-ONLY-1M"},
            {"field_definition": shown.pk, "value": "Ann"},
        ]})
        rec, _ = self.run_with()
        values = rec.calls[0]["row"]["data"]["custom_field_values"]
        self.assertEqual(values, [{"field_definition": shown.pk, "value": "Ann"}])
        self.assertNotIn(b"ADMIN-ONLY-1M", rec.calls[0]["body"])


class FailureTests(DispatcherBase):
    def test_first_failure_stops_the_run_and_backs_off(self):
        first = self.event()
        self.event()
        rec, result = self.run_with(503)
        self.assertEqual(len(rec.calls), 1)
        self.assertEqual(self.sub.cursor, 0)
        self.assertEqual((self.sub.consecutive_failures, self.sub.last_error_code, self.sub.last_status_code), (1, "http_error", 503))
        self.assertIsNotNone(self.sub.failing_since)
        delay = (self.sub.next_attempt_at - self.sub.last_attempt_at).total_seconds()
        self.assertTrue(30 <= delay <= 33, delay)
        # Not due yet: nothing is retried.
        rec, _ = self.run_with()
        self.assertEqual(rec.calls, [])
        # Due again: the same row is retried first, then the rest.
        WebhookSubscription.objects.filter(pk=self.sub.pk).update(next_attempt_at=timezone.now())
        rec, _ = self.run_with()
        self.assertEqual(rec.calls[0]["row"]["id"], first.pk)
        self.assertEqual(self.sub.consecutive_failures, 0)
        self.assertIsNone(self.sub.failing_since)
        self.assertEqual(self.sub.last_error_code, "")

    def test_a_failing_disable_notice_keeps_the_count_and_backoff(self):
        self.event()
        WebhookSubscription.objects.filter(pk=self.sub.pk).update(consecutive_failures=19)
        with patch("webhooks.notices.notify_disabled", side_effect=RuntimeError("boom")):
            rec, result = self.run_with(500)
            self.assertEqual((len(rec.calls), result.errored, result.disabled), (1, 1, 0))
            self.assertTrue(self.sub.enabled)
            self.assertEqual(self.sub.consecutive_failures, 20)
            self.assertGreater(self.sub.next_attempt_at, self.sub.last_attempt_at)
            rec, _ = self.run_with(500)
        self.assertEqual(rec.calls, [])

    def test_failure_of_a_post_in_flight_across_a_reconfiguration_is_dropped(self):
        # #3351: the POST went to the old URL, so neither the count nor the
        # turn-off threshold applies to the new one.
        self.event()
        WebhookSubscription.objects.filter(pk=self.sub.pk).update(consecutive_failures=19)

        def reconfigure_then_fail(url, body, headers, **kwargs):
            WebhookSubscription.objects.filter(pk=self.sub.pk).update(
                configured_at=timezone.now(), consecutive_failures=0
            )
            return 500

        with patch("visiban.egress.guarded_post", reconfigure_then_fail):
            result = dispatch.run_once()
        self.sub.refresh_from_db()
        self.assertTrue(self.sub.enabled)
        self.assertEqual((self.sub.consecutive_failures, self.sub.last_error_code), (0, ""))
        self.assertIsNone(self.sub.next_attempt_at)
        self.assertIsNone(self.sub.failing_since)
        self.assertEqual(result.disabled, 0)
        self.assertEqual(self.sub.cursor, 0)

    def test_failure_without_a_configuration_stamp_records_nothing(self):
        token = uuid.uuid4()
        WebhookSubscription.objects.filter(pk=self.sub.pk).update(lease_token=token)
        dispatch._record_failure(
            self.sub.pk, token, "http_error", 500, timezone.now(), dispatch.RunResult(), configured_at=None
        )
        self.sub.refresh_from_db()
        self.assertEqual(self.sub.consecutive_failures, 0)

    def test_backoff_progression_is_capped(self):
        with patch("webhooks.dispatch.secrets.SystemRandom") as rnd:
            rnd.return_value.uniform.return_value = 0
            self.assertEqual([dispatch.backoff_seconds(n) for n in (1, 2, 3, 4)], [30, 60, 120, 240])
            self.assertEqual(dispatch.backoff_seconds(20), 3600)

    def test_redirect_is_an_http_error(self):
        self.event()
        self.run_with(302)
        self.assertEqual((self.sub.last_error_code, self.sub.last_status_code), ("http_error", 302))

    def test_transport_error_codes(self):
        for code in ("connection_failed", "tls_error", "timeout"):
            with self.subTest(code=code):
                WebhookSubscription.objects.filter(pk=self.sub.pk).update(next_attempt_at=None)
                self.event()
                self.run_with(EgressError(code))
                self.assertEqual(self.sub.last_error_code, code)
                self.assertIsNone(self.sub.last_status_code)

    @override_settings(WEBHOOK_DISABLE_AFTER_FAILURES=3)
    def test_auto_disable_after_n_failures_notifies_admins_in_app_and_email(self):
        EmailAddress.objects.create(user=self.admin, email=self.admin.email, verified=True, primary=True)
        self.assertFalse(getattr(self.admin, "email_notif_card_assigned"))  # every opt-in is off
        member = _make_user(email="m@example.com")
        _make_membership(self.board, member, "member")
        self.event()
        for i in range(3):
            WebhookSubscription.objects.filter(pk=self.sub.pk).update(next_attempt_at=None)
            self.run_with(500)
        self.assertFalse(self.sub.enabled)
        self.assertEqual(self.sub.disabled_reason, "failures")
        self.assertIsNotNone(self.sub.disabled_at)
        notes = Notification.objects.filter(action_type="webhook_disabled")
        self.assertEqual([n.recipient_id for n in notes], [self.admin.pk])
        note = notes.get()
        self.assertEqual(note.board_id, self.board.pk)
        self.assertEqual(note.verb, f'A webhook on "{self.board.name}" was turned off (webhook #{self.sub.pk}, failures)')
        self.assertEqual(len(mail.outbox), 1)
        msg = mail.outbox[0]
        self.assertEqual(msg.to, [self.admin.email])
        self.assertEqual(msg.subject, f"A webhook on {self.board.name} was turned off")
        # Exactly three facts: board name, subscription id, reason code (+ label).
        self.assertIn(f"Board:   {self.board.name}", msg.body)
        self.assertIn(f"Webhook: #{self.sub.pk}", msg.body)
        self.assertIn("Reason:  Repeated delivery failures (failures)", msg.body)
        self.assertIn(f"/boards/{self.board.pk}?settings=webhooks", msg.body)
        self.assertIn("sent even if you turned email notifications off", msg.body)
        # The board and webhook ids are expected in the body and can contain the digits of
        # the receiver's status (board 1500), so drop them before looking for it (#2866).
        text = (msg.subject + msg.body).replace(f"/boards/{self.board.pk}?", "/boards/?").replace(f"#{self.sub.pk}", "#")
        for leak in ("hooks.example.com", "s3cr3tpath", "token=abc", "whsec_", "500"):
            self.assertNotIn(leak, text)
        # The HTML alternative (#2066): the same three facts, one button, the footer.
        [(html, mimetype)] = msg.alternatives
        self.assertEqual(mimetype, "text/html")
        self.assertEqual(html.count("<tr>"), 3)
        self.assertIn(f">#{self.sub.pk}</td>", html)
        self.assertIn(">Repeated delivery failures (failures)</td>", html)
        self.assertEqual(html.count("<a "), 1)
        self.assertIn('href="http', html)
        self.assertIn(f"/boards/{self.board.pk}?settings=webhooks", html)
        self.assertIn("sent even if you turned email notifications off", html)
        for leak in ("hooks.example.com", "s3cr3tpath", "token=abc", "whsec_", "<img", "<script", "<link", "<style"):
            self.assertNotIn(leak, html)

    @override_settings(WEBHOOK_DISABLE_AFTER_FAILURES=1)
    def test_notice_html_escapes_the_board_name(self):
        EmailAddress.objects.create(user=self.admin, email=self.admin.email, verified=True, primary=True)
        self.board.name = '<script>alert(1)</script> & "Ops"'
        self.board.save(update_fields=["name"])
        self.event()
        self.run_with(500)
        [(html, _)] = mail.outbox[0].alternatives
        self.assertNotIn("<script>", html)
        self.assertIn("&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;Ops&quot;", html)
        # The text part stays the complete message, unescaped.
        self.assertIn('Board:   <script>alert(1)</script> & "Ops"', mail.outbox[0].body)

    @override_settings(WEBHOOK_DISABLE_AFTER_FAILURES=1)
    def test_site_admin_owner_who_is_not_a_member_gets_the_notice(self):
        # Decision #7: the owner hears about it while still in standing, even
        # when their access comes from instance-wide content access alone.
        site_admin = _make_user(email="sa@example.com", can_access_all_content=True)
        EmailAddress.objects.create(user=site_admin, email=site_admin.email, verified=True, primary=True)
        WebhookSubscription.objects.filter(pk=self.sub.pk).update(configured_by=site_admin)
        self.event()
        self.run_with(500)
        self.assertEqual(self.sub.disabled_reason, "failures")
        recipients = set(
            Notification.objects.filter(action_type="webhook_disabled").values_list("recipient_id", flat=True)
        )
        self.assertEqual(recipients, {self.admin.pk, site_admin.pk})
        self.assertIn([site_admin.email], [m.to for m in mail.outbox])

    def test_owner_who_lost_standing_is_not_notified(self):
        other = _make_user()
        _make_membership(self.board, other, "admin")
        WebhookSubscription.objects.filter(pk=self.sub.pk).update(configured_by=other)
        BoardMembership.objects.filter(board=self.board, user=other).delete()
        self.event()
        self.run_with()
        self.assertEqual(self.sub.disabled_reason, "creator_lost_access")
        recipients = list(
            Notification.objects.filter(action_type="webhook_disabled").values_list("recipient_id", flat=True)
        )
        self.assertEqual(recipients, [self.admin.pk])

    @override_settings(WEBHOOK_DISABLE_AFTER_FAILURES=1)
    def test_notice_email_needs_a_verified_address(self):
        self.event()
        self.run_with(500)
        self.assertEqual(Notification.objects.filter(action_type="webhook_disabled").count(), 1)
        self.assertEqual(len(mail.outbox), 0)

    def test_auto_disable_after_hours_of_failure(self):
        self.event()
        WebhookSubscription.objects.filter(pk=self.sub.pk).update(
            consecutive_failures=2, failing_since=timezone.now() - timedelta(hours=25)
        )
        self.run_with(500)
        self.assertEqual((self.sub.enabled, self.sub.disabled_reason), (False, "failures"))

    def test_decrypt_failure_disables_and_never_sends(self):
        self.event()
        WebhookSubscription.objects.filter(pk=self.sub.pk).update(secret_encrypted="v1:00000000:x")
        rec, result = self.run_with()
        self.assertEqual(rec.calls, [])
        self.assertEqual((self.sub.enabled, self.sub.disabled_reason), (False, "secret_unavailable"))
        self.assertEqual(result.disabled, 1)

    def test_logs_and_error_fields_never_carry_url_or_secret(self):
        self.event()
        previous = crypto.encrypt_secret("whsec_previous", info=crypto.WEBHOOK_SECRET_INFO)
        WebhookSubscription.objects.filter(pk=self.sub.pk).update(
            previous_secret_encrypted=previous,
            previous_secret_expires_at=timezone.now() + timedelta(hours=1),
        )
        with self.assertLogs("webhooks", level=logging.DEBUG) as logs, override_settings(WEBHOOK_DISABLE_AFTER_FAILURES=1):
            logging.getLogger("webhooks.dispatch").info("marker")
            self.run_with(EgressError("connection_failed"))
        text = "\n".join(logs.output)
        for leak in ("hooks.example.com", "s3cr3tpath", "token=abc", GOLDEN_SECRET, "whsec_previous", previous):
            self.assertNotIn(leak, text)
        self.assertIn(f"subscription_id={self.sub.pk}", text)
        self.assertEqual(self.sub.last_error_code, "connection_failed")


class CursorExpiryTests(DispatcherBase):
    """``cursor_expired`` reads the board's prune mark, not the scan time (#2058).

    D5: a pruned event the webhook never sent is reported, never skipped. Each
    test prunes through ``prune_board_events``, the only writer of the mark.
    Most set ``last_scanned_at`` to the value that fooled the old 23-hour
    scan-gap rule, to show it no longer matters.
    """

    def set_cursor(self, cursor, **fields):
        WebhookSubscription.objects.filter(pk=self.sub.pk).update(cursor=cursor, **fields)
        self.sub.refresh_from_db()

    def assertExpired(self, rec):
        self.assertEqual(rec.calls, [])
        self.assertEqual((self.sub.enabled, self.sub.disabled_reason), (False, "cursor_expired"))
        self.assertTrue(Notification.objects.filter(action_type="webhook_disabled").exists())

    def test_pruned_gap_with_newer_rows_expires_even_when_scanned_recently(self):
        e1, e2 = self.event(), self.event()
        self.set_cursor(e1.pk, last_scanned_at=timezone.now() - timedelta(minutes=5))
        prune(e1, e2)
        self.event()
        rec, _ = self.run_with()
        self.assertExpired(rec)

    def test_all_missed_events_pruned_and_nothing_newer_expires(self):
        # The false negative: no newer row exists to reveal the gap, and the
        # newest surviving id is below the cursor, so the old idle fast path
        # returned early and reported nothing.
        e1 = self.event()
        self.run_with()
        self.assertEqual(self.sub.cursor, e1.pk)
        WebhookSubscription.objects.filter(pk=self.sub.pk).update(enabled=False, disabled_reason="manual")
        e2, e3 = self.event(), self.event()
        prune(e1, e2, e3)
        self.assertFalse(BoardEvent.objects.filter(board_id=self.board.pk).exists())
        WebhookSubscription.objects.filter(pk=self.sub.pk).update(enabled=True, disabled_reason="")
        rec, result = self.run_with()
        self.assertExpired(rec)
        self.assertEqual(result.disabled, 1)

    def test_failed_event_then_pruned_is_reported_not_skipped(self):
        # _deliver stamps last_scanned_at before it posts, so the failed
        # attempt counted as a fresh scan and the old rule let e3 through.
        e1 = self.event()
        self.run_with()
        e2 = self.event()
        rec, _ = self.run_with(503)
        self.assertEqual([c["row"]["id"] for c in rec.calls], [e2.pk])
        self.assertEqual(self.sub.cursor, e1.pk)
        scanned = self.sub.last_scanned_at
        self.assertGreater(scanned, timezone.now() - timedelta(minutes=1))
        prune(e1, e2)
        self.event()
        WebhookSubscription.objects.filter(pk=self.sub.pk).update(next_attempt_at=None)
        rec, _ = self.run_with()
        self.assertExpired(rec)
        self.assertEqual(self.sub.cursor, e1.pk)

    def test_idle_cursor_whose_own_row_was_pruned_keeps_delivering(self):
        # Quiet board: the cursor row aged out, nothing after it was pruned.
        e1 = self.event()
        self.run_with()
        self.set_cursor(e1.pk, last_scanned_at=timezone.now() - timedelta(days=40))
        prune(e1)
        new = self.event()
        rec, _ = self.run_with()
        self.assertTrue(self.sub.enabled)
        self.assertEqual([c["row"]["id"] for c in rec.calls], [new.pk])

    def test_cursor_zero_unscanned_for_days_with_nothing_pruned_delivers(self):
        # The false positive: created on an empty board, never scanned for two
        # days (a dispatcher outage), nothing pruned.
        self.set_cursor(0, last_scanned_at=None, created_at=timezone.now() - timedelta(days=2))
        new = self.event()
        rec, _ = self.run_with()
        self.assertTrue(self.sub.enabled)
        self.assertEqual([c["row"]["id"] for c in rec.calls], [new.pk])

    def test_cursor_zero_last_scanned_days_ago_with_nothing_pruned_delivers(self):
        self.set_cursor(0, last_scanned_at=timezone.now() - timedelta(days=2))
        new = self.event()
        rec, _ = self.run_with()
        self.assertTrue(self.sub.enabled)
        self.assertEqual([c["row"]["id"] for c in rec.calls], [new.pk])

    def test_cursor_zero_never_scanned_and_new_delivers(self):
        self.set_cursor(0, last_scanned_at=None)
        new = self.event()
        rec, _ = self.run_with()
        self.assertTrue(self.sub.enabled)
        self.assertEqual([c["row"]["id"] for c in rec.calls], [new.pk])

    def test_cursor_zero_expires_when_rows_were_pruned_unseen(self):
        # Subscribed on an empty board; the first events were pruned before
        # any scan. The survivors must not be delivered as if nothing was lost.
        self.set_cursor(0, last_scanned_at=None)
        first, second = self.event(), self.event()
        self.event()
        prune(first, second)
        rec, _ = self.run_with()
        self.assertExpired(rec)

    def test_another_boards_prune_does_not_expire_this_webhook(self):
        e1 = self.event()
        self.run_with()
        _, other_board = admin_and_board("Other board")
        other = BoardEvent.objects.create(board_id=other_board.pk, event="card.created", data={})
        self.assertLess(e1.pk, other.pk)  # ids are global: the other mark is past this cursor
        prune(other)
        new = self.event()
        rec, _ = self.run_with()
        self.assertTrue(self.sub.enabled)
        self.assertEqual([c["row"]["id"] for c in rec.calls], [new.pk])

    def test_prune_landing_just_before_the_page_read_is_reported(self):
        # The mark is read after the page. Here the prune commits between the
        # fast-path check and the page query: the page no longer has e2, and
        # the expiry check must still see the gap. Read before the page (the
        # old order), it would find no mark and deliver e3 past the gap.
        e1 = self.event()
        self.run_with()
        e2 = self.event()
        self.event()
        real = dispatch.feed_queryset

        def prune_then_read(*args, **kwargs):
            prune(e1, e2)
            return real(*args, **kwargs)

        with patch("webhooks.dispatch.feed_queryset", side_effect=prune_then_read):
            rec, _ = self.run_with()
        self.assertExpired(rec)

    def test_cursor_at_the_mark_is_not_expired(self):
        e1, e2 = self.event(), self.event()
        prune(e1, e2)
        self.set_cursor(e2.pk)
        self.assertFalse(dispatch.cursor_expired(self.sub))
        self.set_cursor(e1.pk)
        self.assertTrue(dispatch.cursor_expired(self.sub))

    def test_latest_event_id_counts_the_prune_mark(self):
        self.assertEqual(dispatch.latest_event_id(self.board.pk), 0)
        e1, e2 = self.event(), self.event()
        self.assertEqual(dispatch.latest_event_id(self.board.pk), e2.pk)
        prune(e1, e2)
        # Every event pruned: the newest surviving id is gone, the mark is not.
        self.assertEqual(dispatch.latest_event_id(self.board.pk), e2.pk)
        e3 = self.event()
        self.assertEqual(dispatch.latest_event_id(self.board.pk), e3.pk)

    # -- only a pruned event the webhook would have been sent expires it (#2079) --

    def caught_up(self, **fields):
        """A webhook caught up at a delivered row, which retention will take too."""
        e1 = self.event()
        self.run_with()
        self.assertEqual(self.sub.cursor, e1.pk)
        WebhookSubscription.objects.filter(pk=self.sub.pk).update(**fields)
        self.sub.refresh_from_db()
        return e1

    def assertStaysOnAndDelivers(self, *pruned):
        prune(*pruned)
        self.assertFalse(dispatch.cursor_expired(self.sub))
        rec, _ = self.run_with()
        self.assertTrue(self.sub.enabled)
        self.assertEqual(rec.calls, [])
        new = self.event()
        rec, _ = self.run_with()
        self.assertTrue(self.sub.enabled)
        self.assertEqual([c["row"]["id"] for c in rec.calls], [new.pk])
        self.assertEqual(self.sub.cursor, new.pk)

    def test_pruned_per_user_event_does_not_expire(self):
        e1 = self.caught_up()
        star = self.event("board.star_changed", data={"user_id": self.admin.pk}, actor_id=self.admin.pk)
        saved = self.event("saved_filter.created", data={"user_id": self.admin.pk}, actor_id=self.admin.pk)
        self.assertStaysOnAndDelivers(e1, star, saved)

    def test_pruned_admin_only_event_does_not_expire(self):
        e1 = self.caught_up()
        self.assertStaysOnAndDelivers(e1, self.event("share_link.updated", data={"enabled": True}))

    def test_pruned_type_outside_the_subscription_does_not_expire(self):
        e1 = self.caught_up(event_types=["card.created"])
        self.assertStaysOnAndDelivers(e1, self.event("card.moved"))

    def test_pruned_type_no_webhook_can_take_does_not_expire_an_all_types_webhook(self):
        e1 = self.caught_up()
        self.assertStaysOnAndDelivers(e1, self.event("board.deleted"))

    def test_pruned_subscribed_type_expires(self):
        e1 = self.caught_up(event_types=["card.created"])
        missed = self.event("card.created")
        prune(e1, missed)
        self.event("card.created")
        rec, _ = self.run_with()
        self.assertExpired(rec)

    def test_pruned_event_on_an_all_types_webhook_expires(self):
        e1 = self.caught_up()
        missed = self.event("card.moved")
        prune(e1, missed)
        rec, _ = self.run_with()
        self.assertExpired(rec)

    def test_subscribed_miss_below_an_unsubscribed_one_expires(self):
        # A single board-wide mark says nothing of the order; the types' do.
        e1 = self.caught_up(event_types=["card.created"])
        missed = self.event("card.created")
        unwanted = self.event("card.moved")
        prune(e1, missed, unwanted)
        self.assertTrue(dispatch.cursor_expired(self.sub))
        self.set_cursor(missed.pk)
        self.assertFalse(dispatch.cursor_expired(self.sub))

    def test_a_type_subscribed_after_it_was_pruned_expires(self):
        # Today's subscription decides, as for delivery. The webhook now takes
        # card.moved, and rows of it are gone after the cursor: reported.
        e1 = self.caught_up(event_types=["card.created"])
        prune(e1, self.event("card.moved"))
        self.assertFalse(dispatch.cursor_expired(self.sub))
        WebhookSubscription.objects.filter(pk=self.sub.pk).update(event_types=["card.created", "card.moved"])
        self.sub.refresh_from_db()
        self.assertTrue(dispatch.cursor_expired(self.sub))

    def test_a_stored_type_no_longer_subscribable_is_not_read(self):
        # wants() refuses it, so it is never sent, so it is never missed; and a
        # subscription left with no usable type must not error.
        e1 = self.caught_up(event_types=["board.deleted"])
        prune(e1, self.event("board.deleted"))
        self.assertFalse(dispatch.cursor_expired(self.sub))

    def another_boards_event(self):
        # An empty table can hand out id 1, whose floor is 0: the test would
        # then pass whether or not the webhook path counts the floor.
        _, other = admin_and_board("Other floor board")
        return BoardEvent.objects.create(board_id=other.pk, event="card.created", data={})

    def test_cursor_zero_not_expired_by_a_type_outside_the_subscription(self):
        # Created on an empty board and never scanned: the first prune's floor
        # is above the cursor, and only events it could never receive went.
        self.set_cursor(0, last_scanned_at=None, event_types=["card.created"])
        self.another_boards_event()
        prune(self.event("card.moved"))
        self.assertGreater(BoardEventPruneMark.objects.get(board_id=self.board.pk).unrecorded_floor, 0)
        self.assertFalse(dispatch.cursor_expired(self.sub))
        new = self.event("card.created")
        rec, _ = self.run_with()
        self.assertTrue(self.sub.enabled)
        self.assertEqual([c["row"]["id"] for c in rec.calls], [new.pk])

    def test_cursor_zero_not_expired_by_per_user_or_admin_only_rows(self):
        self.set_cursor(0, last_scanned_at=None)
        self.another_boards_event()
        star = self.event("board.star_changed", data={"user_id": self.admin.pk}, actor_id=self.admin.pk)
        prune(star, self.event("share_link.updated", data={"enabled": True}))
        self.assertGreater(BoardEventPruneMark.objects.get(board_id=self.board.pk).unrecorded_floor, 0)
        self.assertFalse(dispatch.cursor_expired(self.sub))
        new = self.event()
        rec, _ = self.run_with()
        self.assertTrue(self.sub.enabled)
        self.assertEqual([c["row"]["id"] for c in rec.calls], [new.pk])

    def test_cursor_zero_expired_by_a_subscribed_type(self):
        # The same first prune, with one event it could have received in it.
        self.set_cursor(0, last_scanned_at=None, event_types=["card.created"])
        prune(self.event("card.moved"), self.event("card.created"))
        self.assertTrue(dispatch.cursor_expired(self.sub))
        rec, _ = self.run_with()
        self.assertExpired(rec)

    def test_a_mark_with_no_type_detail_expires_a_cursor_zero_webhook(self):
        self.set_cursor(0, last_scanned_at=None, event_types=["card.created"])
        BoardEventPruneMark.objects.create(board_id=self.board.pk, max_pruned_id=5)
        self.assertTrue(dispatch.cursor_expired(self.sub))

    def test_a_2058_pruner_raising_the_mark_still_expires_after_a_first_recorded_prune(self):
        # A pruner from a main build between #2058 and #2079 writes only
        # max_pruned_id, on the row the current pruner created with 0 in it.
        self.set_cursor(0, last_scanned_at=None, event_types=["card.created"])
        prune(self.event("card.moved"))
        self.assertFalse(dispatch.cursor_expired(self.sub))
        BoardEventPruneMark.objects.filter(board_id=self.board.pk).update(max_pruned_id=5)
        self.assertTrue(dispatch.cursor_expired(self.sub))

    def test_a_mark_with_no_type_detail_expires_whatever_the_subscription(self):
        e1 = self.caught_up(event_types=["card.created"])
        BoardEventPruneMark.objects.create(board_id=self.board.pk, max_pruned_id=e1.pk + 10)
        self.assertTrue(dispatch.cursor_expired(self.sub))
        rec, _ = self.run_with()
        self.assertExpired(rec)

    def test_a_cursor_below_only_unwanted_marks_stays_on_the_idle_path(self):
        # The board-wide resume point is above this cursor for as long as
        # nothing newer arrives; the run must still not read the feed.
        e1 = self.caught_up(event_types=["card.created"])
        prune(e1, self.event("card.moved"))
        self.assertGreater(dispatch.latest_event_id(self.board.pk), self.sub.cursor)
        with patch("webhooks.dispatch.feed_queryset") as fq:
            rec, _ = self.run_with()
        fq.assert_not_called()
        self.assertEqual((rec.calls, self.sub.enabled), ([], True))

    def test_idle_path_still_reports_an_expired_cursor(self):
        # Newest row at or below the cursor, and a wanted row gone above it.
        e1 = self.caught_up()
        e2 = self.event()
        self.set_cursor(e1.pk)
        prune(e1, e2)
        self.assertEqual(dispatch.newest_event_id(self.board.pk), 0)
        rec, _ = self.run_with()
        self.assertExpired(rec)

    def test_expiry_costs_the_floor_and_type_marks_only(self):
        e1 = self.caught_up()
        with self.assertNumQueries(1):  # never pruned: the floor row is absent
            self.assertFalse(dispatch.cursor_expired(self.sub))
        prune(e1)
        with self.assertNumQueries(2):
            self.assertFalse(dispatch.cursor_expired(self.sub))

    def _idle_run_queries(self):
        """(board_events queries, prune-record queries) one idle dispatcher run makes."""
        with CaptureQueriesContext(connection) as ctx:
            rec, _ = self.run_with()
        self.assertEqual((rec.calls, self.sub.enabled), ([], True))
        sqls = [q["sql"] for q in ctx.captured_queries]
        return sum("board_events" in s for s in sqls), sum("board_event_prune_" in s for s in sqls)

    def test_idle_run_cost(self):
        # Every due subscription pays this on every run, so a board-wide resume
        # point creeping back in here would show: one MAX, then the marks.
        e1 = self.caught_up()
        self.assertEqual(self._idle_run_queries(), (1, 1))  # never pruned: no floor row
        prune(e1)
        self.assertEqual(self._idle_run_queries(), (1, 2))

    def test_caught_up_cursor_moves_to_newest_row(self):
        tail = self.event("board.star_changed", data={"user_id": self.admin.pk}, actor_id=self.admin.pk)
        self.run_with()
        self.assertEqual(self.sub.cursor, tail.pk)
        self.assertIsNotNone(self.sub.last_scanned_at)


class StandingTests(DispatcherBase):
    """D4: each way the configurer loses board-admin standing disables it."""

    def assertDisabledForStanding(self):
        self.event()
        rec, _ = self.run_with()
        self.assertEqual(rec.calls, [])
        self.assertEqual((self.sub.enabled, self.sub.disabled_reason), (False, "creator_lost_access"))

    def _configure_as(self, user):
        WebhookSubscription.objects.filter(pk=self.sub.pk).update(configured_by=user)

    def test_demotion(self):
        other = _make_user()
        _make_membership(self.board, other, "admin")
        self._configure_as(other)
        BoardMembership.objects.filter(board=self.board, user=other).update(role="member")
        self.assertDisabledForStanding()

    def test_removal(self):
        other = _make_user()
        _make_membership(self.board, other, "admin")
        self._configure_as(other)
        BoardMembership.objects.filter(board=self.board, user=other).delete()
        self.assertDisabledForStanding()

    def test_deactivation(self):
        self.admin.is_active = False
        self.admin.save(update_fields=["is_active"])
        self.assertDisabledForStanding()

    def test_deletion_fails_closed(self):
        other = _make_user()
        _make_membership(self.board, other, "admin")
        self._configure_as(other)
        other.delete()
        self.sub.refresh_from_db()
        self.assertIsNone(self.sub.configured_by_id)
        self.assertDisabledForStanding()
        # The board's remaining admin is told.
        self.assertTrue(Notification.objects.filter(action_type="webhook_disabled", recipient=self.admin).exists())

    def test_loss_of_group_inherited_role(self):
        group = Group.objects.create(name="G", owner=self.admin)
        self.board.group = group
        self.board.save(update_fields=["group"])
        gadmin = _make_user()
        gm = GroupMembership.objects.create(group=group, user=gadmin, role="admin")
        self._configure_as(gadmin)
        self.event()
        rec, _ = self.run_with()
        self.assertTrue(self.sub.enabled)
        gm.role = "member"
        gm.save(update_fields=["role"])
        self.assertDisabledForStanding()

    def test_owner_without_membership_row_keeps_standing(self):
        BoardMembership.objects.filter(board=self.board, user=self.admin).delete()
        self.event()
        rec, _ = self.run_with()
        self.assertTrue(self.sub.enabled)
        self.assertEqual(len(rec.calls), 1)


class IsolationTests(DispatcherBase):
    """One webhook's trouble does not cost the others their turn."""

    def setUp(self):
        super().setUp()
        self.other = make_subscription(self.board, self.admin, secret=GOLDEN_SECRET)
        self.event()

    def test_deleted_during_a_failing_post_does_not_abort_the_run(self):
        calls = []

        def post(url, body, headers, **kwargs):
            sid = int(headers["X-Visiban-Subscription-Id"])
            calls.append(sid)
            if len(calls) == 1:
                WebhookSubscription.objects.filter(pk=sid).delete()
                raise EgressError("connection_failed")
            return 200

        with patch("visiban.egress.guarded_post", post):
            result = dispatch.run_once()
        self.assertEqual(len(calls), 2)
        self.assertEqual(result.errored, 0)
        self.assertEqual(result.delivered, 1)

    def test_an_unexpected_error_is_isolated_and_logs_no_text(self):
        real = dispatch._deliver
        seen = []

        def flaky(sub_id, *args, **kwargs):
            seen.append(sub_id)
            if len(seen) == 1:
                raise RuntimeError("https://hooks.example.com/s3cr3tpath")
            return real(sub_id, *args, **kwargs)

        with patch("visiban.egress.guarded_post", Recorder()), patch.object(dispatch, "_deliver", flaky), self.assertLogs("webhooks", level=logging.ERROR) as logs:
            result = dispatch.run_once()
        self.assertEqual((len(seen), result.errored, result.delivered), (2, 1, 1))
        text = "\n".join(logs.output)
        self.assertIn("error=RuntimeError", text)
        self.assertNotIn("s3cr3tpath", text)


@ENABLED
@override_settings(NOTIFICATION_EMAIL_ASYNC=True, WEBHOOK_DISABLE_AFTER_FAILURES=1)
class OneShotEmailTests(TransactionTestCase):
    """The async send thread is a daemon: a command that exits at once kills it."""

    def _setup_failing_webhook(self):
        admin, board = admin_and_board()
        EmailAddress.objects.create(user=admin, email=admin.email, verified=True, primary=True)
        make_subscription(board, admin, secret=GOLDEN_SECRET)
        BoardEvent.objects.create(board_id=board.pk, event="card.created", data={"id": 1})

    def _slow_send(self, sent):
        def send(messages, ids):
            time.sleep(0.5)
            sent.extend(messages)
            return len(messages)

        return send

    def test_one_shot_waits_for_the_notice_email(self):
        self._setup_failing_webhook()
        sent = []
        with patch("visiban.egress.guarded_post", Recorder(500)), patch("boards.notifications_email._send_batch", self._slow_send(sent)):
            call_command("dispatch_webhooks", stdout=StringIO())
            # Nothing else waits: this is the moment the process would exit.
            self.assertEqual(len(sent), 1)

    def test_one_shot_drains_even_when_the_run_raises(self):
        with patch.object(dispatch, "run_once", side_effect=RuntimeError("boom")), patch("boards.notifications_email.wait_for_pending_email", return_value=True) as wait:
            with self.assertRaises(RuntimeError):
                call_command("dispatch_webhooks", stdout=StringIO())
        wait.assert_called_once()

    def test_wait_is_bounded(self):
        release = threading.Event()
        thread = threading.Thread(target=release.wait, name=EMAIL_THREAD_NAME, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(release.set)
        self.assertFalse(wait_for_pending_email(0.05))
        release.set()
        thread.join()
        self.assertTrue(wait_for_pending_email(0.05))


class CommandTests(DispatcherBase):
    def test_one_shot_command(self):
        self.event()
        out = StringIO()
        with patch("visiban.egress.guarded_post", Recorder()):
            call_command("dispatch_webhooks", stdout=out)
        self.assertIn("1 delivered", out.getvalue())

    @override_settings(WEBHOOKS_ENABLED=False)
    def test_disabled_command_writes_nothing(self):
        out = StringIO()
        call_command("dispatch_webhooks", verbosity=2, stdout=out)
        self.assertIn("disabled", out.getvalue())


class LoopCommandTests(DispatcherBase):
    def test_loop_runs_until_stopped_and_survives_a_failing_run(self):
        import threading

        runs = []

        def fake_run_once():
            runs.append(1)
            if len(runs) == 1:
                raise RuntimeError("database went away")
            return dispatch.RunResult(delivered=1, subscriptions=1)

        waits = []

        def fake_wait(self, timeout=None):
            waits.append(timeout)
            if len(waits) >= 2:
                self.set()
            return self.is_set()

        out, err = StringIO(), StringIO()
        with patch("webhooks.dispatch.run_once", fake_run_once), patch.object(threading.Event, "wait", fake_wait), patch(
            "webhooks.management.commands.dispatch_webhooks.signal.signal"
        ) as sig:
            call_command("dispatch_webhooks", "--loop", "--interval", "0.5", stdout=out, stderr=err)
        self.assertEqual(len(runs), 2)
        self.assertEqual(waits, [1.0, 1.0])  # the interval floor is one second
        self.assertIn("dispatch run failed: RuntimeError", err.getvalue())
        self.assertNotIn("database went away", err.getvalue())
        self.assertIn("1 delivered", out.getvalue())
        self.assertEqual(sig.call_count, 2)  # SIGTERM and SIGINT


class SeedTests(TestCase):
    @override_settings(DEBUG=True)
    def test_seed_demo_data_creates_no_subscriptions(self):
        call_command("seed_demo_data", stdout=StringIO(), stderr=StringIO())
        self.assertFalse(WebhookSubscription.objects.exists())


class ReportedCursorTests(DispatcherBase):
    """A run moves the stored cursor as before; the API reports it on the webhook's feed (#2135)."""

    def setUp(self):
        super().setUp()
        self.member = _make_user(email="reported-run-member@example.com")
        _make_membership(self.board, self.member, "member")
        self.client = APIClient()
        self.client.force_login(self.admin)

    def members_star(self):
        return self.event("board.star_changed", data={"user_id": self.member.pk}, actor_id=self.member.pk)

    def reported(self):
        r = self.client.get(f"/api/v1/boards/{self.board.pk}/webhooks/{self.sub.pk}/")
        self.assertEqual(r.status_code, 200)
        return r.data["last_delivered_event_id"]

    def test_tail_advance_past_a_per_user_row_is_reported_at_the_last_delivered_row(self):
        p1 = self.event()
        star = self.members_star()
        rec, _ = self.run_with()
        self.assertEqual([c["row"]["id"] for c in rec.calls], [p1.pk])
        # Stored: past the per-user row, as before, so the next run is idle.
        self.assertEqual(self.sub.cursor, star.pk)
        self.assertEqual(self.reported(), p1.pk)
        self.assertEqual(dispatch.reported_cursor(self.sub), p1.pk)

    def test_delivery_after_the_change_is_exactly_once_with_nothing_replayed(self):
        p1 = self.event()
        self.members_star()
        self.event("share_link.updated", data={"board_uid": "x", "active": True})
        rec, _ = self.run_with()
        self.assertEqual([c["row"]["id"] for c in rec.calls], [p1.pk])
        reported = self.reported()
        self.assertEqual(reported, p1.pk)
        p2 = self.event("card.moved")
        rec, _ = self.run_with()
        self.assertEqual([c["row"]["id"] for c in rec.calls], [p2.pk])
        self.assertEqual((self.sub.cursor, self.reported()), (p2.pk, p2.pk))
        rec, _ = self.run_with()
        self.assertEqual(rec.calls, [])

    def test_a_webhook_created_at_a_per_user_row_delivers_the_next_event_once(self):
        before = self.event()
        star = self.members_star()
        # The start point create and `resume_from: latest` store (the API tests
        # cover those endpoints).
        WebhookSubscription.objects.filter(pk=self.sub.pk).update(cursor=dispatch.latest_event_id(self.board.pk))
        self.sub.refresh_from_db()
        self.assertEqual((self.sub.cursor, self.reported()), (star.pk, before.pk))
        after = self.event()
        rec, _ = self.run_with()
        self.assertEqual([c["row"]["id"] for c in rec.calls], [after.pk])
        rec, _ = self.run_with()
        self.assertEqual(rec.calls, [])

    def test_ordinary_board_reports_the_stored_cursor(self):
        ids = [self.event(f"card.{n}").pk for n in ("created", "moved")]
        self.run_with()
        self.assertEqual((self.sub.cursor, self.reported()), (ids[-1], ids[-1]))
