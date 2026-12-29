#!/usr/bin/env python3
"""Refuse to publish a release tag whose commit did not pass its own `main` pipeline (#1154).

Why this exists
---------------
GitLab triggers pipelines per ref. Pushing `main` and a `v*` tag at the same
commit starts two independent pipelines, and nothing links them. The tag
pipeline's publish jobs used to be gated only on the test job that happened to
sit in their own `needs:` (`backend-docker-push` <- `backend-test-coverage`,
`frontend-docker-push` <- `frontend-test`), so a tag could publish images, the
Helm chart, the docs and a GitHub release while `playwright-e2e`,
`migration-check`, the SAST gates or anything else was red on that exact
commit. TruePPM shipped a broken release twice from the same gap.

`scripts/release.sh` already refuses to tag unless the pipeline at the merge
commit is green (!947), but that is a client-side check: a tag pushed by hand
skips it, and it reads the pipeline's aggregate `status`, which an
`allow_failure: true` job failing does not turn red. This script is the in-CI
half. The `release-main-pipeline-guard` job runs it in every `v*` tag pipeline,
and every publish job `needs:` that job.

What it checks, and why per job rather than the pipeline status
---------------------------------------------------------------
It resolves the newest `main` pipeline for the tagged SHA (`ref=main`, source
`push` or `web`; never a `schedule` pipeline, which runs a different job set)
and reads that pipeline's jobs, not its top-level status:

* The top-level status of a main pipeline whose manual jobs stayed `manual`
  never resolves cleanly (the `/mass_merge` post-merge hang), and it reads
  `success` when an `allow_failure: true` job failed.
* So every job in the pipeline must be `success` unless it is listed in
  EXEMPT_JOBS below. A failed `allow_failure: true` job (`backend-lint`,
  the SAST analyzers, `oidc-smoke`) refuses the release.
  Deny-by-default is deliberate: an allowlist of required jobs goes stale by
  omission, so a new gate added later would be silently ungated on a release,
  which is the bug class #1154 was filed about.
* ALWAYS_REQUIRED jobs run on every main push pipeline, so their absence is
  itself a refusal (a job deleted or renamed, or its `rules:` narrowed, cannot
  vanish from the gate quietly). Every other job is change-conditional on main
  (`rules: changes:`, #1266): when the merge did not touch its paths it is
  legitimately absent, and that commit's MR pipeline ran it, since the project
  only merges on a green MR pipeline.
* WARN_TOLERATED jobs may finish `failed` when GitLab reports the failure as an
  allowed exit code (`allow_failure: true` on the job object), and only then.
  `dep-scan-osv` exits 2 for a MEDIUM/LOW advisory by design; exit 1 (HIGH or
  CRITICAL) is reported as `allow_failure: false` and still refuses.

Patch releases from a `release/X.Y` branch
------------------------------------------
A patch release is cut from a `release/X.Y` branch, whose commits never get a
`main` pipeline. For a `vX.Y.Z` tag with Z >= 1, and only when ten minutes or the
not-found wait below, whichever is longer, end with no main pipeline at the
commit, the guard judges the merge-request pipeline at that commit instead. A
main pipeline that exists is always the only judge: a red one never falls back,
and neither does one of a source the guard does not accept. All of these must
hold, read from the API, or the guard refuses:

* The tag exists, is protected, and points at the checked-out commit.
* The commit is the head of a merge request (the commit that pipeline tested,
  not the merge commit) from a branch of this project, targeting exactly
  `release/X.Y`, and that merge request is merged.
* `release/X.Y` is protected, and Developers can neither push nor merge to it.
* The merge request's diff starts at the previous release, `vX.Y.(Z-1)`, whose
  tag is protected too and whose own tag pipeline has this guard green: a tag
  that was refused is no base to build on. `rules: changes:` and the commit scans in a merge-request
  pipeline see only that diff, so this is what makes the pipeline cover
  everything new since a release that passed. One merge request must therefore
  carry the whole patch release, version bumps included.
* That pipeline started after the merge request's diff was last computed. GitLab
  recomputes it when the target branch is changed, so a pipeline that ran
  against another target does not count.
* The newest merge-request pipeline at the commit has every MR_REQUIRED job, and
  every job in it is judged by the same rules as a main pipeline's. It must be
  finished: this path does not wait for running jobs.

MR_REQUIRED is ALWAYS_REQUIRED with `gitleaks-commits` in place of the main-only
`gitleaks-history`. A job absent because the diff does not touch its paths is
accepted, as on main. An MR_REQUIRED job never is: the test jobs carry a rule
that runs them in every merge request into `release/X.Y`, whatever it touches,
because on main they run on every push.

Fail closed
-----------
No pipeline to judge, an API error, a non-JSON or wrongly shaped response, an
unknown job status, a missing required job, or a pipeline still running when
the timeout expires all refuse to publish. Nothing here ever reads "cannot
see" as "fine". There is no bypass variable, and the commit judged is the
one the job checked out: a CI_COMMIT_SHA or --sha pointing anywhere else
(a pipeline variable can override CI_COMMIT_SHA) refuses. The guard gates
only the tag pipeline; on main, docs-build leaves out any docs version whose
tag or tag guard has not passed, and publishes nothing while .env.example
names a release in that state (#1997, #2019), so no release merge (GA minor,
patch or pre-release) can publish a release's docs before its tag does. To get past a refusal, fix the
main pipeline: retry the failed job there (or fix forward and re-tag), then
retry `release-main-pipeline-guard` in the tag pipeline. See
docs/maintainers/known-ci-failures.md.

Usage
-----
  python3 scripts/wait-for-main-pipeline.py [--sha SHA]          # SHA defaults to $CI_COMMIT_SHA
  python3 scripts/wait-for-main-pipeline.py --check-ci-file .gitlab-ci.yml
  python3 scripts/wait-for-main-pipeline.py --self-test

`--check-ci-file` keeps the lists below in step with `.gitlab-ci.yml`. Each
of these fails it:
  * a listed name that is not a job, or a job in two contradictory lists
  * a PUBLISH_JOBS entry whose `needs:` lacks the guard, or has it with
    `optional: true`
  * an ALWAYS_REQUIRED job that does not run automatically on every main
    pipeline, for example because its main rule gained `changes:` or
    `when: manual`
  * an MR_REQUIRED job that does not run automatically in every merge-request
    pipeline into a `release/X.Y` branch, for example because it only has a
    `changes:` rule there
  * a job outside EXEMPT_JOBS that can be `manual` on main, or in a
    merge-request pipeline into a `release/X.Y` branch
  * an unlisted job that can run on a tag pipeline and either sits in the
    `deploy` stage or `needs:` a publish job; it must be in PUBLISH_JOBS or
    TAG_READONLY
The two list assumptions matter because a drift there would surface only at
tag time, and the guard reads its lists from the tagged commit, so that tag
could never pass.

How it reads `rules:`: line by line, through `extends:` and resolved `<<:`
anchors, first match wins. Each `if:` is evaluated as `||` of `&&` of
comparisons on CI_PIPELINE_SOURCE, CI_COMMIT_TAG, CI_COMMIT_BRANCH and
CI_MERGE_REQUEST_* (of those, only the target branch by value). Anything else (another variable, parentheses, an
unresolvable merge, an inline or !reference rules value) is "unknown", and
unknown always resolves toward a failure: tag-runnable for discovery, and not
"always" or possibly-manual for the list checks. It does not model `exists:`
or `changes:` contents.

One shape it still cannot see, and does not claim to: a job that publishes
from a non-deploy stage and needs no publish job.

Environment
-----------
  CI_API_V4_URL, CI_PROJECT_ID, CI_COMMIT_SHA, CI_DEFAULT_BRANCH, CI_COMMIT_TAG:
      supplied by GitLab CI.
  GITLAB_API_TOKEN (required): a personal access token with the `read_api`
      scope, owned by an account with Reporter role or higher on the project
      (a dedicated bot user, not a maintainer's own account), stored masked +
      protected. Not a project or group access token: on GitLab.com those
      need Premium, and the `visiban` group is on the Free plan. Sent as
      PRIVATE-TOKEN and never printed.
      Unset = refuse, before any request is made. Why a token at all:
      * CI_JOB_TOKEN cannot do this. The pipelines list is not in GitLab's
        job-token endpoint allowlist, and a rejected JOB-TOKEN header turns
        even a public read into a 401 (TruePPM #4040, Visiban #1694). It is
        never sent.
      * Anonymous reads work on a public project but are not reliable enough
        to gate a release on. gitlab.com rate-limits unauthenticated API
        traffic per IP per hour (`ratelimit-name: unauthenticated_traffic_per_ip`).
        A 45-minute poll from a shared runner IP spends that budget alongside
        every other tenant behind the same IP. While writing this, about 60
        reads from one workstation drew 429s with `retry-after` near an hour.
        A refusal caused by someone else's traffic is noise, so the guard
        requires the authenticated limit. It is also the only option for the
        private enterprise mirror, which receives every tag.
  MAIN_PIPELINE_GUARD_TIMEOUT_SECONDS (default 2700): total wait for the main
      pipeline's jobs to finish. A main pipeline takes about 30 minutes (2026-12).
  MAIN_PIPELINE_GUARD_NOT_FOUND_SECONDS (default 600): how long to wait for a
      main pipeline to exist at all before refusing, or before judging the
      merge-request pipeline of a patch release. A tag on a commit that is
      not on main would otherwise hold a runner for the full timeout.
  MAIN_PIPELINE_GUARD_POLL_SECONDS (default 30): seconds between polls.
  MAIN_PIPELINE_GUARD_MAX_API_ERRORS (default 5): consecutive transient API
      failures (network, 5xx, 429, non-JSON) tolerated before refusing. A
      401/403/404 refuses at once: retrying cannot change it.
None of these knobs can turn a refusal into a pass.

Exit codes: 0 publish may proceed, 1 refused (or a --check-ci-file/--self-test
failure), 2 invocation error (missing CI environment, bad knob value).
"""

from __future__ import annotations

import io
import json
import os
import re
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from contextlib import redirect_stderr, redirect_stdout
from typing import Callable

from _paths import PathEscapeError, cli_roots, resolve_within

GUARD_JOB = "release-main-pipeline-guard"

# Present in every main push pipeline (unconditional `$CI_COMMIT_BRANCH ==
# $CI_DEFAULT_BRANCH` rule). Missing from the pipeline = refuse. A parallel
# job (`backend-test`, `parallel: 8`; `backend-test-slow`, `parallel: 4`)
# matches its `name i/n` instances, and every instance must pass.
ALWAYS_REQUIRED = (
    # Test suites: the publish path's own historical `needs:`, plus the rest.
    "backend-test",
    "backend-test-coverage",
    # The full migration apply moved out of the backend-test shards (#2490).
    "backend-test-migrations",
    # Slow seed/sample tests (#2524): created on every default-branch push.
    "backend-test-slow",
    "backend-test-git-lens",
    "backend-test-mcp",
    "frontend-test",
    # Lint-stage gates that run on every main pipeline.
    "docs-version-accuracy",
    "suppressions-check",
    # Security. The two GitLab analyzer components (`semgrep-sast`,
    # `secret_detection`) are `allow_failure: true` and exit 0 on findings; the
    # `*-gate` jobs read their reports and block. A crashed analyzer means no
    # scan ran, so both halves are required on a release.
    "semgrep-sast",
    "sast-severity-gate",
    "secret_detection",
    "secret-detection-gate",
    "gitleaks-scan",
    "gitleaks-history",
    "dep-scan-osv",
)

# Must be present in the merge-request pipeline a patch release is judged by.
# `gitleaks-history` runs on main only; `gitleaks-commits` scans every commit the
# merge request adds, which is every commit since the previous release.
MR_REQUIRED = tuple("gitleaks-commits" if name == "gitleaks-history" else name for name in ALWAYS_REQUIRED)

# Jobs that may finish `failed` on a release commit only when GitLab reports
# the failure as allowed (`allow_failure: true` on the job object, which is
# what an `allow_failure: exit_codes:` match produces).
WARN_TOLERATED = {
    "dep-scan-osv": "exit 2 is the MEDIUM/LOW/unscored warn tier, non-blocking by "
    "design (#1288); exit 1 (HIGH/CRITICAL) reports allow_failure: false and refuses",
    "pages": "exit 3 is a deliberate skip: on the release merge commit the build leaves out "
    "the release whose tag does not exist yet, and publishing it would roll the site back (#2019); "
    "any other failure reports allow_failure: false and refuses",
}

# Jobs whose status says nothing about the commit. Every job NOT listed here
# must be `success` if it is in the main pipeline, whatever its allow_failure.
EXEMPT_JOBS = {
    GUARD_JOB: "the guard itself; a no-op on branch pipelines",
    "cache-warm-pip": "primes the CI dependency cache; no verdict on the code",
    "cache-warm-pip-test": "primes the CI dependency cache; no verdict on the code",
    "cache-warm-npm": "primes the CI dependency cache; no verdict on the code",
    "backend-docker-push": "publishes :main/:<sha>, not a check; the tag pipeline rebuilds",
    "frontend-docker-push": "publishes :main/:<sha>, not a check; the tag pipeline rebuilds",
    "backend-benchmark": "manual, on-demand tool (allow_failure: true); never runs unless played",
    "nightly-load-test": "manual on main; the real run is its own schedule",
    "seed-demo-data": "manual, on-demand tool for the hosted demo",
    "image-attest-backfill": "manual, on-demand re-attestation of already-published images",
}

