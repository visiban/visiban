"""Issue-lens provider backends and the read-only fetch/normalize pipeline.

A provider is a pure callable ``(token, repo, config) -> LensData``. It fetches
a single public repository's issues using the caller's own credentials (GitHub:
the user's OAuth token; GitLab: anonymous, or the operator's optional instance
token for public projects only, see gitlab_fetch) and normalizes
them onto the provider-neutral shapes in ``git_lens.types``.

Strict boundary (keeps this an OSS read-lens, never a TruePPM-style sync hub):
no webhooks, no background/scheduled fetch, no write-back, no cross-repo
aggregation, no issue-history analytics. Each call is a point-in-time projection
of one source, triggered by a user request.
"""
from __future__ import annotations

import hashlib
import hmac
import logging
import re
import time
from dataclasses import dataclass
from typing import Callable
from urllib.parse import quote, urlsplit

import requests
from django.conf import settings
from django.core.cache import cache
from django.utils import timezone
from django.views.decorators.debug import sensitive_variables

from boards.card_signals import signal_today
from visiban import tls_trust
from visiban.cache_outage import CACHE_OUTAGE_ERRORS, log_cache_outage

from . import fuzz_stub, metrics
from .gitlab_url import InvalidGitLabURL, normalize_gitlab_base_url
from .types import (
    LensAxis,
    LensConfig,
    LensData,
    LensFilters,
    LensLabel,
    LensUser,
    NormalizedIssue,
    PipelineEvidence,
)

logger = logging.getLogger("git_lens")

# --- tuning ---------------------------------------------------------------
PER_PAGE = 100  # already both providers' per-page maximum
DEFAULT_MAX_PAGES = 3  # → 300 issues per board, the pre-#1580 hard cap
# Ceiling on the operator setting. Every page is one more outbound call charged to
# the shared provider rate limit (anonymous GitLab reads are billed to the
# instance's own IP) and ten more seconds of worst-case fetch time, so the setting
# is a dial, not an off switch for the bound.
MAX_PAGES_CEILING = 10


def clamp_max_pages(value) -> int:
    """``GIT_LENS_MAX_PAGES`` reduced to a usable page count.

    Out-of-range values clamp to 1..``MAX_PAGES_CEILING`` rather than raising, and
    anything that is not an int falls back to the default: a misconfigured env var
    should degrade the lens to a sane cap, never stop the app booting or make the
    fetch unbounded.
    """
    if isinstance(value, str):
        try:
            value = int(value.strip())
        except ValueError:
            return DEFAULT_MAX_PAGES
    if isinstance(value, bool) or not isinstance(value, int):
        return DEFAULT_MAX_PAGES
    return max(1, min(MAX_PAGES_CEILING, value))


MAX_PAGES = clamp_max_pages(getattr(settings, "GIT_LENS_MAX_PAGES", DEFAULT_MAX_PAGES))
MAX_ISSUES = PER_PAGE * MAX_PAGES
# Closed-issue limit (#1581). With no state filter, open issues get the whole page
# budget and closed issues are read separately: ONE page of the most recently
# updated ones, sized to the limit. A fixed choice set (not free text) keeps the
# cache-key fan-out it adds to five values, and the single page keeps the extra
# outbound cost to one call (CLOSED_PAGES, counted in views' worst-case formula).
# DEFAULT_CLOSED_LIMIT is the web app's default, which it sends explicitly; the
# API's own default (no closed_limit param) stays the single state=all read, so
# the 1.x response contract is unchanged. It is also the fallback for an
# out-of-choice value reaching a provider directly.
CLOSED_LIMIT_CHOICES = (0, 20, 50, 100)
DEFAULT_CLOSED_LIMIT = 50
CLOSED_PAGES = 1
# Branches + open MRs are only fetched for the "pipeline" column dim, and are
# capped harder than issues: the linking only needs recent/active branches and
# the open-MR set, so a low cap keeps the extra outbound calls bounded.
MAX_AUX_PAGES = 2  # ≤ 200 branches and ≤ 200 open MRs considered for pipeline linking
REQUEST_TIMEOUT = 10  # seconds
# The gitlab.com default. The live base is gitlab_base(), which reads the
# operator's GIT_LENS_GITLAB_URL (#1645); unset, it is this value.
GITLAB_BASE = "https://gitlab.com"
# How long the instance-token visibility verdict for one project is cached (#1645).
# The verdict is a property of the project, not of any viewer, so it is shared.
GITLAB_VISIBILITY_CACHE_TTL = 300

_STATUS_PREFIXES = ("status::", "status:")
_NO_STATUS = "__nostatus__"
# The single synthetic "no value on this dimension" sentinel. It does double duty:
# the swimlane axis key for issues with no milestone/assignee/label, AND the
# accepted ``?milestone=`` value meaning "only issues with no milestone". There
# used to be a second constant for the filter spelling; they were the same string
# and drifting them apart would silently return the wrong issue set, so there is
# deliberately only one (#1067).
_NONE = "__none__"

# How long a repo's GitHub milestone title→number map is cached. Bounded by the
# same order of magnitude as the board cache: the map only changes when someone
# creates or renames a milestone upstream.
GITHUB_MILESTONE_CACHE_TTL = 600

# Pipeline column dimension — a fixed, opinionated software workflow derived from
# repo state (issue + branch + MR). Keys are internal enum values; labels are
# resolved below, never read from a board's editable column names (which would
# break on renames / non-English instances).
_PIPELINE_KEYS = ["backlog", "todo", "doing", "review", "done"]
_PIPELINE_LABELS = {
    "backlog": "Backlog",
    "todo": "To Do",
    "doing": "Doing",
    "review": "Review",
    "done": "Done",
}

