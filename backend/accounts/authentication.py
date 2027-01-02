import hashlib
import logging
import threading
import time
from datetime import timedelta

from django.conf import settings
from django.core.cache import cache
from django.db.models import Q
from django.utils import timezone
from rest_framework.authentication import BaseAuthentication
from rest_framework.exceptions import AuthenticationFailed, PermissionDenied
from rest_framework.permissions import SAFE_METHODS

from visiban.authorization import INACTIVE

from .models import (
    MCP_SCOPES,
    PAT_PREFIX,
    SCOPE_ADMIN,
    SCOPE_MCP_READ,
    SCOPE_READ,
    SCOPE_WRITE,
    PersonalAccessToken,
)

# How stale last_used_at may get before record_token_usage writes again (#1964).
# Short enough that "last used" stays meaningful for an audit or a stale-token
# review, long enough that a client polling every second causes ~1 write a
# minute instead of one per request on a single hot row.
LAST_USED_WRITE_INTERVAL = timedelta(seconds=60)

# Every site-administration endpoint lives under this prefix (accounts/urls.py).
ADMIN_API_PREFIX = "/api/v1/admin/"

# The PAT management endpoints themselves. A scoped token must never be able to
# mint or revoke tokens: without this rule a `read`-only token can POST itself a
# new token carrying `admin`, and the entire scope model collapses to "full
# authority" (#1110).
PAT_MANAGEMENT_PREFIX = "/api/v1/auth/tokens/"

# Methods we recognise. Anything else (an exotic or spoofed verb) resolves to no
# baseline at all, which denies scoped tokens rather than waving them through —
# the fail-closed-on-absent-input rule from #1075.
_UNSAFE_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})

LEGACY_SCOPE_LABEL = "legacy"

logger = logging.getLogger(__name__)

# Legacy (pre-1.2, scopes IS NULL) token sunset (#1571). 1.3 is the notice
# release: legacy tokens still work, each use is logged and REST responses carry
# a Deprecation header. PAT_REFUSE_LEGACY_TOKENS refuses them; its default is
# planned to flip to on in 1.4.0, with the opt-out kept until 2.0.
LEGACY_TOKEN_REFUSED_MESSAGE = (
    "This token was created before scoped tokens and is no longer accepted. "
    "Create a new token with scopes."
)
LEGACY_TOKEN_DOCS_URL = (
    "https://docs.visiban.com/features/personal-access-tokens/#tokens-created-before-12"
)
# One pat.legacy_token_used line per token per hour, so a polling client does
# not write a log line per request.
LEGACY_TOKEN_LOG_INTERVAL_SECONDS = 3600
_legacy_logged_at: dict = {}
_legacy_logged_lock = threading.Lock()


def legacy_tokens_refused() -> bool:
    """True when the operator has turned on ``PAT_REFUSE_LEGACY_TOKENS`` (#1571)."""
    return bool(getattr(settings, "PAT_REFUSE_LEGACY_TOKENS", False))


def note_legacy_token_use(pat) -> None:
    """Log ``pat.legacy_token_used`` for *pat*, at most once per token per hour.

    Only the token and user ids are logged, never the token value, its prefix,
    the token's name or the user's name or email. The hourly limit is held per
    process first (no cache round trip on the hot path) and then across
    processes with ``cache.add``; a cache outage must not fail the request, so
    it falls back to the per-process limit alone.
    """
    now = time.monotonic()
    with _legacy_logged_lock:
        last = _legacy_logged_at.get(pat.pk)
        if last is not None and now - last < LEGACY_TOKEN_LOG_INTERVAL_SECONDS:
            return
        _legacy_logged_at[pat.pk] = now
    try:
        first = cache.add(
            f"pat:legacy_used:{pat.pk}", 1, timeout=LEGACY_TOKEN_LOG_INTERVAL_SECONDS
        )
    except Exception:  # noqa: BLE001 - a cache outage must not fail authentication
        first = True
    if first:
        logger.warning("pat.legacy_token_used pat_id=%d user_id=%d", pat.pk, pat.user_id)


