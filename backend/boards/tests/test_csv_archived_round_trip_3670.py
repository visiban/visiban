"""A CSV export and re-import keeps archived cards archived (#3670)."""

import csv
import io

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from boards.models import Board, BoardMembership, Card, Column, Swimlane

User = get_user_model()


class CsvArchivedRoundTripTests(APITestCase):
    def setUp(self):
        self.owner = User.objects.create_user(username="owner", password="pass")
        self.client.force_authenticate(self.owner)

    def _import(self, text, **extra):
        upload = SimpleUploadedFile("b.csv", text.encode(), content_type="text/csv")
        r = self.client.post("/api/v1/boards/import/", {"file": upload, **extra}, format="multipart")
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        return r.data

    def _cards(self, data):
        return {c.title: c for c in Card.objects.filter(board_id=data["id"])}

    def test_round_trip_keeps_live_and_archived_counts(self):
        board = Board.objects.create(name="Src", owner=self.owner)
        BoardMembership.objects.create(board=board, user=self.owner, role="owner")
        col = Column.objects.create(board=board, name="Doing", position=0)
        lane = Swimlane.objects.create(board=board, name="Lane", position=0)
        for i in range(5):
            Card.objects.create(
                board=board, column=col, swimlane=lane, title=f"c{i}", position=i,
                created_by=self.owner, archived_at=timezone.now() if i >= 2 else None,
            )
        r = self.client.get(f"/api/v1/boards/{board.pk}/export/?format=csv")
        text = r.getvalue().decode()
        rows = list(csv.DictReader(io.StringIO(text)))
        self.assertEqual(list(rows[0])[-1], "Archived")
        self.assertEqual(
            {row["Title"]: row["Archived"] for row in rows},
            {"c0": "false", "c1": "false", "c2": "true", "c3": "true", "c4": "true"},
        )

        data = self._import(text)
        copy = Card.objects.filter(board_id=data["id"])
        self.assertEqual(copy.filter(archived_at__isnull=True).count(), 2)
        self.assertEqual(
            sorted(copy.filter(archived_at__isnull=False).values_list("title", flat=True)),
            ["c2", "c3", "c4"],
        )
        # The board the response describes counts live cards only.
        self.assertEqual(data["card_count"], 2)
        self.assertEqual(data["import_summary"]["warnings"], [])

    def test_file_without_the_column_imports_every_card_live(self):
        data = self._import("Title,Column,Swimlane\nA,To Do,General\nB,To Do,General\n")
        self.assertEqual([c.archived_at for c in self._cards(data).values()], [None, None])
        self.assertEqual(data["import_summary"]["warnings"], [])

    def test_accepted_values_any_case_and_header_case(self):
        values = ["TRUE", "yes", "1", "False", "no", "0", ""]
        text = "Title,Column,Swimlane,archived\n" + "".join(
            f"c{i},To Do,General,{v}\n" for i, v in enumerate(values)
        )
        data = self._import(text)
        cards = self._cards(data)
        self.assertEqual(
            [cards[f"c{i}"].archived_at is not None for i in range(len(values))],
            [True, True, True, False, False, False, False],
        )
        self.assertEqual(data["import_summary"]["warnings"], [])

    def test_unrecognized_value_imports_live_with_a_warning(self):
        data = self._import("Title,Column,Swimlane,Archived\nA,To Do,General,maybe\n")
        self.assertIsNone(self._cards(data)["A"].archived_at)
        self.assertEqual(
            data["import_summary"]["warnings"],
            ["Card 'A': Archived value 'maybe' is not recognized, so the card was imported as not archived."],
        )

    def test_cards_option_off_reads_no_archived_cell(self):
        data = self._import(
            "Title,Column,Swimlane,Archived\nA,To Do,General,maybe\n",
            options='{"cards": false}',
        )
        self.assertEqual(self._cards(data), {})
        self.assertEqual(data["import_summary"]["warnings"], [])
