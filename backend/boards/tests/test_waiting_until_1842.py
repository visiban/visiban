"""A manual block with a "Waiting until" date (#1842).

Grouped by the thing that can break:

* ``WaitingRuleTests`` — the one rule, in Python and SQL, against the fixture
  the browser reads too; both refuse to answer without "today".
* ``BlockUntilWriteTests`` — set, renew, clear, unblock: history, version,
  broadcast, and what does not touch the date (a column move).
* ``BlockUntilRbacTests`` / ``BlockUntilValidationTests`` — the boundary.
* ``WaitingSurfacesTests`` — one waiting card asserted on every surface that
  judges staleness or asks someone to act, and that expiry needs no write.
* ``WaitingRollupTests`` — the parent card's child progress.
* ``WaitingExportImportTests`` / ``WaitingAdminTests`` — the other writers.
"""

import datetime
import io
import json
from pathlib import Path
from unittest.mock import patch

from django.contrib.admin.sites import AdminSite
from django.core.management import call_command
from django.db import connection
from django.test import SimpleTestCase, TestCase, override_settings
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from boards.card_signals import (
    MAX_WAITING_DAYS, actionable_blocked_q, blocked_q, is_waiting, signal_today, waiting_q,
)
from boards.models import Board, Card, CardActivity, CardBlock, CardMovement, CardParentLink, CardRelation, Notification
from boards.serializers import CardSerializer, PublicCardSerializer, _annotate_is_stale, _card_queryset, _row_is_stale
from boards.services import cards as card_services
from boards.services.card_links import rollups_for_viewer
from boards.services.date_shift import shift_board_dates
from boards.services.errors import CardNotBlocked
from boards.services.health_compute import attention_counts_for_boards, lane_counts
from boards.services.staleness import StaleRule, stale_age_start, stale_age_start_expression
from boards.tests.conftest import (
    _make_board, _make_card, _make_column, _make_membership, _make_swimlane, _make_user,
)
from boards.tests.test_card_blocked_state import _BlockTestBase, _render

ET = CardActivity.EventType
CASES = json.loads((Path(__file__).parent / "fixtures" / "waiting_rule_cases.json").read_text())["cases"]


def _instant(value):
    return datetime.datetime.fromisoformat(value.replace("Z", "+00:00"))


def _day(offset):
    return signal_today() + datetime.timedelta(days=offset)


class WaitingRuleTests(TestCase):

    def test_python_and_sql_match_every_fixture_case(self):
        board = _make_board(_make_user())
        column, lane = _make_column(board), _make_swimlane(board)
        for index, case in enumerate(CASES):
            with self.subTest(case["name"]):
                until = datetime.date.fromisoformat(case["blocked_until"]) if case["blocked_until"] else None
                now = _instant(case["now"])
                card = _make_card(
                    column, lane, position=index,
                    blocked_at=now - datetime.timedelta(days=5) if case["blocked"] else None, blocked_until=until,
                )
                with patch("django.utils.timezone.now", return_value=now), override_settings(INSTANCE_TIMEZONE=case["tz"]):
                    today = signal_today()
                    self.assertIs(is_waiting(card.blocked_at, until, today), case["waiting"])
                    self.assertIs(Card.objects.filter(waiting_q(today), pk=card.pk).exists(), case["waiting"])
                    # The rule carries the same date, so a payload built from it agrees.
                    rule = StaleRule.for_board(board, now)
                    self.assertEqual(rule.today, today)
                    # Actionable is the complement within blocked cards.
                    self.assertIs(
                        Card.objects.filter(actionable_blocked_q(today), pk=card.pk).exists(),
                        case["blocked"] and not case["waiting"],
                    )

    def test_the_fixture_covers_both_sides_of_the_date_in_another_zone(self):
        zones = {(c["tz"], c["waiting"]) for c in CASES}
        self.assertLessEqual({("America/Los_Angeles", True), ("America/Los_Angeles", False)}, zones)


