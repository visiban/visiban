"""CSV import is held to the JSON import's label and total-row caps."""

from unittest import mock

from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import Board, Card, Label
from boards.views import import_export

IMPORT_URL = "/api/v1/boards/import/"
ROWS = import_export._IMPORT_MAX_ROWS
ROWS_DETAIL = "Import would write more than {} rows in total."


class CsvRowAndLabelCapTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(User.objects.create_user(username="importer", password="pass"))

    def post(self, text):
        # Every import, refused or not, counts against the 10/hour throttle.
        cache.clear()
        upload = SimpleUploadedFile("board.csv", text.encode("utf-8"), content_type="text/csv")
        return self.client.post(IMPORT_URL, {"file": upload}, format="multipart")

    def assert_limit(self, resp, detail):
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST, resp.content[:300])
        self.assertEqual(resp.data["detail"], detail)
        self.assertEqual(Board.objects.count(), 0)
        self.assertEqual(Card.objects.count(), 0)
        self.assertEqual(Label.objects.count(), 0)

    def test_row_estimate_counts_cells_refs_and_definitions(self):
        # Board 3 + 1 column + 1 swimlane + 1 card field definition = 6.
        # Row a: 3 + 2 label refs + 1 custom cell = 6. Row b: 3 + 1 ref = 4.
        # Two label names. Total 18.
        text = "Title,Column,Swimlane,Labels,Custom: F\na,C,S,\"x,y\",v\nb,C,S,x,\n"
        with mock.patch.object(import_export, "_IMPORT_MAX_ROWS", 17):
            self.assert_limit(self.post(text), ROWS_DETAIL.format(17))
        with mock.patch.object(import_export, "_IMPORT_MAX_ROWS", 18):
            resp = self.post(text)
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content[:300])

    def test_swimlane_values_count_once_per_lane(self):
        # Board 3 + 1 column + 1 swimlane + 1 lane field definition + 1 lane
        # value + 2 rows x 3 = 13.
        text = "Title,Column,Swimlane,Swimlane Custom: F\na,C,S,v\nb,C,S,v\n"
        with mock.patch.object(import_export, "_IMPORT_MAX_ROWS", 12):
            self.assert_limit(self.post(text), ROWS_DETAIL.format(12))
        with mock.patch.object(import_export, "_IMPORT_MAX_ROWS", 13):
            resp = self.post(text)
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content[:300])

    def test_repeated_label_references_count_toward_the_row_cap(self):
        cell = ",".join(["x"] * (ROWS + 1))
        self.assert_limit(
            self.post(f"Title,Column,Swimlane,Labels\nt,C,S,\"{cell}\"\n"),
            ROWS_DETAIL.format(ROWS),
        )

    def test_many_labels_on_every_row_are_refused(self):
        cell = ",".join(f"l{i}" for i in range(1000))
        body = "".join(f"t{i},C,S,\"{cell}\"\n" for i in range(500))
        self.assert_limit(
            self.post("Title,Column,Swimlane,Labels\n" + body), ROWS_DETAIL.format(ROWS),
        )

    def test_label_cap_both_sides(self):
        cap = import_export._IMPORT_MAX_LABELS
        head = "Title,Column,Swimlane,Labels\n"

        def labels(n):
            # One row: the row count stays far under the card cap.
            return head + "t,C,S,\"" + ",".join(f"l{i}" for i in range(n)) + "\"\n"

        self.assert_limit(
            self.post(labels(cap + 1)),
            f"Import contains {cap + 1} labels, which exceeds the limit of {cap}.",
        )
        resp = self.post(labels(cap))
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content[:300])