# Every job that writes to a registry, GitLab Pages or GitHub on a release
# tag. Each must list GUARD_JOB in its `needs:` directly (not only through a
# chain), so removing an upstream need can never ungate it.
PUBLISH_JOBS = (
    "backend-docker-push",
    "frontend-docker-push",
    "backend-docker-push-arm64",
    "frontend-docker-push-arm64",
    "backend-manifest",
    "frontend-manifest",
    "backend-image-attest",
    "frontend-image-attest",
    "helm-publish",
    "github-release",
    "pages",
)

# Jobs that run on a release tag in the deploy stage (or after a publish job)
# but write nothing anywhere, so they need no guard. --check-ci-file fails on
# any tag-runnable deploy-stage job that is in neither this nor PUBLISH_JOBS.
TAG_READONLY = {
    "arm64-runner-preflight": "reads the Runners API so the arm64 legs fail fast instead of hanging",
    "latest-tag-stability-check": "reads the registries to check :latest after the manifests",
}

ACCEPTED_SOURCES = ("push", "web")
IN_PROGRESS = frozenset(
    {"created", "waiting_for_resource", "preparing", "pending", "running", "scheduled", "canceling"}
)
FAILED_STATES = frozenset({"failed", "canceled", "skipped", "manual"})
PER_PAGE = 100
MAX_PAGES = 20

MR_FALLBACK_MIN_WAIT = 600  # seconds a main pipeline gets to appear, whatever the not-found knob says
_TIMESTAMP = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z")
# A stable patch tag, the only kind cut from a release/X.Y branch.
_PATCH_TAG = re.compile(r"v([0-9]+\.[0-9]+)\.([1-9][0-9]*)")
# A plain merge-request pipeline. `/merge` and `/train` refs test a commit that is not the head.
_MR_REF = re.compile(r"refs/merge-requests/([0-9]+)/head")

_PARALLEL_SUFFIX = re.compile(r"(?: \d+/\d+|: \[.*\])$")


class ApiError(Exception):
    """Any failure to read a usable answer from the GitLab API.

    `definitive` marks an answer that retrying cannot change (401/403/404 and
    other 4xx except 408/429): the guard refuses at once instead of polling.
    Everything else (network, 5xx, 429 rate limiting, a non-JSON proxy page)
    is retried up to MAIN_PIPELINE_GUARD_MAX_API_ERRORS consecutive times.
    """

    def __init__(self, message: str, definitive: bool = False):
        super().__init__(message)
        self.definitive = definitive


Fetch = Callable[[str, dict], bytes]


def _urllib_fetch(url: str, headers: dict) -> bytes:
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:  # noqa: S310 - https API URL from CI
            return resp.read()
    except urllib.error.HTTPError as exc:
        hint = ""
        if exc.code in (401, 403, 404):
            hint = " (is GITLAB_API_TOKEN valid, unexpired, with read_api and Reporter?)"
        definitive = 400 <= exc.code < 500 and exc.code not in (408, 429)
        raise ApiError(f"HTTP {exc.code} from {url}{hint}", definitive=definitive) from None
    except (urllib.error.URLError, OSError) as exc:
        raise ApiError(f"request to {url} failed: {type(exc).__name__}") from None


class GitLab:
    def __init__(self, api_url: str, project_id: str, token: str | None, fetch: Fetch = _urllib_fetch):
        self.base = f"{api_url.rstrip('/')}/projects/{urllib.parse.quote(str(project_id), safe='')}"
        self.project_id = str(project_id)
        self.token = token or None
        self.fetch = fetch

    def _get(self, path: str, params: dict) -> object:
        url = f"{self.base}{path}?{urllib.parse.urlencode(params)}"
        headers = {"Accept": "application/json", "User-Agent": "visiban-release-main-pipeline-guard"}
        if self.token:
            headers["PRIVATE-TOKEN"] = self.token
        body = self.fetch(url, headers)
        try:
            return json.loads(body)
        except (ValueError, UnicodeDecodeError):
            raise ApiError(f"non-JSON response from {url}") from None

    def latest_main_pipeline(self, sha: str, ref: str) -> dict | None:
        data = self._get(
            "/pipelines", {"ref": ref, "sha": sha, "order_by": "id", "sort": "desc", "per_page": PER_PAGE}
        )
        if not isinstance(data, list) or not all(isinstance(p, dict) and "id" in p for p in data):
            raise ApiError("pipelines response is not a list of pipeline objects")
        # Retried or re-run pipelines at one SHA: pick the newest deterministically,
        # by id, among the sources that run main's full job set.
        candidates = [p for p in data if p.get("source") in ACCEPTED_SOURCES and p.get("sha", sha) == sha]
        return max(candidates, key=lambda p: p["id"]) if candidates else None

    def merge_request_pipelines(self, sha: str) -> list[tuple[int, dict]]:
        """(merge request iid, pipeline) for each merge-request pipeline that tested exactly `sha`, newest first."""
        data = self._get(
            "/pipelines",
            {"sha": sha, "source": "merge_request_event", "order_by": "id", "sort": "desc", "per_page": PER_PAGE},
        )
        if not isinstance(data, list) or not all(isinstance(p, dict) and isinstance(p.get("id"), int) for p in data):
            raise ApiError("pipelines response is not a list of pipeline objects")
        out = []
        for p in data:
            m = _MR_REF.fullmatch(str(p.get("ref")))
            if m and p.get("source") == "merge_request_event" and p.get("sha") == sha:
                out.append((int(m.group(1)), p))
        return sorted(out, key=lambda item: item[1]["id"], reverse=True)

    def has_pipeline(self, sha: str, ref: str) -> bool:
        """Whether `ref` has any pipeline at `sha`, whatever its source."""
        data = self._get("/pipelines", {"ref": ref, "sha": sha, "per_page": 1})
        if not isinstance(data, list):
            raise ApiError("pipelines response is not a list of pipeline objects")
        return bool(data)

    def passed_guard(self, tag: str, sha: str) -> bool:
        """Whether the newest pipeline of `tag` at `sha` has a green release guard."""
        pipeline = self.latest_main_pipeline(sha, tag)
        return pipeline is not None and any(
            j["name"] == GUARD_JOB and j["status"] == "success" for j in self.jobs(pipeline["id"])
        )

    def diff_computed_at(self, iid: int, head: str, base: str) -> str | None:
        """When the merge request's current diff was computed, or None if that diff is not base..head."""
        data = self._get(f"/merge_requests/{int(iid)}/versions", {"per_page": PER_PAGE})
        if not isinstance(data, list) or not all(isinstance(v, dict) and isinstance(v.get("id"), int) for v in data):
            raise ApiError("merge request versions response is not a list of version objects")
        newest = max(data, key=lambda v: v["id"], default={})
        if newest.get("head_commit_sha") != head or newest.get("base_commit_sha") != base:
            return None
        return newest.get("created_at")

    def _object(self, path: str, what: str) -> dict:
        data = self._get(path, {})
        if not isinstance(data, dict):
            raise ApiError(f"{what} response is not an object")
        return data

    def merge_request(self, iid: int) -> dict:
        return self._object(f"/merge_requests/{int(iid)}", "merge request")

    def branch(self, name: str) -> dict:
        return self._object(f"/repository/branches/{urllib.parse.quote(name, safe='')}", "branch")

    def protected_tag_commit(self, name: str) -> str | None:
        """The commit a tag points at, or None unless the tag is protected."""
        data = self._object(f"/repository/tags/{urllib.parse.quote(name, safe='')}", "tag")
        commit = data.get("commit")
        if data.get("name") != name or data.get("protected") is not True or not isinstance(commit, dict):
            return None
        return commit.get("id") or None

    def jobs(self, pipeline_id: int) -> list[dict]:
        out: list[dict] = []
        for page in range(1, MAX_PAGES + 1):
            data = self._get(
                f"/pipelines/{int(pipeline_id)}/jobs",
                {"per_page": PER_PAGE, "page": page, "include_retried": "false"},
            )
            if not isinstance(data, list) or not all(
                isinstance(j, dict) and "name" in j and "status" in j and "id" in j for j in data
            ):
                raise ApiError("jobs response is not a list of job objects")
            out.extend(data)
            if len(data) < PER_PAGE:
                return out
        raise ApiError(f"more than {MAX_PAGES * PER_PAGE} jobs; refusing to judge a partial list")


def base_name(job_name: str) -> str:
    return _PARALLEL_SUFFIX.sub("", job_name)


def evaluate(
    jobs: list[dict],
    required: tuple = ALWAYS_REQUIRED,
    missing: str = "not in the main pipeline, but it runs on every main pipeline",
) -> tuple[str, list[str], list[str], list[str]]:
    """Return (verdict, problems, waiting, notes); verdict is PASS, WAIT or REFUSE."""
    if not jobs:
        return "WAIT", [], ["the pipeline has no jobs yet"], []
    # include_retried=false already hides retried attempts; keep only the newest
    # job per name anyway, so a retried-then-green job can never read as failed
    # (or a retried-then-red one as green) if the API ever returns both.
    latest: dict[str, dict] = {}
    for job in jobs:
        prev = latest.get(job["name"])
        if prev is None or job["id"] > prev["id"]:
            latest[job["name"]] = job
    present = {base_name(n) for n in latest}

    problems: list[str] = []
    waiting: list[str] = []
    notes: list[str] = []
    for name in required:
        if name not in present:
            problems.append(f"{name}: {missing}")
    for name in sorted(latest):
        job = latest[name]
        base = base_name(name)
        if base in EXEMPT_JOBS:
            continue
        status = job["status"]
        allowed = job.get("allow_failure") is True
        if status == "success":
            continue
        if status in IN_PROGRESS:
            waiting.append(f"{name}: {status}")
        elif status == "failed" and allowed and base in WARN_TOLERATED:
            notes.append(f"{name}: failed with an allowed exit code, tolerated ({WARN_TOLERATED[base]})")
        elif status in FAILED_STATES:
            suffix = " (allow_failure: true, still required on a release)" if allowed else ""
            problems.append(f"{name}: {status}{suffix}")
        else:
            problems.append(f"{name}: unknown status {status!r}; refusing rather than guessing")
    if problems:
        return "REFUSE", problems, waiting, notes
    if waiting:
        return "WAIT", problems, waiting, notes
    return "PASS", problems, waiting, notes


def release_mr_pipeline(gl: GitLab, sha: str, tag: str, ref: str) -> tuple[dict | None, list[str]]:
    """The merge-request pipeline a patch release may be judged by, or (None, why not).

    Every condition is compared to the exact expected value, so a field the API
    leaves out reads as "no", never as "fine". See the module docstring for why
    each one is there.
    """
    m = _PATCH_TAG.fullmatch(tag)
    if not m:
        return None, [f"{tag!r} is not a vX.Y.Z patch tag (Z >= 1)"]
    target, previous = f"release/{m.group(1)}", f"v{m.group(1)}.{int(m.group(2)) - 1}"

    if gl.has_pipeline(sha, ref):
        return None, [f"{ref} has a pipeline at {sha} that the guard cannot judge; re-run it on {ref}"]
    candidates = gl.merge_request_pipelines(sha)
    if not candidates:
        return None, [
            f"no merge-request pipeline tested {sha} (tag the head commit of the merge request into "
            f"{target}, not its merge commit)"
        ]
    if gl.protected_tag_commit(tag) != sha:
        return None, [f"{tag} is not a protected tag pointing at {sha}"]
    branch = gl.branch(target)
    if not (
        branch.get("name") == target
        and branch.get("protected") is True
        and branch.get("developers_can_push") is False
        and branch.get("developers_can_merge") is False
    ):
        return None, [f"{target} must be a protected branch that only Maintainers can push and merge to"]
    base = gl.protected_tag_commit(previous)
    if not base:
        return None, [f"the previous release {previous} is not a protected tag"]
    if not gl.passed_guard(previous, base):
        return None, [f"the pipeline of the previous release {previous} has no green {GUARD_JOB}"]

    problems: list[str] = []
    for iid in dict.fromkeys(iid for iid, _ in candidates):
        mr = gl.merge_request(iid)
        refs = mr.get("diff_refs")
        diff_base = refs.get("base_sha") if isinstance(refs, dict) else None
        why = [
            text
            for ok, text in (
                (mr.get("target_branch") == target, f"targets {mr.get('target_branch')!r}, not {target!r}"),
                (mr.get("state") == "merged", f"is {mr.get('state')!r}, not merged"),
                (mr.get("sha") == sha, f"has its head at {mr.get('sha')}, not at the tagged commit"),
                (
                    str(mr.get("source_project_id")) == gl.project_id
                    and str(mr.get("target_project_id")) == gl.project_id,
                    "does not come from a branch of this project",
                ),
                (
                    diff_base == base,
                    f"has a diff that starts at {diff_base}, not at {previous} ({base}), so its pipeline "
                    "did not cover the whole patch release",
                ),
            )
            if not ok
        ]
        if not why:
            # candidates are newest first: an older green pipeline cannot stand in for a newer one.
            pipeline = next(p for i, p in candidates if i == iid)
            started, computed = str(pipeline.get("created_at")), str(gl.diff_computed_at(iid, sha, base))
            if _TIMESTAMP.fullmatch(started) and _TIMESTAMP.fullmatch(computed) and started >= computed:
                return pipeline, []
            why = [
                f"has pipeline {pipeline['id']}, which did not start after its diff was last computed (was the "
                "target branch changed?); run a new pipeline in the merge request"
            ]
        problems += [f"merge request !{iid} {text}" for text in why]
    return None, problems


