"""Planned children in dwell, age and Needs attention (#2755).

The rule (docs/features/flow-metrics.md § Planned children): a planned child (#2371)
stays in WIP, but the time it spends planned is neither dwell (Current and In
period) nor age, and so never makes it aging or past the cycle-time p85. A released
child is measured from ``planned_released_at``, the instant its stall clock starts
(#2554). Each test pairs the planned card with an identical twin that is not one,
so it fails on the leak it names and on nothing else.
"""
from boards.models import Card, CardBlock, CardParentLink
from boards.services import flow_metrics as fm
from boards.tests.test_flow_metrics import FlowFixture


class PlannedChildDwellTests(FlowFixture):
    def plan(self, card, *, released_days_ago=None):
        parent = self.card(self.review, created=1, title="Parent")
        return CardParentLink.objects.create(
            parent=parent, child=card, needed_at_column=self.doing,
            planned_released_at=self.ago(released_days_ago) if released_days_ago is not None else None,
        )

    def current(self, **filters):
        return self.by_card(fm.current_dwell(self.flow(**filters)))

    def test_a_planned_child_has_no_current_dwell_but_stays_in_wip(self):
        planned = self.path(self.backlog, 40)
        twin = self.path(self.backlog, 40)
        self.plan(planned)
        samples = self.current()
        self.assertNotIn(planned.uid, samples)
        self.assertEqual(samples[twin.uid]["value_days"], 40)
        backlog = next(c for c in fm.current_dwell(self.flow())["columns"] if c["column_uid"] == self.backlog.uid)
        self.assertEqual((backlog["sample_size"], backlog["percentiles"]["p50"]), (1, None))
        wip = {c["column_uid"]: c["count"] for c in fm.wip(self.flow())["columns"]}
        # Both cards, plus nothing else in Backlog: WIP keeps the planned child (#2371).
        self.assertEqual(wip[self.backlog.uid], 2)

    def test_the_heatmap_cells_leave_out_a_planned_child(self):
        planned = self.path(self.backlog, 40)
        self.path(self.backlog, 2)
        self.plan(planned)
        current = fm.current_dwell_by_swimlane(self.flow())
        self.assertEqual(current[self.lane.id][self.backlog.uid], [2])
        self.assertNotIn(self.lane.id, fm.current_dwell_by_swimlane(self.flow(swimlane_id=self.other_lane.id)))

    def test_a_planned_child_has_no_in_period_dwell(self):
        planned = self.path(self.backlog, 40, self.doing, 10)
        twin = self.path(self.backlog, 40, self.doing, 10)
        self.plan(planned)
        samples = self.by_card(fm.completed_dwell(self.flow(), self.last(30)))
        self.assertNotIn(planned.uid, samples)
        self.assertEqual(samples[twin.uid]["value_days"], 30)
        cells = fm.completed_dwell_by_swimlane(self.flow(), self.last(30))
        self.assertEqual(cells[self.lane.id][self.backlog.uid], [30])

    def test_a_released_child_is_measured_from_its_release(self):
        open_child = self.path(self.backlog, 40)
        self.plan(open_child, released_days_ago=3)
        closed_child = self.path(self.backlog, 40, self.doing, 10)
        self.plan(closed_child, released_days_ago=25)
        current = self.current()
        self.assertEqual(current[open_child.uid]["value_days"], 3)
        self.assertEqual(current[open_child.uid]["start"], fm._iso(self.ago(3)))
        completed = self.by_card(fm.completed_dwell(self.flow(), self.last(30)))
        self.assertEqual(completed[closed_child.uid]["value_days"], 15)

    def test_a_visit_that_ended_before_the_release_is_not_dwell(self):
        card = self.path(self.backlog, 40, self.doing, 20)
        self.plan(card, released_days_ago=10)
        completed = self.by_card(fm.completed_dwell(self.flow(), self.last(30)))
        self.assertNotIn(card.uid, completed)
        self.assertEqual(self.current()[card.uid]["value_days"], 10)

    def test_a_release_before_the_visit_changes_nothing(self):
        card = self.path(self.backlog, 40, self.doing, 5)
        self.plan(card, released_days_ago=30)
        self.assertEqual(self.current()[card.uid]["value_days"], 5)

    def test_a_planned_child_has_no_age_but_keeps_its_wip_count(self):
        planned = self.path(self.backlog, 40, self.doing, 30)
        twin = self.path(self.backlog, 40, self.doing, 30)
        self.plan(planned)
        payload = fm.age(self.flow(), self.last(30))
        uids = [s["card_uid"] for s in payload["samples"]]
        self.assertEqual(uids, [twin.uid])
        doing = next(c for c in payload["columns"] if c["column_uid"] == self.doing.uid)
        self.assertEqual(doing["wip_count"], 2)

    def test_a_released_child_is_aged_from_its_release(self):
        card = self.path(self.backlog, 40, self.doing, 30)
        self.plan(card, released_days_ago=4)
        sample = self.by_card(fm.age(self.flow(), self.last(30)))[card.uid]
        self.assertEqual((sample["value_days"], sample["start"]), (4, fm._iso(self.ago(4))))
        self.assertEqual(sample["dwell_by_column"], [{"column_uid": self.doing.uid, "value_days": 4}])

    def test_a_planned_child_is_never_past_p85_but_can_be_blocked(self):
        for _ in range(7):
            self.path(self.backlog, 20, self.doing, 12, self.done, 10)
        planned = self.path(self.backlog, 40, self.doing, 3)
        twin = self.path(self.backlog, 40, self.doing, 3)
        self.plan(planned)
        items = {i["card_uid"]: i for i in fm.needs_attention(self.flow(), self.last(30), stalled_days=7)["items"]}
        self.assertNotIn(planned.uid, items)
        self.assertEqual(items[twin.uid]["reasons"], ["past_p85"])
        # A block is a fact about the card, not a clock: it is still listed (#2554).
        Card.objects.filter(pk=planned.pk).update(blocked_at=self.ago(1))
        items = {i["card_uid"]: i for i in fm.needs_attention(self.flow(), self.last(30), stalled_days=7)["items"]}
        self.assertEqual((items[planned.uid]["reasons"], items[planned.uid]["age_days"]), (["blocked"], None))

    def test_blocked_share_leaves_out_planned_time(self):
        """Blocked share covers the same in-progress time as age: planned time is neither."""
        def block(card, start, end):
            CardBlock.objects.create(
                card=card, board=self.board, column=self.backlog, column_name=self.backlog.name,
                column_uid=self.backlog.uid, reason="Vendor", blocked_at=self.ago(start), unblocked_at=self.ago(end),
            )

        day = fm.SECONDS_PER_DAY
        twin = self.path(self.backlog, 20, self.doing, 18)
        block(twin, 15, 10)
        blocked, elapsed = fm._lane_blocked_and_elapsed(self.flow(), self.last(30))
        self.assertEqual((blocked[self.lane.id], elapsed[self.lane.id]), (5 * day, 18 * day))

        planned = self.path(self.backlog, 20, self.doing, 18)
        block(planned, 15, 10)
        self.plan(planned)
        blocked, elapsed = fm._lane_blocked_and_elapsed(self.flow(), self.last(30))
        # Only the twin counts: the planned child contributes neither time nor block.
        self.assertEqual((blocked[self.lane.id], elapsed[self.lane.id]), (5 * day, 18 * day))

        # Released 12 days ago: counted from the release, so only its last 2 blocked days (12..10) count.
        CardParentLink.objects.filter(child=planned).update(planned_released_at=self.ago(12))
        blocked, elapsed = fm._lane_blocked_and_elapsed(self.flow(), self.last(30))
        self.assertEqual((blocked[self.lane.id], elapsed[self.lane.id]), (7 * day, 30 * day))

    def test_wait_spans_are_clipped_with_the_visit(self):
        """A clipped visit keeps no wait from before the release (the #2360 split reads it)."""
        card = self.path(self.backlog, 40)
        self.plan(card, released_days_ago=3)
        flow = self.flow()
        flow_card = next(c for c in flow.cards if c.uid == card.uid)
        visit = flow_card.visits[-1]
        visit.wait_spans = [(self.ago(40), self.ago(20)), (self.ago(10), self.now)]
        clipped = fm._outside_planned(flow_card, visit)
        self.assertEqual(clipped.start, self.ago(3))
        self.assertEqual(clipped.wait_spans, [(self.ago(3), self.now)])
        self.assertEqual(clipped.wait_days(), 3)
        # The original visit is untouched: other metrics (cycle time, CFD) read it whole.
        self.assertEqual(visit.start, self.ago(40))
