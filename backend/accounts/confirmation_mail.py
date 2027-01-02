"""Sending the link that confirms an account email, and how often (#3647).

Three kinds of request lead to a link, and each has its own allowance per address:

- **a sign-in**: the password was right, or a linked provider vouched for the
  person, and the account email still has to be confirmed
  (``accounts.sign_in_confirmation``). A signed-in site admin who asks for a link
  to their own address counts here too (``claim_admin_link``);
- **an email change**: a signed-in person changes their email to the address,
  adds it on ``/accounts/email/``, or asks for that link again
  (``send_email_change_link``);
- **a request from anyone**: ``POST /auth/registration/resend-email/``, and
  another registration for an address that is in use.

Together an address gets at most ``3 * LINKS_PER_HOUR`` of these an hour, plus
the one mail a new account gets when it registers. Each kind counts only its
own.

Registrations also keep allauth's own ``confirm_email`` limit, one mail per
address and cooldown. Nothing else uses it.

Password-reset mail has an allowance of its own, ``LINKS_PER_HOUR`` per
recipient (``claim_reset_mail``).

allauth hashes the address before it becomes a cache key, and nothing in this
module logs one.
"""

import functools
import logging
import threading

from django.conf import settings

from visiban.mail import database_released_while_sending

logger = logging.getLogger(__name__)

# Per address and hour, for each of the four kinds separately.
LINKS_PER_HOUR = 5

# Requests handled at the same time in one process. A request above it is
# dropped with a log line; the person can ask again.
MAX_RESENDS_IN_FLIGHT = 8
_resend_slots = threading.BoundedSemaphore(MAX_RESENDS_IN_FLIGHT)
# Registration mail has its own slots, so resend requests don't use them up.
_registration_slots = threading.BoundedSemaphore(MAX_RESENDS_IN_FLIGHT)

_APP = "visiban.confirmation_mail"


def cooldown_seconds() -> int:
    """How long to wait before asking for another link: allauth's own setting, 180 by default."""
    return getattr(settings, "ACCOUNT_EMAIL_CONFIRMATION_COOLDOWN", 180) or 0


def _claim(action, email, rate) -> bool:
    """Count one mail for *email* under *action*, or return False when *rate* is used up."""
    from allauth.core.internal import ratelimit

    # Every rate is per key, so allauth never reads the request.
    return bool(
        ratelimit.consume(
            None, app=_APP, action=action, config={action: rate}, key=email.lower(), limit_get=True
        )
    )


def _claim_cooldown(action, email) -> bool:
    cooldown = cooldown_seconds()
    return not cooldown or _claim(action, email, f"1/{cooldown}s/key")


def claim_sign_in_link(email) -> bool:
    """Whether a sign-in may send *email* a link now. Call it only after the credentials were accepted."""
    return _claim_cooldown("sign_in", email) and _claim("sign_in_hour", email, f"{LINKS_PER_HOUR}/h/key")


def claim_admin_link(email) -> int:
    """Claim a link a signed-in site admin asked for: 0 when it may be sent, else seconds to wait.

    It spends the sign-in allowance, since the person has already signed in. The
    wait is an upper bound: it is the length of the limit that refused.
    """
    if not _claim_cooldown("sign_in", email):
        return cooldown_seconds()
    if not _claim("sign_in_hour", email, f"{LINKS_PER_HOUR}/h/key"):
        return 3600
    return 0


def claim_email_change_link(email) -> bool:
    """Whether a signed-in person's email change may send *email* a link now."""
    return _claim_cooldown("email_change", email) and _claim(
        "email_change_hour", email, f"{LINKS_PER_HOUR}/h/key"
    )


def send_email_change_link(request, address) -> bool:
    """Send a signed-in person the link for an address they are adding or changing to.

    Takes the place of allauth's ``send_verification_email_to_address``. False when the allowance is used up: nothing is
    sent, and links sent earlier still work. A failed send raises,
    unless the caller defers account mail to the commit, which logs it.
    """
    from allauth.account.internal.flows.email_verification import (
        add_email_verification_sent_message,
    )

    if not claim_email_change_link(address.email):
        return False
    send_link(request, address)
    add_email_verification_sent_message(request, address.email, signup=False)
    return True


def claim_public_mail(email) -> bool:
    """Whether a request from anyone may still mail *email* this hour."""
    return _claim("public_hour", email, f"{LINKS_PER_HOUR}/h/key")


def claim_resend(email) -> bool:
    """Whether the resend endpoint may send *email* a link now."""
    return _claim_cooldown("resend", email) and claim_public_mail(email)


def claim_reset_mail(email) -> bool:
    """Whether a password-reset request may still mail *email* this hour.

    Its own allowance, so reset requests and confirmation links don't use up
    each other's.
    """
    return _claim("reset_hour", email, f"{LINKS_PER_HOUR}/h/key")