class WaitingAbsentInputTests(SimpleTestCase):
    """#1075: without a date to compare, refuse rather than read "not waiting"."""

    def test_no_today_raises(self):
        for call in (lambda: is_waiting(timezone.now(), _day(3), None), lambda: waiting_q(None),
                     lambda: actionable_blocked_q(None), lambda: stale_age_start_expression(None)):
            with self.assertRaises(ValueError):
                call()

    def test_staleness_callers_must_say_whether_the_card_waits(self):
        with self.assertRaises(TypeError):
            stale_age_start(column_entered_at=None, last_moved_at=None, created_at=timezone.now(),
                            planned_active=False, planned_released_at=None)
        with self.assertRaises(TypeError):
            stale_age_start_expression()
        with self.assertRaises(TypeError):
            StaleRule(cutoffs={}, default_cutoff=None)


class _UntilBase(_BlockTestBase):

    def _put(self, until, reason="Customer moved it", card=None, client=None, **extra):
        body = {"until": until.isoformat() if isinstance(until, datetime.date) else until, "reason": reason, **extra}
        return (client or self.client).put(self._url(card or self.card, "block/until"), body, format="json")

    def _block_until(self, until, reason="Vendor window", card=None):
        return self.client.post(
            self._url(card or self.card, "block"), {"reason": reason, "until": until.isoformat()}, format="json",
        )

    def _changes(self, card=None):
        return list(
            CardActivity.objects.filter(card=card or self.card, event_type=ET.BLOCK_UNTIL_CHANGED)
            .order_by("id").values_list("from_value", "to_value", "item_text")
        )


