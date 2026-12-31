"""One account creation or email change at a time per email address (#3555).

``User.email`` is not unique in the database, so every request path that creates
an account checks the address first and inserts after. ``lock_signup_email``
makes the check and the insert one step for that address: the next creation for
it waits until this transaction ends, and then its own check sees the result.
A user's own email change does the same: the profile API
(``UserSerializer.update``), a confirmation link, whether it changes the
account email or sets the first one
(``accounts.email_change.settle_confirmed_address``), and "Make Primary" on
allauth's manage-email page (``VisibanEmailView``).
A change of address on the Django admin user form does both as well
(``VisibanUserAdmin.save_model``, #3638). The add-user page has no address
field; it locks and checks the username, in the same method.
A username is locked and checked in the same way, because it may be an address
and emails and usernames are one namespace at sign-in: at sign-up with the
address (a provider sign-up too, ``SocialRegistrationAdapter.create_account``),
and on a rename (``ChooseUsernameView``, ``UserSerializer.update`` and
``VisibanUserAdmin.save_model``). A path that writes both names locks them in
one call.
Reactivating an account does as well, in ``AdminUserDetailView.patch`` and
``VisibanUserAdmin.save_model``: both lock the account's email and username and
then run ``validators.reactivation_conflict``.
The operator commands (``createsuperuser``, ``ensure_site_admin``) do not check
the address and do not take the lock, on purpose: they are run by someone with
shell access and are the recovery route, so an existing row must not be able to
refuse them.

Lock order: take the email lock before any row lock. Invite registration locks
the email and then the invite row on every path (``InviteRegisterView.create``,
``SocialRegistrationAdapter.create_account``), so two of them cannot wait on
each other. An email change or a rename locks the name and then the user row: invite
redemption inserts rows that reference the invite creator's user row while it
holds the email lock, so the other order could deadlock with it. Run the check
after the lock, in the same transaction. An address that is only known from a
row read before the lock is compared with the locked row; when it changed, the
request is refused with a retry message, because a second address lock may not
be taken while the row is held.
"""
import hashlib

from django.db import connection, transaction


def _lock_key(email: str) -> int:
    # Upper case, like the ``iexact`` lookups of the checks on PostgreSQL. Two
    # addresses that map to one key only wait for each other.
    # Lower case first, so that an address has one key whether or not the caller
    # lowercased it (some letters only fold that way, such as the Kelvin sign).
    normalized = email.strip().lower().upper()
    # A lone surrogate is valid in a JSON string; the serializer refuses it later.
    digest = hashlib.sha256(b"visiban.signup_email:" + normalized.encode("utf-8", "surrogatepass")).digest()
    return int.from_bytes(digest[:8], "big", signed=True)


def lock_signup_email(*emails) -> None:
    """Hold the signup lock of every address in *emails* until the transaction ends.

    Several are locked in one fixed order. Anything that is not a non-blank
    string is skipped: with no address there is nothing to keep unique. Only
    PostgreSQL has these locks; SQLite already runs one writer at a time, so
    there it does nothing.
    """
    if not connection.in_atomic_block:
        raise transaction.TransactionManagementError("lock_signup_email needs an open transaction.")
    if connection.vendor != "postgresql":
        return
    keys = sorted({_lock_key(email) for email in emails if isinstance(email, str) and email.strip()})
    with connection.cursor() as cursor:
        for key in keys:
            cursor.execute("SELECT pg_advisory_xact_lock(%s)", [key])


def lock_submitted_signup_email(data) -> None:
    """``lock_signup_email`` for the names in a request body, before it is validated.

    The username too: it may be an address, and emails and usernames are one
    namespace at sign-in (``validators.reactivation_conflict``).
    """
    if isinstance(data, dict):
        lock_signup_email(data.get("email"), data.get("username"))
