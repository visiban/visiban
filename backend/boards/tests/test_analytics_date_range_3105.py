"""``analytics`` accepts an explicit ``from_date``/``to_date`` window (#3105).

The heatmap and Export CSV read ``analytics``; ``metrics/*`` already took the
same two dates. A custom range must mean the same days on both, so it is
validated by the same rule, and a window that ended in the past must not count
time after its end.
"""
import datetime

from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import Board, BoardMembership, Card, CardMovement, Column, Swimlane


class AnalyticsDateRangeTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="u3105", password="pw")
        self.board = Board.objects.create(name="B", owner=self.user)
        BoardMembership.objects.create(board=self.board, user=self.user, role="viewer")
        self.todo = Column.objects.create(board=self.board, name="To Do", position=0)
        self.doing = Column.objects.create(board=self.board, name="Doing", position=1)
        self.lane = Swimlane.objects.create(board=self.board, name="A", position=0)
        self.now = timezone.now()
        self.today = self.now.astimezone(datetime.UTC).date()
        # In Doing from 40 days ago to 20 days ago, in To Do since.
        card = Card.objects.create(
            board=self.board, column=self.todo, swimlane=self.lane, title="c", created_by=self.user, position=0,
        )
        CardMovement.objects.filter(card=card).delete()
        self._move(card, None, self.doing, days_ago=40)
        self._move(card, self.doing, self.todo, days_ago=20)
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)
        self.url = f"/api/v1/boards/{self.board.pk}/analytics/"

    def _move(self, card, src, dst, days_ago):
        move = CardMovement.objects.create(
            card=card, from_column=src, to_column=dst,
            from_column_name=src.name if src else "", to_column_name=dst.name,
            from_column_uid=src.uid if src else "", to_column_uid=dst.uid,
            from_swimlane_name="", to_swimlane_name=self.lane.name,
            from_swimlane_uid="", to_swimlane_uid=self.lane.uid, moved_by=self.user,
        )
        CardMovement.objects.filter(pk=move.pk).update(moved_at=self.now - datetime.timedelta(days=days_ago))

    def _get(self, **params):
        return self.client.get(self.url, params)

    def _date(self, days_ago):
        return (self.today - datetime.timedelta(days=days_ago)).isoformat()

    def _lane(self, resp):
        self.assertEqual(resp.status_code, 200, resp.content)
        return resp.json()["swimlanes"][0]

    def test_window_inside_a_past_stay_counts_only_its_own_days(self):
        # [today-30 00:00, today-24 00:00): six whole days, all inside the Doing stay.
        resp = self._get(from_date=self._date(30), to_date=self._date(25))
        self.assertEqual(resp.json()["days"], 6)
        lane = self._lane(resp)
        self.assertAlmostEqual(lane["avg_days_per_column"]["Doing"], 6.0, places=2)
        # The move into To Do came after the window closed: no To Do stay and no velocity.
        self.assertIn(lane["avg_days_per_column"].get("To Do"), (None, 0, 0.0))
        self.assertIsNone(lane["deal_velocity_days"])

    def test_window_holding_the_last_move_counts_velocity(self):
        lane = self._lane(self._get(from_date=self._date(25), to_date=self._date(15)))
        self.assertAlmostEqual(lane["deal_velocity_days"], 20.0, places=1)
        self.assertGreater(lane["avg_days_per_column"]["To Do"], 0)
        self.assertLessEqual(lane["avg_days_per_column"]["To Do"], 6.0)

    def test_only_to_date_defaults_from_date_to_the_default_range(self):
        resp = self._get(to_date=self._date(0))
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(resp.json()["days"], 90)

    def test_days_keeps_working_unchanged(self):
        self.assertEqual(self._get().json()["days"], 30)
        self.assertEqual(self._get(days=90).json()["days"], 90)
        # An empty days= still reads as absent (#2788), also beside a range.
        resp = self._get(days="", from_date=self._date(10), to_date=self._date(1))
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(resp.json()["days"], 10)

    def test_invalid_ranges_get_one_400_each(self):
        cases = [
            ({"days": 30, "from_date": self._date(10)}, "not both"),
            ({"from_date": self._date(1), "to_date": self._date(5)}, "must not be after"),
            ({"from_date": self._date(400), "to_date": self._date(0)}, "must not exceed 366"),
            ({"from_date": "2026-13-40"}, "from_date"),
            ({"from_date": "1960-01-01"}, "out of range"),
            ({"to_date": "9999-01-01"}, "out of range"),
        ]
        for params, message in cases:
            with self.subTest(params=params):
                resp = self._get(**params)
                self.assertEqual(resp.status_code, 400)
                self.assertIn(message, resp.content.decode())

    def test_a_range_ending_in_the_future_ends_now(self):
        resp = self._get(from_date=self._date(5), to_date=(self.today + datetime.timedelta(days=30)).isoformat())
        lane = self._lane(resp)
        # In To Do since 20 days ago: the window's in-period To Do stay is at most the 5+ elapsed days.
        self.assertLessEqual(lane["avg_days_per_column"]["To Do"], 6.0)

    def test_current_dwell_stays_as_of_now_for_a_past_window(self):
        # perf-check: the flow service's now must be the request's, not the window end.
        past = self._lane(self._get(from_date=self._date(30), to_date=self._date(25)))
        rolling = self._lane(self._get(days=30))
        self.assertAlmostEqual(past["age_avg_days_per_column"]["To Do"], rolling["age_avg_days_per_column"]["To Do"], places=1)
        self.assertAlmostEqual(rolling["age_avg_days_per_column"]["To Do"], 20.0, places=0)

    def test_a_window_wholly_in_the_future_counts_no_dwell(self):
        lane = self._lane(self._get(from_date=self._date(-5), to_date=self._date(-10)))
        self.assertFalse(any(lane["avg_days_per_column"].get(c) for c in ("To Do", "Doing")))
