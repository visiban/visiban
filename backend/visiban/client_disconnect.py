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
server at once and lets the request finish on its own (#3447), so its view, its
``on_commit`` callbacks and its ``request_finished`` receivers, which give the
database connection back, run in the usual order. A server shutdown does not
wait on the event loop for such a request.

Only the Django app is wrapped, not ``/mcp`` beside it: the Streamable HTTP
transport (MCP spec rev 2025-03-26) says a dropped connection is not to be
read as a cancelled call, so an MCP tool has no signal and keeps its other
limits.
"""
import asyncio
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


class ClientDisconnectSignal:
    """ASGI middleware: set the request's event when its client disconnects.

    A request the server cancels after that is left to finish on its own. One
    cancelled while its client is still there (a server shutdown) is cancelled
    and waited for, as it would be without this wrapper.
    """

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        gone = threading.Event()

        async def receive_and_signal():
            message = await receive()
            if message["type"] == "http.disconnect":
                gone.set()
            return message

        token = _signal.set(gone)
        try:
            request = asyncio.ensure_future(self.app(scope, receive_and_signal, send))
            try:
                await asyncio.shield(request)
            except asyncio.CancelledError:
                if request.done():
                    raise
                if not gone.is_set():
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