class BlockUntilWriteTests(_UntilBase):

    def test_a_block_without_a_date_is_unchanged(self):
        resp = self._block()
        self.assertIsNone(resp.data["blocked_until"])
        self.assertEqual(self._changes(), [])

    def test_block_with_a_date_stores_it_and_records_it(self):
        resp = self._block_until(_day(12))
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.data)
        self.assertEqual(resp.data["blocked_until"], _day(12).isoformat())
        self.assertTrue(resp.data["is_blocked"])
        self.assertEqual(self._changes(), [("", _day(12).isoformat(), "Vendor window")])

    def test_renewing_and_clearing_keep_the_block_and_every_date_it_held(self):
        self._block_until(_day(5))
        version = Card.objects.get(pk=self.card.pk).version
        self.assertEqual(self._put(_day(20)).data["version"], version + 1)
        resp = self._put(None, reason="")
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.assertIsNone(resp.data["blocked_until"])
        self.assertIsNotNone(resp.data["blocked_at"])
        self.assertTrue(CardBlock.objects.filter(card=self.card, unblocked_at__isnull=True).exists())
        self.assertEqual(self._changes(), [
            ("", _day(5).isoformat(), "Vendor window"),
            (_day(5).isoformat(), _day(20).isoformat(), "Customer moved it"),
            (_day(20).isoformat(), "", ""),
        ])

    def test_unblock_clears_the_date_and_records_it_even_after_it_passed(self):
        self._block_until(_day(5))
        Card.objects.filter(pk=self.card.pk).update(blocked_until=_day(-2))
        resp = self._unblock(resolution="Window happened")
        self.assertIsNone(resp.data["blocked_until"])
        self.assertIsNone(Card.objects.get(pk=self.card.pk).blocked_until)
        self.assertEqual(self._changes()[-1], (_day(-2).isoformat(), "", "Window happened"))

    def test_unblocking_an_undated_block_writes_no_date_row(self):
        res = self._block()
        self.assertEqual(res.status_code, 200)
        res = self._unblock()
        self.assertEqual(res.status_code, 200)
        self.assertEqual(self._changes(), [])

    def test_repeating_the_date_writes_nothing(self):
        self._block_until(_day(5))
        version = Card.objects.get(pk=self.card.pk).version
        self.broadcast.reset_mock()
        with self.captureOnCommitCallbacks(execute=True):
            resp = self._put(_day(5))
        self.assertEqual((resp.status_code, resp.data["version"]), (status.HTTP_200_OK, version))
        self.assertEqual(len(self._changes()), 1)
        self.broadcast.assert_not_called()

    def test_change_broadcasts_card_updated_only_after_commit(self):
        self._block()
        self.broadcast.reset_mock()
        with self.captureOnCommitCallbacks(execute=False) as callbacks:
            self._put(_day(5))
            self.broadcast.assert_not_called()
        for cb in callbacks:
            cb()
        self.assertEqual([c.args[1] for c in self.broadcast.call_args_list], ["card.updated"])
        self.assertEqual(self.broadcast.call_args_list[0].args[2]["blocked_until"], _day(5).isoformat())

    def test_a_card_with_no_open_block_is_409_and_keeps_no_date(self):
        resp = self._put(_day(5))
        self.assertEqual((resp.status_code, resp.data["code"]), (status.HTTP_409_CONFLICT, "card_not_blocked"))
        with self.assertRaises(CardNotBlocked):
            card_services.set_block_until(
                actor=self.owner, board=self.board, card_id=self.card.id, until=_day(5), reason="x", render=_render,
            )
        self.assertIsNone(Card.objects.get(pk=self.card.pk).blocked_until)

    def test_an_archived_card_is_404(self):
        self._block()
        Card.objects.filter(pk=self.card.pk).update(archived_at=timezone.now())
        self.assertEqual(self._put(_day(5)).status_code, status.HTTP_404_NOT_FOUND)

    def test_a_column_move_keeps_the_block_and_the_date(self):
        self._block_until(_day(5))
        target = _make_column(self.board, "Elsewhere", 7)
        resp = self.client.post(
            self._url(self.card, "move"), {"column_id": target.pk, "swimlane_id": self.lane.pk, "position": 0}, format="json",
        )
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.data)
        card = Card.objects.get(pk=self.card.pk)
        self.assertEqual((card.column_id, card.blocked_until), (target.pk, _day(5)))
        self.assertIsNotNone(card.blocked_at)
        self.assertEqual(len(self._changes()), 1)

    def test_patch_cannot_set_the_date(self):
        self._block()
        resp = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/", {"blocked_until": _day(5).isoformat()}, format="json",
        )
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.assertIsNone(resp.data["blocked_until"])

    def test_the_change_is_in_the_timeline_field_filter_with_its_reason(self):
        self._block()
        self._put(_day(5), reason="Moved to next week")
        resp = self.client.get(self._url(self.card, "timeline") + "?event_types=field")
        self.assertIn("block_until_changed", str(resp.data))
        self.assertIn("Moved to next week", str(resp.data))


class BlockUntilRbacTests(_UntilBase):

    def _client_for(self, role):
        user = _make_user(f"until_{role}")
        _make_membership(self.board, user, role=role)
        client = APIClient()
        client.force_authenticate(user)
        return user, client

    def test_viewer_and_collaborator_get_403_before_the_body_is_read(self):
        self._block()
        for role in ("viewer", "collaborator"):
            _, client = self._client_for(role)
            resp = client.put(self._url(self.card, "block/until"), {}, format="json")
            self.assertEqual(resp.status_code, status.HTTP_403_FORBIDDEN, role)

    def test_member_only_on_their_own_card(self):
        member, client = self._client_for("member")
        own = _make_card(self.col, self.lane, title="Mine", created_by=member, position=2)
        assigned = _make_card(self.col, self.lane, title="Assigned", created_by=self.owner, assignee=member, position=3)
        for card in (own, assigned):
            self._block(card=card)
        self.assertEqual(self._put(_day(5), card=own, client=client).status_code, status.HTTP_200_OK)
        # Being the assignee is not enough (owner ruling 2026-12-21).
        self.assertEqual(self._put(_day(5), card=assigned, client=client).status_code, status.HTTP_403_FORBIDDEN)

    def test_outsider_and_cross_board_ids_are_404(self):
        self._block()
        outsider = APIClient()
        stranger = _make_user("until_stranger")
        outsider.force_authenticate(stranger)
        self.assertEqual(self._put(_day(5), client=outsider).status_code, status.HTTP_404_NOT_FOUND)
        board = _make_board(stranger)
        card = _make_card(_make_column(board), _make_swimlane(board))
        resp = self.client.put(
            f"/api/v1/boards/{self.board.id}/cards/{card.id}/block/until/", {"until": None}, format="json",
        )
        self.assertEqual(resp.status_code, status.HTTP_404_NOT_FOUND)


