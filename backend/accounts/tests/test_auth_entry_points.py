"""Every auth entry point routes through the shared authorization rules (#1517).

The rules in ``docs/development/security-invariants.md`` apply on more than one
transport, and a fix to one transport's copy used to leave a sibling unfixed.
``visiban.authorization`` now holds one definition of each rule. This module
*discovers* the entry points instead of listing them, and fails when one does
not route through that definition:

- **REST** — every URL in the root resolver. For each DRF view and each HTTP
  method it serves, the view's effective ``get_permissions()`` must include
  the two forced-change gates (``MustNotHavePendingPasswordChange``,
  ``MustNotHavePendingUsernameChange``), which delegate to the shared gates,
  and its authenticators must be ones that refuse an inactive account. A
  non-DRF view must be explicitly allowlisted.
- **WebSocket** — every consumer routed by ``visiban.asgi.application``. The
  handshake must consult ``visiban.authorization`` before it touches the
  database, and the consumer's periodic re-check must use
  ``accounts.ws_auth.load_live_ws_user``, which applies the same gates.
- **MCP** — the transport middleware evaluates the shared gates, and the
  mounted app is wrapped in it (the SDK check runs only when the SDK is
  installed, like the rest of ``mcp_server/tests``).
- **Invites** — every model that looks like an invite link (``token_hash`` and
  ``created_by``) has a creator rule in
  ``visiban.authorization.INVITE_CREATOR_RULES`` or a documented exception.
- **Invite redemption** — every function in the installed apps that looks an
  invite up by its token calls ``invite_creator_is_valid`` (or a registration
  refusal function pinned to it), and the pinned call sites in
  ``REQUIRED_SHARED_CALLS`` make their shared calls (checked with ``ast``).
- **Group placement** — every function in the installed apps that writes
  `Board.group` through the API (the staff-only Django admin form is excluded)
  calls the shared group-admin check (`_require_group_admin`,
  `resolve_group_for_board_placement`) or is in `GROUP_PLACEMENT_ALLOWLIST` with
  a reason; every writable `group` field on a `Board` serializer validates
  through it (Rule 6).
- **allauth adapter** — the configured adapters are the project's, the signup
  hooks allauth calls are overridden there, and the account-matching and
  registration paths call the shared functions.

An installed extension package can add allowlist entries through the optional
``EXTENSION_ALLOWLIST_MODULE`` instead of editing this file.

Each checker is a plain function and has a negative test that feeds it a
synthetic entry point without the shared check, so a checker that silently
passed everything would fail here too.

Allowlists are explicit and carry a reason per entry, and a stale entry (one
that matches nothing discovered) fails the test so the list cannot rot.
"""

from __future__ import annotations

import ast
import asyncio
import importlib.util
import inspect
import textwrap
from dataclasses import dataclass
from unittest import mock

from channels.generic.websocket import AsyncWebsocketConsumer
from channels.routing import URLRouter
from channels.testing import WebsocketCommunicator
from django.apps import apps
from django.conf import settings
from django.contrib.auth.models import AnonymousUser
from django.test import SimpleTestCase, TestCase, override_settings
from django.urls import URLPattern, URLResolver, get_resolver
from django.utils.module_loading import import_string
from rest_framework import permissions as drf_permissions
from rest_framework.authentication import SessionAuthentication, TokenAuthentication
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.request import Request
from rest_framework.test import APIRequestFactory
from rest_framework.views import APIView

from accounts.authentication import PATAuthentication
from accounts.models import User
from accounts.tests.ws_helpers import handshake
from accounts.ws_auth import refuse_handshake
from visiban import authorization
from visiban.authorization import (
    ACCOUNT_GATES,
    FORCED_CHANGE_GATES,
    INVITE_CREATOR_RULES,
    PENDING_PASSWORD_CHANGE,
    AccountGate,
    authorize_account,
)
from visiban.permissions import (
    MustNotHavePendingPasswordChange,
    MustNotHavePendingUsernameChange,
)

# ---------------------------------------------------------------------------
# REST
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class Allow:
    """One allowlist entry: why the view is exempt, and the exact routes it is
    exempt on. A route ending in ``*`` matches by prefix. The same view class
    mounted at a new route is *not* covered and fails the test until reviewed.

    ``optional`` entries may match nothing, for views that exist only under some
    configurations (an OIDC provider installed only when its env vars are set).
    """

    reason: str
    routes: frozenset
    optional: bool = False

    def covers(self, route: str) -> bool:
        return any(
            route.startswith(r[:-1]) if r.endswith("*") else route == r for r in self.routes
        )


def _allow(reason, *routes, optional=False):
    return Allow(reason, frozenset(routes), optional)


_EMAIL_KEY = "Public: email confirmation (the key is the credential)."
_SCHEMA = "OpenAPI schema; registry Rule 1 lists this exception."
_INVITE_PREVIEW = (
    "Public invite preview; creator standing via visiban.authorization.invite_creator_is_valid. "
    "POST (redemption) carries both gates."
)

#: DRF views (or ``"<view>:<METHOD>"`` for one method) that may serve requests
#: without the forced-change gates, keyed by view and pinned to their routes.
#: Keep this short: the default is that a view inherits
#: ``DEFAULT_PERMISSION_CLASSES`` and needs no entry at all.
REST_GATE_ALLOWLIST: dict[str, Allow] = {
    # -- Forced-change exempt: the flows a pending user must reach to clear the
    #    flag (registry Rule 1, "documented exceptions").
    "accounts.views.CurrentUserView": _allow(
        "Forced-change exempt: the SPA reads must_change_* from /auth/me/.", "api/v1/auth/me/"
    ),
    "accounts.views.UserDetailsView": _allow(
        "Forced-change exempt: the SPA bootstraps must_change_* from /auth/user/.", "^api/v1/auth/user/?$"
    ),
    "accounts.views.ChangePasswordView": _allow(
        "Forced-change exempt: clears must_change_password.", "api/v1/auth/change-password/"
    ),
    "accounts.views.TokenRevokingPasswordChangeView": _allow(
        "Forced-change exempt: clears must_change_password.", "^api/v1/auth/password/change/?$"
    ),
    "accounts.views.ChooseUsernameView": _allow(
        "Forced-change exempt: clears must_change_username.", "api/v1/auth/choose-username/"
    ),
    # -- Public by design: no authenticated principal to gate.
    "accounts.views.AuthProvidersView": _allow(
        "Public: login page lists configured providers.", "api/v1/auth/providers/"
    ),
    "accounts.views.ProviderSignInStartView": _allow(
        "Public: starts a provider sign-in for a signed-out browser. It grants nothing; the account's state is "
        "checked at the provider callback. CSRF is enforced explicitly.",
        r"api/v1/^auth/providers/(?P<provider>[a-z0-9_-]{1,64})/login/$",
    ),
    "accounts.views.SiteConfigView": _allow("Public: pre-login site configuration.", "api/v1/auth/site-config/"),
    "accounts.views.ThrottledLoginView": _allow(
        "Public: login. Inactive accounts are refused by the auth backends.", "^api/v1/auth/login/?$"
    ),
    "accounts.views.ThrottledPasswordResetView": _allow(
        "Public: password reset request.", "^api/v1/auth/password/reset/?$"
    ),
    "accounts.views.ThrottledPasswordResetConfirmView": _allow(
        "Public: password reset confirm (the key is the credential).", "^api/v1/auth/password/reset/confirm/?$"
    ),
    "accounts.views.InviteRegisterView": _allow(
        "Public: registration. Invites are validated and consumed under a row lock through "
        "accounts.registration_tokens.registration_token_kind (registry Rule 4).",
        "api/v1/auth/registration/",
    ),
    "accounts.views.SocialSignupView": _allow(
        "Public: the Welcome step of a provider signup. Acts only on the attempt stashed in the caller's own "
        "session; CSRF is enforced explicitly, and invites go through registration_token_kind (registry Rule 4).",
        "api/v1/auth/social-signup/",
    ),
    "accounts.views.VerifyEmailView": _allow(_EMAIL_KEY, "^api/v1/auth/registration/verify-email/?$"),
    "accounts.views.EmailConfirmRedirectView": _allow(
        "Public: redirect to the SPA confirm page.",
        r"^accounts/confirm-email/(?P<key>[\w:\-]{1,200})/$",
        r"^api/v1/auth/registration/account-confirm-email/(?P<key>[\w:\-]{1,200})/$",
    ),
    "accounts.views.SocialSignupRedirectView": _allow(
        "Public: redirect to the SPA signup page.", "^accounts/3rdparty/signup/$"
    ),
    "accounts.views.LogoutView": _allow(
        "AllowAny: it ends only the caller's own session or login token, has nothing to end "
        "without one, and refuses a personal access token.",
        "^api/v1/auth/logout/?$",
    ),
    "accounts.views.ResendConfirmationView": _allow(
        "Public: resend confirmation email.", "^api/v1/auth/registration/resend-email/?$"
    ),
    "boards.views.health.LivenessView": _allow(
        "Public: orchestrator liveness probe, no data.", "api/health/liveness/"
    ),
    "boards.views.health.ReadinessView": _allow(
        "Public: orchestrator readiness probe, no data.", "api/health/readiness/"
    ),
    "boards.views.share.ShareBoardView": _allow(
        "Public: read-only share link; the share token is the capability (Rule 3).", "api/share/<str:token>/"
    ),
    "boards.views.invites.JoinBoardView:GET": _allow(_INVITE_PREVIEW, "api/v1/boards/join/<str:token>/"),
    "groups.views.JoinGroupView:GET": _allow(_INVITE_PREVIEW, "api/v1/groups/join/<str:token>/"),
    "visiban.urls.ApiNotFoundView": _allow(
        "Public: JSON 404 for unknown /api/v1/ paths, no data.", r"^api/v1/[\s\S]*$"
    ),
    # -- Authenticated, but no data behind it.
    "visiban.urls.UnsupportedVersionView": _allow(
        "Returns 406 for /api/vN/ (N != 1); serves no data.", r"^api/v(?!1/)[\w]+/"
    ),
    "drf_spectacular.views.SpectacularAPIView": _allow(_SCHEMA, "api/schema/"),
    "drf_spectacular.views.SpectacularSwaggerView": _allow(_SCHEMA, "api/schema/swagger-ui/"),
    "drf_spectacular.views.SpectacularRedocView": _allow(_SCHEMA, "api/schema/redoc/"),
}

_ALLAUTH_SESSION = (
    "allauth HTML flow (session); forced-change gate via PendingAccountActionMiddleware (checked below)."
)
_ALLAUTH_OAUTH = (
    "allauth OAuth flow (session). Signup goes through SocialRegistrationAdapter, checked below; "
    "forced-change gate via PendingAccountActionMiddleware."
)

#: Non-DRF Django views, keyed by view class (or function) dotted path and
#: pinned to their routes. These do not run DRF permission classes at all, so
#: each one is a decision. Exact classes, not module prefixes: a view a future
#: allauth release adds (headless, a new provider) fails here until reviewed.
NON_DRF_ALLOWLIST: dict[str, Allow] = {
    "accounts.views.VisibanSignupView": _allow(
        "allauth HTML signup; gated by RegistrationAdapter.is_open_for_signup.", "accounts/signup/"
    ),
    "accounts.views.VisibanEmailView": _allow("allauth HTML email management (session).", "accounts/email/"),
    "accounts.views.PasswordResetRedirectView": _allow(
        "Redirect to the SPA for every method, reads nothing but the bounded uid and key in the path (#1554).",
        "accounts/password/reset/",
        "accounts/password/reset/done/",
        "accounts/password/reset/key/done/",
    ),
    "accounts.views.PasswordResetKeyRedirectView": _allow(
        "Redirect to the SPA reset page; reads only the bounded uid and key in the path (#1554).",
        r"^accounts/password/reset/key/(?P<uidb36>[0-9A-Za-z]{1,20})-(?P<key>[\w\-]{1,200})/$",
    ),
    "accounts.views.PasswordResetMalformedKeyRedirectView": _allow(
        "Redirect to the SPA forgot-password page; forwards nothing from the path (#1554).",
        r"^accounts/password/reset/key/.+/$",
    ),
    "accounts.views.AdminPasswordChangeRedirectView": _allow(
        "Redirect to the SPA for every method, reads nothing (#1551, #1561).",
        "admin/password_change/",
        "admin/password_change/done/",
        "accounts/password/change/",
        "accounts/password/set/",
    ),
    "accounts.views.ConnectionsRedirectView": _allow(
        "Redirect to the SPA Settings page for every method, reads nothing (#3656).",
        "accounts/3rdparty/",
    ),
    "allauth.account.views._account.AccountInactiveView": _allow(_ALLAUTH_SESSION, "accounts/inactive/"),
    "allauth.account.views._email_verification.ConfirmEmailView": _allow(_ALLAUTH_SESSION, r"accounts/^confirm-email/(?P<key>[-:\w]+)/$"),
    "allauth.account.views._login.ConfirmLoginCodeView": _allow(_ALLAUTH_SESSION, "accounts/login/code/confirm/"),
    "allauth.account.views._email_change.EmailView": _allow(_ALLAUTH_SESSION, "accounts/email/"),
    "allauth.account.views._login.LoginView": _allow(_ALLAUTH_SESSION, "accounts/login/"),
    "allauth.account.views._logout.LogoutView": _allow(_ALLAUTH_SESSION, "accounts/logout/"),
    # Shadowed by the project's redirect to the SPA (#1561); listed because
    # allauth's urlconf still routes them.
    "allauth.account.views._password_change.PasswordChangeView": _allow(_ALLAUTH_SESSION, "accounts/password/change/"),
    "allauth.account.views._password_reset.PasswordResetDoneView": _allow(_ALLAUTH_SESSION, "accounts/password/reset/done/"),
    "allauth.account.views._password_reset.PasswordResetFromKeyDoneView": _allow(
        _ALLAUTH_SESSION, "accounts/password/reset/key/done/"
    ),
    "allauth.account.views._password_reset.PasswordResetFromKeyView": _allow(
        _ALLAUTH_SESSION, r"accounts/^password/reset/key/(?P<uidb36>[0-9A-Za-z]+)-(?P<key>.+)/$"
    ),
    "allauth.account.views._password_reset.PasswordResetView": _allow(_ALLAUTH_SESSION, "accounts/password/reset/"),
    "allauth.account.views._password_change.PasswordSetView": _allow(_ALLAUTH_SESSION, "accounts/password/set/"),
    "allauth.account.views._reauthenticate.ReauthenticateView": _allow(_ALLAUTH_SESSION, "accounts/reauthenticate/"),
    # Answer 403: ACCOUNT_REAUTHENTICATION_METHODS leaves the emailed code out.
    "allauth.account.views._reauthenticate.RequestReauthenticationCodeView": _allow(
        _ALLAUTH_SESSION, "accounts/reauthenticate/code/"
    ),
    "allauth.account.views._reauthenticate.ConfirmReauthenticationCodeView": _allow(
        _ALLAUTH_SESSION, "accounts/reauthenticate/code/confirm/"
    ),
    "allauth.account.views._signup.SignupView": _allow(_ALLAUTH_SESSION, "accounts/signup/"),
    "allauth.account.views._email_verification.email_verification_sent": _allow(_ALLAUTH_SESSION, "accounts/confirm-email/"),
    # Shadowed by the project's redirect to Settings (#3656).
    "allauth.socialaccount.views.ConnectionsView": _allow(_ALLAUTH_OAUTH, "accounts/3rdparty/"),
    "allauth.socialaccount.views.LoginCancelledView": _allow(_ALLAUTH_OAUTH, "accounts/3rdparty/login/cancelled/"),
    "allauth.socialaccount.views.LoginErrorView": _allow(_ALLAUTH_OAUTH, "accounts/3rdparty/login/error/"),
    "allauth.socialaccount.views.SignupView": _allow(_ALLAUTH_OAUTH, "accounts/3rdparty/signup/"),
    "allauth.socialaccount.providers.google.views.LoginByTokenView": _allow(
        _ALLAUTH_OAUTH, "accounts/google/login/token/"
    ),
    "allauth.socialaccount.providers.oauth2.views.OAuth2View.adapter_view.<locals>.view": _allow(
        _ALLAUTH_OAUTH,
        "accounts/github/login/",
        "accounts/github/login/callback/",
        "accounts/gitlab/login/",
        "accounts/gitlab/login/callback/",
        "accounts/google/login/",
        "accounts/google/login/callback/",
    ),
    # Installed only when the OIDC env vars are set (visiban/settings.py _OIDC_ENABLED).
    "allauth.socialaccount.providers.openid_connect.views.login": _allow(
        _ALLAUTH_OAUTH, "accounts/oidc/*", optional=True
    ),
    "allauth.socialaccount.providers.openid_connect.views.callback": _allow(
        _ALLAUTH_OAUTH, "accounts/oidc/*", optional=True
    ),
    "allauth.socialaccount.providers.openid_connect.views.LogoutView": _allow(
        _ALLAUTH_OAUTH, "accounts/oidc/*", optional=True
    ),
    "allauth.socialaccount.providers.openid_connect.views.LogoutCallbackView": _allow(
        _ALLAUTH_OAUTH, "accounts/oidc/*", optional=True
    ),
    "allauth.socialaccount.providers.openid_connect.views.BackchannelLogoutView": _allow(
        "Answers 400 before reading the request: allauth.usersessions is not installed.",
        "accounts/oidc/*",
        optional=True,
    ),
    # allauth's legacy social/* URLs and dj-rest-auth's confirm-email placeholders:
    # redirects and static templates, no data. Pinned to these routes only.
    "django.views.generic.base.RedirectView": _allow(
        "Redirect only, no data.",
        "accounts/social/connections/",
        "accounts/social/login/cancelled/",
        "accounts/social/login/error/",
        "accounts/social/signup/",
        "^api/v1/auth/registration/account-email-verification-sent/?$",
    ),
}

