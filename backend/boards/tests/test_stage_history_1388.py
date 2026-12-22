"""A card's stays per stage, for the card's Time per stage section (#1388).

The stays are the board metrics' own ``Visit``s read for one card, so most
tests here are about what this read adds: names, lane splits, the stays the
log has no row for, and blocked spans.
"""
from unittest import mock

from django.db import connection
from django.test import override_settings
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import Board, BoardMembership, Card, CardBlock, CardMovement, Column, Swimlane
from boards.services import flow_metrics as fm
from boards.services.stage_history import _split_by_lane, stage_history
from boards.tests.test_flow_event_time_swimlane_2334 import EventTimeFixture
from boards.tests.test_flow_metrics import ARCHIVED, UNARCHIVED


class StageHistoryFixture(EventTimeFixture):
    def read(self, card):
        card.refresh_from_db()
        return stage_history(self.board, card, now=self.now)

    def segments(self, card):
        """``[(column, lane, entered days ago, left days ago, measured)]``."""
        def days(moment):
            return None if moment is None else (self.now - moment).total_seconds() / 86400
        return [
            (s["column_name"], s["swimlane_name"], days(s["entered_at"]), days(s["left_at"]), s["measured"])
            for s in self.read(card)["segments"]
        ]

    def restored(self, card):
        return [s["restored"] for s in self.read(card)["segments"]]

    def url_for(self, card, board=None):
        return f"/api/v1/boards/{(board or self.board).pk}/cards/{card.pk}/stage-history/"

    def client_for(self, user):
        client = APIClient()
        client.force_authenticate(user)
        return client


