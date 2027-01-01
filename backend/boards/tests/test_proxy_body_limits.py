"""The shipped proxies check credentials before they store a large request body.

nginx stores a whole body before it contacts the backend, so a limit in Django
comes too late for it. Each proxied location therefore either refuses a large
body outright or asks ``/api/v1/auth/me/`` first. These tests read the config
text; ``scripts/nginx-body-limits-check.sh`` proves the behavior on a running
nginx.
"""
import re
from pathlib import Path

import pytest
from django.contrib.auth import get_user_model
from django.test import SimpleTestCase, TestCase

from accounts.models import PersonalAccessToken

REPO_ROOT = Path(__file__).resolve().parents[3]
CONFIGS = (
    "nginx/app.conf.template",
    "nginx/app-http.conf.template",
    "helm/visiban/templates/frontend-configmap.yaml",
)
CHECK = "auth_request /_visiban_body_check;"
CHECK_PATH = "/api/v1/auth/me/"
# Large uploads are legitimate under /api/ only.
CHECKED = {"= /api/v1/boards/import/", "/api/"}


def _statements(name):
    lines = (REPO_ROOT / name).read_text().splitlines()
    return [" ".join(line.split()) for line in lines if line.strip() and not line.strip().startswith("#")]


def _locations(statements):
    """Map each location to its statements, nested blocks included."""
    found = {}
    for i, line in enumerate(statements):
        opened = re.fullmatch(r"location (.+) \{", line)
        if not opened:
            continue
        depth, body = 1, []
        for inner in statements[i + 1:]:
            # A chart action ({{- if }}) is not an nginx block.
            if not inner.startswith("{{"):
                depth += inner.endswith("{")
                depth -= inner == "}"
            if depth == 0:
                break
            body.append(inner)
        found.setdefault(opened[1], body)
    return found


@pytest.mark.repo_files
class ProxyBodyLimitTests(SimpleTestCase):
    def test_every_proxied_location_bounds_the_body(self):
        for name in CONFIGS:
            locations = _locations(_statements(name))
            proxied = {loc: body for loc, body in locations.items() if any(s.startswith("proxy_pass ") for s in body)}
            self.assertGreaterEqual(len(proxied), 9, name)
            for location, body in proxied.items():
                with self.subTest(config=name, location=location):
                    if location == "= /_visiban_body_check":
                        continue
                    if location in CHECKED or location.startswith("~ ^/api/v1/boards/"):
                        self.assertIn(CHECK, body)
                    elif location == "/admin/":
                        self.assertIn("deny all;", body)
                    else:
                        self.assertIn("client_max_body_size 1M;", body)

    def test_the_check_reads_no_body_and_fails_closed(self):
        for name in CONFIGS:
            with self.subTest(config=name):
                statements = _statements(name)
                body = _locations(statements)["= /_visiban_body_check"]
                self.assertEqual(body[0], "internal;")
                self.assertTrue(any(re.fullmatch(rf"proxy_pass http://.+{CHECK_PATH};", s) for s in body))
                for line in (
                    "proxy_pass_request_body off;",
                    'proxy_set_header Content-Length "";',
                    # The server-level limit would fail the check for an import.
                    "client_max_body_size 0;",
                    # 401 is not listed: it is the answer that refuses.
                    "error_page 403 429 =204 @visiban_body_allowed;",
                ):
                    self.assertIn(line, body)
                start = statements.index('map "$http_transfer_encoding|$http_content_length" $visiban_body_check {')
                self.assertEqual(
                    statements[start + 1:start + 5],
                    ["default 1;", '"|" 0;', r'"~^\|0*[0-9]{1,6}$" 0;', "}"],
                )
                self.assertIn("client_body_timeout 30s;", statements)

    def test_http2_stays_off(self):
        # An HTTP/2 body needs no length header, so the map could not see it.
        for name in CONFIGS:
            with self.subTest(config=name):
                self.assertFalse([s for s in _statements(name) if re.match(r"(listen|http2|http3)\b.*\b(http2|http3|quic|on)\b", s)])

    def test_no_limit_is_keyed_on_the_peer_address(self):
        # Behind another proxy every visitor has the same address.
        for name in CONFIGS:
            with self.subTest(config=name):
                self.assertFalse([s for s in _statements(name) if s.startswith("limit_conn")])

    def test_the_standalone_image_config_proxies_nothing(self):
        self.assertFalse([s for s in _statements("frontend/nginx.default.conf") if s.startswith("proxy_pass")])

    def test_compose_caps_the_in_memory_temp_directory(self):
        compose = (REPO_ROOT / "docker-compose.prod.yml").read_text()
        self.assertIn("- /var/cache/nginx:size=${NGINX_TEMP_SIZE:-25%}\n", compose)


class BodyCheckEndpointTests(TestCase):
    """What nginx relies on: 401 exactly when the caller is not signed in."""

    def setUp(self):
        self.user = get_user_model().objects.create_user(username="uploader", password="pw-uploader-1")

    def _token(self, scopes):
        _, raw = PersonalAccessToken.generate(self.user, "upload script", scopes=scopes)
        return raw

    def _status(self, **headers):
        return self.client.get(CHECK_PATH, **headers).status_code

    def test_signed_out_is_401(self):
        self.assertEqual(self._status(), 401)
        self.assertEqual(self._status(HTTP_COOKIE="sessionid=unknown"), 401)
        self.assertEqual(self._status(HTTP_AUTHORIZATION="Token vbn_unknown"), 401)

    def test_session_is_200_even_with_a_pending_account_step(self):
        self.client.force_login(self.user)
        self.assertEqual(self._status(), 200)
        get_user_model().objects.filter(pk=self.user.pk).update(must_change_password=True)
        self.assertEqual(self._status(), 200)

    def test_a_token_is_never_401(self):
        self.assertEqual(self._status(HTTP_AUTHORIZATION=f"Token {self._token(['read'])}"), 200)
        self.assertEqual(self._status(HTTP_AUTHORIZATION=f"Token {self._token(['write'])}"), 403)
