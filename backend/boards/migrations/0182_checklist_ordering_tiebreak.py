# #3418: ordering is state only, so this migration runs no SQL.
from django.db import migrations


class Migration(migrations.Migration):

    dependencies = [
        ("boards", "0181_export_with_files_2897"),
    ]

    operations = [
        migrations.AlterModelOptions(
            name="cardchecklist",
            options={"ordering": ["position", "id"]},
        ),
    ]
