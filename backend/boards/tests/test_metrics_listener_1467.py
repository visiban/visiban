"""The metrics listener: its token guard, its one route, and where it may start (#1467)."""

import http.client
import importlib
import json
import os
import re
import socket
import subprocess
import sys
import threading
from pathlib import Path
from unittest.mock import patch

import pytest
from django.conf import settings
from django.core.exceptions import ImproperlyConfigured
from django.test import SimpleTestCase, override_settings

from visiban import metrics, metrics_listener

from .test_metrics_1467 import _BACKEND_DIR, _pythonpath

TOKEN = "scrape-token-" + "x" * 24
UNUSABLE_TOKENS = {
    "absent": None,
    "blank": "",
    "spaces": " " * 40,
    "short": "short-token",
    "inner whitespace": "scrape token " + "x" * 24,
    "trailing newline": TOKEN + "\n",
    "non-ascii": "é" * 40,
}


class ValidatorTests(SimpleTestCase):
    databases = []

    def test_enabled_without_a_usable_token_refuses(self):
        for name, token in UNUSABLE_TOKENS.items():
            with self.subTest(token=name):
                with self.assertRaises(ImproperlyConfigured) as caught:
                    metrics_listener.validate_token(token, True)
                if token and token.strip():
                    self.assertNotIn(token.strip(), str(caught.exception))

    def test_token_is_ignored_when_off(self):
        self.assertEqual(metrics_listener.validate_token("short", False), "short")

    def test_enabled_parses_strictly(self):
        for text, expected in (("true", True), ("1", True), ("False", False), ("", False)):
            self.assertIs(metrics_listener.parse_enabled(text), expected)
        with self.assertRaises(ImproperlyConfigured):
            metrics_listener.parse_enabled("ture")

    def test_port_range(self):
        self.assertEqual(metrics_listener.parse_port("9500", True), 9500)
        for bad in ("0", "65536", "-1", "", "http", "94.64"):
            with self.subTest(port=bad), self.assertRaises(ImproperlyConfigured):
                metrics_listener.parse_port(bad, True)


class ListenerTests(SimpleTestCase):
    databases = []

    def setUp(self):
        on = override_settings(METRICS_ENABLED=True, METRICS_TOKEN=TOKEN)
        on.enable()
        self.addCleanup(on.disable)
        fresh = patch.object(metrics, "_instruments", None)
        fresh.start()
        self.addCleanup(fresh.stop)
        metrics.install()
        self.server = metrics_listener.MetricsServer(("127.0.0.1", 0))
        thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
        thread.start()
        self.addCleanup(thread.join, 5)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def request(self, method="GET", path="/metrics", authorization=f"Bearer {TOKEN}"):
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=5)
        self.addCleanup(connection.close)
        headers = {} if authorization is None else {"Authorization": authorization}
        connection.request(method, path, headers=headers)
        response = connection.getresponse()
        headers = {k: v for k, v in response.getheaders() if k != "Date"}
        return response.status, headers, response.read()

    def test_scrape(self):
        status, headers, body = self.request()
        self.assertEqual(status, 200)
        self.assertEqual(headers["Content-Type"], "text/plain; version=0.0.4; charset=utf-8")
        self.assertIn(b"visiban_websocket_connections 0.0", body)
        self.assertNotIn(b"_created", body)
        self.assertNotIn(TOKEN.encode(), body)
        self.assertEqual(headers["Server"], "visiban")

    def test_every_auth_failure_gets_the_same_answer(self):
        answers = [
            self.request(authorization=value) for value in (
                None, "", "Bearer", "Bearer ", "Bearer wrong", f"Basic {TOKEN}", TOKEN,
                f"Bearer {TOKEN}x", f"Bearer {TOKEN[:-1]}", f"Bearer  {TOKEN}", "Bearer \xe9\xe9".encode("latin-1"),
            )
        ]
        # The path is not revealed to a caller without the token either.
        answers.append(self.request(path="/other", authorization=None))
        self.assertEqual(answers[0][0], 401)
        self.assertEqual(answers, [answers[0]] * len(answers))

    def test_unusable_configured_token_authorizes_nobody(self):
        for name, token in UNUSABLE_TOKENS.items():
            for sent in (None, "Bearer ", f"Bearer {token}"):
                with self.subTest(token=name, sent=sent is not None):
                    self.assertFalse(metrics_listener.is_authorized(sent, token))
        with override_settings():
            del settings.METRICS_TOKEN
            self.assertEqual(self.request()[0], 401)
        with override_settings(METRICS_TOKEN=""):
            self.assertEqual(self.request(authorization="Bearer ")[0], 401)

    def test_only_get_metrics(self):
        self.assertEqual(self.request(path="/admin/")[0], 404)
        status, _, body = self.request(method="POST")
        self.assertEqual((status, body), (501, b"error\n"))

    def test_a_render_error_is_a_plain_500(self):
        with patch.object(metrics, "render", side_effect=RuntimeError("secret detail")), \
                self.assertLogs("visiban.metrics_listener", "WARNING") as logs:
            status, _, body = self.request()
        self.assertEqual((status, body), (500, b"error\n"))
        self.assertNotIn("secret detail", "".join(logs.output))

    def test_idle_connections_are_capped_and_released(self):
        address = self.server.server_address
        idle = [socket.create_connection(address, timeout=5) for _ in range(metrics_listener.MAX_CONNECTIONS)]
        extra = socket.create_connection(address, timeout=5)
        self.assertEqual(extra.recv(1), b"")  # closed at once, no thread started
        extra.close()
        for connection in idle:
            connection.close()
        for _ in range(200):
            try:
                if self.request()[0] == 200:
                    return
            except (ConnectionError, http.client.HTTPException):
                threading.Event().wait(0.02)
        self.fail("the listener did not recover its connection slots")

    def test_a_trickling_peer_is_cut_at_the_deadline(self):
        # Each byte restarts the socket timeout, so only the deadline can end this.
        with patch.object(metrics_listener, "CONNECTION_DEADLINE_SECONDS", 0.3):
            peer = socket.create_connection(self.server.server_address, timeout=5)
            self.addCleanup(peer.close)
            peer.settimeout(0.05)
            for _ in range(100):
                try:
                    peer.sendall(b"G")
                    if peer.recv(1024) == b"":
                        return
                except TimeoutError:
                    continue
                except OSError:
                    return  # reset by the server
        self.fail("a peer that keeps sending bytes held its connection past the deadline")


