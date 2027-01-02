"""Connected sign-in providers: the email-collision landing path, the
"Connect {Provider}?" prompt that follows it (#1314), and the provider start.

These pieces live here so the adapter, the serializer and the views share one
definition of each:

- ``find_accounts_for_email`` — the collision lookup ``SocialRegistrationAdapter.
  pre_social_login`` uses to decide between ``account_exists``,
  ``account_exists_provider`` and the generic ``oauth_failed``.
- the pending-connect session stash — what the post-login prompt reads.
- ``configured_provider_ids`` — which providers this instance can connect.
- ``start_provider_redirect`` — allauth's own start of a round trip, for the
  API views that answer the provider's URL (#2233, #2065, #3655).
"""
from __future__ import annotations

import logging
import time

from django.conf import settings
from django.contrib.auth import get_user_model
from django.db.models import Q
from django.http import HttpResponseRedirect
from django.utils.http import url_has_allowed_host_and_scheme

logger = logging.getLogger(__name__)

# Session key holding the provider a collided OAuth attempt tried to use.
# Server-owned on purpose: the prompt it drives is "shown once", and only a
# server-side record can make that hold across tabs and devices — a
# localStorage flag would re-show the prompt everywhere else.
PENDING_CONNECT_SESSION_KEY = "pending_connect_provider"

# The issue's contract: a collided attempt stays offerable for 10 minutes. Long
# enough to find a password or finish a round trip through the "via" provider;
# short enough that a prompt never appears for an attempt the user forgot.
PENDING_CONNECT_TTL_SECONDS = 10 * 60

# Provider ids the SPA knows how to render. ``oidc`` is the ``provider_id`` of
# the single generic OIDC app configured in settings.SOCIALACCOUNT_PROVIDERS,
# which is also what allauth stores in ``SocialAccount.provider`` for it.
KNOWN_PROVIDER_IDS = ("google", "github", "gitlab", "oidc")

# Provider names used in account emails.
PROVIDER_LABELS: dict[str, str] = {
    "google": "Google",
    "github": "GitHub",
    "gitlab": "GitLab",
}


def configured_provider_ids() -> list[str]:
    """Provider ids with credentials configured on this instance, in display order.

    Mirrors ``AuthProvidersView``: a provider without a ``client_id`` cannot
    complete a round trip, so it must never be offered as connectable.
    """
    providers = settings.SOCIALACCOUNT_PROVIDERS
    ids = [
        pid for pid in ("google", "github", "gitlab")
        if providers.get(pid, {}).get("APP", {}).get("client_id")
    ]
    oidc_apps = providers.get("openid_connect", {}).get("APPS", [])
    if oidc_apps and oidc_apps[0].get("client_id"):
        ids.append(oidc_apps[0].get("provider_id", "oidc"))
    return ids


def start_provider_redirect(request, provider: str, process: str, **kwargs) -> str | None:
    """The provider URL that starts a round trip, or None when it can't start.

    Runs allauth's own ``provider.redirect()``, which stores the state (and
    PKCE verifier) in *request*'s session, so only this browser can finish the
    round trip. *request* is the Django request, not DRF's wrapper. ``kwargs``
    go to ``redirect()`` as given.

    Never ``redirect_from_request()``: that one reads ``process``, ``next``,
    ``scope`` and ``auth_params`` from the query string, and these starts take
    nothing from the caller but the provider.

    Shared by the sign-in, connect and re-authentication starts so a provider
    that can't be reached reads the same on each. Who may start which round
    trip differs, and stays in the views. Call it only for an id in
    ``configured_provider_ids()``.
    """
    from allauth.core.exceptions import ImmediateHttpResponse
    from allauth.socialaccount.adapter import get_adapter

    try:
        response = get_adapter().get_provider(request, provider).redirect(request, process=process, **kwargs)
    except (ImmediateHttpResponse, OSError, KeyError) as exc:
        # allauth fetches the OIDC discovery document while it builds the URL.
        # An unreachable or unreadable document is a requests.RequestException,
        # a subclass of OSError (caught as OSError so this module does not
        # import a network client; the outbound TLS guard, #3001). A document
        # without the endpoint it needs is a KeyError. Class only: the message
        # can hold the provider's address.
        logger.warning(
            "social_connect.start_failed provider=%s process=%s exc=%s", provider, process, type(exc).__name__
        )
        return None
    # allauth answers an error page instead of a redirect when it can't build
    # the authorization URL (an OAuth2Error, for example).
    if not isinstance(response, HttpResponseRedirect):
        logger.warning("social_connect.start_failed provider=%s process=%s exc=none", provider, process)
        return None
    return response["Location"]