def send_link(request, address) -> None:
    """Send *address* its confirmation link. The caller has claimed it."""
    from allauth.account import signals

    confirmation = address.send_confirmation(request)
    signals.email_confirmation_sent.send(
        sender=confirmation.__class__, request=request, confirmation=confirmation, signup=False
    )


def address_to_confirm(email):
    """The unconfirmed ``EmailAddress`` a resend for *email* is about, or None.

    Letter case doesn't matter. An active account whose own email this is comes
    first, and gets a row if it has none (an account an administrator created).
    Otherwise it is an address an active account added and has not confirmed.
    None when no active account uses the address, or when it is already
    confirmed on some account: a second link could not be used.
    """
    from allauth.account.models import EmailAddress
    from django.contrib.auth import get_user_model

    User = get_user_model()
    email = (email or "").strip().lower()
    if not email:
        return None
    rows = EmailAddress.objects.filter(email__iexact=email)
    if rows.filter(verified=True).exists():
        return None
    owner = User.objects.filter(email__iexact=email, is_active=True).order_by("pk").first()
    if owner is None:
        return rows.filter(user__is_active=True).order_by("-primary", "pk").first()
    return account_address(owner)


def account_address(user):
    """The ``EmailAddress`` row of *user*'s own account email, added when it is missing.

    None when the account is gone, inactive, or its email is blank or no longer
    the one on *user*.
    """
    from allauth.account.models import EmailAddress
    from django.db import transaction

    from .credentials import lock_user_row

    email = (user.email or "").strip().lower()
    if not email:
        return None
    with transaction.atomic():
        # Re-read under the lock an email change takes, so that a row is never
        # added for an address the account has just left.
        try:
            locked = lock_user_row(user)
        except type(user).DoesNotExist:
            return None
        if not locked.is_active or (locked.email or "").strip().lower() != email:
            return None
        return EmailAddress.objects.filter(user=locked, email__iexact=email).order_by(
            "pk"
        ).first() or EmailAddress.objects.create(
            user=locked, email=email, primary=False, verified=False
        )


def confirmed_elsewhere(address) -> bool:
    """Whether another account has confirmed *address*, so that a link for it could not be used."""
    from allauth.account.models import EmailAddress

    return (
        EmailAddress.objects.filter(email__iexact=address.email, verified=True)
        .exclude(user_id=address.user_id)
        .exists()
    )


def resend_link(email) -> None:
    """Send *email* its confirmation link again, if it is waiting for one. Never raises."""
    from .adapter import account_mail_timeout

    try:
        address = address_to_confirm(email)
        if address is None or not claim_resend(address.email):
            return
        with account_mail_timeout(getattr(settings, "NOTIFICATION_EMAIL_TIMEOUT", 10)):
            with database_released_while_sending():
                send_link(None, address)
    except Exception as exc:  # noqa: BLE001 - the request has been answered
        # Only the class: some mail servers echo protocol lines in the error
        # text, and the address is personal data.
        logger.warning("confirmation_mail.resend_failed exc=%s", type(exc).__name__)


def _run_in_thread(task, slots) -> None:
    from django.db import connections

    try:
        task()
    finally:
        try:
            connections.close_all()
        finally:
            slots.release()


def _run_outside_request(task, slots, dropped_event) -> None:
    """Run *task* on a short-lived daemon thread, as notification email is sent.

    *task* handles its own errors. Best effort: it is dropped with a log line
    when every slot is taken or no thread can start, and a worker that stops can
    lose it. With ``NOTIFICATION_EMAIL_ASYNC`` off it runs inline (tests).
    """
    if not getattr(settings, "NOTIFICATION_EMAIL_ASYNC", True):
        task()
        return
    if not slots.acquire(blocking=False):
        logger.warning("%s reason=busy", dropped_event)
        return
    try:
        threading.Thread(
            target=_run_in_thread, args=(task, slots), name="visiban-confirmation-mail", daemon=True
        ).start()
    except Exception as exc:  # noqa: BLE001 - no thread available; same answer as a lost mail
        slots.release()
        logger.warning("%s reason=%s", dropped_event, type(exc).__name__)


def queue_resend(email) -> None:
    """Handle a resend request outside the response.

    The lookup, the limits per address and the mail all happen there, so the
    caller is not kept waiting on the mail server and every request gets one
    answer.
    """
    _run_outside_request(
        functools.partial(resend_link, email), _resend_slots, "confirmation_mail.resend_dropped"
    )


def queue_registration_mail(deliver) -> None:
    """Send a registration's mail outside the request. *deliver* is already rendered."""

    def task():
        with database_released_while_sending():
            deliver()

    _run_outside_request(task, _registration_slots, "confirmation_mail.registration_mail_dropped")