#: Authenticators that refuse an inactive account on every request (the
#: INACTIVE gate on REST). A view that adds another must be reviewed and added.
ACTIVE_CHECKING_AUTHENTICATORS: tuple[type, ...] = (
    PATAuthentication,  # resolve_personal_access_token applies visiban.authorization.INACTIVE
    SessionAuthentication,  # DRF: refuses a session user with is_active False
    TokenAuthentication,  # DRF: refuses a token whose user has is_active False
)

# ---------------------------------------------------------------------------
# Extension point: allowlist additions from an installed extension package
# ---------------------------------------------------------------------------

#: Optional module an extension package (the enterprise edition) provides to
#: record its own decisions without editing this file. It may define any of:
#:
#: - ``REST_GATE_ALLOWLIST`` and ``NON_DRF_ALLOWLIST``: dicts keyed like the
#:   ones above. A value is either an object with ``reason``, ``routes`` and
#:   (optionally) ``optional`` attributes, or a dict with those keys, so the
#:   module never has to import this test module.
#: - ``ACTIVE_CHECKING_AUTHENTICATORS``: a tuple of authenticator classes.
#: - ``NOT_SESSION_HTML``: a dict of top-level URL segment to reason, for
#:   segments that serve no session HTML (see ``NOT_SESSION_HTML`` below).
#: - ``PENDING_ACTION_EXTRA_GATED_PREFIXES``: the extension's session HTML
#:   prefixes. Declaring one here does not gate it; each must also be in
#:   ``settings.PENDING_ACTION_EXTRA_GATED_PREFIXES``, which the middleware
#:   reads, and the test fails when it is not.
#: - ``FORCED_CHANGE_ROUTE_DECISIONS``: a dict of route to ``"gated"`` or
#:   ``"exempt: <reason>"`` for the extension's routes under a gated prefix
#:   (see ``FORCED_CHANGE_ROUTE_DECISIONS`` below). An exempt route's view name
#:   must also be in ``settings.PENDING_ACTION_EXTRA_EXEMPT_VIEWS``.
#:
#: Its entries are merged with the OSS lists and get the same checks, the
#: stale-entry check included. A key the OSS list already has is an error: an
#: extension adds decisions, it does not override OSS ones. With the module
#: absent, the OSS lists are used as they are.
EXTENSION_ALLOWLIST_MODULE = "enterprise.auth_entry_point_allowlist"


def _as_allow(value) -> Allow:
    if isinstance(value, Allow):
        return value
    if isinstance(value, dict):
        return Allow(value["reason"], frozenset(value["routes"]), bool(value.get("optional", False)))
    return Allow(value.reason, frozenset(value.routes), bool(getattr(value, "optional", False)))


def validate_allow(key: str, entry: Allow) -> None:
    """Refuse an entry that would silently exempt more than it says.

    A reason is required; at least one route is required; and a bare ``*``
    is refused because it would cover every mount of the view, which is what
    pinning entries to routes exists to prevent. A prefix wildcard such as
    ``accounts/oidc/*`` is allowed.
    """
    if not str(entry.reason or "").strip():
        raise ValueError(f"allowlist entry {key!r} has no reason")
    if not entry.routes:
        raise ValueError(f"allowlist entry {key!r} lists no routes")
    for route in entry.routes:
        if not isinstance(route, str) or not route.strip() or route.strip() in ("*", "/*"):
            raise ValueError(f"allowlist entry {key!r} has a catch-all route {route!r}; list the routes")


def validate_authenticator(cls) -> None:
    """Refuse anything but a concrete DRF authenticator class.

    ``issubclass(a, BaseAuthentication)`` is true of every authenticator, so
    accepting the base class (or ``object``) would disable the check.
    """
    from rest_framework.authentication import BaseAuthentication

    if not isinstance(cls, type) or not issubclass(cls, BaseAuthentication):
        raise ValueError(f"{cls!r} is not a DRF authentication class")
    if cls is BaseAuthentication or cls.authenticate is BaseAuthentication.authenticate:
        raise ValueError(f"{cls!r} is not a concrete authenticator (it would accept every authenticator)")


def load_extension_allowlists(module_name: str = EXTENSION_ALLOWLIST_MODULE):
    """The extension module, or None when it (or its package) is not installed.

    A module that exists but fails to import for another reason is an error,
    not an absence, so it is re-raised.
    """
    try:
        return importlib.import_module(module_name)
    except ModuleNotFoundError as exc:
        prefixes = {".".join(module_name.split(".")[:i]) for i in range(1, module_name.count(".") + 2)}
        if exc.name in prefixes:
            return None
        raise


def merge_allowlists(module):
    """``(rest_allowlist, non_drf_allowlist, authenticators)`` with *module*'s
    additions merged into the OSS lists (see EXTENSION_ALLOWLIST_MODULE)."""
    rest, non_drf = dict(REST_GATE_ALLOWLIST), dict(NON_DRF_ALLOWLIST)
    authenticators = ACTIVE_CHECKING_AUTHENTICATORS
    if module is None:
        return rest, non_drf, authenticators
    for name, target in (("REST_GATE_ALLOWLIST", rest), ("NON_DRF_ALLOWLIST", non_drf)):
        for key, value in (getattr(module, name, None) or {}).items():
            if key in target:
                raise ValueError(f"{module.__name__}.{name} redefines OSS entry {key!r}")
            entry = _as_allow(value)
            validate_allow(key, entry)
            target[key] = entry
    extra = tuple(getattr(module, "ACTIVE_CHECKING_AUTHENTICATORS", ()) or ())
    for cls in extra:
        validate_authenticator(cls)
    return rest, non_drf, authenticators + extra


EFFECTIVE_REST_ALLOWLIST, EFFECTIVE_NON_DRF_ALLOWLIST, EFFECTIVE_AUTHENTICATORS = merge_allowlists(
    load_extension_allowlists()
)


@dataclass(frozen=True)
class RestEntryPoint:
    key: str  # dotted view path
    method: str  # upper case
    route: str
    gates: frozenset  # AccountGate objects enforced by the permission chain
    authenticators: tuple  # authenticator classes
    error: str | None = None


@dataclass(frozen=True)
class NonDrfEntryPoint:
    key: str
    route: str
    django_admin: bool = False  # served by django.contrib.admin.site itself


def _enforced_gates(permission) -> frozenset:
    """Shared AccountGates a DRF permission instance enforces.

    ``AND`` enforces both sides' gates, ``OR`` only those both sides enforce
    (either side alone can admit), ``NOT`` none.
    """
    if isinstance(permission, drf_permissions.AND):
        return _enforced_gates(permission.op1) | _enforced_gates(permission.op2)
    if isinstance(permission, drf_permissions.OR):
        return _enforced_gates(permission.op1) & _enforced_gates(permission.op2)
    if isinstance(permission, drf_permissions.NOT):
        return frozenset()
    gate = getattr(permission, "gate", None)
    return frozenset({gate}) if isinstance(gate, AccountGate) else frozenset()


def _dotted(obj) -> str:
    return f"{obj.__module__}.{obj.__qualname__}"


def _served_by_django_admin_site(callback) -> bool:
    """True if *callback* is a view of ``django.contrib.admin.site`` itself.

    Decided per view, not by URL namespace: AdminSite marks its wrapped views
    with ``admin_site`` and ModelAdmin's with ``model_admin``; the login and
    logout views are bound methods of the site; ``__wrapped__`` is followed for
    views wrapped by ``site.admin_view``. Every one of them requires an active
    staff session (login and logout excepted, which serve no data). A different view merely mounted under a namespace
    called "admin" is not covered.
    """
    from django.contrib import admin

    # admin.site is a LazyObject proxy; compare against the real site it wraps.
    admin.site.name  # noqa: B018 — forces the lazy proxy to set up
    site = admin.site._wrapped
    seen = 0
    while callback is not None and seen < 10:
        if getattr(callback, "admin_site", None) is site:
            return True
        model_admin = getattr(callback, "model_admin", None)
        if model_admin is not None and getattr(model_admin, "admin_site", None) is site:
            return True
        owner = getattr(callback, "__self__", None)
        # A bound method of the site, or of a ModelAdmin registered on it
        # (UserAdmin's password view is wrapped by site.admin_view this way).
        if owner is site or getattr(owner, "admin_site", None) is site:
            return True
        callback = getattr(callback, "__wrapped__", None)
        seen += 1
    return False


_factory = APIRequestFactory()


def rest_entry_points_for_callback(callback, route: str) -> list[RestEntryPoint]:
    """One RestEntryPoint per HTTP method a DRF view callback serves.

    Builds the view the way DRF's ``as_view()`` would, then asks it for its
    *effective* permissions per method, so a ``get_permissions()`` override that
    differs by method or action is seen as it runs, not as declared.
    """
    cls = callback.cls
    initkwargs = getattr(callback, "initkwargs", {}) or {}
    actions = getattr(callback, "actions", None)
    if actions:
        method_actions = dict(actions)
        # DRF dispatches OPTIONS (metadata) on every viewset route.
        method_actions.setdefault("options", None)
    else:
        probe = cls(**initkwargs)
        method_actions = {
            m: None for m in cls.http_method_names if hasattr(probe, m) or (m == "head" and hasattr(probe, "get"))
        }
    points = []
    for method, action in sorted(method_actions.items()):
        if method == "trace":
            continue
        view = cls(**initkwargs)
        if actions:
            view.action_map = actions
        request = Request(_factory.generic(method.upper(), "/"))
        request.user = AnonymousUser()
        view.request = request
        view.args = ()
        view.kwargs = {}
        view.format_kwarg = None
        view.action = action
        try:
            gates = frozenset().union(*[_enforced_gates(p) for p in view.get_permissions()])
            authenticators = tuple(type(a) for a in view.get_authenticators())
            error = None
        except Exception as exc:  # noqa: BLE001 — an unevaluable view fails closed below
            gates, authenticators, error = frozenset(), (), f"{type(exc).__name__}: {exc}"
        points.append(RestEntryPoint(_dotted(cls), method.upper(), route, gates, authenticators, error))
    return points


def _walk(patterns, prefix=""):
    for pattern in patterns:
        if isinstance(pattern, URLResolver):
            yield from _walk(pattern.url_patterns, prefix + str(pattern.pattern))
        elif isinstance(pattern, URLPattern):
            yield prefix + str(pattern.pattern), pattern


def discover_http_entry_points():
    """Every view the root URLconf routes to: (rest_points, non_drf_points)."""
    rest, non_drf = [], []
    for route, pattern in _walk(get_resolver().url_patterns):
        callback = pattern.callback
        cls = getattr(callback, "cls", None)
        if isinstance(cls, type) and issubclass(cls, APIView):
            rest.extend(rest_entry_points_for_callback(callback, route))
            continue
        view_class = getattr(callback, "view_class", None)
        key = _dotted(view_class) if view_class is not None else _dotted(callback)
        non_drf.append(NonDrfEntryPoint(key, route, _served_by_django_admin_site(callback)))
    return rest, non_drf


def _rest_allowed(point, allowlist) -> bool:
    for key in (f"{point.key}:{point.method}", point.key):
        entry = allowlist.get(key)
        if entry is not None and entry.covers(point.route):
            return True
    return False


def rest_violations(points, allowlist, authenticators=None) -> list[str]:
    """Human-readable failures for REST entry points that skip the shared gates."""
    authenticators = EFFECTIVE_AUTHENTICATORS if authenticators is None else authenticators
    failures = []
    for point in points:
        if point.error is not None:
            failures.append(f"{point.key} {point.method} ({point.route}): could not evaluate permissions: {point.error}")
            continue
        unsupported = [
            a for a in point.authenticators if not issubclass(a, authenticators)
        ]
        if unsupported:
            failures.append(
                f"{point.key} {point.method} ({point.route}): authenticator(s) "
                f"{[_dotted(a) for a in unsupported]} are not known to refuse inactive accounts; "
                "review and add to ACTIVE_CHECKING_AUTHENTICATORS"
            )
        if FORCED_CHANGE_GATES <= point.gates:
            continue
        if _rest_allowed(point, allowlist):
            continue
        missing = sorted(g.name for g in FORCED_CHANGE_GATES - point.gates)
        failures.append(
            f"{point.key} {point.method} ({point.route}) does not apply {missing}. Keep "
            "DEFAULT_PERMISSION_CLASSES, add MustNotHavePendingPasswordChange and "
            "MustNotHavePendingUsernameChange to its permission_classes, or allowlist it "
            "(view and route) in REST_GATE_ALLOWLIST with a reason."
        )
    return failures


