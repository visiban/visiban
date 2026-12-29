"""Computed-value widgets for the Summary tab: placement, grouping, caps (#2664).

Builds on the #1851 fixtures (``ComputedValueTestBase``): columns Todo and
Done, swimlanes North, South and Empty, a number field Seats and a text field
Notes. This file adds a dropdown field Stage with the choices Won, Lost, Open.
"""
import threading
from unittest import skipUnless
from unittest.mock import patch

from django.db import connection, connections, transaction
from django.test import TransactionTestCase
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APIClient

from boards.models import (
    Board, BoardMembership, ComputedValueDefinition, CustomFieldDefinition, CustomFieldValue,
)
from boards.serializers import ComputedValueDefinitionSerializer
from boards.services import computed_values
from boards.views import computed_values as views
from boards.tests.conftest import (
    _make_board, _make_column, _make_membership, _make_swimlane, _make_user,
)
from boards.tests.lock_wait import assert_blocked_on_lock
from boards.tests.test_computed_values_1851 import ComputedValueTestBase

A = ComputedValueDefinition.Aggregate
S = ComputedValueDefinition.CardScope
G = ComputedValueDefinition.GroupBy
P = ComputedValueDefinition.Placement
F = CustomFieldDefinition.FieldType


class WidgetTestBase(ComputedValueTestBase):
    def setUp(self):
        super().setUp()
        self.stage = CustomFieldDefinition.objects.create(
            board=self.board, name="Stage", field_type=F.DROPDOWN, position=2,
            choices_json=["Won", "Lost", "Open"],
        )

    def card(self, lane, seats=None, column=None, stage=None, **kwargs):
        card = super().card(lane, seats, column=column, **kwargs)
        if stage is not None:
            CustomFieldValue.objects.create(card=card, field_definition=self.stage, value=stage)
        return card

    def widget(self, aggregate=A.SUM, field="seats", group_by=G.SWIMLANE, **kwargs):
        if group_by == G.FIELD:
            kwargs.setdefault("group_field", self.stage)
        return self.define(aggregate, field, placement=P.SUMMARY, group_by=group_by, **kwargs)

    def result(self, response, definition):
        return next(r for r in response.data if r["id"] == definition.id)

    def groups(self, response, definition):
        return [
            (g["kind"], g["id"] if g["kind"] in ("swimlane", "column") else g["choice"],
             g["value"], g["cards"], g["without_number"])
            for g in self.result(response, definition)["groups"]
        ]


