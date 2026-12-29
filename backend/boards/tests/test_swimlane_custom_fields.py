"""Per-board typed swimlane (row) custom fields (#1140).

The row-level counterpart to ``test_custom_fields.py``, grouped the same way by
the thing that can break:

* ``SwimlaneCustomFieldDefinitionCrudTests`` — the schema endpoint's happy paths.
* ``SwimlaneCustomFieldDefinitionRbacTests`` — who may read vs. write the
  schema, and the cross-board isolation that keeps a board admin out of another
  board's fields.
* ``SwimlaneCustomFieldValueWriteTests`` — per-type validation and the value
  write path through the swimlane endpoint.
* ``SwimlaneCustomFieldImmutabilityTests`` — the #1121 trap: ``field_type`` is
  frozen once any row holds a value. Enforced, not documented.
* ``SwimlaneCustomFieldCapTests`` — the two per-board caps, re-derived for
  swimlane cardinality rather than copied from the card model.
* ``SwimlaneCustomFieldVisibilityTests`` — ``is_admin_only``, which is the
  whole security surface of this feature. Covers the REST read paths, the
  WebSocket payload, and the anonymous share endpoint.
* ``SwimlaneCustomFieldExportTests``, ``SwimlaneCustomFieldBroadcastTests``,
  ``SwimlaneCustomFieldExtensionPointTests``, ``SwimlaneCustomFieldQueryCountTests``.
* ``SwimlaneCustomFieldReorderSchemaTests`` — the documented ``reorder`` response
  shape matches what the endpoint sends.
"""

import csv
import io
import json
from unittest.mock import patch

from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from drf_spectacular.generators import SchemaGenerator
from rest_framework import status
from rest_framework.test import APIClient

from boards.tests.query_budget import warm_maintenance_state
from boards import hooks
from boards.models import (
    BoardMembership, Swimlane, SwimlaneCustomFieldDefinition,
    SwimlaneCustomFieldValue,
)
from boards.serializers import (
    PublicSwimlaneSerializer, SwimlaneAdminSerializer, SwimlaneSerializer,
)
from boards.signals import swimlane_custom_field_value_changed
from boards.tests.conftest import (
    _make_board, _make_card, _make_column, _make_membership, _make_swimlane,
    _make_user,
)
from boards.tests.session_client import session_client

T = SwimlaneCustomFieldDefinition.FieldType


# Planted hidden value for leak checks. Never a pure digit string: it could match an
# autoincrement id or timestamp in the response and fail without any leak (#2866).
HIDDEN_VALUE = "250000.50"


def _definition(board, name="Region", field_type=T.TEXT, position=0, **kwargs):
    kwargs.setdefault("is_admin_only", False)
    return SwimlaneCustomFieldDefinition.objects.create(
        board=board, name=name, field_type=field_type, position=position, **kwargs
    )


class SwimlaneCustomFieldTestBase(TestCase):
    """A board with an admin, a member and a viewer, plus one swimlane."""

    def setUp(self):
        self._broadcast_patcher = patch("boards.broadcast.broadcast_board_event")
        self.broadcast = self._broadcast_patcher.start()

        self.admin = _make_user("scf_admin")
        self.board = _make_board(self.admin, name="SCF Board")
        self.column = _make_column(self.board, "Todo", 0, allow_card_creation=True)
        self.lane = _make_swimlane(self.board, "Acme Corp", 0)
        self.card = _make_card(self.column, self.lane, title="Renew the contract")

        self.member = _make_user("scf_member")
        _make_membership(self.board, self.member, role=BoardMembership.Role.MEMBER)
        self.viewer = _make_user("scf_viewer")
        _make_membership(self.board, self.viewer, role=BoardMembership.Role.VIEWER)

        self.client = APIClient()
        self.client.force_authenticate(self.admin)

        self.url = f"/api/v1/boards/{self.board.id}/swimlane-custom-fields/"
        self.lane_url = f"/api/v1/boards/{self.board.id}/swimlanes/{self.lane.id}/"

    def tearDown(self):
        self._broadcast_patcher.stop()

    def _client_for(self, user):
        client = APIClient()
        client.force_authenticate(user)
        return client


