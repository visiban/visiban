"""Card.next_action, the typed "Next action" on the opened card (#2893).

The field is optional free text (200 characters, ``""`` = none typed). A PATCH
writes it like the title: the same write permission, a ``next_action_change``
history row and a deferred ``card.updated`` broadcast. It rides on export and
import, the MCP card shape and the board-query serializer. The fallback chain
(checklist item, child card) is computed in the client only, so nothing here
derives a value.
"""

import io
import json
from unittest.mock import patch

from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from boards.models import Board, Card, CardActivity
from boards.tests.conftest import (
    _make_board, _make_card, _make_column, _make_membership, _make_swimlane, _make_user,
)
from boards.views.card_query import CardQuerySerializer
from mcp_server.tools import _serialize_card

ET = CardActivity.EventType


class _NextActionBase(TestCase):
    def setUp(self):
        self.owner = _make_user("na_owner")
        self.board = _make_board(self.owner)
        self.col = _make_column(self.board, name="Doing")
        self.lane = _make_swimlane(self.board)
        self.card = _make_card(self.col, self.lane, title="Ship it")
        self.client = APIClient()
        self.client.force_authenticate(self.owner)
        patcher = patch("boards.broadcast.broadcast_board_event")
        self.broadcast = patcher.start()
        self.addCleanup(patcher.stop)

    def _patch(self, body, client=None):
        return (client or self.client).patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/", body, format="json",
        )


class NextActionWriteTests(_NextActionBase):

    def test_new_card_defaults_to_empty(self):
        self.assertEqual(self.card.next_action, "")
        resp = self.client.get(f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/")
        self.assertEqual(resp.data["next_action"], "")

    def test_patch_sets_value_and_records_history(self):
        resp = self._patch({"next_action": "Call the vendor"})
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.data)
        self.assertEqual(resp.data["next_action"], "Call the vendor")
        self.card.refresh_from_db()
        self.assertEqual(self.card.next_action, "Call the vendor")
        act = CardActivity.objects.get(card=self.card, event_type=ET.NEXT_ACTION_CHANGE)
        self.assertEqual((act.from_value, act.to_value, act.actor), ("", "Call the vendor", self.owner))

    def test_clearing_records_old_value(self):
        self._patch({"next_action": "Call the vendor"})
        self._patch({"next_action": ""})
        rows = CardActivity.objects.filter(card=self.card, event_type=ET.NEXT_ACTION_CHANGE).order_by("pk")
        self.assertEqual([(r.from_value, r.to_value) for r in rows], [("", "Call the vendor"), ("Call the vendor", "")])

    def test_unchanged_value_and_other_fields_record_nothing(self):
        self._patch({"next_action": "Same"})
        self._patch({"next_action": "Same"})
        self._patch({"title": "Renamed"})
        self.assertEqual(CardActivity.objects.filter(event_type=ET.NEXT_ACTION_CHANGE).count(), 1)

    def test_over_200_characters_is_rejected(self):
        resp = self._patch({"next_action": "x" * 201})
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("next_action", resp.data)
        self.assertEqual(self._patch({"next_action": "x" * 200}).status_code, status.HTTP_200_OK)

    def test_event_type_fits_the_column(self):
        self.assertLessEqual(len(ET.NEXT_ACTION_CHANGE.value), 30)


class NextActionRbacTests(_NextActionBase):

    def _client_for(self, role):
        user = _make_user(f"na_{role}")
        _make_membership(self.board, user, role=role)
        client = APIClient()
        client.force_authenticate(user)
        return client

    def test_viewer_cannot_write(self):
        resp = self._patch({"next_action": "Sneaky"}, client=self._client_for("viewer"))
        self.assertEqual(resp.status_code, status.HTTP_403_FORBIDDEN)
        self.card.refresh_from_db()
        self.assertEqual(self.card.next_action, "")

    def test_non_member_cannot_write(self):
        stranger = APIClient()
        stranger.force_authenticate(_make_user("na_stranger"))
        resp = self._patch({"next_action": "Sneaky"}, client=stranger)
        self.assertEqual(resp.status_code, status.HTTP_404_NOT_FOUND)
        self.card.refresh_from_db()
        self.assertEqual(self.card.next_action, "")


    def test_member_cannot_write_on_a_card_they_did_not_create(self):
        # The ownership rule (_require_own_content) applies as for the title.
        resp = self._patch({"next_action": "Sneaky"}, client=self._client_for("member"))
        self.assertEqual(resp.status_code, status.HTTP_403_FORBIDDEN)
        self.card.refresh_from_db()
        self.assertEqual(self.card.next_action, "")

    def test_member_can_write_on_their_own_card(self):
        client = self._client_for("member")
        self.card.created_by = client.handler._force_user
        self.card.save(update_fields=["created_by"])
        self.assertEqual(self._patch({"next_action": "Mine"}, client=client).status_code, status.HTTP_200_OK)