def non_drf_violations(points, allowlist=None) -> list[str]:
    allowlist = EFFECTIVE_NON_DRF_ALLOWLIST if allowlist is None else allowlist
    failures = []
    for point in points:
        if point.django_admin:
            continue
        entry = allowlist.get(point.key)
        if entry is not None and entry.covers(point.route):
            continue
        failures.append(
            f"{point.key} ({point.route}) is a non-DRF view, so no DRF permission class runs on it. "
            "Make it a DRF view that keeps the default permission chain, or allowlist it "
            "(view and route) in NON_DRF_ALLOWLIST with a reason."
        )
    return failures


def _points_for_key(key, points):
    view, _, method = key.partition(":")
    return [p for p in points if p.key == view and (not method or p.method == method)]


def stale_allowlist_entries(allowlist, points) -> list[str]:
    """Allowlist (key, route) pairs that match no discovered entry point.

    An ``optional`` entry is never stale: it records a view that exists only
    under some configurations, whether its routes are exact or prefixes.
    """
    stale = []
    for key, entry in allowlist.items():
        if entry.optional:
            continue
        routes = {p.route for p in _points_for_key(key, points)}
        for route in sorted(entry.routes):
            if route.endswith("*"):
                if not any(r.startswith(route[:-1]) for r in routes):
                    stale.append(f"{key} @ {route}")
            elif route not in routes:
                stale.append(f"{key} @ {route}")
    return stale


def needless_allowlist_entries(allowlist, points) -> list[str]:
    """REST allowlist keys (method-keyed ones included) whose covered entry
    points all apply both forced-change gates already. An entry that covers no
    discovered entry point is not needless (an absent optional view, or a
    stale entry, which ``stale_allowlist_entries`` reports)."""
    needless = []
    for key, entry in allowlist.items():
        covered = [p for p in _points_for_key(key, points) if entry.covers(p.route)]
        if covered and all(FORCED_CHANGE_GATES <= p.gates for p in covered):
            needless.append(key)
    return sorted(needless)


class _GatedView(APIView):
    # The default permission chain plus nothing else.
    def get(self, request):  # pragma: no cover - never dispatched
        return None


class _UngatedView(APIView):
    # The #989 failure mode: an override that drops the gates.
    permission_classes = [IsAuthenticated]

    def get(self, request):  # pragma: no cover - never dispatched
        return None


class _OrGatedView(APIView):
    # Either operand alone admits the request, so the gate does not hold.
    permission_classes = [IsAuthenticated & (MustNotHavePendingPasswordChange | AllowAny)]

    def get(self, request):  # pragma: no cover - never dispatched
        return None


