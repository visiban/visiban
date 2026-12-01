"""Removing a field's last stage track removes its swimlane exceptions (#2832).

Exceptions are keyed (swimlane, field), not by stage: they stay while any stage
still tracks the field. Left behind with no track, nothing could edit them and
they locked the field's Dimension switch.
"""

from unittest.mock import patch

from django.contrib import admin
from django.test import RequestFactory, TestCase
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import (
    BoardEvent, Column, CustomFieldDefinition, StageTrack, Swimlane, SwimlaneTrackException,
)
from boards.tests.conftest import _make_board


class StageTrackRemovalTests(TestCase):
    def setUp(self):
        patcher = patch("boards.broadcast.broadcast_board_event")
        patcher.start()
        self.addCleanup(patcher.stop)
        self.client = APIClient()
        self.user = User.objects.create_user(username="admin2832", password="pass")
        self.client.force_authenticate(self.user)
        self.board = _make_board(self.user)
        self.build = Column.objects.create(board=self.board, name="Build", position=0)
        self.ship = Column.objects.create(board=self.board, name="Ship", position=1)
        self.apac = Swimlane.objects.create(board=self.board, name="APAC", position=0)
        self.legal = self.dimension("Legal", 0)
        self.docs = self.dimension("Docs", 1)

    def dimension(self, name, position):
        return CustomFieldDefinition.objects.create(
            board=self.board, name=name, field_type="dropdown", choices_json=["Done"],
            is_dimension=True, position=position,
        )

    def track(self, column, field, position=0):
        StageTrack.objects.create(column=column, field_definition=field, position=position)

    def exempt(self, field):
        SwimlaneTrackException.objects.create(swimlane=self.apac, field_definition=field)

    def exempt_fields(self):
        return set(SwimlaneTrackException.objects.values_list("field_definition_id", flat=True))

    def save_tracks(self, column, tracks):
        resp = self.client.put(
            f"/api/v1/boards/{self.board.pk}/columns/{column.pk}/stage/",
            {"tracks": [f.pk for f in tracks]}, format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.data)

    def turn_off(self, field):
        return self.client.patch(
            f"/api/v1/boards/{self.board.pk}/custom-fields/{field.pk}/",
            {"is_dimension": False}, format="json",
        )

    def lane_frames(self):
        return [
            e.data["not_applicable_field_ids"]
            for e in BoardEvent.objects.filter(event="swimlane.updated").order_by("pk")
        ]

    def test_removing_the_last_track_removes_only_that_fields_exceptions(self):
        self.track(self.build, self.legal)
        self.track(self.build, self.docs, 1)
        self.exempt(self.legal)
        self.exempt(self.docs)
        self.save_tracks(self.build, [self.docs])
        self.assertEqual(self.exempt_fields(), {self.docs.pk})
        self.assertEqual(self.lane_frames(), [[self.docs.pk]])
        self.assertEqual(self.turn_off(self.legal).status_code, 200)

    def test_exceptions_stay_while_another_stage_tracks_the_field(self):
        self.track(self.build, self.legal)
        self.track(self.ship, self.legal)
        self.exempt(self.legal)
        self.save_tracks(self.build, [])
        self.assertEqual(self.exempt_fields(), {self.legal.pk})
        self.assertEqual(self.lane_frames(), [])

    def test_deleting_the_last_tracking_column_removes_the_exceptions(self):
        self.track(self.build, self.legal)
        self.track(self.build, self.docs, 1)
        self.track(self.ship, self.docs)
        self.exempt(self.legal)
        self.exempt(self.docs)
        resp = self.client.delete(f"/api/v1/boards/{self.board.pk}/columns/{self.build.pk}/")
        self.assertEqual(resp.status_code, 204)
        self.assertEqual(self.exempt_fields(), {self.docs.pk})
        self.assertEqual(self.lane_frames(), [[self.docs.pk]])

    def admin_delete(self, method, target):
        request = RequestFactory().post("/")
        request.user = self.user
        getattr(admin.site._registry[Column], method)(request, target)

    def test_admin_column_deletes_remove_the_exceptions_too(self):
        for method in ("delete_model", "delete_queryset"):
            with self.subTest(method=method):
                SwimlaneTrackException.objects.all().delete()
                BoardEvent.objects.all().delete()
                column = Column.objects.create(board=self.board, name=method, position=5)
                self.track(column, self.legal)
                self.track(column, self.docs, 1)
                if not self.ship.stage_tracks.exists():
                    self.track(self.ship, self.docs)
                self.exempt(self.legal)
                self.exempt(self.docs)
                self.admin_delete(
                    method, column if method == "delete_model" else Column.objects.filter(pk=column.pk),
                )
                self.assertEqual(self.exempt_fields(), {self.docs.pk})
                self.assertEqual(self.lane_frames(), [[self.docs.pk]])

    def test_turning_off_deletes_an_exception_already_left_without_a_track(self):
        # What a database written before #2832, or a board import, can hold.
        self.exempt(self.legal)
        self.exempt(self.docs)
        resp = self.turn_off(self.legal)
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertEqual(self.exempt_fields(), {self.docs.pk})
        self.assertEqual(self.lane_frames(), [[self.docs.pk]])

    def test_a_refused_turn_off_keeps_the_exceptions(self):
        self.track(self.build, self.legal)
        self.exempt(self.legal)
        self.assertEqual(self.turn_off(self.legal).status_code, 400)
        self.assertEqual(self.exempt_fields(), {self.legal.pk})