def judge_release_mr(
    gl: GitLab, sha: str, tag: str, ref: str, *, poll: int, max_errors: int, sleep: Callable[[float], None]
) -> int:
    """Judge a patch release that has no main pipeline by its merge-request pipeline. 0 = publish may proceed."""
    errors = 0
    while True:
        try:
            pipeline, problems = release_mr_pipeline(gl, sha, tag, ref)
            jobs = gl.jobs(pipeline["id"]) if pipeline else []
            break
        except ApiError as exc:
            errors += 1
            print(f"API error ({errors}/{max_errors}): {exc}", file=sys.stderr)
            if exc.definitive or errors >= max_errors:
                print(
                    f"REFUSED: could not read the merge request that {tag} was cut from. "
                    "Not being able to see its pipeline is not proof it passed.",
                    file=sys.stderr,
                )
                return 1
            sleep(poll)
    if pipeline is None:
        print(f"REFUSED: {tag} has no main pipeline and no merge-request pipeline that can stand in for it:",
              file=sys.stderr)
    else:
        print(f"Merge-request pipeline {pipeline['id']} ({pipeline.get('ref')}): {pipeline.get('web_url', '')}")
        verdict, problems, waiting, notes = evaluate(
            jobs, MR_REQUIRED, "not in the merge-request pipeline, but a patch release needs it"
        )
        if verdict == "PASS":
            for note in notes:
                print(f"note: {note}")
            print(f"OK: every required job in merge-request pipeline {pipeline['id']} at {sha} succeeded; "
                  "publish may proceed.")
            return 0
        problems = problems + [f"{line} (not finished)" for line in waiting]
        print(f"REFUSED: merge-request pipeline {pipeline['id']} at {sha} is not green:", file=sys.stderr)
    for line in problems:
        print(f"  - {line}", file=sys.stderr)
    print(f"Fix the cause, then retry {GUARD_JOB} here. See docs/maintainers/known-ci-failures.md.", file=sys.stderr)
    return 1


def wait_for_main(
    gl: GitLab,
    sha: str,
    ref: str,
    *,
    tag: str = "",
    timeout: int,
    not_found_timeout: int,
    poll: int,
    max_errors: int,
    sleep: Callable[[float], None] = time.sleep,
    clock: Callable[[], float] = time.monotonic,
) -> int:
    start = clock()
    patch = _PATCH_TAG.fullmatch(tag) is not None
    if patch:
        not_found_timeout = max(not_found_timeout, MR_FALLBACK_MIN_WAIT)
    errors = 0
    last_wait: list[str] = []
    seen_pipeline: int | None = None
    while True:
        elapsed = clock() - start
        found = True
        try:
            pipeline = gl.latest_main_pipeline(sha, ref)
            if pipeline is None:
                found = False
                verdict = "WAIT"
                problems: list[str] = []
                notes: list[str] = []
                last_wait = [f"no {ref} pipeline (source {'/'.join(ACCEPTED_SOURCES)}) for {sha} yet"]
            else:
                if pipeline["id"] != seen_pipeline:
                    seen_pipeline = pipeline["id"]
                    print(
                        f"Main pipeline {pipeline['id']} ({pipeline.get('source')}, status "
                        f"{pipeline.get('status')}): {pipeline.get('web_url', '')}"
                    )
                verdict, problems, last_wait, notes = evaluate(gl.jobs(pipeline["id"]))
            errors = 0
        except ApiError as exc:
            errors += 1
            print(f"API error ({errors}/{max_errors}): {exc}", file=sys.stderr)
            if exc.definitive or errors >= max_errors:
                why = "a definitive API error" if exc.definitive else f"{errors} consecutive API failures"
                print(
                    f"REFUSED: could not read the {ref} pipeline for {sha} ({why}). "
                    "Not being able to see the pipeline is not proof it passed.",
                    file=sys.stderr,
                )
                return 1
            verdict, problems, notes = "ERROR", [], []
            last_wait = [f"last API error: {exc}"]

        if verdict == "PASS":
            for note in notes:
                print(f"note: {note}")
            print(f"OK: every required job in {ref} pipeline {seen_pipeline} at {sha} succeeded; publish may proceed.")
            return 0
        if verdict == "REFUSE":
            print(f"REFUSED: {ref} pipeline {seen_pipeline} at {sha} is not green:", file=sys.stderr)
            for line in problems:
                print(f"  - {line}", file=sys.stderr)
            print(
                "Fix main (retry the failed job in that pipeline, or fix forward and re-tag), then "
                f"retry {GUARD_JOB} here. See docs/maintainers/known-ci-failures.md.",
                file=sys.stderr,
            )
            return 1
        if not found and elapsed >= not_found_timeout:
            if patch:
                print(f"No {ref} pipeline for {sha} after {int(elapsed)}s. {tag} is a patch tag, so checking "
                      "the merge request it was cut from.")
                return judge_release_mr(gl, sha, tag, ref, poll=poll, max_errors=max_errors, sleep=sleep)
            print(
                f"REFUSED: no {ref} pipeline for {sha} after {int(elapsed)}s. Is the tagged commit on "
                f"{ref}? Release tags must point at a commit whose {ref} pipeline ran.",
                file=sys.stderr,
            )
            return 1
        if elapsed >= timeout:
            print(f"REFUSED: still waiting after {int(elapsed)}s (timeout {timeout}s):", file=sys.stderr)
            for line in last_wait:
                print(f"  - {line}", file=sys.stderr)
            return 1
        if verdict == "WAIT":
            shown = ", ".join(last_wait[:5]) + (f" (+{len(last_wait) - 5} more)" if len(last_wait) > 5 else "")
            print(f"[{int(elapsed)}s] waiting: {shown}")
        sleep(poll)


# ─── --check-ci-file ──────────────────────────────────────────────────────────

_TOP_KEY = re.compile(r"^([^\s#][^#]*?):\s*(?:&([\w.-]+))?\s*(?:#.*)?$")
_ANCHORS = "\0anchors"  # pseudo-block: anchor name -> top-level key that defines it


def _all_blocks(text: str) -> dict[str, list[str]]:
    """Top-level key -> its indented lines, hidden templates (`.name`) included."""
    blocks: dict[str, list[str]] = {}
    anchors: list[str] = []
    current: str | None = None
    for line in text.splitlines():
        if line and not line[0].isspace() and not line.startswith("#"):
            m = _TOP_KEY.match(line)
            current = m.group(1).strip().strip("'\"") if m else None
            if current is not None:
                blocks[current] = []
                if m.group(2):
                    anchors.append(f"{m.group(2)}={current}")
            continue
        if current is not None:
            blocks[current].append(line)
    blocks[_ANCHORS] = anchors
    return blocks


def _job_blocks(text: str) -> dict[str, list[str]]:
    return {k: v for k, v in _all_blocks(text).items() if not k.startswith((".", "\0"))}


def _parents(blocks: dict[str, list[str]], name: str) -> tuple[list[str], bool]:
    """(keys to inherit from, in lookup order; whether a `<<:` merge could not be resolved).

    A YAML `<<: *anchor` merge is applied before `extends:`, so its keys rank
    above every extended template; among extended templates the last wins."""
    anchors = dict(a.split("=", 1) for a in blocks.get(_ANCHORS, []))
    merged, unresolved = [], False
    for line in blocks[name]:
        m = re.match(r"^  <<:\s*\*([\w.-]+)\s*$", line)
        if m:
            if m.group(1) in anchors:
                merged.append(anchors[m.group(1)])
            else:
                unresolved = True
        elif re.match(r"^  <<:", line):
            unresolved = True
    ext = _section(blocks[name], "extends")
    extended = re.findall(r"[.\w][\w.:-]*", " ".join(ext)) if ext else []
    return merged + list(reversed(extended)), unresolved


_NOT_JOBS = frozenset({"stages", "workflow", "variables", "default", "include", "image", "services", "cache"})


def _section(block: list[str], key: str) -> list[str] | None:
    """The job-level `key:` (two-space indent) as [inline value, child lines...], or None."""
    for i, line in enumerate(block):
        m = re.match(rf"^  {re.escape(key)}:(.*)$", line)
        if not m:
            continue
        out = [m.group(1).split("#", 1)[0]]
        for nxt in block[i + 1 :]:
            if not nxt.strip() or nxt.lstrip().startswith("#"):
                continue
            if len(nxt) - len(nxt.lstrip()) <= 2:
                break
            out.append(nxt.split("#", 1)[0])
        return out
    return None


def _needs_text(block: list[str]) -> str:
    sec = _section(block, "needs")
    return " ".join(sec) if sec else ""


def _effective(blocks: dict[str, list[str]], name: str, key: str, seen: frozenset = frozenset()) -> list[str] | None:
    """`key` for a job, following `extends:` (own value first, then the last template that sets it)."""
    if name in seen or name not in blocks:
        return None
    own = _section(blocks[name], key)
    if own is not None:
        return own
    for parent in _parents(blocks, name)[0]:
        found = _effective(blocks, parent, key, seen | {name})
        if found is not None:
            return found
    return None


def _has_merge_key(blocks: dict[str, list[str]], name: str, seen: frozenset = frozenset()) -> bool:
    """True if the job or anything it inherits from has a `<<:` merge this reader cannot resolve."""
    if name in seen or name not in blocks:
        return False
    parents, unresolved = _parents(blocks, name)
    return unresolved or any(_has_merge_key(blocks, p, seen | {name}) for p in parents)


def _rule_items(rules: list[str]) -> list[str] | None:
    """Split a `rules:` section into its list items; None when it cannot be split."""
    items: list[str] = []
    item_indent: int | None = None
    for line in rules[1:]:
        m = re.match(r"^(\s*)- ", line)
        if m and (item_indent is None or len(m.group(1)) == item_indent):
            item_indent = len(m.group(1))
            items.append(line)
        elif items:
            items[-1] += "\n" + line
    if not items and rules[0].strip():
        return None  # an inline, anchored or !reference rules value
    return items


_RELEASE_BRANCH = re.compile(r"release/[0-9]+\.[0-9]+")
RELEASE_BRANCH_SAMPLES = ("release/1.3", "release/2.0", "release/10.12")
_ATOM_EQ = re.compile(r"""^\$(\w+)\s*(==|!=|=~|!~)\s*(.+)$""")


def _atom(atom: str, ctx: str) -> bool | None:
    """Can one `if:` comparison be true in a `ctx` pipeline ("tag": a v* tag push;
    "main": a push to the default branch; "mr": a merge request into release/X.Y)?
    None = this reader cannot tell."""
    atom = atom.strip().strip("()").strip()
    m = _ATOM_EQ.match(atom)
    if m:
        var, op, val = m.group(1), m.group(2), m.group(3).strip().strip("'\"")
    elif re.fullmatch(r"\$\w+", atom):
        var, op, val = atom[1:], "set", ""
    else:
        return None
    if var == "CI_PIPELINE_SOURCE" and op in ("==", "!="):
        # A tag pipeline's source is `push`. A main pipeline the guard may judge
        # is `push` or `web` (ACCEPTED_SOURCES): true for both is True, for
        # neither is False, and for only one is "possibly" (None).
        sources = {"tag": ("push",), "mr": ("merge_request_event",)}.get(ctx, ACCEPTED_SOURCES)
        results = {(src == val) == (op == "==") for src in sources}
        return results.pop() if len(results) == 1 else None
    if var == "CI_COMMIT_TAG":
        if ctx == "tag":
            return None if op in ("!=", "!~") else True
        return op in ("!=", "!~")  # unset on a branch or merge-request pipeline
    if var == "CI_COMMIT_BRANCH":
        if ctx in ("tag", "mr"):
            return op in ("!=", "!~")  # unset on a tag or merge-request pipeline
        if op == "set":
            return True
        if val in ("$CI_DEFAULT_BRANCH", "main"):
            return op == "=="
        if op == "==" and val.startswith("$") is False:
            return False
        return None
    if var.startswith("CI_MERGE_REQUEST") or var == "CI_OPEN_MERGE_REQUESTS":
        if ctx != "mr":
            return op in ("!=", "!~")
        if op == "set":
            return True
        return _target_branch_matches(op, val) if var == "CI_MERGE_REQUEST_TARGET_BRANCH_NAME" else None
    return None


