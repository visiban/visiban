"""``metrics/forecast`` (#1100): the sample it draws from, and the endpoint around it."""

import datetime
import zoneinfo
from unittest import mock

from django.db import connection
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import Board, BoardMembership, Card, CardParentLink, Label, Swimlane
from boards.services import flow_metrics as fm
from boards.services import forecast
from boards.tests.test_flow_metrics import ARCHIVED, UTC, EndpointFixture, FlowFixture
from boards.views.analytics import ForecastQuerySerializer

DAY = datetime.timedelta(days=1)


class SampleTests(FlowFixture):
    """``daily_finishes``: throughput by day, without the days before the scope had history."""

    def sample(self, days=30, board=None, zone=UTC, flow_range=None, **filters):
        flow_range = flow_range or fm.rolling_range(days, now=self.now, zone=zone)
        return fm.daily_finishes(fm.load_range_flow(board or self.board, flow_range, now=self.now, **filters), flow_range)

    def finished(self, *days_ago, created=60, **kwargs):
        return [self.path(self.backlog, created, self.doing, created - 1, self.done, day, **kwargs) for day in days_ago]

    def test_equals_the_daily_throughput_chart(self):
        self.finished(1, 1, 4, 9, 29)
        flow_range = self.last(30)
        chart = fm.throughput(self.flow(), flow_range, "day")
        found = self.sample(30)
        self.assertEqual(found.counts, [s["count"] for s in chart["samples"]])
        self.assertEqual((found.first_day, found.last_day), (flow_range.first_day, flow_range.last_day))
        self.assertEqual((len(found.counts), sum(found.counts)), (30, 5))

    def test_today_is_left_out(self):
        self.finished(0.1, 1)
        found = self.sample()
        self.assertEqual(found.last_day, self.now.date() - DAY)
        self.assertEqual(sum(found.counts), 1)

    def test_a_young_board_starts_the_day_after_its_first_card(self):
        # The setup day's bulk finish and the days before the board are both out.
        self.path(self.done, 10)
        self.path(self.done, 10)
        self.finished(3, 5, created=9)
        found = self.sample(30)
        self.assertEqual(found.first_day, self.ago(9).date())
        self.assertEqual(len(found.counts), 9)
        self.assertEqual(sum(found.counts), 2)

    def test_an_old_archived_card_keeps_the_real_quiet_days(self):
        # The range load skips this card, so the earliest loaded card is 9 days old;
        # the board is not, and its 21 quiet days are real.
        self.path(self.backlog, 200, self.done, 190, archived=180)
        self.finished(3, created=9)
        flow_range = self.last(30)
        self.assertEqual(len(fm.load_range_flow(self.board, flow_range, now=self.now).cards), 1)
        self.assertEqual(len(self.sample(30).counts), 30)

    def test_a_young_swimlane_on_an_old_board_is_trimmed_to_itself(self):
        self.finished(20)
        self.finished(2, created=8, lane=self.other_lane)
        self.assertEqual(len(self.sample(30).counts), 30)
        self.assertEqual(len(self.sample(30, swimlane_id=self.other_lane.pk).counts), 7)

    def test_label_and_parent_scopes(self):
        labeled, child, _ = self.finished(2, 3, 4)
        label = Label.objects.create(board=self.board, name="L", color="#112233")
        labeled.labels.add(label)
        parent = self.card(self.backlog, created=70)
        CardParentLink.objects.create(parent=parent, child=child, created_by=self.user)
        self.assertEqual(sum(self.sample().counts), 3)
        self.assertEqual(self.sample(label_id=label.pk).counts[-2], 1)
        self.assertEqual(sum(self.sample(label_id=label.pk).counts), 1)
        self.assertEqual(self.sample(parent_id=parent.pk).counts[-3], 1)
        self.assertEqual(sum(self.sample(parent_id=parent.pk).counts), 1)

    def test_only_the_first_completion_counts(self):
        card = self.path(self.backlog, 60, self.doing, 50, self.done, 12)
        self.row(card, self.done, self.doing, 8)
        self.row(card, self.doing, self.done, 3)
        found = self.sample()
        self.assertEqual(sum(found.counts), 1)
        self.assertEqual(found.counts[-12], 1)

    def test_archived_cards_count_and_deleted_ones_do_not(self):
        kept, gone = self.finished(6, 5)
        self.row(kept, self.done, self.done, 2, ARCHIVED)
        Card.objects.filter(pk=kept.pk).update(archived_at=self.ago(2))
        gone.delete()
        found = self.sample()
        self.assertEqual((sum(found.counts), found.counts[-6]), (1, 1))

    def test_imported_cards(self):
        # Without history: no recorded completion, so an import of done cards is no spike.
        self.finished(20)
        for _ in range(5):
            self.card(self.done, created=4)
        self.assertEqual(sum(self.sample().counts), 1)

    def test_imported_history_older_than_the_card_rows_counts_as_history(self):
        cards = self.finished(3, 25, created=60)
        Card.objects.filter(pk__in=[c.pk for c in cards]).update(created_at=self.ago(2))
        found = self.sample(30)
        self.assertEqual((len(found.counts), sum(found.counts)), (30, 2))

    def test_no_cards_and_no_whole_day(self):
        self.assertEqual(self.sample(), (None, None, []))
        self.path(self.backlog, 0.2, self.done, 0.1)
        self.assertEqual(self.sample(), (None, None, []))
        self.finished(3)
        today = self.now.date()
        for first, last in ((today, today), (today + DAY, today + 5 * DAY)):
            with self.subTest(first=first):
                self.assertEqual(
                    self.sample(flow_range=fm.date_range(first, last, now=self.now, zone=UTC)), (None, None, []),
                )

    def test_days_are_the_board_zones_days_across_a_clock_change(self):
        # New York went back an hour on 2026-11-01, so that day is 25 hours long.
        zone = zoneinfo.ZoneInfo("America/New_York")
        self.now = datetime.datetime(2026, 11, 4, 17, 0, tzinfo=UTC)
        moments = {
            datetime.datetime(2026, 11, 1, 3, 59, tzinfo=UTC): "2026-10-31",  # 23:59 EDT
            datetime.datetime(2026, 11, 1, 4, 0, tzinfo=UTC): "2026-11-01",  # 00:00 EDT
            datetime.datetime(2026, 11, 2, 4, 59, tzinfo=UTC): "2026-11-01",  # 23:59 EST
            datetime.datetime(2026, 11, 2, 5, 0, tzinfo=UTC): "2026-11-02",  # 00:00 EST
        }
        self.finished(*((self.now - moment) / DAY for moment in moments))
        found = self.sample(30, zone=zone)
        self.assertEqual(len(found.counts), 30)
        by_day = {(found.first_day + i * DAY).isoformat(): n for i, n in enumerate(found.counts) if n}
        self.assertEqual(by_day, {"2026-10-31": 1, "2026-11-01": 2, "2026-11-02": 1})


