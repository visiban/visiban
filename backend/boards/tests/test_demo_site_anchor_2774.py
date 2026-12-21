"""#2774: a demo-site board is dated entirely from the anchor it is given.

The gallery samples are to be exported from seeded boards with a fixed
anchor, so nothing a spec writes may read the clock's date instead.
"""

import datetime
import io
from unittest import mock

import pytest

from django.core.management import call_command
from django.test import TestCase, override_settings

from boards.management.commands._demo_site_connected import DIMENSION_PLANS
from boards.management.commands import seed_demo_data
from boards.management.commands.seed_demo_data import DEMO_SITE_BOARDS, Command
from boards.models import (
    Card,
    CardActivity,
    CardChecklist,
    CardDimensionPlan,
    CardMovement,
    CustomFieldValue,
)
from boards.tests.test_seed_demo_data import _DEMO_SITE_SETTINGS, _demo_site_without_gallery

#: Far from any day the tests run on, so a clock-derived date cannot match.
ANCHOR = datetime.datetime(2020, 3, 15, tzinfo=datetime.timezone.utc)


@override_settings(**_DEMO_SITE_SETTINGS)
# #3307: both tests seed the demo site (~30 s each on Postgres CI), past the ~10 s `slow`
# threshold, so backend-test and the per-push pg matrix skip them.
@pytest.mark.slow
class DemoSiteAnchorTests(TestCase):
    def test_a_spec_board_is_dated_from_the_given_anchor(self):
        # Logistics Exceptions carries both due dates and relative date fields.
        spec = next(s for s in DEMO_SITE_BOARDS if s["name"] == "Logistics Exceptions")
        command = Command(stdout=io.StringIO())
        board, cards = command._create_demo_site_board(spec, command._ensure_demo_site_users(), ANCHOR)

        def day(offset):
            return ANCHOR.date() + datetime.timedelta(days=offset)

        for title, *_, due_offset in spec["cards"]:
            expected = None if due_offset is None else day(due_offset)
            self.assertEqual(Card.objects.get(pk=cards[title].pk).due_date, expected, title)
        self.assertFalse(CardMovement.objects.filter(card__board=board, moved_at__gt=ANCHOR).exists())

        relative = 0
        for title, fields in spec["card_field_values"].items():
            for name, value in fields.items():
                if isinstance(value, tuple) and value[:1] == ("days_from_today",):
                    stored = CustomFieldValue.objects.get(card=cards[title], field_definition__name=name)
                    self.assertEqual(stored.value, day(value[1]).isoformat(), (title, name))
                    relative += 1
        self.assertGreater(relative, 0)

    def test_the_connected_layer_is_dated_from_the_given_anchor(self):
        # No gallery boards except Product Roadmap (declares dimension plans) and
        # Team Board (carries the planned checklist item) (#3170). The helper drops
        # only the gallery boards; the non-gallery specs still seed, so the saving
        # is the other gallery boards. Read DEMO_SITE_BOARDS inside the patch so
        # ``planned`` covers exactly what was seeded.
        with (
            _demo_site_without_gallery(keep={"Product Roadmap", "Team Board"}),
            mock.patch.object(Command, "_demo_site_anchor", return_value=ANCHOR),
        ):
            call_command("seed_demo_data", demo_site=True, stdout=io.StringIO(), stderr=io.StringIO())
            seeded_specs = list(seed_demo_data.DEMO_SITE_BOARDS)
        self.assertTrue(
            any(s.get("dimension_plans") for s in seeded_specs),
            "no seeded board declares dimension plans; the spec-plan branch would go unchecked",
        )

        def day(offset):
            return ANCHOR.date() + datetime.timedelta(days=offset)

        # The connected layer's plans and the ones a board spec declares (Product Roadmap).
        planned = [(action, day(days)) for _name, _column, _value, action, days in DIMENSION_PLANS]
        planned += [
            (action, day(days))
            for spec in seeded_specs
            for _dimension, _owner, action, days in spec.get("dimension_plans", {}).values()
        ]
        self.assertEqual(
            sorted(CardDimensionPlan.objects.values_list("next_action", "target_date")), sorted(planned),
        )
        # One connected-layer item (+5 days) and the Team Board's planned one (-2).
        due_changes = CardActivity.objects.filter(event_type=CardActivity.EventType.CHECKLIST_ITEM_DUE_CHANGED)
        for entries, offset in (
            (due_changes.exclude(card__board__name="Team Board"), 5),
            (due_changes.filter(card__board__name="Team Board"), -2),
        ):
            entry = entries.get()
            self.assertEqual(entry.to_value, day(offset).isoformat())
            item = CardChecklist.objects.get(card=entry.card, text=entry.item_text)
            self.assertEqual(item.due_date, day(offset))
