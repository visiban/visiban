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

from .email_change import email_verification_mandatory

logger = logging.getLogger(__name__)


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

    Call it only once the credentials are known to be right. This is allauth's
    own send for a sign-in, so the link shares its cooldown per address
    (``ACCOUNT_EMAIL_CONFIRMATION_COOLDOWN``) with every other confirmation
    mail. An account email that has no ``EmailAddress`` row yet gets an
    unverified one. A blank account email is sent nothing: allauth would pick
    another address of the account, and confirming that one does not answer the
    question this module asks.

    A mail failure is logged and never raised: the sign-in is refused either
    way, with the same answer.
    """
    from allauth.account.internal.flows.email_verification import send_verification_email_at_login
    from allauth.account.models import Login

    # Lowercase, as allauth stores and looks up every address: a row created
    # here has to be found again by its email.
    email = (user.email or "").strip().lower()
    if not email:
        return
    try:
        send_verification_email_at_login(request, Login(user=user, email=email))
    except Exception as exc:  # noqa: BLE001 - see docstring
        # Only the class: some mail servers echo protocol lines in the error
        # text, and the address is personal data.
        logger.warning(
            "sign_in_confirmation.send_failed user_id=%s exc=%s", user.pk, type(exc).__name__
        )
