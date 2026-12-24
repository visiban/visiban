"""Home's live stale and blocked counts (#3186).

``GET /api/v1/boards/attention-counts/?ids=`` counts open stale and blocked
cards for every board the caller can open, with auto health on or off, from
the same rule as auto health's ``lane_counts`` (a parity test pins them).
"""

import datetime
from unittest.mock import patch

from django.core.cache import cache
from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from boards.models import Board, Card, CardMovement, CardRelation, Column, Swimlane
from boards.services.health_compute import (
    ATTENTION_COUNTS_MAX_BOARDS,
    attention_counts_for_boards,
    lane_counts,
)
from boards.services.staleness import StaleRule
from boards.tests.conftest import _make_board, _make_card, _make_column, _make_membership, _make_user

URL = "/api/v1/boards/attention-counts/"


def _age(card, days):
    """Make ``card`` ``days`` old with no movement history (its stale clock is its creation)."""
    Card.objects.filter(pk=card.pk).update(created_at=timezone.now() - datetime.timedelta(days=days))


class _Boards:
    def _board(self, owner, name="B", *, auto=False, **kwargs):
        board = _make_board(owner, name=name, health_auto_enabled=auto, staleness_threshold_days=7, **kwargs)
        todo = _make_column(board, "Todo", 0)
        done = _make_column(board, "Done", 1, is_done=True)
        lane = Swimlane.objects.create(board=board, name="Lane", position=0)
        return board, todo, done, lane


class AttentionCountsServiceTests(_Boards, TestCase):
    def setUp(self):
        self.owner = _make_user("ac_owner")
        self.board, self.todo, self.done, self.lane = self._board(self.owner)

    def test_counts_on_a_board_without_auto_health(self):
        self.assertFalse(self.board.health_auto_enabled)
        stale = _make_card(self.todo, self.lane, title="old")
        _age(stale, 30)
        _make_card(self.todo, self.lane, title="fresh")
        _make_card(self.todo, self.lane, title="blocked", blocked_at=timezone.now())
        self.assertEqual(attention_counts_for_boards([self.board.pk])[self.board.pk], {"stale": 1, "blocked": 1})

    def test_done_and_archived_cards_never_count(self):
        old_done = _make_card(self.done, self.lane, title="done", blocked_at=timezone.now())
        _age(old_done, 30)
        archived = _make_card(self.todo, self.lane, title="arch", archived_at=timezone.now(), blocked_at=timezone.now())
        _age(archived, 30)
        self.assertEqual(attention_counts_for_boards([self.board.pk])[self.board.pk], {"stale": 0, "blocked": 0})

    def test_each_column_uses_its_own_threshold(self):
        quick = _make_column(self.board, "Review", 2, staleness_threshold_days=2)
        never = _make_column(self.board, "Parked", 3, never_stale=True)
        for column in (quick, never, self.todo):
            _age(_make_card(column, self.lane, title=column.name), 3)
        # 3 days: past Review's 2, under the board's 7, and Parked never goes stale.
        self.assertEqual(attention_counts_for_boards([self.board.pk])[self.board.pk]["stale"], 1)

    def test_a_card_blocked_by_an_active_same_board_card_counts_once(self):
        card = _make_card(self.todo, self.lane, title="waiting", blocked_at=timezone.now())
        for title in ("b1", "b2"):
            blocker = _make_card(self.todo, self.lane, title=title)
            CardRelation.objects.create(from_card=blocker, to_card=card, relation_type=CardRelation.Type.BLOCKS)
        self.assertEqual(attention_counts_for_boards([self.board.pk])[self.board.pk]["blocked"], 1)

    def test_an_archived_blocker_does_not_block(self):
        card = _make_card(self.todo, self.lane, title="waiting")
        blocker = _make_card(self.todo, self.lane, title="gone", archived_at=timezone.now())
        CardRelation.objects.create(from_card=blocker, to_card=card, relation_type=CardRelation.Type.BLOCKS)
        self.assertEqual(attention_counts_for_boards([self.board.pk])[self.board.pk]["blocked"], 0)

    def test_every_id_is_present_with_zeros_and_duplicates_collapse(self):
        empty, *_ = self._board(self.owner, "Empty")
        result = attention_counts_for_boards([empty.pk, self.board.pk, empty.pk])
        self.assertEqual(list(result), [empty.pk, self.board.pk])
        self.assertEqual(result[empty.pk], {"stale": 0, "blocked": 0})

    def test_no_ids_reads_nothing(self):
        with CaptureQueriesContext(connection) as ctx:
            self.assertEqual(attention_counts_for_boards([]), {})
        self.assertEqual(len(ctx.captured_queries), 0)

    def test_boards_are_counted_separately_with_their_own_defaults(self):
        strict, s_todo, _, s_lane = self._board(self.owner, "Strict")
        Board.objects.filter(pk=strict.pk).update(staleness_threshold_days=2)
        _age(_make_card(s_todo, s_lane, title="s"), 3)
        _age(_make_card(self.todo, self.lane, title="b"), 3)
        result = attention_counts_for_boards([self.board.pk, strict.pk])
        self.assertEqual(result[strict.pk]["stale"], 1)
        self.assertEqual(result[self.board.pk]["stale"], 0)

    def test_matches_auto_health_lane_counts(self):
        """Parity: the per-board sums equal ``lane_counts`` summed over lanes, for every board."""
        other, o_todo, o_done, _ = self._board(self.owner, "Other", auto=True)
        lane2 = Swimlane.objects.create(board=other, name="Lane 2", position=1)
        quick = _make_column(other, "Review", 2, staleness_threshold_days=1)
        cards = [
            (self.todo, self.lane, 10, {}), (self.todo, self.lane, 1, {"blocked_at": timezone.now()}),
            (self.done, self.lane, 40, {"blocked_at": timezone.now()}), (o_todo, lane2, 9, {}),
            (quick, lane2, 2, {}), (quick, lane2, 0, {}), (o_done, lane2, 30, {}),
            (o_todo, lane2, 8, {"archived_at": timezone.now()}),
        ]
        made = []
        for column, lane, days, extra in cards:
            card = _make_card(column, lane, title=f"c{len(made)}", **extra)
            _age(card, days)
            made.append(card)
        CardRelation.objects.create(from_card=made[3], to_card=made[4], relation_type=CardRelation.Type.BLOCKS)
        live = attention_counts_for_boards([self.board.pk, other.pk])
        for board in (self.board, other):
            per_lane = lane_counts(board).values()
            expected = {k: sum(c[k] for c in per_lane) for k in ("stale", "blocked")}
            self.assertEqual(live[board.pk], expected, board.name)
        self.assertEqual(live[other.pk], {"stale": 2, "blocked": 1})

    def test_matches_the_cards_own_is_stale_outside_done_columns(self):
        """The count is the number of open cards whose ``is_stale`` is true on the board read."""
        review = _make_column(self.board, "Review", 2, staleness_threshold_days=2)
        for column, days in ((self.todo, 10), (self.todo, 2), (review, 3), (review, 1), (self.done, 50)):
            _age(_make_card(column, self.lane, title=f"{column.name}{days}"), days)
        client = APIClient()
        client.force_authenticate(self.owner)
        full = client.get(f"/api/v1/boards/{self.board.pk}/full/").json()
        done_ids = {c["id"] for c in full["columns"] if c["is_done"]}
        cards = [c for lane in full["swimlanes"] for c in lane.get("cards", [])] or full.get("cards", [])
        header_stale = sum(1 for c in cards if c["is_stale"] and c["column"] not in done_ids)
        self.assertEqual(header_stale, 2)
        self.assertEqual(attention_counts_for_boards([self.board.pk])[self.board.pk]["stale"], header_stale)


