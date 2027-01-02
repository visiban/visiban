"""Attachments in an S3-compatible bucket (#1466, ADR 0035).

The bucket is moto's in-process S3, which does not check signatures or
permissions. The failures are a local HTTP server that answers like a broken
or refusing store. Neither proves anything about a real provider.
"""

import contextlib
import datetime
import http.server
import io
import logging
import tempfile
import threading
import time
import zipfile
from unittest import mock

import boto3
from django.core.exceptions import SuspiciousFileOperation
from django.core.files.base import ContentFile
from django.core.files.storage import FileSystemStorage, default_storage
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command
from django.core.management.base import CommandError
from django.http import Http404
from django.test import SimpleTestCase, TestCase, override_settings
from moto import mock_aws
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import Board, BoardExportLog, BoardMembership, Card, CardAttachment, Column, Swimlane
from boards.services import board_archive
from boards.views.media import ServeMediaView
from visiban import media_storage
from visiban.media_storage import MediaStorageUnavailable, S3MediaStorage

BUCKET = "sentinel-bucket-1466"
ACCESS_KEY = "sentinel-access-1466"
SECRET_KEY = "sentinel-secret-1466"
NAME = "attachments/2027/01/report"
PNG = b"\x89PNG\r\n\x1a\n" + b"pixels-1466" * 20

S3_SETTINGS = {
    "MEDIA_STORAGE": "s3",
    "MEDIA_S3_BUCKET": BUCKET,
    "MEDIA_S3_REGION": "us-east-1",
    "MEDIA_S3_ENDPOINT_URL": "",
    "MEDIA_S3_ACCESS_KEY_ID": ACCESS_KEY,
    "MEDIA_S3_SECRET_ACCESS_KEY": SECRET_KEY,
    "STORAGES": {
        "default": {"BACKEND": "visiban.media_storage.S3MediaStorage"},
        "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
    },
}


class _S3Mixin:
    """Settings for the bucket, and moto behind them."""

    extra_settings = {}

    def setUp(self):
        super().setUp()
        aws = mock_aws()
        aws.start()
        self.addCleanup(aws.stop)
        override = override_settings(**{**S3_SETTINGS, **self.extra_settings})
        override.enable()
        self.addCleanup(override.disable)
        self.s3 = boto3.client(
            "s3", region_name="us-east-1", aws_access_key_id="testing", aws_secret_access_key="testing",
        )
        self.s3.create_bucket(Bucket=BUCKET)

    def keys(self):
        pages = self.s3.get_paginator("list_objects_v2").paginate(Bucket=BUCKET)
        return [o["Key"] for page in pages for o in page.get("Contents", [])]


