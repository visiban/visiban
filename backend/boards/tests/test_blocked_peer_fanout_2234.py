"""The blocked-peer fan-out is bounded (#2234).

Archiving, restoring or deleting a card that actively blocks others sends a
``card.updated`` per blocked card (#449, #1634). Up to
``BLOCKED_PEER_FRAME_CAP`` peers on one board that is unchanged, so a client
that predates ``card.bulk_updated`` still sees every new ``blocker_count``.
Above it the board gets ONE ``card.bulk_updated {"card_ids": [], "reload":
true}`` instead, with one change-feed row, and nothing is rendered.

Pinned on every path that reaches ``_broadcast_blocked_peers``: the REST
archive, unarchive and delete, a container delete (``publish_blocked_peers``),
and the service called with no render callback.
"""

from unittest.mock import MagicMock, patch

from django.test import TestCase
from rest_framework.test import APIClient

from accounts.models import SiteSetting, User
from boards import broadcast
from boards.models import (
    Board, BoardEvent, BoardMembership, Card, CardRelation, Column, Swimlane,
)
from boards.services import cards as svc

BROADCAST = "boards.broadcast.broadcast_board_event"
CAP = svc.BLOCKED_PEER_FRAME_CAP
RELOAD = {"card_ids": [], "reload": True}


class _Fixture(TestCase):
    def setUp(self):
        SiteSetting.get()  # a cold cache would add an on_commit callback
        self.owner = User.objects.create_user(
            username="owner2234", password="p", email="o2234@example.com"
        )
        self.board = Board.objects.create(name="Fanout", owner=self.owner)
        BoardMembership.objects.create(
            board=self.board, user=self.owner, role=BoardMembership.Role.ADMIN
        )
        self.col = Column.objects.create(board=self.board, name="A", position=0)
        self.col_b = Column.objects.create(board=self.board, name="B", position=1)
        self.lane = Swimlane.objects.create(board=self.board, name="L", position=0)
        self.blocker = Card.objects.create(
            board=self.board, column=self.col, swimlane=self.lane, title="blocker",
            created_by=self.owner,
        )
        self.client = APIClient()
        self.client.force_authenticate(self.owner)

    def _peers(self, n):
        """``n`` cards in column B that ``self.blocker`` blocks."""
        peers = Card.objects.bulk_create([
            Card(board=self.board, column=self.col_b, swimlane=self.lane,
                 title=f"peer {i}", position=i, created_by=self.owner)
            for i in range(n)
        ])
        CardRelation.objects.bulk_create([
            CardRelation(from_card=self.blocker, to_card=p, relation_type=CardRelation.Type.BLOCKS)
            for p in peers
        ])
        return {p.pk for p in peers}

    def _run(self, fn):
        """Run ``fn``; assert nothing is published before commit; return the mock."""
        with patch(BROADCAST) as mock_broadcast:
            with self.captureOnCommitCallbacks(execute=False) as callbacks:
                fn()
                mock_broadcast.assert_not_called()
            for callback in callbacks:
                callback()
        return mock_broadcast

    @staticmethod
    def _frames(mock_broadcast, event):
        return [c.args for c in mock_broadcast.call_args_list if c.args[1] == event]

    def assert_per_card(self, mock_broadcast, peer_ids):
        updated = self._frames(mock_broadcast, "card.updated")
        self.assertEqual({payload["id"] for _b, _e, payload in updated}, peer_ids)
        self.assertEqual(len(updated), len(peer_ids))
        self.assertEqual(self._frames(mock_broadcast, "card.bulk_updated"), [])

    def assert_one_reload(self, mock_broadcast):
        self.assertEqual(self._frames(mock_broadcast, "card.updated"), [])
        bulk = self._frames(mock_broadcast, "card.bulk_updated")
        self.assertEqual(bulk, [(self.board.pk, "card.bulk_updated", RELOAD)])
        rows = BoardEvent.objects.filter(board_id=self.board.pk, event="card.bulk_updated")
        self.assertEqual(rows.count(), 1)
        self.assertEqual(rows.get().data, RELOAD)
        self.assertEqual(rows.get().actor_id, self.owner.pk)
        self.assertFalse(BoardEvent.objects.filter(board_id=self.board.pk, event="card.updated").exists())


