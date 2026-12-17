"""Computed value definitions round-trip through board export/import (#2856).

References travel by name and resolve only against the rows the import just
created, so a file cannot attach a definition to another board's field, label
or column.
"""
import copy
import json

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase
from rest_framework.test import APIClient

from boards.models import (
    Board, BoardMembership, Column, ComputedValueDefinition, CustomFieldDefinition, Label, Swimlane,
)

User = get_user_model()

KEYS = ("position", "label", "aggregate", "card_scope", "filter_mode", "placement")


class ComputedValueExportImportTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create_user("admin2856", "a2856@example.com", "pw")
        self.board = Board.objects.create(name="Source", owner=self.admin)
        BoardMembership.objects.create(board=self.board, user=self.admin, role="admin")
        self.todo = Column.objects.create(board=self.board, name="Todo", position=0)
        self.done = Column.objects.create(board=self.board, name="Done", position=1, is_done=True)
        Swimlane.objects.create(board=self.board, name="Lane", position=0)
        self.seats = CustomFieldDefinition.objects.create(
            board=self.board, name="Seats", field_type="number", position=0,
        )
        self.vip = Label.objects.create(board=self.board, name="VIP", color="#EAB308")
        self._define(position=0, label="Seats total", aggregate="sum", field=self.seats,
                     filter_mode="whole_lane")
        self._define(position=1, label="VIP count", aggregate="count", card_scope="label",
                     scope_label=self.vip)
        self._define(position=2, label="Avg", aggregate="average", field=self.seats,
                     card_scope="columns", scope_column_ids=[self.done.pk, self.todo.pk])
        self.client = APIClient()
        self.client.force_authenticate(self.admin)

    def _define(self, **values):
        return ComputedValueDefinition.objects.create(board=self.board, **values)

    def _export(self):
        response = self.client.get(f"/api/v1/boards/{self.board.pk}/export/?format=json")
        self.assertEqual(response.status_code, 200, getattr(response, "data", None))
        return json.loads(response.content)

    def _import(self, payload, **extra):
        upload = SimpleUploadedFile("b.json", json.dumps(payload).encode(), content_type="application/json")
        return self.client.post("/api/v1/boards/import/", {"file": upload, **extra}, format="multipart")

    def _imported(self, payload, **extra):
        response = self._import(payload, **extra)
        self.assertEqual(response.status_code, 201, response.data)
        board = Board.objects.exclude(pk=self.board.pk).latest("pk")
        return board, list(board.computed_value_definitions.order_by("position")), response

    def _warnings(self, response):
        return response.data["import_summary"].get("warnings", [])

    def test_export_carries_names_and_no_ids(self):
        self.assertEqual(self._export()["computed_values"], [
            {"label": "Seats total", "aggregate": "sum", "field": "Seats", "card_scope": "all",
             "scope_label": None, "scope_columns": [], "filter_mode": "whole_lane", "placement": "swimlane", "group_by": "swimlane", "group_field": None,
             "show_on_share_link": False},
            {"label": "VIP count", "aggregate": "count", "field": None, "card_scope": "label",
             "scope_label": "VIP", "scope_columns": [], "filter_mode": "follow", "placement": "swimlane", "group_by": "swimlane", "group_field": None,
             "show_on_share_link": False},
            {"label": "Avg", "aggregate": "average", "field": "Seats", "card_scope": "columns",
             "scope_label": None, "scope_columns": ["Done", "Todo"], "filter_mode": "follow",
             "placement": "swimlane", "group_by": "swimlane", "group_field": None,
             "show_on_share_link": False},
        ])

    def test_share_flag_round_trips_and_imports_off_unless_a_real_true(self):
        """#3224: the flag carries; a non-boolean, an older file or a Summary
        widget imports off."""
        ComputedValueDefinition.objects.filter(board=self.board, label="Seats total").update(
            show_on_share_link=True,
        )
        payload = self._export()
        self.assertIs(payload["computed_values"][0]["show_on_share_link"], True)
        payload["computed_values"][1]["show_on_share_link"] = "yes"
        payload["computed_values"][2].pop("show_on_share_link")
        _board, copies, _response = self._imported(payload)
        self.assertEqual([c.show_on_share_link for c in copies], [True, False, False])
        widget = {**payload["computed_values"][1], "placement": "summary", "show_on_share_link": True}
        _board, copies, _response = self._imported({**payload, "computed_values": [widget]})
        self.assertEqual([c.show_on_share_link for c in copies], [False])

    def test_round_trip_remaps_every_reference_to_the_new_board(self):
        payload = self._export()
        board, copies, response = self._imported(payload)
        originals = list(self.board.computed_value_definitions.order_by("position"))
        self.assertEqual(
            [[getattr(d, k) for k in KEYS] for d in copies],
            [[getattr(d, k) for k in KEYS] for d in originals],
        )
        field = board.custom_field_definitions.get(name="Seats")
        self.assertEqual([d.field_id for d in copies], [field.pk, None, field.pk])
        self.assertEqual(copies[1].scope_label_id, board.labels.get(name="VIP").pk)
        self.assertEqual(
            copies[2].scope_column_ids,
            [board.columns.get(name="Done").pk, board.columns.get(name="Todo").pk],
        )
        self.assertNotIn(copies[0].uid, {d.uid for d in originals})
        self.assertEqual(self._warnings(response), [])

    def test_file_without_the_key_imports_with_no_definitions(self):
        payload = self._export()
        for value in ("absent", None):
            with self.subTest(value=value):
                data = copy.deepcopy(payload)
                if value == "absent":
                    del data["computed_values"]
                else:
                    data["computed_values"] = value
                _, copies, _ = self._imported(data)
                self.assertEqual(copies, [])

    def test_another_boards_ids_and_names_never_attach(self):
        other = Board.objects.create(name="Other", owner=self.admin)
        other_field = CustomFieldDefinition.objects.create(
            board=other, name="Secret", field_type="number", position=0,
        )
        other_label = Label.objects.create(board=other, name="Private", color="#EAB308")
        other_column = Column.objects.create(board=other, name="Hidden", position=0)
        payload = self._export()
        payload["computed_values"] = [
            # Id keys are not read at all.
            {"aggregate": "count", "card_scope": "label", "scope_label_id": other_label.pk,
             "field_id": other_field.pk},
            {"aggregate": "count", "card_scope": "columns", "scope_column_ids": [other_column.pk]},
            # Names that exist only on another board resolve to nothing.
            {"aggregate": "sum", "field": "Secret"},
            {"aggregate": "count", "card_scope": "label", "scope_label": "Private"},
            {"aggregate": "count", "card_scope": "columns", "scope_columns": ["Hidden"]},
        ]
        _, copies, response = self._imported(payload)
        self.assertEqual(len(copies), 4)  # the "Secret" sum is skipped
        self.assertEqual([d.position for d in copies], [0, 1, 2, 3])
        for definition in copies:
            self.assertIsNone(definition.field_id)
            self.assertIsNone(definition.scope_label_id)
            self.assertEqual(definition.scope_column_ids, [])
        self.assertEqual(len(self._warnings(response)), 3)

    def test_ids_where_names_belong_are_400(self):
        payload = self._export()
        for entry in (
            {"aggregate": "sum", "field": self.seats.pk},
            {"aggregate": "count", "card_scope": "label", "scope_label": self.vip.pk},
            {"aggregate": "count", "card_scope": "columns", "scope_columns": [self.todo.pk]},
        ):
            with self.subTest(entry=entry):
                payload["computed_values"] = [entry]
                self.assertEqual(self._import(payload).status_code, 400)
        self.assertEqual(Board.objects.count(), 1)

    def test_malformed_values_are_400_and_create_nothing(self):
        payload = self._export()
        count = {"aggregate": "count"}
        for value in (
            {}, "x", 0, [1], [{**count, "aggregate": "median"}], [{**count, "aggregate": []}],
            [{**count, "card_scope": "none"}], [{**count, "filter_mode": None}],
            [{**count, "placement": "header"}], [{**count, "label": 5}], [{**count, "label": "x" * 25}],
            [{**count, "label": "a\x00"}], [{**count, "field": ""}], [{**count, "scope_columns": "Todo"}],
            [{**count, "scope_columns": ["c"] * 51}], [{"aggregate": "sum"}], [{}],
        ):
            with self.subTest(value=value):
                payload["computed_values"] = value
                response = self._import(payload)
                self.assertEqual(response.status_code, 400, response.data)
        self.assertEqual(Board.objects.count(), 1)

    def test_lone_surrogates_are_never_a_500(self):
        payload = self._export()
        payload["computed_values"] = [{"aggregate": "count", "label": "a\ud800"}]
        self.assertEqual(self._import(payload).status_code, 400)
        self.assertEqual(Board.objects.count(), 1)
        # An unmatched name is only echoed in a warning.
        payload["computed_values"] = [
            {"aggregate": "sum", "field": "\ud800"},
            {"aggregate": "count", "card_scope": "label", "scope_label": "\ud800"},
            {"aggregate": "count", "card_scope": "columns", "scope_columns": ["\ud800"]},
        ]
        _, _, response = self._imported(payload)
        self.assertEqual(len(self._warnings(response)), 3)
        response.content.decode("utf-8")

    def test_export_tolerates_a_stored_scope_that_is_not_a_list(self):
        ComputedValueDefinition.objects.filter(board=self.board).update(scope_column_ids=5)
        self.assertEqual({tuple(v["scope_columns"]) for v in self._export()["computed_values"]}, {()})

    def test_over_the_cap_is_limit_exceeded(self):
        payload = self._export()
        payload["computed_values"] = [{"aggregate": "count"}] * (ComputedValueDefinition.MAX_PER_BOARD + 1)
        response = self._import(payload)
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.data["code"], "limit_exceeded")

    def test_non_number_field_is_skipped_and_blank_label_derived(self):
        payload = self._export()
        payload["custom_fields"].append({"name": "Notes", "field_type": "text"})
        payload["computed_values"] = [
            {"aggregate": "sum", "field": "Notes"},
            {"aggregate": "max", "field": "Seats", "label": "  "},
        ]
        _, copies, response = self._imported(payload)
        self.assertEqual([d.label for d in copies], ["Highest Seats"])
        self.assertEqual(len(self._warnings(response)), 1)

    def test_labels_option_off_keeps_the_definition_with_no_label(self):
        _, copies, response = self._imported(self._export(), options=json.dumps({"labels": False}))
        self.assertEqual(copies[1].card_scope, "label")
        self.assertIsNone(copies[1].scope_label_id)
        self.assertEqual(len(self._warnings(response)), 1)
