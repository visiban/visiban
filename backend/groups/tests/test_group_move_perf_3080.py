"""Group move costs that grew with data size (#3080).

- The preview's card scan judges (board, assignee) pairs, counts the
  affected cards with one aggregate and reads at most ``UNASSIGN_MAX_CARDS + 1``
  ids, so its query count and row count do not follow the card count.
- "See who" (``move-preview/people/``) computes only the people sets: it reads
  no board or card row.
- "Unassign now" and its undo render the ``card.updated`` frames in one pass
  per board, after the writes and still under the lock, with one activity row
  and one frame per card as before.
"""
import re
from unittest import mock

from django.core.cache import cache
from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext

from boards.models import CardActivity
from boards.tests.test_reassignment_3033 import _board, _card
from boards.views import _helpers as board_helpers
from groups import access_diff
from groups.access_diff import compute_access_diff
from groups.models import Group, GroupHistoryEntry, GroupMembership
from groups.serializers import _PARENT_CHAIN_RELATED
from groups.tests.test_group_move_ui_3031 import MEMBER, _client, _Tree


def _reads(sql, table):
    """True when ``sql`` reads ``table`` itself, not as an aliased count subquery (``FROM "boards" U0``)."""
    return re.search(rf'FROM "{table}"(?! [A-Z]\d)', sql) is not None


def _loaded(group):
    return Group.objects.select_related(*_PARENT_CHAIN_RELATED).get(pk=group.pk)


class PreviewCardScanTests(_Tree, TestCase):
    def setUp(self):
        cache.clear()
        self.build()

    def _preview_queries(self):
        cache.clear()
        with CaptureQueriesContext(connection) as ctx:
            r = self.preview(self.backend.pk)
        self.assertEqual(r.status_code, 200, r.content)
        return len(ctx), r.json()

    def test_query_count_is_flat_in_the_cards_of_one_assignee(self):
        small, body = self._preview_queries()
        self.assertEqual(body["cards_assigned_to_losers"], 1)
        for i in range(12):
            _card(self.board, f"plat {i}", assignee=self.plat)
        big, body = self._preview_queries()
        self.assertEqual(body["cards_assigned_to_losers"], 13)
        self.assertEqual(big, small)

    def test_card_scan_reads_pairs_not_card_rows(self):
        for i in range(5):
            _card(self.board, f"plat {i}", assignee=self.plat)
        with CaptureQueriesContext(connection) as ctx:
            compute_access_diff(_loaded(self.team), _loaded(self.backend))
        card_reads = [q["sql"] for q in ctx if _reads(q["sql"], "cards")]
        # One DISTINCT pair read, one COUNT, one bounded id read.
        self.assertEqual(len(card_reads), 3, card_reads)
        self.assertIn("DISTINCT", card_reads[0])
        self.assertIn("COUNT(", card_reads[1])
        self.assertIn("LIMIT", card_reads[2])

    def test_ids_are_capped_and_the_count_is_full(self):
        for i in range(5):
            _card(self.board, f"plat {i}", assignee=self.plat)
        with mock.patch.object(access_diff, "UNASSIGN_MAX_CARDS", 2):
            diff = compute_access_diff(_loaded(self.team), _loaded(self.backend))
        self.assertEqual(diff.unassign_card_count, 6)
        self.assertEqual(len(diff.unassign_card_ids), 3)
        self.assertEqual(list(diff.unassign_card_ids), sorted(diff.unassign_card_ids))
        self.assertIn(self.plat_card.pk, diff.unassign_card_ids)

    def test_no_affected_pair_reads_no_card_ids(self):
        # Moving under Root's other child where plat is also a member: nobody loses.
        GroupMembership.objects.create(group=self.backend, user=self.plat, role=MEMBER)
        with CaptureQueriesContext(connection) as ctx:
            diff = compute_access_diff(_loaded(self.team), _loaded(self.backend))
        self.assertEqual((diff.unassign_card_count, diff.unassign_card_ids), (0, ()))
        self.assertEqual(sum(1 for q in ctx if _reads(q["sql"], "cards")), 1)

    def test_over_cap_move_refusal_reports_the_full_count(self):
        for i in range(3):
            _card(self.board, f"plat {i}", assignee=self.plat)
        with mock.patch.object(access_diff, "UNASSIGN_MAX_CARDS", 1):
            r = self.move(self.backend.pk, card_assignment="unassign")
        self.assertEqual(r.status_code, 400, r.content)
        self.assertEqual((r.json()["count"], r.json()["max"]), (4, 1))

    def test_keep_flag_records_the_full_count(self):
        for i in range(3):
            _card(self.board, f"plat {i}", assignee=self.plat)
        with mock.patch.object(access_diff, "UNASSIGN_MAX_CARDS", 1):
            r = self.move(self.backend.pk)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(GroupHistoryEntry.objects.get().cards_affected, 4)


