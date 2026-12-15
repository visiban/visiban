import hashlib
import json
import logging
import time

import requests
from django.conf import settings
from django.core.cache import cache
from django.db import transaction
from django.utils import timezone
from drf_spectacular.utils import OpenApiParameter, OpenApiResponse, extend_schema, inline_serializer
from rest_framework import serializers
from rest_framework.exceptions import PermissionDenied
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from allauth.socialaccount.models import SocialToken
from boards.broadcast import (
    EVT_LENS_CONNECTION_CONFIGURED,
    EVT_LENS_CONNECTION_REMOVED,
    record_board_event,
)
from boards.models import BoardMembership
from boards.permissions import SITE_ADMIN
from boards.views import get_board_for_user
from boards.views._helpers import lock_board_row_or_404
from accounts.permissions import TokenHasScope
from visiban.permissions import (
    MustNotHavePendingPasswordChange,
    MustNotHavePendingUsernameChange,
)

from accounts.admin_views import _ADMIN_PERMISSIONS
from visiban.cache_outage import CACHE_OUTAGE_ERRORS, log_cache_outage

from . import metrics, providers
from .models import LensConnection
from .serializers import (
    _VALID_COLUMN_DIMS,
    _VALID_SWIMLANE_DIMS,
    LensConnectionSerializer,
    LensDataSerializer,
    LensUsageSerializer,
)
from .types import LensConfig, LensFilters

logger = logging.getLogger(__name__)

# Defense-in-depth beyond the providers.py normalization boundary (#1085): a
# provider payload shape we didn't anticipate should degrade the board to the
# stale copy, same as a LensError/RequestException, rather than 500ing. Bounded
# by exception TYPE (not bare Exception) to the ones malformed provider data is
# known to raise (non-string subscripted/keyed/`.lower()`d) — not by cause, so
# an unrelated bug in provider_fn's call graph that happens to raise one of
# these four common types is also caught here rather than surfacing as a 500.
# We log with exc_info so that case is still triageable from the exception type
# and traceback (never payload contents — see the log call below).
_UNEXPECTED_PARSE_ERRORS = (TypeError, KeyError, AttributeError, ValueError)


# Filter-value bounds. The label cap is the fan-out control the #1067 security
# item asks for at the value level: every extra label multiplies the reachable
# cache-key space, and nobody legitimately AND-filters more than a handful.
MAX_LENS_LABELS = 5
MAX_FILTER_VALUE_LEN = 255


def _parse_filters(request) -> LensFilters:
    """Read server-side filter params from the query string and canonicalize them.

    **Fail-open is deliberate, not an oversight.** An unrecognized value is coerced
    to "no filter" rather than raising a 400 (mirroring the pivot-dim coercion just
    above ``LensBoardView.get``). Lens URLs are shareable snapshots that outlive the
    data they point at, so a link carrying a filter value that has since become
    meaningless must still render a board. Do not "fix" this into a serializer or a
    FilterSet — both fail closed, and that would turn every stale shared link into a
    hard error on already-shipped behavior.

    Canonicalization happens HERE and nowhere else, so that the cache key and the
    outbound provider request can never disagree about what was asked for.

    Text search is client-side and is deliberately never read here.
    """
    state = request.query_params.get("state")
    if state not in ("open", "closed"):
        state = None

    milestone = request.query_params.get("milestone") or None
    if milestone:
        # Bound the value (cache-key hygiene + defense); accept any non-empty title
        # so a shared link to an off-budget milestone still scopes the fetch.
        milestone = milestone.strip()[:MAX_FILTER_VALUE_LEN] or None

    # Labels: comma-separated AND set. Deduped BEFORE the cap (so "a,a,a,a,a,b" is
    # two labels, not six truncated to five) and sorted, because ?labels=b,a and
    # ?labels=a,b are the same question — an unsorted key would mint two cache
    # entries, and therefore two cold provider fetches, for one filter. Case is
    # preserved: GitLab label matching is case-sensitive and GitHub preserves case,
    # so lowercasing would either desynchronize the key from the value we send
    # upstream or silently return an empty board for any capitalized label.
    raw_labels = request.query_params.get("labels") or ""
    labels = tuple(
        sorted(
            {
                part
                for part in (
                    chunk.strip()[:MAX_FILTER_VALUE_LEN] for chunk in raw_labels.split(",")
                )
                if part
            }
        )[:MAX_LENS_LABELS]
    )

    # Single value by design — neither provider can express "assigned to any of N"
    # in one call (GitLab assignee_username, GitHub assignee).
    assignee = (
        request.query_params.get("assignee") or ""
    ).strip()[:MAX_FILTER_VALUE_LEN] or None

    # Closed-issue limit (#1581): an int from the fixed choice set caps the closed
    # pass; "all" and anything else — ABSENT INCLUDED — is the single state=all
    # pass. The API default is the pre-#1581 read on purpose: 1.x is a public API
    # contract, and a plain GET must keep returning every closed issue inside the
    # page cap with the old truncated/total_count meaning. The SPA opts in to its
    # 50-issue default by sending closed_limit=50 explicitly. Canonicalized to
    # None whenever a state filter is set, because the provider ignores it then
    # and a distinct value would only mint a second cache key for the same board.
    raw_closed = request.query_params.get("closed_limit")
    closed_limit: int | None = None
    if raw_closed in {str(c) for c in providers.CLOSED_LIMIT_CHOICES}:
        closed_limit = int(raw_closed)
    if state is not None:
        closed_limit = None

    return LensFilters(
        state=state, milestone=milestone, labels=labels, assignee=assignee,
        closed_limit=closed_limit,
    )

