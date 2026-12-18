"""Computed value results carry the definition version they answer (#3228).

A remote viewer's definition list can lag an admin's edit: a results read
triggered by a card event can land before ``computed_value.updated``. Each
result therefore names the ``version`` of the definition it was computed for,
and the definition read carries the same value, so the client compares two
server values and holds back a number computed for other content.

* ``DefinitionVersionContentTests`` — which edits move the version and which
  do not (the label, position and share-link switch do not).
* ``DefinitionVersionApiTests`` — the results read, the definition read, the
  write response and the ``computed_value.updated`` event all agree, and the
  version changes when the definition does.
"""

import copy

from boards.models import ComputedValueDefinition, Label
from boards.services.computed_values import VERSION_LENGTH, definition_version
from boards.tests.test_computed_values_1851 import A, S, ComputedValueTestBase


class DefinitionVersionContentTests(ComputedValueTestBase):
    def setUp(self):
        super().setUp()
        self.definition = self.define(aggregate=A.SUM, label="Seats")
        self.base_version = definition_version(self.definition)

    def edited(self, **changes):
        clone = copy.copy(self.definition)
        for name, value in changes.items():
            setattr(clone, name, value)
        return definition_version(clone)

    def test_version_is_a_fixed_length_hex_string(self):
        self.assertEqual(len(self.base_version), VERSION_LENGTH)
        int(self.base_version, 16)  # raises if not hex

    def test_version_is_stable_across_reloads(self):
        reloaded = ComputedValueDefinition.objects.get(pk=self.definition.pk)
        self.assertEqual(definition_version(reloaded), self.base_version)

    def test_every_input_of_the_number_moves_the_version(self):
        label = Label.objects.create(board=self.board, name="Urgent", color="#ff0000")
        edits = {
            "aggregate": {"aggregate": A.MAX},
            "field": {"field_id": self.notes.id},
            "card_scope": {"card_scope": S.OPEN},
            "scope_label": {"card_scope": S.LABEL, "scope_label_id": label.id},
            "scope_columns": {"card_scope": S.COLUMNS, "scope_column_ids": [self.todo.id]},
            "filter_mode": {"filter_mode": ComputedValueDefinition.FilterMode.WHOLE_LANE},
            "group_by": {"group_by": ComputedValueDefinition.GroupBy.COLUMN},
            "group_field": {
                "group_by": ComputedValueDefinition.GroupBy.FIELD, "group_field_id": self.notes.id,
            },
        }
        seen = {self.base_version}
        for name, changes in edits.items():
            with self.subTest(name):
                version = self.edited(**changes)
                self.assertNotEqual(version, self.base_version)
                seen.add(version)
        # Each edit is its own content, not one shared "changed" marker.
        self.assertEqual(len(seen), len(edits) + 1)

    def test_scope_columns_differ_by_set_not_order(self):
        both = self.edited(card_scope=S.COLUMNS, scope_column_ids=[self.todo.id, self.done.id])
        reversed_ = self.edited(card_scope=S.COLUMNS, scope_column_ids=[self.done.id, self.todo.id])
        one = self.edited(card_scope=S.COLUMNS, scope_column_ids=[self.todo.id])
        self.assertEqual(both, reversed_)
        self.assertNotEqual(both, one)

    def test_label_position_and_share_switch_keep_the_version(self):
        # A rename keeps the number on screen; blanking it would be a regression.
        self.assertEqual(self.edited(label="Renamed"), self.base_version)
        self.assertEqual(self.edited(position=7), self.base_version)
        self.assertEqual(self.edited(show_on_share_link=True), self.base_version)


class DefinitionVersionApiTests(ComputedValueTestBase):
    def setUp(self):
        super().setUp()
        self.card(self.north, seats=3)
        self.card(self.north, seats=4)
        self.definition = self.define(aggregate=A.SUM, label="Seats")

    def result_for(self, response):
        return next(r for r in response.data if r["id"] == self.definition.id)

    def listed_version(self, user=None):
        if user is not None:
            self.client.force_authenticate(user)
        response = self.client.get(self.base)
        self.assertEqual(response.status_code, 200)
        return next(d for d in response.data if d["id"] == self.definition.id)["version"]

    def test_results_carry_the_version_of_the_definition_read(self):
        response = self.results()
        self.assertEqual(response.status_code, 200)
        result = self.result_for(response)
        self.assertEqual(result["version"], definition_version(self.definition))
        self.assertEqual(result["version"], self.listed_version())

    def test_viewer_reads_get_the_same_version(self):
        version = self.result_for(self.results(user=self.viewer))["version"]
        self.assertEqual(version, self.listed_version(user=self.viewer))

    def test_version_changes_when_the_definition_changes(self):
        before = self.result_for(self.results())
        response = self.client.patch(
            f"{self.base}{self.definition.id}/", {"aggregate": "max"}, format="json",
        )
        self.assertEqual(response.status_code, 200, response.data)
        after = self.result_for(self.results())
        self.assertNotEqual(after["version"], before["version"])
        self.assertEqual(after["version"], response.data["version"])
        self.assertEqual(after["version"], self.listed_version())
        self.assertEqual(self.lane(self.results(), self.definition, self.north)["value"], 4)

    def test_rename_keeps_the_version(self):
        before = self.result_for(self.results())["version"]
        response = self.client.patch(
            f"{self.base}{self.definition.id}/", {"label": "Renamed"}, format="json",
        )
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["version"], before)
        self.assertEqual(self.result_for(self.results())["version"], before)

    def test_version_is_read_only(self):
        response = self.client.patch(
            f"{self.base}{self.definition.id}/", {"version": "f" * VERSION_LENGTH}, format="json",
        )
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["version"], definition_version(self.definition))

    def test_updated_event_carries_the_new_version(self):
        self.broadcast.reset_mock()
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.patch(
                f"{self.base}{self.definition.id}/", {"filter_mode": "whole_lane"}, format="json",
            )
        self.assertEqual(response.status_code, 200, response.data)
        payloads = [
            call.args[2] for call in self.broadcast.call_args_list
            if call.args[1] == "computed_value.updated"
        ]
        self.assertEqual(len(payloads), 1)
        self.assertEqual(payloads[0]["version"], response.data["version"])
        self.assertEqual(payloads[0]["version"], self.result_for(self.results())["version"])
