"""MCP ``set_dimension_plan`` write tool and the card's ``dimension_plans`` (#2704).

The tool speaks MCP's vocabulary (#512): the dimension is named by field name
and the owner by username, never by an internal id.
"""
import json
from unittest.mock import patch

from boards.models import BoardMembership, CardActivity, CardDimensionPlan, CustomFieldDefinition
from boards.tests.conftest import _make_board, _make_card, _make_column, _make_swimlane, _make_user

from .test_mcp_crud import CrudToolsTestCase


class SetDimensionPlanToolTests(CrudToolsTestCase):
    def setUp(self):
        super().setUp()
        self.dim = CustomFieldDefinition.objects.create(
            board=self.board, name="Security", field_type="dropdown",
            choices_json=["Pending", "Approved"], is_dimension=True, position=0,
        )
        self.card = _make_card(self.column, self.swimlane, title="Plan me")

    def test_sets_the_plan_records_history_and_returns_the_card_with_the_plan(self):
        result = self._call(
            "set_dimension_plan", self.write_token, card_id=self.card.id, field="Security",
            owner=self.user.username.upper(), next_action="Book review", target_date="2026-12-01",
        )
        self.assertEqual(result["id"], self.card.id)
        plan = CardDimensionPlan.objects.get(card=self.card)
        self.assertEqual((plan.owner_id, plan.next_action, str(plan.target_date)),
                         (self.user.id, "Book review", "2026-12-01"))
        self.assertEqual(len(result["dimension_plans"]), 1)
        returned = result["dimension_plans"][0]
        self.assertEqual(returned["field"], {"id": self.dim.id, "uid": self.dim.uid, "name": "Security"})
        self.assertEqual(returned["owner"], {"username": self.user.username, "display_name": self.user.display_name})
        self.assertNotIn("id", returned["owner"])
        self.assertEqual((returned["next_action"], returned["target_date"]), ("Book review", "2026-12-01"))
        self.assertEqual(
            CardActivity.objects.filter(card=self.card, event_type__startswith="dimension_").count(), 3,
        )
        # list_cards carries the same shape, so an agent can discover the field name.
        listed = self._call("list_cards", self.write_token, board_id=self.board.id)
        row = next(c for c in listed if c["id"] == self.card.id)
        self.assertEqual(row["dimension_plans"], result["dimension_plans"])

    def test_a_plan_hidden_by_turning_dimension_off_is_neither_shown_nor_writable(self):
        """#3488: the row is kept, but no MCP surface sees it until Dimension is on again."""
        CardDimensionPlan.objects.create(card=self.card, field_definition=self.dim, next_action="Kept 7319.58")

        def shown():
            listed = self._call("list_cards", self.write_token, board_id=self.board.id)
            row = next(c for c in listed if c["id"] == self.card.id)
            surfaces = [json.dumps(row["dimension_plans"])]
            for uri in (f"card://{self.card.id}", f"board://{self.board.id}"):
                status, body = self._read_resource(uri, self.write_token)
                self.assertEqual(status, 200, body)
                self.assertIn("Plan me", str(body))
                surfaces.append(str(body))
            return ["Kept 7319.58" in text for text in surfaces]

        self.assertEqual(shown(), [True, True, True])
        CustomFieldDefinition.objects.filter(pk=self.dim.pk).update(is_dimension=False)
        self.assertEqual(shown(), [False, False, False])
        result = self._call(
            "set_dimension_plan", self.write_token, card_id=self.card.id, field="Security", next_action="Overwrite",
        )
        self.assertEqual(result["error"]["code"], "object_not_found")
        self.assertEqual(CardDimensionPlan.all_objects.get().next_action, "Kept 7319.58")
        CustomFieldDefinition.objects.filter(pk=self.dim.pk).update(is_dimension=True)
        self.assertEqual(shown(), [True, True, True])

    def test_empty_owner_leaves_the_plan_without_an_owner(self):
        result = self._call(
            "set_dimension_plan", self.write_token, card_id=self.card.id, field="Security",
            owner="", next_action="Chase",
        )
        self.assertIsNone(result["dimension_plans"][0]["owner"])
        self.assertIsNone(CardDimensionPlan.objects.get(card=self.card).owner_id)

    def _plan(self, **arguments):
        return self._call(
            "set_dimension_plan", self.write_token, card_id=self.card.id, field="Security", **arguments,
        )

    def _stored(self):
        plan = CardDimensionPlan.objects.get(card=self.card)
        return (plan.owner_id, plan.next_action, plan.target_date and str(plan.target_date))

    def _full_plan(self):
        self._plan(owner=self.user.username, next_action="Book review", target_date="2026-12-01")
        return (self.user.id, "Book review", "2026-12-01")

    def _state(self):
        self.card.refresh_from_db()
        history = CardActivity.objects.filter(card=self.card, event_type__startswith="dimension_").count()
        return (self.card.version, self.card.updated_at, history)

    def test_each_argument_alone_keeps_the_other_two(self):
        """#3597: omitted means unchanged, as on update_card."""
        owner_id, action, date = self._full_plan()
        other = self._add_member("member")
        self._plan(next_action="Chase")
        self.assertEqual(self._stored(), (owner_id, "Chase", date))
        self._plan(target_date="2026-12-15")
        self.assertEqual(self._stored(), (owner_id, "Chase", "2026-12-15"))
        result = self._plan(owner=other.username)
        self.assertEqual(self._stored(), (other.id, "Chase", "2026-12-15"))
        self.assertEqual(result["dimension_plans"][0]["next_action"], "Chase")

    def test_empty_string_clears_only_that_argument(self):
        owner_id, action, date = self._full_plan()
        for argument, expected in (
            ("owner", (None, action, date)),
            ("next_action", (owner_id, "", date)),
            ("target_date", (owner_id, action, None)),
        ):
            with self.subTest(argument=argument):
                self._full_plan()
                self._plan(**{argument: ""})
                self.assertEqual(self._stored(), expected)

    def test_null_is_the_same_as_omitted(self):
        stored = self._full_plan()
        before = self._state()
        result = self._plan(owner=None, next_action=None, target_date=None)
        self.assertNotIn("error", result)
        self.assertEqual(self._stored(), stored)
        self.assertEqual(self._state(), before)

    def test_clearing_all_three_removes_the_plan(self):
        for together in (True, False):
            with self.subTest(together=together):
                self._full_plan()
                if together:
                    result = self._plan(owner="", next_action="", target_date="")
                else:
                    self._plan(owner="")
                    self._plan(next_action="")
                    result = self._plan(target_date="")
                self.assertEqual(result["dimension_plans"], [])
                self.assertFalse(CardDimensionPlan.all_objects.exists())

    def test_no_argument_changes_nothing_and_returns_the_card(self):
        for planned in (False, True):
            with self.subTest(planned=planned):
                if planned:
                    self._full_plan()
                before = self._state()
                with patch("boards.broadcast.broadcast_board_event") as broadcast, \
                        self.captureOnCommitCallbacks(execute=True):
                    result = self._plan()
                broadcast.assert_not_called()
                self.assertEqual(self._state(), before)
                # Nothing was broadcast, but the tool still renders the card.
                self.assertEqual((result["id"], result["version"]), (self.card.id, before[0]))
                self.assertEqual(len(result["dimension_plans"]), int(planned))
                self.assertEqual(CardDimensionPlan.all_objects.count(), int(planned))

    def _broadcasts(self, **arguments):
        with patch("boards.broadcast.broadcast_board_event") as broadcast, \
                self.captureOnCommitCallbacks(execute=True):
            self._plan(**arguments)
        return [call.args[1] for call in broadcast.call_args_list]

    def test_only_a_call_with_all_three_bumps_the_version_for_a_repeated_plan(self):
        self._full_plan()
        self.assertEqual(self._broadcasts(next_action="Chase"), ["card.updated"])
        before = self._state()
        self.assertEqual(self._broadcasts(next_action="Chase"), [])
        self.assertEqual(self._state(), before)
        self.assertEqual(
            self._broadcasts(owner=self.user.username, next_action="Chase", target_date="2026-12-01"),
            ["card.updated"],
        )
        self.assertEqual(self._state()[0], before[0] + 1)

    def test_an_owner_who_is_no_longer_assignable_is_kept(self):
        member = self._add_member("member")
        self._plan(owner=member.username, next_action="Chase")
        BoardMembership.objects.filter(board=self.board, user=member).delete()
        result = self._plan(next_action="Chase again")
        self.assertNotIn("error", result)
        self.assertEqual(self._stored(), (member.id, "Chase again", None))

    def test_a_refused_argument_changes_none_of_the_others(self):
        stored = self._full_plan()
        for arguments, name in (
            ({"owner": "no-such-user", "next_action": "New"}, "owner"),
            ({"target_date": "not-a-date", "next_action": "New"}, "target_date"),
            ({"next_action": "x" * 201}, "next_action"),
            ({"next_action": "a\x00"}, "next_action"),
        ):
            with self.subTest(name=name):
                result = self._plan(**arguments)
                self.assertEqual(result["error"]["code"], "validation_error", result)
                self.assertIn(name, result["error"]["errors"])
                self.assertEqual(self._stored(), stored)

    def test_empty_target_date_clears_it_and_a_malformed_one_is_still_refused(self):
        self._call(
            "set_dimension_plan", self.write_token, card_id=self.card.id, field="Security",
            next_action="Chase", target_date="2026-12-01",
        )
        result = self._call(
            "set_dimension_plan", self.write_token, card_id=self.card.id, field="Security",
            target_date="",
        )
        self.assertIsNone(result["dimension_plans"][0]["target_date"])
        self.assertIsNone(CardDimensionPlan.objects.get(card=self.card).target_date)
        self.assertEqual(result["dimension_plans"][0]["next_action"], "Chase")
        # All three empty removes the plan, as documented.
        gone = self._call(
            "set_dimension_plan", self.write_token, card_id=self.card.id, field="Security",
            owner="", next_action="", target_date="",
        )
        self.assertEqual(gone["dimension_plans"], [])
        bad = self._call(
            "set_dimension_plan", self.write_token, card_id=self.card.id, field="Security",
            target_date="not-a-date",
        )
        self.assertEqual(bad["error"]["code"], "validation_error")
        self.assertIn("target_date", bad["error"]["errors"])

    def test_non_dimension_unknown_or_other_board_field_is_not_found(self):
        CustomFieldDefinition.objects.create(board=self.board, name="Notes", field_type="text", position=1)
        other_board = _make_board(_make_user("other2704"), name="Other")
        _make_column(other_board, name="C", order=0)
        _make_swimlane(other_board, name="S", order=0)
        CustomFieldDefinition.objects.create(
            board=other_board, name="Legal", field_type="dropdown",
            choices_json=["A"], is_dimension=True, position=0,
        )
        for name in ("Notes", "Legal", "Nope", "security"):
            result = self._call(
                "set_dimension_plan", self.write_token, card_id=self.card.id, field=name,
                next_action="x",
            )
            self.assertEqual(result["error"]["code"], "object_not_found", (name, result))
        self.assertFalse(CardDimensionPlan.all_objects.exists())

    def test_owner_who_is_not_an_assignable_member_is_a_validation_error(self):
        stranger = _make_user("stranger2704")
        viewer = self._add_member("viewer")
        inactive = self._add_member("member")
        inactive.is_active = False
        inactive.save(update_fields=["is_active"])
        for username in (stranger.username, viewer.username, inactive.username, "no-such-user"):
            result = self._call(
                "set_dimension_plan", self.write_token, card_id=self.card.id, field="Security",
                owner=username,
            )
            self.assertEqual(result["error"]["code"], "validation_error", (username, result))
            self.assertEqual(
                result["error"]["errors"], {"owner": ["No assignable board member has this username."]}, username,
            )
        self.assertFalse(CardDimensionPlan.all_objects.exists())

    def test_nul_in_field_or_owner_is_a_validation_error(self):
        for argument in ("field", "owner"):
            arguments = {"card_id": self.card.id, "field": "Security", argument: "Sec\x00"}
            result = self._call("set_dimension_plan", self.write_token, **arguments)
            self.assertEqual(result["error"]["code"], "validation_error", (argument, result))
            self.assertIn(argument, result["error"]["errors"])

    def test_viewer_is_denied(self):
        viewer = self._add_member("viewer")
        result = self._call(
            "set_dimension_plan", self._pat(viewer), card_id=self.card.id, field="Security",
            next_action="x",
        )
        self.assertEqual(result["error"]["code"], "permission_denied")
        self.assertFalse(CardDimensionPlan.all_objects.exists())

    def test_member_is_denied_on_a_card_someone_else_created(self):
        member = self._add_member("member")
        self.assertNotEqual(self.card.created_by_id, member.id)
        result = self._call(
            "set_dimension_plan", self._pat(member), card_id=self.card.id, field="Security",
            next_action="x",
        )
        self.assertEqual(result["error"]["code"], "permission_denied", result)
        self.assertFalse(CardDimensionPlan.all_objects.exists())
        self.assertFalse(CardActivity.objects.filter(card=self.card, event_type__startswith="dimension_").exists())

    def test_a_call_with_no_plan_argument_is_still_gated(self):
        """The no-change path returns the card, so the gates must run before it."""
        for role in ("viewer", "member"):  # the member did not create self.card
            with self.subTest(role=role):
                result = self._call(
                    "set_dimension_plan", self._pat(self._add_member(role)),
                    card_id=self.card.id, field="Security",
                )
                self.assertEqual(result["error"]["code"], "permission_denied", result)

    def test_member_may_plan_a_card_they_created(self):
        member = self._add_member("member")
        own = _make_card(self.column, self.swimlane, title="Mine", created_by=member, position=1)
        result = self._call(
            "set_dimension_plan", self._pat(member), card_id=own.id, field="Security",
            owner=member.username, next_action="Mine to do",
        )
        self.assertEqual(result["dimension_plans"][0]["owner"]["username"], member.username)
