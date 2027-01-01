"""The drawer's time split names only sub-columns the record can name (#3719).

Work and wait keep the position rule (#2752). ``time_by_sub_column`` re-names
the same time by what the entering movement recorded, and uses null where the
name is gone or was never recorded.
"""
from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext

from boards.models import CardBlock, CardGateTransition, CardMovement
from boards.services import flow_metrics as fm
from boards.tests.test_flow_sub_columns_2752 import DAY, _GatedBoard


class CardSplitNameTests(_GatedBoard, TestCase):
    def _in_build(self, title, name="Doing", days=6):
        card = self._card(title, column=self.build)
        entered = self.now - days * DAY
        self._move(card, None, self.backlog, entered - 10 * DAY)
        mv = self._move(card, self.backlog, self.build, entered, to_gates=0)
        CardMovement.objects.filter(pk=mv.pk).update(to_sub_column_name=name)
        return card, entered

    def _entry(self, card):
        payload = fm.age(fm.load_board_flow(self.board, now=self.now), self._range())
        sample = next(s for s in payload["samples"] if s["card_uid"] == card.uid)
        return next(d for d in sample["dwell_by_column"] if d["column_uid"] == self.build.uid)

    def _named(self, entry):
        return [(s["sub_column_uid"], round(s["value_days"], 3)) for s in entry["time_by_sub_column"]]

    def _reorder(self):
        """Doing and Review swap places."""
        doing, review, _ = self.subs
        for sub, position in ((doing, 10), (review, 0), (doing, 1)):
            sub.position = position
            sub.save(update_fields=["position"])

    def test_an_unedited_stage_sends_no_second_breakdown(self):
        card, _ = self._in_build("plain")
        self.assertNotIn("time_by_sub_column", self._entry(card))

    def test_a_reorder_credits_the_recorded_sub_column_and_keeps_the_totals(self):
        card, _ = self._in_build("reorder")
        before = self._entry(card)
        self._reorder()
        after = self._entry(card)
        self.assertEqual(self._named(after), [(self.subs[0].uid, 6.0)])
        for key in ("value_days", "work_days", "wait_days", "unrecorded_days"):
            self.assertAlmostEqual(after[key], before[key], places=6)
        # The position rule is unchanged: ``sub_columns`` still says position 0.
        self.assertEqual([s["sub_column_uid"] for s in after["sub_columns"]], [self.subs[1].uid])

    def test_blocked_days_follow_the_recorded_sub_column(self):
        card, entered = self._in_build("blocked reorder")
        CardBlock.objects.create(
            card=card, board=self.board, column=self.build, reason="Vendor",
            blocked_at=entered + DAY, unblocked_at=entered + 3 * DAY,
        )
        self._reorder()
        blocked = [
            (s["sub_column_uid"], round(s["blocked_days"], 3))
            for s in self._entry(card)["time_by_sub_column"]
        ]
        self.assertEqual(blocked, [(self.subs[0].uid, 2.0)])

    def test_only_the_time_before_the_first_gate_is_renamed(self):
        card, entered = self._in_build("gated")
        self._gate(card, 0, 2, entered + 2 * DAY)
        CardGateTransition.objects.filter(card=card).update(sub_column_uid=self.subs[2].uid)
        self._reorder()
        self.assertEqual(self._named(self._entry(card)), [(self.subs[0].uid, 2.0), (self.subs[2].uid, 4.0)])

    def test_a_removed_sub_column_is_not_given_a_current_name(self):
        card, _ = self._in_build("removed")
        self.subs[0].delete()
        entry = self._entry(card)
        self.assertEqual(self._named(entry), [(None, 6.0)])
        self.assertAlmostEqual(entry["work_days"], 6.0, places=3)

    def test_a_movement_with_no_recorded_name_is_not_named(self):
        card, _ = self._in_build("legacy", name=None)
        self.assertEqual(self._named(self._entry(card)), [(None, 6.0)])

    def test_a_gate_row_whose_sub_column_was_removed_is_not_named(self):
        card, entered = self._in_build("gone")
        self._gate(card, 0, 1, entered + 2 * DAY)
        CardGateTransition.objects.filter(card=card).update(sub_column_uid="removeduid")
        self.assertEqual(self._named(self._entry(card)), [(self.subs[0].uid, 2.0), (None, 4.0)])

    def _archive_and_restore(self, card, entered):
        """Archived 2 days after ``entered`` and restored a day later."""
        for kind, day in (("archived", 2), ("unarchived", 3)):
            mv = self._move(card, self.build, self.build, entered + day * DAY)
            CardMovement.objects.filter(pk=mv.pk).update(movement_type=kind)

    def test_a_restored_card_keeps_the_name_its_entry_recorded(self):
        card, entered = self._in_build("restored")
        self._archive_and_restore(card, entered)
        self._reorder()
        self.assertEqual(self._named(self._entry(card)), [(self.subs[0].uid, 5.0)])

    def test_a_restore_after_an_unnamed_gate_is_not_given_the_entry_name(self):
        card, entered = self._in_build("gate then restore")
        self._gate(card, 0, 1, entered + DAY)
        self._archive_and_restore(card, entered)
        self.assertEqual(self._named(self._entry(card)), [(self.subs[0].uid, 1.0), (None, 4.0)])

    def test_a_gate_while_archived_drops_the_entry_name(self):
        card, entered = self._in_build("gate while archived")
        self._archive_and_restore(card, entered)
        self._gate(card, 0, 1, entered + 2.5 * DAY)
        self.assertEqual(self._named(self._entry(card)), [(self.subs[0].uid, 2.0), (None, 3.0)])

    def test_the_names_take_one_query_however_many_cards(self):
        self._in_build("one")

        def count():
            flow = fm.load_board_flow(self.board, now=self.now)
            with CaptureQueriesContext(connection) as ctx:
                fm.age(flow, self._range())
            return len(ctx.captured_queries)

        one = count()
        self._in_build("two")
        self._in_build("three")
        self.assertEqual(count(), one)
