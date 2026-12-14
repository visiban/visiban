"""PUT /columns/{id}/configuration/: all or nothing (#3116), audited (#3117)."""

import threading
from unittest import skipUnless
from unittest.mock import patch

from django.contrib.admin.sites import AdminSite
from django.db import connection, connections
from django.test import RequestFactory, TestCase, TransactionTestCase
from rest_framework.test import APIClient

from accounts.models import User
from boards import broadcast as _broadcast
from boards.admin import ColumnAdmin, SwimlaneAdmin
from boards.models import (
    Board, BoardMembership, BoardSettingChange, Card, CardGateTransition, Column,
    ColumnEntryRequirement, CustomFieldDefinition, CustomFieldSet, StageTrack, SubColumn, Swimlane,
    SwimlaneTrackException,
)
from boards.tests.conftest import _make_board
from boards.tests.lock_wait import assert_blocked_on_lock


def _url(board, column):
    return f"/api/v1/boards/{board.pk}/columns/{column.pk}/configuration/"


class _Fixture:
    def make(self):
        self.user = User.objects.create_user(username="admin3116", password="pass")
        self.board = _make_board(self.user)
        self.stage = Column.objects.create(board=self.board, name="Build", position=0)
        self.done = Column.objects.create(board=self.board, name="Done", position=1)
        self.subs = [
            SubColumn.objects.create(column=self.stage, position=i, name=n)
            for i, n in enumerate(["Doing", "Review", "Ready"])
        ]
        self.lane = Swimlane.objects.create(board=self.board, name="Lane", position=0)
        # Both past "Review": removing it walks each back one, archived too.
        self.active = Card.objects.create(
            board=self.board, column=self.stage, swimlane=self.lane, title="A",
            created_by=self.user, position=0, gates_passed=1,
        )
        self.archived = Card.objects.create(
            board=self.board, column=self.stage, swimlane=self.lane, title="B",
            created_by=self.user, position=1, gates_passed=1,
        )
        Card.objects.filter(pk=self.archived.pk).update(archived_at="2026-12-01T00:00:00Z")

    def track_qa(self, column=None):
        """A dimension field tracked by the stage, marked not applicable in the lane."""
        qa = CustomFieldDefinition.objects.create(
            board=self.board, name="QA", field_type="dropdown", choices_json=["Done", "Not applicable"],
            is_dimension=True, position=0,
        )
        StageTrack.objects.create(column=column or self.stage, field_definition=qa, position=0)
        return qa

    def full_body(self):
        return {
            "column": {"name": "Build it", "wip_limit": 4, "policy": {"v": 1, "done": ["Reviewed"]}},
            "stage": {
                "sub_columns": [{"id": self.subs[0].pk, "name": "Doing"}, {"id": self.subs[2].pk, "name": "Ready"}],
                "tracks": ["qa"],
                "not_applicable": [{"swimlane_id": self.lane.pk, "field_id": "qa"}],
            },
            "tracks_fields": [{"ref": "qa", "name": "QA"}],
        }

    def snapshot(self):
        col = Column.objects.get(pk=self.stage.pk)
        return {
            "column": (col.name, col.wip_limit, col.policy, col.is_done),
            "subs": list(SubColumn.objects.filter(column=self.stage).order_by("position").values_list("pk", "name")),
            "tracks": list(StageTrack.objects.filter(column=self.stage).values_list("field_definition_id", flat=True)),
            "fields": CustomFieldDefinition.objects.filter(board=self.board).count(),
            "exceptions": SwimlaneTrackException.objects.count(),
            "cards": list(Card.objects.filter(column=self.stage).order_by("pk").values_list("gates_passed", "version")),
            "transitions": CardGateTransition.objects.count(),
            "audit": BoardSettingChange.objects.count(),
        }


