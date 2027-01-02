"""Per-board typed custom fields — schema CRUD, values, RBAC, export (#371).

Phase 1 (backend) of #371. The tests are grouped by the thing that can break:

* ``CustomFieldDefinitionCrudTests`` — the schema endpoint's happy paths.
* ``CustomFieldDefinitionRbacTests`` — who may read vs. write the schema, and
  the cross-board isolation that keeps a board admin out of another board's
  fields.
* ``CustomFieldValueWriteTests`` — per-type validation and the value write path
  through ``boards.services.cards.update_card``.
* ``CustomFieldCapTests`` — the two per-board caps.
* ``CustomFieldExposureTests`` — what each serializer does and does **not**
  emit. ``PublicCardSerializer`` excluding values is a security requirement,
  not a preference, and has its own test at both the serializer and the
  endpoint level.
* ``CustomFieldExportTests``, ``CustomFieldBroadcastTests``,
  ``CustomFieldExtensionPointTests``, ``CustomFieldQueryCountTests``.
"""

import csv
import io
import json
from unittest.mock import patch

import pytest
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from boards.tests.query_budget import warm_maintenance_state
from boards import hooks
from boards.models import (
    BoardMembership, Card, CustomFieldDefinition, CustomFieldValue,
)
from boards.serializers import CardSerializer, PublicCardSerializer
from boards.signals import custom_field_value_changed
from boards.tests.conftest import (
    _make_board, _make_card, _make_column, _make_membership, _make_swimlane,
    _make_user,
)
from boards.tests.session_client import session_client

T = CustomFieldDefinition.FieldType


def _definition(board, name="Array Type", field_type=T.TEXT, position=0, **kwargs):
    return CustomFieldDefinition.objects.create(
        board=board, name=name, field_type=field_type, position=position, **kwargs
    )


class CustomFieldTestBase(TestCase):
    """A board with an admin, a member and a viewer, plus one card."""

    def setUp(self):
        self._broadcast_patcher = patch("boards.broadcast.broadcast_board_event")
        self.broadcast = self._broadcast_patcher.start()

        self.admin = _make_user("cf_admin")
        self.board = _make_board(self.admin, name="CF Board")
        self.column = _make_column(self.board, "Todo", 0, allow_card_creation=True)
        self.lane = _make_swimlane(self.board, "General", 0)
        self.card = _make_card(self.column, self.lane, title="Rack the hypervisors")

        self.member = _make_user("cf_member")
        _make_membership(self.board, self.member, BoardMembership.Role.MEMBER)
        self.viewer = _make_user("cf_viewer")
        _make_membership(self.board, self.viewer, BoardMembership.Role.VIEWER)

        self.client = APIClient()
        self.client.force_authenticate(self.admin)

    def tearDown(self):
        self._broadcast_patcher.stop()

    # -- helpers ------------------------------------------------------------

    def _fields_url(self, board=None):
        return f"/api/v1/boards/{(board or self.board).id}/custom-fields/"

    def _field_url(self, definition):
        return f"{self._fields_url(definition.board)}{definition.id}/"

    def _card_url(self, card=None):
        card = card or self.card
        return f"/api/v1/boards/{card.board_id}/cards/{card.id}/"

    def _as(self, user):
        client = APIClient()
        client.force_authenticate(user)
        return client

    def _set_values(self, values, *, user=None, card=None):
        client = self._as(user) if user else self.client
        return client.patch(
            self._card_url(card), {"custom_field_values": values}, format="json"
        )


# ---------------------------------------------------------------------------
# Definition CRUD
# ---------------------------------------------------------------------------

