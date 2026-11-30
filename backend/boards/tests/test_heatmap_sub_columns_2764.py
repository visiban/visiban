"""Per-swimlane, per-sub-column medians on the ``analytics`` heatmap (#2764).

The expanded heatmap table shows the column drawer's per-sub-column medians
split by swimlane, from the same gate history and the same sample rule.
"""
import datetime

from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext

from boards.models import Card, CardGateTransition, Swimlane
from boards.tests.test_flow_sub_columns_2752 import DAY, _GatedBoard


class HeatmapSubColumnTests(_GatedBoard, TestCase):
    def _heatmap(self, **params):
        resp = self.client.get(f"/api/v1/boards/{self.board.pk}/analytics/", {"days": 30, **params})
        self.assertEqual(resp.status_code, 200)
        return resp.json()

    def _lane(self, data, lane):
        return next(sw for sw in data["swimlanes"] if sw["id"] == lane.pk)

    def _medians(self, row, field):
        return [row[field]["Build"].get(sub.uid) for sub in self.subs]

    def test_each_swimlane_gets_its_own_medians(self):
        for i in range(5):
            self._finished(f"a{i}", 1, 2, 3, self.t0 + DAY)
        other = Swimlane.objects.create(board=self.board, name="Other", position=1)
        self.lane, first = other, self.lane
        for i in range(5):
            self._finished(f"b{i}", 4, 1, 1, self.t0 + DAY)
        data = self._heatmap()
        self.assertEqual(
            [(s["name"], s["is_wait"]) for s in data["sub_columns"]["Build"]],
            [("Doing", False), ("Review", False), ("Ready", True)],
        )
        self.assertEqual(list(data["sub_columns"]), ["Build"])
        for lane, expected in ((first, [1.0, 2.0, 3.0]), (other, [4.0, 1.0, 1.0])):
            row = self._lane(data, lane)
            self.assertEqual(
                self._medians(row, "throughput_sub_column_medians"),
                [{"median_days": value, "sample_size": 5} for value in expected],
            )
            self.assertEqual(row["age_sub_column_medians"], {})

    def test_one_lane_matches_the_drawers_medians(self):
        for i, days in enumerate((1, 2, 3, 4, 5, 6)):
            self._finished(f"c{i}", days, 1, 2, self.t0 + DAY)
        drawer = self.client.get(f"/api/v1/boards/{self.board.pk}/metrics/dwell/", {"days": 30}).json()
        build = next(c for c in drawer["columns"] if c["column_uid"] == self.build.uid)
        row = self._lane(self._heatmap(), self.lane)
        for sub, entry in zip(build["sub_columns"], self._medians(row, "throughput_sub_column_medians")):
            self.assertEqual(entry["median_days"], round(sub["percentiles"]["p50"], 1))
            self.assertEqual(entry["sample_size"], sub["sample_size"])

    def test_a_median_under_five_samples_is_withheld_and_an_unvisited_sub_column_has_no_entry(self):
        for i in range(4):
            self._finished(f"d{i}", 2, 0, 1, self.t0 + DAY)
        row = self._lane(self._heatmap(), self.lane)
        self.assertEqual(
            self._medians(row, "throughput_sub_column_medians"),
            [{"median_days": None, "sample_size": 4}, None, {"median_days": None, "sample_size": 4}],
        )

    def test_current_mode_reads_open_visits_so_far(self):
        for i in range(5):
            card = self._card(f"e{i}", column=self.build, gates=1)
            self._move(card, None, self.backlog, self.t0)
            self._move(card, self.backlog, self.build, self.now - 5 * DAY, to_gates=0)
            self._gate(card, 0, 1, self.now - 2 * DAY)
        row = self._lane(self._heatmap(), self.lane)
        doing, review, ready = self._medians(row, "age_sub_column_medians")
        self.assertEqual(doing, {"median_days": 3.0, "sample_size": 5})
        self.assertEqual(review, {"median_days": 2.0, "sample_size": 5})
        self.assertIsNone(ready)
        self.assertEqual(row["throughput_sub_column_medians"], {})

    def test_a_visit_with_no_gate_record_is_no_sample(self):
        card = self._card("legacy")
        self._move(card, None, self.backlog, self.t0)
        self._move(card, self.backlog, self.build, self.t0 + DAY)
        self._move(card, self.build, self.done, self.t0 + 3 * DAY)
        row = self._lane(self._heatmap(), self.lane)
        self.assertEqual(row["throughput_sub_column_medians"], {})
        self.assertEqual(row["throughput_avg_days_per_column"]["Build"], 2.0)

    def test_an_ungated_board_only_gains_empty_maps(self):
        self._finished("f", 1, 1, 1, self.t0 + DAY)
        for sub in self.subs:
            sub.delete()
        data = self._heatmap()
        self.assertEqual(data["sub_columns"], {})
        row = self._lane(data, self.lane)
        self.assertEqual(row["throughput_sub_column_medians"], {})
        self.assertEqual(row["age_sub_column_medians"], {})

    def test_a_done_gated_column_is_left_out(self):
        self._finished("g", 1, 1, 1, self.t0 + DAY)
        self.build.is_done = True
        self.build.save(update_fields=["is_done"])
        self.assertEqual(self._heatmap()["sub_columns"], {})

    def test_query_count_does_not_grow_with_swimlanes_cards_or_gate_rows(self):
        def queries():
            with CaptureQueriesContext(connection) as ctx:
                self._heatmap()
            return len(ctx.captured_queries)

        card = self._finished("seed", 1, 1, 1, self.t0 + DAY)
        self._heatmap()  # warm any first-request reads
        small = queries()
        start = self.t0 + 2 * DAY
        CardGateTransition.objects.bulk_create(
            CardGateTransition(
                card=card, board=self.board, column=self.build, kind="pass" if i % 2 == 0 else "reopen",
                from_index=1 + i % 2, to_index=2 - i % 2, created_at=start + i * datetime.timedelta(minutes=30),
            )
            for i in range(200)
        )
        for i in range(8):
            self.lane = Swimlane.objects.create(board=self.board, name=f"L{i}", position=i + 1)
            self._finished(f"h{i}", 1, 1, 1, self.t0 + DAY)
        self.assertEqual(Card.objects.filter(board=self.board).count(), 9)
        self.assertEqual(queries(), small)
