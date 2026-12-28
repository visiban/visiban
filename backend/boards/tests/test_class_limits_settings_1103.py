"""Class of service settings (#1103, ADR 0039): who may write them, what is accepted, and what keeps
the limits true when the field's choices change, the field is replaced, or it is deleted."""

import io
import json
from types import SimpleNamespace
from unittest.mock import patch

from django.contrib.admin.sites import AdminSite
from django.core.cache import cache
from django.test import TestCase

from accounts.models import User
from boards.admin import BoardAdmin, ColumnAdmin
from boards.models import (
    Board, BoardEvent, BoardMembership, BoardSettingChange, Card, Column, CustomFieldDefinition,
    CustomFieldValue, Swimlane,
)
from boards.serializers import ColumnSerializer, PublicBoardSerializer, PublicColumnSerializer
from boards.tests.test_class_limits_1103 import _ClassBoard
from groups.models import Group, GroupMembership


class _SettingsCase(_ClassBoard, TestCase):
    def setUp(self):
        patcher = patch("boards.broadcast.broadcast_board_event")
        patcher.start()
        self.addCleanup(patcher.stop)
        self.build()
        self.text = CustomFieldDefinition.objects.create(
            board=self.board, name="Notes", field_type="text", position=1,
        )
        self.tier = CustomFieldDefinition.objects.create(
            board=self.board, name="Tier", field_type="dropdown", choices_json=["Gold"], position=2,
        )
        elsewhere = Board.objects.create(name="Elsewhere", owner=self.admin)
        self.foreign = CustomFieldDefinition.objects.create(
            board=elsewhere, name="Class", field_type="dropdown", choices_json=["Expedite"], position=0,
        )

    def patch_board(self, value, user=None):
        return self.client_for(user or self.admin).patch(
            f"/api/v1/boards/{self.board.pk}/", {"class_of_service_field": value}, format="json",
        )

    def column_url(self, suffix="", column=None):
        return f"/api/v1/boards/{self.board.pk}/columns/{(column or self.proposal).pk}/{suffix}"

    def patch_column(self, value, user=None, column=None):
        return self.client_for(user or self.admin).patch(
            self.column_url(column=column), {"class_wip_limits": value}, format="json",
        )

    def patch_field(self, field=None, **body):
        return self.client_for(self.admin).patch(
            f"/api/v1/boards/{self.board.pk}/custom-fields/{(field or self.field).pk}/", body, format="json",
        )

    def stored(self, column=None):
        return Column.objects.get(pk=(column or self.proposal).pk).class_wip_limits

    def of(self, **limits):
        return {"field": self.field.pk, "limits": limits}

    def audit(self, setting):
        return list(BoardSettingChange.objects.filter(board=self.board, setting=setting).order_by("id").values_list(
            "old_value", "new_value",
        ))

    def column_audit(self, column=None):
        return self.audit(f"column:{(column or self.proposal).uid}:class_wip_limits")

    def events(self, event_type):
        return list(BoardEvent.objects.filter(board_id=self.board.pk, event=event_type).order_by("id"))


