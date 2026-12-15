"""The nightly's group move-preview fixture (#3148): the preview must reach the card reads."""

from unittest import mock

from django.core.management import CommandError, call_command
from django.test import TestCase
from rest_framework.test import APIClient

from boards.management.commands import _load_test_fixtures as fixtures
from boards.management.commands.seed_demo_data import Command
from boards.models import Board, Card
from groups.models import Group


class MovePreviewFixtureTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.owner = fixtures.ensure_analytics_user()
        with mock.patch.object(fixtures, "MOVE_PREVIEW_CARDS_PER_BOARD", 20), \
                mock.patch.object(fixtures, "MOVE_PREVIEW_MOVERS", 3):
            cls.group, cls.open_assigned = fixtures.seed_move_preview_group(cls.owner, Command()._create_columns)

    def test_fixture_holds_assigned_unassigned_and_archived_cards(self):
        cards = Card.objects.filter(board__name__startswith=fixtures.LOAD_TEST_MOVE_BOARD_PREFIX)
        self.assertEqual(cards.count(), 80)
        self.assertEqual(cards.filter(assignee__isnull=True).count(), 40)
        self.assertEqual(cards.filter(archived_at__isnull=False).count(), 16)
        self.assertEqual(cards.filter(assignee__isnull=False, archived_at__isnull=True).count(), self.open_assigned)

    def test_preview_as_the_analytics_user_counts_every_open_assigned_card(self):
        client = APIClient()
        client.force_authenticate(self.owner)
        target = Group.objects.get(name=fixtures.LOAD_TEST_MOVE_TARGET_GROUP_NAME)
        response = client.get(f"/api/v1/groups/{self.group.pk}/move-preview/?parent={target.pk}")
        self.assertEqual(response.status_code, 200, response.content)
        body = response.json()
        self.assertEqual(body["moves"]["boards"], fixtures.MOVE_PREVIEW_BOARDS)
        self.assertEqual(body["cards_assigned_to_losers"], self.open_assigned)
        self.assertIsNone(body["guard_refusal"])

    def test_boards_are_visible_to_the_owner_alone(self):
        boards = Board.objects.filter(name__startswith=fixtures.LOAD_TEST_MOVE_BOARD_PREFIX)
        self.assertEqual({b.owner_id for b in boards}, {self.owner.pk})


class MovePreviewArgumentTests(TestCase):
    def test_requires_a_scaled_load_test_seed(self):
        with self.assertRaisesRegex(CommandError, "--move-preview-group"):
            call_command("seed_demo_data", "--move-preview-group", "--force")
