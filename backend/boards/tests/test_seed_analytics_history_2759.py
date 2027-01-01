"""#2759: the seeded demo boards and the gallery samples carry Analytics-grade history.

The floors are read through the real ``metrics/swimlanes/`` endpoint on a
90-day window, the view the hosted demo and a new user's first sample board
open on, so a future seed or sample edit cannot quietly thin the history out
again:

* every board with 3+ lanes: at least 3 lanes with a status verdict, at
  least 2 with a trend, and a non-zero blocked share in at least half its lanes;
* a board with one or two lanes (#2774): every lane has a verdict and a trend,
  and at least one lane has a non-zero blocked share;
* every gated stage (a column with sub-columns) reports a work/wait split;
* the generic demo board: a lane median in every lane.
"""

import dataclasses
import io
import os
import json
import math
from unittest import mock

import pytest
from django.test import SimpleTestCase, TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import User
from boards.management.commands import seed_demo_data as seed_module
from boards.management.commands import _analytics_plan as planner
from boards.management.commands._analytics_history import HISTORY_TITLE_MARK
from boards.models import Board, Card, SubColumn
from boards.tests.test_sample_boards import MANIFEST, SAMPLE_DIR
from boards.tests.test_seed_demo_data import (
    _DEMO_SITE_SETTINGS, BOARD_NAME, GALLERY_NAMES, _demo_site_without_gallery, _frozen_now, _seed,
)
from boards.views.import_export import BoardImportThrottle

WINDOW = {"days": 90}


def swimlane_floors(client, board):
    """``(lanes, with a verdict, with a trend, with blocked time, finished per lane)``."""
    resp = client.get(f"/api/v1/boards/{board.pk}/metrics/swimlanes/", WINDOW)
    assert resp.status_code == 200, resp.content
    rows = resp.json()["swimlanes"]
    return (
        len(rows),
        sum(1 for r in rows if r["status"] is not None),
        sum(1 for r in rows if r["trend"] is not None),
        sum(1 for r in rows if (r["blocked_share"] or 0) > 0),
        [r["finished"] for r in rows],
    )


def gated_stage_waits(client, board):
    """``{stage name: its dwell row}`` for every column with sub-columns."""
    gated = set(
        SubColumn.objects.filter(column__board=board).values_list("column__uid", flat=True).distinct()
    )
    resp = client.get(f"/api/v1/boards/{board.pk}/metrics/dwell/", WINDOW)
    assert resp.status_code == 200, resp.content
    return {c["column_name"]: c for c in resp.json()["columns"] if c["column_uid"] in gated}


class FloorAssertions:
    def assert_floors(self, client, board):
        lanes, verdicts, trends, blocked, finished = swimlane_floors(client, board)
        if lanes >= 3:
            self.assertGreaterEqual(verdicts, 3, (board.name, finished))
            self.assertGreaterEqual(trends, 2, (board.name, finished))
            self.assertGreaterEqual(blocked, math.ceil(lanes / 2), board.name)
        else:
            self.assertGreater(lanes, 0, board.name)
            self.assertEqual(verdicts, lanes, (board.name, finished))
            self.assertEqual(trends, lanes, (board.name, finished))
            self.assertGreaterEqual(blocked, 1, board.name)
        for name, row in gated_stage_waits(client, board).items():
            # Additive #2360 fields: null for a stage with no sub-columns, and a
            # withheld p50 under the 5-sample floor. A wait of zero everywhere
            # would mean the gate history never reached the last sub-column.
            self.assertIsNotNone(row["work_percentiles"], (board.name, name))
            self.assertIsNotNone(row["wait_percentiles"], (board.name, name))
            self.assertGreater(row["wait_percentiles"]["p50"] or 0, 0, (board.name, name))
            self.assertGreater(row["work_percentiles"]["p50"] or 0, 0, (board.name, name))
        if os.environ.get("SEED_2759_REPORT"):
            rows = client.get(f"/api/v1/boards/{board.pk}/metrics/swimlanes/", WINDOW).json()["swimlanes"]
            print("REPORT", board.name, lanes, verdicts, trends, blocked, finished,
                  [r["status"] for r in rows], [(r["trend"] or {}).get("direction") for r in rows],
                  [r["blocked_share"] for r in rows], sorted(gated_stage_waits(client, board)))


