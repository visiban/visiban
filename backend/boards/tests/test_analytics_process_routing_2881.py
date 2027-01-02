"""The shipped proxies route the gated analytics actions to a second process (#2881).

Both processes serve the full URLconf, so a wrong route only costs latency,
never correctness. What these tests pin is that the route set, the views and
the three proxy configs cannot drift apart:

- the set of actions routed equals the set of functions, in any non-test,
  non-MCP module under backend/, that call ``_analytics_slot`` or
  ``analytics_slot``;
- every routed URL resolves to the action it names, and the regex matches
  exactly those URLs (metrics/parents and the other board actions stay on the
  main process);
- each shipped proxy config, and the exit-run load test, carries the same
  regex; each proxy's analytics
  location forwards exactly the headers and timeouts ``@visiban_api`` (where
  ``/api/`` is proxied) does, so a request sees the same proxy behavior whichever process serves it.
"""

import ast
import re
from pathlib import Path

import pytest
from django.test import SimpleTestCase
from django.urls import Resolver404, resolve

from boards.services.analytics_admission import ANALYTICS_PROCESS_ACTIONS, ANALYTICS_PROCESS_PATH_REGEX
from boards.views import BoardViewSet

pytestmark = pytest.mark.repo_files

REPO_ROOT = Path(__file__).resolve().parents[3]
COMPOSE_TEMPLATES = (REPO_ROOT / "nginx" / "app.conf.template", REPO_ROOT / "nginx" / "app-http.conf.template")
HELM_CONFIGMAP = REPO_ROOT / "helm" / "visiban" / "templates" / "frontend-configmap.yaml"
LOAD_TEST_HARNESS = REPO_ROOT / "scripts" / "nightly_load_test.py"
DOC_PAGES = (
    REPO_ROOT / "docs" / "administration" / "configuration-network.md",
    REPO_ROOT / "docs" / "administration" / "upgrade" / "1.3-deployment.md",
)

BACKEND_ROOT = REPO_ROOT / "backend"
_SLOT_NAMES = {"_analytics_slot", "analytics_slot"}
# The MCP tools take the slot with wait=False and are not REST actions, so the
# proxies never route them; tests and migrations never serve requests.
_SCAN_SKIP_PARTS = {"tests", "mcp_server", "migrations", ".venv", "node_modules", "site-packages"}
_REGEX_LOCATION = re.compile(r"^\s*location ~ (\S+) \{\s*$", re.MULTILINE)


# The one directive the chart's analytics location adds to what /api/ carries:
# its Service is separate, so an unanswered connection gives up early (#3006).
_HELM_ONLY_LINES = ["proxy_connect_timeout 2s;"]


def _location_block(conf, opener):
    """The directive lines of the location whose opening line is ``opener``."""
    lines = conf.splitlines()
    for i, line in enumerate(lines):
        if line.strip() == opener:
            body = []
            for inner in lines[i + 1:]:
                if inner.strip() == "}":
                    return body
                stripped = inner.strip()
                if stripped and not stripped.startswith("#"):
                    body.append(re.sub(r"\s+", " ", stripped))
            break
    raise AssertionError(f"no location opened by {opener!r}")


def _gated_functions(source):
    """Names of the functions in ``source`` that call a slot helper.

    The helper that wraps ``analytics_slot`` (``_analytics_slot``) is not an
    action itself, so a call inside it is skipped.
    """
    found = set()

    def visit(node, enclosing):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            enclosing = node.name
        if isinstance(node, ast.Call):
            func = node.func
            called = func.id if isinstance(func, ast.Name) else func.attr if isinstance(func, ast.Attribute) else None
            if called in _SLOT_NAMES and enclosing not in _SLOT_NAMES:
                found.add(enclosing)
        for child in ast.iter_child_nodes(node):
            visit(child, enclosing)

    visit(ast.parse(source), None)
    return found


def _scanned_modules():
    for path in BACKEND_ROOT.rglob("*.py"):
        parts = set(path.relative_to(BACKEND_ROOT).parts)
        if parts & _SCAN_SKIP_PARTS or path.name.startswith("test_"):
            continue
        yield path


def _configs():
    return [(path, path.read_text()) for path in (*COMPOSE_TEMPLATES, HELM_CONFIGMAP)]


