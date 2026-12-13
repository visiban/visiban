"""A board whose columns alone fill 1 MiB: the Overview passes the budget rather than drop data (#3023).

The Overview's 1 MiB size budget (#2854) is held by cutting card lists and thinning
``cumulative_flow.days`` (#2873). Nothing caps a board's column count, and every column costs
about 0.6 KB with short column names (more with long ones) across the sections that carry one entry per column (``columns`` of
``cumulative_flow``, ``dwell`` and ``blocked``, with its count on the two days kept, and
``wip_age.columns``), so a board with enough columns passes 1 MiB even with the days thinned to
two. That overrun is an accepted limit (#3023, owner decision): the server never drops a column,
a column's count, or a field to fit. The fitting counts each list section at its emptied size
(its per-column entries and shell, which no cut removes) beside the aggregate sections; when
those uncuttable bytes alone fill the budget the card lists are left as ``limit`` cut them, never
emptied for room they cannot make, and when a cut can bring the response under the budget the
lists are cut to fit as before. These tests pin both, so a later change cannot quietly start
removing response data under the API contract.
"""

from unittest import mock

from django.test import SimpleTestCase

from boards.services import flow_metrics
from boards.tests.test_flow_metrics import EndpointFixture
from boards.tests.test_overview_cumulative_flow_thinning_2873 import wide_cumulative_flow
from boards.views import analytics
from boards.views.analytics import OVERVIEW_BYTE_BUDGET

# About 145 bytes per column (its `columns` entry plus one count on each of the two days kept),
# so 9,000 columns are about 1.3 MB on their own: past the budget whatever is cut.
COLUMNS = 9000
DAYS = 30
# The range the round-2 audit found: per added column the three aggregate sections cost ~470 B
# (cumulative flow ~145, dwell ~250, blocked ~75) and ``wip_age.columns`` ~100 B: about 0.6 KB
# per column with short column names, more with long ones. At 2,100
# columns the aggregate sections are ~0.94 MiB, under the budget on their own, but with the
# uncuttable ``wip_age.columns`` the response cannot fit. A check that summed only the three
# aggregate sections went on to empty ``wip_age.samples`` and still passed 1 MiB.
NEAR_COLUMNS = 2100


