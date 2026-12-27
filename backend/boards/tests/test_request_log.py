"""Request lines carry the method, a route-shaped path, the status and the size.

Driven through the loggers that really write them: Daphne's command line in a
subprocess, ``runserver``'s logger, and Django's own request loggers.
"""
import json
import logging
import os
import re
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from daphne.access import AccessLogGenerator
from daphne.management.commands.runserver import Command as RunserverCommand
from daphne.server import Server
from django.conf import settings
from django.contrib.admindocs.utils import replace_named_groups
from django.core.servers.basehttp import WSGIRequestHandler
from django.http import HttpResponse
from django.middleware.csrf import CsrfViewMiddleware
from django.test import RequestFactory, SimpleTestCase, TestCase, override_settings
from django.urls import URLResolver, get_resolver

import visiban.asgi
from mcp_server.asgi_mount import MCP_BASE_PATH
from visiban import request_log
from visiban.log_format import JsonFormatter
from visiban.request_log import RequestPathFilter, route_shape, shape_text

BACKEND_ROOT = Path(__file__).resolve().parents[2]
PLANTED = "plantedValue-Zq73xw"

# Path as requested -> path as logged.
HTTP_PATHS = {
    f"/api/v1/boards/12/?t={PLANTED}": "/api/v1/boards/12/",
    f"/api/v1/boards/12/cards/{PLANTED}/": "/api/v1/boards/12/cards/*/",
    f"/accounts/google/login/callback/?code={PLANTED}&state={PLANTED}": "/accounts/google/login/callback/",
    f"/media/attachments/{PLANTED}.png?sig={PLANTED}": "/media/attachments/*",
    f"/mcp/?session={PLANTED}": "/mcp/",
    f"/api/v1/boards/12/cards/?q={PLANTED}": "/api/v1/boards/12/cards/",
    f"/no-such-page/{PLANTED}": "/*/*",
}


def _all_routes(patterns, prefix=""):
    for entry in patterns:
        route = prefix + str(entry.pattern)
        if isinstance(entry, URLResolver):
            yield from _all_routes(entry.url_patterns, route)
        else:
            yield route


def planted_routes():
    """Every route of the URLconf as a path, each parameter filled with PLANTED."""
    paths = set()
    for route in _all_routes(get_resolver().url_patterns):
        filled = re.sub(r"<[^<>]+>", PLANTED, replace_named_groups(route))
        paths.add("/" + re.sub(r"\\Z|[\^$?]", "", filled).replace("\\", ""))
    return sorted(paths)


