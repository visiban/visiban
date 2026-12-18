"""A column ``wip_limit`` of 0 means no limit, the same as null (#3245).

Owner ruling (2026-12-18, on the issue): 0 is "no limit". Before, the board
header, the column tooltip and the card Children tab read it that way while the
server (``services.cards``, ``is not None``) enforced it as a column that
accepts nothing, so a Move list could offer a column the server then refused.

Now:

- enforcement never applies a stored 0, in soft or hard mode, on move, create
  and restore (``active_wip_limit``); a stored 0 can still exist on rows saved
  before this, or written by an older pod during a deploy;
- a REST write (create or PATCH) of 0 or below is stored as null, and so is a
  JSON import's;
- switching weight limits to card counts gives a 0 column a proposed WIP limit,
  as it does a null one.
"""
import io
import json
from unittest.mock import patch

from django.core.cache import cache
from django.test import SimpleTestCase, TestCase
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import Board, BoardMembership, Card, Column, Swimlane
from boards.services.cards import active_wip_limit
from boards.tests.conftest import _make_board


class ActiveWipLimitTests(SimpleTestCase):
    def test_zero_below_zero_and_null_are_no_limit(self):
        for value in (None, 0, -1):
            self.assertIsNone(active_wip_limit(value), value)

    def test_a_positive_limit_is_itself(self):
        self.assertEqual(active_wip_limit(1), 1)
        self.assertEqual(active_wip_limit(7), 7)


class ZeroLimitEnforcementTests(TestCase):
    def setUp(self):
        self._bc = patch("boards.broadcast.broadcast_board_event")
        self._bc.start()
        self.addCleanup(self._bc.stop)
        self.admin = User.objects.create_user(username="adm3245", password="x")
        self.member = User.objects.create_user(username="mem3245", password="x")
        self.board = _make_board(self.admin, enforce_wip_limits=True)
        BoardMembership.objects.create(board=self.board, user=self.member, role=BoardMembership.Role.MEMBER)
        self.src = Column.objects.create(board=self.board, name="Backlog", position=0, allow_card_creation=True)
        self.zero = Column.objects.create(board=self.board, name="Doing", position=1, allow_card_creation=True)
        # A row saved before #3245 (the serializer now stores null): written past it.
        Column.objects.filter(pk=self.zero.pk).update(wip_limit=0)
        self.lane = Swimlane.objects.create(board=self.board, name="Team", position=0)
        Card.objects.create(board=self.board, column=self.zero, swimlane=self.lane, title="Already here")
        self.card = Card.objects.create(board=self.board, column=self.src, swimlane=self.lane, title="Mover")
        self.client = APIClient()
        self.client.force_authenticate(self.member)

    def _move(self):
        return self.client.post(
            f"/api/v1/boards/{self.board.pk}/cards/{self.card.pk}/move/",
            {"column_id": self.zero.pk, "swimlane_id": self.lane.pk, "position": 0}, format="json",
        )

    def test_move_into_a_zero_limit_column_succeeds_under_soft_enforcement(self):
        r = self._move()
        self.assertEqual(r.status_code, 200, r.content)
        self.card.refresh_from_db()
        self.assertEqual(self.card.column_id, self.zero.pk)

    def test_move_into_a_zero_limit_column_succeeds_under_hard_enforcement(self):
        Board.objects.filter(pk=self.board.pk).update(enforce_wip_hard=True)
        r = self._move()
        self.assertEqual(r.status_code, 200, r.content)

    def test_create_and_restore_in_a_zero_limit_column_succeed(self):
        Board.objects.filter(pk=self.board.pk).update(enforce_wip_hard=True)
        r = self.client.post(
            f"/api/v1/boards/{self.board.pk}/cards/",
            {"title": "New", "column": self.zero.pk, "swimlane": self.lane.pk}, format="json",
        )
        self.assertEqual(r.status_code, 201, r.content)
        archived = Card.objects.create(board=self.board, column=self.zero, swimlane=self.lane, title="Old")
        Card.objects.filter(pk=archived.pk).update(archived_at=archived.created_at)
        self.client.force_authenticate(self.admin)
        r = self.client.post(f"/api/v1/boards/{self.board.pk}/cards/{archived.pk}/unarchive/")
        self.assertLess(r.status_code, 300, r.content)

    def test_a_limit_of_one_is_still_enforced(self):
        # Positive control: the same column at a real limit refuses the move.
        Column.objects.filter(pk=self.zero.pk).update(wip_limit=1)
        r = self._move()
        self.assertEqual(r.status_code, 409, r.content)
        self.assertEqual(r.json()["code"], "wip_limit_exceeded")


