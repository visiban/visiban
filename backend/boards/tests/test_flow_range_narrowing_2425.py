"""Range metrics load only the cards that can change the range (#2425, #2426, #2427).

Every ``metrics/*`` endpoint used to replay the board's whole lifetime history,
so its cost grew with the board's age. Now each loads only the cards
``flow_metrics.can_affect_range`` keeps. These tests pin the claim that makes
that safe: on a board with years of archived history outside the window, every
response is byte-for-byte what the unnarrowed load returns, for every range,
filter and grouping, and the old history is really left out.
"""
import datetime
from unittest import mock

import pytest

from boards.models import (
    Board, BoardMembership, CardBlock, CardMovement, Card, CardParentLink, Column, Label, SubColumn, Swimlane,
)
from boards.services import flow_metrics as fm
from boards.tests import test_flow_metrics
from boards.tests.test_flow_metrics import ARCHIVED, UNARCHIVED, EndpointFixture, FlowFixture

UTC = datetime.timezone.utc


def _full_range_load(board, flow_range, *, now, swimlane_id=None, label_id=None, parent_id=None, columns=None):
    """The pre-#2425 load: every card the filter selects, with its whole history."""
    return fm.load_board_flow(
        board, swimlane_id=swimlane_id, label_id=label_id, parent_id=parent_id, now=now, columns=columns,
    )