class BlockUntilValidationTests(_UntilBase):

    def test_the_range_is_tomorrow_to_ninety_days_on_both_endpoints(self):
        last = _day(MAX_WAITING_DAYS)
        message = f"Pick a date from tomorrow to {last.isoformat()}."
        for bad in (_day(-1), _day(0), last + datetime.timedelta(days=1)):
            resp = self._block_until(bad)
            self.assertEqual((resp.status_code, resp.data["until"]), (status.HTTP_400_BAD_REQUEST, [message]))
        self.assertFalse(CardBlock.objects.filter(card=self.card).exists())
        self._block()
        for bad in (_day(0), last + datetime.timedelta(days=1)):
            self.assertEqual(self._put(bad).data["until"], [message])
        for good in (_day(1), last):
            self.assertEqual(self._put(good).status_code, status.HTTP_200_OK)

    def test_today_is_the_instance_zones(self):
        self._block()
        with (
            patch("boards.card_signals.timezone.now", return_value=_instant("2026-03-10T03:00:00Z")),
            override_settings(INSTANCE_TIMEZONE="America/Los_Angeles"),
        ):
            # Still March 9 there, so March 10 is tomorrow.
            self.assertEqual(self._put("2026-03-10").status_code, status.HTTP_200_OK)

    def test_a_date_needs_a_reason_and_clearing_does_not(self):
        self._block()
        for reason in ("", "   "):
            resp = self._put(_day(5), reason=reason)
            self.assertEqual(resp.data["reason"], ["Enter a reason for changing the date."])
        self._put(_day(5))
        self.assertEqual(self._put(None, reason="").status_code, status.HTTP_200_OK)

    def test_an_empty_body_is_400_not_a_clear(self):
        self._block_until(_day(5))
        resp = self.client.put(self._url(self.card, "block/until"), {}, format="json")
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(Card.objects.get(pk=self.card.pk).blocked_until, _day(5))


