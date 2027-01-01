"""Board export and import with files, the zip archive (#2897).

Threat model on #2887 (2026-12-06) and the owner rulings of 2026-12-19: the
archive is never extracted, every limit has its own refusal and ``code``,
everything is validated before a file is written, written files are removed
when the import does not commit, and every import path rewrites unmapped
``attachment:<id>`` images to ``attachment:missing``.
"""

import hashlib
import io
import json
import shutil
import stat
import tempfile
import zipfile
from unittest import mock

from django.core.cache import cache
from django.core.files.base import ContentFile
from django.core.files.uploadedfile import SimpleUploadedFile
from unittest import skipIf

from django.db import IntegrityError, connection, transaction
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from accounts.models import User
from boards.import_errors import ImportErrorCode
from boards.models import (
    Board, BoardExportLog, BoardMembership, Card, CardAttachment, CardComment, CardReference, Column,
    ImportByteCharge, Swimlane,
)
from boards.services import board_archive
from boards.views.cards import _EXTENSIONS_BY_TYPE, _SIGNATURES_BY_TYPE

IMPORT_URL = "/api/v1/boards/import/"
PNG = b"\x89PNG\r\n\x1a\n" + b"pixels-2897" * 20
PNG_SHA = hashlib.sha256(PNG).hexdigest()


#: The start of a file of each type an upload may declare.
CONTENT_BY_TYPE = {
    **{declared: signatures[0] for declared, signatures in _SIGNATURES_BY_TYPE.items()},
    "image/webp": b"RIFF\x00\x00\x00\x00WEBP",
    "text/plain": b"text ",
    "text/csv": b"a,b\n",
}


def _board_json(cards=None):
    return {
        "schema_version": 2,
        "name": "Archive board",
        "columns": [{"name": "To Do", "position": 0}],
        "swimlanes": [{"name": "Default", "position": 0}],
        "labels": [],
        "cards": cards if cards is not None else [],
    }


def _card(**extra):
    return {"title": "Card", "column": "To Do", "swimlane": "Default", **extra}


def _zip(board=None, files=None, manifest=None, extra=None, compress=zipfile.ZIP_STORED):
    """An archive in the export format; ``extra`` adds raw ``(ZipInfo or name, bytes)`` entries."""
    files = {hashlib.sha256(b).hexdigest(): b for b in (files or [])}
    if manifest is None:
        manifest = {"format_version": 1, "files": [{"sha256": s, "size": len(b)} for s, b in files.items()]}
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compress) as zf:
        zf.writestr("board.json", json.dumps(board if board is not None else _board_json()))
        zf.writestr("manifest.json", json.dumps(manifest))
        for sha, data in files.items():
            zf.writestr(f"files/{sha}", data)
        for name, data in extra or ():
            zf.writestr(name, data)
    return buf.getvalue()


def _png_card(att_id=7, **extra):
    return _card(
        description=f"See ![shot](attachment:{att_id}) and ![gone](attachment:99)",
        attachments=[{
            "id": att_id, "filename": "shot.png", "title": "Screenshot", "description": "the bug",
            "pinned_at": "2026-12-01T10:00:00+00:00", "source": "paste", "size": len(PNG),
            "content_sha256": PNG_SHA, "uploaded_by": "alice",
        }],
        references=[{"url": "https://example.com/spec", "title": "Spec", "description": "d"}],
        comments=[{"body": f"![x](attachment:{att_id})", "body_format": "markdown", "author": "alice"}],
        **extra,
    )


class _Base(TestCase):
    def setUp(self):
        cache.clear()
        self.media = tempfile.mkdtemp(prefix="wt2897-")
        self.addCleanup(shutil.rmtree, self.media, ignore_errors=True)
        media = override_settings(MEDIA_ROOT=self.media)
        media.enable()
        self.addCleanup(media.disable)
        self.user = User.objects.create_user(username="importer", password="pass")
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def post_zip(self, data, name="board.zip"):
        upload = SimpleUploadedFile(name, data, content_type="application/zip")
        return self.client.post(IMPORT_URL, {"file": upload}, format="multipart")

    def stored_files(self):
        import os
        return [f for _, _, fs in os.walk(self.media) for f in fs]

    def refused(self, resp, code, status_code=400):
        self.assertEqual(resp.status_code, status_code, resp.content)
        self.assertEqual(resp.json()["code"], code, resp.json())
        self.assertIn(code, ImportErrorCode.ALL)
        self.assertFalse(Board.objects.exists())
        self.assertEqual(self.stored_files(), [])


