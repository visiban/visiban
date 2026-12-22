"""GET /api/v1/cards/mine/ — the caller's open cards across boards (#3138).

Covers the access rule (a card assigned to the caller on a board they cannot
open is never listed, including after removal), the open-card scope (archived
and done-column cards left out), the fixed cap with a full ``count``, the sort
order, agreement of ``is_stale``/``is_blocked`` with the cross-board card query,
the absent-input guards (#1075) and a flat query budget.
"""
import datetime

from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from accounts.authentication import SCOPE_READ
from accounts.models import PersonalAccessToken, User
from boards.models import Board, BoardMembership, Card, CardMovement, CardRelation, Column, Swimlane
from boards.card_signals import signal_today
from boards.views.card_query import MY_CARDS_LIMIT

URL = "/api/v1/cards/mine/"


def _board(owner, name="Board", group=None):
    board = Board.objects.create(name=name, owner=owner, group=group, staleness_threshold_days=7)
    BoardMembership.objects.create(board=board, user=owner, role=BoardMembership.Role.ADMIN)
    todo = Column.objects.create(board=board, name="To do", position=0, allow_card_creation=True)
    done = Column.objects.create(board=board, name="Done", position=1, is_done=True)
    lane = Swimlane.objects.create(board=board, name="General", position=0)
    return board, todo, done, lane


def _card(board, col, lane, assignee, **kw):
    kw.setdefault("title", "Card")
    kw.setdefault("position", 0)
    return Card.objects.create(board=board, column=col, swimlane=lane, created_by=board.owner, assignee=assignee, **kw)


def _titles(r):
    return [row["title"] for row in r.data["results"]]


