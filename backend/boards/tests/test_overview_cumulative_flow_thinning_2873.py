"""The Overview thins ``cumulative_flow.days`` so a wide, long board stays under 1 MiB (#2873).

``cumulative_flow.days`` holds one count per column per day, so it grows with columns x days and
#2854's card-list cut cannot hold it. The fixture wraps the real section with a synthetic board
of 300 columns over 366 days (about 3 MB on its own) rather than seeding one.
"""

import datetime
from unittest import mock

from django.test import SimpleTestCase

from boards.services import flow_metrics
from boards.tests.test_flow_metrics import EndpointFixture
from boards.views.analytics import OVERVIEW_BYTE_BUDGET, _thin_cumulative_flow

COLUMNS = 300
DAYS = 366


def wide_cumulative_flow(columns=COLUMNS, days=DAYS):
    start = datetime.date(2026, 1, 1)
    uids = [f"col-{i:04d}-" + "x" * 20 for i in range(columns)]
    return {
        "definition": "d",
        "columns": [{"column_uid": uid, "column_name": f"Column {i}"} for i, uid in enumerate(uids)],
        "days": [
            {"date": (start + datetime.timedelta(days=d)).isoformat(), "counts": {uid: d + i for i, uid in enumerate(uids)}}
            for d in range(days)
        ],
        "bottleneck_column_uid": uids[0],
        "completed": 7,
        "completed_per_week": 1.0,
    }


class OverviewCumulativeFlowThinningTests(EndpointFixture):
    def overview(self, params, **headers):
        with mock.patch.object(flow_metrics, "cumulative_flow", lambda flow, flow_range: wide_cumulative_flow()):
            resp = self.client.get(self.url("overview"), {"days": "90", **params}, **headers)
        self.assertEqual(resp.status_code, 200, resp.content[:300])
        return resp

    def test_a_wide_long_board_stays_under_1_mib_and_says_its_days_were_thinned(self):
        resp = self.overview({"limit": "300"})
        self.assertLess(len(resp.content), OVERVIEW_BYTE_BUDGET)
        cfd = resp.json()["cumulative_flow"]
        whole = wide_cumulative_flow()
        self.assertTrue(cfd["sampled"])
        self.assertEqual(cfd["days_total"], DAYS)
        self.assertLess(len(cfd["days"]), DAYS)
        self.assertGreaterEqual(len(cfd["days"]), 2)
        # The first and last day stay, in order, and every other field is exactly what was computed.
        self.assertEqual(cfd["days"][0], whole["days"][0])
        self.assertEqual(cfd["days"][-1], whole["days"][-1])
        dates = [d["date"] for d in cfd["days"]]
        self.assertEqual(dates, sorted(set(dates)))
        for key in ("definition", "columns", "bottleneck_column_uid", "completed", "completed_per_week"):
            self.assertEqual(cfd[key], whole[key])

    def test_an_indented_response_stays_under_1_mib_too(self):
        resp = self.overview({"limit": "300"}, HTTP_ACCEPT="application/json; indent=4")
        self.assertLess(len(resp.content), OVERVIEW_BYTE_BUDGET)
        self.assertTrue(resp.json()["cumulative_flow"]["sampled"])

    def test_a_wide_uncuttable_list_part_thins_the_days_further_to_stay_under_1_mib(self):
        # ``wip_age`` carries 400 KB that no row cut can remove (like many ``columns``); the 256 KiB
        # list reserve alone would leave the response over budget.
        real_age = flow_metrics.age

        def wide_age(flow, flow_range):
            payload = real_age(flow, flow_range)
            payload["fixed_padding"] = "p" * 400_000
            return payload

        with mock.patch.object(flow_metrics, "age", wide_age):
            resp = self.overview({"limit": "300"})
        self.assertLess(len(resp.content), OVERVIEW_BYTE_BUDGET)
        cfd = resp.json()["cumulative_flow"]
        self.assertTrue(cfd["sampled"])
        self.assertEqual(cfd["days_total"], DAYS)
        self.assertGreaterEqual(len(cfd["days"]), 2)
        self.assertEqual(cfd["days"][0], wide_cumulative_flow()["days"][0])
        self.assertEqual(cfd["days"][-1], wide_cumulative_flow()["days"][-1])

    def test_without_limit_nothing_is_thinned(self):
        cfd = self.overview({}).json()["cumulative_flow"]
        self.assertEqual(len(cfd["days"]), DAYS)
        self.assertNotIn("sampled", cfd)
        self.assertNotIn("days_total", cfd)

    def test_an_ordinary_board_is_left_whole(self):
        resp = self.client.get(self.url("overview"), {"days": "90", "limit": "300"})
        cfd = resp.json()["cumulative_flow"]
        self.assertNotIn("sampled", cfd)
        self.assertNotIn("days_total", cfd)


class ThinCumulativeFlowTests(SimpleTestCase):
    def sections(self, cfd):
        return {"cumulative_flow": cfd, "dwell": {}, "blocked": {}, "wip_age": {}, "cycle_time": {}, "throughput": {}, "attention": {}}

    def test_two_days_or_fewer_are_never_thinned(self):
        cfd = wide_cumulative_flow(columns=3000, days=2)
        _thin_cumulative_flow(self.sections(cfd))
        self.assertEqual(len(cfd["days"]), 2)
        self.assertNotIn("sampled", cfd)

    def test_columns_that_alone_pass_the_budget_keep_the_first_and_last_day(self):
        cfd = wide_cumulative_flow(columns=12000, days=30)
        first, last = cfd["days"][0], cfd["days"][-1]
        _thin_cumulative_flow(self.sections(cfd))
        self.assertEqual(cfd["days"], [first, last])
        self.assertEqual(cfd["days_total"], 30)

    def test_the_kept_days_are_evenly_spread(self):
        cfd = wide_cumulative_flow(columns=120, days=DAYS)
        _thin_cumulative_flow(self.sections(cfd))
        self.assertTrue(cfd["sampled"])
        idx = [datetime.date.fromisoformat(d["date"]).toordinal() for d in cfd["days"]]
        gaps = {b - a for a, b in zip(idx, idx[1:])}
        self.assertLessEqual(max(gaps) - min(gaps), 1)
