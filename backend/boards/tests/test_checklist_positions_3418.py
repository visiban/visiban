"""New checklist items never repeat a position on their card (#3418).

The add used to number an item with a count read before the card lock, so an
add after a delete, or two adds at once, stored a position already in use. The
model ordered by position alone, and PostgreSQL may return tied rows in any
order.
"""

import threading
from unittest import mock, skipUnless

from django.core.cache import cache
from django.db import connection, connections
from django.test import TestCase, TransactionTestCase
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import Board, BoardMembership, Card, CardChecklist, Column, Swimlane
from boards.services import cards as card_services
from boards.tests.lock_wait import assert_blocked_on_lock

HOLD_TIMEOUT = 10.0


def _fixture(test):
    cache.clear()
    test.user = User.objects.create_user(username="pos3418", password="pass")
    test.board = Board.objects.create(name="B", owner=test.user)
    BoardMembership.objects.create(board=test.board, user=test.user, role=BoardMembership.Role.ADMIN)
    col = Column.objects.create(board=test.board, name="A", position=0)
    swim = Swimlane.objects.create(board=test.board, name="G", position=0)
    test.card = Card.objects.create(
        board=test.board, column=col, swimlane=swim, title="C", created_by=test.user, position=0,
    )
    test.url = f"/api/v1/boards/{test.board.pk}/cards/{test.card.pk}/checklist/"


def _client(user):
    client = APIClient()
    client.force_authenticate(user)
    return client


class ChecklistPositionTests(TestCase):
    def setUp(self):
        _fixture(self)
        self.client = _client(self.user)

    def add(self, text):
        res = self.client.post(self.url, {"text": text}, format="json")
        self.assertEqual(res.status_code, 201, res.content)
        return res.data

    def listed(self):
        return [(i["text"], i["position"]) for i in self.client.get(self.url).data]

    def test_first_item_is_position_zero(self):
        self.assertEqual(self.add("a")["position"], 0)

    def test_add_after_a_delete_goes_last_with_a_free_position(self):
        first = self.add("a")
        self.add("b")
        self.add("c")
        self.assertEqual(self.client.delete(f"{self.url}{first['id']}/").status_code, 204)
        self.assertEqual(self.add("d")["position"], 3)
        self.assertEqual(self.listed(), [("b", 1), ("c", 2), ("d", 3)])

    def test_another_cards_items_do_not_count(self):
        other = Card.objects.create(
            board=self.board, column=self.card.column, swimlane=self.card.swimlane,
            title="D", created_by=self.user, position=1,
        )
        CardChecklist.objects.create(card=other, text="x", position=40)
        self.assertEqual(self.add("a")["position"], 0)

    def test_stored_ties_are_ordered_by_id(self):
        rows = [CardChecklist.objects.create(card=self.card, text=t, position=2) for t in "xyz"]
        self.assertEqual(CardChecklist._meta.ordering, ["position", "id"])
        self.assertEqual(list(self.card.checklist_items.all()), rows)
        self.assertEqual([t for t, _ in self.listed()], ["x", "y", "z"])


@skipUnless(connection.vendor == "postgresql", "row locks are only observable on PostgreSQL")
class ConcurrentChecklistAddTests(TransactionTestCase):
    def setUp(self):
        _fixture(self)

    def test_two_adds_at_once_get_different_positions(self):
        holding, release = threading.Event(), threading.Event()
        real_lock = card_services.lock_card_for_annotation_write
        statuses = {}

        def lock_then_hold(card_id):
            locked = real_lock(card_id)
            # Only the first request pauses with the card row held.
            if threading.current_thread().name == "first":
                holding.set()
                release.wait(HOLD_TIMEOUT)
            return locked

        def add(text):
            try:
                statuses[text] = _client(self.user).post(self.url, {"text": text}, format="json").status_code
            finally:
                connections.close_all()

        # Patched once, here: a patch() inside each thread would leak process-wide.
        with mock.patch.object(card_services, "lock_card_for_annotation_write", side_effect=lock_then_hold):
            first = threading.Thread(target=add, args=("one",), name="first")
            second = threading.Thread(target=add, args=("two",), name="second")
            first.start()
            try:
                self.assertTrue(holding.wait(HOLD_TIMEOUT), "the first add never took the card lock")
                second.start()
                assert_blocked_on_lock(self, second, "the second add did not wait for the card lock")
            finally:
                release.set()
                first.join(HOLD_TIMEOUT)
                if second.ident is not None:
                    second.join(HOLD_TIMEOUT)
        self.assertEqual(statuses, {"one": 201, "two": 201})
        self.assertEqual(
            list(self.card.checklist_items.values_list("text", "position")), [("one", 0), ("two", 1)],
        )
