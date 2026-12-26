"""Operational metrics: the counters and what may never appear in them (#1467).

The listener and its token guard are in test_metrics_listener_1467.py.
"""

import asyncio
import json
import os
import subprocess
import sys
from unittest.mock import AsyncMock, MagicMock, patch

from asgiref.sync import async_to_sync
from asgiref.testing import ApplicationCommunicator
from channels.testing import WebsocketCommunicator
from django.core.handlers.asgi import ASGIHandler
from django.test import SimpleTestCase, TransactionTestCase, override_settings

from accounts.models import User
from accounts.tests.ws_helpers import handshake, session_ticket
from boards.broadcast import broadcast_board_event
from boards.models import Board, BoardMembership
from groups.broadcast import broadcast_group_event
# Imported here, with metrics off, so the module's own application stays unwrapped.
from visiban import asgi, metrics

from .test_log_format_1467 import SENTINEL, SENTINEL_PATHS

_BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


class _MetricsOn:
    """Metrics on, with a fresh registry, restored afterwards."""

    def setUp(self):
        super().setUp()
        on = override_settings(METRICS_ENABLED=True, ALLOWED_HOSTS=["testserver"])
        on.enable()
        self.addCleanup(on.disable)
        fresh = patch.object(metrics, "_instruments", None)
        fresh.start()
        self.addCleanup(fresh.stop)
        self.assertTrue(metrics.install())

    def value(self, name, **labels):
        return metrics._instruments.registry.get_sample_value(name, labels)

    def series(self):
        return {
            line.rsplit(" ", 1)[0]
            for line in metrics.render().decode().splitlines()
            if line.startswith("visiban_")
        }


def _http_scope(path="/", method="GET", query=b"", headers=()):
    return {
        "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": method,
        "path": path, "raw_path": path.encode(), "root_path": "", "scheme": "http",
        "query_string": query, "headers": [(b"host", b"testserver"), *headers],
        "client": ("127.0.0.1", 1), "server": ("testserver", 80),
    }


async def _request(app, scope):
    communicator = ApplicationCommunicator(app, scope)
    await communicator.send_input({"type": "http.request", "body": b"", "more_body": False})
    start = await communicator.receive_output(10)
    while (await communicator.receive_output(10)).get("more_body"):
        pass
    await communicator.wait(10)
    return start["status"]


async def _drive(app, scope):
    """Call an ASGI app directly, with a receive that never returns."""
    async def receive():
        await asyncio.Event().wait()

    async def send(message):
        pass

    await app(scope, receive, send)


class HttpMetricsTests(_MetricsOn, TransactionTestCase):
    """Django's real handler and URLconf behind the wrapper."""

    def _app(self):
        return metrics.wrap_http(metrics.build_django_app())

    def test_route_label_is_the_url_pattern(self):
        # Fails if a Django upgrade stops calling the undocumented resolve_request.
        status = async_to_sync(_request)(self._app(), _http_scope("/api/health/liveness/"))
        self.assertEqual(status, 200)
        labels = {"method": "GET", "route": "api/health/liveness/"}
        self.assertEqual(self.value("visiban_http_requests_total", code="200", **labels), 1)
        self.assertEqual(self.value("visiban_http_request_duration_seconds_count", **labels), 1)

    def test_output_labels_the_route_not_the_path(self):
        app = self._app()
        referer = [(b"referer", f"https://testserver/from/{SENTINEL}".encode())]
        for path in SENTINEL_PATHS:
            async_to_sync(_request)(
                app, _http_scope(path, query=f"q={SENTINEL}".encode(), headers=referer),
            )
        output = metrics.render().decode()
        self.assertNotIn(SENTINEL, output)
        self.assertIn('route="api/share/<str:token>/"', output)
        self.assertIn('route="unresolved"', output)

    def test_client_chosen_paths_and_methods_add_one_series(self):
        app = self._app()
        async_to_sync(_request)(app, _http_scope("/nope/first/", method="BREW"))
        before = self.series()

        async def many():
            for i in range(1000):
                await _request(app, _http_scope(f"/nope/{i}/", method=f"BREW{i}"))

        async_to_sync(many)()
        self.assertEqual(self.series(), before)
        self.assertEqual(
            self.value("visiban_http_requests_total", method="OTHER", route="unresolved", code="404"), 1001,
        )

    def test_a_failing_metric_does_not_fail_the_request(self):
        app = self._app()
        with patch.object(metrics._instruments, "requests", None), \
                patch.object(metrics._instruments, "duration", None):
            status = async_to_sync(_request)(app, _http_scope("/api/health/liveness/"))
        self.assertEqual(status, 200)


