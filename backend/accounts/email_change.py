"""Self-service email change under ``EMAIL_VERIFICATION=mandatory`` (#1273).

``PATCH /auth/me/`` (and dj-rest-auth's ``/auth/user/``) keep ``email``
writable — that is part of the 1.0 API contract. But on an install that
requires verified addresses, writing the new value straight to ``User.email``
would let an account adopt an address nobody has proved they own, and then
receive that address's mail (notifications, password resets) and log in with
it. So under ``mandatory`` the change is held as an unverified, non-primary
allauth ``EmailAddress`` row plus allauth's normal confirmation email, and
``User.pending_email_address`` points at that row. ``User.email`` is left
alone until the link is followed.

The pointer is what makes a row a change request. "Unverified and
non-primary" alone is not enough: social signup imports unverified secondary
addresses, and allauth's /accounts/email/ page can add them, and neither is a
change the user asked for here. Only the tracked row is reported, replaced,
or promoted.

Confirmation needs no new endpoint: the link goes through the existing SPA
``/confirm-email/<key>`` route and ``POST /auth/registration/verify-email/``,
i.e. allauth's ``verify_email`` flow. An account with an email keeps a primary row
for it (``ensure_primary_row_for_account_email``), and
``settle_confirmed_address`` below makes the tracked address the account
email before allauth reports the confirmation (``email_confirmed``). ``ACCOUNT_CHANGE_EMAIL`` itself is deliberately not
turned on: its ``add_new_email`` treats *any* unverified row as the pending
change and deletes it (the same inference problem as above), which would also delete (and blank ``User.email`` for)
an account whose current primary address simply was never verified.

A pending change can be withdrawn or its link re-sent from Settings (#1293):
``DELETE /auth/me/pending-email/`` and ``POST /auth/me/pending-email/resend/``
call ``cancel_email_change`` and ``resend_email_change`` below. An address
another account has already verified can never be confirmed here
(``ACCOUNT_UNIQUE_EMAIL``); the verify-email endpoint answers that with a 409
to the link holder only (see ``accounts.views.VerifyEmailView``).

Email addresses are personal data: nothing in this module logs one.
"""

from django.conf import settings
from django.core.exceptions import ValidationError
from django.db import transaction

from .email_confirmation import email_confirmation_required


def email_verification_mandatory() -> bool:
    """Whether addresses must be confirmed; the name most callers import (#3647)."""
    return email_confirmation_required()


def _set_pending_pointer(user, address) -> None:
    """Point ``user.pending_email_address`` at ``address`` (or clear it), in DB and in memory.

    A queryset update rather than ``user.save()``: allauth's ``set_as_primary``
    saves its own copy of the user, and a full save here from a stale instance
    would race it.
    """
    from django.contrib.auth import get_user_model

    get_user_model().objects.filter(pk=user.pk).update(pending_email_address=address)
    user.pending_email_address = address


def _lock_pending_state(user) -> None:
    """Serialize this user's email-change writes and re-read the pointer under the lock (#1303).

    Two concurrent requests that each read the pointer, drop that row and
    create a new one would each leave a different unverified row behind, and
    only one of them would be tracked: an orphan that cancel cannot tell from
    a secondary address the user wants. Taking the user-row lock
    (``credentials.lock_user_row``, the lock every credential change uses)
    before the pointer is read makes the read, the delete and the create one
    critical section per user. The in-memory pointer is refreshed from the
    locked row because the instance was loaded before the lock was won.
    Must be called inside ``transaction.atomic()``; SQLite has no row locks,
    so there it is a plain read.
    """
    from .credentials import lock_user_row

    user.pending_email_address_id = lock_user_row(user).pending_email_address_id