class RestPathTests(_Fixture):
    def _archive(self):
        r = self.client.post(f"/api/v1/boards/{self.board.pk}/cards/{self.blocker.pk}/archive/")
        self.assertEqual(r.status_code, 200, r.content)

    def test_archive_at_the_cap_sends_a_card_updated_per_peer(self):
        peers = self._peers(CAP)
        mock_broadcast = self._run(self._archive)
        self.assert_per_card(mock_broadcast, peers)
        self.assertEqual(len(self._frames(mock_broadcast, "card.archived")), 1)

    def test_archive_above_the_cap_sends_one_reload_frame(self):
        self._peers(CAP + 1)
        mock_broadcast = self._run(self._archive)
        self.assert_one_reload(mock_broadcast)
        # The blocker's own frame is unchanged.
        self.assertEqual(len(self._frames(mock_broadcast, "card.archived")), 1)

    def test_unarchive_above_the_cap_sends_one_reload_frame(self):
        self._peers(CAP + 1)
        self._run(self._archive)
        BoardEvent.objects.all().delete()
        mock_broadcast = self._run(lambda: self.assertEqual(self.client.post(
            f"/api/v1/boards/{self.board.pk}/cards/{self.blocker.pk}/unarchive/"
        ).status_code, 200))
        self.assert_one_reload(mock_broadcast)

    def test_delete_above_the_cap_sends_one_reload_frame(self):
        self._peers(CAP + 1)
        mock_broadcast = self._run(lambda: self.assertEqual(self.client.delete(
            f"/api/v1/boards/{self.board.pk}/cards/{self.blocker.pk}/"
        ).status_code, 204))
        self.assert_one_reload(mock_broadcast)
        self.assertEqual(len(self._frames(mock_broadcast, "card.deleted")), 1)

    def test_container_delete_above_the_cap_sends_one_reload_frame(self):
        # Deleting column A takes the blocker; its 101 peers in column B survive.
        self._peers(CAP + 1)
        mock_broadcast = self._run(lambda: self.assertEqual(self.client.delete(
            f"/api/v1/boards/{self.board.pk}/columns/{self.col.pk}/"
        ).status_code, 204))
        self.assert_one_reload(mock_broadcast)
        self.assertEqual(len(self._frames(mock_broadcast, "column.deleted")), 1)

    def test_container_delete_at_the_cap_keeps_a_frame_per_peer(self):
        peers = self._peers(CAP)
        mock_broadcast = self._run(lambda: self.client.delete(
            f"/api/v1/boards/{self.board.pk}/columns/{self.col.pk}/"
        ))
        self.assert_per_card(mock_broadcast, peers)


