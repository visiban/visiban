"""Analytics correctness gaps (#2788, items a and c).

(a) History's ``moved_after``/``moved_before`` read days in the board's
    ``time_zone`` (UTC when null), the days the flow metrics bucket in.
(c) A card whose ``archived_at`` was cleared without an ``unarchived``
    movement has no open visit; Current dwell counts it in
    ``excluded_incomplete_history`` instead of dropping it silently.
"""
import datetime

from rest_framework.test import APIClient

from boards.models import Board, Card
from boards.services import flow_metrics as fm
from boards.tests.test_flow_metrics import ARCHIVED, UNARCHIVED, FlowFixture
from boards.views.analytics import _local_day_start

UTC = datetime.timezone.utc


class MovementsDayFilterZoneTests(FlowFixture):
    """A move at 09:00 on 2 June in Auckland is 21:00 on 1 June in UTC."""

    def setUp(self):
        super().setUp()
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.card_ = self.card(self.backlog, created=100)
        mv = self.row(self.card_, self.backlog, self.doing, 0)
        # 2026-06-02 09:00 NZST (UTC+12) == 2026-06-01 21:00 UTC.
        self.moved_at = datetime.datetime(2026, 6, 1, 21, 0, tzinfo=UTC)
        type(mv).objects.filter(pk=mv.pk).update(moved_at=self.moved_at)

    def _ids(self, **params):
        r = self.client.get(f"/api/v1/boards/{self.board.pk}/movements/", params)
        self.assertEqual(r.status_code, 200, r.content)
        return [m["id"] for m in r.json()["results"] if m["to_column"] == self.doing.pk]

    def test_a_board_zone_reads_its_local_day(self):
        Board.objects.filter(pk=self.board.pk).update(time_zone="Pacific/Auckland")
        self.assertEqual(len(self._ids(moved_after="2026-06-02", moved_before="2026-06-02")), 1)
        self.assertEqual(self._ids(moved_after="2026-06-01", moved_before="2026-06-01"), [])
        # Only moved_after / only moved_before keep the same edges.
        self.assertEqual(len(self._ids(moved_after="2026-06-02")), 1)
        self.assertEqual(self._ids(moved_after="2026-06-03"), [])
        self.assertEqual(len(self._ids(moved_before="2026-06-02")), 1)
        self.assertEqual(self._ids(moved_before="2026-06-01"), [])

    def test_the_drill_and_history_agree_on_the_day(self):
        """The cumulative-flow day the move lands on is the History day that lists it."""
        Board.objects.filter(pk=self.board.pk).update(time_zone="Pacific/Auckland")
        self.board.refresh_from_db()
        local_day = self.moved_at.astimezone(fm.zone_of(self.board)).date()
        self.assertEqual(local_day, datetime.date(2026, 6, 2))
        iso = local_day.isoformat()
        self.assertEqual(len(self._ids(moved_after=iso, moved_before=iso)), 1)

    def test_a_null_zone_keeps_utc_days(self):
        self.assertEqual(len(self._ids(moved_after="2026-06-01", moved_before="2026-06-01")), 1)
        self.assertEqual(self._ids(moved_after="2026-06-02", moved_before="2026-06-02"), [])

    def test_day_start_is_built_from_the_wall_clock(self):
        auckland = fm.zone_of(Board(time_zone="Pacific/Auckland"))
        self.assertEqual(
            _local_day_start(datetime.date(2026, 6, 2), auckland), datetime.datetime(2026, 6, 1, 12, 0, tzinfo=UTC),
        )
        # NZDT (UTC+13) in January.
        self.assertEqual(
            _local_day_start(datetime.date(2026, 1, 2), auckland), datetime.datetime(2026, 1, 1, 11, 0, tzinfo=UTC),
        )
        self.assertEqual(_local_day_start(datetime.date(2026, 6, 2), UTC), datetime.datetime(2026, 6, 2, tzinfo=UTC))
        # Out of range near date.min: no bound, which matches every row.
        self.assertIsNone(_local_day_start(datetime.date.min, auckland))

    def test_extreme_dates_still_answer_200(self):
        Board.objects.filter(pk=self.board.pk).update(time_zone="Pacific/Auckland")
        self.assertEqual(len(self._ids(moved_after="0001-01-01", moved_before="9999-12-31")), 1)
        Board.objects.filter(pk=self.board.pk).update(time_zone="America/Los_Angeles")
        self.assertEqual(len(self._ids(moved_after="0001-01-01", moved_before="9999-12-31")), 1)


class RestoredWithoutRecordTests(FlowFixture):
    def test_a_card_unarchived_without_a_movement_counts_as_excluded(self):
        twin = self.path(self.backlog, 20, self.doing, 10)
        card = self.path(self.backlog, 20, self.doing, 10, archived=5)
        # Restored around the service: archived_at cleared, no unarchived row.
        Card.objects.filter(pk=card.pk).update(archived_at=None)
        dwell = fm.current_dwell(self.flow())
        samples = self.by_card(dwell)
        self.assertIn(twin.uid, samples)
        self.assertNotIn(card.uid, samples)
        self.assertEqual(dwell["excluded_incomplete_history"], 1)

    def test_a_recorded_restore_is_sampled_and_not_excluded(self):
        card = self.path(self.backlog, 20, self.doing, 10, archived=5)
        self.row(card, self.doing, self.doing, 2, UNARCHIVED)
        Card.objects.filter(pk=card.pk).update(archived_at=None)
        dwell = fm.current_dwell(self.flow())
        self.assertIn(card.uid, self.by_card(dwell))
        self.assertEqual(dwell["excluded_incomplete_history"], 0)

    def test_archived_done_and_historyless_cards_are_unchanged(self):
        self.path(self.backlog, 20, self.doing, 10, archived=5)  # still archived
        done = self.path(self.backlog, 20, self.done, 10, archived=5)
        Card.objects.filter(pk=done.pk).update(archived_at=None)  # in done: no dwell
        self.card(self.doing, created=10)  # imported, no history
        self.assertEqual(fm.current_dwell(self.flow())["excluded_incomplete_history"], 0)

    def test_an_archive_row_on_a_live_card_is_the_case_regardless_of_kind(self):
        card = self.path(self.backlog, 20, self.doing, 10)
        self.row(card, self.doing, self.doing, 3, ARCHIVED)
        self.assertEqual(fm.current_dwell(self.flow())["excluded_incomplete_history"], 1)
