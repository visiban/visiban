"""History names the column on an override (#2571, item 5).

``CardActivity.column_name`` is set on the ``override_used`` row from the same
column the ``CardOverride`` rows snapshot, so History can say "Moved this to
Proposal anyway". It is a column on the activity, not a read-time join to
``CardOverride``: the activity row carries no key to its override rows. It is
exposed additively on the activities endpoint, the timeline (``data`` of
``override_used`` entries only) and MCP, carried by JSON export, and restored
by import on ``override_used`` rows only. Every absent input (a legacy row, a
non-override row, a file without the key) yields null, never a guessed column.
"""
import io
import json
from unittest.mock import patch

from django.test import TestCase
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import (
    Board, BoardMembership, Card, CardActivity, CardOverride, Column, Swimlane,
)
from mcp_server.tools import _serialize_activity

PATCH_BROADCAST = "boards.broadcast.broadcast_board_event"
R = BoardMembership.Role
ET = CardActivity.EventType


@patch(PATCH_BROADCAST)
class OverrideColumnNameTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create_user(username="cn_admin", password="pass")
        self.board = Board.objects.create(name="CN", owner=self.admin)
        BoardMembership.objects.create(board=self.board, user=self.admin, role=R.ADMIN)
        self.src = Column.objects.create(board=self.board, name="Lead", position=0, allow_card_creation=True)
        self.dst = Column.objects.create(
            board=self.board, name="Proposal", position=1, wip_limit=1, allow_card_creation=True,
        )
        self.lane = Swimlane.objects.create(board=self.board, name="Lane", position=0)
        Card.objects.create(
            board=self.board, column=self.dst, swimlane=self.lane, title="Filler",
            created_by=self.admin, position=0,
        )
        self.card = Card.objects.create(
            board=self.board, column=self.src, swimlane=self.lane, title="Mine",
            created_by=self.admin, position=0,
        )
        self.base = f"/api/v1/boards/{self.board.pk}/cards/{self.card.pk}"
        self.client_ = APIClient()
        self.client_.force_authenticate(self.admin)

    def _move(self):
        body = {"column_id": self.dst.pk, "swimlane_id": self.lane.pk, "position": 0}
        r = self.client_.post(f"{self.base}/move/?force=true", body, format="json")
        self.assertEqual(r.status_code, 200, r.content)

    def _override_row(self):
        return CardActivity.objects.get(card=self.card, event_type=ET.OVERRIDE_USED)

    def test_override_records_the_destination_column(self, _):
        self._move()
        act = self._override_row()
        self.assertEqual(act.column_name, "Proposal")
        self.assertEqual(act.column_name, CardOverride.objects.get().column_name)

    def test_snapshot_survives_a_column_rename(self, _):
        self._move()
        Column.objects.filter(pk=self.dst.pk).update(name="Renamed")
        self.assertEqual(self._override_row().column_name, "Proposal")

    def test_timeline_carries_it_on_override_entries_only(self, _):
        self._move()
        CardActivity.objects.create(card=self.card, event_type=ET.PRIORITY_CHANGE, from_value="low", to_value="high")
        r = self.client_.get(f"{self.base}/timeline/")
        self.assertEqual(r.status_code, 200)
        data = {e["event_type"]: e["data"] for e in r.json()["results"]}
        self.assertEqual(data["override_used"]["column_name"], "Proposal")
        self.assertNotIn("column_name", data["priority_change"])

    def test_legacy_override_row_reads_null(self, _):
        # A row written before #2571 has no column to show.
        CardActivity.objects.create(
            card=self.card, event_type=ET.OVERRIDE_USED, from_value="admin", to_value="wip", actor=self.admin,
        )
        r = self.client_.get(f"{self.base}/timeline/")
        entry = next(e for e in r.json()["results"] if e["event_type"] == "override_used")
        self.assertIsNone(entry["data"]["column_name"])

    def test_activities_endpoint_and_mcp_expose_it(self, _):
        self._move()
        CardActivity.objects.create(card=self.card, event_type=ET.PRIORITY_CHANGE, from_value="low", to_value="high")
        r = self.client_.get(f"{self.base}/activities/")
        by_type = {a["event_type"]: a for a in r.json()}
        self.assertEqual(by_type["override_used"]["column_name"], "Proposal")
        self.assertIsNone(by_type["priority_change"]["column_name"])
        self.assertEqual(_serialize_activity(self._override_row())["column_name"], "Proposal")

    # -- export / import ------------------------------------------------------

    def _export(self):
        r = self.client_.get(f"/api/v1/boards/{self.board.pk}/export/?format=json")
        return json.loads(b"".join(r.streaming_content) if r.streaming else r.content)

    def _import(self, body):
        f = io.BytesIO(json.dumps(body).encode())
        f.name = "board.json"
        return self.client_.post("/api/v1/boards/import/", {"file": f}, format="multipart")

    def test_export_carries_it_and_import_restores_it_on_override_rows_only(self, _):
        self._move()
        CardActivity.objects.create(card=self.card, event_type=ET.PRIORITY_CHANGE, from_value="low", to_value="high")
        body = self._export()
        acts = next(c for c in body["cards"] if c["title"] == "Mine")["activities"]
        by_type = {a["event_type"]: a for a in acts}
        self.assertEqual(by_type["override_used"]["column_name"], "Proposal")
        self.assertIsNone(by_type["priority_change"]["column_name"])
        # A file cannot park a column name on a row History never shows it on.
        by_type["priority_change"]["column_name"] = "Planted"
        r = self._import(body)
        self.assertEqual(r.status_code, 201, r.content)
        new = CardActivity.objects.filter(card__board_id=r.data["id"])
        self.assertEqual(new.get(event_type=ET.OVERRIDE_USED).column_name, "Proposal")
        self.assertIsNone(new.get(event_type=ET.PRIORITY_CHANGE).column_name)

    def test_import_without_the_key_reads_null(self, _):
        self._move()
        body = self._export()
        for c in body["cards"]:
            for a in c["activities"]:
                a.pop("column_name", None)
        r = self._import(body)
        self.assertEqual(r.status_code, 201, r.content)
        act = CardActivity.objects.get(card__board_id=r.data["id"], event_type=ET.OVERRIDE_USED)
        self.assertIsNone(act.column_name)

    def test_import_refuses_a_non_string_or_overlong_name(self, _):
        self._move()
        for bad in (5, "x" * 256):
            with self.subTest(value=bad):
                body = self._export()
                acts = next(c for c in body["cards"] if c["title"] == "Mine")["activities"]
                next(a for a in acts if a["event_type"] == "override_used")["column_name"] = bad
                self.assertEqual(self._import(body).status_code, 400)
