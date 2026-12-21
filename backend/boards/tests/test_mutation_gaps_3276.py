"""Gap tests for the mutants that survived the 2026-12-20 weekly run (#3276).

``group_derived_board_roles`` (the bulk lookup the member import uses, #1441)
had no test in the permissions target's list, so its 11 mutants all survived.
"""

from django.test import TestCase

from boards.models import Board
from boards.permissions import group_derived_board_roles
from boards.tests.conftest import _make_user
from groups.models import Group, GroupMembership


class GroupDerivedBoardRolesTests(TestCase):
    def setUp(self):
        self.owner = _make_user("gdrs-owner")
        self.alice = _make_user("gdrs-alice")
        self.bob = _make_user("gdrs-bob")
        self.carol = _make_user("gdrs-carol")
        self.parent = Group.objects.create(name="P", owner=self.owner)
        self.child = Group.objects.create(
            name="C", owner=self.owner, parent=self.parent
        )

    def _board(self, group):
        board = Board.objects.create(name="B", owner=self.owner, group=group)
        return Board.objects.select_related("group__parent__parent").get(pk=board.pk)

    def test_board_without_a_group_maps_every_user_to_none_with_no_query(self):
        board = self._board(None)
        with self.assertNumQueries(0):
            result = group_derived_board_roles([self.alice, self.bob], board)
        self.assertEqual(result, {self.alice.pk: None, self.bob.pk: None})

    def test_no_users_is_an_empty_mapping(self):
        board = self._board(self.parent)
        with self.assertNumQueries(0):
            self.assertEqual(group_derived_board_roles([], board), {})

    def test_roles_resolve_per_user_nearest_ancestor_first_in_one_query(self):
        GroupMembership.objects.create(
            group=self.parent, user=self.alice, role=GroupMembership.Role.ADMIN
        )
        GroupMembership.objects.create(
            group=self.parent, user=self.bob, role=GroupMembership.Role.ADMIN
        )
        GroupMembership.objects.create(
            group=self.child, user=self.bob, role=GroupMembership.Role.MEMBER
        )
        board = self._board(self.child)
        with self.assertNumQueries(1):
            result = group_derived_board_roles([self.alice, self.bob, self.carol], board)
        self.assertEqual(
            result,
            {
                self.alice.pk: GroupMembership.Role.ADMIN,
                self.bob.pk: GroupMembership.Role.MEMBER,
                self.carol.pk: None,
            },
        )

    def test_a_user_outside_the_requested_list_is_not_returned(self):
        GroupMembership.objects.create(
            group=self.parent, user=self.carol, role=GroupMembership.Role.ADMIN
        )
        result = group_derived_board_roles([self.alice], self._board(self.parent))
        self.assertEqual(result, {self.alice.pk: None})


# ---------------------------------------------------------------------------
# services/cards.py (cards target)
# ---------------------------------------------------------------------------
from types import SimpleNamespace  # noqa: E402
from unittest.mock import MagicMock, patch  # noqa: E402

from django.test import SimpleTestCase  # noqa: E402

from boards.models import BoardMembership, CardActivity, CardOverride  # noqa: E402
from boards.services import cards as svc  # noqa: E402
from boards.services.errors import EntryRequirementsUnmet  # noqa: E402
from boards.tests.conftest import _make_card, _make_column, _make_membership, _make_swimlane  # noqa: E402
from boards.tests.test_card_service_mutation_gaps_2772 import _Base, _render  # noqa: E402

CARD_LINKS = "boards.services.card_links"


class _ConstraintError(Exception):
    def __init__(self, label):
        super().__init__(label)
        self.label = label

    def body(self):
        return {"label": self.label}


class _Cards:
    def __init__(self, count):
        self._count = count

    def count(self):
        return self._count


def _pc(mode, label, scope="column", scope_uid="", limit=1):
    return svc.PlacementConstraint(
        kind="wip", mode=mode, limit=limit, cards=_Cards(5),
        error=lambda n, label=label: _ConstraintError(label),
        scope=scope, scope_uid=scope_uid,
    )


