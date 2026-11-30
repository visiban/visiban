"""Assertions added from the 2026-11-29 mutation baseline for ``services/cards.py`` (#2772).

The weekly run left 99 mutants alive in the card service: the 1.3 feature work
(assigner stamp and notification, creation/restore slot choice, override
payloads, the dimension-plan history) landed with outcome-level tests, not
exact-value ones. Each test pins a constant, a boundary, a persisted column or
the arguments a collaborator receives, so the mutant that changes it fails.
Entry requirements, force overrides and placement constraints belong to #2771.
"""

import dataclasses
from types import SimpleNamespace
from unittest.mock import patch

from django.db.models.query import QuerySet
from django.test import SimpleTestCase, TestCase

from boards.models import (
    BoardMembership,
    Card,
    CardMovement,
    CardOverride,
    Column,
    ColumnEntryRequirement,
    CustomFieldDefinition,
    Notification,
)
from boards.permissions import SITE_ADMIN
from boards.services import cards as svc
from boards.services.errors import (
    EntryRequirementsUnmet,
    InvalidOverrideReason,
    NotPermitted,
)
from boards.tests.conftest import (
    _make_board,
    _make_card,
    _make_column,
    _make_membership,
    _make_swimlane,
    _make_user,
)

ADMIN = BoardMembership.Role.ADMIN
MEMBER = BoardMembership.Role.MEMBER
VIEWER = BoardMembership.Role.VIEWER


def _render(card, movement=None):
    return {"id": card.pk, "title": card.title}


class ConstantsTests(SimpleTestCase):
    def test_force_roles_are_admin_and_site_admin(self):
        self.assertEqual(svc._FORCE_ROLES, (ADMIN, SITE_ADMIN))

    def test_warn_mode_is_the_wire_string(self):
        self.assertEqual(svc._WARN, "warn")

    def test_keep_column_is_a_distinct_plain_object(self):
        self.assertIsNotNone(svc.KEEP_COLUMN)
        self.assertIs(type(svc.KEEP_COLUMN), object)

    def test_outcome_and_entry_constraint_are_frozen(self):
        outcome = svc.PlacementOutcome()
        with self.assertRaises(dataclasses.FrozenInstanceError):
            outcome.reason = "x"
        constraint = svc.EntryRequirementsConstraint(
            mode="block", column=object(), swimlane_id=None
        )
        self.assertEqual(constraint.mode, "block")
        with self.assertRaises(dataclasses.FrozenInstanceError):
            constraint.mode = "warn"


class _Base(TestCase):
    def setUp(self):
        self.owner = _make_user("own2772")
        self.board = _make_board(self.owner)
        _make_membership(self.board, self.owner, "admin")
        self.col = _make_column(self.board, "Todo", 0, allow_card_creation=True)
        self.lane = _make_swimlane(self.board, "Lane", 0)

    def member(self, name, role="member", **kw):
        user = _make_user(name, **kw)
        _make_membership(self.board, user, role)
        return user

    def create(self, actor=None, *, column=None, assignee=None, **kw):
        column = column or self.col
        actor = actor or self.owner

        def save(position):
            return _make_card(
                column, self.lane, title="New", position=position, assignee=assignee
            )

        return svc.create_card(
            actor=actor,
            board=self.board,
            column_id=column.pk,
            swimlane_id=self.lane.pk,
            save=save,
            render=_render,
            **kw,
        )

    def require(self, column, mode="block"):
        field = CustomFieldDefinition.objects.create(
            board=self.board,
            name="Amount",
            field_type="number",
            position=0,
        )
        ColumnEntryRequirement.objects.create(
            column=column, field_definition=field, operator="gt", operand=1
        )
        column.entry_enforcement = mode
        column.save(update_fields=["entry_enforcement"])