class StayTests(StageHistoryFixture):
    def test_a_revisited_column_is_a_stay_each_time(self):
        card = self.path(self.backlog, 10, self.doing, 8, self.review, 5, self.doing, 2)
        self.assertEqual(self.segments(card), [
            ("Backlog", "Lane", 10, 8, True), ("Doing", "Lane", 8, 5, True),
            ("Review", "Lane", 5, 2, True), ("Doing", "Lane", 2, None, True),
        ])
        self.assertEqual(
            [s["column_uid"] for s in self.read(card)["segments"]],
            [self.backlog.uid, self.doing.uid, self.review.uid, self.doing.uid],
        )

    def test_a_lane_only_move_splits_the_stay_without_a_gap(self):
        card = self.history((self.doing, 9, self.lane), (self.doing, 4, self.other_lane))
        self.assertEqual(self.segments(card), [
            ("Doing", "Lane", 9, 4, True), ("Doing", "Other", 4, None, True),
        ])

    def test_a_move_that_changes_column_and_lane_splits_once(self):
        card = self.history((self.backlog, 9, self.lane), (self.doing, 4, self.other_lane))
        self.assertEqual(self.segments(card), [
            ("Backlog", "Lane", 9, 4, True), ("Doing", "Other", 4, None, True),
        ])

    def test_an_archived_card_ends_at_the_archive_not_now(self):
        card = self.path(self.backlog, 10, self.doing, 8, archived=3)
        self.assertEqual(self.segments(card)[-1], ("Doing", "Lane", 8, 3, True))

    def test_archive_and_restore_leave_a_gap(self):
        card = self.path(self.doing, 20, archived=15)
        self.row(card, self.doing, self.doing, 10, UNARCHIVED)
        self.row(card, self.doing, self.doing, 4, ARCHIVED)
        Card.objects.filter(pk=card.pk).update(archived_at=self.ago(4))
        self.assertEqual(self.segments(card), [("Doing", "Lane", 20, 15, True), ("Doing", "Lane", 10, 4, True)])
        self.assertEqual(self.restored(card), [False, True])

    def test_archived_restored_and_archived_again_without_a_movement(self):
        """``archived_at`` written directly: the open stay ends there."""
        card = self.path(self.doing, 20)
        Card.objects.filter(pk=card.pk).update(archived_at=self.ago(2))
        self.assertEqual(self.segments(card), [("Doing", "Lane", 20, 2, True)])

    def test_restored_without_a_record_lists_the_current_stay_with_no_entry_time(self):
        card = self.path(self.doing, 20, archived=15)
        Card.objects.filter(pk=card.pk).update(archived_at=None)
        self.assertEqual(self.segments(card), [("Doing", "Lane", 20, 15, True), ("Doing", "Lane", None, None, False)])

    def test_moved_without_a_record_lists_the_column_the_card_is_in(self):
        card = self.path(self.doing, 20)
        Card.objects.filter(pk=card.pk).update(column=self.review)
        self.assertEqual(self.segments(card), [("Doing", "Lane", 20, None, False), ("Review", "Lane", None, None, False)])

    def test_no_movements_is_one_current_stay_since_creation(self):
        card = self.card(self.doing, created=12)
        self.assertEqual(self.segments(card), [("Doing", "Lane", 12, None, True)])

    def test_no_movements_on_an_archived_card_ends_at_the_archive(self):
        card = self.card(self.doing, created=12, archived=5)
        self.assertEqual(self.segments(card), [("Doing", "Lane", 12, 5, True)])

    def test_time_before_the_log_starts_at_creation_in_the_first_lane(self):
        """No creation row: the first row's source column and lane, from ``created_at``."""
        card = self.card(self.doing, created=30, lane=self.other_lane)
        self.lane_row(card, self.backlog, self.doing, 10, self.lane, self.other_lane)
        self.assertEqual(self.segments(card), [
            ("Backlog", "Lane", 30, 10, True), ("Doing", "Other", 10, None, True),
        ])

    def test_a_lane_only_move_on_a_card_older_than_the_log(self):
        card = self.card(self.doing, created=30, lane=self.other_lane)
        self.lane_row(card, self.doing, self.doing, 10, self.lane, self.other_lane)
        self.assertEqual(self.segments(card), [
            ("Doing", "Lane", 30, 10, True), ("Doing", "Other", 10, None, True),
        ])

    def test_a_restore_with_no_archive_on_record_is_not_measured(self):
        card = self.card(self.doing, created=30)
        self.row(card, self.doing, self.doing, 10, UNARCHIVED)
        self.assertEqual(self.segments(card), [("Doing", "Lane", 30, 10, False), ("Doing", "Lane", 10, None, True)])
        self.assertEqual(self.restored(card), [False, True])

    def test_a_return_after_an_unrecorded_move_is_not_a_restore(self):
        """Admin move to Review (no row), then a recorded move back to Doing."""
        card = self.path(self.doing, 20)
        self.row(card, self.review, self.doing, 5)
        self.assertEqual(self.segments(card), [("Doing", "Lane", 20, 5, False), ("Doing", "Lane", 5, None, True)])
        self.assertEqual(self.restored(card), [False, False])

    def test_created_at_after_the_first_move_adds_no_stay(self):
        card = self.card(self.doing, created=5)
        self.row(card, self.backlog, self.doing, 10)
        self.assertEqual(self.segments(card), [("Doing", "Lane", 10, None, True)])

    def test_a_move_dated_in_the_future_is_ignored(self):
        card = self.path(self.doing, 5)
        self.row(card, self.doing, self.review, -3)
        self.assertEqual(self.segments(card), [("Doing", "Lane", 5, None, True)])


class NameTests(StageHistoryFixture):
    def test_a_deleted_column_keeps_its_name_and_loses_its_uid(self):
        card = self.path(self.backlog, 10, self.review, 8, self.doing, 5)
        self.review.delete()
        segment = self.read(card)["segments"][1]
        self.assertEqual((segment["column_uid"], segment["column_name"]), (None, "Review"))

    def test_a_deleted_column_known_only_by_name(self):
        card = self.path(self.review, 10, self.doing, 5)
        CardMovement.objects.filter(card=card).update(from_column_uid="", to_column_uid="")
        self.review.delete()
        self.assertEqual([s[0] for s in self.segments(card)], ["Review", "Doing"])

    def test_a_renamed_column_and_lane_read_their_current_names(self):
        card = self.history((self.backlog, 9, self.lane), (self.doing, 4, self.lane))
        Column.objects.filter(pk=self.backlog.pk).update(name="Ideas")
        Swimlane.objects.filter(pk=self.lane.pk).update(name="East")
        self.assertEqual([s[:2] for s in self.segments(card)], [("Ideas", "East"), ("Doing", "East")])

    def test_two_deleted_lanes_in_a_row_keep_their_own_names(self):
        card = self.history((self.doing, 9, self.other_lane), (self.doing, 6, self.third_lane), (self.doing, 2, self.lane))
        self.other_lane.delete()
        self.third_lane.delete()
        self.assertEqual(self.segments(card), [
            ("Doing", "Other", 9, 6, True), ("Doing", "Third", 6, 2, True), ("Doing", "Lane", 2, None, True),
        ])
        self.assertEqual([s["swimlane_id"] for s in self.read(card)["segments"]], [None, None, self.lane.id])

    def test_a_lane_history_that_contradicts_the_card_is_unknown_not_todays_lane(self):
        card = self.history((self.backlog, 9, self.lane), (self.doing, 4, self.lane))
        Card.objects.filter(pk=card.pk).update(swimlane=self.other_lane)
        self.assertEqual([(s["swimlane_id"], s["swimlane_name"]) for s in self.read(card)["segments"]], [(None, "")] * 2)