class SeeWhoNarrowTests(_Tree, TestCase):
    def setUp(self):
        cache.clear()
        self.build()

    def test_people_reads_no_board_or_card_rows(self):
        for i in range(5):
            _card(self.board, f"plat {i}", assignee=self.plat)
        cache.clear()
        with CaptureQueriesContext(connection) as ctx:
            r = _client(self.mover).get(
                f"/api/v1/groups/{self.team.pk}/move-preview/people/",
                {"parent": self.backend.pk, "change": "lost"},
            )
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual([p["id"] for p in r.json()["results"]], [self.plat.pk])
        touched = [q["sql"] for q in ctx if _reads(q["sql"], "cards") or _reads(q["sql"], "boards")]
        self.assertEqual(touched, [])

    def test_people_query_count_is_flat_in_cards(self):
        url = f"/api/v1/groups/{self.team.pk}/move-preview/people/"
        params = {"parent": self.backend.pk, "change": "lost"}
        cache.clear()
        with CaptureQueriesContext(connection) as small:
            _client(self.mover).get(url, params)
        for i in range(8):
            _card(self.board, f"plat {i}", assignee=self.plat)
        cache.clear()
        with CaptureQueriesContext(connection) as big:
            _client(self.mover).get(url, params)
        self.assertEqual(len(big), len(small))

    def test_people_only_diff_matches_the_full_people_sets(self):
        full = compute_access_diff(_loaded(self.team), _loaded(self.backend))
        narrow = compute_access_diff(_loaded(self.team), _loaded(self.backend), people_only=True)
        for field in ("lost_user_ids", "gained_user_ids", "role_changed_user_ids", "unchanged_user_ids"):
            self.assertEqual(getattr(narrow, field), getattr(full, field), field)
        self.assertEqual((narrow.unassign_card_ids, narrow.unassign_card_count), ((), 0))


class BulkRenderTests(_Tree, TestCase):
    def setUp(self):
        cache.clear()
        self.build()
        self.extra = [_card(self.board, f"plat {i}", assignee=self.plat) for i in range(3)]

    def _card_updated_frames(self, recorded):
        return [c for c in recorded.call_args_list if c.args[1] == "card.updated"]

    def test_unassign_renders_once_per_board_with_one_frame_and_activity_per_card(self):
        real = board_helpers.render_card_payloads
        with mock.patch.object(board_helpers, "render_card_payloads", side_effect=real) as render, \
                mock.patch("boards.broadcast.record_board_event", return_value=1) as recorded:
            r = self.move(self.backend.pk, card_assignment="unassign")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["cards_unassigned"], 4)
        self.assertEqual(render.call_count, 1)
        self.assertEqual(sorted(render.call_args.args[1]), sorted([self.plat_card.pk, *[c.pk for c in self.extra]]))
        frames = self._card_updated_frames(recorded)
        self.assertEqual(len(frames), 4)
        self.assertTrue(all(f.args[2]["assignee"] is None for f in frames), [f.args[2].get("assignee") for f in frames])
        self.assertEqual(
            CardActivity.objects.filter(event_type=CardActivity.EventType.ASSIGNEE_CHANGE).count(), 4,
        )

    def test_undo_restore_renders_once_per_board(self):
        r = self.move(self.backend.pk, card_assignment="unassign")
        entry_id = r.json()["history_entry_id"]
        real = board_helpers.render_card_payloads
        with mock.patch.object(board_helpers, "render_card_payloads", side_effect=real) as render, \
                mock.patch("boards.broadcast.record_board_event", return_value=1) as recorded:
            undo = _client(self.mover).post(f"/api/v1/groups/{self.team.pk}/history/{entry_id}/undo/")
        self.assertEqual(undo.status_code, 201, undo.content)
        self.assertEqual(render.call_count, 1)
        frames = self._card_updated_frames(recorded)
        self.assertEqual(len(frames), 4)
        self.assertTrue(all(f.args[2]["assignee"] is not None for f in frames))

    def test_bulk_render_query_count_is_flat_in_cards(self):
        """The deferred frames cost one render pass per board, whatever the card count."""
        from boards.services.cards import record_card_updated_frames

        ids = [self.plat_card.pk, *[c.pk for c in self.extra]]
        with mock.patch("boards.broadcast.record_board_event", return_value=1) as recorded:
            with CaptureQueriesContext(connection) as one:
                record_card_updated_frames(self.board, ids[:1], self.mover.pk, board_helpers.render_card_payloads)
            with CaptureQueriesContext(connection) as four:
                record_card_updated_frames(self.board, ids, self.mover.pk, board_helpers.render_card_payloads)
        self.assertEqual(len(four), len(one))
        self.assertEqual(recorded.call_count, 5)
        with CaptureQueriesContext(connection) as none:
            record_card_updated_frames(self.board, [], self.mover.pk, board_helpers.render_card_payloads)
        self.assertEqual(len(none), 0)


