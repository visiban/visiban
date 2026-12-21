"""``event_cursor`` on ``/full/`` closes the load-to-connect gap (#2089).

A client reads ``/full/``, then joins the board's broadcast group during the
socket handshake. An event committed in between is in neither. The snapshot
carries a feed cursor so the client can replay that window from ``/events/``.
"""

import threading
from unittest.mock import patch

from django.db import connection, connections
from django.test import SimpleTestCase, TestCase, TransactionTestCase
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APIClient

from boards.broadcast import persist_board_event
from boards.models import BoardEvent, BoardEventPruneMark, BoardMembership
from boards.serializers import BoardFullSerializer
from boards.services.feed import feed_horizon
from boards.tests.conftest import _make_board, _make_user
from boards.tests.test_feed_commit_horizon import POSTGRES_ONLY, WAIT, _InFlightWriter


def _client(user):
    client = APIClient()
    client.force_authenticate(user=user)
    return client


class _Reads:
    """`/full/` and `/events/` as one reader's client calls them."""

    def _full(self, client=None):
        resp = (client or self.client).get(f"/api/v1/boards/{self.board.id}/full/")
        self.assertEqual(resp.status_code, 200, resp.content)
        return resp.json()

    def _events(self, after, client=None):
        return (client or self.client).get(f"/api/v1/boards/{self.board.id}/events/?after={after}&limit=100")

    def _replayed(self, after, client=None):
        resp = self._events(after, client)
        self.assertEqual(resp.status_code, 200, resp.content)
        body = resp.json()
        self.assertFalse(body["held_back"])
        self.assertIsNone(body["next_cursor"])
        return [row["id"] for row in body["results"]]


class FullEventCursorTests(_Reads, TestCase):
    def setUp(self):
        self.owner = _make_user("cursor_owner")
        self.viewer = _make_user("cursor_viewer")
        self.board = _make_board(self.owner, name="Cursor board")
        BoardMembership.objects.create(board=self.board, user=self.viewer, role=BoardMembership.Role.VIEWER)
        self.client = _client(self.owner)
        self.viewer_client = _client(self.viewer)

    def test_event_committed_after_the_read_and_before_the_join_is_replayed(self):
        persist_board_event(self.board.id, "card.created", {"n": "in the snapshot"})
        cursor = self._full()["event_cursor"]
        missed = persist_board_event(self.board.id, "card.updated", {"n": "in the gap"})
        self.assertEqual(self._replayed(cursor), [missed])

    def test_a_board_with_no_events_gives_zero_which_replays_from_the_start(self):
        BoardEvent.objects.filter(board_id=self.board.id).delete()
        cursor = self._full()["event_cursor"]
        self.assertEqual(cursor, 0)
        self.assertIsNotNone(cursor)
        missed = persist_board_event(self.board.id, "card.created", {"n": "first ever"})
        self.assertEqual(self._replayed(cursor), [missed])

    def test_an_admin_only_newest_row_is_not_in_a_viewers_cursor(self):
        """The viewer's cursor is its own position: the raw id would 410 and name a hidden event."""
        shared = persist_board_event(self.board.id, "card.created", {"n": "shared"})
        hidden = persist_board_event(self.board.id, "share_link.updated", {"n": "admin only"})
        self.assertEqual(self._full()["event_cursor"], hidden)
        cursor = self._full(self.viewer_client)["event_cursor"]
        self.assertEqual(cursor, shared)
        missed = persist_board_event(self.board.id, "card.updated", {"n": "gap"})
        self.assertEqual(self._replayed(cursor, self.viewer_client), [missed])

    def test_null_while_a_write_is_in_flight(self):
        with patch("boards.views.boards.feed_horizon", return_value=None):
            self.assertIsNone(self._full()["event_cursor"])

    def test_events_pruned_after_the_cursor_answer_410(self):
        persist_board_event(self.board.id, "card.created", {"n": "seen"})
        cursor = self._full()["event_cursor"]
        pruned = persist_board_event(self.board.id, "card.updated", {"n": "pruned"})
        BoardEvent.objects.filter(pk=pruned).delete()
        BoardEventPruneMark.objects.update_or_create(board_id=self.board.id, defaults={"max_pruned_id": pruned})
        self.assertEqual(self._events(cursor).status_code, 410)

    def test_a_held_back_page_says_so_and_an_empty_one_does_not(self):
        cursor = self._full()["event_cursor"]
        caught_up = self._events(cursor).json()
        self.assertEqual((caught_up["results"], caught_up["held_back"]), ([], False))
        persist_board_event(self.board.id, "card.updated", {"n": "gap"})
        with patch("boards.views.boards.feed_horizon", return_value=None):
            held = self._events(cursor).json()
        self.assertEqual((held["results"], held["next_cursor"], held["held_back"]), ([], None, True))

    def test_no_feed_read_for_a_caller_without_access(self):
        """Access is checked before anything about the board's feed is read."""
        stranger = _client(_make_user("cursor_stranger"))
        with patch("boards.views.boards.feed_horizon") as horizon:
            resp = stranger.get(f"/api/v1/boards/{self.board.id}/full/")
        self.assertEqual(resp.status_code, 404)
        horizon.assert_not_called()

    def test_a_role_change_between_the_two_access_reads_gives_no_cursor(self):
        """A position computed as admin may be an admin-only row's id, so a reader demoted meanwhile gets none."""
        membership = BoardMembership.objects.filter(board=self.board, user=self.viewer)
        membership.update(role=BoardMembership.Role.ADMIN)
        persist_board_event(self.board.id, "share_link.updated", {"n": "admin only"})

        def demote_then_read(*args, **kwargs):
            membership.update(role=BoardMembership.Role.VIEWER)
            return feed_horizon(*args, **kwargs)

        with patch("boards.views.boards.feed_horizon", demote_then_read):
            body = self._full(self.viewer_client)
        self.assertEqual(body["current_user_role"], "viewer")
        self.assertIsNone(body["event_cursor"])

    def test_the_horizon_is_read_before_the_board(self):
        with CaptureQueriesContext(connection) as ctx:
            self._full()
        sql = [q["sql"] for q in ctx.captured_queries]
        horizon = next(i for i, q in enumerate(sql) if 'MAX("' in q.upper() and "board_events" in q)
        content = next(i for i, q in enumerate(sql) if 'FROM "columns"' in q or 'FROM "cards"' in q)
        self.assertLess(horizon, content)

    def test_cost_does_not_grow_with_the_feed(self):
        with CaptureQueriesContext(connection) as before:
            self._full()
        for n in range(30):
            persist_board_event(self.board.id, "card.updated", {"n": str(n)})
        with CaptureQueriesContext(connection) as after:
            self._full()
        self.assertEqual(len(before), len(after))


