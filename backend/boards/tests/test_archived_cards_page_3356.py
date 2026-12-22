"""The archived-cards page reads its ids first and loads only those cards (#3356)."""

import datetime

from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from boards.models import Card
from boards.tests.conftest import _make_board, _make_card, _make_column, _make_swimlane, _make_user


class ArchivedCardsPageTests(TestCase):
    def setUp(self):
        self.user = _make_user()
        self.board = _make_board(self.user)
        self.col = _make_column(self.board)
        self.lane = _make_swimlane(self.board)
        self.now = timezone.now()
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.url = f"/api/v1/boards/{self.board.pk}/cards/archived/"

    def archive(self, n, minutes=0):
        at = self.now - datetime.timedelta(minutes=minutes)
        return [_make_card(self.col, self.lane, title=f"a{i}", position=i, archived_at=at) for i in range(n)]

    def ids(self, offset=0):
        res = self.client.get(self.url, {"offset": offset})
        self.assertEqual(res.status_code, 200, res.content)
        return [c["id"] for c in res.data["results"]]

    def test_newest_first_with_id_breaking_ties(self):
        older = self.archive(2, minutes=5)
        newer = self.archive(3)
        self.assertEqual(
            self.ids(), [c.pk for c in reversed(newer)] + [c.pk for c in reversed(older)],
        )

    def test_pages_over_cards_archived_at_one_instant_never_repeat_or_drop(self):
        cards = self.archive(53)
        first, second = self.ids(), self.ids(offset=50)
        self.assertEqual((len(first), len(second)), (50, 3))
        self.assertEqual(first + second, [c.pk for c in reversed(cards)])

    def test_active_cards_and_other_boards_are_not_listed(self):
        mine = self.archive(1)
        _make_card(self.col, self.lane, title="active", position=9)
        other = _make_board(self.user, name="Other")
        _make_card(_make_column(other), _make_swimlane(other), title="theirs", archived_at=self.now)
        self.assertEqual(self.ids(), [mine[0].pk])

    def test_offset_is_applied_to_the_id_query_only(self):
        self.archive(4)
        with CaptureQueriesContext(connection) as ctx:
            self.assertEqual(len(self.ids(offset=2)), 2)
        paged = [q["sql"] for q in ctx.captured_queries if " OFFSET 2" in q["sql"]]
        self.assertEqual(len(paged), 1, paged)
        # The per-card annotations must not run for the rows OFFSET skips.
        self.assertNotIn("card_movements", paged[0])
        self.assertNotIn('"title"', paged[0])
        # The tie-break must be in the query: the outcome tests can pass without
        # it when the database happens to return tied rows in that order.
        order_by = paged[0].partition(" ORDER BY ")[2]
        self.assertIn('"cards"."id" DESC', order_by)

    def test_empty_page_loads_no_cards(self):
        self.archive(1)
        self.assertEqual(self.ids(offset=10), [])

    def test_index_matches_the_page_order(self):
        index = next(i for i in Card._meta.indexes if i.name == "card_board_archived_idx")
        self.assertEqual(index.fields, ["board", "-archived_at", "-id"])