def _target_branch_matches(op: str, val: str) -> bool | None:
    """One comparison on the target branch, for a merge request into any release/X.Y branch.

    True or False only when it holds, or fails, for every sample line: a rule
    written for one line (`== "release/1.3"`) must not read as covering the next."""
    if op in ("=~", "!~"):
        m = re.fullmatch(r"/(.*)/", val)
        if not m:
            return None
        try:
            hits = {re.search(m.group(1), b) is not None for b in RELEASE_BRANCH_SAMPLES}
        except re.error:
            return None
    elif val in ("$CI_DEFAULT_BRANCH", "main"):
        hits = {False}
    elif val.startswith("$"):
        return None
    else:
        # A release line can be named, but never all of them.
        hits = {False} if not _RELEASE_BRANCH.fullmatch(val) else {True, False}
    if len(hits) != 1:
        return None
    return hits.pop() == (op in ("==", "=~"))


def _cond(text: str, ctx: str) -> bool | None:
    """Evaluate an `if:` expression: `||` of `&&` of atoms; None when unknown."""
    text = text.split("#", 1)[0].strip().strip("'\"")
    if "(" in text:
        return None
    ors = []
    for part in text.split("||"):
        ands = [_atom(a, ctx) for a in part.split("&&")]
        if any(a is False for a in ands):
            ors.append(False)
        elif all(a is True for a in ands):
            ors.append(True)
        else:
            ors.append(None)
    if any(o is True for o in ors):
        return True
    if all(o is False for o in ors):
        return False
    return None


def _item_parts(item: str) -> tuple[str | None, str | None, bool]:
    cond = re.search(r"\bif:\s*(.+)", item)
    when = re.search(r"\bwhen:\s*(\w+)", item)
    conditional = re.search(r"\b(changes|exists):", item) is not None
    return (cond.group(1) if cond else None, when.group(1) if when else None, conditional)


def _runs_on_tag(blocks: dict[str, list[str]], name: str) -> bool:
    """Can this job run in a `v*` tag pipeline? Errs toward yes.

    First matching rule wins. On a tag pipeline `changes:` is always true, so it
    is ignored. An item whose `if:` is certainly true decides it (`when: never`
    = no); certainly false is skipped; unknown counts as yes unless it is a
    `when: never`, which is then skipped. No rules, or rules this reader cannot
    see (`<<:` merge, an inline or !reference value) = yes.
    """
    rules = _effective(blocks, name, "rules")
    if rules is None:
        return True
    items = _rule_items(rules)
    if items is None:
        return True
    for item in items:
        cond, when, _ = _item_parts(item)
        c = True if cond is None else _cond(cond, "tag")
        if c is False:
            continue
        if when == "never":
            if c is True:
                return False
            continue
        return True
    return False


def _outcome(blocks: dict[str, list[str]], name: str, ctx: str = "main") -> str:
    """How a job behaves on every push to main (or, with ctx "mr", in every
    merge-request pipeline into release/X.Y): "always" (runs, automatically,
    whatever the change touched), "manual-possible", "conditional" (on `changes:`
    or an `if:` that may not match), "never", or "unknown". Used to check the list assumptions, so unknown never reads as "always"."""
    job_when = " ".join(_effective(blocks, name, "when") or []).strip()
    rules = _effective(blocks, name, "rules")
    if rules is None:
        if _has_merge_key(blocks, name):
            return "unknown"
        return "manual-possible" if job_when == "manual" else "always"
    items = _rule_items(rules)
    if items is None:
        return "unknown"
    manual = False
    otherwise = "never"
    for item in items:
        cond, when, conditional = _item_parts(item)
        c = True if cond is None else _cond(cond, ctx)
        if c is False:
            continue
        effective_when = when or job_when or "on_success"
        if effective_when == "manual":
            manual = True
        if c is None:
            if manual:
                return "manual-possible"
            # Possibly true (e.g. `$CI_PIPELINE_SOURCE == "push"`, since a judged main
            # pipeline may be push or web) with a non-manual `when`: it may or may not
            # match, but it can never make the job manual, so it reads like a
            # `changes:` rule and evaluation falls through to the next item (#2460).
            # A possibly-true `when: never` rule is the exception: it may stop the job
            # from running, so a later unconditional rule must not make it read "always".
            if effective_when == "never":
                return "conditional"
            otherwise = "conditional"
            continue
        if conditional:
            otherwise = "conditional" if effective_when != "never" else otherwise
            continue
        if effective_when == "never":
            return "manual-possible" if manual else otherwise
        if manual:
            return "manual-possible"
        return "always"
    return "manual-possible" if manual else otherwise


def _guard_need_problem(block: list[str], guard: str) -> str | None:
    """None if the job hard-needs the guard; else why not (missing, or `optional: true`)."""
    sec = _section(block, "needs")
    if not sec:
        return "does not list it in its needs:"
    guard_re = re.compile(rf"(?<![\w.-]){re.escape(guard)}(?![\w.-])")
    text = " ".join(sec)
    if not guard_re.search(text):
        return "does not list it in its needs:"
    # Flow form: [a, {job: guard, optional: true}]; block form: "- job: guard\n  optional: true".
    for chunk in re.findall(r"\{[^}]*\}", sec[0]) + (_rule_items(sec) or []):
        if guard_re.search(chunk) and re.search(r"\boptional:\s*true\b", chunk):
            return "needs it with `optional: true`, which would let it publish without the guard"
    return None


def check_ci_file(
    path: str,
    *,
    always: tuple = ALWAYS_REQUIRED,
    mr_required: tuple = MR_REQUIRED,
    warn: dict = WARN_TOLERATED,
    exempt: dict = EXEMPT_JOBS,
    publish: tuple = PUBLISH_JOBS,
    readonly: dict | None = None,
    guard: str = GUARD_JOB,
) -> list[str]:
    readonly = TAG_READONLY if readonly is None else readonly
    # path is the --check-ci-file CLI argument: confine it to the repo/cwd/temp
    # roots (S8707, #1999). An escape raises PathEscapeError; main() reports it.
    with open(resolve_within(cli_roots(), path), encoding="utf-8") as fh:
        everything = _all_blocks(fh.read())
    blocks = {k: v for k, v in everything.items() if not k.startswith((".", "\0")) and k not in _NOT_JOBS}
    problems = []
    for label, names in (
        ("ALWAYS_REQUIRED", always),
        ("MR_REQUIRED", mr_required),
        ("WARN_TOLERATED", warn),
        ("EXEMPT_JOBS", exempt),
        ("PUBLISH_JOBS", publish),
        ("TAG_READONLY", readonly),
        ("GUARD_JOB", (guard,)),
    ):
        for name in names:
            if name not in blocks:
                problems.append(f"{label}: {name!r} is not a job in {path}")
    for name in sorted(set(always) & set(exempt)):
        problems.append(f"{name!r} is both ALWAYS_REQUIRED and EXEMPT_JOBS")
    for name in sorted(set(warn) & set(exempt)):
        problems.append(f"{name!r} is both WARN_TOLERATED and EXEMPT_JOBS")
    for name in sorted(set(publish) & set(readonly)):
        problems.append(f"{name!r} is both PUBLISH_JOBS and TAG_READONLY")
    for name in publish:
        if name in blocks:
            why = _guard_need_problem(blocks[name], guard)
            if why:
                problems.append(f"PUBLISH_JOBS: {name!r} {why} ({guard!r})")
    # The list assumptions the runtime verdict rests on. A drift here would only
    # surface at tag time, and since the guard re-reads these lists from the
    # tagged commit, that tag could then never pass: catch it on the MR instead.
    for name in always:
        if name in blocks:
            outcome = _outcome(everything, name)
            if outcome != "always":
                problems.append(
                    f"ALWAYS_REQUIRED: {name!r} must run automatically on every main pipeline, "
                    f"but its rules read as {outcome!r} (a `changes:`/manual rule, or rules this "
                    "check cannot read); move it out of ALWAYS_REQUIRED or restore an unconditional main rule"
                )
    for name in mr_required:
        if name in blocks:
            outcome = _outcome(everything, name, "mr")
            if outcome != "always":
                problems.append(
                    f"MR_REQUIRED: {name!r} must run automatically in every merge-request pipeline into a "
                    f"release/X.Y branch, but its rules read as {outcome!r}; a patch release could then never "
                    "pass the guard. Give it a rule on $CI_MERGE_REQUEST_TARGET_BRANCH_NAME without `changes:`"
                )
    for name in sorted(blocks):
        if name in exempt or name == guard:
            continue
        outcome = _outcome(everything, name)
        if outcome == "manual-possible":
            problems.append(
                f"{name!r} can be `manual` on a main pipeline, where an un-played manual job refuses "
                "every release; add it to EXEMPT_JOBS with a reason, or make it automatic"
            )
        elif outcome == "unknown":
            problems.append(
                f"{name!r}: this check cannot read its rules, so it cannot rule out a `manual` job on "
                "main; simplify the rules or add it to EXEMPT_JOBS with a reason"
            )
        # The same for the pipeline a patch release is judged by.
        outcome = _outcome(everything, name, "mr")
        if outcome in ("manual-possible", "unknown"):
            problems.append(
                f"release/X.Y merge request: {name!r} reads as {outcome!r} there, and an un-played manual job "
                "refuses every patch release; give it an automatic rule on $CI_MERGE_REQUEST_TARGET_BRANCH_NAME, "
                "or add it to EXEMPT_JOBS with a reason"
            )
    # Discovery, so a new publish job cannot be forgotten: every job that can
    # run on a tag pipeline and either sits in the `deploy` stage or needs a
    # publish job must be classified as PUBLISH_JOBS (gated) or TAG_READONLY.
    publish_re = re.compile(r"(?<![\w.-])(?:" + "|".join(map(re.escape, publish)) + r")(?![\w.-])") if publish else None
    for name in sorted(blocks):
        if name == guard or name in publish or name in readonly:
            continue
        if not _runs_on_tag(everything, name):
            continue
        stage = " ".join(_effective(everything, name, "stage") or ["test"]).strip() or "test"
        needs = " ".join(_effective(everything, name, "needs") or [])
        if stage == "deploy" or (publish_re and publish_re.search(needs)):
            problems.append(
                f"{name!r} can run on a release tag (stage {stage}) but is in neither PUBLISH_JOBS "
                f"(gated on {guard}) nor TAG_READONLY"
            )
    return problems


# ─── --self-test ──────────────────────────────────────────────────────────────