# The issue number a branch (or an MR's source branch) is for, tolerant of the
# common prefixed conventions: "746-title", "feat/746-title", "fix/746-x" all → 746.
# The number must be a whole token (bounded by start / slash / dash / underscore) so
# "release/1.2.0" or "v2-foo" don't spuriously match.
_BRANCH_ISSUE_RE = re.compile(r"(?:^|[/_-])(\d{1,7})(?=[-_/]|$)")
# Default closing keywords (GitLab & GitHub both honor these in MR/PR descriptions).
_CLOSES_RE = re.compile(
    r"\b(?:clos(?:e|es|ed|ing)|fix(?:es|ed|ing)?|resolv(?:e|es|ed|ing))\b[:\s]+#(\d+)",
    re.IGNORECASE,
)
_MENTION_RE = re.compile(r"#(\d+)")


# --- errors ---------------------------------------------------------------
class LensError(Exception):
    """Base for any upstream/provider failure surfaced to the client."""


class LensAuthError(LensError):
    """The caller needs to (re)connect their provider account, or the token expired."""


class LensNotFound(LensError):
    """Repo/project not found or not public."""


class LensRateLimited(LensError):
    """The provider is throttling requests."""

    def __init__(self, message: str = "", retry_after: str | None = None):
        super().__init__(message)
        self.retry_after = retry_after


# --- registry (internal; public hook deferred to keep-decision) -----------
_REGISTRY: dict[str, Callable[[str | None, str, LensConfig, LensFilters], LensData]] = {}


def register(provider_id: str):
    def _deco(fn):
        _REGISTRY[provider_id] = fn
        return fn

    return _deco


def get_provider(provider_id: str):
    return _REGISTRY.get(provider_id)


def available_providers() -> list[str]:
    return sorted(_REGISTRY)


# --- pivot (shared by all providers) --------------------------------------
def _status_from_labels(labels: list[LensLabel]) -> str | None:
    for lbl in labels:
        low = lbl.name.lower()
        for pref in _STATUS_PREFIXES:
            if low.startswith(pref):
                value = lbl.name[len(pref):].strip()
                if value:
                    return value
    return None


def _pipeline_key(issue: NormalizedIssue) -> str:
    """Approved precedence ladder (first match wins). ``closed`` always wins, so a
    stale branch on a closed issue still reads as Done. An open MR (whether it
    closes or only references the issue) outranks a bare branch."""
    if issue.state == "closed":
        return "done"
    if issue.has_open_pr:
        return "review"
    if issue.has_branch:
        return "doing"
    if issue.milestone:
        return "todo"
    return "backlog"


def _issue_num_from_branch(name: str) -> int | None:
    m = _BRANCH_ISSUE_RE.search(name or "")
    return int(m.group(1)) if m else None


def _as_str_or_none(v) -> str | None:
    """Coerce a provider-supplied scalar to ``str | None`` at the normalization
    boundary. Provider JSON is untrusted shape, not just untrusted content —
    ``milestone_due``/``milestone_state`` have been observed as int/dict/etc,
    which crashes ``_current_milestone``'s slicing/``.lower()`` downstream (#1085).
    Anything that isn't already a string is dropped rather than stringified, so a
    malformed value degrades to "no date"/"no state" instead of propagating a
    garbage value into the UI."""
    return v if isinstance(v, str) else None


@dataclass
class _PR:
    """Provider-neutral view of one open merge/pull request, for issue linking."""

    number: int
    url: str
    source_branch: str
    title: str
    body: str


def _link_pipeline(issues: list[NormalizedIssue], branch_names: list[str], prs: list[_PR]):
    """Populate has_branch / has_open_pr / pipeline_evidence on each issue from the
    repo's branches and open MRs. Pure function over already-fetched data — the
    provider-specific API shapes are normalized to ``branch_names`` and ``_PR``
    before this runs, so the linking rules live in one place for every provider."""
    branch_by_num: dict[int, str] = {}
    for name in branch_names:
        n = _issue_num_from_branch(name)
        if n is not None:
            branch_by_num.setdefault(n, name)

    # An MR that *closes* an issue outranks one that merely references it.
    closing_mr: dict[int, _PR] = {}
    ref_mr: dict[int, _PR] = {}
    for pr in prs:
        # Cap the scanned text: MR/PR bodies are unbounded provider input and a
        # closing/reference keyword realistically appears near the top. Bounds the
        # per-fetch regex work to ≤ (open MRs) × 8 KB regardless of body size.
        text = f"{pr.title}\n{pr.body}"[:8000]
        closes = {int(m.group(1)) for m in _CLOSES_RE.finditer(text)}
        mentions = {int(m.group(1)) for m in _MENTION_RE.finditer(text)}
        bn = _issue_num_from_branch(pr.source_branch)
        if bn is not None:
            mentions.add(bn)  # the issue the MR's source branch is built on
        for n in closes:
            closing_mr.setdefault(n, pr)
        for n in mentions - closes:
            ref_mr.setdefault(n, pr)

    for issue in issues:
        num = issue.number
        branch = branch_by_num.get(num)
        closing = closing_mr.get(num)
        mr = closing or ref_mr.get(num)
        issue.has_branch = branch is not None
        issue.has_open_pr = mr is not None
        if branch is not None or mr is not None:
            issue.pipeline_evidence = PipelineEvidence(
                branch=branch,
                mr_number=mr.number if mr else None,
                mr_url=mr.url if mr else None,
                mr_closes=closing is not None,
            )


_OUTCOME_BY_ERROR = (
    # Most specific first: every class below subclasses LensError.
    (LensRateLimited, "rate_limited"),
    (LensNotFound, "not_found"),
    (LensAuthError, "auth_error"),
    (LensError, "http_error"),
)