UNMET = {"requirement_uid": "r", "operator": "gt", "field_uid": "f", "field_set_uid": None}


class _Entry:
    kind = "entry_requirements"

    def __init__(self, mode):
        self.mode = mode

    def error(self, unmet, also=None):
        return EntryRequirementsUnmet(column_name="Done", mode=self.mode, unmet=unmet, also=also)


class DefaultsAndHelpersTests(SimpleTestCase):
    def test_placement_outcome_defaults_are_empty_tuples_and_strings(self):
        outcome = svc.PlacementOutcome()
        self.assertEqual(outcome.unmet, ())
        self.assertEqual(outcome.warn_unmet, ())
        self.assertEqual(outcome.reason, "")
        self.assertEqual(outcome.forced, ())
        self.assertIsNone(outcome.actor_basis)

    def test_constraint_scope_defaults_to_the_column_with_an_empty_uid(self):
        constraint = svc.PlacementConstraint(
            kind="wip", mode="block", limit=1, cards=None, error=None,
        )
        self.assertEqual(constraint.scope, "column")
        self.assertEqual(constraint.scope_uid, "")

    def test_a_wip_limit_of_zero_or_less_is_no_limit(self):
        self.assertIsNone(svc.active_wip_limit(0))
        self.assertIsNone(svc.active_wip_limit(-2))
        self.assertIsNone(svc.active_wip_limit(None))
        self.assertEqual(svc.active_wip_limit(1), 1)

    def test_weight_limits_are_not_suspended_when_the_marker_is_absent(self):
        board = SimpleNamespace(enforce_weight_limits=False)
        self.assertIs(svc._weight_limits_suspended(board), False)
        board.weight_limits_suspended = True
        self.assertIs(svc._weight_limits_suspended(board), True)
        board.enforce_weight_limits = True
        self.assertIs(svc._weight_limits_suspended(board), False)


class EvaluateWithEntryTests(TestCase):
    def run_entry(self, constraints, entry, **kw):
        card = SimpleNamespace(weight=1)
        kw.setdefault("role", "admin")
        kw.setdefault("force", False)
        kw.setdefault("override_reason", None)
        return svc._evaluate_with_entry(
            constraints, entry, [UNMET],
            card=card, actor=None, board=None, **kw,
        )

    def test_hard_refusal_lists_the_others_in_trip_order_and_the_entry_without_also(self):
        constraints = [
            _pc("block", "soft"), _pc("hard", "hard-1"), _pc("hard", "hard-2"),
        ]
        with self.assertRaises(_ConstraintError) as ctx:
            self.run_entry(constraints, _Entry("block"))
        body = ctx.exception.body()
        self.assertEqual(body["label"], "hard-1")
        self.assertEqual(
            [b.get("label") for b in body["also"][:-1]], ["hard-2", "soft"],
        )
        entry_body = body["also"][-1]
        self.assertEqual(entry_body["code"], "entry_requirements_unmet")
        self.assertNotIn("also", entry_body)

    def test_unforced_entry_refusal_carries_every_tripped_limit(self):
        with self.assertRaises(EntryRequirementsUnmet) as ctx:
            self.run_entry([_pc("block", "soft")], _Entry("block"))
        self.assertEqual([b["label"] for b in ctx.exception.also], ["soft"])

    def test_a_forced_entry_override_snapshots_scope_uid_and_limit(self):
        constraints = [
            _pc("block", "a", scope="swimlane", scope_uid="lane-uid", limit=3),
            _pc("block", "b", scope="column", scope_uid="col-uid", limit=1),
        ]
        outcome = self.run_entry(
            constraints, _Entry("block"), force=True, override_reason="why",
        )
        self.assertEqual(outcome.forced, ("wip", "entry_requirements"))
        self.assertEqual(outcome.reason, "why")
        self.assertEqual(
            outcome.unmet[:2],
            (
                {"kind": "wip", "scope": "swimlane", "uid": "lane-uid", "limit": 3},
                {"kind": "wip", "scope": "column", "uid": "col-uid", "limit": 1},
            ),
        )
        self.assertEqual(outcome.unmet[2]["kind"], "entry_requirements")

    def test_a_forced_soft_limit_alone_has_no_warn_unmet(self):
        outcome = svc._evaluate_constraints(
            [_pc("block", "a")], card=SimpleNamespace(weight=1), role="admin", force=True,
        )
        self.assertEqual(outcome.forced, ("wip",))
        self.assertEqual(outcome.warn_unmet, ())