class StartTests(SimpleTestCase):
    databases = []

    def setUp(self):
        fresh = patch.object(metrics_listener, "_server", None)
        fresh.start()
        self.addCleanup(fresh.stop)

    def test_absent_settings_mean_off(self):
        for name in ("METRICS_ENABLED", "METRICS_LISTENER_AUTOSTART"):
            with self.subTest(missing=name), patch.object(metrics_listener, "MetricsServer") as server, \
                    override_settings(METRICS_ENABLED=True, METRICS_LISTENER_AUTOSTART=True, METRICS_TOKEN=TOKEN):
                delattr(settings, name)
                self.assertFalse(metrics_listener.start_listener())
                server.assert_not_called()

    @override_settings(METRICS_ENABLED=True, METRICS_LISTENER_AUTOSTART=True, METRICS_TOKEN="", METRICS_PORT=9464)
    def test_no_token_refuses_even_past_settings(self):
        with patch.object(metrics_listener, "MetricsServer") as server, self.assertRaises(ImproperlyConfigured):
            metrics_listener.start_listener()
        server.assert_not_called()

    @override_settings(METRICS_ENABLED=True, METRICS_LISTENER_AUTOSTART=True, METRICS_TOKEN=TOKEN, METRICS_PORT=9464)
    def test_starts_once(self):
        with patch.object(metrics_listener, "MetricsServer") as server:
            self.assertTrue(metrics_listener.start_listener())
            self.assertTrue(metrics_listener.start_listener())
        server.assert_called_once()

    def test_a_port_in_use_refuses_to_start(self):
        with socket.socket() as taken:
            taken.bind(("0.0.0.0", 0))  # nosec B104 - the address the listener binds, on a free port
            taken.listen()
            with override_settings(METRICS_ENABLED=True, METRICS_LISTENER_AUTOSTART=True,
                                   METRICS_TOKEN=TOKEN, METRICS_PORT=taken.getsockname()[1]):
                with self.assertRaisesMessage(ImproperlyConfigured, "METRICS_PORT"):
                    metrics_listener.start_listener()

    def test_reloading_asgi_in_tests_binds_nothing(self):
        from visiban import asgi

        self.assertFalse(settings.METRICS_LISTENER_AUTOSTART)
        with override_settings(METRICS_ENABLED=True, METRICS_TOKEN=TOKEN), \
                patch.object(metrics, "_instruments", None), \
                patch.object(metrics_listener, "MetricsServer") as server:
            importlib.reload(asgi)
            websocket = asgi.application.application_mapping["websocket"]
        importlib.reload(asgi)
        server.assert_not_called()
        self.assertIsInstance(websocket, metrics._WebSocketMetrics)


