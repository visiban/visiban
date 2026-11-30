"""Per-sub-column figures: planned-child time and creation in a gated stage (#2822).

1. ``_outside_planned`` clips ``Visit.sub_spans`` like ``start`` and
   ``wait_spans``, so a released planned child's planned wait is in no
   sub-column's percentiles. Counts and blocked time still read every card, as
   WIP, cumulative flow and the column's blocked time do.
2. Creating a card in a gated stage writes ``to_gates_passed=0`` on the creation
   movement on every path that writes one (REST create, Add child, the MCP
   ``create_card_at_position`` path and the seed helper), so the visit has gate
   evidence. Ungated creation still writes NULL.
"""
from unittest.mock import patch

from django.test import TestCase

from boards.management.commands._seed_history import record_creation
from boards.models import Card, CardBlock, CardMovement, CardParentLink, Column, SubColumn
from boards.services import cards as card_services
from boards.services import flow_metrics as fm
from boards.tests.test_flow_sub_columns_2752 import DAY, _GatedBoard
from boards.tests.test_planned_children_2371 import PlannedFixture

PATCH_BROADCAST = "boards.broadcast.broadcast_board_event"


class PlannedChildSubColumnTests(_GatedBoard, TestCase):
    def _plan(self, card, released_at=None):
        parent = self._card(f"Parent of {card.title}", column=self.backlog)
        CardParentLink.objects.create(
            parent=parent, child=card, needed_at_column=self.build, planned_released_at=released_at,
        )

    def test_a_released_child_in_a_gated_stage_is_measured_from_its_release(self):
        entered = self.t0 + DAY
        for i in range(5):
            # Four days in Doing, two in Review, two in Ready; released on day 3 of Doing.
            card = self._finished(f"P{i}", 4, 2, 2, entered)
            self._plan(card, released_at=entered + 3 * DAY)
        build = self._subs()[self.build.uid]
        doing, review, ready = build["sub_columns"]
        self.assertEqual([s["sample_size"] for s in build["sub_columns"]], [5, 5, 5])
        # Only the day after the release counts in Doing, as in the stage's own dwell.
        self.assertAlmostEqual(doing["percentiles"]["p50"], 1.0)
        self.assertAlmostEqual(review["percentiles"]["p50"], 2.0)
        self.assertAlmostEqual(ready["percentiles"]["p50"], 2.0)
        self.assertAlmostEqual(build["percentiles"]["p50"], 5.0)
        self.assertAlmostEqual(build["work_percentiles"]["p50"], 3.0)
        self.assertAlmostEqual(build["wait_percentiles"]["p50"], 2.0)

    def test_a_sub_column_left_before_the_release_gives_no_sample(self):
        entered = self.t0 + DAY
        for i in range(5):
            card = self._finished(f"P{i}", 4, 2, 2, entered)
            # Released one day into Review: the four planned days in Doing are not dwell.
            self._plan(card, released_at=entered + 5 * DAY)
        doing, review, ready = self._subs()[self.build.uid]["sub_columns"]
        self.assertEqual((doing["sample_size"], review["sample_size"], ready["sample_size"]), (0, 5, 5))
        self.assertAlmostEqual(review["percentiles"]["p50"], 1.0)

    def test_a_child_still_planned_adds_no_sample(self):
        card = self._finished("P", 4, 2, 2, self.t0 + DAY)
        self._plan(card)
        subs = self._subs()[self.build.uid]["sub_columns"]
        self.assertEqual([s["sample_size"] for s in subs], [0, 0, 0])

    def test_sub_spans_are_clipped_and_the_original_visit_is_untouched(self):
        card = self._finished("P", 4, 2, 2, self.t0 + DAY)
        released = self.t0 + 4 * DAY
        self._plan(card, released_at=released)
        flow = fm.load_board_flow(self.board, now=self.now)
        flow_card = next(c for c in flow.cards if c.uid == card.uid)
        visit = next(v for v in flow_card.visits if v.key == self.build.uid)
        clipped = fm._outside_planned(flow_card, visit)
        self.assertEqual(clipped.start, released)
        self.assertEqual(
            [(b, e, uid) for b, e, uid in clipped.sub_spans],
            [(released, self.t0 + 5 * DAY, self.subs[0].uid),
             (self.t0 + 5 * DAY, self.t0 + 7 * DAY, self.subs[1].uid),
             (self.t0 + 7 * DAY, self.t0 + 9 * DAY, self.subs[2].uid)],
        )
        # Counts and blocked time read the visit whole.
        self.assertEqual(visit.sub_spans[0][0], self.t0 + DAY)

    def test_counts_and_blocked_time_still_count_a_planned_child(self):
        """Counts are cards (WIP) and a block is a fact about the card, as at column level (#2755)."""
        card = self._card("P", column=self.build)
        self._move(card, None, self.build, self.t0, to_gates=0)
        self._plan(card)
        CardBlock.objects.create(
            card=card, board=self.board, column=self.build, reason="Vendor",
            blocked_at=self.now - 3 * DAY, unblocked_at=self.now - DAY,
        )
        flow = fm.load_board_flow(self.board, now=self.now)
        flow_range = self._range()
        doing = self._subs(flow, flow_range)[self.build.uid]["sub_columns"][0]
        self.assertEqual((doing["current_count"], doing["end_count"]), (1, 1))
        column = next(c for c in fm.blocked_summary(flow, flow_range)["columns"] if c["column_uid"] == self.build.uid)
        self.assertAlmostEqual(doing["blocked_days"], 2.0)
        self.assertAlmostEqual(column["days"], doing["blocked_days"])


