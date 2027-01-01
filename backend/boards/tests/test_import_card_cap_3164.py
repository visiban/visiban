"""Native JSON/CSV import card cap raised to 5,000 (#3164).

The cap was 500 (#219), so a board with more than 500 cards exported a file
Visiban could not import again. It is now 5,000, the Trello importer's cap,
held in one module-level constant per dimension shared by the JSON path, the
CSV path and their error messages. Resource use stays bounded by the row cap
(``_IMPORT_MAX_ROWS``, unchanged at 50,000) and the 10 MB file limit; the
row cap still refuses a 5,000-card file whose history would write more.

Covered here:

* both sides of the card cap on the real constant, JSON and CSV, with the
  ``limit_exceeded`` code and nothing written on refusal;
* the row cap at its real 50,000 boundary on a 5,000-card file;
* a board over the old cap (1,200 cards with movement history, comments and
  checklist items) exported, imported back, and matching its export;
* the same over-the-old-cap round trip through CSV, keeping every label link
  and custom field value;
* the import's query count does not grow per card (100 vs 1,000 cards).

Column (50/51) and swimlane (100/101) boundaries for both formats are pinned
with exact messages in ``test_import_export_mutation_gaps.ImportCapTests``.
"""

import json
from unittest import mock

from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from rest_framework import status
from rest_framework.test import APIClient

from accounts.models import User
from boards.import_errors import ImportErrorCode
from boards.models import (
    Board,
    BoardMembership,
    Card,
    CardChecklist,
    CardComment,
    CardMovement,
    Column,
    CustomFieldDefinition,
    CustomFieldValue,
    Label,
    Swimlane,
)
from boards.services import trello_import
from boards.tests.import_error_asserts import assert_import_error
from boards.views import import_export

IMPORT_URL = "/api/v1/boards/import/"
CAP = import_export._IMPORT_MAX_CARDS
ROWS = import_export._IMPORT_MAX_ROWS


def _json_upload(data):
    return SimpleUploadedFile(
        "board.json", json.dumps(data).encode("utf-8"), content_type="application/json"
    )


def _csv_upload(text):
    return SimpleUploadedFile("board.csv", text.encode("utf-8"), content_type="text/csv")


def _board(cards, **extra):
    return {
        "name": "Big",
        "columns": [{"name": "To Do"}, {"name": "Done"}],
        "swimlanes": [{"name": "General"}],
        "cards": cards,
        **extra,
    }


def _bare_cards(n):
    return [{"title": f"c{i}", "column": "To Do", "swimlane": "General"} for i in range(n)]


class _ImportBase(TestCase):
    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user(username="importer", password="pass")
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def post(self, upload):
        # Every import, refused or not, counts against the 10/hour throttle.
        cache.clear()
        return self.client.post(IMPORT_URL, {"file": upload}, format="multipart")

    def assert_limit(self, resp, detail):
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST, resp.content[:300])
        assert_import_error(self, resp, detail, code=ImportErrorCode.LIMIT_EXCEEDED)
        self.assertEqual(Board.objects.count(), 0)
        self.assertEqual(Card.objects.count(), 0)


class ImportCapConstantsTests(TestCase):
    def test_one_constant_per_dimension_at_the_documented_values(self):
        self.assertEqual(import_export._IMPORT_MAX_CARDS, 5_000)
        self.assertEqual(import_export._IMPORT_MAX_COLUMNS, 50)
        self.assertEqual(import_export._IMPORT_MAX_SWIMLANES, 100)
        self.assertEqual(import_export._IMPORT_MAX_ROWS, 50_000)

    def test_card_cap_matches_the_trello_importer(self):
        self.assertEqual(import_export._IMPORT_MAX_CARDS, trello_import.MAX_CARDS)


class JsonCardCapTests(_ImportBase):
    def test_accepts_exactly_the_cap(self):
        resp = self.post(_json_upload(_board(_bare_cards(CAP))))
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content[:300])
        self.assertEqual(Card.objects.count(), CAP)

    def test_refuses_one_over_the_cap(self):
        self.assert_limit(
            self.post(_json_upload(_board(_bare_cards(CAP + 1)))),
            "Import contains 5001 cards, which exceeds the limit of 5000.",
        )

    def test_old_cap_plus_one_is_accepted(self):
        # The regression: 501 cards was refused before #3164.
        resp = self.post(_json_upload(_board(_bare_cards(501))))
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content[:300])
        self.assertEqual(Card.objects.count(), 501)

    def test_card_cap_is_checked_before_the_column_cap(self):
        # A file over two caps names the card limit, the first one checked.
        data = _board(_bare_cards(CAP + 1))
        data["columns"] = [{"name": "To Do"}] + [{"name": f"c{i}"} for i in range(60)]
        self.assert_limit(
            self.post(_json_upload(data)),
            "Import contains 5001 cards, which exceeds the limit of 5000.",
        )


