"""Which email confirmation mode this install uses (#3647).

The one place that answers "must people confirm their email address before they
sign in?". Precedence:

1. The Django setting ``ACCOUNT_EMAIL_VERIFICATION`` when it is not ``None``:
   the ``EMAIL_VERIFICATION`` environment variable, or an extension's settings.
2. The site setting ``SiteSetting.require_email_confirmation``.
3. ``optional`` (nobody has decided yet).

Visiban's code calls ``effective_email_verification()`` or
``email_confirmation_required()`` and never reads the Django setting or
allauth's ``app_settings.EMAIL_VERIFICATION``: the first is ``None`` on most
installs, and the second answers ``mandatory`` outside a request.
``accounts/tests/test_email_confirmation_mode_3647.py`` scans for such reads.
allauth and dj-rest-auth get the same answer through ``allauth_setting``.

``visiban/settings.py`` imports this module while the settings are still being
built, so nothing here may import a model, or allauth, at module level.
"""

import contextlib
import contextvars

from django.conf import settings
from django.core.exceptions import ImproperlyConfigured

MANDATORY = "mandatory"
OPTIONAL = "optional"
NONE = "none"
EMAIL_VERIFICATION_MODES = (MANDATORY, OPTIONAL, NONE)

_SETTING = "ACCOUNT_EMAIL_VERIFICATION"
# Set on the HttpRequest by effective_email_verification().
_PIN = "_visiban_email_verification"


def parse_email_verification(value, *, name=_SETTING):
    """*value* as one of ``EMAIL_VERIFICATION_MODES``, or ``None`` when it is unset or blank.

    Raises ``ImproperlyConfigured`` for anything else, so a typing error stops
    the server instead of quietly turning the requirement off. ``True`` and
    ``False`` are allauth's old spelling of ``mandatory`` and ``optional``.
    """
    if value is None:
        return None
    if value is True:
        return MANDATORY
    if value is False:
        return OPTIONAL
    if isinstance(value, str):
        # An allauth EmailVerificationMethod is a str too; comparing (not
        # str()) reads its value rather than its member name.
        if not value.strip():
            return None
        for mode in EMAIL_VERIFICATION_MODES:
            if value.strip() == mode:
                return mode
    raise ImproperlyConfigured(
        f"{name} must be one of {', '.join(EMAIL_VERIFICATION_MODES)}, or unset; got {value!r}."
    )


def configured_email_verification():
    """The mode the environment (or an extension) fixes, or ``None`` when the site setting decides."""
    return parse_email_verification(getattr(settings, _SETTING, None))


def stored_email_verification():
    """The mode the site setting gives, read from the database now.

    ``SiteSetting.get()`` is not used because it creates the row. No row and a
    ``NULL`` both mean nobody has decided, which behaves as ``optional``.
    """
    from .models import SiteSetting

    required = (
        SiteSetting.objects.filter(pk=1).values_list("require_email_confirmation", flat=True).first()
    )
    return MANDATORY if required else OPTIONAL


def effective_email_verification():
    """The mode in effect: ``"mandatory"``, ``"optional"`` or ``"none"``.

    Within a request the stored value is read once and kept on that request,
    because one sign-up reads the mode several times and must not see it
    change part-way (it would answer for one mode and act for the other).
    Nothing is kept across requests, so a change applies to the next one.
    Outside a request (commands, schedulers, threads) every call queries.

    A caller that has just changed the setting in this request and wants the
    new value asks ``configured_email_verification() or stored_email_verification()``.
    """
    configured = configured_email_verification()
    if configured is not None:
        return configured

    from allauth.core import context

    request = context.request
    if request is None:
        return stored_email_verification()
    pinned = getattr(request, _PIN, None)
    if pinned is None:
        pinned = stored_email_verification()
        setattr(request, _PIN, pinned)
    return pinned


def email_confirmation_required():
    """Whether an account must have a confirmed email address before it can sign in."""
    return effective_email_verification() == MANDATORY


_only_confirmed_rows_count = contextvars.ContextVar("visiban_only_confirmed_rows_count", default=False)


@contextlib.contextmanager
def only_confirmed_addresses_are_taken():
    """Let a new account list its addresses unless another account has confirmed them.

    allauth leaves an address off a new account when any other account lists it,
    confirmed or not, and would then drop the provider's confirmation with it.
    Its ``strict`` value skips only the confirmed ones. That is the rule
    ``social_connect.find_accounts_for_email`` applies before the account is
    created, and the one the sign-up form (``forms.VisibanSignupForm``) and REST
    registration (``serializers.RegistrationSerializer``) apply before they
    save inside this block. Limited to such blocks, because the
    value also changes what allauth's own forms answer.
    """
    token = _only_confirmed_rows_count.set(True)
    try:
        yield
    finally:
        _only_confirmed_rows_count.reset(token)


def allauth_setting(name, default):
    """``ALLAUTH_SETTING_GETTER``: how allauth, and dj-rest-auth through it, read their settings.

    Every setting but the confirmation mode is read as allauth reads it itself,
    apart from the one ``only_confirmed_addresses_are_taken`` sets.

    Outside a request the mode is ``mandatory``, and the database is never
    queried: allauth's system checks read it during ``check``, image builds and
    ``migrate``, before the column (or any database) exists. ``mandatory`` is
    the strict answer, so the check that sign-up asks for an email address runs
    on every install, whatever its site setting says today.
    """
    if name == "ACCOUNT_PREVENT_ENUMERATION" and _only_confirmed_rows_count.get():
        return "strict"
    if name != _SETTING:
        return getattr(settings, name, default)
    configured = configured_email_verification()
    if configured is not None:
        return configured

    from allauth.core import context

    if context.request is None:
        return MANDATORY
    return effective_email_verification()
