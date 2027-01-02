import contextlib
import logging

from django import forms
from django.conf import settings
from django.contrib.auth import get_user_model
from django.db import transaction

from allauth.account.adapter import get_adapter
from allauth.account.forms import AddEmailForm, ChangePasswordForm, ResetPasswordForm, ResetPasswordKeyForm, SetPasswordForm, SignupForm
from allauth.account.utils import user_pk_to_url_str
from dj_rest_auth.forms import AllAuthPasswordResetForm

from . import credentials
from .confirmation_mail import claim_reset_mail
from .social_connect import PROVIDER_LABELS
from .email_confirmation import only_confirmed_addresses_are_taken
from .no_password_notices import mark_reset_notice_handled
from .tokens import AddressBoundTokenGenerator, link_went_to_account_email

logger = logging.getLogger(__name__)


@contextlib.contextmanager
def _reset_mail_failure_logged():
    """Log a failed reset mail and let the request finish.

    A reset request is answered the same way for every address. Only the
    exception class is logged: an error's text can carry the address.
    """
    try:
        yield
    except Exception as exc:  # noqa: BLE001 - every send failure answers alike
        logger.warning("password_reset.mail_failed exc=%s", type(exc).__name__)


def _frontend_url_generator(request, user, temp_key: str) -> str:
    """Build the password-reset URL pointing at the frontend SPA.

    Replaces dj-rest-auth's default_url_generator which calls
    reverse('password_reset_confirm') — a Django built-in URL name that
    Visiban does not register. We generate the URL directly from FRONTEND_URL
    so the reset link lands on our ResetPasswordPage route.
    """
    uid = user_pk_to_url_str(user)
    frontend_url = getattr(settings, "FRONTEND_URL", "http://localhost:5173").rstrip("/")
    return f"{frontend_url}/reset-password/{uid}/{temp_key}"


class VisibanSignupForm(SignupForm):
    """allauth's HTML signup form (``/accounts/signup/``), with the registration
    API's rule for an address in use (#1221, #1312):
    ``validators.registration_email_in_use``. An address that only waits for
    confirmation on another account is not in use.

    Wired via ``ACCOUNT_FORMS = {"signup": ...}`` (visiban/settings.py) rather
    than a ``RegistrationAdapter.clean_email`` override: ``ACCOUNT_ADAPTER``
    is global, and its ``clean_email`` hook is also called by
    ``AllAuthPasswordResetForm.clean_email`` (``POST
    /api/v1/auth/password/reset/``) and allauth's own
    ``AddEmailForm.clean_email`` (``/accounts/email/``). During a password
    reset, "an active account already holds this email" is the expected,
    correct case — the whole point of the request — so putting this check on
    the shared adapter hook rejected every password-reset request for a real
    user's own address (caught as a production regression before merge, see
    the NOTE on ``RegistrationAdapter`` in ``accounts/adapter.py``). A
    form-level override reaches only this one entry point.

    ``AddEmailForm`` (adding a *secondary* address to an already-authenticated
    account) is deliberately left unchecked too, on its own merits: it never
    writes ``User.email`` — the field ``resolve_login_user`` actually reads —
    so it cannot by itself create the state #1221 guards against. The write
    path that promotes a secondary address to primary already runs this check
    at the point it would reach ``User.email`` (see
    ``accounts.email_change.confirmation_would_collide``, and its own
    docstring: "confirming any other address (a signup address, or one added
    on allauth's own pages) keeps allauth's default behavior untouched").

    The REST signup path (dj-rest-auth's ``RegisterSerializer``, which never
    touches this form) gets the equivalent check on
    ``RegistrationSerializer.validate_email`` (accounts/serializers.py).

    Under ``EMAIL_VERIFICATION=mandatory`` an address in use is not a form
    error here either (#1877), matching the REST path: the form is marked
    ``account_already_exists``, allauth's own flag, and allauth's
    ``try_save`` then creates no account, mails the address its "account
    already exists" notice and shows the usual "verify your email" page.
    """

    def validate_unique_email(self, value):
        """The registration API's rule in place of allauth's any-row check."""
        from .validators import answers_in_use_address_as_new, registration_email_in_use

        if registration_email_in_use(value):
            if answers_in_use_address_as_new():
                self.account_already_exists = True
                return value
            raise get_adapter().validation_error("email_taken")
        return value

    def save(self, request):
        # Without this, allauth leaves the address off the new account when
        # another account lists it and has not confirmed it.
        with only_confirmed_addresses_are_taken():
            return super().save(request)


