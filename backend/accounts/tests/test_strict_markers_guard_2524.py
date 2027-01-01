"""Guard: an unregistered pytest mark must fail collection (#2524).

``backend/setup.cfg`` lists ``--strict-markers`` in ``addopts``, but a typo'd mark
(``@pytest.mark.slwo``) was observed to only warn under that config, which would
let a mistyped ``slow`` mark silently put an expensive test back on every shard.
The CI pytest commands therefore pass ``--strict-markers`` explicitly; these
tests pin that flag's behavior and that the CI commands still carry it.
"""

import re
import subprocess
import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.repo_files

BACKEND_DIR = Path(__file__).resolve().parents[2]
CI_FILE = BACKEND_DIR.parent / ".gitlab-ci.yml"
PG_MATRIX_SCRIPT = BACKEND_DIR.parent / "scripts" / "pg-matrix-check.sh"


def _pytest(*args):
    return subprocess.run(  # noqa: S603 - fixed argv, no shell
        [sys.executable, "-m", "pytest", "-p", "no:cacheprovider", "-q", "--no-header", *args],
        cwd=BACKEND_DIR,
        capture_output=True,
        text=True,
        timeout=240,
    )


def test_unregistered_mark_errors_at_collection(tmp_path):
    typo = tmp_path / "test_typo.py"
    typo.write_text("import pytest\n\n@pytest.mark.slwo\ndef test_a():\n    pass\n")
    result = _pytest(str(typo), "--strict-markers", "--rootdir", str(BACKEND_DIR))
    output = result.stdout + result.stderr
    assert result.returncode != 0, output
    assert "slwo" in output and "not found in `markers` configuration option" in output


def test_slow_and_migrations_marks_are_registered():
    output = _pytest("--markers").stdout
    assert "@pytest.mark.slow:" in output
    assert "@pytest.mark.migrations:" in output


@pytest.mark.skipif(not CI_FILE.exists(), reason="CI file is not in the backend build context")
def test_ci_backend_pytest_commands_pass_strict_markers():
    text = CI_FILE.read_text()
    for job in ("backend-test", "backend-test-slow", "backend-test-migrations"):
        body = re.search(rf"^{job}:\n(.*?)(?=^\S)", text, re.M | re.S)
        assert body, job
        assert "--strict-markers" in body.group(1), f"{job} must pass --strict-markers explicitly"


def _ci_job(name):
    body = re.search(rf"^{name}:\n(.*?)(?=^\S)", CI_FILE.read_text(), re.M | re.S)
    assert body, name
    return body.group(1)


@pytest.mark.skipif(not CI_FILE.exists(), reason="CI file is not in the backend build context")
def test_ci_slow_job_is_split_into_four_shards_with_distinct_outputs():
    """#2816: every shard runs its own slice and writes its own files."""
    job = _ci_job("backend-test-slow")
    assert re.search(r"^  parallel: 4$", job, re.M)
    for flag in (
        "--splitting-algorithm duration_based_chunks",
        "--durations-path .test_durations",
        "--group $CI_NODE_INDEX",
        "--splits $CI_NODE_TOTAL",
        '-m "slow and not migrations"',
        "--strict-markers --nomigrations",
        "-o faulthandler_timeout=900",
        "--data-file=.coverage.slow-${CI_NODE_INDEX} ",
        "--junitxml=test-results/junit-slow-${CI_NODE_INDEX}.xml",
        "junit: backend/test-results/junit-slow-*.xml",
        "- backend/.coverage.*",
    ):
        assert flag in job, f"backend-test-slow must keep {flag!r}"
    assert "--store-durations" not in job


@pytest.mark.skipif(not CI_FILE.exists(), reason="CI file is not in the backend build context")
def test_ci_backend_test_shards_keep_each_class_on_one_shard():
    """#2818: least_duration spread a setUpTestData class over up to eight shards.

    Each shard that ran any of the class's tests re-ran its setUpTestData, so
    the demo-site seed classes paid one 15-60 s seed per shard. Contiguous
    chunks keep a class (and so its seed) on one shard, or two when a
    chunk boundary falls inside it.
    """
    job = _ci_job("backend-test")
    assert "--splitting-algorithm duration_based_chunks" in job
    assert "least_duration" not in job.split("script:", 1)[1]
    assert "--store-durations" not in job


@pytest.mark.skipif(not PG_MATRIX_SCRIPT.exists(), reason="scripts/ is not in the backend build context")
def test_pg_matrix_groups_stay_a_mix_of_the_suite():
    """#2818: the matrix deliberately does not follow backend-test's algorithm.

    A pipeline runs only one of its groups. Contiguous chunks make some groups
    almost all seed command tests, so those pipelines would check a PostgreSQL
    major against little else.
    """
    script = PG_MATRIX_SCRIPT.read_text()
    assert re.findall(r"--splitting-algorithm[ =](\S+)", script) == ["least_duration"]


@pytest.mark.skipif(not CI_FILE.exists(), reason="CI file is not in the backend build context")
def test_ci_coverage_job_still_optionally_needs_the_slow_job():
    needs = _ci_job("backend-test-coverage")
    assert re.search(r"^    - job: backend-test-slow\n      optional: true$", needs, re.M)


@pytest.mark.skipif(not CI_FILE.exists(), reason="CI file is not in the backend build context")
def test_ci_pg_matrix_legs_pin_marker_selection():
    """#3156: per-push pg-matrix legs skip slow tests; the nightly keeps the full suite.

    The nightly is the only run of the slow tests on every non-default major,
    so it must set an empty PG_TEST_MARKERS (no -m) rather than inherit the default.
    """
    assert 'PG_TEST_MARKERS: "not slow"' in _ci_job("backend-test-pg-matrix")
    assert 'PG_TEST_MARKERS: ""' in _ci_job("backend-test-pg-matrix-nightly")