class RouteSetTests(SimpleTestCase):
    def test_routed_actions_are_exactly_the_gated_ones(self):
        gated = set()
        for path in _scanned_modules():
            gated.update(_gated_functions(path.read_text()))
        self.assertEqual(gated, set(ANALYTICS_PROCESS_ACTIONS), "a gated analytics action must join the analytics route")

    def test_scan_sees_a_gated_call_written_any_way(self):
        # Mutation check: a gated call in another module, another call shape, or
        # a non-REST helper must change the scanned set, so the test above
        # cannot pass while a new gated action goes unrouted.
        self.assertEqual(
            _gated_functions("def extra(self, request):\n    with _analytics_slot(request, board, 'extra'):\n        pass\n"),
            {"extra"},
        )
        self.assertEqual(
            _gated_functions("def other(user):\n    with analytics_slot(user, board_id=1, endpoint='x', wait=True):\n        pass\n"),
            {"other"},
        )
        self.assertEqual(
            _gated_functions("def m(self):\n    with svc.analytics_slot(u, board_id=1, endpoint='x'):\n        pass\n"),
            {"m"},
        )
        self.assertEqual(_gated_functions("def _analytics_slot(r, b, e):\n    return analytics_slot(r.user, board_id=1)\n"), set())
        self.assertEqual(_gated_functions("def plain(self):\n    return 1\n"), set())

    def test_scan_covers_the_real_call_sites(self):
        scanned = {p.name for p in _scanned_modules()}
        self.assertIn("analytics.py", scanned)

    def test_url_suffixes_match_the_actions(self):
        for name, suffix in ANALYTICS_PROCESS_ACTIONS.items():
            with self.subTest(action=name):
                self.assertEqual(getattr(BoardViewSet, name).url_path, suffix)

    def test_every_routed_url_resolves_to_its_action_and_matches(self):
        pattern = re.compile(ANALYTICS_PROCESS_PATH_REGEX)
        for name, suffix in ANALYTICS_PROCESS_ACTIONS.items():
            path = f"/api/v1/boards/42/{suffix}/"
            with self.subTest(path=path):
                match = resolve(path)
                self.assertIs(match.func.cls, BoardViewSet)
                self.assertEqual(match.func.actions.get("get"), name)
                self.assertTrue(pattern.match(path))

    def test_an_id_the_proxies_do_not_route_is_not_found(self):
        # The regex reads ASCII digits only. Django must read ids the same way,
        # or the main process would serve a gated action the proxies missed.
        pattern = re.compile(ANALYTICS_PROCESS_PATH_REGEX)
        for board_id in ("\u0664\u0662", "\uff14\uff12", "4\u0662"):
            for suffix in ANALYTICS_PROCESS_ACTIONS.values():
                path = f"/api/v1/boards/{board_id}/{suffix}/"
                with self.subTest(path=path):
                    self.assertIsNone(pattern.match(path))
                    # The API catch-all answers unknown paths with a JSON 404.
                    try:
                        match = resolve(path)
                    except Resolver404:
                        continue
                    self.assertIsNot(getattr(match.func, "cls", None), BoardViewSet)

    def test_ungated_and_neighboring_paths_do_not_match(self):
        pattern = re.compile(ANALYTICS_PROCESS_PATH_REGEX)
        for path in (
            "/api/v1/boards/42/metrics/parents/",
            "/api/v1/boards/42/movements/",
            "/api/v1/boards/42/export/",
            "/api/v1/boards/42/full/",
            "/api/v1/boards/42/",
            "/api/v1/boards/42/metrics/overview/extra/",
            "/api/v1/boards/abc/metrics/overview/",
            "/api/v1/cards/",
            "/api/v2/boards/42/summary/",
            "/x/api/v1/boards/42/summary/",
        ):
            with self.subTest(path=path):
                self.assertIsNone(pattern.match(path))


