"""#2774: a demo-site board is dated entirely from the anchor it is given.

The gallery samples are to be exported from seeded boards with a fixed
anchor, so nothing a spec writes may read the clock's date instead.
"""

import datetime
import io

from django.test import TestCase, override_settings

from boards.management.commands.seed_demo_data import DEMO_SITE_BOARDS, Command
from boards.models import Card, CardMovement, CustomFieldValue
from boards.tests.test_seed_demo_data import _DEMO_SITE_SETTINGS

#: Far from any day the tests run on, so a clock-derived date cannot match.
ANCHOR = datetime.datetime(2020, 3, 15, tzinfo=datetime.timezone.utc)


@override_settings(**_DEMO_SITE_SETTINGS)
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
