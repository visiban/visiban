from django.db import migrations
from django.db.models import F
from django.db.models.functions import Upper

BATCH = 500


def remove_stale_email_addresses(apps, schema_editor):
    """One-time cleanup of address rows that no longer match the account email (#3343).

    ``User.email`` is the account's address. A primary ``EmailAddress`` row
    holding a different one was left behind by an email change made before
    changes kept the two in step. On those accounts only:

    - the out-of-date primary row is deleted;
    - never-confirmed secondary rows are deleted too, because earlier changes
      can have left more than one. A change still awaiting confirmation
      (``User.pending_email_address``) and confirmed addresses are kept;
    - the row for the account email, if there is one, becomes the primary.

    Accounts whose primary row matches (ignoring case) are not touched. Data
    only and idempotent; the reverse is a no-op because deleted rows cannot be
    restored.
    """
    EmailAddress = apps.get_model("account", "EmailAddress")
    User = apps.get_model("accounts", "User")

    user_ids = list(
        EmailAddress.objects.filter(primary=True)
        .annotate(row_email=Upper("email"), account_email=Upper("user__email"))
        .exclude(row_email=F("account_email"))
        .values_list("user_id", flat=True)
    )
    for start in range(0, len(user_ids), BATCH):
        users = User.objects.filter(pk__in=user_ids[start : start + BATCH]).values_list(
            "pk", "email", "pending_email_address_id"
        )
        for user_id, email, pending_id in users:
            rows = EmailAddress.objects.filter(user_id=user_id)
            rows.filter(primary=True).delete()
            unconfirmed = rows.filter(verified=False)
            if pending_id is not None:
                unconfirmed = unconfirmed.exclude(pk=pending_id)
            if email:
                unconfirmed = unconfirmed.exclude(email__iexact=email)
            unconfirmed.delete()
            current = (
                rows.filter(email__iexact=email).order_by("-verified", "pk").first()
                if email
                else None
            )
            if current is not None:
                rows.filter(pk=current.pk).update(primary=True)


class Migration(migrations.Migration):

    dependencies = [
        ("accounts", "0047_notice_key_compact_marks"),
        ("account", "0009_emailaddress_unique_primary_email"),
    ]

    operations = [
        migrations.RunPython(remove_stale_email_addresses, migrations.RunPython.noop),
    ]
