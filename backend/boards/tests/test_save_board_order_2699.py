""""Save as board order" on the swimlane reorder endpoint (#2699).

The save reuses ``POST /swimlanes/reorder/`` with two optional fields:
``expected_order`` (refuse with 409 when the board order changed since the
preview) and ``board_order`` (why it changed, recorded on the event).
"""
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIClient

from boards.models import Board, BoardEvent, BoardMembership, Swimlane

User = get_user_model()


class SaveBoardOrderTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create_user("admin2699", "a2699@example.com", "pw", display_name="Jordan Diaz")
        self.other_admin = User.objects.create_user("other2699", "o2699@example.com", "pw", display_name="Dana Okafor")
        self.member = User.objects.create_user("member2699", "m2699@example.com", "pw")
        self.outsider = User.objects.create_user("out2699", "x2699@example.com", "pw")
        self.board = Board.objects.create(name="B", owner=self.admin)
        BoardMembership.objects.create(board=self.board, user=self.admin, role="admin")
        BoardMembership.objects.create(board=self.board, user=self.other_admin, role="admin")
        BoardMembership.objects.create(board=self.board, user=self.member, role="member")
        self.lanes = [Swimlane.objects.create(board=self.board, name=n, position=i) for i, n in enumerate("ABCD")]
        self.ids = [lane.id for lane in self.lanes]
        self.url = f"/api/v1/boards/{self.board.pk}/swimlanes/reorder/"
        self.client = APIClient()

    def _post(self, user, body):
        self.client.force_authenticate(user)
        with patch("boards.broadcast.broadcast_board_event") as bcast:
            with self.captureOnCommitCallbacks(execute=True):
                resp = self.client.post(self.url, body, format="json")
        return resp, bcast

    def _positions(self):
        return list(Swimlane.objects.filter(board=self.board).order_by("position", "id").values_list("id", flat=True))

    def test_save_writes_all_positions_in_one_event_and_one_broadcast(self):
        new = list(reversed(self.ids))
        resp, bcast = self._post(self.admin, {
            "order": new, "expected_order": self.ids,
            "board_order": {"reason": "sort", "sort_field": "Card count", "card_filters": ["Label: Renewal"]},
        })
        self.assertEqual(resp.status_code, 200)
        # The response shape is unchanged: the reordered list.
        self.assertEqual([s["id"] for s in resp.json()], new)
        self.assertEqual(self._positions(), new)
        self.assertEqual(bcast.call_count, 1)
        events = BoardEvent.objects.filter(board_id=self.board.pk, event="swimlane.reordered")
        self.assertEqual(events.count(), 1)
        meta = events.get().data["board_order"]
        self.assertEqual(meta, {
            "reason": "sort", "sort_field": "Card count", "card_filters": ["Label: Renewal"],
            "lanes_moved": 4, "previous_order": self.ids, "actor_name": "Jordan Diaz",
            "actor_id": self.admin.pk,
        })
        self.assertEqual(bcast.call_args.args[2]["board_order"]["lanes_moved"], 4)

    def test_plain_reorder_payload_is_unchanged(self):
        new = [self.ids[1], self.ids[0], *self.ids[2:]]
        resp, _ = self._post(self.admin, {"order": new})
        self.assertEqual(resp.status_code, 200)
        data = BoardEvent.objects.get(board_id=self.board.pk, event="swimlane.reordered").data
        self.assertEqual(set(data), {"swimlanes"})

    def test_conflict_refuses_writes_nothing_and_names_the_changer(self):
        # Dana reorders first; Jordan's preview was built from the old order.
        dana_order = [self.ids[3], *self.ids[:3]]
        self.assertEqual(self._post(self.other_admin, {"order": dana_order})[0].status_code, 200)
        resp, bcast = self._post(self.admin, {
            "order": list(reversed(self.ids)), "expected_order": self.ids,
            "board_order": {"reason": "sort", "sort_field": "Name"},
        })
        self.assertEqual(resp.status_code, 409)
        body = resp.json()
        self.assertEqual(body["code"], "board_order_changed")
        self.assertEqual(body["changed_by"], "Dana Okafor")
        self.assertEqual([s["id"] for s in body["swimlanes"]], dana_order)
        self.assertEqual(self._positions(), dana_order)
        bcast.assert_not_called()
        self.assertEqual(BoardEvent.objects.filter(board_id=self.board.pk, event="swimlane.reordered").count(), 1)

    def test_conflict_with_no_recorded_changer_says_null(self):
        Swimlane.objects.filter(pk=self.ids[0]).update(position=9)
        resp, _ = self._post(self.admin, {"order": self.ids, "expected_order": self.ids})
        self.assertEqual(resp.status_code, 409)
        self.assertIsNone(resp.json()["changed_by"])

    def test_matching_expected_order_saves(self):
        resp, _ = self._post(self.admin, {"order": list(reversed(self.ids)), "expected_order": self.ids})
        self.assertEqual(resp.status_code, 200)

    def test_undo_records_reason_without_sort_field(self):
        resp, _ = self._post(self.admin, {
            "order": list(reversed(self.ids)), "expected_order": self.ids,
            "board_order": {"reason": "undo"},
        })
        self.assertEqual(resp.status_code, 200)
        meta = BoardEvent.objects.get(board_id=self.board.pk).data["board_order"]
        self.assertEqual((meta["reason"], meta["sort_field"], meta["card_filters"]), ("undo", None, []))

    def test_manual_move_records_reason_and_lanes_moved(self):
        # #2701: a lane moved by hand writes the same event, so Activity can list it.
        new = [self.ids[1], self.ids[0], *self.ids[2:]]
        resp, _ = self._post(self.admin, {"order": new, "expected_order": self.ids, "board_order": {"reason": "manual"}})
        self.assertEqual(resp.status_code, 200)
        meta = BoardEvent.objects.get(board_id=self.board.pk).data["board_order"]
        self.assertEqual((meta["reason"], meta["sort_field"], meta["lanes_moved"]), ("manual", None, 2))
        self.assertEqual(meta["previous_order"], self.ids)

    def test_member_is_refused_and_nothing_is_written(self):
        resp, bcast = self._post(self.member, {
            "order": list(reversed(self.ids)), "expected_order": self.ids,
            "board_order": {"reason": "sort", "sort_field": "Name"},
        })
        self.assertEqual(resp.status_code, 403)
        self.assertEqual(self._positions(), self.ids)
        bcast.assert_not_called()

    def test_viewer_is_refused_and_nothing_is_written(self):
        viewer = User.objects.create_user("viewer2699", "v2699@example.com", "pw")
        BoardMembership.objects.create(board=self.board, user=viewer, role="viewer")
        resp, bcast = self._post(viewer, {
            "order": list(reversed(self.ids)), "expected_order": self.ids, "board_order": {"reason": "manual"},
        })
        self.assertEqual(resp.status_code, 403)
        self.assertEqual(self._positions(), self.ids)
        bcast.assert_not_called()
        self.assertFalse(BoardEvent.objects.filter(board_id=self.board.pk, event="swimlane.reordered").exists())

    def test_non_member_cannot_see_or_save_another_board(self):
        # IDOR: a user with no membership gets 404, never a conflict body
        # carrying that board's lanes.
        resp, _ = self._post(self.outsider, {"order": self.ids, "expected_order": [1]})
        self.assertEqual(resp.status_code, 404)
        self.assertNotIn("swimlanes", resp.content.decode())

    def test_absent_inputs_are_not_a_pass(self):
        # Absent order on a non-empty board is refused, with or without the new fields.
        resp, bcast = self._post(self.admin, {"board_order": {"reason": "sort", "sort_field": "Name"}})
        self.assertEqual(resp.status_code, 400)
        bcast.assert_not_called()
        # A member sending no optional fields is still refused by the admin check.
        resp, _ = self._post(self.member, {"order": self.ids})
        self.assertEqual(resp.status_code, 403)

    def test_bad_optional_fields_are_400_and_change_nothing(self):
        bad = [
            {"expected_order": "1,2"},
            {"expected_order": [1.5]},
            {"board_order": "sort"},
            {"board_order": {"reason": "nope"}},
            {"board_order": {"reason": "sort"}},
            {"board_order": {"reason": "sort", "sort_field": "x" * 201}},
            {"board_order": {"reason": "sort", "sort_field": "Name", "card_filters": ["a"] * 21}},
            {"board_order": {"reason": "sort", "sort_field": "Name", "card_filters": [3]}},
            {"board_order": {"reason": "sort", "sort_field": "Na\x00me"}},
            {"board_order": {"reason": "sort", "sort_field": "Name", "card_filters": ["Label: a\x00b"]}},
        ]
        for extra in bad:
            with self.subTest(extra=extra):
                resp, bcast = self._post(self.admin, {"order": list(reversed(self.ids)), **extra})
                self.assertEqual(resp.status_code, 400)
                self.assertEqual(self._positions(), self.ids)
                bcast.assert_not_called()


