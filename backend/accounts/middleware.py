"""Middleware for the accounts app."""

import secrets

from .adapter import set_pending_invite

# allauth's Google sign-in by ID token: it starts and finishes in one POST.
_GOOGLE_TOKEN_LOGIN_PATH = "/accounts/google/login/token/"


class OAuthInviteTokenMiddleware:
    """Carry an invite token into a provider sign-in started at allauth's own URL.

    ``POST /accounts/<provider>/login/?invite_token=vbnl_xxx`` (or vbng_xxx /
    vbnb_xxx) starts the sign-in, and the pending invite follows it
    (``set_pending_invite``): it survives the round trip through the IdP, and
    the SocialRegistrationAdapter reads it on the callback to decide whether
    signup is permitted in invite-only mode.

    A ``process_view`` hook, on POST only, because that request is the start:
    it runs once the URL has resolved and the middleware listed before this
    one has accepted the request. A GET shows allauth's Continue page, whose
    form posts back to the same address with the query string intact.

    ``POST /accounts/google/login/token/`` starts a sign-in too. The view checks
    Google's double-submit token itself, so the pending invite changes only when
    that token matches.
    """

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        return self.get_response(request)

    def process_view(self, request, view_func, view_args, view_kwargs):
        if request.method == "POST" and (
            self._is_oauth_login_path(request.path_info) or self._is_token_login_start(request)
        ):
            set_pending_invite(request, request.GET.get("invite_token"))
        return None

    @staticmethod
    def _is_token_login_start(request) -> bool:
        """True for a Google ID token sign-in that the view will accept as its own."""
        if request.path_info != _GOOGLE_TOKEN_LOGIN_PATH:
            return False
        cookie = request.COOKIES.get("g_csrf_token")
        body = request.POST.get("g_csrf_token")
        return bool(cookie) and bool(body) and secrets.compare_digest(cookie.encode(), body.encode())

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