# Marks an allauth ``redirect``-process round trip as a re-authentication
# (#2065), in the state's application ``data``.
REAUTH_STATE_KEY = "visiban_reauth"

# Longest ``return_to`` a re-authentication accepts.
RETURN_TO_MAX_LENGTH = 512


def linked_provider_names(user) -> list[str]:
    """Display names of the sign-in providers connected to *user*, for an account email.

    One entry per provider, in the order they were connected. A provider with
    more than one connected account says how many, because Settings lists a
    provider once. The generic OIDC provider uses the operator's
    ``OIDC_PROVIDER_NAME``. Names only: nothing that identifies the account at
    the provider (its id, username or email) is returned.
    """
    labels = dict(PROVIDER_LABELS)
    for app in settings.SOCIALACCOUNT_PROVIDERS.get("openid_connect", {}).get("APPS", []):
        if app.get("provider_id") and app.get("name"):
            labels[app["provider_id"]] = app["name"]
    labels.setdefault("oidc", "SSO")
    counts: dict[str, int] = {}
    for provider in user.socialaccount_set.order_by("date_joined", "pk").values_list("provider", flat=True):
        counts[provider] = counts.get(provider, 0) + 1
    return [
        labels.get(provider, provider) + (f" ({count} accounts)" if count > 1 else "")
        for provider, count in counts.items()
    ]


def safe_return_path(value) -> str | None:
    """``value`` if it is a same-origin relative path, else None (#2065).

    Only a path on the SPA itself: one leading slash, no ``//`` or backslash
    (browsers read both as another host), no spaces or control characters, and
    no ``#`` (the callback appends a query parameter, which must not land in a
    fragment).
    Anything else, including an absent value, is refused rather than replaced
    with a default, so the caller learns its target was not used.
    """
    if not isinstance(value, str) or not value or len(value) > RETURN_TO_MAX_LENGTH:
        return None
    if not value.startswith("/") or value.startswith("//") or "\\" in value or "#" in value:
        return None
    if any(ord(c) <= 0x20 or ord(c) == 0x7F for c in value):
        return None
    if not url_has_allowed_host_and_scheme(value, allowed_hosts=None):
        return None
    return value


def find_accounts_for_email(email: str):
    """Every account that answers to ``email``, ignoring case only.

    An account answers to its own email (``User.email``), to the primary row of
    its address list and to every address it has confirmed. An address that is
    only listed, waiting for confirmation (one added on ``/accounts/email/``, or
    a pending email change), is not a match: nobody has shown yet that it
    belongs to that account. Once another account has confirmed the address,
    the link for the waiting row is refused (``email_change.
    settle_confirmed_address``), so an address is confirmed on one account at most.

    Deliberately NOT allauth's ``assess_unique_email``: that checks only
    ``EmailAddress`` rows with an exact match, so it misses admin-created users
    (``User.email`` set, no ``EmailAddress`` row) and any case variant. Both
    tables are checked here, case-insensitively — and nothing else is
    normalized: ``+tags`` and Gmail dots make genuinely different addresses,
    so stripping them would hand one person's account to another.

    Returns inactive accounts too; the caller decides what they mean (a
    deactivated match is never revealed — see the adapter).
    """
    from allauth.account.models import EmailAddress

    value = (email or "").strip()
    if not value:
        return get_user_model().objects.none()
    via_email_address = (
        EmailAddress.objects.filter(email__iexact=value)
        .filter(Q(verified=True) | Q(primary=True))
        .values("user_id")
    )
    return (
        get_user_model()
        .objects.filter(Q(email__iexact=value) | Q(pk__in=via_email_address))
        .distinct()
        .order_by("pk")
    )


