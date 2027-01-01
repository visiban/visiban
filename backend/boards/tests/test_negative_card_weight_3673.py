"""#3673: a card weight is 0 or more.

Negative weights are refused on every write. Rows stored before that are left
as they are: they still load, export, import (as 0, with a warning) and take
edits to other fields, and they count as 0 in every weight total.
"""

import json

from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.forms.models import model_to_dict
from django.test import TestCase
from rest_framework.test import APIClient

from accounts.models import User
from boards.admin import CardAdminForm
from boards.models import Board, BoardMembership, Card, Column, Swimlane
from boards.services.cards import weight_total

CSV_HEADER = "Title,Column,Swimlane,Weight\n"
WARNING = "Negative card weights imported as 0: 1."


class NegativeCardWeightTests(TestCase):
    def setUp(self):
        cache.clear()  # the import throttle
        self.user = User.objects.create_user(username="w3673", password="pass")
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.board = Board.objects.create(name="B", owner=self.user, enforce_weight_limits=True)
        BoardMembership.objects.create(board=self.board, user=self.user, role=BoardMembership.Role.ADMIN)
        self.column = Column.objects.create(board=self.board, name="Doing", position=0, weight_limit=3, allow_card_creation=True)
        self.other = Column.objects.create(board=self.board, name="Todo", position=1)
        self.lane = Swimlane.objects.create(board=self.board, name="Lane", position=0)

    def _card(self, weight, column=None, title="c"):
        return Card.objects.create(
            board=self.board, column=column or self.column, swimlane=self.lane,
            title=title, weight=weight, created_by=self.user,
        )

    def _url(self, card=None):
        base = f"/api/v1/boards/{self.board.pk}/cards/"
        return base if card is None else f"{base}{card.pk}/"

    def test_create(self):
        for weight, expected in ((-1, 400), (0, 201), (1, 201)):
            with self.subTest(weight=weight):
                r = self.client.post(self._url(), {
                    "column": self.column.pk, "swimlane": self.lane.pk, "title": "n", "weight": weight,
                }, format="json")
                self.assertEqual(r.status_code, expected, r.data)
                if expected == 400:
                    self.assertEqual(r.data["weight"], ["Weight must be 0 or more."])

    def test_update(self):
        card = self._card(2)
        for weight, expected in ((-1, 400), (0, 200), (1, 200)):
            with self.subTest(weight=weight):
                r = self.client.patch(self._url(card), {"weight": weight}, format="json")
                self.assertEqual(r.status_code, expected, r.data)
        card.refresh_from_db()
        self.assertEqual(card.weight, 1)

    def test_existing_negative_row_loads_and_takes_other_edits(self):
        card = self._card(-4)
        self.assertEqual(self.client.get(self._url(card)).data["weight"], -4)
        for body in ({"title": "renamed"}, {"title": "again", "weight": -4}):
            r = self.client.patch(self._url(card), body, format="json")
            self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(self.client.patch(self._url(card), {"weight": -3}, format="json").status_code, 400)
        card.refresh_from_db()
        self.assertEqual((card.title, card.weight), ("again", -4))

    def test_negative_row_cannot_lower_the_column_total(self):
        self._card(-4)
        self.assertEqual(weight_total(self.column.cards.all()), 0)
        self._card(3, title="full")
        r = self.client.post(self._url(), {
            "column": self.column.pk, "swimlane": self.lane.pk, "title": "over", "weight": 1,
        }, format="json")
        self.assertEqual(r.status_code, 409, r.data)
        self.assertEqual(r.data["current_weight"], 3)

    def test_zeroing_a_negative_card_in_an_over_limit_column_is_not_a_raise(self):
        card = self._card(-4)
        self._card(5, title="over")
        r = self.client.patch(self._url(card), {"weight": 0}, format="json")
        self.assertEqual(r.status_code, 200, r.data)

    def test_moving_a_negative_card_reports_it_as_0(self):
        card = self._card(-4, column=self.other)
        self._card(5, title="over")
        r = self.client.post(f"{self._url(card)}move/", {
            "column_id": self.column.pk, "swimlane_id": self.lane.pk, "position": 0,
        }, format="json")
        self.assertEqual(r.status_code, 409, r.data)
        self.assertEqual((r.data["current_weight"], r.data["card_weight"]), (5, 0))

    def test_admin_form(self):
        card = self._card(1, column=self.other)

        def errors(instance, **changed):
            data = {k: v for k, v in model_to_dict(instance).items() if v is not None}
            data.update(changed)
            form = CardAdminForm(data=data, instance=instance)
            return form.errors.get("weight")

        self.assertEqual(errors(card, weight=-1), ["Weight must be 0 or more."])
        for weight in (0, 1):
            self.assertIsNone(errors(Card.objects.get(pk=card.pk), weight=weight))
        Card.objects.filter(pk=card.pk).update(weight=-4)
        self.assertIsNone(errors(Card.objects.get(pk=card.pk), title="renamed"))
        add = CardAdminForm(data={"weight": -1})
        self.assertEqual(add.errors["weight"], ["Weight must be 0 or more."])

    def _import(self, name, content):
        cache.clear()
        r = self.client.post(
            "/api/v1/boards/import/",
            {"file": SimpleUploadedFile(name, content.encode())}, format="multipart",
        )
        self.assertEqual(r.status_code, 201, r.data)
        cards = Card.objects.filter(board_id=r.data["id"]).order_by("title")
        return [c.weight for c in cards], r.data["import_summary"]["warnings"]

    def test_csv_import(self):
        rows = "".join(f"c{i},Doing,Lane,{w}\n" for i, w in enumerate((-1, 0, 1)))
        weights, warnings = self._import("b.csv", CSV_HEADER + rows)
        self.assertEqual(weights, [0, 0, 1])
        self.assertIn(WARNING, warnings)

    def test_json_import(self):
        data = {
            "name": "J", "columns": [{"name": "Doing"}], "swimlanes": [{"name": "Lane"}],
            "cards": [
                {"title": f"c{i}", "column": "Doing", "swimlane": "Lane", "weight": w}
                for i, w in enumerate((-1, 0, 1))
            ],
        }
        weights, warnings = self._import("b.json", json.dumps(data))
        self.assertEqual(weights, [0, 0, 1])
        self.assertIn(WARNING, warnings)

    def test_a_board_holding_a_negative_exports_and_imports(self):
        self._card(-4)
        for fmt in ("json", "csv"):
            with self.subTest(fmt=fmt):
                r = self.client.get(f"/api/v1/boards/{self.board.pk}/export/?format={fmt}")
                self.assertEqual(r.status_code, 200)
                weights, warnings = self._import(f"e.{fmt}", r.getvalue().decode())
                self.assertEqual(weights, [0])
                self.assertIn(WARNING, warnings)