class ClassFieldTests(_SettingsCase):
    def test_a_new_board_has_none(self):
        resp = self.client_for(self.admin).post("/api/v1/boards/", {"name": "Fresh"}, format="json")
        self.assertEqual(resp.status_code, 201)
        self.assertIsNone(resp.json()["class_of_service_field"])
        self.assertFalse(BoardSettingChange.objects.filter(
            board_id=resp.json()["id"], setting="class_of_service_field",
        ).exists())

    def test_an_admin_can_set_switch_and_clear_it_and_each_is_audited(self):
        for value in (self.tier.pk, self.field.pk, None):
            resp = self.patch_board(value)
            self.assertEqual((resp.status_code, resp.json()["class_of_service_field"]), (200, value))
            full = self.client_for(self.member).get(f"/api/v1/boards/{self.board.pk}/full/")
            self.assertEqual(full.json()["class_of_service_field"], value)
        self.assertEqual(
            self.audit("class_of_service_field"), [("Class", "Tier"), ("Tier", "Class"), ("Class", "")],
        )
        # Switching never touches the stored limits.
        self.assertEqual(self.stored(), self.of(Expedite=1))

    def test_only_an_admin_can_write_it(self):
        viewer = User.objects.create_user(username="class-viewer", password="pass")
        BoardMembership.objects.create(board=self.board, user=viewer, role="viewer")
        for user in (self.member, viewer):
            self.assertEqual(self.patch_board(self.tier.pk, user=user).status_code, 403)
        outsider = User.objects.create_user(username="class-outsider", password="pass")
        self.assertEqual(self.patch_board(self.tier.pk, user=outsider).status_code, 404)
        self.board.refresh_from_db()
        self.assertEqual(self.board.class_of_service_field_id, self.field.pk)

    def test_only_a_dropdown_of_this_board_is_accepted(self):
        resp = self.patch_board(self.text.pk)
        self.assertEqual((resp.status_code, resp.json()), (
            400, {"class_of_service_field": ["class_of_service_field must be a dropdown field."]},
        ))
        foreign, missing = self.patch_board(self.foreign.pk), self.patch_board(987654)
        self.assertEqual((foreign.status_code, missing.status_code), (400, 400))
        # Another board's field reads exactly like one that does not exist.
        self.assertEqual(
            foreign.json()["class_of_service_field"][0].replace(str(self.foreign.pk), "N"),
            missing.json()["class_of_service_field"][0].replace("987654", "N"),
        )
        for bad in (True, 1.5, "x", [], {}):
            with self.subTest(bad=bad):
                self.assertEqual(self.patch_board(bad).status_code, 400)

    def test_a_field_retyped_away_keeps_its_id_and_can_be_echoed(self):
        self.patch_board(self.tier.pk)
        self.assertEqual(self.patch_field(self.tier, field_type="text").status_code, 200)
        self.assertEqual(self.patch_board(self.tier.pk).status_code, 200)

    def test_a_field_deleted_after_validation_is_a_400_not_an_integrity_error(self):
        from boards.serializers import BoardSerializer

        real = BoardSerializer.recheck_class_field_under_lock

        def delete_first(serializer, board):
            CustomFieldDefinition.objects.filter(pk=self.tier.pk).delete()
            return real(serializer, board)

        with patch.object(BoardSerializer, "recheck_class_field_under_lock", delete_first):
            resp = self.patch_board(self.tier.pk)
        self.assertEqual(resp.status_code, 400)
        self.assertIn("class_of_service_field", resp.json())


