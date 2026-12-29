"""Route-shaped paths for every request line this process logs.

A request line names the method, a route-shaped path, the status and the size.
"Route-shaped" is an allow-list: a path segment is written as it came only when
it is a fixed word of some URL pattern this process serves, or a plain integer
id. Every other segment is written as ``*``, and the query string is dropped. A
route added later therefore needs no entry anywhere.

``install()`` runs from ``BoardsConfig.ready()``, so it covers Daphne and
``runserver``, whatever flags they were started with:

- Daphne's access log and ``runserver``'s request lines both go through
  ``daphne.server.Server.log_action``, which is wrapped here.
- Log records that put a path in their message (``django.request`` and friends)
  pass through ``RequestPathFilter``.

Another ASGI server writes its own request log in its own format, which is not
covered. Start uvicorn with ``--no-access-log``. Its ``uvicorn.access`` logger
must not be added to ``REQUEST_LOGGERS``: uvicorn's formatter unpacks
``record.args``, which the filter empties.

The filter only rewrites the message, so any formatter can follow it. nginx has
its own copy of the idea, in the ``visiban`` log format of each nginx config.
"""
import logging
import re
import sys
from functools import lru_cache, wraps

from django.conf import settings
from django.contrib.admindocs.utils import (
    remove_non_capturing_groups,
    replace_metacharacters,
    replace_named_groups,
    replace_unnamed_groups,
)
from django.urls import URLResolver, get_resolver

MASK = "*"
# Written instead of a path when no path can be worked out.
NO_PATH = "-"
MAX_ID_DIGITS = 18
MAX_SEGMENTS = 20

# Served by ASGI or WhiteNoise middleware, so no URL pattern names them.
UNROUTED_SEGMENTS = frozenset({"mcp", "static"})

# What an action logger receives. Named rather than copied whole, so a field a
# later Daphne adds is not logged before someone has looked at it.
ACTION_FIELDS = ("path", "status", "method", "client", "time_taken", "size")

# Loggers whose messages carry a path. Filters do not apply to child loggers,
# hence the full names. ``daphne.server`` also relays Twisted's own log lines
# at verbosity 2 and above.
REQUEST_LOGGERS = (
    "django.request",
    "django.security.csrf",
    "django.server",
    "django.channels.server",
    "daphne.server",
    "daphne.http_protocol",
    "daphne.ws_protocol",
)

_LITERAL_SEGMENT = re.compile(r"[A-Za-z0-9_][A-Za-z0-9._-]*")
_PATH_OR_URL = re.compile(
    # Kept as they are: a traceback's source file, and the slash of "HTTP/1.1".
    r"""(?P<keep>File "[^"\n]*", line \d+|HTTP/\d(?:\.\d)?(?![\w.-]))"""
    # The scheme is bounded so that a long run of letters is scanned once.
    r"""|(?P<scheme>[A-Za-z][A-Za-z0-9+.-]{0,15}://)(?P<host>[^\s/?#"'<>]*)(?P<rest>[/?#][^\s"'<>]*)?"""
    r"""|(?P<path>/[^\s"'<>]*)"""
)


def _pattern_segments(pattern):
    """The fixed words of one URL pattern, e.g. ``boards`` in ``^boards/(?P<pk>..)/$``."""
    text = remove_non_capturing_groups(str(pattern))
    text = replace_metacharacters(replace_unnamed_groups(replace_named_groups(text)))
    # A segment that still holds any pattern syntax is not a fixed word.
    return {segment for segment in text.split("/") if _LITERAL_SEGMENT.fullmatch(segment)}


def _walk(patterns):
    segments = set()
    for entry in patterns:
        segments |= _pattern_segments(entry.pattern)
        if isinstance(entry, URLResolver):
            segments |= _walk(entry.url_patterns)
    return segments


