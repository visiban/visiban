# Generated for #970: the uids of the example cards a board was created with.
#
# Zero-downtime deploy: safe. One nullable JSON column with no default and no
# index: metadata-only on PostgreSQL, no table rewrite. Old pods INSERT boards
# without naming it; NULL means "no example cards", as on every existing board.

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('boards', '0193_swimlane_custom_field_order'),
    ]

    operations = [
        migrations.AddField(
            model_name='board',
            name='example_card_uids',
            field=models.JSONField(blank=True, help_text='Uids of the example cards this board was created with (#970), or null when it has none or they were cleared.', null=True),
        ),
    ]