class RouteShapeTests(SimpleTestCase):
    def test_paths(self):
        for path, expected in HTTP_PATHS.items():
            with self.subTest(path=path):
                self.assertEqual(route_shape(path), expected)
                self.assertEqual(route_shape(path.encode()), expected)

    def test_every_route_with_a_parameter_masks_it(self):
        routes = [path for path in planted_routes() if PLANTED in path]
        self.assertGreater(len(routes), 50)
        for path in routes:
            with self.subTest(path=path):
                self.assertNotIn(PLANTED, route_shape(path))

    def test_websocket_words_are_known(self):
        self.assertTrue(visiban.asgi.websocket_urlpatterns)
        self.assertEqual(route_shape(f"/ws/boards/7/?ticket={PLANTED}"), "/ws/boards/7/")
        self.assertEqual(route_shape(f"/ws/groups/7/{PLANTED}"), "/ws/groups/7/*")

    def test_unrouted_words_match_what_serves_them(self):
        self.assertEqual(
            request_log.UNROUTED_SEGMENTS,
            {MCP_BASE_PATH.strip("/"), settings.STATIC_URL.strip("/")},
        )

    def test_unusual_paths(self):
        for path, expected in {
            f"/api/share/%20{PLANTED}": "/api/share/*",
            f"/api%2Fshare%2F{PLANTED}": "/*",
            f"/api/share#{PLANTED}": "/api/share",
            f"http://host.example/api/share/{PLANTED}": "*//*/api/share/*",
            f"/api/{PLANTED}\n/api": "/api/*/api",
            "/" + "9" * 19: "/*",
            "/\u0661\u0662": "/*",
            "/": "/",
            "/x" * 200: "/*" * 20,
        }.items():
            with self.subTest(path=path[:40]):
                self.assertEqual(route_shape(path), expected)

    def test_absent_or_unusable_path_is_a_dash(self):
        for path in (None, "", b"", 7, f"?{PLANTED}", object()):
            with self.subTest(path=path):
                self.assertEqual(route_shape(path), "-")

    def test_a_failure_logs_no_path(self):
        with mock.patch.object(request_log, "known_segments", side_effect=RuntimeError(PLANTED)):
            self.assertEqual(route_shape(f"/api/share/{PLANTED}/"), "-")

    def test_shape_is_stable_when_applied_twice(self):
        for path in HTTP_PATHS:
            self.assertEqual(route_shape(route_shape(path)), route_shape(path))

    def test_text_with_urls(self):
        for text, expected in {
            f"GET /api/share/{PLANTED}/?a=1 HTTP/1.1": "GET /api/share/*/ HTTP/1.1",
            f"from https://app.example:8443/join/{PLANTED}?x={PLANTED} here": "from https://app.example:8443/join/* here",
            f"https://app.example?x={PLANTED}": "https://app.example-",
            f"https://user:{PLANTED}@app.example/": "https://app.example/",
            f"HTTP/{PLANTED}": "HTTP/*",
            'File "/usr/lib/python3/x.py", line 5': 'File "/usr/lib/python3/x.py", line 5',
            "no path here": "no path here",
        }.items():
            with self.subTest(text=text):
                self.assertEqual(shape_text(text), expected)


    def test_a_long_header_value_is_scanned_in_linear_time(self):
        # Backtracking over 200,000 letters would take minutes.
        started = time.monotonic()
        shape_text("a" * 200_000)
        self.assertLess(time.monotonic() - started, 5)

    @override_settings(ROOT_URLCONF="groups.urls")
    def test_the_known_words_follow_the_urlconf(self):
        self.assertEqual(route_shape("/api/health/liveness/"), "/*/*/*/")


class RequestPathFilterTests(SimpleTestCase):
    def _record(self, msg, *args):
        return logging.LogRecord("django.request", logging.WARNING, __file__, 1, msg, args, None)

    def test_a_decoded_path_with_a_space_is_masked_whole(self):
        record = self._record("%s: %s", "Not Found", f"/api/share/a {PLANTED}/")
        self.assertTrue(RequestPathFilter().filter(record))
        self.assertEqual(record.getMessage(), "Not Found: /api/share/*/")

    def test_a_named_argument_is_masked_whole(self):
        record = self._record("%(path)s", {"path": f"/api/share/a {PLANTED}/"})
        RequestPathFilter().filter(record)
        self.assertEqual(record.getMessage(), "/api/share/*/")

    def test_a_traceback_keeps_its_files_and_shapes_the_rest(self):
        record = self._record("%s: %s", "Internal Server Error", f"/api/share/{PLANTED}/")
        try:
            raise ValueError("url: /api/share/" + PLANTED + "?t=" + PLANTED)
        except ValueError:
            record.exc_info = sys.exc_info()
        RequestPathFilter().filter(record)
        text = logging.Formatter().format(record)
        self.assertNotIn(PLANTED, text)
        self.assertIn("ValueError: url: /api/share/*", text)
        self.assertIn(f'File "{__file__}", line ', text)

    def test_a_traceback_that_cannot_be_rendered(self):
        record = self._record("x")
        record.exc_info = ("not", "a", "traceback")
        self.assertTrue(RequestPathFilter().filter(record))
        self.assertEqual(record.exc_text, "Traceback unavailable")

    def test_a_record_that_cannot_be_formatted_is_kept_without_its_text(self):
        record = self._record("%s %s", f"/api/share/{PLANTED}/")
        self.assertTrue(RequestPathFilter().filter(record))
        self.assertEqual(record.getMessage(), "Request log message unavailable")

    def test_a_percent_sign_in_the_message_survives(self):
        record = self._record("100%")
        RequestPathFilter().filter(record)
        self.assertEqual(record.getMessage(), "100%")