class ColumnLimitTests(_SettingsCase):
    def test_an_admin_sets_and_clears_limits_and_each_is_audited(self):
        resp = self.patch_column(self.of(**{"Expedite": 2, "Fixed date": 3, "Standard": 0}))
        want = self.of(**{"Expedite": 2, "Fixed date": 3})
        self.assertEqual((resp.status_code, resp.json()["class_wip_limits"]), (200, want))
        self.assertEqual(self.stored(), want)
        self.assertEqual(self.events("column.updated")[-1].data["class_wip_limits"], want)
        self.assertEqual(self.patch_column(want).status_code, 200)  # an echo writes no row
        self.assertEqual(self.patch_column(None).json()["class_wip_limits"], None)
        prefix = f"field {self.field.pk}: "
        self.assertEqual(self.column_audit(), [
            (f"{prefix}Expedite 1", f"{prefix}Expedite 2, Fixed date 3"), (f"{prefix}Expedite 2, Fixed date 3", ""),
        ])
        # SQL NULL, so "has limits" can be asked in the database.
        self.assertTrue(Column.objects.filter(pk=self.proposal.pk, class_wip_limits__isnull=True).exists())

    def test_only_an_admin_can_write_them(self):
        self.assertEqual(self.patch_column(self.of(Expedite=5), user=self.member).status_code, 403)
        self.assertEqual(self.stored(), self.of(Expedite=1))

    def test_bad_values_are_a_400_on_the_field(self):
        for value in (
            [], "x", self.of(Nope=1), self.of(Expedite="1"), self.of(Expedite=True),
            {"field": self.tier.pk, "limits": {"Gold": 1}}, {"field": self.foreign.pk, "limits": {"Expedite": 1}},
        ):
            with self.subTest(value=value):
                resp = self.patch_column(value)
                self.assertEqual((resp.status_code, list(resp.json())), (400, ["class_wip_limits"]))
        self.assertEqual(self.stored(), self.of(Expedite=1))

    def test_limits_without_a_class_field_are_refused_but_an_inert_echo_is_kept(self):
        self.patch_board(None)
        self.assertEqual(self.patch_column(self.of(Expedite=4)).status_code, 400)
        self.assertEqual(self.patch_column(self.of(Expedite=1)).status_code, 200)
        self.assertEqual(self.stored(), self.of(Expedite=1))

    def test_a_serializer_without_a_board_refuses_any_limit(self):
        serializer = ColumnSerializer(data={"name": "Lone", "class_wip_limits": self.of(Expedite=1)})
        self.assertFalse(serializer.is_valid())
        self.assertIn("class_wip_limits", serializer.errors)

    def test_a_column_can_be_created_with_limits(self):
        client = self.client_for(self.admin)
        url = f"/api/v1/boards/{self.board.pk}/columns/"
        resp = client.post(url, {"name": "New", "class_wip_limits": self.of(Expedite=2)}, format="json")
        self.assertEqual((resp.status_code, resp.json()["class_wip_limits"]), (201, self.of(Expedite=2)))
        resp = client.post(url, {"name": "Bad", "class_wip_limits": self.of(Nope=2)}, format="json")
        self.assertEqual(resp.status_code, 400)

    def test_a_class_removed_after_validation_is_a_400(self):
        real = ColumnSerializer.recheck_class_limits_under_lock

        def remove_first(serializer):
            CustomFieldDefinition.objects.filter(pk=self.field.pk).update(choices_json=["Standard"])
            return real(serializer)

        with patch.object(ColumnSerializer, "recheck_class_limits_under_lock", remove_first):
            resp = self.patch_column(self.of(Expedite=6))
        self.assertEqual((resp.status_code, list(resp.json())), (400, ["class_wip_limits"]))
        self.assertEqual(self.stored(), self.of(Expedite=1))

    def test_a_class_removed_after_validation_is_a_400_on_create(self):
        real = ColumnSerializer.recheck_class_limits_under_lock

        def remove_first(serializer):
            CustomFieldDefinition.objects.filter(pk=self.field.pk).update(choices_json=["Standard"])
            return real(serializer)

        with patch.object(ColumnSerializer, "recheck_class_limits_under_lock", remove_first):
            resp = self.client_for(self.admin).post(
                f"/api/v1/boards/{self.board.pk}/columns/",
                {"name": "Late", "class_wip_limits": self.of(Expedite=6)}, format="json",
            )
        self.assertEqual((resp.status_code, list(resp.json())), (400, ["class_wip_limits"]))
        self.assertFalse(Column.objects.filter(board=self.board, name="Late").exists())

    def test_the_configuration_save_writes_them_and_detects_a_conflict(self):
        client, url = self.client_for(self.admin), self.column_url("configuration/")
        body = {
            "column": {"class_wip_limits": self.of(Expedite=3)},
            "base": {"column": {"class_wip_limits": self.of(Expedite=1)}},
        }
        self.assertEqual(client.put(url, body, format="json").status_code, 200)
        self.assertEqual(self.stored(), self.of(Expedite=3))
        self.assertEqual(len(self.column_audit()), 1)
        resp = client.put(url, body, format="json")
        self.assertEqual(resp.status_code, 409)
        self.assertEqual(resp.json()["conflicts"]["column"]["class_wip_limits"]["current"], self.of(Expedite=3))
        resp = client.put(url, {"column": {"class_wip_limits": self.of(Nope=1)}}, format="json")
        self.assertEqual((resp.status_code, list(resp.json()["column"])), (400, ["class_wip_limits"]))


