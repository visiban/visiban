"""A JSON import is bounded before it is parsed (#3344)."""
import io
import json
import zipfile
from pathlib import Path
from unittest import mock

from django.conf import settings
from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import SimpleTestCase, TestCase
from rest_framework.test import APIClient

from accounts.models import User
from boards.import_errors import ImportErrorCode
from boards.models import Board
from boards.services.json_limits import exceeds_json_limits, exceeds_text_limit
from boards.services import board_archive, trello_import
from boards.views import import_export

IMPORT_URL = "/api/v1/boards/import/"
CONTAINERS = import_export._IMPORT_MAX_JSON_CONTAINERS
SEPARATORS = import_export._IMPORT_MAX_JSON_SEPARATORS
TEXT_BYTES = import_export._IMPORT_MAX_JSON_TEXT_BYTES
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

    def test_mostly_quotes_is_refused_within_the_other_limits(self):
        # max_tokens is 3 * (1 + 1) + 1 = 7: the bracket and six strings fit.
        self.assertFalse(exceeds_json_limits(b"[" + b'""' * 6, max_containers=1, max_separators=1))
        self.assertTrue(exceeds_json_limits(b"[" + b'""' * 8, max_containers=1, max_separators=1))

    def test_escaped_quotes_are_not_counted_as_strings(self):
        raw = json.dumps(['"' * 1000]).encode()
        self.assertFalse(exceeds_json_limits(raw, max_containers=1, max_separators=1))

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


class ExceedsTextLimitTests(SimpleTestCase):
    def _assert_bound(self, raw, size):
        """*size*: the decoded file plus its strings, each with its two quotes."""
        self.assertFalse(exceeds_text_limit(raw, max_bytes=size))
        self.assertTrue(exceeds_text_limit(raw, max_bytes=size - 1))

    def test_widest_character_sets_the_size(self):
        for char, width in (("x", 1), ("\u00e9", 1), ("\u2014", 2), ("\u6f22", 2), ("\U0001f600", 4)):
            with self.subTest(char=char):
                raw = json.dumps(["a" * 99 + char], ensure_ascii=False).encode()
                self._assert_bound(raw, 104 * width + 102 * width)

    def test_escaped_characters_widen_only_the_parsed_string(self):
        for char, width in (("\u00e9", 1), ("\u2014", 2), ("\U0001f600", 4)):
            with self.subTest(char=char):
                raw = json.dumps(["a" * 99 + char]).encode()
                units = len(char.encode("utf-16-le")) // 2
                self._assert_bound(raw, len(raw) + (101 + units) * width)

    def test_one_wide_string_does_not_widen_the_others(self):
        raw = json.dumps(["\U0001f600", "a" * 1000], ensure_ascii=False).encode()
        characters = len(raw.decode())
        self._assert_bound(raw, characters * 4 + 3 * 4 + 1002)

    def test_escaped_quotes_and_backslashes_are_counted(self):
        raw = json.dumps(['"\\' * 50 + "\U0001f600"], ensure_ascii=False).encode()
        self._assert_bound(raw, len(raw.decode()) * 4 + 103 * 4)

    def test_default_json_upload_limit_is_never_refused_for_text(self):
        # The widest case: every byte its own character, stored at 4 bytes,
        # once decoded and once parsed.
        self.assertLessEqual(settings.VISIBAN_IMPORT_MAX_SIZE * 8, TEXT_BYTES)

    def test_archive_board_without_emoji_is_never_refused_for_text(self):
        self.assertLessEqual(board_archive.ARCHIVE_BOARD_JSON_MAX_BYTES * 4, TEXT_BYTES)


class TrelloImportJsonLimitTests(SimpleTestCase):
    def test_too_many_values_refused_unparsed(self):
        raw = b'{"lists": [], "cards": [], "x": [' + b"1," * trello_import.MAX_JSON_SEPARATORS + b"1]}"
        with mock.patch.object(trello_import.json, "loads") as loads:
            with self.assertRaises(trello_import.TrelloImportError) as caught:
                trello_import.parse_trello_export(raw)
        loads.assert_not_called()
        self.assertEqual(caught.exception.code, ImportErrorCode.LIMIT_EXCEEDED)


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

    def test_mostly_quotes_refused_before_the_text_is_measured(self):
        raw = b'["\xf0\x9f\x98\x80"' + b'""' * 400 + b"]"
        with (
            mock.patch.object(import_export, "_IMPORT_MAX_JSON_CONTAINERS", 50),
            mock.patch.object(import_export, "_IMPORT_MAX_JSON_SEPARATORS", 50),
            mock.patch.object(import_export, "exceeds_text_limit") as text_limit,
        ):
            for post in (self._post_json, self._post_zip):
                with self.subTest(route=post.__name__):
                    self._assert_refused_unparsed(post, raw)
        text_limit.assert_not_called()

    def test_text_over_the_memory_limit_refused_on_both_routes(self):
        plain = b'{"name": "x", "description": "' + b"a" * 20_000 + b'"}'
        wide = plain.replace(b"aaaa", "\U0001f600".encode(), 1)
        with mock.patch.object(import_export, "_IMPORT_MAX_JSON_TEXT_BYTES", 50_000):
            for post in (self._post_json, self._post_zip):
                with self.subTest(route=post.__name__):
                    self._assert_refused_unparsed(post, wide)
            # The same bytes without the emoji pass this check.
            self.assertFalse(exceeds_text_limit(plain, max_bytes=50_000))

    def test_board_with_emoji_imports_on_both_routes(self):
        board = {
            "name": "Emoji \U0001f600",
            "columns": [{"name": "To Do", "position": 0}],
            "swimlanes": [{"name": "Default", "position": 0}],
            "labels": [],
            "cards": [{"title": "Card \U0001f680", "column": "To Do", "swimlane": "Default"}],
        }
        for post in (self._post_json, self._post_zip):
            with self.subTest(route=post.__name__):
                response = post(json.dumps(board, ensure_ascii=False).encode())
                self.assertEqual(response.status_code, 201, response.data)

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