class ColumnConfigurationTests(_Fixture, TestCase):
    def setUp(self):
        patcher = patch("boards.broadcast.broadcast_board_event")
        self.broadcast = patcher.start()
        self.addCleanup(patcher.stop)
        self.make()
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def put(self, body, column=None):
        return self.client.put(_url(self.board, column or self.stage), body, format="json")

    def test_saves_every_section_in_one_request(self):
        with patch("boards.services.stages._broadcast.record_board_event", wraps=_broadcast.record_board_event) as rec, \
                self.captureOnCommitCallbacks(execute=False) as callbacks:
            resp = self.put(self.full_body())
        self.assertEqual(resp.status_code, 200, resp.data)
        # Deferred: nothing reached the socket layer before commit.
        self.broadcast.assert_not_called()
        for cb in callbacks:
            cb()
        events = [c.args[1] for c in rec.call_args_list]
        self.assertEqual(events.count(_broadcast.EVT_COLUMN_UPDATED), 1, events)
        self.assertIn(_broadcast.EVT_CUSTOM_FIELD_CREATED, events)
        self.assertIn(_broadcast.EVT_SWIMLANE_UPDATED, events)
        col = Column.objects.get(pk=self.stage.pk)
        self.assertEqual((col.name, col.wip_limit), ("Build it", 4))
        self.assertEqual([s["name"] for s in resp.data["column"]["sub_columns"]], ["Doing", "Ready"])
        qa = CustomFieldDefinition.objects.get(board=self.board, name="QA")
        self.assertTrue(qa.is_dimension)
        self.assertEqual(list(StageTrack.objects.filter(column=col).values_list("field_definition_id", flat=True)), [qa.pk])
        self.assertTrue(SwimlaneTrackException.objects.filter(swimlane=self.lane, field_definition=qa).exists())
        by_id = {r["id"]: r for r in resp.data["remapped"]}
        self.assertEqual(by_id[self.active.pk]["archived"], False)
        self.assertEqual(by_id[self.archived.pk]["archived"], True)
        self.assertEqual(by_id[self.active.pk]["gates_passed"], 0)
        # #3117: stage and policy rows, named by the column's uid.
        settings = set(BoardSettingChange.objects.values_list("setting", flat=True))
        self.assertEqual(settings, {f"column:{col.uid}:stage", f"column:{col.uid}:policy"})
        stage_row = BoardSettingChange.objects.get(setting=f"column:{col.uid}:stage")
        self.assertEqual(stage_row.old_value, "Doing > Review > Ready")
        self.assertTrue(stage_row.new_value.startswith("Doing > Ready · tracks: QA · 1 lane exception "), stage_row.new_value)
        # Both cards' own sub-column was removed: each really moved (#3116).
        self.assertEqual({r["moved"] for r in resp.data["remapped"]}, {True})

    def test_errors_from_every_section_come_back_together_as_lists(self):
        before = self.snapshot()
        resp = self.put({"column": {"name": ""}, "stage": {"sub_columns": [{"name": "Only"}], "tracks": ["nope"]}})
        self.assertEqual(resp.status_code, 400)
        self.assertIsInstance(resp.data["column"]["name"], list)
        self.assertIsInstance(resp.data["stage"]["sub_columns"], list)
        self.assertIsInstance(resp.data["stage"]["tracks"], list)
        self.assertEqual(self.snapshot(), before)

    def test_shape_errors(self):
        for body, key in (
            ({}, "column"),
            ({"column": [], "stage": []}, "stage"),
            ({"column": {}, "extra": 1}, "extra"),
            ({"column": {}, "tracks_fields": [{"name": "X"}]}, "tracks_fields"),
            ({"column": {}, "base": []}, "base"),
            ({"column": {}, "base": {"column": {"nope": 1}}}, "base"),
            ({"column": {}, "stage": {"bogus": []}}, "stage"),
            ({"column": {}, "stage": {"tracks": 5}, "tracks_fields": [{"ref": "a", "name": "A"}]}, "stage"),
            ({"column": {}, "stage": {"tracks": [2**63]}, "tracks_fields": [{"ref": "a", "name": "A"}]}, "stage"),
            ({"column": {}, "tracks_fields": [{"id": 2**63, "name": "A"}]}, "tracks_fields"),
        ):
            with self.subTest(body=body):
                resp = self.put(body)
                self.assertEqual(resp.status_code, 400, resp.data)
                self.assertIn(key, resp.data)

    def test_any_failure_leaves_everything_unchanged(self):
        """A failure at each step rolls back the column, stage, tracks and cards."""
        steps = [
            "boards.services.column_config._resolve_refs",  # after track creation
            "boards.services.stages.CardGateTransition.objects.bulk_create",  # card remap
            "boards.services.setting_changes.record_column_stage_change",
            "boards.services.column_config.update_column_fields",
            "boards.services.stages._broadcast_stage",
        ]
        self.client.raise_request_exception = False
        for target in steps:
            with self.subTest(step=target):
                before = self.snapshot()
                with patch(target, side_effect=RuntimeError("injected")):
                    resp = self.put(self.full_body())
                self.assertEqual(resp.status_code, 500)
                self.assertEqual(self.snapshot(), before)

    def test_track_creation_failure_is_a_400_and_nothing_is_saved(self):
        before = self.snapshot()
        body = self.full_body()
        body["tracks_fields"] = [{"ref": "qa", "name": "x" * 500}]
        resp = self.put(body)
        self.assertEqual(resp.status_code, 400)
        self.assertIn("tracks_fields", resp.data)
        self.assertEqual(self.snapshot(), before)

    def test_base_mismatch_is_a_409_naming_the_current_value(self):
        before = self.snapshot()
        resp = self.put({"column": {"name": "Mine"}, "base": {"column": {"name": "Old name"}}})
        self.assertEqual(resp.status_code, 409)
        self.assertEqual(resp.data["code"], "configuration_conflict")
        self.assertEqual(resp.data["conflicts"]["column"]["name"], {"current": "Build", "base": "Old name"})
        self.assertEqual(self.snapshot(), before)
        resp = self.put({
            "column": {}, "stage": {"sub_columns": []},
            "base": {"stage": {"sub_columns": [{"id": self.subs[0].pk, "name": "Doing"}]}},
        })
        self.assertEqual(resp.status_code, 409)
        self.assertIn("sub_columns", resp.data["conflicts"]["stage"])
        self.assertEqual(self.snapshot(), before)

    def test_matching_base_saves(self):
        resp = self.put({
            "column": {"name": "Mine"},
            "base": {
                "column": {"name": "Build", "wip_limit": None},
                "stage": {"sub_columns": [{"id": s.pk, "name": s.name} for s in self.subs], "tracks": []},
            },
        })
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertEqual(Column.objects.get(pk=self.stage.pk).name, "Mine")

    def test_rename_a_track_field_in_the_same_save(self):
        resp = self.put({"column": {}, "stage": {"tracks": ["rv"]}, "tracks_fields": [{"ref": "rv", "name": "Review"}]})
        self.assertEqual(resp.status_code, 200, resp.data)
        field = CustomFieldDefinition.objects.get(board=self.board, name="Review")
        resp = self.put({"column": {}, "tracks_fields": [{"id": field.pk, "name": "Peer review"}]})
        self.assertEqual(resp.status_code, 200, resp.data)
        field.refresh_from_db()
        self.assertEqual(field.name, "Peer review")
        resp = self.put({"column": {}, "tracks_fields": [{"id": 999999, "name": "X"}]})
        self.assertEqual(resp.status_code, 400)

    def test_reorder_plus_remove_is_refused_before_any_write(self):
        before = self.snapshot()
        resp = self.put({"column": {"name": "Renamed"}, "stage": {"sub_columns": [
            {"id": self.subs[2].pk, "name": "Ready"}, {"id": self.subs[0].pk, "name": "Doing"},
        ]}})
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(resp.data["stage"]["sub_columns"], ["Reorder and remove sub-columns in separate saves"])
        self.assertEqual(self.snapshot(), before)

    def test_base_lane_exceptions_mismatch_is_a_409(self):
        """A save replaces every lane exception, so ``base`` covers them (#3116)."""
        qa = self.track_qa()
        other = Swimlane.objects.create(board=self.board, name="Other", position=1)
        SwimlaneTrackException.objects.create(swimlane=self.lane, field_definition=qa, created_by=self.user)
        before = self.snapshot()
        # Another admin marked Lane not applicable after this client read the stage.
        resp = self.put({
            "column": {}, "stage": {"not_applicable": [{"swimlane_id": other.pk, "field_id": qa.pk}]},
            "base": {"stage": {"not_applicable": []}},
        })
        self.assertEqual(resp.status_code, 409, resp.data)
        self.assertEqual(
            resp.data["conflicts"]["stage"]["not_applicable"],
            {"current": [{"swimlane_id": self.lane.pk, "field_id": qa.pk}], "base": []},
        )
        self.assertEqual(self.snapshot(), before)
        # A matching base saves, in any order.
        SwimlaneTrackException.objects.create(swimlane=other, field_definition=qa, created_by=self.user)
        seen = [{"swimlane_id": other.pk, "field_id": qa.pk}, {"swimlane_id": self.lane.pk, "field_id": qa.pk}]
        resp = self.put({
            "column": {}, "stage": {"not_applicable": []}, "base": {"stage": {"not_applicable": seen}},
        })
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertFalse(SwimlaneTrackException.objects.exists())
        for bad in ("x", [{"swimlane_id": "1", "field_id": qa.pk}], [{"swimlane_id": 1}]):
            resp = self.put({"column": {}, "base": {"stage": {"not_applicable": bad}}})
            self.assertEqual(resp.status_code, 400, bad)
            self.assertIn("not_applicable", resp.data["base"]["stage"])

    def test_reorder_only_moves_no_card(self):
        """A pure reorder re-indexes cards but none changes sub-column (#3116)."""
        a, b, c = self.subs
        resp = self.put({"column": {}, "stage": {"sub_columns": [
            {"id": b.pk, "name": b.name}, {"id": a.pk, "name": a.name}, {"id": c.pk, "name": c.name},
        ]}})
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertEqual(len(resp.data["remapped"]), 2)
        self.assertEqual({(r["gates_passed"], r["moved"]) for r in resp.data["remapped"]}, {(0, False)})

    def test_lane_exception_edit_alone_writes_a_stage_row(self):
        """#3117: lane exceptions are part of the audited stage."""
        qa = self.track_qa()
        resp = self.put({"column": {}, "stage": {"not_applicable": [{"swimlane_id": self.lane.pk, "field_id": qa.pk}]}})
        self.assertEqual(resp.status_code, 200, resp.data)
        row = BoardSettingChange.objects.get()
        self.assertEqual(row.setting, f"column:{self.stage.uid}:stage")
        self.assertEqual(row.old_value, "Doing > Review > Ready · tracks: QA")
        self.assertRegex(row.new_value, r"^Doing > Review > Ready · tracks: QA · 1 lane exception [0-9a-f]{8}$")
        # The same exceptions again is no change.
        self.put({"column": {}, "stage": {"not_applicable": [{"swimlane_id": self.lane.pk, "field_id": qa.pk}]}})
        self.assertEqual(BoardSettingChange.objects.count(), 1)

    def test_is_done_audit_and_the_commitment_case_writes_one_row(self):
        resp = self.put({"column": {"is_done": True}}, column=self.done)
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertEqual(
            list(BoardSettingChange.objects.values_list("setting", "old_value", "new_value")),
            [(f"column:{self.done.uid}:is_done", "false", "true")],
        )
        BoardSettingChange.objects.all().delete()
        Board.objects.filter(pk=self.board.pk).update(commitment_column_uid=self.stage.uid)
        resp = self.put({"column": {"is_done": True}})
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertEqual(
            list(BoardSettingChange.objects.values_list("setting", "old_value", "new_value")),
            [("commitment_column_uid", self.stage.uid, "")],
        )


