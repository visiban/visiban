"""Board export/import carries the 1.3 board settings (#2761).

Time zone, commitment column, swimlane rollup field, health settings, default
preset and each swimlane's default team ride along as additive keys. Import
applies the API's validation, resolves names to the new board's ids, and
drops (and counts) what it cannot resolve.
"""

import datetime
import json

from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import (
    Board, BoardHealthChange, BoardMembership, Card, Column, CustomFieldDefinition, Swimlane, SwimlaneTeamMember,
)
from groups.models import Group, GroupMembership

IMPORT_URL = "/api/v1/boards/import/"


def _file(data):
    return SimpleUploadedFile("b.json", json.dumps(data).encode(), content_type="application/json")


class _Base(TestCase):
    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user(username="own2761", password="pass")
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.board = Board.objects.create(name="Settings", owner=self.user)
        BoardMembership.objects.create(board=self.board, user=self.user, role=BoardMembership.Role.ADMIN)
        self.todo = Column.objects.create(board=self.board, name="To Do", position=0)
        self.doing = Column.objects.create(board=self.board, name="Doing", position=1)
        self.done = Column.objects.create(board=self.board, name="Done", position=2, is_done=True)
        self.lane = Swimlane.objects.create(board=self.board, name="General", position=0)

    def _export(self, board=None):
        resp = self.client.get(f"/api/v1/boards/{(board or self.board).id}/export/?format=json")
        self.assertEqual(resp.status_code, 200)
        return json.loads(resp.content)

    def _import(self, data):
        cache.clear()
        return self.client.post(IMPORT_URL, {"file": _file(data)}, format="multipart")

    def _imported(self, data):
        resp = self._import(data)
        self.assertEqual(resp.status_code, 201, resp.content)
        return Board.objects.get(pk=resp.json()["id"]), resp.json()["import_summary"]["skipped"]


class BoardSettingsRoundTripTests(_Base):
    def test_time_zone_and_preset_round_trip(self):
        Board.objects.filter(pk=self.board.pk).update(time_zone="America/Los_Angeles", default_preset="classic")
        data = self._export()
        self.assertEqual(data["time_zone"], "America/Los_Angeles")
        new, _ = self._imported(data)
        self.assertEqual((new.time_zone, new.default_preset), ("America/Los_Angeles", "classic"))

    def test_commitment_column_round_trips_by_name(self):
        Board.objects.filter(pk=self.board.pk).update(commitment_column_uid=self.doing.uid)
        data = self._export()
        self.assertEqual(data["commitment_column"], "Doing")
        new, skipped = self._imported(data)
        self.assertEqual(new.commitment_column_uid, Column.objects.get(board=new, name="Doing").uid)
        self.assertNotEqual(new.commitment_column_uid, self.doing.uid)
        self.assertEqual(skipped["board_settings"], 0)

    def test_rollup_field_round_trips_by_name(self):
        field = CustomFieldDefinition.objects.create(
            board=self.board, name="Budget", field_type=CustomFieldDefinition.FieldType.NUMBER,
        )
        Board.objects.filter(pk=self.board.pk).update(swimlane_rollup_field=field)
        data = self._export()
        self.assertEqual(data["swimlane_rollup_field"], "Budget")
        new, skipped = self._imported(data)
        self.assertEqual(new.swimlane_rollup_field.name, "Budget")
        self.assertEqual(new.swimlane_rollup_field.board_id, new.pk)
        self.assertEqual(skipped["board_settings"], 0)

    def test_health_settings_round_trip_without_history(self):
        Board.objects.filter(pk=self.board.pk).update(
            health_status="at_risk", health_status_note="Waiting on vendor", health_review_days=14,
            health_auto_enabled=True, health_off_track_cards=5,
        )
        data = self._export()
        new, _ = self._imported(data)
        self.assertEqual(new.health_status, "at_risk")
        self.assertEqual(new.health_status_note, "Waiting on vendor")
        self.assertEqual(new.health_review_days, 14)
        self.assertTrue(new.health_auto_enabled)
        self.assertEqual(new.health_off_track_cards, 5)
        # Attributed to the importer, and no history row is written.
        self.assertEqual(new.health_status_changed_by, self.user)
        self.assertIsNotNone(new.health_status_changed_at)
        self.assertFalse(BoardHealthChange.objects.filter(board=new).exists())

    def test_auto_health_is_computed_after_import_and_pin_is_untouched(self):
        # The flag arrives set, so import computes once the cards exist (#2245
        # parity). Two overdue open cards meet the off-track threshold of 2.
        Board.objects.filter(pk=self.board.pk).update(
            health_status="at_risk", health_auto_enabled=True, health_off_track_cards=2,
        )
        past = datetime.date.today() - datetime.timedelta(days=30)
        for i in range(2):
            Card.objects.create(
                board=self.board, column=self.todo, swimlane=self.lane, title=f"Late {i}",
                created_by=self.user, position=i, due_date=past,
            )
        new, _ = self._imported(self._export())
        lane = Swimlane.objects.get(board=new, name="General")
        self.assertEqual(lane.computed_health_status, "off_track")
        self.assertIsNotNone(lane.health_computed_at)
        new.refresh_from_db()
        self.assertEqual(new.health_status, "at_risk")  # the manual pin is not overwritten
        self.assertEqual(new.computed_health_status, "off_track")
        self.assertIsNotNone(new.health_computed_at)

    def test_file_cannot_attribute_the_health_pin_to_someone_else(self):
        data = self._export()
        data.update(health_status="on_track", health_status_changed_by="someone", health_status_changed_at="2001-01-01")
        new, _ = self._imported(data)
        self.assertEqual(new.health_status_changed_by, self.user)
        self.assertGreater(new.health_status_changed_at.year, 2020)


