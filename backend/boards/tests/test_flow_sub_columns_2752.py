"""Per-sub-column dwell and counts for gated stages (#2752).

A gated stage's dwell column gains ``sub_columns``: each current sub-column's
cards now, its cards at cumulative flow's two count instants, and its own
completed-dwell percentiles, all read from the gate history the dwell load
already holds. A stage with no sub-columns gains nothing.
"""
import datetime

from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import (
    Board, BoardMembership, Card, CardBlock, CardGateTransition, CardMovement, Column, SubColumn, Swimlane,
)
from boards.services import flow_metrics as fm

DAY = datetime.timedelta(days=1)
UTC = datetime.timezone.utc


class _GatedBoard:
    def setUp(self):
        self.user = User.objects.create_user(username="flow2752", password="pw")
        self.board = Board.objects.create(name="Gated", owner=self.user)
        BoardMembership.objects.create(board=self.board, user=self.user, role="admin")
        self.backlog = Column.objects.create(board=self.board, name="Backlog", position=0)
        self.build = Column.objects.create(board=self.board, name="Build", position=1)
        self.done = Column.objects.create(board=self.board, name="Done", position=2, is_done=True)
        self.subs = [
            SubColumn.objects.create(column=self.build, position=i, name=name)
            for i, name in enumerate(["Doing", "Review", "Ready"])
        ]
        self.lane = Swimlane.objects.create(board=self.board, name="Lane", position=0)
        self.now = timezone.now()
        self.t0 = self.now - 20 * DAY
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def _card(self, title, column=None, gates=0):
        return Card.objects.create(
            board=self.board, column=column or self.done, swimlane=self.lane, title=title,
            created_by=self.user, gates_passed=gates,
        )

    def _move(self, card, src, dst, at, to_gates=None):
        mv = CardMovement.objects.create(
            card=card, board=self.board, from_column=src, to_column=dst, moved_by=self.user,
            to_gates_passed=to_gates,
        )
        CardMovement.objects.filter(pk=mv.pk).update(moved_at=at)
        return mv

    def _gate(self, card, from_index, to_index, at):
        CardGateTransition.objects.create(
            card=card, board=self.board, column=self.build,
            kind="pass" if to_index > from_index else "reopen",
            from_index=from_index, to_index=to_index, created_at=at,
        )

    def _finished(self, title, doing, review, ready, entered):
        """Through Build: ``doing``, ``review`` and ``ready`` days in each sub-column, then Done."""
        card = self._card(title)
        self._move(card, None, self.backlog, self.t0)
        self._move(card, self.backlog, self.build, entered, to_gates=0)
        self._gate(card, 0, 1, entered + doing * DAY)
        self._gate(card, 1, 2, entered + (doing + review) * DAY)
        self._move(card, self.build, self.done, entered + (doing + review + ready) * DAY)
        return card

    def _range(self, days=30):
        return fm.rolling_range(days, now=self.now, zone=UTC)

    def _subs(self, flow=None, flow_range=None):
        dwell = fm.column_dwell(flow or fm.load_board_flow(self.board, now=self.now), flow_range or self._range())
        return {c["column_uid"]: c for c in dwell["columns"]}