def stash_pending_connect(
    request, provider: str, user_ids: list[int], identity: str = "", uid: str = ""
) -> None:
    """Remember that a collided OAuth attempt wanted to use ``provider``.

    ``user_ids`` are the active accounts the attempt collided with: the prompt
    is only ever offered to one of them (see ``clear_pending_connect_on_login``
    for the shared-browser case). ``identity`` is how the provider names the
    account that tried (its username, else its email) — the prompt shows it,
    so someone who sees an account they don't recognize can decline.
    ``uid`` is that provider account's id: the connect the prompt starts must
    come back with the *same* account (see ``pre_social_login``), so a
    different provider session live in a shared browser can't be attached.
    """
    request.session[PENDING_CONNECT_SESSION_KEY] = {
        "provider": provider,
        "identity": identity,
        "uid": uid,
        "user_ids": list(user_ids),
        "expires_at": time.time() + PENDING_CONNECT_TTL_SECONDS,
    }


def clear_pending_connect(request) -> None:
    session = getattr(request, "session", None)
    if session is not None:
        session.pop(PENDING_CONNECT_SESSION_KEY, None)


def clear_pending_connect_on_login(sender, request, user, **kwargs) -> None:
    """``user_logged_in`` receiver: drop a stash meant for someone else (#1314).

    The stash lives in the browser's session, which a shared or public
    browser hands from one person to the next. Django's login keeps session
    data across the key rotation, so without this a stash an attempt left
    behind would still be sitting there for whoever signs in next. Only the
    account(s) the attempt collided with may inherit it.
    """
    session = getattr(request, "session", None)
    if session is None:
        return
    data = session.get(PENDING_CONNECT_SESSION_KEY)
    if not isinstance(data, dict) or getattr(user, "pk", None) not in (data.get("user_ids") or []):
        session.pop(PENDING_CONNECT_SESSION_KEY, None)


def clear_pending_connect_on_logout(sender, request, user=None, **kwargs) -> None:
    """``user_logged_out`` receiver: a sign-out ends any pending prompt."""
    if request is not None:
        clear_pending_connect(request)


def get_pending_connect_data(request, user) -> dict | None:
    """The live stash for ``user``, or None.

    None when nothing is stashed, the stash expired (a closed tab just lets it
    lapse — nothing to clean up), it was stashed for a different account, or
    ``user`` has since connected that provider some other way.
    """
    from visiban.sessions import SessionUnavailable

    session = getattr(request, "session", None)
    if session is None or user is None or not user.is_authenticated:
        return None
    try:
        data = session.get(PENDING_CONNECT_SESSION_KEY)
    except SessionUnavailable:
        # Cache-only session outage (#2143). A request authenticated by that
        # session has already answered 503 in authentication, so this is a
        # token or PAT request that also sent the cookie: it is not refused
        # for an unreadable session it did not authenticate with, it just
        # gets no prompt (a prompt is offered to the session that stashed it).
        return None
    if not isinstance(data, dict):
        return None
    provider = data.get("provider")
    try:
        expired = float(data.get("expires_at", 0)) < time.time()
    except (TypeError, ValueError):
        expired = True
    if expired or not isinstance(provider, str) or user.pk not in (data.get("user_ids") or []):
        return None
    if user.socialaccount_set.filter(provider=provider).exists():
        return None
    return data


def get_pending_connect_provider(request, user) -> str | None:
    """The provider to offer ``user`` a connect prompt for, or None."""
    data = get_pending_connect_data(request, user)
    return data["provider"] if data else None


def get_pending_connect(request, user) -> tuple[str, str] | tuple[None, None]:
    """``(provider, identity)`` for the prompt, or ``(None, None)``."""
    data = get_pending_connect_data(request, user)
    if not data:
        return None, None
    identity = data.get("identity")
    return data["provider"], identity if isinstance(identity, str) and identity else None


def social_account_email(account) -> str | None:
    """Best-effort email for a connected account, from the provider payload.

    Only ever shown back to the account's own owner (Settings → Security). The
    shape of ``extra_data`` is provider-specific; OIDC nests claims under
    ``userinfo`` in allauth 65.x.
    """
    data = account.extra_data if isinstance(account.extra_data, dict) else {}
    email = data.get("email")
    if not email and isinstance(data.get("userinfo"), dict):
        email = data["userinfo"].get("email")
    return email if isinstance(email, str) and email else None


