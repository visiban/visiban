# #1392 (ADR 0037): the "person" custom field type, and
# ``CardActivity.value_type``, which marks a history row whose values are user
# ids.
#
# Zero-downtime deploy: safe. ``value_type`` is a nullable column with no
# default, so adding it rewrites nothing; rows an older release writes during a
# rolling upgrade leave it NULL. That release treats a person field as text, so
# until every instance runs 1.3 it can store unchecked text in one (see
# docs/administration/upgrade/1.3-behavior.md). ``choices`` is enforced by Django and DRF, never by the
# database, so both AlterFields emit no DDL. No index or constraint is added
# and no backfill is needed: no person rows exist yet.

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('boards', '0196_cardmovement_to_sub_column_name'),
    ]

    operations = [
        migrations.AddField(
            model_name='cardactivity',
            name='value_type',
            field=models.CharField(blank=True, max_length=20, null=True),
        ),
        migrations.AlterField(
            model_name='customfielddefinition',
            name='field_type',
            field=models.CharField(choices=[('text', 'Text'), ('number', 'Number'), ('date', 'Date'), ('dropdown', 'Dropdown'), ('checkbox', 'Checkbox'), ('url', 'URL'), ('multi_select', 'Multi-select'), ('person', 'Person')], default='text', max_length=20),
        ),
        migrations.AlterField(
            model_name='swimlanecustomfielddefinition',
            name='field_type',
            field=models.CharField(choices=[('text', 'Text'), ('number', 'Number'), ('date', 'Date'), ('dropdown', 'Dropdown'), ('checkbox', 'Checkbox'), ('url', 'URL'), ('multi_select', 'Multi-select'), ('person', 'Person')], default='text', max_length=20),
        ),
    ]
