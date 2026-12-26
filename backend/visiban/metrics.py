"""Operational metrics for the server processes (#1467).

Instance health only: request rate and latency, WebSocket connections and
channel-layer send failures. Not the board analytics under
``boards/<id>/metrics/``. Nothing here identifies a board, user or card.

Off by default. ``visiban/asgi.py`` calls ``install()``; until that returns True,
``prometheus_client`` is not imported, the ``wrap_*`` helpers return their
argument unchanged, and the counters are no-ops. So a management command, the
scheduler and the webhook dispatcher, which never load ``asgi.py``, record
nothing. ``visiban/metrics_listener.py`` serves the result on its own port.

Two rules every change here must keep:

- **Labels are fixed or come from the URLconf.** The route label is the pattern
  that matched, never the path. A client chooses the method and the path, so
  anything else would let the number of series grow without limit.
- **Recording never fails the caller.** Every write goes through ``_record``.
"""
import asyncio
import logging
import time

import django
from django.conf import settings
from django.core.asgi import get_asgi_application
from django.core.handlers.asgi import ASGIHandler

from visiban.log_format import UNRESOLVED_ROUTE, fixed_method

logger = logging.getLogger(__name__)

ROUTE_HOLDER_KEY = "visiban.metrics.route"
MCP_ROUTE = "/mcp"
# nginx's code for "the client went away before the response".
CLIENT_GONE = 499
DURATION_BUCKETS = (0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30)
CHANNEL_FAILURE_KINDS = ("board", "group", "recheck")

_instruments = None


class _Instruments:
    """The metric objects, on a registry of their own."""

    def __init__(self):
        from prometheus_client import (
            CollectorRegistry,
            Counter,
            Gauge,
            Histogram,
            ProcessCollector,
            disable_created_metrics,
        )

        disable_created_metrics()
        self.registry = CollectorRegistry()
        ProcessCollector(registry=self.registry)
        self.requests = Counter(
            "visiban_http_requests_total",
            "HTTP requests by method, URL pattern and status code.",
            ["method", "route", "code"],
            registry=self.registry,
        )
        self.duration = Histogram(
            "visiban_http_request_duration_seconds",
            "Seconds from the request reaching the application to the start of its response.",
            ["method", "route"],
            buckets=DURATION_BUCKETS,
            registry=self.registry,
        )
        self.ws_connections = Gauge(
            "visiban_websocket_connections",
            "WebSocket connections open now.",
            registry=self.registry,
        )
        self.ws_handshakes = Counter(
            "visiban_websocket_handshakes_total",
            "WebSocket handshakes, by whether the connection was accepted.",
            ["result"],
            registry=self.registry,
        )
        self.ws_errors = Counter(
            "visiban_websocket_errors_total",
            "WebSocket connections ended by an unhandled error after they were accepted.",
            registry=self.registry,
        )
        self.channel_failures = Counter(
            "visiban_channel_layer_send_failures_total",
            "Messages that could not be published to the channel layer.",
            ["kind"],
            registry=self.registry,
        )
        # Export the fixed series at 0, so an alert on a rate has a first sample.
        for result in ("accepted", "refused"):
            self.ws_handshakes.labels(result)
        for kind in CHANNEL_FAILURE_KINDS:
            self.channel_failures.labels(kind)


def install():
    """Create the metrics if ``METRICS_ENABLED`` is on. Returns whether they exist.

    Safe to call again: tests reload ``visiban.asgi``, and the counters must
    outlive that. A missing setting means off.
    """
    global _instruments
    if getattr(settings, "METRICS_ENABLED", False) is not True:
        return False
    if _instruments is None:
        _instruments = _Instruments()
    return True


def _active():
    return _instruments is not None and getattr(settings, "METRICS_ENABLED", False) is True


def render():
    """The metrics in the Prometheus text format, as bytes."""
    from prometheus_client import generate_latest

    return generate_latest(_instruments.registry)