class GroupingTests(WidgetTestBase):
    def setUp(self):
        super().setUp()
        self.card(self.north, 10, stage="Won")
        self.card(self.north, "2.5", column=self.done, stage="Lost")
        self.card(self.north)  # no seats, no stage
        self.card(self.south, 7, column=self.done, stage="Won")
        self.card(self.south, "abc", stage="Gone")  # not a number; no longer a choice

    def test_group_by_swimlane_matches_lanes(self):
        d = self.widget(A.SUM)
        response = self.results()
        self.assertEqual(self.groups(response, d), [
            ("swimlane", self.north.id, 12.5, 3, 1),
            ("swimlane", self.south.id, 7, 2, 1),
            ("swimlane", self.empty.id, None, 0, 0),
        ])
        result = self.result(response, d)
        self.assertEqual(result["group_by"], "swimlane")
        self.assertEqual(
            [(g["id"], g["value"], g["cards"], g["without_number"]) for g in result["groups"]],
            [(lane["swimlane_id"], lane["value"], lane["cards"], lane["without_number"])
             for lane in result["lanes"]],
        )

    def test_group_by_column_in_board_order(self):
        d = self.widget(A.SUM, group_by=G.COLUMN)
        self.assertEqual(self.groups(self.results(), d), [
            ("column", self.todo.id, 10, 3, 2),
            ("column", self.done.id, 9.5, 2, 0),
        ])

    def test_group_by_field_in_choice_order_with_other_and_none(self):
        d = self.widget(A.SUM, group_by=G.FIELD)
        self.assertEqual(self.groups(self.results(), d), [
            ("choice", "Won", 17, 2, 0),
            ("choice", "Lost", 2.5, 1, 0),
            ("choice", "Open", None, 0, 0),
            ("other", None, None, 1, 1),
            ("none", None, None, 1, 1),
        ])

    def test_each_aggregate_per_group(self):
        expected = {
            A.SUM: [17, 2.5, None], A.AVERAGE: [8.5, 2.5, None], A.MIN: [7, 2.5, None],
            A.MAX: [10, 2.5, None], A.COUNT: [2, 1, 0],
        }
        for aggregate, values in expected.items():
            with self.subTest(aggregate=aggregate):
                ComputedValueDefinition.objects.filter(board=self.board).delete()
                d = self.widget(aggregate, group_by=G.FIELD)
                got = [g[2] for g in self.groups(self.results(), d)][:3]
                self.assertEqual(got, values)

    def test_count_without_field_counts_cards_per_group(self):
        d = self.widget(A.COUNT, field=None, group_by=G.COLUMN)
        self.assertEqual(
            [(g[2], g[3], g[4]) for g in self.groups(self.results(), d)],
            [(3, 3, 0), (2, 2, 0)],
        )

    def test_other_and_none_appear_only_with_cards(self):
        ComputedValueDefinition.objects.filter(board=self.board).delete()
        CustomFieldValue.objects.filter(field_definition=self.stage, value="Gone").delete()
        # Every card left either has a choice or no row: drop the no-row cards.
        for card in self.board.cards.exclude(custom_field_values__field_definition=self.stage):
            card.delete()
        d = self.widget(A.COUNT, group_by=G.FIELD)
        kinds = [g[0] for g in self.groups(self.results(), d)]
        self.assertEqual(kinds, ["choice", "choice", "choice"])

    def test_blank_value_is_none(self):
        card = self.card(self.empty, 1)
        CustomFieldValue.objects.create(card=card, field_definition=self.stage, value="  ")
        d = self.widget(A.COUNT, group_by=G.FIELD)
        # The North card with no stage and this one; only this one has seats.
        self.assertEqual(self.groups(self.results(), d)[-1], ("none", None, 1, 2, 1))

    def test_archived_cards_are_never_counted(self):
        from django.utils import timezone
        self.card(self.north, 100, stage="Open").__class__.objects.filter(
            custom_field_values__value="Open",
        ).update(archived_at=timezone.now())
        d = self.widget(A.SUM, group_by=G.FIELD)
        self.assertEqual(self.groups(self.results(), d)[2], ("choice", "Open", None, 0, 0))

    def test_retyped_group_field_has_no_groups(self):
        d = self.widget(A.SUM, group_by=G.FIELD)
        self.stage.field_type = F.TEXT
        self.stage.save()
        result = self.result(self.results(), d)
        self.assertEqual(result["groups"], [])
        self.assertEqual(result["group_by"], "field")
        # The lanes still compute.
        self.assertEqual(result["lanes"][0]["value"], 12.5)

    def test_absent_group_field_has_no_groups(self):
        # A field grouping with no field (a direct database write) is denied,
        # never regrouped as "no value" (#1075).
        d = self.widget(A.SUM, group_by=G.FIELD)
        ComputedValueDefinition.objects.filter(pk=d.pk).update(group_field=None)
        self.assertEqual(self.result(self.results(), d)["groups"], [])

    def test_unknown_group_by_has_no_groups(self):
        d = self.widget(A.SUM)
        ComputedValueDefinition.objects.filter(pk=d.pk).update(group_by="assignee")
        self.assertEqual(self.result(self.results(), d)["groups"], [])

    def test_every_group_key_is_always_present(self):
        d = self.widget(A.SUM, group_by=G.FIELD)
        for group in self.result(self.results(), d)["groups"]:
            self.assertEqual(
                set(group), {"kind", "id", "choice", "value", "cards", "without_number"},
            )

    def test_filter_narrows_groups_unless_whole_board(self):
        won = list(self.board.cards.filter(custom_field_values__value="Won").values_list("id", flat=True))
        follow = self.widget(A.COUNT, group_by=G.FIELD)
        whole = self.widget(A.COUNT, group_by=G.FIELD, filter_mode="whole_lane")
        response = self.results(cards=",".join(map(str, won)))
        self.assertEqual([g[3] for g in self.groups(response, follow)], [2, 0, 0])
        self.assertTrue(self.result(response, follow)["shown_only"])
        self.assertEqual([g[3] for g in self.groups(response, whole)], [2, 1, 0, 1, 1])
        self.assertFalse(self.result(response, whole)["shown_only"])

    def test_band_and_summary_by_swimlane_agree_with_and_without_filter(self):
        band = self.define(A.SUM)
        summary = self.widget(A.SUM)
        some = list(self.board.cards.values_list("id", flat=True))[:3]
        for params in ({}, {"cards": ",".join(map(str, some))}):
            with self.subTest(params=params):
                response = self.results(**params)
                b, s = self.result(response, band), self.result(response, summary)
                self.assertEqual(b["lanes"], s["lanes"])
                self.assertEqual(b["groups"], s["groups"])

    def test_scope_applies_to_groups(self):
        d = self.widget(A.COUNT, field=None, group_by=G.FIELD, card_scope=S.OPEN)
        self.assertEqual([g[3] for g in self.groups(self.results(), d)], [1, 0, 0, 1, 1])