# Per-repo lens-board cache. The board is shared, so the cache is keyed by
# (provider, repo, pivot) — NOT by user — so N members viewing one board collapse
# to a single upstream fetch per soft-TTL window. Stale-while-revalidate keeps the
# outbound provider-call rate bounded and predictable (the API-politeness contract).
LENS_CACHE_SOFT_TTL = 60     # serve cached data without revalidating for this long
LENS_CACHE_HARD_TTL = 600    # keep a stale-servable copy this long (SWR + error fallback)
# Filtered boards get a SHORTER hard TTL than the unfiltered one. The unfiltered
# board is the hot, genuinely shared entry (on GitLab one copy serves every viewer),
# so it keeps the full window. Filtered entries are the long tail: each distinct
# filter combination is its own key, they are far less likely to be re-read, and
# they are the entire resident footprint of the cache-key fan-out #1067 bounds.
# Cutting their lifetime cuts that footprint by ~3x for no loss on the path that
# matters — the fetch RATE is bounded separately by _spent_fetch_budget.
LENS_CACHE_FILTERED_HARD_TTL = 180
LENS_FORCE_REFRESH_COOLDOWN = 30  # per (provider, repo, user) floor between ?refresh=1 re-fetches
LENS_FETCH_BUDGET = 12            # upstream fetches allowed per window, per (provider, repo, user)
LENS_FETCH_BUDGET_WINDOW = 300    # seconds
# A second, coarser ceiling per USER across every repo. The per-repo budget above
# is scoped on repo_slug, and repo_slug is user-mintable: any authenticated user
# can create a board, become its admin, and PUT a new repo_slug, minting a fresh
# per-repo budget each time (1 PUT + 12 GETs). Without this the only remaining
# bound is the global 5000/hour UserRateThrottle — ~400x looser than the per-repo
# budget implies. That matters most for GitLab, whose reads never use the viewer's
# account: they are anonymous (charged to the instance's own IP) or, with the
# operator's GIT_LENS_GITLAB_TOKEN (#1645), authenticated as one shared bot account
# and still gated to public data. Either way one Visiban account could exhaust the
# single shared GitLab rate limit and break the lens for everyone on the
# instance. Generous enough that viewing several lens boards in one sitting never
# reaches it (#1067 security-review).
LENS_USER_FETCH_BUDGET = LENS_FETCH_BUDGET * 4

# The lock must outlive the worst-case synchronous fetch, or it could expire
# mid-fetch and let a second fetcher dogpile the provider. Tie the constants
# together so a future bump to the provider page cap / timeout can't silently
# break the guarantee — fail loudly at import instead.
#
# The worst case is a GitHub PIPELINE fetch with a milestone filter:
#   * MAX_PAGES issue pages, plus
#   * two aux paginations (branches + open MRs, MAX_AUX_PAGES each) inside
#     _enrich_{github,gitlab}_pipeline, which runs whenever column_dim ==
#     "pipeline" (providers.py), plus
#   * ONE extra call. For GitHub it is the milestone-roster page
#     (_github_milestone_map), needed since #1067 moved GitHub milestone filtering
#     server-side and capped at a single page precisely so this formula stays a
#     small, checkable constant. For GitLab in instance-token mode (#1645) it is
#     the project-visibility check (_require_public_gitlab_project), at most one
#     call per fetch. A fetch is one provider or the other, so one slot covers both.
# An earlier version of this formula counted only the issue pages, so the assertion
# passed (45 >= 30) while the guarantee this comment claims was false for every
# pipeline fetch. Keep every outbound leg represented here: the assert is the only
# thing standing between a page-cap bump and a lock that expires mid-fetch.
#
# The call count is named separately because the admin usage endpoint (#1061)
# reports it as the per-fetch bound; one constant means the reported bound and the
# lock guarantee can never disagree.
#
# Since #1581 an unfiltered-state fetch reads open issues with the full MAX_PAGES
# budget and then ONE capped page of recently updated closed issues
# (CLOSED_PAGES), so that leg is one more call in the formula.
#
# Since #1580 MAX_PAGES is operator-set (GIT_LENS_MAX_PAGES, clamped), so
# the lock TTL is DERIVED from the worst case rather than fixed: at the default page
# cap it is the historical 90 seconds, and raising the cap lengthens the lock with it
# instead of letting it expire mid-fetch.
_WORST_CASE_CALLS_PER_FETCH = (
    providers.MAX_PAGES + providers.CLOSED_PAGES + 2 * providers.MAX_AUX_PAGES + 1
)
_WORST_CASE_FETCH_SECONDS = _WORST_CASE_CALLS_PER_FETCH * providers.REQUEST_TIMEOUT


