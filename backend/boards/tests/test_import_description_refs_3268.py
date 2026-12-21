"""Imports unmap ``attachment:<id>`` images in a card description (#3268).

A description renders images like a comment, and an import brings no files:
an id from the source instance must never come to name a file uploaded here
later (threat model on #2887, item 4). JSON, CSV and Trello imports write the
description directly, so each is checked here, like imported comments are in
``test_comment_body_format``.
"""

import io
import json

from django.core.cache import cache
from django.test import SimpleTestCase, TestCase
from rest_framework.test import APIClient

from boards.models import Board, Card
from boards.rich_text import _MAX_SCAN, imported_description
from boards.tests.conftest import _make_board, _make_card, _make_column, _make_swimlane, _make_user
from boards.tests.test_trello_import import TrelloImportBase, load_fixture

BODY = "See ![shot](attachment:4) and attachment:4 in text"
UNMAPPED = "See ![shot](attachment:missing) and attachment:4 in text"


def _upload(content: str, name: str):
    f = io.BytesIO(content.encode())
    f.name = name
    return f


class ImportedDescriptionUnitTests(SimpleTestCase):
    def test_images_unmapped_text_kept(self):
        self.assertEqual(imported_description(BODY), UNMAPPED)
        self.assertEqual(imported_description(""), "")
        self.assertIsNone(imported_description(None))

    def test_over_the_scan_limit_unmaps_every_id(self):
        body = "x" * _MAX_SCAN + " ![s](attachment:12)"
        self.assertTrue(imported_description(body).endswith("![s](attachment:missing)"))


class JsonAndCsvImportTests(TestCase):
    def setUp(self):
        self.owner = _make_user("imp3268_owner")
        board = _make_board(self.owner)
        _make_card(_make_column(board), _make_swimlane(board), title="Card A")
        self.board = board
        self.client = APIClient()
        self.client.force_authenticate(self.owner)

    def test_json_import_unmaps_description_images(self):
        cache.clear()
        exported = json.loads(self.client.get(f"/api/v1/boards/{self.board.id}/export/?format=json").content)
        exported["cards"][0]["description"] = BODY
        cache.clear()
        resp = self.client.post("/api/v1/boards/import/", {"file": _upload(json.dumps(exported), "board.json")}, format="multipart")
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(Card.objects.get(board_id=resp.data["id"]).description, UNMAPPED)

    def test_csv_import_unmaps_description_images(self):
        csv = (
            "Card ID,Title,Description,Column,Swimlane,Priority,Assignee,Labels,Due Date,Weight,Created At,Created By,"
            "Last Moved At,Movement Count,Movement History\n"
            f'1,Fix login,"{BODY}",To Do,General,high,,,,,2026-01-01,imp3268_owner,,,\n'
        )
        resp = self.client.post("/api/v1/boards/import/", {"file": _upload(csv, "board.csv"), "name": "CSV 3268"}, format="multipart")
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(Card.objects.get(board_id=resp.data["id"]).description, UNMAPPED)


class TrelloImportDescriptionTests(TrelloImportBase):
    def test_trello_import_unmaps_description_images(self):
        data = load_fixture()
        card = next(c for c in data["cards"] if c["name"] == "Fix checkout bug")
        card["desc"] = BODY
        resp = self.post("confirm", data=data)
        self.assertEqual(resp.status_code, 201, resp.content)
        board = Board.objects.get(pk=resp.data["board"]["id"])
        self.assertTrue(board.cards.get(title="Fix checkout bug").description.startswith(UNMAPPED))


