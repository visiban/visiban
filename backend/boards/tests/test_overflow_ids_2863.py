"""A non-finite number (``1e999``) is a 400, not a 500 (#2863).

JSON parses ``1e999`` to infinity and ``int(inf)`` raises ``OverflowError``,
which the handlers around these coercions did not catch.
"""
from unittest import mock

from django.contrib.auth import get_user_model
from django.db import connection
from django.test import TestCase
from rest_framework.test import APIClient

from boards.models import Board, BoardMembership, Card, Column, Swimlane
from boards.services import cards as card_services
from boards.services.errors import InvalidVersion

User = get_user_model()


class NonFiniteNumberTests(TestCase):
    def setUp(self):
        self.admin = admin = User.objects.create_user("admin2863o", "o2863@example.com", "pw")
        self.board = Board.objects.create(name="B", owner=admin)
        BoardMembership.objects.create(board=self.board, user=admin, role="admin")
        self.column = Column.objects.create(board=self.board, name="A", position=0)
        self.lane = Swimlane.objects.create(board=self.board, name="C", position=0)
        self.card = Card.objects.create(
            board=self.board, column=self.column, swimlane=self.lane, title="x", created_by=admin,
        )
        self.client = APIClient()
        # A session: creating a share link needs one (#3606).
        self.client.force_login(admin)
        self.base = f"/api/v1/boards/{self.board.pk}"
        self.card_url = f"{self.base}/cards/{self.card.pk}/"

    def _assert_400(self, method, url, body):
        # A raw body: ``format="json"`` cannot express 1e999.
        response = getattr(self.client, method)(url, body, content_type="application/json")
        self.assertEqual(response.status_code, 400, response.content)

    def test_card_custom_field_definition(self):
        self._assert_400(
            "patch", self.card_url,
            '{"custom_field_values": [{"field_definition": 1e999, "value": "a"}]}',
        )

    def test_swimlane_custom_field_definition(self):
        self._assert_400(
            "patch", f"{self.base}/swimlanes/{self.lane.pk}/",
            '{"custom_field_values": [{"field_definition": 1e999, "value": "a"}]}',
        )

    def test_card_update_version(self):
        # REST PATCH takes no version; only service callers (the MCP tool) pass
        # one, so this site is exercised at the service.
        with self.assertRaises(InvalidVersion):
            card_services.update_card(
                actor=self.admin, board=self.board, role="admin", card=self.card,
                submitted={}, apply=lambda: None, render=lambda card: {},
                expected_version=float("1e999"),
            )

    def test_card_update_position(self):
        # ``column`` and ``swimlane`` are left out: DRF's related field raises
        # on infinity on its own, past the coercion fixed here.
        self._assert_400("patch", self.card_url, '{"position": 1e999}')

    def test_card_move_version(self):
        self._assert_400(
            "post", f"{self.card_url}move/",
            f'{{"column": {self.column.pk}, "swimlane": {self.lane.pk}, "position": 0, "version": 1e999}}',
        )

    def test_relation_to_card(self):
        # The lock pre-read only runs where the database has SELECT FOR UPDATE;
        # force that branch so SQLite exercises it too.
        with mock.patch.object(connection.features, "has_select_for_update", True), \
                mock.patch.object(connection.ops, "for_update_sql", return_value=""):
            self._assert_400(
                "post", f"{self.card_url}relations/",
                '{"to_card": 1e999, "relation_type": "blocks"}',
            )

    def test_share_link_expires_in_days(self):
        self._assert_400("post", f"{self.base}/share/", '{"expires_in_days": 1e999}')

    def test_move_group_id(self):
        # A malformed group id is the same 404 as an unknown one.
        response = self.client.post(
            f"{self.base}/move-group/", '{"group_id": 1e999}', content_type="application/json",
        )
        self.assertEqual(response.status_code, 404, response.content)