class AbsentCursorInputTests(SimpleTestCase):
    def test_a_serializer_built_without_the_cursor_says_null_not_zero(self):
        """Null makes the client re-read. 0 would claim a proven position."""
        self.assertIsNone(BoardFullSerializer(context={}).get_event_cursor(None))
        self.assertEqual(BoardFullSerializer(context={"event_cursor": 0}).get_event_cursor(None), 0)


@POSTGRES_ONLY
class ConcurrentCommitTests(_Reads, TransactionTestCase):
    """Real transactions: a commit around the board read is replayed or reported, never lost."""

    def setUp(self):
        patcher = patch("boards.broadcast.broadcast_board_event")
        patcher.start()
        self.addCleanup(patcher.stop)
        self.owner = _make_user("cursor_pg_owner")
        self.board = _make_board(self.owner, name="Cursor PG board")
        self.client = _client(self.owner)

    def test_event_committed_while_the_board_is_serialized_is_replayed(self):
        written = {}
        original = BoardFullSerializer.get_cards

        def commit_then_read(serializer, obj):
            def write():
                try:
                    written["id"] = persist_board_event(self.board.id, "card.created", {"n": "mid"})
                finally:
                    connections.close_all()

            thread = threading.Thread(target=write)
            thread.start()
            thread.join(WAIT)
            self.assertFalse(thread.is_alive())
            return original(serializer, obj)

        with patch.object(BoardFullSerializer, "get_cards", commit_then_read):
            cursor = self._full()["event_cursor"]
        self.assertIsNotNone(cursor)
        self.assertIn(written["id"], self._replayed(cursor))

    def test_null_cursor_and_held_back_page_while_a_real_write_is_open(self):
        cursor = self._full()["event_cursor"]
        writer = _InFlightWriter(self.board.id)
        writer.start()
        self.addCleanup(writer.release.set)
        self.assertTrue(writer.inserted.wait(WAIT))
        self.assertIsNone(self._full()["event_cursor"])
        self.assertTrue(self._events(cursor).json()["held_back"])
        writer.finish(self)
        self.assertEqual(self._replayed(cursor), [writer.event_id])
