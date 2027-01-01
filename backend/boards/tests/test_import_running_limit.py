"""How many JSON, CSV, Trello and group imports run at once, and what the parse keeps."""

import contextlib
import glob
import json
import os
from unittest import mock

from django.core.cache import cache
from django.core.files.base import ContentFile
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connection
from django.test import TestCase
from rest_framework.test import APIClient

from accounts.models import User
from boards.import_errors import ImportErrorCode
from boards.models import Board
from boards.services import board_archive
from boards.views import group_bundle, import_export
from groups.models import Group

BOARD = {
    "schema_version": 2,
    "name": "Limit board",
    "columns": [{"name": "To Do", "position": 0}],
    "swimlanes": [{"name": "Default", "position": 0}],
    "labels": [],
    "cards": [{"title": "Card", "column": "To Do", "swimlane": "Default"}],
}
BUNDLE = {"bundle": "visiban-group", "bundle_version": 1, "group": {"name": "G"}, "boards": [BOARD]}
TRELLO = {
    "name": "Trello board",
    "lists": [{"id": "l1", "name": "To Do", "pos": 1, "closed": False}],
    "cards": [{"id": "c1", "name": "Card", "idList": "l1", "pos": 1}],
}
CSV = b"Title,Column,Swimlane\nCard,To Do,Default\n"


def _upload(name, data):
    raw = data if isinstance(data, bytes) else json.dumps(data).encode()
    kind = "text/csv" if name.endswith(".csv") else "application/json"
    return SimpleUploadedFile(name, raw, content_type=kind)


#: Every import path that takes a slot: (url, file name, file content).
PATHS = {
    "json": ("/api/v1/boards/import/", "b.json", BOARD),
    "csv": ("/api/v1/boards/import/", "b.csv", CSV),
    "trello preview": ("/api/v1/boards/import/trello/?dry_run=true", "t.json", TRELLO),
    "trello confirm": ("/api/v1/boards/import/trello/?confirm=true", "t.json", TRELLO),
    "group": ("/api/v1/groups/import/", "g.json", BUNDLE),
}


@contextlib.contextmanager
def _all_slots_held():
    """Every slot taken as another request would: on PostgreSQL, by a second connection."""
    count = board_archive.MAX_CONCURRENT_DOCUMENT_IMPORTS
    if connection.vendor != "postgresql":
        with contextlib.ExitStack() as held:
            for _ in range(count):
                # Other accounts: no one of them reaches its own limit.
                held.enter_context(board_archive.document_import_slot(-1 - len(held._exit_callbacks)))
            yield
        return
    other = connection.copy()
    try:
        with other.cursor() as cursor:
            for slot in range(count):
                cursor.execute(
                    "SELECT pg_try_advisory_lock(%s, %s)", [board_archive._DOCUMENT_SLOT_NAMESPACE, slot],
                )
                assert cursor.fetchone()[0]
        yield
    finally:
        other.close()


class RunningImportLimitTests(TestCase):
    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user(username="limit-importer", password="x")
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def post(self, path):
        url, name, data = PATHS[path]
        cache.clear()  # the hourly throttle is not under test
        return self.client.post(url, {"file": _upload(name, data)}, format="multipart")

    def test_a_busy_instance_answers_429_before_the_file_is_parsed(self):
        with _all_slots_held(), \
                mock.patch.object(import_export, "_load_json_upload") as load, \
                mock.patch.object(import_export._trello, "parse_trello_export") as trello, \
                mock.patch.object(import_export.csv, "DictReader") as reader:
            for path in PATHS:
                with self.subTest(path=path):
                    resp = self.post(path)
                    self.assertEqual(resp.status_code, 429, resp.content)
                    self.assertEqual(resp.json()["code"], ImportErrorCode.IMPORT_BUSY)
                    self.assertIn("detail", resp.json())
                    self.assertEqual(resp["Retry-After"], "60")
        load.assert_not_called()
        trello.assert_not_called()
        reader.assert_not_called()
        self.assertFalse(Board.objects.exists())
        self.assertFalse(Group.objects.exists())

    def test_every_path_gives_its_slot_back(self):
        # More rounds than there are slots, so one kept slot shows.
        for _ in range(board_archive.MAX_CONCURRENT_DOCUMENT_IMPORTS + 1):
            for path in PATHS:
                with self.subTest(path=path):
                    self.assertIn(self.post(path).status_code, (200, 201))
        with _all_slots_held():
            pass

    def test_a_failing_import_gives_its_slot_back(self):
        self.client.raise_request_exception = True
        targets = [
            (import_export, "_plan_json_import", "json"),
            (import_export._trello, "build_plan", "trello confirm"),
            (group_bundle, "_plan_bundle", "group"),
        ]
        for module, name, path in targets:
            for _ in range(board_archive.MAX_CONCURRENT_DOCUMENT_IMPORTS + 1):
                with self.subTest(path=path), mock.patch.object(module, name, side_effect=MemoryError):
                    with self.assertRaises(MemoryError):
                        self.post(path)
        with _all_slots_held():
            pass