class AgedBoardMixin:
    """``NarrowedLoadTests.mixed_board`` plus years of archived generations and the odd histories."""

    def aged_board(self):
        cards = test_flow_metrics.NarrowedLoadTests.mixed_board(self)
        self.label = Label.objects.create(board=self.board, name="Bug", color="#ff0000")
        legacy = Column.objects.create(board=self.board, name="Legacy", position=6)
        # Three years of finished, archived work: done, then archived a little later.
        for quarter in range(1, 13):
            base = 90 * quarter + 30
            for lane in (self.lane, self.other_lane):
                old = self.path(self.backlog, base + 40, self.doing, base + 20, self.done, base, archived=base - 5, lane=lane)
                old.labels.add(self.label)
                self.path(self.backlog, base + 30, self.doing, base + 10, archived=base - 2, lane=lane)
                # Through a column that was later deleted, then done.
                self.path(self.backlog, base + 20, legacy, base + 10, self.done, base + 5, archived=base, lane=lane)
        # Done 6h before a 90-day window opens (after the midnight its first day
        # buckets from), then archived: only range_boundary's midnight clause
        # keeps it, and its done count lands in the first bucket.
        self.path(self.backlog, 95, self.doing, 92, self.done, 90.25, archived=90.2)
        cards["wip"].labels.add(self.label)
        cards["recent"].labels.add(self.label)
        # One parent (#2754) on a board the viewer can open, over the labeled cards and the
        # imported one, so a parent_id filter narrows to a slice no other filter selects.
        initiatives = Board.objects.create(name="Initiatives", owner=self.user)
        BoardMembership.objects.create(board=initiatives, user=self.user, role="viewer")
        self.initiative = Card.objects.create(
            board=initiatives, title="Billing v2", created_by=self.user, position=0,
            column=Column.objects.create(board=initiatives, name="Todo", position=0),
            swimlane=Swimlane.objects.create(board=initiatives, name="Main", position=0),
        )
        # Imported long ago with no creation row, archived without an event.
        imported = self.card(self.done, created=500, archived=400)
        self.row(imported, self.doing, self.done, 450)
        cards["imported_old"] = imported
        for child in [*self.board.cards.filter(labels=self.label), imported]:
            CardParentLink.objects.create(parent=self.initiative, child=child)
        # Created recently by an import but archived "before" it (bad data).
        odd = self.card(self.backlog, created=3, archived=300)
        cards["created_recent_archived_old"] = odd
        # Archived long ago but with a movement dated inside the window: only
        # the movement clause keeps it.
        moved = self.card(self.done, created=300, archived=200)
        self.row(moved, self.doing, self.done, 250)
        self.row(moved, self.done, self.done, 10)
        cards["moved_in_range_archived_old"] = moved
        # Finished and archived long ago, never moved at all (no rows).
        cards["no_movements_old"] = self.card(self.done, created=500, archived=400)
        # Restored then archived again, all long ago.
        restored = self.path(self.backlog, 400, self.doing, 380, self.done, 370, archived=360)
        self.row(restored, self.done, self.done, 350, UNARCHIVED)
        self.row(restored, self.done, self.done, 340, ARCHIVED)
        Card.objects.filter(pk=restored.pk).update(archived_at=self.ago(340))
        # A done entry dated after now: excluded in every range.
        future = self.path(self.backlog, 300, self.doing, 290)
        CardMovement.objects.create(
            card=future, from_column=self.doing, from_column_uid=self.doing.uid, from_column_name="Doing",
            to_column=self.done, to_column_uid=self.done.uid, to_column_name="Done", moved_by=self.user,
            to_swimlane=future.swimlane,
        )
        CardMovement.objects.filter(card=future, to_column=self.done).update(moved_at=self.now + datetime.timedelta(days=2))
        cards["future"] = future
        # The same, on a card archived long ago: only the movement clause keeps
        # it, and it counts in excluded_incomplete_history in every range.
        future_old = self.path(self.backlog, 300, self.doing, 290, archived=280)
        CardMovement.objects.create(
            card=future_old, from_column=self.doing, from_column_uid=self.doing.uid, from_column_name="Doing",
            to_column=self.done, to_column_uid=self.done.uid, to_column_name="Done", moved_by=self.user,
            to_swimlane=future_old.swimlane,
        )
        CardMovement.objects.filter(card=future_old, to_column=self.done).update(
            moved_at=self.now + datetime.timedelta(days=2),
        )
        cards["future_archived_old"] = future_old
        # Blocks inside and outside the window.
        CardBlock.objects.create(card=cards["wip"], board=self.board, reason="api", blocked_at=self.ago(5))
        CardBlock.objects.create(
            card=cards["recent"], board=self.board, reason="old", blocked_at=self.ago(30), unblocked_at=self.ago(25),
        )
        # A column deleted after the history was written.
        legacy.delete()
        return cards

    def aged_board_with_ties(self):
        """``aged_board`` plus the placement edges ``_deciding_rows`` must get right (#2444)."""
        cards = self.aged_board()
        # A transition and an archive at one moved_at, in both id orders.
        move_then_archive = self.path(self.backlog, 210, self.doing, 180, archived=170)
        self.row(move_then_archive, self.doing, self.review, 170)
        CardMovement.objects.filter(card=move_then_archive, movement_type=ARCHIVED).update(moved_at=self.ago(170))
        archive_then_move = self.path(self.backlog, 210, self.doing, 180, archived=160)
        self.row(archive_then_move, self.doing, self.done, 160)
        # An admin archived_at tied with an unarchived row: the synthetic archive sorts after it.
        admin_tie = self.path(self.backlog, 220, self.review, 200)
        self.row(admin_tie, self.review, self.review, 190, ARCHIVED)
        self.row(admin_tie, self.review, self.review, 180, UNARCHIVED)
        Card.objects.filter(pk=admin_tie.pk).update(archived_at=self.ago(180))
        # The opposite: an archived event after an admin archived_at suppresses it.
        admin_then_event = self.path(self.backlog, 220, self.review, 200)
        self.row(admin_then_event, self.review, self.review, 185, UNARCHIVED)
        self.row(admin_then_event, self.review, self.review, 165, ARCHIVED)
        Card.objects.filter(pk=admin_then_event.pk).update(archived_at=self.ago(175))
        # A done column whose is_done flips after its cards were archived there.
        ship = Column.objects.create(board=self.board, name="Ship", position=7, is_done=True)
        self.path(self.backlog, 200, ship, 150, archived=140)
        self.path(self.backlog, 200, ship, 150, archived=140, lane=self.other_lane).labels.add(self.label)
        Column.objects.filter(pk=ship.pk).update(is_done=False)
        # A column deleted and recreated under the same name, plus a name-only row.
        again = Column.objects.create(board=self.board, name="Again", position=8, is_done=True)
        self.path(self.backlog, 260, again, 240, archived=230)
        again.delete()
        again = Column.objects.create(board=self.board, name="Again", position=8, is_done=True)
        name_only = self.card(again, created=250, archived=230)
        mv = self.row(name_only, None, again, 240)
        CardMovement.objects.filter(pk=mv.pk).update(to_column=None, to_column_uid="", to_column_name="Again")
        cards["name_only"] = name_only
        return cards