class ProxyConfigParityTests(SimpleTestCase):
    def test_every_shipped_proxy_carries_the_same_regex(self):
        for path, conf in _configs():
            with self.subTest(config=path.name):
                self.assertEqual(_REGEX_LOCATION.findall(conf), [ANALYTICS_PROCESS_PATH_REGEX])

    def test_exit_run_harness_carries_the_same_regex(self):
        # The exit run (scripts/nightly_load_test.py --analytics-base-url) routes
        # its requests as the proxies do; a drifted copy would measure a
        # topology no install has.
        tree = ast.parse(LOAD_TEST_HARNESS.read_text())
        copies = [
            ast.literal_eval(node.value)
            for node in ast.walk(tree)
            if isinstance(node, ast.Assign)
            and any(isinstance(t, ast.Name) and t.id == "_ANALYTICS_PROCESS_PATH_REGEX" for t in node.targets)
        ]
        self.assertEqual(copies, [ANALYTICS_PROCESS_PATH_REGEX])

    def test_user_facing_docs_carry_the_same_regex(self):
        # The docs hand the regex to operators with a custom proxy; a path
        # dropped from either page would silently leave them unrouted.
        for path in DOC_PAGES:
            with self.subTest(page=path.name):
                self.assertIn(ANALYTICS_PROCESS_PATH_REGEX, path.read_text())

    def test_analytics_location_forwards_like_api(self):
        for path, conf in _configs():
            with self.subTest(config=path.name):
                api = _location_block(conf, "location @visiban_api {")
                analytics = _location_block(conf, f"location ~ {ANALYTICS_PROCESS_PATH_REGEX} {{")
                api_rest = [line for line in api if not line.startswith(("proxy_pass ", "limit_conn"))]
                # These routes are reads, so their bodies are kept small instead
                # of being checked and counted as uploads are.
                self.assertIn("client_max_body_size 1M;", analytics)
                analytics.remove("client_max_body_size 1M;")
                # The chart's location also shortens the connect timeout; that
                # exact line is the only one /api/ does not carry (asserted in
                # test_helm_analytics_has_its_own_connect_timeout_and_no_fallback).
                analytics_rest = [
                    line
                    for line in analytics
                    if not line.startswith("proxy_pass ") and line not in _HELM_ONLY_LINES
                ]
                self.assertEqual(analytics_rest, api_rest)
                self.assertEqual(sum(line.startswith("proxy_pass ") for line in analytics), 1)
                self.assertFalse([line for line in analytics if line.startswith("add_header")])

    def test_analytics_location_targets_the_analytics_process(self):
        expected = {
            "app.conf.template": "proxy_pass http://${ANALYTICS_UPSTREAM}:8000;",
            "app-http.conf.template": "proxy_pass http://${ANALYTICS_UPSTREAM}:8000;",
            "frontend-configmap.yaml": 'proxy_pass http://{{ include "visiban.analytics.fullname" . }}:8001;',
        }
        for path, conf in _configs():
            with self.subTest(config=path.name):
                analytics = _location_block(conf, f"location ~ {ANALYTICS_PROCESS_PATH_REGEX} {{")
                self.assertIn(expected[path.name], analytics)

    def test_helm_analytics_has_its_own_connect_timeout_and_no_fallback(self):
        analytics = _location_block(HELM_CONFIGMAP.read_text(), f"location ~ {ANALYTICS_PROCESS_PATH_REGEX} {{")
        self.assertEqual([line for line in analytics if line.startswith("proxy_connect_timeout")], _HELM_ONLY_LINES)
        for path, conf in _configs():
            with self.subTest(config=path.name):
                directives = [line.strip() for line in conf.splitlines() if not line.strip().startswith("#")]
                self.assertFalse([d for d in directives if d.startswith("proxy_next_upstream")])
                self.assertFalse([d for d in directives if d.startswith("server ") and d.endswith(" backup;")])
        self.assertNotIn("upstream visiban_analytics", HELM_CONFIGMAP.read_text())

    def test_helm_location_renders_only_when_enabled(self):
        conf = HELM_CONFIGMAP.read_text()
        opener = conf.index(f"location ~ {ANALYTICS_PROCESS_PATH_REGEX} {{")
        guard = conf.rfind("{{- if", 0, opener)
        self.assertIn('include "visiban.analyticsEnabled" .', conf[guard:opener])


# --- docs must not describe the pre-analytics-process pod (#2881) ----------------