@lru_cache(maxsize=4)
def _known_segments(urlconf, asgi_module):
    websocket_patterns = getattr(asgi_module, "websocket_urlpatterns", ())
    return frozenset(
        UNROUTED_SEGMENTS | _walk(get_resolver(urlconf).url_patterns) | _walk(websocket_patterns)
    )


def known_segments():
    """Every fixed path segment this process serves, over HTTP and WebSocket.

    Built on first use: the URLconf cannot be imported while apps are loading.
    ``visiban.asgi`` is looked up and never imported, because importing it
    starts server-only work; without it the WebSocket words are masked.
    """
    return _known_segments(settings.ROOT_URLCONF, sys.modules.get("visiban.asgi"))


def _shape_segment(segment, known):
    if segment in ("", MASK) or segment in known:
        return segment
    if segment.isascii() and segment.isdigit() and len(segment) <= MAX_ID_DIGITS:
        return segment
    return MASK


def route_shape(path):
    """``path`` with its query dropped and every unknown segment masked.

    Never raises: it runs while a response is being finished. Anything it cannot
    handle, an absent path included, is logged as ``-``.
    """
    try:
        if isinstance(path, bytes):
            path = path.decode("latin-1")
        path = re.split(r"[?#]", path, maxsplit=1)[0]
        if not path:
            return NO_PATH
        known = known_segments()
        segments = path.split("/")
        shaped = [_shape_segment(segment, known) for segment in segments[:MAX_SEGMENTS]]
        if len(segments) > MAX_SEGMENTS:
            shaped.append(MASK)
        return "/".join(shaped)
    except Exception:
        return NO_PATH


def shape_text(text):
    """``text`` with its paths and URLs reduced to their route shape.

    Covers a path that starts with ``/`` and a URL that starts with a scheme.
    """

    def replace(match):
        if match["keep"]:
            return match["keep"]
        if match["path"]:
            return route_shape(match["path"])
        host = match["host"].rpartition("@")[2]
        return match["scheme"] + host + (route_shape(match["rest"]) if match["rest"] else "")

    return _PATH_OR_URL.sub(replace, text)


def _shape_argument(value):
    # A decoded path can hold spaces, so shape a path argument whole before it is
    # formatted into the surrounding text.
    return route_shape(value) if isinstance(value, str) and value.startswith("/") else value


class RequestPathFilter(logging.Filter):
    """Rewrite a record's message so that each path in it is route-shaped.

    The traceback text gets the same treatment. ``logging.Formatter`` writes
    ``exc_text`` when it is set; a formatter that renders ``exc_info`` itself
    calls ``shape_text`` on the result.
    """

    def filter(self, record):
        try:
            if isinstance(record.args, tuple):
                record.args = tuple(_shape_argument(arg) for arg in record.args)
            elif isinstance(record.args, dict):
                record.args = {key: _shape_argument(arg) for key, arg in record.args.items()}
            message = shape_text(record.getMessage())
        except Exception:
            message = "Request log message unavailable"
        record.msg = message
        record.args = ()
        if record.exc_info:
            try:
                record.exc_text = shape_text(logging.Formatter().formatException(record.exc_info))
            except Exception:
                record.exc_text = "Traceback unavailable"
        return True


def _wrap_log_action(original):
    @wraps(original)
    def log_action(self, protocol, action, details):
        shaped = {key: details[key] for key in ACTION_FIELDS if key in details}
        shaped["path"] = route_shape(details.get("path"))
        original(self, protocol, action, shaped)

    log_action.route_shaped = True
    return log_action


def install():
    """Apply the format to this process. Safe to call more than once."""
    # Already imported by Daphne's own AppConfig; not a new cost.
    from daphne.server import Server

    if not getattr(Server.log_action, "route_shaped", False):
        Server.log_action = _wrap_log_action(Server.log_action)
    for name in REQUEST_LOGGERS:
        logger = logging.getLogger(name)
        if not any(isinstance(existing, RequestPathFilter) for existing in logger.filters):
            logger.addFilter(RequestPathFilter())