class WaitingSurfacesTests(TestCase):
    """One card, 40 days in a 14-day column, blocked: waiting, then past its date."""

    def setUp(self):
        self.owner = _make_user("waiting_owner")
        self.owner.notif_stale = True
        self.owner.save()
        self.board = _make_board(self.owner)
        self.board.staleness_threshold_days = 14
        self.board.save()
        self.col = _make_column(self.board, "Doing", 0)
        self.lane = _make_swimlane(self.board)
        now = timezone.now()
        self.card = _make_card(self.col, self.lane, title="Maintenance window", created_by=self.owner,
                               assignee=self.owner, blocked_at=now - datetime.timedelta(days=5),
                               blocked_reason="Vendor window", blocked_until=_day(12))
        entered = now - datetime.timedelta(days=40)
        Card.objects.filter(pk=self.card.pk).update(created_at=entered)
        movement = CardMovement.objects.create(card=self.card, to_column=self.col, to_swimlane=self.lane, moved_by=self.owner)
        CardMovement.objects.filter(pk=movement.pk).update(moved_at=entered)
        self.client = APIClient()
        self.client.force_authenticate(self.owner)

    def _set(self, **fields):
        Card.objects.filter(pk=self.card.pk).update(**fields)

    def _row(self):
        return _card_queryset(Card.objects.filter(pk=self.card.pk)).get()

    def _digest(self):
        Notification.objects.all().delete()
        call_command("notify_stale_cards", stdout=io.StringIO())
        return Notification.objects.filter(card=self.card, action_type=Notification.ActionType.STALE).count()

    def _surfaces(self):
        """``{surface: does it say stale / ask someone to act}`` for the card."""
        rule = StaleRule.for_board(self.board, timezone.now())
        base = f"/api/v1/boards/{self.board.pk}"
        full = self.client.get(f"{base}/full/").json()
        lane = lane_counts(self.board)[self.lane.pk]
        home = attention_counts_for_boards([self.board.pk])[self.board.pk]
        attention = self.client.get(f"{base}/metrics/attention/?days=30").json()
        mine = self.client.get("/api/v1/cards/mine/").json()["results"]
        return {
            "row": _row_is_stale(self._row()),
            "row with rule": _row_is_stale(self._row(), rule),
            "sql": _annotate_is_stale(Card.objects.filter(pk=self.card.pk), rule).get()._is_stale_annotated,
            "board payload": full["cards"][0]["is_stale"],
            "my cards": mine[0]["is_stale"],
            "digest": self._digest() > 0,
            "health stale": lane["stale"] > 0,
            "health blocked": lane["blocked"] > 0,
            "health flagged": lane["flagged"] > 0,
            "home stale": home["stale"] > 0,
            "home blocked": home["blocked"] > 0,
            "needs attention": [i["card_uid"] for i in attention["items"]] == [self.card.uid],
        }

    def test_waiting_is_quiet_on_every_surface_and_expiry_is_loud_with_no_write(self):
        surfaces = self._surfaces()
        self.assertEqual({k for k, v in surfaces.items() if v}, set())
        version = Card.objects.get(pk=self.card.pk).version
        # The date itself: only the clock moved.
        real_now = timezone.now()
        with patch("django.utils.timezone.now", return_value=real_now + datetime.timedelta(days=12)):
            surfaces = self._surfaces()
        self.assertEqual({k for k, v in surfaces.items() if not v}, set())
        card = Card.objects.get(pk=self.card.pk)
        self.assertEqual((card.version, card.blocked_at is None), (version, False))
        self.assertFalse(CardActivity.objects.filter(card=card).exists())

    def test_describing_surfaces_keep_the_card(self):
        payload = CardSerializer(self._row()).data
        self.assertTrue(payload["is_blocked"])
        self.assertEqual(payload["blocked_until"], _day(12).isoformat())
        self.assertTrue(Card.objects.filter(blocked_q(), pk=self.card.pk).exists())
        resp = self.client.get(f"/api/v1/boards/{self.board.pk}/cards/?blocked=true").json()
        rows = resp["results"] if isinstance(resp, dict) else resp
        self.assertEqual([c["id"] for c in rows], [self.card.pk])
        mine = self.client.get("/api/v1/cards/mine/").json()["results"][0]
        self.assertEqual((mine["is_blocked"], mine["blocked_until"]), (True, _day(12).isoformat()))

    def test_needs_attention_counts_what_it_left_out(self):
        url = f"/api/v1/boards/{self.board.pk}/metrics/attention/?days=30"
        self.assertEqual(self.client.get(url).json()["waiting_excluded"], 1)
        self._set(blocked_until=None)
        self.assertEqual(self.client.get(url).json()["waiting_excluded"], 0)

    def test_an_active_relation_still_blocks_a_waiting_card(self):
        blocker = _make_card(self.col, self.lane, title="Blocker", position=1)
        CardRelation.objects.create(from_card=blocker, to_card=self.card, relation_type=CardRelation.Type.BLOCKS)
        self.assertEqual(lane_counts(self.board)[self.lane.pk]["blocked"], 1)
        self.assertEqual(attention_counts_for_boards([self.board.pk])[self.board.pk]["blocked"], 1)
        body = self.client.get(f"/api/v1/boards/{self.board.pk}/metrics/attention/?days=30").json()
        item = next(i for i in body["items"] if i["card_uid"] == self.card.uid)
        # Listed for the relation: not stalled, and not explained by the wait's reason.
        self.assertIn("blocked", item["reasons"])
        self.assertNotIn("stalled", item["reasons"])
        self.assertIsNone(item["block_reason"])
        self.assertEqual(body["waiting_excluded"], 0)
        self.assertFalse(_row_is_stale(self._row()))

    def test_waiting_never_hides_overdue(self):
        self._set(due_date=_day(-3))
        counts = lane_counts(self.board)[self.lane.pk]
        self.assertEqual((counts["overdue"], counts["flagged"], counts["stale"]), (1, 1, 0))

    def test_the_heatmaps_stalled_list_follows(self):
        url = f"/api/v1/boards/{self.board.pk}/analytics/?days=30"
        def stalled():
            return [c["uid"] for lane in self.client.get(url).json()["swimlanes"] for c in lane["stalled_cards"]]

        self.assertNotIn(self.card.uid, stalled())
        self._set(blocked_until=None)
        self.assertIn(self.card.uid, stalled())

    def test_the_share_page_serializer_does_not_carry_the_date(self):
        self.assertNotIn("blocked_until", PublicCardSerializer().fields)

    def test_waiting_adds_no_query_to_a_board_read(self):
        def queries():
            with CaptureQueriesContext(connection) as ctx:
                self.client.get(f"/api/v1/boards/{self.board.pk}/full/")
            return len(ctx)
        queries()
        waiting = queries()
        self._set(blocked_until=None)
        self.assertEqual(queries(), waiting)


