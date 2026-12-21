"""Group moves, group deletes and board group moves re-check open sockets at once (#3062).

A membership removal names its user in ``member.removed`` and the consumers
close that user's sockets right away. Moving a group under another parent,
deleting a group, and moving a board to another group can end inherited
access for many users with no such frame, so each one asks every socket on
the affected channels to re-check access now
(``boards.broadcast.request_access_recheck``), before the write's own frames.

1. ``request_access_recheck`` publishes one ``access_recheck`` message per
   channel, capped and best-effort, and nothing when there is nothing to ask.
2. The consumers' ``access_recheck`` handler closes a socket that lost access
   (4003) and keeps one that did not, without forwarding anything.
3. Each write asks the right channels, after commit and before its frames.
4. Through the real ASGI stack: after a group move, a subscriber whose access
   came only through the old parent is closed and never receives the move's
   ``group.updated``; a subscriber who kept access receives it.
"""
import asyncio
from unittest.mock import AsyncMock, MagicMock, patch

from asgiref.sync import sync_to_async
from channels.testing import WebsocketCommunicator
from django.core.cache import cache
from django.db import OperationalError, transaction
from django.test import TestCase, TransactionTestCase
from rest_framework import status
from rest_framework.test import APIClient

from accounts.models import SiteSetting, User
from accounts.tests.ws_helpers import bound_scope, handshake, session_ticket
from boards import broadcast as board_broadcast
from boards.consumers import BoardConsumer
from boards.models import Board, BoardMembership, SwimlaneCustomFieldDefinition
from boards.services import lane_field_tiers
from groups.consumers import GroupConsumer
from groups.models import Group, GroupInviteLink, GroupMembership
from groups.tests.test_group_move_ui_3031 import _Tree


class _Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


def _rooms(group_send):
    return [c.args[0] for c in group_send.call_args_list]


# --------------------------------------------------------------------------
# 1. The publish helper
# --------------------------------------------------------------------------


class RequestAccessRecheckTests(TestCase):
    def _layer(self):
        layer = MagicMock()
        layer.group_send = AsyncMock()
        return layer

    def test_sends_one_message_per_board_and_group_channel(self):
        layer = self._layer()
        with patch("boards.broadcast.get_channel_layer", return_value=layer):
            board_broadcast.request_access_recheck(board_ids=[7, 3, 7], group_ids=[2])
        self.assertEqual(_rooms(layer.group_send), ["board_3", "board_7", "group_2"])
        for call in layer.group_send.call_args_list:
            self.assertEqual(call.args[1], {"type": board_broadcast.ACCESS_RECHECK_MESSAGE_TYPE})

    def test_no_ids_sends_nothing(self):
        layer = self._layer()
        with patch("boards.broadcast.get_channel_layer", return_value=layer):
            board_broadcast.request_access_recheck()
            board_broadcast.request_access_recheck(board_ids=[], group_ids=[])
        layer.group_send.assert_not_called()

    def test_no_channel_layer_is_a_no_op(self):
        with patch("boards.broadcast.get_channel_layer", return_value=None):
            board_broadcast.request_access_recheck(board_ids=[1], group_ids=[1])

    def test_fan_out_is_capped_lowest_ids_first_and_logged(self):
        layer = self._layer()
        cap = board_broadcast.ACCESS_RECHECK_FANOUT_MAX
        with patch("boards.broadcast.get_channel_layer", return_value=layer), \
                self.assertLogs("boards.broadcast", level="WARNING") as logs:
            board_broadcast.request_access_recheck(board_ids=range(cap + 3, 0, -1))
        rooms = _rooms(layer.group_send)
        self.assertEqual(len(rooms), cap)
        self.assertEqual(rooms[0], "board_1")
        self.assertEqual(rooms[-1], f"board_{cap}")
        self.assertIn("capped", "\n".join(logs.output))

    def test_first_group_ids_go_ahead_of_lower_ids_and_survive_the_cap(self):
        layer = self._layer()
        with patch("boards.broadcast.get_channel_layer", return_value=layer), \
                patch("boards.broadcast.ACCESS_RECHECK_FANOUT_MAX", 3), \
                self.assertLogs("boards.broadcast", level="WARNING"):
            board_broadcast.request_access_recheck(
                board_ids=[9, 1, 5, 2], group_ids=[1, 2, 3, 40, 50], first_group_ids=[50, 40, 50],
            )
        self.assertEqual(
            _rooms(layer.group_send),
            ["board_1", "board_2", "board_5", "group_50", "group_40", "group_1"],
        )

    def test_first_ids_are_never_capped_and_the_rest_fill_what_is_left(self):
        layer = self._layer()
        with patch("boards.broadcast.get_channel_layer", return_value=layer), \
                patch("boards.broadcast.ACCESS_RECHECK_FANOUT_MAX", 2), \
                self.assertLogs("boards.broadcast", level="WARNING") as logs:
            board_broadcast.request_access_recheck(
                board_ids=[1, 2, 3, 7, 8, 9], first_board_ids=[9, 8, 7, 8],
                group_ids=[4, 5], first_group_ids=[6],
            )
        self.assertEqual(
            _rooms(layer.group_send),
            ["board_9", "board_8", "board_7", "group_6", "group_4"],
        )
        self.assertIn("capped", "\n".join(logs.output))

    def test_a_failed_publish_is_logged_and_the_rest_still_sent(self):
        layer = self._layer()
        layer.group_send.side_effect = [ConnectionError("secret-layer-url"), None]
        with patch("boards.broadcast.get_channel_layer", return_value=layer), \
                self.assertLogs("boards.broadcast", level="WARNING") as logs:
            board_broadcast.request_access_recheck(board_ids=[1, 2])
        self.assertEqual(_rooms(layer.group_send), ["board_1", "board_2"])
        output = "\n".join(logs.output)
        self.assertIn("ConnectionError", output)
        self.assertNotIn("secret-layer-url", output)

    def test_board_group_change_helper_schedules_only_when_the_group_changed(self):
        from boards.views.boards import _schedule_board_access_recheck

        with patch("boards.broadcast.request_access_recheck") as recheck:
            with self.captureOnCommitCallbacks(execute=True) as callbacks:
                _schedule_board_access_recheck(5, 1, 1)
                _schedule_board_access_recheck(5, None, None)
            self.assertEqual(callbacks, [])
            recheck.assert_not_called()
            with self.captureOnCommitCallbacks(execute=True):
                _schedule_board_access_recheck(5, 1, None)
                _schedule_board_access_recheck(5, None, 2)
                _schedule_board_access_recheck(5, 1, 2)
        self.assertEqual([c.kwargs for c in recheck.call_args_list], [{"board_ids": [5]}] * 3)