class CsvCardCapTests(_ImportBase):
    HEAD = "Title,Column,Swimlane\n"

    def _rows(self, n):
        return self.HEAD + "".join(f"t{i},A,B\n" for i in range(n))

    def test_accepts_exactly_the_cap(self):
        resp = self.post(_csv_upload(self._rows(CAP)))
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content[:300])
        self.assertEqual(Card.objects.count(), CAP)

    def test_refuses_one_over_the_cap(self):
        self.assert_limit(
            self.post(_csv_upload(self._rows(CAP + 1))),
            "Import contains more than 5000 rows, which exceeds the card limit of 5000.",
        )


class RowCapAtTheCardCapTests(_ImportBase):
    """``_IMPORT_MAX_ROWS`` still bounds a file at the new card cap.

    Board rows: board, membership, ``board.created`` event, 2 columns,
    1 swimlane = 6. Each card writes itself (1) plus the 2 activity rows the
    importer may generate, plus one row per comment.
    """

    BOARD_ROWS = 6

    def _cards_writing(self, total_rows):
        card_rows = total_rows - self.BOARD_ROWS
        per_card, extra = divmod(card_rows, CAP)
        comments = per_card - 3
        cards = []
        for i in range(CAP):
            n = comments + (1 if i < extra else 0)
            cards.append({
                "title": f"c{i}", "column": "To Do", "swimlane": "General",
                "comments": [{"body": "x"}] * n,
            })
        data = _board(cards)
        rows = import_export._board_rows(data) + sum(map(import_export._card_rows, cards))
        self.assertEqual(rows, total_rows)
        return data

    def test_one_row_over_is_refused(self):
        self.assert_limit(
            self.post(_json_upload(self._cards_writing(ROWS + 1))),
            "Import would write more than 50000 rows in total.",
        )

    def test_exactly_the_row_cap_is_accepted(self):
        resp = self.post(_json_upload(self._cards_writing(ROWS)))
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content[:300])
        self.assertEqual(Card.objects.count(), CAP)
        self.assertEqual(CardComment.objects.count(), ROWS - self.BOARD_ROWS - 3 * CAP)


class CsvRowAndLabelCapTests(_ImportBase):
    """CSV is held to the JSON import's row and label caps (#3164).

    With 5,000 rows allowed, custom field cells and label references could
    otherwise write far past ``_IMPORT_MAX_ROWS`` from one small file.
    """

    ROWS_DETAIL = "Import would write more than {} rows in total."

    def test_row_estimate_counts_cells_refs_and_definitions(self):
        # Board 3 + 1 column + 1 swimlane + 1 card field definition = 6.
        # Row a: 3 + 2 label refs + 1 custom cell = 6. Row b: 3 + 1 ref = 4.
        # Two label names. Total 18.
        text = "Title,Column,Swimlane,Labels,Custom: F\na,C,S,\"x,y\",v\nb,C,S,x,\n"
        with mock.patch.object(import_export, "_IMPORT_MAX_ROWS", 17):
            self.assert_limit(self.post(_csv_upload(text)), self.ROWS_DETAIL.format(17))
        with mock.patch.object(import_export, "_IMPORT_MAX_ROWS", 18):
            resp = self.post(_csv_upload(text))
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content[:300])

    def test_dense_custom_fields_at_the_card_cap_are_refused(self):
        # 5,000 rows x 30 custom cells is ~165,000 rows: over the cap, nothing written.
        fields = [f"Custom: F{i}" for i in range(30)]
        head = ",".join(["Title", "Column", "Swimlane", *fields]) + "\n"
        body = "".join(f"t{i},C,S," + ",".join(["v"] * 30) + "\n" for i in range(CAP))
        self.assert_limit(self.post(_csv_upload(head + body)), self.ROWS_DETAIL.format(ROWS))

    def test_repeated_label_references_count_toward_the_row_cap(self):
        cell = ",".join(["x"] * (ROWS + 1))
        self.assert_limit(
            self.post(_csv_upload(f"Title,Column,Swimlane,Labels\nt,C,S,\"{cell}\"\n")),
            self.ROWS_DETAIL.format(ROWS),
        )

    def test_label_links_spread_over_many_rows_are_refused(self):
        # 500 rows that each list the same labels: few distinct names and few
        # cards, but the label links alone pass the row cap.
        cell = ",".join(f"l{i}" for i in range(100))
        body = "".join(f"t{i},C,S,\"{cell}\"\n" for i in range(500))
        self.assert_limit(
            self.post(_csv_upload("Title,Column,Swimlane,Labels\n" + body)),
            self.ROWS_DETAIL.format(ROWS),
        )

    def test_label_cap_both_sides(self):
        cap = import_export._IMPORT_MAX_LABELS
        head = "Title,Column,Swimlane,Labels\n"

        def labels(n):
            return head + "".join(f"t{i},C,S,l{i}\n" for i in range(n))

        resp = self.post(_csv_upload(labels(cap)))
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content[:300])
        Board.objects.all().delete()
        self.assert_limit(
            self.post(_csv_upload(labels(cap + 1))),
            f"Import contains {cap + 1} labels, which exceeds the limit of {cap}.",
        )