def _drop_tracked_row(user, keep_pk=None) -> None:
    """Delete the row this flow is tracking for ``user`` (unless it is ``keep_pk``).

    Only the tracked row is ever deleted — never an unverified secondary address
    that social signup or allauth's /accounts/email/ page created — and only
    while it is still unverified and non-primary, as a guard against a pointer
    that has drifted onto a row that has since been confirmed.
    """
    from allauth.account.models import EmailAddress

    tracked_pk = user.pending_email_address_id
    if tracked_pk is None or tracked_pk == keep_pk:
        return
    EmailAddress.objects.filter(
        pk=tracked_pk, user=user, verified=False, primary=False
    ).delete()


def get_pending_email(user) -> str | None:
    """The address ``user`` asked to change to and has not yet confirmed, or None.

    No query at all for the common case of no change in flight.
    """
    from allauth.account.models import EmailAddress

    if user.pending_email_address_id is None:
        return None
    return (
        # Scoped to the user as well as the pk: if the row were ever reassigned to
        # another account (e.g. by an admin), it must not surface here.
        EmailAddress.objects.filter(
            pk=user.pending_email_address_id, user_id=user.pk, verified=False
        )
        .values_list("email", flat=True)
        .first()
    )


def cancel_email_change(user) -> None:
    """Withdraw ``user``'s pending email change, if any.

    Reached by PATCHing ``email`` back to the current address, or by
    ``DELETE /auth/me/pending-email/`` (#1293): the tracked row is deleted (so
    its link stops working) and the pointer cleared.
    """
    with transaction.atomic():
        _lock_pending_state(user)
        if user.pending_email_address_id is None:
            return
        _drop_tracked_row(user)
        _set_pending_pointer(user, None)


def withdraw_unconfirmed_addresses(user) -> None:
    """Withdraw every address change *user*'s account has not confirmed (#3345).

    Run by the password follow-ups in ``accounts.credentials``: a new password
    ends what was started under the old one. The pending email change goes
    first, then any other address that was added but never confirmed (for
    example on allauth's /accounts/email/ page), because its link may still be
    opened, and password reset accepts a confirmed address. An address already
    confirmed stays, and so does the row for the account email itself,
    which can be unverified and non-primary on ``optional``/``none`` installs.

    The email is read from the locked row, not from *user*, which the caller
    may have loaded before a concurrent email change committed.
    """
    from allauth.account.models import EmailAddress

    from .credentials import lock_user_row

    with transaction.atomic():
        email = lock_user_row(user).email
        cancel_email_change(user)
        unconfirmed = EmailAddress.objects.filter(user_id=user.pk, verified=False)
        if email:
            unconfirmed = unconfirmed.exclude(email__iexact=email)
        unconfirmed.delete()


def keep_only_account_email(user_id: int, email: str) -> None:
    """Delete every address row of the account but the one for *email*, its account email.

    The row for *email* stays as it is, or is added unverified, and is the
    primary one. The caller holds the user-row lock. A missing account or a
    blank address raises: every row would count as another address.
    """
    from allauth.account.models import EmailAddress

    from .forms import same_address

    if user_id is None or not (email or "").strip():
        raise ValueError("keep_only_account_email needs an account and its email")
    others = [
        pk for pk, address in EmailAddress.objects.filter(user_id=user_id).values_list("pk", "email")
        if not same_address(address, email)
    ]
    EmailAddress.objects.filter(pk__in=others).delete()
    _make_primary_row(user_id, email)