class OldEndpointAuditTests(_Fixture, TestCase):
    """The per-field endpoints keep working and audit too (#3117)."""

    def setUp(self):
        patcher = patch("boards.broadcast.broadcast_board_event")
        patcher.start()
        self.addCleanup(patcher.stop)
        self.make()
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def settings(self):
        return list(BoardSettingChange.objects.order_by("pk").values_list("setting", flat=True))

    def test_patch_audits_is_done_and_policy(self):
        resp = self.client.patch(
            f"/api/v1/boards/{self.board.pk}/columns/{self.done.pk}/",
            {"is_done": True, "policy": {"v": 1, "entry": ["Has an owner"]}}, format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.data)
        uid = self.done.uid
        self.assertEqual(sorted(self.settings()), [f"column:{uid}:is_done", f"column:{uid}:policy"])
        row = BoardSettingChange.objects.get(setting=f"column:{uid}:policy")
        self.assertEqual(row.old_value, "")
        self.assertTrue(row.new_value.startswith("advisory · entry 1 · done 0 · "))
        # A save that changes nothing audited writes nothing.
        self.client.patch(f"/api/v1/boards/{self.board.pk}/columns/{self.done.pk}/", {"color": "#123456"}, format="json")
        self.assertEqual(len(self.settings()), 2)

    def test_admin_save_model_audits_changes_but_not_an_added_column(self):
        """Django admin edits are audited as the PATCH is (#3117); an add is not a change.

        The REST create writes no setting row, so the admin add path must not
        either, even for a column created done or with a policy.
        """
        staff = User.objects.create_superuser(username="staff3117", password="pass", email="s3117@x.test")
        request = RequestFactory().post("/")
        request.user = staff
        admin = ColumnAdmin(Column, AdminSite())
        added = Column(board=self.board, name="Shipped", position=5, is_done=True, policy={"v": 1, "entry": ["Owner"]})
        admin.save_model(request, added, form=None, change=False)
        self.assertEqual(self.settings(), [])
        column = Column.objects.get(pk=self.done.pk)
        column.is_done = True
        column.policy = {"v": 1, "entry": ["Has an owner"]}
        admin.save_model(request, column, form=None, change=True)
        uid = self.done.uid
        self.assertEqual(sorted(self.settings()), [f"column:{uid}:is_done", f"column:{uid}:policy"])
        row = BoardSettingChange.objects.get(setting=f"column:{uid}:is_done")
        self.assertEqual(row.actor, staff)
        # An unchanged second save writes nothing more.
        admin.save_model(request, Column.objects.get(pk=self.done.pk), form=None, change=True)
        self.assertEqual(len(self.settings()), 2)

    def test_stage_put_audits_the_stage(self):
        resp = self.client.put(
            f"/api/v1/boards/{self.board.pk}/columns/{self.stage.pk}/stage/", {"sub_columns": []}, format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.data)
        row = BoardSettingChange.objects.get()
        self.assertEqual(
            (row.setting, row.old_value, row.new_value), (f"column:{self.stage.uid}:stage", "Doing > Review > Ready", ""),
        )

    def _shared_field(self):
        """QA tracked by both columns: one exception list, two stages."""
        qa = self.track_qa()
        StageTrack.objects.create(column=self.done, field_definition=qa, position=0)
        return qa

    def _assert_both_stages_audited(self):
        self.assertEqual(
            sorted(self.settings()),
            sorted([f"column:{self.stage.uid}:stage", f"column:{self.done.uid}:stage"]),
        )
        other = BoardSettingChange.objects.get(setting=f"column:{self.done.uid}:stage")
        self.assertEqual(other.old_value, "plain · tracks: QA")
        self.assertTrue(other.new_value.startswith("plain · tracks: QA · 1 lane exception "))
        self.assertEqual(other.actor, self.user)

    def test_exception_edit_audits_every_column_tracking_the_field(self):
        """#3117: exceptions are per (lane, field), so the other column changes too."""
        qa = self._shared_field()
        body = {"not_applicable": [{"swimlane_id": self.lane.pk, "field_id": qa.pk}]}
        url = f"/api/v1/boards/{self.board.pk}/columns/{self.stage.pk}/stage/"
        self.assertEqual(self.client.put(url, body, format="json").status_code, 200)
        self._assert_both_stages_audited()
        # The same set again changes neither.
        self.client.put(url, body, format="json")
        self.assertEqual(len(self.settings()), 2)

    def test_configuration_exception_edit_audits_every_column_tracking_the_field(self):
        qa = self._shared_field()
        resp = self.client.put(
            _url(self.board, self.stage),
            {"column": {}, "stage": {"not_applicable": [{"swimlane_id": self.lane.pk, "field_id": qa.pk}]}},
            format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.data)
        self._assert_both_stages_audited()

    def test_admin_entry_enforcement_edit_audits_the_requirements(self):
        staff = User.objects.create_superuser(username="staff3117e", password="pass", email="e3117@x.test")
        request = RequestFactory().post("/")
        request.user = staff
        admin = ColumnAdmin(Column, AdminSite())
        column = Column.objects.get(pk=self.done.pk)
        column.entry_enforcement = "block"
        admin.save_model(request, column, form=None, change=True)
        row = BoardSettingChange.objects.get()
        self.assertEqual(
            (row.setting, row.old_value, row.actor),
            (f"column:{self.done.uid}:entry_requirements", "", staff),
        )
        self.assertTrue(row.new_value.startswith("block · 0 requirements · "))
        admin.save_model(request, Column.objects.get(pk=self.done.pk), form=None, change=True)
        self.assertEqual(BoardSettingChange.objects.count(), 1)

    def _admin_lane_delete(self, bulk):
        qa = self.track_qa()
        lane = Swimlane.objects.create(board=self.board, name="Ops", position=1)
        SwimlaneTrackException.objects.create(swimlane=lane, field_definition=qa, created_by=self.user)
        plain = Swimlane.objects.create(board=self.board, name="Plain", position=2)
        staff = User.objects.create_superuser(username="staff3117d", password="pass", email="d3117@x.test")
        request = RequestFactory().post("/")
        request.user = staff
        admin = SwimlaneAdmin(Swimlane, AdminSite())
        if bulk:
            admin.delete_queryset(request, Swimlane.objects.filter(pk__in=[lane.pk, plain.pk]))
        else:
            admin.delete_model(request, plain)
            self.assertEqual(self.settings(), [])
            admin.delete_model(request, lane)
        self.assertFalse(Swimlane.objects.filter(pk__in=[lane.pk, plain.pk]).exists())
        row = BoardSettingChange.objects.get()
        self.assertEqual(
            (row.setting, row.new_value, row.actor),
            (f"column:{self.stage.uid}:stage", "Doing > Review > Ready · tracks: QA", staff),
        )
        self.assertIn(" · 1 lane exception ", row.old_value)

    def test_admin_swimlane_delete_audits_the_stage(self):
        self._admin_lane_delete(bulk=False)

    def test_admin_bulk_swimlane_delete_audits_the_stage(self):
        self._admin_lane_delete(bulk=True)

    def test_entry_requirements_put_audits_the_requirements(self):
        field = CustomFieldDefinition.objects.create(board=self.board, name="Owner", field_type="text", position=0)
        url = f"/api/v1/boards/{self.board.pk}/columns/{self.done.pk}/entry-requirements/"
        resp = self.client.put(url, {"requirements": [{"field_uid": field.uid, "operator": "filled"}]}, format="json")
        self.assertEqual(resp.status_code, 200, resp.data)
        row = BoardSettingChange.objects.get()
        self.assertEqual(row.setting, f"column:{self.done.uid}:entry_requirements")
        self.assertEqual(row.old_value, "")
        self.assertTrue(row.new_value.startswith("warn · 1 requirement · "))
        # The same list again is no change.
        self.client.put(url, {"requirements": [{"field_uid": field.uid, "operator": "filled"}]}, format="json")
        self.assertEqual(BoardSettingChange.objects.count(), 1)

    def test_dimension_field_delete_audits_the_columns_it_changes(self):
        """#3117: the delete cascades into tracks, lane exceptions and requirements."""
        qa = self.track_qa()
        SwimlaneTrackException.objects.create(swimlane=self.lane, field_definition=qa, created_by=self.user)
        ColumnEntryRequirement.objects.create(column=self.done, field_definition=qa, operator="satisfied")
        Column.objects.filter(pk=self.done.pk).update(entry_enforcement="warn")
        resp = self.client.delete(f"/api/v1/boards/{self.board.pk}/custom-fields/{qa.pk}/")
        self.assertEqual(resp.status_code, 204)
        self.assertEqual(
            sorted(self.settings()),
            sorted([f"column:{self.stage.uid}:stage", f"column:{self.done.uid}:entry_requirements"]),
        )
        stage = BoardSettingChange.objects.get(setting=f"column:{self.stage.uid}:stage")
        self.assertTrue(stage.old_value.startswith("Doing > Review > Ready · tracks: QA · 1 lane exception "))
        self.assertEqual(stage.new_value, "Doing > Review > Ready")
        req = BoardSettingChange.objects.get(setting=f"column:{self.done.uid}:entry_requirements")
        self.assertTrue(req.old_value.startswith("warn · 1 requirement · "))
        self.assertTrue(req.new_value.startswith("warn · 0 requirements · "))
        self.assertEqual(req.actor, self.user)

    def test_field_set_delete_audits_the_requirements_it_removes(self):
        field_set = CustomFieldSet.objects.create(board=self.board, name="Release", position=0)
        ColumnEntryRequirement.objects.create(column=self.done, field_set=field_set, operator="set_complete")
        resp = self.client.delete(f"/api/v1/boards/{self.board.pk}/field-sets/{field_set.pk}/")
        self.assertEqual(resp.status_code, 204)
        self.assertEqual(self.settings(), [f"column:{self.done.uid}:entry_requirements"])

    def test_swimlane_delete_audits_the_stage_its_exceptions_leave(self):
        qa = self.track_qa()
        lane = Swimlane.objects.create(board=self.board, name="Ops", position=1)
        SwimlaneTrackException.objects.create(swimlane=lane, field_definition=qa, created_by=self.user)
        resp = self.client.delete(f"/api/v1/boards/{self.board.pk}/swimlanes/{lane.pk}/")
        self.assertEqual(resp.status_code, 204)
        row = BoardSettingChange.objects.get()
        self.assertEqual((row.setting, row.new_value), (f"column:{self.stage.uid}:stage", "Doing > Review > Ready · tracks: QA"))
        # A lane with no exceptions writes nothing.
        plain = Swimlane.objects.create(board=self.board, name="Plain", position=2)
        self.client.delete(f"/api/v1/boards/{self.board.pk}/swimlanes/{plain.pk}/")
        self.assertEqual(BoardSettingChange.objects.count(), 1)


