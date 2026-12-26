"""LOG_FORMAT=json: allow-listed keys, one line per record, default untouched (#1467)."""

import copy
import io
import json
import logging
import logging.config
import os
import subprocess
import sys

from django.conf import settings
from django.core.exceptions import ImproperlyConfigured
from django.http import HttpResponse
from django.test import RequestFactory, SimpleTestCase
from django.urls import resolve
from django.utils.log import log_response

from visiban.log_format import (
    FORMATTER_NAME,
    ROOT_HANDLER_NAME,
    JsonFormatter,
    apply_log_format,
    validate_log_format,
)

_BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SENTINEL = "sentinel-wxyz"
# Routes with a variable segment.
SENTINEL_PATHS = (
    f"/api/share/{SENTINEL}/",
    f"/api/v1/boards/join/{SENTINEL}/",
    f"/api/v1/groups/join/{SENTINEL}/",
    f"/accounts/password/reset/key/1a-{SENTINEL}/",
    f"/api/v1/auth/registration/account-confirm-email/{SENTINEL}/",
    f"/no/such/page/{SENTINEL}/",
)

_BASE_ENV = {
    "DEBUG": "true",
    "DJANGO_SECRET_KEY": "test-secret-key-not-change-me-in-production",
    "DATABASE_URL": "sqlite:///dev.db",
}


def _record(msg="hello", args=(), level=logging.WARNING, exc_info=None, **extra):
    record = logging.LogRecord("visiban.test", level, __file__, 1, msg, args, exc_info)
    for key, value in extra.items():
        setattr(record, key, value)
    return record


def _format(record):
    line = JsonFormatter().format(record)
    assert "\n" not in line and "\r" not in line
    return json.loads(line), line


