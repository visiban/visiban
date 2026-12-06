# Generated for #2894 (slice 5b of #2887): weight limits switched to card counts.
#
# Zero-downtime deploy: safe. One NOT NULL boolean with a constant database
# default (False), so on PostgreSQL 11+ the ADD COLUMN is metadata only and an
# older pod's INSERT that omits it stores False: no suspension, today's
# behavior. No index, unique or CHECK constraint.
# Additive for API clients: one new read-only board field.

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('boards', '0160_board_card_sections'),
    ]

    operations = [
        migrations.AddField(
            model_name='board',
            name='weight_limits_suspended',
            field=models.BooleanField(db_default=False, default=False, help_text='Weight limits were switched to card counts (#2894): every column and swimlane weight limit is kept but not enforced, a swimlane\'s own limit_enforcement included, until they are restored. Cleared when enforce_weight_limits is turned on.'),
        ),
    ]
