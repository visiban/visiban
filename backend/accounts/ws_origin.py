"""Origin validation for browser WebSocket handshakes.

Channels' stock ``OriginValidator`` refuses a handshake that carries no
``Origin`` header. Non-browser clients (ticket / token authenticated CLI,
native and agent clients, see #1109) never send one, so they must keep
working. This validator therefore only checks an Origin that is *present*:
it has to match the origins the deployment already configures. An absent
Origin falls straight through to the existing authentication middleware.

The allowed set is derived from settings that existing installs already
have, so no new configuration is required:

* ``CORS_ALLOWED_ORIGINS`` and ``CSRF_TRUSTED_ORIGINS`` (the SPA's real
  origin in dev and prod), and
* the handshake's own origin: its scheme and ``Host``, as HTTP requests are
  judged (``accounts.session_origin.origin_is_trusted``). The whole origin is
  compared, and ``ALLOWED_HOSTS`` only says which ``Host`` values the server
  answers to. Another port on the same hostname is told apart only when the
  port reaches the server in ``Host``. The bundled nginx and chart pass it on
  (leaving out 80 and 443). A proxy or an older rendered config that drops it
  makes ``Host`` read as the default port.

One difference from HTTP: an ``https`` origin whose host and port equal
``Host`` is accepted even when the handshake looks like plain HTTP, because a
proxy that ends TLS may not say so on the upgrade, and a browser blocks a
``ws://`` connection from an ``https`` page.
"""
import io
from urllib.parse import urlsplit

from django.conf import settings
from django.core.exceptions import DisallowedHost
from django.core.handlers.asgi import ASGIRequest

from .session_origin import origin_is_trusted


_DUPLICATE = object()


def _header(scope, name):
    """Return the header value, None if absent, or _DUPLICATE if repeated."""
    values = [v for k, v in scope.get("headers", []) if k == name]
    if not values:
        return None
    if len(values) > 1:
        return _DUPLICATE
    return values[0].decode("latin1")


def _normalize(origin):
    parts = urlsplit(origin)
    if not parts.scheme or not parts.hostname:
        return None
    return f"{parts.scheme.lower()}://{parts.netloc.lower()}"


def exact_host(entry):
    """Return the exact host an ``ALLOWED_HOSTS`` entry names, else None.

    Pattern entries (``*`` anywhere, leading dot) and empty entries are not
    exact hosts. Brackets around an IPv6 literal are stripped first, because
    ``urlsplit().hostname`` drops them, and the pattern checks run on the
    stripped value so ``"[.example.com]"`` is still a pattern. Used by the
    ``accounts.W002`` check.
    """
    host = entry[1:-1] if entry.startswith("[") and entry.endswith("]") else entry
    if not host or "*" in host or host.startswith("."):
        return None
    return host


def _handshake_request(scope):
    """The upgrade as a Django request, or None without exactly one ``Host``.

    Gives ``origin_is_trusted`` the same ``Host`` validation and
    ``SECURE_PROXY_SSL_HEADER`` handling an HTTP request gets. Some proxies
    send ``ws``/``wss`` in ``X-Forwarded-Proto`` on an upgrade, so those are
    read as ``http``/``https``.
    """
    if _header(scope, b"host") in (None, _DUPLICATE):
        return None
    headers = [
        (name, value.replace(b"wss", b"https") if name == b"x-forwarded-proto" else value)
        for name, value in scope["headers"]
    ]
    secure = scope.get("scheme") == "wss"
    return ASGIRequest(
        {
            **scope,
            "type": "http",
            "method": "GET",
            "scheme": "https" if secure else "http",
            "headers": headers,
        },
        io.BytesIO(),
    )


def origin_allowed(origin, scope):
    """Return True when *origin* is acceptable for the handshake in *scope*."""
    try:
        parts = urlsplit(origin)
    except ValueError:  # e.g. an unclosed "[" around the host
        return False
    # A valid Origin is scheme://host[:port] only: no userinfo, path, query
    # or fragment.
    if parts.username is not None or parts.password is not None:
        return False
    if parts.path or parts.query or parts.fragment:
        return False
    normalized = _normalize(origin)
    if normalized is None:
        return False
    configured = {
        _normalize(o)
        for o in [
            *getattr(settings, "CORS_ALLOWED_ORIGINS", []),
            *getattr(settings, "CSRF_TRUSTED_ORIGINS", []),
        ]
    }
    if normalized in configured:
        return True
    request = _handshake_request(scope)
    if request is None:
        return False
    if origin_is_trusted(request, normalized):
        return True
    try:
        return normalized == f"https://{request.get_host().lower()}"
    except DisallowedHost:
        return False


class OptionalOriginValidator:
    """ASGI middleware: refuse a present-but-unlisted Origin; allow no Origin."""

    def __init__(self, inner):
        self.inner = inner

    async def __call__(self, scope, receive, send):
        if scope["type"] != "websocket":
            return await self.inner(scope, receive, send)
        origin = _header(scope, b"origin")
        if origin is None or (origin is not _DUPLICATE and origin_allowed(origin, scope)):
            return await self.inner(scope, receive, send)
        # Refuse the handshake before any application code runs.
        await receive()  # websocket.connect
        await send({"type": "websocket.close", "code": 403})