class ArchiveImportTests(_Base):
    def test_archive_import_keeps_files_references_and_inline_images(self):
        resp = self.post_zip(_zip(_board_json([_png_card()]), files=[PNG]))
        self.assertEqual(resp.status_code, 201, resp.content)
        summary = resp.json()["import_summary"]
        self.assertEqual(
            summary["files"],
            {"imported": 1, "skipped": 0, "unsupported": 0, "bytes": len(PNG), "references_skipped": 0},
        )
        card = Card.objects.get()
        att = CardAttachment.objects.get(card=card)
        with att.file.open("rb") as fh:
            self.assertEqual(fh.read(), PNG)
        self.assertEqual((att.filename, att.title, att.description, att.source), ("shot.png", "Screenshot", "the bug", "paste"))
        self.assertIsNotNone(att.pinned_at)
        self.assertEqual(att.content_sha256, PNG_SHA)
        # Invariant 5: the importer owns the row; the file's name is text only.
        self.assertEqual(att.uploaded_by, self.user)
        self.assertEqual(att.imported_from_username, "alice")
        # Never a member name as a storage path.
        self.assertNotIn(PNG_SHA, att.file.name)
        self.assertEqual(card.description, f"See ![shot](attachment:{att.pk}) and ![gone](attachment:missing)")
        self.assertEqual(CardComment.objects.get().body, f"![x](attachment:{att.pk})")
        ref = CardReference.objects.get(card=card)
        self.assertEqual((ref.url, ref.title, ref.created_by), ("https://example.com/spec", "Spec", self.user))
        self.assertEqual(ImportByteCharge.objects.get().bytes, len(PNG))

    def test_same_file_twice_is_stored_once(self):
        cards = [_png_card(att_id=1), _png_card(att_id=2)]
        resp = self.post_zip(_zip(_board_json(cards), files=[PNG]))
        self.assertEqual(resp.status_code, 201, resp.content)
        names = set(CardAttachment.objects.values_list("file", flat=True))
        self.assertEqual(len(names), 1)
        self.assertEqual(len(self.stored_files()), 1)

    def test_file_missing_from_archive_is_skipped(self):
        card = _png_card()
        card["attachments"][0]["content_sha256"] = "a" * 64
        resp = self.post_zip(_zip(_board_json([card]), files=[]))
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(resp.json()["import_summary"]["files"]["skipped"], 1)
        self.assertIn("attachment:missing", Card.objects.get().description)

    def test_round_trip_through_export(self):
        board = Board.objects.create(name="Src", owner=self.user)
        BoardMembership.objects.create(board=board, user=self.user, role=BoardMembership.Role.ADMIN)
        col = Column.objects.create(board=board, name="To Do", position=0)
        lane = Swimlane.objects.create(board=board, name="Default", position=0)
        card = Card.objects.create(board=board, column=col, swimlane=lane, title="C", created_by=self.user)
        att = CardAttachment.objects.create(
            card=card, file=ContentFile(PNG, name="a.png"), filename="a.png", size=len(PNG),
            uploaded_by=self.user, title="T",
        )
        card.description = f"![i](attachment:{att.pk})"
        card.save()
        CardReference.objects.create(card=card, url="https://example.com/", title="Ex", created_by=self.user)
        resp = self.client.get(f"/api/v1/boards/{board.pk}/export/?format=zip")
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp["Content-Type"], "application/zip")
        self.assertEqual(resp["X-Accel-Buffering"], "no")
        data = b"".join(resp.streaming_content)
        log = BoardExportLog.objects.get()
        self.assertEqual((log.export_format, log.files_included, log.file_count, log.file_bytes), ("zip", True, 1, len(PNG)))
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            self.assertEqual(sorted(zf.namelist()), sorted(["board.json", "manifest.json", f"files/{PNG_SHA}"]))
            exported = json.loads(zf.read("board.json"))
        self.assertEqual(exported["schema_version"], 2)
        self.assertEqual(exported["cards"][0]["attachments"][0]["content_sha256"], PNG_SHA)
        resp = self.post_zip(data)
        self.assertEqual(resp.status_code, 201, resp.content)
        new = Card.objects.exclude(board=board).get()
        new_att = CardAttachment.objects.get(card=new)
        self.assertEqual(new_att.title, "T")
        self.assertEqual(new.description, f"![i](attachment:{new_att.pk})")
        self.assertEqual(CardReference.objects.filter(card=new).count(), 1)

    def test_unguessable_type_files_are_skipped_not_refused(self):
        # A name with no extension or an unknown one stands for no allowed
        # type. Skip that file, import the rest.
        def att(i, name, sha):
            return {"id": i, "filename": name, "size": 1, "content_sha256": sha, "uploaded_by": "alice"}
        odd1, odd2 = b"plain-text-2897-a", b"plain-text-2897-b"
        s1, s2 = hashlib.sha256(odd1).hexdigest(), hashlib.sha256(odd2).hexdigest()
        card = _card(
            description="![a](attachment:1) ![b](attachment:2) ![c](attachment:3)",
            attachments=[att(1, "README", s1), att(2, "notes.md", s2), att(3, "shot.png", PNG_SHA)],
        )
        resp = self.post_zip(_zip(_board_json([card]), files=[odd1, odd2, PNG]))
        self.assertEqual(resp.status_code, 201, resp.content)
        files = resp.json()["import_summary"]["files"]
        # Counted apart from files the export did not carry: the notice says
        # which, because the fix for each differs.
        self.assertEqual((files["skipped"], files["unsupported"], files["imported"]), (0, 2, 1))
        imported = Card.objects.get()
        stored = CardAttachment.objects.get(card=imported)
        self.assertEqual(CardAttachment.objects.count(), 1)
        self.assertEqual(
            imported.description,
            f"![a](attachment:missing) ![b](attachment:missing) ![c](attachment:{stored.pk})",
        )

    def test_every_allowed_extension_round_trips_on_any_host(self):
        board = Board.objects.create(name="Src", owner=self.user)
        BoardMembership.objects.create(board=board, user=self.user, role=BoardMembership.Role.ADMIN)
        col = Column.objects.create(board=board, name="To Do", position=0)
        lane = Swimlane.objects.create(board=board, name="Default", position=0)
        card = Card.objects.create(board=board, column=col, swimlane=lane, title="C", created_by=self.user)
        names = []
        for declared_type, extensions in _EXTENSIONS_BY_TYPE.items():
            for extension in extensions:
                for name in (f"file{extension}", f"FILE{extension.upper()}"):
                    data = CONTENT_BY_TYPE[declared_type] + name.encode()
                    CardAttachment.objects.create(
                        card=card, file=ContentFile(data, name=name), filename=name, size=len(data),
                        uploaded_by=self.user,
                    )
                    names.append(name)
        # The host's own type table is not consulted.
        with mock.patch("mimetypes.guess_type", return_value=(None, None)):
            resp = self.client.get(f"/api/v1/boards/{board.pk}/export/?format=zip")
            self.assertEqual(resp.status_code, 200)
            resp = self.post_zip(b"".join(resp.streaming_content))
        self.assertEqual(resp.status_code, 201, resp.content)
        files = resp.json()["import_summary"]["files"]
        self.assertEqual((files["imported"], files["skipped"], files["unsupported"]), (len(names), 0, 0))
        imported = CardAttachment.objects.exclude(card=card)
        self.assertEqual(sorted(imported.values_list("filename", flat=True)), sorted(names))

    def test_a_name_an_upload_would_refuse_is_not_imported(self):
        data = b"plain text 3624"
        sha = hashlib.sha256(data).hexdigest()
        names = ("run.bat", "main.c", "shot.png.gz", "txt", "trailing.")
        card = _card(attachments=[
            {"id": i, "filename": name, "size": len(data), "content_sha256": sha, "uploaded_by": "alice"}
            for i, name in enumerate(names)
        ])
        # Even where the host's type table would call them plain text.
        with mock.patch("mimetypes.guess_type", return_value=("text/plain", None)):
            resp = self.post_zip(_zip(_board_json([card]), files=[data]))
        self.assertEqual(resp.status_code, 201, resp.content)
        files = resp.json()["import_summary"]["files"]
        self.assertEqual((files["imported"], files["unsupported"]), (0, len(names)))
        self.assertFalse(CardAttachment.objects.exists())

    def test_plain_json_export_carries_details_and_json_import_skips_files(self):
        card = _png_card()
        upload = SimpleUploadedFile("b.json", json.dumps(_board_json([card])).encode(), content_type="application/json")
        resp = self.client.post(IMPORT_URL, {"file": upload}, format="multipart")
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(resp.json()["import_summary"]["files"]["skipped"], 1)
        imported = Card.objects.get()
        self.assertEqual(imported.description, "See ![shot](attachment:missing) and ![gone](attachment:missing)")
        self.assertEqual(CardComment.objects.get().body, "![x](attachment:missing)")
        self.assertFalse(CardAttachment.objects.exists())
        self.assertEqual(CardReference.objects.count(), 1)

    def test_release_12_shape_without_new_keys_still_imports(self):
        upload = SimpleUploadedFile("b.json", json.dumps(_board_json([_card()])).encode(), content_type="application/json")
        resp = self.client.post(IMPORT_URL, {"file": upload}, format="multipart")
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertNotIn("files", resp.json()["import_summary"])

    def test_bad_reference_url_is_skipped_not_stored(self):
        card = _card(references=[{"url": "javascript:alert(1)", "title": "x"}])
        upload = SimpleUploadedFile("b.json", json.dumps(_board_json([card])).encode(), content_type="application/json")
        resp = self.client.post(IMPORT_URL, {"file": upload}, format="multipart")
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(resp.json()["import_summary"]["files"]["references_skipped"], 1)
        self.assertFalse(CardReference.objects.exists())

    def test_malformed_attachment_entry_is_refused(self):
        card = _card(attachments=[{"content_sha256": "NOT-HEX"}])
        upload = SimpleUploadedFile("b.json", json.dumps(_board_json([card])).encode(), content_type="application/json")
        resp = self.client.post(IMPORT_URL, {"file": upload}, format="multipart")
        self.assertEqual(resp.status_code, 400)
        self.assertIn("content_sha256", resp.json()["detail"])