class RecordOverridesTests(_Base):
    def test_activity_joins_the_forced_kinds_with_a_comma(self):
        card = _make_card(self.col, self.lane)
        outcome = svc.PlacementOutcome(
            forced=("wip", "weight"), actor_basis="admin", reason="because",
        )
        svc.record_overrides(
            outcome, card=card, actor=self.owner, trigger=CardOverride.Trigger.MOVE,
        )
        activity = CardActivity.objects.get(
            card=card, event_type=CardActivity.EventType.OVERRIDE_USED,
        )
        self.assertEqual(activity.to_value, "wip,weight")
        self.assertEqual(activity.from_value, "admin")


class RecordCardUpdatedFramesTests(_Base):
    def test_no_ids_renders_nothing_and_ids_render_once(self):
        render_many = MagicMock(return_value=[{"id": 1}])
        with patch.object(svc, "_broadcast_after_commit") as bc:
            svc.record_card_updated_frames(self.board, [], self.owner.pk, render_many)
            render_many.assert_not_called()
            bc.assert_not_called()
            svc.record_card_updated_frames(
                self.board, (i for i in [1]), self.owner.pk, render_many,
            )
        render_many.assert_called_once_with(self.board, [1])
        self.assertEqual(bc.call_count, 1)


class EnforceColumnLimitsEntryTests(_Base):
    def _enforce(self, card, **kw):
        kw.setdefault("swimlane", None)
        return svc.enforce_column_limits(
            board=self.board, column=self.col, card=card, role="admin", force=False,
            lock=False, source=None, actor=self.owner, **kw,
        )

    def test_entry_requirements_are_off_unless_asked_for(self):
        self.require(self.col, "block")
        card = _make_card(self.col, self.lane)
        self.assertIs(self._enforce(card), svc._NOTHING_FORCED)
        with self.assertRaises(EntryRequirementsUnmet):
            self._enforce(card, check_entry=True)

    def test_met_requirements_pass_without_a_column_limit(self):
        self.require(self.col, "block")
        card = _make_card(self.col, self.lane)
        with patch.object(svc.EntryRequirementsConstraint, "evaluate", return_value=None):
            self.assertIs(self._enforce(card, check_entry=True), svc._NOTHING_FORCED)

    def test_the_entry_constraint_reads_the_target_lane_else_the_cards_own(self):
        self.require(self.col, "block")
        card = _make_card(self.col, self.lane)
        other = _make_swimlane(self.board, "Other", 1)
        real = svc.EntryRequirementsConstraint
        with patch.object(svc, "EntryRequirementsConstraint", wraps=real) as ctor:
            with self.assertRaises(EntryRequirementsUnmet):
                self._enforce(card, check_entry=True)
            self.assertEqual(ctor.call_args.kwargs["swimlane_id"], self.lane.pk)
            with self.assertRaises(EntryRequirementsUnmet):
                self._enforce(card, check_entry=True, swimlane=other)
            self.assertEqual(ctor.call_args.kwargs["swimlane_id"], other.pk)


