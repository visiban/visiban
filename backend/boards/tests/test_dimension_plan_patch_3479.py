"""``PATCH .../dimension-plans/{field_id}/`` changes only the parts it names (#3479)."""
import threading
from datetime import date
from unittest import skipUnless
from unittest.mock import patch

from django.db import connection, connections, transaction
from django.test import TransactionTestCase
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import User
from boards import broadcast as _broadcast
from boards.models import BoardMembership, Card, CardActivity, CardDimensionPlan, Column, CustomFieldDefinition, Swimlane
from boards.tests.conftest import _make_board
from boards.tests.lock_wait import assert_blocked_on_lock
from boards.tests.test_dimension_plans_1922 import _Base


class DimensionPlanPatchTests(_Base):
    def setUp(self):
        super().setUp()
        self.owner = self.member("owner3479", BoardMembership.Role.MEMBER)
        CardDimensionPlan.objects.create(
            card=self.card, field_definition=self.dim, owner=self.owner,
            next_action="Draft", target_date=date(2026, 12, 1),
        )

    def patch(self, body, **kwargs):
        return self.client.patch(self.url(**kwargs), body, format="json")

    def plan(self):
        row = CardDimensionPlan.objects.get(card=self.card, field_definition=self.dim)
        return row.owner, row.next_action, row.target_date

    def test_each_part_changes_alone(self):
        resp = self.patch({"next_action": " Call Ana "})
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertEqual(resp.data["dimension_plans"][0]["next_action"], "Call Ana")
        self.assertEqual(self.plan(), (self.owner, "Call Ana", date(2026, 12, 1)))
        self.patch({"target_date": "2026-12-10"})
        self.assertEqual(self.plan(), (self.owner, "Call Ana", date(2026, 12, 10)))
        self.patch({"owner_id": self.admin.pk})
        self.assertEqual(self.plan(), (self.admin, "Call Ana", date(2026, 12, 10)))

    def test_null_and_blank_clear_a_part_and_an_empty_plan_is_removed(self):
        self.patch({"owner_id": None})
        self.assertEqual(self.plan(), (None, "Draft", date(2026, 12, 1)))
        self.patch({"next_action": ""})
        self.assertEqual(self.plan(), (None, "", date(2026, 12, 1)))
        resp = self.patch({"target_date": None})
        self.assertEqual(resp.data["dimension_plans"], [])
        self.assertFalse(CardDimensionPlan.all_objects.exists())

    def test_creates_a_plan_from_one_part(self):
        CardDimensionPlan.all_objects.all().delete()
        self.patch({"target_date": "2026-12-10"})
        self.assertEqual(self.plan(), (None, "", date(2026, 12, 10)))
        CardDimensionPlan.all_objects.all().delete()
        self.assertEqual(self.patch({}).status_code, 200)
        self.assertFalse(CardDimensionPlan.all_objects.exists())

    def test_history_records_only_the_changed_part(self):
        self.patch({"next_action": "Call Ana"})
        rows = CardActivity.objects.filter(card=self.card, event_type__startswith="dimension_")
        self.assertEqual(
            list(rows.values_list("event_type", "from_value", "to_value")),
            [("dimension_next_action_changed", "Draft", "Call Ana")],
        )

    def test_broadcasts_the_whole_plan_after_commit(self):
        before = self.card.version
        with patch("boards.services.cards._broadcast.record_board_event") as record, \
                self.captureOnCommitCallbacks(execute=True) as callbacks:
            resp = self.patch({"next_action": "Go"})
        self.assertEqual(resp.data["version"], before + 1)
        self.assertEqual(record.call_args.args[1], _broadcast.EVT_CARD_UPDATED)
        sent = record.call_args.args[2]["dimension_plans"][0]
        self.assertEqual((sent["next_action"], str(sent["target_date"])), ("Go", "2026-12-01"))
        self.assertEqual(sent["owner"]["id"], self.owner.pk)
        self.assertTrue(callbacks)

    def test_a_patch_that_changes_nothing_writes_nothing(self):
        before = (self.card.version, CardDimensionPlan.objects.get().updated_at)
        for body in ({}, {"next_action": " Draft "}, {"owner_id": self.owner.pk, "target_date": "2026-12-01"}):
            with patch("boards.services.cards._broadcast.record_board_event") as record:
                resp = self.patch(body)
            self.assertEqual((resp.status_code, resp.data["version"]), (200, before[0]), body)
            record.assert_not_called()
        self.assertEqual(CardDimensionPlan.objects.get().updated_at, before[1])
        # PUT keeps its behavior: a repeat still bumps the version.
        body = {"owner_id": self.owner.pk, "next_action": "Draft", "target_date": "2026-12-01"}
        self.assertEqual(self.client.put(self.url(), body, format="json").data["version"], before[0] + 1)

    def test_a_text_change_keeps_an_owner_who_is_no_longer_assignable(self):
        """An owner who is not submitted is neither refused nor cleared, and may be sent back.

        Once the plan names someone else, they can't be made its owner again.
        """
        BoardMembership.objects.filter(board=self.board, user=self.owner).update(role=BoardMembership.Role.VIEWER)
        self.assertEqual(self.patch({"next_action": "Go"}).status_code, 200)
        self.assertEqual(self.plan()[0], self.owner)
        self.assertEqual(self.patch({"owner_id": self.owner.pk}).status_code, 200)
        self.assertEqual(self.plan()[0], self.owner)
        self.assertEqual(self.patch({"owner_id": self.admin.pk}).status_code, 200)
        self.assertEqual(self.patch({"owner_id": self.owner.pk}).status_code, 400)
        self.assertEqual(self.plan()[0], self.admin)

    def test_a_refused_part_changes_nothing(self):
        outsider = User.objects.create_user(username="out3479", password="pass")
        for body in (
            {"owner_id": outsider.pk, "next_action": "x"}, {"next_action": "x" * 201},
            {"next_action": "a\x00b"}, {"target_date": "soon"},
            {"next_action": None},
        ):
            self.assertEqual(self.patch(body).status_code, 400, body)
        self.assertEqual(self.plan(), (self.owner, "Draft", date(2026, 12, 1)))

    def test_same_role_and_ownership_rule_as_put(self):
        for username, role, expected in (
            ("viewer3479", BoardMembership.Role.VIEWER, 403),
            ("collab3479", BoardMembership.Role.COLLABORATOR, 403),
            ("member3479", BoardMembership.Role.MEMBER, 403),  # not the card's creator
            ("admin3479b", BoardMembership.Role.ADMIN, 200),
        ):
            self.client.force_authenticate(self.member(username, role))
            self.assertEqual(self.patch({"next_action": username}).status_code, expected, username)
        self.client.force_authenticate(User.objects.create_user(username="none3479", password="pass"))
        self.assertEqual(self.patch({"next_action": "x"}).status_code, 404)
        self.assertEqual(self.plan()[1], "admin3479b")

    def test_a_moderator_may_change_another_users_card(self):
        mod = self.member("mod3479", BoardMembership.Role.MEMBER)
        BoardMembership.objects.filter(board=self.board, user=mod).update(is_moderator=True)
        self.client.force_authenticate(mod)
        self.assertEqual(self.patch({"next_action": "x"}).status_code, 200)

    def test_the_role_is_checked_before_the_body_the_field_and_the_card(self):
        missing = f"/api/v1/boards/{self.board.pk}/cards/999999/dimension-plans/999999/"
        for username, role in (("v3479", BoardMembership.Role.VIEWER), ("c3479", BoardMembership.Role.COLLABORATOR)):
            self.client.force_authenticate(self.member(username, role))
            self.assertEqual(self.patch({"next_action": "x" * 201}).status_code, 403, username)
            self.assertEqual(self.client.patch(missing, {}, format="json").status_code, 403, username)

    def test_an_archived_card_is_404(self):
        Card.objects.filter(pk=self.card.pk).update(archived_at=timezone.now())
        self.assertEqual(self.patch({"next_action": "x"}).status_code, 404)

    def test_a_field_that_is_not_a_dimension_here_is_404(self):
        text = CustomFieldDefinition.objects.create(board=self.board, name="Notes", field_type="text", position=1)
        self.assertEqual(self.patch({"next_action": "x"}, field=text).status_code, 404)