class StampAssignedByTests(_Base):
    def test_stamps_the_actor_in_memory_and_in_the_row(self):
        assignee = self.member("as1")
        card = _make_card(self.col, self.lane, assignee=assignee)
        svc._stamp_assigned_by(card, self.owner)
        self.assertEqual(card.assigned_by_id, self.owner.pk)
        card.refresh_from_db()
        self.assertEqual(card.assigned_by_id, self.owner.pk)

    def test_no_assignee_is_left_alone(self):
        card = _make_card(self.col, self.lane)
        with self.assertNumQueries(0):
            svc._stamp_assigned_by(card, self.owner)
        self.assertIsNone(card.assigned_by_id)

    def test_existing_assigner_is_kept(self):
        assignee = self.member("as2")
        other = self.member("as2b")
        card = _make_card(self.col, self.lane, assignee=assignee, assigned_by=other)
        with self.assertNumQueries(0):
            svc._stamp_assigned_by(card, self.owner)
        self.assertEqual(card.assigned_by_id, other.pk)

    def test_actor_without_a_pk_writes_nothing(self):
        assignee = self.member("as3")
        card = _make_card(self.col, self.lane, assignee=assignee)
        with self.assertNumQueries(0):
            svc._stamp_assigned_by(card, SimpleNamespace())
        self.assertIsNone(card.assigned_by_id)


class AssignedNotificationRecipientTests(_Base):
    def recipient(self, assignee, actor=None):
        card = _make_card(self.col, self.lane, assignee=assignee)
        return svc._assigned_notification_recipient(
            card, actor or self.owner, self.board
        )

    def test_member_assignee_is_the_recipient(self):
        assignee = self.member("nr1")
        self.assertEqual(self.recipient(assignee), assignee)

    def test_no_assignee_has_no_recipient(self):
        self.assertIsNone(self.recipient(None))

    def test_self_assignment_has_no_recipient(self):
        self.assertIsNone(self.recipient(self.owner))

    def test_other_actor_than_assignee_is_not_a_self_assignment(self):
        assignee = self.member("nr2")
        actor = self.member("nr2b")
        self.assertEqual(self.recipient(assignee, actor), assignee)

    def test_inactive_assignee_has_no_recipient(self):
        self.assertIsNone(self.recipient(self.member("nr3", is_active=False)))

    def test_opted_out_assignee_has_no_recipient(self):
        self.assertIsNone(self.recipient(self.member("nr4", notif_card_assigned=False)))

    def test_inactive_and_opted_out_has_no_recipient(self):
        self.assertIsNone(
            self.recipient(
                self.member("nr5", is_active=False, notif_card_assigned=False)
            )
        )

    def test_non_member_assignee_has_no_recipient(self):
        self.assertIsNone(self.recipient(_make_user("nr6")))


class NotifyAssignedOnCreateTests(_Base):
    def test_sends_one_assigned_notification_with_exact_verb_and_context(self):
        assignee = self.member("na1")
        card = _make_card(self.col, self.lane, title="Ship it", assignee=assignee)
        with patch.object(svc, "create_notifications") as send:
            svc._notify_assigned_on_create(card, self.owner, self.board)
        send.assert_called_once()
        (notifications,), kwargs = send.call_args
        self.assertEqual(kwargs, {"context": {"previous_assignee_name": "Unassigned"}})
        (note,) = notifications
        self.assertEqual(note.recipient, assignee)
        self.assertEqual(note.actor, self.owner)
        self.assertEqual(note.action_type, Notification.ActionType.ASSIGNED)
        self.assertEqual(note.verb, 'You were assigned to "Ship it"')
        self.assertEqual(note.card, card)
        self.assertEqual(note.board, self.board)

    def test_sends_nothing_without_a_recipient(self):
        card = _make_card(self.col, self.lane, assignee=self.owner)
        with patch.object(svc, "create_notifications") as send:
            svc._notify_assigned_on_create(card, self.owner, self.board)
        send.assert_not_called()


