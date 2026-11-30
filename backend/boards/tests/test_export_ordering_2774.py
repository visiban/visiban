"""#2774: the JSON export orders every unordered relation explicitly.

The committed gallery samples are exported from seeded boards and compared
byte for byte, so two exports of one board must not differ by the order the
database happens to return rows in.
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
    CardComment,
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
        labels = [Label.objects.create(board=board, name=n) for n in ("zulu", "alpha")]
        card.labels.set(labels)
        for name, position in (("Second", 1), ("First", 0)):
            definition = CustomFieldDefinition.objects.create(
                board=board, name=name, field_type="text", position=position,
            )
            CustomFieldValue.objects.create(card=card, field_definition=definition, value="x")
        stamp = timezone.now() - datetime.timedelta(days=1)
        for body in ("one", "two"):
            comment = CardComment.objects.create(card=card, author=user, body=body)
            CardComment.objects.filter(pk=comment.pk).update(created_at=stamp)
            activity = CardActivity.objects.create(
                card=card, board=board, card_uid=card.uid, card_title=card.title, actor=user,
                event_type="comment_added", to_value=body,
            )
            CardActivity.objects.filter(pk=activity.pk).update(created_at=stamp)

        client = APIClient()
        client.force_authenticate(user)
        resp = client.get(f"/api/v1/boards/{board.pk}/export/?format=json")
        self.assertEqual(resp.status_code, 200, resp.content)
        data = resp.json()
        exported = data["cards"][0]

        self.assertEqual([lb["name"] for lb in data["labels"]], ["alpha", "zulu"])
        self.assertEqual(exported["labels"], ["alpha", "zulu"])
        self.assertEqual(list(exported["custom_field_values"]), ["First", "Second"])
        self.assertEqual(list(exported["custom_field_values_changed_at"]), ["First", "Second"])
        self.assertEqual([c["body"] for c in exported["comments"]], ["one", "two"])
        self.assertEqual([a["to_value"] for a in exported["activities"]], ["one", "two"])