class S3MediaStorageTests(_S3Mixin, SimpleTestCase):
    def setUp(self):
        super().setUp()
        self.storage = S3MediaStorage()

    def test_save_open_size_exists_delete(self):
        name = self.storage.save(NAME, ContentFile(b"hello"))
        self.assertTrue(self.storage.exists(name))
        self.assertEqual(self.storage.size(name), 5)
        with self.storage.open(name) as fh:
            self.assertEqual(fh.read(), b"hello")
        age = datetime.datetime.now(datetime.timezone.utc) - self.storage.get_modified_time(name)
        self.assertLess(abs(age), datetime.timedelta(minutes=5))
        self.storage.delete(name)
        self.assertFalse(self.storage.exists(name))
        self.storage.delete(name)  # as on local disk, a missing file is no error

    def test_a_stored_object_is_a_download_and_has_no_public_acl(self):
        name = self.storage.save("attachments/2027/01/page.html", ContentFile("<b>text</b>"))
        head = self.s3.head_object(Bucket=BUCKET, Key=name)
        self.assertEqual(head["ContentType"], "application/octet-stream")
        self.assertEqual(head["ContentDisposition"], "attachment")
        grantees = [g["Grantee"] for g in self.s3.get_object_acl(Bucket=BUCKET, Key=name)["Grants"]]
        self.assertEqual([g for g in grantees if "URI" in g], [])

    def test_the_key_is_random_and_keeps_no_part_of_the_file_name(self):
        name = self.storage.save("attachments/2027/01/salaries.pdf", ContentFile(b"x"))
        self.assertRegex(name, r"^attachments/2027/01/[0-9a-f]{32}$")

    def test_the_key_must_fit_the_column(self):
        with self.assertRaises(SuspiciousFileOperation):
            self.storage.save(NAME, ContentFile(b"x"), max_length=40)

    def test_two_threads_uploading_one_name_get_two_files(self):
        barrier = threading.Barrier(2, timeout=30)
        saved = {}

        def upload(body):
            barrier.wait()
            saved[body] = self.storage.save(NAME, ContentFile(body))

        threads = [threading.Thread(target=upload, args=(body,)) for body in (b"one", b"two")]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(len(set(saved.values())), 2)
        for body, name in saved.items():
            self.assertEqual(self.storage.open(name).read(), body)

    def test_one_client_serves_every_thread(self):
        with mock.patch.object(media_storage, "build_client", wraps=media_storage.build_client) as build:
            threads = [threading.Thread(target=self.storage.exists, args=(NAME,)) for _ in range(4)]
            for t in threads:
                t.start()
            for t in threads:
                t.join()
        self.assertEqual(build.call_count, 1)

    def test_a_missing_file(self):
        self.assertFalse(self.storage.exists(NAME))
        for call in (self.storage.open, self.storage.size, self.storage.get_modified_time):
            with self.subTest(call=call.__name__), self.assertRaises(FileNotFoundError) as caught:
                call(NAME)
            self.assertNotIsInstance(caught.exception, MediaStorageUnavailable)

    def test_a_missing_bucket_is_an_outage_not_a_missing_file(self):
        with override_settings(MEDIA_S3_BUCKET="sentinel-other-1466"), self.assertRaises(MediaStorageUnavailable):
            self.storage.open(NAME)

    def test_listdir_reads_every_page(self):
        for i in range(1003):
            self.s3.put_object(Bucket=BUCKET, Key=f"attachments/2027/01/f{i:04}", Body=b"")
        folder = NAME.removesuffix("report")  # some consoles store a "folder" as an empty object
        self.s3.put_object(Bucket=BUCKET, Key=folder, Body=b"")
        self.assertEqual(self.storage.listdir("attachments"), (["2027"], []))
        directories, files = self.storage.listdir("attachments/2027/01")
        self.assertEqual(directories, [])
        self.assertEqual(files, [f"f{i:04}" for i in range(1003)])

    def test_url_is_always_our_own_route(self):
        self.assertEqual(self.storage.url("attachments/2027/01/a b#c"), "/media/attachments/2027/01/a%20b%23c")

    def test_a_name_that_could_leave_the_tree_is_refused(self):
        for name in ("", "/etc/passwd", "attachments/../x", "attachments\\..\\x"):
            with self.subTest(name=name), self.assertRaises(SuspiciousFileOperation):
                self.storage.exists(name)

    def test_files_are_read_only(self):
        with self.assertRaises(ValueError):
            self.storage.open(NAME, "wb")

    def test_the_client_has_short_timeouts_and_explicit_trust(self):
        with mock.patch("boto3.session.Session") as session:
            media_storage.build_client()
            with mock.patch("visiban.tls_trust.combined_bundle_path", return_value="extra-bundle.pem"):
                media_storage.build_client()
        plain, extra = [call.kwargs for call in session.return_value.client.call_args_list]
        self.assertIs(plain["verify"], True)
        self.assertEqual(extra["verify"], "extra-bundle.pem")
        config = plain["config"]
        self.assertEqual((config.connect_timeout, config.read_timeout), (3, 20))
        self.assertEqual(config.retries["total_max_attempts"], 2)
        self.assertTrue(config.ignore_configured_endpoint_urls)
        self.assertEqual(config.request_checksum_calculation, "when_required")
        self.assertEqual(config.response_checksum_validation, "when_required")
        self.assertIsNone(plain["endpoint_url"])

    @override_settings(MEDIA_S3_ACCESS_KEY_ID="", MEDIA_S3_SECRET_ACCESS_KEY="")
    def test_without_keys_the_default_chain_is_used_and_read_again_after_it_failed(self):
        with mock.patch("boto3.session.Session") as session:
            media_storage.build_client()
        self.assertIsNone(session.return_value.client.call_args.kwargs["aws_access_key_id"])

        from botocore.exceptions import NoCredentialsError

        with mock.patch.object(media_storage, "build_client") as build:
            build.return_value.head_object.side_effect = NoCredentialsError()
            with self.assertRaises(MediaStorageUnavailable):
                self.storage.exists(NAME)
            self.storage._refuse_until = 0
            build.return_value.head_object.side_effect = None
            self.assertTrue(self.storage.exists(NAME))
        self.assertEqual(build.call_count, 2)