class LaneSplitTests(StageHistoryFixture):
    LANES = [(None, 1, 1, "A"), (1, 5, 2, "B"), (5, 9, None, "C"), (9, None, 3, "D")]

    def split(self, start, end):
        return _split_by_lane(start, end, self.LANES, [1, 5, 9])

    def test_boundaries(self):
        self.assertEqual(self.split(0, 1), [(0, 1, 1, "A")])
        self.assertEqual(self.split(1, 5), [(1, 5, 2, "B")])
        self.assertEqual(self.split(0, 6), [(0, 1, 1, "A"), (1, 5, 2, "B"), (5, 6, None, "C")])
        self.assertEqual(self.split(6, None), [(6, 9, None, "C"), (9, None, 3, "D")])
        self.assertEqual(self.split(None, None), [(None, None, 3, "D")])

    def test_a_stay_with_no_length_is_kept_in_the_lane_it_began_in(self):
        self.assertEqual(self.split(5, 5), [(5, 5, None, "C")])
        self.assertEqual(self.split(6, 2), [(6, 2, None, "C")])

    def test_a_long_history_reads_only_the_lanes_each_stay_overlaps(self):
        """Counted, not timed: every stay scanning every lane was quadratic."""
        class Counted(list):
            read = 0

            def __getitem__(self, index):
                found = super().__getitem__(index)
                if isinstance(index, slice):
                    Counted.read += len(found)
                return found

            def __iter__(self):
                raise AssertionError("scanned every lane")

        n = 500
        spans = [(i or None, i + 1 if i < n - 1 else None, i, str(i)) for i in range(n)]
        lanes, ends = Counted(spans), [span[1] for span in spans[:-1]]
        for i in range(1, n):
            self.assertEqual(_split_by_lane(i, i + 1, lanes, ends), [(i, i + 1, i, str(i))])
        self.assertLessEqual(Counted.read, 2 * n)


class ParityTests(StageHistoryFixture):
    def test_every_stay_is_the_board_metrics_own(self):
        """Joining lane splits back gives exactly the visits the dwell figures count."""
        cards = [
            self.path(self.backlog, 20, self.doing, 12, self.review, 7, self.doing, 3),
            self.path(self.backlog, 20, self.doing, 12, archived=4),
            self.history((self.backlog, 9, self.lane), (self.backlog, 6, self.other_lane), (self.doing, 4, self.lane)),
        ]
        by_id = {flow.id: flow for flow in self.flow().cards}
        for card in cards:
            joined = []
            for s in self.read(card)["segments"]:
                if joined and joined[-1][0] == s["column_uid"] and joined[-1][2] == s["entered_at"]:
                    joined[-1] = (*joined[-1][:2], s["left_at"], s["measured"])
                else:
                    joined.append((s["column_uid"], s["entered_at"], s["left_at"], s["measured"]))
            visits = [(v.key, v.start, v.end, v.measured) for v in by_id[card.id].visits]
            self.assertEqual(joined, visits)

    def test_current_stay_matches_the_dwell_sample(self):
        card = self.path(self.backlog, 20, self.doing, 12)
        sample = self.by_card(fm.current_dwell(self.flow()))[card.uid]
        current = self.read(card)["segments"][-1]
        self.assertEqual((self.now - current["entered_at"]).total_seconds() / 86400, sample["value_days"])