class JsonTracebackTests(SimpleTestCase):
    def _format(self):
        try:
            raise ValueError(f"fetch failed for https://example.test/no-such-page/{PLANTED}?q={PLANTED}")
        except ValueError:
            record = logging.LogRecord(
                "some.other.logger", logging.ERROR, __file__, 1, "failed", (), sys.exc_info()
            )
        return JsonFormatter().format(record)

    def test_paths_in_a_traceback_are_route_shaped(self):
        line = self._format()
        self.assertNotIn(PLANTED, line)
        traceback_text = json.loads(line)["traceback"]
        self.assertIn("Traceback (most recent call last)", traceback_text)
        self.assertIn("ValueError: fetch failed for https://example.test/*/*", traceback_text)

    def test_a_shaping_failure_leaves_the_traceback_out(self):
        with mock.patch.object(request_log, "shape_text", side_effect=RuntimeError):
            line = self._format()
        self.assertNotIn(PLANTED, line)
        entry = json.loads(line)
        self.assertNotIn("traceback", entry)
        self.assertEqual(entry["exc_type"], "builtins.ValueError")
        self.assertEqual(entry["message"], "failed")


class InstallTests(SimpleTestCase):
    def test_install_is_idempotent(self):
        before = Server.log_action
        request_log.install()
        self.assertIs(Server.log_action, before)
        for name in request_log.REQUEST_LOGGERS:
            filters = [f for f in logging.getLogger(name).filters if isinstance(f, RequestPathFilter)]
            self.assertEqual(len(filters), 1, name)

    def _log(self, action_logger, *call):
        server = SimpleNamespace(action_logger=action_logger)
        Server.log_action(server, *call)

    def test_an_action_without_a_path_is_still_logged(self):
        stream = mock.Mock()
        self._log(
            AccessLogGenerator(stream), "http", "complete",
            {"client": "192.0.2.1:5", "method": "GET", "status": 200, "size": 3},
        )
        line = stream.write.call_args.args[0]
        self.assertIn('"GET -" 200 3', line)

    def test_an_unknown_detail_is_not_passed_on(self):
        action_logger = mock.Mock()
        self._log(action_logger, "http", "complete", {"path": "/", "referer": PLANTED})
        action_logger.assert_called_once_with("http", "complete", {"path": "/"})

    def test_no_action_logger(self):
        self._log(None, "http", "complete", {"path": "/"})

    def test_runserver_lines(self):
        details = {
            "path": f"/api/share/{PLANTED}/?t={PLANTED}", "status": 404, "method": "GET",
            "client": "192.0.2.1:5", "time_taken": 0.1, "size": 3,
        }
        command = RunserverCommand()
        with self.assertLogs("django.channels.server", "INFO") as logs:
            self._log(command.log_action, "http", "complete", details)
            for action in ("connecting", "connected", "rejected", "disconnected"):
                self._log(command.log_action, "websocket", action,
                          {"path": f"/ws/boards/7/?ticket={PLANTED}", "client": "192.0.2.1:5"})
        output = "\n".join(logs.output)
        self.assertNotIn(PLANTED, output)
        self.assertIn("HTTP GET /api/share/*/ 404 [0.10, 192.0.2.1:5]", output)
        self.assertEqual(output.count("/ws/boards/7/ [192.0.2.1:5]"), 4)