class MyCardsScopeTests(TestCase):
    def setUp(self):
        self.owner = User.objects.create_user(username="owner", password="x")
        self.sam = User.objects.create_user(username="sam", password="x")
        self.board, self.todo, self.done, self.lane = _board(self.owner, name="Design")
        BoardMembership.objects.create(board=self.board, user=self.sam, role=BoardMembership.Role.MEMBER)
        self.client = APIClient()
        self.client.force_authenticate(self.sam)

    def test_lists_own_open_card_with_board_and_column(self):
        card = _card(self.board, self.todo, self.lane, self.sam, title="Mine", due_date=datetime.date(2030, 1, 2))
        r = self.client.get(URL)
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(r.data["count"], 1)
        row = r.data["results"][0]
        self.assertEqual(row, {
            "id": card.pk, "uid": card.uid, "title": "Mine", "priority": card.priority,
            "due_date": "2030-01-02", "is_stale": False, "is_blocked": False, "blocked_until": None, "is_waiting": False,
            "board": {"id": self.board.pk, "uid": self.board.uid, "name": "Design"},
            "column": {"id": self.todo.pk, "name": "To do"},
        })

    def test_other_users_cards_and_unassigned_cards_not_listed(self):
        _card(self.board, self.todo, self.lane, self.owner, title="Owner's")
        _card(self.board, self.todo, self.lane, None, title="Nobody's")
        _card(self.board, self.todo, self.lane, self.sam, title="Mine")
        self.assertEqual(_titles(self.client.get(URL)), ["Mine"])

    def test_assignee_query_param_is_ignored(self):
        """No parameter can widen the list to another user's cards."""
        _card(self.board, self.todo, self.lane, self.owner, title="Owner's")
        r = self.client.get(URL, {"assignee": self.owner.pk, "board": self.board.pk})
        self.assertEqual(_titles(r), [])

    def test_archived_and_done_cards_left_out(self):
        _card(self.board, self.todo, self.lane, self.sam, title="Archived", archived_at=timezone.now())
        _card(self.board, self.done, self.lane, self.sam, title="Finished")
        _card(self.board, self.todo, self.lane, self.sam, title="Open")
        r = self.client.get(URL)
        self.assertEqual(_titles(r), ["Open"])
        self.assertEqual(r.data["count"], 1)

    def test_card_on_board_user_cannot_open_is_never_listed(self):
        """IDOR: assignee_id alone never admits a card (a stale or forged assignment)."""
        stranger_board, col, _, lane = _board(self.owner, name="Private")
        _card(stranger_board, col, lane, self.sam, title="Not yours to see")
        r = self.client.get(URL)
        self.assertNotIn("Not yours to see", _titles(r))
        self.assertEqual(r.data["count"], 0)

    def test_removed_member_loses_the_card(self):
        _card(self.board, self.todo, self.lane, self.sam, title="Mine")
        self.assertEqual(_titles(self.client.get(URL)), ["Mine"])
        BoardMembership.objects.filter(board=self.board, user=self.sam).delete()
        r = self.client.get(URL)
        self.assertEqual(_titles(r), [])
        self.assertEqual(r.data["count"], 0)

    def test_viewer_sees_cards_assigned_to_them(self):
        """No role floor beyond board access, the same as GET /cards/ (a card can
        stay assigned to someone later made a viewer)."""
        vic = User.objects.create_user(username="vic", password="x")
        BoardMembership.objects.create(board=self.board, user=vic, role=BoardMembership.Role.VIEWER)
        _card(self.board, self.todo, self.lane, vic, title="Viewer's")
        self.client.force_authenticate(vic)
        r = self.client.get(URL)
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(_titles(r), ["Viewer's"])

    def test_group_member_sees_card_on_group_board(self):
        from groups.models import Group, GroupMembership

        group = Group.objects.create(name="G", owner=self.owner)
        board, col, _, lane = _board(self.owner, name="Group board", group=group)
        dana = User.objects.create_user(username="dana", password="x")
        GroupMembership.objects.create(group=group, user=dana, role="member")
        _card(board, col, lane, dana, title="Via group")
        self.client.force_authenticate(dana)
        self.assertEqual(_titles(self.client.get(URL)), ["Via group"])

    def test_descendant_group_member_does_not_see_ancestor_board_card(self):
        from groups.models import Group, GroupMembership

        parent = Group.objects.create(name="P", owner=self.owner)
        child = Group.objects.create(name="C", owner=self.owner, parent=parent)
        board, col, _, lane = _board(self.owner, name="Parent board", group=parent)
        dana = User.objects.create_user(username="dana", password="x")
        GroupMembership.objects.create(group=child, user=dana, role="member")
        _card(board, col, lane, dana, title="Ancestor card")
        self.client.force_authenticate(dana)
        self.assertEqual(_titles(self.client.get(URL)), [])

    def test_can_access_all_content_user_sees_cards_on_any_board(self):
        auditor = User.objects.create_user(username="auditor", password="x", can_access_all_content=True)
        _card(self.board, self.todo, self.lane, auditor, title="Assigned anywhere")
        self.client.force_authenticate(auditor)
        self.assertEqual(_titles(self.client.get(URL)), ["Assigned anywhere"])

    def test_cards_from_several_boards(self):
        other, col, _, lane = _board(self.owner, name="Marketing")
        BoardMembership.objects.create(board=other, user=self.sam, role=BoardMembership.Role.MEMBER)
        _card(self.board, self.todo, self.lane, self.sam, title="A")
        _card(other, col, lane, self.sam, title="B")
        r = self.client.get(URL)
        self.assertEqual(sorted(_titles(r)), ["A", "B"])
        self.assertEqual({row["board"]["name"] for row in r.data["results"]}, {"Design", "Marketing"})

    def test_no_cards_is_an_empty_list(self):
        r = self.client.get(URL)
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(r.data, {"count": 0, "results": []})