class RestEntryPointTests(SimpleTestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.rest_points, cls.non_drf_points = discover_http_entry_points()

    def test_discovery_finds_the_known_transports(self):
        """Guard against a walker that silently finds nothing."""
        keys = {p.key for p in self.rest_points}
        for expected in (
            "boards.views.boards.BoardViewSet",
            "groups.views.GroupViewSet",
            "accounts.views.WSTicketView",
            "boards.views.invites.JoinBoardView",
            "groups.views.JoinGroupView",
        ):
            self.assertIn(expected, keys)
        self.assertGreater(len(self.rest_points), 100)
        if settings.GIT_LENS_ENABLED:
            # Mounted only with the flag; the backend-test-git-lens CI job runs
            # this module with it on so these views are enumerated too.
            for lens_view in ("LensBoardView", "LensConnectionView", "LensUsageAdminView"):
                self.assertIn(f"git_lens.views.{lens_view}", keys)

    def test_every_rest_entry_point_applies_the_shared_account_gates(self):
        failures = rest_violations(self.rest_points, EFFECTIVE_REST_ALLOWLIST)
        self.assertEqual(failures, [], "\n".join(failures))

    def test_every_non_drf_view_is_a_recorded_decision(self):
        failures = non_drf_violations(self.non_drf_points)
        self.assertEqual(failures, [], "\n".join(failures))

    def test_invite_redemption_is_gated_even_though_preview_is_public(self):
        by_method = {
            (p.key, p.method): p for p in self.rest_points
            if p.key in ("boards.views.invites.JoinBoardView", "groups.views.JoinGroupView")
        }
        for key in ("boards.views.invites.JoinBoardView", "groups.views.JoinGroupView"):
            self.assertTrue(FORCED_CHANGE_GATES <= by_method[(key, "POST")].gates, key)

    def test_rest_allowlist_has_no_stale_entries(self):
        stale = stale_allowlist_entries(EFFECTIVE_REST_ALLOWLIST, self.rest_points)
        self.assertEqual(stale, [], "REST_GATE_ALLOWLIST names view/route pairs no URL routes to; remove them.")
        # An allowlisted view that now carries both gates on every method no
        # longer needs its entry either.
        needless = needless_allowlist_entries(EFFECTIVE_REST_ALLOWLIST, self.rest_points)
        self.assertEqual(needless, [], "These allowlisted views apply both gates; drop their entries.")

    def test_stale_and_needless_rules(self):
        gated = frozenset(FORCED_CHANGE_GATES)
        points = [
            RestEntryPoint("x.View", "GET", "x/", gated, ()),
            RestEntryPoint("x.View", "POST", "x/", frozenset(), ()),
        ]
        # (a) optional works for an exact route as well as a prefix.
        optional_exact = {"y.Absent": Allow("Only with a flag.", frozenset({"y/"}), optional=True)}
        self.assertEqual(stale_allowlist_entries(optional_exact, points), [])
        self.assertEqual(
            stale_allowlist_entries({"y.Absent": Allow("r", frozenset({"y/"}))}, points), ["y.Absent @ y/"]
        )
        # (b) a method-keyed entry for a method that already applies both gates is needless.
        self.assertEqual(
            needless_allowlist_entries({"x.View:GET": Allow("r", frozenset({"x/"}))}, points), ["x.View:GET"]
        )
        self.assertEqual(needless_allowlist_entries({"x.View:POST": Allow("r", frozenset({"x/"}))}, points), [])
        self.assertEqual(needless_allowlist_entries({"x.View": Allow("r", frozenset({"x/"}))}, points), [])
        # (c) an absent optional entry is not needless.
        self.assertEqual(needless_allowlist_entries(optional_exact, points), [])

    def test_non_drf_allowlist_has_no_stale_entries(self):
        stale = stale_allowlist_entries(EFFECTIVE_NON_DRF_ALLOWLIST, self.non_drf_points)
        self.assertEqual(stale, [], "NON_DRF_ALLOWLIST names view/route pairs no URL routes to; remove them.")

    def test_django_admin_site_views_are_recognized(self):
        """Guard the admin carve-out: it must find the real admin site's views."""
        admin_routes = [p.route for p in self.non_drf_points if p.django_admin]
        self.assertTrue(any(r == "admin/" for r in admin_routes), admin_routes[:5])
        self.assertTrue(all(r.startswith("admin/") for r in admin_routes), admin_routes)

    def test_permission_classes_delegate_to_the_shared_gates(self):
        self.assertIs(MustNotHavePendingPasswordChange.gate, authorization.PENDING_PASSWORD_CHANGE)
        self.assertIs(MustNotHavePendingUsernameChange.gate, authorization.PENDING_USERNAME_CHANGE)
        self.assertEqual(MustNotHavePendingPasswordChange.message, PENDING_PASSWORD_CHANGE.message)
        self.assertEqual(MustNotHavePendingUsernameChange.code, authorization.PENDING_USERNAME_CHANGE.code)

    def test_default_permission_classes_carry_the_gates(self):
        defaults = settings.REST_FRAMEWORK["DEFAULT_PERMISSION_CLASSES"]
        self.assertIn("visiban.permissions.MustNotHavePendingPasswordChange", defaults)
        self.assertIn("visiban.permissions.MustNotHavePendingUsernameChange", defaults)

    # -- Negative tests: the checker must catch a view that skips the gates.

    def test_negative_a_view_that_drops_the_gates_is_reported(self):
        points = rest_entry_points_for_callback(_UngatedView.as_view(), "synthetic/ungated/")
        failures = rest_violations(points, {})
        self.assertTrue(failures)
        self.assertTrue(all("_UngatedView" in f for f in failures))

    def test_negative_or_composition_does_not_count_as_gated(self):
        points = rest_entry_points_for_callback(_OrGatedView.as_view(), "synthetic/or/")
        self.assertTrue(rest_violations(points, {}))

    def test_negative_a_viewset_action_that_drops_the_gates_is_reported(self):
        from rest_framework import viewsets

        class _UngatedViewSet(viewsets.ViewSet):
            def get_permissions(self):
                if self.action == "list":
                    return [IsAuthenticated()]
                return super().get_permissions()

            def list(self, request):  # pragma: no cover - never dispatched
                return None

            def create(self, request):  # pragma: no cover - never dispatched
                return None

        callback = _UngatedViewSet.as_view({"get": "list", "post": "create"})
        failures = rest_violations(rest_entry_points_for_callback(callback, "synthetic/vs/"), {})
        self.assertEqual(len(failures), 1, failures)
        self.assertIn(" GET ", failures[0])

    def test_negative_an_unknown_authenticator_is_reported(self):
        from rest_framework.authentication import BasicAuthentication

        class _BasicAuthView(APIView):
            authentication_classes = [BasicAuthentication]

            def get(self, request):  # pragma: no cover - never dispatched
                return None

        failures = rest_violations(rest_entry_points_for_callback(_BasicAuthView.as_view(), "x/"), {})
        self.assertTrue(any("BasicAuthentication" in f for f in failures), failures)

    def test_positive_the_default_chain_passes(self):
        points = rest_entry_points_for_callback(_GatedView.as_view(), "synthetic/gated/")
        self.assertEqual(rest_violations(points, {}), [])

    def test_negative_an_unlisted_non_drf_view_is_reported(self):
        def plain_view(request):  # pragma: no cover - never dispatched
            return None

        point = NonDrfEntryPoint(_dotted(plain_view), "synthetic/plain/")
        self.assertTrue(non_drf_violations([point]))

    def test_negative_an_allowlisted_view_at_a_new_route_is_reported(self):
        """Allowlist entries are pinned to routes, not just view classes."""
        rest_point = RestEntryPoint(
            "accounts.views.CurrentUserView", "GET", "api/v1/new-mount/", frozenset(), (SessionAuthentication,)
        )
        self.assertTrue(rest_violations([rest_point], EFFECTIVE_REST_ALLOWLIST))
        redirect = NonDrfEntryPoint("django.views.generic.base.RedirectView", "api/v1/new-redirect/")
        self.assertTrue(non_drf_violations([redirect]))
        future_allauth = NonDrfEntryPoint("allauth.headless.account.views.SessionView", "accounts/headless/")
        self.assertTrue(non_drf_violations([future_allauth]))

    def test_negative_a_view_under_a_namespace_named_admin_is_not_the_admin_site(self):
        def lookalike(request):  # pragma: no cover - never dispatched
            return None

        self.assertFalse(_served_by_django_admin_site(lookalike))
        point = NonDrfEntryPoint(
            _dotted(lookalike), "admin/plugin/", _served_by_django_admin_site(lookalike)
        )
        self.assertTrue(non_drf_violations([point]))

    def test_negative_a_stale_allowlist_route_is_reported(self):
        allow = {"accounts.views.CurrentUserView": Allow("x", frozenset({"api/v1/gone/"}))}
        self.assertEqual(
            stale_allowlist_entries(allow, self.rest_points), ["accounts.views.CurrentUserView @ api/v1/gone/"]
        )


#: Top-level URL segments that are not session-based HTML surfaces, so the
#: forced-change middleware (``visiban.middleware.PendingAccountActionMiddleware``)
#: need not cover them. Every other top-level segment must be one of its gated
#: prefixes: a non-DRF view runs no DRF permission class, so for a session HTML
#: page that middleware is the only place registry Rule 1 is applied (#1551).
NOT_SESSION_HTML: dict[str, str] = {
    "api": "REST: DRF views carrying the shared gates (checked above); the only non-DRF view is a static template.",
    "media": "ServeMediaView, a DRF view checked above.",
}


def merge_session_html_lists(module):
    """``(not_session_html, declared_extra_prefixes)`` with *module*'s additions.

    Same contract as ``merge_allowlists``: additive only, a reason is required,
    and an entry that redefines an OSS one is an error.
    """
    not_session_html = dict(NOT_SESSION_HTML)
    if module is None:
        return not_session_html, ()
    for segment, reason in (getattr(module, "NOT_SESSION_HTML", None) or {}).items():
        if segment in not_session_html:
            raise ValueError(f"{module.__name__}.NOT_SESSION_HTML redefines OSS entry {segment!r}")
        if not str(reason or "").strip():
            raise ValueError(f"NOT_SESSION_HTML entry {segment!r} has no reason")
        if not segment or "/" in segment:
            raise ValueError(f"NOT_SESSION_HTML entry {segment!r} is not a single path segment")
        not_session_html[segment] = reason
    declared = tuple(getattr(module, "PENDING_ACTION_EXTRA_GATED_PREFIXES", ()) or ())
    return not_session_html, declared


EFFECTIVE_NOT_SESSION_HTML, DECLARED_EXTRA_GATED_PREFIXES = merge_session_html_lists(load_extension_allowlists())


def _top_segment(route: str) -> str:
    return route.lstrip("^").split("/", 1)[0]


def pending_action_coverage_violations(
    rest_points, non_drf_points, gated_prefixes, not_session_html=None
) -> list[str]:
    """Routes whose top-level segment neither the middleware nor NOT_SESSION_HTML covers."""
    not_session_html = EFFECTIVE_NOT_SESSION_HTML if not_session_html is None else not_session_html
    gated = {p.strip("/") for p in gated_prefixes}
    failures = []
    for point in [*rest_points, *non_drf_points]:
        segment = _top_segment(point.route)
        if segment in gated or segment in not_session_html:
            continue
        failures.append(
            f"{point.key} ({point.route}): top-level segment {segment!r} is not gated by "
            "PendingAccountActionMiddleware. Add it to PENDING_ACTION_GATED_PREFIXES, or to "
            "NOT_SESSION_HTML with a reason if it serves no session HTML."
        )
    return sorted(set(failures))


class PendingActionMiddlewareCoverageTests(SimpleTestCase):
    """Each top-level path segment with a route is gated by the forced-change middleware or recorded (#1551)."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.rest_points, cls.non_drf_points = discover_http_entry_points()

    def test_every_top_level_prefix_is_gated_or_recorded(self):
        from visiban.middleware import pending_action_gated_prefixes

        failures = pending_action_coverage_violations(
            self.rest_points, self.non_drf_points, pending_action_gated_prefixes()
        )
        self.assertEqual(failures, [], "\n".join(failures))

    def test_gated_prefixes_and_recorded_segments_are_routed(self):
        """Neither list may name a segment no URL routes to."""
        from visiban.middleware import PENDING_ACTION_GATED_PREFIXES

        segments = {_top_segment(p.route) for p in [*self.rest_points, *self.non_drf_points]}
        for prefix in PENDING_ACTION_GATED_PREFIXES:
            self.assertIn(prefix.strip("/"), segments)
        for segment in EFFECTIVE_NOT_SESSION_HTML:
            self.assertIn(segment, segments)

    def test_declared_extension_prefixes_are_enforced(self):
        """An extension's declared session prefixes must be in the setting the middleware reads."""
        from visiban.middleware import pending_action_gated_prefixes

        effective = set(pending_action_gated_prefixes())
        missing = [p for p in DECLARED_EXTRA_GATED_PREFIXES if p not in effective]
        self.assertEqual(missing, [], "Add these to settings.PENDING_ACTION_EXTRA_GATED_PREFIXES.")

    @override_settings(PENDING_ACTION_EXTRA_GATED_PREFIXES=("/sso/",))
    def test_an_extra_prefix_from_settings_counts_as_gated(self):
        from visiban.middleware import pending_action_gated_prefixes

        point = NonDrfEntryPoint("x.SsoView", "sso/start/")
        self.assertEqual(
            pending_action_coverage_violations([], [point], pending_action_gated_prefixes()), []
        )

    def test_extension_session_html_lists_are_merged_and_validated(self):
        import types

        module = types.SimpleNamespace(
            __name__="ext",
            NOT_SESSION_HTML={"scim": "SCIM: DRF views."},
            PENDING_ACTION_EXTRA_GATED_PREFIXES=("/saml/",),
        )
        merged, declared = merge_session_html_lists(module)
        self.assertIn("scim", merged)
        self.assertIn("api", merged)
        self.assertEqual(declared, ("/saml/",))
        self.assertEqual(merge_session_html_lists(None), (dict(NOT_SESSION_HTML), ()))
        for bad in ({"api": "x"}, {"scim": ""}, {"a/b": "x"}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                merge_session_html_lists(types.SimpleNamespace(__name__="ext", NOT_SESSION_HTML=bad))

    def test_the_middleware_is_installed(self):
        self.assertIn("visiban.middleware.PendingAccountActionMiddleware", settings.MIDDLEWARE)
        auth = settings.MIDDLEWARE.index("django.contrib.auth.middleware.AuthenticationMiddleware")
        gate = settings.MIDDLEWARE.index("visiban.middleware.PendingAccountActionMiddleware")
        self.assertGreater(gate, auth)

    def test_negative_an_ungated_session_prefix_is_reported(self):
        point = NonDrfEntryPoint("x.SomeHtmlView", "portal/settings/")
        failures = pending_action_coverage_violations([], [point], ("/accounts/", "/admin/"))
        self.assertEqual(len(failures), 1)
        self.assertIn("portal", failures[0])

    def test_positive_a_gated_prefix_passes(self):
        points = [NonDrfEntryPoint("x.View", "^accounts/x/$"), NonDrfEntryPoint("y.View", "admin/y/")]
        self.assertEqual(pending_action_coverage_violations([], points, ("/accounts/", "/admin/")), [])


# ---------------------------------------------------------------------------
# Forced-change decision per session route (#1561)
# ---------------------------------------------------------------------------

GATED = "gated"


def _exempt(reason: str) -> str:
    return f"exempt: {reason}"


_SSO = "SSO sign-in round trip; process=connect is refused for an inactive user or one with a pending change by SocialRegistrationAdapter.pre_social_login."
_ANON = "reachable signed out with the same effect, so a pending session gains nothing."

#: The forced-change decision for every route under the middleware's gated
#: prefixes that is not served by ``django.contrib.admin.site`` itself, keyed
#: by route as discovered. ``gated``: a pending user is redirected (GET/HEAD)
#: or refused (other methods). ``exempt: <reason>``: the middleware lets the
#: request through, because the resolved view is in
#: ``visiban.middleware.pending_action_exempt_views()``. A route that another
#: pattern shadows takes the decision of the view that actually serves its
#: path. Django admin site views are ``gated`` by rule (see
#: ``FORCED_CHANGE_ADMIN_SITE_EXEMPT``), so a newly registered ModelAdmin is
#: covered without an entry, and each of its routes is still exercised below.
FORCED_CHANGE_ROUTE_DECISIONS: dict[str, str] = {
    # Project overrides registered ahead of the allauth include.
    "admin/password_change/": GATED,
    "admin/password_change/done/": GATED,
    r"^accounts/confirm-email/(?P<key>[\w:\-]{1,200})/$": _exempt(
        "email confirmation link; redirects to the SPA with the key and changes nothing"
    ),
    "accounts/email/": GATED,
    r"^accounts/3rdparty/signup/$": GATED,
    "accounts/signup/": GATED,
    "accounts/password/change/": GATED,
    "accounts/password/set/": GATED,
    # allauth account views.
    "accounts/login/": GATED,
    "accounts/logout/": _exempt("ends the session; logging out grants nothing"),
    "accounts/inactive/": _exempt("static page; " + _ANON),
    "accounts/reauthenticate/": GATED,
    "accounts/reauthenticate/code/": GATED,
    "accounts/reauthenticate/code/confirm/": GATED,
    "accounts/confirm-email/": GATED,
    r"accounts/^confirm-email/(?P<key>[-:\w]+)/$": _exempt(
        "shadowed by the project's confirm-email redirect above"
    ),
    "accounts/login/code/confirm/": GATED,
    "accounts/password/reset/": _exempt("requests a reset email; " + _ANON),
    "accounts/password/reset/done/": _exempt("static page; " + _ANON),
    r"accounts/^password/reset/key/(?P<uidb36>[0-9A-Za-z]+)-(?P<key>.+)/$": _exempt(
        "the emailed key is the credential; a completed reset clears the forced password change; " + _ANON
    ),
    r"^accounts/password/reset/key/(?P<uidb36>[0-9A-Za-z]{1,20})-(?P<key>[\w\-]{1,200})/$": _exempt(
        "the project's redirect to the SPA reset page (#1554); " + _ANON
    ),
    r"^accounts/password/reset/key/.+/$": _exempt(
        "the project's redirect to the SPA forgot-password page (#1554); " + _ANON
    ),
    "accounts/password/reset/key/done/": _exempt("static page; " + _ANON),
    # allauth social views.
    "accounts/3rdparty/": GATED,
    "accounts/3rdparty/login/cancelled/": _exempt("static page; " + _ANON),
    "accounts/3rdparty/login/error/": _exempt("static page; " + _ANON),
    "accounts/3rdparty/signup/": GATED,
    "accounts/social/connections/": GATED,
    "accounts/social/login/cancelled/": GATED,
    "accounts/social/login/error/": GATED,
    "accounts/social/signup/": GATED,
    "accounts/google/login/": _exempt(_SSO),
    "accounts/google/login/callback/": _exempt(_SSO),
    "accounts/google/login/token/": GATED,
    "accounts/github/login/": _exempt(_SSO),
    "accounts/github/login/callback/": _exempt(_SSO),
    "accounts/gitlab/login/": _exempt(_SSO),
    "accounts/gitlab/login/callback/": _exempt(_SSO),
    # Installed only when the OIDC env vars are set.
    r"accounts/oidc/^(?P<provider_id>[^/]+)/login/": _exempt(_SSO),
    r"accounts/oidc/^(?P<provider_id>[^/]+)/login/callback/": _exempt(_SSO),
    r"accounts/oidc/^(?P<provider_id>[^/]+)/logout/": GATED,
    r"accounts/oidc/^(?P<provider_id>[^/]+)/logout/callback/": GATED,
    r"accounts/oidc/^(?P<provider_id>[^/]+)/logout/backchannel/": GATED,
}

#: Routes in the table that exist only under some configurations.
FORCED_CHANGE_OPTIONAL_ROUTES = frozenset({
    r"accounts/oidc/^(?P<provider_id>[^/]+)/login/",
    r"accounts/oidc/^(?P<provider_id>[^/]+)/login/callback/",
    r"accounts/oidc/^(?P<provider_id>[^/]+)/logout/",
    r"accounts/oidc/^(?P<provider_id>[^/]+)/logout/callback/",
    r"accounts/oidc/^(?P<provider_id>[^/]+)/logout/backchannel/",
})

#: Django admin site views exempt from the gate, by route.
FORCED_CHANGE_ADMIN_SITE_EXEMPT: dict[str, str] = {
    "admin/logout/": "ends the session; logging out grants nothing",
}


def merge_forced_change_decisions(module):
    """OSS decisions plus *module*'s ``FORCED_CHANGE_ROUTE_DECISIONS`` (additive only)."""
    decisions = dict(FORCED_CHANGE_ROUTE_DECISIONS)
    if module is None:
        return decisions
    for route, decision in (getattr(module, "FORCED_CHANGE_ROUTE_DECISIONS", None) or {}).items():
        if route in decisions:
            raise ValueError(f"{module.__name__}.FORCED_CHANGE_ROUTE_DECISIONS redefines OSS entry {route!r}")
        if not _is_valid_decision(decision):
            raise ValueError(f"FORCED_CHANGE_ROUTE_DECISIONS entry {route!r} must be 'gated' or 'exempt: <reason>'")
        decisions[route] = decision
    return decisions


def _is_valid_decision(decision) -> bool:
    if decision == GATED:
        return True
    return isinstance(decision, str) and decision.startswith("exempt: ") and bool(decision[8:].strip())


EFFECTIVE_FORCED_CHANGE_DECISIONS = merge_forced_change_decisions(load_extension_allowlists())


def _group_body(pattern: str, start: int) -> int:
    """Index just past the group that opens at *start* (balanced parentheses)."""
    depth, i = 0, start
    while i < len(pattern):
        ch = pattern[i]
        if ch == "\\":
            i += 2
            continue
        if ch == "[":
            close = pattern.index("]", i + 1)
            i = close + 1
            continue
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    raise ValueError(f"unbalanced group in {pattern!r}")


def _group_sample(inner: str) -> str:
    import re

    candidates = ["1", "abc", "1-x", inner.split("|", 1)[0]]
    for candidate in candidates:
        try:
            if re.fullmatch(inner, candidate):
                return candidate
        except re.error:
            break
    raise ValueError(f"no sample value for group {inner!r}")


def sample_path(route: str) -> str:
    """A concrete request path for a discovered route string.

    Converters (``<int:pk>``, ``<path:object_id>``) become ``1``; a named
    regex group becomes the first of a few candidates its pattern accepts.
    """
    import re

    route = re.sub(r"(?<!\?P)<(?:\w+:)?\w+>", "1", route)
    out, i = [], 0
    while i < len(route):
        if route.startswith("(?P<", i):
            end = _group_body(route, i)
            inner = route[route.index(">", i) + 1:end - 1]
            out.append(_group_sample(inner))
            i = end
            continue
        if route[i] in "^$":
            i += 1
            continue
        if route[i] == "\\":
            out.append(route[i + 1])
            i += 2
            continue
        out.append(route[i])
        i += 1
    return "/" + "".join(out)


def session_route_points(rest_points, non_drf_points, gated_prefixes):
    """``{route: NonDrfEntryPoint-like}`` for every discovered route under a gated prefix."""
    routes = {}
    for point in [*rest_points, *non_drf_points]:
        path = "/" + point.route.lstrip("^")
        if not path.startswith(tuple(gated_prefixes)):
            continue
        routes.setdefault(point.route, point)
        if getattr(point, "django_admin", False):
            routes[point.route] = point
    return routes


def route_decision(point, decisions) -> str | None:
    if point.route in decisions:
        return decisions[point.route]
    if getattr(point, "django_admin", False):
        reason = FORCED_CHANGE_ADMIN_SITE_EXEMPT.get(point.route)
        return _exempt(reason) if reason else GATED
    return None


def forced_change_decision_violations(routes, decisions, behaves) -> list[str]:
    """Routes with no decision, or whose middleware behavior differs from it.

    *behaves* maps a request path to ``"gated"`` or ``"exempt"`` as the
    middleware actually answers it.
    """
    failures = []
    for route, point in sorted(routes.items()):
        decision = route_decision(point, decisions)
        if decision is None:
            failures.append(
                f"{point.key} ({route}) is under a forced-change gated prefix and has no decision. Add it to "
                "FORCED_CHANGE_ROUTE_DECISIONS as 'gated' or 'exempt: <reason>' (an exemption also needs "
                "its view in visiban.middleware.PENDING_ACTION_EXEMPT_VIEWS)."
            )
            continue
        try:
            path = sample_path(route)
        except ValueError as exc:
            failures.append(f"{route}: cannot build a sample path ({exc})")
            continue
        actual = behaves(path)
        expected = GATED if decision == GATED else "exempt"
        if actual != expected:
            failures.append(f"{route} ({path}): decision is {expected!r} but the middleware answers {actual!r}")
    return failures


def stale_forced_change_decisions(routes, decisions) -> list[str]:
    return sorted(
        route for route in decisions
        if route not in routes and route not in FORCED_CHANGE_OPTIONAL_ROUTES
    ) + sorted(route for route in FORCED_CHANGE_ADMIN_SITE_EXEMPT if route not in routes)


@override_settings(FRONTEND_URL="https://app.example.test")
class ForcedChangeRouteDecisionTests(SimpleTestCase):
    """Every session route under /accounts/ and /admin/ has a forced-change decision the middleware keeps (#1561)."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        from visiban.middleware import pending_action_gated_prefixes

        rest, non_drf = discover_http_entry_points()
        cls.routes = session_route_points(rest, non_drf, pending_action_gated_prefixes())

    @staticmethod
    def _answer(path, flags, method="GET"):
        from django.http import HttpResponse
        from django.test import RequestFactory

        from visiban.middleware import PendingAccountActionMiddleware

        request = RequestFactory().generic(method, path)
        request.user = User(username="pending", **flags)
        return PendingAccountActionMiddleware(lambda r: HttpResponse("view ran"))(request)

    def _behaves(self, flags):
        def behaves(path):
            response = self._answer(path, flags)
            if response.status_code == 302 and response["Location"] == "https://app.example.test":
                post = self._answer(path, flags, "POST")
                return GATED if post.status_code == 403 else f"redirected GET but POST answered {post.status_code}"
            if response.content == b"view ran":
                return "exempt"
            return f"unexpected {response.status_code}"
        return behaves

    def test_every_session_route_has_a_decision_the_middleware_keeps_for_each_flag(self):
        self.assertTrue(any(getattr(p, "django_admin", False) for p in self.routes.values()))
        for flags in ({"must_change_password": True}, {"must_change_username": True}):
            with self.subTest(flags=flags):
                failures = forced_change_decision_violations(
                    self.routes, EFFECTIVE_FORCED_CHANGE_DECISIONS, self._behaves(flags)
                )
                self.assertEqual(failures, [], "\n".join(failures))

    def test_admin_site_views_are_not_skipped(self):
        """Each admin route is exercised (302 to the SPA), not waved through as staff-only."""
        admin_routes = [r for r, p in self.routes.items() if getattr(p, "django_admin", False)]
        self.assertIn("admin/", admin_routes)
        self.assertTrue(any("<path:object_id>/change/" in r for r in admin_routes), admin_routes[:5])
        behaves = self._behaves({"must_change_password": True})
        for route in admin_routes:
            if route in FORCED_CHANGE_ADMIN_SITE_EXEMPT:
                continue
            with self.subTest(route=route):
                self.assertEqual(behaves(sample_path(route)), GATED)

    def test_no_stale_decisions(self):
        stale = stale_forced_change_decisions(self.routes, EFFECTIVE_FORCED_CHANGE_DECISIONS)
        self.assertEqual(stale, [], "These decisions name routes nothing routes to; remove them.")

    def test_every_exempt_view_name_is_routed_or_a_provider_name(self):
        """PENDING_ACTION_EXEMPT_VIEWS lists no view that no longer exists."""
        from django.urls import resolve

        from visiban.middleware import PENDING_ACTION_EXEMPT_VIEWS

        routed = set()
        for route in self.routes:
            try:
                routed.add(resolve(sample_path(route)).view_name)
            except Exception:  # noqa: BLE001 — unresolvable samples are reported by the decision test
                continue
        optional = {"openid_connect_login", "openid_connect_callback"}
        self.assertEqual(sorted(PENDING_ACTION_EXEMPT_VIEWS - routed - optional), [])

    def test_sample_paths(self):
        self.assertEqual(sample_path("admin/auth/group/<path:object_id>/change/"), "/admin/auth/group/1/change/")
        self.assertEqual(
            sample_path(r"accounts/^password/reset/key/(?P<uidb36>[0-9A-Za-z]+)-(?P<key>.+)/$"),
            "/accounts/password/reset/key/1-1/",
        )
        self.assertEqual(sample_path(r"admin/^(?P<app_label>auth|sites)/$"), "/admin/auth/")
        self.assertEqual(sample_path(r"^accounts/confirm-email/(?P<key>[\w:\-]{1,200})/$"), "/accounts/confirm-email/1/")

    def test_negative_an_undecided_route_is_reported(self):
        point = NonDrfEntryPoint("x.NewAllauthView", "accounts/new/")
        failures = forced_change_decision_violations({"accounts/new/": point}, {}, lambda path: GATED)
        self.assertEqual(len(failures), 1)
        self.assertIn("no decision", failures[0])

    def test_negative_a_decision_the_middleware_does_not_keep_is_reported(self):
        point = NonDrfEntryPoint("x.View", "accounts/email/")
        failures = forced_change_decision_violations(
            {"accounts/email/": point}, {"accounts/email/": _exempt("wrong")}, self._behaves({"must_change_password": True})
        )
        self.assertEqual(len(failures), 1)
        self.assertIn("'exempt'", failures[0])

    def test_negative_a_stale_decision_is_reported(self):
        self.assertEqual(stale_forced_change_decisions({}, {"accounts/gone/": GATED})[:1], ["accounts/gone/"])

    def test_extension_decisions_are_merged_and_validated(self):
        import types

        module = types.SimpleNamespace(
            __name__="ext", FORCED_CHANGE_ROUTE_DECISIONS={"accounts/saml/<org>/acs/": _exempt("SAML ACS")}
        )
        self.assertIn("accounts/saml/<org>/acs/", merge_forced_change_decisions(module))
        for bad in ({"accounts/email/": GATED}, {"x/": "exempt"}, {"x/": "exempt:   "}, {"x/": "open"}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                merge_forced_change_decisions(types.SimpleNamespace(__name__="ext", FORCED_CHANGE_ROUTE_DECISIONS=bad))


class ExtensionAllowlistTests(SimpleTestCase):
    """The extension-point hook: an optional module adds allowlist entries."""

    def _fake_module(self, name, **attrs):
        import sys
        import types

        module = types.ModuleType(name)
        for key, value in attrs.items():
            setattr(module, key, value)
        patcher = mock.patch.dict(sys.modules, {name: module})
        patcher.start()
        self.addCleanup(patcher.stop)
        return module

    def test_absent_module_leaves_the_oss_lists(self):
        self.assertIsNone(load_extension_allowlists("visiban_no_such_pkg_1517.allowlist"))
        rest, non_drf, auth = merge_allowlists(None)
        self.assertEqual(rest, REST_GATE_ALLOWLIST)
        self.assertEqual(non_drf, NON_DRF_ALLOWLIST)
        self.assertEqual(auth, ACTIVE_CHECKING_AUTHENTICATORS)

    def test_module_entries_are_merged_in_either_shape(self):
        from rest_framework.authentication import BasicAuthentication

        name = "fake_extension_1517"
        module = self._fake_module(
            name,
            REST_GATE_ALLOWLIST={
                "ext.views.PublicView": {"reason": "Public: extension health.", "routes": ["api/ext/health/"]},
            },
            NON_DRF_ALLOWLIST={"ext.views.Page": _allow("Static page.", "ext/page/")},
            ACTIVE_CHECKING_AUTHENTICATORS=(BasicAuthentication,),
        )
        self.assertIs(load_extension_allowlists(name), module)
        rest, non_drf, auth = merge_allowlists(module)
        self.assertTrue(rest["ext.views.PublicView"].covers("api/ext/health/"))
        self.assertIn("ext.views.Page", non_drf)
        self.assertIn(BasicAuthentication, auth)
        self.assertIn("accounts.views.CurrentUserView", rest)
        # The stale-entry check applies to merged entries like OSS ones.
        self.assertIn("ext.views.PublicView @ api/ext/health/", stale_allowlist_entries(rest, []))
        point = RestEntryPoint("ext.views.PublicView", "GET", "api/ext/health/", frozenset(), (BasicAuthentication,))
        self.assertEqual(rest_violations([point], rest, auth), [])

    def test_module_cannot_override_an_oss_entry(self):
        module = self._fake_module(
            "fake_extension_override_1517",
            REST_GATE_ALLOWLIST={"accounts.views.CurrentUserView": {"reason": "x", "routes": ["y/"]}},
        )
        with self.assertRaises(ValueError):
            merge_allowlists(module)

    def test_oss_entries_pass_the_same_validation(self):
        for allowlist in (REST_GATE_ALLOWLIST, NON_DRF_ALLOWLIST):
            for key, entry in allowlist.items():
                validate_allow(key, entry)
        for cls in ACTIVE_CHECKING_AUTHENTICATORS:
            validate_authenticator(cls)

    def test_refuses_an_entry_without_a_reason(self):
        module = self._fake_module(
            "fake_extension_noreason_1517",
            NON_DRF_ALLOWLIST={"ext.views.Page": {"reason": "  ", "routes": ["ext/page/"]}},
        )
        with self.assertRaisesRegex(ValueError, "no reason"):
            merge_allowlists(module)

    def test_refuses_a_catch_all_route(self):
        for route in ("*", "/*"):
            module = self._fake_module(
                f"fake_extension_star_1517_{len(route)}",
                REST_GATE_ALLOWLIST={"ext.views.Any": {"reason": "x", "routes": [route]}},
            )
            with self.assertRaisesRegex(ValueError, "catch-all"):
                merge_allowlists(module)
        # A prefix wildcard is fine.
        validate_allow("ext.views.Prefix", _allow("x", "api/ext/*"))

    def test_refuses_an_entry_without_routes(self):
        with self.assertRaisesRegex(ValueError, "no routes"):
            validate_allow("ext.views.None", Allow("x", frozenset()))

    def test_refuses_the_base_authenticator_and_non_classes(self):
        from rest_framework.authentication import BaseAuthentication

        class _Abstract(BaseAuthentication):
            pass

        for bad in (BaseAuthentication, object, _Abstract, "rest_framework.authentication.BasicAuthentication"):
            module = self._fake_module(f"fake_extension_auth_1517_{id(bad)}", ACTIVE_CHECKING_AUTHENTICATORS=(bad,))
            with self.assertRaises(ValueError, msg=repr(bad)):
                merge_allowlists(module)

    def test_a_broken_module_is_an_error_not_an_absence(self):
        """A missing dependency *inside* the module must not read as "not installed"."""
        with mock.patch.object(
            importlib, "import_module", side_effect=ModuleNotFoundError("dep", name="some_missing_dependency")
        ):
            with self.assertRaises(ModuleNotFoundError):
                load_extension_allowlists("fake_extension_broken_1517")


# ---------------------------------------------------------------------------
# WebSocket consumers
# ---------------------------------------------------------------------------


def _router_routes(router):
    for route in router.routes:
        callback = route.callback
        if isinstance(callback, URLRouter):
            yield from _router_routes(callback)
        else:
            yield route


def discover_routed_consumers():
    """``(route, consumer_class, app)`` for every consumer the ASGI app routes.

    Walks ``visiban.asgi.application``'s websocket branch through its
    middleware (``.inner``) to the URLRouter, so the enterprise extension
    point's patterns are included when the enterprise package is installed.
    """
    from visiban import asgi

    node = asgi.application.application_mapping["websocket"]
    while not isinstance(node, URLRouter):
        node = node.inner
    found = []
    for route in _router_routes(node):
        found.append((route, route.callback.consumer_class, route.callback))
    return found


class _SpyDenied(Exception):
    pass


def handshake_consults_shared_gates(app, route_kwargs) -> tuple[bool, str]:
    """Open a socket to *app* with an authenticated, credential-bound user while
    ``visiban.authorization`` is replaced by a spy that refuses everyone.

    Compliant: the spy saw the scope user and the socket was not admitted. A
    refusal may close before accept or, as the routed consumers do since
    #2145, accept and close at once (``ws_helpers.handshake`` reads both as a
    refusal); an accept followed by a frame, or no close at all, is an
    admission. A handshake that raises is not compliant either: a crash is
    not a refusal.
    The spy refuses, so a compliant consumer closes before any database
    lookup; a consumer that skips the shared check reaches the database
    instead, which this SimpleTestCase forbids, and is reported.
    """
    from accounts.ws_auth import WS_CREDENTIAL_SCOPE_KEY

    user = User(pk=987654, username="entry-point-probe-1517")
    seen = []

    def spy(candidate, exempt):
        seen.append((candidate, frozenset(exempt)))
        return PENDING_PASSWORD_CHANGE

    async def injected(scope, receive, send):
        scope = {
            **scope,
            "user": user,
            WS_CREDENTIAL_SCOPE_KEY: {"kind": "session", "ref": "probe", "auth_hash": "probe"},
            "url_route": {"args": (), "kwargs": route_kwargs},
        }
        return await app(scope, receive, send)

    async def run():
        communicator = WebsocketCommunicator(injected, "/ws/probe/")
        try:
            connected, _ = await handshake(communicator)
            if connected:
                await communicator.disconnect()
        except Exception as exc:  # noqa: BLE001 — any crash means the gate did not decide
            return None, f"{type(exc).__name__}"
        return connected, None

    # Channels runs close_old_connections() before every handler, and again in
    # websocket_disconnect (imported separately there, so both names are
    # patched). That is connection housekeeping, not the consumer's own access
    # check, and with database access blocked it would fail every probe for
    # reasons unrelated to the gate, so it is stubbed out for the probe only.
    with mock.patch.object(authorization, "_evaluate_account_gates", spy), mock.patch(
        "channels.consumer.aclose_old_connections", mock.AsyncMock()
    ), mock.patch("channels.generic.websocket.aclose_old_connections", mock.AsyncMock()):
        connected, error = asyncio.run(run())
    calls = [exempt for candidate, exempt in seen if candidate is user]
    if not calls:
        return False, f"handshake never consulted visiban.authorization (outcome: {error or connected})"
    # The handshake has no forced-change exempt flow, so it must apply every
    # gate: a call that exempts one is as good as not asking.
    exempted = sorted({gate.name for exempt in calls for gate in exempt})
    if exempted:
        return False, f"handshake exempted shared gates {exempted}"
    if connected:
        return False, "handshake accepted a user the shared gates refused"
    if error:
        return False, f"handshake raised {error} instead of refusing"
    return True, ""


def _called_names_in_tree(tree) -> set[str]:
    """Names called anywhere in *tree*: ``f()`` gives ``f``, ``m.f()`` gives ``f``."""
    names = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            func = node.func
            if isinstance(func, ast.Name):
                names.add(func.id)
            elif isinstance(func, ast.Attribute):
                names.add(func.attr)
    return names


def _called_names(obj) -> set[str]:
    """Names *obj*'s own source calls (a class, function or method).

    Parsed with ``ast``, so a name appearing only in a comment, a docstring or
    an import does not count. An object without source calls nothing.
    """
    try:
        tree = ast.parse(textwrap.dedent(inspect.getsource(obj)))
    except (OSError, TypeError):  # no source available: cannot prove the call
        return set()
    return _called_names_in_tree(tree)


def _calls_name(obj, name: str) -> bool:
    return name in _called_names(obj)


def recheck_uses_live_user_loader(consumer_class) -> bool:
    """The periodic re-check must call ``load_live_ws_user``, which applies the
    shared gates to a freshly loaded row (Rule 2). Inherited re-checks count:
    every project class in the MRO is searched, Channels' own classes are not.
    """
    return any(
        _calls_name(klass, "load_live_ws_user")
        for klass in consumer_class.__mro__
        if not klass.__module__.startswith(("channels.", "builtins"))
    )


class _UngatedConsumer(AsyncWebsocketConsumer):
    """A consumer that authenticates but never asks the shared gates."""

    async def connect(self):
        if not self.scope["user"].is_authenticated:
            await self.close(code=4001)
            return
        await self.accept()


class _CommentOnlyConsumer(AsyncWebsocketConsumer):
    """Mentions the loader only in prose: load_live_ws_user."""

    async def connect(self):
        # The re-check would call load_live_ws_user(self.scope) here, but does not.
        await self.accept()


class _ExemptingConsumer(AsyncWebsocketConsumer):
    """Calls the shared function but exempts every gate."""

    async def connect(self):
        if not authorize_account(self.scope["user"], exempt=ACCOUNT_GATES):
            await self.close(code=4003)
            return
        await self.accept()


class _GatedConsumer(AsyncWebsocketConsumer):
    async def connect(self):
        if not authorize_account(self.scope["user"]):
            await self.close(code=4003)
            return
        await self.accept()


class _GatedAcceptThenCloseConsumer(AsyncWebsocketConsumer):
    """Refuses the way the routed consumers do since #2145: accept, then close."""

    async def connect(self):
        if not authorize_account(self.scope["user"]):
            await refuse_handshake(self, 4003)
            return
        await self.accept()


class _CrashesAfterTheGateConsumer(AsyncWebsocketConsumer):
    """Asks the shared gates, then raises instead of refusing."""

    async def connect(self):
        authorize_account(self.scope["user"])
        raise ValueError("bug")


class _IgnoresTheGateConsumer(AsyncWebsocketConsumer):
    """Asks the shared gates, ignores the answer, accepts and sends a frame."""

    async def connect(self):
        authorize_account(self.scope["user"])
        await self.accept()
        await self.send(text_data='{"event": "board.updated", "data": {}}')


class ConsumerEntryPointTests(SimpleTestCase):
    def test_discovery_finds_both_consumers(self):
        names = {cls.__name__ for _, cls, _ in discover_routed_consumers()}
        self.assertTrue({"BoardConsumer", "GroupConsumer"} <= names, names)

    def test_every_routed_consumer_handshake_uses_the_shared_gates(self):
        failures = []
        for route, consumer_class, app in discover_routed_consumers():
            kwargs = {name: "1" for name in route.pattern.regex.groupindex}
            ok, why = handshake_consults_shared_gates(app, kwargs)
            if not ok:
                failures.append(f"{_dotted(consumer_class)} ({route.pattern}): {why}")
        self.assertEqual(failures, [], "\n".join(failures))

    def test_every_routed_consumer_rechecks_through_load_live_ws_user(self):
        failures = [
            _dotted(cls) for _, cls, _ in discover_routed_consumers() if not recheck_uses_live_user_loader(cls)
        ]
        self.assertEqual(failures, [], f"consumers without a load_live_ws_user re-check: {failures}")

    def test_negative_a_consumer_without_the_shared_check_is_reported(self):
        ok, why = handshake_consults_shared_gates(_UngatedConsumer.as_asgi(), {})
        self.assertFalse(ok)
        self.assertIn("never consulted", why)
        self.assertFalse(recheck_uses_live_user_loader(_UngatedConsumer))

    def test_negative_a_consumer_that_exempts_the_gates_is_reported(self):
        ok, why = handshake_consults_shared_gates(_ExemptingConsumer.as_asgi(), {})
        self.assertFalse(ok)
        self.assertIn("exempted", why)

    def test_negative_a_loader_named_only_in_comments_is_reported(self):
        self.assertFalse(recheck_uses_live_user_loader(_CommentOnlyConsumer))

    def test_positive_a_consumer_with_the_shared_check_passes(self):
        ok, why = handshake_consults_shared_gates(_GatedConsumer.as_asgi(), {})
        self.assertTrue(ok, why)

    def test_positive_an_accept_then_close_refusal_passes(self):
        """The #2145 refusal shape (refuse_handshake) is a refusal, not an admission."""
        ok, why = handshake_consults_shared_gates(_GatedAcceptThenCloseConsumer.as_asgi(), {})
        self.assertTrue(ok, why)

    def test_negative_a_consumer_that_ignores_the_answer_and_sends_is_reported(self):
        """Consulting the gates is not enough: a consumer that then accepts and
        sends a frame admitted the refused user, and must be reported."""
        ok, why = handshake_consults_shared_gates(_IgnoresTheGateConsumer.as_asgi(), {})
        self.assertFalse(ok)
        self.assertIn("accepted a user the shared gates refused", why)

    def test_negative_a_consumer_that_raises_after_the_gate_is_reported(self):
        """A crash is not a refusal: it used to read as compliant."""
        ok, why = handshake_consults_shared_gates(_CrashesAfterTheGateConsumer.as_asgi(), {})
        self.assertFalse(ok)
        self.assertIn("raised ValueError", why)


class LiveUserLoaderTests(TestCase):
    """``load_live_ws_user`` (the consumers' re-check) applies the shared gates."""

    def test_recheck_consults_the_shared_gates(self):
        from accounts.ws_auth import load_live_ws_user

        user = User.objects.create_user(username="recheck-1517", password="x-Pass-1517!")
        seen = []

        def spy(candidate, exempt):
            seen.append(candidate.pk)
            return PENDING_PASSWORD_CHANGE

        with mock.patch.object(authorization, "_evaluate_account_gates", spy):
            self.assertIsNone(load_live_ws_user({"user": user}))
        self.assertEqual(seen, [user.pk])

    def test_inactive_user_is_refused_by_the_recheck(self):
        from accounts.ws_auth import load_live_ws_user

        user = User.objects.create_user(username="inactive-1517", password="x-Pass-1517!", is_active=False)
        self.assertIsNone(load_live_ws_user({"user": user}))


# ---------------------------------------------------------------------------
# MCP
# ---------------------------------------------------------------------------


class McpEntryPointTests(TestCase):
    def test_transport_auth_consults_the_shared_gates(self):
        from accounts.models import SCOPE_MCP_READ, PersonalAccessToken
        from mcp_server.auth import AccountStateBlocked, _authenticate_and_authorize

        user = User.objects.create_user(username="mcp-1517", password="x-Pass-1517!")
        _, raw = PersonalAccessToken.generate(user=user, name="mcp", scopes=[SCOPE_MCP_READ])
        seen = []

        def spy(candidate, exempt):
            seen.append(candidate.pk)
            return PENDING_PASSWORD_CHANGE

        with mock.patch.object(authorization, "_evaluate_account_gates", spy):
            with self.assertRaises(AccountStateBlocked) as ctx:
                _authenticate_and_authorize(raw)
        self.assertEqual(seen, [user.pk])
        self.assertEqual(ctx.exception.detail, PENDING_PASSWORD_CHANGE.message)
        self.assertEqual(ctx.exception.code, PENDING_PASSWORD_CHANGE.code)

    @staticmethod
    def _chain(app):
        chain = []
        while app is not None:
            chain.append(app)
            app = getattr(app, "app", None)
        return chain

    def test_mounted_mcp_app_is_wrapped_in_the_bearer_middleware(self):
        if importlib.util.find_spec("mcp.server.mcpserver") is None:  # pragma: no cover - SDK-less runs
            self.skipTest("MCP SDK not installed; the flagged CI job runs this.")
        from mcp_server.asgi_mount import McpPathRouter, mount_mcp_server
        from mcp_server.auth import BearerAuthMiddleware

        async def django_app(scope, receive, send):  # pragma: no cover - never called
            return None

        with override_settings(MCP_SERVER_ENABLED=True):
            router = mount_mcp_server(django_app)
        self.assertIsInstance(router, McpPathRouter)
        self.assertTrue(
            any(isinstance(layer, BearerAuthMiddleware) for layer in self._chain(router.mcp_app)),
            "Every MCP tool is reachable only through the mounted app; it must be wrapped in "
            "BearerAuthMiddleware, which applies the shared account gates.",
        )

    def test_negative_an_unwrapped_app_is_reported(self):
        async def bare(scope, receive, send):  # pragma: no cover - never called
            return None

        from mcp_server.auth import BearerAuthMiddleware

        self.assertFalse(any(isinstance(layer, BearerAuthMiddleware) for layer in self._chain(bare)))


# ---------------------------------------------------------------------------
# Invite links and the allauth adapter
# ---------------------------------------------------------------------------

#: Invite-like models (``token_hash`` + ``created_by``) that have no
#: redemption-time creator rule, with the reason.
INVITE_KINDS_WITHOUT_CREATOR_RULE: dict[str, str] = {}


def _always_valid(link, board=None):
    """Stand-in creator rule for the registry-dispatch test."""
    return True


def invite_like_models():
    for model in apps.get_models():
        names = {f.name for f in model._meta.get_fields()}
        if {"token_hash", "created_by"} <= names:
            yield model


def invite_model_violations(models, rules, exceptions) -> list[str]:
    return [
        f"{m._meta.label} looks like an invite link but has no creator rule in "
        "visiban.authorization.INVITE_CREATOR_RULES (or a reasoned exception)."
        for m in models
        if m._meta.label not in rules and m._meta.label not in exceptions
    ]


class InviteEntryPointTests(SimpleTestCase):
    def test_every_invite_kind_has_a_creator_rule(self):
        failures = invite_model_violations(
            list(invite_like_models()), INVITE_CREATOR_RULES, INVITE_KINDS_WITHOUT_CREATOR_RULE
        )
        self.assertEqual(failures, [], "\n".join(failures))

    def test_creator_rules_and_exceptions_name_real_models(self):
        labels = {m._meta.label for m in invite_like_models()}
        self.assertEqual(sorted((set(INVITE_CREATOR_RULES) | set(INVITE_KINDS_WITHOUT_CREATOR_RULE)) - labels), [])
        for target in INVITE_CREATOR_RULES.values():
            self.assertTrue(callable(import_string(target)), target)

    def test_inactive_or_deleted_creator_is_never_valid(self):
        from accounts.models import InviteLink
        from boards.models import BoardInviteLink
        from groups.models import GroupInviteLink

        inactive = User(pk=424242, username="gone-1517", is_active=False)
        for link in (
            InviteLink(created_by=User(pk=424243, username="gone-admin", is_active=False, is_site_admin=True)),
            InviteLink(created_by=User(pk=424244, username="demoted", is_active=True, is_site_admin=False)),
            InviteLink(created_by=None),
            BoardInviteLink(board_id=1, created_by=inactive),
            GroupInviteLink(group_id=1, created_by=inactive),
            BoardInviteLink(board_id=1, created_by=None),
            GroupInviteLink(group_id=1, created_by=None),
        ):
            self.assertFalse(authorization.invite_creator_is_valid(link), link._meta.label)

    def test_dispatch_is_driven_by_the_registry(self):
        """A kind registered in INVITE_CREATOR_RULES is dispatched from it, and a
        kind removed from it is refused, so the table and the dispatch cannot
        disagree."""
        from boards.models import BoardInviteLink

        link = BoardInviteLink(board_id=1, created_by=None)
        with mock.patch.dict(INVITE_CREATOR_RULES, {"boards.BoardInviteLink": f"{__name__}._always_valid"}):
            self.assertTrue(authorization.invite_creator_is_valid(link))
        with mock.patch.dict(INVITE_CREATOR_RULES, clear=True):
            with self.assertRaises(TypeError):
                authorization.invite_creator_is_valid(link)

    def test_sender_may_admit_accounts_requires_an_active_site_admin(self):
        self.assertFalse(authorization.sender_may_admit_accounts(None))
        self.assertFalse(authorization.sender_may_admit_accounts(User(is_active=False, is_site_admin=True)))
        self.assertFalse(authorization.sender_may_admit_accounts(User(is_active=True, is_site_admin=False)))
        self.assertTrue(authorization.sender_may_admit_accounts(User(is_active=True, is_site_admin=True)))

    def test_negative_an_unregistered_invite_kind_is_reported(self):
        from accounts.models import InviteLink

        self.assertTrue(invite_model_violations([InviteLink], {}, {}))
        with mock.patch.dict(INVITE_CREATOR_RULES, clear=True):
            with self.assertRaises(TypeError):
                authorization.invite_creator_is_valid(InviteLink())

    def test_site_invite_creator_must_be_an_active_site_admin(self):
        from accounts.models import InviteLink

        admin = User(pk=424245, username="site-admin", is_active=True, is_site_admin=True)
        self.assertTrue(authorization.invite_creator_is_valid(InviteLink(created_by=admin)))


class AllauthAdapterEntryPointTests(SimpleTestCase):
    """allauth calls these hooks during login and signup; each must be the
    project's override, or a default that admits signups without an invite (or
    matches a disabled account) would run instead."""

    SOCIAL_HOOKS = ("is_open_for_signup", "is_auto_signup_allowed", "pre_social_login", "save_user")
    ACCOUNT_HOOKS = ("is_open_for_signup", "respond_email_verification_sent", "save_user", "set_password")

    def test_configured_adapters_are_the_projects(self):
        from accounts.adapter import RegistrationAdapter, SocialRegistrationAdapter

        self.assertTrue(issubclass(import_string(settings.ACCOUNT_ADAPTER), RegistrationAdapter))
        self.assertTrue(issubclass(import_string(settings.SOCIALACCOUNT_ADAPTER), SocialRegistrationAdapter))

    def test_signup_hooks_are_overridden(self):
        from accounts.adapter import RegistrationAdapter, SocialRegistrationAdapter

        for cls, hooks in (
            (SocialRegistrationAdapter, self.SOCIAL_HOOKS),
            (RegistrationAdapter, self.ACCOUNT_HOOKS),
        ):
            for hook in hooks:
                self.assertIn(hook, vars(cls), f"{cls.__name__}.{hook} must be overridden")

    def test_invite_redemption_paths_dispatch_through_the_token_table(self):
        """Registration redeems invites only through ``registration_token_kind``,
        whose kinds validate under a row lock (registry Rule 4)."""
        from accounts import adapter
        from accounts.views import InviteRegisterView

        for fn in (
            adapter._validate_signup_token,
            adapter.SocialRegistrationAdapter._redeem_invite,
            InviteRegisterView.create,
        ):
            self.assertTrue(_calls_name(fn, "registration_token_kind"), fn)

    def test_negative_token_table_named_only_in_a_comment_is_reported(self):
        def comment_only(raw_token):
            # Should go through registration_token_kind(raw_token), but does not.
            return raw_token

        self.assertFalse(_calls_name(comment_only, "registration_token_kind"))


# ---------------------------------------------------------------------------
# Invite redemption and adapter call sites
# ---------------------------------------------------------------------------

#: Each function that applies a shared rule, and the calls it must make. Checked
#: with ``ast`` (a real call, not a mention), so deleting the call fails the
#: test. The registration refusal functions reach the shared rules through
#: ``_sender_still_admits``, which is pinned below as well.
REQUIRED_SHARED_CALLS: dict[str, frozenset] = {
    "boards.views.invites.JoinBoardView.get": frozenset({"invite_creator_is_valid"}),
    "boards.views.invites.JoinBoardView.post": frozenset({"invite_creator_is_valid"}),
    "groups.views.JoinGroupView.get": frozenset({"invite_creator_is_valid"}),
    "groups.views.JoinGroupView.post": frozenset({"invite_creator_is_valid"}),
    "boards.invites.board_link_registration_refusal": frozenset({"_sender_still_admits"}),
    "groups.invite_registration.group_link_registration_refusal": frozenset({"_sender_still_admits"}),
    "boards.invites._sender_still_admits": frozenset({"sender_may_admit_accounts", "invite_creator_is_valid"}),
    "groups.invite_registration._sender_still_admits": frozenset(
        {"sender_may_admit_accounts", "invite_creator_is_valid"}
    ),
    "accounts.adapter.SocialRegistrationAdapter._handle_email_collision": frozenset({"principal_is_active"}),
    # Rule 33: the login API, and allauth's sign-in page with every provider.
    "accounts.serializers.LoginSerializer.validate_email_verification_status": frozenset(
        {"sign_in_needs_confirmation", "send_sign_in_confirmation"}
    ),
    "accounts.adapter.RegistrationAdapter.pre_login": frozenset(
        {"sign_in_needs_confirmation", "send_sign_in_confirmation"}
    ),
    "accounts.adapter.SocialRegistrationAdapter._confirm_account_email": frozenset(
        {"principal_is_active", "sign_in_needs_confirmation", "idp_email_is_verified"}
    ),
    "accounts.invite_utils.validate_invite_token": frozenset({"invite_creator_is_valid"}),
    "accounts.invite_utils.site_invite_creator_admits": frozenset({"sender_may_admit_accounts"}),
}

#: Calls that count as applying the creator rule in a function that looks an
#: invite up by its token: the shared function itself, or a registration
#: refusal function that REQUIRED_SHARED_CALLS pins to it.
CREATOR_RULE_CALLS: frozenset = frozenset(
    {"invite_creator_is_valid", "board_link_registration_refusal", "group_link_registration_refusal"}
)


def _resolve_dotted(path: str):
    """Import ``module.attr[.attr...]``, trying the longest module prefix first."""
    parts = path.split(".")
    for split in range(len(parts) - 1, 0, -1):
        try:
            obj = importlib.import_module(".".join(parts[:split]))
        except ImportError:
            continue
        for attr in parts[split:]:
            obj = getattr(obj, attr)
        return obj
    raise ImportError(path)


def required_call_violations(table) -> list[str]:
    failures = []
    for path, required in sorted(table.items()):
        try:
            target = _resolve_dotted(path)
        except (ImportError, AttributeError):
            failures.append(f"{path}: no longer exists; update REQUIRED_SHARED_CALLS")
            continue
        missing = sorted(required - _called_names(target))
        if missing:
            failures.append(f"{path} does not call {missing}")
    return failures


def _chain_root(node):
    while isinstance(node, (ast.Attribute, ast.Call, ast.Subscript)):
        node = node.func if isinstance(node, ast.Call) else node.value
    return node.id if isinstance(node, ast.Name) else None


def _token_lookup_model(func_node, model_names) -> str | None:
    """The invite model *func_node* looks up by a presented token, or None.

    A token lookup is ``Model.lookup_by_token(...)``, ``Model._hash_token(...)``
    or a query on ``Model`` with a ``token_hash=`` filter.
    """
    for node in ast.walk(func_node):
        if (
            isinstance(node, ast.Attribute)
            and node.attr in ("lookup_by_token", "_hash_token")
            and isinstance(node.value, ast.Name)
            and node.value.id in model_names
        ):
            return node.value.id
        if isinstance(node, ast.Call) and any(k.arg == "token_hash" for k in node.keywords):
            root = _chain_root(node)
            if root in model_names:
                return root
    return None


def invite_token_consumers(tree, module_name, model_names):
    """``(qualname, model_name, function_node)`` for each function in *tree*
    that looks an invite link up by its token. The model's own methods (whose
    lookups go through ``cls``) are not consumers."""
    found = []

    def visit(node, stack):
        for child in ast.iter_child_nodes(node):
            if isinstance(child, ast.ClassDef):
                visit(child, stack + [child.name])
            elif isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
                qual = ".".join([module_name, *stack, child.name])
                model = _token_lookup_model(child, model_names)
                if model is not None:
                    found.append((qual, model, child))
                visit(child, stack + [child.name])

    visit(tree, [])
    return found


def _project_modules():
    """``(module_name, path)`` for every non-test, non-migration module of the
    installed apps that live in this repository (enterprise apps included)."""
    import pathlib

    base = pathlib.Path(settings.BASE_DIR).resolve()
    for config in apps.get_app_configs():
        root = pathlib.Path(config.path).resolve()
        if base not in root.parents and root != base:
            continue
        for path in root.rglob("*.py"):
            rel = path.relative_to(base)
            if {"tests", "migrations"} & set(rel.parts) or path.name.startswith("test_"):
                continue
            yield ".".join(rel.with_suffix("").parts), path


def invite_consumer_violations(consumers, model_label_by_name, exceptions) -> list[str]:
    failures = []
    for qual, model, node in consumers:
        if model_label_by_name.get(model) in exceptions:
            continue
        if not CREATOR_RULE_CALLS & _called_names_in_tree(node):
            failures.append(
                f"{qual} looks up a {model} by token but never calls "
                "visiban.authorization.invite_creator_is_valid (or a registration refusal "
                "function pinned in REQUIRED_SHARED_CALLS)."
            )
    return failures


class InviteRedemptionCallSiteTests(SimpleTestCase):
    def _models(self):
        models = list(invite_like_models())
        return {m.__name__ for m in models}, {m.__name__: m._meta.label for m in models}

    def _discover(self):
        names, _ = self._models()
        found = []
        for module_name, path in _project_modules():
            tree = ast.parse(path.read_text(encoding="utf-8"))
            found.extend(invite_token_consumers(tree, module_name, names))
        return found

    def test_required_shared_calls_are_made(self):
        failures = required_call_violations(REQUIRED_SHARED_CALLS)
        self.assertEqual(failures, [], "\n".join(failures))

    def test_discovery_finds_the_known_redemption_paths(self):
        quals = {qual for qual, _, _ in self._discover()}
        for expected in (
            "boards.views.invites.JoinBoardView.get",
            "boards.views.invites.JoinBoardView.post",
            "groups.views.JoinGroupView.get",
            "groups.views.JoinGroupView.post",
            "boards.invites.validate_board_registration_token",
            "groups.invite_registration.validate_group_registration_token",
            "accounts.invite_utils.validate_invite_token",
        ):
            self.assertIn(expected, quals)

    def test_every_invite_token_consumer_applies_the_creator_rule(self):
        _, labels = self._models()
        failures = invite_consumer_violations(self._discover(), labels, INVITE_KINDS_WITHOUT_CREATOR_RULE)
        self.assertEqual(failures, [], "\n".join(failures))

    # -- Negative tests.

    _CONSUMER_SOURCE = textwrap.dedent(
        """
        class NewJoinView:
            def post(self, request, token):
                # invite_creator_is_valid(link) would go here.
                link = BoardInviteLink.objects.select_for_update().get(
                    token_hash=BoardInviteLink._hash_token(token)
                )
                return link

        def checked(token):
            link = GroupInviteLink.lookup_by_token(token)
            return invite_creator_is_valid(link)
        """
    )

    def test_negative_a_new_consumer_without_the_creator_rule_is_reported(self):
        consumers = invite_token_consumers(
            ast.parse(self._CONSUMER_SOURCE), "synthetic", {"BoardInviteLink", "GroupInviteLink"}
        )
        self.assertEqual({q for q, _, _ in consumers}, {"synthetic.NewJoinView.post", "synthetic.checked"})
        labels = {"BoardInviteLink": "boards.BoardInviteLink", "GroupInviteLink": "groups.GroupInviteLink"}
        failures = invite_consumer_violations(consumers, labels, {})
        self.assertEqual(len(failures), 1, failures)
        self.assertIn("synthetic.NewJoinView.post", failures[0])

    def test_negative_a_removed_shared_call_is_reported(self):
        def collision_without_shared_rule(matches):
            # principal_is_active(user) was here.
            return [user for user in matches if user.is_active]

        target = f"{__name__}._removed_call_probe"
        with mock.patch(target, collision_without_shared_rule, create=True):
            failures = required_call_violations({target: frozenset({"principal_is_active"})})
        self.assertEqual(len(failures), 1, failures)
        self.assertIn("principal_is_active", failures[0])

    def test_negative_a_vanished_function_is_reported(self):
        failures = required_call_violations({f"{__name__}.no_such_function_1517": frozenset({"x"})})
        self.assertIn("no longer exists", failures[0])


# ---------------------------------------------------------------------------
# Placing a board in a group (Rule 6, #1693)
# ---------------------------------------------------------------------------

#: Rule 35: each write that changes who can reach something calls the function
#: that reads the caller again under its lock.
CALLER_REREAD_PINS: dict[str, frozenset] = {
    "boards.views.boards.BoardViewSet.members": frozenset({"require_board_admin_reread"}),
    "boards.views.boards.BoardViewSet.remove_member": frozenset({"require_board_admin_reread"}),
    "boards.views.boards.BoardViewSet.share": frozenset({"require_board_admin_reread"}),
    "boards.views.boards.BoardViewSet.destroy": frozenset({"require_board_owner_reread"}),
    "boards.views.boards.BoardViewSet.move_group": frozenset(
        {"require_board_admin_reread", "require_group_admin_reread"}
    ),
    "boards.views.boards.BoardViewSet.perform_update": frozenset(
        {"require_board_admin_reread", "recheck_group_under_lock"}
    ),
    "boards.views.invites.BoardInviteLinksMixin._create_shareable_invite_link": frozenset(
        {"require_board_admin_reread"}
    ),
    "boards.views.invites.BoardInviteLinksMixin.invite_link_send": frozenset({"require_board_admin_reread"}),
    "boards.views.invites.BoardInviteLinksMixin.revoke_invite_link": frozenset({"require_board_admin_reread"}),
    "groups.views.GroupViewSet.perform_create": frozenset({"_account_as_stored"}),
    "groups.views.GroupViewSet.destroy": frozenset({"_account_as_stored"}),
    "groups.views.GroupViewSet.update_member": frozenset({"_recheck_member_change"}),
    "groups.views.GroupViewSet._recheck_member_change": frozenset({"require_group_admin_reread"}),
    "groups.views.GroupViewSet.invite_links": frozenset({"require_group_admin_reread"}),
    "groups.views.GroupViewSet.invite_link_send": frozenset({"require_group_admin_reread"}),
    "groups.views.GroupViewSet.revoke_invite_link": frozenset({"require_group_admin_reread"}),
    "groups.services.transfer_group_ownership": frozenset({"_require_transfer_actor"}),
    "accounts.admin_views.AdminUserDetailView.patch": frozenset({"current_site_admin"}),
    "accounts.admin_views.AdminUserDeactivateView.post": frozenset({"current_site_admin"}),
    "accounts.admin_views.AdminInviteLinkListCreateView.post": frozenset({"actor_standing_refusal"}),
    "accounts.admin_views.AdminInviteLinkSendView.post": frozenset({"actor_standing_refusal"}),
    "accounts.admin_views.AdminInviteLinkRevokeView.delete": frozenset({"actor_standing_refusal"}),
    "accounts.admin_views.AdminBoardInviteLinkRevokeView.delete": frozenset({"actor_standing_refusal"}),
    "accounts.admin_views.AdminSettingsView.patch": frozenset({"actor_standing_refusal"}),
    "accounts.admin_views.AdminEmailSettingsView.patch": frozenset({"actor_standing_refusal"}),
    "accounts.admin_views.AdminUserClearLockoutView.post": frozenset({"current_site_admin"}),
    "accounts.admin.SiteSettingAdmin.save_model": frozenset({"require_current_admin_actor"}),
    "accounts.admin.VisibanUserAdmin.save_model": frozenset({"require_current_admin_actor"}),
    "accounts.admin.VisibanUserAdmin.user_change_password": frozenset({"require_current_admin_actor"}),
    "accounts.admin.SuperuserOnlyGroupAdmin.save_model": frozenset({"require_current_superuser_actor"}),
    "accounts.admin.SuperuserOnlyGroupAdmin.delete_model": frozenset({"_lock_then_judge"}),
    "accounts.admin.SuperuserOnlyGroupAdmin.delete_queryset": frozenset({"_lock_then_judge"}),
    "accounts.admin.CurrentSuperuserDeleteMixin._lock_then_judge": frozenset(
        {"require_current_superuser_actor"}
    ),
    "accounts.admin.LockedRowVersionAdminMixin.save_model": frozenset({"require_current_superuser_actor"}),
    "accounts.admin.EmailAddressVerifyMixin.make_verified": frozenset({"require_current_superuser_actor"}),
    "visiban.admin_actor.require_current_superuser_actor": frozenset({"require_current_admin_actor"}),
    "accounts.admin.VisibanUserAdmin._lock_and_check_admins": frozenset({"admin_actor_may"}),
    "boards.admin.BoardAdmin.save_model": frozenset({"require_current_admin_actor"}),
    "boards.admin.BoardAdmin.delete_model": frozenset({"require_current_admin_actor"}),
    "boards.admin.BoardAdmin.delete_queryset": frozenset({"require_current_admin_actor"}),
    "boards.admin.BoardMembershipAdmin.save_model": frozenset({"require_current_admin_actor"}),
    "boards.admin.BoardMembershipAdmin.delete_model": frozenset({"require_current_admin_actor"}),
    "boards.admin.BoardMembershipAdmin.delete_queryset": frozenset({"require_current_admin_actor"}),
}


#: A function that writes ``Board.group`` must call one of these. The first two
#: are the shared check in ``groups/views.py``; ``_check_group_change`` is the
#: serializer's wrapper around it; ``_resolve_import_group`` is the import
#: mixin's wrapper around ``resolve_group_for_board_placement`` (pinned below).
GROUP_PLACEMENT_CHECK_CALLS: frozenset = frozenset(
    {
        "_require_group_admin",
        "resolve_group_for_board_placement",
        "_check_group_change",
        "_resolve_import_group",
    }
)

#: The wrappers above must really reach the shared check, or a site calling
#: one would count as checked while enforcing nothing.
GROUP_PLACEMENT_PINS: dict[str, frozenset] = {
    "groups.views.resolve_group_for_board_placement": frozenset({"_require_group_admin"}),
    "boards.views.import_export.BoardImportExportMixin._resolve_import_group": frozenset(
        {"resolve_group_for_board_placement"}
    ),
    "boards.serializers.BoardSerializer._check_group_change": frozenset(
        {"_require_group_admin", "require_group_admin_to_leave"}
    ),
    # Leaving a group needs admin standing on the group left (Rule 6).
    "boards.views.boards.BoardViewSet.move_group": frozenset({"require_group_admin_to_leave"}),
    "groups.views.require_group_admin_to_leave": frozenset({"_require_group_admin"}),
    "boards.serializers.BoardSerializer.validate_group": frozenset({"_check_group_change"}),
    # Trello import takes the group as an argument, so its entry point must
    # resolve it (execute_plan is allowlisted below on that basis).
    "boards.views.import_export.BoardImportExportMixin.import_trello": frozenset({"_resolve_import_group"}),
    # JSON import passes the group on to _write_json_board (allowlisted below).
    "boards.views.import_export.BoardImportExportMixin._import_json": frozenset(
        {"_resolve_import_group", "_lock_import_group"}
    ),
    # A group import writes only into the group it has just created (#2972).
    "boards.views.group_bundle.import_group_bundle": frozenset({"create_group", "_lock_import_group"}),
    "boards.views.import_export.BoardImportExportMixin._lock_import_group": frozenset(
        {"lock_group_for_board_placement", "require_group_admin_reread"}
    ),
}

#: Functions that write a ``group`` or ``group_id`` attribute, or pass
#: ``group=`` to a save/create, without going through the shared check, each
#: with the reason that is safe. Keyed by the function's qualified name. A stale
#: entry fails ``test_group_placement_allowlist_has_no_stale_entries``.
GROUP_PLACEMENT_ALLOWLIST: dict[str, str] = {
    "boards.views.import_export._write_json_board": (
        "Receives the group from _import_json, which resolves it through _resolve_import_group and locks "
        "it with _lock_import_group, or from import_group_bundle, which creates it in the same transaction "
        "for the importer and locks it the same way (#2972). Both are pinned in GROUP_PLACEMENT_PINS."
    ),
    "boards.services.trello_import.execute_plan": (
        "Receives the group from import_trello, which resolves it through "
        "_resolve_import_group (pinned in GROUP_PLACEMENT_PINS)."
    ),
    "boards.management.commands.seed_demo_data.Command._create_demo_group": (
        "Management command run by an operator with shell access; no request user to authorize."
    ),
    "boards.management.commands.seed_demo_data.Command._seed_demo_site_groups": (
        "Management command run by an operator with shell access; it places the seed's own "
        "boards in groups it just created; no request user to authorize (#3196)."
    ),
    "boards.management.commands._load_test_fixtures.seed_move_preview_group": (
        "Load-test seed helper reachable only from the seed_demo_data management command; "
        "no request user to authorize, and it creates the group it places the boards in (#3148)."
    ),
    "boards.services.health_compute._write_board_rollup": (
        "Queryset update of computed-health columns only (computed_health_status, "
        "health_computed_at, health_computed_counts); the kwargs are built in the "
        "function and never carry a group (#2245)."
    ),
    "boards.services.health_compute.clear_computed_health": (
        "Queryset update that nulls the three computed-health columns; the kwargs "
        "are a literal dict and never carry a group (#2245)."
    ),
    "groups.consumers.GroupConsumer.connect": "Stores the group id the WebSocket connected to; writes no Board.",
    "groups.admin.TransferOwnershipForm.__init__": "Stores the form's Group instance; writes no Board.",
}

_GROUP_ATTRS = ("group", "group_id")
_WRITE_CALLS = frozenset({"create", "get_or_create", "update_or_create", "bulk_create", "save", "update"})


def _board_names(tree) -> frozenset:
    """Names bound to the ``Board`` model anywhere in *tree*: ``Board`` itself,
    ``from boards.models import Board as _Board`` (even function-local) and
    ``X = Board`` re-bindings. Module-wide on purpose: over-matching only makes
    the scan stricter."""
    names = {"Board"}
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom):
            names.update(a.asname for a in node.names if a.name == "Board" and a.asname)
        elif isinstance(node, ast.Assign) and isinstance(node.value, ast.Name) and node.value.id in names:
            names.update(t.id for t in node.targets if isinstance(t, ast.Name))
    return frozenset(names)