class ColumnConfigurationAuthorizationTests(_Fixture, TestCase):
    """Board admin only; an absent subject (board, column, membership) denies."""

    def setUp(self):
        self.make()
        self.client = APIClient()

    def as_role(self, role):
        user = User.objects.create_user(username=f"u3116{role}", password="pass")
        BoardMembership.objects.create(board=self.board, user=user, role=role)
        self.client.force_authenticate(user)

    def test_roles_below_admin_are_refused_before_the_body_is_read(self):
        for role in (BoardMembership.Role.MEMBER, BoardMembership.Role.COLLABORATOR, BoardMembership.Role.VIEWER):
            with self.subTest(role=role):
                self.as_role(role)
                resp = self.client.put(_url(self.board, self.stage), {"column": {"name": ""}}, format="json")
                self.assertEqual(resp.status_code, 403)
        self.assertEqual(Column.objects.get(pk=self.stage.pk).name, "Build")

    def test_absent_subject_denies(self):
        outsider = User.objects.create_user(username="out3116", password="pass")
        self.client.force_authenticate(outsider)
        self.assertEqual(self.client.put(_url(self.board, self.stage), {"column": {}}, format="json").status_code, 404)
        self.client.force_authenticate(self.user)
        other = _make_board(self.user, name="Other")
        foreign = Column.objects.create(board=other, name="Elsewhere", position=0)
        self.assertEqual(self.client.put(_url(self.board, foreign), {"column": {}}, format="json").status_code, 404)
        missing = f"/api/v1/boards/{self.board.pk}/columns/987654/configuration/"
        self.assertEqual(self.client.put(missing, {"column": {}}, format="json").status_code, 404)
        no_board = f"/api/v1/boards/987654/columns/{self.stage.pk}/configuration/"
        self.assertEqual(self.client.put(no_board, {"column": {}}, format="json").status_code, 404)
        self.client.force_authenticate(None)
        self.assertIn(self.client.put(_url(self.board, self.stage), {"column": {}}, format="json").status_code, (401, 403))