class SubColumnFlowTests(_GatedBoard, TestCase):
    def test_each_sub_column_reports_its_own_dwell(self):
        # Five visits: percentiles need MIN_PERCENTILE_SAMPLE_SIZE samples to be numbers.
        for i, (doing, review, ready) in enumerate([(1, 2, 3), (2, 2, 1), (3, 2, 2), (2, 1, 2), (2, 3, 2)]):
            self._finished(f"F{i}", doing, review, ready, self.t0 + DAY)
        build = self._subs()[self.build.uid]
        self.assertEqual([s["name"] for s in build["sub_columns"]], ["Doing", "Review", "Ready"])
        self.assertEqual([s["sub_column_uid"] for s in build["sub_columns"]], [s.uid for s in self.subs])
        self.assertEqual([s["is_wait"] for s in build["sub_columns"]], [False, False, True])
        doing, review, ready = build["sub_columns"]
        self.assertEqual([doing["sample_size"], review["sample_size"], ready["sample_size"]], [5, 5, 5])
        self.assertAlmostEqual(doing["percentiles"]["p50"], 2.0)
        self.assertAlmostEqual(review["percentiles"]["p50"], 2.0)
        self.assertAlmostEqual(ready["percentiles"]["p50"], 2.0)

    def test_a_sub_column_passed_at_once_is_no_sample(self):
        # Enters straight into Ready: no time in Doing or Review.
        card = self._card("skip")
        self._move(card, None, self.backlog, self.t0)
        self._move(card, self.backlog, self.build, self.t0 + DAY, to_gates=2)
        self._move(card, self.build, self.done, self.t0 + 3 * DAY)
        doing, review, ready = self._subs()[self.build.uid]["sub_columns"]
        self.assertEqual((doing["sample_size"], review["sample_size"], ready["sample_size"]), (0, 0, 1))

    def test_current_counts_follow_gates_passed_and_sum_to_the_column(self):
        for gates in (0, 0, 2, 2, 2, 1):
            card = self._card(f"G{gates}", column=self.build, gates=gates)
            self._move(card, None, self.build, self.t0, to_gates=gates)
        build = self._subs()[self.build.uid]
        self.assertEqual([s["current_count"] for s in build["sub_columns"]], [2, 1, 3])
        archived = self._card("gone", column=self.build, gates=0)
        Card.objects.filter(pk=archived.pk).update(archived_at=self.now)
        self.assertEqual([s["current_count"] for s in self._subs()[self.build.uid]["sub_columns"]], [2, 1, 3])

    def test_start_and_end_counts_show_the_queue_change(self):
        # In Ready since before the range: counted at both ends.
        old = self._card("old", column=self.build, gates=2)
        self._move(old, None, self.build, self.now - 40 * DAY, to_gates=2)
        # Reached Ready inside the range: a queue of +1 there, -1 in Doing.
        new = self._card("new", column=self.build, gates=2)
        self._move(new, None, self.build, self.now - 40 * DAY, to_gates=0)
        self._gate(new, 0, 2, self.now - 5 * DAY)
        doing, review, ready = self._subs()[self.build.uid]["sub_columns"]
        self.assertEqual((doing["start_count"], doing["end_count"]), (1, 0))
        self.assertEqual((review["start_count"], review["end_count"]), (0, 0))
        self.assertEqual((ready["start_count"], ready["end_count"]), (1, 2))

    def test_no_whole_day_gives_null_counts(self):
        card = self._card("c", column=self.build)
        self._move(card, None, self.build, self.t0, to_gates=0)
        today = self.now.date()
        flow_range = fm.FlowRange(self.now - DAY, self.now, today, today - DAY, UTC)
        doing = self._subs(flow_range=flow_range)[self.build.uid]["sub_columns"][0]
        self.assertIsNone(doing["start_count"])
        self.assertIsNone(doing["end_count"])

    def test_an_ungated_column_has_no_sub_columns_key(self):
        self._finished("F", 1, 1, 1, self.t0 + DAY)
        self.assertNotIn("sub_columns", self._subs()[self.backlog.uid])

    def test_an_ungated_board_is_unchanged(self):
        SubColumn.objects.filter(column=self.build).delete()
        self._finished("F", 1, 1, 1, self.t0 + DAY)
        flow = fm.load_board_flow(self.board, now=self.now)
        self.assertEqual(fm.sub_column_flow(flow, self._range()), {})
        for column in fm.column_dwell(flow, self._range())["columns"]:
            self.assertNotIn("sub_columns", column)

    def test_absent_gate_history_gives_empty_samples_not_an_error(self):
        # #1075: a visit with no sub_spans (no gate index loaded) is skipped, never guessed.
        card = self._card("c", column=self.build)
        self._move(card, None, self.build, self.t0, to_gates=0)
        flow = fm.load_board_flow(self.board, now=self.now)
        for visit in flow.cards[0].visits:
            visit.sub_spans = None
        doing = fm.sub_column_flow(flow, self._range())[self.build.uid][0]
        self.assertEqual(doing["sample_size"], 0)
        self.assertEqual(doing["start_count"], 0)
        self.assertEqual(doing["current_count"], 1)

    def test_endpoint_returns_sub_columns(self):
        self._finished("F", 1, 2, 3, self.t0 + DAY)
        resp = self.client.get(f"/api/v1/boards/{self.board.pk}/metrics/dwell/", {"days": 30})
        self.assertEqual(resp.status_code, 200)
        columns = {c["column_uid"]: c for c in resp.json()["columns"]}
        self.assertEqual(len(columns[self.build.uid]["sub_columns"]), 3)
        self.assertNotIn("sub_columns", columns[self.backlog.uid])
        # Every entry carries exactly the documented fields.
        from drf_spectacular.generators import SchemaGenerator

        schema = SchemaGenerator().get_schema(request=None, public=True)["components"]["schemas"]
        documented = set(schema["FlowDwellSubColumn"]["properties"])
        for entry in columns[self.build.uid]["sub_columns"]:
            self.assertEqual(set(entry), documented)
        self.assertIn("sub_columns", schema["FlowDwellColumn"]["properties"])

    def test_wait_spans_match_the_last_sub_columns_spans(self):
        self._finished("F", 1, 2, 3, self.t0 + DAY)
        flow = fm.load_board_flow(self.board, now=self.now)
        visit = next(v for v in flow.cards[0].visits if v.key == self.build.uid)
        last = [(b, e) for b, e, uid in visit.sub_spans if uid == self.subs[-1].uid]
        self.assertEqual(last, visit.wait_spans)


