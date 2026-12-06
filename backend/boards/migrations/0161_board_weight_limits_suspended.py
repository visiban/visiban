# Generated for #2894 (slice 5b of #2887): weight limits switched to card counts.
#
# Zero-downtime deploy: safe. Two NOT NULL booleans with a constant database
# default (False), so on PostgreSQL 11+ each ADD COLUMN is metadata only and an
# older pod's INSERT that omits them stores False: no suspension, today's
# behavior. No index, unique or CHECK constraint.
# Additive for API clients: one new read-only board field
# (weight_limits_suspended); weight_limits_restore_enforcement is internal.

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
        migrations.AddField(
            model_name='board',
            name='weight_limits_restore_enforcement',
            field=models.BooleanField(db_default=False, default=False, help_text='Internal (#2894): enforce_weight_limits was on when the weight limits were switched to card counts, so restoring them turns it back on. Meaningful only while weight_limits_suspended is set.'),
        ),
    ]