def _chain_has_model_attr(node) -> bool:
    """True when the call chain passes through ``.model`` (``self.model.objects``,
    ``queryset.model``): a manager or viewset whose model is Board is not
    nameable statically, so any such write is treated as a possible Board write."""
    while isinstance(node, (ast.Attribute, ast.Call, ast.Subscript)):
        if isinstance(node, ast.Attribute) and node.attr == "model":
            return True
        node = node.func if isinstance(node, ast.Call) else node.value
    return False


def _mentions_group_attr(node) -> bool:
    return any(isinstance(n, ast.Constant) and n.value in _GROUP_ATTRS for n in ast.walk(node))


def _group_write_reason(node, board_names=frozenset({"Board"})) -> str | None:
    """Why *node* writes ``Board.group``, or None. Syntactic and deliberately
    broad: any ``.group``/``.group_id`` assignment, ``Board(group=...)``,
    ``Board.objects....create/update(group=...)`` (under any import alias, or
    via ``self.model``), any ``.save(group=...)``/``.update(group=...)`` (a
    serializer or queryset of unknown model), ``setattr(x, "group", ...)``,
    ``bulk_update(objs, [..."group"...])``, ``save(update_fields=[..."group"...])``
    and an unresolvable ``Board...create/update(**kwargs)``."""
    if isinstance(node, (ast.Assign, ast.AugAssign, ast.AnnAssign)):
        targets = node.targets if isinstance(node, ast.Assign) else [node.target]
        for target in targets:
            if isinstance(target, ast.Attribute) and target.attr in _GROUP_ATTRS:
                return f"assigns .{target.attr}"
    if (
        isinstance(node, ast.Call)
        and isinstance(node.func, ast.Attribute)
        and node.func.attr in ("add", "set", "create")
        and isinstance(node.func.value, ast.Attribute)
        and node.func.value.attr == "boards"
    ):
        # Board.group has related_name="boards", so group.boards.add(...) writes it.
        return f"calls reverse manager .boards.{node.func.attr}(...)"
    if not isinstance(node, ast.Call):
        return None
    func = node.func
    name = func.attr if isinstance(func, ast.Attribute) else getattr(func, "id", None)
    root = _chain_root(node)
    board_chain = root in board_names or _chain_has_model_attr(node)
    if name == "setattr" and len(node.args) >= 2:
        attr = node.args[1]
        if isinstance(attr, ast.Constant) and attr.value in _GROUP_ATTRS:
            return f"calls setattr(..., {attr.value!r}, ...)"
    if name == "bulk_update" and any(
        isinstance(a, (ast.List, ast.Tuple, ast.Set)) and _mentions_group_attr(a) for a in node.args
    ):
        return "calls bulk_update(...) with a group field"
    if any(k.arg == "update_fields" and _mentions_group_attr(k.value) for k in node.keywords):
        return "saves with update_fields naming a group field"
    if any(k.arg in _GROUP_ATTRS for k in node.keywords):
        if name in board_names or (board_chain and name in _WRITE_CALLS):
            return f"calls Board {name}(group=...)"
        if name in ("save", "update"):
            return f"calls .{name}(group=...)"
    if board_chain and (name in board_names or name in _WRITE_CALLS) and any(k.arg is None for k in node.keywords):
        # **data may carry "group"; it cannot be resolved statically, so flag it.
        return f"calls Board {name}(**kwargs), which may carry a group"
    return None