def _lock_ttl_for(calls_per_fetch: int) -> int:
    """Single-flight lock TTL for a fetch of *calls_per_fetch* outbound calls: never
    below the historical 90 s, and never below that fetch's worst-case duration."""
    return max(90, calls_per_fetch * providers.REQUEST_TIMEOUT)


LENS_FETCH_LOCK_TTL = _lock_ttl_for(_WORST_CASE_CALLS_PER_FETCH)  # single-flight lock
assert LENS_FETCH_LOCK_TTL >= _WORST_CASE_FETCH_SECONDS, (
    "LENS_FETCH_LOCK_TTL must exceed the worst-case provider fetch duration "
    "((MAX_PAGES + CLOSED_PAGES + 2 * MAX_AUX_PAGES + 1) * REQUEST_TIMEOUT)"
)

# Explicit permission chain, mirroring every other board-scoped view in the
# codebase so an accidental change to DEFAULT_PERMISSION_CLASSES cannot silently
# drop the auth gate from these endpoints without a visible diff here.
_BOARD_PERMISSIONS = [
    IsAuthenticated,
    MustNotHavePendingPasswordChange,
    MustNotHavePendingUsernameChange,
    TokenHasScope,
]


def _claim_force_refresh(conn, user) -> bool:
    """Consume this user's force-refresh slot for *conn*'s repo; False if spent.

    ``cache.add`` only succeeds when the key is absent, so the claim is atomic
    against concurrent clicks. Callers degrade to a normal soft-TTL read rather
    than erroring: a second click inside the cooldown still returns a board, and
    the provenance banner's "Synced X ago" keeps telling the truth about how
    fresh that copy actually is.

    Keyed on (provider, repo, user) rather than (board, user) because the thing
    being protected is the PROVIDER's rate limit, and that is shared by every
    board pointing at the same repo. A per-board key would let one user multiply
    their budget by simply being a member of several boards on one repo.
    """
    return cache.add(
        f"git_lens:force:{conn.provider}:{conn.repo_slug}:{user.id}",
        1,
        LENS_FORCE_REFRESH_COOLDOWN,
    )


def _claim_window_slot(key: str, limit: int) -> bool:
    """Consume one slot of a fixed-window counter at *key*; False once *limit* is hit.

    A fixed window rather than a sliding one: it keeps the claim to a single atomic
    cache op (``add`` is SETNX, ``incr`` is INCR and does not reset the TTL), and
    precision is not the point — these budgets exist to stop a scripted loop, not
    to ration normal use.
    """
    if cache.add(key, 1, LENS_FETCH_BUDGET_WINDOW):
        return True
    try:
        return cache.incr(key) <= limit
    except ValueError:
        # The window expired between add() and incr(); start a fresh one.
        return cache.add(key, 1, LENS_FETCH_BUDGET_WINDOW)


def gitlab_instance_fetch_budget() -> int | None:
    """The instance-wide GitLab fetch ceiling in effect, or None when there is none (#3147).

    Only in token mode: the ceiling protects the operator's token, whose rate
    bucket every user on the instance shares (and, on gitlab.com Free, possibly
    the operator's own top-level group). Anonymous reads are already capped by
    GitLab at 60 an hour per server IP, far below any useful ceiling here.
    Read at call time so a test or a settings override takes effect without a
    reload; a value of 0 or below means off.
    """
    if providers.gitlab_auth_mode() != "token":
        return None
    try:
        budget = int(getattr(settings, "GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET", 0) or 0)
    except (TypeError, ValueError):
        return None
    return budget if budget > 0 else None


def _claim_instance_slot(conn) -> bool:
    """Consume one slot of the instance-wide GitLab token-mode ceiling; True when none applies (#3147)."""
    if conn.provider != LensConnection.Provider.GITLAB:
        return True
    budget = gitlab_instance_fetch_budget()
    if budget is None:
        return True
    return _claim_window_slot("git_lens:budget:instance:gitlab", budget)


