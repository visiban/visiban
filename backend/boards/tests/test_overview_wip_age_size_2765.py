"""How large the per-card work/wait split makes the Overview's ``wip_age`` (#2765).

Each gated stage's entry in a sample's ``dwell_by_column`` gains ``work_days``,
``wait_days``, ``unrecorded_days`` and one ``sub_columns`` row per sub-column, about
0.5 KB at the widest numbers. ``metrics/overview`` sends ``wip_age`` downsampled to
``limit`` samples (#2429), so its worst case is ``limit=300`` cards that each have
time in every gated stage of a board with six gated columns of four sub-columns
(``SubColumn.MAX_PER_COLUMN``), the shape #2833 bounds the heatmap with.

``flow_metrics.age`` is replaced by that worst case (every sample, every stage,
widest numbers) around the real function's own keys, each gated entry built by the
service's own ``_card_split`` so its shape is the real one, so the fixture builds with
``bulk_create`` and the test measures what the endpoint downsamples, adds the card
directory to and serializes; ``test_flow_card_split_2765.py`` pins the numbers.
"""

import json
from unittest import mock

from boards.models import Card, Column, SubColumn
from boards.services import flow_metrics
from boards.tests.test_flow_metrics import EndpointFixture
from boards.views.analytics import _OVERVIEW_WIP_AGE_SAMPLE_CAP

CARDS = 1000
LIMIT = 300
GATED_COLUMNS = 6
# Widest values a float day count serializes to (17 significant digits).
WIDE = 1234.5678901234567
ONE_MIB = 1024 * 1024
# The worst case at ``limit=300`` as first measured was 1,364,766 B for the whole Overview
# (1.30 MiB) with ASCII titles; with 500-character CJK titles and an assignee, a cap of 220
# gave 1,329,424 B, over the 1 MiB budget (views/analytics.py, #2833). #2848 added a server-side
# cap on the Overview's ``wip_age`` (``_OVERVIEW_WIP_AGE_SAMPLE_CAP``, 170: 1,035,087 B with CJK
# titles, 868,487 B with ASCII ones); no field or type changed. The claim is NARROWED (owner
# decision, 2026-12-02): this fixture is a heavy but not extreme case, and the bounds below hold
# for it, not for every legal payload. Known remaining gap, measured at 170 samples: 500-character
# EMOJI titles (4 bytes per character) 1,123,487 B; plus the longest legal user fields 1,282,947 B;
# plus a 255-character emoji swimlane name 1,455,667 B. #2854 closed that gap with a per-section
# byte budget (views/analytics.py, OVERVIEW_BYTE_BUDGET); test_overview_byte_budget_2854.py holds
# every section at its worst. CI measured about 1,290 B more than a local run, and each sample
# here adds ~5.9 KB.
OVERVIEW_SAMPLE_CAP = _OVERVIEW_WIP_AGE_SAMPLE_CAP
WIP_AGE_BOUND = ONE_MIB - 30_000
RESPONSE_BOUND = ONE_MIB
WORST_TITLE_LENGTH = 500  # Card.title max_length