class AbsentInputTests(_Base):
    """#1075: absent keys import with defaults; the same file minus the keys is fine."""

    KEYS = (
        "time_zone", "commitment_column", "swimlane_rollup_field", "default_preset", "health_status",
        "health_status_note", "health_review_days", "health_auto_enabled", "health_off_track_cards",
    )

    def test_older_file_without_the_keys_imports_with_defaults(self):
        data = self._export()
        for key in self.KEYS:
            del data[key]
        for sw in data["swimlanes"]:
            sw.pop("default_team", None)
        new, skipped = self._imported(data)
        self.assertIsNone(new.time_zone)
        self.assertIsNone(new.commitment_column_uid)
        self.assertIsNone(new.swimlane_rollup_field)
        self.assertIsNone(new.default_preset)
        self.assertIsNone(new.health_status)
        self.assertIsNone(new.health_review_days)
        self.assertFalse(new.health_auto_enabled)
        self.assertEqual(new.health_off_track_cards, 3)
        self.assertFalse(SwimlaneTeamMember.objects.filter(swimlane__board=new).exists())
        self.assertEqual((skipped["team_members"], skipped["board_settings"]), (0, 0))

    def test_null_values_are_the_defaults(self):
        data = self._export()
        for key in self.KEYS:
            if key not in ("health_auto_enabled", "health_off_track_cards"):
                data[key] = None
        new, _ = self._imported(data)
        self.assertIsNone(new.time_zone)
        self.assertIsNone(new.health_status)

    def test_note_without_a_status_is_not_stored(self):
        data = self._export()
        data.update(health_status=None, health_status_note="orphan note")
        new, _ = self._imported(data)
        self.assertIsNone(new.health_status_note)

    def test_empty_time_zone_means_utc(self):
        data = self._export()
        data["time_zone"] = ""
        new, _ = self._imported(data)
        self.assertIsNone(new.time_zone)


class InvalidValueTests(_Base):
    def test_invalid_values_are_refused_like_the_api(self):
        bad = {
            "time_zone": ["Not/AZone", "localtime", "europe/london", 5],
            "default_preset": ["nope", "", 7],
            "health_status": ["fine", "", 3],
            "health_review_days": [0, 366, "7", True],
            "health_auto_enabled": ["yes", 1],
            "health_off_track_cards": [0, 1001, True],
            "commitment_column": [5, ["Doing"]],
            "swimlane_rollup_field": [5, {"a": 1}],
        }
        for key, values in bad.items():
            for value in values:
                with self.subTest(key=key, value=value):
                    data = self._export()
                    data[key] = value
                    before = Board.objects.count()
                    resp = self._import(data)
                    self.assertEqual(resp.status_code, 400, resp.content)
                    self.assertIn(key, resp.json()["detail"])
                    self.assertEqual(Board.objects.count(), before)

    def test_invalid_note_is_refused(self):
        for label, note in {"too long": "x" * 281, "NUL": "a\x00b", "not a string": 4}.items():
            with self.subTest(label):
                data = self._export()
                data.update(health_status="on_track", health_status_note=note)
                self.assertEqual(self._import(data).status_code, 400)

    def test_note_whitespace_is_flattened_like_the_api(self):
        data = self._export()
        data.update(health_status="on_track", health_status_note="  two\nlines \t here ")
        new, _ = self._imported(data)
        self.assertEqual(new.health_status_note, "two lines here")

    def test_bad_default_team_shapes_are_refused(self):
        for value in ("alice", [1], [""], [f"u{i}" for i in range(51)]):
            with self.subTest(value=value):
                data = self._export()
                data["swimlanes"][0]["default_team"] = value
                self.assertEqual(self._import(data).status_code, 400)