HOLD = 10.0


@skipUnless(connection.vendor == "postgresql", "row locks are only observable on PostgreSQL")
class ColumnConfigurationConcurrencyTests(_Fixture, TransactionTestCase):
    def setUp(self):
        patcher = patch("boards.broadcast.broadcast_board_event")
        patcher.start()
        self.addCleanup(patcher.stop)
        self.make()

    def _put(self, body, url=None):
        client = APIClient()
        client.force_authenticate(self.user)
        return client.put(url or _url(self.board, self.stage), body, format="json")

    def _thread(self, name, fn, results):
        def run():
            try:
                results[name] = fn()
            except Exception as exc:  # surfaced below
                results[name] = exc
            finally:
                connections.close_all()

        t = threading.Thread(target=run, name=name)
        t.start()
        return t

    def _hold(self, target, thread_name, paused, release):
        module_path, attr = target.rsplit(".", 1)
        real = getattr(__import__(module_path, fromlist=[attr]), attr)

        def wrapper(*args, **kwargs):
            result = real(*args, **kwargs)
            if threading.current_thread().name == thread_name and not paused.is_set():
                paused.set()
                release.wait(HOLD)
            return result

        return patch(target, side_effect=wrapper)

    def test_two_saves_with_the_same_base_one_wins_one_conflicts(self):
        paused, release, results = threading.Event(), threading.Event(), {}
        base = {"column": {"name": "Build"}}
        with self._hold("boards.services.column_config._check_base", "first", paused, release):
            first = self._thread("first", lambda: self._put({"column": {"name": "First"}, "base": base}), results)
            self.assertTrue(paused.wait(HOLD), "first save never reached its hold")
            second = self._thread("second", lambda: self._put({"column": {"name": "Second"}, "base": base}), results)
            assert_blocked_on_lock(self, second, "second save did not wait for the first's locks")
            release.set()
            first.join(HOLD)
            second.join(HOLD)
        statuses = sorted(r.status_code for r in (results["first"], results["second"]))
        self.assertEqual(statuses, [200, 409])
        self.assertEqual(Column.objects.get(pk=self.stage.pk).name, "First")

    def test_column_patch_and_configuration_share_the_board_lock(self):
        """The PATCH takes board then column; the configuration save waits on the board row."""
        paused, release, results = threading.Event(), threading.Event(), {}
        patch_url = f"/api/v1/boards/{self.board.pk}/columns/{self.stage.pk}/"

        def do_patch():
            client = APIClient()
            client.force_authenticate(self.user)
            return client.patch(patch_url, {"name": "Patched"}, format="json")

        with self._hold("boards.services.column_config.update_column_fields", "patcher", paused, release):
            patcher = self._thread("patcher", do_patch, results)
            self.assertTrue(paused.wait(HOLD), "patch never reached its hold")
            saver = self._thread("saver", lambda: self._put({"column": {"wip_limit": 3}}), results)
            assert_blocked_on_lock(self, saver, "configuration save did not wait for the PATCH's locks")
            release.set()
            patcher.join(HOLD)
            saver.join(HOLD)
        self.assertEqual(results["patcher"].status_code, 200)
        self.assertEqual(results["saver"].status_code, 200)
        col = Column.objects.get(pk=self.stage.pk)
        self.assertEqual((col.name, col.wip_limit), ("Patched", 3))
