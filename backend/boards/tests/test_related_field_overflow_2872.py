"""``1e999`` in a related field is a 400 field error, not a 500 (#2872).

JSON parses ``1e999`` to float infinity and DRF's ``PrimaryKeyRelatedField``
let the ``OverflowError`` from ``int(inf)`` escape.
"""
from django.contrib.auth import get_user_model
from django.test import SimpleTestCase, TestCase
from rest_framework import serializers
from rest_framework.test import APIClient

from boards.models import Board, BoardMembership, Card, Column, Label, Swimlane
from visiban import related_fields

User = get_user_model()


class RelatedFieldOverflowTests(TestCase):
    def setUp(self):
        self.admin = admin = User.objects.create_user("admin2872", "a2872@example.com", "pw")
        self.board = Board.objects.create(name="B", owner=admin)
        BoardMembership.objects.create(board=self.board, user=admin, role="admin")
        self.column = Column.objects.create(board=self.board, name="A", position=0)
        self.lane = Swimlane.objects.create(board=self.board, name="C", position=0)
        self.label = Label.objects.create(board=self.board, name="L", color="#000000")
        self.card = Card.objects.create(
            board=self.board, column=self.column, swimlane=self.lane, title="x", created_by=admin,
        )
        self.card.labels.add(self.label)
        self.client = APIClient()
        self.client.force_authenticate(admin)
        self.cards_url = f"/api/v1/boards/{self.board.pk}/cards/"
        self.card_url = f"{self.cards_url}{self.card.pk}/"

    def _assert_field_400(self, method, url, body, field):
        # A raw body: ``format="json"`` cannot express 1e999.
        response = getattr(self.client, method)(url, body, content_type="application/json")
        self.assertEqual(response.status_code, 400, response.content)
        self.assertIn(field, response.json(), response.content)

    def _assert_nothing_written(self):
        self.card.refresh_from_db()
        self.assertEqual((self.card.column_id, self.card.swimlane_id), (self.column.pk, self.lane.pk))
        self.assertIsNone(self.card.assignee_id)
        self.assertEqual(list(self.card.labels.all()), [self.label])
        self.assertEqual(Card.objects.count(), 1)

    def test_card_patch(self):
        for number in ("1e999", "-1e999"):
            for field, value in (
                ("column", number), ("swimlane", number),
                ("assignee_id", number), ("label_ids", f"[{number}]"),
            ):
                with self.subTest(field=field, number=number):
                    self._assert_field_400("patch", self.card_url, f'{{"{field}": {value}}}', field)
                    self._assert_nothing_written()

    def test_card_create_and_put(self):
        valid = {"title": '"t"', "column": str(self.column.pk), "swimlane": str(self.lane.pk)}
        for field, value in (
            ("column", "1e999"), ("swimlane", "1e999"),
            ("assignee_id", "1e999"), ("label_ids", "[1e999]"),
        ):
            body = "{" + ", ".join(f'"{k}": {v}' for k, v in {**valid, field: value}.items()) + "}"
            for method, url in (("post", self.cards_url), ("put", self.card_url)):
                with self.subTest(field=field, method=method):
                    self._assert_field_400(method, url, body, field)
                    self._assert_nothing_written()

    def test_card_move(self):
        # move/ resolves these ids itself, not through a serializer field, so an
        # unrepresentable id is the same 404 as any other row that does not exist.
        valid = {"column_id": str(self.column.pk), "swimlane_id": str(self.lane.pk)}
        for number in ("1e999", "-1e999"):
            for field in valid:
                body = "{" + ", ".join(f'"{k}": {v}' for k, v in {**valid, field: number}.items()) + "}"
                with self.subTest(field=field, number=number):
                    response = self.client.post(
                        f"{self.card_url}move/", body, content_type="application/json",
                    )
                    self.assertEqual(response.status_code, 404, response.content)
                    self._assert_nothing_written()

    def test_accepted_values_are_unchanged(self):
        # Spellings DRF already accepted for a pk still work.
        for column in (f'"{self.column.pk}"', f"{self.column.pk}.0", str(self.column.pk)):
            with self.subTest(column=column):
                response = self.client.patch(
                    self.card_url, f'{{"column": {column}}}', content_type="application/json",
                )
                self.assertEqual(response.status_code, 200, response.content)


class InstallTests(SimpleTestCase):
    def test_install_is_idempotent(self):
        method = serializers.PrimaryKeyRelatedField.to_internal_value
        self.assertTrue(method._visiban_overflow_guard)
        related_fields.install()
        self.assertIs(serializers.PrimaryKeyRelatedField.to_internal_value, method)
