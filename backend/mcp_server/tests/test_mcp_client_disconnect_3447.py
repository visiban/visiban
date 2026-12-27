"""What an ``/mcp`` request does after its client has gone (#3447).

Driven through ``mount_mcp_server`` the way the server drives it: messages
arrive on a queue, and the request's task is cancelled some time after
``http.disconnect``. Authentication and the tool are replaced, so no database is
needed. ``boards/tests/test_client_disconnect_3447.py`` covers the wrapper itself.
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
import threading
import types
from unittest import mock

from asgiref.sync import async_to_sync
from django.test import SimpleTestCase

from mcp_server import asgi_mount, auth, tools
from mcp_server.tests.test_mcp import _unreachable_django
from visiban import client_disconnect
from visiban.client_disconnect import disconnect_signal

# Seconds. A passing run never waits on these: held work gives up after
# HELD_SECONDS, so that a failure is a failed assertion and not a hang.
_WAIT = 20
HELD_SECONDS = 5

_CALLER = types.SimpleNamespace(
    user=types.SimpleNamespace(pk=1, is_authenticated=True), scopes=["mcp:read"], pk=1,
)
_LIST_BOARDS_CALL = json.dumps({
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/call",
    "params": {"name": "list_boards", "arguments": {}},
}).encode()
_SCOPE = {
    "type": "http",
    "http_version": "1.1",
    "method": "POST",
    "scheme": "http",
    "path": "/mcp",
    "raw_path": b"/mcp",
    "query_string": b"",
    "root_path": "",
    "headers": [
        (b"host", b"localhost"),
        (b"authorization", b"Bearer x"),
        (b"content-type", b"application/json"),
        (b"accept", b"application/json, text/event-stream"),
    ],
    "client": ("127.0.0.1", 1),
    "server": ("localhost", 80),
}


async def _on_the_loop():
    return asyncio.get_running_loop()


class McpRequestFinishesOnItsOwnTests(SimpleTestCase):
    def setUp(self):
        super().setUp()
        self.started = threading.Event()
        self.release = threading.Event()
        self.steps = []

    def _held(self, result):
        """Sync work that waits for its release, then uses the server's event loop."""
        def work(*args):
            signal = disconnect_signal()
            self.started.set()
            if not self.release.wait(HELD_SECONDS):
                self.steps.append("gave up")
                return result
            self.steps.append((async_to_sync(_on_the_loop)(), signal))
            return result

        return work

    def _run(self, *, authenticate, list_boards):
        async def scenario():
            app = asgi_mount.mount_mcp_server(_unreachable_django)
            queue = asyncio.Queue()
            queue.put_nowait({"type": "http.request", "body": _LIST_BOARDS_CALL, "more_body": False})

            async def send(message):
                pass

            served = asyncio.ensure_future(app(dict(_SCOPE), queue.get, send))
            loop = asyncio.get_running_loop()
            self.assertTrue(await loop.run_in_executor(None, self.started.wait, _WAIT))
            queue.put_nowait({"type": "http.disconnect"})
            # As the server does: cancel, and look again later.
            while not served.done():
                served.cancel()
                await asyncio.sleep(0)
            self.assertTrue(served.cancelled())
            # Over for the server while the work is still held.
            self.assertEqual((self.steps, closed.call_count), ([], 0))
            finishing = list(client_disconnect._finishing)
            self.assertEqual(len(finishing), 1)
            self.release.set()
            await asyncio.wait_for(asyncio.gather(*finishing), _WAIT)
            return loop

        # Patched here on the test thread, never inside a worker thread.
        with mock.patch.object(auth, "_authenticate_and_authorize", authenticate), \
                mock.patch.object(auth.preauth_limiter, "blocked", return_value=None), \
                mock.patch.object(tools, "list_boards", list_boards), \
                mock.patch.object(asgi_mount, "_close_request_connections") as closed:
            loop = asyncio.run(scenario())
        # The work ran to its end, with the server's loop and no signal to stop at,
        # and the request then closed its connections.
        self.assertEqual(self.steps, [(loop, None)])
        closed.assert_called_once_with()

    def test_a_tool_call_runs_to_its_end(self):
        self._run(authenticate=lambda raw_token: _CALLER, list_boards=self._held([]))

    def test_a_request_still_being_authenticated_runs_on(self):
        # Nothing has read the request's messages yet at this point.
        self._run(authenticate=self._held(_CALLER), list_boards=lambda: [])