def _history_card(i):
    """A card that moved To Do -> Doing -> Done, with a comment and a checklist item."""
    return {
        "title": f"Card {i}",
        "column": "Done",
        "swimlane": "General",
        "created_at": "2026-01-01T00:00:00+00:00",
        "movements": [
            {"from_column": None, "to_column": "To Do", "from_swimlane": None,
             "to_swimlane": "General", "moved_at": "2026-01-01T00:00:00+00:00", "notes": "Card created"},
            {"from_column": "To Do", "to_column": "Doing", "from_swimlane": "General",
             "to_swimlane": "General", "moved_at": "2026-01-02T00:00:00+00:00", "notes": ""},
            {"from_column": "Doing", "to_column": "Done", "from_swimlane": "General",
             "to_swimlane": "General", "moved_at": "2026-01-03T00:00:00+00:00", "notes": f"done {i}"},
        ],
        "comments": [{"body": f"comment {i}", "created_at": "2026-01-02T12:00:00+00:00"}],
        "checklist": [{"text": f"item {i}", "is_checked": i % 2 == 0}],
        "activities": [
            {"event_type": "priority_change", "from_value": "low", "to_value": "high",
             "created_at": "2026-01-02T06:00:00+00:00"},
        ],
    }


def _history_board(n):
    return {
        "schema_version": 2,
        "name": "History",
        "columns": [{"name": "To Do"}, {"name": "Doing"}, {"name": "Done"}],
        "swimlanes": [{"name": "General"}],
        "cards": [_history_card(i) for i in range(n)],
    }


class RoundTripOverOldCapTests(_ImportBase):
    """A 1,200-card board with history exports and imports back unchanged."""

    N = 1200

    def _export(self, board_id):
        cache.clear()
        resp = self.client.get(f"/api/v1/boards/{board_id}/export/?format=json")
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        body = b"".join(resp.streaming_content) if resp.streaming else resp.content
        return body, json.loads(body)

    @staticmethod
    def _cards_view(export):
        """What a round trip must keep, per card, keyed by title."""
        return {
            c["title"]: (
                c["column"],
                c["swimlane"],
                [(m["from_column"], m["to_column"], m["moved_at"], m["notes"]) for m in c["movements"]],
                [(cm["body"], cm["created_at"]) for cm in c["comments"]],
                [(it["text"], it["is_checked"]) for it in c["checklist"]],
                [(a["event_type"], a["to_value"], a["created_at"]) for a in c["activities"]],
            )
            for c in export["cards"]
        }

    def test_export_of_a_board_over_500_cards_imports_back_and_matches(self):
        first = self.post(_json_upload(_history_board(self.N)))
        self.assertEqual(first.status_code, status.HTTP_201_CREATED, first.content[:300])
        raw, exported = self._export(first.data["id"])
        self.assertEqual(len(exported["cards"]), self.N)
        # Guard against a vacuous activity comparison below.
        for card in exported["cards"]:
            self.assertIn("priority_change", [a["event_type"] for a in card["activities"]])

        again = self.post(SimpleUploadedFile("export.json", raw, content_type="application/json"))
        self.assertEqual(again.status_code, status.HTTP_201_CREATED, again.content[:300])
        _, re_exported = self._export(again.data["id"])

        self.assertEqual(self._cards_view(re_exported), self._cards_view(exported))
        self.assertEqual(
            [c["name"] for c in re_exported["columns"]], [c["name"] for c in exported["columns"]]
        )
        self.assertEqual(
            [s["name"] for s in re_exported["swimlanes"]], [s["name"] for s in exported["swimlanes"]]
        )
        board = Board.objects.get(pk=again.data["id"])
        self.assertEqual(Card.objects.filter(board=board).count(), self.N)
        self.assertEqual(CardMovement.objects.filter(card__board=board).count(), 3 * self.N)
        self.assertEqual(CardComment.objects.filter(card__board=board).count(), self.N)
        self.assertEqual(CardChecklist.objects.filter(card__board=board).count(), self.N)


