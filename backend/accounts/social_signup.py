"""The Welcome step: a provider signup that needs a human before it creates an account (#1318).

A provider sign-in for an identity no account has yet creates the account
straight away only when the provider proved the email address. Otherwise
``SocialRegistrationAdapter.is_auto_signup_allowed`` stashes the attempt here
and sends the browser to the SPA's ``/welcome`` page, which reads it back and
submits the name, username and email through ``accounts.views.SocialSignupView``.

The stash is server-owned: what the provider said (its id, the account's uid)
stays in the session, and nothing a client submits can replace it. It holds no
provider token. The provider's claims (``account.extra_data``) are kept whole,
so its email and any verified claim are in there too; that is safe because the
submit saves the typed address as unverified whatever the provider said.

It is not the consume-once claim. That is the unique ``SocialAccount``
(provider, uid) row ``create_account`` inserts, because a session cannot be
locked on every session engine (a cache-only one has no row).
"""
from __future__ import annotations

import secrets
import time
from dataclasses import dataclass

from allauth.account.adapter import get_adapter as get_account_adapter
from allauth.socialaccount.models import SocialAccount, SocialLogin
from django.core.exceptions import ImproperlyConfigured, MultipleObjectsReturned, ObjectDoesNotExist
from django.core.exceptions import ValidationError as DjangoValidationError
from django.utils.crypto import constant_time_compare

from .validators import is_single_line_text, is_valid_username_format

# Deliberately not allauth's own ``socialaccount_sociallogin`` key: allauth's
# signup form reads that one, and it keeps the provider token and addresses.
PENDING_SOCIAL_SIGNUP_SESSION_KEY = "pending_social_signup"

PENDING_SOCIAL_SIGNUP_TTL_SECONDS = 10 * 60

USERNAME_MAX_LENGTH = 150
NAME_MAX_LENGTH = 150


@dataclass(frozen=True)
class PendingSocialSignup:
    """A live stash. ``email`` is the provider's unproven address, or ``""``."""

    signup_id: str
    sociallogin: SocialLogin
    email: str

    @property
    def provider(self) -> str:
        return self.sociallogin.account.provider

    def matches(self, signup_id) -> bool:
        """Whether *signup_id* names this stash. Absent or non-string never does."""
        # compare_digest needs bytes, and an id is always ASCII: anything else
        # (a lone surrogate cannot even be encoded) is simply not it.
        if not isinstance(signup_id, str) or not signup_id or not signup_id.isascii():
            return False
        return constant_time_compare(signup_id, self.signup_id)

    def identity_is_linked(self) -> bool:
        """Whether this provider account already belongs to a user: the stash is used up."""
        account = self.sociallogin.account
        return SocialAccount.objects.filter(provider=account.provider, uid=account.uid).exists()


def stash_social_signup(request, sociallogin, email: str) -> None:
    """Hold *sociallogin* for the Welcome page, replacing any earlier attempt."""
    login = sociallogin.serialize()
    # The provider's access token is never stored. The parsed addresses and the
    # user's email go too, so nothing restores them onto the account.
    # ``account.extra_data`` still holds the provider's email and verified
    # claim; the submit forces the address unverified, which makes that safe.
    login.pop("token", None)
    login["email_addresses"] = []
    login["user"]["email"] = ""
    # Drops ``next`` and everything else the login URL carried.
    login["state"] = {"process": (sociallogin.state or {}).get("process") or "login"}
    request.session[PENDING_SOCIAL_SIGNUP_SESSION_KEY] = {
        "signup_id": secrets.token_urlsafe(32),
        "expires_at": time.time() + PENDING_SOCIAL_SIGNUP_TTL_SECONDS,
        "login": login,
        "email": email or "",
    }


def clear_pending_social_signup(request) -> None:
    session = getattr(request, "session", None)
    if session is not None:
        session.pop(PENDING_SOCIAL_SIGNUP_SESSION_KEY, None)


def clear_pending_social_signup_on_login(sender, request, user, **kwargs) -> None:
    """``user_logged_in`` receiver: whoever signed in, the pending signup is over.

    Django keeps session data across a login, so on a shared browser the next
    person would otherwise inherit the attempt.
    """
    clear_pending_social_signup(request)


def clear_pending_social_signup_on_logout(sender, request, user=None, **kwargs) -> None:
    """``user_logged_out`` receiver."""
    clear_pending_social_signup(request)


def load_pending_social_signup(request) -> PendingSocialSignup | None:
    """The live stash, or None when there is none. An expired or unreadable one is dropped."""
    data = request.session.get(PENDING_SOCIAL_SIGNUP_SESSION_KEY)
    if data is None:
        return None
    pending = _parse(data)
    if pending is None:
        clear_pending_social_signup(request)
    return pending


def _parse(data) -> PendingSocialSignup | None:
    if not isinstance(data, dict):
        return None
    signup_id, email = data.get("signup_id"), data.get("email")
    try:
        expired = float(data.get("expires_at", 0)) < time.time()
    except (TypeError, ValueError):
        expired = True
    if expired or not isinstance(signup_id, str) or not signup_id or not isinstance(email, str):
        return None
    try:
        sociallogin = SocialLogin.deserialize(data.get("login"))
    except (
        ValueError, TypeError, KeyError, AttributeError,
        ObjectDoesNotExist, MultipleObjectsReturned, ImproperlyConfigured,
    ):
        # A provider the operator has removed since the callback, or a shape
        # an allauth upgrade no longer reads.
        return None
    if not sociallogin.account.provider or not sociallogin.account.uid:
        return None
    return PendingSocialSignup(signup_id=signup_id, sociallogin=sociallogin, email=email)


def suggested_name(pending: PendingSocialSignup) -> str:
    user = pending.sociallogin.user
    name = f"{user.first_name} {user.last_name}"
    # The provider's text, made fit for the display-name rule.
    name = "".join(char if is_single_line_text(char) else " " for char in name)
    return name.strip()[:NAME_MAX_LENGTH]


def suggested_username(pending: PendingSocialSignup) -> str:
    """The provider's username if it is free, else a free one derived from it.

    Only a suggestion: the submitted value is checked again.
    """
    adapter = get_account_adapter()
    user = pending.sociallogin.user
    username = user.username or ""
    if username and len(username) <= USERNAME_MAX_LENGTH and is_valid_username_format(username):
        try:
            return adapter.clean_username(username)
        except DjangoValidationError:
            pass
    return adapter.generate_unique_username(
        [username, pending.email, user.first_name, user.last_name, "user"]
    )