class _BoardMixin:
    def setUp(self):
        super().setUp()
        self.user = User.objects.create_user(username="owner1466", password="pw-1466-x!")
        self.board = Board.objects.create(name="B", owner=self.user)
        BoardMembership.objects.create(board=self.board, user=self.user, role=BoardMembership.Role.ADMIN)
        self.column = Column.objects.create(board=self.board, name="A", position=0, allow_card_creation=True)
        self.swimlane = Swimlane.objects.create(board=self.board, name="G", position=0)
        self.card = Card.objects.create(
            board=self.board, column=self.column, swimlane=self.swimlane, title="C", created_by=self.user, position=0,
        )
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.attachments_url = f"/api/v1/boards/{self.board.pk}/cards/{self.card.pk}/attachments/"

    def upload(self, name="shot.png", body=PNG, content_type="image/png"):
        return self.client.post(
            self.attachments_url, {"file": SimpleUploadedFile(name, body, content_type=content_type)},
            format="multipart",
        )

    def row(self, name=NAME, filename="report.txt"):
        return CardAttachment.objects.create(
            card=self.card, file=name, filename=filename, size=1, uploaded_by=self.user,
        )


class AttachmentApiTests(_S3Mixin, _BoardMixin, TestCase):
    # On, to prove it is ignored: Nginx has no file to send.
    extra_settings = {"USE_X_ACCEL_REDIRECT": True}

    def test_upload_then_download(self):
        created = self.upload()
        self.assertEqual(created.status_code, 201, created.content)
        key = CardAttachment.objects.get().file.name
        self.assertEqual(self.keys(), [key])
        self.assertEqual(created.json()["url"], f"http://testserver/media/{key}")
        for secret in (BUCKET, ACCESS_KEY, SECRET_KEY, "amazonaws"):
            self.assertNotIn(secret, created.content.decode())

        got = self.client.get(f"/media/{key}")
        self.assertEqual(got.status_code, 200)
        self.assertEqual(got.content, PNG)
        self.assertEqual(got["Content-Type"], "image/png")
        self.assertIn("inline", got["Content-Disposition"])
        self.assertEqual(got["Cache-Control"], "private, no-store")
        self.assertNotIn("X-Accel-Redirect", got)
        self.assertNotIn("Location", got)

    def test_a_file_that_is_not_an_image_is_a_download(self):
        self.upload("notes.txt", b"hello", "text/plain")
        got = self.client.get(f"/media/{CardAttachment.objects.get().file.name}")
        self.assertEqual(got["Content-Type"], "application/octet-stream")
        self.assertEqual(got["Content-Disposition"], 'attachment; filename="notes.txt"')

    def test_access_is_checked_before_the_bucket_is_asked(self):
        self.upload()
        key = CardAttachment.objects.get().file.name
        outsider = APIClient()
        outsider.force_authenticate(User.objects.create_user(username="outsider1466", password="pw-1466-x!"))
        with mock.patch.object(S3MediaStorage, "_call") as call:
            self.assertEqual(outsider.get(f"/media/{key}").status_code, 404)
            self.assertEqual(APIClient().get(f"/media/{key}").status_code, 401)
        call.assert_not_called()

    def test_a_row_without_its_object_is_404(self):
        self.row()
        self.assertEqual(self.client.get(f"/media/{NAME}").status_code, 404)

    def test_a_name_outside_attachments_is_404_without_asking_the_bucket(self):
        for name in ("backups/dump", "attachments/../backups/dump"):
            self.row(name)
            request = mock.Mock(user=self.user)
            with self.subTest(name=name), mock.patch.object(S3MediaStorage, "_call") as call:
                with self.assertRaises(Http404):
                    ServeMediaView().get(request, name)
                call.assert_not_called()

    def test_deleting_the_attachment_deletes_the_object(self):
        self.upload()
        with self.captureOnCommitCallbacks(execute=True):
            CardAttachment.objects.all().delete()
        self.assertEqual(self.keys(), [])

    def test_archive_round_trip(self):
        self.upload()
        exported = self.client.get(f"/api/v1/boards/{self.board.pk}/export/?format=zip")
        self.assertEqual(exported.status_code, 200)
        archive = b"".join(exported.streaming_content)
        with zipfile.ZipFile(io.BytesIO(archive)) as zf:
            self.assertEqual(len([n for n in zf.namelist() if n.startswith("files/")]), 1)
        imported = self.client.post(
            "/api/v1/boards/import/",
            {"file": SimpleUploadedFile("board.zip", archive, content_type="application/zip")},
            format="multipart",
        )
        self.assertEqual(imported.status_code, 201, imported.content)
        copy = CardAttachment.objects.exclude(card=self.card).get()
        self.assertEqual(self.client.get(f"/media/{copy.file.name}").content, PNG)
        self.assertEqual(len(self.keys()), 2)

    def test_a_failed_import_leaves_no_object(self):
        self.upload()
        before = self.keys()
        archive = b"".join(
            self.client.get(f"/api/v1/boards/{self.board.pk}/export/?format=zip").streaming_content
        )
        store = board_archive.ImportArchive.store

        def store_then_fail(archive_self, sha):
            store(archive_self, sha)
            raise MediaStorageUnavailable("test")

        with mock.patch.object(board_archive.ImportArchive, "store", store_then_fail):
            failed = self.client.post(
                "/api/v1/boards/import/",
                {"file": SimpleUploadedFile("board.zip", archive, content_type="application/zip")},
                format="multipart",
            )
        self.assertEqual(failed.status_code, 503)
        self.assertEqual(self.keys(), before)
        self.assertEqual(Board.objects.count(), 1)

    def test_an_import_put_that_stores_then_fails_leaves_no_object(self):
        self.upload()
        before = self.keys()
        archive = b"".join(
            self.client.get(f"/api/v1/boards/{self.board.pk}/export/?format=zip").streaming_content
        )
        write = S3MediaStorage.write_exact

        def store_then_time_out(storage, name, content):
            write(storage, name, content)
            raise MediaStorageUnavailable("test")

        with mock.patch.object(S3MediaStorage, "write_exact", store_then_time_out):
            failed = self.client.post(
                "/api/v1/boards/import/",
                {"file": SimpleUploadedFile("board.zip", archive, content_type="application/zip")},
                format="multipart",
            )
        self.assertEqual(failed.status_code, 503)
        self.assertEqual(self.keys(), before)

    def test_purge_removes_only_orphans(self):
        self.upload()
        kept = CardAttachment.objects.get().file.name
        default_storage.save(NAME, ContentFile(b"orphan"))
        later = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=48)
        call_command("purge_orphaned_attachments", "--yes", stdout=io.StringIO())
        self.assertEqual(len(self.keys()), 2)  # too recent
        with mock.patch("boards.management.commands.purge_orphaned_attachments.timezone.now", return_value=later):
            call_command("purge_orphaned_attachments", "--yes", stdout=io.StringIO())
        self.assertEqual(self.keys(), [kept])

    def test_purge_deletes_nothing_when_a_listing_fails(self):
        default_storage.save(NAME, ContentFile(b"orphan"))
        listdir = S3MediaStorage.listdir

        def fail_on_files(storage, path):
            if path.count("/") == 2:
                raise MediaStorageUnavailable("test")
            return listdir(storage, path)

        with mock.patch.object(S3MediaStorage, "listdir", fail_on_files), self.assertRaises(MediaStorageUnavailable):
            call_command("purge_orphaned_attachments", "--yes", stdout=io.StringIO())
        self.assertEqual(len(self.keys()), 1)