def same_address(a: str, b: str) -> bool:
    """Whether two email addresses differ at most in letter case.

    Both case mappings have to agree, because some non-ASCII letters map to an
    ASCII one in a single direction only and are not the same letter.
    """
    a, b = (a or "").strip(), (b or "").strip()
    return bool(a) and a.lower() == b.lower() and a.upper() == b.upper()


CONFIRM_ACCOUNT_EMAIL_FIRST_MESSAGE = (
    "Confirm your account email before you add another address. "
    "To use a different account email, change it in Settings, then Profile."
)


class VisibanAddEmailForm(AddEmailForm):
    """allauth's "Add" form on ``/accounts/email/``.

    Uses the email-change limit (``accounts.confirmation_mail``).

    An address can be added once the account's own email is confirmed. Before
    that the account email can still be confirmed from the same page or changed
    in Settings, which needs no mail while confirmation is optional or off. An
    account with no email may add its first address.
    """

    def clean_email(self):
        email = super().clean_email()
        self._check_account_email_is_confirmed()
        return email

    def _check_account_email_is_confirmed(self):
        # Read from the stored row: the view holds its lock.
        account_email = (
            get_user_model().objects.filter(pk=self.user.pk).values_list("email", flat=True).first()
        )
        if account_email is None or (
            account_email.strip() and not _has_verified_email(self.user, account_email.strip())
        ):
            raise forms.ValidationError(CONFIRM_ACCOUNT_EMAIL_FIRST_MESSAGE)

    def save(self, request):
        from allauth.account.models import EmailAddress

        from .confirmation_mail import send_email_change_link

        address = EmailAddress.objects.add_email(request, self.user, self.cleaned_data["email"])
        send_email_change_link(request, address)
        return address


def _has_verified_email(user, email: str) -> bool:
    """Whether ``user`` has proven they own ``email`` (a verified allauth row)."""
    from allauth.account.models import EmailAddress

    return EmailAddress.objects.filter(user=user, email__iexact=email, verified=True).exists()


def _stored_address(user, email: str) -> str | None:
    """The stored spelling of *email* that a reset mail for ``user`` may go to.

    Only the account's own email (confirmed or not) or an address confirmed on
    it; ``None`` otherwise. The mail goes to the stored string and never to the
    typed one: two strings that compare equal after case folding need not be
    the same mailbox.
    """
    from allauth.account.models import EmailAddress

    if same_address(user.email, email):
        return user.email
    rows = EmailAddress.objects.filter(user=user, email__iexact=email, verified=True).order_by("pk")
    return next((row.email for row in rows if same_address(row.email, email)), None)


def password_reset_still_allowed(user) -> bool:
    """Whether a reset link may set ``user``'s password *now* (#1314).

    A password-less account only ever gets a real reset link because it had a
    verified address (``VisibanPasswordResetForm``). Links stay valid for days,
    so that must still hold when the link is used — otherwise setting a
    password would hand the account to whoever holds a mailbox the account no
    longer vouches for. Accounts with a password are unaffected (resetting it
    moves no trust boundary).

    The one rule for every place a reset token is redeemed: the REST confirm
    endpoint (``VisibanPasswordResetConfirmSerializer``) and allauth's own HTML
    page (``VisibanResetPasswordKeyForm``) — both accept the same uid/token.

    The stricter rule — the link's *own* address must still be verified, not
    just some address — is enforced by the token itself (#1337, see
    ``accounts.tokens.VisibanPasswordResetTokenGenerator``), which both entry
    points check before reaching this. This remains as a direct, generator-
    independent statement of the #1314 minimum.
    """
    from allauth.account.models import EmailAddress

    if user is None or user.has_usable_password():
        return True
    return EmailAddress.objects.filter(user=user, verified=True).exists()


def reset_link_still_valid(user, token) -> bool:
    """Whether *token* may set *user*'s password, judged on the row passed in (#1623).

    Redemption paths call this on the row they hold the lock on, immediately
    before writing. Uses the project's configured generator (the one allauth
    and dj-rest-auth both read).
    """

    from allauth.account.forms import default_token_generator

    return default_token_generator.check_token(user, token) and password_reset_still_allowed(user)


