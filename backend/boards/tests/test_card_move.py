from unittest.mock import patch

from django.test import TestCase
from rest_framework.test import APIClient
from rest_framework import status

from accounts.models import User
from boards.models import Column, Swimlane, Card, CardMovement
from boards.tests.conftest import _make_board


class CardMoveTests(TestCase):
    def setUp(self):
        self._broadcast_patcher = patch("boards.broadcast.broadcast_board_event")
        self._broadcast_patcher.start()

        self.client = APIClient()
        self.user = User.objects.create_user(username="tester", password="pass")
        self.client.force_authenticate(self.user)

        self.board = _make_board(self.user)
        self.col_a = Column.objects.create(board=self.board, name="Backlog", position=0)
        self.col_b = Column.objects.create(board=self.board, name="In Progress", position=1)
        self.swim_x = Swimlane.objects.create(board=self.board, name="Acme", position=0)
        self.swim_y = Swimlane.objects.create(board=self.board, name="Globex", position=1)

        self.card = Card.objects.create(
            board=self.board,
            column=self.col_a,
            swimlane=self.swim_x,
            title="Test Card",
            created_by=self.user,
            position=0,
        )

    def tearDown(self):
        self._broadcast_patcher.stop()

    def _move_url(self):
        return f"/api/v1/boards/{self.board.pk}/cards/{self.card.pk}/move/"

    def test_move_to_new_column_creates_movement(self):
        resp = self.client.post(self._move_url(), {
            "column_id": self.col_b.pk,
            "swimlane_id": self.swim_x.pk,
            "position": 0,
        })
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.card.refresh_from_db()
        self.assertEqual(self.card.column, self.col_b)
        self.assertEqual(CardMovement.objects.filter(card=self.card).count(), 1)
        movement = CardMovement.objects.get(card=self.card)
        self.assertEqual(movement.from_column, self.col_a)
        self.assertEqual(movement.to_column, self.col_b)

    def test_move_to_new_swimlane_creates_movement(self):
        resp = self.client.post(self._move_url(), {
            "column_id": self.col_a.pk,
            "swimlane_id": self.swim_y.pk,
            "position": 0,
        })
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.card.refresh_from_db()
        self.assertEqual(self.card.swimlane, self.swim_y)
        self.assertEqual(CardMovement.objects.filter(card=self.card).count(), 1)

    def test_reorder_within_same_cell_does_not_create_movement(self):
        Card.objects.create(
            board=self.board, column=self.col_a, swimlane=self.swim_x,
            title="Card 2", created_by=self.user, position=1,
        )
        resp = self.client.post(self._move_url(), {
            "column_id": self.col_a.pk,
            "swimlane_id": self.swim_x.pk,
            "position": 1,
        })
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.assertEqual(CardMovement.objects.filter(card=self.card).count(), 0)

    # Same-cell reorder semantics the client mirrors (#2277): ``position`` is a
    # RAW slot. A move within one cell does not compact the slot the card
    # leaves; the server clamps to [0, highest sibling + 1] and shifts every
    # other card at or above it by one. The phone's Move earlier sends the
    # previous card's position, Move later the next card's position + 1, and
    # optimisticMove.reorderWithinCellOptimistically renumbers the same way (its
    # vitest uses these numbers).
    def _cell_abcd(self, extra=()):
        cards = {"A": self.card}
        for name, pos in (("B", 1), ("C", 2), ("D", 3), *extra):
            cards[name] = Card.objects.create(
                board=self.board, column=self.col_a, swimlane=self.swim_x,
                title=name, created_by=self.user, position=pos,
            )
        return cards

    def _reorder(self, card, position):
        resp = self.client.post(
            f"/api/v1/boards/{self.board.pk}/cards/{card.pk}/move/",
            {"column_id": self.col_a.pk, "swimlane_id": self.swim_x.pk, "position": position},
        )
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.content)

    def _order(self, cards):
        by_pk = {c.pk: name for name, c in cards.items()}
        return "".join(
            by_pk[pk] for pk in Card.objects.filter(
                column=self.col_a, swimlane=self.swim_x,
            ).order_by("position", "pk").values_list("pk", flat=True)
        )

    def test_same_cell_move_uses_raw_slots(self):
        # Move later on B: C's position + 1 swaps B and C.
        cards = self._cell_abcd()
        self._reorder(cards["B"], cards["C"].position + 1)
        self.assertEqual(self._order(cards), "ACBD")
        self.assertEqual(
            dict(Card.objects.filter(pk__in=[c.pk for c in cards.values()]).values_list("title", "position")),
            {"Test Card": 0, "B": 3, "C": 2, "D": 4},
        )

    def test_same_cell_move_earlier_sends_previous_position(self):
        cards = self._cell_abcd()
        self._reorder(cards["C"], cards["B"].position)
        self.assertEqual(self._order(cards), "ACBD")

    def test_same_cell_move_to_the_end_sends_last_position_plus_one(self):
        cards = self._cell_abcd()
        self._reorder(cards["B"], cards["D"].position + 1)
        self.assertEqual(self._order(cards), "ACDB")

    def test_same_cell_move_to_own_index_plus_one_is_a_no_op(self):
        # Why the phone does not send "index + 1": the cell keeps the gap the
        # card leaves, so the card's own index + 1 is the slot right above it.
        cards = self._cell_abcd()
        self._reorder(cards["B"], 2)
        self.assertEqual(self._order(cards), "ABCD")

    def test_same_cell_step_past_a_hidden_card_lands_next_to_the_visible_neighbor(self):
        # A filter hides H (A0 B1 H2 C3, D moved to 4): stepping to the visible
        # neighbor's raw slot puts the card directly beside that neighbor.
        cards = self._cell_abcd(extra=(("H", 2),))
        Card.objects.filter(pk=cards["C"].pk).update(position=3)
        Card.objects.filter(pk=cards["D"].pk).update(position=4)
        for c in cards.values():
            c.refresh_from_db()
        self._reorder(cards["B"], cards["C"].position + 1)
        self.assertEqual(self._order(cards), "AHCBD")
        for c in cards.values():
            c.refresh_from_db()
        self._reorder(cards["B"], cards["C"].position)
        self.assertEqual(self._order(cards), "AHBCD")

    def test_move_cross_column_and_swimlane_simultaneously(self):
        resp = self.client.post(self._move_url(), {
            "column_id": self.col_b.pk,
            "swimlane_id": self.swim_y.pk,
            "position": 0,
        })
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.card.refresh_from_db()
        self.assertEqual(self.card.column, self.col_b)
        self.assertEqual(self.card.swimlane, self.swim_y)
        movement = CardMovement.objects.get(card=self.card)
        self.assertEqual(movement.from_column, self.col_a)
        self.assertEqual(movement.to_column, self.col_b)
        self.assertEqual(movement.from_swimlane, self.swim_x)
        self.assertEqual(movement.to_swimlane, self.swim_y)

    def test_move_validates_column_belongs_to_board(self):
        other_board = _make_board(self.user)
        other_col = Column.objects.create(board=other_board, name="Other", position=0)
        resp = self.client.post(self._move_url(), {
            "column_id": other_col.pk,
            "swimlane_id": self.swim_x.pk,
            "position": 0,
        })
        self.assertEqual(resp.status_code, status.HTTP_404_NOT_FOUND)

    def test_move_validates_swimlane_belongs_to_board(self):
        other_board = _make_board(self.user)
        other_swim = Swimlane.objects.create(board=other_board, name="Other", position=0)
        resp = self.client.post(self._move_url(), {
            "column_id": self.col_b.pk,
            "swimlane_id": other_swim.pk,
            "position": 0,
        })
        self.assertEqual(resp.status_code, status.HTTP_404_NOT_FOUND)

    def test_source_siblings_reordered_after_move(self):
        card2 = Card.objects.create(
            board=self.board, column=self.col_a, swimlane=self.swim_x,
            title="Card 2", created_by=self.user, position=1,
        )
        card3 = Card.objects.create(
            board=self.board, column=self.col_a, swimlane=self.swim_x,
            title="Card 3", created_by=self.user, position=2,
        )
        self.client.post(self._move_url(), {
            "column_id": self.col_b.pk,
            "swimlane_id": self.swim_x.pk,
            "position": 0,
        })
        card2.refresh_from_db()
        card3.refresh_from_db()
        self.assertEqual(card2.position, 0)
        self.assertEqual(card3.position, 1)

    def test_non_member_cannot_move_card(self):
        outsider = User.objects.create_user(username="outsider", password="pass")
        self.client.force_authenticate(outsider)
        resp = self.client.post(self._move_url(), {
            "column_id": self.col_b.pk,
            "swimlane_id": self.swim_x.pk,
            "position": 0,
        })
        self.assertEqual(resp.status_code, status.HTTP_404_NOT_FOUND)

    def test_response_includes_movement_when_changed(self):
        resp = self.client.post(self._move_url(), {
            "column_id": self.col_b.pk,
            "swimlane_id": self.swim_x.pk,
            "position": 0,
        })
        data = resp.json()
        self.assertIn("card", data)
        self.assertIn("movement", data)

    def test_response_excludes_movement_on_reorder(self):
        resp = self.client.post(self._move_url(), {
            "column_id": self.col_a.pk,
            "swimlane_id": self.swim_x.pk,
            "position": 0,
        })
        data = resp.json()
        self.assertIn("card", data)
        self.assertNotIn("movement", data)

    def test_movement_stores_denormalized_column_names(self):
        resp = self.client.post(self._move_url(), {
            "column_id": self.col_b.pk,
            "swimlane_id": self.swim_x.pk,
            "position": 0,
        })
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        movement = CardMovement.objects.get(card=self.card, from_column=self.col_a)
        self.assertEqual(movement.from_column_name, self.col_a.name)
        self.assertEqual(movement.to_column_name, self.col_b.name)
        self.assertEqual(movement.from_swimlane_name, self.swim_x.name)
        self.assertEqual(movement.to_swimlane_name, self.swim_x.name)

    def test_move_response_movement_includes_fk_fields(self):
        """#721 — movement in move response must include from/to column/swimlane names.

        Verifies that the CardMovement is re-fetched with select_related so that
        CardMovementSerializer can resolve from_column_name, to_column_name, etc.
        without issuing per-FK queries.
        """
        resp = self.client.post(self._move_url(), {
            "column_id": self.col_b.pk,
            "swimlane_id": self.swim_y.pk,
            "position": 0,
        })
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        data = resp.json()
        self.assertIn("movement", data)
        mv = data["movement"]
        self.assertEqual(mv["from_column_name"], self.col_a.name)
        self.assertEqual(mv["to_column_name"], self.col_b.name)
        self.assertEqual(mv["from_swimlane_name"], self.swim_x.name)
        self.assertEqual(mv["to_swimlane_name"], self.swim_y.name)
        self.assertIsNotNone(mv.get("moved_by"))

    def test_movement_api_returns_names_after_column_deleted(self):
        """Names must survive column deletion — the key regression being fixed."""
        col_b_name = self.col_b.name
        # Move card to col_b (creates the movement record we want to verify)
        self.client.post(self._move_url(), {
            "column_id": self.col_b.pk,
            "swimlane_id": self.swim_x.pk,
            "position": 0,
        })
        # Move card back to col_a so it survives col_b deletion
        # (Card.column has on_delete=CASCADE, so the card would be deleted with col_b)
        self.client.post(self._move_url(), {
            "column_id": self.col_a.pk,
            "swimlane_id": self.swim_x.pk,
            "position": 0,
        })
        # Delete col_b — simulates the bug scenario
        self.col_b.delete()

        resp = self.client.get(
            f"/api/v1/boards/{self.board.pk}/cards/{self.card.pk}/movements/"
        )
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        movements = resp.json()
        # The col_a→col_b movement now has to_column=null (FK nulled), name preserved
        move = next(m for m in movements if m["to_column"] is None and m["to_column_name"] == col_b_name)
        self.assertEqual(move["to_column_name"], col_b_name)

    def test_non_numeric_target_ids_answer_404_not_500(self):
        # The schema fuzzer sends a string where column_id/swimlane_id must be an
        # integer; the lookup raised ValueError and surfaced as a 500 (#1585).
        payloads = (
            {"column_id": "\u00dbD\u00eb{\u0984", "swimlane_id": -2142},
            {"column_id": self.col_b.pk, "swimlane_id": "abc"},
            {"column_id": {"a": 1}, "swimlane_id": self.swim_x.pk},
        )
        for payload in payloads:
            with self.subTest(payload=payload):
                resp = self.client.post(self._move_url(), payload, format="json")
                self.assertEqual(resp.status_code, status.HTTP_404_NOT_FOUND)
        self.card.refresh_from_db()
        self.assertEqual(self.card.column, self.col_a)


