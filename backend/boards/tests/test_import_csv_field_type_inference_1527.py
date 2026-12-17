"""Opt-in custom field type inference on CSV import (#1527).

A CSV carries no field type, so #1449 imports every ``Custom:`` /
``Swimlane Custom:`` column as a ``text`` field. With ``infer_field_types``
the importer types a column ``number``, ``checkbox`` or ``date`` only when at
least three non-empty cells all have that type's canonical shape, so no value
is ever changed or dropped by the inference. Decision record:
``csv-custom-field-type-inference`` in docs/adr/0018-csv-custom-field-type-inference.md.
"""

import csv
import io
import json
from unittest import mock

from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import (
    Board,
    CustomFieldDefinition,
    CustomFieldValue,
    SwimlaneCustomFieldDefinition,
    SwimlaneCustomFieldValue,
)
from boards.tests.test_import_csv_custom_fields import _csv, _csv_file, _definition
from boards.views.import_export import (
    BoardExportThrottle,
    BoardImportThrottle,
    _infer_csv_field_type,
)

_URL = "/api/v1/boards/import/"
_INFER = {"infer_field_types": True}


class InferCsvFieldTypeUnitTests(TestCase):
    """The pure rule: every non-empty cell, at least three of them."""

    def test_canonical_shapes_are_typed(self):
        self.assertEqual(_infer_csv_field_type(["5", "-8", "13.25", "0"]), "number")
        self.assertEqual(_infer_csv_field_type(["true", "false", "true"]), "checkbox")
        self.assertEqual(
            _infer_csv_field_type(["2026-01-05", "2026-12-31", "2024-02-29"]), "date"
        )
        # Blanks are not evidence either way.
        self.assertEqual(_infer_csv_field_type(["1", "", "2", "", "3"]), "number")

    def test_too_few_cells_stay_text(self):
        self.assertEqual(_infer_csv_field_type(["5", "8", "", ""]), "text")
        self.assertEqual(_infer_csv_field_type([]), "text")

    def test_ambiguous_shapes_stay_text(self):
        for cells in (
            ["1/2", "3/4", "5/8"],  # fractions or dates
            ["001", "002", "010"],  # zero-padded identifiers
            ["02134", "10001", "94105"],  # ZIP codes with a leading zero
            ["1e3", "2", "3"],  # exponent
            ["+5", "6", "7"],  # explicit sign
            ["1,000", "2", "3"],  # digit grouping
            ["1.", "2", "3"],  # trailing point
            [".5", "2", "3"],  # leading point
            ["12", "13", "n/a"],  # one non-numeric cell
            ["NaN", "Infinity", "1"],
            ["True", "False", "True"],  # not the exported spelling
            ["yes", "no", "yes"],
            ["1", "0", "true"],  # mixed checkbox and number
            ["2026-02-30", "2026-01-01", "2026-01-02"],  # impossible date
            ["2026-1-5", "2026-01-01", "2026-01-02"],  # unpadded
            ["20260105", "2026-01-01", "2026-01-02"],  # basic ISO format
            ["2026-01-01", "5", "6"],  # dates mixed with numbers
            ["5\x00", "6", "7"],  # NUL byte
            ["١٢", "2", "3"],  # non-ASCII digits
        ):
            with self.subTest(cells=cells):
                self.assertEqual(_infer_csv_field_type(cells), "text")


