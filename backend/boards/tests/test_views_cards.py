"""Tests for CardViewSet: CRUD, update activity tracking, comments, checklist, movements."""
import json
from unittest.mock import patch

from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from accounts.models import User
from boards.card_signals import signal_today
from boards.models import (
    Board, BoardMembership, Card, CardActivity, CardChecklist, CardComment,
    CardMovement, Column, Swimlane, Label, Notification,
)


PATCH_BROADCAST = "boards.broadcast.broadcast_board_event"


def _make_board(owner):
    board = Board.objects.create(name="B", owner=owner)
    BoardMembership.objects.create(board=board, user=owner, role=BoardMembership.Role.ADMIN)
    col = Column.objects.create(board=board, name="Backlog", position=0, allow_card_creation=True)
    col2 = Column.objects.create(board=board, name="Done", position=1, allow_card_creation=False)
    swim = Swimlane.objects.create(board=board, name="General", position=0)
    return board, col, col2, swim


def _make_card(board, col, swim, user, title="Card"):
    return Card.objects.create(
        board=board, column=col, swimlane=swim,
        title=title, created_by=user, position=0,
    )


class CardCreateTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="u", password="pass")
        self.board, self.col, self.col2, self.swim = _make_board(self.user)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    @patch(PATCH_BROADCAST)
    def test_create_card_success(self, _):
        r = self.client.post(
            f"/api/v1/boards/{self.board.id}/cards/",
            {"title": "New card", "column": self.col.id, "swimlane": self.swim.id},
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)
        self.assertEqual(r.json()["title"], "New card")
        # Creation movement is logged
        card = Card.objects.get(id=r.json()["id"])
        self.assertEqual(card.movements.count(), 1)

    def test_create_card_in_no_creation_column_rejected(self):
        r = self.client.post(
            f"/api/v1/boards/{self.board.id}/cards/",
            {"title": "X", "column": self.col2.id, "swimlane": self.swim.id},
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_viewer_cannot_create_card(self):
        viewer = User.objects.create_user(username="viewer", password="pass")
        BoardMembership.objects.create(board=self.board, user=viewer, role=BoardMembership.Role.VIEWER)
        self.client.force_authenticate(viewer)
        r = self.client.post(
            f"/api/v1/boards/{self.board.id}/cards/",
            {"title": "X", "column": self.col.id, "swimlane": self.swim.id},
        )
        self.assertIn(r.status_code, [status.HTTP_403_FORBIDDEN, status.HTTP_404_NOT_FOUND])


class CardDeleteTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="u", password="pass")
        self.board, self.col, _, self.swim = _make_board(self.user)
        self.card = _make_card(self.board, self.col, self.swim, self.user)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    @patch(PATCH_BROADCAST)
    def test_delete_card(self, _):
        r = self.client.delete(f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/")
        self.assertEqual(r.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(Card.objects.filter(pk=self.card.id).exists())

    def test_viewer_cannot_delete_card(self):
        viewer = User.objects.create_user(username="viewer", password="pass")
        BoardMembership.objects.create(board=self.board, user=viewer, role=BoardMembership.Role.VIEWER)
        self.client.force_authenticate(viewer)
        r = self.client.delete(f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/")
        self.assertIn(r.status_code, [status.HTTP_403_FORBIDDEN, status.HTTP_404_NOT_FOUND])


class CardUpdateTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="u", password="pass")
        self.assignee = User.objects.create_user(username="assignee", password="pass")
        self.board, self.col, _, self.swim = _make_board(self.user)
        BoardMembership.objects.create(board=self.board, user=self.assignee, role=BoardMembership.Role.MEMBER)
        self.card = _make_card(self.board, self.col, self.swim, self.user)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    @patch(PATCH_BROADCAST)
    def test_update_title_logs_activity(self, _):
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/",
            {"title": "New Title"},
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertTrue(
            CardActivity.objects.filter(
                card=self.card, event_type=CardActivity.EventType.TITLE_CHANGE
            ).exists()
        )

    @patch(PATCH_BROADCAST)
    def test_update_priority_logs_activity(self, _):
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/",
            {"priority": "high"},
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertTrue(
            CardActivity.objects.filter(
                card=self.card, event_type=CardActivity.EventType.PRIORITY_CHANGE
            ).exists()
        )

    @patch(PATCH_BROADCAST)
    def test_update_assignee_creates_notification(self, _):
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/",
            {"assignee_id": self.assignee.id},
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertTrue(
            Notification.objects.filter(
                recipient=self.assignee, card=self.card
            ).exists()
        )

    @patch(PATCH_BROADCAST)
    def test_update_labels(self, _):
        label = Label.objects.create(board=self.board, name="Bug", color="#F00")
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/",
            {"label_ids": [label.id]},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertIn(label.id, [lbl["id"] for lbl in r.json()["labels"]])

    @patch(PATCH_BROADCAST)
    def test_setting_due_date_logs_activity(self, _):
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/",
            {"due_date": "2099-06-15"},
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        act = CardActivity.objects.filter(
            card=self.card, event_type=CardActivity.EventType.DUE_DATE_CHANGE
        ).first()
        self.assertIsNotNone(act)
        self.assertEqual(act.from_value, "")  # was null → empty string
        self.assertEqual(act.to_value, "2099-06-15")

    @patch(PATCH_BROADCAST)
    def test_changing_due_date_logs_activity(self, _):
        self.card.due_date = "2099-01-01"
        self.card.save()
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/",
            {"due_date": "2099-06-15"},
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        act = CardActivity.objects.filter(
            card=self.card, event_type=CardActivity.EventType.DUE_DATE_CHANGE
        ).first()
        self.assertIsNotNone(act)
        self.assertEqual(act.from_value, "2099-01-01")
        self.assertEqual(act.to_value, "2099-06-15")

    @patch(PATCH_BROADCAST)
    def test_clearing_due_date_logs_activity(self, _):
        self.card.due_date = "2099-06-15"
        self.card.save()
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/",
            {"due_date": None},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        act = CardActivity.objects.filter(
            card=self.card, event_type=CardActivity.EventType.DUE_DATE_CHANGE
        ).first()
        self.assertIsNotNone(act)
        self.assertEqual(act.from_value, "2099-06-15")
        self.assertEqual(act.to_value, "")  # cleared → empty string

    @patch(PATCH_BROADCAST)
    def test_unchanged_due_date_does_not_log_activity(self, _):
        self.card.due_date = "2099-06-15"
        self.card.save()
        res = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/",
            {"due_date": "2099-06-15"},
        )
        self.assertEqual(res.status_code, 200)
        self.assertEqual(
            CardActivity.objects.filter(
                card=self.card, event_type=CardActivity.EventType.DUE_DATE_CHANGE
            ).count(),
            0,
        )


class CardCreatedByNullabilityTests(TestCase):
    """Card.created_by is null (not absent) once the creating user is gone (#1138).

    Covers the SET_NULL FK response shape directly — the schema-level nullable
    declaration is pinned separately in test_serializer_schema_annotations.py.
    """

    def setUp(self):
        self.user = User.objects.create_user(username="u", password="pass")
        self.board, self.col, self.col2, self.swim = _make_board(self.user)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_retrieve_card_with_null_created_by(self):
        # Mirrors a row predating the ownership migration, or one whose
        # creator has since been deleted (on_delete=SET_NULL).
        card = Card.objects.create(
            board=self.board, column=self.col, swimlane=self.swim,
            title="Orphaned", created_by=None, position=0,
        )
        r = self.client.get(f"/api/v1/boards/{self.board.id}/cards/{card.id}/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertIsNone(r.json()["created_by"])


class CardCommentsTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="u", password="pass")
        self.board, self.col, _, self.swim = _make_board(self.user)
        self.card = _make_card(self.board, self.col, self.swim, self.user)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    @patch(PATCH_BROADCAST)
    def test_post_comment(self, _):
        r = self.client.post(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/comments/",
            {"body": "Hello world"},
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)
        self.assertEqual(CardComment.objects.filter(card=self.card).count(), 1)

    @patch(PATCH_BROADCAST)
    def test_get_comments(self, _):
        CardComment.objects.create(card=self.card, author=self.user, body="Hi")
        r = self.client.get(f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/comments/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(len(r.json()), 1)

    @patch(PATCH_BROADCAST)
    def test_mention_creates_notification(self, _):
        mentioned = User.objects.create_user(username="alice", password="pass")
        BoardMembership.objects.create(board=self.board, user=mentioned, role=BoardMembership.Role.MEMBER)
        r = self.client.post(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/comments/",
            {"body": "Hey @alice check this"},
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)
        self.assertTrue(
            Notification.objects.filter(recipient=mentioned, card=self.card).exists()
        )

    @patch(PATCH_BROADCAST)
    def test_mention_of_non_member_ignored(self, _):
        non_member = User.objects.create_user(username="bob", password="pass")
        r = self.client.post(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/comments/",
            {"body": "Hey @bob"},
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)
        self.assertFalse(
            Notification.objects.filter(recipient=non_member).exists()
        )


class CardMovementsActivitiesTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="u", password="pass")
        self.board, self.col, self.col2, self.swim = _make_board(self.user)
        self.card = _make_card(self.board, self.col, self.swim, self.user)
        CardMovement.objects.create(
            card=self.card, to_column=self.col, to_swimlane=self.swim, moved_by=self.user
        )
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_get_movements(self):
        r = self.client.get(f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/movements/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertGreaterEqual(len(r.json()), 1)

    def test_get_activities(self):
        CardActivity.objects.create(
            card=self.card, event_type=CardActivity.EventType.TITLE_CHANGE,
            from_value="Old", to_value="New", actor=self.user,
        )
        r = self.client.get(f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/activities/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(len(r.json()), 1)

    def test_get_activities_with_null_actor_reports_null(self):
        """#1192: actor is a SET_NULL FK — an activity row whose actor has since
        been deleted must serialize with `actor: null` rather than omitting the
        field or erroring."""
        CardActivity.objects.create(
            card=self.card, event_type=CardActivity.EventType.TITLE_CHANGE,
            from_value="Old", to_value="New", actor=None,
        )
        r = self.client.get(f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/activities/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertIsNone(r.json()[0]["actor"])


class CardChecklistTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="u", password="pass")
        self.board, self.col, _, self.swim = _make_board(self.user)
        self.card = _make_card(self.board, self.col, self.swim, self.user)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    @patch(PATCH_BROADCAST)
    def test_add_checklist_item(self, _):
        r = self.client.post(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/checklist/",
            {"text": "Step 1"},
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)
        self.assertEqual(r.json()["text"], "Step 1")

    @patch(PATCH_BROADCAST)
    def test_list_checklist_items(self, _):
        self.client.post(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/checklist/",
            {"text": "Step 1"},
        )
        r = self.client.get(f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/checklist/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(len(r.json()), 1)

    @patch(PATCH_BROADCAST)
    def test_check_and_uncheck_item(self, _):
        r_add = self.client.post(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/checklist/",
            {"text": "Step 1"},
        )
        item_id = r_add.json()["id"]
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/checklist/{item_id}/",
            {"is_checked": True},
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertTrue(r.json()["is_checked"])

    @patch(PATCH_BROADCAST)
    def test_delete_checklist_item(self, _):
        r_add = self.client.post(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/checklist/",
            {"text": "Step 1"},
        )
        item_id = r_add.json()["id"]
        r = self.client.delete(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/checklist/{item_id}/"
        )
        self.assertEqual(r.status_code, status.HTTP_204_NO_CONTENT)
        self.assertEqual(self.card.checklist_items.count(), 0)

    @patch(PATCH_BROADCAST)
    def test_add_checklist_item_logs_activity(self, _):
        self.client.post(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/checklist/",
            {"text": "Step 1"},
        )
        self.assertTrue(
            CardActivity.objects.filter(
                card=self.card, event_type=CardActivity.EventType.CHECKLIST_ITEM_ADDED
            ).exists()
        )

    # -- #1292: position must not be patchable outside the reorder endpoint --

    @patch(PATCH_BROADCAST)
    def test_update_checklist_item_with_changed_position_rejected(self, _):
        """A PATCH changing `position` must be rejected — it bypasses the
        reorder broadcast, same class of bug as #1275 for cards/columns/
        swimlanes."""
        item = CardChecklist.objects.create(card=self.card, text="Step 1", position=0)
        CardChecklist.objects.create(card=self.card, text="Step 2", position=1)
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/checklist/{item.id}/",
            {"position": 1},
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("position", r.json())
        item.refresh_from_db()
        self.assertEqual(item.position, 0)

    @patch(PATCH_BROADCAST)
    def test_update_checklist_item_echoing_current_position_accepted(self, _):
        """A full-object round-trip that echoes the current position back must
        keep working (1.0 backward-compat contract)."""
        item = CardChecklist.objects.create(card=self.card, text="Step 1", position=0)
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/checklist/{item.id}/",
            {"position": item.position, "text": "Renamed"},
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        item.refresh_from_db()
        self.assertEqual(item.text, "Renamed")

    @patch(PATCH_BROADCAST)
    def test_checklist_reorder_endpoint_changes_position(self, _):
        """The dedicated reorder endpoint must still be able to change
        position — only the plain PATCH bypass is closed."""
        item1 = CardChecklist.objects.create(card=self.card, text="Step 1", position=0)
        item2 = CardChecklist.objects.create(card=self.card, text="Step 2", position=1)
        r = self.client.post(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/checklist/reorder/",
            {"order": [item2.id, item1.id]},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        item1.refresh_from_db()
        item2.refresh_from_db()
        self.assertEqual(item2.position, 0)
        self.assertEqual(item1.position, 1)
        self.assertEqual([row["id"] for row in r.json()], [item2.id, item1.id])

    @patch(PATCH_BROADCAST)
    def test_checklist_reorder_endpoint_rejects_non_integer_order(self, _):
        item = CardChecklist.objects.create(card=self.card, text="Step 1", position=0)
        r = self.client.post(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/checklist/reorder/",
            {"order": ["not-an-id"]},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("order", r.json())
        item.refresh_from_db()
        self.assertEqual(item.position, 0)

    @patch(PATCH_BROADCAST)
    def test_checklist_reorder_endpoint_rejects_non_object_body(self, _):
        """#1570: a JSON body that is not an object is a 400, not an AttributeError 500."""
        CardChecklist.objects.create(card=self.card, text="Step 1", position=0)
        for body in (2.5, "text", [1, 2], None):
            with self.subTest(body=body):
                r = self.client.post(
                    f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/checklist/reorder/",
                    data=json.dumps(body), content_type="application/json",
                )
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_checklist_reorder_endpoint_denied_for_viewer(self):
        """Viewers are excluded from the allow-list, same as add/edit/delete."""
        viewer = User.objects.create_user(username="viewer", password="pass")
        BoardMembership.objects.create(
            board=self.board, user=viewer, role=BoardMembership.Role.VIEWER
        )
        item = CardChecklist.objects.create(card=self.card, text="Step 1", position=0)
        client = APIClient()
        client.force_authenticate(viewer)
        r = client.post(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/checklist/reorder/",
            {"order": [item.id]},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

    # -- completeness-check on #1292: `order` must be exactly the full set --

    @patch(PATCH_BROADCAST)
    def test_checklist_reorder_rejects_partial_order(self, _):
        """A partial `order` (missing an existing item) must be rejected — the
        omitted item's position would otherwise collide with whatever
        bulk_update's enumerate() left it at."""
        item1 = CardChecklist.objects.create(card=self.card, text="Step 1", position=0)
        item2 = CardChecklist.objects.create(card=self.card, text="Step 2", position=1)
        item3 = CardChecklist.objects.create(card=self.card, text="Step 3", position=2)
        r = self.client.post(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/checklist/reorder/",
            {"order": [item3.id, item1.id]},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("order", r.json())
        item1.refresh_from_db()
        item2.refresh_from_db()
        item3.refresh_from_db()
        self.assertEqual((item1.position, item2.position, item3.position), (0, 1, 2))

    @patch(PATCH_BROADCAST)
    def test_checklist_reorder_rejects_duplicate_ids(self, _):
        item1 = CardChecklist.objects.create(card=self.card, text="Step 1", position=0)
        item2 = CardChecklist.objects.create(card=self.card, text="Step 2", position=1)
        r = self.client.post(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/checklist/reorder/",
            {"order": [item1.id, item1.id]},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("order", r.json())
        item1.refresh_from_db()
        item2.refresh_from_db()
        self.assertEqual((item1.position, item2.position), (0, 1))

    @patch(PATCH_BROADCAST)
    def test_checklist_reorder_rejects_foreign_card_id(self, _):
        """An ID belonging to another card's checklist must be rejected, not
        silently filtered out — a silent filter combined with the full-set
        requirement would be self-contradictory."""
        item1 = CardChecklist.objects.create(card=self.card, text="Step 1", position=0)
        item2 = CardChecklist.objects.create(card=self.card, text="Step 2", position=1)
        other_card = _make_card(self.board, self.col, self.swim, self.user, title="Other")
        foreign_item = CardChecklist.objects.create(card=other_card, text="Foreign", position=0)
        r = self.client.post(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/checklist/reorder/",
            {"order": [item2.id, foreign_item.id]},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("order", r.json())
        item1.refresh_from_db()
        item2.refresh_from_db()
        foreign_item.refresh_from_db()
        self.assertEqual((item1.position, item2.position, foreign_item.position), (0, 1, 0))

    @patch(PATCH_BROADCAST)
    def test_checklist_reorder_rejects_empty_order_when_items_exist(self, _):
        item = CardChecklist.objects.create(card=self.card, text="Step 1", position=0)
        r = self.client.post(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/checklist/reorder/",
            {"order": []},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("order", r.json())
        item.refresh_from_db()
        self.assertEqual(item.position, 0)


class CardFilterTests(TestCase):
    """Tests for CardFilter — priority, assignee, unassigned, column, swimlane, due dates, overdue."""

    def setUp(self):
        self.user = User.objects.create_user(username="filter_owner", password="pass")
        self.assignee = User.objects.create_user(username="filter_assignee", password="pass")
        self.board, self.col, self.col2, self.swim = _make_board(self.user)
        self.swim2 = Swimlane.objects.create(board=self.board, name="Lane 2", position=1)
        BoardMembership.objects.create(board=self.board, user=self.assignee, role=BoardMembership.Role.MEMBER)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

        import datetime

        today = signal_today()
        yesterday = today - datetime.timedelta(days=1)
        tomorrow = today + datetime.timedelta(days=1)

        self.card_high = Card.objects.create(
            board=self.board, column=self.col, swimlane=self.swim,
            title="High priority", created_by=self.user, priority="high", position=0,
        )
        self.card_low = Card.objects.create(
            board=self.board, column=self.col, swimlane=self.swim,
            title="Low priority", created_by=self.user, priority="low", position=1,
        )
        self.card_assigned = Card.objects.create(
            board=self.board, column=self.col, swimlane=self.swim,
            title="Assigned card", created_by=self.user, assignee=self.assignee, position=2,
        )
        self.card_overdue = Card.objects.create(
            board=self.board, column=self.col2, swimlane=self.swim,
            title="Overdue card", created_by=self.user, due_date=yesterday, position=0,
        )
        self.card_future = Card.objects.create(
            board=self.board, column=self.col2, swimlane=self.swim,
            title="Future card", created_by=self.user, due_date=tomorrow, position=1,
        )
        self.card_swim2 = Card.objects.create(
            board=self.board, column=self.col, swimlane=self.swim2,
            title="Swim2 card", created_by=self.user, position=0,
        )

    def _url(self):
        return f"/api/v1/boards/{self.board.id}/cards/"

    def test_filter_by_priority(self):
        r = self.client.get(self._url(), {"priority": "high"})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        titles = [c["title"] for c in r.json()]
        self.assertIn("High priority", titles)
        self.assertNotIn("Low priority", titles)

    def test_filter_by_assignee(self):
        r = self.client.get(self._url(), {"assignee": self.assignee.id})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        titles = [c["title"] for c in r.json()]
        self.assertIn("Assigned card", titles)
        self.assertNotIn("High priority", titles)

    def test_filter_unassigned(self):
        r = self.client.get(self._url(), {"unassigned": "true"})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        titles = [c["title"] for c in r.json()]
        self.assertNotIn("Assigned card", titles)
        self.assertIn("High priority", titles)

    def test_filter_by_column(self):
        r = self.client.get(self._url(), {"column": self.col2.id})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        titles = [c["title"] for c in r.json()]
        self.assertIn("Overdue card", titles)
        self.assertIn("Future card", titles)
        self.assertNotIn("High priority", titles)

    def test_filter_by_swimlane(self):
        r = self.client.get(self._url(), {"swimlane": self.swim2.id})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        titles = [c["title"] for c in r.json()]
        self.assertIn("Swim2 card", titles)
        self.assertNotIn("High priority", titles)

    def test_filter_due_before(self):
        import datetime
        tomorrow = (signal_today() + datetime.timedelta(days=1)).isoformat()
        r = self.client.get(self._url(), {"due_before": tomorrow})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        titles = [c["title"] for c in r.json()]
        self.assertIn("Overdue card", titles)
        # Future card due_date == tomorrow, which is <= tomorrow so it IS included
        self.assertNotIn("High priority", titles)  # no due date — excluded

    def test_filter_due_after(self):
        today = signal_today().isoformat()
        r = self.client.get(self._url(), {"due_after": today})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        titles = [c["title"] for c in r.json()]
        self.assertIn("Future card", titles)
        self.assertNotIn("Overdue card", titles)
        self.assertNotIn("High priority", titles)  # no due date

    def test_filter_overdue(self):
        r = self.client.get(self._url(), {"overdue": "true"})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        titles = [c["title"] for c in r.json()]
        self.assertIn("Overdue card", titles)
        self.assertNotIn("Future card", titles)
        self.assertNotIn("High priority", titles)  # no due date

    def test_filter_column_out_of_int64_range_400s(self):
        """An id filter value outside the 64-bit range must 400, never 500 (#1120).

        `column`/`swimlane`/`assignee` are `BoundedIdFilter`s, not bare
        `NumberFilter`s — see boards/views/_helpers.py's docstring. Found by
        `backend-schema-fuzz`'s negative-data fuzzing.
        """
        r = self.client.get(self._url(), {"column": "1.0268205282963762e+34"})
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_filter_assignee_negative_out_of_int64_range_400s(self):
        r = self.client.get(self._url(), {"assignee": "-1.7976931348623157e+308"})
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)


class CardListRowCapTests(TestCase):
    """Assert CardViewSet.list caps the response at _LIST_MAX_ROWS (#791).

    /cards/ is for targeted lookups (search, priority filter, etc.). The
    complete board is always loaded via /full/.  Without the cap a board
    with thousands of matching cards could return an unbounded payload.
    """

    def setUp(self):
        self.user = User.objects.create_user(username="listcap", password="pass")
        self.board, self.col, _, self.swim = _make_board(self.user)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_unfiltered_list_respects_row_cap(self):
        # Create one more than the cap to prove the extra row is dropped.
        from boards.views.cards import CardViewSet
        cap = CardViewSet._LIST_MAX_ROWS
        bulk = [
            Card(board=self.board, column=self.col, swimlane=self.swim,
                 title=f"c{i}", created_by=self.user, position=i)
            for i in range(cap + 1)
        ]
        Card.objects.bulk_create(bulk)
        r = self.client.get(f"/api/v1/boards/{self.board.id}/cards/")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(len(r.json()), cap)


class CardListTruncationSignalTests(TestCase):
    """GET /boards/{id}/cards/ signals its cap and supports limit/offset (#1724).

    The body stays a bare JSON array (1.0 contract); the count and the
    truncation flag travel in X-Total-Count / X-Truncated.
    """

    N = 205  # one page past the 200 cap, plus a few

    def setUp(self):
        self.user = User.objects.create_user(username="trunc", password="pass")
        self.board, self.col, self.col2, self.swim = _make_board(self.user)
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.url = f"/api/v1/boards/{self.board.id}/cards/"

    def _seed(self, n, same_position=False):
        Card.objects.bulk_create([
            Card(board=self.board, column=self.col, swimlane=self.swim,
                 title=f"c{i}", created_by=self.user,
                 position=0 if same_position else i)
            for i in range(n)
        ])

    def test_over_cap_without_params_is_capped_and_flagged(self):
        self._seed(self.N)
        r = self.client.get(self.url)
        self.assertEqual(r.status_code, 200)
        body = r.json()
        self.assertIsInstance(body, list)  # shape unchanged
        self.assertEqual(len(body), 200)
        self.assertEqual(r["X-Total-Count"], str(self.N))
        self.assertEqual(r["X-Truncated"], "true")

    def test_under_cap_is_not_truncated(self):
        self._seed(5)
        r = self.client.get(self.url)
        self.assertEqual(len(r.json()), 5)
        self.assertEqual(r["X-Total-Count"], "5")
        self.assertEqual(r["X-Truncated"], "false")

    def test_empty_board_headers(self):
        r = self.client.get(self.url)
        self.assertEqual(r.json(), [])
        self.assertEqual(r["X-Total-Count"], "0")
        self.assertEqual(r["X-Truncated"], "false")

    def test_total_reflects_filters(self):
        self._seed(3)
        Card.objects.create(board=self.board, column=self.col2, swimlane=self.swim,
                            title="other", created_by=self.user, position=0)
        r = self.client.get(self.url, {"column": self.col2.id})
        self.assertEqual(len(r.json()), 1)
        self.assertEqual(r["X-Total-Count"], "1")

    def test_limit_offset_walk_returns_every_card_once(self):
        # Every card shares one position, the worst case for offset paging.
        # This proves a full walk returns every card exactly once; it does not
        # prove the pk tiebreaker (it passes with the tiebreaker removed).
        # test_default_order_uses_pk_tiebreaker pins the tiebreaker.
        self._seed(self.N, same_position=True)
        seen, offset = [], 0
        while True:
            r = self.client.get(self.url, {"limit": 60, "offset": offset})
            self.assertEqual(r.status_code, 200)
            page = r.json()
            self.assertEqual(r["X-Total-Count"], str(self.N))
            seen.extend(c["id"] for c in page)
            offset += len(page)
            if r["X-Truncated"] == "false":
                break
        self.assertEqual(len(seen), self.N)
        self.assertEqual(len(set(seen)), self.N)
        self.assertEqual(set(seen), set(Card.objects.filter(board=self.board).values_list("id", flat=True)))

    def test_default_order_uses_pk_tiebreaker(self):
        self._seed(10, same_position=True)
        ids = [c["id"] for c in self.client.get(self.url).json()]
        self.assertEqual(ids, sorted(ids))

    def test_limit_above_cap_is_clamped(self):
        self._seed(self.N)
        r = self.client.get(self.url, {"limit": 10_000})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(len(r.json()), 200)
        self.assertEqual(r["X-Truncated"], "true")

    def test_last_page_is_not_truncated(self):
        self._seed(self.N)
        r = self.client.get(self.url, {"offset": 200})
        self.assertEqual(len(r.json()), self.N - 200)
        self.assertEqual(r["X-Total-Count"], str(self.N))
        self.assertEqual(r["X-Truncated"], "false")

    def test_offset_past_end_returns_empty_with_total(self):
        self._seed(5)
        r = self.client.get(self.url, {"offset": 50})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json(), [])
        self.assertEqual(r["X-Total-Count"], "5")
        self.assertEqual(r["X-Truncated"], "false")

    def test_limit_zero_returns_only_headers(self):
        self._seed(5)
        r = self.client.get(self.url, {"limit": 0})
        self.assertEqual(r.json(), [])
        self.assertEqual(r["X-Total-Count"], "5")
        self.assertEqual(r["X-Truncated"], "true")

    def test_blank_params_mean_default(self):
        self._seed(3)
        r = self.client.get(self.url, {"limit": "", "offset": ""})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(len(r.json()), 3)

    def test_bad_limit_is_coded_400(self):
        # #1823: the project's {detail, code} shape, not DRF's field-keyed one.
        for params in ({"limit": "-1"}, {"limit": "abc"}, {"limit": "1.5"}):
            with self.subTest(params=params):
                r = self.client.get(self.url, params)
                self.assertEqual(r.status_code, 400)
                body = r.json()
                self.assertEqual(body["code"], "invalid_query_param")
                self.assertIsInstance(body["detail"], str)
                self.assertNotIn("limit", body)

    def test_bad_offset_clamps_to_zero(self):
        # #1823: same leniency as parse_offset everywhere else.
        self._seed(3)
        for offset in ("-1", "abc", "1.5", "9" * 5000):
            with self.subTest(offset=offset):
                r = self.client.get(self.url, {"offset": offset})
                self.assertEqual(r.status_code, 200)
                self.assertEqual(len(r.json()), 3)
                self.assertEqual(r["X-Total-Count"], "3")
                self.assertEqual(r["X-Truncated"], "false")

    def test_offset_above_max_is_still_400(self):
        r = self.client.get(self.url, {"offset": str(2**62 + 1)})
        self.assertEqual(r.status_code, 400)
        self.assertEqual(r.json()["code"], "invalid_query_param")

    def test_huge_limit_is_clamped_not_rejected(self):
        self._seed(3)
        r = self.client.get(self.url, {"limit": "9" * 5000})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(len(r.json()), 3)

    def test_non_member_still_404(self):
        self._seed(3)
        outsider = User.objects.create_user(username="trunc_out", password="pass")
        c = APIClient()
        c.force_authenticate(outsider)
        r = c.get(self.url, {"limit": 1})
        self.assertEqual(r.status_code, 404)
        self.assertNotIn("X-Total-Count", r)

    def test_cors_exposes_count_headers(self):
        # Browsers hide non-safelisted response headers from cross-origin JS
        # unless the server exposes them; without this the headers are useless
        # to a cross-origin client.
        from django.test import override_settings

        self._seed(2)
        origin = "https://app.example.com"
        with override_settings(CORS_ALLOWED_ORIGINS=[origin]):
            r = self.client.get(self.url, HTTP_ORIGIN=origin)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r["Access-Control-Allow-Origin"], origin)
        exposed = {h.strip() for h in r["Access-Control-Expose-Headers"].split(",")}
        self.assertTrue({"X-Total-Count", "X-Truncated"} <= exposed, exposed)

    def test_access_is_checked_before_param_validation(self):
        # A non-member (or a nonexistent board) gets the same 404 whatever the
        # query string; only a member ever sees the param 400.
        outsider = User.objects.create_user(username="trunc_out2", password="pass")
        c = APIClient()
        c.force_authenticate(outsider)
        self.assertEqual(c.get(self.url, {"limit": "abc"}).status_code, 404)
        self.assertEqual(c.get(self.url, {"offset": "-1"}).status_code, 404)
        self.assertEqual(
            self.client.get("/api/v1/boards/999999999/cards/", {"limit": "abc"}).status_code, 404,
        )
        self.assertEqual(self.client.get(self.url, {"limit": "abc"}).status_code, 400)

    def test_multi_valued_relations_do_not_duplicate_rows(self):
        # CardFilter has no filter over a multi-valued relation (assignee is a
        # FK), but the list query still joins via select_related and prefetches
        # labels/checklists. Cards carrying several of each must still count
        # and page as one row each.
        self._seed(6, same_position=True)
        labels = [Label.objects.create(board=self.board, name=f"L{i}", color="#000") for i in range(3)]
        for card in Card.objects.filter(board=self.board):
            card.labels.add(*labels)
            for j in range(3):
                CardChecklist.objects.create(card=card, text=f"t{j}", position=j)
        seen = []
        for offset in (0, 2, 4):
            r = self.client.get(self.url, {"limit": 2, "offset": offset, "search": "c"})
            self.assertEqual(r["X-Total-Count"], "6")
            seen.extend(c["id"] for c in r.json())
        self.assertEqual(len(seen), 6)
        self.assertEqual(len(set(seen)), 6)

    def test_query_count_extra_count_only_for_empty_window(self):
        # No window COUNT on the page query (#2239): a short non-empty page
        # carries its own total, so it costs no extra query. A full page, an
        # offset past the end, or limit=0 costs one bare COUNT.
        from django.db import connection
        from django.test.utils import CaptureQueriesContext

        self._seed(5)

        def count(params):
            with CaptureQueriesContext(connection) as ctx:
                r = self.client.get(self.url, params)
            self.assertEqual(r.status_code, 200)
            return len(ctx.captured_queries)

        base = count({})  # 5 cards under the 200 cap: a short page
        self.assertEqual(count({"limit": 10, "offset": 1}), base)
        # A full page cannot tell whether more rows follow: one COUNT more.
        self.assertEqual(count({"limit": 2, "offset": 1}), base + 1)
        # An empty page skips the prefetch queries, so the empty-window cases
        # compare against an empty first page (filter matching nothing), whose
        # total is known to be 0 without a COUNT.
        empty = count({"column": self.col2.id})
        self.assertEqual(count({"offset": 50}), empty + 1)
        # limit=0 slices [o:o], which Django answers without a page query, so
        # the separate COUNT replaces it: same total as an empty first page.
        self.assertEqual(count({"limit": 0}), empty)

    def test_schema_documents_paging_params_and_headers(self):
        # Pins the published OpenAPI contract for this operation (#1724).
        # The CardFilter params (priority, assignee, ...) are absent from the
        # schema on main and in the v1.1.0 baseline too: DjangoFilterBackend
        # cannot resolve the model because get_queryset() needs board_pk. This
        # test therefore pins only what #1724 added plus the pre-existing
        # `ordering`, so it fails if extend_schema ever drops them.
        from drf_spectacular.generators import SchemaGenerator

        schema = SchemaGenerator().get_schema(request=None, public=True)
        op = schema["paths"]["/api/v1/boards/{board_pk}/cards/"]["get"]
        names = {p["name"] for p in op["parameters"]}
        self.assertTrue({"board_pk", "limit", "offset", "ordering"} <= names, names)
        headers = op["responses"]["200"]["headers"]
        self.assertIn("X-Total-Count", headers)
        self.assertIn("X-Truncated", headers)

    def test_400_schema_validates_every_real_card_list_400(self):
        # #1823: validate REAL 400 bodies against the generated schema, so the
        # declared shape cannot drift from what the endpoint returns (the coded
        # limit error, parse_offset's coded error, django-filter errors, which
        # keep their field-keyed entry beside detail/code since #1832).
        import jsonschema
        from drf_spectacular.generators import SchemaGenerator

        schema = SchemaGenerator().get_schema(request=None, public=True)
        op = schema["paths"]["/api/v1/boards/{board_pk}/cards/"]["get"]
        body_schema = op["responses"]["400"]["content"]["application/json"]["schema"]
        cases = (
            {"limit": "abc"}, {"limit": "-1"}, {"offset": str(2**62 + 1)},
            {"assignee": "x"}, {"due_before": "x"},
        )
        for params in cases:
            with self.subTest(params=params):
                r = self.client.get(self.url, params)
                self.assertEqual(r.status_code, 400, r.content)
                jsonschema.validate(r.json(), body_schema)
        # The schema is genuinely constrained, not just "any object": every
        # 400 must carry detail and code: "invalid_query_param" (#1832).
        for bad in ({"detail": "x", "code": "other"}, {"offset": "x"}, {"assignee": ["x"]}):
            with self.assertRaises(jsonschema.ValidationError):
                jsonschema.validate(bad, body_schema)
        self.assertEqual(
            self.client.get(self.url, {"offset": str(2**62 + 1)}).json(),
            {"detail": f"offset must not exceed {2**62}.", "code": "invalid_query_param"},
        )


class CardListQueryCountTests(TestCase):
    """Assert that the card list endpoint does not produce N+1 queries as card count grows.

    The bound is deliberately generous (≤ 15) to accommodate Django's session
    lookup, board membership check, and the handful of JOINs the ORM emits for
    select_related/prefetch_related — while still catching any regression that
    adds per-card queries.

    NOTE: this class is an older duplicate of
    ``test_query_counts.py::CardListQueryCountTests``, which budgets the same
    endpoint against the documented ``measured x 2`` convention and additionally
    pins that the count does not grow with card count. Keep the two numbers in
    step — #449 raised the ceiling here from 12 to 14 after the
    ``active_blockers`` prefetch added one constant query to ``_card_queryset``,
    and the pre-#449 measurement was sitting exactly on the old ceiling. If you
    change one budget, grep for the other. #1922 raised it from 14 to 15 for
    the constant ``dimension_plans`` prefetch.
    """

    def setUp(self):
        self.user = User.objects.create_user(username="qcount", password="pass")
        self.board, self.col, _, self.swim = _make_board(self.user)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

        # Create 10 cards, each with a checklist item to exercise the serializer
        # methods that previously issued per-card queries via .count()/.filter().
        from boards.models import CardChecklist
        for i in range(10):
            card = Card.objects.create(
                board=self.board, column=self.col, swimlane=self.swim,
                title=f"Card {i}", created_by=self.user, position=i,
            )
            CardChecklist.objects.create(card=card, text="todo", is_checked=(i % 2 == 0), position=0)

    def test_card_list_query_count_bounded(self):
        """Card list for 10 cards must complete in ≤ 15 queries regardless of card count.

        The prefetch + select_related on CardViewSet.get_queryset() should reduce
        the query count to a small constant.  The ceiling of 15 still catches N+1 regressions.
        """
        from django.test.utils import CaptureQueriesContext
        from django.db import connection

        url = f"/api/v1/boards/{self.board.id}/cards/"
        with CaptureQueriesContext(connection) as ctx:
            resp = self.client.get(url)
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        # Pagination wraps results; handle both paginated and plain list responses.
        results = data["results"] if isinstance(data, dict) and "results" in data else data
        self.assertEqual(len(results), 10)
        self.assertLessEqual(
            len(ctx.captured_queries),
            15,
            f"Expected ≤ 15 queries for a 10-card board, got {len(ctx.captured_queries)}",
        )


class CardBoardScopingTests(TestCase):
    """Verify that label_ids and assignee_id are scoped to the current board.

    Without board-scoped querysets, a malicious client could assign labels from
    another board or assign a non-member user — both are cross-board IDOR
    vulnerabilities (#416).
    """

    def setUp(self):
        self.owner = User.objects.create_user(username="owner", password="pass")
        self.board, self.col, _, self.swim = _make_board(self.owner)
        self.card = _make_card(self.board, self.col, self.swim, self.owner)
        self.client = APIClient()
        self.client.force_authenticate(self.owner)

        # Second board with its own label — should be unreachable from board 1
        self.other_owner = User.objects.create_user(username="other", password="pass")
        self.other_board, self.other_col, _, self.other_swim = _make_board(self.other_owner)

    @patch(PATCH_BROADCAST)
    def test_create_card_with_cross_board_label_rejected(self, _):
        foreign_label = Label.objects.create(board=self.other_board, name="Foreign", color="#000")
        r = self.client.post(
            f"/api/v1/boards/{self.board.id}/cards/",
            {"title": "X", "column": self.col.id, "swimlane": self.swim.id, "label_ids": [foreign_label.id]},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    @patch(PATCH_BROADCAST)
    def test_update_card_with_cross_board_label_rejected(self, _):
        foreign_label = Label.objects.create(board=self.other_board, name="Foreign", color="#000")
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/",
            {"label_ids": [foreign_label.id]},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    @patch(PATCH_BROADCAST)
    def test_update_card_with_same_board_label_accepted(self, _):
        local_label = Label.objects.create(board=self.board, name="Local", color="#0F0")
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/",
            {"label_ids": [local_label.id]},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    @patch(PATCH_BROADCAST)
    def test_assign_non_member_user_rejected(self, _):
        outsider = User.objects.create_user(username="outsider", password="pass")
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/",
            {"assignee_id": outsider.id},
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    @patch(PATCH_BROADCAST)
    def test_assign_board_member_accepted(self, _):
        member = User.objects.create_user(username="member", password="pass")
        BoardMembership.objects.create(board=self.board, user=member, role=BoardMembership.Role.MEMBER)
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/",
            {"assignee_id": member.id},
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    @patch(PATCH_BROADCAST)
    def test_create_card_with_non_member_assignee_rejected(self, _):
        outsider = User.objects.create_user(username="outsider2", password="pass")
        r = self.client.post(
            f"/api/v1/boards/{self.board.id}/cards/",
            {"title": "X", "column": self.col.id, "swimlane": self.swim.id, "assignee_id": outsider.id},
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    @patch(PATCH_BROADCAST)
    def test_unassign_card_accepted(self, _):
        """Setting assignee_id to null should always succeed — it clears the assignee."""
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/",
            {"assignee_id": None},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    # -- #1106: column/swimlane must not be patchable outside the move endpoint --

    @patch(PATCH_BROADCAST)
    def test_update_card_with_cross_board_column_rejected(self, _):
        """A PATCH pointing `column` at another board's column must be rejected, not silently applied."""
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/",
            {"column": self.other_col.id},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.card.refresh_from_db()
        self.assertEqual(self.card.column_id, self.col.id)
        self.assertEqual(self.card.board_id, self.board.id)
        self.assertEqual(CardMovement.objects.filter(card=self.card).count(), 0)

    @patch(PATCH_BROADCAST)
    def test_update_card_with_cross_board_swimlane_rejected(self, _):
        """A PATCH pointing `swimlane` at another board's swimlane must be rejected."""
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/",
            {"swimlane": self.other_swim.id},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.card.refresh_from_db()
        self.assertEqual(self.card.swimlane_id, self.swim.id)

    @patch(PATCH_BROADCAST)
    def test_update_card_with_same_board_column_change_rejected(self, _):
        """A same-board column change via PATCH must also go through /move/, not PATCH."""
        same_board_other_col = Column.objects.create(
            board=self.board, name="Other", position=1000, allow_card_creation=True,
        )
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/",
            {"column": same_board_other_col.id},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(r.json().get("code"), "use_move_endpoint")
        self.card.refresh_from_db()
        self.assertEqual(self.card.column_id, self.col.id)
        self.assertEqual(CardMovement.objects.filter(card=self.card).count(), 0)

    @patch(PATCH_BROADCAST)
    def test_viewer_patching_column_gets_403_not_use_move_endpoint(self, _):
        """A Viewer attempting a column-change PATCH must be blocked by the role
        check (403) before ever reaching the #1106 use_move_endpoint gate — pins
        the ordering this fix depends on (role/ownership gates run first)."""
        viewer = User.objects.create_user(username="viewer1106", password="pass")
        BoardMembership.objects.create(board=self.board, user=viewer, role=BoardMembership.Role.VIEWER)
        self.client.force_authenticate(viewer)
        same_board_other_col = Column.objects.create(
            board=self.board, name="Other1106", position=1001, allow_card_creation=True,
        )
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/",
            {"column": same_board_other_col.id},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)
        self.assertNotEqual(r.json().get("code"), "use_move_endpoint")

    @patch(PATCH_BROADCAST)
    def test_update_card_echoing_current_column_and_swimlane_accepted(self, _):
        """PUT clients that round-trip the current column/swimlane must keep working (backward compat)."""
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/",
            {"column": self.col.id, "swimlane": self.swim.id, "title": "Renamed"},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.card.refresh_from_db()
        self.assertEqual(self.card.title, "Renamed")

    @patch(PATCH_BROADCAST)
    def test_update_card_with_null_column_rejected_by_serializer(self, _):
        """`column: null` is not a use_move_endpoint no-op — it must fail the
        serializer's own "may not be null" validation (column is a required,
        non-nullable FK), not be silently accepted (found by security-review)."""
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/",
            {"column": None},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertNotEqual(r.json().get("code"), "use_move_endpoint")
        self.card.refresh_from_db()
        self.assertEqual(self.card.column_id, self.col.id)

    @patch(PATCH_BROADCAST)
    def test_update_card_with_non_dict_body_returns_400_not_500(self, _):
        """A top-level JSON list body must not crash the #1106 column/swimlane
        guard with AttributeError — it should fall through to DRF's normal
        malformed-body handling (found by security-review)."""
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/",
            ["column", "swimlane"],
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    # -- #1275: position must not be patchable outside the move endpoint --

    @patch(PATCH_BROADCAST)
    def test_update_card_with_changed_position_rejected(self, _):
        """A PATCH changing `position` must be rejected — reordering bypasses
        WIP/weight limits and the CardMovement audit trail, same as #1106 for
        column/swimlane."""
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/",
            {"position": 5},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(r.json().get("code"), "use_move_endpoint")
        self.card.refresh_from_db()
        self.assertEqual(self.card.position, 0)
        self.assertEqual(CardMovement.objects.filter(card=self.card).count(), 0)

    @patch(PATCH_BROADCAST)
    def test_update_card_echoing_current_position_accepted(self, _):
        """PUT clients that round-trip the current position must keep working
        (1.0 backward-compat contract) — same as #1106 for column/swimlane."""
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/",
            {"position": self.card.position, "title": "Renamed"},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.card.refresh_from_db()
        self.assertEqual(self.card.title, "Renamed")

    @patch(PATCH_BROADCAST)
    def test_update_card_echoing_current_position_as_float_accepted(self, _):
        """An unchanged position sent as `5.0` (a different JSON encoding of the
        same value, e.g. `0.0` here) must not be misreported as a real change
        — the comparison normalizes both sides to int (security-review finding
        on #1275)."""
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/",
            {"position": float(self.card.position), "title": "Renamed"},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.card.refresh_from_db()
        self.assertEqual(self.card.title, "Renamed")

    @patch(PATCH_BROADCAST)
    def test_move_endpoint_still_changes_position(self, _):
        """The dedicated move endpoint must still be able to change position —
        only the plain PATCH/PUT bypass is closed."""
        # Siblings so that 3 is a real index: a position past the end of the
        # cell is clamped to one past the last card (#1570).
        for i in range(1, 4):
            Card.objects.create(
                board=self.board, column=self.col, swimlane=self.swim,
                title=f"Sibling {i}", created_by=self.owner, position=i,
            )
        r = self.client.post(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/move/",
            {"column_id": self.col.id, "swimlane_id": self.swim.id, "position": 3},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.card.refresh_from_db()
        self.assertEqual(self.card.position, 3)

    @patch(PATCH_BROADCAST)
    def test_create_card_with_cross_board_column_rejected(self, _):
        r = self.client.post(
            f"/api/v1/boards/{self.board.id}/cards/",
            {"title": "X", "column": self.other_col.id, "swimlane": self.swim.id},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    @patch(PATCH_BROADCAST)
    def test_create_card_with_cross_board_swimlane_rejected(self, _):
        r = self.client.post(
            f"/api/v1/boards/{self.board.id}/cards/",
            {"title": "X", "column": self.col.id, "swimlane": self.other_swim.id},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)


class AssigneePermissionTests(TestCase):
    """Tests for the assignee_id permission branch added to CardViewSet.update().

    A regular member who did not create a card must receive a 403 with the
    assignee-specific message when patching assignee_id, and the generic
    "only edit cards you created" message for other fields.  Moderators and
    card owners are allowed through in both cases.
    """

    def setUp(self):
        self.owner = User.objects.create_user(username="owner", password="pass")
        self.board, self.col, _, self.swim = _make_board(self.owner)

        # A plain member who did NOT create the card under test
        self.other_member = User.objects.create_user(username="other_member", password="pass")
        BoardMembership.objects.create(
            board=self.board, user=self.other_member, role=BoardMembership.Role.MEMBER
        )

        # A member with the moderator flag
        self.moderator = User.objects.create_user(username="moderator_user", password="pass")
        BoardMembership.objects.create(
            board=self.board, user=self.moderator,
            role=BoardMembership.Role.MEMBER, is_moderator=True,
        )

        # Potential assignee (board member so validation passes)
        self.assignee = User.objects.create_user(username="assignee_user", password="pass")
        BoardMembership.objects.create(
            board=self.board, user=self.assignee, role=BoardMembership.Role.MEMBER
        )

        # Card created by owner, not by other_member or moderator
        self.card = _make_card(self.board, self.col, self.swim, self.owner)

        self.client = APIClient()

    def _url(self):
        return f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/"

    def test_non_owner_member_patching_assignee_id_gets_403_with_assign_message(self):
        """A member who did not create the card sees the assignee-specific error."""
        self.client.force_authenticate(self.other_member)
        r = self.client.patch(self._url(), {"assignee_id": self.assignee.id})
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)
        self.assertIn(
            "Assigning cards requires Moderator or Admin access",
            r.json().get("detail", ""),
        )

    def test_non_owner_member_patching_non_assignee_field_gets_403_with_generic_message(self):
        """Regression: the generic ownership message still fires for non-assignee fields."""
        self.client.force_authenticate(self.other_member)
        r = self.client.patch(self._url(), {"priority": "high"})
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)
        self.assertIn(
            "You can only edit cards you created",
            r.json().get("detail", ""),
        )

    @patch(PATCH_BROADCAST)
    def test_moderator_can_patch_assignee_id_on_others_card(self, _):
        """A member with is_moderator=True may assign any card regardless of ownership."""
        self.client.force_authenticate(self.moderator)
        r = self.client.patch(self._url(), {"assignee_id": self.assignee.id})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(r.json()["assignee"]["id"], self.assignee.id)

    @patch(PATCH_BROADCAST)
    def test_card_owner_can_patch_assignee_id(self, _):
        """The card's creator may assign it even if they are a plain member."""
        # Re-create card owned by other_member so they are the owner
        card = _make_card(self.board, self.col, self.swim, self.other_member, title="Mine")
        self.client.force_authenticate(self.other_member)
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/cards/{card.id}/",
            {"assignee_id": self.assignee.id},
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(r.json()["assignee"]["id"], self.assignee.id)


class CardMovePermissionTests(TestCase):
    """Tests for the assignee-ownership gate added to the card move() action.

    The rule: a plain Member may only move a card if (a) the card is unassigned,
    (b) the card is assigned to themselves, or (c) they created the card.
    Moving a card assigned to someone else and created by someone else requires
    Moderator or Admin access.
    """

    def setUp(self):
        self._broadcast_patcher = patch(PATCH_BROADCAST)
        self._broadcast_patcher.start()

        # User A — board admin, owns the board
        self.user_a = User.objects.create_user(username="move_user_a", password="pass")
        self.board, self.col, self.col2, self.swim = _make_board(self.user_a)

        # User B — plain member, will be the assignee
        self.user_b = User.objects.create_user(username="move_user_b", password="pass")
        BoardMembership.objects.create(
            board=self.board, user=self.user_b, role=BoardMembership.Role.MEMBER
        )

        # User C — plain member, the "uninvolved third party" who tries to move
        self.user_c = User.objects.create_user(username="move_user_c", password="pass")
        self.membership_c = BoardMembership.objects.create(
            board=self.board, user=self.user_c, role=BoardMembership.Role.MEMBER
        )

        self.client = APIClient()

    def tearDown(self):
        self._broadcast_patcher.stop()

    def _move_url(self, card):
        return f"/api/v1/boards/{self.board.id}/cards/{card.id}/move/"

    def _move_payload(self):
        """Minimal valid move payload: stay in col2, same swim, position 0."""
        return {
            "column_id": self.col2.id,
            "swimlane_id": self.swim.id,
            "position": 0,
        }

    # ------------------------------------------------------------------ happy path

    def test_unassigned_card_member_can_move(self):
        """Any Member may move a card with no assignee, regardless of who created it."""
        card = _make_card(self.board, self.col, self.swim, self.user_a)
        # card.assignee is None — created by user_a, moved by user_c
        self.client.force_authenticate(self.user_c)
        r = self.client.post(self._move_url(card), self._move_payload())
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_card_assigned_to_mover_can_move(self):
        """A Member who is the assignee of a card (but not the creator) may move it."""
        card = _make_card(self.board, self.col, self.swim, self.user_a)
        card.assignee = self.user_c  # user_c is the assignee, not the creator
        card.save()
        self.client.force_authenticate(self.user_c)
        r = self.client.post(self._move_url(card), self._move_payload())
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_card_created_by_mover_can_move_even_if_assigned_to_other(self):
        """Creator of a card may move it even when it is assigned to a different member."""
        card = _make_card(self.board, self.col, self.swim, self.user_c)  # user_c created it
        card.assignee = self.user_b  # assigned to user_b
        card.save()
        self.client.force_authenticate(self.user_c)
        r = self.client.post(self._move_url(card), self._move_payload())
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    # ------------------------------------------------------------------ permission boundary

    def test_third_party_member_cannot_move_card_assigned_to_another(self):
        """User C — plain Member, neither creator nor assignee — receives 403 with the
        correct error code and detail message."""
        card = _make_card(self.board, self.col, self.swim, self.user_a)  # created by A
        card.assignee = self.user_b  # assigned to B
        card.save()
        self.client.force_authenticate(self.user_c)
        r = self.client.post(self._move_url(card), self._move_payload())
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)
        body = r.json()
        self.assertEqual(body.get("code"), "permission_denied")
        self.assertIn(
            "Moderator or Admin access",
            body.get("detail", ""),
        )

    def test_moderator_member_can_move_others_assigned_card(self):
        """A Member with is_moderator=True may move a card assigned to another user."""
        card = _make_card(self.board, self.col, self.swim, self.user_a)  # created by A
        card.assignee = self.user_b  # assigned to B
        card.save()
        # Upgrade user_c's membership to moderator
        self.membership_c.is_moderator = True
        self.membership_c.save()
        self.client.force_authenticate(self.user_c)
        r = self.client.post(self._move_url(card), self._move_payload())
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_admin_can_move_any_assigned_card(self):
        """A board Admin may move a card assigned to any user, regardless of creator."""
        card = _make_card(self.board, self.col, self.swim, self.user_b)  # created by B
        card.assignee = self.user_c  # assigned to C
        card.save()
        self.client.force_authenticate(self.user_a)  # user_a is board Admin
        r = self.client.post(self._move_url(card), self._move_payload())
        self.assertEqual(r.status_code, status.HTTP_200_OK)
