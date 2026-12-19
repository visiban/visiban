from django.db import migrations


def zero_wip_limit_to_null(apps, schema_editor):
    """Store "no limit" as one value: ``NULL`` (#3259).

    Owner ruling on #3245: a column ``wip_limit`` of 0 means no limit, and new writes of 0 or
    less are already stored as ``NULL``. Columns saved with 0 before that change still return
    ``wip_limit: 0`` from REST, MCP ``list_columns``, export, the Children reads and
    ``column.updated`` frames, so "no limit" had two encodings. This rewrites the old ones.

    One ORM ``UPDATE`` that selects only the rows that change, so it is idempotent and a re-run
    touches nothing. Columns are few per board, so it needs no batching.
    """
    Column = apps.get_model("boards", "Column")
    Column.objects.filter(wip_limit__lte=0).update(wip_limit=None)


class Migration(migrations.Migration):
    dependencies = [
        ("boards", "0178_board_preview_log"),
    ]

    operations = [
        # Reverse is a no-op: the original 0 / negative values are not recoverable, and both
        # encodings mean the same thing.
        migrations.RunPython(zero_wip_limit_to_null, migrations.RunPython.noop),
    ]
