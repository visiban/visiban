"""#3502: ``cards_can_have_children_blocked`` on ``GET /boards/{id}/full/``.

One bit, true exactly when the server would refuse to turn
``cards_can_have_children`` on. Both refusals are invisible in the rest of the
payload: archived child cards are left out of ``cards``, and another board's
default is that board's setting. Every case is checked against the real PATCH,
so the field cannot drift from the rule.
"""
import json
from unittest.mock import patch

from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from boards.models import Board, BoardMembership, CardParentLink
from boards.serializers import PublicBoardSerializer
from boards.services import card_links
from boards.tests.conftest import (
    _make_board, _make_card, _make_column, _make_membership, _make_swimlane, _make_user,
)

FIELD = "cards_can_have_children_blocked"
Role = BoardMembership.Role
SECRET = "Secret pipeline 3502-x"


class BlockedFieldTests(TestCase):
    def setUp(self):
        self.admin = _make_user("blk_admin")
        self.other_owner = _make_user("blk_other")
        self.board = _make_board(self.admin, "Delivery")
        _make_membership(self.board, self.admin, Role.ADMIN)
        self.col, self.lane = _make_column(self.board), _make_swimlane(self.board)
        # A parent board nobody on ``self.board`` can open.
        self.hidden = _make_board(self.other_owner, SECRET, cards_can_have_children=True)
        self.hcol, self.hlane = _make_column(self.hidden), _make_swimlane(self.hidden)
        self.url = f"/api/v1/boards/{self.board.pk}/"

    def _client(self, user):
        c = APIClient()
        c.force_authenticate(user)
        return c

    def _role_client(self, role):
        user = _make_user(f"blk_{role}")
        _make_membership(self.board, user, role)
        return self._client(user)

    def _full(self, client=None):
        r = (client or self._client(self.admin)).get(f"{self.url}full/")
        self.assertEqual(r.status_code, 200)
        return r.json()

    def _child(self, *, archived=False):
        child = _make_card(self.col, self.lane, title="Child")
        CardParentLink.objects.create(parent=_make_card(self.hcol, self.hlane, title="Up"), child=child)
        if archived:
            child.archived_at = timezone.now()
            child.save(update_fields=["archived_at"])
        return child

    def _patch_on(self):
        with patch("boards.broadcast.broadcast_board_event"):
            return self._client(self.admin).patch(self.url, {"cards_can_have_children": True}, format="json")

    def _assert_blocked_as_patch_says(self, blocked):
        self.assertIs(self._full()[FIELD], blocked)
        self.assertEqual(self._patch_on().status_code, 400 if blocked else 200)

    def test_a_board_with_no_links_is_not_blocked(self):
        self._assert_blocked_as_patch_says(False)

    def test_an_active_child_card_blocks(self):
        self._child()
        self._assert_blocked_as_patch_says(True)

    def test_only_archived_child_cards_block_and_the_cards_do_not_show_it(self):
        self._child(archived=True)
        self.assertEqual(self._full()["cards"], [])
        self._assert_blocked_as_patch_says(True)

    def test_another_boards_default_blocks_until_it_is_cleared(self):
        self.hidden.default_child_board = self.board
        self.hidden.save(update_fields=["default_child_board"])
        self.assertIs(self._full()[FIELD], True)
        self.assertEqual(self._patch_on().status_code, 400)
        Board.objects.filter(pk=self.hidden.pk).update(default_child_board=None)
        self._assert_blocked_as_patch_says(False)

    def test_a_board_that_is_already_on_is_not_blocked(self):
        _make_card(self.col, self.lane)
        Board.objects.filter(pk=self.board.pk).update(cards_can_have_children=True)
        self.assertIs(self._full()[FIELD], False)

    def test_every_role_reads_the_same_bit_and_nothing_about_the_other_board(self):
        Board.objects.filter(pk=self.hidden.pk).update(default_child_board=self.board)
        for role in (Role.VIEWER, Role.COLLABORATOR, Role.MEMBER):
            with self.subTest(role=role):
                body = self._full(self._role_client(role))
                self.assertIs(body[FIELD], True)
                text = json.dumps(body)
                self.assertNotIn(SECRET, text)
                self.assertNotIn(self.hidden.uid, text)

    def test_only_full_carries_it(self):
        client = self._client(self.admin)
        self.assertNotIn(FIELD, client.get(self.url).json())
        listed = client.get("/api/v1/boards/").json()
        self.assertNotIn(FIELD, (listed["results"] if isinstance(listed, dict) else listed)[0])
        self.assertNotIn(FIELD, PublicBoardSerializer(self.board).data)
        self.assertNotIn(FIELD, json.dumps(client.get(f"{self.url}export/?format=json").json()))
        with patch("boards.broadcast.broadcast_board_event") as send, self.captureOnCommitCallbacks(execute=True):
            self.assertEqual(client.patch(self.url, {"name": "Renamed"}, format="json").status_code, 200)
        self.assertTrue(send.called)
        self.assertNotIn(FIELD, str(send.call_args_list))

    def test_it_is_read_only(self):
        with patch("boards.broadcast.broadcast_board_event"):
            r = self._client(self.admin).patch(self.url, {FIELD: True}, format="json")
        self.assertNotIn(FIELD, r.json())
        self.assertIs(self._full()[FIELD], False)


class BlockedQueryCountTests(TestCase):
    def setUp(self):
        self.user = _make_user("blk_qc")
        self.board = _make_board(self.user, "QC")
        self.col, self.lane = _make_column(self.board), _make_swimlane(self.board)
        self.parents = _make_board(self.user, "QC up", cards_can_have_children=True)
        self.pcol, self.plane = _make_column(self.parents), _make_swimlane(self.parents)

    def _link(self, n):
        for i in range(n):
            CardParentLink.objects.create(
                parent=_make_card(self.pcol, self.plane, title=f"p{i}"),
                child=_make_card(self.col, self.lane, title=f"c{i}"),
            )

    def test_two_queries_when_allowed_one_when_blocked_by_cards_none_when_on(self):
        with self.assertNumQueries(2):
            self.assertFalse(card_links.turning_on_refused(self.board))
        for total in (1, 6):
            self._link(1 if total == 1 else 5)
            with self.subTest(child_cards=total), self.assertNumQueries(1):
                self.assertTrue(card_links.turning_on_refused(self.board))
        with self.assertNumQueries(0):
            self.assertFalse(card_links.turning_on_refused(self.parents))

    def test_full_adds_a_constant_two_queries_however_many_cards_there_are(self):
        client = APIClient()
        client.force_authenticate(self.user)

        def count():
            with CaptureQueriesContext(connection) as ctx:
                self.assertEqual(client.get(f"/api/v1/boards/{self.board.pk}/full/").status_code, 200)
            return len(ctx)

        _make_card(self.col, self.lane)
        count()  # warm the per-process caches
        few = count()
        with patch("boards.services.card_links.turning_on_refused", return_value=False):
            without = count()
        for i in range(10):
            _make_card(self.col, self.lane, title=f"more {i}")
        self.assertEqual((few - without, count()), (2, few))
