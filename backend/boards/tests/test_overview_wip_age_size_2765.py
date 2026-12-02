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

CARDS = 1000
LIMIT = 300
GATED_COLUMNS = 6
# Widest values a float day count serializes to (17 significant digits).
WIDE = 1234.5678901234567
ONE_MIB = 1024 * 1024
# The worst case as measured when the split landed: ``wip_age`` alone is 1,331,556 B
# (1.27 MiB), of which the split is 1,069,200 B (594 B per gated entry; 262,356 B
# without it), and the whole Overview response 1,364,766 B (1.30 MiB). That is OVER the 1 MiB the Overview has to fit in
# (views/analytics.py, #2833), so this bound is a ratchet, not a budget: it documents
# the worst case and fails if anything grows it further. Bringing it under 1 MiB (a
# row cap like #2833's, or a leaner entry) is an open decision, tracked by follow-up #2848
# (which also covers the nightly load test's EXIT_OVERVIEW_PAYLOAD_BYTES bar).
# Rows with no time and no blocked time are omitted from ``sub_columns``, but this fixture
# is the real worst case, a card with time in every sub-column of every gated stage, so the
# omission leaves its size unchanged and the bound stays.
# Each bound sits ~1.5% above its own measured size, because the byte count differs slightly
# between environments (CI measured 1,366,056 B for the whole response, 1,290 B more than the
# local 1,364,766 B; ``wip_age`` alone is 1,331,556 B locally, ~1,332,850 B on CI). ``wip_age``
# and the whole response are separate quantities and must not share one bound. The headroom
# absorbs that jitter, yet stays far below the ~150 KB one extra field per sub-column row adds,
# which is the growth this ratchet exists to catch.
WIP_AGE_BOUND = 1_352_000
RESPONSE_BOUND = 1_385_000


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
        Card.objects.bulk_create(
            Card(board=self.board, column=self.doing, swimlane=self.lane, title=f"Card {i:04d} " + "x" * 80)
            for i in range(CARDS)
        )
        self.card_uids = list(Card.objects.filter(board=self.board, title__startswith="Card ").values_list("uid", flat=True))

    def gated_entry(self, column_uid, sub_uids):
        """A gated entry built by the service's own ``_card_split``, so a change to its shape is measured here."""
        stage = flow_metrics._gate_last_index(self.board)[column_uid]
        self.assertEqual(stage.order, tuple(sub_uids))
        each = WIDE * flow_metrics.SECONDS_PER_DAY
        acc = {"recorded": True, "seconds": dict.fromkeys(sub_uids, each), "blocked": dict.fromkeys(sub_uids, each)}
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

    def test_the_worst_case_at_limit_300_stays_under_its_ratchet(self):
        resp, wip_age = self.wip_age({"limit": str(LIMIT)})
        self.assertEqual(len(wip_age["samples"]), LIMIT)
        self.assertEqual(wip_age["samples_total"], CARDS)
        size = len(json.dumps(wip_age, separators=(",", ":")).encode())
        self.assertLess(size, WIP_AGE_BOUND)
        self.assertLess(len(resp.content), RESPONSE_BOUND)
        # Over budget today (see WIP_AGE_BOUND): pinned so a fix shows up here as a change to make.
        self.assertGreater(len(resp.content), ONE_MIB)

    def test_the_split_is_most_of_that_size(self):
        # What the bound is guarding: the same samples without the split are a fraction of it.
        _, wip_age = self.wip_age({"limit": str(LIMIT)})
        with_split = len(json.dumps(wip_age, separators=(",", ":")).encode())
        for sample in wip_age["samples"]:
            sample["dwell_by_column"] = [
                {"column_uid": e["column_uid"], "value_days": e["value_days"]} for e in sample["dwell_by_column"]
            ]
        without = len(json.dumps(wip_age, separators=(",", ":")).encode())
        self.assertGreater(with_split - without, (with_split * 3) // 4)
