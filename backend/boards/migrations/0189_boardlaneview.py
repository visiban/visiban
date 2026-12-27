# Generated for #2705: My view, a user's own swimlane order on one board.
#
# Zero-downtime deploy: safe. One new, empty table, so its unique constraint and
# foreign key indexes are built on no rows and lock no existing table for a
# build. Old pods never read or write it.
#
# Data: no backfill. No row means the user looks at the board order.

import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('boards', '0188_column_last_sub_column_is_work'),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.CreateModel(
            name='BoardLaneView',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('is_active', models.BooleanField(db_default=True, default=True)),
                ('kind', models.CharField(choices=[('sort', 'Sort'), ('manual', 'Manual')], max_length=8)),
                ('sort', models.JSONField(blank=True, null=True)),
                ('lane_ids', models.JSONField(blank=True, default=list)),
                ('seen_board_order', models.JSONField(blank=True, default=list)),
                ('updated_at', models.DateTimeField(auto_now=True)),
                ('board', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='lane_views', to='boards.board')),
                ('user', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='lane_views', to=settings.AUTH_USER_MODEL)),
            ],
            options={
                'db_table': 'board_lane_views',
                'constraints': [models.UniqueConstraint(fields=('user', 'board'), name='board_lane_view_user_board_uniq')],
            },
        ),
    ]