class NextActionBroadcastTests(_NextActionBase):

    def test_change_broadcasts_card_updated_after_commit(self):
        with self.captureOnCommitCallbacks(execute=False) as callbacks:
            resp = self._patch({"next_action": "Review the draft"})
            self.assertEqual(resp.status_code, 200)
            self.broadcast.assert_not_called()
        for cb in callbacks:
            cb()
        events = [c.args[1] for c in self.broadcast.call_args_list]
        self.assertIn("card.updated", events)
        payload = next(c.args[2] for c in self.broadcast.call_args_list if c.args[1] == "card.updated")
        self.assertEqual(payload["next_action"], "Review the draft")


class NextActionTransportParityTests(_NextActionBase):

    def test_query_serializer_carries_the_field(self):
        self.assertIn("next_action", CardQuerySerializer.Meta.fields)

    def test_not_on_the_public_share_payload(self):
        from boards.serializers import PublicCardSerializer  # noqa: PLC0415
        self.assertNotIn("next_action", PublicCardSerializer.Meta.fields)

    def test_mcp_card_shape_carries_the_field(self):
        Card.objects.filter(pk=self.card.pk).update(next_action="Plan it")
        card = Card.objects.select_related("column", "swimlane", "assignee").get(pk=self.card.pk)
        self.assertEqual(_serialize_card(card)["next_action"], "Plan it")

    def test_export_import_round_trip(self):
        self._patch({"next_action": "Book the room"})
        resp = self.client.get(f"/api/v1/boards/{self.board.id}/export/?format=json")
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        data = json.loads(resp.content)
        self.assertEqual(data["cards"][0]["next_action"], "Book the room")
        f = io.BytesIO(json.dumps(data).encode())
        f.name = "board.json"
        resp = self.client.post("/api/v1/boards/import/", {"file": f}, format="multipart")
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, getattr(resp, "data", resp.content))
        imported = Board.objects.get(pk=resp.data["id"])
        self.assertEqual(Card.objects.get(board=imported).next_action, "Book the room")

    def test_import_without_the_key_defaults_to_empty(self):
        resp = self.client.get(f"/api/v1/boards/{self.board.id}/export/?format=json")
        data = json.loads(resp.content)
        del data["cards"][0]["next_action"]
        f = io.BytesIO(json.dumps(data).encode())
        f.name = "board.json"
        resp = self.client.post("/api/v1/boards/import/", {"file": f}, format="multipart")
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, getattr(resp, "data", resp.content))
        self.assertEqual(Card.objects.get(board_id=resp.data["id"]).next_action, "")

    def test_import_rejects_an_over_long_value(self):
        resp = self.client.get(f"/api/v1/boards/{self.board.id}/export/?format=json")
        data = json.loads(resp.content)
        data["cards"][0]["next_action"] = "x" * 201
        f = io.BytesIO(json.dumps(data).encode())
        f.name = "board.json"
        resp = self.client.post("/api/v1/boards/import/", {"file": f}, format="multipart")
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)

    def _import_with(self, value):
        resp = self.client.get(f"/api/v1/boards/{self.board.id}/export/?format=json")
        data = json.loads(resp.content)
        data["cards"][0]["next_action"] = value
        f = io.BytesIO(json.dumps(data).encode())
        f.name = "board.json"
        return self.client.post("/api/v1/boards/import/", {"file": f}, format="multipart")

    def test_import_coerces_a_number_to_its_text(self):
        resp = self._import_with(5)
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, getattr(resp, "data", resp.content))
        self.assertEqual(Card.objects.get(board_id=resp.data["id"]).next_action, "5")

    def test_import_rejects_a_list_or_object_value(self):
        for value in (["a"], {"a": 1}):
            resp = self._import_with(value)
            self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST, value)