class PlacementFilterTests(WidgetTestBase):
    def test_placement_filter_on_list_and_results(self):
        band = self.define(A.SUM)
        summary = self.widget(A.SUM)
        for path in ("", "results/"):
            with self.subTest(path=path):
                ids = lambda **p: [r["id"] for r in self.client.get(self.base + path, p).data]  # noqa: E731
                self.assertEqual(ids(), [band.id, summary.id])
                self.assertEqual(ids(placement="swimlane"), [band.id])
                self.assertEqual(ids(placement="summary"), [summary.id])

    def test_bad_placement_is_400(self):
        for path in ("", "results/"):
            with self.subTest(path=path):
                response = self.client.get(self.base + path, {"placement": "header"})
                self.assertEqual(response.status_code, 400)
                self.assertIsInstance(response.data["placement"], list)


class WriteValidationTests(WidgetTestBase):
    def post(self, **body):
        return self.client.post(self.base, {"aggregate": "sum", "field": self.seats.pk, **body}, format="json")

    def test_create_summary_widget_by_field(self):
        response = self.post(placement="summary", group_by="field", group_field=self.stage.pk)
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(
            (response.data["placement"], response.data["group_by"], response.data["group_field"]),
            ("summary", "field", self.stage.pk),
        )

    def test_swimlane_placement_requires_swimlane_grouping(self):
        response = self.post(group_by="column")
        self.assertEqual(response.status_code, 400)
        self.assertIn("group_by", response.data)

    def test_field_grouping_requires_a_dropdown_on_this_board(self):
        other_board = _make_board(self.admin, name="Other")
        other = CustomFieldDefinition.objects.create(
            board=other_board, name="Stage", field_type=F.DROPDOWN, choices_json=["a"],
        )
        missing = self.post(placement="summary", group_by="field", group_field=999999)
        foreign = self.post(placement="summary", group_by="field", group_field=other.pk)
        self.assertEqual(missing.status_code, 400)
        self.assertEqual(foreign.status_code, 400)
        # No cross-board existence oracle: the same error for both.
        self.assertEqual(
            str(foreign.data["group_field"][0]).replace(str(other.pk), "X"),
            str(missing.data["group_field"][0]).replace("999999", "X"),
        )
        for bad in (None, self.notes.pk):
            with self.subTest(group_field=bad):
                response = self.post(placement="summary", group_by="field", group_field=bad)
                self.assertEqual(response.status_code, 400)
                self.assertIn("group_field", response.data)

    def test_other_grouping_clears_group_field(self):
        d = self.widget(A.SUM, group_by=G.FIELD)
        response = self.client.patch(f"{self.base}{d.id}/", {"group_by": "column"}, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertIsNone(response.data["group_field"])

    def test_label_only_patch_never_clears_the_group_field(self):
        # A label-only PATCH validated while the widget grouped by column
        # must not null the field a concurrent regroup set before the lock.
        d = self.widget(A.SUM, group_by=G.COLUMN)
        serializer = ComputedValueDefinitionSerializer(
            d, data={"label": "Renamed"}, partial=True, context={"board": self.board},
        )
        self.assertTrue(serializer.is_valid(), serializer.errors)
        self.assertNotIn("group_field", serializer.validated_data)
        ComputedValueDefinition.objects.filter(pk=d.pk).update(group_by=G.FIELD, group_field=self.stage)
        d.refresh_from_db()
        serializer.save()
        d.refresh_from_db()
        self.assertEqual((d.group_by, d.group_field_id), (G.FIELD, self.stage.pk))

    def patch_after_regroup_to_column(self, definition, body):
        """PATCH ``body``; a regroup to column commits after validation, before the lock."""
        real = views.lock_board_and_row_or_404

        def regroup_then_lock(*args, **kwargs):
            ComputedValueDefinition.objects.filter(pk=definition.pk).update(
                group_by=G.COLUMN, group_field=None,
            )
            return real(*args, **kwargs)

        with patch.object(views, "lock_board_and_row_or_404", side_effect=regroup_then_lock):
            return self.client.patch(f"{self.base}{definition.id}/", body, format="json")

    def test_group_field_patch_never_lands_on_a_regrouped_widget(self):
        d = self.widget(A.SUM, group_by=G.FIELD)
        response = self.patch_after_regroup_to_column(d, {"group_field": self.stage.pk})
        self.assertEqual(response.status_code, 200, response.data)
        d.refresh_from_db()
        self.assertEqual((d.group_by, d.group_field_id), (G.COLUMN, None))

    def test_group_by_field_patch_is_400_when_the_field_was_cleared(self):
        d = self.widget(A.SUM, group_by=G.FIELD)
        response = self.patch_after_regroup_to_column(d, {"group_by": "field"})
        self.assertEqual(response.status_code, 400, response.data)
        self.assertIn("group_field", response.data)
        # The stand-in regroup shares the request's transaction, so the 400
        # rolls it back too; what matters is that no field-less pair is stored.
        d.refresh_from_db()
        self.assertEqual((d.group_by, d.group_field_id), (G.FIELD, self.stage.pk))

    def test_retyped_field_keeps_widget_until_field_is_sent(self):
        d = self.widget(A.SUM, group_by=G.FIELD)
        self.stage.field_type = F.TEXT
        self.stage.save()
        ok = self.client.patch(f"{self.base}{d.id}/", {"label": "Renamed"}, format="json")
        self.assertEqual(ok.status_code, 200, ok.data)
        bad = self.client.patch(f"{self.base}{d.id}/", {"group_field": self.stage.pk}, format="json")
        self.assertEqual(bad.status_code, 400)

    def test_placement_is_fixed_after_create(self):
        d = self.widget(A.SUM)
        same = self.client.patch(f"{self.base}{d.id}/", {"placement": "summary"}, format="json")
        self.assertEqual(same.status_code, 200, same.data)
        moved = self.client.patch(f"{self.base}{d.id}/", {"placement": "swimlane"}, format="json")
        self.assertEqual(moved.status_code, 400)
        self.assertIsInstance(moved.data["placement"], list)
        d.refresh_from_db()
        self.assertEqual(d.placement, P.SUMMARY)

    def test_validation_without_board_context_fails(self):
        serializer = ComputedValueDefinitionSerializer(data={
            "aggregate": "count", "placement": "summary", "group_by": "field",
            "group_field": self.stage.pk,
        })
        self.assertFalse(serializer.is_valid())
        self.assertIn("group_field", serializer.errors)

    def test_group_field_deleted_before_the_lock_is_400(self):
        real = __import__("boards.views.computed_values", fromlist=["x"]).lock_board_row_or_404

        def delete_then_lock(*args, **kwargs):
            self.stage.delete()
            return real(*args, **kwargs)

        with patch("boards.views.computed_values.lock_board_row_or_404", side_effect=delete_then_lock):
            response = self.post(placement="summary", group_by="field", group_field=self.stage.pk)
        self.assertEqual(response.status_code, 400, response.data)
        self.assertIn("object does not exist", str(response.data["group_field"][0]))
        self.assertFalse(ComputedValueDefinition.objects.filter(board=self.board).exists())


class CapTests(WidgetTestBase):
    def test_each_placement_has_its_own_cap(self):
        for _ in range(ComputedValueDefinition.MAX_PER_BOARD):
            self.define(A.COUNT, field=None)
        for _ in range(ComputedValueDefinition.MAX_SUMMARY_PER_BOARD):
            self.widget(A.COUNT, field=None)
        band = self.client.post(self.base, {"aggregate": "count"}, format="json")
        summary = self.client.post(self.base, {"aggregate": "count", "placement": "summary"}, format="json")
        self.assertEqual(band.status_code, 400)
        self.assertIn("swimlane values", band.data["detail"])
        self.assertEqual(summary.status_code, 400)
        self.assertIn("Summary widgets", summary.data["detail"])
        self.assertEqual(ComputedValueDefinition.objects.filter(board=self.board).count(), 16)

    def test_full_band_does_not_block_summary(self):
        for _ in range(ComputedValueDefinition.MAX_PER_BOARD):
            self.define(A.COUNT, field=None)
        response = self.client.post(self.base, {"aggregate": "count", "placement": "summary"}, format="json")
        self.assertEqual(response.status_code, 201, response.data)

    def test_positions_share_one_space(self):
        band = self.define(A.COUNT, field=None)
        response = self.client.post(self.base, {"aggregate": "count", "placement": "summary"}, format="json")
        self.assertEqual(response.data["position"], band.position + 1)


class RbacTests(WidgetTestBase):
    def test_viewer_reads_summary_widgets(self):
        d = self.widget(A.COUNT, field=None, group_by=G.COLUMN)
        response = self.results(user=self.viewer, placement="summary")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data[0]["id"], d.id)

    def test_non_admin_cannot_write(self):
        d = self.widget(A.COUNT, field=None)
        self.client.force_authenticate(self.member)
        create = self.client.post(self.base, {"aggregate": "count", "placement": "summary"}, format="json")
        patch_ = self.client.patch(f"{self.base}{d.id}/", {"group_by": "column"}, format="json")
        self.assertEqual((create.status_code, patch_.status_code), (403, 403))

    def test_other_board_is_404(self):
        outsider = _make_user("cv_outsider_2664")
        response = self.results(user=outsider, placement="summary")
        self.assertEqual(response.status_code, 404)


