"""A board whose columns alone pass 1 MiB: the Overview passes the budget rather than drop data (#3023).

The Overview's 1 MiB size budget (#2854) is held by cutting card lists and thinning
``cumulative_flow.days`` (#2873). Nothing caps a board's column count, and every column costs
roughly 1 KB across the aggregate sections, so a board with enough columns passes 1 MiB even
with the days thinned to two. That overrun is an accepted limit (#3023, default taken pending
owner confirmation): the server never drops a column, a column's count, or a field to fit, and
it does not empty the card lists to make room they cannot make. These tests pin that, so a
later change cannot quietly start removing response data under the API contract.
"""

from unittest import mock

from boards.services import flow_metrics
from boards.tests.test_flow_metrics import EndpointFixture
from boards.tests.test_overview_cumulative_flow_thinning_2873 import wide_cumulative_flow
from boards.views.analytics import OVERVIEW_BYTE_BUDGET

# About 145 bytes per column (its `columns` entry plus one count on each of the two days kept),
# so 9,000 columns are about 1.3 MB on their own: past the budget whatever is cut.
COLUMNS = 9000
DAYS = 30


def _padded(real, columns):
    """The real section with ``columns`` extra entries, so `dwell` and `blocked` are wide too."""

    def padded(flow, flow_range, *args, **kwargs):
        payload = real(flow, flow_range, *args, **kwargs)
        payload["columns"] = payload["columns"] + [
            {**payload["columns"][0], "column_uid": f"pad-{i:05d}", "column_name": f"Pad {i}"} for i in range(columns)
        ]
        return payload

    return padded


class OverviewColumnOverrunTests(EndpointFixture):
    def setUp(self):
        super().setUp()
        # Work in progress and finished work, so the WIP-age and cycle-time lists are not empty.
        for i in range(4):
            card = self.card(created=40 + i)
            self.row(card, None, self.backlog, 40 + i)
            self.row(card, self.backlog, self.doing, 10 + i)
            if i % 2:
                self.row(card, self.doing, self.done, 2 + i)
                card.column = self.done
                card.save(update_fields=["column"])
            else:
                card.column = self.doing
                card.save(update_fields=["column"])

    def overview(self, params, wide=True):
        if not wide:
            return self.client.get(self.url("overview"), {"days": "90", **params})
        with (
            mock.patch.object(flow_metrics, "cumulative_flow", lambda flow, flow_range: wide_cumulative_flow(COLUMNS, DAYS)),
            mock.patch.object(flow_metrics, "column_dwell", _padded(flow_metrics.column_dwell, COLUMNS)),
            mock.patch.object(flow_metrics, "blocked_summary", _padded(flow_metrics.blocked_summary, COLUMNS)),
        ):
            return self.client.get(self.url("overview"), {"days": "90", **params})

    def test_every_column_and_its_counts_are_kept_and_the_response_passes_1_mib(self):
        resp = self.overview({"limit": "300"})
        self.assertEqual(resp.status_code, 200, resp.content[:300])
        # The accepted overrun: no error, no refusal, just a response over the budget.
        self.assertGreater(len(resp.content), OVERVIEW_BYTE_BUDGET)
        cfd = resp.json()["cumulative_flow"]
        whole = wide_cumulative_flow(COLUMNS, DAYS)
        self.assertEqual(cfd["columns"], whole["columns"])
        self.assertEqual(cfd["columns"][-1], whole["columns"][-1])
        # The days are thinned as far as they go, the first and last kept whole: every column
        # still has its count on both.
        self.assertEqual(cfd["days"], [whole["days"][0], whole["days"][-1]])
        self.assertTrue(cfd["sampled"])
        self.assertEqual(cfd["days_total"], DAYS)
        for key in ("definition", "bottleneck_column_uid", "completed", "completed_per_week"):
            self.assertEqual(cfd[key], whole[key])

    def test_the_card_lists_are_left_as_limit_cut_them_not_emptied(self):
        wide = self.overview({"limit": "300"}).json()
        plain = self.overview({"limit": "300"}, wide=False).json()
        self.assertGreater(len(plain["wip_age"]["samples"]), 0)
        self.assertEqual(len(wide["wip_age"]["samples"]), len(plain["wip_age"]["samples"]))
        self.assertEqual(len(wide["cycle_time"]["samples"]), len(plain["cycle_time"]["samples"]))
        self.assertEqual(len(wide["attention"]["items"]), len(plain["attention"]["items"]))
        # `dwell` and `blocked` are never cut either: every padded column comes back, the last
        # included (a keep-first-N or summarizing change would drop it).
        for key in ("dwell", "blocked"):
            plain_columns = plain[key]["columns"]
            self.assertEqual(len(wide[key]["columns"]), len(plain_columns) + COLUMNS)
            self.assertEqual(wide[key]["columns"][: len(plain_columns)], plain_columns)
            self.assertEqual(wide[key]["columns"][-1]["column_uid"], f"pad-{COLUMNS - 1:05d}")

    def test_without_limit_nothing_is_thinned_or_cut(self):
        cfd = self.overview({}).json()["cumulative_flow"]
        self.assertEqual(len(cfd["days"]), DAYS)
        self.assertEqual(len(cfd["columns"]), COLUMNS)
        self.assertNotIn("sampled", cfd)
