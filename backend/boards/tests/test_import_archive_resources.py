"""What one archive import holds open, and what a full or exhausted server answers."""

import errno
import os
import tempfile
from unittest import mock

from django.core.files.uploadedfile import SimpleUploadedFile

from boards.import_errors import ImportErrorCode
from boards.services import board_archive
from boards.tests.test_import_archive import _Base, _board_json, _zip


def _open_handles():
    return len(os.listdir("/dev/fd"))


def _blobs(count):
    return [f"file-{i}.5".encode() * 10 for i in range(count)]


def _upload(blobs):
    return SimpleUploadedFile("b.zip", _zip(_board_json([]), files=blobs), content_type="application/zip")


class ArchiveOpenFileTests(_Base):
    def test_verified_files_share_one_temporary_file(self):
        blobs = _blobs(60)
        archive = board_archive.ImportArchive(_upload(blobs))
        self.addCleanup(archive.close)
        with mock.patch.object(board_archive, "_SPOOL_MEMORY_TOTAL_BYTES", 100):
            before = _open_handles()
            archive.validate()
            derived = archive.add(b"derived-1.5" * 20)
        self.assertLessEqual(_open_handles() - before, 2)
        # Each file still reads back as exactly its own bytes, in any order.
        for data in reversed(blobs):
            sha = board_archive.hashlib.sha256(data).hexdigest()
            self.assertEqual(archive.file_size(sha), len(data))
            self.assertEqual(archive.open_file(sha, "text/plain").read(), data)
        opened = archive.open_file(derived, "text/plain")
        self.assertEqual(opened.size, 220)
        self.assertEqual(b"".join(opened.chunks(7)), b"derived-1.5" * 20)
        name = archive.store(derived)
        self.assertEqual(board_archive.default_storage.open(name).read(), b"derived-1.5" * 20)

    def test_temporary_file_errors_are_a_refusal(self):
        for number in (errno.EMFILE, errno.ENOSPC):
            with self.subTest(errno=errno.errorcode[number]):
                error = OSError(number, os.strerror(number))
                with mock.patch.object(tempfile, "SpooledTemporaryFile", side_effect=error):
                    resp = self.post_zip(_zip(_board_json([]), files=_blobs(2)))
                self.refused(resp, ImportErrorCode.IMPORT_STORAGE_UNAVAILABLE, status_code=503)
                self.assertEqual(resp["Retry-After"], "60")

    def test_disk_full_while_writing_is_a_refusal(self):
        error = OSError(errno.ENOSPC, os.strerror(errno.ENOSPC))
        with mock.patch.object(tempfile.SpooledTemporaryFile, "write", side_effect=error):
            archive = board_archive.ImportArchive(_upload(_blobs(1)))
            self.addCleanup(archive.close)
            with self.assertRaises(board_archive.ArchiveRefusal) as ctx:
                archive.validate()
            with self.assertRaises(board_archive.ArchiveRefusal):
                archive.add(b"more")
        self.assertEqual(ctx.exception.status, 503)
