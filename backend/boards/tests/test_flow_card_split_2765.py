"""The per-card work/wait split on wip-age samples (#2765).

Each gated stage's entry in a sample's ``dwell_by_column`` gains ``work_days``,
``wait_days``, ``unrecorded_days`` and ``sub_columns``, read from the same
``Visit.sub_spans`` as the column figures and clipped to the card's age window.
An ungated column's entry is unchanged.
"""
from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext

from boards.models import CardBlock, CardGateTransition, Column
from boards.services import flow_metrics as fm
from boards.tests.test_flow_sub_columns_2752 import DAY, _GatedBoard


class CardSplitTests(_GatedBoard, TestCase):
    def _in_build(self, title, entered, to_gates=0, gates=0):
        card = self._card(title, column=self.build, gates=gates)
        self._move(card, None, self.backlog, entered - 10 * DAY)
        self._move(card, self.backlog, self.build, entered, to_gates=to_gates)
        return card

    def _sample(self, card):
        payload = fm.age(fm.load_board_flow(self.board, now=self.now), self._range())
        return next(s for s in payload["samples"] if s["card_uid"] == card.uid)

    def _build_entry(self, card):
        sample = self._sample(card)
        return next(d for d in sample["dwell_by_column"] if d["column_uid"] == self.build.uid)

    def test_a_recorded_visit_splits_into_work_and_wait(self):
        entered = self.now - 6 * DAY
        card = self._in_build("rec", entered, gates=2)
        self._gate(card, 0, 1, entered + 2 * DAY)
        self._gate(card, 1, 2, entered + 3 * DAY)
        build = self._build_entry(card)
        self.assertAlmostEqual(build["value_days"], 6.0, places=3)
        self.assertAlmostEqual(build["work_days"], 3.0, places=3)
        self.assertAlmostEqual(build["wait_days"], 3.0, places=3)
        self.assertAlmostEqual(build["unrecorded_days"], 0.0, places=3)
        self.assertEqual([s["sub_column_uid"] for s in build["sub_columns"]], [s.uid for s in self.subs])
        self.assertEqual([s["is_wait"] for s in build["sub_columns"]], [False, False, True])
        self.assertEqual([round(s["value_days"], 3) for s in build["sub_columns"]], [2.0, 1.0, 3.0])

    def test_no_record_gives_null_split_not_zeros(self):
        card = self._in_build("legacy", self.now - 4 * DAY, to_gates=None)
        build = self._build_entry(card)
        self.assertIsNone(build["work_days"])
        self.assertIsNone(build["wait_days"])
        self.assertEqual(build["sub_columns"], [])
        self.assertAlmostEqual(build["unrecorded_days"], build["value_days"], places=6)

    def test_recorded_and_unrecorded_visits_mix(self):
        # A legacy visit to Build, on to QA, then a recorded visit back, all in one age window.
        self.done.position = 3
        self.done.save(update_fields=["position"])
        qa = Column.objects.create(board=self.board, name="QA", position=2)
        card = self._in_build("mix", self.now - 10 * DAY, to_gates=None)
        self._move(card, self.build, qa, self.now - 6 * DAY)
        self._move(card, qa, self.build, self.now - 4 * DAY, to_gates=0)
        build = self._build_entry(card)
        self.assertAlmostEqual(build["value_days"], 8.0, places=3)
        self.assertAlmostEqual(build["work_days"], 4.0, places=3)
        self.assertAlmostEqual(build["wait_days"], 0.0, places=3)
        self.assertAlmostEqual(build["unrecorded_days"], 4.0, places=3)

    def test_a_block_spanning_two_sub_columns_and_the_age_start(self):
        entered = self.now - 6 * DAY
        card = self._in_build("blocked", entered, gates=1)
        self._gate(card, 0, 1, entered + 2 * DAY)
        # Begins a day before the card's age clock and ends a day into Review.
        CardBlock.objects.create(
            card=card, board=self.board, column=self.build, reason="Vendor",
            blocked_at=entered - DAY, unblocked_at=entered + 3 * DAY,
        )
        sample = self._sample(card)
        build = next(d for d in sample["dwell_by_column"] if d["column_uid"] == self.build.uid)
        doing, review, ready = build["sub_columns"]
        self.assertAlmostEqual(doing["blocked_days"], 2.0, places=3)
        self.assertAlmostEqual(review["blocked_days"], 1.0, places=3)
        self.assertEqual(ready["blocked_days"], 0.0)
        # Never subtracted: the stays keep their full length.
        self.assertAlmostEqual(doing["value_days"], 2.0, places=3)
        self.assertAlmostEqual(sample["blocked_days"], 3.0, places=3)

    def test_a_reopen_moves_time_back_to_work(self):
        entered = self.now - 5 * DAY
        card = self._in_build("reopen", entered, gates=0)
        self._gate(card, 0, 2, entered + DAY)
        self._gate(card, 2, 0, entered + 3 * DAY)
        build = self._build_entry(card)
        self.assertAlmostEqual(build["work_days"], 3.0, places=3)
        self.assertAlmostEqual(build["wait_days"], 2.0, places=3)

    def test_an_ungated_column_entry_is_unchanged(self):
        self.done.position = 3
        self.done.save(update_fields=["position"])
        qa = Column.objects.create(board=self.board, name="QA", position=2)
        card = self._in_build("plain", self.now - 3 * DAY)
        self._move(card, self.build, qa, self.now - DAY)
        type(card).objects.filter(pk=card.pk).update(column=qa)
        entries = self._sample(card)["dwell_by_column"]
        self.assertEqual([e["column_uid"] for e in entries], [self.build.uid, qa.uid])
        for entry in entries:
            if entry["column_uid"] == self.build.uid:
                continue
            self.assertEqual(set(entry), {"column_uid", "value_days"})

    def test_endpoint_carries_the_split_without_more_queries(self):
        def queries():
            with CaptureQueriesContext(connection) as ctx:
                resp = self.client.get(f"/api/v1/boards/{self.board.pk}/metrics/wip-age/", {"days": 30})
            self.assertEqual(resp.status_code, 200)
            return len(ctx.captured_queries), resp.json()

        entered = self.now - 6 * DAY
        first = self._in_build("q0", entered, gates=1)
        self._gate(first, 0, 1, entered + DAY)
        one, _ = queries()
        for i in range(5):
            card = self._in_build(f"q{i + 1}", entered, gates=2)
            self._gate(card, 0, 1, entered + DAY)
            self._gate(card, 1, 2, entered + 2 * DAY)
            CardBlock.objects.create(
                card=card, board=self.board, column=self.build, reason="r", blocked_at=entered, unblocked_at=None,
            )
        many, payload = queries()
        self.assertEqual(one, many)
        build = next(d for d in payload["samples"][0]["dwell_by_column"] if d["column_uid"] == self.build.uid)
        self.assertIn("sub_columns", build)
        self.assertTrue(CardGateTransition.objects.exists())