def baseline_scopes_for(path: str, method: str):
    """Return the scopes a *scoped* PAT must hold for this path and method.

    Returns a set of required scopes (ALL of which must be held), or ``None``
    to mean "deny" — an unrecognised HTTP method has no safe default.

    Requirements COMPOSE rather than replace: an unsafe request to an admin
    route needs ``{admin, write}``, because the vocabulary is non-hierarchical.
    ``admin`` is a grant over a *surface*; ``read``/``write`` are grants over a
    *verb*. Holding one has never implied the other and must not start to.

    Note this deliberately reasons only about the routed path
    (``request.path_info``) and ``request.method`` — no view, no serializer, no permission class. That is
    what lets the check live in the authenticator (see PATAuthentication), which
    is the only layer in this codebase a view cannot opt out of.
    """
    if method in SAFE_METHODS:
        required = {SCOPE_READ}
    elif method in _UNSAFE_METHODS:
        required = {SCOPE_WRITE}
    else:
        return None

    if path.startswith(ADMIN_API_PREFIX):
        required.add(SCOPE_ADMIN)

    return required


class InvalidPersonalAccessToken(Exception):
    """Raised by :func:`resolve_personal_access_token` when a PAT is unusable.

    Deliberately *not* a DRF ``AuthenticationFailed``: this helper is shared
    with the MCP ASGI transport (#511), which runs outside the DRF request
    cycle and must not depend on DRF exception handling to turn a failure into
    a response. Each caller translates this into its own protocol's 401.

    The ``detail`` is a generic, non-enumerable message by design — it never
    reveals whether a token was absent, revoked, expired, or belonged to a
    disabled account.
    """

    def __init__(self, detail):
        self.detail = detail
        super().__init__(detail)


def pat_is_expired(pat) -> bool:
    """True if *pat* has passed its expiry (no expiry means never).

    The one expiry predicate for a ``PersonalAccessToken``: used by
    :func:`resolve_personal_access_token` on every REST and MCP request and by
    the WebSocket credential re-check (``accounts.ws_auth``, #1483), so the
    paths cannot drift apart on the boundary instant.
    """
    return bool(pat.expires_at and pat.expires_at < timezone.now())


def resolve_personal_access_token(raw_token):
    """Resolve a raw ``vbn_`` token to its ``PersonalAccessToken``.

    Shared by :class:`PATAuthentication` (the ``Token`` scheme, used by the
    REST API) and the MCP transport's ASGI middleware (the ``Bearer`` scheme,
    used at ``/mcp``) so that both credential paths enforce exactly the same
    expiry, active-user, and revocation rules. Keeping this in one function is
    what stops the two schemes from drifting apart — a second, independent
    implementation is how one of them silently misses a revocation check.

    Lookup is by SHA-256 hash; the raw value is never stored and never logged.
    Returns the token instance (``.user`` is already selected). Raises
    :class:`InvalidPersonalAccessToken` on any failure.

    This function establishes IDENTITY only — it deliberately does not record
    usage. Usage is recorded by :func:`record_token_usage` *after* the caller's
    scope check passes (#1110), so that ``last_used_scope`` can never claim an
    authority the request was denied. Every caller must call it on success.
    """
    if not raw_token or not raw_token.startswith(PAT_PREFIX):
        raise InvalidPersonalAccessToken("Invalid or revoked token.")

    token_hash = hashlib.sha256(raw_token.encode()).hexdigest()
    try:
        pat = (
            PersonalAccessToken.objects
            .select_related("user")
            .get(token_hash=token_hash)
        )
    except PersonalAccessToken.DoesNotExist:
        raise InvalidPersonalAccessToken("Invalid or revoked token.")

    if pat_is_expired(pat):
        raise InvalidPersonalAccessToken("Token has expired.")

    # Shared inactive-account gate (#1517): the same predicate and message the
    # WebSocket and MCP entry points apply.
    if INACTIVE.blocks(pat.user):
        raise InvalidPersonalAccessToken(INACTIVE.message)

    # Legacy token sunset (#1571): here, not in PATAuthentication, so the REST
    # Token scheme and the MCP Bearer scheme log and refuse alike. After the
    # expiry and inactive checks, so those keep their own messages.
    if pat.scopes is None:
        note_legacy_token_use(pat)
        if legacy_tokens_refused():
            raise InvalidPersonalAccessToken(LEGACY_TOKEN_REFUSED_MESSAGE)

    return pat


