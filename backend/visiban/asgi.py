import os
import django
from channels.routing import ProtocolTypeRouter, URLRouter
from channels.auth import AuthMiddlewareStack

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "visiban.settings")
django.setup()

from accounts.ws_auth import HandshakeOutageMiddleware, TicketAuthMiddleware  # noqa: E402 — must be after setup()
from accounts.ws_origin import OptionalOriginValidator  # noqa: E402
from boards.routing import websocket_urlpatterns as board_ws_patterns  # noqa: E402
from groups.routing import websocket_urlpatterns as group_ws_patterns  # noqa: E402

websocket_urlpatterns = [*board_ws_patterns, *group_ws_patterns]

# Enterprise extension point — the enterprise package registers additional
# WebSocket URL patterns here without modifying this file. Mirrors the
# HTTP URL extension point in ``visiban/urls.py``. Silently skipped when
# the enterprise package (or its routing module) is not installed (#1009); a
# broken enterprise install is re-raised, not skipped (#1753).
from visiban.enterprise_imports import enterprise_module_missing  # noqa: E402

try:
    from enterprise.routing import enterprise_websocket_urlpatterns  # type: ignore[import]  # noqa: E402
    websocket_urlpatterns += enterprise_websocket_urlpatterns
except ModuleNotFoundError as exc:
    if not enterprise_module_missing(exc, "enterprise.routing"):
        raise

from mcp_server.asgi_mount import mount_mcp_server  # noqa: E402
from visiban import metrics, metrics_listener  # noqa: E402
from visiban.client_disconnect import ClientDisconnectSignal  # noqa: E402

# Operational metrics (#1467). With METRICS_ENABLED off, the default, this creates
# nothing, build_django_app() is Django's own get_asgi_application(), and the two
# wrap_* calls below return their argument.
metrics.install()

# TicketAuthMiddleware nests INSIDE AuthMiddlewareStack, not outside it (#1109).
# AuthMiddleware.resolve_scope() unconditionally overwrites scope["user"] from
# the session, so an outer ticket middleware would be clobbered on every
# connection. Running inside means the session is resolved first and the ticket
# — when one is supplied — gets the final say. Connections with no ?ticket=
# parameter are passed straight through, leaving the SPA's cookie handshake
# byte-identical to its pre-#1109 behavior.
application = ProtocolTypeRouter(
    {
        # mount_mcp_server() wraps the Django HTTP app so that /mcp reaches the
        # MCP server (#511) and every other path falls through to Django
        # unchanged. It returns the Django app as-is when MCP_SERVER_ENABLED is
        # off. Only the "http" value is wrapped — the enterprise routing
        # extension point above is deliberately untouched, since enterprise
        # registers against its current shape.
        #
        # ClientDisconnectSignal lets a running sync view see that its client has
        # gone (#2846). mount_mcp_server() wraps the MCP app in one of its own,
        # without that signal (#3447).
        #
        # metrics.wrap_http is outermost so that it sees /mcp too.
        "http": metrics.wrap_http(
            mount_mcp_server(ClientDisconnectSignal(metrics.build_django_app()))
        ),
        # OptionalOriginValidator is the outermost check: a present Origin header must
        # be a configured origin or the handshake's own; a missing one (non-browser ticket
        # clients) passes through to the auth middleware unchanged.
        #
        # HandshakeOutageMiddleware wraps AuthMiddlewareStack from OUTSIDE
        # (#2144): a database or cache outage raised by the session lookup,
        # by TicketAuthMiddleware, or by any routed consumer's connect() —
        # enterprise ones included, since the router is inside it — refuses
        # the handshake with 1011 instead of escaping as a Daphne HTTP 500
        # whose log line carries the exception message. It never fails open:
        # a caught outage always ends in a close. Under Daphne that pre-accept
        # close reaches a browser as HTTP 403, a failed upgrade it retries;
        # the consumers' own 4001/4003 refusals accept first so their code
        # arrives (accounts.ws_auth.refuse_handshake, #2145).
        "websocket": metrics.wrap_websocket(
            OptionalOriginValidator(
                HandshakeOutageMiddleware(
                    AuthMiddlewareStack(
                        TicketAuthMiddleware(URLRouter(websocket_urlpatterns))
                    )
                )
            )
        ),
    }
)

# Serve the metrics on their own port. Here and not in settings or AppConfig.ready,
# so only a server process binds it: a management command never loads this file.
metrics_listener.start_listener()

# Freeze the startup heap out of the collector's reach (#3008). Last, so the
# application and everything it imported are frozen. Off under the test runner
# (many tests import this module) and switchable with GC_FREEZE_AFTER_STARTUP;
# see visiban/gc_policy.py for why and docs/development/nightly-load-test-card-search-history.md for
# the measurements.
from visiban.gc_policy import freeze_startup_heap  # noqa: E402

freeze_startup_heap()