def group_write_sites(tree, module_name):
    """``(qualname, reason, function_node)`` for each function (innermost) in
    *tree* with a Board.group write. Module-level writes are ``<module>``."""
    found = []
    board_names = _board_names(tree)

    def visit(node, stack, owner):
        for child in ast.iter_child_nodes(node):
            if isinstance(child, ast.ClassDef):
                visit(child, stack + [child.name], owner)
            elif isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
                visit(
                    child,
                    stack + [child.name],
                    (".".join([module_name, *stack, child.name]), child),
                )
            else:
                reason = _group_write_reason(child, board_names)
                if reason is not None:
                    found.append(
                        (
                            owner[0] if owner else f"{module_name}.<module>",
                            reason,
                            owner[1] if owner else child,
                        )
                    )
                visit(child, stack, owner)

    visit(tree, [], None)
    # Collapse to one entry per function.
    unique = {}
    for qual, reason, fn in found:
        unique.setdefault(qual, (qual, reason, fn))
    return list(unique.values())


def _references_in(tree, module_name, target):
    """Qualified names of the functions in *tree* that reference *target*
    (a call, or the bare name passed as a callback). Definitions and imports
    are not references. A module-level reference is ``<module>``."""
    found = set()

    def visit(node, stack):
        for child in ast.iter_child_nodes(node):
            if isinstance(child, ast.ClassDef):
                visit(child, stack + [child.name])
            elif isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
                visit(child, stack + [child.name])
            else:
                ref = (isinstance(child, ast.Name) and child.id == target) or (
                    isinstance(child, ast.Attribute) and child.attr == target
                )
                if ref:
                    found.add(".".join([module_name, *stack]) if stack else f"{module_name}.<module>")
                visit(child, stack)

    visit(tree, [])
    return found


