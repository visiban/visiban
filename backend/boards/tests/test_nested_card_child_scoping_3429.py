"""Nested card routes only reach children of the card named in the URL (#3429).

Every route under ``/boards/<board>/cards/<card>/`` that also takes a child id
must answer 404 for an id that belongs to another card, on the same board or
another one, and leave that row as it was.

The requester is an admin on BOTH boards and the author of every row, so no
role or ownership check can produce the refusal: only the ``card=card`` scoping
does. Each route also has a positive control (the card's own child succeeds),
so a wrong URL or body cannot pass as a scoping 404.
"""

from unittest.mock import patch

from django.test import TestCase
from rest_framework.test import APIClient

from boards.models import (
    CardAttachment,
    CardChecklist,
    CardComment,
    CardParentLink,
    CardReference,
    CardRelation,
)
from boards.tests.conftest import (
    _make_board,
    _make_card,
    _make_column,
    _make_membership,
    _make_swimlane,
    _make_user,
)


def _make_comment(user, card, other):
    return CardComment.objects.create(card=card, author=user, body="original")


def _make_attachment(user, card, other):
    return CardAttachment.objects.create(
        card=card, uploaded_by=user, file="attachments/none.txt",
        filename="none.txt", size=1, title="original",
    )


def _make_reference(user, card, other):
    return CardReference.objects.create(
        card=card, created_by=user, url="https://example.com/a", title="original",
    )


def _make_item(user, card, other):
    return CardChecklist.objects.create(card=card, created_by=user, text="original")


def _make_relation(user, card, other):
    return CardRelation.objects.create(
        from_card=card, to_card=other, relation_type=CardRelation.Type.BLOCKS, created_by=user,
    )


def _make_child_link(user, card, other):
    return CardParentLink.objects.create(parent=card, child=other, created_by=user)


def _pk(row):
    return row.pk


def _child_card_pk(link):
    # The children route names the child CARD, not the link row.
    return link.child_id


# (name, method, path segment, body, row factory, id the URL takes)
ROUTES = [
    ("comment edit", "patch", "comments", {"body": "changed"}, _make_comment, _pk),
    ("comment delete", "delete", "comments", None, _make_comment, _pk),
    ("attachment edit", "patch", "attachments", {"title": "changed"}, _make_attachment, _pk),
    ("attachment delete", "delete", "attachments", None, _make_attachment, _pk),
    ("reference edit", "patch", "references", {"title": "changed"}, _make_reference, _pk),
    ("reference delete", "delete", "references", None, _make_reference, _pk),
    ("checklist edit", "patch", "checklist", {"text": "changed"}, _make_item, _pk),
    ("checklist delete", "delete", "checklist", None, _make_item, _pk),
    ("relation delete", "delete", "relations", None, _make_relation, _pk),
    ("child remove", "delete", "children", None, _make_child_link, _child_card_pk),
]


class NestedCardChildScopingTests(TestCase):
    def setUp(self):
        self.user = _make_user("scope_admin")
        self.board_a = _make_board(self.user, name="A")
        self.board_b = _make_board(self.user, name="B")
        _make_membership(self.board_b, self.user, role="admin")
        self.col_a = _make_column(self.board_a)
        self.col_b = _make_column(self.board_b)
        self.lane_a = _make_swimlane(self.board_a)
        self.lane_b = _make_swimlane(self.board_b)
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        patcher = patch("boards.broadcast.broadcast_board_event")
        patcher.start()
        self.addCleanup(patcher.stop)

    def _card(self, board="a"):
        col, lane = (self.col_a, self.lane_a) if board == "a" else (self.col_b, self.lane_b)
        return _make_card(col, lane)

    def _call(self, url_card, segment, child_id, method, body):
        url = f"/api/v1/boards/{self.board_a.id}/cards/{url_card.id}/{segment}/{child_id}/"
        return getattr(self.client, method)(url, body, format="json")

    def _snapshot(self, row):
        return list(type(row).objects.filter(pk=row.pk).values())

    def _assert_refused(self, owner_board):
        for name, method, segment, body, make, url_id in ROUTES:
            with self.subTest(route=name):
                url_card = self._card()
                owner_card, other = self._card(owner_board), self._card(owner_board)
                row = make(self.user, owner_card, other)
                before = self._snapshot(row)

                response = self._call(url_card, segment, url_id(row), method, body)

                self.assertEqual(response.status_code, 404, response.content)
                self.assertEqual(self._snapshot(row), before)

    def test_child_of_another_card_on_the_same_board_is_404(self):
        self._assert_refused("a")

    def test_child_of_a_card_on_another_board_is_404(self):
        self._assert_refused("b")

    def test_own_child_is_reached(self):
        for name, method, segment, body, make, url_id in ROUTES:
            with self.subTest(route=name):
                url_card, other = self._card(), self._card()
                row = make(self.user, url_card, other)
                before = self._snapshot(row)

                response = self._call(url_card, segment, url_id(row), method, body)

                self.assertIn(response.status_code, (200, 204), response.content)
                self.assertNotEqual(self._snapshot(row), before)

    def test_checklist_reorder_rejects_item_ids_of_other_cards(self):
        for owner_board in ("a", "b"):
            with self.subTest(owner_board=owner_board):
                url_card = self._card()
                own = _make_item(self.user, url_card, None)
                foreign = _make_item(self.user, self._card(owner_board), None)
                CardChecklist.objects.filter(pk=foreign.pk).update(position=5)
                before = self._snapshot(foreign)

                response = self.client.post(
                    f"/api/v1/boards/{self.board_a.id}/cards/{url_card.id}/checklist/reorder/",
                    {"order": [foreign.pk, own.pk]}, format="json",
                )

                self.assertEqual(response.status_code, 400, response.content)
                self.assertEqual(self._snapshot(foreign), before)
