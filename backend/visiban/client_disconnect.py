"""Tell a running sync view that its client has gone (#2846).

Django's ASGI handler listens for ``http.disconnect`` while a view runs, but a
sync view runs in a worker thread that cannot be cancelled from the event loop:
the handler stops waiting for it and the thread runs on to its end. The view can
only stop itself, so it needs something to look at.

``ClientDisconnectSignal`` wraps the Django HTTP app and gives each request a
``threading.Event``, set when the server delivers ``http.disconnect``. The event
travels in a context variable, which asgiref copies into the worker thread.
Setting it interrupts nothing: only code that asks (today the analytics slot,
``boards.services.analytics_admission``) ends early, at its own check points.

Only the Django app is wrapped, not ``/mcp`` beside it: the Streamable HTTP
transport (MCP spec rev 2025-03-26) says a dropped connection is not to be
read as a cancelled call, so an MCP tool has no signal and keeps its other
limits.
"""
import contextvars
import threading

_signal: contextvars.ContextVar[threading.Event | None] = contextvars.ContextVar(
    "client_disconnect_signal", default=None,
)


def disconnect_signal():
    """The running request's event, or ``None`` when nothing can signal it.

    ``None`` is the test client, a management command, WSGI and MCP. It means
    "never known to have disconnected", so a caller must have another bound
    of its own and must not treat it as permission to run without one.
    """
    return _signal.get()


class ClientDisconnectSignal:
    """ASGI middleware: set the request's event when its client disconnects."""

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
            await self.app(scope, receive_and_signal, send)
        finally:
            _signal.reset(token)
