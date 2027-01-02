"""Where the analytics bounds apply: aggregation, rendering and long ranges (#2782).

- The deadline is checked in the Python work after the last query: once per
  card a load replays, at each metric section, and when the slot's body ends.
- A REST response is rendered inside its slot, so its encoding counts against
  the concurrency limit and the deadline.
- Every range loader (``metrics/*``, the Overview, the MCP tools) checks a
  range longer than the default against the size limit before it loads.
"""

import inspect
import logging
import time
from unittest import mock

from django.test import SimpleTestCase, override_settings
from rest_framework.renderers import JSONRenderer
from rest_framework.test import APIClient

from boards.models import CardMovement
from boards.services import analytics_admission as admission
from boards.services import flow_metrics
from boards.services.analytics_admission import AnalyticsTimedOut, AnalyticsTooLarge, analytics_slot
from boards.tests.test_analytics_request_bound import COVERED, _idle
from boards.tests.test_flow_metrics import FlowFixture
from boards.views.analytics import BoardAnalyticsMixin
from mcp_server import tools
from mcp_server.context import reset_current_user, set_current_user

# The range endpoints that load through ``load_range_flow``, by URL.
RANGE_ENDPOINTS = (
    "metrics/cycle-time/", "metrics/swimlanes/", "metrics/throughput/", "metrics/cumulative-flow/",
    "metrics/wip-age/", "metrics/dwell/", "metrics/attention/", "metrics/overview/",
    "metrics/forecast/?cards=5",
)
_real_load_board_flow = flow_metrics.load_board_flow
_real_render = JSONRenderer.render


def _expire():
    """Move the running request's deadline into the past."""
    admission.active_ticket().deadline = time.monotonic() - 1


def _load_then_expire(*args, **kwargs):
    """``load_board_flow``, after which the deadline has passed: every query is already done."""
    flow = _real_load_board_flow(*args, **kwargs)
    _expire()
    return flow


class CheckDeadlineTests(SimpleTestCase):
    def test_without_a_ticket_it_does_nothing(self):
        self.assertIsNone(admission.active_ticket())
        self.assertIsNone(admission.check_deadline())

    def test_with_a_ticket_past_its_deadline_it_raises(self):
        user = mock.Mock(pk=1, is_authenticated=True)
        with self.assertRaises(AnalyticsTimedOut):
            with analytics_slot(user, board_id=1, endpoint="test"):
                admission.check_deadline()
                _expire()
                admission.check_deadline()
        _idle(self)

    def test_a_body_that_finishes_past_the_deadline_is_refused(self):
        # No query, no row loop, no section check: the slot's own end check refuses it.
        user = mock.Mock(pk=1, is_authenticated=True)
        with self.assertLogs("boards.services.analytics_admission", logging.WARNING) as logs:
            with self.assertRaises(AnalyticsTimedOut):
                with analytics_slot(user, board_id=1, endpoint="test"):
                    _expire()
        self.assertIn("outcome=timeout", logs.output[-1])
        _idle(self)


class NoTicketTests(FlowFixture):
    """A direct service caller has no active ticket (absent-input guard, #1075).

    The documented outcome: ``check_deadline`` and the per-card replay do
    nothing, so a small load completes; only the row loops count against a
    per-load deadline, which they check every ``DEADLINE_CHECK_ROWS`` rows.
    """

    def setUp(self):
        super().setUp()
        self.path(self.backlog, 20, self.doing, 10, self.done, 5)
        self.path(self.backlog, 15, self.doing, 3)

    def test_load_board_flow_completes_with_no_ticket(self):
        self.assertIsNone(admission.active_ticket())
        flow = flow_metrics.load_board_flow(self.board, now=self.now)
        self.assertEqual(len(flow.cards), 2)

    def test_the_replay_adds_no_deadline_of_its_own(self):
        # Time must pass DURING the replay, not before it: a second deadline
        # created when the replay starts would only expire if the clock jumps
        # after that point. Shift the clock once the first card is analyzed.
        real = time.monotonic
        real_analyze = flow_metrics._analyze_card
        shift = [0]

        def analyze_then_advance(*args, **kwargs):
            result = real_analyze(*args, **kwargs)
            shift[0] = 10 ** 6
            return result

        with mock.patch.object(time, "monotonic", side_effect=lambda: real() + shift[0]), \
                mock.patch.object(flow_metrics, "_analyze_card", side_effect=analyze_then_advance) as analyze:
            flow = flow_metrics.load_board_flow(self.board, now=self.now)
        self.assertEqual(analyze.call_count, 2)
        self.assertEqual(len(flow.cards), 2)

    def test_a_section_metric_runs_with_no_ticket(self):
        flow = flow_metrics.load_board_flow(self.board, now=self.now)
        flow_range = flow_metrics.rolling_range(30, now=self.now, zone=flow_metrics.zone_of(self.board))
        real = time.monotonic
        with mock.patch.object(time, "monotonic", side_effect=lambda: real() + 10 ** 6):
            self.assertIsNotNone(flow_metrics.cycle_time(flow, flow_range))

    def test_the_row_counter_still_stops_a_stream_past_its_deadline(self):
        counter = admission.row_counter()
        counter.deadline = time.monotonic() - 1
        with self.assertRaises(AnalyticsTimedOut):
            counter.count_rows(admission.DEADLINE_CHECK_ROWS, held=False)


