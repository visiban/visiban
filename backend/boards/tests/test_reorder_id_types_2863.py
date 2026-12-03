"""Reorder endpoints accept only JSON integer ids (#2863).

``1e999`` used to answer 500 (OverflowError); ``1.5``, ``true`` and ``"12"``
were read as ids. Every endpoint now answers 400 and writes nothing.
"""
from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIClient

from boards.models import (
    Board, BoardMembership, Card, CardChecklist, Column, CustomFieldDefinition,
    Swimlane, SwimlaneCustomFieldDefinition,
)

User = get_user_model()


class ReorderIdTypeTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create_user("admin2863", "a2863@example.com", "pw")
        self.board = Board.objects.create(name="B", owner=self.admin)
        BoardMembership.objects.create(board=self.board, user=self.admin, role="admin")
        columns = [Column.objects.create(board=self.board, name=n, position=i) for i, n in enumerate("AB")]
        lanes = [Swimlane.objects.create(board=self.board, name=n, position=i) for i, n in enumerate("CD")]
        card = Card.objects.create(
            board=self.board, column=columns[0], swimlane=lanes[0], title="x", created_by=self.admin,
        )
        items = [CardChecklist.objects.create(card=card, text=n, position=i) for i, n in enumerate("EF")]
        fields = [
            CustomFieldDefinition.objects.create(board=self.board, name=n, field_type="text", position=i)
            for i, n in enumerate("GH")
        ]
        lane_fields = [
            SwimlaneCustomFieldDefinition.objects.create(board=self.board, name=n, field_type="text", position=i)
            for i, n in enumerate("IJ")
        ]
        base = f"/api/v1/boards/{self.board.pk}"
        self.endpoints = {
            f"{base}/columns/reorder/": columns,
            f"{base}/swimlanes/reorder/": lanes,
            f"{base}/cards/{card.pk}/checklist/reorder/": items,
            f"{base}/custom-fields/reorder/": fields,
            f"{base}/swimlane-custom-fields/reorder/": lane_fields,
        }
        self.client = APIClient()
        self.client.force_authenticate(self.admin)

    def _post(self, url, body):
        # A raw body: ``format="json"`` cannot express 1e999.
        return self.client.post(url, body, content_type="application/json")

    def _positions(self, rows):
        return [type(row).objects.get(pk=row.pk).position for row in rows]

    def test_bad_entries_are_400_and_change_nothing(self):
        for url, rows in self.endpoints.items():
            first, second = (row.pk for row in rows)
            for bad in ("1e999", "-1e999", "NaN", "1.5", f"{first}.0", "true", f'"{first}"', "-1", "null",
                        str(2**63), "[1]", "{}"):
                with self.subTest(url=url, entry=bad):
                    response = self._post(url, f'{{"order": [{second}, {bad}]}}')
                    self.assertEqual(response.status_code, 400, response.content)
                    self.assertEqual(self._positions(rows), [0, 1])

    def test_order_that_is_not_a_list_is_400(self):
        for url, rows in self.endpoints.items():
            for bad in ('"12"', "5", "1e999", "null", f'{{"{rows[0].pk}": 1}}'):
                with self.subTest(url=url, order=bad):
                    response = self._post(url, f'{{"order": {bad}}}')
                    self.assertEqual(response.status_code, 400, response.content)
                    self.assertEqual(self._positions(rows), [0, 1])

    def test_field_set_reorder_refuses_non_integers_without_a_500(self):
        # Field sets keep accepting digit strings; a very long one was a 500.
        url = f"/api/v1/boards/{self.board.pk}/field-sets/reorder/"
        for bad in ("1e999", "1.5", "true", '"' + "9" * 5000 + '"'):
            with self.subTest(entry=bad[:12]):
                self.assertEqual(self._post(url, f'{{"order": [{bad}]}}').status_code, 400)

    def test_a_list_of_json_integers_reorders(self):
        for url, rows in self.endpoints.items():
            with self.subTest(url=url):
                response = self._post(url, f'{{"order": [{rows[1].pk}, {rows[0].pk}]}}')
                self.assertEqual(response.status_code, 200, response.content)
                self.assertEqual(self._positions(rows), [1, 0])