# --------------------------------------------------------------------------
# 2. The consumer handlers
# --------------------------------------------------------------------------


class _ConsumerBase(TransactionTestCase):
    def setUp(self):
        self.owner = User.objects.create_user(username="rc_owner", password="pw")
        self.old_parent = Group.objects.create(name="Old parent", owner=self.owner)
        self.new_parent = Group.objects.create(name="New parent", owner=self.owner)
        self.moved = Group.objects.create(name="Moved", owner=self.owner, parent=self.old_parent)
        self.board = Board.objects.create(name="Board", owner=self.owner, group=self.moved)
        # Access only through the old parent: lost when ``moved`` moves.
        self.leaver = User.objects.create_user(username="rc_leaver", password="pw")
        GroupMembership.objects.create(group=self.old_parent, user=self.leaver, role="member")
        # A membership on the moved group itself: kept.
        self.stayer = User.objects.create_user(username="rc_stayer", password="pw")
        GroupMembership.objects.create(group=self.moved, user=self.stayer, role="member")
        self.clock = _Clock()
        for target, value in (
            ("groups.consumers._now", self.clock),
            ("boards.consumers._now", self.clock),
            # No wait before the re-check in these tests (see the jitter tests).
            ("groups.consumers._jitter", lambda: 0),
            ("boards.consumers._jitter", lambda: 0),
        ):
            p = patch(target, value)
            p.start()
            self.addCleanup(p.stop)

    def _all_content_user(self):
        user = User.objects.create_user(username="rc_all", password="pw")
        User.objects.filter(pk=user.pk).update(can_access_all_content=True)
        return User.objects.get(pk=user.pk)

    def _move(self):
        Group.objects.filter(pk=self.moved.pk).update(parent=self.new_parent)

    def _scope(self, user, kwargs):
        return {"url_route": {"kwargs": kwargs}, "user": User.objects.get(pk=user.pk), **bound_scope(user)}

    def _group_consumer(self, user):
        consumer = GroupConsumer()
        consumer.group_id = self.moved.id
        consumer.room = f"group_{self.moved.id}"
        consumer.channel_name = "test-channel"
        consumer.channel_layer = AsyncMock()
        consumer.send = AsyncMock()
        consumer.close = AsyncMock()
        consumer.scope = self._scope(user, {"group_id": self.moved.id})
        consumer._access_verified_at = self.clock()
        return consumer

    def _board_consumer(self, user):
        consumer = BoardConsumer()
        consumer.board_id = self.board.id
        consumer.room = f"board_{self.board.id}"
        consumer.channel_name = "test-channel"
        consumer.channel_layer = AsyncMock()
        consumer.send = AsyncMock()
        consumer.close = AsyncMock()
        consumer.scope = self._scope(user, {"board_id": self.board.id})
        consumer._role = "member"
        consumer._access_verified_at = self.clock()
        return consumer


