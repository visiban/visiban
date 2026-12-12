# Generated for #3033 -- add the "needs_reassignment" value to Notification.action_type.
#
# Zero-downtime deploy: safe, and this migration emits no DDL at all.
# ``choices`` is enforced by Django and DRF, never by the database (no CHECK
# constraint on this column; see 0060 for the same shape). State-only
# AlterField: no table lock, no rewrite, no ordering constraint against the
# code deploy. Additive for API clients: unknown action_type values render
# generically (docs/api/notifications.md).

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('boards', '0169_swimlane_health_changed_by_idx'),
    ]

    operations = [
        migrations.AlterField(
            model_name='notification',
            name='action_type',
            field=models.CharField(choices=[('assigned', 'assigned'), ('mentioned', 'mentioned'), ('card_moved', 'card moved'), ('stale', 'stale'), ('board_invite', 'board invite'), ('due_soon', 'due soon'), ('comment_added', 'comment added'), ('webhook_disabled', 'webhook disabled'), ('needs_reassignment', 'needs reassignment')], max_length=32),
        ),
    ]