class MyCardsOrderAndCapTests(TestCase):
    def setUp(self):
        self.sam = User.objects.create_user(username="sam", password="x")
        self.board, self.todo, _, self.lane = _board(self.sam)
        self.client = APIClient()
        self.client.force_authenticate(self.sam)

    def test_due_date_soonest_first_and_undated_last(self):
        _card(self.board, self.todo, self.lane, self.sam, title="No date")
        _card(self.board, self.todo, self.lane, self.sam, title="Later", due_date=datetime.date(2030, 5, 1))
        _card(self.board, self.todo, self.lane, self.sam, title="Sooner", due_date=datetime.date(2030, 1, 1))
        self.assertEqual(_titles(self.client.get(URL)), ["Sooner", "Later", "No date"])

    def test_ties_go_to_the_card_longest_in_its_column(self):
        recent = _card(self.board, self.todo, self.lane, self.sam, title="Recent")
        old = _card(self.board, self.todo, self.lane, self.sam, title="Old")
        for card, days in ((recent, 1), (old, 20)):
            mv = CardMovement.objects.create(
                card=card, from_column=None, from_column_name="", to_column=self.todo,
                to_column_name=self.todo.name, from_swimlane=None, from_swimlane_name="",
                to_swimlane=self.lane, to_swimlane_name=self.lane.name, moved_by=self.sam,
            )
            CardMovement.objects.filter(pk=mv.pk).update(moved_at=timezone.now() - datetime.timedelta(days=days))
        self.assertEqual(_titles(self.client.get(URL)), ["Old", "Recent"])

    def test_cap_holds_and_count_is_the_full_total(self):
        Card.objects.bulk_create([
            Card(board=self.board, column=self.todo, swimlane=self.lane, created_by=self.sam,
                 assignee=self.sam, title=f"C{i}", position=i)
            for i in range(MY_CARDS_LIMIT + 3)
        ])
        r = self.client.get(URL)
        self.assertEqual(len(r.data["results"]), MY_CARDS_LIMIT)
        self.assertEqual(r.data["count"], MY_CARDS_LIMIT + 3)


class MyCardsSignalParityTests(TestCase):
    """is_stale and is_blocked agree with GET /cards/ for the same card (Rule 10)."""

    def setUp(self):
        self.sam = User.objects.create_user(username="sam", password="x")
        self.board, self.todo, _, self.lane = _board(self.sam)
        self.client = APIClient()
        self.client.force_authenticate(self.sam)

    def _both(self, card):
        mine = {r["id"]: r for r in self.client.get(URL).data["results"]}[card.pk]
        query = {r["id"]: r for r in self.client.get("/api/v1/cards/").data["results"]}[card.pk]
        return mine, query

    def test_stale_card(self):
        card = _card(self.board, self.todo, self.lane, self.sam, title="Stale")
        Card.objects.filter(pk=card.pk).update(created_at=timezone.now() - datetime.timedelta(days=30))
        mine, query = self._both(card)
        self.assertTrue(mine["is_stale"])
        self.assertEqual(mine["is_stale"], query["is_stale"])

    def test_manually_blocked_card(self):
        card = _card(self.board, self.todo, self.lane, self.sam, title="Held", blocked_at=timezone.now())
        mine, query = self._both(card)
        self.assertTrue(mine["is_blocked"])
        self.assertEqual(mine["is_blocked"], query["is_blocked"])

    def test_relation_blocked_card(self):
        card = _card(self.board, self.todo, self.lane, self.sam, title="Waiting")
        blocker = _card(self.board, self.todo, self.lane, None, title="Blocker")
        CardRelation.objects.create(from_card=blocker, to_card=card, relation_type=CardRelation.Type.BLOCKS)
        mine, query = self._both(card)
        self.assertTrue(mine["is_blocked"])
        self.assertEqual(mine["is_blocked"], query["is_blocked"])

    def test_is_waiting_follows_the_one_rule(self):
        today = signal_today()
        future = today + datetime.timedelta(days=5)
        waiting = _card(self.board, self.todo, self.lane, self.sam, title="W", blocked_at=timezone.now(), blocked_until=future)
        both = _card(self.board, self.todo, self.lane, self.sam, title="B", blocked_at=timezone.now(), blocked_until=future)
        blocker = _card(self.board, self.todo, self.lane, None, title="Blocker")
        CardRelation.objects.create(from_card=blocker, to_card=both, relation_type=CardRelation.Type.BLOCKS)
        expired = _card(self.board, self.todo, self.lane, self.sam, title="E", blocked_at=timezone.now(), blocked_until=today)
        plain = _card(self.board, self.todo, self.lane, self.sam, title="P", blocked_at=timezone.now())
        rows = {r["id"]: r for r in self.client.get(URL).data["results"]}
        self.assertTrue(rows[waiting.pk]["is_waiting"])
        self.assertTrue(rows[waiting.pk]["is_blocked"])
        self.assertFalse(rows[both.pk]["is_waiting"])  # a relation also blocks it
        self.assertTrue(rows[both.pk]["is_blocked"])
        self.assertFalse(rows[expired.pk]["is_waiting"])  # the wait ended today
        self.assertFalse(rows[plain.pk]["is_waiting"])