# Exact phrases the 1.3 docs used while the backend pod was a single container.
# Each is false once the analytics container is on by default.
_UPGRADE_13_STALE = (
    "`requests` is unchanged (`100m` CPU, `256Mi` memory), so scheduling is unchanged",
    "The backend pod may now use up to 1 GiB.",
)
# The analytics process was a second container in the backend pod until #3006.
_SIDECAR_STALE = (
    "container in the backend pod",
    "Service port `8001`",
    "backend Service's port `8001`",
    "`analytics` container in the backend",
    "over both containers",
)
_SIDECAR_PAGES = (
    "docs/administration/analytics-process.md",
    "docs/administration/configuration-network.md",
    "docs/administration/upgrade/1.3-deployment.md",
    "docs/administration/helm-operations.md",
    "docs/architecture/deployment.md",
    "docs/architecture/scaling.md",
    "docs/administration/sizing.md",
    "docs/getting-started/kubernetes.md",
    "helm/visiban/README.md",
)
_STALE_PHRASES = {
    # The 1.3 upgrade note is four pages; a stale sentence on any of them misleads.
    **{
        REPO_ROOT / "docs" / "administration" / "upgrade" / name: _UPGRADE_13_STALE
        for name in ("1.3.md", "1.3-deployment.md", "1.3-behavior.md", "1.3-migrations.md")
    },
    REPO_ROOT / "docs" / "administration" / "sizing.md": (
        "means the pod may use up to 1 GiB before it is OOM-killed",
        "Requests and scheduling do not depend on the limit.",
    ),
    REPO_ROOT / "helm" / "visiban" / "README.md": (
        "(requests and scheduling are unchanged)",
        "so a pod may now use up to 1 GiB",
    ),
}

# A compose restart that names only `backend` leaves `backend-analytics` on the old
# settings. These pages are the exceptions, each for a stated reason.
_COMPOSE_BACKEND_ONLY_ALLOWLIST = {
    "docs/features/mcp-server.md": "/mcp is served by the main process only; the analytics process is not split for it",
    "docs/features/mcp-demo-walkthrough.md": "/mcp is served by the main process only",
    "docs/administration/zero-downtime-upgrade.md": "scales the backend service for a rolling swap, not a settings change",
}
# The command itself: up to the end of the line or the closing backtick of inline code.
_COMPOSE_COMMAND = re.compile(r"docker compose\b[^`\n]*")
_COMPOSE_BACKEND_ONLY = re.compile(r"\b(up -d|restart)\b.*(?<![-\w])backend(?![-\w])")


for _page in _SIDECAR_PAGES:
    _STALE_PHRASES[REPO_ROOT / _page] = _STALE_PHRASES.get(REPO_ROOT / _page, ()) + _SIDECAR_STALE


def stale_phrases_in(texts):
    """Return (name, phrase) for every stale phrase still present in ``texts``."""
    return [(name, phrase) for name, text in texts.items() for phrase in _STALE_PHRASES[name] if phrase in text]


def backend_only_restart_lines(rel, text):
    """Lines of ``text`` that recreate ``backend`` without ``backend-analytics``."""
    if rel in _COMPOSE_BACKEND_ONLY_ALLOWLIST:
        return []
    commands = _COMPOSE_COMMAND.findall(text)
    return [c.strip() for c in commands if _COMPOSE_BACKEND_ONLY.search(c) and "backend-analytics" not in c]


_COMPOSE_PROD = REPO_ROOT / "docker-compose.prod.yml"
_TLS_PROXY_DOC = REPO_ROOT / "docs" / "administration" / "tls-inspecting-proxy.md"
_BACKEND_IMAGE = "image: ghcr.io/visiban/visiban/backend:"
_CA_MOUNT_HINT = re.compile(r"^\s*#\s*- \./certs/outbound-ca\.pem:/etc/visiban/outbound-ca/ca-bundle\.pem:ro$", re.MULTILINE)


def backend_image_services_without_ca_hint(compose_text):
    """Compose services on the backend image that lack the commented CA-bundle mount.

    Every one of them reads ``.env``, and settings.py refuses to start when
    OUTBOUND_TLS_EXTRA_CA_FILE names a file the container does not have (#3001).
    """
    blocks = re.split(r"^  (?=[a-z][a-z0-9-]*:\s*$)", compose_text, flags=re.MULTILINE)
    missing = []
    for block in blocks:
        name = block.split(":", 1)[0]
        if _BACKEND_IMAGE in block and not _CA_MOUNT_HINT.search(block):
            missing.append(name)
    return missing


