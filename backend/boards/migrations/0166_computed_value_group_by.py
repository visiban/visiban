# #2664 step 1 of 2: Summary-tab computed-value widgets. ``group_by`` has a
# database default and ``group_field`` is a nullable foreign key with no
# default, so neither rewrites the table nor scans it (PostgreSQL marks the new
# constraint valid without reading a row). Its index is built concurrently in
# 0167 (docs/development/database-migrations.md, "Adding a foreign key").
import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("boards", "0165_board_staleness_min_one"),
    ]

    operations = [
        migrations.AddField(
            model_name="computedvaluedefinition",
            name="group_by",
            field=models.CharField(
                choices=[("swimlane", "Swimlane"), ("column", "Column"), ("field", "Dropdown field")],
                db_default="swimlane", default="swimlane", max_length=10,
            ),
        ),
        migrations.AddField(
            model_name="computedvaluedefinition",
            name="group_field",
            field=models.ForeignKey(
                blank=True, db_index=False, null=True,
                on_delete=django.db.models.deletion.CASCADE,
                related_name="computed_value_groupings", to="boards.customfielddefinition",
            ),
        ),
        migrations.AlterField(
            model_name="computedvaluedefinition",
            name="placement",
            field=models.CharField(
                choices=[("swimlane", "Swimlane band"), ("summary", "Summary tab")],
                db_default="swimlane", default="swimlane", max_length=12,
            ),
        ),
    ]
