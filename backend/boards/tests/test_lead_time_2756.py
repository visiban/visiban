"""Lead time on metrics/cycle-time, the overview and MCP (#2756).

``lead_time`` is a sibling of the cycle-time payload: the same range, filters,
sample-size rule, grouping and ``limit`` as cycle time, so the chart's
"Cycle time | Lead time" switch never changes what is being measured, only the
start of the clock.
"""
from unittest import mock

from boards.services import flow_metrics as fm
from boards.tests.test_flow_metrics import GroupingFixture
from mcp_server import tools
from mcp_server.context import reset_current_user, set_current_user


class LeadTimeEndpointTests(GroupingFixture):
    def seed(self):
        """Seven cards created 20 days ago, done 3 days ago (lead 17), one straight to done."""
        for i in range(7):
            self.path(self.backlog, 20, self.doing, 10 + i, self.done, 3, lane=self.lane if i < 4 else self.other_lane)
        # No cycle time (straight to done), but a lead time of 5 days.
        return self.path(self.backlog, 8, self.done, 3)

    def test_lead_time_is_a_sibling_with_the_cycle_time_rules(self):
        straight = self.seed()
        body = self.get("cycle-time", days=30)
        lead = body["lead_time"]
        self.assertEqual(lead["definition"], fm.DEFINITIONS["lead_time"])
        self.assertEqual((lead["sample_size"], body["sample_size"]), (8, 7))
        self.assertEqual(lead["percentiles"]["p50"], 17)
        self.assertIsNone(lead["percentiles"]["p95"])  # needs 20
        self.assertEqual({s["card_uid"] for s in lead["samples"]} - {s["card_uid"] for s in body["samples"]},
                         {straight.uid})
        # The directory names the lead-only card, so the drill-down can open it.
        self.assertIn(straight.uid, {c["uid"] for c in body["cards"]})
        self.assertEqual(lead, fm.lead_time(self.flow(), fm.rolling_range(30, now=self.now, zone=fm.zone_of(self.board))))

    def test_lead_time_withholds_below_the_sample_size_rule(self):
        for _ in range(4):
            self.path(self.backlog, 20, self.doing, 10, self.done, 3)
        lead = self.get("cycle-time", days=30)["lead_time"]
        self.assertEqual(lead["sample_size"], 4)
        self.assertEqual(lead["percentiles"], {"p50": None, "p85": None, "p95": None})

    def test_lead_time_follows_the_swimlane_filter_and_range(self):
        self.seed()
        self.assertEqual(self.get("cycle-time", days=30, swimlane_id=self.other_lane.id)["lead_time"]["sample_size"], 3)
        self.assertEqual(self.get("cycle-time", days=2)["lead_time"]["sample_size"], 0)

    def test_lead_time_is_grouped_like_cycle_time(self):
        self.seed()
        body = self.get("cycle-time", days=30, group_by="swimlane")
        groups = {g["key"]: g for g in body["grouping"]["groups"]}
        self.assertEqual(groups[str(self.lane.id)]["lead_time"]["sample_size"], 5)
        self.assertEqual(groups[str(self.other_lane.id)]["lead_time"]["sample_size"], 3)
        self.assertEqual(groups[str(self.lane.id)]["lead_time"]["percentiles"]["p50"], 17)
        self.assertTrue(all("group_keys" in s for s in body["lead_time"]["samples"]))

    def test_without_group_by_lead_time_has_no_grouping_keys(self):
        self.seed()
        lead = self.get("cycle-time", days=30)["lead_time"]
        self.assertTrue(all("group_keys" not in s for s in lead["samples"]))
        self.assertNotIn("sampled", lead)
        self.assertNotIn("samples_total", lead)

    def test_limit_caps_lead_samples_but_not_their_percentiles(self):
        self.seed()
        full = self.get("cycle-time", days=30)["lead_time"]
        capped_body = self.get("cycle-time", days=30, limit=2)
        capped = capped_body["lead_time"]
        self.assertEqual((len(capped["samples"]), capped["samples_total"], capped["sampled"]), (2, 8, True))
        self.assertEqual(capped["percentiles"], full["percentiles"])
        # Top-level sampled/samples_total describe the cycle `samples` only (not lead's).
        self.assertEqual(capped_body["sampled"], len(capped_body["samples"]) < capped_body["samples_total"])

    def test_the_overview_carries_the_same_lead_time(self):
        self.seed()
        overview = self.get("overview", days=30)
        self.assertEqual(overview["cycle_time"]["lead_time"], self.get("cycle-time", days=30)["lead_time"])

    def test_mcp_board_flow_metrics_returns_the_rest_lead_time(self):
        self.seed()
        rest = self.get("cycle-time", days=30)["lead_time"]
        token = set_current_user(self.user)
        try:
            with mock.patch("django.utils.timezone.now", return_value=self.now):
                result = tools.board_flow_metrics(board_id=self.board.id, window_days=30)
        finally:
            reset_current_user(token)
        self.assertEqual(
            result["lead_time"],
            {k: rest[k] for k in ("definition", "sample_size", "excluded_incomplete_history", "percentiles")},
        )
