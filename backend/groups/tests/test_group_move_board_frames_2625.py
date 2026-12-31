"""Board-channel frames when a board moves group, a group is re-parented or deleted (#2625).

Pins today's documented behavior (``docs/api/websocket-events-access.md`` § Member events,
decision record ``group-membership-board-frames`` in
``docs/adr/0025-group-membership-board-frames.md``): each of these three writes changes the
effective roster that ``GET /api/v1/boards/{id}/full/`` returns for an open
board, and none of them sends a board-channel ``member.*`` frame about it.
The same reasoning as #1743 (option B) applies: the roster converges on the
client's next ``/full/`` read, not over the socket.

Each test asserts both halves, so it fails if a frame is ever added (update
the docs and the decision record with it) or if the roster stops changing
(then the documented stale state no longer exists):

- the board-channel events the write sends, by name;
- the roster before and after, read through ``/full/``.

Scoped to users who keep access to the board.
"""
from unittest.mock import patch

from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import Board
from groups.models import Group, GroupMembership


class _Base(TestCase):
    def setUp(self):
        self.owner = User.objects.create_user(username="owner_2625", password="pw")
        self.client = APIClient()
        self.client.force_authenticate(self.owner)

    def _group(self, name, parent=None):
        group = Group.objects.create(name=name, owner=self.owner, parent=parent)
        GroupMembership.objects.create(group=group, user=self.owner, role="admin")
        return group

    def _user(self, name):
        return User.objects.create_user(username=f"{name}_2625", password="pw")

    def _roster(self, board):
        resp = self.client.get(f"/api/v1/boards/{board.pk}/full/")
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        return {m["user"]["id"]: m["role"] for m in resp.json()["members"]}

    def _board_events(self, write):
        """Run ``write`` with its on_commit callbacks; return (response, board events)."""
        with patch("boards.broadcast.broadcast_board_event") as send:
            with self.captureOnCommitCallbacks(execute=True):
                resp = write()
        return resp, [(c.args[0], c.args[1]) for c in send.call_args_list]


class BoardMovedToAnotherGroupTests(_Base):
    def test_move_sends_board_updated_and_no_member_frame(self):
        old = self._group("Old 2625")
        new = self._group("New 2625")
        board = Board.objects.create(name="B 2625", owner=self.owner, group=old)
        joiner = self._user("joiner")
        GroupMembership.objects.create(group=new, user=joiner, role="member")
        changed = self._user("changed")
        GroupMembership.objects.create(group=old, user=changed, role="viewer")
        GroupMembership.objects.create(group=new, user=changed, role="admin")

        before = self._roster(board)
        self.assertNotIn(joiner.pk, before)
        self.assertEqual(before[changed.pk], "viewer")

        resp, events = self._board_events(lambda: self.client.post(
            f"/api/v1/boards/{board.pk}/move-group/", {"group_id": new.pk}, format="json",
        ))
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        # board.updated (group and group_name changed) is the only board-channel
        # frame: no member.added for the joiner, no member.updated for the role.
        self.assertEqual(events, [(board.pk, "board.updated")])

        after = self._roster(board)
        self.assertEqual(after[joiner.pk], "member")
        self.assertEqual(after[changed.pk], "admin")


class GroupReparentedTests(_Base):
    def test_reparent_sends_no_board_frame(self):
        old_parent = self._group("Old parent 2625")
        new_parent = self._group("New parent 2625")
        sub = self._group("Sub 2625", parent=old_parent)
        board = Board.objects.create(name="B 2625", owner=self.owner, group=sub)
        joiner = self._user("joiner")
        GroupMembership.objects.create(group=new_parent, user=joiner, role="member")
        changed = self._user("changed")
        GroupMembership.objects.create(group=old_parent, user=changed, role="viewer")
        GroupMembership.objects.create(group=new_parent, user=changed, role="admin")

        before = self._roster(board)
        self.assertNotIn(joiner.pk, before)
        self.assertEqual(before[changed.pk], "viewer")

        resp, events = self._board_events(lambda: self.client.patch(
            f"/api/v1/groups/{sub.pk}/", {"parent": new_parent.pk}, format="json",
        ))
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        # Nothing reaches the board channel of a board in the moved subtree
        # (no share link was enabled, so none lapses): the move is announced
        # with group.updated on the group channel only.
        self.assertEqual([e for e in events if e[0] == board.pk], [])

        after = self._roster(board)
        self.assertEqual(after[joiner.pk], "member")
        self.assertEqual(after[changed.pk], "admin")


class GroupDeletedTests(_Base):
    def test_delete_sends_board_updated_and_no_member_frame(self):
        group = self._group("G 2625")
        board = Board.objects.create(name="B 2625", owner=self.owner, group=group)
        inherited = self._user("inherited")
        GroupMembership.objects.create(group=group, user=inherited, role="member")

        before = self._roster(board)
        self.assertEqual(before[inherited.pk], "member")

        resp, events = self._board_events(lambda: self.client.delete(f"/api/v1/groups/{group.pk}/"))
        self.assertEqual(resp.status_code, status.HTTP_204_NO_CONTENT)
        # The board survives as a personal board: board.updated (group null)
        # is the only board-channel frame, and no member.* frame says the
        # group-inherited rows are gone from the roster.
        self.assertEqual(events, [(board.pk, "board.updated")])

        after = self._roster(board)
        self.assertNotIn(inherited.pk, after)
        self.assertEqual(after[self.owner.pk], "admin")