def _refuse_repeated_password(form):
    """The required-change rule as a form error; ``RegistrationAdapter.set_password`` repeats it under the lock."""
    password = form.cleaned_data.get("password1")
    if password and credentials.forced_change_repeats_password(form.user, password):
        form.add_error("password1", credentials.FORCED_CHANGE_SAME_PASSWORD_MESSAGE)


class VisibanResetPasswordKeyForm(ResetPasswordKeyForm):
    """allauth's HTML set-new-password form, with the #1314 use-time re-check.

    ``save`` sets the password and applies the reset follow-up
    (``accounts.credentials.finalize_password_reset``) in one transaction
    (#1551), the same as the REST reset-confirm serializer.
    """

    def clean(self):
        cleaned = super().clean()
        if not password_reset_still_allowed(self.user):
            raise forms.ValidationError(
                "This password reset link is no longer valid. Request a new one."
            )
        _refuse_repeated_password(self)
        return cleaned

    def save(self):
        from django.core.exceptions import PermissionDenied

        with transaction.atomic():
            # The reset link is re-validated under the user row lock (#1623).
            # A refusal is a 403 rather than a form error because allauth's
            # ``form_valid`` cannot express a refusal after ``save()``.
            try:
                locked = credentials.lock_user_row(self.user)
            except get_user_model().DoesNotExist:
                raise PermissionDenied("This password reset link is no longer valid.") from None
            if not reset_link_still_valid(locked, self.temp_key):
                raise PermissionDenied("This password reset link is no longer valid.")
            # Read before the save: a first password gets its own notice.
            first_password = not locked.has_usable_password()
            through_account_email = link_went_to_account_email(locked, self.temp_key)
            original = self.user
            self.user = locked
            super().save()
            # Keep the view's own instance consistent with the stored row.
            original.password = locked.password
            credentials.finalize_password_reset(
                self.user,
                first_password=first_password,
                through_account_email=through_account_email,
            )
            # allauth's view sends ``password_reset`` with its own instance next.
            mark_reset_notice_handled(original)


class VisibanChangePasswordForm(ChangePasswordForm):
    """allauth's HTML change-password form.

    The project routes ``/accounts/password/change/`` to the SPA (#1561), so
    this form runs only where allauth's own view is still reached; it stays
    configured so that any such route finalizes the same way. ``save`` sets
    the password and applies the self-service follow-up
    (``accounts.credentials.finalize_password_change``) in one transaction
    (#1551), so the two commit or roll back together.
    """

    def clean(self):
        cleaned = super().clean()
        if "oldpassword" in self.cleaned_data:  # only once the current one is proved
            _refuse_repeated_password(self)
        return cleaned

    def save(self):
        with transaction.atomic():
            super().save()
            credentials.finalize_password_change(self.user)


class VisibanSetPasswordForm(SetPasswordForm):
    """allauth's HTML set-password form for password-less accounts.

    ``/accounts/password/set/`` is routed to the SPA too (#1561). Same
    transaction rule as ``VisibanChangePasswordForm`` (#1551).
    """

    def save(self):
        with transaction.atomic():
            # Read from the locked row before the save: a first password gets
            # its own notice, sent after commit.
            first_password = not credentials.lock_user_row(self.user).has_usable_password()
            super().save()
            credentials.finalize_password_change(self.user, first_password=first_password)