@sensitive_variables("headers", "token")
def _provider_get(url, *, headers, params, raise_for, provider, kind, repo):
    """The ONE place the lens makes an outbound HTTP request (#1061).

    Every upstream leg goes through here so that none can escape the admin usage
    counters or the ``git_lens.outbound`` log line — a leg added later with a bare
    ``requests.get`` would make the admin view under-report, which is worse than
    no view at all. ``test_every_outbound_call_goes_through_provider_get`` enforces
    that no bare ``requests.get`` remains elsewhere in this module.

    The ``requests.get`` call passes ``allow_redirects=False`` (#1086): it follows
    redirects by default, so once a per-connection base URL exists (#1645) a 3xx
    from an attacker-influenced host would become an SSRF primitive that bypasses
    the hardcoded-host defense. Neither provider API redirects on these paths, so a
    3xx is an upstream error: both ``raise_for`` callbacks reject any non-200
    status, mapping it to ``LensError`` (the ``http_error`` outcome) instead of
    reading a redirect body as success. Redirects are therefore no longer followed
    transparently: a moved or renamed repository now surfaces as an upstream error.
    Apart from that, the call forwards url, headers, params and timeout unchanged
    and this helper otherwise only observes. ``repo`` is the board-admin-configured
    public slug. The token lives only inside ``headers``, which are never logged.
    """
    if "Authorization" in headers and provider == "gitlab" and not _is_gitlab_api_url(url):
        # Defense in depth for the instance token (#1645): every GitLab URL is built
        # from gitlab_base(), so this never fires today. If a later leg ever builds
        # one from upstream data (a web_url, a next-page link), the token must not
        # follow it to another host. The request itself still goes out anonymously.
        headers = {k: v for k, v in headers.items() if k != "Authorization"}
    started = time.monotonic()
    status_code = None
    outcome = "ok"
    try:
        if fuzz_stub.enabled():
            # CI schema-fuzz only (#1338): canned response, no network. Refused
            # outside DEBUG by settings.py and re-checked by enabled().
            resp = fuzz_stub.response(provider, kind, params)
        else:
            resp = requests.get(
                url,
                headers=headers,
                params=params,
                timeout=REQUEST_TIMEOUT,
                allow_redirects=False,
                # {} unless OUTBOUND_TLS_EXTRA_CA_FILE is set (#3001).
                **tls_trust.requests_kwargs(),
            )
        status_code = getattr(resp, "status_code", None)
        raise_for(resp)
        return resp
    except requests.RequestException:
        outcome = "network_error"
        raise
    except LensError as exc:
        outcome = next(o for cls, o in _OUTCOME_BY_ERROR if isinstance(exc, cls))
        raise
    finally:
        metrics.record_outbound(
            provider,
            kind,
            outcome,
            status_code=status_code if isinstance(status_code, int) else None,
            duration_ms=int((time.monotonic() - started) * 1000),
            repo=repo,
        )


@sensitive_variables("headers", "token")
def _paginate(url, headers, base_params, raise_for, *, provider, kind, repo, cap=MAX_AUX_PAGES) -> list[dict]:
    """Fetch a paginated list endpoint up to ``cap`` pages, raising on upstream
    errors via the provider's ``raise_for``. Shared by the branch/MR aux fetches."""
    items: list[dict] = []
    for page in range(1, cap + 1):
        resp = _provider_get(
            url,
            headers=headers,
            params={**base_params, "per_page": PER_PAGE, "page": page},
            raise_for=raise_for,
            provider=provider,
            kind=kind,
            repo=repo,
        )
        batch = resp.json()
        if not batch:
            break
        items.extend(batch)
        if len(batch) < PER_PAGE:
            break
    return items


def _current_milestone(issues: list[NormalizedIssue], column_dim: str) -> str | None:
    """The milestone currently being worked on, or None.

    Precedence is column_dim-independent so the "Current" badge doesn't move when
    the viewer switches column views:
      1. Among not-closed milestones with at least one open issue and a due date,
         the nearest upcoming due (today or later); if all are past, the most recent
         past due (an overdue milestone is still the one in progress).
      2. Only when no candidate has a due date AND pipeline columns are in play: the
         milestone with the most issues in Doing/Review (actual in-progress work).
      3. Otherwise nothing is marked current.
    The synthetic "(no milestone)" lane is never current. At most one milestone wins;
    ties break on milestone title so the result is stable across fetches.
    """
    meta: dict[str, tuple[str | None, str | None]] = {}  # title -> (state, due-date)
    open_count: dict[str, int] = {}
    work_count: dict[str, int] = {}  # Doing/Review — only real under pipeline columns
    for i in issues:
        m = i.milestone
        if not m:
            continue
        if m not in meta:
            # due may be a full datetime (GitHub due_on); normalize to a date.
            meta[m] = (i.milestone_state, (i.milestone_due or "")[:10] or None)
        if i.state == "open":
            open_count[m] = open_count.get(m, 0) + 1
        if column_dim == "pipeline" and any(c in ("doing", "review") for c in i.column_keys):
            work_count[m] = work_count.get(m, 0) + 1

    candidates = [
        m for m in meta
        if open_count.get(m, 0) > 0 and (meta[m][0] or "").lower() != "closed"
    ]
    if not candidates:
        return None

    dated = [(meta[m][1], m) for m in candidates if meta[m][1]]
    if dated:
        # Milestone due dates are plain dates: compare on the instance's day (#2312).
        today = signal_today().isoformat()
        upcoming = sorted((d, m) for d, m in dated if d >= today)
        if upcoming:
            return upcoming[0][1]
        return sorted(dated, reverse=True)[0][1]  # most-recent past due (overdue, still current)

    if column_dim == "pipeline":
        worked = sorted(((work_count.get(m, 0), m) for m in candidates), key=lambda x: (-x[0], x[1]))
        if worked and worked[0][0] > 0:
            return worked[0][1]
    return None


