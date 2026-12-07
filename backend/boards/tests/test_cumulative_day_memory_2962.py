"""The cumulative-flow day drill-down holds little per card (#2962).

On the 3-year stress board (11,990 active and 143,880 archived cards) the
``?date=`` drill-down peaked at 739 MB against a 512 MB bar. It read every
card into a full ``CardFlow`` (every analysis field, five lists, the whole
placement list) and kept them all until the JSON was encoded; the card query
was not streamed; and each directory entry had a swimlane dict of its own.
Measured locally on a board of that shape (Postgres, one request in a fresh
process): 378 MB of growth before, 108-114 MB after, the same bytes.

These tests pin the reduction itself, not only the answer (which
``test_flow_range_narrowing_2425`` and ``test_cumulative_flow_bounded_2444``
compare against the full replay):

* ``load_cumulative_day`` keeps only the cards resting in a band that day,
  each as a slotted ``_DayCard`` with one placement;
* the bytes it holds per card stay under a ceiling the old load was well
  over (``DayCardMemoryTests``);
* ``card_directory`` shares one ``swimlane`` object per lane.
"""
import datetime
import gc
import tracemalloc
from unittest import mock

from django.test import override_settings

from boards.models import Card, CardMovement, Swimlane
from boards.services import flow_metrics as fm
from boards.services.analytics_admission import AnalyticsTooLarge, analytics_slot
from boards.tests.test_flow_metrics import MOVE, FlowFixture
from boards.tests.test_flow_range_narrowing_2425 import AgedBoardMixin

_UTC = datetime.timezone.utc


def _listed(payload):
    return {uid for band in payload["columns"] for uid in band["card_uids"]}


class DayCardShapeTests(AgedBoardMixin, FlowFixture):
    def test_only_the_cards_resting_that_day_are_kept_each_with_one_placement(self):
        self.aged_board()
        full = fm.load_board_flow(self.board, now=self.now)
        for days_ago in (1, 90, 125, 130, 340, 1150, 1200):
            day = self.ago(days_ago).date()
            with self.subTest(day=day):
                flow = fm.load_cumulative_day(self.board, day, now=self.now)
                payload = fm.cumulative_flow_cards(flow, day, zone=_UTC)
                self.assertEqual(payload, fm.cumulative_flow_cards(full, day, zone=_UTC))
                for card in flow.cards:
                    self.assertIsInstance(card, fm._DayCard)
                    self.assertFalse(hasattr(card, "__dict__"), "a _DayCard must stay slotted")
                    self.assertEqual(len(card.placements), 1)
                # Nothing is kept that the day does not list, and nothing listed is missing.
                self.assertEqual({card.uid for card in flow.cards}, _listed(payload))

    def test_the_directory_shares_one_swimlane_object_per_lane(self):
        self.aged_board()
        day = self.ago(125).date()
        flow = fm.load_cumulative_day(self.board, day, now=self.now)
        payload = fm.cumulative_flow_cards(flow, day, zone=_UTC)
        directory = fm.card_directory(flow, (uid for band in payload["columns"] for uid in band["card_uids"]))
        lanes = {(entry["swimlane"]["id"], entry["swimlane"]["name"]) for entry in directory}
        self.assertGreater(len(lanes), 1)
        self.assertLess(len(lanes), len(directory))
        self.assertEqual(len({id(entry["swimlane"]) for entry in directory}), len(lanes))


class DayCardMemoryTests(FlowFixture):
    # Bytes ``load_cumulative_day`` holds per card it keeps, measured with
    # tracemalloc as the growth from 500 to 2,000 cards, so the fixed cost of a
    # load (columns, compiled queries) is not spread over the cards (#2962).
    # Measured on SQLite: 1,542 with full ``CardFlow``s, 702 with ``_DayCard``s.
    # The ceiling sits between them, with headroom for the interpreter.
    MAX_BYTES_PER_CARD = 1000

    def seed(self, start, count):
        cards = Card.objects.bulk_create(
            Card(
                board=self.board, column=self.doing, swimlane=self.lane if i % 2 else self.other_lane,
                title=f"Stress card {i:05d}: generated work item for the aged board", created_by=self.user,
                assignee=self.user if i % 3 == 0 else None, position=i,
            )
            for i in range(start, start + count)
        )
        CardMovement.objects.bulk_create(
            CardMovement(
                card=card, from_column=source, from_column_uid=source.uid if source else "",
                from_column_name=source.name if source else "", to_column=target, to_column_uid=target.uid,
                to_column_name=target.name, to_swimlane_id=card.swimlane_id, moved_by=self.user, movement_type=MOVE,
            )
            for card in cards
            for source, target in ((None, self.backlog), (self.backlog, self.doing))
        )
        # auto_now and auto_now_add: only a queryset update can date them.
        CardMovement.objects.filter(card__board=self.board).update(moved_at=self.ago(200))
        Card.objects.filter(board=self.board).update(created_at=self.ago(300))

    def held(self, day, expected):
        fm.load_cumulative_day(self.board, day, now=self.now)  # warm: imports, compiled queries
        gc.collect()
        tracemalloc.start()
        try:
            flow = fm.load_cumulative_day(self.board, day, now=self.now)
            held, _ = tracemalloc.get_traced_memory()
        finally:
            tracemalloc.stop()
        self.assertEqual(len(flow.cards), expected)
        bands = fm.cumulative_flow_cards(flow, day, zone=_UTC)["columns"]
        self.assertEqual({band["column_uid"]: len(band["card_uids"]) for band in bands}[self.doing.uid], expected)
        return held

    def test_bytes_held_per_card_stay_under_the_ceiling(self):
        day = self.ago(100).date()
        self.seed(0, 500)
        small = self.held(day, 500)
        self.seed(500, 1500)
        large = self.held(day, 2000)
        per_card = (large - small) / 1500
        self.assertLess(per_card, self.MAX_BYTES_PER_CARD, f"{per_card:.0f} bytes held per card")


