"""A group import keeps the links of a parent whose board has child cards turned off (#3513).

ADR 0020 constraint 4, as relaxed by its 2026-12-24 note: a link whose parent
is on a board with **Cards on this board can have children** turned off is
accepted, the setting stays off, and "a card is never both a parent and a
child" is checked per card.
"""

from django.test import SimpleTestCase

from boards.models import Board, Card
from boards.services import card_links
from boards.tests.conftest import _make_card
from boards.tests.test_group_bundle_2972 import _Group, _post
from boards.views import group_bundle as gb
from groups.models import Group


class FlagOffParentRoundTripTests(_Group):
    def setUp(self):
        super().setUp()
        # As a board admin turning the setting off leaves it (#2446): the
        # parents keep their children, and the default child board goes.
        Board.objects.filter(pk=self.parent_board.pk).update(
            cards_can_have_children=False, default_child_board=None,
        )
        self.parent_board.refresh_from_db()
        self.assertTrue(card_links.card_can_have_children(self.parent))
        self.bystander = _make_card(self.plan, self.parent.swimlane, "Bystander", position=5)

    def _import(self):
        bundle = self._export()
        self.assertEqual(len(bundle["links"]), 5)
        res = _post(self.client, bundle)
        self.assertEqual(res.status_code, 201, res.content)
        return res.json(), Group.objects.get(pk=res.json()["group"]["id"])

    def test_every_link_and_planned_child_comes_back_and_the_setting_stays_off(self):
        before = self._rows(self.group)
        body, group = self._import()
        self.assertEqual(self._rows(group), before)
        self.assertEqual(before["Planned"], ("Launch", "Build", None))
        self.assertEqual(before["Released"], ("Launch", "Build", self.released_at))
        summary = body["import_summary"]
        self.assertEqual(summary["links_imported"], 5)
        self.assertEqual(summary["skipped"]["parent_links"], 0)
        parent_board = group.boards.get(name="Initiatives")
        self.assertFalse(parent_board.cards_can_have_children)
        self.assertFalse(group.boards.get(name="Delivery").cards_can_have_children)

    def test_after_import_only_the_parents_can_get_children(self):
        _body, group = self._import()
        parent_board = group.boards.get(name="Initiatives")
        cards = {card.title: card for card in Card.objects.filter(board=parent_board)}
        self.assertTrue(card_links.card_can_have_children(cards["Launch"]))
        self.assertTrue(card_links.card_can_have_children(cards["Old launch"]))
        self.assertFalse(card_links.card_can_have_children(cards["Bystander"]))


class FlagOffResolverTests(SimpleTestCase):
    """``resolve_links`` with the setting off on both boards: the per-card rules."""

    BOARDS = [
        gb.BoardFacts(False, 3, frozenset({"Plan"})),
        gb.BoardFacts(False, 3, frozenset({"To do"})),
        gb.BoardFacts(False, 3, frozenset({"Done"})),
        gb.BoardFacts(True, 3, frozenset({"Plan"})),
    ]

    @staticmethod
    def _link(parent, child, **extra):
        return {"parent": list(parent), "child": list(child), **extra}

    def _resolve(self, *entries):
        links, dropped = gb.resolve_links(list(entries), self.BOARDS)
        self.assertEqual(len(links) + dropped, len(entries))
        return [(link.parent, link.child) for link in links], dropped

    def test_a_parent_on_a_flag_off_board_is_accepted_with_its_planned_fields(self):
        links, dropped = gb.resolve_links(
            [self._link((0, 0), (1, 0), needed_at_column="Plan", planned_released_at="2026-12-01T10:00:00Z")],
            self.BOARDS,
        )
        self.assertEqual(dropped, 0)
        self.assertEqual((links[0].column, links[0].released.isoformat()), ("Plan", "2026-12-01T10:00:00+00:00"))

    def test_one_board_and_a_child_on_a_parent_board_are_still_dropped(self):
        self.assertEqual(self._resolve(self._link((0, 0), (0, 1))), ([], 1))
        self.assertEqual(self._resolve(self._link((0, 0), (3, 0))), ([], 1))

    def test_a_parent_that_is_already_a_child_is_dropped(self):
        # A -> B, then B -> C: B is a child, so it cannot also be a parent.
        self.assertEqual(
            self._resolve(self._link((0, 0), (1, 0)), self._link((1, 0), (2, 0))),
            ([((0, 0), (1, 0))], 1),
        )

    def test_a_child_that_is_already_a_parent_is_dropped(self):
        # B -> C, then A -> B: B is a parent, so it cannot also be a child.
        self.assertEqual(
            self._resolve(self._link((1, 0), (2, 0)), self._link((0, 0), (1, 0))),
            ([((1, 0), (2, 0))], 1),
        )

    def test_the_other_rules_still_hold(self):
        # One parent per child, one child board per parent.
        self.assertEqual(
            self._resolve(
                self._link((0, 0), (1, 0)), self._link((0, 1), (1, 0)), self._link((0, 0), (2, 0)),
                self._link((0, 0), (1, 1)),
            ),
            ([((0, 0), (1, 0)), ((0, 0), (1, 1))], 2),
        )

    def test_at_most_one_hundred_children(self):
        boards = [gb.BoardFacts(False, 1, frozenset()), gb.BoardFacts(False, 101, frozenset())]
        links, dropped = gb.resolve_links([self._link((0, 0), (1, i)) for i in range(101)], boards)
        self.assertEqual((len(links), dropped), (100, 1))