def reconcile_addresses_after_email_write(user, previous_email: str) -> None:
    """Drop the address rows a direct write of ``User.email`` left behind (#3343).

    Called from ``accounts.signals`` after a save moved ``User.email`` off
    *previous_email*, so the profile API, the Django admin and any other
    ``save()`` of the column are covered. Password reset, sign-in matching and
    account notices all read ``EmailAddress``, so an address the account no
    longer uses must not keep a row there.

    allauth's own flows (``EmailAddress.set_as_primary``, signup) write the
    primary row first and then copy it to ``User.email``. When the primary row
    already holds the new address, a row for the previous address that was never
    confirmed is deleted; the others are addresses the user manages and stay,
    unless the new address is unconfirmed (below). Otherwise the column was written on
    its own: the old primary row and any row for the previous address are
    deleted, the row for the new address becomes the primary one, and a change
    still awaiting confirmation is withdrawn, so it cannot later replace the
    address just written.

    When the account had not confirmed the new address, no other address stays,
    confirmed or not: an account with an unconfirmed email has no second
    address, the rule ``forms.VisibanAddEmailForm`` applies when one is added.
    An unconfirmed one goes too, because its link could still be opened. When
    the new address was already confirmed here, or the email is now blank, the
    others stay. "Make Primary" is not a direct write: it keeps the addresses
    the user manages when the one promoted is confirmed, and applies the same
    rule itself when it is not (``views.VisibanEmailView._action_primary``).

    A new address without a row gets one, unverified: writing the column proves
    nothing about the mailbox. It is needed because allauth makes the next
    address the user confirms the primary one, and copies it to ``User.email``,
    on an account that has no primary row.

    The email is read from the locked row, not from *user*: of two overlapping
    saves, the one reconciled last is not always the one written last.
    """
    from allauth.account.models import EmailAddress
    from django.db.models import Q

    from .credentials import lock_user_row
    from .forms import same_address

    rows = EmailAddress.objects.filter(user_id=user.pk)
    with transaction.atomic():
        new_email = (lock_user_row(user).email or "").strip()
        if new_email and rows.filter(primary=True, email__iexact=new_email).exists():
            if previous_email:
                rows.filter(
                    primary=False, verified=False, email__iexact=previous_email.strip()
                ).delete()
            # The primary row can already hold an address nobody confirmed, or
            # one that only the database's case folding equates with the new one.
            confirmed = rows.filter(verified=True).values_list("email", flat=True)
            if not any(same_address(address, new_email) for address in confirmed):
                keep_only_account_email(user.pk, new_email)
                cancel_email_change(user)
            return
        stale = Q(primary=True)
        if previous_email:
            stale |= Q(email__iexact=previous_email.strip())
        rows.filter(stale).exclude(email__iexact=new_email).delete()
        if new_email:
            _make_primary_row(user.pk, new_email)
            # Compared as the reset forms do, not with the database's case folding.
            confirmed = rows.filter(verified=True).values_list("email", flat=True)
            if not any(same_address(address, new_email) for address in confirmed):
                keep_only_account_email(user.pk, new_email)
        # Last, so that a tracked row just made primary is kept and only the
        # pointer to it is cleared.
        cancel_email_change(user)


def _make_primary_row(user_id: int, email: str) -> None:
    """Make the row for *email* the primary one, adding it unverified if there is none.

    For an account with no primary row for another address. ``verified`` is never set here: being
    the account email proves nothing about the mailbox. The caller holds the
    user-row lock.
    """
    from allauth.account.models import EmailAddress

    rows = EmailAddress.objects.filter(user_id=user_id)
    # A row that is already primary stays it: an account has at most one.
    current = rows.filter(email__iexact=email).order_by("-primary", "-verified", "pk").first()
    if current is not None:
        rows.filter(pk=current.pk).update(primary=True)
    else:
        # Lowercase, as allauth stores and looks up every address.
        EmailAddress.objects.create(
            user_id=user_id, email=email.lower(), primary=True, verified=False
        )


def ensure_primary_row_for_account_email(email_address) -> None:
    """Keep a primary row for the account email when *email_address* is confirmed (#3446).

    Confirming a secondary address adds it to the account and leaves the
    account email as it is. ``settle_confirmed_address`` calls this for every
    account.

    Nothing to do when the account already has a primary row, when its email is
    blank (the confirmed address is then its first), or when *email_address* is
    the account email itself.
    """
    from allauth.account.models import EmailAddress

    from .credentials import lock_user_row

    with transaction.atomic():
        email = (lock_user_row(email_address.user).email or "").strip()
        if not email or email.lower() == email_address.email.strip().lower():
            return
        if EmailAddress.objects.filter(user_id=email_address.user_id, primary=True).exists():
            return
        _make_primary_row(email_address.user_id, email)


