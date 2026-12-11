"""The MCP ``list_computed_values`` tool (#2857)."""
from django.contrib.auth import get_user_model
from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APIClient

from boards.models import (
    Board, BoardMembership, Card, Column, ComputedValueDefinition, CustomFieldDefinition,
    CustomFieldValue, Label, Swimlane,
)
from mcp_server import tools
from mcp_server.context import reset_current_user, set_current_user

User = get_user_model()


class ListComputedValuesTests(TestCase):
    def setUp(self):
        self.owner = User.objects.create_user("owner2857", "o2857@example.com", "pw")
        self.board = Board.objects.create(name="B", owner=self.owner)
        BoardMembership.objects.create(board=self.board, user=self.owner, role="admin")
        column = Column.objects.create(board=self.board, name="Todo", position=0)
        self.lane = Swimlane.objects.create(board=self.board, name="Lane", position=0)
        seats = CustomFieldDefinition.objects.create(
            board=self.board, name="Seats", field_type="number", position=0,
        )
        for position, value in enumerate(("5", "7")):
            card = Card.objects.create(
                board=self.board, column=column, swimlane=self.lane, title=value,
                position=position, created_by=self.owner,
            )
            CustomFieldValue.objects.create(card=card, field_definition=seats, value=value)
        self.definition = ComputedValueDefinition.objects.create(
            board=self.board, label="Seats total", aggregate="sum", field=seats,
        )

    def call(self, user, board_id):
        token = set_current_user(user)
        try:
            return tools.list_computed_values(board_id=board_id)
        finally:
            reset_current_user(token)

    def test_matches_the_rest_definitions_and_results(self):
        client = APIClient()
        client.force_authenticate(self.owner)
        base = f"/api/v1/boards/{self.board.pk}/computed-values/"
        definition = client.get(base).json()[0]
        rest = client.get(f"{base}results/").json()[0]

        result = self.call(self.owner, self.board.pk)

        self.assertEqual(
            result, [{**definition, "lanes": rest["lanes"], "groups": rest["groups"]}]
        )
        self.assertEqual(result[0]["lanes"][0]["value"], 12)

    def test_summary_widget_groups_match_rest(self):
        # #2664: a Summary widget grouped by a dropdown field carries the same
        # group_by, group_field and groups as REST.
        stage = CustomFieldDefinition.objects.create(
            board=self.board, name="Stage", field_type="dropdown", position=1,
            choices_json=["Won", "Lost"],
        )
        card = Card.objects.filter(board=self.board).first()
        CustomFieldValue.objects.create(card=card, field_definition=stage, value="Won")
        ComputedValueDefinition.objects.create(
            board=self.board, label="By stage", aggregate="count", position=1,
            placement="summary", group_by="field", group_field=stage,
        )
        client = APIClient()
        client.force_authenticate(self.owner)
        base = f"/api/v1/boards/{self.board.pk}/computed-values/"
        definitions = client.get(base).json()
        rest = client.get(f"{base}results/").json()

        result = self.call(self.owner, self.board.pk)

        self.assertEqual(result, [
            {**d, "lanes": r["lanes"], "groups": r["groups"]} for d, r in zip(definitions, rest)
        ])
        widget = result[1]
        self.assertEqual((widget["group_by"], widget["group_field"]), ("field", stage.pk))
        self.assertEqual(
            [(g["kind"], g["choice"], g["cards"]) for g in widget["groups"]],
            [("choice", "Won", 1), ("choice", "Lost", 0), ("none", None, 1)],
        )

    def test_every_board_role_may_read(self):
        for role in ("admin", "member", "collaborator", "viewer"):
            with self.subTest(role=role):
                user = User.objects.create_user(f"{role}2857", f"{role}@example.com", "pw")
                BoardMembership.objects.create(board=self.board, user=user, role=role)
                self.assertEqual(self.call(user, self.board.pk)[0]["id"], self.definition.pk)

    def test_non_member_gets_the_same_error_as_a_missing_board(self):
        outsider = User.objects.create_user("out2857", "out@example.com", "pw")
        denied = self.call(outsider, self.board.pk)
        self.assertEqual(denied["error"]["code"], "board_not_found")
        self.assertEqual(denied, self.call(outsider, self.board.pk + 10_000))

    def test_absent_board_id_is_denied(self):
        self.assertEqual(self.call(self.owner, None)["error"]["code"], "board_not_found")

    def test_absent_user_is_refused(self):
        # No MCP user bound (#1075): the tool raises rather than reading as nobody.
        with self.assertRaises(RuntimeError):
            tools.list_computed_values(board_id=self.board.pk)

    def test_only_this_boards_definitions_are_listed(self):
        other = Board.objects.create(name="Other", owner=self.owner)
        ComputedValueDefinition.objects.create(board=other, aggregate="count", label="Other")
        self.assertEqual([d["id"] for d in self.call(self.owner, self.board.pk)], [self.definition.pk])

    def test_board_with_no_definitions_is_an_empty_list(self):
        self.definition.delete()
        self.assertEqual(self.call(self.owner, self.board.pk), [])

    def test_query_count_does_not_grow_with_definitions(self):
        label = Label.objects.create(board=self.board, name="VIP", color="#EAB308")
        seats = self.definition.field
        for scope in ({"card_scope": "open"}, {"card_scope": "label", "scope_label": label}):
            ComputedValueDefinition.objects.create(board=self.board, aggregate="sum", field=seats, **scope)
        with CaptureQueriesContext(connection) as three:
            self.call(self.owner, self.board.pk)
        for position in range(3, 8):
            ComputedValueDefinition.objects.create(
                board=self.board, aggregate="max", field=seats, position=position,
                card_scope="label", scope_label=label,
            )
        with CaptureQueriesContext(connection) as eight:
            self.assertEqual(len(self.call(self.owner, self.board.pk)), 8)
        self.assertEqual(len(eight), len(three))