class LegacyVisitTests(_GatedBoard, TestCase):
    """A visit that began before gates were recorded is left out, never given to the first sub-column."""

    def _legacy(self, title, days):
        # Pre-1.3: the entering movement has no to_gates_passed and the visit no gate rows.
        card = self._card(title)
        self._move(card, None, self.backlog, self.t0)
        self._move(card, self.backlog, self.build, self.t0 + DAY, to_gates=None)
        self._move(card, self.build, self.done, self.t0 + (1 + days) * DAY)
        return card

    def test_a_legacy_visit_is_no_sample_and_has_no_split(self):
        card = self._legacy("old", 9)
        doing, review, ready = self._subs()[self.build.uid]["sub_columns"]
        self.assertEqual((doing["sample_size"], review["sample_size"], ready["sample_size"]), (0, 0, 0))
        dwell = fm.completed_dwell(fm.load_board_flow(self.board, now=self.now), self._range())
        sample = next(
            s for s in dwell["samples"] if s["card_uid"] == card.uid and s["column_uid"] == self.build.uid
        )
        # The stage's own dwell keeps the visit; only the split is unknown.
        self.assertAlmostEqual(sample["value_days"], 9.0)
        self.assertIsNone(sample["wait_days"])
        self.assertIsNone(sample["work_days"])

    def test_the_cycle_time_split_counts_a_legacy_visit_as_work(self):
        # Unchanged cycle-time output: a visit with no wait spans adds no wait.
        card = self._legacy("old", 9)
        flow = fm.load_board_flow(self.board, now=self.now)
        sample = next(s for s in fm.cycle_time(flow, self._range())["samples"] if s["card_uid"] == card.uid)
        self.assertEqual(sample["wait_days"], 0.0)
        self.assertEqual(sample["work_days"], sample["value_days"])
        self.assertGreater(sample["value_days"], 0)

    def test_legacy_visits_do_not_move_the_first_sub_columns_median(self):
        for i in range(5):
            self._finished(f"F{i}", 2, 1, 1, self.t0 + DAY)
        for i in range(5):
            self._legacy(f"L{i}", 12)
        doing = self._subs()[self.build.uid]["sub_columns"][0]
        self.assertEqual(doing["sample_size"], 5)
        self.assertAlmostEqual(doing["percentiles"]["p50"], 2.0)

    def test_a_gate_row_inside_the_visit_is_evidence(self):
        card = self._card("upgraded")
        self._move(card, None, self.backlog, self.t0)
        self._move(card, self.backlog, self.build, self.t0 + DAY, to_gates=None)
        self._gate(card, 0, 2, self.t0 + 3 * DAY)
        self._move(card, self.build, self.done, self.t0 + 4 * DAY)
        doing, review, ready = self._subs()[self.build.uid]["sub_columns"]
        self.assertEqual((doing["sample_size"], review["sample_size"], ready["sample_size"]), (1, 0, 1))


