"""``limit`` bounds the heatmap's sub-column median rows (#2833, the #2764 follow-up).

On a gated board each swimlane row carries up to one median entry per gated
column and sub-column in both modes, about 3.1 KB a row in the worst case. At the
Overview's ``limit=300`` on a 1,000-lane board with six gated columns of four
sub-columns (``SubColumn.MAX_PER_COLUMN``) that was 1.56 MiB, over the 1 MiB the
Overview has to fit in. With ``limit``, only ``_SUB_COLUMN_MEDIANS_ROW_CAP`` rows
keep the two maps (emptied, never removed, on the others), and the response says
so.

The service functions that compute the medians are replaced by the worst-case
payload (every lane, every sub-column, widest numbers) so the fixture builds with
``bulk_create`` and the test measures what this endpoint assembles and serializes,
not the flow service; ``test_heatmap_sub_columns_2764.py`` pins the numbers.
"""

import datetime
from unittest import mock

from boards.models import Card, Column, Swimlane, SubColumn
from boards.services import flow_metrics
from boards.tests.test_flow_metrics import EndpointFixture
from boards.views.analytics import _SUB_COLUMN_MEDIANS_ROW_CAP

LANES = 1000
GATED_COLUMNS = 6
ONE_MIB = 1024 * 1024


class SubColumnMediansCapTests(EndpointFixture):
    def setUp(self):
        super().setUp()
        self.board.staleness_threshold_days = 1
        self.board.save(update_fields=["staleness_threshold_days"])
        start = Swimlane.objects.filter(board=self.board).count()
        Swimlane.objects.bulk_create(
            Swimlane(board=self.board, name=f"Lane {i:04d}", position=100 + i) for i in range(LANES - start)
        )
        self.lane_ids = list(Swimlane.objects.filter(board=self.board).values_list("id", flat=True))
        # Six gated, not-done columns of four sub-columns each (Doing and Review are the first two).
        gated = [self.doing, self.review] + [
            Column.objects.create(board=self.board, name=f"Gate {i}", position=10 + i)
            for i in range(GATED_COLUMNS - 2)
        ]
        self.sub_uids = {}
        for column in gated:
            self.sub_uids[column.uid] = [
                SubColumn.objects.create(column=column, position=i, name=f"Sub {i}").uid
                for i in range(SubColumn.MAX_PER_COLUMN)
            ]
        # A stalled card in the last lane, so the row cut and the medians cap both have to reach past the first rows for it.
        self.late_lane = Swimlane.objects.filter(board=self.board).order_by("-position").first()
        card = Card.objects.create(board=self.board, column=self.backlog, swimlane=self.late_lane, title="stuck")
        Card.objects.filter(pk=card.pk).update(created_at=self.now - datetime.timedelta(days=20))

    def worst_case(self, *args, **kwargs):
        entry = {"median_days": 1234.5, "sample_size": 1234}
        return {
            lane_id: {col_uid: {sub: dict(entry) for sub in subs} for col_uid, subs in self.sub_uids.items()}
            for lane_id in self.lane_ids
        }

    def get(self, params):
        with mock.patch.object(flow_metrics, "completed_sub_column_medians_by_swimlane", self.worst_case), \
                mock.patch.object(flow_metrics, "current_sub_column_medians_by_swimlane", self.worst_case):
            resp = self.client.get(f"/api/v1/boards/{self.board.pk}/analytics/", {"days": "90", **params})
        self.assertEqual(resp.status_code, 200, resp.content)
        return resp

    @staticmethod
    def carrying(body):
        return [sw for sw in body["swimlanes"] if sw["throughput_sub_column_medians"] or sw["age_sub_column_medians"]]

    def test_limit_300_on_a_gated_thousand_lane_board_stays_under_one_mib(self):
        resp = self.get({"limit": "300"})
        body = resp.json()
        # The bound: 0.61 MiB of rows without medians plus 100 median rows at ~3.1 KB each is about 0.9 MiB.
        self.assertLess(len(resp.content), ONE_MIB)
        self.assertEqual(len(body["swimlanes"]), 300)
        self.assertEqual(len(self.carrying(body)), _SUB_COLUMN_MEDIANS_ROW_CAP)

    def test_the_cap_says_so_and_keeps_the_field_shape(self):
        body = self.get({"limit": "300"}).json()
        self.assertTrue(body["sub_column_medians_truncated"])
        self.assertTrue(body["sampled"])
        self.assertEqual(body["sub_column_medians_row_limit"], _SUB_COLUMN_MEDIANS_ROW_CAP)
        for sw in body["swimlanes"]:
            # Same keys on every row; an emptied row is an empty object, never absent.
            self.assertIsInstance(sw["throughput_sub_column_medians"], dict)
            self.assertIsInstance(sw["age_sub_column_medians"], dict)
        kept = self.carrying(body)[0]
        self.assertEqual(len(kept["throughput_sub_column_medians"]), GATED_COLUMNS)
        column = next(iter(kept["throughput_sub_column_medians"].values()))
        self.assertEqual(len(column), SubColumn.MAX_PER_COLUMN)
        self.assertEqual(next(iter(column.values())), {"median_days": 1234.5, "sample_size": 1234})

    def test_the_rows_kept_are_the_ones_ranked_first(self):
        # The stalled card's lane is last in board order and ranks first, so it keeps its medians.
        body = self.get({"limit": "300"}).json()
        late = next(sw for sw in body["swimlanes"] if sw["id"] == self.late_lane.id)
        self.assertTrue(late["throughput_sub_column_medians"])
        self.assertTrue(late["age_sub_column_medians"])

    def test_a_limit_under_the_cap_keeps_every_row_complete(self):
        body = self.get({"limit": "50"}).json()
        self.assertFalse(body["sub_column_medians_truncated"])
        self.assertEqual(len(self.carrying(body)), 50)

    def test_without_limit_every_row_keeps_its_medians_and_no_new_key_appears(self):
        body = self.get({}).json()
        self.assertEqual(len(self.carrying(body)), LANES)
        for key in ("sub_column_medians_truncated", "sub_column_medians_row_limit", "sampled", "swimlanes_total"):
            self.assertNotIn(key, body)
