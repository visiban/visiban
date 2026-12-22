"""Audit rows for imported boards and a lost commitment column (#2967, #2968)."""

from django.contrib.admin.sites import AdminSite
from django.test import RequestFactory

from boards.admin import ColumnAdmin
from boards.models import (
    Board, BoardSettingChange, Column, CustomFieldDefinition, StageTrack, Swimlane,
)
from boards.tests.test_import_export_board_settings_2761 import _Base
from boards.tests.test_flow_metrics import EndpointFixture


def _rows(board, setting=None):
    qs = BoardSettingChange.objects.filter(board=board)
    if setting:
        qs = qs.filter(setting=setting)
    return list(qs.order_by("id"))


class ImportAuditTests(_Base):
    def test_import_writes_initial_rows_including_the_commitment_column(self):
        Board.objects.filter(pk=self.board.pk).update(
            commitment_column_uid=self.doing.uid, allow_assignee_override=True,
        )
        new, _ = self._imported(self._export())
        by_setting = {r.setting: r for r in _rows(new)}
        new_uid = Column.objects.get(board=new, name="Doing").uid
        self.assertEqual(by_setting["commitment_column_uid"].old_value, "")
        self.assertEqual(by_setting["commitment_column_uid"].new_value, new_uid)
        self.assertEqual(by_setting["allow_assignee_override"].new_value, "true")
        self.assertTrue(all(r.actor_id == self.user.pk for r in by_setting.values()))

    def test_duplicate_round_trip_writes_rows_on_the_copy_only(self):
        # Duplicate is export plus import: same path, source board untouched.
        Board.objects.filter(pk=self.board.pk).update(commitment_column_uid=self.doing.uid)
        new, _ = self._imported(self._export())
        self.assertEqual(len(_rows(new, "commitment_column_uid")), 1)
        self.assertEqual(_rows(self.board), [])

    def test_a_file_with_default_settings_writes_no_rows(self):
        new, _ = self._imported(self._export())
        self.assertEqual(_rows(new), [])

    def test_an_unresolvable_commitment_column_writes_no_commitment_row(self):
        data = self._export()
        data["commitment_column"] = "Nope"
        new, _ = self._imported(data)
        self.assertEqual(_rows(new, "commitment_column_uid"), [])

    def test_a_lane_enforcement_gets_a_row_per_lane_attributed_to_the_importer(self):
        Swimlane.objects.filter(pk=self.lane.pk).update(wip_limit=3, limit_enforcement="hard")
        Swimlane.objects.create(board=self.board, name="Plain", position=1, wip_limit=2)
        new, _ = self._imported(self._export())
        hard = Swimlane.objects.get(board=new, name="General")
        plain = Swimlane.objects.get(board=new, name="Plain")
        rows = [r for r in _rows(new) if r.setting.startswith("swimlane:")]
        self.assertEqual([r.setting for r in rows], [f"swimlane:{hard.uid}:limit_enforcement"])
        self.assertEqual((rows[0].old_value, rows[0].new_value, rows[0].actor_id), ("", "hard", self.user.pk))
        self.assertFalse(_rows(new, f"swimlane:{plain.uid}:limit_enforcement"))

    def test_a_row_never_says_dimensions_turned_off_when_the_import_turned_it_back_on(self):
        field = CustomFieldDefinition.objects.create(
            board=self.board, name="Security", field_type="dropdown", choices_json=["Pending", "Approved"],
            is_dimension=True, choice_resolutions={"Approved": "satisfied"},
        )
        StageTrack.objects.create(column=self.done, field_definition=field, position=0)
        data = self._export()
        data["card_sections"]["dimensions"] = False
        new, _ = self._imported(data)
        self.assertTrue(new.card_sections["dimensions"])
        self.assertEqual(_rows(new, "card_sections.dimensions"), [])


class ColumnAdminAuditTests(EndpointFixture):
    def setUp(self):
        super().setUp()
        Board.objects.filter(pk=self.board.pk).update(commitment_column_uid=self.review.uid)
        self.request = RequestFactory().post("/admin/boards/column/")
        self.request.user = self.user
        self.admin = ColumnAdmin(Column, AdminSite())

    def rows(self):
        return _rows(self.board, "commitment_column_uid")

    def test_save_model_marking_the_commitment_column_done_writes_a_row(self):
        col = Column.objects.get(pk=self.review.pk)
        col.is_done = True
        self.admin.save_model(self.request, col, None, True)
        (row,) = self.rows()
        self.assertEqual((row.old_value, row.new_value, row.actor_id), (self.review.uid, "", self.user.pk))

    def test_save_model_on_an_already_done_or_other_column_writes_nothing(self):
        Column.objects.filter(pk=self.review.pk).update(is_done=True)
        col = Column.objects.get(pk=self.review.pk)
        self.admin.save_model(self.request, col, None, True)
        other = Column.objects.get(pk=self.doing.pk)
        other.is_done = True
        self.admin.save_model(self.request, other, None, True)
        self.assertEqual(self.rows(), [])

    def test_delete_model_of_the_commitment_column_writes_a_row(self):
        self.admin.delete_model(self.request, Column.objects.get(pk=self.review.pk))
        (row,) = self.rows()
        self.assertEqual((row.old_value, row.new_value, row.actor_id), (self.review.uid, "", self.user.pk))

    def test_bulk_delete_writes_a_row_only_for_the_commitment_column(self):
        qs = Column.objects.filter(pk__in=[self.review.pk, self.doing.pk])
        self.admin.delete_queryset(self.request, qs)
        self.assertEqual(len(self.rows()), 1)

    def test_deleting_a_non_commitment_column_writes_nothing(self):
        self.admin.delete_model(self.request, Column.objects.get(pk=self.doing.pk))
        self.assertEqual(self.rows(), [])