class OverviewWipAgeSizeTests(EndpointFixture):
    def setUp(self):
        super().setUp()
        gated = [self.doing, self.review] + [
            Column.objects.create(board=self.board, name=f"Gate {i}", position=10 + i)
            for i in range(GATED_COLUMNS - 2)
        ]
        self.stages = {
            column.uid: [
                SubColumn.objects.create(column=column, position=i, name=f"Sub {i}").uid
                for i in range(SubColumn.MAX_PER_COLUMN)
            ]
            for column in gated
        }
        # The widest legal card: ``Card.title`` allows 500 characters and CJK ones are three bytes each in
        # UTF-8, so ``card_directory`` carries a heavy title beside a populated assignee. Not the extreme: emoji are
        # four bytes per character (see the known gap above).
        Card.objects.bulk_create(
            Card(
                board=self.board, column=self.doing, swimlane=self.lane, assignee=self.user,
                title=f"Card {i:04d} ".ljust(WORST_TITLE_LENGTH, "漢"),
            )
            for i in range(CARDS)
        )
        self.card_uids = list(Card.objects.filter(board=self.board, title__startswith="Card ").values_list("uid", flat=True))

    renamed = False

    def gated_entry(self, column_uid, sub_uids):
        """A gated entry built by the service's own ``_card_split``, so a change to its shape is measured here."""
        stage = flow_metrics._gate_last_index(self.board)[column_uid]
        self.assertEqual(stage.order, tuple(sub_uids))
        each = WIDE * flow_metrics.SECONDS_PER_DAY
        acc = {"recorded": True, "seconds": dict.fromkeys(sub_uids, each), "blocked": dict.fromkeys(sub_uids, each)}
        if self.renamed:
            # The largest case (#3719): ``time_by_sub_column`` with every part and the unnamed one.
            acc["renamed"] = True
            acc["named"] = {uid: [each, each] for uid in (*sub_uids, None)}
        value = WIDE * (len(sub_uids) + 1)
        return {"column_uid": column_uid, "value_days": value, **flow_metrics._card_split(stage, acc, value)}

    def worst_case(self, flow, flow_range):
        payload = self.real_age(flow, flow_range)
        dwell = [{"column_uid": self.backlog.uid, "value_days": WIDE}] + [
            self.gated_entry(uid, subs) for uid, subs in self.stages.items()
        ]
        payload["samples"] = [
            {
                "card_uid": uid, "column_uid": self.doing.uid, "value_days": WIDE,
                "start": "2026-11-30T23:59:59.999999+00:00", "dwell_by_column": dwell,
                "is_blocked": True, "blocked_days": WIDE,
            }
            for uid in self.card_uids
        ]
        return payload

    def wip_age(self, params):
        self.real_age = flow_metrics.age
        with mock.patch.object(flow_metrics, "age", self.worst_case):
            resp = self.client.get(self.url("overview"), {"days": "90", **params})
        self.assertEqual(resp.status_code, 200, resp.content)
        return resp, resp.json()["wip_age"]

    def test_the_worst_case_at_limit_300_fits_the_1_mib_budget(self):
        resp, wip_age = self.wip_age({"limit": str(LIMIT)})
        # The cap, not the requested limit, sets the count; the response says it was cut. At
        # 170 this fixture sits right at the edge of the Overview's byte budget (#2854), which may
        # trim a sample or two more (169 locally): the budget, not the cap, now guarantees 1 MiB.
        self.assertLessEqual(len(wip_age["samples"]), OVERVIEW_SAMPLE_CAP)
        self.assertGreater(len(wip_age["samples"]), OVERVIEW_SAMPLE_CAP - 10)
        self.assertEqual(wip_age["samples_total"], CARDS)
        self.assertTrue(wip_age["sampled"])
        size = len(json.dumps(wip_age, separators=(",", ":"), ensure_ascii=False).encode())
        self.assertLess(size, WIP_AGE_BOUND)
        self.assertLess(len(resp.content), RESPONSE_BOUND)

    def test_a_renamed_split_on_every_card_still_fits_by_keeping_fewer(self):
        # Every card carrying ``time_by_sub_column`` (#3719) costs samples, never the budget.
        self.renamed = True
        resp, wip_age = self.wip_age({"limit": LIMIT})
        self.assertGreater(len(wip_age["samples"]), 50)
        self.assertEqual(wip_age["samples_total"], CARDS)
        self.assertLess(len(json.dumps(wip_age, separators=(",", ":"), ensure_ascii=False).encode()), WIP_AGE_BOUND)
        self.assertLess(len(resp.content), RESPONSE_BOUND)

    def test_a_limit_under_the_cap_is_honored(self):
        _, wip_age = self.wip_age({"limit": "50"})
        self.assertEqual(len(wip_age["samples"]), 50)

    def test_direct_wip_age_is_not_capped(self):
        # ``metrics/wip-age`` keeps the caller's ``limit``; only the Overview is cut.
        self.real_age = flow_metrics.age
        with mock.patch.object(flow_metrics, "age", self.worst_case):
            resp = self.client.get(self.url("wip-age"), {"days": "90", "limit": str(LIMIT)})
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(len(resp.json()["samples"]), LIMIT)

    def test_the_split_is_most_of_that_size(self):
        # What the bound is guarding: the same samples without the split are a fraction of it.
        _, wip_age = self.wip_age({"limit": str(LIMIT)})
        with_split = len(json.dumps(wip_age, separators=(",", ":"), ensure_ascii=False).encode())
        for sample in wip_age["samples"]:
            sample["dwell_by_column"] = [
                {"column_uid": e["column_uid"], "value_days": e["value_days"]} for e in sample["dwell_by_column"]
            ]
        without = len(json.dumps(wip_age, separators=(",", ":"), ensure_ascii=False).encode())
        # More than half, not three quarters: the card directory's 500-character titles are now a real share too.
        self.assertGreater(with_split - without, with_split // 2)