class StaleRuleForBoardsTests(_Boards, TestCase):
    def setUp(self):
        self.owner = _make_user("sr_owner")
        self.board, self.todo, self.done, _ = self._board(self.owner)

    def test_cutoffs_equal_the_single_board_rule(self):
        now = timezone.now()
        columns = list(Column.objects.filter(board=self.board).select_related("board"))
        merged = StaleRule.for_boards(columns, now, skip_done=True)
        single = StaleRule.for_board(self.board, now, skip_done=True)
        self.assertEqual(merged.cutoffs, single.cutoffs)
        self.assertIsNone(merged.cutoff_for(self.done.pk))

    def test_belongs_to_no_board_and_an_unknown_column_is_never_stale(self):
        merged = StaleRule.for_boards([], timezone.now())
        self.assertIsNone(merged.board_id)
        self.assertIsNone(merged.cutoff_for(999999))

    def test_without_columns_it_raises(self):
        """Absent input (#1075): no columns must not mean "use some default"."""
        with self.assertRaises(ValueError):
            StaleRule.for_boards(None, timezone.now())


class AttentionCountsEndpointTests(_Boards, TestCase):
    def setUp(self):
        cache.clear()
        self.client = APIClient()
        self.owner = _make_user("ae_owner")
        self.board, self.todo, _, self.lane = self._board(self.owner, "Mine")
        _make_card(self.todo, self.lane, title="blocked", blocked_at=timezone.now())
        self.stranger = _make_user("ae_stranger")
        self.hidden, h_todo, _, h_lane = self._board(self.stranger, "Hidden")
        _make_card(h_todo, h_lane, title="hidden blocked", blocked_at=timezone.now())

    def get(self, ids):
        return self.client.get(URL, {"ids": ids})

    def test_unauthenticated_401(self):
        self.assertEqual(self.get(str(self.board.pk)).status_code, 401)

    def test_returns_counts_and_computed_at(self):
        self.client.force_authenticate(self.owner)
        before = timezone.now()
        response = self.get(str(self.board.pk))
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["results"], [{"board": self.board.pk, "stale": 0, "blocked": 1}])
        self.assertGreaterEqual(datetime.datetime.fromisoformat(body["computed_at"].replace("Z", "+00:00")), before)

    def test_boards_the_caller_cannot_open_are_left_out(self):
        """No counts and no error for a hidden or missing board: not an existence oracle."""
        self.client.force_authenticate(self.owner)
        missing = Board.objects.order_by("-pk").first().pk + 1000
        response = self.get(f"{self.hidden.pk},{self.board.pk},{missing}")
        self.assertEqual(response.status_code, 200)
        self.assertEqual([r["board"] for r in response.json()["results"]], [self.board.pk])
        self.assertEqual(self.get(f"{self.hidden.pk}").json()["results"], [])
        self.assertEqual(self.get(f"{missing}").json()["results"], [])

    def test_every_role_that_can_open_the_board_gets_counts(self):
        for role in ("viewer", "collaborator", "member", "admin"):
            user = _make_user(f"ae_{role}")
            _make_membership(self.hidden, user, role)
            self.client.force_authenticate(user)
            self.assertEqual(self.get(str(self.hidden.pk)).json()["results"][0]["blocked"], 1, role)

    def test_revoked_access_drops_the_board_at_once(self):
        """Access follows current membership, not anything cached since the last call."""
        from boards.models import BoardMembership

        user = _make_user("ae_revoked")
        _make_membership(self.hidden, user, "viewer")
        self.client.force_authenticate(user)
        self.assertEqual(len(self.get(str(self.hidden.pk)).json()["results"]), 1)
        BoardMembership.objects.filter(board=self.hidden, user=user).delete()
        self.assertEqual(self.get(str(self.hidden.pk)).json()["results"], [])

    def test_a_pending_password_or_username_change_is_refused(self):
        for flag in ("must_change_password", "must_change_username"):
            user = _make_user(f"ae_{flag}")
            setattr(user, flag, True)
            user.save(update_fields=[flag])
            self.client.force_authenticate(user)
            self.assertEqual(self.get(str(self.board.pk)).status_code, 403, flag)

    def test_group_inherited_access_counts(self):
        from groups.models import Group, GroupMembership

        group = Group.objects.create(name="Team", owner=self.stranger)
        Board.objects.filter(pk=self.hidden.pk).update(group=group)
        user = _make_user("ae_grouped")
        GroupMembership.objects.create(group=group, user=user, role=GroupMembership.Role.MEMBER)
        self.client.force_authenticate(user)
        self.assertEqual([r["board"] for r in self.get(str(self.hidden.pk)).json()["results"]], [self.hidden.pk])

    def test_a_stored_role_outside_the_choices_grants_nothing(self):
        """Fails closed like get_board_role, and blocks group inheritance too."""
        from boards.models import BoardMembership
        from groups.models import Group, GroupMembership

        user = _make_user("ae_bogus")
        BoardMembership.objects.create(board=self.hidden, user=user, role="bogus")
        self.client.force_authenticate(user)
        self.assertEqual(self.get(str(self.hidden.pk)).json()["results"], [])
        group = Group.objects.create(name="Bogus team", owner=self.stranger)
        Board.objects.filter(pk=self.hidden.pk).update(group=group)
        GroupMembership.objects.create(group=group, user=user, role=GroupMembership.Role.MEMBER)
        self.assertEqual(self.get(str(self.hidden.pk)).json()["results"], [])

    def test_group_access_flows_down_never_up(self):
        from groups.models import Group, GroupMembership

        parent = Group.objects.create(name="Parent", owner=self.stranger)
        child = Group.objects.create(name="Child", owner=self.stranger, parent=parent)
        Board.objects.filter(pk=self.hidden.pk).update(group=child)
        upper, *_ = self._board(self.stranger, "Upper")
        Board.objects.filter(pk=upper.pk).update(group=parent)
        ids = f"{self.hidden.pk},{upper.pk}"

        ancestor_viewer = _make_user("ae_ancestor")
        GroupMembership.objects.create(group=parent, user=ancestor_viewer, role=GroupMembership.Role.VIEWER)
        self.client.force_authenticate(ancestor_viewer)
        self.assertEqual([r["board"] for r in self.get(ids).json()["results"]], [self.hidden.pk, upper.pk])

        child_member = _make_user("ae_child")
        GroupMembership.objects.create(group=child, user=child_member, role=GroupMembership.Role.MEMBER)
        self.client.force_authenticate(child_member)
        # The parent group's board is out of reach from the subgroup (#1112).
        self.assertEqual([r["board"] for r in self.get(ids).json()["results"]], [self.hidden.pk])

        invalid = _make_user("ae_invalid_group")
        GroupMembership.objects.create(group=parent, user=invalid, role="bogus")
        self.client.force_authenticate(invalid)
        self.assertEqual(self.get(ids).json()["results"], [])

    def test_site_admin_with_all_content_access(self):
        self.client.force_authenticate(_make_user("ae_site", can_access_all_content=True))
        boards = [r["board"] for r in self.get(f"{self.board.pk},{self.hidden.pk}").json()["results"]]
        self.assertEqual(boards, [self.board.pk, self.hidden.pk])

    def test_order_follows_the_request_and_duplicates_collapse(self):
        self.client.force_authenticate(_make_user("ae_site2", can_access_all_content=True))
        body = self.get(f"{self.hidden.pk},{self.board.pk},{self.hidden.pk}").json()
        self.assertEqual([r["board"] for r in body["results"]], [self.hidden.pk, self.board.pk])

    def test_bad_ids_are_a_field_keyed_400(self):
        self.client.force_authenticate(self.owner)
        too_many = ",".join(str(i) for i in range(1, ATTENTION_COUNTS_MAX_BOARDS + 2))
        for value in ("", " , ", "abc", "1,x", "1.5", str(2**63), "-1" + "9" * 20, too_many):
            response = self.get(value)
            self.assertEqual(response.status_code, 400, value)
            self.assertIn("ids", response.json(), value)
        # Missing entirely: the absent-input case is a 400, never "every board".
        self.assertEqual(self.client.get(URL).status_code, 400)

    def test_cap_counts_distinct_ids(self):
        self.client.force_authenticate(self.owner)
        repeated = ",".join([str(self.board.pk)] * (ATTENTION_COUNTS_MAX_BOARDS + 5))
        self.assertEqual(self.get(repeated).status_code, 200)

    def test_query_count_is_flat_in_the_number_of_boards(self):
        def queries_for(board_count):
            ids = []
            for i in range(board_count):
                # Several columns, a moved card, a blocking relation: every per-card and
                # per-column path runs, so a lazy load anywhere would grow with the boards.
                board, todo, _, lane = self._board(self.owner, f"Q{board_count}-{i}")
                review = _make_column(board, "Review", 2, staleness_threshold_days=1)
                moved = _make_card(review, lane, title="moved")
                CardMovement.objects.create(
                    card=moved, from_column=todo, from_column_name=todo.name, from_column_uid=todo.uid,
                    to_column=review, to_column_name=review.name, to_column_uid=review.uid,
                    from_swimlane=lane, to_swimlane=lane, moved_by=self.owner,
                    movement_type=CardMovement.MovementType.MOVE,
                )
                blocked = _make_card(todo, lane, title="x", blocked_at=timezone.now())
                CardRelation.objects.create(from_card=moved, to_card=blocked, relation_type=CardRelation.Type.BLOCKS)
                ids.append(str(board.pk))
            with CaptureQueriesContext(connection) as ctx:
                response = self.get(",".join(ids))
            self.assertEqual(response.status_code, 200)
            self.assertEqual(len(response.json()["results"]), board_count)
            return len(ctx.captured_queries)

        self.client.force_authenticate(self.owner)
        queries_for(1)  # warm per-process caches
        one = queries_for(1)
        self.assertEqual(one, queries_for(20))
        # Auth and the token scope, then: accessible ids, columns, the one aggregate.
        # A count, not a latency: the per-card cost is the nightly home_attention_counts scenario (#3187).
        # PostgreSQL adds three settings statements around the aggregate inside a
        # test's transaction (read jit, turn it off, put it back; #3335).
        jit_statements = 3 if connection.vendor == "postgresql" else 0
        self.assertLessEqual(one, 6 + jit_statements)

    def test_throttled_429(self):
        from boards.views.boards import BoardAttentionCountsThrottle

        self.client.force_authenticate(self.owner)
        with patch.object(BoardAttentionCountsThrottle, "get_rate", return_value="1/min"):
            self.assertEqual(self.get(str(self.board.pk)).status_code, 200)
            self.assertEqual(self.get(str(self.board.pk)).status_code, 429)
