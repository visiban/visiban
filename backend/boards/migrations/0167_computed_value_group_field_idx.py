# #2664 step 2 of 2: index on computed_value_definitions.group_field_id for the
# CASCADE a custom field delete runs. Alone in its own non-atomic migration
# (docs/development/database-migrations.md).
from django.db import migrations, models

from visiban.db_operations import AddIndexConcurrently


class Migration(migrations.Migration):
    # CREATE INDEX CONCURRENTLY cannot run inside a transaction.
    atomic = False

    dependencies = [
        ("boards", "0166_computed_value_group_by"),
    ]

    operations = [
        AddIndexConcurrently(
            model_name="computedvaluedefinition",
            index=models.Index(fields=["group_field"], name="cvd_group_field_idx"),
        ),
    ]
