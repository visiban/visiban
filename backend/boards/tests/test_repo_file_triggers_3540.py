"""A test that reads a file outside ``backend/`` must run when that file changes (#3540).

``backend-test`` is path-gated on ``backend/**``, so an MR that edits only a docs
page, a chart or a frontend file would not run the test that reads it, and the
break would first show on ``main``. Such tests carry ``@pytest.mark.repo_files``
and run in the ``backend-repo-files`` job.

The registry below is the list of those test modules. A new module that reaches
outside ``backend/`` fails here until it is listed with what it reads, and each
listed path must be in the ``changes:`` list of the job that runs it.

Limit: detection is textual and covers test modules only. A read through a
non-test helper is not seen unless the helper's name is in ``_ESCAPES``.
"""

import re
from pathlib import Path

import pytest
from django.test import SimpleTestCase

pytestmark = pytest.mark.repo_files

BACKEND_DIR = Path(__file__).resolve().parents[2]
REPO_ROOT = BACKEND_DIR.parent
CI_FILE = REPO_ROOT / ".gitlab-ci.yml"
JOB = "backend-repo-files"
# GitLab rejects a longer list and creates a failed pipeline with no jobs.
MAX_CHANGES = 50

# The ways a test module reaches the repository root.
_ESCAPES = re.compile(
    r"parents\[[3-9]\]|(\.parent){4}|(BASE_DIR|BACKEND\w*|_DIR)\)?\.parent\b|sample_export\.(DOCS_PAGE|CSV_DIR)"
    r"""|["']\.\.["'],\s*["']\.\.["']"""  # os.path.join(..., "..", "..")
)

_NGINX = ("nginx/app.conf.template", "nginx/app-http.conf.template")
_CONFIGMAP = "helm/visiban/templates/frontend-configmap.yaml"
_TYPES = "frontend/src/types/index.ts"
_FIXTURE = "frontend/src/test/fixtures/entry-requirements-cases.json"

# module (under backend/) -> [(job that runs the reading tests, paths they read)]
REGISTRY = {
    "accounts/tests/test_management_commands.py": [(JOB, ("docs/getting-started/first-boot.md",))],
    "accounts/tests/test_strict_markers_guard_2524.py": [(JOB, (".gitlab-ci.yml", "scripts/pg-matrix-check.sh"))],
    "boards/tests/test_analytics_process_routing_2881.py": [(JOB, (
        *_NGINX, _CONFIGMAP, "scripts/nightly_load_test.py", "docker-compose.prod.yml",
        "helm/visiban/README.md", "docs/**/*",
    ))],
    "boards/tests/test_board_preview_3202.py": [(JOB, ("frontend/src/utils/columnRulesCases.json",))],
    "boards/tests/test_card_extension_group_2905.py": [(JOB, (
        "frontend/src/components/Card/parseCardExtensionSections.ts",
        "docs/architecture/open-core-boundary-extension-points.md",
        "docs/development/card-detail-extensions.md", "docs/api/card-relations.md",
    ))],
    "boards/tests/test_custom_fields.py": [(JOB, ("frontend/src/constants/choiceColors.ts",))],
    "boards/tests/test_demo_boards_are_the_samples_3507.py": [(JOB, ("sample-boards/**/*",))],
    "boards/tests/test_entry_requirements_1923.py": [(JOB, (".gitlab-ci.yml", _FIXTURE))],
    "boards/tests/test_export_import_parity_2973.py": [(JOB, ("scripts/check-suppression-issues.sh",))],
    "boards/tests/test_flow_metrics.py": [(JOB, (
        "docs/development/flow-metric-definitions.md", "docs/features/flow-metrics.md",
    ))],
    "boards/tests/test_import.py": [(JOB, ("sample-boards/**/*",))],
    "boards/tests/test_load_test_fixtures_3620.py": [(JOB, ("scripts/nightly_load_test.py",))],
    "boards/tests/test_metrics_listener_1467.py": [(JOB, ("nginx/**/*", _CONFIGMAP))],
    "boards/tests/test_pg_activity_watch_2536.py": [(JOB, ("scripts/pg-activity-watch.py",))],
    "boards/tests/test_proxy_body_limits.py": [(JOB, (
        *_NGINX, _CONFIGMAP, "frontend/nginx.default.conf", "docker-compose.prod.yml",
    ))],
    "boards/tests/test_recipe_boards_2978.py": [(JOB, ("docs/getting-started/sample-boards.md",))],
    "boards/tests/test_repo_file_triggers_3540.py": [(JOB, (".gitlab-ci.yml",))],
    "boards/tests/test_request_log_nginx.py": [(JOB, (*_NGINX, _CONFIGMAP, "frontend/nginx.default.conf"))],
    "boards/tests/test_sample_endpoints.py": [(JOB, (
        *_NGINX, _CONFIGMAP, _TYPES, "frontend/nginx.default.conf", "frontend/Dockerfile",
        "frontend/Dockerfile.prod",
    ))],
    # Every test there that reads the committed copies is marked slow.
    "boards/tests/test_sample_export_2774.py": [("backend-test-slow", (
        "docs/getting-started/sample-boards.md", "sample-boards/**/*",
    ))],
    "boards/tests/test_schema_generated_names_1874.py": [(JOB, ("scripts/compat-baseline/v1.2.0/openapi.json",))],
    "boards/tests/test_ts_serializer_drift.py": [(JOB, (_TYPES,))],
    # mcp_server tests skip without MCP_SERVER_ENABLED, which only this job sets.
    "mcp_server/tests/test_error_codes.py": [("backend-test-mcp", ("docs/api/mcp.md",))],
    "webhooks/tests/test_dispatch.py": [(JOB, ("docs/api/events.md",))],
}


