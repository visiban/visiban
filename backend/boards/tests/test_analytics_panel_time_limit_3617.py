"""Extension panels run in the summary's remaining time and never fail its core data (#3617).

The clock is moved, not waited for: a panel that "takes too long" puts the slot
ticket's deadline in the past, as real time passing would.
"""

import threading
import time
from unittest import mock, skipUnless

from django.db import connection
from django.test import TransactionTestCase, override_settings
from rest_framework.test import APIClient

from boards import hooks
from boards.services import analytics_admission as admission
from boards.services import flow_metrics
from boards.services.analytics_admission import AnalyticsAbandoned, AnalyticsTimedOut, Ticket
from boards.tests.test_flow_metrics import FlowFixture

LOGGER = "boards.views.analytics"


def _panel(panel_id):
    return {"id": panel_id, "title": panel_id, "type": "stats", "data": {"items": [{"label": "A", "value": 1}]}}


def _use_up_the_time():
    admission.active_ticket().deadline = time.monotonic() - 1


class PanelTimeLimitTests(FlowFixture):
    def setUp(self):
        super().setUp()
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.calls = []
        patcher = mock.patch.object(hooks, "ANALYTICS_EXTENSIONS", [])
        self.panels = patcher.start()
        self.addCleanup(patcher.stop)

    def tearDown(self):
        self.assertEqual(admission.occupancy(), (0, 0, {}))  # the slot is always given back
        super().tearDown()

    def add(self, name, body=None):
        def panel(board, request):
            self.calls.append(name)
            if body is not None:
                body()
            return _panel(name)

        panel.__qualname__ = name
        self.panels.append(panel)

    def get(self):
        return self.client.get(f"/api/v1/boards/{self.board.pk}/summary/")

    def assertCoreAndPanels(self, resp, panel_ids):
        self.assertEqual(resp.status_code, 200, resp.content)
        body = resp.json()
        self.assertEqual({s["id"] for s in body["swimlanes"]}, set(self.board.swimlanes.values_list("pk", flat=True)))
        self.assertEqual([p["id"] for p in body["extension_panels"]], panel_ids)

    def test_a_panel_past_the_deadline_is_dropped_and_later_ones_are_not_called(self):
        self.add("quick")
        self.add("slow", _use_up_the_time)
        self.add("later")
        with self.assertLogs(LOGGER, "WARNING") as logs:
            resp = self.get()
        self.assertCoreAndPanels(resp, ["quick"])
        self.assertEqual(self.calls, ["quick", "slow"])
        self.assertEqual(len(logs.output), 2)
        for name, line in zip(("slow", "later"), logs.output):
            self.assertIn(f".{name} dropped (time limit)", line)

    def test_a_query_or_deadline_check_past_the_deadline_drops_only_the_panel(self):
        for name, stop in (("query", lambda: self.board.cards.count()), ("check", admission.check_deadline)):
            with self.subTest(name):
                self.panels.clear()

                def body(stop=stop):
                    _use_up_the_time()
                    stop()
                    self.fail("the panel ran on past the deadline")

                self.add(name, body)
                with self.assertLogs(LOGGER, "WARNING") as logs:
                    resp = self.get()
                self.assertCoreAndPanels(resp, [])
                self.assertIn("dropped (time limit)", logs.output[0])

    def test_panels_inside_the_limit_are_all_returned(self):
        self.add("one")
        self.add("two")
        with self.assertNoLogs(LOGGER, "WARNING"):
            self.assertCoreAndPanels(self.get(), ["one", "two"])

    def test_core_data_past_the_deadline_is_refused_and_no_panel_is_called(self):
        real = flow_metrics.swimlane_completion_rollup

        def slow_core(*args, **kwargs):
            result = real(*args, **kwargs)
            _use_up_the_time()
            return result

        self.add("panel")
        with mock.patch.object(flow_metrics, "swimlane_completion_rollup", slow_core):
            resp = self.get()
        self.assertEqual((resp.status_code, resp.json()["code"]), (503, "analytics_timeout"))
        self.assertEqual(self.calls, [])

    def test_a_client_that_left_during_a_panel_still_ends_the_request(self):
        def leave():
            ticket = admission.active_ticket()
            ticket.gone = threading.Event()
            ticket.gone.set()

        self.add("left", leave)
        self.add("later")
        with self.assertNoLogs(LOGGER, "WARNING"):
            self.assertEqual(self.get().status_code, AnalyticsAbandoned.status_code)
        self.assertEqual(self.calls, ["left"])


class AllowFinishTests(FlowFixture):
    def test_it_leaves_a_short_time_and_never_shortens_the_deadline(self):
        spent = Ticket(10, time.monotonic() - 1)
        with self.assertRaises(AnalyticsTimedOut):
            spent.check_deadline()
        spent.allow_finish()
        spent.check_deadline()
        self.assertLessEqual(spent.remaining(), admission.FINISH_SECONDS)
        later = time.monotonic() + 100
        ample = Ticket(10, later)
        ample.allow_finish()
        self.assertEqual(ample.deadline, later)

    def test_the_slot_wait_the_default_limit_and_the_finish_fit_a_proxy_timeout(self):
        from visiban.analytics_limits import DEFAULT_ANALYTICS_MAX_SECONDS

        self.assertLess(admission.REST_WAIT_SECONDS + DEFAULT_ANALYTICS_MAX_SECONDS + admission.FINISH_SECONDS, 60)


@skipUnless(connection.vendor == "postgresql", "statement_timeout is PostgreSQL")
@override_settings(ANALYTICS_MAX_SECONDS=2)
class PanelStatementTimeoutTests(TransactionTestCase):
    def test_a_long_statement_in_a_panel_is_canceled_and_the_core_data_sent(self):
        from boards.models import Board, Swimlane
        from accounts.models import User

        user = User.objects.create_user(username="panel-3617", password="pw")
        board = Board.objects.create(name="B", owner=user)
        Swimlane.objects.create(board=board, name="Lane", position=0)
        client = APIClient()
        client.force_authenticate(user)

        def slow(board, request):
            with connection.cursor() as cursor:
                cursor.execute("SELECT pg_sleep(30)")

        with mock.patch.object(hooks, "ANALYTICS_EXTENSIONS", [slow]), self.assertLogs(LOGGER, "WARNING") as logs:
            resp = client.get(f"/api/v1/boards/{board.pk}/summary/")
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual((len(resp.json()["swimlanes"]), resp.json()["extension_panels"]), (1, []))
        self.assertIn("dropped (", logs.output[0])
        self.assertEqual(admission.occupancy(), (0, 0, {}))
