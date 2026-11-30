"""The #2360 work/wait split on metrics/swimlanes and the MCP flow tools (#2751).

``swimlane_comparison`` rows and its ``board`` gain ``split_work_days``,
``split_wait_days`` and ``split_finished``: the In period visits to gated
stages, each under the swimlane the card left the column from (#2334), the sums
withheld under the sample-size floor. ``board_flow_metrics`` returns the board's
split from the same service, and ``aging_cards`` names the sub-column a card is
aging in.
"""
from unittest import mock

from boards.models import Card, CardMovement, SubColumn, Swimlane
from boards.tests.test_flow_gated_wait_2360 import DAY, GatedWaitTests
from mcp_server import tools
from mcp_server.context import reset_current_user, set_current_user
from rest_framework.test import APIClient


class SwimlaneSplitTests(GatedWaitTests):
    def setUp(self):
        super().setUp()
        self.other = Swimlane.objects.create(board=self.board, name="Other", position=1)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def finish(self, lane):
        """Two days of work, then two days in Ready to pull (wait), then done."""
        card = self._card("Split")
        Card.objects.filter(pk=card.pk).update(swimlane=lane)
        card.refresh_from_db()
        self._move(card, None, self.backlog, self.now - 8 * DAY)
        self._move(card, self.backlog, self.build, self.now - 6 * DAY, to_gates=0)
        self._gate(card, 0, 2, self.now - 4 * DAY)
        self._move(card, self.build, self.done, self.now - 2 * DAY)
        return card

    def swimlanes(self):
        resp = self.client.get(f"/api/v1/boards/{self.board.pk}/metrics/swimlanes/", {"days": 30})
        self.assertEqual(resp.status_code, 200, resp.content)
        body = resp.json()
        return body, {row["id"]: row for row in body["swimlanes"]}

    def mcp(self, tool, **kwargs):
        token = set_current_user(self.user)
        try:
            with mock.patch("django.utils.timezone.now", return_value=self.now):
                return getattr(tools, tool)(board_id=self.board.id, **kwargs)
        finally:
            reset_current_user(token)

    def test_each_lane_gets_its_split_and_a_small_lane_is_withheld(self):
        for _ in range(5):
            self.finish(self.lane)
        for _ in range(4):
            self.finish(self.other)
        body, rows = self.swimlanes()
        lane, other = rows[self.lane.id], rows[self.other.id]
        self.assertEqual((lane["split_finished"], lane["split_work_days"], lane["split_wait_days"]), (5, 10, 10))
        # "Sub-columns: not enough cards yet (4 of 5)": the count stays, the sums are withheld.
        self.assertEqual((other["split_finished"], other["split_work_days"], other["split_wait_days"]), (4, None, None))
        board = body["board"]
        self.assertEqual((board["split_finished"], board["split_work_days"], board["split_wait_days"]), (9, 18, 18))

    def test_the_split_goes_to_the_lane_the_card_left_the_column_from(self):
        """A card dragged into Done in another lane spent its sub-column time in the lane it left (#2334)."""
        def move(card, src, dst, at, lane, to_gates=None):
            mv = CardMovement.objects.create(
                card=card, board=self.board, from_column=src, to_column=dst, moved_by=self.user,
                to_gates_passed=to_gates, to_swimlane=lane,
            )
            CardMovement.objects.filter(pk=mv.pk).update(moved_at=at)

        for _ in range(5):
            card = self._card("Dragged")
            Card.objects.filter(pk=card.pk).update(swimlane=self.other)
            move(card, None, self.backlog, self.now - 8 * DAY, self.lane)
            move(card, self.backlog, self.build, self.now - 6 * DAY, self.lane, to_gates=0)
            self._gate(card, 0, 2, self.now - 4 * DAY)
            # The drag out of the gated column also changes the lane.
            move(card, self.build, self.done, self.now - 2 * DAY, self.other)
        _body, rows = self.swimlanes()
        left, arrived = rows[self.lane.id], rows[self.other.id]
        self.assertEqual((left["split_finished"], left["split_work_days"], left["split_wait_days"]), (5, 10, 10))
        self.assertEqual((arrived["split_finished"], arrived["split_work_days"], arrived["split_wait_days"]), (0, None, None))

    def test_a_board_with_no_gated_stage_has_no_split(self):
        SubColumn.objects.filter(column=self.build).delete()
        for _ in range(5):
            self.finish(self.lane)
        body, rows = self.swimlanes()
        for row in (body["board"], rows[self.lane.id], rows[self.other.id]):
            self.assertEqual(
                (row["split_finished"], row["split_work_days"], row["split_wait_days"]), (None, None, None),
            )

    def test_an_empty_lane_on_a_gated_board_reports_zero_cards(self):
        self.finish(self.other)
        _, rows = self.swimlanes()
        self.assertEqual((rows[self.lane.id]["split_finished"], rows[self.lane.id]["split_work_days"]), (0, None))

    def test_mcp_board_flow_metrics_matches_the_rest_board_split(self):
        for _ in range(6):
            self.finish(self.lane)
        body, _ = self.swimlanes()
        result = self.mcp("board_flow_metrics", window_days=30)
        self.assertEqual(
            {k: result[k] for k in ("split_work_days", "split_wait_days", "split_finished")},
            {k: body["board"][k] for k in ("split_work_days", "split_wait_days", "split_finished")},
        )
        self.assertEqual(result["split_finished"], 6)

    def test_aging_cards_names_the_sub_column(self):
        for _ in range(9):
            self.finish(self.lane)
        stuck = Card.objects.create(
            board=self.board, column=self.build, swimlane=self.lane, title="Stuck", created_by=self.user,
            gates_passed=2,
        )
        self._move(stuck, None, self.backlog, self.now - 20 * DAY)
        self._move(stuck, self.backlog, self.build, self.now - 12 * DAY, to_gates=0)
        self._gate(stuck, 0, 2, self.now - 11 * DAY)
        plain_column = self._card("Plain")
        result = self.mcp("aging_cards")
        cards = {c["id"]: c for c in result["cards"]}
        ready = SubColumn.objects.get(column=self.build, name="Ready to pull")
        self.assertEqual(cards[stuck.id]["sub_column"], {"uid": ready.uid, "name": "Ready to pull", "is_wait": True})
        self.assertNotIn(plain_column.id, cards)

    def test_aging_sub_column_is_null_outside_a_gated_stage(self):
        page = [(1.0, mock.Mock(id=0), {}, 1.0)]
        self.assertEqual(tools._aging_sub_columns(self.board, page), {})
        self.assertEqual(tools._aging_sub_columns(self.board, []), {})
        card = Card.objects.create(
            board=self.board, column=self.backlog, swimlane=self.lane, title="Backlog", created_by=self.user,
        )
        self.assertEqual(tools._aging_sub_columns(self.board, [(1.0, card, {}, 1.0)]), {})