def _spent_fetch_budget(conn, user) -> str | None:
    """Consume one upstream-fetch slot for this viewer, or name the budget that is spent.

    None means the fetch is allowed. ``"viewer"`` means one of the two per-user
    ceilings below is spent, ``"instance"`` the instance-wide one; the caller only
    uses the difference to word the 429.

    Bounds how many provider fetches one viewer can cause regardless of WHICH path
    triggered them. ``?refresh=1`` has its own cooldown, but a cold cache key also
    fetches, and ``milestone``/``labels``/``assignee`` are all free text (see
    ``_parse_filters``) so the key space — and therefore the supply of cold keys —
    is unbounded. Without this, a viewer can loop novel filter values and drive a
    full upstream fetch on every request, bypassing both the soft-TTL and the
    refresh cooldown.

    This is also what bounds the cache-key FAN-OUT, which is why #1067 adds no
    dedicated fan-out limiter. Minting a distinct cache key *requires* a cold fetch,
    and ``_serve_board`` spends this budget BEFORE it touches the provider or takes
    the lock — so keys created can never exceed fetches allowed. The bound is
    dimension-agnostic by construction: it is keyed on the viewer and the repo, never
    on the filter value, so adding label and assignee filters enlarges the
    *reachable* key space combinatorially without changing the *rate* at which keys
    can be minted — and rate is the only term in the resident-footprint bound.
    ``test_novel_filter_values_cannot_loop_the_provider`` is the executable form of
    that claim; keep it passing for every filter dimension added here.

    THREE ceilings. Two always apply, both required:

    * per (provider, repo, user) — the provider rate limit is shared by every board
      pointing at the same repo, so a per-board key would let one user multiply
      their budget by joining several boards on one repo.
    * per user, across all repos — because the first key contains ``repo_slug``,
      and ``repo_slug`` is user-mintable. Any authenticated user can create a board
      and PUT a new slug, minting a fresh per-repo budget for the cost of one
      request. The per-repo ceiling alone therefore bounds a scope whose *count* the
      caller chooses, which is no bound at all; this one closes that (#1067
      security-review). Evaluated second and short-circuited, so a caller already
      over the per-repo limit is not also charged here.

    And a THIRD, only for GitLab in token mode when the operator sets
    ``GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET`` (#3147): one counter for the whole
    instance. The per-user ceiling still lets every account spend ~5,000 calls an
    hour, the whole bucket of a Free service account, so without it any user who
    can create a board can throttle the operator's token. Evaluated last, so a
    caller over a personal limit never spends the shared one. A denied fetch
    degrades like the others: a cached board is served stale, a cold key is 429,
    so other users keep seeing every board already cached.
    """
    if not (
        _claim_window_slot(
            f"git_lens:budget:{conn.provider}:{conn.repo_slug}:{user.id}",
            LENS_FETCH_BUDGET,
        )
        and _claim_window_slot(f"git_lens:budget:user:{user.id}", LENS_USER_FETCH_BUDGET)
    ):
        return "viewer"
    return None if _claim_instance_slot(conn) else "instance"


def _require_board_admin(role):
    if role not in (BoardMembership.Role.ADMIN, SITE_ADMIN):
        raise PermissionDenied("Only board admins can configure the issue lens.")


def _user_provider_token(user, provider):
    """Return a non-expired OAuth token for *provider*, or None.

    Never log or serialize the returned value — it is sent only as an outbound
    Authorization header to the provider API.
    """
    tok = (
        SocialToken.objects.filter(account__user=user, account__provider=provider)
        .order_by("-expires_at")
        .first()
    )
    if not tok:
        return None
    if tok.expires_at and tok.expires_at < timezone.now():
        return None
    return tok.token


def _board_cache_key(provider, repo, column_dim, swimlane_dim, user_scope=None, filters=None):
    # The rendered GitLab board is identical for every viewer and safe to SHARE by
    # repo (one fetch serves the whole board): with or without the instance token
    # (#1645) the public-only gate admits only data anyone could read anonymously,
    # and confidential issues are excluded. GitHub
    # reads use the viewer's OWN token, which may see repos other members can't, so
    # those are scoped per user (``user_scope``) to preserve that boundary — the
    # "public repos only" contract is not enforced upstream, so we must not let one
    # member's token-authorized view leak to another through a shared cache.
    # Server-side filters change WHAT is fetched, so they MUST be in the key or a
    # filtered view would be served unfiltered (or vice versa). Text search is
    # client-side, so it is deliberately absent (it would explode the key space
    # without changing the fetched set).
    #
    # The preimage is JSON, not a delimiter-joined f-string (which is what this was
    # before #1067). Filter values are free text that legitimately contains the old
    # separators — a milestone titled "1.2|m=x", an assignee containing a comma — so
    # a hand-joined preimage lets two DIFFERENT filter sets collapse onto one digest,
    # and one user is then served a board answering somebody else's filter. JSON
    # quoting makes the preimage unambiguous for any value (quotes and backslashes
    # escaped, non-ASCII normalized by ensure_ascii, `null` distinct from any string,
    # the label slot type-tagged as an array), and documents the key grammar in one
    # place. ``labels`` arrives already sorted from _parse_filters, so ?labels=b,a
    # and ?labels=a,b share a key rather than doubling the fan-out.
    f = filters if filters is not None else LensFilters()
    # Which GitLab the board came from and whether it was read with the instance
    # token (a boolean only, never the token): without them an operator who changes
    # GIT_LENS_GITLAB_URL or the token would keep serving the old host's board
    # until the hard TTL (#1645). GitHub has no such setting.
    source = None
    if provider == "gitlab":
        try:
            base = providers.gitlab_base()
        except ValueError:
            base = ""
        source = [base, providers.gitlab_auth_mode() == "token"]
    preimage = json.dumps(
        [
            provider,
            source,
            repo,
            column_dim,
            swimlane_dim,
            f.state,
            f.milestone,
            list(f.labels),
            f.assignee,
            f.closed_limit,
        ],
        separators=(",", ":"),
    )
    # FULL digest, not truncated. For GitLab ``user_scope`` is None, so this key is
    # shared across every user on the instance — and a caller controls both sides of
    # the comparison (anyone can create a board, point it at any repo, and vary the
    # filter values freely). A truncated digest turns that into a multi-target second
    # preimage search whose cost falls off linearly with the number of victim keys
    # known; a poisoned entry would serve attacker-chosen issue titles and URLs into
    # another team's board. Key length is free here, so do not re-truncate this
    # (#1067 security-review).
    digest = hashlib.sha256(preimage.encode()).hexdigest()
    scope = f":u{user_scope}" if user_scope is not None else ""
    # v6: the GitLab base URL and token mode joined the preimage (#1645); v5 added
    # closed_limit (#1581). Older entries simply age out.
    return f"git_lens:board:v6{scope}:{digest}"


