# Generated for #2891 (slice 5a of #2887): per-board card section switches.
#
# Zero-downtime deploy: safe. One NOT NULL JSON column with a constant database
# default (every section on), so on PostgreSQL 11+ the ADD COLUMN is metadata
# only, and an older pod's INSERT that omits the column gets the all-on map
# through ``db_default`` (the same pattern as 0066's choice_colors). No index,
# unique or CHECK constraint, so the concurrent-build rule does not apply.
# Additive for API clients: one new optional board field, all-on by default.

import boards.card_sections
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('boards', '0157_computed_value_definitions'),
    ]

    operations = [
        migrations.AddField(
            model_name='board',
            name='card_sections',
            field=models.JSONField(blank=True, db_default=models.Value({'checklist': True, 'dimensions': True, 'due_date': True, 'priority': True, 'pull_requests': True, 'relations': True, 'weight': True}, output_field=models.JSONField()), default=boards.card_sections.default_card_sections, help_text="Which card sections this board shows (#2891): priority, due_date, weight, checklist, relations, pull_requests, dimensions. Display only; off never deletes a value. The API's child_cards key is derived from cards_can_have_children and never stored here."),
        ),
    ]