class _Client(FlowFixture):
    def setUp(self):
        super().setUp()
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def tearDown(self):
        _idle(self)

    def url(self, suffix):
        return f"/api/v1/boards/{self.board.pk}/{suffix}"

    def mcp(self, tool, **kwargs):
        token = set_current_user(self.user)
        try:
            with mock.patch("django.utils.timezone.now", return_value=self.now):
                return tool(board_id=self.board.id, **kwargs)
        finally:
            reset_current_user(token)


@override_settings(ANALYTICS_MAX_CONCURRENT=1)
class AggregationDeadlineTests(_Client):
    def setUp(self):
        super().setUp()
        self.path(self.backlog, 20, self.doing, 10, self.done, 5)
        self.path(self.backlog, 15, self.doing, 3)

    def test_a_metric_section_past_the_deadline_is_refused(self):
        flow_range = flow_metrics.rolling_range(30, now=self.now, zone=flow_metrics.zone_of(self.board))
        with self.assertRaises(AnalyticsTimedOut):
            with analytics_slot(self.user, board_id=self.board.pk, endpoint="test"):
                flow = flow_metrics.load_range_flow(self.board, flow_range, now=self.now)
                _expire()
                with mock.patch.object(flow_metrics, "_cycle_time") as body:
                    flow_metrics.cycle_time(flow, flow_range)
                body.assert_not_called()
        _idle(self)

    def test_the_replay_checks_the_deadline_once_per_card(self):
        real = flow_metrics._analyze_card

        def analyze_then_expire(*args, **kwargs):
            real(*args, **kwargs)
            _expire()

        with mock.patch.object(flow_metrics, "_analyze_card", side_effect=analyze_then_expire) as analyze:
            with self.assertRaises(AnalyticsTimedOut):
                with analytics_slot(self.user, board_id=self.board.pk, endpoint="test"):
                    flow_metrics.load_board_flow(self.board, now=self.now)
        # Two cards on the board: stopped before the second one was replayed.
        self.assertEqual(analyze.call_count, 1)
        _idle(self)

    def test_every_covered_endpoint_refuses_a_deadline_passed_after_its_last_query(self):
        with mock.patch.object(flow_metrics, "load_board_flow", side_effect=_load_then_expire):
            for name, suffix in COVERED.items():
                with self.subTest(action=name):
                    response = self.client.get(self.url(suffix))
                    self.assertEqual(response.status_code, 503)
                    self.assertEqual(response.json(), AnalyticsTimedOut().body())
                    _idle(self)
        self.assertEqual(self.client.get(self.url("metrics/overview/")).status_code, 200)

    def test_the_mcp_tools_refuse_a_deadline_passed_after_their_last_query(self):
        with mock.patch.object(flow_metrics, "load_board_flow", side_effect=_load_then_expire):
            for tool, kwargs in (
                (tools.board_flow_metrics, {}), (tools.aging_cards, {}), (tools.needs_attention, {}),
                (tools.throughput_forecast, {"cards": 5}),
            ):
                with self.subTest(tool=tool.__name__):
                    result = self.mcp(tool, **kwargs)
                    self.assertEqual(result["error"]["code"], "analytics_timeout")
                    _idle(self)


class RenderPinTests(SimpleTestCase):
    def test_no_covered_action_returns_an_unrendered_response(self):
        # Every return inside a slot goes through ``_rendered``, branches no request below reaches included.
        for name in COVERED:
            with self.subTest(action=name):
                source = inspect.getsource(getattr(BoardAnalyticsMixin, name))
                self.assertNotIn("return Response(", source)
                self.assertIn("return _rendered(self, request, ", source)


