"""Concurrency of the archive-import limits (#2897), on PostgreSQL.

Both limits rest on PostgreSQL advisory locks, which only exist across real
connections, so these tests use threads (each with its own connection) and a
``TransactionTestCase``. Every thread closes its connections before it returns
(CLAUDE.md, threaded tests).
"""
import threading
from unittest import skipUnless

from django.db import connection, connections, transaction
from django.test import TransactionTestCase, override_settings

from accounts.models import User
from boards.import_errors import ImportErrorCode
from boards.models import ImportByteCharge
from boards.services import board_archive
from boards.tests.lock_wait import assert_blocked_on_lock

HOLD_TIMEOUT = 30


@skipUnless(connection.vendor == "postgresql", "advisory locks are only observable on PostgreSQL")
class DailyAllowanceRaceTests(TransactionTestCase):
    """Two imports by one user racing for the last bytes of the allowance: one wins."""

    def setUp(self):
        self.user = User.objects.create_user(username="racer2897", password="x")

    @override_settings(IMPORT_USER_DAILY_BYTES=100)
    def test_second_charge_waits_for_the_first_and_is_refused(self):
        charged, release, results = threading.Event(), threading.Event(), {}

        def first():
            try:
                with transaction.atomic():
                    board_archive.charge_daily_allowance(self.user, 80)
                    charged.set()
                    release.wait(HOLD_TIMEOUT)
                results["first"] = "ok"
            except Exception as exc:  # surfaced by the assertions below
                results["first"] = exc
            finally:
                connections.close_all()

        def second():
            try:
                with transaction.atomic():
                    board_archive.charge_daily_allowance(self.user, 80)
                results["second"] = "ok"
            except Exception as exc:
                results["second"] = exc
            finally:
                connections.close_all()

        t1 = threading.Thread(target=first, name="first")
        t1.start()
        self.assertTrue(charged.wait(HOLD_TIMEOUT), "first charge never ran")
        t2 = threading.Thread(target=second, name="second")
        t2.start()
        assert_blocked_on_lock(self, t2, "second charge did not wait for the allowance lock")
        release.set()
        t1.join(HOLD_TIMEOUT)
        t2.join(HOLD_TIMEOUT)

        self.assertEqual(results["first"], "ok")
        self.assertIsInstance(results["second"], board_archive.ArchiveRefusal)
        self.assertEqual(results["second"].code, ImportErrorCode.IMPORT_DAILY_LIMIT)
        self.assertEqual(list(ImportByteCharge.objects.values_list("bytes", flat=True)), [80])


@skipUnless(connection.vendor == "postgresql", "advisory locks are only observable on PostgreSQL")
class ImportSlotAcrossConnectionsTests(TransactionTestCase):
    """The two-slot limit holds across connections (and so across worker processes)."""

    def test_third_import_is_busy_while_two_other_connections_hold_slots(self):
        ready = [threading.Event(), threading.Event()]
        release, errors = threading.Event(), []

        def hold(i):
            try:
                with board_archive.archive_import_slot():
                    ready[i].set()
                    release.wait(HOLD_TIMEOUT)
            except Exception as exc:  # surfaced by the assertion below
                errors.append(exc)
                ready[i].set()
            finally:
                connections.close_all()

        threads = [threading.Thread(target=hold, args=(i,), name=f"slot{i}") for i in range(2)]
        for t in threads:
            t.start()
        try:
            for event in ready:
                self.assertTrue(event.wait(HOLD_TIMEOUT), "a holder never took its slot")
            self.assertEqual(errors, [])
            with self.assertRaises(board_archive.ArchiveRefusal) as ctx, board_archive.archive_import_slot():
                pass
            self.assertEqual(ctx.exception.code, ImportErrorCode.IMPORT_BUSY)
        finally:
            release.set()
            for t in threads:
                t.join(HOLD_TIMEOUT)
        # Released when the holders finish: a slot is free again.
        with board_archive.archive_import_slot():
            pass


def _post_zip(user, data):
    from django.core.files.uploadedfile import SimpleUploadedFile
    from rest_framework.test import APIClient

    from boards.tests.test_import_archive import IMPORT_URL

    client = APIClient()
    client.force_authenticate(user)
    upload = SimpleUploadedFile("board.zip", data, content_type="application/zip")
    return client.post(IMPORT_URL, {"file": upload}, format="multipart")