class RangeNarrowingEquivalenceTests(AgedBoardMixin, EndpointFixture):
    """Every range endpoint answers exactly as the whole-history load does."""

    METRIC_PARAMS = {
        "cycle-time": [{}, {"group_by": "swimlane"}, {"group_by": "label"}],
        "throughput": [{}, {"period": "day"}, {"group_by": "label"}],
        "cumulative-flow": [{}],
        "wip-age": [{}, {"group_by": "swimlane"}],
        "dwell": [{}, {"group_by": "swimlane"}, {"group_by": "label"}],
        "attention": [{}],
        "swimlanes": [{}],
    }
    RANGES = [{"days": "1"}, {"days": "7"}, {"days": "30"}, {"days": "90"}, {"days": "365"}]

    def setUp(self):
        super().setUp()
        # Pin the clock to midday. EndpointFixture uses the wall clock, but
        # aged_board places a card "done 6h before the 90-day window opens,
        # after the midnight its first day buckets from" -- which holds only
        # when now is past 06:00 UTC. A run between 00:00 and 06:00 put that
        # card before the midnight and counted it as settled (52, not 51).
        # get() patches timezone.now to this value for the endpoints.
        self.now = datetime.datetime(2026, 11, 18, 12, 0, tzinfo=datetime.timezone.utc)

    def get(self, metric, params):
        with mock.patch("django.utils.timezone.now", return_value=self.now):
            resp = self.client.get(self.url(metric), params)
        self.assertEqual(resp.status_code, 200, resp.content)
        return resp.json()

    def assert_same(self, metric, params):
        narrowed = self.get(metric, params)
        with (
            mock.patch.object(fm, "load_range_flow", _full_range_load),
            mock.patch.object(fm, "load_cumulative_flow", _full_range_load),
        ):
            full = self.get(metric, params)
        self.assertEqual(narrowed, full)

    # #3307: three aged years replayed per range x filter x endpoint (~60 s on Postgres CI),
    # past the ~10 s `slow` threshold, so the per-push matrix skips it.
    @pytest.mark.slow
    def test_every_endpoint_range_and_filter_matches_the_full_replay(self):
        self.aged_board()
        today = self.now.date()
        ranges = [
            *self.RANGES,
            {"from_date": (today - datetime.timedelta(days=60)).isoformat()},
            {
                "from_date": (today - datetime.timedelta(days=400)).isoformat(),
                "to_date": (today - datetime.timedelta(days=200)).isoformat(),
            },
        ]
        filters = [
            {}, {"swimlane_id": str(self.other_lane.pk)}, {"label_id": str(self.label.pk)},
            {"parent_id": str(self.initiative.pk)},
        ]
        for metric, variants in self.METRIC_PARAMS.items():
            for variant in variants:
                for window in ranges:
                    for flt in filters:
                        if metric == "swimlanes" and "swimlane_id" in flt:
                            continue
                        params = {**variant, **window, **flt}
                        with self.subTest(metric=metric, params=params):
                            self.assert_same(metric, params)

    def test_cumulative_flow_day_drill_down_matches_the_full_replay(self):
        """Every day across the deleted column, the ties and the first history day, under each filter (#2444)."""
        self.aged_board_with_ties()

        def full_day(board, day, *, now, swimlane_id=None, label_id=None, parent_id=None, columns=None):
            return fm.load_board_flow(
                board, swimlane_id=swimlane_id, label_id=label_id, parent_id=parent_id, now=now, columns=columns,
            )

        # Legacy (deleted) is visited 130 -> 125 days ago; the ties sit 160-190
        # days ago; the oldest history row is 1,150 days ago.
        spans = [range(122, 134), range(158, 193), range(1148, 1153), (1, 2, 90, 91, 230, 240, 241, 350)]
        days = sorted({self.now.date() - datetime.timedelta(days=d) for span in spans for d in span})
        filters = [
            {}, {"swimlane_id": str(self.other_lane.pk)}, {"label_id": str(self.label.pk)},
            {"parent_id": str(self.initiative.pk)},
        ]
        nonempty = 0
        for day in days:
            for flt in filters:
                params = {"date": day.isoformat(), **flt}
                with self.subTest(params=params):
                    narrowed = self.get("cumulative-flow", params)
                    with mock.patch.object(fm, "load_cumulative_day", full_day):
                        full = self.get("cumulative-flow", params)
                    self.assertEqual(narrowed, full)
                    nonempty += bool(narrowed["cards"])
        self.assertGreater(nonempty, len(days))

    def test_cumulative_flow_ranges_match_the_full_replay_with_ties(self):
        self.aged_board_with_ties()
        today = self.now.date()
        windows = [
            {"days": "90"}, {"days": "365"},
            {"from_date": (today - datetime.timedelta(days=200)).isoformat(),
             "to_date": (today - datetime.timedelta(days=120)).isoformat()},
            {"from_date": (today - datetime.timedelta(days=1151)).isoformat(),
             "to_date": (today - datetime.timedelta(days=1000)).isoformat()},
        ]
        for window in windows:
            for flt in (
                {}, {"swimlane_id": str(self.other_lane.pk)}, {"label_id": str(self.label.pk)},
                {"parent_id": str(self.initiative.pk)},
            ):
                with self.subTest(params={**window, **flt}):
                    self.assert_same("cumulative-flow", {**window, **flt})

    def test_every_endpoint_loads_through_the_narrowed_loader(self):
        """A view reverting to ``load_board_flow`` would still match the full replay, so pin the call itself."""
        self.aged_board()
        full_count = len(fm.load_board_flow(self.board, now=self.now).cards)
        for metric in self.METRIC_PARAMS:
            loader = "load_cumulative_flow" if metric == "cumulative-flow" else "load_range_flow"
            loaded = []

            def spy(*args, _real=getattr(fm, loader), **kwargs):
                flow = _real(*args, **kwargs)
                loaded.append(len(flow.cards))
                return flow

            with self.subTest(metric=metric):
                with mock.patch.object(fm, loader, side_effect=spy) as patched:
                    self.get(metric, {"days": "90"})
                self.assertEqual(patched.call_count, 1)
                self.assertEqual(len(loaded), 1)
                self.assertLess(loaded[0], full_count / 3)

    def test_old_archived_history_is_not_loaded(self):
        cards = self.aged_board()
        flow_range = fm.rolling_range(90, now=self.now, zone=UTC)
        narrowed = fm.load_range_flow(self.board, flow_range, now=self.now)
        full = fm.load_board_flow(self.board, now=self.now)
        loaded = {card.uid for card in narrowed.cards}
        self.assertLess(len(narrowed.cards), len(full.cards) / 3)
        for kept in ("recent", "wip", "untouched", "archived_recent", "archived_no_event", "future", "future_archived_old",
                     "created_recent_archived_old", "moved_in_range_archived_old", "old"):
            self.assertIn(cards[kept].uid, loaded, kept)
        for skipped in ("archived_old", "imported_old", "no_movements_old"):
            self.assertNotIn(cards[skipped].uid, loaded, skipped)

    def test_cumulative_flow_counts_skipped_finished_work_in_its_band(self):
        self.aged_board()
        flow_range = fm.rolling_range(90, now=self.now, zone=UTC)
        flow = fm.load_cumulative_flow(self.board, flow_range, now=self.now)
        # 48 archived done cards from the generations, the imported one, the
        # restored one and the one with no movement rows; the generations
        # archived outside done leave the diagram. The midnight-clause card and
        # the moved one are loaded, not settled.
        self.assertEqual(flow.settled_placements, {self.done.uid: 51})
        full = fm.cumulative_flow(fm.load_board_flow(self.board, now=self.now), flow_range)
        self.assertEqual(fm.cumulative_flow(flow, flow_range), full)


