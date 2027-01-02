import contextlib
import contextvars
import logging

from allauth.account.adapter import DefaultAccountAdapter
from allauth.core.exceptions import ImmediateHttpResponse
from allauth.socialaccount.adapter import DefaultSocialAccountAdapter
from django.db import IntegrityError, transaction
from django.conf import settings as django_settings
from django.contrib.auth import get_user_model
from django.http import HttpResponseRedirect
from django.urls import get_script_prefix, reverse
from rest_framework.exceptions import PermissionDenied

from visiban.authorization import (
    account_state_denial,
    principal_is_active,
)

from .invite_utils import InviteTokenError
from .models import (
    SiteSetting,
    get_registration_mode,
    invalidate_registration_mode_cache,  # re-exported so tests can import it from here
)
from .registration_tokens import STASHABLE_PREFIXES

logger = logging.getLogger(__name__)

__all__ = [
    "RegistrationAdapter",
    "SocialRegistrationAdapter",
    "clear_login_lockout",
    "invalidate_registration_mode_cache",
]


def idp_email_is_verified(address) -> bool:
    """Parse the provider's email-verified flag strictly.

    Providers may hand the raw claim through unconverted, so the value is not
    always a boolean. Only a boolean ``True`` counts; any other value,
    including an absent attribute, is treated as not verified.
    """
    return getattr(address, "verified", False) is True


def account_lockout_cache_seed(site_domain: str, user) -> str:
    """The per-account ``login_failed`` key seed for ``user`` (#1206).

    Keyed on the primary key, not the username, so a renamed account keeps its
    bucket and two usernames differing only in case never share one. The
    seed starts with the site's domain, while allauth's own submitted-string
    seed always starts with ``login:``, so no typed identifier, however crafted,
    can land in (and pre-exhaust or collide with) an account's bucket by string
    coincidence. allauth hashes the seed before it reaches the cache, so the
    pk is never stored in the clear either.
    """
    return f"{site_domain}#account:{user.pk}"


def clear_login_lockout(request, user) -> None:
    """Clear the per-account (``/key``-scoped) half of allauth's ``login_failed``
    rate limit for ``user`` — never the per-IP (``/ip``-scoped) half.

    Shared by two callers: the password-reset-confirm flow (#1203) and the
    site-admin "clear lockout" action, so both get identical, correct behavior
    instead of two slightly different reimplementations.

    Why this exists instead of allauth's own recovery path
    --------------------------------------------------------
    allauth ships exactly one way to clear this bucket early:
    ``allauth.account.internal.flows.password_reset.finalize_password_reset``,
    which iterates the user's ``EmailAddress`` rows and clears the bucket keyed
    on each one. Visiban's password-reset-confirm endpoint never runs it — it
    goes through dj-rest-auth's ``PasswordResetConfirmSerializer``, a thin
    wrapper around Django's plain ``SetPasswordForm``, which knows nothing
    about allauth's rate limiter at all (verified against the running code,
    #1199's review; this was the gap #1203 tracks).

    Why the account key AND the username and email keys are cleared
    ------------------------------------------------------------------
    Since #1206, an attempt naming an existing account (by username or by a
    unique email) consumes one account-scoped bucket
    (``account_lockout_cache_seed``), so that is the key that normally holds
    the lockout. The string keys below are still cleared for the cases that
    fall back to allauth's default keying. They come from allauth's own
    ``_get_login_attempts_cache_key``, not a copy of its format, so they follow
    a change to it. The history of why the string keys were needed:

    Even allauth's own recovery path above only clears the email-keyed
    bucket. That is incomplete here: ``ACCOUNT_LOGIN_METHODS = {"username",
    "email"}`` (visiban/settings.py) means that — under allauth's default
    keying — a login attempt, and therefore the lockout it can trip — is
    keyed on whichever identifier was actually submitted (see ``DefaultAccountAdapter._get_login_attempts_cache_key``:
    email takes precedence over username only when both are present in the
    same call, otherwise whichever one was given). There is no record here of
    which identifier a locked-out attacker (or the legitimate user) used, so
    both keys are cleared unconditionally. Clearing a bucket that was never
    populated — e.g. this user has never been locked out under their email —
    is a no-op: deleting a cache key that doesn't exist is safe and costs
    nothing.

    Why this does NOT use allauth's own ``ratelimit.clear()``
    ----------------------------------------------------------------
    ``ACCOUNT_RATE_LIMITS["login_failed"]`` configures TWO rates —
    ``"10/m/ip,5/300s/key"`` (visiban/settings.py) — and allauth's
    public ``allauth.core.ratelimit.clear(request, action=..., key=...)`` clears
    the cache bucket for *every* configured rate of that action in one call
    (confirmed in 65.23.4), computing the per-IP rate's cache key from
    ``request``'s OWN client IP regardless of the ``key`` argument passed in. Calling it here would therefore also delete
    the per-IP bucket for whoever is making *this* request — the resetting
    user's IP on a password reset, or the admin's IP on the admin unlock
    endpoint — as an undocumented side effect on every call, silently
    weakening the "10/m/ip" credential-stuffing protection that rate exists
    for. That's a real, separate control (see AllauthHtmlLoginPerIpThrottleTests
    in accounts/tests/test_password_reset.py) and clearing it here is never
    correct, so only the key-scoped rate(s) are targeted explicitly below —
    using allauth's own (non-underscored, but internal-module) cache-key
    builder to stay byte-identical with what ``pre_authenticate()`` wrote,
    rather than reimplementing the sha256 hashing ourselves. The internal
    ``allauth.core.internal.ratelimit.clear`` can be limited to ``per="key"``,
    but it takes the bucket's short-lived cache lock first and skips the delete
    when it cannot get it. An unlock must not be skipped, so the keys are
    deleted directly.
    """
    # Deferred: this module is wired in as ACCOUNT_ADAPTER, which Django can
    # resolve while apps are still loading — importing django.contrib.sites
    # (get_current_site queries the Site model) at module level risks
    # AppRegistryNotReady at startup. The allauth imports are deferred
    # alongside it purely for locality: they are only ever used here.
    from allauth.core.internal.ratelimit import get_cache_key, get_rates
    from django.contrib.sites.shortcuts import get_current_site
    from django.core.cache import cache

    app = "allauth.account"
    key_rates = [
        rate for rate in get_rates(app=app, action="login_failed")
        if rate.per == "key"
    ]
    if not key_rates:
        return

    site_domain = get_current_site(request).domain
    # The account-scoped key is the one every login attempt that names this
    # user now consumes (#1206 — see RegistrationAdapter.
    # _get_login_attempts_cache_key). The username/email string keys are still
    # cleared too: an email shared by several accounts resolves to none of
    # them and keeps allauth's submitted-string key.
    allauth_adapter = DefaultAccountAdapter(request)
    seeds = {account_lockout_cache_seed(site_domain, user)}
    seeds |= {
        allauth_adapter._get_login_attempts_cache_key(request, username=value)
        for value in (user.username, user.email)
        if value
    }
    for cache_key_seed in seeds:
        for rate in key_rates:
            cache.delete(
                get_cache_key(request, app=app, action="login_failed", rate=rate, key=cache_key_seed)
            )

