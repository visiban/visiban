# Generated for #1103 (ADR 0039): a board names a dropdown as its class of
# service field, and a column can limit how many cards of each class it holds.
#
# Zero-downtime deploy: safe. Both new columns are nullable with no default,
# which is metadata-only on PostgreSQL: no table rewrite, the ACCESS EXCLUSIVE
# lock is held only briefly. The foreign key has no index (db_index=False, as
# for 0109's swimlane_rollup_field) and every existing row is NULL, so the
# concurrent-build rule does not apply and the migration stays atomic. The two
# AlterFields change choices only and run no SQL.
#
# Rolling deploys: old pods INSERT boards and columns without naming the new
# fields; NULL is what "no classes" means. Old code cannot delete a field that a
# board names as its class field (SET_NULL is done by Django, not the database):
# see docs/administration/upgrade/1.3-deployment.md.
#
# Data: no backfill. Null is what every board does today.

import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('boards', '0188_column_last_sub_column_is_work'),
    ]

    operations = [
        migrations.AddField(
            model_name='board',
            name='class_of_service_field',
            field=models.ForeignKey(blank=True, db_index=False, help_text="Card dropdown field whose choices are this board's classes of service (#1103), or null for none.", null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='+', to='boards.customfielddefinition'),
        ),
        migrations.AddField(
            model_name='column',
            name='class_wip_limits',
            field=models.JSONField(blank=True, default=None, help_text='Most cards of each class of service this column holds, or null for none.', null=True),
        ),
        migrations.AlterField(
            model_name='cardoverride',
            name='kind',
            field=models.CharField(choices=[('entry_requirements', 'Entry requirements'), ('stage_gates', 'Stage gates'), ('wip', 'WIP limit'), ('weight', 'Weight limit'), ('class_wip', 'Class limit')], max_length=20),
        ),
        migrations.AlterField(
            model_name='cardoverride',
            name='trigger',
            field=models.CharField(choices=[('move', 'Move'), ('create', 'Create'), ('restore', 'Restore'), ('weight_update', 'Weight update'), ('class_update', 'Class update')], max_length=20),
        ),
    ]
