"""The nightly's My cards fixture (#3192): demo3's extra-board cards are assigned to demo3."""

from django.contrib.auth import get_user_model
from django.core.management import CommandError, call_command
from django.test import TestCase
from rest_framework.test import APIClient

from boards.management.commands import _load_test_fixtures as fixtures
from boards.management.commands.seed_demo_data import LOAD_TEST_EXTRA_BOARD_PREFIX
from boards.models import Board, BoardMembership, Card, Column, Swimlane

User = get_user_model()


class AssignExtraBoardCardsTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.owner = User.objects.create_user("demo3_3192", password="x")
        cls.other = User.objects.create_user("other_3192", password="x")
        cls.extra_boards = []
        for i in range(3):
            board = Board.objects.create(name=f"{LOAD_TEST_EXTRA_BOARD_PREFIX} {i:03d}", owner=cls.owner)
            BoardMembership.objects.create(board=board, user=cls.owner, role=BoardMembership.Role.ADMIN)
            column = Column.objects.create(board=board, name="Backlog", position=0)
            lane = Swimlane.objects.create(board=board, name="Lane", position=0)
            for pos in range(4):
                Card.objects.create(board=board, column=column, swimlane=lane, title=f"c{pos}",
                                    position=pos, created_by=cls.owner)
            cls.extra_boards.append(board)
        # Not an extra board, and cards already held or archived: all must stay as they are.
        cls.plain = Board.objects.create(name="Plain 3192", owner=cls.owner)
        pcol = Column.objects.create(board=cls.plain, name="Backlog", position=0)
        plane = Swimlane.objects.create(board=cls.plain, name="Lane", position=0)
        cls.plain_card = Card.objects.create(board=cls.plain, column=pcol, swimlane=plane, title="p",
                                             position=0, created_by=cls.owner)
        first = cls.extra_boards[0]
        cls.held = Card.objects.filter(board=first).first()
        Card.objects.filter(pk=cls.held.pk).update(assignee=cls.other)
        cls.archived = Card.objects.filter(board=first).exclude(pk=cls.held.pk).first()
        Card.objects.filter(pk=cls.archived.pk).update(archived_at=first.created_at)
        cls.assigned = fixtures.assign_extra_board_cards(cls.owner, LOAD_TEST_EXTRA_BOARD_PREFIX)

    def test_assigns_only_open_unheld_extra_board_cards(self):
        self.assertEqual(self.assigned, 12 - 2)
        self.assertEqual(Card.objects.filter(assignee=self.owner).count(), self.assigned)
        self.assertEqual(Card.objects.get(pk=self.held.pk).assignee_id, self.other.pk)
        self.assertIsNone(Card.objects.get(pk=self.archived.pk).assignee_id)
        self.assertIsNone(Card.objects.get(pk=self.plain_card.pk).assignee_id)

    def test_gives_every_second_card_a_due_date(self):
        mine = Card.objects.filter(assignee=self.owner)
        self.assertEqual(mine.filter(due_date__isnull=False).count(), (self.assigned + 1) // 2)

    def test_mine_lists_the_assigned_cards(self):
        client = APIClient()
        client.force_authenticate(self.owner)
        body = client.get("/api/v1/cards/mine/").json()
        self.assertEqual(body["count"], self.assigned)


class AssignExtraBoardCardsArgumentTests(TestCase):
    def test_requires_extra_boards(self):
        with self.assertRaisesRegex(CommandError, "--assign-extra-board-cards requires --extra-boards"):
            call_command("seed_demo_data", "--assign-extra-board-cards", "--force")
