"""Per-row costs of the card timeline and the weight-limit broadcasts (#3359)."""

import datetime
from unittest import mock

from django.core.cache import cache
from django.db import connection
from django.db.models.signals import post_init
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import SiteSetting
from boards.models import CardActivity, CardGateTransition, CardMovement, Swimlane
from boards.serializers import SwimlaneSerializer
from boards.tests.conftest import _make_board, _make_card, _make_column, _make_swimlane, _make_user
from boards.views.swimlanes import _refetch_swimlane

SOURCES = (CardMovement, CardActivity, CardGateTransition)


class TimelinePageTests(TestCase):
    def setUp(self):
        self.user = _make_user()
        self.board = _make_board(self.user)
        self.col, self.col2 = _make_column(self.board), _make_column(self.board, name="Done", order=1)
        self.card = _make_card(self.col, _make_swimlane(self.board))
        self.now = timezone.now()
        # Three instants shared by all three sources, so most neighbors tie.
        for i in range(12):
            self.entries(self.now - datetime.timedelta(minutes=i % 3))
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.url = f"/api/v1/boards/{self.board.pk}/cards/{self.card.pk}/timeline/"

    def entries(self, at):
        rows = (
            CardMovement.objects.create(
                card=self.card, from_column=self.col, to_column=self.col2, moved_by=self.user,
            ),
            CardActivity.objects.create(
                card=self.card, event_type="title_change", from_value="a", to_value="b", actor=self.user,
            ),
            CardGateTransition.objects.create(
                card=self.card, column=self.col, kind=CardGateTransition.Kind.PASS, actor=self.user,
                from_index=0, to_index=1,
            ),
        )
        CardMovement.objects.filter(pk=rows[0].pk).update(moved_at=at)
        CardActivity.objects.filter(pk=rows[1].pk).update(created_at=at)
        CardGateTransition.objects.filter(pk=rows[2].pk).update(created_at=at)

    def get(self, **params):
        res = self.client.get(self.url, params)
        self.assertEqual(res.status_code, 200, res.content)
        return res.json()

    def test_order_is_newest_first_then_source_then_newest_id(self):
        ranked = {"move": 0, "gate": 1, "activity": 2}
        expected = sorted(
            [("move", m.pk, m.moved_at) for m in CardMovement.objects.all()]
            + [("gate", g.pk, g.created_at) for g in CardGateTransition.objects.all()]
            + [("activity", a.pk, a.created_at) for a in CardActivity.objects.all()],
            key=lambda e: (-e[2].timestamp(), ranked[e[0]], -e[1]),
        )
        self.assertEqual(
            [(e["kind"], e["id"]) for e in self.get(limit=200)["results"]], [(k, pk) for k, pk, _ in expected],
        )

    def test_pages_add_up_to_the_whole_timeline(self):
        whole = self.get(limit=200)
        self.assertEqual((whole["count"], len(whole["results"])), (36, 36))
        for size in (1, 5, 7):
            with self.subTest(size=size):
                walked = []
                for offset in range(0, 40, size):
                    page = self.get(limit=size, offset=offset)
                    self.assertEqual(page["count"], 36)
                    walked += page["results"]
                self.assertEqual(walked, whole["results"])

    def test_a_deep_page_loads_only_its_own_rows(self):
        loaded = []

        def on_init(sender, **kwargs):
            loaded.append(sender)

        for model in SOURCES:
            post_init.connect(on_init, sender=model)
        try:
            for offset in (0, 30):
                loaded.clear()
                self.assertEqual(len(self.get(limit=4, offset=offset)["results"]), 4)
                self.assertEqual(len(loaded), 4)
        finally:
            for model in SOURCES:
                post_init.disconnect(on_init, sender=model)


class LimitBroadcastTests(TestCase):
    def setUp(self):
        cache.clear()
        SiteSetting.get()
        self.user = _make_user()
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def switch(self, lanes):
        """Turn weight limits into card counts on a board with ``lanes`` limited lanes."""
        board = _make_board(self.user, name=f"b{lanes}", enforce_weight_limits=True)
        for i in range(lanes):
            Swimlane.objects.create(board=board, name=f"L{i}", position=i, weight_limit=10 + i)
        with mock.patch("boards.broadcast.record_board_event") as record, CaptureQueriesContext(connection) as ctx:
            res = self.client.post(f"/api/v1/boards/{board.pk}/weight-limits/", {"action": "card_counts"}, format="json")
        self.assertEqual(res.status_code, 200, res.content)
        frames = [c.args[2] for c in record.call_args_list if c.args[1] == "swimlane.updated"]
        # Not the weight average the service works out per lane: this is about the frames.
        reads = [
            q["sql"] for q in ctx.captured_queries
            if q["sql"].startswith("SELECT") and 'SUM("cards"."weight")' not in q["sql"]
        ]
        return board, frames, len(reads)

    def test_every_lane_is_broadcast_with_the_single_lane_payload(self):
        board, frames, _ = self.switch(4)
        lanes = board.swimlanes.order_by("position")
        self.assertEqual({f["id"] for f in frames}, {lane.pk for lane in lanes})
        for lane in lanes:
            frame = next(f for f in frames if f["id"] == lane.pk)
            self.assertEqual(frame, SwimlaneSerializer(_refetch_swimlane(lane)).data)

    def test_frame_reads_do_not_grow_with_the_number_of_lanes(self):
        self.switch(1)  # warms the per-process caches
        self.assertEqual(self.switch(2)[2], self.switch(9)[2])