@override_settings(ANALYTICS_MAX_CONCURRENT=1)
class RenderInsideSlotTests(_Client):
    def setUp(self):
        super().setUp()
        self.path(self.backlog, 20, self.doing, 10, self.done, 5)

    def test_every_covered_endpoint_renders_while_its_slot_is_held(self):
        running = []

        def record(renderer, *args, **kwargs):
            running.append(admission.occupancy()[0])
            return _real_render(renderer, *args, **kwargs)

        with mock.patch.object(JSONRenderer, "render", autospec=True, side_effect=record):
            for name, suffix in COVERED.items():
                with self.subTest(action=name):
                    running.clear()
                    response = self.client.get(self.url(suffix))
                    self.assertEqual(response.status_code, 200)
                    self.assertTrue(running)
                    self.assertEqual(set(running), {1}, "rendered after the slot was given back")

    def test_a_render_that_runs_past_the_deadline_is_refused(self):
        def render_then_expire(renderer, *args, **kwargs):
            body = _real_render(renderer, *args, **kwargs)
            if admission.active_ticket() is not None:
                _expire()
            return body

        with mock.patch.object(JSONRenderer, "render", autospec=True, side_effect=render_then_expire):
            response = self.client.get(self.url("metrics/overview/"))
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json(), AnalyticsTimedOut().body())


@override_settings(ANALYTICS_MAX_CONCURRENT=1)
class RangePrecheckTests(_Client):
    """A long range over the size limit is refused before its load, on every range loader."""

    def setUp(self):
        super().setUp()
        for _ in range(3):
            self.path(self.backlog, 200, self.doing, 150, self.done, 100)
        self.in_range = CardMovement.objects.filter(board=self.board, card__isnull=False).count()

    def get(self, suffix):
        with mock.patch("django.utils.timezone.now", return_value=self.now):
            return self.client.get(self.url(suffix))

    def test_every_range_endpoint_refuses_before_the_load(self):
        with override_settings(ANALYTICS_MAX_MOVEMENTS=self.in_range - 1), \
                mock.patch.object(flow_metrics, "load_board_flow") as load:
            for suffix in RANGE_ENDPOINTS:
                with self.subTest(suffix=suffix):
                    response = self.get(f"{suffix}{'&' if '?' in suffix else '?'}days=365")
                    self.assertEqual(response.status_code, 422)
                    self.assertEqual(response.json(), AnalyticsTooLarge().body())
                    _idle(self)
        load.assert_not_called()

    def test_the_mcp_range_tools_refuse_before_the_load(self):
        with override_settings(ANALYTICS_MAX_MOVEMENTS=self.in_range - 1), \
                mock.patch.object(flow_metrics, "load_board_flow") as load:
            for tool, kwargs in (
                (tools.board_flow_metrics, {}), (tools.needs_attention, {}), (tools.throughput_forecast, {"cards": 5}),
            ):
                with self.subTest(tool=tool.__name__):
                    result = self.mcp(tool, window_days=365, **kwargs)
                    self.assertEqual(result["error"]["code"], "analytics_too_large")
                    _idle(self)
        load.assert_not_called()

    def test_the_precheck_never_refuses_what_the_load_accepts(self):
        with self.assertLogs("boards.services.analytics_admission", logging.INFO) as logs:
            self.assertEqual(self.get("metrics/overview/?days=365").status_code, 200)
        held = int(logs.output[-1].split("movements=")[1].split()[0])
        self.assertGreaterEqual(held, self.in_range)
        with override_settings(ANALYTICS_MAX_MOVEMENTS=held):
            for suffix in RANGE_ENDPOINTS:
                with self.subTest(suffix=suffix):
                    self.assertEqual(self.get(f"{suffix}{'&' if '?' in suffix else '?'}days=365").status_code, 200)

    def test_the_default_window_runs_no_precheck(self):
        with mock.patch.object(flow_metrics, "refuse_if_range_exceeds_budget") as precheck:
            self.assertEqual(self.get("metrics/cycle-time/?days=90").status_code, 200)
            self.assertEqual(self.get("metrics/cycle-time/").status_code, 200)
            precheck.assert_not_called()
            self.assertEqual(self.get("metrics/cycle-time/?days=91").status_code, 200)
            precheck.assert_called_once()
