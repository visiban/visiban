from django.conf import settings
from django.db import migrations, transaction
from django.db.models import Exists, F, OuterRef, Q
from django.db.models.functions import Upper

BATCH = 500


def remove_stale_email_addresses(apps, schema_editor):
    """One-time cleanup of address rows that no longer match the account email (#3343).

    ``User.email`` is the account's address. An email change made before
    changes kept the two in step could leave ``EmailAddress`` rows for earlier
    addresses behind: usually a primary one, or an unconfirmed one with no
    primary at all on an account allauth first saw after it was created. So
    this looks at accounts that have no primary row for their current address,
    and on those only:

    - deletes the primary row and every unconfirmed row that hold another
      address. That includes a change still awaiting confirmation, as a direct
      email change does now; the user can request it again;
    - keeps confirmed secondary addresses, which cannot be told apart from ones
      the user added on purpose;
    - makes the row for the account email the primary, adding an unconfirmed one
      if there is none, as an email change does now. Without a primary row the
      next address the user confirms would replace the account email.

    Under ``EMAIL_VERIFICATION=mandatory`` an account whose email is blank is
    left as it is. There, sign-in through a provider needs a confirmed address,
    and with no address on the account no confirmation mail can be sent, so the
    user could not get back in without an administrator. The 1.2.1 upgrade notes
    tell operators how to find and correct these accounts.

    Addresses are compared in Python, ignoring case: SQLite's ``UPPER`` folds
    ASCII only. The query just narrows the candidates. Each batch is read under
    its user-row locks, because the previous release may still be serving. The
    migration is not atomic, and each batch is its own transaction, so a batch's
    locks are released when it commits and a login or email change on an account
    in a later batch never waits for the whole run.

    Data only and idempotent; the reverse is a no-op because deleted rows
    cannot be restored.
    """
    EmailAddress = apps.get_model("account", "EmailAddress")
    User = apps.get_model("accounts", "User")
    skip_blank = getattr(settings, "ACCOUNT_EMAIL_VERIFICATION", "optional") == "mandatory"

    rows = EmailAddress.objects.annotate(
        row_email=Upper("email"), account_email=Upper("user__email")
    )
    has_current_primary = rows.filter(
        user_id=OuterRef("user_id"), primary=True, row_email=F("account_email")
    )
    user_ids = list(
        rows.filter(Q(primary=True) | Q(verified=False))
        .exclude(row_email=F("account_email"))
        .filter(~Exists(has_current_primary))
        .order_by("user_id")
        .values_list("user_id", flat=True)
        .distinct()
    )
    for start in range(0, len(user_ids), BATCH):
        with transaction.atomic(using=schema_editor.connection.alias):
            # FOR NO KEY UPDATE: waits for email changes, not for inserts that only
            # reference the user.
            users = list(
                User.objects.select_for_update(no_key=True)
                .filter(pk__in=user_ids[start : start + BATCH])
                .order_by("pk")
                .values_list("pk", "email")
            )
            for user_id, email in users:
                current = (email or "").strip().lower()
                if skip_blank and not current:
                    continue
                matching, stale = [], []
                for row in EmailAddress.objects.filter(user_id=user_id).order_by("-verified", "pk"):
                    if current and row.email.strip().lower() == current:
                        matching.append(row)
                    elif row.primary or not row.verified:
                        stale.append(row.pk)
                if any(row.primary for row in matching):
                    continue
                User.objects.filter(pk=user_id, pending_email_address_id__in=stale).update(
                    pending_email_address=None
                )
                EmailAddress.objects.filter(pk__in=stale).delete()
                if matching:
                    EmailAddress.objects.filter(pk=matching[0].pk).update(primary=True)
                elif current:
                    EmailAddress.objects.create(
                        user_id=user_id, email=current, primary=True, verified=False
                    )


class Migration(migrations.Migration):

    # Each batch commits on its own (see the function docstring). Data only, so
    # there is no schema change to roll back together.
    atomic = False

    dependencies = [
        ("accounts", "0040_invite_recipient_hash"),
        ("account", "0009_emailaddress_unique_primary_email"),
    ]

    operations = [
        migrations.RunPython(remove_stale_email_addresses, migrations.RunPython.noop),
    ]
