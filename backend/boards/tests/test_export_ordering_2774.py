"""#2774: the JSON export orders every unordered relation explicitly.

Two exports of one board must not differ by the order the database happens to
return rows in. A planned exporter of the gallery samples from seeded boards
(#2774) needs this to compare its output with committed files; neither that
exporter nor the comparison exists yet.
"""

import datetime

from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import (
    Board,
    BoardMembership,
    Card,
    CardActivity,
    CardChecklist,
    CardComment,
    CardDimensionPlan,
    Column,
    CustomFieldDefinition,
    CustomFieldValue,
    Label,
    Swimlane,
)


class ExportOrderingTests(TestCase):
    def test_relations_are_exported_in_a_stated_order(self):
        user = User.objects.create_user(username="owner", password="pass")
        board = Board.objects.create(name="Order", owner=user)
        BoardMembership.objects.create(board=board, user=user, role=BoardMembership.Role.ADMIN)
        column = Column.objects.create(board=board, name="To do", position=0)
        lane = Swimlane.objects.create(board=board, name="Lane", position=0)
        card = Card.objects.create(board=board, column=column, swimlane=lane, title="Card", created_by=user)
        # Written in the reverse of the expected order.
        labels = [Label.objects.create(board=board, name=n) for n in ("zulu", "alpha", "Mike")]
        card.labels.set(labels)
        for name, position in (("Second", 1), ("First", 0)):
            definition = CustomFieldDefinition.objects.create(
                board=board, name=name, field_type="dropdown", choices_json=["x"], is_dimension=True,
                position=position,
            )
            CustomFieldValue.objects.create(card=card, field_definition=definition, value="x")
            CardDimensionPlan.objects.create(card=card, field_definition=definition, next_action="y")
        # Two checklist items tied on position come out in id order. The update
        # moves the first row so that id order need not be storage order.
        tied = [CardChecklist.objects.create(card=card, text=t, position=1) for t in ("tie a", "tie b")]
        CardChecklist.objects.create(card=card, text="top", position=0)
        CardChecklist.objects.filter(pk=tied[0].pk).update(is_checked=True)
        stamp = timezone.now() - datetime.timedelta(days=1)
        comments, activities = [], []
        for body in ("one", "two"):
            comment = CardComment.objects.create(card=card, author=user, body=body)
            CardComment.objects.filter(pk=comment.pk).update(created_at=stamp)
            activity = CardActivity.objects.create(
                card=card, board=board, card_uid=card.uid, card_title=card.title, actor=user,
                event_type="comment_added", to_value=body,
            )
            CardActivity.objects.filter(pk=activity.pk).update(created_at=stamp)
            comments.append(comment)
            activities.append(activity)
        # Rewrite the first of each so that, on Postgres, storage order differs
        # from id order and only the pk tie-break gives the expected result.
        # SQLite keeps rows in id order, so it may pass without the tie-break.
        CardComment.objects.filter(pk=comments[0].pk).update(created_at=stamp)
        CardActivity.objects.filter(pk=activities[0].pk).update(created_at=stamp)

        client = APIClient()
        client.force_authenticate(user)
        resp = client.get(f"/api/v1/boards/{board.pk}/export/?format=json")
        self.assertEqual(resp.status_code, 200, resp.content)
        data = resp.json()
        exported = data["cards"][0]

        # Code point order, the same top-level and on the card.
        self.assertEqual([lb["name"] for lb in data["labels"]], ["Mike", "alpha", "zulu"])
        self.assertEqual(exported["labels"], ["Mike", "alpha", "zulu"])
        self.assertEqual(list(exported["dimension_plans"]), ["First", "Second"])
        self.assertEqual([i["text"] for i in exported["checklist"]], ["top", "tie a", "tie b"])
        self.assertEqual(list(exported["custom_field_values"]), ["First", "Second"])
        self.assertEqual(list(exported["custom_field_values_changed_at"]), ["First", "Second"])
        self.assertEqual([c["body"] for c in exported["comments"]], ["one", "two"])
        self.assertEqual([a["to_value"] for a in exported["activities"]], ["one", "two"])