class CardMoveNonObjectBodyTests(TestCase):
    """A JSON body that isn't an object must 400, never 500 (#1120).

    `move()` reads `request.data.get("column_id")` etc. without first checking
    the parsed body is a mapping. A body that's valid JSON but not a JSON
    *object* — a bare number, string, array, `null`, or bool — makes every
    `.get()` call raise `AttributeError`, uncaught, as an unhandled 500.
    Found by the `backend-schema-fuzz` CI job's negative-data fuzzing.
    """

    def setUp(self):
        self._broadcast_patcher = patch("boards.broadcast.broadcast_board_event")
        self._broadcast_patcher.start()

        self.client = APIClient()
        self.user = User.objects.create_user(username="tester", password="pass")
        self.client.force_authenticate(self.user)

        self.board = _make_board(self.user)
        col = Column.objects.create(board=self.board, name="Backlog", position=0)
        swim = Swimlane.objects.create(board=self.board, name="Acme", position=0)
        self.card = Card.objects.create(
            board=self.board, column=col, swimlane=swim,
            title="Test Card", created_by=self.user, position=0,
        )

    def tearDown(self):
        self._broadcast_patcher.stop()

    def _move_url(self):
        return f"/api/v1/boards/{self.board.pk}/cards/{self.card.pk}/move/"

    def _post_raw_json(self, body):
        import json
        return self.client.post(
            self._move_url(), data=json.dumps(body), content_type="application/json",
        )

    def test_bare_number_body_400s(self):
        resp = self._post_raw_json(-15840000000000.0)
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)

    def test_bare_string_body_400s(self):
        resp = self._post_raw_json("not an object")
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)

    def test_bare_array_body_400s(self):
        resp = self._post_raw_json([1, 2, 3])
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)

    def test_null_body_400s(self):
        resp = self._post_raw_json(None)
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)