class GatedCreationTests(_GatedBoard, TestCase):
    def setUp(self):
        super().setUp()
        Column.objects.filter(pk__in=[self.backlog.pk, self.build.pk]).update(allow_card_creation=True)

    def _post(self, column):
        body = {"title": "New", "column": column.pk, "swimlane": self.lane.pk}
        with patch(PATCH_BROADCAST), self.captureOnCommitCallbacks(execute=True):
            r = self.client.post(f"/api/v1/boards/{self.board.pk}/cards/", body, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        return Card.objects.get(pk=r.json()["id"])

    def _creation(self, card):
        return CardMovement.objects.get(card=card, from_column__isnull=True)

    def test_rest_create_in_a_gated_stage_records_the_first_sub_column(self):
        card = self._post(self.build)
        self.assertEqual(card.gates_passed, 0)
        self.assertEqual(self._creation(card).to_gates_passed, 0)

    def test_rest_create_in_an_ungated_column_is_unchanged(self):
        self.assertIsNone(self._creation(self._post(self.backlog)).to_gates_passed)

    def test_mcp_create_at_position_records_the_first_sub_column(self):
        """The MCP ``create_card`` tool's path (``create_card_at_position``) goes through ``create_card``."""
        with patch(PATCH_BROADCAST), self.captureOnCommitCallbacks(execute=True):
            created, _moved = card_services.create_card_at_position(
                actor=self.user, board=self.board, column_id=self.build.pk, swimlane_id=self.lane.pk, position=0,
                save=lambda position: Card.objects.create(
                    board=self.board, column=self.build, swimlane=self.lane, title="MCP",
                    created_by=self.user, position=position,
                ),
                render=lambda card: {"id": card.pk}, render_moved=lambda card: {"id": card.pk},
            )
        self.assertEqual(self._creation(created.card).to_gates_passed, 0)

    def test_a_visit_created_in_a_gated_stage_counts_as_recorded(self):
        """Owner decision 2026-11-29: no gate change is needed for the visit to have a sub-column record."""
        card = self._post(self.build)
        CardMovement.objects.filter(card=card).update(moved_at=self.t0)
        Card.objects.filter(pk=card.pk).update(created_at=self.t0)
        self._move(card, self.build, self.done, self.t0 + 3 * DAY)
        doing, review, ready = self._subs()[self.build.uid]["sub_columns"]
        self.assertEqual((doing["sample_size"], review["sample_size"], ready["sample_size"]), (1, 0, 0))
        flow = fm.load_board_flow(self.board, now=self.now)
        sample = next(s for s in fm.completed_dwell(flow, self._range())["samples"] if s["card_uid"] == card.uid)
        self.assertEqual((sample["work_days"], sample["wait_days"]), (3.0, 0.0))

    def test_the_seed_helper_writes_it_as_create_card_does(self):
        gated = self._card("seeded", column=self.build)
        ungated = self._card("seeded too", column=self.backlog)
        self.assertEqual(
            record_creation(gated, column=self.build, swimlane=self.lane, actor=self.user, at=self.t0).to_gates_passed, 0,
        )
        self.assertEqual(self._creation(gated).to_gates_passed, 0)
        record_creation(ungated, column=self.backlog, swimlane=self.lane, actor=self.user, at=self.t0)
        self.assertIsNone(self._creation(ungated).to_gates_passed)


class GatedAddChildTests(PlannedFixture):
    """Add child creates the (possibly planned) child through ``create_card``."""

    def test_a_planned_child_created_in_a_gated_stage_records_the_first_sub_column(self):
        for i, name in enumerate(["Doing", "Ready"]):
            SubColumn.objects.create(column=self.todo, position=i, name=name)
        child = self.planned_child()
        self.assertTrue(CardParentLink.objects.filter(child=child, planned_released_at__isnull=True).exists())
        self.assertEqual(CardMovement.objects.get(card=child, from_column__isnull=True).to_gates_passed, 0)

    def test_a_child_created_in_an_ungated_column_is_unchanged(self):
        child = self.planned_child()
        self.assertIsNone(CardMovement.objects.get(card=child, from_column__isnull=True).to_gates_passed)