def apply_pivot(issues: list[NormalizedIssue], config: LensConfig):
    """Compute the column and swimlane axes from the issues and assign each
    issue its ``column_keys``/``swimlane_keys``. Mutates the issues in place and
    returns ``(columns, swimlanes, issues)``."""
    column_dim = config.column_dim
    swimlane_dim = config.swimlane_dim

    # Fallback: if "status" columns were requested but no issue carries a status
    # label, degrade to open/closed columns so the board isn't a single column.
    if column_dim == "status" and not any(_status_from_labels(i.labels) for i in issues):
        column_dim = "state"

    def col_keys(issue: NormalizedIssue) -> list[str]:
        if column_dim == "pipeline":
            return [_pipeline_key(issue)]
        if column_dim == "state":
            return [issue.state]
        status = _status_from_labels(issue.labels)
        return [status] if status else [_NO_STATUS]

    def swim_keys(issue: NormalizedIssue) -> list[str]:
        if swimlane_dim == "assignee":
            return [a.username for a in issue.assignees] or [_NONE]
        if swimlane_dim == "label":
            return [lbl.name for lbl in issue.labels] or [_NONE]
        return [issue.milestone] if issue.milestone else [_NONE]  # milestone (default)

    col_seen: list[str] = []
    swim_seen: list[str] = []
    for issue in issues:
        issue.column_keys = col_keys(issue)
        issue.swimlane_keys = swim_keys(issue)
        for c in issue.column_keys:
            if c not in col_seen:
                col_seen.append(c)
        for s in issue.swimlane_keys:
            if s not in swim_seen:
                swim_seen.append(s)

    def col_label(key: str) -> str:
        return {
            **_PIPELINE_LABELS,
            "__nostatus__": "No status",
            "open": "Open",
            "closed": "Closed",
        }.get(key, key)

    none_label = {
        "milestone": "(no milestone)",
        "assignee": "(unassigned)",
        "label": "(no label)",
    }.get(swimlane_dim, "(none)")

    # Column ordering: fixed for state; the full fixed workflow for pipeline (every
    # column always shown, even when empty, so "Doing"/"Review" don't vanish);
    # alphabetical for status with the synthetic "No status" bucket pinned last.
    if column_dim == "state":
        ordered_cols = [c for c in ("open", "closed") if c in col_seen]
    elif column_dim == "pipeline":
        ordered_cols = list(_PIPELINE_KEYS)
    else:
        ordered_cols = sorted(c for c in col_seen if c != _NO_STATUS)
        if _NO_STATUS in col_seen:
            ordered_cols.append(_NO_STATUS)

    ordered_swims = sorted(s for s in swim_seen if s != _NONE)
    if _NONE in swim_seen:
        ordered_swims.append(_NONE)

    columns = [LensAxis(key=k, label=col_label(k)) for k in ordered_cols]
    swimlanes = [
        LensAxis(key=k, label=none_label if k == _NONE else k) for k in ordered_swims
    ]

    # Mark the milestone currently being worked on so the frontend sorts it first
    # and badges it. Only meaningful when swimlaning by milestone.
    if swimlane_dim == "milestone":
        current = _current_milestone(issues, column_dim)
        if current is not None:
            for s in swimlanes:
                if s.key == current:
                    s.is_current = True
                    break

    return columns, swimlanes, issues


def _applied_closed_limit(filters: LensFilters) -> int | None:
    """The closed-issue limit a fetch applies, or None for the single state=all pass.

    Only an unfiltered-state fetch splits open from closed: ``state=open`` never
    reads closed issues and ``state=closed`` is an explicit request for them, which
    gets the full page budget. A value outside the choice set is treated as the
    default rather than trusted, so a direct caller cannot size the closed page.
    """
    if filters.state is not None or filters.closed_limit is None:
        return None
    if filters.closed_limit not in CLOSED_LIMIT_CHOICES:
        return DEFAULT_CLOSED_LIMIT
    return filters.closed_limit


def _merge_closed(issues: list[NormalizedIssue], closed: list[NormalizedIssue]) -> None:
    """Append the closed pass, skipping any issue the open pass already holds (one
    closed between the two requests would otherwise render twice)."""
    seen = {i.number for i in issues}
    issues.extend(i for i in closed if i.number not in seen)


def _finalize(issues, truncated, provider, repo, source_url, config, closed_limit=None,
              closed_truncated=False) -> LensData:
    columns, swimlanes, issues = apply_pivot(issues, config)
    return LensData(
        columns=columns,
        swimlanes=swimlanes,
        issues=issues,
        fetched_at=timezone.now().isoformat(),
        source_provider=provider,
        source_repo=repo,
        source_url=source_url,
        truncated=truncated,
        # When truncated we don't know the true total without extra calls, so omit it.
        total_count=None if truncated or closed_truncated else len(issues),
        closed_limit=closed_limit,
        closed_truncated=closed_truncated,
        # Milestone suggestions for the filter combobox, derived from the fetched
        # issues — the GitLab/GitHub milestones-LIST endpoints require auth even for
        # public repos, so we cannot list them anonymously. The filter itself accepts
        # any typed value (server-side), so an off-window milestone still works.
        available_milestones=sorted({i.milestone for i in issues if i.milestone}),
    )


def _filter_by_milestone(issues, milestone):
    """Client-side milestone filter. ``__none__`` keeps issues with no milestone.

    Still live, despite GitHub milestone filtering moving server-side in #1067:
    this is the fallback for the one case where the server-side path cannot
    answer — a GitHub repo whose milestone roster exceeded the single lookup page,
    so a title we did not find may still exist on a page we never read. There,
    resolution is *unknown* rather than *negative*, and guessing "no such
    milestone" would be a wrong answer. Do not delete this on a "no callers"
    reading; see ``github_fetch``.
    """
    if not milestone:
        return issues
    if milestone == _NONE:
        return [i for i in issues if not i.milestone]
    return [i for i in issues if i.milestone == milestone]