def execute_plan_referrers():
    """Every function in project code that references ``execute_plan``."""
    referrers = set()
    for module_name, path in _project_modules():
        referrers |= _references_in(ast.parse(path.read_text(encoding="utf-8")), module_name, "execute_plan")
    return referrers


def group_placement_violations(sites, allowlist) -> list[str]:
    failures = []
    for qual, reason, fn in sites:
        if qual in allowlist or GROUP_PLACEMENT_CHECK_CALLS & _called_names_in_tree(fn):
            continue
        failures.append(
            f"{qual} {reason} without calling the shared group-admin check "
            f"({sorted(GROUP_PLACEMENT_CHECK_CALLS)}). Route it through "
            "groups.views.resolve_group_for_board_placement / _require_group_admin, or add it to "
            "GROUP_PLACEMENT_ALLOWLIST with the reason it is safe."
        )
    return failures


def discover_group_write_sites():
    sites = []
    for module_name, path in _project_modules():
        sites.extend(group_write_sites(ast.parse(path.read_text(encoding="utf-8")), module_name))
    return sites


def _board_serializers():
    from boards.models import Board
    from rest_framework import serializers as drf_serializers

    seen, stack = [], [drf_serializers.ModelSerializer]
    while stack:
        cls = stack.pop()
        for sub in cls.__subclasses__():
            stack.append(sub)
            meta = getattr(sub, "Meta", None)
            if "<locals>" in sub.__qualname__:
                continue  # a class defined inside a test, not product code
            if getattr(meta, "model", None) is Board and sub not in seen:
                seen.append(sub)
    return seen


