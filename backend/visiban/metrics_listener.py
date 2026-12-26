"""The HTTP listener that serves operational metrics (#1467).

A port of its own, not a path on the application's port. Letting a monitoring
system reach the application port would let it reach the whole application
without going through nginx, and a pod address is not in ``ALLOWED_HOSTS``.

It answers ``GET /metrics`` with the right bearer token and nothing else. It
shares the server process because the counters live there.

This module does not import ``prometheus_client``: settings use its validators.
"""
import hmac
import logging
import socket
import socketserver
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from django.conf import settings
from django.core.exceptions import ImproperlyConfigured

logger = logging.getLogger(__name__)

METRICS_PATH = "/metrics"
DEFAULT_PORT = 9464
TOKEN_MIN_LENGTH = 32
# Prometheus's text format 0.0.4: every Prometheus version reads it.
CONTENT_TYPE = "text/plain; version=0.0.4; charset=utf-8"
SOCKET_TIMEOUT_SECONDS = 5
# The timeout above restarts with every byte received, so a peer that trickles
# bytes could hold a slot for hours, before it has shown a token. This one is
# for the whole connection.
CONNECTION_DEADLINE_SECONDS = 10
# A scrape is short. The cap stops idle connections from piling up threads in
# the process that serves the application.
MAX_CONNECTIONS = 8

_TRUE = {"true", "on", "yes", "y", "ok", "1"}
_FALSE = {"false", "off", "no", "n", "0", ""}

_server = None


def parse_enabled(value):
    """Parse ``METRICS_ENABLED``. A typo must not silently leave metrics off."""
    text = str(value).strip().lower()
    if text in _TRUE:
        return True
    if text in _FALSE:
        return False
    raise ImproperlyConfigured("METRICS_ENABLED must be true or false.")


def parse_port(value, enabled):
    """The listener's port. Ignored when metrics are off, and not only as a courtesy:

    Kubernetes sets ``METRICS_PORT=tcp://<ip>:<port>`` in every pod of a namespace
    that has a Service named ``metrics``, so refusing it would stop installs that
    never asked for metrics.
    """
    if not enabled:
        return DEFAULT_PORT
    text = str(value)
    if not (text.isascii() and text.isdigit() and 1 <= int(text) <= 65535):
        raise ImproperlyConfigured("METRICS_PORT must be a port number from 1 to 65535.")
    return int(text)


def token_is_usable(token):
    """Long enough, printable ASCII, no whitespace. Anything else authorizes nobody."""
    return (
        isinstance(token, str)
        and len(token) >= TOKEN_MIN_LENGTH
        and all("!" <= char <= "~" for char in token)
    )


def validate_token(token, enabled):
    """Refuse to start with metrics on and no usable token. Never echoes the value."""
    if enabled and not token_is_usable(token):
        raise ImproperlyConfigured(
            f"METRICS_ENABLED is on, so METRICS_TOKEN must be set to at least {TOKEN_MIN_LENGTH} "
            "characters of printable ASCII with no spaces. "
            'Generate one with: python -c "import secrets; print(secrets.token_urlsafe(32))"'
        )
    return token


def is_authorized(header, token):
    """Whether an ``Authorization`` header carries ``token``.

    Checks the configured token again on every request, so a blank or short one
    that got past startup still authorizes nobody.
    """
    if not token_is_usable(token) or not isinstance(header, str):
        return False
    scheme, _, credential = header.partition(" ")
    if scheme.lower() != "bearer":
        return False
    return hmac.compare_digest(credential.encode("utf-8", "replace"), token.encode("ascii"))


class _Handler(BaseHTTPRequestHandler):
    timeout = SOCKET_TIMEOUT_SECONDS

    def version_string(self):
        return "visiban"  # not the Python version, which the default names

    def log_message(self, *args):
        """Log no requests: a request line is whatever the client sent."""

    def _reply(self, code, body, content_type="text/plain; charset=utf-8", extra=()):
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        for name, value in extra:
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)
        self.close_connection = True

    def send_error(self, code, message=None, explain=None):
        """The base class echoes the request in its error page; answer a constant."""
        self._reply(code, b"error\n")

    def do_GET(self):  # noqa: N802 - name required by the base class
        token = getattr(settings, "METRICS_TOKEN", None)
        if not is_authorized(self.headers.get("Authorization"), token):
            self._reply(401, b"unauthorized\n", extra=[("WWW-Authenticate", "Bearer")])
            return
        if self.path.partition("?")[0] != METRICS_PATH:
            self._reply(404, b"not found\n")
            return
        from visiban import metrics

        try:
            body = metrics.render()
        except Exception as exc:  # noqa: BLE001 - a failed scrape is a 500, not a traceback
            logger.warning("metrics scrape failed: error=%s", type(exc).__name__)
            self._reply(500, b"error\n")
            return
        self._reply(200, body, content_type=CONTENT_TYPE)


def _cut(connection):
    """End a connection that outlived its deadline; its blocked read then returns."""
    try:
        connection.shutdown(socket.SHUT_RDWR)
    except OSError:
        pass  # it ended by itself first


class MetricsServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address):
        self._slots = threading.BoundedSemaphore(MAX_CONNECTIONS)
        super().__init__(address, _Handler)

    def server_bind(self):
        # Not HTTPServer.server_bind, which also looks up the host's DNS name
        # and can stall startup on a slow resolver.
        socketserver.TCPServer.server_bind(self)

    def process_request(self, request, client_address):
        if not self._slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self._slots.release()
            raise

    def process_request_thread(self, request, client_address):
        deadline = threading.Timer(CONNECTION_DEADLINE_SECONDS, _cut, (request,))
        deadline.daemon = True
        try:
            deadline.start()
            super().process_request_thread(request, client_address)
        finally:
            deadline.cancel()
            self._slots.release()

    def handle_error(self, request, client_address):
        """A dropped or stalled scrape is not worth the base class's traceback."""
        logger.debug("metrics connection ended with an error")


def start_listener():
    """Start the listener once per process. Returns True if it is running.

    Needs ``METRICS_ENABLED`` and ``METRICS_LISTENER_AUTOSTART``, and a missing
    setting means off. The second is off under the test runner, where many
    modules import or reload ``visiban.asgi``.
    """
    global _server
    if getattr(settings, "METRICS_ENABLED", False) is not True:
        return False
    if getattr(settings, "METRICS_LISTENER_AUTOSTART", False) is not True:
        return False
    if _server is not None:
        return True
    validate_token(getattr(settings, "METRICS_TOKEN", None), True)
    port = settings.METRICS_PORT
    try:
        server = MetricsServer(("0.0.0.0", port))  # noqa: S104 # nosec B104 - like the application port
    except OSError as exc:
        raise ImproperlyConfigured(
            f"The metrics listener could not open port {port} (METRICS_PORT). Is it already in use?"
        ) from exc
    threading.Thread(target=server.serve_forever, name="metrics-listener", daemon=True).start()
    _server = server
    logger.info("metrics listener started: port=%s", port)
    return True
