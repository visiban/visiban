"""Delete swimlane "not applicable" exceptions left with no stage track (#2838).

Since #2832, removing a field's last stage track (stage save or column delete)
deletes its lane exceptions in the same write. Builds from before #2832 (pre-release
1.3 only) left them behind: nothing in the product can show or edit one with no
track, yet it still exempts its lane from "is satisfied" entry requirements
(``services.entry_requirements``) and still reads as a lane rule in the dimension
matrix. Turning the dimension off deletes them, but that is refused exactly when
a "satisfied" requirement names the field, which is the case where they matter.

Data only, no schema operation. ``atomic = False`` and keyset batches of
``BATCH_SIZE``, each in its own transaction, so no long-held row locks on a large
install; the delete re-checks "no track" so a track saved between a batch's read
and its delete keeps its exceptions. Reverse is a no-op: the deleted rows had no
effect any admin could see or edit.
"""
from django.db import migrations, transaction

BATCH_SIZE = 1000


def delete_trackless(apps, schema_editor):
    SwimlaneTrackException = apps.get_model("boards", "SwimlaneTrackException")
    StageTrack = apps.get_model("boards", "StageTrack")

    def trackless():
        return SwimlaneTrackException.objects.exclude(
            field_definition_id__in=StageTrack.objects.values("field_definition_id"),
        )

    last = 0
    while True:
        with transaction.atomic():
            pks = list(
                trackless().filter(pk__gt=last).order_by("pk")
                .values_list("pk", flat=True)[:BATCH_SIZE]
            )
            if not pks:
                break
            trackless().filter(pk__in=pks).delete()
        last = pks[-1]


class Migration(migrations.Migration):
    atomic = False

    dependencies = [
        ("boards", "0155_entry_requirement_drop_old_operand_rule"),
    ]

    operations = [
        migrations.RunPython(delete_trackless, migrations.RunPython.noop, elidable=True),
    ]