class ArchiveLimitRefusalTests(_Base):
    """One refusal test per ruled limit, each with its own code."""

    @override_settings(IMPORT_ARCHIVE_MAX_BYTES=100)
    def test_archive_size(self):
        self.refused(self.post_zip(_zip(files=[PNG])), ImportErrorCode.ARCHIVE_TOO_LARGE)

    @override_settings(IMPORT_ARCHIVE_MAX_BYTES=10 * 1024**3, IMPORT_ARCHIVE_MAX_ENTRIES=10**6)
    def test_env_cannot_raise_the_ceilings(self):
        self.assertEqual(board_archive.archive_max_bytes(), 256 * 1024 * 1024)
        self.assertEqual(board_archive.archive_max_entries(), 5000)

    def test_absent_setting_is_the_ceiling(self):
        with override_settings():
            from django.conf import settings
            del settings.IMPORT_ARCHIVE_MAX_BYTES
            self.assertEqual(board_archive.archive_max_bytes(), board_archive.ARCHIVE_MAX_BYTES_CEILING)

    @override_settings(IMPORT_ARCHIVE_MAX_ENTRIES=3)
    def test_entry_count(self):
        self.refused(self.post_zip(_zip(files=[PNG, b"two"])), ImportErrorCode.ARCHIVE_TOO_MANY_ENTRIES)

    @override_settings(MAX_UPLOAD_SIZE=50)
    def test_per_file_size(self):
        self.refused(self.post_zip(_zip(files=[PNG])), ImportErrorCode.ARCHIVE_FILE_TOO_LARGE)

    def test_total_uncompressed(self):
        with mock.patch.object(board_archive, "ARCHIVE_MAX_UNCOMPRESSED_BYTES", 300):
            self.refused(self.post_zip(_zip(files=[PNG, PNG + b"x"])), ImportErrorCode.ARCHIVE_UNCOMPRESSED_TOO_LARGE)

    def test_compression_ratio(self):
        zeros = b"\0" * 200_000
        self.refused(
            self.post_zip(_zip(files=[zeros], compress=zipfile.ZIP_DEFLATED)), ImportErrorCode.ARCHIVE_COMPRESSION_RATIO,
        )

    def test_board_json_size(self):
        with mock.patch.object(board_archive, "ARCHIVE_BOARD_JSON_MAX_BYTES", 20):
            self.refused(self.post_zip(_zip()), ImportErrorCode.ARCHIVE_BOARD_JSON_TOO_LARGE)

    # PostgreSQL session advisory locks are re-entrant in one session, so this
    # test (both slots on its own connection) cannot refuse there;
    # ImportSlotAcrossConnectionsTests covers PostgreSQL across connections.
    @skipIf(connection.vendor == "postgresql", "re-entrant session locks; see ImportSlotAcrossConnectionsTests")
    def test_concurrent_imports(self):
        with board_archive.archive_import_slot(), board_archive.archive_import_slot():
            resp = self.post_zip(_zip())
        self.refused(resp, ImportErrorCode.IMPORT_BUSY, status_code=429)
        self.assertEqual(resp["Retry-After"], "60")
        # Slots are released: the next import runs.
        self.assertEqual(self.post_zip(_zip()).status_code, 201)

    @override_settings(IMPORT_USER_DAILY_BYTES=len(PNG) + 10)
    def test_daily_allowance(self):
        self.assertEqual(self.post_zip(_zip(_board_json([_png_card()]), files=[PNG])).status_code, 201)
        Board.objects.all().delete()
        shutil.rmtree(self.media, ignore_errors=True)
        resp = self.post_zip(_zip(_board_json([_png_card()]), files=[PNG]))
        self.refused(resp, ImportErrorCode.IMPORT_DAILY_LIMIT)

    @override_settings(IMPORT_USER_DAILY_BYTES=0)
    def test_daily_allowance_off(self):
        self.assertEqual(self.post_zip(_zip(_board_json([_png_card()]), files=[PNG])).status_code, 201)
        self.assertFalse(ImportByteCharge.objects.exists())

    def test_daily_allowance_refuses_absent_user(self):
        with transaction.atomic(), self.assertRaises(ValueError):
            board_archive.charge_daily_allowance(None, 1)


