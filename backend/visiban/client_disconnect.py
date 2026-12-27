"""Tell a running sync view that its client has gone (#2846).

Django's ASGI handler listens for ``http.disconnect`` while a view runs, but a
sync view runs in a worker thread that cannot be cancelled from the event loop:
the handler stops waiting for it and the thread runs on to its end. The view can
only stop itself, so it needs something to look at.

``ClientDisconnectSignal`` wraps the Django HTTP app and gives each request a
``threading.Event``, set when the server delivers ``http.disconnect``. The event
travels in a context variable, which asgiref copies into the worker thread.
Setting it interrupts nothing: only code that asks (the analytics slot,
``boards.services.analytics_admission``, and the board export's row reader,
``boards.views.import_export._iter_export_rows``) ends early, at its own check
points. Both only read. A write never asks, so a change is saved whole or not
at all.

The server also cancels a request some seconds after its client has gone
(daphne's ``--application-close-timeout``, 10 s). The wrapper then ends for the
server at once and lets the request finish on its own (#3447), so its sync work
and what follows it (``on_commit`` callbacks, the ``request_finished`` receivers
or the MCP mount's own close, which give the database connection back) run in
the usual order. A server shutdown does not wait on the event loop for such a
request.

Both HTTP apps are wrapped: Django in ``visiban.asgi`` and the MCP server in
``mcp_server.asgi_mount.mount_mcp_server``. MCP takes ``signal=False``: its
requests finish on their own in the same way, but have no signal. The Streamable
HTTP transport (MCP spec rev 2025-03-26) says a dropped connection is not to be
read as a canceled call, so an MCP tool keeps its other limits and does not
stop early.
"""
import asyncio
import collections
import contextvars
import logging
import threading

logger = logging.getLogger(__name__)

_signal: contextvars.ContextVar[threading.Event | None] = contextvars.ContextVar(
    "client_disconnect_signal", default=None,
)

# Requests still finishing after the server let go of them. The event loop holds
# only weak references to its tasks, so something has to keep these alive.
_finishing: set[asyncio.Task] = set()


def _finished(request):
    """Forget a request that finished on its own, and log its error if it had one.

    Nothing awaits it any more, so its error would otherwise be lost.
    """
    _finishing.discard(request)
    if not request.cancelled() and request.exception() is not None:
        logger.error("Request failed after its client disconnected", exc_info=request.exception())


def disconnect_signal():
    """The running request's event, or ``None`` when nothing can signal it.

    ``None`` is the test client, a management command, WSGI and MCP. It means
    "never known to have disconnected", so a caller must have another bound
    of its own and must not treat it as permission to run without one.
    """
    return _signal.get()


class _Messages:
    """One request's messages from the server, which can also be read ahead."""

    def __init__(self, receive):
        self.gone = threading.Event()
        self._receive = receive
        self._ahead = collections.deque()
        self._app_is_waiting = False

    def _note(self, message):
        if message["type"] == "http.disconnect":
            self.gone.set()

    async def receive(self):
        """The app's ``receive``."""
        if self._ahead:
            return self._ahead.popleft()
        self._app_is_waiting = True
        try:
            message = await self._receive()
        finally:
            self._app_is_waiting = False
        self._note(message)
        return message

    def client_has_left(self):
        """Whether the server has reported a disconnect, read by the app or not.

        An app that has not read its body yet has not seen a disconnect that
        comes after it. So this reads what has already been delivered, without
        waiting, and keeps it for the app. While the app itself waits for a
        message, the next one is left to it.
        """
        while not self.gone.is_set() and not self._app_is_waiting:
            # Stepped by hand and not awaited: the caller is handling a
            # cancellation, and a second one must not land in the middle of this.
            reading = self._receive().__await__()
            try:
                next(reading)
            except StopIteration as delivered:
                self._ahead.append(delivered.value)
                self._note(delivered.value)
            else:
                reading.close()
                break
        return self.gone.is_set()


class ClientDisconnectSignal:
    """ASGI middleware: set the request's event when its client disconnects.

    A request the server cancels after that is left to finish on its own. One
    canceled while its client is still there (a server shutdown) is canceled
    and waited for, as it would be without this wrapper.

    With ``signal=False`` the app is not told: ``disconnect_signal()`` is
    ``None`` in it, and only the second part applies.
    """

    def __init__(self, app, *, signal=True):
        self.app = app
        self.signal = signal

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        messages = _Messages(receive)
        token = _signal.set(messages.gone if self.signal else None)
        try:
            request = asyncio.ensure_future(self.app(scope, messages.receive, send))
            try:
                await asyncio.shield(request)
            except asyncio.CancelledError:
                if request.done():
                    # Canceled just as the app ended: its result or error stands.
                    return request.result()
                if not messages.client_has_left():
                    request.cancel()
                    await request
                    return
                _finishing.add(request)
                request.add_done_callback(_finished)
                raise
        finally:
            _signal.reset(token)
            # An error's traceback holds this frame, and the task holds the error:
            # without this they would keep each other until a garbage collection.
            request = None