class CsvRoundTripOverOldCapTests(_ImportBase):
    """A board's own CSV export with over 500 cards imports back (#3164)."""

    N = 1200

    def _source_board(self):
        """``N`` cards, each with 2 labels and 2 custom field values."""
        board = Board.objects.create(name="Source", owner=self.user)
        BoardMembership.objects.create(
            board=board, user=self.user, role=BoardMembership.Role.ADMIN
        )
        column = Column.objects.create(board=board, name="To Do", position=0)
        swimlane = Swimlane.objects.create(board=board, name="General", position=0)
        labels = [
            Label.objects.create(board=board, name=f"L{i}", color="#EAB308") for i in range(2)
        ]
        fields = [
            CustomFieldDefinition.objects.create(
                board=board, name=f"F{i}", field_type="text", position=i
            )
            for i in range(2)
        ]
        cards = Card.objects.bulk_create([
            Card(
                board=board, column=column, swimlane=swimlane,
                title=f"c{i}", position=i, created_by=self.user,
            )
            for i in range(self.N)
        ])
        Card.labels.through.objects.bulk_create([
            Card.labels.through(card_id=card.pk, label_id=label.pk)
            for card in cards
            for label in labels
        ])
        CustomFieldValue.objects.bulk_create([
            CustomFieldValue(card=card, field_definition=field, value="v")
            for card in cards
            for field in fields
        ])
        return board

    def test_csv_export_of_a_board_over_500_cards_imports_back(self):
        source = self._source_board()
        cache.clear()
        export = self.client.get(f"/api/v1/boards/{source.pk}/export/?format=csv")
        self.assertEqual(export.status_code, status.HTTP_200_OK)
        raw = b"".join(export.streaming_content) if export.streaming else export.content

        # The exported bytes, unchanged, are the upload.
        resp = self.post(SimpleUploadedFile("export.csv", raw, content_type="text/csv"))
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content[:300])
        new_id = resp.data["id"]
        self.assertNotEqual(new_id, source.pk)
        self.assertEqual(Card.objects.filter(board_id=new_id).count(), self.N)
        self.assertEqual(
            Card.labels.through.objects.filter(card__board_id=new_id).count(), 2 * self.N
        )
        self.assertEqual(
            CustomFieldValue.objects.filter(card__board_id=new_id).count(), 2 * self.N
        )


class ImportQueryCountTests(_ImportBase):
    """A JSON import's query count does not grow per card.

    Writes are batched: ``bulk_create`` and the timestamp backfills (in
    batches of ``_IMPORT_BACKFILL_BATCH``). So 900 more cards with history add
    batch statements, never a statement per card (which would add 900 or
    more). Measured: PostgreSQL 23 -> 27 (the backfill UPDATEs gain a batch);
    SQLite 33 -> 160, because Django splits each ``bulk_create`` to fit
    SQLite's 999-parameter limit, still one INSERT per ~25-65 rows.
    """

    @staticmethod
    def _is_write(sql):
        return sql.lstrip().upper().startswith(("INSERT", "UPDATE"))

    def _queries(self, n):
        cache.clear()
        upload = _json_upload(_history_board(n))
        with CaptureQueriesContext(connection) as ctx:
            resp = self.client.post(IMPORT_URL, {"file": upload}, format="multipart")
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content[:300])
        sqls = [q["sql"] for q in ctx.captured_queries]
        return len(sqls), sum(1 for sql in sqls if not self._is_write(sql))

    def test_query_count_is_flat_in_the_card_count(self):
        # Warm the per-process caches (site settings and the like) first, so
        # the first measured import does not pay for reads the second skips.
        self._queries(1)
        small_total, small_reads = self._queries(100)
        large_total, large_reads = self._queries(1000)
        counts = (small_total, large_total, small_reads, large_reads)
        # Reads (and anything else that is not a batched write) do not grow at all.
        self.assertEqual(large_reads, small_reads, counts)
        # Writes grow by batches only, far below one per added card.
        self.assertLess(large_total - small_total, 900 // 5, counts)
        if connection.vendor == "postgresql":
            self.assertLessEqual(large_total - small_total, 8, counts)