class CommitmentColumnLostAuditTests(EndpointFixture):
    def patch(self, value):
        return self.client.patch(f"/api/v1/boards/{self.board.pk}/", {"commitment_column_uid": value}, format="json")

    def setUp(self):
        super().setUp()
        res = self.patch(self.review.uid)
        self.assertEqual(res.status_code, 200)
        self.base = len(self.rows())

    def rows(self):
        return _rows(self.board, "commitment_column_uid")

    def _col(self, column, **body):
        return self.client.patch(f"/api/v1/boards/{self.board.pk}/columns/{column.pk}/", body, format="json")

    def test_deleting_the_commitment_column_writes_old_to_null(self):
        resp = self.client.delete(f"/api/v1/boards/{self.board.pk}/columns/{self.review.pk}/")
        self.assertEqual(resp.status_code, 204, resp.content)
        last = self.rows()[-1]
        self.assertEqual(len(self.rows()), self.base + 1)
        self.assertEqual((last.old_value, last.new_value, last.actor_id), (self.review.uid, "", self.user.pk))

    def test_marking_it_done_writes_old_to_null(self):
        self.assertEqual(self._col(self.review, is_done=True).status_code, 200)
        last = self.rows()[-1]
        self.assertEqual(len(self.rows()), self.base + 1)
        self.assertEqual((last.old_value, last.new_value), (self.review.uid, ""))

    def test_a_non_commitment_column_writes_nothing(self):
        self.assertEqual(self._col(self.doing, is_done=True).status_code, 200)
        self.assertEqual(self.client.delete(f"/api/v1/boards/{self.board.pk}/columns/{self.doing.pk}/").status_code, 204)
        self.assertEqual(len(self.rows()), self.base)

    def test_a_rename_writes_nothing(self):
        self.assertEqual(self._col(self.review, name="Renamed").status_code, 200)
        self.assertEqual(len(self.rows()), self.base)

    def test_an_already_done_column_patched_done_again_writes_nothing(self):
        Column.objects.filter(pk=self.review.pk).update(is_done=True)
        self.assertEqual(self._col(self.review, is_done=True).status_code, 200)
        self.assertEqual(len(self.rows()), self.base)

    def test_a_board_without_a_commitment_point_writes_nothing(self):
        self.patch(None)
        base = len(self.rows())
        self.assertEqual(self.client.delete(f"/api/v1/boards/{self.board.pk}/columns/{self.review.pk}/").status_code, 204)
        self.assertEqual(len(self.rows()), base)

    def test_deleting_the_board_still_works_and_removes_its_rows(self):
        pk = self.board.pk
        self.board.delete()
        self.assertFalse(BoardSettingChange.objects.filter(board_id=pk).exists())


class ColumnAdminLossOnceAndMoveTests(ColumnAdminAuditTests):
    """Audit gaps (#2968): board move, mark-done then delete, and the lock."""

    def _other_board(self):
        return Board.objects.create(name="Other 2967", owner=self.user)

    def test_moving_the_commitment_column_writes_a_row_on_the_old_board(self):
        other = self._other_board()
        col = Column.objects.get(pk=self.review.pk)
        col.board = other
        col.position = 0
        self.admin.save_model(self.request, col, None, True)
        (row,) = self.rows()
        self.assertEqual((row.old_value, row.new_value, row.actor_id), (self.review.uid, "", self.user.pk))
        self.assertEqual(_rows(other, "commitment_column_uid"), [])

    def test_moving_a_non_commitment_column_writes_nothing(self):
        other = self._other_board()
        col = Column.objects.get(pk=self.doing.pk)
        col.board = other
        col.position = 0
        self.admin.save_model(self.request, col, None, True)
        self.assertEqual(self.rows(), [])

    def test_moving_an_already_done_commitment_column_writes_nothing(self):
        Column.objects.filter(pk=self.review.pk).update(is_done=True)
        other = self._other_board()
        col = Column.objects.get(pk=self.review.pk)
        col.board = other
        col.position = 0
        self.admin.save_model(self.request, col, None, True)
        self.assertEqual(self.rows(), [])

    def test_mark_done_then_delete_records_one_loss(self):
        col = Column.objects.get(pk=self.review.pk)
        col.is_done = True
        self.admin.save_model(self.request, col, None, True)
        self.assertEqual(len(self.rows()), 1)
        self.admin.delete_model(self.request, Column.objects.get(pk=self.review.pk))
        self.assertEqual(len(self.rows()), 1)

    def test_mark_done_then_bulk_delete_records_one_loss(self):
        col = Column.objects.get(pk=self.review.pk)
        col.is_done = True
        self.admin.save_model(self.request, col, None, True)
        self.admin.delete_queryset(self.request, Column.objects.filter(pk=self.review.pk))
        self.assertEqual(len(self.rows()), 1)

    def test_deleting_a_not_done_commitment_column_records_one_loss(self):
        self.admin.delete_model(self.request, Column.objects.get(pk=self.review.pk))
        self.assertEqual(len(self.rows()), 1)
