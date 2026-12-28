"""An analytics request whose client disconnects stops and frees its slot (#2846).

``visiban.client_disconnect.ClientDisconnectSignal`` sets the request's event when
the server delivers ``http.disconnect``; the slot's deadline checks read it. The
time limit stays the only bound for a request that has no event.

``SlotSignalTests`` and ``AsgiHandlerTests`` need no database.
``DisconnectedViewTests`` drives ``visiban.asgi.application`` with a real view and
needs PostgreSQL, because the view runs in a worker thread.
"""

import asyncio
import logging
import threading
import time
from contextlib import contextmanager
from types import SimpleNamespace
from unittest import mock

from asgiref.sync import async_to_sync, sync_to_async
from django.core.asgi import get_asgi_application
from django.core.signals import request_finished, request_started
from django.db import close_old_connections, connection
from django.db import connections as _conns
from django.http import HttpResponse
from django.test import Client, SimpleTestCase, TransactionTestCase, override_settings
from django.urls import path

from accounts.models import User
from boards.models import Board, BoardMembership, Column, Swimlane
from boards.services import analytics_admission as admission
from boards.services import flow_metrics
from boards.services.analytics_admission import (
    AnalyticsAbandoned,
    AnalyticsBusy,
    AnalyticsTimedOut,
    Ticket,
    analytics_slot,
)
from visiban import client_disconnect
from visiban.client_disconnect import ClientDisconnectSignal, disconnect_signal

LOGGER = "boards.services.analytics_admission"
# Far above how long any of these takes, far below ANALYTICS_MAX_SECONDS here:
# only the disconnect can end a request inside it.
PROMPT_SECONDS = 20
LIMIT_SECONDS = 600


def _user(pk):
    return SimpleNamespace(pk=pk, is_authenticated=True)


def _idle(test):
    test.assertEqual(admission.occupancy(), (0, 0, {}))


def _signal(event):
    """Give this thread's request ``event`` as its disconnect signal."""
    return mock.patch.object(admission, "disconnect_signal", return_value=event)


def _set_event():
    event = threading.Event()
    event.set()
    return event


@override_settings(ANALYTICS_MAX_CONCURRENT=1, ANALYTICS_MAX_SECONDS=LIMIT_SECONDS)
class SlotSignalTests(SimpleTestCase):
    def tearDown(self):
        _idle(self)

    def test_the_row_loop_stops_once_the_client_has_gone_and_frees_the_slot(self):
        event = threading.Event()
        with _signal(event), self.assertLogs(LOGGER, logging.INFO) as logs:
            with self.assertRaises(AnalyticsAbandoned):
                with analytics_slot(_user(1), board_id=1, endpoint="test") as ticket:
                    ticket.count_rows(admission.DEADLINE_CHECK_ROWS, held=True)
                    event.set()
                    ticket.count_rows(admission.DEADLINE_CHECK_ROWS, held=True)
                    self.fail("rows read after the client left")
        self.assertIn("outcome=disconnected", logs.output[-1])
        # Closing a page is not a fault: never a WARNING to alert on.
        self.assertEqual(logs.records[-1].levelname, "INFO")
        _idle(self)
        with analytics_slot(_user(2), board_id=1, endpoint="test", wait=False):
            self.assertEqual(admission.occupancy()[0], 1)

    def test_a_section_check_and_the_end_of_the_body_both_stop_it(self):
        with _signal(_set_event()):
            with self.assertRaises(AnalyticsAbandoned):
                with analytics_slot(_user(1), board_id=1, endpoint="test"):
                    admission.check_deadline()
                    self.fail("section run after the client left")
            with self.assertRaises(AnalyticsAbandoned):
                with analytics_slot(_user(1), board_id=1, endpoint="test"):
                    pass

    def test_with_no_signal_the_time_limit_still_applies(self):
        # Absent input (#1075): no event never means no bound.
        self.assertIsNone(disconnect_signal())
        with analytics_slot(_user(1), board_id=1, endpoint="test") as ticket:
            self.assertIsNone(ticket.gone)
            ticket.check_deadline()
        with mock.patch.object(admission, "time_budget", return_value=0):
            with self.assertRaises(AnalyticsTimedOut):
                with analytics_slot(_user(1), board_id=1, endpoint="test") as ticket:
                    ticket.check_deadline()

    def test_a_signal_that_is_never_set_leaves_the_time_limit(self):
        with _signal(threading.Event()):
            with analytics_slot(_user(1), board_id=1, endpoint="test") as ticket:
                ticket.check_deadline()
            with mock.patch.object(admission, "time_budget", return_value=0):
                with self.assertRaises(AnalyticsTimedOut):
                    with analytics_slot(_user(1), board_id=1, endpoint="test") as ticket:
                        ticket.check_deadline()

    def test_a_ticket_built_without_a_signal_has_none(self):
        self.assertIsNone(Ticket(10, time.monotonic() + 60).gone)

    def test_a_waiting_request_leaves_the_queue_and_gives_its_user_count_back(self):
        event, waiting, raised = threading.Event(), threading.Event(), []

        def wait_for_slot():
            try:
                with _signal(event), analytics_slot(_user(2), board_id=1, endpoint="test", wait=True):
                    self.fail("admitted while the slot was held")
            except AnalyticsAbandoned as exc:
                raised.append(exc)
            finally:
                _conns.close_all()

        with mock.patch.object(admission, "_on_wait", waiting.set), \
                mock.patch.object(admission, "REST_WAIT_SECONDS", LIMIT_SECONDS), \
                self.assertLogs(LOGGER, logging.INFO) as logs, \
                analytics_slot(_user(1), board_id=1, endpoint="test"):
            thread = threading.Thread(target=wait_for_slot)
            thread.start()
            self.assertTrue(waiting.wait(PROMPT_SECONDS))
            event.set()
            thread.join(PROMPT_SECONDS)
            self.assertFalse(thread.is_alive())
            # The holder is untouched: only the waiter's own counts are gone.
            self.assertEqual(admission.occupancy(), (1, 0, {1: 1}))
        self.assertEqual(len(raised), 1)
        self.assertIn("user_id=2 board_id=1 endpoint=test movements=0", logs.output[0])
        self.assertIn("outcome=disconnected", logs.output[0])

    def test_a_waiter_that_leaves_does_not_keep_the_slot_from_the_next_one(self):
        # Both wait; the holder leaves at the moment one waiter's client does.
        # Whichever is woken, the one still wanted is admitted.
        event, both, served = threading.Event(), threading.Semaphore(0), []

        def request(pk, signal):
            try:
                with analytics_slot(_user(pk), board_id=1, endpoint="test", wait=True) as ticket:
                    ticket.check_deadline()
                    served.append(pk)
            except (AnalyticsAbandoned, AnalyticsBusy):
                pass
            finally:
                _conns.close_all()

        signals = threading.local()
        with mock.patch.object(admission, "disconnect_signal", lambda: getattr(signals, "event", None)), \
                mock.patch.object(admission, "_on_wait", both.release), \
                mock.patch.object(admission, "REST_WAIT_SECONDS", LIMIT_SECONDS):

            def run(pk, signal):
                signals.event = signal
                request(pk, signal)

            threads = [
                threading.Thread(target=run, args=(2, event)),
                threading.Thread(target=run, args=(3, None)),
            ]
            with analytics_slot(_user(1), board_id=1, endpoint="test"):
                for thread in threads:
                    thread.start()
                    self.assertTrue(both.acquire(timeout=PROMPT_SECONDS))
                event.set()
            for thread in threads:
                thread.join(PROMPT_SECONDS)
                self.assertFalse(thread.is_alive())
        self.assertEqual(served, [3])