def _record(write):
    """Run one metric write. Returns False, and raises nothing, if it failed."""
    try:
        write(_instruments)
    except Exception as exc:  # noqa: BLE001 - a metric must never fail a request
        logger.debug("metric not recorded: error=%s", type(exc).__name__)
        return False
    return True


def count_channel_layer_failure(kind):
    """Count one message that did not reach the channel layer. No-op when off."""
    if _instruments is not None:
        _record(lambda m: m.channel_failures.labels(kind).inc())


class RouteRecordingASGIHandler(ASGIHandler):
    """Django's handler, plus a note of which URL pattern matched.

    A handler subclass and not a middleware: an enterprise package may replace
    ``MIDDLEWARE``, and a middleware would run when metrics are off.
    ``resolve_request`` is not a documented Django hook, so
    ``test_metrics_1467.py`` fails if an upgrade stops calling it.
    """

    def resolve_request(self, request):
        match = super().resolve_request(request)
        holder = getattr(request, "scope", {}).get(ROUTE_HOLDER_KEY)
        if holder is not None:
            holder["route"] = match.route
        return match


def build_django_app():
    """Django's ASGI application; the recording subclass only when metrics are on."""
    if not _active():
        return get_asgi_application()
    django.setup(set_prefix=False)
    return RouteRecordingASGIHandler()


class _HttpMetrics:
    """ASGI wrapper: count and time every HTTP request, ``/mcp`` included."""

    def __init__(self, app):
        self.app = app
        self.mcp_mounted = getattr(settings, "MCP_SERVER_ENABLED", False)

    def _initial_route(self, path):
        # Same test as McpPathRouter, which answers these before Django does.
        if self.mcp_mounted and (path == MCP_ROUTE or path.startswith(MCP_ROUTE + "/")):
            return MCP_ROUTE
        return UNRESOLVED_ROUTE

    async def __call__(self, scope, receive, send):
        started = time.perf_counter()
        holder = {"route": self._initial_route(scope.get("path", ""))}
        recorded = False

        def record(code):
            nonlocal recorded
            if recorded:
                return
            recorded = True
            elapsed = time.perf_counter() - started
            method = fixed_method(scope.get("method"))
            route = holder["route"]
            _record(lambda m: m.requests.labels(method, route, str(code)).inc())
            _record(lambda m: m.duration.labels(method, route).observe(elapsed))

        async def recording_send(message):
            if message["type"] == "http.response.start":
                record(message["status"])
            await send(message)

        try:
            await self.app({**scope, ROUTE_HOLDER_KEY: holder}, receive, recording_send)
        except asyncio.CancelledError:
            record(CLIENT_GONE)
            raise
        except Exception:
            record(500)
            raise
        # Django returns without a response when the client leaves first.
        record(CLIENT_GONE)


class _WebSocketMetrics:
    """ASGI wrapper: count handshakes, open connections and errors.

    The gauge falls in ``finally``, so a close, an error and a cancellation all
    count. ``refused`` is any handshake that ended without an accept. The
    consumers' own 4001 and 4003 refusals accept first so that their code
    arrives (``visiban/asgi.py``), and therefore count as ``accepted``.
    """

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        accepted = False
        in_gauge = False

        async def recording_send(message):
            nonlocal accepted, in_gauge
            await send(message)
            if message["type"] == "websocket.accept" and not accepted:
                accepted = True
                in_gauge = _record(lambda m: m.ws_connections.inc())
                _record(lambda m: m.ws_handshakes.labels("accepted").inc())

        try:
            await self.app(scope, receive, recording_send)
        except Exception:
            if accepted:
                _record(lambda m: m.ws_errors.inc())
            raise
        finally:
            if in_gauge:
                _record(lambda m: m.ws_connections.dec())
            if not accepted:
                _record(lambda m: m.ws_handshakes.labels("refused").inc())


def wrap_http(app):
    return _HttpMetrics(app) if _active() else app


def wrap_websocket(app):
    return _WebSocketMetrics(app) if _active() else app