def _tracked_row(user):
    """The still-unconfirmed ``EmailAddress`` row ``user``'s pending change tracks, or None.

    Scoped to ``user`` and to unverified, non-primary rows — the same guard as
    ``_drop_tracked_row`` — so a pointer that drifted onto a confirmed row, or
    a row reassigned to another account, is never acted on.
    """
    from allauth.account.models import EmailAddress

    if user.pending_email_address_id is None:
        return None
    return EmailAddress.objects.filter(
        pk=user.pending_email_address_id, user_id=user.pk, verified=False, primary=False
    ).first()


def resend_email_change(request, user) -> bool | None:
    """Send the confirmation link for ``user``'s pending email change again (#1293).

    Returns None when no change is pending, True when a new email was sent,
    and False when the limit on email-change links skipped it (one per address
    per ``ACCOUNT_EMAIL_CONFIRMATION_COOLDOWN``, 3 minutes by default, and five
    an hour; ``confirmation_mail.send_email_change_link``). The limit is
    shared with the send that ``request_email_change`` made: a
    resend cannot be used to mail an address more often than a change
    request could. The earlier link keeps working either way — HMAC keys are
    not invalidated by a resend.
    """
    from .confirmation_mail import send_email_change_link

    # Under the same lock as a change request, so a resend cannot mail a row
    # that a concurrent request is replacing (#1303). The mail itself goes out
    # after the lock is released: a slow mail server must not hold it.
    with transaction.atomic():
        _lock_pending_state(user)
        row = _tracked_row(user)
    if row is None:
        return None
    return send_email_change_link(request, row)


def request_email_change(request, user, new_email: str) -> bool:
    """Start a verified change of ``user``'s email to ``new_email``.

    Returns True when the change took effect immediately — only when the
    address is already a verified address of this same account, so there is
    nothing left to prove — and False when it is now pending confirmation.

    Any earlier pending change is replaced: only the most recent request can
    be confirmed, so an old link sent to an address the user abandoned stops
    working. If the account already has an unverified row for exactly this
    address (e.g. imported by a social login), that row is adopted as the
    pending change rather than duplicated — (user, email) is unique.

    Raises ``django.core.exceptions.ValidationError`` for the immediate-effect
    branch when the address collides with another account's username or
    active email (#1221, #1312) — the same defense-in-depth check
    ``confirmation_would_collide`` applies to the pending-confirmation branch
    below, needed here too because this branch skips confirmation entirely
    (the address is already verified for THIS account) and calls
    ``set_as_primary()`` directly, bypassing that function. Not an
    enumeration leak: the caller (``CurrentUserSerializer.update``) only
    reaches this branch for an address the requester has already proven they
    own, so a rejection here reveals nothing about a THIRD party's account
    that "no signal about whether an address is taken" (see ``validate_email``
    above) was written to hide.
    """
    from allauth.account.models import EmailAddress

    from .confirmation_mail import send_email_change_link
    from .signup_lock import lock_signup_email
    from .validators import EMAIL_TAKEN_MESSAGE, email_collides_with_identifier

    new_email = new_email.lower()
    with transaction.atomic():
        # Before the user row: see ``signup_lock`` for the order. A caller that
        # already holds the user row has taken this lock before it (#3555).
        lock_signup_email(new_email)
        _lock_pending_state(user)
        existing = EmailAddress.objects.filter(user=user, email=new_email).first()
        if existing is not None and existing.verified:
            if email_collides_with_identifier(existing.email, exclude_pk=user.pk):
                raise ValidationError(EMAIL_TAKEN_MESSAGE)
            # Switching to an address this account has already verified.
            previous_ids = list(
                EmailAddress.objects.filter(user=user, primary=True)
                .exclude(pk=existing.pk)
                .values_list("pk", flat=True)
            )
            existing.set_as_primary()
            # The replaced address leaves the account, as it does when a
            # pending change is confirmed (``_promote_tracked_address``).
            EmailAddress.objects.filter(pk__in=previous_ids).delete()
            _drop_tracked_row(user, keep_pk=existing.pk)
            _set_pending_pointer(user, None)
            return True
        _drop_tracked_row(user, keep_pk=existing.pk if existing else None)
        if existing is None:
            existing = EmailAddress.objects.create(
                user=user, email=new_email, verified=False, primary=False
            )
        _set_pending_pointer(user, existing)
        # The pending address is an address added to the account, so an
        # account without a usable password reports it to its current email
        # like allauth's "Add" action does (``accounts.no_password_notices``).
        # Log-only: a notice problem must not roll back the pending change.
        try:
            import logging

            from .no_password_notices import notify_primary_of_address_change

            notify_primary_of_address_change(user, new_email)
        except Exception as exc:  # noqa: BLE001 - a notice must never fail the change
            logging.getLogger(__name__).warning(
                "no_password_notice.schedule_failed user_id=%s exc=%s",
                getattr(user, "pk", None),
                type(exc).__name__,
            )
    # Sent on commit, never while a transaction (the caller's may hold the
    # user-row lock) is open: the pending row must be committed before the
    # link in the email can be followed, a slow mail server must not hold a
    # lock or connection, and a rolled-back change sends nothing. Outside any
    # transaction ``on_commit`` runs the send immediately. The callback
    # captures plain values and re-reads the row. The limit on email-change
    # links applies here and silently skips a mail that exceeds it — the link
    # in the earlier email still works.
    pending_pk = existing.pk

    def _send():
        row = EmailAddress.objects.filter(pk=pending_pk, verified=False).first()
        if row is not None:
            send_email_change_link(request, row)

    transaction.on_commit(_send)
    return False