class DanglingReferenceTests(_Base):
    def test_unknown_or_done_commitment_column_is_dropped_and_counted(self):
        for name in ("Nope", "Done"):
            with self.subTest(name=name):
                data = self._export()
                data["commitment_column"] = name
                new, skipped = self._imported(data)
                self.assertIsNone(new.commitment_column_uid)
                self.assertEqual(skipped["board_settings"], 1)

    def test_unknown_or_non_number_rollup_field_is_dropped_and_counted(self):
        CustomFieldDefinition.objects.create(
            board=self.board, name="Owner", field_type=CustomFieldDefinition.FieldType.TEXT,
        )
        for name in ("Nope", "Owner"):
            with self.subTest(name=name):
                data = self._export()
                data["swimlane_rollup_field"] = name
                new, skipped = self._imported(data)
                self.assertIsNone(new.swimlane_rollup_field)
                self.assertEqual(skipped["board_settings"], 1)


class DefaultTeamTests(_Base):
    def setUp(self):
        super().setUp()
        self.mate = User.objects.create_user(username="Mate2761", password="pass")
        self.stranger = User.objects.create_user(username="stranger2761", password="pass")
        group = Group.objects.create(name="Shared", owner=self.user)
        GroupMembership.objects.create(group=group, user=self.user, role=GroupMembership.Role.ADMIN)
        GroupMembership.objects.create(group=group, user=self.mate, role=GroupMembership.Role.MEMBER)
        BoardMembership.objects.create(board=self.board, user=self.mate, role=BoardMembership.Role.MEMBER)
        SwimlaneTeamMember.objects.create(swimlane=self.lane, user=self.user)
        SwimlaneTeamMember.objects.create(swimlane=self.lane, user=self.mate)

    def test_export_lists_usernames_in_team_order(self):
        self.assertEqual(self._export()["swimlanes"][0]["default_team"], ["own2761", "Mate2761"])

    def test_viewer_export_also_carries_the_team(self):
        # The public swimlane serializer shows the team to every board role.
        viewer = User.objects.create_user(username="viewer2761", password="pass")
        BoardMembership.objects.create(board=self.board, user=viewer, role=BoardMembership.Role.VIEWER)
        Board.objects.filter(pk=self.board.pk).update(export_min_role="viewer")
        self.client.force_authenticate(viewer)
        self.assertEqual(self._export()["swimlanes"][0]["default_team"], ["own2761", "Mate2761"])

    def test_stale_team_rows_are_not_exported(self):
        # A row for someone no longer listed on the board (demoted or removed
        # without pruning) must not leak a username.
        BoardMembership.objects.filter(board=self.board, user=self.mate).update(
            role=BoardMembership.Role.VIEWER,
        )
        SwimlaneTeamMember.objects.create(swimlane=self.lane, user=self.stranger)
        self.assertEqual(self._export()["swimlanes"][0]["default_team"], ["own2761"])

    def test_deactivated_listed_member_is_not_exported(self):
        # Still a listed team member and board member, but deactivated: the
        # export's is_active filter is the only guard (the assignable-member
        # set does not check it).
        self.mate.is_active = False
        self.mate.save()
        self.assertEqual(self._export()["swimlanes"][0]["default_team"], ["own2761"])

    def test_round_trip_keeps_order(self):
        new, skipped = self._imported(self._export())
        lane = Swimlane.objects.get(board=new, name="General")
        self.assertEqual(
            list(lane.team_members.values_list("user__username", flat=True)), ["own2761", "Mate2761"],
        )
        self.assertEqual(skipped["team_members"], 0)

    def test_unmatched_user_is_dropped_and_counted(self):
        data = self._export()
        data["swimlanes"][0]["default_team"] = ["own2761", "stranger2761", "ghost2761", "mate2761"]
        new, skipped = self._imported(data)
        lane = Swimlane.objects.get(board=new, name="General")
        # Case-insensitive like assignees; a user the importer shares nothing with is not resolved.
        self.assertEqual(
            list(lane.team_members.values_list("user__username", flat=True)), ["own2761", "Mate2761"],
        )
        self.assertEqual(skipped["team_members"], 2)

    def test_repeated_name_is_one_row_and_not_counted(self):
        data = self._export()
        data["swimlanes"][0]["default_team"] = ["own2761", "OWN2761"]
        new, skipped = self._imported(data)
        self.assertEqual(SwimlaneTeamMember.objects.filter(swimlane__board=new).count(), 1)
        self.assertEqual(skipped["team_members"], 0)

    def test_export_query_count_does_not_grow_with_team_size(self):
        def count():
            with CaptureQueriesContext(connection) as ctx:
                self._export()
            return len(ctx)

        baseline = count()
        for i in range(5):
            u = User.objects.create_user(username=f"extra{i}_2761", password="pass")
            BoardMembership.objects.create(board=self.board, user=u, role=BoardMembership.Role.MEMBER)
            SwimlaneTeamMember.objects.create(swimlane=self.lane, user=u)
        extra_lane = Swimlane.objects.create(board=self.board, name="Second", position=1)
        SwimlaneTeamMember.objects.create(swimlane=extra_lane, user=self.mate)
        self.assertEqual(count(), baseline)
