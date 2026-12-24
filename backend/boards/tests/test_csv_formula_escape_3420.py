"""CSV export quotes formula prefixes and CSV import removes the quote (#3420)."""

import csv
import io

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import SimpleTestCase
from rest_framework import status
from rest_framework.test import APITestCase

from boards.models import (
    Board,
    BoardMembership,
    Card,
    Column,
    CustomFieldDefinition,
    CustomFieldValue,
    Label,
    Swimlane,
)
from boards.views.import_export import (
    _cell,
    _sanitize_csv_field,
    _unescape_csv_field,
)

User = get_user_model()

TRIGGERS = ("=", "+", "-", "@", "\t", "\r")
VALUES = [
    *(f"{c}x" for c in TRIGGERS),
    *(f"'{c}x" for c in TRIGGERS),
    *(f"''{c}x" for c in TRIGGERS),
    "\t=x", "\r\t@x", "-5 degrees", "- item one", "@bob please",
    "'", "''", "'hello", "' =x", "a'-b", " =x", "plain", "",
    " '-5", "\n'=x", "\t'=x", "  ''@x", "-x  ", "'-x\n",
]


class EscapeRuleTests(SimpleTestCase):
    def test_round_trip_is_exact(self):
        for value in VALUES:
            with self.subTest(value=value):
                self.assertEqual(_unescape_csv_field(_sanitize_csv_field(value)), value)
                # The importer trims, but never a tab or CR the export escaped.
                escaped = _sanitize_csv_field(value) != value
                expected = value.rstrip() if escaped else value.strip()
                self.assertEqual(_cell({"T": _sanitize_csv_field(value)}, "T"), expected)

    def test_exported_cell_never_starts_with_a_formula_character(self):
        for value in VALUES:
            with self.subTest(value=value):
                self.assertNotIn(_sanitize_csv_field(value)[:1], TRIGGERS)

    def test_absent_and_non_string_cells(self):
        self.assertIsNone(_sanitize_csv_field(None))
        self.assertEqual(_sanitize_csv_field(-5), -5)
        for row in ({}, {"Title": None}, {"Title": "  "}):
            self.assertEqual(_cell(row, "Title"), "")

    def test_cell_unescapes_only_at_the_start_of_the_raw_cell(self):
        self.assertEqual(_cell({"T": "'-5  "}, "T"), "-5")
        self.assertEqual(_cell({"T": "  '-5  "}, "T"), "'-5")
        self.assertEqual(_cell({"T": "\n'=x"}, "T"), "'=x")
        self.assertEqual(_cell({"T": "'\t=x"}, "T"), "\t=x")


class CsvRoundTripTests(APITestCase):
    def setUp(self):
        self.owner = User.objects.create_user(username="-owner", password="pass")
        self.client.force_authenticate(self.owner)

    def _import(self, text):
        upload = SimpleUploadedFile("b.csv", text.encode(), content_type="text/csv")
        r = self.client.post("/api/v1/boards/import/", {"file": upload}, format="multipart")
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        return Board.objects.get(pk=r.data["id"])

    def _export(self, board):
        r = self.client.get(f"/api/v1/boards/{board.pk}/export/?format=csv")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        return r.getvalue().decode()

    def test_export_then_import_keeps_every_character(self):
        board = Board.objects.create(name="Src", owner=self.owner)
        BoardMembership.objects.create(board=board, user=self.owner, role="owner")
        col = Column.objects.create(board=board, name="-Doing", position=0)
        lane = Swimlane.objects.create(board=board, name="@Lane", position=0)
        card = Card.objects.create(
            board=board, column=col, swimlane=lane, title="'=cmd",
            description="- item one\n- item two", assignee=self.owner,
            created_by=self.owner, position=0,
        )
        for name in ("plain", "-minus", "'hello"):
            card.labels.add(Label.objects.create(board=board, name=name, color="#111111"))
        field = CustomFieldDefinition.objects.create(board=board, name="Note", field_type="text", position=0)
        CustomFieldValue.objects.create(card=card, field_definition=field, value="+1 more")

        exported = self._export(board)
        for row in csv.reader(io.StringIO(exported)):
            for cell in row:
                self.assertNotIn(cell[:1], TRIGGERS)

        imported = self._import(exported)
        copy = imported.cards.get()
        self.assertEqual(copy.title, "'=cmd")
        self.assertEqual(copy.description, "- item one\n- item two")
        self.assertEqual(copy.column.name, "-Doing")
        self.assertEqual(copy.swimlane.name, "@Lane")
        self.assertEqual(copy.assignee, self.owner)
        self.assertEqual(sorted(lb.name for lb in copy.labels.all()), ["'hello", "-minus", "plain"])
        self.assertEqual(copy.custom_field_values.get().value, "+1 more")

    def test_earlier_and_hand_written_files(self):
        # No quote: stored as written. A quote that is not before a formula
        # character stays. A quote that is before one is read as the escape.
        board = self._import(
            "Title,Column,Swimlane,Description\n"
            "-5 degrees,To Do,L,=1+1\n"
            "'hello,To Do,L,''\n"
            "'-quoted,To Do,L,\n"
        )
        cards = {c.title: c.description for c in board.cards.all()}
        self.assertEqual(cards, {"-5 degrees": "=1+1", "'hello": "''", "-quoted": ""})
