"""Audit rows for imported boards and a lost commitment column (#2967, #2968)."""

from boards.models import Board, BoardSettingChange, Column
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


class CommitmentColumnLostAuditTests(EndpointFixture):
    def patch(self, value):
        return self.client.patch(f"/api/v1/boards/{self.board.pk}/", {"commitment_column_uid": value}, format="json")

    def setUp(self):
        super().setUp()
        self.patch(self.review.uid)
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

    def test_a_rename_or_already_done_column_writes_nothing(self):
        self.assertEqual(self._col(self.review, name="Renamed").status_code, 200)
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