class ChoiceChangeTests(_SettingsCase):
    def setUp(self):
        super().setUp()
        self.limit({"Expedite": 1, "Standard": 5})

    def test_a_renamed_class_keeps_its_cards_and_its_limit(self):
        card = self.card("Standard one", "Standard")
        resp = self.patch_field(choices=["Urgent", "Fixed date", "Standard"], choice_renames={"Expedite": "Urgent"})
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual((self.value(self.resident), self.value(card)), ("Urgent", "Standard"))
        self.assertEqual(self.stored(), self.of(Urgent=1, Standard=5))
        frames = self.events("column.updated")
        self.assertEqual([f.data["id"] for f in frames], [self.proposal.pk])
        self.assertEqual(frames[0].data["class_wip_limits"], self.of(Urgent=1, Standard=5))
        self.assertEqual(len(self.column_audit()), 1)
        self.assertEqual(self.move(self.card("Next", "Urgent")).json()["class_name"], "Urgent")

    def test_a_swap_moves_each_limit_once(self):
        resp = self.patch_field(
            choices=["Standard", "Fixed date", "Expedite"],
            choice_renames={"Expedite": "Standard", "Standard": "Expedite"},
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(self.stored(), self.of(Standard=1, Expedite=5))

    def test_a_removed_class_loses_its_limit_and_its_cards_keep_the_text(self):
        self.assertEqual(self.patch_field(choices=["Fixed date", "Standard"]).status_code, 200)
        self.assertEqual(self.stored(), self.of(Standard=5))
        self.assertEqual(self.value(self.resident), "Expedite")
        self.assertEqual(self.patch_field(choices=["Fixed date"]).status_code, 200)
        self.assertIsNone(self.stored())
        self.assertTrue(Column.objects.filter(pk=self.proposal.pk, class_wip_limits__isnull=True).exists())

    def test_inert_limits_follow_a_removal_so_switching_back_restores_only_real_classes(self):
        self.patch_board(self.tier.pk)
        self.assertEqual(self.patch_field(choices=["Fixed date", "Standard"]).status_code, 200)
        self.assertEqual(self.stored(), self.of(Standard=5))

    def test_other_edits_leave_the_limits_and_send_no_column_frame(self):
        self.patch_field(name="Service class")
        self.patch_field(choices=["Standard", "Expedite", "Fixed date", "Intangible"])
        self.patch_field(self.tier, choices=["Silver"])
        self.assertEqual(self.stored(), self.of(Expedite=1, Standard=5))
        self.assertEqual((self.events("column.updated"), self.column_audit()), ([], []))

    def test_a_plain_dropdown_still_refuses_a_rename(self):
        resp = self.patch_field(self.tier, choices=["Silver"], choice_renames={"Gold": "Silver"})
        self.assertEqual(resp.status_code, 400)
        self.assertIn("class of service field", resp.json()["choice_renames"][0])

    def test_retyping_the_field_away_from_dropdown_drops_the_limits(self):
        CustomFieldValue.objects.all().delete()
        self.assertEqual(self.patch_field(field_type="text").status_code, 200)
        self.assertIsNone(self.stored())


class ClassFieldDeletedTests(_SettingsCase):
    def test_deleting_it_clears_the_setting_tells_clients_and_is_audited(self):
        with self.captureOnCommitCallbacks(execute=True):
            resp = self.client_for(self.admin).delete(
                f"/api/v1/boards/{self.board.pk}/custom-fields/{self.field.pk}/"
            )
        self.assertEqual(resp.status_code, 204)
        self.board.refresh_from_db()
        self.assertIsNone(self.board.class_of_service_field_id)
        self.assertIsNone(self.events("board.updated")[-1].data["class_of_service_field"])
        self.assertEqual(self.audit("class_of_service_field"), [("Class", "")])
        # Its limits are inert: the next card moves in.
        self.assertEqual(self.move(self.card("Free")).status_code, 200)

    def test_deleting_another_field_sends_no_board_frame(self):
        self.client_for(self.admin).delete(f"/api/v1/boards/{self.board.pk}/custom-fields/{self.tier.pk}/")
        self.assertEqual((self.events("board.updated"), self.audit("class_of_service_field")), ([], []))


class ReadSurfaceTests(_SettingsCase):
    def test_a_share_link_gets_neither(self):
        self.assertIn("class_wip_limits", ColumnSerializer(self.proposal).data)
        self.assertNotIn("class_wip_limits", PublicColumnSerializer(self.proposal).data)
        self.assertNotIn("class_of_service_field", PublicBoardSerializer(self.board).data)

    def test_the_full_board_carries_the_limits(self):
        columns = self.client_for(self.member).get(f"/api/v1/boards/{self.board.pk}/full/").json()["columns"]
        self.assertEqual({c["name"]: c["class_wip_limits"] for c in columns}, {
            "Backlog": None, "Proposal": self.of(Expedite=1),
        })


class AdminTests(_SettingsCase):
    def column_form(self, value):
        form_class = ColumnAdmin(Column, AdminSite()).get_form(SimpleNamespace(user=self.admin), self.proposal)
        form = form_class({
            "board": self.board.pk, "name": "Proposal", "position": 1, "color": "#6B7280", "class_wip_limits": value,
        }, instance=self.proposal)
        form.is_valid()
        return form

    def test_the_column_form_applies_the_api_rule(self):
        self.assertIn("class_wip_limits", self.column_form(json.dumps(self.of(Nope=1))).errors)
        self.assertIn("class_wip_limits", self.column_form('["x"]').errors)
        form = self.column_form(json.dumps(self.of(Expedite=2, Standard=0)))
        self.assertNotIn("class_wip_limits", form.errors)
        self.assertEqual(form.cleaned_data["class_wip_limits"], self.of(Expedite=2))

    def test_a_column_save_is_audited(self):
        request = SimpleNamespace(user=self.admin)
        column = Column.objects.get(pk=self.proposal.pk)
        column.class_wip_limits = None
        ColumnAdmin(Column, AdminSite()).save_model(request, column, None, True)
        self.assertEqual(self.column_audit(), [(f"field {self.field.pk}: Expedite 1", "")])

    def test_the_board_form_offers_only_this_boards_dropdowns(self):
        form_class = BoardAdmin(Board, AdminSite()).get_form(SimpleNamespace(user=self.admin), self.board)
        offered = form_class(instance=self.board).fields["class_of_service_field"].queryset
        self.assertEqual(set(offered), {self.field, self.tier})


class AuditTextTests(_SettingsCase):
    def test_long_lists_fit_the_column_and_stay_distinct(self):
        names = [f"Class number {i} with a long name" for i in range(6)]
        CustomFieldDefinition.objects.filter(pk=self.field.pk).update(choices_json=names)
        self.assertEqual(self.patch_column(self.of(**dict.fromkeys(names, 1))).status_code, 200)
        self.assertEqual(self.patch_column(self.of(**{**dict.fromkeys(names, 1), names[5]: 2})).status_code, 200)
        rows = self.column_audit()
        self.assertEqual(len(rows), 2)
        self.assertTrue(all(len(value) <= 100 for row in rows for value in row))
        self.assertNotEqual(rows[1][0], rows[1][1])
        self.assertEqual(Card.objects.filter(board=self.board).count(), 1)


class ExportImportTests(_SettingsCase):
    def export(self):
        resp = self.client_for(self.admin).get(f"/api/v1/boards/{self.board.pk}/export/?format=json")
        self.assertEqual(resp.status_code, 200)
        return json.loads(b"".join(resp.streaming_content) if resp.streaming else resp.content)

    def import_(self, data):
        file = io.BytesIO(json.dumps(data).encode())
        file.name = "board.json"
        return self.client_for(self.admin).post("/api/v1/boards/import/", {"file": file}, format="multipart")

    def imported(self, resp):
        self.assertEqual(resp.status_code, 201, resp.content)
        board = Board.objects.exclude(pk=self.board.pk).order_by("-pk").first()
        return board, {c.name: c.class_wip_limits for c in board.columns.all()}

    def skipped(self, resp):
        return resp.json()["import_summary"]["skipped"]["board_settings"]

    def test_the_setting_and_an_over_limit_column_round_trip(self):
        self.card("Over", "Expedite", column=self.proposal)
        data = self.export()
        self.assertEqual(data["class_of_service_field"], "Class")
        self.assertEqual({c["name"]: c["class_wip_limits"] for c in data["columns"]}, {
            "Backlog": None, "Proposal": {"Expedite": 1},
        })
        resp = self.import_(data)
        board, limits = self.imported(resp)
        self.assertEqual((board.class_of_service_field.name, board.class_of_service_field.board_id), ("Class", board.pk))
        self.assertEqual(limits, {
            "Backlog": None, "Proposal": {"field": board.class_of_service_field_id, "limits": {"Expedite": 1}},
        })
        self.assertEqual((board.cards.count(), self.skipped(resp)), (2, 0))

    def test_a_group_file_carries_each_boards_own_classes(self):
        """The group bundle (#2972) wraps the board files, so each imported board gets
        its class field and limits, keyed to its own copy of the field."""
        cache.clear()
        group = Group.objects.create(name="Sales", owner=self.admin)
        GroupMembership.objects.create(group=group, user=self.admin, role=GroupMembership.Role.ADMIN)
        self.set_board(group=group)
        plain = Board.objects.create(name="Plain", owner=self.admin, group=group)
        Column.objects.create(board=plain, name="Backlog", position=0)
        Swimlane.objects.create(board=plain, name="Alpha", position=0)
        client = self.client_for(self.admin)
        resp = client.get(f"/api/v1/groups/{group.pk}/export/")
        self.assertEqual(resp.status_code, 200, resp.content)
        file = io.BytesIO(b"".join(resp.streaming_content) if resp.streaming else resp.content)
        file.name = "group.json"
        resp = client.post("/api/v1/groups/import/", {"file": file}, format="multipart")
        self.assertEqual(resp.status_code, 201, resp.content)
        imported = Board.objects.filter(group_id=resp.json()["group"]["id"])
        classes, plain = imported.get(name="Classes"), imported.get(name="Plain")
        self.assertEqual(classes.class_of_service_field.board_id, classes.pk)
        self.assertEqual({c.name: c.class_wip_limits for c in classes.columns.all()}, {
            "Backlog": None, "Proposal": {"field": classes.class_of_service_field_id, "limits": {"Expedite": 1}},
        })
        self.assertIsNone(plain.class_of_service_field)

    def test_an_inert_limit_is_not_exported(self):
        self.patch_board(self.tier.pk)
        self.assertEqual({c["class_wip_limits"] for c in self.export()["columns"]}, {None})

    def test_an_unknown_field_or_class_is_skipped_and_counted(self):
        data = self.export()
        data["columns"][1]["class_wip_limits"] = {"Expedite": 1, "Nope": 2}
        for name, limits, skipped in (("Class", {"Expedite": 1}, 1), ("Nope", None, 3), ("Notes", None, 3), (None, None, 2)):
            with self.subTest(name=name):
                resp = self.import_({**data, "name": f"Copy {name}", "class_of_service_field": name})
                board, stored = self.imported(resp)
                self.assertEqual((stored["Proposal"] or {}).get("limits"), limits)
                self.assertEqual(self.skipped(resp), skipped)

    def test_a_file_from_before_1_3_imports_with_no_classes(self):
        data = self.export()
        del data["class_of_service_field"]
        for column in data["columns"]:
            del column["class_wip_limits"]
        board, limits = self.imported(self.import_(data))
        self.assertIsNone(board.class_of_service_field_id)
        self.assertEqual(set(limits.values()), {None})

    def test_a_malformed_value_is_a_400_and_creates_nothing(self):
        data, before = self.export(), Board.objects.count()
        many = {f"c{i}": 1 for i in range(101)}
        for value in ([], "x", {"Expedite": 0}, {"Expedite": None}, {"Expedite": True}, {"Expedite": "1"}, {"Expedite": 2**31}, many):
            with self.subTest(value=str(value)[:40]):
                data["columns"][1]["class_wip_limits"] = value
                resp = self.import_(data)
                self.assertEqual(resp.status_code, 400)
                self.assertIn("class_wip_limits", resp.content.decode())
        data["columns"][1]["class_wip_limits"] = None
        self.assertEqual(self.import_({**data, "class_of_service_field": 5}).status_code, 400)
        self.assertEqual(Board.objects.count(), before)
