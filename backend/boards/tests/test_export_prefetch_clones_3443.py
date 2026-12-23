"""The export's per-card loop builds no queryset per card (#3443).

A group export spent most of its time cloning querysets: Django builds one
filtered QuerySet per card for every manager prefetch, and every ``.all()``
on a prefetched manager clones another. The export now parks each per-card
relation on a plain list (``to_attr``) and reads it through ``_prefetched()``,
so the number of QuerySet clones does not grow with the number of cards.
The output is unchanged: the export parity and round-trip tests pin it.
"""

from unittest import mock

from django.db.models.query import QuerySet
from django.test import TestCase
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import (
    Board, BoardMembership, Card, CardChecklist, CardComment, CardMovement, CardReference, Column, Label, Swimlane,
)
from boards.views import import_export
from boards.views.import_export import _export_attr, _json_export_document, _prefetched


class ExportClonesDoNotGrowWithCardsTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="clones3443", password="pw-3443.x")

    def _board(self, n):
        board = Board.objects.create(name=f"B{n}", owner=self.user)
        BoardMembership.objects.create(board=board, user=self.user, role=BoardMembership.Role.ADMIN)
        todo = Column.objects.create(board=board, name="To Do", position=0)
        done = Column.objects.create(board=board, name="Done", position=1)
        lane = Swimlane.objects.create(board=board, name="Lane", position=0)
        label = Label.objects.create(board=board, name="L", color="#ff0000")
        for i in range(n):
            card = Card.objects.create(board=board, column=done, swimlane=lane, title=f"C{i}",
                                       created_by=self.user, position=i)
            card.labels.add(label)
            CardMovement.objects.create(card=card, board=board, card_uid=card.uid, card_title=card.title,
                                        from_column=todo, to_column=done, moved_by=self.user)
            CardComment.objects.create(card=card, author=self.user, body="hi")
            CardChecklist.objects.create(card=card, text="x", position=0)
            CardReference.objects.create(card=card, url="https://example.com", title="r", created_by=self.user)
        return board

    def _clones(self, fn):
        real = QuerySet._clone
        with mock.patch.object(QuerySet, "_clone", autospec=True, side_effect=real) as spy:
            fn()
        return spy.call_count

    def test_json_export_clones_do_not_grow_with_cards(self):
        small, large = self._board(2), self._board(12)
        role = BoardMembership.Role.ADMIN
        # Fresh board instances: the board-level prefetches stay cached on
        # the instance an export read, which would skew a second read.
        def export(board):
            _json_export_document(Board.objects.get(pk=board.pk), role)

        export(small)  # warm the per-process caches the first export fills
        few = self._clones(lambda: export(small))
        many = self._clones(lambda: export(large))
        self.assertEqual(few, many)

    def test_csv_export_clones_do_not_grow_with_cards(self):
        small, large = self._board(2), self._board(12)
        client = APIClient()
        client.force_authenticate(self.user)

        def export(board):
            resp = client.get(f"/api/v1/boards/{board.pk}/export/", {"format": "csv"})
            self.assertEqual(resp.status_code, 200)
            b"".join(resp.streaming_content) if resp.streaming else resp.content

        export(small)  # warm the per-process caches the first request fills
        self.assertEqual(self._clones(lambda: export(small)), self._clones(lambda: export(large)))


class PrefetchedReaderTests(TestCase):
    """``_prefetched``: the parked list, else the manager cache, else one query."""

    def setUp(self):
        user = User.objects.create_user(username="reader3443", password="pw-3443.x")
        board = Board.objects.create(name="R", owner=user)
        col = Column.objects.create(board=board, name="A", position=0)
        lane = Swimlane.objects.create(board=board, name="S", position=0)
        self.card = Card.objects.create(board=board, column=col, swimlane=lane, title="C", created_by=user, position=0)
        CardComment.objects.create(card=self.card, author=user, body="hi")

    def test_parked_list_is_read_first(self):
        card = Card.objects.get(pk=self.card.pk)
        setattr(card, _export_attr("comments"), ["parked"])
        with self.assertNumQueries(0):
            self.assertEqual(_prefetched(card, "comments"), ["parked"])

    def test_manager_cache_is_read_without_a_query(self):
        card = Card.objects.prefetch_related("comments").get(pk=self.card.pk)
        with self.assertNumQueries(0):
            self.assertEqual([c.body for c in _prefetched(card, "comments")], ["hi"])

    def test_without_a_prefetch_it_falls_back_to_the_manager(self):
        card = Card.objects.get(pk=self.card.pk)
        with self.assertNumQueries(1):
            self.assertEqual([c.body for c in _prefetched(card, "comments")], ["hi"])

    def test_export_attr_names_are_private(self):
        self.assertEqual(import_export._export_attr("labels"), "_export_labels")