class ZeroLimitWriteTests(TestCase):
    def setUp(self):
        self._bc = patch("boards.broadcast.broadcast_board_event")
        self._bc.start()
        self.addCleanup(self._bc.stop)
        self.admin = User.objects.create_user(username="w3245", password="x")
        self.board = _make_board(self.admin)
        self.column = Column.objects.create(board=self.board, name="Doing", position=0, wip_limit=4)
        self.client = APIClient()
        self.client.force_authenticate(self.admin)

    def test_patch_of_zero_or_below_stores_null(self):
        url = f"/api/v1/boards/{self.board.pk}/columns/{self.column.pk}/"
        for value in (0, -3):
            Column.objects.filter(pk=self.column.pk).update(wip_limit=4)
            r = self.client.patch(url, {"wip_limit": value}, format="json")
            self.assertEqual(r.status_code, 200, r.content)
            self.assertIsNone(r.json()["wip_limit"], value)
            self.column.refresh_from_db()
            self.assertIsNone(self.column.wip_limit, value)

    def test_patch_of_a_positive_limit_and_null_are_kept(self):
        url = f"/api/v1/boards/{self.board.pk}/columns/{self.column.pk}/"
        self.assertEqual(self.client.patch(url, {"wip_limit": 2}, format="json").json()["wip_limit"], 2)
        self.assertIsNone(self.client.patch(url, {"wip_limit": None}, format="json").json()["wip_limit"])

    def test_create_with_zero_stores_null(self):
        r = self.client.post(
            f"/api/v1/boards/{self.board.pk}/columns/", {"name": "Review", "wip_limit": 0}, format="json",
        )
        self.assertEqual(r.status_code, 201, r.content)
        self.assertIsNone(Column.objects.get(pk=r.json()["id"]).wip_limit)

    def test_json_import_stores_zero_as_null_and_keeps_a_real_limit(self):
        cache.clear()  # the import throttle
        data = {
            "name": "Imported", "swimlanes": [{"name": "s"}], "cards": [],
            "columns": [{"name": "Zero", "wip_limit": 0}, {"name": "Five", "wip_limit": 5}],
        }
        f = io.BytesIO(json.dumps(data).encode("utf-8"))
        f.name = "board.json"
        r = self.client.post("/api/v1/boards/import/", {"file": f}, format="multipart")
        self.assertEqual(r.status_code, 201, r.content[:500])
        cols = dict(Column.objects.filter(board_id=r.json()["id"]).values_list("name", "wip_limit"))
        self.assertEqual(cols, {"Zero": None, "Five": 5})


class ZeroLimitWeightSwitchTests(TestCase):
    def test_a_zero_column_gets_a_proposed_card_count_like_a_null_one(self):
        from boards.services.weight_limits import proposals

        owner = User.objects.create_user(username="ws3245", password="x")
        board = _make_board(owner, enforce_weight_limits=True)
        col = Column.objects.create(board=board, name="Doing", position=0, weight_limit=6)
        Column.objects.filter(pk=col.pk).update(wip_limit=0)
        col.refresh_from_db()
        (p,) = proposals(board, columns=[col], lanes=[])
        self.assertFalse(p.has_wip_limit)