class _ResetLinkGateMixin:
    """Who may receive a real reset link — one rule for every reset-request form.

    Shared by the REST form (``VisibanPasswordResetForm``) and allauth's own
    HTML reset-request page (``VisibanResetPasswordForm``) so the two can never
    apply different rules:

    - The requested address has to be the account's own email (``User.email``,
      confirmed or not, so someone who never confirmed can still reset) or an
      address confirmed on it. An account that only lists the address, waiting
      for confirmation, gets no mail at all: nobody has shown yet that the
      address belongs to its owner.
    - An account with a usable password then gets the normal reset link.
    - An account with no usable password gets a real set-password link only
      when *the requested address* is verified on it (#1314). This is the
      recovery path for someone who can no longer reach the provider they
      signed up with.
    - Any other password-less account gets the alternate "sign in with your
      provider" email and no link.

    Each ``save()`` mints the link with ``AddressBoundTokenGenerator(email)``,
    which re-checks the address against the verified set it hashes. That
    closes the window between this gate's query and the token being minted
    (#1337): an address unverified in between yields a link that never works.
    """

    def _add_account_email_matches(self, email):
        """Add active accounts whose own email is ``email`` in any letter case (#3706).

        allauth lowercases the typed address and compares it exactly with the
        user table, so it misses an address stored with capitals on an account
        that has no ``EmailAddress`` row yet: one an administrator or
        ``createsuperuser`` made. ``iexact`` uses ``user_email_upper_idx``;
        ``same_address`` then drops what only the database calls equal.
        """
        found = {user.pk for user in self.users}
        matches = get_user_model().objects.filter(is_active=True, email__iexact=email).order_by("pk")
        self.users = list(self.users) + [
            user for user in matches if user.pk not in found and same_address(user.email, email)
        ]

    def _gate_reset_users(self, request, email):
        """Send the alternate email where due; return the users who get a link."""
        adapter = get_adapter(request)
        link_users = []
        for user in self.users:
            recipient = _stored_address(user, email)
            if recipient is None or not claim_reset_mail(recipient):
                continue
            if user.has_usable_password() or _has_verified_email(user, email):
                link_users.append((user, recipient))
            else:
                provider_names = [
                    PROVIDER_LABELS.get(sa.provider, sa.provider)
                    for sa in user.socialaccount_set.all()
                ]
                provider_label = provider_names[0] if provider_names else "your social account"
                with _reset_mail_failure_logged():
                    adapter.send_mail(
                        "account/email/password_reset_no_password",
                        recipient,
                        {"user": user, "provider": provider_label},
                    )
        return link_users


class VisibanPasswordResetForm(_ResetLinkGateMixin, AllAuthPasswordResetForm):
    """REST reset-request form (``POST /api/v1/auth/password/reset/``).

    Uses FRONTEND_URL instead of reversing a Django auth URL, and decides who
    gets a link with ``_ResetLinkGateMixin``.
    """

    def save(self, request, **kwargs):
        kwargs.setdefault("url_generator", _frontend_url_generator)
        email = self.cleaned_data["email"]
        self._add_account_email_matches(email)
        # Replace self.users and the address so that super().save() mails one
        # link at a time, to the accounts the gate allows.
        original_users = self.users
        try:
            for user, recipient in self._gate_reset_users(request, email):
                self.users = [user]
                self.cleaned_data["email"] = recipient
                # Overrides the default_token_generator dj-rest-auth passes in (#1337).
                kwargs["token_generator"] = AddressBoundTokenGenerator(recipient)
                with _reset_mail_failure_logged():
                    super().save(request, **kwargs)
        finally:
            self.users = original_users
            self.cleaned_data["email"] = email
        return email


class VisibanResetPasswordForm(_ResetLinkGateMixin, ResetPasswordForm):
    """allauth's own HTML reset-request page (``/accounts/password/reset/``).

    Wired via ``ACCOUNT_FORMS["reset_password"]`` so this page applies the same
    verified-address rule as the REST endpoint (#1314).
    """

    def save(self, request, **kwargs):
        from allauth.account.models import EmailAddress

        email = self.cleaned_data["email"]
        # Same preference as allauth's lookup: when an address is confirmed,
        # only its confirmed owner is looked at.
        if not EmailAddress.objects.filter(email=email.lower(), verified=True).exists():
            self._add_account_email_matches(email)
        original_users = self.users
        if not original_users:
            # Nobody to mail: allauth's "no account with this address" notice,
            # under the same per-address allowance as a reset link.
            if claim_reset_mail(email):
                with _reset_mail_failure_logged():
                    super().save(request, **kwargs)
            return email
        # If every matching account got the alternate email, nothing is left
        # to send, and allauth's unknown-account mail must not go out.
        try:
            for user, recipient in self._gate_reset_users(request, email):
                self.users = [user]
                self.cleaned_data["email"] = recipient
                kwargs["token_generator"] = AddressBoundTokenGenerator(recipient)  # #1337
                with _reset_mail_failure_logged():
                    super().save(request, **kwargs)
        finally:
            self.users = original_users
            self.cleaned_data["email"] = email
        return email
