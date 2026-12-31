"""Whether the account email has to be confirmed before a sign-in (#3649).

Under ``EMAIL_VERIFICATION=mandatory`` every sign-in route asks the same
question: is the account's own email (``User.email``) a confirmed address of
the account? A second address on the account does not answer it, because mail,
notices and password resets all go to the account email.

The callers are ``serializers.LoginSerializer`` (``POST /api/v1/auth/login/``)
and ``adapter.RegistrationAdapter.pre_login`` (allauth's sign-in page and every
provider). ``/admin/login/`` is Django's own view and stays outside the rule on
purpose, so staff can still reach the admin when no mail can be sent.
"""

import logging

from django.db import transaction

from .email_change import email_verification_mandatory

logger = logging.getLogger(__name__)

# The ``code`` that names this state to a client: on the login and registration
# API, and as the ``auth_error`` of a redirect.
EMAIL_UNVERIFIED_CODE = "email_unverified"


def account_email_is_confirmed(user) -> bool:
    """Whether *user*'s own email is a confirmed address of theirs, ignoring case.

    allauth stores addresses in lowercase while ``User.email`` keeps the case it
    was typed with (#3449). A blank email is never confirmed: there is no
    address to have proven.
    """
    from .forms import _has_verified_email

    email = (user.email or "").strip()
    return bool(email) and _has_verified_email(user, email)


def sign_in_needs_confirmation(user) -> bool:
    """Whether *user* has to confirm the account email before signing in."""
    return email_verification_mandatory() and not account_email_is_confirmed(user)


def send_sign_in_confirmation(request, user) -> None:
    """Send the confirmation link for a sign-in that is refused until it is used.

    Call it only once the credentials are known to be right: the link has an
    allowance per address of its own (``confirmation_mail.claim_sign_in_link``),
    which only accepted credentials spend. An account email that has no ``EmailAddress`` row yet gets an
    unverified one. A blank account email is sent nothing: allauth would pick
    another address of the account, and confirming that one does not answer the
    question this module asks.

    A mail failure is logged and never raised: the sign-in is refused either
    way, with the same answer.
    """
    from allauth.account.adapter import get_adapter
    from allauth.account.internal.flows.email_verification import (
        add_email_verification_sent_message,
        get_address_for_login,
    )
    from allauth.account.models import Login

    from .confirmation_mail import claim_sign_in_link, send_link

    # Lowercase, as allauth stores and looks up every address: a row created
    # here has to be found again by its email.
    email = (user.email or "").strip().lower()
    if not email:
        return
    try:
        address = get_address_for_login(Login(user=user, email=email))
        if address is None or address.verified:
            return
        if not get_adapter(request).should_send_confirmation_mail(request, address, False):
            return
        if not claim_sign_in_link(address.email):
            return
        send_link(request, address)
        add_email_verification_sent_message(request, address.email, signup=False)
    except Exception as exc:  # noqa: BLE001 - see docstring
        # Only the class: some mail servers echo protocol lines in the error
        # text, and the address is personal data.
        logger.warning(
            "sign_in_confirmation.send_failed user_id=%s exc=%s", user.pk, type(exc).__name__
        )


def confirm_account_email(user, *, request=None, on_confirmed=None) -> bool:
    """Mark *user*'s account email confirmed without a link. True when this call confirmed it.

    For a caller that knows by other means that the address is the person's: a
    linked provider that verified it, or an operator
    (``manage.py confirm_account_email``). It writes what a followed link writes
    (``settle_confirmed_address``) and then sends ``email_confirmed``, so an
    invite reserved for the address is granted. It does not go through
    ``RegistrationAdapter.confirm_email``, which stands for a person opening a
    link this install mailed: nothing here shows that mail is delivered.

    False, with nothing confirmed, when the account is gone, its email is blank,
    already confirmed or no longer the one on *user*, or when another account has
    confirmed the address. *on_confirmed* runs in the same transaction as the
    confirmation. The signal follows the transaction, because its receivers lock
    board and group rows.
    """
    from allauth.account.models import EmailAddress
    from allauth.account.signals import email_confirmed
    from django.contrib.auth import get_user_model
    from django.http import Http404

    from .credentials import lock_user_row
    from .email_change import settle_confirmed_address
    from .signup_lock import lock_signup_email

    email = (user.email or "").strip().lower()
    if not email or user.pk is None:
        return False
    with transaction.atomic():
        # The address, then the user row: see ``signup_lock`` for the order.
        lock_signup_email(email)
        try:
            locked = lock_user_row(user)
        except get_user_model().DoesNotExist:
            return False
        if (locked.email or "").strip().lower() != email or account_email_is_confirmed(locked):
            return False
        address = EmailAddress.objects.filter(user=locked, email__iexact=email).order_by("pk").first()
        if address is None:
            address = EmailAddress.objects.create(user=locked, email=email, primary=False, verified=False)
        try:
            if not settle_confirmed_address(address):
                return False
        except Http404:
            return False
        if on_confirmed is not None:
            on_confirmed()
    email_confirmed.send(sender=EmailAddress, request=request, email_address=address)
    return True