class DayRowsRaceTests(FlowFixture):
    """The merge of the card read and the deciding rows, under the race its comments name (#2962).

    The rows read runs after the card read, so a card added between the two
    has rows but no card in this day's answer.
    """

    def two_cards(self):
        # Moved on after the day, so a card placed without its rows lands in Done, not Doing.
        self.path(self.backlog, 30, self.doing, 20, self.done, 5)
        self.path(self.backlog, 25, self.doing, 15, self.done, 4)
        return (self.now - datetime.timedelta(days=10)).date()

    def test_rows_of_a_card_not_in_the_card_read_are_skipped(self):
        day = self.two_cards()
        expected = fm.cumulative_flow_cards(fm.load_cumulative_day(self.board, day, now=self.now), day, zone=_UTC)
        real = fm._deciding_rows

        def with_strays(*args, **kwargs):
            rows = list(real(*args, **kwargs))
            strays = [(rows[0][0] - 0.5, rows[0][1]), (rows[0][0] + 0.5, rows[1][1])]  # before, and between, real cards
            yield strays[0]
            yield rows[0]
            yield strays[1]
            yield from rows[1:]

        with mock.patch.object(fm, "_deciding_rows", with_strays):
            flow = fm.load_cumulative_day(self.board, day, now=self.now)
        self.assertEqual(fm.cumulative_flow_cards(flow, day, zone=_UTC), expected)
        self.assertEqual({card.uid: card.placements[0][1] for card in flow.cards},
                         {card.uid: card.placements[0][1] for card in
                          fm.load_cumulative_day(self.board, day, now=self.now).cards})
        self.assertEqual(_listed(expected), {c.uid for c in Card.objects.filter(board=self.board)})
        self.assertEqual({band["column_uid"] for band in expected["columns"] if band["card_uids"]}, {self.doing.uid})

    def test_rows_left_after_the_last_card_are_drained_and_counted(self):
        # The card read is narrowed to one lane; the rows read is widened to the board, so the late
        # card's rows come after every card the read returned, as a card added between the two does.
        other = Swimlane.objects.create(board=self.board, name="Late lane", position=9)
        self.path(self.backlog, 30, self.doing, 20, self.done, 5)
        self.path(self.backlog, 25, self.doing, 15, self.done, 4)
        self.path(self.backlog, 16, self.doing, 15, lane=other)
        late = self.path(self.backlog, 15, self.doing, 14, lane=other)
        day = (self.now - datetime.timedelta(days=10)).date()
        real = fm._deciding_rows

        def widened(cards, **kwargs):
            return real(Card.objects.filter(board=self.board), **kwargs)

        def load():
            with mock.patch.object(fm, "_deciding_rows", widened):
                return fm.load_cumulative_day(self.board, day, now=self.now, swimlane_id=self.lane.id)

        self.assertGreater(late.id, Card.objects.exclude(pk=late.pk).order_by("-id").first().id)
        with override_settings(ANALYTICS_MAX_MOVEMENTS=2), analytics_slot(
            self.user, board_id=self.board.pk, endpoint="test",
        ) as ticket:
            flow = load()
        self.assertEqual(len(flow.cards), 2)
        # Two rows for each of the two cards, and two for each of two late cards after them.
        self.assertEqual(ticket.streamed, 8)
        # (The row after the last card is read by the merge itself, so two late cards are needed to leave rows for the drain.)
        # The limit is 4 times the setting: eight rows are over it, the four the cards own are not.
        with override_settings(ANALYTICS_MAX_MOVEMENTS=1), self.assertRaises(AnalyticsTooLarge):
            load()
