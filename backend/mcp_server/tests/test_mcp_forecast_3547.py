"""The MCP ``throughput_forecast`` tool (#3547): REST's ``metrics/forecast`` for one board, read-only.

Time is frozen by ``McpFlowFixture`` (2026-07-15 12:00 UTC); both the tool and the
REST view read ``django.utils.timezone.now``, so they answer from the same moment.
"""
import datetime
import json

import pytest
from django.conf import settings

if not settings.MCP_SERVER_ENABLED:  # pragma: no cover - exercised only in the flagged CI job
    pytest.skip("MCP server disabled; set MCP_SERVER_ENABLED=true to run these.", allow_module_level=True)

from unittest import mock

from django.test import override_settings
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import Board, BoardMembership, Label, Swimlane
from boards.services import analytics_admission, forecast

from .test_mcp_flow import McpFlowFixture

DAY = datetime.timedelta(days=1)
# Keys the tool adds around REST's body (its own echo of the window and filters).
TOOL_ONLY = {"window_days", "from_date", "to_date", "swimlane_id", "label_id", "window"}


class ThroughputForecastTests(McpFlowFixture):
    def setUp(self):
        super().setUp()
        self.rest = APIClient()
        self.rest.force_authenticate(self.user)

    def seed(self, days=range(1, 31), **kwargs):
        for day in days:
            self.path(self.backlog, 100, self.doing, 50, self.done, day, **kwargs)

    def today(self):
        return self.now.date()

    def assertEqualToRest(self, params):
        tool = self.call("throughput_forecast", board_id=self.board.id, **params)
        rest_params = {("days" if k == "window_days" else k): v for k, v in params.items()}
        response = self.rest.get(f"/api/v1/boards/{self.board.id}/metrics/forecast/", rest_params)
        self.assertEqual(response.status_code, 200, response.content)
        self.assertNotIn("error", tool)
        self.assertEqual({k: v for k, v in tool.items() if k not in TOOL_ONLY}, response.json())
        # The tool's answer is plain JSON: every date is already a string.
        json.dumps(tool)
        return tool

    def test_when_equals_rest(self):
        self.seed()
        tool = self.assertEqualToRest({"cards": 5, "window_days": 60})
        self.assertEqual((tool["question"], tool["window_days"], tool["by_date"]), ("when", 60, None))
        self.assertTrue(all(isinstance(v, str) for v in tool["finish_dates"].values()))

    def test_how_many_equals_rest(self):
        self.seed()
        day = (self.today() + 28 * DAY).isoformat()
        tool = self.assertEqualToRest({"by_date": day})
        self.assertEqual((tool["question"], tool["by_date"], tool["window_days"]), ("how_many", day, 90))
        self.assertGreater(tool["card_counts"]["p50"], tool["card_counts"]["p95"])

    def test_thin_history_and_unreachable_count_equal_rest(self):
        self.seed([3, 5])
        self.assertEqual(self.assertEqualToRest({"cards": 5})["history"], "insufficient")
        self.seed(range(6, 31))
        self.assertEqualToRest({"cards": 10_000})

    def test_each_filter_equals_rest(self):
        self.seed(range(1, 20))
        self.seed(range(20, 31), lane=self.other_lane)
        label = Label.objects.create(board=self.board, name="L", color="#112233")
        self.card(self.done, created=5).labels.add(label)
        first = (self.today() - 20 * DAY).isoformat()
        last = (self.today() - DAY).isoformat()
        for params in (
            {"cards": 5, "swimlane_id": self.other_lane.pk},
            {"cards": 5, "label_id": label.pk},
            {"cards": 5, "from_date": first, "to_date": last},
            {"by_date": (self.today() + 10 * DAY).isoformat(), "swimlane_id": self.lane.pk, "window_days": 30},
        ):
            with self.subTest(params=params):
                self.assertEqualToRest(params)
        tool = self.call("throughput_forecast", board_id=self.board.id, cards=5, from_date=first, to_date=last)
        self.assertEqual((tool["window_days"], tool["from_date"], tool["to_date"]), (None, first, last))

    def test_exactly_one_question(self):
        self.seed()
        both = {"cards": 5, "by_date": (self.today() + DAY).isoformat()}
        for params in ({}, both):
            with self.subTest(params=params):
                result = self.call("throughput_forecast", board_id=self.board.id, **params)
                self.assertEqual(result["error"]["code"], "validation_error")
                self.assertEqual(
                    result["error"]["errors"]["non_field_errors"], ["Send exactly one of cards and by_date."],
                )

    def test_bad_arguments(self):
        for params, field in (
            ({"cards": 0}, "cards"), ({"cards": forecast.MAX_CARDS + 1}, "cards"), ({"cards": True}, "cards"),
            ({"cards": "5"}, "cards"), ({"by_date": "20260801"}, "by_date"), ({"by_date": "2026-02-30"}, "by_date"),
            ({"by_date": 5}, "by_date"), ({"cards": 5, "window_days": 0}, "window_days"),
            ({"cards": 5, "swimlane_id": 10**30}, "swimlane_id"),
        ):
            with self.subTest(params=params):
                result = self.call("throughput_forecast", board_id=self.board.id, **params)
                self.assertEqual(result["error"]["code"], "validation_error")
                self.assertIn(field, result["error"]["errors"])

    def test_horizon_edges_in_a_non_utc_zone(self):
        # 03:30 UTC on the 15th is 23:30 on the 14th in New York: the board's tomorrow is the 15th.
        Board.objects.filter(pk=self.board.pk).update(time_zone="America/New_York")
        self.seed()
        early = datetime.datetime(2026, 7, 15, 3, 30, tzinfo=datetime.timezone.utc)
        with mock.patch("django.utils.timezone.now", return_value=early):
            for by_date in ("2026-07-15", "2027-07-14"):
                ok = self.call("throughput_forecast", board_id=self.board.id, by_date=by_date)
                self.assertEqual(ok["as_of"], "2026-07-14", by_date)
            for by_date in ("2026-07-14", "2027-07-15"):
                result = self.call("throughput_forecast", board_id=self.board.id, by_date=by_date)
                self.assertEqual(
                    result["error"]["errors"]["by_date"], ["Must be from tomorrow to 365 days from today."], by_date,
                )

    def test_another_boards_filters_are_refused_like_missing_ones(self):
        other = Board.objects.create(name="Other", owner=self.user)
        BoardMembership.objects.create(board=other, user=self.user, role="admin")
        lane = Swimlane.objects.create(board=other, name="Theirs", position=0)
        label = Label.objects.create(board=other, name="Theirs", color="#112233")
        for field, theirs in (("swimlane_id", lane.pk), ("label_id", label.pk)):
            with self.subTest(field=field):
                foreign = self.call("throughput_forecast", board_id=self.board.id, cards=5, **{field: theirs})
                missing = self.call("throughput_forecast", board_id=self.board.id, cards=5, **{field: 10**9})
                self.assertEqual(foreign, missing)
                self.assertEqual(foreign["error"]["code"], "validation_error")

    def test_every_role_may_read_and_an_outsider_may_not(self):
        self.seed()
        for role in ("viewer", "member", "admin"):
            with self.subTest(role=role):
                result = self.call(
                    "throughput_forecast", user=self.member(role, name=f"fc_{role}"), board_id=self.board.id, cards=5,
                )
                self.assertNotIn("error", result)
        outsider = User.objects.create_user(username="fc_outsider", password="pw")
        denied = self.call("throughput_forecast", user=outsider, board_id=self.board.id, cards=5)
        missing = self.call("throughput_forecast", user=outsider, board_id=self.board.id + 10_000, cards=5)
        self.assertEqual(denied["error"]["code"], "board_not_found")
        self.assertEqual(denied, missing)
        # Bad arguments never reveal more to an outsider.
        probe = self.call("throughput_forecast", user=outsider, board_id=self.board.id, cards=0, swimlane_id=1)
        self.assertEqual(probe["error"]["code"], "board_not_found")

    def test_the_payload_names_no_card_or_person(self):
        self.seed()
        text = json.dumps(self.call("throughput_forecast", board_id=self.board.id, cards=5))
        self.assertNotIn(self.user.username, text)
        self.assertNotIn("Card", text)

    def test_busy_too_large_and_timeout_are_coded_errors(self):
        self.seed()
        other = self.member("viewer", name="fc_other")
        with override_settings(ANALYTICS_MAX_CONCURRENT=1), analytics_admission.analytics_slot(
            other, board_id=self.board.pk, endpoint="test",
        ):
            result = self.call("throughput_forecast", board_id=self.board.id, cards=5)
        self.assertEqual(result, {"error": analytics_admission.AnalyticsBusy().body()})
        with override_settings(ANALYTICS_MAX_MOVEMENTS=1):
            result = self.call("throughput_forecast", board_id=self.board.id, cards=5)
        self.assertEqual(result, {"error": analytics_admission.AnalyticsTooLarge().body()})
        with mock.patch.object(analytics_admission, "time_budget", return_value=0):
            result = self.call("throughput_forecast", board_id=self.board.id, cards=5)
        self.assertEqual(result["error"]["code"], "analytics_timeout")
