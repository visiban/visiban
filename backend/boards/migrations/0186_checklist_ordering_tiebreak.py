# #3418: ordering is state only, so this migration runs no SQL.
from django.db import migrations


class Migration(migrations.Migration):

    dependencies = [
        ("boards", "0185_swimlane_field_thresholds_2217"),
    ]

    operations = [
        migrations.AlterModelOptions(
            name="cardchecklist",
            options={"ordering": ["position", "id"]},
        ),
    ]
