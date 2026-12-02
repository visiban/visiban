"""Track writers lock the track fields' definition rows (#2835).

Whether a field still has a stage track decides two writes that read tracks
across columns: removing its last track deletes its lane exceptions (#2832),
and turning its Dimension switch off is refused while a track exists (#2831).
The stage save and the column delete used to lock only their own column, so
two of them each removing one of a field's last two tracks both still saw the
other's track and both skipped the cleanup, and a save adding a track read
``is_dimension`` before a concurrent switch-off committed. Each test pauses
one writer while it holds the field's row and proves the other waits on it
(``assert_blocked_on_lock``), then checks the result both commits leave.
PostgreSQL only (row locks are not observable on SQLite).
"""

import threading
from types import SimpleNamespace
from unittest import skipUnless
from unittest.mock import patch

from django.contrib.admin.sites import AdminSite
from django.db import connection, connections
from django.test import RequestFactory, TransactionTestCase
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import (
    Board, BoardMembership, Column, CustomFieldDefinition, StageTrack, Swimlane,
    SwimlaneTrackException,
)
from boards.admin import ColumnAdmin
from boards.tests.lock_wait import assert_blocked_on_lock

HOLD_TIMEOUT = 10.0


@skipUnless(connection.vendor == "postgresql", "row locks are only observable on PostgreSQL")
class TrackFieldLockTests(TransactionTestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="admin2835", password="pass")
        self.board = Board.objects.create(name="B", owner=self.user)
        BoardMembership.objects.create(
            board=self.board, user=self.user, role=BoardMembership.Role.ADMIN,
        )
        self.build = Column.objects.create(board=self.board, name="Build", position=0)
        self.ship = Column.objects.create(board=self.board, name="Ship", position=1)
        self.apac = Swimlane.objects.create(board=self.board, name="APAC", position=0)
        self.legal = CustomFieldDefinition.objects.create(
            board=self.board, name="Legal", field_type="dropdown", choices_json=["Done"],
            is_dimension=True, position=0,
        )
        patcher = patch("boards.broadcast.broadcast_board_event")
        patcher.start()
        self.addCleanup(patcher.stop)

    def _client(self):
        client = APIClient()
        client.force_authenticate(self.user)
        return client

    def _save_tracks(self, column, tracks):
        return self._client().put(
            f"/api/v1/boards/{self.board.pk}/columns/{column.pk}/stage/",
            {"tracks": [f.pk for f in tracks]}, format="json",
        )

    def _delete_column(self, column):
        return self._client().delete(f"/api/v1/boards/{self.board.pk}/columns/{column.pk}/")

    def _turn_off(self):
        return self._client().patch(
            f"/api/v1/boards/{self.board.pk}/custom-fields/{self.legal.pk}/",
            {"is_dimension": False}, format="json",
        )

    def _track_both_and_exempt(self):
        StageTrack.objects.create(column=self.build, field_definition=self.legal, position=0)
        StageTrack.objects.create(column=self.ship, field_definition=self.legal, position=0)
        SwimlaneTrackException.objects.create(swimlane=self.apac, field_definition=self.legal)

    def _thread(self, name, fn, results):
        def run():
            try:
                results[name] = fn()
            except Exception as exc:  # surfaced by _status
                results[name] = exc
            finally:
                connections.close_all()

        t = threading.Thread(target=run, name=name)
        t.start()
        return t

    def _pause_after(self, target, thread_name, paused, release):
        module_path, attr = target.rsplit(".", 1)
        real = getattr(__import__(module_path, fromlist=[attr]), attr)

        def wrapper(*args, **kwargs):
            result = real(*args, **kwargs)
            if threading.current_thread().name == thread_name and not paused.is_set():
                paused.set()
                release.wait(HOLD_TIMEOUT)
            return result

        return patch(target, side_effect=wrapper)

    def _status(self, results, name):
        value = results.get(name, "missing")
        if isinstance(value, Exception):
            self.fail(f"{name} raised {type(value).__name__}: {value}")
        self.assertNotEqual(value, "missing", f"{name} never finished")
        return value.status_code

    def _race(self, target, first, second):
        """Run ``first`` until it returns from ``target``, start ``second``,
        prove it waits on a lock, then let both finish."""
        paused, release, results = threading.Event(), threading.Event(), {}
        with self._pause_after(target, "first", paused, release):
            a = self._thread("first", first, results)
            self.assertTrue(paused.wait(HOLD_TIMEOUT), "first writer never reached its hold")
            b = self._thread("second", second, results)
            assert_blocked_on_lock(self, b, "second writer did not wait for the track field")
            release.set()
            a.join(HOLD_TIMEOUT)
            b.join(HOLD_TIMEOUT)
        return self._status(results, "first"), self._status(results, "second")

    def test_two_saves_removing_the_last_two_tracks_clear_the_exceptions(self):
        self._track_both_and_exempt()
        # Paused holding the field row, after its own cleanup kept the
        # exception (Ship still tracks the field).
        statuses = self._race(
            "boards.services.stages.clear_orphan_lane_exceptions",
            lambda: self._save_tracks(self.build, []),
            lambda: self._save_tracks(self.ship, []),
        )
        self.assertEqual(statuses, (200, 200))
        self.assertFalse(StageTrack.objects.filter(field_definition=self.legal).exists())
        self.assertFalse(
            SwimlaneTrackException.objects.filter(field_definition=self.legal).exists(),
            "the second save did not see the first's removal and left an orphan exception",
        )

    def test_column_delete_and_stage_save_removing_the_last_two_tracks(self):
        self._track_both_and_exempt()
        statuses = self._race(
            "boards.services.stages.clear_orphan_lane_exceptions",
            lambda: self._delete_column(self.build),
            lambda: self._save_tracks(self.ship, []),
        )
        self.assertEqual(statuses, (204, 200))
        self.assertFalse(
            SwimlaneTrackException.objects.filter(field_definition=self.legal).exists(),
        )

    def _admin_delete(self, column, *, bulk):
        """The Django admin's column delete (single or bulk action), as a thread's callable."""
        request = RequestFactory().post("/admin/boards/column/")
        request.user = self.user
        admin = ColumnAdmin(Column, AdminSite())
        if bulk:
            admin.delete_queryset(request, Column.objects.filter(pk=column.pk))
        else:
            admin.delete_model(request, Column.objects.get(pk=column.pk))
        return SimpleNamespace(status_code=204)

    def test_admin_column_delete_locks_the_track_fields(self):
        # Removing lock_track_fields from ColumnAdmin.delete_model lets the save run
        # to its own cleanup while the delete still holds nothing: no wait, test fails.
        self._track_both_and_exempt()
        statuses = self._race(
            "boards.services.stages.clear_orphan_lane_exceptions",
            lambda: self._admin_delete(self.build, bulk=False),
            lambda: self._save_tracks(self.ship, []),
        )
        self.assertEqual(statuses, (204, 200))
        self.assertFalse(SwimlaneTrackException.objects.filter(field_definition=self.legal).exists())

    def test_admin_bulk_column_delete_locks_the_track_fields(self):
        # Same for ColumnAdmin.delete_queryset (the "delete selected" action).
        self._track_both_and_exempt()
        statuses = self._race(
            "boards.services.stages.clear_orphan_lane_exceptions",
            lambda: self._admin_delete(self.build, bulk=True),
            lambda: self._save_tracks(self.ship, []),
        )
        self.assertEqual(statuses, (204, 200))
        self.assertFalse(SwimlaneTrackException.objects.filter(field_definition=self.legal).exists())

    def test_stage_save_adding_a_track_waits_for_a_switch_off(self):
        # The switch-off is paused after its under-lock check found no track.
        statuses = self._race(
            "boards.views.custom_fields.assert_dimension_can_turn_off",
            self._turn_off,
            lambda: self._save_tracks(self.build, [self.legal]),
        )
        # The save read is_dimension after the switch-off committed.
        self.assertEqual(statuses, (200, 400))
        self.legal.refresh_from_db()
        self.assertFalse(self.legal.is_dimension)
        self.assertFalse(StageTrack.objects.filter(field_definition=self.legal).exists())

    def test_switch_off_waits_for_a_stage_save_adding_a_track(self):
        statuses = self._race(
            "boards.services.stages._clean_tracks",
            lambda: self._save_tracks(self.build, [self.legal]),
            self._turn_off,
        )
        # The switch-off saw the committed track and was refused.
        self.assertEqual(statuses, (200, 400))
        self.legal.refresh_from_db()
        self.assertTrue(self.legal.is_dimension)
