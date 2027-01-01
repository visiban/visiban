"""A movement records the name of the sub-column it entered (#3709).

The name is written with the row and kept through a rename, a reorder or a
removal. A row without one (an older movement, or an import that does not
carry it) stays NULL: its position is never looked up in today's sub-columns.
"""
import json
from unittest.mock import patch

from asgiref.sync import async_to_sync
from django.test import TestCase

from boards.management.commands._seed_history import record_creation
from boards.models import Board, Card, CardMovement, SubColumn, sub_column_name_at
from boards.tests import test_import_export_stages_1921 as stage_files
from boards.tests.test_stages import _StageBase


class EnteredSubColumnNameTests(_StageBase):
    def _latest(self, card=None):
        return CardMovement.objects.filter(card=card or self.card).latest("id")

    def test_a_move_records_the_sub_column_it_entered_and_serves_it(self):
        resp = self.move(self.stage, gates_passed=1)
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertEqual(resp.data["movement"]["to_sub_column_name"], "Review")
        self.assertEqual(self._latest().to_sub_column_name, "Review")

    def test_the_card_moved_frame_carries_the_name(self):
        with self.captureOnCommitCallbacks(execute=True):
            self.move(self.stage, gates_passed=1)
        [frame] = [c.args[2] for c in self.broadcast.call_args_list if c.args[1] == "card.moved"]
        self.assertEqual(frame["movement"]["to_sub_column_name"], "Review")

    def test_a_move_without_a_position_records_the_first_sub_column(self):
        self.move(self.stage)
        self.assertEqual(self._latest().to_sub_column_name, "Doing")

    def test_a_move_out_of_the_stage_and_an_archive_record_no_name(self):
        self.move(self.stage, gates_passed=1)
        self.move(self.done)
        self.assertIsNone(self._latest().to_sub_column_name)
        self.move(self.stage, gates_passed=1)
        url = f"/api/v1/boards/{self.board.pk}/cards/{self.card.pk}/archive/"
        self.assertEqual(self.client.post(url).status_code, 200)
        archived = self._latest()
        self.assertEqual(archived.movement_type, "archived")
        self.assertIsNone(archived.to_sub_column_name)

    def test_the_name_survives_a_rename_a_reorder_and_a_removal(self):
        self.move(self.stage, gates_passed=1)
        review = self.subs[1]
        base = f"/api/v1/boards/{self.board.pk}"

        def served():
            [row] = self.client.get(f"{base}/cards/{self.card.pk}/movements/").data
            [entry] = [
                e for e in self.client.get(f"{base}/cards/{self.card.pk}/timeline/").data["results"]
                if e["kind"] == "move"
            ]
            [board_row] = self.client.get(f"{base}/movements/").data["results"]
            return {row["to_sub_column_name"], entry["data"]["to_sub_column_name"], board_row["to_sub_column_name"]}

        SubColumn.objects.filter(pk=review.pk).update(name="Sign-off")
        self.assertEqual(served(), {"Review"})
        # Another sub-column now sits at the recorded position.
        SubColumn.objects.filter(pk=review.pk).update(position=9)
        SubColumn.objects.filter(pk=self.subs[2].pk).update(position=1)
        self.assertEqual(served(), {"Review"})
        SubColumn.objects.filter(column=self.stage).delete()
        self.assertEqual(served(), {"Review"})
        # Deleting the column deletes its card; the movement outlives both.
        self.stage.delete()
        self.assertEqual(CardMovement.objects.get(board=self.board).to_sub_column_name, "Review")

    def test_an_older_row_stays_null(self):
        self.move(self.stage, gates_passed=1)
        CardMovement.objects.filter(card=self.card).update(to_sub_column_name=None)
        [row] = self.client.get(f"/api/v1/boards/{self.board.pk}/cards/{self.card.pk}/movements/").data
        self.assertEqual((row["to_gates_passed"], row["to_sub_column_name"]), (1, None))

    def test_a_created_card_records_the_first_sub_column(self):
        self.board.columns.update(allow_card_creation=True)
        for column, name in ((self.stage, "Doing"), (self.plain, None)):
            resp = self.client.post(
                f"/api/v1/boards/{self.board.pk}/cards/",
                {"title": "New", "column": column.pk, "swimlane": self.lane.pk}, format="json",
            )
            self.assertEqual(resp.status_code, 201, resp.data)
            self.assertEqual(self._latest(resp.data["id"]).to_sub_column_name, name)
        seeded = Card.objects.create(
            board=self.board, column=self.stage, swimlane=self.lane, title="S", position=5, gates_passed=2,
        )
        mv = record_creation(seeded, column=self.stage, swimlane=self.lane, actor=self.user, at=seeded.created_at)
        self.assertEqual((mv.to_gates_passed, mv.to_sub_column_name), (2, "Ready to pull"))

    def test_mcp_movement_carries_the_name(self):
        from mcp_server.tools import _serialize_movement

        self.move(self.stage, gates_passed=2)
        self.assertEqual(_serialize_movement(self._latest())["to_sub_column"], "Ready to pull")