class FieldDeleteTests(WidgetTestBase):
    def test_deleting_the_group_field_announces_each_widget(self):
        grouped = self.widget(A.SUM, group_by=G.FIELD)
        kept = self.widget(A.SUM, group_by=G.COLUMN)
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.delete(
                f"/api/v1/boards/{self.board.id}/custom-fields/{self.stage.id}/"
            )
        self.assertEqual(response.status_code, 204)
        self.assertFalse(ComputedValueDefinition.objects.filter(pk=grouped.pk).exists())
        self.assertTrue(ComputedValueDefinition.objects.filter(pk=kept.pk).exists())
        deleted = [
            c.args for c in self.broadcast.call_args_list
            if c.args[1] == "computed_value.deleted"
        ]
        self.assertEqual(len(deleted), 1)
        self.assertEqual(deleted[0][2]["uid"], grouped.uid)


class QueryCountTests(WidgetTestBase):
    def _count(self, **params):
        with CaptureQueriesContext(connection) as ctx:
            self.assertEqual(self.results(**params).status_code, 200)
        return len(ctx.captured_queries)

    def test_at_most_six_evaluation_queries_and_flat(self):
        from boards.models import Label
        label = Label.objects.create(board=self.board, name="vip")
        self.define(A.SUM)
        self.define(A.COUNT, field=None, card_scope=S.LABEL, scope_label=label)
        self.widget(A.SUM, group_by=G.COLUMN, card_scope=S.OPEN)
        self.widget(A.MAX, group_by=G.FIELD)
        self.card(self.north, 1, stage="Won")
        with CaptureQueriesContext(connection) as ctx:
            computed_values.evaluate(
                self.board,
                ComputedValueDefinition.objects.filter(board=self.board)
                .select_related("field", "group_field"),
            )
        # The definitions read plus swimlanes, cards, values, columns, labels.
        self.assertLessEqual(len(ctx.captured_queries), 6)
        baseline = self._count()
        for _ in range(4):
            self.widget(A.AVERAGE, group_by=G.FIELD)
        for i in range(20):
            self.card(self.south if i % 2 else self.north, i, stage="Lost")
        self.assertEqual(self._count(), baseline)