class SwimlaneConstraintScopeTests(_Base):
    def test_swimlane_constraints_carry_the_lane_scope_and_uid(self):
        self.lane.wip_limit = 1
        self.lane.weight_limit = 5
        self.lane.limit_enforcement = "block"
        self.lane.save()
        self.lane.refresh_from_db()
        card = _make_card(self.col, self.lane)
        constraints = svc._swimlane_constraints(
            self.board, self.lane, self.col, card, check_wip=True, check_weight=True,
        )
        self.assertEqual([c.kind for c in constraints], ["wip", "weight"])
        for constraint in constraints:
            self.assertEqual(constraint.scope, "swimlane")
            self.assertEqual(constraint.scope_uid, self.lane.uid)


class UpdateCardPingsTests(_Base):
    def update(self, card, apply, submitted):
        return svc.update_card(
            actor=self.owner, board=self.board, card=card, submitted=submitted,
            apply=apply, render=_render,
        )

    def test_next_action_change_is_recorded_only_when_submitted_and_changed(self):
        card = _make_card(self.col, self.lane)

        def set_action(card=card):
            card.next_action = "Call them"
            card.save(update_fields=["next_action"])

        self.update(card, set_action, {"next_action": "Call them"})
        row = CardActivity.objects.get(
            card=card, event_type=CardActivity.EventType.NEXT_ACTION_CHANGE,
        )
        self.assertEqual((row.from_value, row.to_value), ("", "Call them"))

    def test_an_unchanged_or_unsubmitted_next_action_writes_no_row(self):
        card = _make_card(self.col, self.lane)
        self.update(card, lambda: None, {"next_action": ""})

        def set_action(card=card):
            card.next_action = "Silent"
            card.save(update_fields=["next_action"])

        self.update(card, set_action, {})
        self.assertFalse(
            CardActivity.objects.filter(
                card=card, event_type=CardActivity.EventType.NEXT_ACTION_CHANGE,
            ).exists()
        )

    def test_deferred_updates_collect_the_id_and_render_no_payload(self):
        card = _make_card(self.col, self.lane)
        deferred = []
        result = svc.update_card(
            actor=self.owner, board=self.board, card=card, submitted={},
            apply=lambda: None, render=_render, deferred_card_updates=deferred,
        )
        self.assertIsNone(result.payload)
        self.assertEqual(deferred, [card.pk])
        self.assertIsNotNone(
            svc.update_card(
                actor=self.owner, board=self.board, card=card, submitted={},
                apply=lambda: None, render=_render,
            ).payload
        )

    def test_child_shown_ping_fires_for_a_title_or_assignee_change_only(self):
        assignee = self.member("shown1")
        card = _make_card(self.col, self.lane)

        def retitle(card=card):
            card.title = "Renamed"
            card.save(update_fields=["title"])

        def reassign(card=card):
            card.assignee = assignee
            card.save(update_fields=["assignee"])

        def reprioritize(card=card):
            card.priority = "high"
            card.save(update_fields=["priority"])

        for apply, submitted, expected in (
            (retitle, {"title": "Renamed"}, 1),
            (reassign, {"assignee": assignee.pk}, 1),
            (reprioritize, {"priority": "high"}, 0),
        ):
            with self.subTest(change=apply.__name__):
                with patch(f"{CARD_LINKS}.announce_child_shown_changed") as ping:
                    self.update(card, apply, submitted)
                self.assertEqual(ping.call_count, expected)


