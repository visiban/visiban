"""#3174: ``Board.always_show_column_rules``, the board lock for column rules.

Display only: when on, everyone on the board sees each column's rules all the
time, whatever their own ``User.show_column_rules`` says. These tests pin the
storage and API contract the frontend builds on:

* default off (model and an INSERT that omits the column),
* on both ``Board`` and ``BoardFull`` payloads, so it rides ``board.updated``,
* written only by a board admin through ``PATCH /boards/{id}/`` (members,
  viewers and anonymous callers are refused and nothing changes),
* audited as a ``BoardSettingChange`` on change and on create,
* carried by JSON export and import, and absent from the public share payload.
"""

import io
import json
from unittest.mock import patch

from django.test import TestCase
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import Board, BoardMembership, BoardSettingChange, Column, Swimlane
from boards.serializers import BoardFullSerializer, BoardSerializer, PublicBoardSerializer
from boards.services.setting_changes import AUDITED_BOARD_SETTINGS
from groups.models import Group, GroupMembership

PATCH_BROADCAST = "boards.broadcast.broadcast_board_event"
FIELD = "always_show_column_rules"
R = BoardMembership.Role


class AlwaysShowColumnRulesTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create_user(username="ascr_admin", password="pass")
        self.member = User.objects.create_user(username="ascr_member", password="pass")
        self.viewer = User.objects.create_user(username="ascr_viewer", password="pass")
        self.board = Board.objects.create(name="Rules", owner=self.admin)
        BoardMembership.objects.create(board=self.board, user=self.admin, role=R.ADMIN)
        BoardMembership.objects.create(board=self.board, user=self.member, role=R.MEMBER)
        BoardMembership.objects.create(board=self.board, user=self.viewer, role=R.VIEWER)
        Column.objects.create(board=self.board, name="Doing", position=0, allow_card_creation=True)
        Swimlane.objects.create(board=self.board, name="Team", position=0)
        bc = patch(PATCH_BROADCAST)
        self.broadcast = bc.start()
        self.addCleanup(bc.stop)

    def _client(self, user=None):
        client = APIClient()
        if user is not None:
            client.force_authenticate(user)
        return client

    def _patch(self, user, body):
        return self._client(user).patch(f"/api/v1/boards/{self.board.pk}/", body, format="json")

    # --- storage -----------------------------------------------------------

    def test_defaults_off(self):
        self.assertIs(Board.objects.create(name="New", owner=self.admin).always_show_column_rules, False)

    def test_on_both_board_serializers_and_not_on_the_public_one(self):
        self.assertIn(FIELD, BoardSerializer.Meta.fields)
        self.assertIn(FIELD, BoardFullSerializer.Meta.fields)
        self.assertNotIn(FIELD, PublicBoardSerializer().fields)

    def test_every_role_reads_it(self):
        Board.objects.filter(pk=self.board.pk).update(always_show_column_rules=True)
        for user in (self.admin, self.member, self.viewer):
            with self.subTest(user=user.username):
                client = self._client(user)
                detail = client.get(f"/api/v1/boards/{self.board.pk}/")
                full = client.get(f"/api/v1/boards/{self.board.pk}/full/")
                self.assertEqual(detail.status_code, 200, detail.content)
                self.assertEqual(full.status_code, 200, full.content)
                self.assertIs(detail.json()[FIELD], True)
                self.assertIs(full.json()[FIELD], True)

    # --- writes ------------------------------------------------------------

    def test_admin_turns_it_on_and_it_rides_board_updated(self):
        with self.captureOnCommitCallbacks(execute=True):
            resp = self._patch(self.admin, {FIELD: True})
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertIs(resp.json()[FIELD], True)
        self.assertTrue(Board.objects.get(pk=self.board.pk).always_show_column_rules)
        payloads = [
            call.args[2] for call in self.broadcast.call_args_list
            if len(call.args) > 2 and call.args[1] == "board.updated"
        ]
        self.assertTrue(payloads, "board.updated was not broadcast")
        self.assertIs(payloads[-1][FIELD], True)

    def test_non_admin_roles_are_refused_and_nothing_changes(self):
        collaborator = User.objects.create_user(username="ascr_collab", password="pass")
        BoardMembership.objects.create(board=self.board, user=collaborator, role=R.COLLABORATOR)
        # Inherits MEMBER from the board's group with no BoardMembership row of its own.
        group = Group.objects.create(name="ascr group", owner=self.admin)
        grouped = User.objects.create_user(username="ascr_grouped", password="pass")
        GroupMembership.objects.create(group=group, user=grouped, role=GroupMembership.Role.MEMBER)
        Board.objects.filter(pk=self.board.pk).update(group=group)
        for user in (self.member, self.viewer, collaborator, grouped):
            with self.subTest(user=user.username):
                resp = self._patch(user, {FIELD: True})
                self.assertEqual(resp.status_code, 403, resp.content)
        self.assertFalse(Board.objects.get(pk=self.board.pk).always_show_column_rules)
        self.assertFalse(BoardSettingChange.objects.exists())

    def test_non_member_cannot_reach_it(self):
        outsider = User.objects.create_user(username="ascr_outsider", password="pass")
        resp = self._patch(outsider, {FIELD: True})
        self.assertEqual(resp.status_code, 404, resp.content)
        self.assertFalse(Board.objects.get(pk=self.board.pk).always_show_column_rules)

    def test_unauthenticated_is_refused(self):
        # Absent-input case (#1075): no caller at all is refused, never let through.
        resp = self._patch(None, {FIELD: True})
        self.assertEqual(resp.status_code, 401, resp.content)
        self.assertFalse(Board.objects.get(pk=self.board.pk).always_show_column_rules)

    def test_invalid_type_is_refused(self):
        for bad in ("sometimes", 7, [True], None):
            with self.subTest(value=bad):
                resp = self._patch(self.admin, {FIELD: bad})
                self.assertEqual(resp.status_code, 400, resp.content)
                self.assertIn(FIELD, resp.json())
        self.assertFalse(Board.objects.get(pk=self.board.pk).always_show_column_rules)

    def test_omitting_it_leaves_it_unchanged(self):
        Board.objects.filter(pk=self.board.pk).update(always_show_column_rules=True)
        resp = self._patch(self.admin, {"name": "Renamed"})
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertTrue(Board.objects.get(pk=self.board.pk).always_show_column_rules)

    # --- audit -------------------------------------------------------------

    def test_is_an_audited_setting(self):
        self.assertIn(FIELD, AUDITED_BOARD_SETTINGS)

    def test_change_writes_one_audit_row(self):
        self._patch(self.admin, {FIELD: True})
        self._patch(self.admin, {FIELD: False})
        rows = list(
            BoardSettingChange.objects.filter(board=self.board, setting=FIELD)
            .order_by("pk").values_list("old_value", "new_value", "actor_id")
        )
        self.assertEqual(rows, [("false", "true", self.admin.pk), ("true", "false", self.admin.pk)])

    def test_unchanged_value_writes_no_audit_row(self):
        res = self._patch(self.admin, {FIELD: False})
        self.assertEqual(res.status_code, 200)
        self.assertFalse(BoardSettingChange.objects.filter(setting=FIELD).exists())

    def test_create_with_it_on_records_it(self):
        resp = self._client(self.admin).post("/api/v1/boards/", {"name": "Locked", FIELD: True}, format="json")
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertIs(resp.json()[FIELD], True)
        row = BoardSettingChange.objects.get(board_id=resp.json()["id"], setting=FIELD)
        self.assertEqual((row.old_value, row.new_value, row.actor_id), ("false", "true", self.admin.pk))

    # --- export / import ---------------------------------------------------

    def _export(self):
        resp = self._client(self.admin).get(f"/api/v1/boards/{self.board.pk}/export/?format=json")
        self.assertEqual(resp.status_code, 200)
        return json.loads(resp.content)

    def _import(self, data):
        upload = io.BytesIO(json.dumps(data).encode())
        upload.name = "board.json"
        return self._client(self.admin).post("/api/v1/boards/import/", {"file": upload}, format="multipart")

    def test_export_import_round_trip(self):
        Board.objects.filter(pk=self.board.pk).update(always_show_column_rules=True)
        data = self._export()
        self.assertIs(data[FIELD], True)
        resp = self._import(data)
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertTrue(Board.objects.get(pk=resp.json()["id"]).always_show_column_rules)

    def test_import_of_an_older_file_keeps_it_off(self):
        Board.objects.filter(pk=self.board.pk).update(always_show_column_rules=True)
        data = self._export()
        del data[FIELD]
        resp = self._import(data)
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertFalse(Board.objects.get(pk=resp.json()["id"]).always_show_column_rules)

    def test_import_refuses_a_non_boolean(self):
        data = self._export()
        data[FIELD] = "yes"
        resp = self._import(data)
        self.assertEqual(resp.status_code, 400, resp.content)
        self.assertIn(FIELD, resp.json()["detail"])