def record_token_usage(pat, presented_scope: str) -> None:
    """Stamp last_used_at and the scope actually satisfied, in one UPDATE.

    A single write, not two: the PAT hot path must not gain more than one
    UPDATE. ``presented_scope`` is the requirement this request actually met —
    never a constant, so the audit trail distinguishes a read from a write from
    an admin call.

    The write is throttled (#1964): polling agent/MCP clients would otherwise
    turn one token row into a hot-row write on every read. The UPDATE happens
    only when ``last_used_at`` is unset or older than
    ``LAST_USED_WRITE_INTERVAL``, or when the scope differs from the one on
    record. ``last_used_at`` is therefore accurate to about 60 seconds.

    The staleness test is repeated inside the UPDATE's WHERE clause rather than
    done read-then-save alone: concurrent requests that all saw a stale row
    collapse into one write, and a racer cannot clobber a newer stamp.

    Raises :class:`InvalidPersonalAccessToken` if the row has disappeared since
    it was resolved. That is a real race, not a theoretical one: a concurrent
    ``DELETE /auth/tokens/{id}/`` or a password change (which revokes every
    token by deleting the rows) can land between the SELECT and this UPDATE. It is
    translated into the same generic failure every other revocation path uses
    instead of surfacing as a 500 on what is really a revoked credential.

    Because of the throttle, that revocation re-check now runs only when the
    stamp is stale or the scope changed; a fresh-stamp request relies on the
    resolver's SELECT alone (the same few-millisecond window every request has).
    A client alternating scopes (read then write) changes the scope each time
    and so still writes every time; that is the price of an accurate audit trail.
    """
    scope = (presented_scope or "")[:64]
    now = timezone.now()
    cutoff = now - LAST_USED_WRITE_INTERVAL

    # Fast path: the row was loaded moments ago by the resolver, so its values
    # are current enough to skip the write without touching the database.
    if (
        pat.last_used_at is not None
        and pat.last_used_at >= cutoff
        and pat.last_used_scope == scope
    ):
        return

    stale = (
        Q(last_used_at__isnull=True)
        | Q(last_used_at__lt=cutoff)
        | Q(last_used_scope__isnull=True)
        | ~Q(last_used_scope=scope)
    )
    qs = PersonalAccessToken.objects.filter(pk=pat.pk)
    updated = qs.filter(stale).update(last_used_at=now, last_used_scope=scope)
    if updated:
        pat.last_used_at = now
        pat.last_used_scope = scope
        return
    # Zero rows: either another request just stamped it (fine) or the token was
    # revoked since resolution (must be rejected). Only a stale-looking row
    # reaches here, so this extra read is off the steady-state path.
    if not qs.exists():
        raise InvalidPersonalAccessToken("Invalid or revoked token.")


def enforce_mcp_scope(pat, required_scope: str = SCOPE_MCP_READ) -> str:
    """Authorize a personal access token for the MCP transport (#1110).

    Separate from the REST baseline because the two surfaces share credentials
    but not authority: a token that may read every board over REST has not
    thereby been authorized to drive an agent, and vice versa.

    A LEGACY token (scopes IS NULL) is rejected here even though it carries
    full REST authority. That is the one place legacy authority deliberately
    stops: an unscoped token predates the agent surface entirely, so nobody who
    issued one consented to it being used this way.

    Raises :class:`InvalidPersonalAccessToken` so the ASGI caller can render it
    in its own protocol envelope without importing DRF exception machinery.
    """
    if pat.scopes is None:
        raise InvalidPersonalAccessToken(
            "This token predates MCP scopes. Create a new token with the "
            f"'{required_scope}' scope."
        )
    if required_scope not in set(pat.scopes):
        raise InvalidPersonalAccessToken(
            f"This token is missing the required scope: {required_scope}."
        )
    return required_scope


