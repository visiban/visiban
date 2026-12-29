"""The public share-link load-test fixture (#3054) and the read the nightly scenario times.

Seeds ``--scale 2 --share-link-board`` with the card count shrunk (the real fixture is 500
cards; the constant is asserted below, not seeded).
"""
from io import StringIO
from unittest import mock

import pytest
from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from accounts.models import PersonalAccessToken
from boards.management.commands import _load_test_fixtures as fixtures
from boards.management.commands._load_test_fixtures import (
    LOAD_TEST_ANALYTICS_USERNAME,
    LOAD_TEST_SHARE_LINK_BOARD_NAME,
)
from boards.models import Board, Card, CardMovement

CARDS = 30


# #3307: seeds --scale 2 in setUpTestData (~14 s on its first test in CI), past the ~10 s
# `slow` threshold, so backend-test and the per-push pg matrix skip it.
@pytest.mark.slow
class ShareLinkFixtureTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        with mock.patch.object(fixtures, "SHARE_LINK_CARDS", CARDS):
            call_command("seed_demo_data", "--force", "--scale", "2", "--share-link-board", stdout=StringIO())
        cls.board = Board.objects.get(name=LOAD_TEST_SHARE_LINK_BOARD_NAME)
        cls.user = get_user_model().objects.get(username=LOAD_TEST_ANALYTICS_USERNAME)

    def test_the_real_fixture_is_500_cards(self):
        self.assertEqual(fixtures.SHARE_LINK_CARDS, 500)

    def test_every_card_is_in_an_open_column_and_has_history_into_it(self):
        cards = list(Card.objects.filter(board=self.board).select_related("column"))
        self.assertEqual(len(cards), CARDS)
        for card in cards:
            self.assertFalse(card.column.is_done)
            last = CardMovement.objects.filter(card=card).order_by("moved_at", "id").last()
            self.assertEqual(last.to_column_id, card.column_id)
        # More than one column is in use, so some cards have a transition and not only a creation row.
        self.assertGreater(len({c.column_id for c in cards}), 1)

    @override_settings(SHARE_BOARD_CACHE_TTL_SECONDS=0)
    def test_the_seeded_link_serves_every_card_and_a_token_can_revoke_it(self):
        """The steps scripts/nightly_load_test.py takes with the owner's token (#3606)."""
        _, raw = PersonalAccessToken.generate(self.user, "nightly")
        owner = APIClient()
        owner.credentials(HTTP_AUTHORIZATION=f"Token {raw}")
        full = owner.get(f"/api/v1/boards/{self.board.pk}/full/")
        self.assertEqual(full.status_code, 200)
        url = f"/api/share/{full.json()['share_token']}/"
        body = APIClient().get(url)
        self.assertEqual(body.status_code, 200)
        self.assertEqual(len(body.json()["cards"]), CARDS)
        # #3224: the read evaluates the cap of opted-in swimlane values.
        values = body.json()["computed_values"]
        self.assertEqual(len(values), 8)
        self.assertTrue(all(v["lanes"][0]["cards"] > 0 for v in values))
        self.assertEqual(owner.delete(f"/api/v1/boards/{self.board.pk}/share/").status_code, 200)
        self.assertEqual(APIClient().get(url).status_code, 404)

    def test_requires_scale(self):
        with self.assertRaises(CommandError):
            call_command("seed_demo_data", "--share-link-board", stdout=StringIO())