@skipUnless(connection.vendor == "postgresql", "row locks need PostgreSQL")
class ConcurrentPlanSavesTests(TransactionTestCase):
    def test_overlapping_saves_of_different_parts_both_survive(self):
        """Both requests are in the service, waiting for the card, before either writes."""
        admin = User.objects.create_user(username="race3479", password="pass")
        board = _make_board(admin)
        card = Card.objects.create(
            board=board, title="C", created_by=admin, position=0,
            column=Column.objects.create(board=board, name="Todo", position=0),
            swimlane=Swimlane.objects.create(board=board, name="Lane", position=0),
        )
        dim = CustomFieldDefinition.objects.create(
            board=board, name="Security", field_type="dropdown", choices_json=["A"], is_dimension=True,
        )
        CardDimensionPlan.objects.create(card=card, field_definition=dim, next_action="Old", target_date=date(2026, 12, 1))
        url = f"/api/v1/boards/{board.pk}/cards/{card.pk}/dimension-plans/{dim.pk}/"
        statuses = []

        def save(body):
            try:
                client = APIClient()
                client.force_authenticate(admin)
                statuses.append(client.patch(url, body, format="json").status_code)
            finally:
                connections.close_all()

        threads = [
            threading.Thread(target=save, args=(body,))
            for body in ({"next_action": "New"}, {"target_date": "2026-12-10"})
        ]
        # Patched once here, not in the threads: patch() is process-wide.
        with patch("boards.broadcast.broadcast_board_event"):
            with transaction.atomic():
                Card.objects.select_for_update().get(pk=card.pk)
                for thread in threads:
                    thread.start()
                for thread in threads:
                    assert_blocked_on_lock(self, thread, "the save did not wait for the card")
            for thread in threads:
                thread.join(timeout=30)
        self.assertEqual(statuses, [200, 200])
        plan = CardDimensionPlan.objects.get(card=card, field_definition=dim)
        self.assertEqual((plan.next_action, plan.target_date), ("New", date(2026, 12, 10)))
