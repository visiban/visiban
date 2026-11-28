"""`limit` caps the analytics heatmap's swimlane rows too (#2548, the #2429 remainder).

A heatmap row is about 1.1 KB of per-column maps whatever the lane holds, so on a
1,000-swimlane board the rows alone were about 1.1 MB at the Overview's
`limit=300`. With `limit`, `swimlanes` keeps at most `limit` rows, the ones with
the most stalled cards and over-threshold cells, in board order, and the
response states `swimlanes_total`. Without `limit` (or with `all`) the response
is unchanged.
"""

import datetime

from unittest import mock

from django.contrib.auth import get_user_model
from django.test import SimpleTestCase
from rest_framework.test import APIClient

from boards.models import Board, Card, Swimlane
from boards.tests.test_flow_metrics import EndpointFixture
from boards.services import flow_metrics
from boards.services.analytics_admission import AnalyticsTooLarge
from boards.views.analytics import _cut_swimlane_rows

LANES = 1000


def _row(stalled=0, high=0, warning=0, data=0, cols=4):
    """A heatmap row with the given counts, padded out to ``cols`` columns."""
    levels = ["high"] * high + ["warning"] * warning
    levels += [None] * (cols - len(levels))
    means = [1.0] * data + [None] * (cols - data)
    return {
        "stalled_cards": [{"id": i} for i in range(stalled)],
        "age_heat_level": {f"c{i}": v for i, v in enumerate(levels)},
        "throughput_heat_level": {f"c{i}": None for i in range(cols)},
        "age_avg_days_per_column": {f"c{i}": v for i, v in enumerate(means)},
        "throughput_avg_days_per_column": {f"c{i}": None for i in range(cols)},
    }


class CutSwimlaneRowsTests(SimpleTestCase):
    def test_rank_is_stalled_then_high_then_warning_then_data_then_board_order(self):
        rows = [
            _row(),                       # 0: empty
            _row(data=3),                 # 1: data only
            _row(warning=1, data=1),      # 2: a warning cell
            _row(high=1, data=1),         # 3: a high cell
            _row(stalled=1),              # 4: a stalled card
            _row(data=3),                 # 5: ties with 1, later in board order
        ]
        for limit, expected in [(1, [4]), (2, [3, 4]), (3, [2, 3, 4]), (4, [1, 2, 3, 4]), (5, [1, 2, 3, 4, 5])]:
            with self.subTest(limit=limit):
                kept = _cut_swimlane_rows(rows, limit)
                # By identity: rows 1 and 5 are equal dicts.
                self.assertEqual([next(i for i, r in enumerate(rows) if r is sw) for sw in kept], expected)

    def test_a_limit_that_fits_keeps_every_row_in_order(self):
        rows = [_row(stalled=i % 3) for i in range(5)]
        self.assertEqual(_cut_swimlane_rows(rows, 5), rows)
        self.assertEqual(_cut_swimlane_rows(rows, 50), rows)

    def test_both_modes_count(self):
        # A lane hot only In period still outranks a lane with no heat.
        hot = _row(data=1)
        hot["throughput_heat_level"]["c0"] = "high"
        cold = _row(data=1)
        self.assertEqual(_cut_swimlane_rows([cold, hot], 1), [hot])