class ArchiveEntryRefusalTests(_Base):
    def test_not_a_zip(self):
        self.refused(self.post_zip(b"not a zip"), ImportErrorCode.ARCHIVE_INVALID)

    def test_missing_manifest(self):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as zf:
            zf.writestr("board.json", "{}")
        self.refused(self.post_zip(buf.getvalue()), ImportErrorCode.ARCHIVE_INVALID)

    def test_symlink(self):
        link = zipfile.ZipInfo("files/" + "b" * 64)
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        self.refused(self.post_zip(_zip(extra=[(link, "/etc/passwd")])), ImportErrorCode.ARCHIVE_UNSAFE_ENTRY)

    def test_encrypted(self):
        data = bytearray(_zip(files=[PNG]))
        # Set the "encrypted" flag bit on every local and central header.
        for sig, off in ((b"PK\x03\x04", 6), (b"PK\x01\x02", 8)):
            i = data.find(sig)
            while i != -1:
                data[i + off] |= 0x1
                i = data.find(sig, i + 4)
        self.refused(self.post_zip(bytes(data)), ImportErrorCode.ARCHIVE_UNSAFE_ENTRY)

    def test_duplicate_entry(self):
        with self.assertWarns(UserWarning):  # zipfile warns on a duplicate name
            data = _zip(extra=[("board.json", "{}")])
        self.refused(self.post_zip(data), ImportErrorCode.ARCHIVE_UNSAFE_ENTRY)

    def test_unexpected_entry(self):
        self.refused(self.post_zip(_zip(extra=[("../evil.sh", "x")])), ImportErrorCode.ARCHIVE_UNSAFE_ENTRY)

    def test_directory_entry(self):
        self.refused(self.post_zip(_zip(extra=[("files/", "")])), ImportErrorCode.ARCHIVE_UNSAFE_ENTRY)

    def test_file_not_in_manifest(self):
        data = _zip(files=[PNG], manifest={"format_version": 1, "files": []})
        self.refused(self.post_zip(data), ImportErrorCode.ARCHIVE_UNSAFE_ENTRY)

    def test_manifest_lists_absent_file(self):
        data = _zip(manifest={"format_version": 1, "files": [{"sha256": "c" * 64, "size": 1}]})
        self.refused(self.post_zip(data), ImportErrorCode.ARCHIVE_INVALID)

    def test_newer_format_version(self):
        self.refused(self.post_zip(_zip(manifest={"format_version": 2, "files": []})), ImportErrorCode.ARCHIVE_INVALID)

    def test_checksum_mismatch(self):
        sha = "d" * 64
        data = _zip(manifest={"format_version": 1, "files": [{"sha256": sha, "size": 3}]}, extra=[(f"files/{sha}", "abc")])
        self.refused(self.post_zip(data), ImportErrorCode.ARCHIVE_CHECKSUM_MISMATCH)

    def test_file_failing_the_upload_type_check(self):
        fake = b"MZ-not-a-png-2897"
        card = _png_card()
        card["attachments"][0]["content_sha256"] = hashlib.sha256(fake).hexdigest()
        self.refused(self.post_zip(_zip(_board_json([card]), files=[fake])), ImportErrorCode.ARCHIVE_FILE_REFUSED)

    @override_settings(ATTACHMENT_MAX_PER_CARD=1)
    def test_per_card_quota(self):
        card = _png_card()
        card["attachments"].append({**card["attachments"][0], "id": 8})
        self.refused(self.post_zip(_zip(_board_json([card]), files=[PNG])), ImportErrorCode.ARCHIVE_FILE_REFUSED)

    @override_settings(ATTACHMENT_MAX_BYTES_PER_INSTANCE=10)
    def test_instance_storage_budget(self):
        resp = self.post_zip(_zip(_board_json([_png_card()]), files=[PNG]))
        self.refused(resp, ImportErrorCode.INSTANCE_STORAGE_QUOTA_EXCEEDED)

    @override_settings(ATTACHMENT_MAX_BYTES_PER_BOARD=10)
    def test_board_storage_budget(self):
        resp = self.post_zip(_zip(_board_json([_png_card()]), files=[PNG]))
        self.refused(resp, ImportErrorCode.BOARD_STORAGE_QUOTA_EXCEEDED)

    def _shared_file_zip(self):
        cards = [_png_card(), _png_card(att_id=8), _png_card(att_id=9)]
        for i, card in enumerate(cards):
            card["title"] = f"Card {i}"
        return _zip(_board_json(cards), files=[PNG])

    def test_a_file_on_many_cards_is_charged_to_the_budgets_per_card(self):
        """#3464: the import check counts what the later per-row sums count."""
        for setting, code in (
            ("ATTACHMENT_MAX_BYTES_PER_BOARD", ImportErrorCode.BOARD_STORAGE_QUOTA_EXCEEDED),
            ("ATTACHMENT_MAX_BYTES_PER_INSTANCE", ImportErrorCode.INSTANCE_STORAGE_QUOTA_EXCEEDED),
        ):
            with self.subTest(setting), override_settings(**{setting: 3 * len(PNG) - 1}):
                self.refused(self.post_zip(self._shared_file_zip()), code)

    def test_a_shared_file_that_fits_per_card_is_stored_once(self):
        total = 3 * len(PNG)
        with override_settings(ATTACHMENT_MAX_BYTES_PER_BOARD=total, ATTACHMENT_MAX_BYTES_PER_INSTANCE=total):
            resp = self.post_zip(self._shared_file_zip())
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(sum(CardAttachment.objects.values_list("size", flat=True)), total)
        self.assertEqual(len(self.stored_files()), 1)
        # The daily allowance and the summary still count bytes written.
        self.assertEqual(resp.json()["import_summary"]["files"]["bytes"], len(PNG))
        self.assertEqual(ImportByteCharge.objects.get().bytes, len(PNG))

    def test_written_files_removed_when_the_import_fails(self):
        real = CardAttachment.objects.bulk_create

        def fail(*args, **kwargs):
            real(*args, **kwargs)
            raise IntegrityError("boom")

        with mock.patch.object(CardAttachment.objects, "bulk_create", side_effect=fail):
            resp = self.post_zip(_zip(_board_json([_png_card()]), files=[PNG]))
        self.assertEqual(resp.status_code, 400, resp.content)
        self.assertFalse(Board.objects.exists())
        self.assertEqual(self.stored_files(), [])