class CopyCommandTests(_S3Mixin, _BoardMixin, TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        # Before the switch: still on local disk, with the bucket already set.
        self.extra_settings = {
            "MEDIA_ROOT": tmp.name,
            "MEDIA_STORAGE": "local",
            "STORAGES": {
                **S3_SETTINGS["STORAGES"],
                "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
            },
        }
        super().setUp()

    def run_copy(self, *args):
        out, err = io.StringIO(), io.StringIO()
        try:
            call_command("copy_media_to_object_storage", *args, stdout=out, stderr=err)
        finally:
            self.output = out.getvalue() + err.getvalue()
        return self.output

    def local(self, name=NAME, body=b"data", row=True):
        FileSystemStorage().save(name, ContentFile(body))
        if row:
            self.row(name)

    def test_dry_run_checks_the_bucket_and_copies_nothing(self):
        self.local()
        out = self.run_copy()
        self.assertIn("Bucket check passed", out)
        self.assertIn("1 would be copied", out)
        self.assertNotIn(NAME, out)
        self.assertEqual(self.keys(), [])

    def test_copies_referenced_files_under_the_same_key_and_keeps_the_local_ones(self):
        self.local()
        self.local("attachments/2027/01/orphan", row=False)
        self.row("attachments/2027/01/gone")
        self.row("elsewhere/x")
        out = self.run_copy("--yes", "--verbosity", "2")
        self.assertIn("1 copied; 0 already in the bucket; 1 missing from both places", out)
        self.assertIn("1 names are outside attachments/", out)
        self.assertIn(f"copied {NAME}", out)
        self.assertEqual(self.keys(), [NAME])
        self.assertEqual(S3MediaStorage().open(NAME).read(), b"data")
        self.assertTrue(FileSystemStorage().exists(NAME))
        # Again: nothing left to do, and a file only the bucket has is not "missing".
        FileSystemStorage().delete(NAME)
        self.assertIn("0 copied; 1 already in the bucket; 1 missing", self.run_copy("--yes"))

    def test_one_file_on_two_rows_is_copied_once(self):
        self.local()
        self.row()
        self.assertIn("1 copied", self.run_copy("--yes"))

    def test_a_half_written_copy_is_replaced(self):
        self.local()
        self.s3.put_object(Bucket=BUCKET, Key=NAME, Body=b"d")
        self.assertIn("1 copied", self.run_copy("--yes"))
        self.assertEqual(S3MediaStorage().open(NAME).read(), b"data")

    def test_a_different_file_of_the_same_size_is_copied_again(self):
        # A local name can be reused after a delete, by another board's file.
        self.local()
        self.s3.put_object(Bucket=BUCKET, Key=NAME, Body=b"atad")
        self.assertIn("1 copied", self.run_copy("--yes"))
        self.assertEqual(S3MediaStorage().open(NAME).read(), b"data")

    def test_an_unreadable_local_file_fails_the_run_but_not_the_others(self):
        self.local()
        self.local("attachments/2027/01/second")
        read = FileSystemStorage.open

        def deny_first(storage, name, mode="rb"):
            if name == NAME:
                raise PermissionError(name)
            return read(storage, name, mode)

        with mock.patch.object(FileSystemStorage, "open", deny_first), self.assertRaises(CommandError):
            self.run_copy("--yes")
        self.assertEqual(self.keys(), ["attachments/2027/01/second"])
        self.assertIn("PermissionError", self.output)
        self.assertNotIn(NAME, self.output)

    def test_without_a_bucket(self):
        with override_settings(MEDIA_S3_BUCKET=""), self.assertRaisesMessage(CommandError, "MEDIA_S3_BUCKET"):
            self.run_copy()

    def test_the_check_names_the_step_that_failed(self):
        denied = MediaStorageUnavailable("ClientError/403")
        for method, step in (
            ("write_exact", "writing a file"), ("open", "reading a file"),
            ("exists", "permission to list the bucket"), ("delete", "deleting a file"),
        ):
            with self.subTest(method=method), mock.patch.object(S3MediaStorage, method, side_effect=denied):
                with self.assertRaises(CommandError) as caught:
                    self.run_copy("--yes")
                self.assertIn(step, str(caught.exception))
                self.assertIn("ClientError/403", str(caught.exception))
                self.assertNotIn(BUCKET, str(caught.exception))

    def test_a_store_that_reports_every_file_as_present_fails_the_check(self):
        with mock.patch.object(S3MediaStorage, "exists", return_value=True), self.assertRaises(CommandError):
            self.run_copy("--yes")

    def test_an_outage_during_the_copy_stops_it(self):
        self.local()
        real = S3MediaStorage.write_exact

        def fail_for_files(storage, name, content):
            if name == NAME:
                raise MediaStorageUnavailable("ConnectTimeoutError")
            return real(storage, name, content)

        with mock.patch.object(S3MediaStorage, "write_exact", fail_for_files):
            with self.assertRaisesMessage(CommandError, "ConnectTimeoutError"):
                self.run_copy("--yes")


class _BrokenStore(http.server.BaseHTTPRequestHandler):
    """Answers every request the way ``server.mode`` says."""

    protocol_version = "HTTP/1.1"

    def _answer(self):
        self.server.hits += 1
        length = int(self.headers.get("Content-Length") or 0)
        self.rfile.read(length)
        self.close_connection = True
        if self.server.mode == "timeout":
            time.sleep(1)
            return
        if self.server.mode == "truncated":
            self.send_response(200)
            self.send_header("Content-Length", "100")
            self.end_headers()
            self.wfile.write(b"ten bytes!")
            return
        body = (
            f"<Error><Code>{self.server.code}</Code><Message>{BUCKET} {ACCESS_KEY} {NAME}</Message>"
            f"<BucketName>{BUCKET}</BucketName></Error>"
        ).encode()
        self.send_response(403)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    do_GET = do_PUT = do_HEAD = do_DELETE = _answer

    def log_message(self, *args):
        pass


class _DroppingStore(http.server.BaseHTTPRequestHandler):
    """Stores every PUT; from the second object on, drops the connection without answering."""

    protocol_version = "HTTP/1.1"

    def _reply(self, status):
        self.send_response(status)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_PUT(self):
        self.server.objects[self.path] = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        if len(self.server.objects) > 1:
            self.close_connection = True
            return
        self._reply(200)

    def do_HEAD(self):
        self._reply(200 if self.path in self.server.objects else 404)

    def do_DELETE(self):
        self.server.deletes += 1
        if self.server.refuse_deletes:
            self.close_connection = True
            return
        self.server.objects.pop(self.path, None)
        self._reply(204)

    def log_message(self, *args):
        pass


class ImportCleanupAfterDroppedConnectionTests(SimpleTestCase):
    """The failed write starts fail-fast for real; the cleanup must still run."""

    def setUp(self):
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _DroppingStore)
        self.server.daemon_threads = True
        self.server.objects, self.server.deletes, self.server.refuse_deletes = {}, 0, False
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        endpoint = f"http://127.0.0.1:{self.server.server_port}"
        override = override_settings(**{**S3_SETTINGS, "MEDIA_S3_ENDPOINT_URL": endpoint})
        override.enable()
        self.addCleanup(override.disable)

    def failed_import(self):
        archive = board_archive.ImportArchive(None)
        self.addCleanup(archive.close)
        for sha in ("first", "second"):
            offset = archive._end_of_spool()
            archive._spool.write(b"abc")
            archive.files[sha] = (3, offset)
        archive.store("first")
        with self.assertRaises(MediaStorageUnavailable):
            archive.store("second")
        self.assertEqual(len(self.server.objects), 2)
        return archive

    def test_cleanup_removes_every_object(self):
        self.failed_import().remove_written()
        self.assertEqual(self.server.objects, {})

    def test_cleanup_stops_at_the_first_failed_delete(self):
        archive = self.failed_import()
        self.server.refuse_deletes = True
        archive.remove_written()
        self.assertEqual(self.server.deletes, media_storage._TOTAL_ATTEMPTS)  # one call, its retry included


