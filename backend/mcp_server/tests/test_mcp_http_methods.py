"""Which ``/mcp`` requests the server answers, and that none of them idles.

The server is stateless and has no server-initiated messages, so it offers no
standalone event stream (``GET``), no session to end (``DELETE``) and no
``subscriptions/listen`` stream. Authentication is replaced, so no database is
needed.
"""
import pytest
from django.conf import settings

if not settings.MCP_SERVER_ENABLED:  # pragma: no cover - exercised only in the flagged CI job
    pytest.skip(
        "MCP server disabled; set MCP_SERVER_ENABLED=true to run these.",
        allow_module_level=True,
    )

import asyncio
import json
import types
from unittest import mock

from django.test import SimpleTestCase

from mcp_server import asgi_mount, auth
from mcp_server.tests.test_mcp import _unreachable_django

# Seconds. An answered request returns at once; only a held-open one takes this long.
_WAIT = 5
_ORIGIN = b"http://localhost:5173"
_MODERN_VERSION = "2026-07-28"

_CALLER = types.SimpleNamespace(
    user=types.SimpleNamespace(pk=1, is_authenticated=True), scopes=["mcp:read"], pk=1,
)


class _McpExchangeTestCase(SimpleTestCase):
    def _exchange(self, method, *, path="/mcp", payload=None, headers=(), authorized=True):
        """Send one request through the mounted app; return (status, headers, body).

        ``status`` is ``None`` when nothing was answered, and the test fails
        when the app has not returned by itself within ``_WAIT``.
        """
        body = b"" if payload is None else json.dumps(payload).encode()
        scope = {
            "type": "http",
            "http_version": "1.1",
            "method": method,
            "scheme": "http",
            "path": path,
            "raw_path": path.encode(),
            "query_string": b"",
            "root_path": "",
            "headers": [
                (b"host", b"localhost"),
                (b"content-type", b"application/json"),
                (b"accept", b"application/json, text/event-stream"),
                *([(b"authorization", b"Bearer x")] if authorized else []),
                *headers,
            ],
            "client": ("127.0.0.1", 1),
            "server": ("localhost", 80),
        }
        sent = []

        async def scenario():
            app = asgi_mount.mount_mcp_server(_unreachable_django)
            queue = asyncio.Queue()
            queue.put_nowait({"type": "http.request", "body": body, "more_body": False})

            async def send(message):
                sent.append(message)

            served = asyncio.ensure_future(app(scope, queue.get, send))
            done, _pending = await asyncio.wait({served}, timeout=_WAIT)
            if not done:
                queue.put_nowait({"type": "http.disconnect"})
                served.cancel()
                await asyncio.wait({served}, timeout=_WAIT)
                return False
            served.result()
            return True

        # Patched here on the test thread, never inside a worker thread.
        with mock.patch.object(auth, "_authenticate_and_authorize", return_value=_CALLER) as self.authenticate, \
                mock.patch.object(auth.preauth_limiter, "blocked", return_value=None):
            finished = asyncio.run(scenario())
        start = next((m for m in sent if m["type"] == "http.response.start"), None)
        self.assertTrue(
            finished,
            f"{method} {path} was still open after {_WAIT}s (status {start and start['status']})",
        )
        response_headers = {k.decode(): v.decode() for k, v in start["headers"]}
        response_body = b"".join(m.get("body", b"") for m in sent if m["type"] == "http.response.body")
        return start["status"], response_headers, response_body


class McpHttpMethodTests(_McpExchangeTestCase):
    def test_methods_other_than_post_are_answered_405(self):
        for method in ("GET", "HEAD", "DELETE", "PUT", "PATCH", "TRACE"):
            for path in ("/mcp", "/mcp/", "/mcp/sse"):
                with self.subTest(method=method, path=path):
                    status, headers, _body = self._exchange(method, path=path)
                    self.assertEqual(status, 405)
                    self.assertEqual(headers["allow"], "POST, OPTIONS")
                    # Answered before any token lookup.
                    self.authenticate.assert_not_called()

    def test_405_does_not_depend_on_a_token(self):
        status, _headers, _body = self._exchange("GET", authorized=False)
        self.assertEqual(status, 405)

    def test_405_carries_cors_headers_for_an_allowed_origin(self):
        status, headers, _body = self._exchange("GET", headers=[(b"origin", _ORIGIN)])
        self.assertEqual(status, 405)
        self.assertEqual(headers["access-control-allow-origin"], _ORIGIN.decode())
        self.assertEqual(headers["vary"], "Origin")

    def test_preflight_is_unchanged(self):
        status, headers, _body = self._exchange(
            "OPTIONS", headers=[(b"origin", _ORIGIN)], authorized=False,
        )
        self.assertEqual(status, 200)
        self.assertEqual(headers["access-control-allow-methods"], "GET, POST, OPTIONS")


class McpPostIsAnsweredTests(_McpExchangeTestCase):
    def _post(self, method, version=None, params=None):
        headers = []
        params = dict(params or {})
        if version is not None:
            headers = [(b"mcp-protocol-version", version.encode()), (b"mcp-method", method.encode())]
            params["_meta"] = {
                "io.modelcontextprotocol/protocolVersion": version,
                "io.modelcontextprotocol/clientCapabilities": {},
                "io.modelcontextprotocol/clientInfo": {"name": "test", "version": "1"},
            }
        return self._exchange(
            "POST",
            payload={"jsonrpc": "2.0", "id": 1, "method": method, "params": params},
            headers=headers,
        )

    def test_subscriptions_listen_is_not_served(self):
        params = {"notifications": {"toolsListChanged": True}}
        for version in (None, _MODERN_VERSION):
            with self.subTest(version=version):
                _status, _headers, body = self._post("subscriptions/listen", version, params)
                self.assertIn(b"-32601", body)  # method not found

    def test_no_list_change_or_subscribe_capability_is_advertised(self):
        status, _headers, body = self._post("server/discover", _MODERN_VERSION)
        self.assertEqual(status, 200, body)
        capabilities = json.loads(body)["result"]["capabilities"]
        for name, capability in capabilities.items():
            with self.subTest(capability=name):
                self.assertFalse((capability or {}).get("listChanged"))
                self.assertFalse((capability or {}).get("subscribe"))

    def test_other_requests_are_answered(self):
        for version in (None, _MODERN_VERSION):
            for method in (
                "ping", "tools/list", "resources/subscribe", "logging/setLevel",
                "notifications/initialized", "no/such/method",
            ):
                with self.subTest(method=method, version=version):
                    self._post(method, version)
