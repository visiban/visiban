"""Changing the site setting "Require email confirmation" (#3647).

``accounts.email_confirmation`` reads which mode is in effect. This module holds
the rules for changing the stored value, shared by the admin API, the Django
admin form and the automatic turn-on, so that the three cannot disagree.

Turning the setting on locks out everybody whose address is not confirmed, so it
is refused unless the administrator doing it has a confirmed address and Visiban
can send the mail the others will need.
"""

import logging

from django.conf import settings
from django.contrib.auth import get_user_model
from django.db import transaction
from django.db.models import Exists, OuterRef
from django.db.models.functions import Lower, Trim

from visiban.mail import account_mail_available

from .email_confirmation import MANDATORY, OPTIONAL, configured_email_verification
from .models import AdminActionLog, SiteSetting, record_site_setting_changes, snapshot_site_setting
from .sign_in_confirmation import account_email_is_confirmed

logger = logging.getLogger(__name__)

FIELD = "require_email_confirmation"

# Where the mode in effect comes from.
SOURCE_ENVIRONMENT = "environment"
SOURCE_STORED = "stored"
SOURCE_DEFAULT = "default"
SOURCES = (SOURCE_ENVIRONMENT, SOURCE_STORED, SOURCE_DEFAULT)

# Why the setting cannot be turned on. Part of the API: add, never rename.
BLOCKED_PINNED = "pinned"
BLOCKED_DEMO_MODE = "demo_mode"
BLOCKED_MAIL_UNAVAILABLE = "mail_unavailable"
BLOCKED_OWN_EMAIL_UNCONFIRMED = "own_email_unconfirmed"
BLOCKED_MESSAGES = {
    BLOCKED_PINNED: (
        "The EMAIL_VERIFICATION environment variable sets this on the server, so it can't be "
        "changed here."
    ),
    BLOCKED_DEMO_MODE: "Email confirmation can't be turned on in demo mode.",
    BLOCKED_MAIL_UNAVAILABLE: (
        "Visiban can't send email yet, so nobody could confirm an address. Set up email first."
    ),
    BLOCKED_OWN_EMAIL_UNCONFIRMED: (
        "Confirm your own email address first, or you could not sign in again."
    ),
}


def mode_for(setting) -> str:
    """The mode in effect with *setting* as the stored row, whatever this request read earlier."""
    configured = configured_email_verification()
    if configured is not None:
        return configured
    return MANDATORY if setting.require_email_confirmation else OPTIONAL


def source_for(setting) -> str:
    if configured_email_verification() is not None:
        return SOURCE_ENVIRONMENT
    return SOURCE_DEFAULT if setting.require_email_confirmation is None else SOURCE_STORED


def blocked_reason(actor):
    """Why *actor* could not turn the setting on now, or None.

    The order is the order in which an administrator has to fix them. No actor
    counts as an unconfirmed one.
    """
    if configured_email_verification() is not None:
        return BLOCKED_PINNED
    if getattr(settings, "DEMO_MODE", False):
        return BLOCKED_DEMO_MODE
    if not account_mail_available():
        return BLOCKED_MAIL_UNAVAILABLE
    if actor is None or not account_email_is_confirmed(actor):
        return BLOCKED_OWN_EMAIL_UNCONFIRMED
    return None


def change_refusal(actor, value, setting):
    """The message that refuses changing *setting* to *value*, or None when it is allowed.

    Only a change is judged: a client that sends back the value it read is
    accepted. Call it before the row lock for a quick answer and again with the
    locked row, because the answer depends on what is stored.
    """
    if configured_email_verification() is not None:
        if value == (mode_for(setting) == MANDATORY):
            return None
        return BLOCKED_MESSAGES[BLOCKED_PINNED]
    if not value or setting.require_email_confirmation:
        return None
    reason = blocked_reason(actor)
    return BLOCKED_MESSAGES[reason] if reason else None


def should_store(value, setting) -> bool:
    """Whether an accepted *value* is written.

    Not while the environment decides: the value sent back is then the
    environment's, not an administrator's choice. ``False`` on a row that holds
    null is written, because it is a decision and it ends the automatic turn-on.
    """
    return configured_email_verification() is None and value is not setting.require_email_confirmation


