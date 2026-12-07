"""A saved sort may record ``sort_field: null`` on the board-order event (#2886).

The client sends null when the primary or "then by" sort key is an admin-only lane
field; Activity then reads "sorted by a field". A string is recorded as before, and
a malformed value is still a 400. Webhook deliveries read the stored ``BoardEvent``
row, so asserting the stored payload covers them too.
"""
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.exceptions import ValidationError
from rest_framework.test import APIClient

from boards.models import Board, BoardEvent, BoardMembership, Swimlane
from boards.services.board_order import parse_board_order

User = get_user_model()


class SortFieldNullTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create_user("admin2886", "a2886@example.com", "pw", display_name="Jordan Diaz")
        self.board = Board.objects.create(name="B", owner=self.admin)
        BoardMembership.objects.create(board=self.board, user=self.admin, role="admin")
        self.lanes = [Swimlane.objects.create(board=self.board, name=n, position=i) for i, n in enumerate("ABC")]
        self.ids = [lane.id for lane in self.lanes]
        self.url = f"/api/v1/boards/{self.board.pk}/swimlanes/reorder/"
        self.client = APIClient()
        self.client.force_authenticate(self.admin)

    def _post(self, body):
        with patch("boards.broadcast.broadcast_board_event") as bcast:
            with self.captureOnCommitCallbacks(execute=True):
                resp = self.client.post(self.url, body, format="json")
        return resp, bcast

    def _positions(self):
        return list(Swimlane.objects.filter(board=self.board).order_by("position", "id").values_list("id", flat=True))

    def _stored_meta(self):
        return BoardEvent.objects.get(board_id=self.board.pk, event="swimlane.reordered").data["board_order"]

    def test_null_sort_field_is_saved_and_recorded_as_null(self):
        new = list(reversed(self.ids))
        resp, bcast = self._post({
            "order": new, "expected_order": self.ids,
            "board_order": {"reason": "sort", "sort_field": None, "card_filters": []},
        })
        self.assertEqual(resp.status_code, 200)
        # The order itself is saved exactly as sent.
        self.assertEqual(self._positions(), new)
        meta = self._stored_meta()
        self.assertIsNone(meta["sort_field"])
        self.assertEqual((meta["reason"], meta["card_filters"], meta["lanes_moved"]), ("sort", [], 2))
        self.assertEqual(bcast.call_count, 1)
        sent = bcast.call_args.args[2]["board_order"]
        self.assertIn("sort_field", sent)
        self.assertIsNone(sent["sort_field"])

    def test_string_sort_field_is_recorded_as_before(self):
        resp, bcast = self._post({
            "order": list(reversed(self.ids)),
            "board_order": {"reason": "sort", "sort_field": "  Priority ", "card_filters": ["Label: Renewal"]},
        })
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(self._stored_meta()["sort_field"], "Priority")
        self.assertEqual(bcast.call_args.args[2]["board_order"]["sort_field"], "Priority")

    def test_absent_or_malformed_sort_field_is_400_and_changes_nothing(self):
        bad = [
            {"reason": "sort"},
            {"reason": "sort", "card_filters": []},
            {"reason": "sort", "sort_field": ""},
            {"reason": "sort", "sort_field": "   "},
            {"reason": "sort", "sort_field": 7},
            {"reason": "sort", "sort_field": ["Priority"]},
            {"reason": "sort", "sort_field": "x" * 201},
            {"reason": "sort", "sort_field": "Pri\x00ority"},
            # A null sort_field does not loosen the card_filters checks.
            {"reason": "sort", "sort_field": None, "card_filters": [None]},
        ]
        for board_order in bad:
            with self.subTest(board_order=board_order):
                resp, bcast = self._post({"order": list(reversed(self.ids)), "board_order": board_order})
                self.assertEqual(resp.status_code, 400)
                self.assertEqual(self._positions(), self.ids)
                bcast.assert_not_called()
        self.assertFalse(BoardEvent.objects.filter(board_id=self.board.pk, event="swimlane.reordered").exists())

    def test_member_sending_null_is_still_refused(self):
        member = User.objects.create_user("member2886", "m2886@example.com", "pw")
        BoardMembership.objects.create(board=self.board, user=member, role="member")
        self.client.force_authenticate(member)
        resp, bcast = self._post({
            "order": list(reversed(self.ids)),
            "board_order": {"reason": "sort", "sort_field": None, "card_filters": []},
        })
        self.assertEqual(resp.status_code, 403)
        self.assertEqual(self._positions(), self.ids)
        bcast.assert_not_called()


class ParseBoardOrderNullTests(TestCase):
    def test_null_is_kept_for_sort(self):
        self.assertEqual(
            parse_board_order({"board_order": {"reason": "sort", "sort_field": None}}),
            {"reason": "sort", "sort_field": None, "card_filters": []},
        )

    def test_absent_key_is_refused_for_sort(self):
        with self.assertRaises(ValidationError):
            parse_board_order({"board_order": {"reason": "sort"}})

    def test_other_reasons_ignore_sort_field(self):
        for reason in ("undo", "restore", "manual"):
            with self.subTest(reason=reason):
                self.assertIsNone(parse_board_order({"board_order": {"reason": reason, "sort_field": "Name"}})["sort_field"])