def connected_accounts_status(user) -> list[dict]:
    """One row per configured provider (plus any connected but unconfigured).

    An account connected through a provider the operator has since removed is
    still a way the user *had* to sign in, and still counts toward "keep at
    least one" — so it is listed rather than silently hidden.
    """
    accounts = list(user.socialaccount_set.order_by("date_joined", "pk"))
    by_provider: dict[str, object] = {}
    for account in accounts:
        by_provider.setdefault(account.provider, account)
    order = configured_provider_ids()
    order += [pid for pid in by_provider if pid not in order]
    rows = []
    for pid in order:
        account = by_provider.get(pid)
        # Both keys are always present (null when disconnected): the response
        # schema lists them as required, and absent-vs-null is a contract
        # choice that freezes at the 1.2 baseline (#1871).
        rows.append({
            "provider": pid,
            "connected": account is not None,
            "email": social_account_email(account) if account is not None else None,
            "connected_at": account.date_joined if account is not None else None,
        })
    return rows


def notify_provider_connected(sender, request, sociallogin, **kwargs) -> None:
    """``social_account_added`` receiver: tell a no-password account that a provider was connected (#1710).

    allauth sends ``social_account_added`` only from ``SocialLogin.connect``,
    so this fires for a provider connected to an existing account and never
    for a provider sign-in or a social signup. An account with a usable
    password confirms it before connecting (``SocialRegistrationAdapter.
    _require_recent_authentication``); an account without one has nothing to
    confirm, so its primary address is told instead and its owner can act on
    a connection they did not make.

    Sent after commit, so a connect that rolls back sends nothing and a slow
    mail server holds no transaction open. The callback captures the user id
    only and re-reads everything it needs.
    """
    from django.db import transaction

    user = getattr(sociallogin, "user", None)
    user_id = getattr(user, "pk", None)
    if user_id is None or user.has_usable_password():
        return
    transaction.on_commit(lambda: send_provider_connected_notice(user_id))


def primary_notice_address(user) -> str | None:
    """The account's primary address: the primary ``EmailAddress`` row, else ``User.email``."""
    from allauth.account.models import EmailAddress

    primary = (
        EmailAddress.objects.filter(user_id=user.pk, primary=True)
        .values_list("email", flat=True)
        .first()
    )
    return primary or (user.email or None)


def send_provider_connected_notice(user_id: int) -> None:
    """Send the fixed-text "a sign-in provider was connected" notice to *user_id*'s primary address.

    The content is fixed text: the site name and a neutral greeting, with no
    provider account name, no user-controlled strings and no link. Skipped
    when the account no longer exists, has since set a password, or has no
    address. Never raises, so a mail failure cannot turn a committed connect
    into an error; failures are logged by user id and exception type only,
    never by address.
    """
    import logging

    from django.core.mail import EmailMessage, get_connection
    from django.template.loader import render_to_string

    from boards.notifications_email import _flatten_subject
    from visiban.invite_email import SITE_NAME

    logger = logging.getLogger(__name__)
    user = get_user_model().objects.filter(pk=user_id).first()
    if user is None or user.has_usable_password():
        return
    address = primary_notice_address(user)
    if not address:
        return
    context = {"site_name": SITE_NAME}
    connection = None
    try:
        connection = get_connection(
            fail_silently=False,
            timeout=getattr(settings, "NOTIFICATION_EMAIL_TIMEOUT", 10),
        )
        EmailMessage(
            subject=_flatten_subject(
                render_to_string("accounts/email/provider_connected_notice_subject.txt", context)
            ),
            body=render_to_string("accounts/email/provider_connected_notice_message.txt", context),
            to=[address],
            connection=connection,
        ).send(fail_silently=False)
    except Exception as exc:  # noqa: BLE001 - a notice must never fail the connect
        logger.warning(
            "social_connect.notice_failed user_id=%s exc=%s", user_id, type(exc).__name__
        )
    finally:
        if connection is not None:
            try:
                connection.close()
            except Exception:  # noqa: BLE001 - closing is best-effort
                pass