class SwimlaneCustomFieldDefinitionCrudTests(SwimlaneCustomFieldTestBase):
    def test_create_assigns_position_and_returns_the_definition(self):
        r = self.client.post(self.url, {"name": "Region", "field_type": "text"}, format="json")
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)
        self.assertEqual(r.data["name"], "Region")
        self.assertEqual(r.data["position"], 0)
        # Ships closed: a caller that does not mention is_admin_only gets the
        # protective default, not the permissive one.
        self.assertTrue(r.data["is_admin_only"])

    def test_positions_append(self):
        self.client.post(self.url, {"name": "Region"}, format="json")
        r = self.client.post(self.url, {"name": "Tier"}, format="json")
        self.assertEqual(r.data["position"], 1)

    def test_dropdown_requires_choices(self):
        r = self.client.post(
            self.url, {"name": "Tier", "field_type": "dropdown"}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("choices", r.data)

    def test_choices_on_a_non_dropdown_are_rejected_not_discarded(self):
        r = self.client.post(
            self.url,
            {"name": "Region", "field_type": "text", "choices": ["EMEA"]},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_duplicate_name_is_a_400_not_a_500(self):
        self.client.post(self.url, {"name": "Region"}, format="json")
        r = self.client.post(self.url, {"name": "Region"}, format="json")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("name", r.data)

    def test_nul_byte_in_name_is_a_400_not_a_500(self):
        """Postgres refuses NUL in text/JSON columns (#1184: backend-schema-fuzz

        found this the hard way, as an embedded NUL in a dropdown choice on
        this same endpoint surfacing as an unhandled 500 DataError).
        """
        r = self.client.post(self.url, {"name": "Reg\x00ion"}, format="json")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("name", r.data)

    def test_nul_byte_in_help_text_is_a_400_not_a_500(self):
        r = self.client.post(
            self.url, {"name": "Region", "help_text": "us\x00e it"}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("help_text", r.data)

    def test_nul_byte_in_a_dropdown_choice_is_a_400_not_a_500(self):
        r = self.client.post(
            self.url,
            {
                "name": "Tier",
                "field_type": "dropdown",
                "choices": ["EMEA", "AP\x00AC"],
            },
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("choices", r.data)

    def test_a_row_field_may_share_a_name_with_a_card_field(self):
        """The two sets are independent, so "Owner" on both is legal.

        This is the reason the CSV export cannot reuse the ``Custom: `` prefix
        for row fields — the two columns would collide.
        """
        from boards.models import CustomFieldDefinition

        CustomFieldDefinition.objects.create(board=self.board, name="Owner")
        r = self.client.post(self.url, {"name": "Owner"}, format="json")
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)

    def test_reorder_rewrites_positions(self):
        a = _definition(self.board, name="A", position=0)
        b = _definition(self.board, name="B", position=1)
        c = _definition(self.board, name="C", position=2)
        r = self.client.post(
            f"{self.url}reorder/", {"order": [c.id, a.id, b.id]}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual([d["name"] for d in r.data], ["C", "A", "B"])

    def test_delete_cascades_to_values(self):
        definition = _definition(self.board)
        SwimlaneCustomFieldValue.objects.create(
            swimlane=self.lane, field_definition=definition, value="EMEA"
        )
        r = self.client.delete(f"{self.url}{definition.id}/")
        self.assertEqual(r.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(SwimlaneCustomFieldValue.objects.exists())

    def test_deleting_a_swimlane_cascades_to_its_values(self):
        definition = _definition(self.board)
        SwimlaneCustomFieldValue.objects.create(
            swimlane=self.lane, field_definition=definition, value="EMEA"
        )
        self.lane.cards.all().delete()
        self.lane.delete()
        self.assertFalse(SwimlaneCustomFieldValue.objects.exists())

    def test_a_non_numeric_id_is_a_404_not_a_500(self):
        r = self.client.get(f"{self.url}not-a-number/")
        self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)


class SwimlaneCustomFieldNumberStyleTests(SwimlaneCustomFieldTestBase):
    """``number_style`` on swimlane fields (#3017) — the same shared rules as
    card fields (``validate_number_format``), pinned here at the lane level."""

    def test_absent_style_defaults_to_plain(self):
        r = self.client.post(self.url, {"name": "ARR", "field_type": "number"}, format="json")
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data["number_style"], "plain")

    def test_currency_round_trips_and_inconsistency_is_400(self):
        r = self.client.post(
            self.url,
            {"name": "ARR", "field_type": "number", "number_style": "currency",
             "number_prefix": "$", "number_decimals": 0},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data["number_style"], "currency")
        r = self.client.patch(f"{self.url}{r.data['id']}/", {"number_decimals": 3}, format="json")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
        self.assertIn("number_decimals", r.data)

    def test_percent_requires_the_percent_suffix(self):
        r = self.client.post(
            self.url, {"name": "Done", "field_type": "number", "number_style": "percent"},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
        self.assertIn("number_suffix", r.data)

    def test_member_and_viewer_cannot_set_the_style(self):
        definition = _definition(self.board, name="Done", field_type=T.NUMBER, number_suffix="%")
        for user in (self.member, self.viewer):
            with self.subTest(user=user.username):
                r = self._client_for(user).patch(
                    f"{self.url}{definition.id}/", {"number_style": "percent"}, format="json",
                )
                self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)
        definition.refresh_from_db()
        self.assertEqual(definition.number_style, "plain")

    def test_non_plain_style_on_a_text_field_is_400(self):
        r = self.client.post(
            self.url, {"name": "Owner", "field_type": "text", "number_style": "currency"},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("number_style", r.data)


class SwimlaneCustomFieldDefinitionRbacTests(SwimlaneCustomFieldTestBase):
    def setUp(self):
        super().setUp()
        self.definition = _definition(self.board, name="Region")

    def test_viewer_may_read_the_schema(self):
        """A viewer must be able to see the schema behind values they can read.

        This is the *schema*, not the values — which values a role may read is
        decided per definition by is_admin_only, tested separately.
        """
        r = self._client_for(self.viewer).get(self.url)
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual([d["name"] for d in r.data["results"]], ["Region"])

    def test_member_may_read_the_schema(self):
        r = self._client_for(self.member).get(self.url)
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_member_may_not_create(self):
        r = self._client_for(self.member).post(self.url, {"name": "Tier"}, format="json")
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

    def test_viewer_may_not_create(self):
        r = self._client_for(self.viewer).post(self.url, {"name": "Tier"}, format="json")
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

    def test_member_may_not_update_or_delete(self):
        client = self._client_for(self.member)
        detail = f"{self.url}{self.definition.id}/"
        self.assertEqual(
            client.patch(detail, {"name": "X"}, format="json").status_code,
            status.HTTP_403_FORBIDDEN,
        )
        self.assertEqual(client.delete(detail).status_code, status.HTTP_403_FORBIDDEN)

    def test_member_may_not_reorder(self):
        r = self._client_for(self.member).post(
            f"{self.url}reorder/", {"order": [self.definition.id]}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

    def test_anonymous_is_rejected(self):
        self.assertEqual(
            APIClient().get(self.url).status_code, status.HTTP_401_UNAUTHORIZED
        )

    def test_a_non_member_cannot_reach_the_board(self):
        outsider = _make_user("scf_outsider")
        r = self._client_for(outsider).get(self.url)
        self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)

    def test_a_definition_from_another_board_is_a_404(self):
        """IDOR: the queryset is board-scoped, so a foreign id is not found.

        A 404 rather than a 403 deliberately: a 403 would confirm the id exists
        on some board the caller cannot see.
        """
        other_board = _make_board(self.admin, name="Other")
        foreign = _definition(other_board, name="Foreign")
        r = self.client.get(f"{self.url}{foreign.id}/")
        self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)

    def test_reorder_silently_ignores_a_foreign_id(self):
        other_board = _make_board(self.admin, name="Other")
        foreign = _definition(other_board, name="Foreign", position=0)
        r = self.client.post(
            f"{self.url}reorder/",
            {"order": [self.definition.id, foreign.id]},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        foreign.refresh_from_db()
        self.assertEqual(foreign.position, 0)


class SwimlaneCustomFieldValueWriteTests(SwimlaneCustomFieldTestBase):
    """Per-type validation, written through the swimlane endpoint."""

    def _patch_value(self, definition, value, client=None):
        return (client or self.client).patch(
            self.lane_url,
            {"custom_field_values": [
                {"field_definition": definition.id, "value": value}
            ]},
            format="json",
        )

    def test_text_value_round_trips(self):
        definition = _definition(self.board, name="Region")
        r = self._patch_value(definition, "EMEA")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(
            r.data["custom_field_values"],
            [{"field_definition": definition.id, "value": "EMEA"}],
        )

    def test_number_rejects_non_numeric(self):
        definition = _definition(self.board, name="ARR", field_type=T.NUMBER)
        self.assertEqual(
            self._patch_value(definition, "lots").status_code,
            status.HTTP_400_BAD_REQUEST,
        )

    def test_number_rejects_infinity(self):
        definition = _definition(self.board, name="ARR", field_type=T.NUMBER)
        self.assertEqual(
            self._patch_value(definition, "Infinity").status_code,
            status.HTTP_400_BAD_REQUEST,
        )

    def test_date_requires_iso_format(self):
        definition = _definition(self.board, name="Renewal", field_type=T.DATE)
        self.assertEqual(
            self._patch_value(definition, "01/02/2026").status_code,
            status.HTTP_400_BAD_REQUEST,
        )
        self.assertEqual(
            self._patch_value(definition, "2026-02-01").status_code,
            status.HTTP_200_OK,
        )

    def test_date_rejects_an_impossible_date(self):
        definition = _definition(self.board, name="Renewal", field_type=T.DATE)
        self.assertEqual(
            self._patch_value(definition, "2026-13-01").status_code,
            status.HTTP_400_BAD_REQUEST,
        )

    def test_checkbox_normalizes_to_true_false(self):
        definition = _definition(self.board, name="Active", field_type=T.CHECKBOX)
        r = self._patch_value(definition, True)
        self.assertEqual(r.data["custom_field_values"][0]["value"], "true")

    def test_nul_byte_in_a_text_value_is_a_400_not_a_500(self):
        """The value-write twin of #1184's definition-side fix.

        `_normalize_custom_field_value` is shared with `CardSerializer`; its
        TEXT branch (the bare `return text` fallback) had no NUL guard, so a
        NUL byte submitted through the swimlane endpoint's writable
        `custom_field_values` reached Postgres as an unhandled `DataError` 500
        instead of a 400 (#1188).
        """
        definition = _definition(self.board, name="Region")
        r = self._patch_value(definition, "EM\x00EA")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
        self.assertIn("custom_field_values", r.data)
        self.assertEqual(SwimlaneCustomFieldValue.objects.count(), 0)

    def test_dropdown_rejects_a_value_outside_its_choices(self):
        definition = _definition(
            self.board, name="Tier", field_type=T.DROPDOWN,
            choices_json=["Gold", "Silver"],
        )
        self.assertEqual(
            self._patch_value(definition, "Bronze").status_code,
            status.HTTP_400_BAD_REQUEST,
        )
        self.assertEqual(
            self._patch_value(definition, "Gold").status_code, status.HTTP_200_OK
        )

    def test_a_value_over_the_length_cap_is_rejected(self):
        definition = _definition(self.board, name="Notes")
        over = "x" * (SwimlaneCustomFieldDefinition.MAX_VALUE_LENGTH + 1)
        self.assertEqual(
            self._patch_value(definition, over).status_code,
            status.HTTP_400_BAD_REQUEST,
        )

    def test_clearing_a_value_deletes_the_row(self):
        """"Unset" must have exactly one representation: no row."""
        definition = _definition(self.board, name="Region")
        self._patch_value(definition, "EMEA")
        self.assertEqual(SwimlaneCustomFieldValue.objects.count(), 1)
        self._patch_value(definition, "")
        self.assertEqual(SwimlaneCustomFieldValue.objects.count(), 0)

    def test_a_partial_update_does_not_clear_unnamed_fields(self):
        region = _definition(self.board, name="Region", position=0)
        tier = _definition(self.board, name="Tier", position=1)
        self._patch_value(region, "EMEA")
        self._patch_value(tier, "Gold")
        r = self._patch_value(region, "APAC")
        values = {v["field_definition"]: v["value"] for v in r.data["custom_field_values"]}
        self.assertEqual(values[region.id], "APAC")
        self.assertEqual(values[tier.id], "Gold")

    def test_a_definition_from_another_board_is_rejected(self):
        """IDOR on the value write path, not just the schema read path."""
        other_board = _make_board(self.admin, name="Other")
        foreign = _definition(other_board, name="Foreign")
        r = self._patch_value(foreign, "x")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_a_duplicate_field_in_one_payload_is_rejected(self):
        definition = _definition(self.board, name="Region")
        r = self.client.patch(
            self.lane_url,
            {"custom_field_values": [
                {"field_definition": definition.id, "value": "EMEA"},
                {"field_definition": definition.id, "value": "APAC"},
            ]},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_an_oversized_payload_is_rejected_on_length(self):
        definition = _definition(self.board, name="Region")
        payload = [
            {"field_definition": definition.id, "value": "x"}
            for _ in range(SwimlaneCustomFieldDefinition.MAX_PER_BOARD + 1)
        ]
        r = self.client.patch(
            self.lane_url, {"custom_field_values": payload}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_a_member_cannot_write_values(self):
        """Values ride the swimlane write path, which is already admin-gated."""
        definition = _definition(self.board, name="Region")
        r = self._patch_value(definition, "EMEA", client=self._client_for(self.member))
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

    def test_values_can_be_set_when_creating_a_swimlane(self):
        definition = _definition(self.board, name="Region")
        r = self.client.post(
            f"/api/v1/boards/{self.board.id}/swimlanes/",
            {
                "name": "Globex",
                "custom_field_values": [
                    {"field_definition": definition.id, "value": "APAC"}
                ],
            },
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)
        lane = Swimlane.objects.get(name="Globex")
        self.assertEqual(lane.custom_field_values.get().value, "APAC")


class SwimlaneCustomFieldImmutabilityTests(SwimlaneCustomFieldTestBase):
    """#1121's trap, enforced rather than assumed."""

    def setUp(self):
        super().setUp()
        self.definition = _definition(self.board, name="Region", field_type=T.TEXT)
        self.detail = f"{self.url}{self.definition.id}/"

    def test_type_is_editable_while_no_row_holds_a_value(self):
        r = self.client.patch(self.detail, {"field_type": "number"}, format="json")
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_type_is_frozen_once_a_row_holds_a_value(self):
        SwimlaneCustomFieldValue.objects.create(
            swimlane=self.lane, field_definition=self.definition, value="EMEA"
        )
        r = self.client.patch(self.detail, {"field_type": "number"}, format="json")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("field_type", r.data)

    def test_resubmitting_the_same_type_is_not_a_change(self):
        """An echo of the current representation must not be a 400."""
        SwimlaneCustomFieldValue.objects.create(
            swimlane=self.lane, field_definition=self.definition, value="EMEA"
        )
        r = self.client.patch(
            self.detail, {"field_type": "text", "name": "Region 2"}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_other_attributes_stay_editable_once_values_exist(self):
        SwimlaneCustomFieldValue.objects.create(
            swimlane=self.lane, field_definition=self.definition, value="EMEA"
        )
        r = self.client.patch(self.detail, {"help_text": "Sales region"}, format="json")
        self.assertEqual(r.status_code, status.HTTP_200_OK)


class SwimlaneCustomFieldCapTests(SwimlaneCustomFieldTestBase):
    def test_the_field_cap_is_enforced(self):
        for i in range(SwimlaneCustomFieldDefinition.MAX_PER_BOARD):
            _definition(self.board, name=f"F{i}", position=i)
        r = self.client.post(self.url, {"name": "OneTooMany"}, format="json")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_the_cap_is_30_at_card_parity_since_2438(self):
        """Pins the literal: 15 until #2438, raised on the benchmark's numbers.

        A change to this number needs the same measurement (``benchmark
        --swimlane-fields``): the /full/ query count must stay flat in N.
        """
        from boards.models import CustomFieldDefinition

        self.assertEqual(SwimlaneCustomFieldDefinition.MAX_PER_BOARD, 30)
        self.assertEqual(
            SwimlaneCustomFieldDefinition.MAX_PER_BOARD,
            CustomFieldDefinition.MAX_PER_BOARD,
        )

    def test_the_30th_field_is_created_and_the_31st_is_rejected(self):
        for i in range(29):
            _definition(self.board, name=f"F{i}", position=i)
        r = self.client.post(self.url, {"name": "Thirtieth"}, format="json")
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(SwimlaneCustomFieldDefinition.objects.filter(board=self.board).count(), 30)
        r = self.client.post(self.url, {"name": "Thirty first"}, format="json")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(SwimlaneCustomFieldDefinition.objects.filter(board=self.board).count(), 30)

    def test_a_lane_write_carries_30_values_and_rejects_31(self):
        definitions = [_definition(self.board, name=f"F{i}", position=i) for i in range(30)]
        payload = [{"field_definition": d.id, "value": "x"} for d in definitions]
        r = self.client.patch(self.lane_url, {"custom_field_values": payload}, format="json")
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        too_many = payload + [{"field_definition": definitions[0].id, "value": "y"}]
        r = self.client.patch(self.lane_url, {"custom_field_values": too_many}, format="json")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_the_pin_cap_is_enforced(self):
        for i in range(SwimlaneCustomFieldDefinition.MAX_PINNED_PER_BOARD):
            _definition(self.board, name=f"P{i}", position=i, show_on_row=True)
        r = self.client.post(
            self.url, {"name": "Extra", "show_on_row": True}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("show_on_row", r.data)

    def test_resaving_an_already_pinned_field_does_not_count_itself(self):
        pinned = [
            _definition(self.board, name=f"P{i}", position=i, show_on_row=True)
            for i in range(SwimlaneCustomFieldDefinition.MAX_PINNED_PER_BOARD)
        ]
        r = self.client.patch(
            f"{self.url}{pinned[0].id}/",
            {"show_on_row": True, "help_text": "still pinned"},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_the_card_cap_message_is_unchanged(self):
        """The cap helper was parameterized; its card-level output must not move."""
        from boards.models import CustomFieldDefinition
        from boards.serializers import assert_definition_caps
        from rest_framework import serializers as drf

        for i in range(CustomFieldDefinition.MAX_PER_BOARD):
            CustomFieldDefinition.objects.create(
                board=self.board, name=f"C{i}", position=i
            )
        with self.assertRaises(drf.ValidationError) as ctx:
            assert_definition_caps(self.board)
        self.assertIn("30 custom fields", str(ctx.exception))


class SwimlaneCustomFieldVisibilityTests(SwimlaneCustomFieldTestBase):
    """``is_admin_only`` — the security surface of this feature."""

    def setUp(self):
        super().setUp()
        self.open_field = _definition(
            self.board, name="Region", position=0, is_admin_only=False
        )
        self.secret_field = _definition(
            self.board, name="ARR", position=1, is_admin_only=True
        )
        SwimlaneCustomFieldValue.objects.create(
            swimlane=self.lane, field_definition=self.open_field, value="EMEA"
        )
        SwimlaneCustomFieldValue.objects.create(
            swimlane=self.lane, field_definition=self.secret_field, value=HIDDEN_VALUE
        )

    def test_is_admin_only_defaults_to_true_on_the_model(self):
        """The protective default is not symmetrically reversible — pin it."""
        definition = SwimlaneCustomFieldDefinition.objects.create(
            board=self.board, name="Unspecified", position=9
        )
        self.assertTrue(definition.is_admin_only)

    def test_admin_sees_every_value(self):
        r = self.client.get(self.lane_url)
        values = {v["field_definition"] for v in r.data["custom_field_values"]}
        self.assertEqual(values, {self.open_field.id, self.secret_field.id})

    def test_viewer_sees_only_the_open_field(self):
        r = self._client_for(self.viewer).get(self.lane_url)
        values = {v["field_definition"] for v in r.data["custom_field_values"]}
        self.assertEqual(values, {self.open_field.id})
        self.assertNotIn(HIDDEN_VALUE, str(r.data))

    def test_member_sees_only_the_open_field(self):
        r = self._client_for(self.member).get(self.lane_url)
        self.assertNotIn(HIDDEN_VALUE, str(r.data))

    def test_board_full_respects_the_flag_for_a_viewer(self):
        r = self._client_for(self.viewer).get(f"/api/v1/boards/{self.board.id}/full/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertNotIn(HIDDEN_VALUE, str(r.data["swimlanes"]))
        self.assertIn("EMEA", str(r.data["swimlanes"]))

    def test_board_full_carries_the_row_field_schema(self):
        r = self.client.get(f"/api/v1/boards/{self.board.id}/full/")
        self.assertEqual(
            [d["name"] for d in r.data["swimlane_custom_field_definitions"]],
            ["Region", "ARR"],
        )

    def test_the_public_swimlane_serializer_omits_values_entirely(self):
        """Structural omission, not a flag — no flag can be set wrong."""
        self.assertNotIn("custom_field_values", PublicSwimlaneSerializer().fields)

    def test_the_public_share_endpoint_returns_no_row_field_data(self):
        r = session_client(self.admin).post(f"/api/v1/boards/{self.board.id}/share/")
        token = r.data["share_token"]
        anon = APIClient()
        r = anon.get(f"/api/share/{token}/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        body = str(r.data)
        self.assertNotIn("custom_field_values", body)
        self.assertNotIn("EMEA", body)
        self.assertNotIn(HIDDEN_VALUE, body)

    def test_both_swimlane_serializers_expose_the_field(self):
        self.assertIn("custom_field_values", SwimlaneSerializer().fields)
        self.assertIn("custom_field_values", SwimlaneAdminSerializer().fields)


class SwimlaneCustomFieldBroadcastTests(SwimlaneCustomFieldTestBase):
    """The WS payload must never carry an admin-only value."""

    def setUp(self):
        super().setUp()
        self.open_field = _definition(
            self.board, name="Region", position=0, is_admin_only=False
        )
        self.secret_field = _definition(
            self.board, name="ARR", position=1, is_admin_only=True
        )

    def _last_payload(self):
        """The payload of the most recent publish.

        ``record_board_event`` defers the publish with ``transaction.on_commit``,
        which never runs inside a ``TestCase``'s wrapping transaction — callers
        must drive it with ``captureOnCommitCallbacks(execute=True)`` first.
        """
        self.assertTrue(self.broadcast.called)
        return self.broadcast.call_args[0][2]

    def test_an_admin_only_value_is_not_broadcast(self):
        """Every swimlane broadcast is built from the public serializer.

        The board channel is shared by every role, so a payload built from the
        admin serializer would hand an admin-only value straight to a connected
        viewer. Same rule contact_email and notes have always followed.
        """
        with self.captureOnCommitCallbacks(execute=True):
            self.client.patch(
                self.lane_url,
                {"custom_field_values": [
                    {"field_definition": self.secret_field.id, "value": HIDDEN_VALUE},
                    {"field_definition": self.open_field.id, "value": "EMEA"},
                ]},
                format="json",
            )
        payload = json.dumps(self._last_payload())
        self.assertIn("EMEA", payload)
        self.assertNotIn(HIDDEN_VALUE, payload)

    def test_an_admin_only_value_is_not_broadcast_on_create_either(self):
        """The create path builds its payload the same way — prove it.

        Both paths go through _refetch_swimlane + SwimlaneSerializer, so this
        is coverage parity rather than a second mechanism: without it, a future
        change to perform_create alone could start leaking and only the update
        path would be guarded.
        """
        with self.captureOnCommitCallbacks(execute=True):
            r = self.client.post(
                f"/api/v1/boards/{self.board.id}/swimlanes/",
                {
                    "name": "Globex",
                    "custom_field_values": [
                        {"field_definition": self.secret_field.id, "value": HIDDEN_VALUE},
                        {"field_definition": self.open_field.id, "value": "EMEA"},
                    ],
                },
                format="json",
            )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)
        payload = json.dumps(self._last_payload())
        self.assertIn("EMEA", payload)
        self.assertNotIn(HIDDEN_VALUE, payload)

    def test_the_swimlane_payload_keeps_omitting_pii(self):
        """Regression guard: the payload still must not carry contact_email."""
        with self.captureOnCommitCallbacks(execute=True):
            self.client.patch(
                self.lane_url, {"contact_email": "ops@acme.test"}, format="json"
            )
        payload = json.dumps(self._last_payload())
        self.assertNotIn("ops@acme.test", payload)

    def test_definition_crud_broadcasts_are_recorded_as_board_events(self):
        """record_board_event, not the bare on_commit idiom.

        The difference is observable: record_board_event persists a BoardEvent
        row, which is what makes the event resumable through the events feed.
        """
        from boards.models import BoardEvent

        from boards.models import SwimlaneCustomFieldDefinition

        before = BoardEvent.objects.count()
        # #2658: a create materializes an unset board first, one updated event per NULL row,
        # preceded by one bulk_updated event carrying all of them (#2712).
        nulls = SwimlaneCustomFieldDefinition.objects.filter(band_visibility__isnull=True).count()
        self.assertGreater(nulls, 0)
        r = self.client.post(self.url, {"name": "Tier"}, format="json")
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)
        self.assertEqual(BoardEvent.objects.count(), before + 1 + nulls + 1)
        self.assertEqual(
            BoardEvent.objects.latest("id").event, "swimlane_custom_field.created"
        )

    def test_every_new_event_name_is_on_the_board_channel_contract(self):
        from boards import broadcast

        for name in (
            broadcast.EVT_SWIMLANE_CUSTOM_FIELD_CREATED,
            broadcast.EVT_SWIMLANE_CUSTOM_FIELD_UPDATED,
            broadcast.EVT_SWIMLANE_CUSTOM_FIELD_DELETED,
            broadcast.EVT_SWIMLANE_CUSTOM_FIELD_REORDERED,
            broadcast.EVT_SWIMLANE_CUSTOM_FIELD_BULK_UPDATED,
        ):
            self.assertIn(name, broadcast.BOARD_CHANNEL_EVENTS)


class SwimlaneCustomFieldExtensionPointTests(SwimlaneCustomFieldTestBase):
    """The signal and the validator hooks — both consumed by enterprise."""

    def setUp(self):
        super().setUp()
        self.definition = _definition(self.board, name="Region")

    def _patch_value(self, value):
        return self.client.patch(
            self.lane_url,
            {"custom_field_values": [
                {"field_definition": self.definition.id, "value": value}
            ]},
            format="json",
        )

    def test_the_signal_fires_on_a_real_change(self):
        received = []

        def receiver(sender, **kwargs):
            received.append(kwargs)

        swimlane_custom_field_value_changed.connect(receiver)
        try:
            self._patch_value("EMEA")
        finally:
            swimlane_custom_field_value_changed.disconnect(receiver)

        self.assertEqual(len(received), 1)
        self.assertEqual(received[0]["swimlane"], self.lane)
        self.assertEqual(received[0]["field_definition"], self.definition)
        self.assertEqual(received[0]["old_value"], "")
        self.assertEqual(received[0]["new_value"], "EMEA")
        self.assertEqual(received[0]["actor"], self.admin)

    def test_the_signal_does_not_fire_on_an_echo(self):
        """A client echoing the representation it was given is not an edit."""
        resp = self._patch_value("EMEA")
        self.assertEqual(resp.status_code, 200)
        received = []

        def receiver(sender, **kwargs):
            received.append(kwargs)

        swimlane_custom_field_value_changed.connect(receiver)
        try:
            resp = self._patch_value("EMEA")
            self.assertEqual(resp.status_code, 200)
        finally:
            swimlane_custom_field_value_changed.disconnect(receiver)
        self.assertEqual(received, [])

    def test_the_card_signal_does_not_fire_for_a_row_change(self):
        """The two signals are separate so enterprise receivers cannot be
        handed a row event with card=None."""
        from boards.signals import custom_field_value_changed

        received = []

        def receiver(sender, **kwargs):
            received.append(kwargs)

        custom_field_value_changed.connect(receiver)
        try:
            resp = self._patch_value("EMEA")
            self.assertEqual(resp.status_code, 200)
        finally:
            custom_field_value_changed.disconnect(receiver)
        self.assertEqual(received, [])

    def test_a_validator_hook_can_reject_a_row_value(self):
        def reject(definition, value):
            if value == "MARS":
                raise DjangoValidationError("Off-world regions are not supported.")
            return None

        with patch.object(hooks, "SWIMLANE_CUSTOM_FIELD_VALIDATORS", [reject]):
            r = self._patch_value("MARS")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_a_validator_hook_can_rewrite_a_row_value(self):
        def upper(definition, value):
            return value.upper() or None

        with patch.object(hooks, "SWIMLANE_CUSTOM_FIELD_VALIDATORS", [upper]):
            r = self._patch_value("emea")
        self.assertEqual(r.data["custom_field_values"][0]["value"], "EMEA")


class SwimlaneCustomFieldExportTests(SwimlaneCustomFieldTestBase):
    def setUp(self):
        super().setUp()
        self.open_field = _definition(
            self.board, name="Region", position=0, is_admin_only=False
        )
        self.secret_field = _definition(
            self.board, name="ARR", position=1, is_admin_only=True
        )
        SwimlaneCustomFieldValue.objects.create(
            swimlane=self.lane, field_definition=self.open_field, value="EMEA"
        )
        SwimlaneCustomFieldValue.objects.create(
            swimlane=self.lane, field_definition=self.secret_field, value=HIDDEN_VALUE
        )
        self.export_url = f"/api/v1/boards/{self.board.id}/export/"

    def test_csv_uses_a_distinct_header_prefix(self):
        r = self.client.get(self.export_url)
        header = r.getvalue().decode().splitlines()[0]
        self.assertIn("Swimlane Custom: Region", header)
        # The card-field namespace must not be reused — a board may define a
        # card field and a row field with the same name.
        self.assertNotIn("Custom: Region,", header.replace("Swimlane Custom: Region", ""))

    def test_csv_denormalizes_the_value_onto_the_card_row(self):
        r = self.client.get(self.export_url)
        body = r.getvalue().decode()
        self.assertIn("EMEA", body)

    def test_csv_withholds_an_admin_only_column_from_a_member(self):
        r = self._client_for(self.member).get(self.export_url)
        if r.status_code != status.HTTP_200_OK:
            self.skipTest("board export is admin-restricted in this configuration")
        body = r.getvalue().decode()
        self.assertNotIn("Swimlane Custom: ARR", body)
        self.assertNotIn(HIDDEN_VALUE, body)

    def test_json_export_carries_the_schema_and_the_values(self):
        r = self.client.get(f"{self.export_url}?format=json")
        payload = json.loads(r.content.decode())
        self.assertEqual(
            [f["name"] for f in payload["swimlane_custom_fields"]], ["Region", "ARR"]
        )
        self.assertEqual(
            payload["swimlanes"][0]["custom_field_values"],
            {"Region": "EMEA", "ARR": HIDDEN_VALUE},
        )

    def test_json_export_keys_values_by_name_not_id(self):
        """An export is read by people and other tools; PKs mean nothing there."""
        r = self.client.get(f"{self.export_url}?format=json")
        payload = json.loads(r.content.decode())
        self.assertIn("Region", payload["swimlanes"][0]["custom_field_values"])


class SwimlaneCustomFieldQueryCountTests(SwimlaneCustomFieldTestBase):
    """The serializer reads is_admin_only off each value's definition, so an
    unprefetched read path is 1 + 2N in swimlane count."""

    def setUp(self):
        super().setUp()
        definitions = [
            _definition(self.board, name=f"F{i}", position=i, is_admin_only=False)
            for i in range(3)
        ]
        for i in range(6):
            lane = _make_swimlane(self.board, f"Lane {i}", i + 1)
            for definition in definitions:
                SwimlaneCustomFieldValue.objects.create(
                    swimlane=lane, field_definition=definition, value=f"v{i}"
                )

    def test_listing_swimlanes_does_not_scale_queries_with_row_count(self):
        url = f"/api/v1/boards/{self.board.id}/swimlanes/"
        with CaptureQueriesContext(connection) as ctx:
            r = self.client.get(url)
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        baseline = len(ctx.captured_queries)

        for i in range(6):
            lane = _make_swimlane(self.board, f"Extra {i}", 100 + i)
            SwimlaneCustomFieldValue.objects.create(
                swimlane=lane,
                field_definition=self.board.swimlane_custom_field_definitions.first(),
                value="x",
            )
        with CaptureQueriesContext(connection) as ctx:
            self.client.get(url)
        self.assertEqual(len(ctx.captured_queries), baseline)

    def test_a_multi_select_write_costs_exactly_one_extra_query(self):
        """#1391: one stored-value read for the orphan check, multi-select only."""
        text = self.board.swimlane_custom_field_definitions.get(name="F0")
        multi = _definition(
            self.board, name="Markets", field_type=T.MULTI_SELECT, position=9,
            choices_json=["EMEA", "APAC"],
        )
        SwimlaneCustomFieldValue.objects.create(
            swimlane=self.lane, field_definition=text, value="a"
        )
        SwimlaneCustomFieldValue.objects.create(
            swimlane=self.lane, field_definition=multi, value='["EMEA"]'
        )

        def cost(definition, value):
            # See CustomFieldQueryCountTests._patch_cost: prime the maintenance
            # cache so a shard-dependent eviction can't skew the exact delta.
            warm_maintenance_state()  # #2982: row present, fresh TTL
            with CaptureQueriesContext(connection) as ctx:
                r = self.client.patch(
                    self.lane_url,
                    {"custom_field_values": [
                        {"field_definition": definition.id, "value": value}
                    ]},
                    format="json",
                )
                self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
            return len(ctx.captured_queries)

        cost(text, "warm")
        text_cost = cost(text, "b")
        multi_cost = cost(multi, ["APAC"])
        self.assertEqual(multi_cost, text_cost + 1)

    def test_csv_export_does_not_scale_queries_with_card_count(self):
        """The export denormalizes row values onto every card row.

        That makes it the one loop in this feature where a dropped prefetch
        costs a query *per card* rather than per swimlane, so it gets its own
        guard rather than relying on the two read-path tests above — those
        would stay green while the export regressed.
        """
        url = f"/api/v1/boards/{self.board.id}/export/"
        column = self.board.columns.first()
        lane = self.board.swimlanes.first()
        for i in range(3):
            _make_card(column, lane, title=f"Export card {i}")
        with CaptureQueriesContext(connection) as ctx:
            r = self.client.get(url)
            r.getvalue()  # streamed (#2585): the card queries run here
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        baseline = len(ctx.captured_queries)

        for i in range(8):
            _make_card(column, lane, title=f"Extra export card {i}")
        with CaptureQueriesContext(connection) as ctx:
            r = self.client.get(url)
            r.getvalue()
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(len(ctx.captured_queries), baseline)

    def test_board_full_does_not_scale_queries_with_row_count(self):
        url = f"/api/v1/boards/{self.board.id}/full/"
        with CaptureQueriesContext(connection) as ctx:
            r = self.client.get(url)
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        baseline = len(ctx.captured_queries)

        for i in range(6):
            lane = _make_swimlane(self.board, f"Extra {i}", 100 + i)
            SwimlaneCustomFieldValue.objects.create(
                swimlane=lane,
                field_definition=self.board.swimlane_custom_field_definitions.first(),
                value="x",
            )
        with CaptureQueriesContext(connection) as ctx:
            self.client.get(url)
        self.assertEqual(len(ctx.captured_queries), baseline)


class SwimlaneCustomFieldReorderSchemaTests(SwimlaneCustomFieldTestBase):
    """`reorder` returns a bare array, so the schema must not promise a paginated envelope.

    The global paginator wraps any ``many=True`` response in
    ``{count, results, ...}`` in the generated schema. ``reorder`` never
    paginates, so without ``pagination_class=None`` a client generated from the
    schema expects an object and chokes on the array the endpoint sends —
    caught by the ``backend-schema-fuzz`` job.
    """

    PATH = "/api/v1/boards/{board_pk}/swimlane-custom-fields/reorder/"

    def test_documented_response_is_an_array(self):
        paths = SchemaGenerator().get_schema(request=None, public=True)["paths"]
        self.assertNotIn("put", paths[self.PATH])
        schema = paths[self.PATH]["post"]["responses"]["200"]["content"][
            "application/json"
        ]["schema"]
        self.assertEqual(schema["type"], "array")
        self.assertEqual(
            schema["items"]["$ref"],
            "#/components/schemas/SwimlaneCustomFieldDefinition",
        )

    def test_empty_body_returns_a_bare_array(self):
        _definition(self.board, name="A", position=0)
        r = self.client.post(f"{self.url}reorder/", {}, format="json")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertIsInstance(r.json(), list)
        self.assertEqual([d["name"] for d in r.json()], ["A"])

    def test_put_is_not_allowed(self):
        """#1868: reorder is POST-only, like column/swimlane/checklist reorder."""
        r = self.client.put(f"{self.url}reorder/", {"order": []}, format="json")
        self.assertEqual(r.status_code, status.HTTP_405_METHOD_NOT_ALLOWED)



class SwimlaneCustomFieldUrlTypeTests(SwimlaneCustomFieldTestBase):
    """#1390 — the URL type on the row write path, which shares the card's
    ``_normalize_custom_field_value`` chokepoint."""

    def setUp(self):
        super().setUp()
        self.definition = _definition(self.board, name="Account page", field_type=T.URL)

    def _patch_value(self, value, client=None):
        return (client or self.client).patch(
            self.lane_url,
            {"custom_field_values": [
                {"field_definition": self.definition.id, "value": value}
            ]},
            format="json",
        )

    def test_a_url_definition_can_be_created(self):
        r = self.client.post(
            self.url, {"name": "CRM", "field_type": "url"}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data["field_type"], "url")

    def test_choices_on_a_url_definition_are_rejected(self):
        r = self.client.post(
            self.url,
            {"name": "CRM", "field_type": "url", "choices": ["https://a.example"]},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_http_and_https_values_round_trip_as_typed(self):
        for raw in ("https://crm.example.com/acct/42", "HTTP://Example.com/"):
            with self.subTest(raw=raw):
                r = self._patch_value(raw)
                self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
                self.assertEqual(
                    r.data["custom_field_values"],
                    [{"field_definition": self.definition.id, "value": raw}],
                )

    def test_unsafe_and_malformed_values_are_a_400_not_a_500(self):
        from boards.tests.test_custom_fields import INVALID_URL_VALUES

        for raw in INVALID_URL_VALUES + ("https://exa\x00mple.com/",):
            with self.subTest(raw=raw):
                r = self._patch_value(raw)
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
                self.assertFalse(SwimlaneCustomFieldValue.objects.exists())

    def test_a_url_over_the_length_cap_is_refused(self):
        too_long = "https://example.com/" + "a" * SwimlaneCustomFieldDefinition.MAX_VALUE_LENGTH
        r = self._patch_value(too_long)
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertFalse(SwimlaneCustomFieldValue.objects.exists())

    def test_an_empty_string_clears_the_value(self):
        self._patch_value("https://example.com")
        r = self._patch_value("")
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertFalse(SwimlaneCustomFieldValue.objects.exists())

    def test_member_and_viewer_cannot_write_a_url_value(self):
        for user in (self.member, self.viewer):
            with self.subTest(user=user.username):
                r = self._patch_value("https://example.com", client=self._client_for(user))
                self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)
        self.assertFalse(SwimlaneCustomFieldValue.objects.exists())

    def test_a_non_member_cannot_write_a_url_value(self):
        outsider = _make_user("scf_url_outsider")
        r = self._patch_value("https://example.com", client=self._client_for(outsider))
        self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)
        self.assertFalse(SwimlaneCustomFieldValue.objects.exists())

    def test_url_type_is_frozen_once_a_row_holds_a_value(self):
        SwimlaneCustomFieldValue.objects.create(
            swimlane=self.lane, field_definition=self.definition,
            value="https://example.com",
        )
        r = self.client.patch(
            f"{self.url}{self.definition.id}/", {"field_type": "text"}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("field_type", r.data)


class SwimlaneCustomFieldMultiSelectTypeTests(SwimlaneCustomFieldTestBase):
    """``multi_select`` on row fields (#1391) — the same normalization as the
    card level, through the admin-only swimlane write path."""

    def setUp(self):
        super().setUp()
        self.definition = _definition(
            self.board, name="Markets", field_type=T.MULTI_SELECT,
            choices_json=["EMEA", "AMER", "APAC"],
        )

    def _patch_value(self, value, client=None, lane_url=None):
        return (client or self.client).patch(
            lane_url or self.lane_url,
            {"custom_field_values": [
                {"field_definition": self.definition.id, "value": value}
            ]},
            format="json",
        )

    def _stored(self):
        row = SwimlaneCustomFieldValue.objects.filter(
            swimlane=self.lane, field_definition=self.definition
        ).first()
        return row.value if row else None

    def test_a_multi_select_definition_can_be_created(self):
        r = self.client.post(
            self.url,
            {"name": "Teams", "field_type": "multi_select", "choices": ["a", "b"]},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data["field_type"], "multi_select")

    def test_a_multi_select_definition_needs_choices(self):
        r = self.client.post(
            self.url, {"name": "Teams", "field_type": "multi_select"}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(
            str(r.data["choices"][0]), "A multi-select field needs at least one choice."
        )

    def test_choices_on_a_non_choice_type_are_rejected(self):
        r = self.client.post(
            self.url, {"name": "Notes", "field_type": "number", "choices": ["a"]},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("choices", r.data)

    def test_a_list_is_stored_canonically(self):
        r = self._patch_value(["APAC", "EMEA", "APAC"])
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(self._stored(), '["EMEA","APAC"]')
        self.assertEqual(
            r.data["custom_field_values"],
            [{"field_definition": self.definition.id, "value": '["EMEA","APAC"]'}],
        )

    def test_the_read_value_can_be_echoed_back(self):
        self._patch_value(["APAC"])
        r = self._patch_value('["APAC"]')
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(self._stored(), '["APAC"]')

    def test_invalid_values_are_a_400_not_a_500(self):
        for value in (["LATAM"], [1], ["EMEA\x00"], {"EMEA": 1}, ["EMEA"] * 5000):
            with self.subTest(value=str(value)[:40]):
                r = self._patch_value(value)
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
        self.assertIsNone(self._stored())

    def test_an_encoded_value_over_the_length_cap_is_a_400(self):
        choices = [f"{i:02d}" + "x" * 30 for i in range(20)]
        self.definition.choices_json = choices
        self.definition.save()
        r = self._patch_value(choices)
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
        self.assertIsNone(self._stored())

    def test_an_empty_list_clears_the_row(self):
        self._patch_value(["EMEA"])
        r = self._patch_value([])
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertIsNone(self._stored())

    def test_an_orphaned_entry_is_kept_on_edit(self):
        self._patch_value(["EMEA", "APAC"])
        self.definition.choices_json = ["EMEA", "AMER"]
        self.definition.save()
        r = self._patch_value(["AMER", "APAC", "EMEA"])
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(self._stored(), '["EMEA","AMER","APAC"]')
        other = _make_swimlane(self.board, "Globex", 1)
        r = self._patch_value(
            ["APAC"], lane_url=f"/api/v1/boards/{self.board.id}/swimlanes/{other.id}/"
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)

    def test_a_dropped_orphan_cannot_be_re_added_or_moved_to_another_lane(self):
        self._patch_value(["EMEA", "APAC"])
        self.definition.choices_json = ["EMEA", "AMER"]
        self.definition.save()
        other = _make_swimlane(self.board, "Initech", 2)
        other_url = f"/api/v1/boards/{self.board.id}/swimlanes/{other.id}/"
        # Another lane cannot pick up this lane's orphan ...
        r = self._patch_value(["APAC"], lane_url=other_url)
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
        # ... and once dropped here, it cannot come back.
        r = self._patch_value(["EMEA"])
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        r = self._patch_value(["EMEA", "APAC"])
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
        self.assertEqual(self._stored(), '["EMEA"]')

    def test_a_definition_from_another_board_is_rejected(self):
        other_board = _make_board(self.admin, name="Elsewhere")
        foreign = _definition(
            other_board, name="Markets", field_type=T.MULTI_SELECT,
            choices_json=["EMEA"],
        )
        r = self.client.patch(
            self.lane_url,
            {"custom_field_values": [{"field_definition": foreign.id, "value": ["EMEA"]}]},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertFalse(SwimlaneCustomFieldValue.objects.exists())

    def test_a_deeply_nested_array_string_is_a_400_not_a_500(self):
        r = self._patch_value("[" * 1000 + "]" * 1000)
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
        r = self._patch_value(json.dumps(["EMEA"] * 1000))
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
        self.assertIsNone(self._stored())

    def test_a_row_hook_replacement_is_recanonicalized(self):
        def rewrite(definition, value):
            return '["APAC","EMEA"]'

        hooks.SWIMLANE_CUSTOM_FIELD_VALIDATORS.append(rewrite)
        try:
            r = self._patch_value(["AMER"])
        finally:
            hooks.SWIMLANE_CUSTOM_FIELD_VALIDATORS.remove(rewrite)
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(self._stored(), '["EMEA","APAC"]')

    def test_a_reordered_resubmission_does_not_fire_the_signal(self):
        received = []

        def handler(sender, **kwargs):
            received.append((kwargs["old_value"], kwargs["new_value"]))

        swimlane_custom_field_value_changed.connect(handler)
        try:
            resp = self._patch_value(["APAC", "EMEA"])
            self.assertEqual(resp.status_code, 200)
            resp = self._patch_value(["EMEA", "APAC"])
            self.assertEqual(resp.status_code, 200)
        finally:
            swimlane_custom_field_value_changed.disconnect(handler)
        self.assertEqual(received, [("", '["EMEA","APAC"]')])

    def test_only_a_board_admin_can_write(self):
        outsider = _make_user("scf_ms_outsider")
        for user in (self.member, self.viewer):
            with self.subTest(user=user.username):
                r = self._patch_value(["EMEA"], client=self._client_for(user))
                self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)
        with self.subTest(user=outsider.username):
            r = self._patch_value(["EMEA"], client=self._client_for(outsider))
            self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)
        self.assertIsNone(self._stored())

    def test_the_broadcast_carries_the_string_value_after_commit(self):
        self.broadcast.reset_mock()
        with self.captureOnCommitCallbacks(execute=True) as callbacks:
            resp = self._patch_value(["APAC", "AMER"])
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(self.broadcast.call_count, 0)
        self.assertTrue(callbacks)
        payload = self.broadcast.call_args[0][2]
        self.assertIn(
            {"field_definition": self.definition.id, "value": '["AMER","APAC"]'},
            payload["custom_field_values"],
        )

    def test_csv_export_joins_entries(self):
        SwimlaneCustomFieldValue.objects.create(
            swimlane=self.lane, field_definition=self.definition,
            value='["EMEA","APAC"]',
        )
        r = self.client.get(f"/api/v1/boards/{self.board.id}/export/")
        rows = list(csv.reader(io.StringIO(r.getvalue().decode())))
        col = rows[0].index("Swimlane Custom: Markets")
        self.assertEqual(rows[1][col], "EMEA; APAC")


class SwimlaneCustomFieldNumberFormatTests(SwimlaneCustomFieldTestBase):
    """Display-only number formatting on row fields (#1391, MR B) — the same
    shared ``validate_number_format`` rules as the card level."""

    def _create(self, **extra):
        body = {"name": "ARR", "field_type": "number", "is_admin_only": False, **extra}
        return self.client.post(self.url, body, format="json")

    def _detail(self, definition):
        return f"{self.url}{definition.id}/"

    def test_defaults_when_omitted(self):
        r = self._create()
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(
            (r.data["number_prefix"], r.data["number_suffix"], r.data["number_decimals"]),
            ("", "", None),
        )

    def test_create_and_patch_round_trip(self):
        r = self._create(number_prefix="€", number_suffix=" k", number_decimals=1)
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data["number_suffix"], " k")
        definition = SwimlaneCustomFieldDefinition.objects.get(pk=r.data["id"])
        r = self.client.patch(self._detail(definition), {"number_decimals": 10}, format="json")
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        definition.refresh_from_db()
        self.assertEqual(
            (definition.number_prefix, definition.number_suffix, definition.number_decimals),
            ("€", " k", 10),
        )

    def test_invalid_values_are_400(self):
        cases = [
            ("number_decimals", -1), ("number_decimals", 11), ("number_decimals", 1.5),
            ("number_decimals", "x"), ("number_prefix", "x" * 11),
            ("number_suffix", "y" * 11), ("number_prefix", "a\x00"),
            ("number_suffix", None),
        ]
        for key, value in cases:
            with self.subTest(key=key, value=value):
                r = self._create(**{key: value})
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
                self.assertIn(key, r.data)

    def test_format_on_a_non_number_type_is_rejected(self):
        r = self.client.post(
            self.url,
            {"name": "Region", "field_type": "dropdown", "choices": ["EMEA"],
             "number_suffix": "h"},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn(
            "Number format options can only be set on a number field.",
            str(r.data["number_suffix"]),
        )
        text = _definition(self.board, name="Owner", field_type=T.TEXT)
        r = self.client.patch(self._detail(text), {"number_decimals": 2}, format="json")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("number_decimals", r.data)

    def test_retyping_away_from_number_clears_the_format(self):
        definition = _definition(
            self.board, name="ARR", field_type=T.NUMBER,
            number_prefix="$", number_suffix="k", number_decimals=2,
        )
        r = self.client.patch(self._detail(definition), {"field_type": "text"}, format="json")
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        definition.refresh_from_db()
        self.assertEqual(
            (definition.number_prefix, definition.number_suffix, definition.number_decimals),
            ("", "", None),
        )

    def test_member_and_viewer_cannot_set_a_format(self):
        definition = _definition(self.board, name="ARR", field_type=T.NUMBER)
        for user in (self.member, self.viewer):
            with self.subTest(user=user.username):
                client = self._client_for(user)
                self.assertEqual(
                    client.patch(
                        self._detail(definition), {"number_prefix": "$"}, format="json"
                    ).status_code,
                    status.HTTP_403_FORBIDDEN,
                )
                self.assertEqual(
                    client.post(
                        self.url,
                        {"name": "X", "field_type": "number", "number_decimals": 2},
                        format="json",
                    ).status_code,
                    status.HTTP_403_FORBIDDEN,
                )
        definition.refresh_from_db()
        self.assertEqual(definition.number_prefix, "")

    def test_outsider_and_anonymous_cannot_set_a_format(self):
        definition = _definition(self.board, name="ARR", field_type=T.NUMBER)
        outsider = self._client_for(_make_user("scf_nf_outsider"))
        anonymous = APIClient()
        for label, client, expected in (
            ("outsider", outsider, (status.HTTP_404_NOT_FOUND,)),
            ("anonymous", anonymous, (status.HTTP_401_UNAUTHORIZED,)),
        ):
            with self.subTest(client=label):
                self.assertIn(
                    client.post(
                        self.url,
                        {"name": "X", "field_type": "number", "number_suffix": "k"},
                        format="json",
                    ).status_code,
                    expected,
                )
                self.assertIn(
                    client.patch(
                        self._detail(definition), {"number_decimals": 2}, format="json"
                    ).status_code,
                    expected,
                )
        definition.refresh_from_db()
        self.assertIsNone(definition.number_decimals)
        self.assertEqual(
            SwimlaneCustomFieldDefinition.objects.filter(board=self.board).count(), 1
        )

    def test_a_site_admin_may_set_a_format(self):
        site_admin = self._client_for(_make_user(
            "scf_nf_siteadmin", is_site_admin=True, can_access_all_content=True,
        ))
        r = site_admin.post(
            self.url,
            {"name": "ARR", "field_type": "number", "number_suffix": "k"},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        r = site_admin.patch(
            f"{self.url}{r.data['id']}/", {"number_decimals": 1}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(r.data["number_decimals"], 1)

    def test_a_format_patch_cannot_reach_another_boards_definition(self):
        other_board = _make_board(_make_user("scf_nf_other"), name="Other")
        theirs = _definition(other_board, name="ARR", field_type=T.NUMBER)
        r = self.client.patch(
            f"{self.url}{theirs.id}/", {"number_prefix": "$"}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)
        theirs.refresh_from_db()
        self.assertEqual(theirs.number_prefix, "")

    def test_json_export_withholds_an_admin_only_number_definition_from_a_member(self):
        secret = _definition(
            self.board, name="ARR", field_type=T.NUMBER, is_admin_only=True,
            number_prefix="$", number_decimals=2,
        )
        SwimlaneCustomFieldValue.objects.create(
            swimlane=self.lane, field_definition=secret, value=HIDDEN_VALUE
        )
        url = f"/api/v1/boards/{self.board.id}/export/?format=json"
        member_payload = json.loads(
            self._client_for(self.member).get(url).content.decode()
        )
        self.assertNotIn(
            "ARR", [f["name"] for f in member_payload["swimlane_custom_fields"]]
        )
        self.assertNotIn(HIDDEN_VALUE, json.dumps(member_payload))
        admin_payload = json.loads(self.client.get(url).content.decode())
        schema = next(
            f for f in admin_payload["swimlane_custom_fields"] if f["name"] == "ARR"
        )
        self.assertEqual(
            (schema["number_prefix"], schema["number_suffix"], schema["number_decimals"]),
            ("$", "", 2),
        )

    def test_the_stored_row_value_is_unchanged_by_a_format(self):
        definition = _definition(
            self.board, name="ARR", field_type=T.NUMBER,
            number_prefix="$", number_decimals=2,
        )
        r = self.client.patch(
            self.lane_url,
            {"custom_field_values": [{"field_definition": definition.id, "value": HIDDEN_VALUE}]},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(
            SwimlaneCustomFieldValue.objects.get(
                swimlane=self.lane, field_definition=definition
            ).value,
            HIDDEN_VALUE,
        )

    def test_the_definition_event_carries_the_format(self):
        from boards.models import BoardEvent

        r = self._create(number_prefix="$", number_decimals=0)
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        event = BoardEvent.objects.latest("id")
        self.assertEqual(event.event, "swimlane_custom_field.created")
        self.assertEqual(event.data["number_prefix"], "$")
        self.assertEqual(event.data["number_suffix"], "")
        self.assertEqual(event.data["number_decimals"], 0)

    def test_json_export_carries_the_format_and_csv_stays_raw(self):
        definition = _definition(
            self.board, name="ARR", field_type=T.NUMBER,
            number_prefix="$", number_suffix="", number_decimals=2,
        )
        SwimlaneCustomFieldValue.objects.create(
            swimlane=self.lane, field_definition=definition, value=HIDDEN_VALUE
        )
        export_url = f"/api/v1/boards/{self.board.id}/export/"
        payload = json.loads(self.client.get(f"{export_url}?format=json").content.decode())
        schema = next(f for f in payload["swimlane_custom_fields"] if f["name"] == "ARR")
        self.assertEqual(
            (schema["number_prefix"], schema["number_suffix"], schema["number_decimals"]),
            ("$", "", 2),
        )
        rows = list(csv.reader(io.StringIO(self.client.get(export_url).getvalue().decode())))
        self.assertEqual(rows[1][rows[0].index("Swimlane Custom: ARR")], HIDDEN_VALUE)


class SwimlaneCustomFieldChoiceColorTests(SwimlaneCustomFieldTestBase):
    """``choice_colors`` on row field definitions (#1391, MR C) — the same
    shared ``validate_choice_colors`` rules as the card level."""

    ALLOWED_MSG = (
        "Choice colors must be one of: slate, blue, green, amber, red, violet, pink, teal, "
        "or a hex color as #RRGGBB."
    )

    def _create(self, **extra):
        body = {
            "name": "Tier", "field_type": "dropdown", "choices": ["Gold", "Silver"],
            "is_admin_only": False, **extra,
        }
        return self.client.post(self.url, body, format="json")

    def _detail(self, definition):
        return f"{self.url}{definition.id}/"

    def _dropdown(self, **kwargs):
        kwargs.setdefault("choices_json", ["Gold", "Silver"])
        return _definition(self.board, name="Tier", field_type=T.DROPDOWN, **kwargs)

    def test_defaults_to_an_empty_map(self):
        r = self._create()
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data["choice_colors"], {})
        self.assertEqual(r.data["choices"], ["Gold", "Silver"])

    def test_a_valid_map_round_trips_on_dropdown_and_multi_select(self):
        for field_type in ("dropdown", "multi_select"):
            with self.subTest(field_type=field_type):
                r = self._create(
                    name=f"T {field_type}", field_type=field_type,
                    choice_colors={"Gold": "amber", "Silver": "slate"},
                )
                self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
                definition = SwimlaneCustomFieldDefinition.objects.get(pk=r.data["id"])
                self.assertEqual(definition.choice_colors, {"Gold": "amber", "Silver": "slate"})

    def test_invalid_maps_are_400_keyed_to_choice_colors(self):
        for bad in ("amber", ["Gold"], None, {"Gold": "gold"}, {"Gold": "#FFD"},
                    {"Gold": 3}, {"G\x00": "red"}, {f"k{i}": "red" for i in range(101)}):
            with self.subTest(value=bad if not isinstance(bad, dict) or len(bad) < 5 else "101 keys"):
                r = self._create(choice_colors=bad)
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
                self.assertIn("choice_colors", r.data)
        r = self._create(choice_colors={"Gold": "gold"})
        self.assertIn(self.ALLOWED_MSG, str(r.data["choice_colors"]))

    def test_a_hex_color_round_trips_upper_cased_and_survives_a_rename_patch(self):
        """#2096, the same shared rule as the card level."""
        r = self._create(choice_colors={"Gold": "#ffd700", "Silver": "slate"})
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data["choice_colors"], {"Gold": "#FFD700", "Silver": "slate"})
        definition = SwimlaneCustomFieldDefinition.objects.get(pk=r.data["id"])
        r = self.client.patch(self._detail(definition), {"name": "Tier 2"}, format="json")
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        definition.refresh_from_db()
        self.assertEqual(definition.choice_colors, {"Gold": "#FFD700", "Silver": "slate"})

    def test_unknown_keys_are_pruned(self):
        r = self._create(choice_colors={"Gold": "amber", "Bronze": "red"})
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data["choice_colors"], {"Gold": "amber"})

    def test_a_non_empty_map_on_a_non_choice_type_is_rejected_and_empty_accepted(self):
        r = self.client.post(
            self.url,
            {"name": "Owner", "field_type": "text", "choice_colors": {"x": "red"}},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn(
            "Choice colors can only be set on a dropdown or multi-select field.",
            str(r.data["choice_colors"]),
        )
        r = self.client.post(
            self.url, {"name": "Owner", "field_type": "text", "choice_colors": {}},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        text = SwimlaneCustomFieldDefinition.objects.get(pk=r.data["id"])
        r = self.client.patch(self._detail(text), {"choice_colors": {"x": "red"}}, format="json")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_patch_only_colors_against_stored_choices(self):
        definition = self._dropdown()
        r = self.client.patch(
            self._detail(definition), {"choice_colors": {"Silver": "slate", "Nope": "red"}},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        definition.refresh_from_db()
        self.assertEqual(definition.choice_colors, {"Silver": "slate"})

    def test_renaming_or_removing_a_choice_prunes_its_color(self):
        definition = self._dropdown(choice_colors={"Gold": "amber", "Silver": "slate"})
        r = self.client.patch(
            self._detail(definition), {"choices": ["Platinum", "Silver"]}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(r.data["choice_colors"], {"Silver": "slate"})
        r = self.client.patch(self._detail(definition), {"choices": ["Platinum"]}, format="json")
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        definition.refresh_from_db()
        self.assertEqual(definition.choice_colors, {})

    def test_retyping_away_from_a_choice_type_clears_the_colors(self):
        definition = self._dropdown(choice_colors={"Gold": "amber"})
        r = self.client.patch(self._detail(definition), {"field_type": "number"}, format="json")
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        definition.refresh_from_db()
        self.assertEqual(definition.choice_colors, {})

    def test_member_and_viewer_cannot_set_colors(self):
        definition = self._dropdown()
        for user in (self.member, self.viewer):
            with self.subTest(user=user.username):
                client = self._client_for(user)
                self.assertEqual(
                    client.patch(
                        self._detail(definition), {"choice_colors": {"Gold": "red"}},
                        format="json",
                    ).status_code,
                    status.HTTP_403_FORBIDDEN,
                )
                self.assertEqual(
                    client.post(
                        self.url,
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
        outsider = self._client_for(_make_user("scf_cc_outsider"))
        anonymous = APIClient()
        for label, client, expected in (
            ("outsider", outsider, (status.HTTP_404_NOT_FOUND,)),
            ("anonymous", anonymous, (status.HTTP_401_UNAUTHORIZED,)),
        ):
            with self.subTest(client=label):
                self.assertIn(
                    client.post(
                        self.url,
                        {"name": "X", "field_type": "dropdown", "choices": ["a"],
                         "choice_colors": {"a": "red"}},
                        format="json",
                    ).status_code,
                    expected,
                )
                self.assertIn(
                    client.patch(
                        self._detail(definition), {"choice_colors": {"Gold": "red"}},
                        format="json",
                    ).status_code,
                    expected,
                )
        definition.refresh_from_db()
        self.assertEqual(definition.choice_colors, {})
        self.assertEqual(
            SwimlaneCustomFieldDefinition.objects.filter(board=self.board).count(), 1
        )

    def test_a_site_admin_may_set_colors(self):
        site_admin = self._client_for(_make_user(
            "scf_cc_siteadmin", is_site_admin=True, can_access_all_content=True,
        ))
        r = site_admin.post(
            self.url,
            {"name": "Tier", "field_type": "multi_select", "choices": ["Gold"],
             "choice_colors": {"Gold": "amber"}},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        r = site_admin.patch(
            f"{self.url}{r.data['id']}/", {"choice_colors": {"Gold": "violet"}}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(r.data["choice_colors"], {"Gold": "violet"})

    def test_a_color_patch_cannot_reach_another_boards_definition(self):
        other_board = _make_board(_make_user("scf_cc_other"), name="Other")
        theirs = _definition(
            other_board, name="Tier", field_type=T.DROPDOWN, choices_json=["Gold"],
        )
        r = self.client.patch(
            f"{self.url}{theirs.id}/", {"choice_colors": {"Gold": "red"}}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)
        theirs.refresh_from_db()
        self.assertEqual(theirs.choice_colors, {})

    def test_json_export_withholds_an_admin_only_definition_and_its_colors(self):
        secret = _definition(
            self.board, name="Risk", field_type=T.DROPDOWN, is_admin_only=True,
            choices_json=["Churning", "Healthy"], choice_colors={"Churning": "red"},
        )
        SwimlaneCustomFieldValue.objects.create(
            swimlane=self.lane, field_definition=secret, value="Churning"
        )
        url = f"/api/v1/boards/{self.board.id}/export/?format=json"
        member_payload = json.loads(self._client_for(self.member).get(url).content.decode())
        self.assertNotIn(
            "Risk", [f["name"] for f in member_payload["swimlane_custom_fields"]]
        )
        dumped = json.dumps(member_payload)
        self.assertNotIn("Churning", dumped)
        self.assertNotIn("choice_colors\": {\"Churning", dumped)
        admin_payload = json.loads(self.client.get(url).content.decode())
        schema = next(f for f in admin_payload["swimlane_custom_fields"] if f["name"] == "Risk")
        self.assertEqual(schema["choice_colors"], {"Churning": "red"})
        self.assertEqual(schema["choices"], ["Churning", "Healthy"])

    def test_the_definition_event_carries_the_colors(self):
        from boards.models import BoardEvent

        r = self._create(choice_colors={"Gold": "amber"})
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        event = BoardEvent.objects.latest("id")
        self.assertEqual(event.event, "swimlane_custom_field.created")
        self.assertEqual(event.data["choice_colors"], {"Gold": "amber"})


class ChoiceColorsSchemaTests(TestCase):
    """The OpenAPI document types ``choice_colors`` exactly (#1391), on both
    definition components and their write bodies — the shape the TS parity
    check, generated clients and the schema fuzzer (``backend-schema-fuzz``,
    whose hooks already map both definition paths to the demo board) read."""

    def test_both_definition_components_type_choice_colors_as_a_key_or_hex_map(self):
        components = SchemaGenerator().get_schema(request=None, public=True)[
            "components"
        ]["schemas"]
        expected = {
            "type": "object",
            "additionalProperties": {
                "type": "string",
                "anyOf": [
                    {"enum": ["slate", "blue", "green", "amber", "red", "violet", "pink", "teal"]},
                    {"pattern": "^#[0-9A-F]{6}$"},
                ],
            },
        }
        for name in (
            "CustomFieldDefinition", "CustomFieldDefinitionRequest",
            "PatchedCustomFieldDefinitionRequest",
            "SwimlaneCustomFieldDefinition", "SwimlaneCustomFieldDefinitionRequest",
            "PatchedSwimlaneCustomFieldDefinitionRequest",
        ):
            with self.subTest(component=name):
                self.assertIn(name, components)
                self.assertEqual(components[name]["properties"]["choice_colors"], expected)
                self.assertNotIn("choice_colors", components[name].get("required", []))