# Session key used to pass an invite token through the OAuth redirect flow.
# Whatever starts a provider sign-in sets it through ``set_pending_invite``.
# The SocialRegistrationAdapter reads it on the callback to decide whether
# signup is permitted.
PENDING_INVITE_SESSION_KEY = "pending_invite_token"


# InviteTokenError.code -> the ``auth_error`` the SPA understands.
_INVITE_ERROR_CODES = {
    "invite_missing": "invite_required",
    "invite_invalid": "invite_invalid",
    "invite_expired": "invite_expired",
    "invite_not_for_registration": "invite_not_for_registration",
    # An emailed site, group or board invite bound to another address (#1678, #1703).
    "invite_recipient_mismatch": "invite_recipient_mismatch",
}


def _validate_signup_token(raw_token: str):
    """Validate a pending OAuth invite token of any kind (#1445, #1444).

    Site invites (``vbnl_``) and emailed single-use group (``vbng_``) and board
    (``vbnb_``) invites all authorize signup in INVITE_ONLY mode; the prefix
    table in ``accounts.registration_tokens`` picks the validator. Must run
    inside ``transaction.atomic()`` — every validator locks the row.
    """
    from .registration_tokens import registration_token_kind

    return registration_token_kind(raw_token).validate(raw_token)


def set_pending_invite(request, raw_token) -> None:
    """Make the pending invite the one the sign-in being started came with.

    The pending invite follows the sign-in that is starting: a token of a known
    kind (site, an emailed group invite #1445, an emailed board invite #1444)
    is stored, and anything else, no token included, leaves none pending. Call
    it once the start is accepted.

    Only the prefix is checked here; the invite is judged at the callback. The
    token is never logged.
    """
    if isinstance(raw_token, str) and raw_token.startswith(STASHABLE_PREFIXES):
        request.session[PENDING_INVITE_SESSION_KEY] = raw_token
    else:
        request.session.pop(PENDING_INVITE_SESSION_KEY, None)


# Set only while an account signup runs (#1639, #3555); see
# ``account_mail_deferred_to_commit``. A ContextVar rather than an attribute on
# the adapter: allauth builds a fresh adapter per ``get_adapter()`` call, and a
# ContextVar is per-thread and per-task, so concurrent requests never see each
# other's flag.
_mail_deferred_to_commit: contextvars.ContextVar[bool] = contextvars.ContextVar(
    "visiban_account_mail_deferred_to_commit", default=False
)


@contextlib.contextmanager
def account_mail_deferred_to_commit():
    """Send allauth mail rendered in this block only after the transaction commits (#1639).

    Registration (``InviteRegisterView.create``, in open and invite-only mode)
    creates the account in one transaction that holds the signup address lock
    (``signup_lock``, #3555) and, in invite-only mode, the row locks redeeming
    the invite (site, group or board) takes. allauth's ``complete_signup``
    sends the signup mail synchronously, and with ``EMAIL_TIMEOUT`` unset an
    SMTP round trip has no bound, so a send inside that transaction would make
    everyone queued on those locks wait on the mail server. The same rule applies
    to the invite-send view (``boards/views/invites.py``): an SMTP session never
    runs under a row lock. That view sends after its ``atomic`` block; here the
    transaction belongs to the view decorator around dj-rest-auth's flow, so the
    send is queued with ``transaction.on_commit`` instead, which is the same
    "after the locks are released" point, and the mechanism the email-change
    flow already uses (``accounts/email_change.py``).
    The HTML signup form and "Make Primary" on the
    manage-email page use it too. It is scoped to those views by this context
    manager rather than applied to every allauth mail, so no other flow's send
    timing or error handling changes.

    A rolled-back registration (a refused redemption, any error) sends no mail
    at all. A send that fails after the commit is logged and the registration
    still answers 201 (see ``_send_after_commit``).

    The message is rendered here, where allauth's request context is still
    set; only the SMTP send moves.
    """
    token = _mail_deferred_to_commit.set(True)
    try:
        yield
    finally:
        _mail_deferred_to_commit.reset(token)