class ServiceTests(_Fixture):
    def test_above_the_cap_renders_nothing_and_needs_no_render_callback(self):
        peers = sorted(self._peers(CAP + 1))
        render, render_many = MagicMock(), MagicMock()
        mock_broadcast = self._run(
            lambda: svc._broadcast_blocked_peers(self.board.pk, peers, self.owner, render, render_many)
        )
        render.assert_not_called()
        render_many.assert_not_called()
        self.assert_one_reload(mock_broadcast)
        # And with no callback at all, the reload frame still goes out.
        BoardEvent.objects.all().delete()
        mock_broadcast = self._run(
            lambda: svc._broadcast_blocked_peers(self.board.pk, peers, self.owner, None, None)
        )
        self.assert_one_reload(mock_broadcast)

    def test_repeated_ids_count_once_toward_the_cap(self):
        peers = sorted(self._peers(CAP))
        render_many = MagicMock(side_effect=lambda ids: [{"id": i} for i in sorted(set(ids))])
        mock_broadcast = self._run(lambda: svc._broadcast_blocked_peers(
            self.board.pk, peers + peers[:5], self.owner, None, render_many,
        ))
        self.assertEqual(len(self._frames(mock_broadcast, "card.updated")), CAP)
        self.assertEqual(self._frames(mock_broadcast, "card.bulk_updated"), [])

    def _parented_peers(self, n):
        """``n`` peers (blocked by ``self.blocker``), each the child of its own parent on a parent board."""
        from boards.models import CardParentLink
        pboard = Board.objects.create(name="Parents", owner=self.owner, cards_can_have_children=True)
        pcol = Column.objects.create(board=pboard, name="P", position=0)
        plane = Swimlane.objects.create(board=pboard, name="PL", position=0)
        self.board.cards_can_have_children = False
        self.board.save(update_fields=["cards_can_have_children"])
        peers = sorted(self._peers(n))
        parents = Card.objects.bulk_create([
            Card(board=pboard, column=pcol, swimlane=plane, title=f"parent {i}", position=i,
                 created_by=self.owner)
            for i in range(n)
        ])
        CardParentLink.objects.bulk_create([
            CardParentLink(parent=par, child_id=pid) for par, pid in zip(parents, peers)
        ])
        return pboard, peers, {p.pk for p in parents}

    def _ping_frames(self, pboard):
        rows = BoardEvent.objects.filter(board_id=pboard.pk)
        return (
            [r.data for r in rows.filter(event="card.children_changed")],
            [r.data for r in rows.filter(event="card.children_bulk_changed")],
        )

    def test_the_parents_are_bounded_above_the_cap_to_one_reload_per_parent_board(self):
        pboard, peers, _parents = self._parented_peers(CAP + 1)
        self._run(lambda: svc._broadcast_blocked_peers(self.board.pk, peers, self.owner, None, None))
        per_parent, bulk = self._ping_frames(pboard)
        self.assertEqual(per_parent, [])
        self.assertEqual(bulk, [{"parent_ids": [], "reload": True}])

    def test_the_parents_keep_a_ping_each_at_the_cap(self):
        pboard, peers, parents = self._parented_peers(CAP)
        self._run(lambda: svc._broadcast_blocked_peers(self.board.pk, peers, self.owner, None, None))
        per_parent, bulk = self._ping_frames(pboard)
        self.assertEqual({d["parent_id"] for d in per_parent}, parents)
        self.assertEqual(len(per_parent), CAP)
        self.assertEqual(bulk, [])

    def _sibling_frames(self, n):
        """Run a blocker write with ``n`` parents that each have a second child; return the mock."""
        from boards.models import CardParentLink
        pboard, peers, parents = self._parented_peers(n)
        extras = Card.objects.bulk_create([
            Card(board=self.board, column=self.col, swimlane=self.lane, title=f"extra {i}",
                 position=i, created_by=self.owner)
            for i in range(n)
        ])
        by_title = {c.title: c for c in Card.objects.filter(board=pboard)}
        CardParentLink.objects.bulk_create([
            CardParentLink(parent=by_title[f"parent {i}"], child=extras[i]) for i in range(n)
        ])
        mock_broadcast = self._run(
            lambda: svc._broadcast_blocked_peers(self.board.pk, peers, self.owner, None, None)
        )
        return pboard, [
            c for c in mock_broadcast.call_args_list if c.args[1] == "card.parent_changed"
        ]

    def test_sibling_frames_keep_a_frame_per_parent_at_the_cap(self):
        pboard, calls = self._sibling_frames(CAP)
        self.assertEqual(len(calls), CAP)
        for c in calls:
            self.assertTrue(c.args[2]["siblings"])
            self.assertEqual(c.kwargs["audience_board_id"], pboard.pk)

    def test_sibling_frames_above_the_cap_are_one_reload_for_the_pair(self):
        pboard, calls = self._sibling_frames(CAP + 1)
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0].args[0], self.board.pk)
        self.assertEqual(calls[0].args[2], RELOAD)
        self.assertEqual(calls[0].kwargs["audience_board_id"], pboard.pk)

    def test_the_event_is_registered_and_subscribable(self):
        from webhooks.models import SUBSCRIBABLE_EVENT_TYPES
        self.assertEqual(broadcast.EVT_CARD_BULK_UPDATED, "card.bulk_updated")
        self.assertIn("card.bulk_updated", broadcast.BOARD_CHANNEL_EVENTS)
        self.assertIn("card.bulk_updated", SUBSCRIBABLE_EVENT_TYPES)
        self.assertNotIn("card.bulk_updated", broadcast.INTENTIONALLY_UNHANDLED_BOARD_EVENTS)