class GroupConsumerAccessRecheckHandlerTests(_ConsumerBase):
    def test_subscriber_who_lost_access_is_closed_and_gets_no_later_frame(self):
        consumer = self._group_consumer(self.leaver)
        self._move()
        # The cached verdict is still fresh: without the handler the next
        # frame would be forwarded on it.
        asyncio.run(consumer.access_recheck({"type": "access_recheck"}))
        consumer.close.assert_called_once_with(code=4003)
        consumer.send.assert_not_called()

        consumer.close.reset_mock()
        asyncio.run(consumer.group_event({"payload": {"event": "group.updated", "data": {"id": self.moved.id}}}))
        consumer.send.assert_not_called()
        consumer.close.assert_called_once_with(code=4003)

    def test_subscriber_who_kept_access_stays_open_and_still_gets_frames(self):
        consumer = self._group_consumer(self.stayer)
        consumer._board_verdicts = {self.board.id: False}
        self._move()
        self.clock.now += 1
        asyncio.run(consumer.access_recheck({"type": "access_recheck"}))
        consumer.close.assert_not_called()
        consumer.send.assert_not_called()
        self.assertEqual(consumer._access_verified_at, self.clock())
        self.assertEqual(consumer._board_verdicts, {})

        asyncio.run(consumer.group_event({"payload": {"event": "group.updated", "data": {"id": self.moved.id}}}))
        consumer.send.assert_called_once()

    def test_all_content_user_keeps_access(self):
        consumer = self._group_consumer(self._all_content_user())
        self._move()
        asyncio.run(consumer.access_recheck({}))
        consumer.close.assert_not_called()

    def test_recheck_waits_a_jittered_delay_first(self):
        consumer = self._group_consumer(self.stayer)
        with patch("groups.consumers._jitter", lambda: 1.25), \
                patch("groups.consumers.asyncio.sleep", new=AsyncMock()) as sleep:
            asyncio.run(consumer.access_recheck({}))
        sleep.assert_awaited_once_with(1.25)
        consumer.close.assert_not_called()

    def test_message_with_no_fields_still_rechecks(self):
        """Absent input: the handler reads nothing from the message, so a bare
        one still runs the check rather than skipping it."""
        consumer = self._group_consumer(self.leaver)
        self._move()
        asyncio.run(consumer.access_recheck({}))
        consumer.close.assert_called_once_with(code=4003)

    def test_verdict_cached_during_the_wait_is_not_reused(self):
        """The keepalive can finish a check whose read ran before the move
        committed while this handler waits, caching a fresh "allowed" verdict;
        the re-check after the wait must still read the committed state."""
        consumer = self._group_consumer(self.leaver)
        self._move()

        async def keepalive_stamps_a_verdict(_delay):
            consumer._access_verified_at = self.clock()

        with patch("groups.consumers.asyncio.sleep", side_effect=keepalive_stamps_a_verdict):
            asyncio.run(consumer.access_recheck({}))
        consumer.close.assert_called_once_with(code=4003)

    def test_failed_check_closes_with_4503_and_leaves_no_cached_verdict(self):
        consumer = self._group_consumer(self.stayer)
        consumer._refresh_access = AsyncMock(side_effect=OperationalError("db down"))
        asyncio.run(consumer.access_recheck({}))
        consumer.close.assert_called_once_with(code=4503)
        self.assertIsNone(consumer._access_verified_at)