_UPGRADE_13 = REPO_ROOT / "docs" / "administration" / "upgrade" / "1.3-deployment.md"
_COMPOSE_NGINX_REFRESH = (
    "`./init-prod.sh`",
    "`docker compose -f docker-compose.prod.yml up -d --force-recreate nginx`",
)


def compose_bullet_missing_commands(text):
    """The refresh commands the upgrade note's Compose bullet does not give."""
    bullet = next((line for line in text.splitlines() if line.lstrip().startswith("- **Compose.**")), None)
    if bullet is None:
        return ["<the Compose bullet>"]
    return [command for command in _COMPOSE_NGINX_REFRESH if command not in bullet]


class AnalyticsProcessDocsFreshness2881Tests(SimpleTestCase):
    def test_stale_single_container_phrases_are_gone(self):
        texts = {path: path.read_text() for path in _STALE_PHRASES}
        self.assertEqual(stale_phrases_in(texts), [])

    def test_stale_phrase_check_fails_on_a_mutated_copy(self):
        for path, phrases in _STALE_PHRASES.items():
            for phrase in phrases:
                with self.subTest(page=path.name, phrase=phrase):
                    mutated = {path: path.read_text() + "\n" + phrase}
                    self.assertEqual(stale_phrases_in(mutated), [(path, phrase)])

    def test_compose_restarts_also_recreate_the_analytics_service(self):
        offenders = []
        for path in sorted((REPO_ROOT / "docs").rglob("*.md")):
            rel = path.relative_to(REPO_ROOT).as_posix()
            offenders += [f"{rel}: {line}" for line in backend_only_restart_lines(rel, path.read_text())]
        self.assertEqual(offenders, [])

    def test_backend_only_restart_check_fails_on_a_mutated_line(self):
        self.assertTrue(backend_only_restart_lines("docs/x.md", "docker compose -f docker-compose.prod.yml up -d backend"))
        self.assertTrue(backend_only_restart_lines("docs/x.md", "docker compose restart backend scheduler"))
        self.assertFalse(backend_only_restart_lines("docs/x.md", "docker compose up -d backend backend-analytics"))
        self.assertFalse(backend_only_restart_lines("docs/features/mcp-server.md", "docker compose up -d backend"))

    def test_upgrade_note_refreshes_the_compose_nginx_config_with_init_prod(self):
        # A plain copy of nginx/app.conf.template leaves __HSTS_HEADER_PLACEHOLDER__
        # as a bare directive and nginx refuses to start; init-prod.sh renders it.
        # The note must therefore give both commands, as upgrade/1.2-deployment.md does.
        self.assertIn("__HSTS_HEADER_PLACEHOLDER__", COMPOSE_TEMPLATES[0].read_text())
        self.assertEqual(compose_bullet_missing_commands(_UPGRADE_13.read_text()), [])

    def test_upgrade_note_check_fails_on_a_plain_copy_instruction(self):
        mutated = "    - **Compose.** Copy the 1.3 nginx template again (`nginx/app.conf.template`).\n"
        self.assertEqual(compose_bullet_missing_commands(mutated), list(_COMPOSE_NGINX_REFRESH))
        self.assertEqual(compose_bullet_missing_commands("no such bullet"), ["<the Compose bullet>"])


    def test_every_compose_backend_image_service_offers_the_ca_bundle_mount(self):
        compose = _COMPOSE_PROD.read_text()
        self.assertIn("  backend-analytics:\n", compose)
        self.assertEqual(backend_image_services_without_ca_hint(compose), [])
        # The operator page must name the analytics service too: nginx waits for it.
        self.assertIn("`backend-analytics`", _TLS_PROXY_DOC.read_text())

    def test_ca_bundle_mount_check_fails_when_a_service_lacks_it(self):
        compose = _COMPOSE_PROD.read_text()
        start = compose.index("  backend-analytics:\n")
        end = compose.index("\n  nginx:\n", start) if "\n  nginx:\n" in compose[start:] else len(compose)
        block = compose[start:end]
        mutated = compose[:start] + _CA_MOUNT_HINT.sub("", block) + compose[end:]
        self.assertIn("backend-analytics", backend_image_services_without_ca_hint(mutated))