class MyCardsAbsentInputGuardTests(TestCase):
    """#1075: without a usable principal the endpoint denies, never lists."""

    def setUp(self):
        self.user = User.objects.create_user(username="sam", password="x")
        board, col, _, lane = _board(self.user)
        _card(board, col, lane, self.user, title="Mine")

    def test_anonymous_is_refused(self):
        r = APIClient().get(URL)
        self.assertIn(r.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))
        self.assertNotIn("results", r.data)

    def test_pending_password_change_is_refused(self):
        self.user.must_change_password = True
        self.user.save(update_fields=["must_change_password"])
        client = APIClient()
        client.force_authenticate(self.user)
        self.assertEqual(client.get(URL).status_code, status.HTTP_403_FORBIDDEN)

    def test_pending_username_change_is_refused(self):
        self.user.must_change_username = True
        self.user.save(update_fields=["must_change_username"])
        client = APIClient()
        client.force_authenticate(self.user)
        self.assertEqual(client.get(URL).status_code, status.HTTP_403_FORBIDDEN)

    def test_read_scoped_token_lists(self):
        _, raw = PersonalAccessToken.generate(self.user, "reader", scopes=[SCOPE_READ])
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Token {raw}")
        r = client.get(URL)
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(_titles(r), ["Mine"])

    def test_token_without_scopes_is_refused(self):
        _, raw = PersonalAccessToken.generate(self.user, "none", scopes=[])
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Token {raw}")
        r = client.get(URL)
        self.assertIn(r.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))


class MyCardsQueryBudgetTests(TestCase):
    """A flat query count: the same for 1 card on 1 board as for 20 cards on 5."""

    def setUp(self):
        self.sam = User.objects.create_user(username="sam", password="x")
        self.client = APIClient()
        self.client.force_authenticate(self.sam)

    def _seed(self, boards, per_board):
        for b in range(boards):
            board, col, _, lane = _board(self.sam, name=f"B{b}")
            for i in range(per_board):
                card = _card(board, col, lane, self.sam, title=f"{b}-{i}", blocked_at=timezone.now() if i % 2 else None)
                if i % 3 == 0:
                    blocker = _card(board, col, lane, None, title=f"blk{b}-{i}")
                    CardRelation.objects.create(from_card=blocker, to_card=card, relation_type=CardRelation.Type.BLOCKS)

    def _count(self):
        self.client.get(URL)  # warm per-process caches (site settings) out of the measurement
        with CaptureQueriesContext(connection) as ctx:
            r = self.client.get(URL)
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        return len(ctx.captured_queries)

    def test_query_count_is_flat(self):
        self._seed(1, 1)
        small = self._count()
        self._seed(4, 5)
        large = self._count()
        self.assertEqual(small, large)
        self.assertLessEqual(large, 8)
