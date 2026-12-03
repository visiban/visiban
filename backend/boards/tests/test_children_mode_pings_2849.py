"""More child-board writes that change what Children mode shows ping the parent board.

Follow-ups to #2654:

- #2849: a card with no parent created, moved to another column, archived,
  restored or deleted on a child board changes a column ``card_count``. The
  child board sends each parent board ONE ``card.children_bulk_changed
  {"parent_ids": [], "recheck_after_s": N}``, at most once per window.
- #2850: a child moved to another lane, or reordered in its column, sends the
  parent's board ``card.children_changed {parent_id}`` (no sibling ping).
- #2851: deleting a user who is the assignee of child cards sends the same
  ping, with one reload frame per parent board above the 100-parent cap.
"""
from unittest.mock import patch

from django.core.cache import cache
from django.db import transaction

from boards.models import Board, BoardMembership, Card, CardParentLink, Swimlane
from boards.services import card_links
from boards.tests.test_children_mode_pings_2654 import BULK, CHILDREN, SIBLINGS, _Fixture
from boards.tests.test_planned_children_2371 import PATCH_BROADCAST, client_for

WINDOW = card_links.CHILD_COUNTS_PING_WINDOW_S
COUNTS_FRAME = {"parent_ids": [], "recheck_after_s": WINDOW}


def _key(board):
    return f"children-counts-ping:{board.pk}"


class _CountsFixture(_Fixture):
    def setUp(self):
        super().setUp()
        # The fixture's own writes opened a window; each test starts with none.
        cache.delete(_key(self.cboard))
        self.addCleanup(cache.delete, _key(self.cboard))

    def counts_frames(self, frames):
        return [f for f in frames if f[1] == BULK]

    def api(self, method, path, body=None):
        c = client_for(self.owner)
        url = f"/api/v1/boards/{self.cboard.pk}/{path}"
        return getattr(c, method)(url, body, format="json") if body is not None else getattr(c, method)(url)

    def move(self, card, column, lane, position=0):
        return self.api("post", f"cards/{card.pk}/move/", {
            "column_id": column.pk, "swimlane_id": lane.pk, "position": position,
        })


