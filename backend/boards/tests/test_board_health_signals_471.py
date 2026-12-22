"""Board list signals for Home (#471): per-stage WIP limits and last activity."""

import json
from datetime import timedelta

from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from rest_framework.test import APIClient

from boards.models import Board, Card, Column
from boards.serializers import BoardSerializer
from boards.services.board_events import system_board_payload
from boards.tests.conftest import _make_board, _make_user
from boards.tests.test_board_stage_counts_2483 import _board


class _ListTests(TestCase):
    def setUp(self):
        self.owner = _make_user("signals_owner")
        self.client = APIClient()
        self.client.force_authenticate(self.owner)

    def _row(self, board):
        resp = self.client.get("/api/v1/boards/")
        self.assertEqual(resp.status_code, 200)
        return next(b for b in resp.json()["results"] if b["id"] == board.id)


class StageWipLimitTests(_ListTests):
    def test_each_stage_carries_its_stored_limit_and_live_count(self):
        """0 is sent as stored; clients read it as no limit. Archived cards never count toward one."""
        board, cols = _board(self.owner, "B", [("Over", 3, 5), ("Zero", 1, 0), ("None", 1, 0)])
        Column.objects.filter(pk=cols[0].pk).update(wip_limit=2)
        Column.objects.filter(pk=cols[1].pk).update(wip_limit=0)
        self.assertEqual(
            [(s["name"], s["card_count"], s["wip_limit"]) for s in self._row(board)["stage_counts"]],
            [("Over", 3, 2), ("Zero", 1, 0), ("None", 1, None)],
        )


class LastActivityTests(_ListTests):
    def setUp(self):
        super().setUp()
        self.board, (self.col,) = _board(self.owner, "Active", [("Todo", 2, 0)])
        self.old = timezone.now() - timedelta(days=9)
        Board.objects.filter(pk=self.board.pk).update(updated_at=self.old)
        Card.objects.filter(board=self.board).update(updated_at=self.old - timedelta(days=1))

    def _activity(self, board=None):
        return parse_datetime(self._row(board or self.board)["last_activity_at"])

    def test_a_card_write_moves_activity_and_not_updated_at(self):
        """The premise: card writes leave Board.updated_at alone, so it cannot say when a board was last active."""
        self.assertEqual(self._activity(), self.old)
        card = Card.objects.filter(board=self.board).first()
        before = timezone.now()
        resp = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{card.id}/", {"title": "Edited"}, format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        row = self._row(self.board)
        self.assertEqual(parse_datetime(row["updated_at"]), self.old)
        self.assertGreaterEqual(parse_datetime(row["last_activity_at"]), before)

    def test_a_board_edit_newer_than_every_card_wins(self):
        now = timezone.now()
        Board.objects.filter(pk=self.board.pk).update(updated_at=now)
        self.assertEqual(self._activity(), now)

    def test_archived_cards_do_not_count(self):
        card = Card.objects.filter(board=self.board).first()
        Card.objects.filter(pk=card.pk).update(updated_at=timezone.now(), archived_at=timezone.now())
        self.assertEqual(self._activity(), self.old)

    def test_a_board_with_no_cards_reads_its_own_edit(self):
        empty = _make_board(self.owner, name="Empty")
        Card.objects.filter(board=empty).delete()
        row = self._row(empty)
        self.assertEqual(row["last_activity_at"], row["updated_at"])

    def test_an_unannotated_render_agrees_with_the_list(self):
        newest = timezone.now()
        Card.objects.filter(pk=Card.objects.filter(board=self.board).first().pk).update(updated_at=newest)
        data = BoardSerializer(Board.objects.get(pk=self.board.pk), context={}).data
        self.assertEqual(data["last_activity_at"], self._row(self.board)["last_activity_at"])

    def test_the_broadcast_payload_matches_the_list_and_is_plain_json(self):
        payload = system_board_payload(self.board.pk)
        json.dumps(payload)  # a raw datetime would raise here, as in the channel layer
        row = self._row(self.board)
        for field in ("last_activity_at", "stage_counts"):
            self.assertEqual(json.loads(json.dumps(payload[field])), row[field])

    def test_list_query_count_is_flat(self):
        def count():
            with CaptureQueriesContext(connection) as ctx:
                self.assertEqual(self.client.get("/api/v1/boards/").status_code, 200)
            return len(ctx)

        one = count()
        for i in range(5):
            _board(self.owner, f"More {i}", [("Todo", 2, 1), ("Done", 1, 0)])
        self.assertEqual(count(), one)