def _lock_key(cache_key: str) -> str:
    return f"{cache_key}:lock"


def _payload_etag(payload: dict) -> str:
    # Content hash for client-side conditional GETs. Excludes ``fetched_at`` so an
    # unchanged repo yields a stable ETag across revalidations and the browser gets
    # a 304. (The Visiban<->provider leg is bounded separately by the shared cache.)
    content = {k: v for k, v in payload.items() if k != "fetched_at"}
    raw = json.dumps(content, sort_keys=True, default=str).encode()
    return '"' + hashlib.sha256(raw).hexdigest()[:32] + '"'


def _board_response(payload: dict, request) -> Response:
    etag = _payload_etag(payload)
    if request.headers.get("If-None-Match") == etag:
        resp = Response(status=304)
    else:
        resp = Response(payload)
    resp["ETag"] = etag
    return resp


def _lens_cache_unavailable_response() -> Response:
    """503 for a lens board read while Valkey/Redis is unreachable (#1465).

    The cache is not just an accelerator here: it holds the per-viewer fetch
    budgets, the force-refresh cooldown and the single-flight lock that keep the
    lens's outbound provider traffic provably bounded (see ``lens_bounds()``).
    With the cache down none of them can be consulted, so the conservative
    answer is to make NO upstream fetch rather than fetch unbounded, and with no
    cached copy readable there is nothing to serve. The rest of the board (cards,
    REST) is unaffected; the lens comes back when the cache does.
    """
    return Response(
        {
            "detail": "The lens is temporarily unavailable. Try again shortly.",
            "code": "lens_unavailable",
        },
        status=503,
    )


def _provider_error_response(exc) -> Response:
    if isinstance(exc, providers.LensRateLimited):
        return Response(
            {
                "detail": "The provider is rate-limiting requests. Try again shortly.",
                "code": "rate_limited",
                "retry_after": exc.retry_after,
            },
            status=429,
        )
    if isinstance(exc, providers.LensNotFound):
        return Response(
            {"detail": str(exc) or "Repository not found.", "code": "repo_not_found"},
            status=404,
        )
    if isinstance(exc, providers.LensAuthError):
        return Response(
            {"detail": str(exc) or "Authentication required.", "code": "auth_required"},
            status=409,
        )
    # Network/timeout/unexpected upstream failure → clean 502, never 500.
    return Response(
        {"detail": "Could not fetch issues from the provider.", "code": "lens_error"},
        status=502,
    )


def _q(name, description):
    """Optional string query param. Deliberately NOT declared with an ``enum``:
    the runtime is fail-open (unrecognized values are ignored, see
    ``_parse_filters``), so an enum would make schemathesis's negative-data
    checks expect a 4xx the endpoint intentionally never returns. Accepted
    values are spelled out in the description instead."""
    return OpenApiParameter(
        name=name, type=str, location=OpenApiParameter.QUERY, required=False,
        description=description,
    )


# Every query param LensBoardView.get / _parse_filters actually reads (#1131).
# All optional; documenting them must never make one required or change runtime
# behavior. There is intentionally no text-search param: text filtering is
# client-side and the server never reads it.
LENS_BOARD_QUERY_PARAMETERS = [
    _q("column_dim", "Override the column pivot for this request only: `status`, `state` or `pipeline`. An unrecognized value falls back to the saved connection's dimension."),
    _q("swimlane_dim", "Override the swimlane pivot for this request only: `milestone`, `assignee` or `label`. An unrecognized value falls back to the saved connection's dimension."),
    _q("state", "Filter by issue state: `open` or `closed`. Any other value is ignored (no state filter)."),
    _q("milestone", "Filter to one milestone by title, or `__none__` for issues with no milestone. Trimmed, max 255 characters."),
    _q("labels", "Comma-separated label names, AND-ed (an issue must carry every one). Trimmed, deduplicated and sorted; at most 5 (extras dropped); case-sensitive; each max 255 characters."),
    _q("assignee", "Filter to issues assigned to a single username (single-valued by design). Trimmed, max 255 characters."),
    _q("closed_limit", "With no `state` filter, how many closed issues to include: `0`, `20`, `50` or `100` of the most recently updated, read separately so they never use the open-issue budget. `all` is the single all-states read, where open and closed issues share the page cap. Default `all` (the pre-#1581 behavior); any other value is treated as `all`. The web app sends `50` by default. Ignored when `state` is set."),
    _q("refresh", "`1` or `true` forces a re-fetch past the soft cache TTL. Rate-limited per user and repository; inside the cooldown the cached copy is served instead."),
]


def _lens_error_schema(name, code):
    """Schema only (#1793): a lens board ``{detail, code}`` error body.

    ``code`` is a plain string so no new enum component is published.
    """
    return OpenApiResponse(
        response=inline_serializer(
            name=name, fields={"detail": serializers.CharField(), "code": serializers.CharField()},
        ),
        description=f"`code` is `{code}`.",
    )