class BoardConsumerAccessRecheckHandlerTests(_ConsumerBase):
    def test_subscriber_who_lost_access_is_closed(self):
        consumer = self._board_consumer(self.leaver)
        self._move()
        asyncio.run(consumer.access_recheck({"type": "access_recheck"}))
        consumer.close.assert_called_once_with(code=4003)
        consumer.send.assert_not_called()
        self.assertIsNone(consumer._role)

        consumer.close.reset_mock()
        asyncio.run(consumer.board_event({"payload": {"event": "board.updated", "data": {"id": self.board.id}}}))
        consumer.send.assert_not_called()

    def test_subscriber_who_kept_access_stays_open_with_role_refreshed(self):
        consumer = self._board_consumer(self.stayer)
        consumer._role = "stale"
        self._move()
        asyncio.run(consumer.access_recheck({"type": "access_recheck"}))
        consumer.close.assert_not_called()
        consumer.send.assert_not_called()
        self.assertEqual(consumer._role, "member")

    def test_all_content_user_keeps_access(self):
        consumer = self._board_consumer(self._all_content_user())
        self._move()
        asyncio.run(consumer.access_recheck({}))
        consumer.close.assert_not_called()

    def test_recheck_waits_a_jittered_delay_first(self):
        consumer = self._board_consumer(self.stayer)
        with patch("boards.consumers._jitter", lambda: 0.75), \
                patch("boards.consumers.asyncio.sleep", new=AsyncMock()) as sleep:
            asyncio.run(consumer.access_recheck({}))
        sleep.assert_awaited_once_with(0.75)
        consumer.close.assert_not_called()

    def test_direct_board_member_keeps_access(self):
        BoardMembership.objects.create(board=self.board, user=self.leaver, role="viewer")
        consumer = self._board_consumer(self.leaver)
        self._move()
        asyncio.run(consumer.access_recheck({}))
        consumer.close.assert_not_called()

    def test_message_with_no_fields_still_rechecks(self):
        consumer = self._board_consumer(self.leaver)
        self._move()
        asyncio.run(consumer.access_recheck({}))
        consumer.close.assert_called_once_with(code=4003)

    def test_verdict_cached_during_the_wait_is_not_reused(self):
        """Same as the group consumer's test: a verdict the keepalive caches
        while the handler waits does not answer the re-check."""
        consumer = self._board_consumer(self.leaver)
        self._move()

        async def keepalive_stamps_a_verdict(_delay):
            consumer._access_verified_at = self.clock()

        with patch("boards.consumers.asyncio.sleep", side_effect=keepalive_stamps_a_verdict):
            asyncio.run(consumer.access_recheck({}))
        consumer.close.assert_called_once_with(code=4003)
        self.assertIsNone(consumer._role)

    def test_failed_check_closes_with_4503_and_leaves_no_cached_verdict(self):
        consumer = self._board_consumer(self.stayer)
        consumer._refresh_role = AsyncMock(side_effect=OperationalError("db down"))
        asyncio.run(consumer.access_recheck({}))
        consumer.close.assert_called_once_with(code=4503)
        self.assertIsNone(consumer._access_verified_at)


# --------------------------------------------------------------------------
# 3. Each write asks the right channels, before its own frames
# --------------------------------------------------------------------------


class _WriteBase(TestCase):
    def setUp(self):
        SiteSetting.get()
        self.owner = User.objects.create_user(username="rw_owner", password="pw")
        self.old_parent = Group.objects.create(name="Old parent", owner=self.owner)
        self.new_parent = Group.objects.create(name="New parent", owner=self.owner)
        for g in (self.old_parent, self.new_parent):
            GroupMembership.objects.create(group=g, user=self.owner, role="admin")
        self.moved = Group.objects.create(name="Moved", owner=self.owner, parent=self.old_parent)
        self.child = Group.objects.create(name="Child", owner=self.owner, parent=self.moved)
        self.board = Board.objects.create(name="B1", owner=self.owner, group=self.moved)
        self.child_board = Board.objects.create(name="B2", owner=self.owner, group=self.child)
        self.outside = Board.objects.create(name="Outside", owner=self.owner, group=self.new_parent)
        for b in (self.board, self.child_board, self.outside):
            BoardMembership.objects.create(board=b, user=self.owner, role="admin")
        self.client = APIClient()
        self.client.force_authenticate(self.owner)
        self.calls = []

    def _record(self):
        """Patch the re-check and both frame publishers into one ordered log."""
        calls = self.calls

        def recheck(*, board_ids=(), group_ids=(), first_board_ids=(), first_group_ids=()):
            calls.append(("recheck", frozenset(board_ids), frozenset(group_ids)))

        def group_frame(gid, event, *_a, **_k):
            calls.append(("group", gid, event))

        def board_frame(bid, event, *_a, **_k):
            calls.append(("board", bid, event))

        return (
            patch("boards.broadcast.request_access_recheck", side_effect=recheck),
            patch("groups.broadcast.broadcast_group_event", side_effect=group_frame),
            patch("boards.broadcast.broadcast_board_event", side_effect=board_frame),
        )

    def _run(self, fn):
        a, b, c = self._record()
        with a, b, c, self.captureOnCommitCallbacks(execute=True):
            resp = fn()
        return resp

    def _first_index(self, kind):
        return next(i for i, c in enumerate(self.calls) if c[0] == kind)

    def _share_enabled_through_old_parent(self):
        """A share link on ``self.board`` whose enabler is admin only through
        ``old_parent``, so moving the board or its group out of that tree, or
        deleting the group, makes it lapse and record frames of its own."""
        enabler = User.objects.create_user(username="rw_enabler", password="pw")
        GroupMembership.objects.create(group=self.old_parent, user=enabler, role="admin")
        client = APIClient()
        client.force_authenticate(enabler)
        resp = client.post(f"/api/v1/boards/{self.board.pk}/share/", {}, format="json")
        self.assertIn(resp.status_code, (200, 201), resp.content)

    def _assert_recheck_precedes_every_frame(self):
        self.assertEqual(self.calls[0][0], "recheck", self.calls[:5])
        self.assertEqual([c[0] for c in self.calls].count("recheck"), 1)
        board_events = {c[2] for c in self.calls if c[0] == "board" and c[1] == self.board.pk}
        self.assertIn("share_link.updated", board_events)


