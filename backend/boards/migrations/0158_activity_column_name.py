# #2571: the destination column's name on an ``override_used`` activity, so
# History can say "Moved this to Proposal anyway". Nullable with no default, so
# the AddField is catalog-only (no table rewrite, no index), and an older
# release's INSERT that does not name it writes NULL.

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('boards', '0157_computed_value_definitions'),
    ]

    operations = [
        migrations.AddField(
            model_name='cardactivity',
            name='column_name',
            field=models.CharField(blank=True, max_length=255, null=True),
        ),
    ]