class LensConnectionView(APIView):
    """Read/configure/detach the lens connection for a board.

    Read: any board member. Write/delete: board admin, owner, or site admin.
    """

    permission_classes = _BOARD_PERMISSIONS

    @extend_schema(
        responses={
            200: LensConnectionSerializer,
            404: OpenApiResponse(
                description="No lens configured for this board.",
                response=inline_serializer(name="LensConnectionNotFound", fields={"detail": serializers.CharField()}),
            ),
        },
    )
    def get(self, request, board_id):
        board, _role = get_board_for_user(board_id, request.user, slim=True)
        # select_related avoids a second query to render the nested created_by user.
        conn = (
            LensConnection.objects.select_related("created_by")
            .filter(board=board)
            .first()
        )
        if conn is None:
            return Response({"detail": "No lens configured for this board."}, status=404)
        return Response(LensConnectionSerializer(conn).data)

    # request= declares the body the view reads via LensConnectionSerializer
    # (#1789): provider and repo_slug required, column_dim/swimlane_dim optional.
    # Schema only; the view's validation is unchanged.
    @extend_schema(request=LensConnectionSerializer, responses=LensConnectionSerializer)
    def put(self, request, board_id):
        board, role = get_board_for_user(board_id, request.user, slim=True)
        _require_board_admin(role)
        serializer = LensConnectionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        # Optional pivot fields are only written when the client sent them (#1089).
        # Defaulting an omitted key here would silently rewrite a stored pivot on an
        # existing connection; leaving it out of ``defaults`` keeps the stored value
        # on update and lets the model default apply on create. Neither field is
        # nullable, so there is no "explicit null clears it" case to preserve.
        # update_or_create reads the row under select_for_update inside this
        # transaction, so concurrent PUTs serialize rather than interleave.
        defaults = {
            "provider": data["provider"],
            "repo_slug": data["repo_slug"],
            "created_by": request.user,
        }
        for optional in ("column_dim", "swimlane_dim"):
            if optional in data:
                defaults[optional] = data[optional]
        with transaction.atomic():
            # Serialize on the board row like every other board-scoped write
            # (#1602, #1971): a board delete holds this row from the start of its
            # cascade, so a PUT queued behind it gets a 404 here instead of
            # inserting a row whose deferred board FK then fails at COMMIT (500).
            lock_board_row_or_404(board, no_key=True)
            conn, _created = LensConnection.objects.update_or_create(
                board=board,
                defaults=defaults,
            )
            # Re-fetch with the FK pre-loaded so serializing created_by is one query.
            conn = LensConnection.objects.select_related("created_by").get(pk=conn.pk)
            payload = LensConnectionSerializer(conn).data
            # Notify other connected board members so the Lens tab appears for them.
            board_id_int = board.id
            record_board_event(
                board_id_int, EVT_LENS_CONNECTION_CONFIGURED, payload,
                actor_id=request.user.id,
            )
        return Response(payload)

    def delete(self, request, board_id):
        board, role = get_board_for_user(board_id, request.user, slim=True)
        _require_board_admin(role)
        with transaction.atomic():
            lock_board_row_or_404(board, no_key=True)  # see put(): 404 on a deleted board
            deleted, _ = LensConnection.objects.filter(board=board).delete()
            # Only announce a removal that happened: DELETE stays idempotent
            # (204 either way, unchanged for clients), but a no-op must not tell
            # other members' Lens tabs to disappear or add a feed row (#1971).
            if deleted:
                board_id_int = board.id
                # ``board_uid`` matches the other terminal events (``board.deleted``,
                # ``share_link.updated``), which name the board by uid. ``board_id``
                # is deprecated but stays: the payload is frozen 1.x contract, so a
                # field can be added but not removed before 2.0 (#1858, #1055).
                record_board_event(
                    board_id_int,
                    EVT_LENS_CONNECTION_REMOVED,
                    {"board_uid": board.uid, "board_id": board_id_int},
                    actor_id=request.user.id,
                )
        return Response(status=204)


