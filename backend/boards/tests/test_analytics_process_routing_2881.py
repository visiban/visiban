"""The shipped proxies route the gated analytics actions to a second process (#2881).

Both processes serve the full URLconf, so a wrong route only costs latency,
never correctness. What these tests pin is that the route set, the views and
the three proxy configs cannot drift apart:

- the set of actions routed equals the set that takes ``_analytics_slot``;
- every routed URL resolves to the action it names, and the regex matches
  exactly those URLs (metrics/parents and the other board actions stay on the
  main process);
- each shipped proxy config carries the same regex, and its analytics
  location forwards exactly the headers and timeouts its ``/api/`` location
  does, so a request sees the same proxy behavior whichever process serves it.
"""

import inspect
import re
from pathlib import Path

from django.test import SimpleTestCase
from django.urls import resolve

from boards.services.analytics_admission import ANALYTICS_PROCESS_ACTIONS, ANALYTICS_PROCESS_PATH_REGEX
from boards.views import BoardViewSet
from boards.views.analytics import BoardAnalyticsMixin

REPO_ROOT = Path(__file__).resolve().parents[3]
COMPOSE_TEMPLATES = (REPO_ROOT / "nginx" / "app.conf.template", REPO_ROOT / "nginx" / "app-http.conf.template")
HELM_CONFIGMAP = REPO_ROOT / "helm" / "visiban" / "templates" / "frontend-configmap.yaml"
DOC_PAGES = (
    REPO_ROOT / "docs" / "administration" / "configuration.md",
    REPO_ROOT / "docs" / "administration" / "upgrade" / "1.3.md",
)

_SLOT_CALL = re.compile(r'_analytics_slot\(request, board, "([a-z_]+)"\)')
_REGEX_LOCATION = re.compile(r"^\s*location ~ (\S+) \{\s*$", re.MULTILINE)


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


def _configs():
    return [(path, path.read_text()) for path in (*COMPOSE_TEMPLATES, HELM_CONFIGMAP)]


class RouteSetTests(SimpleTestCase):
    def test_routed_actions_are_exactly_the_gated_ones(self):
        gated = set()
        for name, member in vars(BoardAnalyticsMixin).items():
            if callable(member):
                gated.update(_SLOT_CALL.findall(inspect.getsource(member)))
        self.assertEqual(gated, set(ANALYTICS_PROCESS_ACTIONS), "a gated analytics action must join the analytics route")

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

    def test_user_facing_docs_carry_the_same_regex(self):
        # The docs hand the regex to operators with a custom proxy; a path
        # dropped from either page would silently leave them unrouted.
        for path in DOC_PAGES:
            with self.subTest(page=path.name):
                self.assertIn(ANALYTICS_PROCESS_PATH_REGEX, path.read_text())

    def test_analytics_location_forwards_like_api(self):
        for path, conf in _configs():
            with self.subTest(config=path.name):
                api = _location_block(conf, "location /api/ {")
                analytics = _location_block(conf, f"location ~ {ANALYTICS_PROCESS_PATH_REGEX} {{")
                api_rest = [line for line in api if not line.startswith("proxy_pass ")]
                analytics_rest = [line for line in analytics if not line.startswith("proxy_pass ")]
                self.assertEqual(analytics_rest, api_rest)
                self.assertEqual(sum(line.startswith("proxy_pass ") for line in analytics), 1)
                self.assertFalse([line for line in analytics if line.startswith("add_header")])

    def test_analytics_location_targets_the_analytics_process(self):
        expected = {
            "app.conf.template": "proxy_pass http://${ANALYTICS_UPSTREAM}:8000;",
            "app-http.conf.template": "proxy_pass http://${ANALYTICS_UPSTREAM}:8000;",
            "frontend-configmap.yaml": 'proxy_pass http://{{ include "visiban.fullname" . }}-backend:8001;',
        }
        for path, conf in _configs():
            with self.subTest(config=path.name):
                analytics = _location_block(conf, f"location ~ {ANALYTICS_PROCESS_PATH_REGEX} {{")
                self.assertIn(expected[path.name], analytics)

    def test_helm_location_renders_only_when_enabled(self):
        conf = HELM_CONFIGMAP.read_text()
        opener = conf.index(f"location ~ {ANALYTICS_PROCESS_PATH_REGEX} {{")
        guard = conf.rfind("{{- if", 0, opener)
        self.assertIn(".Values.backend.analyticsProcess.enabled", conf[guard:opener])


# --- docs must not describe the pre-analytics-process pod (#2881) ----------------

# Exact phrases the 1.3 docs used while the backend pod was a single container.
# Each is false once the analytics container is on by default.
_STALE_PHRASES = {
    REPO_ROOT / "docs" / "administration" / "upgrade" / "1.3.md": (
        "`requests` is unchanged (`100m` CPU, `256Mi` memory), so scheduling is unchanged",
        "The backend pod may now use up to 1 GiB.",
    ),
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


def stale_phrases_in(texts):
    """Return (name, phrase) for every stale phrase still present in ``texts``."""
    return [(name, phrase) for name, text in texts.items() for phrase in _STALE_PHRASES[name] if phrase in text]


def backend_only_restart_lines(rel, text):
    """Lines of ``text`` that recreate ``backend`` without ``backend-analytics``."""
    if rel in _COMPOSE_BACKEND_ONLY_ALLOWLIST:
        return []
    commands = _COMPOSE_COMMAND.findall(text)
    return [c.strip() for c in commands if _COMPOSE_BACKEND_ONLY.search(c) and "backend-analytics" not in c]


class AnalyticsProcessDocsFreshness2881Tests(SimpleTestCase):
    def test_stale_single_container_phrases_are_gone(self):
        texts = {path: path.read_text() for path in _STALE_PHRASES}
        self.assertEqual(stale_phrases_in(texts), [])

    def test_stale_phrase_check_fails_on_a_mutated_copy(self):
        path = next(iter(_STALE_PHRASES))
        mutated = {path: path.read_text() + "\n" + _STALE_PHRASES[path][0]}
        self.assertEqual(stale_phrases_in(mutated), [(path, _STALE_PHRASES[path][0])])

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
