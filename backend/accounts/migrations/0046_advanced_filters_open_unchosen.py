from django.db import migrations


def false_to_unchosen(apps, schema_editor):
    """Turn the 0043 column default into "has not chosen" (NULL).

    0043 added advanced_filters_open with default=False, so every account that
    existed then holds False although no UI could store a choice yet. The
    first-open seeding (#3199) runs only while the value is NULL, so without
    this those accounts, the ones the upgrade-day seeding is for, never get it.
    Idempotent: a second run matches no rows. A data-only UPDATE on one
    nullable boolean column; users is small (one row per account), so a single
    statement is fine and no batching is needed.
    """
    User = apps.get_model("accounts", "User")
    User.objects.filter(advanced_filters_open=False).update(advanced_filters_open=None)


class Migration(migrations.Migration):

    dependencies = [
        ('accounts', '0045_notice_keys_moved_here'),
    ]

    operations = [
        # Reverse is a no-op: NULL and False both read as "not open" to a
        # pre-0044 schema, and the original per-row values are not recoverable.
        migrations.RunPython(false_to_unchosen, migrations.RunPython.noop),
    ]
