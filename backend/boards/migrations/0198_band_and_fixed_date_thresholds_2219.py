# #2219: band thresholds (number fields) and fixed-date thresholds (date
# fields) on card and swimlane custom field definitions.
#
# Zero-downtime deploy: safe. All twelve columns are nullable with no default,
# so adding them rewrites no rows, and code from before this migration can still
# INSERT. ``choices`` is enforced by Django and DRF, never by the database, and
# "band" fits the existing varchar(5), so both AlterFields emit no DDL. No index
# or constraint is added and no backfill is needed: null means "not set".

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('boards', '0197_custom_field_person_type'),
    ]

    operations = [
        migrations.AddField(
            model_name='customfielddefinition',
            name='threshold_low_alert',
            field=models.FloatField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='customfielddefinition',
            name='threshold_low_warn',
            field=models.FloatField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='customfielddefinition',
            name='threshold_high_warn',
            field=models.FloatField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='customfielddefinition',
            name='threshold_high_alert',
            field=models.FloatField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='customfielddefinition',
            name='threshold_warn_date',
            field=models.DateField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='customfielddefinition',
            name='threshold_alert_date',
            field=models.DateField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='swimlanecustomfielddefinition',
            name='threshold_low_alert',
            field=models.FloatField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='swimlanecustomfielddefinition',
            name='threshold_low_warn',
            field=models.FloatField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='swimlanecustomfielddefinition',
            name='threshold_high_warn',
            field=models.FloatField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='swimlanecustomfielddefinition',
            name='threshold_high_alert',
            field=models.FloatField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='swimlanecustomfielddefinition',
            name='threshold_warn_date',
            field=models.DateField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='swimlanecustomfielddefinition',
            name='threshold_alert_date',
            field=models.DateField(blank=True, null=True),
        ),
        migrations.AlterField(
            model_name='customfielddefinition',
            name='threshold_direction',
            field=models.CharField(blank=True, choices=[('', 'Off'), ('above', 'Above'), ('below', 'Below'), ('band', 'Band')], db_default='', default='', max_length=5),
        ),
        migrations.AlterField(
            model_name='swimlanecustomfielddefinition',
            name='threshold_direction',
            field=models.CharField(blank=True, choices=[('', 'Off'), ('above', 'Above'), ('below', 'Below'), ('band', 'Band')], db_default='', default='', max_length=5),
        ),
    ]