class GroupMoveAsksTheSubtreeTests(_WriteBase):
    def _assert_subtree_recheck_first(self):
        rechecks = [c for c in self.calls if c[0] == "recheck"]
        self.assertEqual(len(rechecks), 1)
        _kind, boards, groups = rechecks[0]
        self.assertEqual(boards, {self.board.pk, self.child_board.pk})
        self.assertEqual(groups, {self.moved.pk, self.child.pk})
        self.assertEqual(self._first_index("recheck"), 0)
        moved_frames = [i for i, c in enumerate(self.calls) if c == ("group", self.moved.pk, "group.updated")]
        self.assertTrue(moved_frames)
        self.assertLess(self._first_index("recheck"), min(moved_frames))

    def test_move_action(self):
        resp = self._run(lambda: self.client.post(
            f"/api/v1/groups/{self.moved.pk}/move/", {"parent": self.new_parent.pk}, format="json",
        ))
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.content)
        self._assert_subtree_recheck_first()

    def test_parent_patch(self):
        resp = self._run(lambda: self.client.patch(
            f"/api/v1/groups/{self.moved.pk}/", {"parent": self.new_parent.pk}, format="json",
        ))
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.content)
        self._assert_subtree_recheck_first()

    def test_patch_without_a_parent_change_asks_nothing(self):
        resp = self._run(lambda: self.client.patch(
            f"/api/v1/groups/{self.moved.pk}/", {"name": "Renamed"}, format="json",
        ))
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.content)
        self.assertNotIn("recheck", [c[0] for c in self.calls])

    def test_lapsing_share_link_frames_come_after_the_recheck(self):
        self._share_enabled_through_old_parent()
        resp = self._run(lambda: self.client.post(
            f"/api/v1/groups/{self.moved.pk}/move/", {"parent": self.new_parent.pk}, format="json",
        ))
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.content)
        self._assert_subtree_recheck_first()
        self._assert_recheck_precedes_every_frame()

    def test_failed_subtree_reread_falls_back_to_the_first_read(self):
        from groups import moves

        real = moves._subtree_member_ids
        seen = []

        def flaky(gid):
            seen.append(gid)
            if len(seen) > 1:
                raise OperationalError("down")
            return real(gid)

        with patch("groups.moves._subtree_member_ids", side_effect=flaky), \
                self.assertLogs("groups.moves", level="WARNING"):
            resp = self._run(lambda: self.client.post(
                f"/api/v1/groups/{self.moved.pk}/move/", {"parent": self.new_parent.pk}, format="json",
            ))
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.content)
        self._assert_subtree_recheck_first()


class GroupMoveCapKeepsFramedChannelsTests(_WriteBase):
    def test_moved_group_and_framed_subtree_groups_are_asked_within_the_cap(self):
        """With the fan-out cap below the subtree's size, the channels that get
        the move's group.updated frames (the moved group, then each subtree
        group that has subgroups) are still asked, ahead of leaf groups with
        lower ids."""
        low_leaves = [
            Group.objects.create(name=f"Leaf {i}", owner=self.owner, parent=self.new_parent) for i in range(2)
        ]
        top = Group.objects.create(name="Top", owner=self.owner, parent=self.old_parent)
        mid = Group.objects.create(name="Mid", owner=self.owner, parent=top)
        Group.objects.create(name="Deep", owner=self.owner, parent=mid)
        Group.objects.filter(pk__in=[g.pk for g in low_leaves]).update(parent=top)
        layer = MagicMock()
        layer.group_send = AsyncMock()
        with patch("boards.broadcast.get_channel_layer", return_value=layer), \
                patch("boards.broadcast.ACCESS_RECHECK_FANOUT_MAX", 2), \
                patch("groups.broadcast.broadcast_group_event"), \
                patch("boards.broadcast.broadcast_board_event"), \
                self.assertLogs("boards.broadcast", level="WARNING") as logs, \
                self.captureOnCommitCallbacks(execute=True):
            resp = self.client.post(f"/api/v1/groups/{top.pk}/move/", {"parent": self.new_parent.pk}, format="json")
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.content)
        self.assertIn("capped", "\n".join(logs.output))
        asked = [
            c.args[0] for c in layer.group_send.call_args_list
            if c.args[1] == {"type": board_broadcast.ACCESS_RECHECK_MESSAGE_TYPE}
        ]
        self.assertEqual([r for r in asked if r.startswith("group_")], [f"group_{top.pk}", f"group_{mid.pk}"])


