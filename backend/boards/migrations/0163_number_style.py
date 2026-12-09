# Generated for #3017 — the number-format preset: add number_style
# (plain | percent | currency) to CustomFieldDefinition and to
# SwimlaneCustomFieldDefinition (the two models share no abstract base, so each
# gets its own AddField).
#
# Zero-downtime deploy: safe. Each column is NOT NULL with a constant default
# ('plain'), which on PostgreSQL 11+ is a metadata-only ADD COLUMN — no table
# rewrite, the ACCESS EXCLUSIVE lock is held only briefly. No index, no unique
# and no CHECK is added (``choices`` is enforced by the serializer, not the
# database), so the concurrent-build rule does not apply and the migration stays
# atomic.
#
# Rolling deploys: old pods still INSERT definitions without naming the column.
# ``db_default='plain'`` keeps a database DEFAULT so those INSERTs succeed.
#
# Data: every existing row becomes 'plain', including legacy fields with a '%'
# suffix — they are deliberately not auto-migrated to 'percent' (#3014). Stored
# values are untouched; number_style is display-only intent metadata.

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('boards', '0162_board_weight_limits_suspended'),
    ]

    operations = [
        migrations.AddField(
            model_name='customfielddefinition',
            name='number_style',
            field=models.CharField(choices=[('plain', 'Number'), ('percent', 'Percent'), ('currency', 'Currency')], db_default='plain', default='plain', max_length=10),
        ),
        migrations.AddField(
            model_name='swimlanecustomfielddefinition',
            name='number_style',
            field=models.CharField(choices=[('plain', 'Number'), ('percent', 'Percent'), ('currency', 'Currency')], db_default='plain', default='plain', max_length=10),
        ),
    ]