def _job_changes(job):
    """The ``changes:`` entries of ``job``, read as text (CI has no YAML anchors to expand here)."""
    body = re.search(rf"^{job}:\n(.*?)(?=^\S)", CI_FILE.read_text(), re.M | re.S)
    if body is None:
        return []
    block = re.search(r"changes:[^\n]*\n((?:[ \t]+(?:- (?!if:)|#)[^\n]*\n)+)", body.group(1))
    if block is None:
        return []
    return [line.strip()[2:] for line in block.group(1).splitlines() if line.strip().startswith("- ")]


def _triggers(path, entries):
    return any(path == e or (e.endswith("/**/*") and path.startswith(e[:-4])) for e in entries)


def _escaping_modules():
    found = set()
    for path in BACKEND_DIR.rglob("test*.py"):
        rel = path.relative_to(BACKEND_DIR)
        if ".venv" not in rel.parts and _ESCAPES.search(path.read_text()):
            found.add(rel.as_posix())
    return found


class RepoFileTriggerTests(SimpleTestCase):
    def setUp(self):
        if not CI_FILE.exists():
            self.skipTest("no repository root in this checkout")

    def test_every_module_that_reads_outside_backend_is_registered(self):
        self.assertEqual(sorted(_escaping_modules() - set(REGISTRY)), [])
        self.assertEqual(sorted(m for m in REGISTRY if not (BACKEND_DIR / m).exists()), [])

    def test_registered_modules_mark_the_tests_the_job_runs(self):
        for module, runs in REGISTRY.items():
            if any(job == JOB for job, _ in runs):
                with self.subTest(module):
                    self.assertIn("pytest.mark.repo_files", (BACKEND_DIR / module).read_text())

    def test_every_read_path_triggers_the_job_that_runs_its_test(self):
        for module, runs in REGISTRY.items():
            for job, paths in runs:
                entries = _job_changes(job)
                for path in paths:
                    with self.subTest(module=module, job=job, path=path):
                        self.assertTrue(_triggers(path, entries), f"add {path} to {job} changes:")

    def test_the_trigger_check_rejects_an_unlisted_path(self):
        entries = _job_changes(JOB)
        self.assertTrue(entries)
        self.assertLessEqual(len(entries), MAX_CHANGES)
        self.assertTrue(_triggers("docs/features/anything.md", entries))
        self.assertFalse(_triggers("frontend/src/App.tsx", entries))