class FramedChannelsSurviveTheCapTests(_WriteBase):
    """With the fan-out cap at zero, only the channels a write sends frames
    to are asked, so each test lists exactly those channels."""

    def _asked(self, fn):
        layer = MagicMock()
        layer.group_send = AsyncMock()
        with patch("boards.broadcast.get_channel_layer", return_value=layer), \
                patch("boards.broadcast.ACCESS_RECHECK_FANOUT_MAX", 0), \
                patch("groups.broadcast.broadcast_group_event"), \
                patch("boards.broadcast.broadcast_board_event"), \
                self.captureOnCommitCallbacks(execute=True):
            resp = fn()
        rooms = [
            c.args[0] for c in layer.group_send.call_args_list
            if c.args[1] == {"type": board_broadcast.ACCESS_RECHECK_MESSAGE_TYPE}
        ]
        return resp, rooms

    def test_group_delete_asks_every_board_it_sends_board_updated_to(self):
        GroupMembership.objects.create(group=self.moved, user=self.owner, role="admin")
        resp, rooms = self._asked(lambda: self.client.delete(f"/api/v1/groups/{self.moved.pk}/"))
        self.assertEqual(resp.status_code, status.HTTP_204_NO_CONTENT, resp.content)
        self.assertEqual(sorted(rooms), sorted([f"board_{self.board.pk}", f"board_{self.child_board.pk}"]))

    def test_group_move_asks_the_share_link_board_and_the_invite_link_group(self):
        self._share_enabled_through_old_parent()
        enabler = User.objects.get(username="rw_enabler")
        GroupInviteLink.objects.create(group=self.child, created_by=enabler)
        resp, rooms = self._asked(lambda: self.client.post(
            f"/api/v1/groups/{self.moved.pk}/move/", {"parent": self.new_parent.pk}, format="json",
        ))
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.content)
        self.assertFalse(GroupInviteLink.objects.get(group=self.child).is_active)
        self.assertEqual([r for r in rooms if r.startswith("board_")], [f"board_{self.board.pk}"])
        self.assertIn(f"group_{self.moved.pk}", rooms)
        self.assertIn(f"group_{self.child.pk}", rooms)


class GroupDeleteAsksTheSubtreeBoardsTests(_WriteBase):
    def test_board_channels_rechecked_before_board_updated(self):
        # Deleting needs the owner's own admin row on the group.
        GroupMembership.objects.create(group=self.moved, user=self.owner, role="admin")
        resp = self._run(lambda: self.client.delete(f"/api/v1/groups/{self.moved.pk}/"))
        self.assertEqual(resp.status_code, status.HTTP_204_NO_CONTENT, resp.content)
        rechecks = [c for c in self.calls if c[0] == "recheck"]
        self.assertEqual(rechecks, [("recheck", frozenset({self.board.pk, self.child_board.pk}), frozenset())])
        board_updates = [i for i, c in enumerate(self.calls) if c[0] == "board" and c[2] == "board.updated"]
        self.assertEqual(len(board_updates), 2)
        self.assertLess(self._first_index("recheck"), min(board_updates))

    def test_lapsing_share_link_frames_come_after_the_recheck(self):
        GroupMembership.objects.create(group=self.moved, user=self.owner, role="admin")
        self._share_enabled_through_old_parent()
        resp = self._run(lambda: self.client.delete(f"/api/v1/groups/{self.moved.pk}/"))
        self.assertEqual(resp.status_code, status.HTTP_204_NO_CONTENT, resp.content)
        self._assert_recheck_precedes_every_frame()