@skipUnless(connection.vendor == "postgresql", "advisory locks are only observable on PostgreSQL")
@override_settings(ATTACHMENT_MAX_PER_CARD=0, ATTACHMENT_MAX_BYTES_PER_CARD=0)
class ImportStorageBudgetConcurrencyTests(TransactionTestCase):
    """An import with files and the instance storage budget (#3355).

    The import checks the budget last, just before COMMIT, so it does not hold
    the instance-wide lock while it writes its files: an upload elsewhere on
    the site is not held up by it. The budget still holds: two imports racing
    for the site's last bytes leave one board, and the refused one leaves no
    stored file behind.
    """

    def setUp(self):
        import shutil
        import tempfile
        from pathlib import Path

        from django.core.cache import cache
        from unittest import mock

        cache.clear()
        media = tempfile.mkdtemp(prefix="wt3355-")
        self.addCleanup(shutil.rmtree, media, True)
        override = override_settings(MEDIA_ROOT=media)
        override.enable()
        self.addCleanup(override.disable)
        self.media_root = Path(media)
        patcher = mock.patch("boards.broadcast.broadcast_board_event")
        patcher.start()
        self.addCleanup(patcher.stop)

    def _stored(self):
        return sorted(p.relative_to(self.media_root).as_posix() for p in self.media_root.rglob("*") if p.is_file())

    def _archive(self):
        from boards.tests.test_import_archive import PNG, _board_json, _png_card, _zip

        return _zip(_board_json([_png_card()]), files=[PNG]), len(PNG)

    def _run(self, results, name, fn):
        def target():
            try:
                results[name] = fn()
            except Exception as exc:  # surfaced by the assertions below
                results[name] = exc
            finally:
                connections.close_all()

        thread = threading.Thread(target=target, name=name)
        thread.start()
        return thread

    def _assert_ok(self, results, name, status_code):
        if isinstance(results.get(name), Exception):
            self.fail(f"{name} raised {type(results[name]).__name__}: {results[name]}")
        self.assertEqual(results[name].status_code, status_code, getattr(results[name], "content", None))

    @override_settings(ATTACHMENT_MAX_BYTES_PER_INSTANCE=10_000_000)
    def test_upload_completes_while_an_import_writes_its_files(self):
        from unittest import mock

        from boards.models import CardAttachment
        from boards.tests.test_attachment_quota_2007 import _fixture, _png

        _fixture(self, "uploader3355")
        importer = User.objects.create_user(username="importer3355", password="x")
        data, _size = self._archive()
        real_store = board_archive.ImportArchive.store
        storing, release, results = threading.Event(), threading.Event(), {}

        def holding_store(archive, sha):
            name = real_store(archive, sha)
            if threading.current_thread().name == "import" and not storing.is_set():
                storing.set()
                release.wait(HOLD_TIMEOUT)
            return name

        def upload():
            from rest_framework.test import APIClient

            client = APIClient()
            client.force_authenticate(self.user)
            return client.post(self.url, {"file": _png()}, format="multipart")

        # Patched once, in the main thread: a mock.patch inside the threads
        # would leak process-wide.
        with mock.patch.object(board_archive.ImportArchive, "store", holding_store):
            imp = self._run(results, "import", lambda: _post_zip(importer, data))
            try:
                self.assertTrue(storing.wait(HOLD_TIMEOUT), "the import never wrote a file")
                up = self._run(results, "upload", upload)
                # The upload finishing while the import is still paused in a
                # file write is the proof: before #3355 it waited on the
                # instance budget lock the import took before its writes.
                up.join(HOLD_TIMEOUT)
                self.assertFalse(up.is_alive(), "the upload waited for the import's file writes")
                self._assert_ok(results, "upload", 201)
            finally:
                release.set()
                imp.join(HOLD_TIMEOUT)
        self._assert_ok(results, "import", 201)
        self.assertEqual(CardAttachment.objects.count(), 2)

    def test_two_imports_for_the_sites_last_bytes_one_wins_and_the_other_stores_nothing(self):
        from unittest import mock

        from boards.models import Board, CardAttachment
        from boards.services import storage_budget

        data, size = self._archive()
        first_user = User.objects.create_user(username="first3355", password="x")
        second_user = User.objects.create_user(username="second3355", password="x")
        real = storage_budget.storage_budget_refusal
        paused, release, results = threading.Event(), threading.Event(), {}

        def holding_check(*args, **kwargs):
            outcome = real(*args, **kwargs)
            if threading.current_thread().name == "first" and not paused.is_set():
                paused.set()
                release.wait(HOLD_TIMEOUT)
            return outcome

        # Room for one import's file, not two. Different users, so the second
        # waits on the instance budget lock, not the per-user allowance lock.
        with override_settings(ATTACHMENT_MAX_BYTES_PER_INSTANCE=size + size // 2), \
                mock.patch.object(storage_budget, "storage_budget_refusal", side_effect=holding_check):
            first = self._run(results, "first", lambda: _post_zip(first_user, data))
            try:
                self.assertTrue(paused.wait(HOLD_TIMEOUT), "first import never reached the budget check")
                second = self._run(results, "second", lambda: _post_zip(second_user, data))
                assert_blocked_on_lock(self, second, "second import did not wait for the instance budget lock")
            finally:
                release.set()
                first.join(HOLD_TIMEOUT)
            second.join(HOLD_TIMEOUT)

        self._assert_ok(results, "first", 201)
        self._assert_ok(results, "second", 400)
        self.assertEqual(results["second"].data["code"], storage_budget.INSTANCE_STORAGE_QUOTA_EXCEEDED)
        self.assertEqual(Board.objects.count(), 1)
        kept = [a.file.name for a in CardAttachment.objects.all()]
        self.assertEqual(len(kept), 1)
        # The refused import's written file was removed: only the winner's remains.
        self.assertEqual(self._stored(), kept)
