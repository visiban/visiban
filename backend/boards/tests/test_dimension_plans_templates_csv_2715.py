"""Dimension plans are carried by JSON only: not by CSV, not by templates (#2715).

#2704 carries a card's dimension plans (owner, next action, target date)
through the JSON export and import. #2715 decides the other two surfaces:

* the CSV export writes no plan columns, and the CSV import creates no plan,
  because a CSV import cannot recreate a dimension field (it creates every
  ``Custom:`` column as a plain, non-dimension field) and a plan needs one;
* a board template creates no plan, because a template creates no cards and
  no per-field default plan exists for it to carry.

These tests pin that documented behavior. Decision record:
``dimension-plans-templates-csv`` in docs/adr/0019-dimension-plans-templates-csv.md.
"""

import csv
import datetime
import io
import json
from unittest import mock

from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import (
    Board,
    BoardMembership,
    BoardTemplate,
    Card,
    CardDimensionPlan,
    Column,
    CustomFieldDefinition,
    CustomFieldValue,
    Swimlane,
)
from boards.tests.conftest import _make_board
from boards.tests.test_import_csv_custom_fields import _csv, _csv_file
from boards.utils import create_template_columns
from boards.views.import_export import BoardExportThrottle, BoardImportThrottle

# Not pure digits (#2866): ids and timestamps share the file.
_NEXT_ACTION = "Book pen-test 7319.58"
_TARGET = datetime.date(2031, 4, 17)
_OWNER = "planowner2715"
_IMPORT_URL = "/api/v1/boards/import/"


@mock.patch("boards.broadcast.broadcast_board_event")
@mock.patch.object(BoardImportThrottle, "allow_request", return_value=True)
@mock.patch.object(BoardExportThrottle, "allow_request", return_value=True)
class CsvCarriesNoDimensionPlanTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.admin = User.objects.create_user(username="admin2715", password="pass")
        self.client.force_authenticate(self.admin)
        self.board = _make_board(self.admin)
        owner = User.objects.create_user(username=_OWNER, password="pass")
        BoardMembership.objects.create(
            board=self.board, user=owner, role=BoardMembership.Role.MEMBER
        )
        col = Column.objects.create(board=self.board, name="Review", position=0)
        lane = Swimlane.objects.create(board=self.board, name="Lane", position=0)
        self.card = Card.objects.create(
            board=self.board, column=col, swimlane=lane, title="Launch",
            created_by=self.admin, position=0,
        )
        self.dim = CustomFieldDefinition.objects.create(
            board=self.board, name="Security", field_type="dropdown",
            choices_json=["Pending", "Approved"], is_dimension=True,
            choice_resolutions={"Approved": "satisfied"}, position=0,
        )
        CustomFieldValue.objects.create(
            card=self.card, field_definition=self.dim, value="Pending"
        )
        CardDimensionPlan.objects.create(
            card=self.card, field_definition=self.dim, owner=owner,
            next_action=_NEXT_ACTION, target_date=_TARGET,
        )

    def _export(self, fmt=None):
        url = f"/api/v1/boards/{self.board.pk}/export/"
        resp = self.client.get(url, {"format": fmt} if fmt else {})
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        return b"".join(resp.streaming_content).decode() if resp.streaming else resp.content.decode()

    def _import(self, content):
        resp = self.client.post(
            _IMPORT_URL, {"file": _csv_file(content)}, format="multipart"
        )
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, getattr(resp, "data", None))
        return Board.objects.get(pk=resp.data["id"])

    def test_csv_export_has_the_dimension_value_but_no_plan(self, *_):
        text = self._export()
        rows = list(csv.reader(io.StringIO(text)))
        header, [row] = rows[0], rows[1:]
        # The dimension's value is an ordinary custom field column.
        self.assertEqual(row[header.index("Custom: Security")], "Pending")
        # No column for the plan, and none of its parts anywhere in the file.
        self.assertFalse([h for h in header if "plan" in h.lower() or "owner" in h.lower()])
        for part in (_NEXT_ACTION, _TARGET.isoformat(), _OWNER):
            self.assertNotIn(part, text)

    def test_json_export_carries_the_plan_the_csv_leaves_out(self, *_):
        # JSON is the lossless format for plans (#2704): the contrast above
        # is a decision, not a gap in the board's data.
        data = json.loads(self._export("json"))
        self.assertEqual(
            data["cards"][0]["dimension_plans"]["Security"],
            {"owner": _OWNER, "next_action": _NEXT_ACTION, "target_date": _TARGET.isoformat()},
        )

    def test_csv_round_trip_creates_no_dimension_field_and_no_plan(self, *_):
        board = self._import(self._export())
        field = CustomFieldDefinition.objects.get(board=board, name="Security")
        # The CSV cannot say a field was a dimension, so there is nothing for
        # a plan to attach to: the reason plan columns would be export-only.
        self.assertFalse(field.is_dimension)
        self.assertEqual(field.field_type, "text")
        self.assertEqual(
            CustomFieldValue.objects.get(card__board=board, field_definition=field).value,
            "Pending",
        )
        self.assertFalse(CardDimensionPlan.all_objects.filter(card__board=board).exists())

    def test_plan_like_csv_columns_are_ignored_not_refused(self, *_):
        content = _csv(
            ["Custom: Security", "Plan: Security Owner", "Plan: Security Next Action",
             "Plan: Security Target Date"],
            ["Launch", "Review", "Lane", "Pending", _OWNER, _NEXT_ACTION, _TARGET.isoformat()],
        )
        board = self._import(content)
        self.assertEqual(
            list(CustomFieldDefinition.objects.filter(board=board).values_list("name", flat=True)),
            ["Security"],
        )
        self.assertFalse(CardDimensionPlan.all_objects.filter(card__board=board).exists())


class TemplateCarriesNoDimensionPlanTests(TestCase):
    def test_template_tracks_create_dimensions_but_no_cards_and_no_plans(self):
        user = User.objects.create_user(username="tmpl2715", password="pass")
        # Plan-shaped keys a provider might send are ignored: no template key
        # carries plan content today.
        template = BoardTemplate.objects.create(
            name="Plan template", slug="plan-template-2715", description="d",
            columns_json=[
                {
                    "name": "Review", "tracks": ["Security"],
                    "dimension_plans": {"Security": {"next_action": _NEXT_ACTION}},
                    "plan": {"next_action": _NEXT_ACTION, "target_date_offset_days": 5},
                },
                {"name": "Done", "is_done": True},
            ],
        )
        board = Board.objects.create(name="From template", owner=user)
        create_template_columns(board, template, actor=user)
        field = CustomFieldDefinition.objects.get(board=board)
        self.assertEqual(field.name, "Security")
        self.assertTrue(field.is_dimension)
        self.assertFalse(Card.objects.filter(board=board).exists())
        self.assertFalse(CardDimensionPlan.all_objects.filter(field_definition__board=board).exists())