class LensBoardView(APIView):
    """Return the rendered, read-only lens board for a configured connection.

    Any board member may read it. The rendered board is cached and served
    stale-while-revalidate behind a single-flight lock so concurrent viewers never
    dogpile the provider API. GitLab (public projects only) is cached per
    (provider, repo, pivot, configured host and token mode) and shared across all members; GitHub (the viewer's own
    token) is additionally scoped per user so a token-authorized view never leaks
    to a member whose token lacks that access.

    ``?refresh=1`` forces a re-fetch past the soft-TTL. It is deliberately open to
    every board role including viewer — see the rationale at the ``force`` gate in
    ``get()`` — and is bounded instead by a per-(board, user) cooldown, so the
    privilege split here is read=any-member, force-refresh=any-member-but-rate-capped,
    configure=admin. Do not convert the cooldown into a role gate without revisiting
    the viewer persona in #1062.
    """

    permission_classes = _BOARD_PERMISSIONS

    # 200 declared (#1647): the body is hand-built from dataclasses, so without
    # it the published 200 was ``{}`` and response conformance could not see it.
    @extend_schema(
        parameters=LENS_BOARD_QUERY_PARAMETERS,
        responses={
            200: LensDataSerializer,
            304: OpenApiResponse(description="`If-None-Match` matched the current ETag. No body."),
            409: _lens_error_schema("LensBoardAuthRequired", "auth_required"),
            502: _lens_error_schema("LensBoardProviderError", "lens_error"),
            503: _lens_error_schema("LensBoardUnavailable", "lens_unavailable"),
        },
    )
    def get(self, request, board_id):
        board, _role = get_board_for_user(board_id, request.user, slim=True)
        conn = LensConnection.objects.filter(board=board).first()
        if conn is None:
            return Response({"detail": "No lens configured for this board."}, status=404)

        # Optional per-request pivot overrides (ad-hoc re-pivot without saving).
        # Coerce unknown values back to the saved dim — this both validates the
        # query params and bounds the shared cache key space (no pollution).
        column_dim = request.query_params.get("column_dim") or conn.column_dim
        swimlane_dim = request.query_params.get("swimlane_dim") or conn.swimlane_dim
        if column_dim not in _VALID_COLUMN_DIMS:
            column_dim = conn.column_dim
        if swimlane_dim not in _VALID_SWIMLANE_DIMS:
            swimlane_dim = conn.swimlane_dim
        config = LensConfig(column_dim=column_dim, swimlane_dim=swimlane_dim)
        filters = _parse_filters(request)

        provider_fn = providers.get_provider(conn.provider)
        if provider_fn is None:
            return Response(
                {"detail": "Unknown provider.", "code": "unknown_provider"}, status=400
            )

        # GitHub needs the viewer's OWN OAuth token; GitLab uses no viewer
        # credential (the instance token, if any, is public-only gated). This gate stays BEFORE the cache so a viewer without a GitHub
        # token cannot free-ride on a copy another member's token populated.
        token = None
        if conn.provider == "github":
            token = _user_provider_token(request.user, "github")
            if not token:
                return Response(
                    {
                        "detail": "Connect your GitHub account to use this lens.",
                        "code": "auth_required",
                    },
                    status=409,
                )

        # ?refresh=1 (the Refresh button) forces a re-fetch past the soft-TTL so the
        # user gets the latest upstream issues + an updated "synced" time, instead
        # of being served the still-fresh cached copy.
        #
        # Forcing stays open to EVERY board role, viewer included: the lens is a
        # read-only surface whose primary audience is viewers (#1062), so a Refresh
        # button that 403s for them would break the persona the feature exists for.
        # What has to be bounded is the outbound provider-call RATE, not who may
        # click — the soft-TTL is the API-politeness contract and ?refresh=1 is a
        # deliberate hole in it. The single-flight lock below only collapses
        # CONCURRENT fetches, so without a cooldown one member can drive continuous
        # sequential re-fetches and burn the shared provider quota for every board
        # on that provider (#1073 rbac-check finding).
        force = request.query_params.get("refresh") in ("1", "true")
        try:
            if force and not _claim_force_refresh(conn, request.user):
                force = False

            return self._serve_board(
                request, conn, provider_fn, config, column_dim, swimlane_dim, token, filters, force
            )
        except CACHE_OUTAGE_ERRORS as exc:
            # Fail CLOSED on the upstream fetch: see _lens_cache_unavailable_response.
            log_cache_outage("the git lens board", exc)
            return _lens_cache_unavailable_response()

    def _serve_board(self, request, conn, provider_fn, config, column_dim, swimlane_dim, token, filters, force=False):
        """Stale-while-revalidate read with a single-flight lock.

        At most one request revalidates a given (repo, pivot) at a time; every
        other concurrent viewer is served the last good copy immediately. On a
        provider error we degrade to the stale copy rather than failing the board,
        so a transient rate-limit or network blip is invisible to viewers and we
        never retry-storm the provider. ``force`` (the Refresh button) skips the
        fresh-cache return so a warm copy is revalidated instead of re-served.
        """
        # Scope the cache to the viewer only when we fetch with their credential
        # (GitHub). GitLab reads share one copy across the board: the instance token
        # is used only after the public-only gate, so the data is what anyone could
        # read anonymously (#1645).
        user_scope = request.user.id if token is not None else None
        key = _board_cache_key(
            conn.provider, conn.repo_slug, column_dim, swimlane_dim, user_scope, filters
        )
        entry = cache.get(key)
        # Every return below records exactly one board outcome (#1061), so the admin
        # usage view can show how much of the read load the cache absorbed.
        provider = conn.provider
        if not force and entry is not None and time.time() < entry["soft_expires"]:
            metrics.record_board(provider, "cache_fresh")
            return _board_response(entry["payload"], request)  # fresh

        # Past this point every path hits the provider, so spend the budget first —
        # before taking the lock, so an exhausted caller never holds it (#1071
        # security-review finding).
        spent = _spent_fetch_budget(conn, request.user)
        if spent is not None:
            if entry is not None:
                metrics.record_board(provider, "budget_exhausted_stale")
                return _board_response(entry["payload"], request)  # stale beats 429
            metrics.record_board(provider, "budget_exhausted_429")
            detail = (
                "The instance-wide GitLab request limit is used up. Try again shortly."
                if spent == "instance"
                else "Too many lens refreshes for this repository. Try again shortly."
            )
            return Response(
                {
                    "detail": detail,
                    "code": "fetch_budget_exhausted",
                },
                status=429,
            )

        # Stale or cold: try to become the sole fetcher for this (repo, pivot).
        holding_lock = cache.add(_lock_key(key), "1", LENS_FETCH_LOCK_TTL)
        if entry is not None and not holding_lock:
            # Another request is already revalidating — serve the stale copy now.
            metrics.record_board(provider, "cache_stale_locked")
            return _board_response(entry["payload"], request)

        try:
            data = provider_fn(token, conn.repo_slug, config, filters)
        except (
            providers.LensError,
            requests.RequestException,
            *_UNEXPECTED_PARSE_ERRORS,
        ) as exc:
            if isinstance(exc, _UNEXPECTED_PARSE_ERRORS):
                # The provider sent us a shape normalization didn't expect (#1085).
                # Never log payload contents/PII/tokens — exception type and the
                # connection identity are enough to go find it.
                logger.warning(
                    "git_lens: unexpected error parsing provider response "
                    "(conn_id=%s, provider=%s, exc_type=%s)",
                    conn.pk, conn.provider, type(exc).__name__,
                    exc_info=True,
                )
            if entry is not None:
                # Degrade to the last good copy instead of failing the board.
                metrics.record_board(provider, "error_stale")
                return _board_response(entry["payload"], request)
            metrics.record_board(provider, "error")
            return _provider_error_response(exc)
        finally:
            if holding_lock:
                try:
                    cache.delete(_lock_key(key))
                except CACHE_OUTAGE_ERRORS as exc:
                    # The lock expires on its own TTL; never let its release
                    # replace the response of a fetch that already happened.
                    log_cache_outage("the git lens fetch lock release", exc)

        payload = data.to_dict()
        try:
            cache.set(
                key,
                {"payload": payload, "soft_expires": time.time() + LENS_CACHE_SOFT_TTL},
                LENS_CACHE_FILTERED_HARD_TTL if filters.active else LENS_CACHE_HARD_TTL,
            )
        except CACHE_OUTAGE_ERRORS as exc:
            # The fetch was budgeted and is done: serve it uncached (#1465).
            log_cache_outage("the git lens board cache write", exc)
        metrics.record_board(provider, "fetched")
        return _board_response(payload, request)