def confirmation_would_collide(email_address) -> bool:
    """Whether confirming this address would give the account another account's email (#1221).

    ``PATCH /auth/me/`` skips the username/email cross-check under
    ``mandatory`` so the requester gets no "taken" signal before proving
    ownership. But proving ownership of a mailbox only rules out *takeover*:
    another active account can still hold the same address in ``User.email``
    unverified (admin-created, SSO-provisioned, or signed up under
    ``optional``) — allauth's ``can_set_verified`` only looks for *verified*
    rows. Promoting the address then leaves two active accounts sharing it,
    and the login resolver fails closed on that, switching off email login
    for the other account as well. So the check that was deferred at request
    time runs here, at the point the address would reach ``User.email``.

    Checked when the confirmation writes ``User.email``: for the change this
    flow tracks, and for the first address of an account that has none
    (#3629). A signup confirmation doesn't write it (it was written at
    signup), so it is left to allauth's own rules. An address whose account
    is gone is refused.

    ``settle_confirmed_address`` gives the answer that counts, under the
    address lock.
    """
    from allauth.account.models import EmailAddress
    from django.contrib.auth import get_user_model

    from .validators import email_collides_with_identifier

    account = (
        get_user_model()
        .objects.filter(pk=email_address.user_id)
        .values("email", "pending_email_address_id")
        .first()
    )
    if account is None:
        return True
    writes_account_email = account["pending_email_address_id"] == email_address.pk or (
        not (account["email"] or "").strip()
        and not EmailAddress.objects.filter(user_id=email_address.user_id, primary=True).exists()
    )
    return writes_account_email and email_collides_with_identifier(
        email_address.email, exclude_pk=email_address.user_id
    )


