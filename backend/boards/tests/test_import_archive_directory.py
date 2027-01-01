"""A board archive's zip directory is sized from its end record before it is read.

The size checked is the one ``ZipFile`` uses.
"""

import hashlib
import io
import struct
import zipfile
from unittest import mock

from django.core.files.base import ContentFile
from django.test import SimpleTestCase, override_settings

from boards.import_errors import ImportErrorCode
from boards.models import Board, CardAttachment
from boards.services import board_archive

from .test_import_archive import PNG, _Base, _board_json, _png_card, _zip

#: Per-entry comments live only in the directory, so a large one stays small.
_COMMENT = b"c" * 60_000


def _large_directory(entries=40):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        for i in range(entries):
            info = zipfile.ZipInfo(f"e{i}")
            info.comment = _COMMENT
            zf.writestr(info, b"")
    return buf.getvalue()


def _end_record(count, size, offset, comment=b""):
    return struct.pack("<4s4H2LH", b"PK\x05\x06", 0, 0, count, count, size, offset, len(comment)) + comment


def _split(data):
    """``data`` without its end record, and that record's count, size and offset."""
    fields = struct.unpack("<4s4H2LH", data[-22:])
    return data[:-22], fields[4], fields[5], fields[6]


def _as_zip64(data):
    body, count, size, offset = _split(data)
    record = struct.pack("<4sQ2H2L4Q", b"PK\x06\x06", 44, 45, 45, 0, 0, count, count, size, offset)
    locator = struct.pack("<4sLQL", b"PK\x06\x07", 0, len(body), 1)
    return body + record + locator + _end_record(0xFFFF, 0xFFFFFFFF, 0xFFFFFFFF)


class ArchiveDirectorySizeTests(_Base):
    def _refused_unread(self, data, code):
        with mock.patch.object(board_archive.zipfile, "ZipFile", wraps=zipfile.ZipFile) as opened:
            resp = self.post_zip(data)
        opened.assert_not_called()
        self.refused(resp, code)

    def test_oversized_directory(self):
        self._refused_unread(_large_directory(), ImportErrorCode.ARCHIVE_TOO_MANY_ENTRIES)

    def test_zip64_oversized_directory(self):
        self._refused_unread(_as_zip64(_large_directory()), ImportErrorCode.ARCHIVE_TOO_MANY_ENTRIES)

    def test_the_size_is_checked_whatever_the_count(self):
        body, _count, size, offset = _split(_large_directory())
        self._refused_unread(body + _end_record(1, size, offset), ImportErrorCode.ARCHIVE_TOO_MANY_ENTRIES)

    def test_comment_after_the_end_record(self):
        body, count, size, offset = _split(_large_directory())
        self._refused_unread(
            body + _end_record(count, size, offset, b"n" * 65535), ImportErrorCode.ARCHIVE_TOO_MANY_ENTRIES,
        )

    def test_the_check_and_zipfile_read_the_same_record(self):
        body, count, size, offset = _split(_large_directory())
        other = _end_record(1, 0, 0)
        self._refused_unread(
            body + other + _end_record(count, size, offset), ImportErrorCode.ARCHIVE_TOO_MANY_ENTRIES,
        )
        with zipfile.ZipFile(io.BytesIO(body + _end_record(count, size, offset, other))) as zf:
            self.assertEqual(zf.infolist(), [])
        self.refused(self.post_zip(body + _end_record(count, size, offset, other)), ImportErrorCode.ARCHIVE_INVALID)

    def test_data_before_the_archive(self):
        self._refused_unread(b"x" * 500 + _large_directory(), ImportErrorCode.ARCHIVE_TOO_MANY_ENTRIES)
        resp = self.post_zip(b"x" * 500 + _zip())
        self.assertEqual(resp.status_code, 201, resp.content)

    def test_no_end_record(self):
        # An empty upload is refused by the form, so ``b""`` is in the test below.
        for data in (b"PK", _zip()[:-10], b"not a zip" * 100):
            with self.subTest(length=len(data)):
                self._refused_unread(data, ImportErrorCode.ARCHIVE_INVALID)

    def test_directory_outside_the_file(self):
        body, count, size, offset = _split(_zip())
        for bad in (_end_record(count, size, len(body) + 1), _end_record(count, len(body) + 1, 0)):
            self._refused_unread(body + bad, ImportErrorCode.ARCHIVE_INVALID)

    def test_check_without_an_archive_refuses(self):
        with self.assertRaises(board_archive.ArchiveRefusal) as caught:
            board_archive._check_directory(ContentFile(b""))
        self.assertEqual(caught.exception.code, ImportErrorCode.ARCHIVE_INVALID)

    def test_zip64_archive_within_the_limit_imports(self):
        resp = self.post_zip(_as_zip64(_zip(_board_json([_png_card()]), files=[PNG])))
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(CardAttachment.objects.count(), 1)

    def test_archive_at_the_entry_limit_imports(self):
        # board.json and manifest.json, then the exporter's longest names.
        files = [PNG] + [str(i).encode() for i in range(board_archive.ARCHIVE_MAX_ENTRIES_CEILING - 3)]
        data = _zip(_board_json([_png_card()]), files=files)
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            self.assertEqual(len(zf.infolist()), board_archive.ARCHIVE_MAX_ENTRIES_CEILING)
        resp = self.post_zip(data)
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(Board.objects.count(), 1)

    def test_bound_covers_the_exporters_names_and_follows_the_entry_limit(self):
        longest = 46 + len(f"files/{hashlib.sha256(b'').hexdigest()}")
        for limit in (1, 5000):
            with override_settings(IMPORT_ARCHIVE_MAX_ENTRIES=limit):
                self.assertGreater(board_archive.archive_max_directory_bytes(), 3 * longest * limit)
        self.assertLessEqual(board_archive.archive_max_directory_bytes(), 2 * board_archive.MiB)


class EndRecordShapeTests(SimpleTestCase):
    def test_zipfile_still_returns_the_record_the_check_reads(self):
        """``_check_directory`` reads ``zipfile``'s private end record; a new Python may change it."""
        plain = _zip()
        body, _count, size, offset = _split(plain)
        for name, data in (("zip", plain), ("zip64", _as_zip64(plain))):
            with self.subTest(name):
                hint = (
                    "zipfile._EndRecData changed in this Python version: "
                    "update _check_directory in boards/services/board_archive.py."
                )
                try:
                    record = zipfile._EndRecData(io.BytesIO(data))
                    values = tuple(record[getattr(zipfile, n)] for n in ("_ECD_SIZE", "_ECD_OFFSET"))
                    location = record[zipfile._ECD_LOCATION]
                except (AttributeError, IndexError, KeyError, TypeError) as exc:
                    self.fail(f"{hint} ({exc!r})")
                self.assertEqual(values, (size, offset), hint)
                self.assertGreaterEqual(location, len(body), hint)
        self.assertIsNone(zipfile._EndRecData(io.BytesIO(b"not a zip" * 100)), "zipfile._EndRecData changed")