class ClientDisconnectSignalTests(SimpleTestCase):
    def _run(self, messages, scope=None):
        seen = []

        async def app(scope, receive, send):
            seen.append(disconnect_signal())
            seen.append(await sync_to_async(disconnect_signal)())
            for _ in messages:
                await receive()
                seen.append(seen[0] is not None and seen[0].is_set())

        queue = list(messages)

        async def receive():
            return queue.pop(0)

        async def run():
            await ClientDisconnectSignal(app)(scope or {"type": "http"}, receive, None)
            # The request's event does not outlive it.
            self.assertIsNone(disconnect_signal())

        async_to_sync(run)()
        return seen

    def test_the_event_is_set_by_a_disconnect_and_by_nothing_else(self):
        outer, in_thread, *states = self._run([{"type": "http.request"}, {"type": "http.disconnect"}])
        self.assertIs(outer, in_thread)
        self.assertEqual(states, [False, True])

    def test_each_request_has_its_own_event(self):
        first = self._run([{"type": "http.disconnect"}])[0]
        second = self._run([{"type": "http.request"}])[0]
        self.assertIsNot(first, second)
        self.assertEqual((first.is_set(), second.is_set()), (True, False))

    def test_another_scope_type_passes_through_with_no_event(self):
        self.assertEqual(self._run([], scope={"type": "lifespan"}), [None, None])

    def test_the_asgi_app_gives_django_requests_a_disconnect_signal(self):
        from visiban import asgi

        http = asgi.application.application_mapping["http"]
        self.assertIsInstance(getattr(http, "django_app", http), ClientDisconnectSignal)


