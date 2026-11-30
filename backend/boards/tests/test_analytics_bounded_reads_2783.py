"""Analytics reads follow the requested range, not the board's lifetime (#2783)."""
import datetime
from unittest import mock

from django.db import connection
from django.test.utils import CaptureQueriesContext

from boards.models import CardBlock, CardMovement, Label
from boards.services import flow_grouping
from boards.services import flow_metrics as fm
from boards.tests.test_flow_metrics import EndpointFixture


class BoundedReadTests(EndpointFixture):
    def setUp(self):
        super().setUp()
        self.now = datetime.datetime(2026, 11, 18, 12, 0, tzinfo=datetime.timezone.utc)
        self.label = Label.objects.create(board=self.board, name="Bug", color="#ff0000")
        self.recent = self.path(self.backlog, 20, self.doing, 10, self.done, 5)
        self.old = self.path(self.backlog, 400, self.doing, 390, self.done, 380, archived=370)
        for card in (self.recent, self.old):
            card.labels.add(self.label)
        self.range = fm.rolling_range(30, now=self.now, zone=fm.zone_of(self.board))

    def columns(self):
        return list(self.board.columns.order_by("position"))

    def test_group_keys_are_read_only_for_the_loaded_cards(self):
        flow = fm.load_range_flow(self.board, self.range, now=self.now)
        self.assertEqual([c.id for c in flow.cards], [self.recent.pk])
        grouping = flow_grouping.load_grouping(self.board, flow, "label")
        self.assertEqual(grouping.keys_by_card, {self.recent.pk: (str(self.label.pk),)})

    def test_group_keys_survive_chunking(self):
        flow = fm.load_board_flow(self.board, now=self.now)
        whole = flow_grouping.load_grouping(self.board, flow, "label")
        with mock.patch.object(flow_grouping, "_ID_CHUNK", 1), CaptureQueriesContext(connection) as ctx:
            chunked = flow_grouping.load_grouping(self.board, flow, "label")
        self.assertEqual(len(ctx.captured_queries), len(flow.cards))
        self.assertEqual(chunked, whole)

    def test_recent_completions_use_the_board_scoped_movement_read(self):
        columns = self.columns()
        with CaptureQueriesContext(connection) as ctx:
            flow = fm.load_recent_completions(self.board, self.range, columns=columns)
        self.assertEqual([c.id for c in flow.cards], [self.recent.pk])
        sql = " ".join(q["sql"] for q in ctx.captured_queries)
        self.assertNotIn("EXISTS(SELECT 1 AS \"a\" FROM \"card_movements\"", sql)
        self.assertIn('"board_id" IS NULL', sql)

    def test_recent_completions_keep_rows_written_without_a_board(self):
        CardMovement.objects.filter(card=self.recent).update(board=None)
        flow = fm.load_recent_completions(self.board, self.range, columns=self.columns())
        self.assertEqual([c.id for c in flow.cards], [self.recent.pk])

    def test_block_rows_are_read_once_for_the_metrics_and_the_swimlane_split(self):
        """The MCP ``board_flow_metrics`` tool asks one flow for both."""
        CardBlock.objects.create(
            board=self.board, card=self.recent, column=self.doing, reason="x",
            blocked_at=self.ago(9), unblocked_at=self.ago(8),
        )
        flow = fm.load_range_flow(self.board, self.range, now=self.now)
        with CaptureQueriesContext(connection) as ctx:
            fm.blocked_time_and_summary(flow, self.range)
            fm.split_by_swimlane(flow, self.range)
        reads = [q["sql"] for q in ctx.captured_queries if q["sql"].startswith('SELECT "card_blocks"."card_id"')]
        self.assertEqual(len(reads), 1, reads)

    def test_an_empty_first_page_of_movements_is_not_counted(self):
        url = f"/api/v1/boards/{self.board.pk}/movements/"
        with CaptureQueriesContext(connection) as ctx:
            body = self.client.get(url, {"moved_before": "2000-01-01"}).json()
        self.assertEqual((body["count"], body["results"]), (0, []))
        self.assertFalse([q for q in ctx.captured_queries if "COUNT(*)" in q["sql"]])
        # Past the end the page is empty too, and only a count knows the total.
        total = CardMovement.objects.filter(board=self.board).count()
        self.assertEqual(self.client.get(url, {"offset": 500}).json()["count"], total)