class CreateCardTests(_Base):
    def _kinds(self, assignee, **kw):
        with self.captureOnCommitCallbacks(execute=True):
            self.create(assignee=assignee, **kw)
        notes = Notification.objects.filter(recipient=assignee)
        return sorted(notes.values_list("action_type", flat=True))

    def test_default_create_sends_no_assigned_notification(self):
        assignee = self.member("cc1")
        kinds = self._kinds(assignee)
        self.assertNotIn(Notification.ActionType.ASSIGNED, kinds)

    def test_notify_assignee_sends_assigned_and_skips_the_moved_one(self):
        assignee = self.member("cc2")
        kinds = self._kinds(assignee, notify_assignee=True)
        self.assertEqual(kinds, [Notification.ActionType.ASSIGNED])

    def test_without_notify_assignee_the_movement_is_not_marked_skipped(self):
        assignee = self.member("cc4")
        flags = []
        original = CardMovement.save

        def spy(movement, *a, **kw):
            flags.append(movement._skip_moved_notification)
            return original(movement, *a, **kw)

        with patch.object(CardMovement, "save", spy):
            self.create(assignee=assignee)
            self.create(assignee=assignee, notify_assignee=True)
            self.create(assignee=None, notify_assignee=True)
        self.assertEqual(flags, [False, True, False])

    def test_creator_is_stamped_as_assigner(self):
        assignee = self.member("cc5")
        card = self.create(assignee=assignee).card
        card.refresh_from_db()
        self.assertEqual(card.assigned_by_id, self.owner.pk)

    def test_invalid_override_reason_is_refused(self):
        with self.assertRaises(InvalidOverrideReason):
            self.create(override_reason=5)

    def test_role_gate_answers_before_the_override_reason(self):
        viewer = self.member("cc6", "viewer")
        with self.assertRaises(NotPermitted):
            self.create(viewer, override_reason=5)

    def test_clean_card_carries_no_stale_override_state(self):
        card = self.create().card
        self.assertIsNone(card._entry_override_at)
        self.assertEqual(card._entry_override_reason, "")

    def test_entry_requirements_are_checked_on_create(self):
        self.require(self.col, "block")
        with self.assertRaises(EntryRequirementsUnmet):
            self.create()
        self.assertEqual(Card.objects.count(), 0)

    def test_forced_create_returns_the_override_in_the_payload_and_the_reason(self):
        self.col.wip_limit = 1
        self.col.save(update_fields=["wip_limit"])
        _make_card(self.col, self.lane, title="Filler", position=0)
        result = self.create(force=True, override_reason="  big deal  ")
        self.assertIn("override", result.payload)
        row = CardOverride.objects.get(card=result.card)
        self.assertEqual(row.reason, "big deal")
        self.assertEqual(row.trigger, CardOverride.Trigger.CREATE)


class UpdateCardTests(_Base):
    def update(self, card, actor=None, **kw):
        return svc.update_card(
            actor=actor or self.owner,
            board=self.board,
            card=card,
            submitted=kw.pop("submitted", {}),
            apply=kw.pop("apply", lambda: None),
            render=_render,
            **kw,
        )

    def test_invalid_override_reason_is_refused(self):
        card = _make_card(self.col, self.lane)
        with self.assertRaises(InvalidOverrideReason):
            self.update(card, override_reason=5)

    def test_assignee_change_records_the_actor_and_clearing_clears_it(self):
        assignee = self.member("uc1")
        card = _make_card(self.col, self.lane)

        def assign():
            Card.objects.filter(pk=card.pk).update(assignee=assignee)
            card.assignee = assignee

        self.update(card, apply=assign, submitted={"assignee": assignee.pk})
        card.refresh_from_db()
        self.assertEqual(card.assigned_by_id, self.owner.pk)

        def clear():
            Card.objects.filter(pk=card.pk).update(assignee=None)
            card.assignee = None

        self.update(card, apply=clear, submitted={"assignee": None})
        card.refresh_from_db()
        self.assertIsNone(card.assigned_by_id)

    def test_unchanged_assignee_keeps_the_assigner(self):
        assignee = self.member("uc2")
        other = self.member("uc2b")
        card = _make_card(self.col, self.lane, assignee=assignee, assigned_by=other)
        self.update(card)
        card.refresh_from_db()
        self.assertEqual(card.assigned_by_id, other.pk)

    def test_no_override_outcome_when_weight_does_not_grow(self):
        card = _make_card(self.col, self.lane)
        with patch.object(svc, "record_overrides") as record:
            self.update(card)
        self.assertIsNone(record.call_args.args[0])


