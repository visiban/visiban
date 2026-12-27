"""Optional JSON log lines for the application's own logging (#1467).

``LOG_FORMAT=json`` turns every record that goes through Python ``logging`` into
one JSON object per line. The default, ``text``, leaves ``LOGGING`` untouched.

The output keys are an allow-list, so a log shipper sees a fixed shape whatever
a caller or library attaches to a record. Unknown extras are ignored.
"""
import copy
import json
import logging
from datetime import datetime, timezone
from http import HTTPStatus

from django.core.exceptions import ImproperlyConfigured

TEXT = "text"
JSON = "json"

FORMATTER_NAME = "visiban_json"
ROOT_HANDLER_NAME = "visiban_json_console"
_STREAM_HANDLER_CLASS = "logging.StreamHandler"

HTTP_METHODS = frozenset({"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"})
OTHER_METHOD = "OTHER"
UNRESOLVED_ROUTE = "unresolved"


def fixed_method(method):
    """The method if it is a known one, else a constant: a client can send any text."""
    return method if method in HTTP_METHODS else OTHER_METHOD


def _status_phrase(status_code):
    try:
        return HTTPStatus(status_code).phrase
    except ValueError:
        return "Request log"


class JsonFormatter(logging.Formatter):
    """One JSON object per record, with a fixed set of keys.

    A record that carries a request gets the status phrase as its message, plus
    the method and the URL pattern that matched.
    """

    def format(self, record):
        entry = {
            "timestamp": datetime.fromtimestamp(record.created, timezone.utc)
            .isoformat(timespec="milliseconds")
            .replace("+00:00", "Z"),
            "level": record.levelname,
            "logger": record.name,
            "message": "",
            "process": record.process,
        }
        status_code = getattr(record, "status_code", None)
        if isinstance(status_code, int):
            entry["status_code"] = int(status_code)
        request = getattr(record, "request", None)
        if request is None:
            entry["message"] = record.getMessage()
        else:
            entry["message"] = _status_phrase(status_code)
            entry["method"] = fixed_method(getattr(request, "method", None))
            match = getattr(request, "resolver_match", None)
            entry["route"] = str(getattr(match, "route", None) or UNRESOLVED_ROUTE)
        if record.exc_info and record.exc_info[0] is not None:
            exc_class = record.exc_info[0]
            entry["exc_type"] = f"{exc_class.__module__}.{exc_class.__qualname__}"
            # Imported here because settings import this module, before the
            # URL tools that request_log needs are ready to load.
            from visiban import request_log

            # Every logger's traceback, not only the filtered ones. If shaping
            # fails the text is left out: never written as it came.
            try:
                entry["traceback"] = request_log.shape_text(self.formatException(record.exc_info))
            except Exception:
                pass
        # json.dumps escapes newlines and non-ASCII separators, so one record is
        # always one line and a logged value cannot forge a second record.
        return json.dumps(entry)


def validate_log_format(value):
    """Return ``value`` if it names a format, else refuse to start."""
    if value not in (TEXT, JSON):
        raise ImproperlyConfigured("LOG_FORMAT must be 'text' or 'json'.")
    return value


def apply_log_format(logging_config, log_format):
    """Return the ``LOGGING`` dict to use for ``log_format``.

    Text returns the same object. JSON returns a copy in which every plain
    stream handler uses the JSON formatter and the root logger has one too.
    Settings call this after the enterprise settings import, so an enterprise
    package that replaces ``LOGGING`` still gets the operator's chosen format.

    The root entry sets no level on purpose. Daphne installs its own plain root
    handler and level before Django configures logging; dictConfig replaces the
    handler and, with no level named, leaves the level as it was.
    """
    if log_format != JSON:
        return logging_config
    config = copy.deepcopy(logging_config)
    config.setdefault("formatters", {})[FORMATTER_NAME] = {
        "()": "visiban.log_format.JsonFormatter",
    }
    handlers = config.setdefault("handlers", {})
    for handler in handlers.values():
        if handler.get("class") == _STREAM_HANDLER_CLASS:
            handler["formatter"] = FORMATTER_NAME
    root = config.setdefault("root", {})
    if not root.get("handlers"):
        handlers[ROOT_HANDLER_NAME] = {
            "class": _STREAM_HANDLER_CLASS,
            "formatter": FORMATTER_NAME,
        }
        root["handlers"] = [ROOT_HANDLER_NAME]
    return config
