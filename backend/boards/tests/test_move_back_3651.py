"""Taking back your own last move is not refused by a limit (#3651).

The server recognizes a move back from the card's latest movement, so every
path (a drag, a menu, the Move back button, the API, MCP) gets the same rule and
the client says nothing about it. Any other move has every limit in force.
"""

from datetime import timedelta
from unittest.mock import patch

from django.contrib.auth.models import AnonymousUser
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from boards.models import (
    BoardMembership, Card, CardActivity, CardMovement, CardOverride, Column, ColumnEntryRequirement,
    CustomFieldDefinition, CustomFieldValue, SubColumn, Swimlane,
)
from boards.services.cards import MOVE_BACK_NOTE, MOVE_BACK_WINDOW, _is_move_back
from boards.tests.conftest import _make_board, _make_user


class _MoveBackBoard(TestCase):
    """Columns Left, Origin, Right and lanes One, Two. The member's card starts
    in Origin / One at position 1, between two other cards."""

    def setUp(self):
        broadcast = patch("boards.broadcast.broadcast_board_event")
        self.broadcast = broadcast.start()
        self.addCleanup(broadcast.stop)
        self.admin = _make_user("mb-admin")
        self.member = _make_user("mb-member")
        self.other = _make_user("mb-other")
        self.viewer = _make_user("mb-viewer")
        self.board = _make_board(self.admin, enforce_wip_limits=True, enforce_weight_limits=True)
        for user, role in ((self.member, "member"), (self.other, "member"), (self.viewer, "viewer")):
            BoardMembership.objects.create(board=self.board, user=user, role=role)
        self.left, self.origin, self.right = (
            Column.objects.create(board=self.board, name=name, position=i)
            for i, name in enumerate(["Left", "Origin", "Right"])
        )
        self.one, self.two = (
            Swimlane.objects.create(board=self.board, name=name, position=i) for i, name in enumerate(["One", "Two"])
        )
        self.fillers = [self.make("Before", 0), self.make("After", 2)]
        self.card = self.make("Mine", 1)

    def make(self, title, position, **kw):
        fields = {"column": self.origin, "swimlane": self.one, "created_by": self.member, "weight": 3, **kw}
        return Card.objects.create(board=self.board, title=title, position=position, **fields)

    def move(self, column, lane=None, *, card=None, user=None, query="", **body):
        client = APIClient()
        client.force_authenticate(user or self.member)
        return client.post(
            f"/api/v1/boards/{self.board.pk}/cards/{(card or self.card).pk}/move/{query}",
            {"column_id": column.pk, "swimlane_id": (lane or self.one).pk, "position": 1, **body},
            format="json",
        )

    def leave(self, column=None, lane=None, **kw):
        """Move the card out of Origin / One and return the movement's id."""
        resp = self.move(column or self.right, lane, **kw)
        self.assertEqual(resp.status_code, 200, resp.data)
        return resp.data["movement"]["id"]

    def full(self, **board_fields):
        """Origin holds more cards than its limit, before and after the card leaves."""
        Column.objects.filter(pk=self.origin.pk).update(wip_limit=1)
        if board_fields:
            type(self.board).objects.filter(pk=self.board.pk).update(**board_fields)

    def assert_refused(self, resp, code="wip_limit_exceeded", status=409):
        self.assertEqual((resp.status_code, resp.data["code"]), (status, code))