class ImportExportTests(WidgetTestBase):
    def export(self):
        response = self.client.get(f"/api/v1/boards/{self.board.id}/export/", {"format": "json"})
        self.assertEqual(response.status_code, 200)
        import json
        return json.loads(b"".join(response.streaming_content) if response.streaming else response.content)

    def import_(self, data):
        from django.core.files.uploadedfile import SimpleUploadedFile
        import json
        upload = SimpleUploadedFile("b.json", json.dumps(data).encode(), content_type="application/json")
        return self.client.post("/api/v1/boards/import/", {"file": upload}, format="multipart")

    def test_round_trip_carries_grouping(self):
        self.widget(A.SUM, group_by=G.FIELD, label="By stage")
        self.widget(A.COUNT, field=None, group_by=G.COLUMN, label="By column")
        self.define(A.SUM, label="Band")
        data = self.export()
        entries = data["computed_values"]
        self.assertEqual(
            [(e["placement"], e["group_by"], e["group_field"]) for e in entries],
            [("summary", "field", "Stage"), ("summary", "column", None), ("swimlane", "swimlane", None)],
        )
        response = self.import_(data)
        self.assertIn(response.status_code, (200, 201), response.data)
        new_board = Board.objects.exclude(pk=self.board.pk).latest("pk")
        rows = list(new_board.computed_value_definitions.order_by("position").select_related("group_field"))
        self.assertEqual(
            [(r.placement, r.group_by, r.group_field.name if r.group_field else None) for r in rows],
            [("summary", "field", "Stage"), ("summary", "column", None), ("swimlane", "swimlane", None)],
        )
        self.assertEqual(rows[0].group_field.board_id, new_board.pk)

    def test_old_file_without_group_by_imports_as_swimlane(self):
        self.define(A.SUM, label="Band")
        data = self.export()
        for entry in data["computed_values"]:
            entry.pop("group_by")
            entry.pop("group_field")
        response = self.import_(data)
        self.assertIn(response.status_code, (200, 201), response.data)
        new_board = Board.objects.exclude(pk=self.board.pk).latest("pk")
        self.assertEqual(
            list(new_board.computed_value_definitions.values_list("group_by", flat=True)),
            ["swimlane"],
        )

    def test_unresolved_or_non_dropdown_group_field_skips_with_warning(self):
        self.widget(A.SUM, group_by=G.FIELD, label="By stage")
        data = self.export()
        data["computed_values"].append({**data["computed_values"][0], "group_field": "Notes"})
        data["computed_values"].append({**data["computed_values"][0], "group_field": "Missing"})
        response = self.import_(data)
        self.assertIn(response.status_code, (200, 201), response.data)
        new_board = Board.objects.exclude(pk=self.board.pk).latest("pk")
        self.assertEqual(new_board.computed_value_definitions.count(), 1)
        warnings = " ".join(response.data["import_summary"]["warnings"])
        self.assertIn("'Notes' is not a dropdown field", warnings)
        self.assertIn("'Missing' is not a dropdown field", warnings)

    def test_import_caps_per_placement(self):
        data = self.export()
        band = {"aggregate": "count", "field": None, "placement": "swimlane"}
        summary = {"aggregate": "count", "field": None, "placement": "summary", "group_by": "column"}
        data["computed_values"] = [band] * 8 + [summary] * 8
        ok = self.import_(data)
        self.assertIn(ok.status_code, (200, 201), ok.data)
        data["computed_values"] = [band] * 2 + [summary] * 9
        too_many = self.import_(data)
        self.assertEqual(too_many.status_code, 400)

    def test_import_refuses_swimlane_placement_with_other_grouping(self):
        data = self.export()
        data["computed_values"] = [{"aggregate": "count", "field": None, "group_by": "column"}]
        self.assertEqual(self.import_(data).status_code, 400)