class FillEnteredSubColumnTests(_StageBase):
    """``save()`` and ``bulk_create`` fill the name, so a new write path cannot forget it."""

    def _row(self, **fields):
        return CardMovement(
            card=self.card, board=self.board, **{"to_column": self.stage, "to_gates_passed": 1, **fields},
        )

    def test_save_and_bulk_create_fill_a_missing_name(self):
        row = self._row()
        row.save()
        self.assertEqual(row.to_sub_column_name, "Review")
        other = self._row(to_column=self.done)
        rows = [self._row(to_gates_passed=i) for i in (0, 1, 2)] + [other]
        with patch.object(SubColumn.objects, "filter", wraps=SubColumn.objects.filter) as reads:
            CardMovement.objects.bulk_create(rows)
        self.assertEqual(reads.call_count, 1)
        self.assertEqual([r.to_sub_column_name for r in rows], ["Doing", "Review", "Ready to pull", None])

    def test_every_bulk_create_entry_point_fills_it(self):
        # Not only ``objects.bulk_create``: the queryset and async forms skip ``save()`` too.
        writers = {
            "filter": CardMovement.objects.filter(board=self.board).bulk_create,
            "using": CardMovement.objects.using("default").bulk_create,
            "abulk_create": async_to_sync(CardMovement.objects.abulk_create),
        }
        for name, bulk_create in writers.items():
            with self.subTest(name):
                row = self._row()
                bulk_create([row])
                self.assertEqual(CardMovement.objects.get(pk=row.pk).to_sub_column_name, "Review")

    def test_rows_that_need_no_lookup_read_nothing(self):
        rows = [
            self._row(to_sub_column_name="Kept"), self._row(to_gates_passed=None), self._row(to_column=None),
            # History from a file: another time and board, so never looked up.
            self._row(imported_from_username=""),
        ]
        with patch.object(SubColumn.objects, "filter", wraps=SubColumn.objects.filter) as reads:
            CardMovement.objects.bulk_create(rows)
        reads.assert_not_called()
        self.assertEqual([r.to_sub_column_name for r in rows], ["Kept", None, None, None])

    def test_the_move_service_reads_no_extra_sub_columns(self):
        # The service names the row itself, so the fill has nothing to look up.
        with patch("boards.models.fill_entered_sub_columns") as fill:
            self.assertEqual(self.move(self.stage, gates_passed=1).status_code, 200)
        [[row]] = fill.call_args.args
        self.assertEqual(row.to_sub_column_name, "Review")

    def test_a_position_outside_the_list_has_no_name(self):
        self.assertEqual([sub_column_name_at(["A", "B"], i) for i in (-1, 0, 1, 2)], [None, "A", "B", None])


class SubColumnNameImportExportTests(TestCase):
    # Borrowed by module, so its own tests are not collected here again.
    setUp = stage_files.StageImportExportTests.setUp
    _export = stage_files.StageImportExportTests._export
    _import = stage_files.StageImportExportTests._import

    def _movement(self, **fields):
        return CardMovement.objects.create(
            card=self.card, board=self.board, from_column=self.done, to_column=self.stage,
            to_gates_passed=1, moved_by=self.user, **fields,
        )

    def _imported(self, data):
        return CardMovement.objects.get(board=Board.objects.get(pk=self._import(data).data["id"]))

    def test_round_trip_keeps_the_recorded_name_not_the_current_one(self):
        self._movement()
        self.subs[1].name = "Sign-off"
        self.subs[1].save()
        data = self._export()
        self.assertEqual(data["schema_version"], 2)
        self.assertEqual(data["cards"][0]["movements"][0]["to_sub_column"], "Review")
        self.assertEqual(self._imported(data).to_sub_column_name, "Review")

    def test_a_file_without_the_name_keeps_the_position(self):
        self._movement()
        for drop in (lambda m: m.pop("to_sub_column"), lambda m: m.update(to_sub_column=None),
                     lambda m: m.update(to_sub_column="")):
            data = self._export()
            drop(data["cards"][0]["movements"][0])
            mv = self._imported(data)
            self.assertEqual((mv.to_gates_passed, mv.to_sub_column_name), (1, None))

    def test_a_name_without_a_position_is_dropped(self):
        self._movement()
        data = self._export()
        data["cards"][0]["movements"][0]["to_gates_passed"] = None
        self.assertIsNone(self._imported(data).to_sub_column_name)

    def test_a_bad_name_is_400(self):
        self._movement()
        for value in ("x" * 101, ["Review"], 7, "a\x00b"):
            with self.subTest(value=value):
                data = self._export()
                data["cards"][0]["movements"][0]["to_sub_column"] = value
                self._import(data, status_code=400)
        data["cards"][0]["movements"][0]["to_sub_column"] = "x" * 100
        self.assertEqual(self._imported(data).to_sub_column_name, "x" * 100)

    def test_a_deleted_cards_history_carries_the_name(self):
        self._movement()
        self.card.delete()
        data = json.loads(json.dumps(self._export()))
        [entry] = data["deleted_card_history"]
        self.assertEqual(entry["movements"][0]["to_sub_column"], "Review")
        mv = self._imported(data)
        self.assertIsNone(mv.card_id)
        self.assertEqual(mv.to_sub_column_name, "Review")
