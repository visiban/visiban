"""The dimension matrix load-test fixtures (#2745) and the reads the nightly scenarios time.

Seeds ``--scale 2 --dimension-matrix-boards`` with the card counts shrunk (the real fixtures are
2,000 and 500 cards; the constants are asserted below, not seeded).
"""
from io import StringIO
from unittest import mock

import pytest
from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TestCase
from rest_framework.test import APIClient

from boards.management.commands import _load_test_fixtures as fixtures
from boards.management.commands._load_test_fixtures import (
    LOAD_TEST_ANALYTICS_USERNAME,
    LOAD_TEST_DIMENSION_MATRIX_BOARD_NAME,
    LOAD_TEST_DIMENSION_MATRIX_SMALL_BOARD_NAME,
)
from boards.models import (
    Board, BoardMembership, Card, CardDimensionPlan, ColumnEntryRequirement, CustomFieldDefinition,
    CustomFieldValue, SwimlaneTrackException,
)

BIG, SMALL = 48, 24


# #3307: seeds the scaled fixture in setUpTestData (~25-55 s on Postgres CI), past the ~10 s
# `slow` threshold, so backend-test and the per-push pg matrix skip it.
@pytest.mark.slow
class DimensionMatrixFixtureTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        with mock.patch.object(fixtures, "DIMENSION_MATRIX_CARDS", BIG), \
                mock.patch.object(fixtures, "DIMENSION_MATRIX_SMALL_CARDS", SMALL):
            call_command("seed_demo_data", "--force", "--scale", "2", "--dimension-matrix-boards", stdout=StringIO())
        cls.big = Board.objects.get(name=LOAD_TEST_DIMENSION_MATRIX_BOARD_NAME)
        cls.small = Board.objects.get(name=LOAD_TEST_DIMENSION_MATRIX_SMALL_BOARD_NAME)
        cls.user = get_user_model().objects.get(username=LOAD_TEST_ANALYTICS_USERNAME)

    def test_the_real_fixtures_are_2000_and_500_cards_by_12_dimensions(self):
        self.assertEqual(fixtures.DIMENSION_MATRIX_CARDS, 2000)
        self.assertEqual(fixtures.DIMENSION_MATRIX_SMALL_CARDS, 500)
        self.assertEqual(fixtures.DIMENSION_MATRIX_FIELDS, 12)

    def test_shape_of_each_board(self):
        for board, n in ((self.big, BIG), (self.small, SMALL)):
            with self.subTest(board=board.name):
                self.assertEqual(Card.objects.filter(board=board).count(), n)
                fields = CustomFieldDefinition.objects.filter(board=board, is_dimension=True)
                self.assertEqual(fields.count(), 12)
                cells = n * 12
                values = CustomFieldValue.objects.filter(card__board=board)
                self.assertEqual(values.count(), cells - cells // 12)
                # Every resolution is present: done, not applicable, open.
                self.assertEqual(set(values.values_list("value", flat=True)), set(fixtures.DIMENSION_MATRIX_CHOICES))
                self.assertEqual(CardDimensionPlan.objects.filter(card__board=board).count(), cells // 3)
                self.assertTrue(SwimlaneTrackException.objects.filter(swimlane__board=board).exists())
                self.assertTrue(ColumnEntryRequirement.objects.filter(column__board=board).exists())

    def test_only_the_analytics_user_can_open_them(self):
        for board in (self.big, self.small):
            members = set(BoardMembership.objects.filter(board=board).values_list("user_id", flat=True))
            self.assertEqual(members, {self.user.pk})

    def test_the_scenario_reads_page_one_and_a_cursor_page(self):
        client = APIClient()
        client.force_authenticate(self.user)
        first_field = CustomFieldDefinition.objects.filter(board=self.big, is_dimension=True).order_by("position")[0]
        url = f"/api/v1/boards/{self.big.pk}/dimension-matrix/"
        params = {"group": "column", "sort": f"{first_field.pk}:age", "page_size": 10}
        page1 = client.get(url, params)
        self.assertEqual(page1.status_code, 200)
        self.assertEqual(page1.data["total"], BIG)
        self.assertEqual(len(page1.data["rows"][0]["dimensions"]), 12)
        self.assertTrue(any(g["not_ready"] for g in page1.data["groups"]))
        # The per-cell "blocks entry" walk runs too (#3519).
        self.assertTrue(any(
            c["blocks_column_id"] for page in (page1, client.get(url, {**params, "page_size": 200}))
            for r in page.data["rows"] for c in r["dimensions"].values()
        ))
        page2 = client.get(url, {**params, "cursor": page1.data["next_cursor"]})
        self.assertEqual(page2.status_code, 200)
        self.assertEqual(page2.data["total"], BIG)
        self.assertFalse({r["id"] for r in page1.data["rows"]} & {r["id"] for r in page2.data["rows"]})

    def test_wipe_removes_both_boards(self):
        call_command("seed_demo_data", "--force", "--wipe", "--scale", "2", stdout=StringIO())
        self.assertFalse(Board.objects.filter(name__in=(
            LOAD_TEST_DIMENSION_MATRIX_BOARD_NAME, LOAD_TEST_DIMENSION_MATRIX_SMALL_BOARD_NAME,
        )).exists())

    def test_requires_scale_above_one(self):
        with self.assertRaises(CommandError):
            call_command("seed_demo_data", "--force", "--dimension-matrix-boards", stdout=StringIO())