def _self_test() -> int:
    failures: list[str] = []
    api = "https://gitlab.example/api/v4"
    # Opaque fixture, deliberately not glpat-shaped: the value only has to round-trip
    # through the PRIVATE-TOKEN header, and a PAT-shaped literal trips gitleaks/trivy.
    token = "self-test-opaque-token-not-a-credential"

    ids = iter(range(10, 10**6))

    def job(name, status="success", jid=None, allow_failure=False):
        return {"id": jid or next(ids), "name": name, "status": status, "allow_failure": allow_failure}

    def green_jobs():
        jobs = []
        for name in ALWAYS_REQUIRED:
            if name == "backend-test":
                jobs += [job(f"backend-test {i}/8", jid=100 + i) for i in range(1, 9)]
            elif name == "backend-test-slow":
                jobs += [job(f"backend-test-slow {i}/4", jid=200 + i) for i in (1, 2, 3, 4)]
            else:
                jobs.append(job(name))
        jobs += [job("oidc-smoke", allow_failure=True), job("pages")]
        jobs += [job("seed-demo-data", "manual", allow_failure=True), job(GUARD_JOB)]
        return jobs

    def replace(jobs, name, **kw):
        return [dict(j, **kw) if j["name"] == name else j for j in jobs]

    class Fake:
        """Routes URLs to canned responses; `pipelines` / `jobs` may be callables of the call count."""

        def __init__(self, pipelines, jobs=None, raw=None, fail_calls=()):
            self.pipelines, self.job_map, self.raw = pipelines, jobs or {}, raw
            self.fail_calls = set(fail_calls)
            self.calls: list[tuple[str, dict]] = []

        def __call__(self, url, headers):
            self.calls.append((url, dict(headers)))
            if len(self.calls) in self.fail_calls:
                raise ApiError(f"HTTP 502 from {url}")
            if self.raw is not None:
                r = self.raw(len(self.calls)) if callable(self.raw) else self.raw
                if isinstance(r, Exception):
                    raise r
                return r
            parsed = urllib.parse.urlparse(url)
            q = dict(urllib.parse.parse_qsl(parsed.query))
            if parsed.path.endswith("/pipelines"):
                p = self.pipelines(len(self.calls)) if callable(self.pipelines) else self.pipelines
                return json.dumps(p).encode()
            m = re.search(r"/pipelines/(\d+)/jobs$", parsed.path)
            assert m, url
            assert q.get("include_retried") == "false", url
            jobs = self.job_map[int(m.group(1))]
            jobs = jobs(len(self.calls)) if callable(jobs) else jobs
            page, per = int(q["page"]), int(q["per_page"])
            return json.dumps(jobs[(page - 1) * per : page * per]).encode()

    class Clock:
        def __init__(self):
            self.t = 0.0

        def __call__(self):
            return self.t

        def sleep(self, s):
            self.t += s

    def run(fake, *, tok=None, timeout=300, nf=60, poll=10, max_errors=3, tag="", sha="abc123"):
        clock = Clock()
        gl = GitLab(api, "42", tok, fetch=fake)
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            rc = wait_for_main(
                gl, sha, "main", tag=tag, timeout=timeout, not_found_timeout=nf, poll=poll,
                max_errors=max_errors, sleep=clock.sleep, clock=clock,
            )
        return rc, out.getvalue() + err.getvalue(), clock.t

    def check(desc, cond, detail=""):
        if cond:
            print(f"SELF-TEST OK: {desc}")
        else:
            failures.append(desc)
            print(f"SELF-TEST FAIL: {desc} {detail}", file=sys.stderr)

    push = [{"id": 900, "sha": "abc123", "source": "push", "status": "success"}]

    # 1. all green
    rc, log, _ = run(Fake(push, {900: green_jobs()}))
    check("all required jobs green -> publish allowed", rc == 0, log)

    # 1b. the verdict is the jobs', never the pipeline's top-level status: a
    # main pipeline stays `manual`/`running` (a manual job waiting) or reads
    # `failed`/`blocked` for an exempt job while every required job is green.
    for top in ("manual", "running", "failed", "blocked", "canceled", "skipped"):
        rc, log, _ = run(Fake([dict(push[0], status=top)], {900: green_jobs()}))
        check(f"top-level status {top!r} with every required job green -> allowed", rc == 0, log)
    rc, log, _ = run(Fake(push, {900: replace(green_jobs(), "frontend-test", status="failed")}))
    check("top-level status 'success' with a required job failed -> refused",
          rc == 1 and "frontend-test: failed" in log, log)

    # 2. allow_failure job failed
    rc, log, _ = run(Fake(push, {900: replace(green_jobs(), "oidc-smoke", status="failed")}))
    check("failed allow_failure job (oidc-smoke) -> refused", rc == 1 and "oidc-smoke: failed" in log, log)

    # 3. ALWAYS_REQUIRED job missing
    jobs = [j for j in green_jobs() if j["name"] != "suppressions-check"]
    rc, log, _ = run(Fake(push, {900: jobs}))
    check("always-required job missing from main pipeline -> refused", rc == 1 and "suppressions-check: not in" in log, log)

    # 4. change-conditional job absent is fine
    jobs = [j for j in green_jobs() if j["name"] != "oidc-smoke"]
    rc, log, _ = run(Fake(push, {900: jobs}))
    check("change-conditional job legitimately absent -> allowed", rc == 0, log)

    # 5. skipped / manual / canceled required job
    for st in ("skipped", "manual", "canceled"):
        rc, log, _ = run(Fake(push, {900: green_jobs() + [job("migration-check", st)]}))
        check(f"required job {st} -> refused", rc == 1 and f"migration-check: {st}" in log, log)

    # 6. no main pipeline -> refused after the not-found timeout, not the full one
    rc, log, waited = run(Fake([]), timeout=3000, nf=60, poll=10)
    check("no main pipeline -> refused after not-found timeout", rc == 1 and "no main pipeline" in log and waited <= 70, log)

    # 7. API errors: HTTP failure, non-JSON body, wrong shape
    rc, log, _ = run(Fake(None, raw=ApiError("HTTP 503 from x")), max_errors=3)
    check("persistent transient API error -> refused after max errors", rc == 1 and "3 consecutive" in log, log)
    fake = Fake(None, raw=ApiError("HTTP 404 from x", definitive=True))
    rc, log, _ = run(fake, max_errors=5)
    check("definitive API error (404) -> refused at once", rc == 1 and len(fake.calls) == 1 and "definitive" in log, log)
    rc, log, _ = run(Fake(None, raw=b"<html>gateway</html>"), max_errors=2)
    check("non-JSON response -> refused", rc == 1 and "non-JSON" in log, log)
    rc, log, _ = run(Fake({"message": "404 Project Not Found"}), max_errors=1)
    check("error object instead of a list -> refused", rc == 1 and "not a list" in log, log)
    rc, log, _ = run(Fake(push, {900: green_jobs()}, fail_calls={1, 2}), max_errors=3)
    check("transient API errors below the limit, then green -> allowed", rc == 0, log)
    rc, log, _ = run(Fake(push, {900: green_jobs()}, fail_calls={1, 2}), max_errors=2)
    check("API errors reaching the limit -> refused even though the pipeline is green", rc == 1, log)

    # The real fetch classifies HTTP codes: 4xx is definitive, except 408/429.
    real_urlopen = urllib.request.urlopen
    try:
        for code, definitive in ((401, True), (404, True), (429, False), (503, False)):
            def boom(req, timeout=None, _code=code):
                raise urllib.error.HTTPError(req.full_url, _code, "x", None, None)
            urllib.request.urlopen = boom
            try:
                _urllib_fetch(f"{api}/projects/42/pipelines", {})
                got = None
            except ApiError as exc:
                got = exc.definitive
            check(f"HTTP {code} is {'definitive' if definitive else 'retried'}", got is definitive, str(got))
    finally:
        urllib.request.urlopen = real_urlopen

    # 8. several pipelines at the SHA: newest push/web wins, schedule ignored
    many = [
        {"id": 950, "sha": "abc123", "source": "schedule", "status": "success"},
        {"id": 940, "sha": "abc123", "source": "push", "status": "failed"},
        {"id": 930, "sha": "abc123", "source": "push", "status": "success"},
    ]
    fake = Fake(many, {950: green_jobs(), 940: replace(green_jobs(), "frontend-test", status="failed"), 930: green_jobs()})
    rc, log, _ = run(fake)
    check("newest push pipeline chosen over older push and newer schedule", rc == 1 and "pipeline 940" in log, log)

    # 9. pagination: a failure on page 2 is seen
    filler = [job(f"filler-{i}", jid=5000 + i) for i in range(130)]
    jobs = green_jobs() + filler + [job("helm-lint", "failed", jid=9999)]
    fake = Fake(push, {900: jobs})
    rc, log, _ = run(fake)
    pages = [u for u, _ in fake.calls if "/jobs?" in u]
    check("failed job on the second jobs page -> refused", rc == 1 and "helm-lint: failed" in log and len(pages) == 2, log)

    # 10. retried jobs: newest attempt wins, both ways
    jobs = green_jobs() + [job("backend-lint", "failed", jid=7000), job("backend-lint", "success", jid=7001)]
    rc, log, _ = run(Fake(push, {900: jobs}))
    check("retried job: older failed, newer success -> allowed", rc == 0, log)
    jobs = green_jobs() + [job("backend-lint", "success", jid=7000), job("backend-lint", "failed", jid=7001)]
    rc, log, _ = run(Fake(push, {900: jobs}))
    check("retried job: older success, newer failed -> refused", rc == 1, log)
    # The API's order is not a contract: the newer attempt listed first must still win.
    jobs = green_jobs() + [job("backend-lint", "success", jid=7001), job("backend-lint", "failed", jid=7000)]
    rc, log, _ = run(Fake(push, {900: jobs}))
    check("retried job listed newest-first: newer success still wins -> allowed", rc == 0, log)

    # 11. still running: polls, then times out; or polls then passes
    running = replace(green_jobs(), "frontend-test", status="running")
    rc, log, waited = run(Fake(push, {900: running}), timeout=120, poll=30)
    check("still running past the timeout -> refused", rc == 1 and "still waiting" in log and waited >= 120, log)
    fake = Fake(lambda n: [] if n == 1 else push, {900: lambda n: running if n < 6 else green_jobs()})
    rc, log, _ = run(fake, timeout=600, poll=30)
    check("not found, then running, then green -> allowed after polling", rc == 0 and "waiting" in log, log)

    # 12. dep-scan-osv warn tier
    rc, log, _ = run(Fake(push, {900: replace(green_jobs(), "dep-scan-osv", status="failed", allow_failure=True)}))
    check("dep-scan-osv allowed-exit-code failure (warn) -> allowed with a note", rc == 0 and "tolerated" in log, log)
    rc, log, _ = run(Fake(push, {900: replace(green_jobs(), "dep-scan-osv", status="failed", allow_failure=False)}))
    check("dep-scan-osv hard failure -> refused", rc == 1, log)
    rc, log, _ = run(Fake(push, {900: green_jobs() + [job("backend-lint", "failed", allow_failure=True)]}))
    check("warn tolerance does not extend to other allow_failure jobs", rc == 1, log)

    # 13. parallel instances
    rc, log, _ = run(Fake(push, {900: replace(green_jobs(), "backend-test 3/8", status="failed")}))
    check("one failed parallel instance -> refused", rc == 1 and "backend-test 3/8: failed" in log, log)
    jobs = [j for j in green_jobs() if not j["name"].startswith("backend-test ")]
    rc, log, _ = run(Fake(push, {900: jobs}))
    check("no parallel instances of an always-required job -> refused", rc == 1 and "backend-test: not in" in log, log)
    # backend-test-slow is parallel: 4 (#2816, #3157, #3307).
    rc, log, _ = run(Fake(push, {900: replace(green_jobs(), "backend-test-slow 2/4", status="failed")}))
    check("one failed backend-test-slow instance -> refused", rc == 1 and "backend-test-slow 2/4: failed" in log, log)
    jobs = [j for j in green_jobs() if not j["name"].startswith("backend-test-slow ")]
    rc, log, _ = run(Fake(push, {900: jobs}))
    check("no backend-test-slow instances -> refused", rc == 1 and "backend-test-slow: not in" in log, log)

    # 13b. a pipeline that never gets any jobs is not a pass
    rc, log, _ = run(Fake(push, {900: []}), timeout=120, poll=30)
    check("main pipeline with no jobs -> refused at the timeout", rc == 1 and "no jobs yet" in log, log)

    # 14. unknown status
    rc, log, _ = run(Fake(push, {900: green_jobs() + [job("helm-lint", "frobnicated")]}))
    check("unknown job status -> refused", rc == 1 and "unknown status" in log, log)

    # 14b. a patch release from release/X.Y, which has no main pipeline: judged
    # by its merge request's pipeline, and by nothing less.
    prev_sha = "ba5e00"
    mr_pipe = {"id": 700, "sha": "abc123", "source": "merge_request_event", "ref": "refs/merge-requests/7/head",
               "created_at": "2026-01-02T10:00:02.000Z"}
    good_version = {"id": 71, "head_commit_sha": "abc123", "base_commit_sha": prev_sha,
                    "created_at": "2026-01-02T10:00:00.000Z"}
    old_version = dict(good_version, id=70, head_commit_sha="0lder", created_at="2026-01-01T10:00:00.000Z")
    prev_pipe = {"id": 600, "sha": prev_sha, "source": "push", "status": "success"}
    good_mr = {"iid": 7, "sha": "abc123", "state": "merged", "target_branch": "release/1.7",
               "source_project_id": 42, "target_project_id": 42, "diff_refs": {"base_sha": prev_sha}}
    good_branch = {"name": "release/1.7", "protected": True, "developers_can_push": False,
                   "developers_can_merge": False}
    good_tags = {"v1.7.1": {"name": "v1.7.1", "protected": True, "commit": {"id": "abc123"}},
                 "v1.7.0": {"name": "v1.7.0", "protected": True, "commit": {"id": prev_sha}}}

    class MrFake(Fake):
        """Fake plus the merge-request, branch and tag endpoints. An object of None is a 404."""

        def __init__(self, *, main=(), mr_pipes=None, mrs=None, branch=good_branch, tags=None, jobs=None, errors=(),
                     versions=(good_version, old_version), prev=(prev_pipe,), prev_guard="success"):
            super().__init__(list(main), {600: [job(GUARD_JOB, prev_guard)], **(jobs or {700: mr_jobs()})})
            self.versions, self.prev = versions, prev
            self.mr_pipes = [mr_pipe] if mr_pipes is None else mr_pipes
            self.objects = {f"/merge_requests/{i}": m for i, m in (mrs or {7: good_mr}).items()}
            self.objects["/repository/branches/release%2F1.7"] = branch
            for t, obj in {**good_tags, **(tags or {})}.items():
                self.objects[f"/repository/tags/{t}"] = obj
            self.errors = dict(errors)  # path fragment -> how many times it fails first

        def __call__(self, url, headers):
            parsed = urllib.parse.urlparse(url)
            path = parsed.path.split("/projects/42", 1)[1]
            for frag, left in self.errors.items():
                if frag in url and left:
                    self.errors[frag] = left - 1
                    self.calls.append((url, dict(headers)))
                    raise ApiError(f"HTTP 502 from {url}")
            if "source=merge_request_event" in parsed.query:
                assert "sha=abc123" in parsed.query, url
                self.calls.append((url, dict(headers)))
                return json.dumps(self.mr_pipes).encode()
            if path == "/pipelines" and "ref=v1.7.0" in parsed.query:
                assert f"sha={prev_sha}" in parsed.query, url
                self.calls.append((url, dict(headers)))
                return json.dumps(self.prev).encode()
            if path.endswith("/versions"):
                self.calls.append((url, dict(headers)))
                return json.dumps(self.versions).encode()
            if path.startswith(("/merge_requests/", "/repository/")):
                self.calls.append((url, dict(headers)))
                if self.objects.get(path) is None:
                    raise ApiError(f"HTTP 404 from {url}", definitive=True)
                return json.dumps(self.objects[path]).encode()
            return super().__call__(url, headers)

    def mr_jobs():
        main_only = ("gitleaks-history", "pages", "seed-demo-data", GUARD_JOB)
        return [j for j in green_jobs() if j["name"] not in main_only] + [job("gitleaks-commits")]

    def mr_run(fake, tag="v1.7.1", **kw):
        return run(fake, tag=tag, **dict({"timeout": 1000}, **kw))

    rc, log, waited = mr_run(MrFake())
    check("patch tag, no main pipeline, green pipeline of the merged release/1.7 MR -> allowed, after the "
          "not-found wait", rc == 0 and "merge-request pipeline 700" in log and waited >= 600, log)
    jobs = replace(mr_jobs(), "dep-scan-osv", status="failed", allow_failure=True)
    rc, log, _ = mr_run(MrFake(jobs={700: jobs}))
    check("MR path: dep-scan-osv warn tier -> allowed with a note", rc == 0 and "tolerated" in log, log)
    rc, log, _ = mr_run(MrFake(errors={"/repository/branches": 2}), max_errors=3)
    check("MR path: transient API errors below the limit -> allowed", rc == 0, log)

    # A main pipeline at the commit is the only judge: the MR endpoints are not even read.
    main_push = {"id": 900, "sha": "abc123", "source": "push", "status": "success"}
    red_main = replace(green_jobs(), "frontend-test", status="failed")
    for label, main_jobs, want in (("red", red_main, 1), ("green", green_jobs(), 0)):
        fake = MrFake(main=[main_push], jobs={900: main_jobs, 700: mr_jobs()})
        rc, log, _ = mr_run(fake)
        check(f"MR path: a {label} main pipeline decides alone", rc == want
              and not any("merge_request" in u or "/repository/" in u for u, _ in fake.calls), log)
    fake = MrFake(main=[main_push], jobs={900: replace(green_jobs(), "frontend-test", status="running")})
    rc, log, _ = mr_run(fake, timeout=120, poll=30)
    check("MR path: a main pipeline still running at the timeout does not fall back -> refused",
          rc == 1 and "still waiting" in log, log)

    rc, log, waited = mr_run(MrFake(), nf=0)
    check("MR path: a zero not-found knob does not shorten the wait for a main pipeline", rc == 0 and waited >= 600, log)
    for src in ("schedule", "api", "trigger"):
        rc, log, _ = mr_run(MrFake(main=[dict(main_push, source=src)]))
        check(f"MR path: a main pipeline of source {src} at the commit -> refused, no fallback",
              rc == 1 and "main has a pipeline at" in log, log)

    for tag in ("", "v1.7.0", "v1.8.0", "v1.7.1-rc.1", "v1.7.01", "v1.7.1\n", "xv1.7.1"):
        fake = MrFake()
        rc, log, _ = mr_run(fake, tag=tag)
        check(f"MR path: tag {tag!r} is not a patch tag -> refused as before, MR never read",
              rc == 1 and "no main pipeline" in log and not any("merge_request" in u for u, _ in fake.calls), log)
    rc, log, _ = mr_run(MrFake(tags={"v1.8.1": dict(good_tags["v1.7.1"], name="v1.8.1"),
                                     "v1.8.0": dict(good_tags["v1.7.0"], name="v1.8.0")}), tag="v1.8.1")
    check("MR path: a v1.8.1 tag on a release/1.7 commit (no release/1.8 branch) -> refused", rc == 1, log)

    def without(d, key):
        return {k: v for k, v in d.items() if k != key}

    refusals = [
        ("no merge-request pipeline at the commit", dict(mr_pipes=[]), "no merge-request pipeline tested"),
        ("pipeline for another sha", dict(mr_pipes=[dict(mr_pipe, sha="def456")]), "no merge-request pipeline tested"),
        ("pipeline with no sha", dict(mr_pipes=[without(mr_pipe, "sha")]), "no merge-request pipeline tested"),
        ("pipeline of another source", dict(mr_pipes=[dict(mr_pipe, source="push")]), "no merge-request pipeline"),
        ("merged-results ref", dict(mr_pipes=[dict(mr_pipe, ref="refs/merge-requests/7/merge")]),
         "no merge-request pipeline tested"),
        ("branch named like an MR ref", dict(mr_pipes=[dict(mr_pipe, ref="x/refs/merge-requests/7/head")]),
         "no merge-request pipeline tested"),
        ("error object instead of a pipeline list", dict(mr_pipes={"message": "x"}), "could not read"),
        ("MR targeting main", dict(mrs={7: dict(good_mr, target_branch="main")}), "targets 'main'"),
        ("MR targeting another release line", dict(mrs={7: dict(good_mr, target_branch="release/1.6")}), "targets"),
        ("MR targeting release/1.7-x", dict(mrs={7: dict(good_mr, target_branch="release/1.7-x")}), "targets"),
        ("MR still open", dict(mrs={7: dict(good_mr, state="opened")}), "not merged"),
        ("MR closed", dict(mrs={7: dict(good_mr, state="closed")}), "not merged"),
        ("MR head moved past the tagged commit", dict(mrs={7: dict(good_mr, sha="def456")}), "has its head at"),
        ("MR from a fork", dict(mrs={7: dict(good_mr, source_project_id=99)}), "branch of this project"),
        ("MR diff based on something other than the previous release",
         dict(mrs={7: dict(good_mr, diff_refs={"base_sha": "0ther"})}), "whole patch release"),
        ("MR without diff_refs", dict(mrs={7: without(good_mr, "diff_refs")}), "whole patch release"),
        ("MR unreadable (404)", dict(mrs={7: None}), "could not read"),
        ("release branch missing (404)", dict(branch=None), "could not read"),
        ("release branch response not an object", dict(branch=["x"]), "could not read"),
        ("release branch unprotected", dict(branch=dict(good_branch, protected=False)), "protected branch"),
        ("release branch protection not reported", dict(branch=without(good_branch, "protected")), "protected branch"),
        ("Developers can push to the release branch", dict(branch=dict(good_branch, developers_can_push=True)),
         "protected branch"),
        ("Developers can merge to the release branch", dict(branch=dict(good_branch, developers_can_merge=True)),
         "protected branch"),
        ("merge right not reported", dict(branch=without(good_branch, "developers_can_merge")), "protected branch"),
        ("tag unprotected", dict(tags={"v1.7.1": dict(good_tags["v1.7.1"], protected=False)}), "not a protected tag"),
        ("tag at another commit", dict(tags={"v1.7.1": dict(good_tags["v1.7.1"], commit={"id": "def456"})}),
         "not a protected tag pointing at"),
        ("previous release tag missing (404)", dict(tags={"v1.7.0": None}), "could not read"),
        ("previous release tag unprotected", dict(tags={"v1.7.0": dict(good_tags["v1.7.0"], protected=False)}),
         "previous release"),
        ("previous release has no tag pipeline", dict(prev=()), "previous release"),
        ("previous release was refused by the guard", dict(prev_guard="failed"), "previous release"),
        ("previous release's pipeline has no guard job", dict(jobs={700: mr_jobs(), 600: [job("other")]}),
         "previous release"),
        ("pipeline older than the current diff (target branch changed)",
         dict(versions=[dict(good_version, created_at="2026-01-02T10:00:03.000Z")]), "diff was last computed"),
        ("newest diff version has another base",
         dict(versions=[dict(good_version, id=72, base_commit_sha="0ther"), good_version]), "diff was last computed"),
        ("newest diff version has another head",
         dict(versions=[dict(good_version, id=72, head_commit_sha="0ther"), good_version]), "diff was last computed"),
        ("no diff versions", dict(versions=[]), "diff was last computed"),
        ("diff version without a time", dict(versions=[without(good_version, "created_at")]), "diff was last computed"),
        ("pipeline without a time", dict(mr_pipes=[without(mr_pipe, "created_at")]), "diff was last computed"),
        ("MR into another project", dict(mrs={7: dict(good_mr, target_project_id=99)}), "branch of this project"),
        ("persistent API errors", dict(errors={"/merge_requests/7": 99}), "could not read"),
        ("pipeline with no jobs (skipped)", dict(jobs={700: []}), "no jobs yet"),
        ("failed allow_failure job", dict(jobs={700: replace(mr_jobs(), "oidc-smoke", status="failed")}),
         "oidc-smoke: failed"),
        ("running job", dict(jobs={700: replace(mr_jobs(), "frontend-test", status="running")}), "not finished"),
        ("dep-scan-osv hard failure", dict(jobs={700: replace(mr_jobs(), "dep-scan-osv", status="failed")}),
         "dep-scan-osv: failed"),
    ]
    for st in ("skipped", "manual", "canceled"):
        refusals.append((f"{st} job", dict(jobs={700: mr_jobs() + [job("migration-check", st)]}),
                         f"migration-check: {st}"))
    for name in MR_REQUIRED:
        partial = [j for j in mr_jobs() if base_name(j["name"]) != name]
        refusals.append((f"partial pipeline without {name}", dict(jobs={700: partial}),
                         f"{name}: not in the merge-request pipeline"))
    for label, change, want in refusals:
        rc, log, _ = mr_run(MrFake(**change))
        check(f"MR path: {label} -> refused", rc == 1 and "REFUSED" in log and want in log, log)

    two = [dict(mr_pipe, id=700), dict(mr_pipe, id=710)]
    red = replace(mr_jobs(), "backend-test-coverage", status="failed")
    rc, log, _ = mr_run(MrFake(mr_pipes=two, jobs={700: mr_jobs(), 710: red}))
    check("MR path: a newer red pipeline is not hidden by an older green one -> refused",
          rc == 1 and "pipeline 710" in log, log)
    other = dict(mr_pipe, id=720, ref="refs/merge-requests/8/head")
    fake = MrFake(mr_pipes=[mr_pipe, other], jobs={700: mr_jobs(), 720: mr_jobs()},
                  mrs={7: good_mr, 8: dict(good_mr, iid=8, target_branch="main")})
    rc, log, _ = mr_run(fake)
    check("MR path: with a second MR to main at the commit, the release/1.7 MR's own pipeline is judged",
          rc == 0 and "pipeline 700" in log, log)
    fake = MrFake(mr_pipes=[mr_pipe, other], jobs={700: red, 720: mr_jobs()},
                  mrs={7: good_mr, 8: dict(good_mr, iid=8, target_branch="main")})
    rc, log, _ = mr_run(fake)
    check("MR path: a green pipeline of an MR to main cannot stand in for the red release/1.7 one -> refused",
          rc == 1 and "pipeline 700" in log, log)

    # 15. auth, through the real entry point (run_guard): GITLAB_API_TOKEN is
    # required, sent only as PRIVATE-TOKEN, never JOB-TOKEN, never printed.
    sha40 = "c0ffee" + "1" * 34
    push40 = [dict(push[0], sha=sha40)]
    env = {
        "CI_API_V4_URL": api, "CI_PROJECT_ID": "42", "CI_COMMIT_SHA": sha40, "CI_DEFAULT_BRANCH": "main",
        "CI_JOB_TOKEN": "glcbt-must-never-be-sent", "GITLAB_API_TOKEN": token,
        "MAIN_PIPELINE_GUARD_POLL_SECONDS": "10",
    }
    repo_tmp = tempfile.TemporaryDirectory(prefix="wfmp-1154-repo-")
    repo = repo_tmp.name
    os.makedirs(os.path.join(repo, ".git", "refs", "heads"))

    def set_head(content):
        with open(os.path.join(repo, ".git", "HEAD"), "w", encoding="utf-8") as fh:
            fh.write(content + "\n")

    set_head(sha40)  # a CI checkout is a detached HEAD

    def guard(env, fake, repo_dir=repo):
        clock = Clock()
        out = io.StringIO()
        with redirect_stdout(out), redirect_stderr(out):
            rc = run_guard(env, [], fetch=fake, sleep=clock.sleep, clock=clock, repo_dir=repo_dir)
        return rc, out.getvalue()

    push = push40  # the remaining run_guard cases use the full SHA
    fake = Fake(push, {900: green_jobs()})
    rc, log = guard(env, fake)
    hdrs = [h for _, h in fake.calls]
    check("GITLAB_API_TOKEN sent as PRIVATE-TOKEN",
          rc == 0 and bool(hdrs) and all(h.get("PRIVATE-TOKEN") == token for h in hdrs), log)
    check("JOB-TOKEN never sent", not any("JOB-TOKEN" in h or "glcbt" in str(h) for h in hdrs))
    check("token value never printed", token not in log)
    check("pipelines query is scoped to ref=main and the SHA",
          "ref=main" in fake.calls[0][0] and f"sha={sha40}" in fake.calls[0][0])
    for unset in ("", "  ", None):
        e = {k: v for k, v in env.items() if k != "GITLAB_API_TOKEN"}
        if unset is not None:
            e["GITLAB_API_TOKEN"] = unset
        fake = Fake(push, {900: green_jobs()})
        rc, log = guard(e, fake)
        check(f"GITLAB_API_TOKEN {unset!r} -> refused before any API call",
              rc == 1 and not fake.calls and "GITLAB_API_TOKEN" in log, log)
    fake = Fake(push, {900: green_jobs()})
    rc, log = guard({k: v for k, v in env.items() if k != "CI_PROJECT_ID"}, fake)
    check("missing CI environment -> invocation error, no API call", rc == 2 and not fake.calls, log)
    fake = Fake([], raw=lambda n: b"[]")
    rc, log = guard(dict(env, CI_COMMIT_TAG="v1.7.1"), fake)
    fake2 = Fake([], raw=lambda n: b"[]")
    rc2, log2 = guard(dict(env, CI_COMMIT_TAG="v1.7.1", CI_DEFAULT_BRANCH="other"), fake2)
    check("an overridden CI_DEFAULT_BRANCH turns the patch-release path off -> refused",
          rc2 == 1 and not any("merge_request" in u for u, _ in fake2.calls), log2)
    check("CI_COMMIT_TAG reaches the patch-release check", rc == 1 and "no merge-request pipeline tested" in log
          and all(h.get("PRIVATE-TOKEN") == token for _, h in fake.calls) and token not in log, log)
    rc, log = guard(dict(env, MAIN_PIPELINE_GUARD_POLL_SECONDS="0"), Fake(push, {900: green_jobs()}))
    check("an out-of-range knob -> invocation error", rc == 2, log)

    # 15b. the guard vouches only for the commit actually checked out: an
    # overridden CI_COMMIT_SHA (or --sha) pointing at another, green commit refuses.
    older = "0ld" + "2" * 37
    fake = Fake([dict(push[0], sha=older)], {900: green_jobs()})
    rc, log = guard(dict(env, CI_COMMIT_SHA=older), fake)
    check("CI_COMMIT_SHA overridden to another (green) commit -> refused before any API call",
          rc == 1 and not fake.calls and "checked out here is" in log, log)
    fake = Fake(push, {900: green_jobs()})
    rc, log = guard(env, fake, repo_dir=os.path.join(repo, "no-such-dir"))
    check("no readable checkout (GIT_STRATEGY: none) -> refused", rc == 1 and not fake.calls, log)
    set_head("ref: refs/heads/main")
    with open(os.path.join(repo, ".git", "refs", "heads", "main"), "w", encoding="utf-8") as fh:
        fh.write(sha40 + "\n")
    rc, log = guard(env, Fake(push, {900: green_jobs()}))
    check("HEAD as a symbolic ref resolves through refs/", rc == 0, log)
    os.remove(os.path.join(repo, ".git", "refs", "heads", "main"))
    with open(os.path.join(repo, ".git", "packed-refs"), "w", encoding="utf-8") as fh:
        fh.write(f"# pack-refs\n{sha40} refs/heads/main\n")
    rc, log = guard(env, Fake(push, {900: green_jobs()}))
    check("HEAD as a symbolic ref resolves through packed-refs", rc == 0, log)
    set_head(sha40)
    repo_tmp.cleanup()

    # 15b. A possibly-true rule with a non-manual `when` (push-only on main) is
    # "conditional", never "unknown"; a possibly-true manual rule stays manual (#2460).
    push_only = _all_blocks(
        "push-only:\n  rules:\n    - if: '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH && $CI_PIPELINE_SOURCE == \"push\"'\n"
        "      when: always\n"
        "push-manual:\n  rules:\n    - if: '$CI_PIPELINE_SOURCE == \"push\"'\n      when: manual\n"
    )
    check("a push-only rule on main reads as conditional", _outcome(push_only, "push-only") == "conditional",
          _outcome(push_only, "push-only"))
    check("a possibly-true manual rule reads as manual-possible",
          _outcome(push_only, "push-manual") == "manual-possible", _outcome(push_only, "push-manual"))

    # 15c. A possibly-true `when: never` rule may stop the job running, so a later
    # unconditional rule must not make it read "always" (#2460).
    never_shapes = _all_blocks(
        "never-a:\n  script: [x]\n  rules:\n    - if: '$CI_PIPELINE_SOURCE == \"push\"'\n      when: never\n"
        "    - if: '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH'\n"
        "never-b:\n  script: [x]\n  rules:\n    - if: '$FOO == \"1\"'\n      when: never\n"
        "    - when: on_success\n"
    )
    for nm in ("never-a", "never-b"):
        check(f"a possibly-true when: never rule ({nm}) does not read as always",
              _outcome(never_shapes, nm) != "always", _outcome(never_shapes, nm))

    # 16. --check-ci-file on fixtures
    with tempfile.TemporaryDirectory(prefix="wfmp-1154-") as tmp:
        good = os.path.join(tmp, "good.yml")
        with open(good, "w", encoding="utf-8") as fh:
            fh.write(
                "# comment\n.hidden:\n  stage: x\n"
                "guard:\n  rules:\n    - if: '$CI_COMMIT_TAG'\n"
                "always-a:\n  needs: []\n"
                "warn-a:\n  needs: []\n"
                "exempt-a:\n  needs: []\n"
                "lint:colon-name:\n  needs: []\n"
                "pub-inline:\n  needs: [guard, always-a]  # c\n"
                "pub-list:\n  needs:\n    # why\n    - job: guard\n    - job: always-a\n  script: [x]\n"
            )
        kw = dict(always=("always-a", "lint:colon-name"), mr_required=(), warn={"warn-a": ""}, exempt={"exempt-a": ""},
                  publish=("pub-inline", "pub-list"), readonly={}, guard="guard")
        check("--check-ci-file passes a consistent fixture", check_ci_file(good, **kw) == [], check_ci_file(good, **kw))
        nev = os.path.join(tmp, "never.yml")
        with open(nev, "w", encoding="utf-8") as fh:
            fh.write(
                "guard:\n  rules:\n    - if: '$CI_COMMIT_TAG'\n"
                "always-a:\n  script: [x]\n  rules:\n    - if: '$FOO == \"1\"'\n      when: never\n"
                "    - when: on_success\n"
            )
        p = check_ci_file(nev, always=("always-a",), warn={}, exempt={}, publish=(), readonly={}, guard="guard")
        check("--check-ci-file fails an ALWAYS_REQUIRED job with a possibly-true when: never rule",
              any("ALWAYS_REQUIRED" in x and "always-a" in x for x in p), p)
        p = check_ci_file(good, **dict(kw, always=("always-a", "renamed-job")))
        check("--check-ci-file flags a listed job missing from the CI file", any("renamed-job" in x for x in p), p)
        p = check_ci_file(good, **dict(kw, exempt={"always-a": ""}))
        check("--check-ci-file flags a job both required and exempt", any("both" in x for x in p), p)
        p = check_ci_file(good, **dict(kw, publish=("pub-inline", "always-a")))
        check("--check-ci-file flags a publish job without the guard in needs", any("'always-a' does not list" in x for x in p), p)
        p = check_ci_file(good, **dict(kw, exempt={".hidden": ""}))
        check("--check-ci-file does not accept a hidden template as a job", bool(p), p)
        # A --check-ci-file path outside the allowed roots is rejected (#1999).
        outside = os.path.realpath(os.path.join(os.path.sep, "etc", "hosts"))
        try:
            check_ci_file(outside, **kw)
            escaped = False
        except PathEscapeError:
            escaped = True
        check("--check-ci-file rejects a path outside the allowed roots", escaped)
        err = io.StringIO()
        with redirect_stderr(err):
            rc = main(["--check-ci-file", outside])
        check("--check-ci-file main() exits 1 with an error on an escaping path",
              rc == 1 and "escapes" in err.getvalue(), err.getvalue())
        bad = os.path.join(tmp, "bad.yml")
        with open(bad, "w", encoding="utf-8") as fh:
            fh.write("guard:\n  needs: []\npub-inline:\n  needs: [guard-selftest]\npub-list:\n  script:\n    - echo guard\n"
                     "always-a: {}\nwarn-a: {}\nexempt-a: {}\nlint:colon-name: {}\n")
        p = check_ci_file(bad, **kw)
        check("--check-ci-file: a similarly named need or a mention outside needs does not count",
              sum("does not list" in x for x in p) == 2, p)

        # Discovery: a tag-runnable deploy-stage job (or one that needs a publish
        # job) must be classified, so a new publish job cannot skip the guard.
        disc = os.path.join(tmp, "disc.yml")
        tag = "    - if: '$CI_COMMIT_TAG =~ /^v[0-9]+/'\n"
        main_only = "    - if: '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH'\n"
        with open(disc, "w", encoding="utf-8") as fh:
            fh.write(
                "guard:\n  stage: lint\n"
                ".deploy-tpl:\n  stage: deploy\n  rules:\n" + tag +
                "pub:\n  extends: .deploy-tpl\n  needs: [guard]\n"
                "ro-check:\n  extends: .deploy-tpl\n  needs: [pub]\n"
                "main-only:\n  stage: deploy\n  rules:\n" + main_only +
                "    - if: '$CI_PIPELINE_SOURCE == \"schedule\"'\n"
                "never-on-tag:\n  stage: deploy\n  rules:\n    - if: '$CI_COMMIT_TAG'\n      when: never\n"
                "    - when: manual\n"
                "test-on-tag:\n  stage: test\n  rules:\n    - changes:\n        - x/**/*\n" + main_only +
                "new-publish:\n  extends: .deploy-tpl\n  needs: []\n"
                "bare-changes-deploy:\n  stage: deploy\n  rules:\n    - changes:\n        - y/*\n"
                "after-pub:\n  rules:\n" + tag + "  needs:\n    - job: pub\n"
            )
        dkw = dict(always=(), mr_required=(), warn={}, exempt={}, publish=("pub",), readonly={"ro-check": ""}, guard="guard")
        p = check_ci_file(disc, **dkw)
        flagged = sorted(n for n in ("new-publish", "bare-changes-deploy", "after-pub", "main-only",
                                     "never-on-tag", "test-on-tag", "ro-check", "pub")
                         if any(f"'{n}' can run on a release tag" in x for x in p))
        check("--check-ci-file flags unclassified tag-runnable deploy jobs and jobs after a publish job, "
              "following extends: and first-match rules",
              flagged == ["after-pub", "bare-changes-deploy", "new-publish"]
              and sum("can run on a release tag" in x for x in p) == 3, p)
        p = check_ci_file(disc, **dict(dkw, readonly={}))
        check("--check-ci-file flags a read-only tag job once it leaves TAG_READONLY",
              any("'ro-check' can run" in x for x in p), p)

        # Rules the old reader read as tag-false: `!=` on the MR source, and `||`.
        disc2 = os.path.join(tmp, "disc2.yml")
        with open(disc2, "w", encoding="utf-8") as fh:
            fh.write(
                "guard:\n  stage: lint\n"
                "not-mr:\n  stage: deploy\n  rules:\n    - if: '$CI_PIPELINE_SOURCE != \"merge_request_event\"'\n"
                "or-tag:\n  stage: deploy\n  rules:\n    - if: '$CI_COMMIT_BRANCH == \"x\" || $CI_COMMIT_TAG'\n"
                "odd-var:\n  stage: deploy\n  rules:\n    - if: '$SOME_FLAG == \"true\"'\n"
                "sched-only:\n  stage: deploy\n  rules:\n    - if: '$CI_PIPELINE_SOURCE == \"schedule\" && $X == \"1\"'\n"
                "branch-and-push:\n  stage: deploy\n  rules:\n"
                "    - if: '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH && $CI_PIPELINE_SOURCE == \"push\"'\n"
                "pub-opt:\n  stage: deploy\n  needs:\n    - job: guard\n      optional: true\n"
                "pub-opt-flow:\n  stage: deploy\n  needs: [{job: guard, optional: true}]\n"
                "pub-ok:\n  stage: deploy\n  needs:\n    - job: guard\n      optional: false\n"
            )
        p = check_ci_file(disc2, always=(), mr_required=(), warn={}, exempt={}, publish=("pub-opt", "pub-opt-flow", "pub-ok"),
                          readonly={}, guard="guard")
        flagged = sorted(n for n in ("not-mr", "or-tag", "odd-var", "sched-only", "branch-and-push")
                         if any(f"'{n}' can run on a release tag" in x for x in p))
        check("discovery: `!= merge_request_event`, `||` with the tag, and unknown variables count as "
              "tag-runnable; schedule-only and branch-only rules do not",
              flagged == ["not-mr", "odd-var", "or-tag"], p)
        check("a guard need marked `optional: true` (block or flow form) is flagged; `optional: false` is not",
              sum("optional: true" in x for x in p) == 2 and not any("'pub-ok'" in x for x in p), p)

        # The list assumptions: ALWAYS_REQUIRED really runs on every main
        # pipeline, and no un-exempted job can sit `manual` on main.
        lists = os.path.join(tmp, "lists.yml")
        with open(lists, "w", encoding="utf-8") as fh:
            fh.write(
                "guard:\n  stage: lint\n"
                ".r-anchor: &r-anchor\n  rules:\n    - if: '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH'\n"
                "plain:\n  script: [x]\n"
                "main-rule:\n  rules:\n    - changes: [a/*]\n    - if: '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH'\n"
                "via-anchor:\n  <<: *r-anchor\n"
                "narrowed:\n  rules:\n    - if: '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH'\n      changes: [b/*]\n"
                "bad-anchor:\n  <<: *missing\n"
                "manual-main:\n  rules:\n    - if: '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH'\n      when: manual\n"
                "manual-catchall:\n  rules:\n    - if: '$CI_PIPELINE_SOURCE == \"schedule\"'\n      when: never\n"
                "    - when: manual\n"
                "manual-job-level:\n  when: manual\n"
                "manual-mr-only:\n  rules:\n    - if: '$CI_PIPELINE_SOURCE == \"merge_request_event\"'\n      when: manual\n"
                "manual-web:\n  rules:\n    - if: '$CI_PIPELINE_SOURCE == \"web\"'\n      when: manual\n"
                "push-only:\n  rules:\n    - if: '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH && $CI_PIPELINE_SOURCE == \"push\"'\n"
                "manual-exempt:\n  when: manual\n"
            )
        lkw = dict(mr_required=(), warn={}, publish=(), readonly={}, guard="guard", exempt={"manual-exempt": ""})
        p = check_ci_file(lists, always=("plain", "main-rule", "via-anchor"), **lkw)
        check("ALWAYS_REQUIRED jobs with an unconditional main rule (direct, after a changes: rule, "
              "or through a `<<:` anchor) pass", not any("ALWAYS_REQUIRED" in x for x in p), p)
        p = check_ci_file(lists, always=("narrowed", "bad-anchor", "manual-main", "push-only"), **lkw)
        check("ALWAYS_REQUIRED job narrowed by changes:, behind an unresolvable merge, manual, or "
              "push-only (a web-triggered main pipeline, which the guard also judges, lacks it) -> flagged",
              sum("ALWAYS_REQUIRED" in x for x in p) == 4, p)
        manual = sorted(n for n in ("manual-main", "manual-catchall", "manual-job-level", "manual-mr-only",
                                    "manual-web", "manual-exempt", "plain", "bad-anchor")
                        if any(x.startswith(f"'{n}'") and ("manual" in x or "cannot read" in x) for x in p))
        check("a job that can be manual on main and is not exempt is flagged (and an unreadable one); "
              "MR-only manual and exempt jobs are not",
              manual == ["bad-anchor", "manual-catchall", "manual-job-level", "manual-main", "manual-web"], p)

        # MR_REQUIRED: each must be able to run, automatically, in an MR pipeline.
        mrs = os.path.join(tmp, "mrs.yml")
        mr_if = "'$CI_PIPELINE_SOURCE == \"merge_request_event\"'"
        with open(mrs, "w", encoding="utf-8") as fh:
            fh.write(
                "guard:\n  stage: lint\n"
                f"mr-always:\n  rules:\n    - if: {mr_if}\n"
                "release-mr:\n  rules:\n    - changes: [a/*]\n    - if: '$CI_PIPELINE_SOURCE == "
                "\"merge_request_event\" && $CI_MERGE_REQUEST_TARGET_BRANCH_NAME =~ /^release\\/[0-9]+\\.[0-9]+$/'  # c\n"
                f"    - if: {mr_if}\n      when: manual\n"
                "one-line-only:\n  rules:\n    - if: '$CI_MERGE_REQUEST_TARGET_BRANCH_NAME == \"release/1.3\"'\n"
                "one-line-re:\n  rules:\n    - if: '$CI_MERGE_REQUEST_TARGET_BRANCH_NAME =~ /^release\\/1/'\n"
                "into-main:\n  rules:\n    - if: '$CI_MERGE_REQUEST_TARGET_BRANCH_NAME == $CI_DEFAULT_BRANCH'\n"
                "not-main:\n  rules:\n    - if: '$CI_MERGE_REQUEST_TARGET_BRANCH_NAME != \"main\"'\n"
                "bad-re:\n  rules:\n    - if: '$CI_MERGE_REQUEST_TARGET_BRANCH_NAME =~ $SOME_RE'\n"
                "other-mr-var:\n  rules:\n    - if: '$CI_MERGE_REQUEST_LABELS =~ /x/'\n"
                "mr-paths:\n  rules:\n    - changes: [a/*]\n    - if: '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH'\n"
                "no-rules:\n  script: [x]\n"
                "main-only:\n  rules:\n    - if: '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH && "
                "$CI_PIPELINE_SOURCE != \"merge_request_event\"'\n"
                f"mr-manual:\n  rules:\n    - if: {mr_if}\n      when: manual\n"
                f"mr-never:\n  rules:\n    - if: {mr_if}\n      when: never\n    - changes: [a/*]\n"
                "mr-odd:\n  rules:\n    - if: '$SOME_FLAG == \"1\"'\n"
            )
        names = ("mr-always", "release-mr", "one-line-only", "one-line-re", "into-main", "not-main", "bad-re",
                 "other-mr-var", "mr-paths", "no-rules", "main-only", "mr-manual", "mr-never", "mr-odd", "gone")
        p = check_ci_file(mrs, **dict(lkw, exempt={}, always=(), mr_required=names))
        flagged = sorted(n for n in names if any(x.startswith("MR_REQUIRED") and f"'{n}'" in x for x in p))
        check("MR_REQUIRED job that is missing, or does not run in every merge request into release/X.Y "
              "(path-only, one line only, main-only, manual, never, unreadable) -> flagged",
              flagged == ["bad-re", "gone", "into-main", "main-only", "mr-manual", "mr-never", "mr-odd", "mr-paths",
                          "one-line-only", "one-line-re", "other-mr-var"], p)
        manual = sorted(n for n in names if any(x.startswith("release/X.Y merge request") and f"'{n}'" in x for x in p))
        check("a job that can be manual in a merge request into release/X.Y is flagged; one that is automatic "
              "there and manual in other merge requests is not", manual == ["mr-manual"], p)
        blocks = _all_blocks(open(mrs, encoding="utf-8").read())
        check("a job that runs only in a merge request into release/X.Y does not count as running on main or a tag",
              _outcome(blocks, "release-mr") == "conditional" and _outcome(blocks, "one-line-only") == "never"
              and not _runs_on_tag(blocks, "one-line-only"), _outcome(blocks, "one-line-only"))

    print()
    if failures:
        print(f"SELF-TEST: {len(failures)} case(s) failed.", file=sys.stderr)
        return 1
    print("SELF-TEST: all cases passed.")
    return 0


