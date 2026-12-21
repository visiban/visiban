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