class LimitsOnTheWayBackTests(_MoveBackBoard):
    def assert_only_the_move_back_passes(self, code, movement_id):
        # The same move once the window has closed, so the limit does trip.
        latest = CardMovement.objects.filter(pk=movement_id)
        left_at = latest.get().moved_at
        latest.update(moved_at=left_at - MOVE_BACK_WINDOW)
        self.assert_refused(self.move(self.origin), code)
        latest.update(moved_at=left_at)
        resp = self.move(self.origin)
        self.assertEqual(resp.status_code, 200, resp.data)
        self.card.refresh_from_db()
        self.assertEqual(
            (self.card.column_id, self.card.swimlane_id, self.card.position), (self.origin.pk, self.one.pk, 1),
        )
        # Not an override: nothing is recorded as forced, or as let in on a warning.
        self.assertNotIn("override", resp.data)
        self.assertNotIn("entry_unmet", resp.data)
        self.assertFalse(CardOverride.objects.exists())
        self.assertEqual(resp.data["movement"]["notes"], MOVE_BACK_NOTE)
        return resp

    def test_column_wip_limit_soft(self):
        self.full()
        self.assert_only_the_move_back_passes("wip_limit_exceeded", self.leave())

    def test_column_wip_limit_hard(self):
        self.full(enforce_wip_hard=True)
        self.assert_only_the_move_back_passes("wip_hard_blocked", self.leave())

    def test_column_weight_limit(self):
        Column.objects.filter(pk=self.origin.pk).update(weight_limit=6)
        self.assert_only_the_move_back_passes("weight_limit_exceeded", self.leave())

    def test_swimlane_limits(self):
        for fields, code in (
            ({"wip_limit": 1, "limit_enforcement": "block"}, "swimlane_wip_limit_exceeded"),
            ({"wip_limit": 1, "limit_enforcement": "hard"}, "swimlane_wip_hard_blocked"),
            ({"wip_limit": None, "weight_limit": 6, "limit_enforcement": "block"}, "swimlane_weight_limit_exceeded"),
        ):
            for column in (self.right, self.origin):  # with and without a column change
                with self.subTest(code=code, column=column.name):
                    Swimlane.objects.filter(pk=self.one.pk).update(**fields)
                    self.assert_only_the_move_back_passes(code, self.leave(column, self.two))

    def test_class_limit_soft_and_hard(self):
        field = CustomFieldDefinition.objects.create(
            board=self.board, name="Class", field_type="dropdown", choices_json=["Expedite"],
        )
        type(self.board).objects.filter(pk=self.board.pk).update(class_of_service_field=field)
        Column.objects.filter(pk=self.origin.pk).update(
            class_wip_limits={"field": field.pk, "limits": {"Expedite": 1}},
        )
        for card in (self.card, self.fillers[0]):
            CustomFieldValue.objects.create(card=card, field_definition=field, value="Expedite")
        self.assert_only_the_move_back_passes("class_wip_limit_exceeded", self.leave())
        type(self.board).objects.filter(pk=self.board.pk).update(enforce_wip_hard=True)
        self.assert_only_the_move_back_passes("class_wip_hard_blocked", self.leave())

    def test_entry_requirements_of_a_previous_column_to_the_right(self):
        field = CustomFieldDefinition.objects.create(board=self.board, name="Amount", field_type="text")
        ColumnEntryRequirement.objects.create(column=self.origin, field_definition=field, operator="filled")
        for mode in ("block", "hard"):
            with self.subTest(mode=mode):
                Column.objects.filter(pk=self.origin.pk).update(entry_enforcement=mode)
                resp = self.assert_only_the_move_back_passes("entry_requirements_unmet", self.leave(self.left))
                self.assertIsNone(CardMovement.objects.get(pk=resp.data["movement"]["id"]).entry_unmet)

    def test_force_on_a_move_back(self):
        # Needless: a member's is not refused, and nothing was overridden.
        self.full()
        self.leave()
        resp = self.move(self.origin, query="?force=true")
        self.assertEqual((resp.status_code, resp.data["movement"]["notes"]), (200, MOVE_BACK_NOTE))
        self.assertFalse(CardOverride.objects.exists())
        # An admin who forces it says so on purpose: recorded with the reason, as on any move.
        self.leave(user=self.admin)
        resp = self.move(self.origin, user=self.admin, query="?force=true", override_reason="Second try")
        self.assertEqual((resp.status_code, resp.data["movement"]["notes"]), (200, ""))
        self.assertEqual(CardOverride.objects.get().reason, "Second try")

    def test_a_warn_column_still_flags_the_card(self):
        field = CustomFieldDefinition.objects.create(board=self.board, name="Amount", field_type="text")
        ColumnEntryRequirement.objects.create(column=self.origin, field_definition=field, operator="filled")
        Column.objects.filter(pk=self.origin.pk).update(entry_enforcement="warn")
        self.leave(self.left)
        self.assertIn("entry_unmet", self.move(self.origin).data)

    def test_a_warn_column_over_its_limit_still_flags_the_card(self):
        # The limit refuses and the move back passes it, but Warn still records.
        field = CustomFieldDefinition.objects.create(board=self.board, name="Amount", field_type="text")
        ColumnEntryRequirement.objects.create(column=self.origin, field_definition=field, operator="filled")
        Column.objects.filter(pk=self.origin.pk).update(entry_enforcement="warn")
        for hard in (False, True):
            with self.subTest(hard=hard):
                self.full(enforce_wip_hard=hard)
                self.leave(self.left)
                resp = self.move(self.origin)
                self.assertEqual((resp.status_code, resp.data["movement"]["notes"]), (200, MOVE_BACK_NOTE))
                self.assertIn("entry_unmet", resp.data)
                self.assertTrue(CardMovement.objects.get(pk=resp.data["movement"]["id"]).entry_unmet)
                self.assertFalse(CardOverride.objects.exists())

    def test_an_assignee_who_forces_a_move_back_needs_no_reason(self):
        # ``force`` would ask an assignee for a reason; a move back needs neither.
        self.full(allow_assignee_override=True)
        Card.objects.filter(pk=self.card.pk).update(assignee=self.member, assigned_by=self.admin)
        self.leave()
        resp = self.move(self.origin, query="?force=true")
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertEqual(resp.data["movement"]["notes"], MOVE_BACK_NOTE)
        self.assertFalse(CardOverride.objects.exists())

    def test_a_return_no_limit_refuses_is_an_ordinary_move_with_no_extra_query(self):
        Column.objects.filter(pk=self.origin.pk).update(wip_limit=9)
        self.leave()
        with patch("boards.services.cards._is_move_back") as asked:
            resp = self.move(self.origin)
        self.assertEqual((resp.status_code, resp.data["movement"]["notes"]), (200, ""))
        asked.assert_not_called()

    def test_the_mcp_tool_gets_the_same_rule(self):
        from mcp_server import tools

        self.full(enforce_wip_hard=True)
        with patch("mcp_server.tools.get_current_user", return_value=self.member):
            self.leave()
            back = tools.move_card(card_id=self.card.pk, to_column_id=self.origin.pk)
            self.assertNotIn("error", back)
            self.assertEqual(CardMovement.objects.get(pk=back["movement"]["id"]).notes, MOVE_BACK_NOTE)
            self.leave()
            CardMovement.objects.filter(card=self.card).update(moved_by=self.other)
            refused = tools.move_card(card_id=self.card.pk, to_column_id=self.origin.pk)
        self.assertEqual(refused["error"]["code"], "wip_hard_blocked")

    def test_any_sub_column_of_the_stage_and_the_move_is_written_and_broadcast(self):
        for i, name in enumerate(["Doing", "Ready"]):
            SubColumn.objects.create(column=self.origin, position=i, name=name, uid=f"mbsub{i}")
        self.full(enforce_wip_hard=True)
        Card.objects.filter(pk=self.card.pk).update(gates_passed=0)
        # Dropped in another sub-column than it left: still the same stage and lane.
        self.leave()
        self.broadcast.reset_mock()
        with self.captureOnCommitCallbacks(execute=True):
            resp = self.move(self.origin, gates_passed=1)
        self.assertEqual((resp.status_code, resp.data["card"]["gates_passed"]), (200, 1))
        movement = CardMovement.objects.get(pk=resp.data["movement"]["id"])
        self.assertEqual(
            (movement.from_column_id, movement.to_column_id, movement.moved_by_id, movement.notes),
            (self.right.pk, self.origin.pk, self.member.pk, MOVE_BACK_NOTE),
        )
        self.assertIn("card.moved", [call.args[1] for call in self.broadcast.call_args_list])


