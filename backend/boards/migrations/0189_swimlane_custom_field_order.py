# Generated for #1456: a swimlane's own field order, adding
# per_swimlane_field_order to Board and custom_field_order to Swimlane.
#
# Zero-downtime deploy: safe. Both columns are metadata-only on PostgreSQL 11+
# (one is NOT NULL with a constant database default, the other nullable): no
# table rewrite, the ACCESS EXCLUSIVE lock is held only briefly. No index and no
# constraint is added, so the concurrent-build rule does not apply and the
# migration stays atomic.
#
# Rolling deploys: old pods INSERT both tables without naming the fields;
# db_default and NULL keep those INSERTs valid.
#
# Data: no backfill. False and null are what every board does today: one field
# order for all swimlanes.

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('boards', '0188_column_last_sub_column_is_work'),
    ]

    operations = [
        migrations.AddField(
            model_name='board',
            name='per_swimlane_field_order',
            field=models.BooleanField(db_default=False, default=False, help_text="When enabled, a swimlane can list its fields in its own order in the lane details and Edit swimlane (#1456). The band always uses the board order. Turning it off clears every swimlane's own order."),
        ),
        migrations.AddField(
            model_name='swimlane',
            name='custom_field_order',
            field=models.JSONField(blank=True, default=None, null=True),
        ),
    ]