@mock.patch.object(BoardImportThrottle, "allow_request", return_value=True)
@mock.patch.object(BoardExportThrottle, "allow_request", return_value=True)
class CsvFieldTypeInferenceImportTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.user = User.objects.create_user(username="importer", password="pass")
        self.client.force_authenticate(self.user)

    def _post(self, content, options=None, filename="board.csv"):
        payload = {"file": _csv_file(content, filename)}
        if options is not None:
            payload["options"] = json.dumps(options)
        return self.client.post(_URL, payload, format="multipart")

    def _ok(self, content, options=None):
        resp = self._post(content, options)
        self.assertEqual(
            resp.status_code, status.HTTP_201_CREATED, getattr(resp, "data", None)
        )
        return resp, Board.objects.get(pk=resp.data["id"])

    @staticmethod
    def _card_types(board):
        return dict(
            CustomFieldDefinition.objects.filter(board=board).values_list(
                "name", "field_type"
            )
        )

    @staticmethod
    def _card_values(board, name):
        return sorted(
            CustomFieldValue.objects.filter(
                card__board=board, field_definition__name=name
            ).values_list("card__title", "value")
        )

    _TYPED_CSV = _csv(
        ["Custom: Points", "Custom: Done", "Custom: Due", "Custom: Note"],
        ["A", "To Do", "L", "5", "true", "2026-01-05", "hello"],
        ["B", "To Do", "L", "-8", "false", "2026-02-28", "7"],
        ["C", "To Do", "L", "13.50", "true", "2026-03-01", "8"],
        ["D", "To Do", "L", "", "", "", ""],
    )

    def test_default_import_is_unchanged_every_column_text(self, *_):
        resp, board = self._ok(self._TYPED_CSV)
        self.assertEqual(set(self._card_types(board).values()), {"text"})
        summary = resp.data["import_summary"]
        self.assertNotIn("inferred_field_types", summary)
        self.assertNotIn("infer_field_types", summary["options_applied"])

    def test_explicit_false_is_echoed_and_infers_nothing(self, *_):
        resp, board = self._ok(self._TYPED_CSV, {"infer_field_types": False})
        self.assertEqual(set(self._card_types(board).values()), {"text"})
        summary = resp.data["import_summary"]
        self.assertIs(summary["options_applied"]["infer_field_types"], False)
        self.assertNotIn("inferred_field_types", summary)

    def test_opt_in_types_columns_and_keeps_every_value_byte_for_byte(self, *_):
        resp, board = self._ok(self._TYPED_CSV, _INFER)
        self.assertEqual(
            self._card_types(board),
            {"Points": "number", "Done": "checkbox", "Due": "date", "Note": "text"},
        )
        self.assertEqual(
            self._card_values(board, "Points"),
            [("A", "5"), ("B", "-8"), ("C", "13.50")],
        )
        self.assertEqual(
            self._card_values(board, "Done"),
            [("A", "true"), ("B", "false"), ("C", "true")],
        )
        self.assertEqual(
            self._card_values(board, "Due"),
            [("A", "2026-01-05"), ("B", "2026-02-28"), ("C", "2026-03-01")],
        )
        summary = resp.data["import_summary"]
        self.assertIs(summary["options_applied"]["infer_field_types"], True)
        self.assertEqual(
            summary["inferred_field_types"],
            [
                {"column": "Custom: Points", "field_type": "number"},
                {"column": "Custom: Done", "field_type": "checkbox"},
                {"column": "Custom: Due", "field_type": "date"},
            ],
        )

    def test_mixed_looking_columns_stay_text_with_values_unchanged(self, *_):
        header = [
            "Custom: Ratio",
            "Custom: Code",
            "Custom: Ticket",
            "Custom: Flag",
            "Custom: When",
        ]
        rows = [
            ["A", "To Do", "L", "1/2", "001", "1042", "true", "2026-01-01"],
            ["B", "To Do", "L", "3/4", "002", "1043", "false", "2026-01-02"],
            ["C", "To Do", "L", "5/8", "010", "1050-a", "maybe", "2026-02-30"],
        ]
        resp, board = self._ok(_csv(header, *rows), _INFER)
        self.assertEqual(set(self._card_types(board).values()), {"text"})
        self.assertEqual(resp.data["import_summary"]["inferred_field_types"], [])
        self.assertEqual(
            self._card_values(board, "Code"), [("A", "001"), ("B", "002"), ("C", "010")]
        )
        self.assertEqual(self._card_values(board, "Ticket")[2], ("C", "1050-a"))

    def test_sanitized_formula_cell_keeps_a_numeric_column_text(self, *_):
        # A formula the export would strip (``=4``) or a value the export left
        # sanitized (``1+1``) is not a number: the column stays text and the
        # cell is stored as given, as without the option.
        resp, board = self._ok(
            _csv(
                ["Custom: Score"],
                ["A", "To Do", "L", "-5"],
                ["B", "To Do", "L", "-3"],
                ["C", "To Do", "L", "=4"],
                ["D", "To Do", "L", "1+1"],
            ),
            _INFER,
        )
        self.assertEqual(self._card_types(board), {"Score": "text"})
        self.assertEqual(
            self._card_values(board, "Score"),
            [("A", "-5"), ("B", "-3"), ("C", "=4"), ("D", "1+1")],
        )
        self.assertEqual(resp.data["import_summary"]["inferred_field_types"], [])

    def test_negative_numbers_round_trip_through_export_as_numbers(self, *_):
        # A number field's canonical negative value is exported unsanitized
        # (#1449), so the inferred field gets the same signed values back.
        source = {
            "schema_version": 2,
            "name": "Source",
            "description": "",
            "columns": [{"name": "To Do", "position": 0}],
            "swimlanes": [{"name": "East", "position": 0}],
            "labels": [],
            "custom_fields": [_definition("Delta", "number")],
            "cards": [
                {
                    "title": t,
                    "column": "To Do",
                    "swimlane": "East",
                    "custom_field_values": {"Delta": v},
                }
                for t, v in (("A", "-5"), ("B", "-0.25"), ("C", "12"))
            ],
        }
        f = io.BytesIO(json.dumps(source).encode())
        f.name = "board.json"
        made = self.client.post(_URL, {"file": f}, format="multipart")
        self.assertEqual(made.status_code, status.HTTP_201_CREATED, made.data)
        exported = (
            self.client.get(f"/api/v1/boards/{made.data['id']}/export/")
            .getvalue()
            .decode()
        )
        rows = list(csv.reader(io.StringIO(exported)))
        col = rows[0].index("Custom: Delta")
        self.assertEqual(sorted(r[col] for r in rows[1:]), ["-0.25", "-5", "12"])

        _, board = self._ok(exported, _INFER)
        self.assertEqual(self._card_types(board), {"Delta": "number"})
        self.assertEqual(
            self._card_values(board, "Delta"), [("A", "-5"), ("B", "-0.25"), ("C", "12")]
        )

    def test_swimlane_column_counts_one_observation_per_lane(self, *_):
        # Each lane's value is repeated on every card row of the lane, so two
        # lanes are two observations however many rows carry them.
        two_lanes = _csv(
            ["Swimlane Custom: Quota"],
            *[["T%d" % i, "To Do", "East" if i % 2 else "West", "10" if i % 2 else "20"]
              for i in range(10)],
        )
        resp, board = self._ok(two_lanes, _INFER)
        self.assertEqual(
            SwimlaneCustomFieldDefinition.objects.get(board=board).field_type, "text"
        )
        self.assertEqual(resp.data["import_summary"]["inferred_field_types"], [])

        three_lanes = _csv(
            ["Swimlane Custom: Quota"],
            ["A", "To Do", "East", "-1200"],
            ["B", "To Do", "West", "300"],
            ["C", "To Do", "North", "0"],
            ["D", "To Do", "North", "0"],
        )
        resp, board = self._ok(three_lanes, _INFER)
        self.assertEqual(
            SwimlaneCustomFieldDefinition.objects.get(board=board).field_type, "number"
        )
        self.assertEqual(
            sorted(
                SwimlaneCustomFieldValue.objects.filter(
                    swimlane__board=board
                ).values_list("swimlane__name", "value")
            ),
            [("East", "-1200"), ("North", "0"), ("West", "300")],
        )
        self.assertEqual(
            resp.data["import_summary"]["inferred_field_types"],
            [{"column": "Swimlane Custom: Quota", "field_type": "number"}],
        )

    def test_option_is_refused_on_a_json_import(self, *_):
        f = io.BytesIO(json.dumps({"name": "B", "columns": [], "swimlanes": []}).encode())
        f.name = "board.json"
        resp = self.client.post(
            _URL, {"file": f, "options": json.dumps(_INFER)}, format="multipart"
        )
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("infer_field_types", str(resp.data["detail"]))

    def test_non_boolean_option_is_refused(self, *_):
        resp = self._post(self._TYPED_CSV, {"infer_field_types": "yes"})
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertFalse(Board.objects.exists())