def settle_confirmed_address(email_address) -> bool:
    """Write everything a confirmation changes on the account, in one transaction (#3629).

    Returns False, with nothing written, when the address is in use by another
    account: a pending change stays pending and its link keeps working.
    Otherwise the row is verified, a tracked change or the first address of an
    account without one becomes the account email, and the pointer is cleared.

    ``RegistrationAdapter.confirm_email`` calls this before it hands over to
    allauth, whose ``email_confirmed`` receivers grant reserved invites. Those
    lock board and group rows, so they run after this transaction, never inside it.
    Lock order: the address, then the user row (``signup_lock``).

    Raises ``Http404`` when the address was withdrawn in the meantime.
    """
    from allauth.account.models import EmailAddress
    from django.contrib.auth import get_user_model
    from django.http import Http404

    from .signup_lock import lock_signup_email

    with transaction.atomic():
        lock_signup_email(email_address.email)
        user = (
            get_user_model().objects.select_for_update().filter(pk=email_address.user_id).first()
        )
        # Re-read under the lock: a withdrawal deletes the row while it holds
        # the user row.
        found = (
            user is not None
            and EmailAddress.objects.filter(pk=email_address.pk, user_id=user.pk).exists()
        )
        if found:
            email_address.refresh_from_db()
            # allauth writes ``User.email`` through this instance.
            email_address.user = user
            if confirmation_would_collide(email_address) or not email_address.set_verified(
                commit=False
            ):
                return False
            ensure_primary_row_for_account_email(email_address)
            if user.pending_email_address_id == email_address.pk:
                _promote_tracked_address(user, email_address)
            else:
                email_address.set_as_primary(conditional=True)
            email_address.save()
    if not found:
        raise Http404("This email address is no longer on the account.")
    return True


def _promote_tracked_address(user, email_address) -> None:
    """Make the tracked address the account email and end the pending change.

    ``set_as_primary`` updates ``User.email``. The primary row it replaces is
    dropped, so the old address no longer counts as a verified address of this
    account (the notification email gate reads verified ``EmailAddress`` rows).
    The caller holds the address lock and the user row.
    """
    from allauth.account.models import EmailAddress

    if not email_address.primary:
        previous_ids = list(
            EmailAddress.objects.filter(user_id=user.pk, primary=True)
            .exclude(pk=email_address.pk)
            .values_list("pk", flat=True)
        )
        email_address.set_as_primary()
        EmailAddress.objects.filter(pk__in=previous_ids).delete()
    _set_pending_pointer(user, None)


def send_previous_address_notice(user_id: int, previous_email: str) -> None:
    """Tell the address an account used to have that the account's email changed.

    Called once ``User.email`` has moved off *previous_email* and the change
    has committed (``accounts.signals``, so every route that writes the
    column is covered: the profile API, a confirmed change under
    ``mandatory``, allauth's manage-email page, the Django admin). The account
    email is where password reset links go, so the owner of the old mailbox
    is the one person who can notice a change they did not make; this message
    gives them that chance.

    The new address is deliberately not included: the old mailbox may no
    longer belong to the account holder.

    The previous address is mailed whether or not it was ever verified.
    Deliberate: on ``optional``/``none`` installs an unverified address is
    often the only one an account has, so it is the only place a notice can
    go. The cost is that an account can direct notices at addresses it picks
    (set an address, then change away from it). That is bounded: email
    changes share the per-user ``choose_username`` budget (10/min), so one
    account can cause roughly 600 notices an hour under ``optional``/``none``
    (under ``mandatory`` a new address must be confirmed from its mailbox
    first). The content is fixed text: the site name and a neutral greeting,
    with no user-controlled strings, no link and no new address. Never raises, so a mail failure
    cannot turn a committed change into an error; failures are logged by
    user id and exception type only, never by address.
    """
    from django.contrib.auth import get_user_model

    if not previous_email or not get_user_model().objects.filter(pk=user_id).exists():
        return
    send_fixed_text_notice(user_id, previous_email, "accounts/email/email_changed_notice")