class CustomFieldDefinitionCrudTests(CustomFieldTestBase):
    def test_create_appends_at_the_end_and_returns_the_definition(self):
        _definition(self.board, name="First", position=0)
        r = self.client.post(
            self._fields_url(),
            {"name": "Hypervisors", "field_type": "number", "help_text": "How many?"},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data["name"], "Hypervisors")
        self.assertEqual(r.data["field_type"], "number")
        # Position is server-assigned, never client-supplied.
        self.assertEqual(r.data["position"], 1)
        self.assertEqual(r.data["choices"], [])
        self.assertFalse(r.data["show_on_card"])

    def test_position_is_read_only_on_create(self):
        r = self.client.post(
            self._fields_url(),
            {"name": "Ignored position", "field_type": "text", "position": 99},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data["position"], 0)

    def test_dropdown_requires_choices(self):
        r = self.client.post(
            self._fields_url(),
            {"name": "Array Type", "field_type": "dropdown"},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("choices", r.data)

    def test_dropdown_choices_must_be_unique_non_empty_strings(self):
        for choices in ([" ", "raid"], ["raid", "raid"], [1, 2]):
            with self.subTest(choices=choices):
                r = self.client.post(
                    self._fields_url(),
                    {"name": f"D{choices}", "field_type": "dropdown", "choices": choices},
                    format="json",
                )
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_non_dropdown_rejects_choices(self):
        r = self.client.post(
            self._fields_url(),
            {"name": "Nope", "field_type": "checkbox", "choices": ["a"]},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("choices", r.data)

    def test_blank_name_is_rejected(self):
        r = self.client.post(
            self._fields_url(), {"name": "   ", "field_type": "text"}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_duplicate_name_on_the_same_board_is_rejected(self):
        _definition(self.board, name="Array Type")
        r = self.client.post(
            self._fields_url(), {"name": "Array Type", "field_type": "text"},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_nul_byte_in_name_is_a_400_not_a_500(self):
        """Postgres refuses NUL in text/JSON columns (#1184: backend-schema-fuzz

        found this on the swimlane twin of this serializer as an embedded NUL
        in a dropdown choice surfacing as an unhandled 500 DataError; the two
        serializers share the same validation gap).
        """
        r = self.client.post(
            self._fields_url(), {"name": "Arr\x00ay"}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("name", r.data)

    def test_nul_byte_in_help_text_is_a_400_not_a_500(self):
        r = self.client.post(
            self._fields_url(),
            {"name": "Array Type", "help_text": "us\x00e it"},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("help_text", r.data)

    def test_nul_byte_in_a_dropdown_choice_is_a_400_not_a_500(self):
        r = self.client.post(
            self._fields_url(),
            {
                "name": "Array Type",
                "field_type": "dropdown",
                "choices": ["raid", "ra\x00id10"],
            },
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("choices", r.data)

    def test_update_changes_name_and_help_text(self):
        definition = _definition(self.board, name="Old")
        r = self.client.patch(
            self._field_url(definition), {"name": "New", "help_text": "hi"},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        definition.refresh_from_db()
        self.assertEqual(definition.name, "New")
        self.assertEqual(definition.help_text, "hi")

    def test_field_type_change_is_rejected_once_a_value_exists(self):
        """#1121: a stale CustomFieldValue must not survive a type change.

        Nothing revalidates or migrates a value against its definition's new
        type, so once a card holds one, the type is frozen — a PATCH that
        would have silently succeeded (and left the value type-mismatched)
        must 400 instead.
        """
        definition = _definition(self.board, name="Notes", field_type=T.TEXT)
        CustomFieldValue.objects.create(
            card=self.card, field_definition=definition,
            value="waiting on legal, see thread",
        )
        r = self.client.patch(
            self._field_url(definition), {"field_type": "number"}, format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
        self.assertIn("field_type", r.data)
        definition.refresh_from_db()
        self.assertEqual(definition.field_type, T.TEXT)

    def test_field_type_change_succeeds_with_zero_values(self):
        definition = _definition(self.board, name="Notes", field_type=T.TEXT)
        r = self.client.patch(
            self._field_url(definition), {"field_type": "number"}, format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        definition.refresh_from_db()
        self.assertEqual(definition.field_type, T.NUMBER)

    def test_field_type_resubmitted_unchanged_is_not_blocked_by_existing_values(self):
        """A PATCH that happens to echo the current field_type (e.g. a form
        that always sends the full object) is not a type change and must not
        be rejected just because values already exist.
        """
        definition = _definition(self.board, name="Notes", field_type=T.TEXT)
        CustomFieldValue.objects.create(
            card=self.card, field_definition=definition, value="hello",
        )
        r = self.client.patch(
            self._field_url(definition),
            {"field_type": "text", "help_text": "unchanged type"},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)

    def test_list_returns_definitions_in_position_order(self):
        _definition(self.board, name="B", position=1)
        _definition(self.board, name="A", position=0)
        r = self.client.get(self._fields_url())
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        # The list endpoint uses the project-wide offset pagination, same as
        # every other ModelViewSet here.
        self.assertEqual([d["name"] for d in r.data["results"]], ["A", "B"])

    def test_reorder_rewrites_positions_without_colliding(self):
        a = _definition(self.board, name="A", position=0)
        b = _definition(self.board, name="B", position=1)
        c = _definition(self.board, name="C", position=2)
        r = self.client.post(
            f"{self._fields_url()}reorder/", {"order": [c.id, a.id, b.id]},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual([d["name"] for d in r.data], ["C", "A", "B"])
        for row in (a, b, c):
            row.refresh_from_db()
        self.assertEqual((c.position, a.position, b.position), (0, 1, 2))

    def test_reorder_put_is_not_allowed(self):
        """#1868: reorder is POST-only, like column/swimlane/checklist reorder."""
        r = self.client.put(
            f"{self._fields_url()}reorder/", {"order": []}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_405_METHOD_NOT_ALLOWED)

    def test_reorder_accepts_post(self):
        a = _definition(self.board, name="A", position=0)
        b = _definition(self.board, name="B", position=1)
        r = self.client.post(
            f"{self._fields_url()}reorder/", {"order": [b.id, a.id]}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)

    def test_reorder_rejects_a_non_list_order(self):
        r = self.client.post(
            f"{self._fields_url()}reorder/", {"order": "nope"}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_delete_definition_cascades_its_values(self):
        definition = _definition(self.board, name="Array Type")
        CustomFieldValue.objects.create(
            card=self.card, field_definition=definition, value="raid10"
        )
        r = self.client.delete(self._field_url(definition))
        self.assertEqual(r.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(CustomFieldValue.objects.filter(card=self.card).exists())


# ---------------------------------------------------------------------------
# RBAC and cross-board isolation
# ---------------------------------------------------------------------------

class CustomFieldDefinitionRbacTests(CustomFieldTestBase):
    def test_member_and_viewer_may_read_the_schema(self):
        _definition(self.board, name="Array Type")
        for user in (self.member, self.viewer):
            with self.subTest(user=user.username):
                r = self._as(user).get(self._fields_url())
                self.assertEqual(r.status_code, status.HTTP_200_OK)
                self.assertEqual(len(r.data["results"]), 1)

    def test_non_admin_roles_cannot_create_update_delete_or_reorder(self):
        definition = _definition(self.board, name="Array Type")
        for user in (self.member, self.viewer):
            with self.subTest(user=user.username):
                client = self._as(user)
                self.assertEqual(
                    client.post(
                        self._fields_url(), {"name": "X", "field_type": "text"},
                        format="json",
                    ).status_code,
                    status.HTTP_403_FORBIDDEN,
                )
                self.assertEqual(
                    client.patch(
                        self._field_url(definition), {"name": "Y"}, format="json"
                    ).status_code,
                    status.HTTP_403_FORBIDDEN,
                )
                self.assertEqual(
                    client.post(
                        f"{self._fields_url()}reorder/", {"order": [definition.id]},
                        format="json",
                    ).status_code,
                    status.HTTP_403_FORBIDDEN,
                )
                self.assertEqual(
                    client.delete(self._field_url(definition)).status_code,
                    status.HTTP_403_FORBIDDEN,
                )
        self.assertTrue(
            CustomFieldDefinition.objects.filter(pk=definition.pk).exists()
        )

    def test_a_non_member_cannot_see_the_schema_at_all(self):
        _definition(self.board, name="Array Type")
        outsider = _make_user("cf_outsider")
        r = self._as(outsider).get(self._fields_url())
        self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)

    def test_admin_of_another_board_cannot_reach_this_boards_definition(self):
        """IDOR: the definition id is real, the URL's board is not theirs."""
        other_owner = _make_user("cf_other_owner")
        other_board = _make_board(other_owner, name="Other")
        mine = _definition(self.board, name="Array Type")

        client = self._as(other_owner)
        # Addressed through their own board: board-scoped queryset -> 404.
        url = f"/api/v1/boards/{other_board.id}/custom-fields/{mine.id}/"
        self.assertEqual(
            client.patch(url, {"name": "Hijacked"}, format="json").status_code,
            status.HTTP_404_NOT_FOUND,
        )
        self.assertEqual(client.delete(url).status_code, status.HTTP_404_NOT_FOUND)
        # Addressed through the owning board: no access to that board -> 404.
        self.assertEqual(
            client.patch(
                self._field_url(mine), {"name": "Hijacked"}, format="json"
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )
        mine.refresh_from_db()
        self.assertEqual(mine.name, "Array Type")

    def test_reorder_ignores_ids_from_another_board(self):
        other_owner = _make_user("cf_reorder_other")
        other_board = _make_board(other_owner, name="Other")
        theirs = _definition(other_board, name="Theirs", position=0)
        mine = _definition(self.board, name="Mine", position=0)

        r = self.client.post(
            f"{self._fields_url()}reorder/", {"order": [theirs.id, mine.id]},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        theirs.refresh_from_db()
        self.assertEqual(theirs.position, 0)
        self.assertEqual([d["name"] for d in r.data], ["Mine"])

    def test_member_may_set_values_but_a_viewer_may_not(self):
        definition = _definition(self.board, name="Array Type")
        # The card is created by the member: setting a value is a card edit, so
        # it goes through update_card's ownership gate like any other field.
        # What is being pinned here is the role boundary, not the gate.
        own_card = _make_card(
            self.column, self.lane, title="Member's card",
            created_by=self.member, position=1,
        )
        r = self._set_values(
            [{"field_definition": definition.id, "value": "raid10"}],
            user=self.member, card=own_card,
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)

        r = self._set_values(
            [{"field_definition": definition.id, "value": "raid6"}],
            user=self.viewer, card=own_card,
        )
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(
            CustomFieldValue.objects.get(card=own_card).value, "raid10"
        )

    def test_a_value_cannot_reference_another_boards_definition(self):
        other_owner = _make_user("cf_value_other")
        other_board = _make_board(other_owner, name="Other")
        theirs = _definition(other_board, name="Theirs")

        r = self._set_values([{"field_definition": theirs.id, "value": "x"}])
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertFalse(CustomFieldValue.objects.exists())


# ---------------------------------------------------------------------------
# Value writes and per-type validation
# ---------------------------------------------------------------------------

class CustomFieldValueWriteTests(CustomFieldTestBase):
    def setUp(self):
        super().setUp()
        self.text = _definition(self.board, name="Notes", field_type=T.TEXT, position=0)
        self.number = _definition(
            self.board, name="Hypervisors", field_type=T.NUMBER, position=1
        )
        self.date = _definition(
            self.board, name="Installed", field_type=T.DATE, position=2
        )
        self.dropdown = _definition(
            self.board, name="Array Type", field_type=T.DROPDOWN, position=3,
            choices_json=["raid6", "raid10"],
        )
        self.checkbox = _definition(
            self.board, name="Racked", field_type=T.CHECKBOX, position=4
        )

    def test_values_round_trip_on_the_card_body(self):
        r = self._set_values([
            {"field_definition": self.text.id, "value": "two shelves"},
            {"field_definition": self.number.id, "value": "4"},
            {"field_definition": self.date.id, "value": "2026-09-01"},
            {"field_definition": self.dropdown.id, "value": "raid10"},
            {"field_definition": self.checkbox.id, "value": True},
        ])
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        returned = {
            entry["field_definition"]: entry["value"]
            for entry in r.data["custom_field_values"]
        }
        self.assertEqual(returned, {
            self.text.id: "two shelves",
            self.number.id: "4",
            self.date.id: "2026-09-01",
            self.dropdown.id: "raid10",
            self.checkbox.id: "true",
        })

    def test_values_are_ordered_by_definition_position(self):
        self._set_values([
            {"field_definition": self.checkbox.id, "value": "false"},
            {"field_definition": self.text.id, "value": "a"},
        ])
        r = self.client.get(self._card_url())
        self.assertEqual(
            [e["field_definition"] for e in r.data["custom_field_values"]],
            [self.text.id, self.checkbox.id],
        )

    def test_a_partial_write_leaves_the_other_fields_alone(self):
        self._set_values([
            {"field_definition": self.text.id, "value": "keep me"},
            {"field_definition": self.number.id, "value": "4"},
        ])
        self._set_values([{"field_definition": self.number.id, "value": "8"}])
        stored = {
            v.field_definition_id: v.value
            for v in CustomFieldValue.objects.filter(card=self.card)
        }
        self.assertEqual(stored, {self.text.id: "keep me", self.number.id: "8"})

    def test_clearing_a_value_deletes_the_row_rather_than_storing_blank(self):
        self._set_values([{"field_definition": self.text.id, "value": "gone soon"}])
        for blank in ("", None):
            with self.subTest(blank=blank):
                self._set_values(
                    [{"field_definition": self.text.id, "value": "here"}]
                )
                r = self._set_values(
                    [{"field_definition": self.text.id, "value": blank}]
                )
                self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
                self.assertFalse(
                    CustomFieldValue.objects.filter(
                        card=self.card, field_definition=self.text
                    ).exists()
                )
                self.assertEqual(r.data["custom_field_values"], [])

    def test_a_card_with_no_values_reports_an_empty_list(self):
        r = self.client.get(self._card_url())
        self.assertEqual(r.data["custom_field_values"], [])

    def test_values_can_be_set_when_the_card_is_created(self):
        r = self.client.post(
            f"/api/v1/boards/{self.board.id}/cards/",
            {
                "title": "New card",
                "column": self.column.id,
                "swimlane": self.lane.id,
                "custom_field_values": [
                    {"field_definition": self.number.id, "value": "16"}
                ],
            },
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        card = Card.objects.get(title="New card")
        self.assertEqual(
            CustomFieldValue.objects.get(card=card).value, "16"
        )

    def test_number_rejects_non_numeric_and_non_finite_input(self):
        for bad in ("four", "NaN", "Infinity", "1,5"):
            with self.subTest(bad=bad):
                r = self._set_values(
                    [{"field_definition": self.number.id, "value": bad}]
                )
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, bad)
        self.assertFalse(CustomFieldValue.objects.exists())

    def test_number_accepts_negatives_and_decimals(self):
        for good in ("-2", "3.5", "0"):
            with self.subTest(good=good):
                r = self._set_values(
                    [{"field_definition": self.number.id, "value": good}]
                )
                self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
                self.assertEqual(
                    CustomFieldValue.objects.get(field_definition=self.number).value,
                    good,
                )

    def test_date_requires_iso_format(self):
        r = self._set_values([{"field_definition": self.date.id, "value": "01/09/2026"}])
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        r = self._set_values([{"field_definition": self.date.id, "value": "2026-13-01"}])
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_nul_byte_in_a_text_value_is_a_400_not_a_500(self):
        """The value-write twin of #1184's definition-side fix.

        `_normalize_custom_field_value`'s TEXT branch (the bare `return text`
        fallback) had no NUL guard, so a NUL byte submitted through
        `CardSerializer`'s writable `custom_field_values` reached Postgres as
        an unhandled `DataError` 500 instead of the 400 every other invalid
        value on this field returns (#1188).
        """
        r = self._set_values(
            [{"field_definition": self.text.id, "value": "two\x00shelves"}]
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
        self.assertIn("custom_field_values", r.data)
        self.assertFalse(CustomFieldValue.objects.exists())

    def test_dropdown_rejects_a_value_outside_its_choices(self):
        r = self._set_values(
            [{"field_definition": self.dropdown.id, "value": "raid0"}]
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_a_value_referencing_a_removed_choice_still_reads_but_cannot_be_rewritten(self):
        """Removing a choice does not rewrite history, but does close the door."""
        self._set_values([{"field_definition": self.dropdown.id, "value": "raid6"}])
        self.client.patch(
            self._field_url(self.dropdown), {"choices": ["raid10"]}, format="json"
        )
        r = self.client.get(self._card_url())
        self.assertEqual(
            r.data["custom_field_values"],
            [{"field_definition": self.dropdown.id, "value": "raid6"}],
        )
        # Re-submitting the now-invalid value is refused.
        r = self._set_values(
            [{"field_definition": self.dropdown.id, "value": "raid6"}]
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_checkbox_normalizes_truthy_and_falsy_forms(self):
        for raw, expected in (
            (True, "true"), (False, "false"), ("true", "true"),
            ("False", "false"), ("1", "true"), ("no", "false"),
        ):
            with self.subTest(raw=raw):
                r = self._set_values(
                    [{"field_definition": self.checkbox.id, "value": raw}]
                )
                self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
                self.assertEqual(
                    CustomFieldValue.objects.get(field_definition=self.checkbox).value,
                    expected,
                )

    def test_checkbox_rejects_anything_else(self):
        r = self._set_values([{"field_definition": self.checkbox.id, "value": "maybe"}])
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_a_boolean_is_refused_for_a_non_checkbox_field(self):
        r = self._set_values([{"field_definition": self.text.id, "value": True}])
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_a_value_longer_than_the_cap_is_refused(self):
        too_long = "x" * (CustomFieldDefinition.MAX_VALUE_LENGTH + 1)
        r = self._set_values([{"field_definition": self.text.id, "value": too_long}])
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_malformed_payloads_are_refused(self):
        for payload in ("nope", [{"value": "x"}], [{"field_definition": "abc"}], {}):
            with self.subTest(payload=payload):
                r = self.client.patch(
                    self._card_url(), {"custom_field_values": payload}, format="json"
                )
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_the_same_field_twice_in_one_payload_is_refused(self):
        r = self._set_values([
            {"field_definition": self.text.id, "value": "a"},
            {"field_definition": self.text.id, "value": "b"},
        ])
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_an_unknown_definition_id_is_refused(self):
        r = self._set_values([{"field_definition": 999999, "value": "x"}])
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_a_rejected_value_rolls_the_whole_card_update_back(self):
        """The write runs inside the card service's transaction."""
        r = self.client.patch(
            self._card_url(),
            {
                "title": "Renamed",
                "custom_field_values": [
                    {"field_definition": self.number.id, "value": "not a number"}
                ],
            },
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.card.refresh_from_db()
        self.assertEqual(self.card.title, "Rack the hypervisors")

    def test_setting_a_value_bumps_the_card_version(self):
        before = self.card.version
        self._set_values([{"field_definition": self.text.id, "value": "v"}])
        self.card.refresh_from_db()
        self.assertEqual(self.card.version, before + 1)


# ---------------------------------------------------------------------------
# Caps
# ---------------------------------------------------------------------------

class CustomFieldCapTests(CustomFieldTestBase):
    def test_a_board_cannot_exceed_the_definition_cap(self):
        for i in range(CustomFieldDefinition.MAX_PER_BOARD):
            _definition(self.board, name=f"F{i}", position=i)
        r = self.client.post(
            self._fields_url(), {"name": "One too many", "field_type": "text"},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(
            CustomFieldDefinition.objects.filter(board=self.board).count(),
            CustomFieldDefinition.MAX_PER_BOARD,
        )

    def test_a_board_cannot_pin_more_than_two_fields_to_the_card_face(self):
        for i in range(CustomFieldDefinition.MAX_PINNED_PER_BOARD):
            _definition(self.board, name=f"P{i}", position=i, show_on_card=True)
        r = self.client.post(
            self._fields_url(),
            {"name": "Third pin", "field_type": "text", "show_on_card": True},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("show_on_card", r.data)

    def test_pinning_via_update_is_capped_too(self):
        for i in range(CustomFieldDefinition.MAX_PINNED_PER_BOARD):
            _definition(self.board, name=f"P{i}", position=i, show_on_card=True)
        unpinned = _definition(self.board, name="Later", position=5)
        r = self.client.patch(
            self._field_url(unpinned), {"show_on_card": True}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_resaving_an_already_pinned_field_does_not_count_itself(self):
        pinned = _definition(self.board, name="P0", position=0, show_on_card=True)
        _definition(self.board, name="P1", position=1, show_on_card=True)
        r = self.client.patch(
            self._field_url(pinned),
            {"show_on_card": True, "help_text": "still pinned"},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)

    def test_the_cap_is_per_board_not_global(self):
        for i in range(CustomFieldDefinition.MAX_PER_BOARD):
            _definition(self.board, name=f"F{i}", position=i)
        other_board = _make_board(self.admin, name="Roomy")
        r = self.client.post(
            self._fields_url(other_board), {"name": "Fine", "field_type": "text"},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)


# ---------------------------------------------------------------------------
# Serializer exposure
# ---------------------------------------------------------------------------

class CustomFieldExposureTests(CustomFieldTestBase):
    def setUp(self):
        super().setUp()
        self.definition = _definition(self.board, name="Array Type")
        CustomFieldValue.objects.create(
            card=self.card, field_definition=self.definition, value="raid10"
        )

    def test_card_serializer_exposes_values(self):
        self.assertIn("custom_field_values", CardSerializer().fields)

    def test_public_card_serializer_does_not_expose_values(self):
        """Security requirement: share links are anonymous.

        A custom field is user-defined free-form metadata — it can hold a
        customer name, an internal ticket reference, a price. None of that may
        reach an unauthenticated share-link visitor, and the kill switch for it
        is that the field is simply not on the public serializer.
        """
        self.assertNotIn("custom_field_values", PublicCardSerializer().fields)

    def test_the_public_share_endpoint_returns_no_custom_field_data(self):
        r = session_client(self.admin).post(f"/api/v1/boards/{self.board.id}/share/")
        token = r.data["share_token"]
        anon = APIClient()
        r = anon.get(f"/api/share/{token}/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        body = str(r.data)
        self.assertNotIn("custom_field", body)
        self.assertNotIn("raid10", body)
        for card in r.data["cards"]:
            self.assertNotIn("custom_field_values", card)

    def test_board_full_carries_the_definition_schema(self):
        r = self.client.get(f"/api/v1/boards/{self.board.id}/full/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(
            [d["name"] for d in r.data["custom_field_definitions"]], ["Array Type"]
        )
        self.assertEqual(
            r.data["cards"][0]["custom_field_values"],
            [{"field_definition": self.definition.id, "value": "raid10"}],
        )

    def test_a_viewer_sees_values_on_the_board(self):
        r = self._as(self.viewer).get(f"/api/v1/boards/{self.board.id}/full/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(
            r.data["cards"][0]["custom_field_values"],
            [{"field_definition": self.definition.id, "value": "raid10"}],
        )

    def test_the_cross_board_card_query_carries_values(self):
        r = self.client.get("/api/v1/cards/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        row = next(c for c in r.data["results"] if c["id"] == self.card.id)
        self.assertEqual(
            row["custom_field_values"],
            [{"field_definition": self.definition.id, "value": "raid10"}],
        )


# ---------------------------------------------------------------------------
# Export
# ---------------------------------------------------------------------------

class CustomFieldExportTests(CustomFieldTestBase):
    def setUp(self):
        super().setUp()
        self.array = _definition(
            self.board, name="Array Type", field_type=T.DROPDOWN, position=0,
            choices_json=["raid6", "raid10"],
        )
        self.count = _definition(
            self.board, name="Hypervisors", field_type=T.NUMBER, position=1
        )
        CustomFieldValue.objects.create(
            card=self.card, field_definition=self.array, value="raid10"
        )

    def test_csv_export_appends_one_column_per_definition(self):
        r = self.client.get(f"/api/v1/boards/{self.board.id}/export/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        lines = r.getvalue().decode().splitlines()
        header = lines[0]
        # Appended after the fixed columns, so existing positions are unchanged.
        self.assertTrue(header.endswith("Custom: Array Type,Custom: Hypervisors,Sub-column,References,Archived"))
        self.assertIn("Movement History", header)
        # The card has a value for one field and none for the other (then an empty
        # Sub-column and an empty References cell, #2897, and Archived, #3670).
        self.assertTrue(lines[1].endswith("raid10,,,,false"))

    def test_csv_export_sanitizes_a_formula_value(self):
        CustomFieldValue.objects.update_or_create(
            card=self.card, field_definition=self.array,
            defaults={"value": "=cmd|'/c calc'!A1"},
        )
        r = self.client.get(f"/api/v1/boards/{self.board.id}/export/")
        rows = list(csv.reader(io.StringIO(r.getvalue().decode())))
        # The value is quoted, so no cell starts with the formula character.
        self.assertIn("'=cmd|'/c calc'!A1", [c for row in rows for c in row])

    def test_json_export_carries_the_schema_and_the_values(self):
        import json

        r = self.client.get(f"/api/v1/boards/{self.board.id}/export/?format=json")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        payload = json.loads(r.content.decode())
        self.assertEqual(
            [f["name"] for f in payload["custom_fields"]],
            ["Array Type", "Hypervisors"],
        )
        self.assertEqual(payload["custom_fields"][0]["choices"], ["raid6", "raid10"])
        self.assertEqual(
            payload["cards"][0]["custom_field_values"], {"Array Type": "raid10"}
        )
        # Additive: the schema version is unchanged, so an existing importer
        # keeps working.
        self.assertEqual(payload["schema_version"], 2)


# ---------------------------------------------------------------------------
# Broadcast
# ---------------------------------------------------------------------------

class CustomFieldBroadcastTests(CustomFieldTestBase):
    def _events(self):
        return [call.args[1] for call in self.broadcast.call_args_list]

    def _payload_for(self, event):
        for call in self.broadcast.call_args_list:
            if call.args[1] == event:
                return call.args[2]
        self.fail(f"no {event} broadcast; saw {self._events()}")

    def test_definition_crud_broadcasts_board_events(self):
        with self.captureOnCommitCallbacks(execute=True):
            r = self.client.post(
                self._fields_url(), {"name": "Array Type", "field_type": "text"},
                format="json",
            )
        definition_id = r.data["id"]
        self.assertIn("custom_field.created", self._events())

        with self.captureOnCommitCallbacks(execute=True):
            resp = self.client.patch(
                f"{self._fields_url()}{definition_id}/", {"name": "Renamed"},
                format="json",
            )
            self.assertEqual(resp.status_code, 200)
        self.assertIn("custom_field.updated", self._events())

        with self.captureOnCommitCallbacks(execute=True):
            resp = self.client.post(
                f"{self._fields_url()}reorder/", {"order": [definition_id]},
                format="json",
            )
            self.assertEqual(resp.status_code, 200)
        self.assertIn("custom_field.reordered", self._events())

        with self.captureOnCommitCallbacks(execute=True):
            resp = self.client.delete(f"{self._fields_url()}{definition_id}/")
            self.assertEqual(resp.status_code, 204)
        self.assertEqual(
            set(self._payload_for("custom_field.deleted")), {"custom_field_uid"}
        )

    def test_the_card_updated_broadcast_carries_the_new_values(self):
        definition = _definition(self.board, name="Array Type")
        self.broadcast.reset_mock()
        with self.captureOnCommitCallbacks(execute=True):
            self._set_values([{"field_definition": definition.id, "value": "raid10"}])
        payload = self._payload_for("card.updated")
        self.assertEqual(
            payload["custom_field_values"],
            [{"field_definition": definition.id, "value": "raid10"}],
        )

    def test_broadcasts_are_deferred_until_the_transaction_commits(self):
        """Nothing is broadcast before the transaction commits.

        ``captureOnCommitCallbacks`` collects only callbacks registered with
        ``transaction.on_commit``; a broadcast issued inline would already have
        reached the mock before the block exits. Asserting on the mock both
        before and after the callbacks run is what distinguishes the two.
        """
        definition = _definition(self.board, name="Array Type")
        self.broadcast.reset_mock()
        with self.captureOnCommitCallbacks(execute=True) as callbacks:
            resp = self._set_values([{"field_definition": definition.id, "value": "raid6"}])
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(self.broadcast.call_count, 0)
        self.assertTrue(callbacks)
        self.assertIn("card.updated", self._events())


# ---------------------------------------------------------------------------
# Extension points
# ---------------------------------------------------------------------------

class CustomFieldExtensionPointTests(CustomFieldTestBase):
    def setUp(self):
        super().setUp()
        self.definition = _definition(self.board, name="Array Type")

    def test_the_change_signal_reports_the_old_and_new_value(self):
        received = []

        def handler(sender, **kwargs):
            received.append(
                (kwargs["field_definition"].pk, kwargs["old_value"],
                 kwargs["new_value"], kwargs["actor"], kwargs["card"].pk)
            )

        custom_field_value_changed.connect(handler)
        try:
            self._set_values(
                [{"field_definition": self.definition.id, "value": "raid6"}]
            )
            self._set_values(
                [{"field_definition": self.definition.id, "value": "raid10"}]
            )
            # An echo of the current value changes nothing and sends nothing.
            self._set_values(
                [{"field_definition": self.definition.id, "value": "raid10"}]
            )
        finally:
            custom_field_value_changed.disconnect(handler)

        self.assertEqual(received, [
            (self.definition.pk, "", "raid6", self.admin, self.card.pk),
            (self.definition.pk, "raid6", "raid10", self.admin, self.card.pk),
        ])

    def test_clearing_a_value_sends_the_change_signal(self):
        received = []
        CustomFieldValue.objects.create(
            card=self.card, field_definition=self.definition, value="raid6"
        )

        def handler(sender, **kwargs):
            received.append((kwargs["old_value"], kwargs["new_value"]))

        custom_field_value_changed.connect(handler)
        try:
            self._set_values([{"field_definition": self.definition.id, "value": ""}])
        finally:
            custom_field_value_changed.disconnect(handler)
        self.assertEqual(received, [("raid6", "")])

    def test_a_registered_validator_can_reject_a_value(self):
        def no_shouting(definition, value):
            if value.isupper():
                raise DjangoValidationError("No shouting.")
            return None

        hooks.CUSTOM_FIELD_VALIDATORS.append(no_shouting)
        try:
            r = self._set_values(
                [{"field_definition": self.definition.id, "value": "RAID10"}]
            )
            self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
            r = self._set_values(
                [{"field_definition": self.definition.id, "value": "raid10"}]
            )
            self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        finally:
            hooks.CUSTOM_FIELD_VALIDATORS.remove(no_shouting)

    def test_a_registered_validator_can_normalize_a_value(self):
        def lowercase(definition, value):
            return value.lower()

        hooks.CUSTOM_FIELD_VALIDATORS.append(lowercase)
        try:
            self._set_values(
                [{"field_definition": self.definition.id, "value": "RAID10"}]
            )
        finally:
            hooks.CUSTOM_FIELD_VALIDATORS.remove(lowercase)
        self.assertEqual(CustomFieldValue.objects.get(card=self.card).value, "raid10")

    def test_oss_behavior_is_unchanged_with_no_validators_registered(self):
        self.assertEqual(hooks.CUSTOM_FIELD_VALIDATORS, [])


# ---------------------------------------------------------------------------
# Query counts
# ---------------------------------------------------------------------------

class CustomFieldQueryCountTests(CustomFieldTestBase):
    """EAV is the N+1 risk the issue itself names. These pin that the read path
    costs a fixed number of queries regardless of how many cards or fields the
    board has."""

    def _full_query_count(self):
        with CaptureQueriesContext(connection) as ctx:
            r = self.client.get(f"/api/v1/boards/{self.board.id}/full/")
            self.assertEqual(r.status_code, status.HTTP_200_OK)
        return len(ctx.captured_queries)

    def test_board_full_query_count_does_not_grow_with_cards_or_fields(self):
        definitions = [
            _definition(self.board, name=f"F{i}", position=i) for i in range(3)
        ]
        for d in definitions:
            CustomFieldValue.objects.create(
                card=self.card, field_definition=d, value=f"v{d.position}"
            )
        baseline = self._full_query_count()

        for n in range(5):
            card = _make_card(self.column, self.lane, title=f"extra {n}", position=n + 1)
            for d in definitions:
                CustomFieldValue.objects.create(
                    card=card, field_definition=d, value="x"
                )
        self.assertEqual(self._full_query_count(), baseline)


    def _patch_cost(self, definition, value):
        # MaintenanceModeMiddleware reads a 60s-TTL LocMemCache entry on every
        # request and falls back to SiteSetting.get_or_create on a miss. Another
        # test in the same pytest-split shard can evict that entry (LocMem culls
        # past 300 keys), which would add site_settings queries to whichever
        # measurement lands first and break the exact-delta assertion. Prime it
        # here so the count depends only on the write path under test. The
        # helper also creates the site_settings row, so a miss is one SELECT,
        # not get_or_create's four (#2982).
        warm_maintenance_state()
        with CaptureQueriesContext(connection) as ctx:
            r = self._set_values([{"field_definition": definition.id, "value": value}])
            self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        return len(ctx.captured_queries)

    def test_a_multi_select_write_costs_exactly_one_extra_query(self):
        """#1391: the orphan check reads the stored value once, and only for a
        multi-select field — a text write pays nothing for it."""
        text = _definition(self.board, name="Notes", position=0)
        multi = _definition(
            self.board, name="Platforms", field_type=T.MULTI_SELECT, position=1,
            choices_json=["web", "ios"],
        )
        CustomFieldValue.objects.create(card=self.card, field_definition=text, value="a")
        CustomFieldValue.objects.create(
            card=self.card, field_definition=multi, value='["web"]'
        )
        # Warm any per-process caches so the two measurements compare like
        # with like.
        self._patch_cost(text, "warm")
        text_cost = self._patch_cost(text, "b")
        multi_cost = self._patch_cost(multi, ["ios"])
        self.assertEqual(multi_cost, text_cost + 1)


# ---------------------------------------------------------------------------
# URL field type (#1390)
# ---------------------------------------------------------------------------

#: Values every URL write path must refuse. Each one is either an XSS vector
#: once rendered as an ``href`` or a URL whose host a browser would read
#: differently from Python (see ``validate_external_ref_url``).
INVALID_URL_VALUES = (
    "javascript:alert(1)",
    "JaVaScript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "ftp://files.example.com/a",
    "example.com",              # no scheme: the frontend normalizes, the API does not
    "https://",                 # no host
    "http://a\\b",              # backslash: browsers read it as "/"
    "https://user:pass@example.com/",
    "\x01https://example.com",  # leading control character (not stripped)
    "https://exa mple.com/",    # embedded whitespace
    "https://ex%61mple.com/",   # percent-encoded host
    "https://example.com:99999/",
)


class CustomFieldUrlTypeTests(CustomFieldTestBase):
    def setUp(self):
        super().setUp()
        self.url_field = _definition(
            self.board, name="Runbook", field_type=T.URL, position=0
        )

    def test_a_url_definition_can_be_created(self):
        r = self.client.post(
            self._fields_url(), {"name": "Docs", "field_type": "url"}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data["field_type"], "url")
        self.assertEqual(r.data["choices"], [])

    def test_choices_on_a_url_definition_are_rejected(self):
        r = self.client.post(
            self._fields_url(),
            {"name": "Docs", "field_type": "url", "choices": ["https://a.example"]},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("choices", r.data)

    def test_http_and_https_values_are_accepted_and_stored_as_typed(self):
        for raw in (
            "https://wiki.example.com/runbooks/raid?x=1#top",
            "http://10.0.0.5:8080/status",
            "HTTPS://Example.COM/Path",
        ):
            with self.subTest(raw=raw):
                r = self._set_values([{"field_definition": self.url_field.id, "value": raw}])
                self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
                # Stored exactly as typed — no scheme lower-casing, no rewrite.
                self.assertEqual(
                    CustomFieldValue.objects.get(field_definition=self.url_field).value,
                    raw,
                )

    def test_surrounding_whitespace_is_trimmed_like_every_other_type(self):
        r = self._set_values(
            [{"field_definition": self.url_field.id, "value": "  https://example.com/  "}]
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(
            CustomFieldValue.objects.get(field_definition=self.url_field).value,
            "https://example.com/",
        )

    def test_unsafe_and_malformed_values_are_a_400_not_a_500(self):
        for raw in INVALID_URL_VALUES:
            with self.subTest(raw=raw):
                r = self._set_values([{"field_definition": self.url_field.id, "value": raw}])
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
                self.assertIn("custom_field_values", r.data)
                self.assertFalse(CustomFieldValue.objects.exists())

    def test_the_error_names_the_field_and_the_scheme_rule(self):
        r = self._set_values(
            [{"field_definition": self.url_field.id, "value": "javascript:alert(1)"}]
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("Runbook", str(r.data))
        self.assertIn("Only http and https URLs are allowed.", str(r.data))

    def test_a_nul_byte_is_a_400_not_a_500(self):
        r = self._set_values(
            [{"field_definition": self.url_field.id, "value": "https://exa\x00mple.com/"}]
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
        self.assertFalse(CustomFieldValue.objects.exists())

    def test_a_url_over_the_length_cap_is_refused(self):
        base = "https://example.com/"
        too_long = base + "a" * (CustomFieldDefinition.MAX_VALUE_LENGTH + 1 - len(base))
        self.assertEqual(len(too_long), CustomFieldDefinition.MAX_VALUE_LENGTH + 1)
        r = self._set_values([{"field_definition": self.url_field.id, "value": too_long}])
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertFalse(CustomFieldValue.objects.exists())

        at_cap = too_long[:-1]
        r = self._set_values([{"field_definition": self.url_field.id, "value": at_cap}])
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)

    def test_an_empty_string_clears_the_value(self):
        self._set_values(
            [{"field_definition": self.url_field.id, "value": "https://example.com"}]
        )
        r = self._set_values([{"field_definition": self.url_field.id, "value": ""}])
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertFalse(CustomFieldValue.objects.exists())

    def test_a_viewer_cannot_write_a_url_value(self):
        own_card = _make_card(
            self.column, self.lane, title="Member's card",
            created_by=self.member, position=1,
        )
        r = self._set_values(
            [{"field_definition": self.url_field.id, "value": "https://example.com"}],
            user=self.member, card=own_card,
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        r = self._set_values(
            [{"field_definition": self.url_field.id, "value": "https://evil.example"}],
            user=self.viewer, card=own_card,
        )
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(
            CustomFieldValue.objects.get(card=own_card).value, "https://example.com"
        )

    def test_a_non_member_cannot_write_a_url_value(self):
        outsider = _make_user("cf_url_outsider")
        r = self._set_values(
            [{"field_definition": self.url_field.id, "value": "https://example.com"}],
            user=outsider,
        )
        self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)
        self.assertFalse(CustomFieldValue.objects.exists())

    def test_url_type_is_frozen_once_a_value_exists(self):
        CustomFieldValue.objects.create(
            card=self.card, field_definition=self.url_field, value="https://example.com"
        )
        r = self.client.patch(
            self._field_url(self.url_field), {"field_type": "text"}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
        self.assertIn("field_type", r.data)

        text_field = _definition(self.board, name="Notes", field_type=T.TEXT, position=1)
        CustomFieldValue.objects.create(
            card=self.card, field_definition=text_field, value="not a url"
        )
        r = self.client.patch(
            self._field_url(text_field), {"field_type": "url"}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
        text_field.refresh_from_db()
        self.assertEqual(text_field.field_type, T.TEXT)


# ---------------------------------------------------------------------------
# Multi-select type (#1391)
# ---------------------------------------------------------------------------

class CustomFieldMultiSelectTypeTests(CustomFieldTestBase):
    """``multi_select``: several of a definition's choices, stored as one
    canonical JSON array string in the existing text column (#1391)."""

    def setUp(self):
        super().setUp()
        self.field = _definition(
            self.board, name="Platforms", field_type=T.MULTI_SELECT,
            choices_json=["web", "ios", "android"],
        )

    def _write(self, value, **kwargs):
        return self._set_values(
            [{"field_definition": self.field.id, "value": value}], **kwargs
        )

    def _stored(self, card=None):
        row = CustomFieldValue.objects.filter(
            card=card or self.card, field_definition=self.field
        ).first()
        return row.value if row else None

    # -- definitions --------------------------------------------------------

    def test_a_multi_select_definition_can_be_created(self):
        r = self.client.post(
            self._fields_url(),
            {"name": "Teams", "field_type": "multi_select", "choices": [" a ", "b"]},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data["field_type"], "multi_select")
        self.assertEqual(r.data["choices"], ["a", "b"])

    def test_a_multi_select_definition_needs_choices(self):
        r = self.client.post(
            self._fields_url(), {"name": "Teams", "field_type": "multi_select"},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(
            str(r.data["choices"][0]), "A multi-select field needs at least one choice."
        )

    def test_multi_select_choices_follow_the_dropdown_rules(self):
        for choices in (["a", "a"], ["a", ""], ["a\x00"], [1], [f"c{i}" for i in range(101)]):
            with self.subTest(choices=choices):
                r = self.client.post(
                    self._fields_url(),
                    {"name": "Teams", "field_type": "multi_select", "choices": choices},
                    format="json",
                )
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
                self.assertIn("choices", r.data)

    def test_the_dropdown_messages_are_unchanged(self):
        r = self.client.post(
            self._fields_url(), {"name": "Tier", "field_type": "dropdown"},
            format="json",
        )
        self.assertEqual(
            str(r.data["choices"][0]), "A dropdown field needs at least one choice."
        )

    def test_choices_on_a_non_choice_type_name_both_choice_types(self):
        r = self.client.post(
            self._fields_url(),
            {"name": "Notes", "field_type": "text", "choices": ["a"]},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(
            str(r.data["choices"][0]),
            "Only a dropdown or multi-select field can have choices.",
        )

    def test_type_is_frozen_once_a_value_exists(self):
        CustomFieldValue.objects.create(
            card=self.card, field_definition=self.field, value='["web"]'
        )
        r = self.client.patch(
            self._field_url(self.field), {"field_type": "dropdown"}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("field_type", r.data)

    # -- values -------------------------------------------------------------

    def test_a_list_is_stored_canonically_and_read_back_as_a_string(self):
        r = self._write(["android", "web", "android", " ios "])
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        # Deduplicated, trimmed, in choice order, compact separators.
        self.assertEqual(self._stored(), '["web","ios","android"]')
        self.assertEqual(
            r.data["custom_field_values"],
            [{"field_definition": self.field.id, "value": '["web","ios","android"]'}],
        )

    def test_the_read_value_can_be_echoed_back(self):
        self._write(["ios", "web"])
        r = self._write('[ "web" , "ios" ]')
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(self._stored(), '["web","ios"]')

    def test_a_plain_string_is_one_entry(self):
        r = self._write("ios")
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(self._stored(), '["ios"]')

    def test_non_ascii_choices_are_stored_unescaped(self):
        self.field.choices_json = ["Zürich", "東京"]
        self.field.save()
        self._write(["東京", "Zürich"])
        self.assertEqual(self._stored(), '["Zürich","東京"]')

    def test_a_value_outside_the_choices_is_a_400(self):
        for value in (["web", "blackberry"], "blackberry", '["blackberry"]'):
            with self.subTest(value=value):
                r = self._write(value)
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
        self.assertIsNone(self._stored())

    def test_malformed_entries_are_a_400_not_a_500(self):
        for value in ([1], [None], [["web"]], [{"a": 1}], {"web": True}, True, '["web", 1]'):
            with self.subTest(value=value):
                r = self._write(value)
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
        self.assertIsNone(self._stored())

    def test_a_nul_byte_is_a_400_not_a_500(self):
        r = self._write(["web\x00"])
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
        self.assertIn("NUL", str(r.data))

    def test_an_encoded_value_over_the_length_cap_is_a_400(self):
        choices = [f"{i:02d}" + "x" * 20 for i in range(30)]
        self.field.choices_json = choices
        self.field.save()
        # 30 entries x 24 encoded chars = well over 500 once encoded.
        r = self._write(choices)
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
        self.assertIn("500 characters", str(r.data))
        # Under the cap still works.
        r = self._write(choices[:5])
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)

    def test_an_absurdly_long_list_is_refused_on_length(self):
        r = self._write(["web"] * 10_000)
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)

    def test_empty_values_clear_the_field(self):
        for empty in ([], "", None, "[]", ["", "  "]):
            with self.subTest(empty=empty):
                self._write(["web"])
                r = self._write(empty)
                self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
                self.assertIsNone(self._stored())

    def test_an_orphaned_entry_is_kept_on_edit_but_cannot_be_added(self):
        self._write(["web", "ios"])
        # Rename a choice: the stored value is not rewritten.
        r = self.client.patch(
            self._field_url(self.field), {"choices": ["web", "iOS", "android"]},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(self._stored(), '["web","ios"]')

        # Editing the card while keeping the orphan works; it sorts after the
        # current choices.
        r = self._write(["ios", "android", "web"])
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(self._stored(), '["web","android","ios"]')

        # The orphan can be dropped ...
        r = self._write(["web"])
        self.assertEqual(self._stored(), '["web"]')
        # ... and once dropped it cannot come back, nor be added to another card.
        r = self._write(["web", "ios"])
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
        other = _make_card(self.column, self.lane, title="Other", position=1)
        r = self._write(["ios"], card=other)
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)

    def test_a_reordered_resubmission_is_not_a_change(self):
        received = []

        def handler(sender, **kwargs):
            received.append((kwargs["old_value"], kwargs["new_value"]))

        custom_field_value_changed.connect(handler)
        try:
            resp = self._write(["ios", "web"])
            self.assertEqual(resp.status_code, 200)
            resp = self._write(["web", "ios", "web"])
            self.assertEqual(resp.status_code, 200)
            resp = self._write('["ios","web"]')
            self.assertEqual(resp.status_code, 200)
            resp = self._write(["web"])
            self.assertEqual(resp.status_code, 200)
        finally:
            custom_field_value_changed.disconnect(handler)
        self.assertEqual(received, [
            ("", '["web","ios"]'),
            ('["web","ios"]', '["web"]'),
        ])

    def test_a_validator_hook_sees_the_canonical_string(self):
        seen = []

        def record(definition, value):
            seen.append(value)

        hooks.CUSTOM_FIELD_VALIDATORS.append(record)
        try:
            self._write(["android", "web"])
        finally:
            hooks.CUSTOM_FIELD_VALIDATORS.remove(record)
        self.assertEqual(seen, ['["web","android"]'])

    def test_a_deeply_nested_array_string_is_a_400_not_a_500(self):
        r = self._write("[" * 1000 + "]" * 1000)
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
        self.assertIsNone(self._stored())

    def test_an_oversize_array_string_is_refused_before_parsing(self):
        text = json.dumps(["web"] * 1000)  # > 2,000 characters
        real_loads = json.loads
        with patch("boards.serializers.json.loads", side_effect=real_loads) as loads:
            r = self._write(text)
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
        self.assertIn("500 characters", str(r.data))
        # The request body itself is parsed with json.loads; the value never is.
        self.assertNotIn(text, [c.args[0] for c in loads.call_args_list if c.args])

    def test_a_hook_replacement_is_recanonicalized(self):
        def rewrite(definition, value):
            return '[ "android" , "web", "web" ]'

        hooks.CUSTOM_FIELD_VALIDATORS.append(rewrite)
        try:
            r = self._write(["ios"])
        finally:
            hooks.CUSTOM_FIELD_VALIDATORS.remove(rewrite)
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(self._stored(), '["web","android"]')

    def test_a_hook_returning_a_non_array_is_a_400(self):
        def broken(definition, value):
            return "web, ios"

        hooks.CUSTOM_FIELD_VALIDATORS.append(broken)
        try:
            r = self._write(["ios"])
        finally:
            hooks.CUSTOM_FIELD_VALIDATORS.remove(broken)
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
        self.assertIsNone(self._stored())

    def test_values_can_be_set_when_creating_a_card(self):
        r = self.client.post(
            f"/api/v1/boards/{self.board.id}/cards/",
            {
                "title": "New", "column": self.column.id, "swimlane": self.lane.id,
                "custom_field_values": [
                    {"field_definition": self.field.id, "value": ["ios"]}
                ],
            },
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(
            CustomFieldValue.objects.get(card_id=r.data["id"]).value, '["ios"]'
        )

    # -- permission boundary --------------------------------------------------

    def test_a_member_may_write_their_own_card(self):
        own = _make_card(
            self.column, self.lane, title="Mine", created_by=self.member, position=1
        )
        r = self._write(["web"], user=self.member, card=own)
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(self._stored(own), '["web"]')

    def test_a_member_cannot_write_someone_elses_card(self):
        r = self._write(["web"], user=self.member)
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN, r.data)
        self.assertIsNone(self._stored())

    def test_a_viewer_cannot_write(self):
        own = _make_card(
            self.column, self.lane, title="Mine", created_by=self.viewer, position=1
        )
        r = self._write(["web"], user=self.viewer, card=own)
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)
        self.assertIsNone(self._stored(own))

    def test_a_non_member_cannot_write(self):
        outsider = _make_user("cf_ms_outsider")
        r = self._write(["web"], user=outsider)
        self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)
        self.assertIsNone(self._stored())

    def test_a_definition_from_another_board_is_rejected(self):
        other_board = _make_board(self.admin, name="Elsewhere")
        foreign = _definition(
            other_board, name="Platforms", field_type=T.MULTI_SELECT,
            choices_json=["web"],
        )
        r = self._set_values([{"field_definition": foreign.id, "value": ["web"]}])
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertFalse(CustomFieldValue.objects.exists())

    # -- broadcast and export -----------------------------------------------

    def test_the_card_updated_broadcast_carries_the_string_value(self):
        self.broadcast.reset_mock()
        with self.captureOnCommitCallbacks(execute=True) as callbacks:
            resp = self._write(["android", "web"])
            self.assertEqual(resp.status_code, 200)
            # Deferred with transaction.on_commit, never sent inline.
            self.assertEqual(self.broadcast.call_count, 0)
        self.assertTrue(callbacks)
        payload = next(
            call.args[2] for call in self.broadcast.call_args_list
            if call.args[1] == "card.updated"
        )
        self.assertEqual(
            payload["custom_field_values"],
            [{"field_definition": self.field.id, "value": '["web","android"]'}],
        )

    def test_the_definition_broadcast_carries_type_and_choices(self):
        self.broadcast.reset_mock()
        with self.captureOnCommitCallbacks(execute=True):
            r = self.client.post(
                self._fields_url(),
                {"name": "Teams", "field_type": "multi_select", "choices": ["a", "b"]},
                format="json",
            )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        payload = next(
            call.args[2] for call in self.broadcast.call_args_list
            if call.args[1] == "custom_field.created"
        )
        self.assertEqual(payload["field_type"], "multi_select")
        self.assertEqual(payload["choices"], ["a", "b"])

    def test_csv_export_joins_entries_and_quotes_the_cell(self):
        self.field.choices_json = ["web", "=cmd|'/c calc'!A1", "-1"]
        self.field.save()
        CustomFieldValue.objects.create(
            card=self.card, field_definition=self.field,
            value=json.dumps(["=cmd|'/c calc'!A1", "web", "-1"]),
        )
        r = self.client.get(f"/api/v1/boards/{self.board.id}/export/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        rows = list(csv.reader(io.StringIO(r.getvalue().decode())))
        col = rows[0].index("Custom: Platforms")
        self.assertEqual(rows[1][col], "'=cmd|'/c calc'!A1; web; -1")

    def test_csv_export_of_an_unparseable_value_is_empty_not_a_500(self):
        CustomFieldValue.objects.create(
            card=self.card, field_definition=self.field, value="not json"
        )
        r = self.client.get(f"/api/v1/boards/{self.board.id}/export/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        rows = list(csv.reader(io.StringIO(r.getvalue().decode())))
        self.assertEqual(rows[1][rows[0].index("Custom: Platforms")], "")

    def test_json_export_keeps_the_stored_string_and_the_schema(self):
        CustomFieldValue.objects.create(
            card=self.card, field_definition=self.field, value='["web","ios"]'
        )
        r = self.client.get(f"/api/v1/boards/{self.board.id}/export/?format=json")
        payload = json.loads(r.content.decode())
        schema = next(f for f in payload["custom_fields"] if f["name"] == "Platforms")
        self.assertEqual(schema["field_type"], "multi_select")
        self.assertEqual(schema["choices"], ["web", "ios", "android"])
        self.assertEqual(
            payload["cards"][0]["custom_field_values"], {"Platforms": '["web","ios"]'}
        )


# ---------------------------------------------------------------------------
# Number formatting (#1391, MR B)
# ---------------------------------------------------------------------------

class CustomFieldNumberFormatTests(CustomFieldTestBase):
    """``number_prefix`` / ``number_suffix`` / ``number_decimals`` (#1391).

    Display-only options on a number definition. The stored value stays the
    plain number string everywhere on the wire — these tests pin both halves:
    the options validate and round-trip, and nothing about a *value* changes.
    """

    def _create(self, **extra):
        body = {"name": "Budget", "field_type": "number", **extra}
        return self.client.post(self._fields_url(), body, format="json")

    def test_defaults_when_omitted_preserve_the_old_rendering(self):
        r = self._create()
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data["number_prefix"], "")
        self.assertEqual(r.data["number_suffix"], "")
        self.assertIsNone(r.data["number_decimals"])

    def test_create_with_a_full_format_round_trips(self):
        r = self._create(number_prefix="$", number_suffix=" USD", number_decimals=2)
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        definition = CustomFieldDefinition.objects.get(pk=r.data["id"])
        self.assertEqual(definition.number_prefix, "$")
        self.assertEqual(definition.number_suffix, " USD")
        self.assertEqual(definition.number_decimals, 2)

    def test_leading_and_trailing_spaces_are_kept_not_stripped(self):
        r = self._create(number_prefix="$ ", number_suffix=" h")
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data["number_prefix"], "$ ")
        self.assertEqual(r.data["number_suffix"], " h")

    def test_patch_sets_and_clears_the_format(self):
        definition = _definition(self.board, name="Budget", field_type=T.NUMBER)
        r = self.client.patch(
            self._field_url(definition), {"number_decimals": 0, "number_suffix": "h"},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(r.data["number_decimals"], 0)
        self.assertEqual(r.data["number_suffix"], "h")
        r = self.client.patch(
            self._field_url(definition),
            {"number_decimals": None, "number_suffix": ""}, format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertIsNone(r.data["number_decimals"])
        self.assertEqual(r.data["number_suffix"], "")

    def test_decimal_bounds_are_inclusive_0_to_10(self):
        for good in (0, 10):
            with self.subTest(decimals=good):
                r = self.client.post(
                    self._fields_url(),
                    {"name": f"N{good}", "field_type": "number", "number_decimals": good},
                    format="json",
                )
                self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)

    def test_out_of_range_or_non_integer_decimals_are_400(self):
        for bad in (-1, 11, 2.5, "two", True, [], {}):
            with self.subTest(decimals=bad):
                r = self._create(number_decimals=bad)
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
                self.assertIn("number_decimals", r.data)

    def test_over_long_prefix_or_suffix_is_400(self):
        for key in ("number_prefix", "number_suffix"):
            with self.subTest(key=key):
                r = self._create(**{key: "x" * 11})
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertIn(key, r.data)
                ok = self.client.post(
                    self._fields_url(),
                    {"name": f"Ok {key}", "field_type": "number", key: "x" * 10},
                    format="json",
                )
                self.assertEqual(ok.status_code, status.HTTP_201_CREATED, ok.data)

    def test_nul_or_null_prefix_and_suffix_are_400_not_500(self):
        for key in ("number_prefix", "number_suffix"):
            for bad in ("$\x00", None, ["$"], {"a": 1}):
                with self.subTest(key=key, value=bad):
                    r = self._create(**{key: bad})
                    self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
                    self.assertIn(key, r.data)

    def test_format_on_a_non_number_type_is_rejected(self):
        for field_type in ("text", "date", "checkbox", "url"):
            for key, value in (
                ("number_prefix", "$"), ("number_suffix", "h"), ("number_decimals", 2),
            ):
                with self.subTest(field_type=field_type, key=key):
                    r = self.client.post(
                        self._fields_url(),
                        {"name": "F", "field_type": field_type, key: value},
                        format="json",
                    )
                    self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
                    self.assertEqual(
                        str(r.data[key][0]) if isinstance(r.data[key], list) else str(r.data[key]),
                        "Number format options can only be set on a number field.",
                    )

    def test_defaults_on_a_non_number_type_are_accepted(self):
        # A client may always send all three keys.
        r = self.client.post(
            self._fields_url(),
            {
                "name": "Notes", "field_type": "text",
                "number_prefix": "", "number_suffix": "", "number_decimals": None,
            },
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)

    def test_patch_on_a_non_number_field_is_checked_against_its_stored_type(self):
        definition = _definition(self.board, name="Notes", field_type=T.TEXT)
        r = self.client.patch(
            self._field_url(definition), {"number_prefix": "$"}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("number_prefix", r.data)

    def test_retyping_away_from_number_clears_the_format(self):
        definition = _definition(
            self.board, name="Budget", field_type=T.NUMBER,
            number_prefix="$", number_suffix="k", number_decimals=1,
        )
        r = self.client.patch(
            self._field_url(definition), {"field_type": "text"}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        definition.refresh_from_db()
        self.assertEqual(
            (definition.number_prefix, definition.number_suffix, definition.number_decimals),
            ("", "", None),
        )
        self.assertEqual(r.data["number_prefix"], "")
        self.assertIsNone(r.data["number_decimals"])

    def test_retyping_away_while_sending_a_format_is_rejected(self):
        definition = _definition(
            self.board, name="Budget", field_type=T.NUMBER, number_prefix="$",
        )
        r = self.client.patch(
            self._field_url(definition),
            {"field_type": "text", "number_prefix": "$"}, format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        definition.refresh_from_db()
        self.assertEqual(definition.field_type, T.NUMBER)
        self.assertEqual(definition.number_prefix, "$")

    def test_retyping_to_number_may_set_the_format_in_the_same_request(self):
        definition = _definition(self.board, name="Budget", field_type=T.TEXT)
        r = self.client.patch(
            self._field_url(definition),
            {"field_type": "number", "number_decimals": 2}, format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(r.data["number_decimals"], 2)

    def test_a_patch_that_only_renames_keeps_the_format(self):
        definition = _definition(
            self.board, name="Budget", field_type=T.NUMBER,
            number_prefix="$", number_decimals=2,
        )
        r = self.client.patch(
            self._field_url(definition), {"name": "Spend"}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(r.data["number_prefix"], "$")
        self.assertEqual(r.data["number_decimals"], 2)

    def test_the_stored_value_is_unchanged_by_a_format(self):
        definition = _definition(
            self.board, name="Budget", field_type=T.NUMBER,
            number_prefix="$", number_decimals=2,
        )
        r = self._set_values([{"field_definition": definition.id, "value": "1234.5"}])
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(
            CustomFieldValue.objects.get(card=self.card, field_definition=definition).value,
            "1234.5",
        )
        self.assertIn(
            {"field_definition": definition.id, "value": "1234.5"},
            r.data["custom_field_values"],
        )

    def test_member_and_viewer_cannot_set_a_format(self):
        definition = _definition(self.board, name="Budget", field_type=T.NUMBER)
        for user in (self.member, self.viewer):
            with self.subTest(user=user.username):
                client = self._as(user)
                self.assertEqual(
                    client.patch(
                        self._field_url(definition), {"number_prefix": "$"}, format="json"
                    ).status_code,
                    status.HTTP_403_FORBIDDEN,
                )
                self.assertEqual(
                    client.post(
                        self._fields_url(),
                        {"name": "X", "field_type": "number", "number_decimals": 2},
                        format="json",
                    ).status_code,
                    status.HTTP_403_FORBIDDEN,
                )
        definition.refresh_from_db()
        self.assertEqual(definition.number_prefix, "")

    def test_outsider_and_anonymous_cannot_set_a_format(self):
        definition = _definition(self.board, name="Budget", field_type=T.NUMBER)
        outsider = self._as(_make_user("cf_nf_outsider"))
        anonymous = APIClient()
        for label, client, expected in (
            ("outsider", outsider, (status.HTTP_404_NOT_FOUND,)),
            ("anonymous", anonymous, (status.HTTP_401_UNAUTHORIZED,)),
        ):
            with self.subTest(client=label):
                self.assertIn(
                    client.post(
                        self._fields_url(),
                        {"name": "X", "field_type": "number", "number_prefix": "$"},
                        format="json",
                    ).status_code,
                    expected,
                )
                self.assertIn(
                    client.patch(
                        self._field_url(definition), {"number_decimals": 2}, format="json"
                    ).status_code,
                    expected,
                )
        definition.refresh_from_db()
        self.assertIsNone(definition.number_decimals)
        self.assertEqual(CustomFieldDefinition.objects.filter(board=self.board).count(), 1)

    def test_a_site_admin_may_set_a_format(self):
        site_admin = self._as(_make_user(
            "cf_nf_siteadmin", is_site_admin=True, can_access_all_content=True,
        ))
        r = site_admin.post(
            self._fields_url(),
            {"name": "Budget", "field_type": "number", "number_prefix": "$"},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        r = site_admin.patch(
            f"{self._fields_url()}{r.data['id']}/", {"number_decimals": 2}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(r.data["number_decimals"], 2)

    def test_a_format_patch_cannot_reach_another_boards_definition(self):
        """IDOR: board B's definition through board A's URL is a 404."""
        other_owner = _make_user("cf_nf_other")
        other_board = _make_board(other_owner, name="Other")
        theirs = _definition(other_board, name="Budget", field_type=T.NUMBER)
        r = self.client.patch(
            f"{self._fields_url()}{theirs.id}/", {"number_prefix": "$"}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)
        theirs.refresh_from_db()
        self.assertEqual(theirs.number_prefix, "")

    def test_the_members_read_of_the_schema_carries_the_format(self):
        _definition(
            self.board, name="Budget", field_type=T.NUMBER,
            number_prefix="$", number_suffix="", number_decimals=2,
        )
        r = self._as(self.viewer).get(self._fields_url())
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        row = r.data["results"][0]
        self.assertEqual(
            (row["number_prefix"], row["number_suffix"], row["number_decimals"]),
            ("$", "", 2),
        )

    def test_the_definition_broadcast_carries_the_format(self):
        with self.captureOnCommitCallbacks(execute=True):
            created = self._create(number_prefix="$", number_decimals=2)
        payloads = {c.args[1]: c.args[2] for c in self.broadcast.call_args_list}
        self.assertEqual(payloads["custom_field.created"]["number_prefix"], "$")
        self.assertEqual(payloads["custom_field.created"]["number_suffix"], "")
        self.assertEqual(payloads["custom_field.created"]["number_decimals"], 2)
        self.broadcast.reset_mock()
        with self.captureOnCommitCallbacks(execute=True):
            self.client.patch(
                f"{self._fields_url()}{created.data['id']}/",
                {"number_suffix": " USD"}, format="json",
            )
        payloads = {c.args[1]: c.args[2] for c in self.broadcast.call_args_list}
        self.assertEqual(payloads["custom_field.updated"]["number_suffix"], " USD")

    def test_json_export_carries_the_format_and_the_raw_value(self):
        definition = _definition(
            self.board, name="Budget", field_type=T.NUMBER,
            number_prefix="$", number_suffix=" USD", number_decimals=2,
        )
        CustomFieldValue.objects.create(
            card=self.card, field_definition=definition, value="1234.5"
        )
        r = self.client.get(f"/api/v1/boards/{self.board.id}/export/?format=json")
        payload = json.loads(r.content.decode())
        schema = next(f for f in payload["custom_fields"] if f["name"] == "Budget")
        self.assertEqual(schema["number_prefix"], "$")
        self.assertEqual(schema["number_suffix"], " USD")
        self.assertEqual(schema["number_decimals"], 2)
        # Existing keys are untouched.
        self.assertEqual(schema["choices"], [])
        self.assertEqual(payload["schema_version"], 2)
        self.assertEqual(payload["cards"][0]["custom_field_values"], {"Budget": "1234.5"})

    def test_csv_export_stays_raw(self):
        definition = _definition(
            self.board, name="Budget", field_type=T.NUMBER,
            number_prefix="$", number_decimals=2,
        )
        CustomFieldValue.objects.create(
            card=self.card, field_definition=definition, value="1234.5"
        )
        r = self.client.get(f"/api/v1/boards/{self.board.id}/export/")
        rows = list(csv.reader(io.StringIO(r.getvalue().decode())))
        self.assertEqual(rows[1][rows[0].index("Custom: Budget")], "1234.5")


# ---------------------------------------------------------------------------
# Colored choices (#1391, MR C)
# ---------------------------------------------------------------------------

_ALLOWED_COLORS_MSG = (
    "Choice colors must be one of: slate, blue, green, amber, red, violet, pink, teal, "
    "or a hex color as #RRGGBB."
)


def _error_text(data, key):
    value = data[key]
    return str(value[0]) if isinstance(value, list) else str(value)


class CustomFieldNumberStyleTests(CustomFieldTestBase):
    """``number_style`` — the Percent / Currency / Number preset (#3017).

    Display-only intent metadata. A non-plain style must agree with the
    prefix, suffix and decimals it implies; every disagreement is a 400 naming
    the option, never a 500. The stored value is never rescaled.
    """

    def _create(self, **extra):
        body = {"name": "Budget", "field_type": "number", **extra}
        return self.client.post(self._fields_url(), body, format="json")

    def test_absent_style_defaults_to_plain(self):
        r = self._create(number_suffix="%")
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data["number_style"], "plain")
        self.assertEqual(
            CustomFieldDefinition.objects.get(pk=r.data["id"]).number_style, "plain"
        )

    def test_percent_and_currency_presets_round_trip(self):
        for body in (
            {"number_style": "percent", "number_suffix": "%"},
            {"number_style": "percent", "number_suffix": "%", "number_decimals": 1},
            {"number_style": "currency", "number_prefix": "$", "number_decimals": 0},
            {"number_style": "currency", "number_prefix": "$", "number_decimals": 2},
        ):
            with self.subTest(body=body):
                r = self._create(name=f"F{len(str(body))}{body['number_style']}", **body)
                self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
                self.assertEqual(r.data["number_style"], body["number_style"])
                CustomFieldDefinition.objects.filter(pk=r.data["id"]).delete()

    def test_inconsistent_presets_are_400_naming_the_option(self):
        cases = [
            ({"number_style": "percent"}, "number_suffix"),
            ({"number_style": "percent", "number_suffix": "%", "number_prefix": "$"}, "number_prefix"),
            ({"number_style": "percent", "number_suffix": " pct"}, "number_suffix"),
            ({"number_style": "currency", "number_decimals": 2}, "number_prefix"),
            ({"number_style": "currency", "number_prefix": "€", "number_decimals": 2}, "number_prefix"),
            ({"number_style": "currency", "number_prefix": "$", "number_suffix": " USD",
              "number_decimals": 2}, "number_suffix"),
            ({"number_style": "currency", "number_prefix": "$", "number_decimals": 1}, "number_decimals"),
            ({"number_style": "currency", "number_prefix": "$"}, "number_decimals"),
        ]
        for body, key in cases:
            with self.subTest(body=body):
                r = self._create(**body)
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
                self.assertIn(key, r.data)
        self.assertFalse(CustomFieldDefinition.objects.filter(name="Budget").exists())

    def test_unknown_style_is_400(self):
        r = self._create(number_style="fraction")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("number_style", r.data)

    def test_patch_checks_the_stored_options_it_does_not_send(self):
        """A PATCH reads through to the row: dropping a currency field's '$'
        without changing the style is refused, and setting the style on a
        field that already holds the right options is accepted."""
        currency = _definition(
            self.board, name="Cost", field_type=T.NUMBER,
            number_style="currency", number_prefix="$", number_decimals=2,
        )
        r = self.client.patch(self._field_url(currency), {"number_prefix": ""}, format="json")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
        self.assertIn("number_prefix", r.data)
        pct = _definition(
            self.board, name="Done", field_type=T.NUMBER, position=1, number_suffix="%",
        )
        r = self.client.patch(self._field_url(pct), {"number_style": "percent"}, format="json")
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(r.data["number_style"], "percent")

    def test_switching_preset_never_rescales_stored_values(self):
        definition = _definition(
            self.board, name="Done", field_type=T.NUMBER,
            number_style="percent", number_suffix="%",
        )
        CustomFieldValue.objects.create(card=self.card, field_definition=definition, value="25")
        for body in (
            {"number_style": "plain"},
            {"number_style": "currency", "number_prefix": "$", "number_suffix": "",
             "number_decimals": 2},
            {"number_style": "percent", "number_prefix": "", "number_suffix": "%"},
        ):
            r = self.client.patch(self._field_url(definition), body, format="json")
            self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
            self.assertEqual(
                CustomFieldValue.objects.get(card=self.card, field_definition=definition).value,
                "25",
            )

    def test_legacy_percent_suffix_field_stays_plain_and_editable(self):
        legacy = _definition(self.board, name="Legacy", field_type=T.NUMBER, number_suffix="%")
        self.assertEqual(legacy.number_style, "plain")
        r = self.client.patch(
            self._field_url(legacy), {"number_suffix": " pct", "number_prefix": "~"}, format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(r.data["number_style"], "plain")

    def test_non_plain_style_on_a_non_number_field_is_400(self):
        r = self.client.post(
            self._fields_url(), {"name": "Note", "field_type": "text", "number_style": "percent"},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("number_style", r.data)
        r = self.client.post(
            self._fields_url(), {"name": "Note", "field_type": "text", "number_style": "plain"},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)

    def test_retype_away_from_number_resets_the_style(self):
        definition = _definition(
            self.board, name="Cost", field_type=T.NUMBER,
            number_style="currency", number_prefix="$", number_decimals=0,
        )
        r = self.client.patch(self._field_url(definition), {"field_type": "text"}, format="json")
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        definition.refresh_from_db()
        self.assertEqual(
            (definition.number_style, definition.number_prefix, definition.number_decimals),
            ("plain", "", None),
        )

    def test_viewer_cannot_set_the_style(self):
        definition = _definition(self.board, name="Done", field_type=T.NUMBER, number_suffix="%")
        client = APIClient()
        client.force_authenticate(self.viewer)
        r = client.patch(self._field_url(definition), {"number_style": "percent"}, format="json")
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)
        definition.refresh_from_db()
        self.assertEqual(definition.number_style, "plain")


class CustomFieldChoiceColorTests(CustomFieldTestBase):
    """``choice_colors`` on card field definitions (#1391).

    A ``{choice: palette_key}`` map beside ``choices`` — which stays a plain
    string list. Palette keys only; stale keys are pruned, a bad shape or an
    unknown key is a 400, and a non-choice type may not carry colors.
    """

    def _create(self, **extra):
        body = {
            "name": "Severity", "field_type": "dropdown",
            "choices": ["Low", "High"], **extra,
        }
        return self.client.post(self._fields_url(), body, format="json")

    def _dropdown(self, **kwargs):
        kwargs.setdefault("choices_json", ["Low", "High"])
        return _definition(self.board, name="Severity", field_type=T.DROPDOWN, **kwargs)

    def test_defaults_to_an_empty_map_and_choices_stay_a_string_list(self):
        r = self._create()
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data["choice_colors"], {})
        self.assertEqual(r.data["choices"], ["Low", "High"])
        self.assertEqual(
            CustomFieldDefinition.objects.get(pk=r.data["id"]).choice_colors, {}
        )

    def test_a_valid_map_round_trips_on_dropdown_and_multi_select(self):
        for field_type in ("dropdown", "multi_select"):
            with self.subTest(field_type=field_type):
                r = self.client.post(
                    self._fields_url(),
                    {"name": f"F {field_type}", "field_type": field_type,
                     "choices": ["Low", "High"],
                     "choice_colors": {"Low": "green", "High": "red"}},
                    format="json",
                )
                self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
                self.assertEqual(r.data["choice_colors"], {"Low": "green", "High": "red"})
                self.assertEqual(
                    CustomFieldDefinition.objects.get(pk=r.data["id"]).choice_colors,
                    {"Low": "green", "High": "red"},
                )

    def test_every_palette_key_is_accepted(self):
        keys = ["slate", "blue", "green", "amber", "red", "violet", "pink", "teal"]
        r = self._create(
            choices=[f"C{i}" for i in range(len(keys))],
            choice_colors={f"C{i}": key for i, key in enumerate(keys)},
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(sorted(r.data["choice_colors"].values()), sorted(keys))

    def test_a_hex_color_round_trips_upper_cased(self):
        """#2096: a custom ``#RRGGBB`` is stored and served upper-cased, beside
        palette keys in the same map."""
        r = self._create(choice_colors={"Low": "#a1b2c3", "High": "red"})
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data["choice_colors"], {"Low": "#A1B2C3", "High": "red"})
        definition = CustomFieldDefinition.objects.get(pk=r.data["id"])
        self.assertEqual(definition.choice_colors, {"Low": "#A1B2C3", "High": "red"})

    def test_a_stored_hex_survives_a_patch_that_does_not_touch_colors(self):
        """The prune in ``validate_choice_colors`` re-filters the stored map on
        every PATCH; before #2096 it kept palette keys only and would have
        erased a hex on an unrelated edit."""
        definition = self._dropdown(choice_colors={"Low": "#00FF88", "High": "blue"})
        for body in ({"name": "Renamed"}, {"choices": ["Low", "High", "Mid"]}):
            with self.subTest(body=body):
                r = self.client.patch(self._field_url(definition), body, format="json")
                self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
                definition.refresh_from_db()
                self.assertEqual(definition.choice_colors, {"Low": "#00FF88", "High": "blue"})

    def test_a_renamed_choice_drops_its_hex_like_a_key(self):
        definition = self._dropdown(choice_colors={"Low": "#00FF88", "High": "blue"})
        r = self.client.patch(self._field_url(definition), {"choices": ["Lowest", "High"]}, format="json")
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(r.data["choice_colors"], {"High": "blue"})

    def test_an_unknown_palette_key_or_a_malformed_hex_is_400_with_the_allowed_list(self):
        for bad in ("purple", "RED", "", " red", "#FFF", "#FF00001", "#GG0000",
                    "FF0000", " #FF0000", "#FF0000\n", "rgb(255, 0, 0)"):
            with self.subTest(value=bad):
                r = self._create(choice_colors={"Low": bad})
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertEqual(_error_text(r.data, "choice_colors"), _ALLOWED_COLORS_MSG)

    def test_a_non_object_or_non_string_value_is_400_not_500(self):
        for bad in (None, [], ["Low"], "red", 3, True, {"Low": 1}, {"Low": None},
                    {"Low": ["red"]}, {"Low": {"c": "red"}}):
            with self.subTest(value=bad):
                r = self._create(choice_colors=bad)
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
                self.assertIn("choice_colors", r.data)

    def test_the_non_object_message_is_exact(self):
        r = self._create(choice_colors=["red"])
        self.assertEqual(
            _error_text(r.data, "choice_colors"),
            "Choice colors must be an object mapping a choice to a color.",
        )

    def test_a_nul_in_a_key_is_400(self):
        r = self._create(choice_colors={"Lo\x00w": "red"})
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(
            _error_text(r.data, "choice_colors"),
            "Choice color keys must be choice names without NUL (0x00) characters.",
        )

    def test_more_than_100_entries_is_400(self):
        r = self._create(choice_colors={f"c{i}": "red" for i in range(101)})
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(
            _error_text(r.data, "choice_colors"), "At most 100 choice colors are allowed."
        )

    def test_keys_that_are_not_choices_are_pruned_silently(self):
        r = self._create(choice_colors={"Low": "green", "Medium": "amber"})
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data["choice_colors"], {"Low": "green"})

    def test_a_key_is_matched_against_the_stripped_choice(self):
        r = self._create(choices=[" Low ", "High"], choice_colors={" Low ": "green"})
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data["choice_colors"], {"Low": "green"})

    def test_choices_named_like_js_prototype_members_keep_their_colors(self):
        """A choice literally named ``__proto__`` (or ``constructor``) is an
        ordinary JSON object key here; it must persist and round-trip."""
        names = ["__proto__", "constructor", "toString"]
        r = self.client.post(
            self._fields_url(),
            '{"name": "Odd", "field_type": "dropdown", '
            '"choices": ["__proto__", "constructor", "toString"], '
            '"choice_colors": {"__proto__": "red", "constructor": "blue", "toString": "teal"}}',
            content_type="application/json",
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        expected = {"__proto__": "red", "constructor": "blue", "toString": "teal"}
        self.assertEqual(r.data["choice_colors"], expected)
        definition = CustomFieldDefinition.objects.get(pk=r.data["id"])
        self.assertEqual(definition.choice_colors, expected)
        self.assertEqual(definition.choices_json, names)
        body = self.client.get(self._field_url(definition)).content.decode()
        self.assertIn('"__proto__":"red"', body.replace(" ", ""))
        self.assertEqual(json.loads(body)["choice_colors"], expected)

    def test_a_non_empty_map_on_a_non_choice_type_is_400(self):
        for field_type in ("text", "number", "date", "checkbox", "url"):
            with self.subTest(field_type=field_type):
                r = self.client.post(
                    self._fields_url(),
                    {"name": "F", "field_type": field_type, "choice_colors": {"x": "red"}},
                    format="json",
                )
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertEqual(
                    _error_text(r.data, "choice_colors"),
                    "Choice colors can only be set on a dropdown or multi-select field.",
                )

    def test_an_empty_map_is_always_accepted(self):
        r = self.client.post(
            self._fields_url(),
            {"name": "Notes", "field_type": "text", "choice_colors": {}},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data["choice_colors"], {})
        r = self._create(choice_colors={})
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)

    def test_patch_of_only_colors_is_checked_against_the_stored_choices(self):
        definition = self._dropdown()
        r = self.client.patch(
            self._field_url(definition),
            {"choice_colors": {"High": "red", "Gone": "blue"}}, format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(r.data["choice_colors"], {"High": "red"})
        r = self.client.patch(
            self._field_url(definition), {"choice_colors": {"High": "magenta"}}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        definition.refresh_from_db()
        self.assertEqual(definition.choice_colors, {"High": "red"})

    def test_patch_on_a_non_choice_field_is_checked_against_its_stored_type(self):
        definition = _definition(self.board, name="Notes", field_type=T.TEXT)
        r = self.client.patch(
            self._field_url(definition), {"choice_colors": {"a": "red"}}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("choice_colors", r.data)

    def test_renaming_or_removing_a_choice_prunes_its_stored_color(self):
        definition = self._dropdown(choice_colors={"Low": "green", "High": "red"})
        # Rename High -> Critical, without re-sending colors.
        r = self.client.patch(
            self._field_url(definition), {"choices": ["Low", "Critical"]}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(r.data["choice_colors"], {"Low": "green"})
        # Remove Low.
        r = self.client.patch(
            self._field_url(definition), {"choices": ["Critical"]}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        definition.refresh_from_db()
        self.assertEqual(definition.choice_colors, {})
        self.assertEqual(definition.choices_json, ["Critical"])

    def test_a_rename_that_still_sends_the_old_key_drops_it(self):
        definition = self._dropdown(choice_colors={"High": "red"})
        r = self.client.patch(
            self._field_url(definition),
            {"choices": ["Low", "Critical"], "choice_colors": {"High": "red"}},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(r.data["choice_colors"], {})

    def test_retyping_away_from_a_choice_type_clears_the_colors(self):
        definition = self._dropdown(choice_colors={"Low": "green"})
        r = self.client.patch(
            self._field_url(definition), {"field_type": "text", "choices": []}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        definition.refresh_from_db()
        self.assertEqual(definition.choice_colors, {})
        self.assertEqual(r.data["choice_colors"], {})

    def test_retyping_dropdown_to_multi_select_keeps_the_colors(self):
        definition = self._dropdown(choice_colors={"Low": "green"})
        r = self.client.patch(
            self._field_url(definition), {"field_type": "multi_select"}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(r.data["choice_colors"], {"Low": "green"})

    def test_a_patch_that_only_renames_the_field_keeps_the_colors(self):
        definition = self._dropdown(choice_colors={"High": "red"})
        r = self.client.patch(self._field_url(definition), {"name": "Risk"}, format="json")
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(r.data["choice_colors"], {"High": "red"})

    def test_values_are_unchanged_by_colors(self):
        definition = self._dropdown(choice_colors={"High": "red"})
        r = self._set_values([{"field_definition": definition.id, "value": "High"}])
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertIn(
            {"field_definition": definition.id, "value": "High"},
            r.data["custom_field_values"],
        )

    def test_member_and_viewer_cannot_set_colors(self):
        definition = self._dropdown()
        for user in (self.member, self.viewer):
            with self.subTest(user=user.username):
                client = self._as(user)
                self.assertEqual(
                    client.patch(
                        self._field_url(definition),
                        {"choice_colors": {"Low": "red"}}, format="json",
                    ).status_code,
                    status.HTTP_403_FORBIDDEN,
                )
                self.assertEqual(
                    client.post(
                        self._fields_url(),
                        {"name": "X", "field_type": "dropdown", "choices": ["a"],
                         "choice_colors": {"a": "red"}},
                        format="json",
                    ).status_code,
                    status.HTTP_403_FORBIDDEN,
                )
        definition.refresh_from_db()
        self.assertEqual(definition.choice_colors, {})

    def test_outsider_and_anonymous_cannot_set_colors(self):
        definition = self._dropdown()
        outsider = self._as(_make_user("cf_cc_outsider"))
        anonymous = APIClient()
        for label, client, expected in (
            ("outsider", outsider, (status.HTTP_404_NOT_FOUND,)),
            ("anonymous", anonymous, (status.HTTP_401_UNAUTHORIZED,)),
        ):
            with self.subTest(client=label):
                self.assertIn(
                    client.post(
                        self._fields_url(),
                        {"name": "X", "field_type": "dropdown", "choices": ["a"],
                         "choice_colors": {"a": "red"}},
                        format="json",
                    ).status_code,
                    expected,
                )
                self.assertIn(
                    client.patch(
                        self._field_url(definition),
                        {"choice_colors": {"Low": "red"}}, format="json",
                    ).status_code,
                    expected,
                )
        definition.refresh_from_db()
        self.assertEqual(definition.choice_colors, {})
        self.assertEqual(CustomFieldDefinition.objects.filter(board=self.board).count(), 1)

    def test_a_site_admin_may_set_colors(self):
        site_admin = self._as(_make_user(
            "cf_cc_siteadmin", is_site_admin=True, can_access_all_content=True,
        ))
        r = site_admin.post(
            self._fields_url(),
            {"name": "Severity", "field_type": "dropdown", "choices": ["Low"],
             "choice_colors": {"Low": "teal"}},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        r = site_admin.patch(
            f"{self._fields_url()}{r.data['id']}/",
            {"choice_colors": {"Low": "pink"}}, format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(r.data["choice_colors"], {"Low": "pink"})

    def test_a_color_patch_cannot_reach_another_boards_definition(self):
        """IDOR: board B's definition through board A's URL is a 404."""
        other_board = _make_board(_make_user("cf_cc_other"), name="Other")
        theirs = _definition(
            other_board, name="Severity", field_type=T.DROPDOWN, choices_json=["Low"],
        )
        r = self.client.patch(
            f"{self._fields_url()}{theirs.id}/",
            {"choice_colors": {"Low": "red"}}, format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)
        theirs.refresh_from_db()
        self.assertEqual(theirs.choice_colors, {})

    def test_a_viewer_reads_the_colors_with_the_schema(self):
        self._dropdown(choice_colors={"High": "red"})
        r = self._as(self.viewer).get(self._fields_url())
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(r.data["results"][0]["choice_colors"], {"High": "red"})

    def test_the_definition_broadcast_carries_the_colors(self):
        with self.captureOnCommitCallbacks(execute=True):
            created = self._create(choice_colors={"High": "red"})
        payloads = {c.args[1]: c.args[2] for c in self.broadcast.call_args_list}
        self.assertEqual(payloads["custom_field.created"]["choice_colors"], {"High": "red"})
        self.assertEqual(payloads["custom_field.created"]["choices"], ["Low", "High"])
        self.broadcast.reset_mock()
        with self.captureOnCommitCallbacks(execute=True):
            self.client.patch(
                f"{self._fields_url()}{created.data['id']}/",
                {"choice_colors": {"Low": "blue"}}, format="json",
            )
        payloads = {c.args[1]: c.args[2] for c in self.broadcast.call_args_list}
        self.assertEqual(payloads["custom_field.updated"]["choice_colors"], {"Low": "blue"})

    def test_json_export_carries_the_colors_additively(self):
        definition = self._dropdown(choice_colors={"High": "red"})
        CustomFieldValue.objects.create(card=self.card, field_definition=definition, value="High")
        r = self.client.get(f"/api/v1/boards/{self.board.id}/export/?format=json")
        payload = json.loads(r.content.decode())
        schema = next(f for f in payload["custom_fields"] if f["name"] == "Severity")
        self.assertEqual(schema["choice_colors"], {"High": "red"})
        self.assertEqual(schema["choices"], ["Low", "High"])
        self.assertEqual(payload["schema_version"], 2)
        self.assertEqual(payload["cards"][0]["custom_field_values"], {"Severity": "High"})

    def test_csv_export_is_unchanged_by_colors(self):
        definition = self._dropdown(choice_colors={"High": "red"})
        CustomFieldValue.objects.create(card=self.card, field_definition=definition, value="High")
        r = self.client.get(f"/api/v1/boards/{self.board.id}/export/")
        rows = list(csv.reader(io.StringIO(r.getvalue().decode())))
        self.assertEqual(rows[1][rows[0].index("Custom: Severity")], "High")


@pytest.mark.repo_files
class ChoiceColorKeyParityTests(TestCase):
    """The backend allowlist and the frontend palette must name the same keys,
    in the same order (#1391). A key the server accepts but the frontend cannot
    render would show as an uncolored chip; one the frontend offers but the
    server refuses would 400 on save."""

    def test_backend_and_frontend_palette_keys_match(self):
        import re
        from pathlib import Path

        from boards.custom_field_types import CHOICE_COLOR_KEYS

        source = (
            Path(__file__).resolve().parents[3]
            / "frontend" / "src" / "constants" / "choiceColors.ts"
        ).read_text(encoding="utf-8")
        match = re.search(
            r"export const CHOICE_COLOR_KEYS = \[(.*?)\] as const;", source, re.S
        )
        self.assertIsNotNone(match, "CHOICE_COLOR_KEYS not found in choiceColors.ts")
        frontend_keys = tuple(re.findall(r'"([a-z]+)"', match.group(1)))
        self.assertEqual(frontend_keys, CHOICE_COLOR_KEYS)


# ---------------------------------------------------------------------------
# Threshold marking (#1122)
# ---------------------------------------------------------------------------

class CustomFieldThresholdTests(CustomFieldTestBase):
    """``threshold_direction`` and the number / day-offset pairs (#1122).

    Display-only config on number and date card fields. The validation
    matrix mirrors number formatting: read-through on partial PATCH, a 400
    for a value on the wrong type, and a reset on retype.
    """

    _KEYS = (
        "threshold_direction", "threshold_warn", "threshold_alert",
        "threshold_warn_days", "threshold_alert_days",
    )

    def _create(self, field_type="number", **extra):
        body = {"name": "Spend", "field_type": field_type, **extra}
        return self.client.post(self._fields_url(), body, format="json")

    def _patch(self, definition_id, body):
        return self.client.patch(f"{self._fields_url()}{definition_id}/", body, format="json")

    def test_defaults_are_off(self):
        r = self._create()
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(
            {k: r.data[k] for k in self._KEYS},
            {"threshold_direction": "", "threshold_warn": None, "threshold_alert": None,
             "threshold_warn_days": None, "threshold_alert_days": None},
        )

    def test_number_thresholds_round_trip(self):
        r = self._create(threshold_direction="above", threshold_warn=5000, threshold_alert=6000.5)
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data["threshold_warn"], 5000.0)
        self.assertEqual(r.data["threshold_alert"], 6000.5)
        definition = CustomFieldDefinition.objects.get(pk=r.data["id"])
        self.assertEqual(definition.threshold_direction, "above")

    def test_one_of_the_pair_is_enough(self):
        for body in ({"threshold_warn": 1}, {"threshold_alert": 1}):
            with self.subTest(body=body):
                r = self.client.post(
                    self._fields_url(),
                    {"name": f"N{len(body)}{list(body)[0]}", "field_type": "number",
                     "threshold_direction": "below", **body},
                    format="json",
                )
                self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)

    def test_date_thresholds_use_signed_day_offsets(self):
        r = self._create(
            field_type="date", threshold_direction="below",
            threshold_warn_days=3, threshold_alert_days=-1,
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual((r.data["threshold_warn_days"], r.data["threshold_alert_days"]), (3, -1))

    def test_direction_without_values_is_refused(self):
        r = self._create(threshold_direction="above")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("threshold_warn", r.data)

    def test_values_without_direction_are_refused(self):
        r = self._create(threshold_warn=5)
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("threshold_direction", r.data)

    def test_alert_must_be_strictly_beyond_warn(self):
        cases = [
            ("above", 10, 10), ("above", 10, 9), ("below", 10, 10), ("below", 10, 11),
        ]
        for direction, warn, alert in cases:
            with self.subTest(direction=direction, warn=warn, alert=alert):
                r = self._create(threshold_direction=direction, threshold_warn=warn, threshold_alert=alert)
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertIn("threshold_alert", r.data)
        r = self._create(
            field_type="date", threshold_direction="below",
            threshold_warn_days=0, threshold_alert_days=0,
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("threshold_alert_days", r.data)

    def test_non_finite_and_out_of_range_values_are_refused(self):
        for bad in ("nan", "NaN", "inf", "-Infinity", 1e16, -1e16, "lots"):
            with self.subTest(bad=bad):
                r = self._create(threshold_direction="above", threshold_warn=bad)
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
                self.assertIn("threshold_warn", r.data)
        # docs/api/board-custom-fields.md names this message: DRF's FloatField refuses
        # NaN/infinity before validate_thresholds' own finite check runs.
        for bad in ("nan", "inf", "-Infinity"):
            with self.subTest(message_for=bad):
                r = self._create(threshold_direction="above", threshold_warn=bad)
                self.assertEqual([str(m) for m in r.data["threshold_warn"]], ["A valid number is required."])
        for bad in (3651, -3651, 1.5, "x"):
            with self.subTest(bad=bad):
                r = self._create(field_type="date", threshold_direction="above", threshold_warn_days=bad)
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
                self.assertIn("threshold_warn_days", r.data)
        r = self._create(threshold_direction="sideways", threshold_warn=1)
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("threshold_direction", r.data)

    def test_wrong_type_values_are_refused(self):
        r = self._create(threshold_direction="above", threshold_warn_days=3)
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("threshold_warn_days", r.data)
        r = self._create(field_type="date", threshold_direction="above", threshold_warn=3)
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("threshold_warn", r.data)
        for key, value in (("threshold_direction", "above"), ("threshold_warn", 1),
                           ("threshold_alert_days", 1)):
            with self.subTest(key=key):
                r = self._create(field_type="text", **{key: value})
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertIn(key, r.data)

    def test_defaults_are_accepted_on_any_type(self):
        r = self._create(
            field_type="text", threshold_direction="", threshold_warn=None,
            threshold_alert=None, threshold_warn_days=None, threshold_alert_days=None,
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)

    def test_partial_patch_reads_through_stored_values(self):
        r = self._create(threshold_direction="above", threshold_warn=10, threshold_alert=20)
        fid = r.data["id"]
        # Alert below the stored warn: refused even though warn was not sent.
        r = self._patch(fid, {"threshold_alert": 5})
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("threshold_alert", r.data)
        # Flipping the direction alone re-checks the stored pair.
        r = self._patch(fid, {"threshold_direction": "below"})
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("threshold_alert", r.data)
        # Turning it off while values remain is refused; clearing all is fine.
        r = self._patch(fid, {"threshold_direction": ""})
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("threshold_direction", r.data)
        r = self._patch(fid, {"threshold_direction": "", "threshold_warn": None, "threshold_alert": None})
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        # An unrelated PATCH on a field with thresholds leaves them alone.
        r = self._patch(fid, {"threshold_direction": "below", "threshold_warn": 3})
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        r = self._patch(fid, {"name": "Renamed"})
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual((r.data["threshold_direction"], r.data["threshold_warn"]), ("below", 3.0))

    def test_retype_clears_thresholds(self):
        r = self._create(threshold_direction="above", threshold_warn=10)
        fid = r.data["id"]
        r = self._patch(fid, {"field_type": "date"})
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(r.data["threshold_direction"], "")
        self.assertIsNone(r.data["threshold_warn"])
        r = self._patch(fid, {"field_type": "date", "threshold_direction": "below", "threshold_warn_days": 2})
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        r = self._patch(fid, {"field_type": "text"})
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        definition = CustomFieldDefinition.objects.get(pk=fid)
        self.assertEqual(
            [getattr(definition, k) for k in self._KEYS], ["", None, None, None, None]
        )

    def test_viewer_cannot_set_thresholds(self):
        r = self._create()
        self.client.force_authenticate(self.member)
        r = self._patch(r.data["id"], {"threshold_direction": "above", "threshold_warn": 1})
        self.assertIn(r.status_code, (status.HTTP_403_FORBIDDEN, status.HTTP_404_NOT_FOUND))

    def test_update_broadcast_payload_carries_thresholds(self):
        r = self._create()
        with self.captureOnCommitCallbacks(execute=True):
            self._patch(r.data["id"], {"threshold_direction": "above", "threshold_alert": 9})
        payload = None
        for call in self.broadcast.call_args_list:
            if call.args[1] == "custom_field.updated":
                payload = call.args[2]
        self.assertIsNotNone(payload)
        self.assertEqual(payload["threshold_direction"], "above")
        self.assertEqual(payload["threshold_alert"], 9.0)
        self.assertIsNone(payload["threshold_warn_days"])

    def test_swimlane_field_serializer_has_the_same_thresholds(self):
        """#2217 gave lane fields the card fields' config (role gating: see
        test_swimlane_field_thresholds_2217.py)."""
        from boards.models import THRESHOLD_DEFAULTS
        from boards.serializers import CustomFieldDefinitionSerializer, SwimlaneCustomFieldDefinitionSerializer
        card, lane = (
            [f for f in cls.Meta.fields if f.startswith("threshold_")]
            for cls in (CustomFieldDefinitionSerializer, SwimlaneCustomFieldDefinitionSerializer)
        )
        self.assertEqual(lane, card)
        self.assertEqual(set(lane), set(THRESHOLD_DEFAULTS))


# ---------------------------------------------------------------------------
# has_values (#2202)
# ---------------------------------------------------------------------------

class CustomFieldHasValuesTests(CustomFieldTestBase):
    """``has_values`` follows ``validate_field_type``'s rule, so the editor can
    lock the type picker before a save the server would refuse."""

    def setUp(self):
        super().setUp()
        self.used = _definition(self.board, name="Used", position=0)
        self.unused = _definition(self.board, name="Unused", position=1)
        CustomFieldValue.objects.create(
            card=self.card, field_definition=self.used, value="x"
        )

    def _by_name(self, rows):
        return {row["name"]: row["has_values"] for row in rows}

    def test_list_and_full_report_has_values(self):
        r = self.client.get(self._fields_url())
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        rows = r.data["results"] if isinstance(r.data, dict) else r.data
        self.assertEqual(self._by_name(rows), {"Used": True, "Unused": False})
        full = self.client.get(f"/api/v1/boards/{self.board.id}/full/")
        self.assertEqual(
            self._by_name(full.data["custom_field_definitions"]),
            {"Used": True, "Unused": False},
        )

    def test_retrieve_create_update_and_reorder_carry_has_values(self):
        self.assertTrue(self.client.get(self._field_url(self.used)).data["has_values"])
        created = self.client.post(
            self._fields_url(), {"name": "New", "field_type": "text"}, format="json"
        )
        self.assertEqual(created.status_code, status.HTTP_201_CREATED, created.data)
        self.assertIs(created.data["has_values"], False)
        updated = self.client.patch(
            self._field_url(self.used), {"help_text": "hi"}, format="json"
        )
        self.assertIs(updated.data["has_values"], True)
        reordered = self.client.post(
            f"{self._fields_url()}reorder/",
            {"order": [self.unused.id, self.used.id]}, format="json",
        )
        self.assertEqual(self._by_name(reordered.data)["Used"], True)

    def test_an_archived_cards_value_counts(self):
        # Same rule as validate_field_type: archived cards still lock the type.
        CustomFieldValue.objects.all().delete()
        archived = _make_card(
            self.column, self.lane, title="Old", position=1, archived_at=timezone.now()
        )
        CustomFieldValue.objects.create(
            card=archived, field_definition=self.used, value="x"
        )
        self.assertTrue(self.client.get(self._field_url(self.used)).data["has_values"])

    def test_clearing_the_last_value_unlocks_the_type(self):
        r = self._set_values([{"field_definition": self.used.id, "value": ""}])
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertIs(self.client.get(self._field_url(self.used)).data["has_values"], False)
        retyped = self.client.patch(
            self._field_url(self.used), {"field_type": "number"}, format="json"
        )
        self.assertEqual(retyped.status_code, status.HTTP_200_OK, retyped.data)

    def test_list_query_count_does_not_grow_with_definitions(self):
        def count():
            with CaptureQueriesContext(connection) as ctx:
                self.client.get(self._fields_url())
            return len(ctx.captured_queries)

        baseline = count()
        for i in range(5):
            d = _definition(self.board, name=f"Extra {i}", position=10 + i)
            CustomFieldValue.objects.create(card=self.card, field_definition=d, value="v")
        self.assertEqual(count(), baseline)

    def test_full_query_count_does_not_grow_with_definitions(self):
        def count():
            with CaptureQueriesContext(connection) as ctx:
                self.client.get(f"/api/v1/boards/{self.board.id}/full/")
            return len(ctx.captured_queries)

        baseline = count()
        for i in range(5):
            _definition(self.board, name=f"Extra {i}", position=10 + i)
        self.assertEqual(count(), baseline)
