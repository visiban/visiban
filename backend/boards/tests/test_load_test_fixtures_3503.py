"""The owned-checks load-test fixture behind the ``my_checks`` scenario (#3503)."""

from io import StringIO
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TestCase
from rest_framework.test import APITestCase

from boards.management.commands import _load_test_fixtures as fixtures
from boards.models import Board, BoardMembership, CardDimensionPlan
from boards.services.owned_dimension_plans import MY_DIMENSION_PLANS_LIMIT, owned_open_checks


def _columns(board):
    from boards.management.commands.seed_demo_data import Command

    return Command()._create_columns(board)


class OwnedChecksFixtureTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        with patch.object(fixtures, "OWNED_CHECKS_CARDS_PER_BOARD", 100):
            cls.owner, cls.boards, cls.plan_count = fixtures.seed_owned_checks_boards(_columns)

    def test_the_real_fixture_is_4_boards_of_500_cards_by_6_checks(self):
        self.assertEqual(
            (fixtures.OWNED_CHECKS_BOARDS, fixtures.OWNED_CHECKS_CARDS_PER_BOARD, fixtures.OWNED_CHECKS_FIELDS),
            (4, 500, 6),
        )

    def test_only_the_dedicated_account_can_open_the_boards(self):
        members = BoardMembership.objects.filter(board__in=self.boards).values_list("user__username", flat=True)
        self.assertEqual(set(members), {fixtures.LOAD_TEST_CHECKS_USERNAME})
        self.assertEqual({b.owner_id for b in self.boards}, {self.owner.pk})
        self.assertFalse(self.owner.has_usable_password())

    def test_the_read_has_rows_to_drop_and_rows_to_list(self):
        owned = CardDimensionPlan.objects.filter(owner=self.owner)
        self.assertEqual(owned.count(), self.plan_count)
        self.assertEqual(owned.count(), 4 * 100 * 6)
        archived = owned.filter(card__archived_at__isnull=False)
        in_done = owned.filter(card__column__is_done=True)
        candidates = owned.filter(card__archived_at__isnull=True, card__column__is_done=False)
        self.assertEqual((archived.count(), in_done.count(), candidates.count()), (240, 480, 1680))
        # Archived cards sit in open columns, so the archive filter does work of its own.
        self.assertFalse(archived.filter(card__column__is_done=True).exists())

        count, plans = owned_open_checks(self.owner)
        # Done, not-applicable and lane-excepted checks are dropped in Python.
        self.assertGreater(count, candidates.count() / 2)
        self.assertLess(count, candidates.count() * 3 / 4)
        self.assertEqual(len(plans), MY_DIMENSION_PLANS_LIMIT)

    def test_the_endpoint_answers_the_owner(self):
        self.client.force_authenticate(self.owner)
        res = self.client.get("/api/v1/cards/dimension-plans/mine/")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["count"], owned_open_checks(self.owner)[0])
        self.assertEqual(len(res.data["results"]), MY_DIMENSION_PLANS_LIMIT)


class OwnedChecksSeedFlagTests(TestCase):
    def test_requires_scale_above_one(self):
        with self.assertRaisesMessage(CommandError, "--owned-checks-boards require --scale > 1"):
            call_command("seed_demo_data", "--force", "--owned-checks-boards", stdout=StringIO())

    def test_flag_seeds_and_wipe_removes(self):
        with patch.object(fixtures, "OWNED_CHECKS_CARDS_PER_BOARD", 10):
            call_command("seed_demo_data", "--force", "--scale", "2", "--owned-checks-boards", stdout=StringIO())
            mine = Board.objects.filter(name__startswith=fixtures.LOAD_TEST_OWNED_CHECKS_BOARD_PREFIX)
            self.assertEqual(mine.count(), 4)
            call_command("seed_demo_data", "--force", "--scale", "2", "--wipe", stdout=StringIO())
        self.assertFalse(mine.exists())
        self.assertTrue(get_user_model().objects.filter(username=fixtures.LOAD_TEST_CHECKS_USERNAME).exists())