def writable_group_serializer_violations(serializer_classes) -> list[str]:
    failures = []
    for cls in serializer_classes:
        field = cls().fields.get("group")
        if field is None or field.read_only:
            continue
        validate = getattr(cls, "validate_group", None)
        if validate is None or "_check_group_change" not in _called_names(validate):
            failures.append(
                f"{cls.__module__}.{cls.__qualname__} exposes a writable 'group' field but its "
                "validate_group does not call _check_group_change (the group-admin check)."
            )
    return failures


class GroupPlacementEntryPointTests(SimpleTestCase):
    """Rule 6: every write of ``Board.group`` goes through the shared check.

    Limits: the allowlist is keyed per function, so a new Board.group write
    inside an allowlisted function is masked; re-check those entries when
    editing them. The check is presence-only: it does not verify ordering, that
    the checked group is the one written, or that every branch is covered.
    The scan flags reverse-manager writes (group.boards.add/set/create),
    aliased Board imports, ``Board...create/update(**kwargs)`` (conservatively),
    constant-name setattr, bulk_update / update_fields naming a group field and
    ``self.model.objects.create(group=...)``. Accepted limits: a non-constant
    setattr name or update_fields list built in a variable, and a Board
    reached through a variable the scan cannot trace to the Board name
    (``qs = Board.objects.all(); qs.update(**x)`` is flagged only through
    the ``save``/``update(group=...)`` rule), are not resolvable statically.
    Also not scanned: ``get_or_create`` / ``update_or_create(defaults={"group": g})``
    (the group rides in a dict), a fully qualified
    ``boards.models.Board.objects.create(group=...)`` (chain root ``boards`` is not a
    Board name), and ``from ... import execute_plan as ep`` (the execute_plan pin
    looks for the name ``execute_plan``). None has a real instance today.
    """

    def test_discovery_finds_the_known_write_sites(self):
        quals = {q for q, _, _ in discover_group_write_sites()}
        for expected in (
            "boards.views.boards.BoardViewSet.move_group",
            "groups.views.GroupViewSet.boards",
            "boards.services.trello_import.execute_plan",
        ):
            self.assertIn(expected, quals)

    def test_every_group_write_goes_through_the_shared_check(self):
        failures = group_placement_violations(discover_group_write_sites(), GROUP_PLACEMENT_ALLOWLIST)
        self.assertEqual(failures, [], "\n".join(failures))

    def test_group_placement_allowlist_has_no_stale_entries(self):
        quals = {q for q, _, _ in discover_group_write_sites()}
        self.assertEqual(sorted(set(GROUP_PLACEMENT_ALLOWLIST) - quals), [])
        for qual, why in GROUP_PLACEMENT_ALLOWLIST.items():
            self.assertTrue(why.strip(), qual)

    def test_access_writes_read_the_caller_again(self):
        failures = required_call_violations(CALLER_REREAD_PINS)
        self.assertEqual(failures, [], "\n".join(failures))

    def test_wrappers_reach_the_shared_check(self):
        failures = required_call_violations(GROUP_PLACEMENT_PINS)
        self.assertEqual(failures, [], "\n".join(failures))

    def test_every_writable_board_group_serializer_field_is_checked(self):
        serializer_classes = _board_serializers()
        names = {c.__name__ for c in serializer_classes}
        self.assertIn("BoardSerializer", names)
        failures = writable_group_serializer_violations(serializer_classes)
        self.assertEqual(failures, [], "\n".join(failures))

    # -- Negative tests.

    _UNGUARDED = textwrap.dedent(
        """
        class NewView:
            def attach(self, request, board):
                board.group = Group.objects.get(pk=request.data["group"])
                board.save()

            def create_it(self, request):
                return Board.objects.create(name="x", group_id=request.data["g"])

            def checked(self, request, board):
                board.group = resolve_group_for_board_placement(request.user, 1)

            def relabel(self, serializer):
                serializer.save(group=None)

        Board.objects.filter(pk=1).update(group=None)

        def via_manager(group, board):
            group.boards.add(board)
        """
    )

    def test_negative_unguarded_write_sites_are_reported(self):
        sites = group_write_sites(ast.parse(self._UNGUARDED), "synthetic")
        self.assertEqual(
            {q for q, _, _ in sites},
            {
                "synthetic.NewView.attach",
                "synthetic.NewView.create_it",
                "synthetic.NewView.checked",
                "synthetic.NewView.relabel",
                "synthetic.via_manager",
                "synthetic.<module>",
            },
        )
        failures = group_placement_violations(sites, {})
        self.assertEqual(len(failures), 5, failures)
        self.assertFalse(any("NewView.checked" in f for f in failures))

    def test_negative_an_allowlisted_site_is_not_reported(self):
        sites = group_write_sites(ast.parse(self._UNGUARDED), "synthetic")
        failures = group_placement_violations(sites, {"synthetic.NewView.attach": "reason"})
        self.assertFalse(any("NewView.attach" in f for f in failures))

    def test_negative_a_writable_group_field_without_the_check_is_reported(self):
        from rest_framework import serializers as drf_serializers

        from boards.models import Board

        class Unchecked(drf_serializers.ModelSerializer):
            class Meta:
                model = Board
                fields = ["id", "group"]

        try:
            failures = writable_group_serializer_violations([Unchecked])
        finally:
            # The "<locals>" qualname filter in _board_serializers keeps this
            # class out of discovery even while it lingers in __subclasses__().
            del Unchecked
        self.assertEqual(len(failures), 1, failures)
        self.assertIn("validate_group", failures[0])

    def test_execute_plan_has_only_the_import_trello_caller(self):
        """execute_plan is allowlisted because import_trello resolved the
        group; a second caller would inherit that exemption unchecked."""
        self.assertEqual(
            execute_plan_referrers() - {"boards.services.trello_import.execute_plan"},
            {"boards.views.import_export.BoardImportExportMixin.import_trello"},
        )

    def test_negative_a_second_execute_plan_caller_is_reported(self):
        src = textwrap.dedent(
            """
            from boards.services.trello_import import execute_plan

            class V:
                def other(self, request):
                    return execute_plan(plan, request.user, group=1)

            def cb():
                return map(execute_plan, [])
            """
        )
        self.assertEqual(
            _references_in(ast.parse(src), "synthetic", "execute_plan"),
            {"synthetic.V.other", "synthetic.cb"},
        )

    def test_negative_each_widened_shape_is_reported(self):
        shapes = {
            "aliased_create": "from boards.models import Board as _B\ndef f(g):\n    _B.objects.create(group=g)\n",
            "aliased_ctor": "from boards.models import Board as _B\ndef f(g):\n    return _B(group_id=g)\n",
            "rebound_alias": "B2 = Board\ndef f(g):\n    B2.objects.create(group=g)\n",
            "kwargs_create": "def f(data):\n    Board.objects.create(**data)\n",
            "kwargs_update": "def f(data):\n    Board.objects.filter(pk=1).update(**data)\n",
            "aliased_kwargs": "from boards.models import Board as _B\ndef f(d):\n    _B.objects.create(**d)\n",
            "setattr_group": 'def f(b, g):\n    setattr(b, "group", g)\n',
            "setattr_group_id": 'def f(b, g):\n    setattr(b, "group_id", g)\n',
            "bulk_update": 'def f(objs):\n    Board.objects.bulk_update(objs, ["name", "group"])\n',
            "update_fields": 'def f(b):\n    b.save(update_fields=["group"])\n',
            "self_model_create": "class V:\n    def f(self, g):\n        self.model.objects.create(group=g)\n",
        }
        for label, src in shapes.items():
            with self.subTest(label):
                sites = group_write_sites(ast.parse(src), "synthetic")
                self.assertEqual(len(sites), 1, sites)
                self.assertEqual(len(group_placement_violations(sites, {})), 1)

    def test_negative_unrelated_writes_are_not_flagged(self):
        src = textwrap.dedent(
            """
            def f(user, data):
                Other.objects.create(**data)
                setattr(user, "name", "x")
                user.save(update_fields=["name"])
                Other.objects.bulk_update([user], ["name"])
            """
        )
        self.assertEqual(group_write_sites(ast.parse(src), "synthetic"), [])