class ReworkColumnPlanTests(SimpleTestCase):
    """A column a card enters only when it is sent back (#3529)."""

    def test_most_cards_skip_the_column_and_nothing_else_about_them_changes(self):
        plain = planner.plan("Deal Desk", 4, 3)
        for before, after in zip(plain, planner.plan("Deal Desk", 4, 3, rework_step=2), strict=True):
            through = before.seq % planner.REWORK_EVERY == 0
            self.assertEqual(after.arrivals, [a for a in before.arrivals if through or a[0] != 2])
            self.assertEqual(
                dataclasses.replace(after, arrivals=None, block=None), dataclasses.replace(before, arrivals=None, block=None),
            )
            if before.block:
                self.assertEqual((after.block.start, after.block.end), (before.block.start, before.block.end))
                # The block began in the column the card was in at the time.
                self.assertGreaterEqual(after.arrivals[after.block.step][1], after.block.start)
                self.assertLess(after.arrivals[after.block.step + 1][1], after.block.start)
        self.assertTrue(any(card.block and card.seq % planner.REWORK_EVERY for card in plain))

    def test_a_column_that_cannot_be_skipped_is_refused(self):
        for step, gated in ((0, None), (3, None), (2, 2)):
            with self.subTest(step=step), self.assertRaises(ValueError):
                planner.plan("Deal Desk", 4, 3, rework_step=step, gated_step=gated, gate_count=1)


@pytest.mark.slow
class SampleAnalyticsFloorTests(FloorAssertions, TestCase):
    """Each gallery sample, imported the way "Create from sample" imports it."""

    def setUp(self):
        patcher = mock.patch.object(BoardImportThrottle, "allow_request", return_value=True)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.user = User.objects.create_user(username="importer", password="pass")
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_every_sample_meets_the_swimlanes_floors(self):
        for entry in MANIFEST:
            with self.subTest(entry["id"]):
                f = io.BytesIO((SAMPLE_DIR / entry["file"]).read_bytes())
                f.name = entry["file"]
                resp = self.client.post(
                    "/api/v1/boards/import/",
                    {"file": f, "options": json.dumps({"shift_dates_from": entry["date_anchor"]})},
                    format="multipart",
                )
                self.assertEqual(resp.status_code, 201, resp.content)
                self.assert_floors(self.client, Board.objects.get(pk=resp.json()["id"]))

    def test_history_cards_are_archived_so_the_board_face_is_unchanged(self):
        for entry in MANIFEST:
            data = json.loads((SAMPLE_DIR / entry["file"]).read_text(encoding="utf-8"))
            history = [c for c in data["cards"] if HISTORY_TITLE_MARK in c["title"]]
            with self.subTest(entry["id"]):
                self.assertTrue(history)
                self.assertTrue(all(c.get("archived_at") for c in history))
                live = sum(1 for c in data["cards"] if not c.get("archived_at"))
                self.assertEqual(live, entry["card_count"])