class JsonFormatterTests(SimpleTestCase):
    databases = []

    def test_plain_record_has_only_the_base_keys(self):
        entry, _ = _format(_record("board %s", (7,)))
        self.assertEqual(set(entry), {"timestamp", "level", "logger", "message", "process"})
        self.assertEqual(entry["message"], "board 7")
        self.assertEqual(entry["level"], "WARNING")
        self.assertEqual(entry["logger"], "visiban.test")
        self.assertRegex(entry["timestamp"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$")

    def test_unknown_extras_are_dropped(self):
        entry, line = _format(_record(card_title=SENTINEL, user=object()))
        self.assertNotIn(SENTINEL, line)
        self.assertEqual(set(entry), {"timestamp", "level", "logger", "message", "process"})

    def test_newlines_cannot_forge_a_second_record(self):
        text = 'a\nb\r\n{"level": "INFO"}\u2028c'
        entry, _ = _format(_record(text))
        self.assertEqual(entry["message"], text)

    def test_traceback_stays_on_one_line(self):
        try:
            raise ValueError("first\nsecond")
        except ValueError:
            entry, _ = _format(_record(exc_info=sys.exc_info()))
        self.assertEqual(entry["exc_type"], "builtins.ValueError")
        self.assertIn("Traceback (most recent call last)", entry["traceback"])

    def test_empty_exc_info_adds_no_keys(self):
        entry, _ = _format(_record(exc_info=(None, None, None)))
        self.assertNotIn("exc_type", entry)

    def test_request_without_a_match_or_status(self):
        entry, _ = _format(_record(f"x {SENTINEL}", request=object()))
        self.assertEqual(entry["message"], "Request log")
        self.assertEqual(entry["method"], "OTHER")
        self.assertEqual(entry["route"], "unresolved")


class RequestRecordTests(SimpleTestCase):
    """Drives Django's own log_response, which attaches the request as an extra."""

    databases = []

    def _log(self, path, resolved, method="GET", status=404):
        request = RequestFactory().generic(
            method, path, QUERY_STRING=f"q={SENTINEL}", HTTP_REFERER=f"https://x.test/{SENTINEL}",
        )
        if resolved:
            request.resolver_match = resolve(path)
        stream = io.StringIO()
        handler = logging.StreamHandler(stream)
        handler.setFormatter(JsonFormatter())
        logger = logging.Logger("django.request")
        logger.addHandler(handler)
        log_response("%s: %s", "Not Found", request.get_full_path(), request=request,
                     response=HttpResponse(status=status), logger=logger)
        return stream.getvalue()

    def test_request_records_carry_the_route_not_the_path(self):
        resolved = 0
        for path in SENTINEL_PATHS:
            try:
                resolve(path)
                matched = True
                resolved += 1
            except Exception:  # noqa: BLE001 - Resolver404 is the unresolved case
                matched = False
            with self.subTest(path=path):
                line = self._log(path, matched)
                self.assertNotIn(SENTINEL, line)
                entry = json.loads(line)
                self.assertEqual(entry["message"], "Not Found")
                self.assertEqual(entry["status_code"], 404)
                self.assertEqual(entry["route"] == "unresolved", not matched)
        self.assertEqual(resolved, len(SENTINEL_PATHS) - 1, "a sentinel path no longer matches a real route")

    def test_unknown_method_is_a_constant(self):
        self.assertEqual(json.loads(self._log("/nope/", False, method="BREW"))["method"], "OTHER")


class ApplyLogFormatTests(SimpleTestCase):
    databases = []

    def test_text_returns_the_same_object(self):
        self.assertIs(apply_log_format(settings.LOGGING, "text"), settings.LOGGING)

    def test_validation(self):
        self.assertEqual(validate_log_format("json"), "json")
        for bad in ("", "JSON", "yaml"):
            with self.subTest(value=bad), self.assertRaises(ImproperlyConfigured):
                validate_log_format(bad)

    def test_json_keeps_levels_and_input(self):
        before = copy.deepcopy(settings.LOGGING)
        config = apply_log_format(settings.LOGGING, "json")
        self.assertEqual(settings.LOGGING, before)
        self.assertEqual(config["loggers"], before["loggers"])
        self.assertEqual(config["loggers"]["urllib3"]["level"], "ERROR")
        self.assertEqual(config["handlers"]["console"]["formatter"], FORMATTER_NAME)
        self.assertNotIn("level", config["root"])

    def test_replaced_logging_still_gets_the_format(self):
        enterprise = {
            "version": 1,
            "formatters": {"cef": {"format": "CEF"}},
            "handlers": {
                "out": {"class": "logging.StreamHandler", "formatter": "cef"},
                "audit": {"class": "logging.handlers.SysLogHandler", "formatter": "cef"},
            },
            "root": {"handlers": ["out"], "level": "ERROR"},
        }
        config = apply_log_format(enterprise, "json")
        self.assertEqual(config["handlers"]["out"]["formatter"], FORMATTER_NAME)
        self.assertEqual(config["handlers"]["audit"]["formatter"], "cef")
        self.assertEqual(config["root"], {"handlers": ["out"], "level": "ERROR"})
        # A LOGGING with nothing in it still gets a root handler.
        self.assertEqual(apply_log_format({"version": 1}, "json")["root"], {"handlers": [ROOT_HANDLER_NAME]})


_SCRIPT = """\
import logging, os, sys
os.environ.setdefault("DJANGO_SETTINGS_MODULE", "visiban.settings")
logging.basicConfig(level=logging.INFO, format="PLAIN %(message)s")  # what daphne's CLI does
import django
django.setup()
print("--- configured ---", file=sys.stderr)  # settings may log a hint before this point
logging.getLogger("boards.anything").info("root info")
logging.getLogger("django.request").warning("request warning")
logging.getLogger("urllib3.connectionpool").warning("hidden")
assert logging.getLogger().level == logging.INFO
"""


def _run(extra):
    return subprocess.run(
        [sys.executable, "-c", _SCRIPT],
        env={**_BASE_ENV, **extra, "PATH": os.environ.get("PATH", ""), "PYTHONPATH": _BACKEND_DIR},
        cwd=_BACKEND_DIR, capture_output=True, text=True, timeout=120,
    )


def _lines_after_setup(result):
    return result.stderr.split("--- configured ---\n", 1)[1].splitlines()


class StartupTests(SimpleTestCase):
    """The real settings module, in a process that starts the way daphne does."""

    databases = []

    def test_json_covers_root_and_named_loggers(self):
        result = _run({"LOG_FORMAT": "json"})
        self.assertEqual(result.returncode, 0, result.stderr)
        messages = [json.loads(line)["message"] for line in _lines_after_setup(result)]
        self.assertEqual(messages, ["root info", "request warning"])

    def test_text_is_unchanged(self):
        result = _run({"LOG_FORMAT": "text"})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(_lines_after_setup(result), ["PLAIN root info", "request warning"])

    def test_unknown_format_refuses_to_start(self):
        result = _run({"LOG_FORMAT": "yaml"})
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("LOG_FORMAT must be 'text' or 'json'.", result.stderr)
