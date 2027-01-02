import json
import secrets

from django.contrib.auth.tokens import PasswordResetTokenGenerator

# Separates allauth's hash value from the verified-address suffix. NUL cannot
# occur in an email address (allauth's validators reject control characters),
# and the suffix itself is JSON, so no address can blur the boundary between
# allauth's trailing "|".join(emails) and the suffix, or between two verified
# addresses (#1337 security-review: "a|b" vs {"a", "b"}).
_SUFFIX_SEPARATOR = "\x00verified:"


class VisibanPasswordResetTokenGenerator(PasswordResetTokenGenerator):
    """allauth's reset-token generator, plus: a password-less account's link is
    bound to the address it was sent to (#1337).

    Wired via ``ACCOUNT_PASSWORD_RESET_TOKEN_GENERATOR`` (visiban/settings.py),
    so it is the one generator behind every place a reset token is checked:
    ``POST /api/v1/auth/password/reset/confirm/`` (dj-rest-auth's confirm
    serializer imports ``allauth.account.forms.default_token_generator``) and
    ``/accounts/password/reset/key/<uid>-<key>/`` (allauth's ``UserTokenForm``
    uses the same instance). ``accounts.checks`` fails startup if a later
    settings include (e.g. the enterprise one) replaces it.

    Why: a password-less account only ever gets a real reset link for an
    address verified on it (#1314). Links stay valid for days, and the token
    used to encode only the user, so at use time the most anyone could ask was
    "does the account still have *a* verified address". If the address the
    link was mailed to stopped being verified meanwhile — e.g. its owner lost
    control of that mailbox and the account owner unverified or removed it —
    whoever holds the mailbox could still set the account's first password, as
    long as some *other* address on the account was verified.

    How: for an account with no usable password the hash also covers the set
    of addresses verified on it. A link is only ever issued when its address is
    in that set (``AddressBoundTokenGenerator`` checks this against the very
    set it hashes), so "the set is unchanged at use time" implies "the target
    address is still verified" — no address needs to travel in the URL, the
    URL shape is unchanged, and no server-side record is kept. The cost is
    over-invalidation: any change to which addresses are verified voids
    outstanding links for that account, which a re-request fixes. allauth's
    own hash already voids them on any address being added or removed.

    Accounts with a usable password get *exactly* allauth's hash for a link to
    the account email (``User.email``), so their outstanding links are
    unaffected. A link to another address confirmed on the account also covers
    that address (``AddressBoundTokenGenerator``), and ``check_token`` tries
    each address confirmed now, so redemption can tell the two apart
    (``link_went_to_account_email``). ``user.password`` is part of Django's
    base hash, so ``has_usable_password()`` cannot differ between when a token
    is made and when it is checked without the token failing anyway.
    """

    def _make_hash_value(self, user, timestamp):
        # Imported lazily: allauth.account.forms instantiates the generator named
        # by ACCOUNT_PASSWORD_RESET_TOKEN_GENERATOR at import time, so importing
        # it at module level here would be circular. Delegating (rather than
        # copying allauth's logic) keeps usable-password tokens byte-identical
        # to allauth's across allauth upgrades.
        from allauth.account.forms import EmailAwarePasswordResetTokenGenerator

        value = EmailAwarePasswordResetTokenGenerator()._make_hash_value(user, timestamp)
        if user.has_usable_password():
            return value
        return value + verified_suffix(self._verified_addresses(user))

    def _matches(self, user, token) -> bool:
        """Django's own check, for the one hash this generator makes."""
        return super().check_token(user, token)

    def check_token(self, user, token):
        return self._matches(user, token) or self._matches_other_address(user, token)

    def _matches_other_address(self, user, token) -> bool:
        """Whether *token* was sent to a confirmed address other than the account email."""
        if not user or not token or not user.has_usable_password():
            return False
        return any(
            AddressBoundTokenGenerator(address)._matches(user, token)
            for address in self._verified_addresses(user)
            if address != _account_address(user)
        )

    def _verified_addresses(self, user) -> list[str]:
        from allauth.account.models import EmailAddress

        emails = EmailAddress.objects.filter(user=user, verified=True).values_list("email", flat=True)
        return sorted({email.lower() for email in emails})


class AddressBoundTokenGenerator(VisibanPasswordResetTokenGenerator):
    """Mints a link for one specific address; used only when *sending* a link.

    ``_ResetLinkGateMixin`` decides a password-less account may get a link
    because the requested address is verified, but the token is minted later,
    in a separate query. If the address were unverified in between, the token
    would be bound to a verified set that no longer contains it — and stay
    redeemable from that mailbox. So the membership check is repeated here,
    against the exact set being hashed: when the address is missing, the hash
    gets a random component and the mailed token can never validate. The user
    sees a dead link and re-requests; that only happens inside the race.

    Redemption uses the plain ``VisibanPasswordResetTokenGenerator`` (it does
    not know the address); for an address that *is* in the set both produce
    the same hash.

    On an account with a usable password, the hash covers the address when it
    is not the account email, and the plain generator accepts that link while
    the address is still confirmed on the account.
    """

    def __init__(self, address: str):
        super().__init__()
        self.address = (address or "").strip().lower()

    def _make_hash_value(self, user, timestamp):
        value = super()._make_hash_value(user, timestamp)
        if user.has_usable_password():
            if self.address == _account_address(user):
                return value
            return value + "\x00sent-to:" + self.address
        # Recompute from the suffix just hashed, not a fresh query, so the check
        # and the hash cannot disagree.
        verified = json.loads(value.rsplit(_SUFFIX_SEPARATOR, 1)[1])
        if self.address not in verified:
            return value + "\x00unbound:" + secrets.token_hex(16)
        return value


def _account_address(user) -> str:
    return (user.email or "").strip().lower()


def link_went_to_account_email(user, token) -> bool:
    """Whether *token*, already found valid, is from a link sent to ``user.email``.

    Ask before the new password is saved, which voids the token. Anything not
    recognized as sent to another address counts as sent to the account email,
    links made before the address was part of the hash included.

    An account with no usable password is mailed a link only at a confirmed
    address (``accounts.forms._ResetLinkGateMixin``), and its hash does not say
    which one, so the answer there is whether the account email is confirmed.
    """
    if not user.has_usable_password():
        return _account_address(user) in VisibanPasswordResetTokenGenerator()._verified_addresses(user)
    return not VisibanPasswordResetTokenGenerator()._matches_other_address(user, token)


def verified_suffix(verified: list[str]) -> str:
    """Unambiguous encoding of the verified-address set appended to the hash."""
    return _SUFFIX_SEPARATOR + json.dumps(sorted(verified))
