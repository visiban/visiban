"""The four shipped nginx configs write the same request log.

nginx cannot walk the URLconf, so its map lists the fixed prefixes it writes.
These tests run that map against every URL pattern Django serves and every page
of the web app. scripts/check-nginx-security-headers.sh --runtime reads the log
of a running nginx.
"""
import re
from pathlib import Path

import pytest
from django.test import SimpleTestCase

from boards.tests.test_request_log import HTTP_PATHS, PLANTED, planted_routes

pytestmark = pytest.mark.repo_files

REPO_ROOT = Path(__file__).resolve().parents[3]
CONFIGS = (
    "nginx/app.conf.template",
    "nginx/app-http.conf.template",
    "frontend/nginx.default.conf",
    "helm/visiban/templates/frontend-configmap.yaml",
)
ACCESS_LOG = "access_log /var/log/nginx/access.log visiban;"
ERROR_LOG = "error_log /var/log/nginx/error.log emerg;"


def _statements(name):
    """The config's lines, unindented, single-spaced and without comments."""
    lines = (REPO_ROOT / name).read_text().splitlines()
    return [" ".join(line.split()) for line in lines if line.strip() and not line.strip().startswith("#")]


def _block(statements, opener):
    start = statements.index(opener)
    return statements[start:statements.index("}", start) + 1]


def _log_format(statements):
    start = next(i for i, line in enumerate(statements) if line.startswith("log_format "))
    end = next(i for i in range(start, len(statements)) if statements[i].endswith(";"))
    return " ".join(statements[start:end + 1])


def _entries(statements):
    entries = []
    for line in _block(statements, "map $request_uri $visiban_log_path {")[1:-1]:
        source, result = re.fullmatch(r'("[^"]*"|\S+) "([^"]*)";', line).groups()
        entries.append((source.strip('"'), result))
    return entries


def _log_path(entries, uri):
    """What nginx writes for ``uri``: the first matching regex, else the default."""
    for source, result in entries:
        if source == "default":
            continue
        match = re.search(source.removeprefix("~").replace("(?<", "(?P<"), uri)
        if match:
            return re.sub(r"\$(\w+)", lambda name: match[name[1]], result)
    return dict(entries)["default"]


class NginxRequestLogTests(SimpleTestCase):
    def setUp(self):
        self.entries = _entries(_statements(CONFIGS[0]))

    def test_the_configs_agree(self):
        reference = _statements(CONFIGS[0])
        for name in CONFIGS[1:]:
            with self.subTest(config=name):
                statements = _statements(name)
                self.assertEqual(_entries(statements), self.entries)
                self.assertEqual(_log_format(statements), _log_format(reference))

    def test_every_server_uses_the_format(self):
        for name in CONFIGS:
            with self.subTest(config=name):
                text = "\n".join(_statements(name))
                servers = re.split(r"^server \{$", text, flags=re.MULTILINE)[1:]
                self.assertTrue(servers)
                for server in servers:
                    self.assertIn(ACCESS_LOG, server)
                    self.assertIn(ERROR_LOG, server)
                # Nothing deeper in the file sets a log of its own.
                self.assertEqual(text.count("access_log "), len(servers))
                self.assertEqual(text.count("error_log "), len(servers))

    def test_the_format_names_only_these_variables(self):
        variables = set(re.findall(r"\$(\w+)", _log_format(_statements(CONFIGS[0]))))
        self.assertEqual(variables, {
            "remote_addr", "remote_user", "time_local", "request_method", "visiban_log_path",
            "server_protocol", "status", "body_bytes_sent", "http_user_agent",
            "http_x_forwarded_for", "request_time", "upstream_addr", "upstream_status",
        })

    def test_no_parameter_of_any_route_is_written(self):
        pages = [f"/{word}/{PLANTED}" for word in ("join", "share", "confirm-email", "boards", "groups", "welcome")]
        pages += [f"/reset-password/4f/{PLANTED}", f"/login?next=/share/{PLANTED}"]
        for uri in [*planted_routes(), *HTTP_PATHS, *pages, f"/ws/boards/7/?ticket={PLANTED}"]:
            with self.subTest(uri=uri):
                self.assertNotIn(PLANTED, _log_path(self.entries, uri))

    def test_shapes(self):
        for uri, expected in {
            "/": "/",
            f"/?code={PLANTED}": "/",
            "/api/v1/boards/12/cards/?q=x": "/api/v1/boards/12/*",
            "/api/v1/boards/12/": "/api/v1/boards/12",
            "/api/v1/boards/12ab/": "/api/v1/boards/*",
            f"/api/share/{PLANTED}/": "/api/share/*",
            "/ws/boards/7/": "/ws/boards/7",
            "/boards/7?card=3": "/boards/7",
            "/share/123456": "/share/*",
            "/assets/app-abc.js": "/assets/*",
            f"/{PLANTED}": "/*",
            f"/shares/{PLANTED}": "/*",
            f"/share#{PLANTED}": "/*",
        }.items():
            with self.subTest(uri=uri):
                self.assertEqual(_log_path(self.entries, uri), expected)