class BoardMoveAsksTheBoardTests(_WriteBase):
    def _assert_board_recheck_first(self):
        self.assertEqual(self.calls[0], ("recheck", frozenset({self.board.pk}), frozenset()))
        self.assertIn(("board", self.board.pk, "board.updated"), self.calls)

    def test_move_group_action(self):
        resp = self._run(lambda: self.client.post(
            f"/api/v1/boards/{self.board.pk}/move-group/", {"group": self.new_parent.pk}, format="json",
        ))
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.content)
        self._assert_board_recheck_first()

    def test_patch_group(self):
        resp = self._run(lambda: self.client.patch(
            f"/api/v1/boards/{self.board.pk}/", {"group": self.new_parent.pk}, format="json",
        ))
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.content)
        self._assert_board_recheck_first()

    def test_patch_without_a_group_change_asks_nothing(self):
        resp = self._run(lambda: self.client.patch(
            f"/api/v1/boards/{self.board.pk}/", {"name": "Renamed"}, format="json",
        ))
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.content)
        self.assertNotIn("recheck", [c[0] for c in self.calls])
        self.assertIn(("board", self.board.pk, "board.updated"), self.calls)

    def test_patch_group_to_null_asks_the_board_once_first(self):
        """Moving a board out of its group changes who inherits access, so the
        board's channel is re-checked once, ahead of the write's frames."""
        resp = self._run(lambda: self.client.patch(
            f"/api/v1/boards/{self.board.pk}/", {"group": None}, format="json",
        ))
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.content)
        self.assertIsNone(Board.objects.get(pk=self.board.pk).group_id)
        self.assertEqual([c for c in self.calls if c[0] == "recheck"], [self.calls[0]])
        self._assert_board_recheck_first()

    def test_patch_group_to_its_current_group_asks_nothing(self):
        """Sending the board's current group is not a move: no access can
        change, so no re-check is asked."""
        resp = self._run(lambda: self.client.patch(
            f"/api/v1/boards/{self.board.pk}/", {"group": self.moved.pk}, format="json",
        ))
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.content)
        self.assertEqual(Board.objects.get(pk=self.board.pk).group_id, self.moved.pk)
        self.assertNotIn("recheck", [c[0] for c in self.calls])

    def test_lapsing_share_link_frames_come_after_the_recheck(self):
        self._share_enabled_through_old_parent()
        resp = self._run(lambda: self.client.post(
            f"/api/v1/boards/{self.board.pk}/move-group/", {"group": self.new_parent.pk}, format="json",
        ))
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.content)
        self._assert_board_recheck_first()
        self._assert_recheck_precedes_every_frame()

    def test_patch_lapsing_share_link_frames_come_after_the_recheck(self):
        self._share_enabled_through_old_parent()
        resp = self._run(lambda: self.client.patch(
            f"/api/v1/boards/{self.board.pk}/", {"group": self.new_parent.pk}, format="json",
        ))
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.content)
        self._assert_recheck_precedes_every_frame()

    def test_patch_group_and_lane_cap_rechecks_before_the_lane_frames(self):
        """A lane cap change on a board with unset tiers records its frames
        before save(); the re-check is still published ahead of them."""
        for i in range(2):
            SwimlaneCustomFieldDefinition.objects.create(
                board=self.board, name=f"F{i}", position=i, band_visibility=None, is_admin_only=False,
            )
        current = Board.objects.get(pk=self.board.pk).lane_details_cap
        new_cap = next(c for c in lane_field_tiers.LANE_DETAILS_CAP_OPTIONS if c != current and c >= 2)
        resp = self._run(lambda: self.client.patch(
            f"/api/v1/boards/{self.board.pk}/",
            {"group": self.new_parent.pk, "lane_details_cap": new_cap}, format="json",
        ))
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.content)
        lane_frames = [
            c for c in self.calls if c[0] == "board" and c[2].startswith("swimlane_custom_field.")
        ]
        self.assertTrue(lane_frames, self.calls)
        self._assert_board_recheck_first()

    def test_admin_group_change(self):
        from django.contrib.admin.sites import site
        from django.test import RequestFactory

        admin_user = User.objects.create_superuser(username="rw_super", password="pw", email="s@example.com")
        self._share_enabled_through_old_parent()
        board = Board.objects.get(pk=self.board.pk)
        board.group = self.new_parent
        request = RequestFactory().post("/admin/")
        request.user = admin_user

        def write():
            with transaction.atomic():
                site._registry[Board].save_model(request, board, None, True)

        self._run(write)
        self._assert_board_recheck_first()
        self._assert_recheck_precedes_every_frame()


# --------------------------------------------------------------------------
# 4. End to end: a group move through the real ASGI stack
# --------------------------------------------------------------------------


