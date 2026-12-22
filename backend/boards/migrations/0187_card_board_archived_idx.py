# #3356: partial index for the archived-cards list (board, newest first). Alone in
# its own non-atomic migration (docs/development/database-migrations.md).
from django.db import migrations, models

from visiban.db_operations import AddIndexConcurrently


class Migration(migrations.Migration):
    # CREATE INDEX CONCURRENTLY cannot run inside a transaction.
    atomic = False

    dependencies = [
        ("boards", "0186_checklist_ordering_tiebreak"),
    ]

    operations = [
        AddIndexConcurrently(
            model_name="card",
            index=models.Index(
                condition=models.Q(("archived_at__isnull", False)),
                fields=["board", "-archived_at", "-id"],
                name="card_board_archived_idx",
            ),
        ),
    ]