class HttpOutcomeTests(_MetricsOn, SimpleTestCase):
    databases = []

    def _code(self, app, error=None):
        wrapped = metrics.wrap_http(app)
        if error:
            with self.assertRaises(error):
                async_to_sync(_drive)(wrapped, _http_scope())
        else:
            async_to_sync(_drive)(wrapped, _http_scope())
        return [
            sample.labels["code"]
            for family in metrics._instruments.requests.collect() for sample in family.samples
        ]

    def test_error_before_the_response_is_500(self):
        async def app(scope, receive, send):
            raise ValueError
        self.assertEqual(self._code(app, ValueError), ["500"])

    def test_no_response_is_499(self):
        async def app(scope, receive, send):
            return
        self.assertEqual(self._code(app), ["499"])

    def test_cancellation_is_499_and_propagates(self):
        async def app(scope, receive, send):
            raise asyncio.CancelledError

        async def run():
            try:
                await _drive(metrics.wrap_http(app), _http_scope())
            except asyncio.CancelledError:
                return True
            return False

        self.assertTrue(async_to_sync(run)())
        self.assertEqual(
            self.value("visiban_http_requests_total", method="GET", route="unresolved", code="499"), 1)

    def test_an_error_after_the_response_started_is_counted_once(self):
        async def app(scope, receive, send):
            await send({"type": "http.response.start", "status": 200, "headers": []})
            raise ValueError
        self.assertEqual(self._code(app, ValueError), ["200"])

    def test_mcp_is_one_constant_only_when_mounted(self):
        async def app(scope, receive, send):
            await send({"type": "http.response.start", "status": 401, "headers": []})
        for mounted, route in ((True, "/mcp"), (False, "unresolved")):
            with self.subTest(mounted=mounted), override_settings(MCP_SERVER_ENABLED=mounted):
                async_to_sync(_drive)(metrics.wrap_http(app), _http_scope(f"/mcp/{SENTINEL}"))
                self.assertEqual(
                    self.value("visiban_http_requests_total", method="GET", route=route, code="401"), 1)
        self.assertNotIn(SENTINEL, metrics.render().decode())


class WebSocketMetricsTests(_MetricsOn, SimpleTestCase):
    """The gauge returns to zero however the connection ends."""

    databases = []
    SCOPE = {"type": "websocket", "path": f"/ws/{SENTINEL}/", "query_string": b""}

    def _counts(self):
        return {
            "open": self.value("visiban_websocket_connections"),
            "accepted": self.value("visiban_websocket_handshakes_total", result="accepted"),
            "refused": self.value("visiban_websocket_handshakes_total", result="refused"),
            "errors": self.value("visiban_websocket_errors_total"),
        }

    def _accepting(self, after):
        async def app(scope, receive, send):
            await send({"type": "websocket.accept"})
            self.assertEqual(self.value("visiban_websocket_connections"), 1)
            await after(receive)
        return metrics.wrap_websocket(app)

    def test_normal_close(self):
        async def after(receive):
            return
        async_to_sync(_drive)(self._accepting(after), self.SCOPE)
        self.assertEqual(self._counts(), {"open": 0, "accepted": 1, "refused": 0, "errors": 0})
        self.assertNotIn(SENTINEL, metrics.render().decode())

    def test_exception(self):
        async def after(receive):
            raise ConnectionError
        with self.assertRaises(ConnectionError):
            async_to_sync(_drive)(self._accepting(after), self.SCOPE)
        self.assertEqual(self._counts(), {"open": 0, "accepted": 1, "refused": 0, "errors": 1})

    def test_cancellation(self):
        async def after(receive):
            await receive()

        async def run():
            task = asyncio.ensure_future(_drive(self._accepting(after), self.SCOPE))
            while self.value("visiban_websocket_connections") != 1:
                await asyncio.sleep(0)
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            return task.cancelled()

        self.assertTrue(async_to_sync(run)())
        self.assertEqual(self._counts(), {"open": 0, "accepted": 1, "refused": 0, "errors": 0})

    def test_refusal_before_accept(self):
        async def app(scope, receive, send):
            await send({"type": "websocket.close", "code": 1011})
        async_to_sync(_drive)(metrics.wrap_websocket(app), self.SCOPE)
        self.assertEqual(self._counts(), {"open": 0, "accepted": 0, "refused": 1, "errors": 0})

    def test_a_gauge_that_failed_to_rise_does_not_fall(self):
        async def app(scope, receive, send):
            await send({"type": "websocket.accept"})
        with patch.object(metrics._instruments.ws_connections, "inc", side_effect=RuntimeError):
            async_to_sync(_drive)(metrics.wrap_websocket(app), self.SCOPE)
        self.assertEqual(self._counts()["open"], 0)