class UsageError(Exception):
    pass


def _int_env(env: dict, name: str, default: int, minimum: int) -> int:
    raw = (env.get(name) or "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError:
        value = minimum - 1
    if value < minimum:
        raise UsageError(f"{name}={raw!r} must be an integer >= {minimum}.")
    return value


def checked_out_sha(repo_dir: str) -> str | None:
    """The commit checked out in repo_dir, read from .git without a git binary
    (the guard's python:3.12-slim image has none). None if it cannot be read."""
    git = os.path.join(repo_dir, ".git")
    try:
        if os.path.isfile(git):  # a worktree or submodule: "gitdir: <path>"
            with open(git, encoding="utf-8") as fh:
                line = fh.read().strip()
            if not line.startswith("gitdir:"):
                return None
            git = os.path.join(repo_dir, line.split(":", 1)[1].strip())
        common = git
        if os.path.isfile(os.path.join(git, "commondir")):
            with open(os.path.join(git, "commondir"), encoding="utf-8") as fh:
                common = os.path.join(git, fh.read().strip())
        with open(os.path.join(git, "HEAD"), encoding="utf-8") as fh:
            head = fh.read().strip()
        if re.fullmatch(r"[0-9a-f]{40}", head):
            return head
        if not head.startswith("ref:"):
            return None
        ref = head.split(":", 1)[1].strip()
        for base in (git, common):
            path = os.path.join(base, ref)
            if os.path.isfile(path):
                with open(path, encoding="utf-8") as fh:
                    value = fh.read().strip()
                return value if re.fullmatch(r"[0-9a-f]{40}", value) else None
        packed = os.path.join(common, "packed-refs")
        if os.path.isfile(packed):
            with open(packed, encoding="utf-8") as fh:
                for line in fh:
                    parts = line.split()
                    if len(parts) == 2 and parts[1] == ref and re.fullmatch(r"[0-9a-f]{40}", parts[0]):
                        return parts[0]
    except OSError:
        return None
    return None


def run_guard(
    env: dict,
    argv: list[str],
    *,
    fetch: Fetch = _urllib_fetch,
    sleep: Callable[[float], None] = time.sleep,
    clock: Callable[[], float] = time.monotonic,
    repo_dir: str | None = None,
) -> int:
    sha = env.get("CI_COMMIT_SHA", "")
    if argv[:1] == ["--sha"] and len(argv) == 2:
        sha = argv[1]
    elif argv:
        print(__doc__.split("Usage", 1)[1].split("Environment", 1)[0], file=sys.stderr)
        return 2
    api, project = env.get("CI_API_V4_URL", ""), env.get("CI_PROJECT_ID", "")
    if not sha or not api or not project:
        print("ERROR: need a SHA (--sha or CI_COMMIT_SHA), CI_API_V4_URL and CI_PROJECT_ID.", file=sys.stderr)
        return 2
    try:
        knobs = dict(
            timeout=_int_env(env, "MAIN_PIPELINE_GUARD_TIMEOUT_SECONDS", 2700, 0),
            not_found_timeout=_int_env(env, "MAIN_PIPELINE_GUARD_NOT_FOUND_SECONDS", 600, 0),
            poll=_int_env(env, "MAIN_PIPELINE_GUARD_POLL_SECONDS", 30, 1),
            max_errors=_int_env(env, "MAIN_PIPELINE_GUARD_MAX_API_ERRORS", 5, 1),
        )
    except UsageError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2
    token = (env.get("GITLAB_API_TOKEN") or "").strip()
    if not token:
        print(
            "REFUSED: GITLAB_API_TOKEN is not set, so this commit's main pipeline cannot be read "
            "reliably and the release cannot be shown to have passed. Create a personal access token "
            "with read_api, owned by an account with Reporter or higher on this project, as a masked, "
            "protected CI/CD variable named GITLAB_API_TOKEN. "
            "See docs/maintainers/tokens-and-rotation.md.",
            file=sys.stderr,
        )
        return 1
    # CI_COMMIT_SHA is an ordinary variable, and a pipeline variable can
    # override it (this project lets Developers set pipeline variables). The
    # checkout is not overridable that way: the runner checks out the job's own
    # commit. So the guard only vouches for the commit actually checked out, and
    # refuses to judge any other one.
    head = checked_out_sha(repo_dir or os.getcwd())
    if head is None or head.lower() != sha.lower():
        print(
            f"REFUSED: asked to check {sha}, but the commit checked out here is "
            f"{head or 'unreadable (no .git, or GIT_STRATEGY: none?)'}. The guard only vouches for the "
            "commit this pipeline is building; a SHA from a variable or an argument is not enough.",
            file=sys.stderr,
        )
        return 1
    ref = env.get("CI_DEFAULT_BRANCH") or "main"
    # CI_DEFAULT_BRANCH can be overridden by a pipeline variable. Looking for the
    # main pipeline under another name must not read as "there is none".
    tag = (env.get("CI_COMMIT_TAG") or "") if ref == "main" else ""
    print(f"Release guard (#1154): checking the {ref} pipeline at {sha}.")
    return wait_for_main(
        GitLab(api, project, token, fetch=fetch), sha, ref, tag=tag,
        sleep=sleep, clock=clock, **knobs,
    )


def main(argv: list[str]) -> int:
    # Line-buffer stdout so progress and the stderr verdict interleave in order in the job log.
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(line_buffering=True)
    if argv[:1] == ["--self-test"]:
        return _self_test()
    if argv[:1] == ["--check-ci-file"] and len(argv) == 2:
        try:
            problems = check_ci_file(argv[1])
        except (PathEscapeError, OSError) as exc:
            print(f"ERROR: cannot read {argv[1]}: {exc}", file=sys.stderr)
            return 1
        for p in problems:
            print(f"ERROR: {p}", file=sys.stderr)
        if problems:
            print("Update the lists in scripts/wait-for-main-pipeline.py to match .gitlab-ci.yml.", file=sys.stderr)
            return 1
        print(f"OK: release guard job lists match {argv[1]}.")
        return 0
    return run_guard(dict(os.environ), argv)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