# --- GitHub ---------------------------------------------------------------
def _raise_for_github(resp: requests.Response) -> None:
    if resp.status_code == 200:
        return
    if resp.status_code == 404:
        raise LensNotFound("Repository not found or not public.")
    if resp.status_code in (401, 403):
        if resp.headers.get("X-RateLimit-Remaining") == "0":
            raise LensRateLimited(retry_after=resp.headers.get("X-RateLimit-Reset"))
        if resp.status_code == 401:
            raise LensAuthError("GitHub authentication failed.")
        raise LensRateLimited()  # 403 without remaining header → abuse/secondary limit
    raise LensError(f"GitHub API error ({resp.status_code}).")


def _github_issue(raw: dict) -> NormalizedIssue:
    milestone = raw.get("milestone")
    return NormalizedIssue(
        number=raw["number"],
        title=raw.get("title") or "",
        url=raw.get("html_url", ""),
        state=raw.get("state", "open"),
        labels=[
            LensLabel(name=lbl["name"], color=(lbl.get("color") or "888888"))
            for lbl in raw.get("labels", [])
            if isinstance(lbl, dict)
        ],
        assignees=[
            LensUser(username=a.get("login", ""), avatar_url=a.get("avatar_url", ""))
            for a in raw.get("assignees", [])
        ],
        milestone=milestone.get("title") if milestone else None,
        milestone_due=_as_str_or_none(milestone.get("due_on")) if milestone else None,
        milestone_state=_as_str_or_none(milestone.get("state")) if milestone else None,
    )


@sensitive_variables("headers", "token")
def _github_milestone_map(repo_path: str, headers: dict, token: str | None, repo: str = "") -> tuple[dict[str, int], bool]:
    """Return ``(title -> number, roster_is_complete)`` for the repo's milestones.

    GitHub's issues API filters by milestone *number*, never by title, so a
    title-based filter has to be resolved before the issue fetch. Deliberately
    ONE page (100 milestones): a repo with more is vanishingly rare, the caller
    degrades gracefully when the roster is capped, and every extra page is
    charged against the single-flight lock's worst-case budget (see
    ``views._WORST_CASE_FETCH_SECONDS``).

    Cached per *credential*, never per repo alone. GitHub reads use the viewer's
    own token, which may see repos — and therefore milestone rosters — that other
    members of the same board cannot. A repo-only cache key would leak one
    member's token-authorized view to everyone else, which is exactly the boundary
    ``views._board_cache_key``'s ``user_scope`` exists to hold. Scoping on the
    credential rather than on the user id is deliberate: a rotated or revoked token
    then invalidates its own roster instead of leaving a user-id key serving a
    roster fetched under the old credential.

    The credential is reduced to an HMAC keyed on ``SECRET_KEY``, never a bare
    hash. Cache keys live in a shared, enumerable keyspace and surface in slow logs
    and APM breadcrumbs; a bare ``sha256(token)`` there would be an offline
    verification oracle for anyone holding a candidate token. The token itself is
    never stored, returned or logged.

    The whole map is cached under ONE key rather than a key per queried title:
    a per-title cache would reintroduce the unbounded cache-key fan-out this
    issue exists to close.
    """
    cache_key = None
    if token:
        credential = hmac.new(
            settings.SECRET_KEY.encode(), token.encode(), hashlib.sha256
        ).hexdigest()[:32]
        cache_key = f"git_lens:gh_milestones:v1:{credential}:{repo_path}"
        try:
            cached = cache.get(cache_key)
        except CACHE_OUTAGE_ERRORS as exc:
            # Only reached inside a fetch the view already budgeted, so a miss
            # here costs one bounded call, not an unbounded one (#1465).
            log_cache_outage("the git lens milestone map", exc)
            cached = None
            cache_key = None
        if cached is not None:
            return cached["map"], cached["complete"]

    resp = _provider_get(
        f"https://api.github.com/repos/{repo_path}/milestones",
        headers=headers,
        params={"state": "all", "per_page": PER_PAGE},
        raise_for=_raise_for_github,
        provider="github",
        kind="milestones",
        repo=repo or repo_path,
    )
    batch = resp.json() or []
    # Same untrusted-shape discipline as _as_str_or_none: a milestone whose title
    # or number isn't the type we expect is dropped, not coerced.
    mapping = {
        m["title"]: m["number"]
        for m in batch
        if isinstance(m, dict)
        and isinstance(m.get("title"), str)
        and isinstance(m.get("number"), int)
    }
    complete = len(batch) < PER_PAGE
    if cache_key is not None:
        try:
            cache.set(
                cache_key, {"map": mapping, "complete": complete}, GITHUB_MILESTONE_CACHE_TTL
            )
        except CACHE_OUTAGE_ERRORS as exc:
            log_cache_outage("the git lens milestone map", exc)
    return mapping, complete