class WaitingRollupTests(TestCase):

    def test_a_waiting_child_is_blocked_and_waiting_and_is_not_idle_work(self):
        owner = _make_user("rollup_owner")
        parents, board = _make_board(owner), _make_board(owner)
        Board.objects.filter(pk=parents.pk).update(cards_can_have_children=True)
        parent = _make_card(_make_column(parents), _make_swimlane(parents))
        _make_column(board, "To do", 0)
        doing, lane = _make_column(board, "Doing", 1), _make_swimlane(board)
        now = timezone.now()
        blocked = dict(blocked_at=now, blocked_reason="Vendor")
        waiting = _make_card(doing, lane, position=0, blocked_until=_day(3), **blocked)
        both = _make_card(doing, lane, position=1, blocked_until=_day(3), **blocked)
        passed = _make_card(doing, lane, position=2, blocked_until=_day(0), **blocked)
        blocker = _make_card(doing, lane, position=3)
        CardRelation.objects.create(from_card=blocker, to_card=both, relation_type=CardRelation.Type.BLOCKS)
        moves = {waiting: 1, both: 9, passed: 20}
        for child, days in moves.items():
            CardParentLink.objects.create(parent=parent, child=child)
            row = CardMovement.objects.create(card=child, to_column=doing, to_swimlane=lane, moved_by=owner)
            CardMovement.objects.filter(pk=row.pk).update(moved_at=now - datetime.timedelta(days=days))
        rollup = rollups_for_viewer([parent.pk], owner)[parent.pk]
        self.assertEqual((rollup["blocked"], rollup["waiting"]), (3, 1))
        self.assertEqual(rollup["last_moved_at"], now - datetime.timedelta(days=9))
        # A viewer who cannot open the child board still gets the count only.
        self.assertEqual(rollups_for_viewer([parent.pk], None)[parent.pk], {"visible": False, "total": 3})

        client = APIClient()
        client.force_authenticate(owner)
        rows = client.get(f"/api/v1/boards/{parents.pk}/cards/{parent.pk}/children/").json()["results"]
        self.assertEqual(rows[0]["blocked_until"], _day(3).isoformat())
        view = client.get(f"/api/v1/boards/{parents.pk}/children-view/").json()
        row = view["rows"][0]
        self.assertEqual({c["id"]: c["blocked_until"] for c in row["children"]}[waiting.pk], _day(3).isoformat())
        self.assertEqual((row["rollup"]["blocked"], row["rollup"]["waiting"]), (3, 1))


