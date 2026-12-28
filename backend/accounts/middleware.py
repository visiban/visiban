"""Middleware for the accounts app."""

from .adapter import PENDING_INVITE_SESSION_KEY
from .registration_tokens import STASHABLE_PREFIXES

# Site invites, plus emailed single-use group (#1445) and board (#1444)
# invites, which also authorize OAuth signup on an invite-only site. The
# adapter decides which invites qualify; this is only the prefix gate, drawn
# from the same table the registration paths dispatch on.
_STASHABLE_PREFIXES = STASHABLE_PREFIXES


class OAuthInviteTokenMiddleware:
    """Stash an invite token in the Django session before an OAuth redirect.

    When the frontend appends ?invite_token=vbnl_xxx (or vbng_xxx / vbnb_xxx) to an OAuth login URL
    (e.g. /accounts/google/login/?process=login&invite_token=vbnl_abc123),
    this middleware captures the token and stores it in the session so that
    it survives the round-trip through the IdP. The SocialRegistrationAdapter
    reads it from the session on the callback to decide whether signup is
    permitted in invite-only mode.

    Only runs on /accounts/*/login/ paths. The token is validated later by
    the adapter — this middleware only performs a format check (prefix).
    """

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        # The methods the sign-in URLs accept; HEAD arrives here as GET.
        if request.method in ("GET", "POST") and self._is_oauth_login_path(request.path):
            raw_token = request.GET.get("invite_token", "")
            if raw_token and raw_token.startswith(_STASHABLE_PREFIXES):
                request.session[PENDING_INVITE_SESSION_KEY] = raw_token

        return self.get_response(request)

    @staticmethod
    def _is_oauth_login_path(path: str) -> bool:
        """Return True for allauth social login paths like /accounts/google/login/."""
        # Patterns: /accounts/<provider>/login/, and generic OIDC's
        # /accounts/oidc/<provider_id>/login/ (allauth nests OIDC apps under
        # an ``oidc/`` prefix — #1314 pointed the SPA's SSO button there).
        # We match broadly and let allauth handle 404s for invalid providers.
        parts = path.strip("/").split("/")
        if len(parts) == 4 and parts[1] == "oidc":
            parts = [parts[0], parts[2], parts[3]]
        return (
            len(parts) == 3
            and parts[0] == "accounts"
            and parts[2] == "login"
        )


# RFC 9745 ``Deprecation`` is a structured-field date, ``@<unix-seconds>``: the
# moment the thing was deprecated. Scoped tokens replaced unscoped ones at the
# 1.2.0 GA, 2026-10-31T00:00:00Z.
LEGACY_TOKEN_DEPRECATED_AT_HEADER = "@1793404800"


class LegacyTokenDeprecationMiddleware:
    """Mark REST responses to a legacy personal access token as deprecated (#1571).

    ``PATAuthentication`` flags the request when the token predates scopes
    (``scopes IS NULL``); this adds ``Deprecation: @1793404800`` (RFC 9745) and a
    ``Link: <docs>; rel="deprecation"`` header to the response, so a client
    sees the notice before the cutoff refuses the token. No ``Sunset`` header:
    the cutoff is a release, not a date. A request without the flag (any
    other credential, or none) is untouched.
    """

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        response = self.get_response(request)
        if getattr(request, "_legacy_pat_used", False):
            from .authentication import LEGACY_TOKEN_DOCS_URL

            response["Deprecation"] = LEGACY_TOKEN_DEPRECATED_AT_HEADER
            # Append: a deprecated endpoint may already carry its own Link
            # (rel="successor-version"), which this must not overwrite.
            link = f'<{LEGACY_TOKEN_DOCS_URL}>; rel="deprecation"'
            prev = response.get("Link")
            response["Link"] = f"{prev}, {link}" if prev else link
        return response