class ForecastEndpointTests(EndpointFixture):
    KEYS = {
        "definition", "question", "as_of", "cards", "by_date", "history", "sample", "minimum", "finish_dates",
        "card_counts", "histogram", "runs", "runs_beyond_horizon", "horizon_days",
    }

    def seed(self, days=range(1, 31)):
        for day in days:
            self.path(self.backlog, 100, self.doing, 50, self.done, day)

    def get(self, **params):
        return self.client.get(self.url("forecast"), params)

    def ok(self, **params):
        response = self.get(**params)
        self.assertEqual(response.status_code, 200, response.content)
        return response.json()

    def refused(self, message, **params):
        response = self.get(**params)
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json(), {"detail": message, "code": "invalid_query_param"})

    def today(self):
        return self.now.astimezone(UTC).date()

    def test_when(self):
        self.seed()
        body = self.ok(cards=5, days=60)
        self.assertEqual(set(body), self.KEYS)
        self.assertEqual((body["question"], body["cards"], body["by_date"], body["card_counts"]), ("when", 5, None, None))
        self.assertEqual((body["history"], body["as_of"]), ("ok", self.today().isoformat()))
        self.assertEqual(body["sample"], {
            "first_day": (self.today() - 60 * DAY).isoformat(), "last_day": (self.today() - DAY).isoformat(),
            "days": 60, "finished": 30, "finish_days": 30,
        })
        self.assertEqual(body["minimum"], {"days": 14, "finish_days": 5})
        dates = body["finish_dates"]
        self.assertEqual(set(dates), {"p50", "p85", "p95"})
        self.assertLess(self.today().isoformat(), dates["p50"])
        self.assertLess(dates["p50"], dates["p95"])
        self.assertEqual((body["runs"], body["runs_beyond_horizon"], body["horizon_days"]), (forecast.RUNS, 0, 365))
        self.assertEqual(set(body["histogram"][0]), {"start", "end", "runs"})
        self.assertEqual(sum(b["runs"] for b in body["histogram"]), forecast.RUNS)

    def test_the_answer_is_the_pure_functions_answer(self):
        self.seed([1, 2, 2, 5, 9, 12, 13, 20])
        chart = self.client.get(self.url("throughput"), {"period": "day", "days": 30}).json()
        sample = [s["count"] for s in chart["samples"]]
        found = forecast.forecast_throughput(sample, forecast.WithinDays(21), 30, forecast.seed_for(sample, 30))
        body = self.ok(by_date=(self.today() + 21 * DAY).isoformat(), days=30)
        self.assertEqual(body["card_counts"], {f"p{p}": n for p, n in found.percentiles.items()})
        self.assertEqual(body["history"], "limited")

    def test_how_many(self):
        self.seed()
        day = (self.today() + 28 * DAY).isoformat()
        body = self.ok(by_date=day)
        self.assertEqual(set(body), self.KEYS)
        self.assertEqual((body["question"], body["cards"], body["by_date"], body["finish_dates"]), ("how_many", None, day, None))
        self.assertGreater(body["card_counts"]["p50"], body["card_counts"]["p95"])
        self.assertEqual(body, self.ok(by_date=day))

    def test_a_count_a_year_cannot_reach(self):
        self.seed()
        body = self.ok(cards=10_000)
        self.assertEqual(body["finish_dates"], {"p50": None, "p85": None, "p95": None})
        self.assertEqual((body["histogram"], body["runs_beyond_horizon"]), ([], forecast.RUNS))

    def test_thin_history_gives_no_numbers(self):
        self.seed([3, 5])
        body = self.ok(cards=5)
        self.assertEqual(set(body), self.KEYS)
        self.assertEqual((body["history"], body["finish_dates"], body["card_counts"]), ("insufficient", None, None))
        self.assertEqual((body["histogram"], body["runs"]), ([], 0))
        self.assertEqual((body["sample"]["finished"], body["sample"]["finish_days"]), (2, 2))

    def test_a_board_with_no_cards(self):
        body = self.ok(cards=5)
        self.assertEqual(body["sample"], {"first_day": None, "last_day": None, "days": 0, "finished": 0, "finish_days": 0})
        self.assertEqual(body["history"], "insufficient")

    def test_exactly_one_question(self):
        message = "Send exactly one of cards and by_date."
        self.refused(message)
        self.refused(message, cards=5, by_date=(self.today() + DAY).isoformat())

    def test_target_bounds(self):
        for cards in (0, -1, 10_001, "1.5", "x", 10**30):
            with self.subTest(cards=cards):
                self.assertEqual(self.get(cards=cards).json()["code"], "invalid_query_param")
        message = "by_date: Must be from tomorrow to 365 days from today."
        # A fixed noon, so the test cannot straddle a real midnight.
        now = datetime.datetime(2026, 7, 15, 12, 0, tzinfo=UTC)
        with mock.patch("django.utils.timezone.now", return_value=now):
            for offset in (-1, 0, 366):
                with self.subTest(offset=offset):
                    self.refused(message, by_date=(now.date() + offset * DAY).isoformat())
            for offset in (1, 365):
                with self.subTest(offset=offset):
                    self.ok(by_date=(now.date() + offset * DAY).isoformat())
            self.assertEqual(self.get(by_date="2026-02-30").json()["code"], "invalid_query_param")

    def test_tomorrow_is_the_boards_tomorrow(self):
        # 23:30 on the 14th in New York is already the 15th in UTC.
        Board.objects.filter(pk=self.board.pk).update(time_zone="America/New_York")
        with mock.patch("django.utils.timezone.now", return_value=datetime.datetime(2026, 7, 15, 3, 30, tzinfo=UTC)):
            self.assertEqual(self.ok(by_date="2026-07-15")["as_of"], "2026-07-14")
            self.refused("by_date: Must be from tomorrow to 365 days from today.", by_date="2026-07-14")

    def test_midnight_passing_while_the_request_waits(self):
        # Every later clock read is past midnight: the answer still dates from the
        # moment the date was accepted, and "tomorrow" is still a day away.
        self.now = datetime.datetime(2026, 7, 15, 23, 59, 59, tzinfo=UTC)
        self.seed()
        later = self.now + datetime.timedelta(seconds=5)
        with mock.patch("boards.views.analytics.timezone.now", side_effect=[self.now] + [later] * 50):
            body = self.ok(by_date="2026-07-16")
        self.assertEqual((body["as_of"], body["sample"]["last_day"]), ("2026-07-15", "2026-07-14"))
        self.assertIsNotNone(body["card_counts"])

    def test_the_serializer_refuses_to_run_without_its_clock(self):
        # Absent input (#1075): no fallback to a second clock read.
        for data in ({"by_date": "2026-07-16"}, {"cards": "5"}):
            with self.subTest(data=data):
                serializer = ForecastQuerySerializer(data=data, context={"board": self.board, "user": self.user})
                with self.assertRaises(KeyError):
                    serializer.is_valid()

    def test_access(self):
        self.seed([1])
        viewer = User.objects.create_user(username="forecast_viewer", password="pw")
        BoardMembership.objects.create(board=self.board, user=viewer, role="viewer")
        outsider = User.objects.create_user(username="forecast_outsider", password="pw")
        for user, expected in ((viewer, 200), (outsider, 404)):
            with self.subTest(user=user.username):
                client = APIClient()
                client.force_authenticate(user)
                self.assertEqual(client.get(self.url("forecast"), {"cards": 5}).status_code, expected)
                # Membership is settled before the question is read.
                bad = client.get(self.url("forecast"), {"cards": 0}).status_code
                self.assertEqual(bad, 400 if expected == 200 else 404)
        self.assertIn(APIClient().get(self.url("forecast"), {"cards": 5}).status_code, (401, 403))

    def test_filters_from_another_board_are_refused(self):
        other = Board.objects.create(name="Other", owner=self.user)
        BoardMembership.objects.create(board=other, user=self.user, role="admin")
        lane = Swimlane.objects.create(board=other, name="Theirs", position=0)
        label = Label.objects.create(board=other, name="Theirs", color="#112233")
        self.refused("swimlane_id: Not a swimlane on this board.", cards=5, swimlane_id=lane.pk)
        self.refused("label_id: Not a label on this board.", cards=5, label_id=label.pk)
        self.refused("parent_id: Not a parent on this board.", cards=5, parent_id=self.card().pk)

    def test_filters_narrow_the_sample(self):
        self.seed([1, 2, 3])
        self.path(self.backlog, 60, self.doing, 50, self.done, 4, lane=self.other_lane)
        self.assertEqual(self.ok(cards=5)["sample"]["finished"], 4)
        self.assertEqual(self.ok(cards=5, swimlane_id=self.other_lane.pk)["sample"]["finished"], 1)
        first, last = self.today() - 2 * DAY, self.today() - DAY
        ranged = self.ok(cards=5, from_date=first.isoformat(), to_date=last.isoformat())
        self.assertEqual((ranged["sample"]["days"], ranged["sample"]["finished"]), (2, 2))

    def test_query_count_does_not_grow_with_cards(self):
        def count():
            with CaptureQueriesContext(connection) as ctx:
                self.ok(cards=5)
            return len(ctx)

        self.seed([1, 2, 3])
        small = count()
        self.seed(range(1, 21))
        self.assertLessEqual(count(), small)
        self.assertLessEqual(small, 9)

    def test_response_names_no_card(self):
        self.seed([1, 2, 3, 4, 5, 6])
        card = Card.objects.filter(board=self.board).first()
        text = self.get(cards=5).content.decode()
        self.assertNotIn(card.uid, text)
        self.assertNotIn(card.title, text)
