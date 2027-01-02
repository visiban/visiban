"""The shipped proxies check credentials before they store a large request body.

nginx stores a whole body before it contacts the backend, so a limit in Django
comes too late for it. Each proxied location therefore either refuses a large
body outright or asks ``/api/v1/auth/me/`` first. These tests read the config
text; ``scripts/nginx-body-limits-check.sh`` proves the behavior on a running
nginx.
"""
import re
from pathlib import Path
from unittest import mock

import pytest
from django.contrib.auth import get_user_model
from django.http import HttpResponse
from django.test import RequestFactory, SimpleTestCase, TestCase
from rest_framework.exceptions import Throttled

from accounts.models import PersonalAccessToken
from visiban.middleware import UploadAccountMiddleware

REPO_ROOT = Path(__file__).resolve().parents[3]
CONFIGS = (
    "nginx/app.conf.template",
    "nginx/app-http.conf.template",
    "helm/visiban/templates/frontend-configmap.yaml",
)
CHECK = "auth_request /_visiban_body_check;"
CHECK_PATH = "/api/v1/auth/me/"
# Large uploads are legitimate under /api/ only. These locations check the caller
# and hand the request to the named location that counts and proxies it.
CHECKED = {
    "= /api/v1/boards/import/": ("@visiban_import", "limit_conn visiban_imports 3;"),
    "/api/": ("@visiban_api", "limit_conn visiban_uploads 10;"),
}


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
                    if location in {named for named, _ in CHECKED.values()}:
                        continue  # reached only through a CHECKED location
                    if location == "/admin/":
                        self.assertIn("deny all;", body)
                    else:
                        self.assertIn("client_max_body_size 1M;", body)

    def test_a_checked_request_is_counted_per_account(self):
        for name in CONFIGS:
            locations = _locations(_statements(name))
            for location, (named, limit) in CHECKED.items():
                with self.subTest(config=name, location=location):
                    gate = [s for s in locations[location] if not s.startswith("client_max_body_size ")]
                    self.assertEqual(gate, [
                        CHECK,
                        "auth_request_set $visiban_body_account $upstream_http_x_visiban_account;",
                        f"try_files /_visiban_none {named};",
                    ])
                    self.assertEqual(locations[named][:2], [limit, "limit_conn_status 429;"])
                    # A chunked body is measured where it is read, so the larger
                    # limit has to be on both locations.
                    sizes = [
                        [s for s in locations[loc] if s.startswith("client_max_body_size ")] for loc in (location, named)
                    ]
                    self.assertEqual(sizes[0], sizes[1])

    def test_a_check_without_an_account_is_still_counted(self):
        for name in CONFIGS:
            with self.subTest(config=name):
                statements = _statements(name)
                start = statements.index('map "$visiban_body_check|$visiban_body_account" $visiban_body_key {')
                self.assertEqual(statements[start + 1:start + 5], [
                    'default "unnamed";',
                    r'"~^0\|" "";',
                    r'"~^1\|(?<visiban_body_id>[0-9]+)$" $visiban_body_id;',
                    "}",
                ])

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

    def test_no_body_limit_is_keyed_on_the_peer_address(self):
        # Behind another proxy every visitor has the same address.
        for name in CONFIGS:
            with self.subTest(config=name):
                zones = [s for s in _statements(name) if s.startswith("limit_conn_zone ")]
                self.assertEqual(len(zones), 2)
                self.assertTrue(all(s.startswith("limit_conn_zone $visiban_body_key ") for s in zones), zones)

    def test_websockets_get_the_host_with_its_port(self):
        # The port is part of the address the page was opened at.
        for name in CONFIGS:
            with self.subTest(config=name):
                statements = _statements(name)
                self.assertIn("proxy_set_header Host $visiban_ws_host;", _locations(statements)["/ws/"])
                start = statements.index("map $http_host $visiban_ws_host {")
                self.assertEqual(statements[start + 1:start + 4], [
                    "default $http_host;", '"~^(?<visiban_ws_name>.+):(?:80|443)$" $visiban_ws_name;', "}",
                ])

    def test_the_standalone_image_config_proxies_nothing(self):
        self.assertFalse([s for s in _statements("frontend/nginx.default.conf") if s.startswith("proxy_pass")])

    def test_compose_caps_the_in_memory_temp_directory(self):
        compose = (REPO_ROOT / "docker-compose.prod.yml").read_text()
        self.assertIn("- /var/cache/nginx:size=${NGINX_TEMP_SIZE:-25%}\n", compose)

    def test_compose_keeps_the_backends_upload_files_on_disk(self):
        compose = (REPO_ROOT / "docker-compose.prod.yml").read_text()
        backend = compose.split("\n  backend:\n", 1)[1].split("\n  backend-analytics:\n", 1)[0]
        for line in ("TMPDIR: /var/tmp\n", "- upload-tmp:/var/tmp\n", "- /tmp:size=64m\n", "-name 'tmp*.upload*' -mmin +60 -delete || true;"):
            self.assertIn(line, backend)
        self.assertRegex(compose.split("\nvolumes:\n", 1)[1], r"(?m)^  upload-tmp:$")


class BodyCheckEndpointTests(TestCase):
    """What nginx relies on: 401 exactly when the caller is not signed in."""

    def setUp(self):
        self.user = get_user_model().objects.create_user(username="uploader", password="pw-uploader-1")

    def _token(self, scopes):
        _, raw = PersonalAccessToken.generate(self.user, "upload script", scopes=scopes)
        return raw

    def _status(self, **headers):
        return self.client.get(CHECK_PATH, **headers).status_code

    def _account(self, path=CHECK_PATH, **headers):
        return self.client.get(path, **headers).headers.get("X-Visiban-Account")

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

    def test_the_answer_names_the_account(self):
        own = str(self.user.pk)
        for scope in ("read", "write"):
            self.assertEqual(self._account(HTTP_AUTHORIZATION=f"Token {self._token([scope])}"), own)
        self.client.force_login(self.user)
        self.assertEqual(self._account(), own)
        self.assertIsNone(self._account("/api/v1/boards/"))

    def test_a_token_is_named_over_the_session(self):
        other = get_user_model().objects.create_user(username="other", password="pw-other-1")
        self.client.force_login(other)
        for scope in ("read", "write"):
            self.assertEqual(self._account(HTTP_AUTHORIZATION=f"Token {self._token([scope])}"), str(self.user.pk))

    def test_a_rate_refusal_names_the_account(self):
        self.client.force_login(self.user)
        with mock.patch("rest_framework.views.APIView.check_throttles", side_effect=Throttled()):
            response = self.client.get(CHECK_PATH)
        self.assertEqual((response.status_code, response.headers.get("X-Visiban-Account")), (429, str(self.user.pk)))

    def test_no_account_is_named_without_one(self):
        self.assertIsNone(self._account())
        self.assertIsNone(self._account(HTTP_AUTHORIZATION="Token vbn_unknown"))
        self.client.force_login(self.user)
        self.assertIsNone(self._account(HTTP_AUTHORIZATION="Token vbn_unknown"))
        for status in (200, 403):  # no `user` attribute, and a token nobody owns
            request = RequestFactory().get(CHECK_PATH, HTTP_AUTHORIZATION="Token vbn_unknown")
            response = UploadAccountMiddleware(lambda _, status=status: HttpResponse(status=status))(request)
            self.assertNotIn("X-Visiban-Account", response.headers)
