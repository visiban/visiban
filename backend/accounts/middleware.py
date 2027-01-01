"""Middleware for the accounts app."""

import math

from django.core.exceptions import PermissionDenied

from .adapter import set_pending_invite


def is_provider_login_path(path: str) -> bool:
    """Return True for allauth social login paths like /accounts/google/login/."""
    # Patterns: /accounts/<provider>/login/, and generic OIDC's
    # /accounts/oidc/<provider_id>/login/ (allauth nests OIDC apps under
    # an ``oidc/`` prefix — #1314 pointed the SPA's SSO button there).
    # We match broadly and let allauth handle 404s for invalid providers.
    parts = path.strip("/").split("/")
    if len(parts) == 4 and parts[1] == "oidc":
        parts = [parts[0], parts[2], parts[3]]
    return len(parts) == 3 and parts[0] == "accounts" and parts[2] == "login"


def is_provider_logout_path(path: str) -> bool:
    """Return True for generic OIDC's /accounts/oidc/<provider_id>/logout/."""
    parts = path.strip("/").split("/")
    return len(parts) == 4 and parts[:2] == ["accounts", "oidc"] and parts[3] == "logout"


def is_provider_token_login_path(path: str) -> bool:
    """Return True for allauth's /accounts/<provider>/login/token/ (Google has one)."""
    parts = path.strip("/").split("/")
    return len(parts) == 4 and parts[0] == "accounts" and parts[2:] == ["login", "token"]


def _is_limited_path(path: str) -> bool:
    return is_provider_login_path(path) or is_provider_logout_path(path) or is_provider_token_login_path(path)


class ProviderStartLimitMiddleware:
    """Apply the provider sign-in limit to allauth's own start URLs.

    ``POST /accounts/<provider>/login/`` starts the same round trip as
    ``POST /api/v1/auth/providers/<provider>/login/``, so both use
    ``ProviderSignInThrottle``: one allowance per client address, one rate
    setting (``provider_sign_in``), and no limit while the cache can't be
    reached. A connect started at this URL counts too. A GET shows allauth's
    Continue page and spends nothing. ``POST /accounts/oidc/<provider_id>/logout/``
    and ``POST /accounts/google/login/token/`` count as well.

    A ``process_view`` hook, so a request ``CsrfViewMiddleware`` refused spends
    nothing. Listed before ``OAuthInviteTokenMiddleware``, so a start that is
    refused here leaves the pending invite alone and writes no session.
    """

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        return self.get_response(request)

    def process_view(self, request, view_func, view_args, view_kwargs):
        if request.method != "POST" or not _is_limited_path(request.path_info):
            return None
        # Imported here: both load models.
        from allauth.core.internal.ratelimit import respond_429

        from .views import ProviderSignInThrottle

        throttle = ProviderSignInThrottle()
        if throttle.allow_request(request, None):
            return None
        response = respond_429(request)
        wait = throttle.wait()
        if wait is not None:
            response["Retry-After"] = str(math.ceil(wait))
        return response


def _passes_token_sign_in_check(request) -> bool:
    """Return True if a token sign-in passes Google's double-submit check.

    That view is ``csrf_exempt``, so this check, made by the view itself, is
    what accepts the start.
    """
    # Imported here: it loads models.
    from allauth.socialaccount.providers.google.views import LoginByTokenView

    try:
        LoginByTokenView().check_csrf(request)
    except PermissionDenied:
        return False
    return True


class OAuthInviteTokenMiddleware:
    """Carry an invite token into a provider sign-in started at allauth's own URL.

    ``POST /accounts/<provider>/login/?invite_token=vbnl_xxx`` (or vbng_xxx /
    vbnb_xxx) starts the sign-in, and so does
    ``POST /accounts/google/login/token/``. The pending invite follows either
    one (``set_pending_invite``): it survives the round trip through the IdP, and
    the SocialRegistrationAdapter reads it on the callback to decide whether
    signup is permitted in invite-only mode.

    A ``process_view`` hook, on POST only, because that request is the start:
    it runs once the URL has resolved and the middleware listed before this
    one has accepted the request. A token sign-in is accepted by Google's
    double-submit cookie, checked here too. A GET shows allauth's Continue
    page, whose form posts back to the same address with the query string
    intact.
    """

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        return self.get_response(request)

    def process_view(self, request, view_func, view_args, view_kwargs):
        path = request.path_info
        if request.method == "POST" and (
            is_provider_login_path(path)
            or (is_provider_token_login_path(path) and _passes_token_sign_in_check(request))
        ):
            set_pending_invite(request, request.GET.get("invite_token"))
        return None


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