class BlockedSpanTests(StageHistoryFixture):
    def block(self, card, start, end=None):
        return CardBlock.objects.create(
            card=card, board=self.board, column=card.column, reason="zz-secret-reason",
            blocked_at=self.ago(start), unblocked_at=None if end is None else self.ago(end),
        )

    def test_closed_and_open_blocks_oldest_first_done_columns_included(self):
        card = self.path(self.doing, 20, self.done, 5)
        self.block(card, 3)
        self.block(card, 15, 12)
        self.block(self.path(self.doing, 20), 9)
        self.assertEqual(self.read(card)["blocked_spans"], [
            {"started_at": self.ago(15), "ended_at": self.ago(12)}, {"started_at": self.ago(3), "ended_at": None},
        ])

    def test_an_open_block_on_an_archived_card_ends_at_the_archive(self):
        card = self.path(self.doing, 20, archived=4)
        self.block(card, 10)
        self.assertEqual(self.read(card)["blocked_spans"], [{"started_at": self.ago(10), "ended_at": self.ago(4)}])


class EndpointTests(StageHistoryFixture):
    def test_shape_for_a_viewer_without_the_block_reason(self):
        card = self.path(self.backlog, 10, self.doing, 4)
        CardBlock.objects.create(
            card=card, board=self.board, column=self.doing, reason="zz-secret-reason", blocked_at=self.ago(2),
        )
        viewer = User.objects.create_user(username="sh1388_viewer", password="pw")
        BoardMembership.objects.create(board=self.board, user=viewer, role="viewer")
        def iso(days):
            return self.ago(days).isoformat().replace("+00:00", "Z")

        with mock.patch("django.utils.timezone.now", return_value=self.now):
            resp = self.client_for(viewer).get(self.url_for(card))
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(resp.json(), {
            "segments": [
                {
                    "column_uid": self.backlog.uid, "column_name": "Backlog",
                    "swimlane_id": self.lane.id, "swimlane_name": "Lane",
                    "entered_at": iso(10), "left_at": iso(4), "measured": True, "restored": False,
                },
                {
                    "column_uid": self.doing.uid, "column_name": "Doing",
                    "swimlane_id": self.lane.id, "swimlane_name": "Lane",
                    "entered_at": iso(4), "left_at": None, "measured": True, "restored": False,
                },
            ],
            "blocked_spans": [{"started_at": iso(2), "ended_at": None}],
        })
        self.assertNotIn("zz-secret-reason", resp.content.decode())

    def test_a_non_member_gets_404_and_an_anonymous_caller_401(self):
        card = self.path(self.doing, 4)
        outsider = User.objects.create_user(username="sh1388_outsider", password="pw")
        self.assertEqual(self.client_for(outsider).get(self.url_for(card)).status_code, 404)
        self.assertEqual(APIClient().get(self.url_for(card)).status_code, 401)

    def test_a_card_on_another_board_the_caller_can_open_is_404(self):
        card = self.path(self.doing, 4)
        other = Board.objects.create(name="Other", owner=self.user)
        BoardMembership.objects.create(board=other, user=self.user, role="admin")
        self.assertEqual(self.client_for(self.user).get(self.url_for(card, other)).status_code, 404)

    def test_a_hard_deleted_card_is_404(self):
        card = self.path(self.doing, 4)
        url = self.url_for(card)
        card.delete()
        self.assertEqual(self.client_for(self.user).get(url).status_code, 404)

    def test_more_movements_than_the_limit_is_422_analytics_too_large(self):
        card = self.path(self.backlog, 5, self.doing, 4)
        with override_settings(ANALYTICS_MAX_MOVEMENTS=1):
            resp = self.client_for(self.user).get(self.url_for(card))
        self.assertEqual(resp.status_code, 422, resp.content)
        self.assertEqual(resp.json()["code"], "analytics_too_large")

    def test_a_card_deleted_during_the_read_is_empty(self):
        card = self.path(self.doing, 4)
        Card.objects.filter(pk=card.pk).delete()
        self.assertEqual(stage_history(self.board, card, now=self.now), {"segments": [], "blocked_spans": []})

    def test_query_count_does_not_grow_with_the_history(self):
        def count(card):
            with CaptureQueriesContext(connection) as ctx:
                self.assertEqual(self.client_for(self.user).get(self.url_for(card)).status_code, 200)
            return len(ctx)
        short = self.path(self.backlog, 5, self.doing, 4)
        steps = []
        for i in range(20):
            steps += [self.doing if i % 2 else self.review, 60 - i]
        long = self.path(*steps)
        for i in range(10):
            CardBlock.objects.create(
                card=long, board=self.board, column=self.doing, reason="r",
                blocked_at=self.ago(40 - i), unblocked_at=self.ago(39.5 - i),
            )
        count(short)  # warms the per-process caches
        self.assertEqual(count(short), count(long))