@register("github")
@sensitive_variables("headers", "token")
def github_fetch(token: str | None, repo: str, config: LensConfig, filters: LensFilters) -> LensData:
    headers = {
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"

    # Encode each path segment so a crafted repo_slug cannot alter the API path
    # (defense in depth alongside the serializer's strict validation).
    repo_path = "/".join(quote(seg, safe="") for seg in repo.split("/"))
    source_url = f"https://github.com/{repo}"

    closed_limit = _applied_closed_limit(filters)
    if closed_limit is not None:
        state_param = "open"  # closed issues come from their own capped pass below
    else:
        state_param = filters.state if filters.state in ("open", "closed") else "all"
    base_params: dict[str, str | int] = {"state": state_param, "per_page": PER_PAGE}

    # Label + assignee go straight to GitHub. Both values are user-controlled, so
    # they are passed as `params` — requests URL-encodes them — and never
    # interpolated into the URL string. `labels` is comma-joined and AND-ed by
    # GitHub (an issue must carry every listed label); the list arrives already
    # deduped, sorted and capped from views._parse_filters.
    if filters.labels:
        base_params["labels"] = ",".join(filters.labels)
    if filters.assignee:
        base_params["assignee"] = filters.assignee

    # Milestone: server-side as of #1067. GitHub filters by milestone NUMBER, so a
    # title has to be resolved first — which is why this used to be applied
    # client-side, silently dropping any matching issue outside the 300-issue
    # budget. The "__none__" sentinel needs no lookup at all: GitHub accepts the
    # literal "none".
    client_side_milestone = False
    if filters.milestone == _NONE:
        base_params["milestone"] = "none"
    elif filters.milestone:
        roster, roster_complete = _github_milestone_map(repo_path, headers, token, repo)
        number = roster.get(filters.milestone)
        if number is not None:
            base_params["milestone"] = str(number)
        elif roster_complete:
            # We read the whole roster and this title is not in it, so the
            # milestone genuinely does not exist upstream → an empty board is the
            # honest answer, and it costs zero further requests. Falling back to a
            # client-side pass here would make "no such milestone" indistinguishable
            # from "no matches inside the fetched window".
            return _finalize([], False, "github", repo, source_url, config, closed_limit)
        else:
            # The roster was capped at one page, so the title may live on a page we
            # never read: resolution is unknown, not negative. Degrade to the
            # pre-#1067 client-side filter and mark the result truncated so the UI
            # says the set may be incomplete.
            client_side_milestone = True

    issues: list[NormalizedIssue] = []
    truncated = False
    for page in range(1, MAX_PAGES + 1):
        resp = _provider_get(
            f"https://api.github.com/repos/{repo_path}/issues",
            headers=headers,
            params={**base_params, "page": page},
            raise_for=_raise_for_github,
            provider="github",
            kind="issues",
            repo=repo,
        )
        batch = resp.json()
        if not batch:
            break
        for raw in batch:
            # The GitHub issues endpoint also returns pull requests; skip them.
            if "pull_request" in raw:
                continue
            issues.append(_github_issue(raw))
        if len(batch) < PER_PAGE:
            break
    else:
        truncated = True  # hit the page cap with full pages → more may exist

    closed_truncated = False
    if closed_limit:
        resp = _provider_get(
            f"https://api.github.com/repos/{repo_path}/issues",
            headers=headers,
            params={
                **base_params, "state": "closed", "per_page": closed_limit, "page": 1,
                "sort": "updated", "direction": "desc",
            },
            raise_for=_raise_for_github,
            provider="github",
            kind="issues",
            repo=repo,
        )
        batch = resp.json() or []
        # Judged on the raw page: pull requests are dropped below, so a full page
        # can yield fewer issues and still mean more closed issues exist.
        closed_truncated = len(batch) >= closed_limit
        _merge_closed(issues, [_github_issue(raw) for raw in batch if "pull_request" not in raw])

    if client_side_milestone:
        issues = _filter_by_milestone(issues, filters.milestone)
        truncated = True

    if config.column_dim == "pipeline":
        _enrich_github_pipeline(issues, repo_path, headers, repo)

    return _finalize(issues, truncated, "github", repo, source_url, config, closed_limit, closed_truncated)


@sensitive_variables("headers", "token")
def _enrich_github_pipeline(issues, repo_path, headers, repo="") -> None:
    """Fetch the repo's branches and open PRs and link them to issues so the
    pipeline columns can place Doing (has branch) / Review (open PR)."""
    repo = repo or repo_path
    branches = _paginate(
        f"https://api.github.com/repos/{repo_path}/branches", headers, {}, _raise_for_github,
        provider="github", kind="branches", repo=repo,
    )
    pulls = _paginate(
        f"https://api.github.com/repos/{repo_path}/pulls",
        headers,
        {"state": "open"},
        _raise_for_github,
        provider="github", kind="merge_requests", repo=repo,
    )
    prs = [
        _PR(
            number=p.get("number"),
            url=p.get("html_url", ""),
            source_branch=(p.get("head") or {}).get("ref", "") or "",
            title=p.get("title") or "",
            body=p.get("body") or "",
        )
        for p in pulls
    ]
    _link_pipeline(issues, [b.get("name", "") for b in branches], prs)


# --- GitLab ---------------------------------------------------------------
def _raise_for_gitlab(resp: requests.Response) -> None:
    if resp.status_code == 200:
        return
    if resp.status_code == 404:
        raise LensNotFound("Project not found or not public.")
    if resp.status_code == 429:
        raise LensRateLimited(retry_after=resp.headers.get("Retry-After"))
    if resp.status_code in (401, 403):
        raise LensAuthError("GitLab authentication failed.")
    raise LensError(f"GitLab API error ({resp.status_code}).")


def _gitlab_issue(raw: dict) -> NormalizedIssue:
    state = "open" if raw.get("state") == "opened" else "closed"
    labels: list[LensLabel] = []
    for lbl in raw.get("labels", []):
        if isinstance(lbl, dict):  # with_labels_details=true → dicts with colors
            labels.append(LensLabel(name=lbl["name"], color=(lbl.get("color") or "#888888").lstrip("#")))
        else:  # plain string fallback
            labels.append(LensLabel(name=lbl))
    milestone = raw.get("milestone")
    return NormalizedIssue(
        number=raw.get("iid") or raw.get("id"),
        title=raw.get("title") or "",
        url=raw.get("web_url", ""),
        state=state,
        labels=labels,
        assignees=[
            LensUser(username=a.get("username", ""), avatar_url=a.get("avatar_url", ""))
            for a in raw.get("assignees", [])
        ],
        milestone=milestone.get("title") if milestone else None,
        milestone_due=_as_str_or_none(milestone.get("due_date")) if milestone else None,
        milestone_state=_as_str_or_none(milestone.get("state")) if milestone else None,
    )


def gitlab_base() -> str:
    """The GitLab base URL the lens reads, from ``GIT_LENS_GITLAB_URL`` (#1645).

    Re-validated on every call (it is cheap) so a value that reaches settings by
    another route than ``settings.py``'s boot check is still refused.
    """
    return normalize_gitlab_base_url(getattr(settings, "GIT_LENS_GITLAB_URL", ""))


@sensitive_variables("value")
def gitlab_instance_token() -> str | None:
    """The operator's ``GIT_LENS_GITLAB_TOKEN``, or None when unset (#1645)."""
    value = getattr(settings, "GIT_LENS_GITLAB_TOKEN", "") or ""
    value = value.strip() if isinstance(value, str) else ""
    return value or None


def gitlab_auth_mode() -> str:
    """``"token"`` when an instance GitLab token is configured, else ``"anonymous"``."""
    return "token" if gitlab_instance_token() else "anonymous"


def _is_gitlab_api_url(url: str) -> bool:
    """True only for a URL under the configured base's ``/api/v4/`` path.

    Compared on the parsed scheme, host and port plus a path prefix, never a
    string prefix, so ``https://gitlab.com.evil.example`` does not pass for
    ``https://gitlab.com``.
    """
    try:
        base = urlsplit(gitlab_base())
        target = urlsplit(url)
        same_origin = (
            target.scheme == base.scheme
            and (target.hostname or "") == (base.hostname or "")
            and target.port == base.port
        )
    except (InvalidGitLabURL, ValueError):
        return False
    return (
        same_origin
        and not target.username
        and not target.password
        and target.path.startswith(f"{base.path}/api/v4/")
    )


@sensitive_variables("token")
def _drop_confidential(batch, token):
    """Token mode only: drop confidential issues even if upstream ignored the filter.

    The ``confidential=false`` request param is the primary guard, but a bot account
    that can see confidential issues on a self-managed GitLab that mishandles the
    param would otherwise put them in the shared board cache (#1645). Anonymous
    reads are unchanged.

    An item is kept only when ``confidential`` is exactly ``False``: a missing,
    null or non-boolean field is dropped, because a guard on a possibly-absent
    input denies when it is absent (#1075). GitLab's issues API always sends the
    field, so this costs nothing on a well-behaved instance.
    """
    if not token:
        return batch
    return [raw for raw in batch if isinstance(raw, dict) and raw.get("confidential") is False]


def _access_open(level) -> bool:
    # GitLab's feature access levels: "enabled"/"public" = everyone who can see the
    # project; "private" = members only; "disabled" = off. Anything else, or a
    # missing field, is treated as not open (#1075: absent input denies).
    return level in ("enabled", "public")


@sensitive_variables("headers", "token")
def _require_public_gitlab_project(project_base: str, headers: dict, repo: str, *, needs_pipeline: bool) -> None:
    """Refuse a token-authorized read of anything an anonymous caller could not read.

    Without a token the lens can only ever see public projects, so a board admin
    who sets ``repo_slug`` can only show the board what the whole internet can
    see. The instance token can see whatever its account can, and the GitLab board
    cache is shared by every member of every board on that repo. Without this gate
    any board admin could read a private project through the bot (#1645). The rule
    is therefore: the token is used only when the project is ``public`` and the
    features the fetch reads (issues; plus repository and merge requests for the
    pipeline columns) are open to everyone. Otherwise the answer is the same
    ``LensNotFound`` an anonymous read gets for a private project.

    The verdict is cached for ``GITLAB_VISIBILITY_CACHE_TTL`` so the check costs at
    most one call per fetch. That call is counted in views' worst-case formula: it
    takes the slot the GitHub milestone-roster call takes, and a fetch is one
    provider or the other.
    """
    key = "git_lens:gitlab_public:" + hashlib.sha256(project_base.encode()).hexdigest()
    verdict = None
    try:
        verdict = cache.get(key)
    except CACHE_OUTAGE_ERRORS as exc:
        log_cache_outage("the git lens GitLab visibility cache read", exc)
    if not isinstance(verdict, dict):
        try:
            resp = _provider_get(
                project_base,
                headers=headers,
                params={},
                raise_for=_raise_for_gitlab,
                provider="gitlab",
                # Counted as part of the issues read it gates: adding a "projects" kind
                # would change the admin usage report's frozen outbound_by_kind shape.
                kind="issues",
                repo=repo,
            )
        except LensNotFound:
            # Cache the refusal too: otherwise a 404 stays slow on every request
            # while a non-public verdict answers fast, and a board admin could tell
            # from latency that a guessed path exists (#1645).
            try:
                cache.set(key, {"public": False}, GITLAB_VISIBILITY_CACHE_TTL)
            except CACHE_OUTAGE_ERRORS as exc:
                log_cache_outage("the git lens GitLab visibility cache write", exc)
            raise
        raw = resp.json()
        raw = raw if isinstance(raw, dict) else {}
        verdict = {
            "public": raw.get("visibility") == "public",
            "issues": _access_open(raw.get("issues_access_level")),
            "repository": _access_open(raw.get("repository_access_level")),
            "merge_requests": _access_open(raw.get("merge_requests_access_level")),
        }
        try:
            cache.set(key, verdict, GITLAB_VISIBILITY_CACHE_TTL)
        except CACHE_OUTAGE_ERRORS as exc:
            log_cache_outage("the git lens GitLab visibility cache write", exc)
    allowed = verdict.get("public") is True and verdict.get("issues") is True
    if allowed and needs_pipeline:
        allowed = verdict.get("repository") is True and verdict.get("merge_requests") is True
    if not allowed:
        raise LensNotFound("Project not found or not public.")


@register("gitlab")
@sensitive_variables("headers", "token")
def gitlab_fetch(token: str | None, repo: str, config: LensConfig, filters: LensFilters) -> LensData:
    """Read one GitLab project's issues; see ``_gitlab_fetch``.

    A 401/403 answered to the operator's instance token means that token expired
    or was revoked, not that the viewer must connect an account. ``LensAuthError``
    would send every viewer of every GitLab lens to a "connect your account"
    prompt they cannot satisfy (409 ``auth_required``), so in token mode it is
    reported as an upstream failure instead, with an operator-facing warning that
    names neither the token nor the repository's contents (#1645).
    """
    instance_mode = token is None and gitlab_instance_token() is not None
    try:
        return _gitlab_fetch(token, repo, config, filters)
    except LensAuthError:
        if not instance_mode:
            raise
        logger.warning(
            "git_lens: GitLab rejected GIT_LENS_GITLAB_TOKEN (401/403); "
            "rotate the token. GitLab lenses fail until then."
        )
        raise LensError("GitLab rejected the instance token.") from None


@sensitive_variables("headers", "token")
def _gitlab_fetch(token: str | None, repo: str, config: LensConfig, filters: LensFilters) -> LensData:
    # Public GitLab projects are readable anonymously, which sidesteps the
    # read_api-scope gap on Visiban's existing login-only OAuth tokens, so the
    # views never pass a viewer token here. The operator's instance token
    # (GIT_LENS_GITLAB_TOKEN, #1645) raises the rate limit when configured; unset,
    # the request is the same anonymous one as before.
    try:
        gitlab_url = gitlab_base()
    except InvalidGitLabURL:
        raise LensError("The GitLab base URL is misconfigured.") from None
    token = token or gitlab_instance_token()
    headers = {}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    project = quote(repo, safe="")
    base = f"{gitlab_url}/api/v4/projects/{project}"
    if token:
        _require_public_gitlab_project(base, headers, repo, needs_pipeline=config.column_dim == "pipeline")

    # Every filter is applied server-side so it reaches issues outside the fetch
    # budget. GitLab's milestone param takes the title directly; the literal
    # "None" selects issues with no milestone. Label and assignee values are
    # user-controlled and are passed via `params` (requests URL-encodes them),
    # never interpolated into the URL.
    base_params = {"per_page": PER_PAGE, "scope": "all", "with_labels_details": "true"}
    closed_limit = _applied_closed_limit(filters)
    if closed_limit is not None:
        base_params["state"] = "opened"  # closed issues come from their own capped pass
    elif filters.state in ("open", "closed"):
        base_params["state"] = "opened" if filters.state == "open" else "closed"
    if filters.milestone:
        base_params["milestone"] = "None" if filters.milestone == _NONE else filters.milestone
    if filters.labels:
        # Comma-joined = AND on GitLab too (issue must carry every listed label).
        base_params["labels"] = ",".join(filters.labels)
    if filters.assignee:
        base_params["assignee_username"] = filters.assignee
    if token:
        # A token whose account is a project member can see confidential issues;
        # an anonymous reader never can, and the board cache is shared (#1645).
        base_params["confidential"] = "false"

    issues: list[NormalizedIssue] = []
    truncated = False
    for page in range(1, MAX_PAGES + 1):
        resp = _provider_get(
            f"{base}/issues",
            headers=headers,
            params={**base_params, "page": page},
            raise_for=_raise_for_gitlab,
            provider="gitlab",
            kind="issues",
            repo=repo,
        )
        batch = resp.json()
        if not batch:
            break
        issues.extend(_gitlab_issue(raw) for raw in _drop_confidential(batch, token))
        if len(batch) < PER_PAGE:
            break
    else:
        truncated = True

    closed_truncated = False
    if closed_limit:
        resp = _provider_get(
            f"{base}/issues",
            headers=headers,
            params={
                **base_params, "state": "closed", "per_page": closed_limit, "page": 1,
                "order_by": "updated_at", "sort": "desc",
            },
            raise_for=_raise_for_gitlab,
            provider="gitlab",
            kind="issues",
            repo=repo,
        )
        batch = resp.json() or []
        closed_truncated = len(batch) >= closed_limit
        _merge_closed(issues, [_gitlab_issue(raw) for raw in _drop_confidential(batch, token)])

    if config.column_dim == "pipeline":
        _enrich_gitlab_pipeline(issues, base, headers, repo)

    return _finalize(
        issues, truncated, "gitlab", repo, f"{gitlab_url}/{repo}", config,
        closed_limit, closed_truncated,
    )


@sensitive_variables("headers", "token")
def _enrich_gitlab_pipeline(issues, project_base, headers, repo="") -> None:
    """Fetch the project's branches and open MRs and link them to issues so the
    pipeline columns can place Doing (has branch) / Review (open MR)."""
    branches = _paginate(
        f"{project_base}/repository/branches", headers, {}, _raise_for_gitlab,
        provider="gitlab", kind="branches", repo=repo,
    )
    mrs = _paginate(
        f"{project_base}/merge_requests", headers, {"state": "opened"}, _raise_for_gitlab,
        provider="gitlab", kind="merge_requests", repo=repo,
    )
    prs = [
        _PR(
            number=m.get("iid"),
            url=m.get("web_url", ""),
            source_branch=m.get("source_branch", "") or "",
            title=m.get("title") or "",
            body=m.get("description") or "",
        )
        for m in mrs
    ]
    _link_pipeline(issues, [b.get("name", "") for b in branches], prs)