@pytest.mark.slow
@override_settings(**_DEMO_SITE_SETTINGS)
class DemoSiteAnalyticsFloorTests(FloorAssertions, TestCase):
    """Every hosted-demo board after a fresh ``--demo-site`` reset.

    One seed for the whole class: the tests only read it (the reseed test
    wipes and reseeds inside its own rolled-back transaction), and a demo
    seed is the dominant cost of ``backend-test-slow``.
    """

    @classmethod
    def setUpTestData(cls):
        # Kept so the reseed test can repeat this seed's clock: the class can
        # straddle UTC midnight, which moves every history stamp a day (#2812).
        cls.seeded_at = timezone.now()
        with _frozen_now(cls.seeded_at):
            _seed(demo_site=True)

    def test_every_showcase_board_meets_the_swimlanes_floors(self):
        from boards.management.commands.seed_demo_data import DEMO_SITE_BOARDS

        client = APIClient()
        for spec in DEMO_SITE_BOARDS:
            board = Board.objects.get(name=spec["name"])
            client.force_authenticate(board.owner)
            with self.subTest(spec["name"]):
                self.assert_floors(client, board)

    def _assert_gated_movement_fields(self, board, stage_names):
        """History cards' moves into and out of a gated stage carry move_card's gate fields (#2759)."""
        from boards.models import CardMovement

        gated = [
            c for c in board.columns.all()
            if c.name in stage_names and SubColumn.objects.filter(column=c).count() > 1
        ]
        self.assertTrue(gated, f"{board.name} has no gated stage among {stage_names}")
        history = list(board.cards.filter(title__contains=HISTORY_TITLE_MARK))
        for stage in gated:
            gates = SubColumn.objects.filter(column=stage).count() - 1
            into = CardMovement.objects.filter(card__in=history, to_column=stage).exclude(from_column=stage)
            out = CardMovement.objects.filter(card__in=history, from_column=stage).exclude(to_column=stage)
            self.assertTrue(into.exists() and out.exists())
            first_name = SubColumn.objects.filter(column=stage).earliest("position").name
            for mv in into:
                self.assertEqual(mv.to_gates_passed, 0)
                self.assertEqual(mv.to_sub_column_name, first_name)
            for mv in out:
                self.assertEqual(mv.from_gates_passed, gates)
                self.assertEqual(mv.from_gates_open, 0)

    def test_every_demo_board_with_sub_columns_has_gated_movement_fields(self):
        checked = 0
        for board in Board.objects.all():
            if not SubColumn.objects.filter(column__board=board).exists():
                continue
            if not board.cards.filter(title__contains=HISTORY_TITLE_MARK).exists():
                continue
            stages = {
                c.name for c in board.columns.all()
                if SubColumn.objects.filter(column=c).count() > 1
            }
            with self.subTest(board.name):
                self._assert_gated_movement_fields(board, stages)
                checked += 1
        self.assertGreaterEqual(checked, 7)

    def test_every_history_block_has_its_blocked_and_unblocked_activity(self):
        """block_card / unblock_card write one activity beside each CardBlock row (#2759)."""
        from boards.models import CardActivity, CardBlock

        total = 0
        for board in Board.objects.all():
            history = board.cards.filter(title__contains=HISTORY_TITLE_MARK)
            for block in CardBlock.objects.filter(card__in=history):
                total += 1
                with self.subTest(f"{board.name}: {block.card_title}"):
                    blocked = CardActivity.objects.filter(
                        card=block.card, event_type=CardActivity.EventType.BLOCKED,
                        created_at=block.blocked_at,
                    )
                    unblocked = CardActivity.objects.filter(
                        card=block.card, event_type=CardActivity.EventType.UNBLOCKED,
                        created_at=block.unblocked_at,
                    )
                    self.assertEqual(blocked.count(), 1)
                    self.assertEqual(unblocked.count(), 1)
        self.assertGreater(total, 0)

    def test_software_team_review_moves_carry_gate_counts(self):
        self._assert_gated_movement_fields(Board.objects.get(name="Software Team"), {"Review"})

    def test_overlay_gate_moves_carry_gate_counts(self):
        self._assert_gated_movement_fields(
            Board.objects.get(name="Sales Territory (Overlay)"), {"Validate", "Commercial"},
        )

    # Not named ``test_a_...`` (#3312): pytest runs a TestCase's tests in name
    # order and the first one also pays the class seed in its setup, so that
    # name put the class seed and this reseed in one test, against the 300 s
    # faulthandler_timeout backend-test-slow had then (900 s since #3541).
    def test_same_day_reseed_writes_the_same_history(self):
        history = Card.objects.filter(title__contains=HISTORY_TITLE_MARK)

        def snapshot():
            return sorted(history.values_list("board__name", "title", "created_at", "archived_at"))

        first = snapshot()
        self.assertTrue(first)
        # Every showcase board (the Trello import and the overlay's late gate
        # passes included) and Team Board, the one-or-two-lane plan (#2774),
        # but no other gallery board (#3312, as #3169 did for the board
        # reseed): those are most of a demo seed's cost, run through the same
        # writer as Team Board, and the sample drift check reseeds them.
        keep = {"Team Board"}
        reseeded = [
            spec["name"] for spec in seed_module.DEMO_SITE_BOARDS
            if spec["name"] not in GALLERY_NAMES or spec["name"] in keep
        ]
        before_ids = set(history.filter(board__name__in=reseeded).values_list("pk", flat=True))
        with _frozen_now(self.seeded_at), _demo_site_without_gallery(keep=keep):
            _seed(demo_site=True, wipe=True)
        # The wipe and reseed really ran: those boards' history cards are new rows.
        after_ids = set(history.filter(board__name__in=reseeded).values_list("pk", flat=True))
        self.assertTrue(after_ids)
        self.assertFalse(before_ids & after_ids)
        # The anchor is the reset day, so a same-day reseed repeats every stamp
        # (and the gallery boards it left alone are unchanged).
        self.assertEqual(first, snapshot())


@override_settings(DEBUG=True)
class GenericDemoBoardAnalyticsTests(TestCase):
    def test_every_lane_has_a_median(self):
        _seed()
        board = Board.objects.get(name=BOARD_NAME)
        client = APIClient()
        client.force_authenticate(board.owner)
        resp = client.get(f"/api/v1/boards/{board.pk}/metrics/swimlanes/", WINDOW)
        self.assertEqual(resp.status_code, 200, resp.content)
        rows = resp.json()["swimlanes"]
        self.assertTrue(rows)
        for row in rows:
            self.assertIsNotNone(row["median_days"], row["name"])