class UnassignQueryCountTests(_Tree, TestCase):
    """The total query cost of ``_unassign_cards`` across N cards (#3080 perf gate).

    Each card still costs its own row lock and ``update_card``'s per-card
    work (the savepoint, its re-reads, the two writes, the reload, the
    ``assignee_change`` activity row and the parent-link read), the same as a
    manual unassign, so the total grows with N. What must not grow is that
    per-card cost: the board locks, the access snapshot, the render pass and
    the undo rows are paid once per call or once per board.
    """

    # Measured on this branch. A new per-card read shows up here as a
    # higher number; lower it when update_card gets cheaper.
    PER_CARD_QUERIES = 13

    def setUp(self):
        cache.clear()
        self.build()
        # Keep the cards assigned through the move, then unassign them
        # directly: plat has lost access, so every card qualifies.
        r = self.move(self.backend.pk)
        self.assertEqual(r.status_code, 200, r.content)
        self.entry = GroupHistoryEntry.objects.get()
        self.board_two = _board("Team board two", self.mover, group=self.team)

    def _cost(self, per_board, boards):
        from groups.moves import _unassign_cards

        ids = [
            _card(board, f"plat q{per_board}.{board.pk}.{i}", assignee=self.plat).pk
            for board in boards for i in range(per_board)
        ]
        cache.clear()
        real = board_helpers.render_card_payloads
        with mock.patch("boards.broadcast.record_board_event", return_value=1) as recorded, \
                mock.patch.object(board_helpers, "render_card_payloads", side_effect=real) as render, \
                CaptureQueriesContext(connection) as ctx:
            done = _unassign_cards(self.entry, ids, self.mover)
        self.assertEqual(done, len(ids))
        frames = [c for c in recorded.call_args_list if c.args[1] == "card.updated"]
        self.assertEqual(len(frames), len(ids))
        self.assertEqual(render.call_count, len(boards))
        return len(ctx), render

    def test_total_is_linear_with_a_pinned_per_card_cost(self):
        one, _ = self._cost(1, [self.board])
        two, _ = self._cost(2, [self.board])
        five, _ = self._cost(5, [self.board])
        self.assertEqual((two - one, five - one), (self.PER_CARD_QUERIES, 4 * self.PER_CARD_QUERIES), (one, two, five))

    def test_two_boards_render_once_each_and_cost_only_the_per_card_queries_more(self):
        one_each, _ = self._cost(1, [self.board, self.board_two])
        three_each, render = self._cost(3, [self.board, self.board_two])
        self.assertEqual(three_each - one_each, 4 * self.PER_CARD_QUERIES)
        # One render pass per board, in board pk order, each with only its own cards.
        rendered = [(c.args[0].pk, len(c.args[1])) for c in render.call_args_list]
        self.assertEqual(rendered, sorted([(self.board.pk, 3), (self.board_two.pk, 3)]))

    def test_two_boards_in_one_move_render_once_per_board(self):
        _card(self.board_two, "plat two", assignee=self.plat)
        undo = _client(self.mover).post(f"/api/v1/groups/{self.team.pk}/history/{self.entry.pk}/undo/")
        self.assertEqual(undo.status_code, 201, undo.content)
        real = board_helpers.render_card_payloads
        with mock.patch.object(board_helpers, "render_card_payloads", side_effect=real) as render, \
                mock.patch("boards.broadcast.record_board_event", return_value=1):
            r = self.move(self.backend.pk, card_assignment="unassign")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["cards_unassigned"], 2)
        self.assertEqual(
            [c.args[0].pk for c in render.call_args_list], sorted([self.board.pk, self.board_two.pk]),
        )
