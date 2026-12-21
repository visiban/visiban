"""The computed-values load-test fixture (#2858) and the read the nightly scenario times.

Seeds ``--scale 2 --computed-values-board`` with the card count shrunk (the real fixture is
5,000 cards; the constant is asserted below, not seeded).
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
    LOAD_TEST_COMPUTED_VALUES_BOARD_NAME,
)
from boards.models import Board, BoardMembership, Card, ComputedValueDefinition, CustomFieldValue

CARDS = 40


# #3307: seeds the scaled fixture in setUpTestData (~25-55 s on Postgres CI), past the ~10 s
# `slow` threshold, so backend-test and the per-push pg matrix skip it.
@pytest.mark.slow
class ComputedValuesFixtureTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        with mock.patch.object(fixtures, "COMPUTED_VALUES_CARDS", CARDS):
            call_command("seed_demo_data", "--force", "--scale", "2", "--computed-values-board", stdout=StringIO())
        cls.board = Board.objects.get(name=LOAD_TEST_COMPUTED_VALUES_BOARD_NAME)
        cls.user = get_user_model().objects.get(username=LOAD_TEST_ANALYTICS_USERNAME)

    def test_the_real_fixture_is_5000_cards(self):
        self.assertEqual(fixtures.COMPUTED_VALUES_CARDS, 5000)

    def test_board_has_the_maximum_definitions_covering_every_aggregate_and_scope(self):
        definitions = ComputedValueDefinition.objects.filter(board=self.board, placement="swimlane")
        self.assertEqual(definitions.count(), ComputedValueDefinition.MAX_PER_BOARD)
        self.assertEqual({d.aggregate for d in definitions}, set(ComputedValueDefinition.Aggregate.values))
        self.assertEqual({d.card_scope for d in definitions}, set(ComputedValueDefinition.CardScope.values))

    def test_summary_widgets_cover_every_grouping(self):
        # #2664: one Summary widget per grouping, read by computed_values_summary_results.
        widgets = ComputedValueDefinition.objects.filter(board=self.board, placement="summary")
        self.assertEqual(widgets.count(), fixtures.COMPUTED_VALUES_SUMMARY_WIDGETS)
        self.assertEqual({w.group_by for w in widgets}, set(ComputedValueDefinition.GroupBy.values))

    def test_every_card_has_a_value_in_both_number_fields(self):
        self.assertEqual(Card.objects.filter(board=self.board).count(), CARDS)
        numbers = CustomFieldValue.objects.filter(card__board=self.board, field_definition__field_type="number")
        self.assertEqual(numbers.count(), CARDS * 2)
        # Every card but one in ten has a Region, so the "No value" group has cards.
        regions = CustomFieldValue.objects.filter(card__board=self.board, field_definition__field_type="dropdown")
        self.assertEqual(regions.count(), CARDS - CARDS // 10)

    def test_only_the_analytics_user_can_open_it(self):
        self.assertEqual(
            list(BoardMembership.objects.filter(board=self.board).values_list("user__username", flat=True)),
            [LOAD_TEST_ANALYTICS_USERNAME],
        )

    def test_the_scenario_read_answers_for_every_definition(self):
        client = APIClient()
        client.force_authenticate(self.user)
        listed = client.get(f"/api/v1/boards/{self.board.pk}/computed-values/")
        self.assertEqual(listed.status_code, 200)
        self.assertEqual(
            len(listed.json()), ComputedValueDefinition.MAX_PER_BOARD + fixtures.COMPUTED_VALUES_SUMMARY_WIDGETS,
        )
        for placement, count in (("swimlane", ComputedValueDefinition.MAX_PER_BOARD),
                                 ("summary", fixtures.COMPUTED_VALUES_SUMMARY_WIDGETS)):
            resp = client.get(f"/api/v1/boards/{self.board.pk}/computed-values/results/", {"placement": placement})
            self.assertEqual(resp.status_code, 200, resp.content[:300])
            self.assertEqual(len(resp.json()), count)
        groups = {r["group_by"]: r["groups"] for r in resp.json()}
        self.assertEqual([g["choice"] for g in groups["field"]][-1], None)
        self.assertEqual(groups["field"][-1]["kind"], "none")

    def test_requires_scale(self):
        with self.assertRaises(CommandError):
            call_command("seed_demo_data", "--computed-values-board", stdout=StringIO())