def send_fixed_text_notice(
    user_id: int, recipient: str, template: str, connection=None, *, provider_names=(), other_addresses=()
) -> None:
    """Mail one fixed-text account notice to *recipient*.

    *template* names a ``<template>_subject.txt`` / ``<template>_message.txt``
    pair rendered with the site name, *provider_names* (display names of
    sign-in providers, ``accounts.social_connect.linked_provider_names``) and
    *other_addresses* (``accounts.no_password_notices.masked_address``) as the
    only context values, so no readable user-chosen string reaches an address the
    account may have picked.
    One recipient per message, so the account's addresses are never shown to
    each other in full. Never raises: a notice is sent after the change it reports has
    committed, and a mail failure must not turn that change into an error.
    Failures are logged by user id and exception type only, never by address.
    Shared by the previous-address notice above and by
    ``accounts.no_password_notices``. A caller sending several notices passes
    one open *connection* to reuse; it is then left open for the caller to
    close.
    """
    import logging

    from django.core.mail import EmailMessage, get_connection
    from django.template.loader import render_to_string

    from boards.notifications_email import _flatten_subject
    from visiban.invite_email import SITE_NAME

    logger = logging.getLogger(__name__)
    if not recipient:
        return
    context = {
        "site_name": SITE_NAME,
        "provider_names": list(provider_names),
        "other_addresses": list(other_addresses),
    }
    owns_connection = connection is None
    try:
        if owns_connection:
            connection = get_connection(
                fail_silently=False,
                timeout=getattr(settings, "NOTIFICATION_EMAIL_TIMEOUT", 10),
            )
        EmailMessage(
            subject=_flatten_subject(render_to_string(f"{template}_subject.txt", context)),
            body=render_to_string(f"{template}_message.txt", context),
            to=[recipient],
            connection=connection,
        ).send(fail_silently=False)
    except Exception as exc:  # noqa: BLE001 - a notice must never fail the change
        logger.warning(
            "email_change.notice_failed user_id=%s exc=%s", user_id, type(exc).__name__
        )
    finally:
        if owns_connection and connection is not None:
            try:
                connection.close()
            except Exception:  # noqa: BLE001 - closing is best-effort
                pass


def apply_confirmed_email_change(sender, request, email_address, **kwargs):
    """``email_confirmed`` receiver: make the confirmed pending address the account's email.

    Acts only on the row ``User.pending_email_address`` tracks; confirming any
    other address (a signup address, or one added on allauth's own pages)
    leaves the account email as it is.

    A confirmation link has already done this in ``settle_confirmed_address``,
    which clears the pointer, so there is nothing left here. This covers the
    confirmations that only mark the row verified and send the signal, such as
    the ``EmailAddress`` admin's verify action.
    """
    from django.contrib.auth import get_user_model

    from .signup_lock import lock_signup_email

    User = get_user_model()
    with transaction.atomic():
        # Before the user row: see ``signup_lock`` for the order (#3555).
        lock_signup_email(email_address.email)
        user = (
            User.objects.select_for_update()
            .filter(pk=email_address.user_id, pending_email_address_id=email_address.pk)
            .first()
        )
        if user is None:
            return
        # An address in use never reaches User.email (#1221): the account email
        # stays as it is, the row stays verified and the pointer stays set.
        # Withdrawing the change then clears only the pointer, because
        # ``_drop_tracked_row`` deletes unverified rows only.
        if not email_address.primary and confirmation_would_collide(email_address):
            return
        _promote_tracked_address(user, email_address)


def note_address_row_was_loaded(sender, instance, raw=False, **kwargs):
    """``pre_save`` on ``EmailAddress``: remember whether this row came from the database."""
    instance._was_loaded = not raw and not instance._state.adding


def refuse_recreated_address(sender, instance, created=False, **kwargs):
    """``post_save`` on ``EmailAddress``: a deleted row stays deleted (#3345).

    A confirmation link re-reads the row under the user-row lock
    (``settle_confirmed_address``). This receiver still guards the writes made
    from an already loaded row: allauth's later save after a confirmation, and
    the ``EmailAddress`` admin's verify action. If the row is withdrawn in
    between (by a password change, a cancelled or replaced change), Django's
    ``save`` finds nothing to update and inserts it again. An insert of a row
    that was loaded from the database can only be that case, so it is undone and
    answered like any other withdrawn link: not found. The receiver itself needs
    no lock: whichever of the two writes comes second decides.
    """
    loaded = getattr(instance, "_was_loaded", False)
    instance._was_loaded = False
    if created and loaded:
        from django.http import Http404

        sender.objects.filter(pk=instance.pk).delete()
        raise Http404("This email address is no longer on the account.")