def _send_after_commit(message, template_prefix):
    """``message.send`` replacement that queues the real send for after commit (#1639)."""
    send_now = message.send

    def send(fail_silently=False):
        def _deliver():
            # The account has committed by now, so a mail failure must not turn
            # into an error response for an account that exists (the caller
            # would retry and be told the username is taken). The user can ask
            # for the confirmation again through
            # POST /api/v1/auth/registration/resend-email/ (ResendEmailThrottle,
            # 10/hour per IP; API only, the SPA has no control for it). Known
            # limitation: under EMAIL_VERIFICATION=mandatory the 201 body has
            # already said "Verification e-mail sent." and is left as is (it is
            # dj-rest-auth's response contract). Only the exception class is logged:
            # some MTAs echo protocol lines (which can carry credentials) in
            # smtplib's error text — see visiban/mail.py — and the address is PII.
            try:
                send_now(fail_silently=fail_silently)
            except Exception as exc:  # noqa: BLE001 - see comment above
                logger.warning(
                    "Account email %s could not be sent after the account change committed (%s).",
                    template_prefix,
                    type(exc).__name__,
                )

        transaction.on_commit(_deliver)
        return 0

    return send


class RegistrationAdapter(DefaultAccountAdapter):
    """Allauth account adapter that honours the site-wide registration_mode setting."""

    def add_message(self, request, level, message_template=None, message_context=None, extra_tags="", message=None):
        """Queue a message only where a server-rendered page will show it.

        The app's own UI never reads Django messages, so the one allauth page
        that needs them is ``/accounts/email/``, used while signed in. A request
        resumed after password confirmation carries that page's path too. A
        request without a user gets no message.
        """
        user = getattr(request, "user", None)
        # reverse() includes the script prefix, which always ends in "/"; path_info does not.
        email_page = "/" + reverse("account_email").removeprefix(get_script_prefix())
        if user is None or not user.is_authenticated or request.path_info != email_page:
            return
        super().add_message(
            request,
            level,
            message_template=message_template,
            message_context=message_context,
            extra_tags=extra_tags,
            message=message,
        )

    def render_mail(self, template_prefix, email, context, headers=None):
        """allauth's rendering, with the send deferred to commit when asked (#1639).

        allauth's ``send_mail`` is ``render_mail(...).send()``; hooking the
        rendered message rather than reimplementing ``send_mail`` keeps
        allauth's own context building. See ``account_mail_deferred_to_commit``.
        """
        message = super().render_mail(template_prefix, email, context, headers=headers)
        if _mail_deferred_to_commit.get():
            message.send = _send_after_commit(message, template_prefix)
        return message

    def is_open_for_signup(self, request):
        mode = get_registration_mode()
        if mode == SiteSetting.RegistrationMode.CLOSED:
            return False
        if mode == SiteSetting.RegistrationMode.INVITE_ONLY:
            # REST registration is handled by InviteRegisterView which validates
            # the token itself; the account adapter blocks all other signup paths
            # (e.g. allauth's built-in signup form). OAuth signup is handled by
            # the SocialRegistrationAdapter below.
            return False
        return super().is_open_for_signup(request)

    def save_user(self, request, user, form, commit=True):
        mode = get_registration_mode()
        if mode == SiteSetting.RegistrationMode.CLOSED:
            raise PermissionDenied("Registration is closed.")
        return super().save_user(request, user, form, commit)

    def set_password(self, user, password) -> None:
        """Set and save the password, then run the shared finalize step.

        allauth's change, set and reset-from-key flows all store the password
        through this hook. The save and ``finalize_password_change`` share one
        transaction, so a failure in the finalize step rolls the new password
        back. Plain ``User.set_password`` is deliberately not wrapped (it also
        runs for login-timing equalization and hasher upgrades, which must not
        touch stored tokens or flags); only callers of this hook finalize.

        A password that repeats the stored one while a change is required is a
        403 here: the forms already gave the ordinary answer as a form error,
        and allauth's views cannot express a refusal after ``save()``.
        """
        from django.core.exceptions import PermissionDenied as DjangoPermissionDenied

        from . import credentials
        from .credentials import finalize_password_change

        with transaction.atomic():
            # allauth's own hook is ``user.set_password(); user.save()``. Only
            # the password column is written here (#1619): *user* is the copy
            # the flow loaded when the request started, and a full save would
            # write its other columns (``is_active``, the forced-change flags)
            # back over changes committed since.
            # Read from the locked row before the save: a first password gets
            # its own notice (sent once per user object, after commit).
            locked = credentials.lock_user_row(user)
            if credentials.forced_change_repeats_password(locked, password):
                raise DjangoPermissionDenied(credentials.FORCED_CHANGE_SAME_PASSWORD_MESSAGE)
            first_password = not locked.has_usable_password()
            user.set_password(password)
            user.save(update_fields=["password"])
            finalize_password_change(user, first_password=first_password)

    def clean_username(self, username, shallow=False):
        """allauth's checks, plus: not another active account's email (#1221).

        The login resolver lets an exact username win over an email match, so
        a username equal to someone else's email address would intercept that
        person's email login. This is the one hook every allauth-driven signup
        goes through: dj-rest-auth's ``RegisterSerializer.validate_username``
        (REST signup, including invite signup), allauth's own signup form, and
        social signup.

        Social/SSO signup is deliberately *auto-adjusted*, not rejected:
        allauth's auto-signup calls this with the IdP-supplied username and,
        on a ``ValidationError``, blanks it and generates a fresh one (which
        never contains ``@``, so it can't collide with an email). The IdP user
        still gets an account and can still log in through the IdP; only the
        colliding name is refused — the same thing that already happens to an
        IdP username that is simply taken.

        Raised as allauth's own ``username_taken`` so the answer is identical
        to an ordinary clash and names no account. ``shallow`` calls (allauth's
        username generation, which must not hit the database per candidate)
        are left alone, as allauth leaves its own uniqueness check.
        """
        from .validators import username_collides_with_email

        username = super().clean_username(username, shallow=shallow)
        if not shallow and username_collides_with_email(username):
            raise self.validation_error("username_taken")
        return username

    # NOTE (#1312): the email-side collision check is deliberately NOT a
    # clean_email() override here, unlike clean_username() above.
    # RegistrationAdapter is the global ACCOUNT_ADAPTER (visiban/settings.py),
    # and get_adapter().clean_email() is called from every allauth flow that
    # collects a bare email address, not just signup: dj-rest-auth's
    # AllAuthPasswordResetForm.clean_email (POST /api/v1/auth/password/reset/)
    # and allauth's own AddEmailForm.clean_email (/accounts/email/) both go
    # through it too. For password reset, "an active account already holds
    # this email" is the expected, correct case, not a collision — rejecting
    # it there broke every password-reset request for a real user's own
    # address (caught by completeness-check before merge). The signup-only
    # check instead lives on accounts.forms.VisibanSignupForm.clean_email
    # (HTML signup, wired via ACCOUNT_FORMS) and
    # RegistrationSerializer.validate_email (REST signup) — see those for the
    # AddEmailForm carve-out rationale.

    def _get_login_attempts_cache_key(self, request, **credentials):
        """Key the per-account lockout on the ACCOUNT, not the typed identifier (#1206).

        allauth's default keys the ``login_failed`` "/key" bucket on the
        submitted string (``email`` if given, else ``username``, lowercased).
        Once email login works that gives one account two independent
        lockouts — 5 wrong passwords by username plus 5 by email — and a
        lockout tripped through one identifier would not stop attempts through
        the other. Resolving the identifier with the same rules the login
        backend uses (``accounts.backends.resolve_login_user``) collapses both
        onto one per-account key, whether or not the password is right.

        Identifiers that resolve to no account (unknown strings, and emails
        shared by several accounts — which cannot log in by email anyway) keep
        allauth's own submitted-string key, so an attacker still cannot bypass
        the rate limit by spraying unknown identifiers.

        This is an override of a private allauth method; it is the single
        place allauth computes this key (``pre_authenticate`` and allauth's own
        password-reset clear both call it), verified against 65.23.4.
        """
        from django.contrib.sites.shortcuts import get_current_site

        from .backends import resolve_login_user

        identifier = credentials.get("email") or credentials.get("username") or ""
        user = resolve_login_user(identifier, request)
        if user is not None:
            return account_lockout_cache_seed(get_current_site(request).domain, user)
        return super()._get_login_attempts_cache_key(request, **credentials)

    def reauthenticate(self, user, password) -> bool:
        """Confirm *user*'s password by username alone (#3602).

        The exact username always names *user*, so a failure here counts with
        failed sign-ins and ``clear_login_lockout`` clears both.
        """
        from allauth.core import context

        confirmed = self.authenticate(context.request, username=user.get_username(), password=password)
        return confirmed is not None and confirmed.pk == user.pk

    def get_client_ip(self, request) -> str:
        """Key allauth's per-IP rate limits on the same address DRF throttles on (#1180).

        allauth resolves the client itself (``ALLAUTH_TRUSTED_PROXY_COUNT``,
        default 0), which behind the bundled nginx means REMOTE_ADDR — the nginx
        pod — so every allauth ``ip`` rate-limit bucket (``login_failed``,
        signup, password reset, ...) was one bucket shared by every client.
        Delegating to ``visiban.utils.get_client_ip`` makes allauth honor the
        same ``NUM_PROXIES`` as the DRF throttles, so the two controls always
        agree on who the client is. allauth then groups IPv6 clients by network
        (``ALLAUTH_RATE_LIMIT_IPV6_PREFIX``, default /64) for its own limits. The fallback
        address is never empty, so the base class's "unable to determine client IP" refusal cannot fire.
        """
        from visiban.utils import get_client_ip

        return get_client_ip(request)

    def confirm_email(self, request, email_address):
        """Confirm an address without letting it replace the account email (#3446).

        Every confirmation link (the REST endpoint and allauth's own page)
        comes through here. An address with no account is refused: there is
        nothing to confirm it for. An address that cannot be verified, because
        another account holds it verified, goes straight to allauth, which
        reports the failure, so a failed confirmation writes nothing.
        """
        from .email_change import ensure_primary_row_for_account_email

        if email_address.user_id is None:
            return False
        if email_address.can_set_verified():
            ensure_primary_row_for_account_email(email_address)
        return super().confirm_email(request, email_address)

    def get_email_confirmation_url(self, request, emailconfirmation):
        """Build the email-confirmation link pointing at the frontend SPA.

        Allauth's default implementation reverses account_confirm_email (a
        Django HTML view that requires a template). Visiban has no server-side
        templates — the SPA handles confirmation via POST /verify-email/. We
        redirect the browser to a frontend route that performs that API call.
        """
        frontend_url = (getattr(django_settings, "LOGIN_REDIRECT_URL", None) or "http://localhost:5173").rstrip("/")
        return f"{frontend_url}/confirm-email/{emailconfirmation.key}"


