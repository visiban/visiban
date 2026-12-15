from django.db import migrations, models

from visiban.db_operations import AddIndexConcurrently


class Migration(migrations.Migration):
    """#3148: partial (board, assignee) index on open assigned cards, built concurrently."""

    atomic = False

    dependencies = [
        ("boards", "0174_comment_edited_at_history_events"),
    ]

    operations = [
        AddIndexConcurrently(
            model_name="card",
            index=models.Index(
                condition=models.Q(("archived_at__isnull", True), ("assignee__isnull", False)),
                fields=["board", "assignee"],
                name="card_board_open_assignee_idx",
            ),
        ),
    ]