class SubColumnBlockedTests(_GatedBoard, TestCase):
    """#2757: blocked time counts in the sub-column where it happened, never subtracted."""

    def _block(self, card, begin, end):
        CardBlock.objects.create(
            card=card, board=self.board, column=self.build, reason="Vendor", blocked_at=begin, unblocked_at=end,
        )

    def test_blocked_days_follow_the_sub_column_the_card_was_in(self):
        entered = self.t0 + DAY
        card = self._finished("F", 2, 2, 3, entered)
        # One day in Doing and one in Review, then half a day in Ready (wait).
        self._block(card, entered + DAY, entered + 3 * DAY)
        self._block(card, entered + 5 * DAY, entered + 5.5 * DAY)
        doing, review, ready = self._subs()[self.build.uid]["sub_columns"]
        self.assertAlmostEqual(doing["blocked_days"], 1.0)
        self.assertAlmostEqual(review["blocked_days"], 1.0)
        self.assertAlmostEqual(ready["blocked_days"], 0.5)
        # Never subtracted: each sub-column's time is still its whole stay.
        self.assertEqual((doing["sample_size"], ready["sample_size"]), (1, 1))

    def test_blocked_days_are_clipped_to_the_range_and_skip_legacy_visits(self):
        entered = self.now - 3 * DAY
        card = self._card("open", column=self.build, gates=0)
        self._move(card, None, self.build, entered, to_gates=0)
        self._block(card, self.now - 40 * DAY, self.now - DAY)
        legacy = self._card("legacy", column=self.build, gates=0)
        self._move(legacy, None, self.build, self.now - 10 * DAY, to_gates=None)
        self._block(legacy, self.now - 5 * DAY, self.now - DAY)
        doing = self._subs()[self.build.uid]["sub_columns"][0]
        # Only the open card's two days in Doing: the block began before the
        # visit, and the legacy visit has no recorded sub-column.
        self.assertAlmostEqual(doing["blocked_days"], 2.0)

    def test_a_block_split_by_a_done_stretch_counts_each_piece_once(self):
        t = self.t0 + DAY
        card = self._card("reopened", column=self.build, gates=0)
        self._move(card, None, self.build, t, to_gates=0)
        self._move(card, self.build, self.done, t + 2 * DAY)
        self._move(card, self.done, self.build, t + 5 * DAY, to_gates=0)
        self._move(card, self.build, self.backlog, t + 7 * DAY)
        # One day before Done and one after the reopen; the three in Done add nothing.
        self._block(card, t + DAY, t + 6 * DAY)
        doing = self._subs()[self.build.uid]["sub_columns"][0]
        self.assertAlmostEqual(doing["blocked_days"], 2.0)

    def test_no_blocks_gives_zero(self):
        self._finished("F", 1, 1, 1, self.t0 + DAY)
        self.assertEqual([s["blocked_days"] for s in self._subs()[self.build.uid]["sub_columns"]], [0, 0, 0])

    def test_dwell_and_blocked_summary_share_one_block_query(self):
        entered = self.t0 + DAY
        card = self._finished("F", 2, 2, 3, entered)
        self._block(card, entered + DAY, entered + 3 * DAY)
        flow = fm.load_board_flow(self.board, now=self.now)
        flow_range = self._range()
        with CaptureQueriesContext(connection) as ctx:
            fm.column_dwell(flow, flow_range)
            fm.blocked_summary(flow, flow_range)
        # One block read, and the one Done-transition read it makes (#2775), which
        # names card_blocks only in its subquery. A second section adds neither.
        sql = [q["sql"] for q in ctx.captured_queries]
        self.assertEqual(len([q for q in sql if "card_movements" in q]), 1, sql)
        self.assertEqual(len([q for q in sql if "card_movements" not in q and "card_blocks" in q]), 1, sql)
        self.assertEqual(len(sql), 2, sql)

    def test_an_ungated_board_reads_no_block_rows_for_dwell(self):
        SubColumn.objects.filter(column=self.build).delete()
        self._finished("F", 1, 1, 1, self.t0 + DAY)
        flow = fm.load_board_flow(self.board, now=self.now)
        with self.assertNumQueries(0):
            fm.column_dwell(flow, self._range())


class SubColumnFlowPerformanceTests(_GatedBoard, TestCase):
    """A long gate history adds rows to the one gate read, never queries (#2752 AC 5)."""

    def _dwell_queries(self):
        with CaptureQueriesContext(connection) as ctx:
            resp = self.client.get(f"/api/v1/boards/{self.board.pk}/metrics/dwell/", {"days": 30})
        self.assertEqual(resp.status_code, 200)
        return len(ctx.captured_queries), resp.json()

    def test_query_count_does_not_grow_with_gate_history(self):
        card = self._finished("short", 1, 1, 1, self.t0 + DAY)
        short, _ = self._dwell_queries()
        # 600 more gate rows: a card bounced between Review and Ready for two weeks.
        start = self.t0 + 2 * DAY
        rows = [
            CardGateTransition(
                card=card, board=self.board, column=self.build, kind="pass" if i % 2 == 0 else "reopen",
                from_index=1 + i % 2, to_index=2 - i % 2, created_at=start + i * datetime.timedelta(minutes=30),
            )
            for i in range(600)
        ]
        CardGateTransition.objects.bulk_create(rows)
        long, payload = self._dwell_queries()
        self.assertEqual(long, short)
        build = next(c for c in payload["columns"] if c["column_uid"] == self.build.uid)
        self.assertEqual(len(build["sub_columns"]), 3)