@contextlib.contextmanager
def _user_slots_held(user_id):
    """Both of one account's slots taken as its other requests would."""
    count = board_archive.MAX_CONCURRENT_DOCUMENT_IMPORTS_PER_USER
    if connection.vendor != "postgresql":
        with contextlib.ExitStack() as held:
            for _ in range(count):
                held.enter_context(board_archive.document_import_slot(user_id))
            yield
        return
    other = connection.copy()
    try:
        with other.cursor() as cursor:
            for slot in range(count):
                cursor.execute(
                    "SELECT pg_try_advisory_lock(%s, %s)", [board_archive._USER_SLOT_NAMESPACE + slot, user_id],
                )
                assert cursor.fetchone()[0]
        yield
    finally:
        other.close()


class RunningImportsPerUserTests(TestCase):
    setUp = RunningImportLimitTests.setUp
    post = RunningImportLimitTests.post

    def test_an_account_with_two_running_imports_gets_429_on_every_path(self):
        with _user_slots_held(self.user.pk):
            for path in PATHS:
                with self.subTest(path=path):
                    resp = self.post(path)
                    self.assertEqual(resp.status_code, 429, resp.content)
                    self.assertEqual(resp.json()["code"], ImportErrorCode.IMPORT_BUSY)
                    self.assertEqual(resp["Retry-After"], "60")
        self.assertFalse(Board.objects.exists())

    def test_another_account_still_imports(self):
        other = User.objects.create_user(username="limit-other", password="x")
        with _user_slots_held(other.pk):
            self.assertEqual(self.post("json").status_code, 201)

    def test_every_path_gives_the_account_slot_back(self):
        for _ in range(board_archive.MAX_CONCURRENT_DOCUMENT_IMPORTS_PER_USER + 1):
            for path in PATHS:
                with self.subTest(path=path):
                    self.assertIn(self.post(path).status_code, (200, 201))
        with _user_slots_held(self.user.pk):
            pass

    def test_a_refusal_or_failure_gives_the_account_slot_back(self):
        self.client.raise_request_exception = True
        with _all_slots_held():
            for _ in range(board_archive.MAX_CONCURRENT_DOCUMENT_IMPORTS_PER_USER + 1):
                self.assertEqual(self.post("json").status_code, 429)
        for _ in range(board_archive.MAX_CONCURRENT_DOCUMENT_IMPORTS_PER_USER + 1):
            with mock.patch.object(import_export, "_plan_json_import", side_effect=MemoryError):
                with self.assertRaises(MemoryError):
                    self.post("json")
        with _user_slots_held(self.user.pk):
            pass

    def test_no_account_no_slot(self):
        with self.assertRaises(ValueError), board_archive.document_import_slot(None):
            pass


class DocumentedLimitTests(TestCase):
    def test_limits_are_the_documented_ones(self):
        """docs/api/board-import.md and the 1.3 behavior notes give these numbers."""
        self.assertEqual(board_archive.MAX_CONCURRENT_DOCUMENT_IMPORTS, 4)
        self.assertEqual(board_archive.MAX_CONCURRENT_DOCUMENT_IMPORTS_PER_USER, 2)

    def test_one_account_runs_two_and_a_site_runs_four(self):
        if connection.vendor == "postgresql":
            self.skipTest("one connection may take its own advisory lock twice")
        slot = board_archive.document_import_slot
        with slot(-1), slot(-1):
            with self.assertRaises(board_archive.ArchiveRefusal), slot(-1):
                pass
            with slot(-2), slot(-2):
                with self.assertRaises(board_archive.ArchiveRefusal), slot(-3):
                    pass


class ParsedDocumentKeysTests(TestCase):
    def test_unknown_top_level_keys_are_dropped_after_the_parse(self):
        junk = {**BOARD, "date_anchor": "2026-01-01", "padding": [[1]] * 10}
        data, error = import_export._load_json_upload(ContentFile(json.dumps(junk).encode()))
        self.assertIsNone(error)
        self.assertEqual(set(data), set(BOARD) | {"date_anchor"})

    def test_a_bundle_keeps_only_its_own_keys_at_both_levels(self):
        junk = {**BUNDLE, "padding": [1], "boards": [{**BOARD, "padding": [1]}]}
        with mock.patch.object(group_bundle, "_plan_bundle", wraps=group_bundle._plan_bundle) as plan:
            client = APIClient()
            client.force_authenticate(User.objects.create_user(username="bundle-keys", password="x"))
            cache.clear()
            resp = client.post("/api/v1/groups/import/", {"file": _upload("g.json", junk)}, format="multipart")
        self.assertEqual(resp.status_code, 201, resp.content)
        data = plan.call_args.args[0]
        self.assertEqual(set(data), set(BUNDLE))
        self.assertEqual(set(data["boards"][0]), set(BOARD))

    def test_every_key_an_export_writes_is_kept(self):
        """A key missing here would be dropped from an import without a word."""
        user = User.objects.create_user(username="keys-owner", password="x")
        board = Board.objects.create(name="Src", owner=user)
        written = {key for key, _ in import_export._json_export_sections(board, "admin", {}, [])}
        self.assertEqual(written - import_export._IMPORT_DOCUMENT_KEYS, set())
        samples = glob.glob(os.path.join(os.path.dirname(__file__), "..", "sample_boards", "*.json"))
        self.assertTrue(samples)
        for path in samples:
            with open(path, encoding="utf-8") as fh:
                doc = json.load(fh)
            if "columns" in doc:
                self.assertEqual(set(doc) - import_export._IMPORT_DOCUMENT_KEYS - {"_comment"}, set(), path)
