"""#2208 row 7: clearing or changing a board's default child board never touches existing parent/child links.

The default is a preference for the NEXT "Add child", never a relationship, so a write to it must leave every
``CardParentLink`` and every child card exactly where it was.
"""
from boards.models import Board, BoardMembership, Card, CardActivity, CardParentLink
from boards.tests.test_default_child_board_2208 import AddChildFixture, client_for, make_board

Role = BoardMembership.Role


class DefaultWriteLeavesLinksAloneTests(AddChildFixture):
    def setUp(self):
        super().setUp()
        self.set_default()
        r = self.add_child(self.member, title="Linked before")
        self.assertEqual(r.status_code, 201, r.content)
        self.child_card = Card.objects.get(pk=r.json()["id"])
        self.link = CardParentLink.objects.get(parent=self.parent_card, child=self.child_card)

    def snapshot(self):
        self.child_card.refresh_from_db()
        return (
            list(CardParentLink.objects.order_by("pk").values_list("pk", "parent_id", "child_id")),
            self.child_card.board_id,
            self.child_card.column_id,
            self.child_card.swimlane_id,
            Card.objects.count(),
            CardActivity.objects.filter(event_type__in=["parent_unlinked", "child_unlinked"]).count(),
        )

    def test_clearing_the_default_keeps_the_link_and_the_child_in_place(self):
        before = self.snapshot()
        self.assertEqual(self.patch_board(self.admin, {"default_child_board": None}).status_code, 200)
        self.parent.refresh_from_db()
        self.assertIsNone(self.parent.default_child_board_id)
        self.assertEqual(self.snapshot(), before)

    def test_changing_the_default_to_another_board_keeps_the_link_and_the_child_in_place(self):
        other = make_board(self.admin, "Onboarding")
        BoardMembership.objects.create(board=other, user=self.admin, role=Role.ADMIN)
        before = self.snapshot()
        r = self.patch_board(self.admin, {"default_child_board": other.pk})
        self.assertEqual(r.status_code, 200, r.content)
        self.parent.refresh_from_db()
        self.assertEqual(self.parent.default_child_board_id, other.pk)
        self.assertEqual(self.snapshot(), before)
        self.assertTrue(CardParentLink.objects.filter(pk=self.link.pk).exists())
        self.assertTrue(Board.objects.filter(pk=self.child.pk).exists())

    def test_a_parent_with_children_stays_fixed_to_its_board_after_the_default_changes(self):
        other = make_board(self.admin, "Onboarding")
        BoardMembership.objects.create(board=other, user=self.admin, role=Role.ADMIN)
        BoardMembership.objects.create(board=other, user=self.member, role=Role.MEMBER)
        self.patch_board(self.admin, {"default_child_board": other.pk})
        # The parent already has a child on Delivery: the options endpoint pins that board whatever the default
        # says, and a post to any other board is refused, so no split (#2206 decision A). The server never reads
        # the default on the write.
        opts = client_for(self.member).get(
            f"/api/v1/boards/{self.parent.pk}/cards/{self.parent_card.pk}/child-board-options/").json()
        self.assertEqual(opts["default"]["id"], other.pk)
        self.assertEqual(opts["fixed_board"]["id"], self.child.pk)
        r = self.add_child(self.member, board_id=other.pk, title="Second")
        self.assertEqual((r.status_code, r.json()["code"]), (400, "children_on_other_board"))
        self.assertEqual(Card.objects.filter(board=other).count(), 0)
        self.assertEqual(CardParentLink.objects.filter(parent=self.parent_card).count(), 1)
