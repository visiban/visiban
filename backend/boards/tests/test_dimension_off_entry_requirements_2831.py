"""Turning Dimension off is refused while an entry requirement needs it done (#2831).

A ``satisfied`` condition can only be met on a dimension, so once the field
stops being one no card meets the requirement, and under Block or Hard no card
can enter the column. The API refuses the change (keyed ``is_dimension``, the
shape of the stage-track lock) and names the stages, rather than rewriting or
removing the admin's requirement.
"""

from unittest.mock import patch

from django.test import TestCase
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import (
    Card, CardDimensionPlan, Column, ColumnEntryRequirement, CustomFieldDefinition, Swimlane,
)
from boards.tests.conftest import _make_board


class DimensionOffEntryRequirementTests(TestCase):
    def setUp(self):
        patcher = patch("boards.broadcast.broadcast_board_event")
        patcher.start()
        self.addCleanup(patcher.stop)
        self.client = APIClient()
        self.user = User.objects.create_user(username="admin2831", password="pass")
        self.client.force_authenticate(self.user)
        self.board = _make_board(self.user)
        self.backlog = Column.objects.create(board=self.board, name="Backlog", position=0)
        self.build = Column.objects.create(board=self.board, name="Build", position=1)
        self.release = Column.objects.create(board=self.board, name="Release", position=2)
        self.lane = Swimlane.objects.create(board=self.board, name="Lane", position=0)
        self.card = Card.objects.create(
            board=self.board, column=self.backlog, swimlane=self.lane, title="C",
            created_by=self.user, position=0,
        )
        self.field = CustomFieldDefinition.objects.create(
            board=self.board, name="Security", field_type="dropdown", choices_json=["Pending", "Approved"],
            is_dimension=True, choice_resolutions={"Approved": "satisfied"},
        )

    def url(self, field=None):
        return f"/api/v1/boards/{self.board.pk}/custom-fields/{(field or self.field).pk}/"

    def require(self, column, operator="satisfied", field=None):
        return ColumnEntryRequirement.objects.create(
            column=column, field_definition=field or self.field, operator=operator,
        )

    def test_refused_naming_every_stage_in_column_order(self):
        self.require(self.release)
        self.require(self.build)
        # A second condition on the same column names it once.
        self.require(self.release, operator="filled")
        CardDimensionPlan.objects.create(card=self.card, field_definition=self.field, next_action="Review")
        resp = self.client.patch(self.url(), {"is_dimension": False}, format="json")
        self.assertEqual(resp.status_code, 400, resp.data)
        self.assertEqual(resp.data["is_dimension"], [
            "Entry requirements on Build, Release need this dimension to be done. "
            "Change them in Rules & limits first, then turn off dimension."
        ])
        self.field.refresh_from_db()
        self.assertTrue(self.field.is_dimension)
        self.assertEqual(self.field.choice_resolutions, {"Approved": "satisfied"})
        # Nothing is rewritten or deleted: the requirements and the plan stay.
        self.assertEqual(ColumnEntryRequirement.objects.filter(operator="satisfied").count(), 2)
        self.assertTrue(CardDimensionPlan.objects.filter(field_definition=self.field).exists())

    def test_put_is_refused_the_same_way(self):
        self.require(self.release)
        resp = self.client.put(self.url(), {"name": "Security", "is_dimension": False}, format="json")
        self.assertEqual(resp.status_code, 400, resp.data)
        self.assertIn("Release", resp.data["is_dimension"][0])

    def test_a_filled_requirement_does_not_hold_the_switch(self):
        # "is filled" is valid on a plain dropdown too, so it stays meetable.
        self.require(self.release, operator="filled")
        resp = self.client.patch(self.url(), {"is_dimension": False}, format="json")
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertFalse(resp.data["is_dimension"])
        self.assertTrue(ColumnEntryRequirement.objects.filter(field_definition=self.field).exists())

    def test_another_fields_requirement_does_not_hold_the_switch(self):
        other = CustomFieldDefinition.objects.create(
            board=self.board, name="Legal", field_type="dropdown", choices_json=["Signed"], is_dimension=True,
            position=1,
        )
        self.require(self.release, field=other)
        resp = self.client.patch(self.url(), {"is_dimension": False}, format="json")
        self.assertEqual(resp.status_code, 200, resp.data)

    def test_allowed_once_the_requirement_is_changed(self):
        requirement = self.require(self.release)
        self.assertEqual(self.client.patch(self.url(), {"is_dimension": False}, format="json").status_code, 400)
        requirement.delete()
        resp = self.client.patch(self.url(), {"is_dimension": False}, format="json")
        self.assertEqual(resp.status_code, 200, resp.data)
        self.field.refresh_from_db()
        self.assertFalse(self.field.is_dimension)

    def test_other_edits_of_a_required_dimension_are_unaffected(self):
        self.require(self.release)
        resp = self.client.patch(self.url(), {"name": "Security review", "is_dimension": True}, format="json")
        self.assertEqual(resp.status_code, 200, resp.data)
        resp = self.client.patch(self.url(), {"help_text": "Ask the security team"}, format="json")
        self.assertEqual(resp.status_code, 200, resp.data)

    def test_turning_dimension_on_is_unaffected(self):
        plain = CustomFieldDefinition.objects.create(
            board=self.board, name="Docs", field_type="dropdown", choices_json=["Done"], position=1,
        )
        self.require(self.release, operator="filled", field=plain)
        resp = self.client.patch(self.url(plain), {"is_dimension": True}, format="json")
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertTrue(resp.data["is_dimension"])

    def test_rechecked_under_the_board_lock(self):
        # A requirement saved between validation and the write: validation's
        # own check is bypassed, the view's re-check under the lock refuses.
        self.require(self.release)
        with patch("boards.serializers.assert_dimension_can_turn_off"):
            resp = self.client.patch(self.url(), {"is_dimension": False}, format="json")
        self.assertEqual(resp.status_code, 400, resp.data)
        # Same body shape as the validation-time refusal.
        self.assertEqual(resp.data["is_dimension"], [
            "Entry requirements on Release need this dimension to be done. "
            "Change them in Rules & limits first, then turn off dimension."
        ])
        self.field.refresh_from_db()
        self.assertTrue(self.field.is_dimension)
