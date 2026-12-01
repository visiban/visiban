"""Migration 0156 deletes lane exceptions left with no stage track (#2838).

Builds from before #2832 left them behind when a field's last track was
removed; they still exempted lanes from "is satisfied" entry requirements.
"""

import importlib
from unittest import mock

from django.apps import apps as django_apps
from django.test import TestCase

from accounts.models import User
from boards.models import (
    Column, CustomFieldDefinition, StageTrack, Swimlane, SwimlaneTrackException,
)
from boards.tests.conftest import _make_board

MIGRATION = "boards.migrations.0156_delete_trackless_lane_exceptions"


class TracklessExceptionCleanupTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="admin2838", password="pass")
        self.board = _make_board(self.user)
        self.build = Column.objects.create(board=self.board, name="Build", position=0)
        self.lanes = [
            Swimlane.objects.create(board=self.board, name=f"Lane {i}", position=i)
            for i in range(3)
        ]
        self.tracked = self.dimension("Legal", 0)
        self.untracked = self.dimension("Docs", 1)
        StageTrack.objects.create(column=self.build, field_definition=self.tracked, position=0)
        for lane in self.lanes:
            SwimlaneTrackException.objects.create(swimlane=lane, field_definition=self.tracked)
            SwimlaneTrackException.objects.create(swimlane=lane, field_definition=self.untracked)

    def dimension(self, name, position):
        return CustomFieldDefinition.objects.create(
            board=self.board, name=name, field_type="dropdown", choices_json=["Done"],
            is_dimension=True, position=position,
        )

    def run_migration(self):
        importlib.import_module(MIGRATION).delete_trackless(django_apps, None)

    def exempt_fields(self):
        return sorted(SwimlaneTrackException.objects.values_list("field_definition_id", flat=True))

    def test_deletes_only_exceptions_whose_field_has_no_track(self):
        self.run_migration()
        self.assertEqual(self.exempt_fields(), [self.tracked.pk] * 3)

    def test_walks_every_batch(self):
        module = importlib.import_module(MIGRATION)
        with mock.patch.object(module, "BATCH_SIZE", 1):
            module.delete_trackless(django_apps, None)
        self.assertEqual(self.exempt_fields(), [self.tracked.pk] * 3)

    def test_nothing_to_delete_is_a_no_op(self):
        StageTrack.objects.create(column=self.build, field_definition=self.untracked, position=1)
        self.run_migration()
        self.assertEqual(len(self.exempt_fields()), 6)