def _padded(real, columns):
    """The real section with ``columns`` extra entries, so `dwell`, `blocked` and `wip_age` are wide too."""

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
        # Work in progress and finished work, so the WIP-age, cycle-time and throughput lists are not empty.
        for i in range(4):
            card = self.card(created=40 + i)
            self.row(card, None, self.backlog, 40 + i)
            self.row(card, self.backlog, self.doing, 20 + i)
            if i % 2:
                # Finished 9 and 11 days ago, so in a whole week that throughput reports.
                self.row(card, self.doing, self.done, 8 + i)
                card.column = self.done
                card.save(update_fields=["column"])
            else:
                card.column = self.doing
                card.save(update_fields=["column"])

    def overview(self, params, wide=True, columns=COLUMNS):
        if not wide:
            return self.client.get(self.url("overview"), {"days": "90", **params})
        with (
            mock.patch.object(flow_metrics, "cumulative_flow", lambda flow, flow_range: wide_cumulative_flow(columns, DAYS)),
            mock.patch.object(flow_metrics, "column_dwell", _padded(flow_metrics.column_dwell, columns)),
            mock.patch.object(flow_metrics, "blocked_summary", _padded(flow_metrics.blocked_summary, columns)),
            mock.patch.object(flow_metrics, "age", _padded(flow_metrics.age, columns)),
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
        # The lead-time samples and throughput's card uids are lists the fitting cuts too.
        lead, plain_lead = wide["cycle_time"]["lead_time"]["samples"], plain["cycle_time"]["lead_time"]["samples"]
        self.assertGreater(len(plain_lead), 0)
        self.assertEqual(lead, plain_lead)
        uids, plain_uids = _throughput_uids(wide), _throughput_uids(plain)
        self.assertGreater(len(plain_uids), 0)
        self.assertEqual(uids, plain_uids)
        # `dwell` and `blocked` are never cut either: every padded column comes back, the last
        # included (a keep-first-N or summarizing change would drop it).
        for key in ("dwell", "blocked"):
            plain_columns = plain[key]["columns"]
            self.assertEqual(len(wide[key]["columns"]), len(plain_columns) + COLUMNS)
            self.assertEqual(wide[key]["columns"][: len(plain_columns)], plain_columns)
            self.assertEqual(wide[key]["columns"][-1]["column_uid"], f"pad-{COLUMNS - 1:05d}")

    def test_wip_age_columns_count_as_uncuttable_so_samples_are_not_emptied_for_nothing(self):
        resp = self.overview({"limit": "300"}, columns=NEAR_COLUMNS)
        self.assertEqual(resp.status_code, 200, resp.content[:300])
        body = resp.json()
        aggregate = sum(analytics._json_bytes(body[name]) for name in ("cumulative_flow", "dwell", "blocked"))
        # The range that failed: the aggregate sections alone are under the budget...
        self.assertLess(aggregate, OVERVIEW_BYTE_BUDGET - analytics._OVERVIEW_BYTE_MARGIN)
        self.assertGreater(aggregate, 0.9 * OVERVIEW_BYTE_BUDGET)
        # ...but with `wip_age.columns` no cut can hold it, so the response passes 1 MiB...
        self.assertGreater(len(resp.content), OVERVIEW_BYTE_BUDGET)
        self.assertEqual(len(body["wip_age"]["columns"]), len(self.overview({}, wide=False).json()["wip_age"]["columns"]) + NEAR_COLUMNS)
        # ...and the samples keep what the plain run sends.
        plain = self.overview({"limit": "300"}, wide=False).json()
        self.assertGreater(len(plain["wip_age"]["samples"]), 0)
        # By card: ages are measured at each request's own "now", so the floats differ.
        self.assertEqual(
            [(s["card_uid"], s["column_uid"]) for s in body["wip_age"]["samples"]],
            [(s["card_uid"], s["column_uid"]) for s in plain["wip_age"]["samples"]],
        )
        self.assertEqual(body["wip_age"]["sampled"], plain["wip_age"]["sampled"])

    def test_without_limit_nothing_is_thinned_or_cut(self):
        cfd = self.overview({}).json()["cumulative_flow"]
        self.assertEqual(len(cfd["days"]), DAYS)
        self.assertEqual(len(cfd["columns"]), COLUMNS)
        self.assertNotIn("sampled", cfd)


def _throughput_uids(body):
    return [
        uid
        for sample in body["throughput"]["samples"]
        for entry in (sample, *sample.get("by_group", ()))
        for uid in entry["card_uids"]
    ]


class FitOverviewSectionsUnitTests(SimpleTestCase):
    """``_fit_overview_sections`` on built sections: it cuts when a cut fits, and only then."""

    ROW = "r" * 1000

    def sections(self, wip_columns_bytes):
        return {
            "cumulative_flow": {"days": [{"date": "2026-01-01"}, {"date": "2026-01-02"}]},
            "dwell": {"columns": ["d" * 900_000]},
            "blocked": {"columns": []},
            "wip_age": {
                "columns": ["c" * wip_columns_bytes],
                "samples": [{"card_uid": f"c{i}", "value_days": float(i), "pad": self.ROW} for i in range(200)],
                "cards": {},
                "sampled": False,
            },
            "cycle_time": {"samples": [], "lead_time": {"samples": [], "sampled": False}, "cards": {}, "sampled": False},
            "throughput": {"samples": [], "cards": {}},
            "attention": {"items": [], "cards": {}},
        }

    def fit(self, sections):
        with mock.patch.object(flow_metrics, "card_directory", lambda flow, uids: {uid: self.ROW for uid in uids}):
            analytics._fit_overview_sections(sections, flow=None)
        return sections

    def test_a_cut_that_fits_is_made_and_holds_the_budget(self):
        sections = self.fit(self.sections(wip_columns_bytes=50_000))
        kept = len(sections["wip_age"]["samples"])
        self.assertTrue(sections["wip_age"]["sampled"])
        self.assertGreater(kept, 0)
        self.assertLess(kept, 200)
        total = sum(analytics._json_bytes(section) for section in sections.values())
        self.assertLessEqual(total, OVERVIEW_BYTE_BUDGET - analytics._OVERVIEW_BYTE_MARGIN)
        # The cut uses the room: each list section gets its floor added back to its share, so
        # the total lands within about one sample row (~2 KB with its `cards` entry) per
        # cut list of the budget, not far under it.
        self.assertGreater(total, OVERVIEW_BYTE_BUDGET - analytics._OVERVIEW_BYTE_MARGIN - 2 * 2100)

    def test_when_the_uncuttable_bytes_fill_the_budget_the_lists_are_left_whole(self):
        # 900 KB of aggregate sections fit on their own; 150 KB of `wip_age.columns` beside
        # them do not, whatever is cut from the samples.
        sections = self.fit(self.sections(wip_columns_bytes=150_000))
        self.assertEqual(len(sections["wip_age"]["samples"]), 200)
        self.assertFalse(sections["wip_age"]["sampled"])
        self.assertEqual(sections["wip_age"]["cards"], {})