@skipUnless(connection.vendor == "postgresql", "row locks are only observable on PostgreSQL")
class ConcurrentCapTests(TransactionTestCase):
    def test_concurrent_create_queues_on_the_board_lock_and_respects_the_cap(self):
        admin = _make_user("cv_race_2664")
        board = _make_board(admin, name="Race")
        _make_column(board, "Todo", 0)
        _make_swimlane(board, "Lane", 0)
        _make_membership(board, admin, role=BoardMembership.Role.ADMIN)
        for i in range(ComputedValueDefinition.MAX_SUMMARY_PER_BOARD - 1):
            ComputedValueDefinition.objects.create(
                board=board, aggregate=A.COUNT, placement=P.SUMMARY, position=i, label="x",
            )
        outcome = {}

        def creator():
            try:
                client = APIClient()
                client.force_authenticate(admin)
                response = client.post(
                    f"/api/v1/boards/{board.id}/computed-values/",
                    {"aggregate": "count", "placement": "summary"}, format="json",
                )
                outcome["status"] = response.status_code
            finally:
                connections.close_all()

        thread = threading.Thread(target=creator, name="create-2664")
        with transaction.atomic():
            Board.objects.select_for_update().get(pk=board.pk)
            thread.start()
            assert_blocked_on_lock(self, thread, "the create should queue behind the board lock")
            ComputedValueDefinition.objects.create(
                board=board, aggregate=A.COUNT, placement=P.SUMMARY, position=99, label="x",
            )
        thread.join()
        self.assertEqual(outcome["status"], 400)
        self.assertEqual(
            ComputedValueDefinition.objects.filter(board=board, placement=P.SUMMARY).count(),
            ComputedValueDefinition.MAX_SUMMARY_PER_BOARD,
        )