class PATAuthentication(BaseAuthentication):
    """Authenticate requests that carry a ``vbn_``-prefixed personal access token.

    The Authorization header format is identical to DRF's TokenAuthentication::

        Authorization: Token vbn_<40 hex chars>

    Only tokens beginning with ``vbn_`` are handled here; all other values fall
    through to the next authenticator in DEFAULT_AUTHENTICATION_CLASSES so that
    dj-rest-auth session tokens and the built-in TokenAuthentication continue to
    work unchanged.

    This authenticator accepts the ``Token`` scheme only. The ``Bearer`` scheme
    is deliberately *not* accepted here even though ``/mcp`` accepts it (#511):
    broadening the scheme on this class would change the accepted header syntax
    for every DRF view in the product to benefit only MCP clients, which do not
    call the REST API. See ``docs/api/authentication.md``.

    Token lookup is performed by SHA-256 hash — the raw value is never stored.

    **Why the baseline scope check lives here and not in a permission class**
    (#1110): 33 of the 34 view classes in this backend declare an explicit
    ``permission_classes`` list — a deliberate convention (#989) that means
    ``DEFAULT_PERMISSION_CLASSES`` is inherited by essentially nothing. A scope
    gate added there alone would be evaluated on zero endpoints and no test
    would fail. Authentication has no such opt-out: the only views that clear
    ``authentication_classes`` are the four deliberately anonymous ones (the
    share-board endpoint, the email-confirm redirect, and the two health
    probes), none of which can be reached with a token. Mixing authorization
    into authentication is a smell, so it is contained: this check reads
    nothing but the path and the method, and the per-view ``required_scopes``
    surface stays in the TokenHasScope permission class, where being dropped
    fails closed instead of open.
    """

    def authenticate_header(self, request):
        # Returning a non-None value tells DRF to use 401 (not 403) for
        # unauthenticated/failed-authentication responses on this view.
        return "Token"

    def authenticate(self, request):
        auth_header = request.META.get("HTTP_AUTHORIZATION", "")
        if not auth_header.startswith("Token "):
            return None

        raw_token = auth_header[6:].strip()
        if not raw_token.startswith(PAT_PREFIX):
            # Not a PAT — let the next authenticator try.
            return None

        try:
            pat = resolve_personal_access_token(raw_token)
        except InvalidPersonalAccessToken as exc:
            raise AuthenticationFailed(exc.detail)
        if pat.scopes is None:
            # Read by LegacyTokenDeprecationMiddleware, which adds the
            # Deprecation and Link headers to the response (#1571). Set on the
            # Django request: DRF's Request wraps it and is not what the
            # middleware sees.
            getattr(request, "_request", request)._legacy_pat_used = True

        # The token is valid; the question from here is authority, not identity,
        # so failures are 403 (PermissionDenied) and never 401 — a client that
        # retries a 401 with fresh credentials would loop forever on a scope
        # problem no credential refresh can fix.
        presented_scope = self._enforce_baseline_scopes(request, pat)
        try:
            record_token_usage(pat, presented_scope)
        except InvalidPersonalAccessToken as exc:
            # The token was revoked between resolution and this write (password
            # change, DELETE, deactivation). That is a revoked credential: 401,
            # same as the resolve step, never a 500 (#1608).
            raise AuthenticationFailed(exc.detail)

        return (pat.user, pat)

    @staticmethod
    def _enforce_baseline_scopes(request, pat) -> str:
        """Apply the path/method scope baseline; return the scope label to audit.

        Never logs or returns anything derived from the raw token value.
        """
        scopes = pat.scopes

        if scopes is None:
            # Legacy token: byte-for-byte today's REST behavior. The mcp:*
            # surface is closed to it, but that is enforced by TokenHasScope —
            # no REST route requires an mcp scope.
            return LEGACY_SCOPE_LABEL

        if not scopes:
            # Explicit empty allow-list: an affirmative grant of nothing.
            raise PermissionDenied("This token has no scopes and cannot be used.")

        # The path Django routes on, so the scope asked for is the one the view needs.
        path = request.path_info
        method = request.method or ""

        if path.startswith(PAT_MANAGEMENT_PREFIX) and method not in SAFE_METHODS:
            raise PermissionDenied(
                "Scoped tokens cannot create or revoke personal access tokens."
            )

        required = baseline_scopes_for(path, method)
        if required is None:
            raise PermissionDenied("Unsupported request method for a scoped token.")

        held = set(scopes)
        if not required.issubset(held):
            # Name the requirement, never the token's own scopes — the response
            # goes to whoever presented the credential, who may not be its owner.
            missing = ", ".join(sorted(required - held))
            raise PermissionDenied(
                f"This token is missing the required scope: {missing}."
            )

        # Record what was actually satisfied, not a constant.
        return " ".join(sorted(required))[:64]


__all__ = [
    "ADMIN_API_PREFIX",
    "InvalidPersonalAccessToken",
    "LEGACY_SCOPE_LABEL",
    "MCP_SCOPES",
    "PAT_MANAGEMENT_PREFIX",
    "LEGACY_TOKEN_DOCS_URL",
    "LEGACY_TOKEN_REFUSED_MESSAGE",
    "PATAuthentication",
    "baseline_scopes_for",
    "legacy_tokens_refused",
    "note_legacy_token_use",
    "enforce_mcp_scope",
    "record_token_usage",
    "resolve_personal_access_token",
]
