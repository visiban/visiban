# Generated for #3493: what time in a column's last sub-column counts as, adding
# last_sub_column_is_work to Column.
#
# Zero-downtime deploy: safe. The column is NOT NULL with a constant database
# default (false), which on PostgreSQL 11+ is metadata-only: no table rewrite,
# the ACCESS EXCLUSIVE lock is held only briefly. No index and no constraint is
# added, so the concurrent-build rule does not apply and the migration stays
# atomic.
#
# Rolling deploys: old pods INSERT columns without naming the field; db_default
# keeps those INSERTs valid.
#
# Data: no backfill. False is what every column does today: time in the last
# sub-column counts as waiting.

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('boards', '0187_card_board_archived_idx'),
    ]

    operations = [
        migrations.AddField(
            model_name='column',
            name='last_sub_column_is_work',
            field=models.BooleanField(db_default=False, default=False, help_text="Time in this column's last sub-column counts as work instead of waiting. Ignored when the column has no sub-columns."),
        ),
    ]
