"""A permitted board move is answered even when it ends the caller's own role (#3605)."""

from unittest.mock import patch

from django.contrib.auth import get_user_model
from rest_framework import status
from rest_framework.test import APITestCase

from boards.models import Board, BoardEvent, BoardFavorite, BoardMembership
from groups.models import Group, GroupMembership

User = get_user_model()


class BoardMoveResponseTest(APITestCase):
    def setUp(self):
        self.owner = User.objects.create_user("owner3605", password="pw")
        self.group_admin = User.objects.create_user("gadmin3605", password="pw")
        self.group = Group.objects.create(name="G3605", owner=self.owner)
        GroupMembership.objects.create(
            group=self.group, user=self.group_admin, role=GroupMembership.Role.ADMIN
        )
        self.board = Board.objects.create(name="Move me", owner=self.owner, group=self.group)
        BoardMembership.objects.create(board=self.board, user=self.owner, role=BoardMembership.Role.ADMIN)
        BoardFavorite.objects.create(board=self.board, user=self.group_admin)
        self.client.force_authenticate(self.group_admin)
        self.url = f"/api/v1/boards/{self.board.pk}/"

    def _assert_moved(self, send):
        before = self.client.get(self.url).data
        with (
            patch("boards.broadcast.broadcast_board_event") as board_event,
            patch("boards.views.boards._broadcast_board_group_change") as group_change,
            self.captureOnCommitCallbacks(execute=True),
        ):
            response = send()
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(set(response.data), set(before))
        self.assertIsNone(response.data["group"])
        self.assertIsNone(response.data["group_name"])
        self.assertIsNone(response.data["group_detail"])
        # The caller's own favorite, not anything about other people.
        self.assertTrue(response.data["is_starred"])
        self.board.refresh_from_db()
        self.assertIsNone(self.board.group_id)
        self.assertEqual(
            self.client.get(self.url).status_code, status.HTTP_404_NOT_FOUND
        )
        self.assertTrue(
            BoardEvent.objects.filter(board_id=self.board.pk, event="board.updated").exists()
        )
        board_event.assert_called()
        return group_change

    def test_move_group_action_answers_200(self):
        group_change = self._assert_moved(
            lambda: self.client.post(f"{self.url}move-group/", {"group_id": None}, format="json")
        )
        group_change.assert_called_once()

    def test_patch_group_answers_200(self):
        group_change = self._assert_moved(lambda: self.client.patch(self.url, {"group": None}, format="json"))
        group_change.assert_called_once()

    def test_put_group_answers_200(self):
        group_change = self._assert_moved(
            lambda: self.client.put(self.url, {"name": "Move me", "group": None}, format="json")
        )
        group_change.assert_called_once()