class DjangoLoggerTests(TestCase):
    def test_not_found_line(self):
        for path in (f"/api/share/{PLANTED}/", f"/api/v1/boards/join/{PLANTED}/", f"/{PLANTED}"):
            with self.subTest(path=path), self.assertLogs("django.request", "WARNING") as logs:
                response = self.client.get(path, {"t": PLANTED})
            self.assertGreaterEqual(response.status_code, 400)
            self.assertNotIn(PLANTED, "\n".join(logs.output))
            self.assertIn(route_shape(path), "\n".join(logs.output))

    def test_csrf_line_with_a_referer(self):
        request = RequestFactory().post(
            f"/accounts/password/reset/key/4f-{PLANTED}/", secure=True,
            HTTP_REFERER=f"https://other.example/reset-password/4f/{PLANTED}?x={PLANTED}",
        )
        with self.assertLogs("django.security.csrf", "WARNING") as logs:
            response = CsrfViewMiddleware(lambda r: HttpResponse()).process_view(request, None, (), {})
        self.assertEqual(response.status_code, 403)
        self.assertNotIn(PLANTED, logs.output[0])
        self.assertIn("https://other.example/", logs.output[0])
        self.assertIn("/accounts/password/reset/key/*/", logs.output[0])

    def test_wsgi_development_server_line(self):
        handler = WSGIRequestHandler.__new__(WSGIRequestHandler)
        handler.request, handler.close_connection = None, True
        with self.assertLogs("django.server", "INFO") as logs:
            handler.log_message('"%s" %s %s', f"GET /api/share/{PLANTED}/?t={PLANTED} HTTP/1.1", "200", "12")
        self.assertIn('"GET /api/share/*/ HTTP/1.1" 200 12', logs.output[0])


class DaphneProcessTests(SimpleTestCase):
    """The real command line, over real sockets, read back from its real output."""

    def _start(self, *flags):
        output = tempfile.NamedTemporaryFile("w+", suffix=".log")
        self.addCleanup(output.close)
        process = subprocess.Popen(
            [sys.executable, "-m", "daphne", "-b", "127.0.0.1", "-p", "0",
             "--application-close-timeout", "1", *flags,
             "boards.tests.request_log_app:application"],
            cwd=BACKEND_ROOT, stdout=output, stderr=subprocess.STDOUT,
            env={**os.environ, "PYTHONUNBUFFERED": "1", "DEBUG": "true"},
        )
        self.addCleanup(process.wait, 20)
        self.addCleanup(process.kill)
        self.output = output.name
        match = self._wait_for(r"Listening on TCP address 127\.0\.0\.1:(\d+)", process)
        return int(match[1])

    def _text(self):
        return Path(self.output).read_text(errors="replace")

    def _wait_for(self, pattern, process=None, timeout=60):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            match = re.search(pattern, self._text())
            if match:
                return match
            if process is not None and process.poll() is not None:
                break
            time.sleep(0.05)
        self.fail(f"{pattern!r} never appeared in:\n{self._text()[-4000:]}")

    def _send(self, port, path, *headers, read=True):
        with socket.create_connection(("127.0.0.1", port), timeout=20) as conn:
            lines = [f"GET {path} HTTP/1.1", f"Host: 127.0.0.1:{port}",
                     f"Referer: https://app.example/share/{PLANTED}", *headers]
            conn.sendall(("\r\n".join(lines) + "\r\n\r\n").encode())
            return conn.recv(65536).decode("latin-1") if read else ""

    def _exercise(self, *flags):
        port = self._start(*flags)
        for path in HTTP_PATHS:
            self.assertIn("418", self._send(port, path, "Connection: close"))
        upgrade = ("Upgrade: websocket", "Connection: Upgrade", "Sec-WebSocket-Version: 13",
                   "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==")
        self.assertIn("101", self._send(port, f"/ws/boards/7/?ticket={PLANTED}", *upgrade))
        self.assertIn("403", self._send(port, f"/ws/groups/8/?ticket={PLANTED}", *upgrade))
        self._send(port, f"/api/share/{PLANTED}/?hold=1&t={PLANTED}", read=False)
        self._wait_for("took too long to shut down")
        self._wait_for("WSDISCONNECT")
        return self._text()

    def _assert_lines(self, text):
        self.assertNotIn(PLANTED, text)
        for shaped in HTTP_PATHS.values():
            self.assertRegex(text, rf'"GET {re.escape(shaped)}" 418 15\n')
        for line in ("WSCONNECTING /ws/boards/7/", "WSCONNECT /ws/boards/7/", "WSDISCONNECT /ws/boards/7/",
                     "WSREJECT /ws/groups/8/"):
            self.assertIn(f'"{line}"', text)

    def test_default_flags(self):
        self._assert_lines(self._exercise())

    def test_higher_verbosity(self):
        self._assert_lines(self._exercise("-v", "2"))