class BoardOrderHistoryReadTests(TestCase):
    """The Activity drawer reads saved board-order changes from the change feed (#2699).

    It reuses ``GET /boards/{id}/events/`` with the optional ``event`` filter,
    so the access rule is the feed's own: any board role reads, a non-member
    gets 404, and the filter only narrows rows the reader may already see.
    """

    def setUp(self):
        self.admin = User.objects.create_user("hadmin2699", "ha2699@example.com", "pw", display_name="Jordan Diaz")
        self.viewer = User.objects.create_user("hviewer2699", "hv2699@example.com", "pw")
        self.outsider = User.objects.create_user("hout2699", "hx2699@example.com", "pw")
        self.board = Board.objects.create(name="B", owner=self.admin)
        BoardMembership.objects.create(board=self.board, user=self.admin, role="admin")
        BoardMembership.objects.create(board=self.board, user=self.viewer, role="viewer")
        self.ids = [Swimlane.objects.create(board=self.board, name=n, position=i).id for i, n in enumerate("ABC")]
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        with patch("boards.broadcast.broadcast_board_event"), self.captureOnCommitCallbacks(execute=True):
            res = self.client.post(f"/api/v1/boards/{self.board.pk}/swimlanes/reorder/", {
                "order": list(reversed(self.ids)), "expected_order": self.ids,
                "board_order": {"reason": "sort", "sort_field": "Name"},
            }, format="json")
            self.assertEqual(res.status_code, 200)
        BoardEvent.objects.create(board_id=self.board.pk, event="card.created", data={"card": {}}, actor_id=self.admin.id)
        self.url = f"/api/v1/boards/{self.board.pk}/events/"

    def _get(self, user, query):
        self.client.force_authenticate(user)
        return self.client.get(self.url + query)

    def test_event_filter_returns_only_that_type_with_previous_order(self):
        resp = self._get(self.viewer, "?event=swimlane.reordered&limit=500")
        self.assertEqual(resp.status_code, 200)
        rows = resp.json()["results"]
        self.assertEqual([r["event"] for r in rows], ["swimlane.reordered"])
        self.assertEqual(rows[0]["data"]["board_order"]["previous_order"], self.ids)
        self.assertEqual(rows[0]["actor"]["display_name"], "Jordan Diaz")

    def test_without_the_filter_every_type_is_returned_as_before(self):
        events = [r["event"] for r in self._get(self.viewer, "").json()["results"]]
        self.assertIn("card.created", events)
        self.assertIn("swimlane.reordered", events)

    def test_several_types_comma_separated(self):
        rows = self._get(self.admin, "?event=swimlane.reordered,card.created").json()["results"]
        self.assertEqual({r["event"] for r in rows}, {"swimlane.reordered", "card.created"})

    def test_non_member_gets_404_with_the_filter(self):
        self.assertEqual(self._get(self.outsider, "?event=swimlane.reordered").status_code, 404)

    def test_invalid_filter_is_400(self):
        for bad in ("?event=DROP%20TABLE", "?event=swimlane", "?event=" + ",".join(["card.moved"] * 21)):
            resp = self._get(self.admin, bad)
            self.assertEqual(resp.status_code, 400, bad)
            self.assertEqual(resp.json()["code"], "invalid_query_param")

    def test_empty_filter_means_every_type(self):
        events = {r["event"] for r in self._get(self.admin, "?event=").json()["results"]}
        self.assertIn("card.created", events)