class MoveCardPingTests(_Base):
    def setUp(self):
        super().setUp()
        self.doing = _make_column(self.board, "Doing", 1)

    def move(self, card, column, position=0):
        return svc.move_card(
            actor=self.owner, board=self.board, card_id=card.pk,
            target_column_id=column.pk, target_swimlane_id=self.lane.pk,
            position=position, render=_render,
        )

    def test_a_reorder_in_one_cell_sends_only_the_shown_change_ping(self):
        first = _make_card(self.col, self.lane, title="a", position=0)
        _make_card(self.col, self.lane, title="b", position=1)
        with patch(f"{CARD_LINKS}.announce_child_shown_changed") as shown, patch(
            f"{CARD_LINKS}.announce_children_changed"
        ) as children:
            self.move(first, self.col, position=1)
        shown.assert_called_once_with([first.pk], board=self.board, actor_id=self.owner.pk)
        children.assert_not_called()

    def test_a_move_that_changes_nothing_sends_no_shown_change_ping(self):
        only = _make_card(self.col, self.lane, title="solo", position=0)
        with patch(f"{CARD_LINKS}.announce_child_shown_changed") as shown:
            self.move(only, self.col, position=0)
        shown.assert_not_called()

    def test_a_column_move_asks_for_the_release_only_when_it_may_matter(self):
        for parents, children, expected in (
            (None, None, (True, True)),
            ([], [], (False, False)),
            ([1], [2], (True, True)),
        ):
            with self.subTest(parents=parents, children=children):
                card = _make_card(self.col, self.lane, title="m", position=0)
                with patch(
                    f"{CARD_LINKS}.announce_parent_changed", return_value=parents
                ), patch(
                    f"{CARD_LINKS}.announce_children_changed", return_value=children
                ), patch(f"{CARD_LINKS}.announce_child_shown_changed") as shown, patch(
                    "boards.services.planned_children.release_on_move"
                ) as release:
                    self.move(card, self.doing)
                shown.assert_not_called()
                kwargs = release.call_args.kwargs
                self.assertEqual((kwargs["may_be_parent"], kwargs["may_be_child"]), expected)

    def test_a_forward_move_is_checked_against_entry_requirements(self):
        later = _make_column(self.board, "Later", 5)
        self.require(later, "block")
        card = _make_card(self.col, self.lane)
        with self.assertRaises(EntryRequirementsUnmet):
            self.move(card, later)


# ---------------------------------------------------------------------------
# set_block_category denial text
# ---------------------------------------------------------------------------
from boards.services.errors import NotPermitted  # noqa: E402
from boards.tests.test_card_blocked_state import _BlockTestBase  # noqa: E402


class SetBlockCategoryDenialTests(_BlockTestBase):
    def test_a_member_on_a_card_they_did_not_create_gets_the_exact_denial(self):
        self._block()
        member = _make_user("cat_denied_member")
        _make_membership(self.board, member, role=BoardMembership.Role.MEMBER)
        with self.assertRaises(NotPermitted) as ctx:
            svc.set_block_category(
                actor=member,
                board=self.board,
                card_id=self.card.id,
                category=None,
                render=_render,
                role=BoardMembership.Role.MEMBER,
            )
        self.assertEqual(str(ctx.exception.detail), "You can only change blocks on cards you created.")

    def test_a_category_change_fires_the_card_updated_hook(self):
        self._block()
        with patch.object(svc, "_fire_hooks") as fire:
            svc.set_block_category(
                actor=self.owner,
                board=self.board,
                card_id=self.card.id,
                category="external",
                render=_render,
            )
        fire.assert_called_once_with("card.updated", self.card.id, self.board.id, self.owner.id)


# ---------------------------------------------------------------------------
# move_card: the entry check runs on a forward column move only
# ---------------------------------------------------------------------------
from boards.tests.test_entry_requirements_1923 import _Fixture  # noqa: E402


class MoveCardEntryCheckDirectionTests(_Fixture):
    def _check_entry_flags(self, **move_kw):
        with patch.object(
            svc, "enforce_column_limits", wraps=svc.enforce_column_limits
        ) as spy:
            resp = self._move(self.member, **move_kw)
        self.assertEqual(resp.status_code, 200)
        return [call.kwargs["check_entry"] for call in spy.call_args_list]

    def test_forward_move_checks_entry(self):
        self.assertEqual(self._check_entry_flags(), [True])

    def test_backward_move_does_not_check_entry(self):
        self.card.column = self.dst
        self.card.save(update_fields=["column"])
        self.assertEqual(self._check_entry_flags(column=self.src), [False])

    def test_lane_only_move_does_not_check_entry(self):
        self.assertEqual(self._check_entry_flags(column=self.src, lane=self.other_lane), [False])
