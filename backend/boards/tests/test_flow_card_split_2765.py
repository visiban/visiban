"""The per-card work/wait split on wip-age samples (#2765).

Each gated stage's entry in a sample's ``dwell_by_column`` gains ``work_days``,
``wait_days``, ``unrecorded_days`` and ``sub_columns``, read from the same
``Visit.sub_spans`` as the column figures and clipped to the card's age window.
An ungated column's entry is unchanged.
"""
from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext

from boards.models import CardBlock, CardGateTransition, CardMovement, CardParentLink, Column, SubColumn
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

    def test_sub_columns_with_no_time_and_no_block_are_omitted(self):
        entered = self.now - 5 * DAY
        card = self._in_build("skipper", entered, gates=0)
        # Jumps from the first sub-column straight to the last: Review never holds the card.
        self._gate(card, 0, 2, entered + 2 * DAY)
        build = self._build_entry(card)
        self.assertEqual([s["sub_column_uid"] for s in build["sub_columns"]], [self.subs[0].uid, self.subs[2].uid])
        self.assertEqual([round(s["value_days"], 3) for s in build["sub_columns"]], [2.0, 3.0])

    def test_omitting_rows_leaves_the_totals_unchanged(self):
        entered = self.now - 5 * DAY
        card = self._in_build("skipper2", entered, gates=0)
        self._gate(card, 0, 2, entered + 2 * DAY)
        build = self._build_entry(card)
        self.assertEqual(len(build["sub_columns"]), 2)
        self.assertAlmostEqual(build["work_days"], 2.0, places=3)
        self.assertAlmostEqual(build["wait_days"], 3.0, places=3)
        self.assertAlmostEqual(build["unrecorded_days"], 0.0, places=3)
        self._assert_parts_add_up(build)

    def test_a_row_with_only_blocked_time_is_kept(self):
        entered = self.now - 5 * DAY
        card = self._in_build("blockedrow", entered, gates=0)
        self._gate(card, 0, 2, entered + 2 * DAY)
        build = self._build_entry(card)
        self.assertNotIn(self.subs[1].uid, [s["sub_column_uid"] for s in build["sub_columns"]])
        # The omission test is "no time AND no blocked time": a row with either one stays.
        acc = {"recorded": True, "seconds": {self.subs[1].uid: 0.0}, "blocked": {self.subs[1].uid: 60.0}}
        stage = fm._gate_last_index(self.board)[self.build.uid]
        split = fm._card_split(stage, acc, 1.0)
        self.assertEqual([s["sub_column_uid"] for s in split["sub_columns"]], [self.subs[1].uid])

    def test_a_recorded_card_with_only_zero_rows_gives_empty_sub_columns_and_numeric_split(self):
        stage = fm._gate_last_index(self.board)[self.build.uid]
        split = fm._card_split(stage, {"recorded": True, "seconds": {}, "blocked": {}}, 0.0)
        self.assertEqual(split["sub_columns"], [])
        self.assertEqual(split["work_days"], 0.0)
        self.assertEqual(split["wait_days"], 0.0)
        self.assertEqual(split["unrecorded_days"], 0.0)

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
        # Ready never held the card, so its row is omitted (#2765).
        doing, review = build["sub_columns"]
        self.assertAlmostEqual(doing["blocked_days"], 2.0, places=3)
        self.assertAlmostEqual(review["blocked_days"], 1.0, places=3)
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

    def _assert_parts_add_up(self, build):
        """The per-sub-column days are the split's parts, and the parts are the entry's time."""
        subs = build["sub_columns"]
        self.assertAlmostEqual(sum(s["value_days"] for s in subs if not s["is_wait"]), build["work_days"], places=6)
        self.assertAlmostEqual(sum(s["value_days"] for s in subs if s["is_wait"]), build["wait_days"], places=6)
        self.assertAlmostEqual(
            build["work_days"] + build["wait_days"] + build["unrecorded_days"], build["value_days"], places=6,
        )

    def test_a_released_planned_child_splits_only_its_time_since_release(self):
        # Enters Build in Doing, passes to Review, is released by its parent a day later, then
        # passes to Ready. The age clock starts at the release (#2755), so the stays before it are
        # clipped to it: Doing drops out and Review keeps only its time after the release.
        entered = self.now - 6 * DAY
        card = self._in_build("planned", entered, gates=2)
        self._gate(card, 0, 1, entered + DAY)
        self._gate(card, 1, 2, entered + 4 * DAY)
        parent = self._card("Parent", column=self.backlog)
        CardParentLink.objects.create(
            parent=parent, child=card, needed_at_column=self.build, planned_released_at=entered + 2 * DAY,
        )
        sample = self._sample(card)
        self.assertEqual(sample["start"], fm._iso(entered + 2 * DAY))
        build = next(d for d in sample["dwell_by_column"] if d["column_uid"] == self.build.uid)
        self.assertAlmostEqual(build["value_days"], 4.0, places=3)
        # Doing had no time after the release, so its row is omitted (#2765).
        self.assertEqual([s["sub_column_uid"] for s in build["sub_columns"]], [self.subs[1].uid, self.subs[2].uid])
        self.assertEqual([round(s["value_days"], 3) for s in build["sub_columns"]], [2.0, 2.0])
        self.assertAlmostEqual(build["work_days"], 2.0, places=3)
        self.assertAlmostEqual(build["wait_days"], 2.0, places=3)
        self.assertAlmostEqual(build["unrecorded_days"], 0.0, places=3)
        self._assert_parts_add_up(build)

    def test_a_restored_card_resumes_its_sub_column_and_skips_the_archived_gap(self):
        # In Ready for a day, archived for two, restored a day ago. A restore writes no
        # ``to_gates_passed`` (#2360), so the restored stay carries the earlier stay's record.
        entered = self.now - 4 * DAY
        card = self._in_build("restored", entered, to_gates=2, gates=2)
        for kind, at in ((CardMovement.MovementType.ARCHIVED, entered + DAY), (CardMovement.MovementType.UNARCHIVED, self.now - DAY)):
            mv = CardMovement.objects.create(
                card=card, board=self.board, from_column=self.build, to_column=self.build, moved_by=self.user,
                movement_type=kind,
            )
            CardMovement.objects.filter(pk=mv.pk).update(moved_at=at)
        build = self._build_entry(card)
        self.assertAlmostEqual(build["value_days"], 2.0, places=3)
        self.assertAlmostEqual(build["wait_days"], 2.0, places=3)
        self.assertAlmostEqual(build["work_days"], 0.0, places=3)
        self.assertAlmostEqual(build["unrecorded_days"], 0.0, places=3)
        self._assert_parts_add_up(build)

    def test_unsplit_then_re_split_names_only_todays_sub_columns(self):
        # A stay recorded against sub-columns that were removed (the stage unsplit), then a new set
        # (re-split). The old rows fall in today's sub-column at their index (``sub_at``), so every
        # day lands in a sub-column the drawer can name, and the parts still add up.
        entered = self.now - 6 * DAY
        card = self._in_build("resplit", entered, gates=2)
        old_review = self.subs[1].uid
        CardGateTransition.objects.create(
            card=card, board=self.board, column=self.build, kind="pass", from_index=0, to_index=1,
            sub_column_uid=old_review, created_at=entered + 2 * DAY,
        )
        SubColumn.objects.filter(column=self.build).delete()
        fresh = [SubColumn.objects.create(column=self.build, position=i, name=n) for i, n in enumerate(["Code", "Test", "Wait"])]
        CardGateTransition.objects.create(
            card=card, board=self.board, column=self.build, kind="pass", from_index=1, to_index=2,
            sub_column_uid=fresh[2].uid, created_at=entered + 4 * DAY,
        )
        build = self._build_entry(card)
        self.assertEqual([s["sub_column_uid"] for s in build["sub_columns"]], [s.uid for s in fresh])
        self.assertNotIn(old_review, [s["sub_column_uid"] for s in build["sub_columns"]])
        self.assertEqual([round(s["value_days"], 3) for s in build["sub_columns"]], [2.0, 2.0, 2.0])
        self.assertAlmostEqual(build["work_days"], 4.0, places=3)
        self.assertAlmostEqual(build["wait_days"], 2.0, places=3)
        self._assert_parts_add_up(build)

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