class WaitingExportImportTests(_UntilBase):

    def _export(self):
        return json.loads(self.client.get(f"/api/v1/boards/{self.board.id}/export/?format=json").content)

    def _import(self, data, expect=status.HTTP_201_CREATED):
        f = io.BytesIO(json.dumps(data).encode())
        f.name = "board.json"
        resp = self.client.post("/api/v1/boards/import/", {"file": f}, format="multipart")
        self.assertEqual(resp.status_code, expect, getattr(resp, "data", resp.content))
        return resp

    def _imported(self, data):
        return Card.objects.get(board=Board.objects.get(pk=self._import(data).data["id"]), title="Waiting card")

    def _card(self, data):
        return next(c for c in data["cards"] if c["title"] == "Waiting card")

    def test_round_trip_keeps_the_date_and_its_history(self):
        self._block_until(_day(5))
        data = self._export()
        self.assertEqual(data["schema_version"], 2)  # additive, optional key
        card = self._imported(data)
        self.assertEqual(card.blocked_until, _day(5))
        self.assertEqual(self._changes(card), [("", _day(5).isoformat(), "Vendor window")])

    def test_a_file_without_the_key_imports_no_date(self):
        self._block_until(_day(5))
        data = self._export()
        del self._card(data)["blocked_until"]
        self.assertIsNone(self._imported(data).blocked_until)

    def test_a_date_without_a_block_is_dropped_and_a_far_one_is_capped(self):
        self._block_until(_day(5))
        data = self._export()
        self._card(data)["blocked_until"] = "2999-01-01"
        self.assertEqual(self._imported(data).blocked_until, _day(MAX_WAITING_DAYS))
        self._card(data)["blocked_until"] = "2020-01-01"
        self.assertEqual(self._imported(data).blocked_until, datetime.date(2020, 1, 1))
        self._card(data).update(blocked_at=None, blocked_reason="", blocked_until=_day(5).isoformat())
        self.assertIsNone(self._imported(data).blocked_until)

    def test_a_malformed_date_is_400(self):
        self._block_until(_day(5))
        data = self._export()
        for bad in ("soon", 7, ["2026-01-01"]):
            self._card(data)["blocked_until"] = bad
            self.assertIn("blocked_until", self._import(data, status.HTTP_400_BAD_REQUEST).data["detail"])

    def test_shifting_dates_moves_the_date_and_its_history(self):
        data = {"cards": [{
            "blocked_until": "2026-03-10",
            "activities": [{"event_type": "block_until_changed", "from_value": "", "to_value": "2026-03-10"}],
        }]}
        card = shift_board_dates(data, 10)["cards"][0]
        self.assertEqual(card["blocked_until"], "2026-03-20")
        self.assertEqual((card["activities"][0]["from_value"], card["activities"][0]["to_value"]), ("", "2026-03-20"))


class WaitingAdminTests(_UntilBase):

    def test_admin_shows_the_date_read_only_and_a_stale_form_cannot_write_it_back(self):
        from boards.admin import CardAdmin

        admin = CardAdmin(Card, AdminSite())
        self.assertIn("blocked_until", admin.readonly_fields)
        self._block()
        loaded = Card.objects.get(pk=self.card.pk)
        self._put(_day(5))
        request = type("Request", (), {"user": self.owner})()
        admin.save_model(request, loaded, form=None, change=True)
        self.assertEqual(Card.objects.get(pk=self.card.pk).blocked_until, _day(5))