class ParentlessCardCountPingTests(_CountsFixture):
    """#2849: column counts that cards with no parent change."""

    def test_create_pings_each_parent_board_once(self):
        frames = self.sent(lambda: self.api("post", "cards/", {
            "title": "New", "column": self.todo.pk, "swimlane": self.clane.pk,
        }))
        self.assertEqual(self.counts_frames(frames), [(self.pboard.pk, BULK, COUNTS_FRAME)])
        self.assertEqual(self.only(frames, CHILDREN, SIBLINGS), [])

    def test_move_to_another_column_pings(self):
        frames = self.sent(lambda: self.move(self.loose, self.doing, self.clane))
        self.assertEqual(self.counts_frames(frames), [(self.pboard.pk, BULK, COUNTS_FRAME)])

    def test_archive_restore_and_delete_ping(self):
        frames = self.sent(lambda: self.api("post", f"cards/{self.loose.pk}/archive/", {}))
        self.assertEqual(self.counts_frames(frames), [(self.pboard.pk, BULK, COUNTS_FRAME)], "archive")
        cache.delete(_key(self.cboard))
        frames = self.sent(lambda: self.api("post", f"cards/{self.loose.pk}/unarchive/", {}))
        self.assertEqual(self.counts_frames(frames), [(self.pboard.pk, BULK, COUNTS_FRAME)], "restore")
        cache.delete(_key(self.cboard))
        frames = self.sent(lambda: self.api("delete", f"cards/{self.loose.pk}/"))
        self.assertEqual(self.counts_frames(frames), [(self.pboard.pk, BULK, COUNTS_FRAME)], "delete")

    def test_a_reorder_in_the_same_column_changes_no_count(self):
        Card.objects.create(board=self.cboard, column=self.doing, swimlane=self.clane, title="A")
        Card.objects.create(board=self.cboard, column=self.doing, swimlane=self.clane, title="B")
        loose = Card.objects.create(board=self.cboard, column=self.doing, swimlane=self.clane, title="C")
        frames = self.sent(lambda: self.move(loose, self.doing, self.clane, position=0))
        self.assertEqual(self.counts_frames(frames), [])

    def test_writes_inside_one_window_send_one_frame(self):
        # The throttle: a burst of writes is one frame. The frame's
        # recheck_after_s makes the client read once more when the window ends,
        # which covers the writes this suppressed.
        first = self.sent(lambda: self.move(self.loose, self.doing, self.clane))
        second = self.sent(lambda: self.move(self.loose, self.todo, self.clane))
        self.assertEqual(len(self.counts_frames(first)), 1)
        self.assertEqual(self.counts_frames(second), [])
        # Positive control: once the window ends (the key expires), the next write pings again.
        cache.delete(_key(self.cboard))
        third = self.sent(lambda: self.move(self.loose, self.doing, self.clane))
        self.assertEqual(self.counts_frames(third), [(self.pboard.pk, BULK, COUNTS_FRAME)])

    def test_the_window_is_the_cache_key_lifetime(self):
        with patch.object(cache, "add", wraps=cache.add) as add, patch(PATCH_BROADCAST), \
                self.captureOnCommitCallbacks(execute=True):
            card_links.announce_child_board_counts_changed(self.cboard, actor_id=None)
        add.assert_called_once_with(_key(self.cboard), 1, timeout=WINDOW)

    def test_a_rolled_back_write_sends_nothing_and_leaves_the_window_closed(self):
        with patch(PATCH_BROADCAST) as bc, self.captureOnCommitCallbacks(execute=True):
            try:
                with transaction.atomic():
                    card_links.announce_child_board_counts_changed(self.cboard, actor_id=None)
                    raise RuntimeError("roll back")
            except RuntimeError:
                pass
        bc.assert_not_called()
        self.assertIsNone(cache.get(_key(self.cboard)))
        # Positive control: the same call, committed, sends.
        frames = self.sent(lambda: card_links.announce_child_board_counts_changed(self.cboard, actor_id=None))
        self.assertEqual(frames, [(self.pboard.pk, BULK, COUNTS_FRAME)])

    def test_a_cache_error_still_sends(self):
        with patch.object(cache, "add", side_effect=ConnectionError("cache down")):
            frames = self.sent(lambda: card_links.announce_child_board_counts_changed(self.cboard, actor_id=None))
        self.assertEqual(frames, [(self.pboard.pk, BULK, COUNTS_FRAME)])

    def test_parent_tier_reads_nothing_and_registers_nothing(self):
        with self.assertNumQueries(0), self.captureOnCommitCallbacks() as callbacks:
            card_links.announce_child_board_counts_changed(self.pboard, actor_id=None)
        self.assertEqual(callbacks, [])

    def test_a_board_with_no_linked_children_pings_nothing(self):
        lonely = Board.objects.create(name="Lonely", owner=self.owner)
        self.addCleanup(cache.delete, _key(lonely))
        frames = self.sent(lambda: card_links.announce_child_board_counts_changed(lonely, actor_id=None))
        self.assertEqual(frames, [])
        # No frame went out, so no window stays open to suppress a later write.
        self.assertIsNone(cache.get(_key(lonely)))

    def test_a_failed_send_releases_the_window_and_still_raises(self):
        with patch.object(card_links._broadcast, "record_board_event", side_effect=RuntimeError("down")):
            with self.assertRaises(RuntimeError):
                card_links._send_child_board_counts_ping(self.cboard.pk, None)
        self.assertIsNone(cache.get(_key(self.cboard)))
        # The next write sends.
        frames = self.sent(lambda: card_links.announce_child_board_counts_changed(self.cboard, actor_id=None))
        self.assertEqual(frames, [(self.pboard.pk, BULK, COUNTS_FRAME)])

    def test_the_frame_carries_no_count_name_or_id(self):
        frames = self.sent(lambda: self.move(self.loose, self.doing, self.clane))
        (_board, _evt, data), = self.counts_frames(frames)
        self.assertEqual(set(data), {"parent_ids", "recheck_after_s"})


