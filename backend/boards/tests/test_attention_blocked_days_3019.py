"""Blocked days beside age on WIP age and Needs attention (#3019).

``needs_attention`` items carry ``blocked_days``, the WIP age sample's figure
for the same card (``_blocked_seconds_in_progress``): never subtracted from
``age_days``, null exactly when ``age_days`` is. The block read is shared, so
the overview's two sections read the ``CardBlock`` rows once.
"""

from unittest import mock

from django.db import connection
from django.test.utils import CaptureQueriesContext

from boards.models import Card, CardBlock
from boards.services import flow_metrics as fm
from boards.tests.test_flow_metrics import ARCHIVED, UNARCHIVED, FlowFixture

BLOCK_TABLE = CardBlock._meta.db_table


class AttentionBlockedDaysTests(FlowFixture):
    def block(self, card, start, end=None):
        return CardBlock.objects.create(
            card=card, board=self.board, column=self.doing, column_name="Doing", column_uid=self.doing.uid,
            reason="Customer", blocked_at=self.ago(start), unblocked_at=self.ago(end) if end is not None else None,
        )

    def attention(self, flow=None, stalled_days=7):
        payload = fm.needs_attention(flow or self.flow(), self.last(30), stalled_days=stalled_days)
        return {item["card_uid"]: item for item in payload["items"]}

    def ages(self, flow=None):
        return {s["card_uid"]: s for s in fm.age(flow or self.flow(), self.last(30))["samples"]}

    def test_an_unblocked_card_in_progress_has_zero_blocked_days(self):
        card = self.path(self.backlog, 40, self.doing, 30)
        item = self.attention()[card.uid]
        self.assertEqual((item["age_days"], item["blocked_days"]), (30, 0))

    def test_one_closed_block_is_reported_and_never_subtracted(self):
        card = self.path(self.backlog, 40, self.doing, 30)
        self.block(card, 20, 12)
        item = self.attention()[card.uid]
        self.assertEqual((item["age_days"], item["blocked_days"]), (30, 8))

    def test_blocked_unblocked_and_reblocked_sums_every_block_and_an_open_one_runs_to_now(self):
        card = self.path(self.backlog, 40, self.doing, 30)
        self.block(card, 25, 20)
        self.block(card, 15, 12)
        self.block(card, 4)
        Card.objects.filter(pk=card.pk).update(blocked_at=self.ago(4))
        item = self.attention()[card.uid]
        self.assertEqual(item["reasons"], ["blocked", "stalled"])
        self.assertEqual((item["age_days"], item["blocked_days"]), (30, 12))

    def test_a_block_before_the_age_clock_is_clipped_to_it(self):
        card = self.path(self.backlog, 40, self.doing, 30)
        self.block(card, 35, 28)
        self.assertEqual(self.attention()[card.uid]["blocked_days"], 2)

    def test_a_card_with_no_age_has_null_blocked_days_even_when_blocked(self):
        """Blocked days sits beside age: a backlog card has no age, so it has none."""
        card = self.path(self.backlog, 20)
        self.block(card, 10)
        Card.objects.filter(pk=card.pk).update(blocked_at=self.ago(10))
        item = self.attention()[card.uid]
        self.assertEqual((item["age_days"], item["blocked_days"]), (None, None))

    def test_matches_the_wip_age_sample_across_an_archive_and_restore(self):
        """A block spanning an archive and restore follows the WIP age rule, on both surfaces."""
        card = self.path(self.backlog, 40, self.doing, 30)
        self.row(card, self.doing, self.doing, 20, ARCHIVED)
        self.row(card, self.doing, self.doing, 10, UNARCHIVED)
        self.block(card, 25, 5)
        flow = self.flow()
        expected = self.ages(flow)[card.uid]["blocked_days"]
        self.assertGreater(expected, 0)
        self.assertEqual(self.attention(flow)[card.uid]["blocked_days"], expected)

    def test_every_listed_card_in_progress_matches_its_wip_age_sample(self):
        cards = [self.path(self.backlog, 40, self.doing, days) for days in (30, 20, 10)]
        self.block(cards[0], 25, 15)
        self.block(cards[1], 5)
        flow = self.flow()
        items, samples = self.attention(flow), self.ages(flow)
        self.assertEqual(
            {card.uid: items[card.uid]["blocked_days"] for card in cards},
            {card.uid: samples[card.uid]["blocked_days"] for card in cards},
        )
        self.assertEqual([items[card.uid]["blocked_days"] for card in cards], [10, 5, 0])

    def test_a_filtered_flow_reports_only_its_own_cards(self):
        """A swimlane filter narrows the cards, so no blocked time of a card outside it is read or listed."""
        here = self.path(self.backlog, 40, self.doing, 30)
        there = self.path(self.backlog, 40, self.doing, 30, lane=self.other_lane)
        self.block(here, 10, 5)
        self.block(there, 20, 5)
        flow = self.flow(swimlane_id=self.lane.id)
        items = self.attention(flow)
        self.assertEqual(set(items), {here.uid})
        self.assertEqual(items[here.uid]["blocked_days"], 5)
        self.assertNotIn(there.id, flow.memo["age_block_intervals"][0])

    def test_the_two_sections_read_the_block_rows_once(self):
        """The overview asks age and attention on one flow: the second reads no ``CardBlock`` rows."""
        card = self.path(self.backlog, 40, self.doing, 30)
        self.block(card, 10, 5)
        flow = self.flow()
        with CaptureQueriesContext(connection) as first:
            fm.age(flow, self.last(30))
        with CaptureQueriesContext(connection) as second:
            fm.needs_attention(flow, self.last(30), stalled_days=7)

        def block_reads(ctx):
            return sum(1 for q in ctx.captured_queries if BLOCK_TABLE in q["sql"])

        self.assertEqual(block_reads(first), 1)
        self.assertEqual(block_reads(second), 0)

    def test_a_later_call_reads_only_the_cards_no_earlier_call_asked_for(self):
        first, second = (self.path(self.backlog, 40, self.doing, days) for days in (30, 20))
        self.block(first, 10, 5)
        self.block(second, 3)
        flow = self.flow()
        in_progress = {c.id: c for c in flow.cards}
        self.assertEqual(fm._blocked_seconds_in_progress(flow, [in_progress[first.id]]), {first.id: 5 * 86400})
        # Only the memo can still answer for `first` once its rows are gone.
        CardBlock.objects.filter(card=first).delete()
        with mock.patch.object(
            fm, "_read_block_intervals_in_progress", wraps=fm._read_block_intervals_in_progress
        ) as read, CaptureQueriesContext(connection) as ctx:
            both = fm._blocked_seconds_in_progress(flow, [in_progress[first.id], in_progress[second.id]])
        # The reader is handed only the card no earlier call asked about.
        read.assert_called_once()
        self.assertEqual({c.id for c in read.call_args.args[1]}, {second.id})
        self.assertEqual(both, {first.id: 5 * 86400, second.id: 3 * 86400})
        self.assertEqual(sum(1 for q in ctx.captured_queries if BLOCK_TABLE in q["sql"]), 1)