class AnalyticsSwimlaneLimitTests(EndpointFixture):
    def setUp(self):
        super().setUp()
        self.board.staleness_threshold_days = 1
        self.board.save(update_fields=["staleness_threshold_days"])
        start = Swimlane.objects.filter(board=self.board).count()
        Swimlane.objects.bulk_create(
            Swimlane(board=self.board, name=f"Lane {i:04d}", position=100 + i) for i in range(LANES - start)
        )
        self.lane_count = Swimlane.objects.filter(board=self.board).count()
        # A stalled card in a lane late in board order, so the cut has to reach past
        # the first `limit` lanes to keep it.
        self.late_lane = Swimlane.objects.filter(board=self.board).order_by("-position").first()
        card = Card.objects.create(board=self.board, column=self.backlog, swimlane=self.late_lane, title="stuck")
        Card.objects.filter(pk=card.pk).update(created_at=self.now - datetime.timedelta(days=20))

    def get(self, params, status=200):
        resp = self.client.get(f"/api/v1/boards/{self.board.pk}/analytics/", params)
        self.assertEqual(resp.status_code, status, resp.content)
        return resp

    def test_without_limit_or_with_all_every_row_is_returned_unchanged(self):
        plain = self.get({"days": "90"})
        body = plain.json()
        self.assertEqual(len(body["swimlanes"]), self.lane_count)
        self.assertNotIn("swimlanes_total", body)
        self.assertNotIn("sampled", body)
        self.assertEqual(self.get({"days": "90", "limit": "all"}).content, plain.content)
        self.assertEqual(self.get({"days": "90", "limit": ""}).content, plain.content)

    def test_limit_caps_the_rows_and_the_response_size_at_a_thousand_swimlanes(self):
        plain = self.get({"days": "90"})
        capped = self.get({"days": "90", "limit": "300"})
        body = capped.json()
        self.assertEqual(len(body["swimlanes"]), 300)
        self.assertEqual(body["swimlanes_total"], self.lane_count)
        self.assertTrue(body["sampled"])
        # The rows were nearly the whole response; 300 of 1,000 is under a third of it.
        self.assertLess(len(capped.content), 0.35 * len(plain.content))
        # A row is far under 2 KB on this board, so 300 rows stay well under the
        # 1 MB budget the Overview page has to fit in with metrics/overview.
        self.assertLess(len(capped.content), 300 * 2048)

    def test_the_cut_keeps_the_stalled_lane_and_board_order(self):
        full = self.get({"days": "90"}).json()
        capped = self.get({"days": "90", "limit": "10"}).json()
        ids = [sw["id"] for sw in capped["swimlanes"]]
        self.assertIn(self.late_lane.id, ids)
        board_order = [sw["id"] for sw in full["swimlanes"]]
        self.assertEqual(ids, [i for i in board_order if i in set(ids)])
        # A kept row reads as it does uncapped, besides the stalled-card total.
        full_rows = {sw["id"]: sw for sw in full["swimlanes"]}
        for sw in capped["swimlanes"]:
            self.assertEqual({k: v for k, v in sw.items() if k != "stalled_cards_total"}, full_rows[sw["id"]])

    def test_the_cut_ranks_by_hot_cells_when_no_card_is_stalled(self):
        # stalled_days=90 leaves the 20-day card unstalled, so the late lane can only
        # be kept by its `high` age cell (mean 20 days against the threshold of 1).
        # It also pins that the heat flags are set on every row before the cut.
        # The age cell reads the card's entry into its column, so give it one.
        card = Card.objects.get(swimlane=self.late_lane)
        self.row(card, None, self.backlog, 20)
        body = self.get({"days": "90", "stalled_days": "90", "limit": "10"}).json()
        late = next(sw for sw in self.get({"days": "90", "stalled_days": "90"}).json()["swimlanes"] if sw["id"] == self.late_lane.id)
        self.assertEqual(late["stalled_cards"], [])
        self.assertIn("high", late["age_heat_level"].values())
        self.assertIn(self.late_lane.id, [sw["id"] for sw in body["swimlanes"]])

    def test_headline_numbers_are_computed_from_every_lane(self):
        full = self.get({"days": "90"}).json()
        capped = self.get({"days": "90", "limit": "1"}).json()
        for key in ("board_medians", "blocked", "columns", "done_columns", "stalled_threshold_days"):
            self.assertEqual(capped[key], full[key])
        self.assertEqual([sw["id"] for sw in capped["swimlanes"]], [self.late_lane.id])

    def test_a_limit_the_rows_fit_in_is_not_sampled(self):
        body = self.get({"days": "90", "limit": str(self.lane_count)}).json()
        self.assertEqual(len(body["swimlanes"]), self.lane_count)
        self.assertEqual(body["swimlanes_total"], self.lane_count)
        self.assertFalse(body["sampled"])

    def test_a_swimlane_filter_returns_its_one_row_under_any_limit(self):
        body = self.get({"days": "90", "limit": "1", "swimlane_id": str(self.late_lane.id)}).json()
        self.assertEqual([sw["id"] for sw in body["swimlanes"]], [self.late_lane.id])
        self.assertEqual(body["swimlanes_total"], 1)
        self.assertFalse(body["sampled"])

    def test_limit_does_not_open_the_board_to_a_non_member(self):
        # #1075: the same 404 as a missing board, with `limit` set.
        client = APIClient()
        client.force_authenticate(get_user_model().objects.create_user(username="limit_outsider", password="pw"))
        resp = client.get(f"/api/v1/boards/{self.board.pk}/analytics/", {"days": "90", "limit": "10"})
        self.assertEqual(resp.status_code, 404)
        self.assertNotIn("swimlanes", resp.json())

    def test_a_swimlane_of_another_board_is_refused_under_a_limit(self):
        other = Board.objects.create(name="Other", owner=self.user)
        foreign = Swimlane.objects.create(board=other, name="Foreign", position=0)
        body = self.get({"days": "90", "limit": "10", "swimlane_id": str(foreign.id)}, status=400).json()
        self.assertNotIn("swimlanes", body)

    def test_an_over_budget_request_is_still_refused_under_a_limit(self):
        with mock.patch.object(flow_metrics, "load_recent_dwell", side_effect=AnalyticsTooLarge()):
            resp = self.client.get(f"/api/v1/boards/{self.board.pk}/analytics/", {"days": "90", "limit": "10"})
        self.assertEqual(resp.status_code, 422)
        self.assertEqual(resp.json(), AnalyticsTooLarge().body())