class RangeNarrowingServiceTests(AgedBoardMixin, FlowFixture):
    """The service functions the endpoints call, on a fixed clock, including the edges a request cannot reach."""

    def test_every_metric_matches_the_full_replay(self):
        self.aged_board()
        full = fm.load_board_flow(self.board, now=self.now)
        lanes = list(self.board.swimlanes.order_by("position", "id"))
        for days in (1, 7, 30, 90, 120, 365):
            flow_range = fm.rolling_range(days, now=self.now, zone=UTC)
            narrowed = fm.load_range_flow(self.board, flow_range, now=self.now)
            with self.subTest(days=days):
                self.assertEqual(fm.lead_time(narrowed, flow_range), fm.lead_time(full, flow_range))
                self.assertEqual(fm.cycle_time(narrowed, flow_range), fm.cycle_time(full, flow_range))
                for period in ("day", "week"):
                    self.assertEqual(fm.throughput(narrowed, flow_range, period), fm.throughput(full, flow_range, period))
                self.assertEqual(fm.completed_dwell(narrowed, flow_range), fm.completed_dwell(full, flow_range))
                self.assertEqual(fm.current_dwell(narrowed), fm.current_dwell(full))
                self.assertEqual(fm.age(narrowed, flow_range), fm.age(full, flow_range))
                self.assertEqual(fm.wip(narrowed), fm.wip(full))
                self.assertEqual(
                    fm.needs_attention(narrowed, flow_range, stalled_days=7),
                    fm.needs_attention(full, flow_range, stalled_days=7),
                )
                self.assertEqual(
                    fm.swimlane_comparison(narrowed, flow_range, lanes),
                    fm.swimlane_comparison(full, flow_range, lanes),
                )
                # /analytics/ serves blocked_time and MCP's board_flow_metrics blocked_summary, both off a range load (#2445).
                self.assertEqual(fm.blocked_time(narrowed, flow_range), fm.blocked_time(full, flow_range))
                self.assertEqual(fm.blocked_summary(narrowed, flow_range), fm.blocked_summary(full, flow_range))

    def test_a_range_with_no_live_or_recent_card_keeps_the_gate_index(self):
        """Only old archived cards: the narrowed load selects none, and dwell still reports the gated stage."""
        build = Column.objects.create(board=self.board, name="Build", position=5)
        for i, name in enumerate(("Work", "Wait")):
            SubColumn.objects.create(column=build, position=i, name=name)
        self.path(self.backlog, 300, build, 200, self.done, 150, archived=140)
        flow_range = fm.rolling_range(30, now=self.now, zone=UTC)
        narrowed = fm.load_range_flow(self.board, flow_range, now=self.now)
        full = fm.load_board_flow(self.board, now=self.now)
        self.assertEqual(narrowed.cards, [])
        self.assertEqual(set(narrowed.gate_last), set(full.gate_last))
        self.assertEqual(fm.completed_dwell(narrowed, flow_range), fm.completed_dwell(full, flow_range))

    def test_an_empty_board_stays_empty(self):
        flow_range = fm.rolling_range(30, now=self.now, zone=UTC)
        narrowed = fm.load_cumulative_flow(self.board, flow_range, now=self.now)
        self.assertEqual(narrowed.gate_last, {})
        self.assertEqual(
            fm.cumulative_flow(narrowed, flow_range),
            fm.cumulative_flow(fm.load_board_flow(self.board, now=self.now), flow_range),
        )

    def test_another_boards_cards_stay_out_of_both_loads(self):
        """The range load and the folded skipped cards read only this board's cards."""
        from boards.models import Board, Swimlane

        self.path(self.backlog, 300, self.doing, 200, self.done, 150, archived=140)
        other = Board.objects.create(name="Other", owner=self.user)
        other_done = Column.objects.create(board=other, name="Done", position=0, is_done=True)
        other_lane = Swimlane.objects.create(board=other, name="L", position=0)
        for days in (3, 300):
            card = Card.objects.create(
                board=other, column=other_done, swimlane=other_lane, title="x", created_by=self.user, position=0,
            )
            Card.objects.filter(pk=card.pk).update(created_at=self.ago(days), archived_at=self.ago(days - 1))
            self.row(card, None, other_done, days)
        flow_range = fm.rolling_range(30, now=self.now, zone=UTC)
        flow = fm.load_cumulative_flow(self.board, flow_range, now=self.now)
        self.assertEqual(flow.cards, [])
        self.assertEqual(flow.settled_placements, {self.done.uid: 1})


class CumulativeFlowRaceTests(AgedBoardMixin, FlowFixture):
    def test_a_movement_for_a_card_outside_the_skipped_set_is_ignored(self):
        """A card restored between the row query and the movement query streams movements but is not in ``cards``."""
        self.path(self.backlog, 300, self.doing, 200, self.done, 150, archived=140)
        stray = self.path(self.backlog, 5, self.doing, 2)
        real = fm._deciding_rows

        def with_stray(qs, **kwargs):
            rows = list(real(qs, **kwargs))
            return rows + [(stray.pk, rows[0][1])] if rows else rows

        flow_range = fm.rolling_range(30, now=self.now, zone=UTC)
        with mock.patch.object(fm, "_deciding_rows", with_stray):
            flow = fm.load_cumulative_flow(self.board, flow_range, now=self.now)
        self.assertEqual(flow.settled_placements, {self.done.uid: 1})