class GroupMoveSocketE2ETests(TransactionTestCase):
    def setUp(self):
        cache.clear()
        SiteSetting.get()
        self.owner = User.objects.create_user(username="e2e_owner", password="pw")
        self.old_parent = Group.objects.create(name="Old parent", owner=self.owner)
        self.new_parent = Group.objects.create(name="Destination", owner=self.owner)
        for g in (self.old_parent, self.new_parent):
            GroupMembership.objects.create(group=g, user=self.owner, role="admin")
        self.moved = Group.objects.create(name="Moved", owner=self.owner, parent=self.old_parent)
        self.board = Board.objects.create(name="Board", owner=self.owner, group=self.moved)
        self.leaver = User.objects.create_user(username="e2e_leaver", password="pw")
        GroupMembership.objects.create(group=self.old_parent, user=self.leaver, role="member")
        self.stayer = User.objects.create_user(username="e2e_stayer", password="pw")
        GroupMembership.objects.create(group=self.moved, user=self.stayer, role="member")

    def _move(self):
        client = APIClient()
        client.force_authenticate(self.owner)
        return client.post(f"/api/v1/groups/{self.moved.pk}/move/", {"parent": self.new_parent.pk}, format="json")

    def test_move_closes_lost_sockets_before_the_update_and_keeps_the_rest(self):
        from visiban import asgi

        async def open_socket(user, path):
            ticket, _ = await sync_to_async(session_ticket)(user)
            comm = WebsocketCommunicator(asgi.application, f"{path}?ticket={ticket}")
            connected, _ = await handshake(comm)
            self.assertTrue(connected)
            return comm

        async def frames_until_quiet(comm):
            out = []
            while not await comm.receive_nothing(timeout=0.3):
                out.append(await comm.receive_output(timeout=1))
            return out

        async def run():
            group_path = f"/ws/groups/{self.moved.pk}/"
            board_path = f"/ws/boards/{self.board.pk}/"
            leaver_group = await open_socket(self.leaver, group_path)
            leaver_board = await open_socket(self.leaver, board_path)
            stayer_group = await open_socket(self.stayer, group_path)
            stayer_board = await open_socket(self.stayer, board_path)

            # No clock advance: every socket's cached verdict is still fresh.
            resp = await sync_to_async(self._move)()
            self.assertEqual(resp.status_code, 200, resp.content)

            for comm in (leaver_group, leaver_board):
                out = await frames_until_quiet(comm)
                # Closed by the re-check; a frame arriving before the close
                # is processed is dropped with another close, never sent.
                self.assertTrue(out, "socket was not closed")
                for message in out:
                    self.assertEqual(message, {"type": "websocket.close", "code": 4003})

            stayer_out = await frames_until_quiet(stayer_group)
            texts = [m.get("text", "") for m in stayer_out]
            self.assertTrue(any('"group.updated"' in t and "Destination" in t for t in texts), stayer_out)
            self.assertNotIn({"type": "websocket.close", "code": 4003}, stayer_out)
            self.assertNotIn({"type": "websocket.close", "code": 4003}, await frames_until_quiet(stayer_board))

            for comm in (stayer_group, stayer_board):
                await comm.disconnect()

        # No wait before the re-check here; the jitter has its own tests.
        with patch("groups.consumers._jitter", lambda: 0), patch("boards.consumers._jitter", lambda: 0):
            asyncio.run(run())


class GroupMoveUnassignOrderTests(_Tree, TestCase):
    """"Unassign now" records card frames; the re-check is published before them."""

    def test_recheck_precedes_card_frames(self):
        cache.clear()
        self.build()
        calls = []
        with patch(
            "boards.broadcast.request_access_recheck",
            side_effect=lambda **kw: calls.append(("recheck",)),
        ), patch(
            "boards.broadcast.broadcast_board_event",
            side_effect=lambda bid, event, *a, **k: calls.append(("board", event)),
        ), patch("groups.broadcast.broadcast_group_event"), \
                self.captureOnCommitCallbacks(execute=True):
            resp = self.move(self.backend.pk, card_assignment="unassign")
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertIn(("board", "card.updated"), calls)
        self.assertEqual(calls[0], ("recheck",))

    def test_unassigned_card_board_is_asked_under_a_zero_cap(self):
        cache.clear()
        self.build()
        layer = MagicMock()
        layer.group_send = AsyncMock()
        with patch("boards.broadcast.get_channel_layer", return_value=layer), \
                patch("boards.broadcast.ACCESS_RECHECK_FANOUT_MAX", 0), \
                patch("boards.broadcast.broadcast_board_event"), \
                patch("groups.broadcast.broadcast_group_event"), \
                self.captureOnCommitCallbacks(execute=True):
            resp = self.move(self.backend.pk, card_assignment="unassign")
        self.assertEqual(resp.status_code, 200, resp.content)
        rooms = [
            c.args[0] for c in layer.group_send.call_args_list
            if c.args[1] == {"type": board_broadcast.ACCESS_RECHECK_MESSAGE_TYPE}
        ]
        self.assertEqual([r for r in rooms if r.startswith("board_")], [f"board_{self.board.pk}"])