def confirmation_counts() -> dict:
    """How many active accounts the setting would ask to confirm an address.

    The rule is ``account_email_is_confirmed`` in SQL. An account without an
    address is counted apart, because it cannot confirm one.
    """
    from allauth.account.models import EmailAddress

    confirmed = EmailAddress.objects.annotate(address=Lower("email")).filter(
        user=OuterRef("pk"), verified=True, address=OuterRef("account_email")
    )
    active = (
        get_user_model()
        .objects.filter(is_active=True)
        .annotate(account_email=Lower(Trim("email")))
    )
    unconfirmed = active.exclude(account_email="").filter(~Exists(confirmed))
    return {
        "unconfirmed_active_users": unconfirmed.count(),
        "unconfirmed_site_admins": unconfirmed.filter(is_site_admin=True).count(),
        "active_users_without_email": active.filter(account_email="").count(),
    }


def link_requested_by(actor, setting) -> bool:
    """Whether a link *actor* asked for would turn the setting on once it is opened."""
    return (
        configured_email_verification() is None
        and setting.require_email_confirmation is None
        and setting.email_confirmation_requested_by == actor.pk
    )


def record_link_request(actor) -> bool:
    """Note that *actor* asked for a link while nobody has decided. True when it was noted."""
    if configured_email_verification() is not None:
        return False
    SiteSetting.get()  # The row may not exist yet on a new install.
    return bool(
        SiteSetting.objects.filter(pk=1, require_email_confirmation__isnull=True).update(
            email_confirmation_requested_by=actor.pk
        )
    )


def recorded_link_request():
    """The id of the user whose link request is recorded, or None."""
    return (
        SiteSetting.objects.filter(pk=1)
        .values_list("email_confirmation_requested_by", flat=True)
        .first()
    )


def withdraw_link_request(actor, previous) -> None:
    """Undo ``record_link_request`` for a link that was never sent.

    *previous* is what was recorded before it, so an earlier request stays. A
    conditional UPDATE: a request recorded since by someone else is left alone.
    """
    SiteSetting.objects.filter(pk=1, email_confirmation_requested_by=actor.pk).update(
        email_confirmation_requested_by=previous
    )


def forget_link_request(user_id) -> None:
    """Drop the user's request, because their account email is now a different address.

    They asked for a link to the previous one. Confirming the new address later
    is about that address, not about the setting, so it must not turn it on.
    Called by the ``User`` save receiver, which every route that writes the
    address goes through, once the change has committed. A conditional UPDATE:
    it touches the row only when this user is the one who asked.
    """
    SiteSetting.objects.filter(pk=1, email_confirmation_requested_by=user_id).update(
        email_confirmation_requested_by=None
    )


def turn_on_after_link(email_address) -> bool:
    """Turn the setting on when the confirmed link is the one an administrator asked for.

    For ``RegistrationAdapter.confirm_email`` only, which stands for a person
    opening a link this install mailed: that is the proof that mail is
    delivered. A confirmation by a sign-in provider or by an operator proves
    nothing about mail and must not come here.

    The confirmation is already committed. Nothing here may undo it or fail the
    request, so an error is logged and the administrator can still use the
    switch. An explicit choice always wins: the row is judged under its lock and
    only a null is replaced.
    """
    try:
        user_id = email_address.user_id
        if user_id is None or configured_email_verification() is not None:
            return False
        # Most confirmations are not an administrator's: one unlocked read ends here.
        if not SiteSetting.objects.filter(
            pk=1, require_email_confirmation__isnull=True, email_confirmation_requested_by=user_id
        ).exists():
            return False
        with transaction.atomic():
            setting = (
                SiteSetting.objects.select_for_update()
                .filter(
                    pk=1,
                    require_email_confirmation__isnull=True,
                    email_confirmation_requested_by=user_id,
                )
                .first()
            )
            if setting is None:
                return False
            # Read again: the account may have been changed since the link was sent.
            user = (
                get_user_model()
                .objects.filter(pk=user_id, is_active=True, is_site_admin=True)
                .first()
            )
            confirmed = (email_address.email or "").strip().lower()
            if user is None or not confirmed or (user.email or "").strip().lower() != confirmed:
                return False
            if blocked_reason(user) is not None:
                return False
            before = snapshot_site_setting(setting)
            setting.require_email_confirmation = True
            setting.save(update_fields=[FIELD])
            record_site_setting_changes(
                before=before, after=setting, actor=user, source=AdminActionLog.Source.EMAIL_LINK
            )
        return True
    except Exception as exc:  # noqa: BLE001 - see docstring
        # Only the class: the text of a database error can hold row values.
        logger.warning("email_confirmation.turn_on_failed exc=%s", type(exc).__name__)
        return False