class OrdinaryMoveTests(_MoveBackBoard):
    """Every condition that fails leaves the limit in force, with the ordinary refusal."""

    def setUp(self):
        super().setUp()
        self.full(enforce_wip_hard=True)
        self.movement_id = self.leave()

    def assert_ordinary(self, column=None, lane=None, **kw):
        resp = self.move(column or self.origin, lane, **kw)
        self.assert_refused(resp, "wip_hard_blocked")
        return resp

    def change(self, **fields):
        CardMovement.objects.filter(pk=self.movement_id).update(**fields)

    def test_a_card_with_no_movement(self):
        bare = self.make("No history", 0, column=self.right)
        self.assert_ordinary(card=bare)

    def test_another_cards_movement(self):
        # Every condition holds for the mover's other card, moved last, and not for this one.
        self.change(moved_by=self.other)
        self.make("Third", 3)
        self.assertEqual(self.move(self.right, card=self.fillers[0]).status_code, 200)
        self.assert_ordinary()
        self.assertEqual(self.move(self.origin, card=self.fillers[0]).status_code, 200)

    def test_another_persons_movement(self):
        self.assert_ordinary(user=self.other)
        self.assert_ordinary(user=self.admin)
        self.change(moved_by=None)  # the mover's account was deleted
        self.assert_ordinary()

    def test_an_older_movement(self):
        self.leave(self.left)
        self.leave(self.right)
        self.assert_ordinary()

    def test_a_different_column_or_lane(self):
        Column.objects.filter(pk=self.left.pk).update(wip_limit=1)
        self.make("In left", 0, column=self.left)
        self.assert_ordinary(self.left)
        self.assert_ordinary(self.origin, self.two)

    def test_the_card_is_no_longer_where_the_movement_put_it(self):
        # Moved with no CardMovement of its own, as the Django admin does.
        for fields in ({"column": self.left}, {"swimlane": self.two}, {"gates_passed": 1}):
            with self.subTest(fields=list(fields)):
                Card.objects.filter(pk=self.card.pk).update(
                    **{"column": self.right, "swimlane": self.one, "gates_passed": 0, **fields},
                )
                self.assert_ordinary()

    def test_the_window(self):
        now = timezone.now()
        self.change(moved_at=now - MOVE_BACK_WINDOW - timedelta(seconds=1))
        self.assert_ordinary()
        self.change(moved_at=now - MOVE_BACK_WINDOW + timedelta(seconds=30))
        self.assertEqual(self.move(self.origin).status_code, 200)

    def test_a_deleted_column_or_lane_or_an_archive_event_or_an_imported_row(self):
        whole = {
            "from_column": self.origin, "from_swimlane": self.one, "to_column": self.right, "to_swimlane": self.one,
            "movement_type": "move", "imported_from_username": None,
        }
        for fields in (
            {"from_column": None}, {"from_swimlane": None}, {"to_column": None}, {"to_swimlane": None},
            {"movement_type": "unarchived"}, {"imported_from_username": ""},
        ):
            with self.subTest(fields=fields):
                self.change(**{**whole, **fields})
                self.assert_ordinary()

    def test_no_actor_never_matches_a_movement_with_no_mover(self):
        self.change(moved_by=None)
        self.card.refresh_from_db()
        self.assertFalse(_is_move_back(
            board=self.board, card=self.card, actor=AnonymousUser(),
            target_column=self.origin, target_swimlane=self.one,
        ))

    def edit(self, **body):
        client = APIClient()
        client.force_authenticate(self.member)
        resp = client.patch(f"/api/v1/boards/{self.board.pk}/cards/{self.card.pk}/", body, format="json")
        self.assertEqual(resp.status_code, 200, resp.data)

    def test_a_card_that_got_heavier_since(self):
        # It would come back past a weight limit it was never held against.
        self.edit(weight=50)
        self.assert_ordinary()
        self.edit(weight=2)  # lighter than when it left
        self.assertEqual(self.move(self.origin).status_code, 200)

    def test_a_weight_change_that_cannot_be_read_counts_as_heavier(self):
        # An imported history row is free text, and may carry a later date.
        row = CardActivity.objects.create(
            card=self.card, event_type=CardActivity.EventType.WEIGHT_CHANGE, from_value="", to_value="3",
        )
        self.assert_ordinary()
        CardActivity.objects.filter(pk=row.pk).update(from_value="heavy")
        self.assert_ordinary()

    def test_force_on_an_ordinary_move_answers_as_before(self):
        type(self.board).objects.filter(pk=self.board.pk).update(enforce_wip_hard=False)
        resp = self.move(self.origin, user=self.other, query="?force=true")
        self.assertEqual(resp.status_code, 403)
        type(self.board).objects.filter(pk=self.board.pk).update(allow_assignee_override=True)
        Card.objects.filter(pk=self.card.pk).update(assignee=self.other, assigned_by=self.admin)
        resp = self.move(self.origin, user=self.other, query="?force=true")
        self.assert_refused(resp, "override_reason_required", 400)

    def test_a_card_that_changed_class_since(self):
        class_field, other = (
            CustomFieldDefinition.objects.create(
                board=self.board, name=name, field_type="dropdown", choices_json=["Expedite"], position=i,
            ) for i, name in enumerate(["Class", "Other"])
        )
        type(self.board).objects.filter(pk=self.board.pk).update(class_of_service_field=class_field)
        self.edit(custom_field_values=[{"field_definition": class_field.pk, "value": "Expedite"}])
        self.assert_ordinary()
        CustomFieldValue.objects.all().delete()
        self.edit(custom_field_values=[{"field_definition": other.pk, "value": "Expedite"}])
        self.assertEqual(self.move(self.origin).status_code, 200)

    def test_a_move_back_cannot_be_moved_back(self):
        self.assertEqual(self.move(self.origin).status_code, 200)
        Column.objects.filter(pk=self.right.pk).update(wip_limit=1)
        self.make("In right", 0, column=self.right)
        self.assert_ordinary(self.right)

    def test_a_move_elsewhere_is_not_marked(self):
        self.assertEqual(self.move(self.left).data["movement"]["notes"], "")

    def test_role_assignment_and_version_still_apply(self):
        self.assertEqual(self.move(self.origin, user=self.viewer).status_code, 403)
        self.assert_refused(self.move(self.origin, version=10_000), "version_conflict")
        # Assigned to someone else since, on a card the mover did not create.
        Card.objects.filter(pk=self.card.pk).update(created_by=self.admin, assignee=self.other)
        self.assert_refused(self.move(self.origin), "permission_denied", 403)