def lens_bounds() -> dict:
    """The static limits that make the lens's outbound rate provably bounded.

    Echoed by the admin usage endpoint next to the observed counters, so an admin
    can compare "what happened" with "the most that can happen" without reading
    source. Derived from the live constants, never restated.
    """
    return {
        "fetch_budget_per_user_repo": LENS_FETCH_BUDGET,
        "fetch_budget_per_user": LENS_USER_FETCH_BUDGET,
        "fetch_budget_window_seconds": LENS_FETCH_BUDGET_WINDOW,
        "force_refresh_cooldown_seconds": LENS_FORCE_REFRESH_COOLDOWN,
        "cache_soft_ttl_seconds": LENS_CACHE_SOFT_TTL,
        "cache_hard_ttl_seconds": LENS_CACHE_HARD_TTL,
        "cache_filtered_hard_ttl_seconds": LENS_CACHE_FILTERED_HARD_TTL,
        "max_issue_pages": providers.MAX_PAGES,
        "max_aux_pages": providers.MAX_AUX_PAGES,
        "per_page": providers.PER_PAGE,
        "request_timeout_seconds": providers.REQUEST_TIMEOUT,
        "max_outbound_calls_per_fetch": _WORST_CASE_CALLS_PER_FETCH,
        # One user can cause at most this many outbound calls per budget window,
        # across every repository and every path (cold keys, refresh, filters).
        "max_outbound_calls_per_user_per_window": (
            LENS_USER_FETCH_BUDGET * _WORST_CASE_CALLS_PER_FETCH
        ),
        # The instance-wide GitLab ceiling in token mode (#3147), or None when
        # there is none (unset, or anonymous mode).
        "gitlab_instance_fetch_budget": gitlab_instance_fetch_budget(),
    }


class LensUsageAdminView(APIView):
    """Site-admin view of the lens's outbound GitHub/GitLab API usage (#1061).

    Read-only operational telemetry, not an audit log: approximate hourly counters
    kept in the cache for 24 hours (see ``git_lens.metrics``), plus the static
    bounds from ``lens_bounds()``. Mounted only when ``GIT_LENS_ENABLED`` is on —
    with the feature off there is nothing to report and the route 404s.

    ``_ADMIN_PERMISSIONS`` is imported, not redeclared, so this route carries the
    exact chain every other ``/api/v1/admin/`` endpoint does (including the
    forced-flow gates #1110 found missing), and PAT callers need the ``admin``
    scope via ``TokenHasScope``.
    """

    permission_classes = _ADMIN_PERMISSIONS

    @extend_schema(
        responses={200: LensUsageSerializer},
        description=(
            "Outbound GitHub/GitLab API call counters and cache outcomes for the "
            "Issue Board Lens over the last 24 hours, plus the static limits that "
            "bound them. Site admins only."
        ),
    )
    def get(self, request):
        return Response({**metrics.snapshot(), "bounds": lens_bounds()})