class _Request:
    """One HTTP request to an ASGI app, whose client can leave while it runs."""

    def __init__(self, app, url, headers=()):
        self.app = app
        self.scope = {
            "type": "http", "http_version": "1.1", "method": "GET", "scheme": "http", "path": url,
            "raw_path": url.encode(), "query_string": b"", "root_path": "", "asgi": {"version": "3.0"},
            "headers": [(b"host", b"testserver"), *headers], "client": ("127.0.0.1", 1), "server": ("testserver", 80),
        }

    async def leave_once(self, inside):
        """Send the request, disconnect once ``inside`` is set, and wait for the slot to be free.

        The slot is what is watched, not the app's task: the task can end
        while its worker thread still holds the slot. Returns the seconds
        from the disconnect until it was free.
        """
        queue, sent = asyncio.Queue(), []
        queue.put_nowait({"type": "http.request", "body": b"", "more_body": False})

        async def send(message):
            sent.append(message)

        task = asyncio.ensure_future(self.app(self.scope, queue.get, send))
        give_up = time.monotonic() + PROMPT_SECONDS
        while not inside.is_set():
            if task.done():
                await task  # its own error, if it raised one
            if task.done() or time.monotonic() > give_up:
                raise AssertionError(f"the view never started its work: {sent[:1]}")
            await asyncio.sleep(0.01)
        left = time.monotonic()
        queue.put_nowait({"type": "http.disconnect"})
        while admission.occupancy() != (0, 0, {}) and time.monotonic() - left < PROMPT_SECONDS:
            await asyncio.sleep(0.01)
        freed = time.monotonic() - left
        await task
        assert not sent, "a response was written to a client that had gone"
        return freed


@contextmanager
def _receivers(*, off=(), on=()):
    """Swap request signal receivers, given as ``(signal, receiver)``, for one test."""
    for signal, receiver in off:
        signal.disconnect(receiver)
    for signal, receiver in on:
        signal.connect(receiver)
    try:
        yield
    finally:
        for signal, receiver in on:
            signal.disconnect(receiver)
        for signal, receiver in off:
            signal.connect(receiver)


def _close_worker_connections(**kwargs):
    # Runs in the request's own worker thread, after its view has ended.
    _conns.close_all()


# Set by _working_view once it holds the slot.
_inside = threading.Event()


def _working_view(request):
    """A sync view that works in the slot until something stops it."""
    with analytics_slot(_user(1), board_id=1, endpoint="test") as ticket:
        _inside.set()
        stop = time.monotonic() + PROMPT_SECONDS * 2
        while time.monotonic() < stop:
            ticket.count_rows(1, held=False)
    return HttpResponse("done")


urlpatterns = [path("work/", _working_view)]


@override_settings(
    ROOT_URLCONF=__name__, MIDDLEWARE=[], ANALYTICS_MAX_CONCURRENT=1, ANALYTICS_MAX_SECONDS=LIMIT_SECONDS,
    ANALYTICS_MAX_MOVEMENTS=10**12,
)
class AsgiHandlerTests(SimpleTestCase):
    """Through Django's own ASGI handler and its worker thread, with no database."""

    def test_an_abandoned_request_frees_its_slot_before_the_time_limit(self):
        _inside.clear()
        app = ClientDisconnectSignal(get_asgi_application())
        # No database here, so nothing may look at a connection. asyncio.run
        # and not async_to_sync, which would run the view on this thread.
        db_receivers = [(request_started, close_old_connections), (request_finished, close_old_connections)]
        with _receivers(off=db_receivers), self.assertLogs(LOGGER, logging.INFO) as logs:
            freed = asyncio.run(_Request(app, "/work/").leave_once(_inside))
        self.assertLess(freed, PROMPT_SECONDS)
        self.assertIn("outcome=disconnected", logs.output[-1])
        _idle(self)


@override_settings(ANALYTICS_MAX_CONCURRENT=1, ANALYTICS_MAX_SECONDS=LIMIT_SECONDS)
class DisconnectedViewTests(TransactionTestCase):
    """The shipped ASGI application and a real analytics endpoint (PostgreSQL only)."""

    def setUp(self):
        if connection.vendor != "postgresql":
            self.skipTest("a view in a worker thread needs PostgreSQL")
        self.user = User.objects.create_user(username="gone_2846", password="pw")
        self.board = Board.objects.create(name="Gone", owner=self.user)
        BoardMembership.objects.create(board=self.board, user=self.user, role="admin")
        Column.objects.create(board=self.board, name="Doing", position=0)
        Swimlane.objects.create(board=self.board, name="Lane", position=0)

    def test_an_abandoned_overview_frees_its_slot_and_the_next_one_is_served(self):
        from visiban import asgi

        client = Client()
        client.force_login(self.user)
        cookie = "; ".join(f"{name}={morsel.value}" for name, morsel in client.cookies.items())
        inside, signals = threading.Event(), []
        real = flow_metrics.load_cumulative_flow

        def held(*args, **kwargs):
            # Hold the view until its client has gone, then let the load go on:
            # its own first query is what must stop it.
            signals.append(client_disconnect.disconnect_signal())
            inside.set()
            signals[0].wait(PROMPT_SECONDS)
            return real(*args, **kwargs)

        url = f"/api/v1/boards/{self.board.pk}/metrics/overview/"
        with mock.patch.object(flow_metrics, "load_cumulative_flow", held), \
                _receivers(on=[(request_finished, _close_worker_connections)]), \
                self.assertLogs(LOGGER, logging.INFO) as logs:
            request = _Request(asgi.application, url, [(b"cookie", cookie.encode())])
            freed = asyncio.run(request.leave_once(inside))
        self.assertLess(freed, PROMPT_SECONDS)
        self.assertTrue(signals[0].is_set())
        self.assertIn("outcome=disconnected", logs.output[-1])
        _idle(self)
        self.assertEqual(client.get(url).status_code, 200)