class _Capture(logging.Handler):
    def __init__(self):
        super().__init__(level=logging.DEBUG)
        self.lines = []
        self.setFormatter(logging.Formatter("%(name)s %(levelname)s %(message)s"))

    def emit(self, record):
        self.lines.append(self.format(record))


class OutageTests(_BoardMixin, TestCase):
    """Every failure is a 503 with a fixed body, and names nothing in the log."""

    def setUp(self):
        super().setUp()
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _BrokenStore)
        self.server.daemon_threads = True
        self.server.mode, self.server.code, self.server.hits = "denied", "AccessDenied", 0
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.endpoint = f"127.0.0.1:{self.server.server_port}"
        override = override_settings(**{**S3_SETTINGS, "MEDIA_S3_ENDPOINT_URL": f"http://{self.endpoint}"})
        override.enable()
        self.addCleanup(override.disable)
        timeout = mock.patch.object(media_storage, "_READ_TIMEOUT_SECONDS", 0.2)
        timeout.start()
        self.addCleanup(timeout.stop)

    @contextlib.contextmanager
    def captured_logs(self):
        handler = _Capture()
        names = ("", "boto3", "botocore", "s3transfer", "urllib3", "django.request")
        for name in names:
            logging.getLogger(name).addHandler(handler)
        try:
            yield handler.lines
        finally:
            for name in names:
                logging.getLogger(name).removeHandler(handler)

    def assert_unavailable(self, response, lines):
        self.assertEqual(response.status_code, 503)
        self.assertEqual(
            response.json(), {"code": "storage_unavailable", "detail": media_storage.UNAVAILABLE_MESSAGE},
        )
        text = response.content.decode() + "\n".join(lines)
        for secret in (BUCKET, ACCESS_KEY, SECRET_KEY, self.endpoint):
            self.assertNotIn(secret, text)
        self.assertTrue([line for line in lines if line.startswith("visiban.media_storage WARNING")], lines)

    def test_download(self):
        self.row()
        for mode in ("denied", "timeout", "truncated"):
            self.server.mode = mode
            default_storage._refuse_until = 0
            with self.subTest(mode=mode), self.captured_logs() as lines:
                got = self.client.get(f"/media/{NAME}")
                self.assert_unavailable(got, lines)
                self.assertEqual(got["Cache-Control"], "private, no-store")
                if mode == "denied":
                    self.assertIn("visiban.media_storage WARNING Media storage get failed: ClientError/AccessDenied", lines)

    def test_upload_stores_no_row(self):
        for mode in ("denied", "timeout"):
            self.server.mode = mode
            default_storage._refuse_until = 0
            with self.subTest(mode=mode), self.captured_logs() as lines:
                self.assert_unavailable(self.upload(), lines)
            self.assertFalse(CardAttachment.objects.exists())

    def test_export_with_files_refuses_rather_than_leaving_files_out(self):
        self.row()
        with self.captured_logs() as lines:
            response = self.client.get(f"/api/v1/boards/{self.board.pk}/export/?format=zip")
        self.assert_unavailable(response, lines)
        self.assertFalse(BoardExportLog.objects.exists())

    def test_an_error_code_from_the_store_is_logged_only_when_it_is_a_plain_word(self):
        self.server.code = f"{BUCKET} {NAME}"
        with self.captured_logs() as lines, self.assertRaises(MediaStorageUnavailable) as caught:
            default_storage.open(NAME)
        self.assertEqual(caught.exception.reason, "ClientError/unknown")
        self.assertNotIn(BUCKET, "\n".join(lines))

    def test_the_original_error_is_not_reachable_from_the_new_one(self):
        with self.assertRaises(MediaStorageUnavailable) as caught:
            default_storage.open(NAME)
        self.assertIsNone(caught.exception.__cause__)
        self.assertIsNone(caught.exception.__context__)
        self.assertNotIn(BUCKET, repr(caught.exception))

    def test_a_connection_failure_refuses_at_once_for_a_while(self):
        self.server.mode = "timeout"
        with self.assertRaises(MediaStorageUnavailable):
            default_storage.exists(NAME)
        hits = self.server.hits
        self.assertEqual(hits, 2)  # the first try and one retry
        for _ in range(20):
            with self.assertRaises(MediaStorageUnavailable):
                default_storage.delete(NAME)
        self.assertEqual(self.server.hits, hits)
        now = time.monotonic() + media_storage.FAIL_FAST_SECONDS + 1
        self.server.mode = "denied"
        with mock.patch.object(media_storage.time, "monotonic", return_value=now):
            with self.assertRaises(MediaStorageUnavailable):
                default_storage.delete(NAME)
        self.assertEqual(self.server.hits, hits + 1)

    def test_a_refusal_does_not_block_the_next_call(self):
        for _ in range(2):
            with self.assertRaises(MediaStorageUnavailable):
                default_storage.open(NAME)
        self.assertEqual(self.server.hits, 2)

    def test_deleting_a_card_during_an_outage_still_works(self):
        self.row()
        with self.captureOnCommitCallbacks(execute=True):
            self.card.delete()
        self.assertFalse(CardAttachment.objects.exists())
