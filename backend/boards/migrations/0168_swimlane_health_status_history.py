# #2248: lane health status change history. A new lane history table (its
# index is built with it: the table is new, so no rows and no readers) and
# three nullable last-change columns on swimlanes with no database default,
# so each ADD COLUMN is a catalog-only change on PostgreSQL. The FK column is
# added with db_index=False; its index is built concurrently in
# 0169_swimlane_health_changed_by_idx. Mirrors 0104/0105 (#2242).

import django.db.models.deletion
import django.db.models.functions.datetime
from django.conf import settings
from django.db import migrations, models

STATUS_CHOICES = [("on_track", "On track"), ("at_risk", "At risk"), ("off_track", "Off track")]
KIND_CHOICES = [("manual", "Manual"), ("computed", "Computed")]


class Migration(migrations.Migration):

    dependencies = [
        ("boards", "0167_computed_value_group_field_idx"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.AddField(
            model_name="swimlane",
            name="health_status_changed_at",
            field=models.DateTimeField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name="swimlane",
            name="health_status_changed_by",
            field=models.ForeignKey(
                blank=True, db_index=False, null=True,
                on_delete=django.db.models.deletion.SET_NULL,
                related_name="+", to=settings.AUTH_USER_MODEL,
            ),
        ),
        migrations.AddField(
            model_name="swimlane",
            name="health_status_note",
            field=models.CharField(blank=True, max_length=280, null=True),
        ),
        migrations.CreateModel(
            name="SwimlaneHealthChange",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("from_status", models.CharField(blank=True, choices=STATUS_CHOICES, max_length=16, null=True)),
                ("to_status", models.CharField(blank=True, choices=STATUS_CHOICES, max_length=16, null=True)),
                ("changed_at", models.DateTimeField(db_default=django.db.models.functions.datetime.Now())),
                ("note", models.CharField(blank=True, max_length=280, null=True)),
                ("kind", models.CharField(choices=KIND_CHOICES, db_default="manual", default="manual", max_length=16)),
                ("reason", models.CharField(blank=True, max_length=200, null=True)),
                ("changed_by", models.ForeignKey(
                    blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL,
                    related_name="+", to=settings.AUTH_USER_MODEL,
                )),
                ("swimlane", models.ForeignKey(
                    on_delete=django.db.models.deletion.CASCADE,
                    related_name="health_changes", to="boards.swimlane",
                )),
            ],
            options={
                "db_table": "swimlane_health_changes",
                "indexes": [
                    models.Index(fields=["swimlane", "-changed_at", "-id"], name="swimlane_health_change_idx"),
                ],
            },
        ),
    ]