class ChildLaneAndReorderPingTests(_CountsFixture):
    """#2850: Children mode shows each child's lane and lists children in position order."""

    def setUp(self):
        super().setUp()
        self.lane2 = Swimlane.objects.create(board=self.cboard, name="Team 2", position=1)
        self.second = Card.objects.get(board=self.cboard, title="Second")

    def test_lane_only_move_pings_the_parent_once_and_no_sibling(self):
        frames = self.sent(lambda: self.move(self.child, self.todo, self.lane2))
        self.assertEqual(self.only(frames, CHILDREN), [(self.pboard.pk, CHILDREN, {"parent_id": self.parent.pk})])
        self.assertEqual(self.only(frames, SIBLINGS), [])
        self.assertEqual(self.counts_frames(frames), [], "a lane change moves no column count")

    def test_same_column_reorder_pings_the_parent_once(self):
        child = Card.objects.get(pk=self.child.pk)
        second = Card.objects.get(pk=self.second.pk)
        self.assertEqual((child.column_id, child.swimlane_id), (second.column_id, second.swimlane_id))
        target = max(child.position, second.position)
        mover = child if child.position < target else second
        frames = self.sent(lambda: self.move(mover, self.todo, self.clane, position=target))
        self.assertEqual(self.only(frames, CHILDREN), [(self.pboard.pk, CHILDREN, {"parent_id": self.parent.pk})])
        self.assertEqual(self.only(frames, SIBLINGS), [])

    def test_a_move_to_the_same_cell_and_position_pings_nothing(self):
        child = Card.objects.get(pk=self.child.pk)
        frames = self.sent(lambda: self.move(child, self.todo, self.clane, position=child.position))
        self.assertEqual(self.only(frames, CHILDREN, BULK), [])

    def test_a_parentless_card_reorder_pings_nothing(self):
        Card.objects.create(board=self.cboard, column=self.doing, swimlane=self.clane, title="A")
        loose = Card.objects.create(board=self.cboard, column=self.doing, swimlane=self.clane, title="B")
        frames = self.sent(lambda: self.move(loose, self.doing, self.clane, position=0))
        self.assertEqual(self.only(frames, CHILDREN, BULK), [])


class DeletedAssigneePingTests(_Fixture):
    """#2851: deleting a user clears Card.assignee (SET_NULL) on their child cards."""

    def setUp(self):
        super().setUp()
        self.gone = self.member("gone_2851", child=BoardMembership.Role.MEMBER)
        Card.objects.filter(pk=self.child.pk).update(assignee=self.gone)

    def test_deleting_the_assignee_pings_the_parent_board_once(self):
        frames = self.sent(lambda: self.gone.delete() and None)
        self.assertEqual(self.only(frames, CHILDREN, BULK), [(self.pboard.pk, CHILDREN, {"parent_id": self.parent.pk})])
        self.assertIsNone(Card.objects.get(pk=self.child.pk).assignee_id)

    def test_archived_and_parentless_cards_and_other_users_ping_nothing(self):
        Card.objects.filter(pk=self.child.pk).update(archived_at=self.child.created_at)
        Card.objects.filter(pk=self.loose.pk).update(assignee=self.gone)
        frames = self.sent(lambda: self.gone.delete() and None)
        self.assertEqual(self.only(frames, CHILDREN, BULK), [])
        frames = self.sent(lambda: self.sam.delete() and None)
        self.assertEqual(self.only(frames, CHILDREN, BULK), [])

    def test_a_rolled_back_deletion_sends_nothing(self):
        with patch(PATCH_BROADCAST) as bc, self.captureOnCommitCallbacks(execute=True):
            try:
                with transaction.atomic():
                    self.gone.delete()
                    raise RuntimeError("roll back")
            except RuntimeError:
                pass
        bc.assert_not_called()

    def test_above_100_parents_on_one_board_sends_one_reload_frame(self):
        # 101 parents on one parent board, each with one child the user is
        # assigned: one reload frame, not 101 pings (the #2654 bulk bound).
        cap = card_links.CONTAINER_RENAME_ID_CAP
        self.assertEqual(cap, 100)
        parents = [
            Card.objects.create(board=self.pboard, column=self.parent.column, swimlane=self.parent.swimlane, title=f"P{i}")
            for i in range(cap + 1)
        ]
        kids = [
            Card.objects.create(board=self.cboard, column=self.todo, swimlane=self.clane, title=f"K{i}", assignee=self.gone)
            for i in range(cap + 1)
        ]
        CardParentLink.objects.bulk_create([CardParentLink(parent=p, child=k) for p, k in zip(parents, kids)])
        frames = self.sent(lambda: self.gone.delete() and None)
        self.assertEqual(self.only(frames, CHILDREN, BULK), [(self.pboard.pk, BULK, {"parent_ids": [], "reload": True})])

    def test_exactly_100_parents_still_lists_each_parent(self):
        cap = card_links.CONTAINER_RENAME_ID_CAP
        parents = [
            Card.objects.create(board=self.pboard, column=self.parent.column, swimlane=self.parent.swimlane, title=f"P{i}")
            for i in range(cap - 1)
        ]
        kids = [
            Card.objects.create(board=self.cboard, column=self.todo, swimlane=self.clane, title=f"K{i}", assignee=self.gone)
            for i in range(cap - 1)
        ]
        CardParentLink.objects.bulk_create([CardParentLink(parent=p, child=k) for p, k in zip(parents, kids)])
        frames = self.only(self.sent(lambda: self.gone.delete() and None), CHILDREN, BULK)
        # 99 new parents + the fixture's parent = 100: at the cap, one ping each.
        self.assertEqual(len(frames), cap)
        self.assertEqual({f[1] for f in frames}, {CHILDREN})