_SERVER_SCRIPT = """\
import asyncio, http.client, json, os
import visiban.asgi as a
from asgiref.testing import ApplicationCommunicator

async def get(path):
    c = ApplicationCommunicator(a.application, {
        "type": "http", "method": "GET", "path": path, "query_string": b"", "http_version": "1.1",
        "headers": [(b"host", b"localhost")], "client": ("127.0.0.1", 1), "server": ("localhost", 80)})
    await c.send_input({"type": "http.request", "body": b""})
    return (await c.receive_output(10))["status"]

status = asyncio.run(get("/api/health/liveness/"))
c = http.client.HTTPConnection("127.0.0.1", int(os.environ["METRICS_PORT"]), timeout=5)
c.request("GET", "/metrics", headers={"Authorization": "Bearer " + os.environ["METRICS_TOKEN"]})
r = c.getresponse()
print(json.dumps({"app": status, "scrape": r.status, "body": r.read().decode()}))
"""


def _server_process(**extra):
    env = {
        "PATH": os.environ.get("PATH", ""), "PYTHONPATH": _pythonpath(), "DEBUG": "true",
        "DJANGO_SECRET_KEY": "test-secret-key-not-change-me-in-production",
        "DATABASE_URL": "sqlite:///dev.db", "MCP_SERVER_ENABLED": "false", **extra,
    }
    return subprocess.run([sys.executable, "-c", _SERVER_SCRIPT], env=env, cwd=_BACKEND_DIR,
                          capture_output=True, text=True, timeout=120)


class ServerProcessTests(SimpleTestCase):
    """visiban.asgi loaded the way daphne loads it."""

    databases = []

    def test_enabled_serves_the_applications_own_counters(self):
        with socket.socket() as probe:
            probe.bind(("0.0.0.0", 0))  # nosec B104 - the address the listener binds, on a free port
            port = probe.getsockname()[1]
        result = _server_process(METRICS_ENABLED="true", METRICS_TOKEN=TOKEN, METRICS_PORT=str(port))
        self.assertEqual(result.returncode, 0, result.stderr)
        answer = json.loads(result.stdout.splitlines()[-1])
        self.assertEqual((answer["app"], answer["scrape"]), (200, 200))
        self.assertIn(
            'visiban_http_requests_total{code="200",method="GET",route="api/health/liveness/"} 1.0',
            answer["body"],
        )

    def test_a_kubernetes_service_named_metrics_does_not_stop_a_default_install(self):
        # What the kubelet injects for a Service called "metrics" in the namespace.
        result = subprocess.run(
            [sys.executable, "-c", "import visiban.asgi; from django.conf import settings; print(settings.METRICS_PORT)"],
            cwd=_BACKEND_DIR, capture_output=True, text=True, timeout=120,
            env={"PATH": os.environ.get("PATH", ""), "PYTHONPATH": _pythonpath(), "DEBUG": "true",
                 "DJANGO_SECRET_KEY": "test-secret-key-not-change-me-in-production",
                 "DATABASE_URL": "sqlite:///dev.db", "METRICS_ENABLED": "false",
                 "METRICS_PORT": "tcp://10.0.0.1:80"},
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.splitlines()[-1], "9464")

    def test_bad_settings_refuse_to_start_without_echoing(self):
        for extra in ({"METRICS_TOKEN": ""}, {"METRICS_TOKEN": "sentinel-short"}, {"METRICS_ENABLED": "ture"},
                      {"METRICS_TOKEN": TOKEN, "METRICS_PORT": "70000"}):
            with self.subTest(extra=extra):
                result = _server_process(**{"METRICS_ENABLED": "true", "METRICS_PORT": "9464", **extra})
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("ImproperlyConfigured", result.stderr)
                self.assertNotIn("sentinel-short", result.stderr)


@pytest.mark.repo_files
class PublicProxyTests(SimpleTestCase):
    """No shipped nginx configuration sends /metrics, or the port, to the backend."""

    databases = []

    def test_nginx_never_mentions_the_metrics_listener(self):
        repo = Path(_BACKEND_DIR).parent
        configs = [*(repo / "nginx").glob("*.template"), repo / "helm/visiban/templates/frontend-configmap.yaml"]
        self.assertGreaterEqual(len(configs), 3)
        for config in configs:
            text = config.read_text()
            with self.subTest(config=config.name):
                self.assertNotRegex(text, r"946[45]")
                self.assertIsNone(re.search(r"location[^{]*[\s\"/^]metrics", text))
