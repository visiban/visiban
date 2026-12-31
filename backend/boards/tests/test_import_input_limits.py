"""CSV import input limits: header width is checked before any row is read,
and rows are read only up to one past the card cap."""

import csv
import io
import itertools
import tracemalloc
import types
from unittest import mock

from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import (
    Board,
    BoardMembership,
    Card,
    Column,
    CustomFieldDefinition,
    Swimlane,
    SwimlaneCustomFieldDefinition,
)
from boards.views import import_export

IMPORT_URL = "/api/v1/boards/import/"
WIDTH = import_export._IMPORT_MAX_CSV_COLUMNS
CAP = import_export._IMPORT_MAX_CARDS


def _module_islice(replacement):
    """Swap ``islice`` for the import module only, leaving the shared
    ``itertools`` module untouched for every other caller in the request."""
    namespace = types.SimpleNamespace(
        **{n: getattr(itertools, n) for n in dir(itertools) if not n.startswith("_")}
    )
    namespace.islice = replacement
    return mock.patch.object(import_export, "itertools", namespace)


class _Base(TestCase):
    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user(username="importer", password="pass")
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def post(self, name, body, content_type):
        cache.clear()
        upload = SimpleUploadedFile(name, body.encode("utf-8"), content_type=content_type)
        return self.client.post(IMPORT_URL, {"file": upload}, format="multipart")

    def post_csv(self, text):
        return self.post("board.csv", text, "text/csv")

    def assert_refused(self, resp, detail):
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST, resp.content[:300])
        self.assertEqual(resp.json()["detail"], detail)
        self.assertEqual(Board.objects.count(), 0)


def _header(width):
    extra = [f"Extra {i}" for i in range(width - 3)]
    return ",".join(["Title", "Column", "Swimlane", *extra]) + "\n"


class CsvHeaderWidthTests(_Base):
    def test_ceiling_fits_the_widest_export(self):
        """A real export of a board at both field limits fits the ceiling and re-imports."""
        board = Board.objects.create(name="Wide", owner=self.user)
        BoardMembership.objects.create(
            board=board, user=self.user, role=BoardMembership.Role.ADMIN
        )
        CustomFieldDefinition.objects.bulk_create([
            CustomFieldDefinition(board=board, name=f"C{i}", field_type="text", position=i)
            for i in range(CustomFieldDefinition.MAX_PER_BOARD)
        ])
        SwimlaneCustomFieldDefinition.objects.bulk_create([
            SwimlaneCustomFieldDefinition(board=board, name=f"S{i}", field_type="text", position=i)
            for i in range(SwimlaneCustomFieldDefinition.MAX_PER_BOARD)
        ])
        column = Column.objects.create(board=board, name="To Do", position=0)
        swimlane = Swimlane.objects.create(board=board, name="General", position=0)
        Card.objects.create(
            board=board, column=column, swimlane=swimlane, title="c", position=0,
            created_by=self.user,
        )
        cache.clear()
        export = self.client.get(f"/api/v1/boards/{board.pk}/export/?format=csv")
        self.assertEqual(export.status_code, status.HTTP_200_OK)
        raw = b"".join(export.streaming_content) if export.streaming else export.content
        header = next(csv.reader(io.StringIO(raw.decode("utf-8-sig"))))
        self.assertLessEqual(len(header), WIDTH)
        # A board's own export has at most 60 columns.
        self.assertLessEqual(len(header), 60)
        before = Board.objects.count()
        cache.clear()
        resp = self.client.post(
            IMPORT_URL,
            {"file": SimpleUploadedFile("export.csv", raw, content_type="text/csv")},
            format="multipart",
        )
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content[:300])
        self.assertEqual(Board.objects.count(), before + 1)

    def test_header_at_the_ceiling_imports(self):
        resp = self.post_csv(_header(WIDTH) + "t,A,B\n")
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content[:300])
        self.assertEqual(Card.objects.count(), 1)

    def test_header_one_over_the_ceiling_is_refused(self):
        self.assert_refused(
            self.post_csv(_header(WIDTH + 1) + "t,A,B\n"),
            f"CSV header has {WIDTH + 1} columns, which exceeds the limit of {WIDTH}.",
        )

    def test_wide_header_is_refused_before_any_row_is_read(self):
        body = _header(WIDTH * 20) + "t\n" * (CAP * 2)
        with _module_islice(mock.Mock(side_effect=AssertionError("rows read"))):
            resp = self.post_csv(body)
        self.assert_refused(
            resp, f"CSV header has {WIDTH * 20} columns, which exceeds the limit of {WIDTH}.",
        )

    def test_trailing_comma_columns_count_toward_the_width(self):
        # Unnamed header cells still widen every row the reader builds.
        self.assert_refused(
            self.post_csv("Title,Column,Swimlane" + "," * (WIDTH - 2) + "\nt,A,B\n"),
            f"CSV header has {WIDTH + 1} columns, which exceeds the limit of {WIDTH}.",
        )


class CsvRowReadTests(_Base):
    def test_rows_are_read_up_to_one_past_the_card_cap(self):
        real = itertools.islice
        calls = []

        def spy(iterable, stop):
            calls.append(stop)
            return real(iterable, stop)

        body = "Title,Column,Swimlane\n" + "t,A,B\n" * (CAP + 50)
        with _module_islice(spy):
            resp = self.post_csv(body)
        self.assertEqual(calls, [CAP + 1])
        self.assert_refused(
            resp, f"Import contains more than {CAP} rows, which exceeds the card limit of {CAP}.",
        )

    def test_empty_file_is_still_reported_empty(self):
        self.assert_refused(self.post_csv(""), "CSV file is empty.")

    def test_padded_header_names_are_not_copied_into_every_row(self):
        # 100 padded 5,000-character names at 4 bytes per character: a copy in
        # each of 100 rows would hold about 200 MB.
        names = ["Title", "Column", "Swimlane"]
        names += [" \U0001f600" + "x" * 5000 + str(i) for i in range(WIDTH - 3)]
        body = ",".join(names) + "\n" + "t,A,B\n" * 100
        tracemalloc.start()
        try:
            resp = self.post_csv(body)
            peak = tracemalloc.get_traced_memory()[1]
        finally:
            tracemalloc.stop()
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content[:300])
        self.assertLess(peak, 60 * 1024 * 1024)