class OtherCountWritePathTests(_CountsFixture):
    """#2849 broadcast-check: a lane delete and the Django admin's card writes also send the counts frame."""

    def setUp(self):
        from django.contrib import admin as django_admin
        from django.test import RequestFactory

        super().setUp()
        self.site = django_admin.site
        self.request = RequestFactory().post("/")
        self.request.user = self.owner

    def test_rest_swimlane_delete_with_cards_pings(self):
        lane2 = Swimlane.objects.create(board=self.cboard, name="Doomed", position=1)
        Card.objects.create(board=self.cboard, column=self.todo, swimlane=lane2, title="Gone")
        frames = self.sent(lambda: self.api("delete", f"swimlanes/{lane2.pk}/"))
        self.assertEqual(self.counts_frames(frames), [(self.pboard.pk, BULK, COUNTS_FRAME)])

    def test_admin_card_delete_and_bulk_delete_ping(self):
        from boards.admin import CardAdmin

        def one():
            with transaction.atomic():
                CardAdmin(Card, self.site).delete_model(self.request, Card.objects.get(pk=self.loose.pk))
        self.assertEqual(self.counts_frames(self.sent(one)), [(self.pboard.pk, BULK, COUNTS_FRAME)])
        cache.delete(_key(self.cboard))
        a = Card.objects.create(board=self.cboard, column=self.todo, swimlane=self.clane, title="A")
        b = Card.objects.create(board=self.cboard, column=self.todo, swimlane=self.clane, title="B")

        def bulk():
            CardAdmin(Card, self.site).delete_queryset(self.request, Card.objects.filter(pk__in=[a.pk, b.pk]))
        self.assertEqual(self.counts_frames(self.sent(bulk)), [(self.pboard.pk, BULK, COUNTS_FRAME)])

    def test_admin_card_lane_change_pings_the_parent(self):
        from boards.admin import CardAdmin

        lane2 = Swimlane.objects.create(board=self.cboard, name="Team 2", position=1)
        card = Card.objects.get(pk=self.child.pk)
        card.swimlane = lane2

        class _Form:
            changed_data = ["swimlane"]

        def run():
            with transaction.atomic():
                CardAdmin(Card, self.site).save_model(self.request, card, _Form(), True)
        frames = self.sent(run)
        self.assertIn((self.pboard.pk, CHILDREN, {"parent_id": self.parent.pk}), self.only(frames, CHILDREN))

    def test_admin_card_board_move_pings_for_both_boards(self):
        from boards.admin import CardAdmin

        other = Board.objects.create(name="Other", owner=self.owner)
        column = other.columns.create(name="To do", position=0)
        lane = Swimlane.objects.create(board=other, name="L", position=0)
        card = Card.objects.get(pk=self.loose.pk)
        card.board, card.column, card.swimlane = other, column, lane

        class _Form:
            changed_data = ["board", "column", "swimlane"]

        def run():
            with transaction.atomic():
                CardAdmin(Card, self.site).save_model(self.request, card, _Form(), True)
        with patch.object(card_links, "announce_child_boards_counts_changed",
                          wraps=card_links.announce_child_boards_counts_changed) as announce:
            frames = self.sent(run)
        announce.assert_called_once_with([self.cboard.pk, other.pk], actor_id=self.owner.pk)
        self.assertEqual(self.counts_frames(frames), [(self.pboard.pk, BULK, COUNTS_FRAME)])

    def test_ids_helper_reads_nothing_for_no_ids_and_skips_parent_tiers(self):
        with self.assertNumQueries(0):
            card_links.announce_child_boards_counts_changed([], actor_id=None)
        frames = self.sent(lambda: card_links.announce_child_boards_counts_changed(
            [self.pboard.pk, self.cboard.pk], actor_id=None,
        ))
        self.assertEqual(frames, [(self.pboard.pk, BULK, COUNTS_FRAME)])
