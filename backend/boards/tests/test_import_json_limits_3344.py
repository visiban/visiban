"""A JSON import is bounded before it is parsed (#3344)."""
import io
import json
import zipfile
from pathlib import Path
from unittest import mock

from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import SimpleTestCase, TestCase
from rest_framework.test import APIClient

from accounts.models import User
from boards.import_errors import ImportErrorCode
from boards.models import Board
from boards.services.json_limits import exceeds_json_limits
from boards.views import import_export

IMPORT_URL = "/api/v1/boards/import/"
CONTAINERS = import_export._IMPORT_MAX_JSON_CONTAINERS
SEPARATORS = import_export._IMPORT_MAX_JSON_SEPARATORS
SAMPLES = Path(__file__).resolve().parents[1] / "sample_boards"


def _native(raw):
    return exceeds_json_limits(raw, max_containers=CONTAINERS, max_separators=SEPARATORS)


class ExceedsJsonLimitsTests(SimpleTestCase):
    def test_limits_are_inclusive(self):
        raw = b'[{"a":1,"b":2},{}]'  # 3 containers, 2 separators
        self.assertFalse(exceeds_json_limits(raw, max_containers=3, max_separators=2))
        self.assertTrue(exceeds_json_limits(raw, max_containers=2, max_separators=2))
        self.assertTrue(exceeds_json_limits(raw, max_containers=3, max_separators=1))
        self.assertFalse(exceeds_json_limits(raw, max_containers=3))

    def test_text_inside_strings_is_not_counted(self):
        text = '[a](b), {c}, \\ "quoted, [x]" \\" , \\\\' * 50
        raw = json.dumps({"description": text, text: "ends with a backslash \\"}).encode()
        self.assertFalse(exceeds_json_limits(raw, max_containers=1, max_separators=1))
        self.assertTrue(exceeds_json_limits(raw, max_containers=1, max_separators=0))
        self.assertTrue(exceeds_json_limits(raw, max_containers=0, max_separators=1))

    def test_structure_after_an_escaped_backslash_is_counted(self):
        raw = rb'["\\",{},{},{}]'
        self.assertTrue(exceeds_json_limits(raw, max_containers=3, max_separators=9))
        self.assertFalse(exceeds_json_limits(raw, max_containers=4, max_separators=3))

    def test_malformed_input_is_walked_once(self):
        # An unterminated string is one token, so nothing after it counts.
        self.assertFalse(
            exceeds_json_limits(b'["' + b'\\"' * 1000 + b"{" * 1000, max_containers=1, max_separators=0)
        )
        # Nothing but quotes: refused at the token ceiling.
        self.assertTrue(
            exceeds_json_limits(b"[," + b'""' * 100, max_containers=0, max_separators=1)
        )

    def test_largest_accepted_board_is_well_inside(self):
        """Scaled from every sample board to the 50,000-row and 5,000-card caps."""
        checked = 0
        for path in SAMPLES.glob("*.json"):
            raw = path.read_bytes()
            board = json.loads(raw)
            if not isinstance(board, dict) or not board.get("cards"):
                continue  # the gallery manifest
            cards = board["cards"]
            rows = len(cards) + sum(
                len(card.get(key) or [])
                for card in cards
                for key in import_export._IMPORT_MAX_CHILDREN_PER_CARD
            )
            scale = (import_export._IMPORT_MAX_ROWS + import_export._IMPORT_MAX_CARDS) / rows
            with self.subTest(board=path.name):
                self.assertLess((raw.count(b"{") + raw.count(b"[")) * scale, CONTAINERS / 2)
                self.assertLess(raw.count(b",") * scale, SEPARATORS / 2)
            checked += 1
        self.assertGreater(checked, 5)


class NativeImportJsonLimitTests(TestCase):
    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user(username="imp_3344", password="pw123456!x")
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def _post_json(self, raw):
        upload = SimpleUploadedFile("board.json", raw, content_type="application/json")
        return self.client.post(IMPORT_URL, {"file": upload}, format="multipart")

    def _post_zip(self, raw):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_STORED) as zf:
            zf.writestr("board.json", raw)
            zf.writestr("manifest.json", json.dumps({"format_version": 1, "files": []}))
        upload = SimpleUploadedFile("board.zip", buf.getvalue(), content_type="application/zip")
        return self.client.post(IMPORT_URL, {"file": upload}, format="multipart")

    def _assert_refused_unparsed(self, post, raw):
        real_loads = json.loads

        def loads(value, *args, **kwargs):
            self.assertLess(len(value), 10_000, "the oversized board was parsed")
            return real_loads(value, *args, **kwargs)

        with mock.patch.object(import_export.json, "loads", side_effect=loads):
            response = post(raw)
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.data["code"], ImportErrorCode.LIMIT_EXCEEDED)
        self.assertFalse(Board.objects.exists())

    def test_too_many_containers_refused_on_both_routes(self):
        raw = b'{"name": "x", "cards": [' + b"{}," * CONTAINERS + b"{}]}"
        for post in (self._post_json, self._post_zip):
            with self.subTest(route=post.__name__):
                self._assert_refused_unparsed(post, raw)

    def test_too_many_values_refused_on_both_routes(self):
        raw = b'{"name": "x", "extra": [' + b"1," * (SEPARATORS + 1) + b"1]}"
        for post in (self._post_json, self._post_zip):
            with self.subTest(route=post.__name__):
                self._assert_refused_unparsed(post, raw)

    def test_text_full_of_punctuation_still_imports(self):
        board = {
            "name": "Punctuation",
            "columns": [{"name": "To Do", "position": 0}],
            "swimlanes": [{"name": "Default", "position": 0}],
            "labels": [],
            "cards": [
                {"title": "Card", "column": "To Do", "swimlane": "Default", "description": "[,{," * 200}
            ],
        }
        with (
            mock.patch.object(import_export, "_IMPORT_MAX_JSON_CONTAINERS", 50),
            mock.patch.object(import_export, "_IMPORT_MAX_JSON_SEPARATORS", 50),
        ):
            response = self._post_json(json.dumps(board).encode())
        self.assertEqual(response.status_code, 201, response.data)
