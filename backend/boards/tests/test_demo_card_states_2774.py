"""The card states a gallery spec can list beyond fields and checklists (#2774)."""

import datetime
import io

from django.test import TestCase, override_settings

from boards.management.commands import _sample_export as sample_export
from boards.management.commands._demo_site_gallery import TEAM_BOARD
from boards.management.commands.seed_demo_data import Command
from boards.models import Card, CardActivity, CardBlock, CardChecklist, CardOverride
from boards.tests.history_reconciliation import board_history_problems
from boards.tests.test_seed_demo_data import _DEMO_SITE_SETTINGS


@override_settings(**_DEMO_SITE_SETTINGS)
class DemoCardStateTests(TestCase):
    """Each state is a row plus its activity, so the card and its history agree."""

    @classmethod
    def setUpTestData(cls):
        command = Command(stdout=io.StringIO())
        users = command._ensure_demo_site_users()
        cls.board, _cards = command._create_demo_site_board(TEAM_BOARD, users, sample_export.SAMPLE_DATE_ANCHOR)

    def _events(self, event_type):
        return CardActivity.objects.filter(card__board=self.board, event_type=event_type)

    def test_the_open_block_is_mirrored_on_its_card(self):
        # Trailing elements (category #3020, waiting-until days #1842) are optional.
        title, _actor, reason, _resolution, *_rest = next(b for b in TEAM_BOARD["blocks"] if b[3] is None)
        card = Card.objects.get(board=self.board, title=title)
        block = CardBlock.objects.get(card=card, unblocked_at__isnull=True)
        self.assertEqual((card.blocked_reason, card.blocked_at), (reason, block.blocked_at))
        # The dated demo block (#1842) mirrors its date on the card: start day plus its days.
        until_days = _rest[1] if len(_rest) > 1 else None
        self.assertIsNotNone(until_days)
        self.assertEqual(card.blocked_until, block.blocked_at.date() + datetime.timedelta(days=until_days))

    def test_closed_blocks_leave_the_card_unblocked(self):
        closed = [b for b in TEAM_BOARD["blocks"] if b[3] is not None]
        self.assertTrue(closed)
        # A fifth element, the block's category (#3020), is optional.
        for title, _actor, _reason, resolution, *_category in closed:
            card = Card.objects.get(board=self.board, title=title)
            self.assertIsNone(card.blocked_at, title)
            self.assertEqual(CardBlock.objects.get(card=card).resolution, resolution)

    def test_override_next_action_and_checklist_plan_are_written_with_activity(self):
        (title, _actor, kinds, _reason), = TEAM_BOARD["overrides"]
        self.assertEqual(
            list(CardOverride.objects.filter(card__title=title).values_list("kind", flat=True)), list(kinds),
        )
        for title, (text, _actor) in TEAM_BOARD["next_actions"].items():
            self.assertEqual(Card.objects.get(board=self.board, title=title).next_action, text)
        for title, (item_text, assignee, _days) in TEAM_BOARD["checklist_plans"].items():
            item = CardChecklist.objects.get(card__board=self.board, card__title=title, text=item_text)
            self.assertEqual(item.assignee.username, assignee)
            self.assertIsNotNone(item.due_date)
        for event_type in ("override_used", "next_action_change", "checklist_item_assigned",
                           "checklist_item_due_changed", "unblocked"):
            self.assertTrue(self._events(event_type).exists(), event_type)

    def test_every_card_history_still_explains_its_state(self):
        self.assertEqual(board_history_problems(self.board), {})


@override_settings(**_DEMO_SITE_SETTINGS)
class DemoDimensionPlanAndFieldChangeTests(TestCase):
    """A spec's ``dimension_plans`` and ``custom_field_changes`` are rows plus their History (#2774)."""

    @classmethod
    def setUpTestData(cls):
        from boards.management.commands._demo_site_gallery import PRODUCT_ROADMAP

        cls.spec = PRODUCT_ROADMAP
        command = Command(stdout=io.StringIO())
        users = command._ensure_demo_site_users()
        cls.board, _cards = command._create_demo_site_board(PRODUCT_ROADMAP, users, sample_export.SAMPLE_DATE_ANCHOR)

    def test_the_dimension_plan_has_its_row_and_three_history_rows(self):
        from boards.models import CardDimensionPlan

        (title, (dimension, owner, action, _days)), = self.spec["dimension_plans"].items()
        plan = CardDimensionPlan.objects.get(card__board=self.board, card__title=title)
        self.assertEqual((plan.field_definition.name, plan.owner.username, plan.next_action), (dimension, owner, action))
        rows = CardActivity.objects.filter(
            card=plan.card, event_type__startswith="dimension_", item_text=dimension,
        )
        self.assertEqual(
            sorted(rows.values_list("event_type", flat=True)),
            ["dimension_next_action_changed", "dimension_owner_changed", "dimension_target_date_changed"],
        )

    def test_the_field_change_row_carries_the_current_value(self):
        (title, field, _actor), = self.spec["custom_field_changes"]
        # By field: the card's check answers have rows of the same type (#3507).
        row = CardActivity.objects.get(
            card__board=self.board, card__title=title, event_type="custom_field_changed", item_text=field,
        )
        card = Card.objects.get(board=self.board, title=title)
        self.assertEqual((row.item_text, row.to_value), (field, card.custom_field_values.get(field_definition__name=field).value))

    def test_the_history_still_explains_every_card(self):
        self.assertEqual(board_history_problems(self.board), {})