def _connect_target(user):
    """The user a social-account connect is attached to, re-read with one column loaded (#1619).

    allauth's connect flow (``SocialLogin.connect`` -> ``SocialLogin.save``)
    calls ``user.save()`` with no ``update_fields`` on ``request.user``, which
    was loaded before the provider round trip. Saving that copy would write
    every column back, including a password hash or ``is_active`` changed by
    another request in the meantime.

    Django saves only the loaded fields of an instance fetched with deferred
    fields, so handing allauth a fresh row with only ``last_login`` loaded
    narrows its save to that column (written back with the value just read).
    Any other attribute read later is loaded from the stored row on access.
    Connecting a provider changes nothing on the user row itself; the link
    is the ``SocialAccount`` row.
    """
    return get_user_model().objects.only("last_login").get(pk=user.pk)


class SocialRegistrationAdapter(DefaultSocialAccountAdapter):
    """Allauth social adapter that allows OAuth signup with a valid invite token.

    Registration mode and authentication method are orthogonal:
    - OPEN: anyone can sign up via OAuth (no token required)
    - INVITE_ONLY: OAuth signup permitted only when a valid invite token is
      present in the Django session (stashed before the IdP redirect)
    - CLOSED: no new signups via OAuth; existing users can still log in
      (allauth only calls is_open_for_signup for new social accounts)
    """

    def is_open_for_signup(self, request, sociallogin):
        mode = get_registration_mode()

        if mode == SiteSetting.RegistrationMode.OPEN:
            return True

        if mode == SiteSetting.RegistrationMode.CLOSED:
            # Redirect to the frontend instead of returning False directly:
            # returning False makes allauth raise SignupClosedException,
            # which renders allauth's own stock "account/signup_closed"
            # template in-process rather than redirecting to the frontend —
            # a UX dead-end (not a duplicate-account risk, since that
            # template has no form) of the same class as #1321's
            # socialaccount_signup case. Fixed for #1323, using the same
            # pattern as the INVITE_ONLY failure branch below.
            self._redirect_with_error(request, "signup_closed")
            return False  # pragma: no cover — _redirect_with_error raises

        # INVITE_ONLY — check for a pending invite token in the session.
        raw_token = request.session.get(PENDING_INVITE_SESSION_KEY, "")
        if not raw_token:
            # No token — redirect to frontend with an error instead of rendering
            # allauth's signup_closed template (which is meaningless for an SPA).
            self._redirect_with_error(request, "invite_required")
            return False  # pragma: no cover — _redirect_with_error raises

        # Validate the token inside a transaction so select_for_update works.
        try:
            with transaction.atomic():
                _validate_signup_token(raw_token)
        except InviteTokenError as exc:
            # Token is invalid/expired — clean up the session and redirect
            # with a specific error code.
            request.session.pop(PENDING_INVITE_SESSION_KEY, None)
            self._redirect_with_error(request, _INVITE_ERROR_CODES.get(exc.code, "invite_invalid"))
            return False  # pragma: no cover — _redirect_with_error raises

        return True

    def pre_social_login(self, request, sociallogin):
        """Route an OAuth callback before allauth decides login vs. signup (#1314).

        This hook — not the signup path — is where the email-collision case is
        handled: allauth calls it for every callback, *before*
        ``is_open_for_signup``. So "you already have an account" wins over
        ``invite_expired`` / ``invite_required`` / signup-closed for free: a
        person who already has an account is never told they need an invite
        to create one.

        Two processes are handled; allauth's ``redirect`` process is left alone:

        - ``connect`` (an authenticated user adding a provider from Settings or
          the post-login prompt): refuse an inactive account or one with a
          forced password or username change pending, judged on a fresh read
          of the user (registry Rule 1; the forced-change
          middleware lets the SSO callback through for sign-in, so the
          connect decision is made here), then, for an account with a usable
          password, require a recent authentication before a new identity is
          added (``_require_recent_authentication``), then refuse an identity
          that already belongs to a different account with
          ``provider_already_connected``. allauth itself would only add an
          invisible Django message and redirect.
        - ``login`` for an identity no account has yet, whose IdP email already
          belongs to one: see ``_handle_email_collision``.
        """
        from allauth.socialaccount.providers.base import AuthProcess

        from .social_connect import get_pending_connect_data, clear_pending_connect

        process = sociallogin.state.get("process")
        provider = sociallogin.account.provider

        if process == AuthProcess.CONNECT:
            if not request.user.is_authenticated:
                # allauth would bounce this to the connect redirect, which
                # would then claim "Connected." once someone signs in.
                self._redirect_with_error(request, "oauth_failed")
            # Judge a fresh read of the account; allauth gets the last_login-only instance.
            fresh = get_user_model().objects.filter(pk=request.user.pk).first()
            if fresh is None or account_state_denial(fresh) is not None:
                # Adding a sign-in method waits until the account is active
                # and any pending change is done. Same answer as the
                # forced-change middleware: back to the SPA, without saying
                # which state applies. Nothing is linked.
                raise ImmediateHttpResponse(HttpResponseRedirect(django_settings.FRONTEND_URL))
            if sociallogin.account.pk is None and fresh.has_usable_password():
                # Adding a sign-in method gives the account a second way in, so
                # it gets the same recent-password rule as changing the account
                # email (#1641). Judged on the SocialAccount row, not on
                # ``is_existing``: ``SocialLogin.lookup`` replaces the account
                # with its stored row only when the identity is already linked,
                # while email authentication (``SOCIALACCOUNT_EMAIL_AUTHENTICATION``
                # or a provider's ``EMAIL_AUTHENTICATION``) can set the user and
                # leave the row unsaved, which is still a new link. An identity
                # already linked to this account adds nothing; one linked
                # elsewhere is refused below. Decided before the pending prompt
                # is consumed so the retry is still bound to the identity that
                # tried (see below).
                self._require_recent_authentication(request, sociallogin)
            request.user = _connect_target(request.user)
            pending = get_pending_connect_data(request, request.user)
            if pending and pending.get("provider") == provider:
                # The prompt is answered either way this attempt ends.
                clear_pending_connect(request)
                # While the prompt is pending, the only account of this
                # provider that may be connected is the one that tried to sign
                # in: on a shared browser, whatever provider session is live
                # when "Connect" is clicked may be someone else's (#1314).
                stashed_uid = pending.get("uid")
                if stashed_uid and str(sociallogin.account.uid) != str(stashed_uid):
                    raise ImmediateHttpResponse(HttpResponseRedirect(
                        self._settings_url(connect_error="connect_identity_mismatch", provider=provider)
                    ))
            if sociallogin.is_existing and sociallogin.user.pk != request.user.pk:
                raise ImmediateHttpResponse(HttpResponseRedirect(
                    self._settings_url(connect_error="provider_already_connected", provider=provider)
                ))
            return

        if process == AuthProcess.REDIRECT:
            return
        if sociallogin.is_existing:
            # An identity that already has an account signs in and never
            # redeems an invite, so the pending token would only linger in the
            # session as an unused credential.
            request.session.pop(PENDING_INVITE_SESSION_KEY, None)
            return

        self._handle_email_collision(request, sociallogin)

    def on_authentication_error(self, request, provider, error=None, exception=None, extra_context=None):
        """Send a sign-in that was canceled or failed at the provider back to the SPA.

        allauth would show its own page here, whose only way on is allauth's
        own sign-in page. The SPA's login page holds the invite the visitor
        came with and sends it along with the next try. Only a state this
        session started with ``process=login`` is redirected; connecting a
        provider, and a call without that state, keep allauth's page.
        """
        from allauth.socialaccount.providers.base import AuthError, AuthProcess

        state = (extra_context or {}).get("state")
        if not isinstance(state, dict) or state.get("process") != AuthProcess.LOGIN:
            return
        self._redirect_with_error(
            request, "oauth_canceled" if error == AuthError.CANCELLED else "oauth_failed"
        )

    def _handle_email_collision(self, request, sociallogin):
        """Send a new OAuth identity whose email is already taken back to login.

        Without this, allauth routes the collision to its HTML signup form,
        which #1321 could only turn into a generic ``oauth_failed``. The
        outcomes, in the order they are decided:

        - No account matches, or the IdP sent no email: return, and let allauth
          carry on (signup, or #1321's no-email fallback).
        - Every match is deactivated: generic ``oauth_failed``. Naming the
          state of an account nobody can use would reveal it, and offering to
          connect to it would be pointless.
        - The IdP *verified* the email, it belongs to exactly one active
          account, and that account has no password but another provider:
          ``account_exists_provider`` with ``via``. Only on a verified email —
          naming the provider an arbitrary typed-in address "signs in with"
          would disclose it to anyone who controls a lax IdP.
        - Anything else: ``account_exists``.

        Either ``account_exists*`` outcome stashes the attempted provider so
        the SPA can offer to connect it once the user has proven they own the
        account (``social_connect.stash_pending_connect``). The pending invite
        token (``PENDING_INVITE_SESSION_KEY``) is deliberately left in the
        session, and the SPA keeps its own invite/join state, so an
        in-flight invite survives the detour through the login page.
        """
        from .social_connect import find_accounts_for_email, stash_pending_connect

        first = self._provider_address(sociallogin)
        email = getattr(first, "email", "") or ""
        if not email:
            return
        matches = list(find_accounts_for_email(email))
        if not matches:
            return
        # Shared inactive-account rule (#1517): a disabled account is never a
        # match, the same predicate every other entry point applies.
        active = [user for user in matches if principal_is_active(user)]
        if not active:
            self._redirect_with_error(request, "oauth_failed")

        provider = sociallogin.account.provider
        idp_verified = idp_email_is_verified(first)
        # Stashed whether or not the IdP verified the email: the offer is only
        # ever shown after the user has signed in to the matched account, so
        # it discloses nothing, and some providers (allauth's GitLab provider)
        # never mark emails verified at all. What guards the offer is the
        # identity shown in it, the binding of the connect to this exact
        # provider account (uid), and dropping the stash on any other user's
        # sign-in — none of which depend on IdP verification. Verification
        # only gates naming the ``via`` provider before sign-in, below.
        stash_pending_connect(
            request, provider, [user.pk for user in active],
            identity=self._provider_identity(sociallogin, email),
            uid=str(sociallogin.account.uid or ""),
        )

        if idp_verified and len(active) == 1 and not active[0].has_usable_password():
            via = (
                active[0].socialaccount_set.exclude(provider=provider)
                .order_by("date_joined", "pk")
                .values_list("provider", flat=True)
                .first()
            )
            if via:
                self._redirect_with_error(request, "account_exists_provider", provider=provider, via=via)
        self._redirect_with_error(request, "account_exists", provider=provider)

    @staticmethod
    def _provider_address(sociallogin):
        """The provider address the account is matched on, or None when it sent none."""
        # Pick the address the IdP calls primary, else the first verified one,
        # else the first listed. GitHub returns every address on the account
        # in API order (allauth does not sort them), so blindly taking [0]
        # could run the collision check — and the "verified" gate for
        # account_exists_provider — against a secondary, unverified address.
        addresses = list(sociallogin.email_addresses or [])
        return (
            next((a for a in addresses if getattr(a, "primary", False)), None)
            or next((a for a in addresses if idp_email_is_verified(a)), None)
            or (addresses[0] if addresses else None)
        )

    @staticmethod
    def _provider_identity(sociallogin, email: str) -> str:
        """How the provider names the account that tried, for the prompt.

        The provider-side username (GitHub/GitLab login) when it has one —
        the email alone is no help, because a collision means it is the
        victim's own address — else the email.
        """
        data = sociallogin.account.extra_data if isinstance(sociallogin.account.extra_data, dict) else {}
        for key in ("login", "username", "preferred_username"):
            value = data.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip()[:150]
        return email[:254]

    @staticmethod
    def _redirect_with_error(request, error_code, **params):
        """Redirect to the frontend with an auth_error query parameter.

        Raises ImmediateHttpResponse so allauth aborts the current flow
        and returns the redirect directly, bypassing the signup_closed template.
        Extra ``params`` (``provider``, ``via``) are appended URL-encoded.
        """
        from urllib.parse import urlencode

        frontend_url = getattr(django_settings, "LOGIN_REDIRECT_URL", "/")
        separator = "&" if "?" in frontend_url else "?"
        query = urlencode({"auth_error": error_code, **params})
        redirect_url = f"{frontend_url}{separator}{query}"
        raise ImmediateHttpResponse(HttpResponseRedirect(redirect_url))

    @staticmethod
    def _require_recent_authentication(request, sociallogin):
        """Send a connect without a recent authentication to allauth's reauthenticate page (#1710).

        "Recent" is ``credentials.session_recently_authenticated``: an
        authentication of this user recorded in this session within
        ``ACCOUNT_REAUTHENTICATION_TIMEOUT``
        (a provider sign-in, or the reauthenticate page; a REST API login
        records none). Only called for accounts with a usable password: an
        account without one has no password to confirm, and gets a notice
        instead (``social_connect.notify_provider_connected``).

        The redirect carries ``next`` back to the provider's connect start,
        not a stash of this callback: after the password is confirmed the
        browser starts a fresh connect round trip, which passes this check
        because the confirmation is now recent. No connect state is stored for
        allauth to resume, so an abandoned reauthentication leaves nothing that
        a later one (for example on ``/accounts/email/``) could complete. Raises
        ``ImmediateHttpResponse``; nothing is linked.
        """
        from urllib.parse import urlencode

        from django.urls import reverse

        from .credentials import session_recently_authenticated

        if session_recently_authenticated(request, request.user):
            return
        retry = sociallogin.provider.get_login_url(request, process="connect")
        raise ImmediateHttpResponse(HttpResponseRedirect(
            f"{reverse('account_reauthenticate')}?{urlencode({'next': retry})}"
        ))

    @staticmethod
    def _settings_url(**params) -> str:
        """The SPA Settings page, where a connect round trip reports back."""
        from urllib.parse import urlencode

        frontend_url = (getattr(django_settings, "LOGIN_REDIRECT_URL", None) or "/").rstrip("/")
        return f"{frontend_url}/settings?{urlencode(params)}"

    @staticmethod
    def _identity_is_linked(sociallogin) -> bool:
        """Whether an account holds this provider identity by now."""
        from allauth.socialaccount.models import SocialAccount

        account = sociallogin.account
        return SocialAccount.objects.filter(provider=account.provider, uid=account.uid).exists()

    def _lock_and_recheck_address(self, request, sociallogin) -> None:
        """Lock the addresses the new account may take, then repeat the callback's checks (#3555).

        ``pre_social_login`` checked them before the lock, so a callback that
        waited for another one gets the answer it would have had if it had
        started after it. Run first in the transaction that inserts the
        account, before the invite row is locked (``signup_lock``).
        """
        from allauth.account.utils import user_email

        from .signup_lock import lock_signup_email

        lock_signup_email(
            user_email(sociallogin.user),
            getattr(self._provider_address(sociallogin), "email", None),
        )
        if self._identity_is_linked(sociallogin):
            self._redirect_with_error(request, "oauth_failed")
        self._handle_email_collision(request, sociallogin)

    def save_user(self, request, sociallogin, form=None):
        """Create the OAuth account and redeem its invite in ONE transaction (#1489).

        Design choice: redemption is made atomic with user creation rather than
        consuming the token at gate time. ``is_open_for_signup`` runs before
        allauth may still abort the flow (provider error, email collision,
        signup form), so consuming there could burn a single-use invite with no
        account to show for it. Here, the user insert and the invite's
        validate-under-``select_for_update`` + redeem commit or roll back
        together: of two concurrent signups on one single-use token, the second
        blocks on the row lock, then sees the token spent, and its user row is
        rolled back, so a losing signup never leaves an account behind. This
        mirrors the REST registration path (``InviteRegisterView``).

        In every mode the user row, the provider identity and the address rows
        are written in one transaction (#3555), so a refused insert of one
        leaves none of them. When another sign-up linked the same identity, or
        was given the same generated username, in the meantime, the answer is
        ``oauth_failed``: trying again signs in to the linked account, or picks
        a free username. Any other database error propagates.

        A refused invite is raised as ``ImmediateHttpResponse`` (redirect to the SPA
        with ``auth_error``) outside the atomic block, so the user sees a
        normal signup-refused page instead of a 500. The pending token leaves
        the session once it is redeemed or refused; an attempt that stops for
        another reason keeps it for the retry.
        """
        from .validators import is_username_taken

        mode = get_registration_mode()
        if mode == SiteSetting.RegistrationMode.CLOSED:
            # An admin may have closed signups between the gate and here;
            # refuse with the code the gate uses. The pending token stays put.
            self._redirect_with_error(request, "signup_closed")

        try:
            if mode != SiteSetting.RegistrationMode.INVITE_ONLY:
                with transaction.atomic():
                    self._lock_and_recheck_address(request, sociallogin)
                    return super().save_user(request, sociallogin, form)
            return self._save_invited_user(request, sociallogin, form)
        except IntegrityError:
            if not (self._identity_is_linked(sociallogin) or is_username_taken(sociallogin.user.username)):
                raise
            logger.info("OAuth signup lost to another sign-up for the same identity or username; rolled back.")
        self._redirect_with_error(request, "oauth_failed")

    def _save_invited_user(self, request, sociallogin, form):
        """``save_user`` in INVITE_ONLY mode: the account and its invite, or neither."""
        raw_token = request.session.get(PENDING_INVITE_SESSION_KEY, "")
        try:
            with transaction.atomic():
                self._lock_and_recheck_address(request, sociallogin)
                user = super().save_user(request, sociallogin, form)
                if not raw_token:
                    # The gate requires a token, so reaching here without one
                    # means the session was lost mid-flow; fail closed.
                    raise InviteTokenError("invite_missing", "An invite link is required to register.")
                self._redeem_invite(raw_token, user)
        except InviteTokenError as exc:
            logger.warning(
                "OAuth signup refused at invite redemption (code=%s); account rolled back.",
                exc.code,
            )
            error_code = _INVITE_ERROR_CODES.get(exc.code, "invite_invalid")
        else:
            request.session.pop(PENDING_INVITE_SESSION_KEY, None)
            return user
        # Popped on a refusal too: a refused token must not be retried.
        request.session.pop(PENDING_INVITE_SESSION_KEY, None)
        self._redirect_with_error(request, error_code)

    @staticmethod
    def _redeem_invite(raw_token, user):
        """Validate (row-locked) and redeem the invite for the new OAuth account.

        Must run inside the ``transaction.atomic()`` that created ``user`` so the
        lock is held until the account commits and a refusal rolls it back.
        Raises ``InviteTokenError`` when the token was lost to a concurrent
        redemption, expired/revoked since the gate, or (multi-use site links)
        already redeemed with this email (#925).
        """
        from .registration_tokens import registration_token_kind

        kind = registration_token_kind(raw_token)
        invite = kind.validate(raw_token)
        kind.redeem(invite, user)

    def get_connect_redirect_url(self, request, socialaccount):
        """Redirect to the SPA's Settings page after connecting a social account.

        ``?connected=<provider>`` is how the Security tab learns the round trip
        succeeded (#1314); a refused connect never gets here — see
        ``pre_social_login``.
        """
        return self._settings_url(connected=socialaccount.provider)