class ExportWithFilesTests(_Base):
    def setUp(self):
        super().setUp()
        self.board = Board.objects.create(name="Src", owner=self.user)
        BoardMembership.objects.create(board=self.board, user=self.user, role=BoardMembership.Role.ADMIN)
        col = Column.objects.create(board=self.board, name="To Do", position=0)
        lane = Swimlane.objects.create(board=self.board, name="Default", position=0)
        card = Card.objects.create(board=self.board, column=col, swimlane=lane, title="C", created_by=self.user)
        CardAttachment.objects.create(
            card=card, file=ContentFile(PNG, name="a.png"), filename="a.png", size=len(PNG), uploaded_by=self.user,
        )

    def test_over_cap_fails_clearly_and_logs_nothing(self):
        with mock.patch.object(board_archive, "export_files_max_bytes", return_value=10):
            resp = self.client.get(f"/api/v1/boards/{self.board.pk}/export/?format=zip")
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(resp.json()["code"], "export_too_large")
        self.assertFalse(BoardExportLog.objects.exists())

    @override_settings(DEMO_MODE=True)
    def test_demo_refuses_export_with_files(self):
        resp = self.client.get(f"/api/v1/boards/{self.board.pk}/export/?format=zip")
        self.assertEqual(resp.status_code, 403)
        self.assertEqual(resp.json()["code"], "export_files_demo")

    def test_json_export_logs_no_files(self):
        resp = self.client.get(f"/api/v1/boards/{self.board.pk}/export/?format=json")
        self.assertEqual(resp.status_code, 200)
        card = json.loads(resp.content)["cards"][0]
        self.assertEqual(card["attachments"][0]["filename"], "a.png")
        self.assertEqual(card["references"], [])
        self.assertFalse(BoardExportLog.objects.get().files_included)

    def test_export_with_files_has_its_own_throttle_scope(self):
        from boards.views.import_export import BoardExportFilesThrottle
        from django.conf import settings
        self.assertEqual(BoardExportFilesThrottle.scope, "board_export_files")
        self.assertIn("board_export_files", settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"])
        # Behavior: one zip export per hour, JSON exports unaffected.
        rates = {**settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"], "board_export_files": "1/hour"}
        cache.clear()
        with mock.patch.object(BoardExportFilesThrottle, "THROTTLE_RATES", rates):
            url = f"/api/v1/boards/{self.board.pk}/export/"
            self.assertEqual(self.client.get(url, {"format": "zip"}).status_code, 200)
            self.assertEqual(self.client.get(url, {"format": "zip"}).status_code, 429)
            self.assertEqual(self.client.get(url, {"format": "json"}).status_code, 200)

    def test_export_cap_counts_zip_overhead(self):
        from boards.views.import_export import _zip_overhead
        url = f"/api/v1/boards/{self.board.pk}/export/?format=zip"
        est = self.client.get(url + "&estimate=true").json()
        self.assertEqual(est["file_bytes"], len(PNG) + _zip_overhead(1))
        board_json = len(json.dumps(self.client.get(url.replace("zip", "json")).json()))
        # Payload alone fits; payload plus overhead does not.
        cap = len(PNG) + board_json + 100
        self.assertLess(cap, len(PNG) + board_json + _zip_overhead(1))
        with mock.patch.object(board_archive, "export_files_max_bytes", return_value=cap):
            resp = self.client.get(url)
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(resp.json()["code"], "export_too_large")


class ExportEstimateTests(ExportWithFilesTests):
    def test_estimate_counts_files_and_logs_nothing(self):
        resp = self.client.get(f"/api/v1/boards/{self.board.pk}/export/?format=zip&estimate=true")
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(resp.json(), {
            "file_count": 1, "file_bytes": len(PNG) + 256 * 3 + 22, "max_bytes": board_archive.export_files_max_bytes(),
            "links_left_out": 0, "can_export_group": None,
        })
        self.assertFalse(BoardExportLog.objects.exists())

    def test_estimate_keeps_the_export_gate(self):
        outsider = User.objects.create_user(username="outsider-2897", password="pass")
        self.client.force_authenticate(outsider)
        resp = self.client.get(f"/api/v1/boards/{self.board.pk}/export/?format=zip&estimate=true")
        self.assertIn(resp.status_code, (403, 404))


class SpoolMemoryBudgetTests(TestCase):
    """GAP from the #2897 audit: one import's verified files share one in-memory budget."""

    def test_files_past_the_total_budget_roll_to_disk(self):
        blobs = [bytes([i]) * 40 + b"-2897" for i in range(6)]
        upload = SimpleUploadedFile("b.zip", _zip(_board_json([]), files=blobs), content_type="application/zip")
        archive = board_archive.ImportArchive(upload)
        self.addCleanup(archive.close)
        with mock.patch.object(board_archive, "_SPOOL_MEMORY_BYTES", 64), \
                mock.patch.object(board_archive, "_SPOOL_MEMORY_TOTAL_BYTES", 100):
            archive.validate()
        self.assertEqual(len(archive.files), 6)
        in_memory = [size for size, spool in archive.files.values() if not spool._rolled]
        on_disk = [size for size, spool in archive.files.values() if spool._rolled]
        # 45-byte files: two fit in 100 bytes; the third would pass it.
        self.assertEqual(len(in_memory), 2)
        self.assertLessEqual(sum(in_memory), 100)
        self.assertEqual(len(on_disk), 4)
        # Rolled spools still hold the verified bytes.
        for size, spool in archive.files.values():
            self.assertEqual(len(spool.read()), size)
            spool.seek(0)
        self.assertLessEqual(archive._in_memory, 100)


class ExportMissingStoredFileTests(_Base):
    """GAP from the #2897 audit: a stored file that is gone never breaks the export."""

    def setUp(self):
        super().setUp()
        self.board = Board.objects.create(name="Src", owner=self.user)
        BoardMembership.objects.create(board=self.board, user=self.user, role=BoardMembership.Role.ADMIN)
        col = Column.objects.create(board=self.board, name="To Do", position=0)
        lane = Swimlane.objects.create(board=self.board, name="Default", position=0)
        self.card = Card.objects.create(board=self.board, column=col, swimlane=lane, title="C", created_by=self.user)
        self.url = f"/api/v1/boards/{self.board.pk}/export/?format=zip"

    def _attach(self, name, data, sha):
        return CardAttachment.objects.create(
            card=self.card, file=ContentFile(data, name=name), filename=name, size=len(data),
            uploaded_by=self.user, content_sha256=sha,
        )

    def _export(self):
        resp = self.client.get(self.url)
        self.assertEqual(resp.status_code, 200)
        return zipfile.ZipFile(io.BytesIO(b"".join(resp.streaming_content)))

    def _assert_only_png_carried(self, zf):
        self.assertEqual(sorted(zf.namelist()), ["board.json", "files/" + PNG_SHA, "manifest.json"])
        log = BoardExportLog.objects.get()
        self.assertEqual((log.file_count, log.file_bytes), (1, len(PNG)))
        listed = json.loads(zf.read("board.json"))["cards"][0]["attachments"]
        self.assertEqual(len(listed), 2)  # the missing one is listed, not carried

    def test_missing_file_with_a_hash_is_listed_not_carried(self):
        self._attach("a.png", PNG, PNG_SHA)
        gone = self._attach("b.png", b"gone-2897", hashlib.sha256(b"gone-2897").hexdigest())
        gone.file.storage.delete(gone.file.name)
        self._assert_only_png_carried(self._export())

    def test_missing_file_of_an_old_row_without_a_hash_is_not_a_500(self):
        self._attach("a.png", PNG, PNG_SHA)
        old = self._attach("b.png", b"old-2897", "")
        old.file.storage.delete(old.file.name)
        zf = self._export()
        self._assert_only_png_carried(zf)
        listed = json.loads(zf.read("board.json"))["cards"][0]["attachments"]
        # No hash could be computed, so the import counts it as not carried.
        self.assertEqual(sorted(a["content_sha256"] for a in listed), ["", PNG_SHA])

    def test_estimate_counts_a_file_attached_twice_once(self):
        self._attach("a.png", PNG, PNG_SHA)
        self._attach("copy.png", PNG, PNG_SHA)
        from boards.views.import_export import _zip_overhead
        est = self.client.get(self.url + "&estimate=true").json()
        self.assertEqual((est["file_count"], est["file_bytes"]), (1, len(PNG) + _zip_overhead(1)))
        self.assertEqual(len(self._export().namelist()), 3)


class ExportWithFilesAsgiTests(_Base):
    """BLOCKER from the #2897 audit: under ASGI (daphne in production) the zip is streamed."""

    def setUp(self):
        super().setUp()
        from django.test import AsyncClient
        self.board = Board.objects.create(name="Src", owner=self.user)
        BoardMembership.objects.create(board=self.board, user=self.user, role=BoardMembership.Role.ADMIN)
        col = Column.objects.create(board=self.board, name="To Do", position=0)
        lane = Swimlane.objects.create(board=self.board, name="Default", position=0)
        card = Card.objects.create(board=self.board, column=col, swimlane=lane, title="C", created_by=self.user)
        CardAttachment.objects.create(
            card=card, file=ContentFile(PNG, name="a.png"), filename="a.png", size=len(PNG), uploaded_by=self.user,
        )
        self.url = f"/api/v1/boards/{self.board.pk}/export/?format=zip"
        self.async_client = AsyncClient()
        self.async_client.force_login(self.user)

    def _read(self):
        import asyncio
        from asgiref.sync import async_to_sync

        async def read():
            response = await self.async_client.get(self.url)
            self.assertEqual(response.status_code, 200)
            self.assertTrue(response.is_async)
            parts = []
            try:
                async for part in response.streaming_content:
                    parts.append(part)
            except asyncio.CancelledError:
                return parts, True
            return parts, False

        cache.clear()
        return async_to_sync(read)()

    def test_asgi_response_is_pulled_a_piece_at_a_time(self):
        pulled = []
        real = board_archive.iter_board_archive

        def counting(board_json, files):
            for piece in real(board_json, files):
                pulled.append(len(piece))
                yield piece

        with mock.patch.object(board_archive, "iter_board_archive", counting):
            parts, cancelled = self._read()
        self.assertFalse(cancelled)
        self.assertGreater(len(parts), 1)
        self.assertEqual([len(p) for p in parts], pulled)
        self.assertTrue(all(isinstance(p, bytes) for p in parts))
        zf = zipfile.ZipFile(io.BytesIO(b"".join(parts)))
        self.assertEqual(zf.read("files/" + PNG_SHA), PNG)

    def test_failure_after_the_first_piece_cancels_instead_of_finishing(self):
        def failing(board_json, files):
            yield b"PK-2897"
            raise OSError("storage gone")

        with mock.patch.object(board_archive, "iter_board_archive", failing), \
                self.assertLogs("boards.views.import_export", "ERROR") as logs:
            parts, cancelled = self._read()
        self.assertTrue(cancelled, "a truncated archive must not end normally")
        self.assertEqual(parts, [b"PK-2897"])
        self.assertIn(f"Export with files of board {self.board.pk} failed", logs.output[0])
        self.assertEqual(BoardExportLog.objects.get().export_format, "zip")