class UnarchiveCardTests(_Base):
    def archive(self, card):
        Card.objects.filter(pk=card.pk).update(archived_at=card.created_at)
        card.refresh_from_db()
        return card

    def unarchive(self, card, **kw):
        return svc.unarchive_card(
            actor=self.owner,
            board=self.board,
            card_id=card.pk,
            render=_render,
            **kw,
        )

    def test_invalid_override_reason_is_refused(self):
        card = self.archive(_make_card(self.col, self.lane))
        with self.assertRaises(InvalidOverrideReason):
            self.unarchive(card, override_reason=5)

    def test_column_row_lock_is_the_no_key_flavor(self):
        card = self.archive(_make_card(self.col, self.lane))
        calls = []
        real = QuerySet.select_for_update

        def spy(qs, *a, **kw):
            if qs.model is Column:
                calls.append(kw)
            return real(qs, *a, **kw)

        with patch.object(QuerySet, "select_for_update", spy):
            self.unarchive(card)
        self.assertIn({"no_key": True}, calls)
        self.assertNotIn({"no_key": False}, calls)

    def test_keeps_its_slot_when_only_an_archived_card_shares_it(self):
        card = self.archive(_make_card(self.col, self.lane, position=3))
        self.archive(_make_card(self.col, self.lane, position=3))
        self.unarchive(card)
        card.refresh_from_db()
        self.assertEqual(card.position, 3)

    def test_appends_after_the_highest_slot_when_a_live_card_took_it(self):
        card = self.archive(_make_card(self.col, self.lane, position=0))
        _make_card(self.col, self.lane, position=0)
        _make_card(self.col, self.lane, position=4)
        self.unarchive(card)
        card.refresh_from_db()
        self.assertEqual(card.position, 5)

    def test_entry_requirements_are_checked_on_restore(self):
        card = self.archive(_make_card(self.col, self.lane))
        self.require(self.col, "block")
        with self.assertRaises(EntryRequirementsUnmet):
            self.unarchive(card)
        card.refresh_from_db()
        self.assertIsNotNone(card.archived_at)

    def test_forced_restore_returns_the_override_in_the_payload(self):
        self.col.wip_limit = 1
        self.col.save(update_fields=["wip_limit"])
        _make_card(self.col, self.lane, title="Filler", position=0)
        card = self.archive(_make_card(self.col, self.lane, position=1))
        result = self.unarchive(card, force=True)
        self.assertIn("override", result.payload)
        self.assertEqual(
            CardOverride.objects.get(card=card).trigger, CardOverride.Trigger.RESTORE
        )


class SetDimensionPlanTests(_Base):
    def setUp(self):
        super().setUp()
        self.dim = CustomFieldDefinition.objects.create(
            board=self.board,
            name="Security",
            field_type="dropdown",
            choices_json=["Pending", "Approved"],
            is_dimension=True,
            position=0,
        )
        self.card = _make_card(self.col, self.lane, created_by=self.owner)

    def put(self, actor, **kw):
        return svc.set_dimension_plan(
            actor=actor,
            board=self.board,
            card_id=self.card.pk,
            field=self.dim,
            owner=None,
            next_action="Go",
            target_date=None,
            render=_render,
            **kw,
        )

    def test_a_member_may_not_plan_a_card_they_did_not_create(self):
        member = self.member("sd1")
        with self.assertRaises(NotPermitted) as ctx:
            self.put(member)
        self.assertEqual(str(ctx.exception), "You can only edit cards you created.")

    def test_fires_the_card_updated_hook_with_the_ids(self):
        with patch.object(svc, "_fire_hooks") as fire:
            self.put(self.owner)
        fire.assert_called_once_with(
            "card.updated", self.card.pk, self.board.pk, self.owner.pk
        )
