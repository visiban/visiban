# Generated for #2916 (#2913 MR-A): per-column staleness, adding
# staleness_threshold_days and never_stale to Column.
#
# Zero-downtime deploy: safe. staleness_threshold_days is nullable with no
# database default (catalog-only ADD COLUMN on PostgreSQL); never_stale is NOT
# NULL with a constant database default (false), which on PostgreSQL 11+ is
# also metadata-only: no table rewrite, the ACCESS EXCLUSIVE lock is held only
# briefly. No index and no unique is added. PositiveIntegerField does add an
# inline ``CHECK (staleness_threshold_days >= 0)`` on ADD COLUMN, cheap on the
# small ``columns`` table and the same as Board.staleness_threshold_days; the
# 1..36500 range is enforced by the serializer and the model validators, so the
# concurrent-build rule does not apply and the migration stays atomic.
#
# Rolling deploys: old pods INSERT columns without naming either field; NULL
# and db_default=false keep those INSERTs valid.
#
# Data: no backfill. Every existing column starts on the board default (NULL
# days, never_stale false), which is today's behavior.

import django.core.validators
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('boards', '0163_number_style'),
    ]

    operations = [
        migrations.AddField(
            model_name='column',
            name='never_stale',
            field=models.BooleanField(db_default=False, default=False, help_text='Cards in this column never go stale. Any days set above are kept for when this is turned off.'),
        ),
        migrations.AddField(
            model_name='column',
            name='staleness_threshold_days',
            field=models.PositiveIntegerField(blank=True, default=None, help_text="Days in this column before a card is considered stale. Empty uses the board's threshold. 1 to 36500.", null=True, validators=[django.core.validators.MinValueValidator(1), django.core.validators.MaxValueValidator(36500)]),
        ),
    ]