class RealWebSocketStackTests(_MetricsOn, TransactionTestCase):
    def test_board_socket_opens_and_closes(self):
        user = User.objects.create_user(username="ws", password="pw")
        board = Board.objects.create(name="B", owner=user)
        BoardMembership.objects.create(board=board, user=user, role=BoardMembership.Role.ADMIN)
        ticket, _expires = session_ticket(user)
        app = metrics.wrap_websocket(asgi.application.application_mapping["websocket"])

        async def run():
            communicator = WebsocketCommunicator(app, f"/ws/boards/{board.pk}/?ticket={ticket}")
            admitted, _ = await handshake(communicator)
            during = self.value("visiban_websocket_connections")
            await communicator.disconnect()
            return admitted, during

        self.assertEqual(async_to_sync(run)(), (True, 1))
        self.assertEqual(self.value("visiban_websocket_connections"), 0)
        self.assertNotIn(ticket, metrics.render().decode())


class ChannelLayerFailureTests(_MetricsOn, SimpleTestCase):
    databases = []

    def setUp(self):
        super().setUp()
        layer = MagicMock()
        layer.group_send = AsyncMock(side_effect=ConnectionError("down"))
        for target in ("boards.broadcast.get_channel_layer", "groups.broadcast.get_channel_layer"):
            p = patch(target, return_value=layer)
            p.start()
            self.addCleanup(p.stop)

    def _send_all(self):
        from boards.broadcast import request_access_recheck

        with self.assertLogs("boards.broadcast", "WARNING"), self.assertLogs("groups.broadcast", "WARNING"):
            broadcast_board_event(1, "card.created", {})
            broadcast_group_event(1, "board.created", {})
            request_access_recheck(board_ids=[1, 2], group_ids=[3])

    def test_each_handler_counts_its_own_kind(self):
        self._send_all()
        counts = {
            kind: self.value("visiban_channel_layer_send_failures_total", kind=kind)
            for kind in metrics.CHANNEL_FAILURE_KINDS
        }
        self.assertEqual(counts, {"board": 1, "group": 1, "recheck": 3})

    def test_a_broken_counter_does_not_break_the_broadcast(self):
        with patch.object(metrics._instruments, "channel_failures", None):
            self._send_all()

    def test_no_op_when_metrics_are_off(self):
        with patch.object(metrics, "_instruments", None):
            self._send_all()


class MetricsOffTests(SimpleTestCase):
    databases = []

    def test_missing_setting_means_off(self):
        from django.conf import settings

        with override_settings(), patch.object(metrics, "_instruments", None):
            del settings.METRICS_ENABLED
            self.assertFalse(metrics.install())
            app = object()
            self.assertIs(metrics.wrap_http(app), app)
            self.assertIs(metrics.wrap_websocket(app), app)
            self.assertIs(type(metrics.build_django_app()), ASGIHandler)

    def test_a_server_process_with_defaults_loads_nothing(self):
        script = (
            "import json, sys, threading\n"
            "import visiban.asgi as a\n"
            "from django.core.handlers.asgi import ASGIHandler\n"
            "http = a.application.application_mapping['http']\n"
            "print(json.dumps({'prometheus': 'prometheus_client' in sys.modules,\n"
            "  'threads': [t.name for t in threading.enumerate() if t.name == 'metrics-listener'],\n"
            "  'plain_handler': type(http.app) is ASGIHandler,\n"
            "  'websocket': type(a.application.application_mapping['websocket']).__name__}))\n"
        )
        result = subprocess.run(
            [sys.executable, "-c", script], cwd=_BACKEND_DIR, capture_output=True, text=True, timeout=120,
            env={"PATH": os.environ.get("PATH", ""), "PYTHONPATH": _pythonpath(), "DEBUG": "true",
                 "DJANGO_SECRET_KEY": "test-secret-key-not-change-me-in-production",
                 "DATABASE_URL": "sqlite:///dev.db", "MCP_SERVER_ENABLED": "false",
                 "METRICS_ENABLED": "false"},
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout.splitlines()[-1]), {
            "prometheus": False, "threads": [], "plain_handler": True,
            "websocket": "OptionalOriginValidator",
        })


def _pythonpath():
    return os.pathsep.join(p for p in (_BACKEND_DIR, os.environ.get("PYTHONPATH", "")) if p)
